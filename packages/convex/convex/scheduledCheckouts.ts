import {
  ASSIGNMENT_ACK_TEXT_VERSION,
  validateScheduledStartDay,
  type EmailDeliveryStatus,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, mutation, query } from "./_generated/server";
import { holderLabel, resolveHolder, type ResolvedHolder } from "./lib/assignees";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules } from "./lib/features";
import { assertInScope, denialFor, inScope, requireScoped, type LocationScope } from "./lib/locationScope";
import { buildLines, insertReceipt, resolveRecipient, type ReceiptRecipient } from "./lib/receipts";
import { loadTenets } from "./lib/tenets";

type Reader = QueryCtx | MutationCtx;

const UPCOMING_CAP = 100;
const CRON_BATCH = 25;

export async function activeScheduledCheckout(ctx: Reader, assetId: Id<"assets">) {
  return await ctx.db
    .query("scheduledCheckouts")
    .withIndex("by_asset_and_status", (q) => q.eq("assetId", assetId).eq("status", "scheduled"))
    .first();
}

export async function scheduledSummaryForAsset(ctx: Reader, asset: Doc<"assets">) {
  if (!asset.scheduledCheckoutId) return null;
  const row = await ctx.db.get(asset.scheduledCheckoutId);
  if (!row || row.tenantId !== asset.tenantId || row.status !== "scheduled") return null;
  const assignee = await holderLabel(
    ctx,
    asset.tenantId,
    row.assigneeId,
    row.assigneePersonId,
    row.assigneeLocationId,
  );
  return {
    id: row._id,
    startDay: row.startDay,
    dueAt: row.dueAt,
    assigneeId: row.assigneeId ?? null,
    assigneePersonId: row.assigneePersonId ?? null,
    assigneeLocationId: row.assigneeLocationId ?? null,
    assigneeKind: assignee?.kind ?? null,
    assigneeName: assignee?.name ?? "Unknown",
    requestReceipt: row.requestReceipt === true,
    notes: row.notes ?? null,
    checklistId: row.checklistId ?? null,
  };
}

export async function presentScheduledCheckout(
  ctx: Reader,
  tenantId: Id<"tenants">,
  row: Doc<"scheduledCheckouts">,
  assetOverride?: Doc<"assets"> | null,
) {
  const asset = assetOverride !== undefined ? assetOverride : await ctx.db.get(row.assetId);
  const validAsset = asset && asset.tenantId === tenantId ? asset : null;
  const assignee = await holderLabel(
    ctx,
    tenantId,
    row.assigneeId,
    row.assigneePersonId,
    row.assigneeLocationId,
  );
  const scheduler = await ctx.db.get(row.scheduledByUserId);
  return {
    id: row._id,
    assetId: row.assetId,
    assetTag: validAsset?.assetTag ?? "",
    assetName: validAsset?.name ?? "Asset",
    locationId: validAsset?.locationId ?? null,
    assigneeId: row.assigneeId ?? null,
    assigneePersonId: row.assigneePersonId ?? null,
    assigneeLocationId: row.assigneeLocationId ?? null,
    assigneeKind: assignee?.kind ?? null,
    assigneeName: assignee?.name ?? "Unknown",
    startDay: row.startDay,
    dueAt: row.dueAt,
    requestReceipt: row.requestReceipt === true,
    notes: row.notes ?? null,
    checklistId: row.checklistId ?? null,
    status: row.status,
    scheduledByName: scheduler && scheduler.tenantId === tenantId ? scheduler.displayName : null,
    createdAt: row.createdAt,
    completedAt: row.completedAt ?? null,
    assignmentId: row.assignmentId ?? null,
    receiptId: row.receiptId ?? null,
    failureReason: row.failureReason ?? null,
  };
}

