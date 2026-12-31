import type { Href } from "expo-router";

/**
 * Hrefs for every record screen. The screens live in the shared
 * `(home,assets,inventory,people,search)` folder, so pushing one keeps the
 * person in the tab they are on.
 */
/** Hrefs are built from strings; typed routes cannot check template paths. */
const h = (target: unknown) => target as Href;

export const routes = {
  asset: (id: string) => h(`/asset/${id}`),
  disposeAsset: (id: string, preset?: "resold") =>
    h({ pathname: "/dispose-asset/[id]", params: preset ? { id, preset } : { id } }),
  requestSaleReceipt: (params: {
    disposalId: string;
    assetName?: string;
    buyerName?: string;
    buyerEmail?: string;
    buyerHasAccount?: string;
  }) => h({ pathname: "/request-sale-receipt", params }),
  myEquipment: h("/my-equipment"),
  newAsset: (params?: { stockItemId?: string; tag?: string; serial?: string; photo?: string }) =>
    h({ pathname: "/asset-form", params: params ?? {} }),
  stock: (id: string) => h(`/stock/${id}`),
  newStock: h("/stock/new"),
  location: (id: string) => h(`/location/${id}`),
  locations: h("/locations"),
  person: (userId: string) => h(`/person/${userId}`),
  directoryPerson: (personId: string) => h(`/directory/${personId}`),
  inbox: h("/inbox"),
  counts: h("/counts"),
  discovery: (bucket = "new") => h(({ pathname: "/discovery", params: { bucket } })),
  ask: h("/ask"),
  saas: h("/saas"),
  saasApp: (appId: string) => h({ pathname: "/saas", params: { appId } }),
  saasSavings: (runId?: string) =>
    h(runId ? { pathname: "/saas-savings", params: { runId } } : "/saas-savings"),
  discoveryDevice: (id: string) => h(`/discovery-device/${id}`),
  categories: h("/categories"),
  category: (id: string) => h(`/category/${id}`),
  invoices: h("/invoices"),
  invoice: (id: string) => h(`/invoice/${id}`),
  invoicePoMatch: (invoiceId: string) => h({ pathname: "/invoice-po-match", params: { invoiceId } }),
  contracts: h("/contracts"),
  contract: (id: string) => h(`/contract/${id}`),
  contractForm: (contractId?: string) =>
    h(contractId ? { pathname: "/contract-form", params: { contractId } } : "/contract-form"),
  contractRead: (params?: { contractId?: string; extractionId?: string }) =>
    h(params ? { pathname: "/contract-read", params } : "/contract-read"),
  receipts: h("/receipts"),
  receipt: (id: string) => h(`/receipt/${id}`),
  support: h("/support"),
  ticketSummaries: (params?: { assetId?: string; runId?: string }) =>
    h(params ? { pathname: "/ticket-summaries", params } : "/ticket-summaries"),
  createTicket: (params: { assetId: string; assetTag?: string; assetName?: string; provider?: string }) =>
    h({ pathname: "/create-ticket", params }),
  linkTicket: (params?: { assetTag?: string; provider?: string }) =>
    h(params ? { pathname: "/link-ticket", params } : "/link-ticket"),
  inventoryActivity: h("/inventory-activity"),
  reports: h("/reports"),
  monthlySummary: (params?: { summaryId?: string; period?: string }) =>
    h(params ? { pathname: "/monthly-summary", params } : "/monthly-summary"),
  hardwareRefresh: h("/hardware-refresh"),
  hardwareReplacements: (runId?: string) =>
    h(runId ? { pathname: "/hardware-replacements", params: { runId } } : "/hardware-replacements"),
  saleProceeds: h("/sale-proceeds"),
  exports: h("/exports"),
  imports: h("/imports"),
  projects: h("/projects"),
  project: (id: string) => h(`/project/${id}`),
  projectPlan: (projectId: string) => h({ pathname: "/project-plan", params: { projectId } }),
  mileage: h("/mileage"),
  trip: (id: string) => h(`/trip/${id}`),
  time: h("/time"),
  admin: h("/admin"),
  adminPage: (page: string) => h(`/admin/${page}`),
  user: (id: string) => h(`/admin/user/${id}`),
  account: h("/account"),
  scan: h("/scan"),
};

