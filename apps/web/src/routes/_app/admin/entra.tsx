import { SAAS_SETUP } from "@itam/shared";
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ConvexError } from "convex/values";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { DirectorySyncCard } from "~/components/directory-sync-card";
import { SsoAddonNotice } from "~/components/sso-addon-notice";
import { Textarea } from "~/components/ui/textarea";
import { PageHeader } from "~/components/page-kit";
import { SettingsSection } from "~/components/settings-section";

export const Route = createFileRoute("/_app/admin/entra")({
  component: EntraSettingsPage,
});

function EntraSettingsPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const ssoAddonEnabled = access?.company?.ssoAddonEnabled;
  const showSsoNotice = access !== undefined && ssoAddonEnabled === false;
  const settings = useQuery(api.entraConfig.getSettings, allowed && !showSsoNotice ? {} : "skip");

  if (access === undefined || (allowed && !showSsoNotice && settings === undefined)) {
    return <PageSkeleton variant="settings" label="Loading Entra settings…" />;
  }
  if (allowed && showSsoNotice) {
    return <SsoAddonNotice />;
  }
  if (!allowed || !settings) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>
          Entra sign-in settings require the Admin role. Your current roles do not include it.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <EntraSettingsForm
        key={`${settings.source}:${settings.updatedAt ?? "none"}:${settings.clientSecretUpdatedAt ?? "none"}`}
        settings={settings}
      />
      <DirectorySyncCard />
      {access?.permissions.includes("discovery.read") ? (
        <SettingsSection title="SaaS discovery" description={SAAS_SETUP}>
          <div className="rounded-xl border bg-card p-5">
            <Button asChild variant="outline">
              <Link to="/discovery" search={{ view: "saas" }}>Manage SaaS discovery</Link>
            </Button>
          </div>
        </SettingsSection>
      ) : null}
    </div>
  );
}

