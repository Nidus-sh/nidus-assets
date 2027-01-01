import { api } from "@itam/convex/api";
import {
  EXTERNAL_SOURCE_LABELS,
  EXTERNAL_SOURCES,
  NETWORK_DEVICE_TYPE_LABELS,
  PULL_EXTERNAL_SOURCES,
  type ExternalSource,
} from "@itam/shared";
import { Picker } from "@expo/ui";
import { useLocalSearchParams, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useDebounced, useLive, useMutation, useRun } from "~/lib/data";
import { relativeTime } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export const BUCKETS = [
  ["new", "New"],
  ["proposed", "Proposed"],
  ["conflict", "Conflicts"],
  ["ignored", "Ignored"],
  ["approved", "Approved"],
  ["absent", "Missing"],
] as const;
export type Bucket = (typeof BUCKETS)[number][0];
export const sourceLabel = (source: string) =>
  EXTERNAL_SOURCE_LABELS[source as keyof typeof EXTERNAL_SOURCE_LABELS] ?? source.charAt(0).toUpperCase() + source.slice(1);

/** Devices Intune, Datto, Jamf, Kandji and Google report, waiting to be approved, linked or ignored. */
export default function DiscoveryScreen() {
  const params = useLocalSearchParams<{ bucket?: Bucket }>();
  const router = useListRouter();
  const theme = useTheme();
  const { can, access } = useSession();
  const { run } = useRun();
  const [bucket, setBucket] = useState<Bucket>(params.bucket ?? "new");
  const [sourceFilter, setSourceFilter] = useState<ExternalSource | "">("");
  const [manufacturer, setManufacturer] = useState("");
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebounced(query.trim(), 250);
  useEffect(() => {
    if (params.bucket) setBucket(params.bucket);
  }, [params.bucket]);
  const queue = useLive(api.discovery.queue, {
    bucket,
    search: debouncedQuery || undefined,
    source: sourceFilter || undefined,
    manufacturer: manufacturer || undefined,
  });
  const syncNow = useMutation(api.discovery.syncNow);
  const loadSample = useMutation(api.discovery.loadSample);
  const manualScanAccess = useLive(api.networkScanners.getManualScanAccess, can("discovery.approve") ? {} : "skip");
  const canManualScan = Boolean(can("discovery.approve") && manualScanAccess.data?.allowed);
  // Only sources that are on and set up, like the Swift app.
  const sources = Object.entries(queue.data?.health ?? {})
    .filter(([, health]) => !!health && (health as { enabled: boolean }).enabled && (health as { configured: boolean }).configured)
    .map(([provider, health]) => ({
      provider,
      name: sourceLabel(provider),
      pushOnly: !(PULL_EXTERNAL_SOURCES as readonly string[]).includes(provider),
      health: health as { enabled: boolean; configured: boolean; problem: string | null; lastStatus: string | null; lastStartedAt: number | null; lastFinishedAt: number | null; lastError: string | null },
    }));
  const pullSources = sources.filter((source) => !source.pushOnly);
  const showSync =
    (can("admin.access") && pullSources.length > 0) ||
    (queue.data?.sampleSyncAllowed && can("discovery.approve")) ||
    canManualScan;
  const count = (key: Bucket) => (queue.data?.counts ? queue.data.counts[key] : undefined);
  const inColumn = Boolean(useListColumn());
  const openSyncMenu = () =>
    Alert.alert("Discovery sync", undefined, [
      ...(canManualScan
        ? [{ text: "Scan Wi-Fi network", onPress: () => router.push(routes.networkScan) }]
        : []),
      ...(can("admin.access")
        ? pullSources
            .filter((source) => source.health.enabled && source.health.configured)
            .map((source) => ({
              text: `Sync ${source.name}`,
              onPress: () =>
                void run(async () => {
                  await syncNow({ provider: source.provider as never });
                  Alert.alert(`${source.name} sync started.`, "The list updates as devices arrive.");
                }),
            }))
        : []),
      ...(queue.data?.sampleSyncAllowed && can("discovery.approve")
        ? [{ text: "Load sample devices", onPress: () => void run(() => loadSample({})) }]
        : []),
      { text: "Cancel", style: "cancel" as const },
    ]);

  return (
    <>
      <ScreenOptions
        options={{
          title: "Discovery",
          headerSearchBarOptions: { placeholder: "Name, serial, IP, MAC, or model", onChangeText: (event) => setQuery(event.nativeEvent.text) },
        }}
        columnRight={showSync ? () => <HeaderButton icon="sync" label="Sync" onPress={openSyncMenu} /> : undefined}
      />
      {!inColumn && showSync ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="Sync">
            {canManualScan ? (
              <Stack.Toolbar.MenuAction onPress={() => router.push(routes.networkScan)}>Scan Wi-Fi network</Stack.Toolbar.MenuAction>
            ) : null}
            {can("admin.access")
              ? pullSources.map((source) => (
                  <Stack.Toolbar.MenuAction
                    key={source.provider}
                    disabled={!(source.health.enabled && source.health.configured)}
                    subtitle={source.health.enabled && source.health.configured ? undefined : "Not set up. Connect it under Admin → Integrations."}
                    onPress={() => void run(async () => {
                      await syncNow({ provider: source.provider as never });
                      Alert.alert(`${source.name} sync started.`, "The list updates as devices arrive.");
                    })}
                  >
                    {`Sync ${source.name}`}
                  </Stack.Toolbar.MenuAction>
                ))
              : null}
            {queue.data?.sampleSyncAllowed && can("discovery.approve") ? (
              <Stack.Toolbar.MenuAction onPress={() => void run(() => loadSample({}))}>Load sample devices</Stack.Toolbar.MenuAction>
            ) : null}
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}
      {queue.status === "loading" && !queue.data ? (
        <Loading />
      ) : queue.status === "error" ? (
        <Message icon="warning" title="Couldn't load" message={queue.error} />
      ) : (
        <FormScreen>
          {(access && can("discovery.read") && !("locationScope" in access && access.locationScope)) || canManualScan ? (
            <Section>
              {access && can("discovery.read") && !("locationScope" in access && access.locationScope) ? (
                <NavRow title="SaaS apps" subtitle="Entra sign-ins and consent" onPress={() => router.push(routes.saas)} />
              ) : null}
              {canManualScan ? (
                <NavRow
                  icon="discovery"
                  title="Scan Wi-Fi network"
                  subtitle="Find printers, switches, APs, and IoT on this LAN"
                  onPress={() => router.push(routes.networkScan)}
                />
              ) : null}
            </Section>
          ) : null}
          <Section>
            <Picker selectedValue={bucket} onValueChange={(value) => setBucket(value as Bucket)}>
              {BUCKETS.map(([value, label]) => (
                <Picker.Item key={value} label={`${label}${count(value) != null ? ` (${count(value)})` : ""}`} value={value} />
              ))}
            </Picker>
            <Picker selectedValue={sourceFilter} onValueChange={(value) => setSourceFilter(value as ExternalSource | "")}>
              <Picker.Item label="All sources" value="" />
              {EXTERNAL_SOURCES.map((src) => (
                <Picker.Item key={src} label={`Source: ${sourceLabel(src)}`} value={src} />
              ))}
            </Picker>
            {(queue.data.manufacturers?.length ?? 0) > 0 ? (
              <Picker selectedValue={manufacturer} onValueChange={(value) => setManufacturer(String(value))}>
                <Picker.Item label="All manufacturers" value="" />
                {queue.data.manufacturers.map((m) => (
                  <Picker.Item key={m} label={`Make: ${m}`} value={m} />
                ))}
              </Picker>
            ) : null}
          </Section>
          {can("admin.access") && sources.length > 0 ? (
            <Section title="Sources">
              {sources.map((source) => {
                const h = source.health;
                const status = !h.enabled
                  ? "Off"
                  : !h.configured
                    ? "Not set up"
                    : h.lastStatus === "running"
                      ? "Syncing…"
                      : h.lastStatus === "failed"
                        ? "Failed"
                        : h.lastStatus === "succeeded"
                          ? "OK"
                          : source.pushOnly
                            ? "Listening"
                            : "Never synced";
                const detail = h.problem ?? (h.lastStatus === "failed" ? h.lastError : null) ?? ((h.lastFinishedAt ?? h.lastStartedAt) ? `${source.pushOnly ? "Last scan" : "Last sync"} ${relativeTime(h.lastFinishedAt ?? h.lastStartedAt)}` : null);
                return <NavRow key={source.provider} title={source.name} subtitle={detail ?? undefined} value={status} />;
              })}
            </Section>
          ) : null}
          <Section>
            {queue.data.candidates.length === 0 ? <InfoRow label={`Nothing in ${BUCKETS.find(([v]) => v === bucket)?.[1]}`} value="" /> : null}
            {queue.data.candidates.map((device) => (
              <NavRow
                key={device.id}
                icon={device.conflictFlags?.length ? "warning" : device.linkedAssetId ? "checkCircle" : "computer"}
                iconColor={device.conflictFlags?.length ? theme.warning : undefined}
                title={device.displayName}
                subtitle={[
                  [
                    device.deviceType ? NETWORK_DEVICE_TYPE_LABELS[device.deviceType] : null,
                    device.manufacturer,
                    device.model,
                    device.serialRaw,
                  ]
                    .filter(Boolean)
                    .join(" · "),
                  [device.ipAddress, device.macAddress, device.scannerName].filter(Boolean).join(" · ") || null,
                  device.proposedAssetTag ? `Matches ${device.proposedAssetTag} ${device.proposedAssetName ?? ""}` : null,
                  device.conflictFlags?.length ? device.conflictFlags.map((flag) => flag.replace(/_/g, " ")).join(", ") : null,
                ]
                  .filter(Boolean)
                  .join("\n")}
                value={sourceLabel(device.source)}
                onPress={() =>
                  router.push({
                    pathname: "/discovery-device/[id]",
                    params: { id: device.id, bucket, externalId: device.externalId },
                  })
                }
              />
            ))}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
