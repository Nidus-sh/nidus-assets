import assert from "node:assert/strict";
import test from "node:test";
import {
  assetMissingHistoryGaps,
  buildDeterministicReplacementSummary,
  computeRepairCostSharePct,
  normalizeHardwareReplacementResult,
  scoreAssetReplacementSignals,
  type HardwareAssetEvidenceSnapshot,
  type HardwareReplacementSnapshot,
} from "@itam/shared";

function makeAsset(overrides: Partial<HardwareAssetEvidenceSnapshot> = {}): HardwareAssetEvidenceSnapshot {
  return {
    assetId: "asset_1",
    assetTag: "LAP-100",
    name: "ThinkPad X1",
    category: "Laptops",
    make: "Lenovo",
    model: "ThinkPad X1 Carbon",
    status: "assigned",
    condition: "good",
    costCenter: "Engineering",
    locationName: "HQ",
    policyBasis: "purchase",
    policyMonths: 48,
    policyDueDay: "2027-06-01",
    policyFiscalYear: 2027,
    policyQuarter: 2,
    policyOverdueDays: -150,
    replacementEstimateMinor: 180000,
    replacementCurrency: "USD",
    priceSource: "category",
    purchaseDay: "2023-06-01",
    ageMonths: 42,
    ageStatus: "recorded",
    purchaseCostMinor: 150000,
    purchaseCurrency: "USD",
    warrantyExpiresDay: "2026-06-01",
    warrantyStatus: "expired",
    warrantyDaysRemaining: -180,
    repairHistoryStatus: "recorded",
    repairCount: 2,
    openRepairCount: 0,
    missingRepairCostCount: 0,
    repairSpendByCurrency: [{ currency: "USD", amountMinor: 75000, count: 2 }],
    repairCostSharePct: 50,
    repairs: [
      {
        id: "rep_1",
        title: "Board swap",
        kind: "repair",
        status: "done",
        openedDay: "2026-05-01",
        closedDay: "2026-05-05",
        costMinor: 50000,
        currency: "USD",
      },
      {
        id: "rep_2",
        title: "Battery replacement",
        kind: "repair",
        status: "done",
        openedDay: "2026-09-12",
        closedDay: "2026-09-14",
        costMinor: 25000,
        currency: "USD",
      },
    ],
    supportHistoryStatus: "recorded",
    totalTicketCount: 3,
    qualifyingTicketCount90d: 2,
    recurringTicketCount90d: 2,
    openReliabilityReview: {
      id: "rev_1",
      qualifyingTicketCount: 3,
      recurringIncidentCount: 2,
      openedDay: "2026-12-01",
    },
    tickets: [
      {
        id: "tkt_1",
        ref: "1042",
        provider: "freshdesk",
        providerLabel: "Freshdesk",
        subject: "Overheating",
        status: "open",
        classification: "recurring_incident",
        openedDay: "2026-12-01",
        qualifying: true,
        url: "https://acme.freshdesk.com/a/tickets/1042",
      },
    ],
    signalScore: 95,
    deterministicSignals: ["Warranty has expired.", "Recorded repair spend equals 50% of asset reference cost."],
    ...overrides,
  };
}

function makeSnapshot(assets: HardwareAssetEvidenceSnapshot[]): HardwareReplacementSnapshot {
  return {
    generatedAt: Date.now(),
    today: "2026-12-30",
    fiscalYearStartMonth: 1,
    currentFiscalYear: 2026,
    totalOwnedAssets: assets.length,
    evaluatedAssets: assets.length,
    truncated: false,
    coverage: {
      repairs: { status: "available", reason: "2 repairs logged.", companyRecordCount: 2 },
      support: { status: "available", reason: "Freshdesk connected.", providers: ["Freshdesk"], companyTicketCount: 3 },
    },
    missingAgeCount: assets.filter((a) => a.ageStatus === "missing").length,
    missingWarrantyCount: assets.filter((a) => a.warrantyStatus === "missing").length,
    missingPolicyCount: assets.filter((a) => !a.policyBasis).length,
    assets,
  };
}

test("computeRepairCostSharePct compares only matching currencies", () => {
  assert.equal(computeRepairCostSharePct([{ currency: "USD", amountMinor: 75000, count: 2 }], 150000, "USD"), 50);
  assert.equal(computeRepairCostSharePct([{ currency: "EUR", amountMinor: 75000, count: 2 }], 150000, "USD"), null);
  assert.equal(computeRepairCostSharePct([{ currency: "USD", amountMinor: 75000, count: 2 }], null, "USD"), null);
});

