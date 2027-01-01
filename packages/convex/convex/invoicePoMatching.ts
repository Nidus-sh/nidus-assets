/**
 * Invoice-to-purchase-order line matching and discrepancy review (#221).
 *
 * Uses the invoice reader's proposed lines (from cloud AI or Apple on-device
 * reads, or invoice header details when unread) to suggest matching purchase
 * orders and line items, while computing ALL quantities, unit prices, taxes,
 * currencies, split-invoice totals, partial deliveries, possible duplicate
 * billing, and overlapping vendor references deterministically.
 *
 * Security & operational invariants:
 * - Enforces active company, `invoices` module, `assets.write` or
 *   `inventory.write`, per-order line permissions, all-locations scope
 *   (`assertUnscoped`), and the separate `aiSettings.invoicePoMatching` opt-in
 *   across queries/mutations AND again in `loadForRun` before calling any AI.
 * - Outbound AI payloads contain only invoice lines and open PO summaries —
 *   never employee names, emails, file keys, or raw serial numbers.
 * - Requires explicit human approval (`approveLink`) before linking records,
 *   and NEVER receives deliveries, modifies stock/assets, or handles payments.
 * - Provider failures and retries NEVER overwrite or lose manual overrides or
 *   reviewer notes.
 */

import {
  PO_MATCH_MAX_CANDIDATES,
  PO_MATCH_NOTES_MAX,
  buildDeterministicPoMappings,
  classifyOtherLine,
  evaluatePoMatchDeterministic,
  isoDate,
  normKey,
  normalizeSerial,
  orderNumber,
  rankCandidateOrdersDeterministic,
  summarizeInvoiceAmounts,
  type InvoiceExtraction,
  type InvoiceDuplicateSignal,
  type InvoicePoAiResult,
  type InvoicePoCandidateOrder,
  type InvoicePoLineMapping,
  type InvoicePoLinkedSibling,
  type InvoicePoMatchSnapshot,
  type InvoicePoSnapshotLine,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { ensureLink, ensureStockLink } from "./invoices";
import { grantsForUser } from "./lib/access";
import { resolveAiFor } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules, requireFeature } from "./lib/features";
import { assertUnscoped, denialFor, loadLocationScope } from "./lib/locationScope";
import { consumeRateLimits } from "./lib/rateLimit";

type Reader = QueryCtx | MutationCtx;

const STALE_RUN_MS = 5 * 60_000;
const RECENT_RUNS_CAP = 8;
const PO_SCAN_CAP = 150;
const SIBLING_INVOICE_SCAN_CAP = 200;
const DUPLICATE_WINDOW_MS = 30 * 86_400_000;

async function requirePoMatchAccess(ctx: Reader) {
  const access = await requireFeature(ctx, "invoices", ["assets.write", "inventory.write"]);
  assertUnscoped(access.scope, denialFor(access, "purchase.order"), "Purchase order matching");
  return access;
}

function orderAllowedForPermissions(order: Doc<"purchaseOrders">, permissions: readonly string[]): boolean {
  return order.lines.every((line) => permissions.includes(line.stockItemId ? "inventory.write" : "assets.write"));
}

function parseSnapshot(json: string): InvoicePoMatchSnapshot | null {
  try {
    return JSON.parse(json) as InvoicePoMatchSnapshot;
  } catch {
    return null;
  }
}

function parseAiResult(json: string | undefined): InvoicePoAiResult | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as InvoicePoAiResult;
  } catch {
    return null;
  }
}

function parseMappings(json: string): InvoicePoLineMapping[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as InvoicePoLineMapping[]) : [];
  } catch {
    return [];
  }
}

function toSnapshotLines(extraction: InvoiceExtraction | null): InvoicePoSnapshotLine[] {
  if (!extraction) return [];
  return extraction.lines.map((line, index) => {
    const amt = line.lineTotalMinor ?? (line.unitPriceMinor !== null ? line.unitPriceMinor * line.quantity : null);
    return {
      index,
      description: line.description,
      kind: line.kind,
      otherChargeKind: line.kind === "other" ? classifyOtherLine(line.description, amt) : null,
      quantity: line.quantity,
      unitPriceMinor: line.unitPriceMinor,
      lineTotalMinor: line.lineTotalMinor,
      manufacturer: line.manufacturer,
      model: line.model,
      partNumber: line.partNumber,
      serialCount: line.serialNumbers.length,
    };
  });
}

async function latestExtractionFor(ctx: Reader, tenantId: Id<"tenants">, invoiceId: Id<"invoices">) {
  const row = await ctx.db
    .query("invoiceExtractions")
    .withIndex("by_company_invoice", (q) => q.eq("tenantId", tenantId).eq("invoiceId", invoiceId))
    .order("desc")
    .first();
  const parsed =
    row?.resultJson && (row.status === "ready" || row.status === "applied")
      ? (JSON.parse(row.resultJson) as InvoiceExtraction)
      : null;
  const priorApplied = Boolean(
    row &&
      (row.status === "applied" ||
        (await ctx.db
          .query("invoiceExtractions")
          .withIndex("by_company_invoice_status", (q) =>
            q.eq("tenantId", tenantId).eq("invoiceId", invoiceId).eq("status", "applied"),
          )
          .first())),
  );
  return { row, parsed, priorApplied };
}

