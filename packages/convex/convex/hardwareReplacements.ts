import {
  DAY_MS,
  HARDWARE_REPLACEMENT_MAX_ASSETS,
  HARDWARE_REPLACEMENT_MAX_REPAIRS_PER_ASSET,
  HARDWARE_REPLACEMENT_MAX_TICKETS_PER_ASSET,
  HARDWARE_REPLACEMENT_NOTE_MAX,
  HARDWARE_REPLACEMENT_QUARTER_MAX,
  RELIABILITY_WINDOW_MS,
  TICKETING_PROVIDERS,
  TICKETING_PROVIDER_LABELS,
  addUtcMonths,
  buildDeterministicReplacementSummary,
  computeRepairCostSharePct,
  effectiveFiscalStartMonth,
  elapsedMonths,
  fiscalQuarterOf,
  fiscalYearOf,
  isOwnedAsset,
  isoDate,
  normalizeTicketingProvider,
  scoreAssetReplacementSignals,
  ticketCountsAsRecurring,
  ticketQualifies,
  validateMoney,
  type HardwareAssetEvidenceSnapshot,
  type HardwareCurrencyTotal,
  type HardwareHistoryCoverage,
  type HardwareRepairEvidence,
  type HardwareReplacementDecision,
  type HardwareReplacementDecisionStatus,
  type HardwareReplacementResult,
  type HardwareReplacementSnapshot,
  type HardwareTicketEvidence,
  type HardwareWarrantyState,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { grantsForUser } from "./lib/access";
import { resolveAiFor } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules, requireFeature } from "./lib/features";
import { costCenterResolver } from "./lib/fiscal";
import { assertUnscoped, denialFor, loadLocationScope } from "./lib/locationScope";
import { consumeRateLimits } from "./lib/rateLimit";
import { freshdeskEnvRuntime, ticketingProviderRows } from "./lib/ticketingSources";

type Reader = QueryCtx | MutationCtx;

/** A run still "running" after this long is treated as lost (the action died). */
const STALE_RUN_MS = 5 * 60_000;
const RECENT_CAP = 10;
const MANUAL_NOTES_MAX = 2000;
const ASSET_SCAN_CAP = 1200;
const MAINTENANCE_OPEN_CAP = 1000;
const MAINTENANCE_DONE_CAP = 2000;
const TICKET_SCAN_CAP = 1000;
const TICKET_LINK_SCAN_CAP = 2000;
const WARRANTY_SOON_DAYS = 90;

const decisionStatusValidator = v.union(v.literal("open"), v.literal("planned"), v.literal("dismissed"));

/**
 * Enforces active company, `reports` module, `reports.read` + `assets.read`
 * (plus `assets.write` for writes), and all-locations scope (`assertUnscoped`),
 * matching `fiscal.refreshForecast`.
 */
async function requireReplacementAccess(ctx: Reader, mode: "read" | "write", action: string) {
  const access = await requireFeature(ctx, "reports", "reports.read");
  if (!access.permissions.includes("assets.read")) {
    throw itamError("FORBIDDEN", "Asset read access is required for hardware replacement recommendations.");
  }
  if (mode === "write" && !access.permissions.includes("assets.write")) {
    throw itamError("FORBIDDEN", "Editing assets is required to run or review hardware replacement recommendations.");
  }
  assertUnscoped(access.scope, denialFor(access, action), "Hardware replacement recommendations");
  return access;
}

function parseSnapshot(json: string): HardwareReplacementSnapshot | null {
  try {
    return JSON.parse(json) as HardwareReplacementSnapshot;
  } catch {
    return null;
  }
}

function parseResult(json: string | undefined): HardwareReplacementResult | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as HardwareReplacementResult;
  } catch {
    return null;
  }
}

function parseDecisions(json: string | undefined): Record<string, HardwareReplacementDecision> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, HardwareReplacementDecision>)
      : {};
  } catch {
    return {};
  }
}

