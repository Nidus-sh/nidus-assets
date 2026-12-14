/// <reference types="vite/client" />
import betterAuthTest from "@convex-dev/better-auth/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { companyPasswordProblem, generateTemporaryPassword } from "./lib/tempPassword";
import { hashPassword, verifyPassword } from "./lib/password";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./auth.ts", "!./auth.config.ts", "!./convex.config.ts", "!./http.ts", "!./entra.ts"]);

const OPERATOR = "ops@nidus.example";
const OWNER_EMAIL = "ada@contoso.example";
const ENV_KEYS = ["ITAM_LOCAL_DEV_BYPASS", "ITAM_PLATFORM_ADMIN_EMAIL", "ITAM_SIGNUP_ENABLED", "SITE_URL", "ITAM_EMAIL_API_KEY", "ITAM_EMAIL_FROM"] as const;

async function withEnv(run: () => Promise<void>) {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) saved.set(key, process.env[key]);
  try {
    delete process.env.ITAM_LOCAL_DEV_BYPASS;
    delete process.env.ITAM_EMAIL_API_KEY;
    delete process.env.ITAM_EMAIL_FROM;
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

async function readyOperator(t: ReturnType<typeof convexTest<typeof schema.tables>>) {
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Jonathen", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-op-1" });
  await operator.mutation(api.platform.linkSession, {});
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  await operator.mutation(api.platform.confirmTotp, { code: await totpCode(started.secret, Date.now()) });
  return operator;
}

async function provisionContoso(t: ReturnType<typeof convexTest<typeof schema.tables>>) {
  await t.mutation(api.authz.ensureSystemRoles, {});
  const operator = await readyOperator(t);
  const created = await operator.action(api.platformConsole.provisionTenant, {
    name: "Contoso",
    slug: "contoso",
    ownerName: "Ada Owner",
    ownerEmail: OWNER_EMAIL,
  });
  return { operator, created };
}

async function ownerRows(t: ReturnType<typeof convexTest<typeof schema.tables>>) {
  return await t.run(async (ctx) => {
    const company = await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "contoso")).unique();
    const users = await ctx.db.query("users").withIndex("by_tenant", (q) => q.eq("tenantId", company!._id)).collect();
    const cred = await ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", users[0]!._id)).unique();
    const audits = await ctx.db.query("auditEvents").collect();
    return { company: company!, user: users[0]!, users, cred: cred!, audits };
  });
}

/** Bind the owner to a Better Auth id, as the company sign-in endpoint does. */
async function signedInOwner(t: ReturnType<typeof convexTest<typeof schema.tables>>) {
  const { user } = await ownerRows(t);
  await t.mutation(internal.companyUsers.bindBetterAuthUser, { userId: user._id, betterAuthUserId: "ba-owner" });
  return t.withIdentity({ subject: "ba-owner", email: OWNER_EMAIL });
}

describe("temporary password helpers", () => {
  test("generates unambiguous 20-character passwords that meet the policy", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const password = generateTemporaryPassword();
      expect(password).toMatch(/^[A-Za-z0-9]{5}(-[A-Za-z0-9]{5}){3}$/);
      expect(password).not.toMatch(/[0O1lI]/);
      expect(companyPasswordProblem(password, OWNER_EMAIL)).toBeNull();
      seen.add(password);
    }
    expect(seen.size).toBe(50);
  });

  test("password policy: 12 to 128 characters and not the email", () => {
    expect(companyPasswordProblem("short", OWNER_EMAIL)).toMatch(/12/);
    expect(companyPasswordProblem("x".repeat(129), OWNER_EMAIL)).toMatch(/128/);
    expect(companyPasswordProblem("ADA@contoso.example", OWNER_EMAIL)).toMatch(/email/i);
    expect(companyPasswordProblem("a long enough passphrase", OWNER_EMAIL)).toBeNull();
  });
});

