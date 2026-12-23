import type { CompanyFeature, Permission } from "@itam/shared";
import {
  Bell,
  BadgeCheck,
  Car,
  Clock,
  ClipboardCheck,
  CreditCard,
  FolderKanban,
  Gauge,
  ToggleRight,
  Sparkles,
  Boxes,
  FileDown,
  FileSignature,
  Inbox,
  ChartColumn,
  KeyRound,
  Landmark,
  PiggyBank,
  Lightbulb,
  LockKeyhole,
  LayoutDashboard,
  Laptop,
  LifeBuoy,
  MapPin,
  Palette,
  Plug,
  Radar,
  Receipt,
  ScanLine,
  ScrollText,
  Settings,
  Shield,
  Tags,
  Users,
  Warehouse,
  Wrench,
  type LucideIcon,
} from "lucide-react";

/**
 * Modules on before a company saves its switches: `DEFAULT_FEATURES` in
 * packages/shared/src/projects.ts. Copied because this file is tested with
 * plain Node, which cannot load the shared package at runtime.
 */
export const NAV_DEFAULT_FEATURES: readonly CompanyFeature[] = [
  "inventory",
  "invoices",
  "discovery",
  "support",
  "receipts",
  "reports",
  "exports",
  "imports",
];

export type NavPath =
  | "/dashboard"
  | "/ask"
  | "/my-equipment"
  | "/inbox"
  | "/assets"
  | "/invoices"
  | "/scan"
  | "/categories"
  | "/locations"
  | "/inventory"
  | "/discovery"
  | "/people"
  | "/receipts"
  | "/projects"
  | "/mileage"
  | "/time"
  | "/vehicles"
  | "/licenses"
  | "/contracts"
  | "/lifecycle"
  | "/repairs"
  | "/loaners"
  | "/approvals"
  | "/support"
  | "/reports"
  | "/budgets"
  | "/exports"
  | "/admin/groups"
  | "/admin/users"
  | "/admin/entra"
  | "/admin/integrations"
  | "/admin/alerts"
  | "/admin/finance"
  | "/admin/features"
  | "/admin/billing"
  | "/admin/ai"
  | "/admin/api"
  | "/admin/audit"
  | "/admin/branding"
  | "/admin/owner-recovery"
  | "/admin/feature-requests";

export type NavItem = {
  to: NavPath;
  label: string;
  description: string;
  icon: LucideIcon;
  permission?: Permission;
  anyPermission?: Permission[];
  /** Shown only while this company module is on (#86). */
  feature?: CompanyFeature;
  children?: NavItem[];
};

export const ADMIN_SECTIONS = [
  {
    to: "/admin/users",
    label: "Users",
    sectionLabel: "Users",
    description: "Company people, passwords, and direct roles",
    icon: Users,
  },
  {
    to: "/admin/groups",
    label: "Groups",
    sectionLabel: "Group mappings",
    description: "Entra group to role mappings",
    icon: Shield,
  },
  {
    to: "/admin/entra",
    label: "Entra",
    sectionLabel: "Entra sign-in",
    description: "Microsoft tenant and app credentials",
    icon: KeyRound,
  },
  {
    to: "/admin/integrations",
    label: "Integrations",
    sectionLabel: "Integrations",
    description: "Device sources and Freshdesk",
    icon: Plug,
  },
  {
    to: "/admin/alerts",
    label: "Alerts",
    sectionLabel: "Alerts",
    description: "Alert rules and Teams webhook",
    icon: Bell,
  },
  {
    to: "/admin/features",
    label: "Features",
    sectionLabel: "Features",
    description: "Turn optional modules on or off: projects, mileage, time, vehicles",
    icon: ToggleRight,
  },
  {
    to: "/admin/billing",
    label: "Billing",
    sectionLabel: "Billing",
    description: "Plan, add-ons, usage, and limits",
    icon: CreditCard,
  },
  {
    to: "/admin/finance",
    label: "Finance",
    sectionLabel: "Finance",
    description: "Depreciation life and fiscal year",
    icon: Landmark,
  },
  {
    to: "/admin/ai",
    label: "AI",
    sectionLabel: "AI",
    description: "GUS, invoice reading and provider key",
    icon: Sparkles,
  },
  {
    to: "/admin/api",
    label: "API and webhooks",
    sectionLabel: "API and webhooks",
    description: "API keys and outbound webhooks",
    icon: Plug,
  },
  {
    to: "/admin/audit",
    label: "Audit",
    sectionLabel: "Audit",
    description: "Audit log and recovery posture",
    icon: ScrollText,
  },
  {
    to: "/admin/branding",
    label: "Branding",
    sectionLabel: "Branding",
    description: "Name, logo, and colors for this company",
    icon: Palette,
  },
  {
    to: "/admin/owner-recovery",
    label: "Owner recovery",
    sectionLabel: "Owner recovery",
    description: "Email and verification-app sign-in for the company owner",
    icon: LockKeyhole,
  },
  {
    to: "/admin/feature-requests",
    label: "Feature requests",
    sectionLabel: "Feature requests",
    description: "Ask for features and upvote what other companies asked for",
    icon: Lightbulb,
  },
] as const satisfies ReadonlyArray<{
  to: NavPath;
  label: string;
  sectionLabel: string;
  description: string;
  icon: LucideIcon;
}>;

