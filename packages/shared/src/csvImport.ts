/**
 * CSV import for assets and stock (issue #62). The column lists here are the
 * single source for the downloadable templates, the on-page column reference,
 * and the server-side header check, so the template always matches what an
 * import accepts.
 */

import {
  ASSET_CONDITIONS,
  ASSET_CONDITION_LABELS,
  ASSET_OWNERSHIP,
  ASSET_OWNERSHIP_LABELS,
  ASSET_STATUSES,
  ASSET_STATUS_LABELS,
} from "./model";

export type ImportKind = "assets" | "stock";

/** Rows after the header. One import is one Convex transaction, so it stays small. */
export const CSV_IMPORT_MAX_ROWS = 500;
/** Characters of CSV text (about 1 MB). */
export const CSV_IMPORT_MAX_CHARS = 1_000_000;
/** Most issues a preview or failed commit returns. */
export const CSV_IMPORT_MAX_ISSUES = 200;
/** Header prefix for an asset or stock category custom field, e.g. `field:ram_gb`. */
export const CUSTOM_FIELD_COLUMN_PREFIX = "field:";
/** Header prefix for a stock record-type custom field, e.g. `record_field:supplier_code`. */
export const RECORD_FIELD_COLUMN_PREFIX = "record_field:";

export type ImportColumn = {
  key: string;
  /** `always`: every row. `create`: rows that make a new record. */
  required: "always" | "create" | null;
  description: string;
};

export const ASSET_IMPORT_COLUMNS: readonly ImportColumn[] = [
  {
    key: "asset_tag",
    required: "always",
    description: "Matches an existing asset to update it; otherwise a new asset gets this tag. Letters, numbers, and . _ / -.",
  },
  { key: "name", required: "create", description: "Up to 120 characters." },
  { key: "category", required: "create", description: "Asset category name or slug." },
  {
    key: "status",
    required: null,
    description: `One of ${ASSET_STATUSES.filter((status) => status !== "assigned").join(", ")}. New assets default to in_stock. Assigned is set only by a custody handoff.`,
  },
  {
    key: "condition",
    required: null,
    description: `One of ${ASSET_CONDITIONS.join(", ")}. New assets default to unknown.`,
  },
  { key: "location", required: null, description: "Location code (HQ-1), path (/hq/room-101), or a unique name." },
  { key: "make", required: null, description: "Manufacturer." },
  { key: "model", required: null, description: "Model name or number." },
  { key: "serial", required: null, description: "Primary serial number." },
  { key: "additional_serials", required: null, description: "More serials, separated by semicolons. Up to 8 serials in all." },
  { key: "purchase_date", required: null, description: "YYYY-MM-DD." },
  { key: "purchase_cost", required: null, description: "Amount with up to two decimals, e.g. 1299.00. Needs a currency." },
  { key: "currency", required: null, description: "3-letter ISO code, e.g. USD." },
  { key: "vendor", required: null, description: "Where it was bought." },
  { key: "warranty_expires", required: null, description: "YYYY-MM-DD." },
  {
    key: "ownership",
    required: null,
    description: `One of ${ASSET_OWNERSHIP.join(", ")}. New assets default to owned. Only owned assets depreciate.`,
  },
  { key: "notes", required: null, description: "Free text." },
];

export const STOCK_IMPORT_COLUMNS: readonly ImportColumn[] = [
  {
    key: "sku",
    required: "always",
    description: "Matches an existing stock item to update it; otherwise a new item gets this SKU. Letters, numbers, and . _ / -.",
  },
  { key: "name", required: "create", description: "Up to 80 characters." },
  { key: "unit", required: null, description: "Up to 20 characters. New items default to each." },
  { key: "description", required: null, description: "Up to 400 characters." },
  { key: "category", required: null, description: "Stock category name or slug." },
  {
    key: "reorder_point",
    required: null,
    description: "Whole number. The item shows as low at or below it. Write default to use the company default again.",
  },
  {
    key: "location",
    required: null,
    description: "Location code (HQ-1), path (/hq/room-101), or a unique name. Needed with quantity. One row per SKU and location.",
  },
  {
    key: "quantity",
    required: null,
    description: "On-hand count at that location, a whole number. The import sets on-hand to this with an adjustment movement.",
  },
];

export function importColumns(kind: ImportKind) {
  return kind === "assets" ? ASSET_IMPORT_COLUMNS : STOCK_IMPORT_COLUMNS;
}

/** Header row for a template. Custom field keys become `field:<key>` columns (assets only). */
export function importTemplateCsv(kind: ImportKind, customFieldKeys: readonly string[] = []) {
  const headers = importColumns(kind).map((column) => column.key);
  for (const key of [...new Set(customFieldKeys)].sort()) {
    headers.push(`${CUSTOM_FIELD_COLUMN_PREFIX}${key}`);
  }
  return `${headers.map(csvField).join(",")}\r\n`;
}

