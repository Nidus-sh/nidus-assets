import { base64UrlToBytes, readPlaySubscription, type PlaySubscriptionSnapshot } from "@itam/shared";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { googleServiceAccessToken } from "./fcm";
import { loadGlobalTenets } from "./tenets";
import { outboundFetch } from "./outbound";

/**
 * Google Play Developer API v3 client over fetch, mirroring `lib/appStore.ts`.
 *
 * Env (Convex only, never printed or committed):
 * - GOOGLE_PLAY_SERVICE_ACCOUNT_JSON (or GOOGLE_PLAY_CLIENT_EMAIL + GOOGLE_PLAY_PRIVATE_KEY)
 * - GOOGLE_PLAY_PACKAGE_NAME (defaults to `sh.nidus.app`)
 * - GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL (expected OIDC `email` claim from Cloud Pub/Sub push)
 * - GOOGLE_PLAY_PUBSUB_AUDIENCE (expected OIDC `aud` claim; defaults to `${CONVEX_SITE_URL}/play/notifications`)
 */
export type PlayBillingConfig = {
  packageName: string;
  clientEmail: string;
  privateKeyPem: string;
};

export type PlayPubSubAuthConfig = {
  audience: string;
  serviceAccountEmail: string;
};

export const GOOGLE_OAUTH_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_OIDC_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const CLOCK_SKEW_SECONDS = 60;
const JWKS_DEFAULT_TTL_MS = 5 * 60 * 1000;
const JWKS_MIN_TTL_MS = 60 * 1000;
const JWKS_MAX_TTL_MS = 60 * 60 * 1000;
const MAX_OIDC_TOKEN_LENGTH = 8_192;

export function playBillingConfig(): PlayBillingConfig | null {
  const packageName = process.env.GOOGLE_PLAY_PACKAGE_NAME?.trim() || "sh.nidus.app";
  const rawJson = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson?.startsWith("{")) {
    try {
      const parsed = JSON.parse(rawJson) as { client_email?: unknown; private_key?: unknown };
      const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
      const privateKeyPem = typeof parsed.private_key === "string" ? parsed.private_key.replace(/\\n/g, "\n").trim() : "";
      if (clientEmail.includes("@") && privateKeyPem.includes("BEGIN PRIVATE KEY")) {
        return { packageName, clientEmail, privateKeyPem };
      }
    } catch {
      return null;
    }
  }
  const clientEmail = process.env.GOOGLE_PLAY_CLIENT_EMAIL?.trim() ?? "";
  const privateKeyPem = (process.env.GOOGLE_PLAY_PRIVATE_KEY ?? "").replace(/\\n/g, "\n").trim();
  if (!clientEmail.includes("@") || !privateKeyPem.includes("BEGIN PRIVATE KEY")) {
    return null;
  }
  return { packageName, clientEmail, privateKeyPem };
}

/**
 * Expected Google Cloud Pub/Sub push OIDC identity and audience for `/play/notifications`.
 * Returns `null` unless a service account email and audience are configured so callers fail closed.
 */
export function playPubSubAuthConfig(): PlayPubSubAuthConfig | null {
  const serviceAccountEmail = process.env.GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL?.trim().toLowerCase() ?? "";
  if (!serviceAccountEmail || !serviceAccountEmail.includes("@")) return null;
  const explicitAudience = process.env.GOOGLE_PLAY_PUBSUB_AUDIENCE?.trim() ?? "";
  const siteUrl = process.env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "") ?? "";
  const audience = explicitAudience || (siteUrl ? `${siteUrl}/play/notifications` : "");
  if (!audience) return null;
  return { audience, serviceAccountEmail };
}

type GoogleRsaJwk = {
  kid?: unknown;
  kty?: unknown;
  alg?: unknown;
  use?: unknown;
  n?: unknown;
  e?: unknown;
};

let jwksCache: { keys: GoogleRsaJwk[]; expiresAt: number } | null = null;

/** Clears the cached Google JWKS keys (for tests). */
export function resetPlayPubSubJwksCache() {
  jwksCache = null;
}

function jwksTtlMs(cacheControl: string | null): number {
  const match = cacheControl ? /max-age=(\d+)/i.exec(cacheControl) : null;
  if (!match) return JWKS_DEFAULT_TTL_MS;
  const ms = Number(match[1]) * 1000;
  if (!Number.isFinite(ms)) return JWKS_DEFAULT_TTL_MS;
  return Math.max(JWKS_MIN_TTL_MS, Math.min(JWKS_MAX_TTL_MS, ms));
}

