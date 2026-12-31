/**
 * Plans, add-ons, soft caps, nonprofit pricing and operator comps (#97).
 * The catalog and the math live in `@itam/shared` (billing.ts); this file
 * stores state, answers Administration → Billing and the operator console,
 * and runs the usage and grant crons. Payments go through Stripe (#98,
 * `stripe.ts`); once a company has a subscription, Stripe owns its plan.
 */
import {
  ADDON_KEYS,
  ADDONS,
  addonsPurchasable,
  appStoreSubscriptionIsLive,
  assetCapState,
  canAddUser,
  DAY_MS,
  effectiveTimeZone,
  GRANT_REMINDER_DAYS,
  LOCAL_PREVIEW_SLUG,
  assetOverageMinor,
  hasAssetOverage,
  nextCapReachedAt,
  nextOverageTrack,
  overageAssets,
  NONPROFIT_ENABLED,
  NONPROFIT_PERCENT_MAX,
  NONPROFIT_PERCENT_MIN,
  paidPlan,
  PLANS,
  priceQuote,
  stripeSubscriptionIsLive,
  TAX_EXEMPT_ENABLED,
  type AddonKey,
  type PlanKey,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requireActor, requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import {
  appleIsLive,
  billingState,
  companyEntitlements,
  countActiveUsers,
  grantInput,
  loadBillingRow,
  loadGrantRows,
  nonprofitDefaultPercent,
  overageIsBilled,
  playIsLive,
  stripeIsLive,
  syncSsoMirror,
} from "./lib/billing";
import { companyEmailBrand } from "./lib/email/brand";
import { sendEmail } from "./lib/email/send";
import { grantEndingEmail } from "./lib/email/templates";
import { unsubscribeLinks } from "./lib/email/unsubscribe";
import { wantsBillingEmails } from "./lib/notifyPrefs";
import { itamError } from "./lib/errors";
import { publicCompanyUrl, signupPolicy } from "./lib/tenets";
import { stripeConfig } from "./lib/stripe";
import { appStoreSalesOpen } from "./lib/appStore";
import { taxExemptDetail } from "./billingTax";
import { companyBySlugUnsafe, requireReadyOperator } from "./platform";
import { addonKey, billingInterval, billingStatus, planKey } from "./validators";

type Reader = QueryCtx | MutationCtx;

const CUSTOM_CAP_MAX = 1_000_000;
const NOTE_MAX = 1000;
const REASON_MAX = 500;
const COUNT_PAGE = 1000;
const CRON_BATCH = 100;

/* -------------------------------- shared views ------------------------------- */

function itemLabel(grant: Pick<Doc<"billingGrants">, "kind" | "plan" | "addon">) {
  if (grant.kind === "plan" && grant.plan) return `${PLANS[grant.plan].label} plan`;
  if (grant.kind === "addon" && grant.addon) return `${ADDONS[grant.addon].label} add-on`;
  return "Unknown";
}

function grantIsOpen(grant: Doc<"billingGrants">, now: number) {
  return !grant.closedAt && (grant.endsAt === undefined || grant.endsAt > now);
}

/**
 * Pay-per-asset overage for the billing screens. Null on plans without it
 * (Free, Enterprise), which keep the soft cap. `reason` says why it is not
 * billed: App Store payers and trials keep the soft cap, a plan with no
 * Stripe subscription has nothing to bill, and a plan grant above the paid
 * plan is a comp.
 */
function overageView(row: Doc<"companyBilling">, effectivePlan: PlanKey | null, cap: number | null, now: number) {
  if (!hasAssetOverage(row.plan) || row.status === "canceled") return null;
  const billed = overageIsBilled(row, effectivePlan);
  const perAssetMinor = assetOverageMinor(row.plan, row.interval) ?? 0;
  const samePeriod = row.overagePeriodEnd === row.currentPeriodEnd && row.overagePlan === row.plan;
  const peak = billed && samePeriod ? (row.overagePeak ?? 0) : 0;
  const reason = billed
    ? null
    : appleIsLive(row)
      ? ("apple" as const)
      : playIsLive(row)
        ? ("google" as const)
        : row.status === "trialing"
          ? ("trial" as const)
          : !stripeIsLive(row)
            ? ("no_subscription" as const)
            : ("grant" as const);
  return {
    billed,
    reason,
    interval: row.interval,
    perAssetMinor,
    monthlyPerAssetMinor: assetOverageMinor(row.plan, "month") ?? 0,
    /** Over the allotment at the last recount. */
    current: overageAssets(row.assetCount ?? 0, cap),
    /** Highest this period: what the next invoice charges. */
    peak,
    estimateMinor: peak * perAssetMinor,
    reportedAt: row.overageReportedAt ?? null,
    periodEnd: row.currentPeriodEnd ?? null,
    checkedAt: row.usageCheckedAt ?? now,
  };
}

/** Everything both billing screens show, without the internal nonprofit note. */
async function billingView(ctx: Reader, company: Doc<"tenants">, now: number) {
  const row = await loadBillingRow(ctx, company._id);
  const entitlements = await companyEntitlements(ctx, company, now);
  const grants = row ? await loadGrantRows(ctx, company._id) : [];
  const defaultPercent = await nonprofitDefaultPercent(ctx);
  const userCount = await countActiveUsers(ctx, company._id);
  const assetCount = row?.assetCount ?? null;
  const assets =
    assetCount === null ? null : assetCapState(assetCount, entitlements.assetCap, row?.capReachedAt, now);
  const appleLive = Boolean(row?.appleOriginalTransactionId && appStoreSubscriptionIsLive(row.appleStatus));
  const googleLive = Boolean(row && playIsLive(row));
  const appStoreAvailable = await appStoreSalesOpen(ctx);
  const overage = row ? overageView(row, entitlements.plan, entitlements.assetCap, now) : null;
  const quote = row
    ? priceQuote(billingState(row), grants.map(grantInput), {
        now,
        nonprofitDefaultPercent: defaultPercent,
        overageAssets: overage?.billed ? overage.peak : 0,
      })
    : null;
  const nonprofit = NONPROFIT_ENABLED && row?.nonprofit
    ? {
        percent: row.nonprofit.percent ?? defaultPercent,
        usesDefault: row.nonprofit.percent === undefined,
        expiresAt: row.nonprofit.expiresAt ?? null,
        expired: row.nonprofit.expiresAt !== undefined && row.nonprofit.expiresAt <= now,
      }
    : null;
  return {
    row,
    grants,
    view: {
      legacy: entitlements.legacy,
      plan: row?.plan ?? null,
      effectivePlan: entitlements.plan,
      interval: row?.interval ?? null,
      status: row?.status ?? null,
      trialEndsAt: row?.trialEndsAt ?? null,
      currentPeriodEnd: row?.currentPeriodEnd ?? null,
      paidAddons: row?.addons ?? [],
      addons: entitlements.addons,
      entitlements: entitlements.has,
      assetCap: entitlements.assetCap,
      userCap: entitlements.userCap,
      assetCount,
      usageCheckedAt: row?.usageCheckedAt ?? null,
      assets,
      userCount,
      canInvite: canAddUser(userCount, entitlements.userCap),
      quote,
      overage,
      nonprofit,
      payment: {
        /** Stripe is set up on this deployment, so Admin → Billing can take payment. */
        available: stripeConfig() !== null,
        /** A live subscription: plan changes go to it instead of a new checkout. */
        subscribed: Boolean(row?.stripeSubscriptionId && stripeSubscriptionIsLive(row.stripeStatus)),
        /** The portal needs a Stripe customer. */
        canManage: Boolean(row?.stripeCustomerId),
        cancelAtPeriodEnd: row?.cancelAtPeriodEnd ?? false,
        /** First payment still going through (3-D Secure and the like). */
        incomplete: row?.stripeStatus === "incomplete",
        /** Who bills the company now: Stripe (web), Apple (App Store, #100), Google Play, or nobody yet. */
        source: appleLive
          ? ("apple" as const)
          : googleLive
            ? ("google" as const)
            : row?.stripeSubscriptionId && stripeSubscriptionIsLive(row.stripeStatus)
              ? ("stripe" as const)
              : null,
        /** New in-app purchases are open: set up on this deployment and turned on by an operator. */
        appStoreAvailable,
        apple: row?.appleOriginalTransactionId
          ? { live: appleLive, autoRenew: row.appleAutoRenew ?? true, productId: row.appleProductId ?? null, status: row.appleStatus ?? null }
          : null,
        google: row?.playPurchaseToken
          ? { live: googleLive, autoRenew: row.playAutoRenew ?? true, productId: row.playProductId ?? null, status: row.playStatus ?? null }
          : null,
      },
      taxExempt: TAX_EXEMPT_ENABLED && row?.taxExempt && (row.taxExempt.expiresAt === undefined || row.taxExempt.expiresAt > now)
        ? { kind: row.taxExempt.kind, expiresAt: row.taxExempt.expiresAt ?? null }
        : null,
      activeGrants: grants
        .filter((grant) => grantIsOpen(grant, now))
        .map((grant) => ({
          id: grant._id,
          kind: grant.kind,
          plan: grant.plan ?? null,
          addon: grant.addon ?? null,
          label: itemLabel(grant),
          endsAt: grant.endsAt ?? null,
        })),
    },
  };
}

/** Administration → Billing. Nonprofit pricing and grants are read-only here. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    return (await billingView(ctx, access.company, Date.now())).view;
  },
});

/**
 * The asset cap nudge for the app shell. Every signed-in person may ask;
 * it never says more than the plan, the cap, and where the company stands.
 */
export const capNotice = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireActor(ctx).catch(() => null);
    // Only people who add assets or run the company need the nudge.
    if (!access || !(access.permissions.includes("assets.write") || access.permissions.includes("admin.access"))) return null;
    const row = await loadBillingRow(ctx, access.company._id);
    if (!row || row.assetCount === undefined) return null;
    const now = Date.now();
    const entitlements = await companyEntitlements(ctx, access.company, now);
    const state = assetCapState(row.assetCount, entitlements.assetCap, row.capReachedAt, now);
    if (state.level === "none" || state.level === "ok") return null;
    // Stripe-billed paid plans pay per extra asset instead of the 30-day allowance.
    const overage = overageIsBilled(row, entitlements.plan)
      ? {
          perAssetMinor: assetOverageMinor(row.plan, row.interval) ?? 0,
          interval: row.interval,
          extra: overageAssets(row.assetCount, entitlements.assetCap),
        }
      : null;
    return {
      ...state,
      plan: entitlements.plan,
      planLabel: entitlements.plan ? PLANS[entitlements.plan].label : null,
      canManage: access.permissions.includes("admin.access"),
      overage,
    };
  },
});

