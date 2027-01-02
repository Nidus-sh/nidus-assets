/**
 * Deterministic Stock Demand Forecasting & Smart Replenishment PO Engine.
 *
 * Computes exact burn rates, days of cover, projected stockout dates,
 * historical PO lead times, suggested reorder points, dead-stock flags, and
 * vendor-grouped draft PO quantities strictly in TypeScript. Optional BYOK AI
 * provides plain-English narrative, anomaly callouts, and restock priorities
 * without doing arithmetic or receiving any PII.
 */

export const STOCK_FORECAST_RISKS = ["stockout_now", "critical", "soon", "healthy", "dead_stock"] as const;
export type StockForecastRisk = (typeof STOCK_FORECAST_RISKS)[number];

export const STOCK_FORECAST_RISK_LABELS: Record<StockForecastRisk, string> = {
  stockout_now: "Out of stock",
  critical: "Critical (< 14d cover)",
  soon: "Reorder soon (< 30d cover)",
  healthy: "Healthy",
  dead_stock: "Slow / dead stock",
};

export type StockForecastInputItem = {
  stockItemId: string;
  sku: string;
  name: string;
  unit: string;
  categoryName: string | null;
  onHand: number;
  currentReorderPoint: number;
  explicitReorderPoint: number | null;
  unitCostMinor: number | null;
  unitCurrency: string | null;
  issued30d: number;
  issued90d: number;
  issued180d: number;
  incomingPoQty: number;
  upcomingKitDemand: number;
  avgLeadTimeDays: number | null;
  lastVendorName: string | null;
  lastVendorId: string | null;
  lastMovementAt: number | null;
};

export type StockForecastSku = StockForecastInputItem & {
  dailyBurnRate: number;
  effectiveAvailable: number;
  daysOfCover: number | null;
  projectedStockoutDay: string | null;
  suggestedReorderPoint: number;
  suggestedOrderQty: number;
  estimatedOrderMinor: number | null;
  risk: StockForecastRisk;
};

export type StockForecastSnapshot = {
  generatedDay: string;
  targetCoverDays: number;
  defaultLeadTimeDays: number;
  totalSkus: number;
  items: StockForecastSku[];
  counts: Record<StockForecastRisk, number>;
};

export type StockForecastAiInsight = {
  id: string;
  severity: "high" | "medium" | "low";
  title: string;
  summary: string;
  stockItemIds: string[];
  recommendedAction: string;
};

export type StockForecastAiResult = {
  overview: string;
  insights: StockForecastAiInsight[];
  caveats: string[];
};

export type RawStockForecastAi = {
  overview?: string;
  insights?: Array<{
    severity?: string;
    title?: string;
    summary?: string;
    stockItemIds?: string[];
    recommendedAction?: string;
  }>;
  caveats?: string[];
};

const DAY_MS = 86_400_000;
export const DEFAULT_LEAD_TIME_DAYS = 10;
export const DEFAULT_TARGET_COVER_DAYS = 45;
const SAFETY_BUFFER_DAYS = 14;

function addDaysIso(nowMs: number, days: number): string {
  return new Date(nowMs + Math.max(0, Math.round(days)) * DAY_MS).toISOString().slice(0, 10);
}

