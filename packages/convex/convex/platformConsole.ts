import { LOCAL_PREVIEW_SLUG, bytesToBase64Url } from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { action, internalMutation, mutation, query } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { revokeSessionsAfterCredentialChange } from "./lib/authCleanup";
import { emailReady } from "./lib/email/send";
import { emailOutbound } from "./lib/notifyMode";
import { issueEmailToken } from "./lib/email/tokens";
import { appleIsLive, companyEntitlements, loadBillingRow, playIsLive, stripeIsLive, syncSsoMirror } from "./lib/billing";
import { requireDisplayName, writeBetterAuthName } from "./lib/displayName";
import { itamError } from "./lib/errors";
import { logoFileRef } from "./lib/company";
import { storedFileUrl } from "./lib/files";
import { saveCompanyEntraSettings } from "./lib/entraSave";
import { entraRowForCompany, parseEntraRow, redactClientSecret } from "./lib/entraSettings";
import { hashPassword, isStoredPasswordHash } from "./lib/password";
import { provisionCompany } from "./lib/provisionCompany";
import { passwordSignInEnabled, ssoAddonEnabled as ssoEnabledFor } from "./lib/sso";
import { generateTemporaryPassword } from "./lib/tempPassword";
import { sendTemporaryPasswordEmail, type TempPasswordDelivery } from "./lib/tempPasswordEmail";
import { normalizeCompanyEmail, validCompanyEmail } from "./companyUsers";
import { loadCompanyOverride, publicCompanyUrl, signupPolicy } from "./lib/tenets";
import { companyBySlugUnsafe, requireReadyOperator } from "./platform";
import { revokeOperatorSessionFactors } from "./lib/platformAuth";
import { addonKey, billingInterval, planKey } from "./validators";

const COMPANY_SCAN = 200;
const GLOBAL_SCAN = 500;
const PAGE_MAX = 50;

type DbCtx = QueryCtx | MutationCtx;
type Stage = "active" | "suspended" | "pending" | "preview" | "archived" | "deleting";

function stageOf(company: Doc<"tenants">, userCount: number): Stage {
  if (company.slug === LOCAL_PREVIEW_SLUG) {
    return "preview";
  }
  if (company.deletionStartedAt) {
    return "deleting";
  }
  if (company.status === "archived") {
    return "archived";
  }
  if (company.status === "suspended") {
    return "suspended";
  }
  if (userCount === 0) {
    return "pending";
  }
  return "active";
}

async function usage(ctx: DbCtx, tenantId: Id<"tenants">) {
  const users = await ctx.db
    .query("users")
    .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
    .take(GLOBAL_SCAN);
  const assets = await ctx.db
    .query("assets")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(GLOBAL_SCAN);
  return {
    userCount: users.filter((user) => !user.isArchived).length,
    userCountCapped: users.length >= GLOBAL_SCAN,
    assetCount: assets.length,
    assetCountCapped: assets.length >= GLOBAL_SCAN,
  };
}

function routable(company: Doc<"tenants">) {
  return company.slug !== LOCAL_PREVIEW_SLUG && !company.slugReleasedAt;
}

async function companyOrThrow(ctx: DbCtx, slug: string) {
  const company = await companyBySlugUnsafe(ctx, slug);
  if (!company) {
    throw itamError("NOT_FOUND", "Company was not found.");
  }
  return company;
}

function rejectPreview(company: Doc<"tenants">) {
  if (company.slug === LOCAL_PREVIEW_SLUG) {
    throw itamError("BAD_REQUEST", "The localhost preview company is not managed here.");
  }
}

async function hasAdminRole(ctx: DbCtx, userId: Id<"users">) {
  const grants = await ctx.db
    .query("userRoleGrants")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(20);
  for (const grant of grants) {
    if (grant.userId !== userId) {
      continue;
    }
    const role = await ctx.db.get(grant.roleId);
    if (role && !role.isArchived && role.key === "admin") {
      return true;
    }
  }
  return false;
}

function safeSummary(value: string | undefined) {
  if (!value) {
    return null;
  }
  const lower = value.toLowerCase();
  if (lower.includes("secret") || lower.includes("password") || lower.includes("totp") || lower.includes("hash")) {
    return null;
  }
  return value.length > 500 ? `${value.slice(0, 500)}…` : value;
}

