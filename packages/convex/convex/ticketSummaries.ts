/**
 * AI support ticket summarization and recurring hardware problem detection
 * (#219). Supports both single-asset history summaries (`scope: "asset"`) and
 * multi-asset fleet summaries grouped by model and location (`scope: "fleet"`).
 *
 * Enforces active company, `support` module, `support.read`/`support.write` +
 * `assets.read`, live per-user location scope, and the separate
 * `aiSettings.ticketSummaries` opt-in across every query/mutation AND again in
 * `loadForRun` immediately before sharing any sanitized data with the provider.
 * Never sends requester emails, raw ticket JSON, attachments, employee names,
 * or serial numbers. Never modifies tickets, reviews, or assets automatically.
 */

import {
  TICKET_SUMMARY_DECISION_NOTE_MAX,
  TICKET_SUMMARY_MANUAL_NOTES_MAX,
  TICKET_SUMMARY_REVIEW_STATUSES,
  TICKETING_PROVIDERS,
  buildTicketSummarySnapshot,
  isTicketSummaryWindow,
  normalizeTicketingProvider,
  ticketingTicketHref,
  type TicketSummaryAssetInput,
  type TicketSummaryFindingDecision,
  type TicketSummaryReviewStatus,
  type TicketSummaryResult,
  type TicketSummaryScope,
  type TicketSummarySnapshot,
  type TicketSummaryTicketInput,
  type TicketSummaryWindowDays,
  type TicketingProvider,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { grantsForUser } from "./lib/access";
import { resolveAiFor } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { hasEntitlement } from "./lib/billing";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules, requireFeature } from "./lib/features";
import { inScope, loadLocationScope, type LocationScope } from "./lib/locationScope";
import { consumeRateLimits } from "./lib/rateLimit";
import {
  describeTicketingRow,
  publicSettingsExtra,
  publicSettingsOrigin,
  ticketingProviderRows,
} from "./lib/ticketingSources";
import { ticketingProvider } from "./validators";

type Reader = QueryCtx | MutationCtx;

const STALE_RUN_MS = 5 * 60_000;
const RECENT_CAP = 10;
const TICKET_SCAN_CAP = 1200;
const ASSET_TICKET_LINK_CAP = 400;
const TICKET_LINKS_PER_TICKET_CAP = 15;

const scopeValidator = v.union(v.literal("asset"), v.literal("fleet"));
const reviewStatusValidator = v.union(
  v.literal("open"),
  v.literal("investigating"),
  v.literal("resolved"),
  v.literal("dismissed"),
);

async function requireTicketSummaryAccess(ctx: Reader, mode: "read" | "write") {
  const access = await requireFeature(ctx, "support", mode === "write" ? "support.write" : "support.read");
  if (!access.permissions.includes("assets.read")) {
    throw itamError("FORBIDDEN", "Asset read access is required to summarize linked support tickets.");
  }
  return access;
}

function parseSnapshot(json: string): TicketSummarySnapshot | null {
  try {
    return JSON.parse(json) as TicketSummarySnapshot;
  } catch {
    return null;
  }
}

function parseResult(json: string | undefined): TicketSummaryResult | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as TicketSummaryResult;
  } catch {
    return null;
  }
}

function parseDecisions(json: string | undefined): Record<string, TicketSummaryFindingDecision> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, TicketSummaryFindingDecision>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Ensures a stored summary run is strictly visible within the caller's live
 * location scope — prevents disclosing unscoped fleet summaries or assets that
 * moved outside a user's permitted locations.
 */