/**
 * The app shell's payment banner (#98): a failed renewal, for the people who
 * can fix it. Says only that payment is due and whether a portal exists.
 */
export const paymentNotice = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireActor(ctx).catch(() => null);
    if (!access || !access.permissions.includes("admin.access")) return null;
    const row = await loadBillingRow(ctx, access.company._id);
    if (!row || row.status !== "past_due") return null;
    const apple = Boolean(row.appleOriginalTransactionId && appStoreSubscriptionIsLive(row.appleStatus));
    const google = playIsLive(row);
    // An App Store or Google Play renewal is fixed in the payer's store account, not in the Stripe portal.
    return {
      status: row.status,
      canManage: !apple && !google && Boolean(row.stripeCustomerId),
      source: apple ? ("apple" as const) : google ? ("google" as const) : ("stripe" as const),
    };
  },
});

/**
 * The app shell's trial banner (#99): days left on a trial Nidus runs (no
 * live Stripe subscription yet), for admins, who can choose a plan.
 */
export const trialNotice = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireActor(ctx).catch(() => null);
    if (!access || !access.permissions.includes("admin.access")) return null;
    const row = await loadBillingRow(ctx, access.company._id);
    if (!row || row.status !== "trialing" || !row.trialEndsAt) return null;
    if (row.stripeSubscriptionId && stripeSubscriptionIsLive(row.stripeStatus)) return null;
    if (row.appleOriginalTransactionId && appStoreSubscriptionIsLive(row.appleStatus)) return null;
    if (playIsLive(row)) return null;
    return { plan: row.plan, planLabel: PLANS[row.plan].label, trialEndsAt: row.trialEndsAt };
  },
});

