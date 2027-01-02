/**
 * Deterministic invoice-to-purchase-order matching, line reconciliation, and
 * discrepancy detection (#221).
 *
 * Pure module with zero Convex/DOM dependencies so server, web, and mobile
 * share identical math for quantities, unit prices, taxes, currencies, totals,
 * split invoices, partial deliveries, possible duplicate billing, and
 * overlapping vendor references.
 *
 * AI may suggest candidate POs and semantic line mappings (e.g. matching a
 * verbose vendor description to a PO model/SKU), but ALL calculations,
 * discrepancy checks, and grounding run deterministically here.
 */

import type { InvoiceLineKind } from "./invoiceExtraction";
import { orderNumber } from "./purchaseOrders";
import { formatMinor } from "./reporting";

export const PO_MATCH_STATUSES = ["draft", "running", "ready", "approved", "failed"] as const;
export type PoMatchRunStatus = (typeof PO_MATCH_STATUSES)[number];

export const PO_MATCH_STATUS_LABELS: Record<PoMatchRunStatus, string> = {
  draft: "Manual review",
  running: "Matching with AI",
  ready: "Ready for approval",
  approved: "Approved & linked",
  failed: "AI match failed",
};

export const PO_DISCREPANCY_KINDS = [
  "currency_mismatch",
  "quantity_mismatch",
  "over_invoiced",
  "unit_price_mismatch",
  "tax_present",
  "tax_math_mismatch",
  "total_mismatch",
  "unmatched_invoice_line",
  "unbilled_po_line",
  "partial_delivery",
  "possible_duplicate_billing",
  "overlapping_vendor_reference",
  "prior_inventory_import",
] as const;
export type PoDiscrepancyKind = (typeof PO_DISCREPANCY_KINDS)[number];

export const PO_DISCREPANCY_LABELS: Record<PoDiscrepancyKind, string> = {
  currency_mismatch: "Currency mismatch",
  quantity_mismatch: "Quantity mismatch",
  over_invoiced: "Over-invoiced",
  unit_price_mismatch: "Unit price mismatch",
  tax_present: "Tax / charges added",
  tax_math_mismatch: "Total math mismatch",
  total_mismatch: "Total mismatch",
  unmatched_invoice_line: "Unmatched invoice line",
  unbilled_po_line: "Remaining PO balance",
  partial_delivery: "Partial delivery / receipt gap",
  possible_duplicate_billing: "Possible duplicate billing",
  overlapping_vendor_reference: "Overlapping vendor reference",
  prior_inventory_import: "Prior inventory review",
};

export const PO_DISCREPANCY_SEVERITIES = ["high", "medium", "info"] as const;
export type PoDiscrepancySeverity = (typeof PO_DISCREPANCY_SEVERITIES)[number];

export const PO_MATCH_NOTES_MAX = 2000;
export const PO_MATCH_MAX_CANDIDATES = 25;

/* ----------------------------- Snapshot types ------------------------------ */

export type OtherChargeKind = "tax" | "shipping" | "discount" | "other_charge";

export type InvoicePoSnapshotLine = {
  index: number;
  description: string;
  kind: InvoiceLineKind;
  otherChargeKind: OtherChargeKind | null;
  quantity: number;
  unitPriceMinor: number | null;
  lineTotalMinor: number | null;
  manufacturer: string | null;
  model: string | null;
  partNumber: string | null;
  serialCount: number;
};

export type InvoicePoCandidateLine = {
  index: number;
  name: string;
  sku: string | null;
  kind: "asset" | "stock";
  quantity: number;
  received: number;
  unitCostMinor: number;
};

export type InvoicePoLinkedSibling = {
  invoiceId: string;
  invoiceNumber: string | null;
  vendor: string | null;
  amountMinor: number | null;
  currency: string | null;
  invoiceDateDay: string | null;
  /** Billed quantities per PO line index from this already-linked split invoice (if mapped/extracted). */
  billedByPoLine: number[];
  merchandiseMinor: number | null;
};

export type InvoicePoCandidateOrder = {
  orderId: string;
  number: string;
  vendor: string;
  costCenter: string;
  expectedDay: string;
  currency: string;
  totalMinor: number;
  status: "pending_approval" | "ordered" | "partial" | "received" | "cancelled";
  revision: number;
  lines: InvoicePoCandidateLine[];
  linkedInvoices: InvoicePoLinkedSibling[];
};

export type InvoiceDuplicateSignal = {
  invoiceId: string;
  invoiceNumber: string | null;
  vendor: string | null;
  amountMinor: number | null;
  currency: string | null;
  invoiceDateDay: string | null;
  linkedOrderId: string | null;
  linkedOrderNumber: string | null;
  reason: string;
};

export type InvoicePoMatchSnapshot = {
  invoiceId: string;
  invoiceNumber: string | null;
  vendor: string | null;
  purchaseOrderNumber: string | null;
  invoiceDateDay: string | null;
  currency: string | null;
  statedSubtotalMinor: number | null;
  statedTaxMinor: number | null;
  statedTotalMinor: number | null;
  hasExtraction: boolean;
  extractionReadBy: string | null;
  priorInventoryImport: boolean;
  currentlyLinkedOrderId: string | null;
  invoiceLines: InvoicePoSnapshotLine[];
  candidateOrders: InvoicePoCandidateOrder[];
  duplicateSignals: InvoiceDuplicateSignal[];
};

/* ----------------------------- Mapping & AI types -------------------------- */

export type MappingConfidence = "exact" | "high" | "medium" | "low" | "manual";

export type InvoicePoLineMapping = {
  invoiceLineIndex: number;
  poLineIndex: number | null;
  confidence: MappingConfidence;
  reason: string;
  manualOverride: boolean;
};

export type RawInvoicePoCandidateRank = {
  orderId: string;
  confidence: "high" | "medium" | "low";
  reason: string;
};

