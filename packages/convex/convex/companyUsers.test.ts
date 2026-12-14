/// <reference types="vite/client" />
import betterAuthTest from "@convex-dev/better-auth/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { verifyPassword } from "./lib/password";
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

async function bootPasswordCompany() {
  process.env.ITAM_PLATFORM_ADMIN_EMAIL = OPERATOR;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  process.env.SITE_URL = "http://127.0.0.1:43123";
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  delete process.env.RESEND_API_KEY;

  const t = convexTest(schema, modules);
  betterAuthTest.register(t);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(api.platform.bootstrap, {
    email: OPERATOR,
    displayName: "Ops",
    bootstrapCode: "test-bootstrap-code-0123456789",
  });
  const op = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Ops", sessionId: "op-sess" });
  await op.mutation(api.platform.linkSession, {});
  const totp = await op.mutation(api.platform.beginTotpEnrollment, {});
  await op.mutation(api.platform.confirmTotp, { code: await totpCode(totp.secret, Date.now()) });

  await op.action(api.platformConsole.provisionTenant, {
    name: "Acme",
    slug: "acme",
    ownerName: "Ada Owner",
    ownerEmail: "ada@acme.example",
  });

  const owner = await t.run(async (ctx) => {
    const company = (await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "acme")).unique())!;
    const user = (await ctx.db.get(company.ownerUserId!))!;
    await ctx.db.patch(user._id, { betterAuthUserId: "ba-owner" });
    const cred = await ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", user._id)).unique();
    if (cred) await ctx.db.patch(cred._id, { mustChangePassword: false });
    return { companyId: company._id, userId: user._id };
  });

  return { t, admin: t.withIdentity({ subject: "ba-owner", email: "ada@acme.example" }), owner };
}

describe("company users management (companyUsers.ts)", () => {
  test("creates password users, blocks duplicates and invites without email, changes roles, renames, and resets passwords", async () => {
    const { t, admin, owner } = await bootPasswordCompany();

    // Sign-in options report password mode for a non-SSO company.
    const opts = await t.query(api.companyUsers.signInOptions, { slug: "acme" });
    expect(opts).toMatchObject({ found: true, passwordEnabled: true, ssoConfigured: false });

    // Invite without email configured fails closed with MISCONFIGURED.
    await expect(
      admin.mutation(api.companyUsers.createUser, {
        displayName: "Invite User",
        email: "invite@acme.example",
        roleKey: "tech",
      }),
    ).rejects.toThrow(/Email is not set up/i);

    const created = await admin.mutation(api.companyUsers.createUser, {
      displayName: "Sam Tech",
      email: "sam@acme.example",
      password: "StrongPassword!2026",
      roleKey: "tech",
    });
    expect(created.invited).toBe(false);

    // Duplicate email rejected.
    await expect(
      admin.mutation(api.companyUsers.createUser, {
        displayName: "Sam Clone",
        email: "SAM@acme.example",
        password: "AnotherPassword!2026",
        roleKey: "viewer",
      }),
    ).rejects.toThrow(/already used/i);

    // List and inspect user.
    const listed = await admin.query(api.companyUsers.listUsers, {});
    expect(listed.users.map((u) => u.email).sort()).toEqual(["ada@acme.example", "sam@acme.example"]);
    const detail = await admin.query(api.companyUsers.getUser, { userId: created.userId });
    expect(detail.user.displayName).toBe("Sam Tech");

    // Owner cannot be demoted from admin; other users can change role.
    await expect(
      admin.mutation(api.companyUsers.setUserRole, { userId: owner.userId, roleKey: "viewer" }),
    ).rejects.toThrow(/owner must keep the Admin role/i);
    await admin.mutation(api.companyUsers.setUserRole, { userId: created.userId, roleKey: "manager" });

    // Rename user.
    await admin.mutation(api.companyUsers.setUserDisplayName, {
      userId: created.userId,
      displayName: "Samantha Tech",
    });
    const renamed = await admin.query(api.companyUsers.getUser, { userId: created.userId });
    expect(renamed.user.displayName).toBe("Samantha Tech");

    // Reset password updates stored hash and clears any TOTP enrollment.
    const reset = await admin.mutation(api.companyUsers.resetUserPassword, {
      userId: created.userId,
      password: "UpdatedPassword!2027",
    });
    expect(reset.userId).toBe(created.userId);
    const cred = await t.run(async (ctx) =>
      ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", created.userId)).unique(),
    );
    expect(await verifyPassword(cred!.passwordHash, "UpdatedPassword!2027")).toBe(true);
    expect(cred?.totpEnrolledAt).toBeUndefined();
  });
});
