/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { verifyPassword } from "./lib/password";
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

const TENANT = "22222222-2222-4222-8222-222222222222";
const TENANT2 = "44444444-4444-4444-8444-444444444444";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const SECRET = "northwind-client-secret";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const OWNER_PW = "owner-password-123";
const USER_PW = "user-password-123";

function setup() {
  process.env.ITAM_SIGNUP_ENABLED = "true";
  delete process.env.MICROSOFT_TENANT_ID;
  delete process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID;
  return convexTest(schema, modules);
}

async function provisionPasswordCompany(t: ReturnType<typeof convexTest<typeof schema.tables>>, slug = "acme") {
  const result = await t.mutation(internal.tenants.provision, {
    name: "Acme",
    slug,
    ssoAddonEnabled: false,
    ownerPassword: OWNER_PW,
    primaryContactName: "Ada Owner",
    primaryContactEmail: "ada@example.com",
  });
  const company = await t.run(async (ctx) =>
    ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", slug)).unique(),
  );
  const owner = company?.ownerUserId ? await t.run(async (ctx) => ctx.db.get(company.ownerUserId!)) : null;
  return { result, company: company!, owner: owner! };
}

describe("SSO add-on signup", () => {
  test("signup without SSO provisions password-only company with bootstrap owner", async () => {
    const t = setup();
    const { result, company, owner } = await provisionPasswordCompany(t);
    expect(result.ssoAddonEnabled).toBe(false);
    expect(company.ssoAddonEnabled).toBe(false);
    expect(company.entraDirectoryId).toBeUndefined();
    expect(owner.email).toBe("ada@example.com");
    const entraRows = await t.run(async (ctx) =>
      ctx.db.query("integrationConfigs").withIndex("by_company_and_provider", (q) => q.eq("tenantId", company._id).eq("provider", "entra")).take(5),
    );
    expect(entraRows).toHaveLength(0);
    expect(await t.query(api.companyUsers.signInOptions, { slug: "acme" })).toEqual({
      found: true, ssoAddonEnabled: false, ssoConfigured: false, microsoftEnabled: false, passwordEnabled: true,
    });
    const asOwner = t.withIdentity({ subject: owner.betterAuthUserId, email: owner.email ?? undefined });
    const access = await asOwner.query(api.authz.getMyAccess, {});
    expect(access.status).toBe("allowed");
    expect(access.permissions).toContain("admin.access");
    expect(access.company?.ssoAddonEnabled).toBe(false);
    // Owner recovery / TOTP path remains available to enroll (not weakened).
    const recovery = await asOwner.query(api.ownerRecovery.getStatus, {});
    expect(recovery.isOwner).toBe(true);
  });

  test("signup with SSO records add-on and keeps Entra flow, no password user", async () => {
    const t = setup();
    const result = await t.mutation(internal.tenants.provision, {
      name: "Northwind",
      slug: "northwind",
      ssoAddonEnabled: true,
      entraDirectoryId: TENANT,
      clientId: CLIENT,
      clientSecret: SECRET,
      primaryContactName: "Ada Admin",
      primaryContactEmail: "ada@northwind.example",
    });
    expect(result.ssoAddonEnabled).toBe(true);
    const company = await t.run(async (ctx) => ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "northwind")).unique());
    expect(company?.ssoAddonEnabled).toBe(true);
    expect(company?.entraDirectoryId).toBe(TENANT);
    expect(company?.ownerUserId).toBeUndefined();
    expect(await t.query(api.companyUsers.signInOptions, { slug: "northwind" })).toEqual({
      found: true, ssoAddonEnabled: true, ssoConfigured: true, microsoftEnabled: true, passwordEnabled: false,
    });
    const creds = await t.run(async (ctx) => ctx.db.query("companyCredentials").take(5));
    expect(creds).toHaveLength(0);
    // Existing Entra bootstrap still works: first directory signer becomes admin.
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-admin", entraObjectId: ADMIN_OID, entraTenantId: TENANT,
      displayName: "Ada Admin", email: "ada@northwind.example", groupIds: [], source: "graph",
    });
    const admin = t.withIdentity({ subject: "ba-admin" });
    const adminAccess = await admin.query(api.authz.getMyAccess, {});
    expect(adminAccess.permissions).toContain("admin.access");
    expect(adminAccess.company?.ssoAddonEnabled).toBe(true);
  });

  test("legacy company with Entra directory but no flag is treated as SSO-enabled", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("tenants", {
        slug: "legacy", name: "Legacy", brandName: "Legacy", status: "active",
        entraDirectoryId: TENANT, primaryColor: "#143531", accentColor: "#1f8a7b", createdAt: now, updatedAt: now,
      });
    });
    expect(await t.query(api.companyUsers.signInOptions, { slug: "legacy" })).toEqual({
      found: true, ssoAddonEnabled: true, ssoConfigured: true, microsoftEnabled: true, passwordEnabled: false,
    });
  });

  test("signup with SSO checked requires Entra details; without SSO an owner password is required", async () => {
    const t = setup();
    await expect(t.mutation(internal.tenants.provision, {
      name: "Bad", slug: "bad", ssoAddonEnabled: true,
    })).rejects.toThrow(/Entra tenant id/);
    // No directory sync exists to create a first admin, so a non-SSO signup
    // without an owner password would leave nobody able to sign in.
    await expect(t.mutation(internal.tenants.provision, { name: "Plain", slug: "plain", ssoAddonEnabled: false })).rejects.toThrow(/owner password is required/i);
    const plain = await t.mutation(internal.tenants.provision, {
      name: "Plain", slug: "plain", ssoAddonEnabled: false, ownerPassword: OWNER_PW,
      primaryContactName: "Pat Plain", primaryContactEmail: "pat@example.com",
    });
    expect(plain.ssoAddonEnabled).toBe(false);
    expect((await t.query(api.companyUsers.signInOptions, { slug: "plain" })).passwordEnabled).toBe(true);
  });

  test("explicit add-on off wins over a stored Entra directory", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("tenants", {
        slug: "opted-out", name: "Opted Out", brandName: "Opted Out", status: "active",
        entraDirectoryId: TENANT, ssoAddonEnabled: false,
        primaryColor: "#143531", accentColor: "#1f8a7b", createdAt: now, updatedAt: now,
      });
    });
    expect(await t.query(api.companyUsers.signInOptions, { slug: "opted-out" })).toEqual({
      found: true, ssoAddonEnabled: false, ssoConfigured: true, microsoftEnabled: false, passwordEnabled: true,
    });
  });
});

