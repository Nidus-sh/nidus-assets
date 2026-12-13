import { ConvexQueryClient } from "@convex-dev/react-query";
import { api } from "@itam/convex/api";
import {
  extractCompanyFromAssetsPath,
  isAssetsAppHost,
  isCompanyRewriteInputPath,
  isCompanySlug,
  isTenantScopedAppPath,
  setErrorReporter,
} from "@itam/shared";
import { QueryClient, notifyManager } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { DefaultCatchBoundary } from "~/components/default-catch-boundary";
import { NotFound } from "~/components/not-found";
import { apexFromEnv } from "~/lib/company-host";
import { requestCspNonce } from "~/lib/csp-nonce";
import { routeTree } from "./routeTree.gen";

/** Client-only company slug used by router.rewrite.output once AccessGate knows the company. */
let clientCompanySlug: string | null = null;

export function setActiveCompanyPathSlug(slug: string | null) {
  clientCompanySlug = slug && isCompanySlug(slug) ? slug : null;
}

function shouldUsePathCompanyPrefix(hostname: string): boolean {
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".workers.dev")) {
    return true;
  }
  return isAssetsAppHost(hostname, apexFromEnv());
}

export function getRouter() {
  if (typeof document !== "undefined") {
    notifyManager.setScheduler(window.requestAnimationFrame);
  }

  const convexUrl = import.meta.env.VITE_CONVEX_URL;
  if (!convexUrl) {
    throw new Error("VITE_CONVEX_URL is not set");
  }

  // Per-router company slug captured from `/<company>/...` on SSR or browser navigation.
  let requestCompanySlug: string | null = null;

  // The server render hands the browser a fresh Convex token (`initialToken` in __root.tsx). Reuse it
  // once the server confirms it, instead of fetching another at once: that second token re-ran every
  // authenticated query and added a round trip before pages filled in, which slow networks felt most.
  const convexQueryClient = new ConvexQueryClient(convexUrl, { initialAuthTokenReuse: true });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: convexQueryClient.hashFn(),
        queryFn: convexQueryClient.queryFn(),
      },
    },
  });
  convexQueryClient.connect(queryClient);

  if (typeof window !== "undefined") {
    // Every error code a person is shown is recorded once, so an operator can look it up.
    setErrorReporter((report) => {
      void convexQueryClient.convexClient
        .mutation(api.clientErrors.report, {
          ...report,
          path: window.location.pathname.slice(0, 300),
          host: window.location.host,
          userAgent: navigator.userAgent.slice(0, 300),
        })
        .catch(() => undefined);
    });
  }

  const router = createRouter({
    routeTree,
    defaultPreload: "intent",
    context: { queryClient, convexQueryClient },
    scrollRestoration: true,
    defaultErrorComponent: DefaultCatchBoundary,
    defaultNotFoundComponent: NotFound,
    // Keep `/<company>/...` in the browser URL bar on `assets.nidus.sh` and `localhost`
    // while matching all existing `/_app/*` routes internally.
    rewrite: {
      input: ({ url }) => {
        if (!shouldUsePathCompanyPrefix(url.hostname)) {
          return undefined;
        }
        const match = extractCompanyFromAssetsPath(url.pathname);
        if (!match || !isCompanyRewriteInputPath(match.restPath)) {
          return undefined;
        }
        requestCompanySlug = match.slug;
        if (typeof window !== "undefined") {
          clientCompanySlug = match.slug;
        }
        const next = new URL(url.href);
        next.pathname = match.restPath;
        return next;
      },
      output: ({ url }) => {
        const slug = typeof window !== "undefined" ? (clientCompanySlug ?? requestCompanySlug) : requestCompanySlug;
        if (!slug || !shouldUsePathCompanyPrefix(url.hostname)) {
          return undefined;
        }
        if (!isTenantScopedAppPath(url.pathname)) {
          return undefined;
        }
        if (url.pathname === `/${slug}` || url.pathname.startsWith(`/${slug}/`)) {
          return undefined;
        }
        const next = new URL(url.href);
        next.pathname = `/${slug}${url.pathname}`;
        return next;
      },
    },
    // The page CSP allows only scripts that carry this response's nonce (src/start.ts).
    ssr: { nonce: requestCspNonce() },
  });

  setupRouterSsrQueryIntegration({
    router,
    queryClient,
  });

  return router;
}
