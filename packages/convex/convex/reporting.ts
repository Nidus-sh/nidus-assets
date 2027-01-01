import {
  EXPORT_CAP,
  RECOVERY_RPO_HOURS,
  RECOVERY_RTO_HOURS,
  isDashboardCard,
  toExcelSpreadsheetMl,
  toPdfDocument,
  utcDateKey,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { requireActor, requirePermission } from "./lib/access";
import { assertUnscoped, denialFor, inScope, loadLocationScope } from "./lib/locationScope";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { buildDashboard, buildReport, type NormalizedFilters } from "./lib/reportBuild";
import { assetStatus, reportFamily } from "./validators";

const reportFilters = v.object({
  includeArchived: v.optional(v.boolean()),
  assetStatus: v.optional(assetStatus),
  warrantyWithinDays: v.optional(v.number()),
  locationId: v.optional(v.id("locations")),
});

function normalizeFilters(filters: {
  includeArchived?: boolean;
  assetStatus?: NormalizedFilters["assetStatus"];
  warrantyWithinDays?: number;
  locationId?: Id<"locations">;
}): NormalizedFilters {
  if (
    filters.warrantyWithinDays !== undefined &&
    (!Number.isInteger(filters.warrantyWithinDays) ||
      filters.warrantyWithinDays < 1 ||
      filters.warrantyWithinDays > 3650)
  ) {
    throw itamError("BAD_REQUEST", "Warranty window must be a whole number of days from 1 to 3650.");
  }
  return {
    includeArchived: filters.includeArchived ?? false,
    ...(filters.assetStatus ? { assetStatus: filters.assetStatus } : {}),
    ...(filters.warrantyWithinDays !== undefined ? { warrantyWithinDays: filters.warrantyWithinDays } : {}),
    ...(filters.locationId ? { locationId: filters.locationId } : {}),
  };
}

function storedFilters(raw: string): NormalizedFilters {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw itamError("BAD_REQUEST", "Saved filters could not be read.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw itamError("BAD_REQUEST", "Saved filters could not be read.");
  }
  const record = parsed as Record<string, unknown>;
  const assetStatusValue = typeof record.assetStatus === "string" ? record.assetStatus : undefined;
  if (assetStatusValue && !["in_stock", "assigned", "in_repair", "retired", "lost", "pending"].includes(assetStatusValue)) {
    throw itamError("BAD_REQUEST", "Saved filters could not be read.");
  }
  return normalizeFilters({
    includeArchived: record.includeArchived === true,
    ...(assetStatusValue ? { assetStatus: assetStatusValue as NormalizedFilters["assetStatus"] } : {}),
    ...(typeof record.warrantyWithinDays === "number" ? { warrantyWithinDays: record.warrantyWithinDays } : {}),
    ...(typeof record.locationId === "string" ? { locationId: record.locationId as Id<"locations"> } : {}),
  });
}

export const dashboard = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireActor(ctx);
    const scope = await loadLocationScope(ctx, access);
    const layout = await ctx.db
      .query("dashboardLayouts")
      .withIndex("by_company_and_user", (q) =>
        q.eq("tenantId", access.company._id).eq("userId", access.user._id),
      )
      .unique();
    return await buildDashboard(ctx, {
      tenantId: access.company._id,
      userId: access.user._id,
      permissions: access.permissions,
      hidden: layout?.hiddenCardKeys ?? [],
      now: Date.now(),
      ...(scope.all
        ? {}
        : {
            assetFilter: (asset: Doc<"assets">) => inScope(scope, asset.locationId),
            locationFilter: (locationId: Id<"locations"> | undefined | null) => inScope(scope, locationId),
          }),
    });
  },
});

export const setDashboardLayout = mutation({
  args: { hiddenCardKeys: v.array(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    const hidden: string[] = [];
    for (const key of args.hiddenCardKeys) {
      if (!isDashboardCard(key)) {
        throw itamError("BAD_REQUEST", "Unknown dashboard card.");
      }
      if (!hidden.includes(key)) {
        hidden.push(key);
      }
    }
    const now = Date.now();
    const existing = await ctx.db
      .query("dashboardLayouts")
      .withIndex("by_company_and_user", (q) =>
        q.eq("tenantId", access.company._id).eq("userId", access.user._id),
      )
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { hiddenCardKeys: hidden, updatedAt: now });
    } else {
      await ctx.db.insert("dashboardLayouts", {
        tenantId: access.company._id,
        userId: access.user._id,
        hiddenCardKeys: hidden,
        updatedAt: now,
      });
    }
    return { hiddenCardKeys: hidden };
  },
});

