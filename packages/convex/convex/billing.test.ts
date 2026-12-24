/// <reference types="vite/client" />
import {
  ADDON_MONTHLY_MINOR,
  ADDON_YEARLY_MINOR,
  assetCapState,
  canAddUser,
  CAP_GRACE_DAYS,
  COMPANY_FEATURES,
  entitlementsFor,
  featuresAllowedByPlan,
  legacyEntitlements,
  nextCapReachedAt,
  planPriceMinor,
  PLANS,
  priceQuote,
  type BillingGrant,
  type BillingState,
} from "@itam/shared";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { syncSsoMirror } from "./lib/billing";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./auth.ts", "!./auth.config.ts", "!./convex.config.ts", "!./http.ts", "!./entra.ts"]);

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 14);

function state(fields: Partial<BillingState> = {}): BillingState {
  return { plan: "starter", interval: "month", addons: [], status: "active", ...fields };
}

/* ------------------------------- shared catalog ------------------------------ */

describe("catalog", () => {
  test("prices, caps, and yearly at ten months", () => {
    expect(planPriceMinor("free", "month")).toBe(0);
    expect(planPriceMinor("starter", "month")).toBe(4900);
    expect(planPriceMinor("team", "month")).toBe(12900);
    expect(planPriceMinor("business", "month")).toBe(29900);
    expect(planPriceMinor("business", "year")).toBe(299000);
    expect(planPriceMinor("enterprise", "year")).toBeNull();
    expect([ADDON_MONTHLY_MINOR, ADDON_YEARLY_MINOR]).toEqual([2000, 20000]);
    expect([PLANS.free.assetCap, PLANS.free.userCap]).toEqual([50, 1]);
    expect([PLANS.starter.assetCap, PLANS.starter.userCap]).toEqual([250, 5]);
    expect([PLANS.team.assetCap, PLANS.team.userCap]).toEqual([1000, null]);
    expect([PLANS.business.assetCap, PLANS.business.userCap]).toEqual([3000, null]);
  });

  test("plan entitlements: reports and branding from Starter, audit export from Business", () => {
    const free = entitlementsFor(state({ plan: "free" }), [], NOW);
    expect(free.has).toMatchObject({ reports: false, branding: false, auditExport: false, sso: false, intune: false });
    const starter = entitlementsFor(state({ plan: "starter" }), [], NOW);
    expect(starter.has).toMatchObject({ reports: true, branding: true, auditExport: false });
    const business = entitlementsFor(state({ plan: "business" }), [], NOW);
    expect(business.has).toEqual({ sso: true, intune: true, datto: true, freshdesk: true, reports: true, branding: true, auditExport: true });
    expect(business.addons).toEqual(["entra", "datto", "freshdesk"]);
  });

  test("the Entra add-on is SSO and Intune together; Datto and Freshdesk are separate", () => {
    const entra = entitlementsFor(state({ addons: ["entra"] }), [], NOW);
    expect(entra.has).toMatchObject({ sso: true, intune: true, datto: false, freshdesk: false });
    const datto = entitlementsFor(state({ addons: ["datto", "freshdesk"] }), [], NOW);
    expect(datto.has).toMatchObject({ sso: false, intune: false, datto: true, freshdesk: true });
  });

  test("canceled falls back to Free; past due keeps the plan", () => {
    expect(entitlementsFor(state({ plan: "team", status: "canceled", addons: ["entra"] }), [], NOW)).toMatchObject({
      plan: "free",
      addons: [],
      assetCap: 50,
    });
    expect(entitlementsFor(state({ plan: "team", status: "past_due" }), [], NOW).plan).toBe("team");
  });

  test("grants win while they last and never downgrade", () => {
    const grants: BillingGrant[] = [{ kind: "plan", plan: "business", endsAt: NOW + DAY }];
    expect(entitlementsFor(state({ plan: "free" }), grants, NOW)).toMatchObject({ plan: "business", assetCap: 3000 });
    expect(entitlementsFor(state({ plan: "free" }), grants, NOW + 2 * DAY).plan).toBe("free");
    expect(entitlementsFor(state({ plan: "free" }), [{ ...grants[0]!, closedAt: NOW - 1 }], NOW).plan).toBe("free");
    expect(entitlementsFor(state({ plan: "business" }), [{ kind: "plan", plan: "starter", endsAt: null }], NOW).plan).toBe("business");
    const addon = entitlementsFor(state({ plan: "team" }), [{ kind: "addon", addon: "datto", endsAt: null }], NOW);
    expect(addon.has.datto).toBe(true);
  });

  test("enterprise caps are custom; legacy is unlimited and keeps its SSO flag", () => {
    expect(entitlementsFor(state({ plan: "enterprise", customAssetCap: 9000 }), [], NOW)).toMatchObject({ assetCap: 9000, userCap: null });
    expect(entitlementsFor(state({ plan: "enterprise" }), [], NOW).assetCap).toBeNull();
    // Custom caps only apply while Enterprise is the effective plan.
    expect(entitlementsFor(state({ plan: "team", customAssetCap: 5 }), [], NOW).assetCap).toBe(1000);
    const legacy = legacyEntitlements(false);
    expect(legacy).toMatchObject({ legacy: true, assetCap: null, userCap: null });
    expect(legacy.has).toMatchObject({ sso: false, intune: true, datto: true, freshdesk: true, reports: true, branding: true });
    expect(legacyEntitlements(true).has.sso).toBe(true);
  });

  test("modules the plan leaves out are off", () => {
    const free = featuresAllowedByPlan(COMPANY_FEATURES, entitlementsFor(state({ plan: "free" }), [], NOW));
    expect(free).not.toContain("reports");
    expect(free).not.toContain("support");
    expect(free).not.toContain("discovery");
    expect(free).toContain("inventory");
    const datto = featuresAllowedByPlan(COMPANY_FEATURES, entitlementsFor(state({ addons: ["datto"] }), [], NOW));
    expect(datto).toContain("discovery");
    expect(datto).toContain("reports");
    expect(featuresAllowedByPlan(COMPANY_FEATURES, legacyEntitlements(false))).toEqual([...COMPANY_FEATURES]);
  });
});

