import assert from "node:assert/strict";
import test from "node:test";
import {
  brandedAuthErrorRedirect,
  forwardMcp,
  forwardOAuth,
  forwardPublicApi,
  forwardScim,
  oauthAuthorizationServerMetadata,
  oauthProtectedResourceMetadata,
  openaiAppsChallengeResponse,
} from "./api-proxy.ts";
import { WORKER_CLIENT_IP_HEADER, WORKER_PROOF_HEADER } from "./worker-proxy.ts";

test("brandedAuthErrorRedirect redirects /api/auth/error on the same host and ignores other auth paths", () => {
  const other = brandedAuthErrorRedirect(new Request("https://acme.nidus.sh/api/auth/get-session"));
  assert.equal(other, null);

  const redirect = brandedAuthErrorRedirect(
    new Request("https://acme.nidus.sh/api/auth/error?error=state_mismatch"),
  );
  assert.ok(redirect);
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "https://acme.nidus.sh/auth-error?error=state_mismatch");
});

test("forwardPublicApi returns 503 when siteUrl is missing and 413 on oversized POST bodies", async () => {
  const unconfigured = await forwardPublicApi(new Request("https://nidus.sh/api/v1/assets"), {
    siteUrl: undefined,
    getProof: async () => "proof",
  });
  assert.equal(unconfigured.status, 503);

  const oversized = await forwardPublicApi(
    new Request("https://nidus.sh/api/v1/assets", {
      method: "POST",
      body: "x".repeat(50_001),
    }),
    { siteUrl: "https://example.convex.site", getProof: async () => "proof" },
  );
  assert.equal(oversized.status, 413);

  const networkBatchOk = await forwardPublicApi(
    new Request("https://nidus.sh/api/v1/discovery/network", {
      method: "POST",
      headers: { authorization: "Bearer nscan_demo" },
      body: "x".repeat(80_000),
    }),
    {
      siteUrl: "https://example.convex.site",
      getProof: async () => "proof",
      fetchImpl: (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch,
    },
  );
  assert.equal(networkBatchOk.status, 200);

  const networkBatchTooBig = await forwardPublicApi(
    new Request("https://nidus.sh/api/v1/discovery/network", {
      method: "POST",
      body: "x".repeat(256_001),
    }),
    { siteUrl: "https://example.convex.site", getProof: async () => "proof" },
  );
  assert.equal(networkBatchTooBig.status, 413);
});

test("forwardPublicApi strips cookies, attaches proof + IP + authorization, and sets no-store/noindex", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const response = await forwardPublicApi(
    new Request("https://acme.nidus.sh/api/v1/assets?limit=10", {
      method: "POST",
      headers: {
        authorization: "Bearer nidus_live_key",
        cookie: "better-auth.session_token=secret",
        "cf-connecting-ip": "203.0.113.5",
      },
      body: JSON.stringify({ name: "MacBook" }),
    }),
    {
      siteUrl: "https://example.convex.site/",
      getProof: async () => "proof-123",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        seenUrl = String(url);
        seenInit = init;
        return new Response(JSON.stringify({ ok: true }), { status: 201 });
      }) as typeof fetch,
    },
  );

  assert.equal(seenUrl, "https://example.convex.site/api/v1/assets?limit=10");
  const headers = seenInit?.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer nidus_live_key");
  assert.equal(headers[WORKER_PROOF_HEADER], "proof-123");
  assert.equal(headers[WORKER_CLIENT_IP_HEADER], "203.0.113.5");
  assert.equal("cookie" in headers, false);
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-robots-tag"), "noindex");
});

test("forwardScim forwards x-forwarded-host, handles 204 empty responses, and enforces 100 KB limit", async () => {
  const tooBig = await forwardScim(
    new Request("https://acme.nidus.sh/scim/v2/Users", {
      method: "POST",
      body: "a".repeat(100_001),
    }),
    { siteUrl: "https://example.convex.site", getProof: async () => "proof" },
  );
  assert.equal(tooBig.status, 413);

  let seenHeaders: Record<string, string> = {};
  const del = await forwardScim(
    new Request("https://acme.nidus.sh/scim/v2/Users/u1", {
      method: "DELETE",
      headers: { authorization: "Bearer scim-token", cookie: "should-not-forward=1" },
    }),
    {
      siteUrl: "https://example.convex.site",
      getProof: async () => "scim-proof",
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        seenHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(null, { status: 204 });
      }) as typeof fetch,
    },
  );

  assert.equal(seenHeaders["x-forwarded-host"], "acme.nidus.sh");
  assert.equal(seenHeaders[WORKER_PROOF_HEADER], "scim-proof");
  assert.equal(seenHeaders.authorization, "Bearer scim-token");
  assert.equal("cookie" in seenHeaders, false);
  assert.equal(del.status, 204);
  assert.equal(await del.text(), "");
  assert.equal(del.headers.get("content-type"), "application/scim+json; charset=utf-8");
});

