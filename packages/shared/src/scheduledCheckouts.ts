import { isDay } from "./projects";
import { DEFAULT_TIME_ZONE, zonedDate, zonedToUtc } from "./timeZone";

export const SCHEDULED_CHECKOUT_STATUSES = [
  "scheduled",
  "completed",
  "cancelled",
  "failed",
] as const;
export type ScheduledCheckoutStatus = (typeof SCHEDULED_CHECKOUT_STATUSES)[number];

export const SCHEDULED_CHECKOUT_STATUS_LABELS: Record<ScheduledCheckoutStatus, string> = {
  scheduled: "Scheduled",
  completed: "Assigned",
  cancelled: "Cancelled",
  failed: "Failed",
};

/** Maximum days ahead an asset can be held for a future handoff. */
export const SCHEDULED_CHECKOUT_MAX_DAYS = 365;

const DAY_MS = 86_400_000;

function parseDayParts(day: string): [number, number, number] {
  const [year, month, date] = day.split("-").map(Number);
  return [year!, month!, date!];
}

function dayEpoch(day: string) {
  const [year, month, date] = parseDayParts(day);
  return Date.UTC(year, month - 1, date);
}

/** UTC instant when `startDay` (`YYYY-MM-DD`) begins (00:00) in `timeZone`. */
export function scheduledCheckoutDueAt(startDay: string, timeZone?: string) {
  const tz = timeZone?.trim() || DEFAULT_TIME_ZONE;
  const [year, month, date] = parseDayParts(startDay);
  return zonedToUtc(tz, year, month - 1, date, 0, 0);
}

/** Calendar day (`YYYY-MM-DD`) after `today` in `timeZone`. */
export function nextCalendarDay(nowMs: number, timeZone?: string) {
  const tz = timeZone?.trim() || DEFAULT_TIME_ZONE;
  const today = zonedDate(nowMs, tz);
  return new Date(dayEpoch(today) + DAY_MS).toISOString().slice(0, 10);
}

/** Validates a future handoff date (`YYYY-MM-DD`) against today in the company's time zone. */
export function validateScheduledStartDay(
  raw: string,
  nowMs: number,
  timeZone?: string,
): { ok: true; startDay: string; dueAt: number } | { ok: false; error: string } {
  const startDay = raw.trim();
  if (!isDay(startDay)) {
    return { ok: false, error: "Start date must be a valid date (YYYY-MM-DD)." };
  }
  const tz = timeZone?.trim() || DEFAULT_TIME_ZONE;
  const today = zonedDate(nowMs, tz);
  if (startDay <= today) {
    return { ok: false, error: "Choose a future date. To assign today, leave the start date blank." };
  }
  const diffDays = Math.round((dayEpoch(startDay) - dayEpoch(today)) / DAY_MS);
  if (diffDays > SCHEDULED_CHECKOUT_MAX_DAYS) {
    return { ok: false, error: `Schedule checkouts at most ${SCHEDULED_CHECKOUT_MAX_DAYS} days ahead.` };
  }
  return { ok: true, startDay, dueAt: scheduledCheckoutDueAt(startDay, tz) };
}
