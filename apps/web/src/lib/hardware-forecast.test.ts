import assert from "node:assert/strict";
import test from "node:test";
import { groupForecast } from "@itam/shared";

test("the annual budget is counted once across quarters, with separate currency and unknown buckets", () => {
  const item = { costCenter: "IT Ops", quarter: 1, currency: "USD", estimateMinor: 300, budgetMinor: 1000 };
  const groups = groupForecast([
    item,
    { ...item, costCenter: "it  ops", quarter: 4, estimateMinor: 800 },
    { ...item, currency: "EUR", budgetMinor: null },
    { ...item, quarter: null },
    { ...item, currency: null, estimateMinor: null, budgetMinor: null },
    { ...item, costCenter: null, budgetMinor: null, estimateMinor: 0 },
  ]);
  assert.equal(groups.length, 4);
  const usd = groups.find((group) => group.budget !== null)!;
  assert.equal(usd.total, 1100);
  assert.equal(usd.budget, 1000);
  assert.deepEqual(usd.quarters, [
    { count: 1, cost: 300 },
    { count: 0, cost: 0 },
    { count: 0, cost: 0 },
    { count: 1, cost: 800 },
  ]);
  assert.equal(groups.find((group) => group.currency === null)?.quarters[0]?.count, 1);
  assert.equal(groups.find((group) => group.center === "No cost center")?.total, 0);
});
