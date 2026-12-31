import { applyCharge, costSources } from "./lib/projectCosts";
/**
 * Projects (#87), their links to assets, invoices, tickets and stock (#88),
 * tasks (#89), and cost roll-up with budget (#94). Every function needs the
 * Projects module on (Administration → Features); tasks and costs need their
 * own module too. Location scope: a scoped person sees a project when one of
 * its locations is theirs.
 */
import {
  cleanExtraFields,
  costCenterKey,
  costTotals,
  isDay,
  normalizeCostCenter,
  normalizeProjectCode,
  normalizeTicketingProvider,
  PROJECT_DESCRIPTION_MAX,
  PROJECT_LOCATIONS_MAX,
  PROJECT_MEMBERS_MAX,
  PROJECT_NAME_MAX,
  PROJECT_TASKS_MAX,
  projectCodeError,
  projectIsOpen,
  TASK_TITLE_MAX,
  TICKETING_PROVIDER_LABELS,
  NOTES_MAX,
  validateMoney,
  type CostLine,
  type ProjectStatus,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { invoiceVisible } from "./invoices";
import { mutation } from "./lib/costMutations";
import { holderLabel } from "./lib/assignees";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { assertFeature, hasFeature, loadModules, requireFeature, type CompanyModules } from "./lib/features";
import { inScope, type LocationScope } from "./lib/locationScope";
import { personName, projectInScope, projectSearchText, requireProject } from "./lib/projects";
import { extraField, projectAssetRole, projectLinkKind, projectStatus } from "./validators";

type Reader = QueryCtx | MutationCtx;

const LIST_LIMIT = 500;
const memberInput = v.object({ userId: v.optional(v.id("users")), personId: v.optional(v.id("directoryPeople")) });

/* ---------------------------------- reads ---------------------------------- */

/** Projects list (#87): filters by status, owner, location, cost center, and text. */
export const list = query({
  args: {
    search: v.optional(v.string()),
    status: v.optional(v.union(projectStatus, v.literal("open"))),
    ownerUserId: v.optional(v.id("users")),
    locationId: v.optional(v.id("locations")),
    costCenter: v.optional(v.string()),
    mine: v.optional(v.boolean()),
    includeArchived: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.read");
    const tenantId = access.company._id;
    const search = args.search?.trim();
    let rows: Doc<"projects">[];
    if (search) {
      rows = await ctx.db
        .query("projects")
        .withSearchIndex("search_text", (q) => {
          const base = q.search("searchText", search).eq("tenantId", tenantId);
          return args.includeArchived ? base : base.eq("isArchived", false);
        })
        .take(LIST_LIMIT);
    } else {
      rows = await ctx.db
        .query("projects")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .order("desc")
        .take(LIST_LIMIT);
      if (args.includeArchived) {
        rows.push(
          ...(await ctx.db
            .query("projects")
            .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
            .order("desc")
            .take(LIST_LIMIT)),
        );
      }
    }
    const costCenter = args.costCenter ? costCenterKey(args.costCenter) : null;
    const userId = access.user._id;
    const filtered = rows.filter((row) => {
      if (!projectInScope(access.scope, row)) return false;
      if (args.status === "open" && !projectIsOpen(row.status)) return false;
      if (args.status && args.status !== "open" && row.status !== args.status) return false;
      if (args.ownerUserId && row.ownerUserId !== args.ownerUserId) return false;
      if (args.locationId && !row.locationIds.includes(args.locationId)) return false;
      if (costCenter && costCenterKey(row.costCenter ?? "") !== costCenter) return false;
      if (args.mine && row.ownerUserId !== userId && !row.members.some((member) => member.userId === userId)) return false;
      return true;
    });
    const tasksOn = hasFeature(access.modules, "projectTasks");
    const projects = [];
    for (const row of filtered) {
      const owner = row.ownerUserId ? await ctx.db.get(row.ownerUserId) : null;
      let openTasks: number | null = null;
      if (tasksOn) {
        const tasks = await ctx.db
          .query("projectTasks")
          .withIndex("by_project_and_sort", (q) => q.eq("projectId", row._id))
          .take(PROJECT_TASKS_MAX);
        openTasks = tasks.filter((task) => !task.done).length;
      }
      projects.push({
        id: row._id,
        name: row.name,
        code: row.code ?? null,
        status: row.status,
        ownerName: owner && owner.tenantId === tenantId ? owner.displayName : null,
        startDay: row.startDay ?? null,
        dueDay: row.dueDay ?? null,
        costCenter: row.costCenter ?? null,
        locationCount: row.locationIds.length,
        memberCount: row.members.length,
        openTasks,
        isArchived: row.isArchived,
        updatedAt: row.updatedAt,
      });
    }
    projects.sort((left, right) => statusRank(left.status) - statusRank(right.status) || right.updatedAt - left.updatedAt);
    return {
      projects,
      capped: rows.length >= LIST_LIMIT,
      canCreate: access.permissions.includes("projects.write"),
      costCenters: [...new Set(rows.map((row) => row.costCenter).filter((value): value is string => Boolean(value)))].sort(),
    };
  },
});

function statusRank(status: ProjectStatus) {
  return ["active", "planned", "on_hold", "done", "cancelled"].indexOf(status);
}

/**
 * Open projects for a picker (trip, time, stock issue). Anyone who may log
 * entries can pick a project, so this needs only the module, not projects.read.
 */
export const options = query({
  args: { includeProjectId: v.optional(v.id("projects")) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects");
    const rows = await ctx.db
      .query("projects")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", access.company._id).eq("isArchived", false))
      .take(LIST_LIMIT);
    const options = rows
      .filter((row) => projectInScope(access.scope, row) && (projectIsOpen(row.status) || row._id === args.includeProjectId))
      .map((row) => ({ id: row._id, name: row.name, code: row.code ?? null }))
      .sort((left, right) => left.name.localeCompare(right.name));
    return { options };
  },
});

/** One project with everything its page shows. */
export const get = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.read");
    const tenantId = access.company._id;
    const project = await requireProject(ctx, access, args.projectId);
    const owner = project.ownerUserId ? await ctx.db.get(project.ownerUserId) : null;
    const members = [];
    for (const member of project.members) {
      const label = await holderLabel(ctx, tenantId, member.userId, member.personId);
      members.push({
        userId: member.userId ?? null,
        personId: member.personId ?? null,
        name: label?.name ?? "Unknown person",
        kind: label?.kind ?? "directory",
      });
    }
    const locations = [];
    for (const locationId of project.locationIds) {
      const location = await ctx.db.get(locationId);
      if (location && location.tenantId === tenantId) {
        locations.push({ id: location._id, name: location.name, path: location.path });
      }
    }
    const createdBy = project.createdByUserId ? await ctx.db.get(project.createdByUserId) : null;
    const activity = await ctx.db
      .query("auditEvents")
      .withIndex("by_company_and_entity", (q) => q.eq("tenantId", tenantId).eq("entityTable", "projects").eq("entityId", project._id))
      .order("desc")
      .take(30);
    const activityRows = [];
    for (const event of activity) {
      const actor = event.actorUserId ? await ctx.db.get(event.actorUserId) : null;
      activityRows.push({
        id: event._id,
        action: event.action,
        actorName: actor && actor.tenantId === tenantId ? actor.displayName : null,
        createdAt: event.createdAt,
        afterJson: event.afterJson ?? null,
      });
    }
    return {
      project: {
        id: project._id,
        name: project.name,
        code: project.code ?? null,
        description: project.description ?? null,
        status: project.status,
        ownerUserId: project.ownerUserId ?? null,
        ownerName: owner && owner.tenantId === tenantId ? owner.displayName : null,
        startDay: project.startDay ?? null,
        dueDay: project.dueDay ?? null,
        completedAt: project.completedAt ?? null,
        costCenter: project.costCenter ?? null,
        budgetMinor: project.budgetMinor ?? null,
        budgetCurrency: project.budgetCurrency ?? null,
        extraFields: project.extraFields ?? [],
        isArchived: project.isArchived,
        createdAt: project.createdAt,
        createdByName: createdBy && createdBy.tenantId === tenantId ? createdBy.displayName : null,
        updatedAt: project.updatedAt,
      },
      members,
      locations,
      activity: activityRows,
      canEdit: access.permissions.includes("projects.write"),
      features: access.modules.features,
    };
  },
});

