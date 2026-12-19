import { expect, test } from "vitest";
import { bootTwoCompanies, IDS } from "../test/kit";
import { api, internal } from "./_generated/api";

const field = { kind: "users", key: "level", label: "Level", fieldType: "number", required: true, allowedValues: [] } as const;
const definition = { ...field, allowedValues: [] };
const values = [{ key: "level", valueJson: "3" }];

test("account custom fields respect tenant, role, type, archive and API scope", async () => {
  const { t, admin, viewer, userId } = await bootTwoCompanies(["api"]);
  const id = await userId("ba-viewer");
  const other = await userId("ba-other");
  const tenantId = (await t.run((ctx) => ctx.db.get(id)))!.tenantId;
  await expect(viewer.mutation(api.recordFields.define, definition)).rejects.toThrow();
  await admin.mutation(api.recordFields.define, definition);
  await expect(admin.mutation(api.recordFields.define, definition)).rejects.toThrow();
  const args = { kind: field.kind, rows: [{ id, values }] };
  await expect(viewer.mutation(api.recordFields.save, args)).rejects.toThrow();
  await expect(admin.mutation(api.recordFields.save, { kind: "users", rows: [{ id, values: [] }] })).rejects.toThrow(/Level/);
  await expect(admin.mutation(api.recordFields.save, { kind: "users", rows: [{ id, values }, { id: other, values }] })).rejects.toThrow();
  expect((await admin.query(api.recordFields.get, { kind: "users", id }))?.values).toEqual([]);
  const beforeUpdatedAt = (await t.run((ctx) => ctx.db.get(id)))!.updatedAt;
  await admin.mutation(api.recordFields.save, args);
  expect((await t.run((ctx) => ctx.db.get(id)))!.updatedAt).toBeGreaterThanOrEqual(beforeUpdatedAt);
  const report = await admin.query(api.recordFields.report, { kind: "users", cursor: null });
  expect(report.rows.find((row) => row.id === id)?.values).toEqual(values);
  expect(report.rows.some((row) => row.id === other)).toBe(false);
  const read = (scope: string) => t.query(internal.publicApi.read, { tenantId, scopes: [scope], resource: "users" });
  expect((await read("assets.read")).status).toBe(403);
  expect((await read("people.read")).body).toMatchObject({
    data: expect.arrayContaining([
      expect.objectContaining({ id, email: "vera@contoso.example", lifecycle: "active", customFields: { level: 3 } }),
    ]),
  });
  await admin.mutation(api.recordFields.archive, { kind: "users", key: "level" });
  expect(await admin.query(api.recordFields.get, { kind: "users", id })).toBeNull();
  expect(JSON.stringify((await read("people.read")).body)).not.toContain("level");
});

test("stock fields enforce inventory module, update searchText, and support record_field CSV import", async () => {
  const { t, admin } = await bootTwoCompanies(["inventory", "imports", "api"]);
  const { stockItemId: id } = await admin.mutation(api.stock.create, { sku: "B-10", name: "Battery" });
  await admin.mutation(api.recordFields.define, {
    kind: "stockItems",
    key: "supplier_tag",
    label: "Supplier tag",
    fieldType: "text",
    required: false,
    allowedValues: [],
  });
  await admin.mutation(api.recordFields.define, {
    kind: "stockItems",
    key: "hazmat",
    label: "Hazmat",
    fieldType: "boolean",
    required: false,
    allowedValues: [],
  });
  await admin.mutation(api.recordFields.save, {
    kind: "stockItems",
    rows: [{ id, values: [{ key: "supplier_tag", valueJson: '"SUP-999"' }, { key: "hazmat", valueJson: "true" }] }],
  });
  expect(await admin.query(api.recordFields.get, { kind: "stockItems", id })).toMatchObject({
    values: [{ key: "supplier_tag", valueJson: '"SUP-999"' }, { key: "hazmat", valueJson: "true" }],
  });
  // Search index includes saved record field value.
  const search = await admin.query(api.stock.search, { query: "SUP-999" });
  expect(search.items.map((item) => item.id)).toContain(id);

  // Stock CSV import accepts record_field:<key> columns cleanly.
  const csvText = "sku,name,record_field:supplier_tag,record_field:hazmat\r\nB-20,Cell,SUP-202,yes\r\n";
  expect(await admin.mutation(api.imports.commitStock, { csv: csvText })).toMatchObject({ ok: true, created: 1 });
  const imported = await admin.query(api.stock.search, { query: "SUP-202" });
  expect(imported.items.map((item) => item.sku)).toContain("B-20");

  // Disabling the inventory module blocks stockItems recordFields queries and mutations.
  await admin.mutation(api.companyModules.save, {
    enabled: [],
    distanceUnit: "mi",
    entriesNeedProject: false,
    laborRateMinor: null,
    laborCurrency: null,
  });
  await expect(admin.query(api.recordFields.get, { kind: "stockItems", id })).rejects.toThrow(/turned off/i);
  await expect(admin.query(api.recordFields.report, { kind: "stockItems", cursor: null })).rejects.toThrow(/turned off/i);
  await expect(
    admin.mutation(api.recordFields.save, { kind: "stockItems", rows: [{ id, values: [] }] }),
  ).rejects.toThrow(/turned off/i);
  // Restore unused var silence if needed
  expect(t).toBeDefined();
});

