import {
  NETWORK_SCANNER_TOKEN_PREFIX,
  buildOpenApiSpec,
  canonicalAssetTag,
  isCompanySlug,
  isTicketingProvider,
  sha256Hex,
  LOCAL_PREVIEW_SLUG,
  normalizeCompanySlug,
  resolveRequestHost,
  safeDecodeURIComponent,
  type TicketingProvider,
} from "@itam/shared";
import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction, type ActionCtx } from "./_generated/server";
import { createAuth } from "./auth";
import { runWithCompanySlug } from "./lib/companyRequest";
import { localDevBypassEnabled } from "./lib/localDevBypass";
import { requestFromWorker } from "./lib/clientIp";
import { bearerToken, sidebarTokenFor, tokenMatches } from "./lib/freshdeskAuth";
import { parseFreshdeskTicket } from "./lib/freshdeskModel";
import { parseTicketingPayload } from "./lib/ticketingFetch";
import { SERVICE_PROVIDER_CONFIG, scimError, scimOriginFor } from "./lib/scimModel";
import { handleMcpHttp, handleOAuthHttp } from "./lib/mcpHttp";

const http = httpRouter();
const path = "/api/auth";

const authRequestHandler = httpAction(async (ctx, request) => {
  const url = new URL(request.url);
  let slug = readCompanySlug(request);
  if (!slug) {
    const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
    const apex = await ctx.runQuery(internal.platform.apexDomain, {});
    const resolved = resolveRequestHost(host, apex.apexDomain);
    if (resolved.kind === "company") {
      slug = resolved.slug;
    }
  }
  if (!slug && url.pathname.includes("/callback/")) {
    const state = url.searchParams.get("state");
    if (state) {
      const found = await ctx.runQuery(internal.tenants.slugForSignInState, { state });
      slug = found.slug;
    }
  }
  return await runWithCompanySlug(slug, async () => {
    const auth = createAuth(ctx);
    const response = await auth.handler(request);
    if (slug) {
      const companySlug = slug;
      await rememberSignInState(request, response, async (state) => {
        await ctx.runMutation(internal.tenants.rememberSignInState, { state, slug: companySlug });
      });
    }
    return response;
  });
});

http.route({
  pathPrefix: `${path}/`,
  method: "GET",
  handler: authRequestHandler,
});
http.route({
  pathPrefix: `${path}/`,
  method: "POST",
  handler: authRequestHandler,
});
http.route({
  path: "/.well-known/openid-configuration",
  method: "GET",
  handler: httpAction(async () => {
    const site = process.env.CONVEX_SITE_URL ?? "";
    return Response.redirect(`${site}${path}/convex/.well-known/openid-configuration`);
  }),
});

/**
 * One-click unsubscribe (RFC 8058) from the `List-Unsubscribe` header on
 * alert, digest and billing reminder emails. POST unsubscribes; a GET (a
 * person opening the link) goes to the company's confirm page instead.
 */
http.route({
  path: "/email/unsubscribe",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const token = new URL(request.url).searchParams.get("token") ?? "";
    const ok = await ctx.runMutation(internal.emails.unsubscribeOneClick, { token: token.slice(0, 200) });
    return new Response(ok ? "Unsubscribed." : "This link does not work.", {
      status: ok ? 200 : 400,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }),
});
http.route({
  path: "/email/unsubscribe",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const token = new URL(request.url).searchParams.get("token") ?? "";
    const page = await ctx.runQuery(internal.emails.unsubscribePageUrl, { token: token.slice(0, 200) });
    return page
      ? new Response(null, { status: 303, headers: { location: page } })
      : new Response("This link does not work.", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
  }),
});

/**
 * Stripe webhook (#98). The raw body and signature go to `stripe.receiveWebhook`,
 * which checks the signature before reading anything. Stripe retries on 5xx.
 */
http.route({
  path: "/stripe/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const payload = await request.text();
    const result = await ctx.runAction(internal.stripe.receiveWebhook, {
      payload,
      signature: request.headers.get("stripe-signature"),
    });
    return new Response(JSON.stringify({ message: result.message }), {
      status: result.status,
      headers: { "content-type": "application/json" },
    });
  }),
});

/**
 * App Store Server Notifications V2 (#100). Set this URL in App Store
 * Connect (production and sandbox). `appStoreNotify.receiveNotification`
 * verifies Apple's signature, then refetches the subscription from Apple.
 */
http.route({
  path: "/appstore/notifications",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = await request.text();
    const result = await ctx.runAction(internal.appStoreNotify.receiveNotification, { body: body.slice(0, 200_000) });
    return new Response(JSON.stringify({ message: result.message }), {
      status: result.status,
      headers: { "content-type": "application/json" },
    });
  }),
});

