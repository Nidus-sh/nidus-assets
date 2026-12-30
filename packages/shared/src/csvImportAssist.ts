/**
 * CSV mapping, per-column cleanup, before/after diffing, and likely-duplicate
 * detection before inventory dry-run imports (#218).
 *
 * Pure deterministic logic shared by web, Expo mobile, and Convex actions so
 * AI suggestions are always grounded to valid Nidus import columns, leading
 * zeros are strictly preserved as text, ambiguous headers and ambiguous dates
 * require explicit confirmation or override, and the output feeds straight
 * into the existing `previewAssets` / `previewStock` and all-or-nothing
 * `commitAssets` / `commitStock` pipeline.
 */

import { canonicalAssetTag, canonicalSku } from "./catalog";
import {
  CSV_IMPORT_MAX_CHARS,
  CSV_IMPORT_MAX_ROWS,
  CUSTOM_FIELD_COLUMN_PREFIX,
  RECORD_FIELD_COLUMN_PREFIX,
  importColumns,
  parseCsv,
  parseImportBoolean,
  parseImportCondition,
  parseImportDate,
  parseImportMoney,
  parseImportOwnership,
  parseImportStatus,
  parseImportWhole,
  readImportTable,
  type ImportKind,
} from "./csvImport";
import { normalizeSerial } from "./ids";

/** Max non-empty data rows sent to an AI provider for mapping suggestions. */
export const CSV_IMPORT_ASSIST_SAMPLE_ROWS = 10;
/** Max columns analyzed in one CSV file. */
export const CSV_IMPORT_ASSIST_MAX_COLUMNS = 60;
/** Max characters per sample cell sent to an AI provider. */
export const CSV_IMPORT_ASSIST_MAX_CELL_CHARS = 120;
/** Max changed/warned cells returned in the before/after change list. */
export const CSV_IMPORT_ASSIST_MAX_PREVIEW_CHANGES = 80;
/** Max rows included in the mapped preview table. */
export const CSV_IMPORT_ASSIST_PREVIEW_TABLE_ROWS = 12;

export const CSV_IMPORT_ASSIST_DATE_FORMATS = [
  "none",
  "auto",
  "mdy",
  "dmy",
  "iso_slash",
  "month_name",
] as const;

export type CsvDateFormatMode = (typeof CSV_IMPORT_ASSIST_DATE_FORMATS)[number];

export const CSV_IMPORT_ASSIST_DATE_FORMAT_LABELS: Record<CsvDateFormatMode, string> = {
  none: "Keep as-is",
  auto: "Auto-detect",
  mdy: "MM/DD/YYYY (US)",
  dmy: "DD/MM/YYYY (Day first)",
  iso_slash: "YYYY/MM/DD or timestamp",
  month_name: "Month name (Jan 15, 2026)",
};

export const CSV_IMPORT_ASSIST_CONFIDENCES = ["clear", "ambiguous", "unmapped"] as const;
export type CsvMappingConfidence = (typeof CSV_IMPORT_ASSIST_CONFIDENCES)[number];

/**
 * Columns whose values frequently start with leading zeros (`00123`, `00045`)
 * and must NEVER undergo numeric parsing or comma/zero stripping.
 */
export const LEADING_ZERO_SENSITIVE_COLUMNS = new Set([
  "asset_tag",
  "sku",
  "serial",
  "additional_serials",
  "location",
]);

const STANDARD_DATE_COLUMNS = new Set(["purchase_date", "warranty_expires"]);
const STANDARD_ENUM_COLUMNS = new Set(["status", "condition", "ownership"]);
const STANDARD_WHOLE_COLUMNS = new Set(["quantity", "reorder_point"]);
const STANDARD_UPPERCASE_COLUMNS = new Set(["currency", "asset_tag", "sku"]);

export type CsvTargetField = {
  key: string;
  label: string;
  required: "always" | "create" | null;
  kind: "standard" | "category_field" | "record_field";
  fieldType?: string;
  description?: string;
};

export type CsvParsedRow = {
  /** 1-based spreadsheet row number (header is row 1). */
  row: number;
  cells: string[];
};

export type CsvExtractedTable =
  | {
      ok: true;
      headers: string[];
      rows: CsvParsedRow[];
      truncatedColumns: boolean;
      exceedsRowLimit: boolean;
    }
  | {
      ok: false;
      row: number | null;
      error: string;
    };

export type CsvPreviewSample = {
  headers: string[];
  totalRows: number;
  sampleRows: string[][];
  rowNumbers: number[];
};

export type CsvColumnCleanup = {
  trimWhitespace: boolean;
  dateFormat: CsvDateFormatMode;
  stripCurrency: boolean;
  normalizeEnum: boolean;
  uppercase: boolean;
  splitSerials: boolean;
  stripCommasWhole: boolean;
};

export type CsvColumnPlan = {
  sourceIndex: number;
  sourceHeader: string;
  targetColumn: string | null;
  confidence: CsvMappingConfidence;
  reason: string | null;
  suggestedAlternatives: string[];
  cleanup: CsvColumnCleanup;
  leadingZeroCount: number;
  scientificNotationCount: number;
  ambiguousDateCount: number;
};

export type CsvAssistSuggestion = {
  summary: string;
  columns: CsvColumnPlan[];
  warnings: string[];
  duplicateHints: string[];
};

export type RawCsvColumnSuggestion = {
  sourceIndex: number;
  targetColumn: string | null;
  confidence: CsvMappingConfidence;
  reason?: string;
  suggestedAlternatives?: string[];
  trimWhitespace?: boolean;
  dateFormat?: CsvDateFormatMode;
  stripCurrency?: boolean;
  normalizeEnum?: boolean;
  uppercase?: boolean;
  splitSerials?: boolean;
  stripCommasWhole?: boolean;
};

export type RawCsvAssistSuggestion = {
  summary?: string;
  columns?: RawCsvColumnSuggestion[];
  warnings?: string[];
  duplicateHints?: string[];
};

export type CsvCellChange = {
  row: number;
  sourceIndex: number;
  sourceHeader: string;
  targetColumn: string;
  before: string;
  after: string;
  note: string | null;
  warning: boolean;
  overridden: boolean;
};

export type CsvCellOverrideMap = Record<string, string>;

export type CsvDuplicateFlag = {
  id: string;
  severity: "error" | "warning";
  scope: "in_file" | "existing_record";
  kind:
    | "exact_key"
    | "near_key"
    | "exact_serial"
    | "stock_sku_location"
    | "existing_tag"
    | "existing_alias"
    | "existing_serial"
    | "existing_sku";
  rows: number[];
  value: string;
  relatedValue?: string;
  message: string;
};

export type CsvColumnInferredDateFormat = "mdy" | "dmy" | "iso" | "month_name" | "mixed" | "ambiguous" | null;

export type CsvColumnStats = {
  changedCount: number;
  warningCount: number;
  leadingZeroCount: number;
  scientificNotationCount: number;
  ambiguousDateCount: number;
  inferredDateFormat: CsvColumnInferredDateFormat;
};

export type CsvPreviewRowCell = {
  sourceIndex: number;
  sourceHeader: string;
  targetColumn: string;
  before: string;
  after: string;
  changed: boolean;
  overridden: boolean;
  warning: string | null;
};

export type CsvCleanupApplication = {
  canonicalCsv: string;
  mappedColumnCount: number;
  rowCount: number;
  totalChangedCells: number;
  totalWarningCells: number;
  changes: CsvCellChange[];
  changesCapped: boolean;
  ambiguousColumns: number[];
  duplicateTargetColumns: string[];
  missingRequiredColumns: string[];
  columnStats: Record<number, CsvColumnStats>;
  warnings: string[];
  inFileDuplicates: CsvDuplicateFlag[];
  extractedKeys: Array<{ row: number; key: string }>;
  extractedSerials: Array<{ row: number; key: string | null; serial: string }>;
  previewRows: Array<{
    row: number;
    cells: CsvPreviewRowCell[];
  }>;
};

// ------------------------------------------------------------------ helpers

export function cellOverrideKey(row: number, targetColumn: string) {
  return `${row}:${targetColumn}`;
}

export function defaultColumnCleanup(): CsvColumnCleanup {
  return {
    trimWhitespace: true,
    dateFormat: "none",
    stripCurrency: false,
    normalizeEnum: false,
    uppercase: false,
    splitSerials: false,
    stripCommasWhole: false,
  };
}

/** True for strings like `00123`, `0045-A`, `012` (not `"0"` or `"0.50"`). */
export function hasLeadingZeros(raw: string): boolean {
  const value = raw.trim();
  if (!/^0\d/.test(value)) return false;
  if (/^0\.\d+$/.test(value)) return false;
  return true;
}

/** True when a spreadsheet likely coerced a long numeric tag/serial into `1.23E+11`. */
export function looksLikeScientificNotation(raw: string): boolean {
  return /^\d+(?:\.\d+)?[eE][+-]?\d+$/.test(raw.trim());
}

