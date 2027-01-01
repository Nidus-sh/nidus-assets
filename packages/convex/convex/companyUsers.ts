import { DEMO_COMPANY_SLUG, LIST_CAP, MEMBERSHIP_REFRESH_MS, bytesToBase64Url, type RoleKey } from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requirePermission } from "./lib/access";
import { attemptLockedUntil, clearAttemptWindow, lockedUntilForKeys, noteAllowedFailure } from "./lib/attemptWindow";
import { writeAudit } from "./lib/audit";
import { continueRevokingSessions, deleteOneSession, revokeSessionsAfterCredentialChange } from "./lib/authCleanup";
import { companyBySlug } from "./lib/company";
import { changeUserDisplayName } from "./lib/displayName";
import { assertCanAddUser } from "./lib/billing";
import { normalizeClientIp } from "./lib/clientIp";
import { itamError } from "./lib/errors";
import { MAX_SCOPE_LOCATIONS, scopeRows } from "./lib/locationScope";
import { hashPassword, isStoredPasswordHash } from "./lib/password";
import { queueSecurityNotice } from "./lib/email/notices";
import { emailReady } from "./lib/email/send";
import { issueEmailToken } from "./lib/email/tokens";
import { seedSystemRoles } from "./lib/seed";
import { microsoftSignInEnabled, passwordSignInEnabled, ssoAddonEnabled, ssoConfigured } from "./lib/sso";
import { roleKey } from "./validators";

type Ctx = QueryCtx | MutationCtx;

export function normalizeCompanyEmail(email: string) {
  return email.trim().toLowerCase();
}
export function validCompanyEmail(email: string) {
  return email.includes("@") && email.length <= 120 && !/\s/.test(email) && Boolean(email.split("@")[1]?.includes("."));
}
function validatePassword(password: string, email: string) {
  if (password.length < 12 || password.length > 128) {
    throw itamError("BAD_REQUEST", "Password must be 12–128 characters.");
  }
  if (password.toLowerCase() === email.toLowerCase()) {
    throw itamError("BAD_REQUEST", "Choose a password that is not the email address.");
  }
}
async function roleByKey(ctx: Ctx, key: RoleKey) {
  const role = await ctx.db.query("roles").withIndex("by_key", (q) => q.eq("key", key)).unique();
  if (!role) throw itamError("MISCONFIGURED", "That role is not available.");
  return role;
}
async function rolesForUser(ctx: Ctx, userId: Id<"users">) {
  const grants = await ctx.db.query("userRoleGrants").withIndex("by_user", (q) => q.eq("userId", userId)).take(20);
  const roles: Array<{ key: RoleKey; source: string }> = [];
  for (const g of grants) {
    const role = await ctx.db.get(g.roleId);
    if (role && !role.isArchived) roles.push({ key: role.key, source: g.source });
  }
  return roles;
}
function pendingAuthId(companyId: string) {
  return `pending:${companyId}:${Date.now()}:${Math.floor(Math.random() * 1e9)}`;
}

/** The locations a person is limited to (#66); empty means every location. */
async function scopeSummary(ctx: Ctx, tenantId: Id<"tenants">, userId: Id<"users">) {
  const rows = await scopeRows(ctx, tenantId, userId);
  const locations = [];
  for (const row of rows) {
    const location = await ctx.db.get(row.locationId);
    if (location && location.tenantId === tenantId) {
      locations.push({ id: location._id, name: location.name, path: location.path, isArchived: location.isArchived });
    }
  }
  return locations.sort((left, right) => left.path.localeCompare(right.path));
}

/**
 * Limits a person to some locations and everything under them (#66). An empty
 * list removes the limit. Admins (`admin.access`) are never limited, so a
 * scope saved for one applies only if they lose the Admin role. Works for SSO
 * companies too: Entra group refreshes replace role grants, not this list.
 */
