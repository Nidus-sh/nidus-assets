/**
 * Preventive / recurring maintenance schedules (Wave 2B).
 *
 * Schedules attach either to a specific tagged asset or to an entire asset
 * category. A daily cron opens due maintenance records ahead of `nextDueDay`
 * by `leadDays`, the `maintenance_due` alert rule warns staff, and schedules
 * with `blockLoanersWhenOverdue` pause loaner booking until serviced.
 */
import {
  NOTES_MAX,
  PM_CHECKLIST_MAX_STEPS,
  PM_CHECKLIST_STEP_MAX,
  PM_LEAD_DAYS_MAX,
  PM_TITLE_MAX,
  computeNextDueDay,
  isDay,
  isPmDueWithinLead,
  isPmOverdue,
  summarizePmCompliance,
  utcDateKey,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules, requireFeature } from "./lib/features";
import { assertUnscoped, denialFor, inScope } from "./lib/locationScope";
import { resolveVendorRef } from "./lib/vendorMatch";
import { pmIntervalUnit } from "./validators";

type Reader = QueryCtx | MutationCtx;

const SCHEDULE_LIST_CAP = 500;

function cleanText(raw: string | undefined, max: number) {
  const s = raw?.trim();
  return s ? s.slice(0, max) : undefined;
}

function cleanChecklist(steps: string[]): string[] {
  const cleaned: string[] = [];
  for (const raw of steps) {
    const step = raw.trim().slice(0, PM_CHECKLIST_STEP_MAX);
    if (step) cleaned.push(step);
    if (cleaned.length >= PM_CHECKLIST_MAX_STEPS) break;
  }
  return cleaned;
}

function cleanMoney(costMinor: number | undefined, currency: string | undefined) {
  if (costMinor === undefined) return { costMinor: undefined, currency: undefined };
  if (!Number.isInteger(costMinor) || costMinor < 0) {
    throw itamError("BAD_REQUEST", "Amounts must be zero or more.");
  }
  const code = currency?.trim().toUpperCase();
  if (!code || !/^[A-Z]{3}$/.test(code)) {
    throw itamError("BAD_REQUEST", "Choose a currency for the amount.");
  }
  return { costMinor, currency: code };
}

/** Checks if an asset has any active overdue PM schedule that blocks loaner bookings. */
export async function isAssetBlockedByOverduePm(
  ctx: Reader,
  tenantId: Id<"tenants">,
  asset: Pick<Doc<"assets">, "_id" | "categoryId">,
  todayDay: string,
): Promise<{ blocked: boolean; scheduleTitle: string | null }> {
  const [assetSchedules, categorySchedules] = await Promise.all([
    ctx.db
      .query("maintenanceSchedules")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(50),
    ctx.db
      .query("maintenanceSchedules")
      .withIndex("by_category", (q) => q.eq("categoryId", asset.categoryId))
      .take(50),
  ]);
  for (const s of [...assetSchedules, ...categorySchedules]) {
    if (
      s.tenantId === tenantId &&
      s.isActive &&
      s.blockLoanersWhenOverdue &&
      isPmOverdue(s.nextDueDay, todayDay)
    ) {
      return { blocked: true, scheduleTitle: s.title };
    }
  }
  return { blocked: false, scheduleTitle: null };
}

