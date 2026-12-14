/// <reference types="vite/client" />
import { DEFAULT_FEATURES, EXPORT_COLUMNS, parseCsv } from "@itam/shared";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { clearFakeFileWorker, useFakeFileWorker } from "../test/fileWorker";

const modules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./http.ts",
  "!./entra.ts",
]);

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const CLIENT_B = "33333333-3333-4333-8333-333333333333";
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TECH_GROUP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VIEWER_GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const MANAGER_GROUP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const INVENTORY_GROUP = "abababab-abab-4aba-8aba-abababababab";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const TECH_OID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const VIEWER_OID = "12121212-1212-4212-8212-121212121212";
const MANAGER_OID = "34343434-3434-4434-8434-343434343434";
const INVENTORY_OID = "56565656-5656-4565-8565-565656565657";
const OTHER_OID = "56565656-5656-4565-8565-565656565656";

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-admin",
    entraObjectId: ADMIN_OID,
    entraTenantId: TENANT_A,
    displayName: "Ada Admin",
    groupIds: [ADMIN_GROUP],
    source: "graph",
  });
  await t.mutation(internal.tenants.provision, {
    name: "Northwind",
    slug: "northwind",
    entraDirectoryId: TENANT_B,
    clientId: CLIENT_B,
    clientSecret: "northwind-secret",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-other",
    entraObjectId: OTHER_OID,
    entraTenantId: TENANT_B,
    displayName: "Bea North",
    groupIds: [],
    source: "graph",
  });
  const admin = t.withIdentity({ subject: "ba-admin" });
  const other = t.withIdentity({ subject: "ba-other" });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: TECH_GROUP,
    roleKey: "tech",
  });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: VIEWER_GROUP,
    roleKey: "viewer",
  });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: MANAGER_GROUP,
    roleKey: "manager",
  });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: INVENTORY_GROUP,
    roleKey: "inventory",
  });
  const viewer = await syncRole(t, {
    betterAuthUserId: "ba-viewer",
    entraObjectId: VIEWER_OID,
    displayName: "Vera Viewer",
    groupIds: [VIEWER_GROUP],
  });
  const tech = await syncRole(t, {
    betterAuthUserId: "ba-tech",
    entraObjectId: TECH_OID,
    displayName: "Theo Tech",
    groupIds: [TECH_GROUP],
  });
  const manager = await syncRole(t, {
    betterAuthUserId: "ba-manager",
    entraObjectId: MANAGER_OID,
    displayName: "Mia Manager",
    groupIds: [MANAGER_GROUP],
  });
  const inventory = await syncRole(t, {
    betterAuthUserId: "ba-inventory",
    entraObjectId: INVENTORY_OID,
    displayName: "Ivy Inventory",
    groupIds: [INVENTORY_GROUP],
  });
  const adminAccess = await admin.query(api.authz.getMyAccess, {});
  const otherAccess = await other.query(api.authz.getMyAccess, {});
  const viewerAccess = await viewer.query(api.authz.getMyAccess, {});
  if (!adminAccess.company || !otherAccess.company || !viewerAccess.user) {
    throw new Error("Test companies were not ready.");
  }
  return {
    t,
    admin,
    other,
    viewer,
    tech,
    manager,
    inventory,
    companyA: adminAccess.company.id,
    companyB: otherAccess.company.id,
    viewerId: viewerAccess.user.id,
  };
}

async function syncRole(
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  args: {
    betterAuthUserId: string;
    entraObjectId: string;
    groupIds: string[];
    displayName: string;
  },
) {
  await t.mutation(internal.authz.applyDirectorySync, {
    ...args,
    entraTenantId: TENANT_A,
    source: "graph",
  });
  return t.withIdentity({ subject: args.betterAuthUserId });
}



type Booted = Awaited<ReturnType<typeof boot>>;

async function enable(admin: Booted["admin"], features: string[] = ["projects", "mileage", "timeLog", "approvals"]) {
  await admin.mutation(api.companyModules.save, {
    enabled: [...DEFAULT_FEATURES, ...features] as never,
    distanceUnit: "mi",
    entriesNeedProject: false,
    laborRateMinor: 6000,
    laborCurrency: "USD",
  });
}

