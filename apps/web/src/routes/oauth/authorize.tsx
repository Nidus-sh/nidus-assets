import { api } from "@itam/convex/api";
import { API_SCOPE_LABELS, readConvexError, type ApiScope } from "@itam/shared";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ShieldCheck, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { CheckField } from "~/components/check-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { signInRedirectSearch } from "~/lib/sign-in-company";

type AuthorizeSearch = {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  scope?: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  resource?: string;
};

function readStr(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function buildReturnPath(search: AuthorizeSearch): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === "string" && value) params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `/oauth/authorize?${qs}` : "/oauth/authorize";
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
  const search = Route.useSearch();
  const approve = useMutation(api.mcpOAuth.approveAuthorization);
  const [selected, setSelected] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const missingParams =
    !search.client_id ||
    !search.redirect_uri ||
    !search.code_challenge ||
    (search.response_type && search.response_type !== "code");

  const info = useQuery(
    api.mcpOAuth.describeAuthorization,
    missingParams
      ? "skip"
      : {
          clientId: search.client_id!,
          redirectUri: search.redirect_uri!,
          codeChallenge: search.code_challenge!,
          ...(search.code_challenge_method ? { codeChallengeMethod: search.code_challenge_method } : {}),
          ...(search.scope ? { scope: search.scope } : {}),
        },
  );

  useEffect(() => {
    if (info?.ok && selected === null) {
      setSelected([...info.defaultScopes]);
    }
  }, [info, selected]);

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
      setSubmitError(readConvexError(error, "Could not authorize this connection."));
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center px-4 py-10">
      <div className="space-y-6 rounded-2xl border bg-card p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
            <Sparkles className="size-5" />
          </span>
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
        ) : info === undefined ? (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Spinner /> Checking your workspace and permissions…
          </div>
        ) : !info.ok ? (
          <Alert variant="destructive">
            <AlertTitle>Cannot authorize</AlertTitle>
            <AlertDescription>{info.error}</AlertDescription>
          </Alert>
        ) : (
          <>
            <div className="space-y-1.5 rounded-xl border bg-muted/40 p-4 text-sm">
              <p>
                <span className="font-semibold">{info.client.name}</span> wants to connect to{" "}
                <span className="font-semibold">{info.company.name}</span>.
              </p>
              <p className="text-xs text-muted-foreground">
                Signed in as {info.user.name}
                {info.user.email ? ` (${info.user.email})` : ""}. Access follows your role and location scope, and every action is logged in the audit log.
              </p>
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
