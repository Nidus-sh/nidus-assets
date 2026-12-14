/// <reference types="vite/client" />
import { errorCodeFor, normalizeErrorCode, readConvexError, setErrorReporter, stripBackendWording, type ErrorReport } from "@itam/shared";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./auth.ts", "!./auth.config.ts", "!./convex.config.ts", "!./http.ts", "!./entra.ts"]);

const OPERATOR = "ops@nidus.example";
const TENANT_A = "11111111-1111-4111-8111-111111111111";
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const WRAPPED =
  "[CONVEX M(assets:create)] [Request ID: 6c3b0f2a1e9d4b7c] Server Error\nUncaught Error: Cannot read properties of undefined\n    at handler (../convex/assets.ts:12:3)\n\n  Called by client";

afterEach(() => {
  setErrorReporter(null);
  delete process.env.ITAM_PLATFORM_ADMIN_EMAIL;
});

describe("what people see", () => {
  test("backend wording becomes the action's failure text and a code", () => {
    const reports: ErrorReport[] = [];
    setErrorReporter((report) => reports.push(report));
    const shown = readConvexError(new Error(WRAPPED), "Could not save the asset");
    expect(shown).toBe("Could not save the asset. Error code NX-6C3B0F2A");
    expect(shown).not.toMatch(/convex|request id|server error/i);
    expect(reports).toEqual([
      {
        code: "NX-6C3B0F2A",
        requestId: "6c3b0f2a1e9d4b7c",
        functionKind: "M",
        functionName: "assets:create",
        detail: "Cannot read properties of undefined",
        shown,
      },
    ]);
    // The same failure is reported once.
    readConvexError(new Error(WRAPPED), "Could not save the asset.");
    expect(reports).toHaveLength(1);
  });

  test("our own messages pass through unchanged", () => {
    const reports: ErrorReport[] = [];
    setErrorReporter((report) => reports.push(report));
    const expected = new ConvexError({ code: "BAD_REQUEST", message: "Choose a month." });
    expect(readConvexError(expected, "Could not start the export.")).toBe("Choose a month.");
    expect(readConvexError(new Error("Download failed (404)."), "x")).toBe("Download failed (404).");
    expect(reports).toHaveLength(0);
    // Anything without a message still gets a code.
    expect(readConvexError(null, "Something went wrong")).toMatch(/^Something went wrong\. Error code NX-[0-9A-F]{8}$/);
  });

  test("codes and cleanup", () => {
    expect(errorCodeFor("6c3b0f2a1e9d4b7c")).toBe("NX-6C3B0F2A");
    expect(errorCodeFor(undefined)).toMatch(/^NX-[0-9A-F]{8}$/);
    expect(normalizeErrorCode(" nx-6c3b0f2a ")).toBe("NX-6C3B0F2A");
    expect(normalizeErrorCode("6C3B0F2A")).toBe("NX-6C3B0F2A");
    expect(normalizeErrorCode("acme")).toBeNull();
    expect(stripBackendWording(WRAPPED)).toBe("Cannot read properties of undefined");
  });
});

async function readyOperator(t: ReturnType<typeof convexTest<typeof schema.tables>>) {
  process.env.ITAM_PLATFORM_ADMIN_EMAIL = OPERATOR;
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Jonathen", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-op-1" });
  await operator.mutation(api.platform.linkSession, {});
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  await operator.mutation(api.platform.confirmTotp, { code: await totpCode(started.secret, Date.now()) });
  return operator;
}

