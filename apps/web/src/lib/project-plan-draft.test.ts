import assert from "node:assert/strict";
import test from "node:test";
import {
  buildEmptyProjectPlanDraft,
  normalizeProjectPlanAiDraft,
  sanitizeEditedProjectPlanDraft,
  summarizeProjectPlanBudget,
  type ProjectPlanSnapshot,
  type RawProjectPlanDraft,
} from "@itam/shared";

function makeSnapshot(overrides: Partial<ProjectPlanSnapshot> = {}): ProjectPlanSnapshot {
  return {
    generatedDay: "2026-11-01",
    kind: "refresh",
    brief: "Refresh 10 laptops and 10 USB-C docks at HQ over 3 weeks.",
    targetStartDay: "2026-11-10",
    targetDueDay: "2026-12-01",
    project: {
      projectId: "proj-1",
      name: "HQ Laptop Refresh",
      code: "REF-2026",
      status: "planned",
      startDay: null,
      dueDay: null,
      costCenter: "Engineering",
      budgetMinor: null,
      budgetCurrency: "USD",
      accessibleLocations: ["HQ"],
      existingTaskCount: 1,
      existingTaskTitles: ["Confirm executive sponsorship"],
      hasProjectTasksModule: true,
      hasProjectCostsModule: true,
    },
    accessSummary: {
      includesInventory: true,
      includesAssets: true,
      locationScoped: false,
      accessibleLocationCount: null,
    },
    stockItems: [
      {
        stockItemId: "stock-dock",
        sku: "DOCK-USBC",
        name: "USB-C Dock",
        unit: "unit",
        categoryName: "Accessories",
        availableInStock: 4,
        unitCostMinor: 18000,
        currency: "USD",
      },
      {
        stockItemId: "stock-cable",
        sku: "CAT6-2M",
        name: "Cat6 Patch Cable",
        unit: "unit",
        categoryName: "Cabling",
        availableInStock: 12,
        unitCostMinor: null,
        currency: null,
      },
    ],
    categories: [
      {
        categoryId: "cat-laptop",
        name: "Laptops",
        kind: "asset",
        spareAssetsInScope: 2,
        replacementCostMinor: 150000,
        replacementCurrency: "USD",
        recordedAssetAvgCostMinor: 142000,
        recordedAssetAvgCurrency: "USD",
        recordedAssetPriceCount: 8,
      },
      {
        categoryId: "cat-monitor",
        name: "Monitors",
        kind: "asset",
        spareAssetsInScope: 1,
        replacementCostMinor: null,
        replacementCurrency: null,
        recordedAssetAvgCostMinor: 35000,
        recordedAssetAvgCurrency: "USD",
        recordedAssetPriceCount: 5,
      },
    ],
    ...overrides,
  };
}