/** Assets, invoices, tickets and issued stock linked to a project (#88). */
export const links = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.read");
    const tenantId = access.company._id;
    const project = await requireProject(ctx, access, args.projectId);
    const canSeeAssets = access.permissions.includes("assets.read");
    const canSeeStock = access.permissions.includes("inventory.read");
    const canSeeTickets = access.permissions.includes("support.read");
    const canSeeInvoices = (canSeeAssets || canSeeStock) && hasFeature(access.modules, "invoices");

    const assets = [];
    if (canSeeAssets) {
      for (const link of await linkRows(ctx, project._id, "asset")) {
        const asset = await ctx.db.get(link.targetId as Id<"assets">);
        if (!asset || asset.tenantId !== tenantId) continue;
        const outOfScope = !inScope(access.scope, asset.locationId);
        const holder = await holderLabel(ctx, tenantId, asset.assigneeId, asset.assigneePersonId, asset.assigneeLocationId);
        const location = asset.locationId ? await ctx.db.get(asset.locationId) : null;
        assets.push({
          linkId: link._id,
          assetId: asset._id,
          assetTag: asset.assetTag,
          name: outOfScope ? "Outside your locations" : asset.name,
          status: asset.status,
          role: link.assetRole ?? "other",
          holderName: outOfScope ? null : (holder?.name ?? null),
          locationName: outOfScope ? null : (location?.name ?? null),
          costMinor: outOfScope ? null : (asset.purchaseCostMinor ?? null),
          currency: outOfScope ? null : (asset.purchaseCurrency ?? null),
          note: link.note ?? null,
          outOfScope,
        });
      }
    }
    const invoices = [];
    if (canSeeInvoices) {
      const viewer = { scope: access.scope, userId: access.user._id };
      for (const link of await linkRows(ctx, project._id, "invoice")) {
        const invoice = await ctx.db.get(link.targetId as Id<"invoices">);
        if (!invoice || invoice.tenantId !== tenantId) continue;
        if (!(await invoiceVisible(ctx, invoice, viewer))) continue;
        invoices.push({
          linkId: link._id,
          invoiceId: invoice._id,
          invoiceNumber: invoice.invoiceNumber ?? null,
          vendor: invoice.vendor ?? null,
          invoiceDate: invoice.invoiceDate ?? null,
          amountMinor: invoice.amountMinor ?? null,
          currency: invoice.currency ?? null,
          fileName: invoice.fileName,
        });
      }
    }
    const tickets = [];
    if (canSeeTickets) {
      for (const link of await linkRows(ctx, project._id, "ticket")) {
        const ticket = await ctx.db.get(link.targetId as Id<"tickets">);
        if (!ticket || ticket.tenantId !== tenantId) continue;
        const provider = normalizeTicketingProvider(ticket.provider);
        tickets.push({
          linkId: link._id,
          ticketId: ticket._id,
          provider,
          providerLabel: TICKETING_PROVIDER_LABELS[provider],
          externalTicketId: ticket.freshdeskTicketId,
          freshdeskTicketId: ticket.freshdeskTicketId,
          subject: ticket.subject,
          status: ticket.status,
          url: ticket.url ?? null,
          openedAt: ticket.openedAt,
        });
      }
    }
    const stock = [];
    if (canSeeStock) {
      const movements = await ctx.db
        .query("stockMovements")
        .withIndex("by_project", (q) => q.eq("projectId", project._id))
        .order("desc")
        .take(500);
      for (const movement of movements) {
        if (movement.tenantId !== tenantId || movement.movementType !== "issue") continue;
        if (!inScope(access.scope, movement.fromLocationId)) continue;
        const item = await ctx.db.get(movement.stockItemId);
        if (!item || item.tenantId !== tenantId) continue;
        const quantity = Math.abs(movement.quantity);
        const recipient = await holderLabel(ctx, tenantId, movement.recipientUserId, movement.recipientPersonId);
        stock.push({
          movementId: movement._id,
          stockItemId: item._id,
          sku: item.sku,
          name: item.name,
          unit: item.unit,
          quantity,
          valueMinor: item.unitCostMinor !== undefined ? item.unitCostMinor * quantity : null,
          currency: item.unitCurrency ?? null,
          recipientName: recipient?.name ?? null,
          createdAt: movement.createdAt,
        });
      }
    }
    return {
      assets,
      invoices,
      tickets,
      stock,
      can: { assets: canSeeAssets, invoices: canSeeInvoices, tickets: canSeeTickets, stock: canSeeStock },
      canEdit: access.permissions.includes("projects.write"),
    };
  },
});

