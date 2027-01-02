import { LIST_CAP, canonicalAssetTag, canonicalSku, validateMoney } from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import { mutation } from "./lib/costMutations";
import { assertInScope, inScope, loadLocationScope, type LocationScope } from "./lib/locationScope";
import { requireAnyPermission, requirePermission } from "./lib/access";
import { findAssetByTag } from "./lib/assetTags";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { deleteStoredFile, fileUploadUrl, resolveUpload, storedFileUrl, uploadFields, type UploadedFile } from "./lib/files";
import { assertModuleOn } from "./lib/features";
import { resolveVendorRef } from "./lib/vendorMatch";

const INVOICE_MAX_BYTES = 25 * 1024 * 1024;
const INVOICE_NUMBER_MAX = 64;
const FILE_NAME_MAX = 120;
const SCAN_CAP = 200;
const LINKED_CAP = 20;
/** Asset links read to decide whether a location-scoped person may see an invoice. */
const VISIBILITY_SCAN = 200;
const VENDOR_MAX = 120;

const ALLOWED_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requireAnyPermission(ctx, ["assets.write", "inventory.write"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    return { uploadUrl: await fileUploadUrl(access.company._id, "invoice") };
  },
});

/**
 * Store an uploaded invoice, or link an asset or stock item to the invoice
 * already on file. The same bytes, or the same invoice number, are one invoice.
 * A second upload of either is discarded and the existing invoice is reused.
 * One invoice can be linked to many assets and many stock items.
 */
export const save = mutation({
  args: {
    /** The `storageId` the upload returned: a signed R2 receipt (or a legacy Convex storage id). */
    storageId: v.string(),
    fileName: v.string(),
    contentType: v.string(),
    invoiceNumber: v.optional(v.string()),
    assetId: v.optional(v.id("assets")),
    stockItemId: v.optional(v.id("stockItems")),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.write", "inventory.write"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const tenantId = access.company._id;
    const file = await resolveUpload(ctx, tenantId, args.storageId, "invoice");
    if (!file) {
      throw itamError("BAD_REQUEST", "Upload the invoice before saving it.");
    }
    const fileName = args.fileName.trim().slice(0, FILE_NAME_MAX);
    if (!fileName) {
      return reject(ctx, file, "A file name is required.");
    }
    if (file.size <= 0 || file.size > INVOICE_MAX_BYTES) {
      return reject(ctx, file, "That invoice is empty or larger than 25 MB.");
    }
    const contentType = resolvedContentType(file.contentType, args.contentType);
    if (!contentType) {
      return reject(ctx, file, "Invoices must be a PDF or an image (JPEG, PNG, or WebP).");
    }
    const invoiceNumber = normalizeInvoiceNumber(args.invoiceNumber);
    if (args.invoiceNumber?.trim() && !invoiceNumber) {
      return reject(ctx, file, `Invoice number must be ${INVOICE_NUMBER_MAX} characters or fewer.`);
    }
    if (args.assetId && args.stockItemId) {
      return reject(ctx, file, "Choose an asset or a stock item, not both.");
    }
    if (args.assetId && !access.permissions.includes("assets.write")) {
      return reject(ctx, file, "You cannot link invoices to assets.");
    }
    if (args.stockItemId && !access.permissions.includes("inventory.write")) {
      return reject(ctx, file, "You cannot link invoices to stock.");
    }
    let asset: Doc<"assets"> | null = null;
    if (args.assetId) {
      const found = await ctx.db.get(args.assetId);
      if (!found || found.tenantId !== tenantId) {
        return reject(ctx, file, "Asset was not found.");
      }
      // Location scope (#66): the same rule as `link`.
      if (!inScope(await loadLocationScope(ctx, { user: { _id: access.user._id, tenantId }, permissions: access.permissions }), found.locationId)) {
        return reject(ctx, file, "That asset is in a location outside the ones you can work in.");
      }
      asset = found;
    }
    let stock: Doc<"stockItems"> | null = null;
    if (args.stockItemId) {
      const found = await ctx.db.get(args.stockItemId);
      if (!found || found.tenantId !== tenantId) {
        return reject(ctx, file, "Stock item was not found.");
      }
      stock = found;
    }

    const sha256 = await uploadSha256(ctx, file);
    const byHash = await ctx.db
      .query("invoices")
      .withIndex("by_company_and_hash", (q) => q.eq("tenantId", tenantId).eq("contentSha256", sha256))
      .unique();
    const byNumber = invoiceNumber
      ? await ctx.db
          .query("invoices")
          .withIndex("by_company_and_number", (q) => q.eq("tenantId", tenantId).eq("invoiceNumber", invoiceNumber))
          .unique()
      : null;
    if (byHash && byNumber && byHash._id !== byNumber._id) {
      await discardUpload(ctx, file);
      return {
        ok: false as const,
        message: "That file and that invoice number are already on file as different invoices.",
      };
    }

    const existing = byHash ?? byNumber;
    if (existing) {
      if (invoiceNumber && !existing.invoiceNumber && !byNumber) {
        await ctx.db.patch(existing._id, {
          invoiceNumber,
          searchText: invoiceSearchText(invoiceNumber, existing.fileName, existing.vendor),
        });
        await writeAudit(ctx, {
          tenantId,
          actorUserId: access.user._id,
          action: "catalog.invoice_numbered",
          entityTable: "invoices",
          entityId: existing._id,
          afterJson: JSON.stringify({ invoiceNumber }),
        });
      }
      await discardUpload(ctx, file);
      const link = await linkTarget(ctx, access, existing._id, asset, stock);
      const stored = (await ctx.db.get(existing._id)) ?? existing;
      return {
        ok: true as const,
        invoiceId: existing._id,
        reused: true,
        linked: link === "linked",
        alreadyLinked: link === "already",
        invoiceNumber: stored.invoiceNumber ?? null,
        fileName: stored.fileName,
      };
    }

    const invoiceId = await ctx.db.insert("invoices", {
      tenantId,
      ...(invoiceNumber ? { invoiceNumber } : {}),
      fileName,
      contentType,
      ...uploadFields(file),
      contentSha256: sha256,
      searchText: invoiceSearchText(invoiceNumber, fileName),
      uploadedByUserId: access.user._id,
      createdAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "catalog.invoice_recorded",
      entityTable: "invoices",
      entityId: invoiceId,
      afterJson: JSON.stringify({ fileName, invoiceNumber: invoiceNumber ?? null, contentType }),
    });
    const link = await linkTarget(ctx, access, invoiceId, asset, stock);
    return {
      ok: true as const,
      invoiceId,
      reused: false,
      linked: link === "linked",
      alreadyLinked: link === "already",
      invoiceNumber: invoiceNumber ?? null,
      fileName,
    };
  },
});