/** Deterministic velocity, cover, stockout ETA, reorder point, and order quantity calculation. */
export function computeStockForecast(
  inputs: ReadonlyArray<StockForecastInputItem>,
  options: { nowMs: number; targetCoverDays?: number; defaultLeadTimeDays?: number },
): StockForecastSnapshot {
  const targetCoverDays = Math.max(14, Math.min(180, Math.round(options.targetCoverDays ?? DEFAULT_TARGET_COVER_DAYS)));
  const defaultLeadTimeDays = Math.max(1, Math.min(90, Math.round(options.defaultLeadTimeDays ?? DEFAULT_LEAD_TIME_DAYS)));
  const generatedDay = new Date(options.nowMs).toISOString().slice(0, 10);

  const counts: Record<StockForecastRisk, number> = {
    stockout_now: 0,
    critical: 0,
    soon: 0,
    healthy: 0,
    dead_stock: 0,
  };

  const items: StockForecastSku[] = inputs.map((item) => {
    // Weighted burn rate favoring recent 30d demand while smoothing with 90d and 180d history.
    const rate30 = item.issued30d / 30;
    const rate90 = item.issued90d / 90;
    const rate180 = item.issued180d / 180;
    const dailyBurnRate =
      item.issued30d > 0 || item.issued90d > 0
        ? Math.round((rate30 * 0.5 + rate90 * 0.35 + rate180 * 0.15) * 1000) / 1000
        : Math.round(rate180 * 1000) / 1000;

    const leadDays = item.avgLeadTimeDays ?? defaultLeadTimeDays;
    const effectiveAvailable = Math.max(0, item.onHand + item.incomingPoQty - item.upcomingKitDemand);
    const daysOfCover = dailyBurnRate > 0 ? Math.round((effectiveAvailable / dailyBurnRate) * 10) / 10 : null;
    const projectedStockoutDay =
      daysOfCover !== null && daysOfCover <= 365 ? addDaysIso(options.nowMs, daysOfCover) : null;

    const suggestedReorderPoint =
      dailyBurnRate > 0
        ? Math.max(1, Math.ceil(dailyBurnRate * (leadDays + SAFETY_BUFFER_DAYS)))
        : item.currentReorderPoint;

    const desiredStock =
      dailyBurnRate > 0
        ? Math.ceil(dailyBurnRate * (targetCoverDays + leadDays)) + item.upcomingKitDemand
        : item.upcomingKitDemand > 0
          ? item.upcomingKitDemand + item.currentReorderPoint
          : item.currentReorderPoint;

    const rawNeed = desiredStock - (item.onHand + item.incomingPoQty);
    const needsOrder =
      item.onHand <= 0 ||
      item.onHand - item.upcomingKitDemand <= suggestedReorderPoint ||
      (daysOfCover !== null && daysOfCover < leadDays + SAFETY_BUFFER_DAYS);

    const suggestedOrderQty = needsOrder && rawNeed > 0 ? Math.min(100_000, Math.ceil(rawNeed)) : 0;
    const estimatedOrderMinor =
      suggestedOrderQty > 0 && item.unitCostMinor != null ? suggestedOrderQty * item.unitCostMinor : null;

    let risk: StockForecastRisk = "healthy";
    if (item.onHand <= 0 && (dailyBurnRate > 0 || item.upcomingKitDemand > 0 || item.currentReorderPoint > 0)) {
      risk = "stockout_now";
    } else if (daysOfCover !== null && daysOfCover < Math.max(14, leadDays)) {
      risk = "critical";
    } else if (
      (daysOfCover !== null && daysOfCover < 30) ||
      item.onHand <= item.currentReorderPoint ||
      item.onHand < item.upcomingKitDemand
    ) {
      risk = "soon";
    } else if (item.onHand > Math.max(5, item.currentReorderPoint * 2) && item.issued180d === 0 && item.upcomingKitDemand === 0) {
      risk = "dead_stock";
    }

    counts[risk] += 1;
    return {
      ...item,
      dailyBurnRate,
      effectiveAvailable,
      daysOfCover,
      projectedStockoutDay,
      suggestedReorderPoint,
      suggestedOrderQty,
      estimatedOrderMinor,
      risk,
    };
  });

  const order: Record<StockForecastRisk, number> = {
    stockout_now: 0,
    critical: 1,
    soon: 2,
    dead_stock: 3,
    healthy: 4,
  };
  items.sort(
    (a, b) =>
      order[a.risk] - order[b.risk] ||
      (a.daysOfCover ?? 9999) - (b.daysOfCover ?? 9999) ||
      a.name.localeCompare(b.name),
  );

  return {
    generatedDay,
    targetCoverDays,
    defaultLeadTimeDays,
    totalSkus: items.length,
    items,
    counts,
  };
}

/** Zero-PII payload for optional BYOK AI forecast synthesis. */
export function sanitizeStockForecastForAi(snapshot: StockForecastSnapshot) {
  return {
    generatedDay: snapshot.generatedDay,
    targetCoverDays: snapshot.targetCoverDays,
    defaultLeadTimeDays: snapshot.defaultLeadTimeDays,
    totalSkus: snapshot.totalSkus,
    counts: snapshot.counts,
    items: snapshot.items.slice(0, 80).map((item) => ({
      stockItemId: item.stockItemId,
      sku: item.sku,
      name: item.name,
      categoryName: item.categoryName,
      onHand: item.onHand,
      incomingPoQty: item.incomingPoQty,
      upcomingKitDemand: item.upcomingKitDemand,
      issued30d: item.issued30d,
      issued90d: item.issued90d,
      issued180d: item.issued180d,
      dailyBurnRate: item.dailyBurnRate,
      daysOfCover: item.daysOfCover,
      projectedStockoutDay: item.projectedStockoutDay,
      currentReorderPoint: item.currentReorderPoint,
      suggestedReorderPoint: item.suggestedReorderPoint,
      suggestedOrderQty: item.suggestedOrderQty,
      lastVendorName: item.lastVendorName,
      risk: item.risk,
    })),
  };
}

export function normalizeStockForecastResult(
  raw: RawStockForecastAi,
  snapshot: StockForecastSnapshot,
): StockForecastAiResult {
  const validIds = new Set(snapshot.items.map((item) => item.stockItemId));
  const insights: StockForecastAiInsight[] = [];
  for (const [index, entry] of (raw.insights ?? []).slice(0, 10).entries()) {
    const title = entry.title?.trim().slice(0, 160);
    const summary = entry.summary?.trim().slice(0, 500);
    const recommendedAction = entry.recommendedAction?.trim().slice(0, 300);
    if (!title || !summary || !recommendedAction) continue;
    const stockItemIds = [...new Set((entry.stockItemIds ?? []).filter((id) => validIds.has(id)))];
    const severity =
      entry.severity === "high" || entry.severity === "medium" || entry.severity === "low"
        ? entry.severity
        : "medium";
    insights.push({
      id: `insight-${index + 1}`,
      severity,
      title,
      summary,
      stockItemIds,
      recommendedAction,
    });
  }
  const caveats = [...new Set((raw.caveats ?? []).map((c) => c.trim().slice(0, 240)).filter(Boolean))].slice(0, 6);
  const overview =
    raw.overview?.trim().slice(0, 800) ||
    `Analyzed ${snapshot.totalSkus} stock items: ${snapshot.counts.stockout_now} out of stock, ${snapshot.counts.critical} critical, ${snapshot.counts.soon} reorder soon.`;
  return { overview, insights, caveats };
}
