/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { createAuth } from "./auth";
import { emailCredentialRejection } from "./lib/platformAuth";
import { ATTEMPT_WINDOW_MS, backoffMs, lockedUntil } from "./lib/attemptWindow";
import { normalizeClientIp } from "./lib/clientIp";
import { recoveryCredentialsCounter } from "./lib/ownerRecoveryVerify";
import { hashPassword, verifyPassword } from "./lib/password";
import { totpCode, totpMatchCounter } from "./lib/totp";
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

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const TENANT_C = "55555555-5555-4555-8555-555555555555";
const CLIENT_A = "33333333-3333-4333-8333-333333333333";
const CLIENT_B = "44444444-4444-4444-8444-444444444444";
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VIEWER_GROUP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ADA_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const BEA_OID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const VERA_OID = "12121212-1212-4212-8212-121212121212";
const BOB_OID = "34343434-3434-4434-8434-343434343434";
const EMAIL = "ada@northwind.example";
const PASSWORD_A = "northwind-owner-pass";
const PASSWORD_B = "contoso-owner-pass";

const ENV_KEYS = [
  "ITAM_LOCAL_DEV_BYPASS",
  "ITAM_PLATFORM_ADMIN_EMAIL",
  "ITAM_SIGNUP_ENABLED",
  "MICROSOFT_TENANT_ID",
  "ITAM_BOOTSTRAP_ADMIN_GROUP_ID",
  "SITE_URL",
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

function openSignup() {
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  delete process.env.ITAM_PLATFORM_ADMIN_EMAIL;
  delete process.env.MICROSOFT_TENANT_ID;
  delete process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  process.env.SITE_URL = "https://nidus.example";
}

async function provision(
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  args: { name: string; slug: string; entraDirectoryId: string; clientId: string },
) {
  await t.mutation(internal.tenants.provision, {
    ...args,
    clientSecret: "company-client-secret",
  });
}

async function syncUser(
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  args: {
    betterAuthUserId: string;
    entraObjectId: string;
    entraTenantId: string;
    displayName: string;
    email?: string;
    groupIds?: string[];
  },
) {
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: args.betterAuthUserId,
    entraObjectId: args.entraObjectId,
    entraTenantId: args.entraTenantId,
    displayName: args.displayName,
    email: args.email,
    groupIds: args.groupIds ?? [],
    source: "graph",
  });
  return t.withIdentity({ subject: args.betterAuthUserId, email: args.email, name: args.displayName });
}

async function storePassword(
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  args: { slug: string; betterAuthUserId: string; password: string },
) {
  await t.mutation(internal.ownerRecovery.storePasswordForSession, {
    slug: args.slug,
    betterAuthUserId: args.betterAuthUserId,
    passwordHash: await hashPassword(args.password),
  });
}

async function confirmEnrollment(
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  args: {
    slug: string;
    betterAuthUserId: string;
    code: string;
    clientIp?: string;
    nowMs?: number;
  },
) {
  const nowMs = args.nowMs ?? Date.now();
  const gate = await t.query(internal.ownerRecovery.enrollmentGate, {
    slug: args.slug,
    betterAuthUserId: args.betterAuthUserId,
    clientIp: args.clientIp,
    nowMs,
  });
  if (!gate.allowed) {
    return { status: "locked" as const, retryAt: gate.retryAt };
  }
  const material = await t.query(internal.ownerRecovery.enrollmentMaterial, {
    slug: args.slug,
    betterAuthUserId: args.betterAuthUserId,
  });
  const counter = material.totpSecret ? await totpMatchCounter(material.totpSecret, args.code, nowMs) : null;
  return await t.mutation(internal.ownerRecovery.commitEnrollment, {
    slug: args.slug,
    betterAuthUserId: args.betterAuthUserId,
    clientIp: args.clientIp,
    matched: counter !== null,
    ...(counter !== null ? { counter } : {}),
    nowMs,
  });
}

async function enroll(
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  actor: { mutation: Function },
  args: { slug: string; betterAuthUserId: string; password: string },
) {
  await storePassword(t, args);
  const started = await actor.mutation(api.ownerRecovery.beginTotpEnrollment, {});
  const confirmed = await confirmEnrollment(t, {
    slug: args.slug,
    betterAuthUserId: args.betterAuthUserId,
    // Previous time step: accepted, and leaves the current step for sign-in.
    code: await totpCode(started.secret, Date.now() - 30_000),
  });
  expect(confirmed.status).toBe("ok");
  return started.secret as string;
}

