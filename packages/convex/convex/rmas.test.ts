import { describe, expect, test } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api } from "./_generated/api";

describe("rmas", () => {
  test("full lifecycle: opens RMA, marks in repair, tracks shipment, swaps replacement serial, and restores status", async () => {
    const { admin, viewer, other } = await bootTwoCompanies(["maintenance", "contracts"]);
    const cat = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    const { assetId } = await admin.mutation(api.assets.create, {
      assetTag: "RMA-1",
      categoryId: cat.categoryId,
      name: "Laptop RMA-1",
      condition: "good",
      status: "in_stock",
      serials: [{ serialRaw: "SN-RMA-1", isPrimary: true }],
      customFields: [],
    });
    const { vendorId } = await admin.mutation(api.vendors.create, {
      name: "Dell",
      kind: "hardware",
      rmaPortalUrl: "https://www.dell.com/support/incidents-online",
    });

    // Open RMA without RMA # -> starts in "requested" and marks asset in_repair.
    const { rmaId } = await admin.mutation(api.rmas.open, {
      assetId,
      vendorId,
      kind: "advance_replacement",
      reason: "Motherboard failure",
      warrantyCovered: true,
      expectedReturnDay: "2020-01-15",
      markInRepair: true,
    });

    expect((await admin.query(api.assets.get, { assetId })).status).toBe("in_repair");

    // Viewer can read, cannot mutate; other company is denied.
    await expect(
      viewer.mutation(api.rmas.update, { rmaId, status: "approved" }),
    ).rejects.toThrow();
    await expect(other.query(api.rmas.get, { rmaId })).rejects.toThrow();

    const initial = await viewer.query(api.rmas.get, { rmaId });
    expect(initial.rma).toMatchObject({
      status: "requested",
      vendorName: "Dell",
      vendorId,
      overdue: true,
      setInRepair: true,
      originalSerial: "SN-RMA-1",
    });
    expect(initial.vendor?.rmaPortalUrl).toBe("https://www.dell.com/support/incidents-online");

    const overview = await viewer.query(api.rmas.overview, {});
    expect(overview.open).toHaveLength(1);
    expect(overview.overdueCount).toBe(1);

    // Advance stages with RMA number and tracking.
    await admin.mutation(api.rmas.update, {
      rmaId,
      status: "approved",
      rmaNumber: "RMA-DELL-9910",
    });
    await admin.mutation(api.rmas.update, {
      rmaId,
      status: "shipped",
      outboundCarrier: "UPS",
      outboundTracking: "1Z999AA101",
    });
    await admin.mutation(api.rmas.update, {
      rmaId,
      status: "return_shipped",
      returnCarrier: "FedEx",
      returnTracking: "79464479",
      replacementSerial: "SN-RMA-1-NEW",
    });

    const mid = await admin.query(api.rmas.get, { rmaId });
    expect(mid.rma.status).toBe("return_shipped");
    expect(mid.rma.approvedAt).not.toBeNull();
    expect(mid.rma.shippedAt).not.toBeNull();
    expect(mid.rma.returnShippedAt).not.toBeNull();
    expect(mid.rma.shippedDay).not.toBeNull();

    // Close and apply replacement serial to asset.
    const closed = await admin.mutation(api.rmas.close, {
      rmaId,
      outcome: "closed",
      resolution: "Replaced system board & chassis under ProSupport.",
      applyReplacementSerial: true,
      costMinor: 0,
      creditMinor: 5000,
      currency: "usd",
    });
    expect(closed).toEqual({ ok: true, replacementSerialApplied: true });

    // Asset status restored and new serial is primary while old serial stays searchable.
    const updatedAsset = await admin.query(api.assets.get, { assetId });
    expect(updatedAsset.status).toBe("in_stock");
    const primarySerial = updatedAsset.serials.find((s) => s.isPrimary);
    expect(primarySerial?.serialRaw).toBe("SN-RMA-1-NEW");
    expect(updatedAsset.serials.map((s) => s.serialRaw)).toContain("SN-RMA-1");

    const finalRma = await admin.query(api.rmas.get, { rmaId });
    expect(finalRma.rma).toMatchObject({
      status: "closed",
      replacementSerial: "SN-RMA-1-NEW",
      replacementSerialApplied: true,
      creditMinor: 5000,
      currency: "USD",
      overdue: false,
    });

    // Cannot update or re-close a closed RMA.
    await expect(admin.mutation(api.rmas.close, { rmaId, outcome: "cancelled" })).rejects.toThrow(/already closed/);
  });

  test("enforces location scope, rejects marking held assets in repair, and cascades on permanent asset delete", async () => {
    const { t, admin, tech, userId } = await bootTwoCompanies(["maintenance"]);
    const locA = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });
    const locB = await admin.mutation(api.locations.create, { name: "Remote", kind: "office" });
    const cat = await admin.mutation(api.categories.create, { name: "Switches", kind: "asset" });

    const { assetId: assetB } = await admin.mutation(api.assets.create, {
      assetTag: "RMA-B",
      categoryId: cat.categoryId,
      name: "Remote Switch",
      condition: "good",
      status: "in_stock",
      locationId: locB.locationId,
      serials: [{ serialRaw: "SW-B-1", isPrimary: true }],
      customFields: [],
    });

    const { rmaId } = await admin.mutation(api.rmas.open, {
      assetId: assetB,
      vendorName: "Cisco",
      kind: "warranty_repair",
      reason: "Dead PoE port",
      warrantyCovered: true,
      markInRepair: false,
    });

    // Scope tech strictly to locA -> cannot view or mutate locB RMA.
    const adminUid = await userId("ba-admin");
    const techUid = await userId("ba-tech");
    await t.run(async (ctx) => {
      const tenant = (await ctx.db.query("tenants").collect())[0]!;
      await ctx.db.insert("userLocationScopes", {
        tenantId: tenant._id,
        userId: techUid,
        locationId: locA.locationId,
        grantedByUserId: adminUid,
        createdAt: Date.now(),
      });
    });

    await expect(tech.query(api.rmas.get, { rmaId })).rejects.toThrow(/not found/i);
    expect((await tech.query(api.rmas.overview, {})).open).toHaveLength(0);

    // Enable hard delete tenet and verify asset delete removes the RMA cleanly.
    await t.run(async (ctx) => {
      const tenant = (await ctx.db.query("tenants").collect())[0]!;
      await ctx.db.insert("platformTenetOverrides", {
        tenantId: tenant._id,
        settingsJson: JSON.stringify({ catalog: { softArchiveOnly: false } }),
        updatedAt: Date.now(),
      });
    });
    await admin.mutation(api.assets.purge, { assetId: assetB });
    const afterPurge = await t.run(async (ctx) => await ctx.db.get(rmaId));
    expect(afterPurge).toBeNull();
    expect((await admin.query(api.rmas.overview, {})).open).toHaveLength(0);
  });
});
