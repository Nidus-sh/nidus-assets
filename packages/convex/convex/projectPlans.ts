/**
 * AI-assisted IT project planning drafts (#222): checklist, timeline,
 * equipment list, assumptions, and per-currency budget for rollouts, office
 * moves, hardware refreshes, and other IT projects.
 *
 * Security & operational invariants:
 * - Enforces active company, `projects` module, `projects.read`/`projects.write`,
 *   project ownership (`ownerUserId` or `admin.access`), live location scope,
 *   and the separate `aiSettings.projectPlanning` opt-in across queries/mutations
 *   AND again in `loadForRun` before calling any AI provider.
 * - Stock balances and recorded asset/category prices are included ONLY when
 *   the caller's modules, role permissions (`inventory.read`, `assets.read`),
 *   and live location scope permit them.
 * - Outbound AI payloads NEVER contain employee names, emails, serial numbers,
 *   or out-of-scope locations, stock, or assets.
 * - Drafting, editing, retrying, and discarding NEVER create tasks, update
 *   project fields, assign staff, reserve equipment, or send notifications.
 * - Applying a plan requires explicit owner confirmation (`applyPlan`) and
 *   creates ONLY unchecked, unassigned tasks (plus optional confirmed project
 *   timeline/budget updates) — NEVER assigning staff, reserving equipment, or
 *   sending notifications.
 * - Provider failures and retries NEVER overwrite or lose manual edits or notes.
 */

import {
  NOTES_MAX,
  PROJECT_PLAN_BRIEF_MAX,
  PROJECT_PLAN_KINDS,
  PROJECT_PLAN_NOTES_MAX,
  PROJECT_TASKS_MAX,
  TASK_TITLE_MAX,
  buildEmptyProjectPlanDraft,
  isDay,
  isOwnedAsset,
  isoDate,
  sanitizeEditedProjectPlanDraft,
  summarizeProjectPlanBudget,
  validateMoney,
  type ProjectPlanDraft,
  type ProjectPlanKind,
  type ProjectPlanSnapshot,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { grantsForUser } from "./lib/access";
import { resolveAiFor } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules, requireFeature, type CompanyModules } from "./lib/features";
import { inScope, loadLocationScope, type LocationScope } from "./lib/locationScope";
import { projectInScope, requireProject } from "./lib/projects";
import { consumeRateLimits } from "./lib/rateLimit";

type Reader = QueryCtx | MutationCtx;

const STALE_RUN_MS = 5 * 60_000;
const RECENT_DRAFTS_CAP = 8;
const STOCK_SCAN_CAP = 200;
const STOCK_SNAPSHOT_CAP = 100;
const CATEGORY_SCAN_CAP = 60;
const ASSET_SCAN_CAP = 1000;

const projectPlanKindValidator = v.union(
  v.literal(PROJECT_PLAN_KINDS[0]),
  v.literal(PROJECT_PLAN_KINDS[1]),
  v.literal(PROJECT_PLAN_KINDS[2]),
  v.literal(PROJECT_PLAN_KINDS[3]),
);

function parseSnapshot(json: string): ProjectPlanSnapshot | null {
  try {
    return JSON.parse(json) as ProjectPlanSnapshot;
  } catch {
    return null;
  }
}

function parseDraft(json: string | undefined): ProjectPlanDraft | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as ProjectPlanDraft;
  } catch {
    return null;
  }
}

function parseAppliedSummary(json: string | undefined): {
  tasksCreated: number;
  timelineUpdated: boolean;
  budgetUpdated: boolean;
} | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as {
      tasksCreated: number;
      timelineUpdated: boolean;
      budgetUpdated: boolean;
    };
  } catch {
    return null;
  }
}

function canManageProjectPlan(
  project: Pick<Doc<"projects">, "ownerUserId" | "isArchived">,
  access: { user: { _id: Id<"users"> }; permissions: readonly string[] },
): boolean {
  if (project.isArchived) return false;
  if (!access.permissions.includes("projects.write")) return false;
  if (!project.ownerUserId) return true;
  return project.ownerUserId === access.user._id || access.permissions.includes("admin.access");
}

function assertCanManageProjectPlan(
  project: Pick<Doc<"projects">, "ownerUserId" | "isArchived">,
  access: { user: { _id: Id<"users"> }; permissions: readonly string[] },
) {
  if (project.isArchived) {
    throw itamError("BAD_REQUEST", "Restore this archived project before drafting or applying a plan.");
  }
  if (!access.permissions.includes("projects.write")) {
    throw itamError("FORBIDDEN", "Missing permission projects.write.");
  }
  if (project.ownerUserId && project.ownerUserId !== access.user._id && !access.permissions.includes("admin.access")) {
    throw itamError("FORBIDDEN", "Only the project owner or an admin can draft, edit, or apply plans on this project.");
  }
}

