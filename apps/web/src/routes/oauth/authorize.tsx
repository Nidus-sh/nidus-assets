import { api } from "@itam/convex/api";
import { API_SCOPE_LABELS, readConvexError, type ApiScope } from "@itam/shared";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useAction, useConvexAuth, useMutation, useQuery_experimental as useQueryState } from "convex/react";
import { LogOut, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CheckField } from "~/components/check-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { authClient } from "~/lib/auth-client";
import { buildReturnPath, consentSession, needsOAuthSignIn, type AuthorizeSearch } from "~/lib/oauth-consent";
import { clearClientRootAuth } from "~/lib/root-context-cache";
import { signInRedirectSearch } from "~/lib/sign-in-company";
import { signOutAndGo } from "~/lib/sign-out";

function readStr(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export const Route = createFileRoute("/oauth/authorize")({
  validateSearch: (raw: Record<string, unknown>): AuthorizeSearch => ({
    ...(readStr(raw.client_id) ? { client_id: readStr(raw.client_id) } : {}),
    ...(readStr(raw.redirect_uri) ? { redirect_uri: readStr(raw.redirect_uri) } : {}),
    ...(readStr(raw.response_type) ? { response_type: readStr(raw.response_type) } : {}),
    ...(readStr(raw.scope) ? { scope: readStr(raw.scope) } : {}),
    ...(readStr(raw.state) ? { state: readStr(raw.state) } : {}),
    ...(readStr(raw.code_challenge) ? { code_challenge: readStr(raw.code_challenge) } : {}),
    ...(readStr(raw.code_challenge_method) ? { code_challenge_method: readStr(raw.code_challenge_method) } : {}),
    ...(readStr(raw.resource) ? { resource: readStr(raw.resource) } : {}),
  }),
  beforeLoad: ({ context, search }) => {
    if (!context.isAuthenticated) {
      throw redirect({
        to: "/sign-in",
        search: signInRedirectSearch(context.hostResolution, buildReturnPath(search)),
      });
    }
  },
  head: () => ({ meta: [{ title: "Authorize connection · Nidus" }] }),
  component: OAuthAuthorizePage,
});

function OAuthAuthorizePage() {
  // This route sits outside AccessGate. Wait for the browser's Convex session
  // before mounting any query that requires a company user.
  const session = consentSession(useConvexAuth());
  if (session === "loading") {
    return (
      <main className="flex min-h-dvh items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner /> Checking your Nidus session…
      </main>
    );
  }
  if (session === "sign-in") return <ReturnToSignIn />;
  return <AuthorizationForm />;
}

function ReturnToSignIn({ clearCookie = false }: { clearCookie?: boolean }) {
  const { hostResolution } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    const go = async () => {
      if (clearCookie) {
        // Clear any revoked/stale Better Auth cookie before returning to /sign-in.
        await authClient.signOut().catch(() => undefined);
      }
      // Otherwise /sign-in can immediately bounce back using the stale SSR token.
      clearClientRootAuth();
      if (!active) return;
      await navigate({
        replace: true,
        to: "/sign-in",
        search: signInRedirectSearch(hostResolution, buildReturnPath(search)),
      });
    };
    void go();
    return () => {
      active = false;
    };
  }, [clearCookie, hostResolution, navigate, search]);

  return (
    <main className="flex min-h-dvh items-center justify-center gap-2 text-sm text-muted-foreground">
      <Spinner /> Redirecting to sign in…
    </main>
  );
}

