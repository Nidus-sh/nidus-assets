/// <reference types="vite/client" />
import {
  amountToMinor,
  emptyMonthEndRows,
  MONTH_END_SECTIONS,
  monthEndCsvColumns,
  monthEndInvoicePath,
  monthEndPdf,
  monthEndSummary,
  monthPeriodError,
  monthPeriodLabel,
  monthPeriodRange,
  nextReportRun,
  parseCsv,
  pdfColumnWidths,
  PDF_LINE_CHARS,
  previousMonthPeriod,
  recentMonthPeriods,
  reportMonthPeriods,
  zonedDate,
  zonedToUtc,
  type MonthEndReport,
} from "@itam/shared";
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
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INVENTORY_GROUP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const INVENTORY_OID = "ffffffff-ffff-4fff-8fff-ffffffffffff";

const csv = (...lines: string[]) => `${lines.join("\r\n")}\r\n`;
const at = (iso: string) => vi.setSystemTime(new Date(iso));

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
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
  const admin = t.withIdentity({ subject: "ba-admin" });
  await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
  await admin.mutation(api.categories.create, { name: "Cables", kind: "stock" });
  await admin.mutation(api.locations.create, { name: "HQ", kind: "office", code: "HQ-1" });
  return { t, admin };
}

type Booted = Awaited<ReturnType<typeof boot>>;

async function ids(t: Booted["t"]) {
  const found = await t.run(async (ctx) => {
    const assets = (await ctx.db.query("assets").collect()).map((asset) => [asset.assetTag, asset._id] as const);
    const user = (await ctx.db.query("users").collect()).find((row) => row.displayName === "Ada Admin")!;
    const item = (await ctx.db.query("stockItems").collect()).find((row) => row.sku === "USB-C")!;
    const hq = (await ctx.db.query("locations").collect()).find((row) => row.code === "HQ-1")!;
    return { assets, userId: user._id, tenantId: user.tenantId, itemId: item._id, hq };
  });
  const tag = (value: string) => found.assets.find(([assetTag]) => assetTag === value)?.[1];
  return { ...found, tag };
}

let files: ReturnType<typeof useFakeFileWorker>;

async function fileText(t: Booted["t"], jobId: Id<"exportJobs">) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const job = await t.run(async (ctx) => await ctx.db.get(jobId));
  expect(job?.status).toBe("ready");
  const { bytes } = await files.read(job!.fileKey!);
  return { job: job!, bytes, text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) };
}

/** The CSV as `{ section: rows-as-objects }`. */
function sections(text: string) {
  const parsed = parseCsv(text);
  if (!parsed.ok) throw new Error(parsed.error);
  const [header, ...rows] = parsed.records;
  const out: Record<string, Array<Record<string, string>>> = {};
  for (const row of rows) {
    const record = Object.fromEntries(header!.map((name, i) => [name, row[i] ?? ""]));
    (out[record.section!] ??= []).push(record);
  }
  return { header: header!, out };
}

