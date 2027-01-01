/**
 * OAuth 2.1 + PKCE + Dynamic Client Registration (RFC 7591 / RFC 9728) for
 * remote MCP clients (ChatGPT Apps / Connectors, Claude.ai, Cursor, etc.).
 *
 * Works seamlessly with Microsoft Entra SSO and password sign-in: users sign in
 * through Nidus's normal Better Auth flow, then approve access on `/oauth/authorize`.
 * Tokens are hashed at rest, rotated on refresh, and re-evaluated against live
 * Entra group roles, location scope, and account status on every MCP request.
 */
import {
  API_RATE_PER_MINUTE,
  API_SCOPES,
  bytesToBase64Url,
  sha256Hex,
  type ApiScope,
  type CompanyFeature,
  type Permission,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { grantsForUser, passwordChangeRequired, requireActor } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules } from "./lib/features";
import { loadLocationScope } from "./lib/locationScope";
import { publicHttpsOrigin } from "./lib/mdmSources";
import { outboundFetchWithin } from "./lib/outbound";
import { consumeRateLimits } from "./lib/rateLimit";

const CODE_TTL_MS = 10 * 60_000;
const ACCESS_TTL_MS = 60 * 60_000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
const LAST_USED_EVERY_MS = 60_000;
const CIMD_CACHE_TTL_MS = 15 * 60_000;
const CIMD_BODY_MAX = 32_000;
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

function randomToken(bytes: number) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

async function hashText(value: string) {
  return sha256Hex(new TextEncoder().encode(value));
}

