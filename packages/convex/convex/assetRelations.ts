/**
 * Asset relationships & parent/child dependency hierarchy (Wave 2A).
 *
 * Links tagged assets (e.g. Rack -> Switch -> Access Points, Laptop -> Dock,
 * Server -> UPS), enforces cycle prevention for directional relations, and
 * surfaces downstream impact warnings before taking infrastructure into repair
 * or retirement.
 */
import {
  ASSET_RELATION_INVERSE_LABELS,
  ASSET_RELATION_LABELS,
  collectDownstreamImpact,
  wouldCreateRelationCycle,
  type AssetRelationEdge,
} from "@itam/shared";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { inScope, requireScoped } from "./lib/locationScope";
import { assetRelationKind } from "./validators";

const NOTE_MAX = 300;
const EDGE_SCAN_CAP = 2000;

export const forAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), tenantId, "Asset was not found.");
    if (!inScope(access.scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }

    const [outgoingRows, incomingRows, allEdges] = await Promise.all([
      ctx.db
        .query("assetRelations")
        .withIndex("by_source", (q) => q.eq("sourceAssetId", asset._id))
        .take(200),
      ctx.db
        .query("assetRelations")
        .withIndex("by_target", (q) => q.eq("targetAssetId", asset._id))
        .take(200),
      ctx.db
        .query("assetRelations")
        .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
        .take(EDGE_SCAN_CAP),
    ]);

    const edges: AssetRelationEdge[] = allEdges.map((e) => ({
      sourceAssetId: e.sourceAssetId,
      targetAssetId: e.targetAssetId,
      kind: e.kind,
    }));
    const downstreamIds = collectDownstreamImpact(edges, asset._id);

    const presentPeer = async (peerId: Id<"assets">) => {
      const peer = await ctx.db.get(peerId);
      if (!peer || peer.tenantId !== tenantId || !inScope(access.scope, peer.locationId)) return null;
      return {
        id: peer._id,
        assetTag: peer.assetTag,
        name: peer.name,
        status: peer.status,
        isArchived: peer.isArchived,
      };
    };

    const outgoing = [];
    for (const row of outgoingRows) {
      if (row.tenantId !== tenantId) continue;
      const peer = await presentPeer(row.targetAssetId);
      if (!peer) continue;
      outgoing.push({
        id: row._id,
        kind: row.kind,
        label: ASSET_RELATION_LABELS[row.kind],
        note: row.note ?? null,
        peer,
        createdAt: row.createdAt,
      });
    }

    const incoming = [];
    for (const row of incomingRows) {
      if (row.tenantId !== tenantId) continue;
      const peer = await presentPeer(row.sourceAssetId);
      if (!peer) continue;
      incoming.push({
        id: row._id,
        kind: row.kind,
        label: ASSET_RELATION_INVERSE_LABELS[row.kind],
        note: row.note ?? null,
        peer,
        createdAt: row.createdAt,
      });
    }

    const downstreamImpact = [];
    for (const id of downstreamIds.slice(0, 50)) {
      const peer = await presentPeer(id as Id<"assets">);
      if (peer && !peer.isArchived && peer.status !== "retired") {
        downstreamImpact.push(peer);
      }
    }

    return {
      outgoing,
      incoming,
      downstreamImpact,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

export const link = mutation({
  args: {
    sourceAssetId: v.id("assets"),
    targetAssetId: v.id("assets"),
    kind: assetRelationKind,
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    if (args.sourceAssetId === args.targetAssetId) {
      throw itamError("BAD_REQUEST", "An asset cannot be linked to itself.");
    }
    const source = await requireCompanyDoc(await ctx.db.get(args.sourceAssetId), tenantId, "Source asset was not found.");
    const target = await requireCompanyDoc(await ctx.db.get(args.targetAssetId), tenantId, "Target asset was not found.");
    if (!inScope(access.scope, source.locationId) || !inScope(access.scope, target.locationId)) {
      throw itamError("FORBIDDEN", "Both assets must be inside your location scope.");
    }

    const existing = await ctx.db
      .query("assetRelations")
      .withIndex("by_source", (q) => q.eq("sourceAssetId", source._id))
      .take(200);
    if (existing.some((e) => e.tenantId === tenantId && e.targetAssetId === target._id && e.kind === args.kind)) {
      throw itamError("CONFLICT", "That relationship already exists.");
    }

    const allEdges = await ctx.db
      .query("assetRelations")
      .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
      .take(EDGE_SCAN_CAP);
    if (
      wouldCreateRelationCycle(
        allEdges.map((e) => ({ sourceAssetId: e.sourceAssetId, targetAssetId: e.targetAssetId, kind: e.kind })),
        source._id,
        target._id,
        args.kind,
      )
    ) {
      throw itamError("BAD_REQUEST", "Adding that relationship would create a circular dependency.");
    }

    const note = args.note?.trim().slice(0, NOTE_MAX) || undefined;
    const relationId = await ctx.db.insert("assetRelations", {
      tenantId,
      sourceAssetId: source._id,
      targetAssetId: target._id,
      kind: args.kind,
      ...(note ? { note } : {}),
      createdByUserId: access.user._id,
      createdAt: Date.now(),
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "asset.relation_linked",
      entityTable: "assetRelations",
      entityId: relationId,
      afterJson: JSON.stringify({
        sourceTag: source.assetTag,
        targetTag: target.assetTag,
        kind: args.kind,
      }),
    });

    return { relationId };
  },
});

export const unlink = mutation({
  args: { relationId: v.id("assetRelations") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.relationId), tenantId, "Relationship was not found.");
    const source = await ctx.db.get(row.sourceAssetId);
    const target = await ctx.db.get(row.targetAssetId);
    if (
      (source && source.tenantId === tenantId && !inScope(access.scope, source.locationId)) ||
      (target && target.tenantId === tenantId && !inScope(access.scope, target.locationId))
    ) {
      throw itamError("FORBIDDEN", "That relationship involves an asset outside your location scope.");
    }
    await ctx.db.delete(row._id);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "asset.relation_unlinked",
      entityTable: "assetRelations",
      entityId: row._id,
      beforeJson: JSON.stringify({
        sourceAssetId: row.sourceAssetId,
        targetAssetId: row.targetAssetId,
        kind: row.kind,
      }),
    });
    return { ok: true };
  },
});