/* ------------------------------- operator views ------------------------------ */

async function operatorCompany(ctx: Reader, slug: string) {
  const company = await companyBySlugUnsafe(ctx, slug);
  if (!company) throw itamError("NOT_FOUND", "Company was not found.");
  if (company.slug === LOCAL_PREVIEW_SLUG) {
    throw itamError("BAD_REQUEST", "The localhost preview company is not managed here.");
  }
  return company;
}

export const operatorView = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    await requireReadyOperator(ctx);
    const company = await operatorCompany(ctx, args.slug);
    const now = Date.now();
    const { row, grants, view } = await billingView(ctx, company, now);
    const history = [];
    for (const grant of grants) {
      const by = await ctx.db.get(grant.grantedByOperatorId);
      const closedBy = grant.closedByOperatorId ? await ctx.db.get(grant.closedByOperatorId) : null;
      history.push({
        id: grant._id,
        kind: grant.kind,
        plan: grant.plan ?? null,
        addon: grant.addon ?? null,
        label: itemLabel(grant),
        endsAt: grant.endsAt ?? null,
        reason: grant.reason,
        grantedAt: grant.grantedAt,
        grantedBy: by?.displayName ?? "Operator",
        active: grantIsOpen(grant, now),
        closedAt: grant.closedAt ?? null,
        closeReason: grant.closeReason ?? null,
        closedBy: closedBy?.displayName ?? null,
      });
    }
    const nonprofitBy = row?.nonprofit ? await ctx.db.get(row.nonprofit.setByOperatorId) : null;
    return {
      ...view,
      customAssetCap: row?.customAssetCap ?? null,
      customUserCap: row?.customUserCap ?? null,
      // A legacy company had the standalone SSO flag; offer it as the starting add-on.
      legacySso: view.legacy ? Boolean(company.ssoAddonEnabled ?? company.entraDirectoryId) : null,
      nonprofitEnabled: NONPROFIT_ENABLED,
      nonprofitDefaultPercent: await nonprofitDefaultPercent(ctx),
      nonprofitDetail: row?.nonprofit
        ? {
            note: row.nonprofit.note,
            setAt: row.nonprofit.setAt,
            setBy: nonprofitBy?.displayName ?? "Operator",
            percent: row.nonprofit.percent ?? null,
          }
        : null,
      grants: history,
      stripe: row?.stripeCustomerId
        ? {
            customerId: row.stripeCustomerId,
            subscriptionId: row.stripeSubscriptionId ?? null,
            status: row.stripeStatus ?? null,
            syncedAt: row.stripeSyncedAt ?? null,
            livemode: stripeConfig()?.livemode ?? false,
          }
        : null,
      taxExemptEnabled: TAX_EXEMPT_ENABLED,
      taxExemptDetail: row ? await taxExemptDetail(ctx, row) : null,
    };
  },
});