/** Upcoming scheduled checkouts for a company, filtered by location scope and ordered by startDay asc. */
export async function upcomingForCompany(
  ctx: Reader,
  tenantId: Id<"tenants">,
  assetFilter: ((asset: Doc<"assets">) => boolean) | undefined,
  limit = 20,
) {
  const rows = await ctx.db
    .query("scheduledCheckouts")
    .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "scheduled"))
    .take(UPCOMING_CAP + 1);
  const visible: Array<Awaited<ReturnType<typeof presentScheduledCheckout>>> = [];
  let total = 0;
  for (const row of rows.slice(0, UPCOMING_CAP)) {
    const asset = await ctx.db.get(row.assetId);
    if (!asset || asset.tenantId !== tenantId || asset.isArchived) continue;
    if (assetFilter && !assetFilter(asset)) continue;
    total += 1;
    if (visible.length < limit) {
      visible.push(await presentScheduledCheckout(ctx, tenantId, row, asset));
    }
  }
  return { items: visible, total, capped: rows.length > UPCOMING_CAP };
}

/** Scheduled checkouts for one person (and optionally linked to a specific onboarding checklist). */
export async function scheduledForPerson(
  ctx: Reader,
  tenantId: Id<"tenants">,
  options: {
    userId?: Id<"users">;
    personId?: Id<"directoryPeople">;
    checklistId?: Id<"lifecycleChecklists">;
    includeChecklistHistory?: boolean;
  },
  scope: LocationScope,
) {
  const byId = new Map<Id<"scheduledCheckouts">, Doc<"scheduledCheckouts">>();
  if (options.userId) {
    const userId = options.userId;
    const rows = await ctx.db
      .query("scheduledCheckouts")
      .withIndex("by_company_and_assignee", (q) =>
        q.eq("tenantId", tenantId).eq("assigneeId", userId).eq("status", "scheduled"),
      )
      .take(50);
    for (const row of rows) byId.set(row._id, row);
  }
  if (options.personId) {
    const personId = options.personId;
    const rows = await ctx.db
      .query("scheduledCheckouts")
      .withIndex("by_company_and_assignee_person", (q) =>
        q.eq("tenantId", tenantId).eq("assigneePersonId", personId).eq("status", "scheduled"),
      )
      .take(50);
    for (const row of rows) byId.set(row._id, row);
  }
  if (options.checklistId) {
    const checklistId = options.checklistId;
    const statuses = options.includeChecklistHistory
      ? (["scheduled", "completed", "failed"] as const)
      : (["scheduled"] as const);
    for (const status of statuses) {
      const rows = await ctx.db
        .query("scheduledCheckouts")
        .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId).eq("status", status))
        .take(50);
      for (const row of rows) {
        if (row.tenantId === tenantId) byId.set(row._id, row);
      }
    }
  }
  const items = [];
  for (const row of byId.values()) {
    const asset = await ctx.db.get(row.assetId);
    if (!asset || asset.tenantId !== tenantId) continue;
    if (row.status === "scheduled" && asset.isArchived) continue;
    if (!inScope(scope, asset.locationId)) continue;
    items.push(await presentScheduledCheckout(ctx, tenantId, row, asset));
  }
  items.sort((left, right) => {
    if (left.status === "scheduled" && right.status !== "scheduled") return -1;
    if (left.status !== "scheduled" && right.status === "scheduled") return 1;
    return left.startDay.localeCompare(right.startDay) || left.assetTag.localeCompare(right.assetTag);
  });
  return items;
}

export const listUpcoming = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const limit = Math.min(Math.max(Math.floor(args.limit ?? 50), 1), UPCOMING_CAP);
    const filter = access.scope.all
      ? undefined
      : (asset: Doc<"assets">) => inScope(access.scope, asset.locationId);
    return await upcomingForCompany(ctx, access.company._id, filter, limit);
  },
});

export const forAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    if (!inScope(access.scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const rows = await ctx.db
      .query("scheduledCheckouts")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .order("desc")
      .take(20);
    const own = rows.filter((row) => row.tenantId === access.company._id);
    const presented = [];
    for (const row of own) {
      presented.push(await presentScheduledCheckout(ctx, access.company._id, row, asset));
    }
    const active = presented.find((row) => row.status === "scheduled") ?? null;
    return { active, history: presented };
  },
});