/**
 * Builds a sanitized planning snapshot of the project and the caller's
 * accessible stock and recorded asset/category prices. Strictly enforces
 * company, module, role permission, and location scope boundaries; never
 * includes employee names, emails, serial numbers, or out-of-scope records.
 */
async function buildProjectPlanSnapshot(
  ctx: Reader,
  args: {
    tenantId: Id<"tenants">;
    project: Doc<"projects">;
    modules: CompanyModules;
    permissions: readonly string[];
    scope: LocationScope;
    kind: ProjectPlanKind;
    brief: string;
    targetStartDay: string | null;
    targetDueDay: string | null;
    now: number;
  },
): Promise<{
  snapshot: ProjectPlanSnapshot;
  scopeLocationIds: Id<"locations">[] | undefined;
  includesInventory: boolean;
  includesAssets: boolean;
}> {
  const { tenantId, project, modules, permissions, scope, kind, brief, targetStartDay, targetDueDay, now } = args;
  const includesInventory = hasFeature(modules, "inventory") && permissions.includes("inventory.read");
  const includesAssets = permissions.includes("assets.read");

  const accessibleLocations: string[] = [];
  for (const locId of project.locationIds) {
    if (!inScope(scope, locId)) continue;
    const loc = await ctx.db.get(locId);
    if (loc && loc.tenantId === tenantId) {
      accessibleLocations.push(loc.name);
    }
  }

  const existingTasks = await ctx.db
    .query("projectTasks")
    .withIndex("by_project_and_sort", (q) => q.eq("projectId", project._id))
    .take(30);

  const categoryRows =
    includesAssets || includesInventory
      ? await ctx.db
          .query("categories")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
          .take(CATEGORY_SCAN_CAP)
      : [];
  const categoryNameById = new Map(categoryRows.map((c) => [c._id, c.name]));

  // Accessible stock catalog (strictly in-scope balances)
  const stockItems: ProjectPlanSnapshot["stockItems"] = [];
  if (includesInventory) {
    const rawStock = await ctx.db
      .query("stockItems")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(STOCK_SCAN_CAP);

    for (const item of rawStock) {
      const balances = await ctx.db
        .query("stockBalances")
        .withIndex("by_item", (q) => q.eq("stockItemId", item._id))
        .collect();
      let availableInStock = 0;
      for (const bal of balances) {
        if (bal.tenantId !== tenantId) continue;
        if (!inScope(scope, bal.locationId)) continue;
        availableInStock += Math.max(0, bal.quantity);
      }
      stockItems.push({
        stockItemId: item._id,
        sku: item.sku,
        name: item.name,
        unit: item.unit,
        categoryName: item.categoryId ? (categoryNameById.get(item.categoryId) ?? null) : null,
        availableInStock,
        unitCostMinor: item.unitCostMinor !== undefined ? item.unitCostMinor : null,
        currency: item.unitCostMinor !== undefined && item.unitCurrency ? item.unitCurrency.toUpperCase() : null,
      });
    }
    stockItems.sort((a, b) => b.availableInStock - a.availableInStock || a.name.localeCompare(b.name));
  }

  // Accessible asset categories + in-scope spare counts + recorded prices (no currency conversion)
  const categories: ProjectPlanSnapshot["categories"] = [];
  if (includesAssets) {
    const rawAssets = await ctx.db
      .query("assets")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(ASSET_SCAN_CAP);

    const spareByCategory = new Map<Id<"categories">, number>();
    const priceSumsByCategory = new Map<Id<"categories">, Map<string, { sum: number; count: number }>>();

    for (const asset of rawAssets) {
      if (!inScope(scope, asset.locationId)) continue;
      if (asset.status === "in_stock") {
        spareByCategory.set(asset.categoryId, (spareByCategory.get(asset.categoryId) ?? 0) + 1);
      }
      if (
        isOwnedAsset(asset.ownership) &&
        asset.purchaseCostMinor !== undefined &&
        asset.purchaseCostMinor > 0 &&
        asset.purchaseCurrency
      ) {
        const curr = asset.purchaseCurrency.toUpperCase();
        let perCurr = priceSumsByCategory.get(asset.categoryId);
        if (!perCurr) {
          perCurr = new Map();
          priceSumsByCategory.set(asset.categoryId, perCurr);
        }
        const entry = perCurr.get(curr) ?? { sum: 0, count: 0 };
        entry.sum += asset.purchaseCostMinor;
        entry.count += 1;
        perCurr.set(curr, entry);
      }
    }

    for (const cat of categoryRows) {
      const perCurr = priceSumsByCategory.get(cat._id);
      let recordedAssetAvgCostMinor: number | null = null;
      let recordedAssetAvgCurrency: string | null = null;
      let recordedAssetPriceCount = 0;
      if (perCurr && perCurr.size > 0) {
        const dominant = [...perCurr.entries()].sort(
          (a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]),
        )[0]!;
        recordedAssetAvgCurrency = dominant[0];
        recordedAssetPriceCount = dominant[1].count;
        recordedAssetAvgCostMinor = Math.round(dominant[1].sum / dominant[1].count);
      }
      const replacement = cat.refreshPolicy?.replacement;
      categories.push({
        categoryId: cat._id,
        name: cat.name,
        kind: cat.kind,
        spareAssetsInScope: spareByCategory.get(cat._id) ?? 0,
        replacementCostMinor: replacement ? replacement.amountMinor : null,
        replacementCurrency: replacement ? replacement.currency.toUpperCase() : null,
        recordedAssetAvgCostMinor,
        recordedAssetAvgCurrency,
        recordedAssetPriceCount,
      });
    }
    categories.sort((a, b) => a.name.localeCompare(b.name));
  }

  const scopeLocationIds = scope.all ? undefined : ([...scope.ids].sort() as Id<"locations">[]);

  const snapshot: ProjectPlanSnapshot = {
    generatedDay: isoDate(now),
    kind,
    brief,
    targetStartDay,
    targetDueDay,
    project: {
      projectId: project._id,
      name: project.name,
      code: project.code ?? null,
      status: project.status,
      startDay: project.startDay ?? null,
      dueDay: project.dueDay ?? null,
      costCenter: project.costCenter ?? null,
      budgetMinor: project.budgetMinor ?? null,
      budgetCurrency: project.budgetCurrency ?? null,
      accessibleLocations,
      existingTaskCount: existingTasks.length,
      existingTaskTitles: existingTasks.map((t) => t.title),
      hasProjectTasksModule: hasFeature(modules, "projectTasks"),
      hasProjectCostsModule: hasFeature(modules, "projectCosts"),
    },
    accessSummary: {
      includesInventory,
      includesAssets,
      locationScoped: !scope.all,
      accessibleLocationCount: scope.all ? null : scope.ids.size,
    },
    stockItems: stockItems.slice(0, STOCK_SNAPSHOT_CAP),
    categories,
  };

  return { snapshot, scopeLocationIds, includesInventory, includesAssets };
}

