/**
 * Settings for the device sources added after Intune and Datto: Jamf Pro,
 * Kandji and Google Workspace (ChromeOS). One row per company and provider in
 * `integrationConfigs`: non-secret fields in `settingsJson`, the one secret
 * (Jamf client secret, Kandji API token, Google service-account private key)
 * in `secretValue`. Queries return only whether the secret is set and its
 * last four characters.
 */
import type { MdmSource } from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { last4 } from "./discoverySettings";
import { itamError } from "./errors";
import type { MdmRuntime } from "./mdmFetch";
import { openSecret } from "./secretBox";

type Reader = QueryCtx | MutationCtx;

export type MdmFields = {
  jamf: { baseUrl: string; clientId: string };
  kandji: { apiUrl: string };
  google: { customerId: string; adminEmail: string; serviceAccountEmail: string };
};

export type PublicMdmSettings = {
  provider: MdmSource;
  enabled: boolean;
  fields: Record<string, string | null>;
  secretConfigured: boolean;
  secretLast4: string | null;
  updatedAt: number | null;
  problem: string | null;
};

const MIN_SECRET = 8;

/** HTTPS on a public DNS name: no IP literals, localhost or internal names, so a saved URL cannot point Convex at a private address. */
export function publicHttpsOrigin(value: string) {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (
    !host.includes(".") ||
    /^[0-9.]+$/.test(host) ||
    host.includes(":") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".arpa")
  ) {
    return null;
  }
  return url.origin;
}

export function kandjiApiOrigin(value: string) {
  const origin = publicHttpsOrigin(value);
  return origin && /^https:\/\/[a-z0-9-]+\.api(\.eu)?\.kandji\.io$/.test(origin) ? origin : null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validates a save. Returns the settings JSON and the cleaned public fields. */
export function cleanMdmFields(provider: MdmSource, input: Record<string, string | undefined>) {
  if (provider === "jamf") {
    const baseUrl = publicHttpsOrigin(input.baseUrl ?? "");
    const clientId = input.clientId?.trim() ?? "";
    if (!baseUrl) throw itamError("BAD_REQUEST", "Jamf Pro URL must be an https address, like https://yourco.jamfcloud.com.");
    if (!clientId || clientId.length > 200) throw itamError("BAD_REQUEST", "Enter the Jamf API client ID.");
    return { baseUrl, clientId };
  }
  if (provider === "kandji") {
    const apiUrl = kandjiApiOrigin(input.apiUrl ?? "");
    if (!apiUrl) throw itamError("BAD_REQUEST", "Kandji API URL must look like https://yourco.api.kandji.io.");
    return { apiUrl };
  }
  const customerId = input.customerId?.trim() || "my_customer";
  const adminEmail = input.adminEmail?.trim().toLowerCase() ?? "";
  const serviceAccountEmail = input.serviceAccountEmail?.trim().toLowerCase() ?? "";
  if (!/^[A-Za-z0-9_]{1,40}$/.test(customerId)) throw itamError("BAD_REQUEST", "Customer ID is letters and numbers, or my_customer.");
  if (!EMAIL.test(adminEmail)) throw itamError("BAD_REQUEST", "Enter a Google Workspace admin email to act as.");
  if (!EMAIL.test(serviceAccountEmail) || !serviceAccountEmail.endsWith(".iam.gserviceaccount.com")) {
    throw itamError("BAD_REQUEST", "Enter the service account email (…iam.gserviceaccount.com).");
  }
  return { customerId, adminEmail, serviceAccountEmail };
}

export function cleanMdmSecret(provider: MdmSource, secret: string) {
  const value = secret.trim();
  if (provider === "google") {
    // Accept the whole service-account JSON key file or just its private key.
    // A key copied out of the JSON file (not parsed) keeps its `\n` escapes.
    let pem = value.replace(/\\n/g, "\n");
    if (value.startsWith("{")) {
      try {
        const parsed = JSON.parse(value) as { private_key?: unknown };
        pem = typeof parsed.private_key === "string" ? parsed.private_key : "";
      } catch {
        pem = "";
      }
    }
    if (!pem.includes("BEGIN PRIVATE KEY") || pem.length > 8000) {
      throw itamError("BAD_REQUEST", "Paste the service account's JSON key, or its private key.");
    }
    return pem.trim();
  }
  if (value.length < MIN_SECRET || value.length > 4000) {
    throw itamError("BAD_REQUEST", provider === "jamf" ? "Enter the Jamf API client secret." : "Enter the Kandji API token.");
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

const FIELD_KEYS: Record<MdmSource, string[]> = {
  jamf: ["baseUrl", "clientId"],
  kandji: ["apiUrl"],
  google: ["customerId", "adminEmail", "serviceAccountEmail"],
};

export async function mdmRow(ctx: Reader, tenantId: Id<"tenants">, provider: MdmSource) {
  const rows = await ctx.db
    .query("integrationConfigs")
    .withIndex("by_company_and_provider", (q) => q.eq("tenantId", tenantId).eq("provider", provider))
    .take(5);
  return rows.sort((left, right) => right.updatedAt - left.updatedAt)[0] ?? null;
}

export function describeMdmRow(provider: MdmSource, row: Doc<"integrationConfigs"> | null): PublicMdmSettings {
  const parsed = parseFields(row);
  const fields: Record<string, string | null> = {};
  for (const key of FIELD_KEYS[provider]) fields[key] = typeof parsed[key] === "string" ? (parsed[key] as string) : null;
  const secret = openSecret(row?.secretValue, "integration", row?.tenantId)?.trim() ?? "";
  const runtime = row ? mdmRuntimeFromRow(provider, row) : null;
  return {
    provider,
    enabled: row?.enabled ?? false,
    fields,
    secretConfigured: secret.length >= MIN_SECRET,
    secretLast4: provider === "google" ? null : last4(secret || null),
    updatedAt: row?.updatedAt ?? null,
    problem: row?.enabled && !runtime ? "Saved settings are incomplete. Enter every field and the secret again." : null,
  };
}

/** Everything a sync needs, or null when anything is missing or invalid. */
export function mdmRuntimeFromRow(provider: MdmSource, row: Doc<"integrationConfigs">): MdmRuntime | null {
  const parsed = parseFields(row);
  const secret = openSecret(row.secretValue, "integration", row.tenantId)?.trim() ?? "";
  if (secret.length < MIN_SECRET) return null;
  try {
    if (provider === "jamf") {
      const fields = cleanMdmFields("jamf", parsed as Record<string, string>) as MdmFields["jamf"];
      return { provider: "jamf", baseUrl: fields.baseUrl, clientId: fields.clientId, clientSecret: secret };
    }
    if (provider === "kandji") {
      const fields = cleanMdmFields("kandji", parsed as Record<string, string>) as MdmFields["kandji"];
      return { provider: "kandji", apiUrl: fields.apiUrl, apiToken: secret };
    }
    const fields = cleanMdmFields("google", parsed as Record<string, string>) as MdmFields["google"];
    return { provider: "google", ...fields, privateKeyPem: secret };
  } catch {
    return null;
  }
}