describe("recorded codes", () => {
  test("reports are stored once with the session's company, and operators search them", async () => {
    process.env.MICROSOFT_TENANT_ID = TENANT_A;
    process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
    const t = convexTest(schema, modules);
    await t.mutation(api.authz.ensureSystemRoles, {});
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-admin",
      entraObjectId: ADMIN_OID,
      entraTenantId: TENANT_A,
      displayName: "Ada Admin",
      groupIds: [ADMIN_GROUP],
      source: "graph",
    });
    const admin = t.withIdentity({ subject: "ba-admin" });

    const report = {
      code: "NX-6C3B0F2A",
      requestId: "6c3b0f2a1e9d4b7c",
      functionName: "assets:create",
      functionKind: "M",
      detail: WRAPPED,
      shown: "Could not save the asset. Error code NX-6C3B0F2A",
      path: "/assets/new",
      host: "acme.nidus.sh",
    };
    await admin.mutation(api.clientErrors.report, report);
    await admin.mutation(api.clientErrors.report, report);
    // Signed out works too (a failure on the sign-in page); a malformed code is ignored.
    await t.mutation(api.clientErrors.report, { ...report, code: "NX-0000BEEF", requestId: undefined, functionName: "auth:signIn" });
    await t.mutation(api.clientErrors.report, { ...report, code: "not-a-code" });

    const rows = await t.run(async (ctx) => await ctx.db.query("clientErrors").collect());
    expect(rows).toHaveLength(2);
    const first = rows.find((row) => row.code === "NX-6C3B0F2A")!;
    expect(first.count).toBe(2);
    expect(first.userId).toBeDefined();
    expect(first.tenantId).toBeDefined();
    expect(first.detail).toBe("Cannot read properties of undefined");
    expect(rows.find((row) => row.code === "NX-0000BEEF")!.tenantId).toBeUndefined();

    // Company people cannot read the list.
    await expect(admin.query(api.clientErrors.list, {})).rejects.toThrow();

    const operator = await readyOperator(t);
    expect((await operator.query(api.clientErrors.list, {})).total).toBe(2);
    const exact = await operator.query(api.clientErrors.list, { search: "nx-6c3b0f2a" });
    expect(exact).toMatchObject({ exact: true, total: 1 });
    expect(exact.errors[0]).toMatchObject({ code: "NX-6C3B0F2A", count: 2, user: { name: "Ada Admin" } });
    expect((await operator.query(api.clientErrors.list, { search: "auth:signin" })).errors.map((row) => row.code)).toEqual([
      "NX-0000BEEF",
    ]);
    expect((await operator.query(api.clientErrors.list, { search: "6c3b0f2a1e9d" })).total).toBe(1);
    expect(await operator.query(api.clientErrors.get, { code: "6C3B0F2A" })).toMatchObject({ functionName: "assets:create" });
    expect(await operator.query(api.clientErrors.get, { code: "NX-FFFFFFFF" })).toBeNull();
  });

  test("a signed-out flood does not block reports from signed-in users", async () => {
    process.env.MICROSOFT_TENANT_ID = TENANT_A;
    process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
    const t = convexTest(schema, modules);
    await t.mutation(api.authz.ensureSystemRoles, {});
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-admin",
      entraObjectId: ADMIN_OID,
      entraTenantId: TENANT_A,
      displayName: "Ada Admin",
      groupIds: [ADMIN_GROUP],
      source: "graph",
    });
    const admin = t.withIdentity({ subject: "ba-admin" });
    const operator = await readyOperator(t);
    const hex = (n: number) => n.toString(16).toUpperCase().padStart(8, "0");
    for (let index = 0; index < 40; index += 1) {
      await t.mutation(api.clientErrors.report, { code: `NX-${hex(index + 1)}` });
    }
    const anon = await t.run(async (ctx) => (await ctx.db.query("clientErrors").collect()).length);
    expect(anon).toBe(20);
    await admin.mutation(api.clientErrors.report, { code: "NX-ABCDEF01" });
    expect(await operator.query(api.clientErrors.get, { code: "NX-ABCDEF01" })).not.toBeNull();
  });
});

describe("security events", () => {
  test("operators see lockouts and 2FA changes; others cannot", async () => {
    const t = convexTest(schema, modules);
    const operator = await readyOperator(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("auditEvents", { action: "auth.company_sign_in_locked", entityTable: "users", entityId: "x", createdAt: 2 });
      await ctx.db.insert("auditEvents", { action: "auth.company_totp_disabled", entityTable: "users", entityId: "y", createdAt: 3 });
      await ctx.db.insert("auditEvents", { action: "asset.created", entityTable: "assets", entityId: "z", createdAt: 4 });
    });
    const { events } = await operator.query(api.clientErrors.securityEvents, {});
    // The operator's own enrollment is a security event too; the asset change is not.
    expect(events.map((event) => event.action)).toEqual(["platform.totp_enrolled", "auth.company_totp_disabled", "auth.company_sign_in_locked"]);
    expect(events[2]!.label).toMatch(/slowed/);
    await expect(t.query(api.clientErrors.securityEvents, {})).rejects.toThrow();
  });
});