function presentDraftSummary(row: Doc<"projectPlanDrafts">) {
  const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
  const draft = parseDraft(row.editedDraftJson);
  return {
    id: row._id,
    kind: row.kind,
    brief: row.brief,
    status: stale ? ("failed" as const) : row.status,
    readBy: row.readBy ?? null,
    error: stale ? "AI project planning did not finish. Your manual draft and notes are unchanged." : (row.error ?? null),
    editedByOwner: row.editedByOwner,
    taskCount: draft?.tasks.length ?? 0,
    equipmentCount: draft?.equipment.length ?? 0,
    appliedAt: row.appliedAt ?? null,
    discardedAt: row.discardedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function formatTaskNotesForProject(task: ProjectPlanDraft["tasks"][number]): string | undefined {
  const parts: string[] = [];
  if (task.phase) parts.push(`[${task.phase}]`);
  if (task.notes) parts.push(task.notes);
  if (task.dateAssumption) parts.push(`Date assumption: ${task.dateAssumption}`);
  const joined = parts.join("\n").trim();
  return joined ? joined.slice(0, NOTES_MAX) : undefined;
}

/* ---------------------------------- queries --------------------------------- */

export const status = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.read");
    const tenantId = access.company._id;
    const project = await requireProject(ctx, access, args.projectId);
    const ai = await resolveAiFor(ctx, tenantId, "projectPlanning");

    const rows = await ctx.db
      .query("projectPlanDrafts")
      .withIndex("by_company_project_created", (q) => q.eq("tenantId", tenantId).eq("projectId", project._id))
      .order("desc")
      .take(RECENT_DRAFTS_CAP);

    const recentDrafts = rows.map(presentDraftSummary);
    return {
      enabled: ai.enabled,
      disabledReason: ai.enabled ? null : ai.reason,
      provider: ai.enabled ? ai.call.provider : null,
      model: ai.enabled ? ai.call.model : null,
      canManage: canManageProjectPlan(project, access),
      isArchived: project.isArchived,
      hasProjectTasks: hasFeature(access.modules, "projectTasks"),
      hasProjectCosts: hasFeature(access.modules, "projectCosts"),
      latestDraft: recentDrafts[0] ?? null,
      recentDrafts,
    };
  },
});

