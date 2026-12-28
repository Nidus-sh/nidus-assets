import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  FRESHDESK_FIXTURE_LINK_TAG,
  FRESHDESK_FIXTURE_REVIEW_TAG,
  FRESHDESK_FIXTURE_UNKNOWN_TAG,
  readConvexError,
} from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { BlockSkeleton, PageSkeleton } from "~/components/loading";
import { MdmSourceForm } from "~/components/mdm-source-form";
import { NetworkScannerForm } from "~/components/network-scanner-form";
import { OptionSelect } from "~/components/option-select";
import { Page, PageHeader } from "~/components/page-kit";
import { SettingsActions, SettingsSection } from "~/components/settings-section";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { SwitchField } from "~/components/switch-field";
import { TicketingProviderForm } from "~/components/ticketing-provider-form";
import { WarrantyProviderForm } from "~/components/warranty-provider-form";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { providerCredentialsReady } from "~/lib/ticketing";
import { cn } from "~/lib/utils";

export const Route = createFileRoute("/_app/admin/integrations")({
  head: () => ({ meta: [{ title: "Integrations · Nidus" }] }),
  component: IntegrationsPage,
});

function statusFor({
  enabled,
  configured,
  problem,
}: {
  enabled: boolean;
  configured: boolean;
  problem: string | null;
}): { label: string; tone: Tone } {
  if (problem) return { label: "Needs attention", tone: "bad" };
  if (configured && enabled) return { label: "Active", tone: "good" };
  if (configured) return { label: "Saved (off)", tone: "neutral" };
  return { label: "Not configured", tone: "muted" };
}

function IntegrationRow({
  title,
  summary,
  status,
  addonBadge,
  defaultOpen = false,
  children,
}: {
  title: string;
  summary: string;
  status: { label: string; tone: Tone };
  addonBadge?: string | null;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{title}</span>
            <ToneBadge tone={status.tone}>{status.label}</ToneBadge>
            {addonBadge ? <ToneBadge tone="warn">{addonBadge}</ToneBadge> : null}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{summary}</p>
        </div>
        <ChevronDown
          aria-hidden="true"
          className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
        />
      </button>
      {open ? <div className="border-t bg-muted/15 px-5 py-5">{children}</div> : null}
    </div>
  );
}

function IntegrationsPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const settings = useQuery(api.discovery.getSettings, allowed ? {} : "skip");
  const ticketing = useQuery(api.support.listProviderSettings, allowed ? {} : "skip");
  const sources = useQuery(api.deviceSources.getSettings, allowed ? {} : "skip");
  const networkScanner = useQuery(api.networkScanners.getSettings, allowed ? {} : "skip");
  const warranty = useQuery(api.warranty.getSettings, allowed ? {} : "skip");

  if (access === undefined || (allowed && (settings === undefined || ticketing === undefined))) {
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading integrations…" />
      </Page>
    );
  }
  if (!allowed || !settings || !ticketing) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Integration settings require the Admin role.</AlertDescription>
      </Alert>
    );
  }

  const intuneConfigured = settings.intune.credentialSource === "entra" || settings.intune.clientSecretConfigured;
  const dattoConfigured = settings.datto.apiKeyConfigured && settings.datto.apiSecretConfigured;
  const mdmList = sources?.settings ?? [];
  const warrantyList = warranty?.providers ?? [];

  const discoveryActive =
    (settings.intune.enabled && intuneConfigured ? 1 : 0) +
    (settings.datto.enabled && dattoConfigured ? 1 : 0) +
    mdmList.filter((source) => source.enabled && source.secretConfigured).length +
    (networkScanner?.enabled && networkScanner.scanners.length > 0 ? 1 : 0);
  const ticketingActive = ticketing.providers.filter(
    (provider) => provider.enabled && providerCredentialsReady(provider.provider, provider.secretsConfigured),
  ).length;
  const warrantyActive = warrantyList.filter((provider) => provider.enabled && provider.secretConfigured).length;

  return (
    <Page narrow>
      <PageHeader
        title="Integrations"
        description="Connect device discovery, ticketing, and manufacturer warranty lookups for this company. Secrets are write-only, and a person still approves every official asset."
      />
      <Tabs defaultValue="discovery" className="gap-6">
        <TabsList>
          <TabsTrigger value="discovery" className="gap-2">
            Device discovery
            {discoveryActive > 0 ? <ToneBadge tone="good">{discoveryActive}</ToneBadge> : null}
          </TabsTrigger>
          <TabsTrigger value="ticketing" className="gap-2">
            Ticketing
            {ticketingActive > 0 ? <ToneBadge tone="good">{ticketingActive}</ToneBadge> : null}
          </TabsTrigger>
          <TabsTrigger value="warranty" className="gap-2">
            Warranty lookup
            {warrantyActive > 0 ? <ToneBadge tone="good">{warrantyActive}</ToneBadge> : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="discovery">
          <SettingsSection
            flush
            title="Device discovery"
            description="Hourly discovery writes source devices only. Open any provider below to configure its credentials and sync."
          >
            <IntegrationRow
              title="Intune"
              summary={settings.intune.problem ?? "Microsoft Graph managed devices"}
              status={statusFor({
                enabled: settings.intune.enabled,
                configured: intuneConfigured,
                problem: settings.intune.problem,
              })}
              defaultOpen={Boolean(settings.intune.problem)}
            >
              <IntuneForm
                key={`intune:${settings.intune.updatedAt ?? "none"}:${settings.intune.clientSecretLast4 ?? "none"}`}
                settings={settings.intune}
              />
            </IntegrationRow>
            <IntegrationRow
              title="Datto RMM"
              summary={settings.datto.problem ?? "Datto RMM devices via user API keys"}
              status={statusFor({
                enabled: settings.datto.enabled,
                configured: dattoConfigured,
                problem: settings.datto.problem,
              })}
              defaultOpen={Boolean(settings.datto.problem)}
            >
              <DattoForm
                key={`datto:${settings.datto.updatedAt ?? "none"}:${settings.datto.apiSecretLast4 ?? "none"}`}
                settings={settings.datto}
              />
            </IntegrationRow>
            {sources === undefined ? (
              <div className="p-5">
                <BlockSkeleton bordered={false} lines={2} label="Loading MDM sources…" />
              </div>
            ) : (
              mdmList.map((source) => (
                <IntegrationRow
                  key={`${source.provider}:${source.updatedAt ?? "none"}:${source.secretLast4 ?? "none"}`}
                  title={source.label}
                  summary={
                    source.problem ??
                    (source.secretConfigured
                      ? source.enabled
                        ? "Syncs hourly"
                        : "Credentials saved, sync off"
                      : "Not configured yet")
                  }
                  status={statusFor({
                    enabled: source.enabled,
                    configured: source.secretConfigured,
                    problem: source.problem,
                  })}
                  addonBadge={!source.entitled ? "Needs the Datto add-on" : null}
                  defaultOpen={Boolean(source.problem)}
                >
                  <MdmSourceForm embedded settings={source} />
                </IntegrationRow>
              ))
            )}
            {networkScanner === undefined ? (
              <div className="p-5">
                <BlockSkeleton bordered={false} lines={2} label="Loading network scanners…" />
              </div>
            ) : (
              <IntegrationRow
                title="Network scanner"
                summary={
                  networkScanner.scanners.length > 0
                    ? `${networkScanner.scanners.length} ${networkScanner.scanners.length === 1 ? "scanner" : "scanners"} · ARP, SNMP, and mDNS for unmanaged devices`
                    : "Scan local subnets for printers, switches, access points, cameras, and IoT"
                }
                status={statusFor({
                  enabled: networkScanner.enabled,
                  configured: networkScanner.scanners.length > 0,
                  problem: null,
                })}
                addonBadge={!networkScanner.entitled ? "Needs the Device management add-on" : null}
              >
                <NetworkScannerForm settings={networkScanner} />
              </IntegrationRow>
            )}
          </SettingsSection>
        </TabsContent>

        <TabsContent value="ticketing">
          <SettingsSection
            flush
            title="Ticketing"
            description="Imports new tickets and links them by asset tag. Open a provider to configure credentials, webhooks, and sidebar endpoints."
          >
            {ticketing.providers.map((provider) => {
              const configured = providerCredentialsReady(provider.provider, provider.secretsConfigured);
              return (
                <IntegrationRow
                  key={`ticketing:${provider.provider}:${provider.updatedAt ?? "none"}:${JSON.stringify(provider.secretsLast4)}`}
                  title={provider.label}
                  summary={
                    provider.problem ??
                    (provider.lastSync
                      ? `Last sync: ${provider.lastSync.status}${provider.lastSync.error ? ` — ${provider.lastSync.error}` : ""}`
                      : configured
                        ? provider.enabled
                          ? "Importing new tickets"
                          : "Credentials saved, import off"
                        : "Not configured yet")
                  }
                  status={statusFor({
                    enabled: provider.enabled,
                    configured,
                    problem: provider.problem,
                  })}
                  addonBadge={!ticketing.entitled ? "Needs the Ticketing add-on" : null}
                  defaultOpen={Boolean(provider.problem)}
                >
                  <TicketingProviderForm
                    embedded
                    settings={provider}
                    entitled={ticketing.entitled}
                    sampleAllowed={ticketing.sampleAllowed}
                    fixtureTags={{
                      link: FRESHDESK_FIXTURE_LINK_TAG,
                      review: FRESHDESK_FIXTURE_REVIEW_TAG,
                      unknown: FRESHDESK_FIXTURE_UNKNOWN_TAG,
                    }}
                  />
                </IntegrationRow>
              );
            })}
          </SettingsSection>
        </TabsContent>

        <TabsContent value="warranty">
          <SettingsSection
            flush
            title="Warranty lookup"
            description="Automatically checks warranty dates and coverage from manufacturer APIs when devices are discovered and refreshes stale assets weekly."
          >
            {warranty === undefined ? (
              <div className="p-5">
                <BlockSkeleton bordered={false} lines={3} label="Loading warranty providers…" />
              </div>
            ) : (
              warrantyList.map((provider) => (
                <IntegrationRow
                  key={`warranty:${provider.provider}:${provider.updatedAt ?? "none"}:${provider.secretLast4 ?? "none"}`}
                  title={`${provider.label} warranty lookup`}
                  summary={
                    provider.problem ??
                    (provider.secretConfigured
                      ? provider.enabled
                        ? "Automatic lookup on"
                        : "Credentials saved, lookup off"
                      : "Not configured yet")
                  }
                  status={statusFor({
                    enabled: provider.enabled,
                    configured: provider.secretConfigured,
                    problem: provider.problem,
                  })}
                  defaultOpen={Boolean(provider.problem)}
                >
                  <WarrantyProviderForm embedded settings={provider} />
                </IntegrationRow>
              ))
            )}
          </SettingsSection>
        </TabsContent>
      </Tabs>
    </Page>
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
  const [pending, setPending] = useState(false);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Microsoft Graph managed devices. Use this company’s Entra app when that app has DeviceManagementManagedDevices.Read.All, or save a separate application.
      </p>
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
            .catch((caught: unknown) => toast.error(readConvexError(caught, "Intune settings were rejected.")))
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
          <SettingsActions>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save Intune"}
            </Button>
          </SettingsActions>
        </FieldGroup>
      </form>
    </div>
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
  const [pending, setPending] = useState(false);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        In Datto RMM, open Setup → Users, choose a user with API access, and generate API keys. Paste the API URL, API key and API secret key from that user's API details. Both keys stay write-only.
      </p>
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
            .catch((caught: unknown) => toast.error(readConvexError(caught, "Datto settings were rejected.")))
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
          <SettingsActions>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save Datto"}
            </Button>
          </SettingsActions>
        </FieldGroup>
      </form>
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
        <ToneBadge tone={source === "database" ? "good" : source === "environment" ? "info" : "muted"}>
          {source === "database" ? "Saved in Nidus" : source === "environment" ? "Bootstrap from environment" : "Not configured"}
        </ToneBadge>
        <ToneBadge tone={configured ? "good" : "warn"}>
          {configured ? "Credentials configured" : "Credentials missing"}
        </ToneBadge>
        {secretLabel ? <span className="font-mono text-xs text-muted-foreground">{secretLabel}</span> : null}
      </div>
    </div>
  );
}
