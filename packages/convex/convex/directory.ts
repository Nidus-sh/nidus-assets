/**
 * Directory people sync and the people directory (DECISIONS.md, Directory
 * people sync). Sync is resumable: one Graph page per action, its nextLink
 * saved after each page, a lease against concurrent runs, deltaLink for
 * incremental runs. Nothing here is on the sign-in path.
 */
import { customFieldCell } from "@itam/shared";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { createFakeGraphFetch } from "./lib/directoryFake";
import {
  type DirectoryUser,
  fetchAppToken,
  fetchDeltaPage,
  fetchManagers,
  fetchOrgData,
  managerLookupIds,
  GraphError,
  initialDeltaUrl,
} from "./lib/directoryGraph";
import {
  directorySettingsRow,
  directorySyncBlocker,
  EDITABLE_FIELDS,
  type EditableField,
  DEFAULT_DIRECTORY_SETTINGS,
  DIRECTORY_DATA_VERSION,
  isEditableField,
  isUnlicensed,
  loadDirectorySettings,
  peopleSearchText,
  markDeparted,
  mirrorToUser,
  upsertDirectoryPerson,
} from "./lib/directoryPeople";
import { loadEntraAuthMaterialForCompany } from "./lib/entraSettings";
import { itamError } from "./lib/errors";
import { localDevBypassEnabled } from "./lib/localDevBypass";
import { outboundFetch } from "./lib/outbound";
import { activeDefinitions } from "./recordFields";

const LEASE_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS_PER_RUN = 20;
const SWEEP_BATCH = 200;

const directoryUserValidator = v.object({
  entraObjectId: v.string(),
  removed: v.boolean(),
  displayName: v.optional(v.string()),
  mail: v.optional(v.string()),
  userPrincipalName: v.optional(v.string()),
  jobTitle: v.optional(v.string()),
  department: v.optional(v.string()),
  officeLocation: v.optional(v.string()),
  companyName: v.optional(v.string()),
  employeeId: v.optional(v.string()),
  costCenter: v.optional(v.string()),
  division: v.optional(v.string()),
  managerEntraId: v.optional(v.union(v.string(), v.null())),
  accountEnabled: v.optional(v.boolean()),
  usageLocation: v.optional(v.string()),
  city: v.optional(v.string()),
  country: v.optional(v.string()),
  userType: v.optional(v.union(v.literal("Member"), v.literal("Guest"))),
  hasLicense: v.optional(v.boolean()),
});

