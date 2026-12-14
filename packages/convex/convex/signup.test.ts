/// <reference types="vite/client" />
import {
  checkSignupSlug,
  isDisposableEmail,
  parseSignupPlan,
  signupBilling,
  signupLandingPath,
  signupPlanProps,
  SIGNUP_TRIAL_DAYS,
  suggestSlug,
} from "@itam/shared";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hashEmailToken } from "./lib/email/tokens";
import { hashPassword } from "./lib/password";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./auth.ts", "!./auth.config.ts", "!./convex.config.ts", "!./http.ts", "!./entra.ts"]);

const DAY = 24 * 60 * 60 * 1000;
const ENV_KEYS = ["ITAM_SIGNUP_ENABLED", "ITAM_LOCAL_DEV_BYPASS", "SITE_URL", "ITAM_EMAIL_API_KEY", "ITAM_EMAIL_FROM"] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.ITAM_SIGNUP_ENABLED = "true";
  process.env.SITE_URL = "http://127.0.0.1:43123";
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  delete process.env.ITAM_EMAIL_API_KEY;
  delete process.env.ITAM_EMAIL_FROM;
});
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

type T = ReturnType<typeof convexTest<typeof schema.tables>>;

let passwordHash: string | null = null;
async function ownerHash() {
  passwordHash ??= await hashPassword("owner-password-123");
  return passwordHash;
}

async function requestSignup(
  t: T,
  overrides: Partial<{ name: string; slug: string; ownerName: string; email: string; clientIp: string; plan: Parameters<typeof parseSignupPlan>[0] }> = {},
) {
  return await t.mutation(internal.signup.request, {
    name: overrides.name ?? "Northwind Traders",
    slug: overrides.slug ?? "northwind",
    ownerName: overrides.ownerName ?? "Nora Owner",
    email: overrides.email ?? "nora@northwind.example",
    passwordHash: await ownerHash(),
    plan: (overrides.plan as never) ?? { kind: "trial" },
    ...(overrides.clientIp ? { clientIp: overrides.clientIp } : {}),
  });
}

/** Stands in for the delivery action: gives the newest request for `email` a known token. */
async function tokenFor(t: T, email: string, token = "t".repeat(43)) {
  const id = await t.run(async (ctx) => {
    const rows = await ctx.db.query("signupRequests").withIndex("by_email", (q) => q.eq("email", email)).collect();
    return rows.filter((row) => !row.revokedAt).sort((a, b) => b.createdAt - a.createdAt)[0]!._id;
  });
  const context = await t.mutation(internal.signup.attachToken, { requestId: id as Id<"signupRequests">, tokenHash: await hashEmailToken(token) });
  return { token, tokenHash: await hashEmailToken(token), context };
}

