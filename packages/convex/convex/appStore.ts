/**
 * Payments through Apple in-app purchase (#100), the default way to pay in
 * the iOS and Mac app. The web keeps Stripe (`stripe.ts`); a company is
 * billed by one of them at a time.
 *
 * 1. Plan & billing in the app calls `purchaseToken` for the company's
 *    StoreKit `appAccountToken` (made once, stored on `companyBilling`) and
 *    buys the product with it.
 * 2. The app sends the finished transaction to `claim`. Convex reads only
 *    its ids, fetches the subscription from the App Store Server API, checks
 *    the app, environment, product and company token, and writes the plan.
 * 3. Apple's server notifications (`/appstore/notifications`, http.ts,
 *    `appStoreNotify.ts`) do the same for renewals, billing retry, expiry and
 *    refunds once their signature is verified. Refetching means order and
 *    replays never matter.
 *
 * An expired or refunded subscription drops the company to Free limits
 * (status `canceled`), the same as a Stripe cancel. Nothing is deleted.
 */
import {
  appStoreProductPlan,
  appStoreSubscriptionIsLive,
  appStoreTransactionIds,
  billingStatusFromAppStore,
  isAppAccountToken,
  stripeSubscriptionIsLive,
  type AppStoreSubscriptionSnapshot,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, type MutationCtx } from "./_generated/server";
import { requirePermission } from "./lib/access";
import { AppStoreError, appStoreConfig, appStoreEnvironmentAccepted, appStoreSalesOpen, APPSTORE_SANDBOX_COMPANY, fetchAppStoreSubscription } from "./lib/appStore";
import { writeAudit } from "./lib/audit";
import { loadBillingRow, playIsLive, syncSsoMirror } from "./lib/billing";
import { itamError } from "./lib/errors";

const snapshotArg = v.object({
  originalTransactionId: v.string(),
  transactionId: v.string(),
  productId: v.string(),
  bundleId: v.string(),
  environment: v.union(v.literal("Production"), v.literal("Sandbox")),
  appAccountToken: v.union(v.string(), v.null()),
  status: v.number(),
  expiresAt: v.union(v.number(), v.null()),
  autoRenew: v.boolean(),
  revokedAt: v.union(v.number(), v.null()),
});

function stripeLive(row: Doc<"companyBilling">) {
  return Boolean(row.stripeSubscriptionId && stripeSubscriptionIsLive(row.stripeStatus));
}

/** Why this company cannot buy in the app, or null when it can. */
function purchaseBlocker(row: Doc<"companyBilling"> | null) {
  if (!row) return "This company is on early access terms. Contact Nidus to move it onto a plan.";
  if (row.plan === "enterprise" && row.status !== "canceled") return "Enterprise terms are set by contract. Contact Nidus to change them.";
  if (stripeLive(row)) return "This company pays through Stripe. Change the plan in Manage billing on nidus.sh.";
  if (playIsLive(row)) return "This company pays through Google Play. Cancel there first to pay through the App Store instead.";
  return null;
}

/**
 * The company's StoreKit `appAccountToken`, made on first use. Every
 * purchase from the app carries it, so Apple's notifications find the
 * company even when the app never got to send the transaction.
 */
export const purchaseToken = mutation({
  args: {},
  handler: async (ctx): Promise<{ token: string }> => {
    const access = await requirePermission(ctx, "admin.access");
    const row = await loadBillingRow(ctx, access.company._id);
    const blocker = purchaseBlocker(row);
    if (blocker || !row) throw itamError("BAD_REQUEST", blocker ?? "Choose a plan on the web.");
    if (!appStoreConfig()) throw itamError("MISCONFIGURED", "In-app purchase is not set up on this deployment.");
    // Off until an operator turns it on. Without a token the app cannot start a purchase.
    if (!(await appStoreSalesOpen(ctx))) throw itamError("BAD_REQUEST", "Plans can't be bought in the app yet. Choose one on the web.");
    if (row.appleAccountToken) return { token: row.appleAccountToken };
    const token = crypto.randomUUID().toLowerCase();
    await ctx.db.patch(row._id, { appleAccountToken: token, updatedAt: Date.now() });
    return { token };
  },
});

export const claimContext = internalQuery({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    return { tenantId: access.company._id };
  },
});

type ClaimResult = { status: "applied"; plan: string } | { status: "ignored"; message: string };

/** The app finished a purchase (or a restore): write it to the signed-in company. */
export const claim = action({
  args: { signedTransaction: v.string() },
  handler: async (ctx, args): Promise<ClaimResult> => {
    const config = appStoreConfig();
    if (!config) throw itamError("MISCONFIGURED", "In-app purchase is not set up on this deployment.");
    const { tenantId } = await ctx.runQuery(internal.appStore.claimContext, {});
    const ids = args.signedTransaction.length <= 20_000 ? appStoreTransactionIds(args.signedTransaction) : null;
    if (!ids) throw itamError("BAD_REQUEST", "That purchase could not be read. Try Restore purchases.");
    let snapshot: AppStoreSubscriptionSnapshot | null;
    try {
      snapshot = await fetchAppStoreSubscription(config, ids.transactionId, ids.originalTransactionId);
    } catch (error) {
      if (error instanceof AppStoreError) {
        console.error(`[appstore] ${error.message}`);
        throw itamError("BAD_REQUEST", "The App Store could not confirm that purchase yet. Try again in a minute.");
      }
      throw error;
    }
    if (!snapshot) throw itamError("BAD_REQUEST", "The App Store does not know that purchase.");
    return await ctx.runMutation(internal.appStore.applySubscription, { snapshot, tenantId });
  },
});

