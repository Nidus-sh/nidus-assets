/// <reference types="vite/client" />
import betterAuthTest from "@convex-dev/better-auth/test";
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { totpCode } from "./lib/totp";
import schema from "./schema";
import { TENANT_DATA_TABLES } from "./tenantLifecycle";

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

function setup() {
  const t = convexTest(schema, modules);
  betterAuthTest.register(t);
  return t;
}

async function readyOperator(t: T) {
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Jonathen", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Jonathen", sessionId: "sess-op-1" });
  await operator.mutation(api.platform.linkSession, {});
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  await operator.mutation(api.platform.confirmTotp, { code: await totpCode(started.secret, Date.now()) });
  return operator;
}

async function provision(operator: Awaited<ReturnType<typeof readyOperator>>, slug: string, ownerEmail: string) {
  return await operator.action(api.platformConsole.provisionTenant, {
    name: slug === "contoso" ? "Contoso" : `Company ${slug}`,
    slug,
    ownerName: "Ada Owner",
    ownerEmail,
  });
}

async function setupContoso(t: T) {
  await t.mutation(api.authz.ensureSystemRoles, {});
  const operator = await readyOperator(t);
  await provision(operator, "contoso", OWNER_EMAIL);
  const company = await t.run(async (ctx) => (await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "contoso")).unique())!);
  return { operator, company };
}

/** Creates a Better Auth user plus one live session, and binds it to the company user. */
async function signIn(t: T, userId: Id<"users">, email: string) {
  const baUser = (await t.run(async (ctx) =>
    ctx.runMutation(components.betterAuth.adapter.create, {
      input: { model: "user", data: { name: email, email, emailVerified: true, createdAt: Date.now(), updatedAt: Date.now() } },
    }),
  )) as { _id: string };
  await t.run(async (ctx) =>
    ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: "session",
        data: { userId: baUser._id, token: `tok-${baUser._id}`, expiresAt: Date.now() + 3_600_000, createdAt: Date.now(), updatedAt: Date.now() },
      },
    }),
  );
  await t.mutation(internal.companyUsers.bindBetterAuthUser, { userId, betterAuthUserId: baUser._id });
  return { baUserId: baUser._id, identity: t.withIdentity({ subject: baUser._id, email }) };
}

async function sessionCount(t: T, baUserId: string) {
  const result = (await t.run(async (ctx) =>
    ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "session",
      where: [{ field: "userId", operator: "eq", value: baUserId }],
      paginationOpts: { numItems: 50, cursor: null },
    }),
  )) as { page: unknown[] };
  return result.page.length;
}

async function authUserExists(t: T, baUserId: string) {
  const found = await t.run(async (ctx) =>
    ctx.runQuery(components.betterAuth.adapter.findOne, { model: "user", where: [{ field: "_id", value: baUserId }] }),
  );
  return found !== null;
}

async function ownerOf(t: T, tenantId: Id<"tenants">) {
  return await t.run(async (ctx) => {
    const company = await ctx.db.get(tenantId);
    return (await ctx.db.get(company!.ownerUserId!))!;
  });
}

async function addUser(t: T, tenantId: Id<"tenants">, name: string, email: string, roleKey: "admin" | "viewer") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", {
      tenantId,
      betterAuthUserId: `pending:${tenantId}:${name}`,
      email,
      displayName: name,
      lifecycle: "active",
      accountEnabled: true,
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });
    const role = await ctx.db.query("roles").withIndex("by_key", (q) => q.eq("key", roleKey)).unique();
    await ctx.db.insert("userRoleGrants", { tenantId, userId, roleId: role!._id, source: "direct", locationScope: "all", grantedAt: now });
    return userId;
  });
}

async function drainScheduler(t: T) {
  vi.useFakeTimers();
  await t.finishAllScheduledFunctions(() => {
    vi.runAllTimers();
  });
  vi.useRealTimers();
}

