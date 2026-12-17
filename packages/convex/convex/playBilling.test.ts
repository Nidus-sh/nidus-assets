/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import {
  billingStatusFromPlay,
  bytesToBase64Url,
  decodePlayNotification,
  playProductId,
  playProductPlan,
  playSubscriptionIsLive,
  readPlaySubscription,
} from "@itam/shared";
import { internal } from "./_generated/api";
import { fcmPayload } from "./lib/fcm";
import {
  GOOGLE_OAUTH_JWKS_URL,
  playPubSubAuthConfig,
  resetPlayPubSubJwksCache,
  verifyPlayPubSubJwt,
} from "./lib/playBilling";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./entra.ts",
]);

async function createTestRsaKey(kid = "test-kid-1") {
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
  const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
  return {
    privateKey: keyPair.privateKey,
    jwk: {
      kty: publicJwk.kty,
      n: publicJwk.n,
      e: publicJwk.e,
      kid,
      alg: "RS256",
      use: "sig",
    },
  };
}

async function signJwt(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const encode = (value: unknown) => bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)));
  const signingInput = `${encode(header)}.${encode(payload)}`;
  const signature = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(signingInput)),
  );
  return `${signingInput}.${bytesToBase64Url(signature)}`;
}

const TEST_SA_EMAIL = "play-pubsub@nidus-prod.iam.gserviceaccount.com";
const TEST_AUDIENCE = "https://test.convex.site/play/notifications";
const DUMMY_PLAY_PEM = "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----";

afterEach(() => {
  vi.unstubAllGlobals();
  resetPlayPubSubJwksCache();
  delete process.env.GOOGLE_PLAY_CLIENT_EMAIL;
  delete process.env.GOOGLE_PLAY_PRIVATE_KEY;
  delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  delete process.env.GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL;
  delete process.env.GOOGLE_PLAY_PUBSUB_AUDIENCE;
});

describe("playBilling helpers", () => {
  it("maps Google Play subscription IDs to Nidus plans", () => {
    expect(playProductPlan(playProductId("starter", "month"))).toEqual({ plan: "starter", interval: "month" });
    expect(playProductPlan("sh.nidus.app.plan.team.year")).toEqual({ plan: "team", interval: "year" });
    expect(playProductPlan("plan_business_month")).toEqual({ plan: "business", interval: "month" });
    expect(playProductPlan("plan.enterprise.year")).toBeNull();
    expect(playProductPlan("other.product")).toBeNull();
  });

  it("maps Google Play states to live/billing status", () => {
    expect(playSubscriptionIsLive("SUBSCRIPTION_STATE_ACTIVE")).toBe(true);
    expect(playSubscriptionIsLive("SUBSCRIPTION_STATE_IN_GRACE_PERIOD")).toBe(true);
    expect(playSubscriptionIsLive("SUBSCRIPTION_STATE_ON_HOLD")).toBe(true);
    expect(playSubscriptionIsLive("SUBSCRIPTION_STATE_EXPIRED")).toBe(false);
    expect(billingStatusFromPlay("SUBSCRIPTION_STATE_ACTIVE")).toBe("active");
    expect(billingStatusFromPlay("SUBSCRIPTION_STATE_IN_GRACE_PERIOD")).toBe("past_due");
    expect(billingStatusFromPlay("SUBSCRIPTION_STATE_CANCELED")).toBe("canceled");
  });

  it("reads subscriptionsv2 snapshot and decodes RTDN base64 Pub/Sub payload", () => {
    const snapshot = readPlaySubscription(
      {
        subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
        acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",
        externalAccountIdentifiers: { obfuscatedExternalAccountId: "ABCDEF-1234" },
        lineItems: [
          {
            productId: "plan.starter.year",
            expiryTime: "2027-11-27T00:00:00Z",
            autoRenewingPlan: { autoRenewEnabled: true },
          },
        ],
      },
      "tok_1234567890",
    );
    expect(snapshot).toEqual({
      purchaseToken: "tok_1234567890",
      productId: "plan.starter.year",
      subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
      accountToken: "abcdef-1234",
      expiresAt: Date.parse("2027-11-27T00:00:00Z"),
      autoRenew: true,
      acknowledged: true,
    });

    const rtdn = JSON.stringify({
      message: {
        data: btoa(JSON.stringify({ subscriptionNotification: { purchaseToken: "tok_1234567890", subscriptionId: "plan.starter.year" } })),
      },
    });
    expect(decodePlayNotification(rtdn)).toEqual({ purchaseToken: "tok_1234567890", subscriptionId: "plan.starter.year" });
  });

  it("builds FCM HTTP v1 payload with href and alerts channel", () => {
    const parsed = JSON.parse(
      fcmPayload("fcm-token-123", {
        title: "Low stock",
        body: "USB-C docks are below reorder point.",
        href: "/inventory/abc",
        notificationId: "n1",
      }),
    );
    expect(parsed.message.token).toBe("fcm-token-123");
    expect(parsed.message.data).toEqual({ notificationId: "n1", href: "/inventory/abc" });
    expect(parsed.message.android.notification.channel_id).toBe("alerts");
  });
});