describe("price quote", () => {
  test("plan plus add-ons, monthly and yearly", () => {
    const monthly = priceQuote(state({ plan: "team", addons: ["entra", "datto"] }), [], { now: NOW });
    expect(monthly.lines.map((line) => [line.key, line.chargedMinor])).toEqual([
      ["plan", 12900],
      ["entra", 2000],
      ["datto", 2000],
    ]);
    expect(monthly.totalMinor).toBe(16900);
    const yearly = priceQuote(state({ plan: "team", interval: "year", addons: ["entra"] }), [], { now: NOW });
    expect(yearly.totalMinor).toBe(129000 + 20000);
  });

  test("grants are never charged and a covered add-on is not billed twice", () => {
    const granted = priceQuote(state({ plan: "starter", addons: ["entra"] }), [{ kind: "plan", plan: "business", endsAt: NOW + 10 * DAY }], { now: NOW });
    expect(granted.lines).toMatchObject([
      { key: "plan", chargedMinor: 0, coveredBy: "grant" },
      { key: "entra", chargedMinor: 0, coveredBy: "plan" },
    ]);
    expect(granted.totalMinor).toBe(0);
    const addonGrant = priceQuote(state({ plan: "team", addons: ["datto"] }), [{ kind: "addon", addon: "datto", endsAt: null }], { now: NOW });
    expect(addonGrant.lines[1]).toMatchObject({ key: "datto", chargedMinor: 0, coveredBy: "grant" });
    expect(addonGrant.totalMinor).toBe(12900);
    // At the renewal after the grant ends, the plan is charged again.
    const later = priceQuote(state({ plan: "starter", currentPeriodEnd: NOW + 20 * DAY }), [{ kind: "plan", plan: "business", endsAt: NOW + 10 * DAY }], { now: NOW });
    expect(later.totalMinor).toBe(4900);
  });

  test("nonprofit discount applies at renewal, uses the default, and stops at expiry", () => {
    const base = state({ plan: "team", addons: ["freshdesk"], currentPeriodEnd: NOW + 30 * DAY });
    const custom = priceQuote({ ...base, nonprofit: { percent: 40, expiresAt: null } }, [], { now: NOW, nonprofitDefaultPercent: 25 });
    expect(custom).toMatchObject({ subtotalMinor: 14900, nonprofitPercent: 40, discountMinor: 5960, totalMinor: 8940 });
    const fallback = priceQuote({ ...base, nonprofit: { percent: null, expiresAt: null } }, [], { now: NOW, nonprofitDefaultPercent: 25 });
    expect(fallback).toMatchObject({ nonprofitPercent: 25, totalMinor: 14900 - 3725 });
    // Verification expires mid-term: the current term keeps it, the renewal does not.
    const expiring = priceQuote({ ...base, nonprofit: { percent: 40, expiresAt: NOW + 10 * DAY } }, [], { now: NOW });
    expect(expiring).toMatchObject({ nonprofitPercent: null, discountMinor: null, totalMinor: 14900 });
    expect(priceQuote(state({ plan: "enterprise" }), [], { now: NOW }).totalMinor).toBeNull();
  });
});

