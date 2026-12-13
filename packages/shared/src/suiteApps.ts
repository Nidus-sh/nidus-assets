export const SUITE_APP_KEYS = ["assets", "pdf"] as const;
export type SuiteAppKey = (typeof SUITE_APP_KEYS)[number];

export interface SuiteAppDetail {
  key: SuiteAppKey;
  name: string;
  description: string;
  url: string;
  defaultEnabled: boolean;
  comingSoon?: boolean;
}

export const SUITE_APP_DETAILS: Record<SuiteAppKey, SuiteAppDetail> = {
  assets: {
    key: "assets",
    name: "Nidus Assets",
    description: "IT asset and inventory management",
    url: "https://assets.nidus.sh",
    defaultEnabled: true,
    comingSoon: false,
  },
  pdf: {
    key: "pdf",
    name: "Nidus Folio",
    description: "Create, edit, redact, and sign PDFs",
    url: "https://folio.nidus.sh",
    defaultEnabled: false,
    comingSoon: true,
  },
};

/**
 * Resolves a company's enabled suite apps. Legacy companies with `enabledApps`
 * unset default to `["assets"]` so existing ITAM tenants keep working without
 * a data migration.
 */
export function resolveEnabledSuiteApps(enabled?: readonly SuiteAppKey[] | null): SuiteAppKey[] {
  if (!enabled) {
    return SUITE_APP_KEYS.filter((key) => SUITE_APP_DETAILS[key].defaultEnabled);
  }
  const allowed = new Set(enabled);
  return SUITE_APP_KEYS.filter((key) => allowed.has(key));
}