async function isRunVisibleInScope(
  ctx: Reader,
  row: Doc<"ticketSummaryRuns">,
  scope: LocationScope,
  snapshot: TicketSummarySnapshot | null,
): Promise<boolean> {
  if (row.scope === "asset") {
    if (!row.assetId) return false;
    const asset = await ctx.db.get(row.assetId);
    if (!asset || asset.tenantId !== row.tenantId) return false;
    return inScope(scope, asset.locationId);
  }
  if (scope.all) return true;
  // Unscoped company-wide fleet summaries are never visible to location-scoped callers.
  if (!row.scopeLocationIds || row.scopeLocationIds.length === 0) return false;
  for (const locId of row.scopeLocationIds) {
    if (!inScope(scope, locId)) return false;
  }
  if (snapshot) {
    for (const asset of snapshot.assets) {
      const locId = (asset.locationId as Id<"locations"> | null) ?? undefined;
      if (!inScope(scope, locId)) return false;
    }
  }
  return true;
}

function presentRunSummary(row: Doc<"ticketSummaryRuns">) {
  const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
  const snapshot = parseSnapshot(row.snapshotJson);
  const result = parseResult(row.resultJson);
  const decisions = parseDecisions(row.decisionsJson);
  const reviewedCount = Object.values(decisions).filter((d) => d.status !== "open" || Boolean(d.note)).length;
  return {
    id: row._id,
    scope: row.scope,
    assetId: row.assetId ?? null,
    windowDays: row.windowDays,
    windowLabel: snapshot?.windowLabel ?? `${row.windowDays} days`,
    providerFilter: row.providerFilter ?? null,
    status: stale ? ("failed" as const) : row.status,
    readBy: row.readBy ?? null,
    error: stale ? "The ticket summary did not finish. Try again." : (row.error ?? null),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    totalTickets: snapshot?.totalTickets ?? 0,
    qualifyingTickets: snapshot?.qualifyingTickets ?? 0,
    distinctAssets: snapshot?.distinctAssets ?? 0,
    findingCount: result?.findings.length ?? 0,
    recurringModels: snapshot?.byModel.filter((g) => g.isRecurring).length ?? 0,
    recurringLocations: snapshot?.byLocation.filter((g) => g.isRecurring).length ?? 0,
    sparseHistory: snapshot?.sparseHistory ?? false,
    reviewedCount,
    hasManualNotes: Boolean(row.manualNotes?.trim()),
  };
}

async function buildAssetInput(
  ctx: Reader,
  asset: Doc<"assets">,
  catCache: Map<string, string>,
  locCache: Map<string, string | null>,
): Promise<TicketSummaryAssetInput> {
  let category = catCache.get(asset.categoryId);
  if (category === undefined) {
    const c = await ctx.db.get(asset.categoryId);
    category = c && c.tenantId === asset.tenantId ? c.name : "Uncategorized";
    catCache.set(asset.categoryId, category);
  }
  let locationName: string | null = null;
  if (asset.locationId) {
    const cached = locCache.get(asset.locationId);
    if (cached !== undefined) {
      locationName = cached;
    } else {
      const l = await ctx.db.get(asset.locationId);
      locationName = l && l.tenantId === asset.tenantId ? l.name || l.path : null;
      locCache.set(asset.locationId, locationName);
    }
  }
  return {
    assetId: asset._id,
    assetTag: asset.assetTag,
    name: asset.name,
    category,
    make: asset.make ?? null,
    model: asset.model ?? null,
    locationId: asset.locationId ?? null,
    locationName,
    status: asset.status,
    condition: asset.condition,
  };
}

