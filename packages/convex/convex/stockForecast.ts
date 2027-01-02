/**
 * Stock Demand Forecasting & Smart Replenishment POs.
 *
 * Computes deterministic 30/90/180-day burn velocity, historical PO lead
 * times, in-flight purchase order quantities, upcoming onboarding kit demand,
 * days of cover, stockout ETA, suggested reorder points, and draft PO lines.
 * Optional BYOK AI (`aiSettings.stockForecasting`, zero PII) highlights burn
 * anomalies, dead stock, and vendor consolidation opportunities.
 */
import {
  DEFAULT_LEAD_TIME_DAYS,
  DEFAULT_TARGET_COVER_DAYS,
  computeStockForecast,
  effectiveReorderPoint,
  isDay,
  normalizeCostCenter,
  orderNumber,
  type StockForecastAiResult,
  type StockForecastInputItem,
  type StockForecastSnapshot,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { resolveAiFor } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules, requireFeature } from "./lib/features";
import { assertUnscoped, denialFor } from "./lib/locationScope";
import { resolveVendorRef } from "./lib/vendorMatch";

type Reader = QueryCtx | MutationCtx;
const DAY_MS = 86_400_000;
const STOCK_SCAN_CAP = 500;

export async function buildStockForecastSnapshot(
  ctx: Reader,
  tenantId: Id<"tenants">,
  now: number,
  options?: { targetCoverDays?: number; defaultLeadTimeDays?: number },
): Promise<StockForecastSnapshot> {
  const company = await ctx.db.get(tenantId);
  const items = await ctx.db
    .query("stockItems")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(STOCK_SCAN_CAP);

  const categories = new Map<Id<"categories">, string>();
  const since180 = now - 180 * DAY_MS;
  const since90 = now - 90 * DAY_MS;
  const since30 = now - 30 * DAY_MS;

  // Gather recent issue movements across the company in one indexed query.
  const issues = await ctx.db
    .query("stockMovements")
    .withIndex("by_company_type_created", (q) =>
      q.eq("tenantId", tenantId).eq("movementType", "issue").gte("createdAt", since180),
    )
    .take(4000);

  const burnByItem = new Map<Id<"stockItems">, { d30: number; d90: number; d180: number; lastAt: number }>();
  for (const m of issues) {
    const qty = Math.abs(m.quantity);
    let bucket = burnByItem.get(m.stockItemId);
    if (!bucket) {
      bucket = { d30: 0, d90: 0, d180: 0, lastAt: m.createdAt };
      burnByItem.set(m.stockItemId, bucket);
    }
    bucket.d180 += qty;
    if (m.createdAt >= since90) bucket.d90 += qty;
    if (m.createdAt >= since30) bucket.d30 += qty;
    if (m.createdAt > bucket.lastAt) bucket.lastAt = m.createdAt;
  }

  // Incoming PO quantities, vendor preference, and historical lead times.
  const orders = await ctx.db
    .query("purchaseOrders")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .order("desc")
    .take(200);

  const incomingByItem = new Map<Id<"stockItems">, number>();
  const vendorByItem = new Map<Id<"stockItems">, { name: string; vendorId: string | null }>();
  const leadTimesByItem = new Map<Id<"stockItems">, number[]>();

  for (const po of orders) {
    if (po.status === "cancelled") continue;
    for (const line of po.lines) {
      if (!line.stockItemId) continue;
      if (!vendorByItem.has(line.stockItemId)) {
        vendorByItem.set(line.stockItemId, { name: po.vendor, vendorId: po.vendorId ?? null });
      }
      if (po.status === "ordered" || po.status === "partial") {
        const remaining = Math.max(0, line.quantity - line.received);
        incomingByItem.set(line.stockItemId, (incomingByItem.get(line.stockItemId) ?? 0) + remaining);
      } else if (po.status === "received" && po.updatedAt > po.createdAt) {
        const days = Math.max(1, Math.min(90, Math.round((po.updatedAt - po.createdAt) / DAY_MS)));
        const list = leadTimesByItem.get(line.stockItemId);
        if (list) list.push(days);
        else leadTimesByItem.set(line.stockItemId, [days]);
      }
    }
  }

  // Upcoming kit demand from open onboarding checklists (when lifecycle module is active).
  const kitDemandByItem = new Map<Id<"stockItems">, number>();
  const modules = await loadModules(ctx, tenantId);
  if (hasFeature(modules, "lifecycle")) {
    const openChecklists = await ctx.db
      .query("lifecycleChecklists")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(100);
    const kitCache = new Map<Id<"kits">, { stock: Array<{ stockItemId: Id<"stockItems">; quantity: number }> } | null>();
    for (const list of openChecklists) {
      if (list.kind !== "onboarding") continue;
      const tasks = await ctx.db
        .query("lifecycleTasks")
        .withIndex("by_checklist", (q) => q.eq("checklistId", list._id))
        .take(50);
      for (const task of tasks) {
        if (task.doneAt || !task.kitId) continue;
        if (!kitCache.has(task.kitId)) {
          const kit = await ctx.db.get(task.kitId);
          kitCache.set(task.kitId, kit && kit.tenantId === tenantId ? { stock: kit.stock } : null);
        }
        const kit = kitCache.get(task.kitId);
        if (!kit) continue;
        for (const s of kit.stock) {
          kitDemandByItem.set(s.stockItemId, (kitDemandByItem.get(s.stockItemId) ?? 0) + s.quantity);
        }
      }
    }
  }

  const inputs: StockForecastInputItem[] = [];
  for (const item of items) {
    const balances = await ctx.db
      .query("stockBalances")
      .withIndex("by_item", (q) => q.eq("stockItemId", item._id))
      .take(200);
    const onHand = balances.reduce((sum, b) => sum + (b.tenantId === tenantId ? b.quantity : 0), 0);

    let categoryName: string | null = null;
    if (item.categoryId) {
      categoryName = categories.get(item.categoryId) ?? null;
      if (categoryName === null) {
        const cat = await ctx.db.get(item.categoryId);
        categoryName = cat && cat.tenantId === tenantId ? cat.name : "";
        categories.set(item.categoryId, categoryName);
      }
      if (!categoryName) categoryName = null;
    }

    const burn = burnByItem.get(item._id);
    const leads = leadTimesByItem.get(item._id);
    const avgLeadTimeDays =
      leads && leads.length > 0 ? Math.round(leads.reduce((a, b) => a + b, 0) / leads.length) : null;
    const prefVendor = vendorByItem.get(item._id);

    inputs.push({
      stockItemId: item._id,
      sku: item.sku,
      name: item.name,
      unit: item.unit,
      categoryName,
      onHand,
      currentReorderPoint: effectiveReorderPoint(item.reorderPoint, company?.defaultReorderPoint),
      explicitReorderPoint: item.reorderPoint ?? null,
      unitCostMinor: item.unitCostMinor ?? null,
      unitCurrency: item.unitCurrency ?? null,
      issued30d: burn?.d30 ?? 0,
      issued90d: burn?.d90 ?? 0,
      issued180d: burn?.d180 ?? 0,
      incomingPoQty: incomingByItem.get(item._id) ?? 0,
      upcomingKitDemand: kitDemandByItem.get(item._id) ?? 0,
      avgLeadTimeDays,
      lastVendorName: prefVendor?.name ?? null,
      lastVendorId: prefVendor?.vendorId ?? null,
      lastMovementAt: burn?.lastAt ?? null,
    });
  }

  return computeStockForecast(inputs, {
    nowMs: now,
    targetCoverDays: options?.targetCoverDays ?? DEFAULT_TARGET_COVER_DAYS,
    defaultLeadTimeDays: options?.defaultLeadTimeDays ?? DEFAULT_LEAD_TIME_DAYS,
  });
}