async function parsedExtractionFor(
  ctx: Reader,
  tenantId: Id<"tenants">,
  invoiceId: Id<"invoices">,
  cache: Map<Id<"invoices">, InvoiceExtraction | null>,
): Promise<InvoiceExtraction | null> {
  if (cache.has(invoiceId)) return cache.get(invoiceId) ?? null;
  const row = await ctx.db
    .query("invoiceExtractions")
    .withIndex("by_company_invoice", (q) => q.eq("tenantId", tenantId).eq("invoiceId", invoiceId))
    .order("desc")
    .first();
  const parsed =
    row?.resultJson && (row.status === "ready" || row.status === "applied")
      ? (JSON.parse(row.resultJson) as InvoiceExtraction)
      : null;
  cache.set(invoiceId, parsed);
  return parsed;
}

/**
 * Estimates billed quantities per PO line from another invoice already linked
 * to this PO (split-invoice support): prefers an approved match run's mappings,
 * else deterministic mappings from that sibling invoice's latest extraction.
 */
async function siblingBilledLinesForOrder(
  ctx: Reader,
  tenantId: Id<"tenants">,
  siblingInvoice: Doc<"invoices">,
  candidate: InvoicePoCandidateOrder,
  extractionCache: Map<Id<"invoices">, InvoiceExtraction | null>,
): Promise<InvoicePoLinkedSibling> {
  const billedByPoLine = candidate.lines.map(() => 0);
  const parsed = await parsedExtractionFor(ctx, tenantId, siblingInvoice._id, extractionCache);
  const siblingLines = toSnapshotLines(parsed);

  const approvedRuns = await ctx.db
    .query("invoicePoMatchRuns")
    .withIndex("by_company_invoice_created", (q) => q.eq("tenantId", tenantId).eq("invoiceId", siblingInvoice._id))
    .order("desc")
    .take(5);
  const approvedForOrder = approvedRuns.find(
    (r) => r.status === "approved" && r.linkedOrderId === candidate.orderId,
  );

  let mappings: InvoicePoLineMapping[];
  if (approvedForOrder) {
    mappings = parseMappings(approvedForOrder.mappingsJson);
  } else {
    mappings = buildDeterministicPoMappings(siblingLines, candidate);
  }

  for (const m of mappings) {
    if (m.poLineIndex === null || m.poLineIndex < 0 || m.poLineIndex >= billedByPoLine.length) continue;
    const invLine = siblingLines.find((l) => l.index === m.invoiceLineIndex);
    if (invLine && invLine.kind !== "other") {
      billedByPoLine[m.poLineIndex] = (billedByPoLine[m.poLineIndex] ?? 0) + invLine.quantity;
    }
  }

  const amounts = parsed
    ? summarizeInvoiceAmounts({
        statedSubtotalMinor: parsed.subtotalMinor ?? null,
        statedTaxMinor: parsed.taxMinor ?? null,
        statedTotalMinor: parsed.totalMinor ?? siblingInvoice.amountMinor ?? null,
        invoiceLines: siblingLines,
      })
    : null;

  return {
    invoiceId: siblingInvoice._id,
    invoiceNumber: parsed?.invoiceNumber ?? siblingInvoice.invoiceNumber ?? null,
    vendor: parsed?.vendor ?? siblingInvoice.vendor ?? null,
    amountMinor: parsed?.totalMinor ?? siblingInvoice.amountMinor ?? null,
    currency: parsed?.currency ?? siblingInvoice.currency ?? null,
    invoiceDateDay:
      (parsed?.invoiceDate ?? siblingInvoice.invoiceDate) !== undefined &&
      (parsed?.invoiceDate ?? siblingInvoice.invoiceDate) !== null
        ? isoDate((parsed?.invoiceDate ?? siblingInvoice.invoiceDate)!)
        : null,
    billedByPoLine,
    merchandiseMinor: amounts ? amounts.merchandiseMinor : (siblingInvoice.amountMinor ?? null),
  };
}

/**
 * Builds a sanitized, aggregate-only snapshot of an invoice, its extracted lines,
 * candidate POs permitted for the caller's role, already-linked split invoices,
 * and deterministic duplicate-billing signals (zero employee names, emails, file
 * keys, or raw serial numbers).
 */
