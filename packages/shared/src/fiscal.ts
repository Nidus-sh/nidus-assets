import { addUtcMonths, elapsedMonths } from "./reporting";

/** Straight-line life used when neither the category nor the company sets one (#70). */
export const DEFAULT_DEPRECIATION_MONTHS = 36;
export const MAX_DEPRECIATION_MONTHS = 240;
export const MAX_SALVAGE_PCT = 90;
export const COST_CENTER_MAX = 64;
/** Assets scanned for budget actuals. The summary says when it stops early. */
export const BUDGET_SCAN_CAP = 5000;

export const DEPRECIATION_METHODS = ["straight_line", "declining_balance", "double_declining"] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];

export const DEPRECIATION_METHOD_LABELS: Record<DepreciationMethod, string> = {
  straight_line: "Straight-line",
  declining_balance: "Declining balance (150%)",
  double_declining: "Double-declining balance (200%)",
};

export function isValidDepreciationMethod(value: unknown): value is DepreciationMethod {
  return typeof value === "string" && (DEPRECIATION_METHODS as readonly string[]).includes(value);
}

export function isValidSalvagePct(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_SALVAGE_PCT;
}

export function effectiveDepreciationMethod(
  categoryMethod?: DepreciationMethod | null,
  companyMethod?: DepreciationMethod | null,
): DepreciationMethod {
  if (isValidDepreciationMethod(categoryMethod)) return categoryMethod;
  if (isValidDepreciationMethod(companyMethod)) return companyMethod;
  return "straight_line";
}

export function effectiveSalvagePct(categoryPct?: number | null, companyPct?: number | null): number {
  if (isValidSalvagePct(categoryPct)) return categoryPct;
  if (isValidSalvagePct(companyPct)) return companyPct;
  return 0;
}

/**
 * Computes remaining book value in integer minor units supporting straight-line,
 * 150% declining balance, and 200% double-declining balance with an optional
 * salvage-value percentage floor (0–90%). Matches `bookValueMinor` identically
 * for straight-line with 0% salvage.
 */
export function computeBookValueMinor(
  costMinor: number,
  purchaseDate: number,
  asOf: number,
  lifeMonths: number = DEFAULT_DEPRECIATION_MONTHS,
  options?: { method?: DepreciationMethod; salvagePct?: number },
): number | null {
  if (!Number.isInteger(costMinor) || costMinor < 0) return null;
  const life = isValidDepreciationMonths(lifeMonths) ? lifeMonths : DEFAULT_DEPRECIATION_MONTHS;
  const method = isValidDepreciationMethod(options?.method) ? options.method : "straight_line";
  const salvagePct = isValidSalvagePct(options?.salvagePct) ? options.salvagePct : 0;
  const salvageFloor = Math.round((costMinor * salvagePct) / 100);
  const depreciableBase = Math.max(0, costMinor - salvageFloor);
  const elapsed = Math.min(life, elapsedMonths(purchaseDate, asOf));
  if (elapsed <= 0 || depreciableBase === 0) return costMinor;

  if (method === "straight_line") {
    const depreciated = Math.floor((depreciableBase * elapsed) / life);
    return Math.max(salvageFloor, costMinor - depreciated);
  }

  // Monthly declining-balance step with switch-to-straight-line / salvage clamp
  const factor = method === "double_declining" ? 2 : 1.5;
  const monthlyRate = factor / life;
  let value = costMinor;
  for (let m = 0; m < elapsed; m += 1) {
    if (value <= salvageFloor) return salvageFloor;
    const remainingMonths = life - m;
    const dbStep = Math.floor(value * monthlyRate);
    const slStep = Math.floor((value - salvageFloor) / remainingMonths);
    const step = Math.max(dbStep, slStep, 1);
    value = Math.max(salvageFloor, value - step);
  }
  return value;
}

/**
 * Computes single-month GL depreciation journal figures for an owned asset in `YYYY-MM`.
 */
export function computeMonthlyDepreciationMinor(
  costMinor: number,
  purchaseDate: number,
  periodYearMonth: string,
  lifeMonths: number = DEFAULT_DEPRECIATION_MONTHS,
  options?: { method?: DepreciationMethod; salvagePct?: number },
): {
  openingBookValueMinor: number;
  expenseMinor: number;
  accumulatedMinor: number;
  endingBookValueMinor: number;
} | null {
  const match = /^(\d{4})-(\d{2})$/.exec(periodYearMonth.trim());
  if (!match || !Number.isInteger(costMinor) || costMinor < 0) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const periodStartMs = Date.UTC(year, month - 1, 1);
  const periodEndMs = Date.UTC(year, month, 1);
  if (purchaseDate >= periodEndMs) {
    return null;
  }
  const opening = computeBookValueMinor(costMinor, purchaseDate, periodStartMs, lifeMonths, options);
  const ending = computeBookValueMinor(costMinor, purchaseDate, periodEndMs, lifeMonths, options);
  if (opening === null || ending === null) return null;
  const expenseMinor = Math.max(0, opening - ending);
  const accumulatedMinor = Math.max(0, costMinor - ending);
  return {
    openingBookValueMinor: opening,
    expenseMinor,
    accumulatedMinor,
    endingBookValueMinor: ending,
  };
}