export const create = mutation({
  args: {
    assetId: v.id("assets"),
    assigneeId: v.optional(v.id("users")),
    assigneePersonId: v.optional(v.id("directoryPeople")),
    assigneeLocationId: v.optional(v.id("locations")),
    startDay: v.string(),
    requestReceipt: v.optional(v.boolean()),
    notes: v.optional(v.string()),
    checklistId: v.optional(v.id("lifecycleChecklists")),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.assign");
    const tenantId = access.company._id;
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), tenantId, "Asset was not found.");
    assertInScope(
      access.scope,
      asset.locationId,
      denialFor(access, "custody.scheduled"),
      "That asset is in a location outside the ones you can work in.",
    );
    if (asset.isArchived) {
      throw itamError("BAD_REQUEST", "Archived assets cannot be scheduled for checkout.");
    }
    if (asset.status === "retired" || asset.status === "lost") {
      throw itamError("BAD_REQUEST", "Retired or lost assets cannot be scheduled for checkout.");
    }
    const activeCustody = await ctx.db
      .query("custodyAssignments")
      .withIndex("by_company_asset_status", (q) =>
        q.eq("tenantId", tenantId).eq("assetId", asset._id).eq("status", "active"),
      )
      .take(1);
    if (
      activeCustody.length > 0 ||
      asset.status === "assigned" ||
      asset.assigneeId ||
      asset.assigneePersonId ||
      asset.assigneeLocationId
    ) {
      throw itamError("BAD_REQUEST", "Return the asset before scheduling a checkout.");
    }
    if (asset.scheduledCheckoutId || (await activeScheduledCheckout(ctx, asset._id))) {
      throw itamError("BAD_REQUEST", "This asset already has a scheduled checkout. Cancel it first.");
    }
    const activeLoan = await ctx.db
      .query("loans")
      .withIndex("by_asset_and_status", (q) => q.eq("assetId", asset._id).eq("status", "checked_out"))
      .first();
    if (activeLoan) {
      throw itamError("BAD_REQUEST", "Check this loaner back in before scheduling a checkout.");
    }

    const now = Date.now();
    const dayCheck = validateScheduledStartDay(args.startDay, now, access.company.timeZone);
    if (!dayCheck.ok) {
      throw itamError("BAD_REQUEST", dayCheck.error);
    }

    const hasLocation = args.assigneeLocationId !== undefined;
    const hasPerson = args.assigneeId !== undefined || args.assigneePersonId !== undefined;
    if (hasLocation === hasPerson) {
      throw itamError("BAD_REQUEST", "Choose a person or a location for the scheduled checkout.");
    }

    let assigneeId: Id<"users"> | undefined;
    let assigneePersonId: Id<"directoryPeople"> | undefined;
    let assigneeLocationId: Id<"locations"> | undefined;
    let assigneeLabel: string;
    let assigneeKind: "account" | "directory" | "location";
    const requestReceipt = args.requestReceipt === true;

    if (hasLocation) {
      if (requestReceipt) {
        throw itamError("BAD_REQUEST", "Location assignments do not use staff receipts.");
      }
      if (args.checklistId) {
        throw itamError("BAD_REQUEST", "Onboarding handoffs must be scheduled for a person.");
      }
      const location = await requireCompanyDoc(
        await ctx.db.get(args.assigneeLocationId!),
        tenantId,
        "Location was not found.",
      );
      if (location.isArchived) {
        throw itamError("BAD_REQUEST", "That location is archived.");
      }
      assertInScope(
        access.scope,
        location._id,
        denialFor(access, "custody.scheduled"),
        "Choose a location you can work in.",
      );
      assigneeLocationId = location._id;
      assigneeLabel = location.name;
      assigneeKind = "location";
    } else {
      const holder = await resolveHolder(ctx, tenantId, {
        userId: args.assigneeId,
        personId: args.assigneePersonId,
      });
      assigneeId = holder.userId;
      assigneePersonId = holder.personId;
      assigneeLabel = holder.displayName;
      assigneeKind = holder.kind;
      if (requestReceipt) {
        await resolveRecipient(
          ctx,
          tenantId,
          holder.userId ? { userId: holder.userId } : { personId: holder.personId },
        );
      }
    }

    let checklistId: Id<"lifecycleChecklists"> | undefined;
    if (args.checklistId) {
      const checklist = await requireCompanyDoc(
        await ctx.db.get(args.checklistId),
        tenantId,
        "Checklist was not found.",
      );
      if (checklist.kind !== "onboarding" || checklist.status !== "open") {
        throw itamError("BAD_REQUEST", "Scheduled checkouts can only link to an open onboarding checklist.");
      }
      const matchesPerson =
        (assigneePersonId && checklist.personId === assigneePersonId) ||
        (assigneeId && (await ctx.db.get(checklist.personId))?.userId === assigneeId);
      if (!matchesPerson) {
        throw itamError("BAD_REQUEST", "That onboarding checklist is for someone else.");
      }
      checklistId = checklist._id;
    }

    const notes = args.notes?.trim().slice(0, 400) || undefined;
    const scheduledCheckoutId = await ctx.db.insert("scheduledCheckouts", {
      tenantId,
      assetId: asset._id,
      ...(assigneeId ? { assigneeId } : {}),
      ...(assigneePersonId ? { assigneePersonId } : {}),
      ...(assigneeLocationId ? { assigneeLocationId } : {}),
      startDay: dayCheck.startDay,
      dueAt: dayCheck.dueAt,
      ...(requestReceipt ? { requestReceipt: true } : {}),
      ...(notes ? { notes } : {}),
      ...(checklistId ? { checklistId } : {}),
      status: "scheduled",
      scheduledByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(asset._id, {
      scheduledCheckoutId,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "custody.scheduled",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({
        scheduledCheckoutId,
        startDay: dayCheck.startDay,
        assigneeKind,
        assigneeName: assigneeLabel,
        assigneeId: assigneeId ?? null,
        assigneePersonId: assigneePersonId ?? null,
        assigneeLocationId: assigneeLocationId ?? null,
        requestReceipt,
        checklistId: checklistId ?? null,
      }),
    });
    return {
      scheduledCheckoutId,
      startDay: dayCheck.startDay,
      dueAt: dayCheck.dueAt,
      assigneeName: assigneeLabel,
    };
  },
});

