import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { TICKETING_PROVIDER_META, type MdmSource, type TicketingProvider, type WarrantyProvider } from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import * as Clipboard from "expo-clipboard";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { LocationPicker } from "~/components/pickers";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, Message, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useAction, useLive, useMutation } from "~/lib/data";
import { formatDateTime } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { buildEndpointUrl, cleanProviderFields, cleanProviderSecrets } from "~/lib/ticketing";
import { useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary };

type SourceFieldSpec = { key: string; label: string; placeholder: string };

const MDM_META: Record<MdmSource, { fields: SourceFieldSpec[]; secretLabel: string; help: string }> = {
  jamf: {
    fields: [
      { key: "baseUrl", label: "Jamf Pro URL", placeholder: "https://yourco.jamfcloud.com" },
      { key: "clientId", label: "API client ID", placeholder: "" },
    ],
    secretLabel: "API client secret",
    help: "In Jamf Pro, create an API role with Read Computers and Read Mobile Devices, then an API client for it.",
  },
  kandji: {
    fields: [{ key: "apiUrl", label: "Kandji API URL", placeholder: "https://yourco.api.kandji.io" }],
    secretLabel: "API token",
    help: "In Kandji, Settings → Access → API Token: create a token with Device list permission.",
  },
  google: {
    fields: [
      { key: "customerId", label: "Customer ID", placeholder: "my_customer" },
      { key: "adminEmail", label: "Workspace admin email", placeholder: "admin@yourco.com" },
      { key: "serviceAccountEmail", label: "Service account email", placeholder: "…iam.gserviceaccount.com" },
    ],
    secretLabel: "Service account JSON key or private key",
    help: "Grant domain-wide delegation for https://www.googleapis.com/auth/admin.directory.device.chromeos.readonly.",
  },
};

function DeviceSourceSection({
  source,
  onSave,
  onSync,
}: {
  source: {
    provider: MdmSource;
    label: string;
    entitled: boolean;
    enabled: boolean;
    fields: Record<string, string | null>;
    secretConfigured: boolean;
    secretLast4: string | null;
    problem: string | null;
  };
  onSave: (enabled: boolean, fields: Record<string, string>, secret?: string) => Promise<void>;
  onSync: () => Promise<void>;
}) {
  const meta = MDM_META[source.provider];
  const [enabled, setEnabled] = useState(source.enabled);
  const [fields, setFields] = useState<Record<string, string>>(() =>
    Object.fromEntries(meta.fields.map((f) => [f.key, source.fields[f.key] ?? ""])),
  );
  const [secret, setSecret] = useState("");
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEnabled(source.enabled);
    setFields(Object.fromEntries(meta.fields.map((f) => [f.key, source.fields[f.key] ?? ""])));
    setFormKey((k) => k + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.enabled, JSON.stringify(source.fields)]);

  return (
    <Section title={source.label}>
      {!source.entitled ? (
        <SectionFooter>
          <Note>Comes with the Device management add-on or the Business plan.</Note>
        </SectionFooter>
      ) : (
        <>
          <Switch label={source.label} value={enabled} onValueChange={setEnabled} />
          {meta.fields.map((f) => (
            <Field
              key={`${source.provider}-${f.key}-${formKey}`}
              label={f.label}
              placeholder={f.placeholder || f.label}
              defaultValue={fields[f.key] ?? ""}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={(text) => setFields((prev) => ({ ...prev, [f.key]: text }))}
            />
          ))}
          <Field
            key={`${source.provider}-secret-${formKey}`}
            placeholder={
              source.secretConfigured
                ? source.secretLast4
                  ? `${meta.secretLabel} (…${source.secretLast4})`
                  : `${meta.secretLabel} (saved)`
                : meta.secretLabel
            }
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setSecret}
          />
          <ActionRow
            label={busy ? "Saving…" : `Save ${source.label}`}
            disabled={busy}
            onPress={() =>
              void (async () => {
                setBusy(true);
                setError(null);
                setNotice(null);
                try {
                  const cleaned = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.trim()]));
                  await onSave(enabled, cleaned, secret.trim() || undefined);
                  setSecret("");
                  setFormKey((k) => k + 1);
                  setNotice(`${source.label} saved.`);
                } catch (caught) {
                  setError(errorMessage(caught));
                } finally {
                  setBusy(false);
                }
              })()
            }
          />
          <ActionRow
            label={`Sync ${source.label} now`}
            disabled={busy || !(source.enabled && source.secretConfigured && !source.problem)}
            onPress={() =>
              void (async () => {
                setBusy(true);
                setError(null);
                setNotice(null);
                try {
                  await onSync();
                  setNotice(`${source.label} sync started.`);
                } catch (caught) {
                  setError(errorMessage(caught));
                } finally {
                  setBusy(false);
                }
              })()
            }
          />
          <SectionFooter>
            <Note tone={error ? "danger" : "secondary"}>{error ?? source.problem ?? notice ?? meta.help}</Note>
          </SectionFooter>
        </>
      )}
    </Section>
  );
}

