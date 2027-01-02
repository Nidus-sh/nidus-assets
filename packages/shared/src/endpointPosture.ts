/**
 * Endpoint Security Posture, Installed Software SAM & OS End-of-Life Engine (Wave 3A).
 *
 * Pure deterministic matching and aggregation shared across Convex, Web, and Mobile.
 */

export const ENCRYPTION_STATES = ["encrypted", "not_encrypted", "unknown"] as const;
export type EncryptionState = (typeof ENCRYPTION_STATES)[number];

export const ENCRYPTION_STATE_LABELS: Record<EncryptionState, string> = {
  encrypted: "Encrypted",
  not_encrypted: "Not encrypted",
  unknown: "Unknown",
};

export const COMPLIANCE_STATES = ["compliant", "noncompliant", "in_grace_period", "unknown"] as const;
export type ComplianceState = (typeof COMPLIANCE_STATES)[number];

export const COMPLIANCE_STATE_LABELS: Record<ComplianceState, string> = {
  compliant: "Compliant",
  noncompliant: "Non-compliant",
  in_grace_period: "In grace period",
  unknown: "Unknown",
};

export const OS_EOL_STATUSES = ["supported", "approaching_eol", "eol", "unknown"] as const;
export type OsEolStatus = (typeof OS_EOL_STATUSES)[number];

export const OS_EOL_STATUS_LABELS: Record<OsEolStatus, string> = {
  supported: "Supported",
  approaching_eol: "Approaching EOL",
  eol: "End of life",
  unknown: "Unknown",
};

export const OS_EOL_APPROACHING_DAYS = 180;
export const STALE_CHECKIN_DAYS = 30;
export const INSTALLED_SOFTWARE_MAX_PER_ASSET = 300;

export type OsLifecycleRule = {
  product: string;
  cycle: string;
  eolDay: string | null; // YYYY-MM-DD or null if no announced EOL yet
  latest?: string;
  lts?: boolean;
};

/** Built-in baseline OS lifecycle dates (augmented by daily endoflife.date sync). */
export const OS_EOL_CATALOG: readonly OsLifecycleRule[] = [
  // Windows client
  { product: "windows", cycle: "10-21h2", eolDay: "2024-06-11" },
  { product: "windows", cycle: "10-22h2", eolDay: "2025-10-14" },
  { product: "windows", cycle: "10", eolDay: "2025-10-14" },
  { product: "windows", cycle: "11-21h2", eolDay: "2024-10-08" },
  { product: "windows", cycle: "11-22h2", eolDay: "2025-10-14" },
  { product: "windows", cycle: "11-23h2", eolDay: "2026-11-10" },
  { product: "windows", cycle: "11-24h2", eolDay: "2027-10-12" },
  { product: "windows", cycle: "11-25h2", eolDay: "2028-10-10" },
  { product: "windows", cycle: "11", eolDay: "2027-10-12" },
  // Windows Server
  { product: "windows-server", cycle: "2012", eolDay: "2023-10-10" },
  { product: "windows-server", cycle: "2016", eolDay: "2027-01-12" },
  { product: "windows-server", cycle: "2019", eolDay: "2029-01-09" },
  { product: "windows-server", cycle: "2022", eolDay: "2031-10-14" },
  { product: "windows-server", cycle: "2025", eolDay: "2034-10-10" },
  // macOS
  { product: "macos", cycle: "12", eolDay: "2024-09-16" },
  { product: "macos", cycle: "13", eolDay: "2025-09-15" },
  { product: "macos", cycle: "14", eolDay: "2026-09-15" },
  { product: "macos", cycle: "15", eolDay: "2027-09-15" },
  { product: "macos", cycle: "26", eolDay: "2028-09-15" },
  // iOS / iPadOS
  { product: "ios", cycle: "15", eolDay: "2024-09-16" },
  { product: "ios", cycle: "16", eolDay: "2025-09-15" },
  { product: "ios", cycle: "17", eolDay: "2026-09-15" },
  { product: "ios", cycle: "18", eolDay: "2027-09-15" },
  { product: "ios", cycle: "26", eolDay: "2028-09-15" },
  // Ubuntu LTS
  { product: "ubuntu", cycle: "18.04", eolDay: "2023-05-31", lts: true },
  { product: "ubuntu", cycle: "20.04", eolDay: "2025-05-31", lts: true },
  { product: "ubuntu", cycle: "22.04", eolDay: "2027-04-01", lts: true },
  { product: "ubuntu", cycle: "24.04", eolDay: "2029-05-31", lts: true },
  { product: "ubuntu", cycle: "26.04", eolDay: "2031-05-31", lts: true },
  // RHEL
  { product: "rhel", cycle: "7", eolDay: "2024-06-30" },
  { product: "rhel", cycle: "8", eolDay: "2029-05-31" },
  { product: "rhel", cycle: "9", eolDay: "2032-05-31" },
  // Debian
  { product: "debian", cycle: "10", eolDay: "2024-06-30" },
  { product: "debian", cycle: "11", eolDay: "2026-08-31" },
  { product: "debian", cycle: "12", eolDay: "2028-06-30" },
  { product: "debian", cycle: "13", eolDay: "2030-06-30" },
];

