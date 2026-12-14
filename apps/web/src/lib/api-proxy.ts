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
  const body = method === "GET" ? undefined : await readLimitedText(request, 50_000);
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
