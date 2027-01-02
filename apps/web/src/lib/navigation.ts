import type { CompanyFeature, Permission } from "@itam/shared";
import {
  Bell,
  BadgeCheck,
  Building2,
  CalendarClock,
  Car,
  Clock,
  ClipboardCheck,
  Cpu,
  CreditCard,
  FolderKanban,
  Gauge,
  ToggleRight,
  Sparkles,
  Boxes,
  FileDown,
  FileSignature,
  FileText,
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
  Mail,
  MapPin,
  Palette,
  Plug,
  Radar,
  Receipt,
  ScanLine,
  ScrollText,
  Settings,
  Shield,
  SlidersHorizontal,
  Tags,
  Truck,
  UserCheck,
  Users,
  Warehouse,
  Webhook,
  Workflow,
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
  | "/my-equipment"
  | "/inbox"
  | "/assets"
  | "/components"
  | "/invoices"
  | "/scan"
  | "/categories"
  | "/locations"
  | "/vendors"
  | "/shipments"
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
  | "/audits"
  | "/ai-governance"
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
  | "/admin/automation"
  | "/admin/finance"
  | "/admin/features"
  | "/admin/billing"
  | "/admin/ai"
  | "/admin/api"
  | "/admin/audit"
  | "/admin/branding"
  | "/admin/templates"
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
    description: "Device sources, ticketing, and warranty lookup",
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
    to: "/admin/automation",
    label: "Automation",
    sectionLabel: "Automation",
    description: "No-code trigger, condition, and action rules",
    icon: Workflow,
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
    icon: Webhook,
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
    to: "/admin/templates",
    label: "Templates",
    sectionLabel: "Templates",
    description: "Checkout, check-in, receipt email, and printable form wording",
    icon: Mail,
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

export type AdminHubTab = {
  to: NavPath;
  label: string;
  ssoOnly?: boolean;
};

export type AdminHub = {
  id: string;
  group: "workspace" | "access" | "connections" | "feedback";
  label: string;
  description: string;
  icon: LucideIcon;
  tabs: readonly AdminHubTab[];
};

export const ADMIN_HUB_GROUP_LABELS = {
  workspace: "Workspace",
  access: "Access & security",
  connections: "Connections",
} as const;

export const ADMIN_HUBS: readonly AdminHub[] = [
  {
    id: "general",
    group: "workspace",
    label: "General",
    description: "Company branding, handoff templates, optional modules, and financial defaults.",
    icon: SlidersHorizontal,
    tabs: [
      { to: "/admin/branding", label: "Branding" },
      { to: "/admin/templates", label: "Templates" },
      { to: "/admin/features", label: "Modules" },
      { to: "/admin/finance", label: "Finance" },
    ],
  },
  {
    id: "alerts",
    group: "workspace",
    label: "Alerts & automation",
    description: "Alert rules, webhooks, and no-code IT automation rules.",
    icon: Bell,
    tabs: [
      { to: "/admin/alerts", label: "Alerts" },
      { to: "/admin/automation", label: "Automation" },
    ],
  },
  {
    id: "billing",
    group: "workspace",
    label: "Billing",
    description: "Plan, add-ons, usage, and limits.",
    icon: CreditCard,
    tabs: [{ to: "/admin/billing", label: "Billing" }],
  },
  {
    id: "access",
    group: "access",
    label: "Users & access",
    description: "Company users, Entra SSO sign-in, role mappings, and emergency owner recovery.",
    icon: Users,
    tabs: [
      { to: "/admin/users", label: "Users" },
      { to: "/admin/groups", label: "Group mappings", ssoOnly: true },
      { to: "/admin/entra", label: "Entra SSO", ssoOnly: true },
      { to: "/admin/owner-recovery", label: "Owner recovery" },
    ],
  },
  {
    id: "audit",
    group: "access",
    label: "Audit log",
    description: "Audit log and recovery posture.",
    icon: ScrollText,
    tabs: [{ to: "/admin/audit", label: "Audit log" }],
  },
  {
    id: "integrations",
    group: "connections",
    label: "Integrations",
    description: "Device discovery sources, ticketing, and warranty lookup.",
    icon: Plug,
    tabs: [{ to: "/admin/integrations", label: "Integrations" }],
  },
  {
    id: "developer",
    group: "connections",
    label: "AI & developer",
    description: "GUS, invoice reading, API keys, MCP, webhooks, and SCIM provisioning.",
    icon: Sparkles,
    tabs: [
      { to: "/admin/ai", label: "AI & GUS" },
      { to: "/admin/api", label: "API & webhooks" },
    ],
  },
  {
    id: "feedback",
    group: "feedback",
    label: "Feature requests",
    description: "Ask for features and upvote what other companies asked for.",
    icon: Lightbulb,
    tabs: [{ to: "/admin/feature-requests", label: "Feature requests" }],
  },
];

export type ResolvedAdminHub = Omit<AdminHub, "tabs"> & {
  tabs: AdminHubTab[];
  defaultTo: NavPath;
};

export function adminHubsForSso(ssoAddonEnabled: boolean | undefined): ResolvedAdminHub[] {
  return ADMIN_HUBS.map((hub) => {
    const tabs =
      ssoAddonEnabled === false
        ? hub.tabs.filter((tab) => !tab.ssoOnly)
        : [...hub.tabs];
    return {
      ...hub,
      tabs,
      defaultTo: tabs[0]?.to ?? "/admin/branding",
    };
  });
}

export function adminGroupsForSso(ssoAddonEnabled: boolean | undefined) {
  const hubs = adminHubsForSso(ssoAddonEnabled);
  const keys = ["workspace", "access", "connections"] as const;
  return {
    groups: keys.map((key) => ({
      key,
      label: ADMIN_HUB_GROUP_LABELS[key],
      hubs: hubs.filter((hub) => hub.group === key),
    })),
    footer: hubs.filter((hub) => hub.group === "feedback"),
  };
}

export function adminHubForPath(pathname: string, ssoAddonEnabled: boolean | undefined) {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const hubs = adminHubsForSso(ssoAddonEnabled);
  for (const hub of hubs) {
    const tab = hub.tabs.find((entry) => navPathIsActive(path, entry.to));
    if (tab) {
      return {
        hub,
        activeTab: tab,
        isDetail: path.startsWith(`${tab.to}/`),
      };
    }
  }
  // Fallback when viewing an SSO-only URL directly while SSO is off.
  for (const rawHub of ADMIN_HUBS) {
    const rawTab = rawHub.tabs.find((entry) => navPathIsActive(path, entry.to));
    if (rawTab) {
      const resolved = hubs.find((h) => h.id === rawHub.id) ?? hubs[0];
      return {
        hub: resolved,
        activeTab: rawTab,
        isDetail: path.startsWith(`${rawTab.to}/`),
      };
    }
  }
  return {
    hub: hubs[0],
    activeTab: hubs[0].tabs[0],
    isDetail: false,
  };
}

/**
 * Sections for the admin tab bar / command search. `undefined` means the
 * company is still loading, so nothing is hidden yet; only an explicit `false`
 * hides the SSO-only sections.
 */
export function adminSectionsForSso(ssoAddonEnabled: boolean | undefined) {
  if (ssoAddonEnabled !== false) {
    return ADMIN_SECTIONS;
  }
  return ADMIN_SECTIONS.filter((section) => !isSsoOnlyAdminPath(section.to));
}

export function adminLandingPath(_ssoAddonEnabled?: boolean | undefined): NavPath {
  return "/admin/branding";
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
    to: "/components",
    label: "Components",
    description: "Internal hardware components like RAM, drives, optics, and GPUs",
    icon: Cpu,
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
    icon: FileText,
    permission: "assets.read",
    feature: "contracts",
  },
  {
    to: "/repairs",
    label: "Repairs & RMAs",
    description: "Repairs, hardware RMAs, maintenance, and disposal records",
    icon: Wrench,
    permission: "assets.read",
    feature: "maintenance",
  },
  {
    to: "/vendors",
    label: "Vendors",
    description: "Hardware, software, service, and repair vendors with spend and RMAs",
    icon: Building2,
    anyPermission: ["assets.read", "inventory.read"],
  },
  {
    to: "/shipments",
    label: "Shipments",
    description: "Outbound deployments, vendor RMAs, and inbound return tracking",
    icon: Truck,
    permission: "assets.read",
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
    icon: CalendarClock,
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
    to: "/audits",
    label: "Self-audits",
    description: "Employee equipment check-in and attestation campaigns",
    icon: UserCheck,
    permission: "assets.read",
  },
  {
    to: "/ai-governance",
    label: "AI Governance",
    description: "Shadow AI discovery, OAuth scope risks, and DPA compliance register",
    icon: Sparkles,
    permission: "assets.read",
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
    description: "Support tickets and replacement reviews",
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
    to: "/admin/branding",
    label: "Administration",
    description: "Workspace settings, users, SSO, integrations, AI, and billing",
    icon: Settings,
    permission: "admin.access",
    children: adminChildren,
  },
];

