/**
 * Onboarding and offboarding checklists (module `lifecycle`). Templates hold
 * the steps; directory sync starts a checklist from an auto-start template
 * when someone joins (after the first full sync) or is disabled or removed.
 * Offboarding checklists track the assets the person still holds and their
 * license seats live, so those tasks tick themselves.
 *
 * Read needs `people.read`; changes need `people.write`.
 */
import {
  formatHandoffDate,
  LIFECYCLE_STEP_MAX,
  LIFECYCLE_TITLE_MAX,
  renderHandoffText,
  RETURN_RECEIPT_LOOKBACK_MS,
  checklistProgress,
  isDay,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { companyEmailBrand } from "./lib/email/brand";
import { sendEmail } from "./lib/email/send";
import { returnReceiptEmail } from "./lib/email/templates";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { hasFeature, requireFeature } from "./lib/features";
import { loadHandoffTemplate } from "./lib/handoffTemplates";
import { heldAssets, heldSeats, holdsAnyAsset, holdsAnySeat, openChecklistFor, returnedAssetsSince, startChecklist } from "./lib/lifecycle";
import { cancelRemoteReturns, shipmentsFor } from "./remoteReturns";
import { assertUnscoped, denialFor, inScope, type LocationScope } from "./lib/locationScope";
import { activeKit } from "./kits";
import { releaseSeatsForPerson } from "./licenses";
import { scheduledForPerson } from "./scheduledCheckouts";

type Reader = QueryCtx | MutationCtx;

const lifecycleKind = v.union(v.literal("onboarding"), v.literal("offboarding"));

function cleanTitle(value: string) {
  const title = value.trim().slice(0, LIFECYCLE_TITLE_MAX);
  if (!title) throw itamError("BAD_REQUEST", "Give the step a title.");
  return title;
}

async function loadChecklist(ctx: Reader, tenantId: Id<"tenants">, checklistId: Id<"lifecycleChecklists">) {
  const checklist = await ctx.db.get(checklistId);
  if (!checklist || checklist.tenantId !== tenantId) throw itamError("NOT_FOUND", "Checklist was not found.");
  return checklist;
}

async function tasksOf(ctx: Reader, checklistId: Id<"lifecycleChecklists">) {
  const rows = await ctx.db
    .query("lifecycleTasks")
    .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
    .take(200);
  return rows.sort((left, right) => left.order - right.order);
}

/** Built-in tasks count as done when their live condition holds, or when ticked by hand. */
async function presentTasks(ctx: Reader, checklist: Doc<"lifecycleChecklists">, person: Doc<"directoryPeople"> | null, scope?: LocationScope) {
  const rows = await tasksOf(ctx, checklist._id);
  const assets = person && rows.some((row) => row.kind === "return_assets") ? await heldAssets(ctx, person) : [];
  const seats = person && rows.some((row) => row.kind === "free_licenses") ? await heldSeats(ctx, person) : [];
  const receipts = rows.some((row) => row.kind === "return_receipt") ? await receiptsOf(ctx, checklist._id) : [];
  return rows.map((row) => {
    const live =
      row.kind === "return_assets"
        ? assets.length === 0
        : row.kind === "free_licenses"
          ? seats.length === 0
          : row.kind === "return_receipt"
            ? receipts.length > 0
            : false;
    return {
      id: row._id,
      kitId: row.kitId,
      kitReceiptId: row.kitReceiptId,
      kind: row.kind,
      title: row.title,
      description: row.description ?? null,
      done: Boolean(row.doneAt) || live,
      doneAt: row.doneAt ?? null,
      heldAssets: row.kind === "return_assets" ? assets.map(({ locationId, ...asset }) => ({
        ...asset, canRequest: !!scope && inScope(scope, locationId),
      })) : [],
      heldSeats: row.kind === "free_licenses" ? seats.length : 0,
    };
  });
}

/** Done and total for the list page: the same rules as presentTasks, with existence checks only (#172). */
async function taskProgress(ctx: Reader, checklist: Doc<"lifecycleChecklists">, person: Doc<"directoryPeople"> | null) {
  const rows = await tasksOf(ctx, checklist._id);
  const live = new Map<string, boolean>();
  const isLive = async (kind: string) => {
    const known = live.get(kind);
    if (known !== undefined) return known;
    const value =
      kind === "return_assets"
        ? person === null || !(await holdsAnyAsset(ctx, person))
        : kind === "free_licenses"
          ? person === null || !(await holdsAnySeat(ctx, person))
          : kind === "return_receipt"
            ? (await ctx.db.query("returnReceipts").withIndex("by_checklist", (q) => q.eq("checklistId", checklist._id)).first()) !== null
            : false;
    live.set(kind, value);
    return value;
  };
  const tasks = [];
  for (const row of rows) tasks.push({ done: Boolean(row.doneAt) || (await isLive(row.kind)) });
  return checklistProgress(tasks);
}

async function receiptsOf(ctx: Reader, checklistId: Id<"lifecycleChecklists">) {
  return await ctx.db
    .query("returnReceipts")
    .withIndex("by_checklist", (q) => q.eq("checklistId", checklistId))
    .order("desc")
    .take(20);
}

/* --------------------------------- templates --------------------------------- */

export const listTemplates = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireFeature(ctx, "lifecycle", "people.read");
    const rows = [];
    for (const kind of ["onboarding", "offboarding"] as const) {
      rows.push(
        ...(await ctx.db
          .query("lifecycleTemplates")
          .withIndex("by_company_and_kind", (q) => q.eq("tenantId", access.company._id).eq("kind", kind))
          .take(100)),
      );
    }
    return {
      templates: rows
        .filter((row) => !row.isArchived)
        .map((row) => ({ id: row._id, kind: row.kind, name: row.name, kitId: row.kitId, steps: row.steps, autoStart: row.autoStart })),
      canManage: access.permissions.includes("people.write"),
    };
  },
});