async function presentSchedule(
  ctx: Reader,
  tenantId: Id<"tenants">,
  row: Doc<"maintenanceSchedules">,
  todayDay: string,
) {
  let assetTag: string | null = null;
  let assetName: string | null = null;
  let categoryName: string | null = null;
  if (row.assetId) {
    const asset = await ctx.db.get(row.assetId);
    if (asset && asset.tenantId === tenantId) {
      assetTag = asset.assetTag;
      assetName = asset.name;
    }
  }
  if (row.categoryId) {
    const category = await ctx.db.get(row.categoryId);
    if (category && category.tenantId === tenantId) {
      categoryName = category.name;
    }
  }
  const overdue = row.isActive && isPmOverdue(row.nextDueDay, todayDay);
  const dueSoon = row.isActive && !overdue && isPmDueWithinLead(row.nextDueDay, todayDay, row.leadDays);
  return {
    id: row._id,
    title: row.title,
    targetType: row.targetType,
    assetId: row.assetId ?? null,
    assetTag,
    assetName,
    categoryId: row.categoryId ?? null,
    categoryName,
    intervalValue: row.intervalValue,
    intervalUnit: row.intervalUnit,
    leadDays: row.leadDays,
    nextDueDay: row.nextDueDay,
    overdue,
    dueSoon,
    checklistSteps: row.checklistSteps,
    defaultVendor: row.defaultVendor ?? null,
    defaultVendorId: row.defaultVendorId ?? null,
    blockLoanersWhenOverdue: row.blockLoanersWhenOverdue,
    isActive: row.isActive,
    lastCompletedAt: row.lastCompletedAt ?? null,
    lastGeneratedDay: row.lastGeneratedDay ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export const list = query({
  args: { includeInactive: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.read");
    const tenantId = access.company._id;
    const todayDay = utcDateKey(Date.now());
    const rows = await ctx.db
      .query("maintenanceSchedules")
      .withIndex("by_company_active", (q) => q.eq("tenantId", tenantId).eq("isActive", true))
      .take(SCHEDULE_LIST_CAP);
    if (args.includeInactive) {
      rows.push(
        ...(await ctx.db
          .query("maintenanceSchedules")
          .withIndex("by_company_active", (q) => q.eq("tenantId", tenantId).eq("isActive", false))
          .take(SCHEDULE_LIST_CAP)),
      );
    }

    const visible: Doc<"maintenanceSchedules">[] = [];
    for (const row of rows) {
      if (row.targetType === "asset" && row.assetId) {
        const asset = await ctx.db.get(row.assetId);
        if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) continue;
      }
      visible.push(row);
    }

    const schedules = [];
    for (const row of visible) {
      schedules.push(await presentSchedule(ctx, tenantId, row, todayDay));
    }
    schedules.sort(
      (a, b) =>
        Number(b.isActive) - Number(a.isActive) ||
        a.nextDueDay.localeCompare(b.nextDueDay) ||
        a.title.localeCompare(b.title),
    );
    return {
      schedules,
      summary: summarizePmCompliance(visible, todayDay),
      canManage: access.permissions.includes("assets.write"),
      canManageCategorySchedules: access.permissions.includes("assets.write") && access.scope.all,
    };
  },
});

export const forAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.read");
    const tenantId = access.company._id;
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), tenantId, "Asset was not found.");
    if (!inScope(access.scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const todayDay = utcDateKey(Date.now());
    const [assetRows, categoryRows] = await Promise.all([
      ctx.db
        .query("maintenanceSchedules")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(50),
      ctx.db
        .query("maintenanceSchedules")
        .withIndex("by_category", (q) => q.eq("categoryId", asset.categoryId))
        .take(50),
    ]);

    const schedules = [];
    for (const row of [...assetRows, ...categoryRows]) {
      if (row.tenantId !== tenantId) continue;
      schedules.push(await presentSchedule(ctx, tenantId, row, todayDay));
    }
    schedules.sort((a, b) => a.nextDueDay.localeCompare(b.nextDueDay));
    const block = await isAssetBlockedByOverduePm(ctx, tenantId, asset, todayDay);

    return {
      schedules,
      loanerBlocked: block.blocked,
      loanerBlockTitle: block.scheduleTitle,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

export const save = mutation({
  args: {
    scheduleId: v.optional(v.id("maintenanceSchedules")),
    title: v.string(),
    targetType: v.union(v.literal("asset"), v.literal("category")),
    assetId: v.optional(v.id("assets")),
    categoryId: v.optional(v.id("categories")),
    intervalValue: v.number(),
    intervalUnit: pmIntervalUnit,
    leadDays: v.number(),
    nextDueDay: v.string(),
    checklistSteps: v.array(v.string()),
    defaultVendor: v.optional(v.string()),
    defaultVendorId: v.optional(v.id("vendors")),
    blockLoanersWhenOverdue: v.boolean(),
    isActive: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.write");
    const tenantId = access.company._id;
    const title = cleanText(args.title, PM_TITLE_MAX);
    if (!title) throw itamError("BAD_REQUEST", "Enter a title for this schedule.");
    if (!Number.isInteger(args.intervalValue) || args.intervalValue < 1 || args.intervalValue > 3650) {
      throw itamError("BAD_REQUEST", "Enter an interval between 1 and 3,650.");
    }
    if (!Number.isInteger(args.leadDays) || args.leadDays < 0 || args.leadDays > PM_LEAD_DAYS_MAX) {
      throw itamError("BAD_REQUEST", `Lead days must be between 0 and ${PM_LEAD_DAYS_MAX}.`);
    }
    if (!isDay(args.nextDueDay)) {
      throw itamError("BAD_REQUEST", "Next due date must be YYYY-MM-DD.");
    }

    let assetId: Id<"assets"> | undefined;
    let categoryId: Id<"categories"> | undefined;
    if (args.targetType === "asset") {
      if (!args.assetId) throw itamError("BAD_REQUEST", "Choose an asset for this schedule.");
      const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), tenantId, "Asset was not found.");
      if (!inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Asset was not found.");
      }
      if (asset.isArchived || asset.status === "retired") {
        throw itamError("BAD_REQUEST", "Choose an active, unretired asset.");
      }
      assetId = asset._id;
    } else {
      assertUnscoped(access.scope, denialFor(access, "maintenance.schedule_saved"), "Category maintenance schedules");
      if (!args.categoryId) throw itamError("BAD_REQUEST", "Choose an asset category for this schedule.");
      const category = await requireCompanyDoc(await ctx.db.get(args.categoryId), tenantId, "Category was not found.");
      if (category.isArchived || category.kind === "stock") {
        throw itamError("BAD_REQUEST", "Choose an active asset category.");
      }
      categoryId = category._id;
    }

    const resolvedVendor = await resolveVendorRef(ctx, tenantId, {
      vendorId: args.defaultVendorId,
      vendor: args.defaultVendor,
    });
    const checklistSteps = cleanChecklist(args.checklistSteps);
    const now = Date.now();

    if (args.scheduleId) {
      const existing = await requireCompanyDoc(
        await ctx.db.get(args.scheduleId),
        tenantId,
        "Maintenance schedule was not found.",
      );
      if (existing.targetType === "asset" && existing.assetId) {
        const prevAsset = await ctx.db.get(existing.assetId);
        if (prevAsset && prevAsset.tenantId === tenantId && !inScope(access.scope, prevAsset.locationId)) {
          throw itamError("NOT_FOUND", "Maintenance schedule was not found.");
        }
      } else if (existing.targetType === "category") {
        assertUnscoped(access.scope, denialFor(access, "maintenance.schedule_saved"), "Category maintenance schedules");
      }
      await ctx.db.patch(existing._id, {
        title,
        targetType: args.targetType,
        assetId,
        categoryId,
        intervalValue: args.intervalValue,
        intervalUnit: args.intervalUnit,
        leadDays: args.leadDays,
        nextDueDay: args.nextDueDay,
        checklistSteps,
        defaultVendor: cleanText(resolvedVendor.vendor, 120),
        defaultVendorId: resolvedVendor.vendorId,
        blockLoanersWhenOverdue: args.blockLoanersWhenOverdue,
        ...(args.isActive !== undefined ? { isActive: args.isActive } : {}),
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "maintenance.schedule_updated",
        entityTable: "maintenanceSchedules",
        entityId: existing._id,
        afterJson: JSON.stringify({ title, targetType: args.targetType, nextDueDay: args.nextDueDay }),
      });
      return { scheduleId: existing._id };
    }

    const scheduleId = await ctx.db.insert("maintenanceSchedules", {
      tenantId,
      title,
      targetType: args.targetType,
      ...(assetId ? { assetId } : {}),
      ...(categoryId ? { categoryId } : {}),
      intervalValue: args.intervalValue,
      intervalUnit: args.intervalUnit,
      leadDays: args.leadDays,
      nextDueDay: args.nextDueDay,
      checklistSteps,
      defaultVendor: cleanText(resolvedVendor.vendor, 120),
      ...(resolvedVendor.vendorId ? { defaultVendorId: resolvedVendor.vendorId } : {}),
      blockLoanersWhenOverdue: args.blockLoanersWhenOverdue,
      isActive: args.isActive ?? true,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "maintenance.schedule_created",
      entityTable: "maintenanceSchedules",
      entityId: scheduleId,
      afterJson: JSON.stringify({ title, targetType: args.targetType, nextDueDay: args.nextDueDay }),
    });
    return { scheduleId };
  },
});

export const setActive = mutation({
  args: { scheduleId: v.id("maintenanceSchedules"), isActive: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.scheduleId),
      tenantId,
      "Maintenance schedule was not found.",
    );
    if (row.targetType === "asset" && row.assetId) {
      const asset = await ctx.db.get(row.assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Maintenance schedule was not found.");
      }
    } else {
      assertUnscoped(access.scope, denialFor(access, "maintenance.schedule_saved"), "Category maintenance schedules");
    }
    await ctx.db.patch(row._id, { isActive: args.isActive, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: args.isActive ? "maintenance.schedule_resumed" : "maintenance.schedule_paused",
      entityTable: "maintenanceSchedules",
      entityId: row._id,
      afterJson: JSON.stringify({ title: row.title, isActive: args.isActive }),
    });
    return { ok: true };
  },
});

