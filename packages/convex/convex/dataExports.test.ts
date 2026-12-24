/// <reference types="vite/client" />
import {
  EXPORT_COLUMNS,
  EXPORT_MAX_ACTIVE,
  EXPORT_RETENTION_MS,
  csvCell,
  exportFileName,
  minorToAmount,
  neutralizeFormula,
  parseCsv,
  toCsv,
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
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const CLIENT_B = "33333333-3333-4333-8333-333333333333";
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INVENTORY_GROUP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const INVENTORY_OID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const OTHER_OID = "56565656-5656-4565-8565-565656565656";

const csv = (...lines: string[]) => `${lines.join("\r\n")}\r\n`;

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
  const laptops = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
  await admin.mutation(api.categories.createField, {
    categoryId: laptops.categoryId,
    key: "ram_gb",
    label: "RAM (GB)",
    fieldType: "number",
    required: false,
  });
  await admin.mutation(api.categories.create, { name: "Cables", kind: "stock" });
  const hq = await admin.mutation(api.locations.create, { name: "HQ", kind: "office", code: "HQ-1" });
  await admin.mutation(api.locations.create, { name: "Shelf A", kind: "shelf", parentId: hq.locationId });
  return { t, admin, other };
}

async function inventoryUser(t: Awaited<ReturnType<typeof boot>>["t"], admin: Awaited<ReturnType<typeof boot>>["admin"]) {
  await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: INVENTORY_GROUP, roleKey: "inventory" });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-inventory",
    entraObjectId: INVENTORY_OID,
    entraTenantId: TENANT_A,
    displayName: "Ivy Inventory",
    groupIds: [INVENTORY_GROUP],
    source: "graph",
  });
  return t.withIdentity({ subject: "ba-inventory" });
}

type Booted = Awaited<ReturnType<typeof boot>>;
let files: ReturnType<typeof useFakeFileWorker>;

/** Run the queued background work, then return the parsed file for the job. */
async function finished(t: Booted["t"], jobId: Id<"exportJobs">) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const job = await t.run(async (ctx) => await ctx.db.get(jobId));
  expect(job?.status).toBe("ready");
  const { bytes } = await files.read(job!.fileKey!);
  // UTF-8 byte order mark first, so Excel reads accents correctly.
  expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  expect(text.charCodeAt(0)).toBe(0xfeff);
  const parsed = parseCsv(text);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  const [header, ...rows] = parsed.records;
  return { job: job!, header: header!, rows, text };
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

