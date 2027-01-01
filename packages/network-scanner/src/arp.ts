/**
 * Cross-platform ARP neighbor discovery and safe IPv4 CIDR expansion.
 *
 * Warms the OS ARP cache without root privileges using lightweight UDP/TCP
 * probes, then reads `/proc/net/arp` (Linux), `ip neigh`, `arp -an` (macOS),
 * or `arp -a` (Windows).
 */
import { execFile } from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import { promisify } from "node:util";
import { normalizeIpAddress, normalizeMacAddress, normalizeSubnetCidr } from "@itam/shared";

const execFileAsync = promisify(execFile);

export type ArpEntry = {
  ipAddress: string;
  macAddress: string;
};

/** Max hosts expanded per CIDR block (/22 = 1022 usable hosts) to prevent accidental /8 sweeps. */
export const MAX_HOSTS_PER_SUBNET = 1022;

export function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  return (((parts[0]! << 24) >>> 0) + ((parts[1]! << 16) >>> 0) + ((parts[2]! << 8) >>> 0) + parts[3]!) >>> 0;
}

export function intToIpv4(value: number): string {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

/** Expand an IPv4 CIDR block (e.g. `10.0.10.0/24`) into usable host IPs. */
export function expandCidrHosts(cidr: string, cap = MAX_HOSTS_PER_SUBNET): string[] {
  const normalized = normalizeSubnetCidr(cidr);
  if (!normalized) return [];
  const [ipStr, prefixStr] = normalized.split("/");
  const prefix = Number.parseInt(prefixStr!, 10);
  const ipInt = ipv4ToInt(ipStr!);
  if (prefix === 32) {
    const valid = normalizeIpAddress(ipStr);
    return valid ? [valid] : [];
  }
  const hostBits = 32 - prefix;
  const mask = prefix === 0 ? 0 : (~0 << hostBits) >>> 0;
  const network = (ipInt & mask) >>> 0;
  const total = 2 ** hostBits;
  const start = prefix === 31 ? network : (network + 1) >>> 0;
  const end = prefix === 31 ? (network + 1) >>> 0 : (network + total - 2) >>> 0;
  const hosts: string[] = [];
  for (let addr = start; addr <= end && hosts.length < cap; addr += 1) {
    const valid = normalizeIpAddress(intToIpv4(addr));
    if (valid) hosts.push(valid);
  }
  return hosts;
}

export function ipInCidr(ip: string, cidr: string): boolean {
  const normalizedIp = normalizeIpAddress(ip);
  const normalizedCidr = normalizeSubnetCidr(cidr);
  if (!normalizedIp || !normalizedCidr || normalizedIp.includes(":")) return false;
  const [netStr, prefixStr] = normalizedCidr.split("/");
  const prefix = Number.parseInt(prefixStr!, 10);
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return ((ipv4ToInt(normalizedIp) & mask) >>> 0) === ((ipv4ToInt(netStr!) & mask) >>> 0);
}

/** Detect active non-loopback IPv4 subnets on this host (clamped to /24 when wider than /22). */
export function detectLocalSubnets(): string[] {
  const interfaces = os.networkInterfaces();
  const subnets = new Set<string>();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal || !entry.cidr) continue;
      const [ip, rawPrefix] = entry.cidr.split("/");
      const prefix = Number.parseInt(rawPrefix ?? "24", 10);
      if (!ip || !Number.isFinite(prefix)) continue;
      const clampedPrefix = Math.max(22, Math.min(32, prefix));
      const mask = (~0 << (32 - clampedPrefix)) >>> 0;
      const network = intToIpv4((ipv4ToInt(ip) & mask) >>> 0);
      const cidr = normalizeSubnetCidr(`${network}/${clampedPrefix}`);
      if (cidr) subnets.add(cidr);
    }
  }
  return [...subnets];
}

/** Parse Linux `/proc/net/arp`. */
export function parseProcNetArp(text: string): ArpEntry[] {
  const entries: ArpEntry[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/).slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4) continue;
    // Flag 0x0 means incomplete entry.
    if (parts[2] === "0x0") continue;
    const ipAddress = normalizeIpAddress(parts[0]);
    const macAddress = normalizeMacAddress(parts[3]);
    if (!ipAddress || !macAddress || seen.has(ipAddress)) continue;
    seen.add(ipAddress);
    entries.push({ ipAddress, macAddress });
  }
  return entries;
}

/** Parse `ip neigh show` output on Linux. */
export function parseIpNeigh(text: string): ArpEntry[] {
  const entries: ArpEntry[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (/\b(FAILED|INCOMPLETE)\b/i.test(line)) continue;
    const match = /^([0-9a-f.:]+)\s+.*\blladdr\s+([0-9a-f:-]+)/i.exec(line.trim());
    if (!match) continue;
    const ipAddress = normalizeIpAddress(match[1]);
    const macAddress = normalizeMacAddress(match[2]);
    if (!ipAddress || !macAddress || seen.has(ipAddress)) continue;
    seen.add(ipAddress);
    entries.push({ ipAddress, macAddress });
  }
  return entries;
}