async function attemptSignIn(
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  args: { slug: string; email: string; password: string; code: string; clientIp?: string; nowMs?: number },
) {
  const nowMs = args.nowMs ?? Date.now();
  const gate = await t.query(internal.ownerRecovery.signInGate, {
    slug: args.slug,
    email: args.email,
    clientIp: args.clientIp,
    nowMs,
  });
  if (!gate.allowed) {
    return { status: "locked" as const, betterAuthUserId: null, email: null, retryAt: gate.retryAt };
  }
  const material = await t.query(internal.ownerRecovery.signInMaterial, {
    slug: args.slug,
    email: args.email,
  });
  const counter = await recoveryCredentialsCounter(material, {
    email: args.email,
    password: args.password,
    code: args.code,
    nowMs,
  });
  return await t.mutation(internal.ownerRecovery.commitSignIn, {
    slug: args.slug,
    email: args.email,
    clientIp: args.clientIp,
    matched: counter !== null,
    ...(counter !== null ? { counter } : {}),
    nowMs,
  });
}

describe("company owner recovery", () => {
  test("hashes a password without keeping the plaintext", async () => {
    const hash = await hashPassword(PASSWORD_A);
    expect(hash).not.toContain(PASSWORD_A);
    expect(await verifyPassword(hash, PASSWORD_A)).toBe(true);
    expect(await verifyPassword(hash, PASSWORD_B)).toBe(false);
  });

  test("keeps Better Auth email/password and Entra on their existing paths", async () => {
    const restore = restoreEnv();
    try {
      openSignup();
      const auth = createAuth({} as never);
      void auth.$context.catch(() => undefined);
      expect(auth.options.emailAndPassword?.enabled).toBe(false);
      expect(auth.options.socialProviders).toHaveProperty("microsoft");
      expect(auth.options.plugins?.map((plugin) => plugin.id)).toEqual(
        expect.arrayContaining(["operator-passkey", "owner-recovery"]),
      );
      expect(await emailCredentialRejection({}, "/sign-in/email", EMAIL)).toMatch(/disabled/i);
      expect(await emailCredentialRejection({}, "/callback/microsoft", "vera@northwind.example")).toBeNull();
    } finally {
      restore();
    }
  });

  test("enrolls the signup owner, rejects another company, and leaves Entra after disable", async () => {
    const restore = restoreEnv();
    try {
      openSignup();
      const t = convexTest(schema, modules);
      await provision(t, {
        name: "Northwind",
        slug: "northwind",
        entraDirectoryId: TENANT_A,
        clientId: CLIENT_A,
      });
      const ada = await syncUser(t, {
        betterAuthUserId: "ba-ada",
        entraObjectId: ADA_OID,
        entraTenantId: TENANT_A,
        displayName: "Ada Admin",
        email: EMAIL,
      });
      const northwind = await t.run(async (ctx) =>
        ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "northwind")).unique(),
      );
      expect(northwind?.ownerUserId).toBeTruthy();

      await ada.mutation(api.authz.upsertGroupMapping, {
        entraGroupObjectId: VIEWER_GROUP,
        roleKey: "viewer",
      });
      await ada.mutation(api.authz.upsertGroupMapping, {
        entraGroupObjectId: ADMIN_GROUP,
        roleKey: "admin",
      });
      const vera = await syncUser(t, {
        betterAuthUserId: "ba-vera",
        entraObjectId: VERA_OID,
        entraTenantId: TENANT_A,
        displayName: "Vera Viewer",
        email: "vera@northwind.example",
        groupIds: [VIEWER_GROUP],
      });
      const bob = await syncUser(t, {
        betterAuthUserId: "ba-bob",
        entraObjectId: BOB_OID,
        entraTenantId: TENANT_A,
        displayName: "Bob Admin",
        email: "bob@northwind.example",
        groupIds: [ADMIN_GROUP],
      });
      await expect(
        storePassword(t, { slug: "northwind", betterAuthUserId: "ba-vera", password: PASSWORD_A }),
      ).rejects.toThrow(/only the company owner/i);
      await expect(
        storePassword(t, { slug: "northwind", betterAuthUserId: "ba-bob", password: PASSWORD_A }),
      ).rejects.toThrow(/only the company owner/i);
      expect((await vera.query(api.assets.list, {})).assets).toEqual([]);
      expect((await bob.query(api.assets.list, {})).assets).toEqual([]);

      const secretA = await enroll(t, ada, {
        slug: "northwind",
        betterAuthUserId: "ba-ada",
        password: PASSWORD_A,
      });
      const status = await ada.query(api.ownerRecovery.getStatus, {});
      expect(status.isOwner).toBe(true);
      expect(status.recovery.ready).toBe(true);
      expect(JSON.stringify(status)).not.toContain(secretA);
      expect(JSON.stringify(status)).not.toContain(PASSWORD_A);
      expect(await t.query(api.ownerRecovery.signInAvailable, { slug: "northwind" })).toEqual({
        available: true,
      });
      const currentCode = await totpCode(secretA, Date.now());
      const wrongCode = await attemptSignIn(t, {
        slug: "northwind",
        email: EMAIL,
        password: PASSWORD_A,
        code: currentCode === "000000" ? "111111" : "000000",
      });
      expect(wrongCode.status).toBe("mismatch");

      await provision(t, {
        name: "Contoso",
        slug: "contoso",
        entraDirectoryId: TENANT_B,
        clientId: CLIENT_B,
      });
      const bea = await syncUser(t, {
        betterAuthUserId: "ba-bea",
        entraObjectId: BEA_OID,
        entraTenantId: TENANT_B,
        displayName: "Bea Owner",
        email: EMAIL,
      });
      const secretB = await enroll(t, bea, {
        slug: "contoso",
        betterAuthUserId: "ba-bea",
        password: PASSWORD_B,
      });
      expect(
        (
          await attemptSignIn(t, {
            slug: "contoso",
            email: EMAIL,
            password: PASSWORD_A,
            code: await totpCode(secretA, Date.now()),
          })
        ).status,
      ).toBe("mismatch");
      expect(
        (
          await attemptSignIn(t, {
            slug: "northwind",
            email: EMAIL,
            password: PASSWORD_B,
            code: await totpCode(secretB, Date.now()),
          })
        ).status,
      ).toBe("mismatch");
      expect(
        (
          await attemptSignIn(t, {
            slug: "missing-co",
            email: EMAIL,
            password: PASSWORD_A,
            code: await totpCode(secretA, Date.now()),
          })
        ).status,
      ).toBe("unavailable");

      const signedIn = await attemptSignIn(t, {
        slug: "northwind",
        email: EMAIL,
        password: PASSWORD_A,
        code: await totpCode(secretA, Date.now()),
      });
      expect(signedIn).toMatchObject({ status: "ok", betterAuthUserId: "ba-ada", email: EMAIL });
      const replayed = await attemptSignIn(t, {
        slug: "northwind",
        email: EMAIL,
        password: PASSWORD_A,
        code: await totpCode(secretA, Date.now()),
      });
      expect(replayed.status).toBe("mismatch");
      const otherCompany = await attemptSignIn(t, {
        slug: "contoso",
        email: EMAIL,
        password: PASSWORD_B,
        code: await totpCode(secretB, Date.now()),
      });
      expect(otherCompany.betterAuthUserId).toBe("ba-bea");

      await t.run(async (ctx) => {
        await ctx.db.patch(northwind!._id, { status: "suspended" });
      });
      expect(
        (
          await attemptSignIn(t, {
            slug: "northwind",
            email: EMAIL,
            password: PASSWORD_A,
            code: await totpCode(secretA, Date.now()),
          })
        ).status,
      ).toBe("unavailable");
      await t.run(async (ctx) => {
        await ctx.db.patch(northwind!._id, { status: "active" });
      });

      await ada.mutation(api.ownerRecovery.disable, {});
      expect(await t.query(api.ownerRecovery.signInAvailable, { slug: "northwind" })).toEqual({
        available: false,
      });
      expect(
        (
          await attemptSignIn(t, {
            slug: "northwind",
            email: EMAIL,
            password: PASSWORD_A,
            code: await totpCode(secretA, Date.now()),
          })
        ).status,
      ).toBe("unavailable");
      expect((await ada.query(api.assets.list, {})).assets).toEqual([]);
      expect((await vera.query(api.assets.list, {})).assets).toEqual([]);

      const stored = await t.run(async (ctx) => {
        const row = await ctx.db
          .query("ownerRecovery")
          .withIndex("by_company", (q) => q.eq("tenantId", northwind!._id))
          .unique();
        const grants = await ctx.db.query("userRoleGrants").take(20);
        const audits = await ctx.db.query("auditEvents").take(40);
        return { row, grants, audits };
      });
      expect(stored.row?.passwordHash).toBeUndefined();
      expect(stored.row?.totpSecret).toBeUndefined();
      expect(stored.row?.totpEnrolled).toBe(false);
      expect(stored.grants.some((grant) => grant.source === "signup_bootstrap")).toBe(true);
      for (const action of [
        "owner.recovery_enrolled",
        "owner.recovery_totp_verified",
        "owner.recovery_disabled",
        "owner.recovery_signed_in",
      ]) {
        const event = stored.audits.find(
          (row) => row.action === action && row.tenantId === northwind?._id,
        );
        expect(event?.tenantId).toBe(northwind?._id);
        expect(event?.actorUserId).toBe(northwind?.ownerUserId);
      }
      const auditJson = JSON.stringify(stored.audits);
      expect(auditJson).not.toContain(secretA);
      expect(auditJson).not.toContain(secretB);
      expect(auditJson).not.toContain(PASSWORD_A);
      expect(auditJson).not.toContain(PASSWORD_B);
    } finally {
      restore();
    }
  });

  test("moves recovery with ownership and lets an Admin claim a group-bootstrapped company", async () => {
    const restore = restoreEnv();
    try {
      openSignup();
      const t = convexTest(schema, modules);
      await provision(t, {
        name: "Northwind",
        slug: "northwind",
        entraDirectoryId: TENANT_A,
        clientId: CLIENT_A,
      });
      const ada = await syncUser(t, {
        betterAuthUserId: "ba-ada",
        entraObjectId: ADA_OID,
        entraTenantId: TENANT_A,
        displayName: "Ada Admin",
        email: EMAIL,
      });
      await ada.mutation(api.authz.upsertGroupMapping, {
        entraGroupObjectId: ADMIN_GROUP,
        roleKey: "admin",
      });
      const bob = await syncUser(t, {
        betterAuthUserId: "ba-bob",
        entraObjectId: BOB_OID,
        entraTenantId: TENANT_A,
        displayName: "Bob Admin",
        email: "bob@northwind.example",
        groupIds: [ADMIN_GROUP],
      });
      const secret = await enroll(t, ada, {
        slug: "northwind",
        betterAuthUserId: "ba-ada",
        password: PASSWORD_A,
      });
      const candidates = await ada.query(api.ownerRecovery.getStatus, {});
      const bobCandidate = candidates.transferCandidates.find((person) => person.displayName === "Bob Admin");
      expect(bobCandidate).toBeTruthy();
      await ada.mutation(api.ownerRecovery.transfer, { userId: bobCandidate!.id });
      await expect(
        storePassword(t, { slug: "northwind", betterAuthUserId: "ba-ada", password: PASSWORD_B }),
      ).rejects.toThrow(/only the company owner/i);
      expect(
        (
          await attemptSignIn(t, {
            slug: "northwind",
            email: EMAIL,
            password: PASSWORD_A,
            code: await totpCode(secret, Date.now()),
          })
        ).status,
      ).toBe("unavailable");
      expect((await ada.query(api.assets.list, {})).assets).toEqual([]);
      const bobSecret = await enroll(t, bob, {
        slug: "northwind",
        betterAuthUserId: "ba-bob",
        password: PASSWORD_B,
      });
      const bobSignIn = await attemptSignIn(t, {
        slug: "northwind",
        email: "bob@northwind.example",
        password: PASSWORD_B,
        code: await totpCode(bobSecret, Date.now()),
      });
      expect(bobSignIn.betterAuthUserId).toBe("ba-bob");

      process.env.MICROSOFT_TENANT_ID = TENANT_C;
      process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
      const claimed = convexTest(schema, modules);
      await claimed.mutation(api.authz.ensureSystemRoles, {});
      const cara = await syncUser(claimed, {
        betterAuthUserId: "ba-cara",
        entraObjectId: ADA_OID,
        entraTenantId: TENANT_C,
        displayName: "Cara Admin",
        email: "cara@fabrikam.example",
        groupIds: [ADMIN_GROUP],
      });
      const before = await claimed.run(async (ctx) => ctx.db.query("tenants").take(5));
      expect(before[0]?.ownerUserId).toBeUndefined();
      await expect(
        claimed.mutation(api.ownerRecovery.claim, {}),
      ).rejects.toThrow(/sign in required/i);
      await cara.mutation(api.ownerRecovery.claim, {});
      const after = await cara.query(api.ownerRecovery.getStatus, {});
      expect(after.isOwner).toBe(true);
      expect(after.canClaim).toBe(false);
      const viewer = await syncUser(claimed, {
        betterAuthUserId: "ba-viewer",
        entraObjectId: VERA_OID,
        entraTenantId: TENANT_C,
        displayName: "Vera Viewer",
        email: "vera@fabrikam.example",
        groupIds: [],
      });
      await expect(viewer.mutation(api.ownerRecovery.claim, {})).rejects.toThrow(/missing permission|already has an owner/i);
    } finally {
      restore();
    }
  });

  test("backs off failed sign-in and enrollment without a permanent lock", async () => {
    const restore = restoreEnv();
    try {
      openSignup();
      expect(backoffMs(4)).toBe(0);
      expect(backoffMs(5)).toBe(30_000);
      expect(backoffMs(12)).toBe(ATTEMPT_WINDOW_MS);
      const started = 1_700_000_000_000;
      expect(lockedUntil([started], started + ATTEMPT_WINDOW_MS)).toBeNull();
      expect(normalizeClientIp("203.0.113.10")).toBe("203.0.113.10");
      expect(normalizeClientIp("not an ip")).toBeNull();

      const t = convexTest(schema, modules);
      await provision(t, {
        name: "Northwind",
        slug: "northwind",
        entraDirectoryId: TENANT_A,
        clientId: CLIENT_A,
      });
      const ada = await syncUser(t, {
        betterAuthUserId: "ba-ada",
        entraObjectId: ADA_OID,
        entraTenantId: TENANT_A,
        displayName: "Ada Admin",
        email: EMAIL,
      });
      await expect(
        t.mutation(internal.ownerRecovery.storePasswordForSession, {
          slug: "northwind",
          betterAuthUserId: "ba-ada",
          passwordHash: PASSWORD_A,
        }),
      ).rejects.toThrow(/12–128/);
      await storePassword(t, { slug: "northwind", betterAuthUserId: "ba-ada", password: PASSWORD_A });
      const startedTotp = await ada.mutation(api.ownerRecovery.beginTotpEnrollment, {});
      const enrollAt = Date.now();
      const enrollCode = await totpCode(startedTotp.secret, enrollAt);
      const wrongEnrollCode = enrollCode === "000000" ? "111111" : "000000";
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const failed = await confirmEnrollment(t, {
          slug: "northwind",
          betterAuthUserId: "ba-ada",
          code: wrongEnrollCode,
          clientIp: "203.0.113.10",
          nowMs: enrollAt,
        });
        expect(failed.status).toBe("mismatch");
      }
      const lockedCode = await confirmEnrollment(t, {
        slug: "northwind",
        betterAuthUserId: "ba-ada",
        code: await totpCode(startedTotp.secret, enrollAt),
        clientIp: "203.0.113.50",
        nowMs: enrollAt + 1000,
      });
      expect(lockedCode.status).toBe("locked");
      const enrolled = await confirmEnrollment(t, {
        slug: "northwind",
        betterAuthUserId: "ba-ada",
        code: await totpCode(startedTotp.secret, enrollAt + 31_000),
        clientIp: "203.0.113.50",
        nowMs: enrollAt + 31_000,
      });
      expect(enrolled.status).toBe("ok");

      const now = Date.now();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const failed = await attemptSignIn(t, {
          slug: "northwind",
          email: EMAIL,
          password: "wrong-password-1",
          code: "000000",
          clientIp: "203.0.113.10",
          nowMs: now,
        });
        expect(failed.status).toBe("mismatch");
      }
      const lockedOwner = await attemptSignIn(t, {
        slug: "northwind",
        email: EMAIL,
        password: PASSWORD_A,
        code: await totpCode(startedTotp.secret, now + 1000),
        clientIp: "198.51.100.20",
        nowMs: now + 1000,
      });
      expect(lockedOwner.status).toBe("locked");
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await attemptSignIn(t, {
          slug: "northwind",
          email: "other@northwind.example",
          password: "wrong-password-1",
          code: "000000",
          clientIp: "203.0.113.77",
          nowMs: now,
        });
      }
      const otherNetwork = await attemptSignIn(t, {
        slug: "northwind",
        email: EMAIL,
        password: PASSWORD_A,
        code: await totpCode(startedTotp.secret, now + ATTEMPT_WINDOW_MS + 1000),
        clientIp: "198.51.100.20",
        nowMs: now + ATTEMPT_WINDOW_MS + 1000,
      });
      expect(otherNetwork).toMatchObject({ status: "ok", betterAuthUserId: "ba-ada" });

      const audits = await t.run(async (ctx) => ctx.db.query("auditEvents").take(40));
      const locks = audits.filter((row) => row.action === "owner.recovery_locked");
      expect(locks.length).toBeGreaterThan(0);
      expect(locks.every((row) => row.tenantId && row.actorUserId)).toBe(true);
      const lockJson = JSON.stringify(locks);
      expect(lockJson).not.toContain(PASSWORD_A);
      expect(lockJson).not.toContain(startedTotp.secret);
      expect(lockJson).not.toContain("password");
      expect(lockJson).not.toContain("code");
    } finally {
      restore();
    }
  });
});
