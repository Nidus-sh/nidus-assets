/**
 * Export center (issue #63). `start` checks the module permission and queues a
 * job. A background action reads the module one page at a time (each page is
 * its own query, so a large company never hits one query's read limit or a
 * Worker request timeout), writes one file to R2 (`lib/files.ts`, encrypted
 * by the Worker, never Convex storage), and marks the job
 * ready. The page lists the person's recent jobs with a download link while
 * they still hold the permission. Files are deleted after EXPORT_RETENTION_MS.
 *
 * Pages are read one after another, so a file is not a single snapshot: a row
 * changed while the export runs can appear as it was before or after.
 */

import { exportFieldEntries } from "./recordFields";
import {
  RECORD_FIELD_COLUMN_PREFIX,
  DEPRECIATION_METHOD_LABELS,
  canExport,
  computeMonthlyDepreciationMinor,
  customFieldCell,
  isOwnedAsset,
  EXPORT_COLUMNS,
  EXPORT_KIND_LABELS,
  EXPORT_NUMERIC_COLUMNS,
  toXlsx,
  XLSX_CONTENT_TYPE,
  type ExportFormat,
  EXPORT_MAX_ACTIVE,
  EXPORT_MAX_ROWS,
  EXPORT_PAGE_SIZE,
  EXPORT_RETENTION_MS,
  EXPORT_STALE_MS,
  exportFileName,
  exportFormatsFor,
  exportHasArchived,
  exportUsesPeriod,
  exportIsPersonal,
  exportPeriodOptional,
  EXPORT_FEATURES,
  periodDays,
  effectiveTimeZone,
  monthPeriodError,
  monthPeriodLabel,
  exportTimestamp,
  isoDate,
  minorToAmount,
  normalizeTicketingProvider,
  receiptReference,
  TICKETING_PROVIDER_LABELS,
  toCsv,
  WIPE_METHOD_LABELS,
  type ExportKind,
} from "@itam/shared";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { costCenterResolver, depreciationPolicyLookup, refreshPage } from "./lib/fiscal";
import { requireActor } from "./lib/access";
import { assertUnscoped, denialFor, loadLocationScope } from "./lib/locationScope";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { scheduledJobDone } from "./lib/reportSchedules";
import { deleteStoredFile, downloadFileUrl, storedFileUrl, storeGeneratedFile } from "./lib/files";
import { hasFeature, loadModules } from "./lib/features";
import { buildMonthEnd } from "./monthEndReport";
import { buildPersonalReport } from "./personalReports";
import { assetStatus, exportFormat, exportKind } from "./validators";

const CUSTOM_PREFIX = "field:";

type PageRow = { cells: string[]; custom: Array<{ key: string; value: string }>; sort: string };
type Page = { rows: PageRow[]; isDone: boolean; continueCursor: string };

export const start = mutation({
  args: {
    kind: exportKind,
    includeArchived: v.optional(v.boolean()),
    assetStatus: v.optional(assetStatus),
    format: v.optional(exportFormat),
    /** `YYYY-MM`, required for the month-end report (#72). */
    period: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    const modules = await loadModules(ctx, access.company._id);
    const feature = EXPORT_FEATURES[args.kind];
    if (!hasFeature(modules, "exports") || (feature && !hasFeature(modules, feature))) {
      throw itamError("FORBIDDEN", hasFeature(modules, "exports") ? `${EXPORT_KIND_LABELS[args.kind]} is turned off for this company.` : "Exports are turned off for this company.");
    }
    if (!canExport(args.kind, access.permissions)) {
      throw itamError("FORBIDDEN", "You cannot export this module.");
    }
    // A report on the person's own trips or time is not company-wide, so location scope does not limit it.
    if (!exportIsPersonal(args.kind)) {
      assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "export.requested"), "An export");
    }
    const queued = await queueExport(ctx, {
      company: access.company,
      userId: access.user._id,
      kind: args.kind,
      format: args.format ?? "csv",
      includeArchived: args.includeArchived === true,
      assetStatus: args.assetStatus,
      period: args.period,
    });
    if (!queued.ok) {
      throw itamError("BAD_REQUEST", queued.message);
    }
    return { jobId: queued.jobId };
  },
});

/**
 * Queues one export for a person and audits it. The caller has already
 * checked that the person may export the module. Shared by the export page
 * and scheduled reports (#71).
 */
