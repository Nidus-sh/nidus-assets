import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { readConvexError } from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { MdmSourceForm } from "~/components/mdm-source-form";
import { WarrantyProviderForm } from "~/components/warranty-provider-form";
import { OptionSelect } from "~/components/option-select";
import { SwitchField } from "~/components/switch-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { PageHeader } from "~/components/page-kit";
import { SettingsSection } from "~/components/settings-section";

export const Route = createFileRoute("/_app/admin/integrations")({
  component: IntegrationsPage,
});

function IntegrationsPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const settings = useQuery(api.discovery.getSettings, allowed ? {} : "skip");
  const freshdesk = useQuery(api.support.getSettings, allowed ? {} : "skip");
  const sources = useQuery(api.deviceSources.getSettings, allowed ? {} : "skip");
  const warranty = useQuery(api.warranty.getSettings, allowed ? {} : "skip");

  if (access === undefined || (allowed && (settings === undefined || freshdesk === undefined))) {
    return <PageSkeleton variant="settings" label="Loading integrations…" />;
  }
  if (!allowed || !settings || !freshdesk) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Integration settings require the Admin role.</AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Integrations"
        description={<>Each company stores its own Intune, Datto, Jamf, Kandji, Google Workspace, Freshdesk and manufacturer warranty connections. Secrets are write-only. Hourly discovery writes source devices only. Freshdesk imports new tickets and links them by asset tag. A person still approves every official asset.</>}
      />
      <IntuneForm
        key={`intune:${settings.intune.updatedAt ?? "none"}:${settings.intune.clientSecretLast4 ?? "none"}`}
        settings={settings.intune}
      />
      <DattoForm
        key={`datto:${settings.datto.updatedAt ?? "none"}:${settings.datto.apiSecretLast4 ?? "none"}`}
        settings={settings.datto}
      />
      {(sources?.settings ?? []).map((source) => (
        <MdmSourceForm key={`${source.provider}:${source.updatedAt ?? "none"}:${source.secretLast4 ?? "none"}`} settings={source} />
      ))}
      <FreshdeskForm
        key={`freshdesk:${freshdesk.updatedAt ?? "none"}:${freshdesk.apiKeyLast4 ?? "none"}:${freshdesk.webhookSecretLast4 ?? "none"}`}
        settings={freshdesk}
      />
      {(warranty?.providers ?? []).map((provider) => (
        <WarrantyProviderForm
          key={`warranty:${provider.provider}:${provider.updatedAt ?? "none"}:${provider.secretLast4 ?? "none"}`}
          settings={provider}
        />
      ))}
    </div>
  );
}

