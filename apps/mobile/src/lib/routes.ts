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
  components: h("/components"),
  component: (id: string) => h(`/component/${id}`),
  shipments: h("/shipments"),
  shipment: (id: string) => h(`/shipment/${id}`),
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
  vendors: h("/vendors"),
  vendor: (id: string) => h(`/vendor/${id}`),
  vendorForm: (vendorId?: string) =>
    h(vendorId ? { pathname: "/vendor-form", params: { vendorId } } : "/vendor-form"),
  person: (userId: string) => h(`/person/${userId}`),
  directoryPerson: (personId: string) => h(`/directory/${personId}`),
  inbox: h("/inbox"),
  counts: h("/counts"),
  audits: h("/audits"),
  audit: (id: string) => h(`/audit/${id}`),
  fleetHygiene: h("/fleet-hygiene"),
  endpointPosture: h("/endpoint-posture"),
  stockForecast: h("/stock-forecast"),
  aiGovernance: h("/ai-governance"),
  discovery: (bucket = "new") => h(({ pathname: "/discovery", params: { bucket } })),
  networkScan: h("/network-scan"),
  ask: h("/ask"),
  saas: h("/saas"),
  saasApp: (appId: string) => h({ pathname: "/saas", params: { appId } }),
  saasSavings: (runId?: string) =>
    h(runId ? { pathname: "/saas-savings", params: { runId } } : "/saas-savings"),
  discoveryDevice: (id: string, externalId?: string) =>
    h(externalId ? { pathname: "/discovery-device/[id]", params: { id, externalId } } : `/discovery-device/${id}`),
  approveDevice: (params: { candidateId: string; externalId?: string }) =>
    h({ pathname: "/approve-device", params }),
  categories: h("/categories"),
  category: (id: string) => h(`/category/${id}`),
  categoryTemplates: h("/category-templates"),
  categoryTemplateForm: (templateId?: string) =>
    h(templateId ? { pathname: "/category-template-form", params: { templateId } } : "/category-template-form"),
  invoices: h("/invoices"),
  invoice: (id: string) => h(`/invoice/${id}`),
  invoicePoMatch: (invoiceId: string) => h({ pathname: "/invoice-po-match", params: { invoiceId } }),
  purchaseOrders: (id?: string) => h(id ? { pathname: "/purchase-orders", params: { id } } : "/purchase-orders"),
  contracts: h("/contracts"),
  contract: (id: string) => h(`/contract/${id}`),
  contractForm: (contractId?: string) =>
    h(contractId ? { pathname: "/contract-form", params: { contractId } } : "/contract-form"),
  contractRead: (params?: { contractId?: string; extractionId?: string }) =>
    h(params ? { pathname: "/contract-read", params } : "/contract-read"),
  receipts: h("/receipts"),
  receipt: (id: string) => h(`/receipt/${id}`),
  checkoutCart: (params?: { userId?: string; personId?: string }) =>
    h(params ? { pathname: "/checkout-cart", params } : "/checkout-cart"),
  signReceipt: (id: string, mode: "inPerson" | "own" = "own") =>
    h({ pathname: "/sign-receipt/[id]", params: { id, mode } }),
  publicSignReceipt: (token: string) => h({ pathname: "/public-sign-receipt", params: { token } }),
  approvals: h("/approvals"),
  licenses: h("/licenses"),
  license: (id: string) => h(`/license/${id}`),
  licenseForm: (licenseId?: string) =>
    h(licenseId ? { pathname: "/license-form", params: { licenseId } } : "/license-form"),
  repairs: h("/repairs"),
  rma: (id: string) => h(`/rma/${id}`),
  rmaForm: (params?: {
    rmaId?: string;
    mode?: "open" | "edit" | "close";
    outcome?: "closed" | "cancelled";
    assetId?: string;
    assetTag?: string;
    vendorId?: string;
    vendorName?: string;
  }) => h(params ? { pathname: "/rma-form", params } : "/rma-form"),
  repairForm: (params?: {
    assetId?: string;
    assetTag?: string;
    recordId?: string;
    recordTitle?: string;
    outcome?: "done" | "cancelled";
  }) => h(params ? { pathname: "/repair-form", params } : "/repair-form"),
  loaners: h("/loaners"),
  loanerDesk: (tag?: string) => h(tag ? { pathname: "/loaner-desk", params: { tag } } : "/loaner-desk"),
  loanerReserve: (params: { assetId: string; assetLabel?: string }) =>
    h({ pathname: "/loaner-reserve", params }),
  lifecycle: h("/lifecycle"),
  lifecycleDetail: (id: string) => h(`/lifecycle/${id}`),
  lifecycleStart: (params?: { personId?: string; kind?: "onboarding" | "offboarding" }) =>
    h(params ? { pathname: "/lifecycle-start", params } : "/lifecycle-start"),
  lifecycleTemplates: h("/lifecycle-templates"),
  vehicles: h("/vehicles"),
  vehicle: (id: string) => h(`/vehicle/${id}`),
  vehicleForm: (vehicleId?: string) =>
    h(vehicleId ? { pathname: "/vehicle-form", params: { vehicleId } } : "/vehicle-form"),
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
  projectForm: (projectId?: string) =>
    h(projectId ? { pathname: "/project-form", params: { projectId } } : "/project-form"),
  projectPlan: (projectId: string) => h({ pathname: "/project-plan", params: { projectId } }),
  mileage: h("/mileage"),
  mileageStatement: h("/mileage-statement"),
  mileageRates: h("/mileage-rates"),
  trip: (id: string) => h(`/trip/${id}`),
  tripForm: (tripId?: string) => h(tripId ? { pathname: "/trip-form", params: { tripId } } : "/trip-form"),
  time: h("/time"),
  bugReports: h("/bug-reports"),
  getApps: h("/get-apps"),
  forgotPassword: (slug?: string) =>
    h(slug ? { pathname: "/forgot-password", params: { slug } } : "/forgot-password"),
  resetPassword: (params?: { token?: string; slug?: string }) =>
    h(params ? { pathname: "/reset-password", params } : "/reset-password"),
  verifyEmail: (token?: string) =>
    h(token ? { pathname: "/verify-email", params: { token } } : "/verify-email"),
  admin: h("/admin"),
  adminPage: (page: string) => h(`/admin/${page}`),
  user: (id: string) => h(`/admin/user/${id}`),
  account: h("/account"),
  accountPage: (page: "billing" | "notifications" | "security" | "colors" | "password" | "code") =>
    h(`/account/${page}`),
  scan: h("/scan"),
};

