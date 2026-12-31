/**
 * Shared types, deterministic monthly report totals, period comparability
 * checks, strict AI claim grounding, and editable Markdown/PDF exporters for
 * #220 ("Generate executive summaries for monthly reports").
 *
 * Pure module with zero Convex/DOM dependencies so server, web, and mobile
 * share identical math, currency separation, fiscal period handling, and
 * review/export formatting.
 */

import { monthPeriodLabel, tablesPdf } from "./monthEnd";
import { formatMinor } from "./reporting";

export const MONTHLY_SUMMARY_SECTION_KEYS = ["spending", "inventory", "budgets", "risks"] as const;
export type MonthlySummarySectionKey = (typeof MONTHLY_SUMMARY_SECTION_KEYS)[number];

export const MONTHLY_SUMMARY_SECTION_LABELS: Record<MonthlySummarySectionKey, string> = {
  spending: "Spending",
  inventory: "Inventory changes",
  budgets: "Budget variances",
  risks: "Upcoming risks",
};

export const MONTHLY_SUMMARY_STATUSES = ["draft", "running", "ready", "approved", "failed"] as const;
export type MonthlySummaryStatus = (typeof MONTHLY_SUMMARY_STATUSES)[number];

export const MONTHLY_SUMMARY_STATUS_LABELS: Record<MonthlySummaryStatus, string> = {
  draft: "Draft",
  running: "Drafting with AI",
  ready: "Ready for review",
  approved: "Reviewed & ready to share",
  failed: "AI draft failed",
};

export const MONTHLY_SUMMARY_FIELD_MAX = 2000;
export const MONTHLY_SUMMARY_TITLE_MAX = 160;
export const MONTHLY_SUMMARY_NOTES_MAX = 2000;
export const MONTHLY_SUMMARY_MAX_CLAIMS = 20;

export type CurrencyBucket = {
  currency: string;
  amountMinor: number;
  count: number;
};

export type MonthlySpendingSnapshot = {
  invoicesAvailable: boolean;
  invoicesByCurrency: CurrencyBucket[];
  invoiceCount: number;
  invoicesMissingAmount: number;
  assetPurchasesByCurrency: CurrencyBucket[];
  assetPurchaseCount: number;
  assetPurchasesMissingCost: number;
  assetSalesByCurrency: CurrencyBucket[];
  assetSaleCount: number;
  assetSalesMissingProceeds: number;
};

export type MonthlyInventorySnapshot = {
  inventoryAvailable: boolean;
  assetsAddedCount: number;
  assetsArchivedCount: number;
  assetsDisposedCount: number;
  activeAssetsAtEnd: number;
  activeAssetsMissingCost: number;
  stockReceiptsCount: number;
  stockReceiptsUnits: number;
  stockIssuesCount: number;
  stockIssuesUnits: number;
  stockReturnsCount: number;
  stockAdjustmentsCount: number;
  stockNetUnitChange: number;
  stockItemsAtEnd: number;
  stockUnitsAtEnd: number;
  stockItemsMissingCost: number;
};

export type MonthlyBudgetVarianceRow = {
  costCenter: string;
  currency: string;
  budgetMinor: number | null;
  actualMinor: number;
  proceedsMinor: number;
  netSpendMinor: number;
  remainingMinor: number | null;
  variancePct: number | null;
  overBudget: boolean;
  assetCount: number;
};

export type MonthlyBudgetsSnapshot = {
  fiscalYear: number;
  fiscalQuarter: number;
  fiscalYearStartMonth: number;
  fiscalStartDay: string;
  fiscalEndDay: string;
  rows: MonthlyBudgetVarianceRow[];
  unassignedSpendByCurrency: CurrencyBucket[];
  missingCostAssets: number;
  configuredBudgetCount: number;
  overBudgetCount: number;
  capped: boolean;
};

export type MonthlyRiskModuleStatus = "available" | "module_off" | "no_permission";

export type MonthlyRisksSnapshot = {
  horizonDays: number;
  asOfDay: string;
  warrantiesExpiringCount: number;
  warrantiesExpiredActiveCount: number;
  assetsMissingWarrantyCount: number;
  refreshDueCount: number;
  refreshPolicyCount: number;
  supportStatus: MonthlyRiskModuleStatus;
  openReliabilityReviewsCount: number;
  contractsStatus: MonthlyRiskModuleStatus;
  contractsExpiringCount: number;
  contractsDecisionPassedCount: number;
  licensesStatus: MonthlyRiskModuleStatus;
  licensesRenewingCount: number;
  inventoryStatus: MonthlyRiskModuleStatus;
  lowStockItemsCount: number;
};

