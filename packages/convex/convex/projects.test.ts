/// <reference types="vite/client" />
import { DEFAULT_FEATURES, formatMinutes, parseDuration, rateOn, reimbursementMinor, tripDistance, effectiveFeatures, vehicleServiceDue } from "@itam/shared";
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { ROUTE_LIMITS } from "./mileageRoute";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./http.ts",
  "!./entra.ts",
]);

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const CLIENT_B = "33333333-3333-4333-8333-333333333333";
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TECH_GROUP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VIEWER_GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const MANAGER_GROUP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const INVENTORY_GROUP = "abababab-abab-4aba-8aba-abababababab";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TECH_OID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const VIEWER_OID = "12121212-1212-4212-8212-121212121212";
const MANAGER_OID = "34343434-3434-4434-8434-343434343434";
const INVENTORY_OID = "56565656-5656-4565-8565-565656565657";
const OTHER_OID = "56565656-5656-4565-8565-565656565656";

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-admin",
    entraObjectId: ADMIN_OID,
    entraTenantId: TENANT_A,
    displayName: "Ada Admin",
    groupIds: [ADMIN_GROUP],
    source: "graph",
  });
  await t.mutation(internal.tenants.provision, {
    name: "Northwind",
    slug: "northwind",
    entraDirectoryId: TENANT_B,
    clientId: CLIENT_B,
    clientSecret: "northwind-secret",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-other",
    entraObjectId: OTHER_OID,
    entraTenantId: TENANT_B,
    displayName: "Bea North",
    groupIds: [],
    source: "graph",
  });
  const admin = t.withIdentity({ subject: "ba-admin" });
  const other = t.withIdentity({ subject: "ba-other" });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: TECH_GROUP,
    roleKey: "tech",
  });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: VIEWER_GROUP,
    roleKey: "viewer",
  });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: MANAGER_GROUP,
    roleKey: "manager",
  });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: INVENTORY_GROUP,
    roleKey: "inventory",
  });
  const viewer = await syncRole(t, {
    betterAuthUserId: "ba-viewer",
    entraObjectId: VIEWER_OID,
    displayName: "Vera Viewer",
    groupIds: [VIEWER_GROUP],
  });
  const tech = await syncRole(t, {
    betterAuthUserId: "ba-tech",
    entraObjectId: TECH_OID,
    displayName: "Theo Tech",
    groupIds: [TECH_GROUP],
  });
  const manager = await syncRole(t, {
    betterAuthUserId: "ba-manager",
    entraObjectId: MANAGER_OID,
    displayName: "Mia Manager",
    groupIds: [MANAGER_GROUP],
  });
  const inventory = await syncRole(t, {
    betterAuthUserId: "ba-inventory",
    entraObjectId: INVENTORY_OID,
    displayName: "Ivy Inventory",
    groupIds: [INVENTORY_GROUP],
  });
  const adminAccess = await admin.query(api.authz.getMyAccess, {});
  const otherAccess = await other.query(api.authz.getMyAccess, {});
  const viewerAccess = await viewer.query(api.authz.getMyAccess, {});
  if (!adminAccess.company || !otherAccess.company || !viewerAccess.user) {
    throw new Error("Test companies were not ready.");
  }
  return {
    t,
    admin,
    other,
    viewer,
    tech,
    manager,
    inventory,
    companyA: adminAccess.company.id,
    companyB: otherAccess.company.id,
    viewerId: viewerAccess.user.id,
  };
}

async function syncRole(
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  args: {
    betterAuthUserId: string;
    entraObjectId: string;
    groupIds: string[];
    displayName: string;
  },
) {
  await t.mutation(internal.authz.applyDirectorySync, {
    ...args,
    entraTenantId: TENANT_A,
    source: "graph",
  });
  return t.withIdentity({ subject: args.betterAuthUserId });
}



