import { INVOICE_READ_MAX_LINES, canonicalSku, normalizeInvoiceRead, normalizeSerial, type InvoiceExtraction } from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { invoiceVisible, viewerFor } from "./invoices";
import { requireAnyPermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { storedFileUrl } from "./lib/files";
import { resolveAiFor } from "./lib/aiConfig";
import { assertModuleOn } from "./lib/features";
import { inScope, type LocationScope } from "./lib/locationScope";
import { consumeRateLimits } from "./lib/rateLimit";

/** A read still "reading" after this long is treated as lost (the action died). */
const STALE_READ_MS = 5 * 60_000;

/**
 * Starts reading an invoice file with the company's AI provider (Administration → AI). The result lands on an
 * `invoiceExtractions` row; nothing is created until a person confirms it.
 */
export const start = mutation({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.write", "inventory.write"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const invoice = await requireCompanyDoc(await ctx.db.get(args.invoiceId), access.company._id, "Invoice was not found.");
    const viewer = await viewerFor(ctx, access);
    if (!(await invoiceVisible(ctx, invoice, viewer))) {
      throw itamError("NOT_FOUND", "Invoice was not found.");
    }
    const ai = await resolveAiFor(ctx, invoice.tenantId);
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }
    const latest = await latestFor(ctx, invoice.tenantId, invoice._id);
    const now = Date.now();
    if (latest && latest.status === "reading" && now - latest.updatedAt < STALE_READ_MS) {
      return { extractionId: latest._id };
    }
    const limitMessage = "Too many invoice reads right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `invoice-read:user:${access.user._id}`, windowMs: 60_000, max: 10, message: limitMessage },
        { key: `invoice-read:company:${invoice.tenantId}`, windowMs: 60_000, max: 40, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }
    const extractionId = await ctx.db.insert("invoiceExtractions", {
      tenantId: invoice.tenantId,
      invoiceId: invoice._id,
      status: "reading",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.invoiceImportRead.read, { extractionId });
    await writeAudit(ctx, {
      tenantId: invoice.tenantId,
      actorUserId: access.user._id,
      action: "catalog.invoice_read_started",
      entityTable: "invoices",
      entityId: invoice._id,
    });
    return { extractionId };
  },
});

const nullableString = v.union(v.string(), v.null());
const nullableNumber = v.union(v.number(), v.null());

/** Who read on the device: `apple:` and a short model name, e.g. `apple:on-device`. */
const DEVICE_READER = /^apple:[a-z0-9._-]{1,40}$/;

/**
 * Saves an invoice read done on the person's Apple device (Foundation Models in the iOS/Mac app). The file never
 * leaves the device for reading and no company AI key is used, so this works whether or not Administration → AI is
 * set up. The result is cleaned exactly like a cloud read and waits for review the same way: nothing is created
 * until a person confirms it, on the device or on the web.
 */
export const saveDeviceRead = mutation({
  args: {
    invoiceId: v.id("invoices"),
    readBy: v.string(),
    read: v.object({
      vendor: nullableString,
      invoiceNumber: nullableString,
      purchaseOrderNumber: v.optional(nullableString),
      invoiceDate: nullableString,
      currency: nullableString,
      subtotal: v.optional(nullableNumber),
      tax: v.optional(nullableNumber),
      total: nullableNumber,
      lines: v.array(
        v.object({
          description: v.string(),
          kind: v.union(v.literal("asset"), v.literal("stock"), v.literal("other")),
          quantity: v.number(),
          unitPrice: nullableNumber,
          lineTotal: nullableNumber,
          manufacturer: nullableString,
          model: nullableString,
          partNumber: nullableString,
          serialNumbers: v.array(v.string()),
          categoryName: nullableString,
          warrantyMonths: v.optional(nullableNumber),
          warrantyExpires: v.optional(nullableString),
        }),
      ),
    }),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.write", "inventory.write"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const invoice = await requireCompanyDoc(await ctx.db.get(args.invoiceId), access.company._id, "Invoice was not found.");
    const viewer = await viewerFor(ctx, access);
    if (!(await invoiceVisible(ctx, invoice, viewer))) {
      throw itamError("NOT_FOUND", "Invoice was not found.");
    }
    if (!DEVICE_READER.test(args.readBy)) {
      throw itamError("BAD_REQUEST", "Device reads must name an Apple on-device model.");
    }
    if (args.read.lines.length > INVOICE_READ_MAX_LINES * 2) {
      throw itamError("BAD_REQUEST", "That read has too many lines.");
    }
    const result = normalizeInvoiceRead(args.read);
    const now = Date.now();
    const extractionId = await ctx.db.insert("invoiceExtractions", {
      tenantId: invoice.tenantId,
      invoiceId: invoice._id,
      status: "ready",
      readBy: args.readBy,
      resultJson: JSON.stringify(result),
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: invoice.tenantId,
      actorUserId: access.user._id,
      action: "catalog.invoice_read_on_device",
      entityTable: "invoices",
      entityId: invoice._id,
    });
    return { extractionId };
  },
});