export const reschedule = mutation({
  args: {
    scheduledCheckoutId: v.id("scheduledCheckouts"),
    startDay: v.string(),
    notes: v.optional(v.string()),
    requestReceipt: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.assign");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.scheduledCheckoutId),
      tenantId,
      "Scheduled checkout was not found.",
    );
    if (row.status !== "scheduled") {
      throw itamError("BAD_REQUEST", "Only an active scheduled checkout can be changed.");
    }
    const asset = await requireCompanyDoc(await ctx.db.get(row.assetId), tenantId, "Asset was not found.");
    assertInScope(
      access.scope,
      asset.locationId,
      denialFor(access, "custody.scheduled_updated"),
      "That asset is in a location outside the ones you can work in.",
    );
    const now = Date.now();
    const dayCheck = validateScheduledStartDay(args.startDay, now, access.company.timeZone);
    if (!dayCheck.ok) {
      throw itamError("BAD_REQUEST", dayCheck.error);
    }
    if (args.requestReceipt === true) {
      if (row.assigneeLocationId) {
        throw itamError("BAD_REQUEST", "Location assignments do not use staff receipts.");
      }
      await resolveRecipient(
        ctx,
        tenantId,
        row.assigneeId ? { userId: row.assigneeId } : { personId: row.assigneePersonId },
      );
    }
    const nextNotes = args.notes === undefined ? row.notes : args.notes.trim().slice(0, 400) || undefined;
    const nextReceipt = args.requestReceipt === undefined ? row.requestReceipt : args.requestReceipt || undefined;
    await ctx.db.patch(row._id, {
      startDay: dayCheck.startDay,
      dueAt: dayCheck.dueAt,
      notes: nextNotes,
      requestReceipt: nextReceipt,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "custody.scheduled_updated",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ startDay: row.startDay }),
      afterJson: JSON.stringify({ scheduledCheckoutId: row._id, startDay: dayCheck.startDay }),
    });
    return { scheduledCheckoutId: row._id, startDay: dayCheck.startDay, dueAt: dayCheck.dueAt };
  },
});