export type RawInvoicePoLineSuggestion = {
  invoiceLineIndex: number;
  poLineIndex: number | null;
  confidence: "high" | "medium" | "low";
  reason: string;
};

export type RawInvoicePoAiResult = {
  suggestedOrderId: string | null;
  summary: string;
  candidateRankings: RawInvoicePoCandidateRank[];
  lineMappings: RawInvoicePoLineSuggestion[];
  reviewNotes: string[];
};

export type InvoicePoCandidateRank = {
  orderId: string;
  orderNumber: string;
  vendor: string;
  confidence: "high" | "medium" | "low";
  reason: string;
};

export type InvoicePoAiResult = {
  suggestedOrderId: string | null;
  summary: string;
  candidateRankings: InvoicePoCandidateRank[];
  lineMappings: InvoicePoLineMapping[];
  reviewNotes: string[];
};

/* ----------------------------- Comparison types ---------------------------- */

export type PoLineComparisonStatus =
  | "matched"
  | "partial_invoice"
  | "over_billed"
  | "price_mismatch"
  | "unbilled"
  | "ahead_of_receipt";

export type PoLineComparison = {
  poLineIndex: number;
  name: string;
  sku: string | null;
  kind: "asset" | "stock";
  orderedQty: number;
  receivedQty: number;
  priorBilledQty: number;
  thisInvoiceQty: number;
  cumulativeBilledQty: number;
  remainingUnbilledQty: number;
  poUnitCostMinor: number;
  invoiceUnitPricesMinor: number[];
  unitPriceDiffMinor: number | null;
  mappedInvoiceLineIndices: number[];
  status: PoLineComparisonStatus;
};

export type PoDiscrepancy = {
  id: string;
  kind: PoDiscrepancyKind;
  severity: PoDiscrepancySeverity;
  title: string;
  detail: string;
  invoiceLineIndex: number | null;
  poLineIndex: number | null;
};

export type InvoiceAmountBreakdown = {
  merchandiseMinor: number;
  taxMinor: number;
  shippingOrFeesMinor: number;
  discountsMinor: number;
  computedTotalMinor: number;
  statedSubtotalMinor: number | null;
  statedTotalMinor: number | null;
  taxSource: "explicit" | "lines" | "inferred" | "none";
  mathMismatchMinor: number | null;
};

export type DeterministicPoComparison = {
  orderId: string;
  orderNumber: string;
  orderVendor: string;
  orderStatus: InvoicePoCandidateOrder["status"];
  poCurrency: string;
  invoiceCurrency: string | null;
  currencyMatch: boolean;
  isSplitInvoice: boolean;
  priorLinkedInvoiceCount: number;
  poSubtotalMinor: number;
  priorLinkedMerchandiseMinor: number;
  cumulativeBilledMerchandiseMinor: number;
  amounts: InvoiceAmountBreakdown;
  /** Only populated when `currencyMatch === true`; null when currencies differ (never converted). */
  merchandiseVarianceMinor: number | null;
  cumulativeVarianceMinor: number | null;
  totalVarianceMinor: number | null;
  lineComparisons: PoLineComparison[];
  unmatchedInvoiceLines: Array<{
    invoiceLineIndex: number;
    description: string;
    kind: InvoiceLineKind;
    quantity: number;
    unitPriceMinor: number | null;
    lineTotalMinor: number | null;
  }>;
  overlappingCandidateIds: string[];
  discrepancies: PoDiscrepancy[];
  highSeverityCount: number;
  mediumSeverityCount: number;
  infoCount: number;
  cleanMatch: boolean;
};

/* ------------------------------- Helpers ----------------------------------- */

const TAX_RE = /\b(sales\s*tax|use\s*tax|state\s*tax|local\s*tax|tax|vat|gst|hst|pst|qst|duty|tariffs?)\b/i;
const SHIPPING_RE = /\b(shipping|freight|delivery|handling|postage|courier|express\s*ship)\b/i;
const DISCOUNT_RE = /\b(discount|credit|rebate|promo|promotion|allowance)\b/i;

