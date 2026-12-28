/**
 * Network scan orchestrator: combines ARP, mDNS, SNMP, and reverse DNS into
 * deduplicated unmanaged device records ready for Nidus Discovery.
 */
import dns from "node:dns/promises";
import {
  classifyNetworkDevice,
  lookupOuiVendor,
  normalizeIpAddress,
  normalizeMacAddress,
  type NetworkDeviceType,
  type NetworkDiscoveryMethod,
} from "@itam/shared";
import { detectLocalSubnets, expandCidrHosts, ipInCidr, readSystemArpTable, warmArpCache, type ArpEntry } from "./arp.js";
import { discoverMdns, type MdnsDeviceInfo } from "./mdns.js";
import { querySnmpDevice, type SnmpDeviceInfo } from "./snmp.js";

export type ScannedDevice = {
  name?: string;
  hostname?: string;
  ipAddress: string;
  macAddress?: string;
  serial?: string;
  manufacturer?: string;
  model?: string;
  operatingSystem?: string;
  deviceType: NetworkDeviceType;
  discoveryMethods: NetworkDiscoveryMethod[];
  locationHint?: string;
  mdnsServices?: string[];
};

export type ScanOptions = {
  subnets?: string[];
  snmpCommunity?: string;
  snmpPort?: number;
  snmpTimeoutMs?: number;
  mdnsWaitMs?: number;
  concurrency?: number;
  enableArp?: boolean;
  enableSnmp?: boolean;
  enableMdns?: boolean;
  enableReverseDns?: boolean;
  exclude?: string[];
  log?: (line: string) => void;
};

type MergeInputs = {
  arpEntries: ArpEntry[];
  mdnsDevices: MdnsDeviceInfo[];
  snmpByIp: Map<string, SnmpDeviceInfo>;
  rdnsByIp?: Map<string, string>;
  pingReachableIps?: Set<string>;
  exclude?: string[];
};

function isExcluded(ip: string, mac: string | null, exclude: readonly string[]): boolean {
  for (const raw of exclude) {
    const rule = raw.trim();
    if (!rule) continue;
    if (rule.includes("/") && ipInCidr(ip, rule)) return true;
    const ruleIp = normalizeIpAddress(rule);
    if (ruleIp && ruleIp === ip) return true;
    const ruleMac = normalizeMacAddress(rule);
    if (ruleMac && mac && ruleMac === mac) return true;
  }
  return false;
}

/** Pure merger of ARP, mDNS, SNMP, and rDNS records into Nidus-ready devices. */
export function mergeScanResults(input: MergeInputs): ScannedDevice[] {
  const arpByIp = new Map<string, string>();
  for (const entry of input.arpEntries) {
    arpByIp.set(entry.ipAddress, entry.macAddress);
  }
  const mdnsByIp = new Map<string, MdnsDeviceInfo>();
  for (const dev of input.mdnsDevices) {
    mdnsByIp.set(dev.ipAddress, dev);
  }

  const allIps = new Set<string>([
    ...arpByIp.keys(),
    ...mdnsByIp.keys(),
    ...input.snmpByIp.keys(),
  ]);

  const devices: ScannedDevice[] = [];
  const exclude = input.exclude ?? [];

  for (const ip of [...allIps].sort()) {
    const arpMac = arpByIp.get(ip) ?? null;
    const snmp = input.snmpByIp.get(ip) ?? null;
    const mdns = mdnsByIp.get(ip) ?? null;
    const rdns = input.rdnsByIp?.get(ip) ?? null;

    const macAddress = arpMac ?? snmp?.macAddress ?? null;
    if (isExcluded(ip, macAddress, exclude)) continue;

    const methods: NetworkDiscoveryMethod[] = [];
    if (arpMac) methods.push("arp");
    if (snmp) methods.push("snmp");
    if (mdns) methods.push("mdns");
    if (methods.length === 0 && input.pingReachableIps?.has(ip)) methods.push("ping");

    const hostname = snmp?.sysName ?? mdns?.hostname ?? rdns ?? undefined;
    const manufacturer =
      snmp?.manufacturer ?? mdns?.manufacturer ?? lookupOuiVendor(macAddress) ?? undefined;
    const model = snmp?.model ?? mdns?.model ?? undefined;
    const serial = snmp?.serial ?? mdns?.serial ?? undefined;
    const operatingSystem = snmp?.sysDescr ?? undefined;
    const locationHint = snmp?.sysLocation ?? undefined;
    const mdnsServices = mdns?.services.length ? mdns.services : undefined;

    const preferredName =
      mdns?.instanceName ??
      hostname ??
      ([manufacturer, model].filter(Boolean).join(" ") || ip);

    const deviceType = classifyNetworkDevice({
      name: preferredName,
      manufacturer,
      model,
      operatingSystem,
      mdnsServices,
      sysServices: snmp?.sysServices ?? null,
    });

    devices.push({
      name: preferredName,
      ...(hostname ? { hostname } : {}),
      ipAddress: ip,
      ...(macAddress ? { macAddress } : {}),
      ...(serial ? { serial } : {}),
      ...(manufacturer ? { manufacturer } : {}),
      ...(model ? { model } : {}),
      ...(operatingSystem ? { operatingSystem } : {}),
      deviceType,
      discoveryMethods: methods,
      ...(locationHint ? { locationHint } : {}),
      ...(mdnsServices ? { mdnsServices } : {}),
    });
  }

  return devices;
}

