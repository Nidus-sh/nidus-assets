/// <reference types="vite/client" />
import betterAuthTest from "@convex-dev/better-auth/test";
import { bytesToBase64Url } from "@itam/shared";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { sidebarTokenFor } from "./lib/freshdeskAuth";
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

  test("multi-provider /ticketing/webhook and /ticketing/sidebar routes enforce token separation, tenant isolation, and legacy Freshdesk compatibility", async () => {
    const TENANT_A = "11111111-1111-4111-8111-111111111111";
    const TENANT_B = "22222222-2222-4222-8222-222222222222";
    const CLIENT_B = "33333333-3333-4333-8333-333333333333";
    const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    process.env.MICROSOFT_TENANT_ID = TENANT_A;
    process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
    process.env.ITAM_SIGNUP_ENABLED = "true";

    const t = bootHttp();
    await t.mutation(api.authz.ensureSystemRoles, {});
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-http-admin",
      entraObjectId: ADMIN_OID,
      entraTenantId: TENANT_A,
      displayName: "Ada Admin",
      email: "ada@acme.example",
      groupIds: [ADMIN_GROUP],
      source: "graph",
    });
    await t.mutation(internal.tenants.provision, {
      name: "Northwind",
      slug: "northwind",
      entraDirectoryId: TENANT_B,
      clientId: CLIENT_B,
      clientSecret: "northwind-secret",
    });

    const admin = t.withIdentity({ subject: "ba-http-admin" });
    const access = await admin.query(api.authz.getMyAccess, {});
    const slug = access.company!.slug;
    const cat = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    await admin.mutation(api.assets.create, {
      assetTag: "LAP-42",
      categoryId: cat.categoryId,
      name: "ThinkPad X1",
      condition: "good",
      status: "in_stock",
      serials: [],
      customFields: [],
    });

    const jiraWebhookSecret = "jira-webhook-secret-9999";
    const fdWebhookSecret = "freshdesk-webhook-secret-8888";
    await admin.mutation(api.support.saveProviderSettings, {
      provider: "jira_sm",
      enabled: true,
      fields: { siteUrl: "https://acme.atlassian.net", email: "it@acme.example", projectKey: "IT" },
      secrets: { apiToken: "jira-api-token-123456", webhookSecret: jiraWebhookSecret },
    });
    await admin.mutation(api.support.updateSettings, {
      enabled: true,
      domain: "acme.freshdesk.com",
      apiKey: "fd-api-key-12345678",
      webhookSecret: fdWebhookSecret,
    });

    const jiraSidebarToken = await sidebarTokenFor(jiraWebhookSecret, "jira_sm");
    const fdSidebarToken = await sidebarTokenFor(fdWebhookSecret, "freshdesk");

    // 1. Sidebar token MUST NOT work on the webhook endpoint.
    const wrongTokOnWebhook = await t.fetch(`/ticketing/webhook/jira_sm/${slug}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${jiraSidebarToken}` },
      body: JSON.stringify({ key: "IT-42", fields: { summary: "[LAP-42] Fan noise", status: { name: "Open" } } }),
    });
    expect(wrongTokOnWebhook.status).toBe(401);

    // 2. Raw webhook secret MUST NOT work on the sidebar endpoint.
    const wrongTokOnSidebar = await t.fetch(`/ticketing/sidebar/jira_sm/${slug}?assetTag=LAP-42`, {
      method: "GET",
      headers: { authorization: `Bearer ${jiraWebhookSecret}` },
    });
    expect(wrongTokOnSidebar.status).toBe(401);

    // 3. Cross-tenant slug rejects Tenant A's credentials (404 because northwind has no config).
    const crossTenant = await t.fetch("/ticketing/webhook/jira_sm/northwind", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${jiraWebhookSecret}` },
      body: JSON.stringify({ key: "IT-42", fields: { summary: "[LAP-42] Fan noise" } }),
    });
    expect(crossTenant.status).toBe(404);

    // 4. Valid Jira SM webhook ingests and auto-links [LAP-42].
    const okWebhook = await t.fetch(`/ticketing/webhook/jira_sm/${slug}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-itam-ticketing-token": jiraWebhookSecret },
      body: JSON.stringify({
        key: "IT-42",
        fields: {
          summary: "[LAP-42] Fan noise",
          status: { name: "Open" },
          created: new Date().toISOString(),
        },
      }),
    });
    expect(okWebhook.status).toBe(200);
    expect(await okWebhook.json()).toMatchObject({ provider: "jira_sm", inserted: 1, linked: 1, assetsCreated: 0 });

    // 5. Sidebar GET by ?assetTag= returns asset + multi-provider support history.
    const sidebarByAsset = await t.fetch(`/ticketing/sidebar/jira_sm/${slug}?assetTag=LAP-42`, {
      method: "GET",
      headers: { authorization: `Bearer ${jiraSidebarToken}` },
    });
    expect(sidebarByAsset.status).toBe(200);
    const byAssetJson = (await sidebarByAsset.json()) as {
      found: boolean;
      asset: { assetTag: string };
      supportHistory: Array<{ provider: string; externalTicketId: string }>;
    };
    expect(byAssetJson.found).toBe(true);
    expect(byAssetJson.asset.assetTag).toBe("LAP-42");
    expect(byAssetJson.supportHistory[0]).toMatchObject({ provider: "jira_sm", externalTicketId: "IT-42" });

    // 6. Sidebar GET by ?ticketId= normalizes lowercase + leading `#` (`#it-42` -> `IT-42`).
    const sidebarByTicket = await t.fetch(`/ticketing/sidebar/jira_sm/${slug}?ticketId=%23it-42`, {
      method: "GET",
      headers: { "x-itam-ticketing-token": jiraSidebarToken },
    });
    expect(sidebarByTicket.status).toBe(200);
    const byTicketJson = (await sidebarByTicket.json()) as {
      found: boolean;
      ticket: { provider: string; externalTicketId: string };
      linkedAssets: Array<{ assetTag: string }>;
    };
    expect(byTicketJson.found).toBe(true);
    expect(byTicketJson.ticket).toMatchObject({ provider: "jira_sm", externalTicketId: "IT-42" });
    expect(byTicketJson.linkedAssets.map((a) => a.assetTag)).toEqual(["LAP-42"]);

    // 7. Sidebar POST links a new Jira issue directly to LAP-42.
    const sidebarPost = await t.fetch(`/ticketing/sidebar/jira_sm/${slug}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${jiraSidebarToken}` },
      body: JSON.stringify({
        assetTag: "LAP-42",
        ticket: { key: "IT-43", fields: { summary: "Battery check", status: { name: "Open" } } },
      }),
    });
    expect(sidebarPost.status).toBe(200);
    expect(await sidebarPost.json()).toMatchObject({ found: true, linked: true, assetsCreated: 0 });

    // 8. Legacy /freshdesk/sidebar/<slug> keeps working with original `fds_` token.
    const legacySidebar = await t.fetch(`/freshdesk/sidebar/${slug}?assetTag=LAP-42`, {
      method: "GET",
      headers: { "x-itam-freshdesk-token": fdSidebarToken },
    });
    expect(legacySidebar.status).toBe(200);
    expect(await legacySidebar.json()).toMatchObject({ found: true, asset: { assetTag: "LAP-42" } });
  });
});