/**
 * Google Play Real-time Developer Notifications (Pub/Sub push webhook).
 * Extracts the Google Cloud Pub/Sub OIDC bearer token so `playBilling.receiveNotification`
 * can verify the JWT before decoding the body or refetching the subscription from Google Play.
 */
http.route({
  path: "/play/notifications",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const header = request.headers.get("authorization") ?? "";
    const bearerToken = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim().slice(0, 8_192) : "";
    const body = await request.text();
    const result = await ctx.runAction(internal.playBilling.receiveNotification, {
      body: body.slice(0, 200_000),
      bearerToken: bearerToken || null,
    });
    return new Response(JSON.stringify({ message: result.message }), {
      status: result.status,
      headers: { "content-type": "application/json" },
    });
  }),
});

const freshdeskCors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-itam-freshdesk-token, x-itam-ticketing-token",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

function freshdeskJson(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...freshdeskCors },
  });
}

function freshdeskSlug(request: Request, prefix: string) {
  const path = new URL(request.url).pathname.replace(/\/+$/, "");
  if (!path.startsWith(prefix)) {
    return null;
  }
  const slug = path.slice(prefix.length);
  if (!slug || slug.includes("/") || !isCompanySlug(slug)) {
    return null;
  }
  return normalizeCompanySlug(slug);
}

async function authorizeFreshdesk(
  ctx: { runQuery: (ref: typeof internal.support.webhookContext, args: { slug: string }) => Promise<WebhookContext> },
  request: Request,
  slug: string,
  route: "webhook" | "sidebar",
): Promise<{ ok: false; response: Response } | { ok: true; context: Extract<WebhookContext, { ok: true }> }> {
  const context = await ctx.runQuery(internal.support.webhookContext, { slug });
  if (!context.ok) {
    return { ok: false, response: freshdeskJson({ error: "Freshdesk webhook was not found." }, 404) };
  }
  const token = bearerToken(request);
  // The webhook secret works only on the webhook; the sidebar (in agents'
  // browsers) has its own derived token that cannot create tickets.
  const expected = route === "webhook" ? context.webhookSecret : await sidebarTokenFor(context.webhookSecret);
  if (!(await tokenMatches(token, expected))) {
    return { ok: false, response: freshdeskJson({ error: "Unauthorized." }, 401) };
  }
  return { ok: true, context };
}

type WebhookContext = {
  ok: true;
  tenantId: import("./_generated/dataModel").Id<"tenants">;
  domain: string;
  assetTagField: string | null;
  ingestSince: number;
  webhookSecret: string;
} | { ok: false; reason: "missing" | "disabled" };

