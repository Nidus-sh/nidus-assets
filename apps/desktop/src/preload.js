// @ts-check
// What the web app may ask the desktop app for (`window.nidusDesktop`, typed in
// apps/web/src/lib/desktop.ts). The page stays sandboxed with no Node access;
// each call goes over IPC, and the main process checks it came from a Nidus page.
const { contextBridge, ipcRenderer } = require("electron");

/** @param {string} channel @param {(value: any) => void} listener */
function subscribe(channel, listener) {
  /** @param {unknown} _event @param {any} value */
  const handler = (_event, value) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const isWindowsStore =
  Boolean(/** @type {{ windowsStore?: boolean }} */ (process).windowsStore) ||
  process.argv.includes("--nidus-windows-store") ||
  (process.platform === "win32" && /[\\/]WindowsApps[\\/]/i.test(String(process.execPath ?? "")));

/** @type {Record<string, unknown>} */
const bridge = {
  platform: process.platform,
  arch: process.arch,
  version: (process.argv.find((arg) => arg.startsWith("--nidus-version=")) ?? "").split("=")[1] || null,
  windowsStore: isWindowsStore,
  /** @param {"light" | "dark"} mode */
  setTheme: (mode) => ipcRenderer.send("theme:set", mode),
  /** @param {number} count */
  setBadge: (count) => ipcRenderer.send("badge:set", count),
  /** @param {{ title: string, body: string, path: string }} notice */
  notify: (notice) => ipcRenderer.send("notify", notice),
  networkScanner: {
    status: () => ipcRenderer.invoke("network-scan:status"),
    /** @param {unknown} input */
    scan: (input) => ipcRenderer.invoke("network-scan:run", input),
    cancel: () => ipcRenderer.invoke("network-scan:cancel"),
    /** @param {(progress: { stage: string, message: string, found?: number }) => void} listener */
    onProgress: (listener) => subscribe("network-scan:progress", listener),
  },
};

// Microsoft Store handles updates automatically; never expose the self-updater bridge in Store builds.
if (!isWindowsStore) {
  bridge.updates = {
    /** @param {unknown} release */
    install: (release) => ipcRenderer.invoke("updates:install", release),
    /** @param {(fraction: number) => void} listener */
    onProgress: (listener) => subscribe("updates:progress", listener),
  };
}

if (process.platform === "darwin") {
  bridge.invoiceReader = {
    status: () => ipcRenderer.invoke("invoice:status"),
    /** @param {unknown} input */
    read: (input) => ipcRenderer.invoke("invoice:read", input),
    /** @param {(line: string) => void} listener */
    onProgress: (listener) => subscribe("invoice:progress", listener),
  };
}

/** True only on Nidus or local development hosts (never on third-party SSO identity provider pages). */
function isNidusContext() {
  if (typeof window === "undefined" || window !== window.top) return false;
  const { protocol, hostname } = window.location;
  if (protocol !== "https:" && protocol !== "http:") return false;
  if (hostname === "nidus.sh" || hostname.endsWith(".nidus.sh")) return protocol === "https:";
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".workers.dev")
  );
}

if (isNidusContext()) {
  contextBridge.exposeInMainWorld("nidusDesktop", bridge);
}