async function pkceS256(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

export function isValidOAuthRedirectUri(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (url.protocol === "https:") return Boolean(publicHttpsOrigin(url.origin));
  if (url.protocol === "http:") {
    return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  }
  return false;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "localhost";
}

/**
 * Matches a requested redirect_uri against a client's registered redirect_uris.
 * Follows RFC 8252 §7.3 for native/desktop loopback clients: any ephemeral port
 * is allowed on http://127.0.0.1, http://[::1], or http://localhost when
 * protocol, hostname, pathname, and search match exactly.
 */
export function redirectUriMatches(registeredUris: readonly string[], requestedUri: string): boolean {
  if (!isValidOAuthRedirectUri(requestedUri)) return false;
  if (registeredUris.includes(requestedUri)) return true;
  let req: URL;
  try {
    req = new URL(requestedUri);
  } catch {
    return false;
  }
  if (req.protocol !== "http:" || !isLoopbackHost(req.hostname) || req.username || req.password || req.hash) {
    return false;
  }
  for (const candidate of registeredUris) {
    let reg: URL;
    try {
      reg = new URL(candidate);
    } catch {
      continue;
    }
    if (
      reg.protocol === "http:" &&
      reg.hostname === req.hostname &&
      reg.pathname === req.pathname &&
      reg.search === req.search &&
      !reg.username &&
      !reg.password &&
      !reg.hash
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Validates an OAuth Client ID Metadata Document (CIMD) URL per MCP / IETF draft:
 * HTTPS on a public DNS host, non-root path, no query/fragment/dot-segments.
 */
export function isCimdClientId(raw: string): boolean {
  if (!raw || raw !== raw.trim() || raw.length > 500) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (!publicHttpsOrigin(url.origin)) return false;
  if (url.hash || url.search) return false;
  if (!url.pathname || url.pathname === "/") return false;
  const segments = url.pathname.split("/");
  if (segments.some((s) => s === "." || s === "..")) return false;
  return true;
}

/** Parses and validates a fetched CIMD JSON metadata document. */
export function parseCimdDocument(
  clientId: string,
  raw: unknown,
):
  | { ok: true; clientName: string; redirectUris: string[]; clientUri?: string }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Client metadata document must be a JSON object." };
  }
  const doc = raw as Record<string, unknown>;
  if (doc.client_id !== clientId) {
    return { ok: false, error: "Client metadata client_id does not match the requested URL." };
  }
  const authMethod = typeof doc.token_endpoint_auth_method === "string" ? doc.token_endpoint_auth_method.trim() : "none";
  const supportedAuthMethods = Array.isArray(doc.token_endpoint_auth_methods_supported)
    ? doc.token_endpoint_auth_methods_supported.filter((m): m is string => typeof m === "string").map((m) => m.trim())
    : [];
  const supportsPublicPkce = authMethod === "none" || supportedAuthMethods.includes("none");
  if (!supportsPublicPkce) {
    return { ok: false, error: "Only public PKCE clients (token_endpoint_auth_method: none) are supported for CIMD." };
  }
  const rawUris = Array.isArray(doc.redirect_uris)
    ? doc.redirect_uris.filter((u): u is string => typeof u === "string").map((u) => u.trim()).filter(Boolean)
    : [];
  const redirectUris = [...new Set(rawUris)];
  if (redirectUris.length === 0 || redirectUris.length > 10 || !redirectUris.every(isValidOAuthRedirectUri)) {
    return { ok: false, error: "Client metadata must provide 1 to 10 valid redirect_uris." };
  }
  const hostFallback = new URL(clientId).hostname;
  const clientName =
    typeof doc.client_name === "string" && doc.client_name.trim()
      ? doc.client_name.trim().slice(0, 80)
      : hostFallback.slice(0, 80);
  const clientUri =
    typeof doc.client_uri === "string" &&
    doc.client_uri.trim().startsWith("https://") &&
    isValidOAuthRedirectUri(doc.client_uri)
      ? doc.client_uri.trim()
      : undefined;
  return { ok: true, clientName, redirectUris, ...(clientUri ? { clientUri } : {}) };
}

/** Which MCP API scopes a user's live permissions and company modules permit. */
export function scopesAllowedForUser(
  permissions: readonly Permission[],
  features: readonly CompanyFeature[],
): ApiScope[] {
  const hasPerm = (p: Permission) => permissions.includes(p);
  const hasFeat = (f: CompanyFeature) => features.includes(f);
  const out: ApiScope[] = [];
  if (hasPerm("assets.read")) out.push("assets.read");
  if (hasPerm("assets.write") || hasPerm("assets.assign")) out.push("assets.write");
  if (hasPerm("people.read")) out.push("people.read");
  if (hasPerm("inventory.read") && hasFeat("inventory")) out.push("inventory.read");
  if (hasPerm("inventory.write") && hasFeat("inventory")) out.push("inventory.write");
  if (hasPerm("projects.read") && hasFeat("projects")) out.push("projects.read");
  if (hasPerm("projects.write") && hasFeat("projects")) out.push("projects.write");
  if (hasPerm("assets.read") && hasFeat("maintenance")) out.push("maintenance.read");
  if (hasPerm("assets.write") && hasFeat("maintenance")) out.push("maintenance.write");
  if (hasPerm("assets.read") && hasFeat("licenses")) out.push("licenses.read");
  if (hasPerm("assets.write") && hasFeat("licenses")) out.push("licenses.write");
  if (hasPerm("assets.read") && hasFeat("contracts")) out.push("contracts.read");
  if (hasPerm("assets.write") && hasFeat("contracts")) out.push("contracts.write");
  if (hasPerm("assets.read") && hasFeat("loaners")) out.push("loaners.read");
  return out;
}

function parseScopeString(raw: string | undefined): ApiScope[] {
  if (!raw?.trim()) return [];
  const valid = new Set<string>(API_SCOPES);
  const out: ApiScope[] = [];
  for (const part of raw.trim().split(/\s+/)) {
    if (valid.has(part) && !out.includes(part as ApiScope)) out.push(part as ApiScope);
  }
  return out;
}

/* --------------------- Dynamic Client Registration --------------------- */

export const registerClient = internalMutation({
  args: {
    clientName: v.optional(v.string()),
    redirectUris: v.array(v.string()),
    clientUri: v.optional(v.string()),
    rateKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const rate = await consumeRateLimits(
      ctx,
      [{ key: `mcp-dcr:${args.rateKey ?? "global"}`, windowMs: 60 * 60_000, max: 30, message: "Too many client registrations. Try again later." }],
      1,
    );
    if (!rate.ok) return { ok: false as const, status: 429, error: "temporarily_unavailable", description: rate.message };

    const uris = [...new Set(args.redirectUris.map((u) => u.trim()).filter(Boolean))];
    if (uris.length === 0 || uris.length > 10 || !uris.every(isValidOAuthRedirectUri)) {
      return {
        ok: false as const,
        status: 400,
        error: "invalid_redirect_uri",
        description: "Provide 1 to 10 valid HTTPS (or localhost) redirect_uris.",
      };
    }

    const clientName = (args.clientName?.trim() || "MCP Client").slice(0, 80);
    const clientUri = args.clientUri && isValidOAuthRedirectUri(args.clientUri) ? args.clientUri.trim() : undefined;
    const clientId = `ndc_${randomToken(18)}`;
    const now = Date.now();
    await ctx.db.insert("mcpOAuthClients", {
      clientId,
      clientName,
      redirectUris: uris,
      grantTypes: ["authorization_code", "refresh_token"],
      tokenEndpointAuthMethod: "none",
      ...(clientUri ? { clientUri } : {}),
      createdAt: now,
    });

    return {
      ok: true as const,
      client: {
        client_id: clientId,
        client_id_issued_at: Math.floor(now / 1000),
        client_name: clientName,
        redirect_uris: uris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...(clientUri ? { client_uri: clientUri } : {}),
      },
    };
  },
});

/* ----------------- Client ID Metadata Documents (CIMD) ----------------- */

export const requireCimdCaller = internalQuery({
  args: {},
  handler: async (ctx) => {
    const actor = await requireActor(ctx);
    return { userId: actor.user._id };
  },
});

export const getCachedClient = internalQuery({
  args: { clientId: v.string() },
  handler: async (ctx, { clientId }) => {
    const row = await ctx.db
      .query("mcpOAuthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", clientId))
      .unique();
    if (!row) return null;
    return {
      clientId: row.clientId,
      isCimd: row.isCimd === true,
      refreshedAt: row.refreshedAt ?? row.createdAt,
    };
  },
});

export const upsertCimdClient = internalMutation({
  args: {
    clientId: v.string(),
    clientName: v.string(),
    redirectUris: v.array(v.string()),
    clientUri: v.optional(v.string()),
    rateKey: v.string(),
  },
  handler: async (ctx, args) => {
    const rate = await consumeRateLimits(
      ctx,
      [{ key: `mcp-cimd:${args.rateKey}`, windowMs: 60 * 60_000, max: 30, message: "Too many client metadata lookups. Try again later." }],
      1,
    );
    if (!rate.ok) return { ok: false as const, error: rate.message };
    const now = Date.now();
    const existing = await ctx.db
      .query("mcpOAuthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", args.clientId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        clientName: args.clientName,
        redirectUris: args.redirectUris,
        ...(args.clientUri ? { clientUri: args.clientUri } : {}),
        isCimd: true,
        refreshedAt: now,
      });
    } else {
      await ctx.db.insert("mcpOAuthClients", {
        clientId: args.clientId,
        clientName: args.clientName,
        redirectUris: args.redirectUris,
        grantTypes: ["authorization_code", "refresh_token"],
        tokenEndpointAuthMethod: "none",
        ...(args.clientUri ? { clientUri: args.clientUri } : {}),
        isCimd: true,
        refreshedAt: now,
        createdAt: now,
      });
    }
    return { ok: true as const };
  },
});

