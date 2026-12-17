/// <reference types="vite/client" />
import betterAuthTest from "@convex-dev/better-auth/test";
import { bytesToBase64Url } from "@itam/shared";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { GOOGLE_OAUTH_JWKS_URL, resetPlayPubSubJwksCache } from "./lib/playBilling";
import schema from "./schema";

const httpModules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./entra.ts",
]);

function bootHttp() {
  process.env.CONVEX_SITE_URL = "https://test.convex.site";
  process.env.SITE_URL = "http://127.0.0.1:43123";
  const t = convexTest(schema, httpModules);
  betterAuthTest.register(t);
  return t;
}

describe("HTTP routing (http.ts)", () => {
  test("redirects /.well-known/openid-configuration to Better Auth Convex OIDC metadata", async () => {
    const t = bootHttp();
    const response = await t.fetch("/.well-known/openid-configuration", { method: "GET" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://test.convex.site/api/auth/convex/.well-known/openid-configuration",
    );
  });

  test("rejects invalid tokens on GET and POST /email/unsubscribe with 400", async () => {
    const t = bootHttp();
    const getRes = await t.fetch("/email/unsubscribe?token=not-a-real-token", { method: "GET" });
    expect(getRes.status).toBe(400);
    expect(await getRes.text()).toMatch(/does not work/i);

    const postRes = await t.fetch("/email/unsubscribe?token=not-a-real-token", { method: "POST" });
    expect(postRes.status).toBe(400);
    expect(await postRes.text()).toMatch(/does not work/i);
  });

  test("rejects unauthenticated /api/v1/* and /scim/v2/* requests with 401", async () => {
    const t = bootHttp();
    const apiRes = await t.fetch("/api/v1/assets", { method: "GET" });
    expect(apiRes.status).toBe(401);

    const apiWriteRes = await t.fetch("/api/v1/assets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "MacBook" }),
    });
    expect(apiWriteRes.status).toBe(401);

    const scimRes = await t.fetch("/scim/v2/Users", { method: "GET" });
    expect(scimRes.status).toBe(401);
  });

  test("rejects unauthenticated /freshdesk/webhook and invalid /stripe/webhook signatures", async () => {
    const t = bootHttp();
    const freshdeskRes = await t.fetch("/freshdesk/webhook/unknown-company", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket_id: 1 }),
    });
    expect([401, 404]).toContain(freshdeskRes.status);

    const stripeRes = await t.fetch("/stripe/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(stripeRes.status).toBeGreaterThanOrEqual(400);
    expect(stripeRes.status).toBeLessThan(600);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetPlayPubSubJwksCache();
    delete process.env.GOOGLE_PLAY_CLIENT_EMAIL;
    delete process.env.GOOGLE_PLAY_PRIVATE_KEY;
    delete process.env.GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL;
    delete process.env.GOOGLE_PLAY_PUBSUB_AUDIENCE;
  });

  test("authenticates POST /play/notifications with Google Cloud Pub/Sub OIDC JWT", async () => {
    const t = bootHttp();
    const audience = "https://test.convex.site/play/notifications";
    const serviceAccountEmail = "play-pubsub@nidus-prod.iam.gserviceaccount.com";
    process.env.GOOGLE_PLAY_CLIENT_EMAIL = "play-api@nidus-prod.iam.gserviceaccount.com";
    process.env.GOOGLE_PLAY_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----";
    process.env.GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL = serviceAccountEmail;
    process.env.GOOGLE_PLAY_PUBSUB_AUDIENCE = audience;

    const keyPair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const jwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
    const fetchCalls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      fetchCalls.push(url);
      if (url === GOOGLE_OAUTH_JWKS_URL) {
        return new Response(
          JSON.stringify({ keys: [{ kty: jwk.kty, n: jwk.n, e: jwk.e, kid: "http-kid", alg: "RS256", use: "sig" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const payloadBody = JSON.stringify({
      message: { data: btoa(JSON.stringify({ testNotification: { version: "1.0" } })) },
    });

    // Missing Authorization header -> 401
    const missingAuth = await t.fetch("/play/notifications", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payloadBody,
    });
    expect(missingAuth.status).toBe(401);

    // Invalid bearer token -> 401
    const badAuth = await t.fetch("/play/notifications", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer invalid.token.here" },
      body: payloadBody,
    });
    expect(badAuth.status).toBe(401);
    expect(fetchCalls).toEqual([]);

    // Valid Pub/Sub OIDC bearer token -> 200
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: unknown) => bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)));
    const signingInput = `${encode({ alg: "RS256", typ: "JWT", kid: "http-kid" })}.${encode({
      iss: "https://accounts.google.com",
      aud: audience,
      email: serviceAccountEmail,
      email_verified: true,
      iat: now - 5,
      exp: now + 300,
    })}`;
    const sig = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(signingInput)),
    );
    const validJwt = `${signingInput}.${bytesToBase64Url(sig)}`;

    const validAuth = await t.fetch("/play/notifications", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${validJwt}` },
      body: payloadBody,
    });
    expect(validAuth.status).toBe(200);
    expect(await validAuth.json()).toEqual({ message: "ignored" });
    expect(fetchCalls).toEqual([GOOGLE_OAUTH_JWKS_URL]);
  });
});