export function normKey(text: string | null | undefined): string {
  return (text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function tokensOf(text: string | null | undefined): string[] {
  return (text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

/** Classifies a `kind: "other"` invoice line so taxes, shipping, and discounts are calculated deterministically. */
export function classifyOtherLine(description: string, lineTotalMinor: number | null): OtherChargeKind {
  if (TAX_RE.test(description)) return "tax";
  if (DISCOUNT_RE.test(description) || (lineTotalMinor !== null && lineTotalMinor < 0)) return "discount";
  if (SHIPPING_RE.test(description)) return "shipping";
  return "other_charge";
}

function lineAmountMinor(line: Pick<InvoicePoSnapshotLine, "quantity" | "unitPriceMinor" | "lineTotalMinor">): number | null {
  if (line.lineTotalMinor !== null) return line.lineTotalMinor;
  if (line.unitPriceMinor !== null) return line.unitPriceMinor * line.quantity;
  return null;
}

/** Deterministically summarizes merchandise subtotal, taxes, shipping/fees, discounts, and stated total checks. */
export function summarizeInvoiceAmounts(snapshot: Pick<
  InvoicePoMatchSnapshot,
  "statedSubtotalMinor" | "statedTaxMinor" | "statedTotalMinor" | "invoiceLines"
>): InvoiceAmountBreakdown {
  let merchandiseMinor = 0;
  let lineTaxMinor = 0;
  let shippingOrFeesMinor = 0;
  let discountsMinor = 0;
  let hasItemPrice = false;
  let hasTaxLine = false;

  for (const line of snapshot.invoiceLines) {
    const amt = lineAmountMinor(line);
    if (line.kind !== "other") {
      if (amt !== null) {
        merchandiseMinor += amt;
        hasItemPrice = true;
      }
      continue;
    }
    const kind = line.otherChargeKind ?? classifyOtherLine(line.description, amt);
    if (amt === null) continue;
    if (kind === "tax") {
      lineTaxMinor += Math.abs(amt);
      hasTaxLine = true;
    } else if (kind === "discount") {
      discountsMinor += Math.abs(amt);
    } else {
      shippingOrFeesMinor += Math.abs(amt);
    }
  }

  // If there are no extracted line prices, fall back to stated subtotal or total for comparison visibility.
  if (!hasItemPrice && snapshot.statedSubtotalMinor !== null) {
    merchandiseMinor = snapshot.statedSubtotalMinor;
  } else if (!hasItemPrice && snapshot.invoiceLines.length === 0 && snapshot.statedTotalMinor !== null) {
    merchandiseMinor = Math.max(0, snapshot.statedTotalMinor - (snapshot.statedTaxMinor ?? 0));
  }

  let taxMinor = 0;
  let taxSource: InvoiceAmountBreakdown["taxSource"] = "none";
  if (snapshot.statedTaxMinor !== null && snapshot.statedTaxMinor > 0) {
    taxMinor = snapshot.statedTaxMinor;
    taxSource = "explicit";
  } else if (hasTaxLine && lineTaxMinor > 0) {
    taxMinor = lineTaxMinor;
    taxSource = "lines";
  } else if (
    snapshot.statedTotalMinor !== null &&
    snapshot.statedSubtotalMinor !== null &&
    snapshot.statedTotalMinor > snapshot.statedSubtotalMinor + shippingOrFeesMinor - discountsMinor
  ) {
    taxMinor = snapshot.statedTotalMinor - (snapshot.statedSubtotalMinor + shippingOrFeesMinor - discountsMinor);
    taxSource = "inferred";
  }

  const computedTotalMinor = merchandiseMinor + taxMinor + shippingOrFeesMinor - discountsMinor;
  const mathMismatchMinor =
    snapshot.statedTotalMinor !== null && (hasItemPrice || snapshot.statedSubtotalMinor !== null)
      ? snapshot.statedTotalMinor - computedTotalMinor
      : null;

  return {
    merchandiseMinor,
    taxMinor,
    shippingOrFeesMinor,
    discountsMinor,
    computedTotalMinor,
    statedSubtotalMinor: snapshot.statedSubtotalMinor,
    statedTotalMinor: snapshot.statedTotalMinor,
    taxSource,
    mathMismatchMinor: mathMismatchMinor !== null && mathMismatchMinor !== 0 ? mathMismatchMinor : null,
  };
}

/**
 * Deterministic line matcher that works with ZERO AI:
 * matches SKU/partNumber, exact model/manufacturer+model, or unambiguous description match.
 * Refuses to guess on ambiguous multi-line ties (`poLineIndex: null`).
 */
export function buildDeterministicPoMappings(
  invoiceLines: readonly InvoicePoSnapshotLine[],
  order: InvoicePoCandidateOrder,
): InvoicePoLineMapping[] {
  const out: InvoicePoLineMapping[] = [];
  for (const item of invoiceLines) {
    if (item.kind === "other") continue;

    const scored: Array<{ index: number; tier: 1 | 2 | 3; reason: string }> = [];
    for (const line of order.lines) {
      const code = normKey(line.sku ?? line.name);
      if (!code) continue;

      // Tier 1: exact SKU / partNumber or exact model match
      const exactIdentifiers = line.sku
        ? [item.partNumber]
        : [item.model, [item.manufacturer, item.model].filter(Boolean).join(" "), item.partNumber];
      if (exactIdentifiers.some((val) => normKey(val) === code)) {
        scored.push({
          index: line.index,
          tier: 1,
          reason: line.sku ? `Exact SKU match (${line.sku})` : `Exact model match (${line.name})`,
        });
        continue;
      }

      // Tier 2: exact description match or identifier containment (only when no conflicting SKU/model)
      const explicitIdentifier = line.sku ? item.partNumber : item.model;
      const descKey = normKey(item.description);
      const nameKey = normKey(line.name);
      if (!explicitIdentifier && (descKey === nameKey || (code.length >= 4 && descKey.includes(code)))) {
        scored.push({
          index: line.index,
          tier: 2,
          reason: `Description matches ${line.sku ?? line.name}`,
        });
        continue;
      }

      // Tier 3: strong token overlap (>= 2 shared meaningful tokens and matching asset/stock kind)
      if (!explicitIdentifier && item.kind === line.kind) {
        const poTokens = new Set(tokensOf(`${line.name} ${line.sku ?? ""}`));
        const invTokens = tokensOf(`${item.manufacturer ?? ""} ${item.model ?? ""} ${item.description}`);
        const shared = invTokens.filter((t) => poTokens.has(t));
        if (poTokens.size >= 2 && shared.length >= 2 && shared.length / poTokens.size >= 0.75) {
          scored.push({
            index: line.index,
            tier: 3,
            reason: `Item terms match ${line.name}`,
          });
        }
      }
    }

    const bestTier = scored.length ? Math.min(...scored.map((s) => s.tier)) : null;
    const winners = bestTier === null ? [] : scored.filter((s) => s.tier === bestTier);
    if (winners.length === 1) {
      const win = winners[0]!;
      out.push({
        invoiceLineIndex: item.index,
        poLineIndex: win.index,
        confidence: win.tier === 1 ? "exact" : win.tier === 2 ? "high" : "medium",
        reason: win.reason,
        manualOverride: false,
      });
    } else {
      out.push({
        invoiceLineIndex: item.index,
        poLineIndex: null,
        confidence: "low",
        reason:
          winners.length > 1
            ? `Ambiguous: matches ${winners.length} PO lines; select manually.`
            : "No deterministic match found; map manually or run AI matching.",
        manualOverride: false,
      });
    }
  }
  return out;
}

/** Detects overlapping vendor references (shared vendor with multiple candidate POs or overlapping PO numbers). */
export function detectOverlappingVendorReferences(
  snapshot: Pick<InvoicePoMatchSnapshot, "vendor" | "purchaseOrderNumber" | "candidateOrders">,
  selectedOrder: InvoicePoCandidateOrder,
): { overlappingIds: string[]; reasons: string[] } {
  const overlappingIds: string[] = [];
  const reasons: string[] = [];
  const invPo = snapshot.purchaseOrderNumber ? orderNumber(snapshot.purchaseOrderNumber) : "";
  const invPoKey = normKey(invPo);
  const selectedKey = normKey(selectedOrder.number);
  const selectedVendorKey = normKey(selectedOrder.vendor);
  const invVendorKey = normKey(snapshot.vendor);

  if (invPo && invPo !== selectedOrder.number) {
    reasons.push(`Invoice prints PO reference "${snapshot.purchaseOrderNumber}", which differs from selected ${selectedOrder.number}.`);
  }

  for (const other of snapshot.candidateOrders) {
    if (other.orderId === selectedOrder.orderId || other.status === "cancelled") continue;
    const otherKey = normKey(other.number);
    const otherVendorKey = normKey(other.vendor);

    // 1) Overlapping PO number prefix/suffix (e.g. PO-100 vs PO-100A, or invoice prints PO-100 matching two variants)
    const numberOverlap =
      (invPoKey.length >= 4 && (otherKey.includes(invPoKey) || invPoKey.includes(otherKey))) ||
      (selectedKey.length >= 4 && (otherKey.includes(selectedKey) || selectedKey.includes(otherKey)));

    // 2) Same vendor with another open or partially-received order (overlapping vendor orders)
    const sameVendorOpen =
      selectedVendorKey.length > 0 &&
      otherVendorKey === selectedVendorKey &&
      (other.status === "ordered" || other.status === "partial") &&
      (invVendorKey === "" || invVendorKey === selectedVendorKey);

    if (numberOverlap) {
      overlappingIds.push(other.orderId);
      reasons.push(`Overlapping PO reference with ${other.number} (${other.vendor}, ${formatMinor(other.totalMinor, other.currency)}). Verify the exact order before linking.`);
    } else if (sameVendorOpen) {
      // Check if they share at least one line name/SKU or identical currency+total
      const selectedLineKeys = new Set(selectedOrder.lines.map((l) => normKey(l.sku ?? l.name)));
      const sharedLine = other.lines.some((l) => selectedLineKeys.has(normKey(l.sku ?? l.name)));
      const sameTotal = other.currency === selectedOrder.currency && other.totalMinor === selectedOrder.totalMinor;
      if (sharedLine || sameTotal || !invPo) {
        overlappingIds.push(other.orderId);
        reasons.push(
          `Vendor "${selectedOrder.vendor}" also has open order ${other.number} (${formatMinor(other.totalMinor, other.currency)}${sharedLine ? ", overlapping items" : ""}). Confirm this invoice belongs to ${selectedOrder.number}.`,
        );
      }
    }
  }

  return { overlappingIds: [...new Set(overlappingIds)], reasons };
}

/** Deterministic candidate PO ranking (used both without AI and as fallback when AI fails). */
export function rankCandidateOrdersDeterministic(snapshot: InvoicePoMatchSnapshot): {
  suggestedOrderId: string | null;
  rankings: InvoicePoCandidateRank[];
} {
  const invPo = snapshot.purchaseOrderNumber ? orderNumber(snapshot.purchaseOrderNumber) : "";
  const invPoKey = normKey(invPo);
  const invVendorKey = normKey(snapshot.vendor);
  const amounts = summarizeInvoiceAmounts(snapshot);

  const scored = snapshot.candidateOrders
    .filter((o) => o.status !== "cancelled")
    .map((order) => {
      let score = 0;
      const reasons: string[] = [];
      const poKey = normKey(order.number);

      if (invPo && order.number === invPo) {
        score += 100;
        reasons.push(`Exact PO number match (${order.number})`);
      } else if (invPoKey.length >= 4 && (poKey.includes(invPoKey) || invPoKey.includes(poKey))) {
        score += 45;
        reasons.push(`Partial PO reference overlap with ${invPo}`);
      }

      if (invVendorKey && normKey(order.vendor) === invVendorKey) {
        score += 30;
        reasons.push(`Vendor matches (${order.vendor})`);
      }

      if (snapshot.currency && order.currency === snapshot.currency) {
        score += 10;
        if (amounts.merchandiseMinor === order.totalMinor || snapshot.statedTotalMinor === order.totalMinor) {
          score += 25;
          reasons.push("Exact total match");
        }
      }

      const mappings = buildDeterministicPoMappings(snapshot.invoiceLines, order);
      const matchedCount = mappings.filter((m) => m.poLineIndex !== null).length;
      if (matchedCount > 0) {
        score += Math.min(30, matchedCount * 10);
        reasons.push(`${matchedCount} invoice ${matchedCount === 1 ? "line" : "lines"} matched`);
      }

      const confidence: "high" | "medium" | "low" = score >= 80 ? "high" : score >= 35 ? "medium" : "low";
      return {
        order,
        score,
        rank: {
          orderId: order.orderId,
          orderNumber: order.number,
          vendor: order.vendor,
          confidence,
          reason: reasons.length ? reasons.join(" · ") : "Open purchase order",
        },
      };
    })
    .sort((a, b) => b.score - a.score || a.order.number.localeCompare(b.order.number));

  const top = scored[0];
  const suggestedOrderId = top && top.score >= 35 ? top.order.orderId : null;
  return { suggestedOrderId, rankings: scored.slice(0, 8).map((s) => s.rank) };
}

/**
 * Computes ALL quantities, unit prices, taxes, currencies, totals, split-invoice
 * cumulative billing, partial deliveries, unmatched lines, duplicate billing,
 * and overlapping vendor references deterministically.
 */
export function evaluatePoMatchDeterministic(
  snapshot: InvoicePoMatchSnapshot,
  orderId: string,
  mappings: readonly InvoicePoLineMapping[],
): DeterministicPoComparison | null {
  const order = snapshot.candidateOrders.find((c) => c.orderId === orderId);
  if (!order) return null;

  const amounts = summarizeInvoiceAmounts(snapshot);
  const poSubtotalMinor = order.lines.reduce((sum, l) => sum + l.quantity * l.unitCostMinor, 0);
  const invoiceCurrency = snapshot.currency;
  const currencyMatch = Boolean(invoiceCurrency && invoiceCurrency === order.currency);
  const discrepancies: PoDiscrepancy[] = [];

  const addIssue = (
    kind: PoDiscrepancyKind,
    severity: PoDiscrepancySeverity,
    title: string,
    detail: string,
    invoiceLineIndex: number | null = null,
    poLineIndex: number | null = null,
  ) => {
    discrepancies.push({
      id: `${kind}:${invoiceLineIndex ?? "h"}:${poLineIndex ?? "h"}:${discrepancies.length + 1}`,
      kind,
      severity,
      title,
      detail,
      invoiceLineIndex,
      poLineIndex,
    });
  };

  // 1. Prior direct inventory import warning
  if (snapshot.priorInventoryImport && order.status !== "received") {
    addIssue(
      "prior_inventory_import",
      "high",
      "Invoice already applied via Invoice Review",
      "Items from this invoice may already have been added to inventory. Check existing assets/stock before receiving on the PO.",
    );
  }

  // 2. Currency check (NEVER convert across currencies)
  if (!invoiceCurrency) {
    addIssue(
      "currency_mismatch",
      "medium",
      "Invoice currency missing",
      `Purchase order ${order.number} is in ${order.currency}, but the invoice has no currency recorded. Variances are withheld until currency is verified.`,
    );
  } else if (invoiceCurrency !== order.currency) {
    addIssue(
      "currency_mismatch",
      "high",
      `Currency mismatch (${invoiceCurrency} vs ${order.currency})`,
      `Invoice is billed in ${invoiceCurrency} while PO ${order.number} is in ${order.currency}. Amounts are shown separately without conversion.`,
    );
  }

  // 3. Vendor check
  if (!snapshot.vendor) {
    addIssue("overlapping_vendor_reference", "medium", "Invoice vendor missing", `Confirm the invoice came from ${order.vendor}.`);
  } else if (normKey(snapshot.vendor) !== normKey(order.vendor)) {
    addIssue(
      "overlapping_vendor_reference",
      "medium",
      `Vendor differs (${snapshot.vendor} vs ${order.vendor})`,
      `Invoice vendor "${snapshot.vendor}" does not match PO vendor "${order.vendor}".`,
    );
  }

  // 4. Overlapping vendor / PO reference check
  const overlap = detectOverlappingVendorReferences(snapshot, order);
  for (const reason of overlap.reasons) {
    addIssue("overlapping_vendor_reference", "medium", "Overlapping vendor or PO reference", reason);
  }

  // 5. Split-invoice cumulative baselines from OTHER invoices already linked to this PO
  const siblingLinked = order.linkedInvoices.filter((inv) => inv.invoiceId !== snapshot.invoiceId);
  const priorBilledByLine = order.lines.map((_, idx) =>
    siblingLinked.reduce((sum, inv) => sum + (inv.billedByPoLine[idx] ?? 0), 0),
  );
  const priorLinkedMerchandiseMinor = siblingLinked.reduce((sum, inv) => {
    if (inv.currency && inv.currency !== order.currency) return sum;
    return sum + (inv.merchandiseMinor ?? inv.amountMinor ?? 0);
  }, 0);

  // 6. Map invoice item lines to PO lines
  const mappingByInvIndex = new Map<number, InvoicePoLineMapping>();
  for (const m of mappings) {
    mappingByInvIndex.set(m.invoiceLineIndex, m);
  }

  const thisQtyByPoLine = order.lines.map(() => 0);
  const mappedInvIndicesByPoLine: number[][] = order.lines.map(() => []);
  const unitPricesByPoLine: number[][] = order.lines.map(() => []);
  const unmatchedInvoiceLines: DeterministicPoComparison["unmatchedInvoiceLines"] = [];

  for (const invLine of snapshot.invoiceLines) {
    if (invLine.kind === "other") continue;
    const mapping = mappingByInvIndex.get(invLine.index);
    const poIdx = mapping?.poLineIndex ?? null;
    if (poIdx === null || poIdx < 0 || poIdx >= order.lines.length) {
      unmatchedInvoiceLines.push({
        invoiceLineIndex: invLine.index,
        description: invLine.description,
        kind: invLine.kind,
        quantity: invLine.quantity,
        unitPriceMinor: invLine.unitPriceMinor,
        lineTotalMinor: invLine.lineTotalMinor,
      });
      addIssue(
        "unmatched_invoice_line",
        "medium",
        `Unmatched invoice line: "${invLine.description}"`,
        `Quantity ${invLine.quantity}${invLine.unitPriceMinor !== null && invoiceCurrency ? ` @ ${formatMinor(invLine.unitPriceMinor, invoiceCurrency)}` : ""} is not matched to any line on ${order.number}.`,
        invLine.index,
        null,
      );
      continue;
    }

    const poLine = order.lines[poIdx]!;
    thisQtyByPoLine[poIdx] = (thisQtyByPoLine[poIdx] ?? 0) + invLine.quantity;
    mappedInvIndicesByPoLine[poIdx]!.push(invLine.index);

    // Deterministic unit price and extended line total checks (only within same currency)
    if (invLine.unitPriceMinor === null && invLine.lineTotalMinor === null) {
      addIssue(
        "unit_price_mismatch",
        "medium",
        `${poLine.name}: invoice price missing`,
        `Line "${invLine.description}" has no unit price or line total. PO unit cost is ${formatMinor(poLine.unitCostMinor, order.currency)}.`,
        invLine.index,
        poIdx,
      );
    } else if (currencyMatch) {
      const effectiveUnit =
        invLine.unitPriceMinor !== null
          ? invLine.unitPriceMinor
          : invLine.lineTotalMinor !== null && invLine.quantity > 0
            ? Math.round(invLine.lineTotalMinor / invLine.quantity)
            : null;
      if (effectiveUnit !== null) {
        unitPricesByPoLine[poIdx]!.push(effectiveUnit);
      }
      if (invLine.unitPriceMinor !== null && invLine.unitPriceMinor !== poLine.unitCostMinor) {
        const diff = invLine.unitPriceMinor - poLine.unitCostMinor;
        addIssue(
          "unit_price_mismatch",
          "high",
          `${poLine.name}: unit price differs`,
          `Invoiced ${formatMinor(invLine.unitPriceMinor, order.currency)} vs PO ${formatMinor(poLine.unitCostMinor, order.currency)} (${diff > 0 ? "+" : "-"}${formatMinor(Math.abs(diff), order.currency)} per unit).`,
          invLine.index,
          poIdx,
        );
      } else if (
        invLine.lineTotalMinor !== null &&
        invLine.lineTotalMinor !== poLine.unitCostMinor * invLine.quantity
      ) {
        addIssue(
          "unit_price_mismatch",
          "high",
          `${poLine.name}: line total differs`,
          `Invoiced line total ${formatMinor(invLine.lineTotalMinor, order.currency)} vs expected ${formatMinor(poLine.unitCostMinor * invLine.quantity, order.currency)} (${invLine.quantity} × ${formatMinor(poLine.unitCostMinor, order.currency)}).`,
          invLine.index,
          poIdx,
        );
      }
    }
  }

  // 7. Line-by-line quantity, split-billing, and partial-delivery checks
  const lineComparisons: PoLineComparison[] = [];
  let hasAnyPartialOrUnbilledLine = false;

  for (const poLine of order.lines) {
    const idx = poLine.index;
    const priorQty = priorBilledByLine[idx] ?? 0;
    const thisQty = thisQtyByPoLine[idx] ?? 0;
    const cumulativeQty = priorQty + thisQty;
    const remainingUnbilled = poLine.quantity - cumulativeQty;
    const prices = unitPricesByPoLine[idx] ?? [];
    const priceDiff =
      currencyMatch && prices.length > 0
        ? prices.find((p) => p !== poLine.unitCostMinor) !== undefined
          ? prices.find((p) => p !== poLine.unitCostMinor)! - poLine.unitCostMinor
          : 0
        : null;

    let status: PoLineComparisonStatus = "matched";

    if (cumulativeQty > poLine.quantity) {
      status = "over_billed";
      const overBy = cumulativeQty - poLine.quantity;
      const splitNote = priorQty > 0 ? ` (${priorQty} already billed on prior linked invoice(s) + ${thisQty} on this invoice)` : "";
      addIssue(
        "over_invoiced",
        "high",
        `${poLine.name}: over-invoiced by ${overBy}`,
        `Cumulative billed quantity is ${cumulativeQty}${splitNote} against ${poLine.quantity} ordered on ${order.number}.`,
        mappedInvIndicesByPoLine[idx]?.[0] ?? null,
        idx,
      );
      if (priorQty > 0 && thisQty > 0) {
        addIssue(
          "possible_duplicate_billing",
          "high",
          `Possible duplicate billing on ${poLine.name}`,
          `Another invoice already linked to ${order.number} billed ${priorQty} of ${poLine.quantity}; this invoice bills ${thisQty} more (total ${cumulativeQty}).`,
          mappedInvIndicesByPoLine[idx]?.[0] ?? null,
          idx,
        );
      }
    } else if (priceDiff !== null && priceDiff !== 0) {
      status = "price_mismatch";
    } else if (thisQty === 0 && cumulativeQty < poLine.quantity) {
      status = "unbilled";
      hasAnyPartialOrUnbilledLine = true;
      if (snapshot.hasExtraction) {
        addIssue(
          "unbilled_po_line",
          siblingLinked.length > 0 ? "info" : "medium",
          `${poLine.name}: ${remainingUnbilled} of ${poLine.quantity} not yet invoiced`,
          siblingLinked.length > 0
            ? `Split invoice: ${cumulativeQty} of ${poLine.quantity} billed across linked invoices (${remainingUnbilled} remaining).`
            : `Ordered ${poLine.quantity} on ${order.number}, but 0 appear on this invoice (partial shipment or missing line).`,
          null,
          idx,
        );
      }
    } else if (cumulativeQty < poLine.quantity) {
      status = "partial_invoice";
      hasAnyPartialOrUnbilledLine = true;
      addIssue(
        "quantity_mismatch",
        siblingLinked.length > 0 ? "info" : "medium",
        `${poLine.name}: partial quantity billed (${cumulativeQty} of ${poLine.quantity})`,
        `This invoice bills ${thisQty}${priorQty > 0 ? ` (+ ${priorQty} previously billed)` : ""} out of ${poLine.quantity} ordered (${remainingUnbilled} remaining).`,
        mappedInvIndicesByPoLine[idx]?.[0] ?? null,
        idx,
      );
    }

    // Partial delivery / billing ahead of physical receipt check (keeps receiving separate!)
    if (thisQty > 0 && cumulativeQty > poLine.received) {
      if (status === "matched") status = "ahead_of_receipt";
      addIssue(
        "partial_delivery",
        poLine.received > 0 ? "medium" : "info",
        poLine.received > 0
          ? `${poLine.name}: partial delivery (${poLine.received}/${poLine.quantity} received, ${cumulativeQty} billed)`
          : `${poLine.name}: billed before physical receipt (0/${poLine.quantity} received)`,
        `Only ${poLine.received} of ${poLine.quantity} units have been received on ${order.number}. Linking this invoice will NOT receive inventory—record deliveries separately on the purchase order.`,
        mappedInvIndicesByPoLine[idx]?.[0] ?? null,
        idx,
      );
    }

    lineComparisons.push({
      poLineIndex: idx,
      name: poLine.name,
      sku: poLine.sku,
      kind: poLine.kind,
      orderedQty: poLine.quantity,
      receivedQty: poLine.received,
      priorBilledQty: priorQty,
      thisInvoiceQty: thisQty,
      cumulativeBilledQty: cumulativeQty,
      remainingUnbilledQty: Math.max(0, remainingUnbilled),
      poUnitCostMinor: poLine.unitCostMinor,
      invoiceUnitPricesMinor: prices,
      unitPriceDiffMinor: priceDiff,
      mappedInvoiceLineIndices: mappedInvIndicesByPoLine[idx] ?? [],
      status,
    });
  }

  // Also flag partial delivery at order level when PO status is "partial" and no line flag already fired
  if (order.status === "partial" && !discrepancies.some((d) => d.kind === "partial_delivery")) {
    const totalOrdered = order.lines.reduce((s, l) => s + l.quantity, 0);
    const totalReceived = order.lines.reduce((s, l) => s + l.received, 0);
    addIssue(
      "partial_delivery",
      "info",
      `Purchase order ${order.number} is partially received (${totalReceived}/${totalOrdered} units)`,
      "Receive remaining deliveries separately on the purchase order once items arrive.",
    );
  }

  // 8. Tax & totals math checks
  const isSplitInvoice = siblingLinked.length > 0 || hasAnyPartialOrUnbilledLine;
  const cumulativeBilledMerchandiseMinor = priorLinkedMerchandiseMinor + amounts.merchandiseMinor;
  const merchandiseVarianceMinor = currencyMatch ? amounts.merchandiseMinor - poSubtotalMinor : null;
  const cumulativeVarianceMinor = currencyMatch ? cumulativeBilledMerchandiseMinor - poSubtotalMinor : null;
  const totalVarianceMinor =
    currencyMatch && amounts.statedTotalMinor !== null ? amounts.statedTotalMinor - order.totalMinor : null;

  if (currencyMatch && amounts.taxMinor > 0) {
    addIssue(
      "tax_present",
      "info",
      `Tax recorded: ${formatMinor(amounts.taxMinor, order.currency)}`,
      `Invoice merchandise is ${formatMinor(amounts.merchandiseMinor, order.currency)} plus ${formatMinor(amounts.taxMinor, order.currency)} tax${amounts.shippingOrFeesMinor > 0 ? ` and ${formatMinor(amounts.shippingOrFeesMinor, order.currency)} shipping/fees` : ""}. Purchase order totals in Nidus track pre-tax item costs.`,
    );
  }

  if (currencyMatch && amounts.mathMismatchMinor !== null) {
    addIssue(
      "tax_math_mismatch",
      "medium",
      "Invoice subtotal + tax does not equal stated total",
      `Line items (${formatMinor(amounts.merchandiseMinor, order.currency)}) + tax (${formatMinor(amounts.taxMinor, order.currency)})${amounts.shippingOrFeesMinor > 0 ? ` + shipping/fees (${formatMinor(amounts.shippingOrFeesMinor, order.currency)})` : ""}${amounts.discountsMinor > 0 ? ` - discounts (${formatMinor(amounts.discountsMinor, order.currency)})` : ""} = ${formatMinor(amounts.computedTotalMinor, order.currency)}, but stated total is ${formatMinor(amounts.statedTotalMinor!, order.currency)} (difference ${amounts.mathMismatchMinor > 0 ? "+" : "-"}${formatMinor(Math.abs(amounts.mathMismatchMinor), order.currency)}).`,
    );
  }

  if (currencyMatch) {
    if (amounts.statedTotalMinor === null && !snapshot.hasExtraction) {
      addIssue(
        "total_mismatch",
        "medium",
        "Invoice total missing",
        `Record the invoice amount or run the invoice reader to verify against PO total ${formatMinor(order.totalMinor, order.currency)}.`,
      );
    } else if (cumulativeVarianceMinor !== null && cumulativeVarianceMinor > 0) {
      addIssue(
        "total_mismatch",
        "high",
        `Merchandise exceeds PO total by ${formatMinor(cumulativeVarianceMinor, order.currency)}`,
        siblingLinked.length > 0
          ? `Cumulative merchandise across split invoices is ${formatMinor(cumulativeBilledMerchandiseMinor, order.currency)} vs PO ${formatMinor(poSubtotalMinor, order.currency)}.`
          : `Invoice merchandise subtotal is ${formatMinor(amounts.merchandiseMinor, order.currency)} vs PO ${formatMinor(poSubtotalMinor, order.currency)}.`,
      );
    } else if (!isSplitInvoice && merchandiseVarianceMinor !== null && merchandiseVarianceMinor !== 0) {
      addIssue(
        "total_mismatch",
        "medium",
        `Merchandise subtotal differs from PO by ${merchandiseVarianceMinor > 0 ? "+" : "-"}${formatMinor(Math.abs(merchandiseVarianceMinor), order.currency)}`,
        `Invoice merchandise is ${formatMinor(amounts.merchandiseMinor, order.currency)} vs PO ${formatMinor(poSubtotalMinor, order.currency)}.`,
      );
    }
  }

  // 9. Possible duplicate billing signals from sibling invoices in the company
  for (const sig of snapshot.duplicateSignals) {
    addIssue(
      "possible_duplicate_billing",
      "high",
      `Possible duplicate of invoice ${sig.invoiceNumber ?? sig.invoiceId}`,
      `${sig.reason}${sig.linkedOrderNumber ? ` (already linked to ${sig.linkedOrderNumber})` : ""}.`,
    );
  }

  const highSeverityCount = discrepancies.filter((d) => d.severity === "high").length;
  const mediumSeverityCount = discrepancies.filter((d) => d.severity === "medium").length;
  const infoCount = discrepancies.filter((d) => d.severity === "info").length;

  return {
    orderId: order.orderId,
    orderNumber: order.number,
    orderVendor: order.vendor,
    orderStatus: order.status,
    poCurrency: order.currency,
    invoiceCurrency,
    currencyMatch,
    isSplitInvoice,
    priorLinkedInvoiceCount: siblingLinked.length,
    poSubtotalMinor,
    priorLinkedMerchandiseMinor,
    cumulativeBilledMerchandiseMinor,
    amounts,
    merchandiseVarianceMinor,
    cumulativeVarianceMinor,
    totalVarianceMinor,
    lineComparisons,
    unmatchedInvoiceLines,
    overlappingCandidateIds: overlap.overlappingIds,
    discrepancies,
    highSeverityCount,
    mediumSeverityCount,
    infoCount,
    cleanMatch: highSeverityCount === 0 && mediumSeverityCount === 0,
  };
}

function clip(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/\r\n?/g, "\n").trim();
  return cleaned.length > max ? `${cleaned.slice(0, Math.max(1, max - 1)).trimEnd()}…` : cleaned;
}

/**
 * Grounds AI-proposed PO suggestions and line-item mappings strictly against the
 * snapshot: drops hallucinated order IDs, out-of-range line indices, and `"other"`
 * lines, then merges with deterministic fallbacks for any unmapped item lines.
 */
export function normalizeInvoicePoAiResult(
  raw: RawInvoicePoAiResult,
  snapshot: InvoicePoMatchSnapshot,
): InvoicePoAiResult {
  const orderById = new Map(snapshot.candidateOrders.map((o) => [o.orderId, o]));

  const candidateRankings: InvoicePoCandidateRank[] = [];
  const seenOrders = new Set<string>();
  for (const item of raw.candidateRankings ?? []) {
    const order = orderById.get(item.orderId);
    if (!order || seenOrders.has(order.orderId)) continue;
    seenOrders.add(order.orderId);
    const confidence = item.confidence === "high" || item.confidence === "medium" ? item.confidence : "low";
    candidateRankings.push({
      orderId: order.orderId,
      orderNumber: order.number,
      vendor: order.vendor,
      confidence,
      reason: clip(item.reason, 220) || "Candidate purchase order",
    });
  }

  const suggestedOrderId =
    raw.suggestedOrderId && orderById.has(raw.suggestedOrderId)
      ? raw.suggestedOrderId
      : (candidateRankings[0]?.orderId ?? null);

  const targetOrder = suggestedOrderId ? orderById.get(suggestedOrderId) ?? null : null;
  const lineMappings: InvoicePoLineMapping[] = [];

  if (targetOrder) {
    const validPoIndices = new Set(targetOrder.lines.map((l) => l.index));
    const aiByInvIdx = new Map<number, RawInvoicePoLineSuggestion>();
    for (const m of raw.lineMappings ?? []) {
      if (typeof m.invoiceLineIndex === "number" && Number.isInteger(m.invoiceLineIndex)) {
        aiByInvIdx.set(m.invoiceLineIndex, m);
      }
    }

    const detFallbacks = new Map(
      buildDeterministicPoMappings(snapshot.invoiceLines, targetOrder).map((m) => [m.invoiceLineIndex, m]),
    );

    for (const invLine of snapshot.invoiceLines) {
      if (invLine.kind === "other") continue;
      const aiChoice = aiByInvIdx.get(invLine.index);
      const det = detFallbacks.get(invLine.index);

      // Exact deterministic SKU/model match always wins over a conflicting low-confidence AI guess.
      if (det && det.confidence === "exact" && det.poLineIndex !== null) {
        lineMappings.push(det);
        continue;
      }

      if (aiChoice) {
        const validPo =
          aiChoice.poLineIndex !== null && validPoIndices.has(aiChoice.poLineIndex) ? aiChoice.poLineIndex : null;
        const confidence =
          aiChoice.confidence === "high" || aiChoice.confidence === "medium" ? aiChoice.confidence : "low";
        lineMappings.push({
          invoiceLineIndex: invLine.index,
          poLineIndex: validPo,
          confidence,
          reason: clip(aiChoice.reason, 220) || (validPo !== null ? "Suggested by AI" : "No matching PO line"),
          manualOverride: false,
        });
      } else if (det) {
        lineMappings.push(det);
      } else {
        lineMappings.push({
          invoiceLineIndex: invLine.index,
          poLineIndex: null,
          confidence: "low",
          reason: "Unmatched invoice line",
          manualOverride: false,
        });
      }
    }
  }

  const reviewNotes: string[] = [];
  const seenNotes = new Set<string>();
  for (const n of raw.reviewNotes ?? []) {
    const line = clip(n, 260).replace(/\s+/g, " ");
    if (!line) continue;
    const k = line.toLowerCase();
    if (seenNotes.has(k)) continue;
    seenNotes.add(k);
    reviewNotes.push(line);
    if (reviewNotes.length >= 8) break;
  }

  const fallbackSummary = targetOrder
    ? `Suggested ${targetOrder.number} (${targetOrder.vendor}). Review deterministic line comparisons and discrepancies below before approving the link.`
    : "No confident purchase order match found. Review open orders manually before linking.";

  return {
    suggestedOrderId,
    summary: clip(raw.summary, 600) || fallbackSummary,
    candidateRankings,
    lineMappings,
    reviewNotes,
  };
}