function IntuneForm({
  settings,
}: {
  settings: {
    enabled: boolean;
    source: "database" | "environment" | "unconfigured";
    credentialSource: "entra" | "custom";
    directoryId: string | null;
    clientId: string | null;
    clientSecretConfigured: boolean;
    clientSecretLast4: string | null;
    problem: string | null;
  };
}) {
  const update = useMutation(api.discovery.updateIntune);
  const [enabled, setEnabled] = useState(settings.enabled);
  const [credentialSource, setCredentialSource] = useState(settings.credentialSource);
  const [directoryId, setDirectoryId] = useState(settings.directoryId ?? "");
  const [clientId, setClientId] = useState(settings.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  return (
    <SettingsSection
      title="Intune"
      description="Microsoft Graph managed devices. Use this company’s Entra app when that app has DeviceManagementManagedDevices.Read.All, or save a separate application."
    >
      <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
        <StatusLine
          source={settings.source}
          problem={settings.problem}
          configured={settings.credentialSource === "entra" || settings.clientSecretConfigured}
          secretLabel={
            settings.clientSecretLast4 ? `Client secret ending in ${settings.clientSecretLast4}` : null
          }
        />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setPending(true);
            setError(null);
            const secret = clientSecret.trim();
            void update({
              enabled,
              credentialSource,
              ...(credentialSource === "custom"
                ? {
                    directoryId,
                    clientId,
                    ...(secret ? { clientSecret: secret } : {}),
                  }
                : {}),
            })
              .then(() => {
                setClientSecret("");
                toast.success("Intune settings saved");
              })
              .catch((caught: unknown) => setError(readConvexError(caught, "Intune settings were rejected.")))
              .finally(() => setPending(false));
          }}
        >
          <FieldGroup>
            <EnableField id="intune-enabled" enabled={enabled} onChange={setEnabled} />
            <Field>
              <FieldLabel htmlFor="intune-source">Credentials</FieldLabel>
              <OptionSelect
                id="intune-source"
                value={credentialSource}
                onValueChange={(value) => setCredentialSource(value as "entra" | "custom")}
                options={[
                  { value: "entra", label: "This company’s Entra app" },
                  { value: "custom", label: "Separate Graph application" },
                ]}
              />
            </Field>
            {credentialSource === "custom" ? (
              <>
                <Field>
                  <FieldLabel htmlFor="intune-directory">Directory ID</FieldLabel>
                  <Input id="intune-directory" value={directoryId} onChange={(event) => setDirectoryId(event.target.value)} className="font-mono" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="intune-client">Application (client) ID</FieldLabel>
                  <Input id="intune-client" value={clientId} onChange={(event) => setClientId(event.target.value)} className="font-mono" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="intune-secret">Client secret</FieldLabel>
                  <Input
                    id="intune-secret"
                    type="password"
                    value={clientSecret}
                    onChange={(event) => setClientSecret(event.target.value)}
                    placeholder={settings.clientSecretConfigured ? "Leave blank to keep the saved secret" : "Paste the client secret"}
                    autoComplete="new-password"
                  />
                  <FieldDescription>Write-only. The full secret is never shown again.</FieldDescription>
                </Field>
              </>
            ) : null}
            {error ? (
              <Alert variant="destructive">
                <AlertTitle>Settings were not saved</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save Intune"}
            </Button>
          </FieldGroup>
        </form>
      </div>
    </SettingsSection>
  );
}

function DattoForm({
  settings,
}: {
  settings: {
    enabled: boolean;
    source: "database" | "environment" | "unconfigured";
    apiUrl: string | null;
    apiKeyConfigured: boolean;
    apiKeyLast4: string | null;
    apiSecretConfigured: boolean;
    apiSecretLast4: string | null;
    problem: string | null;
  };
}) {
  const update = useMutation(api.discovery.updateDatto);
  const [enabled, setEnabled] = useState(settings.enabled);
  const [apiUrl, setApiUrl] = useState(settings.apiUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  return (
    <SettingsSection
      title="Datto RMM"
      description="In Datto RMM, open Setup → Users, choose a user with API access, and generate API keys. Paste the API URL, API key and API secret key from that user's API details. Both keys stay write-only."
    >
      <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
        <StatusLine
          source={settings.source}
          problem={settings.problem}
          configured={settings.apiKeyConfigured && settings.apiSecretConfigured}
          secretLabel={settings.apiSecretLast4 ? `API secret ending in ${settings.apiSecretLast4}` : null}
        />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setPending(true);
            setError(null);
            const key = apiKey.trim();
            const secret = apiSecret.trim();
            void update({
              enabled,
              apiUrl,
              ...(key ? { apiKey: key } : {}),
              ...(secret ? { apiSecret: secret } : {}),
            })
              .then(() => {
                setApiKey("");
                setApiSecret("");
                toast.success("Datto settings saved");
              })
              .catch((caught: unknown) => setError(readConvexError(caught, "Datto settings were rejected.")))
              .finally(() => setPending(false));
          }}
        >
          <FieldGroup>
            <EnableField id="datto-enabled" enabled={enabled} onChange={setEnabled} />
            <Field>
              <FieldLabel htmlFor="datto-url">API URL</FieldLabel>
              <Input id="datto-url" value={apiUrl} onChange={(event) => setApiUrl(event.target.value)} placeholder="https://pinotage-api.centrastage.net" className="font-mono" />
            </Field>
            <SecretField id="datto-key" label="API key" value={apiKey} onChange={setApiKey} configured={settings.apiKeyConfigured} last4={settings.apiKeyLast4} />
            <SecretField id="datto-secret" label="API secret key" value={apiSecret} onChange={setApiSecret} configured={settings.apiSecretConfigured} last4={settings.apiSecretLast4} />
            {error ? (
              <Alert variant="destructive">
                <AlertTitle>Settings were not saved</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save Datto"}
            </Button>
          </FieldGroup>
        </form>
      </div>
    </SettingsSection>
  );
}

function FreshdeskForm({
  settings,
}: {
  settings: {
    enabled: boolean;
    source: "database" | "environment" | "unconfigured";
    domain: string | null;
    assetTagField: string | null;
    ingestSince: number | null;
    apiKeyConfigured: boolean;
    apiKeyLast4: string | null;
    webhookSecretConfigured: boolean;
    webhookSecretLast4: string | null;
    problem: string | null;
    webhookPath: string | null;
    sidebarPath: string | null;
    sidebarToken?: string | null;
    sampleAllowed: boolean;
    fixtureTags: { link: string; review: string; unknown: string };
    lastSync: { status: string; error: string | null } | null;
  };
}) {
  const update = useMutation(api.support.updateSettings);
  const syncNow = useMutation(api.support.syncNow);
  const testConnection = useAction(api.support.testConnection);
  const [testing, setTesting] = useState(false);
  const [enabled, setEnabled] = useState(settings.enabled);
  const [domain, setDomain] = useState(settings.domain ?? "");
  const [assetTagField, setAssetTagField] = useState(settings.assetTagField ?? "");
  const [apiKey, setApiKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  return (
    <SettingsSection
      title="Freshdesk"
      description="Domain, API key, and webhook secret for this company. Import keeps tickets created after the connector is enabled and links a recognized asset tag. Historical tickets stay untouched, and a ticket never creates an asset."
    >
      <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
        <StatusLine
          source={settings.source}
          problem={settings.problem}
          configured={settings.apiKeyConfigured && settings.webhookSecretConfigured}
          secretLabel={settings.apiKeyLast4 ? `API key ending in ${settings.apiKeyLast4}` : null}
        />
        {settings.ingestSince ? (
          <p className="text-sm text-muted-foreground">
            New tickets are those created after {new Date(settings.ingestSince).toLocaleString()}.
          </p>
        ) : null}
        {settings.webhookPath ? (
          <FreshdeskSetupSteps
            webhookPath={settings.webhookPath}
            sidebarPath={settings.sidebarPath}
            sidebarToken={settings.sidebarToken ?? null}
            assetTagField={settings.assetTagField}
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
            const key = apiKey.trim();
            const secret = webhookSecret.trim();
            void update({
              enabled,
              domain,
              assetTagField,
              ...(key ? { apiKey: key } : {}),
              ...(secret ? { webhookSecret: secret } : {}),
            })
              .then(() => {
                setApiKey("");
                setWebhookSecret("");
                toast.success("Freshdesk settings saved");
              })
              .catch((caught: unknown) => setError(readConvexError(caught, "Freshdesk settings were rejected.")))
              .finally(() => setPending(false));
          }}
        >
          <FieldGroup>
            <SwitchField
              id="freshdesk-enabled"
              label="Import new tickets"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
            <Field>
              <FieldLabel htmlFor="freshdesk-domain">Freshdesk domain</FieldLabel>
              <Input
                id="freshdesk-domain"
                value={domain}
                onChange={(event) => setDomain(event.target.value)}
                placeholder="acme.freshdesk.com"
                className="font-mono"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="freshdesk-field">Asset tag field</FieldLabel>
              <Input
                id="freshdesk-field"
                value={assetTagField}
                onChange={(event) => setAssetTagField(event.target.value)}
                placeholder="cf_asset_tag"
                className="font-mono"
              />
              <FieldDescription>Optional custom field. Subject text can also carry a tag.</FieldDescription>
            </Field>
            <SecretField
              id="freshdesk-key"
              label="API key"
              value={apiKey}
              onChange={setApiKey}
              configured={settings.apiKeyConfigured}
              last4={settings.apiKeyLast4}
            />
            <SecretField
              id="freshdesk-webhook"
              label="Webhook secret"
              value={webhookSecret}
              onChange={setWebhookSecret}
              configured={settings.webhookSecretConfigured}
              last4={settings.webhookSecretLast4}
            />
            {error ? (
              <Alert variant="destructive">
                <AlertTitle>Settings were not saved</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={pending}>
                {pending ? "Saving…" : "Save Freshdesk"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!settings.enabled || Boolean(settings.problem)}
                onClick={() => {
                  void syncNow({})
                    .then(() => toast.success("Freshdesk sync started"))
                    .catch((caught: unknown) => toast.error(readConvexError(caught, "Freshdesk sync was rejected.")));
                }}
              >
                Sync new tickets
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={testing || !settings.enabled || Boolean(settings.problem)}
                onClick={() => {
                  setTesting(true);
                  void testConnection({})
                    .then((result) => {
                      if (result.ok) {
                        toast.success(
                          result.agentName
                            ? `Freshdesk answered. The API key belongs to ${result.agentName}.`
                            : "Freshdesk answered. The domain and API key work.",
                        );
                      } else {
                        toast.error(result.message);
                      }
                    })
                    .catch((caught: unknown) => toast.error(readConvexError(caught, "Freshdesk check failed.")))
                    .finally(() => setTesting(false));
                }}
              >
                {testing ? "Testing…" : "Test connection"}
              </Button>
            </div>
          </FieldGroup>
        </form>
        {settings.sampleAllowed ? (
          <p className="text-sm text-muted-foreground">
            Local preview loads sample tickets from Support. Tags {settings.fixtureTags.link},{" "}
            {settings.fixtureTags.review}, and {settings.fixtureTags.unknown} exercise linking and the five-in-90 review.
          </p>
        ) : null}
      </div>
    </SettingsSection>
  );
}

function siteUrl(path: string) {
  const base = (import.meta.env.VITE_CONVEX_SITE_URL ?? "").replace(/\/+$/, "");
  return `${base}${path}`;
}

/**
 * What an admin enters in Freshdesk. Freshdesk's "Simple" webhook content
 * wraps fields in `freshdesk_webhook` with `ticket_` keys, which the webhook reads.
 */
function FreshdeskSetupSteps({
  webhookPath,
  sidebarPath,
  sidebarToken,
  assetTagField,
}: {
  webhookPath: string;
  sidebarPath: string | null;
  sidebarToken: string | null;
  assetTagField: string | null;
}) {
  const webhookUrl = siteUrl(webhookPath);
  const copy = (value: string, label: string) => {
    void navigator.clipboard
      ?.writeText(value)
      .then(() => toast.success(`${label} copied`))
      .catch(() => toast.error("Copy failed. Select the text instead."));
  };
  return (
    <div className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Webhook URL</span>
        <code className="min-w-0 break-all font-mono text-xs">{webhookUrl}</code>
        <Button type="button" size="sm" variant="ghost" onClick={() => copy(webhookUrl, "Webhook URL")}>
          Copy
        </Button>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
        <li>In Freshdesk, open Admin → Workflows → Automations → Ticket Creation and add a rule for new tickets.</li>
        <li>
          Action: Trigger webhook, method POST, the URL above. Encoding JSON, content Simple, with Ticket ID, Subject,
          Status, Description, Ticket URL, and Requester email
          {assetTagField ? <> and the <span className="font-mono">{assetTagField}</span> field</> : null}.
        </li>
        <li>
          Add a custom header <span className="font-mono">Authorization: Bearer</span> followed by the webhook secret
          saved here.
        </li>
        <li>The API key is for hourly sync and ticket lookup. Use an agent key that can view all tickets.</li>
      </ol>
      {sidebarPath ? (
        <p className="break-all font-mono text-xs text-muted-foreground">Sidebar app {siteUrl(sidebarPath)}</p>
      ) : null}
      {sidebarPath && sidebarToken ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Sidebar token</span>
          <code className="min-w-0 break-all font-mono text-xs">{sidebarToken}</code>
          <Button type="button" size="sm" variant="ghost" onClick={() => copy(sidebarToken, "Sidebar token")}>
            Copy
          </Button>
          <p className="w-full text-xs text-muted-foreground">
            Use this in the Freshdesk sidebar app, not the webhook secret. It can look up assets and link tickets but
            cannot create tickets, and it changes when you rotate the webhook secret.
          </p>
        </div>
      ) : null}
    </div>
  );
}

function EnableField({ id, enabled, onChange }: { id: string; enabled: boolean; onChange: (value: boolean) => void }) {
  return <SwitchField id={id} label="Hourly sync enabled" checked={enabled} onCheckedChange={onChange} />;
}

function SecretField({
  id,
  label,
  value,
  onChange,
  configured,
  last4,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  configured: boolean;
  last4: string | null;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type="password"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={configured ? "Leave blank to keep the saved value" : `Paste the ${label.toLowerCase()}`}
        autoComplete="new-password"
      />
      <FieldDescription>
        {last4 ? `Saved value ending in ${last4}. ` : null}
        Write-only. The full value is never shown again.
      </FieldDescription>
    </Field>
  );
}

function StatusLine({
  source,
  problem,
  configured,
  secretLabel,
}: {
  source: "database" | "environment" | "unconfigured";
  problem: string | null;
  configured: boolean;
  secretLabel: string | null;
}) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      {problem ? (
        <Alert variant="destructive">
          <AlertTitle>Saved settings need attention</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={source === "database" ? "secondary" : "outline"}>
          {source === "database" ? "Saved in Nidus" : source === "environment" ? "Bootstrap from environment" : "Not configured"}
        </Badge>
        <Badge variant={configured ? "secondary" : "outline"}>{configured ? "Credentials configured" : "Credentials missing"}</Badge>
        {secretLabel ? <span className="font-mono text-xs text-muted-foreground">{secretLabel}</span> : null}
      </div>
    </div>
  );
}
