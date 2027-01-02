/**
 * Projects, mileage, time, and vehicles (#86–#96). Every module here is
 * opt-in per company: an admin turns it on in Administration → Features.
 * The server rejects a module's functions while it is off; the data stays.
 */

/* --------------------------------- features --------------------------------- */

export const COMPANY_FEATURES = [
  "inventory",
  "invoices",
  "discovery",
  "support",
  "receipts",
  "reports",
  "exports",
  "imports",
  "projects",
  "projectTasks",
  "projectCosts",
  "mileage",
  "timeLog",
  "approvals",
  "vehicles",
  "licenses",
  "contracts",
  "lifecycle",
  "maintenance",
  "loaners",
  "api",
  "scim",
] as const;
export type CompanyFeature = (typeof COMPANY_FEATURES)[number];

export const COMPANY_FEATURE_DETAILS: Record<
  CompanyFeature,
  {
    label: string;
    description: string;
    requires: readonly CompanyFeature[];
    requiresAny?: readonly CompanyFeature[];
    /** Modules Nidus had before switches existed start on, so nothing disappears. */
    defaultOn?: boolean;
    group: "core" | "work";
  }
> = {
  inventory: {
    label: "Inventory",
    description: "Quantity stock: receive, issue, transfer, counts, reorder points. Off removes every stock permission.",
    requires: [],
    defaultOn: true,
    group: "core",
  },
  invoices: {
    label: "Invoices",
    description: "Purchase invoices linked to assets and stock, including reading invoices with AI.",
    requires: [],
    defaultOn: true,
    group: "core",
  },
  discovery: {
    label: "Discovery",
    description: "Device discovery, the approval queue and optional Entra SaaS discovery. Off removes the discovery permissions.",
    requires: [],
    defaultOn: true,
    group: "core",
  },
  support: {
    label: "Support tickets",
    description: "Support tickets and replacement reviews across Freshdesk, HaloPSA, ConnectWise, Autotask, Zendesk, and Jira Service Management. Off removes the support permissions.",
    requires: [],
    defaultOn: true,
    group: "core",
  },
  receipts: {
    label: "Staff receipts",
    description: "Signed receipts for equipment and stock handed to staff.",
    requires: [],
    defaultOn: true,
    group: "core",
  },
  reports: {
    label: "Reports and budgets",
    description: "Reports, cost center budgets, and the month-end report. Off removes the View reports permission.",
    requires: [],
    defaultOn: true,
    group: "core",
  },
  exports: {
    label: "Exports",
    description: "CSV, Excel and PDF downloads, and scheduled reports.",
    requires: [],
    defaultOn: true,
    group: "core",
  },
  imports: {
    label: "CSV import",
    description: "Bulk import of assets and stock from CSV.",
    requires: [],
    defaultOn: true,
    group: "core",
  },
  projects: {
    label: "Projects",
    description: "IT projects such as refreshes, office moves and site rollouts, with owners, dates, locations, and linked assets, stock, invoices and tickets.",
    requires: [],
    group: "work",
  },
  projectTasks: {
    label: "Project tasks",
    description: "A checklist inside each project, with assignees and due dates, and a My tasks list.",
    requires: ["projects"],
    group: "work",
  },
  projectCosts: {
    label: "Project costs and budgets",
    description: "A budget on each project and a cost roll-up from invoices, assets, stock, mileage and time.",
    requires: ["projects"],
    group: "work",
  },
  mileage: {
    label: "Mileage tracking",
    description: "A trip log with distance, rate history and reimbursement, plus toll and parking receipts.",
    requires: [],
    group: "work",
  },
  timeLog: {
    label: "Time log",
    description: "Hours spent on projects, with an optional hourly cost for labor.",
    requires: [],
    group: "work",
  },
  approvals: {
    label: "Mileage and time approvals",
    description: "Trips and time are submitted and approved before they count. Off means they count when saved.",
    requires: [],
    requiresAny: ["mileage", "timeLog"],
    group: "work",
  },
  vehicles: {
    label: "Vehicles",
    description: "Company and personal vehicles for trips, with odometer readings and service reminders.",
    requires: ["mileage"],
    group: "work",
  },
  licenses: {
    label: "Software licenses",
    description: "Software licenses and SaaS subscriptions: seat counts, renewals, cost, and who holds each seat.",
    requires: [],
    group: "core",
  },
  contracts: {
    label: "Contracts",
    description: "Support, maintenance, lease and extended warranty contracts, the assets they cover, and renewal alerts.",
    requires: [],
    group: "core",
  },
  maintenance: {
    label: "Repairs, RMAs and disposal",
    description: "Repair history, vendor RMA tracking with return shipments and replacement serials, and disposal records with wipe certificates.",
    requires: [],
    group: "core",
  },
  api: {
    label: "Public API and webhooks",
    description: "Read-only REST API with per-company keys, and signed webhooks when assets, stock, licenses and more change.",
    requires: [],
    group: "core",
  },
  scim: {
    label: "SCIM provisioning",
    description: "Let your identity provider (Okta, Entra ID, OneLogin) create, update and remove directory people through SCIM 2.0.",
    requires: [],
    group: "core",
  },
  loaners: {
    label: "Loaners and reservations",
    description: "A pool of loaner devices people can reserve, checked out and back in at the IT desk or on a shared iPad.",
    requires: [],
    group: "core",
  },
  lifecycle: {
    label: "Onboarding and offboarding",
    description: "Checklists for people joining and leaving, started by directory sync, with asset return and license clean-up built in.",
    requires: [],
    group: "core",
  },
};