export const setLocationScope = mutation({
  args: { userId: v.id("users"), locationIds: v.array(v.id("locations")) },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const company = access.company;
    const target = await ctx.db.get(args.userId);
    if (!target || target.tenantId !== company._id || target.isArchived) {
      throw itamError("NOT_FOUND", "That person was not found.");
    }
    const wanted = [...new Set(args.locationIds)];
    if (wanted.length > MAX_SCOPE_LOCATIONS) {
      throw itamError("BAD_REQUEST", `Choose at most ${MAX_SCOPE_LOCATIONS} locations.`);
    }
    const paths: string[] = [];
    for (const locationId of wanted) {
      const location = await ctx.db.get(locationId);
      if (!location || location.tenantId !== company._id) {
        throw itamError("NOT_FOUND", "Location was not found.");
      }
      if (location.isArchived) {
        throw itamError("BAD_REQUEST", `${location.path} is archived.`);
      }
      paths.push(location.path);
    }
    const before = await scopeSummary(ctx, company._id, target._id);
    const existing = await scopeRows(ctx, company._id, target._id);
    for (const row of existing) {
      if (!wanted.includes(row.locationId)) await ctx.db.delete(row._id);
    }
    const kept = new Set(existing.map((row) => row.locationId));
    const now = Date.now();
    for (const locationId of wanted) {
      if (kept.has(locationId)) continue;
      await ctx.db.insert("userLocationScopes", {
        tenantId: company._id,
        userId: target._id,
        locationId,
        grantedByUserId: access.user._id,
        createdAt: now,
      });
    }
    const roles = await rolesForUser(ctx, target._id);
    await writeAudit(ctx, {
      tenantId: company._id,
      actorUserId: access.user._id,
      action: "admin.location_scope_set",
      entityTable: "users",
      entityId: target._id,
      beforeJson: JSON.stringify({ locations: before.map((row) => row.path) }),
      afterJson: JSON.stringify({ locations: paths.sort(), allLocations: wanted.length === 0 }),
    });
    return { userId: target._id, locationCount: wanted.length, admin: roles.some((role) => role.key === "admin") };
  },
});

export const signInOptions = query({
  args: { slug: v.string() },
  returns: v.object({
    found: v.boolean(),
    ssoAddonEnabled: v.boolean(),
    ssoConfigured: v.boolean(),
    microsoftEnabled: v.boolean(),
    passwordEnabled: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const company = await companyBySlug(ctx, args.slug);
    if (!company || company.status !== "active") {
      return { found: false, ssoAddonEnabled: false, ssoConfigured: false, microsoftEnabled: false, passwordEnabled: false };
    }
    return {
      found: true,
      ssoAddonEnabled: ssoAddonEnabled(company),
      ssoConfigured: ssoConfigured(company),
      microsoftEnabled: microsoftSignInEnabled(company),
      passwordEnabled: passwordSignInEnabled(company),
    };
  },
});

const USER_LIST_CAP = 500;

export const listUsers = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const company = access.company;
    const rows = await ctx.db
      .query("users")
      .withIndex("by_tenant_archived_and_lifecycle", (q) =>
        q.eq("tenantId", company._id).eq("isArchived", false),
      )
      .take(USER_LIST_CAP + 1);
    const users = [];
    for (const user of rows.slice(0, USER_LIST_CAP)) {
      users.push(await userRow(ctx, company, user));
    }
    return {
      users,
      capped: rows.length > USER_LIST_CAP,
      ...companySignInFlags(company),
    };
  },
});

/** One person for the admin user page, reachable past the list's first 50. */
export const getUser = query({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const company = access.company;
    const user = await ctx.db.get(args.userId);
    if (!user || user.tenantId !== company._id || user.isArchived) {
      throw itamError("NOT_FOUND", "That person was not found.");
    }
    return { user: await userRow(ctx, company, user), ...companySignInFlags(company) };
  },
});