async function loadGoogleJwks(nowMs: number, forceRefresh: boolean): Promise<GoogleRsaJwk[] | null> {
  if (!forceRefresh && jwksCache && nowMs < jwksCache.expiresAt) {
    return jwksCache.keys;
  }
  try {
    const response = await outboundFetch(GOOGLE_OAUTH_JWKS_URL, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const json = (await response.json().catch(() => null)) as { keys?: unknown } | null;
    if (!Array.isArray(json?.keys)) return null;
    const keys = json.keys.filter((item): item is GoogleRsaJwk => Boolean(item && typeof item === "object"));
    jwksCache = { keys, expiresAt: nowMs + jwksTtlMs(response.headers.get("cache-control")) };
    return keys;
  } catch {
    return null;
  }
}

function findRsaJwk(keys: readonly GoogleRsaJwk[], kid: string): { n: string; e: string } | null {
  for (const key of keys) {
    if (key.kid !== kid || key.kty !== "RSA") continue;
    if (key.alg !== undefined && key.alg !== "RS256") continue;
    if (key.use !== undefined && key.use !== "sig") continue;
    if (typeof key.n === "string" && typeof key.e === "string" && key.n && key.e) {
      return { n: key.n, e: key.e };
    }
  }
  return null;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const text = new TextDecoder().decode(base64UrlToBytes(segment));
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Verifies a Google Cloud Pub/Sub OIDC JWT (`Authorization: Bearer <token>`):
 * - RS256 with a `kid` matching a public RSA key in Google's JWKS
 * - `iss` is `https://accounts.google.com` or `accounts.google.com`
 * - `aud` matches the configured webhook URL
 * - `email` matches the configured Pub/Sub push service account and `email_verified === true`
 * - `exp` is in the future (and `iat`/`nbf`, if present, are not in the future beyond clock skew)
 * - Cryptographic RS256 signature verifies via WebCrypto
 */
export async function verifyPlayPubSubJwt(
  token: string,
  config: PlayPubSubAuthConfig,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (typeof token !== "string" || !token || token.length > MAX_OIDC_TOKEN_LENGTH) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return false;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodeBase64UrlJson(headerPart);
  const payload = decodeBase64UrlJson(payloadPart);
  if (!header || !payload) return false;
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid || header.kid.length > 200) return false;

  if (typeof payload.iss !== "string" || !GOOGLE_OIDC_ISSUERS.has(payload.iss)) return false;
  if (typeof payload.aud !== "string" || payload.aud !== config.audience) return false;
  if (typeof payload.email !== "string" || payload.email.trim().toLowerCase() !== config.serviceAccountEmail) return false;
  if (payload.email_verified !== true) return false;
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || nowSeconds >= payload.exp) return false;
  if (payload.iat !== undefined && (typeof payload.iat !== "number" || !Number.isFinite(payload.iat) || payload.iat > nowSeconds + CLOCK_SKEW_SECONDS)) {
    return false;
  }
  if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf) || payload.nbf > nowSeconds + CLOCK_SKEW_SECONDS)) {
    return false;
  }

  const nowMs = nowSeconds * 1000;
  const hadWarmCache = Boolean(jwksCache && nowMs < jwksCache.expiresAt);
  let keys = await loadGoogleJwks(nowMs, false);
  let jwk = keys ? findRsaJwk(keys, header.kid) : null;
  if (!jwk && hadWarmCache) {
    // Key rotation: retry once with a fresh JWKS fetch.
    keys = await loadGoogleJwks(nowMs, true);
    jwk = keys ? findRsaJwk(keys, header.kid) : null;
  }
  if (!jwk) return false;

  try {
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signature = base64UrlToBytes(signaturePart);
    const signingInput = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, signature as BufferSource, signingInput);
  } catch {
    return false;
  }
}

export async function playBillingSalesOpen(ctx: QueryCtx | MutationCtx) {
  if (!playBillingConfig()) return false;
  return (await loadGlobalTenets(ctx)).billing.appStoreEnabled;
}

export class PlayBillingError extends Error {
  constructor(readonly status: number, message?: string) {
    super(message ?? `Google Play answered ${status}.`);
    this.name = "PlayBillingError";
  }
}

const SCOPE = "https://www.googleapis.com/auth/androidpublisher";

export async function fetchPlaySubscription(
  config: PlayBillingConfig,
  purchaseToken: string,
): Promise<PlaySubscriptionSnapshot | null> {
  if (purchaseToken.length < 10 || purchaseToken.length > 500) return null;
  const token = await googleServiceAccessToken(
    config.clientEmail,
    config.privateKeyPem,
    SCOPE,
    Math.floor(Date.now() / 1000),
  );
  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(config.packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;
  const response = await outboundFetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (response.status === 404 || response.status === 410) return null;
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) throw new PlayBillingError(response.status);
  return readPlaySubscription(json, purchaseToken);
}

export async function acknowledgePlaySubscription(
  config: PlayBillingConfig,
  subscriptionId: string,
  purchaseToken: string,
): Promise<void> {
  const token = await googleServiceAccessToken(
    config.clientEmail,
    config.privateKeyPem,
    SCOPE,
    Math.floor(Date.now() / 1000),
  );
  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(config.packageName)}/purchases/subscriptions/${encodeURIComponent(subscriptionId)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`;
  await outboundFetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({}),
  }).catch(() => undefined);
}