describe("operator tenant controls: access", () => {
  test("company users and signed-out callers cannot use any operator control", async () => {
    await withEnv(async () => {
      const t = setup();
      const { company } = await setupContoso(t);
      const owner = await ownerOf(t, company._id);
      const { identity } = await signIn(t, owner._id, OWNER_EMAIL);
      for (const caller of [t, identity]) {
        await expect(caller.query(api.operatorTenantUsers.listTenantUsers, { slug: "contoso" })).rejects.toThrow();
        await expect(caller.query(api.operatorTenantUsers.tenantAudit, { slug: "contoso" })).rejects.toThrow();
        await expect(caller.query(api.tenantLifecycle.tenantExists, { slug: "contoso" })).rejects.toThrow();
        await expect(
          caller.mutation(api.operatorTenantUsers.setTenantUserRole, { slug: "contoso", userId: owner._id, roleKey: "viewer" }),
        ).rejects.toThrow();
        await expect(
          caller.mutation(api.operatorTenantUsers.setTenantUserActive, { slug: "contoso", userId: owner._id, active: false }),
        ).rejects.toThrow();
        await expect(caller.mutation(api.tenantLifecycle.archiveTenant, { slug: "contoso" })).rejects.toThrow();
        await expect(caller.mutation(api.tenantLifecycle.releaseSubdomain, { slug: "contoso" })).rejects.toThrow();
        await expect(caller.mutation(api.tenantLifecycle.restoreTenant, { slug: "contoso" })).rejects.toThrow();
        await expect(
          caller.mutation(api.tenantLifecycle.deleteTenantPermanently, { slug: "contoso", confirmSlug: "contoso" }),
        ).rejects.toThrow();
      }
      const after = await t.run(async (ctx) => ctx.db.get(company._id));
      expect(after?.status).toBe("active");
    });
  });
});

