import { api } from "@itam/convex/api";
import { isAssetsAppHost, isCompanySlug, isTenantScopedAppPath, sanitizeReturnPath } from "@itam/shared";
import type { ReactNode } from "react";
import { useAction, useConvexAuth, useQuery } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, useLoaderData, useRouteContext, useRouterState } from "@tanstack/react-router";
import { effectiveColors } from "~/lib/brand-theme";
import { AppShell } from "~/components/app-shell";
import { ChangePasswordScreen } from "~/components/change-password-screen";
import { accessGateDecision, backgroundRefreshFailure, cleanRefreshError, revokedSessionAction } from "~/lib/access-gate-state";
import { authClient } from "~/lib/auth-client";
import { signOutAndGo } from "~/lib/sign-out";
import { signInRedirectSearch } from "~/lib/sign-in-company";
import { identifyAnalyticsUser } from "~/lib/analytics";
import { apexFromEnv } from "~/lib/company-host";
import { setActiveCompanyPathSlug } from "~/router";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { PageSkeleton } from "~/components/loading";
import { Skeleton } from "~/components/ui/skeleton";

export function AccessGate({ children }: { children: ReactNode }) {
  const { isLoading: authLoading, isAuthenticated } = useConvexAuth();
  // While the browser's Convex session attaches, render from the server's
  // snapshot (the same value the server rendered with), then switch to the
  // live query. The live query waits for auth so it never reports a
  // transient signed-out answer for a signed-in user.
  const snapshot = useLoaderData({ from: "/_app" }).accessSnapshot;
  const live = useQuery(api.authz.getMyAccess, authLoading ? "skip" : {});
  const access = authLoading ? snapshot : (live ?? snapshot);
  const { hostResolution } = useRouteContext({ from: "__root__" });
  const refresh = useAction(api.entra.refreshMyAccess);
  const href = useRouterState({ select: (state) => state.location.href });
  const returnTo = sanitizeReturnPath(href);
  const decision = accessGateDecision({
    authLoading,
    isAuthenticated,
    accessStatus: access?.status,
  });
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  // Retries outlive re-renders (access updates on reconnect); stop only on unmount.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const sessionRevoked = access?.status === "signed_out" && access.sessionRevoked === true;
  useEffect(() => {
    if (!sessionRevoked) {
      return;
    }
    void recoverRevokedSession();
  }, [sessionRevoked]);

  useEffect(() => {
    if (access?.status === "allowed" && access.user && access.company?.slug) {
      identifyAnalyticsUser(access.user.id, access.company.slug);
      const slug = access.company.slug;
      if (isCompanySlug(slug)) {
        setActiveCompanyPathSlug(slug);
        const isPathHost =
          window.location.hostname === "localhost" ||
          window.location.hostname === "127.0.0.1" ||
          window.location.hostname.endsWith(".workers.dev") ||
          isAssetsAppHost(window.location.hostname, apexFromEnv());
        if (
          isPathHost &&
          isTenantScopedAppPath(window.location.pathname) &&
          !window.location.pathname.startsWith(`/${slug}/`)
        ) {
          window.history.replaceState(
            window.history.state,
            "",
            `/${slug}${window.location.pathname}${window.location.search}${window.location.hash}`,
          );
        }
      }
    }
  }, [access?.status, access?.user, access?.company]);

  // A result is handled the same way wherever the refresh started: "synced"
  // clears the warning, "denied" and "error" show the server's reason.
  const applyResult = useCallback((result: { status: "synced" | "denied" | "error"; message?: string }) => {
    if (!mounted.current) return;
    setRefreshError(result.status === "synced" ? null : (result.message ?? "Access check failed."));
  }, []);
  const showThrown = useCallback((error: unknown) => {
    if (!mounted.current) return;
    setRefreshError(cleanRefreshError(error instanceof Error ? error.message : "Access check failed."));
  }, []);
  // Stable, so the shell's 15-minute timer is not restarted on every render.
  const refreshAccess = useCallback(() => {
    void refresh({}).then(applyResult, showThrown);
  }, [refresh, applyResult, showThrown]);

  useEffect(() => {
    // Wait for the browser's Convex session: with the server snapshot in hand,
    // `access` is known before the token attaches, and the action would run signed out.
    if (authLoading || access === undefined || access.status === "signed_out" || access.status === "password_change_required" || attempted) {
      return;
    }
    setAttempted(true);
    const status = access.status;
    const run = (attempt: number) => {
      void refresh({})
        .then((result) => {
          // "denied" (for example a platform operator session on a company page)
          // never turns into a role, so leave the spinner and show the reason.
          if (result.status !== "synced") applyResult(result);
        })
        .catch((error: unknown) => {
          if (!mounted.current) return;
          // A dropped websocket rejects the action; retry it instead of warning.
          const next = backgroundRefreshFailure({
            message: error instanceof Error ? error.message : "Access check failed.",
            attempt,
            accessStatus: status,
          });
          if (next.action === "retry") {
            setTimeout(() => {
              if (mounted.current) run(attempt + 1);
            }, next.delayMs);
          } else if (next.action === "show") {
            setRefreshError(next.message);
          }
        });
    };
    run(0);
  }, [access, attempted, authLoading, refresh, applyResult]);

  if (decision === "loading" || !access || (access.status === "pending" && !refreshError)) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-3 p-6">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-8 w-64" />
        <p className="text-sm text-muted-foreground">
          Checking your company role.
        </p>
      </main>
    );
  }

  if (decision === "signed-out") {
    return <Navigate to="/sign-in" search={signInRedirectSearch(hostResolution, returnTo)} />;
  }

  if (access.status === "password_change_required") {
    // Temporary password: nothing else loads until it is replaced.
    return <ChangePasswordScreen email={access.user?.email ?? null} />;
  }

  if (access.status !== "allowed" || !access.user) {
    const reason =
      refreshError ??
      access.user?.membershipSyncError ??
      "No Nidus role is assigned yet. Ask a company admin to assign one, or map an Entra group if your company uses single sign-on.";
    return <Navigate to="/access-denied" state={(prev) => ({ ...prev, accessReason: reason })} />;
  }

  return (
    <AppShell
      displayName={access.user.displayName}
      email={access.user.email}
      roles={access.roles.map((role) => role.name)}
      permissions={access.permissions}
      demo={"demo" in access && access.demo === true}
      company={access.company ? effectiveColors(access.company, access.appearance) : null}
      companyColors={access.company ? { primaryColor: access.company.primaryColor, accentColor: access.company.accentColor } : null}
      appearance={access.appearance ?? null}
      onRefreshAccess={refreshAccess}
    >
      {refreshError ? (
        <Alert className="mb-4">
          <AlertTitle>The last group refresh did not finish</AlertTitle>
          <AlertDescription className="flex flex-col gap-3">
            <span>{refreshError}</span>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setRefreshError(null);
                  refreshAccess();
                }}
              >
                Check again
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  void signOutAndGo("/sign-in");
                }}
              >
                Sign out
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      {authLoading ? (
        // The shell paints from the server snapshot, but page queries need the
        // browser's Convex session: mounting the page before it attaches sends
        // them unauthenticated ("Sign in required" on a hard load of a detail
        // page). Hold the page until auth settles; this is the same frame the
        // server renders, so hydration matches.
        <div data-testid="page-auth-pending">
          {/* Pick the page's likely shape from its URL; deterministic, so SSR and hydration agree. */}
          <PageSkeleton variant={pendingVariant(returnTo)} label="Signing you in" />
        </div>
      ) : (
        children
      )}
    </AppShell>
  );
}

