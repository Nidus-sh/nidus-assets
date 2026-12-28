import {
  SAAS_SAVINGS_MANUAL_NOTE_MAX,
  SAAS_SAVINGS_MAX_APPS,
  SAAS_SAVINGS_MAX_LICENSES,
  SAAS_SAVINGS_STALE_MS,
  buildDeterministicSaasSummary,
  computeRecordedSpend,
  daysUntil,
  isEntraGuid,
  renewalState,
  seatUsage,
  type SaasSavingsActivityStatus,
  type SaasSavingsAppSnapshot,
  type SaasSavingsLicenseSnapshot,
  type SaasSavingsManualReview,
  type SaasSavingsResult,
  type SaasSavingsReviewStatus,
  type SaasSavingsSharedPair,
  type SaasSavingsSnapshot,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { grantsForUser } from "./lib/access";
import { resolveAiFor } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { seatsUsed } from "./lib/childCounts";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { assertFeature, hasFeature, loadModules, requireFeature } from "./lib/features";
import { assertUnscoped, denialFor, loadLocationScope } from "./lib/locationScope";
import { consumeRateLimits } from "./lib/rateLimit";
import { WINDOW_MS } from "./lib/saasGraph";
import { ssoAddonEnabled } from "./lib/sso";

type Reader = QueryCtx | MutationCtx;

/** A run still "running" after this long is treated as lost (the action died). */
const STALE_RUN_MS = 5 * 60_000;
/** Matches saas.ts LEASE for detecting a timed-out Entra SaaS sync. */
const SAAS_SYNC_LEASE_MS = 12 * 60_000;
const RECENT_CAP = 10;
const MANUAL_NOTES_MAX = 2000;
const TOTAL_SEAT_BUDGET = 6000;
const PER_LICENSE_SEAT_CAP = 5000;
const PER_LICENSE_LINKED_APP_CAP = 50;
const PER_LICENSE_ACTIVITY_CHUNK_CAP = 100;
const TOTAL_ACTIVITY_CHUNK_BUDGET = 250;
const SHARED_PAIRS_CAP = 60;

const reviewStatusValidator = v.union(v.literal("open"), v.literal("planned"), v.literal("dismissed"));

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function directoryFor(company: Doc<"tenants">) {
  return company.status === "active" && ssoAddonEnabled(company) ? company.entraDirectoryId?.toLowerCase() : undefined;
}

async function currentSaasState(ctx: Reader, company: Doc<"tenants">) {
  const row = await ctx.db
    .query("saasSettings")
    .withIndex("by_company", (q) => q.eq("tenantId", company._id))
    .unique();
  const dir = directoryFor(company);
  return {
    dir,
    state: row?.enabled && row.directoryId === dir ? row : null,
  };
}

function describeCompanyActivity(
  dir: string | undefined,
  state: Doc<"saasSettings"> | null,
  now: number,
): { status: SaasSavingsActivityStatus; reason: string; asOf: number | null } {
  if (!dir) {
    return {
      status: "missing",
      reason: "Microsoft Entra SSO is not configured. Sign-in activity is missing, not inactive.",
      asOf: null,
    };
  }
  if (!state || !state.snapshot || !state.asOf) {
    return {
      status: "missing",
      reason: "Entra SaaS discovery has not completed a sync yet. Sign-in activity is missing, not inactive.",
      asOf: null,
    };
  }
  const timedOut = !!state.running && now - state.startedAt >= SAAS_SYNC_LEASE_MS;
  if (state.error || timedOut) {
    return {
      status: "stale",
      reason: "The latest Entra SaaS sync failed or timed out. Sync again before treating seats as inactive.",
      asOf: state.asOf,
    };
  }
  if (now - state.asOf > SAAS_SAVINGS_STALE_MS) {
    return {
      status: "stale",
      reason: "The latest Entra SaaS sync is older than 48 hours. Sync again before treating seats as inactive.",
      asOf: state.asOf,
    };
  }
  return {
    status: "fresh",
    reason: "Entra sign-in activity is up to date (last 30 days, synced within 48 hours).",
    asOf: state.asOf,
  };
}

/**
 * Enforces company, module (`licenses` + `discovery`), role (`assets.read`,
 * `discovery.approve`, plus `assets.write` for writes), and all-locations scope
 * (`assertUnscoped`), matching `saas.usage` (#150) and `contractImport` (#214).
 */
async function requireSaasSavingsAccess(ctx: Reader, permission: "assets.read" | "assets.write", action: string) {
  const access = await requireFeature(ctx, "licenses", permission);
  assertFeature(access.modules, "discovery");
  if (!access.permissions.includes("discovery.approve")) {
    throw itamError("FORBIDDEN", "Reviewing SaaS overlap and savings requires discovery approval permission.");
  }
  if (!access.permissions.includes("assets.read")) {
    throw itamError("FORBIDDEN", "License access is required.");
  }
  assertUnscoped(access.scope, denialFor(access, action), "SaaS overlap and savings review");
  return access;
}

function parseSnapshot(json: string): SaasSavingsSnapshot | null {
  try {
    return JSON.parse(json) as SaasSavingsSnapshot;
  } catch {
    return null;
  }
}

function parseResult(json: string | undefined): SaasSavingsResult | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as SaasSavingsResult;
  } catch {
    return null;
  }
}

