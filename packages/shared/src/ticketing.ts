import {
  canonicalFreshdeskDomain,
  freshdeskAgentTicketUrl,
  freshdeskAssetContext,
  freshdeskNewTicketUrl,
  freshdeskTicketHref,
  freshdeskTicketUrl,
  parseFreshdeskTicketRef,
  type FreshdeskAssetContextInput,
} from "./freshdesk";
import {
  TICKETING_PROVIDER_LABELS,
  TICKETING_PROVIDERS,
  type TicketingProvider,
} from "./model";

export type TicketingFieldSpec = {
  key: string;
  label: string;
  placeholder: string;
  required: boolean;
  help?: string;
};

export type TicketingSecretSpec = {
  key: string;
  label: string;
  placeholder: string;
  requiredWhenEnabled: boolean;
  help?: string;
};

export type TicketingProviderMeta = {
  provider: TicketingProvider;
  label: string;
  shortDescription: string;
  ticketIdPlaceholder: string;
  supportsCreate: boolean;
  supportsSidebar: boolean;
  supportsWebhook: boolean;
  fields: readonly TicketingFieldSpec[];
  secrets: readonly TicketingSecretSpec[];
};

export const TICKETING_PROVIDER_META: Record<TicketingProvider, TicketingProviderMeta> = {
  freshdesk: {
    provider: "freshdesk",
    label: TICKETING_PROVIDER_LABELS.freshdesk,
    shortDescription: "Freshdesk helpdesk tickets, webhook ingest, and sidebar lookup.",
    ticketIdPlaceholder: "1234 or https://acme.freshdesk.com/a/tickets/1234",
    supportsCreate: true,
    supportsSidebar: true,
    supportsWebhook: true,
    fields: [
      { key: "domain", label: "Freshdesk domain", placeholder: "acme.freshdesk.com", required: true },
      { key: "assetTagField", label: "Asset tag custom field", placeholder: "cf_asset_tag", required: false },
    ],
    secrets: [
      { key: "apiKey", label: "API key", placeholder: "Freshdesk API key", requiredWhenEnabled: true },
      { key: "webhookSecret", label: "Webhook secret", placeholder: "Shared secret for webhooks and sidebar", requiredWhenEnabled: true },
    ],
  },
  halopsa: {
    provider: "halopsa",
    label: TICKETING_PROVIDER_LABELS.halopsa,
    shortDescription: "HaloPSA tickets via OAuth client credentials, webhook ingest, and custom-tab lookup.",
    ticketIdPlaceholder: "12345 or https://acme.halopsa.com/tickets?id=12345",
    supportsCreate: true,
    supportsSidebar: true,
    supportsWebhook: true,
    fields: [
      { key: "baseUrl", label: "HaloPSA URL", placeholder: "https://acme.halopsa.com", required: true },
      { key: "clientId", label: "Client ID", placeholder: "OAuth application client ID", required: true },
      { key: "tenant", label: "Hosted tenant (optional)", placeholder: "acme", required: false, help: "Required only on HaloPSA hosted instances that append ?tenant= to /auth/token." },
      { key: "ticketTypeId", label: "Default ticket type ID", placeholder: "1", required: false },
      { key: "assetTagField", label: "Asset tag custom field", placeholder: "CFasset_tag", required: false },
    ],
    secrets: [
      { key: "clientSecret", label: "Client secret", placeholder: "OAuth client secret", requiredWhenEnabled: true },
      { key: "webhookSecret", label: "Webhook / sidebar secret", placeholder: "Optional secret for webhooks and sidebar", requiredWhenEnabled: false },
    ],
  },
  connectwise: {
    provider: "connectwise",
    label: TICKETING_PROVIDER_LABELS.connectwise,
    shortDescription: "ConnectWise PSA service tickets, callback ingest, and custom pod lookup.",
    ticketIdPlaceholder: "45678 or ConnectWise ticket URL",
    supportsCreate: true,
    supportsSidebar: true,
    supportsWebhook: true,
    fields: [
      { key: "siteUrl", label: "ConnectWise API URL", placeholder: "https://api-na.myconnectwise.net", required: true },
      { key: "companyId", label: "Company ID", placeholder: "acme", required: true },
      { key: "publicKey", label: "Public key", placeholder: "API member public key", required: true },
      { key: "clientId", label: "Client ID", placeholder: "ConnectWise Developer Client ID", required: true },
      { key: "boardName", label: "Default service board", placeholder: "Service Desk", required: false },
      { key: "assetTagField", label: "Asset tag custom field", placeholder: "Asset Tag", required: false },
    ],
    secrets: [
      { key: "privateKey", label: "Private key", placeholder: "API member private key", requiredWhenEnabled: true },
      { key: "webhookSecret", label: "Webhook / pod secret", placeholder: "Optional secret for webhooks and sidebar", requiredWhenEnabled: false },
    ],
  },
  autotask: {
    provider: "autotask",
    label: TICKETING_PROVIDER_LABELS.autotask,
    shortDescription: "Datto Autotask PSA tickets, callout ingest, and LiveLink lookup.",
    ticketIdPlaceholder: "12345 or T20261224.0001",
    supportsCreate: true,
    supportsSidebar: true,
    supportsWebhook: true,
    fields: [
      { key: "zoneUrl", label: "Autotask zone URL", placeholder: "https://webservices3.autotask.net", required: true },
      { key: "username", label: "API username", placeholder: "api-user@acme.com", required: true },
      { key: "integrationCode", label: "API integration code", placeholder: "Tracking identifier", required: true },
      { key: "companyId", label: "Default company ID", placeholder: "0", required: false, help: "Numeric Autotask company ID used when opening new tickets." },
      { key: "queueId", label: "Default queue ID", placeholder: "29682833", required: false },
      { key: "assetTagField", label: "Asset tag UDF name", placeholder: "AssetTag", required: false },
    ],
    secrets: [
      { key: "secret", label: "API secret", placeholder: "API user secret", requiredWhenEnabled: true },
      { key: "webhookSecret", label: "Webhook / LiveLink secret", placeholder: "Optional secret for webhooks and sidebar", requiredWhenEnabled: false },
    ],
  },
  zendesk: {
    provider: "zendesk",
    label: TICKETING_PROVIDER_LABELS.zendesk,
    shortDescription: "Zendesk Support tickets, trigger webhooks, and ticket sidebar app lookup.",
    ticketIdPlaceholder: "1234 or https://acme.zendesk.com/agent/tickets/1234",
    supportsCreate: true,
    supportsSidebar: true,
    supportsWebhook: true,
    fields: [
      { key: "subdomain", label: "Zendesk subdomain", placeholder: "acme.zendesk.com", required: true },
      { key: "email", label: "Agent email", placeholder: "it@acme.com", required: true },
      { key: "assetTagField", label: "Asset tag custom field ID", placeholder: "360001234567", required: false },
    ],
    secrets: [
      { key: "apiToken", label: "API token", placeholder: "Zendesk API token", requiredWhenEnabled: true },
      { key: "webhookSecret", label: "Webhook / sidebar secret", placeholder: "Optional secret for webhooks and sidebar", requiredWhenEnabled: false },
    ],
  },
  jira_sm: {
    provider: "jira_sm",
    label: TICKETING_PROVIDER_LABELS.jira_sm,
    shortDescription: "Jira Service Management issues, automation webhooks, and issue panel lookup.",
    ticketIdPlaceholder: "IT-123 or https://acme.atlassian.net/browse/IT-123",
    supportsCreate: true,
    supportsSidebar: true,
    supportsWebhook: true,
    fields: [
      { key: "siteUrl", label: "Jira site URL", placeholder: "https://acme.atlassian.net", required: true },
      { key: "email", label: "Account email", placeholder: "it@acme.com", required: true },
      { key: "projectKey", label: "Default project key", placeholder: "IT", required: false },
      { key: "issueType", label: "Default issue type", placeholder: "Incident", required: false },
      { key: "assetTagField", label: "Asset tag custom field", placeholder: "customfield_10050", required: false },
    ],
    secrets: [
      { key: "apiToken", label: "API token", placeholder: "Atlassian API token", requiredWhenEnabled: true },
      { key: "webhookSecret", label: "Webhook / panel secret", placeholder: "Optional secret for webhooks and sidebar", requiredWhenEnabled: false },
    ],
  },
};