async function buildPoMatchSnapshot(
  ctx: Reader,
  args: {
    tenantId: Id<"tenants">;
    invoice: Doc<"invoices">;
    permissions: readonly string[];
  },
): Promise<{ snapshot: InvoicePoMatchSnapshot; extractionId: Id<"invoiceExtractions"> | null }> {
  const { tenantId, invoice, permissions } = args;
  const { row: extractionRow, parsed: extraction, priorApplied } = await latestExtractionFor(ctx, tenantId, invoice._id);
  const invoiceLines = toSnapshotLines(extraction);

  const vendor = extraction?.vendor ?? invoice.vendor ?? null;
  const invoiceNumber = extraction?.invoiceNumber ?? invoice.invoiceNumber ?? null;
  const purchaseOrderNumber = extraction?.purchaseOrderNumber ?? null;
  const invoiceDateMs = extraction?.invoiceDate ?? invoice.invoiceDate ?? null;
  const currency = (extraction?.currency ?? invoice.currency ?? null)?.toUpperCase() ?? null;
  const statedSubtotalMinor = extraction?.subtotalMinor ?? null;
  const statedTaxMinor = extraction?.taxMinor ?? null;
  const statedTotalMinor = extraction?.totalMinor ?? invoice.amountMinor ?? null;

  // Gather candidate POs permitted for the user's role
  const rawOrders = await ctx.db
    .query("purchaseOrders")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .order("desc")
    .take(PO_SCAN_CAP);

  const exactPo = purchaseOrderNumber
    ? await ctx.db
        .query("purchaseOrders")
        .withIndex("by_company_number", (q) =>
          q.eq("tenantId", tenantId).eq("number", orderNumber(purchaseOrderNumber)),
        )
        .unique()
    : null;
  const linkedPo = invoice.purchaseOrderId ? await ctx.db.get(invoice.purchaseOrderId) : null;

  const uniqueOrders = new Map<Id<"purchaseOrders">, Doc<"purchaseOrders">>();
  for (const o of [linkedPo, exactPo, ...rawOrders]) {
    if (!o || o.tenantId !== tenantId) continue;
    if (o.status === "cancelled" && o._id !== invoice.purchaseOrderId) continue;
    if (!orderAllowedForPermissions(o, permissions)) continue;
    uniqueOrders.set(o._id, o);
  }

  // Prioritize exact PO match, overlapping PO number, vendor match, and open status within cap
  const invPoKey = normKey(purchaseOrderNumber);
  const invVendorKey = normKey(vendor);
  const prioritized = [...uniqueOrders.values()]
    .sort((a, b) => {
      const score = (o: Doc<"purchaseOrders">) => {
        let s = 0;
        if (o._id === invoice.purchaseOrderId) s += 1000;
        if (invPoKey && normKey(o.number) === invPoKey) s += 500;
        else if (invPoKey.length >= 4 && (normKey(o.number).includes(invPoKey) || invPoKey.includes(normKey(o.number))))
          s += 200;
        if (invVendorKey && normKey(o.vendor) === invVendorKey) s += 100;
        if (o.status === "ordered" || o.status === "partial") s += 20;
        return s;
      };
      return score(b) - score(a) || b.updatedAt - a.updatedAt;
    })
    .slice(0, PO_MATCH_MAX_CANDIDATES);

  const orderNumberCache = new Map<Id<"purchaseOrders">, string>();
  const extractionCache = new Map<Id<"invoices">, InvoiceExtraction | null>();
  const candidateOrders: InvoicePoCandidateOrder[] = [];
  for (const order of prioritized) {
    orderNumberCache.set(order._id, order.number);
    const baseCandidate: InvoicePoCandidateOrder = {
      orderId: order._id,
      number: order.number,
      vendor: order.vendor,
      costCenter: order.costCenter,
      expectedDay: order.expectedDay,
      currency: order.currency,
      totalMinor: order.totalMinor,
      status: order.status,
      revision: order.revision,
      lines: order.lines.map((line, index) => ({
        index,
        name: line.name,
        sku: line.sku ?? null,
        kind: line.stockItemId ? ("stock" as const) : ("asset" as const),
        quantity: line.quantity,
        received: line.received,
        unitCostMinor: line.unitCostMinor,
      })),
      linkedInvoices: [],
    };
    const linkedSiblings = await ctx.db
      .query("invoices")
      .withIndex("by_company_and_po", (q) => q.eq("tenantId", tenantId).eq("purchaseOrderId", order._id))
      .take(30);
    for (const sib of linkedSiblings) {
      if (sib._id === invoice._id) continue;
      baseCandidate.linkedInvoices.push(await siblingBilledLinesForOrder(ctx, tenantId, sib, baseCandidate, extractionCache));
    }
    candidateOrders.push(baseCandidate);
  }

  // Deterministic duplicate-billing detection across sibling invoices in the same company
  const mySerials = new Set<string>();
  for (const line of extraction?.lines ?? []) {
    for (const raw of line.serialNumbers) {
      const norm = normalizeSerial(raw);
      if (norm) mySerials.add(norm);
    }
  }

  const duplicateSignals: InvoiceDuplicateSignal[] = [];
  const otherInvoices = await ctx.db
    .query("invoices")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .order("desc")
    .take(SIBLING_INVOICE_SCAN_CAP);

  const myInvNumKey = normKey(invoiceNumber);
  const refDateForSiblings = invoiceDateMs ?? invoice.createdAt;
  for (const sib of otherInvoices) {
    if (sib._id === invoice._id) continue;
    const headerComplete =
      sib.invoiceNumber !== undefined && sib.vendor !== undefined && sib.amountMinor !== undefined;
    const outsideDateWindow = Math.abs(refDateForSiblings - (sib.invoiceDate ?? sib.createdAt)) > DUPLICATE_WINDOW_MS;
    const headerNumMismatch = myInvNumKey.length < 2 || normKey(sib.invoiceNumber) !== myInvNumKey;
    const skipExtractionLookup = mySerials.size === 0 && headerComplete && outsideDateWindow && headerNumMismatch;
    const sibParsed = skipExtractionLookup ? null : await parsedExtractionFor(ctx, tenantId, sib._id, extractionCache);
    const sibNumber = sibParsed?.invoiceNumber ?? sib.invoiceNumber ?? null;
    const sibVendor = sibParsed?.vendor ?? sib.vendor ?? null;
    const sibAmount = sibParsed?.totalMinor ?? sib.amountMinor ?? null;
    const sibCurrency = (sibParsed?.currency ?? sib.currency ?? null)?.toUpperCase() ?? null;
    const sibDate = sibParsed?.invoiceDate ?? sib.invoiceDate ?? sib.createdAt;

    const reasons: string[] = [];
    if (myInvNumKey.length >= 2 && normKey(sibNumber) === myInvNumKey) {
      reasons.push(`Shares invoice number "${sibNumber ?? invoiceNumber}"`);
    }
    if (
      invVendorKey.length > 0 &&
      normKey(sibVendor) === invVendorKey &&
      statedTotalMinor !== null &&
      sibAmount !== null &&
      statedTotalMinor === sibAmount &&
      currency !== null &&
      sibCurrency === currency
    ) {
      const refDate = invoiceDateMs ?? invoice.createdAt;
      if (Math.abs(refDate - sibDate) <= DUPLICATE_WINDOW_MS) {
        reasons.push(`Same vendor (${sibVendor}), currency (${currency}), and total within 30 days`);
      }
    }
    if (mySerials.size > 0 && sibParsed) {
      let overlappingSerialCount = 0;
      for (const l of sibParsed.lines) {
        for (const raw of l.serialNumbers) {
          const norm = normalizeSerial(raw);
          if (norm && mySerials.has(norm)) overlappingSerialCount += 1;
        }
      }
      if (overlappingSerialCount > 0) {
        reasons.push(
          `Overlaps ${overlappingSerialCount} serial ${overlappingSerialCount === 1 ? "number" : "numbers"} already listed on this invoice`,
        );
      }
    }

    if (reasons.length > 0) {
      let linkedOrderNumber: string | null = null;
      if (sib.purchaseOrderId) {
        const cached = orderNumberCache.get(sib.purchaseOrderId);
        if (cached) {
          linkedOrderNumber = cached;
        } else {
          const po = await ctx.db.get(sib.purchaseOrderId);
          if (po && po.tenantId === tenantId) {
            linkedOrderNumber = po.number;
            orderNumberCache.set(po._id, po.number);
          }
        }
      }
      duplicateSignals.push({
        invoiceId: sib._id,
        invoiceNumber: sibNumber,
        vendor: sibVendor,
        amountMinor: sibAmount,
        currency: sibCurrency,
        invoiceDateDay: isoDate(sibDate),
        linkedOrderId: sib.purchaseOrderId ?? null,
        linkedOrderNumber,
        reason: reasons.join("; "),
      });
      if (duplicateSignals.length >= 10) break;
    }
  }

  return {
    extractionId: extractionRow?._id ?? null,
    snapshot: {
      invoiceId: invoice._id,
      invoiceNumber,
      vendor,
      purchaseOrderNumber,
      invoiceDateDay: invoiceDateMs !== null ? isoDate(invoiceDateMs) : null,
      currency,
      statedSubtotalMinor,
      statedTaxMinor,
      statedTotalMinor,
      hasExtraction: Boolean(extraction),
      extractionReadBy: extractionRow?.readBy ?? null,
      priorInventoryImport: priorApplied,
      currentlyLinkedOrderId: invoice.purchaseOrderId ?? null,
      invoiceLines,
      candidateOrders,
      duplicateSignals,
    },
  };
}

