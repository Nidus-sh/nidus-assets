/**
 * Repairs, maintenance and disposal (module `maintenance`).
 *
 * - A maintenance record is one repair, service, upgrade or inspection of an
 *   asset. Opening a repair can set an unheld asset to `in_repair`; closing
 *   the record puts back the status it had.
 * - A disposal retires an asset (status `retired`) and keeps how it left,
 *   how its data was wiped (NIST 800-88 level or physical destruction), the
 *   wipe and e-waste certificate numbers, and the certificate file in R2.
 *
 * Read needs `assets.read`. Repairs need `assets.write`; disposal needs
 * `assets.archive`. Every asset is checked against the caller's location scope.
 */
import { NOTES_MAX, isDay, receiptReference, wipeNeedsNote, wipeRequiresConfirmation, type BuyerKind } from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx, type MutationCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { personForUser } from "./lib/assignees";
import { itamError } from "./lib/errors";
import { assertModuleOn, hasFeature, requireFeature } from "./lib/features";
import { deleteStoredFile, fileUploadUrl, resolveUpload, storedFileUrl } from "./lib/files";
import { inScope, type LocationScope } from "./lib/locationScope";
import { buildSaleLine, insertReceipt, resolveBuyer, usableEmail } from "./lib/receipts";
import { resolveVendorRef } from "./lib/vendorMatch";

type Reader = QueryCtx | MutationCtx;

const maintenanceKind = v.union(v.literal("repair"), v.literal("maintenance"), v.literal("upgrade"), v.literal("inspection"));
const disposalMethod = v.union(v.literal("recycled"), v.literal("resold"), v.literal("donated"), v.literal("destroyed"), v.literal("returned"));
const wipeMethod = v.union(
  v.literal("nist_clear"),
  v.literal("nist_purge"),
  v.literal("physical"),
  v.literal("none"),
  v.literal("not_applicable"),
);

export function cleanText(value: string | undefined, max: number) {
  const text = value?.trim();
  return text ? text.slice(0, max) : undefined;
}

function cleanMoney(costMinor: number | undefined, currency: string | undefined) {
  if (costMinor === undefined) return { costMinor: undefined, currency: undefined };
  if (!Number.isInteger(costMinor) || costMinor < 0) throw itamError("BAD_REQUEST", "Amounts must be zero or more.");
  const code = currency?.trim().toUpperCase();
  if (!code || !/^[A-Z]{3}$/.test(code)) throw itamError("BAD_REQUEST", "Choose a currency for the amount.");
  return { costMinor, currency: code };
}

export async function scopedAsset(ctx: Reader, tenantId: Id<"tenants">, scope: LocationScope, assetId: Id<"assets">) {
  const asset = await ctx.db.get(assetId);
  if (!asset || asset.tenantId !== tenantId || !inScope(scope, asset.locationId)) {
    throw itamError("NOT_FOUND", "Asset was not found.");
  }
  return asset;
}

export function held(asset: Doc<"assets">) {
  return (
    asset.status === "assigned" ||
    Boolean(asset.assigneeId) ||
    Boolean(asset.assigneePersonId) ||
    Boolean(asset.assigneeLocationId)
  );
}

function presentRecord(row: Doc<"maintenanceRecords">, opener: string | null) {
  return {
    id: row._id,
    assetId: row.assetId,
    kind: row.kind,
    status: row.status,
    title: row.title,
    vendor: row.vendor ?? null,
    vendorId: row.vendorId ?? null,
    reference: row.reference ?? null,
    costMinor: row.costMinor ?? null,
    currency: row.currency ?? null,
    resolution: row.resolution ?? null,
    setInRepair: row.previousStatus !== undefined,
    openedAt: row.openedAt,
    openedBy: opener,
    closedAt: row.closedAt ?? null,
  };
}

