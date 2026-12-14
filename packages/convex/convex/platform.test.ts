/// <reference types="vite/client" />
import {
  DEFAULT_TENETS,
  defaultTenets,
  resolveHostWithPreview,
  resolveRequestHost,
} from "@itam/shared";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { createAuth } from "./auth";
import { clearPlatformTotp, emailCredentialRejection } from "./lib/platformAuth";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./http.ts",
  "!./entra.ts",
]);

const OPERATOR = "ops@nidus.example";
const TENANT = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SECRET = "northwind-client-secret";

const ENV_KEYS = [
  "ITAM_LOCAL_DEV_BYPASS",
  "ITAM_PLATFORM_ADMIN_EMAIL",
  "ITAM_SIGNUP_ENABLED",
  "ITAM_APEX_DOMAIN",
  "SITE_URL",
  "MICROSOFT_TENANT_ID",
  "ITAM_BOOTSTRAP_ADMIN_GROUP_ID",
] as const;

function restoreEnv() {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    saved.set(key, process.env[key]);
  }
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}

async function withEnv(run: () => Promise<void>) {
  const restore = restoreEnv();
  try {
    await run();
  } finally {
    restore();
  }
}

function openOperatorEnv() {
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  delete process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID;
  delete process.env.ITAM_APEX_DOMAIN;
  process.env.ITAM_PLATFORM_ADMIN_EMAIL = OPERATOR;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  process.env.SITE_URL = "http://127.0.0.1:43123";
}

async function readyOperator(t: ReturnType<typeof convexTest<typeof schema.tables>>) {
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Jonathen", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-op-1" });
  expect(await operator.mutation(api.platform.linkSession, {})).toEqual({
    linked: true,
    companyUser: false,
  });
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  const session = await operator.query(api.platform.session, {});
  expect(session.state).toBe("needs_enrollment");
  expect(JSON.stringify(session)).not.toContain(started.secret);
  await expect(operator.query(api.platform.getTenets, {})).rejects.toThrow(/two-factor/i);
  await operator.mutation(api.platform.confirmTotp, { code: await totpCode(started.secret, Date.now()) });
  expect((await operator.query(api.platform.session, {})).state).toBe("ready");
  expect(JSON.stringify(await operator.query(api.platform.getTenets, {}))).not.toContain(started.secret);
  await expect(operator.mutation(api.platform.beginTotpEnrollment, {})).rejects.toThrow(/already enrolled/i);
  return operator;
}

async function companyAdmin(t: ReturnType<typeof convexTest<typeof schema.tables>>) {
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.tenants.provision, {
    name: "Northwind",
    slug: "northwind",
    entraDirectoryId: TENANT,
    clientId: CLIENT,
    clientSecret: SECRET,
    primaryContactName: "Ada Admin",
    primaryContactEmail: "ada@northwind.example",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-admin",
    entraObjectId: ADMIN_OID,
    entraTenantId: TENANT,
    displayName: "Ada Admin",
    email: "ada@northwind.example",
    groupIds: [],
    source: "graph",
  });
  return t.withIdentity({ subject: "ba-admin", email: "ada@northwind.example" });
}

