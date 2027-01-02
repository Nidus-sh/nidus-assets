/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api } from "./_generated/api";

describe("unified outbound, RMA, and return shipments", () => {
  test("creates shipment, validates tracking URLs, tracks stages, and enforces isolation & deletion rules", async () => {
    const { admin, viewer, other } = await bootTwoCompanies();
    const laptop = await makeAsset(admin, "SHIP-1");

    // Viewer cannot create shipments
    await expect(
      viewer.mutation(api.shipments.create, {
        direction: "outbound_deployment",
        carrier: "ups",
        recipientName: "Alex",
        assetIds: [laptop],
      }),
    ).rejects.toThrow();

    // Unsafe custom tracking URL rejected
    await expect(
      admin.mutation(api.shipments.create, {
        direction: "outbound_deployment",
        carrier: "other",
        trackingUrl: "javascript:alert(1)",
        recipientName: "Alex",
        assetIds: [laptop],
      }),
    ).rejects.toThrow(/https/i);

    const { shipmentId } = await admin.mutation(api.shipments.create, {
      direction: "outbound_deployment",
      status: "draft",
      carrier: "ups",
      trackingNumber: "1Z999AA101",
      recipientName: "Alex Rivera",
      recipientAddress: "123 Congress Ave, Austin, TX",
      assetIds: [laptop],
      notes: "Include power brick",
    });

    // Other tenant cannot view shipment
    await expect(other.query(api.shipments.get, { shipmentId })).rejects.toThrow(/not found/i);

    const detail = await admin.query(api.shipments.get, { shipmentId });
    expect(detail.shipment.resolvedTrackingUrl).toBe("https://www.ups.com/track?tracknum=1Z999AA101");
    expect(detail.assets).toHaveLength(1);
    expect(detail.shipment.shippedAt).toBeNull();

    // Advance to shipped -> stamps shippedAt, then delivered -> stamps deliveredAt
    await admin.mutation(api.shipments.updateStatus, { shipmentId, status: "shipped" });
    const shipped = await admin.query(api.shipments.get, { shipmentId });
    expect(shipped.shipment.shippedAt).toBeTruthy();
    expect(shipped.shipment.deliveredAt).toBeNull();

    await admin.mutation(api.shipments.updateStatus, { shipmentId, status: "delivered" });
    const delivered = await admin.query(api.shipments.get, { shipmentId });
    expect(delivered.shipment.deliveredAt).toBeTruthy();

    // Cannot delete delivered shipment
    await expect(admin.mutation(api.shipments.remove, { shipmentId })).rejects.toThrow(/draft or cancelled/i);

    // Draft shipment can be deleted
    const { shipmentId: draftId } = await admin.mutation(api.shipments.create, {
      direction: "inbound_return",
      status: "draft",
      carrier: "fedex",
      recipientName: "HQ Receiving",
      assetIds: [laptop],
    });
    await admin.mutation(api.shipments.remove, { shipmentId: draftId });
    await expect(admin.query(api.shipments.get, { shipmentId: draftId })).rejects.toThrow(/not found/i);
  });
});