describe("operator tenant controls: users", () => {
  test("lists users with roles, owner flag, and sign-in method", async () => {
    await withEnv(async () => {
      const t = setup();
      const { operator, company } = await setupContoso(t);
      await addUser(t, company._id, "Bob Viewer", "bob@contoso.example", "viewer");
      const { users } = await operator.query(api.operatorTenantUsers.listTenantUsers, { slug: "contoso" });
      expect(users).toHaveLength(2);
      expect(users[0]).toMatchObject({ email: OWNER_EMAIL, isOwner: true, accountEnabled: true, signInMethods: ["password"] });
      expect(users[0]!.roles.map((role) => role.key)).toContain("admin");
      expect(users[1]).toMatchObject({ email: "bob@contoso.example", isOwner: false, neverSignedIn: true });
      expect(users[1]!.roles).toEqual([{ key: "viewer", source: "direct" }]);
    });
  });

  test("changes roles, protects the owner and the last admin, and audits each change", async () => {
    await withEnv(async () => {
      const t = setup();
      const { operator, company } = await setupContoso(t);
      const owner = await ownerOf(t, company._id);
      const bob = await addUser(t, company._id, "Bob", "bob@contoso.example", "viewer");

      await expect(
        operator.mutation(api.operatorTenantUsers.setTenantUserRole, { slug: "contoso", userId: owner._id, roleKey: "viewer" }),
      ).rejects.toThrow(/owner must keep the Admin role/);
      await expect(
        operator.mutation(api.operatorTenantUsers.setTenantUserActive, { slug: "contoso", userId: owner._id, active: false }),
      ).rejects.toThrow(/owner cannot be deactivated/);

      await operator.mutation(api.operatorTenantUsers.setTenantUserRole, { slug: "contoso", userId: bob, roleKey: "manager" });
      let list = await operator.query(api.operatorTenantUsers.listTenantUsers, { slug: "contoso" });
      expect(list.users.find((user) => user.id === bob)!.roles).toEqual([{ key: "manager", source: "direct" }]);

      // Safe owner transfer: promote, transfer, then the old owner can step down.
      await operator.mutation(api.operatorTenantUsers.setTenantUserRole, { slug: "contoso", userId: bob, roleKey: "admin" });
      await operator.mutation(api.platformConsole.transferOwner, { slug: "contoso", userId: bob });
      await operator.mutation(api.operatorTenantUsers.setTenantUserRole, { slug: "contoso", userId: owner._id, roleKey: "viewer" });
      await expect(
        operator.mutation(api.operatorTenantUsers.setTenantUserRole, { slug: "contoso", userId: bob, roleKey: "tech" }),
      ).rejects.toThrow(/owner must keep the Admin role/);

      // Last active admin, even without an owner set.
      await t.run(async (ctx) => ctx.db.patch(company._id, { ownerUserId: undefined }));
      await expect(
        operator.mutation(api.operatorTenantUsers.setTenantUserRole, { slug: "contoso", userId: bob, roleKey: "none" }),
      ).rejects.toThrow(/last active Admin/);
      await expect(
        operator.mutation(api.operatorTenantUsers.setTenantUserActive, { slug: "contoso", userId: bob, active: false }),
      ).rejects.toThrow(/last active Admin/);

      const { events } = await operator.query(api.operatorTenantUsers.tenantAudit, { slug: "contoso" });
      const actions = events.map((event) => event.action);
      expect(actions.filter((action) => action === "platform.user_role_changed")).toHaveLength(3);
      expect(actions).toContain("platform.owner_transferred");
      const rows = await t.run(async (ctx) => ctx.db.query("auditEvents").withIndex("by_action", (q) => q.eq("action", "platform.user_role_changed")).collect());
      expect(rows.every((row) => row.actorOperatorId && row.tenantId === company._id)).toBe(true);
      list = await operator.query(api.operatorTenantUsers.listTenantUsers, { slug: "contoso" });
      expect(list.users.find((user) => user.id === owner._id)!.roles).toEqual([{ key: "viewer", source: "direct" }]);
    });
  });

  test("deactivate ends sessions and access; reactivate restores access", async () => {
    await withEnv(async () => {
      const t = setup();
      const { operator, company } = await setupContoso(t);
      const bob = await addUser(t, company._id, "Bob", "bob@contoso.example", "viewer");
      await t.run(async (ctx) => ctx.db.patch(bob, { lastMembershipSyncAt: Date.now() }));
      const { baUserId, identity } = await signIn(t, bob, "bob@contoso.example");
      expect((await identity.query(api.authz.getMyAccess, {})).status).toBe("allowed");
      expect(await sessionCount(t, baUserId)).toBe(1);

      await operator.mutation(api.operatorTenantUsers.setTenantUserActive, { slug: "contoso", userId: bob, active: false });
      expect(await sessionCount(t, baUserId)).toBe(0);
      expect((await identity.query(api.authz.getMyAccess, {})).permissions).toEqual([]);
      const listed = await operator.query(api.operatorTenantUsers.listTenantUsers, { slug: "contoso" });
      expect(listed.users.find((user) => user.id === bob)!.accountEnabled).toBe(false);

      await operator.mutation(api.operatorTenantUsers.setTenantUserActive, { slug: "contoso", userId: bob, active: true });
      expect((await identity.query(api.authz.getMyAccess, {})).status).toBe("allowed");
      const { events } = await operator.query(api.operatorTenantUsers.tenantAudit, { slug: "contoso" });
      expect(events.map((event) => event.action)).toEqual(
        expect.arrayContaining(["platform.user_deactivated", "platform.user_reactivated"]),
      );
    });
  });
});