async function linkRows(ctx: Reader, projectId: Id<"projects">, kind: Doc<"projectLinks">["kind"]) {
  return await ctx.db
    .query("projectLinks")
    .withIndex("by_project_and_kind", (q) => q.eq("projectId", projectId).eq("kind", kind))
    .take(500);
}

/**
 * The projects an asset, invoice or ticket is linked to, for those records'
 * own pages. Empty while Projects is off, so those pages need no check.
 */
export const forTarget = query({
  args: { kind: projectLinkKind, targetId: v.string() },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.read").catch(() => null);
    if (!access) return { projects: [] };
    const links = await ctx.db
      .query("projectLinks")
      .withIndex("by_company_kind_target", (q) =>
        q.eq("tenantId", access.company._id).eq("kind", args.kind).eq("targetId", args.targetId),
      )
      .take(50);
    const projects = [];
    for (const link of links) {
      const project = await ctx.db.get(link.projectId);
      if (!project || project.tenantId !== access.company._id || !projectInScope(access.scope, project)) continue;
      projects.push({
        id: project._id,
        name: project.name,
        code: project.code ?? null,
        status: project.status,
        role: link.assetRole ?? null,
      });
    }
    return { projects };
  },
});

/* --------------------------------- writes ---------------------------------- */

const projectFields = {
  name: v.string(),
  code: v.optional(v.string()),
  description: v.optional(v.string()),
  status: projectStatus,
  ownerUserId: v.optional(v.id("users")),
  members: v.array(memberInput),
  startDay: v.optional(v.string()),
  dueDay: v.optional(v.string()),
  costCenter: v.optional(v.string()),
  locationIds: v.array(v.id("locations")),
  budgetMinor: v.optional(v.number()),
  budgetCurrency: v.optional(v.string()),
  extraFields: v.optional(v.array(extraField)),
};

type ProjectInput = {
  name: string;
  code?: string;
  description?: string;
  status: ProjectStatus;
  ownerUserId?: Id<"users">;
  members: Array<{ userId?: Id<"users">; personId?: Id<"directoryPeople"> }>;
  startDay?: string;
  dueDay?: string;
  costCenter?: string;
  locationIds: Id<"locations">[];
  budgetMinor?: number;
  budgetCurrency?: string;
  extraFields?: Array<{ label: string; value: string }>;
};