async function makeAsset(
  client: Awaited<ReturnType<typeof boot>>["admin"],
  args: {
    assetTag: string;
    categoryId?: Awaited<ReturnType<typeof makeCategory>>;
    purchaseCostMinor?: number;
    purchaseDate?: number;
    costCenter?: string;
  },
) {
  const categoryId = args.categoryId ?? (await makeCategory(client, `${args.assetTag} category`));
  const created = await client.mutation(api.assets.create, {
    assetTag: args.assetTag,
    categoryId,
    name: args.assetTag,
    condition: "good",
    status: "in_stock",
    serials: [],
    customFields: [],
    ...(args.purchaseCostMinor !== undefined ? { purchaseCostMinor: args.purchaseCostMinor, purchaseCurrency: "USD" } : {}),
    ...(args.purchaseDate !== undefined ? { purchaseDate: args.purchaseDate } : {}),
    ...(args.costCenter ? { costCenter: args.costCenter } : {}),
  });
  return created.assetId;
}

async function makeCategory(client: Awaited<ReturnType<typeof boot>>["admin"], name: string) {
  return (await client.mutation(api.categories.create, { name, kind: "asset" })).categoryId;
}

const ALL_MODULES = ["projects", "projectTasks", "projectCosts", "mileage", "timeLog", "approvals", "vehicles"] as const;

async function enable(client: Awaited<ReturnType<typeof boot>>["admin"], enabled: Array<(typeof ALL_MODULES)[number]> = [...ALL_MODULES]) {
  await client.mutation(api.companyModules.save, {
    // The default-on core modules stay on unless a test turns them off.
    enabled: [...DEFAULT_FEATURES, ...enabled],
    distanceUnit: "mi",
    entriesNeedProject: false,
    laborRateMinor: 6000,
    laborCurrency: "USD",
  });
}

describe("projects and mileage helpers", () => {
  test("distance, rates, durations and module parents", () => {
    expect(tripDistance({ distance: 12.34, roundTrip: true })).toEqual({ ok: true, oneWay: 12.3, total: 24.6 });
    expect(tripDistance({ odometerStart: 1000, odometerEnd: 1042.5, roundTrip: false })).toEqual({ ok: true, oneWay: 42.5, total: 42.5 });
    expect(tripDistance({ odometerStart: 1000, odometerEnd: 900, roundTrip: false }).ok).toBe(false);
    expect(tripDistance({ odometerStart: 1000, roundTrip: false }).ok).toBe(false);
    // Stops: one distance per leg, summed; odometer readings win over legs.
    expect(tripDistance({ legs: [4.2, 3, 7.35], roundTrip: false })).toEqual({ ok: true, oneWay: 14.6, total: 14.6 });
    expect(tripDistance({ legs: [5, 5], roundTrip: true })).toEqual({ ok: true, oneWay: 10, total: 20 });
    expect(tripDistance({ legs: [5, null], roundTrip: false }).ok).toBe(false);
    expect(tripDistance({ odometerStart: 100, odometerEnd: 130, legs: [1, 2], roundTrip: false })).toEqual({ ok: true, oneWay: 30, total: 30 });
    expect(reimbursementMinor(24.6, 72.5)).toBe(1784);
    const rates = [
      { unit: "mi" as const, currency: "USD", rateMinor: 67, effectiveFrom: "2025-01-01" },
      { unit: "mi" as const, currency: "USD", rateMinor: 70, effectiveFrom: "2026-01-01" },
      { unit: "km" as const, currency: "CAD", rateMinor: 72, effectiveFrom: "2026-01-01" },
    ];
    expect(rateOn(rates, "mi", "2025-12-31")?.rateMinor).toBe(67);
    expect(rateOn(rates, "mi", "2026-03-01")?.rateMinor).toBe(70);
    expect(rateOn(rates, "km", "2025-06-01")).toBeNull();
    expect(parseDuration("1:30")).toBe(90);
    expect(parseDuration("1.5")).toBe(90);
    expect(parseDuration("45m")).toBe(45);
    expect(parseDuration("2h 15m")).toBe(135);
    expect(parseDuration("25:00")).toBeNull();
    expect(formatMinutes(135)).toBe("2:15");
    const noCore = [...DEFAULT_FEATURES];
    expect(effectiveFeatures(["projectTasks", "vehicles", "approvals"], noCore)).toEqual([]);
    expect(effectiveFeatures(["projects", "projectTasks", "mileage", "vehicles"], noCore)).toEqual(["projects", "projectTasks", "mileage", "vehicles"]);
    expect(effectiveFeatures([], [])).toEqual([...DEFAULT_FEATURES]);
    expect(vehicleServiceDue({ odometer: 15200, serviceIntervalDistance: 5000, lastServiceOdometer: 10000 }, "2026-11-01").due).toBe(true);
    expect(vehicleServiceDue({ serviceIntervalMonths: 6, lastServiceDay: "2026-06-01" }, "2026-11-30").due).toBe(false);
    expect(vehicleServiceDue({ serviceIntervalMonths: 6, lastServiceDay: "2026-05-01" }, "2026-11-30").due).toBe(true);
  });
});