function companySignInFlags(company: Doc<"tenants">) {
  return {
    ssoAddonEnabled: ssoAddonEnabled(company),
    ssoConfigured: ssoConfigured(company),
    passwordEnabled: passwordSignInEnabled(company),
    emailReady: emailReady(),
  };
}

async function userRow(ctx: Ctx, company: Doc<"tenants">, user: Doc<"users">) {
  const cred = await ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", user._id)).unique();
  return {
    id: user._id,
    displayName: user.displayName,
    email: user.email ?? null,
    lifecycle: user.lifecycle,
    accountEnabled: user.accountEnabled,
    isOwner: company.ownerUserId === user._id,
    hasPassword: Boolean(cred && !cred.disabledAt),
    invitePending: Boolean(cred && !cred.disabledAt && cred.invitePending),
    emailVerified: Boolean(cred && !cred.disabledAt && cred.emailVerifiedAt),
    fromDirectory: Boolean(user.entraObjectId),
    customName: user.displayNameEditedAt !== undefined,
    directoryDisplayName: user.directoryDisplayName ?? null,
    roles: await rolesForUser(ctx, user._id),
    locationScope: await scopeSummary(ctx, company._id, user._id),
  };
}

/**
 * Admin adds a password user. With `password` the admin sets it (and passes
 * it on); without it the person gets an emailed invite link and chooses
 * their own. Invite requires outbound email.
 */
export const createUser = mutation({
  args: { displayName: v.string(), email: v.string(), password: v.optional(v.string()), roleKey },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const company = access.company;
    if (!passwordSignInEnabled(company)) {
      throw itamError("FORBIDDEN", "This company uses Microsoft Entra SSO. Add people in Entra and map groups to roles instead.");
    }
    const displayName = args.displayName.trim();
    if (displayName.length < 2 || displayName.length > 80) throw itamError("BAD_REQUEST", "Display name must be 2–80 characters.");
    const email = normalizeCompanyEmail(args.email);
    if (!validCompanyEmail(email)) throw itamError("BAD_REQUEST", "Enter a valid email address.");
    const invite = args.password === undefined;
    if (invite && !emailReady()) {
      throw itamError("MISCONFIGURED", "Email is not set up on this deployment yet. Set a password instead.");
    }
    if (!invite) validatePassword(args.password as string, email);
    const existingCred = await ctx.db.query("companyCredentials").withIndex("by_company_and_email", (q) => q.eq("tenantId", company._id).eq("email", email)).unique();
    if (existingCred) throw itamError("BAD_REQUEST", "That email is already used in this company.");
    const tenantUsers = await ctx.db.query("users").withIndex("by_tenant", (q) => q.eq("tenantId", company._id)).take(LIST_CAP);
    if (tenantUsers.some((u) => !u.isArchived && (u.email ?? "").toLowerCase() === email)) {
      throw itamError("BAD_REQUEST", "That email is already used in this company.");
    }
    await assertCanAddUser(ctx, company._id);
    await seedSystemRoles(ctx);
    const role = await roleByKey(ctx, args.roleKey);
    const now = Date.now();
    const userId = await ctx.db.insert("users", {
      tenantId: company._id,
      betterAuthUserId: pendingAuthId(company._id),
      email,
      displayName,
      lifecycle: "active",
      accountEnabled: true,
      isArchived: false,
      // Direct grants need no directory sync, so access is settled at creation.
      lastMembershipSyncAt: now,
      createdAt: now,
      updatedAt: now,
    });
    // An invited account gets a random password nobody knows until the link sets a real one.
    const initialPassword = invite ? bytesToBase64Url(crypto.getRandomValues(new Uint8Array(24))) : (args.password as string);
    await ctx.db.insert("companyCredentials", {
      tenantId: company._id, userId, email, passwordHash: await hashPassword(initialPassword), passwordSetAt: now,
      ...(invite ? { invitePending: true } : {}),
      createdAt: now, updatedAt: now,
    });
    if (invite) {
      await issueEmailToken(ctx, { purpose: "company_invite", email, tenantId: company._id, userId, invitedBy: access.user.displayName });
    }
    await ctx.db.insert("userRoleGrants", {
      tenantId: company._id, userId, roleId: role._id, source: "direct", locationScope: "all", grantedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: company._id, actorUserId: access.user._id, action: "company_user.created",
      entityTable: "users", entityId: userId,
      afterJson: JSON.stringify({ email, displayName, roleKey: args.roleKey, invited: invite }),
    });
    return { userId, email, invited: invite };
  },
});