/* ----------------------------- operator mutations ---------------------------- */

function cleanCap(value: number | null, label: string) {
  if (value === null) return undefined;
  if (!Number.isInteger(value) || value < 1 || value > CUSTOM_CAP_MAX) {
    throw itamError("BAD_REQUEST", `${label} must be a whole number from 1 to ${CUSTOM_CAP_MAX.toLocaleString("en-US")}, or empty for no cap.`);
  }
  return value;
}

function cleanTime(value: number | null, label: string) {
  if (value === null) return undefined;
  if (!Number.isFinite(value) || value <= 0) throw itamError("BAD_REQUEST", `${label} is not a valid date.`);
  return Math.floor(value);
}

function requireNonprofitOn() {
  if (!NONPROFIT_ENABLED) throw itamError("BAD_REQUEST", "Nonprofit pricing is turned off.");
}

function cleanPercent(value: number | null) {
  if (value === null) return undefined;
  if (!Number.isInteger(value) || value < NONPROFIT_PERCENT_MIN || value > NONPROFIT_PERCENT_MAX) {
    throw itamError("BAD_REQUEST", `The discount must be a whole percentage from ${NONPROFIT_PERCENT_MIN} to ${NONPROFIT_PERCENT_MAX}.`);
  }
  return value;
}

function auditBilling(row: Doc<"companyBilling"> | null) {
  if (!row) return { legacy: true };
  return {
    plan: row.plan,
    interval: row.interval,
    addons: row.addons,
    status: row.status,
    trialEndsAt: row.trialEndsAt ?? null,
    currentPeriodEnd: row.currentPeriodEnd ?? null,
    customAssetCap: row.customAssetCap ?? null,
    customUserCap: row.customUserCap ?? null,
  };
}

async function requireBillingRow(ctx: Reader, company: Doc<"tenants">) {
  const row = await loadBillingRow(ctx, company._id);
  if (!row) {
    throw itamError("BAD_REQUEST", "This company is on legacy terms. Choose a plan for it first.");
  }
  return row;
}

/**
 * Moves a company onto a plan, or changes it. A legacy company gets its
 * first billing row here. Add-ons are stored only below Business, since
 * Business and above include them all.
 */
