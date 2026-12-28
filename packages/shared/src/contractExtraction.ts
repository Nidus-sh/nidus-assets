import { CONTRACT_KINDS, CONTRACT_NOTICE_MAX_DAYS, type ContractKind } from "./contracts";
import { majorToMinor } from "./invoiceExtraction";
import { LICENSE_BILLING, LICENSE_NAME_MAX, type LicenseBilling } from "./licenses";
import { isDay } from "./projects";

/**
 * Contract PDF AI extraction (#214). Every proposed term carries its source page
 * and clause; missing, ambiguous or conflicting terms are left blank and flagged
 * for human review before any contract record is created or updated.
 */
export const CONTRACT_READ_MAX_BYTES = 20 * 1024 * 1024;
export const CONTRACT_COVERAGE_MAX = 500;
export const CONTRACT_CLAUSE_MAX = 140;
export const CONTRACT_QUOTE_MAX = 220;
export const CONTRACT_NOTE_MAX = 260;

export const CONTRACT_TERM_STATUSES = ["extracted", "missing", "ambiguous", "conflict"] as const;
export type ContractTermStatus = (typeof CONTRACT_TERM_STATUSES)[number];

export const CONTRACT_TERM_KEYS = [
  "name",
  "vendor",
  "kind",
  "reference",
  "coverage",
  "startDay",
  "endDay",
  "currency",
  "costMinor",
  "billing",
  "autoRenews",
  "noticeDays",
] as const;
export type ContractTermKey = (typeof CONTRACT_TERM_KEYS)[number];

export const CONTRACT_TERM_LABELS: Record<ContractTermKey, string> = {
  name: "Contract name",
  vendor: "Vendor",
  kind: "Type",
  reference: "Contract number",
  coverage: "Coverage",
  startDay: "Start date",
  endDay: "End date",
  currency: "Currency",
  costMinor: "Recurring cost",
  billing: "Billing frequency",
  autoRenews: "Auto-renewal",
  noticeDays: "Cancellation notice period",
};

/** Core terms that always produce a review flag when missing, ambiguous or conflicting. */
const KEY_REVIEW_TERMS = new Set<ContractTermKey>([
  "vendor",
  "coverage",
  "startDay",
  "endDay",
  "currency",
  "costMinor",
  "billing",
  "autoRenews",
  "noticeDays",
]);

export type ContractSourceRef = {
  page: number | null;
  clause: string | null;
  quote: string | null;
};

export type ContractTermField<T> = {
  value: T | null;
  status: ContractTermStatus;
  sourcePage: number | null;
  sourceClause: string | null;
  quote: string | null;
  note: string | null;
  conflicts: ContractSourceRef[];
};

export type ContractReviewFlag = {
  field: ContractTermKey | "document";
  severity: "warning" | "conflict";
  message: string;
};

export type ContractExtraction = {
  isScanned: boolean;
  documentNotes: string[];
  terms: {
    name: ContractTermField<string>;
    vendor: ContractTermField<string>;
    kind: ContractTermField<ContractKind>;
    reference: ContractTermField<string>;
    coverage: ContractTermField<string>;
    startDay: ContractTermField<string>;
    endDay: ContractTermField<string>;
    currency: ContractTermField<string>;
    costMinor: ContractTermField<number>;
    billing: ContractTermField<LicenseBilling>;
    autoRenews: ContractTermField<boolean>;
    noticeDays: ContractTermField<number>;
  };
  flags: ContractReviewFlag[];
};

export type RawContractSourceRef = {
  page: number | null;
  clause: string | null;
  quote: string | null;
};

export type RawContractTerm<T> = {
  value: T | null;
  status: ContractTermStatus;
  sourcePage: number | null;
  sourceClause: string | null;
  quote: string | null;
  note: string | null;
  conflicts: RawContractSourceRef[];
};

/** Raw output as returned by Anthropic, OpenAI or Gemini before deterministic checks. */
export type RawContractRead = {
  isScanned: boolean;
  documentNotes: string[];
  name: RawContractTerm<string>;
  vendor: RawContractTerm<string>;
  kind: RawContractTerm<string>;
  reference: RawContractTerm<string>;
  coverage: RawContractTerm<string>;
  startDay: RawContractTerm<string>;
  endDay: RawContractTerm<string>;
  currency: RawContractTerm<string>;
  cost: RawContractTerm<number>;
  billing: RawContractTerm<string>;
  autoRenews: RawContractTerm<boolean>;
  noticeDays: RawContractTerm<number>;
};

function cleanText(value: string | null | undefined, max: number): string | null {
  const text = value?.trim().replace(/\s+/g, " ");
  return text ? text.slice(0, max) : null;
}

function cleanPage(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const page = Math.round(value);
  return page >= 1 && page <= 5000 ? page : null;
}