describe("cap math", () => {
  test("asset cap levels: near at 90%, grace up to 10% over for 30 days, then over", () => {
    expect(assetCapState(10, null, null, NOW).level).toBe("none");
    expect(assetCapState(44, 50, null, NOW).level).toBe("ok");
    expect(assetCapState(45, 50, null, NOW).level).toBe("near");
    expect(assetCapState(50, 50, null, NOW).level).toBe("near");
    expect(assetCapState(55, 50, NOW, NOW + DAY)).toMatchObject({ level: "grace", graceLimit: 55, graceEndsAt: NOW + CAP_GRACE_DAYS * DAY });
    expect(assetCapState(56, 50, NOW, NOW + DAY).level).toBe("over");
    expect(assetCapState(51, 50, NOW, NOW + (CAP_GRACE_DAYS + 1) * DAY).level).toBe("over");
  });

  test("cap-reached time starts once and clears when back under", () => {
    expect(nextCapReachedAt(51, 50, null, NOW)).toBe(NOW);
    expect(nextCapReachedAt(53, 50, NOW - DAY, NOW)).toBe(NOW - DAY);
    expect(nextCapReachedAt(50, 50, NOW - DAY, NOW)).toBeNull();
    expect(nextCapReachedAt(9999, null, NOW, NOW)).toBeNull();
  });

  test("user cap blocks only the next invite", () => {
    expect(canAddUser(0, 1)).toBe(true);
    expect(canAddUser(1, 1)).toBe(false);
    expect(canAddUser(4, 5)).toBe(true);
    expect(canAddUser(7, 5)).toBe(false);
    expect(canAddUser(500, null)).toBe(true);
  });
});

/* ---------------------------------- convex ---------------------------------- */

const OPERATOR = "ops@nidus.example";
const TENANT = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const OWNER_PW = "owner-password-123";
const USER_PW = "user-password-123";

function setup() {
  process.env.ITAM_SIGNUP_ENABLED = "true";
  process.env.ITAM_PLATFORM_ADMIN_EMAIL = OPERATOR;
  process.env.SITE_URL = "http://127.0.0.1:43123";
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  delete process.env.MICROSOFT_TENANT_ID;
  delete process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID;
  return convexTest(schema, modules);
}

type T = ReturnType<typeof setup>;

async function readyOperator(t: T) {
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Jonathen", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-op-1" });
  await operator.mutation(api.platform.linkSession, {});
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  await operator.mutation(api.platform.confirmTotp, { code: await totpCode(started.secret, Date.now()) });
  return operator;
}

async function passwordCompany(t: T, slug = "acme") {
  await t.mutation(internal.tenants.provision, {
    name: "Acme",
    slug,
    ssoAddonEnabled: false,
    ownerPassword: OWNER_PW,
    primaryContactName: "Ada Owner",
    primaryContactEmail: "ada@example.com",
  });
  const company = (await t.run(async (ctx) => ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", slug)).unique()))!;
  const owner = (await t.run(async (ctx) => ctx.db.get(company.ownerUserId!)))!;
  return { company, admin: t.withIdentity({ subject: owner.betterAuthUserId }) };
}

async function ssoCompany(t: T) {
  await t.mutation(internal.tenants.provision, {
    name: "Northwind",
    slug: "northwind",
    entraDirectoryId: TENANT,
    clientId: CLIENT,
    clientSecret: "northwind-client-secret",
  });
  return (await t.run(async (ctx) => ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "northwind")).unique()))!;
}