export type CurrencyPeriodDelta = {
  currency: string;
  currentMinor: number;
  priorMinor: number;
  deltaMinor: number;
  deltaPct: number | null;
};

export type MonthlyPeriodComparison = {
  priorPeriod: string;
  priorPeriodLabel: string;
  priorFiscalYear: number;
  sameFiscalYear: boolean;
  comparable: boolean;
  reasons: string[];
  /** Only populated when `comparable === true`; empty otherwise. */
  invoiceSpendDeltas: CurrencyPeriodDelta[];
  assetPurchaseDeltas: CurrencyPeriodDelta[];
  inventoryActivityDelta: {
    currentAssetsAdded: number;
    priorAssetsAdded: number;
    currentStockReceiptsUnits: number;
    priorStockReceiptsUnits: number;
    currentStockIssuesUnits: number;
    priorStockIssuesUnits: number;
  } | null;
};

export type MonthlyExecutiveSnapshot = {
  companyName: string;
  period: string;
  periodLabel: string;
  timeZone: string;
  periodStartDay: string;
  periodEndDay: string;
  generatedAtDay: string;
  isPartialMonth: boolean;
  daysElapsed: number;
  totalDaysInMonth: number;
  fiscalYear: number;
  fiscalQuarter: number;
  fiscalYearStartMonth: number;
  currenciesPresent: string[];
  isEmptyMonth: boolean;
  incompleteCostData: boolean;
  missingDataItems: string[];
  spending: MonthlySpendingSnapshot;
  inventory: MonthlyInventorySnapshot;
  budgets: MonthlyBudgetsSnapshot;
  risks: MonthlyRisksSnapshot;
  comparison: MonthlyPeriodComparison;
};

export type PriorMonthBaseline = {
  period: string;
  fiscalYear: number;
  hasActivity: boolean;
  invoicesByCurrency: CurrencyBucket[];
  invoicesMissingAmount: number;
  assetPurchasesByCurrency: CurrencyBucket[];
  assetPurchasesMissingCost: number;
  assetsAddedCount: number;
  stockReceiptsUnits: number;
  stockIssuesUnits: number;
};

function computeCurrencyDeltas(
  current: readonly CurrencyBucket[],
  prior: readonly CurrencyBucket[],
): CurrencyPeriodDelta[] {
  const curMap = new Map(current.map((b) => [b.currency, b.amountMinor]));
  const priMap = new Map(prior.map((b) => [b.currency, b.amountMinor]));
  const currencies = [...new Set([...curMap.keys(), ...priMap.keys()])].sort();
  const out: CurrencyPeriodDelta[] = [];
  for (const currency of currencies) {
    const curVal = curMap.get(currency);
    const priVal = priMap.get(currency);
    // Only compare currencies present in BOTH periods so single-sided currency switches never look like +100%/-100% noise.
    if (curVal === undefined || priVal === undefined) continue;
    const deltaMinor = curVal - priVal;
    const deltaPct = priVal > 0 ? Math.round((deltaMinor / priVal) * 1000) / 10 : null;
    out.push({ currency, currentMinor: curVal, priorMinor: priVal, deltaMinor, deltaPct });
  }
  return out;
}

/**
 * Determines whether the selected month and the immediately preceding month are
 * legitimately comparable. Refuses comparisons when the selected month is still
 * in progress, when either month has no activity, or when missing cost data
 * distorts spend totals.
 */
