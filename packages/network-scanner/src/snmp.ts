/**
 * Zero-dependency SNMP v1 / v2c client (ASN.1 BER over UDP) for querying
 * unmanaged network hardware (printers, switches, APs, routers, UPS, cameras).
 */
import dgram from "node:dgram";
import { normalizeMacAddress } from "@itam/shared";

export type SnmpVersion = 0 | 1; // 0 = v1, 1 = v2c

export type SnmpValue =
  | { type: "null" }
  | { type: "integer"; value: number }
  | { type: "string"; value: string; raw: Uint8Array }
  | { type: "oid"; value: string }
  | { type: "ip"; value: string }
  | { type: "endOfMibView" }
  | { type: "noSuchObject" }
  | { type: "noSuchInstance" };

export type SnmpVarBind = { oid: string; value: SnmpValue };

export type SnmpDeviceInfo = {
  sysDescr: string | null;
  sysObjectId: string | null;
  sysName: string | null;
  sysLocation: string | null;
  sysServices: number | null;
  manufacturer: string | null;
  model: string | null;
  serial: string | null;
  macAddress: string | null;
};

/** Standard MIB-2, Host-Resources, Printer-MIB, and Entity-MIB OIDs. */
export const SNMP_OIDS = {
  sysDescr: "1.3.6.1.2.1.1.1.0",
  sysObjectId: "1.3.6.1.2.1.1.2.0",
  sysName: "1.3.6.1.2.1.1.5.0",
  sysLocation: "1.3.6.1.2.1.1.6.0",
  sysServices: "1.3.6.1.2.1.1.7.0",
  hrDeviceDescr1: "1.3.6.1.2.1.25.3.2.1.3.1",
  prtGeneralPrinterName1: "1.3.6.1.2.1.43.5.1.1.16.1",
  prtGeneralSerialNumber1: "1.3.6.1.2.1.43.5.1.1.17.1",
  entPhysicalDescr1: "1.3.6.1.2.1.47.1.1.1.1.2.1",
  entPhysicalSerialNumPrefix: "1.3.6.1.2.1.47.1.1.1.1.11",
  entPhysicalSerialNum1: "1.3.6.1.2.1.47.1.1.1.1.11.1",
  entPhysicalMfgName1: "1.3.6.1.2.1.47.1.1.1.1.12.1",
  entPhysicalModelName1: "1.3.6.1.2.1.47.1.1.1.1.13.1",
  ifPhysAddressPrefix: "1.3.6.1.2.1.2.2.1.6",
} as const;

/** IANA Private Enterprise Numbers (1.3.6.1.4.1.<PEN>) for common IT hardware. */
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
  8072: "Net-SNMP",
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

export function vendorFromSysObjectId(oid: string | null | undefined): string | null {
  if (!oid) return null;
  const match = /^1\.3\.6\.1\.4\.1\.(\d+)/.exec(oid.trim());
  if (!match) return null;
  const pen = Number.parseInt(match[1]!, 10);
  return ENTERPRISE_VENDORS[pen] ?? null;
}

/* ----------------------------- ASN.1 BER codec ----------------------------- */

function encodeLength(len: number): number[] {
  if (len < 0x80) return [len];
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return [0x80 | bytes.length, ...bytes];
}

