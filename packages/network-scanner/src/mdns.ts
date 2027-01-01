/**
 * Zero-dependency multicast DNS / DNS-SD (mDNS, 224.0.0.251:5353) discovery
 * for printers, switches, access points, NAS, cameras, and IoT devices.
 */
import dgram from "node:dgram";
import { normalizeIpAddress } from "@itam/shared";

const MDNS_ADDR = "224.0.0.251";
const MDNS_PORT = 5353;

export const MDNS_SERVICE_QUERIES = [
  "_services._dns-sd._udp.local",
  "_ipp._tcp.local",
  "_ipps._tcp.local",
  "_printer._tcp.local",
  "_pdl-datastream._tcp.local",
  "_http._tcp.local",
  "_https._tcp.local",
  "_smb._tcp.local",
  "_ssh._tcp.local",
  "_airplay._tcp.local",
  "_googlecast._tcp.local",
  "_hap._tcp.local",
  "_axis-video._tcp.local",
  "_rtsp._tcp.local",
] as const;

export type DnsRecord =
  | { name: string; type: "PTR"; target: string }
  | { name: string; type: "SRV"; target: string; port: number }
  | { name: string; type: "TXT"; entries: Record<string, string> }
  | { name: string; type: "A"; ip: string }
  | { name: string; type: "AAAA"; ip: string };

export type MdnsDeviceInfo = {
  ipAddress: string;
  hostname: string | null;
  instanceName: string | null;
  manufacturer: string | null;
  model: string | null;
  serial: string | null;
  services: string[];
};

/* ----------------------------- DNS wire codec ----------------------------- */

function encodeDnsName(name: string): number[] {
  const bytes: number[] = [];
  for (const label of name.replace(/\.$/, "").split(".")) {
    const encoded = new TextEncoder().encode(label);
    if (encoded.length === 0 || encoded.length > 63) continue;
    bytes.push(encoded.length, ...encoded);
  }
  bytes.push(0);
  return bytes;
}

/** Build a standard mDNS PTR query packet (RFC 6762). */
export function buildMdnsQuery(serviceNames: readonly string[]): Uint8Array {
  const header = [
    0x00, 0x00, // Transaction ID = 0 for mDNS
    0x00, 0x00, // Standard query
    (serviceNames.length >>> 8) & 0xff,
    serviceNames.length & 0xff,
    0x00, 0x00, // Answers
    0x00, 0x00, // Authority
    0x00, 0x00, // Additional
  ];
  const questions: number[] = [];
  for (const name of serviceNames) {
    questions.push(
      ...encodeDnsName(name),
      0x00, 0x0c, // QTYPE = PTR (12)
      0x00, 0x01, // QCLASS = IN (1)
    );
  }
  return new Uint8Array([...header, ...questions]);
}

function readDnsName(buf: Uint8Array, startOffset: number): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let offset = startOffset;
  let jumped = false;
  let nextOffset = startOffset;
  let hops = 0;

  while (offset < buf.length && hops < 32) {
    hops += 1;
    const len = buf[offset]!;
    if (len === 0) {
      if (!jumped) nextOffset = offset + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length) return null;
      const pointer = ((len & 0x3f) << 8) | buf[offset + 1]!;
      if (!jumped) {
        nextOffset = offset + 2;
        jumped = true;
      }
      offset = pointer;
      continue;
    }
    if (offset + 1 + len > buf.length) return null;
    labels.push(new TextDecoder("utf-8", { fatal: false }).decode(buf.subarray(offset + 1, offset + 1 + len)));
    offset += 1 + len;
    if (!jumped) nextOffset = offset;
  }
  return { name: labels.join("."), nextOffset };
}

function parseTxtRecord(buf: Uint8Array, start: number, length: number): Record<string, string> {
  const out: Record<string, string> = {};
  let offset = start;
  const end = Math.min(buf.length, start + length);
  while (offset < end) {
    const len = buf[offset]!;
    offset += 1;
    if (len === 0 || offset + len > end) break;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(buf.subarray(offset, offset + len));
    offset += len;
    const eq = text.indexOf("=");
    if (eq > 0) {
      const key = text.slice(0, eq).trim().toLowerCase();
      const val = text.slice(eq + 1).trim();
      if (key && val) out[key] = val;
    }
  }
  return out;
}

