import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api } from "./_generated/api";

describe("vendors", () => {
  test("creates, updates, archives, enforces uniqueness, and isolates tenants", async () => {
    const { admin, viewer, other } = await bootTwoCompanies(["contracts", "licenses", "maintenance"]);

    const { vendorId } = await admin.mutation(api.vendors.create, {
      name: "Dell Technologies",
      kind: "hardware",
      aliases: ["Dell", "Dell depot", "Dell Technologies"],
      website: "dell.com",
      supportUrl: "https://www.dell.com/support",
      rmaPortalUrl: "https://www.dell.com/support/incidents-online",
      accountNumber: "ACCT-42",
      contactName: "Rachel Kim",
      contactEmail: "rachel@dell.example",
      paymentTerms: "Net 30",
      rmaInstructions: "Use ProSupport Plus dispatch.",
    });

    // Duplicate name (case- and whitespace-insensitive) is rejected.
    await expect(
      admin.mutation(api.vendors.create, { name: "  dell   technologies ", kind: "hardware" }),
    ).rejects.toThrow(/already exists/);

    // Invalid URL is rejected.
    await expect(
      admin.mutation(api.vendors.create, { name: "Bad URL Co", kind: "other", website: "javascript:alert(1)" }),
    ).rejects.toThrow(/https:\/\//);

    // Viewer can read, cannot create/edit.
    await expect(viewer.mutation(api.vendors.create, { name: "Nope", kind: "other" })).rejects.toThrow();
    const list = await viewer.query(api.vendors.list, {});
    expect(list.canManage).toBe(false);
    expect(list.vendors).toHaveLength(1);
    expect(list.vendors[0]).toMatchObject({
      id: vendorId,
      name: "Dell Technologies",
      aliases: ["Dell", "Dell depot"],
      website: "https://dell.com/",
    });

    // Cross-tenant isolation.
    await expect(other.query(api.vendors.get, { vendorId })).rejects.toThrow(/not found/i);
    await expect(other.mutation(api.vendors.setArchived, { vendorId, isArchived: true })).rejects.toThrow(/not found/i);

    await admin.mutation(api.vendors.setArchived, { vendorId, isArchived: true });
    expect((await admin.query(api.vendors.list, {})).vendors).toHaveLength(0);
    expect((await admin.query(api.vendors.list, { includeArchived: true })).vendors).toHaveLength(1);

    await admin.mutation(api.vendors.setArchived, { vendorId, isArchived: false });
    expect((await admin.query(api.vendors.options, {})).map((v) => v.name)).toEqual(["Dell Technologies"]);
  });

  test("rolls up linked and alias-matched records across modules and keeps currencies separate", async () => {
    const { admin } = await bootTwoCompanies(["contracts", "licenses", "maintenance"]);
    const assetId = await makeAsset(admin, "VND-1");
    const asset = await admin.query(api.assets.get, { assetId });

    // Create vendor with alias "Dell depot" AFTER creating an asset with plain vendor string "Dell".
    await admin.mutation(api.assets.update, {
      assetId,
      assetTag: asset.assetTag,
      categoryId: asset.categoryId,
      name: asset.name,
      condition: "good",
      status: "in_stock",
      vendor: "Dell",
      purchaseCostMinor: 150000,
      purchaseCurrency: "USD",
      serials: [{ serialRaw: "SN-VND-1", isPrimary: true }],
      customFields: [],
    });

    const { vendorId } = await admin.mutation(api.vendors.create, {
      name: "Dell",
      kind: "hardware",
      aliases: ["Dell depot"],
    });

    // Contract linked via auto-match on string "Dell".
    await admin.mutation(api.contracts.create, {
      name: "Dell ProSupport",
      vendor: "Dell",
      kind: "warranty",
      autoRenews: false,
      costMinor: 120000,
      currency: "USD",
      billing: "yearly",
    });

    // Repair using alias "Dell depot" in EUR to verify strict multi-currency separation.
    const { recordId } = await admin.mutation(api.maintenance.open, {
      assetId,
      kind: "repair",
      title: "Screen swap",
      vendor: "Dell depot",
      markInRepair: false,
    });
    await admin.mutation(api.maintenance.close, {
      recordId,
      outcome: "done",
      costMinor: 25000,
      currency: "EUR",
    });

    // Open an RMA directly linked to vendorId.
    const { rmaId } = await admin.mutation(api.rmas.open, {
      assetId,
      vendorId,
      kind: "warranty_repair",
      reason: "Dead USB-C port",
      warrantyCovered: true,
      markInRepair: false,
    });

    const detail = await admin.query(api.vendors.get, { vendorId });
    expect(detail.assets.map((a) => a.id)).toEqual([assetId]);
    expect(detail.contracts).toHaveLength(1);
    expect(detail.repairs).toHaveLength(1);
    expect(detail.rmas.map((r) => r.id)).toEqual([rmaId]);
    expect(detail.spendByCurrency).toEqual([
      {
        currency: "EUR",
        invoiceMinor: 0,
        purchaseOrderMinor: 0,
        annualContractMinor: 0,
        annualLicenseMinor: 0,
        repairAndRmaMinor: 25000,
        rmaCreditMinor: 0,
      },
      {
        currency: "USD",
        invoiceMinor: 0,
        purchaseOrderMinor: 0,
        annualContractMinor: 120000,
        annualLicenseMinor: 0,
        repairAndRmaMinor: 0,
        rmaCreditMinor: 0,
      },
    ]);
  });

  test("discovers and imports unlinked legacy vendor strings and respects location scope", async () => {
    const { t, admin, tech, userId } = await bootTwoCompanies(["contracts", "maintenance"]);
    const locA = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });
    const locB = await admin.mutation(api.locations.create, { name: "Branch", kind: "office" });
    const catId = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });

    const { assetId: assetA } = await admin.mutation(api.assets.create, {
      assetTag: "LOC-A-1",
      categoryId: catId.categoryId,
      name: "HQ Laptop",
      condition: "good",
      status: "in_stock",
      locationId: locA.locationId,
      vendor: "CDW",
      serials: [{ serialRaw: "SN-A1", isPrimary: true }],
      customFields: [],
    });
    await admin.mutation(api.assets.create, {
      assetTag: "LOC-B-1",
      categoryId: catId.categoryId,
      name: "Branch Laptop",
      condition: "good",
      status: "in_stock",
      locationId: locB.locationId,
      vendor: "CDW",
      serials: [{ serialRaw: "SN-B1", isPrimary: true }],
      customFields: [],
    });

    const discovered = await admin.query(api.vendors.discoverUnlinked, {});
    expect(discovered.suggestions).toHaveLength(1);
    expect(discovered.suggestions[0]).toMatchObject({ name: "CDW", assets: 2, total: 2 });

    const imported = await admin.mutation(api.vendors.importDiscovered, {
      items: [{ name: "CDW", kind: "reseller" }],
    });
    expect(imported).toEqual({ created: 1, skipped: 0 });
    expect((await admin.query(api.vendors.discoverUnlinked, {})).suggestions).toHaveLength(0);

    const cdw = (await admin.query(api.vendors.options, {}))[0]!;

    // Scope tech strictly to locA.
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

    // Scoped tech cannot create/edit company-wide vendors and sees only locA assets on vendor detail.
    await expect(tech.mutation(api.vendors.create, { name: "Scoped Nope", kind: "other" })).rejects.toThrow();
    const scopedDetail = await tech.query(api.vendors.get, { vendorId: cdw.id });
    expect(scopedDetail.canManage).toBe(false);
    expect(scopedDetail.assets.map((a) => a.id)).toEqual([assetA]);
  });
});