async function presentDisposal(ctx: Reader, row: Doc<"assetDisposals">) {
  const confounder = row.wipeConfirmedByUserId ? await ctx.db.get(row.wipeConfirmedByUserId) : null;
  const wipeConfirmedByName = confounder && confounder.tenantId === row.tenantId ? confounder.displayName : null;
  const receipt = row.saleReceiptId ? await ctx.db.get(row.saleReceiptId) : null;
  const saleReceipt =
    receipt && receipt.tenantId === row.tenantId
      ? {
          id: receipt._id,
          reference: receiptReference(receipt.contentHash),
          status: receipt.status,
          signedAt: receipt.signedAt ?? null,
        }
      : null;
  const buyerKind: BuyerKind | null =
    row.buyerUserId || row.buyerPersonId ? "person" : row.method === "resold" ? "outside" : null;
  return {
    id: row._id,
    assetId: row.assetId,
    method: row.method,
    disposedDay: row.disposedDay,
    vendor: row.vendor ?? null,
    vendorId: row.vendorId ?? null,
    buyerKind,
    buyerUserId: row.buyerUserId ?? null,
    buyerPersonId: row.buyerPersonId ?? null,
    buyerName: row.buyerName ?? (row.method === "resold" ? (row.vendor ?? null) : null),
    buyerEmail: row.buyerEmail ?? null,
    wipeMethod: row.wipeMethod,
    wipeConfirmedAt: row.wipeConfirmedAt ?? null,
    wipeConfirmedByName,
    wipeCertificateRef: row.wipeCertificateRef ?? null,
    ewasteCertificateRef: row.ewasteCertificateRef ?? null,
    certificateFileName: row.certificateFileName ?? null,
    certificateUrl: row.certificateFileKey ? await storedFileUrl(ctx, { fileKey: row.certificateFileKey }) : null,
    proceedsMinor: row.proceedsMinor ?? null,
    currency: row.currency ?? null,
    saleReceipt,
    notes: row.notes ?? null,
    createdAt: row.createdAt,
  };
}

/** Most recent returned person holder for an asset, to pre-suggest a buyout buyer (#151). */
async function lastReturnedHolder(ctx: Reader, tenantId: Id<"tenants">, assetId: Id<"assets">) {
  const assignments = await ctx.db
    .query("custodyAssignments")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .take(50);
  const returned = assignments
    .filter((row) => row.tenantId === tenantId && row.status === "returned" && (row.assigneeId || row.assigneePersonId))
    .sort((left, right) => (right.returnedAt ?? right.assignedAt) - (left.returnedAt ?? left.assignedAt));
  const latest = returned[0];
  if (!latest) return null;
  if (latest.assigneeId) {
    const user = await ctx.db.get(latest.assigneeId);
    if (user && user.tenantId === tenantId) {
      const person = await personForUser(ctx, tenantId, user._id);
      return {
        userId: user._id,
        personId: person ? person._id : null,
        name: user.displayName,
        email: usableEmail(user.email, user.userPrincipalName, person?.mail, person?.userPrincipalName),
      };
    }
  }
  if (latest.assigneePersonId) {
    const person = await ctx.db.get(latest.assigneePersonId);
    if (person && person.tenantId === tenantId && !person.excluded) {
      const user = person.userId ? await ctx.db.get(person.userId) : null;
      const linked = user && user.tenantId === tenantId ? user : null;
      return {
        userId: linked ? linked._id : null,
        personId: person._id,
        name: linked?.displayName ?? person.displayName,
        email: usableEmail(linked?.email, person.mail, person.userPrincipalName, linked?.userPrincipalName),
      };
    }
  }
  return null;
}

/** Repair history and disposal for one asset. */
export const forAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.read");
    const tenantId = access.company._id;
    const asset = await scopedAsset(ctx, tenantId, access.scope, args.assetId);
    const rows = await ctx.db
      .query("maintenanceRecords")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .order("desc")
      .take(200);
    const records = [];
    for (const row of rows) {
      if (row.tenantId !== tenantId) continue;
      const opener = await ctx.db.get(row.openedByUserId);
      records.push(presentRecord(row, opener && opener.tenantId === tenantId ? opener.displayName : null));
    }
    const disposal = await ctx.db
      .query("assetDisposals")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .first();
    return {
      records,
      disposal: disposal && disposal.tenantId === tenantId ? await presentDisposal(ctx, disposal) : null,
      lastHolder: disposal ? null : await lastReturnedHolder(ctx, tenantId, asset._id),
      assetHeld: held(asset),
      canRepair: access.permissions.includes("assets.write"),
      canDispose: access.permissions.includes("assets.archive"),
      receiptsEnabled: hasFeature(access.modules, "receipts"),
    };
  },
});