/** Whether this company can read invoices (provider and key set, and not turned off). */
export const enabled = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireAnyPermission(ctx, ["assets.read", "inventory.read"]);
    return (await resolveAiFor(ctx, access.company._id)).enabled;
  },
});

/** The newest read of an invoice, with matches against what the company already has. */
export const latest = query({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.read", "inventory.read"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice || invoice.tenantId !== access.company._id) return null;
    const viewer = await viewerFor(ctx, access);
    if (!(await invoiceVisible(ctx, invoice, viewer))) return null;
    const row = await latestFor(ctx, invoice.tenantId, invoice._id);
    const enabled = (await resolveAiFor(ctx, invoice.tenantId)).enabled;
    if (!row) return { enabled, extraction: null };
    const stale = row.status === "reading" && Date.now() - row.updatedAt >= STALE_READ_MS;
    const result = row.resultJson ? (JSON.parse(row.resultJson) as InvoiceExtraction) : null;
    return {
      enabled,
      extraction: {
        id: row._id,
        status: stale ? ("failed" as const) : row.status,
        readBy: row.readBy ?? null,
        error: stale ? "The read did not finish. Try again." : (row.error ?? null),
        createdAt: row.createdAt,
        result,
        matches: result ? await lineMatches(ctx, invoice.tenantId, result, viewer.scope) : [],
        appliedSummary: row.appliedSummaryJson ? (JSON.parse(row.appliedSummaryJson) as unknown) : null,
      },
    };
  },
});

/** Records what the person created from the read. The creates themselves use the normal mutations. */
export const markApplied = mutation({
  args: { extractionId: v.id("invoiceExtractions"), summaryJson: v.string() },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.write", "inventory.write"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const row = await requireCompanyDoc(await ctx.db.get(args.extractionId), access.company._id, "That invoice read was not found.");
    const invoice = await ctx.db.get(row.invoiceId);
    if (!invoice || invoice.tenantId !== access.company._id || !(await invoiceVisible(ctx, invoice, await viewerFor(ctx, access)))) {
      throw itamError("NOT_FOUND", "That invoice read was not found.");
    }
    if (row.status !== "ready") {
      throw itamError("BAD_REQUEST", "That invoice read is not waiting for review.");
    }
    const summaryJson = args.summaryJson.slice(0, 20_000);
    await ctx.db.patch(row._id, {
      status: "applied",
      appliedByUserId: access.user._id,
      appliedSummaryJson: summaryJson,
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId: row.tenantId,
      actorUserId: access.user._id,
      action: "catalog.invoice_read_applied",
      entityTable: "invoices",
      entityId: row.invoiceId,
      afterJson: summaryJson,
    });
    return { ok: true };
  },
});

/** Everything the read action needs: a fetchable file URL and the company's category names. */
export const loadForRead = internalQuery({
  args: { extractionId: v.id("invoiceExtractions") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.extractionId);
    if (!row || row.status !== "reading") return null;
    const invoice = await ctx.db.get(row.invoiceId);
    if (!invoice || invoice.tenantId !== row.tenantId) return null;
    const categories = await ctx.db
      .query("categories")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", row.tenantId).eq("isArchived", false))
      .take(200);
    const ai = await resolveAiFor(ctx, row.tenantId);
    // Never send a queued invoice to a different provider or mislabel its reader.
    if (ai.enabled && row.readBy !== `${ai.call.provider}:${ai.call.model}`) {
      return { ai: null, aiDisabledReason: "The AI provider or model changed. Start the read again." };
    }
    return {
      ai: ai.enabled ? ai.call : null,
      aiDisabledReason: ai.enabled ? null : ai.reason,
      url: await storedFileUrl(ctx, invoice),
      contentType: invoice.contentType,
      fileName: invoice.fileName,
      assetCategories: categories.filter((row) => row.kind !== "stock").map((row) => row.name),
      stockCategories: categories.filter((row) => row.kind !== "asset").map((row) => row.name),
    };
  },
});

