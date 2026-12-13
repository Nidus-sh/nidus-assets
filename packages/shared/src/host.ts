import { DEMO_COMPANY_SLUG, isCompanySlug } from "./company";

export type HostResolution =
  | { kind: "apex" }
  | { kind: "platform" }
  | { kind: "company"; slug: string }
  | { kind: "ignored" };

const PLATFORM_LABELS = new Set(["platform", "admin"]);
const APEX_LABELS = new Set(["www", "app"]);
export const ASSETS_APP_SUBDOMAIN = "assets";

/** Top-level route segments that live inside a company workspace (`/_app/*`). */
export const TENANT_SCOPED_APP_SEGMENTS = [
  "admin",
  "approvals",
  "assets",
  "budgets",
  "bug-reports",
  "categories",
  "contracts",
  "dashboard",
  "discovery",
  "exports",
  "get-apps",
  "import",
  "inbox",
  "inventory",
  "invoices",
  "licenses",
  "lifecycle",
  "loaners",
  "locations",
  "mileage",
  "people",
  "profile",
  "projects",
  "receipts",
  "repairs",
  "reports",
  "scan",
  "support",
  "time",
  "vehicles",
] as const;

const TENANT_SCOPED_SET = new Set<string>(TENANT_SCOPED_APP_SEGMENTS);

/** Public/token routes that may also be visited under `/<company>/...` (e.g. email & receipt links). */
export const COMPANY_PUBLIC_ACTION_SEGMENTS = [
  "accept-invite",
  "access-denied",
  "auth-error",
  "forgot-password",
  "reset-password",
  "sign-in",
  "sign-receipt",
  "unsubscribe",
  "verify-email",
] as const;

const COMPANY_PUBLIC_ACTION_SET = new Set<string>(COMPANY_PUBLIC_ACTION_SEGMENTS);

/** Protocol/technical prefixes on `<company>.<apex>` that must never 301-redirect. */
const LEGACY_REDIRECT_BYPASS_PREFIXES = ["/api/", "/scim/", "/files/", "/.well-known/"] as const;

const NON_COMPANY_FIRST_SEGMENTS = new Set<string>([
  ...TENANT_SCOPED_APP_SEGMENTS,
  ".well-known",
  "about",
  "accept-invite",
  "access-denied",
  "auth-error",
  "company-icon",
  "contact",
  "counts",
  "custody",
  "discrepancies",
  "doc",
  "download",
  "features",
  "files",
  "forgot-password",
  "manifest.webmanifest",
  "mobile",
  "pricing",
  "privacy",
  "reset-password",
  "robots.txt",
  "scim",
  "sign-receipt",
  "site.webmanifest",
  "sitemap.xml",
  "stock",
  "terms",
  "unsubscribe",
  "verify-email",
]);

/** True when a router pathname belongs inside a company workspace (`/_app/*`). */
export function isTenantScopedAppPath(pathname: string): boolean {
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const slash = normalized.indexOf("/", 1);
  const first = (slash === -1 ? normalized.slice(1) : normalized.slice(1, slash)).toLowerCase();
  return TENANT_SCOPED_SET.has(first);
}

/**
 * True when `/<company><restPath>` should be rewritten to `<restPath>` on input.
 * Covers both `/_app/*` workspace pages and company-scoped public/token routes
 * such as `/accept-invite`, `/reset-password`, `/verify-email`, and `/sign-receipt`.
 */
export function isCompanyRewriteInputPath(pathname: string): boolean {
  if (isTenantScopedAppPath(pathname)) {
    return true;
  }
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const slash = normalized.indexOf("/", 1);
  const first = (slash === -1 ? normalized.slice(1) : normalized.slice(1, slash)).toLowerCase();
  return COMPANY_PUBLIC_ACTION_SET.has(first);
}

/** `decodeURIComponent` that returns null on malformed percent-encoding instead of throwing (#173). */
export function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function firstHost(value: string) {
  return value.split(",")[0]?.trim().toLowerCase() ?? "";
}

function queryValue(search: string, key: string) {
  const raw = search.startsWith("?") ? search.slice(1) : search;
  for (const part of raw.split("&")) {
    if (!part) {
      continue;
    }
    const eq = part.indexOf("=");
    const name = safeDecodeURIComponent(eq === -1 ? part : part.slice(0, eq));
    if (name === key) {
      // A malformed value counts as missing.
      return safeDecodeURIComponent(eq === -1 ? "" : part.slice(eq + 1));
    }
  }
  return null;
}

function hostnameOf(value: string) {
  const host = firstHost(value);
  if (!host) {
    return "";
  }
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end === -1 ? host : host.slice(0, end + 1);
  }
  return host.split(":")[0] ?? "";
}

/**
 * Map a browser Host to the marketing apex, the operator console, or a company.
 * One label under the apex is a company. Deeper names are ignored.
 */