async function buildLiveSnapshot(
  ctx: Reader,
  args: {
    tenantId: Id<"tenants">;
    scope: TicketSummaryScope;
    assetId?: Id<"assets">;
    windowDays: TicketSummaryWindowDays;
    providerFilter: TicketingProvider | null;
    locationScope: LocationScope;
    now: number;
  },
): Promise<TicketSummarySnapshot> {
  const catCache = new Map<string, string>();
  const locCache = new Map<string, string | null>();

  if (args.scope === "asset") {
    if (!args.assetId) {
      throw itamError("BAD_REQUEST", "Select an asset to summarize its support history.");
    }
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), args.tenantId, "Asset was not found.");
    if (!inScope(args.locationScope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const targetAsset = await buildAssetInput(ctx, asset, catCache, locCache);
    const links = await ctx.db
      .query("ticketAssetLinks")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(ASSET_TICKET_LINK_CAP);

    const seenTickets = new Set<string>();
    const tickets: TicketSummaryTicketInput[] = [];
    for (const link of links) {
      if (link.tenantId !== args.tenantId || seenTickets.has(link.ticketId)) continue;
      seenTickets.add(link.ticketId);
      const ticket = await ctx.db.get(link.ticketId);
      if (!ticket || ticket.tenantId !== args.tenantId) continue;
      const provider = normalizeTicketingProvider(ticket.provider);
      tickets.push({
        ticketId: ticket._id,
        externalTicketId: ticket.freshdeskTicketId,
        provider,
        openedAt: ticket.openedAt,
        status: ticket.status,
        classification: ticket.classification,
        subject: ticket.subject,
        descriptionExcerpt: ticket.descriptionExcerpt ?? null,
        assetIds: [asset._id],
      });
    }

    return buildTicketSummarySnapshot({
      scope: "asset",
      windowDays: args.windowDays,
      now: args.now,
      providerFilter: args.providerFilter,
      scopeDescription: `Asset ${asset.assetTag}`,
      targetAsset,
      assets: [targetAsset],
      tickets,
    });
  }

  // Fleet scope: scan recent tickets for the company and keep only tickets linked to in-scope assets.
  const ticketRows = await ctx.db
    .query("tickets")
    .withIndex("by_company_and_opened", (q) => q.eq("tenantId", args.tenantId))
    .order("desc")
    .take(TICKET_SCAN_CAP);

  const assetInputMap = new Map<string, TicketSummaryAssetInput>();
  const tickets: TicketSummaryTicketInput[] = [];

  for (const ticket of ticketRows) {
    const provider = normalizeTicketingProvider(ticket.provider);
    if (args.providerFilter && provider !== args.providerFilter) continue;
    const links = await ctx.db
      .query("ticketAssetLinks")
      .withIndex("by_ticket", (q) => q.eq("ticketId", ticket._id))
      .take(TICKET_LINKS_PER_TICKET_CAP);
    const inScopeAssetIds: string[] = [];
    for (const link of links) {
      if (link.tenantId !== args.tenantId) continue;
      const existingInput = assetInputMap.get(link.assetId);
      if (existingInput) {
        inScopeAssetIds.push(existingInput.assetId);
        continue;
      }
      const asset = await ctx.db.get(link.assetId);
      if (!asset || asset.tenantId !== args.tenantId) continue;
      if (!inScope(args.locationScope, asset.locationId)) continue;
      const built = await buildAssetInput(ctx, asset, catCache, locCache);
      assetInputMap.set(built.assetId, built);
      inScopeAssetIds.push(built.assetId);
    }
    if (inScopeAssetIds.length === 0) continue;
    tickets.push({
      ticketId: ticket._id,
      externalTicketId: ticket.freshdeskTicketId,
      provider,
      openedAt: ticket.openedAt,
      status: ticket.status,
      classification: ticket.classification,
      subject: ticket.subject,
      descriptionExcerpt: ticket.descriptionExcerpt ?? null,
      assetIds: [...new Set(inScopeAssetIds)],
    });
  }

  const scopeDescription = args.locationScope.all
    ? "All locations"
    : `${args.locationScope.ids.size} accessible ${args.locationScope.ids.size === 1 ? "location" : "locations"}`;

  return buildTicketSummarySnapshot({
    scope: "fleet",
    windowDays: args.windowDays,
    now: args.now,
    providerFilter: args.providerFilter,
    scopeDescription,
    assets: [...assetInputMap.values()],
    tickets,
  });
}