function parseReviews(json: string | undefined): Record<string, SaasSavingsManualReview> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, SaasSavingsManualReview>)
      : {};
  } catch {
    return {};
  }
}

function presentRunSummary(row: Doc<"saasSavingsRuns">) {
  const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
  const result = parseResult(row.resultJson);
  const snapshot = parseSnapshot(row.snapshotJson);
  const reviews = parseReviews(row.reviewsJson);
  return {
    id: row._id,
    status: stale ? ("failed" as const) : row.status,
    readBy: row.readBy ?? null,
    error: stale ? "The analysis did not finish. Try again." : (row.error ?? null),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    suggestionCount: result?.suggestions.length ?? 0,
    reviewedCount: Object.values(reviews).filter((review) => review.status !== "open" || !!review.note).length,
    totalPossibleSavings: result?.totalPossibleSavings ?? [],
    activityStatus: snapshot?.activityStatus ?? ("missing" as const),
    hasManualNotes: Boolean(row.manualNotes?.trim()),
  };
}

/**
 * Builds a strictly anonymized snapshot of the company's active software
 * licenses, linked and unlinked Entra SaaS apps, seat usage counts, pairwise
 * shared holder counts, renewal dates, and recorded prices. Contains no person
 * names, emails, or Entra object IDs.
 */
