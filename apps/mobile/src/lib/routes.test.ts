import { describe, expect, it } from "vitest";
import { linkTarget, routes, systemLinkPath } from "./routes";

describe("linkTarget", () => {
  it("maps main tabs and dashboard paths", () => {
    expect(linkTarget("/")).toEqual({ kind: "tab", tab: "home" });
    expect(linkTarget("/dashboard")).toEqual({ kind: "tab", tab: "home" });
    expect(linkTarget("/assets")).toEqual({ kind: "tab", tab: "assets" });
    expect(linkTarget("/inventory")).toEqual({ kind: "tab", tab: "inventory" });
    expect(linkTarget("/people")).toEqual({ kind: "tab", tab: "people" });
    expect(linkTarget("/people/directory")).toEqual({ kind: "tab", tab: "people" });
  });

  it("maps record detail and query-bearing paths to in-app routes", () => {
    expect(linkTarget("/assets/a123")).toEqual({ kind: "route", href: routes.asset("a123") });
    expect(linkTarget("/asset/a123")).toEqual({ kind: "route", href: routes.asset("a123") });
    expect(linkTarget("/assets/new")).toEqual({ kind: "route", href: routes.newAsset({}) });
    expect(linkTarget("/assets/new?photo=1")).toEqual({ kind: "route", href: routes.newAsset({ photo: "1" }) });
    expect(linkTarget("/assets/new?stockItemId=s1&tag=TAG-7&serial=SN-9")).toEqual({
      kind: "route",
      href: routes.newAsset({ stockItemId: "s1", tag: "TAG-7", serial: "SN-9" }),
    });
    expect(linkTarget("/scan")).toEqual({ kind: "route", href: routes.scan });
    expect(linkTarget("/inventory/s9")).toEqual({ kind: "route", href: routes.stock("s9") });
    expect(linkTarget("/inventory/forecast")).toEqual({ kind: "route", href: routes.stockForecast });
    expect(linkTarget("/audits")).toEqual({ kind: "route", href: routes.audits });
    expect(linkTarget("/audits/c-1")).toEqual({ kind: "route", href: routes.audit("c-1") });
    expect(linkTarget("/ai-governance")).toEqual({ kind: "route", href: routes.aiGovernance });
    expect(linkTarget("/reports/hygiene")).toEqual({ kind: "route", href: routes.fleetHygiene });
    expect(linkTarget("/reports/posture")).toEqual({ kind: "route", href: routes.endpointPosture });
    expect(linkTarget("/locations/l4")).toEqual({ kind: "route", href: routes.location("l4") });
    expect(linkTarget("/vendors")).toEqual({ kind: "route", href: routes.vendors });
    expect(linkTarget("/vendors/v-12")).toEqual({ kind: "route", href: routes.vendor("v-12") });
    expect(linkTarget("/components")).toEqual({ kind: "route", href: routes.components });
    expect(linkTarget("/components/comp-1")).toEqual({ kind: "route", href: routes.component("comp-1") });
    expect(linkTarget("/shipments")).toEqual({ kind: "route", href: routes.shipments });
    expect(linkTarget("/shipments/ship-1")).toEqual({ kind: "route", href: routes.shipment("ship-1") });
    expect(linkTarget("/categories/templates")).toEqual({ kind: "route", href: routes.categoryTemplates });
    expect(linkTarget("/categories/cat-1")).toEqual({ kind: "route", href: routes.category("cat-1") });
    expect(linkTarget("/purchase-orders")).toEqual({ kind: "route", href: routes.purchaseOrders() });
    expect(linkTarget("/purchase-orders?order=po-42")).toEqual({ kind: "route", href: routes.purchaseOrders("po-42") });
    expect(linkTarget("/purchase-orders/po-99")).toEqual({ kind: "route", href: routes.purchaseOrders("po-99") });
    expect(linkTarget("/people/u7")).toEqual({ kind: "route", href: routes.person("u7") });
    expect(linkTarget("/people/directory/d8")).toEqual({ kind: "route", href: routes.directoryPerson("d8") });
    expect(linkTarget("/budgets?view=refresh")).toEqual({ kind: "route", href: routes.hardwareRefresh });
    expect(linkTarget("/budgets?view=refresh&runId=run-9")).toEqual({
      kind: "route",
      href: routes.hardwareReplacements("run-9"),
    });
    expect(linkTarget("/budgets")).toEqual({ kind: "route", href: routes.saleProceeds });
    expect(linkTarget("/reports")).toEqual({ kind: "route", href: routes.reports });
    expect(linkTarget("/reports/monthly")).toEqual({ kind: "route", href: routes.monthlySummary() });
    expect(linkTarget("/reports/monthly?summaryId=sum-3&period=2026-10")).toEqual({
      kind: "route",
      href: routes.monthlySummary({ summaryId: "sum-3", period: "2026-10" }),
    });
    expect(linkTarget("/ask")).toEqual({ kind: "route", href: routes.ask });
    expect(linkTarget("/discovery?view=saas")).toEqual({ kind: "route", href: routes.saas });
    expect(linkTarget("/discovery?view=saas&appId=app-42")).toEqual({ kind: "route", href: routes.saasApp("app-42") });
    expect(linkTarget("/licenses/savings")).toEqual({ kind: "route", href: routes.saasSavings() });
    expect(linkTarget("/licenses/savings?runId=run-7")).toEqual({ kind: "route", href: routes.saasSavings("run-7") });
    expect(linkTarget("/licenses")).toEqual({ kind: "route", href: routes.licenses });
    expect(linkTarget("/licenses/lic-1")).toEqual({ kind: "route", href: routes.license("lic-1") });
    expect(linkTarget("/repairs")).toEqual({ kind: "route", href: routes.repairs });
    expect(linkTarget("/repairs/rmas/rma-9")).toEqual({ kind: "route", href: routes.rma("rma-9") });
    expect(linkTarget("/loaners")).toEqual({ kind: "route", href: routes.loaners });
    expect(linkTarget("/loaners/desk?tag=TAG-2")).toEqual({ kind: "route", href: routes.loanerDesk("TAG-2") });
    expect(linkTarget("/lifecycle")).toEqual({ kind: "route", href: routes.lifecycle });
    expect(linkTarget("/lifecycle/templates")).toEqual({ kind: "route", href: routes.lifecycleTemplates });
    expect(linkTarget("/lifecycle/lc-5")).toEqual({ kind: "route", href: routes.lifecycleDetail("lc-5") });
    expect(linkTarget("/vehicles")).toEqual({ kind: "route", href: routes.vehicles });
    expect(linkTarget("/vehicles/v-9")).toEqual({ kind: "route", href: routes.vehicle("v-9") });
    expect(linkTarget("/discovery?bucket=matched")).toEqual({ kind: "route", href: routes.discovery("matched") });
    expect(linkTarget("/receipts/mine")).toEqual({ kind: "route", href: routes.receipts });
    expect(linkTarget("/receipts/r5")).toEqual({ kind: "route", href: routes.receipt("r5") });
    expect(linkTarget("/receipts/r5/sign")).toEqual({ kind: "route", href: routes.signReceipt("r5", "own") });
    expect(linkTarget("/receipts/r5/sign?mode=inPerson")).toEqual({
      kind: "route",
      href: routes.signReceipt("r5", "inPerson"),
    });
    expect(linkTarget("/sign-receipt?token=tok-abc")).toEqual({
      kind: "route",
      href: routes.publicSignReceipt("tok-abc"),
    });
    expect(linkTarget("/contracts")).toEqual({ kind: "route", href: routes.contracts });
    expect(linkTarget("/contracts/c9")).toEqual({ kind: "route", href: routes.contract("c9") });
    expect(linkTarget("/contracts/read")).toEqual({ kind: "route", href: routes.contractRead() });
    expect(linkTarget("/mileage/statement")).toEqual({ kind: "route", href: routes.mileageStatement });
    expect(linkTarget("/mileage/rates")).toEqual({ kind: "route", href: routes.mileageRates });
    expect(linkTarget("/mileage/t1")).toEqual({ kind: "route", href: routes.trip("t1") });
    expect(linkTarget("/approvals")).toEqual({ kind: "route", href: routes.approvals });
    expect(linkTarget("/bug-reports")).toEqual({ kind: "route", href: routes.bugReports });
    expect(linkTarget("/get-apps")).toEqual({ kind: "route", href: routes.getApps });
    expect(linkTarget("/downloads")).toEqual({ kind: "route", href: routes.getApps });
    expect(linkTarget("/forgot-password?slug=acme")).toEqual({
      kind: "route",
      href: routes.forgotPassword("acme"),
    });
    expect(linkTarget("/reset-password?token=rst-1&slug=acme")).toEqual({
      kind: "route",
      href: routes.resetPassword({ token: "rst-1", slug: "acme" }),
    });
    expect(linkTarget("/verify-email?token=ver-1")).toEqual({
      kind: "route",
      href: routes.verifyEmail("ver-1"),
    });
    expect(linkTarget("/profile")).toEqual({ kind: "route", href: routes.account });
    expect(linkTarget("/profile#notifications")).toEqual({ kind: "route", href: routes.accountPage("notifications") });
    expect(linkTarget("/profile#security")).toEqual({ kind: "route", href: routes.accountPage("security") });
    expect(linkTarget("/profile#colors")).toEqual({ kind: "route", href: routes.accountPage("colors") });
  });

  it("maps known admin pages, billing, user detail, and falls back to /admin for unknown admin paths", () => {
    expect(linkTarget("/admin")).toEqual({ kind: "route", href: routes.admin });
    expect(linkTarget("/admin/billing")).toEqual({ kind: "route", href: routes.accountPage("billing") });
    expect(linkTarget("/admin/alerts")).toEqual({ kind: "route", href: routes.adminPage("alerts") });
    expect(linkTarget("/admin/automation")).toEqual({ kind: "route", href: routes.adminPage("automation") });
    expect(linkTarget("/admin/ai")).toEqual({ kind: "route", href: routes.adminPage("ai") });
    expect(linkTarget("/admin/api")).toEqual({ kind: "route", href: routes.adminPage("api") });
    expect(linkTarget("/admin/features")).toEqual({ kind: "route", href: routes.adminPage("features") });
    expect(linkTarget("/admin/finance")).toEqual({ kind: "route", href: routes.adminPage("finance") });
    expect(linkTarget("/admin/record-fields")).toEqual({ kind: "route", href: routes.adminPage("record-fields") });
    expect(linkTarget("/admin/templates")).toEqual({ kind: "route", href: routes.adminPage("templates") });
    expect(linkTarget("/admin/users/u42")).toEqual({ kind: "route", href: routes.user("u42") });
    expect(linkTarget("/admin/user/u42")).toEqual({ kind: "route", href: routes.user("u42") });
    expect(linkTarget("/admin/unknown-subpage")).toEqual({ kind: "route", href: routes.admin });
  });

  it("distinguishes external http(s) URLs from unknown or empty links", () => {
    expect(linkTarget("https://nidus.sh/doc/assets")).toEqual({ kind: "external", url: "https://nidus.sh/doc/assets" });
    expect(linkTarget("http://example.com")).toEqual({ kind: "external", url: "http://example.com" });
    expect(linkTarget("")).toBeNull();
    expect(linkTarget(null)).toBeNull();
    expect(linkTarget("/nonexistent-screen")).toBeNull();
  });
});