/** Admin sections that only make sense with the Entra SSO add-on. */
export const SSO_ONLY_ADMIN_PATHS: readonly NavPath[] = ["/admin/groups", "/admin/entra"];

export function isSsoOnlyAdminPath(to: string): boolean {
  return (SSO_ONLY_ADMIN_PATHS as readonly string[]).includes(to);
}

/**
 * Sections for the admin tab bar. `undefined` means the company is still
 * loading, so nothing is hidden yet; only an explicit `false` hides the
 * SSO-only sections.
 */
export function adminSectionsForSso(ssoAddonEnabled: boolean | undefined) {
  if (ssoAddonEnabled !== false) {
    return ADMIN_SECTIONS;
  }
  return ADMIN_SECTIONS.filter((section) => !isSsoOnlyAdminPath(section.to));
}

export function adminLandingPath(ssoAddonEnabled: boolean | undefined): NavPath {
  return ssoAddonEnabled === false ? "/admin/users" : "/admin/groups";
}

function adminChildrenFor(ssoAddonEnabled: boolean | undefined): NavItem[] {
  return adminSectionsForSso(ssoAddonEnabled).map((section) => ({
    to: section.to,
    label: section.label,
    description: section.description,
    icon: section.icon,
  }));
}

const adminChildren: NavItem[] = adminChildrenFor(true);

