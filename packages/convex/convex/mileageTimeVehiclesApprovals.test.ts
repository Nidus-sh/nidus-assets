/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { bootTwoCompanies } from "../test/kit";

describe("mileage, time entries, vehicles, and approvals", () => {
  test("vehicles enforce company vs personal permissions, track odometer, and record service", async () => {
    const { admin, tech, other } = await bootTwoCompanies(["vehicles", "mileage", "approvals"]);

    await expect(
      tech.mutation(api.vehicles.save, { name: "Fleet Van", ownership: "company" }),
    ).rejects.toThrow(/approvers manage company vehicles/i);

    const personal = await tech.mutation(api.vehicles.save, {
      name: "Tim's Civic",
      ownership: "personal",
      odometer: 42000,
      serviceIntervalDistance: 5000,
    });

    const fleet = await admin.mutation(api.vehicles.save, {
      name: "IT Van 1",
      ownership: "company",
      plate: "IT-100",
      year: 2024,
      odometer: 10000,
    });

    const listed = await tech.query(api.vehicles.list, {});
    expect(listed.vehicles.map((v) => v.name).sort()).toEqual(["IT Van 1", "Tim's Civic"]);

    await tech.mutation(api.vehicles.recordService, {
      vehicleId: personal.vehicleId,
      odometer: 42500,
      day: "2026-12-01",
    });
    const detail = await tech.query(api.vehicles.get, { vehicleId: personal.vehicleId });
    expect(detail.vehicle.lastServiceOdometer).toBe(42500);
    expect(detail.vehicle.odometer).toBe(42500);

    await admin.mutation(api.vehicles.setArchived, { vehicleId: fleet.vehicleId, archived: true });
    await expect(other.query(api.vehicles.get, { vehicleId: fleet.vehicleId })).rejects.toThrow(/role|not found|turned off/i);
  });

  test("mileage rates retroactively fill missing trips, warn on odometer rollback, and flow through approvals", async () => {
    const { admin, tech, userId } = await bootTwoCompanies(["vehicles", "mileage", "timeLog", "approvals"]);

    const { vehicleId } = await tech.mutation(api.vehicles.save, {
      name: "Honda CR-V",
      ownership: "personal",
      odometer: 20000,
    });

    // Log a trip before a mileage rate exists (unrated, lower starting odometer triggers warning).
    const created = await tech.mutation(api.mileage.create, {
      day: "2026-12-02",
      vehicleId,
      fromText: "HQ",
      toText: "Warehouse",
      odometerStart: 19900,
      odometerEnd: 20040,
      roundTrip: false,
      purpose: "Switch swap",
      submit: false,
    });
    expect(created.status).toBe("draft");
    expect(created.rateMissing).toBe(true);
    expect(created.warning).toMatch(/below the last reading/i);

    const missingBefore = await admin.query(api.mileage.missingRateCount, { unit: "mi", effectiveFrom: "2026-01-01" });
    expect(missingBefore.count).toBe(1);

    // Add a rate with fillMissing=true to rate the existing trip retroactively.
    const rate = await admin.mutation(api.mileage.addRate, {
      unit: "mi",
      currency: "USD",
      rateMinor: 70,
      effectiveFrom: "2026-01-01",
      fillMissing: true,
    });
    expect(rate.filled).toBe(1);

    const rated = await tech.query(api.mileage.get, { tripId: created.tripId });
    expect(rated.trip.rateMinor).toBe(70);
    expect(rated.trip.reimbursementMinor).toBe(140 * 70);

    // Submit for approval and check approvals queue + waiting count.
    await tech.mutation(api.mileage.decide, { tripIds: [created.tripId], decision: "submit" });
    const waiting = await admin.query(api.approvals.waiting, {});
    expect(waiting.count).toBe(1);
    const queue = await admin.query(api.approvals.queue, {});
    expect(queue.trips).toHaveLength(1);

    // Reject requires a reason, then resubmit -> approve -> pay -> statement includes it.
    await expect(
      admin.mutation(api.mileage.decide, { tripIds: [created.tripId], decision: "reject" }),
    ).rejects.toThrow(/why the trip is rejected/i);
    await admin.mutation(api.mileage.decide, {
      tripIds: [created.tripId],
      decision: "reject",
      reason: "Add ticket number",
    });
    await tech.mutation(api.mileage.update, {
      tripId: created.tripId,
      day: "2026-12-02",
      vehicleId,
      fromText: "HQ",
      toText: "Warehouse",
      odometerStart: 20000,
      odometerEnd: 20140,
      roundTrip: false,
      purpose: "Switch swap (#4421)",
      submit: true,
    });
    await admin.mutation(api.mileage.decide, { tripIds: [created.tripId], decision: "approve" });
    await admin.mutation(api.mileage.decide, { tripIds: [created.tripId], decision: "pay" });

    const statement = await admin.query(api.mileage.statement, {
      from: "2026-12-01",
      to: "2026-12-31",
      userId: await userId("ba-tech"),
    });
    expect(statement.trips).toHaveLength(1);
    expect(statement.trips[0]?.status).toBe("paid");

    await admin.mutation(api.mileage.removeRate, { rateId: rate.rateId });
  });

  test("time entries create, submit to approvals queue, approve, and block unauthorized deletion", async () => {
    const { admin, tech, viewer } = await bootTwoCompanies(["timeLog", "approvals"]);

    const created = await tech.mutation(api.timeEntries.create, {
      day: "2026-12-03",
      minutes: 90,
      billable: true,
      notes: "Rack cabling",
      submit: true,
    });
    expect(created.status).toBe("submitted");

    const queue = await admin.query(api.approvals.queue, {});
    expect(queue.entries).toHaveLength(1);

    // Viewer cannot approve or delete tech's time entry.
    await expect(
      viewer.mutation(api.timeEntries.decide, { entryIds: [created.entryId], decision: "approve" }),
    ).rejects.toThrow(/not found|permission|approv/i);
    await expect(
      viewer.mutation(api.timeEntries.remove, { entryId: created.entryId }),
    ).rejects.toThrow(/not found|permission/i);

    await admin.mutation(api.timeEntries.decide, { entryIds: [created.entryId], decision: "approve" });
    const list = await admin.query(api.timeEntries.list, { from: "2026-12-01", to: "2026-12-31", who: "all" });
    expect(list.entries).toHaveLength(1);
    expect(list.entries[0]?.status).toBe("approved");
  });
});