/** Parse Answer + Additional resource records from an mDNS response packet. */
export function parseMdnsPacket(buf: Uint8Array): DnsRecord[] {
  if (buf.length < 12) return [];
  const qdCount = (buf[4]! << 8) | buf[5]!;
  const anCount = (buf[6]! << 8) | buf[7]!;
  const nsCount = (buf[8]! << 8) | buf[9]!;
  const arCount = (buf[10]! << 8) | buf[11]!;
  let offset = 12;

  for (let i = 0; i < qdCount; i += 1) {
    const q = readDnsName(buf, offset);
    if (!q || q.nextOffset + 4 > buf.length) return [];
    offset = q.nextOffset + 4;
  }

  const totalRr = anCount + nsCount + arCount;
  const records: DnsRecord[] = [];
  for (let i = 0; i < totalRr && offset < buf.length; i += 1) {
    const nameRes = readDnsName(buf, offset);
    if (!nameRes || nameRes.nextOffset + 10 > buf.length) break;
    const rrOffset = nameRes.nextOffset;
    const rtype = (buf[rrOffset]! << 8) | buf[rrOffset + 1]!;
    const rdLength = (buf[rrOffset + 8]! << 8) | buf[rrOffset + 9]!;
    const rdataStart = rrOffset + 10;
    const rdataEnd = rdataStart + rdLength;
    if (rdataEnd > buf.length) break;
    offset = rdataEnd;

    if (rtype === 1 && rdLength === 4) {
      // A
      const ip = normalizeIpAddress(`${buf[rdataStart]}.${buf[rdataStart + 1]}.${buf[rdataStart + 2]}.${buf[rdataStart + 3]}`);
      if (ip) records.push({ name: nameRes.name, type: "A", ip });
    } else if (rtype === 28 && rdLength === 16) {
      // AAAA
      const groups: string[] = [];
      for (let g = 0; g < 16; g += 2) {
        groups.push(((buf[rdataStart + g]! << 8) | buf[rdataStart + g + 1]!).toString(16));
      }
      const ip = normalizeIpAddress(groups.join(":"));
      if (ip) records.push({ name: nameRes.name, type: "AAAA", ip });
    } else if (rtype === 12) {
      // PTR
      const ptr = readDnsName(buf, rdataStart);
      if (ptr?.name) records.push({ name: nameRes.name, type: "PTR", target: ptr.name });
    } else if (rtype === 33 && rdLength >= 6) {
      // SRV
      const port = (buf[rdataStart + 4]! << 8) | buf[rdataStart + 5]!;
      const target = readDnsName(buf, rdataStart + 6);
      if (target?.name) records.push({ name: nameRes.name, type: "SRV", target: target.name, port });
    } else if (rtype === 16) {
      // TXT
      const entries = parseTxtRecord(buf, rdataStart, rdLength);
      if (Object.keys(entries).length > 0) records.push({ name: nameRes.name, type: "TXT", entries });
    }
  }
  return records;
}

function shortServiceName(fullName: string): string | null {
  const match = /(_[a-z0-9-]+\._(?:tcp|udp))/i.exec(fullName);
  return match ? match[1]!.toLowerCase() : null;
}

