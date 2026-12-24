/**
 * Month-end report (#72). For one finished calendar month in the company's
 * time zone (UTC until an admin sets one; see timeZone.ts) it lists the
 * invoices dated in the month, what came in (stock received or returned,
 * assets added or returned), where things went (stock issued or moved, assets
 * assigned, moved or archived), and what the company held at the end of the
 * month with its recorded value, holder or location, and invoices.
 *
 * Values are the costs recorded today (Nidus keeps no cost history), so a
 * report regenerated after a cost edit shows the new cost. Quantities, holders
 * and locations are rebuilt from movement, custody and transfer history, so
 * they stay the same when the report is regenerated later. Nothing is made
 * up: a missing cost, invoice, holder or location is left blank.
 *
 * The convex side reads the rows (monthEndReport.ts); this module formats
 * them as CSV, XLSX and a printable PDF.
 */

import { csvCell } from "./dataExport";
import { DEFAULT_TIME_ZONE, zonedParts, zonedStamp, zonedToUtc } from "./timeZone";
import { toXlsxWorkbook } from "./xlsx";

/* ---------------------------------- periods ---------------------------------- */

/** `YYYY-MM`. */
const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;
/** Earliest month a report can cover. */
const FIRST_YEAR = 2000;

const MONTH_NAMES = [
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

function periodText(year: number, monthIndex: number) {
  const date = new Date(Date.UTC(year, monthIndex, 1));
  return date.toISOString().slice(0, 7);
}

/** The calendar month holding `ms` in `timeZone`, as `YYYY-MM`. */
export function monthPeriodOf(ms: number, timeZone = DEFAULT_TIME_ZONE) {
  const p = zonedParts(ms, timeZone);
  return periodText(p.year, p.month - 1);
}

/** The month before the one holding `ms` in `timeZone`: what a run on the 1st reports on. */
export function previousMonthPeriod(ms: number, timeZone = DEFAULT_TIME_ZONE) {
  const p = zonedParts(ms, timeZone);
  return periodText(p.year, p.month - 2);
}

export function isMonthPeriod(value: string) {
  return PERIOD.test(value);
}

/** `[start, end)` in ms: midnight on the 1st to midnight on the next 1st, in `timeZone`. The period must be valid. */
export function monthPeriodRange(period: string, timeZone = DEFAULT_TIME_ZONE) {
  const match = PERIOD.exec(period);
  if (!match) throw new Error(`Invalid month: ${period}`);
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  return { start: zonedToUtc(timeZone, year, month, 1), end: zonedToUtc(timeZone, year, month + 1, 1) };
}

/**
 * Why a month cannot be reported on, or null when it can. The current month
 * can be printed too (it covers what is dated so far); a month that has not
 * started yet cannot.
 */
export function monthPeriodError(period: string, now: number, timeZone = DEFAULT_TIME_ZONE) {
  const match = PERIOD.exec(period);
  if (!match || Number(match[1]) < FIRST_YEAR) return "Choose a month.";
  if (monthPeriodRange(period, timeZone).start > now) return "Choose a month that has started.";
  return null;
}

/** "October 2026". */
export function monthPeriodLabel(period: string) {
  const match = PERIOD.exec(period);
  if (!match) return period;
  return `${MONTH_NAMES[Number(match[2]) - 1]} ${match[1]}`;
}

/** The last `count` finished months in `timeZone`, newest first. */
export function recentMonthPeriods(now: number, count = 24, timeZone = DEFAULT_TIME_ZONE) {
  const p = zonedParts(now, timeZone);
  return Array.from({ length: count }, (_, i) => periodText(p.year, p.month - 2 - i));
}

/** The current month, then the last `count - 1` finished months, newest first: what a report can print. */
export function reportMonthPeriods(now: number, count = 24, timeZone = DEFAULT_TIME_ZONE) {
  return [monthPeriodOf(now, timeZone), ...recentMonthPeriods(now, count - 1, timeZone)];
}

/* --------------------------------- sections --------------------------------- */

export const MONTH_END_SECTION_KEYS = ["invoices", "received", "out", "received_out", "sales", "assets", "stock"] as const;
export type MonthEndSectionKey = (typeof MONTH_END_SECTION_KEYS)[number];

type SectionSpec = {
  title: string;
  description: string;
  columns: readonly string[];
  /** Columns an XLSX file writes as numbers. */
  numeric: readonly string[];
};

export const MONTH_END_SECTIONS: Record<MonthEndSectionKey, SectionSpec> = {
  invoices: {
    title: "Invoices",
    description:
      "Invoices dated in the month (or uploaded in it, when the invoice has no date). `file` is where the invoice is in the download.",
    columns: ["invoice_number", "invoice_date", "vendor", "amount", "currency", "linked_assets", "linked_stock", "file_name", "file"],
    numeric: ["amount"],
  },
  received: {
    title: "Received",
    description:
      "Stock received or returned, and assets added or returned, during the month. `invoice` is the invoice the receipt was recorded against; `invoice_file` is where it is in the download, when that invoice is dated in the month.",
    columns: [
      "date",
      "type",
      "reference",
      "name",
      "quantity",
      "unit_cost",
      "value",
      "currency",
      "location",
      "from",
      "invoice",
      "invoice_file",
      "by",
      "note",
    ],
    numeric: ["quantity", "unit_cost", "value"],
  },
  out: {
    title: "Issued from older stock",
    description:
      "What went out to staff this month from stock received before the month: stock issued and assets assigned. Each issue is traced to the receipt it came from (first in, first out), with that receipt's date and invoice; an issue drawn from two receipts is two rows. Items received this month are under Received and issued.",
    columns: [
      "date",
      "type",
      "reference",
      "name",
      "quantity",
      "unit_cost",
      "value",
      "currency",
      "received_date",
      "invoice",
      "invoice_file",
      "from_location",
      "given_to",
      "given_to_email",
      "cost_center",
      "by",
      "note",
    ],
    numeric: ["quantity", "unit_cost", "value"],
  },
  received_out: {
    title: "Received and issued",
    description:
      "Each stock receipt and asset added this month, with its invoice, and what of it went out to staff this month (first in, first out). A receipt with nothing out shows one row. `invoice_file` is set for a row with something out, or when the invoice is dated in the month.",
    columns: [
      "reference",
      "name",
      "type",
      "received_date",
      "received_quantity",
      "unit_cost",
      "currency",
      "invoice",
      "invoice_file",
      "out_date",
      "out_quantity",
      "out_value",
      "given_to",
      "given_to_email",
      "cost_center",
      "by",
      "note",
    ],
    numeric: ["received_quantity", "unit_cost", "out_quantity", "out_value"],
  },
  sales: {
    title: "Asset sales",
    description: "Assets sold (buyouts and resales) during the month, with buyer, sale price, wipe confirmation, and receipt status.",
    columns: [
      "date",
      "asset_tag",
      "name",
      "serial",
      "buyer",
      "buyer_email",
      "cost_center",
      "sale_price",
      "currency",
      "wipe_method",
      "wipe_confirmed",
      "wipe_certificate",
      "receipt_reference",
      "receipt_status",
      "by",
      "note",
    ],
    numeric: ["sale_price"],
  },
  assets: {
    title: "Assets at month end",
    description: "Assets the company held on the last day of the month, with the person holding each or where it was stored.",
    columns: [
      "asset_tag",
      "name",
      "category",
      "purchase_date",
      "cost",
      "currency",
      "held_by",
      "held_by_email",
      "location",
      "invoices",
      "note",
    ],
    numeric: ["cost"],
  },
  stock: {
    title: "Stock at month end",
    description: "Stock on hand at each location on the last day of the month.",
    columns: ["sku", "name", "location", "quantity", "unit_cost", "value", "currency", "invoices"],
    numeric: ["quantity", "unit_cost", "value"],
  },
};

export type MonthEndRows = Record<MonthEndSectionKey, string[][]>;

/** Folder in the month-end download that holds the invoice files. */
export const MONTH_END_INVOICE_FOLDER = "invoices";

function safePart(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
}

/**
 * Where one invoice goes in the month-end download:
 * `invoices/2026-10-02_INV-1001.pdf`. Date, then the invoice number (or the
 * file's own name), keeping the file's extension. `used` makes names unique.
 */
export function monthEndInvoicePath(
  invoice: { invoiceNumber?: string; date?: string; fileName: string },
  used: Set<string>,
) {
  const dot = invoice.fileName.lastIndexOf(".");
  const ext = dot > 0 ? safePart(invoice.fileName.slice(dot + 1)).toLowerCase() : "";
  const stem = safePart(invoice.invoiceNumber || (dot > 0 ? invoice.fileName.slice(0, dot) : invoice.fileName)) || "invoice";
  const base = `${MONTH_END_INVOICE_FOLDER}/${invoice.date || "undated"}_${stem}`;
  let path = ext ? `${base}.${ext}` : base;
  for (let n = 2; used.has(path.toLowerCase()); n += 1) path = ext ? `${base}-${n}.${ext}` : `${base}-${n}`;
  used.add(path.toLowerCase());
  return path;
}

export type MonthEndReport = {
  companyName: string;
  period: string;
  /** The company's zone when the report was made; months and dates follow it. */
  timeZone: string;
  generatedAt: number;
  sections: MonthEndRows;
  truncated: boolean;
};

export function emptyMonthEndRows(): MonthEndRows {
  return { invoices: [], received: [], out: [], received_out: [], sales: [], assets: [], stock: [] };
}

/** One row for a section from named values; unknown names are ignored, missing ones are blank. */
export function monthEndRow(key: MonthEndSectionKey, values: Partial<Record<string, string>>) {
  return MONTH_END_SECTIONS[key].columns.map((column) => values[column] ?? "");
}

export function monthEndRowCount(rows: MonthEndRows) {
  return MONTH_END_SECTION_KEYS.reduce((sum, key) => sum + rows[key].length, 0);
}

/** How the as-of values are worked out, printed on every format. */
export function monthEndNote(timeZone: string) {
  return `Dates and the month follow ${timeZone}. Holders, locations and stock quantities are rebuilt from history as they stood at the end of the month. Costs are the values recorded today; blank means none was recorded.`;
}

/* ---------------------------------- summary ---------------------------------- */

/** "12.50" → 1250. Blank or not a plain amount → null. */
export function amountToMinor(value: string) {
  if (!/^-?\d+(\.\d{1,2})?$/.test(value)) return null;
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = value.replace("-", "").split(".");
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return negative ? -minor : minor;
}

function minorText(minor: number) {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function column(key: MonthEndSectionKey, name: string) {
  return MONTH_END_SECTIONS[key].columns.indexOf(name);
}

/** Totals by currency for one amount column. Rows with no amount count as "not recorded". */
function totals(rows: readonly string[][], key: MonthEndSectionKey, amountColumn: string, filter?: (row: string[]) => boolean) {
  const amount = column(key, amountColumn);
  const currency = column(key, "currency");
  const byCurrency = new Map<string, number>();
  let missing = 0;
  for (const row of rows) {
    if (filter && !filter(row)) continue;
    const minor = amountToMinor(row[amount] ?? "");
    if (minor === null) {
      missing += 1;
      continue;
    }
    const code = row[currency] || "?";
    byCurrency.set(code, (byCurrency.get(code) ?? 0) + minor);
  }
  return { byCurrency: [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b)), missing };
}

export const MONTH_END_SUMMARY_COLUMNS = ["item", "count", "currency", "total"] as const;

/** One row per figure: what, how many, and the total in each currency. */
export function monthEndSummary(report: MonthEndReport): string[][] {
  const out: string[][] = [];
  const add = (label: string, count: number, sum: ReturnType<typeof totals>) => {
    if (sum.byCurrency.length === 0) {
      out.push([label, String(count), "", ""]);
    }
    for (const [currency, minor] of sum.byCurrency) {
      out.push([label, String(count), currency, minorText(minor)]);
    }
    if (sum.missing > 0 && sum.byCurrency.length > 0) {
      out.push([`${label}: no value recorded`, String(sum.missing), "", ""]);
    }
  };
  const s = report.sections;
  const typeIs = (key: MonthEndSectionKey, ...types: string[]) => {
    const index = column(key, "type");
    return (row: string[]) => types.includes(row[index] ?? "");
  };
  add("Invoices", s.invoices.length, totals(s.invoices, "invoices", "amount"));
  const received = s.received.filter(typeIs("received", "Stock received"));
  add("Stock received", received.length, totals(received, "received", "value"));
  const added = s.received.filter(typeIs("received", "Asset added"));
  add("Assets added", added.length, totals(added, "received", "value"));
  const issued = s.out.filter(typeIs("out", "Stock issued"));
  add("Stock issued from older stock", issued.length, totals(issued, "out", "value"));
  const assigned = s.out.filter(typeIs("out", "Asset assigned"));
  add("Assets assigned from older stock", assigned.length, totals(assigned, "out", "value"));
  const kind = MONTH_END_SECTIONS.received_out.columns.indexOf("type");
  const outQty = MONTH_END_SECTIONS.received_out.columns.indexOf("out_quantity");
  const wentOut = (label: string) => s.received_out.filter((row) => row[kind] === label && row[outQty] !== "");
  const freshStock = wentOut("Stock");
  add("Stock issued from this month's receipts", freshStock.length, totals(freshStock, "received_out", "out_value"));
  const freshAssets = wentOut("Asset");
  add("Assets assigned from this month's receipts", freshAssets.length, totals(freshAssets, "received_out", "out_value"));
  add("Asset sales", s.sales.length, totals(s.sales, "sales", "sale_price"));
  add("Assets at month end", s.assets.length, totals(s.assets, "assets", "cost"));
  const units = s.stock.reduce((sum, row) => sum + (Number(row[column("stock", "quantity")]) || 0), 0);
  add(`Stock at month end (${units} units)`, s.stock.length, totals(s.stock, "stock", "value"));
  return out;
}

function headerLines(report: MonthEndReport) {
  return [
    `${report.companyName} - Month-end report - ${monthPeriodLabel(report.period)}`,
    `Generated ${zonedStamp(report.generatedAt, report.timeZone)}`,
    monthEndNote(report.timeZone),
    ...(report.truncated ? ["This report stopped at the row limit; some rows are missing."] : []),
  ];
}

/* ------------------------------------ CSV ------------------------------------ */

/**
 * One CSV: a `section` column, then every section's columns. A row fills only
 * its own section's columns. Formula-protected like every export.
 */
export function monthEndCsvColumns() {
  const columns: string[] = [];
  for (const key of MONTH_END_SECTION_KEYS) {
    for (const name of MONTH_END_SECTIONS[key].columns) {
      if (!columns.includes(name)) columns.push(name);
    }
  }
  return ["section", ...columns];
}

export function monthEndCsv(report: MonthEndReport) {
  const headers = monthEndCsvColumns();
  const lines = [headers.map(csvCell).join(",")];
  for (const key of MONTH_END_SECTION_KEYS) {
    const spec = MONTH_END_SECTIONS[key];
    const positions = spec.columns.map((name) => headers.indexOf(name));
    for (const row of report.sections[key]) {
      const cells = headers.map(() => "");
      cells[0] = key;
      positions.forEach((position, i) => {
        cells[position] = row[i] ?? "";
      });
      lines.push(cells.map(csvCell).join(","));
    }
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

/* ------------------------------------ XLSX ----------------------------------- */

/** A Summary sheet, then one sheet per section. */
export function monthEndXlsx(report: MonthEndReport) {
  const about = headerLines(report).map((line) => [line, "", "", ""]);
  const summary = {
    name: "Summary",
    headers: MONTH_END_SUMMARY_COLUMNS,
    rows: [...monthEndSummary(report), ["", "", "", ""], ...about],
    numericColumns: new Set([1, 3]),
  };
  const sheets = MONTH_END_SECTION_KEYS.map((key) => {
    const spec = MONTH_END_SECTIONS[key];
    return {
      name: spec.title,
      headers: spec.columns,
      rows: report.sections[key],
      numericColumns: new Set(spec.numeric.map((name) => spec.columns.indexOf(name))),
    };
  });
  return toXlsxWorkbook([summary, ...sheets], new Date(report.generatedAt));
}

/* ------------------------------------- PDF ----------------------------------- */

const PAGE_W = 792;
const PAGE_H = 612;
const MARGIN = 36;
const MONO_SIZE = 7;
const MONO_CHAR = MONO_SIZE * 0.6;
/** Characters of monospace text across the page. */
export const PDF_LINE_CHARS = Math.floor((PAGE_W - 2 * MARGIN) / MONO_CHAR);
const COLUMN_GAP = 2;

type Line = { font: "mono" | "bold" | "regular"; size: number; text: string; before: number; tableHeader?: string };

/** PDF text is limited to printable ASCII here: accents are dropped, anything else becomes "?". */
export function pdfText(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7E]/g, "?");
}

function escapePdf(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function fit(value: string, width: number) {
  const text = pdfText(value);
  if (text.length <= width) return text.padEnd(width);
  return width <= 1 ? text.slice(0, width) : `${text.slice(0, width - 1)}~`;
}

/** Column widths that fit the page: each column as wide as it needs, the widest shrunk first. */
export function pdfColumnWidths(headers: readonly string[], rows: readonly (readonly string[])[], total = PDF_LINE_CHARS) {
  const widths = headers.map((header, c) => {
    let width = header.length;
    for (const row of rows) width = Math.max(width, pdfText(row[c] ?? "").length);
    return Math.min(Math.max(width, 3), 40);
  });
  const budget = total - COLUMN_GAP * (headers.length - 1);
  let sum = widths.reduce((a, b) => a + b, 0);
  while (sum > budget) {
    let widest = 0;
    widths.forEach((width, i) => {
      if (width > widths[widest]!) widest = i;
    });
    if (widths[widest]! <= 4) break;
    widths[widest]! -= 1;
    sum -= 1;
  }
  return widths;
}

function tableLines(headers: readonly string[], rows: readonly (readonly string[])[]): Line[] {
  const widths = pdfColumnWidths(headers, rows);
  const join = (cells: readonly string[]) =>
    widths.map((width, i) => fit(cells[i] ?? "", width)).join(" ".repeat(COLUMN_GAP)).trimEnd();
  const header = join(headers);
  const rule = "-".repeat(Math.min(header.length || 1, PDF_LINE_CHARS));
  return [
    { font: "mono", size: MONO_SIZE, text: header, before: 4 },
    { font: "mono", size: MONO_SIZE, text: rule, before: 0 },
    ...rows.map((row): Line => ({ font: "mono", size: MONO_SIZE, text: join(row), before: 0, tableHeader: `${header}\n${rule}` })),
  ];
}

/** A printable landscape PDF: header, summary, then each section as a table. */
export function monthEndPdf(report: MonthEndReport) {
  const [title, ...about] = headerLines(report);
  return tablesPdf({
    title: title!,
    about,
    tables: [
      { title: "Summary", columns: MONTH_END_SUMMARY_COLUMNS, rows: monthEndSummary(report) },
      ...MONTH_END_SECTION_KEYS.map((key) => ({
        title: `${MONTH_END_SECTIONS[key].title} (${report.sections[key].length})`,
        description: MONTH_END_SECTIONS[key].description,
        columns: MONTH_END_SECTIONS[key].columns,
        rows: report.sections[key],
      })),
    ],
    footer: `${report.companyName} - ${monthPeriodLabel(report.period)}`,
  });
}

/** One titled table in a printable PDF. An empty table prints "None.". */
export type PdfTable = {
  title: string;
  description?: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
};

/**
 * A printable landscape PDF of titled tables (month-end, mileage and time
 * reports). Text is printable ASCII (see pdfText); each page has a footer
 * with `footer` and the page number.
 */
export function tablesPdf(doc: { title: string; about: readonly string[]; tables: readonly PdfTable[]; footer: string }) {
  const lines: Line[] = [];
  lines.push({ font: "bold", size: 14, text: doc.title, before: 0 });
  for (const line of doc.about) lines.push({ font: "regular", size: 8, text: line, before: 2 });
  doc.tables.forEach((table, index) => {
    lines.push({ font: "bold", size: 11, text: table.title, before: index === 0 ? 12 : 14 });
    if (table.description) lines.push({ font: "regular", size: 8, text: table.description, before: 2 });
    if (table.rows.length === 0) {
      lines.push({ font: "regular", size: 8, text: "None.", before: 4 });
    } else {
      lines.push(...tableLines(table.columns, table.rows));
    }
  });

  // Lay lines onto pages; a table that breaks repeats its header on the next page.
  const pages: Array<Array<{ line: Line; y: number }>> = [[]];
  const top = PAGE_H - MARGIN;
  const bottom = MARGIN + 14;
  let y = top;
  for (const line of lines) {
    const step = line.before + line.size + 2;
    if (y - step < bottom && pages[pages.length - 1]!.length > 0) {
      pages.push([]);
      y = top;
      if (line.tableHeader) {
        for (const text of line.tableHeader.split("\n")) {
          y -= MONO_SIZE + 2;
          pages[pages.length - 1]!.push({ line: { font: "mono", size: MONO_SIZE, text, before: 0 }, y });
        }
      }
      y -= line.size + 2;
    } else {
      y -= step;
    }
    pages[pages.length - 1]!.push({ line, y });
  }

  const fontRef = { mono: "F1", bold: "F2", regular: "F3" } as const;
  const footerLabel = pdfText(doc.footer);
  const streams = pages.map((page, index) => {
    const commands = page.map(
      ({ line, y: at }) => `BT /${fontRef[line.font]} ${line.size} Tf ${MARGIN} ${at.toFixed(1)} Td (${escapePdf(pdfText(line.text))}) Tj ET`,
    );
    commands.push(
      `BT /F3 7 Tf ${MARGIN} ${MARGIN - 4} Td (${escapePdf(`${footerLabel} - page ${index + 1} of ${pages.length}`)}) Tj ET`,
    );
    return commands.join("\n");
  });

  const objects: string[] = [];
  const pageIds = streams.map((_, i) => 6 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Count ${streams.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  objects[5] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  streams.forEach((stream, i) => {
    const pageId = pageIds[i]!;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${pageId + 1} 0 R ` +
      "/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> >>";
    objects[pageId + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });

  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = body.length;
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    body += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return body;
}