export const setUserRole = mutation({
  args: { userId: v.id("users"), roleKey },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const company = access.company;
    if (!passwordSignInEnabled(company)) {
      throw itamError("FORBIDDEN", "This company uses Microsoft Entra SSO. Roles come from Entra group mappings.");
    }
    const target = await ctx.db.get(args.userId);
    if (!target || target.tenantId !== company._id || target.isArchived) throw itamError("NOT_FOUND", "That person was not found.");
    if (company.ownerUserId === target._id && args.roleKey !== "admin") {
      throw itamError("BAD_REQUEST", "The company owner must keep the Admin role.");
    }
    await seedSystemRoles(ctx);
    const role = await roleByKey(ctx, args.roleKey);
    const grants = await ctx.db.query("userRoleGrants").withIndex("by_user", (q) => q.eq("userId", target._id)).take(20);
    for (const g of grants) {
      if (g.source === "direct") await ctx.db.delete(g._id);
    }
    const hasSame = grants.some((g) => g.source !== "direct" && g.roleId === role._id);
    if (!hasSame) {
      await ctx.db.insert("userRoleGrants", {
        tenantId: company._id, userId: target._id, roleId: role._id, source: "direct", locationScope: "all", grantedAt: Date.now(),
      });
    }
    await writeAudit(ctx, {
      tenantId: company._id, actorUserId: access.user._id, action: "company_user.role_assigned",
      entityTable: "users", entityId: target._id, afterJson: JSON.stringify({ roleKey: args.roleKey }),
    });
    return { userId: target._id, roleKey: args.roleKey };
  },
});

/**
 * Company admin renames a person in their own company. `displayName: null`
 * returns an Entra user to their directory name. Works for SSO companies too:
 * the name is Nidus-owned once edited, so directory sync keeps it.
 */
export const setUserDisplayName = mutation({
  args: { userId: v.id("users"), displayName: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const target = await ctx.db.get(args.userId);
    if (!target || target.tenantId !== access.company._id || target.isArchived) {
      throw itamError("NOT_FOUND", "That person was not found.");
    }
    const kind = target._id === access.user._id ? "self" : "admin";
    return await changeUserDisplayName(ctx, target, args.displayName, { kind, userId: access.user._id });
  },
});