export function evaluatePeriodComparison(args: {
  period: string;
  fiscalYear: number;
  isPartialMonth: boolean;
  isEmptyMonth: boolean;
  spending: MonthlySpendingSnapshot;
  inventory: MonthlyInventorySnapshot;
  prior: PriorMonthBaseline;
}): MonthlyPeriodComparison {
  const reasons: string[] = [];
  const sameFiscalYear = args.fiscalYear === args.prior.fiscalYear;

  if (args.isPartialMonth) {
    reasons.push(
      `${monthPeriodLabel(args.period)} is still in progress (partial month), so month-over-month totals are not comparable to full ${monthPeriodLabel(args.prior.period)}.`,
    );
  }
  if (args.isEmptyMonth) {
    reasons.push(`No monthly activity was recorded in ${monthPeriodLabel(args.period)}.`);
  }
  if (!args.prior.hasActivity) {
    reasons.push(`No baseline activity was recorded in ${monthPeriodLabel(args.prior.period)}.`);
  }
  if (!sameFiscalYear) {
    reasons.push(
      `${monthPeriodLabel(args.period)} (FY${args.fiscalYear}) and ${monthPeriodLabel(args.prior.period)} (FY${args.prior.fiscalYear}) fall in different fiscal years; fiscal-year budget totals are not comparable across fiscal years.`,
    );
  }

  const hasCostGap =
    args.spending.invoicesMissingAmount > 0 ||
    args.spending.assetPurchasesMissingCost > 0 ||
    args.prior.invoicesMissingAmount > 0 ||
    args.prior.assetPurchasesMissingCost > 0;
  if (hasCostGap) {
    reasons.push(
      "One or both months contain invoices or asset purchases with missing cost data, so spend percentage deltas are withheld to avoid misleading comparisons.",
    );
  }

  const rawInvoiceDeltas = computeCurrencyDeltas(args.spending.invoicesByCurrency, args.prior.invoicesByCurrency);
  const rawPurchaseDeltas = computeCurrencyDeltas(
    args.spending.assetPurchasesByCurrency,
    args.prior.assetPurchasesByCurrency,
  );
  const hasSharedCurrency = rawInvoiceDeltas.length > 0 || rawPurchaseDeltas.length > 0;
  const bothHaveSpend =
    (args.spending.invoicesByCurrency.length > 0 || args.spending.assetPurchasesByCurrency.length > 0) &&
    (args.prior.invoicesByCurrency.length > 0 || args.prior.assetPurchasesByCurrency.length > 0);
  if (bothHaveSpend && !hasSharedCurrency) {
    reasons.push(
      `${monthPeriodLabel(args.period)} and ${monthPeriodLabel(args.prior.period)} recorded spend in different currencies, so totals are shown separately without conversion.`,
    );
  }

  const comparable =
    !args.isPartialMonth &&
    !args.isEmptyMonth &&
    args.prior.hasActivity &&
    sameFiscalYear &&
    !hasCostGap;

  return {
    priorPeriod: args.prior.period,
    priorPeriodLabel: monthPeriodLabel(args.prior.period),
    priorFiscalYear: args.prior.fiscalYear,
    sameFiscalYear,
    comparable,
    reasons,
    invoiceSpendDeltas: comparable ? rawInvoiceDeltas : [],
    assetPurchaseDeltas: comparable ? rawPurchaseDeltas : [],
    inventoryActivityDelta: comparable
      ? {
          currentAssetsAdded: args.inventory.assetsAddedCount,
          priorAssetsAdded: args.prior.assetsAddedCount,
          currentStockReceiptsUnits: args.inventory.stockReceiptsUnits,
          priorStockReceiptsUnits: args.prior.stockReceiptsUnits,
          currentStockIssuesUnits: args.inventory.stockIssuesUnits,
          priorStockIssuesUnits: args.prior.stockIssuesUnits,
        }
      : null,
  };
}