async function resolveTicketHrefs(
  ctx: Reader,
  company: Doc<"tenants">,
  ticketIds: readonly string[],
): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  if (ticketIds.length === 0) return out;
  const entitled = await hasEntitlement(ctx, company, "freshdesk");
  const providerOrigins = new Map<
    TicketingProvider,
    { origin: string | null; extra: Record<string, string | null> }
  >();
  for (const provider of TICKETING_PROVIDERS) {
    const rows = await ticketingProviderRows(ctx, company._id, provider);
    const described = describeTicketingRow(provider, rows[0] ?? null, company.slug);
    const active = entitled && described.enabled && !described.problem;
    providerOrigins.set(provider, {
      origin: active ? publicSettingsOrigin(described) : null,
      extra: active ? publicSettingsExtra(described) : {},
    });
  }

  for (const rawId of ticketIds) {
    const normalized = ctx.db.normalizeId("tickets", rawId);
    if (!normalized) {
      out[rawId] = null;
      continue;
    }
    const ticket = await ctx.db.get(normalized);
    if (!ticket || ticket.tenantId !== company._id) {
      out[rawId] = null;
      continue;
    }
    const provider = normalizeTicketingProvider(ticket.provider);
    const cfg = providerOrigins.get(provider);
    out[rawId] = cfg?.origin
      ? ticketingTicketHref(provider, ticket.url, cfg.origin, ticket.freshdeskTicketId, cfg.extra)
      : (ticket.url ?? null);
  }
  return out;
}

/* ---------------------------------- queries --------------------------------- */

export const status = query({
  args: {
    scope: scopeValidator,
    assetId: v.optional(v.id("assets")),
  },
  handler: async (ctx, args) => {
    const access = await requireTicketSummaryAccess(ctx, "read");
    const tenantId = access.company._id;

    if (args.scope === "asset") {
      if (!args.assetId) {
        throw itamError("BAD_REQUEST", "Asset ID is required for an asset ticket summary.");
      }
      const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), tenantId, "Asset was not found.");
      if (!inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Asset was not found.");
      }
    }

    const ai = await resolveAiFor(ctx, tenantId, "ticketSummaries");
    const rows =
      args.scope === "asset" && args.assetId
        ? await ctx.db
            .query("ticketSummaryRuns")
            .withIndex("by_company_asset_created", (q) => q.eq("tenantId", tenantId).eq("assetId", args.assetId))
            .order("desc")
            .take(RECENT_CAP * 2)
        : await ctx.db
            .query("ticketSummaryRuns")
            .withIndex("by_company_scope_created", (q) => q.eq("tenantId", tenantId).eq("scope", "fleet"))
            .order("desc")
            .take(RECENT_CAP * 3);

    const visible: ReturnType<typeof presentRunSummary>[] = [];
    for (const row of rows) {
      if (visible.length >= RECENT_CAP) break;
      const snap = parseSnapshot(row.snapshotJson);
      if (await isRunVisibleInScope(ctx, row, access.scope, snap)) {
        visible.push(presentRunSummary(row));
      }
    }

    return {
      enabled: ai.enabled,
      disabledReason: ai.enabled ? null : ai.reason,
      provider: ai.enabled ? ai.call.provider : null,
      model: ai.enabled ? ai.call.model : null,
      canRun: access.permissions.includes("support.write"),
      scopeSummary: access.scope.all
        ? "All locations"
        : `${access.scope.ids.size} accessible ${access.scope.ids.size === 1 ? "location" : "locations"}`,
      latestRun: visible[0] ?? null,
      recentRuns: visible,
    };
  },
});