export const resetUserPassword = mutation({
  args: { userId: v.id("users"), password: v.string() },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const company = access.company;
    if (!passwordSignInEnabled(company)) throw itamError("FORBIDDEN", "This company uses Microsoft Entra SSO.");
    const target = await ctx.db.get(args.userId);
    if (!target || target.tenantId !== company._id || target.isArchived) throw itamError("NOT_FOUND", "That person was not found.");
    const email = normalizeCompanyEmail(target.email ?? "");
    if (!validCompanyEmail(email)) throw itamError("BAD_REQUEST", "That person needs an email before a password can be set.");
    validatePassword(args.password, email);
    const now = Date.now();
    const hash = await hashPassword(args.password);
    if (!isStoredPasswordHash(hash)) throw itamError("BAD_REQUEST", "Password could not be saved.");
    const cred = await ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", target._id)).unique();
    if (cred) {
      // An admin reset is also the recovery path for a lost authenticator, so
      // it turns two-step verification off; the person can turn it on again.
      await ctx.db.patch(cred._id, {
        email, passwordHash: hash, passwordSetAt: now, disabledAt: undefined, updatedAt: now, invitePending: undefined,
        ...(cred.email !== email ? { emailVerifiedAt: undefined } : {}),
        totpSecret: undefined, totpEnrolledAt: undefined, recoveryCodeHashes: undefined,
      });
    } else {
      await ctx.db.insert("companyCredentials", { tenantId: company._id, userId: target._id, email, passwordHash: hash, passwordSetAt: now, createdAt: now, updatedAt: now });
    }
    await writeAudit(ctx, {
      tenantId: company._id, actorUserId: access.user._id, action: "company_user.password_reset",
      entityTable: "users", entityId: target._id,
      afterJson: JSON.stringify({ email, twoStepCleared: Boolean(cred?.totpEnrolledAt) }),
    });
    // The old password may be known to someone else: end every session.
    const revoked = await revokeSessionsAfterCredentialChange(ctx, {
      user: target, reason: "password_reset_by_admin", actorUserId: access.user._id,
    });
    await queueSecurityNotice(ctx, { to: email, event: "password_reset_by_admin", tenantId: company._id });
    return { userId: target._id, sessionsRevoked: revoked.revoked };
  },
});

// --- Internal sign-in exchange (called only by the Better Auth plugin) ---

function signInKeys(slug: string, email: string, clientIp: string | null) {
  const keys = [`company-sign-in:email:${slug}:${email}`];
  if (clientIp) keys.push(`company-sign-in:ip:${clientIp}`);
  return keys;
}
async function lockedFor(ctx: Ctx, keys: string[], now: number) {
  return await lockedUntilForKeys(ctx, keys, now);
}
async function credentialFor(ctx: Ctx, company: Doc<"tenants">, email: string) {
  const cred = await ctx.db.query("companyCredentials").withIndex("by_company_and_email", (q) => q.eq("tenantId", company._id).eq("email", email)).unique();
  if (!cred || cred.disabledAt) return null;
  const user = await ctx.db.get(cred.userId);
  if (!user || user.tenantId !== company._id || user.isArchived || !user.accountEnabled) return null;
  return { cred, user };
}

export const signInGate = internalQuery({
  args: { slug: v.string(), email: v.string(), clientIp: v.optional(v.string()), nowMs: v.optional(v.number()) },
  returns: v.object({ allowed: v.boolean(), retryAt: v.union(v.number(), v.null()) }),
  handler: async (ctx, args) => {
    const now = args.nowMs ?? Date.now();
    const slug = args.slug.trim().toLowerCase();
    const email = normalizeCompanyEmail(args.email);
    const retryAt = await lockedFor(ctx, signInKeys(slug, email, normalizeClientIp(args.clientIp)), now);
    return { allowed: retryAt === null, retryAt };
  },
});

