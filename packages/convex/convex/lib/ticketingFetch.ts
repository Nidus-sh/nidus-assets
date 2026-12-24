/**
 * Multi-provider ticketing HTTP client and payload parsers (#152):
 * Freshdesk, HaloPSA, ConnectWise PSA, Autotask PSA, Zendesk, and Jira Service Management.
 *
 * Every outbound call goes through `outboundFetch` (no redirects, 30s timeout).
 * Pagination URLs from remote providers are validated against the configured
 * origin before fetching so a response cannot redirect Convex elsewhere.
 */
import {
  TICKETING_PROVIDER_LABELS,
  ticketingAgentTicketUrl,
  type TicketingProvider,
} from "@itam/shared";
import {
  checkFreshdeskConnection,
  createFreshdeskTicket,
  fetchFreshdeskTicket,
  fetchFreshdeskTickets,
  type FreshdeskLookup,
  type FreshdeskLookupFailure,
} from "./freshdeskFetch";
import {
  FRESHDESK_PAGE_CAP,
  FRESHDESK_PAGE_SIZE,
  parseFreshdeskTicket,
  type ParsedFreshdeskTicket,
} from "./freshdeskModel";
import { outboundFetch } from "./outbound";
import type {
  AutotaskRuntime,
  ConnectWiseRuntime,
  HaloPsaRuntime,
  JiraSmRuntime,
  TicketingRuntime,
  ZendeskRuntime,
} from "./ticketingSources";

export type TicketingConnectionCheck =
  | { ok: true; detail: string | null }
  | { ok: false; message: string };

export type TicketingLookup = FreshdeskLookup;
export type TicketingLookupFailure = FreshdeskLookupFailure;

export type TicketingCreateInput = {
  subject: string;
  description: string;
  requesterEmail: string;
  requesterName: string;
  assetTag: string;
};

export type TicketingCreateResult =
  | { ok: true; ticket: ParsedFreshdeskTicket }
  | { ok: false; message: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return value;
  return undefined;
}

function clip(value: string, max: number) {
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  const raw = asText(value)?.trim();
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function basicAuth(user: string, pass: string) {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return `Basic ${btoa(binary)}`;
}

function failure(
  kind: TicketingLookupFailure["kind"],
  status: number | null,
  retryAfterSeconds: number | null = null,
): TicketingLookupFailure {
  return { ok: false, kind, status, retryAfterSeconds };
}

function retryAfter(response: Response): number | null {
  const value = Number(response.headers.get("retry-after"));
  return Number.isFinite(value) && value > 0 ? Math.min(Math.ceil(value), 3600) : null;
}

function sameOriginUrl(candidate: string | undefined | null, expectedOrigin: string): string | null {
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    const expected = new URL(expectedOrigin);
    if (parsed.protocol !== "https:" || parsed.origin !== expected.origin) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function cleanEmail(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.includes("@") ? clip(trimmed, 200) : null;
}

/* ---------------------------------- HaloPSA ---------------------------------- */

async function haloAccessToken(
  config: Pick<HaloPsaRuntime, "baseUrl" | "clientId" | "clientSecret" | "tenant">,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; token: string } | { ok: false; status: number | null; message: string }> {
  const tokenUrl = new URL(`${config.baseUrl}/auth/token`);
  if (config.tenant) {
    tokenUrl.searchParams.set("tenant", config.tenant);
  }
  let response: Response;
  try {
    response = await fetchImpl(tokenUrl.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: config.clientId,
        client_secret: config.clientSecret,
        scope: "all",
      }),
    });
  } catch {
    return { ok: false, status: null, message: `${config.baseUrl} did not answer. Check the HaloPSA URL.` };
  }
  if (response.status === 401 || response.status === 403 || response.status === 400) {
    return { ok: false, status: response.status, message: `HaloPSA rejected the OAuth credentials (${response.status}).` };
  }
  if (!response.ok) {
    return { ok: false, status: response.status, message: `HaloPSA token request failed (${response.status}).` };
  }
  try {
    const body = asRecord(await response.json());
    const token = asText(body?.access_token)?.trim();
    if (!token) {
      return { ok: false, status: response.status, message: "HaloPSA did not return an access token." };
    }
    return { ok: true, token };
  } catch {
    return { ok: false, status: response.status, message: "HaloPSA returned an unreadable token response." };
  }
}

function haloCustomFieldTags(record: Record<string, unknown>, assetTagField: string | null): string[] {
  const out: string[] = [];
  const fields = Array.isArray(record.customfields) ? record.customfields : [];
  for (const entry of fields) {
    const item = asRecord(entry);
    if (!item) continue;
    const name = asText(item.name)?.toLowerCase();
    const id = asText(item.id);
    const val = asText(item.value)?.trim();
    if (!val) continue;
    if (
      (assetTagField && (name === assetTagField.toLowerCase() || id === assetTagField)) ||
      name === "cfasset_tag" ||
      name === "asset_tag" ||
      name === "assettag"
    ) {
      out.push(val);
    }
  }
  if (assetTagField) {
    const direct = asText(record[assetTagField])?.trim();
    if (direct) out.push(direct);
  }
  return out;
}

export function parseHaloTicket(
  body: unknown,
  assetTagField: string | null,
  baseUrl: string | null,
): ParsedFreshdeskTicket | null {
  const root = asRecord(body);
  const record = asRecord(root?.ticket) ?? asRecord(root?.object) ?? root;
  if (!record) return null;
  const id = asText(record.id)?.trim();
  if (!id || /\s/.test(id) || id.length > 64) return null;
  const summary = clip(asText(record.summary) ?? `HaloPSA ticket ${id}`, 240);
  const statusObj = asRecord(record.status);
  const status = clip(
    asText(record.statusname) ?? asText(statusObj?.name) ?? asText(record.status_id) ?? "Open",
    40,
  );
  const details = asText(record.details) ?? asText(record.details_html) ?? null;
  const userObj = asRecord(record.user);
  const email = cleanEmail(
    asText(record.user_email) ?? asText(userObj?.emailaddress) ?? asText(record.reportedby),
  );
  const openedAt = parseTimestamp(record.dateoccurred ?? record.datecreated ?? record.datetime);
  const url = asText(record.url) ?? (baseUrl ? ticketingAgentTicketUrl("halopsa", baseUrl, id) : null);
  return {
    freshdeskTicketId: id,
    subject: summary,
    status,
    openedAt,
    url,
    requesterEmail: email,
    description: details ? clip(details, 4000) : null,
    explicitTags: haloCustomFieldTags(record, assetTagField),
  };
}