/** Open repairs and recent disposals across the company (within the caller's scope). */
export const overview = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireFeature(ctx, "maintenance", "assets.read");
    const tenantId = access.company._id;
    const open = await ctx.db
      .query("maintenanceRecords")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(500);
    const records = [];
    for (const row of open) {
      const asset = await ctx.db.get(row.assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) continue;
      records.push({ ...presentRecord(row, null), assetTag: asset.assetTag, assetName: asset.name });
    }
    records.sort((left, right) => left.openedAt - right.openedAt);
    const recent = await ctx.db
      .query("assetDisposals")
      .withIndex("by_company_and_day", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(200);
    const disposals = [];
    for (const row of recent) {
      const asset = await ctx.db.get(row.assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) continue;
      disposals.push({ ...(await presentDisposal(ctx, row)), assetTag: asset.assetTag, assetName: asset.name });
    }
    return {
      records,
      disposals,
      missingWipeEvidence: disposals.filter(
        (row) => (row.wipeMethod === "nist_clear" || row.wipeMethod === "nist_purge" || row.wipeMethod === "physical") && !row.wipeCertificateRef && !row.certificateUrl,
      ).length,
    };
  },
});

export const open = mutation({
  args: {
    assetId: v.id("assets"),
    kind: maintenanceKind,
    title: v.string(),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    reference: v.optional(v.string()),
    /** Set the asset to In repair until this record is closed (only when nobody holds it). */
    markInRepair: v.boolean(),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.write");
    const tenantId = access.company._id;
    const asset = await scopedAsset(ctx, tenantId, access.scope, args.assetId);
    const title = cleanText(args.title, 160);
    if (!title) throw itamError("BAD_REQUEST", "Say what is being done.");
    if (asset.status === "retired") throw itamError("BAD_REQUEST", "This asset is retired.");
    let previousStatus: string | undefined;
    if (args.markInRepair) {
      if (held(asset)) throw itamError("BAD_REQUEST", "Return the asset before marking it in repair, or leave its status as it is.");
      if (asset.status !== "in_repair") previousStatus = asset.status;
    }
    const resolvedVendor = await resolveVendorRef(ctx, tenantId, {
      vendorId: args.vendorId,
      vendor: args.vendor,
    });
    const now = Date.now();
    const recordId = await ctx.db.insert("maintenanceRecords", {
      tenantId,
      assetId: asset._id,
      kind: args.kind,
      status: "open",
      title,
      vendor: cleanText(resolvedVendor.vendor, 120),
      ...(resolvedVendor.vendorId ? { vendorId: resolvedVendor.vendorId } : {}),
      reference: cleanText(args.reference, 120),
      ...(previousStatus ? { previousStatus } : {}),
      openedAt: now,
      openedByUserId: access.user._id,
    });
    if (previousStatus) await ctx.db.patch(asset._id, { status: "in_repair", updatedAt: now });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "maintenance.opened",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({ recordId, kind: args.kind, title, status: previousStatus ? "in_repair" : asset.status }),
    });
    return { recordId };
  },
});

export const close = mutation({
  args: {
    recordId: v.id("maintenanceRecords"),
    outcome: v.union(v.literal("done"), v.literal("cancelled")),
    resolution: v.optional(v.string()),
    costMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.write");
    const tenantId = access.company._id;
    const record = await ctx.db.get(args.recordId);
    if (!record || record.tenantId !== tenantId) throw itamError("NOT_FOUND", "Record was not found.");
    const asset = await scopedAsset(ctx, tenantId, access.scope, record.assetId);
    if (record.status !== "open") throw itamError("BAD_REQUEST", "This record is already closed.");
    const money = cleanMoney(args.costMinor, args.currency);
    const now = Date.now();
    await ctx.db.patch(record._id, {
      status: args.outcome,
      resolution: cleanText(args.resolution, NOTES_MAX),
      ...(money.costMinor !== undefined ? money : {}),
      closedAt: now,
      closedByUserId: access.user._id,
    });
    // Put back the status the repair replaced, unless someone changed it since.
    if (record.previousStatus && asset.status === "in_repair") {
      await ctx.db.patch(asset._id, { status: record.previousStatus as Doc<"assets">["status"], updatedAt: now });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: `maintenance.${args.outcome}`,
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({ recordId: record._id, costMinor: money.costMinor ?? null }),
    });
    return { ok: true };
  },
});

export const generateCertificateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requireFeature(ctx, "maintenance", "assets.archive");
    return { uploadUrl: await fileUploadUrl(access.company._id, "invoice") };
  },
});