export const saveTemplate = mutation({
  args: {
    templateId: v.optional(v.id("lifecycleTemplates")),
    kitId: v.optional(v.id("kits")),
    kind: lifecycleKind,
    name: v.string(),
    steps: v.array(v.object({ title: v.string(), description: v.optional(v.string()) })),
    autoStart: v.boolean(),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "lifecycle", "people.write");
    const tenantId = access.company._id;
    const name = args.name.trim().slice(0, 120);
    if (!name) throw itamError("BAD_REQUEST", "Give the template a name.");
    if (args.steps.length > LIFECYCLE_STEP_MAX) throw itamError("BAD_REQUEST", `A template has at most ${LIFECYCLE_STEP_MAX} steps.`);
    if (args.kitId) await onboardingKit(ctx, access, args.kind, args.kitId);
    const steps = args.steps.map((step) => ({
      title: cleanTitle(step.title),
      ...(step.description?.trim() ? { description: step.description.trim().slice(0, 500) } : {}),
    }));
    const now = Date.now();
    let templateId = args.templateId;
    if (templateId) {
      const existing = await ctx.db.get(templateId);
      if (!existing || existing.tenantId !== tenantId) throw itamError("NOT_FOUND", "Template was not found.");
      // Editing text while receipts are disabled should preserve the kit for later.
      const kitId = args.kind === "onboarding" && !hasFeature(access.modules, "receipts") ? existing.kitId : args.kitId;
      await ctx.db.patch(templateId, { kind: args.kind, name, steps, kitId, autoStart: args.autoStart, updatedAt: now });
    } else {
      templateId = await ctx.db.insert("lifecycleTemplates", {
        tenantId,
        kind: args.kind,
        name,
        kitId: args.kitId,
        steps,
        autoStart: args.autoStart,
        isArchived: false,
        createdAt: now,
        updatedAt: now,
      });
    }
    // One auto-start template per kind, so sync knows which one to use.
    if (args.autoStart) {
      for (const other of await ctx.db
        .query("lifecycleTemplates")
        .withIndex("by_company_and_kind", (q) => q.eq("tenantId", tenantId).eq("kind", args.kind))
        .take(100)) {
        if (other._id !== templateId && other.autoStart) await ctx.db.patch(other._id, { autoStart: false, updatedAt: now });
      }
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "lifecycle.template_saved",
      entityTable: "lifecycleTemplates",
      entityId: templateId,
      afterJson: JSON.stringify({ kind: args.kind, name, steps: steps.length, autoStart: args.autoStart }),
    });
    return { templateId };
  },
});