function presentRunSummary(row: Doc<"invoicePoMatchRuns">) {
  const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
  const snapshot = parseSnapshot(row.snapshotJson);
  const selectedOrder = snapshot?.candidateOrders.find((c) => c.orderId === row.selectedOrderId) ?? null;
  return {
    id: row._id,
    status: stale ? ("failed" as const) : row.status,
    readBy: row.readBy ?? null,
    error: stale ? "PO matching did not finish. Your manual mappings and notes are unchanged." : (row.error ?? null),
    selectedOrderId: row.selectedOrderId ?? null,
    selectedOrderNumber: selectedOrder?.number ?? null,
    linkedOrderId: row.linkedOrderId ?? null,
    editedByUser: row.editedByUser,
    approvedAt: row.approvedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/* ---------------------------------- queries --------------------------------- */

export const status = query({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, args) => {
    const access = await requirePoMatchAccess(ctx);
    const tenantId = access.company._id;
    const invoice = await requireCompanyDoc(await ctx.db.get(args.invoiceId), tenantId, "Invoice was not found.");
    const ai = await resolveAiFor(ctx, tenantId, "invoicePoMatching");
    const { row: extractionRow, parsed: extraction } = await latestExtractionFor(ctx, tenantId, invoice._id);

    const runs = await ctx.db
      .query("invoicePoMatchRuns")
      .withIndex("by_company_invoice_created", (q) => q.eq("tenantId", tenantId).eq("invoiceId", invoice._id))
      .order("desc")
      .take(RECENT_RUNS_CAP);

    const recentRuns = runs.map(presentRunSummary);
    return {
      enabled: ai.enabled,
      disabledReason: ai.enabled ? null : ai.reason,
      provider: ai.enabled ? ai.call.provider : null,
      model: ai.enabled ? ai.call.model : null,
      hasExtraction: Boolean(extraction),
      extractionLineCount: extraction?.lines.length ?? 0,
      extractionReadBy: extractionRow?.readBy ?? null,
      linkedOrderId: invoice.purchaseOrderId ?? null,
      latestRun: recentRuns[0] ?? null,
      recentRuns,
    };
  },
});

export const get = query({
  args: { runId: v.id("invoicePoMatchRuns") },
  handler: async (ctx, args) => {
    const access = await requirePoMatchAccess(ctx);
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      access.company._id,
      "Purchase order match run was not found.",
    );
    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    const snapshot = parseSnapshot(row.snapshotJson);
    const aiResult = parseAiResult(row.aiResultJson);
    const mappings = parseMappings(row.mappingsJson);

    // Filter snapshot candidate orders against live caller permissions (defense in depth!)
    const allowedOrderIds = new Set<string>();
    if (snapshot) {
      for (const candidate of snapshot.candidateOrders) {
        const poId = ctx.db.normalizeId("purchaseOrders", candidate.orderId);
        if (!poId) continue;
        const doc = await ctx.db.get(poId);
        if (doc && doc.tenantId === access.company._id && orderAllowedForPermissions(doc, access.permissions)) {
          allowedOrderIds.add(candidate.orderId);
        }
      }
    }
    const filteredSnapshot: InvoicePoMatchSnapshot | null = snapshot
      ? {
          ...snapshot,
          candidateOrders: snapshot.candidateOrders.filter((c) => allowedOrderIds.has(c.orderId)),
        }
      : null;

    const comparison =
      filteredSnapshot && row.selectedOrderId && allowedOrderIds.has(row.selectedOrderId)
        ? evaluatePoMatchDeterministic(filteredSnapshot, row.selectedOrderId, mappings)
        : null;

    const invoice = await ctx.db.get(row.invoiceId);
    const approver = row.approvedByUserId ? await ctx.db.get(row.approvedByUserId) : null;

    return {
      id: row._id,
      invoiceId: row.invoiceId,
      status: stale ? ("failed" as const) : row.status,
      readBy: row.readBy ?? null,
      error: stale ? "PO matching did not finish. Your manual mappings and notes are unchanged." : (row.error ?? null),
      snapshot: filteredSnapshot,
      aiResult,
      selectedOrderId: row.selectedOrderId && allowedOrderIds.has(row.selectedOrderId) ? row.selectedOrderId : null,
      mappings,
      comparison,
      editedByUser: row.editedByUser,
      manualNotes: row.manualNotes ?? "",
      linkedOrderId: invoice?.purchaseOrderId ?? row.linkedOrderId ?? null,
      approvedAt: row.approvedAt ?? null,
      approvedByName: approver && approver.tenantId === access.company._id ? approver.displayName : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  },
});

/* --------------------------------- mutations -------------------------------- */

/**
 * Starts a PO line-matching review for an invoice. When `generateWithAi` is
 * true, runs the company's configured AI provider under the separate
 * `invoicePoMatching` opt-in; when false, creates an immediately editable
 * deterministic match run so manual work never depends on AI.
 */
export const start = mutation({
  args: {
    invoiceId: v.id("invoices"),
    generateWithAi: v.boolean(),
    selectedOrderId: v.optional(v.id("purchaseOrders")),
    manualNotes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePoMatchAccess(ctx);
    const tenantId = access.company._id;
    const invoice = await requireCompanyDoc(await ctx.db.get(args.invoiceId), tenantId, "Invoice was not found.");

    const now = Date.now();
    let readBy: string | undefined;
    if (args.generateWithAi) {
      const ai = await resolveAiFor(ctx, tenantId, "invoicePoMatching");
      if (!ai.enabled) {
        throw itamError("FORBIDDEN", ai.reason);
      }
      const recentRuns = await ctx.db
        .query("invoicePoMatchRuns")
        .withIndex("by_company_invoice_created", (q) => q.eq("tenantId", tenantId).eq("invoiceId", invoice._id))
        .order("desc")
        .take(5);
      const runningMatch = recentRuns.find(
        (r) =>
          r.status === "running" &&
          now - r.updatedAt < STALE_RUN_MS &&
          r.requestedByUserId === access.user._id,
      );
      if (runningMatch) {
        return { runId: runningMatch._id };
      }
      const limitMessage = "Too many PO match runs in a short time. Wait a minute and try again.";
      const limit = await consumeRateLimits(
        ctx,
        [
          { key: `invoice-po-match:user:${access.user._id}`, windowMs: 60_000, max: 8, message: limitMessage },
          { key: `invoice-po-match:company:${tenantId}`, windowMs: 60_000, max: 30, message: limitMessage },
        ],
        1,
      );
      if (!limit.ok) {
        throw itamError("BAD_REQUEST", limit.message);
      }
      readBy = `${ai.call.provider}:${ai.call.model}`;
    }

    const { snapshot, extractionId } = await buildPoMatchSnapshot(ctx, {
      tenantId,
      invoice,
      permissions: access.permissions,
    });

    const deterministicRank = rankCandidateOrdersDeterministic(snapshot);
    const chosenId =
      args.selectedOrderId && snapshot.candidateOrders.some((o) => o.orderId === args.selectedOrderId)
        ? args.selectedOrderId
        : invoice.purchaseOrderId && snapshot.candidateOrders.some((o) => o.orderId === invoice.purchaseOrderId)
          ? invoice.purchaseOrderId
          : (deterministicRank.suggestedOrderId as Id<"purchaseOrders"> | null);

    const chosenOrder = chosenId ? snapshot.candidateOrders.find((o) => o.orderId === chosenId) ?? null : null;
    const initialMappings = chosenOrder ? buildDeterministicPoMappings(snapshot.invoiceLines, chosenOrder) : [];
    const cleanedNotes = args.manualNotes?.trim().slice(0, PO_MATCH_NOTES_MAX) || undefined;

    const runId = await ctx.db.insert("invoicePoMatchRuns", {
      tenantId,
      invoiceId: invoice._id,
      ...(extractionId ? { extractionId } : {}),
      requestedByUserId: access.user._id,
      status: args.generateWithAi ? "running" : "draft",
      ...(readBy ? { readBy } : {}),
      snapshotJson: JSON.stringify(snapshot),
      ...(chosenId ? { selectedOrderId: chosenId } : {}),
      mappingsJson: JSON.stringify(initialMappings),
      editedByUser: Boolean(args.selectedOrderId),
      ...(cleanedNotes ? { manualNotes: cleanedNotes } : {}),
      createdAt: now,
      updatedAt: now,
    });

    if (args.generateWithAi) {
      await ctx.scheduler.runAfter(0, internal.invoicePoMatchingAnalyze.run, { runId });
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "purchase.invoice_match_started",
      entityTable: "invoicePoMatchRuns",
      entityId: runId,
      afterJson: JSON.stringify({
        invoiceId: invoice._id,
        generateWithAi: args.generateWithAi,
        candidateCount: snapshot.candidateOrders.length,
        ...(readBy ? { readBy } : {}),
      }),
    });

    return { runId };
  },
});

