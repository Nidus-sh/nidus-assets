import assert from "node:assert/strict";
import test from "node:test";
import {
  buildInitialEditedDraft,
  collectMonthlyMissingData,
  evaluatePeriodComparison,
  monthlySummaryMarkdown,
  monthlySummaryPdf,
  normalizeMonthlyExecutiveDraft,
  type MonthlyBudgetsSnapshot,
  type MonthlyExecutiveSnapshot,
  type MonthlyInventorySnapshot,
  type MonthlyRisksSnapshot,
  type MonthlySpendingSnapshot,
  type PriorMonthBaseline,
} from "@itam/shared";

function baseSpending(overrides: Partial<MonthlySpendingSnapshot> = {}): MonthlySpendingSnapshot {
  return {
    invoicesAvailable: true,
    invoicesByCurrency: [
      { currency: "USD", amountMinor: 250000, count: 2 },
      { currency: "EUR", amountMinor: 90000, count: 1 },
    ],
    invoiceCount: 3,
    invoicesMissingAmount: 0,
    assetPurchasesByCurrency: [{ currency: "USD", amountMinor: 180000, count: 2 }],
    assetPurchaseCount: 2,
    assetPurchasesMissingCost: 0,
    assetSalesByCurrency: [{ currency: "USD", amountMinor: 30000, count: 1 }],
    assetSaleCount: 1,
    assetSalesMissingProceeds: 0,
    ...overrides,
  };
}

function baseInventory(overrides: Partial<MonthlyInventorySnapshot> = {}): MonthlyInventorySnapshot {
  return {
    inventoryAvailable: true,
    assetsAddedCount: 4,
    assetsArchivedCount: 1,
    assetsDisposedCount: 1,
    activeAssetsAtEnd: 42,
    activeAssetsMissingCost: 0,
    stockReceiptsCount: 2,
    stockReceiptsUnits: 30,
    stockIssuesCount: 3,
    stockIssuesUnits: 12,
    stockReturnsCount: 1,
    stockAdjustmentsCount: 0,
    stockNetUnitChange: 18,
    stockItemsAtEnd: 10,
    stockUnitsAtEnd: 140,
    stockItemsMissingCost: 0,
    ...overrides,
  };
}

function baseBudgets(overrides: Partial<MonthlyBudgetsSnapshot> = {}): MonthlyBudgetsSnapshot {
  return {
    fiscalYear: 2027,
    fiscalQuarter: 2,
    fiscalYearStartMonth: 7,
    fiscalStartDay: "2026-07-01",
    fiscalEndDay: "2027-06-30",
    rows: [
      {
        costCenter: "Engineering",
        currency: "USD",
        budgetMinor: 500000,
        actualMinor: 540000,
        proceedsMinor: 30000,
        netSpendMinor: 510000,
        remainingMinor: -40000,
        variancePct: 8,
        overBudget: true,
        assetCount: 5,
      },
      {
        costCenter: "EU Operations",
        currency: "EUR",
        budgetMinor: 200000,
        actualMinor: 90000,
        proceedsMinor: 0,
        netSpendMinor: 90000,
        remainingMinor: 110000,
        variancePct: -55,
        overBudget: false,
        assetCount: 2,
      },
    ],
    unassignedSpendByCurrency: [],
    missingCostAssets: 0,
    configuredBudgetCount: 2,
    overBudgetCount: 1,
    capped: false,
    ...overrides,
  };
}

function baseRisks(overrides: Partial<MonthlyRisksSnapshot> = {}): MonthlyRisksSnapshot {
  return {
    horizonDays: 90,
    asOfDay: "2026-11-05",
    warrantiesExpiringCount: 3,
    warrantiesExpiredActiveCount: 1,
    assetsMissingWarrantyCount: 0,
    refreshDueCount: 4,
    refreshPolicyCount: 2,
    supportStatus: "available",
    openReliabilityReviewsCount: 2,
    contractsStatus: "available",
    contractsExpiringCount: 1,
    contractsDecisionPassedCount: 0,
    licensesStatus: "available",
    licensesRenewingCount: 2,
    inventoryStatus: "available",
    lowStockItemsCount: 1,
    ...overrides,
  };
}

