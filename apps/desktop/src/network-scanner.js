// @ts-check
// Runs on-demand LAN discovery (ARP, mDNS, SNMP v1/v2c, rDNS) inside the
// Electron main process using the bundled `@itam/network-scanner` library.
// Nothing leaves the computer until the user reviews the preview and submits
// selected devices to Nidus Discovery.

const electronModule = /** @type {typeof import("electron") | string} */ (require("electron"));
const electronApi = typeof electronModule === "object" && electronModule !== null ? electronModule : null;
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MAX_SUBNETS = 16;
const MAX_EXCLUDES = 64;
const SCAN_TIMEOUT_MS = 2 * 60 * 1000;
const CIDR_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/;

/**
 * @typedef {{
 *   stage: "init" | "arp_mdns" | "snmp" | "rdns" | "done",
 *   message: string,
 *   found?: number,
 * }} ScanProgress
 */

/**
 * @typedef {{
 *   detectLocalSubnets: () => string[],
 *   runNetworkScan: (options: Record<string, unknown>) => Promise<{
 *     subnets: string[],
 *     devices: Array<Record<string, unknown>>,
 *     durationMs: number,
 *   }>,
 * }} ScannerBundle
 */

/** Where the bundled scanner lives: Resources/network-scanner.cjs when packaged, build/network-scanner.cjs in dev. */
function bundlePath() {
  const packaged = Boolean(electronApi?.app?.isPackaged);
  if (packaged && typeof process.resourcesPath === "string") {
    return path.join(process.resourcesPath, "network-scanner.cjs");
  }
  return path.join(__dirname, "..", "build", "network-scanner.cjs");
}

/** @type {ScannerBundle | null} */
let cachedBundle = null;

/** @returns {ScannerBundle | null} */
function loadBundle() {
  if (cachedBundle) return cachedBundle;
  const target = bundlePath();
  if (!fs.existsSync(target)) return null;
  try {
    const mod = /** @type {ScannerBundle} */ (require(target));
    if (typeof mod?.runNetworkScan !== "function" || typeof mod?.detectLocalSubnets !== "function") {
      return null;
    }
    cachedBundle = mod;
    return cachedBundle;
  } catch {
    return null;
  }
}

/** @param {string} raw @returns {string | null} */
function normalizeCidr(raw) {
  const trimmed = raw.trim();
  const match = CIDR_RE.exec(trimmed);
  if (!match) return null;
  const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  const prefix = Number(match[5]);
  if (octets.some((o) => o < 0 || o > 255)) return null;
  if (prefix < 16 || prefix > 32) return null;
  return `${octets.join(".")}/${prefix}`;
}

/**
 * Validates and clamps renderer-supplied scan options before handing them to
 * the Node scanner.
 * @param {unknown} input
 * @returns {{ ok: true, options: Record<string, unknown> } | { ok: false, message: string }}
 */