const freshdeskWebhook = httpAction(async (ctx, request): Promise<Response> => {
  const slug = freshdeskSlug(request, "/freshdesk/webhook/");
  if (!slug) {
    return freshdeskJson({ error: "Freshdesk webhook was not found." }, 404);
  }
  const auth = await authorizeFreshdesk(ctx, request, slug, "webhook");
  if (!auth.ok) {
    return auth.response;
  }
  const text = await request.text();
  if (text.length > 100_000) {
    return freshdeskJson({ error: "Payload is too large." }, 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return freshdeskJson({ error: "Freshdesk payload must be JSON." }, 400);
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const rows = Array.isArray(body) ? body : Array.isArray(record?.tickets) ? record.tickets : [body];
  if (rows.length > 20) {
    return freshdeskJson({ error: "Send new tickets in batches of 20." }, 400);
  }
  const tickets = [];
  for (const row of rows) {
    const ticket = parseFreshdeskTicket(row, auth.context.assetTagField);
    if (ticket) {
      tickets.push(ticket);
    }
  }
  if (tickets.length === 0) {
    return freshdeskJson({ error: "Freshdesk ticket id is required." }, 400);
  }
  const stats = await ctx.runMutation(internal.support.applyIncoming, {
    tenantId: auth.context.tenantId,
    channel: "webhook_new",
    tickets,
    now: Date.now(),
    ingestSince: auth.context.ingestSince,
    domain: auth.context.domain,
  });
  return freshdeskJson({
    inserted: stats.inserted,
    linked: stats.linked,
    reviewsOpened: stats.reviewsOpened,
    assetsCreated: stats.assetsCreated,
  });
});

const freshdeskSidebar = httpAction(async (ctx, request): Promise<Response> => {
  const slug = freshdeskSlug(request, "/freshdesk/sidebar/");
  if (!slug) {
    return freshdeskJson({ error: "Freshdesk webhook was not found." }, 404);
  }
  const auth = await authorizeFreshdesk(ctx, request, slug, "sidebar");
  if (!auth.ok) {
    return auth.response;
  }
  const url = new URL(request.url);
  if (request.method === "GET") {
    const lookup = await ctx.runQuery(internal.support.sidebarRead, {
      tenantId: auth.context.tenantId,
      assetTag: url.searchParams.get("assetTag") ?? "",
    });
    if (!lookup.found) {
      return freshdeskJson({ found: false });
    }
    return freshdeskJson({ found: true, asset: lookup.asset, supportHistory: lookup.supportHistory });
  }
  const text = await request.text();
  if (text.length > 100_000) {
    return freshdeskJson({ error: "Payload is too large." }, 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return freshdeskJson({ error: "Freshdesk payload must be JSON." }, 400);
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const assetTag = typeof record?.assetTag === "string" ? record.assetTag : url.searchParams.get("assetTag") ?? "";
  if (!canonicalAssetTag(assetTag)) {
    return freshdeskJson({ found: false, linked: false });
  }
  const lookup = await ctx.runQuery(internal.support.sidebarRead, {
    tenantId: auth.context.tenantId,
    assetTag,
  });
  if (!lookup.found) {
    return freshdeskJson({ found: false, linked: false });
  }
  const ticket = parseFreshdeskTicket(record?.ticket ?? body, auth.context.assetTagField);
  if (!ticket) {
    return freshdeskJson({ error: "Freshdesk ticket id is required." }, 400);
  }
  const stats = await ctx.runMutation(internal.support.applyIncoming, {
    tenantId: auth.context.tenantId,
    channel: "sidebar",
    tickets: [ticket],
    now: Date.now(),
    ingestSince: null,
    domain: auth.context.domain,
    assetId: lookup.assetId,
  });
  const refreshed = await ctx.runQuery(internal.support.sidebarRead, {
    tenantId: auth.context.tenantId,
    assetTag,
  });
  return freshdeskJson({
    found: true,
    linked: stats.linked > 0,
    assetsCreated: stats.assetsCreated,
    asset: refreshed.found ? refreshed.asset : lookup.asset,
    supportHistory: refreshed.found ? refreshed.supportHistory : lookup.supportHistory,
  });
});

http.route({ pathPrefix: "/freshdesk/webhook/", method: "POST", handler: freshdeskWebhook });
http.route({
  pathPrefix: "/freshdesk/webhook/",
  method: "OPTIONS",
  handler: httpAction(async () => new Response(null, { status: 204, headers: freshdeskCors })),
});
http.route({ pathPrefix: "/freshdesk/sidebar/", method: "GET", handler: freshdeskSidebar });
http.route({ pathPrefix: "/freshdesk/sidebar/", method: "POST", handler: freshdeskSidebar });
http.route({
  pathPrefix: "/freshdesk/sidebar/",
  method: "OPTIONS",
  handler: httpAction(async () => new Response(null, { status: 204, headers: freshdeskCors })),
});

/* ---------------- Multi-provider ticketing webhooks & sidebars (#152) ---------------- */

function parseTicketingPath(request: Request, prefix: string): { provider: TicketingProvider; slug: string } | null {
  const path = new URL(request.url).pathname.replace(/\/+$/, "");
  if (!path.startsWith(prefix)) return null;
  const parts = path.slice(prefix.length).split("/");
  if (parts.length !== 2) return null;
  const [rawProvider, rawSlug] = parts;
  if (!rawProvider || !rawSlug || !isTicketingProvider(rawProvider) || !isCompanySlug(rawSlug)) {
    return null;
  }
  return { provider: rawProvider, slug: normalizeCompanySlug(rawSlug) };
}

type ProviderWebhookCtx =
  | {
      ok: true;
      tenantId: import("./_generated/dataModel").Id<"tenants">;
      provider: TicketingProvider;
      baseOrigin: string;
      companyId: string | null;
      assetTagField: string | null;
      ingestSince: number;
      webhookSecret: string;
    }
  | { ok: false; reason: "missing" | "disabled" };

async function authorizeTicketing(
  ctx: {
    runQuery: (
      ref: typeof internal.support.providerWebhookContext,
      args: { provider: TicketingProvider; slug: string },
    ) => Promise<ProviderWebhookCtx>;
  },
  request: Request,
  provider: TicketingProvider,
  slug: string,
  route: "webhook" | "sidebar",
): Promise<{ ok: false; response: Response } | { ok: true; context: Extract<ProviderWebhookCtx, { ok: true }> }> {
  const context = await ctx.runQuery(internal.support.providerWebhookContext, { provider, slug });
  if (!context.ok) {
    return { ok: false, response: freshdeskJson({ error: "Ticketing endpoint was not found." }, 404) };
  }
  const token = bearerToken(request);
  const expected = route === "webhook" ? context.webhookSecret : await sidebarTokenFor(context.webhookSecret, provider);
  if (!(await tokenMatches(token, expected))) {
    return { ok: false, response: freshdeskJson({ error: "Unauthorized." }, 401) };
  }
  return { ok: true, context };
}

const ticketingWebhook = httpAction(async (ctx, request): Promise<Response> => {
  const parsedPath = parseTicketingPath(request, "/ticketing/webhook/");
  if (!parsedPath) {
    return freshdeskJson({ error: "Ticketing webhook was not found." }, 404);
  }
  const auth = await authorizeTicketing(ctx, request, parsedPath.provider, parsedPath.slug, "webhook");
  if (!auth.ok) return auth.response;
  const text = await request.text();
  if (text.length > 100_000) {
    return freshdeskJson({ error: "Payload is too large." }, 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return freshdeskJson({ error: "Payload must be JSON." }, 400);
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const rows = Array.isArray(body)
    ? body
    : Array.isArray(record?.tickets)
      ? record.tickets
      : Array.isArray(record?.issues)
        ? record.issues
        : [body];
  if (rows.length > 20) {
    return freshdeskJson({ error: "Send new tickets in batches of 20." }, 400);
  }
  const tickets = [];
  for (const row of rows) {
    const ticket = parseTicketingPayload(
      parsedPath.provider,
      row,
      auth.context.assetTagField,
      auth.context.baseOrigin,
      { companyId: auth.context.companyId },
    );
    if (ticket) tickets.push(ticket);
  }
  if (tickets.length === 0) {
    return freshdeskJson({ error: "Ticket id is required." }, 400);
  }
  const stats = await ctx.runMutation(internal.support.applyIncoming, {
    tenantId: auth.context.tenantId,
    provider: parsedPath.provider,
    channel: "webhook_new",
    tickets,
    now: Date.now(),
    ingestSince: auth.context.ingestSince,
    domain: auth.context.baseOrigin,
  });
  return freshdeskJson({
    provider: parsedPath.provider,
    inserted: stats.inserted,
    linked: stats.linked,
    reviewsOpened: stats.reviewsOpened,
    assetsCreated: stats.assetsCreated,
  });
});

const ticketingSidebar = httpAction(async (ctx, request): Promise<Response> => {
  const parsedPath = parseTicketingPath(request, "/ticketing/sidebar/");
  if (!parsedPath) {
    return freshdeskJson({ error: "Ticketing sidebar endpoint was not found." }, 404);
  }
  const auth = await authorizeTicketing(ctx, request, parsedPath.provider, parsedPath.slug, "sidebar");
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  if (request.method === "GET") {
    const ticketId = url.searchParams.get("ticketId")?.trim();
    if (ticketId) {
      const lookup = await ctx.runQuery(internal.support.sidebarReadByTicket, {
        tenantId: auth.context.tenantId,
        provider: parsedPath.provider,
        externalTicketId: ticketId,
      });
      if (!lookup.found) {
        return freshdeskJson({ found: false });
      }
      return freshdeskJson({ found: true, ticket: lookup.ticket, linkedAssets: lookup.linkedAssets });
    }
    const lookup = await ctx.runQuery(internal.support.sidebarRead, {
      tenantId: auth.context.tenantId,
      assetTag: url.searchParams.get("assetTag") ?? "",
    });
    if (!lookup.found) {
      return freshdeskJson({ found: false });
    }
    return freshdeskJson({ found: true, asset: lookup.asset, supportHistory: lookup.supportHistory });
  }
  const text = await request.text();
  if (text.length > 100_000) {
    return freshdeskJson({ error: "Payload is too large." }, 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return freshdeskJson({ error: "Payload must be JSON." }, 400);
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const assetTag = typeof record?.assetTag === "string" ? record.assetTag : url.searchParams.get("assetTag") ?? "";
  if (!canonicalAssetTag(assetTag)) {
    return freshdeskJson({ found: false, linked: false });
  }
  const lookup = await ctx.runQuery(internal.support.sidebarRead, {
    tenantId: auth.context.tenantId,
    assetTag,
  });
  if (!lookup.found) {
    return freshdeskJson({ found: false, linked: false });
  }
  const ticket = parseTicketingPayload(
    parsedPath.provider,
    record?.ticket ?? body,
    auth.context.assetTagField,
    auth.context.baseOrigin,
    { companyId: auth.context.companyId },
  );
  if (!ticket) {
    return freshdeskJson({ error: "Ticket id is required." }, 400);
  }
  const stats = await ctx.runMutation(internal.support.applyIncoming, {
    tenantId: auth.context.tenantId,
    provider: parsedPath.provider,
    channel: "sidebar",
    tickets: [ticket],
    now: Date.now(),
    ingestSince: null,
    domain: auth.context.baseOrigin,
    assetId: lookup.assetId,
  });
  const refreshed = await ctx.runQuery(internal.support.sidebarRead, {
    tenantId: auth.context.tenantId,
    assetTag,
  });
  return freshdeskJson({
    found: true,
    linked: stats.linked > 0,
    assetsCreated: stats.assetsCreated,
    asset: refreshed.found ? refreshed.asset : lookup.asset,
    supportHistory: refreshed.found ? refreshed.supportHistory : lookup.supportHistory,
  });
});

http.route({ pathPrefix: "/ticketing/webhook/", method: "POST", handler: ticketingWebhook });
http.route({
  pathPrefix: "/ticketing/webhook/",
  method: "OPTIONS",
  handler: httpAction(async () => new Response(null, { status: 204, headers: freshdeskCors })),
});
http.route({ pathPrefix: "/ticketing/sidebar/", method: "GET", handler: ticketingSidebar });
http.route({ pathPrefix: "/ticketing/sidebar/", method: "POST", handler: ticketingSidebar });
http.route({
  pathPrefix: "/ticketing/sidebar/",
  method: "OPTIONS",
  handler: httpAction(async () => new Response(null, { status: 204, headers: freshdeskCors })),
});

/**
 * Contact form, called only by the web Worker's `/api/contact` route after its
 * per-IP limit and honeypot. Requests without the Worker's proof are refused.
 */
const CONTACT_BODY_MAX = 16 * 1024;

function contactJson(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function readContactBody(request: Request) {
  if (!(await requestFromWorker(request))) {
    return { error: contactJson(403, { ok: false, message: "Not allowed." }) };
  }
  const raw = await request.text();
  if (raw.length > CONTACT_BODY_MAX) {
    return { error: contactJson(413, { ok: false, message: "That message is too long." }) };
  }
  try {
    const body = JSON.parse(raw) as unknown;
    if (!body || typeof body !== "object") throw new Error("not an object");
    return { body: body as Record<string, unknown> };
  } catch {
    return { error: contactJson(400, { ok: false, message: "Bad request." }) };
  }
}

const optionalString = (value: unknown) => (typeof value === "string" ? value : undefined);

http.route({
  path: "/contact/submit",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const read = await readContactBody(request);
    if (read.error) return read.error;
    const body = read.body;
    try {
      const stored = await ctx.runMutation(internal.contact.submit, {
        name: optionalString(body.name) ?? "",
        email: optionalString(body.email) ?? "",
        company: optionalString(body.company) ?? "",
        teamSize: optionalString(body.teamSize),
        message: optionalString(body.message),
        ssoInterest: typeof body.ssoInterest === "boolean" ? body.ssoInterest : undefined,
      });
      return contactJson(200, { ok: true, id: stored.id, deliveryToken: stored.deliveryToken });
    } catch (error) {
      const data = (error as { data?: unknown }).data;
      const message =
        data && typeof data === "object" && "message" in data && typeof data.message === "string"
          ? data.message
          : "Something went wrong. Please try again.";
      return contactJson(400, { ok: false, message });
    }
  }),
});

http.route({
  path: "/contact/delivery",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const read = await readContactBody(request);
    if (read.error) return read.error;
    const body = read.body;
    if (typeof body.id !== "string" || typeof body.deliveryToken !== "string" || typeof body.sent !== "boolean") {
      return contactJson(400, { ok: false, message: "Bad request." });
    }
    const result = await ctx.runMutation(internal.contact.recordDelivery, {
      id: body.id,
      deliveryToken: body.deliveryToken,
      sent: body.sent,
      error: optionalString(body.error),
    });
    return contactJson(200, { ok: true, ...result });
  }),
});

/**
 * Public API v1 (module `api`): read-only JSON, authorized by a company API
 * key in `Authorization: Bearer nds_…`. The web Worker proxies
 * https://<site>/api/v1/* here.
 *
 *   GET /api/v1/assets[?cursor=&limit=&archived=true]   GET /api/v1/assets/{assetTag}
 *   GET /api/v1/people   GET /api/v1/stock   GET /api/v1/licenses   GET /api/v1/contracts
 */
function apiJson(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

async function apiDiscoveryNetwork(
  ctx: ActionCtx,
  request: Request,
  token: string,
) {
  const text = await request.text();
  if (text.length > 256_000) return apiJson(413, { error: "Scan report is too large. Send at most 200 devices per request." });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return apiJson(400, { error: "Send JSON." });
  }
  if (token.startsWith(NETWORK_SCANNER_TOKEN_PREFIX) && token.length <= 120) {
    const auth = await ctx.runMutation(internal.networkScanners.authorizeScanner, {
      tokenHash: await sha256Hex(new TextEncoder().encode(token)),
    });
    if (!auth.ok) return apiJson(auth.status, { error: auth.message });
    const result = await ctx.runMutation(internal.networkScanners.ingestReport, {
      tenantId: auth.tenantId,
      scannerId: auth.scannerId,
      scannerName: auth.scannerName,
      ...(auth.locationName ? { locationName: auth.locationName } : {}),
      body,
    });
    return apiJson(result.status, result.body);
  }
  if (token.startsWith("nds_") && token.length <= 100) {
    const auth = await ctx.runMutation(internal.publicApi.authorize, {
      keyHash: await sha256Hex(new TextEncoder().encode(token)),
    });
    if (!auth.ok) return apiJson(auth.status, { error: auth.message });
    if (!auth.scopes.includes("discovery.write")) {
      return apiJson(403, { error: "This API key needs the discovery.write scope to report network devices." });
    }
    const result = await ctx.runMutation(internal.networkScanners.ingestReport, {
      tenantId: auth.tenantId,
      body,
    });
    return apiJson(result.status, result.body);
  }
  return apiJson(401, { error: "Send a scanner token (nscan_…) or API key (nds_…) as Authorization: Bearer <token>." });
}

async function apiWrite(
  ctx: Parameters<Parameters<typeof httpAction>[0]>[0],
  request: Request,
  method: "POST" | "PATCH",
) {
  const header = request.headers.get("authorization") ?? "";
  const key = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const url = new URL(request.url);
  const parts = apiPathParts(url.pathname);
  if (!parts) return apiJson(400, { error: "The path is not valid." });
  const [resource = "", id, subresource] = parts;
  if (method === "POST" && resource === "discovery" && id === "network" && parts.length === 2) {
    return apiDiscoveryNetwork(ctx, request, key);
  }
  if (!key.startsWith("nds_") || key.length > 100) return apiJson(401, { error: "Send an API key as Authorization: Bearer nds_…" });
  const auth = await ctx.runMutation(internal.publicApi.authorize, { keyHash: await sha256Hex(new TextEncoder().encode(key)) });
  if (!auth.ok) return apiJson(auth.status, { error: auth.message });
  const WRITABLE_RESOURCES = new Set(["assets", "stock", "vendors", "shipments", "repairs", "contracts", "licenses", "purchase-orders"]);
  if (!WRITABLE_RESOURCES.has(resource)) {
    return apiJson(405, { error: `Writes are not supported on /api/v1/${resource}.` });
  }
  const text = await request.text();
  if (text.length > 100_000) return apiJson(413, { error: "Request is too large." });
  let body: unknown;
  try {
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    return apiJson(400, { error: "Send JSON." });
  }
  try {
    const result = await ctx.runMutation(internal.publicApi.write, {
      keyId: auth.keyId,
      method,
      resource,
      ...(id ? { id: id.slice(0, 120) } : {}),
      ...(subresource ? { subresource: subresource.slice(0, 60) } : {}),
      body,
    });
    return apiJson(result.status, result.body);
  } catch (error) {
    const data = (error as { data?: { message?: unknown } }).data;
    return apiJson(400, { error: typeof data?.message === "string" ? data.message : "That change was not accepted." });
  }
}

/** Decoded `/api/v1/` path segments, or null when one has malformed percent-encoding (#173). */
function apiPathParts(pathname: string): string[] | null {
  const parts: string[] = [];
  for (const raw of pathname.slice("/api/v1/".length).split("/").filter(Boolean)) {
    const part = safeDecodeURIComponent(raw);
    if (part === null) return null;
    parts.push(part);
  }
  return parts;
}

http.route({ pathPrefix: "/api/v1/", method: "POST", handler: httpAction(async (ctx, request) => apiWrite(ctx, request, "POST")) });
http.route({ pathPrefix: "/api/v1/", method: "PATCH", handler: httpAction(async (ctx, request) => apiWrite(ctx, request, "PATCH")) });

http.route({
  pathPrefix: "/api/v1/",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const url = new URL(request.url);
    const parts = apiPathParts(url.pathname);
    if (!parts) return apiJson(400, { error: "The path is not valid." });
    if (parts.length === 1 && parts[0] === "openapi.json") {
      const forwarded = request.headers.get("x-forwarded-host");
      const origin = forwarded ? `https://${forwarded.split(",")[0]!.trim()}` : url.origin;
      return new Response(JSON.stringify(buildOpenApiSpec(origin), null, 2), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=300",
          "access-control-allow-origin": "*",
        },
      });
    }
    const header = request.headers.get("authorization") ?? "";
    const key = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
    if (!key.startsWith("nds_") || key.length > 100) {
      return apiJson(401, { error: "Send an API key as Authorization: Bearer nds_…" });
    }
    const keyHash = await sha256Hex(new TextEncoder().encode(key));
    const auth = await ctx.runMutation(internal.publicApi.authorize, { keyHash });
    if (!auth.ok) return apiJson(auth.status, { error: auth.message });
    const [resource = "", id] = parts;
    const limit = Number(url.searchParams.get("limit") ?? "");
    const result = await ctx.runQuery(internal.publicApi.read, {
      tenantId: auth.tenantId,
      scopes: auth.scopes,
      resource,
      ...(id ? { id: id.slice(0, 120) } : {}),
      ...(url.searchParams.get("cursor") ? { cursor: url.searchParams.get("cursor")!.slice(0, 2000) } : {}),
      ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
      ...(url.searchParams.get("archived") === "true" ? { archived: true } : {}),
    });
    return apiJson(result.status, result.body);
  }),
});

/**
 * SCIM 2.0 (module `scim`), proxied by the web Worker from
 * https://<site>/scim/v2/*. Users and Groups.
 */
function scimJson(status: number, body: unknown) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/scim+json; charset=utf-8", "cache-control": "no-store" },
  });
}

