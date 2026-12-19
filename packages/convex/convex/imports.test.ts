/// <reference types="vite/client" />
import {
  ASSET_IMPORT_COLUMNS,
  CSV_IMPORT_MAX_ROWS,
  STOCK_IMPORT_COLUMNS,
  importTemplateCsv,
  parseCsv,
  parseImportDate,
  parseImportMoney,
  readImportTable,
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
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TECH_OID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const VIEWER_OID = "12121212-1212-4212-8212-121212121212";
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
  const laptops = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
  await admin.mutation(api.categories.createField, {
    categoryId: laptops.categoryId,
    key: "ram_gb",
    label: "RAM (GB)",
    fieldType: "number",
    required: false,
  });
  const cables = await admin.mutation(api.categories.create, { name: "Cables", kind: "stock" });
  const hq = await admin.mutation(api.locations.create, { name: "HQ", kind: "office", code: "HQ-1" });
  const shelf = await admin.mutation(api.locations.create, { name: "Shelf A", kind: "shelf", parentId: hq.locationId });
  return { t, admin, other, laptops, cables, hq, shelf };
}

async function mapRole(
  t: Awaited<ReturnType<typeof boot>>["t"],
  admin: Awaited<ReturnType<typeof boot>>["admin"],
  role: "tech" | "viewer",
) {
  const group = role === "tech" ? TECH_GROUP : VIEWER_GROUP;
  const oid = role === "tech" ? TECH_OID : VIEWER_OID;
  await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: group, roleKey: role });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: `ba-${role}`,
    entraObjectId: oid,
    entraTenantId: TENANT_A,
    displayName: role,
    groupIds: [group],
    source: "graph",
  });
  return t.withIdentity({ subject: `ba-${role}` });
}

const csv = (...lines: string[]) => `${lines.join("\r\n")}\r\n`;

describe("CSV parsing", () => {
  test("handles quotes, embedded newlines, CRLF, a BOM, and stray quotes in plain fields", () => {
    const parsed = parseCsv('﻿a,b,c\r\n"x, y","say ""hi""","two\nlines"\n27" monitor,,\r\n');
    expect(parsed).toEqual({
      ok: true,
      records: [
        ["a", "b", "c"],
        ["x, y", 'say "hi"', "two\nlines"],
        ['27" monitor', "", ""],
      ],
    });
  });

  test("reports an unclosed quote with its row", () => {
    expect(parseCsv('a,b\n1,"open\n')).toMatchObject({ ok: false, row: 2 });
    expect(parseCsv('a\n"x"y\n')).toMatchObject({ ok: false, row: 2 });
  });

  test("templates carry exactly the accepted columns", () => {
    const assets = importTemplateCsv("assets", ["ram_gb"]);
    expect(assets.trim().split(",")).toEqual([...ASSET_IMPORT_COLUMNS.map((column) => column.key), "field:ram_gb"]);
    const stock = importTemplateCsv("stock");
    expect(stock.trim().split(",")).toEqual(STOCK_IMPORT_COLUMNS.map((column) => column.key));
    // A template with one data row passes the header check for each kind.
    const assetTable = readImportTable("assets", `${assets}T-1,Laptop,Laptops\r\n`);
    expect(assetTable.ok).toBe(true);
    const stockTable = readImportTable("stock", `${stock}SKU-1\r\n`);
    expect(stockTable.ok).toBe(true);
  });

  test("header problems are column errors", () => {
    const table = readImportTable("assets", csv("Asset Tag,nmae,name,name", "T-1,x,y,z"));
    expect(table.ok).toBe(false);
    if (!table.ok) {
      expect(table.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ row: 1, column: "nmae" }),
          expect.objectContaining({ row: 1, column: "name", message: "Column name appears twice." }),
        ]),
      );
    }
    const missing = readImportTable("stock", csv("name,quantity", "Cable,1"));
    expect(missing).toMatchObject({ ok: false, issues: [{ column: "sku", message: "The sku column is missing." }] });
  });

  test("caps rows per file", () => {
    const rows = Array.from({ length: CSV_IMPORT_MAX_ROWS + 1 }, (_, index) => `T-${index},n,Laptops`);
    expect(readImportTable("assets", csv("asset_tag,name,category", ...rows))).toMatchObject({
      ok: false,
      issues: [{ row: null }],
    });
  });

  test("dates and money", () => {
    expect(parseImportDate("2026-02-28")).toBe(Date.UTC(2026, 1, 28));
    expect(parseImportDate("2026-02-30")).toBeNull();
    expect(parseImportDate("02/28/2026")).toBeNull();
    expect(parseImportMoney("1299.5")).toBe(129950);
    expect(parseImportMoney("1,299.50")).toBeNull();
    expect(parseImportMoney("$12")).toBeNull();
  });
});