export const run = query({
  args: { family: reportFamily, filters: reportFilters },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "reports.read");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "report.run"), "A report");
    const report = await buildReport(
      ctx,
      access.company._id,
      args.family,
      normalizeFilters(args.filters),
      Date.now(),
    );
    return {
      ...report,
      rows: report.rows.slice(0, 50),
      capped: report.capped || report.rows.length > 50,
    };
  },
});

export const exportDocument = query({
  args: {
    family: reportFamily,
    filters: reportFilters,
    format: v.union(v.literal("excel"), v.literal("pdf")),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "reports.read");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "report.run"), "A report");
    const report = await buildReport(
      ctx,
      access.company._id,
      args.family,
      normalizeFilters(args.filters),
      Date.now(),
    );
    const rows = report.rows.slice(0, EXPORT_CAP);
    const table = {
      title: report.title,
      headers: report.headers,
      rows,
      preamble: report.capped ? [...report.summary, "Export is capped."] : report.summary,
    };
    const body = args.format === "excel" ? toExcelSpreadsheetMl(table) : toPdfDocument(table);
    const date = utcDateKey(Date.now());
    return {
      filename: `itam-${args.family}-${date}.${args.format === "excel" ? "xls" : "pdf"}`,
      contentType: args.format === "excel" ? "application/vnd.ms-excel" : "application/pdf",
      body,
      capped: report.capped,
    };
  },
});

export const listSaved = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "reports.read");
    const rows = await ctx.db
      .query("savedReports")
      .withIndex("by_company_and_owner", (q) =>
        q.eq("tenantId", access.company._id).eq("ownerUserId", access.user._id),
      )
      .take(50);
    return {
      saved: rows
        .filter((row) => row.tenantId === access.company._id && row.ownerUserId === access.user._id)
        .map((row) => ({
          id: row._id,
          name: row.name,
          family: row.family,
          filters: storedFilters(row.filtersJson),
          updatedAt: row.updatedAt,
        })),
    };
  },
});

export const save = mutation({
  args: {
    savedId: v.optional(v.id("savedReports")),
    name: v.string(),
    family: reportFamily,
    filters: reportFilters,
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "reports.read");
    const name = args.name.trim().replace(/\s+/g, " ");
    if (name.length < 1 || name.length > 80) {
      throw itamError("BAD_REQUEST", "Name the saved filter in 80 characters or fewer.");
    }
    const filters = normalizeFilters(args.filters);
    if (filters.locationId) {
      await requireCompanyDoc(await ctx.db.get(filters.locationId), access.company._id, "Location was not found.");
    }
    const filtersJson = JSON.stringify(filters);
    const now = Date.now();
    if (args.savedId) {
      const existing = await requireCompanyDoc(
        await ctx.db.get(args.savedId),
        access.company._id,
        "Saved filter was not found.",
      );
      if (existing.ownerUserId !== access.user._id) {
        throw itamError("NOT_FOUND", "Saved filter was not found.");
      }
      await ctx.db.patch(existing._id, { name, family: args.family, filtersJson, updatedAt: now });
      return { savedId: existing._id };
    }
    const savedId = await ctx.db.insert("savedReports", {
      tenantId: access.company._id,
      ownerUserId: access.user._id,
      name,
      family: args.family,
      filtersJson,
      createdAt: now,
      updatedAt: now,
    });
    return { savedId };
  },
});

export const removeSaved = mutation({
  args: { savedId: v.id("savedReports") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "reports.read");
    const existing = await requireCompanyDoc(
      await ctx.db.get(args.savedId),
      access.company._id,
      "Saved filter was not found.",
    );
    if (existing.ownerUserId !== access.user._id) {
      throw itamError("NOT_FOUND", "Saved filter was not found.");
    }
    await ctx.db.delete(existing._id);
    return { savedId: existing._id };
  },
});

