/**
 * Time log (#92). Everyone signed in may log their own time while the module
 * is on; approvers (timesheets.approve) see and manage everyone's. Labor cost
 * is minutes times the company hourly cost, when one is set; blank otherwise.
 */
import { entryCounts, isDay, laborCostMinor, NOTES_MAX, TIME_ENTRY_MAX_MINUTES } from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { mutation } from "./lib/costMutations";
import { writeAudit } from "./lib/audit";
import {
  applyDecision,
  assertEditable,
  canManageEntries,
  entryOwnerId,
  notifyDecision,
  notifySubmitted,
  requireEntry,
  resolveEntryPerson,
  savedStatus,
  type EntryActor,
} from "./lib/entries";
import { itamError } from "./lib/errors";
import { hasFeature, requireFeature } from "./lib/features";
import { optionalProject } from "./lib/projects";
import { entryStatus } from "./validators";

type Reader = QueryCtx | MutationCtx;

const LIST_LIMIT = 1000;

async function requireTime(ctx: Reader) {
  return await requireFeature(ctx, "timeLog");
}

export const config = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireTime(ctx);
    return {
      entriesNeedProject: access.modules.entriesNeedProject,
      approvals: hasFeature(access.modules, "approvals"),
      projects: hasFeature(access.modules, "projects"),
      tasks: hasFeature(access.modules, "projectTasks"),
      canManage: canManageEntries(access),
      hasLaborRate: access.modules.laborRateMinor !== null,
      me: { userId: access.user._id, name: access.user.displayName },
    };
  },
});

export const list = query({
  args: {
    who: v.optional(v.union(v.literal("mine"), v.literal("all"))),
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    projectId: v.optional(v.id("projects")),
    status: v.optional(entryStatus),
    from: v.optional(v.string()),
    to: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireTime(ctx);
    const tenantId = access.company._id;
    const manager = canManageEntries(access);
    const all = args.who === "all";
    if ((all || args.userId || args.personId) && !manager) {
      throw itamError("FORBIDDEN", "Missing permission timesheets.approve.");
    }
    const from = args.from && isDay(args.from) ? args.from : "0000-00-00";
    const to = args.to && isDay(args.to) ? args.to : "9999-99-99";
    let rows: Doc<"timeEntries">[];
    if (args.projectId) {
      const projectId = args.projectId;
      rows = (
        await ctx.db
          .query("timeEntries")
          .withIndex("by_project_and_day", (q) => q.eq("projectId", projectId).gte("day", from).lte("day", to))
          .order("desc")
          .take(LIST_LIMIT)
      ).filter((row) => row.tenantId === tenantId);
    } else if (args.personId) {
      const personId = args.personId;
      rows = await ctx.db
        .query("timeEntries")
        .withIndex("by_company_person_day", (q) => q.eq("tenantId", tenantId).eq("personId", personId).gte("day", from).lte("day", to))
        .order("desc")
        .take(LIST_LIMIT);
    } else if (all && args.status) {
      const status = args.status;
      rows = await ctx.db
        .query("timeEntries")
        .withIndex("by_company_status_day", (q) => q.eq("tenantId", tenantId).eq("status", status).gte("day", from).lte("day", to))
        .order("desc")
        .take(LIST_LIMIT);
    } else if (all) {
      rows = await ctx.db
        .query("timeEntries")
        .withIndex("by_company_and_day", (q) => q.eq("tenantId", tenantId).gte("day", from).lte("day", to))
        .order("desc")
        .take(LIST_LIMIT);
    } else {
      const userId = args.userId ?? access.user._id;
      rows = await ctx.db
        .query("timeEntries")
        .withIndex("by_company_user_day", (q) => q.eq("tenantId", tenantId).eq("userId", userId).gte("day", from).lte("day", to))
        .order("desc")
        .take(LIST_LIMIT);
    }
    if (!manager) rows = rows.filter((row) => row.userId === access.user._id || row.createdByUserId === access.user._id);
    if (args.status) rows = rows.filter((row) => row.status === args.status);
    return { entries: await describeEntries(ctx, tenantId, rows, access), totals: timeTotals(rows), capped: rows.length >= LIST_LIMIT };
  },
});

