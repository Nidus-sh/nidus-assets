/**
 * Lightweight doc URLs, app-path mapping, and SEO metadata — kept separate from
 * the full guide prose in `docs.ts` so app and marketing bundles never pull in
 * the 62 KB `DOC_PAGES` content array.
 */

export type DocPageMeta = {
  slug: string;
  title: string;
  summary: string;
};

export function docPath(slug?: string): string {
  return slug ? `/doc/${slug}` : "/doc";
}

/** App pages and the guide page that explains them. The longest matching prefix wins, whatever the order. */
export const APP_PATH_DOCS: readonly [string, string][] = [
  ["/admin/billing", "billing"],
  ["/admin/automation", "alerts"],
  ["/admin", "admin"],
  ["/assets", "assets"],
  ["/components", "assets"],
  ["/shipments", "assets"],
  ["/inventory/forecast", "inventory"],
  ["/inventory", "inventory"],
  ["/audits", "counts"],
  ["/ai-governance", "discovery"],
  ["/reports/posture", "reports"],
  ["/reports/hygiene", "reports"],
  ["/scan", "scanning-labels"],
  ["/locations", "locations-categories"],
  ["/categories", "locations-categories"],
  ["/vendors", "vendors"],
  ["/people", "people"],
  ["/receipts", "receipts"],
  ["/discovery", "discovery"],
  ["/support", "support"],
  ["/invoices", "invoices"],
  ["/purchase-orders", "invoices"],
  ["/licenses", "licenses"],
  ["/contracts", "contracts"],
  ["/lifecycle", "onboarding"],
  ["/repairs", "repairs-disposal"],
  ["/loaners", "loaners"],
  ["/admin/api", "api"],
  ["/import", "import-export"],
  ["/exports", "import-export"],
  ["/reports", "reports"],
  ["/budgets", "reports"],
  ["/inbox", "alerts"],
  ["/projects", "projects"],
  ["/mileage", "mileage-time"],
  ["/time", "mileage-time"],
  ["/vehicles", "mileage-time"],
  ["/approvals", "mileage-time"],
  ["/profile", "account"],
  ["/bug-reports", "account"],
  ["/dashboard", "getting-started"],
];

/** The guide page for an app path ("/assets/abc" → "assets"), or undefined for the guide's home. */
export function docSlugForAppPath(pathname: string): string | undefined {
  let match: readonly [string, string] | undefined;
  for (const entry of APP_PATH_DOCS) {
    const [prefix] = entry;
    const hit = pathname === prefix || pathname.startsWith(`${prefix}/`) || pathname.startsWith(`${prefix}_`);
    if (hit && (!match || prefix.length > match[0].length)) match = entry;
  }
  return match?.[1];
}

/**
 * Where "Help & docs" points. The guide lives on the apex only, so a company
 * or platform host links there by absolute URL; any other host stays relative.
 */
export function docsHref(
  location: { protocol: string; port: string },
  hostKind: string,
  apexDomain: string,
  slug?: string,
): string {
  const path = docPath(slug);
  if (hostKind !== "company" && hostKind !== "platform") {
    return path;
  }
  const port = location.port ? `:${location.port}` : "";
  return `${location.protocol}//${apexDomain}${port}${path}`;
}

/**
 * Minimal page metadata for sitemaps, breadcrumbs, and SEO heads without
 * importing the full guide prose. Verified against `DOC_PAGES` in `docs.test.ts`.
 */
