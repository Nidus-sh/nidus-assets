import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { applyCharge, costSources } from "./lib/projectCosts";

const cursor = v.optional(v.union(v.string(), v.null()));
const revision = v.optional(v.number());
const lines = v.array(v.object({
  source: v.union(v.literal("invoices"), v.literal("assets"), v.literal("stock"), v.literal("mileage"), v.literal("expenses"), v.literal("labor")),
  currency: v.string(), amountMinor: v.number(), count: v.number(), missing: v.number(),
}));

// Also serves as the initial migration. Each transaction paginates one index.
export const sweep = internalMutation({
  args: { cursor, licenses: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<void> => {
    const opts = { cursor: args.cursor ?? null, numItems: 25 };
    const page = args.licenses ? await ctx.db.query("softwareLicenses").paginate(opts) : await ctx.db.query("projects").paginate(opts);
    for (const row of page.page) {
      if ("autoRenews" in row) await ctx.scheduler.runAfter(0, internal.rollups.seats, { id: row._id });
      else await ctx.scheduler.runAfter(0, internal.rollups.costs, { id: row._id });
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.rollups.sweep, { ...args, cursor: page.continueCursor });
    else if (!args.licenses) await ctx.scheduler.runAfter(0, internal.rollups.sweep, { licenses: true });
  },
});

export const seats = internalMutation({
  args: { id: v.id("softwareLicenses"), revision, cursor, count: v.optional(v.number()) },
  handler: async (ctx, args): Promise<void> => {
    const { id } = args;
    const license = await ctx.db.get(id);
    if (!license) return;
    const revision = license.seatRevision ?? 0;
    const resume = args.revision === revision;
    const page = await ctx.db.query("licenseSeats").withIndex("by_license", q => q.eq("licenseId", id))
      .paginate({ cursor: resume ? args.cursor ?? null : null, numItems: 500 });
    const count = (resume ? args.count ?? 0 : 0) + page.page.length;
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.rollups.seats, { id, revision, cursor: page.continueCursor, count });
    } else if (!license.seatCountVerified || license.seatsUsed !== count) {
      await ctx.db.patch(id, { seatsUsed: count, seatCountVerified: true });
    }
  },
});

export const costs = internalMutation({
  args: { id: v.id("projects"), revision, cursor, stage: v.optional(v.number()), lines: v.optional(lines) },
  handler: async (ctx, args): Promise<void> => {
    const { id } = args;
    const project = await ctx.db.get(id);
    if (!project) return;
    // A concurrent edit invalidates the entire partial sum. Never publish partial pages.
    const revision = project.costRevision ?? 0;
    const resume = args.revision === revision;
    const stage = resume ? args.stage ?? 0 : 0;
    const lines = resume ? args.lines ?? [] : [];
    const sources = costSources(ctx, id);
    const page = await sources[stage]!.paginate({ cursor: resume ? args.cursor ?? null : null, numItems: 100 });
    for (const row of page.page) {
      if (row.tenantId === project.tenantId) await applyCharge(ctx, lines, row, 1);
    }
    const next = page.isDone ? stage + 1 : stage;
    if (next < sources.length) {
      await ctx.scheduler.runAfter(0, internal.rollups.costs, {
        id, revision, lines, stage: next, cursor: page.isDone ? null : page.continueCursor,
      });
    } else {
      await ctx.db.patch(id, { costLines: lines });
    }
  },
});

// Price changes and invoice associations can affect more than one project.
export const related = internalMutation({
  args: { tenantId: v.id("tenants"), kind: v.union(v.literal("asset"), v.literal("invoice"), v.literal("stock")), target: v.string(), lastProject: v.optional(v.id("projects")), cursor },
  handler: async (ctx, args): Promise<void> => {
    const { tenantId, kind, target } = args;
    const opts = { cursor: args.cursor ?? null, numItems: 100 };
    const stockId = ctx.db.normalizeId("stockItems", target);
    if (kind === "stock" && !stockId) return;
    // Consecutive movements for the same project may span many pages.
    const page = kind === "stock"
      ? await ctx.db.query("stockMovements").withIndex("by_item_project",
          q => q.eq("stockItemId", stockId!).gt("projectId", undefined)).paginate(opts)
      : await ctx.db.query("projectLinks").withIndex("by_company_kind_target",
          q => q.eq("tenantId", tenantId).eq("kind", kind).eq("targetId", target)).paginate(opts);
    for (const id of new Set(page.page.map(row => row.projectId))) {
      if (!id || (kind === "stock" && args.lastProject === id)) continue;
      const project = await ctx.db.get(id);
      if (project?.tenantId !== tenantId) continue;
      await ctx.db.patch(id, { costRevision: (project.costRevision ?? 0) + 1 });
      await ctx.scheduler.runAfter(0, internal.rollups.costs, { id });
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.rollups.related, {
      ...args, cursor: page.continueCursor, lastProject: page.page.at(-1)?.projectId ?? args.lastProject,
    });
  },
});