export const NAV_ITEMS: NavItem[] = [
  {
    to: "/dashboard",
    label: "Dashboard",
    description: "Tasks, access, and integration health",
    icon: LayoutDashboard,
  },
  {
    to: "/ask",
    label: "GUS",
    description: "Chat with GUS about equipment, projects, stock, and licenses",
    icon: Sparkles,
    anyPermission: ["assets.read", "inventory.read", "projects.read"],
  },
  {
    to: "/my-equipment",
    label: "My equipment",
    description: "Assets, stock, loaners, handoffs, and hardware requests",
    icon: Laptop,
  },
  {
    to: "/inbox",
    label: "Inbox",
    description: "Alerts, sync failures, and integration warnings for you",
    icon: Inbox,
    permission: "notifications.read",
  },
  {
    to: "/scan",
    label: "Scan",
    description: "Look up an asset tag, stock SKU, or location label with the camera",
    icon: ScanLine,
    anyPermission: ["assets.read", "inventory.read"],
  },
  {
    to: "/assets",
    label: "Assets",
    description: "Tagged devices and assignment history",
    icon: Boxes,
    permission: "assets.read",
  },
  {
    to: "/invoices",
    label: "Invoices",
    description: "Purchase invoices linked to assets and stock",
    icon: Receipt,
    anyPermission: ["assets.read", "inventory.read"],
    feature: "invoices",
  },
  {
    to: "/licenses",
    label: "Licenses",
    description: "Software licenses, SaaS seats, and renewals",
    icon: KeyRound,
    permission: "assets.read",
    feature: "licenses",
  },
  {
    to: "/contracts",
    label: "Contracts",
    description: "Support, maintenance, lease and warranty contracts",
    icon: FileSignature,
    permission: "assets.read",
    feature: "contracts",
  },
  {
    to: "/repairs",
    label: "Repairs",
    description: "Repairs, maintenance, and disposal records",
    icon: Wrench,
    permission: "assets.read",
    feature: "maintenance",
  },
  {
    to: "/categories",
    label: "Categories",
    description: "Asset and stock categories and custom fields",
    icon: Tags,
    anyPermission: ["assets.read", "inventory.read"],
  },
  {
    to: "/locations",
    label: "Locations",
    description: "Offices, rooms, shelves, and bins",
    icon: MapPin,
    anyPermission: ["assets.read", "inventory.read"],
  },
  {
    to: "/inventory",
    label: "Inventory",
    description: "Quantity-based supplies and counts",
    icon: Warehouse,
    permission: "inventory.read",
    feature: "inventory",
  },
  {
    to: "/discovery",
    label: "Discovery",
    description: "Approve devices from Intune, Datto, Jamf, Kandji and Google",
    icon: Radar,
    permission: "discovery.read",
    feature: "discovery",
  },
  {
    to: "/people",
    label: "People",
    description: "Entra directory and custody",
    icon: Users,
    permission: "people.read",
  },
  {
    to: "/loaners",
    label: "Loaners",
    description: "Reserve, check out, and check in loaner devices",
    icon: Laptop,
    feature: "loaners",
  },
  {
    to: "/lifecycle",
    label: "Onboarding",
    description: "Onboarding and offboarding checklists",
    icon: ClipboardCheck,
    permission: "people.read",
    feature: "lifecycle",
  },
  {
    to: "/receipts",
    label: "Receipts",
    description: "Signed receipts for equipment and stock handed to staff",
    icon: FileSignature,
    permission: "acknowledgments.respond",
    feature: "receipts",
  },
  {
    to: "/projects",
    label: "Projects",
    description: "IT projects with tasks, linked records, and costs",
    icon: FolderKanban,
    permission: "projects.read",
    feature: "projects",
  },
  {
    to: "/mileage",
    label: "Mileage",
    description: "Trips driven for work and reimbursement",
    icon: Gauge,
    feature: "mileage",
  },
  {
    to: "/time",
    label: "Time",
    description: "Hours logged on projects",
    icon: Clock,
    feature: "timeLog",
  },
  {
    to: "/vehicles",
    label: "Vehicles",
    description: "Vehicles, odometers, and service",
    icon: Car,
    feature: "vehicles",
  },
  {
    to: "/approvals",
    label: "Approvals",
    description: "Approve hardware requests, trips, and time",
    icon: BadgeCheck,
    anyPermission: ["assets.assign", "timesheets.approve"],
  },
  {
    to: "/support",
    label: "Support",
    description: "Freshdesk tickets and replacement reviews",
    icon: LifeBuoy,
    permission: "support.read",
    feature: "support",
  },
  {
    to: "/reports",
    label: "Reports",
    description: "Saved views and exports",
    icon: ChartColumn,
    permission: "reports.read",
    feature: "reports",
  },
  {
    to: "/budgets",
    label: "Budgets",
    description: "Cost center budgets against asset spend",
    icon: PiggyBank,
    permission: "reports.read",
    feature: "reports",
  },
  {
    to: "/exports",
    label: "Exports",
    description: "CSV downloads of assets, stock, tickets, locations, and categories",
    icon: FileDown,
    anyPermission: ["assets.read", "inventory.read", "support.read"],
    feature: "exports",
  },
  {
    to: "/admin/groups",
    label: "Administration",
    description: "Sign-in, groups, integrations, and branding",
    icon: Settings,
    permission: "admin.access",
    children: adminChildren,
  },
];

/** Company-wide pages a location-scoped person cannot use (#66). */
const COMPANY_WIDE_PATHS: readonly string[] = ["/reports", "/budgets", "/exports"];

/**
 * Sidebar items visible for the given permissions, SSO add-on state, and
 * company modules. `features` undefined (still loading) uses the defaults:
 * core modules on, opt-in modules off.
 */
export function visibleNavItems(
  permissions: readonly Permission[],
  ssoAddonEnabled: boolean | undefined,
  locationScoped = false,
  features: readonly CompanyFeature[] = NAV_DEFAULT_FEATURES,
): NavItem[] {
  return NAV_ITEMS.filter((item) => {
    if (locationScoped && COMPANY_WIDE_PATHS.includes(item.to)) return false;
    if (item.feature && !features.includes(item.feature)) return false;
    if (item.anyPermission) {
      return item.anyPermission.some((permission) => permissions.includes(permission));
    }
    return !item.permission || permissions.includes(item.permission);
  }).map((item) =>
    item.children ? { ...item, children: adminChildrenFor(ssoAddonEnabled) } : item,
  );
}

function navPathIsActive(pathname: string, to: string) {
  return pathname === to || pathname.startsWith(`${to}/`);
}