/**
 * Fetches and caches a Client ID Metadata Document (CIMD) for URL-shaped
 * client_ids (e.g. https://chatgpt.com/oauth/client.json) during /oauth/authorize.
 */
export const resolveCimdClient = action({
  args: { clientId: v.string() },
  handler: async (ctx, { clientId }): Promise<{ ok: true } | { ok: false; error: string }> => {
    const caller = await ctx.runQuery(internal.mcpOAuth.requireCimdCaller, {});
    if (!isCimdClientId(clientId)) {
      return { ok: false, error: "Invalid Client ID Metadata Document URL." };
    }
    const cached = await ctx.runQuery(internal.mcpOAuth.getCachedClient, { clientId });
    if (cached && cached.isCimd && Date.now() - cached.refreshedAt < CIMD_CACHE_TTL_MS) {
      return { ok: true };
    }
    let response: Response;
    try {
      response = await outboundFetchWithin(8_000)(clientId, {
        method: "GET",
        headers: { accept: "application/json" },
      });
    } catch {
      return { ok: false, error: "Could not reach the application's client metadata document." };
    }
    if (!response.ok) {
      return { ok: false, error: `Client metadata lookup returned HTTP ${response.status}.` };
    }
    const rawText = await response.text();
    if (rawText.length > CIMD_BODY_MAX) {
      return { ok: false, error: "Client metadata document is too large." };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, error: "Client metadata document is not valid JSON." };
    }
    const validated = parseCimdDocument(clientId, parsed);
    if (!validated.ok) return validated;

    const saved = await ctx.runMutation(internal.mcpOAuth.upsertCimdClient, {
      clientId,
      clientName: validated.clientName,
      redirectUris: validated.redirectUris,
      ...(validated.clientUri ? { clientUri: validated.clientUri } : {}),
      rateKey: caller.userId,
    });
    return saved.ok ? { ok: true } : { ok: false, error: saved.error };
  },
});