test("scoreAssetReplacementSignals and summary separate clean tracked devices from missing history", () => {
  const highRisk = makeAsset();
  const scored = scoreAssetReplacementSignals(highRisk);
  assert.ok(scored.score >= 80);
  assert.ok(scored.signals.some((s) => s.includes("Warranty has expired")));
  assert.ok(scored.signals.some((s) => s.includes("Open reliability review")));

  const clean = makeAsset({
    assetId: "asset_clean",
    assetTag: "LAP-200",
    policyOverdueDays: -800,
    ageMonths: 6,
    warrantyStatus: "active",
    warrantyDaysRemaining: 900,
    repairHistoryStatus: "clean",
    repairCount: 0,
    repairSpendByCurrency: [],
    repairCostSharePct: null,
    repairs: [],
    supportHistoryStatus: "clean",
    totalTicketCount: 0,
    qualifyingTicketCount90d: 0,
    recurringTicketCount90d: 0,
    openReliabilityReview: null,
    tickets: [],
    signalScore: 0,
    deterministicSignals: [],
  });
  const missing = makeAsset({
    assetId: "asset_missing",
    assetTag: "LAP-300",
    ageStatus: "missing",
    ageMonths: null,
    purchaseDay: null,
    warrantyStatus: "missing",
    warrantyExpiresDay: null,
    repairHistoryStatus: "missing",
    repairCount: 0,
    repairs: [],
    supportHistoryStatus: "missing",
    totalTicketCount: 0,
    tickets: [],
    openReliabilityReview: null,
  });

  const gaps = assetMissingHistoryGaps(missing);
  assert.equal(gaps.length, 4);
  assert.equal(assetMissingHistoryGaps(clean).length, 0);

  const summary = buildDeterministicReplacementSummary(makeSnapshot([highRisk, clean, missing]));
  assert.equal(summary.cleanTrackedCount, 1);
  assert.equal(summary.withRepairsCount, 1);
  assert.equal(summary.withSupportTicketsCount, 1);
  assert.equal(summary.missingAgeCount, 1);
  assert.equal(summary.missingWarrantyCount, 1);
});

test("normalizeHardwareReplacementResult grounds supporting IDs, drops hallucinations, and orders by priority", () => {
  const a1 = makeAsset({ assetId: "a1", assetTag: "LAP-1", signalScore: 90 });
  const a2 = makeAsset({
    assetId: "a2",
    assetTag: "LAP-2",
    signalScore: 40,
    repairHistoryStatus: "missing",
    repairs: [],
    supportHistoryStatus: "missing",
    tickets: [],
    openReliabilityReview: null,
  });
  const snapshot = makeSnapshot([a1, a2]);
  snapshot.coverage.support = {
    status: "missing",
    reason: "No ticketing integration is connected.",
    providers: [],
    companyTicketCount: 0,
  };

  const result = normalizeHardwareReplacementResult(
    {
      overview: "Two assets need review.",
      caveats: [],
      recommendations: [
        {
          assetId: "a2",
          priority: "watch",
          summary: "Check older laptop.",
          reasons: ["Overdue policy date."],
          recommendedTiming: "Review in Q3",
          recommendedAction: "Confirm hardware state.",
          repairIds: ["rep_1"],
          ticketIds: ["tkt_1"],
          dataGaps: [],
        },
        {
          assetId: "ghost_asset",
          priority: "urgent",
          summary: "Hallucinated",
          reasons: ["Fake"],
          recommendedTiming: "Now",
          recommendedAction: "None",
          repairIds: [],
          ticketIds: [],
          dataGaps: [],
        },
        {
          assetId: "a1",
          priority: "urgent",
          summary: "High repair and ticket burden.",
          reasons: ["50% repair spend.", "Open reliability review."],
          recommendedTiming: "Accelerate to Q1",
          recommendedAction: "Plan replacement with Engineering.",
          repairIds: ["rep_1", "bad_rep"],
          ticketIds: ["tkt_1", "bad_tkt"],
          dataGaps: [],
        },
      ],
    },
    snapshot,
  );

  assert.equal(result.recommendations.length, 2);
  assert.equal(result.recommendations[0]?.assetId, "a1");
  assert.deepEqual(result.recommendations[0]?.repairIds, ["rep_1"]);
  assert.deepEqual(result.recommendations[0]?.ticketIds, ["tkt_1"]);
  assert.equal(result.recommendations[1]?.assetId, "a2");
  // Missing repair/support history never carries fabricated IDs and gets deterministic gaps.
  assert.deepEqual(result.recommendations[1]?.repairIds, []);
  assert.deepEqual(result.recommendations[1]?.ticketIds, []);
  assert.ok(result.recommendations[1]?.dataGaps.some((g) => g.includes("Repair history is unavailable")));
  assert.ok(result.caveats.some((c) => c.includes("No ticketing integration")));
});
