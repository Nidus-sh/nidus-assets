/** What Claude read from an invoice file (#70 follow-up). Amounts are minor units. */
export type InvoiceLineKind = "asset" | "stock" | "other";

export type InvoiceExtractionLine = {
  description: string;
  kind: InvoiceLineKind;
  quantity: number;
  unitPriceMinor: number | null;
  lineTotalMinor: number | null;
  manufacturer: string | null;
  model: string | null;
  partNumber: string | null;
  serialNumbers: string[];
  /** One of the company's category names, or null when none fits. */
  categoryName: string | null;
  /** Optional warranty length in whole months stated on the invoice (e.g. 12, 36). */
  warrantyMonths?: number | null;
  /** Optional explicit warranty end date (UTC midnight) stated on the invoice. */
  warrantyExpires?: number | null;
};

export type InvoiceExtraction = {
  vendor: string | null;
  invoiceNumber: string | null;
  purchaseOrderNumber?: string | null;
  /** UTC midnight. */
  invoiceDate: number | null;
  currency: string | null;
  subtotalMinor?: number | null;
  taxMinor?: number | null;
  totalMinor: number | null;
  lines: InvoiceExtractionLine[];
};

/** Largest file sent to Claude. Base64 adds a third, and a request may be 32 MB. */
export const INVOICE_READ_MAX_BYTES = 20 * 1024 * 1024;
export const INVOICE_READ_MAX_LINES = 100;

/** Decimal major units (e.g. 1299.5) to whole minor units. Null for anything not a finite, non-negative amount. */
export function majorToMinor(value: number | null | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 10_000_000_000) return null;
  return Math.round(value * 100);
}

/** `yyyy-mm-dd` to UTC midnight; null when it is not a real date. */
export function isoDateToUtc(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isNaN(ms) ? null : ms;
}

/** Whole positive quantity; extraction sometimes returns 0 or fractions for service lines. */
export function cleanQuantity(value: number | null | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  const rounded = Math.round(value);
  return Math.min(Math.max(rounded, 1), 10_000);
}

/** A raw read, as a model returns it: amounts in major units, the date as `yyyy-mm-dd`. */
export type RawInvoiceRead = {
  vendor: string | null;
  invoiceNumber: string | null;
  purchaseOrderNumber?: string | null;
  invoiceDate: string | null;
  currency: string | null;
  subtotal?: number | null;
  tax?: number | null;
  total: number | null;
  lines: Array<{
    description: string;
    kind: InvoiceLineKind;
    quantity: number;
    unitPrice: number | null;
    lineTotal: number | null;
    manufacturer: string | null;
    model: string | null;
    partNumber: string | null;
    serialNumbers: string[];
    categoryName: string | null;
    warrantyMonths?: number | null;
    warrantyExpires?: string | null;
  }>;
};

function cleanWarrantyMonths(value: number | null | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded >= 1 && rounded <= 120 ? rounded : null;
}

function cleanText(value: string | null | undefined, max: number) {
  const text = value?.trim().replace(/\s+/g, " ");
  return text ? text.slice(0, max) : null;
}

/**
 * Cleans a raw read into what is stored for review. Used for reads by the company's cloud provider and for reads
 * done on an Apple device, so both are held to the same lengths and limits.
 */
export function normalizeInvoiceRead(parsed: RawInvoiceRead): InvoiceExtraction {
  const currency = parsed.currency?.trim().toUpperCase();
  const subtotalMinor = parsed.subtotal === undefined ? undefined : majorToMinor(parsed.subtotal);
  const taxMinor = parsed.tax === undefined ? undefined : majorToMinor(parsed.tax);
  return {
    vendor: cleanText(parsed.vendor, 120),
    invoiceNumber: cleanText(parsed.invoiceNumber, 64),
    ...(parsed.purchaseOrderNumber ? { purchaseOrderNumber: cleanText(parsed.purchaseOrderNumber, 64) } : {}),
    invoiceDate: isoDateToUtc(parsed.invoiceDate),
    currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
    ...(subtotalMinor !== undefined && subtotalMinor !== null ? { subtotalMinor } : {}),
    ...(taxMinor !== undefined && taxMinor !== null ? { taxMinor } : {}),
    totalMinor: majorToMinor(parsed.total),
    lines: parsed.lines.slice(0, INVOICE_READ_MAX_LINES).map((line) => ({
      description: cleanText(line.description, 200) ?? "Line item",
      kind: line.kind,
      quantity: cleanQuantity(line.quantity),
      unitPriceMinor: majorToMinor(line.unitPrice),
      lineTotalMinor: majorToMinor(line.lineTotal),
      manufacturer: cleanText(line.manufacturer, 80),
      model: cleanText(line.model, 80),
      partNumber: cleanText(line.partNumber, 40),
      serialNumbers: [
        ...new Set(line.serialNumbers.map((serial) => serial.trim()).filter((serial) => serial.length > 0 && serial.length <= 80)),
      ].slice(0, 200),
      categoryName: cleanText(line.categoryName, 80),
      warrantyMonths: cleanWarrantyMonths(line.warrantyMonths),
      warrantyExpires: isoDateToUtc(line.warrantyExpires),
    })),
  };
}
