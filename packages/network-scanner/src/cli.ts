#!/usr/bin/env node
/**
 * Nidus Network Scanner CLI (#157).
 *
 * Scans local subnets using ARP, SNMP v1/v2c, and mDNS to find unmanaged
 * devices (printers, switches, access points, cameras, UPS, IoT) and pushes
 * them to Nidus Discovery (`POST /api/v1/discovery/network`).
 */
import fs from "node:fs/promises";
import { normalizeSubnetCidr } from "@itam/shared";
import { SCANNER_VERSION, reportScanToNidus } from "./report.js";
import { runNetworkScan, type ScannedDevice } from "./scan.js";

export type CliConfig = {
  url?: string;
  token?: string;
  subnets: string[];
  community: string;
  snmpPort: number;
  snmpTimeoutMs: number;
  mdnsWaitMs: number;
  concurrency: number;
  enableArp: boolean;
  enableSnmp: boolean;
  enableMdns: boolean;
  enableReverseDns: boolean;
  exclude: string[];
  intervalMinutes: number | null;
  dryRun: boolean;
  json: boolean;
  help: boolean;
  version: boolean;
  configPath?: string;
};

const HELP = `Nidus Network Scanner v${SCANNER_VERSION}
Find unmanaged LAN devices (printers, switches, APs, cameras, UPS, IoT) via ARP, SNMP, and mDNS.

Usage:
  nidus-scanner --url https://<company>.nidus.sh --token nscan_... [options]

Options:
  --url <https://...>       Nidus company URL (or env NIDUS_URL)
  --token <nscan_...|nds_>  Scanner token or API key with discovery.write (or env NIDUS_SCANNER_TOKEN)
  --subnet <cidr>           IPv4 CIDR subnet to scan, repeatable (default: auto-detect local interfaces)
  --community <string>      SNMP v1/v2c read community (default: public, or env NIDUS_SNMP_COMMUNITY)
  --snmp-port <port>        SNMP UDP port (default: 161)
  --timeout <ms>            SNMP per-host timeout in ms (default: 1200)
  --mdns-wait <ms>          mDNS listen duration in ms (default: 3000)
  --concurrency <n>         Parallel probe workers (default: 32)
  --exclude <ip|cidr|mac>   Exclude host, subnet, or MAC (repeatable)
  --no-arp                  Disable ARP neighbor sweep
  --no-snmp                 Disable SNMP queries
  --no-mdns                 Disable mDNS / Bonjour discovery
  --no-rdns                 Disable reverse DNS lookups
  --interval <minutes>      Run continuously every N minutes (or env NIDUS_INTERVAL_MINUTES)
  --once                    Run a single scan and exit (default)
  --dry-run                 Scan locally and print results without uploading to Nidus
  --json                    Print discovered devices as JSON (implies readable output)
  --config <path.json>      Load options from a JSON config file
  -v, --version             Print scanner version
  -h, --help                Show this help
`;