function newLeaseId(now: number) {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function graphFetch(): typeof fetch {
  const mode = process.env.ITAM_DIRECTORY_FAKE?.trim();
  if (mode === "forbidden" || mode === "fixtures") return createFakeGraphFetch({ mode });
  if (localDevBypassEnabled()) return createFakeGraphFetch({});
  return outboundFetch;
}

async function latestRun(ctx: QueryCtx | MutationCtx, tenantId: Id<"tenants">) {
  const rows = await ctx.db
    .query("directorySyncRuns")
    .withIndex("by_tenant_and_started", (q) => q.eq("tenantId", tenantId))
    .order("desc")
    .take(1);
  return rows[0] ?? null;
}

async function latestDoneRun(ctx: QueryCtx | MutationCtx, tenantId: Id<"tenants">) {
  const rows = await ctx.db
    .query("directorySyncRuns")
    .withIndex("by_tenant_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "done"))
    .order("desc")
    .take(1);
  return rows[0] ?? null;
}

/**
 * Starts or resumes a run. A run whose lease is live is left alone. An
 * unfinished run (failed, paused, or stalled with an expired lease) resumes
 * from its saved nextLink. Otherwise a new run starts from the last
 * deltaLink, or a full sync when there is none.
 */
async function claimRun(
  ctx: MutationCtx,
  company: Doc<"tenants">,
  trigger: "cron" | "manual",
): Promise<{ runId: Id<"directorySyncRuns">; leaseId: string } | { skipped: string }> {
  const blocker = await directorySyncBlocker(ctx, company);
  if (blocker) return { skipped: blocker };
  const now = Date.now();
  const leaseId = newLeaseId(now);
  const latest = await latestRun(ctx, company._id);
  if (latest && latest.status === "running" && (latest.leaseUntil ?? 0) > now) {
    return { skipped: "A directory sync is already running." };
  }
  if (latest && latest.status !== "done" && latest.nextLink) {
    await ctx.db.patch(latest._id, {
      status: "running",
      leaseId,
      leaseUntil: now + LEASE_MS,
      attempts: latest.attempts + 1,
      retryAt: undefined,
      updatedAt: now,
    });
    return { runId: latest._id, leaseId };
  }
  let settingsRow = await directorySettingsRow(ctx, company._id);
  // Rows synced before assignedLicenses/searchText: one full pass reads licenses,
  // and a sweep fills searchText now so email search works before it finishes.
  const outdated = (settingsRow?.dataVersion ?? 1) < DIRECTORY_DATA_VERSION;
  if (outdated) {
    if (settingsRow) {
      await ctx.db.patch(settingsRow._id, { dataVersion: DIRECTORY_DATA_VERSION });
    } else {
      const id = await ctx.db.insert("directorySettings", {
        tenantId: company._id,
        ...DEFAULT_DIRECTORY_SETTINGS,
        dataVersion: DIRECTORY_DATA_VERSION,
        updatedAt: now,
      });
      settingsRow = await ctx.db.get(id);
    }
    await ctx.scheduler.runAfter(0, internal.directory.sweepSettings, { tenantId: company._id, cursor: null });
  }
  const forceFull = outdated || settingsRow?.fullResyncRequested;
  const done = forceFull ? null : await latestDoneRun(ctx, company._id);
  if (settingsRow?.fullResyncRequested) {
    await ctx.db.patch(settingsRow._id, { fullResyncRequested: undefined });
  }
  const runId = await ctx.db.insert("directorySyncRuns", {
    tenantId: company._id,
    status: "running",
    mode: done?.deltaLink ? "delta" : "full",
    trigger,
    nextLink: done?.deltaLink ?? initialDeltaUrl(),
    // A deltaLink from a run without manager data carries none either.
    ...(done?.deltaLink && done.managerDropped ? { managerDropped: true } : {}),
    pagesDone: 0,
    upserted: 0,
    departed: 0,
    attempts: 1,
    leaseId,
    leaseUntil: now + LEASE_MS,
    startedAt: now,
    updatedAt: now,
  });
  return { runId, leaseId };
}

export const startRun = internalMutation({
  args: { tenantId: v.id("tenants"), trigger: v.union(v.literal("cron"), v.literal("manual")) },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    if (!company) return { skipped: "Company was not found." };
    const claimed = await claimRun(ctx, company, args.trigger);
    if ("runId" in claimed) {
      await ctx.scheduler.runAfter(0, internal.directory.processPage, claimed);
    }
    return claimed;
  },
});

export const loadPageRuntime = internalQuery({
  args: { runId: v.id("directorySyncRuns"), leaseId: v.string() },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.status !== "running" || run.leaseId !== args.leaseId || !run.nextLink) {
      return { ok: false as const };
    }
    const company = await ctx.db.get(run.tenantId);
    if (!company) return { ok: false as const };
    const blocker = await directorySyncBlocker(ctx, company);
    if (blocker) return { ok: false as const, blocker };
    const settings = await loadDirectorySettings(ctx, company._id);
    if (localDevBypassEnabled()) {
      const fake = { tenantId: "00000000-0000-4000-8000-000000000000", clientId: "local-preview", clientSecret: "local-preview" };
      return { ok: true as const, url: run.nextLink, mode: run.mode, managerDropped: run.managerDropped === true, syncCostCenter: settings.syncCostCenter, config: fake };
    }
    const material = await loadEntraAuthMaterialForCompany(ctx, company.slug);
    if (material.status !== "ready") return { ok: false as const, blocker: "Entra credentials are not ready." };
    return {
      ok: true as const,
      url: run.nextLink,
      mode: run.mode,
      managerDropped: run.managerDropped === true,
      syncCostCenter: settings.syncCostCenter,
      config: {
        tenantId: material.config.tenantId,
        clientId: material.config.clientId,
        clientSecret: material.config.clientSecret,
      },
    };
  },
});

/** Fetches exactly one Graph page, saves it, and schedules the next one. */
export const processPage = internalAction({
  args: { runId: v.id("directorySyncRuns"), leaseId: v.string() },
  handler: async (ctx, args): Promise<{ status: string }> => {
    const runtime = await ctx.runQuery(internal.directory.loadPageRuntime, args);
    if (!runtime.ok) {
      if (runtime.blocker) {
        await ctx.runMutation(internal.directory.failRun, { ...args, error: runtime.blocker, kind: "config" });
      }
      return { status: "stopped" };
    }
    const fetchImpl = graphFetch();
    try {
      const token = await fetchAppToken(runtime.config, fetchImpl);
      const page = await fetchDeltaPage(runtime.url, token, fetchImpl);
      let users: DirectoryUser[] = page.users;
      const managerDropped = runtime.managerDropped || page.managerDropped;
      const missing = managerLookupIds(users, runtime.mode, managerDropped);
      if (missing.length > 0) {
        users = await withManagerFallback(users, missing, token, fetchImpl);
      }
      if (runtime.syncCostCenter) {
        const ids = users.filter((user) => !user.removed).map((user) => user.entraObjectId);
        const org = ids.length > 0 ? await fetchOrgData(ids, token, fetchImpl) : new Map();
        users = users.map((user) => {
          const found = org.get(user.entraObjectId);
          return found ? { ...user, costCenter: found.costCenter, division: found.division } : user;
        });
      }
      const applied = await ctx.runMutation(internal.directory.applyPage, {
        ...args,
        users: users.map((user) => stripUndefined(user)),
        nextLink: page.nextLink,
        deltaLink: page.deltaLink,
        ...(page.managerDropped ? { managerDropped: true } : {}),
      });
      if (applied.continue) {
        await ctx.scheduler.runAfter(0, internal.directory.processPage, args);
      }
      return { status: applied.continue ? "continued" : "finished" };
    } catch (error) {
      if (error instanceof GraphError && error.kind === "expired") {
        await ctx.runMutation(internal.directory.restartFull, args);
        await ctx.scheduler.runAfter(0, internal.directory.processPage, args);
        return { status: "resync" };
      }
      if (error instanceof GraphError && error.kind === "throttled") {
        const delayMs = (error.retryAfterSeconds ?? 30) * 1000;
        const keep = await ctx.runMutation(internal.directory.throttleRun, { ...args, delayMs, error: error.message });
        if (keep.retry) {
          await ctx.scheduler.runAfter(delayMs, internal.directory.processPage, args);
        }
        return { status: "throttled" };
      }
      const kind = error instanceof GraphError ? error.kind : "other";
      const message = error instanceof Error ? error.message : "Directory sync failed.";
      await ctx.runMutation(internal.directory.failRun, {
        ...args,
        error: message.slice(0, 600),
        kind: kind === "expired" || kind === "throttled" ? "other" : kind,
      });
      return { status: "failed" };
    }
  },
});

