import assert from "node:assert/strict";
import test from "node:test";
import {
  ADMIN_SECTIONS,
  adminLandingPath,
  activeNavLabel,
  adminSectionsForSso,
  isSsoOnlyAdminPath,
  mobileBackTarget,
  MOBILE_TAB_LIMIT,
  mobileTabItems,
  navSections,
  visibleNavItems,
} from "./navigation.ts";

const ALWAYS_VISIBLE = [
  "/admin/users",
  "/admin/integrations",
  "/admin/alerts",
  "/admin/features",
  "/admin/billing",
  "/admin/finance",
  "/admin/ai",
  "/admin/api",
  "/admin/audit",
  "/admin/branding",
  "/admin/owner-recovery",
  "/admin/feature-requests",
];

test("non-SSO company hides only Group mappings and Entra sign-in sections", () => {
  const sections = adminSectionsForSso(false);
  assert.deepEqual(
    sections.map((s) => s.to),
    ALWAYS_VISIBLE,
  );
  assert.ok(!sections.some((s) => s.to === "/admin/groups"));
  assert.ok(!sections.some((s) => s.to === "/admin/entra"));
});

test("SSO company keeps every admin section", () => {
  assert.deepEqual(
    adminSectionsForSso(true).map((s) => s.to),
    ADMIN_SECTIONS.map((s) => s.to),
  );
  assert.ok(adminSectionsForSso(true).some((s) => s.to === "/admin/groups"));
  assert.ok(adminSectionsForSso(true).some((s) => s.to === "/admin/entra"));
});

test("loading (undefined) hides nothing yet", () => {
  assert.deepEqual(
    adminSectionsForSso(undefined).map((s) => s.to),
    ADMIN_SECTIONS.map((s) => s.to),
  );
});

test("admin landing is Users without SSO and Group mappings with SSO", () => {
  assert.equal(adminLandingPath(false), "/admin/users");
  assert.equal(adminLandingPath(true), "/admin/groups");
  assert.equal(adminLandingPath(undefined), "/admin/groups");
});

test("isSsoOnlyAdminPath flags only the two SSO sections", () => {
  assert.equal(isSsoOnlyAdminPath("/admin/groups"), true);
  assert.equal(isSsoOnlyAdminPath("/admin/entra"), true);
  assert.equal(isSsoOnlyAdminPath("/admin/users"), false);
  assert.equal(isSsoOnlyAdminPath("/admin/owner-recovery"), false);
});

test("sidebar Administration children are filtered by SSO state", () => {
  const nonSso = visibleNavItems(["admin.access"], false);
  const admin = nonSso.find((item) => item.label === "Administration");
  assert.ok(admin?.children);
  assert.deepEqual(
    admin.children.map((c) => c.to),
    [
      "/admin/users",
      "/admin/integrations",
      "/admin/alerts",
      "/admin/features",
      "/admin/billing",
      "/admin/finance",
      "/admin/ai",
      "/admin/api",
      "/admin/audit",
      "/admin/branding",
      "/admin/owner-recovery",
      "/admin/feature-requests",
    ],
  );

  const sso = visibleNavItems(["admin.access"], true);
  const ssoAdmin = sso.find((item) => item.label === "Administration");
  assert.deepEqual(
    ssoAdmin?.children?.map((c) => c.to),
    ADMIN_SECTIONS.map((s) => s.to),
  );
});

test("sidebar still requires admin.access and keeps non-admin items", () => {
  const withoutAdmin = visibleNavItems([], false);
  assert.ok(!withoutAdmin.some((item) => item.label === "Administration"));
  assert.ok(withoutAdmin.some((item) => item.to === "/dashboard"));

  const viewer = visibleNavItems(["assets.read"], false);
  assert.ok(viewer.some((item) => item.to === "/assets"));
  assert.ok(!viewer.some((item) => item.label === "Administration"));
});

test("activeNavLabel names the current page for the mobile top bar", () => {
  const items = visibleNavItems(
    ["assets.read", "inventory.read", "admin.access"],
    false,
  );
  assert.equal(activeNavLabel("/dashboard", items), "Dashboard");
  assert.equal(activeNavLabel("/assets", items), "Assets");
  assert.equal(activeNavLabel("/assets/abc123", items), "Assets");
  assert.equal(activeNavLabel("/admin/alerts", items), "Alerts");
  assert.equal(activeNavLabel("/admin", items), "Administration");
  assert.equal(activeNavLabel("/assetsx", items), null);
  assert.equal(activeNavLabel("/people", items), null);
});

test("invoices stay in the sidebar for asset or stock readers and off the phone tab bar", () => {
  const items = visibleNavItems(["assets.read", "inventory.read"], false);
  assert.ok(items.some((item) => item.to === "/invoices"));
  assert.ok(visibleNavItems(["inventory.read"], false).some((item) => item.to === "/invoices"));
  assert.ok(visibleNavItems(["assets.read"], false).some((item) => item.to === "/invoices"));
  assert.ok(!visibleNavItems(["people.read"], false).some((item) => item.to === "/invoices"));
  assert.ok(!mobileTabItems(items).some((item) => item.to === "/invoices"));
  assert.equal(activeNavLabel("/invoices", items), "Invoices");
  assert.equal(activeNavLabel("/invoices/abc", items), "Invoices");
});

test("Scan is visible with assets.read or inventory.read, and hidden without either", () => {
  assert.ok(visibleNavItems(["assets.read"], false).some((item) => item.to === "/scan"));
  assert.ok(visibleNavItems(["inventory.read"], false).some((item) => item.to === "/scan"));
  assert.ok(!visibleNavItems(["people.read"], false).some((item) => item.to === "/scan"));
  assert.equal(activeNavLabel("/scan", visibleNavItems(["assets.read"], false)), "Scan");
});