export async function queueExport(
  ctx: MutationCtx,
  args: {
    company: Doc<"tenants">;
    userId: Id<"users">;
    kind: ExportKind;
    format: ExportFormat;
    includeArchived: boolean;
    assetStatus?: Doc<"exportJobs">["assetStatus"];
    scheduleId?: Id<"reportSchedules">;
    /** Month for a month-end report, `YYYY-MM`. */
    period?: string;
  },
): Promise<{ ok: true; jobId: Id<"exportJobs"> } | { ok: false; message: string }> {
  const now = Date.now();
  if (!exportFormatsFor(args.kind).includes(args.format)) {
    return { ok: false, message: `${EXPORT_KIND_LABELS[args.kind]} cannot be exported as ${args.format.toUpperCase()}.` };
  }
  const modules = await loadModules(ctx, args.company._id);
  if (!hasFeature(modules, "exports")) {
    return { ok: false, message: "Exports are turned off for this company." };
  }
  const feature = EXPORT_FEATURES[args.kind];
  if (feature && !hasFeature(modules, feature)) {
    return { ok: false, message: `${EXPORT_KIND_LABELS[args.kind]} is turned off for this company.` };
  }
  const period = exportUsesPeriod(args.kind) || exportPeriodOptional(args.kind) ? args.period || undefined : undefined;
  const timeZone = effectiveTimeZone(args.company.timeZone);
  if (exportUsesPeriod(args.kind)) {
    const error = period === undefined ? "Choose a month." : monthPeriodError(period, now, timeZone);
    if (error) return { ok: false, message: error };
  }
  if (exportPeriodOptional(args.kind) && period !== undefined && !periodDays(period)) {
    return { ok: false, message: "Choose a month." };
  }
  const recent = await ctx.db
    .query("exportJobs")
    .withIndex("by_company_user_created", (q) => q.eq("tenantId", args.company._id).eq("requestedByUserId", args.userId))
    .order("desc")
    .take(20);
  const active = recent.filter(
    (job) => (job.status === "queued" || job.status === "running") && now - job.createdAt < EXPORT_STALE_MS,
  );
  if (active.length >= EXPORT_MAX_ACTIVE) {
    return { ok: false, message: `You already have ${active.length} exports running. Wait for one to finish.` };
  }
  const includeArchived = exportHasArchived(args.kind) && args.includeArchived;
  const status = args.kind === "assets" ? args.assetStatus : undefined;
  const jobId = await ctx.db.insert("exportJobs", {
    tenantId: args.company._id,
    requestedByUserId: args.userId,
    kind: args.kind,
    includeArchived,
    ...(status ? { assetStatus: status } : {}),
    format: args.format,
    ...(args.scheduleId ? { scheduleId: args.scheduleId } : {}),
    ...(period ? { period, timeZone } : {}),
    status: "queued",
    fileName: exportFileName(args.company.slug, args.kind, now, args.format, period),
    createdAt: now,
    expiresAt: now + EXPORT_RETENTION_MS,
  });
  await ctx.scheduler.runAfter(0, internal.dataExports.build, { jobId });
  await writeAudit(ctx, {
    tenantId: args.company._id,
    actorUserId: args.userId,
    action: "export.requested",
    entityTable: "exportJobs",
    entityId: jobId,
    metadataJson: JSON.stringify({
      kind: args.kind,
      format: args.format,
      includeArchived,
      ...(status ? { assetStatus: status } : {}),
      ...(args.scheduleId ? { scheduleId: args.scheduleId } : {}),
      ...(period ? { period, timeZone } : {}),
    }),
  });
  return { ok: true, jobId };
}

/**
 * A signed, expiring R2 link that downloads under the job's file name. Jobs
 * finished before exports moved to R2 keep their Convex storage link until
 * they expire (EXPORT_RETENTION_MS).
 */
async function exportDownloadUrl(ctx: QueryCtx, job: Doc<"exportJobs">) {
  if (job.fileKey) return await downloadFileUrl(job.fileKey, job.fileName);
  return job.storageId ? await ctx.storage.getUrl(job.storageId) : null;
}

/** The signed-in person's recent exports, newest first. */
export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireActor(ctx);
    const modules = await loadModules(ctx, access.company._id);
    const unscoped = (await loadLocationScope(ctx, access)).all;
    const now = Date.now();
    const rows = await ctx.db
      .query("exportJobs")
      .withIndex("by_company_user_created", (q) =>
        q.eq("tenantId", access.company._id).eq("requestedByUserId", access.user._id),
      )
      .order("desc")
      .take(20);
    const jobs = [];
    for (const job of rows) {
      if (job.expiresAt <= now) {
        continue;
      }
      const stale = (job.status === "queued" || job.status === "running") && now - job.createdAt >= EXPORT_STALE_MS;
      const feature = EXPORT_FEATURES[job.kind];
      // Same rules as requesting one: exports on, the module on, and (unless personal) every location (#66).
      const allowed =
        canExport(job.kind, access.permissions) &&
        hasFeature(modules, "exports") &&
        (!feature || hasFeature(modules, feature)) &&
        (unscoped || exportIsPersonal(job.kind));
      jobs.push({
        id: job._id,
        kind: job.kind,
        includeArchived: job.includeArchived,
        assetStatus: job.assetStatus ?? null,
        format: job.format ?? ("csv" as const),
        period: job.period ?? null,
        invoiceCount: job.invoiceFiles?.length ?? 0,
        periodLabel: job.period ? monthPeriodLabel(job.period) : null,
        scheduled: job.scheduleId !== undefined,
        status: stale ? ("failed" as const) : job.status,
        error: stale ? "The export stopped before it finished. Start it again." : (job.error ?? null),
        fileName: job.fileName,
        rowCount: job.rowCount ?? null,
        byteSize: job.byteSize ?? null,
        truncated: job.truncated === true,
        createdAt: job.createdAt,
        finishedAt: job.finishedAt ?? null,
        expiresAt: job.expiresAt,
        allowed,
        // The link is handed out only while the person can still view the module.
        downloadUrl: job.status === "ready" && allowed ? await exportDownloadUrl(ctx, job) : null,
      });
    }
    return { jobs };
  },
});

