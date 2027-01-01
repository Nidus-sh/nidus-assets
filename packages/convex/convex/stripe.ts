/**
 * Payments through Stripe (#98).
 *
 * - Admin → Billing: `choosePlan` opens a Stripe Checkout page when the
 *   company has no live subscription, and otherwise changes the subscription
 *   in place (prorated). `portal` opens Stripe's customer portal for the card,
 *   invoices and canceling.
 * - `/stripe/webhook` (http.ts) hands the signed body to `receiveWebhook`,
 *   which refetches the subscription from Stripe and writes it to
 *   `companyBilling`. Refetching means event order and replays never matter:
 *   the row always ends up as Stripe has it now.
 * - Checkout runs with Managed Payments: Stripe is the merchant of record
 *   (customers see "Sold through Link") and handles tax, fraud and disputes.
 * - Nonprofit pricing is a forever coupon on the subscription, and a tax
 *   exemption is the customer's `tax_exempt`; `reconcile` pushes both after an
 *   operator change and the daily pass catches expiries.
 * - A trial with no subscription ends on its date and drops to Free limits;
 *   the owner is emailed three days before.
 */
import {
  appStoreSubscriptionIsLive,
  billingStatusFromStripe,
  checkoutLookupKeys,
  DAY_MS,
  lookupKeyIsMetered,
  OVERAGE_METER_EVENT,
  OVERAGE_PRODUCT_ID,
  overageLookupKey,
  overageMeterEvent,
  parseStripeLookupKey,
  effectiveTimeZone,
  isCheckoutPlan,
  nonprofitCouponId,
  NONPROFIT_ENABLED,
  nonprofitPercentAt,
  PLANS,
  readStripeSubscription,
  STRIPE_MIN_TRIAL_MS,
  TAX_EXEMPT_ENABLED,
  stripeCatalog,
  stripeSubscriptionIsLive,
  subscriptionItems,
  verifyStripeSignature,
  addonsPurchasable,
  type StripeSubscriptionSnapshot,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { loadBillingRow, nonprofitDefaultPercent, playIsLive, syncSsoMirror } from "./lib/billing";
import { companyEmailBrand } from "./lib/email/brand";
import { sendEmail } from "./lib/email/send";
import { trialEndingEmail } from "./lib/email/templates";
import { unsubscribeLinks } from "./lib/email/unsubscribe";
import { wantsBillingEmails } from "./lib/notifyPrefs";
import { itamError } from "./lib/errors";
import { pricesForLookupKeys, stripeConfig, StripeError, stripeRequest, type StripeConfig } from "./lib/stripe";
import { publicCompanyUrl, signupPolicy } from "./lib/tenets";
import { addonKey, billingInterval, planKey } from "./validators";

type Reader = QueryCtx | MutationCtx;

const TRIAL_REMINDER_DAYS = 3;
const EVENT_KEEP_DAYS = 30;
const CRON_BATCH = 100;

const snapshotArg = v.object({
  id: v.string(),
  customer: v.string(),
  status: v.string(),
  cancelAtPeriodEnd: v.boolean(),
  trialEnd: v.union(v.number(), v.null()),
  currentPeriodEnd: v.union(v.number(), v.null()),
  lookupKeys: v.array(v.string()),
});

function requireStripe(): StripeConfig {
  const config = stripeConfig();
  if (!config) throw itamError("MISCONFIGURED", "Online payment is not set up on this deployment. Contact Nidus to change your plan.");
  return config;
}

/** Stripe errors become a plain message; the key and response bodies never leave the server. */
function stripeFailure(error: unknown): never {
  if (error instanceof StripeError) {
    console.error(`[stripe] ${error.status} ${error.code ?? "error"}`);
    throw itamError("BAD_REQUEST", "Stripe could not complete that. Try again, or contact Nidus if it keeps happening.");
  }
  throw error;
}

/** What Stripe should hold for a company now: its tax status and nonprofit coupon. */
function desiredStripeState(row: Doc<"companyBilling">, defaultPercent: number, now: number) {
  const active = TAX_EXEMPT_ENABLED && row.taxExempt && (row.taxExempt.expiresAt === undefined || row.taxExempt.expiresAt > now);
  const exempt = active && row.taxExempt ? row.taxExempt.kind : "none";
  // Nonprofit pricing is off (NONPROFIT_ENABLED): no coupon is sent, and reconcile clears any left on a subscription.
  const nonprofit = NONPROFIT_ENABLED && row.nonprofit
    ? { percent: row.nonprofit.percent ?? null, expiresAt: row.nonprofit.expiresAt ?? null }
    : null;
  return { taxExempt: exempt, couponPercent: nonprofitPercentAt(nonprofit, defaultPercent, now) };
}

async function companyBaseUrl(ctx: Reader, slug: string) {
  const policy = await signupPolicy(ctx);
  return publicCompanyUrl(slug, policy.apexDomain);
}

/* ---------------------------------- checkout --------------------------------- */

export const checkoutContext = internalQuery({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const company = access.company;
    const row = await loadBillingRow(ctx, company._id);
    if (!row) {
      throw itamError("BAD_REQUEST", "This company is on early access terms. Contact Nidus to move it onto a plan.");
    }
    if (row.plan === "enterprise" && row.status !== "canceled") {
      throw itamError("BAD_REQUEST", "Enterprise terms are set by contract. Contact Nidus to change them.");
    }
    if (row.appleOriginalTransactionId && appStoreSubscriptionIsLive(row.appleStatus)) {
      // One payer at a time (#100): the App Store subscription has to end first.
      throw itamError(
        "BAD_REQUEST",
        "This company pays through the App Store. Change or cancel the plan in the Nidus app (Account → Plan & billing), or in the Apple account that bought it.",
      );
    }
    if (playIsLive(row)) {
      throw itamError(
        "BAD_REQUEST",
        "This company pays through Google Play. Change or cancel the plan in Google Play Subscriptions first.",
      );
    }
    const now = Date.now();
    const desired = desiredStripeState(row, await nonprofitDefaultPercent(ctx), now);
    const owner = company.ownerUserId ? await ctx.db.get(company.ownerUserId) : null;
    return {
      tenantId: company._id,
      slug: company.slug,
      name: company.name,
      email: owner?.email || access.user.email || null,
      baseUrl: await companyBaseUrl(ctx, company.slug),
      customerId: row.stripeCustomerId ?? null,
      subscriptionId: row.stripeSubscriptionId && stripeSubscriptionIsLive(row.stripeStatus) ? row.stripeSubscriptionId : null,
      trialEndsAt: row.status === "trialing" ? (row.trialEndsAt ?? null) : null,
      ...desired,
    };
  },
});

