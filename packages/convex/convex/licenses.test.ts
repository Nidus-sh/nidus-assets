import { annualCostMinor, renewalState, seatUsage } from "@itam/shared";
import { describe, expect, test, vi } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";

function addDays(days: number) {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

describe("license helpers", () => {
  test("renewal state, annual cost and seat usage", () => {
    expect(renewalState(null, "2026-11-14")).toBe("none");
    expect(renewalState("2026-11-01", "2026-11-14")).toBe("overdue");
    expect(renewalState("2026-12-01", "2026-11-14")).toBe("soon");
    expect(renewalState("2027-06-01", "2026-11-14")).toBe("ok");
    expect(annualCostMinor(1000, "monthly")).toBe(12000);
    expect(annualCostMinor(1000, "one_time")).toBe(0);
    expect(seatUsage(12, 10)).toEqual({ used: 12, total: 10, free: 0, over: true });
    expect(seatUsage(3, null).free).toBeNull();
  });
});

describe("software licenses", () => {
  test("off until the module is on", async () => {
    const { admin } = await bootTwoCompanies();
    await expect(admin.query(api.licenses.list, {})).rejects.toThrow(/turned off/i);
  });

  test("seats for people and devices, the cap, and company isolation", async () => {
    const { t, admin, tech, viewer, other, userId } = await bootTwoCompanies(["licenses"]);
    const { licenseId } = await admin.mutation(api.licenses.create, {
      name: "Adobe Creative Cloud",
      vendor: "Adobe",
      kind: "saas",
      seats: 2,
      costMinor: 5999,
      currency: "usd",
      billing: "monthly",
      renewalDay: addDays(20),
      autoRenews: true,
    });
    await expect(viewer.mutation(api.licenses.create, { name: "X", kind: "saas", autoRenews: false })).rejects.toThrow();
    await tech.mutation(api.licenses.assignSeat, { licenseId, userId: await userId("ba-tech") });
    await expect(tech.mutation(api.licenses.assignSeat, { licenseId, userId: await userId("ba-tech") })).rejects.toThrow(/already has a seat/);
    const assetId = await makeAsset(admin, "LIC-1");
    await admin.mutation(api.licenses.assignSeat, { licenseId, assetId });
    await expect(admin.mutation(api.licenses.assignSeat, { licenseId, userId: await userId("ba-viewer") })).rejects.toThrow(/Every seat is taken/);

    const listed = await viewer.query(api.licenses.list, {});
    expect(listed.licenses[0]).toMatchObject({ seatsUsed: 2, seatsFree: 0, renewalState: "soon", annualCostMinor: 71988, currency: "USD" });
    expect(listed.totals).toMatchObject({ count: 1, renewingSoon: 1, annualCostMinor: 71988, annualCurrency: "USD" });
    expect(listed.canManage).toBe(false);

    const detail = await admin.query(api.licenses.get, { licenseId });
    expect(detail.seats.map((seat) => seat.holderName)).toEqual(["LIC-1 · Laptop LIC-1", "Tim Tech"]);
    expect((await admin.query(api.licenses.forHolder, { userId: await userId("ba-tech") })).licenses).toHaveLength(1);

    // Another company sees nothing and cannot touch the license.
    await expect(other.query(api.licenses.get, { licenseId })).rejects.toThrow();
    await expect(other.mutation(api.licenses.assignSeat, { licenseId, userId: await userId("ba-other") })).rejects.toThrow();

    await admin.mutation(api.licenses.releaseSeat, { seatId: detail.seats[1]!.id });
    expect((await admin.query(api.licenses.get, { licenseId })).seats).toHaveLength(1);

    // Renewal alerts come from the renewals_due rule.
    await t.mutation(internal.alerts.evaluateCompany, { tenantId: (await t.run(async (ctx) => (await ctx.db.get(licenseId))!.tenantId)), now: Date.now() });
    const notes = await t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((row) => row.body.includes("Adobe Creative Cloud")));
    expect(notes.length).toBeGreaterThan(0);
  });

  test("validation", async () => {
    const { admin } = await bootTwoCompanies(["licenses"]);
    await expect(admin.mutation(api.licenses.create, { name: " ", kind: "saas", autoRenews: false })).rejects.toThrow(/name/);
    await expect(admin.mutation(api.licenses.create, { name: "A", kind: "saas", seats: 1.5, autoRenews: false })).rejects.toThrow(/whole number/);
    await expect(admin.mutation(api.licenses.create, { name: "A", kind: "saas", costMinor: 100, autoRenews: false })).rejects.toThrow(/currency/);
    await expect(admin.mutation(api.licenses.create, { name: "A", kind: "saas", renewalDay: "soon", autoRenews: false })).rejects.toThrow(/date/);
  });
});

test("assignment checks the stored total and holder index beyond the detail page", async () => {
  const { t, admin, userId } = await bootTwoCompanies(["licenses"]);
  const { licenseId } = await admin.mutation(api.licenses.create, { name: "Large", kind: "saas", seats: 5002, autoRenews: false });
  const tech = await userId("ba-tech");
  await t.run(async (ctx) => {
    const tenantId = (await ctx.db.get(licenseId))!.tenantId;
    for (let i = 0; i < 5000; i++) {
      await ctx.db.insert("licenseSeats", { tenantId, licenseId, holderName: String(i), assignedAt: i });
    }
    await ctx.db.patch(licenseId, { seatsUsed: 5000, seatCountVerified: false });
  });
  await admin.mutation(api.licenses.assignSeat, { licenseId, userId: tech });
  await expect(admin.mutation(api.licenses.assignSeat, { licenseId, userId: tech })).rejects.toThrow(/already has a seat/);
  const assetId = await makeAsset(admin, "LAST-SEAT");
  await admin.mutation(api.licenses.assignSeat, { licenseId, assetId });
  // Simulate the pre-fix backfill on a full license. A different holder must be refused.
  await t.run(async (ctx) => ctx.db.patch(licenseId, { seatsUsed: 5000, seatCountVerified: false }));
  const extra = await makeAsset(admin, "EXTRA-SEAT");
  await expect(admin.mutation(api.licenses.assignSeat, { licenseId, assetId: extra })).rejects.toThrow(/Every seat/);
});

test("scheduled seat migration and repair survive a release between pages", async () => {
  const { t, admin } = await bootTwoCompanies(["licenses"]);
  const { licenseId } = await admin.mutation(api.licenses.create, { name: "Legacy", kind: "saas", autoRenews: false });
  const seatId = await t.run(async ctx => {
    const tenantId = (await ctx.db.get(licenseId))!.tenantId;
    const seat = { licenseId, tenantId, holderName: "Example", assignedAt: 1 };
    const id = await ctx.db.insert("licenseSeats", seat);
    for (let i = 0; i < 500; i++) await ctx.db.insert("licenseSeats", seat);
    await ctx.db.patch(licenseId, { seatsUsed: 3, seatCountVerified: undefined });
    return id;
  });
  vi.useFakeTimers();
  try {
    await t.mutation(internal.rollups.seats, { id: licenseId });
    await admin.mutation(api.licenses.releaseSeat, { seatId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run(ctx => ctx.db.get(licenseId))).toMatchObject({ seatsUsed: 500, seatCountVerified: true });
    await t.run(ctx => ctx.db.patch(licenseId, { seatsUsed: 99 }));
    await t.mutation(internal.rollups.sweep, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run(ctx => ctx.db.get(licenseId))).toMatchObject({ seatsUsed: 500, seatCountVerified: true });
  } finally {
    vi.useRealTimers();
  }
});