export async function describeEntries(
  ctx: Reader,
  tenantId: Id<"tenants">,
  rows: Doc<"timeEntries">[],
  access?: EntryActor,
) {
  const names = new Map<string, string | null>();
  const nameOf = async (id: Id<"projects"> | undefined) => {
    if (!id) return null;
    if (!names.has(id)) {
      const doc = await ctx.db.get(id);
      names.set(id, doc && doc.tenantId === tenantId ? doc.name : null);
    }
    return names.get(id) ?? null;
  };
  const tasks = new Map<string, string | null>();
  const taskOf = async (id: Id<"projectTasks"> | undefined) => {
    if (!id) return null;
    if (!tasks.has(id)) {
      const doc = await ctx.db.get(id);
      tasks.set(id, doc && doc.tenantId === tenantId ? doc.title : null);
    }
    return tasks.get(id) ?? null;
  };
  const entries = [];
  for (const row of rows) {
    let editable = false;
    if (access) {
      try {
        assertEditable(access, row);
        editable = entryOwnerId(row) === access.user._id || row.createdByUserId === access.user._id || canManageEntries(access);
      } catch {
        editable = false;
      }
    }
    entries.push({
      id: row._id,
      day: row.day,
      userId: row.userId ?? null,
      personId: row.personId ?? null,
      personName: row.personName,
      projectId: row.projectId ?? null,
      projectName: await nameOf(row.projectId),
      taskId: row.taskId ?? null,
      taskTitle: await taskOf(row.taskId),
      minutes: row.minutes,
      billable: row.billable,
      notes: row.notes ?? null,
      costMinor: row.costMinor ?? null,
      currency: row.currency ?? null,
      status: row.status,
      rejectReason: row.rejectReason ?? null,
      editable,
      createdAt: row.createdAt,
    });
  }
  return entries;
}

export function timeTotals(rows: Doc<"timeEntries">[]) {
  let minutes = 0;
  let countedMinutes = 0;
  let billableMinutes = 0;
  const cost = new Map<string, number>();
  for (const row of rows) {
    if (row.status === "rejected") continue;
    minutes += row.minutes;
    if (row.billable) billableMinutes += row.minutes;
    if (entryCounts(row.status)) {
      countedMinutes += row.minutes;
      if (row.costMinor !== undefined && row.currency) cost.set(row.currency, (cost.get(row.currency) ?? 0) + row.costMinor);
    }
  }
  return {
    entries: rows.filter((row) => row.status !== "rejected").length,
    minutes,
    countedMinutes,
    billableMinutes,
    cost: [...cost.entries()].map(([currency, amountMinor]) => ({ currency, amountMinor })),
  };
}

const entryFields = {
  day: v.string(),
  userId: v.optional(v.id("users")),
  personId: v.optional(v.id("directoryPeople")),
  projectId: v.optional(v.id("projects")),
  taskId: v.optional(v.id("projectTasks")),
  minutes: v.number(),
  billable: v.boolean(),
  notes: v.optional(v.string()),
  submit: v.optional(v.boolean()),
};

type EntryInput = {
  day: string;
  userId?: Id<"users">;
  personId?: Id<"directoryPeople">;
  projectId?: Id<"projects">;
  taskId?: Id<"projectTasks">;
  minutes: number;
  billable: boolean;
  notes?: string;
  submit?: boolean;
};

async function cleanEntry(ctx: MutationCtx, access: EntryActor, input: EntryInput) {
  const tenantId = access.company._id;
  if (!isDay(input.day)) throw itamError("BAD_REQUEST", "Choose the day.");
  if (!Number.isInteger(input.minutes) || input.minutes <= 0 || input.minutes > TIME_ENTRY_MAX_MINUTES) {
    throw itamError("BAD_REQUEST", "Enter a time from 1 minute to 24 hours.");
  }
  const person = await resolveEntryPerson(ctx, access, { userId: input.userId, personId: input.personId });
  if (access.modules.entriesNeedProject && !input.projectId) throw itamError("BAD_REQUEST", "Choose the project.");
  if (input.projectId && !hasFeature(access.modules, "projects")) throw itamError("BAD_REQUEST", "Projects are turned off for this company.");
  const project = await optionalProject(ctx, tenantId, input.projectId);
  if (input.taskId) {
    const task = await ctx.db.get(input.taskId);
    if (!task || task.tenantId !== tenantId || task.projectId !== project?._id) {
      throw itamError("BAD_REQUEST", "That task is not on the chosen project.");
    }
  }
  const notes = input.notes?.trim() ?? "";
  if (notes.length > NOTES_MAX) throw itamError("BAD_REQUEST", `Notes are at most ${NOTES_MAX} characters.`);
  const rate = access.modules.laborRateMinor;
  const currency = access.modules.laborCurrency;
  return {
    day: input.day,
    userId: person.userId,
    personId: person.personId,
    personName: person.name,
    projectId: project?._id,
    taskId: input.taskId,
    minutes: input.minutes,
    billable: input.billable,
    notes: notes || undefined,
    rateMinor: rate ?? undefined,
    currency: rate !== null && currency ? currency : undefined,
    costMinor: rate !== null && currency ? laborCostMinor(input.minutes, rate) : undefined,
  };
}