export type OsLifecycleMatch = {
  product: string | null;
  cycle: string | null;
  eolDay: string | null;
  status: OsEolStatus;
  daysRemaining: number | null;
};

function parseProductCycle(rawOs: string): { product: string; cycles: string[] } | null {
  const s = rawOs.trim().toLowerCase();
  if (!s) return null;

  // Windows Server
  const winSrv = /windows\s+server\s+(20\d{2})/.exec(s);
  if (winSrv) return { product: "windows-server", cycles: [winSrv[1]!] };

  // Windows build numbers first (Intune reports Windows 11 as "Windows 10.0.22631" / "10.0.26100")
  const winBuild = /10\.0\.(\d{5})/.exec(s);
  if (winBuild) {
    const build = Number(winBuild[1]);
    if (build >= 26200) return { product: "windows", cycles: ["11-25h2", "11"] };
    if (build >= 26100) return { product: "windows", cycles: ["11-24h2", "11"] };
    if (build >= 22631) return { product: "windows", cycles: ["11-23h2", "11"] };
    if (build >= 22621) return { product: "windows", cycles: ["11-22h2", "11"] };
    if (build >= 22000) return { product: "windows", cycles: ["11-21h2", "11"] };
    if (build >= 19045) return { product: "windows", cycles: ["10-22h2", "10"] };
    return { product: "windows", cycles: ["10-21h2", "10"] };
  }

  // Windows 10 / 11 feature versions
  const winClient = /windows\s+(10|11)(?:\D+(\d{2}h[12]))?/.exec(s);
  if (winClient) {
    const major = winClient[1]!;
    const feature = winClient[2];
    return { product: "windows", cycles: feature ? [`${major}-${feature}`, major] : [major] };
  }

  // macOS
  const mac = /(?:macos|mac\s*os\s*x?)\s*(\d{2})/.exec(s);
  if (mac) return { product: "macos", cycles: [mac[1]!] };
  if (s.includes("sonoma")) return { product: "macos", cycles: ["14"] };
  if (s.includes("sequoia")) return { product: "macos", cycles: ["15"] };
  if (s.includes("ventura")) return { product: "macos", cycles: ["13"] };
  if (s.includes("monterey")) return { product: "macos", cycles: ["12"] };
  if (s.includes("tahoe")) return { product: "macos", cycles: ["26"] };

  // iOS / iPadOS
  const ios = /(?:ios|ipados)\s*(\d{2})/.exec(s);
  if (ios) return { product: "ios", cycles: [ios[1]!] };

  // Ubuntu
  const ubuntu = /ubuntu\s*(\d{2}\.\d{2})/.exec(s);
  if (ubuntu) return { product: "ubuntu", cycles: [ubuntu[1]!] };

  // RHEL / Red Hat
  const rhel = /(?:rhel|red\s*hat[^0-9]*)(\d+)/.exec(s);
  if (rhel) return { product: "rhel", cycles: [rhel[1]!] };

  // Debian
  const debian = /debian\s*(\d+)/.exec(s);
  if (debian) return { product: "debian", cycles: [debian[1]!] };

  return null;
}