/**
 * Manager fallback (#71): asks Graph for each listed user's manager directly.
 * A missing permission or a failed lookup never fails the sync; the people
 * keep the manager they had. Throttling is passed up so the page retries.
 */
async function withManagerFallback(users: DirectoryUser[], ids: string[], token: string, fetchImpl: typeof fetch) {
  let managers: Map<string, string | null>;
  try {
    managers = await fetchManagers(ids, token, fetchImpl);
  } catch (error) {
    if (error instanceof GraphError && error.kind === "throttled") throw error;
    console.warn(`[directory] manager fallback skipped: ${error instanceof Error ? error.message : String(error)}`);
    return users;
  }
  return users.map((user) =>
    managers.has(user.entraObjectId) ? { ...user, managerEntraId: managers.get(user.entraObjectId) ?? null } : user,
  );
}

function stripUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

async function liveRun(ctx: MutationCtx, runId: Id<"directorySyncRuns">, leaseId: string) {
  const run = await ctx.db.get(runId);
  if (!run || run.status !== "running" || run.leaseId !== leaseId) return null;
  return run;
}

export const applyPage = internalMutation({
  args: {
    runId: v.id("directorySyncRuns"),
    leaseId: v.string(),
    users: v.array(directoryUserValidator),
    nextLink: v.optional(v.string()),
    deltaLink: v.optional(v.string()),
    managerDropped: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const run = await liveRun(ctx, args.runId, args.leaseId);
    if (!run) return { continue: false };
    const now = Date.now();
    const settings = await loadDirectorySettings(ctx, run.tenantId);
    let upserted = 0;
    let departed = 0;
    for (const user of args.users) {
      const result = await upsertDirectoryPerson(ctx, {
        tenantId: run.tenantId,
        settings,
        user: user as DirectoryUser,
        runId: run._id,
        now,
      });
      if (result === "upserted") upserted += 1;
      if (result === "departed") departed += 1;
    }
    const finished = !args.nextLink;
    await ctx.db.patch(run._id, {
      pagesDone: run.pagesDone + 1,
      upserted: run.upserted + upserted,
      departed: run.departed + departed,
      nextLink: args.nextLink,
      ...(args.deltaLink ? { deltaLink: args.deltaLink } : {}),
      ...(args.managerDropped ? { managerDropped: true } : {}),
      error: undefined,
      errorKind: undefined,
      leaseUntil: now + LEASE_MS,
      updatedAt: now,
      ...(finished ? { status: "done" as const, finishedAt: now, leaseId: undefined, leaseUntil: undefined } : {}),
    });
    if (finished && run.mode === "full") {
      // A full pass saw everyone still in the directory; the rest left.
      await ctx.scheduler.runAfter(0, internal.directory.sweepDeparted, { runId: run._id, cursor: null });
    }
    return { continue: !finished };
  },
});

export const restartFull = internalMutation({
  args: { runId: v.id("directorySyncRuns"), leaseId: v.string() },
  handler: async (ctx, args) => {
    const run = await liveRun(ctx, args.runId, args.leaseId);
    if (!run) return;
    await ctx.db.patch(run._id, { mode: "full", nextLink: initialDeltaUrl(), deltaLink: undefined, managerDropped: undefined, updatedAt: Date.now() });
  },
});