describe("operator provisioning with a temporary owner password", () => {
  test("provisions without Entra and never stores or audits the plaintext", async () => {
    await withEnv(async () => {
      const t = convexTest(schema, modules);
      betterAuthTest.register(t);
      const { created } = await provisionContoso(t);
      expect(created).toMatchObject({ slug: "contoso", delivery: "shown", reason: "email_not_configured", ownerEmail: OWNER_EMAIL });
      const password = created.temporaryPassword!;
      expect(companyPasswordProblem(password, OWNER_EMAIL)).toBeNull();

      const rows = await ownerRows(t);
      expect(rows.company.ssoAddonEnabled).toBe(false);
      const entra = await t.run(async (ctx) => await ctx.db.query("directorySettings").collect());
      expect(entra).toHaveLength(0);
      expect(rows.users).toHaveLength(1);
      expect(rows.cred.email).toBe(OWNER_EMAIL);
      expect(rows.cred.mustChangePassword).toBe(true);
      expect(rows.cred.passwordHash).not.toContain(password);
      expect(await verifyPassword(rows.cred.passwordHash, password)).toBe(true);

      const everything = await t.run(async (ctx) => {
        const tables = ["tenants", "users", "companyCredentials", "auditEvents", "platformOperators"] as const;
        const out: unknown[] = [];
        for (const table of tables) out.push(await ctx.db.query(table).collect());
        return JSON.stringify(out);
      });
      expect(everything).not.toContain(password);
      const actions = rows.audits.map((row) => row.action);
      expect(actions).toContain("platform.owner_temp_password_issued");
      expect(actions).toContain("platform.owner_temp_password_delivery");
    });
  });

  test("rejects a bad owner email and non-operators", async () => {
    await withEnv(async () => {
      const t = convexTest(schema, modules);
      betterAuthTest.register(t);
      await t.mutation(api.authz.ensureSystemRoles, {});
      const operator = await readyOperator(t);
      await expect(
        operator.action(api.platformConsole.provisionTenant, { name: "Contoso", slug: "contoso", ownerName: "Ada", ownerEmail: "not-an-email" }),
      ).rejects.toThrow();
      const stranger = t.withIdentity({ subject: "nobody", email: "x@example.com" });
      await expect(
        stranger.action(api.platformConsole.provisionTenant, { name: "Contoso", slug: "contoso", ownerName: "Ada", ownerEmail: OWNER_EMAIL }),
      ).rejects.toThrow();
      const company = await t.run(async (ctx) => await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "contoso")).unique());
      expect(company).toBeNull();
    });
  });
});

describe("mustChangePassword lifecycle", () => {
  test("blocks the app until the password changes, then clears only on success", async () => {
    await withEnv(async () => {
      const t = convexTest(schema, modules);
      betterAuthTest.register(t);
      const { created } = await provisionContoso(t);
      const temp = created.temporaryPassword!;
      const owner = await signedInOwner(t);

      const before = await owner.query(api.authz.getMyAccess, {});
      expect(before.status).toBe("password_change_required");
      expect(before.mustChangePassword).toBe(true);
      expect(before.permissions).toEqual([]);
      await expect(owner.query(api.companyUsers.listUsers, {})).rejects.toThrow(/new password/i);

      // Sign-in reports the flag so clients can route to the change screen.
      const signIn = await t.mutation(internal.companyUsers.commitSignIn, { slug: "contoso", email: OWNER_EMAIL, matched: true });
      expect(signIn.mustChangePassword).toBe(true);

      const material = await t.query(internal.companyUsers.passwordChangeMaterial, { betterAuthUserId: "ba-owner" });
      expect(material.ready).toBe(true);
      expect(material.email).toBe(OWNER_EMAIL);

      // A wrong current password leaves the flag set.
      const wrong = await t.mutation(internal.companyUsers.commitPasswordChange, {
        betterAuthUserId: "ba-owner",
        matched: false,
        expectedPasswordHash: material.passwordHash!,
      });
      expect(wrong.status).toBe("mismatch");
      expect((await ownerRows(t)).cred.mustChangePassword).toBe(true);

      // A stale hash (reset in between) is refused.
      const stale = await t.mutation(internal.companyUsers.commitPasswordChange, {
        betterAuthUserId: "ba-owner",
        matched: true,
        expectedPasswordHash: await hashPassword("some other password"),
        newPasswordHash: await hashPassword("a brand new passphrase"),
      });
      expect(stale.status).toBe("stale");
      expect((await ownerRows(t)).cred.mustChangePassword).toBe(true);

      expect(await verifyPassword(material.passwordHash!, temp)).toBe(true);
      const ok = await t.mutation(internal.companyUsers.commitPasswordChange, {
        betterAuthUserId: "ba-owner",
        matched: true,
        expectedPasswordHash: material.passwordHash!,
        newPasswordHash: await hashPassword("a brand new passphrase"),
      });
      expect(ok.status).toBe("ok");
      const after = await ownerRows(t);
      expect(after.cred.mustChangePassword).toBeUndefined();
      expect(await verifyPassword(after.cred.passwordHash, "a brand new passphrase")).toBe(true);
      expect(await verifyPassword(after.cred.passwordHash, temp)).toBe(false);
      expect(after.audits.map((row) => row.action)).toContain("auth.company_password_changed");

      const access = await owner.query(api.authz.getMyAccess, {});
      expect(access.status).toBe("allowed");
      expect(access.mustChangePassword).toBe(false);
      // Non-SSO company: the web hides Group mappings / Entra for this flag.
      expect(access.company?.ssoAddonEnabled).toBe(false);
      await expect(owner.query(api.companyUsers.listUsers, {})).resolves.toBeTruthy();
    });
  });
});