/** Builds the standard target list for a kind, plus optional custom/record fields. */
export function buildCsvTargetFields(
  kind: ImportKind,
  categoryFields: readonly { key: string; label: string; fieldType: string }[] = [],
  recordFields: readonly { key: string; label: string; fieldType: string }[] = [],
): CsvTargetField[] {
  const standard: CsvTargetField[] = importColumns(kind).map((column) => ({
    key: column.key,
    label: column.key.replace(/_/g, " "),
    required: column.required,
    kind: "standard",
    description: column.description,
  }));
  const custom: CsvTargetField[] = categoryFields.map((field) => ({
    key: `${CUSTOM_FIELD_COLUMN_PREFIX}${field.key}`,
    label: `${field.label} (${CUSTOM_FIELD_COLUMN_PREFIX}${field.key})`,
    required: null,
    kind: "category_field",
    fieldType: field.fieldType,
    description: `Category field (${field.fieldType})`,
  }));
  const record: CsvTargetField[] =
    kind === "stock"
      ? recordFields.map((field) => ({
          key: `${RECORD_FIELD_COLUMN_PREFIX}${field.key}`,
          label: `${field.label} (${RECORD_FIELD_COLUMN_PREFIX}${field.key})`,
          required: null,
          kind: "record_field",
          fieldType: field.fieldType,
          description: `Stock custom field (${field.fieldType})`,
        }))
      : [];
  return [...standard, ...custom, ...record];
}

export function isDateTarget(targetColumn: string | null, targets: readonly CsvTargetField[]): boolean {
  if (!targetColumn) return false;
  if (STANDARD_DATE_COLUMNS.has(targetColumn)) return true;
  return targets.find((field) => field.key === targetColumn)?.fieldType === "date";
}

export function isEnumTarget(targetColumn: string | null, targets: readonly CsvTargetField[]): boolean {
  if (!targetColumn) return false;
  if (STANDARD_ENUM_COLUMNS.has(targetColumn)) return true;
  return targets.find((field) => field.key === targetColumn)?.fieldType === "boolean";
}

export function isWholeNumberTarget(targetColumn: string | null, targets: readonly CsvTargetField[]): boolean {
  if (!targetColumn || LEADING_ZERO_SENSITIVE_COLUMNS.has(targetColumn)) return false;
  if (STANDARD_WHOLE_COLUMNS.has(targetColumn)) return true;
  return targets.find((field) => field.key === targetColumn)?.fieldType === "number";
}

export function isUppercaseTarget(targetColumn: string | null): boolean {
  return targetColumn !== null && STANDARD_UPPERCASE_COLUMNS.has(targetColumn);
}

/** Enforces safe cleanup invariants for a target column (never strips leading zeros on ID/tag/SKU/serial/location). */
export function sanitizeCleanupForTarget(
  targetColumn: string | null,
  cleanup: Partial<CsvColumnCleanup> | undefined,
  targets: readonly CsvTargetField[],
): CsvColumnCleanup {
  const base = defaultColumnCleanup();
  const trimWhitespace = cleanup?.trimWhitespace ?? base.trimWhitespace;
  if (!targetColumn) {
    return { ...base, trimWhitespace };
  }
  const leadingZeroSensitive = LEADING_ZERO_SENSITIVE_COLUMNS.has(targetColumn);
  const allowDate = !leadingZeroSensitive && isDateTarget(targetColumn, targets);
  const allowCurrency = !leadingZeroSensitive && targetColumn === "purchase_cost";
  const allowEnum = !leadingZeroSensitive && isEnumTarget(targetColumn, targets);
  const allowUppercase = isUppercaseTarget(targetColumn);
  const allowSplitSerials = targetColumn === "additional_serials";
  const allowStripCommasWhole = !leadingZeroSensitive && isWholeNumberTarget(targetColumn, targets);

  const requestedDate = cleanup?.dateFormat ?? "none";
  const dateFormat: CsvDateFormatMode =
    allowDate && CSV_IMPORT_ASSIST_DATE_FORMATS.includes(requestedDate) ? requestedDate : "none";

  return {
    trimWhitespace,
    dateFormat,
    stripCurrency: allowCurrency && Boolean(cleanup?.stripCurrency),
    normalizeEnum: allowEnum && Boolean(cleanup?.normalizeEnum),
    uppercase: allowUppercase && Boolean(cleanup?.uppercase),
    splitSerials: allowSplitSerials && Boolean(cleanup?.splitSerials),
    stripCommasWhole: allowStripCommasWhole && Boolean(cleanup?.stripCommasWhole),
  };
}

/** Parses any CSV text (arbitrary headers) while keeping raw strings and leading zeros intact. */
export function extractCsvRecords(csvText: string): CsvExtractedTable {
  if (csvText.length > CSV_IMPORT_MAX_CHARS) {
    return {
      ok: false,
      row: null,
      error: `The file is larger than ${Math.round(CSV_IMPORT_MAX_CHARS / 1000)} KB. Split it into smaller files.`,
    };
  }
  const parsed = parseCsv(csvText);
  if (!parsed.ok) {
    return { ok: false, row: parsed.row, error: parsed.error };
  }
  const [rawHeader, ...rawBody] = parsed.records;
  if (!rawHeader || rawHeader.every((cell) => cell.trim() === "")) {
    return { ok: false, row: 1, error: "The file is empty. Add a header row and at least one data row." };
  }

  const truncatedColumns = rawHeader.length > CSV_IMPORT_ASSIST_MAX_COLUMNS;
  const colCount = Math.min(rawHeader.length, CSV_IMPORT_ASSIST_MAX_COLUMNS);
  const headers = rawHeader.slice(0, colCount).map((header, index) => {
    const trimmed = header.trim();
    return trimmed || `Column ${index + 1}`;
  });

  const rows: CsvParsedRow[] = [];
  rawBody.forEach((cells, index) => {
    if (cells.every((cell) => cell.trim() === "")) {
      return;
    }
    const normalizedCells = headers.map((_, colIdx) => cells[colIdx] ?? "");
    rows.push({ row: index + 2, cells: normalizedCells });
  });

  if (rows.length === 0) {
    return { ok: false, row: null, error: "The file has a header row but no data rows." };
  }

  return {
    ok: true,
    headers,
    rows,
    truncatedColumns,
    exceedsRowLimit: rows.length > CSV_IMPORT_MAX_ROWS,
  };
}

/** Builds a bounded header + small row sample suitable for previewing or sending to an AI provider. */
export function extractCsvPreviewSample(
  extracted: Extract<CsvExtractedTable, { ok: true }>,
  maxSampleRows = CSV_IMPORT_ASSIST_SAMPLE_ROWS,
  maxCellChars = CSV_IMPORT_ASSIST_MAX_CELL_CHARS,
): CsvPreviewSample {
  const cap = Math.max(1, Math.min(maxSampleRows, CSV_IMPORT_ASSIST_SAMPLE_ROWS));
  const sliced = extracted.rows.slice(0, cap);
  return {
    headers: extracted.headers.map((header) => header.slice(0, maxCellChars)),
    totalRows: extracted.rows.length,
    sampleRows: sliced.map((item) => item.cells.map((cell) => cell.slice(0, maxCellChars))),
    rowNumbers: sliced.map((item) => item.row),
  };
}

/**
 * Returns true when an uploaded CSV either does not match the Nidus template
 * headers directly or contains common cleanup issues (non-ISO dates, `$` or
 * commas in cost, status/condition variants, leading/trailing spaces) that
 * benefit from opening the mapping & cleanup step before the dry run.
 */
export function csvNeedsMappingOrCleanup(kind: ImportKind, csvText: string): boolean {
  const strict = readImportTable(kind, csvText);
  if (!strict.ok) {
    return true;
  }
  const extracted = extractCsvRecords(csvText);
  if (!extracted.ok) {
    return false;
  }
  const headerKeys = extracted.headers.map((header) => normalizeHeaderKey(header));
  const sample = extracted.rows.slice(0, 20);
  for (let colIdx = 0; colIdx < headerKeys.length; colIdx++) {
    const key = headerKeys[colIdx]!;
    for (const row of sample) {
      const raw = row.cells[colIdx] ?? "";
      if (!raw) continue;
      if (raw !== raw.trim()) return true;
      if (STANDARD_DATE_COLUMNS.has(key) && parseImportDate(raw.trim()) === null) {
        return true;
      }
      if (key === "purchase_cost" && parseImportMoney(raw.trim()) === null) {
        return true;
      }
      if (key === "status" && parseImportStatus(raw.trim()) === null) {
        return true;
      }
      if (key === "condition" && parseImportCondition(raw.trim()) === null) {
        return true;
      }
      if (key === "ownership" && parseImportOwnership(raw.trim()) === null) {
        return true;
      }
      if (key === "currency" && !/^[A-Z]{3}$/.test(raw.trim())) {
        return true;
      }
      if (key === "additional_serials" && /[,\n]/.test(raw)) {
        return true;
      }
      if ((key === "quantity" || key === "reorder_point") && /,/.test(raw)) {
        return true;
      }
    }
  }
  return false;
}

// ------------------------------------------------------------------ date parsing

const MONTH_INDEX: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function formatIsoDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || year < 1900 || year > 2199) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return parseImportDate(iso) !== null ? iso : null;
}