export const archiveTemplate = mutation({
  args: { templateId: v.id("lifecycleTemplates") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "lifecycle", "people.write");
    const template = await ctx.db.get(args.templateId);
    if (!template || template.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Template was not found.");
    await ctx.db.patch(template._id, { isArchived: true, autoStart: false, updatedAt: Date.now() });
    return { ok: true };
  },
});

/* -------------------------------- checklists --------------------------------- */

export const list = query({
  args: { status: v.optional(v.union(v.literal("open"), v.literal("done"), v.literal("cancelled"))) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "lifecycle", "people.read");
    const tenantId = access.company._id;
    const status = args.status ?? "open";
    const rows = await ctx.db
      .query("lifecycleChecklists")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", status))
      .order("desc")
      .take(300);
    const checklists = [];
    for (const row of rows) {
      const person = await ctx.db.get(row.personId);
      const progress = await taskProgress(ctx, row, person && person.tenantId === tenantId ? person : null);
      const owner = row.ownerUserId ? await ctx.db.get(row.ownerUserId) : null;
      checklists.push({
        id: row._id,
        kind: row.kind,
        personName: row.personName,
        personStatus: person?.status ?? null,
        trigger: row.trigger,
        status: row.status,
        dueDay: row.dueDay ?? null,
        ownerName: owner && owner.tenantId === tenantId ? owner.displayName : null,
        startedAt: row.startedAt,
        progress,
      });
    }
    return { checklists, canManage: access.permissions.includes("people.write") };
  },
});

export const get = query({
  args: { checklistId: v.id("lifecycleChecklists") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "lifecycle", "people.read");
    const tenantId = access.company._id;
    const checklist = await loadChecklist(ctx, tenantId, args.checklistId);
    const person = await ctx.db.get(checklist.personId);
    const own = person && person.tenantId === tenantId ? person : null;
    const canManage = access.permissions.includes("people.write");
    const tasks = await presentTasks(ctx, checklist, own, canManage ? access.scope : undefined);
    const shipments = checklist.kind === "offboarding" ? await shipmentsFor(ctx, checklist, access.scope, canManage) : [];
    const held = tasks.find((task) => task.kind === "return_assets")?.heldAssets ?? [];
    const requested = new Set(shipments.map((row) => row.assignmentId));
    const owner = checklist.ownerUserId ? await ctx.db.get(checklist.ownerUserId) : null;
    const scheduledCheckouts =
      checklist.kind === "onboarding"
        ? await scheduledForPerson(
            ctx,
            tenantId,
            {
              userId: own?.userId,
              personId: checklist.personId,
              checklistId: checklist._id,
              includeChecklistHistory: true,
            },
            access.scope,
          )
        : [];
    return {
      checklist: {
        id: checklist._id,
        kind: checklist.kind,
        personId: checklist.personId,
        personName: checklist.personName,
        personStatus: own?.status ?? null,
        personEmail: own?.mail ?? own?.userPrincipalName ?? null,
        personTitle: own?.jobTitle ?? null,
        personDepartment: own?.department ?? null,
        status: checklist.status,
        trigger: checklist.trigger,
        dueDay: checklist.dueDay ?? null,
        ownerName: owner && owner.tenantId === tenantId ? owner.displayName : null,
        startedAt: checklist.startedAt,
        closedAt: checklist.closedAt ?? null,
      },
      tasks,
      progress: checklistProgress(tasks),
      scheduledCheckouts,
      returns: [
        ...held.filter((item) => !requested.has(item.assignmentId)).map((item) => ({ ...item, shipment: null })),
        ...shipments.map((shipment) => ({
          assignmentId: shipment.assignmentId, assetId: shipment.assetId, assetTag: shipment.assetTag,
          name: shipment.name, canRequest: !!shipment.details, shipment,
        })),
      ],
      canReceive: access.permissions.includes("assets.assign"),
      canAssign: access.permissions.includes("assets.assign"),
      receiptsOn: hasFeature(access.modules, "receipts"),
      receipts: (await receiptsOf(ctx, checklist._id)).map((row) => ({
        id: row._id,
        number: row.number,
        items: row.items,
        issuedAt: row.issuedAt,
        issuedByName: row.issuedByName,
        email: row.email ?? null,
        emailStatus: row.emailStatus,
        customHeading: row.customHeading ?? null,
        customBody: row.customBody ?? null,
        customFooter: row.customFooter ?? null,
      })),
      returnable: own
        ? (await returnedAssetsSince(ctx, own, checklist.startedAt - RETURN_RECEIPT_LOOKBACK_MS)).length
        : 0,
      licensesOn: hasFeature(access.modules, "licenses"),
      canManage: access.permissions.includes("people.write"),
    };
  },
});