async function companyBySlug(t: T, slug: string) {
  return await t.run(async (ctx) => ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", slug)).unique());
}

describe("shared signup rules", () => {
  test("subdomain rules: reserved, demo, punycode and format", () => {
    expect(checkSignupSlug("Northwind")).toEqual({ ok: true, slug: "northwind" });
    for (const slug of ["www", "admin", "platform", "demo", "start", "billing"]) {
      expect(checkSignupSlug(slug)).toMatchObject({ ok: false, reason: "reserved" });
    }
    expect(checkSignupSlug("xn--nrthwind-x4a")).toMatchObject({ ok: false, reason: "reserved" });
    expect(checkSignupSlug("a")).toMatchObject({ ok: false, reason: "invalid" });
    expect(checkSignupSlug("-acme")).toMatchObject({ ok: false, reason: "invalid" });
    expect(checkSignupSlug("acme_co")).toMatchObject({ ok: false, reason: "invalid" });
  });

  test("slug suggestions from a company name", () => {
    expect(suggestSlug("Northwind Traders, Inc.")).toBe("northwind-traders-inc");
    expect(suggestSlug("  Café & Co  ")).toBe("cafe-and-co");
    expect(suggestSlug("x".repeat(60)).length).toBe(40);
  });

  test("throwaway inboxes, including their subdomains", () => {
    expect(isDisposableEmail("a@mailinator.com")).toBe(true);
    expect(isDisposableEmail("a@Team.Mailinator.com")).toBe(true);
    expect(isDisposableEmail("a@yopmail.fr")).toBe(true);
    expect(isDisposableEmail("a@northwind.example")).toBe(false);
    expect(isDisposableEmail("a@notmailinator.com")).toBe(false);
  });

  test("plan choices parse strictly", () => {
    expect(parseSignupPlan({ kind: "trial" })).toEqual({ kind: "trial" });
    expect(parseSignupPlan({ kind: "paid", plan: "team", interval: "year" })).toEqual({ kind: "paid", plan: "team", interval: "year" });
    expect(parseSignupPlan({ kind: "paid", plan: "enterprise", interval: "year" })).toBeNull();
    expect(parseSignupPlan({ kind: "paid", plan: "team", interval: "week" })).toBeNull();
    expect(parseSignupPlan("trial")).toBeNull();
  });

  test("starting billing, landing page and analytics props per choice", () => {
    const now = Date.UTC(2026, 10, 15);
    expect(signupBilling({ kind: "trial" }, now)).toEqual({ plan: "business", interval: "month", trialEndsAt: now + SIGNUP_TRIAL_DAYS * DAY });
    expect(signupBilling({ kind: "free" }, now)).toEqual({ plan: "free", interval: "month", trialEndsAt: null });
    expect(signupBilling({ kind: "paid", plan: "team", interval: "year" }, now)).toEqual({ plan: "free", interval: "year", trialEndsAt: null });
    expect(signupLandingPath({ kind: "paid", plan: "team", interval: "year" })).toBe("/admin/billing?checkout=start&plan=team&interval=year");
    expect(signupLandingPath({ kind: "trial" })).toBe("/dashboard");
    expect(signupPlanProps({ kind: "trial" })).toEqual({ plan: "business", trial: true });
    expect(signupPlanProps({ kind: "paid", plan: "starter", interval: "month" })).toEqual({ plan: "starter", trial: false });
  });
});

describe("signup.check", () => {
  test("available, taken, reserved and invalid", async () => {
    const t = convexTest(schema, modules);
    expect(await t.query(api.signup.check, { slug: "northwind" })).toEqual({
      status: "available",
      message: "Available.",
      url: "https://northwind.nidus.sh",
      signupEnabled: true,
    });
    await requestSignup(t);
    const { tokenHash } = await tokenFor(t, "nora@northwind.example");
    await t.mutation(internal.signup.confirm, { tokenHash });
    expect(await t.query(api.signup.check, { slug: "Northwind" })).toMatchObject({ status: "taken", url: null });
    expect(await t.query(api.signup.check, { slug: "www" })).toMatchObject({ status: "reserved" });
    expect(await t.query(api.signup.check, { slug: "demo" })).toMatchObject({ status: "reserved" });
    expect(await t.query(api.signup.check, { slug: "no spaces" })).toMatchObject({ status: "invalid" });
  });
});

describe("signup.request", () => {
  test("stores a request and creates no company until the email is confirmed", async () => {
    const t = convexTest(schema, modules);
    expect(await requestSignup(t, { email: " Nora@Northwind.example " })).toEqual({ status: "sent", email: "nora@northwind.example" });
    const rows = await t.run(async (ctx) => ctx.db.query("signupRequests").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ slug: "northwind", email: "nora@northwind.example", plan: { kind: "trial" }, tokenHash: "" });
    expect(rows[0]!.expiresAt - rows[0]!.createdAt).toBe(DAY);
    expect(await companyBySlug(t, "northwind")).toBeNull();
  });

  test("refuses reserved and taken subdomains, throwaway inboxes and bad names", async () => {
    const t = convexTest(schema, modules);
    expect(await requestSignup(t, { slug: "admin" })).toMatchObject({ status: "invalid", field: "slug", message: "That subdomain is reserved." });
    expect(await requestSignup(t, { slug: "demo" })).toMatchObject({ status: "invalid", field: "slug" });
    expect(await requestSignup(t, { email: "x@mailinator.com" })).toMatchObject({ status: "invalid", field: "email" });
    expect(await requestSignup(t, { email: "not-an-email" })).toMatchObject({ status: "invalid", field: "email" });
    expect(await requestSignup(t, { name: "N" })).toMatchObject({ status: "invalid", field: "name" });
    expect(await requestSignup(t, { ownerName: "" })).toMatchObject({ status: "invalid", field: "ownerName" });
    await t.mutation(internal.tenants.provision, {
      name: "Contoso",
      slug: "contoso",
      ownerPassword: "owner-password-123",
      primaryContactName: "Cora",
      primaryContactEmail: "cora@contoso.example",
    });
    expect(await requestSignup(t, { slug: "contoso" })).toMatchObject({ status: "invalid", field: "slug", message: "That subdomain is taken." });
    expect(await t.run(async (ctx) => ctx.db.query("signupRequests").collect())).toHaveLength(0);
  });

  test("refuses when signup is closed in platform settings", async () => {
    const t = convexTest(schema, modules);
    delete process.env.ITAM_SIGNUP_ENABLED;
    await t.run(async (ctx) => {
      await ctx.db.insert("platformSettings", { key: "global", settingsJson: JSON.stringify({ signup: { publicEnabled: false } }), updatedAt: Date.now() });
    });
    expect(await requestSignup(t)).toMatchObject({ status: "invalid", field: "closed" });
  });

  test("rate limits per email and per client IP", async () => {
    const t = convexTest(schema, modules);
    for (let i = 0; i < 3; i += 1) {
      expect(await requestSignup(t, { slug: `acme-${i}`, email: "same@acme.example" })).toMatchObject({ status: "sent" });
    }
    expect(await requestSignup(t, { slug: "acme-3", email: "same@acme.example" })).toMatchObject({ status: "limited" });
    for (let i = 0; i < 5; i += 1) {
      expect(await requestSignup(t, { slug: `ip-${i}`, email: `p${i}@ip.example`, clientIp: "203.0.113.9" })).toMatchObject({ status: "sent" });
    }
    expect(await requestSignup(t, { slug: "ip-5", email: "p5@ip.example", clientIp: "203.0.113.9" })).toMatchObject({ status: "limited" });
    expect(await requestSignup(t, { slug: "ip-6", email: "p6@ip.example", clientIp: "203.0.113.10" })).toMatchObject({ status: "sent" });
  });

  test("a request from the iOS app is trial only, and its link opens the app", async () => {
    const t = convexTest(schema, modules);
    const base = { name: "Northwind Traders", slug: "northwind", ownerName: "Nora Owner", email: "nora@northwind.example", passwordHash: await ownerHash() };
    expect(await t.mutation(internal.signup.request, { ...base, plan: { kind: "free" }, client: "ios" })).toMatchObject({ status: "invalid", field: "plan" });
    expect(await t.mutation(internal.signup.request, { ...base, plan: { kind: "trial" }, client: "ios" })).toMatchObject({ status: "sent" });
    const { context } = await tokenFor(t, "nora@northwind.example");
    expect(context?.app).toBe(true);
    await requestSignup(t, { email: "web@northwind.example" });
    expect((await tokenFor(t, "web@northwind.example")).context?.app).toBe(false);
  });

  test("a newer request replaces the older link for the same address", async () => {
    const t = convexTest(schema, modules);
    await requestSignup(t, { slug: "first" });
    const first = await tokenFor(t, "nora@northwind.example", "a".repeat(43));
    await requestSignup(t, { slug: "second" });
    expect(await t.mutation(internal.signup.confirm, { tokenHash: first.tokenHash })).toMatchObject({ status: "expired" });
    const second = await tokenFor(t, "nora@northwind.example", "b".repeat(43));
    expect(await t.mutation(internal.signup.confirm, { tokenHash: second.tokenHash })).toMatchObject({ status: "ok", slug: "second" });
  });
});