function dayKey(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

export const overview = query({
  args: {},
  handler: async (ctx) => {
    await requireReadyOperator(ctx);
    const companies = await ctx.db.query("tenants").take(COMPANY_SCAN);
    const counted = [];
    for (const company of companies) {
      const counts = await usage(ctx, company._id);
      counted.push({ company, ...counts, stage: stageOf(company, counts.userCount) });
    }
    const customers = counted.filter((row) => row.stage !== "preview");
    const users = await ctx.db.query("users").take(GLOBAL_SCAN);
    const assets = await ctx.db.query("assets").take(GLOBAL_SCAN);
    const recentSignups = [...customers]
      .sort((left, right) => right.company.createdAt - left.company.createdAt)
      .slice(0, 8)
      .map((row) => ({
        slug: row.company.slug,
        name: row.company.name,
        stage: row.stage,
        createdAt: row.company.createdAt,
      }));
    const today = Date.now();
    const days = Array.from({ length: 7 }, (_, index) => dayKey(today - (6 - index) * 24 * 60 * 60 * 1000));
    const signupsByDay = days.map((day) => ({
      day,
      count: customers.filter((row) => dayKey(row.company.createdAt) === day).length,
    }));
    const audits = await ctx.db.query("auditEvents").withIndex("by_created").order("desc").take(80);
    const recentAudits = [];
    for (const event of audits) {
      if (!event.actorOperatorId) {
        continue;
      }
      const operator = await ctx.db.get(event.actorOperatorId);
      recentAudits.push({
        id: event._id,
        action: event.action,
        createdAt: event.createdAt,
        actor: operator?.displayName ?? "Operator",
        entityTable: event.entityTable,
      });
      if (recentAudits.length >= 8) {
        break;
      }
    }
    return {
      counts: {
        active: customers.filter((row) => row.stage === "active").length,
        suspended: customers.filter((row) => row.stage === "suspended").length,
        pending: customers.filter((row) => row.stage === "pending").length,
        archived: customers.filter((row) => row.stage === "archived" || row.stage === "deleting").length,
        users: users.filter((user) => !user.isArchived).length,
        usersCapped: users.length >= GLOBAL_SCAN,
        assets: assets.filter((asset) => !asset.isArchived).length,
        assetsCapped: assets.length >= GLOBAL_SCAN,
        companiesCapped: companies.length >= COMPANY_SCAN,
      },
      signupsByDay,
      recentSignups,
      recentAudits,
    };
  },
});

const EMAIL_HEALTH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const EMAIL_HEALTH_SCAN = 1000;

/**
 * Outbound email health for the operator overview: whether the provider is
 * configured, what the last 7 days of `emailLog` look like, and the latest
 * failures. Recipients and bodies are not returned.
 */
export const emailHealth = query({
  args: {},
  returns: v.object({
    configured: v.boolean(),
    ready: v.boolean(),
    sent: v.number(),
    failed: v.number(),
    notConfigured: v.number(),
    capped: v.boolean(),
    lastSentAt: v.union(v.number(), v.null()),
    recentFailures: v.array(
      v.object({ id: v.id("emailLog"), category: v.string(), reason: v.string(), createdAt: v.number(), companySlug: v.union(v.string(), v.null()) }),
    ),
  }),
  handler: async (ctx) => {
    await requireReadyOperator(ctx);
    const since = Date.now() - EMAIL_HEALTH_WINDOW_MS;
    const rows = await ctx.db
      .query("emailLog")
      .withIndex("by_created", (q) => q.gte("createdAt", since))
      .order("desc")
      .take(EMAIL_HEALTH_SCAN);
    const failures = rows.filter((row) => row.status === "failed").slice(0, 6);
    const recentFailures = [];
    for (const row of failures) {
      const company = row.tenantId ? await ctx.db.get(row.tenantId) : null;
      recentFailures.push({
        id: row._id,
        category: row.category,
        reason: row.reason ?? "failed",
        createdAt: row.createdAt,
        companySlug: company?.slug ?? null,
      });
    }
    return {
      configured: emailOutbound().configured,
      ready: emailReady(),
      sent: rows.filter((row) => row.status === "sent").length,
      failed: rows.filter((row) => row.status === "failed").length,
      notConfigured: rows.filter((row) => row.status === "skipped" && row.reason === "not_configured").length,
      capped: rows.length >= EMAIL_HEALTH_SCAN,
      lastSentAt: rows.find((row) => row.status === "sent")?.createdAt ?? null,
      recentFailures,
    };
  },
});

export const listTenants = query({
  args: {
    search: v.optional(v.string()),
    sort: v.optional(
      v.union(v.literal("name"), v.literal("slug"), v.literal("created"), v.literal("status")),
    ),
    direction: v.optional(v.union(v.literal("asc"), v.literal("desc"))),
    page: v.optional(v.number()),
    pageSize: v.optional(v.number()),
    /** "current" (default) hides archived tenants; "archived" shows only them. */
    lifecycle: v.optional(v.union(v.literal("current"), v.literal("archived"), v.literal("all"))),
  },
  handler: async (ctx, args) => {
    await requireReadyOperator(ctx);
    const policy = await signupPolicy(ctx);
    const companies = await ctx.db.query("tenants").take(COMPANY_SCAN);
    const search = args.search?.trim().toLowerCase() ?? "";
    const lifecycle = args.lifecycle ?? "current";
    const rows = [];
    let archivedCount = 0;
    for (const company of companies) {
      const archived = company.status === "archived";
      if (archived) {
        archivedCount += 1;
      }
      if ((lifecycle === "current" && archived) || (lifecycle === "archived" && !archived)) {
        continue;
      }
      const counts = await usage(ctx, company._id);
      const haystack = [company.name, company.slug, company.originalSlug ?? "", company.brandName, company.primaryContactEmail ?? ""]
        .join(" ")
        .toLowerCase();
      if (search && !haystack.includes(search)) {
        continue;
      }
      rows.push({
        id: company._id,
        slug: company.slug,
        name: company.name,
        brandName: company.brandName,
        status: company.status,
        stage: stageOf(company, counts.userCount),
        plan: (await loadBillingRow(ctx, company._id))?.plan ?? null,
        primaryColor: company.primaryColor,
        accentColor: company.accentColor,
        createdAt: company.createdAt,
        url: routable(company) ? publicCompanyUrl(company.slug, policy.apexDomain) : null,
        originalSlug: company.originalSlug ?? null,
        slugReleased: Boolean(company.slugReleasedAt),
        archivedAt: company.archivedAt ?? null,
        ...counts,
      });
    }
    const sort = args.sort ?? "created";
    const direction = args.direction ?? "desc";
    rows.sort((left, right) => {
      const value =
        sort === "name"
          ? left.name.localeCompare(right.name)
          : sort === "slug"
            ? left.slug.localeCompare(right.slug)
            : sort === "status"
              ? left.stage.localeCompare(right.stage)
              : left.createdAt - right.createdAt;
      return direction === "asc" ? value : -value;
    });
    const pageSize = Math.min(PAGE_MAX, Math.max(1, Math.floor(args.pageSize ?? 20)));
    const page = Math.max(1, Math.floor(args.page ?? 1));
    const start = (page - 1) * pageSize;
    return {
      companies: rows.slice(start, start + pageSize),
      total: rows.length,
      page,
      pageSize,
      archivedCount,
      capped: companies.length >= COMPANY_SCAN,
    };
  },
});

export const companyDetail = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    await requireReadyOperator(ctx);
    const company = await companyOrThrow(ctx, args.slug);
    const policy = await signupPolicy(ctx);
    const counts = await usage(ctx, company._id);
    const owner = company.ownerUserId ? await ctx.db.get(company.ownerUserId) : null;
    const activeOwner = Boolean(owner && !owner.isArchived && owner.accountEnabled && owner.tenantId === company._id);
    const entraRow = await entraRowForCompany(ctx, company._id);
    const entra = entraPublic(entraRow);
    const recovery = await ctx.db
      .query("ownerRecovery")
      .withIndex("by_company", (q) => q.eq("tenantId", company._id))
      .unique();
    const users = await ctx.db
      .query("users")
      .withIndex("by_tenant", (q) => q.eq("tenantId", company._id))
      .take(50);
    const admins = [];
    for (const user of users) {
      if (user.isArchived || !user.accountEnabled) {
        continue;
      }
      if (await hasAdminRole(ctx, user._id)) {
        admins.push({
          id: user._id,
          displayName: user.displayName,
          email: user.email ?? null,
          isOwner: user._id === company.ownerUserId,
        });
      }
    }
    const override = await loadCompanyOverride(ctx, company._id);
    const logoUrl = await storedFileUrl(ctx, logoFileRef(company));
    const entitlements = await companyEntitlements(ctx, company);
    return {
      id: company._id,
      slug: company.slug,
      name: company.name,
      brandName: company.brandName,
      status: company.status,
      stage: stageOf(company, counts.userCount),
      plan: entitlements.plan,
      legacyTerms: entitlements.legacy,
      userLimit: entitlements.userCap,
      assetLimit: entitlements.assetCap,
      primaryColor: company.primaryColor,
      accentColor: company.accentColor,
      logoUrl,
      logoBackgroundColor: company.logoBackgroundColor ?? null,
      createdAt: company.createdAt,
      updatedAt: company.updatedAt,
      url: routable(company) ? publicCompanyUrl(company.slug, policy.apexDomain) : null,
      lifecycle: {
        archivedAt: company.archivedAt ?? null,
        archivedFromStatus: company.archivedFromStatus ?? null,
        originalSlug: company.originalSlug ?? null,
        slugReleasedAt: company.slugReleasedAt ?? null,
        deletionStartedAt: company.deletionStartedAt ?? null,
        deletionTable: company.deletionTable ?? null,
        deletionDeletedRows: company.deletionDeletedRows ?? 0,
      },
      primaryContactName: company.primaryContactName ?? null,
      primaryContactEmail: company.primaryContactEmail ?? null,
      entraDirectoryId: company.entraDirectoryId ?? null,
      ssoAddonEnabled: ssoEnabledFor(company),
      entra,
      owner: activeOwner && owner
        ? { id: owner._id, displayName: owner.displayName, email: owner.email ?? null }
        : null,
      recovery: {
        enrolled: Boolean(recovery && !recovery.disabledAt && recovery.totpEnrolled && recovery.passwordHash),
        passwordSet: Boolean(recovery?.passwordHash && !recovery.disabledAt),
        totpEnrolled: Boolean(recovery?.totpEnrolled && !recovery.disabledAt),
      },
      admins,
      hasTenetOverride: override !== null,
      ...counts,
    };
  },
});

