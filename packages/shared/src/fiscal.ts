import { addUtcMonths } from "./reporting";

/** Straight-line life used when neither the category nor the company sets one (#70). */
export const DEFAULT_DEPRECIATION_MONTHS = 36;
export const MAX_DEPRECIATION_MONTHS = 240;
export const COST_CENTER_MAX = 64;
/** Assets scanned for budget actuals. The summary says when it stops early. */
export const BUDGET_SCAN_CAP = 5000;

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