async function cleanProject(
  ctx: MutationCtx,
  access: { company: { _id: Id<"tenants"> }; user: { _id: Id<"users"> }; scope: LocationScope },
  input: ProjectInput,
  existingId: Id<"projects"> | null,
) {
  const tenantId = access.company._id;
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw itamError("BAD_REQUEST", "Give the project a name.");
  if (name.length > PROJECT_NAME_MAX) throw itamError("BAD_REQUEST", `A project name is at most ${PROJECT_NAME_MAX} characters.`);
  const code = input.code ? normalizeProjectCode(input.code) : "";
  const codeError = projectCodeError(code);
  if (codeError) throw itamError("BAD_REQUEST", codeError);
  if (code) {
    const taken = await ctx.db
      .query("projects")
      .withIndex("by_company_and_code", (q) => q.eq("tenantId", tenantId).eq("code", code))
      .first();
    if (taken && taken._id !== existingId) throw itamError("CONFLICT", `Another project already uses the code ${code}.`);
  }
  const description = input.description?.trim() ?? "";
  if (description.length > PROJECT_DESCRIPTION_MAX) {
    throw itamError("BAD_REQUEST", `A description is at most ${PROJECT_DESCRIPTION_MAX} characters.`);
  }
  for (const day of [input.startDay, input.dueDay]) {
    if (day && !isDay(day)) throw itamError("BAD_REQUEST", "Dates must be real days.");
  }
  if (input.startDay && input.dueDay && input.dueDay < input.startDay) {
    throw itamError("BAD_REQUEST", "The due date is before the start date.");
  }
  if (input.ownerUserId) {
    const owner = await ctx.db.get(input.ownerUserId);
    if (!owner || owner.tenantId !== tenantId || owner.isArchived) throw itamError("NOT_FOUND", "The owner is not in this company.");
  }
  if (input.members.length > PROJECT_MEMBERS_MAX) {
    throw itamError("BAD_REQUEST", `A project can have at most ${PROJECT_MEMBERS_MAX} members.`);
  }
  const members: ProjectInput["members"] = [];
  const seen = new Set<string>();
  for (const member of input.members) {
    if (Boolean(member.userId) === Boolean(member.personId)) throw itamError("BAD_REQUEST", "Each member is one person.");
    const key = member.userId ?? member.personId!;
    if (seen.has(key)) continue;
    seen.add(key);
    const doc = member.userId ? await ctx.db.get(member.userId) : await ctx.db.get(member.personId!);
    if (!doc || doc.tenantId !== tenantId) throw itamError("NOT_FOUND", "A member is not in this company.");
    members.push(member.userId ? { userId: member.userId } : { personId: member.personId });
  }
  const locationIds = [...new Set(input.locationIds)];
  if (locationIds.length > PROJECT_LOCATIONS_MAX) {
    throw itamError("BAD_REQUEST", `A project can list at most ${PROJECT_LOCATIONS_MAX} locations.`);
  }
  for (const locationId of locationIds) {
    const location = await ctx.db.get(locationId);
    if (!location || location.tenantId !== tenantId) throw itamError("NOT_FOUND", "A location was not found.");
  }
  if (!access.scope.all) {
    // A scoped person may only make projects they can still see.
    const ids = access.scope.ids;
    if (!locationIds.some((id) => ids.has(id))) {
      console.warn(`location_scope_denied ${JSON.stringify({ tenantId, userId: access.user._id, action: "projects.saved" })}`);
      throw itamError("FORBIDDEN", "Add at least one of your locations to the project.");
    }
  }
  const costCenter = input.costCenter?.trim() ? normalizeCostCenter(input.costCenter) : "";
  if (costCenter === null) throw itamError("BAD_REQUEST", "That cost center is too long.");
  const budgetCurrency = input.budgetCurrency?.trim().toUpperCase() || undefined;
  const moneyError = validateMoney(input.budgetMinor, budgetCurrency);
  if (moneyError) throw itamError("BAD_REQUEST", moneyError.replace("Purchase cost", "Budget"));
  const extra = cleanExtraFields(input.extraFields ?? []);
  if (!extra.ok) throw itamError("BAD_REQUEST", extra.error);
  return {
    name,
    code: code || undefined,
    description: description || undefined,
    status: input.status,
    ownerUserId: input.ownerUserId,
    members,
    startDay: input.startDay || undefined,
    dueDay: input.dueDay || undefined,
    costCenter: costCenter || undefined,
    locationIds,
    budgetMinor: input.budgetMinor,
    budgetCurrency,
    extraFields: extra.values.length > 0 ? extra.values : undefined,
    searchText: projectSearchText({ name, code, description, costCenter }),
  };
}

export const create = mutation({
  args: projectFields,
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const fields = await cleanProject(ctx, access, args, null);
    const now = Date.now();
    const projectId = await ctx.db.insert("projects", {
      costLines: [],
      tenantId: access.company._id,
      ...fields,
      ownerUserId: fields.ownerUserId ?? access.user._id,
      ...(fields.status === "done" || fields.status === "cancelled" ? { completedAt: now } : {}),
      isArchived: false,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "projects.created",
      entityTable: "projects",
      entityId: projectId,
      afterJson: JSON.stringify({ name: fields.name, code: fields.code ?? null, status: fields.status }),
    });
    return { projectId };
  },
});

export const update = mutation({
  args: { projectId: v.id("projects"), ...projectFields },
  handler: async (ctx, { projectId, ...input }) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const project = await requireProject(ctx, access, projectId);
    const fields = await cleanProject(ctx, access, input, project._id);
    const now = Date.now();
    const closing = (fields.status === "done" || fields.status === "cancelled") && projectIsOpen(project.status);
    const reopening = projectIsOpen(fields.status) && !projectIsOpen(project.status);
    await ctx.db.replace(project._id, {
      costLines: project.costLines,
      costRevision: project.costRevision,
      tenantId: project.tenantId,
      ...stripUndefined(fields),
      isArchived: project.isArchived,
      ...(project.archivedAt ? { archivedAt: project.archivedAt } : {}),
      ...(closing ? { completedAt: now } : reopening || !project.completedAt ? {} : { completedAt: project.completedAt }),
      ...(project.createdByUserId ? { createdByUserId: project.createdByUserId } : {}),
      createdAt: project.createdAt,
      updatedAt: now,
    });
    const changed = (Object.keys(fields) as Array<keyof typeof fields>).filter(
      (key) => key !== "searchText" && JSON.stringify(fields[key] ?? null) !== JSON.stringify(project[key] ?? null),
    );
    if (changed.length > 0) {
      await writeAudit(ctx, {
        tenantId: project.tenantId,
        actorUserId: access.user._id,
        action: project.status !== fields.status ? "projects.status_changed" : "projects.updated",
        entityTable: "projects",
        entityId: project._id,
        beforeJson: JSON.stringify(Object.fromEntries(changed.map((key) => [key, project[key] ?? null]))),
        afterJson: JSON.stringify(Object.fromEntries(changed.map((key) => [key, fields[key] ?? null]))),
      });
    }
    return { projectId: project._id };
  },
});

function stripUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

export const setStatus = mutation({
  args: { projectId: v.id("projects"), status: projectStatus },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const project = await requireProject(ctx, access, args.projectId);
    if (project.status === args.status) return { status: args.status };
    const now = Date.now();
    await ctx.db.patch(project._id, {
      status: args.status,
      completedAt: projectIsOpen(args.status) ? undefined : (project.completedAt ?? now),
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: project.tenantId,
      actorUserId: access.user._id,
      action: "projects.status_changed",
      entityTable: "projects",
      entityId: project._id,
      beforeJson: JSON.stringify({ status: project.status }),
      afterJson: JSON.stringify({ status: args.status }),
    });
    return { status: args.status };
  },
});

export const setArchived = mutation({
  args: { projectId: v.id("projects"), archived: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const project = await requireProject(ctx, access, args.projectId);
    if (project.isArchived === args.archived) return { archived: args.archived };
    const now = Date.now();
    await ctx.db.patch(project._id, { isArchived: args.archived, archivedAt: args.archived ? now : undefined, updatedAt: now });
    await writeAudit(ctx, {
      tenantId: project.tenantId,
      actorUserId: access.user._id,
      action: args.archived ? "projects.archived" : "projects.restored",
      entityTable: "projects",
      entityId: project._id,
    });
    return { archived: args.archived };
  },
});

/* ---------------------------------- links ---------------------------------- */

export const link = mutation({
  args: {
    projectId: v.id("projects"),
    kind: projectLinkKind,
    targetId: v.string(),
    assetRole: v.optional(projectAssetRole),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const tenantId = access.company._id;
    const project = await requireProject(ctx, access, args.projectId);
    let label: string;
    if (args.kind === "asset") {
      if (!access.permissions.includes("assets.read")) throw itamError("FORBIDDEN", "Missing permission assets.read.");
      const id = ctx.db.normalizeId("assets", args.targetId);
      const asset = id ? await ctx.db.get(id) : null;
      if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Asset was not found.");
      }
      label = asset.assetTag;
    } else if (args.kind === "invoice") {
      if (!access.permissions.includes("assets.read") && !access.permissions.includes("inventory.read")) {
        throw itamError("FORBIDDEN", "Missing permission assets.read or inventory.read.");
      }
      const id = ctx.db.normalizeId("invoices", args.targetId);
      const invoice = id ? await ctx.db.get(id) : null;
      if (!invoice || invoice.tenantId !== tenantId || !(await invoiceVisible(ctx, invoice, { scope: access.scope, userId: access.user._id }))) {
        throw itamError("NOT_FOUND", "Invoice was not found.");
      }
      label = invoice.invoiceNumber ?? invoice.fileName;
    } else {
      if (!access.permissions.includes("support.read")) throw itamError("FORBIDDEN", "Missing permission support.read.");
      const id = ctx.db.normalizeId("tickets", args.targetId);
      const ticket = id ? await ctx.db.get(id) : null;
      if (!ticket || ticket.tenantId !== tenantId) throw itamError("NOT_FOUND", "Ticket was not found.");
      label = `#${ticket.freshdeskTicketId}`;
    }
    if (args.assetRole && args.kind !== "asset") throw itamError("BAD_REQUEST", "Only an asset link has a role.");
    const note = args.note?.trim().slice(0, 200);
    const existing = (await linkRows(ctx, project._id, args.kind)).find((row) => row.targetId === args.targetId);
    if (existing) {
      await ctx.db.patch(existing._id, {
        ...(args.kind === "asset" ? { assetRole: args.assetRole ?? existing.assetRole ?? "deployed" } : {}),
        note: note || undefined,
      });
      return { linkId: existing._id, created: false };
    }
    const linkId = await ctx.db.insert("projectLinks", {
      tenantId,
      projectId: project._id,
      kind: args.kind,
      targetId: args.targetId,
      ...(args.kind === "asset" ? { assetRole: args.assetRole ?? "deployed" } : {}),
      ...(note ? { note } : {}),
      createdByUserId: access.user._id,
      createdAt: Date.now(),
    });
    await ctx.db.patch(project._id, { updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "projects.linked",
      entityTable: "projects",
      entityId: project._id,
      afterJson: JSON.stringify({ kind: args.kind, targetId: args.targetId, label, assetRole: args.assetRole ?? null }),
    });
    return { linkId, created: true };
  },
});