export const signInMaterial = internalQuery({
  args: { slug: v.string(), email: v.string() },
  returns: v.object({
    ready: v.boolean(), betterAuthUserId: v.union(v.string(), v.null()), email: v.union(v.string(), v.null()),
    displayName: v.union(v.string(), v.null()), passwordHash: v.union(v.string(), v.null()), userId: v.union(v.id("users"), v.null()),
    /** True when this user turned on two-step verification: the password alone does not sign in. */
    secondFactor: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const empty = { ready: false, betterAuthUserId: null, email: null, displayName: null, passwordHash: null, userId: null, secondFactor: false };
    const company = await companyBySlug(ctx, args.slug);
    if (!company || company.status !== "active" || !passwordSignInEnabled(company)) return empty;
    const found = await credentialFor(ctx, company, normalizeCompanyEmail(args.email));
    if (!found) return empty;
    return { ready: true, betterAuthUserId: found.user.betterAuthUserId, email: found.cred.email, displayName: found.user.displayName, passwordHash: found.cred.passwordHash, userId: found.user._id, secondFactor: Boolean(found.cred.totpEnrolledAt && found.cred.totpSecret) };
  },
});

export const commitSignIn = internalMutation({
  args: {
    slug: v.string(), email: v.string(), clientIp: v.optional(v.string()), matched: v.boolean(), nowMs: v.optional(v.number()),
    /** Set when the plugin also checked an authenticator or recovery code. Audit only. */
    secondFactor: v.optional(v.union(v.literal("totp"), v.literal("recovery"))),
  },
  returns: v.object({
    status: v.union(v.literal("ok"), v.literal("mismatch"), v.literal("unavailable"), v.literal("locked")),
    betterAuthUserId: v.union(v.string(), v.null()), email: v.union(v.string(), v.null()),
    displayName: v.union(v.string(), v.null()), userId: v.union(v.id("users"), v.null()), retryAt: v.union(v.number(), v.null()),
    mustChangePassword: v.optional(v.boolean()),
  }),
  handler: async (ctx, args) => {
    const now = args.nowMs ?? Date.now();
    const slug = args.slug.trim().toLowerCase();
    const email = normalizeCompanyEmail(args.email);
    const keys = signInKeys(slug, email, normalizeClientIp(args.clientIp));
    const locked = await lockedFor(ctx, keys, now);
    if (locked) return { status: "locked" as const, betterAuthUserId: null, email: null, displayName: null, userId: null, retryAt: locked };
    const company = await companyBySlug(ctx, slug);
    if (!company || company.status !== "active" || !passwordSignInEnabled(company)) {
      return { status: "unavailable" as const, betterAuthUserId: null, email: null, displayName: null, userId: null, retryAt: null };
    }
    const found = await credentialFor(ctx, company, email);
    if (!found) {
      for (const k of keys) await noteAllowedFailure(ctx, k, now);
      return { status: "unavailable" as const, betterAuthUserId: null, email: null, displayName: null, userId: null, retryAt: null };
    }
    if (!args.matched) {
      let retryAt: number | null = null;
      let reachedTier = false;
      for (const k of keys) {
        const r = await noteAllowedFailure(ctx, k, now);
        if (r.until) retryAt = r.until;
        // Record only the account (email) key crossing a tier, so one lockout is one audit row.
        if (r.shouldAudit && k.includes(":email:")) reachedTier = true;
      }
      if (reachedTier) {
        await writeAudit(ctx, {
          tenantId: company._id, action: "auth.company_sign_in_locked",
          entityTable: "users", entityId: found.user._id,
          metadataJson: JSON.stringify({ step: "password", retryAt }),
        });
      }
      return { status: "mismatch" as const, betterAuthUserId: null, email: null, displayName: null, userId: null, retryAt };
    }
    for (const k of keys) await clearAttemptWindow(ctx, k);
    await ctx.db.patch(found.user._id, { lastMembershipSyncAt: now, lastSignInAt: now, membershipSyncError: undefined, updatedAt: now });
    await writeAudit(ctx, {
      tenantId: company._id, actorUserId: found.user._id, action: "auth.company_signed_in",
      entityTable: "users", entityId: found.user._id,
      metadataJson: JSON.stringify({ method: args.secondFactor ? `password+${args.secondFactor}` : "password" }),
    });
    return { status: "ok" as const, betterAuthUserId: found.user.betterAuthUserId, email: found.cred.email, displayName: found.user.displayName, userId: found.user._id, retryAt: null, mustChangePassword: found.cred.mustChangePassword === true };
  },
});

export const bindBetterAuthUser = internalMutation({
  args: { userId: v.id("users"), betterAuthUserId: v.string() },
  returns: v.object({ bound: v.boolean() }),
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    if (!user) return { bound: false };
    const clash = await ctx.db.query("users").withIndex("by_better_auth_user_id", (q) => q.eq("betterAuthUserId", args.betterAuthUserId)).unique();
    if (clash && clash._id !== user._id) throw itamError("BAD_REQUEST", "That sign-in already belongs to another company.");
    await ctx.db.patch(user._id, { betterAuthUserId: args.betterAuthUserId, updatedAt: Date.now() });
    return { bound: true };
  },
});