function EntraSettingsForm({
  settings,
}: {
  settings: {
    source: "database" | "environment" | "unconfigured";
    tenantId: string | null;
    clientId: string | null;
    authority: string;
    scopes: string[];
    clientSecretConfigured: boolean;
    clientSecretLast4: string | null;
    clientSecretUpdatedAt: number | null;
    updatedAt: number | null;
    redirectUri: string | null;
    redirectUris: string[];
    problem: string | null;
  };
}) {
  const update = useMutation(api.entraConfig.updateSettings);
  const [tenantId, setTenantId] = useState(settings.tenantId ?? "");
  const [clientId, setClientId] = useState(settings.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [authority, setAuthority] = useState(settings.authority);
  const [scopes, setScopes] = useState(settings.scopes.join("\n"));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const redirectUri = settings.redirectUri ?? "{SITE_URL}/api/auth/callback/microsoft";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Entra sign-in"
        description={<>Organization tenant, application id, and client secret used for new Microsoft sign-ins. Saving here takes effect without a Worker redeploy. The Better Auth session secret stays on the Convex deployment.</>}
      />
      {settings.problem ? (
        <Alert variant="destructive">
          <AlertTitle>Saved settings need attention</AlertTitle>
          <AlertDescription>{settings.problem}</AlertDescription>
        </Alert>
      ) : null}
      <SettingsSection title="Status" description={sourceDescription(settings.source)}>
        <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={settings.source === "database" ? "secondary" : "outline"}>
              {sourceLabel(settings.source)}
            </Badge>
            <Badge variant={settings.clientSecretConfigured ? "secondary" : "outline"}>
              {settings.clientSecretConfigured ? "Client secret configured" : "Client secret not saved"}
            </Badge>
            {settings.clientSecretLast4 ? (
              <span className="font-mono text-xs text-muted-foreground">
                Ending in {settings.clientSecretLast4}
              </span>
            ) : null}
          </div>
          <p className="text-muted-foreground">
            Settings updated {formatTime(settings.updatedAt)}. Secret updated{" "}
            {formatTime(settings.clientSecretUpdatedAt)}.
          </p>
          <div className="flex flex-col gap-2">
            <p>Redirect URIs for the Entra app registration (platform Web):</p>
            <ul className="flex flex-col gap-1">
              {(settings.redirectUris.length > 0 ? settings.redirectUris : [redirectUri]).map((uri) => (
                <li key={uri}>
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-all">{uri}</code>
                </li>
              ))}
            </ul>
          </div>
          <p className="max-w-2xl text-muted-foreground">
            Register each URI exactly. Microsoft does not accept a wildcard host such as
            https://*.nidus.sh. Sign-in on this company host and on the apex both need an
            entry. Grant admin consent for the scopes below. Optional claims:
            groups as Group ID, and email. Email is stored and is never used to authorize.
            Group mappings still use object IDs on{" "}
            <Link to="/admin/groups" className="underline underline-offset-4">
              Group mappings
            </Link>
            .
          </p>
        </div>
      </SettingsSection>
      <SettingsSection
        title="Application"
        description="Changing the tenant rejects tokens from the previous tenant on the next access refresh. Group mappings stay on the tenant they were saved with."
      >
        <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setPending(true);
              setError(null);
              const nextScopes = scopes
                .split(/[\s,]+/)
                .map((scope) => scope.trim())
                .filter(Boolean);
              const secret = clientSecret.trim();
              void update({
                tenantId,
                clientId,
                authority,
                scopes: nextScopes,
                ...(secret ? { clientSecret: secret } : {}),
              })
                .then(() => {
                  setClientSecret("");
                  toast.success("Entra sign-in settings saved");
                })
                .catch((caught: unknown) => {
                  setError(errorMessage(caught));
                })
                .finally(() => setPending(false));
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="tenant-id">Tenant ID</FieldLabel>
                <Input
                  id="tenant-id"
                  value={tenantId}
                  onChange={(event) => setTenantId(event.target.value)}
                  placeholder="00000000-0000-0000-0000-000000000000"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                />
                <FieldDescription>
                  Directory (tenant) GUID from the Entra overview. common, organizations,
                  and consumers are rejected.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="client-id">Application (client) ID</FieldLabel>
                <Input
                  id="client-id"
                  value={clientId}
                  onChange={(event) => setClientId(event.target.value)}
                  placeholder="00000000-0000-0000-0000-000000000000"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="client-secret">Client secret</FieldLabel>
                <Input
                  id="client-secret"
                  type="password"
                  value={clientSecret}
                  onChange={(event) => setClientSecret(event.target.value)}
                  placeholder={
                    settings.clientSecretConfigured
                      ? "Leave blank to keep the saved secret"
                      : "Paste the client secret"
                  }
                  autoComplete="new-password"
                  spellCheck={false}
                />
                <FieldDescription>
                  Write-only. The full secret is never shown again. An empty field keeps
                  the secret already saved in Nidus.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="authority">Authority</FieldLabel>
                <Input
                  id="authority"
                  value={authority}
                  onChange={(event) => setAuthority(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                />
                <FieldDescription>https://login.microsoftonline.com</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="scopes">Scopes</FieldLabel>
                <Textarea
                  id="scopes"
                  value={scopes}
                  onChange={(event) => setScopes(event.target.value)}
                  rows={6}
                  spellCheck={false}
                  className="min-h-24 font-mono"
                />
                <FieldDescription>
                  One scope per line. openid, profile, email, offline_access, User.Read,
                  and GroupMember.Read.All are required.
                </FieldDescription>
              </Field>
              {error ? (
                <Alert variant="destructive">
                  <AlertTitle>Settings were not saved</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}
              <Button type="submit" disabled={pending}>
                {pending ? "Saving…" : "Save Entra settings"}
              </Button>
            </FieldGroup>
          </form>
        </div>
      </SettingsSection>
    </div>
  );
}

function sourceLabel(source: "database" | "environment" | "unconfigured") {
  if (source === "database") return "Saved in Nidus";
  if (source === "environment") return "Bootstrap from environment";
  return "Not configured";
}

function sourceDescription(source: "database" | "environment" | "unconfigured") {
  if (source === "database") {
    return "New sign-ins use these saved settings. Microsoft environment variables are ignored.";
  }
  if (source === "environment") {
    return "Bootstrap only. Save to copy sign-in into Nidus. After that, MICROSOFT_TENANT_ID, MICROSOFT_CLIENT_ID, and MICROSOFT_CLIENT_SECRET are not required.";
  }
  return "No Entra app is configured. Save the tenant, application id, and client secret, or set the bootstrap environment variables for the first admin sign-in.";
}

function formatTime(value: number | null) {
  if (!value) return "not yet";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(value);
}

function errorMessage(caught: unknown) {
  if (caught instanceof ConvexError) {
    const data: unknown = caught.data;
    if (data && typeof data === "object" && "message" in data && typeof data.message === "string") {
      return data.message;
    }
  }
  return caught instanceof Error ? caught.message : "The Entra settings were rejected.";
}