function encodeTlv(tag: number, content: Uint8Array | number[]): Uint8Array {
  const len = encodeLength(content.length);
  const out = new Uint8Array(1 + len.length + content.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(content, 1 + len.length);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function encodeInteger(value: number): Uint8Array {
  let n = Math.trunc(value);
  if (n === 0) return encodeTlv(0x02, [0]);
  const bytes: number[] = [];
  if (n > 0) {
    while (n > 0) {
      bytes.unshift(n & 0xff);
      n = Math.floor(n / 256);
    }
    if ((bytes[0]! & 0x80) !== 0) bytes.unshift(0);
  } else {
    while (n < -1 || (bytes.length > 0 && (bytes[0]! & 0x80) === 0)) {
      bytes.unshift(n & 0xff);
      n >>= 8;
    }
    if (bytes.length === 0) bytes.push(n & 0xff);
  }
  return encodeTlv(0x02, bytes);
}

export function encodeOctetString(value: string): Uint8Array {
  return encodeTlv(0x04, new TextEncoder().encode(value));
}

export function encodeOid(oid: string): Uint8Array {
  const parts = oid.split(".").map((segment) => Number.parseInt(segment, 10));
  if (parts.length < 2 || parts.some((p) => !Number.isFinite(p) || p < 0)) {
    throw new Error(`Invalid OID: ${oid}`);
  }
  const bytes: number[] = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i += 1) {
    let sub = parts[i]!;
    if (sub === 0) {
      bytes.push(0);
      continue;
    }
    const chunks: number[] = [];
    while (sub > 0) {
      chunks.unshift(sub & 0x7f);
      sub = Math.floor(sub / 128);
    }
    for (let j = 0; j < chunks.length - 1; j += 1) {
      bytes.push(chunks[j]! | 0x80);
    }
    bytes.push(chunks[chunks.length - 1]!);
  }
  return encodeTlv(0x06, bytes);
}

export function buildSnmpPacket(args: {
  version: SnmpVersion;
  community: string;
  requestId: number;
  pduType: "get" | "getnext";
  oids: string[];
}): Uint8Array {
  const varBinds = args.oids.map((oid) =>
    encodeTlv(0x30, concatBytes([encodeOid(oid), encodeTlv(0x05, [])])),
  );
  const varBindList = encodeTlv(0x30, concatBytes(varBinds));
  const pduTag = args.pduType === "get" ? 0xa0 : 0xa1;
  const pdu = encodeTlv(
    pduTag,
    concatBytes([encodeInteger(args.requestId), encodeInteger(0), encodeInteger(0), varBindList]),
  );
  return encodeTlv(
    0x30,
    concatBytes([encodeInteger(args.version), encodeOctetString(args.community), pdu]),
  );
}

type BerNode = { tag: number; content: Uint8Array; nextOffset: number };

function readTlv(buf: Uint8Array, offset: number): BerNode | null {
  if (offset + 2 > buf.length) return null;
  const tag = buf[offset]!;
  let len = buf[offset + 1]!;
  let pos = offset + 2;
  if ((len & 0x80) !== 0) {
    const count = len & 0x7f;
    if (count === 0 || count > 4 || pos + count > buf.length) return null;
    len = 0;
    for (let i = 0; i < count; i += 1) {
      len = (len << 8) | buf[pos + i]!;
    }
    pos += count;
  }
  if (pos + len > buf.length) return null;
  return { tag, content: buf.subarray(pos, pos + len), nextOffset: pos + len };
}

function readSequence(buf: Uint8Array): BerNode[] | null {
  const items: BerNode[] = [];
  let offset = 0;
  while (offset < buf.length) {
    const node = readTlv(buf, offset);
    if (!node) return null;
    items.push(node);
    offset = node.nextOffset;
  }
  return items;
}

function decodeInteger(bytes: Uint8Array, unsigned = false): number {
  if (bytes.length === 0) return 0;
  let value = !unsigned && (bytes[0]! & 0x80) !== 0 ? -1 : 0;
  for (const byte of bytes) {
    value = value * 256 + byte;
  }
  return value;
}

function decodeOid(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const first = bytes[0]!;
  const out: number[] = [Math.floor(first / 40), first % 40];
  let current = 0;
  for (let i = 1; i < bytes.length; i += 1) {
    const b = bytes[i]!;
    current = current * 128 + (b & 0x7f);
    if ((b & 0x80) === 0) {
      out.push(current);
      current = 0;
    }
  }
  return out.join(".");
}

function decodeValue(node: BerNode): SnmpValue {
  switch (node.tag) {
    case 0x02:
      return { type: "integer", value: decodeInteger(node.content, false) };
    case 0x41:
    case 0x42:
    case 0x43:
    case 0x46:
      return { type: "integer", value: decodeInteger(node.content, true) };
    case 0x04: {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(node.content).replace(/\0/g, "").trim();
      return { type: "string", value: text, raw: node.content };
    }
    case 0x05:
      return { type: "null" };
    case 0x06:
      return { type: "oid", value: decodeOid(node.content) };
    case 0x40:
      if (node.content.length === 4) {
        return { type: "ip", value: [...node.content].join(".") };
      }
      return { type: "null" };
    case 0x80:
      return { type: "noSuchObject" };
    case 0x81:
      return { type: "noSuchInstance" };
    case 0x82:
      return { type: "endOfMibView" };
    default:
      return { type: "null" };
  }
}

export function parseSnmpResponse(buf: Uint8Array): {
  requestId: number;
  errorStatus: number;
  errorIndex: number;
  varBinds: SnmpVarBind[];
} | null {
  const outer = readTlv(buf, 0);
  if (!outer || outer.tag !== 0x30) return null;
  const top = readSequence(outer.content);
  if (!top || top.length < 3) return null;
  const pdu = top[2]!;
  if (pdu.tag !== 0xa2) return null; // GetResponse-PDU
  const pduParts = readSequence(pdu.content);
  if (!pduParts || pduParts.length < 4) return null;
  const requestId = decodeInteger(pduParts[0]!.content, false);
  const errorStatus = decodeInteger(pduParts[1]!.content, false);
  const errorIndex = decodeInteger(pduParts[2]!.content, false);
  const vbNodes = readSequence(pduParts[3]!.content);
  if (!vbNodes) return null;
  const varBinds: SnmpVarBind[] = [];
  for (const vb of vbNodes) {
    if (vb.tag !== 0x30) continue;
    const pair = readSequence(vb.content);
    if (!pair || pair.length < 2 || pair[0]!.tag !== 0x06) continue;
    varBinds.push({ oid: decodeOid(pair[0]!.content), value: decodeValue(pair[1]!) });
  }
  return { requestId, errorStatus, errorIndex, varBinds };
}

/* ------------------------------ UDP transport ------------------------------ */

let nextRequestId = Math.floor(Math.random() * 0x3fffffff) + 1;

function sendSnmpRequest(args: {
  ip: string;
  port: number;
  community: string;
  version: SnmpVersion;
  pduType: "get" | "getnext";
  oids: string[];
  timeoutMs: number;
}): Promise<SnmpVarBind[] | null> {
  const requestId = (nextRequestId = (nextRequestId % 0x3fffffff) + 1);
  const packet = buildSnmpPacket({
    version: args.version,
    community: args.community,
    requestId,
    pduType: args.pduType,
    oids: args.oids,
  });
  return new Promise((resolve) => {
    const socket = dgram.createSocket(args.ip.includes(":") ? "udp6" : "udp4");
    let settled = false;
    const finish = (value: SnmpVarBind[] | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // Ignore close races.
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), args.timeoutMs);
    socket.on("error", () => finish(null));
    socket.on("message", (msg) => {
      const parsed = parseSnmpResponse(msg);
      if (!parsed || parsed.requestId !== requestId) return;
      if (parsed.errorStatus !== 0 && args.version === 0) {
        // SNMPv1 fails the whole packet if any requested OID is missing; caller retries one-by-one.
        finish([]);
        return;
      }
      finish(parsed.varBinds);
    });
    socket.send(packet, args.port, args.ip, (err) => {
      if (err) finish(null);
    });
  });
}