export const saveCustomer = internalMutation({
  args: { tenantId: v.id("tenants"), customerId: v.string() },
  handler: async (ctx, args) => {
    const row = await loadBillingRow(ctx, args.tenantId);
    if (!row) return null;
    if (row.stripeCustomerId) return row.stripeCustomerId;
    await ctx.db.patch(row._id, { stripeCustomerId: args.customerId, updatedAt: Date.now() });
    return args.customerId;
  },
});

async function ensureCoupon(config: StripeConfig, percent: number) {
  const id = nonprofitCouponId(percent);
  try {
    await stripeRequest(config, "GET", `/coupons/${id}`);
  } catch (error) {
    if (!(error instanceof StripeError) || error.status !== 404) throw error;
    await stripeRequest(
      config,
      "POST",
      "/coupons",
      { id, percent_off: percent, duration: "forever", name: `Nonprofit pricing ${percent}%` },
      { idempotencyKey: `nidus-coupon-${id}` },
    );
  }
  return id;
}

/**
 * Admin → Billing's "Continue to payment" and "Change plan". With no live
 * subscription it returns a Stripe Checkout URL; with one it changes that
 * subscription now (prorated) and returns `changed`.
 */
export const choosePlan = action({
  args: { plan: planKey, interval: billingInterval, addons: v.array(addonKey) },
  handler: async (ctx, args): Promise<{ kind: "checkout"; url: string } | { kind: "changed" }> => {
    if (!isCheckoutPlan(args.plan)) {
      throw itamError("BAD_REQUEST", args.plan === "free" ? "To move to Free, cancel in Manage billing." : "Contact Nidus for Enterprise terms.");
    }
    const config = requireStripe();
    const context = await ctx.runQuery(internal.stripe.checkoutContext, {});
    const lookupKeys = checkoutLookupKeys(args.plan, args.interval, args.addons);
    try {
      const prices = await pricesForLookupKeys(config, lookupKeys, lookupKeys.filter(lookupKeyIsMetered));
      if (context.subscriptionId) {
        await changeSubscription(ctx, config, context.tenantId, context.subscriptionId, prices);
        return { kind: "changed" };
      }
      if (!context.baseUrl) throw itamError("MISCONFIGURED", "This company has no web address to return to.");
      let customerId = context.customerId;
      if (!customerId) {
        const customer = await stripeRequest<{ id: string }>(
          config,
          "POST",
          "/customers",
          {
            name: context.name,
            email: context.email ?? undefined,
            tax_exempt: TAX_EXEMPT_ENABLED ? context.taxExempt : undefined,
            metadata: { tenantId: context.tenantId, slug: context.slug },
          },
          { idempotencyKey: `nidus-customer-${context.tenantId}` },
        );
        customerId = (await ctx.runMutation(internal.stripe.saveCustomer, { tenantId: context.tenantId, customerId: customer.id })) ?? customer.id;
      }
      const coupon = context.couponPercent !== null ? await ensureCoupon(config, context.couponPercent) : null;
      const trialEnd = context.trialEndsAt !== null && context.trialEndsAt - Date.now() >= STRIPE_MIN_TRIAL_MS ? Math.floor(context.trialEndsAt / 1000) : undefined;
      const session = await stripeRequest<{ url: string }>(config, "POST", "/checkout/sessions", {
        mode: "subscription",
        customer: customerId,
        client_reference_id: context.tenantId,
        // The overage price is metered: Stripe bills what the meter holds, so it takes no quantity.
        line_items: prices.map((price) => ({ price: price.priceId, quantity: lookupKeyIsMetered(price.lookupKey) ? undefined : 1 })),
        success_url: `${context.baseUrl}/admin/billing?checkout=success`,
        cancel_url: `${context.baseUrl}/admin/billing?checkout=canceled`,
        // Managed Payments: Stripe (through Link) is the merchant of record and handles
        // tax, fraud, disputes and payment support. It owns tax and the customer's name
        // and address, so automatic_tax, tax_id_collection and customer_update are not sent.
        managed_payments: { enabled: true },
        billing_address_collection: "required",
        discounts: coupon ? [{ coupon }] : undefined,
        metadata: { tenantId: context.tenantId },
        subscription_data: { metadata: { tenantId: context.tenantId }, trial_end: trialEnd },
      });
      return { kind: "checkout", url: session.url };
    } catch (error) {
      return stripeFailure(error);
    }
  },
});

