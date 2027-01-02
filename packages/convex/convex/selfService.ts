/**
 * Staff self-service portal (#144):
 * - "My equipment": assets, issued stock, loaners, pending handoffs
 *   (acknowledgments and staff receipts), and the person's hardware requests.
 * - Hardware requests (new hardware, replacement, accessory) land in Approvals
 *   for IT (`assets.assign`).
 * - Problem reporting on a held asset opens a repair (`maintenanceRecords`)
 *   or a Freshdesk ticket linked to the asset.
 *
 * Every self-service endpoint authenticates with `requireActor` so any signed-in
 * staff member can manage their own equipment without needing broad IT roles.
 */
import {
  EQUIPMENT_REQUEST_KIND_LABELS,
  EQUIPMENT_REQUEST_STATUS_LABELS,
  TICKETING_PROVIDERS,
  TICKETING_PROVIDER_LABELS,
  loanOverdue,
  receiptReference,
  ticketingTicketHref,
  type EquipmentRequestKind,
  type Permission,
  type TicketingProvider,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { grantsForUser, requireActor, requirePermission } from "./lib/access";
import { personForUser } from "./lib/assignees";
import { writeAudit } from "./lib/audit";
import { hasEntitlement } from "./lib/billing";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules } from "./lib/features";
import { inScope, loadLocationScope, type LocationScope } from "./lib/locationScope";
import { ingestIncomingTickets } from "./lib/freshdeskIngest";
import { createTicketingTicket } from "./lib/ticketingFetch";
import {
  freshdeskEnvRuntime,
  runtimeBaseOrigin,
  runtimeSecrets,
  ticketingProviderRows,
  ticketingRuntimeFromRow,
  type TicketingRuntime,
} from "./lib/ticketingSources";
import { localDevBypassEnabled } from "./lib/localDevBypass";
import { notifyUsers } from "./lib/notifyFanout";
import { readLines, recipientReceipts } from "./lib/receipts";
import {
  equipmentRequestKind,
  equipmentRequestUrgency,
  problemReportChannel,
  ticketingProvider,
} from "./validators";

type Reader = QueryCtx | MutationCtx;

const HOLDING_CAP = 100;
const STOCK_CAP = 50;
const REQUEST_CAP = 100;
const TITLE_MAX = 120;
const DETAILS_MAX = 1000;
const NOTE_MAX = 400;
const SUMMARY_MAX = 160;

function freshdeskDryRun(): "fixtures" | "fail" | null {
  const mode = process.env.ITAM_FRESHDESK_DRY_RUN?.trim();
  if (mode === "fail") return "fail";
  if (mode === "fixtures" || localDevBypassEnabled()) return "fixtures";
  return null;
}

async function resolveTicketingForCompany(
  ctx: Reader,
  company: Doc<"tenants">,
  provider: TicketingProvider,
): Promise<TicketingRuntime | null> {
  const modules = await loadModules(ctx, company._id);
  if (!hasFeature(modules, "support")) return null;
  if (!(await hasEntitlement(ctx, company, "freshdesk"))) return null;
  const rows = await ticketingProviderRows(ctx, company._id, provider);
  const row = rows[0] ?? null;
  const now = Date.now();
  if (row) {
    return ticketingRuntimeFromRow(provider, row, now);
  }
  if (provider === "freshdesk") {
    return freshdeskEnvRuntime(company.slug, now);
  }
  return null;
}

async function resolveAvailableTicketingProviders(ctx: Reader, company: Doc<"tenants">) {
  const available: Array<{ provider: TicketingProvider; label: string; runtime: TicketingRuntime }> = [];
  for (const provider of TICKETING_PROVIDERS) {
    const runtime = await resolveTicketingForCompany(ctx, company, provider);
    if (runtime) {
      available.push({ provider, label: TICKETING_PROVIDER_LABELS[provider], runtime });
    }
  }
  return available;
}

/** Active users in this company who hold a given permission and whose location scope covers the target item. */
async function staffWithPermission(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  permission: Permission,
  locationId?: Id<"locations"> | null,
) {
  const grantRows = await ctx.db
    .query("userRoleGrants")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .collect();
  const seen = new Set<Id<"users">>();
  const matched: Id<"users">[] = [];
  for (const grant of grantRows) {
    if (grant.tenantId !== tenantId || seen.has(grant.userId)) continue;
    seen.add(grant.userId);
    const user = await ctx.db.get(grant.userId);
    if (!user || user.tenantId !== tenantId || user.isArchived || !user.accountEnabled || user.lifecycle !== "active") {
      continue;
    }
    const { permissions } = await grantsForUser(ctx, user);
    if (!permissions.includes(permission)) continue;
    const scope = await loadLocationScope(ctx, { user, permissions });
    if (!scope.all && (!locationId || !inScope(scope, locationId))) continue;
    matched.push(user._id);
  }
  return matched;
}