/** SCIM base origin; see `scimOriginFor`. */
async function scimOrigin(ctx: ActionCtx, request: Request) {
  const forwarded = request.headers.get("x-forwarded-host");
  if (!forwarded) return new URL(request.url).origin;
  const { apexDomain } = await ctx.runQuery(internal.platform.apexDomain, {});
  return scimOriginFor(request.url, forwarded, await requestFromWorker(request), apexDomain);
}

const scimHandler = httpAction(async (ctx, request) => {
  const header = request.headers.get("authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token.startsWith("scim_") || token.length > 100) {
    return scimJson(401, scimError(401, "Send the SCIM token as a bearer token.").body);
  }
  const auth = await ctx.runMutation(internal.scim.authorize, { tokenHash: await sha256Hex(new TextEncoder().encode(token)) });
  if (!auth.ok) return scimJson(auth.status, scimError(auth.status, auth.detail).body);
  const url = new URL(request.url);
  const baseUrl = `${await scimOrigin(ctx, request)}/scim/v2`;
  const parts = url.pathname.slice("/scim/v2/".length).split("/").filter(Boolean);
  const [resource = "", id] = parts;
  const method = request.method.toUpperCase();
  if (resource === "ServiceProviderConfig" && method === "GET") return scimJson(200, SERVICE_PROVIDER_CONFIG);
  if (resource !== "Users" && resource !== "Groups") return scimJson(404, scimError(404, "Only /Users and /Groups are supported.").body);
  let body: unknown = null;
  if (method === "POST" || method === "PUT" || method === "PATCH") {
    const text = await request.text();
    if (text.length > 100_000) return scimJson(413, scimError(413, "Request is too large.").body);
    try {
      body = JSON.parse(text);
    } catch {
      return scimJson(400, scimError(400, "Body must be JSON.", "invalidSyntax").body);
    }
  }
  const tenantId = auth.tenantId;
  let result: { status: number; body: unknown };
  if (resource === "Groups") {
    const startIndex = Number(url.searchParams.get("startIndex") ?? "1");
    const count = Number(url.searchParams.get("count") ?? "100");
    if (method === "GET" && !id) {
      result = await ctx.runQuery(internal.scim.listGroups, {
        tenantId,
        baseUrl,
        ...(url.searchParams.get("filter") ? { filter: url.searchParams.get("filter")!.slice(0, 300) } : {}),
        ...(Number.isFinite(startIndex) ? { startIndex } : {}),
        ...(Number.isFinite(count) ? { count } : {}),
      });
    } else if (method === "GET" && id) result = await ctx.runQuery(internal.scim.getGroup, { tenantId, baseUrl, id });
    else if (method === "POST" && !id) result = await ctx.runMutation(internal.scim.createGroup, { tenantId, baseUrl, body });
    else if (method === "PUT" && id) result = await ctx.runMutation(internal.scim.replaceGroup, { tenantId, baseUrl, id, body });
    else if (method === "PATCH" && id) result = await ctx.runMutation(internal.scim.patchGroup, { tenantId, baseUrl, id, body });
    else if (method === "DELETE" && id) result = await ctx.runMutation(internal.scim.deleteGroup, { tenantId, id });
    else result = scimError(405, "Method not allowed.");
    return scimJson(result.status, result.body);
  }
  if (method === "GET" && !id) {
    const startIndex = Number(url.searchParams.get("startIndex") ?? "1");
    const count = Number(url.searchParams.get("count") ?? "100");
    result = await ctx.runQuery(internal.scim.listUsers, {
      tenantId,
      baseUrl,
      ...(url.searchParams.get("filter") ? { filter: url.searchParams.get("filter")!.slice(0, 300) } : {}),
      ...(Number.isFinite(startIndex) ? { startIndex } : {}),
      ...(Number.isFinite(count) ? { count } : {}),
    });
  } else if (method === "GET" && id) {
    result = await ctx.runQuery(internal.scim.getUser, { tenantId, baseUrl, id });
  } else if (method === "POST" && !id) {
    result = await ctx.runMutation(internal.scim.createUser, { tenantId, baseUrl, body });
  } else if (method === "PUT" && id) {
    result = await ctx.runMutation(internal.scim.replaceUser, { tenantId, baseUrl, id, body });
  } else if (method === "PATCH" && id) {
    result = await ctx.runMutation(internal.scim.patchUser, { tenantId, baseUrl, id, body });
  } else if (method === "DELETE" && id) {
    result = await ctx.runMutation(internal.scim.deleteUser, { tenantId, id });
  } else {
    result = scimError(405, "Method not allowed.");
  }
  return scimJson(result.status, result.body);
});