export const DOC_PAGE_META: readonly DocPageMeta[] = [
  {
    slug: "getting-started",
    title: "Getting started",
    summary:
      "Sign in to your company's Nidus address, find your way around the dashboard, sidebar, and search, and learn what each part of the app is for.",
  },
  {
    slug: "account",
    title: "Your account",
    summary:
      "Change your name and password, turn on two-step verification, add passkeys, pick your own colors and theme, report a bug, and sign out of Nidus on every device.",
  },
  {
    slug: "roles",
    title: "Roles and permissions",
    summary:
      "What each Nidus role can do, how location scope limits someone to their own sites, and why parts of the menu can differ from one person to the next.",
  },
  {
    slug: "apps",
    title: "Phone, tablet, and desktop",
    summary:
      "Use Nidus on any device: install the web app, get the phone and tablet app for iPhone, iPad, and Android, or install the desktop app for Mac, Windows, and Linux.",
  },
  {
    slug: "assets",
    title: "Assets",
    summary:
      "Add tagged devices with serials, costs, and custom fields, mark leased gear, change a tag without breaking old labels, add photos, move assets, and archive them.",
  },
  {
    slug: "custody",
    title: "Assigning and returning",
    summary:
      "Hand an asset to someone, collect their signed acknowledgment, assign to directory people who have no account, and return devices to stock when they come back.",
  },
  {
    slug: "receipts",
    title: "Staff receipts",
    summary:
      "Have someone sign for the equipment and stock they hold, in person on your device or from an emailed link. They get a signed PDF; you keep a tamper-evident record.",
  },
  {
    slug: "inventory",
    title: "Inventory",
    summary:
      "Track quantity stock by SKU and location: receive, issue, and transfer units, set reorder points and unit costs, and get a daily low-stock summary.",
  },
  {
    slug: "scanning-labels",
    title: "Scanning and labels",
    summary:
      "Scan asset tags, SKUs, and location labels with a camera or handheld scanner, and print QR labels on DYMO LabelWriter stock from the browser or DYMO Connect.",
  },
  {
    slug: "counts",
    title: "Counts and discrepancies",
    summary:
      "Count a shelf or a room by scanning, even with no signal, then review expected against counted, and approve stock adjustments or dismiss differences.",
  },
  {
    slug: "locations-categories",
    title: "Locations and categories",
    summary:
      "Build your location tree of sites, rooms, shelves, and bins, and set up asset and stock categories with their own custom fields and depreciation life.",
  },
  {
    slug: "vendors",
    title: "Vendors",
    summary:
      "Keep manufacturers, resellers, software providers, repair depots, and recyclers in one directory with contacts, RMA policies, aliases, and spend roll-ups.",
  },
  {
    slug: "people",
    title: "People and directory",
    summary:
      "See who holds what, sync your Microsoft Entra directory every hour, assign to people who never sign in, and offboard people when they leave.",
  },
  {
    slug: "onboarding",
    title: "Onboarding and offboarding",
    summary:
      "Checklists for people joining and leaving your company, started by Microsoft directory sync, with asset collection and license clean-up built in.",
  },
  {
    slug: "discovery",
    title: "Device and SaaS discovery",
    summary:
      "Review devices from Intune, Datto, Jamf, Kandji, Google Workspace, or your own LAN network scanners. Discover SaaS apps in Microsoft Entra and match them to software licenses.",
  },
  {
    slug: "support",
    title: "Support tickets",
    summary:
      "Connect Freshdesk, HaloPSA, ConnectWise, Autotask, Zendesk, or Jira Service Management to link tickets to assets and review repeat repairs.",
  },
  {
    slug: "invoices",
    title: "Invoices",
    summary:
      "Upload purchase invoices, link them to assets and stock, record amounts and vendors, and have AI (your own key, or Apple Intelligence on a device) read the details.",
  },
  {
    slug: "licenses",
    title: "Software licenses",
    summary:
      "Track software licenses and SaaS subscriptions: how many seats you pay for, who or which device holds each seat, what they cost, and when they renew.",
  },
  {
    slug: "contracts",
    title: "Contracts and renewals",
    summary:
      "Keep support, maintenance, lease and extended warranty contracts with the assets they cover, and get a heads-up before you have to decide on renewal.",
  },
  {
    slug: "repairs-disposal",
    title: "Repairs, RMAs, and disposal",
    summary:
      "Track hardware RMAs from request through replacement serial swap, keep each asset's repair history, and record disposals with wipe certificates.",
  },
  {
    slug: "loaners",
    title: "Loaners and reservations",
    summary:
      "Keep a pool of loaner devices that people can reserve, and check them out and back in at the IT desk or on a shared iPad.",
  },
  {
    slug: "import-export",
    title: "CSV import and export",
    summary:
      "Load assets and stock from a spreadsheet with a dry run first, and download CSV or Excel files of assets, stock, tickets, locations, and more.",
  },
  {
    slug: "reports",
    title: "Reports and budgets",
    summary:
      "Run asset, custody, stock, discovery, reliability, and financial reports, schedule them by email, build the month-end report, and track cost center budgets.",
  },
  {
    slug: "alerts",
    title: "Inbox and alerts",
    summary:
      "Read alerts for expiring warranties, low stock, unsigned handoffs, the discovery backlog, and failed syncs in your inbox, by email, in Microsoft Teams, or in Slack.",
  },
  {
    slug: "projects",
    title: "Projects",
    summary:
      "Run IT projects in Nidus: owners and members, tasks with due dates, linked assets, invoices, and tickets, and costs counted against the project budget.",
  },
  {
    slug: "mileage-time",
    title: "Mileage, time, and vehicles",
    summary:
      "Log trips and hours, submit them for approval, track vehicles and service reminders, and print a mileage reimbursement statement for any date range.",
  },
  {
    slug: "admin",
    title: "Company administration",
    summary:
      "Add users, connect Microsoft Entra, device sources, and ticketing, choose features, set branding and finance options, and review the audit log.",
  },
  {
    slug: "api",
    title: "API and webhooks",
    summary:
      "Read and update your Nidus data from other tools with a company API key, and get signed webhooks when assets, stock, licenses and more change.",
  },
  {
    slug: "billing",
    title: "Plans and billing",
    summary:
      "What each Nidus plan includes, soft asset and user limits, add-ons, paying by card or in the app, tax, and Administration → Billing.",
  },
];