function presentRunSummary(row: Doc<"hardwareReplacementRuns">) {
  const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
  const result = parseResult(row.resultJson);
  const snapshot = parseSnapshot(row.snapshotJson);
  const decisions = parseDecisions(row.decisionsJson);
  const plannedCount = Object.values(decisions).filter((item) => item.status === "planned").length;
  const reviewedCount = Object.values(decisions).filter((item) => item.status !== "open" || !!item.note).length;
  return {
    id: row._id,
    status: stale ? ("failed" as const) : row.status,
    readBy: row.readBy ?? null,
    error: stale ? "The replacement analysis did not finish. Try again." : (row.error ?? null),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    recommendationCount: result?.recommendations.length ?? 0,
    plannedCount,
    reviewedCount,
    evaluatedAssets: snapshot?.evaluatedAssets ?? 0,
    repairHistoryStatus: snapshot?.coverage.repairs.status ?? ("missing" as const),
    supportHistoryStatus: snapshot?.coverage.support.status ?? ("missing" as const),
    hasManualNotes: Boolean(row.manualNotes?.trim()),
  };
}

async function detectHistoryCoverage(
  ctx: Reader,
  company: Doc<"tenants">,
  modules: Awaited<ReturnType<typeof loadModules>>,
  canReadSupport: boolean,
  now: number,
): Promise<{
  coverage: HardwareHistoryCoverage;
  maintenanceRecords: Doc<"maintenanceRecords">[];
  ticketsById: Map<string, Doc<"tickets">>;
  ticketLinksByAsset: Map<string, Doc<"ticketAssetLinks">[]>;
  openReviewsByAsset: Map<string, Doc<"reliabilityReviews">>;
}> {
  const tenantId = company._id;
  let maintenanceRecords: Doc<"maintenanceRecords">[] = [];
  let repairsCoverage: HardwareHistoryCoverage["repairs"];

  if (!hasFeature(modules, "maintenance")) {
    repairsCoverage = {
      status: "missing",
      reason: "Maintenance module is off. Repair history is missing, not zero.",
      companyRecordCount: 0,
    };
  } else {
    const openRows = await ctx.db
      .query("maintenanceRecords")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(MAINTENANCE_OPEN_CAP);
    const doneRows = await ctx.db
      .query("maintenanceRecords")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "done"))
      .take(MAINTENANCE_DONE_CAP);
    maintenanceRecords = [...openRows, ...doneRows];
    if (maintenanceRecords.length === 0) {
      repairsCoverage = {
        status: "missing",
        reason: "Maintenance is on, but no repair records have been logged yet. Repair history is unrecorded, not verified clean.",
        companyRecordCount: 0,
      };
    } else {
      repairsCoverage = {
        status: "available",
        reason: `${maintenanceRecords.length} non-cancelled maintenance or repair record${maintenanceRecords.length === 1 ? "" : "s"} tracked across the company.`,
        companyRecordCount: maintenanceRecords.length,
      };
    }
  }

  const ticketsById = new Map<string, Doc<"tickets">>();
  const ticketLinksByAsset = new Map<string, Doc<"ticketAssetLinks">[]>();
  const openReviewsByAsset = new Map<string, Doc<"reliabilityReviews">>();
  let supportCoverage: HardwareHistoryCoverage["support"];

  if (!hasFeature(modules, "support")) {
    supportCoverage = {
      status: "missing",
      reason: "Support module is off. Freshdesk and ticketing history is missing, not clean.",
      providers: [],
      companyTicketCount: 0,
    };
  } else if (!canReadSupport) {
    supportCoverage = {
      status: "missing",
      reason: "Your role does not include viewing support tickets. Support history was omitted, not treated as clean.",
      providers: [],
      companyTicketCount: 0,
    };
  } else {
    const connectedProviders: string[] = [];
    for (const provider of TICKETING_PROVIDERS) {
      const rows = await ticketingProviderRows(ctx, tenantId, provider);
      const enabled = rows.some((row) => row.enabled);
      if (enabled) {
        connectedProviders.push(TICKETING_PROVIDER_LABELS[provider]);
      } else if (provider === "freshdesk" && freshdeskEnvRuntime(company.slug, now)) {
        connectedProviders.push(TICKETING_PROVIDER_LABELS.freshdesk);
      }
    }

    const ticketRows = await ctx.db
      .query("tickets")
      .withIndex("by_company_and_opened", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(TICKET_SCAN_CAP);
    for (const ticket of ticketRows) {
      ticketsById.set(ticket._id, ticket);
    }

    const linkRows = await ctx.db
      .query("ticketAssetLinks")
      .withIndex("by_company_ticket_asset", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(TICKET_LINK_SCAN_CAP);
    for (const link of linkRows) {
      const list = ticketLinksByAsset.get(link.assetId) ?? [];
      list.push(link);
      ticketLinksByAsset.set(link.assetId, list);
    }

    const reviewRows = await ctx.db
      .query("reliabilityReviews")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(300);
    for (const review of reviewRows) {
      openReviewsByAsset.set(review.assetId, review);
    }

    if (connectedProviders.length === 0 && ticketRows.length === 0) {
      supportCoverage = {
        status: "missing",
        reason:
          "No ticketing integration (Freshdesk or other) is connected and no tickets are recorded. Support history is missing, not clean.",
        providers: [],
        companyTicketCount: 0,
      };
    } else {
      const sourceText =
        connectedProviders.length > 0 ? connectedProviders.join(", ") : "recorded support tickets";
      supportCoverage = {
        status: "available",
        reason: `Support ticket history available (${sourceText}; ${ticketRows.length} ticket${ticketRows.length === 1 ? "" : "s"} in scope).`,
        providers: connectedProviders,
        companyTicketCount: ticketRows.length,
      };
    }
  }

  return {
    coverage: { repairs: repairsCoverage, support: supportCoverage },
    maintenanceRecords,
    ticketsById,
    ticketLinksByAsset,
    openReviewsByAsset,
  };
}

/**
 * Builds an anonymized company hardware snapshot joining owned active assets
 * with policy refresh dates, age, warranty status, maintenance/repair costs,
 * and support/Freshdesk tickets + reliability reviews. Contains NO employee
 * names, emails, requester emails, or serial numbers.
 */
async function buildCompanyHardwareSnapshot(
  ctx: Reader,
  access: Awaited<ReturnType<typeof requireReplacementAccess>>,
): Promise<HardwareReplacementSnapshot> {
  const company = access.company;
  const tenantId = company._id;
  const now = Date.now();
  const today = isoDate(now);
  const startMonth = effectiveFiscalStartMonth(company.fiscalYearStartMonth);
  const currentFiscalYear = fiscalYearOf(now, startMonth);
  const canReadSupport = access.permissions.includes("support.read");

  const { coverage, maintenanceRecords, ticketsById, ticketLinksByAsset, openReviewsByAsset } =
    await detectHistoryCoverage(ctx, company, access.modules, canReadSupport, now);

  const repairsByAsset = new Map<string, Doc<"maintenanceRecords">[]>();
  for (const record of maintenanceRecords) {
    const list = repairsByAsset.get(record.assetId) ?? [];
    list.push(record);
    repairsByAsset.set(record.assetId, list);
  }

  const categoryRows = await ctx.db
    .query("categories")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(300);
  const categoryById = new Map(categoryRows.map((cat) => [cat._id as string, cat]));

  const locationRows = await ctx.db
    .query("locations")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  const locationNameById = new Map(locationRows.map((loc) => [loc._id as string, loc.name]));

  const rawAssets = await ctx.db
    .query("assets")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(ASSET_SCAN_CAP);

  const resolveCostCenter = await costCenterResolver(ctx, tenantId);
  const windowStart = now - RELIABILITY_WINDOW_MS;

  const candidates: HardwareAssetEvidenceSnapshot[] = [];
  let totalOwnedAssets = 0;
  let missingAgeCount = 0;
  let missingWarrantyCount = 0;
  let missingPolicyCount = 0;

  for (const asset of rawAssets) {
    if (!isOwnedAsset(asset.ownership) || asset.status === "retired" || asset.status === "lost") continue;
    totalOwnedAssets += 1;

    const category = categoryById.get(asset.categoryId);
    const categoryName = category?.name ?? "Uncategorized";
    const policy = category && category.kind !== "stock" ? (category.refreshPolicy ?? null) : null;

    let policyDue: number | null = null;
    if (policy) {
      policyDue =
        policy.schedule.basis === "warranty"
          ? (asset.warrantyExpiresAt ?? null)
          : asset.purchaseDate === undefined
            ? null
            : addUtcMonths(asset.purchaseDate, policy.schedule.months);
    } else {
      missingPolicyCount += 1;
    }

    const policyDueDay = policyDue === null ? null : isoDate(policyDue);
    const policyFiscalYear = policyDue === null ? null : fiscalYearOf(policyDue, startMonth);
    const policyQuarter = policyDue === null ? null : fiscalQuarterOf(policyDue, startMonth);
    const policyOverdueDays = policyDue === null ? null : Math.floor((now - policyDue) / DAY_MS);

    const purchase =
      asset.purchaseCostMinor !== undefined &&
      asset.purchaseCurrency &&
      !validateMoney(asset.purchaseCostMinor, asset.purchaseCurrency)
        ? { amountMinor: asset.purchaseCostMinor, currency: asset.purchaseCurrency.trim().toUpperCase() }
        : null;
    const replacementPrice = policy?.replacement ?? purchase;

    const purchaseDay = asset.purchaseDate !== undefined ? isoDate(asset.purchaseDate) : null;
    const ageMonths = asset.purchaseDate !== undefined ? elapsedMonths(asset.purchaseDate, now) : null;
    const ageStatus = asset.purchaseDate !== undefined ? ("recorded" as const) : ("missing" as const);
    if (ageStatus === "missing") missingAgeCount += 1;

    let warrantyStatus: HardwareWarrantyState = "missing";
    let warrantyExpiresDay: string | null = null;
    let warrantyDaysRemaining: number | null = null;
    if (asset.warrantyExpiresAt !== undefined) {
      warrantyExpiresDay = isoDate(asset.warrantyExpiresAt);
      warrantyDaysRemaining = Math.ceil((asset.warrantyExpiresAt - now) / DAY_MS);
      if (asset.warrantyExpiresAt < now) warrantyStatus = "expired";
      else if (warrantyDaysRemaining <= WARRANTY_SOON_DAYS) warrantyStatus = "expiring_soon";
      else warrantyStatus = "active";
    } else {
      missingWarrantyCount += 1;
    }

    // Repairs
    const assetRepairs = (repairsByAsset.get(asset._id) ?? []).sort((a, b) => b.openedAt - a.openedAt);
    const repairHistoryStatus =
      coverage.repairs.status === "missing"
        ? ("missing" as const)
        : assetRepairs.length > 0
          ? ("recorded" as const)
          : ("clean" as const);
    let openRepairCount = 0;
    let missingRepairCostCount = 0;
    const spendMap = new Map<string, HardwareCurrencyTotal>();
    for (const rec of assetRepairs) {
      if (rec.status === "open") openRepairCount += 1;
      if (rec.costMinor !== undefined && rec.currency && !validateMoney(rec.costMinor, rec.currency)) {
        const code = rec.currency.trim().toUpperCase();
        const bucket = spendMap.get(code) ?? { currency: code, amountMinor: 0, count: 0 };
        bucket.amountMinor += rec.costMinor;
        bucket.count += 1;
        spendMap.set(code, bucket);
      } else {
        missingRepairCostCount += 1;
      }
    }
    const repairSpendByCurrency = [...spendMap.values()].sort((a, b) => a.currency.localeCompare(b.currency));
    const repairCostSharePct =
      computeRepairCostSharePct(repairSpendByCurrency, purchase?.amountMinor ?? null, purchase?.currency ?? null) ??
      computeRepairCostSharePct(
        repairSpendByCurrency,
        replacementPrice?.amountMinor ?? null,
        replacementPrice?.currency ?? null,
      );
    const repairs: HardwareRepairEvidence[] = assetRepairs
      .slice(0, HARDWARE_REPLACEMENT_MAX_REPAIRS_PER_ASSET)
      .map((rec) => ({
        id: rec._id,
        title: rec.title,
        kind: rec.kind,
        status: rec.status,
        openedDay: isoDate(rec.openedAt),
        closedDay: rec.closedAt ? isoDate(rec.closedAt) : null,
        costMinor: rec.costMinor ?? null,
        currency: rec.currency ? rec.currency.trim().toUpperCase() : null,
      }));

    // Support / Freshdesk tickets
    const rawLinks = (ticketLinksByAsset.get(asset._id) ?? []).sort((a, b) => b.openedAt - a.openedAt);
    const linkedTickets: Array<{ link: Doc<"ticketAssetLinks">; ticket: Doc<"tickets"> }> = [];
    for (const link of rawLinks) {
      const ticket = ticketsById.get(link.ticketId);
      if (ticket && ticket.tenantId === tenantId) {
        linkedTickets.push({ link, ticket });
      }
    }
    const supportHistoryStatus =
      coverage.support.status === "missing"
        ? ("missing" as const)
        : linkedTickets.length > 0
          ? ("recorded" as const)
          : ("clean" as const);
    let qualifyingTicketCount90d = 0;
    let recurringTicketCount90d = 0;
    for (const { ticket } of linkedTickets) {
      if (ticket.openedAt >= windowStart) {
        if (ticketQualifies(ticket.classification)) qualifyingTicketCount90d += 1;
        if (ticketCountsAsRecurring(ticket.classification)) recurringTicketCount90d += 1;
      }
    }
    const openReview = openReviewsByAsset.get(asset._id) ?? null;
    const openReliabilityReview = openReview
      ? {
          id: openReview._id,
          qualifyingTicketCount: openReview.qualifyingTicketCount,
          recurringIncidentCount: openReview.recurringIncidentCount ?? 0,
          openedDay: isoDate(openReview.openedAt),
        }
      : null;

    const tickets: HardwareTicketEvidence[] = linkedTickets
      .slice(0, HARDWARE_REPLACEMENT_MAX_TICKETS_PER_ASSET)
      .map(({ link, ticket }) => {
        const provider = normalizeTicketingProvider(ticket.provider);
        return {
          id: ticket._id,
          ref: ticket.freshdeskTicketId,
          provider,
          providerLabel: TICKETING_PROVIDER_LABELS[provider],
          subject: ticket.subject,
          status: ticket.status,
          classification: ticket.classification,
          openedDay: isoDate(ticket.openedAt),
          qualifying: link.qualifying,
          url: ticket.url ?? null,
        };
      });

    const scored = scoreAssetReplacementSignals({
      status: asset.status,
      condition: asset.condition,
      policyOverdueDays,
      ageMonths,
      warrantyStatus,
      warrantyDaysRemaining,
      repairHistoryStatus,
      repairCount: assetRepairs.length,
      openRepairCount,
      repairCostSharePct,
      supportHistoryStatus,
      totalTicketCount: linkedTickets.length,
      qualifyingTicketCount90d,
      recurringTicketCount90d,
      openReliabilityReview,
    });

    candidates.push({
      assetId: asset._id,
      assetTag: asset.assetTag,
      name: asset.name,
      category: categoryName,
      make: asset.make ?? null,
      model: asset.model ?? null,
      status: asset.status,
      condition: asset.condition,
      costCenter: await resolveCostCenter(asset),
      locationName: asset.locationId ? (locationNameById.get(asset.locationId) ?? null) : null,
      policyBasis: policy ? policy.schedule.basis : null,
      policyMonths: policy?.schedule.basis === "purchase" ? policy.schedule.months : null,
      policyDueDay,
      policyFiscalYear,
      policyQuarter,
      policyOverdueDays,
      replacementEstimateMinor: replacementPrice?.amountMinor ?? null,
      replacementCurrency: replacementPrice?.currency ?? null,
      priceSource: policy?.replacement ? "category" : purchase ? "purchase" : "unknown",
      purchaseDay,
      ageMonths,
      ageStatus,
      purchaseCostMinor: purchase?.amountMinor ?? null,
      purchaseCurrency: purchase?.currency ?? null,
      warrantyExpiresDay,
      warrantyStatus,
      warrantyDaysRemaining,
      repairHistoryStatus,
      repairCount: assetRepairs.length,
      openRepairCount,
      missingRepairCostCount,
      repairSpendByCurrency,
      repairCostSharePct,
      repairs,
      supportHistoryStatus,
      totalTicketCount: linkedTickets.length,
      qualifyingTicketCount90d,
      recurringTicketCount90d,
      openReliabilityReview,
      tickets,
      signalScore: scored.score,
      deterministicSignals: scored.signals,
    });
  }

  candidates.sort(
    (left, right) =>
      right.signalScore - left.signalScore ||
      (left.policyDueDay ?? "9999-12-31").localeCompare(right.policyDueDay ?? "9999-12-31") ||
      left.assetTag.localeCompare(right.assetTag),
  );

  const selected = candidates.slice(0, HARDWARE_REPLACEMENT_MAX_ASSETS);
  return {
    generatedAt: now,
    today,
    fiscalYearStartMonth: startMonth,
    currentFiscalYear,
    totalOwnedAssets,
    evaluatedAssets: selected.length,
    truncated: totalOwnedAssets > selected.length,
    coverage,
    missingAgeCount,
    missingWarrantyCount,
    missingPolicyCount,
    assets: selected,
  };
}

/** Redacts support ticket records if a viewer lacks `support.read` or the Support module was turned off. */
function redactSnapshotForCaller(
  snapshot: HardwareReplacementSnapshot | null,
  result: HardwareReplacementResult | null,
  canViewSupport: boolean,
): { snapshot: HardwareReplacementSnapshot | null; result: HardwareReplacementResult | null } {
  if (canViewSupport || !snapshot) return { snapshot, result };
  const redactedSnapshot: HardwareReplacementSnapshot = {
    ...snapshot,
    coverage: {
      ...snapshot.coverage,
      support: {
        status: "missing",
        reason: "Support history is hidden because Support is off or your role cannot view tickets.",
        providers: [],
        companyTicketCount: 0,
      },
    },
    assets: snapshot.assets.map((asset) => ({
      ...asset,
      supportHistoryStatus: "missing",
      totalTicketCount: 0,
      qualifyingTicketCount90d: 0,
      recurringTicketCount90d: 0,
      openReliabilityReview: null,
      tickets: [],
    })),
  };
  const redactedResult: HardwareReplacementResult | null = result
    ? {
        ...result,
        recommendations: result.recommendations.map((rec) => ({ ...rec, ticketIds: [] })),
      }
    : null;
  return { snapshot: redactedSnapshot, result: redactedResult };
}

/**
 * Status, history coverage, and recent AI hardware replacement runs for the
 * Hardware refresh forecast view.
 */
export const status = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireReplacementAccess(ctx, "read", "hardware_replacements.status");
    const tenantId = access.company._id;
    const now = Date.now();
    const canManage = access.permissions.includes("assets.write");
    const canReadSupport = access.permissions.includes("support.read");
    const ai = await resolveAiFor(ctx, tenantId, "hardwareReplacements");

    const { coverage } = await detectHistoryCoverage(ctx, access.company, access.modules, canReadSupport, now);

    const recent = await ctx.db
      .query("hardwareReplacementRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(RECENT_CAP);

    const ownedSample = await ctx.db
      .query("assets")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(ASSET_SCAN_CAP);
    const ownedCount = ownedSample.filter(
      (asset) => isOwnedAsset(asset.ownership) && asset.status !== "retired" && asset.status !== "lost",
    ).length;

    let disabledReason: string | null = null;
    if (!canManage) {
      disabledReason = "Editing assets is required to run or update hardware replacement recommendations.";
    } else if (!ai.enabled) {
      disabledReason = ai.reason;
    }

    const recentRuns = recent.map(presentRunSummary);
    return {
      enabled: canManage && ai.enabled,
      canManage,
      aiConfigured: ai.enabled,
      readBy: ai.enabled ? `${ai.call.provider}:${ai.call.model}` : null,
      disabledReason,
      coverage,
      ownedAssetCount: ownedCount,
      latestRun: recentRuns[0] ?? null,
      recentRuns,
    };
  },
});

