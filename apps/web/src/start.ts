import {
  companyCookieDomain,
  extractCompanyFromAssetsPath,
  isAssetsAppHost,
  legacySubdomainRedirectUrl,
} from "@itam/shared";
import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { apexFromEnv, requestHost } from "~/lib/company-host";
import { createCspNonce, withSecurityHeaders } from "~/lib/security-headers";

/** Server functions only accept same-origin calls (Start's default, kept now that this file exists). */
const csrf = createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === "serverFn" });

/**
 * Phase 1 suite routing:
 * 1. When VITE_LEGACY_SUBDOMAIN_REDIRECT="true", 301-redirect `<company>.nidus.sh/*`
 *    to `assets.nidus.sh/<company>/*` so bookmarks and printed QR labels never break.
 * 2. On `assets.nidus.sh/<company>(/<rest>)`, pin `itam_company=<company>` in the
 *    shared cookie and redirect to `<rest>` so all existing app routes work unchanged.
 */
const assetsPathRouting = createMiddleware().server(async ({ next, request, pathname }) => {
  if (request.method === "GET" || request.method === "HEAD") {
    const apex = apexFromEnv();
    const url = new URL(request.url);
    const host = requestHost(request) || url.host;
    const isLoopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    const isPreviewWorker = url.hostname.endsWith(".workers.dev");

    if (import.meta.env.VITE_LEGACY_SUBDOMAIN_REDIRECT === "true") {
      const target = legacySubdomainRedirectUrl(request.url, apex);
      if (target) {
        return new Response(null, {
          status: 301,
          headers: { location: target },
        });
      }
    }

    if (isAssetsAppHost(host, apex) || isLoopback || isPreviewWorker) {
      const match = extractCompanyFromAssetsPath(pathname);
      if (match) {
        const domain = companyCookieDomain(host, apex);
        const cookieParts = [
          `itam_company=${encodeURIComponent(match.slug)}`,
          "Path=/",
          "SameSite=Lax",
        ];
        if (url.protocol === "https:") cookieParts.push("Secure");
        if (domain) cookieParts.push(`Domain=${domain}`);
        const setCookieHeader = cookieParts.join("; ");

        // Bare `/<company>` or `/<company>/` redirects to `/<company>/dashboard` (keeping `/<company>` in the URL).
        const bareCompanyPath = pathname === `/${match.slug}` || pathname === `/${match.slug}/`;
        if (bareCompanyPath) {
          const target = new URL(`/${match.slug}/dashboard${url.search}`, url.origin);
          return new Response(null, {
            status: 302,
            headers: {
              location: target.toString(),
              "set-cookie": setCookieHeader,
            },
          });
        }

        // Otherwise keep `/<company>/...` in the URL bar and let TanStack Router rewrite handle it.
        const result = await next();
        const headers = new Headers(result.response.headers);
        headers.append("set-cookie", setCookieHeader);
        result.response = new Response(result.response.body, {
          status: result.response.status,
          statusText: result.response.statusText,
          headers,
        });
        return result;
      }
    }
  }
  return await next();
});

/**
 * Every Worker response (pages, server functions, /api, /scim, /files) gets the
 * security headers. A page also gets a nonce: the router puts it on its own
 * scripts (`ssr.nonce` in router.tsx) and the CSP allows only those.
 * Vite's dev server injects scripts without a nonce, so dev keeps the short CSP.
 */
const securityHeaders = createMiddleware().server(async ({ next, request, pathname }) => {
  const cspNonce = import.meta.env.DEV ? undefined : createCspNonce();
  const result = await next({ context: { cspNonce } });
  const html = result.response.headers.get("content-type")?.includes("text/html") ?? false;
  result.response = withSecurityHeaders(result.response, new URL(request.url).protocol, {
    nonce: html ? cspNonce : undefined,
    file: pathname.startsWith("/files/"),
  });
  return result;
});

export const startInstance = createStart(() => ({
  requestMiddleware: [assetsPathRouting, csrf, securityHeaders],
}));
