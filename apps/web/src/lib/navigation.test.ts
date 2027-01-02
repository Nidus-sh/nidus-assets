import assert from "node:assert/strict";
import test from "node:test";
import {
  ADMIN_HUBS,
  ADMIN_SECTIONS,
  NAV_ITEMS,
  adminGroupsForSso,
  adminHubForPath,
  adminLandingPath,
  activeNavLabel,
  adminSectionsForSso,
  isSsoOnlyAdminPath,
  mobileBackTarget,
  MOBILE_TAB_LIMIT,
  mobileTabItems,
  navSections,
  routeBreadcrumbs,
  visibleNavItems,
} from "./navigation.ts";

const ALWAYS_VISIBLE = [
  "/admin/users",
  "/admin/integrations",
  "/admin/alerts",
  "/admin/automation",
  "/admin/features",
  "/admin/billing",
  "/admin/finance",
  "/admin/ai",
  "/admin/api",
  "/admin/audit",
  "/admin/branding",
  "/admin/templates",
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

test("admin landing opens Workspace General (Branding)", () => {
  assert.equal(adminLandingPath(false), "/admin/branding");
  assert.equal(adminLandingPath(true), "/admin/branding");
  assert.equal(adminLandingPath(undefined), "/admin/branding");
});

test("admin hubs group all 16 admin routes into 3 categories plus feedback", () => {
  const sso = adminGroupsForSso(true);
  assert.deepEqual(
    sso.groups.map((g) => g.label),
    ["Workspace", "Access & security", "Connections"],
  );
  const allSsoPaths = [
    ...sso.groups.flatMap((g) => g.hubs.flatMap((h) => h.tabs.map((t) => t.to))),
    ...sso.footer.flatMap((h) => h.tabs.map((t) => t.to)),
  ];
  assert.equal(allSsoPaths.length, ADMIN_SECTIONS.length);
  for (const section of ADMIN_SECTIONS) {
    assert.ok(allSsoPaths.includes(section.to), `missing ${section.to} in ADMIN_HUBS`);
  }

  const nonSso = adminGroupsForSso(false);
  const accessHub = nonSso.groups.find((g) => g.key === "access")?.hubs.find((h) => h.id === "access");
  assert.deepEqual(
    accessHub?.tabs.map((t) => t.to),
    ["/admin/users", "/admin/owner-recovery"],
  );

  const userDetail = adminHubForPath("/admin/users/u1", true);
  assert.equal(userDetail.hub.id, "access");
  assert.equal(userDetail.activeTab.to, "/admin/users");
  assert.equal(userDetail.isDetail, true);

  assert.equal(ADMIN_HUBS.length, 8);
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
      "/admin/automation",
      "/admin/features",
      "/admin/billing",
      "/admin/finance",
      "/admin/ai",
      "/admin/api",
      "/admin/audit",
      "/admin/branding",
      "/admin/templates",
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

test("sidebar sections omit Administration and Inbox while search flags expose both", () => {
  const all = visibleNavItems(
    ["notifications.read", "assets.read", "inventory.read", "discovery.read", "people.read", "support.read", "reports.read", "admin.access"],
    false,
  );
  const sections = navSections(all);
  assert.deepEqual(
    sections.map((section) => section.key),
    ["overview", "catalog", "operations"],
  );
  assert.ok(!sections.some((section) => section.items.some((item) => item.to === "/inbox")));
  assert.deepEqual(
    sections.find((section) => section.key === "catalog")?.items.map((item) => item.to),
    ["/assets", "/components", "/invoices", "/vendors", "/categories", "/locations", "/inventory"],
  );

  const forSearch = navSections(all, { includeAdmin: true, includeInbox: true });
  assert.ok(forSearch.some((section) => section.items.some((item) => item.to === "/inbox")));
  const admin = forSearch.find((section) => section.key === "admin")!;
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

test("sidebar icons are distinct across top-level nav items and across admin sections", () => {
  const navIcons = NAV_ITEMS.map((item) => item.icon);
  assert.equal(new Set(navIcons).size, navIcons.length);

  const adminIcons = ADMIN_SECTIONS.map((section) => section.icon);
  assert.equal(new Set(adminIcons).size, adminIcons.length);
});

test("routeBreadcrumbs resolves top-level, detail, admin, and standalone routes cleanly", () => {
  const items = visibleNavItems(
    ["assets.read", "inventory.read", "people.read", "admin.access"] as never,
    false,
  );
  assert.deepEqual(routeBreadcrumbs("/dashboard", items), [{ label: "Dashboard" }]);
  assert.deepEqual(routeBreadcrumbs("/assets", items), [{ label: "Assets" }]);
  assert.deepEqual(routeBreadcrumbs("/assets/new", items), [
    { label: "Assets", to: "/assets" },
    { label: "New asset" },
  ]);
  assert.deepEqual(routeBreadcrumbs("/assets/abc123", items), [
    { label: "Assets", to: "/assets" },
    { label: "Asset details" },
  ]);
  assert.deepEqual(routeBreadcrumbs("/people/directory/p1", items), [
    { label: "People", to: "/people" },
    { label: "Person details" },
  ]);
  assert.deepEqual(routeBreadcrumbs("/admin/alerts", items, { adminLanding: "/admin/users" }), [
    { label: "Administration", to: "/admin/users" },
    { label: "Alerts" },
  ]);
  assert.deepEqual(routeBreadcrumbs("/admin/users/u1", items, { adminLanding: "/admin/users" }), [
    { label: "Administration", to: "/admin/users" },
    { label: "Users", to: "/admin/users" },
    { label: "User details" },
  ]);
  assert.deepEqual(routeBreadcrumbs("/purchase-orders", items), [
    { label: "Invoices", to: "/invoices" },
    { label: "Purchase orders" },
  ]);
  assert.deepEqual(routeBreadcrumbs("/profile", items), [{ label: "Profile" }]);
  assert.deepEqual(routeBreadcrumbs("/admin", visibleNavItems([], false)), [{ label: "Administration" }]);
});