function sanitizeScanInput(input) {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? /** @type {Record<string, unknown>} */ (input) : {};

  /** @type {string[]} */
  const subnets = [];
  if (raw.subnets !== undefined) {
    if (!Array.isArray(raw.subnets)) {
      return { ok: false, message: "Subnets must be a list of IPv4 CIDRs." };
    }
    const seen = new Set();
    for (const item of raw.subnets) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed) continue;
      const normalized = normalizeCidr(trimmed);
      if (!normalized) {
        return { ok: false, message: `Subnet "${trimmed}" must be an IPv4 CIDR between /16 and /32 (for example 10.0.10.0/24).` };
      }
      if (!seen.has(normalized)) {
        seen.add(normalized);
        subnets.push(normalized);
      }
    }
    if (subnets.length > MAX_SUBNETS) {
      return { ok: false, message: `Scan at most ${MAX_SUBNETS} subnets at a time.` };
    }
  }

  /** @type {string[]} */
  const exclude = [];
  if (Array.isArray(raw.exclude)) {
    for (const item of raw.exclude) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim().slice(0, 64);
      if (trimmed) exclude.push(trimmed);
      if (exclude.length >= MAX_EXCLUDES) break;
    }
  }

  const snmpCommunity =
    typeof raw.snmpCommunity === "string" && raw.snmpCommunity.trim()
      ? raw.snmpCommunity.trim().slice(0, 128)
      : "public";

  const clampInt = (/** @type {unknown} */ val, /** @type {number} */ fallback, /** @type {number} */ min, /** @type {number} */ max) => {
    const n = typeof val === "number" && Number.isFinite(val) ? Math.trunc(val) : fallback;
    return Math.max(min, Math.min(max, n));
  };

  return {
    ok: true,
    options: {
      ...(subnets.length > 0 ? { subnets } : {}),
      snmpCommunity,
      snmpPort: clampInt(raw.snmpPort, 161, 1, 65535),
      snmpTimeoutMs: clampInt(raw.snmpTimeoutMs, 1200, 300, 5000),
      mdnsWaitMs: clampInt(raw.mdnsWaitMs, 3000, 1000, 10000),
      concurrency: clampInt(raw.concurrency, 32, 1, 64),
      enableArp: raw.enableArp !== false,
      enableSnmp: raw.enableSnmp !== false,
      enableMdns: raw.enableMdns !== false,
      enableReverseDns: raw.enableReverseDns !== false,
      ...(exclude.length > 0 ? { exclude } : {}),
    },
  };
}

/**
 * @param {ScannerBundle | null} [bundleOverride]
 * @returns {{ available: boolean, hostName: string, detectedSubnets: string[], reason?: string }}
 */
function status(bundleOverride) {
  const bundle = bundleOverride === undefined ? loadBundle() : bundleOverride;
  const hostName = os.hostname();
  if (!bundle) {
    return {
      available: false,
      hostName,
      detectedSubnets: [],
      reason: "The built-in network scanner is missing from this desktop build.",
    };
  }
  let detectedSubnets = /** @type {string[]} */ ([]);
  try {
    detectedSubnets = bundle.detectLocalSubnets();
  } catch {
    detectedSubnets = [];
  }
  return { available: true, hostName, detectedSubnets };
}

/** @type {AbortController | null} */
let activeController = null;
let cancelledByUser = false;

/**
 * @param {unknown} input
 * @param {(progress: ScanProgress) => void} [onProgress]
 * @param {{ bundle?: ScannerBundle | null, timeoutMs?: number }} [deps]
 */
async function scan(input, onProgress, deps) {
  const bundle = deps?.bundle === undefined ? loadBundle() : deps.bundle;
  if (!bundle) {
    return { ok: false, message: "The built-in network scanner is not available in this desktop build." };
  }
  const checked = sanitizeScanInput(input);
  if (!checked.ok) return checked;
  if (activeController) {
    return { ok: false, message: "A network scan is already running on this computer." };
  }

  const controller = new AbortController();
  activeController = controller;
  cancelledByUser = false;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deps?.timeoutMs ?? SCAN_TIMEOUT_MS);

  try {
    const result = await bundle.runNetworkScan({
      ...checked.options,
      signal: controller.signal,
      onProgress: (/** @type {ScanProgress} */ progress) => {
        if (!controller.signal.aborted) onProgress?.(progress);
      },
    });
    return {
      ok: true,
      hostName: os.hostname(),
      subnets: result.subnets,
      durationMs: result.durationMs,
      devices: result.devices,
    };
  } catch (error) {
    if (cancelledByUser) {
      return { ok: false, cancelled: true, message: "Network scan cancelled." };
    }
    if (timedOut) {
      return { ok: false, message: "The network scan timed out. Try scanning a smaller subnet." };
    }
    const message = error instanceof Error ? error.message : "Network scan failed.";
    return { ok: false, message };
  } finally {
    clearTimeout(timer);
    if (activeController === controller) {
      activeController = null;
      cancelledByUser = false;
    }
  }
}

/** @returns {{ ok: true, cancelled: boolean }} */
function cancel() {
  if (!activeController) return { ok: true, cancelled: false };
  cancelledByUser = true;
  activeController.abort();
  return { ok: true, cancelled: true };
}

module.exports = { status, scan, cancel, sanitizeScanInput, bundlePath };