export async function requestInScope(ctx: Reader, scope: LocationScope, row: Doc<"equipmentRequests">) {
  if (scope.all) return true;
  if (!row.assetId) return false;
  const asset = await ctx.db.get(row.assetId);
  return Boolean(asset && asset.tenantId === row.tenantId && inScope(scope, asset.locationId));
}

/** Active custody assignments held by this user or their linked directory person. */
async function heldAssignments(ctx: Reader, tenantId: Id<"tenants">, userId: Id<"users">, personId: Id<"directoryPeople"> | undefined) {
  const map = new Map<Id<"custodyAssignments">, Doc<"custodyAssignments">>();
  const byUser = await ctx.db
    .query("custodyAssignments")
    .withIndex("by_company_and_assignee", (q) => q.eq("tenantId", tenantId).eq("assigneeId", userId))
    .take(HOLDING_CAP);
  for (const row of byUser) {
    if (row.status === "active") map.set(row._id, row);
  }
  if (personId) {
    const byPerson = await ctx.db
      .query("custodyAssignments")
      .withIndex("by_company_and_assignee_person", (q) => q.eq("tenantId", tenantId).eq("assigneePersonId", personId))
      .take(HOLDING_CAP);
    for (const row of byPerson) {
      if (row.status === "active") map.set(row._id, row);
    }
  }
  return [...map.values()].sort((left, right) => right.assignedAt - left.assignedAt);
}

/** Active or reserved loaners for this user or their linked directory person. */
async function userLoans(ctx: Reader, tenantId: Id<"tenants">, userId: Id<"users">, personId: Id<"directoryPeople"> | undefined) {
  const rows = await ctx.db
    .query("loans")
    .withIndex("by_company_and_user", (q) => q.eq("tenantId", tenantId).eq("userId", userId))
    .take(HOLDING_CAP);
  const byId = new Map<Id<"loans">, Doc<"loans">>();
  for (const row of rows) {
    if (row.status === "checked_out" || row.status === "reserved") byId.set(row._id, row);
  }
  if (personId) {
    for (const status of ["checked_out", "reserved"] as const) {
      const open = await ctx.db
        .query("loans")
        .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", status))
        .take(200);
      for (const row of open) {
        if (row.personId === personId) byId.set(row._id, row);
      }
    }
  }
  return [...byId.values()].sort((left, right) => left.endAt - right.endAt);
}

/** True when the caller currently holds the asset (via custody assignment or checked-out loaner). */
async function userHoldsAsset(
  ctx: Reader,
  tenantId: Id<"tenants">,
  userId: Id<"users">,
  personId: Id<"directoryPeople"> | undefined,
  assetId: Id<"assets">,
): Promise<boolean> {
  const assignments = await heldAssignments(ctx, tenantId, userId, personId);
  if (assignments.some((row) => row.assetId === assetId)) return true;
  const loans = await userLoans(ctx, tenantId, userId, personId);
  return loans.some((loan) => loan.status === "checked_out" && loan.assetId === assetId);
}