function expandYear(rawYear: string): { year: number; twoDigit: boolean } {
  const num = Number(rawYear);
  if (rawYear.length === 2) {
    return { year: num <= 69 ? 2000 + num : 1900 + num, twoDigit: true };
  }
  return { year: num, twoDigit: false };
}

function parseIsoLikeDate(value: string): string | null {
  // Already canonical YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return parseImportDate(value) !== null ? value : null;
  }
  // ISO timestamp: YYYY-MM-DDTHH:MM:SS... or YYYY-MM-DD HH:MM:SS
  const tsMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)$/.exec(value);
  if (tsMatch) {
    return formatIsoDate(Number(tsMatch[1]), Number(tsMatch[2]), Number(tsMatch[3]));
  }
  // YYYY/M/D or YYYY.M.D or YYYY-M-D (single digit month/day)
  const ymdMatch = /^(\d{4})([/.-])(\d{1,2})\2(\d{1,2})$/.exec(value);
  if (ymdMatch) {
    return formatIsoDate(Number(ymdMatch[1]), Number(ymdMatch[3]), Number(ymdMatch[4]));
  }
  return null;
}

function parseMonthNameDate(value: string): { iso: string; twoDigitYear: boolean } | null {
  // "Jan 15, 2026" / "January 5 2026" / "Jan 5, 26"
  const mdy = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,|\s)+(\d{2}|\d{4})$/.exec(value);
  if (mdy) {
    const month = MONTH_INDEX[mdy[1]!.toLowerCase()];
    if (!month) return null;
    const { year, twoDigit } = expandYear(mdy[3]!);
    const iso = formatIsoDate(year, month, Number(mdy[2]));
    return iso ? { iso, twoDigitYear: twoDigit } : null;
  }
  // "15 Jan 2026" / "15-Jan-2026" / "15-Jan-26"
  const dmy = /^(\d{1,2})(?:st|nd|rd|th)?[\s/-]+([A-Za-z]{3,9})\.?[\s,/-]+(\d{2}|\d{4})$/.exec(value);
  if (dmy) {
    const month = MONTH_INDEX[dmy[2]!.toLowerCase()];
    if (!month) return null;
    const { year, twoDigit } = expandYear(dmy[3]!);
    const iso = formatIsoDate(year, month, Number(dmy[1]));
    return iso ? { iso, twoDigitYear: twoDigit } : null;
  }
  // "2026 Jan 15" / "2026-Jan-15"
  const ymd = /^(\d{4})[\s/-]+([A-Za-z]{3,9})\.?[\s/-]+(\d{1,2})$/.exec(value);
  if (ymd) {
    const month = MONTH_INDEX[ymd[2]!.toLowerCase()];
    if (!month) return null;
    const iso = formatIsoDate(Number(ymd[1]), month, Number(ymd[3]));
    return iso ? { iso, twoDigitYear: false } : null;
  }
  return null;
}

type SlashDateParts = { a: number; b: number; year: number; twoDigitYear: boolean };

function parseSlashDateParts(value: string): SlashDateParts | null {
  const match = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{2}|\d{4})$/.exec(value);
  if (!match) return null;
  const { year, twoDigit } = expandYear(match[4]!);
  return { a: Number(match[1]), b: Number(match[3]), year, twoDigitYear: twoDigit };
}

/**
 * Inspects a column of date strings to infer whether slash/dash numeric dates
 * prove MDY (`03/25/2026`), DMY (`25/03/2026`), mixed, or ambiguous (`03/04/2026`).
 */
export function detectColumnDateFormat(values: readonly string[]): CsvColumnInferredDateFormat {
  let hasIso = false;
  let hasMonthName = false;
  let sawMdyProof = false;
  let sawDmyProof = false;
  let sawAmbiguousSlash = false;
  let sawUnambiguousSameSlash = false;

  for (const raw of values) {
    const value = raw.trim();
    if (!value) continue;
    if (parseIsoLikeDate(value) !== null) {
      hasIso = true;
      continue;
    }
    if (parseMonthNameDate(value) !== null) {
      hasMonthName = true;
      continue;
    }
    const parts = parseSlashDateParts(value);
    if (!parts) continue;
    if (parts.a > 12 && parts.b <= 12) {
      sawDmyProof = true;
    } else if (parts.b > 12 && parts.a <= 12) {
      sawMdyProof = true;
    } else if (parts.a <= 12 && parts.b <= 12) {
      if (parts.a === parts.b) sawUnambiguousSameSlash = true;
      else sawAmbiguousSlash = true;
    }
  }

  if (sawMdyProof && sawDmyProof) return "mixed";
  if (sawMdyProof) return "mdy";
  if (sawDmyProof) return "dmy";
  if (sawAmbiguousSlash) return "ambiguous";
  if (sawUnambiguousSameSlash) return "mdy";
  if (hasMonthName) return "month_name";
  if (hasIso) return "iso";
  return null;
}

export type ParsedDateResult = {
  value: string;
  changed: boolean;
  ambiguous: boolean;
  warning: string | null;
  note: string | null;
};

/** Converts one cell into YYYY-MM-DD according to `mode` and column-level evidence without guessing ambiguous dates. */
export function parseFlexibleDate(
  raw: string,
  mode: CsvDateFormatMode,
  inferred: CsvColumnInferredDateFormat,
): ParsedDateResult {
  const value = raw.trim();
  if (!value || mode === "none") {
    return { value: raw, changed: false, ambiguous: false, warning: null, note: null };
  }

  // Canonical YYYY-MM-DD is always accepted as-is.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) && parseImportDate(value) !== null) {
    return { value, changed: value !== raw, ambiguous: false, warning: null, note: null };
  }

  // ISO slashes/dots/timestamps work across all active modes.
  const isoLike = parseIsoLikeDate(value);
  if (isoLike !== null) {
    return {
      value: isoLike,
      changed: isoLike !== raw,
      ambiguous: false,
      warning: null,
      note: "Converted ISO date/timestamp to YYYY-MM-DD",
    };
  }

  if (mode === "iso_slash") {
    return {
      value,
      changed: value !== raw,
      ambiguous: false,
      warning: "Not in YYYY/MM/DD or ISO date format.",
      note: null,
    };
  }

  // Named months are unambiguous across auto/mdy/dmy/month_name.
  const monthNamed = parseMonthNameDate(value);
  if (monthNamed !== null) {
    return {
      value: monthNamed.iso,
      changed: monthNamed.iso !== raw,
      ambiguous: false,
      warning: null,
      note: monthNamed.twoDigitYear ? "Converted named-month date (2-digit year)" : "Converted named-month date to YYYY-MM-DD",
    };
  }

  if (mode === "month_name") {
    return {
      value,
      changed: value !== raw,
      ambiguous: false,
      warning: "Could not read a month name date (e.g. Jan 15, 2026).",
      note: null,
    };
  }

  const parts = parseSlashDateParts(value);
  if (!parts) {
    return {
      value,
      changed: value !== raw,
      ambiguous: false,
      warning: `Could not convert "${value}" to YYYY-MM-DD.`,
      note: null,
    };
  }

  if (mode === "mdy") {
    const iso = formatIsoDate(parts.year, parts.a, parts.b);
    if (!iso) {
      return {
        value,
        changed: value !== raw,
        ambiguous: false,
        warning: `"${value}" is not a valid MM/DD/YYYY date. Try DD/MM/YYYY or override this cell.`,
        note: null,
      };
    }
    return {
      value: iso,
      changed: iso !== raw,
      ambiguous: false,
      warning: null,
      note: parts.twoDigitYear ? "Converted MM/DD/YY to YYYY-MM-DD" : "Converted MM/DD/YYYY to YYYY-MM-DD",
    };
  }

  if (mode === "dmy") {
    const iso = formatIsoDate(parts.year, parts.b, parts.a);
    if (!iso) {
      return {
        value,
        changed: value !== raw,
        ambiguous: false,
        warning: `"${value}" is not a valid DD/MM/YYYY date. Try MM/DD/YYYY or override this cell.`,
        note: null,
      };
    }
    return {
      value: iso,
      changed: iso !== raw,
      ambiguous: false,
      warning: null,
      note: parts.twoDigitYear ? "Converted DD/MM/YY to YYYY-MM-DD" : "Converted DD/MM/YYYY to YYYY-MM-DD",
    };
  }

  // Auto mode: never silently guess when a/b are both <= 12 and column is ambiguous or mixed.
  if (parts.a === parts.b && parts.a <= 12) {
    const iso = formatIsoDate(parts.year, parts.a, parts.b);
    if (iso) {
      return { value: iso, changed: iso !== raw, ambiguous: false, warning: null, note: "Converted date to YYYY-MM-DD" };
    }
  }
  if (parts.a > 12 && parts.b <= 12) {
    const iso = formatIsoDate(parts.year, parts.b, parts.a);
    if (iso) {
      return {
        value: iso,
        changed: iso !== raw,
        ambiguous: false,
        warning: null,
        note: "Converted DD/MM/YYYY to YYYY-MM-DD",
      };
    }
  }
  if (parts.b > 12 && parts.a <= 12) {
    const iso = formatIsoDate(parts.year, parts.a, parts.b);
    if (iso) {
      return {
        value: iso,
        changed: iso !== raw,
        ambiguous: false,
        warning: null,
        note: "Converted MM/DD/YYYY to YYYY-MM-DD",
      };
    }
  }
  if (inferred === "mdy") {
    const iso = formatIsoDate(parts.year, parts.a, parts.b);
    if (iso) {
      return {
        value: iso,
        changed: iso !== raw,
        ambiguous: false,
        warning: null,
        note: "Converted MM/DD/YYYY to YYYY-MM-DD",
      };
    }
  }
  if (inferred === "dmy") {
    const iso = formatIsoDate(parts.year, parts.b, parts.a);
    if (iso) {
      return {
        value: iso,
        changed: iso !== raw,
        ambiguous: false,
        warning: null,
        note: "Converted DD/MM/YYYY to YYYY-MM-DD",
      };
    }
  }

  return {
    value,
    changed: value !== raw,
    ambiguous: true,
    warning: `Ambiguous date "${value}" (could be MM/DD or DD/MM). Pick a date format for this column or override this cell.`,
    note: null,
  };
}