/**
 * Retries AI matching on an existing run while keeping the user's manual PO
 * selection, line mappings, and notes intact.
 */
export const retryAi = mutation({
  args: { runId: v.id("invoicePoMatchRuns") },
  handler: async (ctx, args) => {
    const access = await requirePoMatchAccess(ctx);
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "Purchase order match run was not found.",
    );
    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    if (row.status === "running" && !stale) {
      throw itamError("CONFLICT", "AI matching is already running for this invoice.");
    }

    const ai = await resolveAiFor(ctx, tenantId, "invoicePoMatching");
    if (!ai.enabled) {
      throw itamError("FORBIDDEN", ai.reason);
    }

    const limitMessage = "Too many PO match runs in a short time. Wait a minute and try again.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `invoice-po-match:user:${access.user._id}`, windowMs: 60_000, max: 8, message: limitMessage },
        { key: `invoice-po-match:company:${tenantId}`, windowMs: 60_000, max: 30, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    const invoice = await requireCompanyDoc(await ctx.db.get(row.invoiceId), tenantId, "Invoice was not found.");
    const { snapshot, extractionId } = await buildPoMatchSnapshot(ctx, {
      tenantId,
      invoice,
      permissions: access.permissions,
    });
    const readBy = `${ai.call.provider}:${ai.call.model}`;
    const now = Date.now();

    // Preserve selectedOrderId, mappingsJson, editedByUser, and manualNotes!
    await ctx.db.patch(row._id, {
      ...(extractionId ? { extractionId } : {}),
      requestedByUserId: access.user._id,
      status: "running",
      readBy,
      error: undefined,
      snapshotJson: JSON.stringify(snapshot),
      updatedAt: now,
    });

    await ctx.scheduler.runAfter(0, internal.invoicePoMatchingAnalyze.run, { runId: row._id });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "purchase.invoice_match_retried",
      entityTable: "invoicePoMatchRuns",
      entityId: row._id,
      afterJson: JSON.stringify({ invoiceId: invoice._id, readBy }),
    });

    return { runId: row._id };
  },
});

