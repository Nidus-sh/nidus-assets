import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { NETWORK_DEVICE_TYPE_LABELS, NETWORK_DISCOVERY_METHOD_LABELS } from "@itam/shared";
import { Switch } from "@expo/ui";
import * as Application from "expo-application";
import { useEffect, useState } from "react";
import { Alert, Platform } from "react-native";
import { LocationPicker } from "~/components/pickers";
import { ActionRow, Field, FormScreen, InfoRow, Loading, Message, NavRow, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import {
  cancelMobileNetworkScan,
  chunkScanDevices,
  getMobileNetworkInfo,
  isNativeNetworkScannerAvailable,
  runMobileNetworkScan,
  type MobileNetworkInfo,
  type MobileScanProgress,
  type MobileScannedDevice,
} from "~/lib/network-scan";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary };

function splitList(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function deviceKey(device: MobileScannedDevice, index: number): string {
  return `${device.ipAddress}:${device.macAddress ?? ""}:${index}`;
}

/** On-demand Wi-Fi LAN scan (mDNS, SNMP v1/v2c, TCP reachability, rDNS). */
export default function NetworkScanScreen() {
  const { can } = useSession();
  const router = useListRouter();
  const theme = useTheme();
  const canApprove = can("discovery.approve");
  const access = useLive(api.networkScanners.getManualScanAccess, canApprove ? {} : "skip");
  const submitManualScan = useMutation(api.networkScanners.submitManualScan);

  const [netInfo, setNetInfo] = useState<MobileNetworkInfo | null>(null);
  const [subnetsText, setSubnetsText] = useState("");
  const [locationId, setLocationId] = useState<string | null>(null);
  const [snmpCommunity, setSnmpCommunity] = useState("public");
  const [excludeText, setExcludeText] = useState("");
  const [enableMdns, setEnableMdns] = useState(true);
  const [enableSnmp, setEnableSnmp] = useState(true);
  const [enableTcpProbe, setEnableTcpProbe] = useState(true);
  const [formKey, setFormKey] = useState(0);

  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<MobileScanProgress | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanSummary, setScanSummary] = useState<{ subnets: string[]; durationMs: number } | null>(null);
  const [devices, setDevices] = useState<MobileScannedDevice[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);

  const refreshNetworkInfo = async () => {
    try {
      const info = await getMobileNetworkInfo();
      setNetInfo(info);
      if (info.subnet) {
        setSubnetsText((prev) => {
          if (prev.trim()) return prev;
          setFormKey((k) => k + 1);
          return info.subnet ?? "";
        });
      }
    } catch {
      setNetInfo({ onWifi: false, deviceName: Platform.OS === "ios" ? "iPhone" : "Android" });
    }
  };

  useEffect(() => {
    void refreshNetworkInfo();
    return () => {
      cancelMobileNetworkScan();
    };
  }, []);

  if (!canApprove) {
    return (
      <>
        <ScreenOptions options={{ title: "Scan Wi-Fi network" }} />
        <Message icon="lock" title="Discovery approval needed" message="Your role cannot submit manual network scans." />
      </>
    );
  }

  if (access.status === "loading" && !access.data) {
    return (
      <>
        <ScreenOptions options={{ title: "Scan Wi-Fi network" }} />
        <Loading />
      </>
    );
  }

  if (access.status === "error") {
    return (
      <>
        <ScreenOptions options={{ title: "Scan Wi-Fi network" }} />
        <Message icon="warning" title="Couldn't load" message={access.error} />
      </>
    );
  }

  if (access.data && !access.data.allowed) {
    const reason = !access.data.entitled
      ? "Network scanning needs the Device management add-on or the Business plan."
      : access.data.explicitlyDisabled
        ? "Network scanner discovery is turned off in Administration → Integrations."
        : "Manual network scanning requires access to all company locations.";
    return (
      <>
        <ScreenOptions options={{ title: "Scan Wi-Fi network" }} />
        <Message icon="discovery" title="Network scanning unavailable" message={reason} />
      </>
    );
  }

  const startScan = async () => {
    setScanError(null);
    setScanSummary(null);
    setDevices([]);
    setSelected(new Set());
    setProgress({ stage: "init", message: "Starting Wi-Fi network scan…" });
    setScanning(true);
    try {
      const subnets = splitList(subnetsText);
      const exclude = splitList(excludeText);
      const res = await runMobileNetworkScan(
        {
          ...(subnets.length > 0 ? { subnets } : {}),
          snmpCommunity: snmpCommunity.trim() || "public",
          enableMdns,
          enableSnmp,
          enableTcpProbe,
          enableReverseDns: true,
          ...(exclude.length > 0 ? { exclude } : {}),
        },
        (event) => setProgress(event),
      );
      setScanSummary({ subnets: res.subnets, durationMs: res.durationMs });
      setDevices(res.devices);
      setSelected(new Set(res.devices.map((d, i) => deviceKey(d, i))));
    } catch (caught) {
      const msg = errorMessage(caught);
      if (!/cancel/i.test(msg)) setScanError(msg);
    } finally {
      setScanning(false);
    }
  };

  const selectedDevices = devices.filter((d, i) => selected.has(deviceKey(d, i)));

  const toggleDevice = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSubmit = async () => {
    if (selectedDevices.length === 0) return;
    setSubmitting(true);
    setScanError(null);
    try {
      let upserted = 0;
      let assetsLinked = 0;
      let assetsCreated = 0;
      const platform = Platform.OS === "ios" ? "ios" : "android";
      const deviceLabel = netInfo?.deviceName || (platform === "ios" ? "iOS" : "Android");
      const scannerLabel = `${deviceLabel} (Manual)`;
      const scannerVersion = Application.nativeApplicationVersion ?? undefined;

      for (const batch of chunkScanDevices(selectedDevices)) {
        const res = await submitManualScan({
          devices: batch,
          ...(locationId ? { locationId: locationId as Id<"locations"> } : {}),
          scannerLabel,
          ...(scannerVersion ? { scannerVersion } : {}),
          platform,
        });
        upserted += res.stats.upserted;
        assetsLinked += res.stats.assetsLinked;
        assetsCreated += res.stats.assetsCreated;
      }

      const detail = [
        assetsLinked > 0 ? `${assetsLinked} auto-linked` : null,
        assetsCreated > 0 ? `${assetsCreated} created` : null,
      ]
        .filter(Boolean)
        .join(", ");
      Alert.alert(
        "Sent to Discovery",
        `Sent ${upserted} ${upserted === 1 ? "device" : "devices"} to Discovery${detail ? ` (${detail})` : ""}.`,
        [{ text: "OK", onPress: () => router.back() }],
      );
    } catch (caught) {
      setScanError(errorMessage(caught));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <ScreenOptions options={{ title: "Scan Wi-Fi network" }} />
      <FormScreen>
        {!isNativeNetworkScannerAvailable ? (
          <Section title="Rebuild required">
            <SectionFooter>
              <Note tone="danger">
                The native network scanner module is not included in this build. Rebuild the iOS/Android app with Expo prebuild to enable on-device Wi-Fi scanning.
              </Note>
            </SectionFooter>
          </Section>
        ) : null}

        <Section title="Current Wi-Fi">
          <InfoRow label="Status" value={netInfo?.onWifi ? "Connected to Wi-Fi" : "Not on Wi-Fi"} />
          {netInfo?.ipAddress ? <InfoRow label="Device IP" value={netInfo.ipAddress} /> : null}
          {netInfo?.subnet ? <InfoRow label="Detected subnet" value={netInfo.subnet} /> : null}
          <ActionRow icon="refresh" label="Refresh network info" disabled={scanning} onPress={() => void refreshNetworkInfo()} />
          <SectionFooter>
            <Note>
              Mobile scans run in the foreground over Wi-Fi using mDNS/Bonjour, SNMP v1/v2c, and TCP reachability. iOS and Android hide the system ARP table, so MAC addresses appear for SNMP-enabled devices only. Manual scans never mark devices from dedicated scanners absent.
            </Note>
          </SectionFooter>
        </Section>

        <Section title="Scan options">
          <Field
            key={`subnets-${formKey}`}
            label="Subnets (optional)"
            placeholder="10.0.10.0/24"
            defaultValue={subnetsText}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setSubnetsText}
          />
          <LocationPicker value={locationId} onChange={setLocationId} noneLabel="Site location (optional)" />
          <Field
            label="SNMP community"
            placeholder="public"
            defaultValue={snmpCommunity}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setSnmpCommunity}
          />
          <Field
            label="Exclude (optional)"
            placeholder="10.0.10.1, 10.0.10.200/29"
            defaultValue={excludeText}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setExcludeText}
          />
          <Switch label="mDNS / Bonjour" value={enableMdns} onValueChange={setEnableMdns} />
          <Switch label="SNMP v1 / v2c" value={enableSnmp} onValueChange={setEnableSnmp} />
          <Switch label="TCP subnet probe" value={enableTcpProbe} onValueChange={setEnableTcpProbe} />
          {scanning ? (
            <>
              <InfoRow label="Progress" value={progress?.message ?? "Scanning…"} />
              <ActionRow icon="cancel" label="Cancel scan" destructive onPress={() => void cancelMobileNetworkScan()} />
            </>
          ) : (
            <ActionRow
              icon="discovery"
              label={devices.length > 0 ? "Scan again" : "Start Wi-Fi scan"}
              disabled={!isNativeNetworkScannerAvailable || submitting || (!enableMdns && !enableSnmp && !enableTcpProbe)}
              onPress={() => void startScan()}
            />
          )}
          {scanError ? (
            <SectionFooter>
              <Note tone="danger">{scanError}</Note>
            </SectionFooter>
          ) : null}
        </Section>

        {scanSummary ? (
          <Section
            title={`Found ${devices.length} ${devices.length === 1 ? "device" : "devices"} (${(scanSummary.durationMs / 1000).toFixed(1)}s)`}
          >
            {devices.length === 0 ? (
              <InfoRow label="No devices responded" value="" />
            ) : (
              <>
                <ActionRow
                  icon="checklist"
                  label={selectedDevices.length === devices.length ? "Deselect all" : "Select all"}
                  disabled={submitting}
                  onPress={() =>
                    setSelected(
                      selectedDevices.length === devices.length
                        ? new Set()
                        : new Set(devices.map((d, i) => deviceKey(d, i))),
                    )
                  }
                />
                {devices.map((device, index) => {
                  const key = deviceKey(device, index);
                  const isChecked = selected.has(key);
                  const methods = device.discoveryMethods
                    .map((m) => NETWORK_DISCOVERY_METHOD_LABELS[m] ?? m)
                    .join(", ");
                  return (
                    <NavRow
                      key={key}
                      icon={isChecked ? "checkCircle" : "computer"}
                      iconColor={isChecked ? theme.tint : undefined}
                      title={device.name ?? device.hostname ?? device.ipAddress}
                      subtitle={[
                        [NETWORK_DEVICE_TYPE_LABELS[device.deviceType], device.manufacturer, device.model, device.serial ? `S/N ${device.serial}` : null]
                          .filter(Boolean)
                          .join(" · "),
                        [device.ipAddress, device.macAddress, methods].filter(Boolean).join(" · "),
                      ]
                        .filter(Boolean)
                        .join("\n")}
                      value={isChecked ? "Selected" : "Skipped"}
                      onPress={() => toggleDevice(key)}
                    />
                  );
                })}
                <ActionRow
                  icon="upload"
                  label={
                    submitting
                      ? "Sending…"
                      : `Send ${selectedDevices.length} ${selectedDevices.length === 1 ? "device" : "devices"} to Discovery`
                  }
                  disabled={submitting || selectedDevices.length === 0}
                  onPress={() => void handleSubmit()}
                />
              </>
            )}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