type TempPasswordResult =
  | { delivery: "email"; reason: null; temporaryPassword: null; ownerEmail: string }
  | {
      delivery: "shown";
      reason: "email_not_configured" | "email_failed" | "dry_run";
      temporaryPassword: string;
      ownerEmail: string;
    };

function tempPasswordResult(sent: TempPasswordDelivery, ownerEmail: string, password: string): TempPasswordResult {
  if (sent.delivery === "email") {
    return { delivery: "email", reason: null, temporaryPassword: null, ownerEmail };
  }
  return { delivery: "shown", reason: sent.reason, temporaryPassword: password, ownerEmail };
}

/**
 * Operator provisioning. No Entra fields: SSO is a separate paid add-on set
 * up later from the tenant page. The owner gets a generated temporary
 * password that must be changed at first sign-in. The plaintext exists only
 * inside this action: mutations receive the hash, and the return value
 * (not logged by Convex) carries it once when email is not configured.
 */
export const provisionTenant = action({
  args: {
    name: v.string(),
    slug: v.string(),
    ownerName: v.string(),
    ownerEmail: v.string(),
    /** Starting plan (#97). Omitted leaves a legacy company with no billing row. */
    plan: v.optional(planKey),
    interval: v.optional(billingInterval),
    addons: v.optional(v.array(addonKey)),
    /** Null or omitted starts the plan active; a time starts a trial ending then. */
    trialEndsAt: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args): Promise<TempPasswordResult & { slug: string; url: string | null }> => {
    if (emailReady()) {
      // Invite link: the owner chooses their own password and nobody ever
      // sees a temporary one. Falls back to a temporary password below if
      // the email does not go out.
      const unusable = await hashPassword(bytesToBase64Url(crypto.getRandomValues(new Uint8Array(24))));
      const invited: { slug: string; url: string; companyName: string; ownerUserId: Id<"users">; ownerEmail: string; inviteTokenId: Id<"emailTokens"> | null } =
        await ctx.runMutation(internal.platformConsole.provisionTenantWithHash, { ...args, ownerPasswordHash: unusable, invite: true });
      const delivered = invited.inviteTokenId
        ? await ctx.runAction(internal.emails.deliverToken, { tokenId: invited.inviteTokenId })
        : { status: "gone" as const };
      if (delivered.status === "sent") {
        await ctx.runMutation(internal.platformConsole.recordTempPasswordDelivery, {
          slug: invited.slug,
          userId: invited.ownerUserId,
          delivery: "email",
        });
        return { slug: invited.slug, url: invited.url, delivery: "email", reason: null, temporaryPassword: null, ownerEmail: invited.ownerEmail };
      }
      const fallback = generateTemporaryPassword();
      await ctx.runMutation(internal.platformConsole.setOwnerTempPassword, { slug: invited.slug, passwordHash: await hashPassword(fallback) });
      await ctx.runMutation(internal.platformConsole.recordTempPasswordDelivery, {
        slug: invited.slug,
        userId: invited.ownerUserId,
        delivery: "shown",
        reason: "email_failed",
      });
      return { slug: invited.slug, url: invited.url, delivery: "shown", reason: "email_failed", temporaryPassword: fallback, ownerEmail: invited.ownerEmail };
    }
    const temporaryPassword = generateTemporaryPassword();
    const ownerPasswordHash = await hashPassword(temporaryPassword);
    const created: { slug: string; url: string; companyName: string; ownerUserId: Id<"users">; ownerEmail: string } =
      await ctx.runMutation(internal.platformConsole.provisionTenantWithHash, { ...args, ownerPasswordHash });
    const sent = await sendTemporaryPasswordEmail({
      to: created.ownerEmail,
      companyName: created.companyName,
      signInUrl: created.url,
      slug: created.slug,
      password: temporaryPassword,
      reason: "provisioned",
    });
    await ctx.runMutation(internal.platformConsole.recordTempPasswordDelivery, {
      slug: created.slug,
      userId: created.ownerUserId,
      delivery: sent.delivery,
      ...(sent.delivery === "shown" ? { reason: sent.reason } : {}),
    });
    return { slug: created.slug, url: created.url, ...tempPasswordResult(sent, created.ownerEmail, temporaryPassword) };
  },
});