describe("company modules (#86)", () => {
  test("modules are off by default and the server rejects them", async () => {
    const { admin, tech } = await boot();
    expect((await admin.query(api.companyModules.mine, {})).features).toEqual([...DEFAULT_FEATURES]);
    await expect(admin.query(api.projects.list, {})).rejects.toThrow(/turned off/);
    await expect(tech.mutation(api.mileage.create, { day: "2026-11-01", distance: 10, roundTrip: false, purpose: "Site visit" })).rejects.toThrow(
      /turned off/,
    );
    await expect(tech.mutation(api.companyModules.save, { enabled: ["projects"], distanceUnit: "mi", entriesNeedProject: false, laborRateMinor: null, laborCurrency: null })).rejects.toThrow(
      /admin.access/,
    );
    await enable(admin, ["projects"]);
    expect((await tech.query(api.companyModules.mine, {})).features).toEqual([...DEFAULT_FEATURES, "projects"]);
    expect((await admin.query(api.projects.list, {})).projects).toEqual([]);
  });

  test("turning a module off keeps its data", async () => {
    const { admin } = await boot();
    await enable(admin);
    const { projectId } = await admin.mutation(api.projects.create, { name: "Laptop refresh", status: "active", members: [], locationIds: [] });
    await enable(admin, []);
    await expect(admin.query(api.projects.get, { projectId })).rejects.toThrow(/turned off/);
    await enable(admin);
    expect((await admin.query(api.projects.get, { projectId })).project.name).toBe("Laptop refresh");
  });
});

