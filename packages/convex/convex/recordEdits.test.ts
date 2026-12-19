/// <reference types="vite/client" />
import { cleanExtraFields, costSearchTerms } from "@itam/shared";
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
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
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
  const admin = t.withIdentity({ subject: "ba-admin" });
  const { categoryId } = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
  return { t, admin, categoryId };
}

type Booted = Awaited<ReturnType<typeof boot>>;

function laptop(booted: Booted, assetTag: string) {
  return booted.admin.mutation(api.assets.create, {
    assetTag,
    categoryId: booted.categoryId,
    name: `Laptop ${assetTag}`,
    condition: "good",
    status: "in_stock",
    serials: [{ serialRaw: `SN-${assetTag}`, isPrimary: true }],
    customFields: [],
  });
}

async function editArgs(booted: Booted, assetId: Awaited<ReturnType<typeof laptop>>["assetId"]) {
  const asset = await booted.admin.query(api.assets.get, { assetId });
  return {
    assetId,
    assetTag: asset.assetTag,
    categoryId: asset.categoryId,
    name: asset.name,
    condition: asset.condition,
    status: asset.status,
    serials: asset.serials,
    customFields: asset.customFields,
  };
}

describe("cleanExtraFields", () => {
  test("trims, drops blank rows, and refuses nameless or repeated fields", () => {
    expect(cleanExtraFields([{ label: "  Desk ", value: " 4B " }, { label: "", value: "" }])).toEqual({
      ok: true,
      values: [{ label: "Desk", value: "4B" }],
    });
    expect(cleanExtraFields([{ label: "", value: "4B" }]).ok).toBe(false);
    expect(cleanExtraFields([{ label: "Desk", value: "1" }, { label: "desk", value: "2" }]).ok).toBe(false);
  });
});

describe("asset edits", () => {
  test("saves condition and custom fields, and finds the asset by a custom value", async () => {
    const booted = await boot();
    const { assetId } = await laptop(booted, "LT-1");
    await booted.admin.mutation(api.assets.update, {
      ...(await editArgs(booted, assetId)),
      condition: "fair",
      extraFields: [{ label: "Desk", value: "Drawer 7Q" }],
    });
    const asset = await booted.admin.query(api.assets.get, { assetId });
    expect(asset.condition).toBe("fair");
    expect(asset.extraFields).toEqual([{ label: "Desk", value: "Drawer 7Q" }]);
    const searchText = await booted.t.run(async (ctx) => (await ctx.db.get(assetId))!.searchText);
    expect(searchText).toContain("Drawer 7Q");
  });

  test("an assigned asset stays editable, but its status follows custody", async () => {
    const booted = await boot();
    const { assetId } = await laptop(booted, "LT-2");
    const people = await booted.admin.query(api.people.list, {});
    const ada = people.people.find((person) => person.displayName === "Ada Admin")!;
    await booted.admin.mutation(api.custody.assign, { assetId, assigneeId: ada.id });
    const args = await editArgs(booted, assetId);
    expect(args.status).toBe("assigned");

    await booted.admin.mutation(api.assets.update, { ...args, condition: "damaged", name: "Ada's laptop" });
    const asset = await booted.admin.query(api.assets.get, { assetId });
    expect(asset).toMatchObject({ condition: "damaged", name: "Ada's laptop", status: "assigned" });

    await expect(booted.admin.mutation(api.assets.update, { ...args, status: "in_stock" })).rejects.toThrow(
      /Return the asset/,
    );
  });
});

describe("stock edits", () => {
  test("saves name, condition, and custom fields; clearing condition unsets it", async () => {
    const booted = await boot();
    const { stockItemId } = await booted.admin.mutation(api.stock.create, { sku: "CBL-1", name: "USB-C cable" });
    await booted.admin.mutation(api.stock.update, {
      stockItemId,
      name: "USB-C cable 1m",
      condition: "new",
      extraFields: [{ label: "Bin", value: "B4" }],
    });
    let item = await booted.admin.query(api.stock.get, { stockItemId });
    expect(item).toMatchObject({ name: "USB-C cable 1m", condition: "new", conditionLabel: "New", sku: "CBL-1" });
    expect(item.extraFields).toEqual([{ label: "Bin", value: "B4" }]);

    await booted.admin.mutation(api.stock.update, { stockItemId, name: "USB-C cable 1m", extraFields: [] });
    item = await booted.admin.query(api.stock.get, { stockItemId });
    expect(item.condition).toBeNull();
    expect(item.extraFields).toEqual([]);
  });
});

