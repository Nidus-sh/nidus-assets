/**
 * Export center (issue #63). Company-scoped CSV downloads for the core
 * modules. The column lists here are the single source for the server that
 * writes the file and the page that describes it. Column names follow the CSV
 * import (`asset_tag`, `sku`, `location`, ...) where the two overlap.
 */

import type { CompanyFeature } from "./projects";
import type { Permission } from "./roles";
import { DEFAULT_TIME_ZONE, zonedParts, zonedToUtc } from "./timeZone";

export const EXPORT_KINDS = [
  "assets",
  "stock",
  "tickets",
  "locations",
  "categories",
  "month_end",
  "gl_depreciation",
  "hardware_refresh",
  "asset_sales",
  "mileage",
  "time_entries",
  "projects",
  "mileage_report",
  "time_report",
] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export const EXPORT_KIND_LABELS: Record<ExportKind, string> = {
  assets: "Assets",
  stock: "Stock",
  tickets: "Tickets",
  locations: "Locations",
  categories: "Categories",
  month_end: "Month-end report",
  gl_depreciation: "GL depreciation journal",
  hardware_refresh: "Hardware refresh forecast",
  asset_sales: "Asset sales",
  mileage: "Mileage",
  time_entries: "Time entries",
  projects: "Projects",
  mileage_report: "My mileage report",
  time_report: "My time report",
};

export const EXPORT_KIND_DESCRIPTIONS: Record<ExportKind, string> = {
  assets: "One row per asset with its category, location, serials, purchase details, assignee, and custom fields.",
  stock: "One row per SKU and location with the on-hand quantity and the item's own reorder point. Items with no stock get one row with no location.",
  tickets: "Freshdesk tickets Nidus has seen, newest first, with their classification and linked asset tags.",
  locations: "Every location with its code, kind, full path, and parent.",
  categories: "Asset and stock categories with their custom field keys.",
  hardware_refresh:
    "All fiscal years, one row per device with a refresh policy. Compare replacement estimates by quarter and cost center. The annual budget repeats for each device in its group.",
  month_end:
    "One month: its invoices, what was received, where stock and assets went, and what the company held at month end with its value, holder or location.",
  gl_depreciation:
    "One month of GL depreciation journal entries per owned asset, with cost center, method, debit/credit accounts, monthly expense, accumulated depreciation, and ending book value.",
  asset_sales:
    "Sold assets (buyouts and resales), newest first, with buyer, price, wipe confirmation, and receipt status. Pick a month to export only that month.",
  mileage:
    "Every trip, newest first, with driver, project, vehicle, distance, rate, reimbursement, tolls and parking, and approval status. Pick a month to export only that month.",
  time_entries:
    "Every time entry, newest first, with person, project, task, hours, billable, labor cost, and approval status. Pick a month to export only that month.",
  projects: "One row per project with status, owner, dates, cost center, locations, budget, and linked record counts.",
  mileage_report:
    "Your own trips for one month, with distance, rate, reimbursement, tolls and parking, and approval status, plus totals. Only trips you drove; each person gets their own.",
  time_report:
    "Your own time for one month, with project, task, hours, billable, labor cost, and approval status, plus totals. Only your entries; each person gets their own.",
};

/** The company module an export kind belongs to (#86); it is offered only while the module is on. */
export const EXPORT_FEATURES: Partial<Record<ExportKind, CompanyFeature>> = {
  stock: "inventory",
  tickets: "support",
  month_end: "reports",
  gl_depreciation: "reports",
  hardware_refresh: "reports",
  asset_sales: "maintenance",
  mileage: "mileage",
  time_entries: "timeLog",
  projects: "projects",
  mileage_report: "mileage",
  time_report: "timeLog",
};

/**
 * Who may export a module: the same permissions that open its list page.
 * Holding any one of them is enough.
 */
export const EXPORT_PERMISSIONS: Record<ExportKind, readonly Permission[]> = {
  assets: ["assets.read"],
  stock: ["inventory.read"],
  tickets: ["support.read"],
  locations: ["assets.read", "inventory.read"],
  categories: ["assets.read", "inventory.read"],
  // Admins, or anyone who reads reports and can write both assets and stock (see canExport).
  month_end: ["admin.access"],
  gl_depreciation: ["reports.read"],
  hardware_refresh: ["reports.read"],
  asset_sales: ["reports.read"],
  // Everyone's trips and time: approvers only.
  mileage: ["timesheets.approve"],
  time_entries: ["timesheets.approve"],
  projects: ["projects.read"],
  // The person's own trips or time: anyone signed in while the module is on (see canExport).
  mileage_report: [],
  time_report: [],
};

