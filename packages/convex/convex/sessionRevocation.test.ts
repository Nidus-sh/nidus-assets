/// <reference types="vite/client" />
import betterAuthTest from "@convex-dev/better-auth/test";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { CURRENT_SESSION_GRACE_MS } from "./lib/authCleanup";
import { hashPassword } from "./lib/password";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./auth.ts", "!./auth.config.ts", "!./convex.config.ts", "!./http.ts", "!./entra.ts"]);

const OPERATOR = "ops@nidus.example";
const OWNER_EMAIL = "ada@contoso.example";
const ENV_KEYS = ["ITAM_LOCAL_DEV_BYPASS", "ITAM_PLATFORM_ADMIN_EMAIL", "ITAM_SIGNUP_ENABLED", "SITE_URL", "ITAM_EMAIL_API_KEY", "ITAM_EMAIL_FROM"] as const;

type T = ReturnType<typeof convexTest<typeof schema.tables>>;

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

afterEach(() => {
  vi.useRealTimers();
});

/** Contoso with an owner who already chose a password, bound to a real Better Auth user. */
async function setup() {
  const t = convexTest(schema, modules);
  betterAuthTest.register(t);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Jonathen", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-op-1" });
  await operator.mutation(api.platform.linkSession, {});
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  await operator.mutation(api.platform.confirmTotp, { code: await totpCode(started.secret, Date.now()) });
  await operator.action(api.platformConsole.provisionTenant, {
    name: "Contoso",
    slug: "contoso",
    ownerName: "Ada Owner",
    ownerEmail: OWNER_EMAIL,
  });
  const ids = await t.run(async (ctx) => {
    const company = (await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "contoso")).unique())!;
    const user = (await ctx.db.query("users").withIndex("by_tenant", (q) => q.eq("tenantId", company._id)).collect())[0]!;
    const cred = (await ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", user._id)).unique())!;
    await ctx.db.patch(cred._id, { mustChangePassword: undefined });
    return { companyId: company._id, userId: user._id, credId: cred._id };
  });
  const baUserId = (
    (await t.run(async (ctx) =>
      ctx.runMutation(components.betterAuth.adapter.create, {
        input: { model: "user", data: { name: "Ada", email: OWNER_EMAIL, emailVerified: true, createdAt: Date.now(), updatedAt: Date.now() } },
      }),
    )) as { _id: string }
  )._id;
  await t.mutation(internal.companyUsers.bindBetterAuthUser, { userId: ids.userId, betterAuthUserId: baUserId });
  return { t, operator, ids, baUserId };
}

async function addSession(t: T, baUserId: string, label: string) {
  const row = (await t.run(async (ctx) =>
    ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: "session",
        data: { userId: baUserId, token: `tok-${label}`, expiresAt: Date.now() + 7 * 86_400_000, createdAt: Date.now(), updatedAt: Date.now() },
      },
    }),
  )) as { _id: string };
  return row._id;
}

async function sessionIds(t: T, baUserId: string) {
  const result = (await t.run(async (ctx) =>
    ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "session",
      where: [{ field: "userId", operator: "eq", value: baUserId }],
      paginationOpts: { numItems: 50, cursor: null },
    }),
  )) as { page: Array<{ _id: string }> };
  return result.page.map((row) => row._id).sort();
}

async function revocationAudits(t: T) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("auditEvents").collect())
      .filter((row) => row.action === "auth.sessions_revoked")
      .map((row) => ({ ...row, metadata: JSON.parse(row.metadataJson ?? "{}") as Record<string, unknown> })),
  );
}

async function currentHash(t: T, credId: Id<"companyCredentials">) {
  return (await t.run(async (ctx) => (await ctx.db.get(credId))!.passwordHash));
}