/** Marks a preventive maintenance cycle complete, logs a done record if an asset applies, and rolls nextDueDay forward. */
export const completeNow = mutation({
  args: {
    scheduleId: v.id("maintenanceSchedules"),
    assetId: v.optional(v.id("assets")),
    resolution: v.optional(v.string()),
    costMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.scheduleId),
      tenantId,
      "Maintenance schedule was not found.",
    );
    const targetAssetId = row.targetType === "asset" ? row.assetId : args.assetId;
    let targetAsset: Doc<"assets"> | null = null;
    if (targetAssetId) {
      const asset = await requireCompanyDoc(await ctx.db.get(targetAssetId), tenantId, "Asset was not found.");
      if (!inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Asset was not found.");
      }
      targetAsset = asset;
    } else if (row.targetType === "category") {
      assertUnscoped(access.scope, denialFor(access, "maintenance.schedule_completed"), "Category maintenance schedules");
    }

    const money = cleanMoney(args.costMinor, args.currency);
    const now = Date.now();
    const todayDay = utcDateKey(now);
    const nextDueDay = computeNextDueDay(todayDay, row.intervalValue, row.intervalUnit);

    let recordId: Id<"maintenanceRecords"> | null = null;
    if (targetAsset) {
      // Close any open generated maintenance record for this schedule + asset, or log a fresh completed one.
      const existingRecords = await ctx.db
        .query("maintenanceRecords")
        .withIndex("by_asset", (q) => q.eq("assetId", targetAsset._id))
        .order("desc")
        .take(50);
      const openForSchedule = existingRecords.find(
        (r) => r.tenantId === tenantId && r.status === "open" && r.scheduleId === row._id,
      );
      if (openForSchedule) {
        await ctx.db.patch(openForSchedule._id, {
          status: "done",
          resolution: cleanText(args.resolution, NOTES_MAX) ?? "Preventive maintenance completed.",
          ...(money.costMinor !== undefined ? money : {}),
          closedAt: now,
          closedByUserId: access.user._id,
        });
        recordId = openForSchedule._id;
      } else {
        recordId = await ctx.db.insert("maintenanceRecords", {
          tenantId,
          assetId: targetAsset._id,
          scheduleId: row._id,
          kind: "maintenance",
          status: "done",
          title: row.title,
          vendor: row.defaultVendor,
          ...(row.defaultVendorId ? { vendorId: row.defaultVendorId } : {}),
          resolution: cleanText(args.resolution, NOTES_MAX) ?? "Preventive maintenance completed.",
          ...(money.costMinor !== undefined ? money : {}),
          openedAt: now,
          openedByUserId: access.user._id,
          closedAt: now,
          closedByUserId: access.user._id,
        });
      }
    }

    await ctx.db.patch(row._id, {
      lastCompletedAt: now,
      nextDueDay,
      updatedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "maintenance.schedule_completed",
      entityTable: "maintenanceSchedules",
      entityId: row._id,
      afterJson: JSON.stringify({ title: row.title, nextDueDay, recordId }),
    });

    return { nextDueDay, recordId };
  },
});