export const link = mutation({
  args: {
    invoiceId: v.id("invoices"),
    assetId: v.optional(v.id("assets")),
    stockItemId: v.optional(v.id("stockItems")),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.write", "inventory.write"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const target = await requireLinkTarget(ctx, access, args.assetId, args.stockItemId);
    const invoice = await requireCompanyDoc(
      await ctx.db.get(args.invoiceId),
      access.company._id,
      "Invoice was not found.",
    );
    const result =
      target.kind === "asset"
        ? await ensureLink(ctx, access, invoice._id, target.asset._id)
        : await ensureStockLink(ctx, access, invoice._id, target.stock._id);
    return {
      invoiceId: invoice._id,
      assetId: target.kind === "asset" ? target.asset._id : null,
      stockItemId: target.kind === "stock" ? target.stock._id : null,
      alreadyLinked: result === "already",
    };
  },
});

export const unlink = mutation({
  args: {
    invoiceId: v.id("invoices"),
    assetId: v.optional(v.id("assets")),
    stockItemId: v.optional(v.id("stockItems")),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.write", "inventory.write"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const target = await requireLinkTarget(ctx, access, args.assetId, args.stockItemId);
    await requireCompanyDoc(await ctx.db.get(args.invoiceId), access.company._id, "Invoice was not found.");
    const existing =
      target.kind === "asset"
        ? await ctx.db
            .query("invoiceAssetLinks")
            .withIndex("by_company_invoice_asset", (q) =>
              q.eq("tenantId", access.company._id).eq("invoiceId", args.invoiceId).eq("assetId", target.asset._id),
            )
            .unique()
        : await ctx.db
            .query("invoiceStockLinks")
            .withIndex("by_company_invoice_stock", (q) =>
              q.eq("tenantId", access.company._id).eq("invoiceId", args.invoiceId).eq("stockItemId", target.stock._id),
            )
            .unique();
    if (!existing) {
      return { removed: false };
    }
    if (existing.purchaseOrderId) throw itamError("BAD_REQUEST", "Unlink the purchase order to remove this item.");
    await ctx.db.delete(existing._id);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.invoice_unlinked",
      entityTable: "invoices",
      entityId: args.invoiceId,
      afterJson: JSON.stringify(
        target.kind === "asset" ? { assetId: target.asset._id } : { stockItemId: target.stock._id },
      ),
    });
    return { removed: true };
  },
});

/**
 * Records what the invoice says (#70): total and currency, invoice date, and
 * vendor. Each argument replaces the stored value; null clears it.
 */