/** September: two laptops' worth of history and a stocked cable. October: the month reported on. November: later changes. */
async function story() {
  // The test clock never runs backwards, so start before September's events.
  at("2026-09-15T12:00:00Z");
  const booted = await boot();
  const { t, admin } = booted;

  await admin.mutation(api.imports.commitAssets, {
    csv: csv("asset_tag,name,category,location,purchase_cost,currency", "LT-1,Laptop one,Laptops,HQ-1,1000.00,USD"),
  });
  await admin.mutation(api.imports.commitStock, {
    csv: csv("sku,name,unit,category,location,quantity", "USB-C,USB-C cable,each,Cables,HQ-1,10"),
  });
  let refs = await ids(t);
  // Ada's directory record carries a cost center, and the directory syncs cost centers.
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("directorySettings", {
      tenantId: refs.tenantId,
      syncEnabled: true,
      includeGuests: false,
      syncCostCenter: true,
      allowEditing: false,
      updatedAt: now,
    });
    await ctx.db.insert("directoryPeople", {
      tenantId: refs.tenantId,
      entraObjectId: "ada-oid",
      displayName: "Ada Admin",
      accountEnabled: true,
      userType: "Member",
      status: "active",
      excluded: false,
      costCenter: "IT-100",
      lastSyncedAt: now,
      userId: refs.userId,
      directoryValues: { displayName: "Ada Admin", costCenter: "IT-100" },
      overrides: {},
      searchText: "ada admin",
      createdAt: now,
      updatedAt: now,
    });
  });
  await admin.mutation(api.custody.assign, { assetId: refs.tag("LT-1")!, assigneeId: refs.userId });
  await admin.mutation(api.stock.setUnitCost, { stockItemId: refs.itemId, unitCostMinor: 250, unitCurrency: "USD" });

  at("2026-10-03T12:00:00Z");
  await admin.mutation(api.imports.commitAssets, {
    csv: csv("asset_tag,name,category,location,purchase_cost,currency", "LT-2,Laptop two,Laptops,HQ-1,500.00,USD"),
  });
  refs = await ids(t);
  const invoiceId = await t.run(async (ctx) => {
    const invoiceId = await ctx.db.insert("invoices", {
      tenantId: refs.tenantId,
      invoiceNumber: "INV-1",
      fileName: "inv-1.pdf",
      contentType: "application/pdf",
      fileKey: "test/inv-1",
      contentSha256: "abc",
      amountMinor: 52_500,
      currency: "USD",
      invoiceDate: Date.UTC(2026, 9, 2),
      vendor: "Contoso",
      searchText: "inv-1 contoso",
      createdAt: Date.now(),
    });
    await ctx.db.insert("invoiceAssetLinks", { tenantId: refs.tenantId, invoiceId, assetId: refs.tag("LT-2")!, createdAt: Date.now() });
    await ctx.db.insert("invoiceStockLinks", { tenantId: refs.tenantId, invoiceId, stockItemId: refs.itemId, createdAt: Date.now() });
    // An invoice from another month stays out.
    await ctx.db.insert("invoices", {
      tenantId: refs.tenantId,
      invoiceNumber: "INV-0",
      fileName: "inv-0.pdf",
      contentType: "application/pdf",
      fileKey: "test/inv-0",
      contentSha256: "def",
      invoiceDate: Date.UTC(2026, 8, 30),
      searchText: "inv-0",
      createdAt: Date.now(),
    });
    return invoiceId;
  });

  at("2026-10-05T12:00:00Z");
  // The receipt records the invoice it was bought on.
  await admin.mutation(api.stock.move, {
    stockItemId: refs.itemId,
    movementType: "receipt",
    quantity: 5,
    toLocationId: refs.hq._id,
    invoiceId,
  });
  await admin.mutation(api.stock.move, {
    stockItemId: refs.itemId,
    movementType: "issue",
    quantity: 3,
    fromLocationId: refs.hq._id,
    recipientUserId: refs.userId,
    reason: "New starter",
  });

  at("2026-10-20T12:00:00Z");
  await admin.mutation(api.custody.returnToStock, { assetId: refs.tag("LT-1")!, returnCondition: "good" });

  at("2026-11-03T12:00:00Z");
  await admin.mutation(api.stock.move, { stockItemId: refs.itemId, movementType: "issue", quantity: 4, fromLocationId: refs.hq._id });
  await admin.mutation(api.custody.assign, { assetId: refs.tag("LT-2")!, assigneeId: refs.userId });
  await admin.mutation(api.imports.commitAssets, { csv: csv("asset_tag,name,category", "LT-3,Laptop three,Laptops") });

  at("2026-11-10T12:00:00Z");
  return { ...booted, refs: { ...refs, invoiceId } };
}

beforeEach(() => {
  files = useFakeFileWorker();
  vi.useFakeTimers();
});