test("normalizeProjectPlanAiDraft grounds stock & category prices over AI guesses and labels estimates and unknown costs", () => {
  const snapshot = makeSnapshot();
  const raw: RawProjectPlanDraft = {
    summary: "Three-week HQ laptop refresh.",
    startDay: "2026-11-10",
    dueDay: "2026-12-01",
    timelineAssumption: "Assumes 1 week procurement plus 2 weeks staged rollout.",
    phases: [
      {
        title: "Procurement",
        startDay: "2026-11-10",
        endDay: "2026-11-17",
        dateAssumption: "Assumes 5 business days distributor shipping.",
      },
    ],
    tasks: [
      {
        title: "Order remaining laptops and docks",
        notes: "Verify vendor lead times before placing PO.",
        phase: "Procurement",
        dueDay: "2026-11-12",
        dateAssumption: "Day 2 of procurement window.",
      },
    ],
    equipment: [
      {
        name: "USB-C Dock",
        kind: "stock",
        stockItemId: "stock-dock",
        categoryId: null,
        quantity: 10,
        // AI guesses wrong price — real recorded price (18000 USD) MUST win!
        unitCostMinor: 99999,
        currency: "EUR",
        costBasis: "estimate",
        quantityAssumption: "1 dock per refreshed user (10 users).",
        costAssumption: "Guessed price",
      },
      {
        name: "Standard Engineering Laptop",
        kind: "asset",
        stockItemId: null,
        categoryId: "cat-laptop",
        quantity: 10,
        // AI guesses wrong price — real category replacement cost (150000 USD) MUST win!
        unitCostMinor: 120000,
        currency: "USD",
        costBasis: "estimate",
        quantityAssumption: "10 laptops for Q4 cohort.",
        costAssumption: "Estimated",
      },
      {
        name: "27-inch Display",
        kind: "asset",
        stockItemId: null,
        categoryId: "cat-monitor",
        quantity: 3,
        unitCostMinor: null,
        currency: null,
        costBasis: "unknown",
        quantityAssumption: "3 monitors for new desks.",
        costAssumption: "Unknown",
      },
      {
        name: "Cat6 Patch Cable",
        kind: "stock",
        stockItemId: "stock-cable",
        categoryId: null,
        quantity: 10,
        // Unpriced stock item with AI ballpark -> forced to "estimate"
        unitCostMinor: 1200,
        currency: "usd",
        costBasis: "recorded_stock",
        quantityAssumption: "1 cable per desk.",
        costAssumption: "Typical retail cable cost.",
      },
      {
        name: "On-site cabling vendor",
        kind: "other",
        stockItemId: "fake-stock-id",
        categoryId: "fake-cat-id",
        quantity: 1,
        unitCostMinor: null,
        currency: null,
        costBasis: "recorded_category",
        quantityAssumption: "1 site visit.",
        costAssumption: "Requires site survey quote.",
      },
    ],
    assumptions: ["Users back up local files to OneDrive before swap."],
    risks: ["Laptop backorders could push wave 2 by 1 week."],
  };

  const normalized = normalizeProjectPlanAiDraft(raw, snapshot);

  // Stock item: recorded price overrides AI guess, accessible stock netted
  const dock = normalized.equipment[0]!;
  assert.equal(dock.stockItemId, "stock-dock");
  assert.equal(dock.stockSku, "DOCK-USBC");
  assert.equal(dock.availableInStock, 4);
  assert.equal(dock.toAcquireQty, 6);
  assert.equal(dock.unitCostMinor, 18000);
  assert.equal(dock.currency, "USD");
  assert.equal(dock.costBasis, "recorded_stock");

  // Category with replacement policy: recorded replacement price wins, spare assets netted
  const laptop = normalized.equipment[1]!;
  assert.equal(laptop.categoryId, "cat-laptop");
  assert.equal(laptop.availableInStock, 2);
  assert.equal(laptop.toAcquireQty, 8);
  assert.equal(laptop.unitCostMinor, 150000);
  assert.equal(laptop.currency, "USD");
  assert.equal(laptop.costBasis, "recorded_category");

  // Category with asset average price (no replacement policy)
  const monitor = normalized.equipment[2]!;
  assert.equal(monitor.availableInStock, 1);
  assert.equal(monitor.toAcquireQty, 2);
  assert.equal(monitor.unitCostMinor, 35000);
  assert.equal(monitor.costBasis, "recorded_asset_avg");

  // Unpriced stock item with AI ballpark -> forced to "estimate", stock still netted
  const cable = normalized.equipment[3]!;
  assert.equal(cable.availableInStock, 12);
  assert.equal(cable.toAcquireQty, 0);
  assert.equal(cable.unitCostMinor, 1200);
  assert.equal(cable.currency, "USD");
  assert.equal(cable.costBasis, "estimate");

  // Hallucinated IDs stripped, no price -> forced to "unknown"
  const cabling = normalized.equipment[4]!;
  assert.equal(cabling.stockItemId, null);
  assert.equal(cabling.categoryId, null);
  assert.equal(cabling.availableInStock, 0);
  assert.equal(cabling.toAcquireQty, 1);
  assert.equal(cabling.costBasis, "unknown");
  assert.equal(cabling.unitCostMinor, null);

  // Deterministic budget summary
  const budget = summarizeProjectPlanBudget(normalized.equipment);
  assert.equal(budget.mixedCurrencies, false);
  assert.equal(budget.unknownCostItemCount, 1);
  assert.deepEqual(budget.unknownCostItemNames, ["On-site cabling vendor"]);
  assert.equal(budget.byCurrency.length, 1);
  const usd = budget.byCurrency[0]!;
  // Net to acquire recorded: 6 * 18000 (108000) + 8 * 150000 (1200000) + 2 * 35000 (70000) = 1378000
  assert.equal(usd.netToAcquireRecordedMinor, 1_378_000);
  // Cable has 12 in stock for qty 10 -> 0 to acquire -> 0 net estimated!
  assert.equal(usd.netToAcquireEstimatedMinor, 0);
  assert.equal(usd.netToAcquireKnownMinor, 1_378_000);
  // Gross estimated includes 10 * 1200 = 12000
  assert.equal(usd.grossEstimatedMinor, 12_000);
  assert.equal(budget.suggestedProjectBudget?.amountMinor, 1_378_000);
  assert.equal(budget.suggestedProjectBudget?.currency, "USD");
  assert.equal(budget.suggestedProjectBudget?.excludesUnknownItems, true);
});

