/**
 * Plans, add-ons and limits (#97). The one source of truth for what each
 * plan costs, what it includes, and how soft caps behave. Convex enforces it
 * (lib/billing.ts); the web app and the pricing page read it.
 *
 * Caps are soft: Nidus warns and nudges, it never blocks asset work. The only
 * hard limit is the user cap on Free and Starter, which blocks a new invite
 * and never touches existing users.
 */

import type { CompanyFeature } from "./projects";

/* ---------------------------------- catalog ---------------------------------- */

export const PLAN_KEYS = ["free", "starter", "team", "business", "enterprise"] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

export const ADDON_KEYS = ["entra", "datto", "freshdesk"] as const;
export type AddonKey = (typeof ADDON_KEYS)[number];

export const BILLING_INTERVALS = ["month", "year"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export const BILLING_STATUSES = ["trialing", "active", "past_due", "canceled"] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];

/** What a company may use. Plans and add-ons each turn some of these on. */
export const ENTITLEMENTS = ["sso", "intune", "datto", "freshdesk", "reports", "branding", "auditExport"] as const;
export type Entitlement = (typeof ENTITLEMENTS)[number];

export const BILLING_CURRENCY = "USD";
/** Yearly billing is ten months for twelve. */
export const YEARLY_MONTHS = 10;

export type PlanDetails = {
  label: string;
  /** Monthly price in cents. Null means custom (Enterprise). */
  monthlyMinor: number | null;
  /** Active (non-archived) assets. Null means no cap. */
  assetCap: number | null;
  /** Active users who can sign in. Null means no cap. */
  userCap: number | null;
  /** Business and above include every add-on. */
  includesAllAddons: boolean;
  /** Plan-level entitlements (add-on entitlements come from `ADDON_ENTITLEMENTS`). */
  entitlements: readonly Entitlement[];
  summary: string;
};

export const PLANS: Record<PlanKey, PlanDetails> = {
  free: {
    label: "Free",
    monthlyMinor: 0,
    assetCap: 50,
    userCap: 1,
    includesAllAddons: false,
    entitlements: [],
    summary: "One person tracking up to 50 assets.",
  },
  starter: {
    label: "Starter",
    monthlyMinor: 4900,
    assetCap: 250,
    userCap: 5,
    includesAllAddons: false,
    entitlements: ["reports", "branding"],
    summary: "A small IT team with reports and your own branding.",
  },
  team: {
    label: "Team",
    monthlyMinor: 12900,
    assetCap: 1000,
    userCap: null,
    includesAllAddons: false,
    entitlements: ["reports", "branding"],
    summary: "Unlimited users for a growing fleet.",
  },
  business: {
    label: "Business",
    monthlyMinor: 29900,
    assetCap: 3000,
    userCap: null,
    includesAllAddons: true,
    entitlements: ["reports", "branding", "auditExport"],
    summary: "Every add-on included, plus audit export.",
  },
  enterprise: {
    label: "Enterprise / MSP",
    monthlyMinor: null,
    assetCap: null,
    userCap: null,
    includesAllAddons: true,
    entitlements: ["reports", "branding", "auditExport"],
    summary: "Custom limits and terms for large fleets and MSPs.",
  },
};

export const ADDON_MONTHLY_MINOR = 2000;
export const ADDON_YEARLY_MINOR = 20000;

export const ADDONS: Record<AddonKey, { label: string; description: string; entitlements: readonly Entitlement[] }> = {
  entra: {
    label: "Microsoft Entra",
    description: "Single sign-on, directory people sync and Intune device discovery, together.",
    entitlements: ["sso", "intune"],
  },
  datto: {
    label: "Device management",
    description: "Device discovery from Datto RMM, Jamf Pro, Kandji, Google Workspace (ChromeOS devices), and network scanners.",
    entitlements: ["datto"],
  },
  freshdesk: {
    label: "Ticketing",
    description: "Support tickets from Freshdesk, HaloPSA, ConnectWise, Autotask, Zendesk, and Jira Service Management, linked to assets and replacement reviews.",
    entitlements: ["freshdesk"],
  },
};