/** Full view of one hardware replacement run, including policy dates, supporting records, and human decisions. */
export const get = query({
  args: { runId: v.id("hardwareReplacementRuns") },
  handler: async (ctx, args) => {
    const access = await requireReplacementAccess(ctx, "read", "hardware_replacements.view");
    const tenantId = access.company._id;
    const row = await ctx.db.get(args.runId);
    if (!row || row.tenantId !== tenantId) return null;

    const rawSnapshot = parseSnapshot(row.snapshotJson);
    const rawResult = parseResult(row.resultJson);
    const canViewSupport = hasFeature(access.modules, "support") && access.permissions.includes("support.read");
    const { snapshot, result } = redactSnapshotForCaller(rawSnapshot, rawResult, canViewSupport);
    const decisions = parseDecisions(row.decisionsJson);
    const summary = snapshot ? buildDeterministicReplacementSummary(snapshot) : null;

    return {
      run: {
        ...presentRunSummary(row),
        manualNotes: row.manualNotes ?? "",
      },
      snapshot,
      summary,
      result,
      decisions,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

/** Starts a new AI hardware replacement prioritization run using the company's configured AI provider. */
export const start = mutation({
  args: { manualNotes: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireReplacementAccess(ctx, "write", "hardware_replacements.start");
    const tenantId = access.company._id;

    const ai = await resolveAiFor(ctx, tenantId, "hardwareReplacements");
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }

    const latest = await ctx.db
      .query("hardwareReplacementRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .first();
    const now = Date.now();
    if (latest && latest.status === "running" && now - latest.updatedAt < STALE_RUN_MS) {
      throw itamError("CONFLICT", "A hardware replacement analysis is already running.");
    }

    const limitMessage = "Too many hardware replacement analyses right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `hw-replace:user:${access.user._id}`, windowMs: 60_000, max: 5, message: limitMessage },
        { key: `hw-replace:company:${tenantId}`, windowMs: 60_000, max: 20, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    const snapshot = await buildCompanyHardwareSnapshot(ctx, access);
    if (snapshot.assets.length === 0) {
      throw itamError(
        "BAD_REQUEST",
        "Add at least one active owned asset before running hardware replacement recommendations.",
      );
    }

    const manualNotes = args.manualNotes?.trim().slice(0, MANUAL_NOTES_MAX) || undefined;
    const includesSupportHistory = snapshot.coverage.support.status === "available";
    const includesRepairHistory = snapshot.coverage.repairs.status === "available";

    const runId = await ctx.db.insert("hardwareReplacementRuns", {
      tenantId,
      status: "running",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      snapshotJson: JSON.stringify(snapshot),
      ...(manualNotes ? { manualNotes } : {}),
      includesSupportHistory,
      includesRepairHistory,
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.hardwareReplacementsAnalyze.run, { runId });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "hardware_replacements.started",
      entityTable: "hardwareReplacementRuns",
      entityId: runId,
      afterJson: JSON.stringify({
        evaluatedAssets: snapshot.evaluatedAssets,
        repairHistory: snapshot.coverage.repairs.status,
        supportHistory: snapshot.coverage.support.status,
      }),
    });
    return { runId };
  },
});

/** Retries a failed (or refreshes a completed) run without losing manual notes or human replacement decisions. */
export const retry = mutation({
  args: { runId: v.id("hardwareReplacementRuns") },
  handler: async (ctx, args) => {
    const access = await requireReplacementAccess(ctx, "write", "hardware_replacements.retry");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "Hardware replacement analysis was not found.",
    );

    const now = Date.now();
    if (row.status === "running" && now - row.updatedAt < STALE_RUN_MS) {
      return { runId: row._id };
    }

    const ai = await resolveAiFor(ctx, tenantId, "hardwareReplacements");
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }

    const limitMessage = "Too many hardware replacement analyses right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `hw-replace:user:${access.user._id}`, windowMs: 60_000, max: 5, message: limitMessage },
        { key: `hw-replace:company:${tenantId}`, windowMs: 60_000, max: 20, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    const snapshot = await buildCompanyHardwareSnapshot(ctx, access);
    if (snapshot.assets.length === 0) {
      throw itamError(
        "BAD_REQUEST",
        "Add at least one active owned asset before running hardware replacement recommendations.",
      );
    }

    await ctx.db.patch(row._id, {
      status: "running",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      error: undefined,
      snapshotJson: JSON.stringify(snapshot),
      includesSupportHistory: snapshot.coverage.support.status === "available",
      includesRepairHistory: snapshot.coverage.repairs.status === "available",
      requestedByUserId: access.user._id,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.hardwareReplacementsAnalyze.run, { runId: row._id });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "hardware_replacements.retried",
      entityTable: "hardwareReplacementRuns",
      entityId: row._id,
    });
    return { runId: row._id };
  },
});

/**
 * Records a human replacement decision (`open`, `planned`, `dismissed`),
 * optional target quarter, and note for one asset recommendation. Never
 * modifies the asset record automatically.
 */
export const updateDecision = mutation({
  args: {
    runId: v.id("hardwareReplacementRuns"),
    recommendationId: v.string(),
    status: decisionStatusValidator,
    plannedQuarter: v.optional(v.union(v.string(), v.null())),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireReplacementAccess(ctx, "write", "hardware_replacements.decide");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "Hardware replacement analysis was not found.",
    );

    const result = parseResult(row.resultJson);
    const snapshot = parseSnapshot(row.snapshotJson);
    const matchesResult = Boolean(result?.recommendations.some((item) => item.id === args.recommendationId));
    const matchesSnapshot = Boolean(
      snapshot?.assets.some((asset) => `asset:${asset.assetId}` === args.recommendationId),
    );
    if (!matchesResult && !matchesSnapshot) {
      throw itamError("NOT_FOUND", "Asset recommendation was not found in this analysis.");
    }

    const decisions = parseDecisions(row.decisionsJson);
    const cleanedQuarter = args.plannedQuarter?.trim().slice(0, HARDWARE_REPLACEMENT_QUARTER_MAX) || null;
    const cleanedNote = args.note?.trim().slice(0, HARDWARE_REPLACEMENT_NOTE_MAX) || null;
    decisions[args.recommendationId] = {
      status: args.status as HardwareReplacementDecisionStatus,
      plannedQuarter: args.status === "planned" ? cleanedQuarter : null,
      note: cleanedNote,
      updatedAt: Date.now(),
      updatedByName: access.user.displayName,
    };

    await ctx.db.patch(row._id, {
      decisionsJson: JSON.stringify(decisions),
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "hardware_replacements.decision_saved",
      entityTable: "hardwareReplacementRuns",
      entityId: row._id,
      afterJson: JSON.stringify({
        recommendationId: args.recommendationId,
        status: args.status,
        plannedQuarter: args.status === "planned" ? cleanedQuarter : null,
      }),
    });
    return { ok: true };
  },
});

/** Saves run-level manual planning notes (preserved across retries and provider failures). */
export const updateManualNotes = mutation({
  args: {
    runId: v.id("hardwareReplacementRuns"),
    manualNotes: v.string(),
  },
  handler: async (ctx, args) => {
    const access = await requireReplacementAccess(ctx, "write", "hardware_replacements.notes");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "Hardware replacement analysis was not found.",
    );
    const cleaned = args.manualNotes.trim().slice(0, MANUAL_NOTES_MAX);
    await ctx.db.patch(row._id, {
      manualNotes: cleaned || undefined,
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "hardware_replacements.notes_updated",
      entityTable: "hardwareReplacementRuns",
      entityId: row._id,
    });
    return { ok: true };
  },
});