describe("asset import", () => {
  test("dry run reports row and column errors and writes nothing", async () => {
    const { t, admin } = await boot();
    const file = csv(
      "asset_tag,name,category,status,location,purchase_date,purchase_cost,currency,field:ram_gb",
      "LT-1,Laptop one,Laptops,in repair,HQ-1,2026-01-15,1299.00,usd,16",
      "LT-2,,Laptops,,,,,,",
      "LT-3,Laptop three,Printers,assigned,Nowhere,2026-13-01,12,,lots",
      "lt-1,Again,Laptops,,,,,,",
    );
    const preview = await admin.query(api.imports.previewAssets, { csv: file });
    expect(preview.ok).toBe(false);
    expect(preview.rowCount).toBe(4);
    expect(preview.rows).toEqual([{ row: 2, key: "LT-1", action: "create", changes: [] }]);
    const at = (row: number, column: string | null) =>
      preview.issues.filter((issue) => issue.row === row && issue.column === column).map((issue) => issue.message);
    expect(at(3, "name")).toEqual(["Name is required for a new asset."]);
    expect(at(4, "category")).toEqual(["No category is named Printers."]);
    expect(at(4, "status")).toEqual(["Assigned is set only by a custody handoff."]);
    expect(at(4, "location")).toEqual(["No location matches Nowhere."]);
    expect(at(4, "purchase_date")).toHaveLength(1);
    expect(at(5, "asset_tag")).toEqual(["Asset tag LT-1 is also on row 2."]);

    const committed = await admin.mutation(api.imports.commitAssets, { csv: file, fileName: "bad.csv" });
    expect(committed.ok).toBe(false);
    expect(committed.importRunId).toBeNull();
    const counts = await t.run(async (ctx) => ({
      assets: (await ctx.db.query("assets").collect()).length,
      runs: (await ctx.db.query("importRuns").collect()).length,
    }));
    expect(counts).toEqual({ assets: 0, runs: 0 });
  });

  test("commit creates and updates every row, audits it, and is all-or-nothing", async () => {
    const { t, admin, laptops, hq } = await boot();
    const first = csv(
      "asset_tag,name,category,location,serial,additional_serials,purchase_cost,currency,field:ram_gb",
      "LT-1,Laptop one,laptops,/hq,SN-1,SN-1B; SN-1C,1299.00,USD,16",
      "LT-2,Laptop two,Laptops,HQ,SN-2,,,,",
    );
    const created = await admin.mutation(api.imports.commitAssets, { csv: first, fileName: "first.csv" });
    expect(created).toMatchObject({ ok: true, created: 2, updated: 0, unchanged: 0 });
    const one = await admin.query(api.assets.getByTag, { assetTag: "LT-1" });
    expect(one).toMatchObject({ name: "Laptop one" });

    const stored = await t.run(async (ctx) => {
      const assets = await ctx.db.query("assets").collect();
      const serials = await ctx.db.query("assetSerials").collect();
      const audits = await ctx.db.query("auditEvents").collect();
      return { assets, serials, audits };
    });
    const lt1 = stored.assets.find((asset) => asset.assetTag === "LT-1")!;
    expect(lt1).toMatchObject({
      categoryId: laptops.categoryId,
      locationId: hq.locationId,
      status: "in_stock",
      condition: "unknown",
      purchaseCostMinor: 129900,
      purchaseCurrency: "USD",
      customFields: [{ key: "ram_gb", valueJson: "16" }],
    });
    const lt1Serials = stored.serials.filter((serial) => serial.assetId === lt1._id);
    expect(lt1Serials.map((serial) => [serial.serialNormalized, serial.isPrimary, serial.source])).toEqual([
      ["SN1", true, "import"],
      ["SN1B", false, "import"],
      ["SN1C", false, "import"],
    ]);
    const run = stored.audits.find((audit) => audit.action === "import.assets_committed")!;
    expect(JSON.parse(run.afterJson!)).toMatchObject({ fileName: "first.csv", rows: 2, created: 2 });
    const rowAudits = stored.audits.filter((audit) => audit.action === "catalog.asset_created");
    expect(rowAudits).toHaveLength(2);
    expect(rowAudits.every((audit) => JSON.parse(audit.metadataJson!).importRunId === created.importRunId)).toBe(true);

    // A second file: one update, one unchanged (blank cells leave values alone), one new
    // row with an error. Nothing from it may land.
    const second = csv(
      "asset_tag,name,status,field:ram_gb,serial",
      "LT-1,Laptop one renamed,in_repair,32,",
      "LT-2,,,,",
      "LT-3,New laptop,,,SN-1",
    );
    const blocked = await admin.mutation(api.imports.commitAssets, { csv: second });
    expect(blocked.ok).toBe(false);
    expect(blocked.issues).toEqual([
      { row: 4, column: "serial", message: "Serial SN-1 is already on asset LT-1." },
    ]);
    expect(await admin.query(api.assets.getByTag, { assetTag: "LT-1" })).toMatchObject({ name: "Laptop one" });

    const fixed = second.replace("LT-3,New laptop,,,SN-1", "LT-3,New laptop,,,");
    const preview = await admin.query(api.imports.previewAssets, { csv: fixed });
    expect(preview.issues).toEqual([{ row: 4, column: "category", message: "Category is required for a new asset." }]);
    const good = fixed.replace("LT-3,New laptop,,,\r\n", "");
    const applied = await admin.mutation(api.imports.commitAssets, { csv: good });
    expect(applied).toMatchObject({ ok: true, created: 0, updated: 1, unchanged: 1 });
    expect(applied.rows[0]).toMatchObject({ key: "LT-1", action: "update", changes: ["name", "status", "custom fields"] });
    const after = await t.run(async (ctx) => {
      const asset = (await ctx.db.query("assets").collect()).find((row) => row.assetTag === "LT-1")!;
      const serials = (await ctx.db.query("assetSerials").collect()).filter((row) => row.assetId === asset._id);
      return { asset, serials };
    });
    expect(after.asset).toMatchObject({
      name: "Laptop one renamed",
      status: "in_repair",
      purchaseCostMinor: 129900,
      customFields: [{ key: "ram_gb", valueJson: "32" }],
    });
    expect(after.serials).toHaveLength(3);
  });

  test("ownership column: labels or values, owned clears it, bad values are flagged", async () => {
    const { t, admin } = await boot();
    const created = await admin.mutation(api.imports.commitAssets, {
      csv: csv("asset_tag,name,category,ownership", "PR-1,Copier,Laptops,Leased", "SW-1,Switch,Laptops,vendor-managed", "LT-1,Laptop,Laptops,"),
    });
    expect(created).toMatchObject({ ok: true, created: 3 });
    const read = () =>
      t.run(async (ctx) =>
        Object.fromEntries((await ctx.db.query("assets").collect()).map((row) => [row.assetTag, row.ownership ?? null])),
      );
    expect(await read()).toEqual({ "PR-1": "leased", "SW-1": "vendor_managed", "LT-1": null });

    const preview = await admin.query(api.imports.previewAssets, {
      csv: csv("asset_tag,ownership", "PR-1,owned", "SW-1,vendor_managed", "LT-1,borrowed"),
    });
    expect(preview.issues.map((issue) => [issue.row, issue.column])).toEqual([[4, "ownership"]]);
    expect(preview.rows.filter((row) => row.action === "update")).toEqual([
      { row: 2, key: "PR-1", action: "update", changes: ["ownership"] },
    ]);
    await admin.mutation(api.imports.commitAssets, { csv: csv("asset_tag,ownership", "PR-1,owned") });
    expect((await read())["PR-1"]).toBeNull();
  });

  test("assigned and archived assets are not changed by an import", async () => {
    const { t, admin } = await boot();
    await admin.mutation(api.imports.commitAssets, {
      csv: csv("asset_tag,name,category", "LT-1,One,Laptops", "LT-2,Two,Laptops"),
    });
    await t.run(async (ctx) => {
      const user = (await ctx.db.query("users").collect()).find((row) => row.betterAuthUserId === "ba-admin")!;
      for (const asset of await ctx.db.query("assets").collect()) {
        if (asset.assetTag === "LT-1") {
          await ctx.db.patch(asset._id, { status: "assigned", assigneeId: user._id });
        } else {
          await ctx.db.patch(asset._id, { isArchived: true });
        }
      }
    });
    const preview = await admin.query(api.imports.previewAssets, {
      csv: csv("asset_tag,name", "LT-1,One", "LT-1B,", "LT-2,Two again"),
    });
    expect(preview.issues.map((issue) => [issue.row, issue.message])).toEqual([
      [3, "Name is required for a new asset."],
      [3, "Category is required for a new asset."],
      [4, "Asset LT-2 is archived. Restore it before importing changes."],
    ]);
    // LT-1 is assigned but this row changes nothing, so it is fine.
    expect(preview.rows).toEqual([{ row: 2, key: "LT-1", action: "unchanged", changes: [] }]);
    const renamed = await admin.query(api.imports.previewAssets, { csv: csv("asset_tag,name", "LT-1,Renamed") });
    expect(renamed.issues[0]?.message).toContain("is assigned");
  });

  test("tenancy: names, tags, and serials resolve only inside the caller's company", async () => {
    const { admin, other } = await boot();
    await admin.mutation(api.imports.commitAssets, {
      csv: csv("asset_tag,name,category,serial", "LT-1,Ours,Laptops,SN-1"),
    });
    // Northwind has no Laptops category and no HQ-1 location.
    const preview = await other.query(api.imports.previewAssets, {
      csv: csv("asset_tag,name,category,location,serial", "LT-1,Theirs,Laptops,HQ-1,SN-1"),
    });
    expect(preview.issues.map((issue) => issue.column)).toEqual(["category", "location"]);
    await other.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    const ok = await other.mutation(api.imports.commitAssets, {
      csv: csv("asset_tag,name,category,serial", "LT-1,Theirs,Laptops,SN-1"),
    });
    // Same tag and serial in another company is a new asset there, not an update of ours.
    expect(ok).toMatchObject({ ok: true, created: 1 });
    expect(await admin.query(api.assets.getByTag, { assetTag: "LT-1" })).toMatchObject({ name: "Ours" });
    expect(await other.query(api.assets.getByTag, { assetTag: "LT-1" })).toMatchObject({ name: "Theirs" });
  });

  test("only roles that can write the catalog may import assets", async () => {
    const { t, admin } = await boot();
    const viewer = await mapRole(t, admin, "viewer");
    const tech = await mapRole(t, admin, "tech");
    const file = csv("asset_tag,name,category", "LT-9,Nine,Laptops");
    await expect(viewer.query(api.imports.previewAssets, { csv: file })).rejects.toThrow(/assets.write/);
    await expect(viewer.mutation(api.imports.commitAssets, { csv: file })).rejects.toThrow(/assets.write/);
    await expect(tech.mutation(api.imports.commitAssets, { csv: file })).resolves.toMatchObject({ ok: true });
    await expect(tech.mutation(api.imports.commitStock, { csv: csv("sku,name", "X,Y") })).rejects.toThrow(
      /inventory.write/,
    );
    const recent = await tech.query(api.imports.recent, { kind: "assets" });
    expect(recent.runs).toMatchObject([{ actorName: "tech", rowCount: 1, created: 1 }]);
  });

  test("never refuses an import for the asset cap (#97)", async () => {
    const { t, admin } = await boot();
    await t.run(async (ctx) => {
      const user = (await ctx.db.query("users").collect()).find((row) => row.betterAuthUserId === "ba-admin")!;
      const now = Date.now();
      await ctx.db.insert("companyBilling", {
        tenantId: user.tenantId,
        plan: "enterprise",
        interval: "month",
        addons: [],
        status: "active",
        customAssetCap: 1,
        assetCount: 0,
        createdAt: now,
        updatedAt: now,
      });
    });
    const result = await admin.mutation(api.imports.commitAssets, {
      csv: csv("asset_tag,name,category", "LT-1,One,Laptops", "LT-2,Two,Laptops"),
    });
    expect(result.ok).toBe(true);
    expect(result.created).toBe(2);
  });
});