export const get = query({
  args: { runId: v.id("ticketSummaryRuns") },
  handler: async (ctx, args) => {
    const access = await requireTicketSummaryAccess(ctx, "read");
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      access.company._id,
      "Ticket summary was not found.",
    );
    const snapshot = parseSnapshot(row.snapshotJson);
    if (!(await isRunVisibleInScope(ctx, row, access.scope, snapshot))) {
      throw itamError("NOT_FOUND", "Ticket summary was not found.");
    }
    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    const ticketHrefs = snapshot
      ? await resolveTicketHrefs(
          ctx,
          access.company,
          snapshot.tickets.map((t) => t.ticketId),
        )
      : {};
    return {
      id: row._id,
      scope: row.scope,
      assetId: row.assetId ?? null,
      windowDays: row.windowDays,
      providerFilter: row.providerFilter ?? null,
      status: stale ? ("failed" as const) : row.status,
      readBy: row.readBy ?? null,
      error: stale ? "The ticket summary did not finish. Try again." : (row.error ?? null),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      snapshot,
      result: parseResult(row.resultJson),
      decisions: parseDecisions(row.decisionsJson),
      manualNotes: row.manualNotes ?? "",
      ticketHrefs,
      canWrite: access.permissions.includes("support.write"),
    };
  },
});

/* --------------------------------- mutations -------------------------------- */

export const start = mutation({
  args: {
    scope: scopeValidator,
    assetId: v.optional(v.id("assets")),
    windowDays: v.number(),
    providerFilter: v.optional(v.union(ticketingProvider, v.null())),
    manualNotes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireTicketSummaryAccess(ctx, "write");
    const tenantId = access.company._id;
    if (!isTicketSummaryWindow(args.windowDays)) {
      throw itamError("BAD_REQUEST", "Choose a valid time period (30, 90, 180, 365 days, or all history).");
    }

    const ai = await resolveAiFor(ctx, tenantId, "ticketSummaries");
    if (!ai.enabled) {
      throw itamError("FORBIDDEN", ai.reason);
    }

    const now = Date.now();
    const providerFilter = args.providerFilter ?? null;
    const recentRuns = await ctx.db
      .query("ticketSummaryRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(5);
    const runningMatch = recentRuns.find(
      (r) =>
        r.status === "running" &&
        now - r.updatedAt < STALE_RUN_MS &&
        r.requestedByUserId === access.user._id &&
        r.scope === args.scope &&
        (r.assetId ?? null) === (args.assetId ?? null) &&
        r.windowDays === args.windowDays &&
        (r.providerFilter ?? null) === providerFilter,
    );
    if (runningMatch) {
      return { runId: runningMatch._id };
    }

    const limitMessage = "Too many ticket summary runs in a short time. Wait a minute and try again.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `ticket-summary:user:${access.user._id}`, windowMs: 60_000, max: 6, message: limitMessage },
        { key: `ticket-summary:company:${tenantId}`, windowMs: 60_000, max: 25, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    const snapshot = await buildLiveSnapshot(ctx, {
      tenantId,
      scope: args.scope,
      assetId: args.assetId,
      windowDays: args.windowDays,
      providerFilter,
      locationScope: access.scope,
      now,
    });

    const cleanedNotes = args.manualNotes?.trim().slice(0, TICKET_SUMMARY_MANUAL_NOTES_MAX) || undefined;
    const scopeLocationIds = access.scope.all ? undefined : [...access.scope.ids].sort();

    const runId = await ctx.db.insert("ticketSummaryRuns", {
      tenantId,
      scope: args.scope,
      ...(args.scope === "asset" && args.assetId ? { assetId: args.assetId } : {}),
      windowDays: args.windowDays,
      ...(providerFilter ? { providerFilter } : {}),
      ...(scopeLocationIds ? { scopeLocationIds } : {}),
      status: "running",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      snapshotJson: JSON.stringify(snapshot),
      ...(cleanedNotes ? { manualNotes: cleanedNotes } : {}),
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });

    await ctx.scheduler.runAfter(0, internal.ticketSummariesAnalyze.run, { runId });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "ticket_summaries.started",
      entityTable: "ticketSummaryRuns",
      entityId: runId,
      afterJson: JSON.stringify({
        scope: args.scope,
        assetId: args.assetId ?? null,
        windowDays: args.windowDays,
        providerFilter,
        totalTickets: snapshot.totalTickets,
        distinctAssets: snapshot.distinctAssets,
        readBy: `${ai.call.provider}:${ai.call.model}`,
      }),
    });

    return { runId };
  },
});