export const get = query({
  args: { draftId: v.id("projectPlanDrafts") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.read");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.draftId), tenantId, "Project plan draft was not found.");
    const project = await requireProject(ctx, access, row.projectId);

    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    const snapshot = parseSnapshot(row.snapshotJson);
    const aiDraft = parseDraft(row.aiDraftJson);
    const editedDraft = parseDraft(row.editedDraftJson);
    const budgetSummary = editedDraft ? summarizeProjectPlanBudget(editedDraft.equipment) : null;

    const appliedBy = row.appliedByUserId ? await ctx.db.get(row.appliedByUserId) : null;
    const discardedBy = row.discardedByUserId ? await ctx.db.get(row.discardedByUserId) : null;

    return {
      id: row._id,
      projectId: row.projectId,
      kind: row.kind,
      brief: row.brief,
      targetStartDay: row.targetStartDay ?? null,
      targetDueDay: row.targetDueDay ?? null,
      status: stale ? ("failed" as const) : row.status,
      readBy: row.readBy ?? null,
      error: stale ? "AI project planning did not finish. Your manual draft and notes are unchanged." : (row.error ?? null),
      snapshot,
      aiDraft,
      editedDraft,
      budgetSummary,
      editedByOwner: row.editedByOwner,
      manualNotes: row.manualNotes ?? "",
      canManage: canManageProjectPlan(project, access),
      hasProjectTasks: hasFeature(access.modules, "projectTasks"),
      hasProjectCosts: hasFeature(access.modules, "projectCosts"),
      appliedAt: row.appliedAt ?? null,
      appliedByName: appliedBy && appliedBy.tenantId === tenantId ? appliedBy.displayName : null,
      appliedSummary: parseAppliedSummary(row.appliedSummaryJson),
      discardedAt: row.discardedAt ?? null,
      discardedByName: discardedBy && discardedBy.tenantId === tenantId ? discardedBy.displayName : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  },
});

/* --------------------------------- mutations -------------------------------- */

/**
 * Starts a project plan draft for a rollout, office move, hardware refresh,
 * or other IT project. When `generateWithAi` is true, runs the company's
 * configured AI provider under the separate `projectPlanning` opt-in; when
 * false, creates an immediately editable manual plan draft.
 */
export const start = mutation({
  args: {
    projectId: v.id("projects"),
    kind: projectPlanKindValidator,
    brief: v.string(),
    targetStartDay: v.optional(v.string()),
    targetDueDay: v.optional(v.string()),
    generateWithAi: v.boolean(),
    manualNotes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const tenantId = access.company._id;
    const project = await requireProject(ctx, access, args.projectId);
    assertCanManageProjectPlan(project, access);

    const brief = args.brief.trim();
    if (!brief) {
      throw itamError("BAD_REQUEST", "Describe the rollout, move, or refresh before drafting a plan.");
    }
    if (brief.length > PROJECT_PLAN_BRIEF_MAX) {
      throw itamError("BAD_REQUEST", `Project plan brief is at most ${PROJECT_PLAN_BRIEF_MAX} characters.`);
    }

    const targetStartDay = args.targetStartDay?.trim() || null;
    const targetDueDay = args.targetDueDay?.trim() || null;
    if (targetStartDay && !isDay(targetStartDay)) {
      throw itamError("BAD_REQUEST", "Target start date must be a real day.");
    }
    if (targetDueDay && !isDay(targetDueDay)) {
      throw itamError("BAD_REQUEST", "Target due date must be a real day.");
    }
    if (targetStartDay && targetDueDay && targetDueDay < targetStartDay) {
      throw itamError("BAD_REQUEST", "Target due date cannot be before the start date.");
    }

    const now = Date.now();
    let readBy: string | undefined;
    if (args.generateWithAi) {
      const ai = await resolveAiFor(ctx, tenantId, "projectPlanning");
      if (!ai.enabled) {
        throw itamError("FORBIDDEN", ai.reason);
      }
      const recentDrafts = await ctx.db
        .query("projectPlanDrafts")
        .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
        .order("desc")
        .take(5);
      const runningMatch = recentDrafts.find(
        (d) =>
          d.status === "running" &&
          now - d.updatedAt < STALE_RUN_MS &&
          d.projectId === project._id &&
          d.requestedByUserId === access.user._id,
      );
      if (runningMatch) {
        return { draftId: runningMatch._id };
      }
      const limitMessage = "Too many AI project plan requests in a short time. Wait a minute and try again.";
      const limit = await consumeRateLimits(
        ctx,
        [
          { key: `project-plan:user:${access.user._id}`, windowMs: 60_000, max: 6, message: limitMessage },
          { key: `project-plan:company:${tenantId}`, windowMs: 60_000, max: 20, message: limitMessage },
        ],
        1,
      );
      if (!limit.ok) {
        throw itamError("BAD_REQUEST", limit.message);
      }
      readBy = `${ai.call.provider}:${ai.call.model}`;
    }

    const { snapshot, scopeLocationIds, includesInventory, includesAssets } = await buildProjectPlanSnapshot(ctx, {
      tenantId,
      project,
      modules: access.modules,
      permissions: access.permissions,
      scope: access.scope,
      kind: args.kind,
      brief,
      targetStartDay,
      targetDueDay,
      now,
    });

    const initialDraft = buildEmptyProjectPlanDraft(snapshot);
    const cleanedNotes = args.manualNotes?.trim().slice(0, PROJECT_PLAN_NOTES_MAX) || undefined;

    const draftId = await ctx.db.insert("projectPlanDrafts", {
      tenantId,
      projectId: project._id,
      requestedByUserId: access.user._id,
      kind: args.kind,
      brief,
      ...(targetStartDay ? { targetStartDay } : {}),
      ...(targetDueDay ? { targetDueDay } : {}),
      status: args.generateWithAi ? "running" : "draft",
      ...(readBy ? { readBy } : {}),
      snapshotJson: JSON.stringify(snapshot),
      editedDraftJson: JSON.stringify(initialDraft),
      editedByOwner: false,
      ...(cleanedNotes ? { manualNotes: cleanedNotes } : {}),
      ...(scopeLocationIds ? { scopeLocationIds } : {}),
      includesInventory,
      includesAssets,
      createdAt: now,
      updatedAt: now,
    });

    if (args.generateWithAi) {
      await ctx.scheduler.runAfter(0, internal.projectPlansAnalyze.run, { draftId });
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "projects.plan_draft_started",
      entityTable: "projectPlanDrafts",
      entityId: draftId,
      afterJson: JSON.stringify({
        projectId: project._id,
        kind: args.kind,
        generateWithAi: args.generateWithAi,
        includesInventory,
        includesAssets,
        ...(readBy ? { readBy } : {}),
      }),
    });

    return { draftId };
  },
});

