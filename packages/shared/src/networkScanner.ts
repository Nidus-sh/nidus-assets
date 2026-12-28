/**
 * Shared model and normalization helpers for customer-run network scanning (#157).
 *
 * Scanners run inside a customer's LAN (SNMP, ARP, mDNS) and push discovered
 * unmanaged devices (printers, switches, APs, cameras, UPS, IoT) to
 * `POST /api/v1/discovery/network` using either a scanner token (`nscan_…`) or
 * a company API key (`nds_…`) with `discovery.write`.
 */

export const NETWORK_SCANNER_TOKEN_PREFIX = "nscan_";
export const NETWORK_SCANNERS_MAX = 25;
export const NETWORK_SCAN_BATCH_MAX = 200;
export const NETWORK_SCAN_RATE_PER_MINUTE = 30;
export const NETWORK_SCAN_SUBNETS_MAX = 16;

export const NETWORK_DEVICE_TYPES = [
  "printer",
  "switch",
  "access_point",
  "router",
  "ups",
  "camera",
  "phone",
  "nas",
  "iot",
  "server",
  "workstation",
  "other",
] as const;
export type NetworkDeviceType = (typeof NETWORK_DEVICE_TYPES)[number];

export const NETWORK_DEVICE_TYPE_LABELS: Record<NetworkDeviceType, string> = {
  printer: "Printer",
  switch: "Switch",
  access_point: "Access point",
  router: "Router / firewall",
  ups: "UPS / power",
  camera: "Camera / AV",
  phone: "VoIP phone",
  nas: "NAS / storage",
  iot: "IoT device",
  server: "Server",
  workstation: "Computer",
  other: "Network device",
};

export const NETWORK_DISCOVERY_METHODS = ["snmp", "arp", "mdns", "ping"] as const;
export type NetworkDiscoveryMethod = (typeof NETWORK_DISCOVERY_METHODS)[number];

export const NETWORK_DISCOVERY_METHOD_LABELS: Record<NetworkDiscoveryMethod, string> = {
  snmp: "SNMP",
  arp: "ARP",
  mdns: "mDNS",
  ping: "Ping",
};

export type NetworkDeviceInput = {
  externalId?: string;
  name?: string;
  hostname?: string;
  ipAddress?: string;
  macAddress?: string;
  serial?: string;
  manufacturer?: string;
  model?: string;
  operatingSystem?: string;
  deviceType?: string;
  discoveryMethods?: string[];
  locationHint?: string;
  mdnsServices?: string[];
};

const MAC_HEX = /^[0-9a-f]{12}$/i;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6_RE = /^[0-9a-f:]{2,45}$/i;
const CIDR_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;

/** Normalize a MAC address to uppercase colon-separated form (`AA:BB:CC:DD:EE:FF`), or null. */
export function normalizeMacAddress(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/[:-]|\./g, "").toUpperCase();
  if (!MAC_HEX.test(cleaned)) return null;
  if (cleaned === "000000000000" || cleaned === "FFFFFFFFFFFF") return null;
  // Filter multicast MACs (least significant bit of first octet is 1).
  const firstOctet = Number.parseInt(cleaned.slice(0, 2), 16);
  if ((firstOctet & 1) === 1) return null;
  return cleaned.match(/.{2}/g)!.join(":");
}

/** Validate and normalize an IPv4 or IPv6 literal, or null. */
export function normalizeIpAddress(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || trimmed.length > 45) return null;
  const v4 = IPV4_RE.exec(trimmed);
  if (v4) {
    const octets = [Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4])];
    if (octets.some((octet) => octet < 0 || octet > 255)) return null;
    // Reject loopback, unspecified, and multicast/broadcast.
    if (octets[0] === 0 || octets[0] === 127 || octets[0]! >= 224) return null;
    return octets.join(".");
  }
  if (trimmed.includes(":") && IPV6_RE.test(trimmed)) {
    const lower = trimmed.toLowerCase();
    if (lower === "::" || lower === "::1" || lower.startsWith("ff")) return null;
    return lower;
  }
  return null;
}

/** Validate an IPv4 CIDR subnet (e.g. `10.0.10.0/24`), returning normalized form or null. */
export function normalizeSubnetCidr(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  const match = CIDR_RE.exec(trimmed);
  if (!match) return null;
  const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  const prefix = Number(match[5]);
  if (octets.some((octet) => octet < 0 || octet > 255)) return null;
  if (prefix < 16 || prefix > 32) return null;
  return `${octets.join(".")}/${prefix}`;
}