export const setPlan = mutation({
  args: {
    slug: v.string(),
    plan: planKey,
    interval: billingInterval,
    addons: v.array(addonKey),
    status: billingStatus,
    trialEndsAt: v.union(v.number(), v.null()),
    currentPeriodEnd: v.union(v.number(), v.null()),
    customAssetCap: v.union(v.number(), v.null()),
    customUserCap: v.union(v.number(), v.null()),
  },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const company = await operatorCompany(ctx, args.slug);
    const existing = await loadBillingRow(ctx, company._id);
    const enterprise = args.plan === "enterprise";
    const addons = addonsPurchasable(args.plan) ? ADDON_KEYS.filter((addon) => args.addons.includes(addon)) : [];
    const trialEndsAt = args.status === "trialing" ? cleanTime(args.trialEndsAt, "Trial end") : undefined;
    if (args.status === "trialing" && trialEndsAt === undefined) {
      throw itamError("BAD_REQUEST", "A trial needs an end date.");
    }
    const fields = {
      plan: args.plan,
      interval: args.interval,
      addons,
      status: args.status,
      trialEndsAt,
      // A new trial end gets its own reminder.
      trialReminderSentAt: existing && existing.trialEndsAt === trialEndsAt ? existing.trialReminderSentAt : undefined,
      currentPeriodEnd: cleanTime(args.currentPeriodEnd, "Renewal date"),
      customAssetCap: enterprise ? cleanCap(args.customAssetCap, "The asset cap") : undefined,
      customUserCap: enterprise ? cleanCap(args.customUserCap, "The user cap") : undefined,
      updatedByOperatorId: operator._id,
    };
    const now = Date.now();
    let billingId: Id<"companyBilling">;
    if (existing) {
      await ctx.db.patch(existing._id, { ...fields, updatedAt: now });
      billingId = existing._id;
    } else {
      billingId = await ctx.db.insert("companyBilling", { tenantId: company._id, ...fields, createdAt: now, updatedAt: now });
    }
    await syncSsoMirror(ctx, company._id, now);
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: existing ? "platform.billing_updated" : "platform.billing_started",
      entityTable: "companyBilling",
      entityId: billingId,
      beforeJson: JSON.stringify(auditBilling(existing)),
      afterJson: JSON.stringify({ ...auditBilling(await ctx.db.get(billingId)), slug: company.slug }),
    });
    await ctx.scheduler.runAfter(0, internal.billing.refreshUsage, { tenantId: company._id });
    return { slug: company.slug };
  },
});

/**
 * Nonprofit pricing, after support checked eligibility outside Nidus. The
 * percentage is optional (null uses the platform default). Changes apply at
 * the next renewal; the note is internal and never shown to the company.
 */
export const setNonprofit = mutation({
  args: {
    slug: v.string(),
    percent: v.union(v.number(), v.null()),
    expiresAt: v.union(v.number(), v.null()),
    note: v.string(),
  },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    requireNonprofitOn();
    const company = await operatorCompany(ctx, args.slug);
    const row = await requireBillingRow(ctx, company);
    const note = args.note.trim();
    if (!note) throw itamError("BAD_REQUEST", "Add a note: the registration number and how it was verified.");
    if (note.length > NOTE_MAX) throw itamError("BAD_REQUEST", `Keep the note under ${NOTE_MAX} characters.`);
    const now = Date.now();
    const percent = cleanPercent(args.percent);
    const expiresAt = cleanTime(args.expiresAt, "Verification expiry");
    if (expiresAt !== undefined && expiresAt <= now) throw itamError("BAD_REQUEST", "The verification expiry must be in the future.");
    const nonprofit = {
      ...(percent !== undefined ? { percent } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      note,
      setAt: now,
      setByOperatorId: operator._id,
    };
    await ctx.db.patch(row._id, { nonprofit, updatedByOperatorId: operator._id, updatedAt: now });
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: row.nonprofit ? "platform.nonprofit_updated" : "platform.nonprofit_enabled",
      entityTable: "companyBilling",
      entityId: row._id,
      ...(row.nonprofit ? { beforeJson: JSON.stringify(nonprofitAudit(row.nonprofit)) } : {}),
      afterJson: JSON.stringify({ ...nonprofitAudit(nonprofit), slug: company.slug }),
    });
    // The coupon on a Stripe subscription follows; it changes the next invoice, never the current term.
    await ctx.scheduler.runAfter(0, internal.stripe.reconcile, { tenantId: company._id });
    return { slug: company.slug };
  },
});