/**
 * Saves manual PO selection, manual line-to-PO-line mappings, and reviewer notes.
 * Always works even after an AI failure, and NEVER links records or receives stock.
 */
export const updateReview = mutation({
  args: {
    runId: v.id("invoicePoMatchRuns"),
    selectedOrderId: v.union(v.id("purchaseOrders"), v.null()),
    mappings: v.optional(
      v.array(
        v.object({
          invoiceLineIndex: v.number(),
          poLineIndex: v.union(v.number(), v.null()),
          reason: v.optional(v.string()),
        }),
      ),
    ),
    manualNotes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePoMatchAccess(ctx);
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "Purchase order match run was not found.",
    );
    const snapshot = parseSnapshot(row.snapshotJson);
    if (!snapshot) {
      throw itamError("BAD_REQUEST", "The match snapshot could not be read.");
    }

    let nextOrder: InvoicePoCandidateOrder | null = null;
    if (args.selectedOrderId) {
      const poDoc = await requireCompanyDoc(await ctx.db.get(args.selectedOrderId), tenantId, "Order was not found.");
      if (!orderAllowedForPermissions(poDoc, access.permissions)) {
        throw itamError("FORBIDDEN", "You need permission for all items on this order.");
      }
      nextOrder = snapshot.candidateOrders.find((c) => c.orderId === args.selectedOrderId) ?? null;
      if (!nextOrder) {
        throw itamError("BAD_REQUEST", "Refresh the match to compare against this purchase order.");
      }
    }

    let nextMappings: InvoicePoLineMapping[];
    const switchingOrder = (args.selectedOrderId ?? undefined) !== row.selectedOrderId;
    if (args.mappings !== undefined) {
      const validPoIndices = new Set((nextOrder?.lines ?? []).map((l) => l.index));
      const validInvIndices = new Set(snapshot.invoiceLines.filter((l) => l.kind !== "other").map((l) => l.index));
      const prevByInv = new Map(parseMappings(row.mappingsJson).map((m) => [m.invoiceLineIndex, m]));
      nextMappings = [];
      for (const m of args.mappings) {
        if (!validInvIndices.has(m.invoiceLineIndex)) continue;
        const poIdx = m.poLineIndex !== null && validPoIndices.has(m.poLineIndex) ? m.poLineIndex : null;
        const prev = prevByInv.get(m.invoiceLineIndex);
        const changed = !prev || prev.poLineIndex !== poIdx;
        nextMappings.push({
          invoiceLineIndex: m.invoiceLineIndex,
          poLineIndex: poIdx,
          confidence: changed ? "manual" : prev.confidence,
          reason: m.reason?.trim().slice(0, 220) || (changed ? "Mapped manually" : prev.reason),
          manualOverride: changed ? true : prev.manualOverride,
        });
      }
    } else if (switchingOrder) {
      nextMappings = nextOrder ? buildDeterministicPoMappings(snapshot.invoiceLines, nextOrder) : [];
    } else {
      nextMappings = parseMappings(row.mappingsJson);
    }

    const nextNotes =
      args.manualNotes !== undefined
        ? args.manualNotes.trim().slice(0, PO_MATCH_NOTES_MAX) || undefined
        : row.manualNotes;

    await ctx.db.patch(row._id, {
      selectedOrderId: args.selectedOrderId ?? undefined,
      mappingsJson: JSON.stringify(nextMappings),
      editedByUser: true,
      manualNotes: nextNotes,
      updatedAt: Date.now(),
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "purchase.invoice_match_edited",
      entityTable: "invoicePoMatchRuns",
      entityId: row._id,
      afterJson: JSON.stringify({
        invoiceId: row.invoiceId,
        selectedOrderId: args.selectedOrderId,
        mappedLines: nextMappings.filter((m) => m.poLineIndex !== null).length,
      }),
    });

    return { ok: true };
  },
});

