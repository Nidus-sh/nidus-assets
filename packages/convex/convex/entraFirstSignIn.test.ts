/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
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

const SSO_DIR = "22222222-2222-4222-8222-222222222222";
const PLAIN_DIR = "33333333-3333-4333-8333-333333333333";
const ARCHIVED_DIR = "44444444-4444-4444-8444-444444444444";
const UNKNOWN_DIR = "55555555-5555-4555-8555-555555555555";
const ADMIN_GROUP = "66666666-6666-4666-8666-666666666666";
const NEW_OID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const REJECTED = /not linked to an active company with single sign-on/;

function setup() {
  delete process.env.MICROSOFT_TENANT_ID;
  delete process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID;
  return convexTest(schema, modules);
}

type T = ReturnType<typeof setup>;

async function insertCompany(
  t: T,
  slug: string,
  fields: { entraDirectoryId?: string; ssoAddonEnabled?: boolean; status?: "active" | "archived" },
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("tenants", {
      slug,
      name: slug,
      brandName: slug,
      status: fields.status ?? "active",
      ...(fields.entraDirectoryId ? { entraDirectoryId: fields.entraDirectoryId } : {}),
      ...(fields.ssoAddonEnabled !== undefined ? { ssoAddonEnabled: fields.ssoAddonEnabled } : {}),
      primaryColor: "#143531",
      accentColor: "#e0a458",
      createdAt: now,
      updatedAt: now,
    });
  });
}

/** Mirrors the peopleinc case: SSO on, a group mapped to Admin, zero users. */
async function ssoCompanyWithMapping(t: T) {
  await t.mutation(api.authz.ensureSystemRoles, {});
  const companyId = await insertCompany(t, "peopleinc", {
    entraDirectoryId: SSO_DIR,
    ssoAddonEnabled: true,
  });
  await t.run(async (ctx) => {
    const admin = await ctx.db
      .query("roles")
      .withIndex("by_key", (q) => q.eq("key", "admin"))
      .unique();
    const now = Date.now();
    await ctx.db.insert("entraGroupRoleMappings", {
      tenantId: companyId,
      entraTenantId: SSO_DIR,
      entraGroupObjectId: ADMIN_GROUP,
      roleId: admin!._id,
      createdAt: now,
      updatedAt: now,
    });
  });
  return companyId;
}

describe("first Microsoft sign-in", () => {
  test("a Better Auth user with no Nidus row is unlinked, not missing", async () => {
    const t = setup();
    await ssoCompanyWithMapping(t);
    expect(
      await t.query(internal.entraConfig.readEffectiveTenant, { betterAuthUserId: "ba-new" }),
    ).toEqual({ status: "unlinked", tenantId: null });
  });

  test("first Entra user of an SSO company gets a users row and the mapped role", async () => {
    const t = setup();
    const companyId = await ssoCompanyWithMapping(t);

    // Same sequence refreshMyAccess runs: unlinked -> resolve tid -> sync.
    const effective = await t.query(internal.entraConfig.readEffectiveTenant, {
      betterAuthUserId: "ba-new",
    });
    expect(effective.status).toBe("unlinked");
    const resolved = await t.query(internal.entraConfig.resolveSignInDirectory, {
      tid: SSO_DIR.toUpperCase(),
    });
    expect(resolved).toEqual({ status: "ready", tenantId: SSO_DIR });
    if (resolved.status !== "ready") throw new Error("unreachable");

    const synced = await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-new",
      entraObjectId: NEW_OID,
      entraTenantId: resolved.tenantId,
      displayName: "Jo New",
      email: "jo@peopleinc.example",
      groupIds: [ADMIN_GROUP],
      source: "token",
    });
    expect(synced.roleCount).toBe(1);

    const user = await t.run(async (ctx) =>
      ctx.db
        .query("users")
        .withIndex("by_better_auth_user_id", (q) => q.eq("betterAuthUserId", "ba-new"))
        .unique(),
    );
    expect(user?.tenantId).toBe(companyId);
    expect(user?.entraObjectId).toBe(NEW_OID);
    const access = await t.withIdentity({ subject: "ba-new" }).query(api.authz.getMyAccess, {});
    expect(access.permissions).toContain("admin.access");

    // A second sign-in now follows the linked path.
    expect(
      await t.query(internal.entraConfig.readEffectiveTenant, { betterAuthUserId: "ba-new" }),
    ).toEqual({ status: "ready", tenantId: SSO_DIR });
  });

  test("first Entra user not in a mapped group gets a row but no role", async () => {
    const t = setup();
    await ssoCompanyWithMapping(t);
    const synced = await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-new",
      entraObjectId: NEW_OID,
      entraTenantId: SSO_DIR,
      displayName: "Jo New",
      groupIds: [],
      source: "graph",
    });
    expect(synced.roleCount).toBe(0);
  });

  test("tid for a non-SSO, archived, or unknown company is rejected", async () => {
    const t = setup();
    await ssoCompanyWithMapping(t);
    await insertCompany(t, "plain", { entraDirectoryId: PLAIN_DIR, ssoAddonEnabled: false });
    await insertCompany(t, "gone", {
      entraDirectoryId: ARCHIVED_DIR,
      ssoAddonEnabled: true,
      status: "archived",
    });

    for (const tid of [PLAIN_DIR, ARCHIVED_DIR, UNKNOWN_DIR, "", "common", "not-a-guid"]) {
      const resolved = await t.query(internal.entraConfig.resolveSignInDirectory, { tid });
      expect(resolved.status).toBe("rejected");
      if (resolved.status === "rejected") expect(resolved.message).toMatch(REJECTED);
    }

    // Defense in depth: directory sync refuses a company without SSO.
    await expect(
      t.mutation(internal.authz.applyDirectorySync, {
        betterAuthUserId: "ba-plain",
        entraObjectId: NEW_OID,
        entraTenantId: PLAIN_DIR,
        displayName: "Pat Plain",
        groupIds: [],
        source: "graph",
      }),
    ).rejects.toThrow(/Microsoft sign-in is not enabled/);
    await expect(
      t.mutation(internal.authz.applyDirectorySync, {
        betterAuthUserId: "ba-gone",
        entraObjectId: NEW_OID,
        entraTenantId: ARCHIVED_DIR,
        displayName: "Gus Gone",
        groupIds: [],
        source: "graph",
      }),
    ).rejects.toThrow(/suspended/);
    const users = await t.run(async (ctx) => ctx.db.query("users").take(10));
    expect(users).toHaveLength(0);
  });

  test("recordDirectoryFailure with no users row logs and writes nothing", async () => {
    const t = setup();
    await ssoCompanyWithMapping(t);
    const auditsBefore = await t.run(async (ctx) => ctx.db.query("auditEvents").take(50));
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      await t.mutation(internal.authz.recordDirectoryFailure, {
        betterAuthUserId: "ba-nobody",
        message: "This Microsoft directory is not linked.",
        revoke: false,
      });
    } finally {
      console.warn = original;
    }
    expect(warnings.some((line) => line.includes("before a user row existed"))).toBe(true);
    const audits = await t.run(async (ctx) => ctx.db.query("auditEvents").take(50));
    expect(audits).toHaveLength(auditsBefore.length);
    const users = await t.run(async (ctx) => ctx.db.query("users").take(10));
    expect(users).toHaveLength(0);
  });
});