export const live = query({
  args: {
    targetCoverDays: v.optional(v.number()),
    defaultLeadTimeDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "inventory", "inventory.read");
    assertUnscoped(access.scope, denialFor(access, "stock_forecast.view"), "Stock demand forecasting");
    const tenantId = access.company._id;
    const snapshot = await buildStockForecastSnapshot(ctx, tenantId, Date.now(), {
      targetCoverDays: args.targetCoverDays,
      defaultLeadTimeDays: args.defaultLeadTimeDays,
    });
    const ai = await resolveAiFor(ctx, tenantId, "stockForecasting");
    const latestRun = await ctx.db
      .query("stockForecastRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .first();

    let aiResult: StockForecastAiResult | null = null;
    if (latestRun?.resultJson) {
      try {
        aiResult = JSON.parse(latestRun.resultJson) as StockForecastAiResult;
      } catch {
        aiResult = null;
      }
    }

    return {
      snapshot,
      aiEnabled: ai.enabled,
      aiDisabledReason: ai.enabled ? null : ai.reason,
      canWriteStock: access.scope.all && access.permissions.includes("inventory.write"),
      canCreatePo:
        access.scope.all &&
        access.permissions.includes("inventory.write") &&
        hasFeature(access.modules, "invoices"),
      latestRun: latestRun
        ? {
            id: latestRun._id,
            status: latestRun.status,
            readBy: latestRun.readBy ?? null,
            error: latestRun.error ?? null,
            aiResult,
            createdAt: latestRun.createdAt,
            updatedAt: latestRun.updatedAt,
          }
        : null,
    };
  },
});