/**
 * Signed links to the invoice files of one of the person's finished month-end
 * reports, and where each goes in the download. Only while they can still run
 * the report. The browser fetches each file and packs it with the report, so
 * invoice files are never copied into Convex storage.
 */
export const invoiceFiles = query({
  args: { jobId: v.id("exportJobs") },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    const job = await ctx.db.get(args.jobId);
    if (
      !job ||
      job.tenantId !== access.company._id ||
      job.requestedByUserId !== access.user._id ||
      job.kind !== "month_end" ||
      job.status !== "ready" ||
      job.expiresAt <= Date.now()
    ) {
      throw itamError("NOT_FOUND", "That report was not found.");
    }
    if (!canExport(job.kind, access.permissions)) {
      throw itamError("FORBIDDEN", "You cannot export this module.");
    }
    const modules = await loadModules(ctx, access.company._id);
    const feature = EXPORT_FEATURES[job.kind];
    if (!hasFeature(modules, "exports") || (feature && !hasFeature(modules, feature))) {
      throw itamError("FORBIDDEN", "Exports are turned off for this company.");
    }
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "export.downloaded"), "An export");
    const files: Array<{ path: string; url: string; invoiceNumber: string | null }> = [];
    const missing: string[] = [];
    for (const entry of job.invoiceFiles ?? []) {
      const invoice = await ctx.db.get(entry.invoiceId);
      const url = invoice && invoice.tenantId === job.tenantId ? await storedFileUrl(ctx, invoice) : null;
      if (invoice && url) {
        files.push({ path: entry.path, url, invoiceNumber: invoice.invoiceNumber ?? null });
      } else {
        missing.push(entry.path);
      }
    }
    return { files, missing };
  },
});

export const build = internalAction({
  args: { jobId: v.id("exportJobs") },
  handler: async (ctx, args): Promise<null> => {
    const job: Doc<"exportJobs"> | null = await ctx.runMutation(internal.dataExports.markRunning, args);
    if (!job) {
      return null;
    }
    try {
      if (exportIsPersonal(job.kind)) {
        const companyName: string = await ctx.runQuery(internal.dataExports.companyName, { tenantId: job.tenantId });
        const built = await buildPersonalReport(ctx, job, companyName);
        const fileKey = await storeGeneratedFile(job.tenantId, "export", built.blob);
        await ctx.runMutation(internal.dataExports.finish, {
          jobId: args.jobId,
          fileKey,
          rowCount: built.rowCount,
          byteSize: built.blob.size,
          truncated: built.truncated,
        });
        return null;
      }
      if (job.kind === "month_end") {
        const companyName: string = await ctx.runQuery(internal.dataExports.companyName, { tenantId: job.tenantId });
        const built = await buildMonthEnd(ctx, job, companyName);
        const fileKey = await storeGeneratedFile(job.tenantId, "export", built.blob);
        await ctx.runMutation(internal.dataExports.finish, {
          jobId: args.jobId,
          fileKey,
          rowCount: built.rowCount,
          byteSize: built.blob.size,
          truncated: built.truncated,
          invoiceFiles: built.invoiceFiles,
        });
        return null;
      }
      const rows: PageRow[] = [];
      let cursor: string | null = null;
      let truncated = false;
      for (;;) {
        const page: Page = await ctx.runQuery(internal.dataExports.page, {
          jobId: args.jobId,
          paginationOpts: { numItems: EXPORT_PAGE_SIZE, cursor },
        });
        rows.push(...page.rows);
        if (rows.length > EXPORT_MAX_ROWS) {
          rows.length = EXPORT_MAX_ROWS;
          truncated = true;
          break;
        }
        if (page.isDone) {
          break;
        }
        cursor = page.continueCursor;
      }
      if (
        job.kind === "hardware_refresh" ||
        job.kind === "gl_depreciation" ||
        job.kind === "locations" ||
        job.kind === "categories" ||
        job.kind === "projects"
      ) {
        rows.sort((left, right) => left.sort.localeCompare(right.sort));
      }
      const customHeader = (key: string) => (key.startsWith(RECORD_FIELD_COLUMN_PREFIX) ? key : `${CUSTOM_PREFIX}${key}`);
      const customKeys = [...new Set(rows.flatMap((row) => row.custom.map((item) => item.key)))].sort((left, right) =>
        customHeader(left).localeCompare(customHeader(right)),
      );
      const headers = [...EXPORT_COLUMNS[job.kind], ...customKeys.map(customHeader)];
      const body = rows.map((row) => {
        const custom = new Map(row.custom.map((item) => [item.key, item.value]));
        return [...row.cells, ...customKeys.map((key) => custom.get(key) ?? "")];
      });
      const blob = exportBlob(job, headers, body);
      const fileKey = await storeGeneratedFile(job.tenantId, "export", blob);
      await ctx.runMutation(internal.dataExports.finish, {
        jobId: args.jobId,
        fileKey,
        rowCount: body.length,
        byteSize: blob.size,
        truncated,
      });
    } catch (error) {
      console.error("export failed", args.jobId, error);
      await ctx.runMutation(internal.dataExports.fail, {
        jobId: args.jobId,
        error: "The export failed. Try again; if it keeps failing, export with fewer rows.",
      });
    }
    return null;
  },
});