export function isTicketingProvider(value: string): value is TicketingProvider {
  return (TICKETING_PROVIDERS as readonly string[]).includes(value);
}

/** Legacy rows before #152 omit `provider`; they always belong to Freshdesk. */
export function normalizeTicketingProvider(value: string | null | undefined): TicketingProvider {
  if (value && isTicketingProvider(value)) {
    return value;
  }
  return "freshdesk";
}

const ZENDESK_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.zendesk\.com$/;
const ZENDESK_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_ID = /^\d{1,20}$/;
const AUTOTASK_NUMBER = /^T\d{8}\.\d{1,6}$/i;
const JIRA_KEY = /^[A-Z][A-Z0-9_]{0,19}-\d{1,12}$/;

/**
 * Strict public HTTPS origin check (SSRF guard). Rejects plain HTTP, credentials,
 * non-default ports, IP literals (IPv4/IPv6), localhost, and private/internal DNS suffixes.
 */
export function canonicalPublicHttpsOrigin(value: string): string | null {
  const raw = value.trim();
  if (!raw || /^http:\/\//i.test(raw)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(/^https:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return null;
  }
  if (
    !host.includes(".") ||
    /^[0-9.]+$/.test(host) ||
    host.includes(":") ||
    host.startsWith("[") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".arpa") ||
    host.endsWith(".lan") ||
    host.endsWith(".intranet") ||
    host.endsWith(".corp")
  ) {
    return null;
  }
  return `https://${host}`;
}