type RawSubscription = { items: { data: Array<{ id: string; price: { lookup_key: string | null } }> } };

async function changeSubscription(
  ctx: ActionCtx,
  config: StripeConfig,
  tenantId: Id<"tenants">,
  subscriptionId: string,
  prices: Array<{ lookupKey: string; priceId: string }>,
) {
  const current = await stripeRequest<RawSubscription>(config, "GET", `/subscriptions/${subscriptionId}`);
  // Match items by what they sell (the plan, its overage, or one add-on) so a change swaps the price in place.
  const slot = (lookupKey: string | null) => {
    const parsed = parseStripeLookupKey(lookupKey);
    if (!parsed) return null;
    return parsed.kind === "addon" ? parsed.addon : parsed.kind;
  };
  const wanted = new Map(prices.map((price) => [slot(price.lookupKey), price.priceId]));
  const items: Array<Record<string, string | boolean>> = [];
  for (const item of current.items.data) {
    const key = slot(item.price.lookup_key);
    if (key === null) continue; // Not ours (a custom price an operator added); leave it.
    const price = wanted.get(key);
    if (price) {
      items.push({ id: item.id, price });
      wanted.delete(key);
    } else {
      items.push({ id: item.id, deleted: true });
    }
  }
  for (const price of wanted.values()) items.push({ price });
  const updated = await stripeRequest(config, "POST", `/subscriptions/${subscriptionId}`, {
    items,
    proration_behavior: "create_prorations",
  });
  const snapshot = readStripeSubscription(updated);
  if (snapshot) await ctx.runMutation(internal.stripe.applySubscription, { snapshot, tenantHint: tenantId });
}

export const portalContext = internalQuery({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const row = await loadBillingRow(ctx, access.company._id);
    if (!row?.stripeCustomerId) throw itamError("BAD_REQUEST", "There is nothing to manage yet. Choose a plan first.");
    return { customerId: row.stripeCustomerId, baseUrl: await companyBaseUrl(ctx, access.company.slug) };
  },
});

/** Stripe's customer portal: card, invoices, cancel. */
export const portal = action({
  args: {},
  handler: async (ctx): Promise<{ url: string }> => {
    const config = requireStripe();
    const context = await ctx.runQuery(internal.stripe.portalContext, {});
    try {
      const session = await stripeRequest<{ url: string }>(config, "POST", "/billing_portal/sessions", {
        customer: context.customerId,
        return_url: context.baseUrl ? `${context.baseUrl}/admin/billing` : undefined,
      });
      return { url: session.url };
    } catch (error) {
      return stripeFailure(error);
    }
  },
});

/* --------------------------------- syncing ---------------------------------- */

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

async function rowForSnapshot(ctx: MutationCtx, snapshot: StripeSubscriptionSnapshot, tenantHint: Id<"tenants"> | null) {
  const byCustomer = await ctx.db
    .query("companyBilling")
    .withIndex("by_stripe_customer", (q) => q.eq("stripeCustomerId", snapshot.customer))
    .first();
  if (byCustomer) return byCustomer;
  if (!tenantHint) return null;
  const row = await loadBillingRow(ctx, tenantHint);
  // Only adopt a customer for a row that has none; never move one company's customer to another.
  if (!row || (row.stripeCustomerId && row.stripeCustomerId !== snapshot.customer)) return null;
  return row;
}

/**
 * Writes a subscription as Stripe has it now. Stripe owns plan, interval,
 * add-ons, status and dates once a company pays through it. An older,
 * finished subscription never overwrites a newer live one.
 */