export const start = mutation({
  args: {
    personId: v.id("directoryPeople"),
    kind: lifecycleKind,
    templateId: v.optional(v.id("lifecycleTemplates")),
    dueDay: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "lifecycle", "people.write");
    const tenantId = access.company._id;
    const person = await ctx.db.get(args.personId);
    if (!person || person.tenantId !== tenantId) throw itamError("NOT_FOUND", "That person is not in this company.");
    if (await openChecklistFor(ctx, person._id, args.kind)) {
      throw itamError("BAD_REQUEST", `${person.displayName} already has an open ${args.kind} checklist.`);
    }
    let template: Doc<"lifecycleTemplates"> | null = null;
    if (args.templateId) {
      template = await ctx.db.get(args.templateId);
      if (!template || template.tenantId !== tenantId || template.isArchived) throw itamError("NOT_FOUND", "Template was not found.");
      if (template.kind !== args.kind) throw itamError("BAD_REQUEST", "That template is for the other kind of checklist.");
    }
    if (args.dueDay && !isDay(args.dueDay)) throw itamError("BAD_REQUEST", "Due date must be a date.");
    const checklistId = await startChecklist(ctx, {
      person,
      kind: args.kind,
      template,
      trigger: "manual",
      ownerUserId: access.user._id,
      dueDay: args.dueDay || undefined,
      createdByUserId: access.user._id,
      now: Date.now(),
    });
    return { checklistId };
  },
});

async function loadTask(ctx: Reader, tenantId: Id<"tenants">, taskId: Id<"lifecycleTasks">) {
  const task = await ctx.db.get(taskId);
  if (!task || task.tenantId !== tenantId) throw itamError("NOT_FOUND", "Task was not found.");
  const checklist = await loadChecklist(ctx, tenantId, task.checklistId);
  if (checklist.status !== "open") throw itamError("BAD_REQUEST", "This checklist is closed.");
  return { task, checklist };
}

export const setTaskDone = mutation({
  args: { taskId: v.id("lifecycleTasks"), done: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "lifecycle", "people.write");
    const { task, checklist } = await loadTask(ctx, access.company._id, args.taskId);
    if (task.kitReceiptId) throw itamError("BAD_REQUEST", "This kit has already been checked out.");
    if (task.kitId && args.done && hasFeature(access.modules, "receipts") && await activeKit(ctx, access.company._id, task.kitId)) {
      throw itamError("BAD_REQUEST", "Check out the kit to finish this task.");
    }
    if (task.kind === "return_assets" && args.done) {
      const person = await ctx.db.get(checklist.personId);
      if (person && await holdsAnyAsset(ctx, person) && await ctx.db.query("remoteReturns")
        .withIndex("by_checklist_assignment", (q) => q.eq("checklistId", checklist._id)).first()) {
        throw itamError("BAD_REQUEST", "Check in the outstanding equipment first.");
      }
    }
    await ctx.db.patch(task._id, args.done ? { doneAt: Date.now(), doneByUserId: access.user._id } : { doneAt: undefined, doneByUserId: undefined });
    return { ok: true };
  },
});

async function onboardingKit(ctx: Reader, access: Awaited<ReturnType<typeof requireFeature>>, kind: string, kitId: Id<"kits">) {
  if (kind !== "onboarding" || !hasFeature(access.modules, "receipts")) {
    throw itamError("BAD_REQUEST", "Kits need an onboarding checklist and staff receipts.");
  }
  const kit = await activeKit(ctx, access.company._id, kitId);
  if (!kit) throw itamError("NOT_FOUND", "Kit was not found.");
  return kit;
}