describe("Google Play Pub/Sub OIDC webhook auth", () => {
  it("requires service account email and audience (fails closed when missing)", () => {
    delete process.env.GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL;
    delete process.env.GOOGLE_PLAY_PUBSUB_AUDIENCE;
    process.env.CONVEX_SITE_URL = "https://test.convex.site";
    expect(playPubSubAuthConfig()).toBeNull();

    process.env.GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL = "Play-PubSub@Nidus-Prod.iam.gserviceaccount.com";
    expect(playPubSubAuthConfig()).toEqual({
      audience: "https://test.convex.site/play/notifications",
      serviceAccountEmail: TEST_SA_EMAIL,
    });

    process.env.GOOGLE_PLAY_PUBSUB_AUDIENCE = "https://custom.example.com/play/notifications";
    expect(playPubSubAuthConfig()).toEqual({
      audience: "https://custom.example.com/play/notifications",
      serviceAccountEmail: TEST_SA_EMAIL,
    });
  });

  it("verifies valid RS256 OIDC JWTs and rejects invalid claims, signatures, or algorithms", async () => {
    const key1 = await createTestRsaKey("kid-1");
    const otherKey = await createTestRsaKey("kid-1");
    const now = 1_800_000_000;
    const basePayload = {
      iss: "https://accounts.google.com",
      aud: TEST_AUDIENCE,
      email: TEST_SA_EMAIL,
      email_verified: true,
      iat: now - 10,
      exp: now + 300,
    };

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === GOOGLE_OAUTH_JWKS_URL) {
        return new Response(JSON.stringify({ keys: [key1.jwk] }), {
          status: 200,
          headers: { "content-type": "application/json", "cache-control": "public, max-age=300" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const config = { audience: TEST_AUDIENCE, serviceAccountEmail: TEST_SA_EMAIL };

    // Valid token with https://accounts.google.com issuer
    const valid = await signJwt(key1.privateKey, { alg: "RS256", typ: "JWT", kid: "kid-1" }, basePayload);
    expect(await verifyPlayPubSubJwt(valid, config, now)).toBe(true);

    // Valid token with accounts.google.com issuer
    const validShortIss = await signJwt(
      key1.privateKey,
      { alg: "RS256", typ: "JWT", kid: "kid-1" },
      { ...basePayload, iss: "accounts.google.com" },
    );
    expect(await verifyPlayPubSubJwt(validShortIss, config, now)).toBe(true);

    // Wrong signing key (signature mismatch)
    const wrongSig = await signJwt(otherKey.privateKey, { alg: "RS256", typ: "JWT", kid: "kid-1" }, basePayload);
    expect(await verifyPlayPubSubJwt(wrongSig, config, now)).toBe(false);

    // Tampered payload
    const [h, , s] = valid.split(".");
    const tamperedPayload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ ...basePayload, sub: "tampered" })));
    expect(await verifyPlayPubSubJwt(`${h}.${tamperedPayload}.${s}`, config, now)).toBe(false);

    // Wrong issuer
    const wrongIss = await signJwt(
      key1.privateKey,
      { alg: "RS256", typ: "JWT", kid: "kid-1" },
      { ...basePayload, iss: "https://evil.example.com" },
    );
    expect(await verifyPlayPubSubJwt(wrongIss, config, now)).toBe(false);

    // Wrong audience
    const wrongAud = await signJwt(
      key1.privateKey,
      { alg: "RS256", typ: "JWT", kid: "kid-1" },
      { ...basePayload, aud: "https://other.convex.site/play/notifications" },
    );
    expect(await verifyPlayPubSubJwt(wrongAud, config, now)).toBe(false);

    // Wrong service account email
    const wrongEmail = await signJwt(
      key1.privateKey,
      { alg: "RS256", typ: "JWT", kid: "kid-1" },
      { ...basePayload, email: "other@evil.iam.gserviceaccount.com" },
    );
    expect(await verifyPlayPubSubJwt(wrongEmail, config, now)).toBe(false);

    // Unverified email
    const unverified = await signJwt(
      key1.privateKey,
      { alg: "RS256", typ: "JWT", kid: "kid-1" },
      { ...basePayload, email_verified: false },
    );
    expect(await verifyPlayPubSubJwt(unverified, config, now)).toBe(false);

    // Expired token
    const expired = await signJwt(
      key1.privateKey,
      { alg: "RS256", typ: "JWT", kid: "kid-1" },
      { ...basePayload, exp: now - 1 },
    );
    expect(await verifyPlayPubSubJwt(expired, config, now)).toBe(false);

    // Disallowed alg
    const noneAlg = await signJwt(key1.privateKey, { alg: "none", kid: "kid-1" }, basePayload);
    expect(await verifyPlayPubSubJwt(noneAlg, config, now)).toBe(false);

    // Unknown kid
    const unknownKid = await signJwt(key1.privateKey, { alg: "RS256", typ: "JWT", kid: "missing-kid" }, basePayload);
    expect(await verifyPlayPubSubJwt(unknownKid, config, now)).toBe(false);
  });

  it("refreshes JWKS cache once when encountering a rotated kid", async () => {
    const key1 = await createTestRsaKey("kid-1");
    const key2 = await createTestRsaKey("kid-2");
    const now = 1_800_000_000;
    const payload = {
      iss: "https://accounts.google.com",
      aud: TEST_AUDIENCE,
      email: TEST_SA_EMAIL,
      email_verified: true,
      iat: now - 10,
      exp: now + 300,
    };

    let fetchCount = 0;
    vi.stubGlobal("fetch", async () => {
      fetchCount += 1;
      const keys = fetchCount === 1 ? [key1.jwk] : [key1.jwk, key2.jwk];
      return new Response(JSON.stringify({ keys }), {
        status: 200,
        headers: { "content-type": "application/json", "cache-control": "public, max-age=300" },
      });
    });

    const config = { audience: TEST_AUDIENCE, serviceAccountEmail: TEST_SA_EMAIL };
    const token1 = await signJwt(key1.privateKey, { alg: "RS256", kid: "kid-1" }, payload);
    const token2 = await signJwt(key2.privateKey, { alg: "RS256", kid: "kid-2" }, payload);

    expect(await verifyPlayPubSubJwt(token1, config, now)).toBe(true);
    expect(fetchCount).toBe(1);
    expect(await verifyPlayPubSubJwt(token2, config, now)).toBe(true);
    expect(fetchCount).toBe(2);
  });

  it("receiveNotification fails closed without auth config, returns 401 on missing/invalid auth, and accepts valid auth", async () => {
    const t = convexTest(schema, modules);
    process.env.GOOGLE_PLAY_CLIENT_EMAIL = "play-api@nidus-prod.iam.gserviceaccount.com";
    process.env.GOOGLE_PLAY_PRIVATE_KEY = DUMMY_PLAY_PEM;
    process.env.CONVEX_SITE_URL = "https://test.convex.site";

    const rtdn = JSON.stringify({
      message: {
        data: btoa(JSON.stringify({ subscriptionNotification: { purchaseToken: "tok_1234567890", subscriptionId: "plan.starter.year" } })),
      },
    });

    // Without GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL -> fail closed with 503
    const unconfigured = await t.action(internal.playBilling.receiveNotification, { body: rtdn, bearerToken: null });
    expect(unconfigured.status).toBe(503);

    process.env.GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL = TEST_SA_EMAIL;
    process.env.GOOGLE_PLAY_PUBSUB_AUDIENCE = TEST_AUDIENCE;

    const key = await createTestRsaKey("kid-action");
    const calledUrls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calledUrls.push(url);
      if (url === GOOGLE_OAUTH_JWKS_URL) {
        return new Response(JSON.stringify({ keys: [key.jwk] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Should not have called Play API: ${url}`);
    });

    // Missing token -> 401 before touching body or calling Google Play
    const missing = await t.action(internal.playBilling.receiveNotification, { body: rtdn, bearerToken: null });
    expect(missing).toEqual({ status: 401, message: "unauthorized" });
    expect(calledUrls).toEqual([]);

    // Invalid token -> 401 before touching body or calling Google Play
    const invalid = await t.action(internal.playBilling.receiveNotification, { body: rtdn, bearerToken: "not.a.jwt" });
    expect(invalid).toEqual({ status: 401, message: "unauthorized" });
    expect(calledUrls).toEqual([]);

    // Valid token with non-subscription test notification -> 200 ignored
    const now = Math.floor(Date.now() / 1000);
    const validToken = await signJwt(
      key.privateKey,
      { alg: "RS256", typ: "JWT", kid: "kid-action" },
      {
        iss: "https://accounts.google.com",
        aud: TEST_AUDIENCE,
        email: TEST_SA_EMAIL,
        email_verified: true,
        iat: now - 5,
        exp: now + 300,
      },
    );
    const valid = await t.action(internal.playBilling.receiveNotification, {
      body: JSON.stringify({ message: { data: btoa(JSON.stringify({ testNotification: { version: "1.0" } })) } }),
      bearerToken: validToken,
    });
    expect(valid).toEqual({ status: 200, message: "ignored" });
    expect(calledUrls).toEqual([GOOGLE_OAUTH_JWKS_URL]);
  });
});
