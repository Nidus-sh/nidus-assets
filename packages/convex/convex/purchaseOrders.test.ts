import { describe, expect, test } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api } from "./_generated/api";
import { deliveryInput, orderLineInput } from "@itam/shared";

async function setup() {
  const clients = await bootTwoCompanies();
  const { admin, t, userId } = clients;
  const { categoryId } = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
  const { stockItemId } = await admin.mutation(api.stock.create, { sku: "HDMI-1", name: "HDMI cable" });
  const { locationId } = await admin.mutation(api.locations.create, { name: "Warehouse", code: "HQ", kind: "room" });
  const order = {
    number: "PO-12",
    vendor: "Acme",
    currency: "USD",
    expectedDay: "2027-01-02",
    costCenter: "Field IT",
    lines: [
      { stockItemId, quantity: 3, unitCostMinor: 500 },
      { categoryId, model: "Air", quantity: 2, unitCostMinor: 100000 },
    ],
  };
  const orderId = await admin.mutation(api.purchaseOrders.create, order);
  const delivery = {
    orderId,
    revision: 1,
    locationId,
    lines: [
      { quantity: 1, serials: [] },
      { quantity: 1, serials: ["A-1"] },
    ],
  };
  const actor = await userId("ba-admin");
  const tenantId = await t.run(async (ctx) => (await ctx.db.get(actor))!.tenantId);
  const invoiceId = await t.run((ctx) =>
    ctx.db.insert("invoices", {
      tenantId,
      invoiceNumber: "B-20",
      createdAt: Date.now(),
      contentType: "application/pdf",
      contentSha256: "po",
      fileName: "po.pdf",
      searchText: "acme",
    }),
  );
  return { ...clients, order, delivery, orderId, stockItemId, invoiceId, tenantId, actor };
}
describe("purchase orders", () => {
  test("partial and final deliveries create only received inventory and reject stale retries", async () => {
    const { admin, t, delivery, orderId, stockItemId } = await setup();
    expect((await admin.query(api.purchaseOrders.get, { orderId })).totalMinor).toBe(201500);
    expect((await admin.query(api.stock.get, { stockItemId })).balances).toHaveLength(0);
    const result = await admin.mutation(api.purchaseOrders.receive, delivery);
    expect(result.status).toBe("partial");
    const order = await admin.query(api.purchaseOrders.get, { orderId });
    expect(order.assets).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.get(order.assets[0]!.id))).toMatchObject({
      vendor: "Acme",
      costCenter: "Field IT",
      purchaseCurrency: "USD",
      purchaseCostMinor: 100000,
      model: "Air",
      status: "in_stock",
      locationId: delivery.locationId,
    });
    await expect(admin.mutation(api.purchaseOrders.receive, delivery)).rejects.toThrow(/changed/);
    await expect(
      admin.mutation(api.purchaseOrders.receive, {
        ...delivery,
        revision: 2,
        lines: [
          { quantity: 3, serials: [] },
          { quantity: 0, serials: [] },
        ],
      }),
    ).rejects.toThrow(/quantity/);
    expect(
      (
        await admin.mutation(api.purchaseOrders.receive, {
          ...delivery,
          revision: 2,
          lines: [
            { quantity: 2, serials: [] },
            { quantity: 1, serials: ["A-2"] },
          ],
        })
      ).status,
    ).toBe("received");
    expect((await admin.query(api.stock.get, { stockItemId })).balances[0]!.quantity).toBe(3);
    expect((await admin.query(api.purchaseOrders.get, { orderId })).assets).toHaveLength(2);
    await expect(admin.mutation(api.purchaseOrders.receive, { ...delivery, revision: 3 })).rejects.toThrow(/closed/);
  });
  test("duplicate serial rolls back stock and the previous device", async () => {
    const { admin, delivery, orderId, stockItemId } = await setup();
    await expect(
      admin.mutation(api.purchaseOrders.receive, {
        ...delivery,
        lines: [
          { quantity: 1, serials: [] },
          { quantity: 2, serials: ["A-1", "a1"] },
        ],
      }),
    ).rejects.toThrow(/already/);
    expect((await admin.query(api.purchaseOrders.get, { orderId })).status).toBe("ordered");
    expect((await admin.query(api.assets.list, {})).assets).toHaveLength(0);
    expect((await admin.query(api.stock.get, { stockItemId })).balances).toHaveLength(0);
    await admin.mutation(api.purchaseOrders.cancel, { orderId, revision: 1 });
    await expect(admin.mutation(api.purchaseOrders.receive, delivery)).rejects.toThrow(/closed/);
  });
  test("enforces permissions, location scope, tenant, dates, prices and unique references", async () => {
    const { admin, other, viewer, tech, orderId, order, t, userId, tenantId, actor, delivery } = await setup();
    await expect(admin.mutation(api.purchaseOrders.create, { ...order, number: " po-12 " })).rejects.toThrow(/already/);
    await expect(
      admin.mutation(api.purchaseOrders.create, { ...order, number: "other", expectedDay: "2027-02-29" }),
    ).rejects.toThrow();
    await expect(
      admin.mutation(api.purchaseOrders.create, {
        ...order,
        number: "other",
        lines: [{ ...order.lines[0]!, unitCostMinor: -1 }],
      }),
    ).rejects.toThrow();
    await expect(other.query(api.purchaseOrders.get, { orderId })).rejects.toThrow();
    await expect(viewer.query(api.purchaseOrders.list, {})).rejects.toThrow();
    await expect(tech.mutation(api.purchaseOrders.receive, delivery)).rejects.toThrow();
    const techId = await userId("ba-tech");
    await t.run((ctx) =>
      ctx.db.insert("userLocationScopes", {
        tenantId,
        userId: techId,
        grantedByUserId: actor,
        locationId: delivery.locationId,
        createdAt: Date.now(),
      }),
    );
    await expect(tech.query(api.purchaseOrders.list, {})).rejects.toThrow(/every location/);
  });
  test("a read suggests the PO and flags changed quantities, prices, vendor and total without posting inventory", async () => {
    const { admin, t, orderId, delivery, invoiceId, stockItemId } = await setup();
    const base = { manufacturer: null, partNumber: null, categoryName: null, serialNumbers: [], lineTotal: null, model: null };
    const read = {
      vendor: "Acme",
      purchaseOrderNumber: "po-12",
      invoiceNumber: "B-20",
      invoiceDate: null,
      total: 2015,
      currency: "USD",
      lines: [
        { ...base, kind: "asset" as const, description: "Computer", model: "Air", quantity: 2, unitPrice: 1000 },
        { ...base, kind: "stock" as const, description: "Cable", partNumber: "HDMI-1", quantity: 3, unitPrice: 5 },
      ],
    };
    await admin.mutation(api.invoiceImport.saveDeviceRead, { invoiceId, readBy: "apple:test", read });
    expect((await admin.query(api.purchaseOrders.forInvoice, { invoiceId }))[0]).toMatchObject({
      id: orderId,
      suggested: true,
      issues: [],
    });
    await admin.mutation(api.purchaseOrders.receive, delivery);
    await admin.mutation(api.purchaseOrders.setInvoice, { orderId, invoiceId, unlink: false });
    expect((await admin.query(api.purchaseOrders.get, { orderId })).invoice?.issues).toEqual([]);
    await admin.mutation(api.purchaseOrders.receive, {
      ...delivery,
      revision: 3,
      lines: [
        { quantity: 2, serials: [] },
        { quantity: 1, serials: ["A-2"] },
      ],
    });
    expect(await t.run((ctx) => ctx.db.query("invoiceAssetLinks").collect())).toHaveLength(2);
    expect(await t.run((ctx) => ctx.db.query("invoiceStockLinks").collect())).toHaveLength(1);
    await admin.mutation(api.invoiceImport.saveDeviceRead, {
      invoiceId,
      readBy: "apple:test",
      read: { ...read, vendor: "Other", total: 100, lines: [{ ...read.lines[0]!, quantity: 1, unitPrice: 100 }] },
    });
    const issues = (await admin.query(api.purchaseOrders.get, { orderId })).invoice!.issues.join(" ");
    expect(issues).toMatch(/vendor.*total.*price.*invoiced/i);
    await admin.mutation(api.purchaseOrders.setInvoice, { orderId, invoiceId, unlink: true });
    expect(await t.run((ctx) => ctx.db.query("invoiceAssetLinks").collect())).toHaveLength(0);
    expect((await admin.query(api.stock.get, { stockItemId })).balances[0]!.quantity).toBe(3);
  });
  test("a pre-linked invoice keeps manual links and protects the links created on receipt", async () => {
    const { admin, t, orderId, invoiceId, delivery, stockItemId } = await setup();
    await admin.mutation(api.invoices.link, { invoiceId, stockItemId });
    await admin.mutation(api.purchaseOrders.setInvoice, { orderId, invoiceId, unlink: false });
    await admin.mutation(api.purchaseOrders.receive, { ...delivery, revision: 2 });
    const assetId = (await admin.query(api.purchaseOrders.get, { orderId })).assets[0]!.id;
    await expect(admin.mutation(api.invoices.unlink, { invoiceId, assetId })).rejects.toThrow(/purchase order/);
    await admin.mutation(api.purchaseOrders.setInvoice, { orderId, invoiceId, unlink: true });
    expect(await t.run((ctx) => ctx.db.query("invoiceStockLinks").collect())).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("invoiceAssetLinks").collect())).toHaveLength(0);
  });
  test("rereading preserves a prior review warning and a conflicting SKU overrides a matching description", async () => {
    const { admin, invoiceId, orderId } = await setup();
    const input = {
      invoiceId,
      readBy: "apple:test",
      read: {
        vendor: "Acme",
        purchaseOrderNumber: "PO-12",
        invoiceNumber: "B-20",
        invoiceDate: null,
        total: 2015,
        currency: "USD",
        lines: [
          {
            kind: "stock" as const,
            description: "HDMI cable",
            partNumber: "HDMI-2",
            quantity: 3,
            unitPrice: 5,
            manufacturer: null,
            model: null,
            categoryName: null,
            serialNumbers: [],
            lineTotal: null,
          },
        ],
      },
    };
    const { extractionId } = await admin.mutation(api.invoiceImport.saveDeviceRead, input);
    await admin.mutation(api.invoiceImport.markApplied, { extractionId, summaryJson: JSON.stringify({ stockLines: 1 }) });
    await admin.mutation(api.invoiceImport.saveDeviceRead, input);
    const [match] = await admin.query(api.purchaseOrders.forInvoice, { invoiceId });
    expect(match?.issues.join(" ")).toMatch(/already reviewed.*unmatched invoice line.*HDMI cable/);
    await admin.mutation(api.purchaseOrders.setInvoice, { orderId, invoiceId, unlink: false });
    expect((await admin.query(api.purchaseOrders.get, { orderId })).invoice?.issues).toEqual(match?.issues);
  });
  test("the editors preserve cents and count scans", () => {
    expect(orderLineInput({ stockItemId: "x", cost: "12.01", quantity: "2" }).unitCostMinor).toBe(1201);
    expect(() => orderLineInput({ stockItemId: "x", cost: "", quantity: "1" })).toThrow();
    expect(deliveryInput({ quantity: "", serials: ["A", "B", " "], fields: {} }).quantity).toBe(2);
  });
});
