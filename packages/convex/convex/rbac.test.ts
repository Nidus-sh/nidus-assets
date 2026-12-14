/// <reference types="vite/client" />
import { normalizeSerial } from "@itam/shared";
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

const TENANT = "11111111-1111-1111-1111-111111111111";
const ADMIN_GROUP = "22222222-2222-2222-2222-222222222222";
const VIEWER_GROUP = "33333333-3333-3333-3333-333333333333";
const ADMIN_OID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const VIEWER_OID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const STRANGER_OID = "cccccccc-cccc-cccc-cccc-cccccccccccc";

describe("authorization", () => {
  test("normalizes optional serials without using them as asset identity", () => {
    expect(normalizeSerial(" ab-12 c ")).toBe("AB12C");
  });

  test("denies asset reads until a mapped Entra group grants a role", async () => {
    process.env.MICROSOFT_TENANT_ID = TENANT;
    process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;

    const t = convexTest(schema, modules);
    await t.mutation(api.authz.ensureSystemRoles, {});

    await expect(t.query(api.assets.list, {})).rejects.toThrow(/Sign in required/);

    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-stranger",
      entraObjectId: STRANGER_OID,
      entraTenantId: TENANT,
      displayName: "No Role",
      groupIds: ["99999999-9999-9999-9999-999999999999"],
      source: "graph",
    });
    const stranger = t.withIdentity({ subject: "ba-stranger", name: "No Role" });
    await expect(stranger.query(api.assets.list, {})).rejects.toThrow(/Missing permission/);

    const strangerAccess = await stranger.query(api.authz.getMyAccess, {});
    expect(strangerAccess.status).toBe("denied");
    expect(strangerAccess.permissions).toEqual([]);

    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-admin",
      entraObjectId: ADMIN_OID,
      entraTenantId: TENANT,
      displayName: "Ada Admin",
      email: "ada@contoso.example",
      groupIds: [ADMIN_GROUP],
      source: "graph",
    });
    const admin = t.withIdentity({ subject: "ba-admin", name: "Ada Admin" });
    const listed = await admin.query(api.assets.list, {});
    expect(listed.assets).toEqual([]);

    await expect(
      admin.mutation(api.authz.upsertGroupMapping, {
        entraGroupObjectId: "Finance Admins",
        roleKey: "viewer",
      }),
    ).rejects.toThrow(/object ID/);

    await admin.mutation(api.authz.upsertGroupMapping, {
      entraGroupObjectId: VIEWER_GROUP,
      roleKey: "viewer",
      displayLabel: "IT viewers",
    });

    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-viewer",
      entraObjectId: VIEWER_OID,
      entraTenantId: TENANT,
      displayName: "Vera Viewer",
      groupIds: [VIEWER_GROUP],
      source: "token",
    });
    const viewer = t.withIdentity({ subject: "ba-viewer", name: "Vera Viewer" });
    expect((await viewer.query(api.assets.list, {})).assets).toEqual([]);
    await expect(
      viewer.mutation(api.authz.upsertGroupMapping, {
        entraGroupObjectId: VIEWER_GROUP,
        roleKey: "admin",
      }),
    ).rejects.toThrow(/Missing permission/);

    const health = await t.query(api.system.health, {});
    expect(health).toEqual({ ok: true, service: "itam" });

    const audits = await t.run(async (ctx) => {
      return await ctx.db.query("auditEvents").take(20);
    });
    expect(audits.some((event) => event.action === "admin.group_mapping_upserted")).toBe(true);
    expect(audits.some((event) => event.action === "rbac.bootstrap_admin_group")).toBe(true);
  });
});