describe("reset owner temp password", () => {
  test("is operator-only, issues a new temp password, and sets mustChangePassword again", async () => {
    await withEnv(async () => {
      const t = convexTest(schema, modules);
      betterAuthTest.register(t);
      const { operator, created } = await provisionContoso(t);
      const owner = await signedInOwner(t);
      const first = (await ownerRows(t)).cred.passwordHash;
      await t.mutation(internal.companyUsers.commitPasswordChange, {
        betterAuthUserId: "ba-owner",
        matched: true,
        expectedPasswordHash: first,
        newPasswordHash: await hashPassword("owner chose this one"),
      });
      expect((await owner.query(api.authz.getMyAccess, {})).status).toBe("allowed");

      // The company owner (an admin) cannot use the operator reset.
      await expect(owner.action(api.platformConsole.resetOwnerTempPassword, { slug: "contoso" })).rejects.toThrow();
      await expect(t.action(api.platformConsole.resetOwnerTempPassword, { slug: "contoso" })).rejects.toThrow();

      const reset = await operator.action(api.platformConsole.resetOwnerTempPassword, { slug: "contoso" });
      expect(reset.delivery).toBe("shown");
      expect(reset.temporaryPassword).not.toBe(created.temporaryPassword);
      const rows = await ownerRows(t);
      expect(rows.cred.mustChangePassword).toBe(true);
      expect(await verifyPassword(rows.cred.passwordHash, reset.temporaryPassword!)).toBe(true);
      expect(JSON.stringify(rows.audits)).not.toContain(reset.temporaryPassword!);
      expect((await owner.query(api.authz.getMyAccess, {})).status).toBe("password_change_required");
    });
  });

  test("operator SSO setup is separate and turns the add-on on", async () => {
    await withEnv(async () => {
      const t = convexTest(schema, modules);
      betterAuthTest.register(t);
      const { operator } = await provisionContoso(t);
      const owner = await signedInOwner(t);
      await expect(
        owner.mutation(api.platformConsole.configureSso, {
          slug: "contoso",
          entraDirectoryId: "44444444-4444-4444-8444-444444444444",
          clientId: "33333333-3333-4333-8333-333333333333",
          clientSecret: "contoso-secret-value",
        }),
      ).rejects.toThrow();
      const result = await operator.mutation(api.platformConsole.configureSso, {
        slug: "contoso",
        entraDirectoryId: "44444444-4444-4444-8444-444444444444",
        clientId: "33333333-3333-4333-8333-333333333333",
        clientSecret: "contoso-secret-value",
      });
      expect(result.ssoAddonEnabled).toBe(true);
      expect(JSON.stringify(result)).not.toContain("contoso-secret-value");
      const rows = await ownerRows(t);
      expect(rows.company.ssoAddonEnabled).toBe(true);
      expect(rows.audits.map((row) => row.action)).toContain("platform.sso_configured");
      const options = await t.query(api.companyUsers.signInOptions, { slug: "contoso" });
      expect(options.microsoftEnabled).toBe(true);
    });
  });
});