export async function describeRequests(ctx: Reader, tenantId: Id<"tenants">, rows: Doc<"equipmentRequests">[]) {
  const items = [];
  for (const row of rows) {
    if (row.tenantId !== tenantId) continue;
    const requester = await ctx.db.get(row.requesterUserId);
    const asset = row.assetId ? await ctx.db.get(row.assetId) : null;
    const category = row.categoryId ? await ctx.db.get(row.categoryId) : null;
    const decider = row.decidedByUserId ? await ctx.db.get(row.decidedByUserId) : null;
    const fulfiller = row.fulfilledByUserId ? await ctx.db.get(row.fulfilledByUserId) : null;
    items.push({
      id: row._id,
      kind: row.kind,
      kindLabel: EQUIPMENT_REQUEST_KIND_LABELS[row.kind],
      title: row.title,
      details: row.details ?? null,
      urgency: row.urgency,
      status: row.status,
      statusLabel: EQUIPMENT_REQUEST_STATUS_LABELS[row.status],
      requesterUserId: row.requesterUserId,
      requesterName: requester && requester.tenantId === tenantId ? requester.displayName : "Unknown user",
      requesterEmail: requester && requester.tenantId === tenantId ? (requester.email ?? null) : null,
      assetId: asset && asset.tenantId === tenantId ? asset._id : null,
      assetTag: asset && asset.tenantId === tenantId ? asset.assetTag : null,
      assetName: asset && asset.tenantId === tenantId ? asset.name : null,
      categoryId: category && category.tenantId === tenantId ? category._id : null,
      categoryName: category && category.tenantId === tenantId ? category.name : null,
      catalogItemId: row.catalogItemId ?? null,
      purchaseOrderId: row.purchaseOrderId ?? null,
      decidedByName: decider && decider.tenantId === tenantId ? decider.displayName : null,
      decidedAt: row.decidedAt ?? null,
      decisionNote: row.decisionNote ?? null,
      fulfilledByName: fulfiller && fulfiller.tenantId === tenantId ? fulfiller.displayName : null,
      fulfilledAt: row.fulfilledAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }
  return items;
}

/* ------------------------------- My equipment -------------------------------- */

/** Everything the signed-in person holds, pending handoffs, and their hardware requests. */
export const myEquipment = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireActor(ctx);
    const tenantId = access.company._id;
    const userId = access.user._id;
    const person = await personForUser(ctx, tenantId, userId);
    const personId = person?._id;
    const now = Date.now();
    const modules = await loadModules(ctx, tenantId);

    // 1. Held assets
    const assignments = await heldAssignments(ctx, tenantId, userId, personId);
    const assets = [];
    for (const assignment of assignments) {
      const asset = await ctx.db.get(assignment.assetId);
      if (!asset || asset.tenantId !== tenantId || asset.isArchived) continue;
      const category = await ctx.db.get(asset.categoryId);
      const serials = await ctx.db
        .query("assetSerials")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(5);
      const primarySerial = serials.find((s) => s.tenantId === tenantId && s.isPrimary) ?? serials.find((s) => s.tenantId === tenantId);
      const openRepairs = await ctx.db
        .query("maintenanceRecords")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(20);
      const openRepairCount = openRepairs.filter((r) => r.tenantId === tenantId && r.status === "open").length;
      assets.push({
        assignmentId: assignment._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        make: asset.make ?? null,
        model: asset.model ?? null,
        categoryName: category && category.tenantId === tenantId ? category.name : "Asset",
        condition: asset.condition,
        serialRaw: primarySerial?.serialRaw ?? null,
        assignedAt: assignment.assignedAt,
        handoffComplete: assignment.acknowledgedAt !== undefined,
        acknowledgedAt: assignment.acknowledgedAt ?? null,
        returnRequestedAt: assignment.returnRequestedAt ?? null,
        warrantyExpiresAt: asset.warrantyExpiresAt ?? null,
        openRepairCount,
      });
    }

    // 2. Issued stock
    const stockMap = new Map<Id<"stockMovements">, Doc<"stockMovements">>();
    const byUserStock = await ctx.db
      .query("stockMovements")
      .withIndex("by_company_and_recipient_user", (q) => q.eq("tenantId", tenantId).eq("recipientUserId", userId))
      .order("desc")
      .take(STOCK_CAP);
    for (const row of byUserStock) {
      if (row.movementType === "issue") stockMap.set(row._id, row);
    }
    if (personId) {
      const byPersonStock = await ctx.db
        .query("stockMovements")
        .withIndex("by_company_and_recipient_person", (q) => q.eq("tenantId", tenantId).eq("recipientPersonId", personId))
        .order("desc")
        .take(STOCK_CAP);
      for (const row of byPersonStock) {
        if (row.movementType === "issue") stockMap.set(row._id, row);
      }
    }
    const orderedStock = [...stockMap.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, STOCK_CAP);
    const stock = [];
    for (const row of orderedStock) {
      const item = await ctx.db.get(row.stockItemId);
      if (!item || item.tenantId !== tenantId) continue;
      stock.push({
        movementId: row._id,
        stockItemId: item._id,
        sku: item.sku,
        name: item.name,
        quantity: Math.abs(row.quantity),
        unit: item.unit,
        reason: row.reason ?? null,
        issuedAt: row.createdAt,
      });
    }

    // 3. Active & upcoming loaners
    const rawLoans = await userLoans(ctx, tenantId, userId, personId);
    const loaners = [];
    for (const loan of rawLoans) {
      const asset = await ctx.db.get(loan.assetId);
      if (!asset || asset.tenantId !== tenantId || asset.isArchived) continue;
      loaners.push({
        loanId: loan._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        assetName: asset.name,
        status: loan.status as "reserved" | "checked_out",
        startAt: loan.startAt,
        endAt: loan.endAt,
        purpose: loan.purpose ?? null,
        overdue: loanOverdue(loan, now),
      });
    }

    // 4. Pending handoffs (staff receipts + single-asset acknowledgments not already on a pending receipt)
    const receiptsOn = hasFeature(modules, "receipts");
    const pendingReceipts = [];
    const coveredAssignmentIds = new Set<string>();
    if (receiptsOn) {
      const myReceipts = await recipientReceipts(ctx, tenantId, { userId, ...(personId ? { personId } : {}) }, "pending");
      for (const receipt of myReceipts) {
        if (receipt.status !== "pending") continue;
        const lines = readLines(receipt);
        for (const line of lines) {
          if (line.kind === "asset") coveredAssignmentIds.add(line.custodyAssignmentId);
        }
        pendingReceipts.push({
          id: receipt._id,
          reference: receiptReference(receipt.contentHash),
          lineCount: receipt.lineCount,
          requestedAt: receipt.requestedAt,
          items: lines.map((line) => ({
            kind: line.kind,
            label: line.kind === "asset" ? `${line.assetTag} ${line.name}` : `${line.quantity} × ${line.name}`,
          })),
        });
      }
    }

    const ackRows = await ctx.db
      .query("acknowledgments")
      .withIndex("by_company_user_status", (q) =>
        q.eq("tenantId", tenantId).eq("userId", userId).eq("status", "pending"),
      )
      .take(HOLDING_CAP);
    const pendingAcknowledgments = [];
    for (const ack of ackRows) {
      if (coveredAssignmentIds.has(ack.custodyAssignmentId)) continue;
      const assignment = await ctx.db.get(ack.custodyAssignmentId);
      const asset = assignment ? await ctx.db.get(assignment.assetId) : null;
      if (!assignment || assignment.tenantId !== tenantId || assignment.status !== "active") continue;
      if (!asset || asset.tenantId !== tenantId || asset.isArchived) continue;
      pendingAcknowledgments.push({
        acknowledgmentId: ack._id,
        assignmentId: assignment._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        requestedAt: ack.requestedAt,
      });
    }

    // 5. Own hardware requests
    const reqRows = await ctx.db
      .query("equipmentRequests")
      .withIndex("by_company_and_requester", (q) => q.eq("tenantId", tenantId).eq("requesterUserId", userId))
      .order("desc")
      .take(REQUEST_CAP);
    const requests = await describeRequests(ctx, tenantId, reqRows);

    // 6. Active non-stock categories for the request form
    const categoryRows = await ctx.db
      .query("categories")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(100);
    const categories = categoryRows
      .filter((cat) => cat.kind !== "stock")
      .map((cat) => ({ id: cat._id, name: cat.name }))
      .sort((a, b) => a.name.localeCompare(b.name));

    // 6b. Curated hardware catalog items
    const catalogRows = await ctx.db
      .query("catalogItems")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(100);
    const catalogItems = catalogRows
      .filter((item) => item.isActive)
      .map((item) => ({
        id: item._id,
        name: item.name,
        description: item.description ?? null,
        specs: item.specs ?? null,
        kind: item.kind,
        categoryId: item.categoryId ?? null,
        vendor: item.vendor ?? null,
        estimatedCostMinor: item.estimatedCostMinor ?? null,
        currency: item.currency ?? null,
        departmentTag: item.departmentTag ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    // 7. Problem reporting channels
    const availableProviders = await resolveAvailableTicketingProviders(ctx, access.company);
    const supportOn = hasFeature(modules, "support");
    const fixturesFallback = supportOn && freshdeskDryRun() === "fixtures";
    const ticketingProviders =
      availableProviders.length > 0
        ? availableProviders.map(({ provider, label }) => ({ provider, label }))
        : fixturesFallback
          ? [{ provider: "freshdesk" as const, label: TICKETING_PROVIDER_LABELS.freshdesk }]
          : [];
    const freshdeskAvailable =
      supportOn &&
      (availableProviders.some((p) => p.provider === "freshdesk") || fixturesFallback);

    return {
      user: {
        displayName: access.user.displayName,
        email: access.user.email ?? null,
      },
      assets,
      stock,
      loaners,
      handoffs: {
        acknowledgments: pendingAcknowledgments,
        receipts: pendingReceipts,
      },
      requests,
      categories,
      catalogItems,
      problemReporting: {
        repairAvailable: true,
        maintenanceOn: hasFeature(modules, "maintenance"),
        freshdeskAvailable,
        ticketingAvailable: ticketingProviders.length > 0,
        ticketingProviders,
      },
      canReadAssets: access.permissions.includes("assets.read"),
    };
  },
});

/* ------------------------------ Hardware requests ----------------------------- */

export const submitRequest = mutation({
  args: {
    kind: equipmentRequestKind,
    title: v.string(),
    details: v.optional(v.string()),
    urgency: v.optional(equipmentRequestUrgency),
    assetId: v.optional(v.id("assets")),
    categoryId: v.optional(v.id("categories")),
    catalogItemId: v.optional(v.id("catalogItems")),
  },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    const tenantId = access.company._id;
    const title = args.title.replace(/\s+/g, " ").trim();
    if (title.length < 2 || title.length > TITLE_MAX) {
      throw itamError("BAD_REQUEST", `Enter a short description (2–${TITLE_MAX} characters).`);
    }
    const details = args.details?.trim();
    if (details && details.length > DETAILS_MAX) {
      throw itamError("BAD_REQUEST", `Details must be ${DETAILS_MAX} characters or fewer.`);
    }
    const urgency = args.urgency ?? "normal";

    let assetId: Id<"assets"> | undefined;
    let assetLocationId: Id<"locations"> | undefined;
    if (args.assetId) {
      const asset = await ctx.db.get(args.assetId);
      if (!asset || asset.tenantId !== tenantId || asset.isArchived) {
        throw itamError("NOT_FOUND", "Asset was not found.");
      }
      const person = await personForUser(ctx, tenantId, access.user._id);
      if (!(await userHoldsAsset(ctx, tenantId, access.user._id, person?._id, asset._id))) {
        throw itamError("FORBIDDEN", "You can only request a replacement for an asset you currently hold.");
      }
      assetId = asset._id;
      assetLocationId = asset.locationId;
    }

    let categoryId: Id<"categories"> | undefined;
    if (args.categoryId) {
      const category = await ctx.db.get(args.categoryId);
      if (!category || category.tenantId !== tenantId || category.isArchived || category.kind === "stock") {
        throw itamError("BAD_REQUEST", "Choose an active equipment category.");
      }
      categoryId = category._id;
    }

    let catalogItemId: Id<"catalogItems"> | undefined;
    if (args.catalogItemId) {
      const catalogItem = await ctx.db.get(args.catalogItemId);
      if (!catalogItem || catalogItem.tenantId !== tenantId || catalogItem.isArchived || !catalogItem.isActive) {
        throw itamError("BAD_REQUEST", "Choose an active catalog item.");
      }
      catalogItemId = catalogItem._id;
      if (!categoryId && catalogItem.categoryId) {
        categoryId = catalogItem.categoryId;
      }
    }

    const now = Date.now();
    const requestId = await ctx.db.insert("equipmentRequests", {
      tenantId,
      requesterUserId: access.user._id,
      kind: args.kind,
      title,
      ...(details ? { details } : {}),
      urgency,
      ...(assetId ? { assetId } : {}),
      ...(categoryId ? { categoryId } : {}),
      ...(catalogItemId ? { catalogItemId } : {}),
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "self_service.request_submitted",
      entityTable: "equipmentRequests",
      entityId: requestId,
      afterJson: JSON.stringify({ kind: args.kind, title, urgency, assetId: assetId ?? null }),
    });

    const approvers = (await staffWithPermission(ctx, tenantId, "assets.assign", assetLocationId ?? null)).filter(
      (id) => id !== access.user._id,
    );
    if (approvers.length > 0) {
      const kindLabel = EQUIPMENT_REQUEST_KIND_LABELS[args.kind as EquipmentRequestKind].toLowerCase();
      await notifyUsers(ctx, {
        tenantId,
        userIds: approvers,
        severity: urgency === "urgent" ? "urgent" : "info",
        title: `Hardware request: ${title}`,
        body: `${access.user.displayName} requested ${kindLabel}. Open Approvals to review.`,
        href: "/approvals",
        digestKey: `equip-req:${requestId}`,
        ruleKey: "equipment_request",
        channels: ["email"],
        now,
      });
    }

    return { requestId };
  },
});

export const cancelRequest = mutation({
  args: { requestId: v.id("equipmentRequests") },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    const tenantId = access.company._id;
    const row = await ctx.db.get(args.requestId);
    if (!row || row.tenantId !== tenantId || row.requesterUserId !== access.user._id) {
      throw itamError("NOT_FOUND", "Request was not found.");
    }
    if (row.status !== "pending") {
      throw itamError("BAD_REQUEST", "Only a waiting request can be cancelled.");
    }
    const now = Date.now();
    await ctx.db.patch(row._id, { status: "cancelled", updatedAt: now });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "self_service.request_cancelled",
      entityTable: "equipmentRequests",
      entityId: row._id,
      beforeJson: JSON.stringify({ status: row.status }),
      afterJson: JSON.stringify({ status: "cancelled" }),
    });
    return { ok: true as const };
  },
});