export const unlink = mutation({
  args: { linkId: v.id("projectLinks") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.write");
    const row = await ctx.db.get(args.linkId);
    if (!row || row.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Link was not found.");
    const project = await requireProject(ctx, access, row.projectId);
    await ctx.db.delete(row._id);
    await writeAudit(ctx, {
      tenantId: project.tenantId,
      actorUserId: access.user._id,
      action: "projects.unlinked",
      entityTable: "projects",
      entityId: project._id,
      beforeJson: JSON.stringify({ kind: row.kind, targetId: row.targetId }),
    });
    return { removed: true };
  },
});

/** Tickets to pick from when linking: newest first, optional subject or number match. */
export const ticketOptions = query({
  args: { search: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", ["support.read"]);
    const rows = await ctx.db
      .query("tickets")
      .withIndex("by_company_and_opened", (q) => q.eq("tenantId", access.company._id))
      .order("desc")
      .take(300);
    const needle = args.search?.trim().toLowerCase() ?? "";
    return {
      tickets: rows
        .filter((row) => {
          if (!needle) return true;
          const provider = normalizeTicketingProvider(row.provider);
          return (
            row.subject.toLowerCase().includes(needle) ||
            row.freshdeskTicketId.toLowerCase().includes(needle) ||
            TICKETING_PROVIDER_LABELS[provider].toLowerCase().includes(needle)
          );
        })
        .slice(0, 25)
        .map((row) => {
          const provider = normalizeTicketingProvider(row.provider);
          return {
            id: row._id,
            provider,
            providerLabel: TICKETING_PROVIDER_LABELS[provider],
            externalTicketId: row.freshdeskTicketId,
            number: row.freshdeskTicketId,
            subject: row.subject,
            status: row.status,
          };
        }),
    };
  },
});

/* ---------------------------------- tasks ---------------------------------- */

async function requireTasks(ctx: Reader, write: boolean) {
  const access = await requireFeature(ctx, "projects", write ? undefined : "projects.read");
  assertFeature(access.modules, "projectTasks");
  return access;
}

export const tasks = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const access = await requireTasks(ctx, false);
    const tenantId = access.company._id;
    const project = await requireProject(ctx, access, args.projectId);
    const rows = await ctx.db
      .query("projectTasks")
      .withIndex("by_project_and_sort", (q) => q.eq("projectId", project._id))
      .take(PROJECT_TASKS_MAX);
    const tasks = [];
    for (const row of rows) {
      tasks.push({
        id: row._id,
        title: row.title,
        notes: row.notes ?? null,
        assigneeUserId: row.assigneeUserId ?? null,
        assigneePersonId: row.assigneePersonId ?? null,
        assigneeName: await personName(ctx, tenantId, row.assigneeUserId, row.assigneePersonId),
        dueDay: row.dueDay ?? null,
        done: row.done,
        doneAt: row.doneAt ?? null,
        mine: row.assigneeUserId === access.user._id,
      });
    }
    return { tasks, canEdit: access.permissions.includes("projects.write"), myUserId: access.user._id };
  },
});

/** Open tasks assigned to the signed-in person, across projects. */
export const myTasks = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireFeature(ctx, "projects");
    if (!hasFeature(access.modules, "projectTasks")) return { tasks: [], enabled: false };
    const rows = await ctx.db
      .query("projectTasks")
      .withIndex("by_company_assignee_done", (q) =>
        q.eq("tenantId", access.company._id).eq("assigneeUserId", access.user._id).eq("done", false),
      )
      .take(100);
    const tasks = [];
    for (const row of rows) {
      const project = await ctx.db.get(row.projectId);
      if (!project || project.tenantId !== access.company._id || project.isArchived) continue;
      tasks.push({
        id: row._id,
        title: row.title,
        dueDay: row.dueDay ?? null,
        projectId: project._id,
        projectName: project.name,
      });
    }
    tasks.sort((left, right) => (left.dueDay ?? "9999").localeCompare(right.dueDay ?? "9999"));
    return { tasks, enabled: true };
  },
});

async function cleanTask(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  input: { title: string; notes?: string; assigneeUserId?: Id<"users">; assigneePersonId?: Id<"directoryPeople">; dueDay?: string },
) {
  const title = input.title.trim().replace(/\s+/g, " ");
  if (!title) throw itamError("BAD_REQUEST", "Give the task a title.");
  if (title.length > TASK_TITLE_MAX) throw itamError("BAD_REQUEST", `A task title is at most ${TASK_TITLE_MAX} characters.`);
  const notes = input.notes?.trim() ?? "";
  if (notes.length > NOTES_MAX) throw itamError("BAD_REQUEST", `Notes are at most ${NOTES_MAX} characters.`);
  if (input.dueDay && !isDay(input.dueDay)) throw itamError("BAD_REQUEST", "The due date must be a real day.");
  if (input.assigneeUserId && input.assigneePersonId) throw itamError("BAD_REQUEST", "Assign the task to one person.");
  let assigneeUserId = input.assigneeUserId;
  let assigneePersonId = input.assigneePersonId;
  if (assigneeUserId) {
    const user = await ctx.db.get(assigneeUserId);
    if (!user || user.tenantId !== tenantId) throw itamError("NOT_FOUND", "That person is not in this company.");
  }
  if (assigneePersonId) {
    const person = await ctx.db.get(assigneePersonId);
    if (!person || person.tenantId !== tenantId) throw itamError("NOT_FOUND", "That person is not in this company.");
    // A directory person with an account is assigned by the account, so the task shows in their list.
    if (person.userId) {
      const user = await ctx.db.get(person.userId);
      if (user && user.tenantId === tenantId && !user.isArchived) {
        assigneeUserId = user._id;
        assigneePersonId = undefined;
      }
    }
  }
  return { title, notes: notes || undefined, assigneeUserId, assigneePersonId, dueDay: input.dueDay || undefined };
}