function nonprofitAudit(value: NonNullable<Doc<"companyBilling">["nonprofit"]>) {
  return { percent: value.percent ?? null, expiresAt: value.expiresAt ?? null, note: value.note };
}

export const removeNonprofit = mutation({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const company = await operatorCompany(ctx, args.slug);
    const row = await requireBillingRow(ctx, company);
    if (!row.nonprofit) return { slug: company.slug };
    await ctx.db.patch(row._id, { nonprofit: undefined, updatedByOperatorId: operator._id, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: "platform.nonprofit_removed",
      entityTable: "companyBilling",
      entityId: row._id,
      beforeJson: JSON.stringify(nonprofitAudit(row.nonprofit)),
      afterJson: JSON.stringify({ slug: company.slug }),
    });
    await ctx.scheduler.runAfter(0, internal.stripe.reconcile, { tenantId: company._id });
    return { slug: company.slug };
  },
});

export const setNonprofitDefault = mutation({
  args: { percent: v.number() },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    requireNonprofitOn();
    const percent = cleanPercent(args.percent) as number;
    const row = await ctx.db
      .query("platformSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    const before = row?.nonprofitDiscountPercent ?? null;
    const now = Date.now();
    let id: Id<"platformSettings">;
    if (row) {
      await ctx.db.patch(row._id, { nonprofitDiscountPercent: percent, updatedAt: now });
      id = row._id;
    } else {
      id = await ctx.db.insert("platformSettings", { key: "global", settingsJson: "{}", nonprofitDiscountPercent: percent, updatedAt: now });
    }
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.nonprofit_default_set",
      entityTable: "platformSettings",
      entityId: id,
      beforeJson: JSON.stringify({ percent: before }),
      afterJson: JSON.stringify({ percent }),
    });
    return { percent };
  },
});

/** A comp: a plan or an add-on for free, until a date or permanently. */
export const addGrant = mutation({
  args: {
    slug: v.string(),
    kind: v.union(v.literal("plan"), v.literal("addon")),
    plan: v.optional(planKey),
    addon: v.optional(addonKey),
    /** Null means permanent. */
    endsAt: v.union(v.number(), v.null()),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const company = await operatorCompany(ctx, args.slug);
    await requireBillingRow(ctx, company);
    const reason = args.reason.trim();
    if (!reason) throw itamError("BAD_REQUEST", "Add a reason for the grant.");
    if (reason.length > REASON_MAX) throw itamError("BAD_REQUEST", `Keep the reason under ${REASON_MAX} characters.`);
    const now = Date.now();
    const endsAt = cleanTime(args.endsAt, "End date");
    if (endsAt !== undefined && endsAt <= now) throw itamError("BAD_REQUEST", "The end date must be in the future.");
    let item: { kind: "plan"; plan: PlanKey } | { kind: "addon"; addon: AddonKey };
    if (args.kind === "plan") {
      if (!args.plan || args.plan === "free") throw itamError("BAD_REQUEST", "Choose a paid plan to grant.");
      item = { kind: "plan", plan: args.plan };
    } else {
      if (!args.addon) throw itamError("BAD_REQUEST", "Choose an add-on to grant.");
      item = { kind: "addon", addon: args.addon };
    }
    const grantId = await ctx.db.insert("billingGrants", {
      tenantId: company._id,
      ...item,
      ...(endsAt !== undefined ? { endsAt } : {}),
      reason,
      grantedByOperatorId: operator._id,
      grantedAt: now,
    });
    await syncSsoMirror(ctx, company._id, now);
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: "platform.billing_grant_added",
      entityTable: "billingGrants",
      entityId: grantId,
      afterJson: JSON.stringify({ ...item, endsAt: endsAt ?? null, reason, slug: company.slug }),
    });
    await ctx.scheduler.runAfter(0, internal.billing.refreshUsage, { tenantId: company._id });
    return { grantId };
  },
});