export const decideRequest = mutation({
  args: {
    requestId: v.id("equipmentRequests"),
    decision: v.union(v.literal("approve"), v.literal("reject"), v.literal("fulfill")),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "assets.assign");
    const scope = await loadLocationScope(ctx, access);
    const tenantId = access.company._id;
    const row = await ctx.db.get(args.requestId);
    if (!row || row.tenantId !== tenantId || !(await requestInScope(ctx, scope, row))) {
      throw itamError("NOT_FOUND", "Request was not found.");
    }
    const note = args.note?.trim();
    if (note && note.length > NOTE_MAX) {
      throw itamError("BAD_REQUEST", `Note must be ${NOTE_MAX} characters or fewer.`);
    }
    if (args.decision === "reject" && !note) {
      throw itamError("BAD_REQUEST", "Add a brief reason when declining a request.");
    }
    if (args.decision === "approve" || args.decision === "reject") {
      if (row.status !== "pending") {
        throw itamError("BAD_REQUEST", "That request is no longer waiting for approval.");
      }
    } else if (row.status !== "pending" && row.status !== "approved") {
      throw itamError("BAD_REQUEST", "Only a waiting or approved request can be marked fulfilled.");
    }

    const now = Date.now();
    const nextStatus =
      args.decision === "approve"
        ? ("approved" as const)
        : args.decision === "reject"
          ? ("rejected" as const)
          : ("fulfilled" as const);
    await ctx.db.patch(row._id, {
      status: nextStatus,
      ...(args.decision === "fulfill"
        ? {
            fulfilledByUserId: access.user._id,
            fulfilledAt: now,
            ...(row.decidedAt === undefined ? { decidedByUserId: access.user._id, decidedAt: now } : {}),
            ...(note ? { decisionNote: note } : {}),
          }
        : {
            decidedByUserId: access.user._id,
            decidedAt: now,
            decisionNote: note,
          }),
      updatedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "self_service.request_decided",
      entityTable: "equipmentRequests",
      entityId: row._id,
      beforeJson: JSON.stringify({ status: row.status }),
      afterJson: JSON.stringify({ status: nextStatus, note: note ?? null }),
    });

    if (row.requesterUserId !== access.user._id) {
      const verb = nextStatus === "approved" ? "approved" : nextStatus === "rejected" ? "declined" : "fulfilled";
      await notifyUsers(ctx, {
        tenantId,
        userIds: [row.requesterUserId],
        severity: "info",
        title: `Hardware request ${verb}: ${row.title}`,
        body: note ? `${access.user.displayName} ${verb} your request: ${note}` : `${access.user.displayName} ${verb} your request.`,
        href: "/my-equipment",
        digestKey: `equip-req-decided:${row._id}:${nextStatus}`,
        ruleKey: "equipment_request",
        channels: ["email"],
        now,
      });
    }

    return { status: nextStatus };
  },
});