/** For entra.refreshMyAccess: password users keep their direct grants, no Graph call. */
export const passwordAccess = internalQuery({
  args: { betterAuthUserId: v.string() },
  returns: v.object({ isPasswordUser: v.boolean(), roleCount: v.number() }),
  handler: async (ctx, args) => {
    const user = await ctx.db.query("users").withIndex("by_better_auth_user_id", (q) => q.eq("betterAuthUserId", args.betterAuthUserId)).unique();
    if (!user || user.isArchived) return { isPasswordUser: false, roleCount: 0 };
    const company = await ctx.db.get(user.tenantId);
    if (!company) return { isPasswordUser: false, roleCount: 0 };
    const cred = await ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", user._id)).unique();
    const grants = await ctx.db.query("userRoleGrants").withIndex("by_user", (q) => q.eq("userId", user._id)).take(20);
    const hasDirect = grants.some((g) => g.source === "direct" || g.source === "signup_bootstrap");
    const isPasswordUser = Boolean(cred && !cred.disabledAt) || (hasDirect && !ssoAddonEnabled(company));
    return { isPasswordUser, roleCount: grants.length };
  },
});

export const touchPasswordAccess = internalMutation({
  args: { betterAuthUserId: v.string() },
  returns: v.object({ roleCount: v.number() }),
  handler: async (ctx, args) => {
    const user = await ctx.db.query("users").withIndex("by_better_auth_user_id", (q) => q.eq("betterAuthUserId", args.betterAuthUserId)).unique();
    if (!user) return { roleCount: 0 };
    const grants = await ctx.db.query("userRoleGrants").withIndex("by_user", (q) => q.eq("userId", user._id)).take(20);
    const company = await ctx.db.get(user.tenantId);
    const now = Date.now();
    const recentlySynced =
      user.lastMembershipSyncAt !== undefined &&
      now - user.lastMembershipSyncAt < MEMBERSHIP_REFRESH_MS &&
      user.membershipSyncError === undefined;
    if (company?.slug !== DEMO_COMPANY_SLUG && !recentlySynced) {
      await ctx.db.patch(user._id, {
        lastMembershipSyncAt: now,
        membershipSyncError: undefined,
        updatedAt: now,
      });
    }
    return { roleCount: grants.length };
  },
});

// --- Password change (called only by the Better Auth plugin) ---
// The plaintext passwords stay in the HTTP endpoint. These functions see a
// verify result and a new hash only (DECISIONS.md, Temporary owner passwords).

function passwordChangeKey(userId: Id<"users">) {
  return `company-password-change:${userId}`;
}
async function credentialForSession(ctx: Ctx, betterAuthUserId: string) {
  const user = await ctx.db.query("users").withIndex("by_better_auth_user_id", (q) => q.eq("betterAuthUserId", betterAuthUserId)).unique();
  if (!user || user.isArchived || !user.accountEnabled) return null;
  const company = await ctx.db.get(user.tenantId);
  if (!company || company.status !== "active" || !passwordSignInEnabled(company)) return null;
  const cred = await ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", user._id)).unique();
  if (!cred || cred.disabledAt) return null;
  return { user, company, cred };
}