export const setDetails = mutation({
  args: {
    invoiceId: v.id("invoices"),
    amountMinor: v.union(v.number(), v.null()),
    currency: v.union(v.string(), v.null()),
    invoiceDate: v.union(v.number(), v.null()),
    vendor: v.union(v.string(), v.null()),
    vendorId: v.optional(v.union(v.id("vendors"), v.null())),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.write", "inventory.write"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const invoice = await requireCompanyDoc(await ctx.db.get(args.invoiceId), access.company._id, "Invoice was not found.");
    await requireEditable(ctx, access, invoice);
    const moneyError = validateMoney(args.amountMinor ?? undefined, args.currency ?? undefined);
    if (moneyError) {
      throw itamError("BAD_REQUEST", moneyError.replace("Purchase cost", "Amount"));
    }
    if (args.invoiceDate !== null && (!Number.isFinite(args.invoiceDate) || args.invoiceDate < 0)) {
      throw itamError("BAD_REQUEST", "Invoice date is not a date.");
    }
    const rawVendor = args.vendor?.trim().replace(/\s+/g, " ") || undefined;
    if (rawVendor && rawVendor.length > VENDOR_MAX) {
      throw itamError("BAD_REQUEST", `Vendor must be ${VENDOR_MAX} characters or fewer.`);
    }
    const resolvedVendor = await resolveVendorRef(ctx, access.company._id, {
      vendorId: args.vendorId === null ? undefined : args.vendorId,
      vendor: rawVendor,
    });
    const vendor = resolvedVendor.vendor;
    const hasAmount = args.amountMinor !== null;
    const next = {
      amountMinor: hasAmount ? (args.amountMinor ?? undefined) : undefined,
      currency: hasAmount ? args.currency?.trim().toUpperCase() : undefined,
      invoiceDate: args.invoiceDate ?? undefined,
      vendor,
      vendorId: resolvedVendor.vendorId,
    };
    await ctx.db.patch(invoice._id, {
      ...next,
      searchText: invoiceSearchText(invoice.invoiceNumber, invoice.fileName, vendor),
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.invoice_updated",
      entityTable: "invoices",
      entityId: invoice._id,
      beforeJson: JSON.stringify({
        amountMinor: invoice.amountMinor ?? null,
        currency: invoice.currency ?? null,
        invoiceDate: invoice.invoiceDate ?? null,
        vendor: invoice.vendor ?? null,
      }),
      afterJson: JSON.stringify({
        amountMinor: next.amountMinor ?? null,
        currency: next.currency ?? null,
        invoiceDate: next.invoiceDate ?? null,
        vendor: next.vendor ?? null,
      }),
    });
    return { invoiceId: invoice._id };
  },
});

/**
 * Renames the invoice's file and sets or clears its invoice number. The
 * file keeps its type's extension (a PDF stays `.pdf`). A number another
 * invoice already uses is refused, since one number is one invoice.
 */
export const update = mutation({
  args: {
    invoiceId: v.id("invoices"),
    fileName: v.string(),
    invoiceNumber: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.write", "inventory.write"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const tenantId = access.company._id;
    const invoice = await requireCompanyDoc(await ctx.db.get(args.invoiceId), tenantId, "Invoice was not found.");
    await requireEditable(ctx, access, invoice);
    const fileName = withExtension(cleanFileName(args.fileName), invoice.contentType);
    if (!fileName) {
      throw itamError("BAD_REQUEST", "A file name is required.");
    }
    const invoiceNumber = normalizeInvoiceNumber(args.invoiceNumber ?? undefined);
    if (args.invoiceNumber?.trim() && !invoiceNumber) {
      throw itamError("BAD_REQUEST", `Invoice number must be ${INVOICE_NUMBER_MAX} characters or fewer.`);
    }
    if (invoiceNumber && invoiceNumber !== invoice.invoiceNumber) {
      const taken = await ctx.db
        .query("invoices")
        .withIndex("by_company_and_number", (q) => q.eq("tenantId", tenantId).eq("invoiceNumber", invoiceNumber))
        .first();
      if (taken && taken._id !== invoice._id) {
        throw itamError("CONFLICT", `Invoice ${invoiceNumber} is already on file.`);
      }
    }
    if (fileName === invoice.fileName && invoiceNumber === invoice.invoiceNumber) {
      return { invoiceId: invoice._id, fileName, invoiceNumber: invoiceNumber ?? null };
    }
    await ctx.db.patch(invoice._id, {
      fileName,
      invoiceNumber,
      searchText: invoiceSearchText(invoiceNumber, fileName, invoice.vendor),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "catalog.invoice_renamed",
      entityTable: "invoices",
      entityId: invoice._id,
      beforeJson: JSON.stringify({ fileName: invoice.fileName, invoiceNumber: invoice.invoiceNumber ?? null }),
      afterJson: JSON.stringify({ fileName, invoiceNumber: invoiceNumber ?? null }),
    });
    return { invoiceId: invoice._id, fileName, invoiceNumber: invoiceNumber ?? null };
  },
});