export type LinkTarget = { kind: "route"; href: Href } | { kind: "tab"; tab: "home" | "assets" | "inventory" | "people" } | { kind: "external"; url: string };

const ADMIN_PAGES = new Set([
  "ai",
  "integrations",
  "owner-recovery",
  "groups",
  "branding",
  "templates",
  "alerts",
  "audit",
  "entra",
  "feature-requests",
  "users",
  "directory",
]);

/** Where a web path such as `/assets/<id>` (a notification's link) opens in the app. Null: no screen for it. */
export function linkTarget(href: string | null | undefined): LinkTarget | null {
  const value = href?.trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return { kind: "external", url: value };
  const [path, search = ""] = value.split("?");
  const query = new URLSearchParams(search);
  const parts = path.split("/").filter(Boolean);
  const [first, id] = parts;
  const route = (target: Href): LinkTarget => ({ kind: "route", href: target });
  switch (first) {
    case undefined:
    case "dashboard":
      return { kind: "tab", tab: "home" };
    case "my-equipment":
      return route(routes.myEquipment);
    case "asset":
    case "assets":
      if (id === "new" && (query.get("photo") === "1" || query.get("photo") === "true")) {
        return route(routes.newAsset({ photo: "1" }));
      }
      return id && id !== "new" ? route(routes.asset(id)) : { kind: "tab", tab: "assets" };
    case "inventory":
      return id ? route(routes.stock(id)) : { kind: "tab", tab: "inventory" };
    case "locations":
      return route(id ? routes.location(id) : routes.locations);
    case "categories":
      return route(id ? routes.category(id) : routes.categories);
    case "invoices":
      return route(id ? routes.invoice(id) : routes.invoices);
    case "contracts":
      if (id === "read") return route(h("/contract-read"));
      return route(id ? routes.contract(id) : routes.contracts);
    case "people":
      if (id === "directory") return parts[2] ? route(routes.directoryPerson(parts[2])) : { kind: "tab", tab: "people" };
      return id ? route(routes.person(id)) : { kind: "tab", tab: "people" };
    case "ask":
      return route(routes.ask);
    case "licenses":
      if (id === "savings") return route(routes.saasSavings(query.get("runId") ?? undefined));
      return route(routes.saas);
    case "discovery":
      if (query.get("view") === "saas") {
        const appId = query.get("appId");
        return route(appId ? routes.saasApp(appId) : routes.saas);
      }
      return route(routes.discovery(query.get("bucket") ?? "new"));
    case "support":
      if (query.get("tab") === "summary") {
        const runId = query.get("runId");
        return route(routes.ticketSummaries(runId ? { runId } : undefined));
      }
      return route(routes.support);
    case "budgets":
      if (query.get("view") === "refresh") {
        const runId = query.get("runId");
        return route(runId ? routes.hardwareReplacements(runId) : routes.hardwareRefresh);
      }
      return route(routes.saleProceeds);
    case "reports":
      if (id === "monthly") {
        const summaryId = query.get("summaryId") ?? undefined;
        const period = query.get("period") ?? undefined;
        return route(routes.monthlySummary(summaryId || period ? { summaryId, period } : undefined));
      }
      return route(routes.reports);
    case "exports":
      return route(routes.exports);
    case "import":
      return route(routes.imports);
    case "inbox":
      return route(routes.inbox);
    case "receipts":
      return route(id && id !== "mine" ? routes.receipt(id) : routes.receipts);
    case "projects":
      return route(id ? routes.project(id) : routes.projects);
    case "mileage":
      return route(id && id !== "statement" ? routes.trip(id) : routes.mileage);
    case "approvals":
      return route(routes.mileage);
    case "time":
      return route(routes.time);
    case "admin":
      if (!id) return route(routes.admin);
      if (id === "users" && parts[2]) return route(routes.user(parts[2]));
      return route(ADMIN_PAGES.has(id) ? routes.adminPage(id) : routes.admin);
    default:
      return null;
  }
}
