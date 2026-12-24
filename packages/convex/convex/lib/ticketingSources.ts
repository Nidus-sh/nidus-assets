/**
 * Shared configuration, validation, secret sealing/opening, and runtime resolution
 * for all ticketing integrations (#152): Freshdesk, HaloPSA, ConnectWise,
 * Autotask, Zendesk, and Jira Service Management.
 *
 * Mirrors `lib/mdmSources.ts`: one `integrationConfigs` row per company and
 * provider. Non-secret fields live in `settingsJson`; all secrets live in a
 * single JSON object sealed with `sealSecret(..., "integration", tenantId)` in
 * `secretValue`. Queries never return secret values (only configured + last4).
 */
import {
  TICKETING_PROVIDER_LABELS,
  TICKETING_PROVIDER_META,
  canonicalFreshdeskDomain,
  canonicalPublicHttpsOrigin,
  canonicalZendeskSubdomain,
  type TicketingProvider,
} from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { assertSecretOmitted, auditSecret, last4 } from "./discoverySettings";
import { itamError } from "./errors";
import {
  describeFreshdeskRow,
  existingFreshdeskSecrets,
  freshdeskEnvMatchesCompany,
  freshdeskRuntimeFromRow,
  normalizeFreshdeskWrite,
  readFreshdeskEnv,
} from "./freshdeskSettings";
import { openSecret } from "./secretBox";

type Reader = QueryCtx | MutationCtx;

const MIN_SECRET = 8;
const MAX_SECRET = 512;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SAFE_KEY = /^[A-Za-z0-9._ -]{1,80}$/;
const SAFE_SLUG = /^[A-Za-z0-9_-]{1,80}$/;
const NUMERIC_ID = /^\d{1,12}$/;
const JIRA_PROJECT = /^[A-Z][A-Z0-9_]{0,19}$/;

export type FreshdeskProviderRuntime = {
  provider: "freshdesk";
  domain: string;
  apiKey: string;
  webhookSecret: string;
  assetTagField: string | null;
  ingestSince: number;
  persistWatermark: boolean;
};

export type HaloPsaRuntime = {
  provider: "halopsa";
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  tenant: string | null;
  ticketTypeId: string | null;
  assetTagField: string | null;
  webhookSecret: string | null;
  ingestSince: number;
  persistWatermark: boolean;
};

export type ConnectWiseRuntime = {
  provider: "connectwise";
  siteUrl: string;
  companyId: string;
  publicKey: string;
  privateKey: string;
  clientId: string;
  boardName: string | null;
  assetTagField: string | null;
  webhookSecret: string | null;
  ingestSince: number;
  persistWatermark: boolean;
};

export type AutotaskRuntime = {
  provider: "autotask";
  zoneUrl: string;
  username: string;
  integrationCode: string;
  secret: string;
  companyId: string | null;
  queueId: string | null;
  assetTagField: string | null;
  webhookSecret: string | null;
  ingestSince: number;
  persistWatermark: boolean;
};

export type ZendeskRuntime = {
  provider: "zendesk";
  subdomain: string;
  email: string;
  apiToken: string;
  assetTagField: string | null;
  webhookSecret: string | null;
  ingestSince: number;
  persistWatermark: boolean;
};

export type JiraSmRuntime = {
  provider: "jira_sm";
  siteUrl: string;
  email: string;
  apiToken: string;
  projectKey: string | null;
  issueType: string | null;
  assetTagField: string | null;
  webhookSecret: string | null;
  ingestSince: number;
  persistWatermark: boolean;
};

export type TicketingRuntime =
  | FreshdeskProviderRuntime
  | HaloPsaRuntime
  | ConnectWiseRuntime
  | AutotaskRuntime
  | ZendeskRuntime
  | JiraSmRuntime;

export type PublicTicketingSettings = {
  provider: TicketingProvider;
  label: string;
  enabled: boolean;
  source: "database" | "environment" | "unconfigured";
  fields: Record<string, string | null>;
  secretsConfigured: Record<string, boolean>;
  secretsLast4: Record<string, string | null>;
  ingestSince: number | null;
  updatedAt: number | null;
  problem: string | null;
  webhookPath: string | null;
  sidebarPath: string | null;
  supportsCreate: boolean;
  supportsSidebar: boolean;
  supportsWebhook: boolean;
};