/** Correlate collected DNS-SD PTR/SRV/TXT/A/AAAA records into per-IP device metadata. */
export function correlateMdnsRecords(records: readonly DnsRecord[]): MdnsDeviceInfo[] {
  const hostToIps = new Map<string, string[]>();
  const instanceToHost = new Map<string, string>();
  const instanceToTxt = new Map<string, Record<string, string>>();
  const instanceServices = new Map<string, Set<string>>();

  const norm = (name: string) => name.replace(/\.$/, "").toLowerCase();

  for (const rec of records) {
    if (rec.type === "A") {
      const host = norm(rec.name);
      const list = hostToIps.get(host) ?? [];
      if (!list.includes(rec.ip)) list.unshift(rec.ip); // prefer IPv4 over IPv6
      hostToIps.set(host, list);
    } else if (rec.type === "AAAA") {
      const host = norm(rec.name);
      const list = hostToIps.get(host) ?? [];
      if (!list.includes(rec.ip)) list.push(rec.ip);
      hostToIps.set(host, list);
    } else if (rec.type === "SRV") {
      const inst = norm(rec.name);
      instanceToHost.set(inst, norm(rec.target));
      const svc = shortServiceName(rec.name);
      if (svc) {
        const set = instanceServices.get(inst) ?? new Set<string>();
        set.add(svc);
        instanceServices.set(inst, set);
      }
    } else if (rec.type === "PTR") {
      const svc = shortServiceName(rec.name);
      if (svc && !rec.target.startsWith("_")) {
        const inst = norm(rec.target);
        const set = instanceServices.get(inst) ?? new Set<string>();
        set.add(svc);
        instanceServices.set(inst, set);
      }
    } else if (rec.type === "TXT") {
      const inst = norm(rec.name);
      instanceToTxt.set(inst, { ...instanceToTxt.get(inst), ...rec.entries });
    }
  }

  const byIp = new Map<string, MdnsDeviceInfo>();

  const ensureIp = (ip: string, host: string | null) => {
    let entry = byIp.get(ip);
    if (!entry) {
      entry = {
        ipAddress: ip,
        hostname: host ? host.replace(/\.local$/i, "") : null,
        instanceName: null,
        manufacturer: null,
        model: null,
        serial: null,
        services: [],
      };
      byIp.set(ip, entry);
    } else if (!entry.hostname && host) {
      entry.hostname = host.replace(/\.local$/i, "");
    }
    return entry;
  };

  for (const [inst, host] of instanceToHost.entries()) {
    const ips = hostToIps.get(host) ?? [];
    const ip = ips[0];
    if (!ip) continue;
    const entry = ensureIp(ip, host);
    const label = inst.split("._")[0]?.trim() || null;
    if (label && !entry.instanceName) entry.instanceName = label;
    for (const svc of instanceServices.get(inst) ?? []) {
      if (!entry.services.includes(svc)) entry.services.push(svc);
    }
    const txt = instanceToTxt.get(inst) ?? {};
    const mfg = txt.usb_mfg ?? txt.mfg ?? txt.manufacturer ?? null;
    const model = txt.ty ?? txt.usb_mdl ?? txt.mdl ?? txt.product ?? txt.md ?? txt.am ?? null;
    const serial = txt.sn ?? txt.serial ?? txt.serialnumber ?? null;
    if (mfg && !entry.manufacturer) entry.manufacturer = mfg;
    if (model && !entry.model) entry.model = model;
    if (serial && !entry.serial) entry.serial = serial;
  }

  // Also include hosts that announced an A/AAAA record even without SRV.
  for (const [host, ips] of hostToIps.entries()) {
    const ip = ips[0];
    if (ip && !byIp.has(ip)) {
      ensureIp(ip, host);
    }
  }

  return [...byIp.values()];
}

/** Run a live mDNS discovery sweep on the local network for `durationMs` (default 3000ms). */
export async function discoverMdns(durationMs = 3000, signal?: AbortSignal): Promise<MdnsDeviceInfo[]> {
  if (signal?.aborted) return [];
  const records: DnsRecord[] = [];
  await new Promise<void>((resolve) => {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    let closed = false;
    let resendTimer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = () => finish();
    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      if (resendTimer) clearTimeout(resendTimer);
      signal?.removeEventListener("abort", onAbort);
      try {
        socket.close();
      } catch {
        // Ignore close races.
      }
      resolve();
    };
    const timer = setTimeout(finish, durationMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.on("error", () => finish());
    socket.on("message", (msg) => {
      records.push(...parseMdnsPacket(msg));
    });
    socket.bind(0, () => {
      if (closed) return;
      try {
        socket.setMulticastTTL(255);
      } catch {
        // Ignore on platforms where multicast TTL is restricted.
      }
      const packet = buildMdnsQuery(MDNS_SERVICE_QUERIES);
      socket.send(packet, MDNS_PORT, MDNS_ADDR, () => {
        // Send a second query halfway through to catch sleeping IoT/printers.
        if (!closed && durationMs >= 1500) {
          resendTimer = setTimeout(() => {
            if (!closed) socket.send(packet, MDNS_PORT, MDNS_ADDR, () => {});
          }, Math.floor(durationMs / 2));
        }
      });
    });
  });
  return correlateMdnsRecords(records);
}