export const listAudit = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const rows = await ctx.db
      .query("auditEvents")
      .withIndex("by_company_and_created", (q) => q.eq("tenantId", access.company._id))
      .order("desc")
      .take(250);
    const actorCache = new Map<Id<"users">, string>();
    const events = [];
    for (const row of rows) {
      if (row.tenantId !== access.company._id) {
        continue;
      }
      let actorName = "System";
      if (row.actorUserId) {
        let cached = actorCache.get(row.actorUserId);
        if (cached === undefined) {
          const actor = await ctx.db.get(row.actorUserId);
          cached = actor && actor.tenantId === access.company._id ? actor.displayName : "Unknown";
          actorCache.set(row.actorUserId, cached);
        }
        actorName = cached;
      }
      events.push({
        id: row._id,
        action: row.action,
        entityTable: row.entityTable,
        entityId: row.entityId,
        actorName,
        createdAt: row.createdAt,
        detail: (row.afterJson ?? row.metadataJson ?? "").slice(0, 240),
      });
    }
    return { events };
  },
});

export const recoveryHistory = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const rows = await ctx.db
      .query("recoveryChecks")
      .withIndex("by_company_and_checked", (q) => q.eq("tenantId", access.company._id))
      .order("desc")
      .take(20);
    return {
      rpoHours: RECOVERY_RPO_HOURS,
      rtoHours: RECOVERY_RTO_HOURS,
      checks: rows
        .filter((row) => row.tenantId === access.company._id)
        .map((row) => ({
          id: row._id,
          checkedAt: row.checkedAt,
          posture: row.posture,
          activeAssets: row.activeAssets,
          archivedAssets: row.archivedAssets,
          attachmentCount: row.attachmentCount,
          attachmentsMissingStorage: row.attachmentsMissingStorage,
          latestAuditAt: row.latestAuditAt ?? null,
          notes: row.notes,
        })),
    };
  },
});

export const recoveryCheck = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const now = Date.now();
    const active = await ctx.db
      .query("assets")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(501);
    const archived = await ctx.db
      .query("assets")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
      .take(501);
    const attachments = await ctx.db
      .query("attachments")
      .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
      .take(501);
    const ownAttachments = attachments.filter((row) => row.tenantId === tenantId);
    const missing = ownAttachments.filter((row) => !row.storageId && !row.fileKey).length;
    const audits = await ctx.db
      .query("auditEvents")
      .withIndex("by_company_and_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(1);
    const latest = audits[0]?.tenantId === tenantId ? audits[0] : null;
    const recent = latest ? now - latest.createdAt <= RECOVERY_RPO_HOURS * 60 * 60 * 1000 : false;
    const activeCount = active.filter((row) => row.tenantId === tenantId).length;
    const archivedCount = archived.filter((row) => row.tenantId === tenantId).length;
    let posture: "within_rpo" | "gap" | "no_activity" = "within_rpo";
    if (activeCount === 0 && archivedCount === 0 && !latest) {
      posture = "no_activity";
    } else if (missing > 0 || !recent) {
      posture = "gap";
    }
    const notes = [
      `Provisional RPO ${RECOVERY_RPO_HOURS}h and RTO ${RECOVERY_RTO_HOURS}h.`,
      "Convex managed backups remain the system-of-record restore. This check does not call that API and does not copy file bytes.",
      `Attachments ${ownAttachments.length}, missing storage ${missing}.`,
      posture === "gap"
        ? "The snapshot is outside the RPO window or an attachment has no storage id."
        : "Recent audit activity is inside the RPO window.",
      "Soft archive and asset status were not changed.",
    ].join(" ");
    const checkId = await ctx.db.insert("recoveryChecks", {
      tenantId,
      checkedAt: now,
      actorUserId: access.user._id,
      rpoHours: RECOVERY_RPO_HOURS,
      rtoHours: RECOVERY_RTO_HOURS,
      activeAssets: Math.min(activeCount, 500),
      archivedAssets: Math.min(archivedCount, 500),
      attachmentCount: Math.min(ownAttachments.length, 500),
      attachmentsMissingStorage: missing,
      ...(latest ? { latestAuditAt: latest.createdAt } : {}),
      posture,
      notes,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "dr.recovery_check",
      entityTable: "recoveryChecks",
      entityId: checkId,
      afterJson: JSON.stringify({ posture, activeAssets: activeCount, attachmentsMissingStorage: missing }),
    });
    return { checkId, posture };
  },
});
