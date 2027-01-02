import assert from "node:assert/strict";
import test from "node:test";
import {
  computeStockForecast,
  normalizeStockForecastResult,
  sanitizeStockForecastForAi,
  type StockForecastInputItem,
} from "@itam/shared";

const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const DAY_MS = 86_400_000;

function makeItem(overrides: Partial<StockForecastInputItem> = {}): StockForecastInputItem {
  return {
    stockItemId: "s1",
    sku: "USB-C-DOCK",
    name: "USB-C Docking Station",
    unit: "each",
    categoryName: "Accessories",
    onHand: 5,
    currentReorderPoint: 10,
    explicitReorderPoint: 10,
    unitCostMinor: 15000,
    unitCurrency: "USD",
    issued30d: 15,
    issued90d: 45,
    issued180d: 90,
    incomingPoQty: 0,
    upcomingKitDemand: 2,
    avgLeadTimeDays: 10,
    lastVendorName: "CDW",
    lastVendorId: "v1",
    lastMovementAt: NOW - 2 * DAY_MS,
    ...overrides,
  };
}

test("computeStockForecast calculates weighted burn velocity, stockout ETA, kit demand, and dead stock accurately", () => {
  const snapshot = computeStockForecast(
    [
      makeItem({ stockItemId: "s_critical", sku: "DOCK-1", onHand: 5, upcomingKitDemand: 2 }),
      makeItem({ stockItemId: "s_out", sku: "CABLE-0", onHand: 0, issued30d: 10, issued90d: 30, issued180d: 60 }),
      makeItem({
        stockItemId: "s_dead",
        sku: "VGA-OLD",
        onHand: 24,
        issued30d: 0,
        issued90d: 0,
        issued180d: 0,
        upcomingKitDemand: 0,
        lastMovementAt: NOW - 220 * DAY_MS,
      }),
    ],
    { nowMs: NOW, targetCoverDays: 45, defaultLeadTimeDays: 10 },
  );

  assert.equal(snapshot.totalSkus, 3);
  assert.equal(snapshot.counts.stockout_now, 1);
  assert.equal(snapshot.counts.critical, 1);
  assert.equal(snapshot.counts.dead_stock, 1);

  const critical = snapshot.items.find((i) => i.stockItemId === "s_critical")!;
  assert.equal(critical.dailyBurnRate, 0.5);
  assert.equal(critical.effectiveAvailable, 3); // 5 onHand - 2 upcomingKitDemand
  assert.equal(critical.daysOfCover, 6);
  assert.equal(critical.projectedStockoutDay, "2027-01-07");
  assert.ok(critical.suggestedOrderQty > 0);
  assert.equal(critical.estimatedOrderMinor, critical.suggestedOrderQty * 15000);
});

test("sanitizeStockForecastForAi and normalizeStockForecastResult drop unknown stockItemIds", () => {
  const snapshot = computeStockForecast([makeItem({ stockItemId: "s1" })], { nowMs: NOW });
  const sanitized = sanitizeStockForecastForAi(snapshot);
  assert.equal(sanitized.items.length, 1);

  const normalized = normalizeStockForecastResult(
    {
      overview: "USB-C docks will stock out in 6 days.",
      insights: [
        {
          severity: "high",
          title: "Order USB-C docks now",
          summary: "Only 6 days of cover remaining.",
          stockItemIds: ["s1", "fake_sku_id"],
          recommendedAction: "Draft replenishment PO with CDW.",
        },
      ],
      caveats: [],
    },
    snapshot,
  );
  assert.deepEqual(normalized.insights[0]?.stockItemIds, ["s1"]);
});