/** Accepts `acme`, `acme.zendesk.com`, or `https://acme.zendesk.com/...` and normalizes to `acme.zendesk.com`. */
export function canonicalZendeskSubdomain(value: string): string | null {
  let candidate = value.trim().toLowerCase();
  if (!candidate || candidate.startsWith("http://")) {
    return null;
  }
  if (candidate.startsWith("https://")) {
    candidate = candidate.slice("https://".length);
  }
  candidate = candidate.split("/")[0]?.split("?")[0]?.split("#")[0] ?? "";
  if (!candidate || candidate.includes("@") || candidate.includes(":")) {
    return null;
  }
  if (ZENDESK_LABEL.test(candidate)) {
    return `${candidate}.zendesk.com`;
  }
  return ZENDESK_DOMAIN.test(candidate) ? candidate : null;
}

/** Validates and normalizes the provider's base URL / domain into a canonical HTTPS origin. */
export function canonicalProviderOrigin(provider: TicketingProvider, value: string): string | null {
  if (provider === "freshdesk") {
    const domain = canonicalFreshdeskDomain(value);
    return domain ? `https://${domain}` : null;
  }
  if (provider === "zendesk") {
    const sub = canonicalZendeskSubdomain(value);
    return sub ? `https://${sub}` : null;
  }
  return canonicalPublicHttpsOrigin(value);
}

export type TicketingTicketRef =
  | { ok: true; ticketId: string }
  | { ok: false; error: string };

function tryParseUrl(raw: string): URL | null {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || url.port) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

