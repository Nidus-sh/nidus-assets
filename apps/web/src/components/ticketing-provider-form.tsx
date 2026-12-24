import { api } from "@itam/convex/api";
import { readConvexError, type TicketingProvider } from "@itam/shared";
import { useAction, useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingsSection } from "~/components/settings-section";
import { SwitchField } from "~/components/switch-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { TICKETING_PROVIDER_COPY, providerCredentialsReady } from "~/lib/ticketing";

export type TicketingProviderSettingsRow = {
  provider: TicketingProvider;
  label: string;
  enabled: boolean;
  source: "database" | "environment" | "unconfigured";
  fields: Record<string, string | null>;
  secretsConfigured: Record<string, boolean>;
  secretsLast4: Record<string, string | null>;
  ingestSince: number | null;
  updatedAt: number | null;
  problem: string | null;
  webhookPath: string | null;
  sidebarPath: string | null;
  sidebarToken: string | null;
  supportsCreate: boolean;
  supportsSidebar: boolean;
  supportsWebhook: boolean;
  lastSync: { status: string; startedAt?: number; finishedAt?: number | null; error: string | null } | null;
};

function siteUrl(path: string) {
  const base = (import.meta.env.VITE_CONVEX_SITE_URL ?? "").replace(/\/+$/, "");
  return `${base}${path}`;
}