export function runtimeBaseOrigin(runtime: TicketingRuntime): string {
  switch (runtime.provider) {
    case "freshdesk":
      return runtime.domain;
    case "halopsa":
      return runtime.baseUrl;
    case "connectwise":
      return runtime.siteUrl;
    case "autotask":
      return runtime.zoneUrl;
    case "zendesk":
      return runtime.subdomain;
    case "jira_sm":
      return runtime.siteUrl;
  }
}

export function runtimeSecrets(runtime: TicketingRuntime): string[] {
  const list: Array<string | null | undefined> = [];
  switch (runtime.provider) {
    case "freshdesk":
      list.push(runtime.apiKey, runtime.webhookSecret);
      break;
    case "halopsa":
      list.push(runtime.clientSecret, runtime.webhookSecret);
      break;
    case "connectwise":
      list.push(runtime.privateKey, runtime.webhookSecret);
      break;
    case "autotask":
      list.push(runtime.secret, runtime.webhookSecret);
      break;
    case "zendesk":
      list.push(runtime.apiToken, runtime.webhookSecret);
      break;
    case "jira_sm":
      list.push(runtime.apiToken, runtime.webhookSecret);
      break;
  }
  return list.filter((value): value is string => typeof value === "string" && value.length >= MIN_SECRET);
}

export function publicSettingsOrigin(settings: PublicTicketingSettings): string | null {
  switch (settings.provider) {
    case "freshdesk":
      return settings.fields.domain ?? null;
    case "halopsa":
      return settings.fields.baseUrl ?? null;
    case "connectwise":
      return settings.fields.siteUrl ?? null;
    case "autotask":
      return settings.fields.zoneUrl ?? null;
    case "zendesk":
      return settings.fields.subdomain ?? null;
    case "jira_sm":
      return settings.fields.siteUrl ?? null;
  }
}

export function publicSettingsExtra(settings: PublicTicketingSettings) {
  return {
    companyId: settings.fields.companyId ?? null,
    projectKey: settings.fields.projectKey ?? null,
  };
}