function cleanStatus(value: string | null | undefined): ContractTermStatus {
  if (value === "extracted" || value === "missing" || value === "ambiguous" || value === "conflict") {
    return value;
  }
  return "ambiguous";
}

function cleanConflicts(items: RawContractSourceRef[] | null | undefined): ContractSourceRef[] {
  if (!Array.isArray(items)) return [];
  const out: ContractSourceRef[] = [];
  for (const item of items.slice(0, 6)) {
    const page = cleanPage(item.page);
    const clause = cleanText(item.clause, CONTRACT_CLAUSE_MAX);
    const quote = cleanText(item.quote, CONTRACT_QUOTE_MAX);
    if (page !== null || clause !== null || quote !== null) {
      out.push({ page, clause, quote });
    }
  }
  return out;
}

function normalizeTerm<Raw, Clean>(
  raw: RawContractTerm<Raw>,
  parseValue: (input: Raw) => { ok: true; value: Clean } | { ok: false; reason?: string },
): ContractTermField<Clean> {
  const status = cleanStatus(raw.status);
  const sourcePage = cleanPage(raw.sourcePage);
  const sourceClause = cleanText(raw.sourceClause, CONTRACT_CLAUSE_MAX);
  const quote = cleanText(raw.quote, CONTRACT_QUOTE_MAX);
  const note = cleanText(raw.note, CONTRACT_NOTE_MAX);
  const conflicts = cleanConflicts(raw.conflicts);

  // Never pre-fill a missing, ambiguous or conflicting term even if the model returned a guess.
  if (status !== "extracted") {
    return { value: null, status, sourcePage, sourceClause, quote, note, conflicts };
  }
  if (raw.value === null || raw.value === undefined) {
    return { value: null, status: "missing", sourcePage, sourceClause, quote, note, conflicts };
  }
  const parsed = parseValue(raw.value);
  if (!parsed.ok) {
    return {
      value: null,
      status: "ambiguous",
      sourcePage,
      sourceClause,
      quote,
      note: parsed.reason ?? note ?? "Extracted value needs review.",
      conflicts,
    };
  }
  return {
    value: parsed.value,
    status: "extracted",
    sourcePage,
    sourceClause,
    quote,
    note,
    conflicts,
  };
}

function cleanStringValue(max: number) {
  return (raw: string): { ok: true; value: string } | { ok: false; reason?: string } => {
    const cleaned = cleanText(raw, max);
    return cleaned ? { ok: true, value: cleaned } : { ok: false };
  };
}

function cleanKindValue(raw: string): { ok: true; value: ContractKind } | { ok: false; reason?: string } {
  const normalized = raw.trim().toLowerCase();
  if ((CONTRACT_KINDS as readonly string[]).includes(normalized)) {
    return { ok: true, value: normalized as ContractKind };
  }
  return { ok: false, reason: `Unrecognized contract type "${raw.trim().slice(0, 40)}". Choose a type manually.` };
}

function cleanDayValue(raw: string): { ok: true; value: string } | { ok: false; reason?: string } {
  const trimmed = raw.trim();
  if (isDay(trimmed)) return { ok: true, value: trimmed };
  return { ok: false, reason: `Date "${trimmed.slice(0, 40)}" could not be verified as YYYY-MM-DD.` };
}

function cleanCurrencyValue(raw: string): { ok: true; value: string } | { ok: false; reason?: string } {
  const code = raw.trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(code)) return { ok: true, value: code };
  return { ok: false, reason: `Currency "${raw.trim().slice(0, 20)}" is ambiguous. Choose a 3-letter ISO currency code.` };
}

function cleanCostValue(raw: number): { ok: true; value: number } | { ok: false; reason?: string } {
  const minor = majorToMinor(raw);
  if (minor !== null) return { ok: true, value: minor };
  return { ok: false, reason: "Cost could not be parsed as a non-negative amount." };
}

function cleanBillingValue(raw: string): { ok: true; value: LicenseBilling } | { ok: false; reason?: string } {
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if ((LICENSE_BILLING as readonly string[]).includes(normalized)) {
    return { ok: true, value: normalized as LicenseBilling };
  }
  return {
    ok: false,
    reason: `Billing frequency "${raw.trim().slice(0, 40)}" is not monthly, yearly, or one-time. Review and choose how it is billed.`,
  };
}

function cleanBooleanValue(raw: boolean): { ok: true; value: boolean } | { ok: false; reason?: string } {
  if (typeof raw === "boolean") return { ok: true, value: raw };
  return { ok: false, reason: "Auto-renewal wording is unclear." };
}