export const throttleRun = internalMutation({
  args: { runId: v.id("directorySyncRuns"), leaseId: v.string(), delayMs: v.number(), error: v.string() },
  handler: async (ctx, args) => {
    const run = await liveRun(ctx, args.runId, args.leaseId);
    if (!run) return { retry: false };
    const now = Date.now();
    if (run.attempts >= MAX_ATTEMPTS_PER_RUN) {
      await ctx.db.patch(run._id, {
        status: "failed",
        error: args.error,
        errorKind: "throttled",
        leaseId: undefined,
        leaseUntil: undefined,
        updatedAt: now,
      });
      return { retry: false };
    }
    await ctx.db.patch(run._id, {
      attempts: run.attempts + 1,
      error: args.error,
      errorKind: "throttled",
      retryAt: now + args.delayMs,
      leaseUntil: now + args.delayMs + LEASE_MS,
      updatedAt: now,
    });
    return { retry: true };
  },
});

export const failRun = internalMutation({
  args: {
    runId: v.id("directorySyncRuns"),
    leaseId: v.string(),
    error: v.string(),
    kind: v.union(v.literal("permission"), v.literal("auth"), v.literal("config"), v.literal("other")),
  },
  handler: async (ctx, args) => {
    const run = await liveRun(ctx, args.runId, args.leaseId);
    if (!run) return;
    // nextLink is kept: the next run resumes from this page.
    await ctx.db.patch(run._id, {
      status: "failed",
      error: args.error,
      errorKind: args.kind,
      leaseId: undefined,
      leaseUntil: undefined,
      updatedAt: Date.now(),
    });
  },
});

export const sweepDeparted = internalMutation({
  args: { runId: v.id("directorySyncRuns"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    // Only a full run sees everyone; a delta run reports removals itself.
    if (!run || run.status !== "done" || run.mode !== "full") return;
    const page = await ctx.db
      .query("directoryPeople")
      .withIndex("by_tenant", (q) => q.eq("tenantId", run.tenantId))
      .paginate({ cursor: args.cursor, numItems: SWEEP_BATCH });
    const now = Date.now();
    let departed = 0;
    for (const person of page.page) {
      // People provisioned by SCIM are not in Graph sync; SCIM removes them itself.
      if (person.entraObjectId.startsWith("scim:")) continue;
      if (person.lastSeenRunId !== run._id && (await markDeparted(ctx, person, now))) departed += 1;
    }
    if (departed > 0) await ctx.db.patch(run._id, { departed: run.departed + departed });
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.directory.sweepDeparted, { runId: run._id, cursor: page.continueCursor });
    }
  },
});

/** Re-applies guest exclusion and cost-center removal after a toggle changes. */
export const sweepSettings = internalMutation({
  args: { tenantId: v.id("tenants"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    // Don't race a live sync run over the same rows (OCC); retry once it ends.
    const live = await latestRun(ctx, args.tenantId);
    if (live && live.status === "running" && (live.leaseUntil ?? 0) > Date.now()) {
      await ctx.scheduler.runAfter(30_000, internal.directory.sweepSettings, args);
      return;
    }
    const settings = await loadDirectorySettings(ctx, args.tenantId);
    const page = await ctx.db
      .query("directoryPeople")
      .withIndex("by_tenant", (q) => q.eq("tenantId", args.tenantId))
      .paginate({ cursor: args.cursor, numItems: SWEEP_BATCH });
    for (const person of page.page) {
      const excluded = person.userType === "Guest" && !settings.includeGuests;
      const patch: Partial<Doc<"directoryPeople">> = {};
      if (person.excluded !== excluded) patch.excluded = excluded;
      const searchText = peopleSearchText(person);
      if (person.searchText !== searchText) patch.searchText = searchText;
      if (!settings.syncCostCenter && (person.costCenter || person.division || person.overrides.costCenter || person.directoryValues.costCenter)) {
        const overrides = { ...person.overrides };
        delete overrides.costCenter;
        patch.costCenter = undefined;
        patch.division = undefined;
        patch.overrides = overrides;
        patch.directoryValues = { ...person.directoryValues, costCenter: undefined };
      }
      if (Object.keys(patch).length > 0) await ctx.db.patch(person._id, patch);
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.directory.sweepSettings, { tenantId: args.tenantId, cursor: page.continueCursor });
    }
  },
});

/** Companies read per cron step. Each company's sync starts in its own mutation. */
const SYNC_BATCH = 50;

async function syncTargetsPage(ctx: QueryCtx | MutationCtx, cursor: string | null) {
  const page = await ctx.db.query("tenants").paginate({ numItems: SYNC_BATCH, cursor });
  const targets: Id<"tenants">[] = [];
  for (const company of page.page) {
    if (!(await directorySyncBlocker(ctx, company))) targets.push(company._id);
  }
  return { targets, isDone: page.isDone, continueCursor: page.continueCursor };
}

export const listSyncTargets = internalQuery({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => await syncTargetsPage(ctx, args.cursor ?? null),
});