export function resolveRequestHost(hostHeader: string, apexDomain: string): HostResolution {
  const host = hostnameOf(hostHeader);
  const apex = apexDomain.trim().toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host === "127.0.0.1" || host === "[::1]") {
    return { kind: "apex" };
  }
  if (!apex) {
    return { kind: "ignored" };
  }
  if (host === apex) {
    return { kind: "apex" };
  }
  const suffix = `.${apex}`;
  if (!host.endsWith(suffix)) {
    return { kind: "ignored" };
  }
  const label = host.slice(0, -suffix.length);
  if (!label || label.includes(".")) {
    return { kind: "ignored" };
  }
  if (APEX_LABELS.has(label)) {
    return { kind: "apex" };
  }
  if (PLATFORM_LABELS.has(label)) {
    return { kind: "platform" };
  }
  if (!isCompanySlug(label)) {
    return { kind: "ignored" };
  }
  return { kind: "company", slug: label };
}

/**
 * On loopback, `previewHost` demos a subdomain without DNS.
 * `acme.nidus.localhost` resolves in browsers when the apex is `nidus.localhost`.
 * `acme.nidus.sh` is the production shape and needs DNS.
 */
export function resolveHostWithPreview(hostHeader: string, search: string, apexDomain: string): HostResolution {
  const direct = resolveRequestHost(hostHeader, apexDomain);
  if (direct.kind !== "apex") {
    return direct;
  }
  const host = hostnameOf(hostHeader);
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]") {
    return direct;
  }
  const preview = queryValue(search, "previewHost");
  if (!preview) {
    return direct;
  }
  return resolveRequestHost(preview, apexDomain);
}

/** True when the request host is the dedicated Assets app host (`assets.<apex>`). */
export function isAssetsAppHost(hostHeader: string, apexDomain: string): boolean {
  const host = hostnameOf(hostHeader);
  const apex = apexDomain.trim().toLowerCase().replace(/\.$/, "");
  if (!host || !apex) {
    return false;
  }
  return host === `${ASSETS_APP_SUBDOMAIN}.${apex}`;
}

/**
 * Extracts a company slug prefix from an `assets.nidus.sh/<company>/...` path.
 * Returns null for reserved app routes (e.g. `/dashboard`, `/api/...`, `/sign-in`).
 */
export function extractCompanyFromAssetsPath(
  pathname: string,
): { slug: string; restPath: string } | null {
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const slash = normalized.indexOf("/", 1);
  const first = (slash === -1 ? normalized.slice(1) : normalized.slice(1, slash)).toLowerCase();
  if (!first || NON_COMPANY_FIRST_SEGMENTS.has(first) || !isCompanySlug(first)) {
    return null;
  }
  const rawRest = slash === -1 ? "" : normalized.slice(slash);
  // Bare `/demo` and `/demo/` serve the one-click live demo sign-in route (`routes/demo.tsx`),
  // while `/demo/dashboard`, `/demo/assets`, etc. enter the demo company workspace normally.
  if (first === DEMO_COMPANY_SLUG && (!rawRest || rawRest === "/")) {
    return null;
  }
  const rest = rawRest || "/dashboard";
  return {
    slug: first,
    restPath: rest === "/" ? "/dashboard" : rest,
  };
}

/** Build the path-based Nidus Assets URL for a company (`https://assets.<apex>/<slug>...`). */
export function assetsCompanyUrl(slug: string, apexDomain: string, restPath = ""): string {
  const apex = apexDomain.trim().toLowerCase().replace(/\.$/, "");
  const cleanRest = restPath && restPath !== "/" ? (restPath.startsWith("/") ? restPath : `/${restPath}`) : "";
  return `https://${ASSETS_APP_SUBDOMAIN}.${apex}/${slug}${cleanRest}`;
}

/**
 * Maps a legacy `<company>.nidus.sh/<path>` request to `https://assets.nidus.sh/<company>/<path>`.
 * Returns null for apex, platform, Assets, Folio, localhost, or non-company hosts.
 */
export function legacySubdomainRedirectUrl(requestUrl: string, apexDomain: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return null;
  }
  const resolved = resolveRequestHost(parsed.host, apexDomain);
  if (resolved.kind !== "company") {
    return null;
  }
  const apex = apexDomain.trim().toLowerCase().replace(/\.$/, "");
  if (!apex) {
    return null;
  }
  const lowerPath = parsed.pathname.toLowerCase();
  if (LEGACY_REDIRECT_BYPASS_PREFIXES.some((prefix) => lowerPath === prefix.slice(0, -1) || lowerPath.startsWith(prefix))) {
    return null;
  }
  const port = parsed.port ? `:${parsed.port}` : "";
  const rest = parsed.pathname === "/" ? "" : parsed.pathname;
  return `${parsed.protocol}//${ASSETS_APP_SUBDOMAIN}.${apex}${port}/${resolved.slug}${rest}${parsed.search}`;
}