function hostMatches(url: URL, expectedOrigin: string | null) {
  if (!expectedOrigin) return true;
  try {
    return url.hostname.toLowerCase() === new URL(expectedOrigin).hostname.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Parses a ticket ID/number or pasted ticket URL for any supported ticketing provider.
 */
export function parseTicketingRef(
  provider: TicketingProvider,
  input: string,
  baseUrlOrDomain: string | null | undefined,
): TicketingTicketRef {
  if (provider === "freshdesk") {
    const res = parseFreshdeskTicketRef(input, baseUrlOrDomain);
    return res.ok ? { ok: true, ticketId: res.freshdeskTicketId } : res;
  }

  const label = TICKETING_PROVIDER_LABELS[provider];
  const raw = input.trim().replace(/^#/, "").trim();
  const origin = baseUrlOrDomain ? canonicalProviderOrigin(provider, baseUrlOrDomain) : null;

  if (!raw) {
    return { ok: false, error: `Enter the ${label} ticket ID or paste the ticket link.` };
  }

  if (provider === "jira_sm") {
    const upper = raw.toUpperCase();
    if (JIRA_KEY.test(upper)) {
      return { ok: true, ticketId: upper };
    }
    if (!raw.includes("/") && !raw.includes(".")) {
      return { ok: false, error: "Enter a Jira issue key like IT-123, or paste the issue link." };
    }
    const url = tryParseUrl(raw);
    if (!url || !hostMatches(url, origin)) {
      return { ok: false, error: `Paste an issue link from your ${label} site, or enter the issue key (like IT-123).` };
    }
    const match = /\/(?:browse|queues\/[^/]+|portal\/\d+)\/([A-Za-z][A-Za-z0-9_]{0,19}-\d{1,12})(?:\/|$)/.exec(url.pathname)
      ?? /([A-Za-z][A-Za-z0-9_]{0,19}-\d{1,12})(?:\/|$)/.exec(url.pathname);
    if (!match?.[1]) {
      return { ok: false, error: "That Jira link does not contain an issue key (like IT-123)." };
    }
    return { ok: true, ticketId: match[1].toUpperCase() };
  }

  if (provider === "autotask") {
    if (NUMERIC_ID.test(raw)) {
      return { ok: true, ticketId: raw };
    }
    if (AUTOTASK_NUMBER.test(raw)) {
      return { ok: true, ticketId: raw.toUpperCase() };
    }
    if (!raw.includes("/") && !raw.includes(".")) {
      return { ok: false, error: "Enter an Autotask ticket ID (e.g. 12345) or ticket number (e.g. T20261224.0001)." };
    }
    const url = tryParseUrl(raw);
    if (!url || !hostMatches(url, origin)) {
      return { ok: false, error: `Paste a ticket link from your ${label} site, or enter the ticket ID or number.` };
    }
    const byId = url.searchParams.get("TicketID") ?? url.searchParams.get("ticketId") ?? url.searchParams.get("id");
    if (byId && NUMERIC_ID.test(byId.trim())) {
      return { ok: true, ticketId: byId.trim() };
    }
    const byNum = url.searchParams.get("TicketNumber") ?? url.searchParams.get("ticketNumber");
    if (byNum && AUTOTASK_NUMBER.test(byNum.trim())) {
      return { ok: true, ticketId: byNum.trim().toUpperCase() };
    }
    return { ok: false, error: "That Autotask link does not include a TicketID or TicketNumber." };
  }

  if (NUMERIC_ID.test(raw)) {
    return { ok: true, ticketId: raw };
  }
  if (!raw.includes("/") && !raw.includes(".")) {
    return { ok: false, error: `A ${label} ticket ID is digits only, like 1234. You can also paste the ticket link.` };
  }
  const url = tryParseUrl(raw);
  if (!url || !hostMatches(url, origin)) {
    return { ok: false, error: `Paste a ticket link from your ${label} site, or enter the ticket number.` };
  }
  if (provider === "zendesk") {
    if (!origin && !ZENDESK_DOMAIN.test(url.hostname.toLowerCase())) {
      return { ok: false, error: "Paste a link from your zendesk.com subdomain, or enter the ticket number." };
    }
    const match = /^\/(?:agent\/tickets|requests|tickets)\/(\d{1,20})(?:\/|$)/.exec(url.pathname);
    if (!match?.[1]) {
      return { ok: false, error: "That Zendesk link does not point at a ticket." };
    }
    return { ok: true, ticketId: match[1] };
  }
  if (provider === "halopsa") {
    const qId = url.searchParams.get("id") ?? url.searchParams.get("ticketid");
    if (qId && NUMERIC_ID.test(qId.trim())) {
      return { ok: true, ticketId: qId.trim() };
    }
    const match = /\/tickets\/(\d{1,20})(?:\/|$)/i.exec(url.pathname);
    if (match?.[1]) {
      return { ok: true, ticketId: match[1] };
    }
    return { ok: false, error: "That HaloPSA link does not point at a ticket." };
  }
  // connectwise
  const cwId = url.searchParams.get("service_recid") ?? url.searchParams.get("recordId") ?? url.searchParams.get("id");
  if (cwId && NUMERIC_ID.test(cwId.trim())) {
    return { ok: true, ticketId: cwId.trim() };
  }
  const cwMatch = /\/tickets\/(\d{1,20})(?:\/|$)/i.exec(url.pathname);
  if (cwMatch?.[1]) {
    return { ok: true, ticketId: cwMatch[1] };
  }
  return { ok: false, error: "That ConnectWise link does not point at a ticket." };
}

/** Validates a stored external URL against the provider's configured origin. */
export function ticketingTicketUrl(
  provider: TicketingProvider,
  value: string | null | undefined,
  baseUrlOrDomain: string | null | undefined,
): string | null {
  if (provider === "freshdesk") {
    const domain = baseUrlOrDomain ? canonicalFreshdeskDomain(baseUrlOrDomain) : null;
    return freshdeskTicketUrl(value, domain);
  }
  const raw = value?.trim() ?? "";
  if (!raw.startsWith("https://") || raw.includes("@")) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return null;
  }
  const candidateOrigin = canonicalPublicHttpsOrigin(url.origin);
  if (!candidateOrigin) {
    return null;
  }
  const expectedOrigin = baseUrlOrDomain ? canonicalProviderOrigin(provider, baseUrlOrDomain) : null;
  if (expectedOrigin && candidateOrigin !== expectedOrigin) {
    return null;
  }
  return raw;
}

/** Builds a direct agent-portal URL to a ticket in the given provider. */
export function ticketingAgentTicketUrl(
  provider: TicketingProvider,
  baseUrlOrDomain: string | null | undefined,
  ticketId: string,
  extra?: { companyId?: string | null },
): string | null {
  if (provider === "freshdesk") {
    return freshdeskAgentTicketUrl(baseUrlOrDomain, ticketId);
  }
  const origin = baseUrlOrDomain ? canonicalProviderOrigin(provider, baseUrlOrDomain) : null;
  const id = ticketId.trim();
  if (!origin || !id) {
    return null;
  }
  switch (provider) {
    case "halopsa":
      return NUMERIC_ID.test(id) ? `${origin}/tickets?id=${encodeURIComponent(id)}` : null;
    case "connectwise": {
      if (!NUMERIC_ID.test(id)) return null;
      const company = extra?.companyId?.trim();
      return company
        ? `${origin}/v4_6_release/services/system_io/Service/fv_sr100_request.rails?service_recid=${encodeURIComponent(id)}&companyName=${encodeURIComponent(company)}`
        : `${origin}/v4_6_release/services/system_io/Service/fv_sr100_request.rails?service_recid=${encodeURIComponent(id)}`;
    }
    case "autotask":
      if (NUMERIC_ID.test(id)) {
        return `${origin}/Autotask/AutotaskExtend/ExecuteCommand.aspx?Code=OpenTicketDetail&TicketID=${encodeURIComponent(id)}`;
      }
      if (AUTOTASK_NUMBER.test(id)) {
        return `${origin}/Autotask/AutotaskExtend/ExecuteCommand.aspx?Code=OpenTicketDetail&TicketNumber=${encodeURIComponent(id.toUpperCase())}`;
      }
      return null;
    case "zendesk":
      return NUMERIC_ID.test(id) ? `${origin}/agent/tickets/${encodeURIComponent(id)}` : null;
    case "jira_sm":
      return JIRA_KEY.test(id.toUpperCase()) ? `${origin}/browse/${encodeURIComponent(id.toUpperCase())}` : null;
  }
}

export function ticketingTicketHref(
  provider: TicketingProvider,
  stored: string | null | undefined,
  baseUrlOrDomain: string | null | undefined,
  ticketId: string,
  extra?: { companyId?: string | null },
): string | null {
  if (provider === "freshdesk") {
    return freshdeskTicketHref(stored, baseUrlOrDomain, ticketId);
  }
  return (
    ticketingTicketUrl(provider, stored, baseUrlOrDomain) ??
    ticketingAgentTicketUrl(provider, baseUrlOrDomain, ticketId, extra)
  );
}

export function ticketingNewTicketUrl(
  provider: TicketingProvider,
  baseUrlOrDomain: string | null | undefined,
  extra?: { projectKey?: string | null },
): string | null {
  if (provider === "freshdesk") {
    return freshdeskNewTicketUrl(baseUrlOrDomain);
  }
  const origin = baseUrlOrDomain ? canonicalProviderOrigin(provider, baseUrlOrDomain) : null;
  if (!origin) {
    return null;
  }
  switch (provider) {
    case "halopsa":
      return `${origin}/tickets?newticket=true`;
    case "connectwise":
      return `${origin}/v4_6_release/ConnectWise.aspx`;
    case "autotask":
      return `${origin}/Autotask/AutotaskExtend/ExecuteCommand.aspx?Code=NewTicket`;
    case "zendesk":
      return `${origin}/agent/tickets/new/1`;
    case "jira_sm":
      return extra?.projectKey?.trim()
        ? `${origin}/jira/servicedesk/projects/${encodeURIComponent(extra.projectKey.trim().toUpperCase())}/queues`
        : `${origin}/secure/CreateIssue!default.jspa`;
  }
}

export type TicketingAssetContextInput = FreshdeskAssetContextInput;

export function ticketingAssetContext(input: TicketingAssetContextInput) {
  return freshdeskAssetContext(input);
}
