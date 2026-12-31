import { describe, expect, it } from "vitest";
import { linkTarget, routes } from "./routes";

describe("linkTarget", () => {
  it("maps main tabs and dashboard paths", () => {
    expect(linkTarget("/")).toEqual({ kind: "tab", tab: "home" });
    expect(linkTarget("/dashboard")).toEqual({ kind: "tab", tab: "home" });
    expect(linkTarget("/assets")).toEqual({ kind: "tab", tab: "assets" });
    expect(linkTarget("/assets/new")).toEqual({ kind: "tab", tab: "assets" });
    expect(linkTarget("/inventory")).toEqual({ kind: "tab", tab: "inventory" });
    expect(linkTarget("/people")).toEqual({ kind: "tab", tab: "people" });
    expect(linkTarget("/people/directory")).toEqual({ kind: "tab", tab: "people" });
  });

  it("maps record detail and query-bearing paths to in-app routes", () => {
    expect(linkTarget("/assets/a123")).toEqual({ kind: "route", href: routes.asset("a123") });
    expect(linkTarget("/asset/a123")).toEqual({ kind: "route", href: routes.asset("a123") });
    expect(linkTarget("/assets/new?photo=1")).toEqual({ kind: "route", href: routes.newAsset({ photo: "1" }) });
    expect(linkTarget("/inventory/s9")).toEqual({ kind: "route", href: routes.stock("s9") });
    expect(linkTarget("/locations/l4")).toEqual({ kind: "route", href: routes.location("l4") });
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
    expect(linkTarget("/licenses")).toEqual({ kind: "route", href: routes.saas });
    expect(linkTarget("/discovery?bucket=matched")).toEqual({ kind: "route", href: routes.discovery("matched") });
    expect(linkTarget("/receipts/mine")).toEqual({ kind: "route", href: routes.receipts });
    expect(linkTarget("/receipts/r5")).toEqual({ kind: "route", href: routes.receipt("r5") });
    expect(linkTarget("/contracts")).toEqual({ kind: "route", href: routes.contracts });
    expect(linkTarget("/contracts/c9")).toEqual({ kind: "route", href: routes.contract("c9") });
    expect(linkTarget("/contracts/read")).toEqual({ kind: "route", href: routes.contractRead() });
    expect(linkTarget("/mileage/statement")).toEqual({ kind: "route", href: routes.mileage });
    expect(linkTarget("/mileage/t1")).toEqual({ kind: "route", href: routes.trip("t1") });
    expect(linkTarget("/approvals")).toEqual({ kind: "route", href: routes.mileage });
  });

  it("maps known admin pages, user detail, and falls back to /admin for unknown admin paths", () => {
    expect(linkTarget("/admin")).toEqual({ kind: "route", href: routes.admin });
    expect(linkTarget("/admin/alerts")).toEqual({ kind: "route", href: routes.adminPage("alerts") });
    expect(linkTarget("/admin/ai")).toEqual({ kind: "route", href: routes.adminPage("ai") });
    expect(linkTarget("/admin/templates")).toEqual({ kind: "route", href: routes.adminPage("templates") });
    expect(linkTarget("/admin/users/u42")).toEqual({ kind: "route", href: routes.user("u42") });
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