export const ENTITLEMENT_LABELS: Record<Entitlement, string> = {
  sso: "Microsoft Entra single sign-on",
  intune: "Intune discovery",
  datto: "Datto RMM discovery",
  freshdesk: "Ticketing integrations",
  reports: "Reports and budgets",
  branding: "Your own branding",
  auditExport: "Audit export",
};

/** The plan or add-on that unlocks an entitlement, for upgrade prompts. */
export function entitlementSource(entitlement: Entitlement): { kind: "addon"; addon: AddonKey } | { kind: "plan"; plan: PlanKey } {
  for (const addon of ADDON_KEYS) {
    if (ADDONS[addon].entitlements.includes(entitlement)) return { kind: "addon", addon };
  }
  return { kind: "plan", plan: PLAN_KEYS.find((plan) => PLANS[plan].entitlements.includes(entitlement)) ?? "enterprise" };
}

/** A short "needs ..." message for an entitlement the company does not have. */
export function entitlementMissingMessage(entitlement: Entitlement) {
  const source = entitlementSource(entitlement);
  const what = ENTITLEMENT_LABELS[entitlement];
  return source.kind === "addon"
    ? `${what} needs the ${ADDONS[source.addon].label} add-on or the Business plan. An admin can upgrade in Administration → Billing.`
    : `${what} needs the ${PLANS[source.plan].label} plan or higher. An admin can upgrade in Administration → Billing.`;
}

/** Where an entitlement is sold, for marketing copy: "the Microsoft Entra add-on or the Business plan". */
export function entitlementAvailability(entitlement: Entitlement): string {
  const source = entitlementSource(entitlement);
  return source.kind === "addon"
    ? `the ${ADDONS[source.addon].label} add-on or the ${PLANS.business.label} plan`
    : `the ${PLANS[source.plan].label} plan or higher`;
}

export function isPlanKey(value: string): value is PlanKey {
  return (PLAN_KEYS as readonly string[]).includes(value);
}

export function isAddonKey(value: string): value is AddonKey {
  return (ADDON_KEYS as readonly string[]).includes(value);
}

export function planRank(plan: PlanKey) {
  return PLAN_KEYS.indexOf(plan);
}

/** Add-ons are sold below Business only; Business and above include them. */
export function addonsPurchasable(plan: PlanKey) {
  return !PLANS[plan].includesAllAddons;
}

/** Plan price for one billing period in cents, or null when custom. */
export function planPriceMinor(plan: PlanKey, interval: BillingInterval): number | null {
  const monthly = PLANS[plan].monthlyMinor;
  if (monthly === null) return null;
  return interval === "year" ? monthly * YEARLY_MONTHS : monthly;
}

export function addonPriceMinor(interval: BillingInterval) {
  return interval === "year" ? ADDON_YEARLY_MINOR : ADDON_MONTHLY_MINOR;
}

/* --------------------------------- overage --------------------------------- */

/**
 * Pay-per-asset overage (Jonathen, 2026-11-22). Stripe-billed Starter, Team
 * and Business pay for each active asset over the plan's allotment instead of
 * sitting at a soft cap. Priced a little above the plan's own per-asset rate,
 * so a bigger plan is the better deal once the overage grows. Billed in
 * arrears on the peak count of the billing period; yearly plans pay it at the
 * yearly renewal at ten months' rate, like the plans. Free must upgrade, and
 * App Store payers keep the soft cap (StoreKit cannot meter).
 */
export const ASSET_OVERAGE_MONTHLY_MINOR: Partial<Record<PlanKey, number>> = {
  starter: 25,
  team: 15,
  business: 10,
};

export function hasAssetOverage(plan: PlanKey) {
  return ASSET_OVERAGE_MONTHLY_MINOR[plan] !== undefined;
}

/** Price of one extra asset for a billing period, in cents, or null when the plan has no overage. */
export function assetOverageMinor(plan: PlanKey, interval: BillingInterval): number | null {
  const monthly = ASSET_OVERAGE_MONTHLY_MINOR[plan];
  if (monthly === undefined) return null;
  return interval === "year" ? monthly * YEARLY_MONTHS : monthly;
}

