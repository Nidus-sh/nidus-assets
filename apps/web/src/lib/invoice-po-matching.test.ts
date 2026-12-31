import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDeterministicPoMappings,
  evaluatePoMatchDeterministic,
  normalizeInvoicePoAiResult,
  summarizeInvoiceAmounts,
  type InvoicePoCandidateOrder,
  type InvoicePoMatchSnapshot,
} from "@itam/shared";

function makeOrder(overrides: Partial<InvoicePoCandidateOrder> = {}): InvoicePoCandidateOrder {
  return {
    orderId: "po-1",
    number: "PO-2026-10",
    vendor: "Acme Hardware",
    costCenter: "Engineering",
    expectedDay: "2026-11-15",
    currency: "USD",
    totalMinor: 505000, // 5 * 100000 + 10 * 500
    status: "partial",
    revision: 2,
    lines: [
      { index: 0, name: "Latitude 5450", sku: null, kind: "asset", quantity: 5, received: 2, unitCostMinor: 100000 },
      { index: 1, name: "HDMI cable", sku: "HDMI-2M", kind: "stock", quantity: 10, received: 10, unitCostMinor: 500 },
    ],
    linkedInvoices: [],
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<InvoicePoMatchSnapshot> = {}): InvoicePoMatchSnapshot {
  return {
    invoiceId: "inv-1",
    invoiceNumber: "INV-1001",
    vendor: "Acme Hardware",
    purchaseOrderNumber: "PO-2026-10",
    invoiceDateDay: "2026-11-01",
    currency: "USD",
    statedSubtotalMinor: 505000,
    statedTaxMinor: 40400,
    statedTotalMinor: 545400,
    hasExtraction: true,
    extractionReadBy: "gemini:gemini-2.5-flash",
    priorInventoryImport: false,
    currentlyLinkedOrderId: null,
    invoiceLines: [
      {
        index: 0,
        description: "Dell Latitude 5450 Laptop",
        kind: "asset",
        otherChargeKind: null,
        quantity: 5,
        unitPriceMinor: 100000,
        lineTotalMinor: 500000,
        manufacturer: "Dell",
        model: "Latitude 5450",
        partNumber: null,
        serialCount: 5,
      },
      {
        index: 1,
        description: "2m HDMI cable",
        kind: "stock",
        otherChargeKind: null,
        quantity: 10,
        unitPriceMinor: 500,
        lineTotalMinor: 5000,
        manufacturer: null,
        model: null,
        partNumber: "HDMI-2M",
        serialCount: 0,
      },
      {
        index: 2,
        description: "Sales Tax 8%",
        kind: "other",
        otherChargeKind: "tax",
        quantity: 1,
        unitPriceMinor: 40400,
        lineTotalMinor: 40400,
        manufacturer: null,
        model: null,
        partNumber: null,
        serialCount: 0,
      },
    ],
    candidateOrders: [makeOrder()],
    duplicateSignals: [],
    ...overrides,
  };
}

test("deterministic amounts, tax breakdown, price discrepancies, and strict currency separation", () => {
  // 1) Matching items + tax + partial receipt (only 2/5 laptops received -> partial_delivery flagged!)
  const snap = makeSnapshot();
  const order = snap.candidateOrders[0]!;
  const mappings = buildDeterministicPoMappings(snap.invoiceLines, order);
  const cmp = evaluatePoMatchDeterministic(snap, order.orderId, mappings)!;

  assert.equal(cmp.currencyMatch, true);
  assert.equal(cmp.amounts.merchandiseMinor, 505000);
  assert.equal(cmp.amounts.taxMinor, 40400);
  assert.equal(cmp.amounts.mathMismatchMinor, null);
  assert.equal(cmp.merchandiseVarianceMinor, 0);
  assert.ok(cmp.discrepancies.some((d) => d.kind === "tax_present" && d.severity === "info"));
  assert.ok(cmp.discrepancies.some((d) => d.kind === "partial_delivery"));

  // 2) Unit price bump + broken invoice total math
  const priceDiffSnap = makeSnapshot({
    statedTotalMinor: 560000, // wrong total vs 515000 + 40400
    invoiceLines: [
      { ...snap.invoiceLines[0]!, unitPriceMinor: 102000, lineTotalMinor: 510000 },
      snap.invoiceLines[1]!,
      snap.invoiceLines[2]!,
    ],
  });
  const priceCmp = evaluatePoMatchDeterministic(priceDiffSnap, order.orderId, mappings)!;
  assert.ok(priceCmp.discrepancies.some((d) => d.kind === "unit_price_mismatch" && d.severity === "high"));
  assert.ok(priceCmp.discrepancies.some((d) => d.kind === "tax_math_mismatch" && d.severity === "medium"));
  assert.equal(priceCmp.merchandiseVarianceMinor, 10000);

  // 3) Currency mismatch (EUR vs USD): never convert, withhold all variances!
  const eurSnap = makeSnapshot({ currency: "EUR" });
  const eurCmp = evaluatePoMatchDeterministic(eurSnap, order.orderId, mappings)!;
  assert.equal(eurCmp.currencyMatch, false);
  assert.equal(eurCmp.merchandiseVarianceMinor, null);
  assert.equal(eurCmp.cumulativeVarianceMinor, null);
  assert.equal(eurCmp.totalVarianceMinor, null);
  assert.ok(eurCmp.discrepancies.some((d) => d.kind === "currency_mismatch" && d.severity === "high"));
});

test("split invoices track cumulative billing and flag over-invoicing and duplicate billing", () => {
  // Split invoice #2 billing the remaining 3 laptops + 10 cables after split invoice #1 billed 2 laptops
  const splitOrder = makeOrder({
    status: "received",
    lines: [
      { index: 0, name: "Latitude 5450", sku: null, kind: "asset", quantity: 5, received: 5, unitCostMinor: 100000 },
      { index: 1, name: "HDMI cable", sku: "HDMI-2M", kind: "stock", quantity: 10, received: 10, unitCostMinor: 500 },
    ],
    linkedInvoices: [
      {
        invoiceId: "inv-split-1",
        invoiceNumber: "INV-1001-A",
        vendor: "Acme Hardware",
        amountMinor: 200000,
        currency: "USD",
        invoiceDateDay: "2026-10-25",
        billedByPoLine: [2, 0],
        merchandiseMinor: 200000,
      },
    ],
  });

  const split2Snap = makeSnapshot({
    invoiceId: "inv-split-2",
    invoiceNumber: "INV-1001-B",
    statedSubtotalMinor: 305000,
    statedTaxMinor: 0,
    statedTotalMinor: 305000,
    candidateOrders: [splitOrder],
    invoiceLines: [
      {
        index: 0,
        description: "Latitude 5450",
        kind: "asset",
        otherChargeKind: null,
        quantity: 3,
        unitPriceMinor: 100000,
        lineTotalMinor: 300000,
        manufacturer: "Dell",
        model: "Latitude 5450",
        partNumber: null,
        serialCount: 3,
      },
      {
        index: 1,
        description: "HDMI cable",
        kind: "stock",
        otherChargeKind: null,
        quantity: 10,
        unitPriceMinor: 500,
        lineTotalMinor: 5000,
        manufacturer: null,
        model: null,
        partNumber: "HDMI-2M",
        serialCount: 0,
      },
    ],
  });

  const split2Mappings = buildDeterministicPoMappings(split2Snap.invoiceLines, splitOrder);
  const split2Cmp = evaluatePoMatchDeterministic(split2Snap, splitOrder.orderId, split2Mappings)!;
  assert.equal(split2Cmp.isSplitInvoice, true);
  assert.equal(split2Cmp.priorLinkedInvoiceCount, 1);
  assert.equal(split2Cmp.cumulativeBilledMerchandiseMinor, 505000);
  assert.equal(split2Cmp.cumulativeVarianceMinor, 0);
  assert.equal(split2Cmp.cleanMatch, true);

  // Over-invoiced duplicate split invoice billing 4 laptops (2 prior + 4 = 6 > 5 ordered!)
  const overSnap = makeSnapshot({
    ...split2Snap,
    invoiceId: "inv-dup-3",
    statedSubtotalMinor: 405000,
    statedTotalMinor: 405000,
    invoiceLines: [
      { ...split2Snap.invoiceLines[0]!, quantity: 4, lineTotalMinor: 400000 },
      split2Snap.invoiceLines[1]!,
    ],
  });
  const overCmp = evaluatePoMatchDeterministic(overSnap, splitOrder.orderId, split2Mappings)!;
  assert.equal(overCmp.cleanMatch, false);
  assert.ok(overCmp.discrepancies.some((d) => d.kind === "over_invoiced" && d.severity === "high"));
  assert.ok(overCmp.discrepancies.some((d) => d.kind === "possible_duplicate_billing" && d.severity === "high"));
  assert.ok(overCmp.discrepancies.some((d) => d.kind === "total_mismatch" && d.severity === "high"));
});

test("flags unmatched invoice lines and overlapping vendor / PO references", () => {
  const poA = makeOrder({ orderId: "po-1", number: "PO-2026-10", vendor: "Acme Hardware" });
  const poB = makeOrder({ orderId: "po-2", number: "PO-2026-10A", vendor: "Acme Hardware", status: "ordered" });
  const snap = makeSnapshot({
    candidateOrders: [poA, poB],
    invoiceLines: [
      {
        index: 0,
        description: "Mystery USB-C Hub not ordered",
        kind: "stock",
        otherChargeKind: null,
        quantity: 2,
        unitPriceMinor: 4900,
        lineTotalMinor: 9800,
        manufacturer: null,
        model: null,
        partNumber: "HUB-999",
        serialCount: 0,
      },
    ],
  });

  const mappings = buildDeterministicPoMappings(snap.invoiceLines, poA);
  const cmp = evaluatePoMatchDeterministic(snap, poA.orderId, mappings)!;
  assert.equal(cmp.unmatchedInvoiceLines.length, 1);
  assert.ok(cmp.discrepancies.some((d) => d.kind === "unmatched_invoice_line"));
  assert.deepEqual(cmp.overlappingCandidateIds, ["po-2"]);
  assert.ok(cmp.discrepancies.some((d) => d.kind === "overlapping_vendor_reference"));
});

test("normalizeInvoicePoAiResult grounds order IDs, preserves exact SKU matches, and drops hallucinated indices", () => {
  const snap = makeSnapshot();
  const normalized = normalizeInvoicePoAiResult(
    {
      suggestedOrderId: "po-1",
      summary: "Matched PO-2026-10.",
      candidateRankings: [
        { orderId: "po-1", confidence: "high", reason: "Matches PO number" },
        { orderId: "po-hallucinated", confidence: "high", reason: "Fake order" },
      ],
      lineMappings: [
        { invoiceLineIndex: 0, poLineIndex: 0, confidence: "high", reason: "Laptop model matches" },
        // AI tries to mis-map exact SKU HDMI-2M to line 0 -> exact deterministic SKU match must win!
        { invoiceLineIndex: 1, poLineIndex: 0, confidence: "low", reason: "Bad guess" },
        // AI tries to map tax line (kind: other) -> must be ignored!
        { invoiceLineIndex: 2, poLineIndex: 99, confidence: "low", reason: "Tax" },
      ],
      reviewNotes: ["Check tax line", "Check tax line"],
    },
    snap,
  );

  assert.equal(normalized.suggestedOrderId, "po-1");
  assert.equal(normalized.candidateRankings.length, 1);
  assert.equal(normalized.lineMappings.length, 2);
  assert.equal(normalized.lineMappings.find((m) => m.invoiceLineIndex === 1)?.poLineIndex, 1);
  assert.equal(normalized.lineMappings.find((m) => m.invoiceLineIndex === 1)?.confidence, "exact");
  assert.equal(normalized.reviewNotes.length, 1);

  const breakdown = summarizeInvoiceAmounts(snap);
  assert.equal(breakdown.taxSource, "explicit");
  assert.equal(breakdown.taxMinor, 40400);
});
