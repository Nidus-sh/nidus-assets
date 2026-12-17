import { windowsOverlap } from "@itam/shared";
import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";

const HOUR = 3_600_000;

describe("loaners", () => {
  test("overlap helper", () => {
    expect(windowsOverlap(0, 10, 10, 20)).toBe(false);
    expect(windowsOverlap(0, 11, 10, 20)).toBe(true);
  });

  test("pool, self-service reservations, the desk, and overdue alerts", async () => {
    const { t, admin, tech, viewer, other, userId } = await bootTwoCompanies(["loaners"]);
    const assetId = await makeAsset(admin, "LOAN-1");
    await expect(viewer.mutation(api.loaners.addToPool, { assetId })).rejects.toThrow();
    expect(await admin.mutation(api.loaners.addToPool, { assetId, notes: "Spare laptop" })).toEqual({ added: true });

    const now = Date.now();
    // A viewer reserves for themselves, not for someone else.
    const { loanId } = await viewer.mutation(api.loaners.reserve, { assetId, startAt: now + 24 * HOUR, endAt: now + 48 * HOUR, purpose: "Travel" });
    await expect(
      viewer.mutation(api.loaners.reserve, { assetId, startAt: now + 72 * HOUR, endAt: now + 80 * HOUR, userId: await userId("ba-tech") }),
    ).rejects.toThrow(/assign assets/);
    await expect(admin.mutation(api.loaners.reserve, { assetId, startAt: now + 30 * HOUR, endAt: now + 40 * HOUR })).rejects.toThrow(/overlaps/);
    expect((await viewer.query(api.loaners.mine, {})).loans.map((loan) => loan.assetTag)).toEqual(["LOAN-1"]);

    // Walk-up loan right now for the tech, due back in 2 hours.
    await tech.mutation(api.loaners.checkOut, { assetId, userId: await userId("ba-tech"), endAt: now + 2 * HOUR });
    const desk = await tech.query(api.loaners.deskLookup, { assetTag: "loan-1" });
    expect(desk).toMatchObject({ found: true, out: { borrowerName: "Tim Tech", status: "checked_out" } });
    await expect(viewer.query(api.loaners.deskLookup, { assetTag: "LOAN-1" })).rejects.toThrow();
    expect((await viewer.query(api.loaners.pool, {})).loaners[0]).toMatchObject({ state: "checked_out", upcoming: [{ id: loanId }] });

    // Another company sees nothing.
    expect((await other.query(api.loaners.pool, {}).catch(() => ({ loaners: [] }))).loaners).toEqual([]);
    await expect(other.mutation(api.loaners.reserve, { assetId, startAt: now + 100 * HOUR, endAt: now + 101 * HOUR })).rejects.toThrow();

    // Make it overdue; the alert rule lists it once a day.
    await t.run(async (ctx) => {
      const loan = (await ctx.db.query("loans").collect()).find((row) => row.status === "checked_out")!;
      await ctx.db.patch(loan._id, { endAt: now - HOUR });
    });
    expect((await tech.query(api.loaners.pool, {})).loaners[0]!.state).toBe("overdue");
    const tenantId = await t.run(async (ctx) => (await ctx.db.query("loanerAssets").first())!.tenantId);
    await t.mutation(internal.alerts.evaluateCompany, { tenantId, now: Date.now() });
    const notes = await t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((row) => row.body.includes("LOAN-1 (Tim Tech)")));
    expect(notes.length).toBeGreaterThan(0);

    expect(await tech.mutation(api.loaners.checkIn, { assetId, notes: "Fine" })).toMatchObject({ late: true });
    await expect(tech.mutation(api.loaners.checkIn, { assetId })).rejects.toThrow(/not checked out/);
    // The reservation is then picked up at the desk.
    await tech.mutation(api.loaners.checkOut, { loanId });
    await expect(viewer.mutation(api.loaners.cancel, { loanId })).rejects.toThrow(/not been picked up/);
    await expect(admin.mutation(api.loaners.removeFromPool, { assetId })).rejects.toThrow(/Check the loaner in/);
  });

  test("validation of windows", async () => {
    const { admin } = await bootTwoCompanies(["loaners"]);
    const assetId = await makeAsset(admin, "LOAN-2");
    await admin.mutation(api.loaners.addToPool, { assetId });
    const now = Date.now();
    await expect(admin.mutation(api.loaners.reserve, { assetId, startAt: now + HOUR, endAt: now })).rejects.toThrow(/after the start/);
    await expect(admin.mutation(api.loaners.reserve, { assetId, startAt: now, endAt: now + 100 * 24 * HOUR })).rejects.toThrow(/at most/);
    await expect(admin.mutation(api.loaners.reserve, { assetId, startAt: now - 3 * HOUR, endAt: now - 2 * HOUR })).rejects.toThrow(/already passed/);
  });
});

test("an overdue checkout blocks a walk-up until return", async () => {
  const { t, admin, userId } = await bootTwoCompanies(["loaners"]);
  const assetId = await makeAsset(admin, "DUE-1");
  await admin.mutation(api.loaners.addToPool, { assetId });
  const args = { assetId, userId: await userId("ba-tech"), endAt: Date.now() + HOUR };
  await admin.mutation(api.loaners.checkOut, args);
  await t.run(async (ctx) => {
    const loan = (await ctx.db.query("loans").first())!;
    await ctx.db.patch(loan._id, { startAt: Date.now() - 2 * HOUR, endAt: Date.now() - HOUR });
  });
  await expect(admin.mutation(api.loaners.checkOut, args)).rejects.toThrow(/still checked out/);
  await admin.mutation(api.loaners.checkIn, { assetId });
  await admin.mutation(api.loaners.checkOut, args);
});

test("early pickup respects intervening reservations", async () => {
  const { admin } = await bootTwoCompanies(["loaners"]);
  const assetId = await makeAsset(admin, "EARLY-1");
  await admin.mutation(api.loaners.addToPool, { assetId });
  const now = Date.now();
  const first = await admin.mutation(api.loaners.reserve, { assetId, startAt: now + HOUR, endAt: now + 2 * HOUR });
  const { loanId } = await admin.mutation(api.loaners.reserve, { assetId, startAt: now + 3 * HOUR, endAt: now + 4 * HOUR });
  await expect(admin.mutation(api.loaners.checkOut, { loanId })).rejects.toThrow(/overlaps/);
  await admin.mutation(api.loaners.cancel, { loanId: first.loanId });
  await admin.mutation(api.loaners.checkOut, { loanId });
});

test("early pickup cannot extend a reservation beyond the maximum duration", async () => {
  const { admin } = await bootTwoCompanies(["loaners"]);
  const assetId = await makeAsset(admin, "EARLY-2");
  await admin.mutation(api.loaners.addToPool, { assetId });
  const now = Date.now();
  const { loanId } = await admin.mutation(api.loaners.reserve, {
    assetId, startAt: now + 89 * 24 * HOUR, endAt: now + 91 * 24 * HOUR,
  });
  await expect(admin.mutation(api.loaners.checkOut, { loanId })).rejects.toThrow(/at most/);
});