const taskFields = {
  title: v.string(),
  notes: v.optional(v.string()),
  assigneeUserId: v.optional(v.id("users")),
  assigneePersonId: v.optional(v.id("directoryPeople")),
  dueDay: v.optional(v.string()),
};

export const addTask = mutation({
  args: { projectId: v.id("projects"), ...taskFields },
  handler: async (ctx, { projectId, ...input }) => {
    const access = await requireTasks(ctx, true);
    if (!access.permissions.includes("projects.write")) throw itamError("FORBIDDEN", "Missing permission projects.write.");
    const project = await requireProject(ctx, access, projectId);
    const existing = await ctx.db
      .query("projectTasks")
      .withIndex("by_project_and_sort", (q) => q.eq("projectId", project._id))
      .order("desc")
      .take(PROJECT_TASKS_MAX);
    if (existing.length >= PROJECT_TASKS_MAX) throw itamError("BAD_REQUEST", `A project can have at most ${PROJECT_TASKS_MAX} tasks.`);
    const fields = await cleanTask(ctx, project.tenantId, input);
    const now = Date.now();
    const taskId = await ctx.db.insert("projectTasks", {
      tenantId: project.tenantId,
      projectId: project._id,
      ...stripUndefined(fields),
      done: false,
      sortKey: (existing[0]?.sortKey ?? 0) + 1,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    if (fields.assigneeUserId && fields.assigneeUserId !== access.user._id) {
      await ctx.db.insert("notifications", {
        tenantId: project.tenantId,
        userId: fields.assigneeUserId,
        channel: "in_app",
        severity: "info",
        title: "New task for you",
        body: `${fields.title} on ${project.name}`,
        href: `/projects/${project._id}`,
        isRead: false,
        createdAt: now,
      });
    }
    await writeAudit(ctx, {
      tenantId: project.tenantId,
      actorUserId: access.user._id,
      action: "projects.task_added",
      entityTable: "projects",
      entityId: project._id,
      afterJson: JSON.stringify({ taskId, title: fields.title }),
    });
    return { taskId };
  },
});

async function requireTask(ctx: MutationCtx, access: Awaited<ReturnType<typeof requireTasks>>, taskId: Id<"projectTasks">) {
  const task = await ctx.db.get(taskId);
  if (!task || task.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Task was not found.");
  const project = await requireProject(ctx, access, task.projectId);
  return { task, project };
}

export const updateTask = mutation({
  args: { taskId: v.id("projectTasks"), ...taskFields },
  handler: async (ctx, { taskId, ...input }) => {
    const access = await requireTasks(ctx, true);
    if (!access.permissions.includes("projects.write")) throw itamError("FORBIDDEN", "Missing permission projects.write.");
    const { task, project } = await requireTask(ctx, access, taskId);
    const fields = await cleanTask(ctx, project.tenantId, input);
    await ctx.db.patch(task._id, { ...fields, updatedAt: Date.now() });
    if (fields.assigneeUserId && fields.assigneeUserId !== task.assigneeUserId && fields.assigneeUserId !== access.user._id) {
      await ctx.db.insert("notifications", {
        tenantId: project.tenantId,
        userId: fields.assigneeUserId,
        channel: "in_app",
        severity: "info",
        title: "New task for you",
        body: `${fields.title} on ${project.name}`,
        href: `/projects/${project._id}`,
        isRead: false,
        createdAt: Date.now(),
      });
    }
    return { taskId: task._id };
  },
});

/** Tick a task off or reopen it. Its assignee may do this without projects.write. */
export const setTaskDone = mutation({
  args: { taskId: v.id("projectTasks"), done: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireTasks(ctx, true);
    const { task, project } = await requireTask(ctx, access, args.taskId);
    if (!access.permissions.includes("projects.write") && task.assigneeUserId !== access.user._id) {
      throw itamError("FORBIDDEN", "Only the task's assignee or someone who edits projects can tick it off.");
    }
    if (task.done === args.done) return { done: args.done };
    const now = Date.now();
    await ctx.db.patch(task._id, {
      done: args.done,
      doneAt: args.done ? now : undefined,
      doneByUserId: args.done ? access.user._id : undefined,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: project.tenantId,
      actorUserId: access.user._id,
      action: args.done ? "projects.task_done" : "projects.task_reopened",
      entityTable: "projects",
      entityId: project._id,
      afterJson: JSON.stringify({ taskId: task._id, title: task.title }),
    });
    return { done: args.done };
  },
});

/** Move a task up or down one place. */
export const moveTask = mutation({
  args: { taskId: v.id("projectTasks"), direction: v.union(v.literal("up"), v.literal("down")) },
  handler: async (ctx, args) => {
    const access = await requireTasks(ctx, true);
    if (!access.permissions.includes("projects.write")) throw itamError("FORBIDDEN", "Missing permission projects.write.");
    const { task } = await requireTask(ctx, access, args.taskId);
    const rows = await ctx.db
      .query("projectTasks")
      .withIndex("by_project_and_sort", (q) => q.eq("projectId", task.projectId))
      .take(PROJECT_TASKS_MAX);
    const index = rows.findIndex((row) => row._id === task._id);
    const other = rows[args.direction === "up" ? index - 1 : index + 1];
    if (!other) return { moved: false };
    await ctx.db.patch(task._id, { sortKey: other.sortKey });
    await ctx.db.patch(other._id, { sortKey: task.sortKey });
    return { moved: true };
  },
});

export const removeTask = mutation({
  args: { taskId: v.id("projectTasks") },
  handler: async (ctx, args) => {
    const access = await requireTasks(ctx, true);
    if (!access.permissions.includes("projects.write")) throw itamError("FORBIDDEN", "Missing permission projects.write.");
    const { task, project } = await requireTask(ctx, access, args.taskId);
    const logged = await ctx.db
      .query("timeEntries")
      .withIndex("by_project_and_day", (q) => q.eq("projectId", project._id))
      .take(2000);
    for (const entry of logged) {
      if (entry.taskId === task._id) await ctx.db.patch(entry._id, { taskId: undefined });
    }
    await ctx.db.delete(task._id);
    await writeAudit(ctx, {
      tenantId: project.tenantId,
      actorUserId: access.user._id,
      action: "projects.task_removed",
      entityTable: "projects",
      entityId: project._id,
      beforeJson: JSON.stringify({ taskId: task._id, title: task.title }),
    });
    return { removed: true };
  },
});

/* ---------------------------------- costs ---------------------------------- */

/**
 * What a project cost (#94): linked invoices, linked assets (deployed or
 * other, not ones bought on a linked invoice, so nothing is counted twice),
 * issued stock, approved mileage, tolls and parking, and approved labor.
 * A row with no recorded amount is counted as missing, never guessed.
 */
export async function projectCostLines(ctx: Reader, project: Doc<"projects">, modules: CompanyModules) {
  const lines: CostLine[] = project.costLines ?? [];
  // Legacy projects remain readable while the scheduled migration runs.
  if (!project.costLines) {
    for (const source of costSources(ctx, project._id)) {
      for await (const row of source) {
        if (row.tenantId === project.tenantId) await applyCharge(ctx, lines, row, 1);
      }
    }
  }
  return lines.filter(({ source }) => {
    if (source === "labor") return hasFeature(modules, "timeLog");
    if (source === "mileage" || source === "expenses") return hasFeature(modules, "mileage");
    return true;
  });
}

export const costs = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "projects", "projects.read");
    assertFeature(access.modules, "projectCosts");
    const project = await requireProject(ctx, access, args.projectId);
    const lines = await projectCostLines(ctx, project, access.modules);
    const totals = costTotals(lines.filter((line) => line.currency));
    const budget =
      project.budgetMinor !== undefined && project.budgetCurrency
        ? { amountMinor: project.budgetMinor, currency: project.budgetCurrency }
        : null;
    const spentInBudgetCurrency = budget ? (totals.find((row) => row.currency === budget.currency)?.amountMinor ?? 0) : null;
    return {
      lines: lines.sort((left, right) => left.source.localeCompare(right.source) || left.currency.localeCompare(right.currency)),
      totals,
      budget,
      remainingMinor: budget && spentInBudgetCurrency !== null ? budget.amountMinor - spentInBudgetCurrency : null,
      otherCurrencies: budget ? totals.filter((row) => row.currency !== budget.currency).map((row) => row.currency) : [],
    };
  },
});