/** Explicitly copies AI-suggested PO & line mappings into the editor (preserving manualNotes). */
export const applyAiSuggestions = mutation({
  args: { runId: v.id("invoicePoMatchRuns") },
  handler: async (ctx, args) => {
    const access = await requirePoMatchAccess(ctx);
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "Purchase order match run was not found.",
    );
    const aiResult = parseAiResult(row.aiResultJson);
    if (!aiResult) {
      throw itamError("BAD_REQUEST", "No AI suggestions are available to apply.");
    }
    const suggestedId = aiResult.suggestedOrderId
      ? ctx.db.normalizeId("purchaseOrders", aiResult.suggestedOrderId)
      : null;

    await ctx.db.patch(row._id, {
      selectedOrderId: suggestedId ?? undefined,
      mappingsJson: JSON.stringify(aiResult.lineMappings),
      editedByUser: false,
      updatedAt: Date.now(),
    });

    return { ok: true };
  },
});

/**
 * Explicit approval gate before linking the invoice to the selected purchase
 * order. Supports split invoices (multiple invoices linked to one PO), requires
 * explicit discrepancy acknowledgment when warnings exist, and keeps receiving
 * and payment completely separate (NEVER creates assets, stock movements, or
 * payment mutations).
 */
export const approveLink = mutation({
  args: {
    runId: v.id("invoicePoMatchRuns"),
    acknowledgeDiscrepancies: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requirePoMatchAccess(ctx);
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.runId),
      tenantId,
      "Purchase order match run was not found.",
    );
    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    if (row.status === "running" && !stale) {
      throw itamError("CONFLICT", "Wait for AI matching to finish before approving the link.");
    }
    if (!row.selectedOrderId) {
      throw itamError("BAD_REQUEST", "Choose a purchase order before approving the link.");
    }

    const order = await requireCompanyDoc(await ctx.db.get(row.selectedOrderId), tenantId, "Order was not found.");
    if (!orderAllowedForPermissions(order, access.permissions)) {
      throw itamError("FORBIDDEN", "You need permission for all items on this order.");
    }
    if (order.status === "cancelled") {
      throw itamError("BAD_REQUEST", "Cannot link an invoice to a cancelled purchase order.");
    }

    const invoice = await requireCompanyDoc(await ctx.db.get(row.invoiceId), tenantId, "Invoice was not found.");
    if (invoice.purchaseOrderId && invoice.purchaseOrderId !== order._id) {
      throw itamError("CONFLICT", "This invoice is already linked to a different purchase order. Unlink it first.");
    }

    const snapshot = parseSnapshot(row.snapshotJson);
    const mappings = parseMappings(row.mappingsJson);
    const comparison = snapshot ? evaluatePoMatchDeterministic(snapshot, order._id, mappings) : null;
    if (comparison && !comparison.cleanMatch && args.acknowledgeDiscrepancies !== true) {
      throw itamError(
        "BAD_REQUEST",
        "Review and acknowledge the flagged discrepancies before linking this invoice to the purchase order.",
      );
    }

    const now = Date.now();
    // Link invoice ↔ PO only (supporting split invoices!). Never receive items or trigger payment!
    if (invoice.purchaseOrderId !== order._id) {
      // Attach already-received items on this PO to this invoice only when it is the primary/first invoice on the PO.
      const isPrimaryInvoice = !order.invoiceId;
      if (isPrimaryInvoice) {
        for (const line of order.lines) {
          if (line.stockItemId && line.received > 0) {
            await ensureStockLink(ctx, access, invoice._id, line.stockItemId, order._id);
          }
          for (const assetId of line.assetIds) {
            const asset = await ctx.db.get(assetId);
            if (asset?.tenantId === tenantId) {
              await ensureLink(ctx, access, invoice._id, assetId, order._id);
            }
          }
        }
      }
      await ctx.db.patch(invoice._id, { purchaseOrderId: order._id });
      await ctx.db.patch(order._id, {
        invoiceId: order.invoiceId ?? invoice._id,
        revision: order.revision + 1,
        updatedAt: now,
      });
    }

    await ctx.db.patch(row._id, {
      status: "approved",
      linkedOrderId: order._id,
      approvedAt: now,
      approvedByUserId: access.user._id,
      updatedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "purchase.invoice_match_approved",
      entityTable: "purchaseOrders",
      entityId: order._id,
      afterJson: JSON.stringify({
        runId: row._id,
        invoiceId: invoice._id,
        orderNumber: order.number,
        isSplitInvoice: comparison?.isSplitInvoice ?? false,
        discrepancyCount: comparison?.discrepancies.length ?? 0,
        acknowledgedDiscrepancies: Boolean(args.acknowledgeDiscrepancies),
      }),
    });

    return { ok: true, orderId: order._id, orderNumber: order.number };
  },
});