/** Ends a grant now. The company falls back to what it pays for; nothing is deleted. */
export const removeGrant = mutation({
  args: { grantId: v.id("billingGrants") },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const grant = await ctx.db.get(args.grantId);
    if (!grant) throw itamError("NOT_FOUND", "That grant was not found.");
    const now = Date.now();
    if (!grantIsOpen(grant, now)) return { removed: false };
    await ctx.db.patch(grant._id, { closedAt: now, closeReason: "removed", closedByOperatorId: operator._id });
    await syncSsoMirror(ctx, grant.tenantId, now);
    await writeAudit(ctx, {
      tenantId: grant.tenantId,
      actorOperatorId: operator._id,
      action: "platform.billing_grant_removed",
      entityTable: "billingGrants",
      entityId: grant._id,
      beforeJson: JSON.stringify({ kind: grant.kind, plan: grant.plan ?? null, addon: grant.addon ?? null, endsAt: grant.endsAt ?? null }),
    });
    await ctx.scheduler.runAfter(0, internal.billing.refreshUsage, { tenantId: grant.tenantId });
    return { removed: true };
  },
});

/* ----------------------------------- usage ----------------------------------- */

export const countAssetsPage = internalQuery({
  args: { tenantId: v.id("tenants"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("assets")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", args.tenantId).eq("isArchived", false))
      .paginate({ numItems: COUNT_PAGE, cursor: args.cursor });
    return { count: page.page.length, isDone: page.isDone, cursor: page.continueCursor };
  },
});

export const storeUsage = internalMutation({
  args: { tenantId: v.id("tenants"), assetCount: v.number() },
  handler: async (ctx, args) => {
    const row = await loadBillingRow(ctx, args.tenantId);
    const company = await ctx.db.get(args.tenantId);
    if (!row || !company) return null;
    const now = Date.now();
    const entitlements = await companyEntitlements(ctx, company, now);
    const capReachedAt = nextCapReachedAt(args.assetCount, entitlements.assetCap, row.capReachedAt, now);
    // Pay-per-asset overage: keep the period's peak and send it to Stripe's meter when it changed.
    const stripeLive = stripeIsLive(row);
    const next = nextOverageTrack(
      {
        periodEnd: row.overagePeriodEnd ?? null,
        plan: row.overagePlan ?? null,
        peak: row.overagePeak ?? 0,
        reported: row.overageReported ?? null,
      },
      {
        periodEnd: row.currentPeriodEnd ?? null,
        plan: row.plan,
        overage: overageAssets(args.assetCount, entitlements.assetCap),
        billed: overageIsBilled(row, entitlements.plan),
      },
    );
    const report = next.send && stripeLive;
    const seq = (row.overageSeq ?? 0) + (report ? 1 : 0);
    await ctx.db.patch(row._id, {
      assetCount: args.assetCount,
      userCount: await countActiveUsers(ctx, args.tenantId),
      usageCheckedAt: now,
      capReachedAt: capReachedAt ?? undefined,
      overagePeriodEnd: next.track.periodEnd ?? undefined,
      overagePlan: next.track.plan ?? undefined,
      overagePeak: next.track.peak,
      overageReported: next.track.reported ?? undefined,
      overageSeq: seq,
    });
    if (report) {
      await ctx.scheduler.runAfter(0, internal.stripe.reportOverage, { tenantId: args.tenantId, value: next.desired, seq });
    }
    if (capReachedAt !== null && row.capReachedAt === undefined) {
      await writeAudit(ctx, {
        tenantId: args.tenantId,
        action: "billing.asset_cap_reached",
        entityTable: "companyBilling",
        entityId: row._id,
        metadataJson: JSON.stringify({ assetCount: args.assetCount, cap: entitlements.assetCap }),
      });
    }
    return null;
  },
});

/** Counts active assets in pages, then stores the count and the cap-reached time. */
export const refreshUsage = internalAction({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args) => {
    let cursor: string | null = null;
    let total = 0;
    for (;;) {
      const page: { count: number; isDone: boolean; cursor: string } = await ctx.runQuery(internal.billing.countAssetsPage, {
        tenantId: args.tenantId,
        cursor,
      });
      total += page.count;
      if (page.isDone) break;
      cursor = page.cursor;
    }
    await ctx.runMutation(internal.billing.storeUsage, { tenantId: args.tenantId, assetCount: total });
    return null;
  },
});

/** Hourly: recount every company on a plan. */
export const refreshAllUsage = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const page = await ctx.db.query("companyBilling").paginate({ numItems: CRON_BATCH, cursor: args.cursor ?? null });
    for (const row of page.page) {
      await ctx.scheduler.runAfter(0, internal.billing.refreshUsage, { tenantId: row.tenantId });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.billing.refreshAllUsage, { cursor: page.continueCursor });
    }
    return null;
  },
});

/* ----------------------------------- grants ---------------------------------- */