/** The finished file: CSV, or one XLSX sheet with number columns as numbers. */
export function exportBlob(
  job: Pick<Doc<"exportJobs">, "kind" | "format" | "createdAt">,
  headers: readonly string[],
  body: readonly (readonly string[])[],
) {
  if (job.format === "xlsx") {
    const numeric = new Set(EXPORT_NUMERIC_COLUMNS[job.kind].map((column) => headers.indexOf(column)).filter((i) => i >= 0));
    const bytes = toXlsx(
      { name: EXPORT_KIND_LABELS[job.kind], headers, rows: body, numericColumns: numeric },
      new Date(job.createdAt),
    );
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: XLSX_CONTENT_TYPE });
  }
  return new Blob([toCsv(headers, body)], { type: "text/csv;charset=utf-8" });
}

export const companyName = internalQuery({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args): Promise<string> => {
    const company = await ctx.db.get(args.tenantId);
    return company?.brandName || company?.name || "Company";
  },
});

export const markRunning = internalMutation({
  args: { jobId: v.id("exportJobs") },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job || job.status !== "queued") {
      return null;
    }
    await ctx.db.patch(job._id, { status: "running", startedAt: Date.now() });
    return job;
  },
});

export const finish = internalMutation({
  args: {
    jobId: v.id("exportJobs"),
    fileKey: v.string(),
    rowCount: v.number(),
    byteSize: v.number(),
    truncated: v.boolean(),
    invoiceFiles: v.optional(v.array(v.object({ invoiceId: v.id("invoices"), path: v.string() }))),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job) {
      await deleteStoredFile(ctx, { fileKey: args.fileKey });
      return;
    }
    await ctx.db.patch(job._id, {
      ...(args.invoiceFiles ? { invoiceFiles: args.invoiceFiles } : {}),
      status: "ready",
      fileKey: args.fileKey,
      rowCount: args.rowCount,
      byteSize: args.byteSize,
      truncated: args.truncated,
      finishedAt: Date.now(),
    });
    if (job.scheduleId) {
      await scheduledJobDone(ctx, { ...job, rowCount: args.rowCount, truncated: args.truncated }, null);
    }
  },
});

export const fail = internalMutation({
  args: { jobId: v.id("exportJobs"), error: v.string() },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (job) {
      await ctx.db.patch(job._id, { status: "failed", error: args.error, finishedAt: Date.now() });
      if (job.scheduleId) {
        await scheduledJobDone(ctx, job, args.error);
      }
    }
  },
});

/** Daily: delete expired jobs and their files. */
export const pruneExpired = internalMutation({
  args: {},
  handler: async (ctx) => {
    const expired = await ctx.db
      .query("exportJobs")
      .withIndex("by_expires", (q) => q.lt("expiresAt", Date.now()))
      .take(200);
    for (const job of expired) {
      await deleteStoredFile(ctx, job);
      await ctx.db.delete(job._id);
    }
    if (expired.length === 200) {
      await ctx.scheduler.runAfter(0, internal.dataExports.pruneExpired, {});
    }
    return { deleted: expired.length };
  },
});

/* ------------------------------------ pages ----------------------------------- */