describe("CSV writing", () => {
  test("cells that would run as a formula open as text", () => {
    expect(neutralizeFormula("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(neutralizeFormula("+1 555 0100")).toBe("'+1 555 0100");
    expect(neutralizeFormula("-cmd")).toBe("'-cmd");
    expect(neutralizeFormula("@SUM(1)")).toBe("'@SUM(1)");
    expect(neutralizeFormula("\t=1")).toBe("'\t=1");
    expect(neutralizeFormula("\r=1")).toBe("'\r=1");
    expect(neutralizeFormula("＝1+1")).toBe("'＝1+1");
    // Plain numbers and ordinary text stay as they are.
    expect(neutralizeFormula("-3")).toBe("-3");
    expect(neutralizeFormula("-12.50")).toBe("-12.50");
    expect(neutralizeFormula("Laptop = good")).toBe("Laptop = good");
    expect(neutralizeFormula("")).toBe("");
  });

  test("quotes fields that need it and round-trips through the import parser", () => {
    expect(csvCell('27" monitor, black')).toBe('"27"" monitor, black"');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell(" padded ")).toBe('" padded "');
    const text = toCsv(["a", "b"], [["x, y", "two\nlines"], ["=1+1", "-4"]]);
    expect(text.startsWith("﻿a,b\r\n")).toBe(true);
    expect(parseCsv(text)).toEqual({
      ok: true,
      records: [
        ["a", "b"],
        ["x, y", "two\nlines"],
        ["'=1+1", "-4"],
      ],
    });
  });

  test("file names name the company, module, and UTC time", () => {
    expect(exportFileName("northwind", "assets", Date.UTC(2026, 10, 8, 14, 32, 5))).toBe(
      "nidus-northwind-assets-2026-11-08-1432-utc.csv",
    );
    expect(minorToAmount(129900)).toBe("1299.00");
    expect(minorToAmount(5)).toBe("0.05");
  });
});

describe("export jobs", () => {
  test("assets export every column, custom fields, serials, and escapes formulas", async () => {
    const { t, admin } = await boot();
    await admin.mutation(api.imports.commitAssets, {
      csv: csv(
        "asset_tag,name,category,location,serial,additional_serials,purchase_date,purchase_cost,currency,notes,field:ram_gb",
        'LT-2,"=HYPERLINK(""http://evil"")",Laptops,HQ-1,SN-2,,,,,,',
        "LT-1,Laptop one,Laptops,/hq/shelf-a,SN-1,SN-1B; SN-1C,2026-01-15,1299.00,USD,@risky,16",
        "LT-3,Old laptop,Laptops,,,,,,,,",
      ),
    });
    await t.run(async (ctx) => {
      const old = (await ctx.db.query("assets").collect()).find((asset) => asset.assetTag === "LT-3")!;
      await ctx.db.patch(old._id, { isArchived: true });
    });

    const { jobId } = await admin.mutation(api.dataExports.start, { kind: "assets" });
    const queued = await admin.query(api.dataExports.listMine, {});
    expect(queued.jobs[0]).toMatchObject({ id: jobId, status: "queued", downloadUrl: null });

    const { header, rows, job } = await finished(t, jobId);
    expect(header).toEqual([...EXPORT_COLUMNS.assets, "field:ram_gb"]);
    expect(job.fileName).toMatch(/^nidus-[a-z0-9-]+-assets-\d{4}-\d{2}-\d{2}-\d{4}-utc\.csv$/);
    expect(job.rowCount).toBe(2);
    // Sorted by tag; the archived asset is left out.
    expect(rows.map((row) => row[0])).toEqual(["LT-1", "LT-2"]);
    const byColumn = (row: string[]) => Object.fromEntries(header.map((name, index) => [name, row[index]]));
    expect(byColumn(rows[0]!)).toMatchObject({
      name: "Laptop one",
      category: "Laptops",
      status: "in_stock",
      location: "/hq/shelf-a",
      serial: "SN-1",
      additional_serials: "SN-1B; SN-1C",
      purchase_date: "2026-01-15",
      purchase_cost: "1299.00",
      currency: "USD",
      notes: "'@risky",
      archived: "no",
      "field:ram_gb": "16",
    });
    expect(byColumn(rows[1]!)).toMatchObject({ name: `'=HYPERLINK("http://evil")`, location: "HQ-1" });

    const ready = await admin.query(api.dataExports.listMine, {});
    expect(ready.jobs[0]).toMatchObject({ status: "ready", rowCount: 2, truncated: false });
    // A signed, expiring R2 link that downloads under the job's file name; nothing in Convex storage.
    expect(ready.jobs[0]?.downloadUrl).toMatch(/^https:\/\/files\.test\/files\/t\/[a-z0-9]+\/export\/[\w-]+\?exp=\d+&name=nidus-[\w.-]+&sig=/);
    expect(await t.run(async (ctx) => (await ctx.db.system.query("_storage").collect()).length)).toBe(0);

    const audits = await t.run(async (ctx) =>
      (await ctx.db.query("auditEvents").collect()).filter((event) => event.action === "export.requested"),
    );
    expect(audits).toHaveLength(1);
  });

  test("filters: include archived and asset status", async () => {
    const { t, admin } = await boot();
    await admin.mutation(api.imports.commitAssets, {
      csv: csv("asset_tag,name,category,status", "A-1,One,Laptops,in_repair", "A-2,Two,Laptops,in_stock", "A-3,Three,Laptops,in_repair"),
    });
    await t.run(async (ctx) => {
      const three = (await ctx.db.query("assets").collect()).find((asset) => asset.assetTag === "A-3")!;
      await ctx.db.patch(three._id, { isArchived: true });
    });
    const repair = await admin.mutation(api.dataExports.start, { kind: "assets", assetStatus: "in_repair" });
    expect((await finished(t, repair.jobId)).rows.map((row) => row[0])).toEqual(["A-1"]);
    const all = await admin.mutation(api.dataExports.start, { kind: "assets", includeArchived: true, assetStatus: "in_repair" });
    expect((await finished(t, all.jobId)).rows.map((row) => row[0])).toEqual(["A-1", "A-3"]);
  });

  test("stock exports one row per SKU and location", async () => {
    const { t, admin } = await boot();
    await admin.mutation(api.imports.commitStock, {
      csv: csv(
        "sku,name,unit,category,reorder_point,location,quantity",
        "USB-C,USB-C cable,each,Cables,5,HQ-1,12",
        "USB-C,,,,,/hq/shelf-a,3",
        "HDMI,HDMI cable,each,Cables,,,",
      ),
    });
    const { jobId } = await admin.mutation(api.dataExports.start, { kind: "stock" });
    const { header, rows } = await finished(t, jobId);
    expect(header).toEqual([...EXPORT_COLUMNS.stock]);
    // reorder_point is the item's own value; blank follows the company default.
    expect(rows.map((row) => [row[0], row[5], row[6], row[7]])).toEqual([
      ["HDMI", "", "", ""],
      ["USB-C", "5", "/hq/shelf-a", "3"],
      ["USB-C", "5", "HQ-1", "12"],
    ]);
  });

  test("tickets, locations, and categories", async () => {
    const { t, admin } = await boot();
    await admin.mutation(api.imports.commitAssets, { csv: csv("asset_tag,name,category", "LT-9,Nine,Laptops") });
    await t.run(async (ctx) => {
      const asset = (await ctx.db.query("assets").collect())[0]!;
      const ticketId = await ctx.db.insert("tickets", {
        tenantId: asset.tenantId,
        freshdeskTicketId: "4021",
        subject: "-Screen flickers",
        status: "open",
        openedAt: Date.UTC(2026, 10, 1, 9, 0, 0),
        requesterEmail: "sam@example.com",
        origin: "webhook_new",
        classification: "hardware",
        assetTagsSeen: ["LT-9"],
      });
      await ctx.db.insert("ticketAssetLinks", {
        tenantId: asset.tenantId,
        ticketId,
        assetId: asset._id,
        linkSource: "asset_tag",
        openedAt: Date.UTC(2026, 10, 1, 9, 0, 0),
        qualifying: true,
        linkedAt: Date.UTC(2026, 10, 1, 9, 0, 0),
      });
    });
    const tickets = await finished(t, (await admin.mutation(api.dataExports.start, { kind: "tickets" })).jobId);
    expect(tickets.rows).toEqual([
      ["4021", "'-Screen flickers", "open", "hardware", "2026-11-01T09:00:00Z", "sam@example.com", "webhook_new", "LT-9", "", "Freshdesk"],
    ]);

    const locations = await finished(t, (await admin.mutation(api.dataExports.start, { kind: "locations" })).jobId);
    expect(locations.rows.map((row) => [row[0], row[1], row[3], row[4]])).toEqual([
      ["HQ", "HQ-1", "/hq", ""],
      ["Shelf A", "", "/hq/shelf-a", "HQ-1"],
    ]);

    const categories = await finished(t, (await admin.mutation(api.dataExports.start, { kind: "categories" })).jobId);
    expect(categories.rows.map((row) => [row[0], row[2], row[4]])).toEqual([
      ["Laptops", "asset", "ram_gb"],
      ["Cables", "stock", ""],
    ]);
  });

  test("permissions mirror the module and each company sees only its own rows", async () => {
    const { t, admin, other } = await boot();
    await admin.mutation(api.imports.commitAssets, { csv: csv("asset_tag,name,category", "LT-1,One,Laptops") });
    const inventory = await inventoryUser(t, admin);
    // The inventory role views assets and stock but not support tickets.
    await expect(inventory.mutation(api.dataExports.start, { kind: "tickets" })).rejects.toThrow(/cannot export/);
    const own = await inventory.mutation(api.dataExports.start, { kind: "assets" });
    expect((await finished(t, own.jobId)).rows).toHaveLength(1);

    // Another company has no assets of its own and cannot see this one's jobs.
    const otherAccess = await other.query(api.authz.getMyAccess, {});
    if (otherAccess?.permissions.includes("assets.read")) {
      const foreign = await other.mutation(api.dataExports.start, { kind: "assets" });
      expect((await finished(t, foreign.jobId)).rows).toHaveLength(0);
      expect((await other.query(api.dataExports.listMine, {})).jobs.map((job) => job.id)).toEqual([foreign.jobId]);
    } else {
      await expect(other.mutation(api.dataExports.start, { kind: "assets" })).rejects.toThrow();
    }
    // Jobs are per person.
    expect((await admin.query(api.dataExports.listMine, {})).jobs).toHaveLength(0);
  });

  test("a person may have only a few exports running", async () => {
    const { admin } = await boot();
    for (let index = 0; index < EXPORT_MAX_ACTIVE; index += 1) {
      await admin.mutation(api.dataExports.start, { kind: "locations" });
    }
    await expect(admin.mutation(api.dataExports.start, { kind: "locations" })).rejects.toThrow(/already have/);
  });

  test("stock export uses field: for category fields, record_field: for record fields, and formats booleans as yes/no", async () => {
    const { t, admin } = await boot();
    const cables = (await admin.query(api.categories.list, {})).categories.find((c) => c.name === "Cables")!;
    await admin.mutation(api.categories.createField, {
      categoryId: cables.id,
      key: "shielded",
      label: "Shielded",
      fieldType: "boolean",
      required: false,
    });
    await admin.mutation(api.recordFields.define, {
      kind: "stockItems",
      key: "hazmat",
      label: "Hazmat",
      fieldType: "boolean",
      required: false,
      allowedValues: [],
    });
    const { stockItemId } = await admin.mutation(api.stock.create, {
      sku: "CBL-1",
      name: "Patch cable",
      categoryId: cables.id,
      customFields: [{ key: "shielded", valueJson: "true" }],
    });
    await admin.mutation(api.recordFields.save, {
      kind: "stockItems",
      rows: [{ id: stockItemId, values: [{ key: "hazmat", valueJson: "false" }] }],
    });
    const { header, rows } = await finished(t, (await admin.mutation(api.dataExports.start, { kind: "stock" })).jobId);
    expect(header).toEqual([...EXPORT_COLUMNS.stock, "field:shielded", "record_field:hazmat"]);
    const row = Object.fromEntries(header.map((name, index) => [name, rows[0]![index]]));
    expect(row["field:shielded"]).toBe("yes");
    expect(row["record_field:hazmat"]).toBe("no");
  });

  test("expired files and jobs are deleted", async () => {
    const { t, admin } = await boot();
    const { jobId } = await admin.mutation(api.dataExports.start, { kind: "categories" });
    const { job } = await finished(t, jobId);
    vi.setSystemTime(Date.now() + EXPORT_RETENTION_MS + 1);
    expect((await admin.query(api.dataExports.listMine, {})).jobs).toHaveLength(0);
    await t.mutation(internal.dataExports.pruneExpired, {});
    expect(await t.run(async (ctx) => await ctx.db.get(jobId))).toBeNull();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(files.objects.has(job.fileKey!)).toBe(false);
  });
});

test("a hardware refresh schedule generates the same device, cost and annual budget as the forecast", async () => {
  const { t, admin } = await boot();
  const { categoryId } = await admin.mutation(api.categories.create, { name: "Phones", kind: "asset" });
  await admin.mutation(api.fiscal.setRefreshPolicy, { categoryId, policy: { schedule: { basis: "purchase", months: 48 } } });
  await admin.mutation(api.assets.create, {
    categoryId, assetTag: "PH-1", name: "Phone", status: "in_stock", condition: "good",
    serials: [], customFields: [], purchaseDate: Date.UTC(2024, 3, 1),
    costCenter: "Sales", purchaseCostMinor: 59999, purchaseCurrency: "USD",
  });
  await admin.mutation(api.fiscal.setBudget, { fiscalYear: 2028, costCenter: "Sales", currency: "USD", amountMinor: 70000 });
  const { scheduleId } = await admin.mutation(api.reportSchedules.create, {
    kind: "hardware_refresh", format: "csv", name: "Refresh", includeArchived: true,
    frequency: "monthly", dayOfMonth: 1, hourUtc: 6, emailOwner: false,
  });
  const { jobId } = await admin.mutation(api.reportSchedules.runNow, { scheduleId });
  const { header, rows, job } = await finished(t, jobId);
  expect(job).toMatchObject({ includeArchived: false, scheduleId, rowCount: 1 });
  expect(header).toEqual(EXPORT_COLUMNS.hardware_refresh);
  expect(rows[0]).toEqual(["2028", "Q2", "Sales", "USD", "599.99", "700.00", "2028-04-01", "PH-1", "Phone", "Phones", "purchase", "48", "purchase"]);

  const excel = await admin.mutation(api.dataExports.start, { kind: "hardware_refresh", format: "xlsx" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const workbook = await t.run((ctx) => ctx.db.get(excel.jobId));
  expect(workbook).toMatchObject({ status: "ready", format: "xlsx", rowCount: 1 });
  const { bytes } = await files.read(workbook!.fileKey!);
  // The XLSX writer stores its worksheet XML uncompressed.
  const xml = new TextDecoder().decode(bytes);
  expect(xml).toContain('<c r="E2"><v>599.99</v></c>');
  expect(xml).toContain('<c r="F2"><v>700</v></c>');
});
