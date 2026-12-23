/// <reference types="vite/client" />
import {
  addUtcMonths,
  bookValueMinor,
  effectiveDepreciationMonths,
  fiscalYearOf,
  fiscalYearRange,
} from "@itam/shared";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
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

describe("fiscal (#70)", () => {
  test("leased, rented and vendor-managed assets have no book value and stay out of totals", async () => {
    const { admin } = await boot();
    const printers = await makeCategory(admin, "Printers");
    const purchaseDate = addUtcMonths(Date.now(), -12);
    const owned = await makeAsset(admin, { assetTag: "PRN-1", categoryId: printers, purchaseCostMinor: 360000, purchaseDate });
    const leased = (
      await admin.mutation(api.assets.create, {
        assetTag: "PRN-2",
        categoryId: printers,
        name: "PRN-2",
        condition: "good",
        status: "in_stock",
        serials: [],
        customFields: [],
        purchaseCostMinor: 500000,
        purchaseCurrency: "USD",
        purchaseDate,
        ownership: "leased",
      })
    ).assetId;

    expect((await admin.query(api.assets.get, { assetId: owned }))).toMatchObject({ ownership: "owned", bookValueMinor: 240000 });
    let detail = await admin.query(api.assets.get, { assetId: leased });
    expect(detail).toMatchObject({ ownership: "leased", ownershipLabel: "Leased", bookValueMinor: null });

    const dash = await admin.query(api.reporting.dashboard, {});
    expect(dash.financial?.notOwnedCount).toBe(1);
    expect(dash.financial?.currencies).toEqual([{ currency: "USD", bookValueMinor: 240000, costMinor: 360000, assetCount: 1 }]);
    const report = await admin.query(api.reporting.exportDocument, { family: "financial", filters: {}, format: "excel" });
    expect(report.body).toContain("Not owned");
    expect(report.body).toContain("Leased, rented or vendor-managed (not depreciated): 1.");

    // An edit that leaves ownership out (older apps) keeps it.
    const edit = {
      assetId: leased,
      assetTag: "PRN-2",
      categoryId: printers,
      name: "Front desk printer",
      condition: "good" as const,
      status: "in_stock" as const,
      purchaseCostMinor: 500000,
      purchaseCurrency: "USD",
      purchaseDate,
      serials: [],
      customFields: [],
    };
    await admin.mutation(api.assets.update, edit);
    expect((await admin.query(api.assets.get, { assetId: leased }))?.ownership).toBe("leased");

    // Bought out: owned again, stored as unset, and depreciating.
    await admin.mutation(api.assets.update, { ...edit, ownership: "owned" });
    detail = await admin.query(api.assets.get, { assetId: leased });
    expect(detail).toMatchObject({ ownership: "owned", bookValueMinor: 333334 });
  });

  test("fiscal years and configurable straight-line life", () => {
    expect(fiscalYearRange(2027, 1)).toEqual({ start: Date.UTC(2027, 0, 1), end: Date.UTC(2028, 0, 1) });
    expect(fiscalYearRange(2027, 7)).toEqual({ start: Date.UTC(2026, 6, 1), end: Date.UTC(2027, 6, 1) });
    expect(fiscalYearOf(Date.UTC(2026, 6, 1), 7)).toBe(2027);
    expect(fiscalYearOf(Date.UTC(2026, 5, 30), 7)).toBe(2026);
    expect(fiscalYearOf(Date.UTC(2026, 11, 31), 1)).toBe(2026);
    const purchase = Date.UTC(2024, 0, 15);
    const asOf = Date.UTC(2025, 6, 15);
    expect(bookValueMinor(360000, purchase, asOf)).toBe(180000);
    expect(bookValueMinor(360000, purchase, asOf, 60)).toBe(252000);
    expect(bookValueMinor(360000, purchase, asOf, 12)).toBe(0);
    expect(effectiveDepreciationMonths(null, null)).toBe(36);
    expect(effectiveDepreciationMonths(null, 48)).toBe(48);
    expect(effectiveDepreciationMonths(24, 48)).toBe(24);
    expect(effectiveDepreciationMonths(0, 500)).toBe(36);
  });

  test("depreciation defaults to 36 months and follows the company, then the category", async () => {
    const { admin, viewer, other } = await boot();
    const laptops = await makeCategory(admin, "Laptops");
    const purchaseDate = addUtcMonths(Date.now(), -12);
    const assetId = await makeAsset(admin, { assetTag: "LAP-1", categoryId: laptops, purchaseCostMinor: 360000, purchaseDate });

    let detail = await admin.query(api.assets.get, { assetId });
    expect(detail?.depreciationMonths).toBe(36);
    expect(detail?.bookValueMinor).toBe(240000);

    await expect(viewer.mutation(api.fiscal.setPolicy, { depreciationMonths: 60, fiscalYearStartMonth: null })).rejects.toThrow(
      /admin.access/,
    );
    await expect(admin.mutation(api.fiscal.setPolicy, { depreciationMonths: 0, fiscalYearStartMonth: null })).rejects.toThrow(
      /whole number of months/,
    );
    await admin.mutation(api.fiscal.setPolicy, { depreciationMonths: 60, fiscalYearStartMonth: 7 });
    detail = await admin.query(api.assets.get, { assetId });
    expect(detail?.depreciationMonths).toBe(60);
    expect(detail?.bookValueMinor).toBe(288000);

    await admin.mutation(api.fiscal.setCategoryDepreciation, { categoryId: laptops, depreciationMonths: 24 });
    detail = await admin.query(api.assets.get, { assetId });
    expect(detail?.depreciationMonths).toBe(24);
    expect(detail?.bookValueMinor).toBe(180000);

    const policy = await viewer.query(api.fiscal.policy, {});
    expect(policy.companyMonths).toBe(60);
    expect(policy.fiscalYearStartMonth).toBe(7);
    expect(policy.canEdit).toBe(false);
    expect(policy.categories.find((row) => row.id === laptops)?.effectiveMonths).toBe(24);

    const report = await admin.query(api.reporting.exportDocument, { family: "financial", filters: {}, format: "excel" });
    expect(report.body).toContain("Straight-line over 24 months");

    // Another company's category is not reachable.
    await expect(
      other.mutation(api.fiscal.setCategoryDepreciation, { categoryId: laptops, depreciationMonths: 12 }),
    ).rejects.toThrow();
    expect((await other.query(api.fiscal.policy, {})).companyMonths).toBe(null);
  });

  test("cost center budgets against actual asset spend, per company and role", async () => {
    const { admin, viewer, tech, other } = await boot();
    const fiscalYear = new Date().getUTCFullYear();
    const inYear = Date.UTC(fiscalYear, 0, 2);
    await makeAsset(admin, { assetTag: "LAP-1", purchaseCostMinor: 150000, purchaseDate: inYear, costCenter: "IT Ops" });
    await makeAsset(admin, { assetTag: "LAP-2", purchaseCostMinor: 50000, purchaseDate: inYear, costCenter: "it  ops" });
    await makeAsset(admin, { assetTag: "LAP-3", purchaseCostMinor: 99900, purchaseDate: Date.UTC(fiscalYear - 1, 5, 1), costCenter: "IT Ops" });
    await makeAsset(admin, { assetTag: "LAP-4", purchaseCostMinor: 10000, purchaseDate: inYear });
    await makeAsset(admin, { assetTag: "LAP-5", purchaseDate: inYear, costCenter: "IT Ops" });

    await expect(
      viewer.mutation(api.fiscal.setBudget, { fiscalYear, costCenter: "IT Ops", currency: "USD", amountMinor: 1 }),
    ).rejects.toThrow(/admin.access/);
    await expect(
      admin.mutation(api.fiscal.setBudget, { fiscalYear, costCenter: "IT Ops", currency: "", amountMinor: 100 }),
    ).rejects.toThrow(/saved together/);
    await admin.mutation(api.fiscal.setBudget, { fiscalYear, costCenter: "IT Ops", currency: "usd", amountMinor: 500000 });
    // Same name in another case replaces, it does not add a second budget.
    await admin.mutation(api.fiscal.setBudget, { fiscalYear, costCenter: "it ops", currency: "USD", amountMinor: 300000 });
    await admin.mutation(api.fiscal.setBudget, { fiscalYear, costCenter: "Finance", currency: "USD", amountMinor: 20000 });

    const summary = await viewer.query(api.fiscal.budgets, { fiscalYear });
    expect(summary.canEdit).toBe(false);
    const it = summary.rows.find((row) => row.costCenter.toLowerCase() === "it ops");
    expect(it).toMatchObject({ budgetMinor: 300000, actualMinor: 200000, assetCount: 2, remainingMinor: 100000 });
    expect(summary.rows.find((row) => row.costCenter === "Finance")).toMatchObject({ actualMinor: 0, remainingMinor: 20000 });
    expect(summary.unassigned).toEqual([{ currency: "USD", actualMinor: 10000, assetCount: 1 }]);
    expect(summary.missingCost).toBe(1);
    expect(summary.rows).toHaveLength(2);

    await expect(tech.query(api.fiscal.budgets, { fiscalYear })).rejects.toThrow(/reports.read/);
    const otherSummary = await other.query(api.fiscal.budgets, { fiscalYear });
    expect(otherSummary.rows).toHaveLength(0);
    expect(otherSummary.unassigned).toHaveLength(0);
    if (!it?.budgetId) throw new Error("budget missing");
    await expect(other.mutation(api.fiscal.deleteBudget, { budgetId: it.budgetId })).rejects.toThrow();
    await admin.mutation(api.fiscal.deleteBudget, { budgetId: it.budgetId });
    const after = await admin.query(api.fiscal.budgets, { fiscalYear });
    expect(after.rows.find((row) => row.costCenter.toLowerCase() === "it ops")).toMatchObject({ budgetMinor: null, actualMinor: 200000 });
  });

  test("an asset without its own cost center is charged to its holder's", async () => {
    const { t, admin, companyA } = await boot();
    const fiscalYear = new Date().getUTCFullYear();
    const assetId = await makeAsset(admin, { assetTag: "LAP-9", purchaseCostMinor: 70000, purchaseDate: Date.UTC(fiscalYear, 0, 3) });
    const personId = await t.run(async (ctx) => {
      await ctx.db.insert("directorySettings", {
        tenantId: companyA,
        syncEnabled: false,
        includeGuests: false,
        syncCostCenter: true,
        allowEditing: false,
        hideUnlicensed: false,
        updatedAt: Date.now(),
      });
      return await ctx.db.insert("directoryPeople", {
        tenantId: companyA,
        entraObjectId: "99999999-9999-4999-8999-999999999999",
        displayName: "Sam Sales",
        costCenter: "Sales",
        accountEnabled: true,
        userType: "Member",
        status: "active",
        excluded: false,
        lastSyncedAt: Date.now(),
        directoryValues: { costCenter: "Sales" },
        overrides: {},
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    });
    await t.run(async (ctx) => ctx.db.patch(assetId, { assigneePersonId: personId, status: "assigned" }));
    const detail = await admin.query(api.assets.get, { assetId });
    expect(detail?.costCenter).toBe(null);
    expect(detail?.chargedCostCenter).toBe("Sales");
    const summary = await admin.query(api.fiscal.budgets, { fiscalYear });
    expect(summary.rows).toEqual([expect.objectContaining({ costCenter: "Sales", actualMinor: 70000, budgetMinor: null })]);

    const categoryId = (await t.run(async (ctx) => ctx.db.get(assetId)))!.categoryId;
    await admin.mutation(api.fiscal.setRefreshPolicy, { categoryId, policy: { schedule: { basis: "purchase", months: 48 } } });
    const refresh = await admin.query(api.fiscal.refreshForecast, { paginationOpts: { numItems: 10, cursor: null } });
    expect(refresh.page[0]).toMatchObject({ assetId, costCenter: "Sales", fiscalYear: fiscalYear + 4 });

    // Editing without the field keeps the asset's cost center; null clears it.
    await admin.mutation(api.assets.update, {
      assetId,
      assetTag: "LAP-9",
      categoryId,
      name: "LAP-9",
      condition: "good",
      status: "assigned",
      serials: [],
      customFields: [],
      purchaseCostMinor: 70000,
      purchaseCurrency: "USD",
      purchaseDate: Date.UTC(fiscalYear, 0, 3),
      costCenter: "Field",
    });
    expect((await admin.query(api.assets.get, { assetId }))?.chargedCostCenter).toBe("Field");
  });

  test("stock unit cost and invoice amounts", async () => {
    const { t, admin, viewer, inventory, companyA } = await boot();
    const item = await inventory.mutation(api.stock.create, {
      sku: "cable-hdmi",
      name: "HDMI cable",
      unitCostMinor: 1299,
      unitCurrency: "usd",
    });
    let detail = await inventory.query(api.stock.get, { stockItemId: item.stockItemId });
    expect(detail).toMatchObject({ unitCostMinor: 1299, unitCurrency: "USD" });
    await expect(
      inventory.mutation(api.stock.setUnitCost, { stockItemId: item.stockItemId, unitCostMinor: 500 }),
    ).rejects.toThrow(/saved together/);
    await expect(
      viewer.mutation(api.stock.setUnitCost, { stockItemId: item.stockItemId, unitCostMinor: 500, unitCurrency: "USD" }),
    ).rejects.toThrow(/inventory.write/);
    await inventory.mutation(api.stock.setUnitCost, { stockItemId: item.stockItemId, unitCostMinor: 899, unitCurrency: "EUR" });
    detail = await viewer.query(api.stock.get, { stockItemId: item.stockItemId });
    expect(detail).toMatchObject({ unitCostMinor: 899, unitCurrency: "EUR" });
    await inventory.mutation(api.stock.setUnitCost, { stockItemId: item.stockItemId, unitCostMinor: null });
    expect(await viewer.query(api.stock.get, { stockItemId: item.stockItemId })).toMatchObject({ unitCostMinor: null });

    const invoiceId = await t.run(async (ctx) =>
      ctx.db.insert("invoices", {
        tenantId: companyA,
        fileName: "acme.pdf",
        contentType: "application/pdf",
        contentSha256: "abc",
        searchText: "acme.pdf",
        createdAt: Date.now(),
      }),
    );
    await expect(
      viewer.mutation(api.invoices.setDetails, { invoiceId, amountMinor: 100, currency: "USD", invoiceDate: null, vendor: null }),
    ).rejects.toThrow();
    await admin.mutation(api.invoices.setDetails, {
      invoiceId,
      amountMinor: 259800,
      currency: "usd",
      invoiceDate: Date.UTC(2026, 10, 1),
      vendor: "  CDW  ",
    });
    const invoice = await viewer.query(api.invoices.get, { invoiceId });
    expect(invoice).toMatchObject({ amountMinor: 259800, currency: "USD", invoiceDate: Date.UTC(2026, 10, 1), vendor: "CDW" });
    const found = await viewer.query(api.invoices.search, { query: "cdw" });
    expect(found.invoices.map((row) => row.id)).toContain(invoiceId);
  });
});

describe("hardware refresh (#149)", () => {
  const first = { paginationOpts: { cursor: null, numItems: 100 } };

  test("purchase age clamps to month end and uses the fiscal year and price currency for budgets", async () => {
    const { admin, viewer, other } = await boot();
    await admin.mutation(api.fiscal.setPolicy, { depreciationMonths: 36, fiscalYearStartMonth: 7 });
    const categoryId = await makeCategory(admin, "Refresh laptops");
    await makeAsset(admin, {
      categoryId, assetTag: "R-1", purchaseCostMinor: 70000, purchaseDate: Date.UTC(2024, 1, 29), costCenter: "it ops",
    });
    expect((await viewer.query(api.fiscal.refreshForecast, first)).page).toEqual([]);
    await admin.mutation(api.fiscal.setRefreshPolicy, {
      categoryId, policy: { schedule: { basis: "purchase", months: 36 }, replacement: { amountMinor: 125000, currency: " eur " } },
    });
    await admin.mutation(api.fiscal.setBudget, { fiscalYear: 2027, costCenter: "IT Ops", currency: "USD", amountMinor: 100 });
    await admin.mutation(api.fiscal.setBudget, { fiscalYear: 2027, costCenter: "IT Ops", currency: "EUR", amountMinor: 90000 });
    const { page } = await viewer.query(api.fiscal.refreshForecast, first);
    expect(page).toEqual([expect.objectContaining({
      due: Date.UTC(2027, 1, 28), fiscalYear: 2027, quarter: 3, costCenter: "IT Ops", currency: "EUR",
      estimateMinor: 125000, budgetMinor: 90000, priceSource: "category",
    })]);
    expect((await other.query(api.fiscal.refreshForecast, first)).page).toEqual([]);
    await admin.mutation(api.fiscal.setRefreshPolicy, { categoryId, policy: null });
    expect((await viewer.query(api.fiscal.refreshForecast, first)).page).toEqual([]);
  });

  test("warranty dates cross the fiscal boundary, with unpriced and undated devices retained", async () => {
    const { admin, t } = await boot();
    const { categoryId } = await admin.mutation(api.categories.create, { name: "Mixed devices", kind: "both" });
    await admin.mutation(api.fiscal.setPolicy, { depreciationMonths: null, fiscalYearStartMonth: 7 });
    await admin.mutation(api.fiscal.setRefreshPolicy, { categoryId, policy: { schedule: { basis: "warranty" } } });
    const a = await makeAsset(admin, { categoryId, assetTag: "W-1", purchaseCostMinor: 1000 });
    const b = await makeAsset(admin, { categoryId, assetTag: "W-2" });
    await makeAsset(admin, { categoryId, assetTag: "W-3", purchaseDate: Date.UTC(2024, 1, 1) });
    const retired = await makeAsset(admin, { categoryId, assetTag: "W-4" });
    const archived = await makeAsset(admin, { categoryId, assetTag: "W-5" });
    const leased = await makeAsset(admin, { categoryId, assetTag: "W-6" });
    const lost = await makeAsset(admin, { categoryId, assetTag: "W-7" });
    await t.run(async (ctx) => {
      await ctx.db.patch(a, { warrantyExpiresAt: Date.UTC(2027, 5, 30) });
      await ctx.db.patch(b, { warrantyExpiresAt: Date.UTC(2027, 6, 1) });
      await ctx.db.patch(retired, { status: "retired" });
      await ctx.db.patch(archived, { isArchived: true });
      await ctx.db.patch(leased, { ownership: "leased" });
      await ctx.db.patch(lost, { status: "lost" });
    });
    const { page } = await admin.query(api.fiscal.refreshForecast, first);
    expect(page).toHaveLength(3);
    expect(page.find((row) => row.assetId === a)).toMatchObject({
      fiscalYear: 2027, quarter: 4, estimateMinor: 1000, currency: "USD", priceSource: "purchase", budgetMinor: null,
    });
    expect(page.find((row) => row.assetId === b)).toMatchObject({
      fiscalYear: 2028, quarter: 1, estimateMinor: null, currency: null, priceSource: "unknown",
    });
    expect(page.find((row) => row.assetTag === "W-3")).toMatchObject({ due: null, fiscalYear: null, quarter: null });
  });

  test("a filtered-out page still advances to later eligible devices", async () => {
    const { admin } = await boot();
    await makeAsset(admin, { assetTag: "NO-POLICY" });
    const categoryId = await makeCategory(admin, "Refresh at warranty");
    await makeAsset(admin, { categoryId, assetTag: "ELIGIBLE" });
    await admin.mutation(api.fiscal.setRefreshPolicy, { categoryId, policy: { schedule: { basis: "warranty" } } });
    const next = (cursor: string | null) => admin.query(api.fiscal.refreshForecast, { paginationOpts: { cursor, numItems: 1 } });
    const empty = await next(null);
    expect(empty.page).toHaveLength(0);
    expect(empty.isDone).toBe(false);
    expect((await next(empty.continueCursor)).page[0]?.assetTag).toBe("ELIGIBLE");
  });

  test("policies require an admin, a local asset category and a valid price and age", async () => {
    const { admin, other, viewer, tech, viewerId } = await boot();
    const categoryId = await makeCategory(admin, "Tablets");
    const policy = { schedule: { basis: "purchase" as const, months: 48 } };
    const set = api.fiscal.setRefreshPolicy;
    await expect(viewer.mutation(set, { categoryId, policy })).rejects.toThrow(/admin.access/);
    await expect(other.mutation(set, { categoryId, policy })).rejects.toThrow(/not found/);
    const stock = await admin.mutation(api.categories.create, { name: "Toner", kind: "stock" });
    await expect(admin.mutation(set, { ...stock, policy })).rejects.toThrow(/holds assets/);
    for (const months of [0, 1.5, 241]) {
      await expect(admin.mutation(set, { categoryId, policy: { schedule: { basis: "purchase", months } } })).rejects.toThrow(/months/);
    }
    await expect(admin.mutation(set, {
      categoryId, policy: { ...policy, replacement: { amountMinor: -1, currency: "USD" } },
    })).rejects.toThrow(/Replacement cost/);
    await expect(tech.query(api.fiscal.refreshForecast, first)).rejects.toThrow(/reports.read/);
    const location = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });
    await admin.mutation(api.companyUsers.setLocationScope, { userId: viewerId, locationIds: [location.locationId] });
    await expect(viewer.query(api.fiscal.refreshForecast, first)).rejects.toThrow(/all locations/);
    await expect(viewer.mutation(api.dataExports.start, { kind: "hardware_refresh" })).rejects.toThrow(/all locations/);
  });
});