function splitCsv(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function parseCliArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): CliConfig {
  const cfg: CliConfig = {
    url: env.NIDUS_URL?.trim() || undefined,
    token: env.NIDUS_SCANNER_TOKEN?.trim() || undefined,
    subnets: splitCsv(env.NIDUS_SUBNETS),
    community: env.NIDUS_SNMP_COMMUNITY?.trim() || "public",
    snmpPort: Number.parseInt(env.NIDUS_SNMP_PORT ?? "161", 10) || 161,
    snmpTimeoutMs: Number.parseInt(env.NIDUS_SNMP_TIMEOUT_MS ?? "1200", 10) || 1200,
    mdnsWaitMs: Number.parseInt(env.NIDUS_MDNS_WAIT_MS ?? "3000", 10) || 3000,
    concurrency: Number.parseInt(env.NIDUS_CONCURRENCY ?? "32", 10) || 32,
    enableArp: true,
    enableSnmp: true,
    enableMdns: true,
    enableReverseDns: true,
    exclude: splitCsv(env.NIDUS_EXCLUDE),
    intervalMinutes: env.NIDUS_INTERVAL_MINUTES ? Number.parseFloat(env.NIDUS_INTERVAL_MINUTES) || null : null,
    dryRun: false,
    json: false,
    help: false,
    version: false,
  };

  const nextVal = (i: number, flag: string) => {
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("-")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    switch (arg) {
      case "-h":
      case "--help":
        cfg.help = true;
        break;
      case "-v":
      case "--version":
        cfg.version = true;
        break;
      case "--url":
        cfg.url = nextVal(i, arg).trim();
        i += 1;
        break;
      case "--token":
        cfg.token = nextVal(i, arg).trim();
        i += 1;
        break;
      case "--subnet":
        cfg.subnets.push(...splitCsv(nextVal(i, arg)));
        i += 1;
        break;
      case "--community":
        cfg.community = nextVal(i, arg);
        i += 1;
        break;
      case "--snmp-port":
        cfg.snmpPort = Number.parseInt(nextVal(i, arg), 10) || 161;
        i += 1;
        break;
      case "--timeout":
        cfg.snmpTimeoutMs = Number.parseInt(nextVal(i, arg), 10) || 1200;
        i += 1;
        break;
      case "--mdns-wait":
        cfg.mdnsWaitMs = Number.parseInt(nextVal(i, arg), 10) || 3000;
        i += 1;
        break;
      case "--concurrency":
        cfg.concurrency = Number.parseInt(nextVal(i, arg), 10) || 32;
        i += 1;
        break;
      case "--exclude":
        cfg.exclude.push(...splitCsv(nextVal(i, arg)));
        i += 1;
        break;
      case "--no-arp":
        cfg.enableArp = false;
        break;
      case "--no-snmp":
        cfg.enableSnmp = false;
        break;
      case "--no-mdns":
        cfg.enableMdns = false;
        break;
      case "--no-rdns":
        cfg.enableReverseDns = false;
        break;
      case "--interval":
        cfg.intervalMinutes = Number.parseFloat(nextVal(i, arg)) || null;
        i += 1;
        break;
      case "--once":
        cfg.intervalMinutes = null;
        break;
      case "--dry-run":
        cfg.dryRun = true;
        break;
      case "--json":
        cfg.json = true;
        break;
      case "--config":
        cfg.configPath = nextVal(i, arg);
        i += 1;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  return cfg;
}

async function applyConfigFile(cfg: CliConfig): Promise<void> {
  if (!cfg.configPath) return;
  const raw = JSON.parse(await fs.readFile(cfg.configPath, "utf8")) as Record<string, unknown>;
  if (!cfg.url && typeof raw.url === "string") cfg.url = raw.url.trim();
  if (!cfg.token && typeof raw.token === "string") cfg.token = raw.token.trim();
  if (cfg.subnets.length === 0 && Array.isArray(raw.subnets)) {
    cfg.subnets = raw.subnets.filter((s): s is string => typeof s === "string");
  }
  if (typeof raw.community === "string" && cfg.community === "public") cfg.community = raw.community;
  if (Array.isArray(raw.exclude) && cfg.exclude.length === 0) {
    cfg.exclude = raw.exclude.filter((s): s is string => typeof s === "string");
  }
  if (typeof raw.intervalMinutes === "number" && cfg.intervalMinutes === null) {
    cfg.intervalMinutes = raw.intervalMinutes;
  }
}

function formatTable(devices: ScannedDevice[]): string {
  if (devices.length === 0) return "No network devices found.";
  const lines = ["IP ADDRESS        MAC ADDRESS        TYPE           METHODS         NAME / MODEL"];
  for (const d of devices) {
    const label = [d.name, d.manufacturer, d.model, d.serial ? `S/N ${d.serial}` : null].filter(Boolean).join(" · ");
    lines.push(
      `${d.ipAddress.padEnd(17)} ${(d.macAddress ?? "—").padEnd(18)} ${d.deviceType.padEnd(14)} ${d.discoveryMethods.join(",").padEnd(15)} ${label}`,
    );
  }
  return lines.join("\n");
}

async function runOnce(cfg: CliConfig): Promise<void> {
  for (const cidr of cfg.subnets) {
    if (!normalizeSubnetCidr(cidr)) {
      throw new Error(`Invalid subnet CIDR "${cidr}". Expected IPv4 CIDR between /16 and /32.`);
    }
  }
  const result = await runNetworkScan({
    subnets: cfg.subnets,
    snmpCommunity: cfg.community,
    snmpPort: cfg.snmpPort,
    snmpTimeoutMs: cfg.snmpTimeoutMs,
    mdnsWaitMs: cfg.mdnsWaitMs,
    concurrency: cfg.concurrency,
    enableArp: cfg.enableArp,
    enableSnmp: cfg.enableSnmp,
    enableMdns: cfg.enableMdns,
    enableReverseDns: cfg.enableReverseDns,
    exclude: cfg.exclude,
    log: cfg.json ? undefined : (line) => console.error(`[nidus-scanner] ${line}`),
  });

  if (cfg.json) {
    console.log(JSON.stringify({ subnets: result.subnets, durationMs: result.durationMs, devices: result.devices }, null, 2));
  } else {
    console.log(formatTable(result.devices));
    console.error(`[nidus-scanner] Found ${result.devices.length} device(s) in ${(result.durationMs / 1000).toFixed(1)}s.`);
  }

  if (cfg.dryRun) {
    if (!cfg.json) console.error("[nidus-scanner] Dry run: skipping upload.");
    return;
  }

  if (!cfg.url || !cfg.token) {
    throw new Error("Both --url (or NIDUS_URL) and --token (or NIDUS_SCANNER_TOKEN) are required unless --dry-run is set.");
  }

  const report = await reportScanToNidus({
    baseUrl: cfg.url,
    token: cfg.token,
    devices: result.devices,
  });
  console.error(
    `[nidus-scanner] Reported ${report.upserted} device(s) to Nidus (${report.assetsLinked} auto-linked, ${report.flaggedAbsent} missing).`,
  );
}

async function main(): Promise<void> {
  const cfg = parseCliArgs(process.argv.slice(2));
  if (cfg.help) {
    console.log(HELP);
    return;
  }
  if (cfg.version) {
    console.log(SCANNER_VERSION);
    return;
  }
  await applyConfigFile(cfg);

  if (cfg.intervalMinutes && cfg.intervalMinutes > 0) {
    const waitMs = Math.max(60_000, Math.round(cfg.intervalMinutes * 60_000));
    console.error(`[nidus-scanner] Running every ${Math.round(waitMs / 60_000)} minute(s). Press Ctrl+C to stop.`);
    for (;;) {
      try {
        await runOnce(cfg);
      } catch (err) {
        console.error(`[nidus-scanner] Scan error: ${err instanceof Error ? err.message : String(err)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  } else {
    await runOnce(cfg);
  }
}

const isEntrypoint =
  typeof process !== "undefined" &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));

if (isEntrypoint) {
  main().catch((err) => {
    console.error(`[nidus-scanner] ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
