import type { AssetCondition, AssetStatus } from "./model";

export const HARDWARE_REPLACEMENT_PRIORITIES = ["urgent", "high", "moderate", "watch"] as const;
export type HardwareReplacementPriority = (typeof HARDWARE_REPLACEMENT_PRIORITIES)[number];

export const HARDWARE_REPLACEMENT_PRIORITY_LABELS: Record<HardwareReplacementPriority, string> = {
  urgent: "Urgent",
  high: "High",
  moderate: "Moderate",
  watch: "Watch",
};

export const HARDWARE_REPLACEMENT_DECISIONS = ["open", "planned", "dismissed"] as const;
export type HardwareReplacementDecisionStatus = (typeof HARDWARE_REPLACEMENT_DECISIONS)[number];

export const HARDWARE_REPLACEMENT_DECISION_LABELS: Record<HardwareReplacementDecisionStatus, string> = {
  open: "Needs review",
  planned: "Plan replacement",
  dismissed: "Keep current schedule",
};

export const HARDWARE_WARRANTY_STATES = ["active", "expiring_soon", "expired", "missing"] as const;
export type HardwareWarrantyState = (typeof HARDWARE_WARRANTY_STATES)[number];

export const HARDWARE_HISTORY_AVAILABILITY = ["available", "missing"] as const;
export type HardwareHistoryAvailability = (typeof HARDWARE_HISTORY_AVAILABILITY)[number];

export const HARDWARE_ASSET_HISTORY_STATES = ["recorded", "clean", "missing"] as const;
export type HardwareAssetHistoryState = (typeof HARDWARE_ASSET_HISTORY_STATES)[number];

/** Maximum assets sent to the AI provider per run (selected by deterministic signal score). */
export const HARDWARE_REPLACEMENT_MAX_ASSETS = 80;
/** Maximum recommendations kept from one AI run. */
export const HARDWARE_REPLACEMENT_MAX_RECOMMENDATIONS = 40;
/** Maximum repair and ticket records retained per asset in the snapshot. */
export const HARDWARE_REPLACEMENT_MAX_REPAIRS_PER_ASSET = 8;
export const HARDWARE_REPLACEMENT_MAX_TICKETS_PER_ASSET = 8;
export const HARDWARE_REPLACEMENT_OVERVIEW_MAX = 600;
export const HARDWARE_REPLACEMENT_TEXT_MAX = 320;
export const HARDWARE_REPLACEMENT_NOTE_MAX = 600;
export const HARDWARE_REPLACEMENT_QUARTER_MAX = 32;

export type HardwareCurrencyTotal = {
  currency: string;
  amountMinor: number;
  count: number;
};

export type HardwareRepairEvidence = {
  id: string;
  title: string;
  kind: "repair" | "maintenance" | "upgrade" | "inspection";
  status: "open" | "done" | "cancelled";
  openedDay: string;
  closedDay: string | null;
  costMinor: number | null;
  currency: string | null;
};

export type HardwareTicketEvidence = {
  id: string;
  ref: string;
  provider: string;
  providerLabel: string;
  subject: string;
  status: string;
  classification: string;
  openedDay: string;
  qualifying: boolean;
  url: string | null;
};

export type HardwareReliabilitySummary = {
  id: string;
  qualifyingTicketCount: number;
  recurringIncidentCount: number;
  openedDay: string;
};

export type HardwareHistoryCoverage = {
  repairs: {
    status: HardwareHistoryAvailability;
    reason: string;
    companyRecordCount: number;
  };
  support: {
    status: HardwareHistoryAvailability;
    reason: string;
    providers: string[];
    companyTicketCount: number;
  };
};