type TicketingProviderRow = {
  provider: TicketingProvider;
  label: string;
  enabled: boolean;
  fields: Record<string, string | null>;
  secretsConfigured: Record<string, boolean>;
  secretsLast4: Record<string, string | null>;
  updatedAt: number | null;
  problem: string | null;
  webhookPath: string | null;
  sidebarPath: string | null;
  sidebarToken: string | null;
  supportsSidebar: boolean;
  supportsWebhook: boolean;
  lastSync: { status: string; startedAt: number } | null;
};

function fieldKeyboardType(key: string): "url" | "email-address" | "default" {
  if (key === "domain" || key === "subdomain" || key === "baseUrl" || key === "siteUrl" || key === "zoneUrl") {
    return "url";
  }
  if (key === "email" || key === "username") {
    return "email-address";
  }
  return "default";
}

function TicketingIntegrationsSection({
  entitled,
  providers,
  siteUrl,
  onSave,
  onTest,
  onSync,
}: {
  entitled: boolean;
  providers: readonly TicketingProviderRow[];
  siteUrl: string;
  onSave: (
    provider: TicketingProvider,
    enabled: boolean,
    fields: Record<string, string>,
    secrets?: Record<string, string>,
  ) => Promise<void>;
  onTest: (provider: TicketingProvider) => Promise<{ ok: true; detail: string | null } | { ok: false; message: string }>;
  onSync: (provider: TicketingProvider) => Promise<void>;
}) {
  const [selected, setSelected] = useState<TicketingProvider>(() => providers.find((p) => p.enabled)?.provider ?? "freshdesk");
  const [userPicked, setUserPicked] = useState(false);

  useEffect(() => {
    if (userPicked || providers.length === 0) return;
    const active = providers.find((p) => p.enabled);
    if (active && active.provider !== selected) {
      setSelected(active.provider);
    }
  }, [providers, selected, userPicked]);

  const current = providers.find((item) => item.provider === selected) ?? providers[0];
  const meta = current ? TICKETING_PROVIDER_META[current.provider] : null;

  const [enabled, setEnabled] = useState(current?.enabled ?? false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentFieldsKey = current ? JSON.stringify(current.fields) : "";
  useEffect(() => {
    if (!current || !meta) return;
    setEnabled(current.enabled);
    setFields(Object.fromEntries(meta.fields.map((f) => [f.key, current.fields[f.key] ?? ""])));
    setSecrets({});
    setError(null);
    setNotice(null);
    setFormKey((k) => k + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.provider, current?.enabled, current?.updatedAt, currentFieldsKey]);

  if (!entitled) {
    return (
      <Section title="Ticketing">
        <SectionFooter>
          <Note>Comes with the Ticketing add-on or the Business plan.</Note>
        </SectionFooter>
      </Section>
    );
  }

  if (!current || !meta) return null;

  const enabledNames = providers.filter((item) => item.enabled).map((item) => item.label);
  const webhookUrl = current.supportsWebhook ? buildEndpointUrl(siteUrl, current.webhookPath) : null;
  const sidebarUrl = current.supportsSidebar ? buildEndpointUrl(siteUrl, current.sidebarPath) : null;

  return (
    <Section title="Ticketing">
      {enabledNames.length > 0 ? <InfoRow label="Active" value={enabledNames.join(", ")} /> : null}
      <Picker
        selectedValue={current.provider}
        onValueChange={(value) => {
          setUserPicked(true);
          setSelected(String(value) as TicketingProvider);
        }}
      >
        {providers.map((item) => (
          <Picker.Item
            key={item.provider}
            label={item.enabled ? `${item.label} · Enabled` : item.label}
            value={item.provider}
          />
        ))}
      </Picker>
      <Switch label={meta.label} value={enabled} onValueChange={setEnabled} />
      {meta.fields.map((f) => (
        <Field
          key={`${current.provider}-${f.key}-${formKey}`}
          label={f.label}
          placeholder={f.placeholder || f.label}
          defaultValue={fields[f.key] ?? ""}
          keyboardType={fieldKeyboardType(f.key)}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={(text) => setFields((prev) => ({ ...prev, [f.key]: text }))}
        />
      ))}
      {meta.secrets.map((s) => {
        const last4 = current.secretsLast4[s.key];
        const configured = current.secretsConfigured[s.key];
        const placeholder = configured
          ? last4
            ? `${s.label} (…${last4})`
            : `${s.label} (saved)`
          : s.label;
        return (
          <Field
            key={`${current.provider}-secret-${s.key}-${formKey}`}
            placeholder={placeholder}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(text) => setSecrets((prev) => ({ ...prev, [s.key]: text }))}
          />
        );
      })}
      {current.lastSync ? (
        <InfoRow label="Last sync" value={`${current.lastSync.status} · ${formatDateTime(current.lastSync.startedAt)}`} />
      ) : null}
      <ActionRow
        label={busy ? "Saving…" : `Save ${meta.label}`}
        disabled={busy}
        onPress={() =>
          void (async () => {
            setBusy(true);
            setError(null);
            setNotice(null);
            try {
              await onSave(current.provider, enabled, cleanProviderFields(fields), cleanProviderSecrets(secrets));
              setSecrets({});
              setFormKey((k) => k + 1);
              setNotice(`${meta.label} saved.`);
            } catch (caught) {
              setError(errorMessage(caught));
            } finally {
              setBusy(false);
            }
          })()
        }
      />
      <ActionRow
        label={`Test ${meta.label} connection`}
        disabled={busy}
        onPress={() =>
          void (async () => {
            setBusy(true);
            setError(null);
            setNotice(null);
            try {
              const res = await onTest(current.provider);
              if (res.ok) setNotice(res.detail ? `Connected (${res.detail}).` : `${meta.label} connected.`);
              else setError(res.message);
            } catch (caught) {
              setError(errorMessage(caught));
            } finally {
              setBusy(false);
            }
          })()
        }
      />
      <ActionRow
        label={`Sync ${meta.label} now`}
        disabled={busy || !current.enabled}
        onPress={() =>
          void (async () => {
            setBusy(true);
            setError(null);
            setNotice(null);
            try {
              await onSync(current.provider);
              setNotice(`${meta.label} sync started.`);
            } catch (caught) {
              setError(errorMessage(caught));
            } finally {
              setBusy(false);
            }
          })()
        }
      />
      {webhookUrl ? (
        <ActionRow
          icon="link"
          label="Copy webhook URL"
          onPress={() =>
            void (async () => {
              await Clipboard.setStringAsync(webhookUrl);
              setNotice("Webhook URL copied.");
            })()
          }
        />
      ) : null}
      {sidebarUrl ? (
        <ActionRow
          icon="link"
          label="Copy sidebar URL"
          onPress={() =>
            void (async () => {
              await Clipboard.setStringAsync(sidebarUrl);
              setNotice("Sidebar URL copied.");
            })()
          }
        />
      ) : null}
      {current.sidebarToken ? (
        <ActionRow
          icon="key"
          label="Copy sidebar token"
          onPress={() =>
            void (async () => {
              await Clipboard.setStringAsync(current.sidebarToken!);
              setNotice("Sidebar token copied.");
            })()
          }
        />
      ) : null}
      <SectionFooter>
        <Note tone={error ? "danger" : "secondary"}>
          {error ?? current.problem ?? notice ?? `${meta.shortDescription} Secrets are never shown again; leave empty to keep.`}
        </Note>
      </SectionFooter>
    </Section>
  );
}

type NetworkScannerRow = {
  id: Id<"networkScanners">;
  name: string;
  locationName: string | null;
  subnets: string[];
  tokenPrefix: string;
  lastSeenAt: number | null;
  lastScannerVersion: string | null;
  lastReportStats: { seen: number; assetsLinked: number } | null;
};

function NetworkScannerSection({
  enabled,
  entitled,
  scanners,
  siteUrl,
  onToggle,
  onCreate,
  onRevoke,
  onManualScan,
}: {
  enabled: boolean;
  entitled: boolean;
  scanners: readonly NetworkScannerRow[];
  siteUrl: string;
  onToggle: (next: boolean) => Promise<void>;
  onCreate: (name: string, subnets: string[], locationId?: Id<"locations">) => Promise<{ token: string }>;
  onRevoke: (scannerId: Id<"networkScanners">) => Promise<void>;
  onManualScan?: () => void;
}) {
  const [name, setName] = useState("");
  const [subnets, setSubnets] = useState("");
  const [locationId, setLocationId] = useState<string | null>(null);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pushUrl = buildEndpointUrl(siteUrl, "/api/v1/discovery/network");
  const tokenPlaceholder = issuedToken ?? "<scanner-token>";
  const cliCommand = pushUrl ? `npx @itam/network-scanner --url ${pushUrl} --token ${tokenPlaceholder}` : null;
  const dockerCommand = pushUrl
    ? `docker run --rm --network host -e NIDUS_SCANNER_URL=${pushUrl} -e NIDUS_SCANNER_TOKEN=${tokenPlaceholder} ghcr.io/nidus-sh/network-scanner:latest`
    : null;

  return (
    <Section title="Network scanner">
      {!entitled ? (
        <SectionFooter>
          <Note>Comes with the Device management add-on or the Business plan.</Note>
        </SectionFooter>
      ) : (
        <>
          <Switch
            label="Accept network scanner reports"
            value={enabled}
            onValueChange={(next) =>
              void (async () => {
                setBusy(true);
                setError(null);
                setNotice(null);
                try {
                  await onToggle(next);
                  setNotice(next ? "Network scanner turned on." : "Network scanner turned off.");
                } catch (caught) {
                  setError(errorMessage(caught));
                } finally {
                  setBusy(false);
                }
              })()
            }
          />
          {enabled && onManualScan ? (
            <ActionRow icon="discovery" label="Scan this Wi-Fi network now" onPress={onManualScan} />
          ) : null}
          {scanners.map((scanner) => (
            <ActionRow
              key={scanner.id}
              label={`${scanner.name} (${scanner.tokenPrefix}…)`}
              destructive
              disabled={busy}
              onPress={() =>
                Alert.alert(
                  `Revoke ${scanner.name}?`,
                  `${[
                    scanner.locationName,
                    scanner.subnets.length ? scanner.subnets.join(", ") : null,
                    scanner.lastSeenAt ? `Last scan ${formatDateTime(scanner.lastSeenAt)}` : "Waiting for first scan",
                  ]
                    .filter(Boolean)
                    .join(" · ")}\n\nRevoking stops this token immediately.`,
                  [
                    { text: "Cancel", style: "cancel" },
                    {
                      text: "Revoke",
                      style: "destructive",
                      onPress: () =>
                        void (async () => {
                          setBusy(true);
                          setError(null);
                          setNotice(null);
                          try {
                            await onRevoke(scanner.id);
                            setNotice(`${scanner.name} revoked.`);
                          } catch (caught) {
                            setError(errorMessage(caught));
                          } finally {
                            setBusy(false);
                          }
                        })(),
                    },
                  ],
                )
              }
            />
          ))}
          <Field
            key={`net-name-${formKey}`}
            label="New scanner name"
            placeholder="HQ Office"
            defaultValue={name}
            onChangeText={setName}
          />
          <Field
            key={`net-subnets-${formKey}`}
            label="Subnets (optional)"
            placeholder="10.0.10.0/24, 192.168.1.0/24"
            defaultValue={subnets}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setSubnets}
          />
          <LocationPicker
            value={locationId}
            onChange={setLocationId}
            noneLabel="Default location (optional)"
          />
          <ActionRow
            label={busy ? "Creating…" : "Add network scanner"}
            disabled={busy || !name.trim()}
            onPress={() =>
              void (async () => {
                setBusy(true);
                setError(null);
                setNotice(null);
                try {
                  const list = subnets
                    .split(/[,\n]+/)
                    .map((s) => s.trim())
                    .filter(Boolean);
                  const res = await onCreate(
                    name.trim(),
                    list,
                    locationId ? (locationId as Id<"locations">) : undefined,
                  );
                  setIssuedToken(res.token);
                  setName("");
                  setSubnets("");
                  setLocationId(null);
                  setFormKey((k) => k + 1);
                  setNotice("Scanner created. Copy the token now — it is shown once.");
                } catch (caught) {
                  setError(errorMessage(caught));
                } finally {
                  setBusy(false);
                }
              })()
            }
          />
          {issuedToken ? (
            <ActionRow
              icon="key"
              label="Copy new scanner token"
              onPress={() =>
                void (async () => {
                  await Clipboard.setStringAsync(issuedToken);
                  setNotice("Scanner token copied.");
                })()
              }
            />
          ) : null}
          {cliCommand ? (
            <ActionRow
              icon="computer"
              label="Copy npx CLI command"
              onPress={() =>
                void Clipboard.setStringAsync(cliCommand).then(() => setNotice("CLI command copied."))
              }
            />
          ) : null}
          {dockerCommand ? (
            <ActionRow
              icon="boxFill"
              label="Copy Docker command"
              onPress={() =>
                void Clipboard.setStringAsync(dockerCommand).then(() => setNotice("Docker command copied."))
              }
            />
          ) : null}
          {pushUrl ? (
            <ActionRow
              icon="link"
              label="Copy push API URL"
              onPress={() =>
                void (async () => {
                  await Clipboard.setStringAsync(pushUrl);
                  setNotice("Push API URL copied.");
                })()
              }
            />
          ) : null}
          <SectionFooter>
            <Note tone={error ? "danger" : "secondary"}>
              {error ??
                notice ??
                "Run the Nidus network scanner on your LAN (ARP, SNMP, mDNS) to find printers, switches, APs, cameras, and IoT. Tap a scanner above to inspect or revoke it."}
            </Note>
          </SectionFooter>
        </>
      )}
    </Section>
  );
}

