/**
 * Payments through Google Play Billing for the Android app, mirroring `appStore.ts`.
 * A company is billed by one payer at a time (Stripe, App Store, or Google Play).
 *
 * 1. The Android app calls `purchaseToken` for the company's `obfuscatedExternalAccountId`
 *    (`playAccountToken`) and passes it into Google Play's billing flow.
 * 2. After purchase, the app sends the Play `purchaseToken` to `claim`. Convex fetches
 *    the subscription from the Google Play Developer API (`subscriptionsv2`), validates
 *    the product and company token, acknowledges the purchase, and writes the plan.
 * 3. Google Play Real-time Developer Notifications (`/play/notifications` in `http.ts`)
 *    refetch the subscription for renewals, grace periods, cancellations, and expiries.
 */
import {
  appStoreSubscriptionIsLive,
  billingStatusFromPlay,
  decodePlayNotification,
  isAppAccountToken,
  playProductPlan,
  playSubscriptionIsLive,
  stripeSubscriptionIsLive,
  type PlaySubscriptionSnapshot,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, type MutationCtx } from "./_generated/server";
import { requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { loadBillingRow, syncSsoMirror } from "./lib/billing";
import { itamError } from "./lib/errors";
import {
  acknowledgePlaySubscription,
  fetchPlaySubscription,
  playBillingConfig,
  PlayBillingError,
  playBillingSalesOpen,
  playPubSubAuthConfig,
  verifyPlayPubSubJwt,
} from "./lib/playBilling";

const snapshotArg = v.object({
  purchaseToken: v.string(),
  productId: v.string(),
  subscriptionState: v.string(),
  accountToken: v.union(v.string(), v.null()),
  expiresAt: v.union(v.number(), v.null()),
  autoRenew: v.boolean(),
  acknowledged: v.boolean(),
});

function stripeLive(row: Doc<"companyBilling">) {
  return Boolean(row.stripeSubscriptionId && stripeSubscriptionIsLive(row.stripeStatus));
}

function appleLive(row: Doc<"companyBilling">) {
  return Boolean(row.appleOriginalTransactionId && appStoreSubscriptionIsLive(row.appleStatus));
}

function purchaseBlocker(row: Doc<"companyBilling"> | null) {
  if (!row) return "This company is on early access terms. Contact Nidus to move it onto a plan.";
  if (row.plan === "enterprise" && row.status !== "canceled") return "Enterprise terms are set by contract. Contact Nidus to change them.";
  if (stripeLive(row)) return "This company pays through Stripe. Change the plan in Manage billing on nidus.sh.";
  if (appleLive(row)) return "This company pays through the App Store. Cancel there first to pay through Google Play instead.";
  return null;
}

/** The company's Google Play `obfuscatedExternalAccountId`, created once on first use. */
export const purchaseToken = mutation({
  args: {},
  handler: async (ctx): Promise<{ token: string }> => {
    const access = await requirePermission(ctx, "admin.access");
    const row = await loadBillingRow(ctx, access.company._id);
    const blocker = purchaseBlocker(row);
    if (blocker || !row) throw itamError("BAD_REQUEST", blocker ?? "Choose a plan on the web.");
    if (!playBillingConfig()) throw itamError("MISCONFIGURED", "Google Play Billing is not set up on this deployment.");
    if (!(await playBillingSalesOpen(ctx))) throw itamError("BAD_REQUEST", "Plans can't be bought in the app yet. Choose one on the web.");
    if (row.playAccountToken) return { token: row.playAccountToken };
    const token = crypto.randomUUID().toLowerCase();
    await ctx.db.patch(row._id, { playAccountToken: token, updatedAt: Date.now() });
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

/** The Android app finished a purchase (or restore): verify with Google Play and apply it. */
export const claim = action({
  args: { purchaseToken: v.string() },
  handler: async (ctx, args): Promise<ClaimResult> => {
    const config = playBillingConfig();
    if (!config) throw itamError("MISCONFIGURED", "Google Play Billing is not set up on this deployment.");
    const { tenantId } = await ctx.runQuery(internal.playBilling.claimContext, {});
    const token = args.purchaseToken.trim();
    if (token.length < 10 || token.length > 500) {
      throw itamError("BAD_REQUEST", "That purchase could not be read. Try Restore purchases.");
    }
    let snapshot: PlaySubscriptionSnapshot | null;
    try {
      snapshot = await fetchPlaySubscription(config, token);
    } catch (error) {
      if (error instanceof PlayBillingError) {
        console.error(`[playBilling] ${error.message}`);
        throw itamError("BAD_REQUEST", "Google Play could not confirm that purchase yet. Try again in a minute.");
      }
      throw error;
    }
    if (!snapshot) throw itamError("BAD_REQUEST", "Google Play does not know that purchase.");
    const result = await ctx.runMutation(internal.playBilling.applySubscription, { snapshot, tenantId });
    if (result.status === "applied" && !snapshot.acknowledged) {
      await acknowledgePlaySubscription(config, snapshot.productId, snapshot.purchaseToken);
    }
    return result;
  },
});

async function rowForSnapshot(ctx: MutationCtx, snapshot: PlaySubscriptionSnapshot, tenantId: Id<"tenants"> | null) {
  const byPurchase = await ctx.db
    .query("companyBilling")
    .withIndex("by_play_purchase_token", (q) => q.eq("playPurchaseToken", snapshot.purchaseToken))
    .first();
  if (byPurchase) {
    return tenantId && byPurchase.tenantId !== tenantId ? null : byPurchase;
  }
  if (!snapshot.accountToken || !isAppAccountToken(snapshot.accountToken)) return null;
  const byToken = await ctx.db
    .query("companyBilling")
    .withIndex("by_play_account_token", (q) => q.eq("playAccountToken", snapshot.accountToken ?? ""))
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

export const applySubscription = internalMutation({
  args: { snapshot: snapshotArg, tenantId: v.union(v.id("tenants"), v.null()) },
  handler: async (ctx, args): Promise<ClaimResult> => {
    const snapshot = args.snapshot;
    if (!playBillingConfig()) return { status: "ignored", message: "Google Play Billing is not set up on this deployment." };
    const product = playProductPlan(snapshot.productId);
    if (!product) return { status: "ignored", message: "That purchase is not a Nidus plan." };
    const row = await rowForSnapshot(ctx, snapshot, args.tenantId);
    if (!row) {
      console.warn("[playBilling] subscription matches no company");
      return { status: "ignored", message: "That purchase belongs to another company." };
    }
    const live = playSubscriptionIsLive(snapshot.subscriptionState);
    if (
      row.playPurchaseToken &&
      row.playPurchaseToken !== snapshot.purchaseToken &&
      playSubscriptionIsLive(row.playStatus) &&
      !live
    ) {
      return { status: "ignored", message: "This company already has a newer Google Play subscription." };
    }
    if (live && (stripeLive(row) || appleLive(row))) {
      await writeAudit(ctx, {
        tenantId: row.tenantId,
        action: "billing.play_conflict",
        entityTable: "companyBilling",
        entityId: row._id,
        afterJson: JSON.stringify({ productId: snapshot.productId }),
      });
      return { status: "ignored", message: "This company already pays through another billing provider." };
    }
    const now = Date.now();
    const status = billingStatusFromPlay(snapshot.subscriptionState);
    const before = auditFields(row);
    await ctx.db.patch(row._id, {
      playPurchaseToken: snapshot.purchaseToken,
      playProductId: snapshot.productId,
      playStatus: snapshot.subscriptionState,
      playAutoRenew: snapshot.autoRenew,
      playSyncedAt: now,
      plan: product.plan,
      interval: product.interval,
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
        action: "billing.play_synced",
        entityTable: "companyBilling",
        entityId: row._id,
        beforeJson: JSON.stringify(before),
        afterJson: JSON.stringify({ ...auditFields(after), playStatus: snapshot.subscriptionState }),
      });
      await ctx.scheduler.runAfter(0, internal.billing.refreshUsage, { tenantId: row.tenantId });
    }
    return { status: "applied", plan: product.plan };
  },
});

/** Google Play Real-time Developer Notifications (Pub/Sub push webhook). */
export const receiveNotification = internalAction({
  args: { body: v.string(), bearerToken: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args): Promise<{ status: number; message: string }> => {
    const config = playBillingConfig();
    if (!config) return { status: 503, message: "not configured" };
    const authConfig = playPubSubAuthConfig();
    if (!authConfig) return { status: 503, message: "webhook auth not configured" };
    const token = args.bearerToken?.trim() ?? "";
    if (!token || !(await verifyPlayPubSubJwt(token, authConfig))) {
      return { status: 401, message: "unauthorized" };
    }
    const decoded = args.body.length <= 100_000 ? decodePlayNotification(args.body) : null;
    if (!decoded) return { status: 200, message: "ignored" };
    try {
      const snapshot = await fetchPlaySubscription(config, decoded.purchaseToken);
      if (!snapshot) return { status: 200, message: "unknown subscription" };
      const result = await ctx.runMutation(internal.playBilling.applySubscription, { snapshot, tenantId: null });
      if (result.status === "applied" && !snapshot.acknowledged) {
        await acknowledgePlaySubscription(config, snapshot.productId, snapshot.purchaseToken);
      }
      return { status: 200, message: result.status };
    } catch (error) {
      if (error instanceof PlayBillingError) {
        console.error(`[playBilling] notification failed: ${error.message}`);
        return { status: 500, message: "retry" };
      }
      throw error;
    }
  },
});