export const applySubscription = internalMutation({
  args: { snapshot: snapshotArg, tenantHint: v.union(v.id("tenants"), v.null()) },
  handler: async (ctx, args) => {
    const snapshot = args.snapshot;
    const row = await rowForSnapshot(ctx, snapshot, args.tenantHint);
    if (!row) {
      console.warn(`[stripe] subscription ${snapshot.id} matches no company`);
      return null;
    }
    const now = Date.now();
    if (row.stripeSubscriptionId && row.stripeSubscriptionId !== snapshot.id && stripeSubscriptionIsLive(row.stripeStatus) && !stripeSubscriptionIsLive(snapshot.status)) {
      return row.tenantId;
    }
    const status = billingStatusFromStripe(snapshot.status);
    const base = {
      stripeCustomerId: snapshot.customer,
      stripeSubscriptionId: snapshot.id,
      stripeStatus: snapshot.status,
      stripeSyncedAt: now,
      updatedAt: now,
    };
    if (status === null) {
      // `incomplete`: the first payment has not gone through; keep what the company had.
      await ctx.db.patch(row._id, base);
      return row.tenantId;
    }
    const items = subscriptionItems(snapshot.lookupKeys);
    const plan = items.plan ?? row.plan;
    const interval = items.interval ?? row.interval;
    const overageKey = overageLookupKey(plan, interval);
    const fields = {
      ...base,
      // The subscription carries this plan's metered overage price (older subscriptions get it from `reportOverage`).
      stripeOverageItem: overageKey !== null && snapshot.lookupKeys.includes(overageKey),
      plan,
      interval,
      addons: items.plan ? (addonsPurchasable(plan) ? items.addons : []) : row.addons,
      status,
      trialEndsAt: status === "trialing" && snapshot.trialEnd ? snapshot.trialEnd * 1000 : undefined,
      currentPeriodEnd: snapshot.currentPeriodEnd ? snapshot.currentPeriodEnd * 1000 : row.currentPeriodEnd,
      cancelAtPeriodEnd: status !== "canceled" && snapshot.cancelAtPeriodEnd ? true : undefined,
      customAssetCap: plan === "enterprise" ? row.customAssetCap : undefined,
      customUserCap: plan === "enterprise" ? row.customUserCap : undefined,
    };
    const before = auditFields(row);
    await ctx.db.patch(row._id, fields);
    const after = await ctx.db.get(row._id);
    if (after && JSON.stringify(auditFields(after)) !== JSON.stringify(before)) {
      await syncSsoMirror(ctx, row.tenantId, now);
      await writeAudit(ctx, {
        tenantId: row.tenantId,
        action: "billing.subscription_synced",
        entityTable: "companyBilling",
        entityId: row._id,
        beforeJson: JSON.stringify(before),
        afterJson: JSON.stringify({ ...auditFields(after), stripeStatus: snapshot.status }),
      });
      await ctx.scheduler.runAfter(0, internal.billing.refreshUsage, { tenantId: row.tenantId });
    }
    return row.tenantId;
  },
});

async function syncSubscription(ctx: ActionCtx, config: StripeConfig, subscriptionId: string, tenantHint: Id<"tenants"> | null) {
  const raw = await stripeRequest(config, "GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  const snapshot = readStripeSubscription(raw);
  if (!snapshot) return null;
  return await ctx.runMutation(internal.stripe.applySubscription, { snapshot, tenantHint });
}

/* --------------------------------- overage ---------------------------------- */

export const overageContext = internalQuery({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args) => {
    const row = await loadBillingRow(ctx, args.tenantId);
    if (!row?.stripeCustomerId || !row.stripeSubscriptionId || !stripeSubscriptionIsLive(row.stripeStatus)) return null;
    return {
      customerId: row.stripeCustomerId,
      subscriptionId: row.stripeSubscriptionId,
      hasItem: row.stripeOverageItem === true,
      overageKey: overageLookupKey(row.plan, row.interval),
      seq: row.overageSeq ?? 0,
    };
  },
});

export const recordOverage = internalMutation({
  args: { tenantId: v.id("tenants"), seq: v.number(), value: v.union(v.number(), v.null()), hasItem: v.boolean() },
  handler: async (ctx, args) => {
    const row = await loadBillingRow(ctx, args.tenantId);
    if (!row) return null;
    const patch: Partial<Doc<"companyBilling">> = {};
    if (args.hasItem) patch.stripeOverageItem = true;
    // A newer recount may have scheduled another report; only the latest one records what Stripe holds.
    if (args.value !== null && (row.overageSeq ?? 0) === args.seq) {
      patch.overageReported = args.value;
      patch.overageReportedAt = Date.now();
    }
    if (Object.keys(patch).length) await ctx.db.patch(row._id, patch);
    return null;
  },
});

/**
 * Sends a company's overage to Stripe's meter (formula `last`, so the value
 * is the period's peak; `billing.storeUsage` decides it). A subscription made
 * before overage existed gets the plan's metered price added first. Failures
 * are logged and left for the next recount, which sees the meter is behind
 * and schedules another report.
 */