function AuthorizationForm() {
  const search = Route.useSearch();
  const approve = useMutation(api.mcpOAuth.approveAuthorization);
  const resolveCimd = useAction(api.mcpOAuth.resolveCimdClient);
  const [selected, setSelected] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [cimdState, setCimdState] = useState<{ status: "idle" | "loading" | "error"; error?: string }>({ status: "idle" });
  const cimdAttemptedFor = useRef<string | null>(null);

  const missingParams =
    !search.client_id ||
    !search.redirect_uri ||
    !search.code_challenge ||
    (search.response_type && search.response_type !== "code");

  const description = useQueryState({
    query: api.mcpOAuth.describeAuthorization,
    args: missingParams || switching || sessionExpired
      ? "skip"
      : {
          clientId: search.client_id!,
          redirectUri: search.redirect_uri!,
          codeChallenge: search.code_challenge!,
          ...(search.code_challenge_method ? { codeChallengeMethod: search.code_challenge_method } : {}),
          ...(search.scope ? { scope: search.scope } : {}),
        },
  });
  const info = description.status === "success" ? description.data : undefined;

  const needsCimdFetch = Boolean(info && !info.ok && "needsCimdFetch" in info && info.needsCimdFetch);

  useEffect(() => {
    if (!needsCimdFetch || !search.client_id || cimdAttemptedFor.current === search.client_id) return;
    cimdAttemptedFor.current = search.client_id;
    let cancelled = false;
    setCimdState({ status: "loading" });
    void resolveCimd({ clientId: search.client_id })
      .then((res) => {
        if (cancelled) return;
        if (res.ok) setCimdState({ status: "idle" });
        else setCimdState({ status: "error", error: res.error });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (needsOAuthSignIn(error)) {
          setSessionExpired(true);
          return;
        }
        setCimdState({ status: "error", error: readConvexError(error, "Could not fetch application metadata.") });
      });
    return () => {
      cancelled = true;
    };
  }, [needsCimdFetch, resolveCimd, search.client_id]);

  useEffect(() => {
    if (info?.ok && selected === null) {
      setSelected([...info.defaultScopes]);
    }
  }, [info, selected]);

  async function onSwitchAccount() {
    if (switching || busy) return;
    setSwitching(true);
    const returnTo = buildReturnPath(search);
    const ok = await signOutAndGo(`/sign-in?redirect=${encodeURIComponent(returnTo)}`);
    if (!ok) setSwitching(false);
  }

  function finishWithRedirect(params: Record<string, string>) {
    if (!search.redirect_uri) return;
    const target = new URL(search.redirect_uri);
    for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v);
    if (search.state) target.searchParams.set("state", search.state);
    window.location.assign(target.toString());
  }

  async function onApprove() {
    if (!info?.ok || !selected?.length || busy) return;
    setBusy(true);
    setSubmitError("");
    try {
      const { code } = await approve({
        clientId: info.client.clientId,
        redirectUri: search.redirect_uri!,
        codeChallenge: search.code_challenge!,
        ...(search.code_challenge_method ? { codeChallengeMethod: search.code_challenge_method } : {}),
        scopes: selected,
        ...(search.resource ? { resource: search.resource } : {}),
      });
      finishWithRedirect({ code });
    } catch (error) {
      if (needsOAuthSignIn(error)) {
        setSessionExpired(true);
        return;
      }
      setSubmitError(readConvexError(error, "Could not authorize this connection."));
      setBusy(false);
    }
  }

  if (sessionExpired) return <ReturnToSignIn clearCookie />;
  if (description.status === "error") {
    if (needsOAuthSignIn(description.error)) return <ReturnToSignIn clearCookie />;
    throw description.error;
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center px-4 py-10">
      <div className="space-y-6 rounded-2xl border bg-card p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <img
            src="/android-chrome-192.png"
            alt="Nidus"
            className="size-10 shrink-0 rounded-xl border border-border/60"
          />
          <div className="min-w-0 leading-tight">
            <h1 className="text-lg font-semibold">Sign in with Nidus</h1>
            <p className="text-xs text-muted-foreground">OAuth 2.1 connection for MCP</p>
          </div>
        </div>

        {missingParams ? (
          <Alert variant="destructive">
            <AlertTitle>Invalid authorization request</AlertTitle>
            <AlertDescription>
              This connection link is missing required OAuth 2.1 parameters (client_id, redirect_uri, or PKCE code_challenge).
            </AlertDescription>
          </Alert>
        ) : info === undefined || (needsCimdFetch && cimdState.status !== "error") ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Spinner /> {needsCimdFetch ? "Loading application details…" : "Checking your workspace and permissions…"}
          </div>
        ) : !info.ok ? (
          <div className="space-y-4">
            <Alert variant="destructive">
              <AlertTitle>Cannot authorize</AlertTitle>
              <AlertDescription>{cimdState.status === "error" && cimdState.error ? cimdState.error : info.error}</AlertDescription>
            </Alert>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/40 p-3 text-xs text-muted-foreground">
              <span>
                Signed in as <strong className="text-foreground">{info.user.name}</strong> in{" "}
                <strong className="text-foreground">{info.company.name}</strong>.
              </span>
              <Button type="button" size="sm" variant="outline" disabled={switching} onClick={() => void onSwitchAccount()}>
                {switching ? <Spinner /> : <LogOut className="size-3.5" />}
                Switch account
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="space-y-2 rounded-xl border bg-muted/40 p-4 text-sm">
              <p>
                <span className="font-semibold">{info.client.name}</span> wants to connect to{" "}
                <span className="font-semibold">{info.company.name}</span>.
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  Signed in as {info.user.name}
                  {info.user.email ? ` (${info.user.email})` : ""}. Access follows your role and location scope, and every action is logged in the audit log.
                </p>
                <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={switching || busy} onClick={() => void onSwitchAccount()}>
                  {switching ? <Spinner /> : <LogOut className="size-3.5" />}
                  Switch account
                </Button>
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium">Permissions to grant</p>
                <div className="flex gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSelected(info.allowedScopes.filter((s) => s.endsWith(".read")))}
                  >
                    Read-only
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSelected([...info.allowedScopes])}
                  >
                    All permitted
                  </Button>
                </div>
              </div>
              <div className="flex max-h-60 flex-col gap-2 overflow-y-auto rounded-xl border p-3">
                {info.allowedScopes.map((scope) => (
                  <CheckField
                    key={scope}
                    id={`oauth-scope-${scope}`}
                    label={API_SCOPE_LABELS[scope as ApiScope] ?? scope}
                    checked={(selected ?? []).includes(scope)}
                    onCheckedChange={(checked) =>
                      setSelected((current) => {
                        const list = current ?? [];
                        return checked ? [...new Set([...list, scope])] : list.filter((v) => v !== scope);
                      })
                    }
                  />
                ))}
              </div>
            </div>

            {submitError ? (
              <Alert variant="destructive">
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => finishWithRedirect({ error: "access_denied", error_description: "User cancelled." })}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={busy || !(selected && selected.length > 0)}
                onClick={() => void onApprove()}
              >
                {busy ? <Spinner /> : <ShieldCheck className="size-4" />}
                Allow access
              </Button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