let files: ReturnType<typeof useFakeFileWorker>;

async function file(t: Booted["t"], jobId: Id<"exportJobs">) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const job = await t.run(async (ctx) => await ctx.db.get(jobId));
  expect(job?.status).toBe("ready");
  const { bytes } = await files.read(job!.fileKey!);
  return { job: job!, text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) };
}

function records(text: string) {
  const parsed = parseCsv(text);
  if (!parsed.ok) throw new Error(parsed.error);
  const [header, ...rows] = parsed.records;
  return { header: header!, rows: rows.map((row) => Object.fromEntries(header!.map((name, i) => [name, row[i] ?? ""]))) };
}

beforeEach(() => {
  files = useFakeFileWorker();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-20T12:00:00Z"));
});

afterEach(() => {
  clearFakeFileWorker();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("my mileage report", () => {
  test("holds only the trips of the person who runs it, for one finished month, with totals by status", async () => {
    const { t, admin, tech } = await boot();
    await enable(admin);
    await admin.mutation(api.mileage.addRate, { unit: "mi", currency: "USD", rateMinor: 70, effectiveFrom: "2026-01-01" });
    const approved = await tech.mutation(api.mileage.create, {
      day: "2026-10-05",
      distance: 20,
      roundTrip: true,
      purpose: "Install",
      fromText: "HQ",
      toText: "Branch",
      expenseMinor: 500,
    });
    await tech.mutation(api.mileage.create, { day: "2026-10-09", distance: 5, roundTrip: false, purpose: "Draft trip" });
    await tech.mutation(api.mileage.create, { day: "2026-09-30", distance: 7, roundTrip: false, purpose: "September" });
    // Someone else's trip in the same month stays out.
    await admin.mutation(api.mileage.create, { day: "2026-10-06", distance: 99, roundTrip: false, purpose: "Admin trip" });
    await tech.mutation(api.mileage.decide, { tripIds: [approved.tripId], decision: "submit" });
    await admin.mutation(api.mileage.decide, { tripIds: [approved.tripId], decision: "approve" });

    vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
    // A month that has not started is refused; the current month prints (what is dated so far).
    await expect(tech.mutation(api.dataExports.start, { kind: "mileage_report", format: "csv", period: "2026-12" })).rejects.toThrow(/started/);
    await expect(tech.mutation(api.dataExports.start, { kind: "mileage_report", format: "csv", period: "2026-11" })).resolves.toBeTruthy();
    const { jobId } = await tech.mutation(api.dataExports.start, { kind: "mileage_report", format: "csv", period: "2026-10" });
    const { job, text } = await file(t, jobId);
    expect(job.fileName).toMatch(/-mileage-report-2026-10\.csv$/);
    const { header, rows } = records(text);
    expect(header).toEqual([...EXPORT_COLUMNS.mileage_report]);
    expect(rows.map((row) => [row.date, row.purpose, row.from, row.to, row.round_trip, row.distance, row.rate, row.reimbursement, row.tolls_parking, row.currency, row.status])).toEqual([
      ["2026-10-05", "Install", "HQ", "Branch", "Yes", "40", "0.7", "28.00", "5.00", "USD", "approved"],
      ["2026-10-09", "Draft trip", "", "", "No", "5", "0.7", "3.50", "", "USD", "draft"],
    ]);

    // The admin's own report has only the admin's trip.
    const mine = await admin.mutation(api.dataExports.start, { kind: "mileage_report", format: "csv", period: "2026-10" });
    expect(records((await file(t, mine.jobId)).text).rows.map((row) => row.purpose)).toEqual(["Admin trip"]);

    // Excel has a summary split by status; PDF prints the person's name.
    const xlsx = await tech.mutation(api.dataExports.start, { kind: "mileage_report", format: "xlsx", period: "2026-10" });
    const book = await file(t, xlsx.jobId);
    expect(book.text).toContain('name="Summary"');
    expect(book.text).toContain('name="Trips"');
    const pdf = await tech.mutation(api.dataExports.start, { kind: "mileage_report", format: "pdf", period: "2026-10" });
    const doc = await file(t, pdf.jobId);
    expect(doc.text.startsWith("%PDF-1.4")).toBe(true);
    expect(doc.text).toContain("Mileage report - Theo Tech - October 2026");
    expect(doc.text).toContain("Approved or paid");

    const audit = await t.run(async (ctx) =>
      (await ctx.db.query("auditEvents").collect()).find((row) => row.action === "export.requested" && row.entityId === jobId),
    );
    expect(JSON.parse(audit!.metadataJson!)).toMatchObject({ kind: "mileage_report", period: "2026-10" });
  });

  test("summary totals by status and currency", async () => {
    const { personalReportSummary } = await import("@itam/shared");
    const row = (values: Record<string, string>) => EXPORT_COLUMNS.mileage_report.map((name) => values[name] ?? "");
    const summary = personalReportSummary({
      kind: "mileage_report",
      companyName: "Co",
      personName: "Theo",
      period: "2026-10",
      timeZone: "UTC",
      generatedAt: 0,
      truncated: false,
      rows: [
        row({ distance: "40", unit: "mi", reimbursement: "28.00", tolls_parking: "5.00", currency: "USD", status: "approved" }),
        row({ distance: "5", unit: "mi", reimbursement: "3.50", currency: "USD", status: "draft" }),
        row({ distance: "2", unit: "mi", status: "submitted" }),
      ],
    });
    expect(summary).toEqual([
      ["All", "3", "47 mi", "USD", "31.50", "5.00"],
      ["Approved or paid", "1", "40 mi", "USD", "28.00", "5.00"],
      ["Waiting for approval", "1", "2 mi", "", "", ""],
      ["Draft", "1", "5 mi", "USD", "3.50", "0.00"],
    ]);
  });

  test("anyone may run their own while Mileage is on; off means no report", async () => {
    const { admin, viewer } = await boot();
    vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
    await expect(viewer.mutation(api.dataExports.start, { kind: "mileage_report", format: "csv", period: "2026-10" })).rejects.toThrow(
      /turned off/,
    );
    await enable(admin);
    // A viewer cannot export everyone's trips, but can export their own.
    await expect(viewer.mutation(api.dataExports.start, { kind: "mileage", format: "csv" })).rejects.toThrow(/cannot export/);
    await expect(viewer.mutation(api.dataExports.start, { kind: "mileage_report", format: "csv", period: "2026-10" })).resolves.toMatchObject({
      jobId: expect.any(String),
    });
  });
});

describe("my time report", () => {
  test("holds only the person's own entries, every status, with hours and labor cost", async () => {
    const { t, admin, tech } = await boot();
    await enable(admin);
    await tech.mutation(api.timeEntries.create, { day: "2026-10-05", minutes: 90, billable: true, submit: true });
    await tech.mutation(api.timeEntries.create, { day: "2026-10-06", minutes: 30, billable: false });
    await admin.mutation(api.timeEntries.create, { day: "2026-10-06", minutes: 600, billable: false });
    const queue = await admin.query(api.approvals.queue, {});
    await admin.mutation(api.timeEntries.decide, { entryIds: queue.entries!.map((entry) => entry.id), decision: "approve" });

    vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
    const { jobId } = await tech.mutation(api.dataExports.start, { kind: "time_report", format: "csv", period: "2026-10" });
    const { header, rows } = records((await file(t, jobId)).text);
    expect(header).toEqual([...EXPORT_COLUMNS.time_report]);
    expect(rows.map((row) => [row.date, row.hours, row.billable, row.hourly_cost, row.labor_cost, row.currency, row.status])).toEqual([
      ["2026-10-05", "1.50", "Yes", "60.00", "90.00", "USD", "approved"],
      ["2026-10-06", "0.50", "No", "60.00", "30.00", "USD", "draft"],
    ]);
    const pdf = await tech.mutation(api.dataExports.start, { kind: "time_report", format: "pdf", period: "2026-10" });
    const doc = await file(t, pdf.jobId);
    expect(doc.text).toContain("Time report - Theo Tech - October 2026");

    // Time off: no report.
    await enable(admin, ["projects", "mileage"]);
    await expect(tech.mutation(api.dataExports.start, { kind: "time_report", format: "csv", period: "2026-10" })).rejects.toThrow(/turned off/);
  });

  test("schedules run monthly and cover the month before, as the owner", async () => {
    const { t, admin, tech } = await boot();
    await enable(admin);
    await tech.mutation(api.timeEntries.create, { day: "2026-10-05", minutes: 60, billable: false });
    const base = { name: "", kind: "time_report" as const, format: "xlsx" as const, includeArchived: false, hourUtc: 6, emailOwner: false };
    await expect(tech.mutation(api.reportSchedules.create, { ...base, frequency: "weekly", dayOfWeek: 1 })).rejects.toThrow(/runs monthly/);
    const { scheduleId } = await tech.mutation(api.reportSchedules.create, { ...base, frequency: "monthly", dayOfMonth: 1 });
    vi.setSystemTime(new Date("2026-11-01T06:05:00Z"));
    await t.mutation(internal.reportSchedules.runDue, {});
    const job = await t.run(async (ctx) => (await ctx.db.query("exportJobs").collect()).find((row) => row.scheduleId === scheduleId));
    expect(job).toMatchObject({ kind: "time_report", period: "2026-10", format: "xlsx" });
    await file(t, job!._id);
  });
});

describe("rates fill in saved trips", () => {
  test("a new rate gives unpaid trips with no amount one from their day, and only those", async () => {
    const { t, admin, tech } = await boot();
    await enable(admin);
    const early = await tech.mutation(api.mileage.create, { day: "2026-09-30", distance: 3, roundTrip: false, purpose: "Before the rate" });
    const unrated = await tech.mutation(api.mileage.create, { day: "2026-10-05", distance: 10, roundTrip: false, purpose: "No rate yet" });
    const paid = await tech.mutation(api.mileage.create, { day: "2026-10-07", distance: 4, roundTrip: false, purpose: "Already paid" });
    await t.run(async (ctx) => {
      await ctx.db.patch(paid.tripId, { status: "paid" });
    });
    await expect(admin.query(api.mileage.missingRateCount, { unit: "mi", effectiveFrom: "2026-09-01" })).resolves.toEqual({ count: 2, truncated: false });

    const added = await admin.mutation(api.mileage.addRate, {
      unit: "mi",
      currency: "USD",
      rateMinor: 70,
      effectiveFrom: "2026-10-01",
      fillMissing: true,
    });
    expect(added).toEqual({ rateId: expect.any(String), filled: 1, truncated: false });

    const trips = await t.run(async (ctx) => ({
      early: await ctx.db.get(early.tripId),
      unrated: await ctx.db.get(unrated.tripId),
      paid: await ctx.db.get(paid.tripId),
    }));
    expect(trips.unrated).toMatchObject({ rateMinor: 70, currency: "USD", reimbursementMinor: 700 });
    expect(trips.early?.rateMinor).toBeUndefined();
    expect(trips.paid?.rateMinor).toBeUndefined();
    await expect(admin.query(api.mileage.missingRateCount, { unit: "mi", effectiveFrom: "2026-09-01" })).resolves.toEqual({ count: 1, truncated: false });
  });

  test("adding a rate without filling in leaves saved trips alone", async () => {
    const { t, admin, tech } = await boot();
    await enable(admin);
    const trip = await tech.mutation(api.mileage.create, { day: "2026-10-05", distance: 10, roundTrip: false, purpose: "No rate yet" });
    const result = await admin.mutation(api.mileage.addRate, { unit: "mi", currency: "USD", rateMinor: 70, effectiveFrom: "2026-10-01" });
    expect(result.filled).toBe(0);
    const row = await t.run(async (ctx) => await ctx.db.get(trip.tripId));
    expect(row?.rateMinor).toBeUndefined();
  });
});