/* ------------------------------ Problem reports ------------------------------- */

export const prepareProblemReport = internalQuery({
  args: {
    assetId: v.id("assets"),
    channel: problemReportChannel,
    provider: v.optional(ticketingProvider),
    summary: v.string(),
    details: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    const tenantId = access.company._id;
    const summary = args.summary.replace(/\s+/g, " ").trim();
    if (summary.length < 3 || summary.length > SUMMARY_MAX) {
      throw itamError("BAD_REQUEST", `Describe the problem briefly (3–${SUMMARY_MAX} characters).`);
    }
    const details = args.details?.trim();
    if (details && details.length > DETAILS_MAX) {
      throw itamError("BAD_REQUEST", `Details must be ${DETAILS_MAX} characters or fewer.`);
    }
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.tenantId !== tenantId || asset.isArchived) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const person = await personForUser(ctx, tenantId, access.user._id);
    if (!(await userHoldsAsset(ctx, tenantId, access.user._id, person?._id, asset._id))) {
      throw itamError("FORBIDDEN", "You can only report a problem on an asset you currently hold.");
    }
    let resolvedProvider: TicketingProvider | null = null;
    let ticketing: TicketingRuntime | null = null;
    if (args.channel === "freshdesk" || args.channel === "ticket") {
      const modules = await loadModules(ctx, tenantId);
      if (!hasFeature(modules, "support")) {
        throw itamError("BAD_REQUEST", "Support ticketing is turned off for this company.");
      }
      if (args.provider) {
        resolvedProvider = args.provider;
        ticketing = await resolveTicketingForCompany(ctx, access.company, args.provider);
      } else if (args.channel === "freshdesk") {
        resolvedProvider = "freshdesk";
        ticketing = await resolveTicketingForCompany(ctx, access.company, "freshdesk");
      } else {
        const available = await resolveAvailableTicketingProviders(ctx, access.company);
        if (available[0]) {
          resolvedProvider = available[0].provider;
          ticketing = available[0].runtime;
        } else {
          resolvedProvider = "freshdesk";
        }
      }
      if (!ticketing && freshdeskDryRun() !== "fixtures" && freshdeskDryRun() !== "fail") {
        const label = resolvedProvider ? TICKETING_PROVIDER_LABELS[resolvedProvider] : "Ticketing";
        throw itamError("BAD_REQUEST", `${label} is not configured. Report this as a repair instead.`);
      }
    }
    return {
      tenantId,
      actorUserId: access.user._id,
      requesterName: access.user.displayName,
      requesterEmail: access.user.email ?? access.user.userPrincipalName ?? `${access.user._id}@nidus.invalid`,
      assetId: asset._id,
      assetTag: asset.assetTag,
      assetName: asset.name,
      summary,
      details: details || undefined,
      provider: resolvedProvider,
      ticketing,
    };
  },
});