export const page = internalQuery({
  args: { jobId: v.id("exportJobs"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args): Promise<Page> => {
    const job = await ctx.db.get(args.jobId);
    if (!job) {
      return { rows: [], isDone: true, continueCursor: "" };
    }
    const lookup = new Lookup(ctx, job.tenantId);
    return await PAGES[job.kind](ctx, job, args.paginationOpts, lookup);
  },
});

type PaginationOpts = { numItems: number; cursor: string | null };
type PageBuilder = (ctx: QueryCtx, job: Doc<"exportJobs">, opts: PaginationOpts, lookup: Lookup) => Promise<Page>;

/** Per-page cache for the names a row points at. Every hit is checked against the company. */
class Lookup {
  private readonly cache = new Map<string, unknown>();
  constructor(
    private readonly ctx: QueryCtx,
    private readonly tenantId: Id<"tenants">,
  ) {}

  private async get<T extends "categories" | "locations" | "users" | "assets" | "directoryPeople">(id: Id<T>) {
    if (!this.cache.has(id)) {
      const doc = await this.ctx.db.get(id);
      this.cache.set(id, doc && doc.tenantId === this.tenantId ? doc : null);
    }
    return this.cache.get(id) as Doc<T> | null;
  }

  async categoryName(id: Id<"categories"> | undefined) {
    return id ? ((await this.get(id))?.name ?? "") : "";
  }

  /** The code when there is one, otherwise the path: what the CSV import reads. */
  async locationRef(id: Id<"locations"> | undefined) {
    if (!id) {
      return "";
    }
    const location = await this.get(id);
    return location ? (location.code ?? location.path) : "";
  }

  async user(id: Id<"users"> | undefined) {
    return id ? await this.get(id) : null;
  }

  /** Account holder first, else the directory-only person (#65), else a location holder. */
  async holder(
    userId: Id<"users"> | undefined,
    personId: Id<"directoryPeople"> | undefined,
    locationId?: Id<"locations">,
  ) {
    const user = await this.user(userId);
    if (user) return { displayName: user.displayName, email: user.email ?? null };
    const person = personId ? await this.get(personId) : null;
    if (person) return { displayName: person.displayName, email: person.mail ?? person.userPrincipalName ?? null };
    const location = locationId ? await this.get(locationId) : null;
    return location ? { displayName: location.name, email: null } : null;
  }

  async assetTag(id: Id<"assets">) {
    return (await this.get(id))?.assetTag ?? null;
  }
}

const yesNo = (value: boolean) => (value ? "yes" : "no");
const day = (ms: number | undefined) => (ms === undefined ? "" : isoDate(ms));
const stamp = (ms: number | undefined) => (ms === undefined ? "" : exportTimestamp(ms));

const assetsPage: PageBuilder = async (ctx, job, opts, lookup) => {
  const result = await ctx.db
    .query("assets")
    .withIndex("by_company_and_tag", (q) => q.eq("tenantId", job.tenantId))
    .paginate(opts);
  const rows: PageRow[] = [];
  for (const asset of result.page) {
    if ((!job.includeArchived && asset.isArchived) || (job.assetStatus && asset.status !== job.assetStatus)) {
      continue;
    }
    const serials = await ctx.db
      .query("assetSerials")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(20);
    const own = serials.filter((serial) => serial.tenantId === job.tenantId);
    const primary = own.find((serial) => serial.isPrimary) ?? own[0];
    const others = own.filter((serial) => serial !== primary).map((serial) => serial.serialRaw);
    const assignee = await lookup.holder(asset.assigneeId, asset.assigneePersonId, asset.assigneeLocationId);
    rows.push({
      cells: [
        asset.assetTag,
        asset.name,
        await lookup.categoryName(asset.categoryId),
        asset.status,
        asset.condition,
        await lookup.locationRef(asset.locationId),
        asset.make ?? "",
        asset.model ?? "",
        primary?.serialRaw ?? "",
        others.join("; "),
        day(asset.purchaseDate),
        asset.purchaseCostMinor === undefined ? "" : minorToAmount(asset.purchaseCostMinor),
        asset.purchaseCurrency ?? "",
        asset.vendor ?? "",
        day(asset.warrantyExpiresAt),
        asset.ownership ?? "owned",
        asset.notes ?? "",
        assignee?.displayName ?? "",
        assignee?.email ?? "",
        yesNo(asset.isArchived),
        stamp(asset.createdAt),
        stamp(asset.updatedAt),
      ],
      custom: asset.customFields.map((field) => ({ key: field.key, value: customFieldCell(field.valueJson) })),
      sort: asset.assetTag,
    });
  }
  return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
};

const stockPage: PageBuilder = async (ctx, job, opts, lookup) => {
  const recordEntries = await exportFieldEntries(ctx, job.tenantId, "stockItems", RECORD_FIELD_COLUMN_PREFIX);
  const categoryKeys = new Map<Id<"categories">, Set<string>>();
  const result = await ctx.db
    .query("stockItems")
    .withIndex("by_company_and_sku", (q) => q.eq("tenantId", job.tenantId))
    .paginate(opts);
  const rows: PageRow[] = [];
  for (const item of result.page) {
    if (!job.includeArchived && item.isArchived) {
      continue;
    }
    const custom = recordEntries(item.recordFields);
    if (item.categoryId && item.customFields?.length) {
      let keys = categoryKeys.get(item.categoryId);
      if (!keys) {
        const categoryDoc = await ctx.db.get(item.categoryId);
        const specs =
          categoryDoc?.tenantId === job.tenantId && categoryDoc.kind === "stock" && !categoryDoc.isArchived
            ? await ctx.db
                .query("categoryFields")
                .withIndex("by_category", (q) => q.eq("categoryId", categoryDoc._id))
                .take(40)
            : [];
        keys = new Set(specs.filter((f) => !f.isArchived && f.tenantId === job.tenantId).map((f) => f.key));
        categoryKeys.set(item.categoryId, keys);
      }
      for (const field of item.customFields) {
        if (keys.has(field.key)) custom.push({ key: field.key, value: customFieldCell(field.valueJson) });
      }
    }
    const category = await lookup.categoryName(item.categoryId);
    const base = (location: string, quantity: string, updatedAt: number) => [
      item.sku,
      item.name,
      item.unit,
      item.description ?? "",
      category,
      // Blank means the item follows the company default, as on import.
      item.reorderPoint === undefined ? "" : String(item.reorderPoint),
      location,
      quantity,
      yesNo(item.isArchived),
      stamp(updatedAt),
    ];
    const balances = (
      await ctx.db
        .query("stockBalances")
        .withIndex("by_item", (q) => q.eq("stockItemId", item._id))
        .take(500)
    ).filter((balance) => balance.tenantId === job.tenantId);
    const lines = [];
    for (const balance of balances) {
      lines.push({ location: await lookup.locationRef(balance.locationId), balance });
    }
    lines.sort((left, right) => left.location.localeCompare(right.location));
    if (lines.length === 0) {
      rows.push({ cells: base("", "", item.updatedAt), custom, sort: item.sku });
    }
    for (const line of lines) {
      rows.push({
        cells: base(line.location, String(line.balance.quantity), Math.max(item.updatedAt, line.balance.updatedAt)),
        custom,
        sort: item.sku,
      });
    }
  }
  return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
};

const ticketsPage: PageBuilder = async (ctx, job, opts, lookup) => {
  const result = await ctx.db
    .query("tickets")
    .withIndex("by_company_and_opened", (q) => q.eq("tenantId", job.tenantId))
    .order("desc")
    .paginate(opts);
  const rows: PageRow[] = [];
  for (const ticket of result.page) {
    const links = await ctx.db
      .query("ticketAssetLinks")
      .withIndex("by_ticket", (q) => q.eq("ticketId", ticket._id))
      .take(50);
    const tags: string[] = [];
    for (const link of links) {
      const tag = link.tenantId === job.tenantId ? await lookup.assetTag(link.assetId) : null;
      if (tag && !tags.includes(tag)) {
        tags.push(tag);
      }
    }
    rows.push({
      cells: [
        ticket.freshdeskTicketId,
        ticket.subject,
        ticket.status,
        ticket.classification,
        stamp(ticket.openedAt),
        ticket.requesterEmail ?? "",
        ticket.origin,
        tags.sort().join("; "),
        ticket.url ?? "",
        TICKETING_PROVIDER_LABELS[normalizeTicketingProvider(ticket.provider)],
      ],
      custom: [],
      sort: "",
    });
  }
  return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
};

const locationsPage: PageBuilder = async (ctx, job, opts, lookup) => {
  const recordEntries = await exportFieldEntries(ctx, job.tenantId, "locations");
  const result = await ctx.db
    .query("locations")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", job.tenantId))
    .paginate(opts);
  const rows: PageRow[] = [];
  for (const location of result.page) {
    if (!job.includeArchived && location.isArchived) {
      continue;
    }
    const custom = recordEntries(location.recordFields);
    rows.push({
      cells: [
        location.name,
        location.code ?? "",
        location.kind,
        location.path,
        await lookup.locationRef(location.parentId),
        yesNo(location.isArchived),
        stamp(location.createdAt),
        stamp(location.updatedAt),
      ],
      custom,
      sort: location.path,
    });
  }
  return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
};

const categoriesPage: PageBuilder = async (ctx, job, opts) => {
  const recordEntries = await exportFieldEntries(ctx, job.tenantId, "categories");
  const result = await ctx.db
    .query("categories")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", job.tenantId))
    .paginate(opts);
  const rows: PageRow[] = [];
  for (const category of result.page) {
    if (!job.includeArchived && category.isArchived) {
      continue;
    }
    const fields = await ctx.db
      .query("categoryFields")
      .withIndex("by_category", (q) => q.eq("categoryId", category._id))
      .take(100);
    const keys = fields
      .filter((field) => field.tenantId === job.tenantId && !field.isArchived)
      .sort((left, right) => left.sortOrder - right.sortOrder)
      .map((field) => field.key);
    const custom = recordEntries(category.recordFields);
    rows.push({
      cells: [
        category.name,
        category.slug,
        category.kind,
        category.description ?? "",
        keys.join("; "),
        yesNo(category.isArchived),
        stamp(category.createdAt),
        stamp(category.updatedAt),
      ],
      custom,
      sort: `${category.kind}\u0000${category.name.toLowerCase()}`,
    });
  }
  return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
};

/** Day range for an export narrowed to one month (mileage, time); everything otherwise. */
function jobDays(job: Doc<"exportJobs">) {
  const range = job.period ? periodDays(job.period) : null;
  return range ?? { from: "0000-00-00", to: "9999-99-99" };
}

const mileagePage: PageBuilder = async (ctx, job, opts) => {
  const { from, to } = jobDays(job);
  const result = await ctx.db
    .query("mileageTrips")
    .withIndex("by_company_and_day", (q) => q.eq("tenantId", job.tenantId).gte("day", from).lte("day", to))
    .order("desc")
    .paginate(opts);
  const names = new Map<string, string>();
  const nameOf = async (id: Id<"projects"> | Id<"vehicles"> | Id<"locations"> | undefined) => {
    if (!id) return "";
    if (!names.has(id)) {
      const doc = await ctx.db.get(id);
      names.set(id, doc && doc.tenantId === job.tenantId ? doc.name : "");
    }
    return names.get(id) ?? "";
  };
  const stopNames = async (stops: Doc<"mileageTrips">["stops"]) => {
    const list: string[] = [];
    for (const stop of stops ?? []) list.push((await nameOf(stop.locationId)) || (stop.text ?? ""));
    return list;
  };
  const rows: PageRow[] = [];
  for (const trip of result.page) {
    rows.push({
      cells: [
        trip.day,
        trip.driverName,
        await nameOf(trip.projectId),
        await nameOf(trip.vehicleId),
        (await nameOf(trip.fromLocationId)) || (trip.fromText ?? ""),
        (await stopNames(trip.stops)).join(" → "),
        (await nameOf(trip.toLocationId)) || (trip.toText ?? ""),
        trip.purpose,
        yesNo(trip.roundTrip),
        trip.odometerStart === undefined ? "" : String(trip.odometerStart),
        trip.odometerEnd === undefined ? "" : String(trip.odometerEnd),
        String(trip.distance),
        trip.unit,
        trip.rateMinor === undefined ? "" : String(trip.rateMinor / 100),
        trip.currency ?? trip.expenseCurrency ?? "",
        trip.reimbursementMinor === undefined ? "" : minorToAmount(trip.reimbursementMinor),
        trip.expenseMinor === undefined ? "" : minorToAmount(trip.expenseMinor),
        trip.status,
        stamp(trip.submittedAt),
        stamp(trip.decidedAt),
        stamp(trip.paidAt),
        trip.notes ?? "",
      ],
      custom: [],
      sort: "",
    });
  }
  return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
};

const timePage: PageBuilder = async (ctx, job, opts) => {
  const { from, to } = jobDays(job);
  const result = await ctx.db
    .query("timeEntries")
    .withIndex("by_company_and_day", (q) => q.eq("tenantId", job.tenantId).gte("day", from).lte("day", to))
    .order("desc")
    .paginate(opts);
  const rows: PageRow[] = [];
  for (const entry of result.page) {
    const project = entry.projectId ? await ctx.db.get(entry.projectId) : null;
    const task = entry.taskId ? await ctx.db.get(entry.taskId) : null;
    rows.push({
      cells: [
        entry.day,
        entry.personName,
        project && project.tenantId === job.tenantId ? project.name : "",
        task && task.tenantId === job.tenantId ? task.title : "",
        (entry.minutes / 60).toFixed(2),
        String(entry.minutes),
        yesNo(entry.billable),
        entry.rateMinor === undefined ? "" : minorToAmount(entry.rateMinor),
        entry.currency ?? "",
        entry.costMinor === undefined ? "" : minorToAmount(entry.costMinor),
        entry.status,
        entry.notes ?? "",
      ],
      custom: [],
      sort: "",
    });
  }
  return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
};

const projectsPage: PageBuilder = async (ctx, job, opts, lookup) => {
  const result = await ctx.db
    .query("projects")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", job.tenantId))
    .paginate(opts);
  const rows: PageRow[] = [];
  for (const project of result.page) {
    if (!job.includeArchived && project.isArchived) continue;
    const owner = await lookup.user(project.ownerUserId);
    const locations: string[] = [];
    for (const id of project.locationIds) {
      const ref = await lookup.locationRef(id);
      if (ref) locations.push(ref);
    }
    const members: string[] = [];
    for (const member of project.members) {
      const holder = await lookup.holder(member.userId, member.personId);
      if (holder) members.push(holder.displayName);
    }
    const counts: Record<string, number> = { asset: 0, invoice: 0, ticket: 0 };
    for (const kind of ["asset", "invoice", "ticket"] as const) {
      counts[kind] = (
        await ctx.db
          .query("projectLinks")
          .withIndex("by_project_and_kind", (q) => q.eq("projectId", project._id).eq("kind", kind))
          .take(1000)
      ).length;
    }
    rows.push({
      cells: [
        project.name,
        project.code ?? "",
        project.status,
        owner?.displayName ?? "",
        project.startDay ?? "",
        project.dueDay ?? "",
        stamp(project.completedAt),
        project.costCenter ?? "",
        locations.join("; "),
        members.join("; "),
        project.budgetMinor === undefined ? "" : minorToAmount(project.budgetMinor),
        project.budgetCurrency ?? "",
        String(counts.asset),
        String(counts.invoice),
        String(counts.ticket),
        yesNo(project.isArchived),
        stamp(project.createdAt),
        stamp(project.updatedAt),
      ],
      custom: (project.extraFields ?? []).map((field) => ({ key: field.label, value: field.value })),
      sort: project.name.toLowerCase(),
    });
  }
  return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
};

const hardwareRefreshPage: PageBuilder = async (ctx, job, opts) => {
  const company = await ctx.db.get(job.tenantId);
  if (!company) throw itamError("NOT_FOUND", "Company was not found.");
  const { page, isDone, continueCursor } = await refreshPage(ctx, company, opts);
  const rows = page.map((row) => ({
    sort: `${row.fiscalYear ?? 9999}|${row.quarter}|${row.costCenter ?? ""}|${row.currency ?? ""}|${row.assetTag}`,
    custom: [],
    cells: [
      row.fiscalYear?.toString() ?? "", row.quarter ? `Q${row.quarter}` : "", row.costCenter ?? "",
      row.currency ?? "", row.estimateMinor === null ? "" : minorToAmount(row.estimateMinor),
      row.budgetMinor === null ? "" : minorToAmount(row.budgetMinor),
      row.due === null ? "" : isoDate(row.due), row.assetTag, row.name, row.category,
      row.basis, row.months?.toString() ?? "", row.priceSource,
    ],
  }));
  return { rows, isDone, continueCursor };
};

const assetSalesPage: PageBuilder = async (ctx, job, opts, lookup) => {
  const { from, to } = jobDays(job);
  const result = await ctx.db
    .query("assetDisposals")
    .withIndex("by_company_and_day", (q) => q.eq("tenantId", job.tenantId).gte("disposedDay", from).lte("disposedDay", to))
    .order("desc")
    .paginate(opts);
  const resolveCenter = await costCenterResolver(ctx, job.tenantId);
  const rows: PageRow[] = [];
  for (const disposal of result.page) {
    if (disposal.method !== "resold") continue;
    const asset = await ctx.db.get(disposal.assetId);
    if (!asset || asset.tenantId !== job.tenantId) continue;
    const serials = await ctx.db
      .query("assetSerials")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(10);
    const ownSerials = serials.filter((row) => row.tenantId === job.tenantId);
    const primary = ownSerials.find((row) => row.isPrimary) ?? ownSerials[0];
    const receipt = disposal.saleReceiptId ? await ctx.db.get(disposal.saleReceiptId) : null;
    const ownReceipt = receipt && receipt.tenantId === job.tenantId ? receipt : null;
    const recordedBy = await lookup.user(disposal.createdByUserId);
    rows.push({
      cells: [
        disposal.disposedDay,
        asset.assetTag,
        asset.name,
        await lookup.categoryName(asset.categoryId),
        primary?.serialRaw ?? "",
        disposal.buyerName ?? disposal.vendor ?? "",
        disposal.buyerEmail ?? "",
        disposal.buyerUserId || disposal.buyerPersonId ? "person" : "outside",
        (await resolveCenter(asset)) ?? "",
        asset.purchaseCostMinor === undefined ? "" : minorToAmount(asset.purchaseCostMinor),
        asset.purchaseCurrency ?? "",
        disposal.proceedsMinor === undefined ? "" : minorToAmount(disposal.proceedsMinor),
        disposal.currency ?? "",
        WIPE_METHOD_LABELS[disposal.wipeMethod],
        yesNo(Boolean(disposal.wipeConfirmedAt)),
        disposal.wipeCertificateRef ?? "",
        ownReceipt ? receiptReference(ownReceipt.contentHash) : "",
        ownReceipt ? ownReceipt.status : "",
        recordedBy?.displayName ?? "",
        disposal.notes ?? "",
      ],
      custom: [],
      sort: "",
    });
  }
  return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
};

const glDepreciationPage: PageBuilder = async (ctx, job, opts, lookup) => {
  const period = job.period;
  if (!period) return { rows: [], isDone: true, continueCursor: "" };
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return { rows: [], isDone: true, continueCursor: "" };
  const postingDate = isoDate(Date.UTC(Number(match[1]), Number(match[2]), 0));
  const [policyOf, resolveCenter] = await Promise.all([
    depreciationPolicyLookup(ctx, job.tenantId),
    costCenterResolver(ctx, job.tenantId),
  ]);
  const result = await ctx.db
    .query("assets")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", job.tenantId).eq("isArchived", false))
    .paginate(opts);
  const rows: PageRow[] = [];
  for (const asset of result.page) {
    if (!isOwnedAsset(asset.ownership)) continue;
    if (asset.purchaseDate === undefined || asset.purchaseCostMinor === undefined || !asset.purchaseCurrency) continue;
    const policy = policyOf(asset);
    const calc = computeMonthlyDepreciationMinor(asset.purchaseCostMinor, asset.purchaseDate, period, policy.months, {
      method: policy.method,
      salvagePct: policy.salvagePct,
    });
    if (!calc || calc.expenseMinor <= 0) continue;
    const costCenter = (await resolveCenter(asset)) ?? "";
    const category = await lookup.categoryName(asset.categoryId);
    rows.push({
      sort: `${costCenter.toLowerCase()}|${asset.purchaseCurrency.toUpperCase()}|${asset.assetTag}`,
      custom: [],
      cells: [
        postingDate,
        period,
        costCenter,
        category,
        asset.assetTag,
        asset.name,
        DEPRECIATION_METHOD_LABELS[policy.method],
        "6200 Depreciation Expense",
        "1590 Accumulated Depreciation",
        minorToAmount(calc.expenseMinor),
        minorToAmount(calc.accumulatedMinor),
        minorToAmount(calc.endingBookValueMinor),
        asset.purchaseCurrency.trim().toUpperCase(),
      ],
    });
  }
  return { rows, isDone: result.isDone, continueCursor: result.continueCursor };
};

const PAGES: Record<ExportKind, PageBuilder> = {
  hardware_refresh: hardwareRefreshPage,
  gl_depreciation: glDepreciationPage,
  asset_sales: assetSalesPage,
  assets: assetsPage,
  stock: stockPage,
  tickets: ticketsPage,
  locations: locationsPage,
  categories: categoriesPage,
  // Built by monthEndReport.ts; `build` never pages it here.
  month_end: async () => ({ rows: [], isDone: true, continueCursor: "" }),
  mileage: mileagePage,
  time_entries: timePage,
  projects: projectsPage,
  // Built by personalReports.ts; `build` never pages them here.
  mileage_report: async () => ({ rows: [], isDone: true, continueCursor: "" }),
  time_report: async () => ({ rows: [], isDone: true, continueCursor: "" }),
};
