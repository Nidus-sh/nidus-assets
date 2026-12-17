/// <reference types="vite/client" />
import { crc32, describeReportCadence, nextReportRun, reportCadenceError, toXlsx, XLSX_CONTENT_TYPE } from "@itam/shared";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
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
const INVENTORY_GROUP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const INVENTORY_OID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const OTHER_OID = "56565656-5656-4565-8565-565656565656";

/** Monday 2026-11-09 08:30 UTC. */
const MONDAY = Date.UTC(2026, 10, 9, 8, 30);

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
  await admin.mutation(api.locations.create, { name: "HQ", kind: "office", code: "HQ-1" });
  return { t, admin, other: t.withIdentity({ subject: "ba-other" }) };
}

type Booted = Awaited<ReturnType<typeof boot>>;

async function inventoryUser(b: Booted) {
  await b.admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: INVENTORY_GROUP, roleKey: "inventory" });
  await b.t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-inventory",
    entraObjectId: INVENTORY_OID,
    entraTenantId: TENANT_A,
    displayName: "Ivy Inventory",
    groupIds: [INVENTORY_GROUP],
    source: "graph",
  });
  return b.t.withIdentity({ subject: "ba-inventory" });
}

/** Entries of a stored (uncompressed) ZIP, checked against their CRCs. */
function unzipStored(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = new Map<string, string>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    expect(view.getUint16(at + 8, true)).toBe(0); // stored
    const crc = view.getUint32(at + 14, true);
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.slice(at + 30, at + 30 + nameLength));
    const data = bytes.slice(at + 30 + nameLength, at + 30 + nameLength + size);
    expect(crc32(data)).toBe(crc);
    files.set(name, new TextDecoder().decode(data));
    at += 30 + nameLength + size;
  }
  // Central directory follows, then the end record that points back at it.
  expect(view.getUint32(at, true)).toBe(0x02014b50);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  expect(view.getUint16(end + 10, true)).toBe(files.size);
  expect(view.getUint32(end + 16, true)).toBe(at);
  return files;
}

let files: ReturnType<typeof useFakeFileWorker>;

async function storedBytes(fileKey: string) {
  return await files.read(fileKey);
}

beforeEach(() => {
  files = useFakeFileWorker();
  vi.useFakeTimers();
  vi.setSystemTime(MONDAY);
});

afterEach(() => {
  clearFakeFileWorker();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("XLSX writing", () => {
  test("crc32 matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  test("one sheet with a bold frozen header, text kept as text, numbers as numbers", () => {
    const bytes = toXlsx({
      name: "Assets: [all]",
      headers: ["asset_tag", "name", "purchase_cost"],
      rows: [
        ["LT-1", '=HYPERLINK("http://x")', "1299.00"],
        ["LT-2", "Café <b>&</b>\u0001", "not a number"],
        ["LT-3", "", "-12.5"],
      ],
      numericColumns: new Set([2]),
    });
    expect(Array.from(bytes.slice(0, 2))).toEqual([0x50, 0x4b]); // "PK"
    const files = unzipStored(bytes);
    expect([...files.keys()].sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "docProps/app.xml",
      "docProps/core.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
    ]);
    const workbook = files.get("xl/workbook.xml")!;
    expect(workbook).toContain('<sheet name="Assets   all" sheetId="1" r:id="rId1"/>');
    expect(workbook).toContain("'Assets   all'!$A$1:$C$4");
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(sheet).toContain('<autoFilter ref="A1:C4"/>');
    expect(sheet).toContain('<c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">asset_tag</t></is></c>');
    // A formula-looking cell is an inline string, never <f>.
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain("=HYPERLINK(&quot;http://x&quot;)");
    expect(sheet).toContain('<c r="C2"><v>1299</v></c>');
    expect(sheet).toContain('<c r="C4"><v>-12.5</v></c>');
    expect(sheet).toContain('<c r="C3" t="inlineStr"><is><t xml:space="preserve">not a number</t></is></c>');
    // Escaped markup, control characters dropped, empty cells left out.
    expect(sheet).toContain("Café &lt;b&gt;&amp;&lt;/b&gt;</t>");
    expect(sheet).not.toContain("B4");
  });
});