export const retry = mutation({
  args: { runId: v.id("ticketSummaryRuns") },
  handler: async (ctx, args) => {
    const access = await requireTicketSummaryAccess(ctx, "write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "Ticket summary was not found.",
    );
    const existingSnapshot = parseSnapshot(row.snapshotJson);
    if (!(await isRunVisibleInScope(ctx, row, access.scope, existingSnapshot))) {
      throw itamError("NOT_FOUND", "Ticket summary was not found.");
    }

    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    if (row.status === "running" && !stale) {
      throw itamError("CONFLICT", "This ticket summary is already running.");
    }

    const ai = await resolveAiFor(ctx, tenantId, "ticketSummaries");
    if (!ai.enabled) {
      throw itamError("FORBIDDEN", ai.reason);
    }

    const limitMessage = "Too many ticket summary runs in a short time. Wait a minute and try again.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `ticket-summary:user:${access.user._id}`, windowMs: 60_000, max: 6, message: limitMessage },
        { key: `ticket-summary:company:${tenantId}`, windowMs: 60_000, max: 25, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    const now = Date.now();
    const windowDays = isTicketSummaryWindow(row.windowDays) ? row.windowDays : 90;
    const snapshot = await buildLiveSnapshot(ctx, {
      tenantId,
      scope: row.scope,
      assetId: row.assetId,
      windowDays,
      providerFilter: row.providerFilter ?? null,
      locationScope: access.scope,
      now,
    });
    const scopeLocationIds = access.scope.all ? undefined : [...access.scope.ids].sort();

    // Preserve manualNotes and decisionsJson across retries!
    await ctx.db.patch(row._id, {
      status: "running",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      error: undefined,
      snapshotJson: JSON.stringify(snapshot),
      scopeLocationIds,
      requestedByUserId: access.user._id,
      updatedAt: now,
    });

    await ctx.scheduler.runAfter(0, internal.ticketSummariesAnalyze.run, { runId: row._id });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "ticket_summaries.retried",
      entityTable: "ticketSummaryRuns",
      entityId: row._id,
    });

    return { runId: row._id };
  },
});

export const updateFindingDecision = mutation({
  args: {
    runId: v.id("ticketSummaryRuns"),
    findingId: v.string(),
    status: reviewStatusValidator,
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireTicketSummaryAccess(ctx, "write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "Ticket summary was not found.",
    );
    const snapshot = parseSnapshot(row.snapshotJson);
    if (!(await isRunVisibleInScope(ctx, row, access.scope, snapshot))) {
      throw itamError("NOT_FOUND", "Ticket summary was not found.");
    }

    const result = parseResult(row.resultJson);
    const knownFinding =
      Boolean(result?.findings.some((f) => f.id === args.findingId)) ||
      Boolean(snapshot?.byModel.some((g) => `model:${g.key}` === args.findingId)) ||
      Boolean(snapshot?.byLocation.some((g) => `location:${g.key}` === args.findingId));
    if (!knownFinding) {
      throw itamError("NOT_FOUND", "Finding was not found in this ticket summary.");
    }
    if (!(TICKET_SUMMARY_REVIEW_STATUSES as readonly string[]).includes(args.status)) {
      throw itamError("BAD_REQUEST", "Invalid review status.");
    }

    const decisions = parseDecisions(row.decisionsJson);
    const cleanedNote = args.note?.trim().slice(0, TICKET_SUMMARY_DECISION_NOTE_MAX) || null;
    decisions[args.findingId] = {
      status: args.status as TicketSummaryReviewStatus,
      note: cleanedNote,
      updatedAt: Date.now(),
    };

    await ctx.db.patch(row._id, {
      decisionsJson: JSON.stringify(decisions),
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "ticket_summaries.finding_reviewed",
      entityTable: "ticketSummaryRuns",
      entityId: row._id,
      afterJson: JSON.stringify({ findingId: args.findingId, status: args.status }),
    });
    return { ok: true };
  },
});

