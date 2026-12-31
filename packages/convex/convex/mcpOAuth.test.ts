import { bytesToBase64Url } from "@itam/shared";
import { expect, test } from "vitest";
import { bootTwoCompanies, IDS, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";
import { handleMcpHttp, handleOAuthHttp, type McpRunner } from "./lib/mcpHttp";

type TestCtx = Awaited<ReturnType<typeof bootTwoCompanies>>["t"];

function runnerFor(t: TestCtx): McpRunner {
  return {
    runQuery: ((ref: Parameters<TestCtx["query"]>[0], args: Parameters<TestCtx["query"]>[1]) =>
      t.query(ref, args)) as McpRunner["runQuery"],
    runMutation: ((ref: Parameters<TestCtx["mutation"]>[0], args: Parameters<TestCtx["mutation"]>[1]) =>
      t.mutation(ref, args)) as McpRunner["runMutation"],
  };
}

async function s256(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return bytesToBase64Url(new Uint8Array(digest));
}

test("unauthenticated /api/mcp advertises RFC 9728 WWW-Authenticate metadata", async () => {
  const { t } = await bootTwoCompanies(["api"]);
  const res = await handleMcpHttp(
    runnerFor(t),
    new Request("https://acme.nidus.sh/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    }),
  );
  expect(res.status).toBe(401);
  expect(res.headers.get("www-authenticate")).toBe(
    'Bearer resource_metadata="https://acme.nidus.sh/.well-known/oauth-protected-resource"',
  );
});

test("OAuth 2.1 DCR, PKCE S256, per-user location scope, refresh rotation, and admin revocation", async () => {
  const { t, admin, tech, userId } = await bootTwoCompanies(["api", "projects", "licenses"]);
  const runner = runnerFor(t);

  // Reject insecure redirect URI
  const badDcr = await handleOAuthHttp(
    runner,
    new Request("https://acme.nidus.sh/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Evil", redirect_uris: ["http://evil.example/cb"] }),
    }),
  );
  expect(badDcr.status).toBe(400);

  // Register ChatGPT client
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const dcrRes = await handleOAuthHttp(
    runner,
    new Request("https://acme.nidus.sh/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: [redirectUri] }),
    }),
  );
  expect(dcrRes.status).toBe(201);
  const client = (await dcrRes.json()) as { client_id: string; client_name: string };
  expect(client.client_id.startsWith("ndc_")).toBe(true);

  // Set up two locations and scope tech to North only
  const { locationId: northId } = await admin.mutation(api.locations.create, { name: "North", kind: "office" });
  const { locationId: southId } = await admin.mutation(api.locations.create, { name: "South", kind: "office" });
  const northAsset = await makeAsset(admin, "NORTH-1");
  const southAsset = await makeAsset(admin, "SOUTH-1");
  await t.run(async (ctx) => {
    await ctx.db.patch(northAsset, { locationId: northId });
    await ctx.db.patch(southAsset, { locationId: southId });
  });
  const techUserId = await userId("ba-tech");
  await admin.mutation(api.companyUsers.setLocationScope, { userId: techUserId, locationIds: [northId] });

  // PKCE flow as tech user
  const verifier = "nidus-pkce-verifier-0123456789abcdefghijklmnopqrstuvwxyz";
  const challenge = await s256(verifier);

  const described = await tech.query(api.mcpOAuth.describeAuthorization, {
    clientId: client.client_id,
    redirectUri,
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
  });
  expect(described.ok).toBe(true);
  if (!described.ok) return;
  expect(described.client.name).toBe("ChatGPT");
  expect(described.allowedScopes).toContain("assets.read");

  const { code } = await tech.mutation(api.mcpOAuth.approveAuthorization, {
    clientId: client.client_id,
    redirectUri,
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
    scopes: ["assets.read", "assets.write", "licenses.read"],
  });

  // Wrong PKCE verifier fails
  const wrongPkce = await handleOAuthHttp(
    runner,
    new Request("https://acme.nidus.sh/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: "wrong-verifier-0123456789abcdefghijklmnopqrstuvwxyz",
      }).toString(),
    }),
  );
  expect(wrongPkce.status).toBe(400);

  // Valid PKCE verifier succeeds
  const tokenRes = await handleOAuthHttp(
    runner,
    new Request("https://acme.nidus.sh/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }).toString(),
    }),
  );
  expect(tokenRes.status).toBe(200);
  const tokens = (await tokenRes.json()) as { access_token: string; refresh_token: string; token_type: string };
  expect(tokens.access_token.startsWith("ndo_")).toBe(true);
  expect(tokens.refresh_token.startsWith("ndr_")).toBe(true);

  // Code cannot be replayed
  const replay = await handleOAuthHttp(
    runner,
    new Request("https://acme.nidus.sh/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }).toString(),
    }),
  );
  expect(replay.status).toBe(400);

  // Call MCP search_assets as scoped tech: only NORTH-1 is visible!
  const searchRes = await handleMcpHttp(
    runner,
    new Request("https://acme.nidus.sh/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search_assets", arguments: {} },
      }),
    }),
  );
  expect(searchRes.status).toBe(200);
  const searchJson = (await searchRes.json()) as { result: { structuredContent: { assets: Array<{ assetTag: string }> } } };
  expect(searchJson.result.structuredContent.assets.map((a) => a.assetTag)).toEqual(["NORTH-1"]);

  // Direct lookup of SOUTH-1 is hidden by location scope
  const southLookup = await handleMcpHttp(
    runner,
    new Request("https://acme.nidus.sh/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_asset", arguments: { assetTag: "SOUTH-1" } },
      }),
    }),
  );
  const southJson = (await southLookup.json()) as { result: { isError?: boolean } };
  expect(southJson.result.isError).toBe(true);

  // Company-wide license search is denied for location-scoped user
  const licLookup = await handleMcpHttp(
    runner,
    new Request("https://acme.nidus.sh/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "search_licenses", arguments: {} },
      }),
    }),
  );
  const licJson = (await licLookup.json()) as { result: { isError?: boolean } };
  expect(licJson.result.isError).toBe(true);

  // Refresh token rotates both access and refresh tokens
  const refreshRes = await handleOAuthHttp(
    runner,
    new Request("https://acme.nidus.sh/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: client.client_id,
        refresh_token: tokens.refresh_token,
      }).toString(),
    }),
  );
  expect(refreshRes.status).toBe(200);
  const rotated = (await refreshRes.json()) as { access_token: string; refresh_token: string };
  expect(rotated.access_token).not.toBe(tokens.access_token);
  expect(rotated.refresh_token).not.toBe(tokens.refresh_token);

  // Admin sees connection and revokes it
  const listed = await admin.query(api.mcpOAuth.listConnections, {});
  expect(listed.connections).toHaveLength(1);
  expect(listed.connections[0]!.clientName).toBe("ChatGPT");
  await admin.mutation(api.mcpOAuth.revokeConnection, { tokenId: listed.connections[0]!.id });

  // Revoked token is immediately rejected with 401 + WWW-Authenticate
  const afterRevoke = await handleMcpHttp(
    runner,
    new Request("https://acme.nidus.sh/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${rotated.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "ping" }),
    }),
  );
  expect(afterRevoke.status).toBe(401);

  // Prune runs cleanly
  await t.mutation(internal.mcpOAuth.pruneExpired, {});
});