// ------------------------------------------------------------------ other cleanups

function cleanPurchaseCost(raw: string): { value: string; warning: string | null; note: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: "", warning: null, note: null };
  if (parseImportMoney(trimmed) !== null) {
    return { value: trimmed, warning: null, note: null };
  }
  if (/^\(.*\)$/.test(trimmed) || trimmed.startsWith("-")) {
    return { value: trimmed, warning: `Negative cost "${trimmed}" cannot be imported.`, note: null };
  }
  const stripped = trimmed
    .replace(/^(?:USD|EUR|GBP|CAD|AUD|NZD|JPY|CHF|US\$|CA\$|AU\$|[$€£¥])\s*/i, "")
    .replace(/\s*(?:USD|EUR|GBP|CAD|AUD|NZD|JPY|CHF|[$€£¥])$/i, "")
    .replace(/,/g, "")
    .trim();
  if (!/^\d{1,13}(?:\.\d{1,2})?$/.test(stripped)) {
    return { value: trimmed, warning: `Could not clean "${trimmed}" into a plain cost amount.`, note: null };
  }
  const [major, fraction] = stripped.split(".");
  const normalized = fraction !== undefined ? `${major}.${fraction.padEnd(2, "0")}` : major!;
  return {
    value: normalized,
    warning: null,
    note: normalized !== trimmed ? "Stripped currency symbols and commas" : null,
  };
}

const STATUS_SYNONYMS: Record<string, string> = {
  active: "in_stock",
  available: "in_stock",
  stock: "in_stock",
  spare: "in_stock",
  ready: "in_stock",
  warehouse: "in_stock",
  storage: "in_stock",
  on_shelf: "in_stock",
  repair: "in_repair",
  repairing: "in_repair",
  needs_repair: "in_repair",
  under_repair: "in_repair",
  broken: "in_repair",
  damaged: "in_repair",
  maintenance: "in_repair",
  servicing: "in_repair",
  rma: "in_repair",
  decommissioned: "retired",
  disposed: "retired",
  eol: "retired",
  end_of_life: "retired",
  archived: "retired",
  scrapped: "retired",
  obsolete: "retired",
  missing: "lost",
  stolen: "lost",
  ordered: "pending",
  on_order: "pending",
  receiving: "pending",
  staging: "pending",
  provisioning: "pending",
};

const CONDITION_SYNONYMS: Record<string, string> = {
  brand_new: "new",
  mint: "new",
  unopened: "new",
  fine: "good",
  working: "good",
  ok: "good",
  excellent: "good",
  great: "good",
  used: "fair",
  worn: "fair",
  okay: "fair",
  acceptable: "fair",
  bad: "poor",
  broken: "poor",
  cracked: "poor",
  damaged: "poor",
  untested: "unknown",
  n_a: "unknown",
  na: "unknown",
};

const OWNERSHIP_SYNONYMS: Record<string, string> = {
  company_owned: "owned",
  purchased: "owned",
  bought: "owned",
  company: "owned",
  lease: "leased",
  rental: "rented",
  rent: "rented",
  vendor: "vendor_managed",
  managed: "vendor_managed",
  msp: "vendor_managed",
  supplier_managed: "vendor_managed",
};

function cleanEnumValue(
  raw: string,
  targetColumn: string,
  targets: readonly CsvTargetField[],
): { value: string; warning: string | null; note: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: "", warning: null, note: null };
  const slug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

  if (targetColumn === "status") {
    const direct = parseImportStatus(trimmed);
    if (direct === "assigned" || ["in_use", "deployed", "checked_out", "issued"].includes(slug)) {
      return {
        value: trimmed,
        warning: `"${trimmed}" maps to assigned, which Nidus sets only via custody handoff. Change or clear this cell.`,
        note: null,
      };
    }
    if (direct) {
      return {
        value: direct,
        warning: null,
        note: direct !== trimmed ? `Normalized status to ${direct}` : null,
      };
    }
    const mapped = STATUS_SYNONYMS[slug];
    if (mapped) {
      return { value: mapped, warning: null, note: `Normalized status "${trimmed}" to ${mapped}` };
    }
    return { value: trimmed, warning: `Unrecognized status "${trimmed}".`, note: null };
  }

  if (targetColumn === "condition") {
    const direct = parseImportCondition(trimmed);
    if (direct) {
      return { value: direct, warning: null, note: direct !== trimmed ? `Normalized condition to ${direct}` : null };
    }
    const mapped = CONDITION_SYNONYMS[slug];
    if (mapped) {
      return { value: mapped, warning: null, note: `Normalized condition "${trimmed}" to ${mapped}` };
    }
    return { value: trimmed, warning: `Unrecognized condition "${trimmed}".`, note: null };
  }

  if (targetColumn === "ownership") {
    const direct = parseImportOwnership(trimmed);
    if (direct) {
      return { value: direct, warning: null, note: direct !== trimmed ? `Normalized ownership to ${direct}` : null };
    }
    const mapped = OWNERSHIP_SYNONYMS[slug];
    if (mapped) {
      return { value: mapped, warning: null, note: `Normalized ownership "${trimmed}" to ${mapped}` };
    }
    return { value: trimmed, warning: `Unrecognized ownership "${trimmed}".`, note: null };
  }

  const field = targets.find((candidate) => candidate.key === targetColumn);
  if (field?.fieldType === "boolean") {
    const parsed = parseImportBoolean(trimmed);
    if (parsed !== null) {
      const normalized = parsed ? "yes" : "no";
      return {
        value: normalized,
        warning: null,
        note: normalized !== trimmed ? `Normalized boolean to ${normalized}` : null,
      };
    }
    return { value: trimmed, warning: `"${trimmed}" must be yes or no.`, note: null };
  }

  return { value: trimmed, warning: null, note: null };
}

