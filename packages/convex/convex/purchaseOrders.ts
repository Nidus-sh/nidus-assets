import {
  comparePurchase,
  DELIVERY_ASSET_LIMIT,
  isDay,
  needsPoApproval,
  normalizeCostCenter,
  normalizeSerial,
  orderNumber,
  suggestPurchase,
  validateMoney,
  type InvoiceExtraction,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx, type MutationCtx } from "./_generated/server";
import { createAssetAs } from "./assets";
import { ensureLink, ensureStockLink } from "./invoices";
import { nextFreeAssetTags } from "./lib/assetTags";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { mutation } from "./lib/costMutations";
import { itamError } from "./lib/errors";
import { requireFeature } from "./lib/features";
import { assertUnscoped, denialFor } from "./lib/locationScope";
import { resolveVendorRef } from "./lib/vendorMatch";
import { applyStockMovement } from "./stock";
import { customFieldValue, purchaseLine, purchaseStatus } from "./validators";

type Order = Doc<"purchaseOrders">;
type Reader = QueryCtx | MutationCtx;
const orderId = v.id("purchaseOrders");
const invoiceId = v.id("invoices");
const summary = v.object({
  id: orderId,
  number: v.string(),
  vendor: v.string(),
  vendorId: v.optional(v.id("vendors")),
  expectedDay: v.string(),
  costCenter: v.string(),
  currency: v.string(),
  totalMinor: v.number(),
  status: purchaseStatus,
  revision: v.number(),
  invoiceId: v.optional(invoiceId),
  approvedAt: v.optional(v.number()),
  approvalNote: v.optional(v.string()),
});
const comparison = v.object({ suggested: v.boolean(), issues: v.array(v.string()) });

async function buyer(ctx: Reader) {
  const access = await requireFeature(ctx, "invoices", ["assets.write", "inventory.write"]);
  assertUnscoped(access.scope, denialFor(access, "purchase.order"), "A purchase order");
  return access;
}
type Buyer = Awaited<ReturnType<typeof buyer>>;

function allowed(access: Buyer, order: Order) {
  return order.lines.every((line) => access.permissions.includes(line.stockItemId ? "inventory.write" : "assets.write"));
}
async function load(ctx: Reader, access: Buyer, id: Id<"purchaseOrders">) {
  const row = await requireCompanyDoc(await ctx.db.get(id), access.company._id, "Order was not found.");
  if (!allowed(access, row)) throw itamError("FORBIDDEN", "You need permission for all items on this order.");
  return row;
}
function describe(row: Order) {
  const { _id: id, number, vendor, vendorId, costCenter, expectedDay, currency, totalMinor, status, revision, invoiceId, approvedAt, approvalNote } = row;
  return {
    id,
    number,
    vendor,
    ...(vendorId ? { vendorId } : {}),
    costCenter,
    expectedDay,
    currency,
    totalMinor,
    status,
    revision,
    invoiceId,
    ...(approvedAt !== undefined ? { approvedAt } : {}),
    ...(approvalNote ? { approvalNote } : {}),
  };
}
function byNumber(ctx: Reader, tenantId: Id<"tenants">, number: string) {
  return ctx.db
    .query("purchaseOrders")
    .withIndex("by_company_number", (q) => q.eq("tenantId", tenantId).eq("number", orderNumber(number)))
    .unique();
}
async function recent(ctx: Reader, access: Buyer, search?: string) {
  const tenantId = access.company._id;
  const rows = await ctx.db
    .query("purchaseOrders")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .order("desc")
    .take(200);
  const exact = search && (await byNumber(ctx, tenantId, search));
  const candidates = exact ? [exact, ...rows.filter((row) => row._id !== exact._id)] : rows;
  return candidates.filter((row) => allowed(access, row));
}
async function invoiceMatch(ctx: Reader, invoice: Doc<"invoices">) {
  const read = await ctx.db
    .query("invoiceExtractions")
    .withIndex("by_company_invoice", (q) => q.eq("tenantId", invoice.tenantId).eq("invoiceId", invoice._id))
    .order("desc")
    .first();
  const result =
    read?.resultJson && (read.status === "ready" || read.status === "applied")
      ? (JSON.parse(read.resultJson) as InvoiceExtraction)
      : null;
  // A new read must not hide a previous import. A review can also have skipped all lines.
  const applied =
    read &&
    (read.status === "applied" ||
      (await ctx.db
        .query("invoiceExtractions")
        .withIndex("by_company_invoice_status", (q) =>
          q.eq("tenantId", invoice.tenantId).eq("invoiceId", invoice._id).eq("status", "applied"),
        )
        .first()));
  return {
    read: result,
    compare(order: Order) {
      const match = comparePurchase(order, result, invoice);
      if (applied && order.status !== "received") {
        match.issues.unshift("This invoice was already reviewed. Check for items added to inventory before receiving.");
      }
      return match;
    },
  };
}
async function audit(ctx: MutationCtx, access: Buyer, id: Id<"purchaseOrders">, action: string, data: object) {
  await writeAudit(ctx, {
    tenantId: access.company._id,
    actorUserId: access.user._id,
    entityTable: "purchaseOrders",
    entityId: id,
    action: "purchase." + action,
    afterJson: JSON.stringify(data),
  });
}