/**
 * Swaps the invoice's file for a new upload (a corrected or clearer copy).
 * Links, number, amount, date and vendor stay. The old file is deleted, and
 * an unapplied AI read of it is dropped, since it described the old file.
 * A file that is already on file as another invoice is refused.
 */
export const replaceFile = mutation({
  args: {
    invoiceId: v.id("invoices"),
    /** The `storageId` the upload returned (a signed R2 receipt). */
    storageId: v.string(),
    fileName: v.string(),
    contentType: v.string(),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.write", "inventory.write"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const tenantId = access.company._id;
    const file = await resolveUpload(ctx, tenantId, args.storageId, "invoice");
    if (!file) {
      throw itamError("BAD_REQUEST", "Upload the invoice before saving it.");
    }
    const invoice = await ctx.db.get(args.invoiceId);
    const viewer = await viewerFor(ctx, access);
    if (!invoice || invoice.tenantId !== tenantId || !(await invoiceVisible(ctx, invoice, viewer))) {
      return reject(ctx, file, "Invoice was not found.");
    }
    if (!(await invoiceEditableInScope(ctx, invoice, viewer))) {
      return reject(ctx, file, "This invoice also covers items outside your locations, so replacing its file requires access to all locations.");
    }
    if (file.size <= 0 || file.size > INVOICE_MAX_BYTES) {
      return reject(ctx, file, "That invoice is empty or larger than 25 MB.");
    }
    const contentType = resolvedContentType(file.contentType, args.contentType);
    if (!contentType) {
      return reject(ctx, file, "Invoices must be a PDF or an image (JPEG, PNG, or WebP).");
    }
    const fileName = withExtension(cleanFileName(args.fileName), contentType);
    if (!fileName) {
      return reject(ctx, file, "A file name is required.");
    }
    const sha256 = await uploadSha256(ctx, file);
    if (sha256 === invoice.contentSha256) {
      await discardUpload(ctx, file);
      return { ok: false as const, message: "That is the same file this invoice already has." };
    }
    const byHash = await ctx.db
      .query("invoices")
      .withIndex("by_company_and_hash", (q) => q.eq("tenantId", tenantId).eq("contentSha256", sha256))
      .first();
    if (byHash && byHash._id !== invoice._id) {
      await discardUpload(ctx, file);
      return {
        ok: false as const,
        message: `That file is already on file as ${byHash.invoiceNumber ? `invoice ${byHash.invoiceNumber}` : byHash.fileName}.`,
      };
    }
    const old = invoice.fileKey
      ? { fileKey: invoice.fileKey }
      : invoice.storageId
        ? { storageId: invoice.storageId }
        : null;
    await ctx.db.patch(invoice._id, {
      fileName,
      contentType,
      fileKey: undefined,
      storageId: undefined,
      ...uploadFields(file),
      contentSha256: sha256,
      searchText: invoiceSearchText(invoice.invoiceNumber, fileName, invoice.vendor),
    });
    if (old) {
      await deleteStoredFile(ctx, old);
    }
    const reads = await ctx.db
      .query("invoiceExtractions")
      .withIndex("by_company_invoice", (q) => q.eq("tenantId", tenantId).eq("invoiceId", invoice._id))
      .take(50);
    for (const read of reads) {
      if (read.status !== "applied") {
        await ctx.db.delete(read._id);
      }
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "catalog.invoice_file_replaced",
      entityTable: "invoices",
      entityId: invoice._id,
      beforeJson: JSON.stringify({ fileName: invoice.fileName, contentType: invoice.contentType, sha256: invoice.contentSha256 }),
      afterJson: JSON.stringify({ fileName, contentType, sha256 }),
    });
    return { ok: true as const, invoiceId: invoice._id, fileName };
  },
});

const EXTENSIONS: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
};

