/**
 * Per-company settings for Dell, Lenovo and HP warranty APIs (#143).
 * Stored in `integrationConfigs` under `warranty_dell`, `warranty_lenovo`,
 * and `warranty_hp`, with non-secret fields in `settingsJson` and the API
 * secret sealed in `secretValue` (lib/secretBox.ts).
 */
import {
  WARRANTY_PROVIDERS,
  WARRANTY_PROVIDER_LABELS,
  warrantyIntegrationProvider,
  type WarrantyProvider,
} from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { last4 } from "./discoverySettings";
import { itamError } from "./errors";
import { openSecret } from "./secretBox";
import type { WarrantyRuntime } from "./warrantyFetch";

type Reader = QueryCtx | MutationCtx;

const MIN_SECRET = 8;
const MAX_SECRET = 512;

export type PublicWarrantySettings = {
  provider: WarrantyProvider;
  label: string;
  enabled: boolean;
  fields: Record<string, string | null>;
  secretConfigured: boolean;
  secretLast4: string | null;
  updatedAt: number | null;
  problem: string | null;
};

const FIELD_KEYS: Record<WarrantyProvider, string[]> = {
  dell: ["clientId"],
  lenovo: [],
  hp: ["apiKey", "countryCode"],
};

const COUNTRY_CODE = /^[A-Z]{2}$/;

export function cleanWarrantyFields(
  provider: WarrantyProvider,
  input: Record<string, string | undefined>,
  enabled: boolean,
): Record<string, string> {
  if (provider === "dell") {
    const clientId = input.clientId?.trim() ?? "";
    if (enabled && !clientId) {
      throw itamError("BAD_REQUEST", "Enter the Dell TechDirect client ID.");
    }
    if (clientId.length > 200) {
      throw itamError("BAD_REQUEST", "Dell client ID must be 200 characters or fewer.");
    }
    return clientId ? { clientId } : {};
  }
  if (provider === "hp") {
    const apiKey = input.apiKey?.trim() ?? "";
    const countryCode = (input.countryCode?.trim() || "US").toUpperCase();
    if (enabled && !apiKey) {
      throw itamError("BAD_REQUEST", "Enter the HP Warranty API key.");
    }
    if (apiKey.length > 200) {
      throw itamError("BAD_REQUEST", "HP API key must be 200 characters or fewer.");
    }
    if (!COUNTRY_CODE.test(countryCode)) {
      throw itamError("BAD_REQUEST", "Country code must be a two-letter ISO code, like US or GB.");
    }
    return { ...(apiKey ? { apiKey } : {}), countryCode };
  }
  return {};
}

export function cleanWarrantySecret(provider: WarrantyProvider, secret: string) {
  const value = secret.trim();
  if (value.length < MIN_SECRET || value.length > MAX_SECRET) {
    const label =
      provider === "dell"
        ? "Dell client secret"
        : provider === "lenovo"
          ? "Lenovo ClientId"
          : "HP API secret";
    throw itamError("BAD_REQUEST", `${label} must be between ${MIN_SECRET} and ${MAX_SECRET} characters.`);
  }
  return value;
}

function parseFields(row: Doc<"integrationConfigs"> | null) {
  if (!row) return {} as Record<string, unknown>;
  try {
    const value = JSON.parse(row.settingsJson) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function warrantyRow(ctx: Reader, tenantId: Id<"tenants">, provider: WarrantyProvider) {
  const key = warrantyIntegrationProvider(provider);
  const rows = await ctx.db
    .query("integrationConfigs")
    .withIndex("by_company_and_provider", (q) => q.eq("tenantId", tenantId).eq("provider", key))
    .take(5);
  return rows.sort((left, right) => right.updatedAt - left.updatedAt)[0] ?? null;
}

export function describeWarrantyRow(
  provider: WarrantyProvider,
  row: Doc<"integrationConfigs"> | null,
): PublicWarrantySettings {
  const parsed = parseFields(row);
  const fields: Record<string, string | null> = {};
  for (const key of FIELD_KEYS[provider]) {
    fields[key] = typeof parsed[key] === "string" ? (parsed[key] as string) : key === "countryCode" ? "US" : null;
  }
  const secret = openSecret(row?.secretValue, "integration", row?.tenantId)?.trim() ?? "";
  const runtime = row ? warrantyRuntimeFromRow(provider, row) : null;
  return {
    provider,
    label: WARRANTY_PROVIDER_LABELS[provider],
    enabled: row?.enabled ?? false,
    fields,
    secretConfigured: secret.length >= MIN_SECRET,
    secretLast4: last4(secret || null),
    updatedAt: row?.updatedAt ?? null,
    problem:
      row?.enabled && !runtime
        ? "Saved settings are incomplete. Enter the required credentials again."
        : null,
  };
}

export function warrantyRuntimeFromRow(
  provider: WarrantyProvider,
  row: Doc<"integrationConfigs">,
): WarrantyRuntime | null {
  const parsed = parseFields(row);
  const secret = openSecret(row.secretValue, "integration", row.tenantId)?.trim() ?? "";
  if (secret.length < MIN_SECRET) {
    return null;
  }
  if (provider === "dell") {
    const clientId = typeof parsed.clientId === "string" ? parsed.clientId.trim() : "";
    if (!clientId) return null;
    return { provider: "dell", clientId, clientSecret: secret };
  }
  if (provider === "lenovo") {
    return { provider: "lenovo", clientId: secret };
  }
  const apiKey = typeof parsed.apiKey === "string" ? parsed.apiKey.trim() : "";
  const rawCountry = typeof parsed.countryCode === "string" ? parsed.countryCode.trim().toUpperCase() : "US";
  const countryCode = COUNTRY_CODE.test(rawCountry) ? rawCountry : "US";
  if (!apiKey) return null;
  return { provider: "hp", apiKey, apiSecret: secret, countryCode };
}

export async function enabledWarrantyProviders(ctx: Reader, tenantId: Id<"tenants">): Promise<WarrantyProvider[]> {
  const enabled: WarrantyProvider[] = [];
  for (const provider of WARRANTY_PROVIDERS) {
    const row = await warrantyRow(ctx, tenantId, provider);
    if (row?.enabled && warrantyRuntimeFromRow(provider, row)) {
      enabled.push(provider);
    }
  }
  return enabled;
}