export const reportOverage = internalAction({
  args: { tenantId: v.id("tenants"), value: v.number(), seq: v.number() },
  handler: async (ctx, args) => {
    const config = stripeConfig();
    if (!config) return null;
    const context = await ctx.runQuery(internal.stripe.overageContext, { tenantId: args.tenantId });
    if (!context || context.seq !== args.seq || !context.overageKey) return null;
    try {
      let hasItem = context.hasItem;
      if (!hasItem) {
        const current = await stripeRequest<RawSubscription>(config, "GET", `/subscriptions/${encodeURIComponent(context.subscriptionId)}`);
        hasItem = current.items.data.some((item) => item.price.lookup_key === context.overageKey);
        if (!hasItem) {
          const prices = await pricesForLookupKeys(config, [context.overageKey]);
          await stripeRequest(
            config,
            "POST",
            "/subscription_items",
            { subscription: context.subscriptionId, price: prices[0]?.priceId },
            { idempotencyKey: `nidus-overage-item-${context.subscriptionId}-${context.overageKey}` },
          );
          hasItem = true;
        }
      }
      await stripeRequest(
        config,
        "POST",
        "/billing/meter_events",
        overageMeterEvent(context.customerId, args.value, `nidus-overage-${args.tenantId}-${args.seq}`, Date.now()),
      );
      await ctx.runMutation(internal.stripe.recordOverage, { tenantId: args.tenantId, seq: args.seq, value: args.value, hasItem });
    } catch (error) {
      if (!(error instanceof StripeError)) throw error;
      console.error(`[stripe] overage report ${error.status} ${error.code ?? "error"}`);
    }
    return null;
  },
});

/* --------------------------------- webhook ---------------------------------- */

export const eventSeen = internalQuery({
  args: { eventId: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("stripeEvents")
      .withIndex("by_event_id", (q) => q.eq("eventId", args.eventId))
      .first();
    return row !== null;
  },
});

export const markEvent = internalMutation({
  args: { eventId: v.string(), type: v.string(), tenantId: v.union(v.id("tenants"), v.null()), paymentFailed: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("stripeEvents")
      .withIndex("by_event_id", (q) => q.eq("eventId", args.eventId))
      .first();
    if (existing) return null;
    const now = Date.now();
    await ctx.db.insert("stripeEvents", {
      eventId: args.eventId,
      type: args.type.slice(0, 100),
      ...(args.tenantId ? { tenantId: args.tenantId } : {}),
      receivedAt: now,
    });
    if (args.paymentFailed && args.tenantId) {
      const row = await loadBillingRow(ctx, args.tenantId);
      if (row) {
        await writeAudit(ctx, {
          tenantId: args.tenantId,
          action: "billing.payment_failed",
          entityTable: "companyBilling",
          entityId: row._id,
          metadataJson: JSON.stringify({ invoice: args.paymentFailed }),
        });
      }
    }
    return null;
  },
});

/**
 * Refunds, disputes and early fraud warnings (#98) go to the company's audit
 * log so operators see them; access is not changed here. A dispute that is
 * lost or a refund that ends the subscription arrives as a subscription event.
 */
export const noteRiskEvent = internalMutation({
  args: { customerId: v.string(), kind: v.string(), stripeId: v.string(), amount: v.number() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("companyBilling")
      .withIndex("by_stripe_customer", (q) => q.eq("stripeCustomerId", args.customerId))
      .first();
    if (!row) return null;
    const action =
      args.kind === "charge.refunded" ? "billing.refunded" : args.kind === "charge.dispute.created" ? "billing.dispute_opened" : "billing.fraud_warning";
    await writeAudit(ctx, {
      tenantId: row.tenantId,
      action,
      entityTable: "companyBilling",
      entityId: row._id,
      metadataJson: JSON.stringify({ stripeId: args.stripeId, amountMinor: args.amount }),
    });
    return row.tenantId;
  },
});

/** Turns a tenant id from Stripe metadata into an id, or null when it is not one. */
export const tenantFromHint = internalQuery({
  args: { hint: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("tenants", args.hint);
    return id && (await ctx.db.get(id)) ? id : null;
  },
});

type EventObject = Record<string, unknown> & { id?: string; metadata?: Record<string, string> | null };

function subscriptionOfInvoice(invoice: EventObject): string | null {
  if (typeof invoice.subscription === "string") return invoice.subscription;
  const parent = invoice.parent as { subscription_details?: { subscription?: string | { id: string } } } | undefined;
  const sub = parent?.subscription_details?.subscription;
  return typeof sub === "string" ? sub : (sub?.id ?? null);
}

/**
 * The webhook's work, behind the HTTP route. Returns the status to answer:
 * 400 for a bad signature or the wrong mode (forged or misrouted), 200 for
 * handled, repeated or ignored events. A Stripe outage throws, so the route
 * answers 500 and Stripe retries.
 */