export const passwordChangeMaterial = internalQuery({
  args: { betterAuthUserId: v.string(), nowMs: v.optional(v.number()) },
  returns: v.object({
    ready: v.boolean(),
    email: v.union(v.string(), v.null()),
    passwordHash: v.union(v.string(), v.null()),
    retryAt: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    const found = await credentialForSession(ctx, args.betterAuthUserId);
    if (!found) return { ready: false, email: null, passwordHash: null, retryAt: null };
    const retryAt = await attemptLockedUntil(ctx, passwordChangeKey(found.user._id), args.nowMs ?? Date.now());
    if (retryAt) return { ready: false, email: null, passwordHash: null, retryAt };
    return { ready: true, email: found.cred.email, passwordHash: found.cred.passwordHash, retryAt: null };
  },
});

export const commitPasswordChange = internalMutation({
  args: {
    betterAuthUserId: v.string(),
    matched: v.boolean(),
    /** The hash that was verified, so a concurrent reset is not overwritten. */
    expectedPasswordHash: v.string(),
    newPasswordHash: v.optional(v.string()),
    nowMs: v.optional(v.number()),
    /** The session making the change. It is retired after a grace period; every other session ends now. */
    currentSessionId: v.optional(v.string()),
  },
  returns: v.object({
    status: v.union(v.literal("ok"), v.literal("mismatch"), v.literal("unavailable"), v.literal("locked"), v.literal("stale")),
    retryAt: v.union(v.number(), v.null()),
    sessionsRevoked: v.optional(v.number()),
  }),
  handler: async (ctx, args) => {
    const now = args.nowMs ?? Date.now();
    const found = await credentialForSession(ctx, args.betterAuthUserId);
    if (!found) return { status: "unavailable" as const, retryAt: null };
    const key = passwordChangeKey(found.user._id);
    const locked = await attemptLockedUntil(ctx, key, now);
    if (locked) return { status: "locked" as const, retryAt: locked };
    if (!args.matched) {
      const noted = await noteAllowedFailure(ctx, key, now);
      return { status: "mismatch" as const, retryAt: noted.until ?? null };
    }
    if (found.cred.passwordHash !== args.expectedPasswordHash) {
      return { status: "stale" as const, retryAt: null };
    }
    if (!args.newPasswordHash || !isStoredPasswordHash(args.newPasswordHash)) {
      throw itamError("BAD_REQUEST", "Password could not be saved.");
    }
    const wasTemporary = found.cred.mustChangePassword === true;
    // The flag clears only here, after the current password verified and the
    // new hash is stored.
    await ctx.db.patch(found.cred._id, {
      passwordHash: args.newPasswordHash,
      passwordSetAt: now,
      mustChangePassword: undefined,
      updatedAt: now,
    });
    await clearAttemptWindow(ctx, key);
    await writeAudit(ctx, {
      tenantId: found.company._id,
      actorUserId: found.user._id,
      action: "auth.company_password_changed",
      entityTable: "users",
      entityId: found.user._id,
      metadataJson: JSON.stringify({ wasTemporary }),
    });
    const revoked = await revokeSessionsAfterCredentialChange(ctx, {
      user: found.user,
      reason: "password_changed",
      actorUserId: found.user._id,
      ...(args.currentSessionId ? { keepSessionId: args.currentSessionId } : {}),
    });
    if (!wasTemporary) {
      await queueSecurityNotice(ctx, { to: found.cred.email, event: "password_changed", tenantId: found.company._id });
    }
    return { status: "ok" as const, retryAt: null, sessionsRevoked: revoked.revoked };
  },
});

/** Follow-up pass when a user had more sessions than one mutation deletes. */
export const continueSessionRevocation = internalMutation({
  args: { betterAuthUserId: v.string(), exceptSessionId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const done = await continueRevokingSessions(ctx, args.betterAuthUserId, args.exceptSessionId);
    if (!done) {
      await ctx.scheduler.runAfter(0, internal.companyUsers.continueSessionRevocation, args);
    }
    return { done };
  },
});

/** Ends the session that changed the password, once its device has moved to the new one. */
export const retireSession = internalMutation({
  args: { betterAuthUserId: v.string(), sessionId: v.string() },
  handler: async (ctx, args) => {
    await deleteOneSession(ctx, args.betterAuthUserId, args.sessionId);
    return null;
  },
});