export const provisionTenantWithHash = internalMutation({
  args: {
    name: v.string(),
    slug: v.string(),
    ownerName: v.string(),
    ownerEmail: v.string(),
    ownerPasswordHash: v.string(),
    /** Email the owner an invite link instead of a temporary password. */
    invite: v.optional(v.boolean()),
    /** Starting plan (#97). Omitted leaves a legacy company with no billing row. */
    plan: v.optional(planKey),
    interval: v.optional(billingInterval),
    addons: v.optional(v.array(addonKey)),
    /** Null or omitted starts the plan active; a time starts a trial ending then. */
    trialEndsAt: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const invite = args.invite === true;
    const ownerEmail = normalizeCompanyEmail(args.ownerEmail);
    if (!validCompanyEmail(ownerEmail)) {
      throw itamError("BAD_REQUEST", "Owner email is not valid.");
    }
    const ownerName = args.ownerName.trim();
    if (ownerName.length < 2 || ownerName.length > 80) {
      throw itamError("BAD_REQUEST", "Owner name must be 2–80 characters.");
    }
    const policy = await signupPolicy(ctx);
    const created = await provisionCompany(
      ctx,
      {
        name: args.name,
        slug: args.slug,
        ssoAddonEnabled: false,
        ownerPasswordHash: args.ownerPasswordHash,
        mustChangePassword: !invite,
        primaryContactName: ownerName,
        primaryContactEmail: ownerEmail,
        ...(args.plan
          ? {
              billing: {
                plan: args.plan,
                interval: args.interval ?? "month",
                addons: args.addons ?? [],
                trialEndsAt: args.trialEndsAt ?? null,
              },
            }
          : {}),
      },
      { apexDomain: policy.apexDomain, actorOperatorId: operator._id },
    );
    if (!created.ownerUserId) {
      throw itamError("MISCONFIGURED", "The owner sign-in was not created.");
    }
    await writeAudit(ctx, {
      tenantId: created.companyId,
      actorOperatorId: operator._id,
      action: invite ? "platform.owner_invite_issued" : "platform.owner_temp_password_issued",
      entityTable: "users",
      entityId: created.ownerUserId,
      // Never the password or its hash.
      metadataJson: JSON.stringify({ context: "provisioned", mustChangePassword: !invite }),
    });
    let inviteTokenId: Id<"emailTokens"> | null = null;
    if (invite) {
      const ownerId = created.ownerUserId;
      const cred = await ctx.db.query("companyCredentials").withIndex("by_user", (q) => q.eq("userId", ownerId)).unique();
      if (cred) await ctx.db.patch(cred._id, { invitePending: true });
      inviteTokenId = await issueEmailToken(ctx, {
        purpose: "company_invite",
        email: ownerEmail,
        tenantId: created.companyId,
        userId: ownerId,
        invitedBy: operator.displayName,
        schedule: false,
      });
    }
    return {
      slug: created.slug,
      url: created.url,
      companyName: args.name.trim(),
      ownerUserId: created.ownerUserId,
      ownerEmail,
      inviteTokenId,
    };
  },
});