/** Modules that are on when a company has never saved its switches. */
export const DEFAULT_FEATURES: readonly CompanyFeature[] = COMPANY_FEATURES.filter(
  (feature) => COMPANY_FEATURE_DETAILS[feature].defaultOn === true,
);

export function isCompanyFeature(value: string): value is CompanyFeature {
  return (COMPANY_FEATURES as readonly string[]).includes(value);
}

/**
 * The features that are actually on. Stored as `enabled` (opt-in modules
 * switched on) and `disabled` (default-on modules switched off), so a module
 * added later starts at its own default. A feature whose parent is off
 * counts as off, so turning Projects off hides tasks and costs too.
 */
export function effectiveFeatures(
  enabled: readonly string[] | null | undefined,
  disabled: readonly string[] | null | undefined = [],
): CompanyFeature[] {
  const off = new Set(disabled ?? []);
  const raw = new Set<CompanyFeature>([
    ...(enabled ?? []).filter(isCompanyFeature),
    ...DEFAULT_FEATURES.filter((feature) => !off.has(feature)),
  ]);
  return COMPANY_FEATURES.filter((feature) => {
    if (!raw.has(feature)) return false;
    const details = COMPANY_FEATURE_DETAILS[feature];
    if (!details.requires.every((parent) => raw.has(parent))) return false;
    if (details.requiresAny && !details.requiresAny.some((parent) => raw.has(parent))) return false;
    return true;
  });
}

/**
 * Permissions a module carries. While the module is off these are removed
 * from everyone in the company, so every existing check closes it.
 */
export const FEATURE_PERMISSIONS: Partial<Record<CompanyFeature, readonly string[]>> = {
  inventory: ["inventory.read", "inventory.write"],
  discovery: ["discovery.read", "discovery.approve"],
  support: ["support.read", "support.write"],
  reports: ["reports.read"],
  projects: ["projects.read", "projects.write"],
  approvals: [],
};

/** Permissions with every module that is off taken away. */
export function permissionsForFeatures<P extends string>(permissions: readonly P[], features: readonly CompanyFeature[]): P[] {
  const removed = new Set<string>();
  for (const [feature, carried] of Object.entries(FEATURE_PERMISSIONS) as Array<[CompanyFeature, readonly string[]]>) {
    if (!features.includes(feature)) for (const permission of carried) removed.add(permission);
  }
  if (!features.includes("mileage") && !features.includes("timeLog")) removed.add("timesheets.approve");
  return permissions.filter((permission) => !removed.has(permission));
}

/* --------------------------------- projects --------------------------------- */

export const PROJECT_STATUSES = ["planned", "active", "on_hold", "done", "cancelled"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planned: "Planned",
  active: "Active",
  on_hold: "On hold",
  done: "Done",
  cancelled: "Cancelled",
};