/** Quote a CSV field when it needs it. */
function csvField(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export type CsvParse = { ok: true; records: string[][] } | { ok: false; error: string; row: number };

/**
 * RFC 4180 CSV: comma separated, double quotes escape, CRLF or LF line ends,
 * newlines allowed inside quotes. A leading UTF-8 BOM is dropped. `row` on an
 * error is the 1-based record number, which is the spreadsheet row.
 */
export function parseCsv(text: string): CsvParse {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let fieldStarted = false;
  let index = 0;
  const endField = () => {
    record.push(field);
    field = "";
    fieldStarted = false;
  };
  const endRecord = () => {
    endField();
    records.push(record);
    record = [];
  };
  while (index < input.length) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        const next = input[index];
        if (next !== undefined && next !== "," && next !== "\r" && next !== "\n") {
          return { ok: false, error: "A closing quote must end the field.", row: records.length + 1 };
        }
        continue;
      }
      field += char;
      index += 1;
      continue;
    }
    if (char === '"' && !fieldStarted) {
      // A quote inside an unquoted field (27" monitor) is kept as text below.
      quoted = true;
      fieldStarted = true;
      index += 1;
      continue;
    }
    if (char === ",") {
      endField();
      index += 1;
      continue;
    }
    if (char === "\r" || char === "\n") {
      endRecord();
      index += char === "\r" && input[index + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += char;
    fieldStarted = true;
    index += 1;
  }
  if (quoted) {
    return { ok: false, error: "A quoted field is never closed.", row: records.length + 1 };
  }
  if (field.length > 0 || fieldStarted || record.length > 0) {
    endRecord();
  }
  return { ok: true, records };
}

export type ImportIssue = {
  /** Spreadsheet row (header is row 1). Null for a file-level problem. */
  row: number | null;
  /** Header name the problem is in, when it is one cell. */
  column: string | null;
  message: string;
};

export type ImportRow = {
  /** Spreadsheet row number. */
  row: number;
  /** Standard columns, trimmed. A column absent from the file is absent here. */
  values: Record<string, string>;
  /** `field:<key>` columns by key, trimmed. */
  custom: Record<string, string>;
  /** `record_field:<key>` columns by key, trimmed (stock imports). */
  recordCustom?: Record<string, string>;
};

export type ImportTable =
  | { ok: true; columns: string[]; customKeys: string[]; rows: ImportRow[] }
  | { ok: false; issues: ImportIssue[] };

/**
 * Parse and check the header of an import file. Header names are matched
 * case-insensitively, and spaces or dashes count as underscores. Unknown
 * columns are an error so a typo does not silently drop a value. Blank
 * rows are skipped.
 */
