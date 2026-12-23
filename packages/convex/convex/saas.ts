import { isEntraGuid } from "@itam/shared";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { fetchAppToken, GraphError } from "./lib/directoryGraph";
import { loadEntraAuthMaterialForCompany } from "./lib/entraSettings";
import { itamError } from "./lib/errors";
import { assertFeature, hasFeature, loadModules, requireFeature } from "./lib/features";
import { assertUnscoped, denialFor } from "./lib/locationScope";
import { outboundFetch } from "./lib/outbound";
import { DiscoveryError, readApps, WINDOW_MS } from "./lib/saasGraph";
import { ssoAddonEnabled } from "./lib/sso";
import { saasActivity, saasApp } from "./validators";

const LEASE = 12 * 60_000;
const MAX_AGE = 48 * 3_600_000;
const runArgs = { tenantId: v.id("tenants"), run: v.string() };
type Reader = QueryCtx | MutationCtx;
const settings = (ctx: Reader, tenantId: Id<"tenants">) =>
  ctx.db
    .query("saasSettings")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .unique();

async function accessFor(ctx: Reader, permission: "discovery.read" | "discovery.approve" | "admin.access") {
  const access = await requireFeature(ctx, "discovery", permission);
  assertUnscoped(access.scope, denialFor(access, "saas.discovery"), "SaaS discovery");
  return access;
}

function directory(company: Doc<"tenants">) {
  return company.status === "active" && ssoAddonEnabled(company) ? company.entraDirectoryId?.toLowerCase() : undefined;
}

async function current(ctx: Reader, company: Doc<"tenants">) {
  const state = await settings(ctx, company._id);
  return state?.enabled && state.directoryId === directory(company) ? state : null;
}

function busy(state: Doc<"saasSettings">) {
  return !!state.running && Date.now() - state.startedAt < LEASE;
}

export const status = query({
  args: {},
  returns: v.object({
    configured: v.boolean(),
    enabled: v.boolean(),
    running: v.boolean(),
    count: v.number(),
    asOf: v.union(v.number(), v.null()),
    error: v.union(v.string(), v.null()),
    canAdmin: v.boolean(),
    canReview: v.boolean(),
    canLink: v.boolean(),
  }),
  handler: async (ctx) => {
    const access = await accessFor(ctx, "discovery.read");
    const state = await current(ctx, access.company);
    const running = !!state && busy(state);
    return {
      configured: !!directory(access.company),
      enabled: !!state,
      running,
      count: state?.count ?? 0,
      asOf: state?.asOf ?? null,
      error: state?.running && !running ? "The previous sync timed out. Retry the sync." : (state?.error ?? null),
      canAdmin: access.permissions.includes("admin.access"),
      canReview: access.permissions.includes("discovery.approve"),
      canLink:
        hasFeature(access.modules, "licenses") &&
        access.permissions.includes("assets.read") &&
        access.permissions.includes("assets.write") &&
        access.permissions.includes("discovery.approve"),
    };
  },
});

const discard = async (ctx: MutationCtx, tenantId: Id<"tenants">, run?: string) => {
  if (run) await ctx.scheduler.runAfter(0, internal.saas.clean, { tenantId, run });
};

async function start(ctx: MutationCtx, tenantId: Id<"tenants">, directoryId: string, state: Doc<"saasSettings"> | null) {
  const now = Date.now();
  const run = now.toString(36) + "-" + Math.random().toString(36).slice(2);
  const next = { tenantId, directoryId, enabled: true, running: run, startedAt: now };
  if (state) {
    await discard(ctx, tenantId, state.running);
    if (state.directoryId !== directoryId) {
      await discard(ctx, tenantId, state.snapshot);
      await ctx.db.replace(state._id, next);
    } else {
      await ctx.db.patch(state._id, next);
    }
  } else {
    await ctx.db.insert("saasSettings", next);
  }
  await ctx.scheduler.runAfter(0, internal.saas.sync, { tenantId, run });
}

export const setSync = mutation({
  args: { enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { enabled }) => {
    const access = await accessFor(ctx, "admin.access");
    const tenantId = access.company._id;
    const state = await settings(ctx, tenantId);
    if (enabled) {
      const id = directory(access.company);
      if (!id) throw itamError("BAD_REQUEST", "Configure Microsoft Entra SSO first.");
      if (state && state.directoryId === id && busy(state)) throw itamError("CONFLICT", "Sync is already running.");
      await start(ctx, tenantId, id, state);
    } else if (state) {
      await discard(ctx, tenantId, state.snapshot);
      await discard(ctx, tenantId, state.running);
      await ctx.db.delete(state._id);
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: enabled ? "saas.sync_requested" : "saas.disabled",
      entityTable: "tenants",
      entityId: tenantId,
    });
    return null;
  },
});

