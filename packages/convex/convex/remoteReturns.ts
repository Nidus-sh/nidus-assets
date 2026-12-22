import { isContactEmail, isDay } from "@itam/shared";
import { v, type ObjectType } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { checkInAsset } from "./custody";
import { writeAudit } from "./lib/audit";
import { isDemoCompany, requireCompanyDoc } from "./lib/company";
import { companyEmailBrand } from "./lib/email/brand";
import { sendEmail } from "./lib/email/send";
import { layout } from "./lib/email/templates";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules, requireFeature } from "./lib/features";
import { openChecklistFor } from "./lib/lifecycle";
import { assertInScope, denialFor, inScope, type LocationScope } from "./lib/locationScope";
import { notifyUsers } from "./lib/notifyFanout";

const DAY = 86_400_000;
const keys = { checklistId: v.id("lifecycleChecklists"), assignmentId: v.id("custodyAssignments") };
type Keys = ObjectType<typeof keys>;

export const openForPerson = query({
  args: { personId: v.id("directoryPeople") },
  returns: v.union(v.id("lifecycleChecklists"), v.null()),
  handler: async (ctx, { personId }) => {
    const access = await requireFeature(ctx, "lifecycle", "people.read");
    await requireCompanyDoc(await ctx.db.get(personId), access.company._id, "Person was not found.");
    return (await openChecklistFor(ctx, personId, "offboarding"))?._id ?? null;
  },
});

// Derive receipt from custody so check-in from the asset page works too.
export async function shipmentsFor(ctx: QueryCtx, checklist: Doc<"lifecycleChecklists">, scope: LocationScope, manage: boolean) {
  const rows = await ctx.db
    .query("remoteReturns")
    .withIndex("by_checklist_assignment", (q) => q.eq("checklistId", checklist._id))
    .take(500);
  const shipments = [];
  for (const row of rows) {
    if (row.tenantId !== checklist.tenantId) continue;
    const assignment = await ctx.db.get(row.assignmentId);
    const asset = await ctx.db.get(row.assetId);
    const editable = manage && asset?.tenantId === checklist.tenantId && inScope(scope, asset.locationId);
    const received = assignment?.status === "returned" && (!checklist.closedAt || (assignment.returnedAt ?? 0) <= checklist.closedAt);
    let status: "requested" | "shipped" | "received" | "inspected" | "cancelled";
    if (row.inspectedAt) status = "inspected";
    else if (received) status = "received";
    else if (assignment?.status !== "active" || checklist.status === "cancelled") status = "cancelled";
    else status = row.shippedAt ? "shipped" : "requested";
    shipments.push({
      assignmentId: row.assignmentId,
      assetId: row.assetId,
      assetTag: row.assetTag,
      name: row.name,
      status,
      dueDay: row.dueDay,
      requestedAt: row.requestedAt,
      shippedAt: row.shippedAt,
      receivedAt: received ? assignment?.returnedAt : undefined,
      inspectedAt: row.inspectedAt,
      remindedAt: row.remindedAt,
      details: editable
        ? {
            address: row.address,
            labelUrl: row.labelUrl,
            email: row.email,
            emailStatus: row.emailStatus,
            tracking: row.tracking,
            revision: row.revision,
          }
        : null,
    });
  }
  return shipments;
}

/** Leave independent account-offboarding flags intact when a checklist is cancelled. */
export async function cancelRemoteReturns(ctx: MutationCtx, checklist: Doc<"lifecycleChecklists">) {
  const rows = await ctx.db
    .query("remoteReturns")
    .withIndex("by_checklist_assignment", (q) => q.eq("checklistId", checklist._id))
    .take(500);
  for (const row of rows) {
    const assignment = await ctx.db.get(row.assignmentId);
    if (assignment?.tenantId !== checklist.tenantId || assignment.status !== "active" || assignment.returnRequestedAt !== row.requestedAt)
      continue;
    const holder = assignment.assigneeId ? await ctx.db.get(assignment.assigneeId) : null;
    if (!holder || holder.lifecycle === "active") await ctx.db.patch(assignment._id, { returnRequestedAt: undefined });
  }
}