/** Active assets over the allotment. */
export function overageAssets(count: number, cap: number | null) {
  return cap === null ? 0 : Math.max(0, count - cap);
}

/**
 * Whether overage is billed right now: a live Stripe subscription (not the
 * App Store, not an operator-set plan), not in a trial, on a plan with an
 * overage price, and no plan grant above what the company pays for (a comp's
 * allotment is free).
 */
export function overageBilled(input: {
  stripeLive: boolean;
  appleLive: boolean;
  status: BillingStatus;
  paidPlan: PlanKey;
  effectivePlan: PlanKey | null;
}) {
  return (
    input.stripeLive &&
    !input.appleLive &&
    (input.status === "active" || input.status === "past_due") &&
    hasAssetOverage(input.paidPlan) &&
    input.effectivePlan === input.paidPlan
  );
}

export type OverageTrack = {
  periodEnd: number | null;
  plan: PlanKey | null;
  peak: number;
  /** The value Stripe's meter holds for the period, or null when nothing was sent. */
  reported: number | null;
};

/**
 * The overage peak after a recount, and the value Stripe's meter should hold.
 * The meter keeps the last value sent in a period, so Nidus sends the
 * period's peak. A new period (a new `currentPeriodEnd`) or a plan change
 * starts the peak again from the current overage. When overage is not
 * billed the meter should hold 0. `send` is true when Stripe needs a new value.
 */
export function nextOverageTrack(
  previous: OverageTrack,
  current: { periodEnd: number | null; plan: PlanKey; overage: number; billed: boolean },
): { track: OverageTrack; desired: number; send: boolean } {
  const samePeriod = previous.periodEnd === current.periodEnd && previous.plan === current.plan;
  const base = samePeriod ? previous.peak : 0;
  const peak = current.billed ? Math.max(base, current.overage) : 0;
  const reported = samePeriod ? previous.reported : null;
  // Nothing was ever sent and nothing is owed: no call needed.
  const send = reported === null ? peak > 0 : reported !== peak;
  return { track: { periodEnd: current.periodEnd, plan: current.plan, peak, reported }, desired: peak, send };
}

/** A month on a plan at this many active assets, plan price plus overage, in cents. Null when custom. */
export function monthlyCostAt(plan: PlanKey, assets: number): number | null {
  const base = planPriceMinor(plan, "month");
  if (base === null) return null;
  const extra = overageAssets(assets, PLANS[plan].assetCap);
  if (extra === 0) return base;
  const perAsset = assetOverageMinor(plan, "month");
  return perAsset === null ? null : base + extra * perAsset;
}

/** The cheapest bigger self-serve plan, when it costs less per month than this one at this size. */
export function cheaperPlanAt(plan: PlanKey, assets: number): PlanKey | null {
  const current = monthlyCostAt(plan, assets);
  if (current === null) return null;
  let best: { plan: PlanKey; cost: number } | null = null;
  for (const candidate of ["starter", "team", "business"] as const) {
    if (planRank(candidate) <= planRank(plan)) continue;
    const cost = monthlyCostAt(candidate, assets);
    if (cost !== null && cost < current && (best === null || cost < best.cost)) best = { plan: candidate, cost };
  }
  return best?.plan ?? null;
}

/** "$0.25 per extra asset a month", for plan cards and the billing page. */
export function assetOverageLabel(plan: PlanKey, interval: BillingInterval = "month") {
  const minor = assetOverageMinor(plan, interval);
  if (minor === null) return null;
  return `${formatPriceMinor(minor)} per extra asset a ${interval}`;
}

/* --------------------------------- state ----------------------------------- */

/** The subscription a company pays for (`companyBilling`). */
export type BillingState = {
  plan: PlanKey;
  interval: BillingInterval;
  addons: readonly AddonKey[];
  status: BillingStatus;
  trialEndsAt?: number | null;
  currentPeriodEnd?: number | null;
  /** Enterprise only. Null or unset means no cap. */
  customAssetCap?: number | null;
  customUserCap?: number | null;
  nonprofit?: NonprofitState | null;
};