/** Open projects are the ones still being worked. */
export function projectIsOpen(status: ProjectStatus) {
  return status === "planned" || status === "active" || status === "on_hold";
}

export const PROJECT_LINK_KINDS = ["asset", "invoice", "ticket"] as const;
export type ProjectLinkKind = (typeof PROJECT_LINK_KINDS)[number];

export const PROJECT_ASSET_ROLES = ["deployed", "replaced", "loaned", "other"] as const;
export type ProjectAssetRole = (typeof PROJECT_ASSET_ROLES)[number];
export const PROJECT_ASSET_ROLE_LABELS: Record<ProjectAssetRole, string> = {
  deployed: "Deployed",
  replaced: "Replaced",
  loaned: "Loaned",
  other: "Other",
};

export const PROJECT_NAME_MAX = 120;
export const PROJECT_CODE_MAX = 32;
export const PROJECT_DESCRIPTION_MAX = 2000;
export const PROJECT_MEMBERS_MAX = 50;
export const PROJECT_LOCATIONS_MAX = 25;
export const PROJECT_TASKS_MAX = 300;
export const TASK_TITLE_MAX = 200;
export const NOTES_MAX = 1000;

/** Uppercase letters, digits and dashes, e.g. "REFRESH-2026". */
export function normalizeProjectCode(value: string) {
  return value.trim().toUpperCase().replace(/\s+/g, "-");
}

export function projectCodeError(code: string) {
  if (!code) return null;
  if (code.length > PROJECT_CODE_MAX) return `A project code is at most ${PROJECT_CODE_MAX} characters.`;
  if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(code)) return "A project code uses letters, digits, dots, dashes and underscores.";
  return null;
}