export const receiveWebhook = internalAction({
  args: { payload: v.string(), signature: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<{ status: number; message: string }> => {
    const config = stripeConfig();
    if (!config?.webhookSecret) return { status: 503, message: "Stripe is not set up." };
    const valid = await verifyStripeSignature(args.payload, args.signature, config.webhookSecret, Math.floor(Date.now() / 1000));
    if (!valid) return { status: 400, message: "Bad signature." };
    let event: { id?: string; type?: string; livemode?: boolean; data?: { object?: EventObject } };
    try {
      event = JSON.parse(args.payload);
    } catch {
      return { status: 400, message: "Bad payload." };
    }
    if (!event.id || !event.type || !event.data?.object) return { status: 400, message: "Bad event." };
    if (event.livemode !== config.livemode) return { status: 400, message: "Wrong mode." };
    if (await ctx.runQuery(internal.stripe.eventSeen, { eventId: event.id })) return { status: 200, message: "Already handled." };

    const object = event.data.object;
    const hintText = object.metadata?.tenantId ?? (typeof object.client_reference_id === "string" ? object.client_reference_id : null);
    const hint = hintText ? await ctx.runQuery(internal.stripe.tenantFromHint, { hint: hintText }) : null;
    let tenantId: Id<"tenants"> | null = hint;
    let paymentFailed: string | undefined;

    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
      case "checkout.session.async_payment_failed": {
        if (object.mode === "subscription" && typeof object.subscription === "string") {
          tenantId = (await syncSubscription(ctx, config, object.subscription, hint)) ?? tenantId;
          // Coupon and tax status follow on their own; a hiccup there must not fail the webhook.
          if (tenantId) await ctx.scheduler.runAfter(0, internal.stripe.reconcile, { tenantId });
        }
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
      case "customer.subscription.paused":
      case "customer.subscription.resumed": {
        if (object.id) tenantId = (await syncSubscription(ctx, config, object.id, hint)) ?? tenantId;
        break;
      }
      case "invoice.paid":
      case "invoice.payment_failed": {
        const subscription = subscriptionOfInvoice(object);
        if (subscription) tenantId = (await syncSubscription(ctx, config, subscription, hint)) ?? tenantId;
        if (event.type === "invoice.payment_failed" && object.id) paymentFailed = object.id;
        break;
      }
      case "charge.refunded":
      case "charge.dispute.created":
      case "radar.early_fraud_warning.created": {
        // Resolve through Stripe's objects (charge → customer), never metadata.
        const chargeId = event.type === "charge.refunded" ? object.id : typeof object.charge === "string" ? object.charge : null;
        if (chargeId) {
          const charge = await stripeRequest<{ customer: string | null; amount: number; amount_refunded: number }>(config, "GET", `/charges/${encodeURIComponent(chargeId)}`);
          if (charge.customer) {
            tenantId =
              (await ctx.runMutation(internal.stripe.noteRiskEvent, {
                customerId: charge.customer,
                kind: event.type,
                stripeId: object.id ?? chargeId,
                amount: event.type === "charge.refunded" ? charge.amount_refunded : charge.amount,
              })) ?? tenantId;
          }
        }
        break;
      }
      default:
        break;
    }
    await ctx.runMutation(internal.stripe.markEvent, { eventId: event.id, type: event.type, tenantId, paymentFailed });
    return { status: 200, message: "OK" };
  },
});

/* -------------------------------- reconcile --------------------------------- */

export const reconcileContext = internalQuery({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args) => {
    const row = await loadBillingRow(ctx, args.tenantId);
    if (!row?.stripeCustomerId) return null;
    return {
      customerId: row.stripeCustomerId,
      subscriptionId: row.stripeSubscriptionId && stripeSubscriptionIsLive(row.stripeStatus) ? row.stripeSubscriptionId : null,
      ...desiredStripeState(row, await nonprofitDefaultPercent(ctx), Date.now()),
    };
  },
});

export const recordReconciled = internalMutation({
  args: { tenantId: v.id("tenants"), taxExempt: v.string(), couponPercent: v.union(v.number(), v.null()) },
  handler: async (ctx, args) => {
    const row = await loadBillingRow(ctx, args.tenantId);
    if (!row) return null;
    await ctx.db.patch(row._id, { stripeTaxExempt: args.taxExempt, stripeCouponPercent: args.couponPercent ?? undefined });
    return null;
  },
});

/**
 * Makes Stripe match Nidus for the two things operators set: the customer's
 * tax status and the nonprofit coupon. Removing the coupon only affects the
 * next invoice, so the current term is never changed.
 */
export const reconcile = internalAction({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args) => {
    const config = stripeConfig();
    if (!config) return null;
    const context = await ctx.runQuery(internal.stripe.reconcileContext, args);
    if (!context) return null;
    if (TAX_EXEMPT_ENABLED) {
      await stripeRequest(config, "POST", `/customers/${context.customerId}`, { tax_exempt: context.taxExempt });
    }
    if (context.subscriptionId) {
      const coupon = context.couponPercent !== null ? await ensureCoupon(config, context.couponPercent) : null;
      await stripeRequest(config, "POST", `/subscriptions/${context.subscriptionId}`, {
        discounts: coupon ? [{ coupon }] : null,
      });
    }
    await ctx.runMutation(internal.stripe.recordReconciled, {
      tenantId: args.tenantId,
      taxExempt: context.taxExempt,
      couponPercent: context.subscriptionId ? context.couponPercent : null,
    });
    return null;
  },
});

/**
 * Daily: ends tax exemptions past their expiry, and reconciles any company
 * whose Stripe state drifted from Nidus (a nonprofit expiry, an exemption
 * that just ended).
 */
