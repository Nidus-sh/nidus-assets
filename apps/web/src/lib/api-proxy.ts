import { API_SCOPES } from "@itam/shared";
import { readLimitedText } from "./request-body.ts";
import { WORKER_PROOF_HEADER, buildWorkerProofHeaders } from "./worker-proxy.ts";

export type ProxyDeps = {
  siteUrl: string | undefined;
  getProof: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
};

/** Better Auth's own error page is unbranded; send people to ours on the same host. */
export function brandedAuthErrorRedirect(request: Request): Response | null {
  const url = new URL(request.url);
  if (url.pathname !== "/api/auth/error") return null;
  const target = new URL("/auth-error", url);
  const error = url.searchParams.get("error");
  if (error) target.searchParams.set("error", error);
  return Response.redirect(target.toString(), 302);
}

/**
 * Public API v1 (module `api`). Forwards GET, POST and PATCH with the caller's
 * API key to the Convex HTTP route, without cookies, so the API lives on the
 * company's own site (https://nidus.sh/api/v1/...).
 */
export async function forwardPublicApi(request: Request, deps: ProxyDeps): Promise<Response> {
  if (!deps.siteUrl) {
    return new Response(JSON.stringify({ error: "The API is not configured." }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const cleanPath = url.pathname.replace(/\/+$/, "");
  const maxBytes =
    method === "POST" && cleanPath === "/api/v1/discovery/network"
      ? 256_000
      : method === "POST" && cleanPath.endsWith("/telemetry")
        ? 100_000
        : 50_000;
  const body = method === "GET" ? undefined : await readLimitedText(request, maxBytes);
  if (body === null) {
    return new Response(JSON.stringify({ error: "Request is too large." }), {
      status: 413,
      headers: { "content-type": "application/json" },
    });
  }
  const proof = await deps.getProof();
  const fetchFn = deps.fetchImpl ?? fetch;
  const upstream = await fetchFn(`${deps.siteUrl.replace(/\/+$/, "")}${url.pathname}${url.search}`, {
    method,
    headers: {
      accept: "application/json",
      "x-forwarded-host": url.host,
      // Convex trusts the visitor IP (per-key rate limits) only with the Worker's proof.
      ...buildWorkerProofHeaders(request, proof),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(request.headers.get("authorization") ? { authorization: request.headers.get("authorization")! } : {}),
    },
    ...(body !== undefined ? { body } : {}),
  });
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}

/**
 * SCIM 2.0 (module `scim`). Forwards identity-provider requests with their
 * bearer token to the Convex HTTP route, without cookies, so the SCIM base
 * URL is the company's own site: https://<site>/scim/v2.
 */
export async function forwardScim(request: Request, deps: ProxyDeps): Promise<Response> {
  if (!deps.siteUrl) {
    return new Response(JSON.stringify({ detail: "SCIM is not configured." }), {
      status: 503,
      headers: { "content-type": "application/scim+json" },
    });
  }
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const body = method === "GET" || method === "DELETE" ? undefined : await readLimitedText(request, 100_000);
  if (body === null) {
    return new Response(JSON.stringify({ detail: "Request is too large." }), {
      status: 413,
      headers: { "content-type": "application/scim+json" },
    });
  }
  // Convex trusts x-forwarded-host (for SCIM meta.location) only with the Worker's proof.
  const proof = await deps.getProof();
  const fetchFn = deps.fetchImpl ?? fetch;
  const upstream = await fetchFn(`${deps.siteUrl.replace(/\/+$/, "")}${url.pathname}${url.search}`, {
    method,
    headers: {
      accept: "application/scim+json",
      "content-type": "application/scim+json",
      "x-forwarded-host": url.host,
      ...(proof ? { [WORKER_PROOF_HEADER]: proof } : {}),
      ...(request.headers.get("authorization") ? { authorization: request.headers.get("authorization")! } : {}),
    },
    ...(body !== undefined ? { body } : {}),
  });
  return new Response(upstream.status === 204 ? null : upstream.body, {
    status: upstream.status,
    headers: {
      "content-type": "application/scim+json; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}

const MCP_CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id",
  "access-control-expose-headers": "www-authenticate, mcp-protocol-version, mcp-session-id",
};

/** RFC 9728 Protected Resource Metadata for `/api/mcp`. */
export function oauthProtectedResourceMetadata(origin: string) {
  const base = origin.replace(/\/+$/, "");
  return {
    resource: `${base}/api/mcp`,
    authorization_servers: [base],
    bearer_methods_supported: ["header"],
    scopes_supported: [...API_SCOPES],
  };
}

/** Plain-text response for OpenAI ChatGPT App domain verification (`/.well-known/openai-apps-challenge`). */
export function openaiAppsChallengeResponse(token: string | undefined): Response {
  const value = token?.trim() ?? "";
  if (!value) {
    return new Response("Not configured.", {
      status: 404,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }
  return new Response(value, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/** RFC 8414 OAuth 2.1 Authorization Server Metadata. */
export function oauthAuthorizationServerMetadata(origin: string) {
  const base = origin.replace(/\/+$/, "");
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    scopes_supported: [...API_SCOPES],
  };
}

/**
 * Remote MCP Streamable HTTP endpoint (module `api`). Forwards JSON-RPC
 * requests with a Nidus OAuth token or API key to Convex, without cookies, so
 * ChatGPT, Claude, Cursor, and other MCP agents connect to `https://<site>/api/mcp`.
 */
export async function forwardMcp(request: Request, deps: ProxyDeps): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
  }
  if (!deps.siteUrl) {
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "MCP is not configured." } }), {
      status: 503,
      headers: { "content-type": "application/json; charset=utf-8", ...MCP_CORS_HEADERS },
    });
  }
  const body = method === "POST" ? await readLimitedText(request, 100_000) : undefined;
  if (body === null) {
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request is too large." } }), {
      status: 413,
      headers: { "content-type": "application/json; charset=utf-8", ...MCP_CORS_HEADERS },
    });
  }
  const url = new URL(request.url);
  const proof = await deps.getProof();
  const fetchFn = deps.fetchImpl ?? fetch;
  const protocolVersion = request.headers.get("mcp-protocol-version");
  const sessionId = request.headers.get("mcp-session-id");
  const upstream = await fetchFn(`${deps.siteUrl.replace(/\/+$/, "")}${url.pathname}`, {
    method,
    headers: {
      accept: "application/json, text/event-stream",
      "x-forwarded-host": url.host,
      ...buildWorkerProofHeaders(request, proof),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(request.headers.get("authorization") ? { authorization: request.headers.get("authorization")! } : {}),
      ...(protocolVersion ? { "mcp-protocol-version": protocolVersion } : {}),
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    ...(body !== undefined ? { body } : {}),
  });
  const empty = upstream.status === 202 || upstream.status === 204;
  const upstreamProtocol = upstream.headers.get("mcp-protocol-version");
  const upstreamSessionId = upstream.headers.get("mcp-session-id");
  const upstreamContentType = upstream.headers.get("content-type");
  const allow = upstream.headers.get("allow");
  // Always advertise the Worker's public origin on 401: Convex's ingress proxy
  // can overwrite x-forwarded-host with *.convex.site, which does not host
  // /.well-known/oauth-protected-resource.
  const wwwAuth =
    upstream.status === 401
      ? `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource"`
      : upstream.headers.get("www-authenticate");
  return new Response(empty ? null : upstream.body, {
    status: upstream.status,
    headers: {
      ...(empty ? {} : { "content-type": upstreamContentType || "application/json; charset=utf-8" }),
      ...(upstreamProtocol ? { "mcp-protocol-version": upstreamProtocol } : {}),
      ...(upstreamSessionId ? { "mcp-session-id": upstreamSessionId } : {}),
      ...(allow ? { allow } : {}),
      ...(wwwAuth ? { "www-authenticate": wwwAuth } : {}),
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
      ...MCP_CORS_HEADERS,
    },
  });
}

/** Proxies OAuth 2.1 DCR, token exchange, and revocation (`/oauth/*`) to Convex. */
export async function forwardOAuth(request: Request, deps: ProxyDeps): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
  }
  if (!deps.siteUrl) {
    return new Response(JSON.stringify({ error: "server_error", error_description: "OAuth is not configured." }), {
      status: 503,
      headers: { "content-type": "application/json; charset=utf-8", ...MCP_CORS_HEADERS },
    });
  }
  const body = await readLimitedText(request, 32_000);
  if (body === null) {
    return new Response(JSON.stringify({ error: "invalid_request", error_description: "Request is too large." }), {
      status: 413,
      headers: { "content-type": "application/json; charset=utf-8", ...MCP_CORS_HEADERS },
    });
  }
  const url = new URL(request.url);
  const proof = await deps.getProof();
  const fetchFn = deps.fetchImpl ?? fetch;
  const contentType = request.headers.get("content-type") ?? "application/json";
  const auth = request.headers.get("authorization");
  const upstream = await fetchFn(`${deps.siteUrl.replace(/\/+$/, "")}${url.pathname}`, {
    method,
    headers: {
      accept: "application/json",
      "content-type": contentType,
      "x-forwarded-host": url.host,
      ...buildWorkerProofHeaders(request, proof),
      ...(auth ? { authorization: auth } : {}),
    },
    body,
  });
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      pragma: "no-cache",
      "x-robots-tag": "noindex",
      ...MCP_CORS_HEADERS,
    },
  });
}
