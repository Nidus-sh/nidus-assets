import {
  NETWORK_SCAN_BATCH_MAX,
  classifyNetworkDevice,
  isNetworkDiscoveryMethod,
  lookupOuiVendor,
  normalizeIpAddress,
  normalizeMacAddress,
  normalizeSubnetCidr,
  type NetworkDeviceInput,
  type NetworkDeviceType,
  type NetworkDiscoveryMethod,
} from "@itam/shared";

export type RawNativeDevice = {
  ipAddress: string;
  macAddress?: string | null;
  hostname?: string | null;
  instanceName?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  serial?: string | null;
  sysDescr?: string | null;
  sysObjectId?: string | null;
  sysLocation?: string | null;
  sysServices?: number | null;
  mdnsServices?: string[] | null;
  methods?: string[];
};

export type MobileScannedDevice = Omit<NetworkDeviceInput, "deviceType" | "discoveryMethods"> & {
  ipAddress: string;
  deviceType: NetworkDeviceType;
  discoveryMethods: NetworkDiscoveryMethod[];
};

const ENTERPRISE_VENDORS: Record<number, string> = {
  9: "Cisco",
  11: "HP",
  43: "3Com",
  253: "Xerox",
  318: "APC",
  367: "Ricoh",
  368: "Axis",
  534: "Eaton",
  641: "Lexmark",
  674: "Dell",
  850: "Tripp Lite",
  1248: "Epson",
  1347: "Kyocera",
  1602: "Canon",
  2011: "Huawei",
  2435: "Brother",
  2636: "Juniper",
  4413: "Ubiquiti",
  4526: "Netgear",
  6574: "Synology",
  8741: "SonicWall",
  10642: "Zebra",
  11863: "TP-Link",
  12356: "Fortinet",
  13885: "Polycom",
  14823: "Aruba",
  14988: "MikroTik",
  18334: "Konica Minolta",
  24681: "QNAP",
  25053: "Ruckus",
  25461: "Palo Alto Networks",
  25606: "Yealink",
  29671: "Cisco Meraki",
  41112: "Ubiquiti",
};

function vendorFromSysObjectId(oid: string | null | undefined): string | null {
  if (!oid) return null;
  const match = /^1\.3\.6\.1\.4\.1\.(\d+)/.exec(oid.trim());
  if (!match) return null;
  return ENTERPRISE_VENDORS[Number.parseInt(match[1]!, 10)] ?? null;
}

function parseSysDescrFallback(sysDescr: string | null | undefined): { manufacturer: string | null; model: string | null } {
  if (!sysDescr) return { manufacturer: null, model: null };
  const text = sysDescr.trim();
  const vendors: Array<[RegExp, string]> = [
    [/\b(hp|hewlett[- ]packard|laserjet|officejet|procurve)\b/i, "HP"],
    [/\b(cisco|catalyst|ios\b|nx-os)\b/i, "Cisco"],
    [/\b(ubiquiti|unifi|uap-|usw-|edgerouter|edgeswitch)\b/i, "Ubiquiti"],
    [/\b(aruba|arubaos)\b/i, "Aruba"],
    [/\b(brother)\b/i, "Brother"],
    [/\b(canon|imagerunner)\b/i, "Canon"],
    [/\b(epson)\b/i, "Epson"],
    [/\b(xerox|versalink|workcentre|phaser)\b/i, "Xerox"],
    [/\b(ricoh|aficio)\b/i, "Ricoh"],
    [/\b(lexmark)\b/i, "Lexmark"],
    [/\b(kyocera|ecosys)\b/i, "Kyocera"],
    [/\b(konica minolta|bizhub)\b/i, "Konica Minolta"],
    [/\b(apc|smart-ups|american power)\b/i, "APC"],
    [/\b(eaton)\b/i, "Eaton"],
    [/\b(axis)\b/i, "Axis"],
    [/\b(synology|diskstation)\b/i, "Synology"],
    [/\b(qnap)\b/i, "QNAP"],
    [/\b(mikrotik|routeros)\b/i, "MikroTik"],
    [/\b(fortinet|fortigate)\b/i, "Fortinet"],
    [/\b(juniper|junos)\b/i, "Juniper"],
    [/\b(netgear)\b/i, "Netgear"],
    [/\b(yealink)\b/i, "Yealink"],
    [/\b(polycom)\b/i, "Polycom"],
    [/\b(zebra)\b/i, "Zebra"],
    [/\b(dell)\b/i, "Dell"],
  ];
  let manufacturer: string | null = null;
  for (const [pattern, name] of vendors) {
    if (pattern.test(text)) {
      manufacturer = name;
      break;
    }
  }
  const modelMatch =
    /(?:MODEL|MDL)\s*[:=]\s*([^;,\n]+)/i.exec(text) ??
    /\b((?:LaserJet|OfficeJet|PageWide|Color LaserJet|MFC-[A-Z0-9-]+|HL-[A-Z0-9-]+|USW-[A-Z0-9-]+|UAP-[A-Z0-9-]+|U6-[A-Z0-9-]+|U7-[A-Z0-9-]+|Catalyst\s+[A-Z0-9-]+|Smart-UPS\s+[A-Z0-9-]+|VersaLink\s+[A-Z0-9-]+|WorkCentre\s+[A-Z0-9-]+|imageRUNNER\s+[A-Z0-9-]+)[^;,\n]{0,40})/i.exec(text);
  return { manufacturer, model: modelMatch?.[1]?.trim().slice(0, 100) ?? null };
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  return (((parts[0]! << 24) >>> 0) + ((parts[1]! << 16) >>> 0) + ((parts[2]! << 8) >>> 0) + parts[3]!) >>> 0;
}

