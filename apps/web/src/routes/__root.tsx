/// <reference types="vite/client" />
import { useCspNonce } from "~/lib/csp-nonce";
import {
  ConvexBetterAuthProvider,
  type AuthClient,
} from "@convex-dev/better-auth/react";
import type { ConvexQueryClient } from "@convex-dev/react-query";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  Scripts,
  useRouteContext,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { companyCookieDomain, type HostResolution } from "@itam/shared";
import { createIsomorphicFn, createServerFn } from "@tanstack/react-start";
import { themeInitScript } from "~/components/theme-toggle";
import { Toaster } from "~/components/ui/sonner";
import { TooltipProvider } from "~/components/ui/tooltip";
import { capturePageview, initAnalytics } from "~/lib/analytics";
import { authClient } from "~/lib/auth-client";
import { getToken } from "~/lib/auth-server";
import { apexFromEnv, resolveBrowserHost } from "~/lib/company-host";
import { getClientRootAuth, seedClientRootAuth } from "~/lib/root-context-cache";
import { DEFAULT_ICON_LINKS, companyIconLinks } from "~/lib/favicon";
import { PwaRoot } from "~/components/pwa";
import { PWA_BACKGROUND_DARK, PWA_BACKGROUND_LIGHT } from "~/lib/pwa-manifest";
import { THEME_COLOR_META_ID } from "~/lib/pwa-client";
import { SITE_NAME, shouldIndex } from "~/lib/seo";
import appCss from "~/styles/app.css?url";
import { desktopInitScript, desktopKindFromUserAgent } from "~/lib/desktop";
import { prefetchSignupOpen } from "~/lib/signup-cta";

const getAuth = createServerFn({ method: "GET" }).handler(async () => {
  return await getToken();
});

const readHost = createServerFn({ method: "GET" }).handler(async (): Promise<HostResolution> => {
  const { getRequestHost, getRequestUrl, setCookie, setResponseHeader } = await import("@tanstack/react-start/server");
  const { resolveHostWithPreview } = await import("@itam/shared");
  const host = getRequestHost();
  const url = getRequestUrl();
  const apex = apexFromEnv();
  const resolved = resolveHostWithPreview(host, url.search, apex);
  const domain = companyCookieDomain(host, apex);
  const secure = url.protocol === "https:";
  const cookie = {
    path: "/",
    sameSite: "lax" as const,
    httpOnly: false,
    secure,
    ...(domain ? { domain } : {}),
  };
  if (resolved.kind === "company") {
    setCookie("itam_company", resolved.slug, cookie);
  } else if (resolved.kind === "apex" || resolved.kind === "platform") {
    setCookie("itam_company", "", { ...cookie, maxAge: 0 });
  }
  // Only apex marketing pages are indexable. Company subdomains, /platform,
  // and every app route ask crawlers to stay out.
  if (!shouldIndex(resolved.kind, url.pathname)) {
    setResponseHeader("X-Robots-Tag", "noindex, nofollow");
  }
  return resolved;
});

/** The request's user agent on the server, the browser's own in the browser (the same string). */
const readUserAgent = createIsomorphicFn()
  .server(async () => {
    const { getRequestHeader } = await import("@tanstack/react-start/server");
    return getRequestHeader("user-agent") ?? "";
  })
  .client(async () => navigator.userAgent);

function iconLinksFor(host: HostResolution | undefined) {
  return host?.kind === "company" ? companyIconLinks(host.slug) : DEFAULT_ICON_LINKS.map((link) => ({ ...link }));
}

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
  convexQueryClient: ConvexQueryClient;
}>()({
  // Typed loosely on purpose: reading the inferred root context here makes the
  // root route's own context type circular.
  head: ({ match }: { match: { context: unknown } }) => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "color-scheme", content: "light dark" },
      { title: `${SITE_NAME} · Built by IT, for IT` },
      {
        name: "description",
        content:
          "Nidus is a white-label platform for IT teams, starting with asset and inventory management. Each company has its own subdomain.",
      },
      { property: "og:site_name", content: SITE_NAME },
      // Installed-app (PWA) chrome. theme-color itself is rendered by
      // RootComponent so it can follow light/dark and the company tint.
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "default" },
      { name: "apple-mobile-web-app-title", content: SITE_NAME },
      { name: "application-name", content: SITE_NAME },
      { name: "format-detection", content: "telephone=no" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      // Company hosts get their own tab icon on the first server render (the
      // route falls back to the Nidus icon); everything else uses the defaults.
      ...iconLinksFor((match.context as { hostResolution?: HostResolution } | undefined)?.hostResolution),
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Source+Sans+3:wght@400;500;600;700&display=swap",
      },
    ],
  }),
  beforeLoad: async ({ context, location }) => {
    if (typeof window !== "undefined") {
      const cached = getClientRootAuth();
      const token = cached.known ? cached.token : await getAuth();
      if (!cached.known) {
        seedClientRootAuth(token);
      }
      const hostResolution = resolveBrowserHost(window.location.host, location.searchStr ?? window.location.search);
      return {
        isAuthenticated: cached.known ? cached.isAuthenticated : !!token,
        token,
        hostResolution,
        desktopKind: desktopKindFromUserAgent(navigator.userAgent),
      };
    }
    const [token, hostResolution, userAgent] = await Promise.all([
      getAuth(),
      readHost(),
      readUserAgent(),
    ]);
    if (token) {
      context.convexQueryClient.serverHttpClient?.setAuth(token);
    }
    return {
      isAuthenticated: !!token,
      token,
      hostResolution,
      desktopKind: desktopKindFromUserAgent(userAgent),
    };
  },
  // The marketing site's CTAs depend on whether signup is open; fetch it on
  // the server so they don't swap from "Request access" after hydration.
  loader: async ({ context }) => {
    if (context.hostResolution.kind === "apex") {
      await prefetchSignupOpen(context.queryClient);
    }
  },
  component: RootComponent,
});

/** Before first paint: browser chrome matches the light or dark page background. */
function themeColorInitScript() {
  return `(function(){try{var m=document.getElementById(${JSON.stringify(THEME_COLOR_META_ID)});if(m&&document.documentElement.classList.contains("dark"))m.setAttribute("content",${JSON.stringify(PWA_BACKGROUND_DARK)});}catch(e){}})();`;
}

function RootComponent() {
  const context = useRouteContext({ from: Route.id });
  if (typeof window !== "undefined") {
    seedClientRootAuth(context.token, context.isAuthenticated);
  }
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const nonce = useCspNonce();
  useEffect(() => {
    void initAnalytics().then(() => capturePageview(pathname));
  }, [pathname]);
  return (
    <ConvexBetterAuthProvider
      client={context.convexQueryClient.convexClient}
      authClient={authClient as unknown as AuthClient}
      initialToken={context.token}
    >
      <html lang="en" data-desktop={context.desktopKind ?? undefined} suppressHydrationWarning>
        <head>
          <meta id={THEME_COLOR_META_ID} name="theme-color" content={PWA_BACKGROUND_LIGHT} suppressHydrationWarning />
          <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: themeInitScript() + themeColorInitScript() + desktopInitScript() }} />
          <HeadContent />
        </head>
        <body>
          {/* The desktop app's window-drag strip (hidden in a browser; see app.css). */}
          <div aria-hidden className="desktop-titlebar" />
          <TooltipProvider>
            <Outlet />
            <Toaster />
            <PwaRoot pathname={pathname} />
          </TooltipProvider>
          <Scripts />
        </body>
      </html>
    </ConvexBetterAuthProvider>
  );
}