export const remove = mutation({
  args: { scheduleId: v.id("maintenanceSchedules") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.scheduleId),
      tenantId,
      "Maintenance schedule was not found.",
    );
    if (row.targetType === "asset" && row.assetId) {
      const asset = await ctx.db.get(row.assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Maintenance schedule was not found.");
      }
    } else {
      assertUnscoped(access.scope, denialFor(access, "maintenance.schedule_deleted"), "Category maintenance schedules");
    }
    await ctx.db.delete(row._id);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "maintenance.schedule_deleted",
      entityTable: "maintenanceSchedules",
      entityId: row._id,
      beforeJson: JSON.stringify({ title: row.title }),
    });
    return { ok: true };
  },
});

/** Daily cron pass: opens maintenance records for asset schedules entering their lead window. */
export const processDueSchedules = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const todayDay = utcDateKey(now);
    const tenants = await ctx.db
      .query("tenants")
      .withIndex("by_status", (q) => q.eq("status", "active"))
      .take(250);
    let generated = 0;
    for (const company of tenants) {
      const modules = await loadModules(ctx, company._id);
      if (!hasFeature(modules, "maintenance")) continue;
      const schedules = await ctx.db
        .query("maintenanceSchedules")
        .withIndex("by_company_active", (q) => q.eq("tenantId", company._id).eq("isActive", true))
        .take(SCHEDULE_LIST_CAP);
      for (const s of schedules) {
        if (!isPmDueWithinLead(s.nextDueDay, todayDay, s.leadDays)) continue;
        if (s.lastGeneratedDay === s.nextDueDay) continue;
        if (s.targetType === "asset" && s.assetId) {
          const asset = await ctx.db.get(s.assetId);
          if (!asset || asset.tenantId !== company._id || asset.isArchived || asset.status === "retired") continue;
          const openExisting = await ctx.db
            .query("maintenanceRecords")
            .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
            .order("desc")
            .take(30);
          const alreadyOpen = openExisting.some(
            (r) => r.tenantId === company._id && r.status === "open" && r.scheduleId === s._id,
          );
          if (!alreadyOpen) {
            await ctx.db.insert("maintenanceRecords", {
              tenantId: company._id,
              assetId: asset._id,
              scheduleId: s._id,
              kind: "maintenance",
              status: "open",
              title: `${s.title} (due ${s.nextDueDay})`,
              vendor: s.defaultVendor,
              ...(s.defaultVendorId ? { vendorId: s.defaultVendorId } : {}),
              openedAt: now,
              openedByUserId: s.createdByUserId,
            });
            generated += 1;
          }
        }
        await ctx.db.patch(s._id, { lastGeneratedDay: s.nextDueDay, updatedAt: now });
        const hasAutoRule = await ctx.db
          .query("automationRules")
          .withIndex("by_company_trigger_enabled", (q) =>
            q.eq("tenantId", company._id).eq("trigger", "maintenance.due").eq("enabled", true),
          )
          .first();
        if (hasAutoRule) {
          const dueMs = Date.parse(`${s.nextDueDay}T00:00:00Z`);
          const todayMs = Date.parse(`${todayDay}T00:00:00Z`);
          const cat = s.categoryId ? await ctx.db.get(s.categoryId) : null;
          await ctx.scheduler.runAfter(0, internal.automation.evaluateTrigger, {
            tenantId: company._id,
            trigger: "maintenance.due",
            label: `${s.title} (${s.nextDueDay})`,
            payloadJson: JSON.stringify({
              scheduleTitle: s.title,
              nextDueDay: s.nextDueDay,
              daysUntilDue: Math.round((dueMs - todayMs) / 86_400_000),
              category: cat && cat.tenantId === company._id ? cat.name : "",
            }),
            ...(s.assetId ? { assetId: s.assetId } : {}),
            actorUserId: s.createdByUserId,
          });
        }
      }
    }
    return { generated };
  },
});