/* ------------------------------ internal worker ----------------------------- */

/**
 * Re-verifies active company, `invoices` module, requester's live permissions,
 * all-locations scope, candidate PO line permissions, and the separate
 * `invoicePoMatching` AI opt-in immediately before sharing sanitized data with
 * any AI provider.
 */
export const loadForRun = internalQuery({
  args: { runId: v.id("invoicePoMatchRuns") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.runId);
    if (!row || row.status !== "running") return null;

    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "This company is suspended.", snapshotJson: null };
    }
    const modules = await loadModules(ctx, row.tenantId);
    if (!hasFeature(modules, "invoices")) {
      return { ai: null, aiDisabledReason: "Invoices is turned off for this company.", snapshotJson: null };
    }

    const requester = await ctx.db.get(row.requestedByUserId);
    if (
      !requester ||
      requester.tenantId !== row.tenantId ||
      requester.isArchived ||
      !requester.accountEnabled ||
      requester.lifecycle !== "active"
    ) {
      return { ai: null, aiDisabledReason: "The requesting account is no longer active.", snapshotJson: null };
    }

    const { permissions } = await grantsForUser(ctx, requester);
    if (!permissions.includes("assets.write") && !permissions.includes("inventory.write")) {
      return {
        ai: null,
        aiDisabledReason: "The requesting user no longer has permission to match invoices to purchase orders.",
        snapshotJson: null,
      };
    }

    const scope = await loadLocationScope(ctx, { user: requester, permissions });
    if (!scope.all) {
      return {
        ai: null,
        aiDisabledReason: "Purchase order matching requires all-locations access.",
        snapshotJson: null,
      };
    }

    const snapshot = parseSnapshot(row.snapshotJson);
    if (!snapshot) {
      return { ai: null, aiDisabledReason: "The match snapshot could not be read.", snapshotJson: null };
    }
    for (const candidate of snapshot.candidateOrders) {
      const poId = ctx.db.normalizeId("purchaseOrders", candidate.orderId);
      if (!poId) continue;
      const order = await ctx.db.get(poId);
      if (!order || order.tenantId !== row.tenantId || !orderAllowedForPermissions(order, permissions)) {
        return {
          ai: null,
          aiDisabledReason: "Purchase order permissions changed while this match was queued. Start the match again.",
          snapshotJson: null,
        };
      }
    }

    const ai = await resolveAiFor(ctx, row.tenantId, "invoicePoMatching");
    if (!ai.enabled) {
      return { ai: null, aiDisabledReason: ai.reason, snapshotJson: null };
    }
    if (row.readBy !== `${ai.call.provider}:${ai.call.model}`) {
      return {
        ai: null,
        aiDisabledReason: "The AI provider or model changed. Start the match again.",
        snapshotJson: null,
      };
    }

    return {
      ai: ai.call,
      aiDisabledReason: null,
      snapshotJson: row.snapshotJson,
    };
  },
});

/**
 * Persists AI PO/line suggestions or provider error. NEVER overwrites the
 * user's manual PO choice, line mappings, or notes when `editedByUser === true`,
 * and NEVER loses manual work on failure.
 */
export const finishRun = internalMutation({
  args: {
    runId: v.id("invoicePoMatchRuns"),
    aiResultJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.runId);
    if (!row || row.status !== "running") return;

    const now = Date.now();
    if (!args.aiResultJson) {
      await ctx.db.patch(row._id, {
        status: "failed",
        error: (args.error ?? "AI PO matching failed. Your manual mappings and notes are unchanged.").slice(0, 300),
        updatedAt: now,
      });
      return;
    }

    const aiResult = parseAiResult(args.aiResultJson);
    let nextOrderId = row.selectedOrderId;
    let nextMappingsJson = row.mappingsJson;

    if (!row.editedByUser && aiResult) {
      const normalizedOrderId = aiResult.suggestedOrderId
        ? ctx.db.normalizeId("purchaseOrders", aiResult.suggestedOrderId)
        : null;
      if (normalizedOrderId) {
        nextOrderId = normalizedOrderId;
        nextMappingsJson = JSON.stringify(aiResult.lineMappings);
      }
    }

    await ctx.db.patch(row._id, {
      status: row.approvedAt ? "approved" : "ready",
      aiResultJson: args.aiResultJson,
      selectedOrderId: nextOrderId,
      mappingsJson: nextMappingsJson,
      error: undefined,
      updatedAt: now,
    });
  },
});