export const dispose = mutation({
  args: {
    assetId: v.id("assets"),
    method: disposalMethod,
    disposedDay: v.string(),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    /** Sale/buyout (#151): company account holder buying the asset. */
    buyerUserId: v.optional(v.id("users")),
    /** Sale/buyout (#151): directory person (including departing/disabled) buying the asset. */
    buyerPersonId: v.optional(v.id("directoryPeople")),
    /** Sale/buyout (#151): outside buyer name (or falls back to vendor). */
    buyerName: v.optional(v.string()),
    /** Sale/buyout (#151): buyer email (outside party, or personal email override for a departing employee). */
    buyerEmail: v.optional(v.string()),
    /** Sale/buyout (#151): explicit confirmation that the device was wiped before sale. */
    wipeConfirmed: v.optional(v.boolean()),
    /** Sale/buyout (#151): immediately create a signed sale receipt via the receipts flow. */
    requestReceipt: v.optional(v.boolean()),
    /** Sale/buyout (#151): sign the sale receipt in person on this device instead of emailing a link. */
    signInPerson: v.optional(v.boolean()),
    /** Sale/buyout (#151): optional note printed on the sale receipt. */
    receiptNote: v.optional(v.string()),
    wipeMethod: wipeMethod,
    wipeCertificateRef: v.optional(v.string()),
    ewasteCertificateRef: v.optional(v.string()),
    /** The upload's storageId (a signed R2 receipt) for the certificate file. */
    certificateStorageId: v.optional(v.string()),
    certificateFileName: v.optional(v.string()),
    proceedsMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.archive");
    const tenantId = access.company._id;
    const asset = await scopedAsset(ctx, tenantId, access.scope, args.assetId);
    if (held(asset)) throw itamError("BAD_REQUEST", "Return the asset before disposing of it.");
    if (asset.scheduledCheckoutId) {
      throw itamError("BAD_REQUEST", "Cancel the scheduled checkout before disposing of this asset.");
    }
    const existing = await ctx.db
      .query("assetDisposals")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .first();
    if (existing) throw itamError("BAD_REQUEST", "This asset already has a disposal record.");
    if (!isDay(args.disposedDay)) throw itamError("BAD_REQUEST", "Disposal date must be a date.");
    const notes = cleanText(args.notes, NOTES_MAX);
    if (wipeNeedsNote(args.wipeMethod) && !notes) {
      throw itamError("BAD_REQUEST", "Say why the device left without a data wipe.");
    }
    const money = cleanMoney(args.proceedsMinor, args.currency);
    const isSale = args.method === "resold";
    if (!isSale && args.requestReceipt) {
      throw itamError("BAD_REQUEST", "Sale receipts can only be created for resold assets.");
    }
    let buyer = null;
    let wipeConfirmedAt: number | undefined;
    let wipeConfirmedByUserId: Id<"users"> | undefined;
    const now = Date.now();
    if (isSale) {
      if (money.costMinor === undefined) {
        throw itamError("BAD_REQUEST", "Enter the sale price and currency.");
      }
      if (wipeRequiresConfirmation(args.wipeMethod) && args.wipeConfirmed !== true) {
        throw itamError("BAD_REQUEST", "Confirm that the device was wiped before recording the sale.");
      }
      if (args.wipeMethod === "none" && args.wipeConfirmed === true) {
        throw itamError("BAD_REQUEST", "Choose a wipe method to confirm a data wipe.");
      }
      if (wipeRequiresConfirmation(args.wipeMethod) && args.wipeConfirmed === true) {
        wipeConfirmedAt = now;
        wipeConfirmedByUserId = access.user._id;
      }
      buyer = await resolveBuyer(ctx, tenantId, {
        buyerUserId: args.buyerUserId,
        buyerPersonId: args.buyerPersonId,
        buyerName: args.buyerName ?? args.vendor,
        buyerEmail: args.buyerEmail,
      });
      if (args.requestReceipt) {
        await assertModuleOn(ctx, tenantId, "receipts");
      }
    }
    let certificate: { certificateFileKey: string; certificateFileName: string } | null = null;
    if (args.certificateStorageId) {
      const file = await resolveUpload(ctx, tenantId, args.certificateStorageId, "invoice");
      if (!file || file.kind !== "r2") throw itamError("BAD_REQUEST", "Upload the certificate before saving.");
      certificate = {
        certificateFileKey: file.fileKey,
        certificateFileName: cleanText(args.certificateFileName, 120) ?? "certificate",
      };
    }
    const resolvedVendor = await resolveVendorRef(ctx, tenantId, {
      vendorId: args.vendorId,
      vendor: args.vendor,
    });
    const vendorText = cleanText(resolvedVendor.vendor, 120) ?? (buyer ? buyer.name : undefined);
    const disposalId = await ctx.db.insert("assetDisposals", {
      tenantId,
      assetId: asset._id,
      method: args.method,
      disposedDay: args.disposedDay,
      vendor: vendorText,
      ...(resolvedVendor.vendorId ? { vendorId: resolvedVendor.vendorId } : {}),
      ...(buyer?.userId ? { buyerUserId: buyer.userId } : {}),
      ...(buyer?.personId ? { buyerPersonId: buyer.personId } : {}),
      ...(buyer ? { buyerName: buyer.name } : {}),
      ...(buyer?.email ? { buyerEmail: buyer.email } : {}),
      ...(wipeConfirmedAt !== undefined ? { wipeConfirmedAt, wipeConfirmedByUserId } : {}),
      wipeMethod: args.wipeMethod,
      wipeCertificateRef: cleanText(args.wipeCertificateRef, 120),
      ewasteCertificateRef: cleanText(args.ewasteCertificateRef, 120),
      ...certificate,
      ...(money.costMinor !== undefined ? { proceedsMinor: money.costMinor, currency: money.currency } : {}),
      notes,
      previousStatus: asset.status,
      createdByUserId: access.user._id,
      createdAt: now,
    });
    await ctx.db.patch(asset._id, { status: "retired", updatedAt: now });
    let receipt: { receiptId: Id<"staffReceipts">; reference: string } | null = null;
    if (isSale && buyer && args.requestReceipt) {
      const disposalDoc = (await ctx.db.get(disposalId))!;
      const line = await buildSaleLine(ctx, disposalDoc, asset);
      const created = await insertReceipt(ctx, {
        tenantId,
        actorUserId: access.user._id,
        recipient: buyer,
        lines: [line],
        kind: "sale",
        disposalId,
        note: args.receiptNote,
        inPerson: args.signInPerson === true,
      });
      receipt = { receiptId: created.receiptId, reference: created.reference };
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "asset.disposed",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ status: asset.status }),
      afterJson: JSON.stringify({
        status: "retired",
        method: args.method,
        wipeMethod: args.wipeMethod,
        wipeConfirmed: wipeConfirmedAt !== undefined,
        wipeCertificateRef: cleanText(args.wipeCertificateRef, 120) ?? null,
        certificateFile: Boolean(certificate),
        ...(buyer ? { buyerKind: buyer.buyerKind, buyerName: buyer.name } : {}),
        ...(money.costMinor !== undefined ? { proceedsMinor: money.costMinor, currency: money.currency } : {}),
        ...(receipt ? { saleReceiptId: receipt.receiptId } : {}),
      }),
    });
    return {
      disposalId,
      receiptId: receipt?.receiptId ?? null,
      receiptReference: receipt?.reference ?? null,
    };
  },
});