export const updateManualNotes = mutation({
  args: {
    runId: v.id("ticketSummaryRuns"),
    manualNotes: v.string(),
  },
  handler: async (ctx, args) => {
    const access = await requireTicketSummaryAccess(ctx, "write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "Ticket summary was not found.",
    );
    const snapshot = parseSnapshot(row.snapshotJson);
    if (!(await isRunVisibleInScope(ctx, row, access.scope, snapshot))) {
      throw itamError("NOT_FOUND", "Ticket summary was not found.");
    }
    const cleaned = args.manualNotes.trim().slice(0, TICKET_SUMMARY_MANUAL_NOTES_MAX);
    await ctx.db.patch(row._id, {
      manualNotes: cleaned || undefined,
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "ticket_summaries.notes_updated",
      entityTable: "ticketSummaryRuns",
      entityId: row._id,
    });
    return { ok: true };
  },
});

/* ------------------------------ internal worker ----------------------------- */

/**
 * Re-verifies active company, `support` module, requester's live permissions
 * (`support.write` + `assets.read`), requester's live location scope, and the
 * `ticketSummaries` AI opt-in immediately before sharing sanitized data with
 * any AI provider.
 */
export const loadForRun = internalQuery({
  args: { runId: v.id("ticketSummaryRuns") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.runId);
    if (!row || row.status !== "running") return null;

    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "This company is suspended.", snapshotJson: null };
    }
    const modules = await loadModules(ctx, row.tenantId);
    if (!hasFeature(modules, "support")) {
      return { ai: null, aiDisabledReason: "Support tickets is turned off for this company.", snapshotJson: null };
    }

    const requester = await ctx.db.get(row.requestedByUserId);
    if (
      !requester ||
      requester.tenantId !== row.tenantId ||
      requester.isArchived ||
      !requester.accountEnabled ||
      requester.lifecycle !== "active"
    ) {
      return { ai: null, aiDisabledReason: "The requesting account is no longer active.", snapshotJson: null };
    }

    const { permissions } = await grantsForUser(ctx, requester);
    if (!permissions.includes("support.write") || !permissions.includes("assets.read")) {
      return {
        ai: null,
        aiDisabledReason: "The requesting user no longer has permission to summarize support tickets.",
        snapshotJson: null,
      };
    }

    const scope = await loadLocationScope(ctx, { user: requester, permissions });
    const snapshot = parseSnapshot(row.snapshotJson);
    if (!(await isRunVisibleInScope(ctx, row, scope, snapshot))) {
      return {
        ai: null,
        aiDisabledReason: "Your location access changed while this summary was queued. Start the summary again.",
        snapshotJson: null,
      };
    }

    const ai = await resolveAiFor(ctx, row.tenantId, "ticketSummaries");
    if (!ai.enabled) {
      return { ai: null, aiDisabledReason: ai.reason, snapshotJson: null };
    }
    if (row.readBy !== `${ai.call.provider}:${ai.call.model}`) {
      return {
        ai: null,
        aiDisabledReason: "The AI provider or model changed. Start the summary again.",
        snapshotJson: null,
      };
    }

    return {
      ai: ai.call,
      aiDisabledReason: null,
      snapshotJson: row.snapshotJson,
    };
  },
});

export const finishRun = internalMutation({
  args: {
    runId: v.id("ticketSummaryRuns"),
    resultJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.runId);
    if (!row || row.status !== "running") return;
    // Never touch manualNotes, decisionsJson, or snapshotJson on failure or completion!
    await ctx.db.patch(row._id, {
      status: args.resultJson ? "ready" : "failed",
      ...(args.resultJson ? { resultJson: args.resultJson, error: undefined } : {}),
      ...(args.error ? { error: args.error.slice(0, 300) } : {}),
      updatedAt: Date.now(),
    });
  },
});