/** Collects explicit human-readable missing-data disclosures directly from the deterministic snapshot. */
export function collectMonthlyMissingData(args: {
  periodLabel: string;
  fiscalYear: number;
  spending: MonthlySpendingSnapshot;
  inventory: MonthlyInventorySnapshot;
  budgets: MonthlyBudgetsSnapshot;
  risks: MonthlyRisksSnapshot;
}): { incompleteCostData: boolean; items: string[] } {
  const items: string[] = [];
  let incompleteCostData = false;

  if (!args.spending.invoicesAvailable) {
    items.push("Invoices module is turned off; monthly invoice spend is not included.");
  } else if (args.spending.invoicesMissingAmount > 0) {
    incompleteCostData = true;
    items.push(
      `${args.spending.invoicesMissingAmount} ${args.spending.invoicesMissingAmount === 1 ? "invoice" : "invoices"} in ${args.periodLabel} had no amount or currency recorded.`,
    );
  }

  if (args.spending.assetPurchasesMissingCost > 0) {
    incompleteCostData = true;
    items.push(
      `${args.spending.assetPurchasesMissingCost} owned ${args.spending.assetPurchasesMissingCost === 1 ? "asset" : "assets"} purchased in ${args.periodLabel} had no purchase cost recorded.`,
    );
  }

  if (args.spending.assetSalesMissingProceeds > 0) {
    incompleteCostData = true;
    items.push(
      `${args.spending.assetSalesMissingProceeds} asset ${args.spending.assetSalesMissingProceeds === 1 ? "sale" : "sales"} in ${args.periodLabel} had no sale proceeds recorded.`,
    );
  }

  if (args.inventory.activeAssetsMissingCost > 0) {
    incompleteCostData = true;
    items.push(
      `${args.inventory.activeAssetsMissingCost} active ${args.inventory.activeAssetsMissingCost === 1 ? "asset" : "assets"} have no recorded purchase cost.`,
    );
  }

  if (args.inventory.inventoryAvailable && args.inventory.stockItemsMissingCost > 0) {
    incompleteCostData = true;
    items.push(
      `${args.inventory.stockItemsMissingCost} stock ${args.inventory.stockItemsMissingCost === 1 ? "item has" : "items have"} no unit cost recorded.`,
    );
  }

  if (args.budgets.configuredBudgetCount === 0) {
    items.push(`No cost center budgets are configured for FY${args.fiscalYear}.`);
  }
  if (args.budgets.missingCostAssets > 0) {
    incompleteCostData = true;
    items.push(
      `${args.budgets.missingCostAssets} owned ${args.budgets.missingCostAssets === 1 ? "asset" : "assets"} purchased in FY${args.fiscalYear} were excluded from budget actuals because purchase cost is blank.`,
    );
  }
  if (args.budgets.unassignedSpendByCurrency.length > 0) {
    const formatted = args.budgets.unassignedSpendByCurrency
      .map((b) => `${formatMinor(b.amountMinor, b.currency)} (${b.count})`)
      .join(", ");
    items.push(`FY${args.fiscalYear} spend without a cost center: ${formatted}.`);
  }

  if (args.risks.assetsMissingWarrantyCount > 0) {
    items.push(
      `${args.risks.assetsMissingWarrantyCount} active ${args.risks.assetsMissingWarrantyCount === 1 ? "asset has" : "assets have"} no warranty end date recorded.`,
    );
  }
  if (args.risks.refreshPolicyCount === 0) {
    items.push("No category hardware refresh policies are set, so refresh due counts are unavailable.");
  }
  if (args.risks.supportStatus !== "available") {
    items.push(
      args.risks.supportStatus === "module_off"
        ? "Support tickets module is turned off; reliability review risks are omitted."
        : "Support read permission is not held; reliability review risks are omitted.",
    );
  }
  if (args.risks.contractsStatus === "module_off") {
    items.push("Contracts module is turned off; contract renewal risks are omitted.");
  }
  if (args.risks.licensesStatus === "module_off") {
    items.push("Software licenses module is turned off; license renewal risks are omitted.");
  }
  if (args.risks.inventoryStatus !== "available") {
    items.push(
      args.risks.inventoryStatus === "module_off"
        ? "Inventory module is turned off; stock movements and low-stock risks are omitted."
        : "Inventory read permission is not held; stock movements and low-stock risks are omitted.",
    );
  }

  return { incompleteCostData, items };
}

/* ----------------------------- AI draft & edits ----------------------------- */

export type RawMonthlySummaryClaim = {
  section: MonthlySummarySectionKey;
  text: string;
  currencies?: string[];
  caveat?: string | null;
};

export type RawMonthlyExecutiveDraft = {
  headline: string;
  overview: string;
  spendingSummary: string;
  inventorySummary: string;
  budgetSummary: string;
  risksSummary: string;
  comparisonNote?: string | null;
  claims: RawMonthlySummaryClaim[];
  nextSteps: string[];
  dataCaveats: string[];
};

export type MonthlySummaryClaim = {
  id: string;
  section: MonthlySummarySectionKey;
  sectionLabel: string;
  text: string;
  currencies: string[];
  caveat: string | null;
};

export type MonthlyExecutiveAiDraft = {
  headline: string;
  overview: string;
  spendingSummary: string;
  inventorySummary: string;
  budgetSummary: string;
  risksSummary: string;
  comparisonNote: string | null;
  claims: MonthlySummaryClaim[];
  nextSteps: string[];
  dataCaveats: string[];
};

/** Owner-editable executive summary ready for review, export, and distribution. */
export type MonthlyExecutiveEditedDraft = {
  title: string;
  overview: string;
  spendingSummary: string;
  inventorySummary: string;
  budgetSummary: string;
  risksSummary: string;
  nextSteps: string;
  ownerNotes: string;
  editedByOwner: boolean;
  updatedAt: number;
};

function clip(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/\r\n?/g, "\n").trim();
  return cleaned.length > max ? `${cleaned.slice(0, Math.max(1, max - 1)).trimEnd()}…` : cleaned;
}

function cleanList(values: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of values) {
    const line = clip(item, maxChars).replace(/\s+/g, " ");
    if (!line) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
    if (out.length >= maxItems) break;
  }
  return out;
}