export const cancel = mutation({
  args: { scheduledCheckoutId: v.id("scheduledCheckouts") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.assign");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.scheduledCheckoutId),
      tenantId,
      "Scheduled checkout was not found.",
    );
    if (row.status !== "scheduled") {
      throw itamError("BAD_REQUEST", "That scheduled checkout is no longer active.");
    }
    const asset = await ctx.db.get(row.assetId);
    if (asset && asset.tenantId === tenantId) {
      assertInScope(
        access.scope,
        asset.locationId,
        denialFor(access, "custody.scheduled_cancelled"),
        "That asset is in a location outside the ones you can work in.",
      );
    }
    const now = Date.now();
    await ctx.db.patch(row._id, {
      status: "cancelled",
      cancelledAt: now,
      cancelledByUserId: access.user._id,
      updatedAt: now,
    });
    if (asset && asset.tenantId === tenantId && asset.scheduledCheckoutId === row._id) {
      await ctx.db.patch(asset._id, { scheduledCheckoutId: undefined, updatedAt: now });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "custody.scheduled_cancelled",
      entityTable: "assets",
      entityId: row.assetId,
      afterJson: JSON.stringify({ scheduledCheckoutId: row._id, startDay: row.startDay }),
    });
    return { ok: true };
  },
});

export const completeNow = mutation({
  args: {
    scheduledCheckoutId: v.id("scheduledCheckouts"),
    signReceiptInPerson: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.assign");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.scheduledCheckoutId),
      tenantId,
      "Scheduled checkout was not found.",
    );
    if (row.status !== "scheduled") {
      throw itamError("BAD_REQUEST", "That scheduled checkout is no longer active.");
    }
    const asset = await requireCompanyDoc(await ctx.db.get(row.assetId), tenantId, "Asset was not found.");
    assertInScope(
      access.scope,
      asset.locationId,
      denialFor(access, "custody.assigned"),
      "That asset is in a location outside the ones you can work in.",
    );
    const result = await activateScheduledCheckout(ctx, row, {
      actorUserId: access.user._id,
      scope: access.scope,
      inPersonReceipt: args.signReceiptInPerson === true,
      now: Date.now(),
    });
    if (!result.ok) {
      throw itamError("BAD_REQUEST", result.reason);
    }
    return {
      assignmentId: result.assignmentId,
      receiptId: result.receiptId,
      handoffComplete: result.handoffComplete,
      assigneeKind: result.assigneeKind,
    };
  },
});

/** Runs every 15 minutes to assign scheduled checkouts whose start date has arrived. */
export const processDue = internalMutation({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const due = await ctx.db
      .query("scheduledCheckouts")
      .withIndex("by_status_and_due", (q) => q.eq("status", "scheduled").lte("dueAt", now))
      .take(CRON_BATCH + 1);
    let completed = 0;
    let failed = 0;
    let skipped = 0;
    for (const row of due.slice(0, CRON_BATCH)) {
      const company = await ctx.db.get(row.tenantId);
      if (!company || company.status !== "active") {
        skipped += 1;
        continue;
      }
      const result = await activateScheduledCheckout(ctx, row, {
        actorUserId: row.scheduledByUserId,
        scope: { all: true },
        inPersonReceipt: false,
        now,
      });
      if (result.ok) {
        completed += 1;
      } else {
        await failScheduledCheckout(ctx, row, result.reason, now);
        failed += 1;
      }
    }
    if (due.length > CRON_BATCH) {
      await ctx.scheduler.runAfter(0, internal.scheduledCheckouts.processDue, { now });
    }
    return { completed, failed, skipped };
  },
});