export const dailyPass = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const now = Date.now();
    const defaultPercent = await nonprofitDefaultPercent(ctx);
    const page = await ctx.db.query("companyBilling").paginate({ numItems: CRON_BATCH, cursor: args.cursor ?? null });
    for (const row of page.page) {
      let current = row;
      if (row.taxExempt?.expiresAt !== undefined && row.taxExempt.expiresAt <= now) {
        await ctx.db.patch(row._id, { taxExempt: undefined, updatedAt: now });
        await writeAudit(ctx, {
          tenantId: row.tenantId,
          action: "platform.tax_exempt_expired",
          entityTable: "companyBilling",
          entityId: row._id,
          beforeJson: JSON.stringify(taxExemptAudit(row.taxExempt)),
        });
        current = { ...row, taxExempt: undefined };
      }
      if (!current.stripeCustomerId) continue;
      const desired = desiredStripeState(current, defaultPercent, now);
      const live = Boolean(current.stripeSubscriptionId && stripeSubscriptionIsLive(current.stripeStatus));
      const couponDrift = live && (current.stripeCouponPercent ?? null) !== desired.couponPercent;
      const taxDrift = TAX_EXEMPT_ENABLED && (current.stripeTaxExempt ?? "none") !== desired.taxExempt;
      if (couponDrift || taxDrift) {
        await ctx.scheduler.runAfter(0, internal.stripe.reconcile, { tenantId: current.tenantId });
      }
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.stripe.dailyPass, { cursor: page.continueCursor });
    } else {
      await ctx.scheduler.runAfter(0, internal.stripe.pruneEvents, {});
    }
    return null;
  },
});

/** Webhook ids are only needed while Stripe may retry (three days). Runs until drained. */
export const pruneEvents = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db
      .query("stripeEvents")
      .withIndex("by_received", (q) => q.lt("receivedAt", Date.now() - EVENT_KEEP_DAYS * DAY_MS))
      .take(500);
    for (const event of old) await ctx.db.delete(event._id);
    if (old.length === 500) await ctx.scheduler.runAfter(0, internal.stripe.pruneEvents, {});
    return { deleted: old.length };
  },
});

export function taxExemptAudit(value: NonNullable<Doc<"companyBilling">["taxExempt"]>) {
  return {
    kind: value.kind,
    certificateNumber: value.certificateNumber,
    region: value.region,
    expiresAt: value.expiresAt ?? null,
    fileKey: value.fileKey ?? null,
  };
}

/* ----------------------------------- trials ---------------------------------- */

/**
 * Hourly: a trial with no live Stripe subscription ends on its date and
 * drops to Free limits (status `canceled`). Nothing is deleted. Owners hear
 * three days before. Trials Stripe runs (paid at checkout) are Stripe's.
 */
export const processTrials = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const ended = await ctx.db
      .query("companyBilling")
      .withIndex("by_status_and_trial", (q) => q.eq("status", "trialing").gt("trialEndsAt", 0).lte("trialEndsAt", now))
      .take(CRON_BATCH);
    let count = 0;
    for (const row of ended) {
      if (row.stripeSubscriptionId && stripeSubscriptionIsLive(row.stripeStatus)) continue;
      await ctx.db.patch(row._id, { status: "canceled", updatedAt: now });
      await syncSsoMirror(ctx, row.tenantId, now);
      await writeAudit(ctx, {
        tenantId: row.tenantId,
        action: "billing.trial_ended",
        entityTable: "companyBilling",
        entityId: row._id,
        beforeJson: JSON.stringify({ plan: row.plan, status: row.status, trialEndsAt: row.trialEndsAt ?? null }),
        afterJson: JSON.stringify({ plan: row.plan, status: "canceled" }),
      });
      await ctx.scheduler.runAfter(0, internal.billing.refreshUsage, { tenantId: row.tenantId });
      count += 1;
    }
    const soon = await ctx.db
      .query("companyBilling")
      .withIndex("by_status_and_trial", (q) =>
        q.eq("status", "trialing").gt("trialEndsAt", now).lte("trialEndsAt", now + TRIAL_REMINDER_DAYS * DAY_MS),
      )
      .take(CRON_BATCH);
    for (const row of soon) {
      if (row.trialReminderSentAt !== undefined || (row.stripeSubscriptionId && stripeSubscriptionIsLive(row.stripeStatus))) continue;
      await ctx.db.patch(row._id, { trialReminderSentAt: now });
      await ctx.scheduler.runAfter(0, internal.stripe.sendTrialReminder, { tenantId: row.tenantId });
    }
    return { ended: count };
  },
});

export const trialReminderContext = internalQuery({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args) => {
    const row = await loadBillingRow(ctx, args.tenantId);
    if (!row || row.status !== "trialing" || row.trialEndsAt === undefined) return null;
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active" || !company.ownerUserId) return null;
    const owner = await ctx.db.get(company.ownerUserId);
    if (!owner || owner.isArchived || !owner.accountEnabled || !owner.email) return null;
    if (!(await wantsBillingEmails(ctx, company._id, owner._id))) return null;
    const base = await companyBaseUrl(ctx, company.slug);
    return {
      to: owner.email,
      userId: owner._id as string,
      baseUrl: base,
      brand: await companyEmailBrand(ctx, company),
      plan: PLANS[row.plan].label,
      endsOn: new Date(row.trialEndsAt).toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
        timeZone: effectiveTimeZone(company.timeZone),
      }),
      billingUrl: base ? `${base}/admin/billing` : null,
      trialEndsAt: row.trialEndsAt,
    };
  },
});