describe("company password users and direct roles", () => {
  test("admin creates user, assigns roles directly, and role changes take effect", async () => {
    const t = setup();
    const { owner } = await provisionPasswordCompany(t);
    const admin = t.withIdentity({ subject: owner.betterAuthUserId });
    const created = await admin.mutation(api.companyUsers.createUser, {
      displayName: "Tim Tech", email: "tim@example.com", password: USER_PW, roleKey: "tech",
    });
    const userRow = await t.run(async (ctx) => ctx.db.get(created.userId));
    const asTim = t.withIdentity({ subject: userRow!.betterAuthUserId });
    let access = await asTim.query(api.authz.getMyAccess, {});
    expect(access.roles.map((r) => r.key)).toContain("tech");
    expect(access.permissions).toContain("assets.read");
    expect(access.permissions).not.toContain("admin.access");

    await admin.mutation(api.companyUsers.setUserRole, { userId: created.userId, roleKey: "viewer" });
    access = await asTim.query(api.authz.getMyAccess, {});
    expect(access.roles.map((r) => r.key)).toEqual(["viewer"]);
    expect(access.permissions).not.toContain("assets.write");

    await admin.mutation(api.companyUsers.setUserRole, { userId: created.userId, roleKey: "inventory" });
    access = await asTim.query(api.authz.getMyAccess, {});
    expect(access.roles.map((r) => r.key)).toEqual(["inventory"]);

    // Non-admin cannot create users or assign roles.
    await expect(asTim.mutation(api.companyUsers.createUser, {
      displayName: "Eve", email: "eve@example.com", password: USER_PW, roleKey: "viewer",
    })).rejects.toThrow(/Missing permission/);
    await expect(asTim.mutation(api.companyUsers.setUserRole, { userId: created.userId, roleKey: "admin" })).rejects.toThrow(/Missing permission/);

    // Owner must keep Admin.
    await expect(admin.mutation(api.companyUsers.setUserRole, { userId: owner._id, roleKey: "viewer" })).rejects.toThrow(/owner must keep/i);
  });

  test("same email in two companies cannot cross tenants", async () => {
    const t = setup();
    const a = await provisionPasswordCompany(t, "acme");
    const b = await t.mutation(internal.tenants.provision, {
      name: "Beta", slug: "beta", ssoAddonEnabled: false, ownerPassword: "beta-owner-password",
      primaryContactName: "Bob Owner", primaryContactEmail: "ada@example.com",
    });
    expect(b.ssoAddonEnabled).toBe(false);
    const betaCompany = await t.run(async (ctx) => ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "beta")).unique());
    const betaOwner = await t.run(async (ctx) => ctx.db.get(betaCompany!.ownerUserId!));
    expect(betaOwner!._id).not.toBe(a.owner._id);
    expect(betaOwner!.email).toBe(a.owner.email);

    // Material is scoped by slug: each verifies only its own password.
    const matA = await t.query(internal.companyUsers.signInMaterial, { slug: "acme", email: "ada@example.com" });
    const matB = await t.query(internal.companyUsers.signInMaterial, { slug: "beta", email: "ada@example.com" });
    expect(matA.userId).toBe(a.owner._id);
    expect(matB.userId).toBe(betaOwner!._id);
    expect(await verifyPassword(matA.passwordHash!, OWNER_PW)).toBe(true);
    expect(await verifyPassword(matA.passwordHash!, "beta-owner-password")).toBe(false);
    expect(await verifyPassword(matB.passwordHash!, "beta-owner-password")).toBe(true);

    const okA = await t.mutation(internal.companyUsers.commitSignIn, { slug: "acme", email: "ada@example.com", matched: true });
    expect(okA.status).toBe("ok");
    expect(okA.userId).toBe(a.owner._id);
    const bad = await t.mutation(internal.companyUsers.commitSignIn, { slug: "acme", email: "ada@example.com", matched: false });
    expect(bad.status).toBe("mismatch");
    expect(bad.userId).toBeNull();

    // Admin of A cannot touch B's user.
    const adminA = t.withIdentity({ subject: a.owner.betterAuthUserId });
    await expect(adminA.mutation(api.companyUsers.setUserRole, { userId: betaOwner!._id, roleKey: "viewer" })).rejects.toThrow(/not found/i);
    await expect(adminA.mutation(api.companyUsers.resetUserPassword, { userId: betaOwner!._id, password: USER_PW })).rejects.toThrow(/not found/i);
    const listA = await adminA.query(api.companyUsers.listUsers, {});
    expect(listA.users.map((u) => u.id)).not.toContain(betaOwner!._id);
  });

  test("SSO company rejects direct user creation and role assignment", async () => {
    const t = setup();
    await t.mutation(internal.tenants.provision, {
      name: "Northwind", slug: "northwind", ssoAddonEnabled: true,
      entraDirectoryId: TENANT, clientId: CLIENT, clientSecret: SECRET,
    });
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-admin", entraObjectId: ADMIN_OID, entraTenantId: TENANT,
      displayName: "Ada Admin", email: "ada@northwind.example", groupIds: [], source: "graph",
    });
    const admin = t.withIdentity({ subject: "ba-admin" });
    await expect(admin.mutation(api.companyUsers.createUser, {
      displayName: "Tim", email: "tim@example.com", password: USER_PW, roleKey: "tech",
    })).rejects.toThrow(/Entra SSO/);
    const users = await t.run(async (ctx) => ctx.db.query("users").take(5));
    await expect(admin.mutation(api.companyUsers.setUserRole, { userId: users[0]!._id, roleKey: "viewer" })).rejects.toThrow(/Entra SSO/);
    // Entra settings save stamps the add-on on.
    const company = await t.run(async (ctx) => ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "northwind")).unique());
    expect(company?.ssoAddonEnabled).toBe(true);
  });

  test("password sign-in locks after repeated failures", async () => {
    const t = setup();
    const { owner } = await provisionPasswordCompany(t);
    const admin = t.withIdentity({ subject: owner.betterAuthUserId });
    await admin.mutation(api.companyUsers.createUser, { displayName: "Tim", email: "tim@example.com", password: USER_PW, roleKey: "tech" });
    for (let i = 0; i < 5; i += 1) {
      const failed = await t.mutation(internal.companyUsers.commitSignIn, { slug: "acme", email: "tim@example.com", matched: false });
      expect(failed.status).toBe("mismatch");
    }
    const locked = await t.mutation(internal.companyUsers.commitSignIn, { slug: "acme", email: "tim@example.com", matched: true });
    expect(locked.status).toBe("locked");
    expect(locked.userId).toBeNull();
    expect((await t.query(internal.companyUsers.signInGate, { slug: "acme", email: "tim@example.com" })).allowed).toBe(false);
  });

  test("duplicate email within same company is rejected", async () => {
    const t = setup();
    const { owner } = await provisionPasswordCompany(t);
    const admin = t.withIdentity({ subject: owner.betterAuthUserId });
    await admin.mutation(api.companyUsers.createUser, { displayName: "Tim", email: "tim@example.com", password: USER_PW, roleKey: "tech" });
    await expect(admin.mutation(api.companyUsers.createUser, { displayName: "Tim2", email: "TIM@example.com", password: USER_PW, roleKey: "viewer" })).rejects.toThrow(/already used/);
    const gate = await t.query(internal.companyUsers.signInGate, { slug: "acme", email: "tim@example.com" });
    expect(gate.allowed).toBe(true);
    const pwAccess = await t.query(internal.companyUsers.passwordAccess, { betterAuthUserId: owner.betterAuthUserId });
    expect(pwAccess.isPasswordUser).toBe(true);
    expect(pwAccess.roleCount).toBeGreaterThan(0);
  });

  test("second Entra directory signup still works for tenant2 legacy path", async () => {
    const t = setup();
    const r = await t.mutation(internal.tenants.provision, {
      name: "Two", slug: "two", entraDirectoryId: TENANT2, clientId: CLIENT, clientSecret: SECRET,
    });
    expect(r.ssoAddonEnabled).toBe(true);
  });
});