export const recordProblemRepair = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    actorUserId: v.id("users"),
    requesterName: v.string(),
    assetId: v.id("assets"),
    assetTag: v.string(),
    summary: v.string(),
    details: v.optional(v.string()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.tenantId !== args.tenantId || asset.isArchived) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const repairId = await ctx.db.insert("maintenanceRecords", {
      tenantId: args.tenantId,
      assetId: asset._id,
      kind: "repair",
      status: "open",
      title: args.summary,
      ...(args.details ? { resolution: `Reported by ${args.requesterName}: ${args.details}`.slice(0, 1200) } : {}),
      openedAt: args.now,
      openedByUserId: args.actorUserId,
    });
    await writeAudit(ctx, {
      tenantId: args.tenantId,
      actorUserId: args.actorUserId,
      action: "self_service.problem_reported",
      entityTable: "maintenanceRecords",
      entityId: repairId,
      afterJson: JSON.stringify({ channel: "repair", assetId: asset._id, assetTag: asset.assetTag, summary: args.summary }),
    });
    const staff = (await staffWithPermission(ctx, args.tenantId, "assets.write", asset.locationId ?? null)).filter(
      (id) => id !== args.actorUserId,
    );
    if (staff.length > 0) {
      await notifyUsers(ctx, {
        tenantId: args.tenantId,
        userIds: staff,
        severity: "info",
        title: `Problem reported on ${asset.assetTag}`,
        body: `${args.requesterName}: ${args.summary}`,
        href: `/assets/${asset._id}`,
        digestKey: `self-repair:${repairId}`,
        ruleKey: "equipment_problem",
        channels: ["email"],
        now: args.now,
      });
    }
    return { repairId };
  },
});