function clean<T extends Record<string, unknown>>(value: T) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

export const create = mutation({
  args: entryFields,
  handler: async (ctx, args) => {
    const access = await requireTime(ctx);
    const fields = await cleanEntry(ctx, access, args);
    const status = savedStatus(access.modules, args.submit === true);
    const now = Date.now();
    const entryId = await ctx.db.insert("timeEntries", {
      tenantId: access.company._id,
      ...clean(fields),
      status,
      ...(status === "submitted" ? { submittedAt: now } : {}),
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "time.logged",
      entityTable: "timeEntries",
      entityId: entryId,
      afterJson: JSON.stringify({ day: fields.day, minutes: fields.minutes, status, projectId: fields.projectId ?? null }),
    });
    if (status === "submitted") await notifySubmitted(ctx, access, "time entry", 1);
    return { entryId, status };
  },
});

export const update = mutation({
  args: { entryId: v.id("timeEntries"), ...entryFields },
  handler: async (ctx, { entryId, ...input }) => {
    const access = await requireTime(ctx);
    const entry = await requireEntry(ctx, access, "timeEntries", entryId);
    assertEditable(access, entry);
    const fields = await cleanEntry(ctx, access, input);
    const status = entry.status === "submitted" && !input.submit ? "submitted" : savedStatus(access.modules, input.submit === true);
    const now = Date.now();
    await ctx.db.replace(entry._id, {
      tenantId: entry.tenantId,
      ...clean(fields),
      status,
      ...(status === "submitted" ? { submittedAt: entry.submittedAt ?? now } : {}),
      createdByUserId: entry.createdByUserId,
      createdAt: entry.createdAt,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: entry.tenantId,
      actorUserId: access.user._id,
      action: "time.updated",
      entityTable: "timeEntries",
      entityId: entry._id,
      beforeJson: JSON.stringify({ day: entry.day, minutes: entry.minutes, status: entry.status }),
      afterJson: JSON.stringify({ day: fields.day, minutes: fields.minutes, status }),
    });
    if (status === "submitted" && entry.status !== "submitted") await notifySubmitted(ctx, access, "time entry", 1);
    return { entryId: entry._id, status };
  },
});

export const remove = mutation({
  args: { entryId: v.id("timeEntries") },
  handler: async (ctx, args) => {
    const access = await requireTime(ctx);
    const entry = await requireEntry(ctx, access, "timeEntries", args.entryId);
    assertEditable(access, entry);
    await ctx.db.delete(entry._id);
    await writeAudit(ctx, {
      tenantId: entry.tenantId,
      actorUserId: access.user._id,
      action: "time.removed",
      entityTable: "timeEntries",
      entityId: entry._id,
      beforeJson: JSON.stringify({ day: entry.day, minutes: entry.minutes, personName: entry.personName, status: entry.status }),
    });
    return { removed: true };
  },
});

export const decide = mutation({
  args: {
    entryIds: v.array(v.id("timeEntries")),
    decision: v.union(v.literal("submit"), v.literal("approve"), v.literal("reject"), v.literal("pay"), v.literal("reopen")),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireTime(ctx);
    if (args.entryIds.length === 0 || args.entryIds.length > 200) throw itamError("BAD_REQUEST", "Choose 1 to 200 entries.");
    const reason = args.reason?.trim().slice(0, 300);
    if (args.decision === "reject" && !reason) throw itamError("BAD_REQUEST", "Say why the entry is rejected.");
    let changed = 0;
    for (const entryId of args.entryIds) {
      const entry = await requireEntry(ctx, access, "timeEntries", entryId);
      const result = applyDecision(access, entry, args.decision);
      if (!result) continue;
      await ctx.db.patch(entry._id, {
        ...result.patch,
        ...(args.decision === "reject" ? { rejectReason: reason } : {}),
        updatedAt: Date.now(),
      });
      await writeAudit(ctx, {
        tenantId: entry.tenantId,
        actorUserId: access.user._id,
        action: `time.${result.status}`,
        entityTable: "timeEntries",
        entityId: entry._id,
        beforeJson: JSON.stringify({ status: entry.status }),
        afterJson: JSON.stringify({ status: result.status, ...(reason ? { reason } : {}) }),
      });
      if (args.decision === "approve") await notifyDecision(ctx, access, entryOwnerId(entry), "approved", `time on ${entry.day}`);
      if (result.status === "rejected") await notifyDecision(ctx, access, entryOwnerId(entry), "rejected", `time on ${entry.day}`, reason);
      changed += 1;
    }
    if (args.decision === "submit" && changed > 0) await notifySubmitted(ctx, access, changed === 1 ? "time entry" : "time entries", changed);
    return { changed };
  },
});