export function isNetworkDeviceType(value: string | null | undefined): value is NetworkDeviceType {
  return Boolean(value && (NETWORK_DEVICE_TYPES as readonly string[]).includes(value));
}

export function isNetworkDiscoveryMethod(value: string | null | undefined): value is NetworkDiscoveryMethod {
  return Boolean(value && (NETWORK_DISCOVERY_METHODS as readonly string[]).includes(value));
}

/** Stable externalId for a network-discovered device: MAC > serial > IP > explicit id. */
export function networkExternalId(input: {
  externalId?: string | null;
  macAddress?: string | null;
  serialNormalized?: string | null;
  ipAddress?: string | null;
}): string | null {
  const explicit = input.externalId?.trim().replace(/\s+/g, " ").slice(0, 180);
  if (explicit) return explicit;
  const mac = normalizeMacAddress(input.macAddress);
  if (mac) return `mac:${mac.toLowerCase()}`;
  const serial = input.serialNormalized?.trim().toLowerCase();
  if (serial) return `serial:${serial}`;
  const ip = normalizeIpAddress(input.ipAddress);
  if (ip) return `ip:${ip}`;
  return null;
}

/**
 * Compact IEEE OUI (first 3 octets) vendor map covering common unmanaged IT
 * hardware: printers, switches, APs, cameras, UPS, VoIP phones, NAS, and IoT.
 */
