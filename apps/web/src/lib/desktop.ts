/**
 * The desktop app (apps/desktop, Electron) exposes `window.nidusDesktop` from
 * its preload. Pages use it for what a browser can't do: read an invoice with
 * Apple Intelligence on a Mac, and install the app's own updates. In a
 * browser it is absent and every caller falls back to the web behavior.
 */

export type DeviceInvoiceRead = {
  vendor: string | null;
  invoiceNumber: string | null;
  purchaseOrderNumber?: string | null;
  invoiceDate: string | null;
  currency: string | null;
  total: number | null;
  lines: {
    description: string;
    kind: "asset" | "stock" | "other";
    quantity: number;
    unitPrice: number | null;
    lineTotal: number | null;
    manufacturer: string | null;
    model: string | null;
    partNumber: string | null;
    serialNumbers: string[];
    categoryName: string | null;
  }[];
};

export type DesktopNetworkScanProgress = {
  stage: "init" | "arp_mdns" | "snmp" | "rdns" | "done" | string;
  message: string;
  found?: number;
};

export type DesktopScannedDevice = {
  name?: string;
  hostname?: string;
  ipAddress: string;
  macAddress?: string;
  serial?: string;
  manufacturer?: string;
  model?: string;
  operatingSystem?: string;
  deviceType: string;
  discoveryMethods: string[];
  locationHint?: string;
  mdnsServices?: string[];
};

export type DesktopNetworkScanOptions = {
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
};

export type DesktopNetworkScanResult =
  | {
      ok: true;
      hostName: string;
      subnets: string[];
      durationMs: number;
      devices: DesktopScannedDevice[];
    }
  | {
      ok: false;
      cancelled?: boolean;
      message: string;
    };

export type DesktopBridge = {
  platform: string;
  arch?: string;
  version: string | null;
  /** True when running from the Microsoft Store (updates are managed by the Store). */
  windowsStore?: boolean;
  /** Mac only: Apple Intelligence on this computer. */
  invoiceReader?: {
    status(): Promise<{ available: boolean; reason?: string }>;
    read(input: {
      url: string;
      contentType: string;
      assetCategories: string[];
      stockCategories: string[];
    }): Promise<{ ok: true; read: DeviceInvoiceRead } | { ok: false; message: string }>;
    onProgress(listener: (line: string) => void): () => void;
  };
  /** Built-in LAN scanner (ARP, mDNS, SNMP, rDNS) on Mac, Windows, and Linux. */
  networkScanner?: {
    status(): Promise<{ available: boolean; hostName: string; detectedSubnets: string[]; reason?: string }>;
    scan(options?: DesktopNetworkScanOptions): Promise<DesktopNetworkScanResult>;
    cancel(): Promise<{ ok: boolean; cancelled: boolean }>;
    onProgress(listener: (progress: DesktopNetworkScanProgress) => void): () => void;
  };
  /** The page's light or dark, so the window chrome (title strip, caption buttons, scrollbars) matches. */
  setTheme?(mode: "light" | "dark"): void;
  /** Dock (Mac) and launcher (Linux) badge: unread alerts. */
  setBadge?(count: number): void;
  /** A native notification; clicking it opens `path` in the app. */
  notify?(notice: { title: string; body: string; path: string }): void;
  updates?: {
    install(release: { url: string; fileName: string; sha256: string; size: number }): Promise<{ ok: boolean; message?: string }>;
    onProgress(listener: (fraction: number) => void): () => void;
  };
};

/** `readBy` for a read made on the device, the same as the iOS app's. */
export const DEVICE_READ_BY = "apple:on-device";

export function desktop(): DesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { nidusDesktop?: DesktopBridge }).nidusDesktop;
  return bridge && typeof bridge.platform === "string" ? bridge : null;
}

/** The download platform for the desktop app's OS. */
export function desktopPlatform(platform: string): "mac" | "windows" | "linux" | null {
  if (platform === "darwin") return "mac";
  if (platform === "win32") return "windows";
  if (platform === "linux") return "linux";
  return null;
}

/** The download architecture for the desktop app's CPU. */
export function desktopArch(arch: string | undefined): "x64" | "arm64" | undefined {
  if (arch === "arm64") return "arm64";
  if (arch === "x64") return "x64";
  return undefined;
}

/** Whether the desktop app should check for and prompt in-app self-updates (never on Microsoft Store builds). */
export function canPromptDesktopUpdate(bridge: DesktopBridge | null): boolean {
  return Boolean(bridge && !bridge.windowsStore && bridge.updates && desktopPlatform(bridge.platform));
}

/** Whether `candidate` (1.14.2) is newer than `current`; missing parts count as 0. */
export function isNewerVersion(candidate: string, current: string | null): boolean {
  if (!current) return false;
  const parts = (value: string) => value.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const a = parts(candidate);
  const b = parts(current);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/** The `data-desktop` value on <html>: set before first paint by `desktopInitScript`. */
export type DesktopChromeKind = "mac" | "windows" | "linux";

/**
 * The desktop app's OS from a user agent, or null outside it. The Electron app
 * adds `NidusDesktop/<version>` to its user agent (apps/desktop/src/main.js),
 * so the server render already knows it is in the app and draws the desktop
 * layout on the first paint, with no switch after hydration.
 */
export function desktopKindFromUserAgent(userAgent: string | null | undefined): DesktopChromeKind | null {
  if (!userAgent || !/\bNidusDesktop\//.test(userAgent)) return null;
  if (/Macintosh|Mac OS X/.test(userAgent)) return "mac";
  if (/Windows/.test(userAgent)) return "windows";
  return "linux";
}

/**
 * Inline <head> script: marks <html> with the desktop OS so the title bar
 * space and window styling apply on the first paint (see app.css), and tells
 * the app whenever the page switches between light and dark.
 */
export function desktopInitScript() {
  return `(function(){try{var d=window.nidusDesktop;if(!d||!d.platform)return;var h=document.documentElement;h.setAttribute("data-desktop",d.platform==="darwin"?"mac":d.platform==="win32"?"windows":"linux");if(d.setTheme){var last;var sync=function(){var m=h.classList.contains("dark")?"dark":"light";if(m!==last){last=m;d.setTheme(m);}};sync();new MutationObserver(sync).observe(h,{attributes:true,attributeFilter:["class"]});}}catch(e){}})();`;
}