/* -------------------------- User Consent Flow -------------------------- */

export const describeAuthorization = query({
  args: {
    clientId: v.string(),
    redirectUri: v.string(),
    scope: v.optional(v.string()),
    codeChallenge: v.string(),
    codeChallengeMethod: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await requireActor(ctx);
    const sessionInfo = {
      company: {
        name: actor.company.name,
        slug: actor.company.slug,
      },
      user: {
        name: actor.user.displayName,
        email: actor.user.email ?? null,
      },
    };
    const client = await ctx.db
      .query("mcpOAuthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", args.clientId))
      .unique();
    if (!client) {
      if (isCimdClientId(args.clientId)) {
        return {
          ok: false as const,
          needsCimdFetch: true as const,
          error: "Fetching application metadata…",
          ...sessionInfo,
        };
      }
      return { ok: false as const, error: "This application is not registered.", ...sessionInfo };
    }
    if (!redirectUriMatches(client.redirectUris, args.redirectUri)) {
      return {
        ok: false as const,
        error: "The redirect URI does not match this registered application.",
        ...sessionInfo,
      };
    }
    if ((args.codeChallengeMethod ?? "S256") !== "S256" || !PKCE_CHALLENGE_RE.test(args.codeChallenge)) {
      return { ok: false as const, error: "PKCE with S256 is required.", ...sessionInfo };
    }
    const modules = await loadModules(ctx, actor.company._id);
    if (!hasFeature(modules, "api")) {
      return {
        ok: false as const,
        error: "Public API and MCP access is turned off for this company. Ask an admin to enable it in Administration → Features.",
        ...sessionInfo,
      };
    }

    const allowedScopes = scopesAllowedForUser(actor.permissions, modules.features);
    if (allowedScopes.length === 0) {
      return {
        ok: false as const,
        error: "Your role does not have access to any MCP tools in this workspace.",
        ...sessionInfo,
      };
    }
    const requested = parseScopeString(args.scope).filter((s) => allowedScopes.includes(s));
    const defaultScopes =
      requested.length > 0 ? requested : allowedScopes.filter((s) => s.endsWith(".read"));

    return {
      ok: true as const,
      client: {
        clientId: client.clientId,
        name: client.clientName,
        uri: client.clientUri ?? null,
      },
      ...sessionInfo,
      allowedScopes,
      defaultScopes: defaultScopes.length > 0 ? defaultScopes : allowedScopes,
    };
  },
});

