// @ts-check
// Which addresses the app window may show. Nidus pages (nidus.sh and every
// company subdomain) and the Microsoft sign-in pages stay in the window;
// anything else opens in the default browser. Kept free of Electron so the
// rules can be tested with `node --test`.

const APEX = "nidus.sh";
const DEFAULT_START = `https://${APEX}/sign-in`;
const GITHUB_REPO = "Nidus-sh/nidus-assets";

/** Microsoft Entra sign-in (company SSO) runs inside the window. */
const SIGN_IN_HOSTS = [
  "login.microsoftonline.com",
  "login.microsoft.com",
  "login.live.com",
  "account.live.com",
  "aadcdn.msauth.net",
  "aadcdn.msftauth.net",
  "device.login.microsoftonline.com",
  "autologon.microsoftazuread-sso.com",
];

/**
 * @param {string} raw
 * @returns {URL | null}
 */
function parse(raw) {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/**
 * The origin the app is pointed at: production, or `NIDUS_URL` for local
 * development (e.g. http://acme.nidus.localhost:3000).
 * @param {string | undefined} override
 */
function baseOrigin(override) {
  const url = override ? parse(override) : null;
  return url ? url : new URL(DEFAULT_START);
}

/**
 * A Nidus page: nidus.sh, a company subdomain, or the development origin's host family.
 * @param {string} raw
 * @param {string | undefined} [override]
 */
function isAppUrl(raw, override) {
  const url = parse(raw);
  if (!url) return false;
  const base = baseOrigin(override);
  if (override) {
    // An IP address or a workers.dev preview is one host; a local company apex
    // (acme.nidus.localhost) covers its sibling company hosts.
    const single = /^[\d.]+$/.test(base.hostname) || base.hostname === "localhost" || base.hostname.endsWith(".workers.dev");
    if (single) return url.protocol === base.protocol && url.host === base.host;
    const root = base.hostname.split(".").slice(-2).join(".");
    return url.protocol === base.protocol && (url.hostname === root || url.hostname.endsWith(`.${root}`));
  }
  return url.protocol === "https:" && (url.hostname === APEX || url.hostname.endsWith(`.${APEX}`));
}

/** @param {string} raw */
function isSignInUrl(raw) {
  const url = parse(raw);
  return !!url && url.protocol === "https:" && SIGN_IN_HOSTS.includes(url.hostname);
}

/**
 * Pages the window may navigate to.
 * @param {string} raw
 * @param {string | undefined} [override]
 */
function staysInWindow(raw, override) {
  return isAppUrl(raw, override) || isSignInUrl(raw);
}

/**
 * A navigation the window allows: to Nidus or Microsoft sign-in, or any https
 * page while the window is already off Nidus (a sign-in in progress).
 * @param {string} current
 * @param {string} target
 * @param {string | undefined} [override]
 */
function keepsNavigation(current, target, override) {
  if (staysInWindow(target, override)) return true;
  const from = parse(current);
  const to = parse(target);
  const onNidus = !from || from.protocol === "data:" || isAppUrl(current, override);
  return !onNidus && !!to && to.protocol === "https:";
}

/**
 * Server redirects stay in the window when they go to https: sign-in flows
 * bounce through identity providers before coming back to Nidus.
 * @param {string} target
 * @param {string | undefined} [override]
 */
function keepsRedirect(target, override) {
  const to = parse(target);
  return staysInWindow(target, override) || (!!to && to.protocol === "https:");
}

/**
 * Links that open in the default browser: web pages and mail links only, never files or custom schemes.
 * @param {string} raw
 */
function opensExternally(raw) {
  const url = parse(raw);
  return !!url && ["https:", "http:", "mailto:"].includes(url.protocol);
}

/**
 * Where the window starts: the last Nidus page, or the sign-in page.
 * @param {string | undefined} saved
 * @param {string | undefined} [override]
 */
function startUrl(saved, override) {
  if (saved && isAppUrl(saved, override)) return saved;
  return override ? new URL("/sign-in", baseOrigin(override)).toString() : DEFAULT_START;
}

/**
 * Remembered across launches: Nidus pages only, never sign-in or one-time pages.
 * @param {string} raw
 * @param {string | undefined} [override]
 */
function worthRemembering(raw, override) {
  const url = parse(raw);
  if (!url || !isAppUrl(raw, override)) return false;
  return !/^\/(sign-in|signup|start|forgot-password|reset-password|accept-invite|sign-receipt|auth-error|api\/)/.test(url.pathname);
}

/**
 * Marketing pages (the public site on nidus.sh) have no place in the app.
 * Returns "sign-in" for the marketing home (where signing out or leaving the
 * demo can land), "browser" for the other public pages (guide, pricing,
 * legal), which open in the default browser, or null for app pages.
 * @param {string} raw
 * @param {string | undefined} [override]
 * @returns {"sign-in" | "browser" | null}
 */
function marketingTarget(raw, override) {
  const url = parse(raw);
  if (!url || !isAppUrl(raw, override)) return null;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const base = baseOrigin(override);
  const apex = override ? url.host === base.host || /^[\d.]+$/.test(url.hostname) || url.hostname === "localhost" : url.hostname === APEX;
  if (path === "/" && apex) return "sign-in";
  if (/^\/(about|contact|pricing|privacy|terms|security|help|features|doc)(\/|$|\.)/.test(path)) return "browser";
  return null;
}

/**
 * A desktop release asset hosted on GitHub Releases for this repo.
 * @param {string} raw
 */
function isGitHubReleaseUrl(raw) {
  const url = parse(raw);
  if (!url || url.protocol !== "https:" || url.hostname !== "github.com") return false;
  if (/%(2e|2f|5c)/i.test(url.pathname) || url.pathname.includes("\\")) return false;
  const prefix = `/${GITHUB_REPO}/releases/download/`;
  if (!url.pathname.startsWith(prefix)) return false;
  const rest = url.pathname.slice(prefix.length);
  const parts = rest.split("/");
  if (parts.length !== 2) return false;
  const [tag, file] = parts;
  return !!tag && !!file && !tag.includes("..") && !file.includes("..");
}

/**
 * Only dedicated installer paths under `/files/`, never arbitrary tenant uploads
 * (`/files/t/<tenantId>/photo|invoice|branding|tax|export/...`).
 * @param {string} pathname
 */
function isInstallerFilePath(pathname) {
  if (/%(2e|2f|5c)/i.test(pathname) || pathname.includes("\\")) return false;
  if (/^\/files\/app\/[^/]+$/.test(pathname)) return !pathname.includes("..");
  if (/^\/files\/t\/platform\/app\/[A-Za-z0-9-]{8,64}$/.test(pathname)) return true;
  if (/^\/files\/github-release\/desktop-v[^/]+\/[^/]+$/.test(pathname)) return !pathname.includes("..");
  return false;
}

/**
 * An installer file URL hosted on the Nidus app origin (or the development
 * files origin when running unpackaged).
 * @param {string} raw
 * @param {string | undefined} [override]
 * @param {string | undefined} [devFiles]
 */
function isInstallerFileUrl(raw, override, devFiles) {
  const url = parse(raw);
  if (!url || !isInstallerFilePath(url.pathname)) return false;
  if (isAppUrl(raw, override)) return true;
  if (devFiles) {
    const devOrigin = parse(devFiles);
    if (devOrigin && url.origin === devOrigin.origin) return true;
  }
  return false;
}

/**
 * Allowed desktop update sources: verified GitHub Releases assets for this repo
 * or dedicated installer-only `/files/` URLs.
 * @param {string} raw
 * @param {string | undefined} [override]
 * @param {string | undefined} [devFiles]
 */
function isUpdateUrl(raw, override, devFiles) {
  return isGitHubReleaseUrl(raw) || isInstallerFileUrl(raw, override, devFiles);
}

/**
 * Sanitizes a renderer-supplied notification path and resolves it strictly on
 * a trusted Nidus app origin (falling back to `/inbox` for protocol-relative
 * `//evil.com` or `/\evil.com` paths, and ignoring `data:` offline URLs).
 * @param {unknown} rawPath
 * @param {string} currentUrl
 * @param {string | undefined} savedLastUrl
 * @param {string | undefined} [override]
 * @returns {string | null}
 */
function notificationUrl(rawPath, currentUrl, savedLastUrl, override) {
  const pathStr = typeof rawPath === "string" ? rawPath : "";
  const safePath =
    pathStr.startsWith("/") && !pathStr.startsWith("//") && !pathStr.startsWith("/\\")
      ? pathStr
      : "/inbox";
  const base = isAppUrl(currentUrl, override)
    ? new URL(currentUrl).origin
    : new URL(startUrl(savedLastUrl, override)).origin;
  const resolved = new URL(safePath, base).toString();
  return isAppUrl(resolved, override) ? resolved : null;
}

module.exports = {
  marketingTarget, APEX, DEFAULT_START, GITHUB_REPO, isAppUrl, isGitHubReleaseUrl, isInstallerFileUrl, isUpdateUrl, isSignInUrl, staysInWindow, keepsNavigation, keepsRedirect, notificationUrl, opensExternally, startUrl, worthRemembering };
