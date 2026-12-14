/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { blockOperatorPasswordRoute } from "./lib/operatorRoute";
import { platformEmailDecision } from "./lib/platformAuth";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./auth.ts", "!./auth.config.ts", "!./convex.config.ts", "!./http.ts", "!./entra.ts"]);

const OPERATOR = "ops@nidus.example";
const TENANT = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const SECRET = "northwind-client-secret";

const ENV_KEYS = ["ITAM_LOCAL_DEV_BYPASS", "ITAM_PLATFORM_ADMIN_EMAIL", "ITAM_SIGNUP_ENABLED", "SITE_URL"] as const;

function openOperatorEnv() {
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  process.env.ITAM_PLATFORM_ADMIN_EMAIL = OPERATOR;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  process.env.SITE_URL = "http://127.0.0.1:43123";
}

async function withEnv(run: () => Promise<void>) {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    saved.set(key, process.env[key]);
  }
  try {
    await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

async function readyOperator(t: ReturnType<typeof convexTest<typeof schema.tables>>) {
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Jonathen", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-op-1" });
  await operator.mutation(api.platform.linkSession, {});
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  const enrolled = await operator.mutation(api.platform.confirmTotp, {
    code: await totpCode(started.secret, Date.now()),
  });
  expect(enrolled.enrolled).toBe(true);
  expect((await operator.query(api.platform.session, {})).state).toBe("ready");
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

