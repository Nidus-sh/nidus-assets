import { builtInOffboardingTasks, type LifecycleKind } from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { writeAudit } from "./audit";
import { hasFeature, loadModules } from "./features";

type Reader = QueryCtx | MutationCtx;

/** Assets a directory person holds through their account or their directory id (#65), each once. */
export async function heldAssets(ctx: Reader, person: Doc<"directoryPeople">) {
  const rows: Doc<"custodyAssignments">[] = [];
  if (person.userId) {
    const userId = person.userId;
    rows.push(
      ...(await ctx.db
        .query("custodyAssignments")
        .withIndex("by_user_status", (q) => q.eq("tenantId", person.tenantId).eq("assigneeId", userId).eq("status", "active"))
        .take(200)),
    );
  }
  rows.push(
    ...(await ctx.db
      .query("custodyAssignments")
      .withIndex("by_person_status", (q) => q.eq("tenantId", person.tenantId).eq("assigneePersonId", person._id).eq("status", "active"))
      .take(200)),
  );
  const seen = new Set<string>();
  const assets: Array<{ assignmentId: Id<"custodyAssignments">; locationId?: Id<"locations">; assetId: Id<"assets">; assetTag: string; name: string }> = [];
  for (const row of rows) {
    if (row.status !== "active" || seen.has(row.assetId)) continue;
    seen.add(row.assetId);
    const asset = await ctx.db.get(row.assetId);
    if (asset && asset.tenantId === person.tenantId) assets.push({ assignmentId: row._id, locationId: asset.locationId, assetId: asset._id, assetTag: asset.assetTag, name: asset.name });
  }
  return assets.sort((left, right) => left.assetTag.localeCompare(right.assetTag));
}

/** Whether the person still holds any asset. Stops at the first active custody row (#172). */
export async function holdsAnyAsset(ctx: Reader, person: Doc<"directoryPeople">) {
  const queries = [
    ctx.db
      .query("custodyAssignments")
      .withIndex("by_person_status", (q) => q.eq("tenantId", person.tenantId).eq("assigneePersonId", person._id).eq("status", "active")),
  ];
  if (person.userId) {
    const userId = person.userId;
    queries.push(
      ctx.db
        .query("custodyAssignments")
        .withIndex("by_user_status", (q) => q.eq("tenantId", person.tenantId).eq("assigneeId", userId).eq("status", "active")),
    );
  }
  for (const query of queries) {
    for await (const row of query) {
      if (row.status !== "active") continue;
      const asset = await ctx.db.get(row.assetId);
      if (asset && asset.tenantId === person.tenantId) return true;
    }
  }
  return false;
}

/** Whether the person still holds any license seat, through their directory id or account. */
export async function holdsAnySeat(ctx: Reader, person: Doc<"directoryPeople">) {
  const byPerson = await ctx.db
    .query("licenseSeats")
    .withIndex("by_company_and_person", (q) => q.eq("tenantId", person.tenantId).eq("personId", person._id))
    .first();
  if (byPerson) return true;
  if (!person.userId) return false;
  const userId = person.userId;
  const byUser = await ctx.db
    .query("licenseSeats")
    .withIndex("by_company_and_user", (q) => q.eq("tenantId", person.tenantId).eq("userId", userId))
    .first();
  return byUser !== null;
}

/** Custody the person returned since `since`, newest first, each asset once. */
export async function returnedAssetsSince(ctx: Reader, person: Doc<"directoryPeople">, since: number) {
  const rows: Doc<"custodyAssignments">[] = [];
  if (person.userId) {
    const userId = person.userId;
    rows.push(
      ...(await ctx.db
        .query("custodyAssignments")
        .withIndex("by_user_status", (q) => q.eq("tenantId", person.tenantId).eq("assigneeId", userId).eq("status", "returned").gte("returnedAt", since))
        .order("desc").take(500)),
    );
  }
  rows.push(
    ...(await ctx.db
      .query("custodyAssignments")
      .withIndex("by_person_status", (q) => q.eq("tenantId", person.tenantId).eq("assigneePersonId", person._id).eq("status", "returned").gte("returnedAt", since))
      .order("desc").take(500)),
  );
  const items: Array<{ assetId: Id<"assets">; assetTag: string; name: string; returnedAt: number; condition?: string }> = [];
  const seen = new Set<string>();
  for (const row of rows.sort((left, right) => (right.returnedAt ?? 0) - (left.returnedAt ?? 0))) {
    if (row.status !== "returned" || !row.returnedAt || row.returnedAt < since || seen.has(row.assetId)) continue;
    seen.add(row.assetId);
    const asset = await ctx.db.get(row.assetId);
    if (!asset || asset.tenantId !== person.tenantId) continue;
    items.push({
      assetId: asset._id,
      assetTag: asset.assetTag,
      name: asset.name,
      returnedAt: row.returnedAt,
      ...(row.returnCondition ? { condition: row.returnCondition } : {}),
    });
  }
  return items;
}

