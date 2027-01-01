import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { type Backend, ssoOrigin, usesUniversalLinkCallback } from "./backend";
import { isCancelled } from "./safety";

/**
 * Better Auth on the Convex site (`https://<deployment>.convex.site/api/auth`).
 * No cookies: the session token comes back in the `set-auth-token` header
 * (bearer plugin) and goes out as `Authorization: Bearer`. The company is
 * picked with the same `x-itam-company` header the web sends.
 */
export class NidusError extends Error {
  code?: string;
  status?: number;
  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const NETWORK_ERROR = "Could not reach Nidus. Check your connection and try again.";

type SendOptions = {
  method?: "GET" | "POST";
  slug?: string;
  bearer?: string;
  json?: unknown;
};

async function send(backend: Backend, path: string, options: SendOptions = {}) {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.slug) headers["x-itam-company"] = options.slug;
  if (options.bearer) headers.authorization = `Bearer ${options.bearer}`;
  if (options.json !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(`${backend.siteUrl}/api/auth/${path}`, {
      method: options.method ?? "POST",
      headers,
      body: options.json === undefined ? undefined : JSON.stringify(options.json),
      credentials: "omit",
    });
  } catch (error) {
    // Called off on purpose: pass it on as is, so it isn't shown as "Could not reach Nidus".
    if (isCancelled(error)) throw error;
    throw new NidusError(NETWORK_ERROR);
  }
  const text = await response.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = {};
  }
  const data: Record<string, unknown> =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  if (!response.ok) {
    if (response.status === 401 && typeof data.message !== "string") {
      throw new NidusError("Your session ended. Sign in again.", "UNAUTHORIZED", 401);
    }
    throw new NidusError(
      typeof data.message === "string" ? data.message : `Something went wrong (${response.status}).`,
      typeof data.code === "string" ? data.code : undefined,
      response.status,
    );
  }
  return { data, raw: parsed, token: response.headers.get("set-auth-token") };
}

export type PasswordSignIn = { kind: "signedIn"; token: string } | { kind: "secondFactorRequired" };

export async function signInWithPassword(
  backend: Backend,
  input: { slug: string; email: string; password: string; code?: string },
): Promise<PasswordSignIn> {
  const body: Record<string, string> = { email: input.email, password: input.password };
  if (input.code) body.code = input.code;
  const { data, token } = await send(backend, "company/sign-in", { slug: input.slug, json: body });
  if (data.secondFactorRequired === true) return { kind: "secondFactorRequired" };
  if (!token) throw new NidusError("Sign-in failed. Check the company, email and password.");
  return { kind: "signedIn", token };
}

/** Returns the rotated session token for this device. */
export async function changePassword(backend: Backend, session: string, current: string, next: string) {
  const { token } = await send(backend, "company/change-password", {
    bearer: session,
    json: { currentPassword: current, newPassword: next },
  });
  return token;
}

/** Signs in as the shared demo user (`lib/demoSignInPlugin.ts`). */
export async function signInDemo(backend: Backend) {
  const { token } = await send(backend, "demo/sign-in", { json: {} });
  if (!token) throw new NidusError("The demo could not open. Try again in a minute.");
  return token;
}

/** Emails the owner a confirmation link (#99). Nothing is created until it is opened. */
export async function requestSignup(
  backend: Backend,
  input: { name: string; slug: string; ownerName: string; email: string; password: string; client: "ios" | "android" },
) {
  await send(backend, "signup/request", { json: { ...input, plan: { kind: "trial" } } });
}

export type SignupConfirmation =
  | { kind: "signedIn"; token: string; slug: string }
  | { kind: "alreadyConfirmed"; slug?: string };

export async function confirmSignup(backend: Backend, token: string): Promise<SignupConfirmation> {
  const { data, token: session } = await send(backend, "signup/confirm", { json: { token } });
  const slug = typeof data.slug === "string" ? data.slug : undefined;
  if (data.ok === true && slug && session) return { kind: "signedIn", token: session, slug };
  return { kind: "alreadyConfirmed", slug };
}

// Microsoft: PKCE handoff (`packages/convex/convex/lib/mobileAuthPlugin.ts`).