function currenciesForSection(snapshot: MonthlyExecutiveSnapshot, section: MonthlySummarySectionKey): Set<string> {
  const out = new Set<string>();
  if (section === "spending") {
    for (const b of snapshot.spending.invoicesByCurrency) out.add(b.currency);
    for (const b of snapshot.spending.assetPurchasesByCurrency) out.add(b.currency);
    for (const b of snapshot.spending.assetSalesByCurrency) out.add(b.currency);
  } else if (section === "budgets") {
    for (const r of snapshot.budgets.rows) out.add(r.currency);
    for (const b of snapshot.budgets.unassignedSpendByCurrency) out.add(b.currency);
  } else {
    for (const c of snapshot.currenciesPresent) out.add(c);
  }
  return out;
}

/**
 * Grounds every AI-generated monthly claim against the snapshot:
 * - Links every claim to a valid report section (`spending`, `inventory`, `budgets`, `risks`).
 * - Keeps only currencies actually recorded in that section.
 * - Withholds `comparisonNote` whenever `snapshot.comparison.comparable === false`.
 * - Appends deterministic empty-month, partial-month, and missing-cost caveats.
 */
export function normalizeMonthlyExecutiveDraft(
  raw: RawMonthlyExecutiveDraft,
  snapshot: MonthlyExecutiveSnapshot,
): MonthlyExecutiveAiDraft {
  const claims: MonthlySummaryClaim[] = [];
  const seenClaims = new Set<string>();

  for (const item of raw.claims ?? []) {
    if (claims.length >= MONTHLY_SUMMARY_MAX_CLAIMS) break;
    const section: MonthlySummarySectionKey = (MONTHLY_SUMMARY_SECTION_KEYS as readonly string[]).includes(item.section)
      ? item.section
      : "spending";
    const text = clip(item.text, 320).replace(/\s+/g, " ");
    if (!text) continue;
    const dedupeKey = `${section}:${text.toLowerCase()}`;
    if (seenClaims.has(dedupeKey)) continue;
    seenClaims.add(dedupeKey);

    const allowedCurrencies = currenciesForSection(snapshot, section);
    const currencies = [...new Set((item.currencies ?? []).map((c) => c.trim().toUpperCase()).filter((c) => allowedCurrencies.has(c)))].sort();
    const caveat = clip(item.caveat ?? "", 220).replace(/\s+/g, " ") || null;

    claims.push({
      id: `${section}-${claims.length + 1}`,
      section,
      sectionLabel: MONTHLY_SUMMARY_SECTION_LABELS[section],
      text,
      currencies,
      caveat,
    });
  }

  const dataCaveats = cleanList(raw.dataCaveats, 10, 280);
  const ensureCaveat = (text: string, matcher: RegExp) => {
    if (!dataCaveats.some((c) => matcher.test(c))) dataCaveats.push(text);
  };

  if (snapshot.isEmptyMonth) {
    ensureCaveat(
      `No invoices, purchases, sales, asset additions, or stock movements were recorded in ${snapshot.periodLabel}.`,
      /empty|no .*activity|no invoices|nothing recorded/i,
    );
  }
  if (snapshot.isPartialMonth) {
    ensureCaveat(
      `${snapshot.periodLabel} is in progress (${snapshot.daysElapsed} of ${snapshot.totalDaysInMonth} days elapsed).`,
      /partial|in progress|so far/i,
    );
  }
  if (snapshot.incompleteCostData) {
    const firstCostGap = snapshot.missingDataItems.find((item) => /cost|amount|proceeds/i.test(item));
    if (firstCostGap) ensureCaveat(firstCostGap, /missing|no .*cost|no amount|incomplete/i);
  }
  if (!snapshot.comparison.comparable && snapshot.comparison.reasons[0]) {
    ensureCaveat(snapshot.comparison.reasons[0], /not comparable|withheld|different fiscal|partial/i);
  }

  // Only preserve AI period comparison commentary when the periods are genuinely comparable!
  const comparisonNote = snapshot.comparison.comparable
    ? clip(raw.comparisonNote ?? "", 400) || null
    : null;

  const fallbackHeadline = snapshot.isEmptyMonth
    ? `${snapshot.periodLabel} executive summary — no monthly transactions recorded`
    : `${snapshot.periodLabel} executive summary (FY${snapshot.fiscalYear} Q${snapshot.fiscalQuarter})`;

  const fallbackOverview = snapshot.isEmptyMonth
    ? `No invoices, asset purchases, sales, or stock movements were recorded in ${snapshot.periodLabel} (${snapshot.timeZone}). Month-end holdings and FY${snapshot.fiscalYear} budget context remain shown below.`
    : `Monthly IT operations summary for ${snapshot.periodLabel} (FY${snapshot.fiscalYear} Q${snapshot.fiscalQuarter}) across ${snapshot.currenciesPresent.length ? snapshot.currenciesPresent.join(", ") : "recorded holdings"}.`;

  return {
    headline: clip(raw.headline, MONTHLY_SUMMARY_TITLE_MAX) || fallbackHeadline,
    overview: clip(raw.overview, MONTHLY_SUMMARY_FIELD_MAX) || fallbackOverview,
    spendingSummary: clip(raw.spendingSummary, MONTHLY_SUMMARY_FIELD_MAX) || defaultSectionText(snapshot, "spending"),
    inventorySummary: clip(raw.inventorySummary, MONTHLY_SUMMARY_FIELD_MAX) || defaultSectionText(snapshot, "inventory"),
    budgetSummary: clip(raw.budgetSummary, MONTHLY_SUMMARY_FIELD_MAX) || defaultSectionText(snapshot, "budgets"),
    risksSummary: clip(raw.risksSummary, MONTHLY_SUMMARY_FIELD_MAX) || defaultSectionText(snapshot, "risks"),
    comparisonNote,
    claims,
    nextSteps: cleanList(raw.nextSteps, 8, 260),
    dataCaveats,
  };
}