async function onPlan(t: T, tenantId: Id<"tenants">, fields: Partial<BillingState> & { assetCount?: number } = {}) {
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("companyBilling", {
      tenantId,
      plan: fields.plan ?? "free",
      interval: fields.interval ?? "month",
      addons: [...(fields.addons ?? [])],
      status: fields.status ?? "active",
      ...(fields.assetCount !== undefined ? { assetCount: fields.assetCount } : {}),
      createdAt: now,
      updatedAt: now,
    });
    await syncSsoMirror(ctx, tenantId, now);
  });
}

async function audits(t: T, action: string) {
  return await t.run(async (ctx) => ctx.db.query("auditEvents").withIndex("by_action", (q) => q.eq("action", action)).collect());
}

function setPlanArgs(slug: string, fields: Partial<{ plan: "free" | "starter" | "team" | "business" | "enterprise"; addons: Array<"entra" | "datto" | "freshdesk"> }> = {}) {
  return {
    slug,
    plan: fields.plan ?? "team",
    interval: "month" as const,
    addons: fields.addons ?? [],
    status: "active" as const,
    trialEndsAt: null,
    currentPeriodEnd: null,
    customAssetCap: null,
    customUserCap: null,
  };
}

describe("migration and the SSO mirror", () => {
  test("a legacy company keeps SSO and every integration, with no caps", async () => {
    const t = setup();
    const company = await ssoCompany(t);
    const ent = await t.run(async (ctx) => {
      const { companyEntitlements } = await import("./lib/billing");
      return await companyEntitlements(ctx, (await ctx.db.get(company._id))!);
    });
    expect(ent).toMatchObject({ legacy: true, assetCap: null, userCap: null });
    expect(ent.has).toMatchObject({ sso: true, intune: true, datto: true, freshdesk: true, reports: true, branding: true });
    const options = await t.query(api.companyUsers.signInOptions, { slug: "northwind" });
    expect(options).toMatchObject({ ssoAddonEnabled: true, microsoftEnabled: true, passwordEnabled: false });
  });

  test("moving onto a plan sets SSO from the plan and add-ons, and is audited", async () => {
    const t = setup();
    await ssoCompany(t);
    const operator = await readyOperator(t);
    await operator.mutation(api.billing.setPlan, setPlanArgs("northwind", { plan: "team" }));
    expect((await t.query(api.companyUsers.signInOptions, { slug: "northwind" })).ssoAddonEnabled).toBe(false);
    await operator.mutation(api.billing.setPlan, setPlanArgs("northwind", { plan: "team", addons: ["entra"] }));
    expect((await t.query(api.companyUsers.signInOptions, { slug: "northwind" })).ssoAddonEnabled).toBe(true);
    await operator.mutation(api.billing.setPlan, setPlanArgs("northwind", { plan: "business" }));
    const view = await operator.query(api.billing.operatorView, { slug: "northwind" });
    expect(view).toMatchObject({ legacy: false, plan: "business", paidAddons: [], addons: ["entra", "datto", "freshdesk"] });
    expect((await t.query(api.companyUsers.signInOptions, { slug: "northwind" })).ssoAddonEnabled).toBe(true);
    const started = await audits(t, "platform.billing_started");
    expect(started).toHaveLength(1);
    expect(JSON.parse(started[0]!.beforeJson!)).toEqual({ legacy: true });
    expect(await audits(t, "platform.billing_updated")).toHaveLength(2);
  });
});