/** Nonprofit pricing, turned on by an operator after support checks eligibility. */
export type NonprofitState = {
  /** Null means the platform default. */
  percent: number | null;
  /** Verification expiry. Null means it does not expire. */
  expiresAt: number | null;
};

/** An operator comp: a plan or an add-on for free, until a date or for good. */
export type BillingGrant = {
  kind: "plan" | "addon";
  plan?: PlanKey | null;
  addon?: AddonKey | null;
  /** Null means permanent. */
  endsAt?: number | null;
  /** Set when an operator removed it or the cron ended it. */
  closedAt?: number | null;
};

/**
 * Nonprofit pricing is off (2026-11-14): no discount is priced, shown, or
 * sent to Stripe, and operators cannot turn it on. Grants are unaffected.
 * Stored nonprofit rows stay so it can come back.
 */
export const NONPROFIT_ENABLED = false;

export const NONPROFIT_DEFAULT_PERCENT = 25;
export const NONPROFIT_PERCENT_MIN = 1;
export const NONPROFIT_PERCENT_MAX = 90;
/** Grant length presets on the operator console, in days. */
export const GRANT_PRESET_DAYS = [30, 90, 365] as const;
/** Owners hear about a timed grant this long before it ends. */
export const GRANT_REMINDER_DAYS = 7;

const DAY = 24 * 60 * 60 * 1000;

export function grantIsActive(grant: BillingGrant, now: number) {
  if (grant.closedAt) return false;
  return grant.endsAt === null || grant.endsAt === undefined || grant.endsAt > now;
}

/** The plan the company pays for, as far as access goes: canceled falls back to Free. */
export function paidPlan(state: BillingState): PlanKey {
  return state.status === "canceled" ? "free" : state.plan;
}

function paidAddons(state: BillingState): AddonKey[] {
  if (state.status === "canceled") return [];
  return state.addons.filter(isAddonKey);
}

/** The highest active plan grant, if any. */
export function grantedPlan(grants: readonly BillingGrant[], now: number): PlanKey | null {
  let best: PlanKey | null = null;
  for (const grant of grants) {
    if (grant.kind !== "plan" || !grant.plan || !grantIsActive(grant, now)) continue;
    if (best === null || planRank(grant.plan) > planRank(best)) best = grant.plan;
  }
  return best;
}

export function grantedAddons(grants: readonly BillingGrant[], now: number): AddonKey[] {
  const out = new Set<AddonKey>();
  for (const grant of grants) {
    if (grant.kind === "addon" && grant.addon && grantIsActive(grant, now)) out.add(grant.addon);
  }
  return ADDON_KEYS.filter((addon) => out.has(addon));
}

/**
 * A grant wins over the subscription while it lasts. A granted plan below the
 * paid one never downgrades the company, so the higher of the two applies.
 */
export function effectivePlan(state: BillingState, grants: readonly BillingGrant[], now: number): PlanKey {
  const paid = paidPlan(state);
  const granted = grantedPlan(grants, now);
  return granted !== null && planRank(granted) > planRank(paid) ? granted : paid;
}

export type Entitlements = {
  /** No billing row yet: a company from before plans existed, unlimited until an operator moves it. */
  legacy: boolean;
  plan: PlanKey | null;
  addons: AddonKey[];
  has: Record<Entitlement, boolean>;
  assetCap: number | null;
  userCap: number | null;
};

function allEntitlements(value: boolean): Record<Entitlement, boolean> {
  return Object.fromEntries(ENTITLEMENTS.map((key) => [key, value])) as Record<Entitlement, boolean>;
}

/**
 * Legacy companies keep exactly what they had: no caps, every integration,
 * and SSO as their old add-on flag says.
 */
export function legacyEntitlements(sso: boolean): Entitlements {
  return {
    legacy: true,
    plan: null,
    addons: sso ? [...ADDON_KEYS] : ADDON_KEYS.filter((addon) => addon !== "entra"),
    has: { ...allEntitlements(true), sso },
    assetCap: null,
    userCap: null,
  };
}