export const startAiAnalysis = mutation({
  args: {
    targetCoverDays: v.optional(v.number()),
    defaultLeadTimeDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "inventory", "inventory.write");
    assertUnscoped(access.scope, denialFor(access, "stock_forecast.ai"), "Stock demand forecasting");
    const tenantId = access.company._id;
    const ai = await resolveAiFor(ctx, tenantId, "stockForecasting");
    if (!ai.enabled) throw itamError("BAD_REQUEST", ai.reason);

    const recent = await ctx.db
      .query("stockForecastRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(5);
    if (recent.some((r) => r.requestedByUserId === access.user._id && r.status === "running")) {
      throw itamError("CONFLICT", "A stock forecast AI review is already running.");
    }

    const targetCoverDays = args.targetCoverDays ?? DEFAULT_TARGET_COVER_DAYS;
    const defaultLeadTimeDays = args.defaultLeadTimeDays ?? DEFAULT_LEAD_TIME_DAYS;
    const now = Date.now();
    const snapshot = await buildStockForecastSnapshot(ctx, tenantId, now, {
      targetCoverDays,
      defaultLeadTimeDays,
    });
    if (snapshot.totalSkus === 0) {
      throw itamError("BAD_REQUEST", "Add at least one stock item before running a forecast review.");
    }

    const runId = await ctx.db.insert("stockForecastRuns", {
      tenantId,
      status: "running",
      mode: "ai",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      targetCoverDays: snapshot.targetCoverDays,
      defaultLeadTimeDays: snapshot.defaultLeadTimeDays,
      snapshotJson: JSON.stringify(snapshot),
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.stockForecastAnalyze.run, { runId });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "stock_forecast.ai_started",
      entityTable: "stockForecastRuns",
      entityId: runId,
    });
    return { runId };
  },
});

/** Applies the recommended reorder point to one stock item with audit logging. */
export const applyReorderPoint = mutation({
  args: { stockItemId: v.id("stockItems"), reorderPoint: v.number() },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "inventory", "inventory.write");
    assertUnscoped(access.scope, denialFor(access, "stock_forecast.reorder_point"), "Stock reorder points");
    const item = await requireCompanyDoc(await ctx.db.get(args.stockItemId), access.company._id, "Stock item was not found.");
    if (!Number.isInteger(args.reorderPoint) || args.reorderPoint < 0 || args.reorderPoint > 100_000) {
      throw itamError("BAD_REQUEST", "Reorder point must be a whole number from 0 to 100,000.");
    }
    await ctx.db.patch(item._id, { reorderPoint: args.reorderPoint, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "inventory.reorder_point_updated",
      entityTable: "stockItems",
      entityId: item._id,
      beforeJson: JSON.stringify({ reorderPoint: item.reorderPoint ?? null }),
      afterJson: JSON.stringify({ reorderPoint: args.reorderPoint, source: "stock_forecast" }),
    });
    return { ok: true };
  },
});