/**
 * Reports about the person who runs them (#95): their own mileage or time.
 * Anyone signed in may run one while its module is on, location scope does
 * not apply, and the file holds only rows where they are the driver or person.
 */
export function exportIsPersonal(kind: ExportKind): kind is "mileage_report" | "time_report" {
  return kind === "mileage_report" || kind === "time_report";
}

/**
 * The month-end report (#72) shows invoices, costs and holders across assets
 * and stock, so it is for admins and for people who run reporting and manage
 * both catalogs (the manager role). Read-only roles do not get it.
 */
const MONTH_END_ALL: readonly Permission[] = ["reports.read", "assets.write", "inventory.write"];

export function canExport(kind: ExportKind, permissions: readonly Permission[]) {
  if (exportIsPersonal(kind)) return true;
  if (kind === "month_end" && MONTH_END_ALL.every((permission) => permissions.includes(permission))) {
    return true;
  }
  return EXPORT_PERMISSIONS[kind].some((permission) => permissions.includes(permission));
}

export function isExportKind(value: string): value is ExportKind {
  return (EXPORT_KINDS as readonly string[]).includes(value);
}

/** Whether the module has archived rows that the "include archived" filter can add. */
export function exportHasArchived(kind: ExportKind) {
  return (
    kind !== "tickets" &&
    kind !== "month_end" &&
    kind !== "gl_depreciation" &&
    kind !== "hardware_refresh" &&
    kind !== "asset_sales" &&
    kind !== "mileage" &&
    kind !== "time_entries" &&
    !exportIsPersonal(kind)
  );
}

/** Exports that may be narrowed to one month (`period`, YYYY-MM), any month up to the current one. */
export function exportPeriodOptional(kind: ExportKind) {
  return kind === "mileage" || kind === "time_entries" || kind === "asset_sales";
}

/** Exports that cover one month and take a `period` (YYYY-MM). Scheduled, they run monthly and cover the month before. */
export function exportUsesPeriod(kind: ExportKind) {
  return kind === "month_end" || kind === "gl_depreciation" || exportIsPersonal(kind);
}

export const EXPORT_COLUMNS: Record<ExportKind, readonly string[]> = {
  assets: [
    "asset_tag",
    "name",
    "category",
    "status",
    "condition",
    "location",
    "make",
    "model",
    "serial",
    "additional_serials",
    "purchase_date",
    "purchase_cost",
    "currency",
    "vendor",
    "warranty_expires",
    "ownership",
    "notes",
    "assigned_to",
    "assigned_to_email",
    "archived",
    "created_at",
    "updated_at",
  ],
  stock: ["sku", "name", "unit", "description", "category", "reorder_point", "location", "quantity", "archived", "updated_at"],
  tickets: [
    "ticket_id",
    "subject",
    "status",
    "classification",
    "opened_at",
    "requester_email",
    "origin",
    "linked_assets",
    "url",
    "provider",
  ],
  locations: ["name", "code", "kind", "path", "parent", "archived", "created_at", "updated_at"],
  categories: ["name", "slug", "kind", "description", "fields", "archived", "created_at", "updated_at"],
  mileage: [
    "date",
    "driver",
    "project",
    "vehicle",
    "from",
    "stops",
    "to",
    "purpose",
    "round_trip",
    "odometer_start",
    "odometer_end",
    "distance",
    "unit",
    "rate",
    "currency",
    "reimbursement",
    "tolls_parking",
    "status",
    "submitted_at",
    "decided_at",
    "paid_at",
    "notes",
  ],
  time_entries: [
    "date",
    "person",
    "project",
    "task",
    "hours",
    "minutes",
    "billable",
    "hourly_cost",
    "currency",
    "labor_cost",
    "status",
    "notes",
  ],
  projects: [
    "name",
    "code",
    "status",
    "owner",
    "start_date",
    "due_date",
    "completed_at",
    "cost_center",
    "locations",
    "members",
    "budget",
    "currency",
    "linked_assets",
    "linked_invoices",
    "linked_tickets",
    "archived",
    "created_at",
    "updated_at",
  ],
  hardware_refresh: [
    "fiscal_year", "fiscal_quarter", "cost_center", "currency", "replacement_cost", "annual_budget",
    "due_date", "asset_tag", "name", "category", "basis", "months_after_purchase", "price_source",
  ],
  asset_sales: [
    "sold_date",
    "asset_tag",
    "name",
    "category",
    "serial",
    "buyer",
    "buyer_email",
    "buyer_type",
    "cost_center",
    "purchase_cost",
    "purchase_currency",
    "sale_price",
    "currency",
    "wipe_method",
    "wipe_confirmed",
    "wipe_certificate",
    "receipt_reference",
    "receipt_status",
    "recorded_by",
    "notes",
  ],
  // Sectioned; see MONTH_END_SECTIONS in monthEnd.ts.
  month_end: [],
  gl_depreciation: [
    "date",
    "period",
    "cost_center",
    "category",
    "asset_tag",
    "asset_name",
    "depreciation_method",
    "debit_account",
    "credit_account",
    "depreciation_expense",
    "accumulated_depreciation",
    "ending_book_value",
    "currency",
  ],
  mileage_report: [
    "date",
    "project",
    "vehicle",
    "from",
    "via",
    "to",
    "round_trip",
    "purpose",
    "odometer_start",
    "odometer_end",
    "distance",
    "unit",
    "rate",
    "reimbursement",
    "tolls_parking",
    "currency",
    "status",
    "paid_date",
    "notes",
  ],
  time_report: ["date", "project", "task", "hours", "billable", "hourly_cost", "labor_cost", "currency", "status", "notes"],
};