function base64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Fails loudly: there is no fallback to a weaker random source. */
export async function createPkce() {
  let bytes: Uint8Array;
  try {
    bytes = Crypto.getRandomBytes(32);
  } catch {
    throw new NidusError("This device could not start a secure sign-in. Try again.");
  }
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) {
    throw new NidusError("This device could not start a secure sign-in. Try again.");
  }
  const verifier = base64Url(bytes);
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

export function microsoftStartUrl(backend: Backend, slug: string, challenge: string) {
  const params = new URLSearchParams({ company: slug, challenge });
  if (usesUniversalLinkCallback(backend)) params.set("callback", "https");
  return `${ssoOrigin(backend, slug)}/api/auth/mobile/sso/start?${params.toString()}`;
}

export function microsoftCallbackUrl(backend: Backend) {
  return usesUniversalLinkCallback(backend) ? "https://nidus.sh/mobile/sso/callback" : "nidus://sso";
}

const PENDING_SSO_KEY = "nidus.pendingSso";
const PENDING_SSO_KEYCHAIN: SecureStore.SecureStoreOptions = {
  keychainService: "sh.nidus.app.session",
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};
const PENDING_SSO_TTL_MS = 10 * 60 * 1000;

export type PendingSso = {
  verifier: string;
  backendId: Backend["id"];
  callbackUrl: string;
  startedAt: number;
};

let pendingSsoMemory: PendingSso | null = null;

/** Saves the in-flight PKCE verifier so Android sign-in survives MFA app switches and process restarts. */
export async function savePendingSso(pending: PendingSso) {
  pendingSsoMemory = pending;
  await SecureStore.setItemAsync(PENDING_SSO_KEY, JSON.stringify(pending), PENDING_SSO_KEYCHAIN).catch(() => undefined);
}

/** Reads and clears the in-flight PKCE verifier (single use, 10-minute window). */
export async function consumePendingSso(): Promise<PendingSso | null> {
  let pending = pendingSsoMemory;
  pendingSsoMemory = null;
  const raw = await SecureStore.getItemAsync(PENDING_SSO_KEY, PENDING_SSO_KEYCHAIN).catch(() => null);
  await SecureStore.deleteItemAsync(PENDING_SSO_KEY, PENDING_SSO_KEYCHAIN).catch(() => undefined);
  if (!pending && raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<PendingSso>;
      if (
        typeof parsed.verifier === "string" &&
        (parsed.backendId === "production" || parsed.backendId === "development") &&
        typeof parsed.callbackUrl === "string" &&
        typeof parsed.startedAt === "number"
      ) {
        pending = {
          verifier: parsed.verifier,
          backendId: parsed.backendId,
          callbackUrl: parsed.callbackUrl,
          startedAt: parsed.startedAt,
        };
      }
    } catch {
      pending = null;
    }
  }
  if (!pending || Date.now() - pending.startedAt > PENDING_SSO_TTL_MS) return null;
  return pending;
}

export async function clearPendingSso() {
  pendingSsoMemory = null;
  await SecureStore.deleteItemAsync(PENDING_SSO_KEY, PENDING_SSO_KEYCHAIN).catch(() => undefined);
}

export async function exchangeMicrosoftCode(backend: Backend, code: string, verifier: string) {
  const { data } = await send(backend, "mobile/sso/exchange", { json: { code, verifier } });
  if (typeof data.token !== "string" || !data.token) {
    throw new NidusError("Microsoft sign-in did not complete. Try again.");
  }
  return data.token;
}

const MICROSOFT_MESSAGES: Record<string, string> = {
  access_denied: "Microsoft sign-in was cancelled.",
  not_member: "Your Microsoft account is not a member of this company.",
  sso_not_configured: "This company has not finished setting up Microsoft sign-in.",
};

export function microsoftMessage(code: string) {
  return MICROSOFT_MESSAGES[code] ?? `Microsoft sign-in failed (${code}).`;
}

// Session.

/** A short-lived Convex JWT for this session (`@convex-dev/better-auth`). */
export async function convexToken(backend: Backend, session: string) {
  const { data } = await send(backend, "convex/token", { method: "GET", bearer: session });
  if (typeof data.token !== "string" || !data.token) {
    throw new NidusError("Your session ended. Sign in again.", "UNAUTHORIZED", 401);
  }
  return data.token;
}