export const daily = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db
      .query("saasSettings")
      .withIndex("by_enabled", (q) => q.eq("enabled", true))
      .paginate({ numItems: 30, cursor: cursor ?? null });
    for (const state of page.page) {
      if (busy(state)) continue;
      const company = await ctx.db.get(state.tenantId);
      if (
        company &&
        directory(company) === state.directoryId &&
        hasFeature(await loadModules(ctx, state.tenantId), "discovery")
      ) {
        await start(ctx, state.tenantId, state.directoryId, state);
      }
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.saas.daily, { cursor: page.continueCursor });
    return null;
  },
});

export const runtime = internalQuery({
  args: runArgs,
  returns: v.union(
    v.null(),
    v.object({ until: v.number(), tenantId: v.string(), clientId: v.string(), clientSecret: v.string() }),
  ),
  handler: async (ctx, { tenantId, run }) => {
    const company = await ctx.db.get(tenantId);
    const state = company && (await current(ctx, company));
    if (!company || !state || state.running !== run || !hasFeature(await loadModules(ctx, tenantId), "discovery"))
      return null;
    const material = await loadEntraAuthMaterialForCompany(ctx, company.slug);
    if (material.status !== "ready" || material.config.tenantId.toLowerCase() !== state.directoryId) return null;
    const { clientId, clientSecret } = material.config;
    return { until: state.startedAt, tenantId: state.directoryId, clientId, clientSecret };
  },
});

const summary = v.object(saasApp);
const activity = v.object(saasActivity);
export const stage = internalMutation({
  args: { ...runArgs, apps: v.array(summary), activity: v.array(activity) },
  returns: v.boolean(),
  handler: async (ctx, { tenantId, run, apps, activity }) => {
    const state = await settings(ctx, tenantId);
    if (state?.running !== run) return false;
    for (const app of apps) await ctx.db.insert("saasApps", { tenantId, snapshot: run, ...app });
    for (const chunk of activity) await ctx.db.insert("saasActivity", { tenantId, snapshot: run, ...chunk });
    return true;
  },
});

export const finish = internalMutation({
  args: { ...runArgs, result: v.union(v.object({ count: v.number() }), v.object({ error: v.string() })) },
  returns: v.null(),
  handler: async (ctx, { tenantId, run, result }) => {
    const state = await settings(ctx, tenantId);
    if (!state || state.running !== run) return null;
    const company = await ctx.db.get(tenantId);
    if (
      "error" in result ||
      !company ||
      directory(company) !== state.directoryId ||
      !hasFeature(await loadModules(ctx, tenantId), "discovery")
    ) {
      await ctx.db.patch(state._id, {
        running: undefined,
        error: "error" in result ? result.error : "Discovery configuration changed.",
      });
      await discard(ctx, tenantId, run);
    } else {
      await ctx.db.patch(state._id, {
        running: undefined,
        error: undefined,
        snapshot: run,
        asOf: state.startedAt,
        count: result.count,
      });
      await discard(ctx, tenantId, state.snapshot);
    }
    return null;
  },
});

export const sync = internalAction({
  args: runArgs,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    try {
      const config = await ctx.runQuery(internal.saas.runtime, args);
      if (!config) throw new DiscoveryError("Check this company's Entra credentials in Administration.");
      const token = await fetchAppToken(config, outboundFetch);
      const apps = await readApps(token, config.until);
      let batch: Infer<typeof summary>[] = [];
      let chunks: Infer<typeof activity>[] = [];
      let pendingUsers = 0;
      async function flush() {
        const live: boolean = await ctx.runMutation(internal.saas.stage, { ...args, apps: batch, activity: chunks });
        batch = [];
        chunks = [];
        pendingUsers = 0;
        return live;
      }
      for (const { users, scopes, ...app } of apps.values()) {
        batch.push({ ...app, users: users.size, scopes: [...scopes].sort().slice(0, 30), scopeCount: scopes.size });
        const entries = [...users].map(([objectId, lastUsed]) => ({ objectId, lastUsed }));
        for (let i = 0; i < entries.length; i += 400) {
          const users = entries.slice(i, i + 400);
          chunks.push({ appId: app.appId, users });
          pendingUsers += users.length;
          if (pendingUsers >= 4000 && !(await flush())) return null;
        }
        if (batch.length >= 100 && !(await flush())) return null;
      }
      if ((batch.length || chunks.length) && !(await flush())) return null;
      await ctx.runMutation(internal.saas.finish, { ...args, result: { count: apps.size } });
    } catch (error) {
      const message =
        error instanceof DiscoveryError
          ? error.message
          : error instanceof GraphError
            ? "Entra authentication failed. Check the app credentials and admin consent."
            : "SaaS sync failed. Try again later.";
      await ctx.runMutation(internal.saas.finish, { ...args, result: { error: message } });
    }
    return null;
  },
});

