/**
 * Returning leased or rented gear to the lessor (asset ownership, phase 3).
 *
 * A return is an `assetDisposals` row with method `returned`, so it shows in
 * the asset's history and the Maintenance overview like any disposal. Unlike
 * `maintenance.dispose`, it does not need the Maintenance module: any company
 * with leased gear must be able to send it back. It needs `assets.archive` and
 * the caller's location scope, like a disposal.
 */
import { NOTES_MAX, isDay, isOwnedAsset, wipeNeedsNote } from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { requireScoped } from "./lib/locationScope";
import { cleanText, held, scopedAsset } from "./maintenance";

const wipeMethod = v.union(
  v.literal("nist_clear"),
  v.literal("nist_purge"),
  v.literal("physical"),
  v.literal("none"),
  v.literal("not_applicable"),
);

async function disposalOf(ctx: QueryCtx, asset: Doc<"assets">) {
  const row = await ctx.db
    .query("assetDisposals")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .first();
  return row && row.tenantId === asset.tenantId ? row : null;
}

/** The vendor of a lease contract covering the asset, to prefill the lessor. */
async function lessorOf(ctx: QueryCtx, tenantId: Id<"tenants">, assetId: Id<"assets">) {
  const links = await ctx.db
    .query("contractAssets")
    .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", assetId))
    .take(20);
  for (const link of links) {
    const contract = await ctx.db.get(link.contractId);
    if (contract && contract.tenantId === tenantId && contract.kind === "lease" && !contract.isArchived) {
      return { contractId: contract._id, name: contract.name, vendor: contract.vendor ?? null };
    }
  }
  return null;
}

/** Whether this asset can go back to its lessor, and the return if it already went. */
export const forAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const asset = await scopedAsset(ctx, tenantId, access.scope, args.assetId);
    const disposal = await disposalOf(ctx, asset);
    const lease = await lessorOf(ctx, tenantId, asset._id);
    const returned =
      disposal && disposal.method === "returned"
        ? {
            id: disposal._id,
            returnedDay: disposal.disposedDay,
            lessor: disposal.vendor ?? null,
            wipeMethod: disposal.wipeMethod,
            wipeCertificateRef: disposal.wipeCertificateRef ?? null,
            notes: disposal.notes ?? null,
          }
        : null;
    const canArchive = access.permissions.includes("assets.archive");
    return {
      lease,
      returned,
      /** Leased or rented, not held, not scheduled, not already disposed, and the caller may retire assets. */
      canReturn:
        canArchive &&
        !isOwnedAsset(asset.ownership) &&
        !asset.isArchived &&
        !held(asset) &&
        !asset.scheduledCheckoutId &&
        !disposal,
      canUndo: canArchive && returned !== null,
      assetHeld: held(asset) || Boolean(asset.scheduledCheckoutId),
    };
  },
});

/** Records the return and retires the asset. Audit: `asset.returned_to_lessor`. */
export const returnToLessor = mutation({
  args: {
    assetId: v.id("assets"),
    returnedDay: v.string(),
    lessor: v.optional(v.string()),
    wipeMethod: wipeMethod,
    wipeCertificateRef: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.archive");
    const tenantId = access.company._id;
    const asset = await scopedAsset(ctx, tenantId, access.scope, args.assetId);
    if (isOwnedAsset(asset.ownership)) {
      throw itamError("BAD_REQUEST", "Only leased or rented assets go back to a lessor. Dispose of owned assets instead.");
    }
    if (asset.isArchived) throw itamError("BAD_REQUEST", "Restore the asset before returning it.");
    if (held(asset)) throw itamError("BAD_REQUEST", "Take the asset back from its holder before returning it.");
    if (asset.scheduledCheckoutId) {
      throw itamError("BAD_REQUEST", "Cancel the scheduled checkout before returning this asset to the lessor.");
    }
    if (await disposalOf(ctx, asset)) throw itamError("BAD_REQUEST", "This asset has already left.");
    if (!isDay(args.returnedDay)) throw itamError("BAD_REQUEST", "Return date must be a date.");
    const notes = cleanText(args.notes, NOTES_MAX);
    if (wipeNeedsNote(args.wipeMethod) && !notes) {
      throw itamError("BAD_REQUEST", "Say why the device went back without a data wipe.");
    }
    const lessor = cleanText(args.lessor, 120);
    const wipeCertificateRef = cleanText(args.wipeCertificateRef, 120);
    const now = Date.now();
    const disposalId = await ctx.db.insert("assetDisposals", {
      tenantId,
      assetId: asset._id,
      method: "returned",
      disposedDay: args.returnedDay,
      vendor: lessor,
      wipeMethod: args.wipeMethod,
      wipeCertificateRef,
      notes,
      previousStatus: asset.status,
      createdByUserId: access.user._id,
      createdAt: now,
    });
    await ctx.db.patch(asset._id, { status: "retired", updatedAt: now });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "asset.returned_to_lessor",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ status: asset.status }),
      afterJson: JSON.stringify({
        status: "retired",
        returnedDay: args.returnedDay,
        lessor: lessor ?? null,
        wipeMethod: args.wipeMethod,
        wipeCertificateRef: wipeCertificateRef ?? null,
      }),
    });
    return { disposalId };
  },
});

/** Removes a return entered by mistake and puts back the asset's earlier status. */
export const undoReturn = mutation({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.archive");
    const tenantId = access.company._id;
    const asset = await scopedAsset(ctx, tenantId, access.scope, args.assetId);
    const disposal = await disposalOf(ctx, asset);
    if (!disposal || disposal.method !== "returned") throw itamError("NOT_FOUND", "This asset has no return to undo.");
    await ctx.db.delete(disposal._id);
    if (asset.status === "retired") {
      await ctx.db.patch(asset._id, { status: disposal.previousStatus as Doc<"assets">["status"], updatedAt: Date.now() });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "asset.return_undone",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ returnedDay: disposal.disposedDay, lessor: disposal.vendor ?? null }),
      afterJson: JSON.stringify({ status: disposal.previousStatus }),
    });
    return null;
  },
});