/**
 * Label for the page the person is on, shown in the phone-width top bar
 * where the sidebar is hidden. Admin pages use the section name
 * ("Alerts"), detail pages use their parent ("Assets").
 */
export function activeNavLabel(pathname: string, items: readonly NavItem[]): string | null {
  for (const item of items) {
    const child = item.children?.find((entry) => navPathIsActive(pathname, entry.to));
    if (child) {
      return child.label;
    }
    if (navPathIsActive(pathname, item.to)) {
      return item.label;
    }
  }
  if (navPathIsActive(pathname, "/admin")) {
    return "Administration";
  }
  return null;
}

/**
 * Where the phone top bar's back button goes on a detail page (an asset, a
 * stock item, a person, an invoice, New asset): the list it belongs to. Null
 * on the list pages themselves, admin sections, and pages outside the nav,
 * which show the menu button instead. An installed app has no browser back
 * button, so this is the way out of a page opened from a scan or a link.
 */
export function mobileBackTarget(pathname: string, items: readonly NavItem[]): NavPath | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  for (const item of items) {
    const child = item.children?.find((entry) => navPathIsActive(path, entry.to));
    if (child) {
      // An admin section is a top page; a record under it (a user) goes back to the section.
      return path.startsWith(`${child.to}/`) ? child.to : null;
    }
    if (path.startsWith(`${item.to}/`)) {
      return item.to;
    }
  }
  return null;
}

/** Phone bottom bar: at most this many destinations before "More". */
export const MOBILE_TAB_LIMIT = 4;

/**
 * Destinations for the phone tab bar, in order: Dashboard, Assets, Scan, then
 * the first of Inventory / Discovery / People / Support the person can open.
 * Everything else (and Administration) stays behind "More", which opens the
 * full sidebar. Only items already in `visible` are used, so permissions are
 * exactly the sidebar's.
 */
export function mobileTabItems(visible: readonly NavItem[]): NavItem[] {
  const byPath = new Map(visible.map((item) => [item.to, item]));
  const picks: NavItem[] = [];
  for (const path of ["/dashboard", "/assets", "/scan"] as const) {
    const item = byPath.get(path);
    if (item) picks.push(item);
  }
  for (const path of ["/inventory", "/discovery", "/people", "/support", "/reports"] as const) {
    if (picks.length >= MOBILE_TAB_LIMIT) break;
    const item = byPath.get(path);
    if (item) picks.push(item);
  }
  return picks.slice(0, MOBILE_TAB_LIMIT);
}

export type NavSectionKey = "overview" | "catalog" | "work" | "operations" | "admin";
export type NavSection = { key: NavSectionKey; label: string; items: NavItem[] };

const NAV_SECTION_OF: Partial<Record<NavPath, NavSectionKey>> = {
  "/dashboard": "overview",
  "/ask": "overview",
  "/my-equipment": "overview",
  "/inbox": "overview",
  "/scan": "overview",
  "/assets": "catalog",
  "/inventory": "catalog",
  "/invoices": "catalog",
  "/licenses": "catalog",
  "/contracts": "catalog",
  "/repairs": "catalog",
  "/locations": "catalog",
  "/categories": "catalog",
  "/discovery": "operations",
  "/people": "operations",
  "/receipts": "operations",
  "/lifecycle": "operations",
  "/loaners": "operations",
  "/projects": "work",
  "/mileage": "work",
  "/time": "work",
  "/vehicles": "work",
  "/approvals": "work",
  "/support": "operations",
  "/reports": "operations",
  "/budgets": "operations",
};

const NAV_SECTION_LABELS: Record<NavSectionKey, string> = {
  overview: "Overview",
  catalog: "Catalog",
  work: "Projects & field",
  operations: "Operations",
  admin: "Administration",
};

/**
 * Sidebar sections, in order, for the items the person can see. The
 * Administration item becomes its own section of admin pages. Empty
 * sections are dropped.
 */
export function navSections(visible: readonly NavItem[]): NavSection[] {
  const order: NavSectionKey[] = ["overview", "catalog", "work", "operations", "admin"];
  const buckets = new Map<NavSectionKey, NavItem[]>(order.map((key) => [key, []]));
  for (const item of visible) {
    if (item.children) {
      buckets.get("admin")!.push(...item.children);
      continue;
    }
    buckets.get(NAV_SECTION_OF[item.to] ?? "operations")!.push(item);
  }
  return order
    .map((key) => ({ key, label: NAV_SECTION_LABELS[key], items: buckets.get(key)! }))
    .filter((section) => section.items.length > 0);
}