describe("operator console", () => {
  test("counts tenants, hides secrets, and pages a search", async () => {
    await withEnv(async () => {
      openOperatorEnv();
      const t = convexTest(schema, modules);
      const stranger = t.withIdentity({ subject: "ba-admin", email: "ada@northwind.example" });
      await expect(stranger.query(api.platformConsole.overview, {})).rejects.toThrow(/not a platform operator/i);
      const operator = await readyOperator(t);
      await companyAdmin(t);
      const before = await operator.query(api.platformConsole.overview, {});
      expect(before.counts).toMatchObject({ active: 1, suspended: 0, pending: 0, users: 1 });
      expect(before.recentSignups[0]).toMatchObject({ slug: "northwind", stage: "active" });
      expect(before.signupsByDay).toHaveLength(7);

      await operator.mutation(api.platform.setCompanyStatus, { slug: "northwind", status: "suspended" });
      const suspended = await operator.query(api.platformConsole.overview, {});
      expect(suspended.counts.suspended).toBe(1);
      expect(suspended.counts.active).toBe(0);

      const listed = await operator.query(api.platformConsole.listTenants, {
        search: "north",
        sort: "name",
        direction: "asc",
        page: 1,
        pageSize: 10,
      });
      expect(listed.total).toBe(1);
      expect(listed.companies[0]).toMatchObject({ slug: "northwind", stage: "suspended", userCount: 1 });
      expect(await operator.query(api.platformConsole.listTenants, { search: "missing" })).toMatchObject({ total: 0 });

      const detail = await operator.query(api.platformConsole.companyDetail, { slug: "northwind" });
      expect(JSON.stringify(detail)).not.toContain(SECRET);
      expect(detail.entra).toMatchObject({
        configured: true,
        clientId: CLIENT,
        clientSecretConfigured: true,
        clientSecretLast4: SECRET.slice(-4),
      });
      expect(detail.owner).toMatchObject({ displayName: "Ada Admin", email: "ada@northwind.example" });
    });
  });

  test("keeps caps soft, provisions on a plan when signup is closed, and transfers the owner", async () => {
    await withEnv(async () => {
      openOperatorEnv();
      const t = convexTest(schema, modules);
      const operator = await readyOperator(t);
      const admin = await companyAdmin(t);
      await operator.mutation(api.platform.updateTenets, {
        tenets: {
          ...(await operator.query(api.platform.getTenets, {})).tenets,
          signup: { publicEnabled: false, apexDomain: "" },
        },
      });
      await expect(
        t.mutation(internal.tenants.provision, {
          name: "Contoso",
          slug: "contoso",
          entraDirectoryId: "44444444-4444-4444-8444-444444444444",
          clientId: CLIENT,
          clientSecret: SECRET,
        }),
      ).rejects.toThrow(/not enabled/i);
      const created = await operator.action(api.platformConsole.provisionTenant, {
        name: "Contoso",
        slug: "contoso",
        ownerName: "Ada Owner",
        ownerEmail: "ada@contoso.example",
        plan: "starter",
        interval: "year",
      });
      expect(created.slug).toBe("contoso");
      // No email provider in tests, so the temp password is shown once.
      expect(created.delivery).toBe("shown");
      // The owner exists right away, so the company is not pending.
      expect((await operator.query(api.platformConsole.overview, {})).counts.pending).toBe(0);

      const contoso = await operator.query(api.billing.operatorView, { slug: "contoso" });
      expect(contoso).toMatchObject({ legacy: false, plan: "starter", interval: "year", status: "active", userCap: 5, assetCap: 250 });

      await operator.mutation(api.billing.setPlan, {
        slug: "northwind",
        plan: "enterprise",
        interval: "month",
        addons: [],
        status: "active",
        trialEndsAt: null,
        currentPeriodEnd: null,
        customAssetCap: 1,
        customUserCap: null,
      });
      const category = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
      await admin.mutation(api.assets.create, {
        assetTag: "LAP-1",
        categoryId: category.categoryId,
        name: "Spare laptop",
        condition: "good",
        status: "in_stock",
        serials: [],
        customFields: [],
      });
      // Asset caps never block (#97): the second asset goes over the custom cap of 1.
      await admin.mutation(api.assets.create, {
        assetTag: "LAP-2",
        categoryId: category.categoryId,
        name: "Second laptop",
        condition: "good",
        status: "in_stock",
        serials: [],
        customFields: [],
      });

      const nextAdmin = await t.run(async (ctx) => {
        const company = await ctx.db
          .query("tenants")
          .withIndex("by_slug", (q) => q.eq("slug", "northwind"))
          .unique();
        const role = await ctx.db
          .query("roles")
          .withIndex("by_key", (q) => q.eq("key", "admin"))
          .unique();
        const now = Date.now();
        const userId = await ctx.db.insert("users", {
          tenantId: company!._id,
          betterAuthUserId: "ba-second",
          email: "grace@northwind.example",
          displayName: "Grace Admin",
          lifecycle: "active",
          accountEnabled: true,
          isArchived: false,
          createdAt: now,
          updatedAt: now,
        });
        await ctx.db.insert("userRoleGrants", {
          tenantId: company!._id,
          userId,
          roleId: role!._id,
          source: "signup_bootstrap",
          locationScope: "all",
          grantedAt: now,
        });
        await ctx.db.insert("ownerRecovery", {
          tenantId: company!._id,
          userId: company!.ownerUserId!,
          email: "ada@northwind.example",
          passwordHash: "pbkdf2-sha256$100000$salt$hash",
          totpSecret: "TOTPSECRETVALUE",
          totpEnrolled: true,
          createdAt: now,
          updatedAt: now,
        });
        return userId;
      });
      await operator.mutation(api.platformConsole.transferOwner, { slug: "northwind", userId: nextAdmin });
      const moved = await operator.query(api.platformConsole.companyDetail, { slug: "northwind" });
      expect(moved.owner).toMatchObject({ displayName: "Grace Admin" });
      expect(moved.recovery.enrolled).toBe(false);
      const reset = await operator.mutation(api.platformConsole.resetOwnerRecovery, { slug: "northwind" });
      expect(reset).toEqual({ reset: true, notified: true });
      const stored = await t.run(async (ctx) => {
        const company = await ctx.db
          .query("tenants")
          .withIndex("by_slug", (q) => q.eq("slug", "northwind"))
          .unique();
        return await ctx.db
          .query("ownerRecovery")
          .withIndex("by_company", (q) => q.eq("tenantId", company!._id))
          .unique();
      });
      expect(stored?.passwordHash).toBeUndefined();
      expect(stored?.totpSecret).toBeUndefined();
      const audits = await operator.query(api.platformConsole.auditLog, { slug: "northwind", action: "platform.owner" });
      expect(audits.events.map((event) => event.action)).toEqual(
        expect.arrayContaining(["platform.owner_transferred", "platform.owner_recovery_reset"]),
      );
      expect(JSON.stringify(audits)).not.toContain("TOTPSECRETVALUE");
      expect(JSON.stringify(audits)).not.toContain("pbkdf2-sha256");
    });
  });

  test("invites and revokes operators without returning secrets", async () => {
    await withEnv(async () => {
      openOperatorEnv();
      const t = convexTest(schema, modules);
      const operator = await readyOperator(t);
      await expect(operator.mutation(api.platformConsole.revokeOperator, {
        operatorId: (await operator.query(api.platformConsole.listOperators, {})).operators[0]!.id,
      })).rejects.toThrow(/cannot revoke your own/i);
      const invited = await operator.mutation(api.platformConsole.inviteOperator, {
        email: "second@nidus.example",
        displayName: "Second Operator",
      });
      expect(invited.setupCode!.length).toBeGreaterThan(10);
      const listed = await operator.query(api.platformConsole.listOperators, {});
      expect(JSON.stringify(listed)).not.toContain(invited.setupCode!);
      expect(listed.operators.find((row) => row.email === "second@nidus.example")).toMatchObject({
        setupPending: true,
        totpEnrolled: false,
        disabled: false,
      });
      await t.run(async (ctx) => {
        expect(await platformEmailDecision(ctx, "second@nidus.example")).toBeNull();
      });
      const second = listed.operators.find((row) => row.email === "second@nidus.example")!;
      await operator.mutation(api.platformConsole.revokeOperator, { operatorId: second.id });
      await t.run(async (ctx) => {
        expect(await platformEmailDecision(ctx, "second@nidus.example")).toMatch(/platform operator/i);
      });
      const log = await operator.query(api.platformConsole.auditLog, { action: "platform.operator" });
      expect(log.events.map((event) => event.action)).toEqual(
        expect.arrayContaining(["platform.operator_invited", "platform.operator_revoked"]),
      );
      expect(JSON.stringify(log)).not.toContain(invited.setupCode);
    });
  });

  test("rate limits operator password and totp attempts", async () => {
    await withEnv(async () => {
      openOperatorEnv();
      const t = convexTest(schema, modules);
      const operator = await readyOperator(t);
      const started = Date.now();
      let retryAt = 0;
      for (let index = 0; index < 5; index += 1) {
        const result = await t.mutation(internal.operatorSignIn.commitPassword, {
          email: OPERATOR,
          matched: false,
          clientIp: "203.0.113.10",
          nowMs: started + index,
        });
        expect(result.status).toBe("mismatch");
        retryAt = result.retryAt ?? retryAt;
      }
      expect(retryAt).toBeGreaterThan(started);
      const locked = await t.mutation(internal.operatorSignIn.commitPassword, {
        email: OPERATOR,
        matched: false,
        clientIp: "203.0.113.10",
        nowMs: started + 6,
      });
      expect(locked.status).toBe("locked");
      const during = await t.mutation(internal.operatorSignIn.commitPassword, {
        email: OPERATOR,
        matched: true,
        nowMs: retryAt - 1,
      });
      expect(during.status).toBe("locked");
      const stamps = await t.run(async (ctx) => {
        const row = await ctx.db
          .query("authAttemptWindows")
          .withIndex("by_key", (q) => q.eq("key", `operator-sign-in:email:${OPERATOR}`))
          .unique();
        return row?.failures.length ?? 0;
      });
      expect(stamps).toBe(5);

      const fresh = started + 20 * 60 * 1000;
      const allowed = await t.mutation(internal.operatorSignIn.commitPassword, {
        email: "missing@nidus.example",
        matched: false,
        nowMs: fresh,
      });
      expect(allowed.status).toBe("mismatch");
      await t.run(async (ctx) => {
        expect(await blockOperatorPasswordRoute(ctx, "/sign-in/email", OPERATOR)).toBe("Operator sign-in failed.");
        expect(await blockOperatorPasswordRoute(ctx, "/sign-up/email", OPERATOR)).toBeNull();
        expect(await blockOperatorPasswordRoute(ctx, "/sign-in/email", "ada@northwind.example")).toBeNull();
      });

      await t.mutation(internal.operatorSignIn.commitTotp, {
        email: OPERATOR,
        purpose: "verify",
        matched: false,
        nowMs: fresh,
      });
      for (let index = 0; index < 4; index += 1) {
        await t.mutation(internal.operatorSignIn.commitTotp, {
          email: OPERATOR,
          purpose: "verify",
          matched: false,
          nowMs: fresh + index + 1,
        });
      }
      const totpLocked = await t.mutation(internal.operatorSignIn.commitTotp, {
        email: OPERATOR,
        purpose: "verify",
        matched: true,
        nowMs: fresh + 10,
      });
      expect(totpLocked.status).toBe("locked");
      expect((await operator.query(api.platform.session, {})).state).toBe("ready");
      const locks = await t.run(async (ctx) =>
        ctx.db
          .query("auditEvents")
          .withIndex("by_action", (q) => q.eq("action", "platform.sign_in_locked"))
          .take(10),
      );
      expect(locks.length).toBeGreaterThan(0);
      expect(JSON.stringify(locks)).not.toContain("secret");
    });
  });
});