async function buildCompanySaasSnapshot(ctx: Reader, company: Doc<"tenants">): Promise<SaasSavingsSnapshot> {
  const tenantId = company._id;
  const now = Date.now();
  const today = todayIso();

  const rawLicenses = await ctx.db
    .query("softwareLicenses")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(SAAS_SAVINGS_MAX_LICENSES + 1);
  const licensesTruncated = rawLicenses.length > SAAS_SAVINGS_MAX_LICENSES;
  const licenseRows = rawLicenses
    .slice(0, SAAS_SAVINGS_MAX_LICENSES)
    .sort((left, right) => left.name.localeCompare(right.name));

  const { dir, state } = await currentSaasState(ctx, company);
  const companyActivity = describeCompanyActivity(dir, state, now);

  const reviewsByAppId = new Map<string, Doc<"saasReviews">>();
  const linkedAppIdsByLicense = new Map<string, string[]>();
  const appRowByAppId = new Map<string, Doc<"saasApps">>();
  let appsTruncated = false;
  let allAppRows: Doc<"saasApps">[] = [];

  if (state?.snapshot) {
    const reviewRows = await ctx.db
      .query("saasReviews")
      .withIndex("by_app", (q) => q.eq("tenantId", tenantId).eq("directoryId", state.directoryId))
      .take(1000);
    for (const review of reviewRows) {
      reviewsByAppId.set(review.appId, review);
      if (review.licenseId) {
        const list = linkedAppIdsByLicense.get(review.licenseId) ?? [];
        list.push(review.appId);
        linkedAppIdsByLicense.set(review.licenseId, list);
      }
    }

    const fetchedApps = await ctx.db
      .query("saasApps")
      .withIndex("by_snapshot", (q) => q.eq("tenantId", tenantId).eq("snapshot", state.snapshot!))
      .take(501);
    appsTruncated = fetchedApps.length > SAAS_SAVINGS_MAX_APPS;
    allAppRows = fetchedApps.slice(0, 500);
    for (const app of allAppRows) {
      appRowByAppId.set(app.appId, app);
    }
  }

  const licenseNameById = new Map(licenseRows.map((license) => [license._id as string, license.name]));
  const appActivityCache = new Map<string, Map<string, number> | "cap_exceeded">();
  let remainingActivityChunks = TOTAL_ACTIVITY_CHUNK_BUDGET;

  async function loadAppActivity(appId: string, snapshotId: string): Promise<Map<string, number> | "cap_exceeded"> {
    const cached = appActivityCache.get(appId);
    if (cached) return cached;
    const takeLimit = Math.min(PER_LICENSE_ACTIVITY_CHUNK_CAP, remainingActivityChunks);
    if (takeLimit <= 0) {
      appActivityCache.set(appId, "cap_exceeded");
      return "cap_exceeded";
    }
    const chunks = await ctx.db
      .query("saasActivity")
      .withIndex("by_app", (q) => q.eq("tenantId", tenantId).eq("snapshot", snapshotId).eq("appId", appId))
      .take(takeLimit + 1);
    if (chunks.length > takeLimit) {
      remainingActivityChunks = 0;
      appActivityCache.set(appId, "cap_exceeded");
      return "cap_exceeded";
    }
    remainingActivityChunks -= chunks.length;
    const users = new Map<string, number>();
    for (const chunk of chunks) {
      for (const entry of chunk.users) {
        users.set(entry.objectId, Math.max(users.get(entry.objectId) ?? 0, entry.lastUsed));
      }
    }
    appActivityCache.set(appId, users);
    return users;
  }

  const personOidCache = new Map<string, string | null>();
  const userOidCache = new Map<string, string | null>();
  const licensesByHolder = new Map<string, Set<string>>();
  let remainingSeatBudget = TOTAL_SEAT_BUDGET;

  async function resolveSeatEntraOid(seat: Doc<"licenseSeats">, directoryId: string | undefined): Promise<string | null> {
    if (seat.assetId) return null;
    if (seat.personId) {
      const key = seat.personId as string;
      let cached = personOidCache.get(key);
      if (cached === undefined) {
        const person = await ctx.db.get(seat.personId);
        cached = person?.tenantId === tenantId && isEntraGuid(person.entraObjectId)
          ? person.entraObjectId.toLowerCase()
          : null;
        personOidCache.set(key, cached);
      }
      if (cached) return cached;
    }
    if (seat.userId) {
      const key = seat.userId as string;
      let cached = userOidCache.get(key);
      if (cached === undefined) {
        const user = await ctx.db.get(seat.userId);
        cached =
          user?.tenantId === tenantId &&
          directoryId &&
          user.entraTenantId?.toLowerCase() === directoryId &&
          user.entraObjectId &&
          isEntraGuid(user.entraObjectId)
            ? user.entraObjectId.toLowerCase()
            : null;
        userOidCache.set(key, cached);
      }
      if (cached) return cached;
    }
    return null;
  }

  const licenses: SaasSavingsLicenseSnapshot[] = [];

  for (const license of licenseRows) {
    const linkedIds = linkedAppIdsByLicense.get(license._id) ?? [];
    const linkedApps = linkedIds
      .map((appId) => appRowByAppId.get(appId))
      .filter((app): app is Doc<"saasApps"> => Boolean(app))
      .map((app) => ({
        appId: app.appId,
        name: app.name,
        users: app.users,
        lastUsed: app.lastUsed ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    let seatRows: Doc<"licenseSeats">[] | null = null;
    let seatsBudgetExceeded = false;
    if (remainingSeatBudget > 0) {
      const takeCap = Math.min(PER_LICENSE_SEAT_CAP, remainingSeatBudget);
      const fetched = await ctx.db
        .query("licenseSeats")
        .withIndex("by_license", (q) => q.eq("licenseId", license._id))
        .take(takeCap + 1);
      if (fetched.length > takeCap) {
        seatsBudgetExceeded = true;
        remainingSeatBudget = 0;
      } else {
        seatRows = fetched.filter((seat) => seat.tenantId === tenantId);
        remainingSeatBudget -= fetched.length;
      }
    } else {
      seatsBudgetExceeded = true;
    }

    const usedCount = seatRows ? seatRows.length : await seatsUsed(ctx, license);
    const usageStats = seatUsage(usedCount, license.seats ?? null);

    // Track anonymized cross-license holder overlap without recording any identity in the snapshot.
    if (seatRows) {
      for (const seat of seatRows) {
        if (seat.assetId) continue;
        const oid = await resolveSeatEntraOid(seat, state?.directoryId);
        const holderKey = oid ? `oid:${oid}` : seat.userId ? `u:${seat.userId}` : seat.personId ? `p:${seat.personId}` : null;
        if (!holderKey) continue;
        let held = licensesByHolder.get(holderKey);
        if (!held) {
          held = new Set();
          licensesByHolder.set(holderKey, held);
        }
        held.add(license._id);
      }
    }

    let activityStatus: SaasSavingsActivityStatus = companyActivity.status;
    let activityReason = companyActivity.reason;
    let seatBreakdown: SaasSavingsLicenseSnapshot["seatBreakdown"] = null;

    if (companyActivity.status === "fresh" && state?.snapshot && state.asOf) {
      if (linkedIds.length === 0) {
        activityStatus = "missing";
        activityReason = "No Entra SaaS app is linked to this license. Sign-in activity is missing, not inactive.";
      } else if (linkedIds.length > PER_LICENSE_LINKED_APP_CAP) {
        activityStatus = "missing";
        activityReason = "Too many linked apps to assess sign-in activity safely.";
      } else if (linkedApps.length < linkedIds.length) {
        activityStatus = "missing";
        activityReason = "A linked Entra app is missing from the latest sync. Sign-in activity cannot be verified.";
      } else if (seatsBudgetExceeded || !seatRows) {
        activityStatus = "missing";
        activityReason = "Too many assigned seats to verify per-seat sign-in activity in one run.";
      } else if (seatRows.length === 0) {
        activityStatus = "missing";
        activityReason = "No seats are assigned to this license yet.";
      } else {
        const latestByOid = new Map<string, number>();
        let chunkOverflow = false;
        for (const appId of linkedIds) {
          const map = await loadAppActivity(appId, state.snapshot);
          if (map === "cap_exceeded") {
            chunkOverflow = true;
            break;
          }
          for (const [oid, time] of map.entries()) {
            latestByOid.set(oid, Math.max(latestByOid.get(oid) ?? 0, time));
          }
        }
        if (chunkOverflow) {
          activityStatus = "missing";
          activityReason = "Too many linked sign-ins to assess usage safely.";
        } else {
          let active = 0;
          let unused = 0;
          let recent = 0;
          let unknown = 0;
          for (const seat of seatRows) {
            const matched = await resolveSeatEntraOid(seat, state.directoryId);
            if (!matched) {
              unknown++;
              continue;
            }
            const seen = latestByOid.get(matched);
            if (seen && seen >= seat.assignedAt) {
              active++;
            } else if (seat.assignedAt > state.asOf - WINDOW_MS) {
              recent++;
            } else {
              unused++;
            }
          }
          if (active === 0 && unused === 0 && recent === 0) {
            activityStatus = "missing";
            activityReason =
              "Assigned seats are devices or people without a matching Entra identity, so sign-in activity cannot be verified.";
          } else {
            activityStatus = "fresh";
            activityReason = "Verified against Entra sign-in logs from the last 30 days.";
            seatBreakdown = { active, unused, recent, unknown };
          }
        }
      }
    }

    licenses.push({
      id: license._id,
      name: license.name,
      vendor: license.vendor ?? null,
      kind: license.kind,
      seats: license.seats ?? null,
      seatsUsed: usageStats.used,
      seatsFree: usageStats.free,
      costMinor: license.costMinor ?? null,
      currency: license.currency ?? null,
      billing: license.billing ?? null,
      renewalDay: license.renewalDay ?? null,
      daysToRenewal: license.renewalDay ? daysUntil(license.renewalDay, today) : null,
      renewalState: renewalState(license.renewalDay, today),
      autoRenews: license.autoRenews,
      linkedApps,
      activityStatus,
      activityReason,
      seatBreakdown,
    });
  }

  // Pairwise shared seat holders (anonymized counts only).
  const pairCounts = new Map<string, number>();
  for (const held of licensesByHolder.values()) {
    if (held.size < 2) continue;
    const sorted = [...held].sort();
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const key = `${sorted[i]}|${sorted[j]}`;
        pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
      }
    }
  }
  const sharedSeatPairs: SaasSavingsSharedPair[] = [...pairCounts.entries()]
    .map(([key, sharedHolders]) => {
      const [leftLicenseId, rightLicenseId] = key.split("|") as [string, string];
      return { leftLicenseId, rightLicenseId, sharedHolders };
    })
    .sort((a, b) => b.sharedHolders - a.sharedHolders || a.leftLicenseId.localeCompare(b.leftLicenseId))
    .slice(0, SHARED_PAIRS_CAP);

  // Prioritize linked apps, active apps, and unapproved apps before capping to SAAS_SAVINGS_MAX_APPS.
  const apps: SaasSavingsAppSnapshot[] = allAppRows
    .map((app) => {
      const review = reviewsByAppId.get(app.appId);
      const validLicenseId = review?.licenseId && licenseNameById.has(review.licenseId) ? (review.licenseId as string) : null;
      return {
        appId: app.appId,
        name: app.name,
        publisher: app.publisher ?? null,
        users: app.users,
        grants: app.grants,
        tenantConsent: app.tenantConsent,
        lastUsed: app.lastUsed ?? null,
        unapproved: review?.unapproved ?? false,
        licenseId: validLicenseId,
        licenseName: validLicenseId ? (licenseNameById.get(validLicenseId) ?? null) : null,
      };
    })
    .sort((a, b) => {
      const scoreA = (a.licenseId ? 4 : 0) + (a.users > 0 ? 2 : 0) + (a.unapproved ? 1 : 0);
      const scoreB = (b.licenseId ? 4 : 0) + (b.users > 0 ? 2 : 0) + (b.unapproved ? 1 : 0);
      return scoreB - scoreA || b.users - a.users || a.name.localeCompare(b.name);
    })
    .slice(0, SAAS_SAVINGS_MAX_APPS);

  return {
    capturedAt: now,
    today,
    activityStatus: companyActivity.status,
    activityReason: companyActivity.reason,
    entraAsOf: companyActivity.asOf,
    licensesTruncated,
    appsTruncated,
    licenses,
    apps,
    sharedSeatPairs,
    recordedSpend: computeRecordedSpend(licenses),
  };
}

/**
 * Access status, AI opt-in readiness, live Entra activity state, recorded spend
 * separated by currency and billing period, and recent analysis runs.
 */
export const status = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireFeature(ctx, "licenses", "assets.read");
    const tenantId = access.company._id;
    const hasDiscovery = hasFeature(access.modules, "discovery");
    const canApproveDiscovery = access.permissions.includes("discovery.approve");
    const canWrite = access.permissions.includes("assets.write");
    const canAdmin = access.permissions.includes("admin.access");
    const unscoped = access.scope.all;
    const ai = await resolveAiFor(ctx, tenantId, "saasSavings");

    let disabledReason: string | null = null;
    if (!hasDiscovery) {
      disabledReason = "Discovery is turned off for this company.";
    } else if (!canApproveDiscovery) {
      disabledReason = "Reviewing SaaS overlap and savings requires discovery approval permission.";
    } else if (!unscoped) {
      disabledReason = "SaaS overlap and savings review covers every location, so it needs access to all locations.";
    } else if (!canWrite) {
      disabledReason = "Editing assets is required to run an AI SaaS overlap review.";
    } else if (!ai.enabled) {
      disabledReason = ai.reason;
    }

    const canView = hasDiscovery && canApproveDiscovery && unscoped;
    const canRun = canView && canWrite && ai.enabled;

    if (!canView) {
      return {
        canView: false,
        canRun: false,
        canWrite,
        canAdmin,
        aiConfigured: ai.enabled,
        readBy: ai.enabled ? `${ai.call.provider}:${ai.call.model}` : null,
        disabledReason,
        activityStatus: "missing" as const,
        activityReason: "SaaS discovery access across all locations is required.",
        entraAsOf: null,
        licenseCount: 0,
        recordedSpend: [],
        latestRun: null,
        latestReadyRun: null,
        recentRuns: [],
      };
    }

    const now = Date.now();
    const { dir, state } = await currentSaasState(ctx, access.company);
    const companyActivity = describeCompanyActivity(dir, state, now);

    const activeLicenses = await ctx.db
      .query("softwareLicenses")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(SAAS_SAVINGS_MAX_LICENSES);
    const recordedSpend = computeRecordedSpend(
      activeLicenses.map((license) => ({
        costMinor: license.costMinor ?? null,
        currency: license.currency ?? null,
        billing: license.billing ?? null,
      })),
    );

    const rows = await ctx.db
      .query("saasSavingsRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(RECENT_CAP);
    const recentRuns = rows.map(presentRunSummary);
    const latestRun = recentRuns[0] ?? null;
    const latestReadyRun = recentRuns.find((run) => run.status === "ready") ?? null;

    return {
      canView: true,
      canRun,
      canWrite,
      canAdmin,
      aiConfigured: ai.enabled,
      readBy: ai.enabled ? `${ai.call.provider}:${ai.call.model}` : null,
      disabledReason,
      activityStatus: companyActivity.status,
      activityReason: companyActivity.reason,
      entraAsOf: companyActivity.asOf,
      licenseCount: activeLicenses.length,
      recordedSpend,
      latestRun,
      latestReadyRun,
      recentRuns,
    };
  },
});