function cleanSplitSerials(raw: string): { value: string; note: string | null } {
  const parts = raw
    .split(/[;\r\n,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const joined = parts.join("; ");
  return {
    value: joined,
    note: joined !== raw.trim() ? "Separated secondary serials with semicolons" : null,
  };
}

function cleanWholeNumber(raw: string, targetColumn: string): { value: string; warning: string | null; note: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: "", warning: null, note: null };
  if (targetColumn === "reorder_point" && trimmed.toLowerCase() === "default") {
    return { value: "default", warning: null, note: trimmed !== "default" ? "Normalized default keyword" : null };
  }
  const stripped = trimmed.replace(/[,\s]+/g, "");
  if (parseImportWhole(stripped, 0, 1_000_000) !== null) {
    return {
      value: stripped,
      warning: null,
      note: stripped !== trimmed ? "Removed thousands commas" : null,
    };
  }
  return { value: trimmed, warning: `"${trimmed}" is not a whole number.`, note: null };
}

// ------------------------------------------------------------------ header matching

function normalizeHeaderKey(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith(CUSTOM_FIELD_COLUMN_PREFIX)) {
    return `${CUSTOM_FIELD_COLUMN_PREFIX}${trimmed.slice(CUSTOM_FIELD_COLUMN_PREFIX.length).trim().replace(/[\s-]+/g, "_")}`;
  }
  if (trimmed.startsWith(RECORD_FIELD_COLUMN_PREFIX)) {
    return `${RECORD_FIELD_COLUMN_PREFIX}${trimmed.slice(RECORD_FIELD_COLUMN_PREFIX.length).trim().replace(/[\s-]+/g, "_")}`;
  }
  return trimmed
    .replace(/#/g, " number ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const CLEAR_HEADER_ALIASES: Record<ImportKind, Record<string, string>> = {
  assets: {
    asset_tag: "asset_tag",
    assettag: "asset_tag",
    tag_number: "asset_tag",
    tag_no: "asset_tag",
    asset_id: "asset_tag",
    asset_number: "asset_tag",
    name: "name",
    asset_name: "name",
    device_name: "name",
    hostname: "name",
    title: "name",
    category: "category",
    asset_category: "category",
    device_category: "category",
    equipment_type: "category",
    status: "status",
    asset_status: "status",
    state: "status",
    condition: "condition",
    asset_condition: "condition",
    location: "location",
    site: "location",
    office: "location",
    warehouse: "location",
    room: "location",
    building: "location",
    make: "make",
    manufacturer: "make",
    brand: "make",
    oem: "make",
    model: "model",
    model_name: "model",
    model_number: "model",
    serial: "serial",
    serial_number: "serial",
    serial_no: "serial",
    serial_num: "serial",
    s_n: "serial",
    sn: "serial",
    service_tag: "serial",
    additional_serials: "additional_serials",
    secondary_serials: "additional_serials",
    extra_serials: "additional_serials",
    other_serials: "additional_serials",
    purchase_date: "purchase_date",
    purchased_date: "purchase_date",
    purchase_dt: "purchase_date",
    bought_date: "purchase_date",
    acquired_date: "purchase_date",
    acquisition_date: "purchase_date",
    invoice_date: "purchase_date",
    purchase_cost: "purchase_cost",
    cost: "purchase_cost",
    purchase_price: "purchase_cost",
    unit_cost: "purchase_cost",
    unit_price: "purchase_cost",
    currency: "currency",
    currency_code: "currency",
    vendor: "vendor",
    supplier: "vendor",
    reseller: "vendor",
    purchased_from: "vendor",
    warranty_expires: "warranty_expires",
    warranty_expiry: "warranty_expires",
    warranty_expiration: "warranty_expires",
    warranty_end: "warranty_expires",
    warranty_end_date: "warranty_expires",
    ownership: "ownership",
    ownership_type: "ownership",
    notes: "notes",
    note: "notes",
    comments: "notes",
    comment: "notes",
    memo: "notes",
  },
  stock: {
    sku: "sku",
    sku_code: "sku",
    sku_number: "sku",
    part_number: "sku",
    part_no: "sku",
    item_number: "sku",
    item_sku: "sku",
    stock_sku: "sku",
    name: "name",
    item_name: "name",
    product_name: "name",
    title: "name",
    unit: "unit",
    uom: "unit",
    unit_of_measure: "unit",
    description: "description",
    desc: "description",
    details: "description",
    category: "category",
    stock_category: "category",
    item_category: "category",
    reorder_point: "reorder_point",
    reorder_level: "reorder_point",
    min_qty: "reorder_point",
    minimum_stock: "reorder_point",
    par_level: "reorder_point",
    location: "location",
    site: "location",
    warehouse: "location",
    office: "location",
    room: "location",
    bin_location: "location",
    quantity: "quantity",
    qty: "quantity",
    on_hand: "quantity",
    on_hand_qty: "quantity",
    stock_qty: "quantity",
    count: "quantity",
  },
};

const AMBIGUOUS_HEADER_CANDIDATES: Record<ImportKind, Record<string, { alternatives: string[]; reason: string }>> = {
  assets: {
    date: {
      alternatives: ["purchase_date", "warranty_expires"],
      reason: 'Ambiguous header "Date" — choose Purchase date or Warranty expires (or ignore).',
    },
    id: {
      alternatives: ["asset_tag", "serial"],
      reason: 'Ambiguous header "ID" — confirm whether this holds Asset tag or Serial.',
    },
    code: {
      alternatives: ["asset_tag", "location", "currency"],
      reason: 'Ambiguous header "Code" — confirm whether this is an Asset tag, Location code, or Currency.',
    },
    tag: {
      alternatives: ["asset_tag", "serial"],
      reason: 'Ambiguous header "Tag" — confirm whether this is the Asset tag or a manufacturer service tag.',
    },
    number: {
      alternatives: ["asset_tag", "serial", "model"],
      reason: 'Ambiguous header "Number" — confirm which identifier this column contains.',
    },
    num: {
      alternatives: ["asset_tag", "serial"],
      reason: 'Ambiguous header "Num" — confirm whether this is Asset tag or Serial.',
    },
    no: {
      alternatives: ["asset_tag", "serial"],
      reason: 'Ambiguous header "No" — confirm whether this is Asset tag or Serial.',
    },
    type: {
      alternatives: ["category", "ownership"],
      reason: 'Ambiguous header "Type" — confirm whether this is Category or Ownership.',
    },
    amount: {
      alternatives: ["purchase_cost"],
      reason: 'Ambiguous header "Amount" — confirm whether this is Purchase cost.',
    },
    price: {
      alternatives: ["purchase_cost"],
      reason: 'Ambiguous header "Price" — confirm whether this is Purchase cost.',
    },
    value: {
      alternatives: ["purchase_cost"],
      reason: 'Ambiguous header "Value" — confirm whether this is Purchase cost or book value.',
    },
    item: {
      alternatives: ["name", "model", "category"],
      reason: 'Ambiguous header "Item" — confirm whether this is Name, Model, or Category.',
    },
    description: {
      alternatives: ["name", "notes"],
      reason: 'Ambiguous header "Description" — confirm whether this belongs in Name or Notes.',
    },
    serials: {
      alternatives: ["serial", "additional_serials"],
      reason: 'Ambiguous header "Serials" — confirm whether this is primary Serial or Additional serials.',
    },
  },
  stock: {
    id: {
      alternatives: ["sku"],
      reason: 'Ambiguous header "ID" — confirm whether this is the stock SKU.',
    },
    code: {
      alternatives: ["sku", "location"],
      reason: 'Ambiguous header "Code" — confirm whether this is SKU or Location code.',
    },
    number: {
      alternatives: ["sku", "quantity"],
      reason: 'Ambiguous header "Number" — confirm whether this is SKU or Quantity.',
    },
    type: {
      alternatives: ["category", "unit"],
      reason: 'Ambiguous header "Type" — confirm whether this is Category or Unit.',
    },
    item: {
      alternatives: ["name", "sku"],
      reason: 'Ambiguous header "Item" — confirm whether this is Name or SKU.',
    },
    stock: {
      alternatives: ["quantity", "reorder_point"],
      reason: 'Ambiguous header "Stock" — confirm whether this is Quantity or Reorder point.',
    },
    level: {
      alternatives: ["quantity", "reorder_point"],
      reason: 'Ambiguous header "Level" — confirm whether this is Quantity or Reorder point.',
    },
    min: {
      alternatives: ["reorder_point"],
      reason: 'Ambiguous header "Min" — confirm whether this is Reorder point.',
    },
  },
};

function inferDefaultCleanup(
  targetColumn: string | null,
  values: readonly string[],
  targets: readonly CsvTargetField[],
): { cleanup: CsvColumnCleanup; ambiguousDateCount: number } {
  const base = defaultColumnCleanup();
  if (!targetColumn) {
    return { cleanup: base, ambiguousDateCount: 0 };
  }
  const nonEmpty = values.map((v) => v.trim()).filter(Boolean);
  const cleanup: CsvColumnCleanup = { ...base };
  let ambiguousDateCount = 0;

  if (isDateTarget(targetColumn, targets)) {
    const inferred = detectColumnDateFormat(nonEmpty);
    const hasNonIso = nonEmpty.some((value) => parseImportDate(value) === null);
    if (hasNonIso) {
      if (inferred === "mdy") cleanup.dateFormat = "mdy";
      else if (inferred === "dmy") cleanup.dateFormat = "dmy";
      else if (inferred === "month_name") cleanup.dateFormat = "month_name";
      else if (inferred === "iso") cleanup.dateFormat = "iso_slash";
      else cleanup.dateFormat = "auto";
    }
    for (const value of nonEmpty) {
      const checked = parseFlexibleDate(value, cleanup.dateFormat, inferred);
      if (checked.ambiguous) ambiguousDateCount += 1;
    }
  } else if (targetColumn === "purchase_cost") {
    cleanup.stripCurrency = nonEmpty.some((value) => parseImportMoney(value) === null);
  } else if (isEnumTarget(targetColumn, targets)) {
    cleanup.normalizeEnum = nonEmpty.some((value) => {
      if (targetColumn === "status") return parseImportStatus(value) === null || value !== parseImportStatus(value);
      if (targetColumn === "condition") return parseImportCondition(value) === null || value !== parseImportCondition(value);
      if (targetColumn === "ownership") return parseImportOwnership(value) === null || value !== parseImportOwnership(value);
      return value !== "yes" && value !== "no";
    });
  } else if (targetColumn === "currency") {
    cleanup.uppercase = nonEmpty.some((value) => value !== value.toUpperCase());
  } else if (targetColumn === "additional_serials") {
    cleanup.splitSerials = nonEmpty.some((value) => /[,\r\n]/.test(value));
  } else if (isWholeNumberTarget(targetColumn, targets)) {
    cleanup.stripCommasWhole = nonEmpty.some((value) => /[,\s]/.test(value));
  }

  return {
    cleanup: sanitizeCleanupForTarget(targetColumn, cleanup, targets),
    ambiguousDateCount,
  };
}

/**
 * Deterministic baseline mapping & cleanup plan that works immediately without AI
 * (and serves as the manual workflow when AI is disabled or a provider fails).
 */
export function defaultManualCsvPlan(
  extracted: Extract<CsvExtractedTable, { ok: true }>,
  kind: ImportKind,
  targets: readonly CsvTargetField[],
): CsvColumnPlan[] {
  const allowed = new Set(targets.map((field) => field.key));
  const customByLabel = new Map<string, string>();
  const labelCounts = new Map<string, number>();
  for (const field of targets) {
    if (field.kind === "standard") continue;
    const rawLabel = field.label.replace(/\s*\([^)]*\)\s*$/, "");
    const key = normalizeHeaderKey(rawLabel);
    if (!key) continue;
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
    customByLabel.set(key, field.key);
  }

  const aliases = CLEAR_HEADER_ALIASES[kind];
  const ambiguous = AMBIGUOUS_HEADER_CANDIDATES[kind];

  const preliminary: Array<{
    sourceIndex: number;
    sourceHeader: string;
    targetColumn: string | null;
    exactMatch: boolean;
    confidence: CsvMappingConfidence;
    reason: string | null;
    suggestedAlternatives: string[];
  }> = extracted.headers.map((sourceHeader, sourceIndex) => {
    const normalized = normalizeHeaderKey(sourceHeader);
    if (allowed.has(normalized)) {
      return {
        sourceIndex,
        sourceHeader,
        targetColumn: normalized,
        exactMatch: true,
        confidence: "clear",
        reason: "Matched Nidus column name",
        suggestedAlternatives: [],
      };
    }
    const aliasTarget = aliases[normalized];
    if (aliasTarget && allowed.has(aliasTarget)) {
      return {
        sourceIndex,
        sourceHeader,
        targetColumn: aliasTarget,
        exactMatch: false,
        confidence: "clear",
        reason: `Matched common header for ${aliasTarget}`,
        suggestedAlternatives: [],
      };
    }
    if (customByLabel.has(normalized) && labelCounts.get(normalized) === 1) {
      const target = customByLabel.get(normalized)!;
      return {
        sourceIndex,
        sourceHeader,
        targetColumn: target,
        exactMatch: false,
        confidence: "clear",
        reason: "Matched custom field label",
        suggestedAlternatives: [],
      };
    }
    const amb = ambiguous[normalized];
    if (amb) {
      return {
        sourceIndex,
        sourceHeader,
        targetColumn: null,
        exactMatch: false,
        confidence: "ambiguous",
        reason: amb.reason,
        suggestedAlternatives: amb.alternatives.filter((key) => allowed.has(key)),
      };
    }
    return {
      sourceIndex,
      sourceHeader,
      targetColumn: null,
      exactMatch: false,
      confidence: "unmapped",
      reason: "Unrecognized header — map to a Nidus column or ignore",
      suggestedAlternatives: [],
    };
  });

  // Resolve conflicting target assignments so two source columns never silently claim the same field.
  const claimedBy = new Map<string, number>();
  for (const item of preliminary) {
    if (!item.targetColumn) continue;
    const prevIdx = claimedBy.get(item.targetColumn);
    if (prevIdx === undefined) {
      claimedBy.set(item.targetColumn, item.sourceIndex);
      continue;
    }
    const prev = preliminary[prevIdx]!;
    if (item.exactMatch && !prev.exactMatch) {
      const conflicted = item.targetColumn;
      prev.targetColumn = null;
      prev.confidence = "ambiguous";
      prev.reason = `Also matched ${conflicted}, which "${item.sourceHeader}" already uses. Confirm which column to keep.`;
      prev.suggestedAlternatives = [conflicted];
      item.confidence = "ambiguous";
      item.reason = `Multiple columns matched ${conflicted}. Confirm this is the right column.`;
      claimedBy.set(conflicted, item.sourceIndex);
    } else {
      const conflicted = item.targetColumn;
      prev.confidence = "ambiguous";
      prev.reason = `Multiple columns matched ${conflicted}. Confirm this is the right column.`;
      item.targetColumn = null;
      item.confidence = "ambiguous";
      item.reason = `Also matched ${conflicted}, which "${prev.sourceHeader}" already uses. Confirm which column to keep.`;
      item.suggestedAlternatives = [conflicted];
    }
  }

  return preliminary.map((item) => {
    const colValues = extracted.rows.map((row) => row.cells[item.sourceIndex] ?? "");
    const leadingZeroCount = colValues.filter((value) => hasLeadingZeros(value)).length;
    const scientificNotationCount = colValues.filter((value) => looksLikeScientificNotation(value)).length;
    const { cleanup, ambiguousDateCount } = inferDefaultCleanup(item.targetColumn, colValues, targets);
    return {
      sourceIndex: item.sourceIndex,
      sourceHeader: item.sourceHeader,
      targetColumn: item.targetColumn,
      confidence: item.confidence,
      reason: item.reason,
      suggestedAlternatives: item.suggestedAlternatives,
      cleanup,
      leadingZeroCount,
      scientificNotationCount,
      ambiguousDateCount,
    };
  });
}