export const clean = internalMutation({
  args: runArgs,
  returns: v.null(),
  handler: async (ctx, { tenantId, run }) => {
    const state = await settings(ctx, tenantId);
    if (state?.snapshot === run || state?.running === run) return null;
    const apps = await ctx.db
      .query("saasApps")
      .withIndex("by_snapshot", (q) => q.eq("tenantId", tenantId).eq("snapshot", run))
      .take(200);
    const chunks = await ctx.db
      .query("saasActivity")
      .withIndex("by_app", (q) => q.eq("tenantId", tenantId).eq("snapshot", run))
      .take(80);
    for (const row of [...apps, ...chunks]) await ctx.db.delete(row._id);
    if (apps.length === 200 || chunks.length === 80) await discard(ctx, tenantId, run);
    return null;
  },
});

function reviewFor(ctx: Reader, state: Doc<"saasSettings">, appId: string) {
  return ctx.db
    .query("saasReviews")
    .withIndex("by_app", (q) => q.eq("tenantId", state.tenantId).eq("directoryId", state.directoryId).eq("appId", appId))
    .unique();
}

export const list = query({
  args: { paginationOpts: paginationOptsValidator, asOf: v.optional(v.number()) },
  returns: paginationResultValidator(
    v.object({
      ...saasApp,
      id: v.id("saasApps"),
      canEdit: v.boolean(),
      unapproved: v.boolean(),
      licenseId: v.union(v.id("softwareLicenses"), v.null()),
      licenseName: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, { paginationOpts, asOf }) => {
    const access = await accessFor(ctx, "discovery.read");
    const state = await current(ctx, access.company);
    if (!state?.snapshot || (asOf !== undefined && asOf !== state.asOf))
      return { page: [], isDone: true, continueCursor: "" };
    const snapshot = state.snapshot;
    const result = await ctx.db
      .query("saasApps")
      .withIndex("by_snapshot", (q) => q.eq("tenantId", state.tenantId).eq("snapshot", snapshot))
      .paginate(paginationOpts);
    const licenses = hasFeature(access.modules, "licenses") && access.permissions.includes("assets.read");
    const page = await Promise.all(
      result.page.map(async (row) => {
        const review = await reviewFor(ctx, state, row.appId);
        const license = licenses && review?.licenseId ? await ctx.db.get(review.licenseId) : null;
        const linked = license?.tenantId === state.tenantId && !license.isArchived ? license : null;
        return {
          id: row._id,
          name: row.name,
          appId: row.appId,
          publisher: row.publisher,
          grants: row.grants,
          tenantConsent: row.tenantConsent,
          scopes: row.scopes,
          scopeCount: row.scopeCount,
          users: row.users,
          lastUsed: row.lastUsed,
          canEdit:
            access.permissions.includes("discovery.approve") &&
            (!review?.licenseId || (licenses && access.permissions.includes("assets.write"))),
          unapproved: review?.unapproved ?? false,
          licenseId: linked?._id ?? null,
          licenseName: linked?.name ?? null,
        };
      }),
    );
    return { ...result, page };
  },
});

export const review = mutation({
  args: { id: v.id("saasApps"), decision: v.union(v.literal("unapproved"), v.literal("clear"), v.id("softwareLicenses")) },
  returns: v.null(),
  handler: async (ctx, { id, decision }) => {
    const access = await accessFor(ctx, "discovery.approve");
    const tenantId = access.company._id;
    const state = await current(ctx, access.company);
    const app = await ctx.db.get(id);
    if (!state || !app || app.tenantId !== tenantId || app.snapshot !== state.snapshot) {
      throw itamError("NOT_FOUND", "This app changed. Refresh the list and try again.");
    }
    const existing = await reviewFor(ctx, state, app.appId);
    const licenseId = decision === "unapproved" || decision === "clear" ? undefined : decision;
    if (licenseId || existing?.licenseId) {
      assertFeature(access.modules, "licenses");
      if (!access.permissions.includes("assets.write"))
        throw itamError("FORBIDDEN", "Editing licenses requires asset write access.");
    }
    if (licenseId) {
      const license = await ctx.db.get(licenseId);
      if (license?.tenantId !== tenantId || license.isArchived)
        throw itamError("NOT_FOUND", "Choose an active license in this company.");
    }
    const change = { unapproved: decision === "unapproved", licenseId };
    if (decision === "clear") {
      if (existing) await ctx.db.delete(existing._id);
    } else if (existing) {
      await ctx.db.patch(existing._id, change);
    } else {
      await ctx.db.insert("saasReviews", { tenantId, directoryId: state.directoryId, appId: app.appId, ...change });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "saas.reviewed",
      entityTable: "saasApps",
      entityId: app.appId,
      beforeJson: JSON.stringify(existing?.licenseId ?? (existing?.unapproved ? "unapproved" : "clear")),
      afterJson: JSON.stringify(decision),
    });
    return null;
  },
});

export const usage = query({
  args: { licenseId: v.id("softwareLicenses") },
  returns: v.union(
    v.null(),
    v.object({
      apps: v.array(v.string()),
      asOf: v.number(),
      warning: v.union(v.string(), v.null()),
      seats: v.array(
        v.object({
          id: v.id("licenseSeats"),
          holder: v.string(),
          lastUsed: v.union(v.number(), v.null()),
          status: v.union(v.literal("active"), v.literal("unused"), v.literal("unknown"), v.literal("recent")),
        }),
      ),
    }),
  ),
  handler: async (ctx, { licenseId }) => {
    const access = await accessFor(ctx, "discovery.approve");
    assertFeature(access.modules, "licenses");
    if (!access.permissions.includes("assets.read")) throw itamError("FORBIDDEN", "License access is required.");
    const tenantId = access.company._id;
    const license = await ctx.db.get(licenseId);
    if (license?.tenantId !== tenantId || license.isArchived) return null;
    const state = await current(ctx, access.company);
    if (!state?.snapshot || !state.asOf) return null;
    const { snapshot, asOf, directoryId } = state;
    const links = await ctx.db
      .query("saasReviews")
      .withIndex("by_license", (q) => q.eq("tenantId", tenantId).eq("directoryId", directoryId).eq("licenseId", licenseId))
      .take(51);
    if (!links.length) return null;
    const apps: string[] = [];
    const unavailable = (warning: string) => ({ apps, asOf, warning, seats: [] });
    if (state.error || (state.running && !busy(state)) || Date.now() - asOf > MAX_AGE)
      return unavailable("Sync again before reviewing unused seats.");
    if (links.length > 50) return unavailable("Too many linked apps to assess usage safely.");
    // A single successful sign-in to any linked app counts. Never infer inactivity from a missing app.
    const latest = new Map<string, number>();
    let remaining = 100;
    for (const { appId } of links) {
      const app = await ctx.db
        .query("saasApps")
        .withIndex("by_app", (q) => q.eq("tenantId", tenantId).eq("snapshot", snapshot).eq("appId", appId))
        .unique();
      if (!app) return unavailable("A linked app is missing from the latest sync.");
      apps.push(app.name);
      const chunks = await ctx.db
        .query("saasActivity")
        .withIndex("by_app", (q) => q.eq("tenantId", tenantId).eq("snapshot", snapshot).eq("appId", appId))
        .take(remaining + 1);
      remaining -= chunks.length;
      if (remaining < 0) return unavailable("Too many linked sign-ins to assess usage safely.");
      for (const chunk of chunks)
        for (const user of chunk.users) {
          latest.set(user.objectId, Math.max(latest.get(user.objectId) ?? 0, user.lastUsed));
        }
    }
    const assigned = await ctx.db
      .query("licenseSeats")
      .withIndex("by_license", (q) => q.eq("licenseId", licenseId))
      .take(5001);
    if (assigned.length > 5000) return unavailable("Too many seats to assess usage safely.");
    const seats = [];
    for (const seat of assigned) {
      if (seat.tenantId !== tenantId) continue;
      let objectId: string | undefined;
      if (!seat.assetId && seat.personId) {
        const person = await ctx.db.get(seat.personId);
        if (person?.tenantId === tenantId && isEntraGuid(person.entraObjectId)) objectId = person.entraObjectId;
      }
      if (!objectId && !seat.assetId && seat.userId) {
        const user = await ctx.db.get(seat.userId);
        if (user?.tenantId === tenantId && user.entraTenantId?.toLowerCase() === directoryId) objectId = user.entraObjectId;
      }
      const matched = objectId && isEntraGuid(objectId) ? objectId.toLowerCase() : null;
      const seen = matched ? latest.get(matched) : undefined;
      const lastUsed = seen && seen >= seat.assignedAt ? seen : null;
      const status = !matched
        ? ("unknown" as const)
        : lastUsed
          ? ("active" as const)
          : seat.assignedAt > asOf - WINDOW_MS
            ? ("recent" as const)
            : ("unused" as const);
      seats.push({ id: seat._id, holder: seat.holderName, lastUsed, status });
    }
    return { apps, asOf, warning: null, seats };
  },
});
