/// <reference types="vite/client" />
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
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TECH_OID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const VIEWER_OID = "12121212-1212-4212-8212-121212121212";
const MANAGER_OID = "34343434-3434-4434-8434-343434343434";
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
  return {
    t,
    admin: t.withIdentity({ subject: "ba-admin" }),
    other: t.withIdentity({ subject: "ba-other" }),
  };
}

async function syncRole(
  t: Awaited<ReturnType<typeof boot>>["t"],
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

describe("tenant catalog", () => {
  test("keeps the same asset tag inside each company and hides the other company's row", async () => {
    const { admin, other } = await boot();
    const categoryA = await admin.mutation(api.categories.create, {
      name: "Laptops",
      kind: "asset",
    });
    const categoryB = await other.mutation(api.categories.create, {
      name: "Laptops",
      kind: "asset",
    });
    const createdA = await admin.mutation(api.assets.create, {
      assetTag: "laptop 1",
      categoryId: categoryA.categoryId,
      name: "Ada laptop",
      condition: "good",
      status: "in_stock",
      serials: [],
      customFields: [],
    });
    const createdB = await other.mutation(api.assets.create, {
      assetTag: "LAPTOP-1",
      categoryId: categoryB.categoryId,
      name: "Bea laptop",
      condition: "new",
      status: "in_stock",
      serials: [{ serialRaw: "sn-1", isPrimary: true }],
      customFields: [],
    });

    expect((await admin.query(api.assets.list, {})).assets.map((asset) => asset.name)).toEqual([
      "Ada laptop",
    ]);
    expect((await other.query(api.assets.list, {})).assets.map((asset) => asset.assetTag)).toEqual([
      "LAPTOP-1",
    ]);
    await expect(other.query(api.assets.get, { assetId: createdA.assetId })).rejects.toThrow(
      /not found/i,
    );
    await expect(admin.query(api.assets.get, { assetId: createdB.assetId })).rejects.toThrow(
      /not found/i,
    );
    expect((await admin.query(api.assets.getByTag, { assetTag: "laptop 1" }))?.name).toBe("Ada laptop");
  });

  test("rejects a required custom field and still allows an asset with no serial", async () => {
    const { admin } = await boot();
    const category = await admin.mutation(api.categories.create, {
      name: "Phones",
      kind: "asset",
    });
    await admin.mutation(api.categories.createField, {
      categoryId: category.categoryId,
      key: "hostname",
      label: "Hostname",
      fieldType: "text",
      required: true,
    });
    await expect(
      admin.mutation(api.assets.create, {
        assetTag: "PHONE-1",
        categoryId: category.categoryId,
        name: "Front desk phone",
        condition: "good",
        status: "in_stock",
        serials: [],
        customFields: [],
      }),
    ).rejects.toThrow(/Hostname is required/);

    const created = await admin.mutation(api.assets.create, {
      assetTag: "PHONE-1",
      categoryId: category.categoryId,
      name: "Front desk phone",
      condition: "good",
      status: "in_stock",
      serials: [],
      customFields: [{ key: "hostname", valueJson: JSON.stringify("desk") }],
    });
    const detail = await admin.query(api.assets.get, { assetId: created.assetId });
    expect(detail.serials).toEqual([]);
    expect(detail.customFields).toEqual([{ key: "hostname", valueJson: JSON.stringify("desk") }]);
  });

  test("lets a tech create an asset and only a manager archive it", async () => {
    const { t, admin } = await boot();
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
    const viewer = await syncRole(t, {
      betterAuthUserId: "ba-viewer",
      entraObjectId: VIEWER_OID,
      displayName: "Vera",
      groupIds: [VIEWER_GROUP],
    });
    const tech = await syncRole(t, {
      betterAuthUserId: "ba-tech",
      entraObjectId: TECH_OID,
      displayName: "Theo",
      groupIds: [TECH_GROUP],
    });
    const manager = await syncRole(t, {
      betterAuthUserId: "ba-manager",
      entraObjectId: MANAGER_OID,
      displayName: "Mia",
      groupIds: [MANAGER_GROUP],
    });
    const category = await admin.mutation(api.categories.create, { name: "Monitors", kind: "asset" });
    await expect(
      viewer.mutation(api.assets.create, {
        assetTag: "MON-1",
        categoryId: category.categoryId,
        name: "Lobby monitor",
        condition: "good",
        status: "in_stock",
        serials: [],
        customFields: [],
      }),
    ).rejects.toThrow(/Missing permission/);
    const created = await tech.mutation(api.assets.create, {
      assetTag: "MON-1",
      categoryId: category.categoryId,
      name: "Lobby monitor",
      condition: "good",
      status: "in_stock",
      serials: [],
      customFields: [],
    });
    await expect(tech.mutation(api.assets.archive, { assetId: created.assetId })).rejects.toThrow(
      /Missing permission/,
    );
    await manager.mutation(api.assets.archive, { assetId: created.assetId });
    expect((await admin.query(api.assets.list, {})).assets).toEqual([]);
    expect((await admin.query(api.assets.get, { assetId: created.assetId })).isArchived).toBe(true);
  });

  test("writes a stock movement, balance, and audit together and replays an idempotency key", async () => {
    const { t, admin } = await boot();
    const location = await admin.mutation(api.locations.create, {
      name: "Cage",
      kind: "room",
      code: "CAGE",
    });
    const item = await admin.mutation(api.stock.create, { sku: "cable-hdmi", name: "HDMI cable" });
    const receipt = await admin.mutation(api.stock.move, {
      stockItemId: item.stockItemId,
      movementType: "receipt",
      quantity: 5,
      toLocationId: location.locationId,
      idempotencyKey: "receipt-1",
    });
    const replay = await admin.mutation(api.stock.move, {
      stockItemId: item.stockItemId,
      movementType: "receipt",
      quantity: 5,
      toLocationId: location.locationId,
      idempotencyKey: "receipt-1",
    });
    expect(replay).toMatchObject({ movementId: receipt.movementId, replayed: true });
    await admin.mutation(api.stock.move, {
      stockItemId: item.stockItemId,
      movementType: "issue",
      quantity: 2,
      fromLocationId: location.locationId,
    });
    const detail = await admin.query(api.stock.get, { stockItemId: item.stockItemId });
    expect(detail.balances).toEqual([{ locationId: location.locationId, locationName: "Cage", quantity: 3 }]);
    expect(detail.movements.map((movement) => movement.quantity).sort()).toEqual([-2, 5]);
    await expect(
      admin.mutation(api.stock.move, {
        stockItemId: item.stockItemId,
        movementType: "issue",
        quantity: 10,
        fromLocationId: location.locationId,
      }),
    ).rejects.toThrow(/negative/);
    const after = await admin.query(api.stock.get, { stockItemId: item.stockItemId });
    expect(after.movements).toHaveLength(2);
    expect(after.balances[0]?.quantity).toBe(3);
    const audits = await t.run(async (ctx) => ctx.db.query("auditEvents").take(40));
    expect(audits.some((event) => event.action === "stock.moved")).toBe(true);
  });

  test("records custody, an acknowledgment, and an audit without treating a scan as an asset", async () => {
    const { t, admin } = await boot();
    await admin.mutation(api.authz.upsertGroupMapping, {
      entraGroupObjectId: VIEWER_GROUP,
      roleKey: "viewer",
    });
    const viewer = await syncRole(t, {
      betterAuthUserId: "ba-viewer",
      entraObjectId: VIEWER_OID,
      displayName: "Vera",
      groupIds: [VIEWER_GROUP],
    });
    const people = await admin.query(api.people.list, {});
    const assignee = people.people.find((person) => person.displayName === "Vera");
    expect(assignee).toBeTruthy();
    const category = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    const created = await admin.mutation(api.assets.create, {
      assetTag: "LAPTOP-9",
      categoryId: category.categoryId,
      name: "Spare laptop",
      condition: "good",
      status: "in_stock",
      serials: [],
      customFields: [],
    });
    const assigned = await admin.mutation(api.custody.assign, {
      assetId: created.assetId,
      assigneeId: assignee!.id,
    });
    const asset = await admin.query(api.assets.get, { assetId: created.assetId });
    expect(asset.status).toBe("assigned");
    expect(asset.assigneeId).toBe(assignee!.id);
    const history = await admin.query(api.custody.assignmentsForAsset, { assetId: created.assetId });
    expect(history.assignments[0]).toMatchObject({
      status: "active",
      suggestedFromIntune: false,
    });
    const pending = await viewer.query(api.custody.pendingAcknowledgments, {});
    expect(pending.acknowledgments.map((row) => row.acknowledgmentId)).toEqual([
      assigned.acknowledgmentId,
    ]);
    const lookedUp = await admin.query(api.scan.identify, { code: "NOT-A-REAL-TAG" });
    expect(lookedUp.matches).toEqual([]);
    expect((await admin.query(api.assets.list, {})).assets).toHaveLength(1);

    const audits = await t.run(async (ctx) => ctx.db.query("auditEvents").take(40));
    expect(audits.some((event) => event.action === "custody.assigned")).toBe(true);
    expect(audits.some((event) => event.action === "stock.moved")).toBe(false);
  });

  test("archives an empty category even when 55+ active stock items exist in other categories", async () => {
    const { admin } = await boot();
    const busyCat = await admin.mutation(api.categories.create, { name: "Cables", kind: "stock" });
    const emptyCat = await admin.mutation(api.categories.create, { name: "Unused Category", kind: "stock" });
    for (let i = 0; i < 55; i += 1) {
      await admin.mutation(api.stock.create, {
        sku: `CBL-${i}`,
        name: `Cable ${i}`,
        categoryId: busyCat.categoryId,
      });
    }
    await expect(
      admin.mutation(api.categories.archive, { categoryId: busyCat.categoryId }),
    ).rejects.toThrow(/Archive or move the stock items in this category first/);

    await admin.mutation(api.categories.archive, { categoryId: emptyCat.categoryId });
    const cats = await admin.query(api.categories.list, {});
    expect(cats.categories.some((c) => c.id === emptyCat.categoryId)).toBe(false);
  });
});