const OUI_VENDORS: Record<string, string> = {
  // HP / Aruba
  "00:1A:4B": "HP",
  "00:21:5A": "HP",
  "00:25:B3": "HP",
  "10:60:4B": "HP",
  "1C:C1:DE": "HP",
  "2C:44:FD": "HP",
  "3C:D9:2B": "HP",
  "6C:C2:17": "HP",
  "80:C1:6E": "HP",
  "9C:B6:54": "HP",
  "A0:D3:C1": "HP",
  "B4:B5:2F": "HP",
  "D4:C9:EF": "HP",
  "EC:B1:D7": "HP",
  "00:0B:86": "Aruba",
  "00:1A:1E": "Aruba",
  "18:64:72": "Aruba",
  "20:4C:03": "Aruba",
  "24:DE:C6": "Aruba",
  "6C:F3:7F": "Aruba",
  "9C:1C:12": "Aruba",
  "AC:A3:1E": "Aruba",
  // Cisco / Meraki
  "00:00:0C": "Cisco",
  "00:1B:D5": "Cisco",
  "00:23:04": "Cisco",
  "00:26:CB": "Cisco",
  "3C:CE:73": "Cisco",
  "50:06:04": "Cisco",
  "68:BC:0C": "Cisco",
  "70:CA:9B": "Cisco",
  "84:78:AC": "Cisco",
  "A4:6C:2A": "Cisco",
  "B0:AA:77": "Cisco",
  "CC:EF:48": "Cisco",
  "00:18:0A": "Cisco Meraki",
  "0C:8D:DB": "Cisco Meraki",
  "34:56:FE": "Cisco Meraki",
  "88:15:44": "Cisco Meraki",
  "AC:17:C8": "Cisco Meraki",
  "E0:55:3D": "Cisco Meraki",
  // Ubiquiti
  "00:15:6D": "Ubiquiti",
  "00:27:22": "Ubiquiti",
  "04:18:D6": "Ubiquiti",
  "18:E8:29": "Ubiquiti",
  "24:5A:4C": "Ubiquiti",
  "24:A4:3C": "Ubiquiti",
  "44:D9:E7": "Ubiquiti",
  "68:72:51": "Ubiquiti",
  "68:D7:9A": "Ubiquiti",
  "70:A7:41": "Ubiquiti",
  "74:83:C2": "Ubiquiti",
  "74:AC:B9": "Ubiquiti",
  "78:8A:20": "Ubiquiti",
  "80:2A:A8": "Ubiquiti",
  "B4:FB:E4": "Ubiquiti",
  "D0:21:F9": "Ubiquiti",
  "DC:9F:DB": "Ubiquiti",
  "E0:63:DA": "Ubiquiti",
  "F0:9F:C2": "Ubiquiti",
  "FC:EC:DA": "Ubiquiti",
  // Printers (Brother, Canon, Epson, Xerox, Ricoh, Lexmark, Kyocera, Konica Minolta, Zebra)
  "00:1B:A9": "Brother",
  "00:80:77": "Brother",
  "30:05:5C": "Brother",
  "3C:2A:F4": "Brother",
  "54:13:79": "Brother",
  "B4:22:00": "Brother",
  "00:00:85": "Canon",
  "00:1E:8F": "Canon",
  "18:0C:AC": "Canon",
  "2C:9E:FC": "Canon",
  "60:12:8B": "Canon",
  "84:BA:3B": "Canon",
  "00:00:48": "Epson",
  "00:26:AB": "Epson",
  "44:D2:44": "Epson",
  "64:EB:8C": "Epson",
  "A4:D7:3C": "Epson",
  "00:00:AA": "Xerox",
  "08:00:37": "Xerox",
  "9C:93:4E": "Xerox",
  "00:00:74": "Ricoh",
  "00:26:73": "Ricoh",
  "58:38:79": "Ricoh",
  "00:04:00": "Lexmark",
  "00:20:00": "Lexmark",
  "00:21:B7": "Lexmark",
  "00:17:C8": "Kyocera",
  "00:C0:EE": "Kyocera",
  "00:20:6B": "Konica Minolta",
  "20:D3:90": "Konica Minolta",
  "00:07:4D": "Zebra",
  "00:A0:F8": "Zebra",
  "AC:3F:A4": "Zebra",
  // Networking (Juniper, Fortinet, MikroTik, Netgear, TP-Link, Ruckus, SonicWall, Palo Alto)
  "00:05:85": "Juniper",
  "2C:6B:F5": "Juniper",
  "5C:5E:AB": "Juniper",
  "00:09:0F": "Fortinet",
  "08:5B:0E": "Fortinet",
  "70:4C:A5": "Fortinet",
  "90:6C:AC": "Fortinet",
  "00:0C:42": "MikroTik",
  "4C:5E:0C": "MikroTik",
  "64:D1:54": "MikroTik",
  "B8:69:F4": "MikroTik",
  "CC:2D:E0": "MikroTik",
  "DC:2C:6E": "MikroTik",
  "00:09:5B": "Netgear",
  "00:1E:2A": "Netgear",
  "28:C6:8E": "Netgear",
  "A0:21:B7": "Netgear",
  "C0:3F:0E": "Netgear",
  "14:CC:20": "TP-Link",
  "50:C7:BF": "TP-Link",
  "60:32:B1": "TP-Link",
  "98:DA:C4": "TP-Link",
  "B0:BE:76": "TP-Link",
  "00:13:92": "Ruckus",
  "2C:C5:D3": "Ruckus",
  "58:93:96": "Ruckus",
  "00:17:C5": "SonicWall",
  "18:B1:69": "SonicWall",
  "00:1B:17": "Palo Alto Networks",
  "B4:0C:25": "Palo Alto Networks",
  // UPS, Cameras, VoIP, NAS, IoT
  "00:C0:B7": "APC",
  "28:29:86": "APC",
  "00:20:85": "Eaton",
  "00:40:8C": "Axis",
  "AC:CC:8E": "Axis",
  "B8:A4:4F": "Axis",
  "28:57:BE": "Hikvision",
  "44:19:B6": "Hikvision",
  "C0:56:E3": "Hikvision",
  "00:04:F2": "Polycom",
  "64:16:7F": "Polycom",
  "00:15:65": "Yealink",
  "80:5E:C0": "Yealink",
  "00:11:32": "Synology",
  "90:09:D0": "Synology",
  "00:08:9B": "QNAP",
  "24:5E:BE": "QNAP",
  "B8:27:EB": "Raspberry Pi",
  "DC:A6:32": "Raspberry Pi",
  "E4:5F:01": "Raspberry Pi",
  "2C:CF:67": "Raspberry Pi",
  "00:0E:58": "Sonos",
  "5C:AA:FD": "Sonos",
  "78:28:CA": "Sonos",
  "B8:E9:37": "Sonos",
  "24:0A:C4": "Espressif",
  "30:AE:A4": "Espressif",
  "A4:CF:12": "Espressif",
  // Major OEMs
  "00:14:22": "Dell",
  "18:03:73": "Dell",
  "24:6E:96": "Dell",
  "B8:CA:3A": "Dell",
  "D0:67:E5": "Dell",
  "00:03:93": "Apple",
  "3C:15:C2": "Apple",
  "A4:83:E7": "Apple",
  "F0:18:98": "Apple",
  "00:50:56": "VMware",
  "00:0C:29": "VMware",
};