export type LinkTarget = { kind: "route"; href: Href } | { kind: "tab"; tab: "home" | "assets" | "inventory" | "people" } | { kind: "external"; url: string };

const ADMIN_PAGES = new Set([
  "ai",
  "api",
  "features",
  "finance",
  "integrations",
  "owner-recovery",
  "groups",
  "branding",
  "templates",
  "alerts",
  "automation",
  "audit",
  "entra",
  "feature-requests",
  "record-fields",
  "users",
  "directory",
]);

const ACCOUNT_SECTIONS = new Set(["billing", "notifications", "security", "colors", "password", "code"]);

/** Where a web path such as `/assets/<id>` (a notification's link) opens in the app. Null: no screen for it. */
export function linkTarget(href: string | null | undefined): LinkTarget | null {
  const value = href?.trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return { kind: "external", url: value };
  const [beforeHash, rawHash = ""] = value.split("#");
  const hash = rawHash.trim().toLowerCase();
  const [path, search = ""] = beforeHash.split("?");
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
    case "scan":
      return route(routes.scan);
    case "asset":
    case "assets": {
      if (id === "new") {
        const params: { stockItemId?: string; tag?: string; serial?: string; photo?: string } = {};
        const stockItemId = query.get("stockItemId");
        const tag = query.get("tag");
        const serial = query.get("serial");
        const photo = query.get("photo");
        if (stockItemId) params.stockItemId = stockItemId;
        if (tag) params.tag = tag;
        if (serial) params.serial = serial;
        if (photo === "1" || photo === "true") params.photo = "1";
        return route(routes.newAsset(params));
      }
      return id ? route(routes.asset(id)) : { kind: "tab", tab: "assets" };
    }
    case "inventory":
      if (id === "forecast") return route(routes.stockForecast);
      return id ? route(routes.stock(id)) : { kind: "tab", tab: "inventory" };
    case "locations":
      return route(id ? routes.location(id) : routes.locations);
    case "vendors":
      return route(id ? routes.vendor(id) : routes.vendors);
    case "components":
    case "component":
      return route(id ? routes.component(id) : routes.components);
    case "shipments":
    case "shipment":
      return route(id ? routes.shipment(id) : routes.shipments);
    case "categories":
      if (id === "templates") return route(routes.categoryTemplates);
      return route(id ? routes.category(id) : routes.categories);
    case "invoices":
      return route(id ? routes.invoice(id) : routes.invoices);
    case "purchase-orders": {
      const orderId = id ?? query.get("order") ?? query.get("id") ?? undefined;
      return route(routes.purchaseOrders(orderId));
    }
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
      return route(id ? routes.license(id) : routes.licenses);
    case "repairs":
      if (id === "rmas" && parts[2]) return route(routes.rma(parts[2]));
      return route(routes.repairs);
    case "loaners":
      if (id === "desk") return route(routes.loanerDesk(query.get("tag") ?? undefined));
      return route(routes.loaners);
    case "lifecycle":
      if (id === "templates") return route(routes.lifecycleTemplates);
      return route(id ? routes.lifecycleDetail(id) : routes.lifecycle);
    case "vehicles":
      return route(id ? routes.vehicle(id) : routes.vehicles);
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
      if (id === "posture") return route(routes.endpointPosture);
      if (id === "hygiene") return route(routes.fleetHygiene);
      if (id === "monthly") {
        const summaryId = query.get("summaryId") ?? undefined;
        const period = query.get("period") ?? undefined;
        return route(routes.monthlySummary(summaryId || period ? { summaryId, period } : undefined));
      }
      return route(routes.reports);
    case "audits":
      return route(id ? routes.audit(id) : routes.audits);
    case "ai-governance":
      return route(routes.aiGovernance);
    case "exports":
      return route(routes.exports);
    case "import":
    case "imports":
      return route(routes.imports);
    case "inbox":
      return route(routes.inbox);
    case "receipts":
      if (id && id !== "mine" && parts[2] === "sign") {
        return route(routes.signReceipt(id, query.get("mode") === "inPerson" ? "inPerson" : "own"));
      }
      return route(id && id !== "mine" ? routes.receipt(id) : routes.receipts);
    case "sign-receipt": {
      const token = query.get("token");
      if (token) return route(routes.publicSignReceipt(token));
      if (id) return route(routes.signReceipt(id, query.get("mode") === "inPerson" ? "inPerson" : "own"));
      return route(routes.receipts);
    }
    case "projects":
      return route(id ? routes.project(id) : routes.projects);
    case "mileage":
      if (id === "statement") return route(routes.mileageStatement);
      if (id === "rates") return route(routes.mileageRates);
      return route(id ? routes.trip(id) : routes.mileage);
    case "approvals":
      return route(routes.approvals);
    case "time":
      return route(routes.time);
    case "bug-reports":
      return route(routes.bugReports);
    case "get-apps":
    case "download":
    case "downloads":
      return route(routes.getApps);
    case "forgot-password":
      return route(routes.forgotPassword(query.get("slug") ?? undefined));
    case "reset-password":
    case "set-password": {
      const token = query.get("token") ?? undefined;
      const slug = query.get("slug") ?? undefined;
      return route(routes.resetPassword(token || slug ? { token, slug } : undefined));
    }
    case "verify-email":
      return route(routes.verifyEmail(query.get("token") ?? undefined));
    case "profile": {
      const sub = (id ?? hash).toLowerCase();
      if (ACCOUNT_SECTIONS.has(sub)) {
        return route(routes.accountPage(sub as "billing" | "notifications" | "security" | "colors" | "password" | "code"));
      }
      return route(routes.account);
    }
    case "admin":
      if (!id) return route(routes.admin);
      if (id === "billing") return route(routes.accountPage("billing"));
      if ((id === "users" || id === "user") && parts[2]) return route(routes.user(parts[2]));
      return route(ADMIN_PAGES.has(id) ? routes.adminPage(id) : routes.admin);
    default:
      return null;
  }
}