/** License seats held by the person's account or directory id. */
export async function heldSeats(ctx: Reader, person: Doc<"directoryPeople">) {
  const seats = await ctx.db
    .query("licenseSeats")
    .withIndex("by_company_and_person", (q) => q.eq("tenantId", person.tenantId).eq("personId", person._id))
    .take(200);
  if (person.userId) {
    const userId = person.userId;
    for (const seat of await ctx.db
      .query("licenseSeats")
      .withIndex("by_company_and_user", (q) => q.eq("tenantId", person.tenantId).eq("userId", userId))
      .take(200)) {
      if (!seats.some((row) => row._id === seat._id)) seats.push(seat);
    }
  }
  return seats;
}

export async function openChecklistFor(ctx: Reader, personId: Id<"directoryPeople">, kind: LifecycleKind) {
  return await ctx.db
    .query("lifecycleChecklists")
    .withIndex("by_person_kind_status", (q) => q.eq("personId", personId).eq("kind", kind).eq("status", "open"))
    .first();
}

export async function startChecklist(
  ctx: MutationCtx,
  args: {
    person: Doc<"directoryPeople">;
    kind: LifecycleKind;
    template: Doc<"lifecycleTemplates"> | null;
    trigger: "directory" | "manual";
    ownerUserId?: Id<"users">;
    dueDay?: string;
    createdByUserId?: Id<"users">;
    now: number;
  },
) {
  const { person, kind, template, now } = args;
  const modules = await loadModules(ctx, person.tenantId);
  const checklistId = await ctx.db.insert("lifecycleChecklists", {
    tenantId: person.tenantId,
    kind,
    personId: person._id,
    personName: person.displayName,
    ...(template ? { templateId: template._id } : {}),
    status: "open",
    trigger: args.trigger,
    ...(args.ownerUserId ? { ownerUserId: args.ownerUserId } : {}),
    ...(args.dueDay ? { dueDay: args.dueDay } : {}),
    startedAt: now,
    ...(args.createdByUserId ? { createdByUserId: args.createdByUserId } : {}),
  });
  const tasks: Array<{ kind: Doc<"lifecycleTasks">["kind"]; title: string; description?: string; kitId?: Id<"kits"> }> = [
    ...(kind === "offboarding" ? builtInOffboardingTasks(hasFeature(modules, "licenses")) : []),
    ...(template?.steps ?? []).map((step) => ({ kind: "manual" as const, title: step.title, description: step.description })),
  ];
  if (kind === "onboarding" && template?.kitId && hasFeature(modules, "receipts")) {
    const kit = await ctx.db.get(template.kitId);
    if (kit && !kit.isArchived && kit.tenantId === person.tenantId) {
      tasks.push({ kind: "manual", title: `Check out ${kit.name}`, kitId: kit._id });
    }
  }
  let order = 0;
  for (const task of tasks) {
    await ctx.db.insert("lifecycleTasks", {
      tenantId: person.tenantId,
      checklistId,
      order: order++,
      kind: task.kind,
      kitId: task.kitId,
      title: task.title,
      ...(task.description ? { description: task.description } : {}),
    });
  }
  await writeAudit(ctx, {
    tenantId: person.tenantId,
    ...(args.createdByUserId ? { actorUserId: args.createdByUserId } : {}),
    action: `lifecycle.${kind}_started`,
    entityTable: "lifecycleChecklists",
    entityId: checklistId,
    afterJson: JSON.stringify({ person: person.displayName, trigger: args.trigger, tasks: tasks.length }),
  });
  return checklistId;
}

/**
 * Directory sync saw a join or a leave. Starts a checklist when the module is
 * on, the company has an auto-start template for that kind, and the person
 * has no open checklist of that kind.
 */
export async function startFromDirectory(ctx: MutationCtx, person: Doc<"directoryPeople">, kind: LifecycleKind, now: number) {
  if (person.excluded || !hasFeature(await loadModules(ctx, person.tenantId), "lifecycle")) return null;
  const templates = await ctx.db
    .query("lifecycleTemplates")
    .withIndex("by_company_and_kind", (q) => q.eq("tenantId", person.tenantId).eq("kind", kind))
    .take(50);
  const template = templates.find((row) => row.autoStart && !row.isArchived) ?? null;
  if (!template || (await openChecklistFor(ctx, person._id, kind))) return null;
  return await startChecklist(ctx, { person, kind, template, trigger: "directory", now });
}