export const sendTrialReminder = internalAction({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args) => {
    const context = await ctx.runQuery(internal.stripe.trialReminderContext, args);
    if (!context) return null;
    const { footer, headers } = await unsubscribeLinks({
      userId: context.userId,
      list: "billing",
      baseUrl: context.baseUrl,
      reason: `You got this because you own the ${context.brand.name} workspace.`,
    });
    const rendered = trialEndingEmail(context.brand, { plan: context.plan, endsOn: context.endsOn, billingUrl: context.billingUrl, footer });
    const result = await sendEmail({
      to: context.to,
      ...rendered,
      ...(headers ? { headers } : {}),
      category: "billing_trial_ending",
      idempotencyKey: `trial-ending:${args.tenantId}:${context.trialEndsAt}`,
    });
    await ctx.runMutation(internal.emails.logEmail, { category: "billing_trial_ending", to: context.to, tenantId: args.tenantId, result });
    return null;
  },
});

/* ---------------------------------- catalog ---------------------------------- */

/**
 * Creates the products and prices in Stripe from the shared catalog, once per
 * Stripe account (test mode for dev, live for prod). Safe to run again: a
 * price whose amount changed gets a new price that takes over the lookup key.
 * Run: `npx convex run stripe:syncCatalog` (add `--prod` for prod).
 */
export const syncCatalog = internalAction({
  args: {},
  handler: async () => {
    const config = requireStripe();
    const catalog = stripeCatalog();
    const existing = await pricesByLookupKey(config, catalog.map((entry) => entry.lookupKey));
    const report: string[] = [];
    const meter = await ensureOverageMeter(config, report);
    const checkedProducts = new Set<string>();
    for (const entry of catalog) {
      if (!checkedProducts.has(entry.productId)) {
        checkedProducts.add(entry.productId);
        try {
          await stripeRequest(config, "GET", `/products/${entry.productId}`);
        } catch (error) {
          if (!(error instanceof StripeError) || error.status !== 404) throw error;
          await stripeRequest(config, "POST", "/products", { id: entry.productId, name: entry.name, tax_code: "txcd_10103001" });
          report.push(`created product ${entry.productId}`);
        }
      }
      const price = existing.get(entry.lookupKey);
      const recurringMatches = entry.metered
        ? price?.recurring?.usage_type === "metered" && price.recurring.meter === meter
        : price?.recurring?.usage_type !== "metered";
      if (price && price.unit_amount === entry.unitAmount && price.recurring?.interval === entry.interval && recurringMatches) continue;
      await stripeRequest(config, "POST", "/prices", {
        product: entry.productId,
        currency: "usd",
        unit_amount: entry.unitAmount,
        // Overage: billed in arrears from the meter's last value in the period (the peak Nidus sends).
        recurring: entry.metered ? { interval: entry.interval, usage_type: "metered", meter } : { interval: entry.interval },
        lookup_key: entry.lookupKey,
        transfer_lookup_key: true,
        tax_behavior: "exclusive",
      });
      report.push(`${price ? "replaced" : "created"} price ${entry.lookupKey}`);
    }
    return report.length ? report : ["catalog already in sync"];
  },
});

/** The extra-assets meter (formula `last`), found by event name or created once per Stripe account. */
async function ensureOverageMeter(config: StripeConfig, report: string[] = []) {
  const list = await stripeRequest<{ data: Array<{ id: string; event_name: string; status: string }> }>(config, "GET", "/billing/meters", {
    status: "active",
    limit: 100,
  });
  const found = list.data.find((meter) => meter.event_name === OVERAGE_METER_EVENT);
  if (found) return found.id;
  const created = await stripeRequest<{ id: string }>(
    config,
    "POST",
    "/billing/meters",
    {
      display_name: "Nidus extra assets",
      event_name: OVERAGE_METER_EVENT,
      default_aggregation: { formula: "last" },
      customer_mapping: { type: "by_id", event_payload_key: "stripe_customer_id" },
      value_settings: { event_payload_key: "value" },
    },
    { idempotencyKey: `nidus-meter-${OVERAGE_METER_EVENT}` },
  );
  report.push(`created meter ${OVERAGE_METER_EVENT} for ${OVERAGE_PRODUCT_ID}`);
  return created.id;
}

type CatalogPrice = {
  id: string;
  lookup_key: string;
  unit_amount: number | null;
  recurring: { interval: string; usage_type?: string; meter?: string | null } | null;
};

async function pricesByLookupKey(config: StripeConfig, keys: string[]) {
  const out = new Map<string, CatalogPrice>();
  // Stripe takes at most 10 lookup keys per list call.
  for (let index = 0; index < keys.length; index += 10) {
    const list = await stripeRequest<{ data: CatalogPrice[] }>(
      config,
      "GET",
      "/prices",
      { lookup_keys: keys.slice(index, index + 10), active: true, limit: 100 },
    );
    for (const price of list.data) out.set(price.lookup_key, price);
  }
  return out;
}
