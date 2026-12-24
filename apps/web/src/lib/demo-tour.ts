import type { NavPath } from "~/lib/navigation";

/**
 * The guided walkthrough of the public demo (demo.nidus.sh). Each step opens
 * a page and says what it is for. Steps whose page the demo user can't see
 * are dropped, so the tour never sends anyone to a page they can't open.
 */
export type DemoTourStep = {
  id: string;
  path: NavPath;
  /** The page's name, for "Back to …". */
  page: string;
  title: string;
  body: string;
  /** Something to try on the page. */
  tryIt?: string;
};

export const DEMO_TOUR_STEPS: readonly DemoTourStep[] = [
  {
    id: "welcome",
    path: "/dashboard",
    page: "Dashboard",
    title: "Welcome to Acme's Nidus",
    body: "This is a working copy of a mid-size IT team's Nidus, with real-looking assets, people, stock and invoices. The dashboard shows what needs attention today.",
    tryIt: "Start the tour to go page by page, or close this and explore on your own. Take the tour in the demo bar brings it back.",
  },
  {
    id: "assets",
    path: "/assets",
    page: "Assets",
    title: "Assets",
    body: "Every laptop, monitor and phone, with its tag, serial, holder, location and cost. Each one's QR label is its asset tag.",
    tryIt: "Search for a model or a person's name, then open an asset to see its full history.",
  },
  {
    id: "people",
    path: "/people",
    page: "People",
    title: "People",
    body: "Who holds what. The directory syncs from Microsoft Entra every hour, and you can assign equipment to people who never sign in.",
    tryIt: "Open a person to see everything assigned to them.",
  },
  {
    id: "inventory",
    path: "/inventory",
    page: "Inventory",
    title: "Inventory",
    body: "Stock you count instead of tag: cables, chargers, toner. Receive, issue and transfer units, and get warned before you run low.",
  },
  {
    id: "support",
    path: "/support",
    page: "Support",
    title: "Support",
    body: "Support tickets linked to the assets they're about. A laptop with too many hardware tickets gets flagged for replacement.",
  },
  {
    id: "discovery",
    path: "/discovery",
    page: "Discovery",
    title: "Discovery",
    body: "Devices reported by Intune, Datto, Jamf, Kandji or Google Workspace. Approve them as new assets or match them to ones you already have.",
  },
  {
    id: "invoices",
    path: "/invoices",
    page: "Invoices",
    title: "Invoices",
    body: "Upload a purchase invoice and link its lines to assets and stock. With your own AI key, or Apple Intelligence in the apps, Nidus reads the details for you.",
  },
  {
    id: "licenses",
    path: "/licenses",
    page: "Licenses",
    title: "Licenses",
    body: "Software and SaaS seats: how many you pay for, who holds each one, what they cost, and when they renew.",
  },
  {
    id: "contracts",
    path: "/contracts",
    page: "Contracts",
    title: "Contracts",
    body: "Warranties, support, leases and service agreements, with the assets they cover. Nidus warns you before the notice date so nothing renews by surprise.",
  },
  {
    id: "repairs",
    path: "/repairs",
    page: "Repairs",
    title: "Repairs and disposal",
    body: "Repairs, upgrades and inspections per asset, and how retired equipment left: wiped, recycled, resold or donated, with the certificates.",
  },
  {
    id: "loaners",
    path: "/loaners",
    page: "Loaners",
    title: "Loaners",
    body: "A pool of spare devices people can reserve. Check them out and back in, and see what's overdue.",
  },
  {
    id: "receipts",
    path: "/receipts",
    page: "Receipts",
    title: "Receipts",
    body: "Have staff sign for what they hold, in person or from an emailed link. They get a signed PDF and you keep a tamper-evident record.",
  },
  {
    id: "lifecycle",
    path: "/lifecycle",
    page: "Onboarding",
    title: "Onboarding and offboarding",
    body: "Checklists that start when someone joins or leaves the directory: equipment to hand out or collect, licenses to free, and a return receipt.",
  },
  {
    id: "projects",
    path: "/projects",
    page: "Projects",
    title: "Projects",
    body: "Run IT projects with tasks, linked assets and invoices, and costs counted against a budget. Mileage and time tracking live alongside.",
  },
  {
    id: "mileage",
    path: "/mileage",
    page: "Mileage",
    title: "Mileage, time and vehicles",
    body: "Log work trips and hours against projects, with reimbursement at the company rate. Company vehicles get service reminders.",
  },
  {
    id: "approvals",
    path: "/approvals",
    page: "Approvals",
    title: "Approvals",
    body: "Submitted trips and hours wait here for a manager to approve, reject or mark paid.",
  },
  {
    id: "budgets",
    path: "/budgets",
    page: "Budgets",
    title: "Budgets",
    body: "Spending per cost center for the fiscal year against its budget, from what each asset cost.",
  },
  {
    id: "reports",
    path: "/reports",
    page: "Reports",
    title: "Reports",
    body: "Asset, custody, stock and financial reports, scheduled by email, plus a month-end report for finance.",
  },
  {
    id: "done",
    path: "/dashboard",
    page: "Dashboard",
    title: "That's the tour",
    body: "Everything here works, so click around. The demo is shared and starts over every night. When you're ready, set up your own company with a free trial.",
  },
];

/** The steps the demo user can open, in order. The first and last steps always stay. */
export function demoTourSteps(visiblePaths: readonly string[]): DemoTourStep[] {
  const visible = new Set(visiblePaths);
  return DEMO_TOUR_STEPS.filter(
    (step, index) => index === 0 || index === DEMO_TOUR_STEPS.length - 1 || visible.has(step.path),
  );
}

/** Where the visitor is in the tour, kept per browser. */
export type DemoTourState = { status: "active"; stepId: string } | { status: "closed" };

const STORAGE_KEY = "nidus.demoTour";

export function parseDemoTourState(raw: string | null): DemoTourState | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const record = value as Record<string, unknown>;
    if (record.status === "closed") return { status: "closed" };
    if (record.status === "active" && typeof record.stepId === "string") return { status: "active", stepId: record.stepId };
    return null;
  } catch {
    return null;
  }
}

export function readDemoTourState(): DemoTourState | null {
  try {
    return parseDemoTourState(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

export function writeDemoTourState(state: DemoTourState) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Private windows: the tour starts over on the next visit.
  }
}

/** The index of a saved step among the shown steps, or 0 when it is gone. */
export function demoTourIndex(steps: readonly DemoTourStep[], stepId: string): number {
  const index = steps.findIndex((step) => step.id === stepId);
  return index < 0 ? 0 : index;
}