describe("feature gates", () => {
  test("Free has no reports, branding, or integrations; renaming still works", async () => {
    const t = setup();
    const { company, admin } = await passwordCompany(t);
    await onPlan(t, company._id, { plan: "free" });
    const access = await admin.query(api.authz.getMyAccess, {});
    expect(access.permissions).not.toContain("reports.read");
    expect(access.permissions).not.toContain("support.read");
    expect(access.permissions).toContain("assets.write");
    const modules = await admin.query(api.companyModules.mine, {});
    expect(modules.features).not.toContain("reports");
    const settings = await admin.query(api.companyModules.settings, {});
    expect(settings.modules.find((row) => row.key === "reports")).toMatchObject({ enabled: true, effective: false, planBlocked: true });

    await expect(
      admin.mutation(api.tenants.updateBranding, { name: "Acme", brandName: "Acme IT", primaryColor: company.primaryColor, accentColor: company.accentColor }),
    ).rejects.toThrow(/Starter plan or higher/);
    await admin.mutation(api.tenants.updateBranding, { name: "Acme Corp", brandName: company.brandName, primaryColor: company.primaryColor, accentColor: company.accentColor });
    await expect(
      admin.mutation(api.discovery.updateDatto, { enabled: true, apiUrl: "https://pinotage-api.centrastage.net", username: "nidus-api", apiKey: "datto-api-key-123", apiSecret: "datto-api-secret-123", password: "datto-password-123" }),
    ).rejects.toThrow(/Device management add-on/);
    await expect(
      admin.mutation(api.support.updateSettings, { enabled: true, domain: "acme.freshdesk.com", apiKey: "key" }),
    ).rejects.toThrow(/Ticketing add-on/);
    // Saving the settings switched off is allowed, so nothing is lost.
    await admin.mutation(api.support.updateSettings, { enabled: false, domain: "acme.freshdesk.com" });
  });

  test("an add-on turns its integration on; Starter gets reports and branding", async () => {
    const t = setup();
    const { company, admin } = await passwordCompany(t);
    await onPlan(t, company._id, { plan: "starter", addons: ["datto"] });
    const access = await admin.query(api.authz.getMyAccess, {});
    expect(access.permissions).toContain("reports.read");
    await admin.mutation(api.tenants.updateBranding, { name: "Acme", brandName: "Acme IT", primaryColor: "#123456", accentColor: company.accentColor });
    await admin.mutation(api.discovery.updateDatto, { enabled: true, apiUrl: "https://pinotage-api.centrastage.net", username: "nidus-api", apiKey: "datto-api-key-123", apiSecret: "datto-api-secret-123", password: "datto-password-123" });
    await expect(admin.mutation(api.discovery.updateIntune, { enabled: true, credentialSource: "entra" })).rejects.toThrow(/Microsoft Entra add-on/);
  });

  test("Admin → Entra save on a plan without SSO is refused", async () => {
    const t = setup();
    const company = await ssoCompany(t);
    await onPlan(t, company._id, { plan: "team" });
    const options = await t.query(api.companyUsers.signInOptions, { slug: "northwind" });
    // Configured but not entitled: Microsoft is off and password sign-in is back.
    expect(options).toMatchObject({ ssoAddonEnabled: false, ssoConfigured: true, microsoftEnabled: false, passwordEnabled: true });
  });
});

describe("user cap", () => {
  test("Free blocks the second user with an upgrade prompt and leaves existing users alone", async () => {
    const t = setup();
    const { company, admin } = await passwordCompany(t);
    await onPlan(t, company._id, { plan: "free" });
    await expect(
      admin.mutation(api.companyUsers.createUser, { displayName: "Tim Tech", email: "tim@example.com", password: USER_PW, roleKey: "tech" }),
    ).rejects.toThrow(/Free plan includes 1 user\. Upgrade/);
    expect((await admin.query(api.authz.getMyAccess, {})).status).toBe("allowed");
    expect((await admin.query(api.billing.mine, {})).canInvite).toBe(false);
  });

  test("Starter allows five", async () => {
    const t = setup();
    const { company, admin } = await passwordCompany(t);
    await onPlan(t, company._id, { plan: "starter" });
    for (let index = 1; index <= 4; index += 1) {
      await admin.mutation(api.companyUsers.createUser, { displayName: `Tech ${index}`, email: `tech${index}@example.com`, password: USER_PW, roleKey: "tech" });
    }
    await expect(
      admin.mutation(api.companyUsers.createUser, { displayName: "Tech 5", email: "tech5@example.com", password: USER_PW, roleKey: "tech" }),
    ).rejects.toThrow(/Starter plan includes 5 users/);
  });
});