function printableString(val: SnmpValue | undefined): string | null {
  if (!val || val.type !== "string") return null;
  const cleaned = val.value.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || null;
}

function macFromOctets(val: SnmpValue | undefined): string | null {
  if (!val || val.type !== "string" || val.raw.length !== 6) return null;
  const hex = [...val.raw].map((b) => b.toString(16).padStart(2, "0")).join(":");
  return normalizeMacAddress(hex);
}

/** Extract vendor/model clues from SNMP `sysDescr` when Entity/Printer MIBs are absent. */
export function parseSysDescr(sysDescr: string | null): { manufacturer: string | null; model: string | null } {
  if (!sysDescr) return { manufacturer: null, model: null };
  const text = sysDescr.trim();
  const knownVendors: Array<[RegExp, string]> = [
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
  for (const [pattern, name] of knownVendors) {
    if (pattern.test(text)) {
      manufacturer = name;
      break;
    }
  }
  // Extract common model patterns like `MODEL:LaserJet Pro M404dn` or `Brother NC-8300h`
  const modelMatch =
    /(?:MODEL|MDL)\s*[:=]\s*([^;,\n]+)/i.exec(text) ??
    /\b((?:LaserJet|OfficeJet|PageWide|Color LaserJet|MFC-[A-Z0-9-]+|HL-[A-Z0-9-]+|USW-[A-Z0-9-]+|UAP-[A-Z0-9-]+|U6-[A-Z0-9-]+|U7-[A-Z0-9-]+|Catalyst\s+[A-Z0-9-]+|Smart-UPS\s+[A-Z0-9-]+|VersaLink\s+[A-Z0-9-]+|WorkCentre\s+[A-Z0-9-]+|imageRUNNER\s+[A-Z0-9-]+)[^;,\n]{0,40})/i.exec(text);
  const model = modelMatch?.[1]?.trim().slice(0, 100) ?? null;
  return { manufacturer, model };
}

/** Query a single IP address over SNMP (v2c with v1 fallback). Returns null when the host does not respond. */
export async function querySnmpDevice(args: {
  ip: string;
  community: string;
  port?: number;
  timeoutMs?: number;
}): Promise<SnmpDeviceInfo | null> {
  const port = args.port ?? 161;
  const timeoutMs = args.timeoutMs ?? 1200;
  const baseOids = [
    SNMP_OIDS.sysDescr,
    SNMP_OIDS.sysObjectId,
    SNMP_OIDS.sysName,
    SNMP_OIDS.sysLocation,
    SNMP_OIDS.sysServices,
  ];
  const extraOids = [
    SNMP_OIDS.hrDeviceDescr1,
    SNMP_OIDS.prtGeneralPrinterName1,
    SNMP_OIDS.prtGeneralSerialNumber1,
    SNMP_OIDS.entPhysicalDescr1,
    SNMP_OIDS.entPhysicalSerialNum1,
    SNMP_OIDS.entPhysicalMfgName1,
    SNMP_OIDS.entPhysicalModelName1,
  ];

  let version: SnmpVersion = 1;
  let baseVars = await sendSnmpRequest({
    ip: args.ip,
    port,
    community: args.community,
    version: 1,
    pduType: "get",
    oids: baseOids,
    timeoutMs,
  });
  if (baseVars === null) {
    version = 0;
    baseVars = await sendSnmpRequest({
      ip: args.ip,
      port,
      community: args.community,
      version: 0,
      pduType: "get",
      oids: [SNMP_OIDS.sysDescr, SNMP_OIDS.sysObjectId, SNMP_OIDS.sysName],
      timeoutMs,
    });
  }
  if (!baseVars || baseVars.length === 0) return null;

  const byOid = new Map<string, SnmpValue>();
  for (const vb of baseVars) byOid.set(vb.oid, vb.value);

  if (version === 1) {
    const extraVars = await sendSnmpRequest({
      ip: args.ip,
      port,
      community: args.community,
      version: 1,
      pduType: "get",
      oids: extraOids,
      timeoutMs,
    });
    for (const vb of extraVars ?? []) byOid.set(vb.oid, vb.value);
  } else {
    // SNMPv1 returns noSuchName for the entire batch if one OID is absent; probe key ones individually.
    for (const oid of [SNMP_OIDS.sysLocation, SNMP_OIDS.prtGeneralSerialNumber1, SNMP_OIDS.hrDeviceDescr1]) {
      const single = await sendSnmpRequest({
        ip: args.ip,
        port,
        community: args.community,
        version: 0,
        pduType: "get",
        oids: [oid],
        timeoutMs: Math.min(timeoutMs, 800),
      });
      for (const vb of single ?? []) byOid.set(vb.oid, vb.value);
    }
  }

  // Some switches store chassis serial at an Entity-MIB index other than 1 (e.g. 1001).
  let serial =
    printableString(byOid.get(SNMP_OIDS.prtGeneralSerialNumber1)) ??
    printableString(byOid.get(SNMP_OIDS.entPhysicalSerialNum1));
  if (!serial && version === 1) {
    const walked = await sendSnmpRequest({
      ip: args.ip,
      port,
      community: args.community,
      version: 1,
      pduType: "getnext",
      oids: [SNMP_OIDS.entPhysicalSerialNumPrefix],
      timeoutMs: Math.min(timeoutMs, 800),
    });
    const first = walked?.[0];
    if (first && first.oid.startsWith(`${SNMP_OIDS.entPhysicalSerialNumPrefix}.`)) {
      serial = printableString(first.value);
    }
  }

  // Walk up to 4 interfaces for the first non-zero unicast MAC address (useful across routed VLANs).
  let macAddress: string | null = null;
  let ifOid: string = SNMP_OIDS.ifPhysAddressPrefix;
  for (let step = 0; step < 4 && !macAddress; step += 1) {
    const nextIf = await sendSnmpRequest({
      ip: args.ip,
      port,
      community: args.community,
      version,
      pduType: "getnext",
      oids: [ifOid],
      timeoutMs: Math.min(timeoutMs, 700),
    });
    const vb = nextIf?.[0];
    if (!vb || !vb.oid.startsWith(`${SNMP_OIDS.ifPhysAddressPrefix}.`)) break;
    ifOid = vb.oid;
    macAddress = macFromOctets(vb.value);
  }

  const sysDescr = printableString(byOid.get(SNMP_OIDS.sysDescr));
  const sysObj = byOid.get(SNMP_OIDS.sysObjectId);
  const sysObjectId = sysObj?.type === "oid" ? sysObj.value : null;
  const sysName =
    printableString(byOid.get(SNMP_OIDS.sysName)) ??
    printableString(byOid.get(SNMP_OIDS.prtGeneralPrinterName1));
  const sysLocation = printableString(byOid.get(SNMP_OIDS.sysLocation));
  const sysServicesVal = byOid.get(SNMP_OIDS.sysServices);
  const sysServices = sysServicesVal?.type === "integer" ? sysServicesVal.value : null;

  const descrGuess = parseSysDescr(sysDescr);
  const manufacturer =
    printableString(byOid.get(SNMP_OIDS.entPhysicalMfgName1)) ??
    vendorFromSysObjectId(sysObjectId) ??
    descrGuess.manufacturer;
  const model =
    printableString(byOid.get(SNMP_OIDS.entPhysicalModelName1)) ??
    printableString(byOid.get(SNMP_OIDS.hrDeviceDescr1)) ??
    printableString(byOid.get(SNMP_OIDS.entPhysicalDescr1)) ??
    descrGuess.model;

  return {
    sysDescr,
    sysObjectId,
    sysName,
    sysLocation,
    sysServices,
    manufacturer,
    model,
    serial,
    macAddress,
  };
}