function cleanNoticeDaysValue(raw: number): { ok: true; value: number } | { ok: false; reason?: string } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, reason: "Notice period could not be read as a number of days." };
  }
  const rounded = Math.round(raw);
  if (Math.abs(raw - rounded) > 1e-6 || rounded < 0 || rounded > CONTRACT_NOTICE_MAX_DAYS) {
    return {
      ok: false,
      reason: `Notice period (${raw}) must be between 0 and ${CONTRACT_NOTICE_MAX_DAYS} whole days. Verify against the PDF.`,
    };
  }
  return { ok: true, value: rounded };
}

/**
 * Deterministically validates and cleans a raw AI contract read:
 * - Clears any term marked missing/ambiguous/conflict so uncertain values are never pre-filled.
 * - Detects impossible or conflicting dates (end before start), clearing both and flagging them.
 * - Produces a structured list of review flags for scanned documents, conflicts, and missing/ambiguous terms.
 */
export function normalizeContractRead(raw: RawContractRead): ContractExtraction {
  const isScanned = Boolean(raw.isScanned);
  const documentNotes = (Array.isArray(raw.documentNotes) ? raw.documentNotes : [])
    .map((note) => cleanText(note, CONTRACT_NOTE_MAX))
    .filter((note): note is string => note !== null)
    .slice(0, 8);

  const terms: ContractExtraction["terms"] = {
    name: normalizeTerm(raw.name, cleanStringValue(LICENSE_NAME_MAX)),
    vendor: normalizeTerm(raw.vendor, cleanStringValue(LICENSE_NAME_MAX)),
    kind: normalizeTerm(raw.kind, cleanKindValue),
    reference: normalizeTerm(raw.reference, cleanStringValue(120)),
    coverage: normalizeTerm(raw.coverage, cleanStringValue(CONTRACT_COVERAGE_MAX)),
    startDay: normalizeTerm(raw.startDay, cleanDayValue),
    endDay: normalizeTerm(raw.endDay, cleanDayValue),
    currency: normalizeTerm(raw.currency, cleanCurrencyValue),
    costMinor: normalizeTerm(raw.cost, cleanCostValue),
    billing: normalizeTerm(raw.billing, cleanBillingValue),
    autoRenews: normalizeTerm(raw.autoRenews, cleanBooleanValue),
    noticeDays: normalizeTerm(raw.noticeDays, cleanNoticeDaysValue),
  };

  // Deterministic conflicting-dates guard: if end date precedes start date, blank both and flag conflict.
  if (terms.startDay.value && terms.endDay.value && terms.endDay.value < terms.startDay.value) {
    const startVal = terms.startDay.value;
    const endVal = terms.endDay.value;
    const conflictMessage = `Conflicting dates: end date (${endVal}) is before start date (${startVal}). Verify both dates in the PDF.`;
    const startRef: ContractSourceRef | null =
      terms.startDay.sourcePage !== null || terms.startDay.sourceClause !== null || terms.startDay.quote !== null
        ? { page: terms.startDay.sourcePage, clause: terms.startDay.sourceClause, quote: terms.startDay.quote }
        : null;
    const endRef: ContractSourceRef | null =
      terms.endDay.sourcePage !== null || terms.endDay.sourceClause !== null || terms.endDay.quote !== null
        ? { page: terms.endDay.sourcePage, clause: terms.endDay.sourceClause, quote: terms.endDay.quote }
        : null;
    terms.startDay = {
      ...terms.startDay,
      value: null,
      status: "conflict",
      note: conflictMessage,
      conflicts: endRef ? [...terms.startDay.conflicts, endRef].slice(0, 6) : terms.startDay.conflicts,
    };
    terms.endDay = {
      ...terms.endDay,
      value: null,
      status: "conflict",
      note: conflictMessage,
      conflicts: startRef ? [...terms.endDay.conflicts, startRef].slice(0, 6) : terms.endDay.conflicts,
    };
  }

  const flags: ContractReviewFlag[] = [];
  if (isScanned) {
    flags.push({
      field: "document",
      severity: "warning",
      message: "Scanned PDF detected. Verify dates, recurring cost, and notice terms against the original document.",
    });
  }

  for (const key of CONTRACT_TERM_KEYS) {
    const field = terms[key];
    const label = CONTRACT_TERM_LABELS[key];
    if (field.status === "conflict") {
      flags.push({
        field: key,
        severity: "conflict",
        message: field.note ?? `${label} has conflicting clauses in the PDF and was left blank for review.`,
      });
    } else if (field.status === "ambiguous") {
      flags.push({
        field: key,
        severity: "warning",
        message: field.note ?? `${label} is ambiguous in the PDF and was left blank for review.`,
      });
    } else if (field.status === "missing" && KEY_REVIEW_TERMS.has(key)) {
      flags.push({
        field: key,
        severity: "warning",
        message: field.note ?? `${label} was not found in the PDF.`,
      });
    }
  }

  // Extra cross-field checks when extracted values leave a required companion blank.
  if (terms.costMinor.value !== null && terms.currency.value === null && !flags.some((flag) => flag.field === "currency")) {
    flags.push({
      field: "currency",
      severity: "warning",
      message: "Cost was found without an unambiguous 3-letter currency. Choose a currency before saving.",
    });
  }
  if (terms.autoRenews.value === true && terms.noticeDays.value === null && !flags.some((flag) => flag.field === "noticeDays")) {
    flags.push({
      field: "noticeDays",
      severity: "warning",
      message: "Auto-renewal is enabled, but no cancellation notice period was found.",
    });
  }

  return { isScanned, documentNotes, terms, flags };
}