describe("stock import", () => {
  test("validates stock category columns and merges repeated SKUs", async () => {
    const { admin } = await boot();
    const { categoryId } = await admin.mutation(api.categories.create, { name: "Rolls", kind: "stock" });
    await admin.mutation(api.categories.createField, { categoryId, key: "size", label: "Size", fieldType: "number", required: true });
    const header = "sku,name,category,field:size";
    const file = csv(header, "TEST,Test,Rolls,12");
    expect(await admin.mutation(api.imports.commitStock, { csv: file })).toMatchObject({ ok: true });
    expect(await admin.query(api.imports.previewStock, { csv: file })).toMatchObject({ unchanged: 1 });
    expect(await admin.query(api.imports.previewStock, { csv: csv(header, "TEST,,,bad") })).toMatchObject({ ok: false });
    expect(await admin.query(api.imports.previewStock, { csv: csv(header, "TEST,,,1", "TEST,,,2") })).toMatchObject({ ok: false });
  });

  test("creates items and sets on-hand per location through the ledger", async () => {
    const { t, admin, hq, shelf } = await boot();
    const file = csv(
      "sku,name,unit,category,location,quantity",
      "cable-hdmi,HDMI cable,each,Cables,HQ-1,12",
      "CABLE-HDMI,,,,/hq/shelf-a,3",
      "MOUSE,Mouse,,,,",
    );
    const preview = await admin.query(api.imports.previewStock, { csv: file });
    expect(preview).toMatchObject({ ok: true, created: 2, updated: 1, unchanged: 0 });
    expect(await t.run(async (ctx) => (await ctx.db.query("stockItems").collect()).length)).toBe(0);

    const committed = await admin.mutation(api.imports.commitStock, { csv: file, fileName: "stock.csv" });
    expect(committed.ok).toBe(true);
    const balances = async () =>
      t.run(async (ctx) => {
        const item = (await ctx.db.query("stockItems").collect()).find((row) => row.sku === "CABLE-HDMI")!;
        const rows = await ctx.db.query("stockBalances").collect();
        const movements = await ctx.db.query("stockMovements").collect();
        return {
          item,
          byLocation: Object.fromEntries(
            rows.filter((row) => row.stockItemId === item._id).map((row) => [row.locationId, row.quantity]),
          ),
          movements: movements.map((row) => [row.movementType, row.quantity, row.reason]),
        };
      });
    const first = await balances();
    expect(first.item).toMatchObject({ name: "HDMI cable", unit: "each" });
    expect(first.byLocation).toEqual({ [hq.locationId]: 12, [shelf.locationId]: 3 });
    expect(first.movements).toEqual([
      ["adjustment", 12, "CSV import"],
      ["adjustment", 3, "CSV import"],
    ]);

    // Re-import sets on-hand to the file's count; equal counts are unchanged.
    const recount = csv("sku,location,quantity", "CABLE-HDMI,HQ-1,7", "CABLE-HDMI,Shelf A,3");
    const again = await admin.mutation(api.imports.commitStock, { csv: recount });
    expect(again).toMatchObject({ ok: true, created: 0, updated: 1, unchanged: 1 });
    expect(again.rows[0]?.changes).toEqual(["on hand 12 → 7 at HQ-1"]);
    const second = await balances();
    expect(second.byLocation).toEqual({ [hq.locationId]: 7, [shelf.locationId]: 3 });
    expect(second.movements.at(-1)).toEqual(["adjustment", -5, "CSV import"]);
  });

  test("row problems block the whole stock file", async () => {
    const { t, admin } = await boot();
    const file = csv(
      "sku,name,category,location,quantity",
      "A-1,Thing,Cables,HQ-1,5",
      "A-1,Other name,,HQ-1,6",
      "B-1,,,,",
      "C-1,Widget,Laptops,HQ-1,",
      "D-1,Gadget,,,-2",
    );
    const result = await admin.mutation(api.imports.commitStock, { csv: file });
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => [issue.row, issue.column])).toEqual([
      [3, "name"],
      [3, "location"],
      [4, "name"],
      [5, "category"],
      [5, "quantity"],
      [6, "quantity"],
      [6, "location"],
    ]);
    const written = await t.run(async (ctx) => ({
      items: (await ctx.db.query("stockItems").collect()).length,
      movements: (await ctx.db.query("stockMovements").collect()).length,
    }));
    expect(written).toEqual({ items: 0, movements: 0 });
  });
});