export const approveAuthorization = mutation({
  args: {
    clientId: v.string(),
    redirectUri: v.string(),
    codeChallenge: v.string(),
    codeChallengeMethod: v.optional(v.string()),
    scopes: v.array(v.string()),
    resource: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await requireActor(ctx);
    const client = await ctx.db
      .query("mcpOAuthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", args.clientId))
      .unique();
    if (!client || !redirectUriMatches(client.redirectUris, args.redirectUri)) {
      throw itamError("BAD_REQUEST", "Invalid client or redirect URI.");
    }
    if ((args.codeChallengeMethod ?? "S256") !== "S256" || !PKCE_CHALLENGE_RE.test(args.codeChallenge)) {
      throw itamError("BAD_REQUEST", "PKCE S256 is required.");
    }
    const modules = await loadModules(ctx, actor.company._id);
    if (!hasFeature(modules, "api")) {
      throw itamError("FORBIDDEN", "Public API and MCP access is turned off for this company.");
    }
    const allowed = new Set<string>(scopesAllowedForUser(actor.permissions, modules.features));
    const granted = [...new Set(args.scopes)].filter((s) => allowed.has(s));
    if (granted.length === 0) {
      throw itamError("BAD_REQUEST", "Select at least one permission to grant.");
    }

    const code = `ndcode_${randomToken(32)}`;
    const now = Date.now();
    await ctx.db.insert("mcpOAuthCodes", {
      tenantId: actor.company._id,
      userId: actor.user._id,
      clientId: client.clientId,
      codeHash: await hashText(code),
      redirectUri: args.redirectUri,
      codeChallenge: args.codeChallenge,
      scopes: granted,
      ...(args.resource?.trim() ? { resource: args.resource.trim().slice(0, 300) } : {}),
      expiresAt: now + CODE_TTL_MS,
      createdAt: now,
    });
    await writeAudit(ctx, {
      tenantId: actor.company._id,
      actorUserId: actor.user._id,
      action: "mcp.oauth_authorized",
      entityTable: "users",
      entityId: actor.user._id,
      afterJson: JSON.stringify({ clientId: client.clientId, clientName: client.clientName, scopes: granted }),
    });
    return { code };
  },
});

/* ----------------------- Token Exchange & Refresh ----------------------- */