/** Operator only. Issues a new temporary owner password, shown once or emailed. */
export const resetOwnerTempPassword = action({
  args: { slug: v.string() },
  handler: async (ctx, args): Promise<TempPasswordResult & { slug: string }> => {
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);
    const target: { slug: string; url: string | null; companyName: string; ownerUserId: Id<"users">; ownerEmail: string } =
      await ctx.runMutation(internal.platformConsole.setOwnerTempPassword, { slug: args.slug, passwordHash });
    const sent = await sendTemporaryPasswordEmail({
      to: target.ownerEmail,
      companyName: target.companyName,
      signInUrl: target.url,
      slug: target.slug,
      password: temporaryPassword,
      reason: "reset",
    });
    await ctx.runMutation(internal.platformConsole.recordTempPasswordDelivery, {
      slug: target.slug,
      userId: target.ownerUserId,
      delivery: sent.delivery,
      ...(sent.delivery === "shown" ? { reason: sent.reason } : {}),
    });
    return { slug: target.slug, ...tempPasswordResult(sent, target.ownerEmail, temporaryPassword) };
  },
});

export const setOwnerTempPassword = internalMutation({
  args: { slug: v.string(), passwordHash: v.string() },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const company = await companyOrThrow(ctx, args.slug);
    rejectPreview(company);
    if (!passwordSignInEnabled(company)) {
      throw itamError(
        "BAD_REQUEST",
        "This company signs in with Microsoft Entra SSO, so a password would not work. Use Reset owner recovery instead.",
      );
    }
    if (!isStoredPasswordHash(args.passwordHash)) {
      throw itamError("BAD_REQUEST", "Password could not be saved.");
    }
    const owner = company.ownerUserId ? await ctx.db.get(company.ownerUserId) : null;
    if (!owner || owner.tenantId !== company._id || owner.isArchived || !owner.accountEnabled) {
      throw itamError("BAD_REQUEST", "This company has no active owner. Transfer ownership first.");
    }
    const email = normalizeCompanyEmail(owner.email ?? "");
    if (!validCompanyEmail(email)) {
      throw itamError("BAD_REQUEST", "The owner has no valid email address.");
    }
    const now = Date.now();
    const clash = await ctx.db
      .query("companyCredentials")
      .withIndex("by_company_and_email", (q) => q.eq("tenantId", company._id).eq("email", email))
      .unique();
    if (clash && clash.userId !== owner._id) {
      throw itamError("BAD_REQUEST", "Another person in this company already signs in with the owner's email.");
    }
    const cred = await ctx.db
      .query("companyCredentials")
      .withIndex("by_user", (q) => q.eq("userId", owner._id))
      .unique();
    const fields = {
      email,
      passwordHash: args.passwordHash,
      passwordSetAt: now,
      mustChangePassword: true,
      invitePending: undefined,
      disabledAt: undefined,
      updatedAt: now,
    };
    if (cred) {
      await ctx.db.patch(cred._id, fields);
    } else {
      await ctx.db.insert("companyCredentials", {
        tenantId: company._id,
        userId: owner._id,
        email,
        passwordHash: args.passwordHash,
        passwordSetAt: now,
        mustChangePassword: true,
        createdAt: now,
        updatedAt: now,
      });
    }
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: "platform.owner_temp_password_issued",
      entityTable: "users",
      entityId: owner._id,
      metadataJson: JSON.stringify({ context: "reset", mustChangePassword: true }),
    });
    // Whoever holds the owner's old sessions must sign in again with the new password.
    await revokeSessionsAfterCredentialChange(ctx, {
      user: owner, reason: "temp_password_issued", actorOperatorId: operator._id,
    });
    const policy = await signupPolicy(ctx);
    return {
      slug: company.slug,
      url: publicCompanyUrl(company.slug, policy.apexDomain),
      companyName: company.name,
      ownerUserId: owner._id,
      ownerEmail: email,
    };
  },
});