export const recordProblemTicket = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    actorUserId: v.id("users"),
    requesterName: v.string(),
    assetId: v.id("assets"),
    assetTag: v.string(),
    summary: v.string(),
    provider: v.optional(ticketingProvider),
    domain: v.union(v.string(), v.null()),
    ticket: v.object({
      freshdeskTicketId: v.string(),
      subject: v.string(),
      status: v.string(),
      openedAt: v.union(v.number(), v.null()),
      url: v.union(v.string(), v.null()),
      requesterEmail: v.union(v.string(), v.null()),
      description: v.union(v.string(), v.null()),
      explicitTags: v.array(v.string()),
    }),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const provider: TicketingProvider = args.provider ?? "freshdesk";
    const label = TICKETING_PROVIDER_LABELS[provider];
    await ingestIncomingTickets(ctx, {
      tenantId: args.tenantId,
      provider,
      channel: "manual",
      tickets: [args.ticket],
      now: args.now,
      ingestSince: null,
      actorUserId: args.actorUserId,
      assetId: args.assetId,
      domain: args.domain,
    });
    await writeAudit(ctx, {
      tenantId: args.tenantId,
      actorUserId: args.actorUserId,
      action: "self_service.problem_reported",
      entityTable: "assets",
      entityId: args.assetId,
      afterJson: JSON.stringify({
        channel: provider === "freshdesk" ? "freshdesk" : "ticket",
        provider,
        assetTag: args.assetTag,
        freshdeskTicketId: args.ticket.freshdeskTicketId,
        summary: args.summary,
      }),
    });
    const ticketAsset = await ctx.db.get(args.assetId);
    const staff = (await staffWithPermission(ctx, args.tenantId, "support.write", ticketAsset?.locationId ?? null)).filter(
      (id) => id !== args.actorUserId,
    );
    if (staff.length > 0) {
      await notifyUsers(ctx, {
        tenantId: args.tenantId,
        userIds: staff,
        severity: "info",
        title: `${label} ticket #${args.ticket.freshdeskTicketId} for ${args.assetTag}`,
        body: `${args.requesterName}: ${args.summary}`,
        href: `/assets/${args.assetId}`,
        digestKey: `self-ticket:${provider}:${args.ticket.freshdeskTicketId}`,
        ruleKey: "equipment_problem",
        channels: ["email"],
        now: args.now,
      });
    }
    return { ticketId: args.ticket.freshdeskTicketId };
  },
});