afterEach(() => {
  clearFakeFileWorker();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("month periods", () => {
  test("previous month, ranges, labels, and finished months", () => {
    expect(previousMonthPeriod(Date.UTC(2026, 10, 1, 6))).toBe("2026-10");
    expect(previousMonthPeriod(Date.UTC(2027, 0, 1))).toBe("2026-12");
    expect(monthPeriodRange("2026-02")).toEqual({ start: Date.UTC(2026, 1, 1), end: Date.UTC(2026, 2, 1) });
    expect(monthPeriodLabel("2026-10")).toBe("October 2026");
    const now = Date.UTC(2026, 10, 10);
    expect(monthPeriodError("2026-10", now)).toBeNull();
    expect(monthPeriodError("2026-11", now)).toBeNull();
    expect(monthPeriodError("2026-12", now)).toMatch(/started/);
    expect(monthPeriodError("2026-13", now)).toMatch(/Choose/);
    expect(recentMonthPeriods(now, 3)).toEqual(["2026-10", "2026-09", "2026-08"]);
    expect(reportMonthPeriods(now, 3)).toEqual(["2026-11", "2026-10", "2026-09"]);
    expect(amountToMinor("12.5")).toBe(1250);
    expect(amountToMinor("-3.25")).toBe(-325);
    expect(amountToMinor("")).toBeNull();
  });

  test("PDF columns fit the page and text stays ASCII", () => {
    const widths = pdfColumnWidths(["a", "b", "c"], [["x".repeat(200), "y".repeat(200), "z"]]);
    expect(widths.reduce((sum, width) => sum + width, 0) + 2 * 2).toBeLessThanOrEqual(PDF_LINE_CHARS);
    const report: MonthEndReport = {
      companyName: "Zoë & Co",
      period: "2026-10",
      timeZone: "UTC",
      generatedAt: Date.UTC(2026, 10, 1),
      sections: emptyMonthEndRows(),
      truncated: false,
    };
    const pdf = monthEndPdf(report);
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("Zoe & Co - Month-end report - October 2026");
    expect(/[^\x00-\x7E]/.test(pdf)).toBe(false);
    expect(monthEndSummary(report)[0]).toEqual(["Invoices", "0", "", ""]);
  });
});

describe("company time zone", () => {
  test("months, dates, and schedule times follow the zone, across daylight saving", () => {
    const chicago = "America/Chicago";
    // October 2026 runs from local midnight on the 1st (CDT, UTC-5) to local midnight on Nov 1 (still CDT).
    expect(monthPeriodRange("2026-10", chicago)).toEqual({
      start: Date.UTC(2026, 9, 1, 5),
      end: Date.UTC(2026, 10, 1, 5),
    });
    // November ends after the clocks go back (CST, UTC-6).
    expect(monthPeriodRange("2026-11", chicago).end).toBe(Date.UTC(2026, 11, 1, 6));
    // 03:00 UTC on Nov 1 is still October 31 in Chicago.
    expect(zonedDate(Date.UTC(2026, 10, 1, 3), chicago)).toBe("2026-10-31");
    expect(previousMonthPeriod(Date.UTC(2026, 10, 1, 3), chicago)).toBe("2026-09");
    // Still October at 03:00 UTC on Nov 1 in Chicago, so the month has started; November has not.
    expect(monthPeriodError("2026-10", Date.UTC(2026, 10, 1, 3), chicago)).toBeNull();
    expect(monthPeriodError("2026-11", Date.UTC(2026, 10, 1, 3), chicago)).toMatch(/started/);
    expect(monthPeriodError("2026-11", Date.UTC(2026, 10, 1, 5), chicago)).toBeNull();
    expect(reportMonthPeriods(Date.UTC(2026, 10, 1, 3), 2, chicago)).toEqual(["2026-10", "2026-09"]);
    // "Monthly on the 1st at 06:00" means 06:00 in Chicago.
    const cadence = { frequency: "monthly" as const, dayOfMonth: 1, hourUtc: 6 };
    expect(nextReportRun(cadence, Date.UTC(2026, 10, 10), chicago)).toBe(Date.UTC(2026, 11, 1, 12));
    expect(nextReportRun({ frequency: "weekly", dayOfWeek: 1, hourUtc: 9 }, Date.UTC(2026, 10, 10), "Asia/Tokyo")).toBe(
      Date.UTC(2026, 10, 16, 0),
    );
    // 02:30 on the spring-forward day does not exist; it lands just after the change.
    expect(zonedToUtc(chicago, 2026, 2, 8, 2, 30)).toBe(Date.UTC(2026, 2, 8, 8, 30));
    expect(recentMonthPeriods(Date.UTC(2026, 10, 1, 3), 1, chicago)).toEqual(["2026-09"]);
  });

  test("admins set it; the report and schedules follow it", async () => {
    const { t, admin, refs } = await story();
    await expect(admin.mutation(api.fiscal.setTimeZone, { timeZone: "Mars/Olympus" })).rejects.toThrow(/time zone/);
    const { scheduleId } = await admin.mutation(api.reportSchedules.create, {
      name: "Month end",
      kind: "month_end",
      format: "csv",
      includeArchived: false,
      frequency: "monthly",
      dayOfMonth: 1,
      hourUtc: 6,
      emailOwner: false,
    });
    expect((await t.run(async (ctx) => await ctx.db.get(scheduleId)))!.nextRunAt).toBe(Date.UTC(2026, 11, 1, 6));

    const saved = await admin.mutation(api.fiscal.setTimeZone, { timeZone: "America/Chicago" });
    expect(saved).toEqual({ timeZone: "America/Chicago", schedulesMoved: 1 });
    expect((await t.run(async (ctx) => await ctx.db.get(scheduleId)))!.nextRunAt).toBe(Date.UTC(2026, 11, 1, 12));
    expect((await admin.query(api.authz.getMyAccess, {}))?.company?.timeZone).toBe("America/Chicago");

    // A receipt late on October 31 in Chicago is November in UTC, but October for this company.
    await t.run(async (ctx) => {
      await ctx.db.insert("stockMovements", {
        tenantId: refs.tenantId,
        stockItemId: refs.itemId,
        movementType: "receipt",
        quantity: 2,
        toLocationId: refs.hq._id,
        actorUserId: refs.userId,
        createdAt: Date.UTC(2026, 10, 1, 3),
      });
    });
    const { jobId } = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-10" });
    const { job, text } = await fileText(t, jobId);
    expect(job.timeZone).toBe("America/Chicago");
    const received = sections(text).out.received!.filter((row) => row.type === "Stock received");
    expect(received.map((row) => [row.date, row.quantity])).toEqual([
      ["2026-10-05", "5"],
      ["2026-10-31", "2"],
    ]);

    // Back to UTC: stored as unset.
    await admin.mutation(api.fiscal.setTimeZone, { timeZone: null });
    expect((await t.run(async (ctx) => await ctx.db.get(refs.tenantId)))!.timeZone).toBeUndefined();
  });
});

describe("month-end report", () => {
  test("lists the month's invoices, what came in, where things went, and what was held at month end", async () => {
    const { t, admin, refs } = await story();
    const { jobId } = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-10" });
    const { job, text } = await fileText(t, jobId);
    expect(job.fileName).toMatch(/-month-end-2026-10\.csv$/);
    const { header, out } = sections(text);
    expect(header).toEqual(monthEndCsvColumns());

    expect(out.invoices).toEqual([
      expect.objectContaining({
        invoice_number: "INV-1",
        vendor: "Contoso",
        amount: "525.00",
        currency: "USD",
        linked_assets: "LT-2",
        linked_stock: "USB-C",
        file: "invoices/2026-10-02_INV-1.pdf",
      }),
    ]);
    expect(job.invoiceFiles).toEqual([{ invoiceId: expect.any(String), path: "invoices/2026-10-02_INV-1.pdf" }]);
    expect((await admin.query(api.dataExports.listMine, {})).jobs[0]).toMatchObject({ id: jobId, invoiceCount: 1 });

    const received = out.received!.map((row) => [row.type, row.reference, row.quantity, row.value]);
    expect(received).toEqual([
      ["Asset added", "LT-2", "1", "500.00"],
      ["Stock received", "USB-C", "5", "12.50"],
      ["Asset returned", "LT-1", "1", "1000.00"],
    ]);
    const file = "invoices/2026-10-02_INV-1.pdf";
    expect(out.received!.find((row) => row.reference === "LT-2")).toMatchObject({ invoice: "INV-1", invoice_file: file, location: refs.hq.path });
    expect(out.received!.find((row) => row.reference === "USB-C")).toMatchObject({ invoice: "INV-1", invoice_file: file });
    expect(out.received!.find((row) => row.reference === "LT-1")).toMatchObject({ from: "Ada Admin" });

    // First in, first out: the 3 cables issued on October 5 came from September's imported stock,
    // not from that day's receipt, so they are older stock, with Ada's cost center.
    expect(out.out).toEqual([
      expect.objectContaining({
        date: "2026-10-05",
        type: "Stock issued",
        reference: "USB-C",
        quantity: "3",
        value: "7.50",
        received_date: "2026-09-15",
        invoice: "",
        invoice_file: "",
        from_location: refs.hq.path,
        given_to: "Ada Admin",
        cost_center: "IT-100",
        by: "Ada Admin",
        note: "New starter; imported stock",
      }),
    ]);
    // Received and issued: what came in this month, with its invoice. Nothing of it went out yet.
    expect(out.received_out!.map((row) => [row.reference, row.type, row.received_date, row.received_quantity, row.invoice, row.invoice_file, row.out_date])).toEqual([
      ["LT-2", "Asset", "2026-10-03", "1", "INV-1", file, ""],
      ["USB-C", "Stock", "2026-10-05", "5", "INV-1", file, ""],
    ]);

    // LT-1 was returned in October and LT-2 assigned only in November: neither was held at month end.
    // LT-3 did not exist yet.
    expect(out.assets!.map((row) => [row.asset_tag, row.held_by, row.cost, row.invoices])).toEqual([
      ["LT-1", "", "1000.00", ""],
      ["LT-2", "", "500.00", "INV-1"],
    ]);

    // 10 imported + 5 received - 3 issued = 12, though 8 are on hand today.
    expect(out.stock).toEqual([
      expect.objectContaining({ sku: "USB-C", location: refs.hq.path, quantity: "12", unit_cost: "2.50", value: "30.00", invoices: "INV-1" }),
    ]);
    const today = await t.run(async (ctx) =>
      (await ctx.db.query("stockBalances").collect()).reduce((sum, row) => sum + row.quantity, 0),
    );
    expect(today).toBe(8);

    // September shows LT-1 held by Ada at month end.
    const september = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-09" });
    const sep = sections((await fileText(t, september.jobId)).text).out;
    expect(sep.assets!.map((row) => [row.asset_tag, row.held_by])).toEqual([["LT-1", "Ada Admin"]]);
    expect(sep.stock!.map((row) => row.quantity)).toEqual(["10"]);

    // Generation is audited with the month.
    const audits = await t.run(async (ctx) =>
      (await ctx.db.query("auditEvents").collect()).filter((row) => row.action === "export.requested" && row.entityId === jobId),
    );
    expect(JSON.parse(audits[0]!.metadataJson!)).toMatchObject({ kind: "month_end", period: "2026-10" });
  });

  test("Out lists handouts of older stock to staff, with cost centers", async () => {
    const { t, admin, refs } = await story();
    at("2026-12-02T12:00:00Z");
    const { jobId } = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-11" });
    const { out } = sections((await fileText(t, jobId)).text);
    // November: 4 cables from September's stock went out with no person recorded,
    // and LT-2 (added in October) went to Ada. Both are older stock.
    expect(
      out.out!.map((row) => [row.type, row.reference, row.quantity, row.value, row.received_date, row.invoice, row.given_to, row.cost_center]),
    ).toEqual([
      ["Asset assigned", "LT-2", "1", "500.00", "2026-10-03", "INV-1", "Ada Admin", "IT-100"],
      ["Stock issued", "USB-C", "4", "10.00", "2026-09-15", "", "", ""],
    ]);
    // LT-2's invoice is from October, but the November download still carries it.
    expect(out.out![0]).toMatchObject({ invoice_file: "invoices/2026-10-02_INV-1.pdf" });
    expect(out.out![1]).toMatchObject({ from_location: refs.hq.path });
    // LT-3 came in during November and nothing of it went out.
    expect(out.received_out!.map((row) => [row.reference, row.type, row.out_date])).toEqual([["LT-3", "Asset", ""]]);
    // An asset's own cost center wins over the person's.
    await t.run(async (ctx) => ctx.db.patch(refs.tag("LT-2")!, { costCenter: "OPS-7" }));
    const again = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-11" });
    const rows = sections((await fileText(t, again.jobId)).text).out.out!;
    expect(rows.find((row) => row.reference === "LT-2")).toMatchObject({ cost_center: "OPS-7" });
  });

  test("an issue is traced to each receipt it drew from, and older invoices come with the download", async () => {
    const { t, admin, refs } = await story();
    // December: 8 cables to Ada use the last 3 imported ones, then the 5 from October's receipt (INV-1).
    at("2026-12-02T12:00:00Z");
    await admin.mutation(api.stock.move, {
      stockItemId: refs.itemId,
      movementType: "issue",
      quantity: 8,
      fromLocationId: refs.hq._id,
      recipientUserId: refs.userId,
    });
    at("2026-12-03T12:00:00Z");
    const december = await t.run(async (ctx) =>
      ctx.db.insert("invoices", {
        tenantId: refs.tenantId,
        invoiceNumber: "INV-2",
        fileName: "inv-2.pdf",
        contentType: "application/pdf",
        fileKey: "test/inv-2",
        contentSha256: "ghi",
        invoiceDate: Date.UTC(2026, 11, 3),
        searchText: "inv-2",
        createdAt: Date.now(),
      }),
    );
    await admin.mutation(api.stock.move, {
      stockItemId: refs.itemId,
      movementType: "receipt",
      quantity: 2,
      toLocationId: refs.hq._id,
      invoiceId: december,
    });
    at("2026-12-04T12:00:00Z");
    await admin.mutation(api.stock.move, {
      stockItemId: refs.itemId,
      movementType: "issue",
      quantity: 1,
      fromLocationId: refs.hq._id,
      recipientUserId: refs.userId,
      reason: "Spare",
    });
    // Receiving against an invoice also links the item to it.
    const linked = await t.run(async (ctx) =>
      (await ctx.db.query("invoiceStockLinks").collect()).some((row) => row.invoiceId === december && row.stockItemId === refs.itemId),
    );
    expect(linked).toBe(true);

    at("2027-01-02T12:00:00Z");
    const { jobId } = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-12" });
    const { job, text } = await fileText(t, jobId);
    const { out } = sections(text);
    expect(out.out!.map((row) => [row.quantity, row.received_date, row.invoice, row.invoice_file, row.given_to])).toEqual([
      ["3", "2026-09-15", "", "", "Ada Admin"],
      ["5", "2026-10-05", "INV-1", "invoices/2026-10-02_INV-1.pdf", "Ada Admin"],
    ]);
    expect(out.received_out!.map((row) => [row.received_date, row.received_quantity, row.invoice, row.out_date, row.out_quantity, row.by, row.note])).toEqual([
      ["2026-12-03", "2", "INV-2", "2026-12-04", "1", "Ada Admin", "Spare"],
    ]);
    // The download carries December's invoice and October's one that the older stock came from.
    expect(job.invoiceFiles!.map((row) => row.path)).toEqual(["invoices/2026-12-03_INV-2.pdf", "invoices/2026-10-02_INV-1.pdf"]);
    // Only a receipt records an invoice.
    await expect(
      admin.mutation(api.stock.move, { stockItemId: refs.itemId, movementType: "issue", quantity: 1, fromLocationId: refs.hq._id, invoiceId: december }),
    ).rejects.toThrow(/Only a receipt/);
  });

  test("an invoice linked after delivery follows the order into the receipt month", async () => {
    const { t, admin, refs } = await story();
    at("2026-11-10T12:00:00Z");
    const orderId = await admin.mutation(api.purchaseOrders.create, {
      number: "PO-1", vendor: "Parts", currency: "USD", costCenter: "IT", expectedDay: "2026-11-10",
      lines: [{ stockItemId: refs.itemId, quantity: 2, unitCostMinor: 250 }],
    });
    await admin.mutation(api.purchaseOrders.receive, {
      orderId, locationId: refs.hq._id, revision: 1, lines: [{ quantity: 2, serials: [] }],
    });
    at("2026-12-02T12:00:00Z");
    const invoiceId = await t.run((ctx) => ctx.db.insert("invoices", {
      tenantId: refs.tenantId, invoiceNumber: "LATE", fileName: "late.pdf", contentType: "application/pdf",
      fileKey: "test/late", contentSha256: "late", invoiceDate: Date.now(), searchText: "late", createdAt: Date.now(),
    }));
    await admin.mutation(api.purchaseOrders.setInvoice, { orderId, invoiceId, unlink: false });
    const { jobId } = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-11" });
    const { out } = sections((await fileText(t, jobId)).text);
    expect(out.received!.find((row) => row.date === "2026-11-10")).toMatchObject({ invoice: "LATE" });
  });

  test("a receipt on an older invoice, with nothing given out, names the invoice but leaves its file out", async () => {
    const { t, admin, refs } = await story();
    // November: 2 cables received against INV-3, dated in October; none handed out in November.
    at("2026-11-10T12:00:00Z");
    const inv3 = await t.run(async (ctx) =>
      ctx.db.insert("invoices", {
        tenantId: refs.tenantId,
        invoiceNumber: "INV-3",
        fileName: "inv-3.pdf",
        contentType: "application/pdf",
        fileKey: "test/inv-3",
        contentSha256: "jkl",
        invoiceDate: Date.UTC(2026, 9, 20),
        searchText: "inv-3",
        createdAt: Date.now(),
      }),
    );
    await admin.mutation(api.stock.move, {
      stockItemId: refs.itemId,
      movementType: "receipt",
      quantity: 2,
      toLocationId: refs.hq._id,
      invoiceId: inv3,
    });
    at("2026-12-02T12:00:00Z");
    const { jobId } = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-11" });
    const { job, text } = await fileText(t, jobId);
    const { out } = sections(text);
    const receipt = out.received!.find((row) => row.date === "2026-11-10");
    expect(receipt).toMatchObject({ invoice: "INV-3", invoice_file: "" });
    expect(out.received_out!.find((row) => row.received_date === "2026-11-10")).toMatchObject({ invoice: "INV-3", invoice_file: "", out_quantity: "" });
    // INV-3 is dated in October and nothing it paid for went out in November.
    expect((job.invoiceFiles ?? []).map((row) => row.path)).not.toContain("invoices/2026-10-20_INV-3.pdf");
  });

  test("the download links each invoice file, for the person who ran it only", async () => {
    {
      const { t, admin } = await story();
      const { jobId } = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "xlsx", period: "2026-10" });
      await fileText(t, jobId);
      const links = await admin.query(api.dataExports.invoiceFiles, { jobId });
      expect(links.missing).toEqual([]);
      expect(links.files).toEqual([
        { path: "invoices/2026-10-02_INV-1.pdf", invoiceNumber: "INV-1", url: expect.stringMatching(/^https:\/\/files\.test\/files\/test\/inv-1\?exp=\d+&sig=/) },
      ]);
      // A deleted invoice is reported missing rather than failing the download.
      await t.run(async (ctx) => {
        const invoice = (await ctx.db.query("invoices").collect()).find((row) => row.invoiceNumber === "INV-1")!;
        await ctx.db.delete(invoice._id);
      });
      expect(await admin.query(api.dataExports.invoiceFiles, { jobId })).toEqual({ files: [], missing: ["invoices/2026-10-02_INV-1.pdf"] });
      // Not for anyone else.
      await expect(t.withIdentity({ subject: "ba-nobody" }).query(api.dataExports.invoiceFiles, { jobId })).rejects.toThrow();
    }
  });

  test("invoice paths in the download are readable and unique", () => {
    const used = new Set<string>();
    expect(monthEndInvoicePath({ invoiceNumber: "INV/1001", date: "2026-10-02", fileName: "Scan.PDF" }, used)).toBe(
      "invoices/2026-10-02_INV-1001.pdf",
    );
    expect(monthEndInvoicePath({ invoiceNumber: "INV/1001", date: "2026-10-02", fileName: "other.pdf" }, used)).toBe(
      "invoices/2026-10-02_INV-1001-2.pdf",
    );
    expect(monthEndInvoicePath({ date: "2026-10-05", fileName: "Dell order (copy).png" }, used)).toBe("invoices/2026-10-05_Dell-order-copy.png");
  });

  test("Excel has a summary and one sheet per section; PDF is printable", async () => {
    const { t, admin } = await story();
    const xlsx = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "xlsx", period: "2026-10" });
    const book = await fileText(t, xlsx.jobId);
    expect(Array.from(book.bytes.slice(0, 2))).toEqual([0x50, 0x4b]);
    for (let n = 1; n <= 8; n += 1) expect(book.text).toContain(`xl/worksheets/sheet${n}.xml`);
    expect(book.text).not.toContain("xl/worksheets/sheet9.xml");
    expect(book.text).toContain(`name="${MONTH_END_SECTIONS.received_out.title}"`);
    expect(book.text).toContain(`name="${MONTH_END_SECTIONS.sales.title}"`);
    expect(book.text).toContain(`name="${MONTH_END_SECTIONS.assets.title}"`);

    const pdf = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "pdf", period: "2026-10" });
    const doc = await fileText(t, pdf.jobId);
    expect(doc.text.startsWith("%PDF-1.4")).toBe(true);
    expect(doc.text).toContain("Month-end report - October 2026");
    expect(doc.text).toContain("Stock issued");
    expect(doc.job.fileName).toMatch(/\.pdf$/);
  });

  test("needs a started month, a supported format, and admin-level access", async () => {
    at("2026-11-10T12:00:00Z");
    const { t, admin } = await boot();
    await expect(admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv" })).rejects.toThrow(/Choose a month/);
    await expect(
      admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-12" }),
    ).rejects.toThrow(/started/);
    // The current month prints too, covering what is dated so far.
    await expect(admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-11" })).resolves.toBeTruthy();
    await expect(admin.mutation(api.dataExports.start, { kind: "assets", format: "pdf" })).rejects.toThrow(/cannot be exported/);

    await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: INVENTORY_GROUP, roleKey: "inventory" });
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-inventory",
      entraObjectId: INVENTORY_OID,
      entraTenantId: TENANT_A,
      displayName: "Ivy Inventory",
      groupIds: [INVENTORY_GROUP],
      source: "graph",
    });
    const inventory = t.withIdentity({ subject: "ba-inventory" });
    await expect(
      inventory.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-10" }),
    ).rejects.toThrow(/cannot export/);
  });

  test("a monthly schedule on the 1st reports on the month before", async () => {
    const { t, admin } = await story();
    const base = {
      name: "Month end",
      kind: "month_end" as const,
      format: "xlsx" as const,
      includeArchived: false,
      hourUtc: 6,
      emailOwner: false,
    };
    await expect(admin.mutation(api.reportSchedules.create, { ...base, frequency: "weekly", dayOfWeek: 1 })).rejects.toThrow(
      /runs monthly/,
    );
    const { scheduleId } = await admin.mutation(api.reportSchedules.create, { ...base, frequency: "monthly", dayOfMonth: 1 });
    const schedule = await t.run(async (ctx) => await ctx.db.get(scheduleId));
    expect(schedule!.nextRunAt).toBe(Date.UTC(2026, 11, 1, 6));

    at("2026-12-01T06:05:00Z");
    await t.mutation(internal.reportSchedules.runDue, {});
    const job = await t.run(async (ctx) => (await ctx.db.query("exportJobs").collect()).find((row) => row.scheduleId === scheduleId));
    expect(job).toMatchObject({ kind: "month_end", period: "2026-11", format: "xlsx" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const inbox = await t.run(async (ctx) => (await ctx.db.query("notifications").collect()).map((row) => row.body));
    expect(inbox.some((body) => body.startsWith("November 2026:"))).toBe(true);
  });
});