/**
 * Retries AI plan drafting on an existing draft while preserving all manual
 * edits (`editedDraftJson` when `editedByOwner` is true) and manual notes.
 */
export const retryAi = mutation({
  args: { draftId: v.id("projectPlanDrafts") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.draftId), tenantId, "Project plan draft was not found.");
    const project = await requireProject(ctx, access, row.projectId);
    assertCanManageProjectPlan(project, access);

    if (row.status === "applied" || row.status === "discarded") {
      throw itamError("CONFLICT", "Cannot retry AI on an applied or discarded plan draft.");
    }
    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    if (row.status === "running" && !stale) {
      throw itamError("CONFLICT", "AI project planning is already running for this draft.");
    }

    const ai = await resolveAiFor(ctx, tenantId, "projectPlanning");
    if (!ai.enabled) {
      throw itamError("FORBIDDEN", ai.reason);
    }

    const limitMessage = "Too many AI project plan requests in a short time. Wait a minute and try again.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `project-plan:user:${access.user._id}`, windowMs: 60_000, max: 6, message: limitMessage },
        { key: `project-plan:company:${tenantId}`, windowMs: 60_000, max: 20, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    const now = Date.now();
    const { snapshot, scopeLocationIds, includesInventory, includesAssets } = await buildProjectPlanSnapshot(ctx, {
      tenantId,
      project,
      modules: access.modules,
      permissions: access.permissions,
      scope: access.scope,
      kind: row.kind,
      brief: row.brief,
      targetStartDay: row.targetStartDay ?? null,
      targetDueDay: row.targetDueDay ?? null,
      now,
    });
    const readBy = `${ai.call.provider}:${ai.call.model}`;

    // Preserve editedDraftJson, editedByOwner, and manualNotes!
    await ctx.db.patch(row._id, {
      requestedByUserId: access.user._id,
      status: "running",
      readBy,
      error: undefined,
      snapshotJson: JSON.stringify(snapshot),
      scopeLocationIds,
      includesInventory,
      includesAssets,
      updatedAt: now,
    });

    await ctx.scheduler.runAfter(0, internal.projectPlansAnalyze.run, { draftId: row._id });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "projects.plan_draft_retried",
      entityTable: "projectPlanDrafts",
      entityId: row._id,
      afterJson: JSON.stringify({ projectId: project._id, readBy }),
    });

    return { draftId: row._id };
  },
});

/**
 * Saves the project owner's manual edits to the draft checklist, timeline,
 * equipment list, assumptions, risks, and notes. Always works even when AI is
 * off or failed, and NEVER creates tasks, assigns staff, reserves equipment,
 * or sends notifications.
 */