/**
 * Open projects over budget, for the dashboard card (#94). Company-wide
 * readers only see projects in their scope.
 */
export const overBudget = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireFeature(ctx, "projects", "projects.read").catch(() => null);
    if (!access || !hasFeature(access.modules, "projectCosts")) return { projects: [], enabled: false };
    const rows = ctx.db
      .query("projects")
      .withIndex("by_company_archived_budget", (q) => q.eq("tenantId", access.company._id).eq("isArchived", false).gt("budgetMinor", undefined));
    const over = [];
    for await (const project of rows) {
      if (!projectIsOpen(project.status) || !projectInScope(access.scope, project)) continue;
      if (project.budgetMinor === undefined || !project.budgetCurrency) continue;
      const lines = await projectCostLines(ctx, project, access.modules);
      const spent = lines
        .filter((line) => line.currency === project.budgetCurrency)
        .reduce((sum, line) => sum + line.amountMinor, 0);
      if (spent > project.budgetMinor) {
        over.push({
          id: project._id,
          name: project.name,
          budgetMinor: project.budgetMinor,
          spentMinor: spent,
          currency: project.budgetCurrency,
        });
      }
    }
    return { projects: over.sort((left, right) => right.spentMinor - right.budgetMinor - (left.spentMinor - left.budgetMinor)), enabled: true };
  },
});

/** Used by cost-center budgets (#94): open and closed project budgets for a cost center. */
export async function projectBudgetsByCostCenter(ctx: Reader, tenantId: Id<"tenants">) {
  const modules = await loadModules(ctx, tenantId);
  if (!hasFeature(modules, "projects") || !hasFeature(modules, "projectCosts")) return [];
  const rows = await ctx.db
    .query("projects")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  return rows
    .filter((row) => row.costCenter && row.budgetMinor !== undefined && row.budgetCurrency)
    .map((row) => ({
      id: row._id,
      name: row.name,
      costCenter: row.costCenter!,
      budgetMinor: row.budgetMinor!,
      currency: row.budgetCurrency!,
      status: row.status,
    }));
}