function basePrior(overrides: Partial<PriorMonthBaseline> = {}): PriorMonthBaseline {
  return {
    period: "2026-09",
    fiscalYear: 2027,
    hasActivity: true,
    invoicesByCurrency: [{ currency: "USD", amountMinor: 200000, count: 2 }],
    invoicesMissingAmount: 0,
    assetPurchasesByCurrency: [{ currency: "USD", amountMinor: 150000, count: 1 }],
    assetPurchasesMissingCost: 0,
    assetsAddedCount: 3,
    stockReceiptsUnits: 20,
    stockIssuesUnits: 10,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<MonthlyExecutiveSnapshot> = {}): MonthlyExecutiveSnapshot {
  const spending = overrides.spending ?? baseSpending();
  const inventory = overrides.inventory ?? baseInventory();
  const budgets = overrides.budgets ?? baseBudgets();
  const risks = overrides.risks ?? baseRisks();
  const period = overrides.period ?? "2026-10";
  const periodLabel = overrides.periodLabel ?? "October 2026";
  const isPartialMonth = overrides.isPartialMonth ?? false;
  const isEmptyMonth = overrides.isEmptyMonth ?? false;
  const fiscalYear = overrides.fiscalYear ?? 2027;
  const comparison =
    overrides.comparison ??
    evaluatePeriodComparison({
      period,
      fiscalYear,
      isPartialMonth,
      isEmptyMonth,
      spending,
      inventory,
      prior: basePrior(),
    });
  const missing = collectMonthlyMissingData({ periodLabel, fiscalYear, spending, inventory, budgets, risks });

  return {
    companyName: "Contoso IT",
    period,
    periodLabel,
    timeZone: "America/New_York",
    periodStartDay: "2026-10-01",
    periodEndDay: "2026-10-31",
    generatedAtDay: "2026-11-05",
    isPartialMonth,
    daysElapsed: isPartialMonth ? 12 : 31,
    totalDaysInMonth: 31,
    fiscalYear,
    fiscalQuarter: 2,
    fiscalYearStartMonth: 7,
    currenciesPresent: ["EUR", "USD"],
    isEmptyMonth,
    incompleteCostData: missing.incompleteCostData,
    missingDataItems: missing.items,
    spending,
    inventory,
    budgets,
    risks,
    comparison,
    ...overrides,
  };
}

test("evaluatePeriodComparison computes per-currency deltas only for shared currencies when periods are comparable", () => {
  const cmp = evaluatePeriodComparison({
    period: "2026-10",
    fiscalYear: 2027,
    isPartialMonth: false,
    isEmptyMonth: false,
    spending: baseSpending(), // USD + EUR invoices; USD purchases
    inventory: baseInventory(),
    prior: basePrior(), // USD only
  });

  assert.equal(cmp.comparable, true);
  assert.equal(cmp.sameFiscalYear, true);
  assert.equal(cmp.invoiceSpendDeltas.length, 1);
  assert.equal(cmp.invoiceSpendDeltas[0]?.currency, "USD");
  assert.equal(cmp.invoiceSpendDeltas[0]?.deltaMinor, 50000);
  assert.equal(cmp.invoiceSpendDeltas[0]?.deltaPct, 25);
  assert.equal(cmp.assetPurchaseDeltas[0]?.deltaPct, 20);
  assert.equal(cmp.inventoryActivityDelta?.currentAssetsAdded, 4);
  assert.equal(cmp.inventoryActivityDelta?.priorAssetsAdded, 3);
});

test("evaluatePeriodComparison withholds deltas for partial months, empty months, cross-FY boundaries, and missing costs", () => {
  const partial = evaluatePeriodComparison({
    period: "2026-11",
    fiscalYear: 2027,
    isPartialMonth: true,
    isEmptyMonth: false,
    spending: baseSpending(),
    inventory: baseInventory(),
    prior: basePrior({ period: "2026-10" }),
  });
  assert.equal(partial.comparable, false);
  assert.deepEqual(partial.invoiceSpendDeltas, []);
  assert.equal(partial.inventoryActivityDelta, null);
  assert.ok(partial.reasons.some((r) => /partial month/i.test(r)));

  const crossFy = evaluatePeriodComparison({
    period: "2026-07",
    fiscalYear: 2027,
    isPartialMonth: false,
    isEmptyMonth: false,
    spending: baseSpending(),
    inventory: baseInventory(),
    prior: basePrior({ period: "2026-06", fiscalYear: 2026 }),
  });
  assert.equal(crossFy.comparable, false);
  assert.equal(crossFy.sameFiscalYear, false);
  assert.ok(crossFy.reasons.some((r) => /different fiscal years/i.test(r)));

  const missingCosts = evaluatePeriodComparison({
    period: "2026-10",
    fiscalYear: 2027,
    isPartialMonth: false,
    isEmptyMonth: false,
    spending: baseSpending({ invoicesMissingAmount: 2 }),
    inventory: baseInventory(),
    prior: basePrior(),
  });
  assert.equal(missingCosts.comparable, false);
  assert.deepEqual(missingCosts.invoiceSpendDeltas, []);
  assert.ok(missingCosts.reasons.some((r) => /missing cost data/i.test(r)));

  const emptyMonth = evaluatePeriodComparison({
    period: "2026-10",
    fiscalYear: 2027,
    isPartialMonth: false,
    isEmptyMonth: true,
    spending: baseSpending({ invoicesByCurrency: [], invoiceCount: 0, assetPurchasesByCurrency: [], assetPurchaseCount: 0 }),
    inventory: baseInventory({ assetsAddedCount: 0, stockReceiptsUnits: 0, stockIssuesUnits: 0 }),
    prior: basePrior(),
  });
  assert.equal(emptyMonth.comparable, false);
  assert.ok(emptyMonth.reasons.some((r) => /No monthly activity/i.test(r)));
});

test("collectMonthlyMissingData surfaces incomplete costs, unassigned FY spend, and turned-off modules", () => {
  const result = collectMonthlyMissingData({
    periodLabel: "October 2026",
    fiscalYear: 2027,
    spending: baseSpending({ invoicesMissingAmount: 1, assetPurchasesMissingCost: 2, assetSalesMissingProceeds: 1 }),
    inventory: baseInventory({ activeAssetsMissingCost: 3, stockItemsMissingCost: 2 }),
    budgets: baseBudgets({
      configuredBudgetCount: 0,
      missingCostAssets: 2,
      unassignedSpendByCurrency: [{ currency: "USD", amountMinor: 45000, count: 1 }],
    }),
    risks: baseRisks({
      assetsMissingWarrantyCount: 5,
      refreshPolicyCount: 0,
      supportStatus: "module_off",
      contractsStatus: "module_off",
      licensesStatus: "module_off",
      inventoryStatus: "no_permission",
    }),
  });

  assert.equal(result.incompleteCostData, true);
  assert.ok(result.items.some((i) => /1 invoice in October 2026 had no amount/i.test(i)));
  assert.ok(result.items.some((i) => /2 owned assets purchased in October 2026 had no purchase cost/i.test(i)));
  assert.ok(result.items.some((i) => /No cost center budgets are configured for FY2027/i.test(i)));
  assert.ok(result.items.some((i) => /FY2027 spend without a cost center/i.test(i)));
  assert.ok(result.items.some((i) => /Support tickets module is turned off/i.test(i)));
  assert.ok(result.items.some((i) => /Inventory read permission is not held/i.test(i)));
});

test("normalizeMonthlyExecutiveDraft grounds claim sections/currencies and strips comparisonNote when not comparable", () => {
  const nonComparableSnapshot = makeSnapshot({
    isPartialMonth: true,
    isEmptyMonth: true,
    spending: baseSpending({
      invoicesByCurrency: [],
      invoiceCount: 0,
      invoicesMissingAmount: 1,
      assetPurchasesByCurrency: [],
      assetPurchaseCount: 0,
    }),
  });

  const normalized = normalizeMonthlyExecutiveDraft(
    {
      headline: "Partial month summary",
      overview: "No transactions recorded yet.",
      spendingSummary: "No spending recorded.",
      inventorySummary: "42 active assets remain.",
      budgetSummary: "Engineering is over FY2027 budget.",
      risksSummary: "3 warranties expire within 90 days.",
      comparisonNote: "Spend fell 100% month-over-month.", // Must be stripped!
      claims: [
        {
          section: "budgets",
          text: "Engineering exceeded its FY2027 USD budget.",
          currencies: ["usd", "JPY"], // JPY is hallucinated -> must be stripped!
          caveat: "Includes FY-to-date spend.",
        },
        {
          section: "risks",
          text: "3 active warranties expire in 90 days.",
          currencies: ["GBP"],
          caveat: null,
        },
      ],
      nextSteps: ["Backfill missing invoice amount", "Backfill missing invoice amount"],
      dataCaveats: [],
    },
    nonComparableSnapshot,
  );

  assert.equal(normalized.comparisonNote, null);
  assert.equal(normalized.claims.length, 2);
  assert.equal(normalized.claims[0]?.section, "budgets");
  assert.deepEqual(normalized.claims[0]?.currencies, ["USD"]);
  assert.deepEqual(normalized.claims[1]?.currencies, []);
  assert.equal(normalized.nextSteps.length, 1);
  assert.ok(normalized.dataCaveats.some((c) => /No invoices/i.test(c)));
  assert.ok(normalized.dataCaveats.some((c) => /in progress/i.test(c)));
  assert.ok(normalized.dataCaveats.some((c) => /no amount/i.test(c)));
});

test("monthlySummaryMarkdown and monthlySummaryPdf reflect review status, currencies, and valid PDF header", () => {
  const snapshot = makeSnapshot();
  const aiDraft = normalizeMonthlyExecutiveDraft(
    {
      headline: "October 2026 IT Executive Summary",
      overview: "Steady asset additions with Engineering slightly above FY2027 budget.",
      spendingSummary: "USD 2,500.00 and EUR 900.00 invoiced separately.",
      inventorySummary: "4 assets added; 140 stock units on hand.",
      budgetSummary: "Engineering is 8% over its USD FY2027 budget.",
      risksSummary: "3 warranties and 1 contract due within 90 days.",
      comparisonNote: "USD invoice spend rose 25% vs September 2026.",
      claims: [
        {
          section: "spending",
          text: "Invoices totaled USD 2,500.00 and EUR 900.00 without conversion.",
          currencies: ["USD", "EUR"],
          caveat: null,
        },
      ],
      nextSteps: ["Review Engineering Q2 hardware spend"],
      dataCaveats: [],
    },
    snapshot,
  );
  const edited = buildInitialEditedDraft(snapshot, aiDraft, Date.UTC(2026, 10, 5), "Approved by Finance Lead.");

  const draftMd = monthlySummaryMarkdown({
    snapshot,
    edited,
    aiDraft,
    status: "ready",
    reviewedByName: null,
    reviewedAtDay: null,
  });
  assert.match(draftMd, /Draft \(pending report owner review before distribution\)/);
  assert.match(draftMd, /EUR, USD \(reported separately without currency conversion\)/);
  assert.match(draftMd, /\*\*\[Spending\] \[EUR, USD\]\*\*/);
  assert.match(draftMd, /USD invoice spend rose 25% vs September 2026/);

  const approvedMd = monthlySummaryMarkdown({
    snapshot,
    edited,
    aiDraft,
    status: "approved",
    reviewedByName: "Alice Admin",
    reviewedAtDay: "2026-11-05",
  });
  assert.match(approvedMd, /Reviewed & ready to distribute \(Alice Admin, 2026-11-05\)/);
  assert.match(approvedMd, /Approved by Finance Lead\./);

  const pdf = monthlySummaryPdf({
    snapshot,
    edited,
    aiDraft,
    status: "approved",
    reviewedByName: "Alice Admin",
    reviewedAtDay: "2026-11-05",
  });
  assert.ok(pdf.startsWith("%PDF-1.4"));
  assert.match(pdf, /October 2026 IT Executive Summary/);
  assert.match(pdf, /Reviewed by Alice Admin on 2026-11-05/);
});