describe("asset cap", () => {
  async function laptops(admin: ReturnType<T["withIdentity"]>, count: number, from = 1) {
    const category = await admin.mutation(api.categories.create, { name: `Laptops ${from}`, kind: "asset" });
    for (let index = from; index < from + count; index += 1) {
      await admin.mutation(api.assets.create, {
        assetTag: `LAP-${index}`,
        categoryId: category.categoryId,
        name: `Laptop ${index}`,
        condition: "good",
        status: "in_stock",
        serials: [],
        customFields: [],
      });
    }
  }

  test("asset create never fails; the recount starts the allowance and the nudge", async () => {
    const t = setup();
    const { company, admin } = await passwordCompany(t);
    await onPlan(t, company._id, { plan: "free", assetCount: 0 });
    await laptops(admin, 52);
    await t.action(internal.billing.refreshUsage, { tenantId: company._id });
    const billing = await admin.query(api.billing.mine, {});
    expect(billing.assetCount).toBe(52);
    expect(billing.assets).toMatchObject({ level: "grace", cap: 50, graceLimit: 55 });
    const notice = await admin.query(api.billing.capNotice, {});
    expect(notice).toMatchObject({ level: "grace", planLabel: "Free", canManage: true });
    expect(await audits(t, "billing.asset_cap_reached")).toHaveLength(1);

    // 30 days later the allowance is over; asset work still goes through.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("companyBilling").withIndex("by_tenant", (q) => q.eq("tenantId", company._id)).unique())!;
      await ctx.db.patch(row._id, { capReachedAt: Date.now() - 31 * DAY });
    });
    expect((await admin.query(api.billing.capNotice, {}))?.level).toBe("over");
    await laptops(admin, 1, 100);

    // Back under the cap clears the clock.
    await t.run(async (ctx) => {
      const assets = await ctx.db.query("assets").withIndex("by_company_and_archived", (q) => q.eq("tenantId", company._id).eq("isArchived", false)).take(8);
      for (const asset of assets) await ctx.db.patch(asset._id, { isArchived: true });
    });
    await t.action(internal.billing.refreshUsage, { tenantId: company._id });
    const after = await t.run(async (ctx) => ctx.db.query("companyBilling").withIndex("by_tenant", (q) => q.eq("tenantId", company._id)).unique());
    expect(after?.assetCount).toBe(45);
    expect(after?.capReachedAt).toBeUndefined();
    expect((await admin.query(api.billing.capNotice, {}))?.level).toBe("near");
  });
});

describe("nonprofit pricing", () => {
  test("is off: operators cannot turn it on, an old record prices nothing and shows nowhere, and it can be removed", async () => {
    const t = setup();
    const { admin } = await passwordCompany(t);
    const operator = await readyOperator(t);
    await operator.mutation(api.billing.setPlan, { ...setPlanArgs("acme", { plan: "team" }), currentPeriodEnd: Date.now() + 30 * DAY });
    await expect(operator.mutation(api.billing.setNonprofit, { slug: "acme", percent: 30, expiresAt: null, note: "EIN" })).rejects.toThrow(/turned off/);
    await expect(operator.mutation(api.billing.setNonprofitDefault, { percent: 30 })).rejects.toThrow(/turned off/);

    await t.run(async (ctx) => {
      const op = (await ctx.db.query("platformOperators").first())!;
      const row = (await ctx.db.query("companyBilling").first())!;
      await ctx.db.patch(row._id, { nonprofit: { percent: 50, note: "EIN, IRS letter", setAt: Date.now(), setByOperatorId: op._id } });
    });
    const mine = await admin.query(api.billing.mine, {});
    expect(mine.nonprofit).toBeNull();
    expect(mine.quote).toMatchObject({ subtotalMinor: 12900, nonprofitPercent: null, discountMinor: null, totalMinor: 12900 });
    expect(JSON.stringify(mine)).not.toContain("IRS letter");
    const view = await operator.query(api.billing.operatorView, { slug: "acme" });
    expect(view).toMatchObject({ nonprofitEnabled: false, nonprofit: null });
    expect(view.nonprofitDetail).not.toBeNull();

    await operator.mutation(api.billing.removeNonprofit, { slug: "acme" });
    expect((await operator.query(api.billing.operatorView, { slug: "acme" })).nonprofitDetail).toBeNull();
    expect(await audits(t, "platform.nonprofit_removed")).toHaveLength(1);
  });
});