function cleanFileName(value: string) {
  return value
    .replace(/[\u0000-\u001f\u007f/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Adds the type's extension when the name lacks it, keeping the whole name within FILE_NAME_MAX. */
function withExtension(name: string, contentType: string) {
  if (!name) return "";
  const allowed = EXTENSIONS[contentType] ?? [];
  const lower = name.toLowerCase();
  if (allowed.length === 0 || allowed.some((ext) => lower.endsWith(ext))) {
    return name.slice(0, FILE_NAME_MAX);
  }
  const ext = allowed[0]!;
  return `${name.slice(0, FILE_NAME_MAX - ext.length).trimEnd()}${ext}`;
}

export const get = query({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.read", "inventory.read"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice || invoice.tenantId !== access.company._id) {
      return null;
    }
    return await present(ctx, invoice, await viewerFor(ctx, access));
  },
});

export const search = query({
  args: { query: v.string() },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.read", "inventory.read"]);
    await assertModuleOn(ctx, access.company._id, "invoices");
    const tenantId = access.company._id;
    const viewer = await viewerFor(ctx, access);
    const term = args.query.trim();
    const found = new Map<string, Doc<"invoices">>();
    if (!term) {
      const rows = await ctx.db
        .query("invoices")
        .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
        .order("desc")
        .take(LIST_CAP + 1);
      for (const row of rows.slice(0, LIST_CAP)) {
        found.set(row._id, row);
      }
      return { invoices: await presentMany(ctx, [...found.values()], viewer), capped: rows.length > LIST_CAP };
    }

    const needle = term.toLowerCase();
    const recent = await ctx.db
      .query("invoices")
      .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(SCAN_CAP);
    for (const row of recent) {
      if (invoiceMatchesText(row, needle)) {
        found.set(row._id, row);
      }
    }
    const searched = await ctx.db
      .query("invoices")
      .withSearchIndex("search_text", (q) => q.search("searchText", term).eq("tenantId", tenantId))
      .take(LIST_CAP);
    for (const row of searched) {
      if (invoiceMatchesText(row, needle)) {
        found.set(row._id, row);
      }
    }
    const number = normalizeInvoiceNumber(term);
    if (number) {
      const exact = await ctx.db
        .query("invoices")
        .withIndex("by_company_and_number", (q) => q.eq("tenantId", tenantId).eq("invoiceNumber", number))
        .unique();
      if (exact) {
        found.set(exact._id, exact);
      }
    }
    await addInvoicesForAssets(ctx, tenantId, term, found);
    await addInvoicesForStock(ctx, tenantId, term, found);
    const invoices = [...found.values()].slice(0, LIST_CAP);
    return { invoices: await presentMany(ctx, invoices, viewer), capped: found.size > LIST_CAP };
  },
});

export const listForAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "assets.read");
    await assertModuleOn(ctx, access.company._id, "invoices");
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), access.company._id, "Asset was not found.");
    const viewer = await viewerFor(ctx, access);
    if (!inScope(viewer.scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const links = await ctx.db
      .query("invoiceAssetLinks")
      .withIndex("by_company_and_asset", (q) => q.eq("tenantId", access.company._id).eq("assetId", args.assetId))
      .take(LIST_CAP + 1);
    const invoices = [];
    for (const link of links.slice(0, LIST_CAP)) {
      const invoice = await ctx.db.get(link.invoiceId);
      const shown = invoice && invoice.tenantId === access.company._id ? await present(ctx, invoice, viewer) : null;
      if (shown) invoices.push(shown);
    }
    return { invoices, capped: links.length > LIST_CAP };
  },
});

export const listForStock = query({
  args: { stockItemId: v.id("stockItems") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "inventory.read");
    await assertModuleOn(ctx, access.company._id, "invoices");
    await requireCompanyDoc(await ctx.db.get(args.stockItemId), access.company._id, "Stock item was not found.");
    const viewer = await viewerFor(ctx, access);
    const links = await ctx.db
      .query("invoiceStockLinks")
      .withIndex("by_company_and_stock", (q) =>
        q.eq("tenantId", access.company._id).eq("stockItemId", args.stockItemId),
      )
      .take(LIST_CAP + 1);
    const invoices = [];
    for (const link of links.slice(0, LIST_CAP)) {
      const invoice = await ctx.db.get(link.invoiceId);
      const shown = invoice && invoice.tenantId === access.company._id ? await present(ctx, invoice, viewer) : null;
      if (shown) invoices.push(shown);
    }
    return { invoices, capped: links.length > LIST_CAP };
  },
});

async function addInvoicesForAssets(
  ctx: QueryCtx,
  tenantId: Id<"tenants">,
  term: string,
  found: Map<string, Doc<"invoices">>,
) {
  const assetIds = new Set<Id<"assets">>();
  const tag = canonicalAssetTag(term);
  if (tag) {
    const exact = (await findAssetByTag(ctx, tenantId, tag))?.asset;
    if (exact) {
      assetIds.add(exact._id);
    }
  }
  const needle = term.toLowerCase();
  const named = await ctx.db
    .query("assets")
    .withSearchIndex("search_text", (q) => q.search("searchText", term).eq("tenantId", tenantId))
    .take(10);
  for (const asset of named) {
    if (asset.assetTag.toLowerCase().includes(needle) || asset.name.toLowerCase().includes(needle)) {
      assetIds.add(asset._id);
    }
  }
  for (const assetId of assetIds) {
    const links = await ctx.db
      .query("invoiceAssetLinks")
      .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", assetId))
      .take(LIST_CAP);
    for (const link of links) {
      if (found.has(link.invoiceId)) {
        continue;
      }
      const invoice = await ctx.db.get(link.invoiceId);
      if (invoice && invoice.tenantId === tenantId) {
        found.set(invoice._id, invoice);
      }
    }
  }
}

