import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { httpsRedirectResponse } from "~/lib/https-redirect";
import { createCspNonce, withSecurityHeaders } from "~/lib/security-headers";

/** Redirect plain HTTP traffic on non-loopback hosts to HTTPS before any route or cookie handling. */
const httpsRedirect = createMiddleware().server(async ({ next, request }) => {
  const redirect = httpsRedirectResponse(request);
  if (redirect) return redirect;
  return next();
});

/** Server functions only accept same-origin calls (Start's default, kept now that this file exists). */
const csrf = createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === "serverFn" });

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
  requestMiddleware: [httpsRedirect, csrf, securityHeaders],
}));