export const addTask = mutation({
  args: { checklistId: v.id("lifecycleChecklists"), title: v.string(), kitId: v.optional(v.id("kits")) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "lifecycle", "people.write");
    const checklist = await loadChecklist(ctx, access.company._id, args.checklistId);
    if (checklist.status !== "open") throw itamError("BAD_REQUEST", "This checklist is closed.");
    const tasks = await tasksOf(ctx, checklist._id);
    if (tasks.length >= 100) throw itamError("BAD_REQUEST", "This checklist has too many tasks.");
    const kit = args.kitId ? await onboardingKit(ctx, access, checklist.kind, args.kitId) : null;
    const taskId = await ctx.db.insert("lifecycleTasks", {
      tenantId: checklist.tenantId,
      checklistId: checklist._id,
      order: (tasks.at(-1)?.order ?? -1) + 1,
      kind: "manual",
      kitId: kit?._id,
      title: kit ? `Check out ${kit.name}` : cleanTitle(args.title),
    });
    return { taskId };
  },
});

/** Frees every license seat the person holds and ticks the task. */
export const freeSeats = mutation({
  args: { checklistId: v.id("lifecycleChecklists") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "lifecycle", "people.write");
    assertUnscoped(access.scope, denialFor(access, "lifecycle.license_seats_freed"), "Freeing software license seats");
    const tenantId = access.company._id;
    if (!hasFeature(access.modules, "licenses")) throw itamError("BAD_REQUEST", "Software licenses are turned off for this company.");
    const checklist = await loadChecklist(ctx, tenantId, args.checklistId);
    const person = await ctx.db.get(checklist.personId);
    if (!person || person.tenantId !== tenantId) throw itamError("NOT_FOUND", "That person is not in this company.");
    const freed = await releaseSeatsForPerson(ctx, tenantId, { userId: person.userId, personId: person._id });
    const now = Date.now();
    for (const task of await tasksOf(ctx, checklist._id)) {
      if (task.kind === "free_licenses" && !task.doneAt) await ctx.db.patch(task._id, { doneAt: now, doneByUserId: access.user._id });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "lifecycle.license_seats_freed",
      entityTable: "lifecycleChecklists",
      entityId: checklist._id,
      afterJson: JSON.stringify({ freed }),
    });
    return { freed };
  },
});

export const close = mutation({
  args: { checklistId: v.id("lifecycleChecklists"), outcome: v.union(v.literal("done"), v.literal("cancelled")) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "lifecycle", "people.write");
    const tenantId = access.company._id;
    const checklist = await loadChecklist(ctx, tenantId, args.checklistId);
    if (checklist.status !== "open") throw itamError("BAD_REQUEST", "This checklist is already closed.");
    if (args.outcome === "done") {
      const person = await ctx.db.get(checklist.personId);
      const tasks = await presentTasks(ctx, checklist, person && person.tenantId === tenantId ? person : null);
      if (!checklistProgress(tasks).complete) throw itamError("BAD_REQUEST", "Finish every task first, or cancel the checklist.");
    }
    if (args.outcome === "cancelled" && checklist.kind === "offboarding") await cancelRemoteReturns(ctx, checklist);
    await ctx.db.patch(checklist._id, { status: args.outcome, closedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: `lifecycle.${checklist.kind}_${args.outcome}`,
      entityTable: "lifecycleChecklists",
      entityId: checklist._id,
    });
    return { ok: true };
  },
});

/**
 * IT's receipt for what a leaver handed back: every asset they returned from
 * 30 days before the checklist started until now. Emailed to them when they
 * have an address, and kept on the checklist to print.
 */
