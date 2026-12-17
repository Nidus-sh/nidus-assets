/**
 * Enforces HTTPS for non-loopback Worker requests before route handlers or
 * auth middleware run, so plain HTTP never receives route responses or
 * `Set-Cookie` headers.
 */
export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1"
  );
}

/**
 * Returns a `308 Permanent Redirect` to `https://` for any incoming `http:`
 * request whose hostname is not loopback, preserving host, path, and query
 * string and emitting no `Set-Cookie` headers. Returns `null` when the request
 * should proceed normally.
 */
export function httpsRedirectResponse(request: Request): Response | null {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || isLoopbackHostname(url.hostname)) {
    return null;
  }
  url.protocol = "https:";
  return new Response(null, {
    status: 308,
    headers: {
      Location: url.toString(),
    },
  });
}