test("forwardMcp handles CORS preflight, enforces 100 KB cap, strips cookies, and forwards MCP headers", async () => {
  const preflight = await forwardMcp(new Request("https://acme.nidus.sh/api/mcp", { method: "OPTIONS" }), {
    siteUrl: undefined,
    getProof: async () => null,
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

  const oversized = await forwardMcp(
    new Request("https://acme.nidus.sh/api/mcp", { method: "POST", body: "x".repeat(100_001) }),
    { siteUrl: "https://example.convex.site", getProof: async () => "proof" },
  );
  assert.equal(oversized.status, 413);

  let seenUrl = "";
  let seenHeaders: Record<string, string> = {};
  const ok = await forwardMcp(
    new Request("https://acme.nidus.sh/api/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer nds_test",
        cookie: "better-auth.session_token=secret",
        "mcp-protocol-version": "2025-06-18",
        "mcp-session-id": "sess-req-42",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    }),
    {
      siteUrl: "https://example.convex.site/",
      getProof: async () => "mcp-proof",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        seenUrl = String(url);
        seenHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response("event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n\n", {
          status: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "mcp-protocol-version": "2025-06-18",
            "mcp-session-id": "sess-res-99",
          },
        });
      }) as typeof fetch,
    },
  );
  assert.equal(seenUrl, "https://example.convex.site/api/mcp");
  assert.equal(seenHeaders.authorization, "Bearer nds_test");
  assert.equal(seenHeaders["mcp-protocol-version"], "2025-06-18");
  assert.equal(seenHeaders["mcp-session-id"], "sess-req-42");
  assert.equal(seenHeaders[WORKER_PROOF_HEADER], "mcp-proof");
  assert.equal("cookie" in seenHeaders, false);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("mcp-protocol-version"), "2025-06-18");
  assert.equal(ok.headers.get("mcp-session-id"), "sess-res-99");
  assert.equal(ok.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.equal(ok.headers.get("access-control-allow-origin"), "*");
  assert.equal(ok.headers.get("cache-control"), "no-store");

  // On 401, forwardMcp rewrites WWW-Authenticate to the Worker's public origin
  // even if Convex returned its own *.convex.site origin.
  const unauth = await forwardMcp(
    new Request("https://nidus.sh/api/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    }),
    {
      siteUrl: "https://example.convex.site",
      getProof: async () => "mcp-proof",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: "Auth required" } }), {
          status: 401,
          headers: {
            "www-authenticate": 'Bearer resource_metadata="https://example.convex.site/.well-known/oauth-protected-resource"',
          },
        })) as typeof fetch,
    },
  );
  assert.equal(unauth.status, 401);
  assert.equal(
    unauth.headers.get("www-authenticate"),
    'Bearer resource_metadata="https://nidus.sh/.well-known/oauth-protected-resource"',
  );
});

test("OAuth metadata helpers and forwardOAuth preserve form-urlencoded bodies and CORS", async () => {
  const prm = oauthProtectedResourceMetadata("https://acme.nidus.sh/");
  assert.equal(prm.resource, "https://acme.nidus.sh/api/mcp");
  assert.deepEqual(prm.authorization_servers, ["https://acme.nidus.sh"]);

  const asm = oauthAuthorizationServerMetadata("https://acme.nidus.sh");
  assert.equal(asm.authorization_endpoint, "https://acme.nidus.sh/oauth/authorize");
  assert.equal(asm.token_endpoint, "https://acme.nidus.sh/oauth/token");
  assert.equal(asm.registration_endpoint, "https://acme.nidus.sh/oauth/register");
  assert.equal(asm.client_id_metadata_document_supported, true);
  assert.deepEqual(asm.code_challenge_methods_supported, ["S256"]);

  let seenContentType = "";
  let seenAuth = "";
  let seenBody = "";
  const tokenRes = await forwardOAuth(
    new Request("https://acme.nidus.sh/oauth/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: "Basic bmRjXzE6",
        cookie: "secret=1",
      },
      body: "grant_type=authorization_code&code=abc",
    }),
    {
      siteUrl: "https://example.convex.site",
      getProof: async () => "oauth-proof",
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seenContentType = headers["content-type"] ?? "";
        seenAuth = headers.authorization ?? "";
        seenBody = String(init?.body ?? "");
        assert.equal("cookie" in headers, false);
        assert.equal(headers[WORKER_PROOF_HEADER], "oauth-proof");
        return new Response(JSON.stringify({ access_token: "ndo_1" }), { status: 200 });
      }) as typeof fetch,
    },
  );
  assert.equal(seenContentType, "application/x-www-form-urlencoded");
  assert.equal(seenAuth, "Basic bmRjXzE6");
  assert.equal(seenBody, "grant_type=authorization_code&code=abc");
  assert.equal(tokenRes.status, 200);
  assert.equal(tokenRes.headers.get("cache-control"), "no-store");
  assert.equal(tokenRes.headers.get("access-control-allow-origin"), "*");
});

test("openaiAppsChallengeResponse returns plain text token when set and 404 when unset", async () => {
  const missing = openaiAppsChallengeResponse(undefined);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("content-type"), "text/plain; charset=utf-8");

  const ok = openaiAppsChallengeResponse("  verify-token-123  \n");
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(ok.headers.get("cache-control"), "no-store");
  assert.equal(await ok.text(), "verify-token-123");
});