describe("report cadence", () => {
  test("weekly and monthly next runs, always strictly later", () => {
    const weekly = { frequency: "weekly" as const, dayOfWeek: 1, hourUtc: 13 };
    expect(new Date(nextReportRun(weekly, MONDAY)).toISOString()).toBe("2026-11-09T13:00:00.000Z");
    expect(new Date(nextReportRun(weekly, Date.UTC(2026, 10, 9, 13))).toISOString()).toBe("2026-11-16T13:00:00.000Z");
    expect(new Date(nextReportRun({ ...weekly, dayOfWeek: 0 }, MONDAY)).toISOString()).toBe("2026-11-15T13:00:00.000Z");
    const monthly = { frequency: "monthly" as const, dayOfMonth: 1, hourUtc: 6 };
    expect(new Date(nextReportRun(monthly, MONDAY)).toISOString()).toBe("2026-12-01T06:00:00.000Z");
    expect(new Date(nextReportRun(monthly, Date.UTC(2026, 11, 20))).toISOString()).toBe("2027-01-01T06:00:00.000Z");
    expect(new Date(nextReportRun({ ...monthly, dayOfMonth: 28 }, MONDAY)).toISOString()).toBe("2026-11-28T06:00:00.000Z");
    expect(describeReportCadence(weekly)).toBe("Every Monday at 13:00 UTC");
    expect(describeReportCadence({ ...monthly, dayOfMonth: 22 })).toBe("Monthly on the 22nd at 06:00 UTC");
    expect(reportCadenceError({ frequency: "monthly", dayOfMonth: 31, hourUtc: 1 })).toMatch(/1 to 28/);
    expect(reportCadenceError({ frequency: "weekly", dayOfWeek: 7, hourUtc: 1 })).toMatch(/day of the week/);
    expect(reportCadenceError({ frequency: "weekly", dayOfWeek: 2, hourUtc: 24 })).toMatch(/hour/);
  });
});

describe("XLSX exports", () => {
  test("an export can be an .xlsx file with real numbers", async () => {
    const b = await boot();
    await b.admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    await b.admin.mutation(api.imports.commitAssets, {
      csv: "asset_tag,name,category,purchase_cost,currency\r\nLT-1,One,Laptops,1299.50,USD\r\n",
    });
    const { jobId } = await b.admin.mutation(api.dataExports.start, { kind: "assets", format: "xlsx" });
    await b.t.finishAllScheduledFunctions(vi.runAllTimers);
    const job = (await b.t.run(async (ctx) => await ctx.db.get(jobId)))!;
    expect(job).toMatchObject({ status: "ready", format: "xlsx", rowCount: 1 });
    expect(job.fileName).toMatch(/^nidus-.+-assets-2026-11-09-0830-utc\.xlsx$/);
    expect(job.fileName.endsWith(".xlsx")).toBe(true);
    const { bytes, type } = await storedBytes(job.fileKey!);
    expect(type).toBe(XLSX_CONTENT_TYPE);
    const sheet = unzipStored(bytes).get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain("<v>1299.5</v>");
    expect(sheet).toContain(">LT-1<");
    const listed = await b.admin.query(api.dataExports.listMine, {});
    expect(listed.jobs[0]).toMatchObject({ format: "xlsx", scheduled: false });
  });
});

