/**
 * Hardware RMA (Return Merchandise Authorization) tracking under the
 * `maintenance` module.
 *
 * Tracks warranty repairs, advance replacements, depot repairs, and vendor
 * refunds/credits from request through approval, outbound shipment, vendor
 * receipt, return shipment, and closeout (including optional primary serial
 * swap when the vendor sends a replacement unit).
 *
 * Read needs `assets.read`; changes need `assets.write`. Every RMA is scoped
 * to its asset's location (`scopedAsset` / `inScope`).
 */
import {
  NOTES_MAX,
  VENDOR_NAME_MAX,
  assetSearchText,
  isDay,
  isRmaOpen,
  isRmaOverdue,
  normalizeSerial,
  type RmaStatus,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { hasFeature, requireFeature } from "./lib/features";
import { inScope } from "./lib/locationScope";
import { resolveVendorRef } from "./lib/vendorMatch";
import { cleanText, held, scopedAsset } from "./maintenance";
import { rmaKind, rmaStatus } from "./validators";

type Reader = QueryCtx | MutationCtx;

const LIST_CAP = 500;

function today() {
  return new Date().toISOString().slice(0, 10);
}

function cleanMoney(costMinor: number | undefined, creditMinor: number | undefined, currency: string | undefined) {
  if (costMinor === undefined && creditMinor === undefined) {
    return { costMinor: undefined, creditMinor: undefined, currency: undefined };
  }
  for (const [label, amount] of [
    ["Cost", costMinor],
    ["Credit", creditMinor],
  ] as const) {
    if (amount !== undefined && (!Number.isInteger(amount) || amount < 0)) {
      throw itamError("BAD_REQUEST", `${label} must be zero or more.`);
    }
  }
  const code = currency?.trim().toUpperCase();
  if (!code || !/^[A-Z]{3}$/.test(code)) {
    throw itamError("BAD_REQUEST", "Choose a currency for the cost or credit amount.");
  }
  return { costMinor, creditMinor, currency: code };
}

function cleanDay(value: string | undefined, label: string) {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (!isDay(trimmed)) throw itamError("BAD_REQUEST", `${label} must be a date (YYYY-MM-DD).`);
  return trimmed;
}

async function primarySerialFor(ctx: Reader, assetId: Id<"assets">) {
  const serials = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .take(12);
  const primary = serials.find((s) => s.isPrimary) ?? serials[0];
  return primary?.serialRaw ?? null;
}

async function loadRma(ctx: Reader, tenantId: Id<"tenants">, rmaId: Id<"rmaClaims">) {
  const row = await ctx.db.get(rmaId);
  if (!row || row.tenantId !== tenantId) throw itamError("NOT_FOUND", "RMA was not found.");
  return row;
}

async function validateContract(ctx: Reader, tenantId: Id<"tenants">, contractId: Id<"contracts"> | undefined) {
  if (!contractId) return undefined;
  const contract = await ctx.db.get(contractId);
  if (!contract || contract.tenantId !== tenantId) {
    throw itamError("NOT_FOUND", "Contract was not found.");
  }
  return contract._id;
}

function presentSummary(row: Doc<"rmaClaims">, asset: Doc<"assets">, day: string) {
  return {
    id: row._id,
    assetId: row.assetId,
    assetTag: asset.assetTag,
    assetName: asset.name,
    vendorId: row.vendorId ?? null,
    vendorName: row.vendorName,
    contractId: row.contractId ?? null,
    rmaNumber: row.rmaNumber ?? null,
    status: row.status,
    kind: row.kind,
    reason: row.reason,
    warrantyCovered: row.warrantyCovered,
    originalSerial: row.originalSerial ?? null,
    replacementSerial: row.replacementSerial ?? null,
    replacementSerialApplied: row.replacementSerialApplied ?? false,
    outboundCarrier: row.outboundCarrier ?? null,
    outboundTracking: row.outboundTracking ?? null,
    shippedDay: row.shippedDay ?? null,
    returnCarrier: row.returnCarrier ?? null,
    returnTracking: row.returnTracking ?? null,
    expectedReturnDay: row.expectedReturnDay ?? null,
    receivedBackDay: row.receivedBackDay ?? null,
    overdue: isRmaOverdue(row, day),
    costMinor: row.costMinor ?? null,
    creditMinor: row.creditMinor ?? null,
    currency: row.currency ?? null,
    resolution: row.resolution ?? null,
    setInRepair: row.previousAssetStatus !== undefined,
    openedAt: row.openedAt,
    closedAt: row.closedAt ?? null,
  };
}

/** Company-wide RMAs within the caller's location scope (for `/repairs` and mobile). */
export const overview = query({
  args: { includeClosed: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.read");
    const tenantId = access.company._id;
    const day = today();
    const rows = await ctx.db
      .query("rmaClaims")
      .withIndex("by_company_and_opened", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(LIST_CAP);

    const open = [];
    const recentClosed = [];
    for (const row of rows) {
      const asset = await ctx.db.get(row.assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) continue;
      const item = presentSummary(row, asset, day);
      if (isRmaOpen(row.status)) {
        open.push(item);
      } else if (args.includeClosed !== false && recentClosed.length < 100) {
        recentClosed.push(item);
      }
    }
    return {
      open,
      recentClosed,
      overdueCount: open.filter((row) => row.overdue).length,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

/** RMAs for one asset, plus warranty & covering-contract hints for starting a new RMA. */
export const forAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.read");
    const tenantId = access.company._id;
    const asset = await scopedAsset(ctx, tenantId, access.scope, args.assetId);
    const day = today();
    const rows = await ctx.db
      .query("rmaClaims")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .order("desc")
      .take(100);
    const rmas = rows.filter((r) => r.tenantId === tenantId).map((r) => presentSummary(r, asset, day));

    const contracts = [];
    if (hasFeature(access.modules, "contracts")) {
      const links = await ctx.db
        .query("contractAssets")
        .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id))
        .take(50);
      for (const link of links) {
        const contract = await ctx.db.get(link.contractId);
        if (contract && contract.tenantId === tenantId && !contract.isArchived) {
          contracts.push({
            id: contract._id,
            name: contract.name,
            vendor: contract.vendor ?? null,
            vendorId: contract.vendorId ?? null,
            kind: contract.kind,
            endDay: contract.endDay ?? null,
          });
        }
      }
    }

    const warrantyActive = asset.warrantyExpiresAt !== undefined && asset.warrantyExpiresAt > Date.now();
    return {
      rmas,
      assetContext: {
        assetId: asset._id,
        assetTag: asset.assetTag,
        assetName: asset.name,
        vendor: asset.vendor ?? null,
        vendorId: asset.vendorId ?? null,
        make: asset.make ?? null,
        serial: await primarySerialFor(ctx, asset._id),
        warrantyExpiresAt: asset.warrantyExpiresAt ?? null,
        warrantyCoverage: asset.warrantyCoverage ?? null,
        warrantyActive,
        assetHeld: held(asset),
        isRetired: asset.status === "retired",
      },
      contracts,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

/** Full detail for one RMA claim. */
export const get = query({
  args: { rmaId: v.id("rmaClaims") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.read");
    const tenantId = access.company._id;
    const row = await loadRma(ctx, tenantId, args.rmaId);
    const asset = await scopedAsset(ctx, tenantId, access.scope, row.assetId);
    const day = today();

    const [opener, closer, vendorDoc, contractDoc, currentSerial] = await Promise.all([
      ctx.db.get(row.openedByUserId),
      row.closedByUserId ? ctx.db.get(row.closedByUserId) : Promise.resolve(null),
      row.vendorId ? ctx.db.get(row.vendorId) : Promise.resolve(null),
      row.contractId && hasFeature(access.modules, "contracts") ? ctx.db.get(row.contractId) : Promise.resolve(null),
      primarySerialFor(ctx, asset._id),
    ]);

    return {
      rma: {
        ...presentSummary(row, asset, day),
        issueNotes: row.issueNotes ?? null,
        maintenanceRecordId: row.maintenanceRecordId ?? null,
        openedByName: opener && opener.tenantId === tenantId ? opener.displayName : null,
        closedByName: closer && closer.tenantId === tenantId ? closer.displayName : null,
        approvedAt: row.approvedAt ?? null,
        shippedAt: row.shippedAt ?? null,
        vendorReceivedAt: row.vendorReceivedAt ?? null,
        returnShippedAt: row.returnShippedAt ?? null,
        updatedAt: row.updatedAt,
      },
      asset: {
        id: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        status: asset.status,
        make: asset.make ?? null,
        model: asset.model ?? null,
        currentSerial,
        warrantyExpiresAt: asset.warrantyExpiresAt ?? null,
        warrantyCoverage: asset.warrantyCoverage ?? null,
        held: held(asset),
      },
      vendor:
        vendorDoc && vendorDoc.tenantId === tenantId
          ? {
              id: vendorDoc._id,
              name: vendorDoc.name,
              supportUrl: vendorDoc.supportUrl ?? null,
              supportEmail: vendorDoc.supportEmail ?? null,
              supportPhone: vendorDoc.supportPhone ?? null,
              rmaPortalUrl: vendorDoc.rmaPortalUrl ?? null,
              rmaInstructions: vendorDoc.rmaInstructions ?? null,
              accountNumber: vendorDoc.accountNumber ?? null,
            }
          : null,
      contract:
        contractDoc && contractDoc.tenantId === tenantId
          ? {
              id: contractDoc._id,
              name: contractDoc.name,
              kind: contractDoc.kind,
              reference: contractDoc.reference ?? null,
              endDay: contractDoc.endDay ?? null,
            }
          : null,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

export const open = mutation({
  args: {
    assetId: v.id("assets"),
    vendorId: v.optional(v.id("vendors")),
    vendorName: v.optional(v.string()),
    contractId: v.optional(v.id("contracts")),
    maintenanceRecordId: v.optional(v.id("maintenanceRecords")),
    kind: rmaKind,
    rmaNumber: v.optional(v.string()),
    reason: v.string(),
    issueNotes: v.optional(v.string()),
    warrantyCovered: v.boolean(),
    expectedReturnDay: v.optional(v.string()),
    outboundCarrier: v.optional(v.string()),
    outboundTracking: v.optional(v.string()),
    markInRepair: v.boolean(),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.write");
    const tenantId = access.company._id;
    const asset = await scopedAsset(ctx, tenantId, access.scope, args.assetId);
    if (asset.status === "retired") throw itamError("BAD_REQUEST", "This asset is retired.");

    const reason = cleanText(args.reason, 180);
    if (!reason) throw itamError("BAD_REQUEST", "Say why the asset is being returned.");

    const resolvedVendor = await resolveVendorRef(ctx, tenantId, {
      vendorId: args.vendorId,
      vendor: args.vendorName,
    });
    if (!resolvedVendor.vendor) {
      throw itamError("BAD_REQUEST", "Choose or enter the vendor handling this RMA.");
    }

    const contractId = await validateContract(ctx, tenantId, args.contractId);
    let maintenanceRecordId: Id<"maintenanceRecords"> | undefined;
    if (args.maintenanceRecordId) {
      const rec = await ctx.db.get(args.maintenanceRecordId);
      if (!rec || rec.tenantId !== tenantId || rec.assetId !== asset._id) {
        throw itamError("NOT_FOUND", "Repair record was not found for this asset.");
      }
      maintenanceRecordId = rec._id;
    }

    const expectedReturnDay = cleanDay(args.expectedReturnDay, "Expected return date");

    let previousAssetStatus: string | undefined;
    if (args.markInRepair) {
      if (held(asset)) {
        throw itamError("BAD_REQUEST", "Return the asset before marking it in repair, or leave its status as it is.");
      }
      if (asset.status !== "in_repair") previousAssetStatus = asset.status;
    }

    const originalSerial = (await primarySerialFor(ctx, asset._id)) ?? undefined;
    const rmaNumber = cleanText(args.rmaNumber, 120);
    const initialStatus: RmaStatus = rmaNumber ? "approved" : "requested";
    const now = Date.now();

    const rmaId = await ctx.db.insert("rmaClaims", {
      tenantId,
      assetId: asset._id,
      ...(resolvedVendor.vendorId ? { vendorId: resolvedVendor.vendorId } : {}),
      vendorName: resolvedVendor.vendor.slice(0, VENDOR_NAME_MAX),
      ...(contractId ? { contractId } : {}),
      ...(maintenanceRecordId ? { maintenanceRecordId } : {}),
      ...(rmaNumber ? { rmaNumber, approvedAt: now } : {}),
      status: initialStatus,
      kind: args.kind,
      reason,
      issueNotes: args.issueNotes?.trim() ? args.issueNotes.trim().slice(0, NOTES_MAX) : undefined,
      warrantyCovered: args.warrantyCovered,
      ...(originalSerial ? { originalSerial } : {}),
      outboundCarrier: cleanText(args.outboundCarrier, 80),
      outboundTracking: cleanText(args.outboundTracking, 120),
      ...(expectedReturnDay ? { expectedReturnDay } : {}),
      ...(previousAssetStatus ? { previousAssetStatus } : {}),
      openedAt: now,
      openedByUserId: access.user._id,
      updatedAt: now,
    });

    if (previousAssetStatus) {
      await ctx.db.patch(asset._id, { status: "in_repair", updatedAt: now });
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "rma.opened",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({
        rmaId,
        vendorName: resolvedVendor.vendor,
        kind: args.kind,
        status: initialStatus,
        rmaNumber: rmaNumber ?? null,
        assetStatus: previousAssetStatus ? "in_repair" : asset.status,
      }),
    });
    return { rmaId };
  },
});

export const update = mutation({
  args: {
    rmaId: v.id("rmaClaims"),
    vendorId: v.optional(v.id("vendors")),
    vendorName: v.optional(v.string()),
    contractId: v.optional(v.union(v.id("contracts"), v.null())),
    kind: v.optional(rmaKind),
    status: v.optional(rmaStatus),
    rmaNumber: v.optional(v.string()),
    reason: v.optional(v.string()),
    issueNotes: v.optional(v.string()),
    warrantyCovered: v.optional(v.boolean()),
    outboundCarrier: v.optional(v.string()),
    outboundTracking: v.optional(v.string()),
    shippedDay: v.optional(v.string()),
    returnCarrier: v.optional(v.string()),
    returnTracking: v.optional(v.string()),
    expectedReturnDay: v.optional(v.string()),
    replacementSerial: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.write");
    const tenantId = access.company._id;
    const row = await loadRma(ctx, tenantId, args.rmaId);
    const asset = await scopedAsset(ctx, tenantId, access.scope, row.assetId);
    if (!isRmaOpen(row.status)) {
      throw itamError("BAD_REQUEST", "This RMA is already closed.");
    }
    if (args.status === "closed" || args.status === "cancelled") {
      throw itamError("BAD_REQUEST", "Use Close RMA to close or cancel this claim.");
    }

    const patch: Partial<Doc<"rmaClaims">> = { updatedAt: Date.now() };
    const now = patch.updatedAt!;

    if (args.vendorId !== undefined || args.vendorName !== undefined) {
      const resolved = await resolveVendorRef(ctx, tenantId, {
        vendorId: args.vendorId,
        vendor: args.vendorName,
      });
      if (!resolved.vendor) throw itamError("BAD_REQUEST", "Choose or enter a vendor.");
      patch.vendorId = resolved.vendorId;
      patch.vendorName = resolved.vendor.slice(0, VENDOR_NAME_MAX);
    }
    if (args.contractId !== undefined) {
      patch.contractId = args.contractId === null ? undefined : await validateContract(ctx, tenantId, args.contractId);
    }
    if (args.kind !== undefined) patch.kind = args.kind;
    if (args.rmaNumber !== undefined) patch.rmaNumber = cleanText(args.rmaNumber, 120);
    if (args.reason !== undefined) {
      const reason = cleanText(args.reason, 180);
      if (!reason) throw itamError("BAD_REQUEST", "Say why the asset is being returned.");
      patch.reason = reason;
    }
    if (args.issueNotes !== undefined) {
      patch.issueNotes = args.issueNotes.trim() ? args.issueNotes.trim().slice(0, NOTES_MAX) : undefined;
    }
    if (args.warrantyCovered !== undefined) patch.warrantyCovered = args.warrantyCovered;
    if (args.outboundCarrier !== undefined) patch.outboundCarrier = cleanText(args.outboundCarrier, 80);
    if (args.outboundTracking !== undefined) patch.outboundTracking = cleanText(args.outboundTracking, 120);
    if (args.shippedDay !== undefined) patch.shippedDay = cleanDay(args.shippedDay, "Shipped date");
    if (args.returnCarrier !== undefined) patch.returnCarrier = cleanText(args.returnCarrier, 80);
    if (args.returnTracking !== undefined) patch.returnTracking = cleanText(args.returnTracking, 120);
    if (args.expectedReturnDay !== undefined) {
      patch.expectedReturnDay = cleanDay(args.expectedReturnDay, "Expected return date");
    }
    if (args.replacementSerial !== undefined) {
      patch.replacementSerial = cleanText(args.replacementSerial, 120);
    }

    if (args.status !== undefined && args.status !== row.status) {
      patch.status = args.status;
      if (args.status === "approved" && !row.approvedAt) patch.approvedAt = now;
      if (args.status === "shipped") {
        if (!row.shippedAt) patch.shippedAt = now;
        if (!row.shippedDay && patch.shippedDay === undefined) patch.shippedDay = today();
      }
      if (args.status === "at_vendor" && !row.vendorReceivedAt) patch.vendorReceivedAt = now;
      if (args.status === "return_shipped" && !row.returnShippedAt) patch.returnShippedAt = now;
    }

    await ctx.db.patch(row._id, patch);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "rma.updated",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ status: row.status, rmaNumber: row.rmaNumber ?? null }),
      afterJson: JSON.stringify({
        rmaId: row._id,
        status: patch.status ?? row.status,
        rmaNumber: patch.rmaNumber !== undefined ? (patch.rmaNumber ?? null) : (row.rmaNumber ?? null),
      }),
    });
    return { ok: true };
  },
});

async function applyReplacementSerialToAsset(
  ctx: MutationCtx,
  asset: Doc<"assets">,
  rawSerial: string,
  now: number,
) {
  const serialRaw = rawSerial.trim();
  const serialNormalized = normalizeSerial(serialRaw);
  if (!serialNormalized) return false;

  const existing = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(12);
  const mine = existing.filter((s) => s.tenantId === asset.tenantId);

  const already = mine.find((s) => s.serialNormalized === serialNormalized);
  if (already) {
    for (const s of mine) {
      const wantPrimary = s._id === already._id;
      if (s.isPrimary !== wantPrimary) await ctx.db.patch(s._id, { isPrimary: wantPrimary });
    }
  } else {
    // Keep historical serials searchable while promoting the replacement unit to primary.
    for (const s of mine) {
      if (s.isPrimary) await ctx.db.patch(s._id, { isPrimary: false });
    }
    if (mine.length >= 8) {
      const oldest = [...mine].sort((a, b) => a.createdAt - b.createdAt)[0];
      if (oldest) await ctx.db.delete(oldest._id);
    }
    await ctx.db.insert("assetSerials", {
      tenantId: asset.tenantId,
      assetId: asset._id,
      serialRaw,
      serialNormalized,
      isPrimary: true,
      source: "itam",
      createdAt: now,
    });
  }

  const nextSerials = (
    await ctx.db
      .query("assetSerials")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(12)
  )
    .filter((s) => s.tenantId === asset.tenantId)
    .map((s) => s.serialRaw);

  await ctx.db.patch(asset._id, {
    searchText: assetSearchText(
      {
        assetTag: asset.assetTag,
        name: asset.name,
        make: asset.make,
        model: asset.model,
        vendor: asset.vendor,
        purchaseCostMinor: asset.purchaseCostMinor,
        purchaseCurrency: asset.purchaseCurrency,
        customFields: asset.customFields,
        extraFields: asset.extraFields,
        notes: asset.notes,
      },
      nextSerials,
    ),
    updatedAt: now,
  });
  return true;
}

export const close = mutation({
  args: {
    rmaId: v.id("rmaClaims"),
    outcome: v.union(v.literal("closed"), v.literal("cancelled")),
    receivedBackDay: v.optional(v.string()),
    resolution: v.optional(v.string()),
    replacementSerial: v.optional(v.string()),
    applyReplacementSerial: v.optional(v.boolean()),
    costMinor: v.optional(v.number()),
    creditMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.write");
    const tenantId = access.company._id;
    const row = await loadRma(ctx, tenantId, args.rmaId);
    const asset = await scopedAsset(ctx, tenantId, access.scope, row.assetId);
    if (!isRmaOpen(row.status)) {
      throw itamError("BAD_REQUEST", "This RMA is already closed.");
    }

    const money = cleanMoney(args.costMinor, args.creditMinor, args.currency);
    const receivedBackDay =
      args.outcome === "closed"
        ? (cleanDay(args.receivedBackDay, "Received date") ?? today())
        : cleanDay(args.receivedBackDay, "Received date");
    const replacementSerial = cleanText(args.replacementSerial ?? row.replacementSerial, 120);
    const now = Date.now();

    let serialApplied = row.replacementSerialApplied ?? false;
    if (args.outcome === "closed" && args.applyReplacementSerial && replacementSerial) {
      serialApplied = await applyReplacementSerialToAsset(ctx, asset, replacementSerial, now);
    }

    await ctx.db.patch(row._id, {
      status: args.outcome,
      ...(receivedBackDay ? { receivedBackDay } : {}),
      resolution: args.resolution?.trim() ? args.resolution.trim().slice(0, NOTES_MAX) : undefined,
      ...(replacementSerial ? { replacementSerial } : {}),
      ...(serialApplied ? { replacementSerialApplied: true } : {}),
      ...(money.currency !== undefined
        ? {
            ...(money.costMinor !== undefined ? { costMinor: money.costMinor } : {}),
            ...(money.creditMinor !== undefined ? { creditMinor: money.creditMinor } : {}),
            currency: money.currency,
          }
        : {}),
      closedAt: now,
      closedByUserId: access.user._id,
      updatedAt: now,
    });

    if (row.previousAssetStatus && asset.status === "in_repair") {
      await ctx.db.patch(asset._id, {
        status: row.previousAssetStatus as Doc<"assets">["status"],
        updatedAt: now,
      });
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: `rma.${args.outcome}`,
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({
        rmaId: row._id,
        outcome: args.outcome,
        replacementSerial: replacementSerial ?? null,
        replacementSerialApplied: serialApplied,
        costMinor: money.costMinor ?? null,
        creditMinor: money.creditMinor ?? null,
      }),
    });
    return { ok: true, replacementSerialApplied: serialApplied };
  },
});
