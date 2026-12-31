import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { requireActor } from "./lib/access";
import { assertInScope, denialFor, inScope, loadLocationScope } from "./lib/locationScope";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { applyStockMovement, readOnHand } from "./stock";
import { discrepancyStatus } from "./validators";

const DISCREPANCY_LIST_CAP = 200;

export const list = query({
  args: { status: v.optional(discrepancyStatus) },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    if (!access.permissions.includes("inventory.read") && !access.permissions.includes("assets.read")) {
      throw itamError("FORBIDDEN", "Missing permission inventory.read or assets.read.");
    }
    const scope = await loadLocationScope(ctx, access);
    const status = args.status ?? "open";
    const scanLimit = scope.all ? DISCREPANCY_LIST_CAP + 1 : DISCREPANCY_LIST_CAP * 2;
    const rows = await ctx.db
      .query("discrepancies")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", access.company._id).eq("status", status))
      .order("desc")
      .take(scanLimit);
    const discrepancies = [];
    let moreInScope = false;
    for (const row of rows) {
      if (!inScope(scope, row.locationId)) continue;
      if (discrepancies.length >= DISCREPANCY_LIST_CAP) {
        moreInScope = true;
        break;
      }
      discrepancies.push(await summarize(ctx, row));
    }
    return { discrepancies, capped: moreInScope || rows.length >= scanLimit };
  },
});

export const get = query({
  args: { discrepancyId: v.id("discrepancies") },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    if (!access.permissions.includes("inventory.read") && !access.permissions.includes("assets.read")) {
      throw itamError("FORBIDDEN", "Missing permission inventory.read or assets.read.");
    }
    const row = await requireCompanyDoc(
      await ctx.db.get(args.discrepancyId),
      access.company._id,
      "Discrepancy was not found.",
    );
    if (!inScope(await loadLocationScope(ctx, access), row.locationId)) {
      throw itamError("NOT_FOUND", "Discrepancy was not found.");
    }
    return await summarize(ctx, row);
  },
});

export const resolve = mutation({
  args: {
    discrepancyId: v.id("discrepancies"),
    decision: v.union(v.literal("dismiss"), v.literal("adjust")),
  },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    const row = await requireCompanyDoc(
      await ctx.db.get(args.discrepancyId),
      access.company._id,
      "Discrepancy was not found.",
    );
    assertInScope(
      await loadLocationScope(ctx, access),
      row.locationId,
      denialFor(access, "inventory.discrepancy_resolved"),
      "That discrepancy is in a location outside the ones you can work in.",
    );
    if (row.status !== "open") {
      if (
        (args.decision === "dismiss" && row.status === "dismissed") ||
        (args.decision === "adjust" && row.status === "adjusted")
      ) {
        return { discrepancyId: row._id, replayed: true as const, movementId: row.stockMovementId ?? null };
      }
      throw itamError("BAD_REQUEST", "That discrepancy is already resolved.");
    }

    if (args.decision === "adjust") {
      if (!access.permissions.includes("inventory.write")) {
        throw itamError("FORBIDDEN", "Missing permission inventory.write.");
      }
      if (row.source !== "count" || !row.stockItemId || !row.countLineId) {
        throw itamError(
          "BAD_REQUEST",
          "Only a stock count discrepancy can adjust on-hand. A transfer already recorded the quantity that moved.",
        );
      }
      const line = await requireCompanyDoc(
        await ctx.db.get(row.countLineId),
        access.company._id,
        "Count line was not found.",
      );
      const session = await requireCompanyDoc(
        await ctx.db.get(line.sessionId),
        access.company._id,
        "Count session was not found.",
      );
      if (!session.locationId || line.expectedQuantity === undefined || line.kind !== "stock") {
        throw itamError("BAD_REQUEST", "This count has no comparable on-hand quantity, so nothing was adjusted.");
      }
      const current = await readOnHand(ctx, access.company._id, row.stockItemId, session.locationId);
      if (current !== line.expectedQuantity) {
        throw itamError("BAD_REQUEST", "On-hand changed since this count. The adjustment was not applied.");
      }
      const delta = line.countedQuantity - line.expectedQuantity;
      if (delta === 0) {
        throw itamError("BAD_REQUEST", "The count matches on-hand. Dismiss the discrepancy instead of adjusting.");
      }
      const movement = await applyStockMovement(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        stockItemId: row.stockItemId,
        movementType: "adjustment",
        quantity: delta,
        toLocationId: session.locationId,
        idempotencyKey: `adj:${line._id}`.slice(0, 80),
        reason: "Approved count adjustment",
      });
      const stored = await ctx.db.get(movement.movementId);
      if (!stored || stored.movementType !== "adjustment" || stored.quantity !== delta) {
        throw itamError("BAD_REQUEST", "That adjustment key was already used.");
      }
      const now = Date.now();
      await ctx.db.patch(row._id, {
        status: "adjusted",
        stockMovementId: movement.movementId,
        resolvedByUserId: access.user._id,
        resolvedAt: now,
      });
      await ctx.db.patch(line._id, { reviewStatus: "adjusted" });
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: "inventory.count_adjusted",
        entityTable: "discrepancies",
        entityId: row._id,
        afterJson: JSON.stringify({
          movementId: movement.movementId,
          delta,
          countedQuantity: line.countedQuantity,
          expectedQuantity: line.expectedQuantity,
        }),
      });
      return { discrepancyId: row._id, replayed: false as const, movementId: movement.movementId };
    }

    const stockRelated = row.source === "stock_transfer" || Boolean(row.stockItemId);
    if (stockRelated && !access.permissions.includes("inventory.write")) {
      throw itamError("FORBIDDEN", "Missing permission inventory.write.");
    }
    if (!stockRelated && !access.permissions.includes("assets.write") && !access.permissions.includes("inventory.write")) {
      throw itamError("FORBIDDEN", "Missing permission assets.write or inventory.write.");
    }
    const now = Date.now();
    await ctx.db.patch(row._id, {
      status: "dismissed",
      resolvedByUserId: access.user._id,
      resolvedAt: now,
    });
    if (row.countLineId) {
      const line = await ctx.db.get(row.countLineId);
      if (line && line.tenantId === access.company._id) {
        await ctx.db.patch(line._id, { reviewStatus: "dismissed" });
      }
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "inventory.discrepancy_dismissed",
      entityTable: "discrepancies",
      entityId: row._id,
      beforeJson: JSON.stringify({ status: "open" }),
      afterJson: JSON.stringify({ status: "dismissed" }),
    });
    return { discrepancyId: row._id, replayed: false as const, movementId: null };
  },
});

async function summarize(ctx: QueryCtx | MutationCtx, row: Doc<"discrepancies">) {
  const actor = await ctx.db.get(row.actorUserId);
  const resolver = row.resolvedByUserId ? await ctx.db.get(row.resolvedByUserId) : null;
  return {
    id: row._id,
    source: row.source,
    status: row.status,
    expectedJson: row.expectedJson,
    actualJson: row.actualJson,
    note: row.note ?? null,
    assetId: row.assetId ?? null,
    stockItemId: row.stockItemId ?? null,
    locationId: row.locationId ?? null,
    countSessionId: row.countSessionId ?? null,
    countLineId: row.countLineId ?? null,
    stockMovementId: row.stockMovementId ?? null,
    assetTransferId: row.assetTransferId ?? null,
    actorUserId: row.actorUserId,
    actorName: actor && actor.tenantId === row.tenantId ? actor.displayName : "Unknown",
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt ?? null,
    resolvedByName: resolver && resolver.tenantId === row.tenantId ? resolver.displayName : null,
  };
}