// ------------------------------------------------------------------ AI grounding

function cleanShortText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Grounds raw structured output from an AI provider to the actual uploaded CSV
 * headers and allowed Nidus target columns, resolving target conflicts, blocking
 * unsafe numeric transforms on leading-zero-sensitive columns, and merging
 * deterministic warnings for leading zeros, scientific notation, and ambiguous dates.
 */
export function normalizeCsvImportSuggestion(
  raw: RawCsvAssistSuggestion,
  sample: CsvPreviewSample,
  targets: readonly CsvTargetField[],
): CsvAssistSuggestion {
  const allowed = new Set(targets.map((field) => field.key));
  const byIndex = new Map<number, RawCsvColumnSuggestion>();
  for (const col of raw.columns ?? []) {
    if (!Number.isInteger(col.sourceIndex)) continue;
    if (col.sourceIndex < 0 || col.sourceIndex >= sample.headers.length) continue;
    if (!byIndex.has(col.sourceIndex)) {
      byIndex.set(col.sourceIndex, col);
    }
  }

  const plans: CsvColumnPlan[] = sample.headers.map((sourceHeader, sourceIndex) => {
    const item = byIndex.get(sourceIndex);
    const colValues = sample.sampleRows.map((row) => row[sourceIndex] ?? "");
    const leadingZeroCount = colValues.filter((value) => hasLeadingZeros(value)).length;
    const scientificNotationCount = colValues.filter((value) => looksLikeScientificNotation(value)).length;

    const rawTarget = typeof item?.targetColumn === "string" ? item.targetColumn.trim() : null;
    const targetColumn = rawTarget && allowed.has(rawTarget) ? rawTarget : null;
    const alternatives = [...new Set((item?.suggestedAlternatives ?? []).filter((key) => allowed.has(key) && key !== targetColumn))].slice(0, 4);

    let confidence: CsvMappingConfidence =
      item?.confidence && CSV_IMPORT_ASSIST_CONFIDENCES.includes(item.confidence)
        ? item.confidence
        : targetColumn
          ? "clear"
          : "unmapped";
    if (!targetColumn && confidence === "clear") {
      confidence = alternatives.length > 0 ? "ambiguous" : "unmapped";
    }

    const reason = cleanShortText(item?.reason, 220) || null;
    let cleanup = sanitizeCleanupForTarget(
      targetColumn,
      item
        ? {
            trimWhitespace: item.trimWhitespace,
            dateFormat: item.dateFormat,
            stripCurrency: item.stripCurrency,
            normalizeEnum: item.normalizeEnum,
            uppercase: item.uppercase,
            splitSerials: item.splitSerials,
            stripCommasWhole: item.stripCommasWhole,
          }
        : undefined,
      targets,
    );

    // Inspect sample dates to guard against silent guessing on ambiguous date columns.
    let ambiguousDateCount = 0;
    if (targetColumn && isDateTarget(targetColumn, targets)) {
      const nonEmpty = colValues.map((value) => value.trim()).filter(Boolean);
      const inferred = detectColumnDateFormat(nonEmpty);
      if (inferred === "ambiguous" && (cleanup.dateFormat === "mdy" || cleanup.dateFormat === "dmy")) {
        // Sample rows have no day > 12 to prove MDY vs DMY: force "auto" so the UI flags and asks the user.
        cleanup = { ...cleanup, dateFormat: "auto" };
      }
      for (const value of nonEmpty) {
        if (parseFlexibleDate(value, cleanup.dateFormat, inferred).ambiguous) {
          ambiguousDateCount += 1;
        }
      }
    }

    return {
      sourceIndex,
      sourceHeader,
      targetColumn,
      confidence,
      reason,
      suggestedAlternatives: alternatives,
      cleanup,
      leadingZeroCount,
      scientificNotationCount,
      ambiguousDateCount,
    };
  });

  // Resolve conflicting duplicate target claims across columns.
  const claimed = new Map<string, number>();
  for (const plan of plans) {
    if (!plan.targetColumn) continue;
    const prevIdx = claimed.get(plan.targetColumn);
    if (prevIdx === undefined) {
      claimed.set(plan.targetColumn, plan.sourceIndex);
      continue;
    }
    const prev = plans[prevIdx]!;
    const conflicted = plan.targetColumn;
    prev.confidence = "ambiguous";
    prev.reason = prev.reason
      ? `${prev.reason} (Also matched "${plan.sourceHeader}" — confirm which column maps to ${conflicted}.)`
      : `Multiple columns matched ${conflicted}. Confirm which column to keep.`;
    plan.targetColumn = null;
    plan.confidence = "ambiguous";
    plan.suggestedAlternatives = [conflicted, ...plan.suggestedAlternatives.filter((key) => key !== conflicted)].slice(0, 4);
    plan.reason = `Also matched ${conflicted}, which "${prev.sourceHeader}" claimed. Pick one column or ignore.`;
    plan.cleanup = defaultColumnCleanup();
  }

  const warnings: string[] = [];
  const pushWarning = (text: string) => {
    const cleaned = cleanShortText(text, 240);
    if (cleaned && !warnings.includes(cleaned)) warnings.push(cleaned);
  };
  for (const item of raw.warnings ?? []) {
    pushWarning(item);
  }
  for (const plan of plans) {
    if (plan.leadingZeroCount > 0 && plan.targetColumn && LEADING_ZERO_SENSITIVE_COLUMNS.has(plan.targetColumn)) {
      pushWarning(`"${plan.sourceHeader}" contains leading zeros (kept as exact text for ${plan.targetColumn}).`);
    }
    if (plan.scientificNotationCount > 0) {
      pushWarning(
        `"${plan.sourceHeader}" contains scientific notation (such as 1.23E+11). Check whether a spreadsheet altered long numbers before export.`,
      );
    }
    if (plan.ambiguousDateCount > 0) {
      pushWarning(
        `"${plan.sourceHeader}" has dates that could be MM/DD/YYYY or DD/MM/YYYY. Pick the date format or override affected cells before running the dry run.`,
      );
    }
  }

  const duplicateHints: string[] = [];
  for (const hint of raw.duplicateHints ?? []) {
    const cleaned = cleanShortText(hint, 240);
    if (cleaned && !duplicateHints.includes(cleaned)) duplicateHints.push(cleaned);
  }

  const mappedCount = plans.filter((plan) => plan.targetColumn !== null).length;
  const ambiguousCount = plans.filter((plan) => plan.confidence === "ambiguous").length;
  const summary =
    cleanShortText(raw.summary, 400) ||
    `Suggested mappings for ${mappedCount} of ${plans.length} column${plans.length === 1 ? "" : "s"}${
      ambiguousCount > 0 ? ` (${ambiguousCount} ambiguous to review)` : ""
    }.`;

  return {
    summary,
    columns: plans,
    warnings: warnings.slice(0, 12),
    duplicateHints: duplicateHints.slice(0, 12),
  };
}

