import type { NotificationSeverity, OutboundChannel } from "./model";
import type { Permission } from "./roles";

/**
 * Six families cover the product areas in §2. The source PDF omits the
 * detailed report catalog (§3–§9), so these names are the provisional set.
 */
export const REPORT_FAMILIES = [
  "assets",
  "custody",
  "stock",
  "discovery",
  "reliability",
  "financial",
] as const;
export type ReportFamily = (typeof REPORT_FAMILIES)[number];

export const REPORT_FAMILY_LABELS: Record<ReportFamily, string> = {
  assets: "Asset inventory",
  custody: "Custody and acknowledgments",
  stock: "Stock balances",
  discovery: "Discovery queue",
  reliability: "Reliability reviews",
  financial: "Financial forecast",
};

export const DASHBOARD_CARDS = [
  "tasks",
  "upcoming_handoffs",
  "asset_kpis",
  "alerts",
  "reliability",
  "integrations",
  "financial",
] as const;
export type DashboardCard = (typeof DASHBOARD_CARDS)[number];

export const DASHBOARD_CARD_LABELS: Record<DashboardCard, string> = {
  tasks: "Tasks",
  upcoming_handoffs: "Upcoming handoffs",
  asset_kpis: "Asset KPIs",
  alerts: "Alerts",
  reliability: "Reliability",
  integrations: "Integration health",
  financial: "Financial snapshot",
};

export const ALERT_RULE_KEYS = [
  "warranty_expiring",
  "reliability_review",
  "acknowledgment_reminder",
  "discovery_backlog",
  "source_absent",
  "integration_failed",
  "low_stock",
  "renewals_due",
  "loans_overdue",
  "audit_overdue",
  "maintenance_due",
  "os_eol_approaching",
] as const;
export type AlertRuleKey = (typeof ALERT_RULE_KEYS)[number];

export type AlertRuleDefault = {
  key: AlertRuleKey;
  label: string;
  description: string;
  severity: NotificationSeverity;
  email: boolean;
  teams: boolean;
  slack: boolean;
  push: boolean;
};

export const ALERT_RULE_DEFAULTS: readonly AlertRuleDefault[] = [
  {
    key: "warranty_expiring",
    label: "Warranty expiring",
    description: "Daily summary when active assets have a warranty ending within 30 days.",
    severity: "info",
    email: true,
    teams: false,
    slack: false,
    push: false,
  },
  {
    key: "reliability_review",
    label: "Reliability review",
    description: "Daily urgent summary while five-in-90 reviews are still open.",
    severity: "urgent",
    email: true,
    teams: true,
    slack: true,
    push: true,
  },
  {
    key: "acknowledgment_reminder",
    label: "Acknowledgment reminder",
    description: "Urgent reminder to the assignee at 24 hours and again at 72 hours.",
    severity: "urgent",
    email: true,
    teams: false,
    slack: false,
    push: true,
  },
  {
    key: "discovery_backlog",
    label: "Discovery backlog",
    description: "Daily summary when devices are waiting for a person to approve them.",
    severity: "info",
    email: true,
    teams: false,
    slack: false,
    push: false,
  },
  {
    key: "source_absent",
    label: "Source absence",
    description: "Daily urgent summary when a linked source is missing and the asset is still active.",
    severity: "urgent",
    email: true,
    teams: false,
    slack: false,
    push: true,
  },
  {
    key: "integration_failed",
    label: "Integration failure",
    description: "One alert per failed device discovery or ticketing sync run.",
    severity: "urgent",
    email: true,
    teams: true,
    slack: true,
    push: false,
  },
  {
    key: "low_stock",
    label: "Low stock",
    description: "Daily summary when stock items are out or at or below their reorder point.",
    severity: "info",
    email: true,
    teams: false,
    slack: false,
    push: false,
  },
  {
    key: "renewals_due",
    label: "Renewals due",
    description: "Weekly summary of contracts that need a decision and licenses that renew within 30 days.",
    severity: "info",
    email: true,
    teams: false,
    slack: false,
    push: false,
  },
  {
    key: "loans_overdue",
    label: "Loans overdue",
    description: "Daily summary of loaner devices that were due back and are still checked out.",
    severity: "info",
    email: true,
    teams: false,
    slack: false,
    push: false,
  },
  {
    key: "audit_overdue",
    label: "Self-audits overdue",
    description: "Daily summary when an open employee self-audit campaign has passed its due date with pending responses.",
    severity: "info",
    email: true,
    teams: false,
    slack: false,
    push: false,
  },
  {
    key: "maintenance_due",
    label: "Preventive maintenance due",
    description: "Daily summary when preventive maintenance schedules are overdue or approaching their due date.",
    severity: "info",
    email: true,
    teams: false,
    slack: false,
    push: false,
  },
  {
    key: "os_eol_approaching",
    label: "OS end-of-life risk",
    description: "Weekly summary when active endpoints run an end-of-life operating system or one approaching EOL.",
    severity: "info",
    email: true,
    teams: false,
    slack: false,
    push: false,
  },
];

/**
 * Default straight-line life. Residual value is zero. A company, and each
 * category, can set its own (#70, `fiscal.ts`).
 */
export const DEPRECIATION_USEFUL_LIFE_MONTHS = 36;
export const WARRANTY_ALERT_DAYS = 30;
export const FORECAST_HORIZON_MONTHS = 12;
export const ACK_REMINDER_HOURS = [24, 72] as const;