/** Rows in one file. Past this the file stops and says so. */
export const EXPORT_MAX_ROWS = 50_000;
/** Records one background page reads. */
export const EXPORT_PAGE_SIZE = 200;
/** A finished file is downloadable for this long, then it is deleted. */
export const EXPORT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Exports one person may have queued or running at once. */
export const EXPORT_MAX_ACTIVE = 3;
/** A job still running after this is shown as failed (the background run died). */
export const EXPORT_STALE_MS = 15 * 60 * 1000;

const FORMULA_START = /^[=+\-@\t\r＝＋－＠]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * Spreadsheet apps run a cell that starts with = + - @ (or a tab or carriage
 * return) as a formula. Such a cell gets a leading apostrophe so it opens as
 * text. A plain number such as -3 is left alone; it is not a formula.
 */
export function neutralizeFormula(value: string) {
  return FORMULA_START.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value;
}

/** One CSV field: formula-protected, then quoted when it needs it. */
export function csvCell(value: string) {
  const safe = neutralizeFormula(value);
  return /[",\r\n]/.test(safe) || safe !== safe.trim() ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * RFC 4180 CSV with CRLF line ends and a UTF-8 byte order mark, so Excel
 * reads accents and symbols correctly. The CSV import drops the mark.
 */
export function toCsv(headers: readonly string[], rows: readonly (readonly string[])[]) {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** `2026-11-08T14:32:05Z`: UTC, no milliseconds. */
export function exportTimestamp(ms: number) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * `nidus-northwind-assets-2026-11-08-1432-utc.csv` (or `.xlsx`). A month-end
 * report names its month: `nidus-northwind-month-end-2026-10.pdf`.
 */
export function exportFileName(
  companySlug: string,
  kind: ExportKind,
  ms: number,
  format: ExportFormat = "csv",
  period?: string,
) {
  const slug = companySlug.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "company";
  if (period) {
    return `nidus-${slug}-${kind.replace(/_/g, "-")}-${period}.${format}`;
  }
  const iso = new Date(ms).toISOString();
  const stamp = `${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
  return `nidus-${slug}-${kind}-${stamp}-utc.${format}`;
}

/* ---------------------------------- formats ---------------------------------- */

/**
 * CSV re-imports cleanly; XLSX opens in Excel with a header row, filters, and
 * real numbers (#71). PDF is a printable copy, offered for the month-end, mileage and time reports.
 */
export const EXPORT_FORMATS = ["csv", "xlsx", "pdf"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = {
  csv: "CSV",
  xlsx: "Excel (.xlsx)",
  pdf: "PDF (printable)",
};

/** The formats one kind of export can be written as. */
export function exportFormatsFor(kind: ExportKind): readonly ExportFormat[] {
  return kind === "month_end" || exportIsPersonal(kind) ? ["xlsx", "pdf", "csv"] : ["csv", "xlsx"];
}

export function isExportFormat(value: string): value is ExportFormat {
  return (EXPORT_FORMATS as readonly string[]).includes(value);
}

/** Columns an XLSX file writes as numbers, so sums and sorting work. */
export const EXPORT_NUMERIC_COLUMNS: Record<ExportKind, readonly string[]> = {
  assets: ["purchase_cost"],
  stock: ["reorder_point", "quantity"],
  tickets: [],
  locations: [],
  categories: [],
  month_end: [],
  gl_depreciation: ["depreciation_expense", "accumulated_depreciation", "ending_book_value"],
  hardware_refresh: ["fiscal_year", "replacement_cost", "annual_budget", "months_after_purchase"],
  asset_sales: ["purchase_cost", "sale_price"],
  mileage: ["odometer_start", "odometer_end", "distance", "rate", "reimbursement", "tolls_parking"],
  time_entries: ["hours", "minutes", "hourly_cost", "labor_cost"],
  projects: ["budget", "linked_assets", "linked_invoices", "linked_tickets"],
  mileage_report: ["odometer_start", "odometer_end", "distance", "rate", "reimbursement", "tolls_parking"],
  time_report: ["hours", "hourly_cost", "labor_cost"],
};

/* --------------------------------- schedules --------------------------------- */

/** Scheduled reports (#71): an export that runs by itself on a weekly or monthly cadence. */
export const REPORT_FREQUENCIES = ["weekly", "monthly"] as const;
export type ReportFrequency = (typeof REPORT_FREQUENCIES)[number];

/** Schedules one person may keep. */
export const REPORT_SCHEDULES_PER_USER = 10;
/** Schedules one company may keep. */
export const REPORT_SCHEDULES_PER_COMPANY = 50;
/** Monthly reports run on day 1-28, so every month has the day. */
export const REPORT_MAX_DAY_OF_MONTH = 28;
export const REPORT_NAME_MAX = 80;

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export type ReportCadence = {
  frequency: ReportFrequency;
  /** 0 = Sunday. Weekly only. */
  dayOfWeek?: number;
  /** 1-28. Monthly only. */
  dayOfMonth?: number;
  /**
   * 0-23 in the company's time zone (UTC until an admin sets one). The field
   * keeps its #71 name; for a company on UTC the meaning is unchanged.
   */
  hourUtc: number;
};

/** Why a cadence is invalid, or null when it is fine. */
export function reportCadenceError(cadence: ReportCadence) {
  if (!Number.isInteger(cadence.hourUtc) || cadence.hourUtc < 0 || cadence.hourUtc > 23) {
    return "Choose an hour from 0 to 23.";
  }
  if (cadence.frequency === "weekly") {
    const day = cadence.dayOfWeek;
    if (day === undefined || !Number.isInteger(day) || day < 0 || day > 6) return "Choose a day of the week.";
  } else {
    const day = cadence.dayOfMonth;
    if (day === undefined || !Number.isInteger(day) || day < 1 || day > REPORT_MAX_DAY_OF_MONTH) {
      return `Choose a day of the month from 1 to ${REPORT_MAX_DAY_OF_MONTH}.`;
    }
  }
  return null;
}

/**
 * The first run strictly after `after` (ms), with the day and hour read as
 * wall-clock time in `timeZone`. The cadence must be valid.
 */
export function nextReportRun(cadence: ReportCadence, after: number, timeZone = DEFAULT_TIME_ZONE) {
  const from = zonedParts(after, timeZone);
  if (cadence.frequency === "weekly") {
    const shift = ((cadence.dayOfWeek ?? 1) - from.weekday + 7) % 7;
    let at = zonedToUtc(timeZone, from.year, from.month - 1, from.day + shift, cadence.hourUtc);
    if (at <= after) at = zonedToUtc(timeZone, from.year, from.month - 1, from.day + shift + 7, cadence.hourUtc);
    return at;
  }
  const day = cadence.dayOfMonth ?? 1;
  let at = zonedToUtc(timeZone, from.year, from.month - 1, day, cadence.hourUtc);
  if (at <= after) at = zonedToUtc(timeZone, from.year, from.month, day, cadence.hourUtc);
  return at;
}

function ordinal(n: number) {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${tail}`;
}

/** "Every Monday at 13:00 UTC", "Monthly on the 1st at 06:00 America/Chicago". */
export function describeReportCadence(cadence: ReportCadence, timeZone = DEFAULT_TIME_ZONE) {
  const hour = `${String(cadence.hourUtc).padStart(2, "0")}:00 ${timeZone}`;
  return cadence.frequency === "weekly"
    ? `Every ${WEEKDAY_NAMES[cadence.dayOfWeek ?? 1]} at ${hour}`
    : `Monthly on the ${ordinal(cadence.dayOfMonth ?? 1)} at ${hour}`;
}

/** A stored custom field value (`valueJson`) as one cell. */
export function customFieldCell(valueJson: string) {
  let value: unknown;
  try {
    value = JSON.parse(valueJson);
  } catch {
    return valueJson;
  }
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "boolean") {
    return value ? "yes" : "no";
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item)).join("; ");
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

/** Whole minor units as a 2-decimal amount, the form the import reads (129900 → 1299.00). */
export function minorToAmount(minor: number) {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.round(minor));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