type WarrantyRow = {
  provider: WarrantyProvider;
  label: string;
  enabled: boolean;
  fields: Record<string, string | null>;
  secretConfigured: boolean;
  secretLast4: string | null;
  updatedAt: number | null;
  problem: string | null;
};

const WARRANTY_META: Record<
  WarrantyProvider,
  { fields: SourceFieldSpec[]; secretLabel: string; help: string }
> = {
  dell: {
    fields: [{ key: "clientId", label: "TechDirect client ID", placeholder: "Client ID" }],
    secretLabel: "TechDirect client secret",
    help: "Register a TechDirect Warranty API key on Dell TechDirect to check Dell service tags automatically.",
  },
  lenovo: {
    fields: [],
    secretLabel: "Lenovo Warranty ClientId token",
    help: "Enter your Lenovo Support Warranty API ClientId token.",
  },
  hp: {
    fields: [
      { key: "apiKey", label: "HP Warranty API key", placeholder: "API key" },
      { key: "countryCode", label: "Country code", placeholder: "US" },
    ],
    secretLabel: "HP API secret",
    help: "Configure your HP Product Warranty API key, secret, and 2-letter ISO country code.",
  },
};

function WarrantyIntegrationsSection({
  providers,
  onSave,
}: {
  providers: readonly WarrantyRow[];
  onSave: (
    provider: WarrantyProvider,
    enabled: boolean,
    fields: Record<string, string>,
    secret?: string,
  ) => Promise<void>;
}) {
  const [selected, setSelected] = useState<WarrantyProvider>("dell");
  const current = providers.find((p) => p.provider === selected) ?? providers[0];
  const meta = current ? WARRANTY_META[current.provider] : null;
  const [enabled, setEnabled] = useState(current?.enabled ?? false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [secret, setSecret] = useState("");
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fieldsSig = current ? JSON.stringify(current.fields) : "";
  useEffect(() => {
    if (!current || !meta) return;
    setEnabled(current.enabled);
    setFields(Object.fromEntries(meta.fields.map((f) => [f.key, current.fields[f.key] ?? ""])));
    setSecret("");
    setError(null);
    setNotice(null);
    setFormKey((k) => k + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.provider, current?.enabled, current?.updatedAt, fieldsSig]);

  if (!current || !meta) return null;

  return (
    <Section title="Warranty lookup APIs">
      <Picker
        selectedValue={current.provider}
        onValueChange={(v) => setSelected(String(v) as WarrantyProvider)}
      >
        {providers.map((item) => (
          <Picker.Item
            key={item.provider}
            label={item.enabled ? `${item.label} · Enabled` : item.label}
            value={item.provider}
          />
        ))}
      </Picker>
      <Switch label={`Enable ${current.label}`} value={enabled} onValueChange={setEnabled} />
      {meta.fields.map((f) => (
        <Field
          key={`${current.provider}-${f.key}-${formKey}`}
          label={f.label}
          placeholder={f.placeholder}
          defaultValue={fields[f.key] ?? ""}
          autoCapitalize={f.key === "countryCode" ? "characters" : "none"}
          autoCorrect={false}
          onChangeText={(text) => setFields((prev) => ({ ...prev, [f.key]: text }))}
        />
      ))}
      <Field
        key={`${current.provider}-secret-${formKey}`}
        placeholder={
          current.secretConfigured
            ? current.secretLast4
              ? `${meta.secretLabel} (…${current.secretLast4})`
              : `${meta.secretLabel} (saved)`
            : meta.secretLabel
        }
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={setSecret}
      />
      <ActionRow
        label={busy ? "Saving…" : `Save ${current.label} warranty`}
        disabled={busy}
        onPress={() =>
          void (async () => {
            setBusy(true);
            setError(null);
            setNotice(null);
            try {
              const cleaned = Object.fromEntries(
                Object.entries(fields).map(([k, v]) => [k, v.trim()]),
              );
              await onSave(current.provider, enabled, cleaned, secret.trim() || undefined);
              setSecret("");
              setFormKey((k) => k + 1);
              setNotice(`${current.label} warranty saved.`);
            } catch (caught) {
              setError(errorMessage(caught));
            } finally {
              setBusy(false);
            }
          })()
        }
      />
      <SectionFooter>
        <Note tone={error ? "danger" : "secondary"}>
          {error ?? current.problem ?? notice ?? meta.help}
        </Note>
      </SectionFooter>
    </Section>
  );
}

export default function AdminIntegrationsScreen() {
  const session = useSession();
  const router = useListRouter();
  const discovery = useLive(api.discovery.getSettings, {});
  const deviceSources = useLive(api.deviceSources.getSettings, {});
  const networkScanner = useLive(api.networkScanners.getSettings, {});
  const ticketing = useLive(api.support.listProviderSettings, {});
  const warranty = useLive(api.warranty.getSettings, {});

  const updateIntune = useMutation(api.discovery.updateIntune);
  const updateDatto = useMutation(api.discovery.updateDatto);
  const syncDiscovery = useMutation(api.discovery.syncNow);
  const saveDeviceSource = useMutation(api.deviceSources.saveSettings);
  const setNetworkEnabled = useMutation(api.networkScanners.setEnabled);
  const createNetworkScanner = useMutation(api.networkScanners.createScanner);
  const revokeNetworkScanner = useMutation(api.networkScanners.revokeScanner);
  const saveTicketing = useMutation(api.support.saveProviderSettings);
  const testTicketing = useAction(api.support.testProviderConnection);
  const syncTicketing = useMutation(api.support.syncProviderNow);
  const saveWarranty = useMutation(api.warranty.saveSettings);

  const [intuneOn, setIntuneOn] = useState(false);
  const [intuneCustom, setIntuneCustom] = useState(false);
  const [intuneDirectory, setIntuneDirectory] = useState("");
  const [intuneClient, setIntuneClient] = useState("");
  const [intuneSecret, setIntuneSecret] = useState("");

  const [dattoOn, setDattoOn] = useState(false);
  const [dattoUrl, setDattoUrl] = useState("");
  const [dattoKey, setDattoKey] = useState("");
  const [dattoSecret, setDattoSecret] = useState("");

  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (discovery.status !== "ready") return;
    setIntuneOn(discovery.data.intune.enabled);
    setIntuneCustom(discovery.data.intune.credentialSource === "custom");
    setIntuneDirectory(discovery.data.intune.directoryId ?? "");
    setIntuneClient(discovery.data.intune.clientId ?? "");
    setDattoOn(discovery.data.datto.enabled);
    setDattoUrl(discovery.data.datto.apiUrl ?? "");
    setFormKey((k) => k + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discovery.status, discovery.data?.intune.updatedAt, discovery.data?.datto.updatedAt]);

  async function act(ok: string, fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(ok);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (discovery.status === "loading") {
    return (
      <>
        <Stack.Screen options={{ title: "Integrations" }} />
        <Loading />
      </>
    );
  }
  if (discovery.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Integrations" }} />
        <Message icon="warning" title="Couldn't load integrations" message={discovery.error} />
      </>
    );
  }

  const intune = discovery.data.intune;
  const datto = discovery.data.datto;

  return (
    <>
      <Stack.Screen options={{ title: "Integrations" }} />
      <FormScreen>
        {notice ? (
          <Section>
            <SectionFooter>
              <Note>{notice}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />

        <Section title="Microsoft Intune">
          <Switch label="Intune" value={intuneOn} onValueChange={setIntuneOn} />
          <Picker selectedValue={intuneCustom ? "custom" : "entra"} onValueChange={(v) => setIntuneCustom(v === "custom")}>
            <Picker.Item label="Use Entra sign-in app" value="entra" />
            <Picker.Item label="Separate app" value="custom" />
          </Picker>
          {intuneCustom ? (
            <>
              <Field
                key={`intune-dir-${formKey}`}
                label="Directory ID"
                defaultValue={intuneDirectory}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setIntuneDirectory}
              />
              <Field
                key={`intune-client-${formKey}`}
                label="Client ID"
                defaultValue={intuneClient}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setIntuneClient}
              />
              <Field
                key={`intune-secret-${formKey}`}
                placeholder={intune.clientSecretLast4 ? `Client secret (…${intune.clientSecretLast4})` : "Client secret"}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setIntuneSecret}
              />
            </>
          ) : null}
          <ActionRow
            label="Save Intune"
            disabled={busy}
            onPress={() =>
              void act("Intune saved.", async () => {
                await updateIntune({
                  enabled: intuneOn,
                  credentialSource: intuneCustom ? "custom" : "entra",
                  directoryId: intuneDirectory.trim() || undefined,
                  clientId: intuneClient.trim() || undefined,
                  clientSecret: intuneSecret.trim() || undefined,
                });
                setIntuneSecret("");
                setFormKey((k) => k + 1);
              })
            }
          />
          <ActionRow label="Sync Intune now" disabled={busy} onPress={() => void act("Intune sync started.", () => syncDiscovery({ provider: "intune" }))} />
          <SectionFooter>
            <Note>{intune.problem ?? "Needs DeviceManagementManagedDevices.Read.All (application)."}</Note>
          </SectionFooter>
        </Section>

        <Section title="Datto RMM">
          <Switch label="Datto RMM" value={dattoOn} onValueChange={setDattoOn} />
          <Field
            key={`datto-url-${formKey}`}
            label="API URL"
            placeholder="https://…-api.centrastage.net"
            defaultValue={dattoUrl}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setDattoUrl}
          />
          <Field
            key={`datto-key-${formKey}`}
            placeholder={datto.apiKeyLast4 ? `API key (…${datto.apiKeyLast4})` : "API key"}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setDattoKey}
          />
          <Field
            key={`datto-secret-${formKey}`}
            placeholder={datto.apiSecretLast4 ? `API secret key (…${datto.apiSecretLast4})` : "API secret key"}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setDattoSecret}
          />
          <ActionRow
            label="Save Datto"
            disabled={busy}
            onPress={() =>
              void act("Datto saved.", async () => {
                await updateDatto({
                  enabled: dattoOn,
                  apiUrl: dattoUrl.trim(),
                  apiKey: dattoKey.trim() || undefined,
                  apiSecret: dattoSecret.trim() || undefined,
                });
                setDattoKey("");
                setDattoSecret("");
                setFormKey((k) => k + 1);
              })
            }
          />
          <ActionRow label="Sync Datto now" disabled={busy} onPress={() => void act("Datto sync started.", () => syncDiscovery({ provider: "datto" }))} />
          <SectionFooter>
            <Note>{datto.problem ?? "In Datto RMM, Setup → Users: generate API keys for a user with API access, then copy the API URL, key and secret key."}</Note>
          </SectionFooter>
        </Section>

        {(deviceSources.data?.settings ?? []).map((source) => (
          <DeviceSourceSection
            key={source.provider}
            source={source}
            onSave={async (enabled, fields, secret) => {
              await saveDeviceSource({ provider: source.provider, enabled, fields, secret });
            }}
            onSync={async () => {
              await syncDiscovery({ provider: source.provider });
            }}
          />
        ))}

        {networkScanner.status === "ready" ? (
          <NetworkScannerSection
            enabled={networkScanner.data.enabled}
            entitled={networkScanner.data.entitled}
            scanners={networkScanner.data.scanners}
            siteUrl={session.backend.siteUrl}
            onToggle={async (next) => {
              await setNetworkEnabled({ enabled: next });
            }}
            onCreate={async (name, subnets, locationId) =>
              await createNetworkScanner({
                name,
                ...(locationId ? { locationId } : {}),
                ...(subnets.length > 0 ? { subnets } : {}),
              })
            }
            onRevoke={async (scannerId) => {
              await revokeNetworkScanner({ scannerId });
            }}
            onManualScan={() => router.push(routes.networkScan)}
          />
        ) : null}

        {warranty.status === "ready" ? (
          <WarrantyIntegrationsSection
            providers={warranty.data.providers}
            onSave={async (provider, enabled, fields, secret) => {
              await saveWarranty({ provider, enabled, fields, secret });
            }}
          />
        ) : null}

        {ticketing.status === "ready" ? (
          <TicketingIntegrationsSection
            entitled={ticketing.data.entitled}
            providers={ticketing.data.providers}
            siteUrl={session.backend.siteUrl}
            onSave={async (provider, enabled, fields, secrets) => {
              await saveTicketing({ provider, enabled, fields, secrets });
            }}
            onTest={async (provider) => await testTicketing({ provider })}
            onSync={async (provider) => {
              await syncTicketing({ provider });
            }}
          />
        ) : ticketing.status === "error" ? (
          <Section title="Ticketing">
            <SectionFooter>
              <Note tone="danger">{ticketing.error}</Note>
            </SectionFooter>
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