for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
  http.route({ pathPrefix: "/scim/v2/", method, handler: scimHandler });
}

/**
 * Remote Model Context Protocol (MCP) Streamable HTTP endpoint (module `api`).
 * Works with ChatGPT Custom Connectors, Claude, Cursor, Codex, T3 Code, and
 * other MCP clients using `Authorization: Bearer nds_…` API keys.
 */
const mcpHandler = httpAction(async (ctx, request) => handleMcpHttp(ctx, request));
for (const method of ["GET", "POST", "DELETE", "OPTIONS"] as const) {
  http.route({ path: "/api/mcp", method, handler: mcpHandler });
}

const oauthHandler = httpAction(async (ctx, request) => handleOAuthHttp(ctx, request));
for (const oauthPath of ["/oauth/register", "/oauth/token", "/oauth/revoke"] as const) {
  for (const method of ["POST", "OPTIONS"] as const) {
    http.route({ path: oauthPath, method, handler: oauthHandler });
  }
}

export default http;

/**
 * `local-preview` is a reserved slug, so it is never a real company. While the
 * localhost bypass is on it still routes, so password users an admin adds to
 * the local preview company can sign in (and test account security) locally.
 */
function routableSlug(value: string) {
  if (isCompanySlug(value)) {
    return true;
  }
  return normalizeCompanySlug(value) === LOCAL_PREVIEW_SLUG && localDevBypassEnabled();
}