async function rowForSnapshot(ctx: MutationCtx, snapshot: AppStoreSubscriptionSnapshot, tenantId: Id<"tenants"> | null) {
  const bySubscription = await ctx.db
    .query("companyBilling")
    .withIndex("by_apple_original_transaction", (q) => q.eq("appleOriginalTransactionId", snapshot.originalTransactionId))
    .first();
  if (bySubscription) {
    // A subscription belongs to the company that first claimed it.
    return tenantId && bySubscription.tenantId !== tenantId ? null : bySubscription;
  }
  // A new subscription: its company token must be this company's.
  if (!snapshot.appAccountToken || !isAppAccountToken(snapshot.appAccountToken)) return null;
  const byToken = await ctx.db
    .query("companyBilling")
    .withIndex("by_apple_account_token", (q) => q.eq("appleAccountToken", snapshot.appAccountToken ?? ""))
    .first();
  if (!byToken || (tenantId && byToken.tenantId !== tenantId)) return null;
  return byToken;
}

function auditFields(row: Doc<"companyBilling">) {
  return {
    plan: row.plan,
    interval: row.interval,
    addons: row.addons,
    status: row.status,
    trialEndsAt: row.trialEndsAt ?? null,
    currentPeriodEnd: row.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd ?? false,
  };
}

/**
 * Writes an App Store subscription as Apple has it now. `tenantId` is the
 * signed-in company for a claim, and null for a server notification.
 */
export const applySubscription = internalMutation({
  args: { snapshot: snapshotArg, tenantId: v.union(v.id("tenants"), v.null()) },
  handler: async (ctx, args): Promise<ClaimResult> => {
    const snapshot = args.snapshot;
    const config = appStoreConfig();
    if (!config) return { status: "ignored", message: "In-app purchase is not set up on this deployment." };
    if (snapshot.bundleId !== config.bundleId || !appStoreEnvironmentAccepted(config, snapshot.environment)) {
      console.warn(`[appstore] ${snapshot.originalTransactionId} is for another app or environment`);
      return { status: "ignored", message: "That purchase is for another build of the app." };
    }
    const product = appStoreProductPlan(config.bundleId, snapshot.productId);
    if (!product) return { status: "ignored", message: "That purchase is not a Nidus plan." };
    const row = await rowForSnapshot(ctx, snapshot, args.tenantId);
    if (!row) {
      console.warn(`[appstore] subscription ${snapshot.originalTransactionId} matches no company`);
      return { status: "ignored", message: "That purchase belongs to another company." };
    }
    // Sandbox purchases are free, so on prod they only count for the App Review company.
    if (config.environment === "Production" && snapshot.environment === "Sandbox") {
      const company = await ctx.db.get(row.tenantId);
      if (!company || company.slug !== APPSTORE_SANDBOX_COMPANY) {
        console.warn(`[appstore] sandbox purchase ${snapshot.originalTransactionId} for ${row.tenantId} ignored on prod`);
        return { status: "ignored", message: "That purchase is for another build of the app." };
      }
    }
    const live = appStoreSubscriptionIsLive(snapshot.status) && snapshot.revokedAt === null;
    // An older, finished subscription never replaces a newer live one.
    if (
      row.appleOriginalTransactionId &&
      row.appleOriginalTransactionId !== snapshot.originalTransactionId &&
      appStoreSubscriptionIsLive(row.appleStatus) &&
      !live
    ) {
      return { status: "ignored", message: "This company already has a newer App Store subscription." };
    }
    if (live && (stripeLive(row) || playIsLive(row))) {
      // Should not happen (the app refuses), but never bill a company twice silently.
      const existingPayer = stripeLive(row) ? "Stripe" : "Google Play";
      console.error(`[appstore] ${row.tenantId} has a live ${existingPayer} subscription and bought in the app`);
      await writeAudit(ctx, {
        tenantId: row.tenantId,
        action: "billing.appstore_conflict",
        entityTable: "companyBilling",
        entityId: row._id,
        afterJson: JSON.stringify({ productId: snapshot.productId, originalTransactionId: snapshot.originalTransactionId, existingPayer }),
      });
      return { status: "ignored", message: `This company already pays through ${existingPayer}. Contact Nidus to get the App Store purchase refunded.` };
    }
    const now = Date.now();
    const status = snapshot.revokedAt !== null ? "canceled" : billingStatusFromAppStore(snapshot.status);
    const before = auditFields(row);
    await ctx.db.patch(row._id, {
      appleOriginalTransactionId: snapshot.originalTransactionId,
      appleProductId: snapshot.productId,
      appleStatus: snapshot.status,
      appleAutoRenew: snapshot.autoRenew,
      appleEnvironment: snapshot.environment,
      appleSyncedAt: now,
      plan: product.plan,
      interval: product.interval,
      // The app sells plans only; add-ons stay with a Stripe subscription, which this company does not have.
      addons: [],
      status,
      trialEndsAt: undefined,
      currentPeriodEnd: snapshot.expiresAt ?? row.currentPeriodEnd,
      cancelAtPeriodEnd: live && !snapshot.autoRenew ? true : undefined,
      customAssetCap: undefined,
      customUserCap: undefined,
      updatedAt: now,
    });
    const after = await ctx.db.get(row._id);
    if (after && JSON.stringify(auditFields(after)) !== JSON.stringify(before)) {
      await syncSsoMirror(ctx, row.tenantId, now);
      await writeAudit(ctx, {
        tenantId: row.tenantId,
        action: "billing.appstore_synced",
        entityTable: "companyBilling",
        entityId: row._id,
        beforeJson: JSON.stringify(before),
        afterJson: JSON.stringify({ ...auditFields(after), appleStatus: snapshot.status }),
      });
      await ctx.scheduler.runAfter(0, internal.billing.refreshUsage, { tenantId: row.tenantId });
    }
    return { status: "applied", plan: product.plan };
  },
});
