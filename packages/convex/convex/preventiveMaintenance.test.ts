/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";

describe("preventive maintenance schedules, daily cron, and loaner blocking", () => {
  test("creates schedules, runs due cron idempotently, blocks overdue loaners, and advances on completion", async () => {
    const { t, admin, viewer, other } = await bootTwoCompanies(["maintenance", "loaners"]);
    const assetId = await makeAsset(admin, "PM-1");
    await admin.mutation(api.loaners.addToPool, { assetId });

    // Viewer cannot create schedule
    await expect(
      viewer.mutation(api.preventiveMaintenance.save, {
        title: "Battery check",
        targetType: "asset",
        assetId,
        intervalValue: 3,
        intervalUnit: "months",
        leadDays: 7,
        nextDueDay: "2020-01-01",
        checklistSteps: ["Check battery health"],
        blockLoanersWhenOverdue: true,
      }),
    ).rejects.toThrow();

    // Create an overdue schedule with loaner blocking enabled
    const { scheduleId } = await admin.mutation(api.preventiveMaintenance.save, {
      title: "Quarterly battery calibration",
      targetType: "asset",
      assetId,
      intervalValue: 3,
      intervalUnit: "months",
      leadDays: 14,
      nextDueDay: "2020-01-01",
      checklistSteps: ["Inspect cells", "Run load test"],
      blockLoanersWhenOverdue: true,
    });

    // Other tenant cannot access asset schedules
    await expect(other.query(api.preventiveMaintenance.forAsset, { assetId })).rejects.toThrow();

    const list = await admin.query(api.preventiveMaintenance.list, {});
    expect(list.summary.overdue).toBe(1);
    expect(list.summary.compliantPct).toBe(0);

    // Overdue PM blocks loaner reservation
    const startAt = Date.now() + 3_600_000;
    const endAt = startAt + 86_400_000;
    await expect(
      admin.mutation(api.loaners.reserve, { assetId, startAt, endAt }),
    ).rejects.toThrow(/overdue preventive maintenance/i);

    // Daily cron opens one maintenance record and is idempotent on repeat runs
    const run1 = await t.mutation(internal.preventiveMaintenance.processDueSchedules, {});
    expect(run1.generated).toBe(1);
    const run2 = await t.mutation(internal.preventiveMaintenance.processDueSchedules, {});
    expect(run2.generated).toBe(0);

    // Completing the cycle closes the open record, rolls nextDueDay forward, and unblocks loaner booking
    const done = await admin.mutation(api.preventiveMaintenance.completeNow, {
      scheduleId,
      resolution: "Battery healthy at 94%.",
    });
    expect(done.nextDueDay > "2020-01-01").toBe(true);
    expect(done.recordId).toBeTruthy();

    const afterList = await admin.query(api.preventiveMaintenance.list, {});
    expect(afterList.summary.overdue).toBe(0);
    expect(afterList.summary.compliantPct).toBe(100);

    // Loaner booking succeeds now
    const loan = await admin.mutation(api.loaners.reserve, { assetId, startAt, endAt });
    expect(loan.loanId).toBeTruthy();
  });
});