export type AssetTcoBreakdown = {
  purchaseCostMinor: number;
  repairMinor: number;
  contractAllocatedMinor: number;
  licenseMinor: number;
  buyoutProceedsMinor: number;
  grossTcoMinor: number;
  netTcoMinor: number;
};

/** Computes per-asset Total Cost of Ownership in one currency (no FX mixing). */
export function computeAssetTco(input: {
  purchaseCostMinor?: number | null;
  repairMinor?: number | null;
  contractAllocatedMinor?: number | null;
  licenseMinor?: number | null;
  buyoutProceedsMinor?: number | null;
}): AssetTcoBreakdown {
  const purchaseCostMinor = Math.max(0, Math.round(input.purchaseCostMinor ?? 0));
  const repairMinor = Math.max(0, Math.round(input.repairMinor ?? 0));
  const contractAllocatedMinor = Math.max(0, Math.round(input.contractAllocatedMinor ?? 0));
  const licenseMinor = Math.max(0, Math.round(input.licenseMinor ?? 0));
  const buyoutProceedsMinor = Math.max(0, Math.round(input.buyoutProceedsMinor ?? 0));
  const grossTcoMinor = purchaseCostMinor + repairMinor + contractAllocatedMinor + licenseMinor;
  const netTcoMinor = grossTcoMinor - buyoutProceedsMinor;
  return {
    purchaseCostMinor,
    repairMinor,
    contractAllocatedMinor,
    licenseMinor,
    buyoutProceedsMinor,
    grossTcoMinor,
    netTcoMinor,
  };
}

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export function isValidDepreciationMonths(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_DEPRECIATION_MONTHS;
}

export function isValidFiscalStartMonth(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 12;
}

/** The category's life, else the company's, else 36 months. Invalid stored values are ignored. */
export function effectiveDepreciationMonths(categoryMonths?: number | null, companyMonths?: number | null) {
  if (isValidDepreciationMonths(categoryMonths)) return categoryMonths;
  if (isValidDepreciationMonths(companyMonths)) return companyMonths;
  return DEFAULT_DEPRECIATION_MONTHS;
}

export function effectiveFiscalStartMonth(month?: number | null) {
  return isValidFiscalStartMonth(month) ? month : 1;
}

/**
 * A fiscal year is named by the calendar year it ends in. With a July start,
 * FY2027 runs 2026-07-01 up to (not including) 2027-07-01. With January, it
 * is the calendar year.
 */
export function fiscalYearRange(fiscalYear: number, startMonth: number) {
  const month = effectiveFiscalStartMonth(startMonth);
  const start = Date.UTC(month === 1 ? fiscalYear : fiscalYear - 1, month - 1, 1);
  return { start, end: addUtcMonths(start, 12) };
}

export function fiscalYearOf(ms: number, startMonth: number) {
  const month = effectiveFiscalStartMonth(startMonth);
  const date = new Date(ms);
  const year = date.getUTCFullYear();
  if (month === 1) return year;
  return date.getUTCMonth() + 1 >= month ? year + 1 : year;
}

export function isValidFiscalYear(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 2000 && value <= 2100;
}

/** Trimmed, single-spaced cost center name. Null when blank or too long. */
export function normalizeCostCenter(raw: string | null | undefined) {
  const value = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!value || value.length > COST_CENTER_MAX) return null;
  return value;
}

/** Case-insensitive key so "IT Ops" and "it ops" are one cost center. */
export function costCenterKey(name: string) {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Quarter 1 starts on the first day of the company's fiscal year. */
export function fiscalQuarterOf(ms: number, startMonth: number) {
  const offset = (new Date(ms).getUTCMonth() + 13 - effectiveFiscalStartMonth(startMonth)) % 12;
  return 1 + Math.floor(offset / 3);
}

type RefreshEstimate = {
  costCenter: string | null;
  currency: string | null;
  budgetMinor: number | null;
  estimateMinor: number | null;
  quarter: number | null;
};

export function forecastGroupKey(row: RefreshEstimate) {
  return JSON.stringify([row.costCenter && costCenterKey(row.costCenter), row.currency]);
}

/** One fiscal year at a time. A budget covers all four quarters and is counted once. */
export function groupForecast(rows: RefreshEstimate[]) {
  const groups = new Map<string, {
    key: string;
    center: string;
    currency: string | null;
    budget: number | null;
    total: number;
    quarters: { count: number; cost: number }[];
  }>();
  for (const row of rows) {
    if (row.quarter === null) continue;
    const key = forecastGroupKey(row);
    let group = groups.get(key);
    if (!group) {
      group = {
        key, center: row.costCenter ?? "No cost center", currency: row.currency, budget: row.budgetMinor,
        total: 0, quarters: Array.from({ length: 4 }, () => ({ count: 0, cost: 0 })),
      };
      groups.set(key, group);
    }
    const bucket = group.quarters[row.quarter - 1]!;
    bucket.count += 1;
    bucket.cost += row.estimateMinor ?? 0;
    group.total += row.estimateMinor ?? 0;
  }
  return [...groups.values()].sort((a, b) => a.center.localeCompare(b.center) || (a.currency ?? "").localeCompare(b.currency ?? ""));
}

export function forecastYears(rows: { fiscalYear: number | null }[], currentYear: number) {
  return [...new Set([currentYear, ...rows.flatMap((row) => row.fiscalYear ?? [])])].sort((a, b) => a - b);
}