export const list = query({
  args: { search: v.optional(v.string()) },
  returns: v.array(summary),
  handler: async (ctx, args) => {
    const access = await buyer(ctx);
    const search = orderNumber(args.search ?? "");
    return (await recent(ctx, access, search))
      .filter((row) => !search || orderNumber([row.number, row.vendor, row.costCenter].join(" ")).includes(search))
      .map(describe);
  },
});

export const get = query({
  args: { orderId },
  returns: v.object({
    ...summary.fields,
    lines: v.array(purchaseLine),
    assets: v.array(v.object({ id: v.id("assets"), tag: v.string() })),
    invoice: v.union(v.null(), v.object({ label: v.string(), ...comparison.fields })),
    linkedInvoices: v.array(
      v.object({
        id: invoiceId,
        label: v.string(),
        amountMinor: v.union(v.number(), v.null()),
        currency: v.union(v.string(), v.null()),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const access = await buyer(ctx);
    const order = await load(ctx, access, args.orderId);
    const linkedRows = await ctx.db
      .query("invoices")
      .withIndex("by_company_and_po", (q) => q.eq("tenantId", order.tenantId).eq("purchaseOrderId", order._id))
      .take(50);
    const primaryInvoice = order.invoiceId
      ? await requireCompanyDoc(await ctx.db.get(order.invoiceId), order.tenantId, "Invoice was not found.")
      : linkedRows[0] ?? null;
    const assets = [];
    for (const id of order.lines.flatMap((l) => l.assetIds)) {
      const asset = await ctx.db.get(id);
      if (asset?.tenantId === order.tenantId) assets.push({ id, tag: asset.assetTag });
    }
    return {
      ...describe(order),
      lines: order.lines,
      assets,
      invoice: primaryInvoice
        ? { label: primaryInvoice.invoiceNumber ?? primaryInvoice.fileName, ...(await invoiceMatch(ctx, primaryInvoice)).compare(order) }
        : null,
      linkedInvoices: linkedRows.map((inv) => ({
        id: inv._id,
        label: inv.invoiceNumber ?? inv.fileName,
        amountMinor: inv.amountMinor ?? null,
        currency: inv.currency ?? null,
      })),
    };
  },
});

export const create = mutation({
  args: {
    number: v.string(),
    vendor: v.string(),
    vendorId: v.optional(v.id("vendors")),
    expectedDay: v.string(),
    costCenter: v.string(),
    currency: v.string(),
    lines: v.array(
      v.union(
        v.object({ categoryId: v.id("categories"), model: v.string(), quantity: v.number(), unitCostMinor: v.number() }),
        v.object({ stockItemId: v.id("stockItems"), quantity: v.number(), unitCostMinor: v.number() }),
      ),
    ),
  },
  returns: orderId,
  handler: async (ctx, args) => {
    const access = await buyer(ctx);
    const tenantId = access.company._id;
    const number = orderNumber(args.number);
    const resolvedVendor = await resolveVendorRef(ctx, tenantId, { vendorId: args.vendorId, vendor: args.vendor });
    const vendor = resolvedVendor.vendor ?? "";
    const costCenter = normalizeCostCenter(args.costCenter);
    const currency = args.currency.trim().toUpperCase();
    if (!number || number.length > 64 || !vendor || vendor.length > 120 || !costCenter || !isDay(args.expectedDay))
      throw itamError("BAD_REQUEST", "Check the order number, vendor, cost center and expected date.");
    if (await byNumber(ctx, tenantId, number)) throw itamError("CONFLICT", "That purchase order number is already in use.");
    if (!args.lines.length || args.lines.length > 50) throw itamError("BAD_REQUEST", "Enter 1 to 50 lines.");
    const lines: Order["lines"] = [];
    let totalMinor = 0,
      assets = 0;
    for (const line of args.lines) {
      const { quantity, unitCostMinor } = line;
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1_000_000)
        throw itamError("BAD_REQUEST", "Enter whole quantities from 1 to 1,000,000.");
      const error = validateMoney(unitCostMinor, currency);
      if (error) throw itamError("BAD_REQUEST", error);
      totalMinor += quantity * unitCostMinor;
      const base = { quantity, unitCostMinor, received: 0, assetIds: [] };
      if ("stockItemId" in line) {
        if (!access.permissions.includes("inventory.write")) throw itamError("FORBIDDEN", "Stock access required.");
        const item = await requireCompanyDoc(await ctx.db.get(line.stockItemId), tenantId, "Stock item was not found.");
        if (item.isArchived || lines.some((l) => l.stockItemId === item._id))
          throw itamError("BAD_REQUEST", "Choose each active stock item once.");
        lines.push({ ...base, name: item.name, stockItemId: item._id, sku: item.sku });
      } else {
        if (!access.permissions.includes("assets.write")) throw itamError("FORBIDDEN", "Asset access required.");
        const category = await requireCompanyDoc(await ctx.db.get(line.categoryId), tenantId, "Category was not found.");
        const name = line.model.trim();
        if (!name || name.length > 120 || category.isArchived || category.kind === "stock")
          throw itamError("BAD_REQUEST", "Enter a model and an active asset category.");
        if (lines.some((l) => l.categoryId && l.name.toLowerCase() === name.toLowerCase()))
          throw itamError("BAD_REQUEST", "Combine units of the same model on one line.");
        assets += quantity;
        lines.push({ ...base, name, categoryId: category._id });
      }
    }
    if (assets > 250 || !Number.isSafeInteger(totalMinor))
      throw itamError("BAD_REQUEST", "Split the order into smaller orders of up to 250 tagged assets.");
    const now = Date.now();
    const initialStatus = needsPoApproval(totalMinor, access.company.poApprovalThresholdMinor)
      ? ("pending_approval" as const)
      : ("ordered" as const);
    const id = await ctx.db.insert("purchaseOrders", {
      tenantId,
      number,
      vendor,
      ...(resolvedVendor.vendorId ? { vendorId: resolvedVendor.vendorId } : {}),
      costCenter,
      expectedDay: args.expectedDay,
      currency,
      totalMinor,
      lines,
      status: initialStatus,
      revision: 1,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await audit(ctx, access, id, initialStatus === "pending_approval" ? "submitted_for_approval" : "ordered", {
      number,
      vendor,
      totalMinor,
      currency,
      status: initialStatus,
    });
    return id;
  },
});

function requirePoApprover(access: Buyer) {
  if (!access.permissions.includes("admin.access") && !access.permissions.includes("reports.read")) {
    throw itamError("FORBIDDEN", "Only admins or report approvers can approve purchase orders.");
  }
}

export const approve = mutation({
  args: { orderId, revision: v.number(), note: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const access = await buyer(ctx);
    requirePoApprover(access);
    const order = await load(ctx, access, args.orderId);
    if (order.status !== "pending_approval") {
      throw itamError("BAD_REQUEST", "Only a purchase order waiting for approval can be approved.");
    }
    if (order.revision !== args.revision) {
      throw itamError("CONFLICT", "The order has changed. Reload and try again.");
    }
    const now = Date.now();
    const approvalNote = args.note?.trim().slice(0, 400) || undefined;
    await ctx.db.patch(order._id, {
      status: "ordered",
      approvedByUserId: access.user._id,
      approvedAt: now,
      ...(approvalNote ? { approvalNote } : {}),
      revision: order.revision + 1,
      updatedAt: now,
    });
    await audit(ctx, access, order._id, "approved", { number: order.number, note: approvalNote ?? null });
    return null;
  },
});

export const reject = mutation({
  args: { orderId, revision: v.number(), note: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const access = await buyer(ctx);
    requirePoApprover(access);
    const order = await load(ctx, access, args.orderId);
    if (order.status !== "pending_approval") {
      throw itamError("BAD_REQUEST", "Only a purchase order waiting for approval can be declined.");
    }
    if (order.revision !== args.revision) {
      throw itamError("CONFLICT", "The order has changed. Reload and try again.");
    }
    const approvalNote = args.note.trim().slice(0, 400);
    if (!approvalNote) {
      throw itamError("BAD_REQUEST", "Add a short reason when declining a purchase order.");
    }
    const now = Date.now();
    await ctx.db.patch(order._id, {
      status: "cancelled",
      approvedByUserId: access.user._id,
      approvedAt: now,
      approvalNote,
      revision: order.revision + 1,
      updatedAt: now,
    });
    await audit(ctx, access, order._id, "rejected", { number: order.number, note: approvalNote });
    return null;
  },
});

export const createFromRequest = mutation({
  args: {
    requestId: v.id("equipmentRequests"),
    number: v.string(),
    vendor: v.string(),
    vendorId: v.optional(v.id("vendors")),
    expectedDay: v.string(),
    costCenter: v.string(),
    currency: v.string(),
    categoryId: v.optional(v.id("categories")),
    model: v.optional(v.string()),
    stockItemId: v.optional(v.id("stockItems")),
    quantity: v.number(),
    unitCostMinor: v.number(),
  },
  returns: v.object({ orderId, status: purchaseStatus }),
  handler: async (ctx, args) => {
    const access = await buyer(ctx);
    const tenantId = access.company._id;
    const req = await requireCompanyDoc(await ctx.db.get(args.requestId), tenantId, "Hardware request was not found.");
    if (req.status !== "approved") {
      throw itamError("BAD_REQUEST", "Only an approved hardware request can be converted to a purchase order.");
    }
    if (req.purchaseOrderId) {
      throw itamError("CONFLICT", "This hardware request already has a linked purchase order.");
    }
    const number = orderNumber(args.number);
    const resolvedVendor = await resolveVendorRef(ctx, tenantId, { vendorId: args.vendorId, vendor: args.vendor });
    const vendor = resolvedVendor.vendor ?? "";
    const costCenter = normalizeCostCenter(args.costCenter);
    const currency = args.currency.trim().toUpperCase();
    if (!number || number.length > 64 || !vendor || vendor.length > 120 || !costCenter || !isDay(args.expectedDay)) {
      throw itamError("BAD_REQUEST", "Check the order number, vendor, cost center and expected date.");
    }
    if (await byNumber(ctx, tenantId, number)) {
      throw itamError("CONFLICT", "That purchase order number is already in use.");
    }
    if (!Number.isSafeInteger(args.quantity) || args.quantity < 1 || args.quantity > 250) {
      throw itamError("BAD_REQUEST", "Enter a whole quantity from 1 to 250.");
    }
    const moneyErr = validateMoney(args.unitCostMinor, currency);
    if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);

    const totalMinor = args.quantity * args.unitCostMinor;
    if (!Number.isSafeInteger(totalMinor)) {
      throw itamError("BAD_REQUEST", "Order total is too large.");
    }

    const lines: Order["lines"] = [];
    if (args.stockItemId) {
      if (!access.permissions.includes("inventory.write")) throw itamError("FORBIDDEN", "Stock access required.");
      const item = await requireCompanyDoc(await ctx.db.get(args.stockItemId), tenantId, "Stock item was not found.");
      if (item.isArchived) throw itamError("BAD_REQUEST", "Choose an active stock item.");
      lines.push({
        name: item.name,
        stockItemId: item._id,
        sku: item.sku,
        quantity: args.quantity,
        unitCostMinor: args.unitCostMinor,
        received: 0,
        assetIds: [],
      });
    } else {
      if (!access.permissions.includes("assets.write")) throw itamError("FORBIDDEN", "Asset access required.");
      const catId = args.categoryId ?? req.categoryId;
      if (!catId) throw itamError("BAD_REQUEST", "Choose an asset category for this order line.");
      const category = await requireCompanyDoc(await ctx.db.get(catId), tenantId, "Category was not found.");
      if (category.isArchived || category.kind === "stock") {
        throw itamError("BAD_REQUEST", "Choose an active asset category.");
      }
      const model = (args.model?.trim() || req.title).slice(0, 120);
      lines.push({
        name: model,
        categoryId: category._id,
        quantity: args.quantity,
        unitCostMinor: args.unitCostMinor,
        received: 0,
        assetIds: [],
      });
    }

    const now = Date.now();
    const initialStatus = needsPoApproval(totalMinor, access.company.poApprovalThresholdMinor)
      ? ("pending_approval" as const)
      : ("ordered" as const);
    const id = await ctx.db.insert("purchaseOrders", {
      tenantId,
      number,
      vendor,
      ...(resolvedVendor.vendorId ? { vendorId: resolvedVendor.vendorId } : {}),
      costCenter,
      expectedDay: args.expectedDay,
      currency,
      totalMinor,
      lines,
      status: initialStatus,
      revision: 1,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(req._id, { purchaseOrderId: id, updatedAt: now });
    await audit(ctx, access, id, "created_from_request", {
      requestId: req._id,
      number,
      vendor,
      totalMinor,
      currency,
      status: initialStatus,
    });
    return { orderId: id, status: initialStatus };
  },
});

function requireOpen(order: Order, revision: number) {
  if (order.status === "cancelled" || order.status === "received") throw itamError("BAD_REQUEST", "This order is closed.");
  if (order.revision !== revision) throw itamError("CONFLICT", "The order has changed. Review the remaining items again.");
}

export const cancel = mutation({
  args: { orderId, revision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const access = await buyer(ctx);
    const order = await load(ctx, access, args.orderId);
    requireOpen(order, args.revision);
    if ((order.status !== "ordered" && order.status !== "pending_approval") || order.invoiceId)
      throw itamError("BAD_REQUEST", "Only unreceived orders without an invoice can be cancelled.");
    await ctx.db.patch(order._id, { status: "cancelled", updatedAt: Date.now(), revision: order.revision + 1 });
    await audit(ctx, access, order._id, "cancelled", { number: order.number });
    return null;
  },
});

export const receive = mutation({
  args: {
    orderId,
    revision: v.number(),
    locationId: v.id("locations"),
    lines: v.array(
      v.object({
        quantity: v.number(),
        serials: v.array(v.string()),
        customFields: v.optional(v.array(customFieldValue)),
      }),
    ),
  },
  returns: v.object({ status: purchaseStatus, tags: v.array(v.string()) }),
  handler: async (ctx, args) => {
    const access = await buyer(ctx);
    const order = await load(ctx, access, args.orderId);
    requireOpen(order, args.revision);
    if (order.status === "pending_approval") {
      throw itamError("BAD_REQUEST", "Approve this purchase order before receiving deliveries.");
    }
    const { tenantId, lines } = order;
    if (args.lines.length !== lines.length) throw itamError("BAD_REQUEST", "Check the delivery lines.");
    let count = 0,
      units = 0;
    for (const [i, line] of lines.entries()) {
      const { quantity, serials } = args.lines[i]!;
      if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > line.quantity - line.received)
        throw itamError("BAD_REQUEST", `Check the remaining quantity for ${line.name}.`);
      if (serials.length !== (line.categoryId ? quantity : 0))
        throw itamError("BAD_REQUEST", "Enter one serial per tagged asset.");
      count += serials.length;
      units += quantity;
    }
    if (!units || count > DELIVERY_ASSET_LIMIT)
      throw itamError("BAD_REQUEST", `Receive at least one item and up to ${DELIVERY_ASSET_LIMIT} tagged assets at a time.`);
    const tags = count ? await nextFreeAssetTags(ctx, tenantId, order.number, count) : [];
    if (tags.length !== count) throw itamError("CONFLICT", "Could not allocate asset tags for this order.");
    const now = Date.now();
    let index = 0;
    for (const [i, line] of lines.entries()) {
      const { quantity, serials, customFields } = args.lines[i]!;
      if (!quantity) continue;
      if (line.categoryId) {
        for (const raw of serials) {
          const serial = normalizeSerial(raw);
          if (!serial || raw.trim().length > 80) throw itamError("BAD_REQUEST", "Each device needs a valid serial number.");
          if (
            await ctx.db
              .query("assetSerials")
              .withIndex("by_company_and_serial", (q) => q.eq("tenantId", tenantId).eq("serialNormalized", serial))
              .first()
          )
            throw itamError("CONFLICT", `Serial ${raw.trim()} is already recorded.`);
          const { assetId } = await createAssetAs(ctx, access, {
            assetTag: tags[index++]!,
            categoryId: line.categoryId,
            name: line.name,
            model: line.name,
            locationId: args.locationId,
            status: "in_stock",
            condition: "new",
            vendor: order.vendor,
            costCenter: order.costCenter,
            purchaseDate: Math.floor(now / 86400000) * 86400000,
            purchaseCostMinor: line.unitCostMinor,
            purchaseCurrency: order.currency,
            serials: [{ serialRaw: raw.trim(), isPrimary: true }],
            customFields: customFields ?? [],
          });
          line.assetIds.push(assetId);
          if (order.invoiceId) await ensureLink(ctx, access, order.invoiceId, assetId, order._id);
        }
      } else if (line.stockItemId) {
        const { movementId } = await applyStockMovement(ctx, {
          tenantId,
          actorUserId: access.user._id,
          stockItemId: line.stockItemId,
          movementType: "receipt",
          quantity,
          toLocationId: args.locationId,
          scope: access.scope,
          reason: `Purchase order ${order.number}`,
        });
        await ctx.db.patch(movementId, { purchaseOrderId: order._id });
        if (order.invoiceId) await ensureStockLink(ctx, access, order.invoiceId, line.stockItemId, order._id);
      }
      line.received += quantity;
    }
    const status = lines.every((l) => l.received === l.quantity) ? ("received" as const) : ("partial" as const);
    await ctx.db.patch(order._id, { lines, status, revision: order.revision + 1, updatedAt: now });
    await audit(ctx, access, order._id, "received", {
      number: order.number,
      status,
      locationId: args.locationId,
      quantities: args.lines.map((l) => l.quantity),
      tags,
    });
    return { status, tags };
  },
});

// A read suggests a PO. Staff confirm it even on an exact match. AI never posts inventory.
// Supports split invoices: non-cancelled POs remain selectable even when another invoice is already linked.
export const forInvoice = query({
  args: { invoiceId, search: v.optional(v.string()) },
  returns: v.array(v.object({ ...summary.fields, ...comparison.fields, linkedInvoiceCount: v.number() })),
  handler: async (ctx, args) => {
    const access = await buyer(ctx);
    const invoice = await requireCompanyDoc(await ctx.db.get(args.invoiceId), access.company._id, "Invoice was not found.");
    const { read, compare } = await invoiceMatch(ctx, invoice);
    const needle = orderNumber(args.search ?? "");
    const linked = invoice.purchaseOrderId ? await ctx.db.get(invoice.purchaseOrderId) : null;
    const orders = invoice.purchaseOrderId
      ? linked && linked.tenantId === access.company._id && allowed(access, linked)
        ? [linked]
        : []
      : (await recent(ctx, access, needle || read?.purchaseOrderNumber || undefined)).filter(
          (o) =>
            o.status !== "cancelled" &&
            (!needle || o.number.includes(needle) || orderNumber(o.vendor).includes(needle)),
        );
    const top = orders
      .map((order) => ({ order, rank: order.number === needle ? 2 : Number(suggestPurchase(order, read, invoice)) }))
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 30);
    const out = [];
    for (const { order } of top) {
      const siblingLinks = await ctx.db
        .query("invoices")
        .withIndex("by_company_and_po", (q) => q.eq("tenantId", access.company._id).eq("purchaseOrderId", order._id))
        .take(50);
      out.push({ ...describe(order), ...compare(order), linkedInvoiceCount: siblingLinks.length });
    }
    return out;
  },
});

export const setInvoice = mutation({
  args: { orderId, invoiceId, unlink: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const access = await buyer(ctx);
    const order = await load(ctx, access, args.orderId);
    const { tenantId } = order;
    const invoice = await requireCompanyDoc(await ctx.db.get(args.invoiceId), tenantId, "Invoice was not found.");
    if (order.status === "cancelled") throw itamError("BAD_REQUEST", "This order is cancelled.");
    if (
      args.unlink
        ? invoice.purchaseOrderId !== order._id
        : !!invoice.purchaseOrderId
    )
      throw itamError("CONFLICT", "The invoice or order link has changed.");
    // Remove only links created by this PO. Preserve any older manual links.
    for (const line of order.lines) {
      if (line.stockItemId && line.received) {
        const id = line.stockItemId;
        if (!args.unlink) await ensureStockLink(ctx, access, invoice._id, id, order._id);
        else {
          const link = await ctx.db
            .query("invoiceStockLinks")
            .withIndex("by_company_invoice_stock", (q) =>
              q.eq("tenantId", tenantId).eq("invoiceId", invoice._id).eq("stockItemId", id),
            )
            .unique();
          if (link?.purchaseOrderId === order._id) await ctx.db.delete(link._id);
        }
      }
      for (const id of line.assetIds) {
        if (!args.unlink) {
          const asset = await ctx.db.get(id);
          if (asset?.tenantId === tenantId) await ensureLink(ctx, access, invoice._id, id, order._id);
        } else {
          const link = await ctx.db
            .query("invoiceAssetLinks")
            .withIndex("by_company_invoice_asset", (q) =>
              q.eq("tenantId", tenantId).eq("invoiceId", invoice._id).eq("assetId", id),
            )
            .unique();
          if (link?.purchaseOrderId === order._id) await ctx.db.delete(link._id);
        }
      }
    }
    await ctx.db.patch(invoice._id, { purchaseOrderId: args.unlink ? undefined : order._id });
    let nextPrimaryInvoiceId = order.invoiceId;
    if (!args.unlink) {
      nextPrimaryInvoiceId = order.invoiceId ?? invoice._id;
    } else if (order.invoiceId === invoice._id) {
      const remaining = await ctx.db
        .query("invoices")
        .withIndex("by_company_and_po", (q) => q.eq("tenantId", tenantId).eq("purchaseOrderId", order._id))
        .take(5);
      nextPrimaryInvoiceId = remaining.find((r) => r._id !== invoice._id)?._id;
    }
    await ctx.db.patch(order._id, {
      invoiceId: nextPrimaryInvoiceId,
      updatedAt: Date.now(),
      revision: order.revision + 1,
    });
    await audit(ctx, access, order._id, args.unlink ? "invoice_unlinked" : "invoice_linked", { invoiceId: invoice._id });
    return null;
  },
});