async function load(ctx: MutationCtx, args: Keys) {
  const access = await requireFeature(ctx, "lifecycle", "people.write");
  const tenantId = access.company._id;
  const checklist = await requireCompanyDoc(await ctx.db.get(args.checklistId), tenantId, "Checklist was not found.");
  if (checklist.kind !== "offboarding" || checklist.status !== "open") {
    throw itamError("BAD_REQUEST", "Choose an open offboarding checklist.");
  }
  const person = await requireCompanyDoc(await ctx.db.get(checklist.personId), tenantId, "Person was not found.");
  const assignment = await requireCompanyDoc(await ctx.db.get(args.assignmentId), tenantId, "Assignment was not found.");
  if (
    assignment.assigneePersonId ? assignment.assigneePersonId !== person._id : !person.userId || assignment.assigneeId !== person.userId
  ) {
    throw itamError("BAD_REQUEST", "This assignment belongs to someone else.");
  }
  const asset = await requireCompanyDoc(await ctx.db.get(assignment.assetId), tenantId, "Asset was not found.");
  assertInScope(access.scope, asset.locationId, denialFor(access, "lifecycle.return"));
  const row = await ctx.db
    .query("remoteReturns")
    .withIndex("by_checklist_assignment", (q) => q.eq("checklistId", checklist._id).eq("assignmentId", assignment._id))
    .unique();
  const audit = async (event: string) =>
    writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: `lifecycle.return_${event}`,
      entityTable: "lifecycleChecklists",
      entityId: checklist._id,
      afterJson: JSON.stringify({ assignmentId: assignment._id, assetId: asset._id }),
    });
  return { access, tenantId, assignment, checklist, asset, row, audit };
}

function shippingLabel(value: string | undefined) {
  if (!value?.trim()) return undefined;
  let url: URL | null;
  try {
    url = new URL(value.trim());
  } catch {
    url = null;
  }
  if (!url || url.protocol !== "https:" || url.username || url.password || url.href.length > 2048) {
    throw itamError("BAD_REQUEST", "Use an HTTPS link to the return label.");
  }
  return url.href;
}

export const request = mutation({
  args: {
    ...keys,
    revision: v.optional(v.number()),
    address: v.string(),
    dueDay: v.string(),
    labelUrl: v.optional(v.string()),
    tracking: v.optional(v.string()),
    email: v.optional(v.string()),
  },
  returns: v.id("remoteReturns"),
  handler: async (ctx, args) => {
    const { access, tenantId, assignment, checklist, asset, row, audit } = await load(ctx, args);
    if (assignment.status !== "active" || row?.shippedAt) throw itamError("BAD_REQUEST", "This return is no longer awaiting shipment.");
    if (row?.revision !== args.revision) throw itamError("CONFLICT", "The request changed. Reload the checklist.");
    const address = args.address.trim();
    const email = args.email?.trim() || undefined;
    const tracking = args.tracking?.trim() || undefined;
    if (!address || address.length > 500) throw itamError("BAD_REQUEST", "Enter a return address up to 500 characters.");
    if (email && !isContactEmail(email)) throw itamError("BAD_REQUEST", "Check the recipient email address.");
    if (tracking && tracking.length > 120) throw itamError("BAD_REQUEST", "Use a tracking number up to 120 characters.");
    if (!isDay(args.dueDay)) throw itamError("BAD_REQUEST", "Choose a valid return date.");
    const now = Date.now();
    const revision = (row?.revision ?? 0) + 1;
    const fields = {
      address,
      dueDay: args.dueDay,
      labelUrl: shippingLabel(args.labelUrl),
      tracking,
      revision,
      email,
      emailStatus: email ? ("pending" as const) : undefined,
      remindedAt: undefined,
    };
    const id =
      row?._id ??
      (await ctx.db.insert("remoteReturns", {
        tenantId,
        checklistId: checklist._id,
        assignmentId: assignment._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        requestedBy: access.user._id,
        requestedAt: now,
        ...fields,
      }));
    if (row) await ctx.db.patch(id, fields);
    if (!row && !assignment.returnRequestedAt) await ctx.db.patch(assignment._id, { returnRequestedAt: now });
    const tasks = await ctx.db
      .query("lifecycleTasks")
      .withIndex("by_checklist", (q) => q.eq("checklistId", checklist._id))
      .take(200);
    const task = tasks.find((item) => item.kind === "return_assets");
    if (task?.doneAt) await ctx.db.patch(task._id, { doneAt: undefined, doneByUserId: undefined });
    if (email) await ctx.scheduler.runAfter(0, internal.remoteReturns.send, { id, revision, reminder: false });
    const first = Date.parse(args.dueDay + "T09:00:00Z") + DAY;
    await ctx.scheduler.runAt(Math.max(first, now + DAY), internal.remoteReturns.remind, { id, revision });
    await audit(row ? "updated" : "requested");
    return id;
  },
});

export const advance = mutation({
  args: { ...keys, status: v.union(v.literal("shipped"), v.literal("received"), v.literal("inspected")), tracking: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { assignment, asset, row, audit } = await load(ctx, args);
    if (!row || row.inspectedAt) throw itamError("BAD_REQUEST", "No open request for this assignment.");
    if (args.status === "inspected") {
      if (assignment.status !== "returned") throw itamError("BAD_REQUEST", "Receive the asset first.");
      await ctx.db.patch(row._id, { inspectedAt: Date.now() });
    } else {
      if (assignment.status !== "active") throw itamError("CONFLICT", "The assignment has ended.");
      if (args.status === "received") {
        await checkInAsset(ctx, { assetId: asset._id }, assignment._id);
      } else {
        if (row.shippedAt) throw itamError("BAD_REQUEST", "Already shipped.");
        const tracking = args.tracking?.trim() || row.tracking;
        if (!tracking || tracking.length > 120) throw itamError("BAD_REQUEST", "Enter the tracking number (up to 120 characters).");
        await ctx.db.patch(row._id, { shippedAt: Date.now(), tracking });
      }
    }
    await audit(args.status);
    return null;
  },
});