export const issueReturnReceipt = mutation({
  args: { checklistId: v.id("lifecycleChecklists"), sendEmail: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "lifecycle", "people.write");
    const tenantId = access.company._id;
    const checklist = await loadChecklist(ctx, tenantId, args.checklistId);
    if (checklist.kind !== "offboarding") throw itamError("BAD_REQUEST", "Return receipts are for offboarding.");
    const person = await ctx.db.get(checklist.personId);
    if (!person || person.tenantId !== tenantId) throw itamError("NOT_FOUND", "That person is not in this company.");
    const items = await returnedAssetsSince(ctx, person, checklist.startedAt - RETURN_RECEIPT_LOOKBACK_MS);
    if (items.length === 0) throw itamError("BAD_REQUEST", "Nothing has been returned yet. Return the assets first.");
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    const number = `RR-${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
    const email = args.sendEmail ? (person.mail ?? person.userPrincipalName ?? undefined) : undefined;
    const issuedAt = Date.now();
    const checkinTemplate = await loadHandoffTemplate(ctx, tenantId, "checkin_email");
    let customCopy: { customHeading: string; customBody: string; customFooter: string } | null = null;
    if (checkinTemplate.isCustom) {
      const companyName = access.company.brandName?.trim() || access.company.name;
      const values = {
        company: companyName,
        person: person.displayName,
        assets: items.map((item) => `${item.assetTag} ${item.name}`).join(", "),
        asset_tag: items[0]?.assetTag ?? "",
        asset_name: items[0]?.name ?? "",
        date: formatHandoffDate(issuedAt, access.company.timeZone ?? null),
        reference: number,
        issued_by: access.user.displayName,
      };
      customCopy = {
        customHeading: renderHandoffText(checkinTemplate.fields.heading, values),
        customBody: renderHandoffText(checkinTemplate.fields.body, values),
        customFooter: renderHandoffText(checkinTemplate.fields.footer, values),
      };
    }
    const receiptId = await ctx.db.insert("returnReceipts", {
      tenantId,
      checklistId: checklist._id,
      personId: person._id,
      personName: person.displayName,
      number,
      items,
      issuedAt,
      issuedByUserId: access.user._id,
      issuedByName: access.user.displayName,
      ...(email ? { email } : {}),
      emailStatus: "not_sent",
      ...customCopy,
    });
    if (email) await ctx.scheduler.runAfter(0, internal.lifecycle.sendReturnReceipt, { receiptId });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "lifecycle.return_receipt_issued",
      entityTable: "lifecycleChecklists",
      entityId: checklist._id,
      afterJson: JSON.stringify({ number, items: items.map((item) => item.assetTag), emailed: Boolean(email) }),
    });
    return { receiptId, number, emailed: Boolean(email) };
  },
});

export const receiptForEmail = internalQuery({
  args: { receiptId: v.id("returnReceipts") },
  handler: async (ctx, args) => {
    const receipt = await ctx.db.get(args.receiptId);
    if (!receipt || !receipt.email) return null;
    const company = await ctx.db.get(receipt.tenantId);
    if (!company) return null;
    const loadedTemplate = (await loadHandoffTemplate(ctx, receipt.tenantId, "checkin_email")).fields;
    const template =
      receipt.customHeading !== undefined || receipt.customBody !== undefined || receipt.customFooter !== undefined
        ? {
            subject: loadedTemplate.subject,
            heading: receipt.customHeading ?? loadedTemplate.heading,
            body: receipt.customBody ?? loadedTemplate.body,
            footer: receipt.customFooter ?? loadedTemplate.footer,
          }
        : loadedTemplate;
    return {
      receipt,
      brand: await companyEmailBrand(ctx, company),
      timeZone: company.timeZone ?? null,
      template,
    };
  },
});

export const recordReceiptEmail = internalMutation({
  args: { receiptId: v.id("returnReceipts"), status: v.union(v.literal("sent"), v.literal("failed"), v.literal("not_configured")) },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.receiptId, { emailStatus: args.status });
    return null;
  },
});

export const sendReturnReceipt = internalAction({
  args: { receiptId: v.id("returnReceipts") },
  handler: async (ctx, args) => {
    const loaded = await ctx.runQuery(internal.lifecycle.receiptForEmail, args);
    if (!loaded) return null;
    const { receipt, brand, timeZone, template } = loaded;
    const rendered = returnReceiptEmail(brand, {
      number: receipt.number,
      personName: receipt.personName,
      issuedByName: receipt.issuedByName,
      issuedAt: receipt.issuedAt,
      items: receipt.items,
      timeZone,
      template,
    });
    const result = await sendEmail({ to: receipt.email!, ...rendered, category: "return_receipt", idempotencyKey: `return-receipt:${receipt._id}` });
    await ctx.runMutation(internal.lifecycle.recordReceiptEmail, {
      receiptId: args.receiptId,
      status: result.status === "sent" ? "sent" : result.status === "skipped" && result.reason === "not_configured" ? "not_configured" : "failed",
    });
    return null;
  },
});