const RELOAD_KEY = "itam:revoked-session-reload";

function readLastReload() {
  try {
    const raw = window.sessionStorage.getItem(RELOAD_KEY);
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** See revokedSessionAction: reload onto a newer session, or sign out. */
async function recoverRevokedSession() {
  const current = await authClient.getSession().catch(() => null);
  const now = Date.now();
  const action = revokedSessionAction({
    cookieSessionLive: Boolean(current?.data?.session),
    lastReloadAt: readLastReload(),
    now,
  });
  if (action === "reload") {
    try {
      window.sessionStorage.setItem(RELOAD_KEY, String(now));
    } catch {
      // Without storage the reload still works; the loop guard is best effort.
    }
    window.location.reload();
    return;
  }
  // Clears the cookie; the gate then sees a signed-out session and goes to sign-in.
  await authClient.signOut().catch(() => undefined);
}

/** The likely shape of the page at this path, for the auth-pending placeholder. */
function pendingVariant(path: string | null | undefined): "list" | "detail" | "settings" {
  const parts = (path ?? "").split("?")[0]!.split("/").filter(Boolean);
  const [section, child] = parts;
  if (section === "admin") return child === "audit" || (child === "users" && parts.length === 2) ? "list" : "settings";
  if (section === "profile" || section === "import" || section === "exports" || section === "scan") return "settings";
  return parts.length > 1 && child !== "new" ? "detail" : "list";
}