/** Removes a disposal entered by mistake and restores the asset's earlier status. */
export const undoDisposal = mutation({
  args: { disposalId: v.id("assetDisposals") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.archive");
    const tenantId = access.company._id;
    const disposal = await ctx.db.get(args.disposalId);
    if (!disposal || disposal.tenantId !== tenantId) throw itamError("NOT_FOUND", "Disposal was not found.");
    const asset = await scopedAsset(ctx, tenantId, access.scope, disposal.assetId);
    const receipts = await ctx.db
      .query("staffReceipts")
      .withIndex("by_company_and_disposal", (q) => q.eq("tenantId", tenantId).eq("disposalId", disposal._id))
      .take(20);
    if (receipts.some((row) => row.status === "signed")) {
      throw itamError("BAD_REQUEST", "Revoke the signed sale receipt before undoing this disposal.");
    }
    const now = Date.now();
    for (const row of receipts) {
      if (row.status !== "pending") continue;
      await ctx.db.patch(row._id, {
        status: "revoked",
        revokedAt: now,
        revokedByUserId: access.user._id,
        revokeReason: "Disposal undone.",
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "receipt.revoked",
        entityTable: "staffReceipts",
        entityId: row._id,
        beforeJson: JSON.stringify({ status: "pending" }),
        afterJson: JSON.stringify({ status: "revoked", reason: "Disposal undone.", contentHash: row.contentHash }),
      });
    }
    if (disposal.certificateFileKey) await deleteStoredFile(ctx, { fileKey: disposal.certificateFileKey });
    await ctx.db.delete(disposal._id);
    if (asset.status === "retired") {
      await ctx.db.patch(asset._id, { status: disposal.previousStatus as Doc<"assets">["status"], updatedAt: now });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "asset.disposal_undone",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ method: disposal.method, disposedDay: disposal.disposedDay }),
    });
    return { ok: true };
  },
});