async function addInvoicesForStock(
  ctx: QueryCtx,
  tenantId: Id<"tenants">,
  term: string,
  found: Map<string, Doc<"invoices">>,
) {
  const stockIds = new Set<Id<"stockItems">>();
  const sku = canonicalSku(term);
  if (sku) {
    const exact = await ctx.db
      .query("stockItems")
      .withIndex("by_company_and_sku", (q) => q.eq("tenantId", tenantId).eq("sku", sku))
      .unique();
    if (exact) {
      stockIds.add(exact._id);
    }
  }
  const needle = term.toLowerCase();
  const named = await ctx.db
    .query("stockItems")
    .withSearchIndex("search_text", (q) => q.search("searchText", term).eq("tenantId", tenantId))
    .take(10);
  for (const item of named) {
    if (item.sku.toLowerCase().includes(needle) || item.name.toLowerCase().includes(needle)) {
      stockIds.add(item._id);
    }
  }
  for (const stockItemId of stockIds) {
    const links = await ctx.db
      .query("invoiceStockLinks")
      .withIndex("by_company_and_stock", (q) => q.eq("tenantId", tenantId).eq("stockItemId", stockItemId))
      .take(LIST_CAP);
    for (const link of links) {
      if (found.has(link.invoiceId)) {
        continue;
      }
      const invoice = await ctx.db.get(link.invoiceId);
      if (invoice && invoice.tenantId === tenantId) {
        found.set(invoice._id, invoice);
      }
    }
  }
}

async function presentMany(ctx: QueryCtx, rows: Doc<"invoices">[], viewer: InvoiceViewer) {
  const invoices = [];
  for (const row of rows) {
    const shown = await present(ctx, row, viewer);
    if (shown) invoices.push(shown);
  }
  return invoices;
}

/** Who is reading, for location scope (#66). */
export type InvoiceViewer = { scope: LocationScope; userId: Id<"users"> };

export async function viewerFor(ctx: QueryCtx, access: InvoiceActor): Promise<InvoiceViewer> {
  return {
    scope: await loadLocationScope(ctx, { user: { _id: access.user._id, tenantId: access.company._id }, permissions: access.permissions }),
    userId: access.user._id,
  };
}

/**
 * A location-scoped person sees an invoice they uploaded or one linked to an
 * asset in their locations. Invoices are company-wide files, so one linked
 * only to stock or to assets elsewhere stays hidden.
 */
export async function invoiceVisible(ctx: QueryCtx, invoice: Doc<"invoices">, viewer: InvoiceViewer) {
  if (viewer.scope.all || invoice.uploadedByUserId === viewer.userId) return true;
  const links = await ctx.db
    .query("invoiceAssetLinks")
    .withIndex("by_company_and_invoice", (q) => q.eq("tenantId", invoice.tenantId).eq("invoiceId", invoice._id))
    .take(VISIBILITY_SCAN);
  for (const link of links) {
    const asset = await ctx.db.get(link.assetId);
    if (asset && asset.tenantId === invoice.tenantId && inScope(viewer.scope, asset.locationId)) return true;
  }
  return false;
}

async function invoiceEditableInScope(ctx: QueryCtx, invoice: Doc<"invoices">, viewer: InvoiceViewer) {
  if (viewer.scope.all) return true;
  if (invoice.purchaseOrderId) return false;
  const stockLink = await ctx.db
    .query("invoiceStockLinks")
    .withIndex("by_company_and_invoice", (q) => q.eq("tenantId", invoice.tenantId).eq("invoiceId", invoice._id))
    .first();
  if (stockLink) return false;
  const assetLinks = await ctx.db
    .query("invoiceAssetLinks")
    .withIndex("by_company_and_invoice", (q) => q.eq("tenantId", invoice.tenantId).eq("invoiceId", invoice._id))
    .take(VISIBILITY_SCAN);
  for (const link of assetLinks) {
    const asset = await ctx.db.get(link.assetId);
    if (asset && asset.tenantId === invoice.tenantId && !inScope(viewer.scope, asset.locationId)) {
      return false;
    }
  }
  return true;
}

/** Edits need visibility first (so hidden invoices stay "not found"), plus full scope over every linked item. */
async function requireEditable(ctx: QueryCtx, access: InvoiceActor, invoice: Doc<"invoices">) {
  const viewer = await viewerFor(ctx, access);
  if (!(await invoiceVisible(ctx, invoice, viewer))) {
    throw itamError("NOT_FOUND", "Invoice was not found.");
  }
  if (!(await invoiceEditableInScope(ctx, invoice, viewer))) {
    throw itamError(
      "FORBIDDEN",
      "This invoice also covers items outside your locations, so editing it requires access to all locations.",
    );
  }
}

