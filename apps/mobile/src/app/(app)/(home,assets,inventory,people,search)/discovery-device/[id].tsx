import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { NETWORK_DEVICE_TYPE_LABELS, NETWORK_DISCOVERY_METHOD_LABELS } from "@itam/shared";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, relativeTime } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { type Bucket, sourceLabel } from "../discovery";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function DiscoveryDeviceScreen() {
  const { id, bucket, externalId } = useLocalSearchParams<{ id: string; bucket?: Bucket; externalId?: string }>();
  const router = useRouter();
  const theme = useTheme();
  const { can } = useSession();
  const { busy, run } = useRun();
  const queue = useLive(api.discovery.queue, {
    bucket: bucket ?? "new",
    search: externalId?.trim() || undefined,
  });
  const decide = useMutation(api.discovery.decide);
  const reopen = useMutation(api.discovery.reopen);
  if (queue.status === "loading") return <Loading />;
  if (queue.status === "error") return <Message icon="warning" title="Couldn't load" message={queue.error} />;
  const device = queue.data.candidates.find((row) => row.id === id);
  if (!device) return <Message icon="discovery" title="This device moved" message="It was approved, ignored or linked. Pull back to the list." />;
  const candidateId = device.id as Id<"discoveryCandidates">;

  return (
    <>
      <Stack.Screen options={{ title: device.displayName, headerLargeTitle: false }} />
      <FormScreen>
        <Section>
          <InfoRow label="Source" value={sourceLabel(device.source)} />
          <InfoRow label="Status" value={device.status.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())} />
          {device.manufacturer ? <InfoRow label="Manufacturer" value={device.manufacturer} /> : null}
          {device.model ? <InfoRow label="Model" value={device.model} /> : null}
          {device.serialRaw ? <InfoRow label="Serial" value={device.serialRaw} /> : null}
          {device.deviceType ? <InfoRow label="Device type" value={NETWORK_DEVICE_TYPE_LABELS[device.deviceType]} /> : null}
          {device.ipAddress ? <InfoRow label="IP address" value={device.ipAddress} /> : null}
          {device.macAddress ? <InfoRow label="MAC address" value={device.macAddress} /> : null}
          {device.discoveryMethods?.length ? (
            <InfoRow
              label="Found via"
              value={device.discoveryMethods.map((m) => NETWORK_DISCOVERY_METHOD_LABELS[m]).join(" + ")}
            />
          ) : null}
          {device.scannerName ? <InfoRow label="Scanner" value={device.scannerName} /> : null}
          {device.locationHint ? <InfoRow label="Network location" value={device.locationHint} /> : null}
          <InfoRow label="Last seen" value={relativeTime(device.lastSeenAt)} />
          {device.absentSince ? <InfoRow label="Missing since" value={formatDate(device.absentSince)} /> : null}
        </Section>
        {device.conflictFlags?.length ? (
          <Section title="Conflicts">
            {device.conflictFlags.map((flag) => (
              <NavRow key={flag} icon="warning" iconColor={theme.warning} title={flag.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())} />
            ))}
          </Section>
        ) : null}
        {device.linkedAssetId ? (
          <Section title="Linked asset">
            <NavRow icon="assets" title="Open asset" onPress={() => router.push(routes.asset(device.linkedAssetId!))} />
          </Section>
        ) : device.proposedAssetId && device.proposedAssetTag ? (
          <Section title="Suggested match">
            <NavRow title={device.proposedAssetTag} value={device.proposedAssetName ?? undefined} onPress={() => router.push(routes.asset(device.proposedAssetId!))} />
          </Section>
        ) : null}
        {can("discovery.approve") ? (
          <Section>
            {device.status === "ignored" ? (
              <ActionRow
                icon="undo"
                label="Reopen for review"
                disabled={busy}
                onPress={() =>
                  void run(async () => {
                    await reopen({ candidateId });
                    router.back();
                  })
                }
              />
            ) : device.status !== "approved" ? (
              <>
                <ActionRow
                  icon="checkCircle"
                  label={device.proposedAssetId ? "Approve or link…" : "Approve or link…"}
                  onPress={() =>
                    router.push({
                      pathname: "/approve-device",
                      params: { id: device.id, bucket: bucket ?? "new", externalId: device.externalId },
                    })
                  }
                />
                <ActionRow
                  icon="eyeOff"
                  label="Ignore"
                  destructive
                  disabled={busy}
                  onPress={() =>
                    void run(async () => {
                      await decide({ candidateId, decision: "ignore" });
                      router.back();
                    })
                  }
                />
              </>
            ) : null}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