export const exchangeToken = internalMutation({
  args: {
    grantType: v.string(),
    clientId: v.string(),
    code: v.optional(v.string()),
    redirectUri: v.optional(v.string()),
    codeVerifier: v.optional(v.string()),
    refreshToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const client = await ctx.db
      .query("mcpOAuthClients")
      .withIndex("by_client_id", (q) => q.eq("clientId", args.clientId))
      .unique();
    if (!client) {
      return { ok: false as const, status: 400, error: "invalid_client", description: "Unknown client_id." };
    }

    if (args.grantType === "authorization_code") {
      if (!args.code || !args.redirectUri || !args.codeVerifier || !PKCE_VERIFIER_RE.test(args.codeVerifier)) {
        return { ok: false as const, status: 400, error: "invalid_request", description: "code, redirect_uri, and code_verifier are required." };
      }
      const codeHash = await hashText(args.code);
      const stored = await ctx.db
        .query("mcpOAuthCodes")
        .withIndex("by_code_hash", (q) => q.eq("codeHash", codeHash))
        .unique();
      if (!stored || stored.usedAt || stored.expiresAt <= now || stored.clientId !== client.clientId || stored.redirectUri !== args.redirectUri) {
        return { ok: false as const, status: 400, error: "invalid_grant", description: "Authorization code is invalid or expired." };
      }
      const computed = await pkceS256(args.codeVerifier);
      if (computed !== stored.codeChallenge) {
        return { ok: false as const, status: 400, error: "invalid_grant", description: "PKCE verification failed." };
      }
      await ctx.db.patch(stored._id, { usedAt: now });

      const company = await ctx.db.get(stored.tenantId);
      const user = await ctx.db.get(stored.userId);
      if (!company || company.status !== "active" || !user || user.tenantId !== stored.tenantId || user.isArchived || !user.accountEnabled) {
        return { ok: false as const, status: 400, error: "invalid_grant", description: "Account is no longer active." };
      }
      if (await passwordChangeRequired(ctx, user)) {
        return { ok: false as const, status: 403, error: "access_denied", description: "Choose a new password in Nidus before continuing." };
      }
      const modules = await loadModules(ctx, stored.tenantId);
      if (!hasFeature(modules, "api")) {
        return { ok: false as const, status: 403, error: "access_denied", description: "API / MCP is turned off for this company." };
      }

      const accessToken = `ndo_${randomToken(32)}`;
      const refreshToken = `ndr_${randomToken(32)}`;
      await ctx.db.insert("mcpOAuthTokens", {
        tenantId: stored.tenantId,
        userId: stored.userId,
        clientId: client.clientId,
        clientName: client.clientName,
        accessTokenHash: await hashText(accessToken),
        refreshTokenHash: await hashText(refreshToken),
        scopes: stored.scopes,
        accessExpiresAt: now + ACCESS_TTL_MS,
        refreshExpiresAt: now + REFRESH_TTL_MS,
        createdAt: now,
      });

      return {
        ok: true as const,
        token: {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: Math.floor(ACCESS_TTL_MS / 1000),
          refresh_token: refreshToken,
          scope: stored.scopes.join(" "),
        },
      };
    }

    if (args.grantType === "refresh_token") {
      if (!args.refreshToken) {
        return { ok: false as const, status: 400, error: "invalid_request", description: "refresh_token is required." };
      }
      const refreshHash = await hashText(args.refreshToken);
      const row = await ctx.db
        .query("mcpOAuthTokens")
        .withIndex("by_refresh_hash", (q) => q.eq("refreshTokenHash", refreshHash))
        .unique();
      if (!row || row.revokedAt || row.refreshExpiresAt <= now || row.clientId !== client.clientId) {
        return { ok: false as const, status: 400, error: "invalid_grant", description: "Refresh token is invalid or expired." };
      }
      const company = await ctx.db.get(row.tenantId);
      const user = await ctx.db.get(row.userId);
      if (!company || company.status !== "active" || !user || user.tenantId !== row.tenantId || user.isArchived || !user.accountEnabled) {
        await ctx.db.patch(row._id, { revokedAt: now });
        return { ok: false as const, status: 400, error: "invalid_grant", description: "Account is no longer active." };
      }
      if (await passwordChangeRequired(ctx, user)) {
        return { ok: false as const, status: 403, error: "access_denied", description: "Choose a new password in Nidus before continuing." };
      }
      const modules = await loadModules(ctx, row.tenantId);
      if (!hasFeature(modules, "api")) {
        return { ok: false as const, status: 403, error: "access_denied", description: "API / MCP is turned off for this company." };
      }
      const { permissions } = await grantsForUser(ctx, user);
      const allowed = new Set<string>(scopesAllowedForUser(permissions, modules.features));
      const effectiveScopes = row.scopes.filter((s) => allowed.has(s));
      if (effectiveScopes.length === 0) {
        await ctx.db.patch(row._id, { revokedAt: now });
        return { ok: false as const, status: 400, error: "invalid_grant", description: "Permissions changed; reconnect to continue." };
      }

      const accessToken = `ndo_${randomToken(32)}`;
      const refreshToken = `ndr_${randomToken(32)}`;
      await ctx.db.patch(row._id, {
        accessTokenHash: await hashText(accessToken),
        refreshTokenHash: await hashText(refreshToken),
        scopes: effectiveScopes,
        accessExpiresAt: now + ACCESS_TTL_MS,
        refreshExpiresAt: now + REFRESH_TTL_MS,
        lastUsedAt: now,
      });

      return {
        ok: true as const,
        token: {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: Math.floor(ACCESS_TTL_MS / 1000),
          refresh_token: refreshToken,
          scope: effectiveScopes.join(" "),
        },
      };
    }

    return { ok: false as const, status: 400, error: "unsupported_grant_type", description: "Use authorization_code or refresh_token." };
  },
});