function serializeHref(href: Href): string {
  if (typeof href === "string") return href;
  if (typeof href === "object" && href && "pathname" in href) {
    let pathname = String(href.pathname);
    const params = (href as { params?: Record<string, unknown> }).params ?? {};
    const search = new URLSearchParams();
    for (const [key, raw] of Object.entries(params)) {
      if (raw === undefined || raw === null) continue;
      const value = String(raw);
      const token = `[${key}]`;
      if (pathname.includes(token)) {
        pathname = pathname.replace(token, encodeURIComponent(value));
      } else {
        search.set(key, value);
      }
    }
    const qs = search.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  }
  return "/";
}

/**
 * Translates an incoming system / Universal Link / custom-scheme URL or web path
 * into an Expo Router path string, or returns null when it should pass through untouched.
 */
export function systemLinkPath(rawPath: string | null | undefined): string | null {
  const value = rawPath?.trim();
  if (!value) return null;
  let localPath: string;
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      if (host !== "nidus.sh" && !host.endsWith(".nidus.sh") && host !== "localhost" && host !== "127.0.0.1") {
        return null;
      }
      localPath = `${url.pathname}${url.search}${url.hash}`;
    } catch {
      return null;
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    const rest = value.replace(/^[a-z][a-z0-9+.-]*:\/*/i, "");
    localPath = `/${rest}`;
  } else {
    localPath = value.startsWith("/") ? value : `/${value}`;
  }

  if (/^\/start\/confirm(?:\?|\/|#|$)/i.test(localPath)) return "/";

  const target = linkTarget(localPath);
  if (!target || target.kind === "external") return null;
  if (target.kind === "tab") {
    return target.tab === "home" ? "/" : `/${target.tab}`;
  }
  return serializeHref(target.href);
}
