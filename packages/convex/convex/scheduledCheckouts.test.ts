/// <reference types="vite/client" />
import {
  nextCalendarDay,
  scheduledCheckoutDueAt,
  validateScheduledStartDay,
} from "@itam/shared";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { adoptDirectoryCustody } from "./lib/assignees";
import { bootTwoCompanies, makeAsset } from "../test/kit";

async function primaryTenantId(
  t: Awaited<ReturnType<typeof bootTwoCompanies>>["t"],
  userId: Awaited<ReturnType<typeof bootTwoCompanies>>["userId"],
) {
  const adminId = await userId("ba-admin");
  return (await t.run(async (ctx) => (await ctx.db.get(adminId))!.tenantId));
}

async function createDirectoryPerson(
  t: Awaited<ReturnType<typeof bootTwoCompanies>>["t"],
  tenantId: Id<"tenants">,
  name: string,
  email: string,
  userId?: Id<"users">,
) {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("directoryPeople", {
      tenantId,
      entraObjectId: `oid-${name.toLowerCase().replace(/\s+/g, "-")}`,
      displayName: name,
      mail: email,
      userPrincipalName: email,
      accountEnabled: true,
      userType: "Member",
      status: "active",
      excluded: false,
      lastSyncedAt: now,
      directoryValues: { displayName: name },
      overrides: {},
      createdAt: now,
      updatedAt: now,
      ...(userId ? { userId } : {}),
    }),
  );
}

describe("scheduled checkout date helpers (@itam/shared)", () => {
  test("validates future dates in the company time zone and rejects today, past, or >365 days ahead", () => {
    // 2026-12-27 03:00 UTC is still 2026-12-26 22:00 in America/New_York.
    const nowUtc = Date.UTC(2026, 11, 27, 3, 0, 0);

    expect(nextCalendarDay(nowUtc, "UTC")).toBe("2026-12-28");
    expect(nextCalendarDay(nowUtc, "America/New_York")).toBe("2026-12-27");

    // 2026-12-27 is today in UTC (rejected) but tomorrow in America/New_York (accepted).
    expect(validateScheduledStartDay("2026-12-27", nowUtc, "UTC").ok).toBe(false);
    const nyResult = validateScheduledStartDay("2026-12-27", nowUtc, "America/New_York");
    expect(nyResult.ok).toBe(true);
    if (nyResult.ok) {
      // Midnight EST (UTC-5) on Dec 27 is 05:00 UTC.
      expect(nyResult.dueAt).toBe(Date.UTC(2026, 11, 27, 5, 0, 0));
      expect(scheduledCheckoutDueAt("2026-12-27", "America/New_York")).toBe(nyResult.dueAt);
    }

    expect(validateScheduledStartDay("2026-12-20", nowUtc, "UTC").ok).toBe(false);
    expect(validateScheduledStartDay("not-a-date", nowUtc, "UTC").ok).toBe(false);
    expect(validateScheduledStartDay("2028-06-01", nowUtc, "UTC").ok).toBe(false);
  });
});