export const revokeToken = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const trimmed = token.trim();
    if (!trimmed) return { ok: true };
    const hash = await hashText(trimmed);
    const byAccess = await ctx.db
      .query("mcpOAuthTokens")
      .withIndex("by_access_hash", (q) => q.eq("accessTokenHash", hash))
      .unique();
    const row =
      byAccess ??
      (await ctx.db
        .query("mcpOAuthTokens")
        .withIndex("by_refresh_hash", (q) => q.eq("refreshTokenHash", hash))
        .unique());
    if (row && !row.revokedAt) {
      await ctx.db.patch(row._id, { revokedAt: Date.now() });
    }
    return { ok: true };
  },
});

/* ------------------- MCP Request Bearer Verification ------------------- */

export const authorizeToken = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (
    ctx,
    { tokenHash },
  ): Promise<
    | {
        ok: true;
        tenantId: Id<"tenants">;
        userId: Id<"users">;
        tokenId: Id<"mcpOAuthTokens">;
        scopes: string[];
      }
    | { ok: false; status: number; message: string }
  > => {
    const now = Date.now();
    const row = await ctx.db
      .query("mcpOAuthTokens")
      .withIndex("by_access_hash", (q) => q.eq("accessTokenHash", tokenHash))
      .unique();
    if (!row || row.revokedAt || row.accessExpiresAt <= now) {
      return { ok: false, status: 401, message: "Access token is invalid or expired." };
    }
    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ok: false, status: 403, message: "This company is not active." };
    }
    const modules = await loadModules(ctx, row.tenantId);
    if (!hasFeature(modules, "api")) {
      return { ok: false, status: 403, message: "API / MCP is turned off for this company." };
    }
    const user = await ctx.db.get(row.userId);
    if (!user || user.tenantId !== row.tenantId || user.isArchived || !user.accountEnabled) {
      return { ok: false, status: 401, message: "User account is no longer active." };
    }
    if (await passwordChangeRequired(ctx, user)) {
      return { ok: false, status: 403, message: "Choose a new password in Nidus before continuing." };
    }
    const { permissions } = await grantsForUser(ctx, user);
    const allowed = new Set<string>(scopesAllowedForUser(permissions, modules.features));
    const effectiveScopes = row.scopes.filter((s) => allowed.has(s));
    if (effectiveScopes.length === 0) {
      return { ok: false, status: 403, message: "Your current role no longer grants the requested MCP scopes." };
    }
    const rate = await consumeRateLimits(
      ctx,
      [
        {
          key: `mcp-oauth:${row._id}`,
          windowMs: 60_000,
          max: API_RATE_PER_MINUTE,
          message: `Too many requests. Slow down to ${API_RATE_PER_MINUTE} a minute.`,
        },
      ],
      1,
    );
    if (!rate.ok) return { ok: false, status: 429, message: rate.message };

    if (row.lastUsedAt === undefined || now - row.lastUsedAt >= LAST_USED_EVERY_MS) {
      await ctx.db.patch(row._id, { lastUsedAt: now });
    }
    // Verify location scope loads cleanly (re-checked inside read/write too).
    await loadLocationScope(ctx, { user, permissions });

    return {
      ok: true,
      tenantId: row.tenantId,
      userId: row.userId,
      tokenId: row._id,
      scopes: effectiveScopes,
    };
  },
});