export const recordTempPasswordDelivery = internalMutation({
  args: {
    slug: v.string(),
    userId: v.id("users"),
    delivery: v.union(v.literal("email"), v.literal("shown")),
    reason: v.optional(
      v.union(v.literal("email_not_configured"), v.literal("email_failed"), v.literal("dry_run")),
    ),
  },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const company = await companyOrThrow(ctx, args.slug);
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: "platform.owner_temp_password_delivery",
      entityTable: "users",
      entityId: args.userId,
      metadataJson: JSON.stringify({ delivery: args.delivery, ...(args.reason ? { reason: args.reason } : {}) }),
    });
    return null;
  },
});

/**
 * Operator "Set up SSO" dialog. Turns on the paid Entra SSO add-on and saves
 * the company's Entra app. Same validation as the company admin Entra page.
 * The client secret is a function argument here, as it already is on the
 * admin page: it is an app credential, not a person's password.
 */
export const configureSso = mutation({
  args: {
    slug: v.string(),
    entraDirectoryId: v.string(),
    clientId: v.string(),
    clientSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const company = await companyOrThrow(ctx, args.slug);
    rejectPreview(company);
    await ensureSsoEntitlement(ctx, company, operator._id);
    const saved = await saveCompanyEntraSettings(
      ctx,
      company,
      {
        tenantId: args.entraDirectoryId,
        clientId: args.clientId,
        ...(args.clientSecret ? { clientSecret: args.clientSecret } : {}),
      },
      { actorOperatorId: operator._id },
    );
    return {
      slug: company.slug,
      ssoAddonEnabled: true,
      clientSecretConfigured: saved.clientSecretConfigured,
      clientSecretLast4: saved.clientSecretLast4,
    };
  },
});

/**
 * "Turn on SSO" for a company on a plan without it adds the Entra add-on to
 * its subscription (#97), so the console keeps one step. A legacy company
 * keeps the old behavior: the Entra save stamps its standalone flag.
 */
async function ensureSsoEntitlement(ctx: MutationCtx, company: Doc<"tenants">, operatorId: Id<"platformOperators">) {
  const row = await loadBillingRow(ctx, company._id);
  if (!row || (await companyEntitlements(ctx, company)).has.sso) return;
  const now = Date.now();
  if (stripeIsLive(row) || appleIsLive(row) || playIsLive(row)) {
    // External payers overwrite `row.addons` on webhook/reconcile, so record a permanent operator grant instead.
    const grantId = await ctx.db.insert("billingGrants", {
      tenantId: company._id,
      kind: "addon",
      addon: "entra",
      reason: "Operator configured SSO",
      grantedByOperatorId: operatorId,
      grantedAt: now,
    });
    await syncSsoMirror(ctx, company._id, now);
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operatorId,
      action: "platform.billing_grant_added",
      entityTable: "billingGrants",
      entityId: grantId,
      afterJson: JSON.stringify({ kind: "addon", addon: "entra", slug: company.slug, reason: "sso_setup" }),
    });
    return;
  }
  const addons = [...new Set([...row.addons, "entra" as const])];
  await ctx.db.patch(row._id, { addons, updatedByOperatorId: operatorId, updatedAt: now });
  await syncSsoMirror(ctx, company._id, now);
  await writeAudit(ctx, {
    tenantId: company._id,
    actorOperatorId: operatorId,
    action: "platform.billing_updated",
    entityTable: "companyBilling",
    entityId: row._id,
    beforeJson: JSON.stringify({ addons: row.addons }),
    afterJson: JSON.stringify({ addons, slug: company.slug, reason: "sso_setup" }),
  });
}

export const resetOwnerRecovery = mutation({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const company = await companyOrThrow(ctx, args.slug);
    rejectPreview(company);
    const row = await ctx.db
      .query("ownerRecovery")
      .withIndex("by_company", (q) => q.eq("tenantId", company._id))
      .unique();
    const now = Date.now();
    if (!row) {
      return { reset: false as const, notified: false as const };
    }
    await ctx.db.patch(row._id, {
      passwordHash: undefined,
      passwordSetAt: undefined,
      totpSecret: undefined,
      totpLastCounter: undefined,
      totpEnrolled: false,
      totpVerifiedAt: undefined,
      disabledAt: now,
      updatedAt: now,
    });
    const owner = company.ownerUserId ? await ctx.db.get(company.ownerUserId) : null;
    const canNotify = Boolean(owner && owner.tenantId === company._id && !owner.isArchived);
    if (canNotify && owner) {
      await ctx.db.insert("notifications", {
        tenantId: company._id,
        userId: owner._id,
        channel: "in_app",
        severity: "info",
        title: "Owner recovery was reset",
        body: "A platform operator reset owner recovery. Sign in with Microsoft and enroll again from Administration.",
        href: "/admin/owner-recovery",
        isRead: false,
        createdAt: now,
      });
    }
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: "platform.owner_recovery_reset",
      entityTable: "ownerRecovery",
      entityId: row._id,
      afterJson: JSON.stringify({ reset: true, notified: canNotify }),
    });
    return { reset: true as const, notified: canNotify };
  },
});