test("OAuth 2.1 CIMD (Client ID Metadata Documents) and Basic auth client_id on /oauth/token", async () => {
  const { t, admin } = await bootTwoCompanies(["api"]);
  const runner = runnerFor(t);
  const cimdUrl = "https://chatgpt.com/oauth/client.json";
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const verifier = "nidus-cimd-pkce-verifier-0123456789abcdefghijklmnopqrstuvwxyz";
  const challenge = await s256(verifier);

  // Before fetching metadata, describeAuthorization signals needsCimdFetch
  const before = await admin.query(api.mcpOAuth.describeAuthorization, {
    clientId: cimdUrl,
    redirectUri,
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
  });
  expect(before.ok).toBe(false);
  if (!before.ok) {
    expect("needsCimdFetch" in before && before.needsCimdFetch).toBe(true);
    expect(before.company.name).toBeTruthy();
    expect(before.user.name).toBeTruthy();
  }

  // Mock fetch to reject mismatched client_id first, then return valid CIMD metadata
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          client_id: "https://evil.example/oauth/client.json",
          client_name: "Spoof",
          redirect_uris: [redirectUri],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;

    const spoofed = await admin.action(api.mcpOAuth.resolveCimdClient, { clientId: cimdUrl });
    expect(spoofed.ok).toBe(false);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          client_id: cimdUrl,
          client_name: "ChatGPT",
          client_uri: "https://chatgpt.com/",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "private_key_jwt",
          token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;

    const resolved = await admin.action(api.mcpOAuth.resolveCimdClient, { clientId: cimdUrl });
    expect(resolved.ok).toBe(true);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // describeAuthorization now succeeds with the cached CIMD client
  const after = await admin.query(api.mcpOAuth.describeAuthorization, {
    clientId: cimdUrl,
    redirectUri,
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
  });
  expect(after.ok).toBe(true);
  if (!after.ok) return;
  expect(after.client.name).toBe("ChatGPT");

  const { code } = await admin.mutation(api.mcpOAuth.approveAuthorization, {
    clientId: cimdUrl,
    redirectUri,
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
    scopes: ["assets.read"],
  });

  // Exchange using Authorization: Basic (URL-encoded client_id, empty secret)
  const basic = btoa(`${encodeURIComponent(cimdUrl)}:`);
  const tokenRes = await handleOAuthHttp(
    runner,
    new Request("https://nidus.sh/oauth/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }).toString(),
    }),
  );
  expect(tokenRes.status).toBe(200);
  const tokens = (await tokenRes.json()) as { access_token: string };
  expect(tokens.access_token.startsWith("ndo_")).toBe(true);
});