export type HardwareAssetEvidenceSnapshot = {
  assetId: string;
  assetTag: string;
  name: string;
  category: string;
  make: string | null;
  model: string | null;
  status: AssetStatus;
  condition: AssetCondition;
  costCenter: string | null;
  locationName: string | null;
  /** Policy-based refresh dates from category refresh policies (#149). */
  policyBasis: "purchase" | "warranty" | null;
  policyMonths: number | null;
  policyDueDay: string | null;
  policyFiscalYear: number | null;
  policyQuarter: number | null;
  policyOverdueDays: number | null;
  replacementEstimateMinor: number | null;
  replacementCurrency: string | null;
  priceSource: "category" | "purchase" | "unknown";
  /** Age & purchase evidence. */
  purchaseDay: string | null;
  ageMonths: number | null;
  ageStatus: "recorded" | "missing";
  purchaseCostMinor: number | null;
  purchaseCurrency: string | null;
  /** Warranty evidence. */
  warrantyExpiresDay: string | null;
  warrantyStatus: HardwareWarrantyState;
  warrantyDaysRemaining: number | null;
  /** Repair history evidence (missing vs clean vs recorded). */
  repairHistoryStatus: HardwareAssetHistoryState;
  repairCount: number;
  openRepairCount: number;
  missingRepairCostCount: number;
  repairSpendByCurrency: HardwareCurrencyTotal[];
  /** Share of original purchase or replacement price spent on repairs in the same currency, or null when incomparable. */
  repairCostSharePct: number | null;
  repairs: HardwareRepairEvidence[];
  /** Support ticket history evidence (missing vs clean vs recorded). */
  supportHistoryStatus: HardwareAssetHistoryState;
  totalTicketCount: number;
  qualifyingTicketCount90d: number;
  recurringTicketCount90d: number;
  openReliabilityReview: HardwareReliabilitySummary | null;
  tickets: HardwareTicketEvidence[];
  /** Deterministic pre-ranking score and factual signals. */
  signalScore: number;
  deterministicSignals: string[];
};

export type HardwareReplacementSnapshot = {
  generatedAt: number;
  today: string;
  fiscalYearStartMonth: number;
  currentFiscalYear: number;
  totalOwnedAssets: number;
  evaluatedAssets: number;
  truncated: boolean;
  coverage: HardwareHistoryCoverage;
  missingAgeCount: number;
  missingWarrantyCount: number;
  missingPolicyCount: number;
  assets: HardwareAssetEvidenceSnapshot[];
};

export type RawHardwareReplacementRecommendation = {
  assetId: string;
  priority: HardwareReplacementPriority;
  summary: string;
  reasons: string[];
  recommendedTiming: string;
  recommendedAction: string;
  repairIds: string[];
  ticketIds: string[];
  dataGaps: string[];
};

export type RawHardwareReplacementAnalysis = {
  overview: string;
  caveats: string[];
  recommendations: RawHardwareReplacementRecommendation[];
};

export type HardwareReplacementRecommendation = {
  id: string;
  assetId: string;
  priority: HardwareReplacementPriority;
  summary: string;
  reasons: string[];
  recommendedTiming: string;
  recommendedAction: string;
  repairIds: string[];
  ticketIds: string[];
  dataGaps: string[];
};

export type HardwareReplacementResult = {
  overview: string;
  caveats: string[];
  recommendations: HardwareReplacementRecommendation[];
};

export type HardwareReplacementDecision = {
  status: HardwareReplacementDecisionStatus;
  plannedQuarter: string | null;
  note: string | null;
  updatedAt: number;
  updatedByName: string;
};

export type DeterministicReplacementSummary = {
  totalOwnedAssets: number;
  evaluatedAssets: number;
  overduePolicyCount: number;
  dueWithinYearCount: number;
  expiredWarrantyCount: number;
  expiringWarrantyCount: number;
  withRepairsCount: number;
  withSupportTicketsCount: number;
  openReliabilityReviewCount: number;
  cleanTrackedCount: number;
  missingAgeCount: number;
  missingWarrantyCount: number;
  missingPolicyCount: number;
};