export function entitlementsFor(state: BillingState, grants: readonly BillingGrant[], now: number): Entitlements {
  const plan = effectivePlan(state, grants, now);
  const details = PLANS[plan];
  const addons = details.includesAllAddons
    ? [...ADDON_KEYS]
    : ADDON_KEYS.filter((addon) => paidAddons(state).includes(addon) || grantedAddons(grants, now).includes(addon));
  const has = allEntitlements(false);
  for (const key of details.entitlements) has[key] = true;
  for (const addon of addons) for (const key of ADDONS[addon].entitlements) has[key] = true;
  // Enterprise caps are custom; they only apply while Enterprise is the effective plan.
  const custom = plan === "enterprise";
  return {
    legacy: false,
    plan,
    addons,
    has,
    assetCap: custom ? (state.customAssetCap ?? null) : details.assetCap,
    userCap: custom ? (state.customUserCap ?? null) : details.userCap,
  };
}

/**
 * Company modules a plan does not include are off, whatever the admin's
 * switch says (data stays): reports from Starter, support with Freshdesk,
 * discovery with Entra (Intune) or Datto.
 */
export function featuresAllowedByPlan(features: readonly CompanyFeature[], entitlements: Entitlements): CompanyFeature[] {
  const has = entitlements.has;
  return features.filter((feature) => {
    if (feature === "reports") return has.reports;
    if (feature === "support") return has.freshdesk;
    if (feature === "discovery") return has.intune || has.datto;
    return true;
  });
}

/* ---------------------------------- prices --------------------------------- */

export type PriceLine = {
  key: "plan" | AddonKey | "overage";
  label: string;
  /** List price for the period in cents, or null when custom. */
  listMinor: number | null;
  /** What is charged for this line before the nonprofit discount. */
  chargedMinor: number | null;
  /** Why it is not charged: the plan includes it, or Nidus granted it. */
  coveredBy: "plan" | "grant" | null;
};

export type PriceQuote = {
  interval: BillingInterval;
  lines: PriceLine[];
  /** Null when any charged line is custom (Enterprise). */
  subtotalMinor: number | null;
  nonprofitPercent: number | null;
  discountMinor: number | null;
  totalMinor: number | null;
};

/** Whether nonprofit pricing applies to a charge made at `at` (a renewal). */
export function nonprofitPercentAt(nonprofit: NonprofitState | null | undefined, platformDefault: number, at: number): number | null {
  if (!nonprofit) return null;
  if (nonprofit.expiresAt !== null && nonprofit.expiresAt <= at) return null;
  return nonprofit.percent ?? platformDefault;
}

/**
 * The price of the next renewal. A grant means nothing it covers is charged,
 * and a paid add-on that a plan or a grant already includes is not charged
 * twice. The nonprofit discount is the one in force at `at` (pass the
 * renewal date), so an expiry or a removal only changes the next renewal,
 * never the current term.
 */