/** Invoice as shown to `viewer`, or null when location scope hides it. */
async function present(ctx: QueryCtx, invoice: Doc<"invoices">, viewer: InvoiceViewer) {
  if (!(await invoiceVisible(ctx, invoice, viewer))) return null;
  const assetLinks = await ctx.db
    .query("invoiceAssetLinks")
    .withIndex("by_company_and_invoice", (q) => q.eq("tenantId", invoice.tenantId).eq("invoiceId", invoice._id))
    .take(LINKED_CAP + 1);
  const stockLinks = await ctx.db
    .query("invoiceStockLinks")
    .withIndex("by_company_and_invoice", (q) => q.eq("tenantId", invoice.tenantId).eq("invoiceId", invoice._id))
    .take(LINKED_CAP + 1);
  const assets = [];
  for (const link of assetLinks.slice(0, LINKED_CAP)) {
    const asset = await ctx.db.get(link.assetId);
    if (asset && asset.tenantId === invoice.tenantId && inScope(viewer.scope, asset.locationId)) {
      assets.push({ id: asset._id, assetTag: asset.assetTag, name: asset.name, ...(link.purchaseOrderId ? { fromOrder: true } : {}) });
    }
  }
  const stock = [];
  for (const link of stockLinks.slice(0, LINKED_CAP)) {
    const item = await ctx.db.get(link.stockItemId);
    if (item && item.tenantId === invoice.tenantId) {
      stock.push({ id: item._id, sku: item.sku, name: item.name, ...(link.purchaseOrderId ? { fromOrder: true } : {}) });
    }
  }
  return {
    id: invoice._id,
    hasPurchaseOrder: Boolean(invoice.purchaseOrderId),
    invoiceNumber: invoice.invoiceNumber ?? null,
    fileName: invoice.fileName,
    contentType: invoice.contentType,
    amountMinor: invoice.amountMinor !== undefined && invoice.currency ? invoice.amountMinor : null,
    currency: invoice.amountMinor !== undefined && invoice.currency ? invoice.currency : null,
    invoiceDate: invoice.invoiceDate ?? null,
    vendor: invoice.vendor ?? null,
    vendorId: invoice.vendorId ?? null,
    url: await storedFileUrl(ctx, invoice),
    createdAt: invoice.createdAt,
    assets,
    stock,
    moreAssets: assetLinks.length > LINKED_CAP,
    moreStock: stockLinks.length > LINKED_CAP,
  };
}

type InvoiceActor = {
  company: { _id: Id<"tenants"> };
  user: { _id: Id<"users"> };
  permissions: readonly string[];
};

async function linkTarget(
  ctx: MutationCtx,
  access: InvoiceActor,
  invoiceId: Id<"invoices">,
  asset: Doc<"assets"> | null,
  stock: Doc<"stockItems"> | null,
) {
  if (asset) {
    return ensureLink(ctx, access, invoiceId, asset._id);
  }
  if (stock) {
    return ensureStockLink(ctx, access, invoiceId, stock._id);
  }
  return null;
}

async function requireLinkTarget(
  ctx: MutationCtx | QueryCtx,
  access: InvoiceActor,
  assetId: Id<"assets"> | undefined,
  stockItemId: Id<"stockItems"> | undefined,
) {
  if ((assetId === undefined) === (stockItemId === undefined)) {
    throw itamError("BAD_REQUEST", "Choose an asset or a stock item.");
  }
  if (assetId) {
    if (!access.permissions.includes("assets.write")) {
      throw itamError("FORBIDDEN", "Missing permission assets.write.");
    }
    const asset = await requireCompanyDoc(await ctx.db.get(assetId), access.company._id, "Asset was not found.");
    // Location scope (#66): a scoped person links invoices only to assets they can work on.
    assertInScope(
      await loadLocationScope(ctx, {
        user: { _id: access.user._id, tenantId: access.company._id },
        permissions: access.permissions,
      }),
      asset.locationId,
      { tenantId: access.company._id, userId: access.user._id, action: "invoice.asset_linked" },
      "That asset is in a location outside the ones you can work in.",
    );
    return { kind: "asset" as const, asset };
  }
  if (!access.permissions.includes("inventory.write")) {
    throw itamError("FORBIDDEN", "Missing permission inventory.write.");
  }
  const stock = await requireCompanyDoc(
    await ctx.db.get(stockItemId as Id<"stockItems">),
    access.company._id,
    "Stock item was not found.",
  );
  return { kind: "stock" as const, stock };
}