describe("systemLinkPath", () => {
  it("translates web paths, Universal Links, and custom-scheme deep links into Expo Router paths", () => {
    expect(systemLinkPath("https://acme.nidus.sh/assets/a123")).toBe("/asset/a123");
    expect(systemLinkPath("https://acme.nidus.sh/vendors/v-12")).toBe("/vendor/v-12");
    expect(systemLinkPath("https://acme.nidus.sh/components/c-7")).toBe("/component/c-7");
    expect(systemLinkPath("https://acme.nidus.sh/shipments/s-3")).toBe("/shipment/s-3");
    expect(systemLinkPath("https://acme.nidus.sh/admin/automation")).toBe("/admin/automation");
    expect(systemLinkPath("https://acme.nidus.sh/repairs/rmas/rma-9")).toBe("/rma/rma-9");
    expect(systemLinkPath("https://acme.nidus.sh/inventory/s9")).toBe("/stock/s9");
    expect(systemLinkPath("https://acme.nidus.sh/inventory/forecast")).toBe("/stock-forecast");
    expect(systemLinkPath("https://acme.nidus.sh/audits/c-1")).toBe("/audit/c-1");
    expect(systemLinkPath("https://acme.nidus.sh/reports/hygiene")).toBe("/fleet-hygiene");
    expect(systemLinkPath("https://acme.nidus.sh/reports/posture")).toBe("/endpoint-posture");
    expect(systemLinkPath("https://acme.nidus.sh/ai-governance")).toBe("/ai-governance");
    expect(systemLinkPath("https://acme.nidus.sh/people/directory/d8")).toBe("/directory/d8");
    expect(systemLinkPath("https://acme.nidus.sh/import")).toBe("/imports");
    expect(systemLinkPath("https://acme.nidus.sh/receipts/r5/sign")).toBe("/sign-receipt/r5?mode=own");
    expect(systemLinkPath("https://acme.nidus.sh/purchase-orders?order=po-7")).toBe("/purchase-orders?id=po-7");
    expect(systemLinkPath("https://acme.nidus.sh/profile#security")).toBe("/account/security");
    expect(systemLinkPath("https://acme.nidus.sh/admin/billing")).toBe("/account/billing");
    expect(systemLinkPath("https://nidus.sh/start/confirm?token=tok-123")).toBe("/");
    expect(systemLinkPath("nidus://assets/new?photo=1")).toBe("/asset-form?photo=1");
  });

  it("leaves unknown internal routes and foreign hosts untouched", () => {
    expect(systemLinkPath("/trip-form")).toBeNull();
    expect(systemLinkPath("/sign-in")).toBeNull();
    expect(systemLinkPath("https://example.com/assets/a123")).toBeNull();
  });
});