/** Company-wide pages a location-scoped person cannot use (#66). */
const COMPANY_WIDE_PATHS: readonly string[] = ["/reports", "/budgets", "/exports", "/ai-governance"];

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
  "/my-equipment": "overview",
  "/inbox": "overview",
  "/scan": "overview",
  "/assets": "catalog",
  "/components": "catalog",
  "/inventory": "catalog",
  "/invoices": "catalog",
  "/licenses": "catalog",
  "/contracts": "catalog",
  "/repairs": "catalog",
  "/vendors": "catalog",
  "/shipments": "operations",
  "/locations": "catalog",
  "/categories": "catalog",
  "/discovery": "operations",
  "/people": "operations",
  "/receipts": "operations",
  "/lifecycle": "operations",
  "/audits": "operations",
  "/ai-governance": "operations",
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

export type BreadcrumbCrumb = {
  label: string;
  to?: NavPath;
};

const DETAIL_CRUMB_LABELS: Partial<Record<NavPath, string>> = {
  "/assets": "Asset details",
  "/components": "Component details",
  "/inventory": "Item details",
  "/invoices": "Invoice details",
  "/people": "Person details",
  "/projects": "Project details",
  "/licenses": "License details",
  "/contracts": "Contract details",
  "/repairs": "RMA details",
  "/vendors": "Vendor details",
  "/shipments": "Shipment details",
  "/audits": "Campaign details",
  "/lifecycle": "Checklist",
  "/locations": "Location details",
  "/categories": "Category details",
  "/receipts": "Receipt details",
  "/mileage": "Trip details",
  "/vehicles": "Vehicle details",
  "/admin/users": "User details",
};