export const saveDraft = mutation({
  args: {
    draftId: v.id("projectPlanDrafts"),
    draftJson: v.string(),
    manualNotes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.draftId), tenantId, "Project plan draft was not found.");
    const project = await requireProject(ctx, access, row.projectId);
    assertCanManageProjectPlan(project, access);

    if (row.status === "applied" || row.status === "discarded") {
      throw itamError("CONFLICT", "This plan draft is already closed and cannot be edited.");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(args.draftJson);
    } catch {
      throw itamError("BAD_REQUEST", "Plan draft payload is not valid JSON.");
    }

    const snapshot = parseSnapshot(row.snapshotJson);
    const cleaned = sanitizeEditedProjectPlanDraft(parsed, snapshot);
    if (!cleaned.ok) {
      throw itamError("BAD_REQUEST", cleaned.error);
    }

    const nextNotes =
      args.manualNotes !== undefined
        ? args.manualNotes.trim().slice(0, PROJECT_PLAN_NOTES_MAX) || undefined
        : row.manualNotes;

    await ctx.db.patch(row._id, {
      editedDraftJson: JSON.stringify(cleaned.draft),
      editedByOwner: true,
      manualNotes: nextNotes,
      updatedAt: Date.now(),
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "projects.plan_draft_edited",
      entityTable: "projectPlanDrafts",
      entityId: row._id,
      afterJson: JSON.stringify({
        projectId: project._id,
        tasks: cleaned.draft.tasks.length,
        equipment: cleaned.draft.equipment.length,
      }),
    });

    return { ok: true };
  },
});

/** Explicitly copies the AI draft into the editor while keeping manualNotes intact. */
export const applyAiDraft = mutation({
  args: { draftId: v.id("projectPlanDrafts") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.draftId), tenantId, "Project plan draft was not found.");
    const project = await requireProject(ctx, access, row.projectId);
    assertCanManageProjectPlan(project, access);

    if (row.status === "applied" || row.status === "discarded") {
      throw itamError("CONFLICT", "This plan draft is already closed.");
    }
    if (!row.aiDraftJson) {
      throw itamError("BAD_REQUEST", "No AI draft is available to apply.");
    }

    await ctx.db.patch(row._id, {
      editedDraftJson: row.aiDraftJson,
      editedByOwner: false,
      updatedAt: Date.now(),
    });

    return { ok: true };
  },
});

/**
 * Discards a project plan draft without creating any tasks, modifying the
 * project, assigning staff, reserving equipment, or sending notifications.
 */
export const discard = mutation({
  args: { draftId: v.id("projectPlanDrafts") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.draftId), tenantId, "Project plan draft was not found.");
    const project = await requireProject(ctx, access, row.projectId);
    assertCanManageProjectPlan(project, access);

    if (row.status === "applied") {
      throw itamError("CONFLICT", "An applied plan draft cannot be discarded.");
    }
    if (row.status === "discarded") {
      return { ok: true };
    }

    const now = Date.now();
    await ctx.db.patch(row._id, {
      status: "discarded",
      discardedAt: now,
      discardedByUserId: access.user._id,
      updatedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "projects.plan_draft_discarded",
      entityTable: "projectPlanDrafts",
      entityId: row._id,
      afterJson: JSON.stringify({ projectId: project._id }),
    });

    return { ok: true };
  },
});

/**
 * Explicit owner confirmation gate to apply a reviewed plan draft to the
 * project. Creates ONLY unchecked, unassigned tasks (when `createTasks` is
 * true) and optionally updates project timeline/budget. NEVER assigns staff,
 * reserves equipment, modifies stock, or sends notifications.
 */
