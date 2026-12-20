/**
 * Automatic manufacturer warranty lookup (#143) for Dell, Lenovo and HP.
 * Shared provider enums, manufacturer matching, and recheck cadence.
 */

export const WARRANTY_PROVIDERS = ["dell", "lenovo", "hp"] as const;
export type WarrantyProvider = (typeof WARRANTY_PROVIDERS)[number];

export const WARRANTY_PROVIDER_LABELS: Record<WarrantyProvider, string> = {
  dell: "Dell",
  lenovo: "Lenovo",
  hp: "HP",
};

export const WARRANTY_SOURCES = ["dell", "lenovo", "hp", "invoice", "manual"] as const;
export type WarrantySource = (typeof WARRANTY_SOURCES)[number];

export const WARRANTY_SOURCE_LABELS: Record<WarrantySource, string> = {
  dell: "Dell TechDirect",
  lenovo: "Lenovo Support",
  hp: "HP Warranty",
  invoice: "Invoice",
  manual: "Manual",
};

export const WARRANTY_INTEGRATION_PROVIDERS = {
  dell: "warranty_dell",
  lenovo: "warranty_lenovo",
  hp: "warranty_hp",
} as const satisfies Record<WarrantyProvider, string>;

export type WarrantyIntegrationProvider = (typeof WARRANTY_INTEGRATION_PROVIDERS)[WarrantyProvider];

/** How long a successful or not-found lookup stays fresh before the daily cron re-checks it. */
export const WARRANTY_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Maps an asset's `make` / manufacturer string to a supported warranty provider,
 * or null when the manufacturer is unknown or unsupported.
 */
export function matchWarrantyProvider(make: string | null | undefined): WarrantyProvider | null {
  const value = make?.replace(/\s+/g, " ").trim().toLowerCase() ?? "";
  if (!value) {
    return null;
  }
  if (/^(dell|alienware)(\b|[.,/\s-]|$)/.test(value)) {
    return "dell";
  }
  if (/^lenovo(\b|[.,/\s-]|$)/.test(value)) {
    return "lenovo";
  }
  if (/^hp(\b|[.,/\s-]|$)/.test(value) || /^hewlett[\s-]?packard(\b|[.,/\s-]|$)/.test(value)) {
    if (/\benterprise\b/.test(value)) {
      return null;
    }
    return "hp";
  }
  return null;
}

export function isWarrantyProvider(value: string): value is WarrantyProvider {
  return (WARRANTY_PROVIDERS as readonly string[]).includes(value);
}

export function warrantyIntegrationProvider(provider: WarrantyProvider): WarrantyIntegrationProvider {
  return WARRANTY_INTEGRATION_PROVIDERS[provider];
}

const URL_SAFE_SERIAL = /^[A-Za-z0-9._-]{2,64}$/;

/**
 * Direct manufacturer warranty page for manual checks when a company has not
 * configured an API key (e.g. retail purchases from Amazon or B&H) or for Apple.
 */
export function warrantyLookupLink(
  make: string | null | undefined,
  serial?: string | null,
): { label: string; url: string } | null {
  const provider = matchWarrantyProvider(make);
  const cleanSerial = serial?.trim() ?? "";
  if (provider === "dell") {
    return {
      label: "Look up at Dell",
      url: URL_SAFE_SERIAL.test(cleanSerial)
        ? `https://www.dell.com/support/home/en-us/product-support/servicetag/${encodeURIComponent(cleanSerial)}/overview`
        : "https://www.dell.com/support/contractservices/",
    };
  }
  if (provider === "lenovo") {
    return {
      label: "Look up at Lenovo",
      url: "https://pcsupport.lenovo.com/warrantylookup",
    };
  }
  if (provider === "hp") {
    return {
      label: "Look up at HP",
      url: "https://support.hp.com/us-en/check-warranty",
    };
  }
  const normalizedMake = make?.replace(/\s+/g, " ").trim().toLowerCase() ?? "";
  if (/^apple(\b|[.,/\s-]|$)/.test(normalizedMake)) {
    return {
      label: "Look up at Apple",
      url: "https://checkcoverage.apple.com/",
    };
  }
  return null;
}

/**
 * Adds whole calendar months to a UTC timestamp, clamping end-of-month days
 * (e.g. Jan 31 + 1 month → Feb 28/29) and returning UTC midnight.
 */
export function addMonthsUtc(utcMs: number, months: number): number {
  const start = new Date(utcMs);
  const totalMonths = start.getUTCFullYear() * 12 + start.getUTCMonth() + Math.trunc(months);
  const year = Math.floor(totalMonths / 12);
  const month = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(start.getUTCDate(), maxDay);
  return Date.UTC(year, month, day);
}

/**
 * Computes a warranty end date (UTC midnight) from an explicit date or a
 * purchase/invoice date plus warranty term in months (1–120).
 */
export function computeWarrantyEndFromPurchase(input: {
  purchaseDate: number | null | undefined;
  warrantyExpires?: number | null;
  warrantyMonths?: number | null;
}): number | null {
  if (typeof input.warrantyExpires === "number" && Number.isFinite(input.warrantyExpires)) {
    return input.warrantyExpires;
  }
  if (
    typeof input.purchaseDate === "number" &&
    Number.isFinite(input.purchaseDate) &&
    typeof input.warrantyMonths === "number" &&
    Number.isInteger(input.warrantyMonths) &&
    input.warrantyMonths >= 1 &&
    input.warrantyMonths <= 120
  ) {
    return addMonthsUtc(input.purchaseDate, input.warrantyMonths);
  }
  return null;
}