async function resolveReverseDns(ips: string[], concurrency = 24): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, ips.length) }, async () => {
    while (idx < ips.length) {
      const ip = ips[idx]!;
      idx += 1;
      try {
        const names = await Promise.race([
          dns.reverse(ip),
          new Promise<string[]>((resolve) => setTimeout(() => resolve([]), 700)),
        ]);
        const host = names[0]?.replace(/\.$/, "").trim();
        if (host) out.set(ip, host);
      } catch {
        // Ignore PTR misses.
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/** Run an end-to-end local network discovery pass (ARP + mDNS + SNMP + rDNS). */
export async function runNetworkScan(options: ScanOptions = {}): Promise<{
  subnets: string[];
  devices: ScannedDevice[];
  durationMs: number;
}> {
  const started = Date.now();
  const log = options.log ?? (() => {});
  const subnets = options.subnets?.length ? options.subnets : detectLocalSubnets();
  const enableArp = options.enableArp !== false;
  const enableSnmp = options.enableSnmp !== false;
  const enableMdns = options.enableMdns !== false;
  const enableReverseDns = options.enableReverseDns !== false;
  const concurrency = Math.max(1, Math.min(128, options.concurrency ?? 32));

  const targetHosts = [...new Set(subnets.flatMap((cidr) => expandCidrHosts(cidr)))];
  log(`Scanning ${subnets.length} subnet(s) (${targetHosts.length} host addresses)...`);

  const [mdnsDevices, pingReachableIps] = await Promise.all([
    enableMdns ? discoverMdns(options.mdnsWaitMs ?? 3000) : Promise.resolve<MdnsDeviceInfo[]>([]),
    enableArp ? warmArpCache(targetHosts, Math.min(64, concurrency * 2)) : Promise.resolve(new Set<string>()),
  ]);

  let arpEntries: ArpEntry[] = [];
  if (enableArp) {
    const rawArp = await readSystemArpTable();
    arpEntries =
      subnets.length > 0
        ? rawArp.filter((entry) => subnets.some((cidr) => ipInCidr(entry.ipAddress, cidr)))
        : rawArp;
  }

  // Probe SNMP on every ARP/mDNS/TCP-reachable host (plus all subnet hosts when ARP is disabled).
  const snmpTargets = new Set<string>([
    ...arpEntries.map((e) => e.ipAddress),
    ...mdnsDevices.map((d) => d.ipAddress),
    ...pingReachableIps,
    ...(enableArp ? [] : targetHosts),
  ]);
  const snmpIps = [...snmpTargets];
  const snmpByIp = new Map<string, SnmpDeviceInfo>();

  if (enableSnmp && snmpIps.length > 0) {
    const community = options.snmpCommunity ?? "public";
    const port = options.snmpPort ?? 161;
    const timeoutMs = options.snmpTimeoutMs ?? 1200;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, snmpIps.length) }, async () => {
      while (cursor < snmpIps.length) {
        const ip = snmpIps[cursor]!;
        cursor += 1;
        const info = await querySnmpDevice({ ip, community, port, timeoutMs });
        if (info) snmpByIp.set(ip, info);
      }
    });
    await Promise.all(workers);
  }

  const discoveredIps = [...new Set([...arpEntries.map((e) => e.ipAddress), ...mdnsDevices.map((d) => d.ipAddress), ...snmpByIp.keys()])];
  const rdnsByIp = enableReverseDns && discoveredIps.length > 0 ? await resolveReverseDns(discoveredIps) : new Map<string, string>();

  const devices = mergeScanResults({
    arpEntries,
    mdnsDevices,
    snmpByIp,
    rdnsByIp,
    pingReachableIps,
    exclude: options.exclude,
  });

  return {
    subnets,
    devices,
    durationMs: Date.now() - started,
  };
}
