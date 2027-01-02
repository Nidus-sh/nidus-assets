/**
 * Unified shipments: outbound deployments, vendor RMA shipments, and inbound returns (Wave 2D).
 */
import {
  SHIPMENT_ADDRESS_MAX,
  SHIPMENT_CARRIER_LABELS,
  SHIPMENT_DIRECTION_LABELS,
  SHIPMENT_MAX_ASSETS,
  SHIPMENT_NOTES_MAX,
  SHIPMENT_STATUS_LABELS,
  SHIPMENT_TRACKING_MAX,
  carrierTrackingUrl,
  cleanCustomTrackingUrl,
  isShipmentOpen,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { inScope, requireScoped, type LocationScope } from "./lib/locationScope";
import { shipmentCarrier, shipmentDirection, shipmentStatus } from "./validators";

type Reader = QueryCtx | MutationCtx;

const LIST_CAP = 300;

function cleanText(raw: string | undefined, max: number) {
  const s = raw?.trim();
  return s ? s.slice(0, max) : undefined;
}

async function shipmentInScope(
  ctx: Reader,
  tenantId: Id<"tenants">,
  scope: LocationScope,
  row: Doc<"shipments">,
): Promise<boolean> {
  if (scope.all) return true;
  if (row.assetIds.length === 0) return false;
  for (const assetId of row.assetIds) {
    const asset = await ctx.db.get(assetId);
    if (!asset || asset.tenantId !== tenantId || !inScope(scope, asset.locationId)) {
      return false;
    }
  }
  return true;
}

export const list = query({
  args: {
    direction: v.optional(shipmentDirection),
    status: v.optional(shipmentStatus),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const rows = args.status
      ? await ctx.db
          .query("shipments")
          .withIndex("by_company_status", (q) => q.eq("tenantId", tenantId).eq("status", args.status!))
          .order("desc")
          .take(LIST_CAP)
      : await ctx.db
          .query("shipments")
          .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
          .order("desc")
          .take(LIST_CAP);

    const shipments = [];
    let open = 0;
    let inTransit = 0;
    let delivered = 0;
    let exception = 0;

    for (const row of rows) {
      if (args.direction && row.direction !== args.direction) continue;
      if (!(await shipmentInScope(ctx, tenantId, access.scope, row))) continue;

      const assetTags: string[] = [];
      for (const assetId of row.assetIds) {
        const asset = await ctx.db.get(assetId);
        if (asset && asset.tenantId === tenantId) assetTags.push(asset.assetTag);
      }
      const vendor = row.vendorId ? await ctx.db.get(row.vendorId) : null;
      const rma = row.rmaId ? await ctx.db.get(row.rmaId) : null;

      if (isShipmentOpen(row.status)) open += 1;
      if (row.status === "shipped" || row.status === "in_transit") inTransit += 1;
      if (row.status === "delivered") delivered += 1;
      if (row.status === "exception") exception += 1;

      shipments.push({
        id: row._id,
        direction: row.direction,
        directionLabel: SHIPMENT_DIRECTION_LABELS[row.direction],
        status: row.status,
        statusLabel: SHIPMENT_STATUS_LABELS[row.status],
        isOpen: isShipmentOpen(row.status),
        carrier: row.carrier,
        carrierLabel: SHIPMENT_CARRIER_LABELS[row.carrier],
        trackingNumber: row.trackingNumber ?? null,
        trackingUrl: row.trackingUrl ?? null,
        resolvedTrackingUrl: carrierTrackingUrl(row.carrier, row.trackingNumber, row.trackingUrl),
        recipientName: row.recipientName,
        recipientEmail: row.recipientEmail ?? null,
        recipientAddress: row.recipientAddress ?? null,
        vendorId: vendor && vendor.tenantId === tenantId ? vendor._id : null,
        vendorName: vendor && vendor.tenantId === tenantId ? vendor.name : null,
        rmaId: rma && rma.tenantId === tenantId ? rma._id : null,
        rmaNumber: rma && rma.tenantId === tenantId ? (rma.rmaNumber ?? null) : null,
        assetCount: row.assetIds.length,
        assetTags,
        stockLineCount: row.stockLines.length,
        notes: row.notes ?? null,
        shippedAt: row.shippedAt ?? null,
        deliveredAt: row.deliveredAt ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      });
    }

    return {
      shipments,
      summary: { total: shipments.length, open, inTransit, delivered, exception },
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

export const get = query({
  args: { shipmentId: v.id("shipments") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.shipmentId), tenantId, "Shipment was not found.");
    if (!(await shipmentInScope(ctx, tenantId, access.scope, row))) {
      throw itamError("NOT_FOUND", "Shipment was not found.");
    }

    const assets = [];
    for (const assetId of row.assetIds) {
      const asset = await ctx.db.get(assetId);
      if (asset && asset.tenantId === tenantId) {
        assets.push({
          id: asset._id,
          assetTag: asset.assetTag,
          name: asset.name,
          status: asset.status,
        });
      }
    }

    const stockLines = [];
    for (const line of row.stockLines) {
      const item = await ctx.db.get(line.stockItemId);
      if (item && item.tenantId === tenantId) {
        stockLines.push({
          stockItemId: item._id,
          sku: item.sku,
          name: item.name,
          unit: item.unit,
          quantity: line.quantity,
        });
      }
    }

    const vendor = row.vendorId ? await ctx.db.get(row.vendorId) : null;
    const rma = row.rmaId ? await ctx.db.get(row.rmaId) : null;
    const creator = await ctx.db.get(row.createdByUserId);

    return {
      shipment: {
        id: row._id,
        direction: row.direction,
        directionLabel: SHIPMENT_DIRECTION_LABELS[row.direction],
        status: row.status,
        statusLabel: SHIPMENT_STATUS_LABELS[row.status],
        isOpen: isShipmentOpen(row.status),
        carrier: row.carrier,
        carrierLabel: SHIPMENT_CARRIER_LABELS[row.carrier],
        trackingNumber: row.trackingNumber ?? null,
        trackingUrl: row.trackingUrl ?? null,
        resolvedTrackingUrl: carrierTrackingUrl(row.carrier, row.trackingNumber, row.trackingUrl),
        recipientName: row.recipientName,
        recipientEmail: row.recipientEmail ?? null,
        recipientAddress: row.recipientAddress ?? null,
        recipientUserId: row.recipientUserId ?? null,
        recipientPersonId: row.recipientPersonId ?? null,
        vendorId: vendor && vendor.tenantId === tenantId ? vendor._id : null,
        vendorName: vendor && vendor.tenantId === tenantId ? vendor.name : null,
        rmaId: rma && rma.tenantId === tenantId ? rma._id : null,
        rmaNumber: rma && rma.tenantId === tenantId ? (rma.rmaNumber ?? null) : null,
        lifecycleChecklistId: row.lifecycleChecklistId ?? null,
        notes: row.notes ?? null,
        shippedAt: row.shippedAt ?? null,
        deliveredAt: row.deliveredAt ?? null,
        createdByName: creator && creator.tenantId === tenantId ? creator.displayName : null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      },
      assets,
      stockLines,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

export const create = mutation({
  args: {
    direction: shipmentDirection,
    status: v.optional(v.union(v.literal("draft"), v.literal("packed"), v.literal("shipped"))),
    carrier: shipmentCarrier,
    trackingNumber: v.optional(v.string()),
    trackingUrl: v.optional(v.string()),
    recipientName: v.optional(v.string()),
    recipientEmail: v.optional(v.string()),
    recipientAddress: v.optional(v.string()),
    recipientUserId: v.optional(v.id("users")),
    recipientPersonId: v.optional(v.id("directoryPeople")),
    vendorId: v.optional(v.id("vendors")),
    rmaId: v.optional(v.id("rmaClaims")),
    lifecycleChecklistId: v.optional(v.id("lifecycleChecklists")),
    assetIds: v.array(v.id("assets")),
    stockLines: v.optional(v.array(v.object({ stockItemId: v.id("stockItems"), quantity: v.number() }))),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;

    if (args.trackingUrl?.trim() && !cleanCustomTrackingUrl(args.trackingUrl)) {
      throw itamError("BAD_REQUEST", "Custom tracking URL must start with https://.");
    }
    const trackingUrl = cleanCustomTrackingUrl(args.trackingUrl);
    const trackingNumber = cleanText(args.trackingNumber, SHIPMENT_TRACKING_MAX);
    const recipientAddress = cleanText(args.recipientAddress, SHIPMENT_ADDRESS_MAX);
    const notes = cleanText(args.notes, SHIPMENT_NOTES_MAX);

    let recipientName = cleanText(args.recipientName, 140);
    let recipientEmail = cleanText(args.recipientEmail, 160);
    let recipientUserId: Id<"users"> | undefined;
    let recipientPersonId: Id<"directoryPeople"> | undefined;
    let vendorId: Id<"vendors"> | undefined;

    if (args.recipientUserId) {
      const user = await requireCompanyDoc(await ctx.db.get(args.recipientUserId), tenantId, "Recipient user was not found.");
      recipientUserId = user._id;
      recipientName = recipientName ?? user.displayName;
      recipientEmail = recipientEmail ?? user.email;
    }
    if (args.recipientPersonId) {
      const person = await requireCompanyDoc(
        await ctx.db.get(args.recipientPersonId),
        tenantId,
        "Recipient directory person was not found.",
      );
      recipientPersonId = person._id;
      recipientName = recipientName ?? person.displayName;
      recipientEmail = recipientEmail ?? person.mail;
    }
    if (args.vendorId) {
      const vendor = await requireCompanyDoc(await ctx.db.get(args.vendorId), tenantId, "Vendor was not found.");
      vendorId = vendor._id;
      recipientName = recipientName ?? vendor.name;
      recipientEmail = recipientEmail ?? vendor.supportEmail;
    }
    if (!recipientName) {
      throw itamError("BAD_REQUEST", "Enter a recipient name or choose a person or vendor.");
    }

    let rmaId: Id<"rmaClaims"> | undefined;
    if (args.rmaId) {
      const rma = await requireCompanyDoc(await ctx.db.get(args.rmaId), tenantId, "RMA claim was not found.");
      rmaId = rma._id;
    }
    let lifecycleChecklistId: Id<"lifecycleChecklists"> | undefined;
    if (args.lifecycleChecklistId) {
      const checklist = await requireCompanyDoc(
        await ctx.db.get(args.lifecycleChecklistId),
        tenantId,
        "Lifecycle checklist was not found.",
      );
      lifecycleChecklistId = checklist._id;
    }

    const uniqueAssetIds = [...new Set(args.assetIds)];
    if (uniqueAssetIds.length > SHIPMENT_MAX_ASSETS) {
      throw itamError("BAD_REQUEST", `Include at most ${SHIPMENT_MAX_ASSETS} tagged assets per shipment.`);
    }
    if (!access.scope.all && uniqueAssetIds.length === 0) {
      throw itamError("BAD_REQUEST", "Include at least one asset in your location scope.");
    }
    for (const assetId of uniqueAssetIds) {
      const asset = await requireCompanyDoc(await ctx.db.get(assetId), tenantId, "Asset was not found.");
      if (!inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Asset was not found.");
      }
    }

    const stockLines: Array<{ stockItemId: Id<"stockItems">; quantity: number }> = [];
    for (const line of args.stockLines ?? []) {
      if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 10_000) {
        throw itamError("BAD_REQUEST", "Stock line quantities must be whole numbers of at least 1.");
      }
      const item = await requireCompanyDoc(await ctx.db.get(line.stockItemId), tenantId, "Stock item was not found.");
      if (item.isArchived) throw itamError("BAD_REQUEST", "Choose active stock items.");
      stockLines.push({ stockItemId: item._id, quantity: line.quantity });
    }

    const now = Date.now();
    const status = args.status ?? "draft";
    const shipmentId = await ctx.db.insert("shipments", {
      tenantId,
      direction: args.direction,
      status,
      carrier: args.carrier,
      ...(trackingNumber ? { trackingNumber } : {}),
      ...(trackingUrl ? { trackingUrl } : {}),
      recipientName,
      ...(recipientEmail ? { recipientEmail } : {}),
      ...(recipientAddress ? { recipientAddress } : {}),
      ...(recipientUserId ? { recipientUserId } : {}),
      ...(recipientPersonId ? { recipientPersonId } : {}),
      ...(vendorId ? { vendorId } : {}),
      ...(rmaId ? { rmaId } : {}),
      ...(lifecycleChecklistId ? { lifecycleChecklistId } : {}),
      assetIds: uniqueAssetIds,
      stockLines,
      ...(notes ? { notes } : {}),
      ...(status === "shipped" ? { shippedAt: now } : {}),
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "shipment.created",
      entityTable: "shipments",
      entityId: shipmentId,
      afterJson: JSON.stringify({
        direction: args.direction,
        status,
        carrier: args.carrier,
        recipientName,
        assetCount: uniqueAssetIds.length,
      }),
    });

    return { shipmentId };
  },
});

export const updateStatus = mutation({
  args: {
    shipmentId: v.id("shipments"),
    status: shipmentStatus,
    carrier: v.optional(shipmentCarrier),
    trackingNumber: v.optional(v.string()),
    trackingUrl: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.shipmentId), tenantId, "Shipment was not found.");
    if (!(await shipmentInScope(ctx, tenantId, access.scope, row))) {
      throw itamError("NOT_FOUND", "Shipment was not found.");
    }
    if (args.trackingUrl !== undefined && args.trackingUrl.trim() && !cleanCustomTrackingUrl(args.trackingUrl)) {
      throw itamError("BAD_REQUEST", "Custom tracking URL must start with https://.");
    }

    const now = Date.now();
    const patch: Partial<Doc<"shipments">> = {
      status: args.status,
      updatedAt: now,
    };
    if (args.carrier !== undefined) patch.carrier = args.carrier;
    if (args.trackingNumber !== undefined) patch.trackingNumber = cleanText(args.trackingNumber, SHIPMENT_TRACKING_MAX);
    if (args.trackingUrl !== undefined) patch.trackingUrl = cleanCustomTrackingUrl(args.trackingUrl);
    if (args.notes !== undefined) patch.notes = cleanText(args.notes, SHIPMENT_NOTES_MAX);
    if ((args.status === "shipped" || args.status === "in_transit") && !row.shippedAt) {
      patch.shippedAt = now;
    }
    if (args.status === "delivered" && !row.deliveredAt) {
      patch.shippedAt = row.shippedAt ?? now;
      patch.deliveredAt = now;
    }

    await ctx.db.patch(row._id, patch);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "shipment.updated",
      entityTable: "shipments",
      entityId: row._id,
      beforeJson: JSON.stringify({ status: row.status }),
      afterJson: JSON.stringify({ status: args.status, trackingNumber: patch.trackingNumber ?? row.trackingNumber ?? null }),
    });
    return { ok: true };
  },
});

export const remove = mutation({
  args: { shipmentId: v.id("shipments") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.shipmentId), tenantId, "Shipment was not found.");
    if (!(await shipmentInScope(ctx, tenantId, access.scope, row))) {
      throw itamError("NOT_FOUND", "Shipment was not found.");
    }
    if (row.status !== "draft" && row.status !== "cancelled") {
      throw itamError("BAD_REQUEST", "Only draft or cancelled shipments can be deleted.");
    }
    await ctx.db.delete(row._id);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "shipment.deleted",
      entityTable: "shipments",
      entityId: row._id,
      beforeJson: JSON.stringify({ recipientName: row.recipientName, status: row.status }),
    });
    return { ok: true };
  },
});