/** Parse macOS `arp -an` or Windows `arp -a` output. */
export function parseArpOutput(text: string): ArpEntry[] {
  const entries: ArpEntry[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    // macOS: `? (10.0.10.42) at 10:60:4b:11:22:33 on en0 ifscope [ethernet]` (note single-digit hex octets on macOS!)
    const macOsMatch = /\((\d{1,3}(?:\.\d{1,3}){3})\)\s+at\s+([0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5})/i.exec(line);
    if (macOsMatch) {
      const ipAddress = normalizeIpAddress(macOsMatch[1]);
      const paddedMac = macOsMatch[2]!
        .split(":")
        .map((octet) => octet.padStart(2, "0"))
        .join(":");
      const macAddress = normalizeMacAddress(paddedMac);
      if (ipAddress && macAddress && !seen.has(ipAddress)) {
        seen.add(ipAddress);
        entries.push({ ipAddress, macAddress });
      }
      continue;
    }
    // Windows: `  10.0.10.42          10-60-4b-11-22-33     dynamic`
    const winMatch = /^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-f]{2}(?:-[0-9a-f]{2}){5})\s+/i.exec(line);
    if (winMatch) {
      const ipAddress = normalizeIpAddress(winMatch[1]);
      const macAddress = normalizeMacAddress(winMatch[2]);
      if (ipAddress && macAddress && !seen.has(ipAddress)) {
        seen.add(ipAddress);
        entries.push({ ipAddress, macAddress });
      }
    }
  }
  return entries;
}

/**
 * Trigger kernel ARP resolution across target hosts without root privileges by
 * sending a 1-byte UDP datagram to port 9 (discard) and an immediate TCP probe
 * on port 80 (aborted quickly). Even a refused connection populates the local
 * ARP table for every responding host on the LAN.
 */
export async function warmArpCache(
  hosts: string[],
  concurrency = 64,
  timeoutMs = 250,
  signal?: AbortSignal,
): Promise<Set<string>> {
  const reachable = new Set<string>();
  if (hosts.length === 0 || signal?.aborted) return reachable;
  const udp = dgram.createSocket("udp4");
  const probePayload = Buffer.alloc(1);
  let cursor = 0;

  async function probeOne(ip: string) {
    if (signal?.aborted) return;
    await new Promise<void>((resolve) => {
      udp.send(probePayload, 9, ip, () => resolve());
    });
    if (signal?.aborted) return;
    await new Promise<void>((resolve) => {
      const sock = new net.Socket();
      let done = false;
      const onAbort = () => finish();
      const finish = () => {
        if (done) return;
        done = true;
        signal?.removeEventListener("abort", onAbort);
        sock.destroy();
        resolve();
      };
      if (signal?.aborted) {
        finish();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      sock.setTimeout(timeoutMs, finish);
      sock.once("connect", () => {
        reachable.add(ip);
        finish();
      });
      sock.once("error", (err: NodeJS.ErrnoException) => {
        // ECONNREFUSED proves the host is up and answered our TCP SYN!
        if (err.code === "ECONNREFUSED") reachable.add(ip);
        finish();
      });
      sock.connect(80, ip);
    });
  }

  const workers = Array.from({ length: Math.min(concurrency, hosts.length) }, async () => {
    while (cursor < hosts.length && !signal?.aborted) {
      const ip = hosts[cursor]!;
      cursor += 1;
      await probeOne(ip);
    }
  });
  await Promise.all(workers);
  try {
    udp.close();
  } catch {
    // Ignore close races.
  }
  return reachable;
}

/** Read the host OS ARP / neighbor table. */
export async function readSystemArpTable(): Promise<ArpEntry[]> {
  if (process.platform === "linux") {
    try {
      const content = await fs.readFile("/proc/net/arp", "utf8");
      const parsed = parseProcNetArp(content);
      if (parsed.length > 0) return parsed;
    } catch {
      // Fall through to `ip neigh`.
    }
    try {
      const { stdout } = await execFileAsync("ip", ["neigh", "show"], { timeout: 5_000 });
      const parsed = parseIpNeigh(stdout);
      if (parsed.length > 0) return parsed;
    } catch {
      // Fall through to `arp -an`.
    }
  }
  try {
    const args = process.platform === "win32" ? ["-a"] : ["-an"];
    const { stdout } = await execFileAsync("arp", args, { timeout: 5_000 });
    return parseArpOutput(stdout);
  } catch {
    return [];
  }
}
