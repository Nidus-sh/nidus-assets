/// <reference types="vite/client" />
import betterAuthTest from "@convex-dev/better-auth/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./auth.ts", "!./auth.config.ts", "!./convex.config.ts", "!./http.ts", "!./entra.ts"]);
const OPERATOR = "ops@nidus.example";
const ENV_KEYS = ["ITAM_LOCAL_DEV_BYPASS", "ITAM_PLATFORM_ADMIN_EMAIL", "ITAM_SIGNUP_ENABLED", "SITE_URL"] as const;
type T = ReturnType<typeof convexTest<typeof schema.tables>>;

async function withEnv(run: () => Promise<void>) {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) saved.set(key, process.env[key]);
  try {
    delete process.env.ITAM_LOCAL_DEV_BYPASS;
    process.env.ITAM_PLATFORM_ADMIN_EMAIL = OPERATOR;
    process.env.ITAM_SIGNUP_ENABLED = "true";
    process.env.SITE_URL = "http://127.0.0.1:43123";
    await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function setup() {
  const t = convexTest(schema, modules);
  betterAuthTest.register(t);
  return t;
}

async function setupCompany(t: T) {
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Jonathen", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-op-1" });
  await operator.mutation(api.platform.linkSession, {});
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  await operator.mutation(api.platform.confirmTotp, { code: await totpCode(started.secret, Date.now()) });
  await operator.action(api.platformConsole.provisionTenant, { name: "Contoso", slug: "contoso", ownerName: "Ada Owner", ownerEmail: "ada@contoso.example" });
  const company = await t.run(async (ctx) => (await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "contoso")).unique())!);
  await t.run(async (ctx) => {
    const cred = await ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", company.ownerUserId!)).unique();
    if (cred) await ctx.db.patch(cred._id, { mustChangePassword: false });
  });
  return company;
}

async function addViewer(t: T, tenantId: Id<"tenants">, email: string) {
  const userId = await t.run(async (ctx) => {
    const now = Date.now();
    const id = await ctx.db.insert("users", {
      tenantId, betterAuthUserId: `pending:${email}`, email, displayName: email, lifecycle: "active",
      accountEnabled: true, isArchived: false, lastMembershipSyncAt: now, createdAt: now, updatedAt: now,
    });
    const role = await ctx.db.query("roles").withIndex("by_key", (q) => q.eq("key", "viewer")).unique();
    await ctx.db.insert("userRoleGrants", { tenantId, userId: id, roleId: role!._id, source: "direct", locationScope: "all", grantedAt: now });
    return id;
  });
  const created = (await t.run(async (ctx) =>
    ctx.runMutation(components.betterAuth.adapter.create, {
      input: { model: "user", data: { name: email, email, emailVerified: true, createdAt: Date.now(), updatedAt: Date.now() } },
    }),
  )) as { _id: string };
  await t.mutation(internal.companyUsers.bindBetterAuthUser, { userId, betterAuthUserId: created._id });
  return { userId, client: t.withIdentity({ subject: created._id, email }) };
}

describe("per-user appearance", () => {
  test("new users follow company branding; overrides are per user; reset clears", async () => {
    await withEnv(async () => {
      const t = setup();
      const company = await setupCompany(t);
      const ana = await addViewer(t, company._id, "ana@contoso.example");
      const bo = await addViewer(t, company._id, "bo@contoso.example");

      const fresh = await ana.client.query(api.authz.getMyAccess, {});
      expect(fresh.appearance).toBeNull();

      await ana.client.mutation(api.profile.setMyAppearance, { primaryColor: "#123", accentColor: "#E11D48" });
      const mine = await ana.client.query(api.authz.getMyAccess, {});
      expect(mine.appearance).toEqual({ primaryColor: "#112233", accentColor: "#e11d48" });
      // Company branding is untouched; another user still follows it.
      expect(mine.company?.primaryColor).toBe(company.primaryColor);
      expect((await bo.client.query(api.authz.getMyAccess, {})).appearance).toBeNull();

      // Only one color overridden: the other follows the company.
      await ana.client.mutation(api.profile.setMyAppearance, { primaryColor: null, accentColor: "#e11d48" });
      expect((await ana.client.query(api.authz.getMyAccess, {})).appearance).toEqual({ primaryColor: null, accentColor: "#e11d48" });

      await ana.client.mutation(api.profile.setMyAppearance, { primaryColor: null, accentColor: null });
      expect((await ana.client.query(api.authz.getMyAccess, {})).appearance).toBeNull();
      const rows = await t.run(async (ctx) => ctx.db.query("userAppearance").collect());
      expect(rows).toHaveLength(0);
    });
  });

  test("rejects invalid hex and signed-out callers", async () => {
    await withEnv(async () => {
      const t = setup();
      const company = await setupCompany(t);
      const ana = await addViewer(t, company._id, "ana@contoso.example");
      await expect(ana.client.mutation(api.profile.setMyAppearance, { primaryColor: "red", accentColor: null })).rejects.toThrow(/hex/);
      await expect(ana.client.mutation(api.profile.setMyAppearance, { primaryColor: "#12345g", accentColor: null })).rejects.toThrow(/hex/);
      await expect(t.mutation(api.profile.setMyAppearance, { primaryColor: "#112233", accentColor: null })).rejects.toThrow();
    });
  });
});