/** Matches an OS string against cached + built-in lifecycle rules and classifies EOL risk. */
export function matchOsLifecycle(
  osString: string | null | undefined,
  customRules: readonly OsLifecycleRule[] = [],
  todayDay = new Date().toISOString().slice(0, 10),
): OsLifecycleMatch {
  if (!osString?.trim()) {
    return { product: null, cycle: null, eolDay: null, status: "unknown", daysRemaining: null };
  }
  const parsed = parseProductCycle(osString);
  if (!parsed) {
    return { product: null, cycle: null, eolDay: null, status: "unknown", daysRemaining: null };
  }

  // Prefer dynamic cache rules over static baseline
  const lookup = new Map<string, OsLifecycleRule>();
  for (const r of OS_EOL_CATALOG) lookup.set(`${r.product}:${r.cycle.toLowerCase()}`, r);
  for (const r of customRules) lookup.set(`${r.product.toLowerCase()}:${r.cycle.toLowerCase()}`, r);

  let matched: OsLifecycleRule | undefined;
  for (const cycle of parsed.cycles) {
    matched = lookup.get(`${parsed.product}:${cycle.toLowerCase()}`);
    if (matched) break;
  }
  if (!matched) {
    return { product: parsed.product, cycle: parsed.cycles[0] ?? null, eolDay: null, status: "unknown", daysRemaining: null };
  }
  if (!matched.eolDay) {
    return { product: matched.product, cycle: matched.cycle, eolDay: null, status: "supported", daysRemaining: null };
  }

  const eolMs = Date.parse(`${matched.eolDay}T00:00:00Z`);
  const todayMs = Date.parse(`${todayDay}T00:00:00Z`);
  const daysRemaining = Math.round((eolMs - todayMs) / 86_400_000);
  const status: OsEolStatus =
    daysRemaining < 0
      ? "eol"
      : daysRemaining <= OS_EOL_APPROACHING_DAYS
        ? "approaching_eol"
        : "supported";

  return {
    product: matched.product,
    cycle: matched.cycle,
    eolDay: matched.eolDay,
    status,
    daysRemaining,
  };
}

/** Normalizes a desktop software title for deterministic license matching. */
export function normalizeSoftwareName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\.app$/i, "")
    .replace(
      /\b(inc|llc|ltd|corp|corporation|software|app|desktop|client|pro|professional|enterprise|edition|ultimate|standard|business|community)\b/g,
      " ",
    )
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchSoftwareLicense<T extends { id: string; name: string }>(
  softwareName: string,
  licenses: readonly T[],
): T | null {
  const key = normalizeSoftwareName(softwareName);
  if (!key || key.length < 2) return null;
  const keyTokens = new Set(key.split(" ").filter((t) => t.length >= 3));
  for (const lic of licenses) {
    const licKey = normalizeSoftwareName(lic.name);
    if (!licKey) continue;
    if (licKey === key || (licKey.length >= 4 && key.includes(licKey)) || (key.length >= 4 && licKey.includes(key))) {
      return lic;
    }
    const licTokens = licKey.split(" ").filter((t) => t.length >= 3);
    const shared = licTokens.filter((t) => keyTokens.has(t));
    if (shared.length >= 2) {
      return lic;
    }
  }
  return null;
}

export type PostureSummary = {
  total: number;
  encrypted: number;
  unencrypted: number;
  compliant: number;
  noncompliant: number;
  eolCount: number;
  approachingEolCount: number;
  staleCheckinCount: number;
};

export function summarizeEndpointPosture(
  rows: ReadonlyArray<{
    encryptionState: EncryptionState;
    complianceState: ComplianceState;
    eolStatus: OsEolStatus;
    lastCheckInAt: number | null;
  }>,
  nowMs: number,
): PostureSummary {
  const staleCutoff = nowMs - STALE_CHECKIN_DAYS * 86_400_000;
  let encrypted = 0;
  let unencrypted = 0;
  let compliant = 0;
  let noncompliant = 0;
  let eolCount = 0;
  let approachingEolCount = 0;
  let staleCheckinCount = 0;

  for (const r of rows) {
    if (r.encryptionState === "encrypted") encrypted += 1;
    else if (r.encryptionState === "not_encrypted") unencrypted += 1;
    if (r.complianceState === "compliant") compliant += 1;
    else if (r.complianceState === "noncompliant") noncompliant += 1;
    if (r.eolStatus === "eol") eolCount += 1;
    else if (r.eolStatus === "approaching_eol") approachingEolCount += 1;
    if (r.lastCheckInAt !== null && r.lastCheckInAt < staleCutoff) staleCheckinCount += 1;
  }

  return {
    total: rows.length,
    encrypted,
    unencrypted,
    compliant,
    noncompliant,
    eolCount,
    approachingEolCount,
    staleCheckinCount,
  };
}