export const applyPlan = mutation({
  args: {
    draftId: v.id("projectPlanDrafts"),
    createTasks: v.boolean(),
    applyTimeline: v.boolean(),
    applyBudget: v.boolean(),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.draftId), tenantId, "Project plan draft was not found.");
    const project = await requireProject(ctx, access, row.projectId);
    assertCanManageProjectPlan(project, access);

    if (row.status === "applied") {
      throw itamError("CONFLICT", "This plan draft was already applied.");
    }
    if (row.status === "discarded") {
      throw itamError("CONFLICT", "This plan draft was discarded and cannot be applied.");
    }
    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    if (row.status === "running" && !stale) {
      throw itamError("CONFLICT", "Wait for AI drafting to finish before applying the plan.");
    }
    if (!args.createTasks && !args.applyTimeline && !args.applyBudget) {
      throw itamError("BAD_REQUEST", "Select at least one change to apply (tasks, timeline, or budget).");
    }

    const rawDraft = parseDraft(row.editedDraftJson);
    const snapshot = parseSnapshot(row.snapshotJson);
    const sanitized = sanitizeEditedProjectPlanDraft(rawDraft, snapshot);
    if (!sanitized.ok) {
      throw itamError("BAD_REQUEST", sanitized.error);
    }
    const draft = sanitized.draft;

    const now = Date.now();
    let tasksCreated = 0;
    let timelineUpdated = false;
    let budgetUpdated = false;

    if (args.createTasks) {
      if (!hasFeature(access.modules, "projectTasks")) {
        throw itamError("FORBIDDEN", "Project tasks is turned off for this company.");
      }
      if (draft.tasks.length === 0) {
        throw itamError("BAD_REQUEST", "Add at least one checklist task before creating tasks.");
      }
      const existingTasks = await ctx.db
        .query("projectTasks")
        .withIndex("by_project_and_sort", (q) => q.eq("projectId", project._id))
        .order("desc")
        .take(PROJECT_TASKS_MAX);
      if (existingTasks.length + draft.tasks.length > PROJECT_TASKS_MAX) {
        throw itamError(
          "BAD_REQUEST",
          `Creating ${draft.tasks.length} tasks would exceed the ${PROJECT_TASKS_MAX}-task limit on this project.`,
        );
      }

      let nextSort = (existingTasks[0]?.sortKey ?? 0) + 1;
      for (const task of draft.tasks) {
        const title = task.title.trim().replace(/\s+/g, " ").slice(0, TASK_TITLE_MAX);
        if (!title) continue;
        const notes = formatTaskNotesForProject(task);
        // Intentionally omit assigneeUserId / assigneePersonId and NEVER create notifications or equipment reservations!
        await ctx.db.insert("projectTasks", {
          tenantId,
          projectId: project._id,
          title,
          ...(notes ? { notes } : {}),
          ...(task.dueDay && isDay(task.dueDay) ? { dueDay: task.dueDay } : {}),
          done: false,
          sortKey: nextSort++,
          createdByUserId: access.user._id,
          createdAt: now,
          updatedAt: now,
        });
        tasksCreated += 1;
      }
    }

    const projectPatch: Partial<Doc<"projects">> = {};
    if (args.applyTimeline) {
      if (!draft.startDay && !draft.dueDay) {
        throw itamError("BAD_REQUEST", "Set a start or due date on the plan before updating the project timeline.");
      }
      if (draft.startDay && draft.dueDay && draft.dueDay < draft.startDay) {
        throw itamError("BAD_REQUEST", "Project due date cannot be before the start date.");
      }
      if (draft.startDay) projectPatch.startDay = draft.startDay;
      if (draft.dueDay) projectPatch.dueDay = draft.dueDay;
      timelineUpdated = true;
    }

    if (args.applyBudget) {
      if (!hasFeature(access.modules, "projectCosts")) {
        throw itamError("FORBIDDEN", "Project costs and budgets is turned off for this company.");
      }
      const budget = summarizeProjectPlanBudget(draft.equipment);
      if (budget.mixedCurrencies) {
        throw itamError(
          "BAD_REQUEST",
          "Cannot set one project budget from equipment in multiple currencies. Align equipment currencies or set the budget manually.",
        );
      }
      if (!budget.suggestedProjectBudget) {
        throw itamError(
          "BAD_REQUEST",
          "Add at least one priced equipment item before applying a project budget.",
        );
      }
      const moneyErr = validateMoney(budget.suggestedProjectBudget.amountMinor, budget.suggestedProjectBudget.currency);
      if (moneyErr) {
        throw itamError("BAD_REQUEST", moneyErr.replace("Purchase cost", "Budget"));
      }
      projectPatch.budgetMinor = budget.suggestedProjectBudget.amountMinor;
      projectPatch.budgetCurrency = budget.suggestedProjectBudget.currency;
      budgetUpdated = true;
    }

    if (timelineUpdated || budgetUpdated) {
      await ctx.db.patch(project._id, {
        ...projectPatch,
        updatedAt: now,
      });
    }

    const appliedSummary = { tasksCreated, timelineUpdated, budgetUpdated };
    await ctx.db.patch(row._id, {
      status: "applied",
      appliedAt: now,
      appliedByUserId: access.user._id,
      appliedSummaryJson: JSON.stringify(appliedSummary),
      updatedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "projects.plan_applied",
      entityTable: "projects",
      entityId: project._id,
      afterJson: JSON.stringify({
        draftId: row._id,
        ...appliedSummary,
      }),
    });

    return { ok: true, ...appliedSummary };
  },
});

/* ------------------------------ internal worker ----------------------------- */

/**
 * Re-verifies active company, `projects` (and `inventory` if included) modules,
 * project existence & owner/admin access, requester's live permissions, live
 * location scope (including stock/asset scope captured in the snapshot), and
 * the separate `projectPlanning` AI opt-in immediately before sharing sanitized
 * data with any AI provider.
 */