function formatBuckets(buckets: readonly CurrencyBucket[]): string {
  if (buckets.length === 0) return "None recorded";
  return buckets.map((b) => `${formatMinor(b.amountMinor, b.currency)} (${b.count})`).join("; ");
}

function defaultSectionText(snapshot: MonthlyExecutiveSnapshot, section: MonthlySummarySectionKey): string {
  if (section === "spending") {
    const parts = [
      `Invoices: ${formatBuckets(snapshot.spending.invoicesByCurrency)}.`,
      `Asset purchases: ${formatBuckets(snapshot.spending.assetPurchasesByCurrency)}.`,
    ];
    if (snapshot.spending.assetSaleCount > 0) {
      parts.push(`Asset sales: ${formatBuckets(snapshot.spending.assetSalesByCurrency)}.`);
    }
    if (snapshot.spending.invoicesMissingAmount > 0 || snapshot.spending.assetPurchasesMissingCost > 0) {
      parts.push("Some items are missing recorded costs (see Missing data).");
    }
    return parts.join(" ");
  }
  if (section === "inventory") {
    return `${snapshot.inventory.assetsAddedCount} assets added, ${snapshot.inventory.assetsArchivedCount} archived, ${snapshot.inventory.activeAssetsAtEnd} active at month end. Stock: +${snapshot.inventory.stockReceiptsUnits} received, -${snapshot.inventory.stockIssuesUnits} issued (${snapshot.inventory.stockUnitsAtEnd} units on hand).`;
  }
  if (section === "budgets") {
    if (snapshot.budgets.configuredBudgetCount === 0) {
      return `No cost center budgets configured for FY${snapshot.fiscalYear} (${snapshot.budgets.fiscalStartDay} to ${snapshot.budgets.fiscalEndDay}).`;
    }
    return `${snapshot.budgets.configuredBudgetCount} cost center budgets tracked for FY${snapshot.fiscalYear}; ${snapshot.budgets.overBudgetCount} over budget.`;
  }
  return `Next ${snapshot.risks.horizonDays} days: ${snapshot.risks.warrantiesExpiringCount} warranties expiring, ${snapshot.risks.refreshDueCount} refresh items due, ${snapshot.risks.openReliabilityReviewsCount} open reliability reviews.`;
}

/** Builds an initial editable draft either from an AI draft or deterministically from the snapshot. */
export function buildInitialEditedDraft(
  snapshot: MonthlyExecutiveSnapshot,
  aiDraft: MonthlyExecutiveAiDraft | null,
  now: number,
  ownerNotes = "",
): MonthlyExecutiveEditedDraft {
  return {
    title:
      aiDraft?.headline ??
      `${snapshot.periodLabel} Executive Summary (FY${snapshot.fiscalYear} Q${snapshot.fiscalQuarter})`,
    overview:
      aiDraft?.overview ??
      (snapshot.isEmptyMonth
        ? `No monthly transactions were recorded in ${snapshot.periodLabel}.`
        : `Monthly IT asset and spending summary for ${snapshot.periodLabel} (FY${snapshot.fiscalYear} Q${snapshot.fiscalQuarter}).`),
    spendingSummary: aiDraft?.spendingSummary ?? defaultSectionText(snapshot, "spending"),
    inventorySummary: aiDraft?.inventorySummary ?? defaultSectionText(snapshot, "inventory"),
    budgetSummary: aiDraft?.budgetSummary ?? defaultSectionText(snapshot, "budgets"),
    risksSummary: aiDraft?.risksSummary ?? defaultSectionText(snapshot, "risks"),
    nextSteps: aiDraft?.nextSteps.map((line) => `- ${line}`).join("\n") ?? "",
    ownerNotes,
    editedByOwner: false,
    updatedAt: now,
  };
}