describe("operator tenant controls: archive and restore", () => {
  test("archive blocks sign-in, hides the tenant by default, and restore undoes it", async () => {
    await withEnv(async () => {
      const t = setup();
      const { operator, company } = await setupContoso(t);
      const owner = await ownerOf(t, company._id);
      const { baUserId, identity } = await signIn(t, owner._id, OWNER_EMAIL);

      await operator.mutation(api.platform.setCompanyStatus, { slug: "contoso", status: "suspended" });
      await operator.mutation(api.tenantLifecycle.archiveTenant, { slug: "contoso" });
      await drainScheduler(t);

      const archived = await t.run(async (ctx) => ctx.db.get(company._id));
      expect(archived).toMatchObject({ status: "archived", slug: "contoso", archivedFromStatus: "suspended" });
      expect(await sessionCount(t, baUserId)).toBe(0);
      const access = await identity.query(api.authz.getMyAccess, {});
      expect(access).toMatchObject({ status: "denied", company: null });
      expect((await t.query(api.companyUsers.signInOptions, { slug: "contoso" })).found).toBe(false);
      await expect(operator.mutation(api.platform.setCompanyStatus, { slug: "contoso", status: "active" })).rejects.toThrow(/archived/);
      await expect(operator.mutation(api.tenantLifecycle.archiveTenant, { slug: "contoso" })).rejects.toThrow(/already archived/);

      const current = await operator.query(api.platformConsole.listTenants, {});
      expect(current.companies.map((row) => row.slug)).not.toContain("contoso");
      expect(current.archivedCount).toBe(1);
      const onlyArchived = await operator.query(api.platformConsole.listTenants, { lifecycle: "archived" });
      expect(onlyArchived.companies.map((row) => [row.slug, row.stage])).toEqual([["contoso", "archived"]]);
      // Data is kept.
      const users = await t.run(async (ctx) => ctx.db.query("users").withIndex("by_tenant", (q) => q.eq("tenantId", company._id)).collect());
      expect(users).toHaveLength(1);

      await operator.mutation(api.tenantLifecycle.restoreTenant, { slug: "contoso" });
      const restored = await t.run(async (ctx) => ctx.db.get(company._id));
      expect(restored).toMatchObject({ status: "suspended", slug: "contoso" });
      expect(restored?.archivedAt).toBeUndefined();
      const { events } = await operator.query(api.operatorTenantUsers.tenantAudit, { slug: "contoso" });
      expect(events.map((event) => event.action)).toEqual(expect.arrayContaining(["platform.company_archived", "platform.company_restored"]));
    });
  });

  test("a released subdomain can be reused; restore then needs a new subdomain", async () => {
    await withEnv(async () => {
      const t = setup();
      const { operator, company } = await setupContoso(t);
      await t.run(async (ctx) =>
        ctx.db.insert("authAttemptWindows", { key: `company-sign-in:email:contoso:${OWNER_EMAIL}`, failures: [Date.now()], updatedAt: Date.now() }),
      );
      const archived = await operator.mutation(api.tenantLifecycle.archiveTenant, { slug: "contoso", releaseSlug: true });
      expect(archived.slug).toBe(`released.${company._id}`);
      const row = await t.run(async (ctx) => ctx.db.get(company._id));
      expect(row).toMatchObject({ originalSlug: "contoso", slug: `released.${company._id}` });
      expect(row?.slugReleasedAt).toBeTypeOf("number");
      const windows = await t.run(async (ctx) => ctx.db.query("authAttemptWindows").collect());
      expect(windows.filter((window) => window.key.includes(":contoso:"))).toHaveLength(0);
      expect((await t.query(api.signup.check, { slug: "contoso" })).status).toBe("available");

      await provision(operator, "contoso", "new-owner@fabrikam.example");
      await expect(
        operator.mutation(api.tenantLifecycle.restoreTenant, { slug: archived.slug }),
      ).rejects.toThrow(/now belongs to another company/);
      await expect(
        operator.mutation(api.tenantLifecycle.restoreTenant, { slug: archived.slug, newSlug: "www" }),
      ).rejects.toThrow(/reserved/);
      const restored = await operator.mutation(api.tenantLifecycle.restoreTenant, { slug: archived.slug, newSlug: "contoso-old" });
      expect(restored).toEqual({ slug: "contoso-old", status: "active" });
      const after = await t.run(async (ctx) => ctx.db.get(company._id));
      expect(after).toMatchObject({ slug: "contoso-old", status: "active" });
      expect(after?.originalSlug).toBeUndefined();
    });
  });
});