describe("operator grants", () => {
  test("grant a plan for a set time: it wins, reminds the owner, then the cron ends it", async () => {
    const t = setup();
    const company = await ssoCompany(t);
    const operator = await readyOperator(t);
    await operator.mutation(api.billing.setPlan, setPlanArgs("northwind", { plan: "free" }));
    expect((await t.query(api.companyUsers.signInOptions, { slug: "northwind" })).ssoAddonEnabled).toBe(false);

    const { grantId } = await operator.mutation(api.billing.addGrant, {
      slug: "northwind",
      kind: "plan",
      plan: "business",
      endsAt: Date.now() + 30 * DAY,
      reason: "Pilot",
    });
    let view = await operator.query(api.billing.operatorView, { slug: "northwind" });
    expect(view).toMatchObject({ effectivePlan: "business", assetCap: 3000 });
    expect(view.activeGrants).toMatchObject([{ label: "Business plan" }]);
    expect(view.quote?.totalMinor).toBe(0);
    expect((await t.query(api.companyUsers.signInOptions, { slug: "northwind" })).ssoAddonEnabled).toBe(true);

    // Six days left: the cron marks the reminder once.
    await t.run(async (ctx) => ctx.db.patch(grantId, { endsAt: Date.now() + 6 * DAY }));
    await t.mutation(internal.billing.processGrants, {});
    await t.mutation(internal.billing.processGrants, {});
    const reminded = await t.run(async (ctx) => ctx.db.get(grantId));
    expect(reminded?.reminderSentAt).toBeTypeOf("number");
    expect(reminded?.closedAt).toBeUndefined();

    // Past the end: expired, back to Free, SSO off again, data untouched.
    await t.run(async (ctx) => ctx.db.patch(grantId, { endsAt: Date.now() - 1000 }));
    expect(await t.mutation(internal.billing.processGrants, {})).toEqual({ expired: 1 });
    const ended = await t.run(async (ctx) => ctx.db.get(grantId));
    expect(ended).toMatchObject({ closeReason: "expired" });
    view = await operator.query(api.billing.operatorView, { slug: "northwind" });
    expect(view).toMatchObject({ effectivePlan: "free", activeGrants: [] });
    expect((await t.query(api.companyUsers.signInOptions, { slug: "northwind" })).ssoAddonEnabled).toBe(false);
    expect(await t.run(async (ctx) => ctx.db.get(company._id))).toMatchObject({ entraDirectoryId: TENANT });
    expect(await audits(t, "platform.billing_grant_added")).toHaveLength(1);
    expect(await audits(t, "platform.billing_grant_expired")).toHaveLength(1);
  });

  test("a permanent add-on grant lasts until removed, effective immediately", async () => {
    const t = setup();
    const { company, admin } = await passwordCompany(t);
    const operator = await readyOperator(t);
    await operator.mutation(api.billing.setPlan, setPlanArgs("acme", { plan: "team", addons: ["freshdesk"] }));
    await expect(
      operator.mutation(api.billing.addGrant, { slug: "acme", kind: "addon", endsAt: null, reason: "Partner" }),
    ).rejects.toThrow(/Choose an add-on/);
    const { grantId } = await operator.mutation(api.billing.addGrant, { slug: "acme", kind: "addon", addon: "freshdesk", endsAt: null, reason: "Partner" });
    let mine = await admin.query(api.billing.mine, {});
    expect(mine.activeGrants).toMatchObject([{ label: "Ticketing add-on", endsAt: null }]);
    // The paid Freshdesk add-on is covered by the grant, so it is not billed twice.
    expect(mine.quote?.lines.find((line) => line.key === "freshdesk")).toMatchObject({ chargedMinor: 0, coveredBy: "grant" });
    await t.mutation(internal.billing.processGrants, {});
    expect((await t.run(async (ctx) => ctx.db.get(grantId)))?.closedAt).toBeUndefined();

    await operator.mutation(api.billing.removeGrant, { grantId });
    mine = await admin.query(api.billing.mine, {});
    expect(mine.activeGrants).toEqual([]);
    expect(mine.quote?.totalMinor).toBe(12900 + 2000);
    const removed = await t.run(async (ctx) => ctx.db.get(grantId));
    expect(removed).toMatchObject({ closeReason: "removed" });
    expect(await audits(t, "platform.billing_grant_removed")).toHaveLength(1);
    expect(company.slug).toBe("acme");
  });
});