/* ---------------------------------- dates ----------------------------------- */

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar day, `YYYY-MM-DD`, with no time zone. */
export function isDay(value: string) {
  const match = DAY_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The `YYYY-MM` month a day falls in. */
export function dayPeriod(day: string) {
  return day.slice(0, 7);
}

/** First and last day of a `YYYY-MM` month, inclusive. */
export function periodDays(period: string): { from: string; to: string } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${period}-01`, to: `${period}-${String(last).padStart(2, "0")}` };
}

/* --------------------------------- distance --------------------------------- */

export const DISTANCE_UNITS = ["mi", "km"] as const;
export type DistanceUnit = (typeof DISTANCE_UNITS)[number];
export const DISTANCE_UNIT_LABELS: Record<DistanceUnit, { short: string; plural: string; singular: string }> = {
  mi: { short: "mi", plural: "miles", singular: "mile" },
  km: { short: "km", plural: "kilometers", singular: "kilometer" },
};
export const DEFAULT_DISTANCE_UNIT: DistanceUnit = "mi";

const KM_PER_MILE = 1.609344;

/** Round to one decimal place, the precision trips are kept in. */
export function roundDistance(value: number) {
  return Math.round(value * 10) / 10;
}

export function convertDistance(value: number, from: DistanceUnit, to: DistanceUnit) {
  if (from === to) return value;
  return from === "mi" ? value * KM_PER_MILE : value / KM_PER_MILE;
}

/** Most one trip may cover, in either unit. */
export const TRIP_MAX_DISTANCE = 5000;

/** "Office → Branch → Client → Office": a trip's places in order, skipping blanks. */
export function tripRoute(from: string | null | undefined, stops: readonly { name: string }[] | null | undefined, to: string | null | undefined) {
  return [from, ...(stops ?? []).map((stop) => stop.name), to].filter((place): place is string => Boolean(place && place.trim())).join(" → ");
}

/** Most stops between a trip's start and end. */
export const TRIP_STOPS_MAX = 10;

/**
 * The distance a trip counts: odometer end minus start when both are given;
 * otherwise the sum of the leg distances when a trip with stops gives one per
 * leg (start → each stop → end); otherwise the typed distance. Doubled for a
 * round trip (back the same way). Returns an error message when the input
 * does not make a trip.
 */
export function tripDistance(input: {
  distance?: number | null;
  odometerStart?: number | null;
  odometerEnd?: number | null;
  /** One distance per leg, in order; only without odometer readings. */
  legs?: readonly (number | null | undefined)[] | null;
  roundTrip: boolean;
}): { ok: true; oneWay: number; total: number } | { ok: false; error: string } {
  const start = input.odometerStart ?? null;
  const end = input.odometerEnd ?? null;
  let oneWay: number;
  if (start !== null || end !== null) {
    if (start === null || end === null) return { ok: false, error: "Enter both odometer readings, or neither." };
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < 0) {
      return { ok: false, error: "Odometer readings must be positive numbers." };
    }
    if (end <= start) return { ok: false, error: "The ending odometer must be higher than the starting one." };
    oneWay = end - start;
  } else if (input.legs && input.legs.length > 0) {
    let sum = 0;
    for (const leg of input.legs) {
      if (leg === null || leg === undefined || !Number.isFinite(leg) || leg <= 0) {
        return { ok: false, error: "Enter a distance for every leg of the trip." };
      }
      sum += leg;
    }
    oneWay = sum;
  } else {
    const typed = input.distance ?? null;
    if (typed === null || !Number.isFinite(typed) || typed <= 0) {
      return { ok: false, error: "Enter the distance or both odometer readings." };
    }
    oneWay = typed;
  }
  oneWay = roundDistance(oneWay);
  const total = roundDistance(input.roundTrip ? oneWay * 2 : oneWay);
  if (oneWay <= 0) return { ok: false, error: "The distance must be more than zero." };
  if (total > TRIP_MAX_DISTANCE) return { ok: false, error: `A trip can be at most ${TRIP_MAX_DISTANCE} in distance.` };
  return { ok: true, oneWay, total };
}

/* ---------------------------------- money ----------------------------------- */

/**
 * A mileage rate is minor units per distance unit and may have a fraction
 * (72.5 cents a mile is 72.5). Kept to three decimals.
 */
export function mileageRateError(rateMinor: number) {
  if (!Number.isFinite(rateMinor) || rateMinor <= 0) return "The rate must be more than zero.";
  if (rateMinor > 100_000) return "That rate is too high.";
  if (Math.round(rateMinor * 1000) !== rateMinor * 1000) return "Use at most three decimals of a cent.";
  return null;
}

/** Distance times rate, rounded to whole minor units. */
export function reimbursementMinor(distance: number, rateMinor: number) {
  return Math.round(roundDistance(distance) * rateMinor);
}

/** "0.725" for 72.5 minor units per unit. */
export function formatRate(rateMinor: number, currency: string, unit: DistanceUnit) {
  const major = (rateMinor / 100).toFixed(3).replace(/0$/, "");
  return `${currency} ${major}/${DISTANCE_UNIT_LABELS[unit].short}`;
}

/** "1.234" major units → minor units with up to three decimals. Null when it does not read. */
export function parseRateMajor(value: string): number | null {
  const text = value.trim();
  if (!/^\d+(\.\d{1,5})?$/.test(text)) return null;
  const minor = Math.round(Number(text) * 100 * 1000) / 1000;
  return Number.isFinite(minor) ? minor : null;
}

export type MileageRate = { unit: DistanceUnit; currency: string; rateMinor: number; effectiveFrom: string };

/** The rate in force on a day for a unit: the latest one effective on or before it. */
export function rateOn<T extends MileageRate>(rates: readonly T[], unit: DistanceUnit, day: string): T | null {
  let best: T | null = null;
  for (const rate of rates) {
    if (rate.unit !== unit || rate.effectiveFrom > day) continue;
    if (!best || rate.effectiveFrom > best.effectiveFrom) best = rate;
  }
  return best;
}

/* ------------------------------- entry status ------------------------------- */

/** Mileage trips and time entries share one approval flow (#91). */
export const ENTRY_STATUSES = ["draft", "submitted", "approved", "rejected", "paid"] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

export const ENTRY_STATUS_LABELS: Record<EntryStatus, string> = {
  draft: "Draft",
  submitted: "Submitted",
  approved: "Approved",
  rejected: "Rejected",
  paid: "Paid",
};

/** The owner may still edit or delete the entry. */
export function entryIsEditable(status: EntryStatus) {
  return status === "draft" || status === "rejected";
}

/** The entry counts toward reimbursement and project cost. */
export function entryCounts(status: EntryStatus) {
  return status === "approved" || status === "paid";
}

/* ----------------------------------- time ----------------------------------- */

/** Most minutes one time entry may hold: a full day. */
export const TIME_ENTRY_MAX_MINUTES = 24 * 60;

/** "1:30", "1.5", "90m", "2h" → minutes. Null when it does not read. */
export function parseDuration(value: string): number | null {
  const text = value.trim().toLowerCase();
  if (!text) return null;
  let minutes: number | null = null;
  let match = /^(\d{1,2}):([0-5]\d)$/.exec(text);
  if (match) minutes = Number(match[1]) * 60 + Number(match[2]);
  match = minutes === null ? /^(\d+(?:\.\d+)?)\s*h?$/.exec(text) : null;
  if (match) minutes = Math.round(Number(match[1]) * 60);
  match = minutes === null ? /^(\d+)\s*m(?:in)?$/.exec(text) : null;
  if (match) minutes = Number(match[1]);
  match = minutes === null ? /^(\d+)\s*h\s*(\d+)\s*m?$/.exec(text) : null;
  if (match) minutes = Number(match[1]) * 60 + Number(match[2]);
  if (minutes === null || minutes <= 0 || minutes > TIME_ENTRY_MAX_MINUTES) return null;
  return minutes;
}

/** 90 → "1:30". */
export function formatMinutes(minutes: number) {
  const sign = minutes < 0 ? "-" : "";
  const abs = Math.abs(Math.round(minutes));
  return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")}`;
}

