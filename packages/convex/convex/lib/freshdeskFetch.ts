import { FRESHDESK_PAGE_CAP, FRESHDESK_PAGE_SIZE, parseFreshdeskTicket, parseFreshdeskTicketList, type ParsedFreshdeskTicket } from "./freshdeskModel";
import type { FreshdeskRuntime } from "./freshdeskSettings";
import { outboundFetch } from "./outbound";

function basicAuth(apiKey: string) {
  const bytes = new TextEncoder().encode(`${apiKey}:X`);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function headers(apiKey: string) {
  return {
    Authorization: `Basic ${basicAuth(apiKey)}`,
    Accept: "application/json",
  };
}

export async function fetchFreshdeskTickets(
  config: Pick<FreshdeskRuntime, "domain" | "apiKey" | "ingestSince" | "assetTagField">,
  fetchImpl: typeof fetch = outboundFetch,
) {
  const since = new Date(config.ingestSince).toISOString();
  const tickets = [];
  for (let page = 1; page <= FRESHDESK_PAGE_CAP; page += 1) {
    const url = `https://${config.domain}/api/v2/tickets?updated_since=${encodeURIComponent(since)}&per_page=${FRESHDESK_PAGE_SIZE}&page=${page}&order_by=created_at&order_type=desc`;
    const response = await fetchImpl(url, { headers: headers(config.apiKey) });
    if (!response.ok) {
      throw new Error(`Freshdesk ticket list failed (${response.status}).`);
    }
    const parsed = parseFreshdeskTicketList(await response.json(), config.assetTagField);
    tickets.push(...parsed);
    if (parsed.length < FRESHDESK_PAGE_SIZE) {
      break;
    }
  }
  return tickets.slice(0, FRESHDESK_PAGE_CAP * FRESHDESK_PAGE_SIZE);
}

export type FreshdeskLookupFailure = {
  ok: false;
  kind: "not_found" | "auth" | "rate_limited" | "unavailable";
  status: number | null;
  retryAfterSeconds: number | null;
};

export type FreshdeskLookup = { ok: true; ticket: ParsedFreshdeskTicket } | FreshdeskLookupFailure;

function failure(kind: FreshdeskLookupFailure["kind"], status: number | null, retryAfterSeconds: number | null = null) {
  return { ok: false as const, kind, status, retryAfterSeconds };
}

function retryAfter(response: Response) {
  const value = Number(response.headers.get("retry-after"));
  return Number.isFinite(value) && value > 0 ? Math.min(Math.ceil(value), 3600) : null;
}

/**
 * One ticket by numeric id. Never throws: every failure is a typed result so
 * the caller can reject the link before it writes anything.
 */
export async function fetchFreshdeskTicket(
  config: Pick<FreshdeskRuntime, "domain" | "apiKey" | "assetTagField">,
  freshdeskTicketId: string,
  fetchImpl: typeof fetch = outboundFetch,
): Promise<FreshdeskLookup> {
  if (!/^\d{1,20}$/.test(freshdeskTicketId)) {
    return failure("not_found", null);
  }
  let response: Response;
  try {
    response = await fetchImpl(`https://${config.domain}/api/v2/tickets/${freshdeskTicketId}`, {
      headers: headers(config.apiKey),
    });
  } catch {
    return failure("unavailable", null);
  }
  if (response.status === 404) {
    return failure("not_found", 404);
  }
  if (response.status === 401 || response.status === 403) {
    return failure("auth", response.status);
  }
  if (response.status === 429) {
    return failure("rate_limited", 429, retryAfter(response));
  }
  if (!response.ok) {
    return failure("unavailable", response.status);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return failure("unavailable", response.status);
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  if (record?.deleted === true) {
    return failure("not_found", 404);
  }
  const ticket = parseFreshdeskTicket(body, config.assetTagField);
  if (!ticket || ticket.freshdeskTicketId !== freshdeskTicketId) {
    return failure("unavailable", response.status);
  }
  return { ok: true, ticket };
}

export type FreshdeskConnectionCheck =
  | { ok: true; agentName: string | null }
  | { ok: false; message: string };

/** Confirms the domain answers and the API key belongs to an agent. */
export async function checkFreshdeskConnection(
  config: Pick<FreshdeskRuntime, "domain" | "apiKey">,
  fetchImpl: typeof fetch = outboundFetch,
): Promise<FreshdeskConnectionCheck> {
  let response: Response;
  try {
    response = await fetchImpl(`https://${config.domain}/api/v2/agents/me`, { headers: headers(config.apiKey) });
  } catch {
    return { ok: false, message: `${config.domain} did not answer. Check the Freshdesk domain.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `Freshdesk rejected the API key (${response.status}). Paste the key from Profile settings in Freshdesk.` };
  }
  if (response.status === 404) {
    return { ok: false, message: `${config.domain} is not a Freshdesk helpdesk. Check the domain.` };
  }
  if (response.status === 429) {
    return { ok: false, message: "Freshdesk is rate limiting this account. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `Freshdesk answered ${response.status}. Try again shortly.` };
  }
  try {
    const body = (await response.json()) as { contact?: { name?: unknown } };
    const name = typeof body?.contact?.name === "string" ? body.contact.name.slice(0, 120) : null;
    return { ok: true, agentName: name };
  } catch {
    return { ok: true, agentName: null };
  }
}

export type FreshdeskCreateResult =
  | { ok: true; ticket: ParsedFreshdeskTicket }
  | { ok: false; message: string };

/**
 * Opens a Freshdesk ticket from the staff self-service portal (#144).
 * Includes the asset tag in the subject and optional custom field so Freshdesk
 * links it back to the asset.
 */
export async function createFreshdeskTicket(
  config: Pick<FreshdeskRuntime, "domain" | "apiKey" | "assetTagField">,
  input: {
    subject: string;
    description: string;
    requesterEmail: string;
    requesterName: string;
    assetTag: string;
  },
  fetchImpl: typeof fetch = outboundFetch,
): Promise<FreshdeskCreateResult> {
  const payload: Record<string, unknown> = {
    subject: input.subject.slice(0, 200),
    description: input.description,
    email: input.requesterEmail,
    name: input.requesterName.slice(0, 120),
    status: 2,
    priority: 2,
    ...(config.assetTagField ? { custom_fields: { [config.assetTagField]: input.assetTag } } : {}),
  };
  let response: Response;
  try {
    response = await fetchImpl(`https://${config.domain}/api/v2/tickets`, {
      method: "POST",
      headers: { ...headers(config.apiKey), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, message: `${config.domain} did not answer. Try again shortly.` };
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `Freshdesk rejected the API key (${response.status}). Ask IT to check Integrations.` };
  }
  if (response.status === 429) {
    return { ok: false, message: "Freshdesk is rate limiting requests. Try again in a minute." };
  }
  if (!response.ok) {
    return { ok: false, message: `Freshdesk could not open the ticket (${response.status}).` };
  }
  try {
    const body = await response.json();
    const ticket = parseFreshdeskTicket(body, config.assetTagField);
    if (!ticket) {
      return { ok: false, message: "Freshdesk created the ticket, but returned an unexpected response." };
    }
    return { ok: true, ticket };
  } catch {
    return { ok: false, message: "Freshdesk returned an unreadable response." };
  }
}