describe("host and tenet defaults", () => {
  test("resolves apex, platform, and company hosts", () => {
    expect(resolveRequestHost("nidus.localhost", "nidus.localhost")).toEqual({ kind: "apex" });
    expect(resolveRequestHost("www.nidus.localhost", "nidus.localhost")).toEqual({ kind: "apex" });
    expect(resolveRequestHost("app.nidus.localhost:443", "nidus.localhost")).toEqual({ kind: "apex" });
    expect(resolveRequestHost("platform.nidus.localhost", "nidus.localhost")).toEqual({ kind: "platform" });
    expect(resolveRequestHost("admin.nidus.localhost", "nidus.localhost")).toEqual({ kind: "platform" });
    expect(resolveRequestHost("northwind.nidus.localhost", "nidus.localhost")).toEqual({
      kind: "company",
      slug: "northwind",
    });
    expect(resolveRequestHost("www.northwind.nidus.localhost", "nidus.localhost")).toEqual({ kind: "ignored" });
    expect(resolveRequestHost("localhost:43123", "nidus.localhost")).toEqual({ kind: "apex" });
    expect(resolveHostWithPreview("localhost:43123", "?previewHost=acme.nidus.localhost", "nidus.localhost")).toEqual({
      kind: "company",
      slug: "acme",
    });
    expect(resolveHostWithPreview("northwind.nidus.localhost", "?previewHost=other.nidus.localhost", "nidus.localhost")).toEqual({
      kind: "company",
      slug: "northwind",
    });
    expect(DEFAULT_TENETS.discovery.requireHumanApproval).toBe(true);
    expect(DEFAULT_TENETS.discovery.neverAutoRetireOnAbsence).toBe(true);
    expect(DEFAULT_TENETS.freshdesk).toMatchObject({
      windowDays: 90,
      qualifyingCount: 5,
      reviewsNeverAutoRetire: true,
      recurringThreshold: 3,
    });
    expect(DEFAULT_TENETS.custody).toEqual({
      acknowledgmentRequired: true,
      intunePrimaryUserSuggestionOnly: true,
    });
    expect(DEFAULT_TENETS.operations).toEqual({
      countSyncNeverAutoCreates: true,
      adjustmentsNeedApproval: true,
    });
    expect(DEFAULT_TENETS.catalog).toEqual({
      softArchiveOnly: true,
      serialOptional: true,
      tagUniquePerCompany: true,
    });
    expect(DEFAULT_TENETS.notifications).toMatchObject({
      quietHourStartUtc: 20,
      quietHourEndUtc: 7,
      digestHourUtc: 7,
      digestMinuteUtc: 15,
      ackReminderHours: [24, 72],
    });
  });
});

