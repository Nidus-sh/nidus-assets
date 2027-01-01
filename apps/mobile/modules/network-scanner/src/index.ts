import { type EventSubscription, requireOptionalNativeModule } from "expo-modules-core";
import {
  chunkScanDevices,
  normalizeMobileScanResult,
  type MobileScannedDevice,
  type RawNativeDevice,
} from "./normalize";

export { chunkScanDevices, normalizeMobileScanResult, type MobileScannedDevice, type RawNativeDevice };

export type MobileNetworkInfo = {
  onWifi: boolean;
  interfaceName?: string | null;
  ipAddress?: string | null;
  subnet?: string | null;
  deviceName: string;
};

export type MobileScanProgress = {
  stage: "init" | "arp_mdns" | "snmp" | "rdns" | "done" | string;
  message: string;
  found?: number;
};

export type MobileScanOptions = {
  subnets?: string[];
  snmpCommunity?: string;
  snmpPort?: number;
  snmpTimeoutMs?: number;
  mdnsWaitMs?: number;
  concurrency?: number;
  enableMdns?: boolean;
  enableSnmp?: boolean;
  enableTcpProbe?: boolean;
  enableReverseDns?: boolean;
  exclude?: string[];
};

type Native = {
  getNetworkInfo(): Promise<string>;
  scan(optionsJson: string): Promise<string>;
  cancel(): boolean;
  addListener(event: "onProgress", listener: (event: MobileScanProgress) => void): EventSubscription;
};

const native = requireOptionalNativeModule<Native>("NetworkScanner");

export const isNativeNetworkScannerAvailable = native !== null;

export async function getMobileNetworkInfo(): Promise<MobileNetworkInfo> {
  if (!native) {
    return { onWifi: false, deviceName: "Mobile" };
  }
  const raw = await native.getNetworkInfo();
  return JSON.parse(raw) as MobileNetworkInfo;
}

export function cancelMobileNetworkScan(): boolean {
  return native?.cancel() ?? false;
}

export async function runMobileNetworkScan(
  options: MobileScanOptions = {},
  onProgress?: (event: MobileScanProgress) => void,
): Promise<{ subnets: string[]; durationMs: number; devices: MobileScannedDevice[] }> {
  if (!native) {
    throw new Error("The native network scanner module is not included in this build. Rebuild the app with Expo prebuild.");
  }
  const sub = onProgress ? native.addListener("onProgress", onProgress) : null;
  try {
    const rawJson = await native.scan(JSON.stringify(options));
    const parsed = JSON.parse(rawJson) as {
      subnets: string[];
      durationMs: number;
      rawDevices: RawNativeDevice[];
    };
    return {
      subnets: parsed.subnets ?? [],
      durationMs: parsed.durationMs ?? 0,
      devices: normalizeMobileScanResult(parsed.rawDevices ?? [], options.exclude ?? []),
    };
  } finally {
    sub?.remove();
  }
}