/** Tables that hold a company id but are cleaned up some other way, with the reason. */
const NOT_A_DELETE_STEP: Record<string, string> = {};

function hasTenantField(validator: unknown): boolean {
  const node = validator as { kind?: string; fields?: Record<string, unknown>; members?: unknown[] };
  if (node.kind === "object") return Boolean(node.fields && "tenantId" in node.fields);
  if (node.kind === "union") return (node.members ?? []).some(hasTenantField);
  return false;
}

describe("operator tenant controls: deletion covers the schema", () => {
  test("every table with a tenantId is a deletion step, unless it is listed with a reason", () => {
    const tenantTables = Object.entries(schema.tables)
      .filter(([, table]) => hasTenantField(table.validator))
      .map(([name]) => name);
    expect(tenantTables.length).toBeGreaterThan(80);
    const missing = tenantTables.filter((name) => !TENANT_DATA_TABLES.includes(name) && !(name in NOT_A_DELETE_STEP));
    expect(missing).toEqual([]);
    expect(TENANT_DATA_TABLES.filter((name) => !tenantTables.includes(name))).toEqual([]);
    expect(new Set(TENANT_DATA_TABLES).size).toBe(TENANT_DATA_TABLES.length);
  });
});

describe("operator tenant controls: permanent delete", () => {
  test("deletes every row of the company, its storage, and Better Auth users, then frees the slug", async () => {
    await withEnv(async () => {
      const t = setup();
      const { operator, company } = await setupContoso(t);
      const owner = await ownerOf(t, company._id);
      const { baUserId } = await signIn(t, owner._id, OWNER_EMAIL);
      const bob = await addUser(t, company._id, "Bob", "bob@contoso.example", "viewer");
      // Another company must be untouched.
      await provision(operator, "fabrikam", "f@fabrikam.example");
      const storageId = await t.run(async (ctx) => {
        const id = await ctx.storage.store(new Blob(["receipt"]));
        await ctx.db.insert("attachments", {
          tenantId: company._id, ownerTable: "assets", ownerId: "x", storageId: id, kind: "document",
          fileName: "r.pdf", contentType: "application/pdf", createdByUserId: bob, createdAt: Date.now(),
        });
        await ctx.db.insert("locations", {
          tenantId: company._id, name: "HQ", kind: "office", path: "HQ", isArchived: false, createdAt: Date.now(), updatedAt: Date.now(),
        });
        const logo = await ctx.storage.store(new Blob(["logo"]));
        await ctx.db.patch(company._id, { logoStorageId: logo });
        // Rows from tables the deletion used to miss.
        const now = Date.now();
        await ctx.db.insert("companyBilling", {
          tenantId: company._id, plan: "business", interval: "month", addons: [], status: "active", createdAt: now, updatedAt: now,
        });
        await ctx.db.insert("apiKeys", {
          tenantId: company._id, name: "CI", prefix: "nk_1", keyHash: "hash", scopes: ["assets:read"], createdByUserId: bob, createdAt: now,
        });
        await ctx.db.insert("pushDevices", {
          tenantId: company._id, userId: bob, token: "apns-token", environment: "production", createdAt: now, lastSeenAt: now,
        });
        await ctx.db.insert("emailTokens", {
          purpose: "company_invite", tokenHash: "invite-hash", email: "new@contoso.example", tenantId: company._id, expiresAt: now + 1000, createdAt: now,
        });
        const personId = await ctx.db.insert("directoryPeople", {
          tenantId: company._id, entraObjectId: "obj-1", displayName: "Cara", accountEnabled: true, userType: "Member",
          status: "active", excluded: false, lastSyncedAt: now, directoryValues: {}, overrides: {}, createdAt: now, updatedAt: now,
        });
        const checklistId = await ctx.db.insert("lifecycleChecklists", {
          tenantId: company._id, kind: "offboarding", personId, personName: "Cara", status: "open", trigger: "manual", startedAt: now,
        });
        await ctx.db.insert("lifecycleTasks", { tenantId: company._id, checklistId, order: 0, kind: "manual", title: "Collect badge" });
        return id;
      });
      // A feature request both companies voted for stays, with one vote fewer.
      const fabrikamCompany = await t.run(async (ctx) => (await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "fabrikam")).unique())!);
      const fabrikamOwner = await ownerOf(t, fabrikamCompany._id);
      const requestId = await t.run(async (ctx) => {
        const now = Date.now();
        const id = await ctx.db.insert("featureRequests", {
          title: "Kits", description: "Hand out sets", searchText: "kits", status: "open", voteCount: 2,
          createdByTenantId: fabrikamCompany._id, createdByUserId: fabrikamOwner._id, createdAt: now, updatedAt: now, lastVotedAt: now,
        });
        await ctx.db.insert("featureRequestVotes", { requestId: id, tenantId: fabrikamCompany._id, userId: fabrikamOwner._id, createdAt: now });
        await ctx.db.insert("featureRequestVotes", { requestId: id, tenantId: company._id, userId: bob, createdAt: now });
        return id;
      });

      await expect(
        operator.mutation(api.tenantLifecycle.deleteTenantPermanently, { slug: "contoso", confirmSlug: "contoso" }),
      ).rejects.toThrow(/Archive this company/);
      await operator.mutation(api.tenantLifecycle.archiveTenant, { slug: "contoso" });
      await expect(
        operator.mutation(api.tenantLifecycle.deleteTenantPermanently, { slug: "contoso", confirmSlug: "contos" }),
      ).rejects.toThrow(/to confirm deletion/);
      await operator.mutation(api.tenantLifecycle.deleteTenantPermanently, { slug: "contoso", confirmSlug: "contoso" });
      await expect(operator.mutation(api.tenantLifecycle.restoreTenant, { slug: `released.${company._id}` })).rejects.toThrow(/being deleted/);
      await drainScheduler(t);

      const leftovers = await t.run(async (ctx) => {
        const found: string[] = [];
        for (const table of Object.keys(schema.tables) as Array<keyof typeof schema.tables>) {
          const rows = await ctx.db.query(table).collect();
          for (const row of rows as Array<Record<string, unknown>>) {
            if (row._id === company._id || row.tenantId === company._id || row.userId === owner._id || row.userId === bob) {
              found.push(`${table}:${String(row._id)}`);
            }
          }
        }
        return found;
      });
      expect(leftovers).toEqual([]);
      expect(await operator.query(api.tenantLifecycle.tenantExists, { slug: `released.${company._id}` })).toBe(false);
      expect(await t.run(async (ctx) => ctx.storage.getUrl(storageId))).toBeNull();
      expect(await authUserExists(t, baUserId)).toBe(false);
      expect(await sessionCount(t, baUserId)).toBe(0);

      expect((await t.run(async (ctx) => ctx.db.get(requestId)))?.voteCount).toBe(1);
      const fabrikam = await operator.query(api.platformConsole.companyDetail, { slug: "fabrikam" });
      expect(fabrikam.userCount).toBe(1);
      const lifecycleAudit = await t.run(async (ctx) =>
        ctx.db.query("auditEvents").withIndex("by_entity", (q) => q.eq("entityTable", "tenants").eq("entityId", company._id)).collect(),
      );
      expect(lifecycleAudit.map((row) => row.action).sort()).toEqual(["platform.company_deleted", "platform.company_deletion_started"]);

      // Re-running a finished batch is a no-op, and the slug is free again.
      await t.mutation(internal.tenantLifecycle.deleteBatch, { tenantId: company._id });
      expect((await t.query(api.signup.check, { slug: "contoso" })).status).toBe("available");
      await provision(operator, "contoso", OWNER_EMAIL);
      const reused = await operator.query(api.platformConsole.companyDetail, { slug: "contoso" });
      expect(reused.id).not.toBe(company._id);
      expect(reused.userCount).toBe(1);
    });
  });
});