export const reportProblem = action({
  args: {
    assetId: v.id("assets"),
    channel: problemReportChannel,
    provider: v.optional(ticketingProvider),
    summary: v.string(),
    details: v.optional(v.string()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    ok: true;
    channel: "repair" | "ticket" | "freshdesk";
    provider: TicketingProvider | null;
    providerLabel: string | null;
    repairId: Id<"maintenanceRecords"> | null;
    ticketNumber: string | null;
    ticketUrl: string | null;
    message: string;
  }> => {
    const prepared = await ctx.runQuery(internal.selfService.prepareProblemReport, args);
    const now = Date.now();
    if (args.channel === "repair") {
      const { repairId } = await ctx.runMutation(internal.selfService.recordProblemRepair, {
        tenantId: prepared.tenantId,
        actorUserId: prepared.actorUserId,
        requesterName: prepared.requesterName,
        assetId: prepared.assetId,
        assetTag: prepared.assetTag,
        summary: prepared.summary,
        ...(prepared.details ? { details: prepared.details } : {}),
        now,
      });
      return {
        ok: true,
        channel: "repair",
        provider: null,
        providerLabel: null,
        repairId,
        ticketNumber: null,
        ticketUrl: null,
        message: `Repair opened for ${prepared.assetTag}. IT has been notified.`,
      };
    }

    const provider: TicketingProvider = prepared.provider ?? "freshdesk";
    const label = TICKETING_PROVIDER_LABELS[provider];
    const dryRun = freshdeskDryRun();
    if (dryRun === "fail") {
      throw itamError("BAD_REQUEST", `${label} could not open the ticket (503).`);
    }
    const subject = `[${prepared.assetTag}] ${prepared.summary}`;
    const description = [
      `Asset: ${prepared.assetTag} (${prepared.assetName})`,
      `Reported by: ${prepared.requesterName} (${prepared.requesterEmail})`,
      "",
      prepared.details || prepared.summary,
    ].join("\n");

    let ticket;
    let domain: string | null = prepared.ticketing ? runtimeBaseOrigin(prepared.ticketing) : null;
    if (dryRun === "fixtures" && !prepared.ticketing) {
      const id = provider === "jira_sm" ? `IT-${1000 + (now % 8999)}` : String(900000 + (now % 99999));
      domain = provider === "freshdesk" ? "demo.freshdesk.com" : "https://demo.example.com";
      ticket = {
        freshdeskTicketId: id,
        subject,
        status: "Open",
        openedAt: now,
        url: ticketingTicketHref(provider, null, domain, id),
        requesterEmail: prepared.requesterEmail,
        description,
        explicitTags: [prepared.assetTag],
      };
    } else if (prepared.ticketing) {
      const created = await createTicketingTicket(prepared.ticketing, {
        subject,
        description,
        requesterEmail: prepared.requesterEmail,
        requesterName: prepared.requesterName,
        assetTag: prepared.assetTag,
      });
      if (!created.ok) {
        let safeMessage = created.message;
        for (const secret of runtimeSecrets(prepared.ticketing)) {
          if (secret.length >= 8) {
            safeMessage = safeMessage.split(secret).join("[redacted]");
          }
        }
        throw itamError("BAD_REQUEST", safeMessage.slice(0, 300));
      }
      ticket = {
        ...created.ticket,
        url:
          created.ticket.url ??
          ticketingTicketHref(
            provider,
            null,
            domain,
            created.ticket.freshdeskTicketId,
            prepared.ticketing.provider === "connectwise"
              ? { companyId: prepared.ticketing.companyId }
              : undefined,
          ),
        explicitTags: [...new Set([...created.ticket.explicitTags, prepared.assetTag])],
      };
    } else {
      throw itamError("BAD_REQUEST", `${label} is not configured. Report this as a repair instead.`);
    }

    await ctx.runMutation(internal.selfService.recordProblemTicket, {
      tenantId: prepared.tenantId,
      actorUserId: prepared.actorUserId,
      requesterName: prepared.requesterName,
      assetId: prepared.assetId,
      assetTag: prepared.assetTag,
      summary: prepared.summary,
      provider,
      domain,
      ticket,
      now,
    });
    return {
      ok: true,
      channel: args.channel,
      provider,
      providerLabel: label,
      repairId: null,
      ticketNumber: ticket.freshdeskTicketId,
      ticketUrl: ticket.url,
      message: `${label} ticket #${ticket.freshdeskTicketId} opened for ${prepared.assetTag}.`,
    };
  },
});