/**
 * Re-verifies active company, `reports` module, optional `support`/`maintenance`
 * access matching the snapshot, requester role, all-locations scope, and the
 * `hardwareReplacements` AI opt-in immediately before calling any AI provider.
 */
export const loadForRun = internalQuery({
  args: { runId: v.id("hardwareReplacementRuns") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.runId);
    if (!row || row.status !== "running") return null;

    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "This company is suspended.", snapshotJson: null };
    }
    const modules = await loadModules(ctx, row.tenantId);
    if (!hasFeature(modules, "reports")) {
      return { ai: null, aiDisabledReason: "Reports and budgets is turned off for this company.", snapshotJson: null };
    }
    if (row.includesRepairHistory && !hasFeature(modules, "maintenance")) {
      return {
        ai: null,
        aiDisabledReason: "Maintenance was turned off while this analysis was queued. Start the analysis again.",
        snapshotJson: null,
      };
    }
    if (row.includesSupportHistory && !hasFeature(modules, "support")) {
      return {
        ai: null,
        aiDisabledReason: "Support was turned off while this analysis was queued. Start the analysis again.",
        snapshotJson: null,
      };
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
    if (
      !permissions.includes("reports.read") ||
      !permissions.includes("assets.read") ||
      !permissions.includes("assets.write")
    ) {
      return {
        ai: null,
        aiDisabledReason: "The requesting user no longer has permission to run hardware replacement recommendations.",
        snapshotJson: null,
      };
    }
    if (row.includesSupportHistory && !permissions.includes("support.read")) {
      return {
        ai: null,
        aiDisabledReason: "The requesting user no longer has permission to view support tickets. Start the analysis again.",
        snapshotJson: null,
      };
    }
    const scope = await loadLocationScope(ctx, { user: requester, permissions });
    if (!scope.all) {
      return {
        ai: null,
        aiDisabledReason: "Hardware replacement recommendations cover every location, so they need access to all locations.",
        snapshotJson: null,
      };
    }

    const ai = await resolveAiFor(ctx, row.tenantId, "hardwareReplacements");
    if (!ai.enabled) {
      return { ai: null, aiDisabledReason: ai.reason, snapshotJson: null };
    }
    if (row.readBy !== `${ai.call.provider}:${ai.call.model}`) {
      return {
        ai: null,
        aiDisabledReason: "The AI provider or model changed. Start the analysis again.",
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
    runId: v.id("hardwareReplacementRuns"),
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