test("phone tab bar uses only visible items and caps at the limit", () => {
  const full = visibleNavItems(
    ["assets.read", "inventory.read", "discovery.read", "people.read", "support.read", "reports.read", "admin.access"],
    true,
  );
  assert.deepEqual(
    mobileTabItems(full).map((item) => item.to),
    ["/dashboard", "/assets", "/scan", "/inventory"],
  );
  assert.equal(mobileTabItems(full).length, MOBILE_TAB_LIMIT);

  const discoveryOnly = visibleNavItems(["discovery.read"], false);
  assert.deepEqual(mobileTabItems(discoveryOnly).map((item) => item.to), ["/dashboard", "/discovery"]);

  const nobody = visibleNavItems([], false);
  assert.deepEqual(mobileTabItems(nobody).map((item) => item.to), ["/dashboard"]);
  assert.ok(!mobileTabItems(full).some((item) => item.children));
});

test("sidebar sections group pages and turn Administration into its own section", () => {
  const all = visibleNavItems(
    ["assets.read", "inventory.read", "discovery.read", "people.read", "support.read", "reports.read", "admin.access"],
    false,
  );
  const sections = navSections(all);
  assert.deepEqual(
    sections.map((section) => section.key),
    ["overview", "catalog", "operations", "admin"],
  );
  assert.deepEqual(
    sections.find((section) => section.key === "catalog")?.items.map((item) => item.to),
    ["/assets", "/invoices", "/categories", "/locations", "/inventory"],
  );
  const admin = sections.find((section) => section.key === "admin")!;
  assert.ok(admin.items.some((item) => item.to === "/admin/users"));
  assert.ok(!admin.items.some((item) => item.to === "/admin/groups"));
});

test("sidebar sections drop empty groups", () => {
  const sections = navSections(visibleNavItems([], undefined));
  assert.deepEqual(sections.map((section) => section.key), ["overview"]);
});

test("phone back button goes from a detail page to its list, and nowhere else", () => {
  const items = visibleNavItems(
    ["assets.read", "inventory.read", "people.read", "admin.access"] as never,
    true,
  );
  assert.equal(mobileBackTarget("/assets/abc123", items), "/assets");
  assert.equal(mobileBackTarget("/assets/new", items), "/assets");
  assert.equal(mobileBackTarget("/assets/abc123/", items), "/assets");
  assert.equal(mobileBackTarget("/assets", items), null);
  assert.equal(mobileBackTarget("/dashboard", items), null);
  assert.equal(mobileBackTarget("/profile", items), null);
  assert.equal(mobileBackTarget("/admin/users", items), null);
  assert.equal(mobileBackTarget("/admin/users/abc123", items), "/admin/users");
  assert.equal(mobileBackTarget("/locations/abc123", items), "/locations");
  assert.equal(mobileBackTarget("/categories/abc123", items), "/categories");
});

test("budgets need reports.read and stay hidden from location-scoped people", () => {
  assert.ok(visibleNavItems(["reports.read"], true).some((item) => item.to === "/budgets"));
  assert.ok(!visibleNavItems(["assets.read"], true).some((item) => item.to === "/budgets"));
  assert.ok(!visibleNavItems(["reports.read"], true, true).some((item) => item.to === "/budgets"));
});

test("module pages show only while their company module is on (#86)", () => {
  const all = ["projects.read", "timesheets.approve", "assets.read"] as const;
  const paths = (features: Parameters<typeof visibleNavItems>[3]) =>
    visibleNavItems([...all], true, false, features).map((item) => item.to);
  assert.ok(!paths([]).includes("/projects"));
  assert.ok(!paths([]).includes("/mileage"));
  assert.ok(paths(["projects"]).includes("/projects"));
  assert.ok(paths(["mileage", "vehicles"]).includes("/vehicles"));
  assert.ok(paths(["mileage", "approvals"]).includes("/approvals"));
  // Approvals also need the permission.
  assert.ok(!visibleNavItems(["assets.read"], true, false, ["mileage", "approvals"]).some((item) => item.to === "/approvals"));
  // Projects need projects.read; mileage needs only the module.
  assert.ok(!visibleNavItems(["assets.read"], true, false, ["projects"]).some((item) => item.to === "/projects"));
  assert.ok(visibleNavItems(["assets.read"], true, false, ["mileage"]).some((item) => item.to === "/mileage"));
});

test("admin has a Features section", () => {
  assert.ok(ADMIN_SECTIONS.some((section) => section.to === "/admin/features"));
});

test("core module switches hide their pages; no features list means the defaults", () => {
  const perms = ["assets.read", "inventory.read", "reports.read", "support.read"] as const;
  const defaults = visibleNavItems([...perms], true).map((item) => item.to);
  assert.ok(defaults.includes("/invoices") && defaults.includes("/inventory") && defaults.includes("/reports"));
  const without = visibleNavItems([...perms], true, false, ["inventory", "support"]).map((item) => item.to);
  assert.ok(!without.includes("/invoices"));
  assert.ok(!without.includes("/reports") && !without.includes("/budgets"));
  assert.ok(without.includes("/inventory") && without.includes("/assets"));
});

test("My equipment is visible to every signed-in person and Approvals shows for assets.assign", () => {
  assert.ok(visibleNavItems([], false).some((item) => item.to === "/my-equipment"));
  assert.ok(visibleNavItems(["assets.assign"], false, false, []).some((item) => item.to === "/approvals"));
  assert.equal(activeNavLabel("/my-equipment", visibleNavItems([], false)), "My equipment");
});