test("summarizeProjectPlanBudget keeps multiple currencies separate without conversion", () => {
  const budget = summarizeProjectPlanBudget([
    {
      id: "1",
      name: "US Laptops",
      kind: "asset",
      stockItemId: null,
      stockSku: null,
      categoryId: null,
      categoryName: null,
      quantity: 5,
      availableInStock: 1,
      toAcquireQty: 4,
      unitCostMinor: 100_000,
      currency: "USD",
      costBasis: "recorded_category",
      quantityAssumption: "5 staff in NY",
      costAssumption: "Recorded USD",
    },
    {
      id: "2",
      name: "EU Monitors",
      kind: "asset",
      stockItemId: null,
      stockSku: null,
      categoryId: null,
      categoryName: null,
      quantity: 4,
      availableInStock: 0,
      toAcquireQty: 4,
      unitCostMinor: 30_000,
      currency: "EUR",
      costBasis: "estimate",
      quantityAssumption: "4 staff in Berlin",
      costAssumption: "Estimated EUR",
    },
  ]);

  assert.equal(budget.mixedCurrencies, true);
  assert.equal(budget.suggestedProjectBudget, null);
  assert.equal(budget.byCurrency.length, 2);
  const usd = budget.byCurrency.find((b) => b.currency === "USD")!;
  const eur = budget.byCurrency.find((b) => b.currency === "EUR")!;
  assert.equal(usd.netToAcquireRecordedMinor, 400_000);
  assert.equal(usd.netToAcquireEstimatedMinor, 0);
  assert.equal(eur.netToAcquireRecordedMinor, 0);
  assert.equal(eur.netToAcquireEstimatedMinor, 120_000);
});

test("sanitizeEditedProjectPlanDraft validates dates, recomputes toAcquireQty, and demotes tampered recorded prices", () => {
  const snapshot = makeSnapshot();

  // Rejects dueDate < startDay
  const badDates = sanitizeEditedProjectPlanDraft(
    {
      summary: "Move",
      startDay: "2026-12-10",
      dueDay: "2026-11-01",
      timelineAssumption: "",
      phases: [],
      tasks: [],
      equipment: [],
      assumptions: [],
      risks: [],
    },
    snapshot,
  );
  assert.equal(badDates.ok, false);

  // Tampered unit cost on a stock item is demoted from recorded_stock -> estimate
  const edited = sanitizeEditedProjectPlanDraft(
    {
      summary: "Move",
      startDay: "2026-11-10",
      dueDay: "2026-12-01",
      timelineAssumption: "3 weeks",
      phases: [],
      tasks: [{ id: "t1", title: "Pack racks", notes: "", phase: null, dueDay: "2026-11-15", dateAssumption: "Midpoint" }],
      equipment: [
        {
          id: "e1",
          name: "USB-C Dock",
          kind: "stock",
          stockItemId: "stock-dock",
          stockSku: "DOCK-USBC",
          categoryId: null,
          categoryName: null,
          quantity: 10,
          availableInStock: 999, // ignored; real snapshot says 4
          toAcquireQty: 0, // recomputed to 6
          unitCostMinor: 25000, // differs from recorded 18000 -> demoted to estimate
          currency: "USD",
          costBasis: "recorded_stock",
          quantityAssumption: "10 docks",
          costAssumption: "Custom quote",
        },
      ],
      assumptions: [],
      risks: [],
    },
    snapshot,
  );
  assert.equal(edited.ok, true);
  if (edited.ok) {
    assert.equal(edited.draft.equipment[0]!.availableInStock, 4);
    assert.equal(edited.draft.equipment[0]!.toAcquireQty, 6);
    assert.equal(edited.draft.equipment[0]!.costBasis, "estimate");
  }
});

test("buildEmptyProjectPlanDraft notes location scope and missing modules honestly", () => {
  const snapshot = makeSnapshot({
    accessSummary: {
      includesInventory: false,
      includesAssets: false,
      locationScoped: true,
      accessibleLocationCount: 1,
    },
  });
  const empty = buildEmptyProjectPlanDraft(snapshot);
  assert.equal(empty.startDay, "2026-11-10");
  assert.equal(empty.dueDay, "2026-12-01");
  assert.ok(empty.assumptions.some((a) => a.includes("Inventory")));
  assert.ok(empty.assumptions.some((a) => a.includes("location scope")));
});