describe("projects (#87, #88, #89, #94)", () => {
  test("create, permissions, tenant isolation, codes", async () => {
    const { admin, viewer, other, tech } = await boot();
    await enable(admin);
    const { projectId } = await tech.mutation(api.projects.create, {
      name: "Office move",
      code: "move 2026",
      status: "planned",
      members: [],
      locationIds: [],
    });
    const got = await viewer.query(api.projects.get, { projectId });
    expect(got.project.code).toBe("MOVE-2026");
    expect(got.canEdit).toBe(false);
    await expect(viewer.mutation(api.projects.setStatus, { projectId, status: "active" })).rejects.toThrow(/projects.write/);
    await expect(
      admin.mutation(api.projects.create, { name: "Other", code: "MOVE-2026", status: "planned", members: [], locationIds: [] }),
    ).rejects.toThrow(/already uses/);
    await enable(other).catch(() => null);
    await expect(other.query(api.projects.get, { projectId })).rejects.toThrow();
    await admin.mutation(api.projects.setStatus, { projectId, status: "done" });
    const list = await admin.query(api.projects.list, { status: "open" });
    expect(list.projects).toEqual([]);
  });

  test("tasks: assignee ticks off, my tasks lists it", async () => {
    const { admin, tech } = await boot();
    await enable(admin);
    const techAccess = await tech.query(api.authz.getMyAccess, {});
    const { projectId } = await admin.mutation(api.projects.create, { name: "Rollout", status: "active", members: [], locationIds: [] });
    const { taskId } = await admin.mutation(api.projects.addTask, { projectId, title: "Image laptops", assigneeUserId: techAccess.user!.id });
    await admin.mutation(api.projects.addTask, { projectId, title: "Ship" });
    expect((await tech.query(api.projects.myTasks, {})).tasks.map((task) => task.title)).toEqual(["Image laptops"]);
    await tech.mutation(api.projects.setTaskDone, { taskId, done: true });
    expect((await tech.query(api.projects.myTasks, {})).tasks).toEqual([]);
    const tasks = await admin.query(api.projects.tasks, { projectId });
    expect(tasks.tasks.map((task) => [task.title, task.done])).toEqual([
      ["Image laptops", true],
      ["Ship", false],
    ]);
  });

  test("costs: invoice, assets, stock, approved mileage and labor; replaced assets skipped", async () => {
    const { t, admin, manager } = await boot();
    await enable(admin);
    await admin.mutation(api.mileage.addRate, { unit: "mi", currency: "USD", rateMinor: 70, effectiveFrom: "2026-01-01" });
    const { projectId } = await admin.mutation(api.projects.create, {
      name: "Refresh",
      status: "active",
      members: [],
      locationIds: [],
      budgetMinor: 200000,
      budgetCurrency: "USD",
    });
    const deployed = await makeAsset(admin, { assetTag: "LT-1", purchaseCostMinor: 120000 });
    const replaced = await makeAsset(admin, { assetTag: "LT-0", purchaseCostMinor: 90000 });
    await admin.mutation(api.projects.link, { projectId, kind: "asset", targetId: deployed, assetRole: "deployed" });
    await admin.mutation(api.projects.link, { projectId, kind: "asset", targetId: replaced, assetRole: "replaced" });
    const location = await admin.mutation(api.locations.create, { name: "Cage", kind: "room", code: "CAGE" });
    const item = await admin.mutation(api.stock.create, { sku: "dock", name: "Dock", unitCostMinor: 15000, unitCurrency: "USD" });
    await admin.mutation(api.stock.move, { stockItemId: item.stockItemId, movementType: "receipt", quantity: 5, toLocationId: location.locationId });
    await admin.mutation(api.stock.move, {
      stockItemId: item.stockItemId,
      movementType: "issue",
      quantity: 2,
      fromLocationId: location.locationId,
      projectId,
    });
    const trip = await manager.mutation(api.mileage.create, { day: "2026-03-02", distance: 50, roundTrip: true, purpose: "Install", projectId });
    expect(trip.status).toBe("draft");
    await manager.mutation(api.timeEntries.create, { day: "2026-03-02", minutes: 120, billable: true, projectId, submit: true });
    let costs = await admin.query(api.projects.costs, { projectId });
    expect(costs.totals).toEqual([{ currency: "USD", amountMinor: 120000 + 30000 }]);
    await admin.mutation(api.mileage.decide, { tripIds: [trip.tripId], decision: "approve" });
    const queue = await admin.query(api.approvals.queue, {});
    expect(queue.entries?.length).toBe(1);
    await admin.mutation(api.timeEntries.decide, { entryIds: queue.entries!.map((entry) => entry.id), decision: "approve" });
    costs = await admin.query(api.projects.costs, { projectId });
    // 100 mi round trip at 70c = 7000; 2h at 60.00 = 12000.
    expect(costs.totals).toEqual([{ currency: "USD", amountMinor: 120000 + 30000 + 7000 + 12000 }]);
    expect(costs.remainingMinor).toBe(200000 - 169000);
    vi.useFakeTimers();
    try {
      await admin.mutation(api.stock.setUnitCost, { stockItemId: item.stockItemId, unitCostMinor: 18000, unitCurrency: "USD" });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect((await admin.query(api.projects.costs, { projectId })).remainingMinor).toBe(25000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("core module switches (#86)", () => {
  test("a core module that is off takes its permissions away and closes its functions", async () => {
    const { admin, manager } = await boot();
    expect((await manager.query(api.authz.getMyAccess, {})).permissions).toContain("inventory.read");
    await admin.mutation(api.companyModules.save, {
      enabled: DEFAULT_FEATURES.filter((feature) => feature !== "inventory" && feature !== "invoices"),
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    const access = await manager.query(api.authz.getMyAccess, {});
    expect(access.permissions).not.toContain("inventory.read");
    expect(access.permissions).not.toContain("inventory.write");
    expect(access.permissions).toContain("assets.read");
    await expect(manager.query(api.stock.list, {})).rejects.toThrow(/inventory.read/);
    await expect(admin.query(api.invoices.search, { query: "" })).rejects.toThrow(/turned off/);
    await expect(admin.mutation(api.dataExports.start, { kind: "stock" })).rejects.toThrow();
    const settings = await admin.query(api.companyModules.settings, {});
    expect(settings.modules.find((row) => row.key === "inventory")?.enabled).toBe(false);
    expect(settings.modules.find((row) => row.key === "assets" as never)).toBeUndefined();
  });
});

describe("mileage and approvals (#90, #91, #93)", () => {
  test("own trips only, rates kept, locked after approval, approver reject reopens", async () => {
    const { admin, tech, viewer } = await boot();
    await enable(admin);
    await admin.mutation(api.mileage.addRate, { unit: "mi", currency: "USD", rateMinor: 67, effectiveFrom: "2025-01-01" });
    const trip = await tech.mutation(api.mileage.create, { day: "2026-02-10", odometerStart: 100, odometerEnd: 112.4, roundTrip: false, purpose: "Visit" });
    await admin.mutation(api.mileage.addRate, { unit: "mi", currency: "USD", rateMinor: 99, effectiveFrom: "2026-01-01" });
    let got = await tech.query(api.mileage.get, { tripId: trip.tripId });
    expect(got.trip.distance).toBe(12.4);
    expect(got.trip.reimbursementMinor).toBe(Math.round(12.4 * 67));
    await expect(viewer.query(api.mileage.get, { tripId: trip.tripId })).rejects.toThrow(/not found/);
    await expect(viewer.query(api.mileage.list, { who: "all" })).rejects.toThrow(/timesheets.approve/);
    await tech.mutation(api.mileage.decide, { tripIds: [trip.tripId], decision: "submit" });
    await expect(tech.mutation(api.mileage.decide, { tripIds: [trip.tripId], decision: "approve" })).rejects.toThrow(/timesheets.approve/);
    await admin.mutation(api.mileage.decide, { tripIds: [trip.tripId], decision: "approve" });
    await expect(tech.mutation(api.mileage.remove, { tripId: trip.tripId })).rejects.toThrow(/locked/);
    await admin.mutation(api.mileage.decide, { tripIds: [trip.tripId], decision: "reject", reason: "Wrong day" });
    got = await tech.query(api.mileage.get, { tripId: trip.tripId });
    expect(got.trip.status).toBe("rejected");
    expect(got.can.edit).toBe(true);
    await tech.mutation(api.mileage.remove, { tripId: trip.tripId });
  });

  test("approvals off: saved trips count at once; vehicle odometer follows trips", async () => {
    const { admin, tech } = await boot();
    await enable(admin, ["mileage", "vehicles"]);
    const { vehicleId } = await tech.mutation(api.vehicles.save, { name: "My car", ownership: "personal", odometer: 5000 });
    const first = await tech.mutation(api.mileage.create, {
      day: "2026-04-01",
      vehicleId,
      odometerStart: 5000,
      odometerEnd: 5030,
      roundTrip: false,
      purpose: "Branch",
    });
    expect(first.status).toBe("approved");
    expect(first.rateMissing).toBe(true);
    const second = await tech.mutation(api.mileage.create, {
      day: "2026-04-02",
      vehicleId,
      odometerStart: 4990,
      odometerEnd: 5010,
      roundTrip: false,
      purpose: "Branch",
    });
    expect(second.warning).toMatch(/below the last reading/);
    expect((await tech.query(api.vehicles.get, { vehicleId })).vehicle.odometer).toBe(5030);
    await expect(tech.mutation(api.vehicles.save, { name: "Van", ownership: "company" })).rejects.toThrow(/approvers/);
  });

  test("location addresses and trip places (#103)", async () => {
    const { admin, tech } = await boot();
    const { locationId } = await admin.mutation(api.locations.create, {
      name: "Chicago office",
      kind: "office",
      address: "  200 W Madison St\n Chicago,   IL 60606 ",
    });
    const listed = (await admin.query(api.locations.list, {})).locations.find((row) => row.id === locationId);
    expect(listed?.address).toBe("200 W Madison St, Chicago, IL 60606");
    // Omitting the address keeps it (older phones); "" clears it.
    await admin.mutation(api.locations.update, { locationId, name: "Chicago HQ", kind: "office" });
    expect((await admin.query(api.locations.list, {})).locations.find((row) => row.id === locationId)?.address).toBe(
      "200 W Madison St, Chicago, IL 60606",
    );
    await expect(admin.mutation(api.locations.update, { locationId, name: "Chicago HQ", kind: "office", address: "x".repeat(301) })).rejects.toThrow(
      /300 characters/,
    );
    await expect(tech.query(api.mileage.places, {})).rejects.toThrow(/turned off/);
    await enable(admin);
    const { places } = await tech.query(api.mileage.places, {});
    expect(places.find((row) => row.id === locationId)).toMatchObject({ name: "Chicago HQ", address: "200 W Madison St, Chicago, IL 60606" });
    await admin.mutation(api.locations.update, { locationId, name: "Chicago HQ", kind: "office", address: "" });
    expect((await tech.query(api.mileage.places, {})).places.find((row) => row.id === locationId)?.address).toBeNull();
  });

  test("driving distance from Apple Maps (#103)", async () => {
    const { t, admin, tech, manager } = await boot();
    const { locationId } = await admin.mutation(api.locations.create, { name: "HQ", kind: "office", address: "200 W Madison St, Chicago" });
    const places = [{ locationId }, { text: "  O'Hare   Airport " }];
    await expect(tech.action(api.mileageRoute.drivingDistance, { places })).rejects.toThrow(/turned off/);
    await enable(admin);
    for (const key of ["ITAM_APPLE_MAPS_TEAM_ID", "ITAM_APPLE_MAPS_KEY_ID", "ITAM_APPLE_MAPS_PRIVATE_KEY"]) delete process.env[key];
    expect((await tech.query(api.mileage.config, {})).drivingDistance).toBe(false);
    expect(await tech.action(api.mileageRoute.drivingDistance, { places })).toMatchObject({ ok: false, reason: "not_configured" });
    await expect(tech.action(api.mileageRoute.drivingDistance, { places: [{ locationId }] })).rejects.toThrow(/start, an end/);
    await expect(tech.action(api.mileageRoute.drivingDistance, { places: [{ locationId }, { text: " " }] })).rejects.toThrow(/every place/);

    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    process.env.ITAM_APPLE_MAPS_TEAM_ID = "TEAM123456";
    process.env.ITAM_APPLE_MAPS_KEY_ID = "KEY1234567";
    process.env.ITAM_APPLE_MAPS_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\\n${btoa(String.fromCharCode(...der))}\\n-----END PRIVATE KEY-----`;
    const asked: Array<[string | null, string | null]> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/token") return Response.json({ accessToken: "access", expiresInSeconds: 1800 });
      asked.push([url.searchParams.get("origin"), url.searchParams.get("destination")]);
      return Response.json({ routes: [{ distanceMeters: 27_358.848 }] });
    }) as typeof fetch;
    try {
      expect((await tech.query(api.mileage.config, {})).drivingDistance).toBe(true);
      expect(await tech.action(api.mileageRoute.drivingDistance, { places })).toEqual({ ok: true, unit: "mi", legs: [17] });
      // A location sends its address, typed text is tidied.
      expect(asked).toEqual([["200 W Madison St, Chicago", "O'Hare Airport"]]);

      // Rate limits count Apple calls (legs) per person per hour; a refused request counts nothing and calls nothing.
      const techAccess = await tech.query(api.authz.getMyAccess, {});
      const userId = techAccess!.user!.id as never;
      const tenantId = techAccess!.company!.id as never;
      expect(await t.mutation(internal.mileageRoute.spendRouteBudget, { userId, tenantId, calls: ROUTE_LIMITS.userPerHour - 3 })).toEqual({ ok: true }); // 1 used above
      expect(await tech.action(api.mileageRoute.drivingDistance, { places })).toMatchObject({ ok: true });
      const limited = await tech.action(api.mileageRoute.drivingDistance, { places: [places[0]!, places[1]!, places[0]!] });
      expect(limited).toMatchObject({ ok: false, reason: "rate_limited" });
      expect(asked).toHaveLength(2);
      expect(await tech.action(api.mileageRoute.drivingDistance, { places })).toMatchObject({ ok: true });
      expect(await tech.action(api.mileageRoute.drivingDistance, { places })).toMatchObject({ ok: false, reason: "rate_limited" });
      // Another person still has their own hour.
      expect(await manager.action(api.mileageRoute.drivingDistance, { places })).toMatchObject({ ok: true });
    } finally {
      globalThis.fetch = realFetch;
      for (const key of ["ITAM_APPLE_MAPS_TEAM_ID", "ITAM_APPLE_MAPS_KEY_ID", "ITAM_APPLE_MAPS_PRIVATE_KEY"]) delete process.env[key];
    }
  });

  test("exports need the module and timesheets.approve", async () => {
    const { admin, tech } = await boot();
    await expect(admin.mutation(api.dataExports.start, { kind: "mileage" })).rejects.toThrow(/turned off/);
    await enable(admin);
    await expect(tech.mutation(api.dataExports.start, { kind: "mileage" })).rejects.toThrow(/cannot export/);
    const { jobId } = await admin.mutation(api.dataExports.start, { kind: "mileage", period: "2026-03" });
    expect(jobId).toBeTruthy();
  });
});

test("budget dashboard includes the 201st project and its 2001st labor charge", async () => {
  const { admin, t, companyA, viewerId } = await boot();
  await enable(admin);
  const projectId = await t.run(async (ctx) => {
    const now = Date.now();
    const base = { tenantId: companyA, name: "Refresh", status: "active" as const, isArchived: false,
      members: [], locationIds: [], searchText: "refresh",
      createdByUserId: viewerId, createdAt: now, updatedAt: now };
    for (let i = 0; i < 200; i++) await ctx.db.insert("projects", base);
    const id = await ctx.db.insert("projects", { ...base, budgetMinor: 2000, budgetCurrency: "USD" });
    for (let i = 0; i < 2001; i++) {
      await ctx.db.insert("timeEntries", {
        tenantId: companyA, projectId: id, day: "2026-03-02", personName: "Tech", minutes: 1,
        billable: true, currency: "USD", costMinor: 1, status: "approved",
        createdByUserId: viewerId, createdAt: now, updatedAt: now,
      });
    }
    return id;
  });
  vi.useFakeTimers();
  try {
    await t.mutation(internal.rollups.costs, { id: projectId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await t.run(ctx => ctx.db.get(projectId)))?.costLines).toMatchObject([{ count: 2001, amountMinor: 2001 }]);
  } finally {
    vi.useRealTimers();
  }
  expect((await admin.query(api.projects.costs, { projectId })).remainingMinor).toBe(-1);
  expect((await admin.query(api.projects.overBudget, {})).projects).toMatchObject([{ id: projectId, spentMinor: 2001 }]);
});

test("reconciliation restarts after edits and publishes only complete cost totals", async () => {
  const { t, admin, manager } = await boot();
  await enable(admin);
  const { projectId } = await admin.mutation(api.projects.create, {
    name: "Rebuild", status: "active", members: [], locationIds: [],
  });
  const entry = await manager.mutation(api.timeEntries.create, {
    day: "2026-03-02", minutes: 60, billable: true, projectId, submit: true,
  });
  vi.useFakeTimers();
  try {
    await t.mutation(internal.rollups.costs, { id: projectId });
    await admin.mutation(api.timeEntries.decide, { entryIds: [entry.entryId], decision: "approve" });
    const read = () => t.run(async ctx => (await ctx.db.get(projectId))?.costLines);
    expect(await read()).toMatchObject([{ source: "labor", amountMinor: 6000 }]);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await read()).toMatchObject([{ source: "labor", amountMinor: 6000 }]);
    await t.run(ctx => ctx.db.patch(projectId, { costLines: [] }));
    await t.mutation(internal.rollups.sweep, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await read()).toMatchObject([{ source: "labor", amountMinor: 6000 }]);
  } finally {
    vi.useRealTimers();
  }
});

test("unlink during a pending price refresh cannot leave a phantom asset cost", async () => {
  const { t, admin } = await boot();
  await enable(admin);
  const { projectId } = await admin.mutation(api.projects.create, {
    name: "Refresh race", status: "active", members: [], locationIds: [],
  });
  const assetId = await makeAsset(admin, { assetTag: "PRICE-1", purchaseCostMinor: 10000 });
  const { linkId } = await admin.mutation(api.projects.link, { projectId, kind: "asset", targetId: assetId });
  vi.useFakeTimers();
  try {
    // The source price has committed, but the related-project lookup has not run yet.
    await t.run(ctx => ctx.db.patch(assetId, { purchaseCostMinor: 16000 }));
    await admin.mutation(api.projects.unlink, { linkId });
    expect((await admin.query(api.projects.costs, { projectId })).totals).toEqual([]);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await t.run(ctx => ctx.db.get(projectId)))?.costLines).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});
