import { isEntraGuid } from "@itam/shared";
import { GRAPH_ORIGIN } from "./directoryGraph";
import { outboundFetch } from "./outbound";

export const WINDOW_MS = 30 * 86_400_000;
export class DiscoveryError extends Error {}

type App = {
  appId: string;
  name: string;
  publisher?: string;
  grants: number;
  tenantConsent: boolean;
  scopes: Set<string>;
  users: Map<string, number>;
  lastUsed?: number;
};

function guid(value: unknown) {
  return typeof value === "string" && isEntraGuid(value) ? value.trim().toLowerCase() : undefined;
}

function label(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 200) : "";
}

// Never forward an app token to a different origin or follow an arbitrary Graph path.
async function* pages(path: string, query: string, token: string) {
  const endpoint = "/v1.0/" + path;
  let url = GRAPH_ORIGIN + endpoint + query;
  const seen = new Set<string>();
  while (url) {
    const parsed = new URL(url);
    if (
      parsed.origin !== GRAPH_ORIGIN ||
      parsed.pathname.toLowerCase() !== endpoint.toLowerCase() ||
      parsed.username ||
      parsed.password ||
      seen.has(url)
    ) {
      throw new DiscoveryError("Microsoft returned an invalid page link. Retry the sync.");
    }
    seen.add(url);
    if (seen.size > 500) throw new DiscoveryError("This directory exceeds the 500-page limit for " + path + ".");
    const res = await outboundFetch(url, { headers: { Authorization: "Bearer " + token } });
    if (res.status === 403)
      throw new DiscoveryError(
        "Microsoft denied access to " +
          path +
          ". Check admin consent for Directory.Read.All and AuditLog.Read.All and an Entra ID P1 or P2 license.",
      );
    if (res.status === 429) throw new DiscoveryError("Microsoft throttled the sync. Try again later.");
    if (!res.ok) throw new DiscoveryError(`Microsoft Graph could not read ${path} (HTTP ${res.status}).`);
    const body = (await res.json()) as Record<string, unknown>;
    const next = body["@odata.nextLink"];
    if (!Array.isArray(body.value) || (next != null && (typeof next !== "string" || !next))) {
      throw new DiscoveryError("Microsoft Graph returned an incomplete page.");
    }
    for (const item of body.value) {
      if (!item || typeof item !== "object") throw new DiscoveryError("Invalid Graph record.");
      yield item as Record<string, unknown>;
    }
    url = typeof next === "string" ? next : "";
  }
}

/** Grants identify the client by service principal object ID. Sign-ins use the application ID. */
export async function readApps(token: string, until: number) {
  const apps = new Map<string, App>();
  const principals = new Map<string, string>();
  function appFor(appId: string, name: string) {
    let app = apps.get(appId);
    if (!app) {
      app = { appId, name: name || appId, grants: 0, tenantConsent: false, scopes: new Set(), users: new Map() };
      apps.set(appId, app);
    }
    return app;
  }
  for await (const row of pages(
    "servicePrincipals",
    "?$select=id,appId,displayName,publisherName,servicePrincipalType",
    token,
  )) {
    if (row.servicePrincipalType !== "Application") continue;
    const id = guid(row.id);
    const appId = guid(row.appId);
    if (!id || !appId) continue;
    principals.set(id, appId);
    const app = appFor(appId, label(row.displayName));
    if (label(row.publisherName)) app.publisher = label(row.publisherName);
  }
  for await (const row of pages("oauth2PermissionGrants", "", token)) {
    const appId = principals.get(guid(row.clientId) ?? "");
    const app = appId && apps.get(appId);
    if (!app) continue;
    app.grants++;
    if (row.consentType === "AllPrincipals") app.tenantConsent = true;
    if (typeof row.scope === "string") {
      for (const scope of row.scope.split(/\s+/)) if (scope) app.scopes.add(scope.slice(0, 100));
    }
  }
  const from = until - WINDOW_MS;
  const filter = `createdDateTime ge ${new Date(from).toISOString()} and createdDateTime le ${new Date(until).toISOString()}`;
  let pairs = 0;
  for await (const row of pages("auditLogs/signIns", "?$top=500&$filter=" + encodeURIComponent(filter), token)) {
    const code = (row.status as { errorCode?: number } | null)?.errorCode;
    if (typeof code !== "number") throw new DiscoveryError("Microsoft returned incomplete sign-in status data.");
    if (code !== 0) continue;
    const appId = guid(row.appId);
    const user = guid(row.userId);
    const time = Date.parse(String(row.createdDateTime));
    if (!Number.isFinite(time)) throw new DiscoveryError("Microsoft returned an invalid sign-in date.");
    if (!appId || !user || time < from || time > until) continue;
    const app = appFor(appId, label(row.appDisplayName));
    if (!app.users.has(user) && ++pairs > 150_000) throw new DiscoveryError("This sync exceeds 150,000 app and user pairs.");
    app.users.set(user, Math.max(app.users.get(user) ?? 0, time));
    app.lastUsed = Math.max(app.lastUsed ?? 0, time);
  }
  return apps;
}