export function TicketingProviderForm({
  settings,
  entitled,
  sampleAllowed,
  fixtureTags,
}: {
  settings: TicketingProviderSettingsRow;
  entitled: boolean;
  sampleAllowed?: boolean;
  fixtureTags?: { link: string; review: string; unknown: string };
}) {
  const save = useMutation(api.support.saveProviderSettings);
  const syncNow = useMutation(api.support.syncProviderNow);
  const testConnection = useAction(api.support.testProviderConnection);
  const copy = TICKETING_PROVIDER_COPY[settings.provider];

  const [enabled, setEnabled] = useState(settings.enabled);
  const [fields, setFields] = useState<Record<string, string>>(
    Object.fromEntries(copy.fields.map((field) => [field.key, settings.fields[field.key] ?? ""])),
  );
  const [secrets, setSecrets] = useState<Record<string, string>>(
    Object.fromEntries(copy.secrets.map((secret) => [secret.key, ""])),
  );
  const [pending, setPending] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const id = (key: string) => `ticketing-${settings.provider}-${key}`;
  const credentialsReady = providerCredentialsReady(settings.provider, settings.secretsConfigured);
  const primarySecret = copy.secrets.find((s) => s.required) ?? copy.secrets[0];
  const primaryLast4 = primarySecret ? settings.secretsLast4[primarySecret.key] ?? null : null;
  const canRunActions = settings.enabled && !settings.problem && credentialsReady;

  return (
    <SettingsSection
      title={
        <span className="flex flex-wrap items-center gap-2">
          {settings.label}
          {!entitled ? <Badge variant="secondary">Needs the Ticketing add-on</Badge> : null}
        </span>
      }
      description={copy.intro}
    >
      <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
        <div className="flex flex-col gap-2 text-sm">
          {settings.problem ? (
            <Alert variant="destructive">
              <AlertTitle>Saved settings need attention</AlertTitle>
              <AlertDescription>{settings.problem}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={settings.source === "database" ? "secondary" : "outline"}>
              {settings.source === "database"
                ? "Saved in Nidus"
                : settings.source === "environment"
                  ? "Bootstrap from environment"
                  : "Not configured"}
            </Badge>
            <Badge variant={credentialsReady ? "secondary" : "outline"}>
              {credentialsReady ? "Credentials configured" : "Credentials missing"}
            </Badge>
            {primaryLast4 && primarySecret ? (
              <span className="font-mono text-xs text-muted-foreground">
                {primarySecret.label} ending in {primaryLast4}
              </span>
            ) : null}
          </div>
        </div>

        {settings.ingestSince ? (
          <p className="text-sm text-muted-foreground">
            New tickets are those created after {new Date(settings.ingestSince).toLocaleString()}.
          </p>
        ) : null}

        {(settings.supportsWebhook && settings.webhookPath) || (settings.supportsSidebar && settings.sidebarPath) ? (
          <ProviderSetupSteps
            provider={settings.provider}
            webhookPath={settings.supportsWebhook ? settings.webhookPath : null}
            sidebarPath={settings.supportsSidebar ? settings.sidebarPath : null}
            sidebarToken={settings.supportsSidebar ? settings.sidebarToken : null}
            assetTagField={settings.fields.assetTagField ?? null}
          />
        ) : null}

        {settings.lastSync ? (
          <p className="text-sm text-muted-foreground">
            Last sync {settings.lastSync.status}
            {settings.lastSync.error ? `: ${settings.lastSync.error}` : ""}
          </p>
        ) : null}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            setPending(true);
            setError(null);
            const trimmedSecrets: Record<string, string> = {};
            for (const spec of copy.secrets) {
              const value = (secrets[spec.key] ?? "").trim();
              if (value) trimmedSecrets[spec.key] = value;
            }
            void save({
              provider: settings.provider,
              enabled,
              fields,
              ...(Object.keys(trimmedSecrets).length > 0 ? { secrets: trimmedSecrets } : {}),
            })
              .then(() => {
                setSecrets(Object.fromEntries(copy.secrets.map((secret) => [secret.key, ""])));
                toast.success(`${settings.label} settings saved`);
              })
              .catch((caught: unknown) =>
                setError(readConvexError(caught, `${settings.label} settings were rejected.`)),
              )
              .finally(() => setPending(false));
          }}
        >
          <FieldGroup>
            <SwitchField
              id={id("enabled")}
              label="Import new tickets"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
            {copy.fields.map((field) => (
              <Field key={field.key}>
                <FieldLabel htmlFor={id(field.key)}>{field.label}</FieldLabel>
                <Input
                  id={id(field.key)}
                  value={fields[field.key] ?? ""}
                  onChange={(event) => setFields((current) => ({ ...current, [field.key]: event.target.value }))}
                  placeholder={field.placeholder}
                  className="font-mono"
                  autoComplete="off"
                />
                {field.hint ? <FieldDescription>{field.hint}</FieldDescription> : null}
              </Field>
            ))}
            {copy.secrets.map((secret) => {
              const configured = Boolean(settings.secretsConfigured[secret.key]);
              const last4 = settings.secretsLast4[secret.key] ?? null;
              return (
                <Field key={secret.key}>
                  <FieldLabel htmlFor={id(secret.key)}>{secret.label}</FieldLabel>
                  <Input
                    id={id(secret.key)}
                    type="password"
                    value={secrets[secret.key] ?? ""}
                    onChange={(event) => setSecrets((current) => ({ ...current, [secret.key]: event.target.value }))}
                    placeholder={
                      configured
                        ? "Leave blank to keep the saved value"
                        : `Paste the ${secret.label.toLowerCase()}`
                    }
                    autoComplete="new-password"
                  />
                  <FieldDescription>
                    {last4 ? `Saved value ending in ${last4}. ` : null}
                    {secret.hint ? `${secret.hint} ` : null}
                    Write-only. The full value is never shown again.
                  </FieldDescription>
                </Field>
              );
            })}
            {error ? (
              <Alert variant="destructive">
                <AlertTitle>Settings were not saved</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={pending}>
                {pending ? "Saving…" : `Save ${settings.label}`}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={syncing || !canRunActions}
                onClick={() => {
                  setSyncing(true);
                  void syncNow({ provider: settings.provider })
                    .then(() => toast.success(`${settings.label} sync started`))
                    .catch((caught: unknown) =>
                      toast.error(readConvexError(caught, `${settings.label} sync was rejected.`)),
                    )
                    .finally(() => setSyncing(false));
                }}
              >
                {syncing ? "Starting…" : "Sync new tickets"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={testing || !canRunActions}
                onClick={() => {
                  setTesting(true);
                  void testConnection({ provider: settings.provider })
                    .then((result) => {
                      if (result.ok) {
                        toast.success(
                          result.detail
                            ? `${settings.label} answered: ${result.detail}`
                            : `${settings.label} answered. Credentials work.`,
                        );
                      } else {
                        toast.error(result.message);
                      }
                    })
                    .catch((caught: unknown) =>
                      toast.error(readConvexError(caught, `${settings.label} check failed.`)),
                    )
                    .finally(() => setTesting(false));
                }}
              >
                {testing ? "Testing…" : "Test connection"}
              </Button>
            </div>
          </FieldGroup>
        </form>

        {settings.provider === "freshdesk" && sampleAllowed && fixtureTags ? (
          <p className="text-sm text-muted-foreground">
            Local preview loads sample tickets from Support. Tags {fixtureTags.link}, {fixtureTags.review}, and{" "}
            {fixtureTags.unknown} exercise linking and the five-in-90 review.
          </p>
        ) : null}
      </div>
    </SettingsSection>
  );
}

function ProviderSetupSteps({
  provider,
  webhookPath,
  sidebarPath,
  sidebarToken,
  assetTagField,
}: {
  provider: TicketingProvider;
  webhookPath: string | null;
  sidebarPath: string | null;
  sidebarToken: string | null;
  assetTagField: string | null;
}) {
  const copy = TICKETING_PROVIDER_COPY[provider];
  const webhookUrl = webhookPath ? siteUrl(webhookPath) : null;
  const sidebarUrl = sidebarPath ? siteUrl(sidebarPath) : null;
  const copyText = (value: string, label: string) => {
    void navigator.clipboard
      ?.writeText(value)
      .then(() => toast.success(`${label} copied`))
      .catch(() => toast.error("Copy failed. Select the text instead."));
  };

  return (
    <div className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3 text-sm">
      {webhookUrl ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">Webhook URL</span>
            <code className="min-w-0 break-all font-mono text-xs">{webhookUrl}</code>
            <Button type="button" size="sm" variant="ghost" onClick={() => copyText(webhookUrl, "Webhook URL")}>
              Copy
            </Button>
          </div>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            {copy.webhookSteps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
            {assetTagField ? (
              <li>
                Custom asset tag field configured: <span className="font-mono">{assetTagField}</span>.
              </li>
            ) : null}
          </ol>
        </>
      ) : null}
      {sidebarUrl ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Sidebar endpoint</span>
          <code className="min-w-0 break-all font-mono text-xs">{sidebarUrl}</code>
          <Button type="button" size="sm" variant="ghost" onClick={() => copyText(sidebarUrl, "Sidebar endpoint")}>
            Copy
          </Button>
        </div>
      ) : null}
      {sidebarUrl && sidebarToken ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Sidebar token</span>
          <code className="min-w-0 break-all font-mono text-xs">{sidebarToken}</code>
          <Button type="button" size="sm" variant="ghost" onClick={() => copyText(sidebarToken, "Sidebar token")}>
            Copy
          </Button>
          <p className="w-full text-xs text-muted-foreground">{copy.sidebarHint}</p>
        </div>
      ) : sidebarUrl ? (
        <p className="text-xs text-muted-foreground">
          Save a webhook secret below to generate a sidebar token for this endpoint.
        </p>
      ) : null}
    </div>
  );
}