function detailCrumbLabel(base: NavPath, rest: string): string {
  const segments = rest.split("/").filter(Boolean);
  if (segments.length === 0) return DETAIL_CRUMB_LABELS[base] ?? "Details";
  if (base === "/assets" && segments[0] === "new") return "New asset";
  if (base === "/categories" && segments[0] === "templates") {
    return segments.length > 1 ? "Template details" : "Templates";
  }
  if (base === "/loaners" && segments[0] === "desk") return "Loaner desk";
  if (base === "/inventory" && segments[0] === "forecast") return "Demand forecast";
  if (base === "/reports" && segments[0] === "hygiene") return "Fleet hygiene";
  if (base === "/reports" && segments[0] === "monthly") return "Monthly summary";
  if (base === "/reports" && segments[0] === "posture") return "Endpoint posture";
  if (base === "/repairs" && segments[0] === "rmas") return "RMA details";
  if (base === "/mileage" && segments[0] === "statement") return "Statement";
  if (base === "/receipts" && segments[segments.length - 1] === "sign") return "Sign receipt";
  return DETAIL_CRUMB_LABELS[base] ?? "Details";
}

/**
 * Clean route breadcrumbs for the desktop top bar (after the company root):
 * Section [-> Detail]. Always returns non-empty labels and never a dangling
 * separator.
 */