async function failScheduledCheckout(
  ctx: MutationCtx,
  row: Doc<"scheduledCheckouts">,
  reason: string,
  now: number,
) {
  await ctx.db.patch(row._id, {
    status: "failed",
    failureReason: reason.slice(0, 300),
    updatedAt: now,
  });
  const asset = await ctx.db.get(row.assetId);
  if (asset && asset.tenantId === row.tenantId && asset.scheduledCheckoutId === row._id) {
    await ctx.db.patch(asset._id, { scheduledCheckoutId: undefined, updatedAt: now });
  }
  await writeAudit(ctx, {
    tenantId: row.tenantId,
    action: "custody.scheduled_failed",
    entityTable: "assets",
    entityId: row.assetId,
    afterJson: JSON.stringify({ scheduledCheckoutId: row._id, startDay: row.startDay, reason }),
  });
  const scheduler = await ctx.db.get(row.scheduledByUserId);
  if (scheduler && scheduler.tenantId === row.tenantId && !scheduler.isArchived) {
    const label = asset ? `${asset.assetTag} ${asset.name}` : "An asset";
    await ctx.db.insert("notifications", {
      tenantId: row.tenantId,
      userId: scheduler._id,
      channel: "in_app",
      severity: "urgent",
      title: "Scheduled checkout could not run",
      body: `${label} was not assigned on ${row.startDay}: ${reason}`.slice(0, 800),
      href: asset ? `/asset/${asset._id}` : "/dashboard",
      isRead: false,
      createdAt: now,
    });
  }
}

type ActivationResult =
  | {
      ok: true;
      assignmentId: Id<"custodyAssignments">;
      receiptId: Id<"staffReceipts"> | null;
      handoffComplete: boolean;
      assigneeKind: "account" | "directory" | "location";
    }
  | { ok: false; reason: string };

/**
 * Validates everything before writing so a failed auto-assign never leaves
 * partial database writes behind inside the cron loop.
 */