function cleanText(value: string | null | undefined, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanStringList(items: readonly string[] | undefined, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const cleaned = cleanText(item, maxLen);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Computes repair spend as a percentage of purchase cost (or replacement
 * estimate) ONLY when currencies match and cost > 0. Never converts currencies.
 */
export function computeRepairCostSharePct(
  repairSpendByCurrency: readonly HardwareCurrencyTotal[],
  referenceMinor: number | null,
  referenceCurrency: string | null,
): number | null {
  if (referenceMinor === null || referenceMinor <= 0 || !referenceCurrency) return null;
  const code = referenceCurrency.trim().toUpperCase();
  const sameCurrency = repairSpendByCurrency.find((row) => row.currency.toUpperCase() === code);
  if (!sameCurrency || sameCurrency.amountMinor <= 0) return null;
  return Math.round((sameCurrency.amountMinor / referenceMinor) * 100);
}

/**
 * Deterministic risk score & factual signal list used to select the highest-signal
 * assets for AI prioritization and to provide an audit-ready baseline even if AI fails.
 */
export function scoreAssetReplacementSignals(
  input: Pick<
    HardwareAssetEvidenceSnapshot,
    | "status"
    | "condition"
    | "policyOverdueDays"
    | "ageMonths"
    | "warrantyStatus"
    | "warrantyDaysRemaining"
    | "repairHistoryStatus"
    | "repairCount"
    | "openRepairCount"
    | "repairCostSharePct"
    | "supportHistoryStatus"
    | "totalTicketCount"
    | "qualifyingTicketCount90d"
    | "recurringTicketCount90d"
    | "openReliabilityReview"
  >,
): { score: number; signals: string[] } {
  let score = 0;
  const signals: string[] = [];

  if (input.policyOverdueDays !== null) {
    if (input.policyOverdueDays > 0) {
      score += 35 + Math.min(25, Math.floor(input.policyOverdueDays / 30) * 3);
      signals.push(`Past policy refresh date by ${input.policyOverdueDays} day${input.policyOverdueDays === 1 ? "" : "s"}.`);
    } else if (input.policyOverdueDays >= -180) {
      score += 18;
      signals.push(`Due for policy refresh within ${Math.max(1, Math.ceil(Math.abs(input.policyOverdueDays) / 30))} months.`);
    } else if (input.policyOverdueDays >= -365) {
      score += 8;
    }
  }

  if (input.ageMonths !== null) {
    if (input.ageMonths >= 48) {
      score += 20;
      signals.push(`Device age is ${input.ageMonths} months.`);
    } else if (input.ageMonths >= 36) {
      score += 10;
      signals.push(`Device age is ${input.ageMonths} months.`);
    }
  }

  if (input.warrantyStatus === "expired") {
    score += 14;
    signals.push("Warranty has expired.");
  } else if (input.warrantyStatus === "expiring_soon") {
    score += 8;
    signals.push(
      input.warrantyDaysRemaining !== null
        ? `Warranty expires in ${input.warrantyDaysRemaining} day${input.warrantyDaysRemaining === 1 ? "" : "s"}.`
        : "Warranty expires within 90 days.",
    );
  }

  if (input.repairHistoryStatus === "recorded") {
    if (input.openRepairCount > 0 || input.status === "in_repair") {
      score += 22;
      signals.push(
        input.openRepairCount > 0
          ? `${input.openRepairCount} open repair record${input.openRepairCount === 1 ? "" : "s"}.`
          : "Currently in repair.",
      );
    }
    if (input.repairCount >= 2) {
      score += Math.min(24, input.repairCount * 8);
      signals.push(`${input.repairCount} repair or maintenance records logged.`);
    } else if (input.repairCount === 1) {
      score += 6;
      signals.push("1 repair or maintenance record logged.");
    }
    if (input.repairCostSharePct !== null && input.repairCostSharePct >= 30) {
      score += input.repairCostSharePct >= 50 ? 25 : 14;
      signals.push(`Recorded repair spend equals ${input.repairCostSharePct}% of asset reference cost.`);
    }
  }

  if (input.supportHistoryStatus === "recorded") {
    if (input.openReliabilityReview) {
      score += 30;
      signals.push(
        `Open reliability review (${input.openReliabilityReview.qualifyingTicketCount} qualifying tickets, ${input.openReliabilityReview.recurringIncidentCount} recurring).`,
      );
    }
    if (input.recurringTicketCount90d >= 2) {
      score += 22;
      signals.push(`${input.recurringTicketCount90d} recurring hardware/reliability tickets in the last 90 days.`);
    } else if (input.qualifyingTicketCount90d >= 2) {
      score += 14;
      signals.push(`${input.qualifyingTicketCount90d} qualifying support tickets in the last 90 days.`);
    } else if (input.totalTicketCount >= 3) {
      score += 10;
      signals.push(`${input.totalTicketCount} linked support tickets on record.`);
    }
  }

  if (input.condition === "poor" || input.condition === "damaged") {
    score += 18;
    signals.push(`Recorded condition is ${input.condition}.`);
  }

  return { score, signals };
}

/** Deterministic summary of the snapshot, displayed alongside AI advice and preserved if AI fails. */
export function buildDeterministicReplacementSummary(
  snapshot: HardwareReplacementSnapshot,
): DeterministicReplacementSummary {
  let overduePolicyCount = 0;
  let dueWithinYearCount = 0;
  let expiredWarrantyCount = 0;
  let expiringWarrantyCount = 0;
  let withRepairsCount = 0;
  let withSupportTicketsCount = 0;
  let openReliabilityReviewCount = 0;
  let cleanTrackedCount = 0;

  for (const asset of snapshot.assets) {
    if (asset.policyOverdueDays !== null) {
      if (asset.policyOverdueDays > 0) overduePolicyCount += 1;
      else if (asset.policyOverdueDays >= -365) dueWithinYearCount += 1;
    }
    if (asset.warrantyStatus === "expired") expiredWarrantyCount += 1;
    else if (asset.warrantyStatus === "expiring_soon") expiringWarrantyCount += 1;
    if (asset.repairHistoryStatus === "recorded") withRepairsCount += 1;
    if (asset.supportHistoryStatus === "recorded") withSupportTicketsCount += 1;
    if (asset.openReliabilityReview) openReliabilityReviewCount += 1;
    if (
      asset.ageStatus === "recorded" &&
      asset.warrantyStatus !== "missing" &&
      asset.repairHistoryStatus === "clean" &&
      asset.supportHistoryStatus === "clean"
    ) {
      cleanTrackedCount += 1;
    }
  }

  return {
    totalOwnedAssets: snapshot.totalOwnedAssets,
    evaluatedAssets: snapshot.evaluatedAssets,
    overduePolicyCount,
    dueWithinYearCount,
    expiredWarrantyCount,
    expiringWarrantyCount,
    withRepairsCount,
    withSupportTicketsCount,
    openReliabilityReviewCount,
    cleanTrackedCount,
    missingAgeCount: snapshot.missingAgeCount,
    missingWarrantyCount: snapshot.missingWarrantyCount,
    missingPolicyCount: snapshot.missingPolicyCount,
  };
}

/** Deterministic per-asset missing-history notes so missing data is never mistaken for a clean record. */
export function assetMissingHistoryGaps(asset: HardwareAssetEvidenceSnapshot): string[] {
  const gaps: string[] = [];
  if (asset.ageStatus === "missing") {
    gaps.push("Purchase date is missing — device age could not be calculated.");
  }
  if (asset.warrantyStatus === "missing") {
    gaps.push("Warranty end date is missing — coverage status is unknown.");
  }
  if (asset.repairHistoryStatus === "missing") {
    gaps.push("Repair history is unavailable — do not treat this asset as repair-free.");
  } else if (asset.missingRepairCostCount > 0) {
    gaps.push(
      `${asset.missingRepairCostCount} repair record${asset.missingRepairCostCount === 1 ? " is" : "s are"} missing a cost amount.`,
    );
  }
  if (asset.supportHistoryStatus === "missing") {
    gaps.push("Support ticket history is unavailable — do not treat this asset as trouble-free.");
  }
  return gaps;
}

const PRIORITY_RANK: Record<HardwareReplacementPriority, number> = {
  urgent: 4,
  high: 3,
  moderate: 2,
  watch: 1,
};

/**
 * Grounds and normalizes an AI provider's hardware replacement recommendations
 * strictly against the server-built snapshot:
 * - Drops hallucinated asset IDs and deduplicates by asset.
 * - Filters `repairIds` and `ticketIds` strictly to real records on that asset.
 * - Always merges deterministic missing-history gaps so missing history is
 *   never presented as a clean record.
 * - Adds deterministic company-level coverage caveats when repair or support
 *   history is unavailable.
 */
export function normalizeHardwareReplacementResult(
  raw: RawHardwareReplacementAnalysis,
  snapshot: HardwareReplacementSnapshot,
): HardwareReplacementResult {
  const assetById = new Map(snapshot.assets.map((asset) => [asset.assetId, asset]));
  const caveats = cleanStringList(raw.caveats, 8, HARDWARE_REPLACEMENT_TEXT_MAX);
  const addCaveat = (message: string) => {
    const cleaned = cleanText(message, HARDWARE_REPLACEMENT_TEXT_MAX);
    if (!cleaned) return;
    if (!caveats.some((item) => item.toLowerCase() === cleaned.toLowerCase())) {
      caveats.push(cleaned);
    }
  };
  if (snapshot.coverage.repairs.status === "missing") {
    addCaveat(snapshot.coverage.repairs.reason);
  }
  if (snapshot.coverage.support.status === "missing") {
    addCaveat(snapshot.coverage.support.reason);
  }
  if (snapshot.truncated) {
    addCaveat(
      `Evaluated the ${snapshot.evaluatedAssets} highest-signal owned devices out of ${snapshot.totalOwnedAssets} active owned assets.`,
    );
  }

  const seenAssets = new Set<string>();
  const recommendations: HardwareReplacementRecommendation[] = [];

  for (const item of Array.isArray(raw.recommendations) ? raw.recommendations : []) {
    const asset = assetById.get(item.assetId);
    if (!asset || seenAssets.has(asset.assetId)) continue;
    seenAssets.add(asset.assetId);

    const priority: HardwareReplacementPriority = (HARDWARE_REPLACEMENT_PRIORITIES as readonly string[]).includes(
      item.priority,
    )
      ? item.priority
      : "moderate";

    const validRepairIds = new Set(asset.repairs.map((repair) => repair.id));
    const repairIds =
      asset.repairHistoryStatus === "recorded"
        ? [...new Set((Array.isArray(item.repairIds) ? item.repairIds : []).filter((id) => validRepairIds.has(id)))]
        : [];
    // If the asset has logged repairs and the model omitted explicit IDs, link the top supporting records deterministically.
    const groundedRepairIds =
      repairIds.length > 0 || asset.repairHistoryStatus !== "recorded"
        ? repairIds
        : asset.repairs.slice(0, 3).map((repair) => repair.id);

    const validTicketIds = new Set(asset.tickets.map((ticket) => ticket.id));
    const ticketIds =
      asset.supportHistoryStatus === "recorded"
        ? [...new Set((Array.isArray(item.ticketIds) ? item.ticketIds : []).filter((id) => validTicketIds.has(id)))]
        : [];
    const groundedTicketIds =
      ticketIds.length > 0 || asset.supportHistoryStatus !== "recorded"
        ? ticketIds
        : asset.tickets.slice(0, 3).map((ticket) => ticket.id);

    const reasons = cleanStringList(item.reasons, 6, HARDWARE_REPLACEMENT_TEXT_MAX);
    const finalReasons = reasons.length > 0 ? reasons : asset.deterministicSignals.slice(0, 4);
    if (finalReasons.length === 0) continue;

    const deterministicGaps = assetMissingHistoryGaps(asset);
    const dataGaps = cleanStringList([...deterministicGaps, ...(Array.isArray(item.dataGaps) ? item.dataGaps : [])], 6, HARDWARE_REPLACEMENT_TEXT_MAX);

    const summary =
      cleanText(item.summary, HARDWARE_REPLACEMENT_TEXT_MAX) ||
      finalReasons[0] ||
      `${asset.assetTag} has replacement risk signals to review.`;
    const recommendedTiming =
      cleanText(item.recommendedTiming, 140) ||
      (asset.policyDueDay
        ? `Review against policy due date ${asset.policyDueDay}`
        : "Review timing with the asset owner");
    const recommendedAction =
      cleanText(item.recommendedAction, HARDWARE_REPLACEMENT_TEXT_MAX) ||
      "Review supporting records and decide whether to plan a replacement or keep the current schedule.";

    recommendations.push({
      id: `asset:${asset.assetId}`,
      assetId: asset.assetId,
      priority,
      summary,
      reasons: finalReasons,
      recommendedTiming,
      recommendedAction,
      repairIds: groundedRepairIds,
      ticketIds: groundedTicketIds,
      dataGaps,
    });
  }

  recommendations.sort((left, right) => {
    const priorityDiff = PRIORITY_RANK[right.priority] - PRIORITY_RANK[left.priority];
    if (priorityDiff !== 0) return priorityDiff;
    const leftAsset = assetById.get(left.assetId);
    const rightAsset = assetById.get(right.assetId);
    const scoreDiff = (rightAsset?.signalScore ?? 0) - (leftAsset?.signalScore ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return (leftAsset?.assetTag ?? "").localeCompare(rightAsset?.assetTag ?? "");
  });

  const capped = recommendations.slice(0, HARDWARE_REPLACEMENT_MAX_RECOMMENDATIONS);
  const overview =
    cleanText(raw.overview, HARDWARE_REPLACEMENT_OVERVIEW_MAX) ||
    (capped.length > 0
      ? `Prioritized ${capped.length} device${capped.length === 1 ? "" : "s"} for replacement review alongside policy refresh dates.`
      : "No devices currently show strong early-replacement signals beyond the policy-based forecast.");

  return {
    overview,
    caveats: caveats.slice(0, 8),
    recommendations: capped,
  };
}