describe("signup.confirm", () => {
  test("the default creates the company on a 14-day Business trial with the owner signed up and confirmed", async () => {
    const t = convexTest(schema, modules);
    await requestSignup(t);
    const { tokenHash, context } = await tokenFor(t, "nora@northwind.example");
    expect(context).toMatchObject({ email: "nora@northwind.example", name: "Northwind Traders", trial: true, companyUrl: "https://northwind.nidus.sh" });
    const before = Date.now();
    const result = await t.mutation(internal.signup.confirm, { tokenHash });
    expect(result).toMatchObject({ status: "ok", slug: "northwind", landing: "/dashboard", plan: { kind: "trial" }, displayName: "Nora Owner" });

    const company = (await companyBySlug(t, "northwind"))!;
    expect(company).toMatchObject({ name: "Northwind Traders", status: "active", ssoAddonEnabled: true, onboardingOpen: true, primaryContactEmail: "nora@northwind.example" });
    const billing = (await t.run(async (ctx) => ctx.db.query("companyBilling").withIndex("by_tenant", (q) => q.eq("tenantId", company._id)).unique()))!;
    expect(billing).toMatchObject({ plan: "business", status: "trialing", interval: "month" });
    expect(billing.trialEndsAt! - before).toBeGreaterThanOrEqual(14 * DAY - 1000);
    expect(billing.trialEndsAt! - before).toBeLessThanOrEqual(14 * DAY + 5000);

    const owner = (await t.run(async (ctx) => ctx.db.get(company.ownerUserId!)))!;
    expect(owner).toMatchObject({ email: "nora@northwind.example", displayName: "Nora Owner" });
    const credential = (await t.run(async (ctx) => ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", owner._id)).unique()))!;
    expect(credential.passwordHash).toBe(await ownerHash());
    expect(credential.emailVerifiedAt).toBeTypeOf("number");

    const request = (await t.run(async (ctx) => ctx.db.query("signupRequests").collect()))[0]!;
    expect(request).toMatchObject({ tenantId: company._id, passwordHash: "" });
    expect(request.usedAt).toBeTypeOf("number");

    // The owner is an admin and sees the trial banner and the checklist.
    const admin = t.withIdentity({ subject: owner.betterAuthUserId });
    expect(await admin.query(api.billing.trialNotice, {})).toMatchObject({ plan: "business", planLabel: "Business", trialEndsAt: billing.trialEndsAt });
    expect(await admin.query(api.onboarding.checklist, {})).toEqual({
      steps: [
        { key: "location", done: false },
        { key: "category", done: false },
        { key: "asset", done: false },
        { key: "teammate", done: false },
      ],
      allDone: false,
    });

    // A second click does not create anything; it points at the company.
    expect(await t.mutation(internal.signup.confirm, { tokenHash })).toEqual({ status: "used", slug: "northwind" });
    expect(await t.run(async (ctx) => (await ctx.db.query("tenants").collect()).length)).toBe(1);
  });

  test("a paid pick starts on Free and lands on checkout", async () => {
    const t = convexTest(schema, modules);
    await requestSignup(t, { plan: { kind: "paid", plan: "team", interval: "year" } });
    const { tokenHash } = await tokenFor(t, "nora@northwind.example");
    expect(await t.mutation(internal.signup.confirm, { tokenHash })).toMatchObject({
      status: "ok",
      landing: "/admin/billing?checkout=start&plan=team&interval=year",
    });
    const company = (await companyBySlug(t, "northwind"))!;
    const billing = (await t.run(async (ctx) => ctx.db.query("companyBilling").withIndex("by_tenant", (q) => q.eq("tenantId", company._id)).unique()))!;
    expect(billing).toMatchObject({ plan: "free", status: "active", interval: "year" });
    expect(billing.trialEndsAt).toBeUndefined();
    const owner = (await t.run(async (ctx) => ctx.db.get(company.ownerUserId!)))!;
    expect(await t.withIdentity({ subject: owner.betterAuthUserId }).query(api.billing.trialNotice, {})).toBeNull();
  });

  test("Free starts on Free with no trial", async () => {
    const t = convexTest(schema, modules);
    await requestSignup(t, { plan: { kind: "free" } });
    const { tokenHash } = await tokenFor(t, "nora@northwind.example");
    await t.mutation(internal.signup.confirm, { tokenHash });
    const company = (await companyBySlug(t, "northwind"))!;
    const billing = (await t.run(async (ctx) => ctx.db.query("companyBilling").withIndex("by_tenant", (q) => q.eq("tenantId", company._id)).unique()))!;
    expect(billing).toMatchObject({ plan: "free", status: "active" });
  });

  test("a subdomain taken while the email was on its way is refused", async () => {
    const t = convexTest(schema, modules);
    await requestSignup(t);
    const { tokenHash } = await tokenFor(t, "nora@northwind.example");
    await requestSignup(t, { email: "other@else.example" });
    const other = await tokenFor(t, "other@else.example", "o".repeat(43));
    expect(await t.mutation(internal.signup.confirm, { tokenHash: other.tokenHash })).toMatchObject({ status: "ok" });
    expect(await t.mutation(internal.signup.confirm, { tokenHash })).toMatchObject({ status: "taken" });
    expect(await t.run(async (ctx) => (await ctx.db.query("tenants").collect()).length)).toBe(1);
  });

  test("unknown and expired links create nothing", async () => {
    const t = convexTest(schema, modules);
    expect(await t.mutation(internal.signup.confirm, { tokenHash: await hashEmailToken("nope".repeat(11)) })).toMatchObject({ status: "invalid" });
    expect(await t.mutation(internal.signup.confirm, { tokenHash: "" })).toMatchObject({ status: "invalid" });
    await requestSignup(t);
    const { tokenHash } = await tokenFor(t, "nora@northwind.example");
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("signupRequests").collect())[0]!;
      await ctx.db.patch(row._id, { expiresAt: Date.now() - 1 });
    });
    expect(await t.mutation(internal.signup.confirm, { tokenHash })).toMatchObject({ status: "expired" });
    expect(await companyBySlug(t, "northwind")).toBeNull();
  });
});