/** Hourly: starts a sync for every company that can sync, a page of companies at a time. */
export const syncAll = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args): Promise<{ scheduled: number }> => {
    const page = await syncTargetsPage(ctx, args.cursor ?? null);
    for (const tenantId of page.targets) {
      await ctx.scheduler.runAfter(0, internal.directory.startRun, { tenantId, trigger: "cron" });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.directory.syncAll, { cursor: page.continueCursor });
    }
    return { scheduled: page.targets.length };
  },
});

// ---------------------------------------------------------------- admin API

function publicRun(run: Doc<"directorySyncRuns"> | null) {
  if (!run) return null;
  return {
    status: run.status,
    mode: run.mode,
    trigger: run.trigger,
    pagesDone: run.pagesDone,
    upserted: run.upserted,
    departed: run.departed,
    error: run.error ?? null,
    errorKind: run.errorKind ?? null,
    resumable: run.status !== "done" && Boolean(run.nextLink),
    retryAt: run.retryAt ?? null,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    finishedAt: run.finishedAt ?? null,
  };
}

export const status = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const settings = await loadDirectorySettings(ctx, tenantId);
    const blocker = await directorySyncBlocker(ctx, access.company);
    const people = await ctx.db
      .query("directoryPeople")
      .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
      .take(5001);
    const counts = { total: 0, active: 0, disabled: 0, departed: 0, guests: 0, excludedGuests: 0, unlicensed: 0, unlicensedHidden: 0, departedWithAssets: 0 };
    for (const person of people.slice(0, 5000)) {
      counts.total += 1;
      counts[person.status] += 1;
      if (person.userType === "Guest") counts.guests += 1;
      if (person.excluded) counts.excludedGuests += 1;
      if (!person.excluded && isUnlicensed(person)) {
        counts.unlicensed += 1;
        if (settings.hideUnlicensed) counts.unlicensedHidden += 1;
      }
      if (person.departedWithAssets) counts.departedWithAssets += 1;
    }
    return {
      settings,
      blocker: blocker && blocker !== "Directory sync is turned off for this company." ? blocker : null,
      current: publicRun(await latestRun(ctx, tenantId)),
      lastSuccess: publicRun(await latestDoneRun(ctx, tenantId)),
      counts,
      countsCapped: people.length > 5000,
    };
  },
});

export const syncNow = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const claimed = await claimRun(ctx, access.company, "manual");
    if ("skipped" in claimed) {
      if (claimed.skipped === "A directory sync is already running.") return { status: "running" as const };
      throw itamError("BAD_REQUEST", claimed.skipped);
    }
    await ctx.scheduler.runAfter(0, internal.directory.processPage, claimed);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "directory.sync_requested",
      entityTable: "directorySyncRuns",
      entityId: claimed.runId,
    });
    return { status: "started" as const };
  },
});