/** Look up manufacturer by the first 3 octets (OUI) of a MAC address. */
export function lookupOuiVendor(macAddress: string | null | undefined): string | null {
  const mac = normalizeMacAddress(macAddress);
  if (!mac) return null;
  return OUI_VENDORS[mac.slice(0, 8)] ?? null;
}

/** Infer a clean unmanaged device class from SNMP description, mDNS services, and vendor/model text. */
export function classifyNetworkDevice(input: {
  deviceType?: string | null;
  name?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  operatingSystem?: string | null;
  mdnsServices?: readonly string[] | null;
  sysServices?: number | null;
}): NetworkDeviceType {
  if (isNetworkDeviceType(input.deviceType)) return input.deviceType;
  const services = (input.mdnsServices ?? []).map((s) => s.toLowerCase());
  const text = [input.name, input.manufacturer, input.model, input.operatingSystem].filter(Boolean).join(" ").toLowerCase();

  if (
    services.some((s) => s.includes("_ipp") || s.includes("_printer") || s.includes("_pdl-datastream")) ||
    /\b(laserjet|officejet|deskjet|pagewide|mfc-|hl-|dcp-|imagerunner|versalink|workcentre|ecosys|bizhub|printer|copier|plotter|zebra)\b/.test(text)
  ) {
    return "printer";
  }
  if (
    services.some((s) => s.includes("_axis-video") || s.includes("_rtsp")) ||
    /\b(axis|hikvision|dahua|ip camera|dome camera|bullet camera|nvr|webcam|poly studio|rally bar)\b/.test(text)
  ) {
    return "camera";
  }
  if (/\b(smart-ups|back-ups|apc\b|eaton\b|tripp lite|ups\b|pdu\b|power distribution)\b/.test(text)) {
    return "ups";
  }
  if (/\b(yealink|polycom|vvx|grandstream|sip-t|voip|ip phone|cisco spa|cp-78|cp-88)\b/.test(text)) {
    return "phone";
  }
  if (
    services.some((s) => s.includes("_smb") || s.includes("_afpovertcp")) ||
    /\b(synology|diskstation|rackstation|qnap|truenas|freenas|drobo|nas\b)\b/.test(text)
  ) {
    return "nas";
  }
  if (/\b(uap-|u6-|u7-|unifi ap|access point|aruba instant|meraki mr|ruckus|aironet|wireless ap|\bap-\d)\b/.test(text)) {
    return "access_point";
  }
  if (/\b(usw-|catalyst|procurve|aruba.*switch|meraki ms|nexus|powerconnect|edgeswitch|switch\b|crs\d|gs\d{3})\b/.test(text)) {
    return "switch";
  }
  if (/\b(fortigate|palo alto|sonicwall|meraki mx|udm|usg|edgerouter|mikrotik|routeros|pfsense|opnsense|firewall|gateway|router\b)\b/.test(text)) {
    return "router";
  }
  if (
    services.some((s) => s.includes("_airplay") || s.includes("_googlecast") || s.includes("_hap") || s.includes("_sonos")) ||
    /\b(sonos|apple tv|chromecast|roku|espressif|raspberry pi|nest|hue bridge|thermostat|sensor)\b/.test(text)
  ) {
    return "iot";
  }
  if (/\b(esxi|vmware|proxmox|idrac|ilo\b|ipmi|poweredge|proliant|linux.*server|windows server)\b/.test(text)) {
    return "server";
  }
  if (typeof input.sysServices === "number") {
    // MIB-2 sysServices bitmask: bit 1 (2) = L2 bridge/switch, bit 2 (4) = L3 router.
    const l2 = (input.sysServices & 2) !== 0;
    const l3 = (input.sysServices & 4) !== 0;
    const l7 = (input.sysServices & 64) !== 0;
    if (l2 && !l7) return "switch";
    if (l3 && !l7) return "router";
  }
  return "other";
}
