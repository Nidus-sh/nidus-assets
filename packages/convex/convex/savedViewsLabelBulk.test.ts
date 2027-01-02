/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api } from "./_generated/api";

describe("saved views, label settings, multi-facet filters, and bulk asset operations", () => {
  test("savedViews enforces personal vs shared rules, RBAC, and tenant isolation", async () => {
    const { admin, viewer, other } = await bootTwoCompanies();

    // Viewer can save a personal view, cannot share a company view.
    await expect(
      viewer.mutation(api.savedViews.save, {
        name: "Bad shared",
        shared: true,
        filtersJson: JSON.stringify({ status: "in_stock" }),
      }),
    ).rejects.toThrow(/share views/i);

    const { viewId: viewerView } = await viewer.mutation(api.savedViews.save, {
      name: "My expiring laptops",
      shared: false,
      filtersJson: JSON.stringify({ status: "assigned", warranty: "expiring_30" }),
    });

    // Admin can save a shared view visible to viewer, while viewer's personal view stays private.
    const { viewId: sharedView } = await admin.mutation(api.savedViews.save, {
      name: "All In-Stock Gear",
      shared: true,
      filtersJson: JSON.stringify({ status: "in_stock", assignment: "unassigned" }),
    });

    const viewerList = await viewer.query(api.savedViews.list, {});
    expect(viewerList.views.map((v) => v.id)).toEqual([sharedView, viewerView]);
    expect(viewerList.canShare).toBe(false);

    const adminList = await admin.query(api.savedViews.list, {});
    expect(adminList.views.map((v) => v.id)).toEqual([sharedView]);
    expect(adminList.canShare).toBe(true);

    // Cross-tenant cannot see or remove another company's saved view.
    expect((await other.query(api.savedViews.list, {})).views).toHaveLength(0);
    await expect(other.mutation(api.savedViews.remove, { viewId: sharedView })).rejects.toThrow(/not found/i);

    // Viewer cannot remove admin's shared view, but can remove their own.
    await expect(viewer.mutation(api.savedViews.remove, { viewId: sharedView })).rejects.toThrow(/own saved views/i);
    await viewer.mutation(api.savedViews.remove, { viewId: viewerView });
    expect((await viewer.query(api.savedViews.list, {})).views.map((v) => v.id)).toEqual([sharedView]);
  });

  test("labelSettings defaults, admin save/reset, and non-admin protection", async () => {
    const { admin, viewer } = await bootTwoCompanies();

    const defaults = await viewer.query(api.labelSettings.get, {});
    expect(defaults.isCustom).toBe(false);
    expect(defaults.defaultSizeId).toBe("30334");
    expect(defaults.barcodeKind).toBe("qr");

    await expect(
      viewer.mutation(api.labelSettings.save, {
        defaultSizeId: "zebra_2x1",
        barcodeKind: "both",
        showTag: true,
        showName: true,
        showSerial: true,
        showModel: false,
        showCompany: true,
        footerText: "Return to IT",
      }),
    ).rejects.toThrow();

    await admin.mutation(api.labelSettings.save, {
      defaultSizeId: "zebra_2x1",
      barcodeKind: "both",
      showTag: true,
      showName: true,
      showSerial: true,
      showModel: true,
      showCompany: true,
      footerText: "Property of Contoso",
    });

    const saved = await viewer.query(api.labelSettings.get, {});
    expect(saved).toMatchObject({
      isCustom: true,
      defaultSizeId: "zebra_2x1",
      barcodeKind: "both",
      showTag: true,
      showSerial: true,
      footerText: "Property of Contoso",
    });

    await admin.mutation(api.labelSettings.reset, {});
    expect((await admin.query(api.labelSettings.get, {})).isCustom).toBe(false);
  });

  test("assets listPage multi-facet filters, bulkUpdate, and bulkArchive with safety skips", async () => {
    const { admin, viewer, tech, userId } = await bootTwoCompanies();
    const { locationId: hq } = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });
    const { locationId: room } = await admin.mutation(api.locations.create, {
      name: "Room 201",
      kind: "room",
      parentId: hq,
    });
    const { vendorId: dellId } = await admin.mutation(api.vendors.create, {
      name: "Dell Technologies",
      kind: "hardware",
      aliases: ["Dell"],
    });

    const a1 = await makeAsset(admin, "BLK-1");
    const a2 = await makeAsset(admin, "BLK-2");
    const a1Doc = await admin.query(api.assets.get, { assetId: a1 });
    const a2Doc = await admin.query(api.assets.get, { assetId: a2 });

    const now = Date.now();
    await admin.mutation(api.assets.update, {
      assetId: a1,
      assetTag: a1Doc.assetTag,
      categoryId: a1Doc.categoryId,
      name: "HQ Dell Laptop",
      condition: "good",
      status: "in_stock",
      locationId: room,
      vendor: "Dell",
      warrantyExpiresAt: now + 15 * 86_400_000,
      serials: [{ serialRaw: "SN-BLK-1", isPrimary: true }],
      customFields: [],
    });
    await admin.mutation(api.assets.update, {
      assetId: a2,
      assetTag: a2Doc.assetTag,
      categoryId: a2Doc.categoryId,
      name: "Damaged Spare",
      condition: "damaged",
      status: "in_stock",
      vendor: "HP",
      serials: [{ serialRaw: "SN-BLK-2", isPrimary: true }],
      customFields: [],
    });

    // Assign a1 so bulkArchive must safely skip it while archiving a2.
    const techUserId = await userId("ba-tech");
    await admin.mutation(api.custody.assign, { assetId: a1, assigneeId: techUserId });

    // Multi-facet filter: parent location includes child room, vendorId alias matches "Dell", warranty expiring_30.
    const page1 = await admin.query(api.assets.listPage, {
      locationId: hq,
      vendorId: dellId,
      warranty: "expiring_30",
      assignment: "assigned",
      paginationOpts: { numItems: 20, cursor: null },
    });
    expect(page1.page.map((x) => x.id)).toEqual([a1]);

    // Filter by condition=damaged + unassigned.
    const page2 = await admin.query(api.assets.listPage, {
      condition: "damaged",
      assignment: "unassigned",
      paginationOpts: { numItems: 20, cursor: null },
    });
    expect(page2.page.map((x) => x.id)).toEqual([a2]);

    // Viewer cannot bulk edit or archive.
    await expect(
      viewer.mutation(api.assets.bulkUpdate, { assetIds: [a2], condition: "fair" }),
    ).rejects.toThrow();

    // Bulk update sets condition + costCenter on a2, skips status change on assigned a1.
    const upd = await admin.mutation(api.assets.bulkUpdate, {
      assetIds: [a1, a2],
      status: "retired",
      condition: "fair",
      costCenter: "OPS",
    });
    expect(upd.updated).toBe(1);
    expect(upd.skipped.length).toBe(1);
    expect(upd.skipped[0]?.assetTag).toBe("BLK-1");
    expect((await admin.query(api.assets.get, { assetId: a2 })).costCenter).toBe("OPS");

    // Bulk archive skips assigned a1 and archives a2.
    const arch = await admin.mutation(api.assets.bulkArchive, { assetIds: [a1, a2] });
    expect(arch.archived).toBe(1);
    expect(arch.skipped.map((s) => s.assetTag)).toEqual(["BLK-1"]);
    expect((await admin.query(api.assets.get, { assetId: a2 })).isArchived).toBe(true);

    // Location-scoped tech cannot bulk update out-of-scope assets.
    await admin.mutation(api.companyUsers.setLocationScope, { userId: techUserId, locationIds: [room] });
    const a3 = await makeAsset(admin, "BLK-3");
    await expect(
      tech.mutation(api.assets.bulkUpdate, { assetIds: [a3], condition: "fair" }),
    ).rejects.toThrow(/location outside/i);
  });
});