export const updateSettings = mutation({
  args: {
    syncEnabled: v.optional(v.boolean()),
    includeGuests: v.optional(v.boolean()),
    syncCostCenter: v.optional(v.boolean()),
    allowEditing: v.optional(v.boolean()),
    hideUnlicensed: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const before = await loadDirectorySettings(ctx, tenantId);
    const after = {
      syncEnabled: args.syncEnabled ?? before.syncEnabled,
      includeGuests: args.includeGuests ?? before.includeGuests,
      syncCostCenter: args.syncCostCenter ?? before.syncCostCenter,
      allowEditing: args.allowEditing ?? before.allowEditing,
      hideUnlicensed: args.hideUnlicensed ?? before.hideUnlicensed,
    };
    const now = Date.now();
    // Turning cost center back on needs a full pass to read it for everyone.
    const needsFull = after.syncCostCenter && !before.syncCostCenter;
    const row = await directorySettingsRow(ctx, tenantId);
    if (row) {
      await ctx.db.patch(row._id, {
        ...after,
        ...(needsFull ? { fullResyncRequested: true } : {}),
        updatedByUserId: access.user._id,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("directorySettings", {
        tenantId,
        ...after,
        ...(needsFull ? { fullResyncRequested: true } : {}),
        updatedByUserId: access.user._id,
        updatedAt: now,
      });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "directory.settings_changed",
      entityTable: "directorySettings",
      entityId: String(tenantId),
      beforeJson: JSON.stringify(before),
      afterJson: JSON.stringify(after),
    });
    if (before.includeGuests !== after.includeGuests || (before.syncCostCenter && !after.syncCostCenter)) {
      await ctx.scheduler.runAfter(0, internal.directory.sweepSettings, { tenantId, cursor: null });
    }
    return after;
  },
});

// ---------------------------------------------------------------- people API

const listFilters = {
  search: v.optional(v.string()),
  department: v.optional(v.string()),
  costCenter: v.optional(v.string()),
  status: v.optional(v.union(v.literal("active"), v.literal("disabled"), v.literal("departed"))),
  userType: v.optional(v.union(v.literal("Member"), v.literal("Guest"))),
  /** Include unlicensed people when the company hides them. Searches always include them. */
  showHidden: v.optional(v.boolean()),
};

type ListFilterArgs = {
  search?: string;
  department?: string;
  costCenter?: string;
  status?: "active" | "disabled" | "departed";
  userType?: "Member" | "Guest";
  showHidden?: boolean;
};

type PeopleSettings = { syncCostCenter: boolean; hideUnlicensed: boolean };

/** The People list query; the custody and stock recipient picker reuses it (#65). */
export function peopleQuery(ctx: QueryCtx, tenantId: Id<"tenants">, args: ListFilterArgs, settings: PeopleSettings) {
  const costCenter = settings.syncCostCenter ? args.costCenter : undefined;
  const search = args.search?.trim().toLowerCase().slice(0, 200);
  const hideUnlicensed = settings.hideUnlicensed && !args.showHidden;
  if (search) {
    // Name, mail or UPN. Unlicensed people always show up in a search.
    return ctx.db.query("directoryPeople").withSearchIndex("search_text", (q) => {
      let scoped = q.search("searchText", search).eq("tenantId", tenantId).eq("excluded", false);
      if (args.department) scoped = scoped.eq("department", args.department);
      if (costCenter) scoped = scoped.eq("costCenter", costCenter);
      if (args.status) scoped = scoped.eq("status", args.status);
      if (args.userType) scoped = scoped.eq("userType", args.userType);
      return scoped;
    });
  }
  const base = args.department
    ? ctx.db
        .query("directoryPeople")
        .withIndex("by_tenant_and_department", (q) => q.eq("tenantId", tenantId).eq("department", args.department))
    : costCenter
      ? ctx.db
          .query("directoryPeople")
          .withIndex("by_tenant_and_cost_center", (q) => q.eq("tenantId", tenantId).eq("costCenter", costCenter))
      : args.status
        ? ctx.db
            .query("directoryPeople")
            .withIndex("by_tenant_and_status", (q) => q.eq("tenantId", tenantId).eq("status", args.status!))
        : ctx.db.query("directoryPeople").withIndex("by_tenant", (q) => q.eq("tenantId", tenantId));
  return base.filter((q) => {
    const conditions = [q.eq(q.field("excluded"), false)];
    if (costCenter) conditions.push(q.eq(q.field("costCenter"), costCenter));
    if (args.status) conditions.push(q.eq(q.field("status"), args.status));
    if (args.userType) conditions.push(q.eq(q.field("userType"), args.userType));
    if (hideUnlicensed) conditions.push(q.neq(q.field("hasLicense"), false));
    return q.and(...conditions);
  });
}

async function managerSummary(ctx: QueryCtx, person: Doc<"directoryPeople">) {
  if (!person.managerEntraId) return null;
  const manager = person.managerPersonId
    ? await ctx.db.get(person.managerPersonId)
    : await ctx.db
        .query("directoryPeople")
        .withIndex("by_tenant_and_object", (q) => q.eq("tenantId", person.tenantId).eq("entraObjectId", person.managerEntraId!))
        .unique();
  if (!manager || manager.tenantId !== person.tenantId || manager.entraObjectId !== person.managerEntraId) return null;
  return { id: manager._id, displayName: manager.displayName };
}

function row(person: Doc<"directoryPeople">, costCenterOn: boolean) {
  return {
    id: person._id,
    displayName: person.displayName,
    mail: person.mail ?? null,
    userPrincipalName: person.userPrincipalName ?? null,
    jobTitle: person.jobTitle ?? null,
    department: person.department ?? null,
    officeLocation: person.officeLocation ?? null,
    costCenter: costCenterOn ? (person.costCenter ?? null) : null,
    userType: person.userType,
    status: person.status,
    departedWithAssets: person.departedWithAssets ?? 0,
    edited: Object.keys(person.overrides).length > 0,
    userId: person.userId ?? null,
    unlicensed: isUnlicensed(person),
  };
}

export const listPeople = query({
  args: { paginationOpts: paginationOptsValidator, ...listFilters },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "people.read");
    const settings = await loadDirectorySettings(ctx, access.company._id);
    const { paginationOpts, ...filters } = args;
    const result = await peopleQuery(ctx, access.company._id, filters, settings).paginate({
      ...paginationOpts,
      numItems: Math.min(Math.max(paginationOpts.numItems, 1), 100),
    });
    const page = [];
    for (const person of result.page) {
      page.push({ ...row(person, settings.syncCostCenter), manager: await managerSummary(ctx, person) });
    }
    return { ...result, page };
  },
});