/* ----------------------------- Export formatters ---------------------------- */

export type ExportableMonthlySummary = {
  snapshot: MonthlyExecutiveSnapshot;
  edited: MonthlyExecutiveEditedDraft;
  aiDraft: MonthlyExecutiveAiDraft | null;
  status: MonthlySummaryStatus;
  reviewedByName: string | null;
  reviewedAtDay: string | null;
};

/** Formats the owner-reviewed executive summary as clean, distributable Markdown. */
export function monthlySummaryMarkdown(doc: ExportableMonthlySummary): string {
  const { snapshot, edited, aiDraft } = doc;
  const lines: string[] = [];
  lines.push(`# ${edited.title}`);
  lines.push("");
  lines.push(
    `**Company:** ${snapshot.companyName} · **Period:** ${snapshot.periodLabel} (${snapshot.periodStartDay} to ${snapshot.periodEndDay}, ${snapshot.timeZone}) · **Fiscal period:** FY${snapshot.fiscalYear} Q${snapshot.fiscalQuarter}`,
  );
  if (doc.status === "approved" && doc.reviewedAtDay) {
    lines.push(
      `**Status:** Reviewed & ready to distribute (${doc.reviewedByName ?? "Report owner"}, ${doc.reviewedAtDay})`,
    );
  } else {
    lines.push("**Status:** Draft (pending report owner review before distribution)");
  }
  if (snapshot.currenciesPresent.length > 0) {
    lines.push(`**Currencies:** ${snapshot.currenciesPresent.join(", ")} (reported separately without currency conversion)`);
  }
  lines.push("");
  lines.push("## Overview");
  lines.push(edited.overview);
  lines.push("");
  lines.push("## 1. Spending");
  lines.push(edited.spendingSummary);
  lines.push("");
  lines.push("## 2. Inventory changes");
  lines.push(edited.inventorySummary);
  lines.push("");
  lines.push(`## 3. Budget variances (FY${snapshot.fiscalYear})`);
  lines.push(edited.budgetSummary);
  lines.push("");
  lines.push(`## 4. Upcoming risks (next ${snapshot.risks.horizonDays} days)`);
  lines.push(edited.risksSummary);

  if (snapshot.comparison.comparable && aiDraft?.comparisonNote) {
    lines.push("");
    lines.push(`## Period comparison (${snapshot.periodLabel} vs. ${snapshot.comparison.priorPeriodLabel})`);
    lines.push(aiDraft.comparisonNote);
  }

  if (edited.nextSteps.trim()) {
    lines.push("");
    lines.push("## Recommended next steps");
    lines.push(edited.nextSteps.trim());
  }

  if (aiDraft && aiDraft.claims.length > 0) {
    lines.push("");
    lines.push("## Section-linked highlights");
    for (const claim of aiDraft.claims) {
      const currencyTag = claim.currencies.length ? ` [${claim.currencies.join(", ")}]` : "";
      const caveatTag = claim.caveat ? ` *(Caveat: ${claim.caveat})*` : "";
      lines.push(`- **[${claim.sectionLabel}]${currencyTag}** ${claim.text}${caveatTag}`);
    }
  }

  if (snapshot.missingDataItems.length > 0 || !snapshot.comparison.comparable) {
    lines.push("");
    lines.push("## Data completeness & comparability notes");
    for (const item of snapshot.missingDataItems) lines.push(`- ${item}`);
    if (!snapshot.comparison.comparable) {
      for (const reason of snapshot.comparison.reasons) lines.push(`- ${reason}`);
    }
  }

  if (edited.ownerNotes.trim()) {
    lines.push("");
    lines.push("## Reviewer notes");
    lines.push(edited.ownerNotes.trim());
  }

  return `${lines.join("\n")}\n`;
}

