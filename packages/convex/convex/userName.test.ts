/// <reference types="vite/client" />
import betterAuthTest from "@convex-dev/better-auth/test";
import { checkDisplayName } from "@itam/shared";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./auth.ts", "!./auth.config.ts", "!./convex.config.ts", "!./http.ts", "!./entra.ts"]);

const OPERATOR = "ops@nidus.example";
const OWNER_EMAIL = "ada@contoso.example";
const TENANT = "11111111-1111-1111-1111-111111111111";
const ADMIN_GROUP = "22222222-2222-2222-2222-222222222222";
const VIEWER_GROUP = "33333333-3333-3333-3333-333333333333";
const ENTRA_OID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ENV_KEYS = [
  "ITAM_LOCAL_DEV_BYPASS",
  "ITAM_PLATFORM_ADMIN_EMAIL",
  "ITAM_SIGNUP_ENABLED",
  "SITE_URL",
  "MICROSOFT_TENANT_ID",
  "ITAM_BOOTSTRAP_ADMIN_GROUP_ID",
] as const;

type T = ReturnType<typeof convexTest<typeof schema.tables>>;

async function withEnv(run: () => Promise<void>) {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) saved.set(key, process.env[key]);
  try {
    delete process.env.ITAM_LOCAL_DEV_BYPASS;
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

async function setupCompany(t: T, slug = "contoso", ownerEmail = OWNER_EMAIL) {
  await t.mutation(api.authz.ensureSystemRoles, {});
  const operator = await readyOperator(t);
  await operator.action(api.platformConsole.provisionTenant, {
    name: slug === "contoso" ? "Contoso" : `Company ${slug}`,
    slug,
    ownerName: "Ada Owner",
    ownerEmail,
  });
  const company = await t.run(async (ctx) => (await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", slug)).unique())!);
  const owner = await t.run(async (ctx) => (await ctx.db.get(company.ownerUserId!))!);
  // The provisioned owner starts on a temporary password; treat it as already changed.
  await t.run(async (ctx) => {
    const cred = await ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", owner._id)).unique();
    if (cred) await ctx.db.patch(cred._id, { mustChangePassword: false });
  });
  return { operator, company, owner };
}

async function createAuthUser(t: T, email: string, name: string) {
  const created = (await t.run(async (ctx) =>
    ctx.runMutation(components.betterAuth.adapter.create, {
      input: { model: "user", data: { name, email, emailVerified: true, createdAt: Date.now(), updatedAt: Date.now() } },
    }),
  )) as { _id: string };
  return created._id;
}

/** Binds a fresh Better Auth user to the company user and returns a signed-in client. */
async function signIn(t: T, userId: Id<"users">, email: string) {
  const baUserId = await createAuthUser(t, email, email);
  await t.mutation(internal.companyUsers.bindBetterAuthUser, { userId, betterAuthUserId: baUserId });
  return { baUserId, identity: t.withIdentity({ subject: baUserId, email }) };
}

async function authName(t: T, baUserId: string) {
  const found = (await t.run(async (ctx) =>
    ctx.runQuery(components.betterAuth.adapter.findOne, { model: "user", where: [{ field: "_id", value: baUserId }] }),
  )) as { name: string } | null;
  return found?.name ?? null;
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

async function userRow(t: T, userId: Id<"users">) {
  return await t.run(async (ctx) => (await ctx.db.get(userId))!);
}

async function auditsFor(t: T, entityId: string) {
  return await t.run(async (ctx) =>
    ctx.db.query("auditEvents").withIndex("by_entity", (q) => q.eq("entityTable", "users").eq("entityId", entityId)).collect(),
  );
}

describe("display name rules", () => {
  test("trims, allows 1–100 characters, and rejects control characters", () => {
    expect(checkDisplayName("  Ada Lovelace  ")).toEqual({ ok: true, name: "Ada Lovelace" });
    expect(checkDisplayName("A")).toEqual({ ok: true, name: "A" });
    expect(checkDisplayName("José Núñez 李")).toEqual({ ok: true, name: "José Núñez 李" });
    expect(checkDisplayName("x".repeat(100)).ok).toBe(true);
    expect(checkDisplayName("x".repeat(101)).ok).toBe(false);
    expect(checkDisplayName("   ").ok).toBe(false);
    expect(checkDisplayName("Ada\nAdmin").ok).toBe(false);
    expect(checkDisplayName("Ada\u0000").ok).toBe(false);
    expect(checkDisplayName("Ada\u202Enimda").ok).toBe(false);
  });
});

describe("changing your own name", () => {
  test("updates the Nidus user, the Better Auth user, and writes an audit event", async () => {
    await withEnv(async () => {
      const t = setup();
      const { owner } = await setupCompany(t);
      const { baUserId, identity } = await signIn(t, owner._id, OWNER_EMAIL);

      const result = await identity.mutation(api.profile.updateMyDisplayName, { displayName: "  Ada Lovelace " });
      expect(result).toEqual({ displayName: "Ada Lovelace", changed: true });

      const access = await identity.query(api.authz.getMyAccess, {});
      expect(access.user?.displayName).toBe("Ada Lovelace");
      expect(access.user?.customName).toBe(true);
      expect(await authName(t, baUserId)).toBe("Ada Lovelace");
      const people = await identity.query(api.companyUsers.listUsers, {});
      expect(people.users.find((row) => row.id === owner._id)?.displayName).toBe("Ada Lovelace");

      const audits = await auditsFor(t, owner._id);
      const event = audits.find((row) => row.action === "user.display_name_changed");
      expect(event?.actorUserId).toBe(owner._id);
      expect(JSON.parse(event!.beforeJson!)).toMatchObject({ displayName: "Ada Owner" });
      expect(JSON.parse(event!.afterJson!)).toMatchObject({ displayName: "Ada Lovelace" });

      // Same name again is a no-op with no extra audit.
      expect(await identity.mutation(api.profile.updateMyDisplayName, { displayName: "Ada Lovelace" })).toEqual({
        displayName: "Ada Lovelace",
        changed: false,
      });
      expect((await auditsFor(t, owner._id)).filter((row) => row.action === "user.display_name_changed")).toHaveLength(1);
    });
  });

  test("rejects invalid names and signed-out callers", async () => {
    await withEnv(async () => {
      const t = setup();
      const { owner } = await setupCompany(t);
      const { identity } = await signIn(t, owner._id, OWNER_EMAIL);
      for (const bad of ["", "   ", "x".repeat(101), "Ada\u0007", "Line\nbreak"]) {
        await expect(identity.mutation(api.profile.updateMyDisplayName, { displayName: bad })).rejects.toThrow();
      }
      await expect(identity.mutation(api.profile.updateMyDisplayName, { displayName: null })).rejects.toThrow(/directory name/);
      await expect(t.mutation(api.profile.updateMyDisplayName, { displayName: "Someone" })).rejects.toThrow(/Sign in required/);
      expect((await userRow(t, owner._id)).displayName).toBe("Ada Owner");
    });
  });

  test("a deactivated user cannot change their name", async () => {
    await withEnv(async () => {
      const t = setup();
      const { company } = await setupCompany(t);
      const viewerId = await addUser(t, company._id, "Vera Viewer", "vera@contoso.example", "viewer");
      const { identity } = await signIn(t, viewerId, "vera@contoso.example");
      await t.run(async (ctx) => ctx.db.patch(viewerId, { accountEnabled: false }));
      await expect(identity.mutation(api.profile.updateMyDisplayName, { displayName: "Vera V." })).rejects.toThrow();
    });
  });
});

describe("company admins renaming people", () => {
  test("an admin can rename someone in their company; a viewer cannot; other companies are not found", async () => {
    await withEnv(async () => {
      const t = setup();
      const { company, owner, operator } = await setupCompany(t);
      const { identity: admin } = await signIn(t, owner._id, OWNER_EMAIL);
      const viewerId = await addUser(t, company._id, "Vera Viewer", "vera@contoso.example", "viewer");
      const { baUserId: viewerAuth, identity: viewer } = await signIn(t, viewerId, "vera@contoso.example");

      await admin.mutation(api.companyUsers.setUserDisplayName, { userId: viewerId, displayName: "Vera Vance" });
      expect((await userRow(t, viewerId)).displayName).toBe("Vera Vance");
      expect(await authName(t, viewerAuth)).toBe("Vera Vance");
      const event = (await auditsFor(t, viewerId)).find((row) => row.action === "company_user.display_name_changed");
      expect(event?.actorUserId).toBe(owner._id);
      expect(event?.tenantId).toBe(company._id);

      await expect(
        viewer.mutation(api.companyUsers.setUserDisplayName, { userId: owner._id, displayName: "Hacked" }),
      ).rejects.toThrow(/Missing permission/);
      // Viewers can still rename themselves.
      await viewer.mutation(api.profile.updateMyDisplayName, { displayName: "Vera" });
      expect((await userRow(t, viewerId)).displayName).toBe("Vera");

      await operator.action(api.platformConsole.provisionTenant, {
        name: "Fabrikam",
        slug: "fabrikam",
        ownerName: "Fab Owner",
        ownerEmail: "fab@fabrikam.example",
      });
      const fabrikamOwner = await t.run(async (ctx) => {
        const row = await ctx.db.query("tenants").withIndex("by_slug", (q) => q.eq("slug", "fabrikam")).unique();
        return row!.ownerUserId!;
      });
      await expect(
        admin.mutation(api.companyUsers.setUserDisplayName, { userId: fabrikamOwner, displayName: "Nope" }),
      ).rejects.toThrow(/not found/);
    });
  });
});

describe("operators renaming people", () => {
  test("an operator renames a tenant user with an operator audit event; company users cannot call it", async () => {
    await withEnv(async () => {
      const t = setup();
      const { company, owner, operator } = await setupCompany(t);
      const { baUserId, identity } = await signIn(t, owner._id, OWNER_EMAIL);

      await operator.mutation(api.operatorTenantUsers.setTenantUserDisplayName, {
        slug: "contoso",
        userId: owner._id,
        displayName: "Ada King",
      });
      expect((await userRow(t, owner._id)).displayName).toBe("Ada King");
      expect(await authName(t, baUserId)).toBe("Ada King");
      const listed = await operator.query(api.operatorTenantUsers.listTenantUsers, { slug: "contoso" });
      expect(listed.users.find((row) => row.id === owner._id)).toMatchObject({ displayName: "Ada King", customName: true });
      const audit = await operator.query(api.operatorTenantUsers.tenantAudit, { slug: "contoso" });
      expect(audit.events.some((row) => row.action === "platform.tenant_user_display_name_changed")).toBe(true);
      const event = (await auditsFor(t, owner._id)).find((row) => row.action === "platform.tenant_user_display_name_changed");
      expect(event?.actorOperatorId).toBeDefined();
      expect(event?.tenantId).toBe(company._id);

      await expect(
        identity.mutation(api.operatorTenantUsers.setTenantUserDisplayName, { slug: "contoso", userId: owner._id, displayName: "X" }),
      ).rejects.toThrow();
      await expect(
        operator.mutation(api.operatorTenantUsers.setTenantUserDisplayName, { slug: "contoso", userId: owner._id, displayName: "\u0001" }),
      ).rejects.toThrow(/control characters/);
    });
  });

  test("an operator can change their own console name", async () => {
    await withEnv(async () => {
      const t = setup();
      const operator = await readyOperator(t);
      await operator.mutation(api.platformConsole.updateMyOperatorName, { displayName: " Jonathen C. " });
      const session = await operator.query(api.platform.session, {});
      expect(session).toMatchObject({ state: "ready", displayName: "Jonathen C." });
      const events = await t.run(async (ctx) =>
        ctx.db.query("auditEvents").withIndex("by_action", (q) => q.eq("action", "platform.operator_display_name_changed")).collect(),
      );
      expect(events).toHaveLength(1);
      await expect(operator.mutation(api.platformConsole.updateMyOperatorName, { displayName: "" })).rejects.toThrow();
    });
  });
});

describe("Entra directory sync and edited names", () => {
  async function syncEntra(t: T, baUserId: string, displayName: string, groupIds: string[]) {
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: baUserId,
      entraObjectId: ENTRA_OID,
      entraTenantId: TENANT,
      displayName,
      email: "eli@contoso.example",
      groupIds,
      source: "graph",
    });
    return await t.run(async (ctx) =>
      (await ctx.db.query("users").withIndex("by_entra_object_id", (q) => q.eq("entraObjectId", ENTRA_OID)).unique())!,
    );
  }

  test("sync fills the name until it is edited, then keeps the edit; going back follows the directory again", async () => {
    await withEnv(async () => {
      process.env.MICROSOFT_TENANT_ID = TENANT;
      process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
      const t = setup();
      await t.mutation(api.authz.ensureSystemRoles, {});
      const baUserId = await createAuthUser(t, "eli@contoso.example", "Eli Entra");
      const identity = t.withIdentity({ subject: baUserId, email: "eli@contoso.example", name: "Eli Entra" });

      let user = await syncEntra(t, baUserId, "Eli Entra", [ADMIN_GROUP]);
      expect(user.displayName).toBe("Eli Entra");
      expect(user.directoryDisplayName).toBe("Eli Entra");

      await identity.mutation(api.profile.updateMyDisplayName, { displayName: "Eli" });
      user = await syncEntra(t, baUserId, "Eli Entra (Contoso)", [ADMIN_GROUP]);
      expect(user.displayName).toBe("Eli");
      expect(user.directoryDisplayName).toBe("Eli Entra (Contoso)");

      // A failed refresh carries the token name; it must not undo the edit either.
      await t.mutation(internal.authz.recordDirectoryFailure, {
        betterAuthUserId: baUserId,
        displayName: "Eli Entra",
        message: "Graph was unavailable.",
        revoke: false,
      });
      expect((await userRow(t, user._id)).displayName).toBe("Eli");

      await identity.mutation(api.profile.updateMyDisplayName, { displayName: null });
      expect((await userRow(t, user._id)).displayName).toBe("Eli Entra (Contoso)");
      expect(await authName(t, baUserId)).toBe("Eli Entra (Contoso)");
      user = await syncEntra(t, baUserId, "Eli Directory", [ADMIN_GROUP]);
      expect(user.displayName).toBe("Eli Directory");
      expect(user.displayNameEditedAt).toBeUndefined();
    });
  });

  test("manual grants and group grants coexist; sync only replaces group grants", async () => {
    await withEnv(async () => {
      process.env.MICROSOFT_TENANT_ID = TENANT;
      process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
      const t = setup();
      await t.mutation(api.authz.ensureSystemRoles, {});
      const baUserId = await createAuthUser(t, "eli@contoso.example", "Eli Entra");
      const user = await syncEntra(t, baUserId, "Eli Entra", [ADMIN_GROUP]);
      const viewerRole = await t.run(async (ctx) => (await ctx.db.query("roles").withIndex("by_key", (q) => q.eq("key", "viewer")).unique())!);
      await t.run(async (ctx) =>
        ctx.db.insert("userRoleGrants", {
          tenantId: user.tenantId,
          userId: user._id,
          roleId: viewerRole._id,
          source: "direct",
          locationScope: "all",
          grantedAt: Date.now(),
        }),
      );
      const sources = async () =>
        (await t.run(async (ctx) => ctx.db.query("userRoleGrants").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()))
          .map((grant) => grant.source)
          .sort();
      expect(await sources()).toEqual(["direct", "entra_group"]);
      await syncEntra(t, baUserId, "Eli Entra", [ADMIN_GROUP]);
      expect(await sources()).toEqual(["direct", "entra_group"]);
      // Leaving the mapped group removes only the group grant.
      await syncEntra(t, baUserId, "Eli Entra", [VIEWER_GROUP]);
      expect(await sources()).toEqual(["direct"]);
    });
  });
});
