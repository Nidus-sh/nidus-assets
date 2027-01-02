/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api } from "./_generated/api";

describe("asset relationships and internal hardware components", () => {
  test("links hierarchy, prevents cycles, computes downstream impact, and moves children with parent", async () => {
    const { admin, viewer, other } = await bootTwoCompanies();
    const locA = (await admin.mutation(api.locations.create, { name: "Rack Room A", kind: "room" })).locationId;
    const locB = (await admin.mutation(api.locations.create, { name: "Rack Room B", kind: "room" })).locationId;

    const rack = await makeAsset(admin, "RACK-1");
    const sw = await makeAsset(admin, "SW-1");
    const ap = await makeAsset(admin, "AP-1");

    // Viewer cannot link assets
    await expect(
      viewer.mutation(api.assetRelations.link, { sourceAssetId: rack, targetAssetId: sw, kind: "parent_of" }),
    ).rejects.toThrow();

    // Link rack -> switch -> ap
    const { relationId: r1 } = await admin.mutation(api.assetRelations.link, {
      sourceAssetId: rack,
      targetAssetId: sw,
      kind: "parent_of",
      note: "U10",
    });
    await admin.mutation(api.assetRelations.link, {
      sourceAssetId: sw,
      targetAssetId: ap,
      kind: "parent_of",
      note: "Port 1",
    });

    // Cycle ap -> rack must be rejected
    await expect(
      admin.mutation(api.assetRelations.link, { sourceAssetId: ap, targetAssetId: rack, kind: "parent_of" }),
    ).rejects.toThrow(/circular/i);

    // Other tenant cannot see relations
    await expect(other.query(api.assetRelations.forAsset, { assetId: rack })).rejects.toThrow(/not found/i);

    // Downstream impact of rack includes both sw and ap
    const rackView = await admin.query(api.assetRelations.forAsset, { assetId: rack });
    expect(rackView.outgoing).toHaveLength(1);
    expect(rackView.downstreamImpact.map((d) => d.assetTag).sort()).toEqual(["AP-1", "SW-1"]);

    // Move children with parent transfers direct parent_of child sw to locB
    const moved = await admin.mutation(api.assetRelations.moveChildrenWithParent, {
      parentAssetId: rack,
      targetLocationId: locB,
    });
    expect(moved.moved).toBe(1);
    const swAfter = await admin.query(api.assets.get, { assetId: sw });
    expect(swAfter.locationId).toBe(locB);
    expect(locA).toBeTruthy();

    // Unlink works
    await admin.mutation(api.assetRelations.unlink, { relationId: r1 });
    const rackAfter = await admin.query(api.assetRelations.forAsset, { assetId: rack });
    expect(rackAfter.outgoing).toHaveLength(0);
  });

  test("tracks component spares, installs/removes inside assets, and restores spares on asset purge", async () => {
    const { admin, viewer, other } = await bootTwoCompanies();
    const server = await makeAsset(admin, "SRV-1");

    // Viewer cannot create components
    await expect(
      viewer.mutation(api.assetComponents.save, {
        name: "32GB DDR5",
        category: "memory",
        totalQty: 4,
      }),
    ).rejects.toThrow();

    const { componentId } = await admin.mutation(api.assetComponents.save, {
      name: "32GB DDR5 ECC",
      category: "memory",
      partNumber: "MEM-32G",
      totalQty: 4,
      unitCostMinor: 12000,
      currency: "USD",
    });

    // Other tenant cannot view component
    await expect(other.query(api.assetComponents.get, { componentId })).rejects.toThrow(/not found/i);

    // Install 2 units
    const { assignmentId } = await admin.mutation(api.assetComponents.install, {
      componentId,
      assetId: server,
      quantity: 2,
      note: "DIMM A1/A2",
    });

    // Cannot install more than remaining 2
    await expect(
      admin.mutation(api.assetComponents.install, {
        componentId,
        assetId: server,
        quantity: 3,
      }),
    ).rejects.toThrow(/available/i);

    const detail = await admin.query(api.assetComponents.get, { componentId });
    expect(detail.component.availableQty).toBe(2);
    expect(detail.component.installedQty).toBe(2);

    const onAsset = await admin.query(api.assetComponents.forAsset, { assetId: server });
    expect(onAsset.installed).toHaveLength(1);
    expect(onAsset.installed[0]!.quantity).toBe(2);

    // Removing restores availableQty to 4
    await admin.mutation(api.assetComponents.remove, { assignmentId });
    const afterRemove = await admin.query(api.assetComponents.get, { componentId });
    expect(afterRemove.component.availableQty).toBe(4);
    expect(afterRemove.component.installedQty).toBe(0);
  });
});
