/// <reference types="vite/client" />
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api, internal } from "./_generated/api";

afterEach(() => {
  vi.useRealTimers();
});

describe("Wave 3D: Advanced depreciation, per-asset TCO, and GL depreciation journal", () => {
  test("applies double-declining balance + salvage floor and computes multi-currency TCO without FX mixing", async () => {
    const { t, admin } = await bootTwoCompanies(["maintenance", "contracts", "licenses", "reports", "exports"]);
    const { categoryId } = await admin.mutation(api.categories.create, { name: "Servers", kind: "asset" });

    // Set company policy to 200% double-declining balance, 36 months, 10% salvage floor
    const saved = await admin.mutation(api.fiscal.setPolicy, {
      depreciationMonths: 36,
      fiscalYearStartMonth: 1,
      depreciationMethod: "double_declining",
      salvageValuePct: 10,
    });
    expect(saved).toMatchObject({
      effectiveMonths: 36,
      effectiveMethod: "double_declining",
      effectiveSalvagePct: 10,
    });

    const purchaseDate = Date.UTC(2025, 0, 1);
    const { assetId } = await admin.mutation(api.assets.create, {
      assetTag: "TCO-1",
      categoryId,
      name: "Dell PowerEdge R750",
      condition: "good",
      status: "in_stock",
      purchaseDate,
      purchaseCostMinor: 360_000,
      purchaseCurrency: "USD",
      costCenter: "Platform",
      serials: [],
      customFields: [],
    });

    const detail = await admin.query(api.assets.get, { assetId });
    expect(detail?.depreciationMethod).toBe("double_declining");
    expect(detail?.salvageValuePct).toBe(10);
    // Double-declining with 10% salvage floor (36,000) is strictly <= purchase and >= salvage floor
    expect(detail?.bookValueMinor).toBeGreaterThanOrEqual(36_000);
    expect(detail?.bookValueMinor).toBeLessThan(360_000);

    // Add a completed USD repair ($400) + a cancelled USD repair ($999, excluded) + an EUR maintenance (€150, separate currency!)
    const { recordId: usdRepair } = await admin.mutation(api.maintenance.open, {
      assetId,
      kind: "repair",
      title: "PSU replacement",
      markInRepair: false,
    });
    await admin.mutation(api.maintenance.close, {
      recordId: usdRepair,
      outcome: "done",
      resolution: "Replaced PSU",
      costMinor: 40_000,
      currency: "USD",
    });
    const { recordId: cancelledRepair } = await admin.mutation(api.maintenance.open, {
      assetId,
      kind: "repair",
      title: "Cancelled quote",
      markInRepair: false,
    });
    await admin.mutation(api.maintenance.close, {
      recordId: cancelledRepair,
      outcome: "cancelled",
      resolution: "Not needed",
      costMinor: 99_900,
      currency: "USD",
    });
    const { recordId: eurMaint } = await admin.mutation(api.maintenance.open, {
      assetId,
      kind: "maintenance",
      title: "EU site visit",
      markInRepair: false,
    });
    await admin.mutation(api.maintenance.close, {
      recordId: eurMaint,
      outcome: "done",
      resolution: "Inspected rack",
      costMinor: 15_000,
      currency: "EUR",
    });

    // Add a support contract ($1,200 USD) covering 2 assets -> prorates $600 to TCO-1
    const { assetId: asset2 } = await admin.mutation(api.assets.create, {
      assetTag: "TCO-2",
      categoryId,
      name: "Peer Server",
      condition: "good",
      status: "in_stock",
      serials: [],
      customFields: [],
    });
    const { contractId } = await admin.mutation(api.contracts.create, {
      name: "ProSupport 24x7",
      kind: "support",
      costMinor: 120_000,
      currency: "USD",
      autoRenews: true,
    });
    await admin.mutation(api.contracts.addAssets, { contractId, assetIds: [assetId, asset2] });

    // Add a 4-seat software license ($800 USD) assigned to TCO-1 -> prorates $200 to TCO-1
    const { licenseId } = await admin.mutation(api.licenses.create, {
      name: "VMware vSphere",
      kind: "subscription",
      seats: 4,
      costMinor: 80_000,
      currency: "USD",
      autoRenews: true,
    });
    await admin.mutation(api.licenses.assignSeat, { licenseId, assetId });

    const tco = await admin.query(api.fiscal.assetTco, { assetId });
    expect(tco?.currencies).toHaveLength(2);
    const usd = tco?.currencies.find((c) => c.currency === "USD");
    const eur = tco?.currencies.find((c) => c.currency === "EUR");
    expect(usd).toMatchObject({
      purchaseCostMinor: 360_000,
      repairMinor: 40_000,
      contractAllocatedMinor: 60_000,
      licenseMinor: 20_000,
      buyoutProceedsMinor: 0,
      grossTcoMinor: 480_000,
      netTcoMinor: 480_000,
    });
    expect(eur).toMatchObject({
      purchaseCostMinor: 0,
      repairMinor: 15_000,
      netTcoMinor: 15_000,
    });

    // GL depreciation journal export page produces valid double-entry rows for 2025-02
    vi.useFakeTimers();
    const { jobId } = await admin.mutation(api.dataExports.start, {
      kind: "gl_depreciation",
      format: "csv",
      period: "2025-02",
    });
    const page = await t.query(internal.dataExports.page, {
      jobId,
      paginationOpts: { numItems: 50, cursor: null },
    });
    expect(page.rows).toHaveLength(1);
    const row = page.rows[0]!.cells;
    expect(row[0]).toBe("2025-02-28"); // posting date
    expect(row[1]).toBe("2025-02");
    expect(row[2]).toBe("Platform");
    expect(row[4]).toBe("TCO-1");
    expect(row[6]).toBe("Double-declining balance (200%)");
    expect(row[7]).toBe("6200 Depreciation Expense");
    expect(row[8]).toBe("1590 Accumulated Depreciation");
    expect(Number(row[9])).toBeGreaterThan(0);
    expect(row[12]).toBe("USD");
  });
});