export async function ticketingProviderRows(
  ctx: Reader,
  tenantId: Id<"tenants">,
  provider: TicketingProvider,
) {
  const rows = await ctx.db
    .query("integrationConfigs")
    .withIndex("by_company_and_provider", (q) => q.eq("tenantId", tenantId).eq("provider", provider))
    .take(5);
  rows.sort((left, right) => right.updatedAt - left.updatedAt);
  return rows;
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function existingProviderSecrets(
  provider: TicketingProvider,
  row: Doc<"integrationConfigs"> | null,
): Record<string, string | null> {
  if (provider === "freshdesk") {
    const fd = existingFreshdeskSecrets(row);
    return { apiKey: fd.apiKey, webhookSecret: fd.webhookSecret };
  }
  const opened = openSecret(row?.secretValue, "integration", row?.tenantId);
  const parsed = parseJsonObject(opened);
  const out: Record<string, string | null> = {};
  for (const spec of TICKETING_PROVIDER_META[provider].secrets) {
    const val = parsed[spec.key];
    out[spec.key] = typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
  }
  return out;
}

function requireSecretValue(value: string, label: string) {
  if (value.length < MIN_SECRET || value.length > MAX_SECRET) {
    throw itamError("BAD_REQUEST", `${label} must be between ${MIN_SECRET} and ${MAX_SECRET} characters.`);
  }
  return value;
}

function keepOrSetSecret(
  provided: string | undefined,
  existing: string | null,
  label: string,
  required: boolean,
) {
  const next = provided?.trim() ?? "";
  if (next) {
    return requireSecretValue(next, label);
  }
  if (existing && existing.length >= MIN_SECRET) {
    return existing;
  }
  if (!required) {
    return null;
  }
  throw itamError("BAD_REQUEST", `Enter the ${label} to save. Leave it blank only after it is already saved.`);
}

function optionalField(raw: string | undefined, max: number, label: string, pattern?: RegExp): string | null {
  const val = raw?.trim() ?? "";
  if (!val) return null;
  if (val.length > max || (pattern && !pattern.test(val))) {
    throw itamError("BAD_REQUEST", `${label} is not valid.`);
  }
  return val;
}

function cleanProviderFields(
  provider: Exclude<TicketingProvider, "freshdesk">,
  input: Record<string, string | undefined>,
): Record<string, string | null> {
  if (provider === "halopsa") {
    const baseUrl = canonicalPublicHttpsOrigin(input.baseUrl ?? "");
    if (!baseUrl) {
      throw itamError("BAD_REQUEST", "HaloPSA URL must be a public https address, like https://acme.halopsa.com.");
    }
    const clientId = input.clientId?.trim() ?? "";
    if (!clientId || clientId.length > 200) {
      throw itamError("BAD_REQUEST", "Enter the HaloPSA OAuth client ID.");
    }
    const tenant = optionalField(input.tenant, 80, "Hosted tenant", SAFE_SLUG);
    const ticketTypeId = optionalField(input.ticketTypeId, 12, "Default ticket type ID", NUMERIC_ID);
    const assetTagField = optionalField(input.assetTagField, 80, "Asset tag custom field", SAFE_KEY);
    return { baseUrl, clientId, tenant, ticketTypeId, assetTagField };
  }

  if (provider === "connectwise") {
    const siteUrl = canonicalPublicHttpsOrigin(input.siteUrl ?? "");
    if (!siteUrl) {
      throw itamError("BAD_REQUEST", "ConnectWise API URL must be a public https address, like https://api-na.myconnectwise.net.");
    }
    const companyId = input.companyId?.trim() ?? "";
    if (!companyId || !SAFE_SLUG.test(companyId)) {
      throw itamError("BAD_REQUEST", "Enter a valid ConnectWise company ID.");
    }
    const publicKey = input.publicKey?.trim() ?? "";
    if (!publicKey || publicKey.length > 200) {
      throw itamError("BAD_REQUEST", "Enter the ConnectWise API public key.");
    }
    const clientId = input.clientId?.trim() ?? "";
    if (!clientId || clientId.length > 200) {
      throw itamError("BAD_REQUEST", "Enter the ConnectWise Developer Client ID.");
    }
    const boardName = optionalField(input.boardName, 100, "Default service board");
    const assetTagField = optionalField(input.assetTagField, 80, "Asset tag custom field", SAFE_KEY);
    return { siteUrl, companyId, publicKey, clientId, boardName, assetTagField };
  }

  if (provider === "autotask") {
    const zoneUrl = canonicalPublicHttpsOrigin(input.zoneUrl ?? "");
    if (!zoneUrl) {
      throw itamError("BAD_REQUEST", "Autotask zone URL must be a public https address, like https://webservices3.autotask.net.");
    }
    const username = input.username?.trim() ?? "";
    if (!username || username.length > 200) {
      throw itamError("BAD_REQUEST", "Enter the Autotask API username.");
    }
    const integrationCode = input.integrationCode?.trim() ?? "";
    if (!integrationCode || integrationCode.length > 200) {
      throw itamError("BAD_REQUEST", "Enter the Autotask API integration code.");
    }
    const companyId = optionalField(input.companyId, 12, "Default company ID", NUMERIC_ID);
    const queueId = optionalField(input.queueId, 12, "Default queue ID", NUMERIC_ID);
    const assetTagField = optionalField(input.assetTagField, 80, "Asset tag UDF name", SAFE_KEY);
    return { zoneUrl, username, integrationCode, companyId, queueId, assetTagField };
  }

  if (provider === "zendesk") {
    const subdomain = canonicalZendeskSubdomain(input.subdomain ?? "");
    if (!subdomain) {
      throw itamError("BAD_REQUEST", "Zendesk subdomain must be a zendesk.com subdomain, like acme.zendesk.com.");
    }
    const email = input.email?.trim().toLowerCase() ?? "";
    if (!EMAIL_RE.test(email) || email.length > 200) {
      throw itamError("BAD_REQUEST", "Enter a valid Zendesk agent email address.");
    }
    const assetTagField = optionalField(input.assetTagField, 80, "Asset tag custom field ID", SAFE_KEY);
    return { subdomain, email, assetTagField };
  }

  // jira_sm
  const siteUrl = canonicalPublicHttpsOrigin(input.siteUrl ?? "");
  if (!siteUrl) {
    throw itamError("BAD_REQUEST", "Jira site URL must be a public https address, like https://acme.atlassian.net.");
  }
  const email = input.email?.trim().toLowerCase() ?? "";
  if (!EMAIL_RE.test(email) || email.length > 200) {
    throw itamError("BAD_REQUEST", "Enter a valid Atlassian account email address.");
  }
  const rawProject = input.projectKey?.trim().toUpperCase() ?? "";
  if (rawProject && !JIRA_PROJECT.test(rawProject)) {
    throw itamError("BAD_REQUEST", "Project key must be uppercase letters and digits, like IT or SD.");
  }
  const projectKey = rawProject || null;
  const issueType = optionalField(input.issueType, 80, "Default issue type");
  const assetTagField = optionalField(input.assetTagField, 80, "Asset tag custom field", SAFE_KEY);
  return { siteUrl, email, projectKey, issueType, assetTagField };
}

export function normalizeTicketingWrite(
  provider: TicketingProvider,
  args: {
    enabled: boolean;
    fields: Record<string, string | undefined>;
    secrets?: Record<string, string | undefined>;
  },
  existingRow: Doc<"integrationConfigs"> | null,
  now: number,
) {
  if (provider === "freshdesk") {
    const existing = existingFreshdeskSecrets(existingRow);
    const stored = parseJsonObject(existingRow?.settingsJson);
    const existingSince =
      typeof stored.ingestSince === "number" && Number.isFinite(stored.ingestSince) ? stored.ingestSince : null;
    const next = normalizeFreshdeskWrite(
      {
        enabled: args.enabled,
        domain: args.fields.domain ?? "",
        assetTagField: args.fields.assetTagField,
        apiKey: args.secrets?.apiKey,
        webhookSecret: args.secrets?.webhookSecret,
      },
      existing,
      existingSince,
      now,
    );
    return {
      enabled: next.enabled,
      ingestSince: next.ingestSince,
      settingsJson: next.settingsJson,
      secretValue: next.secretValue,
      secretEnvName: "FRESHDESK_API_KEY",
      secretsLast4: {
        apiKey: last4(next.apiKey),
        webhookSecret: last4(next.webhookSecret),
      },
      rawSecrets: [args.secrets?.apiKey, args.secrets?.webhookSecret, next.apiKey, next.webhookSecret],
      auditView: {
        provider,
        enabled: next.enabled,
        domain: next.domain,
        assetTagField: next.assetTagField,
        ingestSince: next.ingestSince,
        apiKey: auditSecret(next.apiKey),
        webhookSecret: auditSecret(next.webhookSecret),
      },
    };
  }

  const cleanedFields = cleanProviderFields(provider, args.fields);
  const stored = parseJsonObject(existingRow?.settingsJson);
  const existingSince =
    typeof stored.ingestSince === "number" && Number.isFinite(stored.ingestSince) ? stored.ingestSince : null;
  const ingestSince = existingSince ?? (args.enabled ? now : null);
  const existingSecrets = existingProviderSecrets(provider, existingRow);

  const meta = TICKETING_PROVIDER_META[provider];
  const resolvedSecrets: Record<string, string> = {};
  const secretsLast4: Record<string, string | null> = {};
  const auditSecrets: Record<string, ReturnType<typeof auditSecret>> = {};
  const rawSecrets: Array<string | null | undefined> = [];

  for (const spec of meta.secrets) {
    const provided = args.secrets?.[spec.key];
    rawSecrets.push(provided);
    const val = keepOrSetSecret(
      provided,
      existingSecrets[spec.key] ?? null,
      spec.label,
      args.enabled && spec.requiredWhenEnabled,
    );
    rawSecrets.push(val);
    if (val) {
      resolvedSecrets[spec.key] = val;
    }
    secretsLast4[spec.key] = last4(val);
    auditSecrets[spec.key] = auditSecret(val);
  }

  const secretValue = Object.keys(resolvedSecrets).length > 0 ? JSON.stringify(resolvedSecrets) : undefined;
  const auditView = {
    provider,
    enabled: args.enabled,
    fields: cleanedFields,
    ingestSince,
    secrets: auditSecrets,
  };
  assertSecretOmitted(auditView, rawSecrets);

  return {
    enabled: args.enabled,
    ingestSince,
    settingsJson: JSON.stringify({ ...cleanedFields, ingestSince }),
    secretValue,
    secretEnvName: `${provider.toUpperCase()}_SECRETS`,
    secretsLast4,
    rawSecrets,
    auditView,
  };
}

function providerPaths(provider: TicketingProvider, slug: string) {
  if (provider === "freshdesk") {
    return {
      webhookPath: `/freshdesk/webhook/${slug}`,
      sidebarPath: `/freshdesk/sidebar/${slug}`,
    };
  }
  return {
    webhookPath: `/ticketing/webhook/${provider}/${slug}`,
    sidebarPath: `/ticketing/sidebar/${provider}/${slug}`,
  };
}

export function describeTicketingRow(
  provider: TicketingProvider,
  row: Doc<"integrationConfigs"> | null,
  slug: string,
): PublicTicketingSettings {
  const meta = TICKETING_PROVIDER_META[provider];

  if (provider === "freshdesk") {
    const fd = describeFreshdeskRow(row, slug);
    return {
      provider: "freshdesk",
      label: meta.label,
      enabled: fd.enabled,
      source: fd.source,
      fields: {
        domain: fd.domain,
        assetTagField: fd.assetTagField,
      },
      secretsConfigured: {
        apiKey: fd.apiKeyConfigured,
        webhookSecret: fd.webhookSecretConfigured,
      },
      secretsLast4: {
        apiKey: fd.apiKeyLast4,
        webhookSecret: fd.webhookSecretLast4,
      },
      ingestSince: fd.ingestSince,
      updatedAt: fd.updatedAt,
      problem: fd.problem,
      webhookPath: fd.webhookPath,
      sidebarPath: fd.sidebarPath,
      supportsCreate: meta.supportsCreate,
      supportsSidebar: meta.supportsSidebar,
      supportsWebhook: meta.supportsWebhook,
    };
  }

  const parsed = parseJsonObject(row?.settingsJson);
  const fields: Record<string, string | null> = {};
  for (const spec of meta.fields) {
    const val = parsed[spec.key];
    fields[spec.key] = typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
  }
  const ingestSince =
    typeof parsed.ingestSince === "number" && Number.isFinite(parsed.ingestSince) ? parsed.ingestSince : null;
  const secrets = existingProviderSecrets(provider, row);
  const secretsConfigured: Record<string, boolean> = {};
  const secretsLast4: Record<string, string | null> = {};
  for (const spec of meta.secrets) {
    const val = secrets[spec.key];
    secretsConfigured[spec.key] = Boolean(val && val.length >= MIN_SECRET);
    secretsLast4[spec.key] = last4(val);
  }
  const runtime = row ? ticketingRuntimeFromRow(provider, row, Date.now()) : null;
  const problem =
    row?.enabled && !runtime
      ? `Saved ${meta.label} settings are incomplete. Check the required fields and credentials.`
      : null;

  const result: PublicTicketingSettings = {
    provider,
    label: meta.label,
    enabled: row?.enabled ?? false,
    source: row ? "database" : "unconfigured",
    fields,
    secretsConfigured,
    secretsLast4,
    ingestSince,
    updatedAt: row?.updatedAt ?? null,
    problem,
    ...providerPaths(provider, slug),
    supportsCreate: meta.supportsCreate,
    supportsSidebar: meta.supportsSidebar,
    supportsWebhook: meta.supportsWebhook,
  };
  assertSecretOmitted(result, Object.values(secrets));
  return result;
}

export function ticketingRuntimeFromRow(
  provider: TicketingProvider,
  row: Doc<"integrationConfigs">,
  now: number,
): TicketingRuntime | null {
  if (!row.enabled) return null;

  if (provider === "freshdesk") {
    const fd = freshdeskRuntimeFromRow(row, now);
    return fd ? { provider: "freshdesk", ...fd } : null;
  }

  const parsed = parseJsonObject(row.settingsJson);
  const secrets = existingProviderSecrets(provider, row);
  const ingestSince =
    typeof parsed.ingestSince === "number" && Number.isFinite(parsed.ingestSince) ? parsed.ingestSince : now;
  const persistWatermark = !(typeof parsed.ingestSince === "number" && Number.isFinite(parsed.ingestSince));
  const str = (key: string) => (typeof parsed[key] === "string" && parsed[key].trim() ? parsed[key].trim() : null);

  if (provider === "halopsa") {
    const baseUrl = canonicalPublicHttpsOrigin(str("baseUrl") ?? "");
    const clientId = str("clientId");
    const clientSecret = secrets.clientSecret;
    if (!baseUrl || !clientId || !clientSecret || clientSecret.length < MIN_SECRET) return null;
    return {
      provider: "halopsa",
      baseUrl,
      clientId,
      clientSecret,
      tenant: str("tenant"),
      ticketTypeId: str("ticketTypeId"),
      assetTagField: str("assetTagField"),
      webhookSecret: secrets.webhookSecret,
      ingestSince,
      persistWatermark,
    };
  }

  if (provider === "connectwise") {
    const siteUrl = canonicalPublicHttpsOrigin(str("siteUrl") ?? "");
    const companyId = str("companyId");
    const publicKey = str("publicKey");
    const clientId = str("clientId");
    const privateKey = secrets.privateKey;
    if (!siteUrl || !companyId || !publicKey || !clientId || !privateKey || privateKey.length < MIN_SECRET) {
      return null;
    }
    return {
      provider: "connectwise",
      siteUrl,
      companyId,
      publicKey,
      privateKey,
      clientId,
      boardName: str("boardName"),
      assetTagField: str("assetTagField"),
      webhookSecret: secrets.webhookSecret,
      ingestSince,
      persistWatermark,
    };
  }

  if (provider === "autotask") {
    const zoneUrl = canonicalPublicHttpsOrigin(str("zoneUrl") ?? "");
    const username = str("username");
    const integrationCode = str("integrationCode");
    const secret = secrets.secret;
    if (!zoneUrl || !username || !integrationCode || !secret || secret.length < MIN_SECRET) return null;
    return {
      provider: "autotask",
      zoneUrl,
      username,
      integrationCode,
      secret,
      companyId: str("companyId"),
      queueId: str("queueId"),
      assetTagField: str("assetTagField"),
      webhookSecret: secrets.webhookSecret,
      ingestSince,
      persistWatermark,
    };
  }

  if (provider === "zendesk") {
    const subdomain = canonicalZendeskSubdomain(str("subdomain") ?? "");
    const email = str("email")?.toLowerCase() ?? null;
    const apiToken = secrets.apiToken;
    if (!subdomain || !email || !EMAIL_RE.test(email) || !apiToken || apiToken.length < MIN_SECRET) return null;
    return {
      provider: "zendesk",
      subdomain,
      email,
      apiToken,
      assetTagField: str("assetTagField"),
      webhookSecret: secrets.webhookSecret,
      ingestSince,
      persistWatermark,
    };
  }

  // jira_sm
  const siteUrl = canonicalPublicHttpsOrigin(str("siteUrl") ?? "");
  const email = str("email")?.toLowerCase() ?? null;
  const apiToken = secrets.apiToken;
  if (!siteUrl || !email || !EMAIL_RE.test(email) || !apiToken || apiToken.length < MIN_SECRET) return null;
  return {
    provider: "jira_sm",
    siteUrl,
    email,
    apiToken,
    projectKey: str("projectKey")?.toUpperCase() ?? null,
    issueType: str("issueType"),
    assetTagField: str("assetTagField"),
    webhookSecret: secrets.webhookSecret,
    ingestSince,
    persistWatermark,
  };
}

/**
 * Loads the webhook secret for a provider (including Freshdesk env fallback).
 * Used for sidebar token generation and webhook/sidebar HTTP auth.
 */
export function webhookSecretForRow(
  provider: TicketingProvider,
  row: Doc<"integrationConfigs"> | null,
  slug: string,
): string | null {
  if (provider === "freshdesk") {
    const secrets = existingFreshdeskSecrets(row);
    const env = !row && freshdeskEnvMatchesCompany(slug) ? readFreshdeskEnv() : null;
    return secrets.webhookSecret ?? env?.webhookSecret ?? null;
  }
  return existingProviderSecrets(provider, row).webhookSecret ?? null;
}

export function freshdeskEnvRuntime(slug: string, now: number): FreshdeskProviderRuntime | null {
  const env = readFreshdeskEnv();
  if (!env || !freshdeskEnvMatchesCompany(slug)) {
    return null;
  }
  return {
    provider: "freshdesk",
    ...env,
    ingestSince: now - 2 * 60 * 60 * 1000,
    persistWatermark: false,
  };
}

export function providerLabel(provider: TicketingProvider) {
  return TICKETING_PROVIDER_LABELS[provider];
}

export function canonicalDomainOrOriginForRow(
  provider: TicketingProvider,
  row: Doc<"integrationConfigs"> | null,
  slug: string,
) {
  const described = describeTicketingRow(provider, row, slug);
  if (provider === "freshdesk") {
    return described.fields.domain ? canonicalFreshdeskDomain(described.fields.domain) : null;
  }
  return publicSettingsOrigin(described);
}