/** Loads one SaaS overlap and savings run with its deterministic snapshot, suggestions, and manual reviews. */
export const get = query({
  args: { runId: v.id("saasSavingsRuns") },
  handler: async (ctx, args) => {
    const access = await requireSaasSavingsAccess(ctx, "assets.read", "saas_savings.view");
    const tenantId = access.company._id;
    const row = await ctx.db.get(args.runId);
    if (!row || row.tenantId !== tenantId) return null;

    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    const snapshot = parseSnapshot(row.snapshotJson);
    const result = parseResult(row.resultJson);
    const reviews = parseReviews(row.reviewsJson);

    return {
      run: {
        id: row._id,
        status: stale ? ("failed" as const) : row.status,
        readBy: row.readBy ?? null,
        error: stale ? "The analysis did not finish. Try again." : (row.error ?? null),
        manualNotes: row.manualNotes ?? "",
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        snapshot,
        deterministicSummary: snapshot ? buildDeterministicSaasSummary(snapshot) : null,
        result,
        reviews,
      },
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

/**
 * Captures an anonymized snapshot of active licenses and Entra SaaS discovery
 * data and schedules an AI overlap & savings review. Never modifies licenses,
 * seats, or prior completed runs.
 */
export const start = mutation({
  args: { manualNotes: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireSaasSavingsAccess(ctx, "assets.write", "saas_savings.start");
    const tenantId = access.company._id;

    const ai = await resolveAiFor(ctx, tenantId, "saasSavings");
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }

    const latest = await ctx.db
      .query("saasSavingsRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .first();
    const now = Date.now();
    if (latest && latest.status === "running" && now - latest.updatedAt < STALE_RUN_MS) {
      throw itamError("CONFLICT", "A SaaS overlap and savings review is already running.");
    }

    const limitMessage = "Too many SaaS savings reviews right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `saas-savings:user:${access.user._id}`, windowMs: 60_000, max: 5, message: limitMessage },
        { key: `saas-savings:company:${tenantId}`, windowMs: 60_000, max: 20, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    const snapshot = await buildCompanySaasSnapshot(ctx, access.company);
    if (snapshot.licenses.length === 0 && snapshot.apps.length === 0) {
      throw itamError(
        "BAD_REQUEST",
        "Add at least one software license or sync Entra SaaS apps before running an overlap review.",
      );
    }

    const manualNotes = args.manualNotes?.trim().slice(0, MANUAL_NOTES_MAX) || undefined;
    const runId = await ctx.db.insert("saasSavingsRuns", {
      tenantId,
      status: "running",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      snapshotJson: JSON.stringify(snapshot),
      ...(manualNotes ? { manualNotes } : {}),
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.saasSavingsAnalyze.run, { runId });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "saas_savings.started",
      entityTable: "saasSavingsRuns",
      entityId: runId,
      afterJson: JSON.stringify({
        licenses: snapshot.licenses.length,
        apps: snapshot.apps.length,
        activityStatus: snapshot.activityStatus,
      }),
    });
    return { runId };
  },
});

/** Retries a failed (or refreshes a completed) run without losing saved manual notes or review decisions. */
export const retry = mutation({
  args: { runId: v.id("saasSavingsRuns") },
  handler: async (ctx, args) => {
    const access = await requireSaasSavingsAccess(ctx, "assets.write", "saas_savings.retry");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "SaaS savings review was not found.",
    );

    const now = Date.now();
    if (row.status === "running" && now - row.updatedAt < STALE_RUN_MS) {
      return { runId: row._id };
    }

    const ai = await resolveAiFor(ctx, tenantId, "saasSavings");
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }

    const limitMessage = "Too many SaaS savings reviews right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `saas-savings:user:${access.user._id}`, windowMs: 60_000, max: 5, message: limitMessage },
        { key: `saas-savings:company:${tenantId}`, windowMs: 60_000, max: 20, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    const snapshot = await buildCompanySaasSnapshot(ctx, access.company);
    if (snapshot.licenses.length === 0 && snapshot.apps.length === 0) {
      throw itamError(
        "BAD_REQUEST",
        "Add at least one software license or sync Entra SaaS apps before running an overlap review.",
      );
    }

    await ctx.db.patch(row._id, {
      status: "running",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      error: undefined,
      snapshotJson: JSON.stringify(snapshot),
      requestedByUserId: access.user._id,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.saasSavingsAnalyze.run, { runId: row._id });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "saas_savings.retried",
      entityTable: "saasSavingsRuns",
      entityId: row._id,
    });
    return { runId: row._id };
  },
});

/**
 * Records a human review status (`open`, `planned`, `dismissed`) and optional
 * manual note on a suggestion. Never modifies licenses or releases seats.
 */
export const updateSuggestionReview = mutation({
  args: {
    runId: v.id("saasSavingsRuns"),
    suggestionId: v.string(),
    status: reviewStatusValidator,
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireSaasSavingsAccess(ctx, "assets.write", "saas_savings.review");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "SaaS savings review was not found.",
    );

    const result = parseResult(row.resultJson);
    if (!result || !result.suggestions.some((item) => item.id === args.suggestionId)) {
      throw itamError("NOT_FOUND", "Suggestion was not found in this review.");
    }

    const reviews = parseReviews(row.reviewsJson);
    const cleanedNote = args.note?.trim().slice(0, SAAS_SAVINGS_MANUAL_NOTE_MAX) || null;
    const nextReview: SaasSavingsManualReview = {
      status: args.status as SaasSavingsReviewStatus,
      note: cleanedNote,
      updatedAt: Date.now(),
      updatedByName: access.user.displayName,
    };
    reviews[args.suggestionId] = nextReview;

    await ctx.db.patch(row._id, {
      reviewsJson: JSON.stringify(reviews),
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "saas_savings.suggestion_reviewed",
      entityTable: "saasSavingsRuns",
      entityId: row._id,
      afterJson: JSON.stringify({ suggestionId: args.suggestionId, status: args.status }),
    });
    return { ok: true };
  },
});

/** Saves manual review notes on a run (preserved across retries and provider failures). */
export const updateManualNotes = mutation({
  args: {
    runId: v.id("saasSavingsRuns"),
    manualNotes: v.string(),
  },
  handler: async (ctx, args) => {
    const access = await requireSaasSavingsAccess(ctx, "assets.write", "saas_savings.notes");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "SaaS savings review was not found.",
    );
    const cleaned = args.manualNotes.trim().slice(0, MANUAL_NOTES_MAX);
    await ctx.db.patch(row._id, {
      manualNotes: cleaned || undefined,
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "saas_savings.notes_updated",
      entityTable: "saasSavingsRuns",
      entityId: row._id,
    });
    return { ok: true };
  },
});

