import { Triggers } from "convex-helpers/server/triggers";
import { customCtx, customMutation } from "convex-helpers/server/customFunctions";
import { internal } from "../_generated/api";
import type { DataModel, Id } from "../_generated/dataModel";
import { mutation as rawMutation, internalMutation as rawInternalMutation, type MutationCtx } from "../_generated/server";
import { applyCharge, type Charge } from "./projectCosts";

const triggers = new Triggers<DataModel>();

async function change(ctx: MutationCtx, row: Charge | null, sign: 1 | -1) {
  if (!row?.projectId) return;
  const project = await ctx.db.get(row.projectId);
  if (!project || project.tenantId !== row.tenantId) return;
  const costRevision = (project.costRevision ?? 0) + 1;
  // Linking an invoice can also remove several asset costs.
  // A removed asset link disappears from pending price/coverage lookups.
  // Its current price may differ from the amount included in the snapshot.
  if ("kind" in row && (row.kind === "invoice" || (row.kind === "asset" && sign === -1))) {
    await ctx.db.patch(project._id, { costRevision, costLines: undefined });
    await ctx.scheduler.runAfter(0, internal.rollups.costs, { id: project._id });
    return;
  }
  const costLines = project.costLines;
  if (costLines) await applyCharge(ctx, costLines, row, sign);
  await ctx.db.patch(project._id, { costRevision, costLines });
}

for (const name of ["projectLinks", "stockMovements", "timeEntries", "mileageTrips"] as const) {
  triggers.register(name, async (ctx, { oldDoc, newDoc }) => {
    await change(ctx, oldDoc, -1);
    await change(ctx, newDoc, 1);
  });
}

async function refresh(ctx: MutationCtx, tenantId: Id<"tenants">, kind: "asset" | "invoice" | "stock", target: string) {
  await ctx.scheduler.runAfter(0, internal.rollups.related, { tenantId, kind, target });
}
triggers.register("assets", async (ctx, { oldDoc, newDoc }) => {
  if (oldDoc && (oldDoc.purchaseCostMinor !== newDoc?.purchaseCostMinor || oldDoc.purchaseCurrency !== newDoc?.purchaseCurrency))
    await refresh(ctx, oldDoc.tenantId, "asset", oldDoc._id);
});
triggers.register("invoices", async (ctx, { oldDoc, newDoc }) => {
  if (oldDoc && (!newDoc || oldDoc.amountMinor !== newDoc.amountMinor || oldDoc.currency !== newDoc.currency))
    await refresh(ctx, oldDoc.tenantId, "invoice", oldDoc._id);
});
triggers.register("invoiceAssetLinks", async (ctx, { oldDoc, newDoc }) => {
  for (const row of [oldDoc, newDoc]) if (row) await refresh(ctx, row.tenantId, "asset", row.assetId);
});
triggers.register("stockItems", async (ctx, { oldDoc, newDoc }) => {
  if (oldDoc && (oldDoc.unitCostMinor !== newDoc?.unitCostMinor || oldDoc.unitCurrency !== newDoc?.unitCurrency))
    await refresh(ctx, oldDoc.tenantId, "stock", oldDoc._id);
});

export const mutation = customMutation(rawMutation, customCtx(triggers.wrapDB));
export const internalMutation = customMutation(rawInternalMutation, customCtx(triggers.wrapDB));