/** Hourly rate times minutes, rounded to whole minor units. */
export function laborCostMinor(minutes: number, hourlyRateMinor: number) {
  return Math.round((minutes * hourlyRateMinor) / 60);
}

/* --------------------------------- vehicles --------------------------------- */

export const VEHICLE_OWNERSHIP = ["company", "personal"] as const;
export type VehicleOwnership = (typeof VEHICLE_OWNERSHIP)[number];

/**
 * Whether a vehicle is due for service: by distance since the last service
 * reading, or by months since the last service day. Unset intervals never fire.
 */
export function vehicleServiceDue(
  vehicle: {
    odometer?: number | null;
    serviceIntervalDistance?: number | null;
    serviceIntervalMonths?: number | null;
    lastServiceOdometer?: number | null;
    lastServiceDay?: string | null;
  },
  today: string,
): { due: boolean; reason: string | null } {
  if (vehicle.serviceIntervalDistance && vehicle.odometer != null) {
    const since = vehicle.odometer - (vehicle.lastServiceOdometer ?? 0);
    if (since >= vehicle.serviceIntervalDistance) {
      return { due: true, reason: `${roundDistance(since)} since the last service` };
    }
  }
  if (vehicle.serviceIntervalMonths && vehicle.lastServiceDay && isDay(vehicle.lastServiceDay)) {
    const [year, month, day] = vehicle.lastServiceDay.split("-").map(Number);
    const due = new Date(Date.UTC(year, month - 1 + vehicle.serviceIntervalMonths, day)).toISOString().slice(0, 10);
    if (due <= today) return { due: true, reason: `Service was due on ${due}` };
  }
  return { due: false, reason: null };
}

/* ---------------------------------- costs ----------------------------------- */

export const PROJECT_COST_SOURCES = ["invoices", "assets", "stock", "mileage", "expenses", "labor"] as const;
export type ProjectCostSource = (typeof PROJECT_COST_SOURCES)[number];
export const PROJECT_COST_SOURCE_LABELS: Record<ProjectCostSource, string> = {
  invoices: "Linked invoices",
  assets: "Linked assets",
  stock: "Stock issued",
  mileage: "Mileage",
  expenses: "Tolls and parking",
  labor: "Labor",
};

export type CostLine = { source: ProjectCostSource; currency: string; amountMinor: number; count: number; missing: number };

/** Sum cost lines into one total per currency, largest first. */
export function costTotals(lines: readonly CostLine[]) {
  const totals = new Map<string, number>();
  for (const line of lines) totals.set(line.currency, (totals.get(line.currency) ?? 0) + line.amountMinor);
  return [...totals.entries()]
    .map(([currency, amountMinor]) => ({ currency, amountMinor }))
    .sort((left, right) => right.amountMinor - left.amountMinor || left.currency.localeCompare(right.currency));
}