/** Filter choices and whether the company has a synced directory at all. */
export const facets = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "people.read");
    const settings = await loadDirectorySettings(ctx, access.company._id);
    const rows = await ctx.db
      .query("directoryPeople")
      .withIndex("by_tenant", (q) => q.eq("tenantId", access.company._id))
      .take(3000);
    const departments = new Set<string>();
    const costCenters = new Set<string>();
    let visible = 0;
    let excludedGuests = 0;
    let unlicensed = 0;
    const statusCounts = { active: 0, disabled: 0, departed: 0 };
    let departedWithAssets = 0;
    for (const person of rows) {
      if (person.excluded) {
        excludedGuests += 1;
        continue;
      }
      visible += 1;
      statusCounts[person.status] += 1;
      if ((person.departedWithAssets ?? 0) > 0) departedWithAssets += 1;
      if (isUnlicensed(person)) unlicensed += 1;
      if (person.department) departments.add(person.department);
      if (settings.syncCostCenter && person.costCenter) costCenters.add(person.costCenter);
    }
    return {
      hasDirectory: rows.length > 0,
      visible,
      excludedGuests,
      unlicensed,
      statusCounts,
      departedWithAssets,
      unlicensedHidden: settings.hideUnlicensed ? unlicensed : 0,
      departments: [...departments].sort(),
      costCenters: [...costCenters].sort(),
      settings: {
        includeGuests: settings.includeGuests,
        syncCostCenter: settings.syncCostCenter,
        allowEditing: settings.allowEditing,
        hideUnlicensed: settings.hideUnlicensed,
      },
    };
  },
});

async function requirePerson(ctx: QueryCtx | MutationCtx, tenantId: Id<"tenants">, personId: Id<"directoryPeople">) {
  const person = await ctx.db.get(personId);
  if (!person || person.tenantId !== tenantId || person.excluded) {
    throw itamError("NOT_FOUND", "That person was not found.");
  }
  return person;
}

export const getPerson = query({
  args: { personId: v.id("directoryPeople") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "people.read");
    const settings = await loadDirectorySettings(ctx, access.company._id);
    const person = await requirePerson(ctx, access.company._id, args.personId);
    const reports = await ctx.db
      .query("directoryPeople")
      .withIndex("by_tenant_and_manager", (q) => q.eq("tenantId", person.tenantId).eq("managerEntraId", person.entraObjectId))
      .take(51);
    const overrides: Record<string, { value: string; editedAt: number; editedBy: string | null; directoryValue: string | null; displayValue: string | null }> = {};
    for (const field of EDITABLE_FIELDS) {
      if (field === "costCenter" && !settings.syncCostCenter) continue;
      const entry = person.overrides[field];
      if (!entry) continue;
      const editor = await ctx.db.get(entry.editedBy);
      let directoryValue = person.directoryValues[field] ?? null;
      let displayValue: string | null = entry.value;
      if (field === "managerEntraId") {
        const lookup = async (id: string | null) =>
          id
            ? ((
                await ctx.db
                  .query("directoryPeople")
                  .withIndex("by_tenant_and_object", (q) => q.eq("tenantId", person.tenantId).eq("entraObjectId", id))
                  .unique()
              )?.displayName ?? null)
            : null;
        directoryValue = await lookup(directoryValue);
        displayValue = await lookup(entry.value);
      }
      overrides[field] = {
        value: entry.value,
        displayValue,
        editedAt: entry.editedAt,
        editedBy: editor?.displayName ?? null,
        directoryValue,
      };
    }
    const canEdit = access.permissions.includes("people.write") && settings.allowEditing;
    return {
      person: {
        ...row(person, settings.syncCostCenter),
        companyName: person.companyName ?? null,
        employeeId: person.employeeId ?? null,
        division: settings.syncCostCenter ? (person.division ?? null) : null,
        usageLocation: person.usageLocation ?? null,
        city: person.city ?? null,
        country: person.country ?? null,
        accountEnabled: person.accountEnabled,
        departedAt: person.departedAt ?? null,
        lastSyncedAt: person.lastSyncedAt,
        manager: await managerSummary(ctx, person),
      },
      directReports: reports.slice(0, 50).filter((r) => !r.excluded).map((r) => ({ id: r._id, displayName: r.displayName })),
      /** More than 50 reports exist; the page shows "50+". */
      directReportsCapped: reports.length > 50,
      overrides,
      canEdit,
      editingEnabled: settings.allowEditing,
      syncCostCenter: settings.syncCostCenter,
    };
  },
});

/** Manager picker: people in this company matching a name. */
export const searchPeople = query({
  args: { search: v.string() },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "people.read");
    const text = args.search.trim().toLowerCase().slice(0, 200);
    if (!text) return [];
    const rows = await ctx.db
      .query("directoryPeople")
      .withSearchIndex("search_text", (q) => q.search("searchText", text).eq("tenantId", access.company._id).eq("excluded", false))
      .take(10);
    return rows.map((person) => ({ id: person._id, displayName: person.displayName, jobTitle: person.jobTitle ?? null }));
  },
});

async function requireEditor(ctx: MutationCtx, field: string) {
  const access = await requirePermission(ctx, "people.write");
  const settings = await loadDirectorySettings(ctx, access.company._id);
  if (!settings.allowEditing) {
    throw itamError("FORBIDDEN", "Editing people in Nidus is turned off for this company. People follow the directory.");
  }
  if (!isEditableField(field)) throw itamError("BAD_REQUEST", "That field cannot be edited.");
  if (field === "costCenter" && !settings.syncCostCenter) {
    throw itamError("BAD_REQUEST", "Cost center is turned off for this company.");
  }
  return access;
}