describe("session revocation after a password change", () => {
  test("own change: other sessions end now, this one after the grace period, with an audit entry", async () => {
    await withEnv(async () => {
      vi.useFakeTimers();
      const { t, ids, baUserId } = await setup();
      const current = await addSession(t, baUserId, "this-laptop");
      await addSession(t, baUserId, "phone");
      const stolen = await addSession(t, baUserId, "stolen");

      const committed = await t.mutation(internal.companyUsers.commitPasswordChange, {
        betterAuthUserId: baUserId,
        matched: true,
        expectedPasswordHash: await currentHash(t, ids.credId),
        newPasswordHash: await hashPassword("a brand new passphrase"),
        currentSessionId: current,
      });
      expect(committed).toMatchObject({ status: "ok", sessionsRevoked: 2 });
      expect(await sessionIds(t, baUserId)).toEqual([current]);

      const audits = await revocationAudits(t);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ entityId: ids.userId, actorUserId: ids.userId, tenantId: ids.companyId });
      expect(audits[0]!.metadata).toMatchObject({ reason: "password_changed", revoked: 2, complete: true });
      expect(typeof audits[0]!.metadata.currentSessionRetiresAt).toBe("number");

      // Revoked JWTs stop working at once, not when they expire.
      const revoked = t.withIdentity({ subject: baUserId, email: OWNER_EMAIL, sessionId: stolen });
      const gone = await revoked.query(api.authz.getMyAccess, {});
      expect(gone).toMatchObject({ status: "signed_out", sessionRevoked: true });
      await expect(revoked.query(api.companyUsers.listUsers, {})).rejects.toThrow(/Sign in required/);

      // The changing device keeps working through the grace period.
      const here = t.withIdentity({ subject: baUserId, email: OWNER_EMAIL, sessionId: current });
      expect((await here.query(api.authz.getMyAccess, {})).status).toBe("allowed");

      vi.advanceTimersByTime(CURRENT_SESSION_GRACE_MS + 1_000);
      await t.finishInProgressScheduledFunctions();
      expect(await sessionIds(t, baUserId)).toEqual([]);
      expect(await here.query(api.authz.getMyAccess, {})).toMatchObject({ status: "signed_out", sessionRevoked: true });
    });
  });

  test("a wrong current password revokes nothing", async () => {
    await withEnv(async () => {
      const { t, ids, baUserId } = await setup();
      const current = await addSession(t, baUserId, "this-laptop");
      const other = await addSession(t, baUserId, "other");
      const result = await t.mutation(internal.companyUsers.commitPasswordChange, {
        betterAuthUserId: baUserId,
        matched: false,
        expectedPasswordHash: await currentHash(t, ids.credId),
        currentSessionId: current,
      });
      expect(result.status).toBe("mismatch");
      expect(await sessionIds(t, baUserId)).toEqual([current, other].sort());
      expect(await revocationAudits(t)).toHaveLength(0);
    });
  });

  test("an admin reset ends every session of that person", async () => {
    await withEnv(async () => {
      const { t, ids, baUserId } = await setup();
      const adminSession = await addSession(t, baUserId, "admin-browser");
      await addSession(t, baUserId, "elsewhere");
      const admin = t.withIdentity({ subject: baUserId, email: OWNER_EMAIL, sessionId: adminSession });
      const result = await admin.mutation(api.companyUsers.resetUserPassword, { userId: ids.userId, password: "a brand new passphrase" });
      expect(result.sessionsRevoked).toBe(2);
      expect(await sessionIds(t, baUserId)).toEqual([]);
      const audits = await revocationAudits(t);
      expect(audits[0]!.metadata).toMatchObject({ reason: "password_reset_by_admin", revoked: 2, currentSessionRetiresAt: null });
    });
  });

  test("an operator-issued temporary password ends the owner's sessions", async () => {
    await withEnv(async () => {
      const { t, operator, ids, baUserId } = await setup();
      await addSession(t, baUserId, "owner-laptop");
      await operator.action(api.platformConsole.resetOwnerTempPassword, { slug: "contoso" });
      expect(await sessionIds(t, baUserId)).toEqual([]);
      const audits = await revocationAudits(t);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ entityId: ids.userId });
      expect(audits[0]!.actorOperatorId).toBeDefined();
      expect(audits[0]!.metadata).toMatchObject({ reason: "temp_password_issued", revoked: 1 });
    });
  });

  test("a Better Auth user shared with an operator keeps its sessions", async () => {
    await withEnv(async () => {
      const { t, ids, baUserId } = await setup();
      const session = await addSession(t, baUserId, "shared");
      await t.run(async (ctx) => {
        const operator = (await ctx.db.query("platformOperators").first())!;
        await ctx.db.patch(operator._id, { betterAuthUserId: baUserId });
      });
      await t.mutation(internal.companyUsers.commitPasswordChange, {
        betterAuthUserId: baUserId,
        matched: true,
        expectedPasswordHash: await currentHash(t, ids.credId),
        newPasswordHash: await hashPassword("a brand new passphrase"),
      });
      expect(await sessionIds(t, baUserId)).toEqual([session]);
      expect(await revocationAudits(t)).toHaveLength(0);
    });
  });

  test("a live session and a token without a session claim are both accepted", async () => {
    await withEnv(async () => {
      const { t, baUserId } = await setup();
      const live = await addSession(t, baUserId, "live");
      const withSession = t.withIdentity({ subject: baUserId, email: OWNER_EMAIL, sessionId: live });
      expect((await withSession.query(api.authz.getMyAccess, {})).status).toBe("allowed");
      // A session id that belongs to someone else does not count.
      const other = t.withIdentity({ subject: "someone-else", email: OWNER_EMAIL, sessionId: live });
      expect(await other.query(api.authz.getMyAccess, {})).toMatchObject({ status: "signed_out", sessionRevoked: true });
      const legacy = t.withIdentity({ subject: baUserId, email: OWNER_EMAIL });
      expect((await legacy.query(api.authz.getMyAccess, {})).status).toBe("allowed");
    });
  });
});

describe("sign out of other devices", () => {
  test("a company user keeps this session and ends the rest", async () => {
    await withEnv(async () => {
      const { t, ids, baUserId } = await setup();
      const current = await addSession(t, baUserId, "this-laptop");
      await addSession(t, baUserId, "phone");
      await addSession(t, baUserId, "stolen");
      const me = t.withIdentity({ subject: baUserId, email: OWNER_EMAIL, sessionId: current });
      expect(await me.mutation(api.account.signOutOtherSessions, {})).toEqual({ ended: 2 });
      expect(await sessionIds(t, baUserId)).toEqual([current]);
      const audit = await t.run(async (ctx) =>
        (await ctx.db.query("auditEvents").collect()).find((row) => row.action === "auth.other_sessions_ended"),
      );
      expect(audit?.entityId).toBe(ids.userId);
    });
  });
});