/** Formats the owner-reviewed executive summary + deterministic section tables into a printable PDF. */
export function monthlySummaryPdf(doc: ExportableMonthlySummary): string {
  const { snapshot, edited } = doc;
  const about = [
    `Period: ${snapshot.periodLabel} (${snapshot.periodStartDay} to ${snapshot.periodEndDay}, ${snapshot.timeZone}) | Fiscal: FY${snapshot.fiscalYear} Q${snapshot.fiscalQuarter}`,
    doc.status === "approved" && doc.reviewedAtDay
      ? `Status: Reviewed by ${doc.reviewedByName ?? "Report owner"} on ${doc.reviewedAtDay}`
      : "Status: DRAFT - review before distribution",
    `Currencies: ${snapshot.currenciesPresent.length ? snapshot.currenciesPresent.join(", ") : "None recorded"} (never converted across currencies)`,
    ...(snapshot.isPartialMonth
      ? [`Partial month: ${snapshot.daysElapsed} of ${snapshot.totalDaysInMonth} days elapsed.`]
      : []),
  ];

  const narrativeRows: string[][] = [
    ["Overview", edited.overview],
    ["Spending", edited.spendingSummary],
    ["Inventory changes", edited.inventorySummary],
    [`Budget variances (FY${snapshot.fiscalYear})`, edited.budgetSummary],
    [`Upcoming risks (${snapshot.risks.horizonDays}d)`, edited.risksSummary],
    ...(edited.nextSteps.trim() ? [["Next steps", edited.nextSteps.trim()]] : []),
    ...(edited.ownerNotes.trim() ? [["Reviewer notes", edited.ownerNotes.trim()]] : []),
  ];

  const spendingRows: string[][] = [
    ...snapshot.spending.invoicesByCurrency.map((b) => [
      "Invoices",
      b.currency,
      String(b.count),
      formatMinor(b.amountMinor, b.currency),
    ]),
    ...snapshot.spending.assetPurchasesByCurrency.map((b) => [
      "Asset purchases",
      b.currency,
      String(b.count),
      formatMinor(b.amountMinor, b.currency),
    ]),
    ...snapshot.spending.assetSalesByCurrency.map((b) => [
      "Asset sales",
      b.currency,
      String(b.count),
      formatMinor(b.amountMinor, b.currency),
    ]),
  ];

  const budgetRows: string[][] = snapshot.budgets.rows.map((r) => [
    r.costCenter,
    r.currency,
    r.budgetMinor === null ? "No budget" : formatMinor(r.budgetMinor, r.currency),
    formatMinor(r.actualMinor, r.currency),
    r.remainingMinor === null ? "-" : formatMinor(r.remainingMinor, r.currency),
    r.overBudget ? "Over budget" : "Within budget",
  ]);

  const riskRows: string[][] = [
    ["Warranties expiring (90d)", String(snapshot.risks.warrantiesExpiringCount)],
    ["Active assets with expired warranty", String(snapshot.risks.warrantiesExpiredActiveCount)],
    ["Hardware refresh due (90d)", String(snapshot.risks.refreshDueCount)],
    [
      "Open reliability reviews",
      snapshot.risks.supportStatus === "available"
        ? String(snapshot.risks.openReliabilityReviewsCount)
        : snapshot.risks.supportStatus,
    ],
    [
      "Contracts ending / decision due (90d)",
      snapshot.risks.contractsStatus === "available"
        ? String(snapshot.risks.contractsExpiringCount)
        : snapshot.risks.contractsStatus,
    ],
    [
      "Software licenses renewing (90d)",
      snapshot.risks.licensesStatus === "available"
        ? String(snapshot.risks.licensesRenewingCount)
        : snapshot.risks.licensesStatus,
    ],
    [
      "Low stock items",
      snapshot.risks.inventoryStatus === "available"
        ? String(snapshot.risks.lowStockItemsCount)
        : snapshot.risks.inventoryStatus,
    ],
  ];

  const missingRows: string[][] = [
    ...snapshot.missingDataItems.map((item) => ["Missing / partial data", item]),
    ...(!snapshot.comparison.comparable
      ? snapshot.comparison.reasons.map((r) => ["Comparability", r])
      : []),
  ];

  return tablesPdf({
    title: `${snapshot.companyName} - ${edited.title}`,
    about,
    tables: [
      { title: "Executive summary", columns: ["Section", "Summary"], rows: narrativeRows },
      { title: "Spending totals by currency", columns: ["Category", "Currency", "Count", "Total"], rows: spendingRows },
      {
        title: `Budget variances (FY${snapshot.fiscalYear})`,
        columns: ["Cost center", "Currency", "Budget", "Actual", "Remaining", "Status"],
        rows: budgetRows,
      },
      { title: `Upcoming risks (next ${snapshot.risks.horizonDays} days)`, columns: ["Risk signal", "Count / Status"], rows: riskRows },
      ...(missingRows.length > 0
        ? [{ title: "Data completeness and comparability", columns: ["Type", "Detail"], rows: missingRows }]
        : []),
    ],
    footer: `${snapshot.companyName} - ${snapshot.periodLabel} Executive Summary`,
  });
}