export const transferOwner = mutation({
  args: { slug: v.string(), userId: v.id("users") },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const company = await companyOrThrow(ctx, args.slug);
    rejectPreview(company);
    const target = await ctx.db.get(args.userId);
    if (!target || target.tenantId !== company._id || target.isArchived || !target.accountEnabled) {
      throw itamError("NOT_FOUND", "That person was not found.");
    }
    if (target._id === company.ownerUserId) {
      throw itamError("BAD_REQUEST", "That person is already the owner.");
    }
    if (!(await hasAdminRole(ctx, target._id))) {
      throw itamError("BAD_REQUEST", "Ownership can move only to an Admin in this company.");
    }
    const now = Date.now();
    const row = await ctx.db
      .query("ownerRecovery")
      .withIndex("by_company", (q) => q.eq("tenantId", company._id))
      .unique();
    if (row && (row.passwordHash || row.totpSecret || row.totpEnrolled)) {
      await ctx.db.patch(row._id, {
        passwordHash: undefined,
        passwordSetAt: undefined,
        totpSecret: undefined,
        totpLastCounter: undefined,
        totpEnrolled: false,
        totpVerifiedAt: undefined,
        disabledAt: now,
        updatedAt: now,
      });
    }
    await ctx.db.patch(company._id, { ownerUserId: target._id, updatedAt: now });
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: "platform.owner_transferred",
      entityTable: "tenants",
      entityId: company._id,
      afterJson: JSON.stringify({ toUserId: target._id }),
    });
    return { ownerUserId: target._id };
  },
});

export const listOperators = query({
  args: {},
  handler: async (ctx) => {
    const { operator } = await requireReadyOperator(ctx);
    const rows = await ctx.db.query("platformOperators").take(20);
    const operators = [];
    for (const row of rows) {
      const passkeys = await ctx.db
        .query("platformPasskeys")
        .withIndex("by_operator", (q) => q.eq("operatorId", row._id))
        .take(20);
      operators.push({
        id: row._id,
        email: row.email,
        displayName: row.displayName,
        totpEnrolled: row.totpEnrolled,
        disabled: Boolean(row.disabledAt),
        linked: Boolean(row.betterAuthUserId),
        setupPending: Boolean(row.setupCodeHash),
        passkeyCount: passkeys.filter((passkey) => !passkey.revokedAt).length,
        createdAt: row.createdAt,
        isSelf: row._id === operator._id,
      });
    }
    operators.sort((left, right) => left.createdAt - right.createdAt);
    return { operators };
  },
});

/** The signed-in operator changes their own console display name. Audited. */
export const updateMyOperatorName = mutation({
  args: { displayName: v.string() },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const name = requireDisplayName(args.displayName);
    if (name === operator.displayName) {
      return { displayName: name, changed: false };
    }
    await ctx.db.patch(operator._id, { displayName: name, updatedAt: Date.now() });
    if (operator.betterAuthUserId && !operator.betterAuthUserId.startsWith("pending:")) {
      const sharedWithCompanyUser = await ctx.db
        .query("users")
        .withIndex("by_better_auth_user_id", (q) => q.eq("betterAuthUserId", operator.betterAuthUserId!))
        .first();
      // A sign-in shared with a company user keeps the company name there.
      if (!sharedWithCompanyUser) {
        await writeBetterAuthName(ctx, operator.betterAuthUserId, name);
      }
    }
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.operator_display_name_changed",
      entityTable: "platformOperators",
      entityId: operator._id,
      beforeJson: JSON.stringify({ displayName: operator.displayName }),
      afterJson: JSON.stringify({ displayName: name }),
    });
    return { displayName: name, changed: true };
  },
});

