import { entryCounts, type CostLine } from "@itam/shared";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export type Charge = Doc<"timeEntries" | "mileageTrips" | "stockMovements" | "projectLinks">;

export async function applyCharge(ctx: Pick<QueryCtx, "db">, lines: CostLine[], row: Charge, sign: 1 | -1) {
  function add(source: CostLine["source"], code?: string, amount?: number) {
    const missing = !code || amount === undefined;
    const currency = missing ? "" : code;
    let line = lines.find(x => x.source === source && x.currency === currency);
    if (!line) {
      line = { source, currency, amountMinor: 0, count: 0, missing: 0 };
      lines.push(line);
    }
    if (missing) line.missing += sign;
    else {
      line.count += sign;
      line.amountMinor += sign * amount;
    }
    if (!line.count && !line.missing && !line.amountMinor) lines.splice(lines.indexOf(line), 1);
  }
  if ("movementType" in row) {
    if (row.movementType !== "issue") return;
    const item = await ctx.db.get(row.stockItemId);
    if (item?.tenantId === row.tenantId) add("stock", item.unitCurrency,
      item.unitCostMinor === undefined ? undefined : item.unitCostMinor * Math.abs(row.quantity));
  } else if ("targetId" in row) {
    if (row.kind === "invoice") {
      const id = ctx.db.normalizeId("invoices", row.targetId);
      const invoice = id && await ctx.db.get(id);
      if (invoice && invoice.tenantId === row.tenantId) add("invoices", invoice.currency, invoice.amountMinor);
    } else if (row.kind === "asset" && row.assetRole !== "loaned" && row.assetRole !== "replaced") {
      const id = ctx.db.normalizeId("assets", row.targetId);
      const asset = id && await ctx.db.get(id);
      if (!asset || asset.tenantId !== row.tenantId) return;
      const purchases = ctx.db.query("invoiceAssetLinks").withIndex("by_company_and_asset",
        q => q.eq("tenantId", row.tenantId).eq("assetId", asset._id));
      for await (const purchase of purchases) {
        const linked = await ctx.db.query("projectLinks").withIndex("by_project_kind_target",
          q => q.eq("projectId", row.projectId).eq("kind", "invoice").eq("targetId", purchase.invoiceId)).first();
        if (linked && (await ctx.db.get(purchase.invoiceId))?.tenantId === row.tenantId) return;
      }
      add("assets", asset.purchaseCurrency, asset.purchaseCostMinor);
    }
  } else if (entryCounts(row.status)) {
    if ("minutes" in row) add("labor", row.currency, row.costMinor);
    else {
      add("mileage", row.currency, row.reimbursementMinor);
      if (row.expenseMinor) add("expenses", row.expenseCurrency ?? row.currency, row.expenseMinor);
    }
  }
}

export function costSources(ctx: Pick<QueryCtx, "db">, id: Doc<"projects">["_id"]) {
  return [
    ctx.db.query("projectLinks").withIndex("by_project_and_kind", q => q.eq("projectId", id)),
    ctx.db.query("stockMovements").withIndex("by_project", q => q.eq("projectId", id)),
    ctx.db.query("mileageTrips").withIndex("by_project_and_day", q => q.eq("projectId", id)),
    ctx.db.query("timeEntries").withIndex("by_project_and_day", q => q.eq("projectId", id)),
  ];
}