test("model fields are shared within a category and make, and respect location scope", async () => {
  const { t, admin, tech, userId } = await bootTwoCompanies(["api"]);
  const { categoryId } = await admin.mutation(api.categories.create, { name: "Computers", kind: "asset" });
  const { locationId: officeA } = await admin.mutation(api.locations.create, { name: "Office A", kind: "office", code: "OFA" });
  const { locationId: officeB } = await admin.mutation(api.locations.create, { name: "Office B", kind: "office", code: "OFB" });
  const create = async (assetTag: string, make: string, locationId: typeof officeA) =>
    (
      await admin.mutation(api.assets.create, {
        assetTag,
        categoryId,
        locationId,
        name: "Laptop",
        make,
        model: "Pro",
        condition: "good",
        status: "in_stock",
        serials: [],
        customFields: [],
      })
    ).assetId;
  const first = await create("PRO-1", "Acme", officeA);
  const second = await create("PRO-2", "ACME", officeB);
  const third = await create("PRO-3", "Other", officeB);
  const kind = "assetModels";
  await admin.mutation(api.recordFields.define, { ...definition, kind });
  await admin.mutation(api.recordFields.save, { kind, rows: [{ id: first, values }] });
  expect((await admin.query(api.recordFields.get, { kind, id: second }))?.values).toEqual(values);
  expect((await admin.query(api.recordFields.get, { kind, id: third }))?.values).toEqual([]);
  const report = await admin.query(api.recordFields.report, { kind, cursor: null });
  expect(report.rows).toHaveLength(1);
  expect(report.rows[0]).toMatchObject({ name: "Acme Pro", subtitle: "Computers" });

  // Scope tech to Office A only.
  const techId = await userId("ba-tech");
  await admin.mutation(api.companyUsers.setLocationScope, { userId: techId, locationIds: [officeA] });
  // Tech can read shared model fields on their in-scope asset, but cannot edit them.
  expect(await tech.query(api.recordFields.get, { kind, id: first })).toMatchObject({ canEdit: false, values });
  // Tech cannot read model fields via an out-of-scope asset, nor list/edit models directly.
  expect(await tech.query(api.recordFields.get, { kind, id: second })).toBeNull();
  expect(await tech.query(api.recordFields.get, { kind, id: report.rows[0]!.id })).toBeNull();
  expect(await tech.query(api.recordFields.report, { kind, cursor: null })).toMatchObject({ rows: [], canEdit: false });
  await expect(tech.mutation(api.recordFields.save, { kind, rows: [{ id: first, values }] })).rejects.toThrow();
  await expect(tech.mutation(api.recordFields.save, { kind, rows: [{ id: report.rows[0]!.id, values }] })).rejects.toThrow();

  // Public API returns category name alongside model fields.
  const tenantId = (await t.run((ctx) => ctx.db.get(techId)))!.tenantId;
  const modelsApi = await t.query(internal.publicApi.read, { tenantId, scopes: ["assets.read"], resource: "models" });
  expect(modelsApi.body).toMatchObject({
    data: [expect.objectContaining({ name: "Acme Pro", categoryId, category: "Computers", customFields: { level: 3 } })],
  });
});

test("archived records stay readable read-only and cannot be edited", async () => {
  const { admin } = await bootTwoCompanies(["inventory"]);
  const { locationId } = await admin.mutation(api.locations.create, { name: "Old Closet", kind: "room" });
  await admin.mutation(api.recordFields.define, { ...definition, kind: "locations" });
  await admin.mutation(api.recordFields.save, { kind: "locations", rows: [{ id: locationId, values }] });
  await admin.mutation(api.locations.archive, { locationId });
  expect(await admin.query(api.recordFields.get, { kind: "locations", id: locationId })).toMatchObject({
    canEdit: false,
    values,
  });
  await expect(
    admin.mutation(api.recordFields.save, { kind: "locations", rows: [{ id: locationId, values }] }),
  ).rejects.toThrow(/not found/i);
});

test("inventory role can manage custom fields on stock categories but not asset categories", async () => {
  const { t, admin } = await bootTwoCompanies(["inventory"]);
  const INV_GROUP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const INV_OID = "99999999-9999-4999-8999-999999999999";
  await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: INV_GROUP, roleKey: "inventory" });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-inv",
    entraObjectId: INV_OID,
    entraTenantId: IDS.TENANT_A,
    displayName: "Ivy Inv",
    groupIds: [INV_GROUP],
    source: "graph",
  });
  const inv = t.withIdentity({ subject: "ba-inv" });
  const { categoryId: stockCat } = await inv.mutation(api.categories.create, { name: "Spares", kind: "stock" });
  const { categoryId: assetCat } = await admin.mutation(api.categories.create, { name: "Servers", kind: "asset" });

  const { fieldId } = await inv.mutation(api.categories.createField, {
    categoryId: stockCat,
    key: "voltage",
    label: "Voltage",
    fieldType: "text",
    required: false,
  });
  await inv.mutation(api.categories.archiveField, { fieldId });

  await expect(
    inv.mutation(api.categories.createField, {
      categoryId: assetCat,
      key: "rack",
      label: "Rack",
      fieldType: "text",
      required: false,
    }),
  ).rejects.toThrow();

  await admin.mutation(api.recordFields.define, { ...definition, kind: "categories" });
  await inv.mutation(api.recordFields.save, { kind: "categories", rows: [{ id: stockCat, values }] });
  await expect(
    inv.mutation(api.recordFields.save, { kind: "categories", rows: [{ id: assetCat, values }] }),
  ).rejects.toThrow();
});