describe("scheduled reports", () => {
  const weeklyAssets = {
    name: "Weekly assets",
    kind: "assets" as const,
    format: "xlsx" as const,
    includeArchived: false,
    frequency: "weekly" as const,
    dayOfWeek: 1,
    hourUtc: 13,
    emailOwner: true,
  };

  test("runs when due as an export of the owner's, then notifies the inbox", async () => {
    const b = await boot();
    const { scheduleId } = await b.admin.mutation(api.reportSchedules.create, weeklyAssets);
    let [listed] = (await b.admin.query(api.reportSchedules.listMine, {})).schedules;
    expect(listed).toMatchObject({ cadence: "Every Monday at 13:00 UTC", nextRunAt: Date.UTC(2026, 10, 9, 13), enabled: true });

    // Not due yet.
    expect(await b.t.mutation(internal.reportSchedules.runDue, {})).toEqual({ due: 0, started: 0 });

    vi.setSystemTime(Date.UTC(2026, 10, 9, 13, 5));
    expect(await b.t.mutation(internal.reportSchedules.runDue, {})).toEqual({ due: 1, started: 1 });
    await b.t.finishAllScheduledFunctions(vi.runAllTimers);

    const jobs = await b.t.run(async (ctx) => await ctx.db.query("exportJobs").collect());
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "ready", format: "xlsx", scheduleId });
    [listed] = (await b.admin.query(api.reportSchedules.listMine, {})).schedules;
    expect(listed).toMatchObject({ lastStatus: "ready", nextRunAt: Date.UTC(2026, 10, 16, 13) });
    expect((await b.admin.query(api.dataExports.listMine, {})).jobs[0]).toMatchObject({ scheduled: true });

    const notices = await b.t.run(async (ctx) => await ctx.db.query("notifications").collect());
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ title: "Report ready: Weekly assets", href: "/exports", ruleKey: "scheduled_report", severity: "info" });
    const deliveries = await b.t.run(async (ctx) => await ctx.db.query("notificationDeliveries").collect());
    expect(deliveries.map((row) => row.channel)).toEqual(["email"]);

    // Running again in the same window does nothing more.
    expect(await b.t.mutation(internal.reportSchedules.runDue, {})).toEqual({ due: 0, started: 0 });
  });

  test("a failed run reaches the inbox as urgent", async () => {
    const b = await boot();
    const { scheduleId } = await b.admin.mutation(api.reportSchedules.create, { ...weeklyAssets, emailOwner: false });
    const { jobId } = await b.admin.mutation(api.reportSchedules.runNow, { scheduleId });
    await b.t.mutation(internal.dataExports.fail, { jobId, error: "The export failed." });
    const notices = await b.t.run(async (ctx) => await ctx.db.query("notifications").collect());
    expect(notices.find((row) => row.severity === "urgent")?.title).toBe("Scheduled report failed: Weekly assets");
    expect(await b.t.run(async (ctx) => await ctx.db.query("notificationDeliveries").collect())).toHaveLength(0);
    const [listed] = (await b.admin.query(api.reportSchedules.listMine, {})).schedules;
    expect(listed).toMatchObject({ lastStatus: "failed", lastError: "The export failed." });
  });

  test("pauses with a notice when the owner can no longer export the module", async () => {
    const b = await boot();
    const inventory = await inventoryUser(b);
    await inventory.mutation(api.reportSchedules.create, { ...weeklyAssets, kind: "stock", name: "Stock" });
    await expect(inventory.mutation(api.reportSchedules.create, { ...weeklyAssets, kind: "tickets" })).rejects.toThrow(/cannot export/);
    // The inventory role is taken away.
    await b.t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-inventory",
      entraObjectId: INVENTORY_OID,
      entraTenantId: TENANT_A,
      displayName: "Ivy Inventory",
      groupIds: [],
      source: "graph",
    });
    vi.setSystemTime(Date.UTC(2026, 10, 9, 14));
    expect(await b.t.mutation(internal.reportSchedules.runDue, {})).toEqual({ due: 1, started: 0 });
    expect(await b.t.run(async (ctx) => await ctx.db.query("exportJobs").collect())).toHaveLength(0);
    const schedule = (await b.t.run(async (ctx) => await ctx.db.query("reportSchedules").first()))!;
    expect(schedule).toMatchObject({ enabled: false, lastStatus: "skipped" });
    expect(schedule.lastError).toMatch(/no longer export stock/);
    const notices = await b.t.run(async (ctx) => await ctx.db.query("notifications").collect());
    expect(notices[0]?.title).toBe("Scheduled report paused: Stock");
  });

  test("validation, limits, and owner-only changes", async () => {
    const b = await boot();
    await expect(b.admin.mutation(api.reportSchedules.create, { ...weeklyAssets, dayOfWeek: undefined })).rejects.toThrow(/day of the week/);
    await expect(
      b.admin.mutation(api.reportSchedules.create, { ...weeklyAssets, frequency: "monthly", dayOfMonth: 30 }),
    ).rejects.toThrow(/1 to 28/);
    const { scheduleId } = await b.admin.mutation(api.reportSchedules.create, { ...weeklyAssets, name: "" });
    expect((await b.admin.query(api.reportSchedules.listMine, {})).schedules[0]?.name).toBe("Assets report");

    // Another company's person cannot see or change it.
    expect((await b.other.query(api.reportSchedules.listMine, {})).schedules).toHaveLength(0);
    await expect(b.other.mutation(api.reportSchedules.remove, { scheduleId })).rejects.toThrow(/not found/);

    // Switching to monthly moves the next run; pausing hides it.
    await b.admin.mutation(api.reportSchedules.update, {
      scheduleId,
      ...weeklyAssets,
      frequency: "monthly",
      dayOfMonth: 1,
      hourUtc: 6,
      enabled: false,
    });
    let [listed] = (await b.admin.query(api.reportSchedules.listMine, {})).schedules;
    expect(listed).toMatchObject({ enabled: false, nextRunAt: null, cadence: "Monthly on the 1st at 06:00 UTC", dayOfWeek: null });
    await b.admin.mutation(api.reportSchedules.update, { scheduleId, ...weeklyAssets, frequency: "monthly", dayOfMonth: 1, hourUtc: 6, enabled: true });
    [listed] = (await b.admin.query(api.reportSchedules.listMine, {})).schedules;
    expect(listed?.nextRunAt).toBe(Date.UTC(2026, 11, 1, 6));

    for (let i = 1; i < 10; i += 1) {
      await b.admin.mutation(api.reportSchedules.create, { ...weeklyAssets, name: `R${i}` });
    }
    await expect(b.admin.mutation(api.reportSchedules.create, weeklyAssets)).rejects.toThrow(/up to 10/);
    await b.admin.mutation(api.reportSchedules.remove, { scheduleId });
    expect((await b.admin.query(api.reportSchedules.listMine, {})).schedules).toHaveLength(9);
    const audit = await b.t.run(async (ctx) => await ctx.db.query("auditEvents").collect());
    expect(audit.filter((row) => row.action === "report.scheduled")).toHaveLength(10);
    expect(audit.some((row) => row.action === "report.schedule_deleted")).toBe(true);
  });
});
