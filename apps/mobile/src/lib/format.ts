/** Number and date formatting shared by every screen. */

export function whole(value: number | null | undefined) {
  return Math.round(value ?? 0).toLocaleString();
}

/** Minor units (cents) as currency, e.g. 12345 USD → "$123.45". */
export function formatMoney(minor: number | null | undefined, currency = "USD") {
  if (minor == null) return "—";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
}

export function formatDate(ms: number | null | undefined) {
  if (!ms) return "—";
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Formats a date-only timestamp stored at UTC midnight without shifting a day in western time zones. */
export function formatUtcDate(ms: number | null | undefined) {
  if (!ms) return "—";
  return localDayFromUtc(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function formatDateTime(ms: number | null | undefined) {
  if (!ms) return "—";
  return new Date(ms).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** English fallback for engines without `Intl.RelativeTimeFormat` (Hermes has none). */
function englishRelative(value: number, unit: string) {
  if (value === 0) return unit === "day" ? "today" : `this ${unit}`;
  if (unit === "day" && value === -1) return "yesterday";
  if (unit === "day" && value === 1) return "tomorrow";
  const count = Math.abs(value);
  const words = `${count} ${unit}${count === 1 ? "" : "s"}`;
  return value < 0 ? `${words} ago` : `in ${words}`;
}

const relativeFormat: { format(value: number, unit: Intl.RelativeTimeFormatUnit): string } =
  typeof Intl !== "undefined" && typeof Intl.RelativeTimeFormat === "function"
    ? new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })
    : { format: englishRelative };

/** "5 minutes ago", "yesterday", "in 3 days". */
export function relativeTime(ms: number | null | undefined, now = Date.now()) {
  if (!ms) return "—";
  const seconds = Math.round((ms - now) / 1000);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return relativeFormat.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

/** A `YYYY-MM-DD` day as a short date in the device's locale. */
export function formatDay(day: string | null | undefined) {
  if (!day) return "—";
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Today as `YYYY-MM-DD` in the device's time zone. */
export function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** Audit action keys such as `custody.assigned` read as "Assigned". */
export function readableAction(action: string) {
  const last = action.split(".").pop() ?? action;
  const words = last.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function parseMoneyToMinor(text: string): number | null {
  const cleaned = text.replace(/[^0-9.,-]/g, "").replace(/,/g, "");
  if (!cleaned) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? Math.round(value * 100) : null;
}

export function minorToInput(minor: number | null | undefined) {
  return minor == null ? "" : (minor / 100).toFixed(2);
}

export function bytes(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** A picked local day as the UTC-midnight millis the server stores for dates. */
export function utcMidnight(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

/** A stored UTC-midnight date as the same calendar day in local time. */
export function localDayFromUtc(ms: number) {
  const d = new Date(ms);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export function dayString(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function parseDay(day: string | null | undefined) {
  if (!day) return null;
  const [y, m, d] = day.split("-").map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
}