/** Human-readable citation such as "Page 3 · Section 4.2 (Renewal)". Null when no source is present. */
export function formatSourceCitation(source: { sourcePage?: number | null; sourceClause?: string | null; page?: number | null; clause?: string | null }): string | null {
  const page = source.sourcePage ?? source.page ?? null;
  const clause = source.sourceClause ?? source.clause ?? null;
  const parts: string[] = [];
  if (page !== null) parts.push(`Page ${page}`);
  if (clause) parts.push(clause);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Checks for the `%PDF-` file header within the first 1 KB (matching PDF spec tolerance for leading bytes). */
export function hasPdfSignature(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  for (let i = 0; i <= limit - 5; i += 1) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

/** Editable review form draft. Unlike manual creation, uncertain AI fields can stay blank/unset. */
export type ContractReviewDraft = {
  name: string;
  vendor: string;
  kind: ContractKind | "";
  reference: string;
  coverage: string;
  startDay: string;
  endDay: string;
  noticeDays: string;
  autoRenews: "" | "yes" | "no";
  cost: string;
  currency: string;
  billing: LicenseBilling | "";
  notes: string;
};

export type ContractDraftField = keyof ContractReviewDraft;

export function emptyContractReviewDraft(): ContractReviewDraft {
  return {
    name: "",
    vendor: "",
    kind: "",
    reference: "",
    coverage: "",
    startDay: "",
    endDay: "",
    noticeDays: "",
    autoRenews: "",
    cost: "",
    currency: "",
    billing: "",
    notes: "",
  };
}

/** Formats minor units into editable major-unit text (e.g. 125000 -> "1250.00"). */
export function minorToEditableCost(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return "";
  return (minor / 100).toFixed(2);
}

/**
 * Applies clear (`extracted`) AI terms onto an editable draft without overwriting
 * any field the person already edited manually, and leaves missing/ambiguous/conflicting
 * fields blank so nothing uncertain is silently filled in.
 */
export function mergeExtractionIntoContractDraft(
  current: ContractReviewDraft,
  touched: ReadonlySet<ContractDraftField>,
  extraction: ContractExtraction,
): ContractReviewDraft {
  const next: ContractReviewDraft = { ...current };
  const setIfUntouched = <K extends ContractDraftField>(key: K, value: ContractReviewDraft[K]) => {
    if (!touched.has(key)) next[key] = value;
  };
  const { terms } = extraction;
  if (terms.name.status === "extracted" && terms.name.value !== null) setIfUntouched("name", terms.name.value);
  if (terms.vendor.status === "extracted" && terms.vendor.value !== null) setIfUntouched("vendor", terms.vendor.value);
  if (terms.kind.status === "extracted" && terms.kind.value !== null) setIfUntouched("kind", terms.kind.value);
  if (terms.reference.status === "extracted" && terms.reference.value !== null) setIfUntouched("reference", terms.reference.value);
  if (terms.coverage.status === "extracted" && terms.coverage.value !== null) setIfUntouched("coverage", terms.coverage.value);
  if (terms.startDay.status === "extracted" && terms.startDay.value !== null) setIfUntouched("startDay", terms.startDay.value);
  if (terms.endDay.status === "extracted" && terms.endDay.value !== null) setIfUntouched("endDay", terms.endDay.value);
  if (terms.noticeDays.status === "extracted" && terms.noticeDays.value !== null) {
    setIfUntouched("noticeDays", String(terms.noticeDays.value));
  }
  if (terms.autoRenews.status === "extracted" && terms.autoRenews.value !== null) {
    setIfUntouched("autoRenews", terms.autoRenews.value ? "yes" : "no");
  }
  if (terms.costMinor.status === "extracted" && terms.costMinor.value !== null) {
    setIfUntouched("cost", minorToEditableCost(terms.costMinor.value));
  }
  if (terms.currency.status === "extracted" && terms.currency.value !== null) {
    setIfUntouched("currency", terms.currency.value);
  }
  if (terms.billing.status === "extracted" && terms.billing.value !== null) {
    setIfUntouched("billing", terms.billing.value);
  }
  return next;
}