/** 20:00 inclusive through 06:59 UTC. 07:00 is outside quiet hours. */
export const QUIET_HOUR_START_UTC = 20;
export const QUIET_HOUR_END_UTC = 7;

/** Operator target until Convex backup settings are confirmed. */
export const RECOVERY_RPO_HOURS = 24;
export const RECOVERY_RTO_HOURS = 8;

export const EXPORT_CAP = 200;
export const DASHBOARD_SCAN_CAP = 500;
export const ALERT_LIST_CAP = 20;
export const DAY_MS = 86_400_000;

export function isReportFamily(value: string): value is ReportFamily {
  return (REPORT_FAMILIES as readonly string[]).includes(value);
}

export function isAlertRuleKey(value: string): value is AlertRuleKey {
  return (ALERT_RULE_KEYS as readonly string[]).includes(value);
}

export function isDashboardCard(value: string): value is DashboardCard {
  return (DASHBOARD_CARDS as readonly string[]).includes(value);
}

export function alertRuleDefault(key: AlertRuleKey) {
  const found = ALERT_RULE_DEFAULTS.find((rule) => rule.key === key);
  if (!found) {
    throw new Error("Alert rule was not found.");
  }
  return found;
}

/**
 * Who receives each company alert rule. Acknowledgment reminders go to the
 * assignee instead, and nobody can mute them (they enforce custody policy).
 */
export const ALERT_RULE_AUDIENCE: Partial<Record<AlertRuleKey, Permission>> = {
  warranty_expiring: "reports.read",
  reliability_review: "support.read",
  discovery_backlog: "discovery.read",
  source_absent: "discovery.read",
  integration_failed: "admin.access",
  low_stock: "inventory.read",
  renewals_due: "assets.write",
  loans_overdue: "assets.assign",
  audit_overdue: "assets.write",
  maintenance_due: "assets.write",
  os_eol_approaching: "assets.read",
};

/** Rules a person can mute for themselves. */
export function canMuteAlertRule(key: string): key is AlertRuleKey {
  return isAlertRuleKey(key) && key !== "acknowledgment_reminder";
}

/** A person's own alert settings. No saved row means these defaults. */
export type NotificationPreferences = {
  /** The morning email that rolls up informational alerts held overnight. */
  digest: boolean;
  /** Email and push for company alert rules. */
  email: boolean;
  push: boolean;
  mutedRules: AlertRuleKey[];
};

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  digest: true,
  email: true,
  push: true,
  mutedRules: [],
};

export function channelsForRule(rule: { email: boolean; teams: boolean; slack?: boolean; push: boolean }) {
  const channels: OutboundChannel[] = [];
  if (rule.email) {
    channels.push("email");
  }
  if (rule.teams) {
    channels.push("teams");
  }
  if (rule.slack) {
    channels.push("slack");
  }
  if (rule.push) {
    channels.push("push");
  }
  return channels;
}

/**
 * Default window is 20:00 inclusive through 06:59 UTC. 07:00 is outside it.
 * Equal start and end means quiet hours are off.
 */
export function isQuietHours(
  nowMs: number,
  startUtc = QUIET_HOUR_START_UTC,
  endUtc = QUIET_HOUR_END_UTC,
) {
  if (startUtc === endUtc) {
    return false;
  }
  const hour = new Date(nowMs).getUTCHours();
  if (startUtc < endUtc) {
    return hour >= startUtc && hour < endUtc;
  }
  return hour >= startUtc || hour < endUtc;
}

export function utcDateKey(nowMs: number) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function elapsedMonths(fromMs: number, toMs: number) {
  if (toMs <= fromMs) {
    return 0;
  }
  const start = new Date(fromMs);
  const end = new Date(toMs);
  let months =
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + (end.getUTCMonth() - start.getUTCMonth());
  if (end.getUTCDate() < start.getUTCDate()) {
    months -= 1;
  }
  return Math.max(0, months);
}

export function addUtcMonths(ms: number, months: number) {
  const date = new Date(ms);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date.getTime();
}

/** Integer minor units. Null when the cost is not a non-negative integer. */
export function bookValueMinor(
  costMinor: number,
  purchaseDate: number,
  asOf: number,
  lifeMonths: number = DEPRECIATION_USEFUL_LIFE_MONTHS,
) {
  if (!Number.isInteger(costMinor) || costMinor < 0) {
    return null;
  }
  const life = Number.isInteger(lifeMonths) && lifeMonths >= 1 ? lifeMonths : DEPRECIATION_USEFUL_LIFE_MONTHS;
  const elapsed = Math.min(life, elapsedMonths(purchaseDate, asOf));
  const depreciated = Math.floor((costMinor * elapsed) / life);
  return costMinor - depreciated;
}

export function formatMinor(amount: number, currency: string) {
  const sign = amount < 0 ? "-" : "";
  const abs = Math.abs(amount);
  const major = Math.floor(abs / 100);
  const minor = String(abs % 100).padStart(2, "0");
  return `${sign}${currency} ${major}.${minor}`;
}

export function warrantyIsExpiring(expiresAt: number, asOf: number, withinDays: number) {
  return expiresAt >= asOf && expiresAt <= asOf + withinDays * DAY_MS;
}

export function isoDate(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function summarizeLabels(labels: string[], limit = 10) {
  const shown = labels.slice(0, limit);
  const extra = labels.length - shown.length;
  const text = shown.join(", ");
  return extra > 0 ? `${text} (+${extra} more)` : text;
}