/* ---------------- Admin & User Connection Management ---------------- */

export const listConnections = query({
  args: {},
  handler: async (ctx) => {
    const actor = await requireActor(ctx);
    const isAdmin = actor.permissions.includes("admin.access");
    const rows = isAdmin
      ? await ctx.db
          .query("mcpOAuthTokens")
          .withIndex("by_company", (q) => q.eq("tenantId", actor.company._id))
          .take(200)
      : await ctx.db
          .query("mcpOAuthTokens")
          .withIndex("by_company_and_user", (q) => q.eq("tenantId", actor.company._id).eq("userId", actor.user._id))
          .take(100);
    const now = Date.now();
    const connections = [];
    for (const row of rows) {
      if (row.revokedAt || row.refreshExpiresAt <= now) continue;
      const user = await ctx.db.get(row.userId);
      connections.push({
        id: row._id,
        clientName: row.clientName,
        userName: user?.displayName ?? "Unknown user",
        userEmail: user?.email ?? null,
        scopes: row.scopes,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt ?? null,
      });
    }
    connections.sort((a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt));
    return { connections };
  },
});

export const revokeConnection = mutation({
  args: { tokenId: v.id("mcpOAuthTokens") },
  handler: async (ctx, { tokenId }) => {
    const actor = await requireActor(ctx);
    const row = await ctx.db.get(tokenId);
    if (!row || row.tenantId !== actor.company._id) {
      throw itamError("NOT_FOUND", "Connection was not found.");
    }
    const isAdmin = actor.permissions.includes("admin.access");
    if (!isAdmin && row.userId !== actor.user._id) {
      throw itamError("FORBIDDEN", "You cannot revoke another user's connection.");
    }
    await ctx.db.patch(row._id, { revokedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId: actor.company._id,
      actorUserId: actor.user._id,
      action: "mcp.oauth_revoked",
      entityTable: "users",
      entityId: row.userId,
      afterJson: JSON.stringify({ clientId: row.clientId, clientName: row.clientName }),
    });
    return { ok: true };
  },
});

/* ---------------------------- Daily Cleanup ---------------------------- */

export const pruneExpired = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let deleted = 0;
    const oldCodes = await ctx.db
      .query("mcpOAuthCodes")
      .withIndex("by_expires", (q) => q.lt("expiresAt", now))
      .take(250);
    for (const row of oldCodes) {
      await ctx.db.delete(row._id);
      deleted++;
    }
    const oldTokens = await ctx.db
      .query("mcpOAuthTokens")
      .withIndex("by_refresh_expires", (q) => q.lt("refreshExpiresAt", now))
      .take(250);
    for (const row of oldTokens) {
      await ctx.db.delete(row._id);
      deleted++;
    }
    // Also prune stale OAuth sign-in states (>24h), rate-limit attempt windows (>7d), and unused DCR clients (>90d).
    const dayAgo = now - 24 * 60 * 60_000;
    const states = await ctx.db.query("signInStates").take(200);
    for (const state of states) {
      if (state.createdAt < dayAgo) {
        await ctx.db.delete(state._id);
        deleted++;
      }
    }
    const weekAgo = now - 7 * 24 * 60 * 60_000;
    const windows = await ctx.db.query("authAttemptWindows").take(200);
    for (const win of windows) {
      if (win.updatedAt < weekAgo) {
        await ctx.db.delete(win._id);
        deleted++;
      }
    }
    const ninetyDaysAgo = now - 90 * 24 * 60 * 60_000;
    const oldClients = await ctx.db
      .query("mcpOAuthClients")
      .withIndex("by_created", (q) => q.lt("createdAt", ninetyDaysAgo))
      .take(100);
    for (const client of oldClients) {
      if (client.refreshedAt && client.refreshedAt >= ninetyDaysAgo) continue;
      await ctx.db.delete(client._id);
      deleted++;
    }
    return { deleted };
  },
});