/**
 * Re-verifies company status, `licenses` + `discovery` modules, requester role,
 * all-locations scope, and the `saasSavings` AI opt-in immediately before the
 * background action shares any data with the AI provider.
 */
export const loadForRun = internalQuery({
  args: { runId: v.id("saasSavingsRuns") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.runId);
    if (!row || row.status !== "running") return null;

    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "This company is suspended.", snapshotJson: null };
    }
    const modules = await loadModules(ctx, row.tenantId);
    if (!hasFeature(modules, "licenses")) {
      return { ai: null, aiDisabledReason: "Software licenses is turned off for this company.", snapshotJson: null };
    }
    if (!hasFeature(modules, "discovery")) {
      return { ai: null, aiDisabledReason: "Discovery is turned off for this company.", snapshotJson: null };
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
    if (!permissions.includes("assets.read") || !permissions.includes("assets.write")) {
      return {
        ai: null,
        aiDisabledReason: "The requesting user no longer has permission to edit software licenses.",
        snapshotJson: null,
      };
    }
    if (!permissions.includes("discovery.approve")) {
      return {
        ai: null,
        aiDisabledReason: "The requesting user no longer has discovery approval permission.",
        snapshotJson: null,
      };
    }
    const scope = await loadLocationScope(ctx, { user: requester, permissions });
    if (!scope.all) {
      return {
        ai: null,
        aiDisabledReason: "SaaS overlap and savings review covers every location, so it needs access to all locations.",
        snapshotJson: null,
      };
    }

    const ai = await resolveAiFor(ctx, row.tenantId, "saasSavings");
    if (!ai.enabled) {
      return { ai: null, aiDisabledReason: ai.reason, snapshotJson: null };
    }
    if (row.readBy !== `${ai.call.provider}:${ai.call.model}`) {
      return {
        ai: null,
        aiDisabledReason: "The AI provider or model changed. Start the review again.",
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
    runId: v.id("saasSavingsRuns"),
    resultJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.runId);
    if (!row || row.status !== "running") return;
    await ctx.db.patch(row._id, {
      status: args.resultJson ? "ready" : "failed",
      ...(args.resultJson ? { resultJson: args.resultJson, error: undefined } : {}),
      ...(args.error ? { error: args.error.slice(0, 300) } : {}),
      updatedAt: Date.now(),
    });
  },
});