export const inviteOperator = mutation({
  args: { email: v.string(), displayName: v.string() },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const email = args.email.trim().toLowerCase();
    if (!email.includes("@") || email.length > 120 || /\s/.test(email) || !email.split("@")[1]?.includes(".")) {
      throw itamError("BAD_REQUEST", "Enter a valid operator email.");
    }
    const name = args.displayName.trim();
    if (name.length < 2 || name.length > 80) {
      throw itamError("BAD_REQUEST", "Display name must be 2–80 characters.");
    }
    const existing = await ctx.db
      .query("platformOperators")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();
    if (existing) {
      throw itamError("BAD_REQUEST", "An operator with that email already exists.");
    }
    const count = await ctx.db.query("platformOperators").take(20);
    if (count.length >= 20) {
      throw itamError("BAD_REQUEST", "This deployment already has 20 operator records.");
    }
    const setupCode = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(18)));
    const now = Date.now();
    const operatorId = await ctx.db.insert("platformOperators", {
      email,
      displayName: name,
      totpEnrolled: false,
      setupCodeHash: await hashPassword(setupCode),
      createdAt: now,
      updatedAt: now,
    });
    const afterJson = JSON.stringify({ email });
    if (afterJson.includes(setupCode)) {
      throw itamError("BAD_REQUEST", "The setup code could not be stored.");
    }
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.operator_invited",
      entityTable: "platformOperators",
      entityId: operatorId,
      afterJson,
    });
    // With email set up the invitee gets a link and the setup code is never
    // shown; its hash still blocks the code-less first-operator path.
    if (emailReady()) {
      await issueEmailToken(ctx, { purpose: "operator_invite", email, operatorId, invitedBy: operator.displayName });
      return { email, setupCode: null, emailed: true };
    }
    return { email, setupCode, emailed: false };
  },
});

export const revokeOperator = mutation({
  args: { operatorId: v.id("platformOperators") },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    if (args.operatorId === operator._id) {
      throw itamError("BAD_REQUEST", "Revoke a different operator. You cannot revoke your own sign-in here.");
    }
    const target = await ctx.db.get(args.operatorId);
    if (!target) {
      throw itamError("NOT_FOUND", "Operator was not found.");
    }
    if (target.disabledAt) {
      return { revoked: true as const };
    }
    const rows = await ctx.db.query("platformOperators").take(20);
    const active = rows.filter((row) => !row.disabledAt);
    if (active.length <= 1) {
      throw itamError("BAD_REQUEST", "The last active operator cannot be revoked.");
    }
    const now = Date.now();
    await ctx.db.patch(target._id, {
      disabledAt: now,
      setupCodeHash: undefined,
      totpSecret: undefined,
      totpLastCounter: undefined,
      totpVerifiedAt: undefined,
      passkeyVerifiedAt: undefined,
      updatedAt: now,
    });
    await revokeOperatorSessionFactors(ctx, target._id);
    const passkeys = await ctx.db
      .query("platformPasskeys")
      .withIndex("by_operator", (q) => q.eq("operatorId", target._id))
      .take(20);
    for (const passkey of passkeys) {
      if (!passkey.revokedAt) {
        await ctx.db.patch(passkey._id, { revokedAt: now });
      }
    }
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.operator_revoked",
      entityTable: "platformOperators",
      entityId: target._id,
      afterJson: JSON.stringify({ email: target.email }),
    });
    return { revoked: true as const };
  },
});

export const auditLog = query({
  args: {
    action: v.optional(v.string()),
    slug: v.optional(v.string()),
    page: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireReadyOperator(ctx);
    const actionFilter = args.action?.trim().toLowerCase() ?? "";
    const slug = args.slug?.trim().toLowerCase() ?? "";
    const company = slug ? await companyBySlugUnsafe(ctx, slug) : null;
    if (slug && !company) {
      return { events: [], total: 0, page: 1, pageSize: 20, capped: false };
    }
    const scanned = await ctx.db.query("auditEvents").withIndex("by_created").order("desc").take(COMPANY_SCAN);
    const events = [];
    for (const event of scanned) {
      const platformEvent = Boolean(event.actorOperatorId) || event.action.startsWith("platform.");
      if (!platformEvent) {
        continue;
      }
      if (actionFilter && !event.action.toLowerCase().includes(actionFilter)) {
        continue;
      }
      if (company && event.tenantId !== company._id) {
        continue;
      }
      const actor = event.actorOperatorId ? await ctx.db.get(event.actorOperatorId) : null;
      const tenant = event.tenantId ? await ctx.db.get(event.tenantId) : null;
      events.push({
        id: event._id,
        action: event.action,
        createdAt: event.createdAt,
        actor: actor?.displayName ?? null,
        slug: tenant?.slug ?? null,
        entityTable: event.entityTable,
        summary: safeSummary(event.afterJson),
      });
    }
    const pageSize = 20;
    const page = Math.max(1, Math.floor(args.page ?? 1));
    const start = (page - 1) * pageSize;
    return {
      events: events.slice(start, start + pageSize),
      total: events.length,
      page,
      pageSize,
      capped: scanned.length >= COMPANY_SCAN,
    };
  },
});

function entraPublic(row: Doc<"integrationConfigs"> | null) {
  if (!row) {
    return {
      configured: false,
      status: "missing" as const,
      clientId: null,
      clientSecretConfigured: false,
      clientSecretLast4: null,
      problem: null,
    };
  }
  const parsed = parseEntraRow(row);
  const secret = parsed.status === "ready" ? parsed.config.clientSecret : parsed.clientSecret;
  const redacted = redactClientSecret(secret);
  return {
    configured: parsed.status === "ready",
    status: parsed.status,
    clientId: parsed.status === "ready" ? parsed.config.clientId : parsed.clientId,
    clientSecretConfigured: redacted.clientSecret === "set",
    clientSecretLast4: redacted.clientSecretLast4,
    problem: parsed.status === "ready" ? null : parsed.problem,
  };
}
