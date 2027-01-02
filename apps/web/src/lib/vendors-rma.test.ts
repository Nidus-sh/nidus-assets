import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanVendorAliases,
  cleanVendorUrl,
  isRmaOpen,
  isRmaOverdue,
  nextRmaStage,
  recordMatchesVendor,
  summarizeVendorSpend,
  vendorMatchKeys,
  vendorNameKey,
} from "../../../../packages/shared/src/index.ts";

test("vendorNameKey, aliases, and record matching normalize legacy vendor variants", () => {
  assert.equal(vendorNameKey("  Dell   Depot "), "dell depot");
  const aliases = cleanVendorAliases(["Dell", "Dell depot", "dell   depot", "Dell Inc."], "Dell");
  assert.deepEqual(aliases, ["Dell depot", "Dell Inc."]);

  const keys = vendorMatchKeys({ name: "Dell", aliases });
  assert.equal(recordMatchesVendor({ vendor: "DELL DEPOT" }, "v1", keys), true);
  assert.equal(recordMatchesVendor({ vendorId: "v1", vendor: "Other" }, "v1", keys), true);
  assert.equal(recordMatchesVendor({ vendorId: "v2", vendor: "Dell" }, "v1", keys), false);
  assert.equal(recordMatchesVendor({ vendor: "Apple" }, "v1", keys), false);
});

test("cleanVendorUrl accepts https/http and rejects unsafe schemes", () => {
  assert.deepEqual(cleanVendorUrl("dell.com/support"), { ok: true, url: "https://dell.com/support" });
  assert.deepEqual(cleanVendorUrl(""), { ok: true, url: undefined });
  assert.equal(cleanVendorUrl("javascript:alert(1)").ok, false);
  assert.equal(cleanVendorUrl("not-a-domain").ok, false);
});

test("summarizeVendorSpend keeps currencies strictly separate and skips cancelled/archived items", () => {
  const buckets = summarizeVendorSpend({
    invoices: [
      { amountMinor: 10000, currency: "usd" },
      { amountMinor: 5000, currency: "EUR" },
    ],
    purchaseOrders: [
      { totalMinor: 25000, currency: "USD", status: "ordered" },
      { totalMinor: 99999, currency: "USD", status: "cancelled" },
    ],
    contracts: [
      { annualCostMinor: 120000, currency: "USD", isArchived: false },
      { annualCostMinor: 50000, currency: "USD", isArchived: true },
    ],
    licenses: [{ annualCostMinor: 60000, currency: "EUR", isArchived: false }],
    repairs: [{ costMinor: 1500, currency: "USD", status: "done" }],
    rmas: [
      { costMinor: 500, creditMinor: 4000, currency: "USD", status: "closed" },
      { costMinor: 9999, creditMinor: 9999, currency: "USD", status: "cancelled" },
    ],
  });
  assert.deepEqual(buckets, [
    {
      currency: "EUR",
      invoiceMinor: 5000,
      purchaseOrderMinor: 0,
      annualContractMinor: 0,
      annualLicenseMinor: 60000,
      repairAndRmaMinor: 0,
      rmaCreditMinor: 0,
    },
    {
      currency: "USD",
      invoiceMinor: 10000,
      purchaseOrderMinor: 25000,
      annualContractMinor: 120000,
      annualLicenseMinor: 0,
      repairAndRmaMinor: 2000,
      rmaCreditMinor: 4000,
    },
  ]);
});

test("RMA lifecycle helpers detect open, overdue, and next stages accurately", () => {
  assert.equal(isRmaOpen("requested"), true);
  assert.equal(isRmaOpen("return_shipped"), true);
  assert.equal(isRmaOpen("closed"), false);
  assert.equal(isRmaOpen("cancelled"), false);

  assert.equal(isRmaOverdue({ status: "shipped", expectedReturnDay: "2026-12-31" }, "2027-01-01"), true);
  assert.equal(isRmaOverdue({ status: "shipped", expectedReturnDay: "2027-01-01" }, "2027-01-01"), false);
  assert.equal(isRmaOverdue({ status: "closed", expectedReturnDay: "2026-12-01" }, "2027-01-01"), false);

  assert.equal(nextRmaStage("requested"), "approved");
  assert.equal(nextRmaStage("approved"), "shipped");
  assert.equal(nextRmaStage("shipped"), "at_vendor");
  assert.equal(nextRmaStage("at_vendor"), "return_shipped");
  assert.equal(nextRmaStage("return_shipped"), "closed");
  assert.equal(nextRmaStage("closed"), null);
});