export const moveChildrenWithParent = mutation({
  args: {
    parentAssetId: v.id("assets"),
    targetLocationId: v.id("locations"),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const parent = await requireCompanyDoc(await ctx.db.get(args.parentAssetId), tenantId, "Asset was not found.");
    const dest = await requireCompanyDoc(await ctx.db.get(args.targetLocationId), tenantId, "Location was not found.");
    if (!inScope(access.scope, parent.locationId) || !inScope(access.scope, dest._id)) {
      throw itamError("FORBIDDEN", "Parent asset and destination location must be inside your location scope.");
    }

    const outgoing = await ctx.db
      .query("assetRelations")
      .withIndex("by_source", (q) => q.eq("sourceAssetId", parent._id))
      .take(200);
    const now = Date.now();
    let moved = 0;
    for (const rel of outgoing) {
      if (rel.tenantId !== tenantId || rel.kind !== "parent_of") continue;
      const child = await ctx.db.get(rel.targetAssetId);
      if (!child || child.tenantId !== tenantId || child.isArchived || !inScope(access.scope, child.locationId)) {
        continue;
      }
      if (child.locationId === dest._id) continue;
      const fromLocationId = child.locationId;
      await ctx.db.patch(child._id, { locationId: dest._id, updatedAt: now });
      await ctx.db.insert("assetTransfers", {
        tenantId,
        assetId: child._id,
        ...(fromLocationId ? { fromLocationId } : {}),
        toLocationId: dest._id,
        actorUserId: access.user._id,
        note: `Moved with parent ${parent.assetTag}`,
        createdAt: now,
      });
      moved += 1;
    }

    if (moved > 0) {
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "asset.children_moved",
        entityTable: "assets",
        entityId: parent._id,
        afterJson: JSON.stringify({ parentTag: parent.assetTag, targetLocationId: dest._id, moved }),
      });
    }
    return { moved };
  },
});
