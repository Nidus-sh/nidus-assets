/**
 * Vendors: first-class directory of hardware manufacturers, resellers, repair
 * depots, software/SaaS vendors, carriers, and recyclers. Existing records
 * keep their plain `vendor` text and optionally store `vendorId`, while vendor
 * aliases roll up older string variants (e.g. "Dell Inc.", "Dell depot") into
 * one record.
 */

export const VENDOR_KINDS = [
  "hardware",
  "reseller",
  "software",
  "repair",
  "service",
  "recycling",
  "carrier",
  "other",
] as const;
export type VendorKind = (typeof VENDOR_KINDS)[number];

export const VENDOR_KIND_LABELS: Record<VendorKind, string> = {
  hardware: "Hardware / OEM",
  reseller: "Reseller / VAR",
  software: "Software / SaaS",
  repair: "Repair / Depot",
  service: "Service / ISP",
  recycling: "Recycling / ITAD",
  carrier: "Carrier / Shipping",
  other: "Other",
};

export const VENDOR_NAME_MAX = 120;
export const VENDOR_ALIAS_MAX = 20;
export const VENDOR_URL_MAX = 300;
export const VENDOR_CONTACT_MAX = 120;
export const VENDOR_TERMS_MAX = 80;
export const VENDOR_RMA_NOTES_MAX = 2000;

/** Normalized key for matching vendor names and aliases across records. */
export function vendorNameKey(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Deduplicates and cleans vendor aliases, dropping blanks and the primary name itself. */
export function cleanVendorAliases(aliases: readonly string[] | undefined, primaryName: string): string[] {
  const primaryKey = vendorNameKey(primaryName);
  const seen = new Set<string>(primaryKey ? [primaryKey] : []);
  const out: string[] = [];
  for (const raw of aliases ?? []) {
    const cleaned = raw.trim().replace(/\s+/g, " ").slice(0, VENDOR_NAME_MAX);
    const key = vendorNameKey(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= VENDOR_ALIAS_MAX) break;
  }
  return out;
}

/** Validates an optional http/https URL for vendor website, support portal, or RMA portal. */
export function cleanVendorUrl(value: string | undefined): { ok: true; url: string | undefined } | { ok: false; error: string } {
  const trimmed = value?.trim();
  if (!trimmed) return { ok: true, url: undefined };
  if (trimmed.length > VENDOR_URL_MAX) {
    return { ok: false, error: `URLs must be ${VENDOR_URL_MAX} characters or fewer.` };
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { ok: false, error: "Enter a web address starting with https:// or http://." };
    }
    if (!parsed.hostname || !parsed.hostname.includes(".")) {
      return { ok: false, error: "Enter a valid web address." };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: "Enter a valid web address." };
  }
}

/** Builds the set of normalized name keys (primary + aliases) belonging to one vendor. */
export function vendorMatchKeys(vendor: { name: string; nameKey?: string; aliases?: readonly string[] }): Set<string> {
  const keys = new Set<string>();
  const primary = vendor.nameKey || vendorNameKey(vendor.name);
  if (primary) keys.add(primary);
  for (const alias of vendor.aliases ?? []) {
    const k = vendorNameKey(alias);
    if (k) keys.add(k);
  }
  return keys;
}

/** True when a record belongs to `vendorId` or (when unlinked) matches one of the vendor's names/aliases. */
export function recordMatchesVendor(
  record: { vendorId?: string | null; vendor?: string | null },
  vendorId: string,
  keys: ReadonlySet<string>,
): boolean {
  if (record.vendorId) return record.vendorId === vendorId;
  const key = vendorNameKey(record.vendor);
  return Boolean(key && keys.has(key));
}

export type CurrencySpendBucket = {
  currency: string;
  invoiceMinor: number;
  purchaseOrderMinor: number;
  annualContractMinor: number;
  annualLicenseMinor: number;
  repairAndRmaMinor: number;
  rmaCreditMinor: number;
};

/**
 * Aggregates spend strictly per ISO currency without ever converting currencies.
 */
export function summarizeVendorSpend(input: {
  invoices: ReadonlyArray<{ amountMinor?: number | null; currency?: string | null }>;
  purchaseOrders: ReadonlyArray<{ totalMinor?: number | null; currency?: string | null; status?: string | null }>;
  contracts: ReadonlyArray<{ annualCostMinor?: number | null; currency?: string | null; isArchived?: boolean }>;
  licenses: ReadonlyArray<{ annualCostMinor?: number | null; currency?: string | null; isArchived?: boolean }>;
  repairs: ReadonlyArray<{ costMinor?: number | null; currency?: string | null; status?: string | null }>;
  rmas: ReadonlyArray<{ costMinor?: number | null; creditMinor?: number | null; currency?: string | null; status?: string | null }>;
}): CurrencySpendBucket[] {
  const buckets = new Map<string, CurrencySpendBucket>();
  const bucketFor = (rawCurrency: string | null | undefined) => {
    const code = rawCurrency?.trim().toUpperCase();
    if (!code || !/^[A-Z]{3}$/.test(code)) return null;
    let bucket = buckets.get(code);
    if (!bucket) {
      bucket = {
        currency: code,
        invoiceMinor: 0,
        purchaseOrderMinor: 0,
        annualContractMinor: 0,
        annualLicenseMinor: 0,
        repairAndRmaMinor: 0,
        rmaCreditMinor: 0,
      };
      buckets.set(code, bucket);
    }
    return bucket;
  };

  for (const inv of input.invoices) {
    if (inv.amountMinor == null || inv.amountMinor <= 0) continue;
    const bucket = bucketFor(inv.currency);
    if (bucket) bucket.invoiceMinor += inv.amountMinor;
  }
  for (const po of input.purchaseOrders) {
    if (po.status === "cancelled" || po.totalMinor == null || po.totalMinor <= 0) continue;
    const bucket = bucketFor(po.currency);
    if (bucket) bucket.purchaseOrderMinor += po.totalMinor;
  }
  for (const contract of input.contracts) {
    if (contract.isArchived || contract.annualCostMinor == null || contract.annualCostMinor <= 0) continue;
    const bucket = bucketFor(contract.currency);
    if (bucket) bucket.annualContractMinor += contract.annualCostMinor;
  }
  for (const license of input.licenses) {
    if (license.isArchived || license.annualCostMinor == null || license.annualCostMinor <= 0) continue;
    const bucket = bucketFor(license.currency);
    if (bucket) bucket.annualLicenseMinor += license.annualCostMinor;
  }
  for (const repair of input.repairs) {
    if (repair.status === "cancelled" || repair.costMinor == null || repair.costMinor <= 0) continue;
    const bucket = bucketFor(repair.currency);
    if (bucket) bucket.repairAndRmaMinor += repair.costMinor;
  }
  for (const rma of input.rmas) {
    if (rma.status === "cancelled") continue;
    if (rma.costMinor != null && rma.costMinor > 0) {
      const bucket = bucketFor(rma.currency);
      if (bucket) bucket.repairAndRmaMinor += rma.costMinor;
    }
    if (rma.creditMinor != null && rma.creditMinor > 0) {
      const bucket = bucketFor(rma.currency);
      if (bucket) bucket.rmaCreditMinor += rma.creditMinor;
    }
  }

  return [...buckets.values()].sort((left, right) => left.currency.localeCompare(right.currency));
}