export function readImportTable(kind: ImportKind, text: string): ImportTable {
  if (text.length > CSV_IMPORT_MAX_CHARS) {
    return fileIssue(`The file is larger than ${Math.round(CSV_IMPORT_MAX_CHARS / 1000)} KB. Split it into smaller files.`);
  }
  const parsed = parseCsv(text);
  if (!parsed.ok) {
    return { ok: false, issues: [{ row: parsed.row, column: null, message: parsed.error }] };
  }
  const [header, ...body] = parsed.records;
  if (!header || header.every((cell) => cell.trim() === "")) {
    return fileIssue("The file is empty. The first row must be the column names from the template.");
  }
  const known = new Set(importColumns(kind).map((column) => column.key));
  const issues: ImportIssue[] = [];
  const columns: string[] = [];
  const seen = new Set<string>();
  header.forEach((raw, index) => {
    const name = normalizeHeader(raw);
    columns.push(name);
    if (!name) {
      issues.push({ row: 1, column: null, message: `Column ${index + 1} has no name.` });
      return;
    }
    if (seen.has(name)) {
      issues.push({ row: 1, column: name, message: `Column ${name} appears twice.` });
      return;
    }
    seen.add(name);
    if (name.startsWith(CUSTOM_FIELD_COLUMN_PREFIX)) {
      if (!/^[a-z][a-z0-9_]{0,40}$/.test(name.slice(CUSTOM_FIELD_COLUMN_PREFIX.length))) {
        issues.push({ row: 1, column: name, message: `${name} is not a valid custom field column.` });
      }
      return;
    }
    if (name.startsWith(RECORD_FIELD_COLUMN_PREFIX)) {
      if (kind !== "stock") {
        issues.push({ row: 1, column: name, message: "Asset imports do not use record_field: columns." });
      } else if (!/^[a-z][a-z0-9_]{0,40}$/.test(name.slice(RECORD_FIELD_COLUMN_PREFIX.length))) {
        issues.push({ row: 1, column: name, message: `${name} is not a valid record field column.` });
      }
      return;
    }
    if (!known.has(name)) {
      issues.push({ row: 1, column: name, message: `Unknown column ${name}. Use the column names from the template.` });
    }
  });
  for (const column of importColumns(kind)) {
    if (column.required === "always" && !seen.has(column.key)) {
      issues.push({ row: 1, column: column.key, message: `The ${column.key} column is missing.` });
    }
  }
  if (issues.length > 0) {
    return { ok: false, issues };
  }

  const rows: ImportRow[] = [];
  body.forEach((cells, index) => {
    const row = index + 2;
    if (cells.every((cell) => cell.trim() === "")) {
      return;
    }
    if (cells.length > columns.length && cells.slice(columns.length).some((cell) => cell.trim() !== "")) {
      issues.push({ row, column: null, message: `This row has ${cells.length} values but the header has ${columns.length} columns.` });
      return;
    }
    const values: Record<string, string> = {};
    const custom: Record<string, string> = {};
    const recordCustom: Record<string, string> = {};
    let hasRecordCustom = false;
    columns.forEach((name, column) => {
      const value = (cells[column] ?? "").trim();
      if (name.startsWith(CUSTOM_FIELD_COLUMN_PREFIX)) {
        custom[name.slice(CUSTOM_FIELD_COLUMN_PREFIX.length)] = value;
      } else if (name.startsWith(RECORD_FIELD_COLUMN_PREFIX)) {
        recordCustom[name.slice(RECORD_FIELD_COLUMN_PREFIX.length)] = value;
        hasRecordCustom = true;
      } else {
        values[name] = value;
      }
    });
    rows.push({ row, values, custom, ...(hasRecordCustom ? { recordCustom } : {}) });
  });
  if (rows.length === 0 && issues.length === 0) {
    return fileIssue("The file has a header but no rows to import.");
  }
  if (rows.length > CSV_IMPORT_MAX_ROWS) {
    return fileIssue(`The file has ${rows.length} rows. One import takes at most ${CSV_IMPORT_MAX_ROWS}; split it into smaller files.`);
  }
  if (issues.length > 0) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    columns,
    customKeys: columns
      .filter((name) => name.startsWith(CUSTOM_FIELD_COLUMN_PREFIX))
      .map((name) => name.slice(CUSTOM_FIELD_COLUMN_PREFIX.length)),
    rows,
  };
}

function fileIssue(message: string): ImportTable {
  return { ok: false, issues: [{ row: null, column: null, message }] };
}

function normalizeHeader(raw: string) {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith(CUSTOM_FIELD_COLUMN_PREFIX)) {
    return `${CUSTOM_FIELD_COLUMN_PREFIX}${trimmed.slice(CUSTOM_FIELD_COLUMN_PREFIX.length).trim()}`;
  }
  return trimmed.replace(/[\s-]+/g, "_");
}

/** `YYYY-MM-DD` to UTC midnight in ms, the same as the asset form. Null when not a real date. */
export function parseImportDate(raw: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return null;
  }
  const ms = Date.parse(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== raw) {
    return null;
  }
  return ms;
}

/** Whole minor units for a 2-decimal amount (`1,299.50` and `$` are not accepted). Null when invalid. */
export function parseImportMoney(raw: string) {
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(raw)) {
    return null;
  }
  const [major, fraction = ""] = raw.split(".");
  return Number(major) * 100 + Number(fraction.padEnd(2, "0"));
}

/** Whole number in [min, max]. Null when invalid. */
export function parseImportWhole(raw: string, min: number, max: number) {
  if (!/^-?\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

export function parseImportBoolean(raw: string) {
  const value = raw.toLowerCase();
  if (["yes", "y", "true", "1"].includes(value)) {
    return true;
  }
  if (["no", "n", "false", "0"].includes(value)) {
    return false;
  }
  return null;
}

/** Accepts the stored key (`in_repair`) or the label (`In repair`), any case. */
export function parseImportStatus(raw: string) {
  return matchEnum(raw, ASSET_STATUSES, ASSET_STATUS_LABELS);
}

export function parseImportCondition(raw: string) {
  return matchEnum(raw, ASSET_CONDITIONS, ASSET_CONDITION_LABELS);
}

export function parseImportOwnership(raw: string) {
  return matchEnum(raw, ASSET_OWNERSHIP, ASSET_OWNERSHIP_LABELS);
}

function matchEnum<T extends string>(raw: string, values: readonly T[], labels: Record<T, string>): T | null {
  const wanted = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  for (const value of values) {
    if (value === wanted || labels[value].toLowerCase().replace(/[\s-]+/g, "_") === wanted) {
      return value;
    }
  }
  return null;
}