describe("platform operator", () => {
  test("keeps email and password off the customer path", async () => {
    await withEnv(async () => {
      delete process.env.ITAM_LOCAL_DEV_BYPASS;
      delete process.env.ITAM_PLATFORM_ADMIN_EMAIL;
      const disabled = createAuth({} as never);
      void disabled.$context.catch(() => undefined);
      expect(disabled.options.emailAndPassword?.enabled).toBe(false);
      expect(await emailCredentialRejection({}, "/sign-in/email", "ada@northwind.example")).toMatch(/disabled/i);
      expect(await emailCredentialRejection({}, "/callback/microsoft", "ada@northwind.example")).toBeNull();

      process.env.ITAM_PLATFORM_ADMIN_EMAIL = OPERATOR;
      const enabled = createAuth({} as never);
      void enabled.$context.catch(() => undefined);
      expect(enabled.options.emailAndPassword?.enabled).toBe(true);
      expect(await emailCredentialRejection({}, "/sign-in/email", "ada@northwind.example")).toMatch(/platform operator/i);
      // The first operator comes from platform.bootstrap with the bootstrap code, not Better Auth sign-up.
      expect(await emailCredentialRejection({}, "/sign-up/email", OPERATOR)).toMatch(/platform operator/i);
      expect(await emailCredentialRejection({}, "/callback/microsoft", "ada@northwind.example")).toBeNull();
    });
  });

  test("requires two-factor before tenets, and does not create a company user", async () => {
    await withEnv(async () => {
      openOperatorEnv();
      const t = convexTest(schema, modules);
      const operator = await readyOperator(t);
      expect(await operator.query(api.platform.getTenets, {})).toMatchObject({
        tenets: defaultTenets(),
        signupEnabled: true,
      });
      const admin = await companyAdmin(t);
      await expect(admin.mutation(api.platform.updateTenets, { tenets: defaultTenets() })).rejects.toThrow(/not a platform operator/i);
      await expect(
        t.mutation(internal.authz.applyDirectorySync, {
          betterAuthUserId: "op-1",
          entraObjectId: ADMIN_OID,
          entraTenantId: TENANT,
          displayName: "Jonathen",
          email: OPERATOR,
          groupIds: [],
          source: "graph",
        }),
      ).rejects.toThrow(/not company users/i);
      const users = await t.run(async (ctx) => ctx.db.query("users").take(10));
      expect(users.some((user) => user.betterAuthUserId === "op-1" || user.email === OPERATOR)).toBe(false);

      await t.run(async (ctx) => {
        expect(await emailCredentialRejection(ctx, "/sign-in/email", "ada@northwind.example")).toMatch(/platform operator/i);
        expect(await emailCredentialRejection(ctx, "/callback/microsoft", "ada@northwind.example")).toBeNull();
        await clearPlatformTotp(ctx, OPERATOR);
      });
      expect((await operator.query(api.platform.session, {})).state).toBe("needs_totp");
      await expect(operator.query(api.platform.listCompanies, {})).rejects.toThrow(/two-factor/i);
    });
  });

  test("audits a tenet change and enforces it", async () => {
    await withEnv(async () => {
      openOperatorEnv();
      const t = convexTest(schema, modules);
      const operator = await readyOperator(t);
      const admin = await companyAdmin(t);
      const category = await admin.mutation(api.categories.create, {
        name: "Laptops",
        kind: "asset",
      });
      const created = await admin.mutation(api.assets.create, {
        assetTag: "LAP-1",
        categoryId: category.categoryId,
        name: "Spare laptop",
        condition: "good",
        status: "in_stock",
        serials: [],
        customFields: [],
      });
      await expect(admin.mutation(api.assets.purge, { assetId: created.assetId })).rejects.toThrow(/soft archive/i);

      const companyId = await t.run(async (ctx) => {
        const company = await ctx.db
          .query("tenants")
          .withIndex("by_slug", (q) => q.eq("slug", "northwind"))
          .unique();
        return company!._id;
      });
      const held = await t.mutation(internal.discovery.applySyncBatch, {
        tenantId: companyId,
        provider: "intune",
        seenAt: Date.now(),
        devices: [{ externalId: "held-1", name: "Held laptop", serialRaw: "HELD-1" }],
      });
      expect(held.assetsCreated).toBe(0);

      const next = defaultTenets();
      next.discovery.requireHumanApproval = false;
      next.catalog.softArchiveOnly = false;
      next.catalog.serialOptional = false;
      await operator.mutation(api.platform.updateTenets, { tenets: next });
      const audited = await t.run(async (ctx) =>
        ctx.db
          .query("auditEvents")
          .withIndex("by_action", (q) => q.eq("action", "platform.tenets_updated"))
          .take(5),
      );
      expect(audited).toHaveLength(1);
      expect(audited[0]?.beforeJson).toContain('"requireHumanApproval":true');
      expect(audited[0]?.afterJson).toContain('"requireHumanApproval":false');

      await expect(
        admin.mutation(api.assets.create, {
          assetTag: "LAP-2",
          categoryId: category.categoryId,
          name: "Needs a serial",
          condition: "good",
          status: "in_stock",
          serials: [],
          customFields: [],
        }),
      ).rejects.toThrow(/serial number is required/i);
      await admin.mutation(api.assets.purge, { assetId: created.assetId });
      await expect(admin.query(api.assets.get, { assetId: created.assetId })).rejects.toThrow(/not found/i);

      const createdFromSource = await t.mutation(internal.discovery.applySyncBatch, {
        tenantId: companyId,
        provider: "intune",
        seenAt: Date.now(),
        devices: [{ externalId: "auto-1", name: "Auto laptop", serialRaw: "AUTO-1" }],
      });
      expect(createdFromSource.assetsCreated).toBe(2);

      const restored = defaultTenets();
      await operator.mutation(api.platform.updateTenets, { tenets: restored });
      await operator.mutation(api.platform.updateCompanyTenets, {
        slug: "northwind",
        override: { discovery: { requireHumanApproval: false, neverAutoRetireOnAbsence: true } },
      });
      const overridden = await t.mutation(internal.discovery.applySyncBatch, {
        tenantId: companyId,
        provider: "intune",
        seenAt: Date.now(),
        devices: [{ externalId: "auto-2", name: "Override laptop", serialRaw: "AUTO-2" }],
      });
      expect(overridden.assetsCreated).toBe(1);
      await expect(
        operator.mutation(api.platform.updateTenets, {
          tenets: { ...defaultTenets(), catalog: { ...defaultTenets().catalog, tagUniquePerCompany: false } },
        }),
      ).rejects.toThrow(/unique/i);

      const listed = await operator.query(api.platform.listCompanies, {});
      expect(JSON.stringify(listed)).not.toContain(SECRET);
      expect(listed.companies.find((company) => company.slug === "northwind")).toMatchObject({
        status: "active",
        entraDirectoryId: TENANT,
        primaryContactEmail: "ada@northwind.example",
      });
    });
  });

  test("rejects reserved and duplicate subdomains and resolves the configured apex", async () => {
    await withEnv(async () => {
      openOperatorEnv();
      const t = convexTest(schema, modules);
      expect(await t.query(api.system.resolveHost, { host: "northwind.nidus.sh" })).toEqual({
        kind: "company",
        slug: "northwind",
      });
      expect(await t.query(api.system.resolveHost, { host: "platform.nidus.sh" })).toEqual({
        kind: "platform",
        slug: null,
      });
      expect(await t.query(api.system.resolveHost, { host: "localhost:43123" })).toEqual({
        kind: "apex",
        slug: null,
      });
      const reserved = await t.query(api.signup.check, { slug: "www" });
      expect(reserved.status).toBe("reserved");
      expect(reserved.message).toMatch(/reserved/i);
      await expect(
        t.mutation(internal.tenants.provision, {
          name: "Web",
          slug: "admin",
          entraDirectoryId: TENANT,
          clientId: CLIENT,
          clientSecret: SECRET,
        }),
      ).rejects.toThrow(/reserved/i);
      const created = await t.mutation(internal.tenants.provision, {
        name: "Northwind",
        slug: "northwind",
        entraDirectoryId: TENANT,
        clientId: CLIENT,
        clientSecret: SECRET,
      });
      expect(created.url).toBe("https://northwind.nidus.sh");
      await expect(
        t.mutation(internal.tenants.provision, {
          name: "Northwind two",
          slug: "Northwind",
          entraDirectoryId: "44444444-4444-4444-8444-444444444444",
          clientId: CLIENT,
          clientSecret: SECRET,
        }),
      ).rejects.toThrow(/already in use/i);

      const operator = await readyOperator(t);
      const tenets = defaultTenets();
      tenets.signup.apexDomain = "nidus.example";
      tenets.signup.publicEnabled = false;
      await operator.mutation(api.platform.updateTenets, { tenets });
      expect(await t.query(api.system.signupAvailable, {})).toEqual({
        enabled: false,
        apexDomain: "nidus.example",
      });
      expect(await t.query(api.system.resolveHost, { host: "northwind.nidus.example" })).toEqual({
        kind: "company",
        slug: "northwind",
      });
      expect(await t.query(api.system.resolveHost, { host: "www.nidus.example" })).toEqual({
        kind: "apex",
        slug: null,
      });
      await expect(
        t.mutation(internal.tenants.provision, {
          name: "Contoso",
          slug: "contoso",
          entraDirectoryId: "55555555-5555-4555-8555-555555555555",
          clientId: CLIENT,
          clientSecret: SECRET,
        }),
      ).rejects.toThrow(/not enabled/i);
    });
  });
});