test("OAuth 2.1 allows RFC 8252 ephemeral ports on loopback redirect URIs", async () => {
  const { t, admin } = await bootTwoCompanies(["api"]);
  const runner = runnerFor(t);
  const cimdUrl = "https://chatgpt.com/oauth/codex/abc123/client.json";
  const registeredLoopback = "http://127.0.0.1/callback/abc123";
  const runtimeRedirect = "http://127.0.0.1:54321/callback/abc123";
  const verifier = "nidus-loopback-pkce-verifier-0123456789abcdefghijklmnopqrstuvwxyz";
  const challenge = await s256(verifier);

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          client_id: cimdUrl,
          client_name: "Codex",
          redirect_uris: [registeredLoopback, "http://localhost/callback/abc123"],
          token_endpoint_auth_method: "none",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;

    const resolved = await admin.action(api.mcpOAuth.resolveCimdClient, { clientId: cimdUrl });
    expect(resolved.ok).toBe(true);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Different path on loopback is still rejected
  const badPath = await admin.query(api.mcpOAuth.describeAuthorization, {
    clientId: cimdUrl,
    redirectUri: "http://127.0.0.1:54321/callback/other",
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
  });
  expect(badPath.ok).toBe(false);

  // Ephemeral port on matching loopback path succeeds
  const ok = await admin.query(api.mcpOAuth.describeAuthorization, {
    clientId: cimdUrl,
    redirectUri: runtimeRedirect,
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
  });
  expect(ok.ok).toBe(true);

  const { code } = await admin.mutation(api.mcpOAuth.approveAuthorization, {
    clientId: cimdUrl,
    redirectUri: runtimeRedirect,
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
    scopes: ["assets.read"],
  });

  // Token exchange must match the exact runtime redirect_uri (with port)
  const wrongPort = await handleOAuthHttp(
    runner,
    new Request("https://nidus.sh/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: cimdUrl,
        code,
        redirect_uri: registeredLoopback,
        code_verifier: verifier,
      }).toString(),
    }),
  );
  expect(wrongPort.status).toBe(400);

  const tokenRes = await handleOAuthHttp(
    runner,
    new Request("https://nidus.sh/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: cimdUrl,
        code,
        redirect_uri: runtimeRedirect,
        code_verifier: verifier,
      }).toString(),
    }),
  );
  expect(tokenRes.status).toBe(200);
});