/**
 * Hourly: ends timed grants whose date has passed (the company falls back to
 * what it pays for, never losing data) and emails the owner 7 days before.
 */
export const processGrants = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db
      .query("billingGrants")
      .withIndex("by_closed_and_ends", (q) => q.eq("closedAt", undefined).gt("endsAt", 0).lte("endsAt", now))
      .take(CRON_BATCH);
    const touched = new Set<Id<"tenants">>();
    for (const grant of due) {
      await ctx.db.patch(grant._id, { closedAt: now, closeReason: "expired" });
      touched.add(grant.tenantId);
      await writeAudit(ctx, {
        tenantId: grant.tenantId,
        action: "platform.billing_grant_expired",
        entityTable: "billingGrants",
        entityId: grant._id,
        beforeJson: JSON.stringify({ kind: grant.kind, plan: grant.plan ?? null, addon: grant.addon ?? null, endsAt: grant.endsAt ?? null }),
      });
    }
    for (const tenantId of touched) {
      await syncSsoMirror(ctx, tenantId, now);
      await ctx.scheduler.runAfter(0, internal.billing.refreshUsage, { tenantId });
    }
    const soon = await ctx.db
      .query("billingGrants")
      .withIndex("by_closed_and_ends", (q) =>
        q.eq("closedAt", undefined).gt("endsAt", now).lte("endsAt", now + GRANT_REMINDER_DAYS * DAY_MS),
      )
      .take(CRON_BATCH);
    for (const grant of soon) {
      if (grant.reminderSentAt !== undefined) continue;
      await ctx.db.patch(grant._id, { reminderSentAt: now });
      await ctx.scheduler.runAfter(0, internal.billing.sendGrantReminder, { grantId: grant._id });
    }
    if (due.length === CRON_BATCH) {
      await ctx.scheduler.runAfter(0, internal.billing.processGrants, {});
    }
    return { expired: due.length };
  },
});

export const grantReminderContext = internalQuery({
  args: { grantId: v.id("billingGrants") },
  handler: async (ctx, args) => {
    const grant = await ctx.db.get(args.grantId);
    if (!grant || grant.closedAt || grant.endsAt === undefined) return null;
    const company = await ctx.db.get(grant.tenantId);
    if (!company || company.status !== "active" || !company.ownerUserId) return null;
    const owner = await ctx.db.get(company.ownerUserId);
    if (!owner || owner.isArchived || !owner.accountEnabled || !owner.email) return null;
    if (!(await wantsBillingEmails(ctx, company._id, owner._id))) return null;
    const row = await loadBillingRow(ctx, company._id);
    // What they fall back to: the paid plan (Free when canceled), plus any other grant that outlives this one.
    const fallback = row ? `the ${PLANS[paidPlan(billingState(row))].label} plan` : "your current plan";
    const policy = await signupPolicy(ctx);
    const base = publicCompanyUrl(company.slug, policy.apexDomain);
    const endsOn = new Date(grant.endsAt).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: effectiveTimeZone(company.timeZone),
    });
    return {
      to: owner.email,
      userId: owner._id as string,
      baseUrl: base,
      tenantId: company._id,
      brand: await companyEmailBrand(ctx, company),
      what: `the ${itemLabel(grant)}`,
      endsOn,
      fallback,
      billingUrl: base ? `${base}/admin/billing` : null,
    };
  },
});

export const sendGrantReminder = internalAction({
  args: { grantId: v.id("billingGrants") },
  handler: async (ctx, args) => {
    const context = await ctx.runQuery(internal.billing.grantReminderContext, args);
    if (!context) return null;
    const { footer, headers } = await unsubscribeLinks({
      userId: context.userId,
      list: "billing",
      baseUrl: context.baseUrl,
      reason: `You got this because you own the ${context.brand.name} workspace.`,
    });
    const rendered = grantEndingEmail(context.brand, {
      what: context.what,
      endsOn: context.endsOn,
      fallback: context.fallback,
      billingUrl: context.billingUrl,
      footer,
    });
    const result = await sendEmail({
      to: context.to,
      ...rendered,
      ...(headers ? { headers } : {}),
      category: "billing_grant_ending",
      idempotencyKey: `grant-ending:${args.grantId}`,
    });
    await ctx.runMutation(internal.emails.logEmail, {
      category: "billing_grant_ending",
      to: context.to,
      tenantId: context.tenantId,
      result,
    });
    return null;
  },
});