export function priceQuote(
  state: BillingState,
  grants: readonly BillingGrant[],
  options: {
    now: number;
    at?: number;
    nonprofitDefaultPercent?: number;
    /** Overage billed so far this period (its peak), only when `overageBilled`. Charged on the next invoice. */
    overageAssets?: number;
  },
): PriceQuote {
  const { now } = options;
  const at = options.at ?? state.currentPeriodEnd ?? now;
  const interval = state.interval;
  const plan = paidPlan(state);
  const granted = grantedPlan(grants, at);
  const planCovered = granted !== null && planRank(granted) >= planRank(plan);
  const effective = effectivePlan(state, grants, at);
  const planList = planPriceMinor(plan, interval);
  const lines: PriceLine[] = [
    {
      key: "plan",
      label: `${PLANS[plan].label} plan`,
      listMinor: planList,
      chargedMinor: planCovered ? 0 : planList,
      coveredBy: planCovered ? "grant" : null,
    },
  ];
  const addonGrants = grantedAddons(grants, at);
  for (const addon of paidAddons(state)) {
    const list = addonPriceMinor(interval);
    const coveredBy = PLANS[effective].includesAllAddons ? "plan" : addonGrants.includes(addon) ? "grant" : null;
    lines.push({ key: addon, label: `${ADDONS[addon].label} add-on`, listMinor: list, chargedMinor: coveredBy ? 0 : list, coveredBy });
  }
  const extra = options.overageAssets ?? 0;
  const perAsset = assetOverageMinor(plan, interval);
  if (extra > 0 && perAsset !== null) {
    const amount = extra * perAsset;
    lines.push({
      key: "overage",
      label: `${extra.toLocaleString("en-US")} extra ${extra === 1 ? "asset" : "assets"} × ${formatPriceMinor(perAsset)}`,
      listMinor: amount,
      chargedMinor: amount,
      coveredBy: null,
    });
  }
  const custom = lines.some((line) => line.chargedMinor === null);
  const subtotal = custom ? null : lines.reduce((sum, line) => sum + (line.chargedMinor ?? 0), 0);
  const percent = nonprofitPercentAt(state.nonprofit, options.nonprofitDefaultPercent ?? NONPROFIT_DEFAULT_PERCENT, at);
  const discount = subtotal === null || percent === null ? null : Math.round((subtotal * percent) / 100);
  return {
    interval,
    lines,
    subtotalMinor: subtotal,
    nonprofitPercent: percent,
    discountMinor: discount,
    totalMinor: subtotal === null ? null : subtotal - (discount ?? 0),
  };
}

export function formatPriceMinor(minor: number | null) {
  if (minor === null) return "Custom";
  const dollars = minor / 100;
  return `$${Number.isInteger(dollars) ? dollars.toLocaleString("en-US") : dollars.toFixed(2)}`;
}

/* ----------------------------------- caps ---------------------------------- */

export const CAP_WARN_RATIO = 0.9;
export const CAP_GRACE_RATIO = 0.1;
export const CAP_GRACE_DAYS = 30;

export type CapLevel = "none" | "ok" | "near" | "grace" | "over";

export type CapState = {
  level: CapLevel;
  count: number;
  cap: number | null;
  /** The most the 10% allowance covers. */
  graceLimit: number | null;
  /** When the 30-day allowance runs out, once the cap was passed. */
  graceEndsAt: number | null;
};

export function graceLimit(cap: number) {
  return Math.floor(cap * (1 + CAP_GRACE_RATIO));
}

/**
 * Where a company stands against its asset cap. `near` from 90%, `grace`
 * while up to 10% over for 30 days from when the cap was first passed, and
 * `over` after that. None of these stop asset work; they change the nudge.
 */
export function assetCapState(count: number, cap: number | null, capReachedAt: number | null | undefined, now: number): CapState {
  if (cap === null) return { level: "none", count, cap: null, graceLimit: null, graceEndsAt: null };
  const limit = graceLimit(cap);
  if (count > cap) {
    const since = capReachedAt ?? now;
    const endsAt = since + CAP_GRACE_DAYS * DAY;
    const level = count <= limit && now < endsAt ? "grace" : "over";
    return { level, count, cap, graceLimit: limit, graceEndsAt: endsAt };
  }
  const level = count >= Math.ceil(cap * CAP_WARN_RATIO) ? "near" : "ok";
  return { level, count, cap, graceLimit: limit, graceEndsAt: null };
}

/** The cap-reached time to store after a recount: kept while over, cleared once back under. */
export function nextCapReachedAt(count: number, cap: number | null, previous: number | null | undefined, now: number): number | null {
  if (cap === null || count <= cap) return null;
  return previous ?? now;
}

/** Whether one more user may be invited. Existing users are never affected. */
export function canAddUser(activeUsers: number, cap: number | null) {
  return cap === null || activeUsers < cap;
}

export function userCapMessage(cap: number, plan: PlanKey | null) {
  const label = plan ? PLANS[plan].label : "This";
  return `${label} plan includes ${cap} ${cap === 1 ? "user" : "users"}. Upgrade in Administration → Billing to invite more.`;
}