export function routeBreadcrumbs(
  pathname: string,
  items: readonly NavItem[],
  options?: { adminLanding?: NavPath },
): BreadcrumbCrumb[] {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;

  if (path === "/profile") return [{ label: "Profile" }];
  if (path === "/get-apps") return [{ label: "Get apps" }];
  if (path === "/bug-reports") return [{ label: "Report a bug" }];
  if (path === "/import") return [{ label: "Import" }];

  if (path === "/purchase-orders" || path.startsWith("/purchase-orders/")) {
    const hasInvoices = items.some((item) => item.to === "/invoices");
    const base: BreadcrumbCrumb[] = hasInvoices
      ? [{ label: "Invoices", to: "/invoices" }, { label: "Purchase orders" }]
      : [{ label: "Purchase orders" }];
    if (path.startsWith("/purchase-orders/")) {
      const rest = path.slice("/purchase-orders/".length);
      return [...base, { label: rest === "new" ? "New order" : "Order details" }];
    }
    return base;
  }

  if (path === "/admin" || path.startsWith("/admin/")) {
    const adminItem = items.find((item) => Boolean(item.children));
    const adminTo = adminItem ? (options?.adminLanding ?? adminLandingPath(undefined)) : undefined;
    const section = ADMIN_SECTIONS.find((entry) => navPathIsActive(path, entry.to));
    if (!section) {
      return [{ label: "Administration" }];
    }
    const adminCrumb: BreadcrumbCrumb = adminTo ? { label: "Administration", to: adminTo } : { label: "Administration" };
    if (path.startsWith(`${section.to}/`)) {
      const rest = path.slice(section.to.length + 1);
      return [
        adminCrumb,
        { label: section.sectionLabel, to: section.to },
        { label: detailCrumbLabel(section.to, rest) },
      ];
    }
    return [adminCrumb, { label: section.sectionLabel }];
  }

  for (const item of items) {
    if (item.children) continue;
    if (path === item.to) {
      return [{ label: item.label }];
    }
    if (path.startsWith(`${item.to}/`)) {
      const rest = path.slice(item.to.length + 1);
      return [
        { label: item.label, to: item.to },
        { label: detailCrumbLabel(item.to, rest) },
      ];
    }
  }

  return [];
}

/**
 * Sidebar sections, in order, for the items the person can see. Administration
 * lives in the user menu (below Profile) and Inbox lives in the top bar (bell
 * button), so both stay off the main sidebar by default; pass
 * `{ includeAdmin: true, includeInbox: true }` when indexing pages for global
 * search (⌘K). Empty sections are dropped.
 */
export function navSections(
  visible: readonly NavItem[],
  options?: { includeAdmin?: boolean; includeInbox?: boolean },
): NavSection[] {
  const order: NavSectionKey[] = options?.includeAdmin
    ? ["overview", "catalog", "work", "operations", "admin"]
    : ["overview", "catalog", "work", "operations"];
  const buckets = new Map<NavSectionKey, NavItem[]>(order.map((key) => [key, []]));
  for (const item of visible) {
    if (item.children) {
      if (options?.includeAdmin) {
        buckets.get("admin")!.push(...item.children);
      }
      continue;
    }
    if (item.to === "/inbox" && !options?.includeInbox) {
      continue;
    }
    buckets.get(NAV_SECTION_OF[item.to] ?? "operations")!.push(item);
  }
  return order
    .map((key) => ({ key, label: NAV_SECTION_LABELS[key], items: buckets.get(key)! }))
    .filter((section) => section.items.length > 0);
}