function ipInCidr(ip: string, cidr: string): boolean {
  const normIp = normalizeIpAddress(ip);
  const normCidr = normalizeSubnetCidr(cidr);
  if (!normIp || !normCidr || normIp.includes(":")) return false;
  const [net, prefixStr] = normCidr.split("/");
  const prefix = Number.parseInt(prefixStr!, 10);
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return ((ipv4ToInt(normIp) & mask) >>> 0) === ((ipv4ToInt(net!) & mask) >>> 0);
}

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

/** Pure normalizer/classifier turning raw native iOS/Android scan findings into Nidus Discovery payloads. */
export function normalizeMobileScanResult(
  rawDevices: readonly RawNativeDevice[],
  exclude: readonly string[] = [],
): MobileScannedDevice[] {
  const out: MobileScannedDevice[] = [];
  const seenIps = new Set<string>();

  for (const raw of rawDevices) {
    const ipAddress = normalizeIpAddress(raw.ipAddress);
    if (!ipAddress || seenIps.has(ipAddress)) continue;
    seenIps.add(ipAddress);

    const macAddress = normalizeMacAddress(raw.macAddress);
    if (isExcluded(ipAddress, macAddress, exclude)) continue;

    const descrGuess = parseSysDescrFallback(raw.sysDescr);
    const manufacturer =
      raw.manufacturer?.trim() ||
      vendorFromSysObjectId(raw.sysObjectId) ||
      descrGuess.manufacturer ||
      lookupOuiVendor(macAddress) ||
      undefined;
    const model = raw.model?.trim() || descrGuess.model || undefined;
    const serial = raw.serial?.trim() || undefined;
    const hostname = raw.hostname?.trim() || undefined;
    const instanceName = raw.instanceName?.trim() || undefined;
    const operatingSystem = raw.sysDescr?.trim() || undefined;
    const locationHint = raw.sysLocation?.trim() || undefined;
    const mdnsServices = raw.mdnsServices?.length ? [...new Set(raw.mdnsServices.filter(Boolean))] : undefined;
    const discoveryMethods: NetworkDiscoveryMethod[] = [
      ...new Set((raw.methods ?? []).filter((m): m is NetworkDiscoveryMethod => isNetworkDiscoveryMethod(m))),
    ];
    if (discoveryMethods.length === 0) discoveryMethods.push("ping");

    const preferredName =
      instanceName ?? hostname ?? ([manufacturer, model].filter(Boolean).join(" ") || ipAddress);

    const deviceType = classifyNetworkDevice({
      name: preferredName,
      manufacturer,
      model,
      operatingSystem,
      mdnsServices,
      sysServices: raw.sysServices ?? null,
    });

    out.push({
      name: preferredName,
      ...(hostname ? { hostname } : {}),
      ipAddress,
      ...(macAddress ? { macAddress } : {}),
      ...(serial ? { serial } : {}),
      ...(manufacturer ? { manufacturer } : {}),
      ...(model ? { model } : {}),
      ...(operatingSystem ? { operatingSystem } : {}),
      deviceType,
      discoveryMethods,
      ...(locationHint ? { locationHint } : {}),
      ...(mdnsServices ? { mdnsServices } : {}),
    });
  }

  return out;
}

export function chunkScanDevices<T>(devices: readonly T[], size = NETWORK_SCAN_BATCH_MAX): T[][] {
  if (devices.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < devices.length; i += size) {
    chunks.push(devices.slice(i, i + size));
  }
  return chunks;
}