// ------------------------------------------------------------------ apply & diff

function nearDuplicateKey(raw: string): string {
  const compact = raw.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "");
  return compact.replace(/(^|[A-Z])0+(?=\d)/g, "$1");
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Applies the user's column mappings, per-column cleanup rules, and per-cell
 * overrides across all rows, producing:
 * - canonical Nidus CSV ready for `previewAssets`/`previewStock` & `commitAssets`/`commitStock`
 * - exact before/after changes and warnings
 * - intra-file exact & near-duplicate flags (including leading-zero mismatches)
 * - extracted canonical keys & serials for server-side existing-inventory duplicate checks
 */
export function applyCsvMappingAndCleanup(
  extracted: Extract<CsvExtractedTable, { ok: true }>,
  kind: ImportKind,
  plans: readonly CsvColumnPlan[],
  targets: readonly CsvTargetField[],
  cellOverrides: CsvCellOverrideMap = {},
): CsvCleanupApplication {
  const activePlans = plans.filter((plan) => plan.targetColumn !== null);
  const targetCounts = new Map<string, number>();
  for (const plan of activePlans) {
    const target = plan.targetColumn!;
    targetCounts.set(target, (targetCounts.get(target) ?? 0) + 1);
  }
  const duplicateTargetColumns = [...targetCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([target]) => target);

  const requiredAlways = importColumns(kind)
    .filter((col) => col.required === "always")
    .map((col) => col.key);
  const missingRequiredColumns = requiredAlways.filter((key) => !targetCounts.has(key));
  const ambiguousColumns = plans.filter((plan) => plan.confidence === "ambiguous").map((plan) => plan.sourceIndex);

  // Deduplicate output headers in order so canonicalCsv is always well-formed even if user temporarily has a duplicate.
  const outputPlans: CsvColumnPlan[] = [];
  const emittedTargets = new Set<string>();
  for (const plan of activePlans) {
    const target = plan.targetColumn!;
    if (emittedTargets.has(target)) continue;
    emittedTargets.add(target);
    outputPlans.push(plan);
  }

  // Pre-compute column-level date format evidence and leading-zero/scientific-notation stats.
  const columnStats: Record<number, CsvColumnStats> = {};
  const inferredDates = new Map<number, CsvColumnInferredDateFormat>();
  for (const plan of plans) {
    const colValues = extracted.rows.map((row) => row.cells[plan.sourceIndex] ?? "");
    const leadingZeroCount = colValues.filter((value) => hasLeadingZeros(value)).length;
    const scientificNotationCount = colValues.filter((value) => looksLikeScientificNotation(value)).length;
    const inferredDateFormat =
      plan.targetColumn && isDateTarget(plan.targetColumn, targets) ? detectColumnDateFormat(colValues) : null;
    inferredDates.set(plan.sourceIndex, inferredDateFormat);
    columnStats[plan.sourceIndex] = {
      changedCount: 0,
      warningCount: 0,
      leadingZeroCount,
      scientificNotationCount,
      ambiguousDateCount: 0,
      inferredDateFormat,
    };
  }

  const changes: CsvCellChange[] = [];
  let totalChangedCells = 0;
  let totalWarningCells = 0;
  const previewRows: CsvCleanupApplication["previewRows"] = [];
  const outputLines: string[] = [];
  outputLines.push(outputPlans.map((plan) => csvField(plan.targetColumn!)).join(","));

  const extractedKeys: Array<{ row: number; key: string }> = [];
  const extractedSerials: Array<{ row: number; key: string | null; serial: string }> = [];
  const rowsByCanonicalKey = new Map<string, Array<{ row: number; raw: string; location: string }>>();
  const rowsByNearKey = new Map<string, Array<{ row: number; canonical: string; raw: string }>>();
  const rowsBySerial = new Map<string, Array<{ row: number; raw: string }>>();

  const rowsToProcess = extracted.rows.slice(0, CSV_IMPORT_MAX_ROWS);

  for (const row of rowsToProcess) {
    const outputCells: string[] = [];
    const previewRowCells: CsvPreviewRowCell[] = [];
    let rowKey: string | null = null;
    let rowLocation = "";
    const rowSerials: string[] = [];

    for (const plan of outputPlans) {
      const target = plan.targetColumn!;
      const before = row.cells[plan.sourceIndex] ?? "";
      const safeCleanup = sanitizeCleanupForTarget(target, plan.cleanup, targets);
      const stats = columnStats[plan.sourceIndex]!;

      let current = before;
      let warning: string | null = null;
      const notes: string[] = [];

      const overrideKey = cellOverrideKey(row.row, target);
      const hasOverride = Object.prototype.hasOwnProperty.call(cellOverrides, overrideKey);

      if (hasOverride) {
        current = cellOverrides[overrideKey]!;
        if (current !== before) {
          notes.push("Manual override");
        }
      } else if (before !== "") {
        if (safeCleanup.trimWhitespace) {
          const trimmed = current.trim().replace(/[ \t]{2,}/g, " ");
          if (trimmed !== current) {
            current = trimmed;
            notes.push("Trimmed extra spaces");
          }
        }
        if (current !== "") {
          if (safeCleanup.dateFormat !== "none" && isDateTarget(target, targets)) {
            const parsed = parseFlexibleDate(current, safeCleanup.dateFormat, inferredDates.get(plan.sourceIndex) ?? null);
            current = parsed.value;
            if (parsed.note) notes.push(parsed.note);
            if (parsed.warning) warning = parsed.warning;
            if (parsed.ambiguous) stats.ambiguousDateCount += 1;
          }
          if (safeCleanup.stripCurrency && target === "purchase_cost") {
            const cleaned = cleanPurchaseCost(current);
            current = cleaned.value;
            if (cleaned.note) notes.push(cleaned.note);
            if (cleaned.warning) warning = cleaned.warning;
          }
          if (safeCleanup.normalizeEnum && isEnumTarget(target, targets)) {
            const cleaned = cleanEnumValue(current, target, targets);
            current = cleaned.value;
            if (cleaned.note) notes.push(cleaned.note);
            if (cleaned.warning) warning = cleaned.warning;
          }
          if (safeCleanup.splitSerials && target === "additional_serials") {
            const cleaned = cleanSplitSerials(current);
            current = cleaned.value;
            if (cleaned.note) notes.push(cleaned.note);
          }
          if (safeCleanup.stripCommasWhole && isWholeNumberTarget(target, targets)) {
            const cleaned = cleanWholeNumber(current, target);
            current = cleaned.value;
            if (cleaned.note) notes.push(cleaned.note);
            if (cleaned.warning) warning = cleaned.warning;
          }
          if (safeCleanup.uppercase && isUppercaseTarget(target)) {
            const upper = current.toUpperCase();
            if (upper !== current) {
              current = upper;
              notes.push("Uppercased (leading zeros preserved)");
            }
          }
          if (LEADING_ZERO_SENSITIVE_COLUMNS.has(target) && looksLikeScientificNotation(current)) {
            warning = `"${current}" looks like spreadsheet scientific notation. Check the source file or override this cell.`;
          }
        }
      }

      const changed = current !== before;
      if (changed) {
        totalChangedCells += 1;
        stats.changedCount += 1;
      }
      if (warning) {
        totalWarningCells += 1;
        stats.warningCount += 1;
      }

      if ((changed || warning || hasOverride) && changes.length < CSV_IMPORT_ASSIST_MAX_PREVIEW_CHANGES) {
        changes.push({
          row: row.row,
          sourceIndex: plan.sourceIndex,
          sourceHeader: plan.sourceHeader,
          targetColumn: target,
          before,
          after: current,
          note: warning ?? (notes.length > 0 ? notes.join("; ") : null),
          warning: Boolean(warning),
          overridden: hasOverride,
        });
      }

      if (previewRows.length < CSV_IMPORT_ASSIST_PREVIEW_TABLE_ROWS) {
        previewRowCells.push({
          sourceIndex: plan.sourceIndex,
          sourceHeader: plan.sourceHeader,
          targetColumn: target,
          before,
          after: current,
          changed,
          overridden: hasOverride,
          warning,
        });
      }

      outputCells.push(csvField(current));

      // Collect keys/serials/locations for duplicate detection.
      const trimmedVal = current.trim();
      if (trimmedVal) {
        if ((kind === "assets" && target === "asset_tag") || (kind === "stock" && target === "sku")) {
          rowKey = trimmedVal;
        } else if (target === "location") {
          rowLocation = trimmedVal.toLowerCase();
        } else if (kind === "assets" && target === "serial") {
          rowSerials.push(trimmedVal);
        } else if (kind === "assets" && target === "additional_serials") {
          for (const part of trimmedVal.split(";")) {
            const serial = part.trim();
            if (serial) rowSerials.push(serial);
          }
        }
      }
    }

    outputLines.push(outputCells.join(","));
    if (previewRows.length < CSV_IMPORT_ASSIST_PREVIEW_TABLE_ROWS) {
      previewRows.push({ row: row.row, cells: previewRowCells });
    }

    const canonicalKey = rowKey ? (kind === "assets" ? canonicalAssetTag(rowKey) : canonicalSku(rowKey)) : null;
    if (canonicalKey && rowKey) {
      extractedKeys.push({ row: row.row, key: canonicalKey });
      const exactList = rowsByCanonicalKey.get(canonicalKey) ?? [];
      exactList.push({ row: row.row, raw: rowKey, location: rowLocation });
      rowsByCanonicalKey.set(canonicalKey, exactList);

      const near = nearDuplicateKey(rowKey);
      if (near) {
        const nearList = rowsByNearKey.get(near) ?? [];
        nearList.push({ row: row.row, canonical: canonicalKey, raw: rowKey });
        rowsByNearKey.set(near, nearList);
      }
    }

    for (const serial of rowSerials) {
      extractedSerials.push({ row: row.row, key: canonicalKey, serial });
      const norm = normalizeSerial(serial);
      if (norm) {
        const list = rowsBySerial.get(norm) ?? [];
        list.push({ row: row.row, raw: serial });
        rowsBySerial.set(norm, list);
      }
    }
  }

  // Build intra-file duplicate flags.
  const inFileDuplicates: CsvDuplicateFlag[] = [];
  const keyNoun = kind === "assets" ? "asset tag" : "SKU";

  for (const [canonical, entries] of rowsByCanonicalKey) {
    if (entries.length < 2) continue;
    if (kind === "assets") {
      const rows = entries.map((e) => e.row);
      inFileDuplicates.push({
        id: `in_file:exact_key:${canonical}`,
        severity: "error",
        scope: "in_file",
        kind: "exact_key",
        rows,
        value: canonical,
        message: `Rows ${rows.join(", ")} share asset tag ${canonical}. Imports reject duplicate tags in the same file.`,
      });
    } else {
      // Stock allows multiple rows for one SKU across DIFFERENT locations, but not the same location twice.
      const byLocation = new Map<string, number[]>();
      for (const entry of entries) {
        const list = byLocation.get(entry.location) ?? [];
        list.push(entry.row);
        byLocation.set(entry.location, list);
      }
      for (const [loc, rows] of byLocation) {
        if (rows.length < 2) continue;
        if (loc) {
          inFileDuplicates.push({
            id: `in_file:stock_sku_loc:${canonical}:${loc}`,
            severity: "error",
            scope: "in_file",
            kind: "stock_sku_location",
            rows,
            value: canonical,
            relatedValue: loc,
            message: `Rows ${rows.join(", ")} both list SKU ${canonical} at location "${loc}".`,
          });
        } else {
          inFileDuplicates.push({
            id: `in_file:stock_sku_noloc:${canonical}`,
            severity: "warning",
            scope: "in_file",
            kind: "exact_key",
            rows,
            value: canonical,
            message: `Rows ${rows.join(", ")} repeat SKU ${canonical} with no location.`,
          });
        }
      }
    }
  }

  for (const [near, entries] of rowsByNearKey) {
    const distinctCanonical = new Map<string, { row: number; raw: string }>();
    for (const entry of entries) {
      if (!distinctCanonical.has(entry.canonical)) {
        distinctCanonical.set(entry.canonical, { row: entry.row, raw: entry.raw });
      }
    }
    if (distinctCanonical.size < 2) continue;
    const pairs = [...distinctCanonical.values()];
    const rows = pairs.map((p) => p.row);
    const sampleLabels = pairs.slice(0, 3).map((p) => `${p.raw} (row ${p.row})`).join(" and ");
    inFileDuplicates.push({
      id: `in_file:near_key:${near}`,
      severity: "warning",
      scope: "in_file",
      kind: "near_key",
      rows,
      value: pairs[0]!.raw,
      relatedValue: pairs[1]!.raw,
      message: `Likely duplicate ${keyNoun}s differing only by punctuation or leading zeros: ${sampleLabels}.`,
    });
  }

  for (const [normSerial, entries] of rowsBySerial) {
    if (entries.length < 2) continue;
    const rows = [...new Set(entries.map((e) => e.row))];
    inFileDuplicates.push({
      id: `in_file:serial:${normSerial}`,
      severity: "error",
      scope: "in_file",
      kind: "exact_serial",
      rows,
      value: entries[0]!.raw,
      message: `Serial ${entries[0]!.raw} appears on rows ${rows.join(", ")}. Each serial can belong to only one asset.`,
    });
  }

  // Summary warnings.
  const warnings: string[] = [];
  if (extracted.truncatedColumns) {
    warnings.push(`Only the first ${CSV_IMPORT_ASSIST_MAX_COLUMNS} columns are shown.`);
  }
  if (extracted.exceedsRowLimit) {
    warnings.push(
      `The file has ${extracted.rows.length} rows, above the ${CSV_IMPORT_MAX_ROWS}-row limit per import. Split it before committing.`,
    );
  }
  for (const plan of outputPlans) {
    const stats = columnStats[plan.sourceIndex]!;
    if (stats.leadingZeroCount > 0 && LEADING_ZERO_SENSITIVE_COLUMNS.has(plan.targetColumn!)) {
      warnings.push(
        `Leading zeros detected in ${stats.leadingZeroCount} row${stats.leadingZeroCount === 1 ? "" : "s"} of "${plan.sourceHeader}" (${plan.targetColumn}) — kept as exact text.`,
      );
    }
    if (stats.scientificNotationCount > 0 && LEADING_ZERO_SENSITIVE_COLUMNS.has(plan.targetColumn!)) {
      warnings.push(
        `${stats.scientificNotationCount} value${stats.scientificNotationCount === 1 ? "" : "s"} in "${plan.sourceHeader}" look like scientific notation (e.g. 1.23E+11). Check before importing.`,
      );
    }
    if (stats.ambiguousDateCount > 0) {
      warnings.push(
        `${stats.ambiguousDateCount} date${stats.ambiguousDateCount === 1 ? "" : "s"} in "${plan.sourceHeader}" could be MM/DD or DD/MM. Pick a date format or override those cells.`,
      );
    }
    if (
      plan.targetColumn &&
      isDateTarget(plan.targetColumn, targets) &&
      stats.inferredDateFormat === "ambiguous" &&
      (plan.cleanup.dateFormat === "mdy" || plan.cleanup.dateFormat === "dmy")
    ) {
      warnings.push(
        `Dates in "${plan.sourceHeader}" have no day above 12 to prove the format automatically. Confirm ${CSV_IMPORT_ASSIST_DATE_FORMAT_LABELS[plan.cleanup.dateFormat]} in the before/after preview.`,
      );
    }
  }

  return {
    canonicalCsv: outputPlans.length > 0 ? `${outputLines.join("\r\n")}\r\n` : "",
    mappedColumnCount: outputPlans.length,
    rowCount: rowsToProcess.length,
    totalChangedCells,
    totalWarningCells,
    changes,
    changesCapped: totalChangedCells + totalWarningCells > changes.length && changes.length >= CSV_IMPORT_ASSIST_MAX_PREVIEW_CHANGES,
    ambiguousColumns,
    duplicateTargetColumns,
    missingRequiredColumns,
    columnStats,
    warnings,
    inFileDuplicates,
    extractedKeys,
    extractedSerials,
    previewRows,
  };
}