describe("location kinds and custom fields", () => {
  test("an Other location shows its custom kind name until the kind changes", async () => {
    const booted = await boot();
    const { locationId } = await booted.admin.mutation(api.locations.create, {
      name: "Server cage",
      kind: "other",
      kindLabel: " Cage ",
      extraFields: [{ label: "Floor", value: "B2" }],
    });
    const find = async () =>
      (await booted.admin.query(api.locations.list, {})).locations.find((row) => row.id === locationId)!;
    expect(await find()).toMatchObject({ kind: "other", kindLabel: "Cage", kindName: "Cage" });

    // Omitting extraFields and kindLabel keeps them.
    await booted.admin.mutation(api.locations.update, { locationId, name: "Server cage A", kind: "other" });
    expect(await find()).toMatchObject({ name: "Server cage A", kindName: "Cage", extraFields: [{ label: "Floor", value: "B2" }] });

    await booted.admin.mutation(api.locations.update, { locationId, name: "Server cage A", kind: "room" });
    expect(await find()).toMatchObject({ kind: "room", kindLabel: null, kindName: "Room" });
  });
});

describe("search by details", () => {
  test("cost terms cover the ways people type an amount", () => {
    expect(costSearchTerms(129900, "usd")).toEqual(["1299", "1299.00", "1,299", "1,299.00", "USD"]);
    expect(costSearchTerms(4550, null)).toEqual(["45", "45.50"]);
    expect(costSearchTerms(undefined, "USD")).toEqual([]);
  });

  test("finds an asset by vendor, cost, make, model, custom field, and notes", async () => {
    const booted = await boot();
    const { assetId } = await booted.admin.mutation(api.assets.create, {
      assetTag: "LT-9",
      categoryId: booted.categoryId,
      name: "Reception laptop",
      make: "Lenovo",
      model: "ThinkPad X1",
      vendor: "Contoso Supply",
      purchaseCostMinor: 129900,
      purchaseCurrency: "USD",
      notes: "Spare charger in the cabinet",
      condition: "good",
      status: "in_stock",
      serials: [],
      customFields: [],
      extraFields: [{ label: "Desk", value: "Lobby 2" }],
    });
    await laptop(booted, "LT-OTHER");
    for (const query of ["Contoso", "1299", "1,299.00", "Lenovo", "ThinkPad", "Lobby", "charger"]) {
      const { assets } = await booted.admin.query(api.assets.search, { query });
      expect(assets.map((asset) => asset.id), query).toEqual([assetId]);
    }
  });

  test("the backfill rebuilds search text for assets saved before", async () => {
    const booted = await boot();
    const { assetId } = await booted.admin.mutation(api.assets.create, {
      assetTag: "LT-OLD",
      categoryId: booted.categoryId,
      name: "Old laptop",
      vendor: "Fabrikam",
      condition: "good",
      status: "in_stock",
      serials: [{ serialRaw: "SN-OLD-1", isPrimary: true }],
      customFields: [],
    });
    // How rows looked before vendor was indexed.
    await booted.t.run((ctx) => ctx.db.patch(assetId, { searchText: "LT-OLD Old laptop SN-OLD-1" }));
    expect((await booted.admin.query(api.assets.search, { query: "Fabrikam" })).assets).toEqual([]);

    const result = await booted.t.mutation(internal.assets.backfillSearchText, {});
    expect(result).toMatchObject({ updated: 1, done: true });
    const { assets } = await booted.admin.query(api.assets.search, { query: "Fabrikam" });
    expect(assets.map((asset) => asset.id)).toEqual([assetId]);
    expect((await booted.t.mutation(internal.assets.backfillSearchText, {})).updated).toBe(0);
  });

  test("stock category fields enforce required values and types and survive legacy edits", async () => {
    const { admin } = await boot();
    const { categoryId } = await admin.mutation(api.categories.create, { name: "Spools", kind: "stock" });
    await admin.mutation(api.categories.createField, {
      categoryId, key: "length", label: "Length", fieldType: "number", required: true,
    });
    const input = { categoryId, sku: "SPOOL", name: "Cable" };
    await expect(admin.mutation(api.stock.create, input)).rejects.toThrow(/Length/);
    const customFields = [{ key: "length", valueJson: "25" }];
    const { stockItemId } = await admin.mutation(api.stock.create, { ...input, customFields });
    const edit = { stockItemId, categoryId, name: "Wire", unit: "each", extraFields: [] };
    await expect(admin.mutation(api.stock.update, {
      ...edit, customFields: [{ key: "length", valueJson: '"bad"' }],
    })).rejects.toThrow(/Length/);
    await admin.mutation(api.stock.update, edit);
    expect(await admin.query(api.stock.get, { stockItemId })).toMatchObject({
      customFields, fieldRows: [{ label: "Length", value: "25" }],
    });
  });

  test("finds stock by a custom field value", async () => {
    const booted = await boot();
    const { stockItemId } = await booted.admin.mutation(api.stock.create, {
      sku: "TONER-1",
      name: "Toner",
      extraFields: [{ label: "Printer", value: "Brother HL-L2350" }],
    });
    const { items } = await booted.admin.query(api.stock.search, { query: "Brother" });
    expect(items.map((item) => item.id)).toEqual([stockItemId]);
  });
});
