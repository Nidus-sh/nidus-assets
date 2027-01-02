/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";

describe("Wave 3E: Public API full write parity across resources", () => {
  test("supports assign, return, telemetry, stock movements, vendors, shipments, repairs, contracts, license seats, and POs with scope enforcement", async () => {
    const { t, admin } = await bootTwoCompanies(["api", "inventory", "maintenance", "contracts", "licenses", "invoices"]);
    const assetId = await makeAsset(admin, "API-W3");
    const { locationId: hq } = await admin.mutation(api.locations.create, { name: "HQ Warehouse", kind: "office" });
    const { stockItemId } = await admin.mutation(api.stock.create, { sku: "CBL-USB", name: "USB-C Cable", unit: "ea" });
    const { licenseId } = await admin.mutation(api.licenses.create, {
      name: "Figma Pro",
      kind: "saas",
      seats: 2,
      autoRenews: true,
    });

    const readOnly = await admin.mutation(api.publicApi.createKey, { name: "RO", scopes: ["assets.read"] });
    const full = await admin.mutation(api.publicApi.createKey, {
      name: "Automation",
      scopes: [
        "assets.read",
        "assets.write",
        "inventory.read",
        "inventory.write",
        "vendors.read",
        "vendors.write",
        "shipments.read",
        "shipments.write",
        "maintenance.write",
        "contracts.read",
        "contracts.write",
        "licenses.read",
        "licenses.write",
        "purchase_orders.read",
        "purchase_orders.write",
      ],
    });

    // Scope enforcement blocks write on read-only key
    expect(
      await t.mutation(internal.publicApi.write, {
        keyId: readOnly.keyId,
        method: "POST",
        resource: "vendors",
        body: { name: "Blocked Vendor" },
      }),
    ).toMatchObject({ status: 403 });

    // 1. Asset assign (to location) and return
    const assigned = await t.mutation(internal.publicApi.write, {
      keyId: full.keyId,
      method: "POST",
      resource: "assets",
      id: "API-W3",
      subresource: "assign",
      body: { locationId: hq, notes: "Kiosk mount" },
    });
    expect(assigned).toMatchObject({ status: 200, body: { assetTag: "API-W3", status: "assigned" } });

    const returned = await t.mutation(internal.publicApi.write, {
      keyId: full.keyId,
      method: "POST",
      resource: "assets",
      id: "API-W3",
      subresource: "return",
      body: { condition: "good" },
    });
    expect(returned).toMatchObject({ status: 200, body: { assetTag: "API-W3", status: "in_stock" } });

    // 2. Asset telemetry + installed software snapshot
    const tel = await t.mutation(internal.publicApi.write, {
      keyId: full.keyId,
      method: "POST",
      resource: "assets",
      id: "API-W3",
      subresource: "telemetry",
      body: {
        encryptionState: "encrypted",
        complianceState: "compliant",
        osName: "macOS 15",
        ramGb: 16,
        installedSoftware: [
          { name: "Figma Pro", version: "124.0", publisher: "Figma" },
          { name: "Slack", version: "4.41" },
        ],
      },
    });
    expect(tel).toMatchObject({ status: 200, body: { assetTag: "API-W3", installedSoftwareCount: 2 } });
    const posture = await admin.query(api.endpointPosture.forAsset, { assetId });
    expect(posture?.telemetry?.encryptionState).toBe("encrypted");
    expect(posture?.installedSoftware).toHaveLength(2);

    // 3. Stock movement receipt via SKU
    const move = await t.mutation(internal.publicApi.write, {
      keyId: full.keyId,
      method: "POST",
      resource: "stock",
      id: "movements",
      body: { sku: "CBL-USB", movementType: "receipt", quantity: 10, toLocationId: hq, reason: "PO delivery" },
    });
    expect(move).toMatchObject({ status: 201 });
    const item = await admin.query(api.stock.get, { stockItemId });
    expect(item?.balances.reduce((sum, b) => sum + b.quantity, 0)).toBe(10);

    // 4. Vendors POST + PATCH + GET
    const vendorCreate = await t.mutation(internal.publicApi.write, {
      keyId: full.keyId,
      method: "POST",
      resource: "vendors",
      body: { name: "CDW Direct", kind: "reseller", website: "https://www.cdw.com" },
    });
    expect(vendorCreate.status).toBe(201);
    const vendorId = (vendorCreate.body as { id: string }).id;
    const vendorPatch = await t.mutation(internal.publicApi.write, {
      keyId: full.keyId,
      method: "PATCH",
      resource: "vendors",
      id: vendorId,
      body: { paymentTerms: "Net 30" },
    });
    expect(vendorPatch.status).toBe(200);

    // 5. Shipments POST + PATCH
    const shipCreate = await t.mutation(internal.publicApi.write, {
      keyId: full.keyId,
      method: "POST",
      resource: "shipments",
      body: { direction: "outbound_deployment", carrier: "ups", recipientName: "Jordan", trackingNumber: "1Z12345", assetTags: ["API-W3"] },
    });
    expect(shipCreate.status).toBe(201);
    const shipmentId = (shipCreate.body as { id: string }).id;
    expect(
      await t.mutation(internal.publicApi.write, {
        keyId: full.keyId,
        method: "PATCH",
        resource: "shipments",
        id: shipmentId,
        body: { status: "delivered" },
      }),
    ).toMatchObject({ status: 200, body: { status: "delivered" } });

    // 6. Repairs POST
    expect(
      await t.mutation(internal.publicApi.write, {
        keyId: full.keyId,
        method: "POST",
        resource: "repairs",
        body: { assetTag: "API-W3", title: "Screen hinge", costMinor: 15_000, currency: "USD" },
      }),
    ).toMatchObject({ status: 201, body: { status: "open" } });

    // 7. Contracts POST
    expect(
      await t.mutation(internal.publicApi.write, {
        keyId: full.keyId,
        method: "POST",
        resource: "contracts",
        body: { name: "AppleCare+ Fleet", kind: "warranty", costMinor: 50_000, currency: "USD" },
      }),
    ).toMatchObject({ status: 201, body: { name: "AppleCare+ Fleet" } });

    // 8. License seat assignment POST
    expect(
      await t.mutation(internal.publicApi.write, {
        keyId: full.keyId,
        method: "POST",
        resource: "licenses",
        id: licenseId,
        subresource: "seats",
        body: { assetTag: "API-W3" },
      }),
    ).toMatchObject({ status: 201 });

    // 9. Purchase order POST respecting approval threshold
    await admin.mutation(api.fiscal.setPoApprovalThreshold, { thresholdMinor: 100_000 });
    const poRes = await t.mutation(internal.publicApi.write, {
      keyId: full.keyId,
      method: "POST",
      resource: "purchase-orders",
      body: {
        number: "PO-API-001",
        vendor: "CDW Direct",
        expectedDay: "2026-12-01",
        costCenter: "IT",
        currency: "USD",
        lines: [{ name: "MacBook Pro 14", quantity: 2, unitCostMinor: 200_000 }],
      },
    });
    expect(poRes).toMatchObject({ status: 201, body: { number: "PO-API-001", status: "pending_approval", totalMinor: 400_000 } });

    // Read endpoints for new resources work
    const tenantId = (await t.run(async (ctx) => (await ctx.db.get(full.keyId))!.tenantId));
    const readPo = await t.query(internal.publicApi.read, {
      tenantId,
      scopes: ["purchase_orders.read"],
      resource: "purchase-orders",
      id: "PO-API-001",
    });
    expect(readPo).toMatchObject({ status: 200, body: { number: "PO-API-001", status: "pending_approval" } });
  });
});