async function applyEffective(ctx: MutationCtx, person: Doc<"directoryPeople">, field: EditableField, value: string | undefined, overrides: Doc<"directoryPeople">["overrides"], now: number) {
  const patch: Partial<Doc<"directoryPeople">> = { overrides, updatedAt: now };
  if (field === "managerEntraId") {
    patch.managerEntraId = value;
    let managerPersonId: Id<"directoryPeople"> | undefined;
    if (value) {
      managerPersonId = (
        await ctx.db
          .query("directoryPeople")
          .withIndex("by_tenant_and_object", (q) => q.eq("tenantId", person.tenantId).eq("entraObjectId", value))
          .unique()
      )?._id;
    }
    patch.managerPersonId = managerPersonId;
  } else if (field === "displayName") {
    patch.displayName = value ?? person.userPrincipalName ?? person.displayName;
    patch.searchText = peopleSearchText({ ...person, displayName: patch.displayName });
  } else {
    patch[field] = value;
  }
  await ctx.db.patch(person._id, patch);
  const fresh = await ctx.db.get(person._id);
  if (fresh?.userId) await mirrorToUser(ctx, fresh.userId, fresh.department, fresh.jobTitle);
}

export const editPerson = mutation({
  args: {
    personId: v.id("directoryPeople"),
    field: v.string(),
    /** For manager: the manager's directoryPeople id, or "" for none. */
    value: v.string(),
  },
  handler: async (ctx, args) => {
    const access = await requireEditor(ctx, args.field);
    const field = args.field as EditableField;
    const person = await requirePerson(ctx, access.company._id, args.personId);
    let value = args.value.replace(/\s+/g, " ").trim().slice(0, 200);
    if (field === "displayName" && !value) throw itamError("BAD_REQUEST", "Enter a name.");
    if (field === "managerEntraId" && value) {
      const managerId = ctx.db.normalizeId("directoryPeople", value);
      const manager = managerId ? await ctx.db.get(managerId) : null;
      if (!manager || manager.tenantId !== person.tenantId || manager.excluded) {
        throw itamError("BAD_REQUEST", "Choose a manager from this company.");
      }
      if (manager._id === person._id) throw itamError("BAD_REQUEST", "A person cannot manage themselves.");
      value = manager.entraObjectId;
    }
    const now = Date.now();
    const before = person.overrides[field]?.value ?? person.directoryValues[field] ?? null;
    const overrides = { ...person.overrides, [field]: { value, editedBy: access.user._id, editedAt: now } };
    await applyEffective(ctx, person, field, value || undefined, overrides, now);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "directory.person_edited",
      entityTable: "directoryPeople",
      entityId: person._id,
      beforeJson: JSON.stringify({ [field]: before }),
      afterJson: JSON.stringify({ [field]: value || null }),
    });
    return { ok: true as const };
  },
});

export const resetField = mutation({
  args: { personId: v.id("directoryPeople"), field: v.string() },
  handler: async (ctx, args) => {
    const access = await requireEditor(ctx, args.field);
    const field = args.field as EditableField;
    const person = await requirePerson(ctx, access.company._id, args.personId);
    const entry = person.overrides[field];
    if (!entry) return { ok: true as const };
    const overrides = { ...person.overrides };
    delete overrides[field];
    const now = Date.now();
    await applyEffective(ctx, person, field, person.directoryValues[field], overrides, now);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "directory.person_field_reset",
      entityTable: "directoryPeople",
      entityId: person._id,
      beforeJson: JSON.stringify({ [field]: entry.value }),
      afterJson: JSON.stringify({ [field]: person.directoryValues[field] ?? null }),
    });
    return { ok: true as const };
  },
});

/** CSV export of the visible directory. Admins only. */
export const exportPeople = query({
  args: listFilters,
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const settings = await loadDirectorySettings(ctx, access.company._id);
    const customFields = await activeDefinitions(ctx, access.company._id, "directoryPeople");
    const customKeys = new Set(customFields.map((field) => field.key));
    const rows = await peopleQuery(ctx, access.company._id, args, settings).take(5001);
    const out = [];
    for (const person of rows.slice(0, 5000)) {
      const manager = await managerSummary(ctx, person);
      const fieldValues: Record<string, string> = {};
      for (const value of person.recordFields ?? []) {
        if (customKeys.has(value.key)) {
          fieldValues[value.key] = customFieldCell(value.valueJson);
        }
      }
      out.push({
        ...row(person, settings.syncCostCenter),
        manager: manager?.displayName ?? null,
        employeeId: person.employeeId ?? null,
        customFields: fieldValues,
      });
    }
    return {
      rows: out,
      capped: rows.length > 5000,
      costCenter: settings.syncCostCenter,
      customFields: customFields.map((field) => ({ key: field.key, label: field.label })),
    };
  },
});

