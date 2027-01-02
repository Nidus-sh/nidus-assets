/**
 * Preventive / recurring maintenance schedules for assets and asset categories.
 */

export const PM_INTERVAL_UNITS = ["days", "months"] as const;
export type PmIntervalUnit = (typeof PM_INTERVAL_UNITS)[number];

export const PM_INTERVAL_UNIT_LABELS: Record<PmIntervalUnit, string> = {
  days: "Days",
  months: "Months",
};

export const PM_TITLE_MAX = 120;
export const PM_CHECKLIST_MAX_STEPS = 20;
export const PM_CHECKLIST_STEP_MAX = 160;
export const PM_LEAD_DAYS_MAX = 90;

function parseDayParts(day: string): { year: number; month: number; date: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const date = Number(m[3]);
  if (month < 1 || month > 12 || date < 1 || date > 31) return null;
  return { year, month, date };
}

function formatDayParts(year: number, month: number, date: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
}

/** Pure UTC calendar date addition with safe month-end clamping (e.g. Jan 31 + 1 month -> Feb 28/29). */
export function computeNextDueDay(
  fromDay: string,
  intervalValue: number,
  intervalUnit: PmIntervalUnit,
): string {
  const parsed = parseDayParts(fromDay);
  const amount = Math.max(1, Math.min(3650, Math.round(intervalValue)));
  if (!parsed) return fromDay;
  if (intervalUnit === "days") {
    const ms = Date.UTC(parsed.year, parsed.month - 1, parsed.date) + amount * 86_400_000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const totalMonths = parsed.year * 12 + (parsed.month - 1) + amount;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonthIndex = totalMonths % 12;
  const maxDayInMonth = new Date(Date.UTC(nextYear, nextMonthIndex + 1, 0)).getUTCDate();
  const clampedDate = Math.min(parsed.date, maxDayInMonth);
  return formatDayParts(nextYear, nextMonthIndex + 1, clampedDate);
}

/** True when `nextDueDay` is strictly before `todayDay` (YYYY-MM-DD). */
export function isPmOverdue(nextDueDay: string, todayDay: string): boolean {
  return nextDueDay < todayDay;
}

/** True when `nextDueDay` is on or before `todayDay + leadDays`. */
export function isPmDueWithinLead(nextDueDay: string, todayDay: string, leadDays: number): boolean {
  const horizon = computeNextDueDay(todayDay, Math.max(0, leadDays), "days");
  return nextDueDay <= horizon;
}

export type PmComplianceSummary = {
  total: number;
  active: number;
  overdue: number;
  dueSoon: number;
  compliantPct: number;
};

export function summarizePmCompliance(
  schedules: ReadonlyArray<{ isActive: boolean; nextDueDay: string; leadDays: number }>,
  todayDay: string,
): PmComplianceSummary {
  let active = 0;
  let overdue = 0;
  let dueSoon = 0;
  for (const s of schedules) {
    if (!s.isActive) continue;
    active += 1;
    if (isPmOverdue(s.nextDueDay, todayDay)) {
      overdue += 1;
    } else if (isPmDueWithinLead(s.nextDueDay, todayDay, s.leadDays)) {
      dueSoon += 1;
    }
  }
  const compliantPct = active === 0 ? 100 : Math.round(((active - overdue) / active) * 100);
  return { total: schedules.length, active, overdue, dueSoon, compliantPct };
}