export function parseHaloTicketList(body: unknown, assetTagField: string | null, baseUrl: string | null) {
  const root = asRecord(body);
  const rows = Array.isArray(body) ? body : Array.isArray(root?.tickets) ? root.tickets : [];
  const tickets: ParsedFreshdeskTicket[] = [];
  for (const row of rows) {
    const parsed = parseHaloTicket(row, assetTagField, baseUrl);
    if (parsed) tickets.push(parsed);
  }
  return tickets;
}

async function checkHaloConnection(config: HaloPsaRuntime, fetchImpl: typeof fetch): Promise<TicketingConnectionCheck> {
  const auth = await haloAccessToken(config, fetchImpl);
  if (!auth.ok) return { ok: false, message: auth.message };
  const headers = { Authorization: `Bearer ${auth.token}`, Accept: "application/json" };
  let response: Response;
  try {
    response = await fetchImpl(`${config.baseUrl}/api/Agent/me`, { headers });
    if (response.status === 404) {
      response = await fetchImpl(`${config.baseUrl}/api/Tickets?count=1`, { headers });
    }
  } catch {
    return { ok: false, message: `${config.baseUrl} did not answer. Check the HaloPSA URL.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `HaloPSA rejected the token (${response.status}). Check the application permissions.` };
  }
  if (!response.ok) {
    return { ok: false, message: `HaloPSA answered ${response.status}. Try again shortly.` };
  }
  try {
    const body = asRecord(await response.json());
    const name = asText(body?.name) ?? asText(body?.firstname) ?? null;
    return { ok: true, detail: name ? clip(name, 120) : "Connected to HaloPSA" };
  } catch {
    return { ok: true, detail: "Connected to HaloPSA" };
  }
}

async function fetchHaloTickets(config: HaloPsaRuntime, fetchImpl: typeof fetch): Promise<ParsedFreshdeskTicket[]> {
  const auth = await haloAccessToken(config, fetchImpl);
  if (!auth.ok) throw new Error(auth.message);
  const headers = { Authorization: `Bearer ${auth.token}`, Accept: "application/json" };
  const since = new Date(config.ingestSince).toISOString();
  const tickets: ParsedFreshdeskTicket[] = [];
  for (let page = 1; page <= FRESHDESK_PAGE_CAP; page += 1) {
    const url = `${config.baseUrl}/api/Tickets?pageinate=true&page_size=${FRESHDESK_PAGE_SIZE}&page_no=${page}&order=dateoccurred&orderdesc=true&datesearch=dateoccurred&startdate=${encodeURIComponent(since)}`;
    const response = await fetchImpl(url, { headers });
    if (!response.ok) {
      throw new Error(`HaloPSA ticket list failed (${response.status}).`);
    }
    const parsed = parseHaloTicketList(await response.json(), config.assetTagField, config.baseUrl);
    tickets.push(...parsed);
    if (parsed.length < FRESHDESK_PAGE_SIZE) break;
  }
  return tickets.slice(0, FRESHDESK_PAGE_CAP * FRESHDESK_PAGE_SIZE);
}

async function fetchHaloTicket(
  config: HaloPsaRuntime,
  ticketId: string,
  fetchImpl: typeof fetch,
): Promise<TicketingLookup> {
  if (!/^\d{1,20}$/.test(ticketId)) return failure("not_found", null);
  const auth = await haloAccessToken(config, fetchImpl);
  if (!auth.ok) return failure(auth.status === 401 || auth.status === 403 ? "auth" : "unavailable", auth.status);
  let response: Response;
  try {
    response = await fetchImpl(`${config.baseUrl}/api/Tickets/${ticketId}`, {
      headers: { Authorization: `Bearer ${auth.token}`, Accept: "application/json" },
    });
  } catch {
    return failure("unavailable", null);
  }
  if (response.status === 404) return failure("not_found", 404);
  if (response.status === 401 || response.status === 403) return failure("auth", response.status);
  if (response.status === 429) return failure("rate_limited", 429, retryAfter(response));
  if (!response.ok) return failure("unavailable", response.status);
  try {
    const parsed = parseHaloTicket(await response.json(), config.assetTagField, config.baseUrl);
    if (!parsed) return failure("unavailable", response.status);
    return { ok: true, ticket: parsed };
  } catch {
    return failure("unavailable", response.status);
  }
}

async function createHaloTicket(
  config: HaloPsaRuntime,
  input: TicketingCreateInput,
  fetchImpl: typeof fetch,
): Promise<TicketingCreateResult> {
  const auth = await haloAccessToken(config, fetchImpl);
  if (!auth.ok) return { ok: false, message: auth.message };
  const payload: Record<string, unknown> = {
    summary: input.subject.slice(0, 200),
    details: input.description,
    user_email: input.requesterEmail,
    user_name: input.requesterName.slice(0, 120),
    ...(config.ticketTypeId ? { tickettype_id: Number(config.ticketTypeId) } : {}),
    ...(config.assetTagField
      ? {
          customfields: [
            /^\d+$/.test(config.assetTagField)
              ? { id: Number(config.assetTagField), value: input.assetTag }
              : { name: config.assetTagField, value: input.assetTag },
          ],
        }
      : {}),
  };
  let response: Response;
  try {
    response = await fetchImpl(`${config.baseUrl}/api/Tickets`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify([payload]),
    });
  } catch {
    return { ok: false, message: `${config.baseUrl} did not answer. Try again shortly.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `HaloPSA rejected the request (${response.status}).` };
  }
  if (response.status === 429) {
    return { ok: false, message: "HaloPSA is rate limiting requests. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `HaloPSA could not open the ticket (${response.status}).` };
  }
  try {
    const body = await response.json();
    const first = Array.isArray(body) ? body[0] : body;
    const parsed = parseHaloTicket(first, config.assetTagField, config.baseUrl);
    if (!parsed) {
      return { ok: false, message: "HaloPSA created the ticket, but returned an unexpected response." };
    }
    return { ok: true, ticket: parsed };
  } catch {
    return { ok: false, message: "HaloPSA returned an unreadable response." };
  }
}

/* -------------------------------- ConnectWise -------------------------------- */

export function connectWiseHeaders(config: Pick<ConnectWiseRuntime, "companyId" | "publicKey" | "privateKey" | "clientId">) {
  return {
    Authorization: basicAuth(`${config.companyId}+${config.publicKey}`, config.privateKey),
    clientId: config.clientId,
    Accept: "application/json",
  };
}

function connectWiseApiBase(siteUrl: string) {
  return `${siteUrl}/v4_6_release/apis/3.0`;
}

export function parseConnectWiseTicket(
  body: unknown,
  assetTagField: string | null,
  siteUrl: string | null,
  companyId: string | null,
): ParsedFreshdeskTicket | null {
  const root = asRecord(body);
  // ConnectWise callbacks wrap the ticket entity in `Entity` (sometimes stringified JSON).
  let record = root;
  if (root && typeof root.Entity === "string") {
    try {
      record = asRecord(JSON.parse(root.Entity)) ?? root;
    } catch {
      record = root;
    }
  } else if (root && asRecord(root.Entity)) {
    record = asRecord(root.Entity);
  }
  if (!record) return null;
  const id = asText(record.id)?.trim();
  if (!id || /\s/.test(id) || id.length > 64) return null;
  const summary = clip(asText(record.summary) ?? `ConnectWise ticket ${id}`, 240);
  const statusObj = asRecord(record.status);
  const status = clip(asText(statusObj?.name) ?? asText(record.status) ?? "Open", 40);
  const info = asRecord(record._info);
  const openedAt = parseTimestamp(record.dateEntered ?? info?.dateEntered ?? info?.lastUpdated);
  const contact = asRecord(record.contact);
  const email = cleanEmail(asText(record.contactEmailAddress) ?? asText(contact?.email));
  const description = asText(record.initialDescription) ?? asText(record.initialInternalAnalysis) ?? null;
  const explicitTags: string[] = [];
  const customFields = Array.isArray(record.customFields) ? record.customFields : [];
  for (const field of customFields) {
    const f = asRecord(field);
    if (!f) continue;
    const caption = asText(f.caption)?.toLowerCase();
    const val = asText(f.value)?.trim();
    if (!val) continue;
    if (
      (assetTagField && caption === assetTagField.toLowerCase()) ||
      caption === "asset tag" ||
      caption === "asset_tag"
    ) {
      explicitTags.push(val);
    }
  }
  const url = siteUrl ? ticketingAgentTicketUrl("connectwise", siteUrl, id, { companyId }) : null;
  return {
    freshdeskTicketId: id,
    subject: summary,
    status,
    openedAt,
    url,
    requesterEmail: email,
    description: description ? clip(description, 4000) : null,
    explicitTags,
  };
}

export function parseConnectWiseTicketList(
  body: unknown,
  assetTagField: string | null,
  siteUrl: string | null,
  companyId: string | null,
) {
  const rows = Array.isArray(body) ? body : [];
  const tickets: ParsedFreshdeskTicket[] = [];
  for (const row of rows) {
    const parsed = parseConnectWiseTicket(row, assetTagField, siteUrl, companyId);
    if (parsed) tickets.push(parsed);
  }
  return tickets;
}

async function checkConnectWiseConnection(
  config: ConnectWiseRuntime,
  fetchImpl: typeof fetch,
): Promise<TicketingConnectionCheck> {
  let response: Response;
  try {
    response = await fetchImpl(`${connectWiseApiBase(config.siteUrl)}/system/info`, {
      headers: connectWiseHeaders(config),
    });
  } catch {
    return { ok: false, message: `${config.siteUrl} did not answer. Check the ConnectWise API URL.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `ConnectWise rejected the credentials (${response.status}). Check Company ID, keys, and Client ID.` };
  }
  if (response.status === 429) {
    return { ok: false, message: "ConnectWise is rate limiting requests. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `ConnectWise answered ${response.status}. Try again shortly.` };
  }
  try {
    const body = asRecord(await response.json());
    const version = asText(body?.version);
    return { ok: true, detail: version ? `ConnectWise PSA ${clip(version, 60)}` : "Connected to ConnectWise" };
  } catch {
    return { ok: true, detail: "Connected to ConnectWise" };
  }
}

async function fetchConnectWiseTickets(
  config: ConnectWiseRuntime,
  fetchImpl: typeof fetch,
): Promise<ParsedFreshdeskTicket[]> {
  const sinceIso = new Date(config.ingestSince).toISOString();
  const condParts = [`_info/lastUpdated>=[${sinceIso}]`];
  if (config.boardName) {
    const escaped = config.boardName.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    condParts.push(`board/name="${escaped}"`);
  }
  const conditions = condParts.join(" and ");
  const tickets: ParsedFreshdeskTicket[] = [];
  for (let page = 1; page <= FRESHDESK_PAGE_CAP; page += 1) {
    const url = `${connectWiseApiBase(config.siteUrl)}/service/tickets?conditions=${encodeURIComponent(conditions)}&orderBy=${encodeURIComponent("id desc")}&pageSize=${FRESHDESK_PAGE_SIZE}&page=${page}`;
    const response = await fetchImpl(url, { headers: connectWiseHeaders(config) });
    if (!response.ok) {
      throw new Error(`ConnectWise ticket list failed (${response.status}).`);
    }
    const parsed = parseConnectWiseTicketList(
      await response.json(),
      config.assetTagField,
      config.siteUrl,
      config.companyId,
    );
    tickets.push(...parsed);
    if (parsed.length < FRESHDESK_PAGE_SIZE) break;
  }
  return tickets.slice(0, FRESHDESK_PAGE_CAP * FRESHDESK_PAGE_SIZE);
}

async function fetchConnectWiseTicket(
  config: ConnectWiseRuntime,
  ticketId: string,
  fetchImpl: typeof fetch,
): Promise<TicketingLookup> {
  if (!/^\d{1,20}$/.test(ticketId)) return failure("not_found", null);
  let response: Response;
  try {
    response = await fetchImpl(`${connectWiseApiBase(config.siteUrl)}/service/tickets/${ticketId}`, {
      headers: connectWiseHeaders(config),
    });
  } catch {
    return failure("unavailable", null);
  }
  if (response.status === 404) return failure("not_found", 404);
  if (response.status === 401 || response.status === 403) return failure("auth", response.status);
  if (response.status === 429) return failure("rate_limited", 429, retryAfter(response));
  if (!response.ok) return failure("unavailable", response.status);
  try {
    const parsed = parseConnectWiseTicket(
      await response.json(),
      config.assetTagField,
      config.siteUrl,
      config.companyId,
    );
    if (!parsed) return failure("unavailable", response.status);
    return { ok: true, ticket: parsed };
  } catch {
    return failure("unavailable", response.status);
  }
}

async function createConnectWiseTicket(
  config: ConnectWiseRuntime,
  input: TicketingCreateInput,
  fetchImpl: typeof fetch,
): Promise<TicketingCreateResult> {
  const payload: Record<string, unknown> = {
    summary: input.subject.slice(0, 100),
    initialDescription: input.description,
    contactEmailAddress: input.requesterEmail,
    contactName: input.requesterName.slice(0, 60),
    ...(config.boardName ? { board: { name: config.boardName } } : {}),
    ...(config.assetTagField
      ? { customFields: [{ caption: config.assetTagField, value: input.assetTag }] }
      : {}),
  };
  let response: Response;
  try {
    response = await fetchImpl(`${connectWiseApiBase(config.siteUrl)}/service/tickets`, {
      method: "POST",
      headers: { ...connectWiseHeaders(config), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, message: `${config.siteUrl} did not answer. Try again shortly.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `ConnectWise rejected the credentials (${response.status}).` };
  }
  if (response.status === 429) {
    return { ok: false, message: "ConnectWise is rate limiting requests. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `ConnectWise could not open the ticket (${response.status}).` };
  }
  try {
    const parsed = parseConnectWiseTicket(
      await response.json(),
      config.assetTagField,
      config.siteUrl,
      config.companyId,
    );
    if (!parsed) {
      return { ok: false, message: "ConnectWise created the ticket, but returned an unexpected response." };
    }
    return { ok: true, ticket: parsed };
  } catch {
    return { ok: false, message: "ConnectWise returned an unreadable response." };
  }
}

/* ---------------------------------- Autotask --------------------------------- */

export function autotaskHeaders(config: Pick<AutotaskRuntime, "username" | "secret" | "integrationCode">) {
  return {
    ApiIntegrationCode: config.integrationCode,
    UserName: config.username,
    Secret: config.secret,
    Accept: "application/json",
  };
}

function autotaskApiBase(zoneUrl: string) {
  return `${zoneUrl}/ATServicesRest/V1.0`;
}

const AUTOTASK_STATUS: Record<string, string> = {
  "1": "New",
  "5": "Complete",
  "7": "Waiting Customer",
  "8": "In Progress",
};

export function parseAutotaskTicket(
  body: unknown,
  assetTagField: string | null,
  zoneUrl: string | null,
): ParsedFreshdeskTicket | null {
  const root = asRecord(body);
  const record = asRecord(root?.item) ?? asRecord(root?.ticket) ?? root;
  if (!record) return null;
  const ticketNumber = asText(record.ticketNumber)?.trim().toUpperCase();
  const numericId = asText(record.id)?.trim();
  const id = ticketNumber || numericId;
  if (!id || /\s/.test(id) || id.length > 64) return null;
  const title = clip(asText(record.title) ?? `Autotask ticket ${id}`, 240);
  const rawStatus = asText(record.status)?.trim() ?? "";
  const status = clip(AUTOTASK_STATUS[rawStatus] ?? (rawStatus || "Open"), 40);
  const openedAt = parseTimestamp(record.createDate ?? record.lastActivityDate);
  const description = asText(record.description) ?? null;
  const explicitTags: string[] = [];
  const udfs = Array.isArray(record.userDefinedFields) ? record.userDefinedFields : [];
  for (const udf of udfs) {
    const f = asRecord(udf);
    if (!f) continue;
    const name = asText(f.name)?.toLowerCase();
    const val = asText(f.value)?.trim();
    if (!val) continue;
    if (
      (assetTagField && name === assetTagField.toLowerCase()) ||
      name === "assettag" ||
      name === "asset_tag" ||
      name === "asset tag"
    ) {
      explicitTags.push(val);
    }
  }
  const url = zoneUrl ? ticketingAgentTicketUrl("autotask", zoneUrl, numericId ?? id) : null;
  return {
    freshdeskTicketId: id,
    subject: title,
    status,
    openedAt,
    url,
    requesterEmail: cleanEmail(asText(record.contactEmail) ?? asText(record.requesterEmail)),
    description: description ? clip(description, 4000) : null,
    explicitTags,
  };
}

export function parseAutotaskTicketList(body: unknown, assetTagField: string | null, zoneUrl: string | null) {
  const root = asRecord(body);
  const rows = Array.isArray(body) ? body : Array.isArray(root?.items) ? root.items : [];
  const tickets: ParsedFreshdeskTicket[] = [];
  for (const row of rows) {
    const parsed = parseAutotaskTicket(row, assetTagField, zoneUrl);
    if (parsed) tickets.push(parsed);
  }
  const pageDetails = asRecord(root?.pageDetails);
  const nextPageUrl = asText(pageDetails?.nextPageUrl) ?? null;
  return { tickets, nextPageUrl };
}

async function checkAutotaskConnection(
  config: AutotaskRuntime,
  fetchImpl: typeof fetch,
): Promise<TicketingConnectionCheck> {
  let response: Response;
  try {
    response = await fetchImpl(`${autotaskApiBase(config.zoneUrl)}/Tickets/entityInformation`, {
      headers: autotaskHeaders(config),
    });
  } catch {
    return { ok: false, message: `${config.zoneUrl} did not answer. Check the Autotask zone URL.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `Autotask rejected the API credentials (${response.status}). Check username, secret, and integration code.` };
  }
  if (response.status === 429) {
    return { ok: false, message: "Autotask is rate limiting requests. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `Autotask answered ${response.status}. Try again shortly.` };
  }
  return { ok: true, detail: "Connected to Autotask" };
}

async function fetchAutotaskTickets(
  config: AutotaskRuntime,
  fetchImpl: typeof fetch,
): Promise<ParsedFreshdeskTicket[]> {
  const sinceIso = new Date(config.ingestSince).toISOString();
  const tickets: ParsedFreshdeskTicket[] = [];
  let nextUrl: string | null = `${autotaskApiBase(config.zoneUrl)}/Tickets/query`;
  const headers = { ...autotaskHeaders(config), "Content-Type": "application/json" };
  for (let page = 0; page < FRESHDESK_PAGE_CAP && nextUrl; page += 1) {
    const response =
      page === 0
        ? await fetchImpl(nextUrl, {
            method: "POST",
            headers,
            body: JSON.stringify({
              MaxRecords: FRESHDESK_PAGE_SIZE,
              filter: [{ op: "gte", field: "lastActivityDate", value: sinceIso }],
            }),
          })
        : await fetchImpl(nextUrl, { headers: autotaskHeaders(config) });
    if (!response.ok) {
      throw new Error(`Autotask ticket query failed (${response.status}).`);
    }
    const parsed = parseAutotaskTicketList(await response.json(), config.assetTagField, config.zoneUrl);
    tickets.push(...parsed.tickets);
    nextUrl = sameOriginUrl(parsed.nextPageUrl, config.zoneUrl);
    if (parsed.tickets.length === 0) break;
  }
  return tickets.slice(0, FRESHDESK_PAGE_CAP * FRESHDESK_PAGE_SIZE);
}

async function fetchAutotaskTicket(
  config: AutotaskRuntime,
  ticketId: string,
  fetchImpl: typeof fetch,
): Promise<TicketingLookup> {
  const isNumeric = /^\d{1,20}$/.test(ticketId);
  const isNumber = /^T\d{8}\.\d{1,6}$/i.test(ticketId);
  if (!isNumeric && !isNumber) return failure("not_found", null);
  let response: Response;
  try {
    if (isNumeric) {
      response = await fetchImpl(`${autotaskApiBase(config.zoneUrl)}/Tickets/${ticketId}`, {
        headers: autotaskHeaders(config),
      });
    } else {
      response = await fetchImpl(`${autotaskApiBase(config.zoneUrl)}/Tickets/query`, {
        method: "POST",
        headers: { ...autotaskHeaders(config), "Content-Type": "application/json" },
        body: JSON.stringify({
          MaxRecords: 1,
          filter: [{ op: "eq", field: "ticketNumber", value: ticketId.toUpperCase() }],
        }),
      });
    }
  } catch {
    return failure("unavailable", null);
  }
  if (response.status === 404) return failure("not_found", 404);
  if (response.status === 401 || response.status === 403) return failure("auth", response.status);
  if (response.status === 429) return failure("rate_limited", 429, retryAfter(response));
  if (!response.ok) return failure("unavailable", response.status);
  try {
    const body = await response.json();
    const parsed = isNumeric
      ? parseAutotaskTicket(body, config.assetTagField, config.zoneUrl)
      : parseAutotaskTicketList(body, config.assetTagField, config.zoneUrl).tickets[0] ?? null;
    if (!parsed) return failure("not_found", 404);
    return { ok: true, ticket: parsed };
  } catch {
    return failure("unavailable", response.status);
  }
}

async function createAutotaskTicket(
  config: AutotaskRuntime,
  input: TicketingCreateInput,
  fetchImpl: typeof fetch,
): Promise<TicketingCreateResult> {
  if (!config.companyId) {
    return {
      ok: false,
      message: "Set a Default company ID in Administration → Integrations → Autotask before creating tickets.",
    };
  }
  const payload: Record<string, unknown> = {
    title: input.subject.slice(0, 255),
    description: input.description,
    companyID: Number(config.companyId),
    status: 1,
    priority: 2,
    ...(config.queueId ? { queueID: Number(config.queueId) } : {}),
    ...(config.assetTagField
      ? { userDefinedFields: [{ name: config.assetTagField, value: input.assetTag }] }
      : {}),
  };
  let response: Response;
  try {
    response = await fetchImpl(`${autotaskApiBase(config.zoneUrl)}/Tickets`, {
      method: "POST",
      headers: { ...autotaskHeaders(config), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, message: `${config.zoneUrl} did not answer. Try again shortly.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `Autotask rejected the API credentials (${response.status}).` };
  }
  if (response.status === 429) {
    return { ok: false, message: "Autotask is rate limiting requests. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `Autotask could not open the ticket (${response.status}).` };
  }
  try {
    const body = asRecord(await response.json());
    const itemId = asText(body?.itemId)?.trim();
    if (itemId) {
      // Follow up with a read so we store the canonical ticketNumber (e.g. T20261224.0001)
      // returned by Autotask sync, avoiding duplicate rows on the next hourly sync.
      try {
        const readBack = await fetchImpl(`${autotaskApiBase(config.zoneUrl)}/Tickets/${encodeURIComponent(itemId)}`, {
          headers: autotaskHeaders(config),
        });
        if (readBack.ok) {
          const parsedRead = parseAutotaskTicket(await readBack.json(), config.assetTagField, config.zoneUrl);
          if (parsedRead) {
            return { ok: true, ticket: parsedRead };
          }
        }
      } catch {
        // Fall through to itemId when follow-up read is unavailable.
      }
      return {
        ok: true,
        ticket: {
          freshdeskTicketId: itemId,
          subject: clip(input.subject, 240),
          status: "New",
          openedAt: Date.now(),
          url: ticketingAgentTicketUrl("autotask", config.zoneUrl, itemId),
          requesterEmail: cleanEmail(input.requesterEmail),
          description: clip(input.description, 4000),
          explicitTags: [input.assetTag],
        },
      };
    }
    const parsed = parseAutotaskTicket(body, config.assetTagField, config.zoneUrl);
    if (!parsed) {
      return { ok: false, message: "Autotask created the ticket, but returned an unexpected response." };
    }
    return { ok: true, ticket: parsed };
  } catch {
    return { ok: false, message: "Autotask returned an unreadable response." };
  }
}

/* ---------------------------------- Zendesk ---------------------------------- */

export function zendeskHeaders(config: Pick<ZendeskRuntime, "email" | "apiToken">) {
  return {
    Authorization: basicAuth(`${config.email}/token`, config.apiToken),
    Accept: "application/json",
  };
}

export function parseZendeskTicket(
  body: unknown,
  assetTagField: string | null,
  subdomain: string | null,
): ParsedFreshdeskTicket | null {
  const root = asRecord(body);
  const record = asRecord(root?.ticket) ?? root;
  if (!record) return null;
  const id = asText(record.id)?.trim();
  if (!id || /\s/.test(id) || id.length > 64) return null;
  const subject = clip(asText(record.subject) ?? `Zendesk ticket ${id}`, 240);
  const rawStatus = asText(record.status)?.trim() ?? "open";
  const status = clip(rawStatus.charAt(0).toUpperCase() + rawStatus.slice(1), 40);
  const openedAt = parseTimestamp(record.created_at ?? record.createdAt);
  const description = asText(record.description) ?? null;
  const requester = asRecord(record.requester);
  const email = cleanEmail(asText(requester?.email) ?? asText(record.requester_email));
  const explicitTags: string[] = [];
  if (Array.isArray(record.tags)) {
    for (const tag of record.tags) {
      const t = asText(tag)?.trim();
      if (t) explicitTags.push(t);
    }
  }
  const customFields = Array.isArray(record.custom_fields) ? record.custom_fields : [];
  for (const field of customFields) {
    const f = asRecord(field);
    if (!f) continue;
    const fid = asText(f.id)?.trim();
    const val = asText(f.value)?.trim();
    if (val && assetTagField && fid === assetTagField) {
      explicitTags.push(val);
    }
  }
  const url = subdomain ? ticketingAgentTicketUrl("zendesk", subdomain, id) : null;
  return {
    freshdeskTicketId: id,
    subject,
    status,
    openedAt,
    url,
    requesterEmail: email,
    description: description ? clip(description, 4000) : null,
    explicitTags,
  };
}

export function parseZendeskTicketList(body: unknown, assetTagField: string | null, subdomain: string | null) {
  const root = asRecord(body);
  const rows = Array.isArray(body)
    ? body
    : Array.isArray(root?.tickets)
      ? root.tickets
      : Array.isArray(root?.results)
        ? root.results
        : [];
  const tickets: ParsedFreshdeskTicket[] = [];
  for (const row of rows) {
    const parsed = parseZendeskTicket(row, assetTagField, subdomain);
    if (parsed) tickets.push(parsed);
  }
  const nextPage = root?.end_of_stream === true ? null : asText(root?.next_page) ?? null;
  return { tickets, nextPage };
}

async function checkZendeskConnection(
  config: ZendeskRuntime,
  fetchImpl: typeof fetch,
): Promise<TicketingConnectionCheck> {
  let response: Response;
  try {
    response = await fetchImpl(`https://${config.subdomain}/api/v2/users/me.json`, {
      headers: zendeskHeaders(config),
    });
  } catch {
    return { ok: false, message: `${config.subdomain} did not answer. Check the Zendesk subdomain.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `Zendesk rejected the credentials (${response.status}). Check agent email and API token.` };
  }
  if (response.status === 404) {
    return { ok: false, message: `${config.subdomain} is not a Zendesk account. Check the subdomain.` };
  }
  if (response.status === 429) {
    return { ok: false, message: "Zendesk is rate limiting requests. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `Zendesk answered ${response.status}. Try again shortly.` };
  }
  try {
    const body = asRecord(await response.json());
    const user = asRecord(body?.user);
    const name = asText(user?.name) ?? asText(user?.email) ?? null;
    return { ok: true, detail: name ? clip(name, 120) : "Connected to Zendesk" };
  } catch {
    return { ok: true, detail: "Connected to Zendesk" };
  }
}

async function fetchZendeskTickets(
  config: ZendeskRuntime,
  fetchImpl: typeof fetch,
): Promise<ParsedFreshdeskTicket[]> {
  const origin = `https://${config.subdomain}`;
  const startTime = Math.floor(config.ingestSince / 1000);
  let nextUrl: string | null = `${origin}/api/v2/incremental/tickets.json?start_time=${startTime}`;
  const tickets: ParsedFreshdeskTicket[] = [];
  for (let page = 0; page < FRESHDESK_PAGE_CAP && nextUrl; page += 1) {
    const response = await fetchImpl(nextUrl, { headers: zendeskHeaders(config) });
    if (!response.ok) {
      throw new Error(`Zendesk ticket list failed (${response.status}).`);
    }
    const parsed = parseZendeskTicketList(await response.json(), config.assetTagField, config.subdomain);
    tickets.push(...parsed.tickets);
    const validatedNext = sameOriginUrl(parsed.nextPage, origin);
    nextUrl = validatedNext && validatedNext !== nextUrl ? validatedNext : null;
    if (parsed.tickets.length === 0) break;
  }
  return tickets.slice(0, FRESHDESK_PAGE_CAP * FRESHDESK_PAGE_SIZE);
}

async function fetchZendeskTicket(
  config: ZendeskRuntime,
  ticketId: string,
  fetchImpl: typeof fetch,
): Promise<TicketingLookup> {
  if (!/^\d{1,20}$/.test(ticketId)) return failure("not_found", null);
  let response: Response;
  try {
    response = await fetchImpl(`https://${config.subdomain}/api/v2/tickets/${ticketId}.json`, {
      headers: zendeskHeaders(config),
    });
  } catch {
    return failure("unavailable", null);
  }
  if (response.status === 404) return failure("not_found", 404);
  if (response.status === 401 || response.status === 403) return failure("auth", response.status);
  if (response.status === 429) return failure("rate_limited", 429, retryAfter(response));
  if (!response.ok) return failure("unavailable", response.status);
  try {
    const parsed = parseZendeskTicket(await response.json(), config.assetTagField, config.subdomain);
    if (!parsed) return failure("unavailable", response.status);
    return { ok: true, ticket: parsed };
  } catch {
    return failure("unavailable", response.status);
  }
}

async function createZendeskTicket(
  config: ZendeskRuntime,
  input: TicketingCreateInput,
  fetchImpl: typeof fetch,
): Promise<TicketingCreateResult> {
  const payload = {
    ticket: {
      subject: input.subject.slice(0, 200),
      comment: { body: input.description },
      requester: { name: input.requesterName.slice(0, 120), email: input.requesterEmail },
      tags: [input.assetTag.toLowerCase()],
      ...(config.assetTagField && /^\d+$/.test(config.assetTagField)
        ? { custom_fields: [{ id: Number(config.assetTagField), value: input.assetTag }] }
        : {}),
    },
  };
  let response: Response;
  try {
    response = await fetchImpl(`https://${config.subdomain}/api/v2/tickets.json`, {
      method: "POST",
      headers: { ...zendeskHeaders(config), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, message: `${config.subdomain} did not answer. Try again shortly.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `Zendesk rejected the credentials (${response.status}).` };
  }
  if (response.status === 429) {
    return { ok: false, message: "Zendesk is rate limiting requests. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `Zendesk could not open the ticket (${response.status}).` };
  }
  try {
    const parsed = parseZendeskTicket(await response.json(), config.assetTagField, config.subdomain);
    if (!parsed) {
      return { ok: false, message: "Zendesk created the ticket, but returned an unexpected response." };
    }
    return { ok: true, ticket: parsed };
  } catch {
    return { ok: false, message: "Zendesk returned an unreadable response." };
  }
}

/* -------------------------- Jira Service Management -------------------------- */

export function jiraHeaders(config: Pick<JiraSmRuntime, "email" | "apiToken">) {
  return {
    Authorization: basicAuth(config.email, config.apiToken),
    Accept: "application/json",
  };
}

/** Extracts plain text from Jira Cloud ADF (Atlassian Document Format) or plain string descriptions. */
export function extractJiraDescription(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? clip(trimmed, 4000) : null;
  }
  const parts: string[] = [];
  const walk = (node: unknown, depth: number) => {
    if (depth > 12 || parts.length >= 200 || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (typeof obj.text === "string" && obj.text.trim()) {
      parts.push(obj.text);
    }
    if (Array.isArray(obj.content)) {
      walk(obj.content, depth + 1);
    }
  };
  walk(value, 0);
  const joined = parts.join(" ").replace(/\s+/g, " ").trim();
  return joined ? clip(joined, 4000) : null;
}

export function parseJiraIssue(
  body: unknown,
  assetTagField: string | null,
  siteUrl: string | null,
): ParsedFreshdeskTicket | null {
  const root = asRecord(body);
  const record = asRecord(root?.issue) ?? root;
  if (!record) return null;
  const key = (asText(record.key) ?? asText(record.id))?.trim().toUpperCase();
  if (!key || /\s/.test(key) || key.length > 64) return null;
  const fields = asRecord(record.fields) ?? record;
  const summary = clip(asText(fields.summary) ?? `Jira issue ${key}`, 240);
  const statusObj = asRecord(fields.status);
  const status = clip(asText(statusObj?.name) ?? asText(fields.status) ?? "Open", 40);
  const openedAt = parseTimestamp(fields.created ?? fields.updated);
  const reporter = asRecord(fields.reporter);
  const email = cleanEmail(asText(reporter?.emailAddress) ?? asText(fields.requesterEmail));
  const description = extractJiraDescription(fields.description);
  const explicitTags: string[] = [];
  if (assetTagField) {
    const rawCustom = fields[assetTagField];
    const customText = asText(rawCustom)?.trim();
    if (customText) explicitTags.push(customText);
    else if (Array.isArray(rawCustom)) {
      for (const v of rawCustom) {
        const s = asText(v)?.trim();
        if (s) explicitTags.push(s);
      }
    }
  }
  if (Array.isArray(fields.labels)) {
    for (const label of fields.labels) {
      const s = asText(label)?.trim();
      if (s) explicitTags.push(s);
    }
  }
  const url = siteUrl ? ticketingAgentTicketUrl("jira_sm", siteUrl, key) : null;
  return {
    freshdeskTicketId: key,
    subject: summary,
    status,
    openedAt,
    url,
    requesterEmail: email,
    description,
    explicitTags,
  };
}

export function parseJiraIssueList(body: unknown, assetTagField: string | null, siteUrl: string | null) {
  const root = asRecord(body);
  const rows = Array.isArray(body) ? body : Array.isArray(root?.issues) ? root.issues : [];
  const tickets: ParsedFreshdeskTicket[] = [];
  for (const row of rows) {
    const parsed = parseJiraIssue(row, assetTagField, siteUrl);
    if (parsed) tickets.push(parsed);
  }
  const nextPageToken = asText(root?.nextPageToken) ?? null;
  return { tickets, nextPageToken };
}

async function checkJiraConnection(
  config: JiraSmRuntime,
  fetchImpl: typeof fetch,
): Promise<TicketingConnectionCheck> {
  let response: Response;
  try {
    response = await fetchImpl(`${config.siteUrl}/rest/api/3/myself`, {
      headers: jiraHeaders(config),
    });
  } catch {
    return { ok: false, message: `${config.siteUrl} did not answer. Check the Jira site URL.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `Jira rejected the credentials (${response.status}). Check account email and API token.` };
  }
  if (response.status === 404) {
    return { ok: false, message: `${config.siteUrl} is not a Jira REST v3 site. Check the URL.` };
  }
  if (response.status === 429) {
    return { ok: false, message: "Jira is rate limiting requests. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `Jira answered ${response.status}. Try again shortly.` };
  }
  try {
    const body = asRecord(await response.json());
    const name = asText(body?.displayName) ?? asText(body?.emailAddress) ?? null;
    return { ok: true, detail: name ? clip(name, 120) : "Connected to Jira Service Management" };
  } catch {
    return { ok: true, detail: "Connected to Jira Service Management" };
  }
}

function jiraSinceDate(ms: number) {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

async function fetchJiraTickets(
  config: JiraSmRuntime,
  fetchImpl: typeof fetch,
): Promise<ParsedFreshdeskTicket[]> {
  const clauses = [`updated >= "${jiraSinceDate(config.ingestSince)}"`];
  if (config.projectKey) {
    clauses.unshift(`project = "${config.projectKey}"`);
  }
  const jql = `${clauses.join(" AND ")} ORDER BY created DESC`;
  const fieldsList = ["summary", "status", "created", "description", "reporter", "labels"];
  if (config.assetTagField) fieldsList.push(config.assetTagField);

  const tickets: ParsedFreshdeskTicket[] = [];
  let nextPageToken: string | null = null;
  for (let page = 0; page < FRESHDESK_PAGE_CAP; page += 1) {
    const url = new URL(`${config.siteUrl}/rest/api/3/search/jql`);
    url.searchParams.set("jql", jql);
    url.searchParams.set("maxResults", String(FRESHDESK_PAGE_SIZE));
    url.searchParams.set("fields", fieldsList.join(","));
    if (nextPageToken) url.searchParams.set("nextPageToken", nextPageToken);
    const response = await fetchImpl(url.toString(), { headers: jiraHeaders(config) });
    if (!response.ok) {
      throw new Error(`Jira issue search failed (${response.status}).`);
    }
    const parsed = parseJiraIssueList(await response.json(), config.assetTagField, config.siteUrl);
    tickets.push(...parsed.tickets);
    nextPageToken = parsed.nextPageToken;
    if (!nextPageToken || parsed.tickets.length === 0) break;
  }
  return tickets.slice(0, FRESHDESK_PAGE_CAP * FRESHDESK_PAGE_SIZE);
}

async function fetchJiraTicket(
  config: JiraSmRuntime,
  issueKey: string,
  fetchImpl: typeof fetch,
): Promise<TicketingLookup> {
  const key = issueKey.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,19}-\d{1,12}$/.test(key)) return failure("not_found", null);
  let response: Response;
  try {
    response = await fetchImpl(`${config.siteUrl}/rest/api/3/issue/${encodeURIComponent(key)}`, {
      headers: jiraHeaders(config),
    });
  } catch {
    return failure("unavailable", null);
  }
  if (response.status === 404) return failure("not_found", 404);
  if (response.status === 401 || response.status === 403) return failure("auth", response.status);
  if (response.status === 429) return failure("rate_limited", 429, retryAfter(response));
  if (!response.ok) return failure("unavailable", response.status);
  try {
    const parsed = parseJiraIssue(await response.json(), config.assetTagField, config.siteUrl);
    if (!parsed) return failure("unavailable", response.status);
    return { ok: true, ticket: parsed };
  } catch {
    return failure("unavailable", response.status);
  }
}

async function createJiraTicket(
  config: JiraSmRuntime,
  input: TicketingCreateInput,
  fetchImpl: typeof fetch,
): Promise<TicketingCreateResult> {
  if (!config.projectKey) {
    return {
      ok: false,
      message: "Set a Default project key in Administration → Integrations → Jira Service Management before creating tickets.",
    };
  }
  const fields: Record<string, unknown> = {
    project: { key: config.projectKey },
    summary: input.subject.slice(0, 240),
    issuetype: { name: config.issueType || "Incident" },
    description: {
      type: "doc",
      version: 1,
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: input.description }],
        },
      ],
    },
    labels: [input.assetTag.replace(/\s+/g, "-")],
    ...(config.assetTagField ? { [config.assetTagField]: input.assetTag } : {}),
  };
  let response: Response;
  try {
    response = await fetchImpl(`${config.siteUrl}/rest/api/3/issue`, {
      method: "POST",
      headers: { ...jiraHeaders(config), "Content-Type": "application/json" },
      body: JSON.stringify({ fields }),
    });
  } catch {
    return { ok: false, message: `${config.siteUrl} did not answer. Try again shortly.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `Jira rejected the credentials (${response.status}).` };
  }
  if (response.status === 429) {
    return { ok: false, message: "Jira is rate limiting requests. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `Jira could not create the issue (${response.status}).` };
  }
  try {
    const body = asRecord(await response.json());
    const key = asText(body?.key)?.trim().toUpperCase();
    if (!key) {
      return { ok: false, message: "Jira created the issue, but returned an unexpected response." };
    }
    return {
      ok: true,
      ticket: {
        freshdeskTicketId: key,
        subject: clip(input.subject, 240),
        status: "Open",
        openedAt: Date.now(),
        url: ticketingAgentTicketUrl("jira_sm", config.siteUrl, key),
        requesterEmail: cleanEmail(input.requesterEmail),
        description: clip(input.description, 4000),
        explicitTags: [input.assetTag],
      },
    };
  } catch {
    return { ok: false, message: "Jira returned an unreadable response." };
  }
}

/* ----------------------------- Unified Dispatch ------------------------------ */

export async function checkTicketingConnection(
  runtime: TicketingRuntime,
  fetchImpl: typeof fetch = outboundFetch,
): Promise<TicketingConnectionCheck> {
  switch (runtime.provider) {
    case "freshdesk": {
      const res = await checkFreshdeskConnection(runtime, fetchImpl);
      return res.ok ? { ok: true, detail: res.agentName } : res;
    }
    case "halopsa":
      return await checkHaloConnection(runtime, fetchImpl);
    case "connectwise":
      return await checkConnectWiseConnection(runtime, fetchImpl);
    case "autotask":
      return await checkAutotaskConnection(runtime, fetchImpl);
    case "zendesk":
      return await checkZendeskConnection(runtime, fetchImpl);
    case "jira_sm":
      return await checkJiraConnection(runtime, fetchImpl);
  }
}

export async function fetchTicketingTickets(
  runtime: TicketingRuntime,
  fetchImpl: typeof fetch = outboundFetch,
): Promise<ParsedFreshdeskTicket[]> {
  switch (runtime.provider) {
    case "freshdesk":
      return await fetchFreshdeskTickets(runtime, fetchImpl);
    case "halopsa":
      return await fetchHaloTickets(runtime, fetchImpl);
    case "connectwise":
      return await fetchConnectWiseTickets(runtime, fetchImpl);
    case "autotask":
      return await fetchAutotaskTickets(runtime, fetchImpl);
    case "zendesk":
      return await fetchZendeskTickets(runtime, fetchImpl);
    case "jira_sm":
      return await fetchJiraTickets(runtime, fetchImpl);
  }
}

export async function fetchTicketingTicket(
  runtime: TicketingRuntime,
  ticketId: string,
  fetchImpl: typeof fetch = outboundFetch,
): Promise<TicketingLookup> {
  switch (runtime.provider) {
    case "freshdesk":
      return await fetchFreshdeskTicket(runtime, ticketId, fetchImpl);
    case "halopsa":
      return await fetchHaloTicket(runtime, ticketId, fetchImpl);
    case "connectwise":
      return await fetchConnectWiseTicket(runtime, ticketId, fetchImpl);
    case "autotask":
      return await fetchAutotaskTicket(runtime, ticketId, fetchImpl);
    case "zendesk":
      return await fetchZendeskTicket(runtime, ticketId, fetchImpl);
    case "jira_sm":
      return await fetchJiraTicket(runtime, ticketId, fetchImpl);
  }
}

export async function createTicketingTicket(
  runtime: TicketingRuntime,
  input: TicketingCreateInput,
  fetchImpl: typeof fetch = outboundFetch,
): Promise<TicketingCreateResult> {
  switch (runtime.provider) {
    case "freshdesk":
      return await createFreshdeskTicket(runtime, input, fetchImpl);
    case "halopsa":
      return await createHaloTicket(runtime, input, fetchImpl);
    case "connectwise":
      return await createConnectWiseTicket(runtime, input, fetchImpl);
    case "autotask":
      return await createAutotaskTicket(runtime, input, fetchImpl);
    case "zendesk":
      return await createZendeskTicket(runtime, input, fetchImpl);
    case "jira_sm":
      return await createJiraTicket(runtime, input, fetchImpl);
  }
}

/** Parses one incoming webhook or sidebar payload for any supported provider. */
export function parseTicketingPayload(
  provider: TicketingProvider,
  body: unknown,
  assetTagField: string | null,
  baseUrlOrDomain: string | null,
  extra?: { companyId?: string | null },
): ParsedFreshdeskTicket | null {
  switch (provider) {
    case "freshdesk":
      return parseFreshdeskTicket(body, assetTagField);
    case "halopsa":
      return parseHaloTicket(body, assetTagField, baseUrlOrDomain);
    case "connectwise":
      return parseConnectWiseTicket(body, assetTagField, baseUrlOrDomain, extra?.companyId ?? null);
    case "autotask":
      return parseAutotaskTicket(body, assetTagField, baseUrlOrDomain);
    case "zendesk":
      return parseZendeskTicket(body, assetTagField, baseUrlOrDomain);
    case "jira_sm":
      return parseJiraIssue(body, assetTagField, baseUrlOrDomain);
  }
}

export function lookupErrorMessage(
  provider: TicketingProvider,
  failureResult: TicketingLookupFailure,
  ticketId: string,
  originOrDomain: string,
) {
  const label = TICKETING_PROVIDER_LABELS[provider];
  switch (failureResult.kind) {
    case "not_found":
      return `Ticket ${ticketId} was not found in ${originOrDomain}. Check the ticket ID, or whether it was deleted.`;
    case "auth":
      return provider === "freshdesk"
        ? `Freshdesk rejected the saved API key (${failureResult.status}). Nothing was linked. An admin can update the key under Admin → Integrations.`
        : `${label} rejected the saved credentials (${failureResult.status}). Nothing was linked. An admin can update them under Admin → Integrations.`;
    case "rate_limited":
      return `${label} is rate limiting requests. Nothing was linked. Try again in ${failureResult.retryAfterSeconds ?? 60} seconds.`;
    default:
      return `${label} could not be reached${failureResult.status ? ` (${failureResult.status})` : ""}. Nothing was linked. Try again shortly.`;
  }
}