export const loadForRun = internalQuery({
  args: { draftId: v.id("projectPlanDrafts") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.draftId);
    if (!row || row.status !== "running") return null;

    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "This company is suspended.", snapshotJson: null };
    }
    const modules = await loadModules(ctx, row.tenantId);
    if (!hasFeature(modules, "projects")) {
      return { ai: null, aiDisabledReason: "Projects is turned off for this company.", snapshotJson: null };
    }
    if (row.includesInventory && !hasFeature(modules, "inventory")) {
      return {
        ai: null,
        aiDisabledReason: "Inventory was turned off while this plan was queued. Start the draft again.",
        snapshotJson: null,
      };
    }

    const requester = await ctx.db.get(row.requestedByUserId);
    if (
      !requester ||
      requester.tenantId !== row.tenantId ||
      requester.isArchived ||
      !requester.accountEnabled ||
      requester.lifecycle !== "active"
    ) {
      return { ai: null, aiDisabledReason: "The requesting account is no longer active.", snapshotJson: null };
    }

    const { permissions } = await grantsForUser(ctx, requester);
    if (!permissions.includes("projects.write")) {
      return {
        ai: null,
        aiDisabledReason: "The requesting user no longer has permission to draft project plans.",
        snapshotJson: null,
      };
    }
    if (row.includesInventory && !permissions.includes("inventory.read")) {
      return {
        ai: null,
        aiDisabledReason: "Inventory access changed while this plan was queued. Start the draft again.",
        snapshotJson: null,
      };
    }
    if (row.includesAssets && !permissions.includes("assets.read")) {
      return {
        ai: null,
        aiDisabledReason: "Asset access changed while this plan was queued. Start the draft again.",
        snapshotJson: null,
      };
    }

    const project = await ctx.db.get(row.projectId);
    if (!project || project.tenantId !== row.tenantId || project.isArchived) {
      return { ai: null, aiDisabledReason: "Project was not found or was archived.", snapshotJson: null };
    }
    if (project.ownerUserId && project.ownerUserId !== requester._id && !permissions.includes("admin.access")) {
      return {
        ai: null,
        aiDisabledReason: "Project ownership changed while this plan was queued.",
        snapshotJson: null,
      };
    }

    const scope = await loadLocationScope(ctx, { user: requester, permissions });
    if (!projectInScope(scope, project)) {
      return {
        ai: null,
        aiDisabledReason: "This project is no longer inside the requesting user's location scope.",
        snapshotJson: null,
      };
    }

    // Verify location scope did not narrow after stock/asset data was snapshotted.
    if (row.includesInventory || row.includesAssets) {
      if (!row.scopeLocationIds) {
        if (!scope.all) {
          return {
            ai: null,
            aiDisabledReason: "Location restrictions changed while this plan was queued. Start the draft again.",
            snapshotJson: null,
          };
        }
      } else if (!scope.all) {
        for (const locId of row.scopeLocationIds) {
          if (!scope.ids.has(locId)) {
            return {
              ai: null,
              aiDisabledReason: "Location restrictions changed while this plan was queued. Start the draft again.",
              snapshotJson: null,
            };
          }
        }
      }
    }

    const ai = await resolveAiFor(ctx, row.tenantId, "projectPlanning");
    if (!ai.enabled) {
      return { ai: null, aiDisabledReason: ai.reason, snapshotJson: null };
    }
    if (row.readBy !== `${ai.call.provider}:${ai.call.model}`) {
      return {
        ai: null,
        aiDisabledReason: "The AI provider or model changed. Start the draft again.",
        snapshotJson: null,
      };
    }

    return {
      ai: ai.call,
      aiDisabledReason: null,
      snapshotJson: row.snapshotJson,
    };
  },
});

/**
 * Persists the normalized AI plan draft or provider error. NEVER overwrites
 * `editedDraftJson` when `editedByOwner === true`, and NEVER touches manual
 * edits or notes on failure.
 */
export const finishRun = internalMutation({
  args: {
    draftId: v.id("projectPlanDrafts"),
    aiDraftJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.draftId);
    if (!row || row.status !== "running") return;

    const now = Date.now();
    if (!args.aiDraftJson) {
      await ctx.db.patch(row._id, {
        status: "failed",
        error: (args.error ?? "AI project planning failed. Your manual draft and notes are unchanged.").slice(0, 300),
        updatedAt: now,
      });
      return;
    }

    await ctx.db.patch(row._id, {
      status: "ready",
      aiDraftJson: args.aiDraftJson,
      ...(!row.editedByOwner ? { editedDraftJson: args.aiDraftJson } : {}),
      error: undefined,
      updatedAt: now,
    });
  },
});