test("OAuth MCP tools enforce location scope on mutations, contracts, projects, repairs, and block mustChangePassword accounts", async () => {
  const { t, admin, tech, userId } = await bootTwoCompanies(["api", "projects", "contracts", "maintenance"]);
  const runner = runnerFor(t);

  // Give tech user the manager role via Entra group mapping so they hold projects.write + contracts.read + assets.write
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: IDS.TECH_GROUP,
    roleKey: "manager",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-tech",
    entraObjectId: IDS.TECH_OID,
    entraTenantId: IDS.TENANT_A,
    displayName: "Tim Tech",
    email: "tim@contoso.example",
    groupIds: [IDS.TECH_GROUP],
    source: "graph",
  });
  const techUserId = await userId("ba-tech");

  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const dcrRes = await handleOAuthHttp(
    runner,
    new Request("https://acme.nidus.sh/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "ChatGPT", redirect_uris: [redirectUri] }),
    }),
  );
  const client = (await dcrRes.json()) as { client_id: string };

  const { locationId: northId } = await admin.mutation(api.locations.create, { name: "North", kind: "office" });
  const { locationId: northClosetId } = await admin.mutation(api.locations.create, {
    name: "North Closet",
    kind: "room",
    parentId: northId,
  });
  const { locationId: southId } = await admin.mutation(api.locations.create, { name: "South", kind: "office" });

  const northAsset = await makeAsset(admin, "NORTH-SCOPE-1");
  const southAsset = await makeAsset(admin, "SOUTH-SCOPE-1");
  await t.run(async (ctx) => {
    await ctx.db.patch(northAsset, { locationId: northId });
    await ctx.db.patch(southAsset, { locationId: southId });
  });

  await admin.mutation(api.contracts.create, {
    name: "Global Support Agreement",
    kind: "support",
    autoRenews: false,
  });

  await admin.mutation(api.companyUsers.setLocationScope, { userId: techUserId, locationIds: [northId] });

  const verifier = "nidus-scope-pkce-verifier-0123456789abcdefghijklmnopqrstuvwxyz";
  const challenge = await s256(verifier);
  const { code } = await tech.mutation(api.mcpOAuth.approveAuthorization, {
    clientId: client.client_id,
    redirectUri,
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
    scopes: ["assets.read", "assets.write", "projects.read", "projects.write", "contracts.read"],
  });

  const tokenRes = await handleOAuthHttp(
    runner,
    new Request("https://acme.nidus.sh/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }).toString(),
    }),
  );
  expect(tokenRes.status).toBe(200);
  const tokens = (await tokenRes.json()) as { access_token: string; refresh_token: string };

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const res = await handleMcpHttp(
      runner,
      new Request("https://acme.nidus.sh/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tokens.access_token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: name,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
    );
    return {
      status: res.status,
      json: (await res.json()) as {
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
        error?: { code: number; message: string };
      },
    };
  };

  // Out-of-scope destination location on assign_asset is denied
  const moveOutOfScope = await callTool("assign_asset", {
    assetId: northAsset,
    assigneeLocation: southId,
  });
  expect(moveOutOfScope.json.result?.isError).toBe(true);

  // In-scope move succeeds and records an assetTransfers audit row
  const moveInScope = await callTool("assign_asset", {
    assetId: northAsset,
    assigneeLocation: northClosetId,
  });
  expect(moveInScope.json.result?.isError).not.toBe(true);
  const transfers = await t.run(async (ctx) =>
    ctx.db.query("assetTransfers").filter((q) => q.eq(q.field("assetId"), northAsset)).collect(),
  );
  expect(transfers).toHaveLength(1);
  expect(transfers[0]).toMatchObject({ fromLocationId: northId, toLocationId: northClosetId });

  // Out-of-scope open_repair is denied
  const outRepair = await callTool("open_repair", {
    assetId: southAsset,
    issue: "Broken screen",
  });
  expect(outRepair.json.result?.isError).toBe(true);

  // Scoped user cannot create an unscoped or out-of-scope project via MCP
  const unscopedProject = await callTool("create_project", { name: "All Sites Rollout" });
  expect(unscopedProject.json.result?.isError).toBe(true);
  const southProject = await callTool("create_project", { name: "South Rollout", locations: [southId] });
  expect(southProject.json.result?.isError).toBe(true);
  const northProject = await callTool("create_project", { name: "North Rollout", locations: [northId] });
  expect(northProject.json.result?.isError).not.toBe(true);

  // Scoped user cannot list company-wide contracts via MCP
  const contractsCall = await callTool("search_contracts", {});
  expect(contractsCall.json.result?.isError).toBe(true);

  // Requiring a password change immediately blocks existing OAuth access and refresh tokens
  await t.run(async (ctx) => {
    const user = await ctx.db.get(techUserId);
    const now = Date.now();
    await ctx.db.insert("companyCredentials", {
      tenantId: user!.tenantId,
      userId: techUserId,
      email: "tim@contoso.example",
      passwordHash: "hash",
      passwordSetAt: now,
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now,
    });
  });

  const blockedMcp = await callTool("search_assets", {});
  expect(blockedMcp.status).toBe(403);

  const blockedRefresh = await handleOAuthHttp(
    runner,
    new Request("https://acme.nidus.sh/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: client.client_id,
        refresh_token: tokens.refresh_token,
      }).toString(),
    }),
  );
  expect(blockedRefresh.status).toBe(403);
});