export async function signOut(backend: Backend, session: string) {
  await send(backend, "sign-out", { bearer: session, json: {} }).catch(() => undefined);
}

/** A signed-in POST to a Better Auth plugin endpoint (owner recovery, passkeys). */
export async function authPost(backend: Backend, path: string, session: string, json: unknown, slug?: string) {
  return (await send(backend, path, { bearer: session, json, slug })).data;
}

/** Requests a password reset email for a company password account. Always succeeds to avoid account enumeration. */
export async function requestPasswordReset(backend: Backend, slug: string, email: string) {
  await send(backend, "company/password-reset/request", {
    slug,
    json: { email: email.trim().toLowerCase() },
  });
}

/** Completes a password reset or invite link for a company user. */
export async function completePasswordReset(
  backend: Backend,
  slug: string,
  token: string,
  password: string,
): Promise<{ ok: boolean; purpose?: string | null }> {
  const { data } = await send(backend, "company/password-reset/complete", {
    slug,
    json: { token: token.trim(), password },
  });
  return {
    ok: data.ok === true,
    purpose: typeof data.purpose === "string" ? data.purpose : null,
  };
}

/** Break-glass Owner Recovery sign-in (email + recovery password + 6-digit authenticator code). */
export async function signInOwnerRecovery(
  backend: Backend,
  input: { slug: string; email: string; password: string; code: string },
): Promise<string> {
  const { token } = await send(backend, "owner-recovery/sign-in", {
    slug: input.slug,
    json: {
      email: input.email.trim(),
      password: input.password,
      code: input.code.trim(),
    },
  });
  if (!token) {
    throw new NidusError("Recovery sign-in failed. Check the email, recovery password, and 6-digit code.");
  }
  return token;
}

export type ActiveSessionRow = {
  id: string;
  token: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
};

function parseSessionMs(val: unknown): number {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const ms = Date.parse(val);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

/** Lists active Better Auth sessions for the signed-in user. */
export async function listSessions(backend: Backend, session: string): Promise<ActiveSessionRow[]> {
  const { raw } = await send(backend, "list-sessions", { method: "GET", bearer: session });
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { sessions?: unknown }).sessions)
      ? ((raw as { sessions: unknown[] }).sessions)
      : [];
  const now = Date.now();
  const out: ActiveSessionRow[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id : "";
    const tok = typeof r.token === "string" ? r.token : "";
    const expiresAt = parseSessionMs(r.expiresAt);
    if (!id || !tok || (expiresAt > 0 && expiresAt <= now)) continue;
    out.push({
      id,
      token: tok,
      userAgent: typeof r.userAgent === "string" ? r.userAgent : null,
      ipAddress: typeof r.ipAddress === "string" ? r.ipAddress : null,
      createdAt: parseSessionMs(r.createdAt),
      updatedAt: parseSessionMs(r.updatedAt),
      expiresAt,
    });
  }
  return out;
}

/** Revokes a single Better Auth session by its session token. */
export async function revokeSession(backend: Backend, session: string, targetToken: string) {
  await send(backend, "revoke-session", {
    bearer: session,
    json: { token: targetToken },
  });
}

/** Human-readable device label from a session's user-agent string. */
export function describeSessionAgent(ua: string | null): string {
  if (!ua) return "Device or browser";
  if (/Nidus Mobile|Expo|CFNetwork|okhttp/i.test(ua)) {
    if (/Android/i.test(ua)) return "Nidus on Android";
    if (/iPad/i.test(ua)) return "Nidus on iPad";
    return "Nidus on iPhone / iOS";
  }
  const os = /iPhone/i.test(ua)
    ? "iPhone"
    : /iPad/i.test(ua)
      ? "iPad"
      : /Android/i.test(ua)
        ? "Android"
        : /Mac OS X|Macintosh/i.test(ua)
          ? "Mac"
          : /Windows/i.test(ua)
            ? "Windows"
            : /Linux/i.test(ua)
              ? "Linux"
              : "Browser";
  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /Chrome\//i.test(ua)
      ? "Chrome"
      : /Firefox\//i.test(ua)
        ? "Firefox"
        : /Safari\//i.test(ua)
          ? "Safari"
          : null;
  return browser ? `${browser} on ${os}` : os;
}