function readCompanySlug(request: Request) {
  const header = request.headers.get("x-itam-company")?.trim() ?? "";
  if (header && routableSlug(header)) {
    return normalizeCompanySlug(header);
  }
  const cookie = readCookie(request, "itam_company");
  if (cookie && routableSlug(cookie)) {
    return normalizeCompanySlug(cookie);
  }
  return null;
}

function readCookie(request: Request, name: string) {
  const header = request.headers.get("cookie");
  if (!header) {
    return null;
  }
  for (const part of header.split(";")) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (rawKey === name) {
      return safeDecodeURIComponent(rest.join("="));
    }
  }
  return null;
}

async function rememberSignInState(
  request: Request,
  response: Response,
  save: (state: string) => Promise<void>,
) {
  const url = new URL(request.url);
  if (!url.pathname.includes("/sign-in")) {
    return;
  }
  let target = response.headers.get("location");
  if (!target && (response.headers.get("content-type") ?? "").includes("json")) {
    try {
      const body: unknown = await response.clone().json();
      if (body && typeof body === "object" && "url" in body && typeof body.url === "string") {
        target = body.url;
      }
    } catch {
      return;
    }
  }
  if (!target) {
    return;
  }
  let state: string | null = null;
  try {
    state = new URL(target).searchParams.get("state");
  } catch {
    return;
  }
  if (!state || state.length > 200) {
    return;
  }
  await save(state);
}