describe("scheduled checkouts (#154)", () => {
  test("holds an asset against other assignments, disposals, archiving, kits, and loaners, then auto-assigns on startDay", async () => {
    const { t, admin, tech, viewer, other, userId } = await bootTwoCompanies([
      "receipts",
      "maintenance",
      "loaners",
    ]);
    const veraId = await userId("ba-viewer");
    const timId = await userId("ba-tech");
    const assetId = await makeAsset(admin, "HOLD-1");
    const startDay = nextCalendarDay(Date.now() + 2 * 86_400_000, "UTC");
    const room = await admin.mutation(api.locations.create, { name: "Staging shelf", kind: "shelf" });

    // Viewer cannot schedule checkouts.
    await expect(
      viewer.mutation(api.scheduledCheckouts.create, {
        assetId,
        assigneeId: veraId,
        startDay,
      }),
    ).rejects.toThrow(/Missing permission assets.assign/i);

    // Schedule checkout with receipt for Vera.
    const scheduled = await admin.mutation(api.scheduledCheckouts.create, {
      assetId,
      assigneeId: veraId,
      startDay,
      requestReceipt: true,
      notes: "New hire starting Monday",
    });
    expect(scheduled.startDay).toBe(startDay);
    expect(scheduled.assigneeName).toBe("Vera Viewer");

    // Asset detail reflects the hold while status remains in_stock.
    const detail = await admin.query(api.assets.get, { assetId });
    expect(detail.status).toBe("in_stock");
    expect(detail.scheduledCheckout).toMatchObject({
      id: scheduled.scheduledCheckoutId,
      startDay,
      assigneeName: "Vera Viewer",
      requestReceipt: true,
      notes: "New hire starting Monday",
    });

    // Cross-tenant isolation: Northwind cannot view, cancel, reschedule, or complete Contoso's hold.
    await expect(other.query(api.scheduledCheckouts.forAsset, { assetId })).rejects.toThrow(/not found/i);
    await expect(
      other.mutation(api.scheduledCheckouts.cancel, { scheduledCheckoutId: scheduled.scheduledCheckoutId }),
    ).rejects.toThrow(/not found/i);

    // Hold blocks immediate assignment to anyone else (person or location), double-scheduling, archive, retired/lost, disposal, and loaner checkout.
    await expect(
      admin.mutation(api.custody.assign, { assetId, assigneeId: timId }),
    ).rejects.toThrow(/held for a scheduled checkout/i);
    await expect(
      admin.mutation(api.custody.assignToLocation, { assetId, locationId: room.locationId }),
    ).rejects.toThrow(/held for a scheduled checkout/i);
    await expect(
      admin.mutation(api.scheduledCheckouts.create, { assetId, assigneeId: timId, startDay }),
    ).rejects.toThrow(/already has a scheduled checkout/i);
    await expect(admin.mutation(api.assets.archive, { assetId })).rejects.toThrow(/scheduled checkout/i);
    await expect(
      admin.mutation(api.assets.update, {
        assetId,
        assetTag: detail.assetTag,
        categoryId: detail.categoryId,
        name: detail.name,
        condition: detail.condition,
        status: "retired",
        serials: [],
        customFields: [],
      }),
    ).rejects.toThrow(/scheduled checkout/i);
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "recycled",
        disposedDay: "2026-12-26",
        wipeMethod: "nist_clear",
      }),
    ).rejects.toThrow(/scheduled checkout/i);
    await admin.mutation(api.loaners.addToPool, { assetId });
    await expect(
      admin.mutation(api.loaners.checkOut, {
        assetId,
        userId: timId,
        endAt: Date.now() + 86_400_000,
      }),
    ).rejects.toThrow(/held for a scheduled checkout/i);

    // Held asset is excluded from kit availability.
    const kitId = await admin.mutation(api.kits.save, {
      name: "Starter Kit",
      assets: [{ categoryId: detail.categoryId, quantity: 1 }],
      stock: [],
    });
    const prep = await admin.query(api.kits.prepare, { kitId });
    expect(prep?.assets[0]?.options).toHaveLength(0);

    // IT can still prep/transfer the held asset to the staging shelf.
    await admin.mutation(api.assets.transferLocation, { assetId, toLocationId: room.locationId });

    // Dashboard shows upcoming handoffs (and respects hiding the card).
    const dash = await tech.query(api.reporting.dashboard, {});
    expect(dash.upcomingHandoffs?.total).toBe(1);
    expect(dash.upcomingHandoffs?.items[0]).toMatchObject({
      assetId,
      assetTag: "HOLD-1",
      assigneeName: "Vera Viewer",
      startDay,
    });
    await tech.mutation(api.reporting.setDashboardLayout, { hiddenCardKeys: ["upcoming_handoffs"] });
    expect((await tech.query(api.reporting.dashboard, {})).upcomingHandoffs).toBeNull();

    // Person detail shows upcoming handoffs.
    const personProfile = await admin.query(api.people.get, { userId: veraId });
    expect(personProfile.scheduledCheckouts).toHaveLength(1);
    expect(personProfile.scheduledCheckouts[0]?.assetTag).toBe("HOLD-1");

    // Running cron BEFORE dueAt leaves the hold untouched.
    const beforeDue = await t.mutation(internal.scheduledCheckouts.processDue, {
      now: scheduled.dueAt - 60_000,
    });
    expect(beforeDue).toMatchObject({ completed: 0, failed: 0 });
    expect((await admin.query(api.assets.get, { assetId })).status).toBe("in_stock");

    // Running cron AT dueAt assigns the asset automatically, creates acknowledgment + staff receipt, and clears the hold.
    const atDue = await t.mutation(internal.scheduledCheckouts.processDue, {
      now: scheduled.dueAt,
    });
    expect(atDue).toMatchObject({ completed: 1, failed: 0 });

    const after = await admin.query(api.assets.get, { assetId });
    expect(after.status).toBe("assigned");
    expect(after.assigneeId).toBe(veraId);
    expect(after.scheduledCheckout).toBeNull();

    const acks = await viewer.query(api.custody.pendingAcknowledgments, {});
    expect(acks.acknowledgments.some((a) => a.assetId === assetId)).toBe(true);
    const receipts = await viewer.query(api.receipts.listMine, {});
    expect(receipts.receipts).toHaveLength(1);

    const history = await admin.query(api.scheduledCheckouts.forAsset, { assetId });
    expect(history.active).toBeNull();
    expect(history.history[0]?.status).toBe("completed");
    expect(history.history[0]?.assignmentId).toBeTruthy();
  });

  test("shows scheduled handoffs in onboarding checklists and supports reschedule, hand over now, and cancel", async () => {
    const { t, admin, userId } = await bootTwoCompanies(["lifecycle", "receipts"]);
    const tenantId = await primaryTenantId(t, userId);
    const hireId = await createDirectoryPerson(t, tenantId, "Nora Newhire", "nora@contoso.example");
    const assetA = await makeAsset(admin, "ONB-1");
    const assetB = await makeAsset(admin, "ONB-2");
    const day1 = nextCalendarDay(Date.now() + 3 * 86_400_000, "UTC");
    const day2 = nextCalendarDay(Date.now() + 5 * 86_400_000, "UTC");

    const { checklistId } = await admin.mutation(api.lifecycle.start, {
      personId: hireId,
      kind: "onboarding",
      dueDay: day1,
    });

    // One scheduled directly from the checklist, another scheduled from the asset page (no checklistId) — both appear on the onboarding checklist.
    const s1 = await admin.mutation(api.scheduledCheckouts.create, {
      assetId: assetA,
      assigneePersonId: hireId,
      checklistId,
      startDay: day1,
    });
    const s2 = await admin.mutation(api.scheduledCheckouts.create, {
      assetId: assetB,
      assigneePersonId: hireId,
      startDay: day1,
    });

    const checklist = await admin.query(api.lifecycle.get, { checklistId });
    expect(checklist.scheduledCheckouts).toHaveLength(2);
    expect(checklist.scheduledCheckouts.map((row) => row.assetTag)).toEqual(["ONB-1", "ONB-2"]);

    // Directory person holdings also shows upcoming handoffs.
    const holdings = await admin.query(api.people.directoryHoldings, { personId: hireId });
    expect(holdings.scheduledCheckouts).toHaveLength(2);

    // Reschedule s1 to day2.
    await admin.mutation(api.scheduledCheckouts.reschedule, {
      scheduledCheckoutId: s1.scheduledCheckoutId,
      startDay: day2,
      notes: "Moved start date",
    });
    expect((await admin.query(api.assets.get, { assetId: assetA })).scheduledCheckout?.startDay).toBe(day2);

    // Hand over s1 early.
    const handed = await admin.mutation(api.scheduledCheckouts.completeNow, {
      scheduledCheckoutId: s1.scheduledCheckoutId,
    });
    expect(handed.assigneeKind).toBe("directory");
    expect((await admin.query(api.assets.get, { assetId: assetA })).status).toBe("assigned");

    // Cancel s2 -> assetB becomes assignable again.
    await admin.mutation(api.scheduledCheckouts.cancel, {
      scheduledCheckoutId: s2.scheduledCheckoutId,
    });
    expect((await admin.query(api.assets.get, { assetId: assetB })).scheduledCheckout).toBeNull();
    await admin.mutation(api.custody.assign, { assetId: assetB, assigneePersonId: hireId });
    expect((await admin.query(api.assets.get, { assetId: assetB })).status).toBe("assigned");
  });

  test("upgrades a directory-only scheduled checkout when the person gets an account, and cleanly fails + releases hold if disabled", async () => {
    const { t, admin, userId } = await bootTwoCompanies();
    const tenantId = await primaryTenantId(t, userId);
    const veraId = await userId("ba-viewer");
    const day = nextCalendarDay(Date.now() + 2 * 86_400_000, "UTC");

    // Case 1: Directory person gets linked to an account before startDay.
    const dirPersonId = await createDirectoryPerson(t, tenantId, "Vera Dir", "vera@contoso.example");
    const asset1 = await makeAsset(admin, "UPG-1");
    const s1 = await admin.mutation(api.scheduledCheckouts.create, {
      assetId: asset1,
      assigneePersonId: dirPersonId,
      startDay: day,
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(dirPersonId, { userId: veraId });
      const person = (await ctx.db.get(dirPersonId))!;
      const user = (await ctx.db.get(veraId))!;
      await adoptDirectoryCustody(ctx, person, user);
    });
    const res1 = await t.mutation(internal.scheduledCheckouts.processDue, { now: s1.dueAt });
    expect(res1.completed).toBe(1);
    const a1 = await admin.query(api.assets.get, { assetId: asset1 });
    expect(a1.assigneeId).toBe(veraId);
    expect(a1.status).toBe("assigned");

    // Case 2: Person is disabled before startDay -> cron marks failed, releases hold, and notifies scheduler.
    const disabledId = await createDirectoryPerson(t, tenantId, "Sam Rescinded", "sam@contoso.example");
    const asset2 = await makeAsset(admin, "FAIL-1");
    const s2 = await admin.mutation(api.scheduledCheckouts.create, {
      assetId: asset2,
      assigneePersonId: disabledId,
      startDay: day,
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(disabledId, { status: "disabled", accountEnabled: false });
    });
    const res2 = await t.mutation(internal.scheduledCheckouts.processDue, { now: s2.dueAt });
    expect(res2.failed).toBe(1);

    const a2 = await admin.query(api.assets.get, { assetId: asset2 });
    expect(a2.status).toBe("in_stock");
    expect(a2.scheduledCheckout).toBeNull();

    const hist2 = await admin.query(api.scheduledCheckouts.forAsset, { assetId: asset2 });
    expect(hist2.history[0]?.status).toBe("failed");
    expect(hist2.history[0]?.failureReason).toMatch(/disabled|left/i);
  });

  test("schedules and auto-assigns a location checkout, and cleans up scheduled history on hard asset delete", async () => {
    const { t, admin, userId } = await bootTwoCompanies();
    const tenantId = await primaryTenantId(t, userId);
    const roomA = await admin.mutation(api.locations.create, { name: "Storage", kind: "room" });
    const roomB = await admin.mutation(api.locations.create, { name: "Boardroom", kind: "room" });
    const assetId = await makeAsset(admin, "LOC-1");
    await admin.mutation(api.assets.transferLocation, { assetId, toLocationId: roomA.locationId });

    const day = nextCalendarDay(Date.now() + 2 * 86_400_000, "UTC");
    const scheduled = await admin.mutation(api.scheduledCheckouts.create, {
      assetId,
      assigneeLocationId: roomB.locationId,
      startDay: day,
      notes: "AV install",
    });

    await t.mutation(internal.scheduledCheckouts.processDue, { now: scheduled.dueAt });
    const after = await admin.query(api.assets.get, { assetId });
    expect(after.status).toBe("assigned");
    expect(after.assigneeLocationId).toBe(roomB.locationId);
    expect(after.locationId).toBe(roomB.locationId);

    // Return, disable soft-archive-only tenet, and purge -> scheduledCheckouts row is deleted cleanly.
    await admin.mutation(api.custody.returnToStock, { assetId });
    await t.run(async (ctx) => {
      await ctx.db.insert("platformTenetOverrides", {
        tenantId,
        settingsJson: JSON.stringify({ catalog: { softArchiveOnly: false } }),
        updatedAt: Date.now(),
      });
    });
    await admin.mutation(api.assets.purge, { assetId });
    const remaining = await t.run(async (ctx) =>
      ctx.db.query("scheduledCheckouts").withIndex("by_asset", (q) => q.eq("assetId", assetId)).collect(),
    );
    expect(remaining).toHaveLength(0);
  });

  test("enforces location scope (#66) on scheduling, cancelling, and dashboard upcoming handoffs", async () => {
    const { admin, tech, userId } = await bootTwoCompanies();
    const techId = await userId("ba-tech");
    const veraId = await userId("ba-viewer");
    const hq = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });
    const branch = await admin.mutation(api.locations.create, { name: "Branch", kind: "office" });

    // Restrict tech to HQ only.
    await admin.mutation(api.companyUsers.setLocationScope, { userId: techId, locationIds: [hq.locationId] });

    const assetHq = await makeAsset(admin, "HQ-1");
    const assetBranch = await makeAsset(admin, "BR-1");
    await admin.mutation(api.assets.transferLocation, { assetId: assetHq, toLocationId: hq.locationId });
    await admin.mutation(api.assets.transferLocation, { assetId: assetBranch, toLocationId: branch.locationId });

    const day = nextCalendarDay(Date.now() + 2 * 86_400_000, "UTC");

    // Tech cannot schedule a checkout for an asset outside HQ.
    await expect(
      tech.mutation(api.scheduledCheckouts.create, { assetId: assetBranch, assigneeId: veraId, startDay: day }),
    ).rejects.toThrow(/location/i);

    // Admin schedules both.
    const branchHold = await admin.mutation(api.scheduledCheckouts.create, {
      assetId: assetBranch,
      assigneeId: veraId,
      startDay: day,
    });
    await tech.mutation(api.scheduledCheckouts.create, {
      assetId: assetHq,
      assigneeId: veraId,
      startDay: day,
    });

    // Tech cannot cancel Branch's hold, and tech's dashboard/listUpcoming only show HQ.
    await expect(
      tech.mutation(api.scheduledCheckouts.cancel, { scheduledCheckoutId: branchHold.scheduledCheckoutId }),
    ).rejects.toThrow(/location/i);
    const techUpcoming = await tech.query(api.scheduledCheckouts.listUpcoming, {});
    expect(techUpcoming.items.map((item) => item.assetTag)).toEqual(["HQ-1"]);
    const techDash = await tech.query(api.reporting.dashboard, {});
    expect(techDash.upcomingHandoffs?.items.map((item) => item.assetTag)).toEqual(["HQ-1"]);
  });
});