async function activateScheduledCheckout(
  ctx: MutationCtx,
  row: Doc<"scheduledCheckouts">,
  options: {
    actorUserId: Id<"users">;
    scope: LocationScope;
    inPersonReceipt: boolean;
    now: number;
  },
): Promise<ActivationResult> {
  const tenantId = row.tenantId;
  const asset = await ctx.db.get(row.assetId);
  if (!asset || asset.tenantId !== tenantId) {
    return { ok: false, reason: "Asset was not found." };
  }
  if (asset.isArchived) {
    return { ok: false, reason: "Archived assets cannot be assigned." };
  }
  if (asset.status === "retired" || asset.status === "lost") {
    return { ok: false, reason: "Retired or lost assets cannot be assigned." };
  }
  const active = await ctx.db
    .query("custodyAssignments")
    .withIndex("by_company_asset_status", (q) =>
      q.eq("tenantId", tenantId).eq("assetId", asset._id).eq("status", "active"),
    )
    .take(1);
  if (
    active.length > 0 ||
    asset.status === "assigned" ||
    asset.assigneeId ||
    asset.assigneePersonId ||
    asset.assigneeLocationId
  ) {
    return { ok: false, reason: "Asset is already assigned." };
  }
  const activeLoan = await ctx.db
    .query("loans")
    .withIndex("by_asset_and_status", (q) => q.eq("assetId", asset._id).eq("status", "checked_out"))
    .first();
  if (activeLoan) {
    return { ok: false, reason: "Asset is currently checked out as a loaner." };
  }

  const now = options.now;

  // Location handoff
  if (row.assigneeLocationId) {
    const location = await ctx.db.get(row.assigneeLocationId);
    if (!location || location.tenantId !== tenantId || location.isArchived) {
      return { ok: false, reason: "Target location is archived or missing." };
    }
    if (!inScope(options.scope, location._id)) {
      return { ok: false, reason: "Target location is outside your location scope." };
    }
    const assignmentId = await ctx.db.insert("custodyAssignments", {
      tenantId,
      assetId: asset._id,
      assigneeLocationId: location._id,
      assignedByUserId: options.actorUserId,
      status: "active",
      assignedAt: now,
      suggestedFromIntune: false,
      acknowledgedAt: now,
      locationId: location._id,
      ...(row.notes ? { notes: row.notes } : {}),
    });
    await ctx.db.patch(asset._id, {
      assigneeLocationId: location._id,
      locationId: location._id,
      status: "assigned",
      scheduledCheckoutId: undefined,
      updatedAt: now,
    });
    if (asset.locationId !== location._id) {
      await ctx.db.insert("assetTransfers", {
        tenantId,
        assetId: asset._id,
        toLocationId: location._id,
        actorUserId: options.actorUserId,
        createdAt: now,
        ...(asset.locationId ? { fromLocationId: asset.locationId } : {}),
        note: "Assigned to this location (scheduled checkout)",
      });
    }
    await ctx.db.patch(row._id, {
      status: "completed",
      completedAt: now,
      completedByUserId: options.actorUserId,
      assignmentId,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: options.actorUserId,
      action: "custody.assigned",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ status: asset.status, assigneeId: null, locationId: asset.locationId ?? null }),
      afterJson: JSON.stringify({
        status: "assigned",
        assigneeId: null,
        assigneeLocationId: location._id,
        assigneeKind: "location",
        locationId: location._id,
        assignmentId,
        scheduledCheckoutId: row._id,
        scheduledStartDay: row.startDay,
        handoffComplete: true,
      }),
    });
    return { ok: true, assignmentId, receiptId: null, handoffComplete: true, assigneeKind: "location" };
  }

  // Person handoff
  let holder: ResolvedHolder;
  try {
    holder = await resolveHolder(
      ctx,
      tenantId,
      row.assigneeId ? { userId: row.assigneeId } : { personId: row.assigneePersonId },
    );
  } catch (caught) {
    return {
      ok: false,
      reason: caught instanceof Error ? caught.message : "Assignee is no longer eligible to take custody.",
    };
  }
  const assignee = holder.userId ? await ctx.db.get(holder.userId) : null;
  const wantsReceipt = (row.requestReceipt === true || options.inPersonReceipt) &&
    hasFeature(await loadModules(ctx, tenantId), "receipts");
  let receiptRecipient: ReceiptRecipient | null = null;
  if (wantsReceipt) {
    try {
      receiptRecipient = await resolveRecipient(
        ctx,
        tenantId,
        holder.userId ? { userId: holder.userId } : { personId: holder.personId },
      );
    } catch {
      // Do not fail the scheduled custody handoff if the person lacks receipt delivery info.
      receiptRecipient = null;
    }
  }

  const tenets = await loadTenets(ctx, tenantId);
  const acknowledgmentRequired = tenets.custody.acknowledgmentRequired;
  const assignmentId = await ctx.db.insert("custodyAssignments", {
    tenantId,
    assetId: asset._id,
    ...(holder.userId ? { assigneeId: holder.userId } : {}),
    ...(holder.personId ? { assigneePersonId: holder.personId } : {}),
    assignedByUserId: options.actorUserId,
    status: "active",
    assignedAt: now,
    suggestedFromIntune: false,
    ...(acknowledgmentRequired ? {} : { acknowledgedAt: now }),
    ...(asset.locationId ? { locationId: asset.locationId } : {}),
    ...(row.notes ? { notes: row.notes } : {}),
  });
  await ctx.db.patch(asset._id, {
    assigneeId: holder.userId,
    assigneePersonId: holder.personId,
    status: "assigned",
    scheduledCheckoutId: undefined,
    updatedAt: now,
  });

  const sendReceipt = async () =>
    receiptRecipient
      ? await insertReceipt(ctx, {
          tenantId,
          actorUserId: options.actorUserId,
          recipient: receiptRecipient,
          lines: await buildLines(
            ctx,
            tenantId,
            receiptRecipient,
            { assignmentIds: [assignmentId], stockMovementIds: [] },
            { permissions: ["assets.assign"], scope: options.scope },
          ),
          inPerson: options.inPersonReceipt,
        })
      : null;

  if (!assignee) {
    const directoryReceipt = await sendReceipt();
    await ctx.db.patch(row._id, {
      status: "completed",
      completedAt: now,
      completedByUserId: options.actorUserId,
      assignmentId,
      ...(directoryReceipt?.receiptId ? { receiptId: directoryReceipt.receiptId } : {}),
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: options.actorUserId,
      action: "custody.assigned",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ status: asset.status, assigneeId: null }),
      afterJson: JSON.stringify({
        status: "assigned",
        assigneeId: null,
        assigneePersonId: holder.personId,
        assigneeKind: "directory",
        assignmentId,
        acknowledgmentId: null,
        scheduledCheckoutId: row._id,
        scheduledStartDay: row.startDay,
        handoffComplete: !acknowledgmentRequired,
        receiptId: directoryReceipt?.receiptId ?? null,
      }),
    });
    return {
      ok: true,
      assignmentId,
      receiptId: directoryReceipt?.receiptId ?? null,
      handoffComplete: !acknowledgmentRequired,
      assigneeKind: "directory",
    };
  }

  const emailDelivery: EmailDeliveryStatus = assignee.email?.includes("@") ? "queued" : "no_address";
  const storedDelivery = acknowledgmentRequired ? emailDelivery : ("not_configured" as const);
  const acknowledgmentId = await ctx.db.insert("acknowledgments", {
    tenantId,
    custodyAssignmentId: assignmentId,
    userId: assignee._id,
    status: acknowledgmentRequired ? "pending" : "signed",
    requestedAt: now,
    ...(acknowledgmentRequired ? {} : { signedAt: now }),
    acknowledgmentTextVersion: ASSIGNMENT_ACK_TEXT_VERSION,
    emailDelivery: storedDelivery,
  });
  const receipt = await sendReceipt();
  if (!receipt) {
    await ctx.db.insert("notifications", {
      tenantId,
      userId: assignee._id,
      channel: "in_app",
      severity: "info",
      title: acknowledgmentRequired ? "Confirm this assignment" : "Assignment recorded",
      body: acknowledgmentRequired
        ? `${asset.assetTag} ${asset.name} is waiting for your acknowledgment.`
        : `${asset.assetTag} ${asset.name} was assigned without a signature because acknowledgment is not required.`,
      href: `/asset/${asset._id}`,
      isRead: false,
      createdAt: now,
    });
  }
  if (acknowledgmentRequired && emailDelivery === "queued") {
    await ctx.scheduler.runAfter(0, internal.custody.dispatchAcknowledgmentEmail, { acknowledgmentId });
  }
  await ctx.db.patch(row._id, {
    status: "completed",
    completedAt: now,
    completedByUserId: options.actorUserId,
    assignmentId,
    ...(receipt?.receiptId ? { receiptId: receipt.receiptId } : {}),
    updatedAt: now,
  });
  await writeAudit(ctx, {
    tenantId,
    actorUserId: options.actorUserId,
    action: "custody.assigned",
    entityTable: "assets",
    entityId: asset._id,
    beforeJson: JSON.stringify({ status: asset.status, assigneeId: null }),
    afterJson: JSON.stringify({
      status: "assigned",
      assigneeId: assignee._id,
      assigneePersonId: holder.personId ?? null,
      assigneeKind: "account",
      assignmentId,
      acknowledgmentId,
      scheduledCheckoutId: row._id,
      scheduledStartDay: row.startDay,
      handoffComplete: !acknowledgmentRequired,
      emailDelivery: storedDelivery,
      receiptId: receipt?.receiptId ?? null,
    }),
  });
  return {
    ok: true,
    assignmentId,
    receiptId: receipt?.receiptId ?? null,
    handoffComplete: !acknowledgmentRequired,
    assigneeKind: "account",
  };
}