/** Creates a purchase order directly from selected forecast replenishment items. */
export const createReplenishmentPo = mutation({
  args: {
    number: v.string(),
    vendor: v.string(),
    vendorId: v.optional(v.id("vendors")),
    expectedDay: v.string(),
    costCenter: v.string(),
    currency: v.string(),
    lines: v.array(
      v.object({
        stockItemId: v.id("stockItems"),
        quantity: v.number(),
        unitCostMinor: v.number(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "invoices", "inventory.write");
    assertUnscoped(access.scope, denialFor(access, "purchase.order"), "Purchase orders");
    const tenantId = access.company._id;
    const number = orderNumber(args.number);
    const resolvedVendor = await resolveVendorRef(ctx, tenantId, {
      ...(args.vendorId ? { vendorId: args.vendorId } : {}),
      vendor: args.vendor,
    });
    const vendorName = resolvedVendor.vendor;
    const costCenter = normalizeCostCenter(args.costCenter);
    const currency = args.currency.trim().toUpperCase();
    if (!number || number.length > 64 || !vendorName || !costCenter || !isDay(args.expectedDay) || !/^[A-Z]{3}$/.test(currency)) {
      throw itamError("BAD_REQUEST", "Check the PO number, vendor, cost center, currency, and expected date.");
    }
    const duplicate = await ctx.db
      .query("purchaseOrders")
      .withIndex("by_company_number", (q) => q.eq("tenantId", tenantId).eq("number", number))
      .unique();
    if (duplicate) throw itamError("CONFLICT", "That purchase order number is already in use.");
    if (args.lines.length === 0 || args.lines.length > 50) {
      throw itamError("BAD_REQUEST", "Select 1 to 50 stock lines.");
    }

    const lines = [];
    let totalMinor = 0;
    for (const entry of args.lines) {
      if (!Number.isSafeInteger(entry.quantity) || entry.quantity < 1 || entry.quantity > 100_000) {
        throw itamError("BAD_REQUEST", "Enter whole quantities from 1 to 100,000.");
      }
      if (!Number.isSafeInteger(entry.unitCostMinor) || entry.unitCostMinor < 0) {
        throw itamError("BAD_REQUEST", "Enter valid non-negative unit costs.");
      }
      const item = await requireCompanyDoc(await ctx.db.get(entry.stockItemId), tenantId, "Stock item was not found.");
      if (item.isArchived) throw itamError("BAD_REQUEST", `${item.name} is archived.`);
      totalMinor += entry.quantity * entry.unitCostMinor;
      lines.push({
        name: item.name,
        stockItemId: item._id,
        sku: item.sku,
        quantity: entry.quantity,
        unitCostMinor: entry.unitCostMinor,
        received: 0,
        assetIds: [],
      });
    }

    const now = Date.now();
    const orderId = await ctx.db.insert("purchaseOrders", {
      tenantId,
      number,
      vendor: vendorName,
      ...(resolvedVendor.vendorId ? { vendorId: resolvedVendor.vendorId } : {}),
      expectedDay: args.expectedDay,
      costCenter,
      currency,
      totalMinor,
      lines,
      status: "ordered",
      revision: 1,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "purchase.created",
      entityTable: "purchaseOrders",
      entityId: orderId,
      afterJson: JSON.stringify({ number, vendor: vendorName, lineCount: lines.length, source: "stock_forecast" }),
    });
    return { orderId };
  },
});

export const loadForRun = internalQuery({
  args: { runId: v.id("stockForecastRuns") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.status !== "running") return null;
    const company = await ctx.db.get(run.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "Company is not active.", snapshotJson: null };
    }
    const ai = await resolveAiFor(ctx, run.tenantId, "stockForecasting");
    return {
      ai: ai.enabled ? ai.call : null,
      aiDisabledReason: ai.enabled ? null : ai.reason,
      snapshotJson: run.snapshotJson,
    };
  },
});

export const finishRun = internalMutation({
  args: {
    runId: v.id("stockForecastRuns"),
    resultJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return;
    await ctx.db.patch(run._id, {
      status: args.error ? "failed" : "ready",
      ...(args.resultJson ? { resultJson: args.resultJson } : {}),
      error: args.error,
      updatedAt: Date.now(),
    });
  },
});