export async function ensureStockLink(ctx: MutationCtx, access: InvoiceActor, invoiceId: Id<"invoices">, stockItemId: Id<"stockItems">, purchaseOrderId?: Id<"purchaseOrders">) {
  const existing = await ctx.db
    .query("invoiceStockLinks")
    .withIndex("by_company_invoice_stock", (q) =>
      q.eq("tenantId", access.company._id).eq("invoiceId", invoiceId).eq("stockItemId", stockItemId),
    )
    .unique();
  if (existing) {
    return "already" as const;
  }
  await ctx.db.insert("invoiceStockLinks", {
    purchaseOrderId,
    tenantId: access.company._id,
    invoiceId,
    stockItemId,
    linkedByUserId: access.user._id,
    createdAt: Date.now(),
  });
  await writeAudit(ctx, {
    tenantId: access.company._id,
    actorUserId: access.user._id,
    action: "catalog.invoice_linked",
    entityTable: "invoices",
    entityId: invoiceId,
    afterJson: JSON.stringify({ stockItemId }),
  });
  return "linked" as const;
}

export async function ensureLink(
  ctx: MutationCtx,
  access: InvoiceActor,
  invoiceId: Id<"invoices">,
  assetId: Id<"assets">,
  purchaseOrderId?: Id<"purchaseOrders">,
) {
  const existing = await ctx.db
    .query("invoiceAssetLinks")
    .withIndex("by_company_invoice_asset", (q) =>
      q.eq("tenantId", access.company._id).eq("invoiceId", invoiceId).eq("assetId", assetId),
    )
    .unique();
  if (existing) {
    return "already" as const;
  }
  await ctx.db.insert("invoiceAssetLinks", {
    purchaseOrderId,
    tenantId: access.company._id,
    invoiceId,
    assetId,
    linkedByUserId: access.user._id,
    createdAt: Date.now(),
  });
  await writeAudit(ctx, {
    tenantId: access.company._id,
    actorUserId: access.user._id,
    action: "catalog.invoice_linked",
    entityTable: "invoices",
    entityId: invoiceId,
    afterJson: JSON.stringify({ assetId }),
  });
  return "linked" as const;
}

function normalizeInvoiceNumber(raw: string | undefined) {
  if (!raw) {
    return undefined;
  }
  const normalized = raw.trim().replace(/\s+/g, " ").toUpperCase();
  if (!normalized) {
    return undefined;
  }
  if (normalized.length > INVOICE_NUMBER_MAX) {
    return undefined;
  }
  return normalized;
}

function invoiceMatchesText(invoice: Doc<"invoices">, needle: string) {
  return (
    (invoice.invoiceNumber ?? "").toLowerCase().includes(needle) ||
    invoice.fileName.toLowerCase().includes(needle) ||
    (invoice.vendor ?? "").toLowerCase().includes(needle)
  );
}

function invoiceSearchText(invoiceNumber: string | undefined, fileName: string, vendor?: string) {
  return [invoiceNumber, fileName, vendor].filter(Boolean).join(" ").toLowerCase();
}

/** Hex from Convex storage, or the base64 digest the test runtime stores. */
function contentDigest(declared: string | undefined) {
  const raw = declared?.trim();
  if (!raw || raw.length > 128) {
    return null;
  }
  if (/^[0-9a-f]{64}$/i.test(raw)) {
    return raw.toLowerCase();
  }
  return raw;
}

function resolvedContentType(stored: string | null | undefined, claimed: string) {
  const meta = (stored ?? "").trim().toLowerCase();
  const claim = claimed.trim().toLowerCase() === "image/jpg" ? "image/jpeg" : claimed.trim().toLowerCase();
  if (meta && meta !== "application/octet-stream") {
    return ALLOWED_TYPES.has(meta) ? meta : null;
  }
  return ALLOWED_TYPES.has(claim) ? claim : null;
}

async function uploadSha256(ctx: MutationCtx, file: UploadedFile) {
  if (file.kind !== "convex") {
    return file.sha256;
  }
  const digest = contentDigest(file.sha256 ?? undefined);
  if (digest) {
    return digest;
  }
  const blob = await ctx.storage.get(file.storageId);
  if (!blob) {
    throw itamError("BAD_REQUEST", "Upload the invoice before saving it.");
  }
  const hashed = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(hashed)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Deletes an upload no invoice uses (rejected, or a duplicate of one on file). */
async function discardUpload(ctx: MutationCtx, file: UploadedFile) {
  const referenced =
    file.kind === "r2"
      ? await ctx.db
          .query("invoices")
          .withIndex("by_file_key", (q) => q.eq("fileKey", file.fileKey))
          .first()
      : await ctx.db
          .query("invoices")
          .withIndex("by_storage", (q) => q.eq("storageId", file.storageId))
          .first();
  if (referenced) {
    return;
  }
  await deleteStoredFile(ctx, file.kind === "r2" ? { fileKey: file.fileKey } : { storageId: file.storageId });
}

async function reject(ctx: MutationCtx, file: UploadedFile, message: string) {
  await discardUpload(ctx, file);
  return { ok: false as const, message };
}