export const finishRead = internalMutation({
  args: {
    extractionId: v.id("invoiceExtractions"),
    resultJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.extractionId);
    if (!row || row.status !== "reading") return;
    await ctx.db.patch(row._id, {
      status: args.resultJson ? "ready" : "failed",
      ...(args.resultJson ? { resultJson: args.resultJson } : {}),
      ...(args.error ? { error: args.error.slice(0, 300) } : {}),
      updatedAt: Date.now(),
    });
  },
});

async function latestFor(ctx: QueryCtx, tenantId: Id<"tenants">, invoiceId: Id<"invoices">) {
  return await ctx.db
    .query("invoiceExtractions")
    .withIndex("by_company_invoice", (q) => q.eq("tenantId", tenantId).eq("invoiceId", invoiceId))
    .order("desc")
    .first();
}

type LineMatch = {
  /** Serials on the line that already belong to an asset. */
  existingAssets: Array<{ serial: string; assetId: Id<"assets">; assetTag: string; name: string }>;
  /** Best existing stock item for a stock line: exact SKU first, else a name search. */
  stockItem: { id: Id<"stockItems">; sku: string; name: string; exactSku: boolean } | null;
  categoryId: Id<"categories"> | null;
};

async function lineMatches(
  ctx: QueryCtx,
  tenantId: Id<"tenants">,
  result: InvoiceExtraction,
  scope: LocationScope,
): Promise<LineMatch[]> {
  const categories = await ctx.db
    .query("categories")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(200);
  const matches: LineMatch[] = [];
  for (const line of result.lines) {
    const existingAssets: LineMatch["existingAssets"] = [];
    if (line.kind === "asset") {
      for (const serial of line.serialNumbers.slice(0, 100)) {
        const normalized = normalizeSerial(serial);
        if (!normalized) continue;
        const found = await ctx.db
          .query("assetSerials")
          .withIndex("by_company_and_serial", (q) => q.eq("tenantId", tenantId).eq("serialNormalized", normalized))
          .first();
        const asset: Doc<"assets"> | null = found ? await ctx.db.get(found.assetId) : null;
        if (asset && asset.tenantId === tenantId && inScope(scope, asset.locationId)) {
          existingAssets.push({ serial, assetId: asset._id, assetTag: asset.assetTag, name: asset.name });
        }
      }
    }
    let stockItem: LineMatch["stockItem"] = null;
    if (line.kind === "stock") {
      const sku = line.partNumber ? canonicalSku(line.partNumber) : null;
      if (sku) {
        const exact = await ctx.db
          .query("stockItems")
          .withIndex("by_company_and_sku", (q) => q.eq("tenantId", tenantId).eq("sku", sku))
          .unique();
        if (exact && !exact.isArchived) stockItem = { id: exact._id, sku: exact.sku, name: exact.name, exactSku: true };
      }
      if (!stockItem && line.description.trim()) {
        const named = await ctx.db
          .query("stockItems")
          .withSearchIndex("search_text", (q) =>
            q.search("searchText", line.description.slice(0, 200)).eq("tenantId", tenantId).eq("isArchived", false),
          )
          .first();
        if (named) stockItem = { id: named._id, sku: named.sku, name: named.name, exactSku: false };
      }
    }
    const kind = line.kind === "stock" ? "stock" : "asset";
    const wanted = line.categoryName?.trim().toLowerCase();
    const category = wanted ? categories.find((row) => (row.kind === kind || row.kind === "both") && row.name.toLowerCase() === wanted) : undefined;
    matches.push({ existingAssets, stockItem, categoryId: category?._id ?? null });
  }
  return matches;
}