const job = { id: v.id("remoteReturns"), revision: v.number() };

async function pending(ctx: QueryCtx, id: Id<"remoteReturns">, revision: number) {
  const row = await ctx.db.get(id);
  if (!row || row.revision !== revision) return null;
  const checklist = await ctx.db.get(row.checklistId);
  const assignment = await ctx.db.get(row.assignmentId);
  if (checklist?.status !== "open" || assignment?.status !== "active") return null;
  const company = await ctx.db.get(row.tenantId);
  if (company?.status !== "active" || !hasFeature(await loadModules(ctx, row.tenantId), "lifecycle")) return null;
  return { row, company, checklist };
}

export const remind = internalMutation({
  args: job,
  returns: v.null(),
  handler: async (ctx, { id, revision }) => {
    const current = await pending(ctx, id, revision);
    if (!current) return null;
    const { row, checklist } = current;
    const now = Date.now();
    if (row.dueDay >= new Date(now).toISOString().slice(0, 10) || (row.remindedAt && now - row.remindedAt < 7 * DAY)) return null;
    await notifyUsers(ctx, {
      tenantId: row.tenantId,
      userIds: [row.requestedBy, checklist.ownerUserId ?? row.requestedBy],
      severity: "info",
      title: "Equipment return overdue",
      body: `${row.assetTag} was due ${row.dueDay}. ${row.shippedAt ? "Check the shipment." : "Awaiting shipment."}`,
      href: `/lifecycle/${row.checklistId}`,
      digestKey: `return:${id}:${now}`,
      ruleKey: "remote_return",
      channels: [],
      now,
    });
    await ctx.db.patch(id, { remindedAt: now });
    if (row.email && !row.shippedAt) await ctx.scheduler.runAfter(0, internal.remoteReturns.send, { id, revision, reminder: true });
    await ctx.scheduler.runAfter(7 * DAY, internal.remoteReturns.remind, { id, revision });
    return null;
  },
});

const mail = { ...job, reminder: v.boolean() };
export const message = internalQuery({
  args: mail,
  returns: v.union(
    v.null(),
    v.object({
      to: v.string(),
      subject: v.string(),
      html: v.string(),
      text: v.string(),
      idempotencyKey: v.string(),
    }),
  ),
  handler: async (ctx, { id, revision, reminder }) => {
    const current = await pending(ctx, id, revision);
    if (!current || current.row.shippedAt || !current.row.email || isDemoCompany(current.company)) return null;
    const { row, company } = current;
    const brand = await companyEmailBrand(ctx, company);
    const heading = reminder ? "Your equipment return is overdue" : "Please return your equipment";
    const rendered = layout(brand, {
      subject: heading,
      heading,
      preheader: `Return ${row.assetTag} to ${brand.name} by ${row.dueDay}.`,
      blocks: [
        { kind: "p", text: `Please send this equipment back to ${brand.name}. Contact IT if you need help or have already sent it.` },
        {
          kind: "facts",
          rows: [
            ["Equipment", `${row.assetTag} · ${row.name}`],
            ["Due", row.dueDay],
            ["Ship to", row.address.replace(/\r?\n/g, ", ")],
            ...(row.tracking ? [["Tracking", row.tracking] as [string, string]] : []),
          ],
        },
        ...(row.labelUrl ? [{ kind: "button" as const, label: "Open return label", href: row.labelUrl }] : []),
      ],
    });
    return { to: current.row.email, ...rendered, idempotencyKey: `return:${id}:${revision}:${reminder ? row.remindedAt : "request"}` };
  },
});

export const recordDelivery = internalMutation({
  args: { ...job, status: v.union(v.literal("sent"), v.literal("failed"), v.literal("skipped")) },
  returns: v.null(),
  handler: async (ctx, { id, revision, status }) => {
    if ((await ctx.db.get(id))?.revision === revision) await ctx.db.patch(id, { emailStatus: status });
    return null;
  },
});

export const send = internalAction({
  args: mail,
  returns: v.null(),
  handler: async (ctx, args) => {
    const message = await ctx.runQuery(internal.remoteReturns.message, args);
    const result = message ? await sendEmail({ ...message, category: "remote_return" }) : null;
    await ctx.runMutation(internal.remoteReturns.recordDelivery, {
      id: args.id,
      revision: args.revision,
      status: result?.status ?? "skipped",
    });
    return null;
  },
});