describe("onboarding checklist", () => {
  test("ticks off as the company is set up, and the owner can dismiss it", async () => {
    const t = convexTest(schema, modules);
    await requestSignup(t);
    const { tokenHash } = await tokenFor(t, "nora@northwind.example");
    await t.mutation(internal.signup.confirm, { tokenHash });
    const company = (await companyBySlug(t, "northwind"))!;
    const owner = (await t.run(async (ctx) => ctx.db.get(company.ownerUserId!)))!;
    const admin = t.withIdentity({ subject: owner.betterAuthUserId });
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("users", {
        tenantId: company._id,
        betterAuthUserId: "pending:teammate",
        email: "tom@northwind.example",
        displayName: "Tom",
        lifecycle: "active",
        accountEnabled: true,
        isArchived: false,
        createdAt: now,
        updatedAt: now,
      });
    });
    const steps = (await admin.query(api.onboarding.checklist, {}))!.steps;
    expect(steps.find((row) => row.key === "teammate")?.done).toBe(true);
    await admin.mutation(api.onboarding.dismiss, {});
    expect(await admin.query(api.onboarding.checklist, {})).toBeNull();
  });

  test("companies that did not sign up themselves never see it", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.tenants.provision, {
      name: "Contoso",
      slug: "contoso",
      ownerPassword: "owner-password-123",
      primaryContactName: "Cora",
      primaryContactEmail: "cora@contoso.example",
    });
    const company = (await companyBySlug(t, "contoso"))!;
    const owner = (await t.run(async (ctx) => ctx.db.get(company.ownerUserId!)))!;
    expect(await t.withIdentity({ subject: owner.betterAuthUserId }).query(api.onboarding.checklist, {})).toBeNull();
  });
});
