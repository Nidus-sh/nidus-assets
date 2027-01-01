import {
  formatMinor,
  RECEIPT_LINK_TTL_MS,
  RECEIPT_MAX_LINES,
  receiptReference,
  type ReceiptKind,
  type ReceiptLine,
  type ReceiptSignedVia,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { action, internalAction, internalQuery, query } from "./_generated/server";
import { internalMutation, mutation } from "./lib/costMutations";
import { requireActor, requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { companyEmailBrand } from "./lib/email/brand";
import { sendEmail } from "./lib/email/send";
import { receiptEmail, signedReceiptEmail } from "./lib/email/templates";
import { buildSignedReceiptPdf, formatPdfWhen, toBase64 } from "./lib/receiptPdf";
import { hashEmailToken, newEmailToken, plausibleToken } from "./lib/email/tokens";
import { itamError } from "./lib/errors";
import { loadHandoffTemplate, resolveStoredPrintableReceipt } from "./lib/handoffTemplates";
import { consumeRateLimits } from "./lib/rateLimit";
import { inScope, loadLocationScope, requireAnyScoped, requireScoped, type LocationScope } from "./lib/locationScope";
import {
  buildLines,
  buildSaleLine,
  changedLines,
  completeHandoffs,
  insertReceipt,
  lineKey,
  personEmail,
  readLines,
  receiptInScope,
  receiptKindOf,
  receiptSignatureHash,
  recipientReceipts,
  resolveBuyer,
  resolveRecipient,
  signerKey,
  usableEmail,
  verifyReceipt,
} from "./lib/receipts";
import { buildSignature } from "./lib/signatureEvidence";
import { publicCompanyUrl, signupPolicy } from "./lib/tenets";
import { assertModuleOn, requireFeature } from "./lib/features";
import { checkKit } from "./kits";
import { assignAsset } from "./custody";
import { applyStockMovement } from "./stock";
import { receiptKind, receiptStatus } from "./validators";
import { scopedAsset } from "./maintenance";

/**
 * Staff receipts (#74). IT requests one for a person's assets and issued
 * stock. The person signs either signed in to Nidus or from the link emailed
 * to them, with no sign-in. See DECISIONS.md "Staff receipts".
 */

type Reader = QueryCtx | MutationCtx;

const MANAGE_PERMISSIONS = ["assets.assign", "inventory.write"] as const;
const ANY_MANAGE_PERMISSIONS = ["assets.assign", "inventory.write", "assets.archive"] as const;
const LIST_LIMIT = 100;
/** Assignment reads spent on "items changed" flags in one list. */
const CHANGE_CHECK_BUDGET = 300;

function canManageFor(permissions: readonly string[], kind: ReceiptKind) {
  if (kind === "sale") return permissions.includes("assets.archive");
  return MANAGE_PERMISSIONS.some((permission) => permissions.includes(permission));
}

function lineSummaryLabel(line: ReceiptLine) {
  if (line.kind === "sale") return `${line.assetTag} ${line.name} (${formatMinor(line.unitCostMinor, line.currency)})`;
  if (line.kind === "asset") return `${line.assetTag} ${line.name}`;
  return `${line.quantity} ${line.unit} ${line.name}`;
}

async function nameOf(ctx: Reader, tenantId: Id<"tenants">, userId: Id<"users"> | undefined) {
  if (!userId) return null;
  const user = await ctx.db.get(userId);
  return user && user.tenantId === tenantId ? user.displayName : null;
}

function signatureView(payload: string | undefined) {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload) as { signerName?: unknown; strokes?: unknown };
    return {
      signerName: typeof parsed.signerName === "string" ? parsed.signerName : null,
      strokes: Array.isArray(parsed.strokes) ? (parsed.strokes as Array<{ points: Array<{ x: number; y: number }> }>) : null,
    };
  } catch {
    return null;
  }
}

function summary(row: Doc<"staffReceipts">) {
  return {
    id: row._id,
    kind: receiptKindOf(row),
    disposalId: row.disposalId ?? null,
    reference: receiptReference(row.contentHash),
    status: row.status,
    recipientUserId: row.recipientUserId ?? null,
    recipientPersonId: row.recipientPersonId ?? null,
    recipientName: row.recipientName,
    lineCount: row.lineCount,
    requestedAt: row.requestedAt,
    signedAt: row.signedAt ?? null,
    declinedAt: row.declinedAt ?? null,
    revokedAt: row.revokedAt ?? null,
    supersededByReceiptId: row.supersededByReceiptId ?? null,
  };
}

/** Changed-item flags for open and signed receipts, within a read budget. */
async function withChangeFlags(ctx: Reader, rows: Doc<"staffReceipts">[]) {
  let budget = CHANGE_CHECK_BUDGET;
  const result = [];
  for (const row of rows) {
    const trackedLines = readLines(row).filter((line) => line.kind === "asset" || line.kind === "sale").length;
    let itemsChanged: boolean | null = null;
    if ((row.status === "pending" || row.status === "signed") && trackedLines <= budget) {
      budget -= trackedLines;
      itemsChanged = (await changedLines(ctx, row)).length > 0;
    } else if (row.status !== "pending" && row.status !== "signed") {
      itemsChanged = false;
    }
    result.push({ ...summary(row), itemsChanged });
  }
  return result;
}

const recipientArgs = {
  userId: v.optional(v.id("users")),
  personId: v.optional(v.id("directoryPeople")),
};

// --- Lists -------------------------------------------------------------------

/** The signed-in person's own receipts, newest first. */
export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "acknowledgments.respond");
    const rows = await ctx.db
      .query("staffReceipts")
      .withIndex("by_company_recipient_requested", (q) =>
        q.eq("tenantId", access.company._id).eq("recipientUserId", access.user._id),
      )
      .order("desc")
      .take(LIST_LIMIT);
    // Assets on a pending receipt: signing the receipt completes their acknowledgment too.
    const pendingAssignmentIds = rows
      .filter((row) => row.status === "pending")
      .flatMap((row) => readLines(row).flatMap((line) => (line.kind === "asset" ? [line.custodyAssignmentId] : [])));
    return { receipts: rows.map(summary), pendingAssignmentIds };
  },
});

/** Newest receipts a `list` search looks through. */
const SEARCH_SCAN = 1000;

/** Lowercased, with spaces and dashes dropped, so "ab12 cd34" finds AB12-CD34. */
function searchKey(value: string) {
  return value.toLowerCase().replace(/[\s-]+/g, "");
}

/** A receipt matches when its person, email, reference, or an item's tag, serial, SKU or name does. */
function receiptMatches(row: Doc<"staffReceipts">, needle: string) {
  const fields = [row.recipientName, row.recipientEmail ?? "", receiptReference(row.contentHash)];
  for (const line of readLines(row)) {
    fields.push(line.name);
    if (line.kind === "asset" || line.kind === "sale") fields.push(line.assetTag, line.serial ?? "");
    else fields.push(line.sku);
  }
  return fields.some((field) => field && searchKey(field).includes(needle));
}

/**
 * Every receipt in the company, for people who read custody history. `search`
 * matches the person, their email, the reference, or an item's tag, serial,
 * SKU or name, across the newest receipts.
 */
export const list = query({
  args: { status: v.optional(receiptStatus), kind: v.optional(receiptKind), search: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "people.read");
    await assertModuleOn(ctx, access.company._id, "receipts");
    const status = args.status;
    const needle = searchKey(args.search?.trim().slice(0, 100) ?? "");
    const filtering = Boolean(needle || args.kind || !access.scope.all);
    const take = filtering ? SEARCH_SCAN : LIST_LIMIT;
    const scanned = status
      ? await ctx.db
          .query("staffReceipts")
          .withIndex("by_company_status_requested", (q) =>
            q.eq("tenantId", access.company._id).eq("status", status),
          )
          .order("desc")
          .take(take)
      : await ctx.db
          .query("staffReceipts")
          .withIndex("by_company_and_requested", (q) => q.eq("tenantId", access.company._id))
          .order("desc")
          .take(take);
    if (!filtering) {
      return { receipts: await withChangeFlags(ctx, scanned), capped: scanned.length >= LIST_LIMIT };
    }
    const matched = [];
    for (const row of scanned) {
      if (args.kind && receiptKindOf(row) !== args.kind) continue;
      if (needle && !receiptMatches(row, needle)) continue;
      if (!access.scope.all && !(await receiptInScope(ctx, access.scope, row))) continue;
      matched.push(row);
    }
    const rows = matched.slice(0, LIST_LIMIT);
    return {
      receipts: await withChangeFlags(ctx, rows),
      capped: matched.length > LIST_LIMIT || scanned.length >= SEARCH_SCAN,
    };
  },
});

/** One person's receipts (by account or by directory entry), for their profile page. */
export const forPerson = query({
  args: recipientArgs,
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "people.read");
    await assertModuleOn(ctx, access.company._id, "receipts");
    const found = new Map<Id<"staffReceipts">, Doc<"staffReceipts">>();
    let personId = args.personId;
    if (args.userId) {
      const userId = args.userId;
      const rows = await ctx.db
        .query("staffReceipts")
        .withIndex("by_company_recipient_requested", (q) => q.eq("tenantId", access.company._id).eq("recipientUserId", userId))
        .order("desc")
        .take(LIST_LIMIT);
      for (const row of rows) found.set(row._id, row);
    }
    if (personId) {
      const person = await ctx.db.get(personId);
      if (!person || person.tenantId !== access.company._id) personId = undefined;
    }
    if (personId) {
      const id = personId;
      const rows = await ctx.db
        .query("staffReceipts")
        .withIndex("by_company_person_requested", (q) => q.eq("tenantId", access.company._id).eq("recipientPersonId", id))
        .order("desc")
        .take(LIST_LIMIT);
      for (const row of rows) found.set(row._id, row);
    }
    const sorted = [...found.values()].sort((left, right) => right.requestedAt - left.requestedAt);
    const rows = [];
    for (const row of sorted) {
      if (!access.scope.all && !(await receiptInScope(ctx, access.scope, row))) continue;
      rows.push(row);
      if (rows.length >= LIST_LIMIT) break;
    }
    return { receipts: await withChangeFlags(ctx, rows) };
  },
});

// --- One receipt (signed in) ---------------------------------------------------

/**
 * Open to the recipient and to anyone with `people.read`. Everyone else gets
 * "not found", including other staff.
 */
export const get = query({
  args: { receiptId: v.id("staffReceipts") },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    await assertModuleOn(ctx, access.company._id, "receipts");
    const row = await ctx.db.get(args.receiptId);
    const isRecipient = Boolean(row?.recipientUserId && row.recipientUserId === access.user._id);
    if (!row || row.tenantId !== access.company._id || !(isRecipient || access.permissions.includes("people.read"))) {
      return null;
    }
    const scope = await loadLocationScope(ctx, access);
    if (!isRecipient && !scope.all && !(await receiptInScope(ctx, scope, row))) {
      return null;
    }
    const lines = readLines(row);
    const changes = row.status === "pending" || row.status === "signed" ? await changedLines(ctx, row) : [];
    const verification = await verifyReceipt(row);
    const signature = signatureView(row.signaturePayload);
    const isAdmin = access.permissions.includes("admin.access");
    const kind = receiptKindOf(row);
    const hasManagePerm = canManageFor(access.permissions, kind);
    // Admins can manage any receipt, including their own; others cannot change their own.
    const manager = isAdmin || (hasManagePerm && !isRecipient);
    const printable = resolveStoredPrintableReceipt(row, kind, false);
    const inPersonStatement = resolveStoredPrintableReceipt(row, kind, true).statement;
    return {
      ...summary(row),
      recipientEmail: row.recipientEmail ?? null,
      lines,
      note: row.note ?? null,
      textVersion: row.textVersion,
      printable,
      inPersonStatement,
      requestedByName: await nameOf(ctx, row.tenantId, row.requestedByUserId),
      revokedByName: await nameOf(ctx, row.tenantId, row.revokedByUserId),
      revokeReason: row.revokeReason ?? null,
      declineReason: row.declineReason ?? null,
      supersedesReceiptId: row.supersedesReceiptId ?? null,
      contentHash: row.contentHash,
      signatureHash: row.signatureHash ?? null,
      signatureFormat: row.signatureFormat ?? null,
      signedVia: row.signedVia ?? null,
      signedEmail: row.signedEmail ?? null,
      witnessedByName: await nameOf(ctx, row.tenantId, row.witnessedByUserId),
      inPersonRequested: row.inPersonRequested === true,
      signedCopy: {
        to: row.signedCopyTo ?? null,
        delivery: row.signedCopyDelivery ?? null,
        sentAt: row.signedCopySentAt ?? null,
      },
      signerName: signature?.signerName ?? null,
      signatureStrokes: signature?.strokes ?? null,
      email: {
        to: row.emailedTo ?? null,
        delivery: row.emailDelivery ?? null,
        sentAt: row.emailedAt ?? null,
        linkExpiresAt: row.linkExpiresAt ?? null,
      },
      verification,
      changes,
      viewerIsRecipient: isRecipient,
      canSign: isRecipient && row.status === "pending" && changes.length === 0 && verification.content,
      // Hand this device to the recipient. The witness can never be the recipient.
      canSignInPerson:
        hasManagePerm && !isRecipient && row.status === "pending" && changes.length === 0 && verification.content,
      canManage: manager,
      canResendEmail: manager && row.status === "pending" && Boolean(row.emailedTo),
      canResendSignedCopy: manager && row.status === "signed" && Boolean(row.signedCopyTo ?? row.emailedTo),
      canDownload: row.status === "signed",
      canSendCopy: row.status === "signed" && (isRecipient || hasManagePerm),
      extraCopies: await Promise.all(
        (row.extraCopies ?? []).map(async (copy) => ({
          to: copy.to,
          name: copy.name ?? null,
          requestedAt: copy.requestedAt,
          delivery: copy.delivery,
          byName: await nameOf(ctx, row.tenantId, copy.byUserId),
        })),
      ),
      canDelete: isAdmin,
    };
  },
});

/** What IT can put on a receipt for this person: assets they hold and stock issued to them. */
export const candidates = query({
  args: recipientArgs,
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, [...MANAGE_PERMISSIONS]);
    await assertModuleOn(ctx, access.company._id, "receipts");
    let recipient;
    try {
      recipient = await resolveRecipient(ctx, access.company._id, args);
    } catch (error) {
      return { recipientName: null, reachable: false, reason: (error as Error).message, emailTo: null, canSignIn: false, assets: [], stock: [] };
    }
    const onReceipt = await linesOnOpenReceipts(ctx, access.company._id, recipient);
    const assignments = new Map<Id<"custodyAssignments">, Doc<"custodyAssignments">>();
    if (access.permissions.includes("assets.assign")) {
      if (recipient.userId) {
        const userId = recipient.userId;
        for (const row of await ctx.db
          .query("custodyAssignments")
          .withIndex("by_company_and_assignee", (q) => q.eq("tenantId", access.company._id).eq("assigneeId", userId))
          .take(200)) {
          assignments.set(row._id, row);
        }
      }
      if (recipient.personId) {
        const personId = recipient.personId;
        for (const row of await ctx.db
          .query("custodyAssignments")
          .withIndex("by_company_and_assignee_person", (q) => q.eq("tenantId", access.company._id).eq("assigneePersonId", personId))
          .take(200)) {
          assignments.set(row._id, row);
        }
      }
    }
    const assets = [];
    for (const row of assignments.values()) {
      if (row.status !== "active") continue;
      const asset = await ctx.db.get(row.assetId);
      if (!asset || asset.tenantId !== access.company._id || !inScope(access.scope, asset.locationId)) continue;
      assets.push({
        assignmentId: row._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        assignedAt: row.assignedAt,
        onReceipt: onReceipt.get(`a:${row._id}`) ?? null,
      });
    }
    const movements = new Map<Id<"stockMovements">, Doc<"stockMovements">>();
    if (access.permissions.includes("inventory.write")) {
      if (recipient.userId) {
        const userId = recipient.userId;
        for (const row of await ctx.db
          .query("stockMovements")
          .withIndex("by_company_and_recipient_user", (q) => q.eq("tenantId", access.company._id).eq("recipientUserId", userId))
          .order("desc")
          .take(50)) {
          movements.set(row._id, row);
        }
      }
      if (recipient.personId) {
        const personId = recipient.personId;
        for (const row of await ctx.db
          .query("stockMovements")
          .withIndex("by_company_and_recipient_person", (q) => q.eq("tenantId", access.company._id).eq("recipientPersonId", personId))
          .order("desc")
          .take(50)) {
          movements.set(row._id, row);
        }
      }
    }
    const stock = [];
    for (const row of [...movements.values()].sort((left, right) => right.createdAt - left.createdAt)) {
      if (row.movementType !== "issue" || !inScope(access.scope, row.fromLocationId)) continue;
      const item = await ctx.db.get(row.stockItemId);
      if (!item || item.tenantId !== access.company._id) continue;
      stock.push({
        movementId: row._id,
        stockItemId: item._id,
        sku: item.sku,
        name: item.name,
        unit: item.unit,
        quantity: Math.abs(row.quantity),
        issuedAt: row.createdAt,
        onReceipt: onReceipt.get(`s:${row._id}`) ?? null,
      });
    }
    return {
      recipientName: recipient.name,
      reachable: true,
      reason: null,
      emailTo: recipient.email,
      canSignIn: recipient.canSignIn,
      assets,
      stock,
    };
  },
});

/** Items already on a pending or signed receipt for this person, keyed like `lineKey`. */
async function linesOnOpenReceipts(
  ctx: Reader,
  tenantId: Id<"tenants">,
  recipient: { userId?: Id<"users">; personId?: Id<"directoryPeople"> },
) {
  const found = new Map<string, { receiptId: Id<"staffReceipts">; reference: string; status: "pending" | "signed" }>();
  for (const status of ["pending", "signed"] as const) {
    for (const row of await recipientReceipts(ctx, tenantId, recipient, status)) {
      for (const line of readLines(row)) {
        found.set(lineKey(line), { receiptId: row._id, reference: receiptReference(row.contentHash), status });
      }
    }
  }
  return found;
}

// --- Request -----------------------------------------------------------------

export const request = mutation({
  args: {
    ...recipientArgs,
    assignmentIds: v.array(v.id("custodyAssignments")),
    stockMovementIds: v.array(v.id("stockMovements")),
    note: v.optional(v.string()),
    /** Sign it on this device now instead of emailing the link. */
    signInPerson: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, [...MANAGE_PERMISSIONS]);
    await assertModuleOn(ctx, access.company._id, "receipts");
    const recipient = await resolveRecipient(ctx, access.company._id, { userId: args.userId, personId: args.personId });
    const lines = await buildLines(
      ctx,
      access.company._id,
      recipient,
      { assignmentIds: args.assignmentIds, stockMovementIds: args.stockMovementIds },
      access,
    );
    return await insertReceipt(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      recipient,
      lines,
      note: args.note,
      inPerson: args.signInPerson === true,
    });
  },
});

/** Request a signed sale receipt for a resold asset disposal (#151). */
export const requestSale = mutation({
  args: {
    disposalId: v.id("assetDisposals"),
    /** Optional email override (e.g. a departing employee's personal email or an outside buyer's email). */
    buyerEmail: v.optional(v.string()),
    note: v.optional(v.string()),
    /** Sign it on this device now instead of emailing the link. */
    signInPerson: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "maintenance", "assets.archive");
    const tenantId = access.company._id;
    await assertModuleOn(ctx, tenantId, "receipts");
    const disposal = await requireCompanyDoc(await ctx.db.get(args.disposalId), tenantId, "Disposal was not found.");
    if (disposal.method !== "resold") {
      throw itamError("BAD_REQUEST", "Only resold assets can have a sale receipt.");
    }
    const asset = await scopedAsset(ctx, tenantId, access.scope, disposal.assetId);
    const buyer = await resolveBuyer(ctx, tenantId, {
      ...(disposal.buyerUserId
        ? { buyerUserId: disposal.buyerUserId }
        : disposal.buyerPersonId
          ? { buyerPersonId: disposal.buyerPersonId }
          : {}),
      buyerName: disposal.buyerName ?? disposal.vendor,
      buyerEmail: args.buyerEmail?.trim() ? args.buyerEmail : disposal.buyerEmail,
    });
    if (args.buyerEmail?.trim() && buyer.email && buyer.email !== disposal.buyerEmail) {
      await ctx.db.patch(disposal._id, { buyerEmail: buyer.email });
    }
    const line = await buildSaleLine(ctx, disposal, asset);
    return await insertReceipt(ctx, {
      tenantId,
      actorUserId: access.user._id,
      recipient: buyer,
      lines: [line],
      kind: "sale",
      disposalId: disposal._id,
      note: args.note,
      inPerson: args.signInPerson === true,
    });
  },
});

// --- Checkout (cart) -------------------------------------------------------------

/**
 * Hand a person a cart in one step: assign the assets, issue the stock, and ask
 * them to sign one receipt for all of it. One mutation, so either everything
 * happens or nothing does (Convex rolls back the whole write on any error).
 */
export const checkout = mutation({
  args: {
    ...recipientArgs,
    kit: v.optional(v.object({ kitId: v.id("kits"), revision: v.number(), taskId: v.optional(v.id("lifecycleTasks")) })),
    /** Assets that nobody holds now. Each is assigned to the recipient. */
    assetIds: v.array(v.id("assets")),
    /** Stock to issue, one line per item and the location it comes from. */
    stock: v.array(
      v.object({
        stockItemId: v.id("stockItems"),
        fromLocationId: v.id("locations"),
        quantity: v.number(),
      }),
    ),
    note: v.optional(v.string()),
    /** Sign it on this device now instead of emailing the link. */
    signInPerson: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const cartAccess = await requireAnyScoped(ctx, [...MANAGE_PERMISSIONS]);
    const tenantId = cartAccess.company._id;
    await assertModuleOn(ctx, tenantId, "receipts");
    const lineTotal = args.assetIds.length + args.stock.length;
    if (lineTotal === 0) {
      throw itamError("BAD_REQUEST", "Add at least one asset or stock item to the cart.");
    }
    if (lineTotal > RECEIPT_MAX_LINES) {
      throw itamError("BAD_REQUEST", `A receipt can list at most ${RECEIPT_MAX_LINES} items.`);
    }
    if (new Set(args.assetIds).size !== args.assetIds.length) {
      throw itamError("BAD_REQUEST", "The same asset is in the cart twice.");
    }
    const recipient = await resolveRecipient(ctx, tenantId, { userId: args.userId, personId: args.personId });

    const kit = args.kit ? await checkKit(ctx, cartAccess, args.kit, args.assetIds, args.stock, args.personId) : null;
    const assignmentIds: Id<"custodyAssignments">[] = [];
    if (args.assetIds.length > 0) {
      const assetAccess = await requireScoped(ctx, "assets.assign");
      for (const assetId of args.assetIds) {
        const assigned = await assignAsset(
          ctx,
          assetAccess,
          { assetId, ...(recipient.userId ? { assigneeId: recipient.userId } : { assigneePersonId: recipient.personId }) },
          { inCart: true, requestReceipt: false },
        );
        assignmentIds.push(assigned.assignmentId);
      }
    }

    const stockMovementIds: Id<"stockMovements">[] = [];
    if (args.stock.length > 0) {
      const stockAccess = await requireScoped(ctx, "inventory.write");
      for (const line of args.stock) {
        const issued = await applyStockMovement(ctx, {
          tenantId,
          actorUserId: cartAccess.user._id,
          stockItemId: line.stockItemId,
          movementType: "issue",
          quantity: line.quantity,
          fromLocationId: line.fromLocationId,
          ...(recipient.userId ? { recipientUserId: recipient.userId } : { recipientPersonId: recipient.personId }),
          scope: stockAccess.scope,
        });
        stockMovementIds.push(issued.movementId);
      }
    }

    const lines = await buildLines(ctx, tenantId, recipient, { assignmentIds, stockMovementIds }, cartAccess);
    const receipt = await insertReceipt(ctx, {
      tenantId,
      actorUserId: cartAccess.user._id,
      recipient,
      lines,
      note: args.note,
      inPerson: args.signInPerson === true,
    });
    if (kit) {
      if (args.kit?.taskId) {
        await ctx.db.patch(args.kit.taskId, {
          doneAt: Date.now(), doneByUserId: cartAccess.user._id, kitReceiptId: receipt.receiptId,
        });
      }
      await writeAudit(ctx, {
        tenantId, actorUserId: cartAccess.user._id, action: "kit.checked_out", entityTable: "kits", entityId: kit._id,
        afterJson: JSON.stringify({ name: kit.name, revision: kit.revision, receiptId: receipt.receiptId, taskId: args.kit?.taskId }),
      });
    }
    return { ...receipt, assignmentIds, stockMovementIds };
  },
});

// --- Sign and decline ------------------------------------------------------------

const signArgs = {
  signerName: v.string(),
  strokesJson: v.optional(v.string()),
  /** The explicit "I received these items" box. */
  confirmed: v.literal(true),
};

/** Shared by the signed-in and emailed-link paths once the signer is established. */
async function applySignature(
  ctx: MutationCtx,
  row: Doc<"staffReceipts">,
  input: {
    via: ReceiptSignedVia;
    signerName: string;
    strokesJson?: string;
    actorUserId?: Id<"users">;
    /** In person only: the signed-in IT person whose device it was. */
    witnessUserId?: Id<"users">;
  },
) {
  if (input.via === "in_person" && !input.witnessUserId) {
    throw itamError("BAD_REQUEST", "An in-person signature needs the IT person who handed over the device.");
  }
  if (!(await verifyReceipt(row)).content) {
    throw itamError("BAD_REQUEST", "This receipt failed its integrity check. Ask IT to reissue it.");
  }
  if ((await changedLines(ctx, row)).length > 0) {
    throw itamError("BAD_REQUEST", "Some items on this receipt changed. Ask IT to reissue it.");
  }
  const now = Date.now();
  const signature = buildSignature(input.signerName, input.strokesJson, now, row.textVersion);
  const signedEmail = input.via === "email_link" ? row.emailedTo : undefined;
  const witnessUserId = input.via === "in_person" ? input.witnessUserId : undefined;
  const signatureHash = await receiptSignatureHash({
    contentHash: row.contentHash,
    signer: signerKey(input.via, {
      userId: row.recipientUserId,
      personId: row.recipientPersonId,
      email: signedEmail,
      witnessUserId,
    }),
    signedAt: now,
    signatureFormat: signature.format,
    signaturePayload: signature.payload,
  });
  await ctx.db.patch(row._id, {
    status: "signed",
    signedAt: now,
    signedVia: input.via,
    ...(signedEmail ? { signedEmail } : {}),
    ...(witnessUserId ? { witnessedByUserId: witnessUserId } : {}),
    signatureFormat: signature.format,
    signaturePayload: signature.payload,
    signatureHash,
    ...(row.emailedTo ? { signedCopyTo: row.emailedTo, signedCopyDelivery: "queued" as const } : {}),
  });
  if (row.emailedTo) {
    await ctx.scheduler.runAfter(0, internal.receipts.dispatchSignedCopy, { receiptId: row._id });
  }
  const handoffs = await completeHandoffs(ctx, row, signature, now, input.actorUserId);
  const isSale = receiptKindOf(row) === "sale";
  await notifyRequester(
    ctx,
    row,
    isSale ? "Sale receipt signed" : "Receipt signed",
    `${row.recipientName} signed ${isSale ? "sale receipt" : "receipt"} ${receiptReference(row.contentHash)}.`,
    now,
  );
  await writeAudit(ctx, {
    tenantId: row.tenantId,
    ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
    action: "receipt.signed",
    entityTable: "staffReceipts",
    entityId: row._id,
    beforeJson: JSON.stringify({ status: "pending" }),
    afterJson: JSON.stringify({
      status: "signed",
      signedAt: now,
      signedVia: input.via,
      signedEmail: signedEmail ?? null,
      witnessedByUserId: witnessUserId ?? null,
      signerName: signature.signerName,
      signatureFormat: signature.format,
      contentHash: row.contentHash,
      signatureHash,
      acknowledgmentsSigned: handoffs,
    }),
  });
  return { receiptId: row._id, signedAt: now, signatureHash };
}

async function applyDecline(ctx: MutationCtx, row: Doc<"staffReceipts">, reasonRaw: string | undefined, via: ReceiptSignedVia, actorUserId?: Id<"users">) {
  const now = Date.now();
  const reason = reasonRaw?.trim().slice(0, 400) || undefined;
  await ctx.db.patch(row._id, { status: "declined", declinedAt: now, ...(reason ? { declineReason: reason } : {}) });
  const isSale = receiptKindOf(row) === "sale";
  await notifyRequester(
    ctx,
    row,
    isSale ? "Sale receipt declined" : "Receipt declined",
    `${row.recipientName} declined ${isSale ? "sale receipt" : "receipt"} ${receiptReference(row.contentHash)}.${reason ? ` “${reason}”` : ""}`,
    now,
  );
  await writeAudit(ctx, {
    tenantId: row.tenantId,
    ...(actorUserId ? { actorUserId } : {}),
    action: "receipt.declined",
    entityTable: "staffReceipts",
    entityId: row._id,
    beforeJson: JSON.stringify({ status: "pending" }),
    afterJson: JSON.stringify({ status: "declined", declinedAt: now, via, reason: reason ?? null }),
  });
  return { receiptId: row._id };
}

async function notifyRequester(ctx: MutationCtx, row: Doc<"staffReceipts">, title: string, body: string, now: number) {
  const requester = await ctx.db.get(row.requestedByUserId);
  if (!requester || requester.tenantId !== row.tenantId || requester.isArchived) return;
  await ctx.db.insert("notifications", {
    tenantId: row.tenantId,
    userId: requester._id,
    channel: "in_app",
    severity: "info",
    title,
    body,
    href: `/receipts/${row._id}`,
    isRead: false,
    createdAt: now,
  });
}

async function ownPending(ctx: MutationCtx, receiptId: Id<"staffReceipts">) {
  const access = await requirePermission(ctx, "acknowledgments.respond");
  const row = await ctx.db.get(receiptId);
  // Another person's receipt reads as missing, so it cannot be probed or signed.
  if (!row || row.tenantId !== access.company._id || !row.recipientUserId || row.recipientUserId !== access.user._id) {
    throw itamError("NOT_FOUND", "Receipt was not found.");
  }
  if (row.status !== "pending") {
    throw itamError("BAD_REQUEST", "That receipt is no longer waiting for a signature.");
  }
  return { access, row };
}

/** Signed in to Nidus as the recipient. */
export const sign = mutation({
  args: { receiptId: v.id("staffReceipts"), ...signArgs },
  handler: async (ctx, args) => {
    const { access, row } = await ownPending(ctx, args.receiptId);
    return await applySignature(ctx, row, {
      via: "session",
      signerName: args.signerName,
      strokesJson: args.strokesJson,
      actorUserId: access.user._id,
    });
  },
});

export const decline = mutation({
  args: { receiptId: v.id("staffReceipts"), reason: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { access, row } = await ownPending(ctx, args.receiptId);
    return await applyDecline(ctx, row, args.reason, "session", access.user._id);
  },
});

// --- In person, on IT's device -----------------------------------------------------

/**
 * The signed-in IT person hands their phone, tablet or computer to the
 * recipient, who signs on it. The IT person is the witness and cannot be the
 * recipient (not even an admin). The recipient gets the signed copy by email.
 */
/** A location-scoped manager (#66) works only on receipts whose items are all in their locations. */
async function assertReceiptInScope(ctx: Reader, scope: LocationScope, row: Doc<"staffReceipts">) {
  if (!(await receiptInScope(ctx, scope, row))) {
    throw itamError("FORBIDDEN", "That receipt has items in a location outside the ones you can work in.");
  }
}

async function inPersonPending(ctx: MutationCtx, receiptId: Id<"staffReceipts">) {
  const access = await requireAnyScoped(ctx, [...ANY_MANAGE_PERMISSIONS]);
  await assertModuleOn(ctx, access.company._id, "receipts");
  const row = await requireCompanyDoc(await ctx.db.get(receiptId), access.company._id, "Receipt was not found.");
  if (!canManageFor(access.permissions, receiptKindOf(row))) {
    throw itamError("FORBIDDEN", "You do not have permission to manage this receipt.");
  }
  await assertReceiptInScope(ctx, access.scope, row);
  if (row.recipientUserId && row.recipientUserId === access.user._id) {
    throw itamError("BAD_REQUEST", "You cannot witness your own receipt. Sign it from your own receipts page, or ask someone else in IT.");
  }
  if (row.status !== "pending") {
    throw itamError("BAD_REQUEST", "That receipt is no longer waiting for a signature.");
  }
  return { access, row };
}

export const signInPerson = mutation({
  args: { receiptId: v.id("staffReceipts"), ...signArgs },
  handler: async (ctx, args) => {
    const { access, row } = await inPersonPending(ctx, args.receiptId);
    const result = await applySignature(ctx, row, {
      via: "in_person",
      signerName: args.signerName,
      strokesJson: args.strokesJson,
      actorUserId: access.user._id,
      witnessUserId: access.user._id,
    });
    return { ...result, copyEmailedTo: row.emailedTo ?? null };
  },
});

export const declineInPerson = mutation({
  args: { receiptId: v.id("staffReceipts"), reason: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { access, row } = await inPersonPending(ctx, args.receiptId);
    return await applyDecline(ctx, row, args.reason, "in_person", access.user._id);
  },
});

// --- Emailed link (no sign-in) -------------------------------------------------

/** The receipt a link token opens, or why it cannot. Never throws for a bad token. */
async function rowForToken(ctx: Reader, token: string) {
  if (!plausibleToken(token)) return { row: null, problem: "invalid" as const };
  const tokenHash = await hashEmailToken(token);
  const row = await ctx.db
    .query("staffReceipts")
    .withIndex("by_link_token_hash", (q) => q.eq("linkTokenHash", tokenHash))
    .unique();
  if (!row) return { row: null, problem: "invalid" as const };
  const company = await ctx.db.get(row.tenantId);
  if (!company || company.status !== "active") return { row: null, problem: "invalid" as const };
  if (!row.linkExpiresAt || row.linkExpiresAt <= Date.now()) return { row, company, problem: "expired" as const };
  return { row, company, problem: null };
}

/** Just what the person needs to check their items: no internal ids. */
function publicLine(line: ReceiptLine) {
  const invoices = line.invoices.map((invoice) => ({
    invoiceNumber: invoice.invoiceNumber,
    vendor: invoice.vendor,
    invoiceDate: invoice.invoiceDate,
  }));
  if (line.kind === "sale") {
    return {
      kind: "sale" as const,
      code: line.assetTag,
      name: line.name,
      serial: line.serial,
      quantity: 1,
      unit: null,
      unitCostMinor: line.unitCostMinor,
      currency: line.currency,
      issuedAt: null,
      soldDay: line.soldDay,
      wipeMethod: line.wipeMethod,
      wipeConfirmedAt: line.wipeConfirmedAt,
      wipeCertificateRef: line.wipeCertificateRef,
      invoices,
    };
  }
  return line.kind === "asset"
    ? {
        kind: "asset" as const,
        code: line.assetTag,
        name: line.name,
        serial: line.serial,
        quantity: 1,
        unit: null,
        unitCostMinor: line.unitCostMinor,
        currency: line.currency,
        issuedAt: null,
        soldDay: null,
        wipeMethod: null,
        wipeConfirmedAt: null,
        wipeCertificateRef: null,
        invoices,
      }
    : {
        kind: "stock" as const,
        code: line.sku,
        name: line.name,
        serial: null,
        quantity: line.quantity,
        unit: line.unit,
        unitCostMinor: line.unitCostMinor,
        currency: line.currency,
        issuedAt: line.issuedAt,
        soldDay: null,
        wipeMethod: null,
        wipeConfirmedAt: null,
        wipeCertificateRef: null,
        invoices,
      };
}

/**
 * Public: the page behind the emailed link. The token is the only credential,
 * so an expired link shows nothing from the receipt: no names, addresses,
 * serials or costs. Only the company name, so the person knows whom to ask.
 */
export const byLink = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const found = await rowForToken(ctx, args.token);
    if (!found.row || !found.company) return { state: "invalid" as const };
    const { row, company } = found;
    if (found.problem === "expired") return { state: "expired" as const, companyName: company.name };
    const changes = row.status === "pending" ? await changedLines(ctx, row) : [];
    const verification = await verifyReceipt(row);
    const signature = signatureView(row.signaturePayload);
    const kind = receiptKindOf(row);
    const printable = resolveStoredPrintableReceipt(row, kind, false);
    return {
      state: "ok" as const,
      kind,
      companyName: company.brandName?.trim() || company.name,
      reference: receiptReference(row.contentHash),
      status: row.status,
      recipientName: row.recipientName,
      emailedTo: row.emailedTo ?? null,
      lines: readLines(row).map(publicLine),
      changed: changes.length > 0,
      note: row.note ?? null,
      printable,
      requestedByName: await nameOf(ctx, row.tenantId, row.requestedByUserId),
      requestedAt: row.requestedAt,
      signedAt: row.signedAt ?? null,
      signerName: signature?.signerName ?? null,
      linkExpiresAt: row.linkExpiresAt ?? null,
      canSign: row.status === "pending" && changes.length === 0 && verification.content,
      canDownload: row.status === "signed",
    };
  },
});

async function pendingForToken(ctx: MutationCtx, token: string) {
  const found = await rowForToken(ctx, token);
  if (!found.row) throw itamError("NOT_FOUND", "This link is not valid. Ask IT to send it again.");
  if (found.problem === "expired") throw itamError("BAD_REQUEST", "This link has expired. Ask IT to send it again.");
  if (found.row.status !== "pending") throw itamError("BAD_REQUEST", "That receipt is no longer waiting for a signature.");
  return found.row;
}

/** Public: sign from the emailed link. Holding the link is the proof of identity. */
export const signByLink = mutation({
  args: { token: v.string(), ...signArgs },
  handler: async (ctx, args) => {
    const row = await pendingForToken(ctx, args.token);
    const result = await applySignature(ctx, row, {
      via: "email_link",
      signerName: args.signerName,
      strokesJson: args.strokesJson,
    });
    return { signedAt: result.signedAt };
  },
});

export const declineByLink = mutation({
  args: { token: v.string(), reason: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const row = await pendingForToken(ctx, args.token);
    await applyDecline(ctx, row, args.reason, "email_link");
    return { declined: true as const };
  },
});

// --- Email delivery --------------------------------------------------------------

/**
 * Stores the hash of a fresh link token (replacing any earlier link) and
 * returns what the email needs. The plaintext token never reaches a
 * mutation, the scheduler, or the database.
 */
export const attachLink = internalMutation({
  args: { receiptId: v.id("staffReceipts"), tokenHash: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.receiptId);
    if (!row || row.status !== "pending" || !row.emailedTo) return null;
    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") return null;
    const now = Date.now();
    const expiresAt = now + RECEIPT_LINK_TTL_MS;
    await ctx.db.patch(row._id, { linkTokenHash: args.tokenHash, linkExpiresAt: expiresAt, emailDelivery: "queued" });
    const policy = await signupPolicy(ctx);
    const emailTemplate = (await loadHandoffTemplate(ctx, row.tenantId, "receipt_email")).fields;
    return {
      tenantId: row.tenantId,
      kind: receiptKindOf(row),
      issuedAt: now,
      requestedAt: row.requestedAt,
      expiresAt,
      email: row.emailedTo,
      recipientName: row.recipientName,
      reference: receiptReference(row.contentHash),
      itemNames: readLines(row).map(lineSummaryLabel),
      requestedByName: await nameOf(ctx, row.tenantId, row.requestedByUserId),
      note: row.note ?? null,
      timeZone: company.timeZone ?? null,
      emailTemplate,
      brand: await companyEmailBrand(ctx, company),
      base: publicCompanyUrl(company.slug, policy.apexDomain),
    };
  },
});

export const recordEmail = internalMutation({
  args: {
    receiptId: v.id("staffReceipts"),
    issuedAt: v.number(),
    delivery: v.union(v.literal("sent"), v.literal("failed"), v.literal("not_configured"), v.literal("skipped")),
    messageId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.receiptId);
    // A newer resend owns the status once it has issued its own link.
    if (!row || (row.linkExpiresAt ?? 0) !== args.issuedAt + RECEIPT_LINK_TTL_MS) return null;
    await ctx.db.patch(row._id, {
      emailDelivery: args.delivery,
      ...(args.delivery === "sent" ? { emailedAt: Date.now() } : {}),
      ...(args.messageId ? { emailMessageId: args.messageId } : {}),
    });
    return null;
  },
});

export const dispatchEmail = internalAction({
  args: { receiptId: v.id("staffReceipts") },
  handler: async (ctx, args) => {
    const token = newEmailToken();
    const context = await ctx.runMutation(internal.receipts.attachLink, {
      receiptId: args.receiptId,
      tokenHash: await hashEmailToken(token),
    });
    if (!context) return { status: "gone" as const };
    const link = `${context.base}/sign-receipt?token=${encodeURIComponent(token)}`;
    const rendered = receiptEmail(context.brand, {
      kind: context.kind,
      link,
      reference: context.reference,
      recipientName: context.recipientName,
      itemNames: context.itemNames,
      requestedByName: context.requestedByName,
      expiresAt: context.expiresAt,
      requestedAt: context.requestedAt,
      note: context.note,
      timeZone: context.timeZone,
      template: context.emailTemplate,
    });
    const result = await sendEmail({
      to: context.email,
      ...rendered,
      category: "staff_receipt",
      idempotencyKey: `receipt:${args.receiptId}:${context.issuedAt}`,
      devLink: link,
    });
    const delivery =
      result.status === "sent"
        ? ("sent" as const)
        : result.status === "failed"
          ? ("failed" as const)
          : result.reason === "not_configured"
            ? ("not_configured" as const)
            : ("skipped" as const);
    await ctx.runMutation(internal.receipts.recordEmail, {
      receiptId: args.receiptId,
      issuedAt: context.issuedAt,
      delivery,
      ...(result.status === "sent" ? { messageId: result.id } : {}),
    });
    await ctx.runMutation(internal.emails.logEmail, {
      category: "staff_receipt",
      to: context.email,
      tenantId: context.tenantId,
      result,
    });
    return { status: result.status };
  },
});

// --- Signed copy ---------------------------------------------------------------------

/** How the receipt was signed, in words, for the signed copy. */
function howSignedText(row: Doc<"staffReceipts">, witnessName: string | null) {
  if (row.signedVia === "in_person") {
    return `In person, on a device handed to them and witnessed by ${witnessName ?? "IT"}`;
  }
  if (row.signedVia === "email_link") {
    return `From the private link emailed to ${row.signedEmail ?? row.emailedTo ?? "them"}, without a sign-in`;
  }
  return `Signed in to their own account as ${row.recipientName}`;
}

/** Everything the PDF shows, read from the stored row. Null unless the receipt is signed. */
async function pdfInput(ctx: Reader, row: Doc<"staffReceipts">) {
  if (row.status !== "signed" || !row.signedAt || !row.signatureHash) return null;
  const company = await ctx.db.get(row.tenantId);
  if (!company || company.status !== "active") return null;
  const signature = signatureView(row.signaturePayload);
  const witnessName = await nameOf(ctx, row.tenantId, row.witnessedByUserId);
  const kind = receiptKindOf(row);
  const printable = resolveStoredPrintableReceipt(row, kind, row.signedVia === "in_person");
  return {
    kind,
    companyName: company.brandName?.trim() || company.name,
    reference: receiptReference(row.contentHash),
    recipientName: row.recipientName,
    recipientEmail: row.recipientEmail ?? null,
    lines: readLines(row),
    note: row.note ?? null,
    requestedByName: await nameOf(ctx, row.tenantId, row.requestedByUserId),
    requestedAt: row.requestedAt,
    signedAt: row.signedAt,
    signerName: signature?.signerName ?? row.recipientName,
    strokes: signature?.strokes ?? null,
    howSigned: howSignedText(row, witnessName),
    title: printable.title,
    intro: printable.intro,
    statement: printable.statement,
    footer: printable.footer,
    contentHash: row.contentHash,
    signatureHash: row.signatureHash,
    timeZone: company.timeZone ?? null,
  };
}

/**
 * What one send of the signed copy needs. `to` set: an extra copy someone
 * chose to send (`sendSignedCopyTo`); otherwise the recipient's own copy.
 */
export const signedCopyContext = internalQuery({
  args: { receiptId: v.id("staffReceipts"), to: v.optional(v.string()), requestedAt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.receiptId);
    if (!row) return null;
    const pdf = await pdfInput(ctx, row);
    if (!pdf) return null;
    const extra = args.to ? row.extraCopies?.find((copy) => copy.requestedAt === args.requestedAt && copy.to === args.to) : null;
    const to = args.to ? (extra ? extra.to : null) : (row.signedCopyTo ?? null);
    if (!to) return null;
    const company = (await ctx.db.get(row.tenantId))!;
    const forRecipient = !extra || to.toLowerCase() === (row.recipientEmail ?? row.emailedTo ?? "").toLowerCase();
    const recipientUser = row.recipientUserId ? await ctx.db.get(row.recipientUserId) : null;
    const canOpenInApp = forRecipient && Boolean(recipientUser && !recipientUser.isArchived && recipientUser.accountEnabled);
    const policy = await signupPolicy(ctx);
    const emailTemplate = (await loadHandoffTemplate(ctx, row.tenantId, "signed_receipt_email")).fields;
    return {
      tenantId: row.tenantId,
      to,
      signedAt: pdf.signedAt,
      brand: await companyEmailBrand(ctx, company),
      viewLink: canOpenInApp ? `${publicCompanyUrl(company.slug, policy.apexDomain)}/receipts/${row._id}` : null,
      sentBy: extra && !forRecipient ? await nameOf(ctx, row.tenantId, extra.byUserId) : null,
      itemNames: pdf.lines.map(lineSummaryLabel),
      emailTemplate,
      pdf,
    };
  },
});

type CopyDelivery = "sent" | "failed" | "not_configured" | "skipped";
const copyDelivery = v.union(v.literal("sent"), v.literal("failed"), v.literal("not_configured"), v.literal("skipped"));

export const recordSignedCopy = internalMutation({
  args: { receiptId: v.id("staffReceipts"), delivery: copyDelivery, extraRequestedAt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.receiptId);
    if (!row) return null;
    if (args.extraRequestedAt !== undefined) {
      await ctx.db.patch(row._id, {
        extraCopies: (row.extraCopies ?? []).map((copy) =>
          copy.requestedAt === args.extraRequestedAt ? { ...copy, delivery: args.delivery } : copy,
        ),
      });
      return null;
    }
    await ctx.db.patch(row._id, {
      signedCopyDelivery: args.delivery,
      ...(args.delivery === "sent" ? { signedCopySentAt: Date.now() } : {}),
    });
    return null;
  },
});

function deliveryOf(result: Awaited<ReturnType<typeof sendEmail>>): CopyDelivery {
  return result.status === "sent"
    ? "sent"
    : result.status === "failed"
      ? "failed"
      : result.reason === "not_configured"
        ? "not_configured"
        : "skipped";
}

function pdfFilename(reference: string, kind: ReceiptKind = "handoff") {
  return kind === "sale" ? `sale-receipt-${reference}.pdf` : `receipt-${reference}.pdf`;
}

/**
 * Emails a PDF of the signed receipt. Without `to`: the recipient's own copy,
 * after every signature that has an address. With `to`: an extra copy that
 * someone chose to send.
 */
export const dispatchSignedCopy = internalAction({
  /** `requestedAt` keeps a resend or an extra copy from being dropped as a repeat of an earlier send. */
  args: { receiptId: v.id("staffReceipts"), requestedAt: v.optional(v.number()), to: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const context = await ctx.runQuery(internal.receipts.signedCopyContext, {
      receiptId: args.receiptId,
      ...(args.to ? { to: args.to, requestedAt: args.requestedAt } : {}),
    });
    if (!context) return { status: "gone" as const };
    const bytes = await buildSignedReceiptPdf(context.pdf);
    const rendered = signedReceiptEmail(context.brand, {
      kind: context.pdf.kind,
      reference: context.pdf.reference,
      recipientName: context.pdf.recipientName,
      itemNames: context.itemNames,
      signedAtText: formatPdfWhen(context.signedAt, context.pdf.timeZone),
      howSigned: context.pdf.howSigned,
      viewLink: context.viewLink,
      sentBy: context.sentBy,
      signedAt: context.signedAt,
      requestedByName: context.pdf.requestedByName,
      note: context.pdf.note,
      timeZone: context.pdf.timeZone,
      template: context.emailTemplate,
    });
    const result = await sendEmail({
      to: context.to,
      ...rendered,
      category: "staff_receipt_signed",
      idempotencyKey: `receipt-copy:${args.receiptId}:${args.requestedAt ?? context.signedAt}`,
      attachments: [{ filename: pdfFilename(context.pdf.reference, context.pdf.kind), contentBase64: toBase64(bytes), contentType: "application/pdf" }],
    });
    await ctx.runMutation(internal.receipts.recordSignedCopy, {
      receiptId: args.receiptId,
      delivery: deliveryOf(result),
      ...(args.to ? { extraRequestedAt: args.requestedAt } : {}),
    });
    await ctx.runMutation(internal.emails.logEmail, {
      category: "staff_receipt_signed",
      to: context.to,
      tenantId: context.tenantId,
      result,
    });
    return { status: result.status };
  },
});

/** Sends the recipient's own copy again, for example after a failed send or when they lost it. */
export const resendSignedCopy = mutation({
  args: { receiptId: v.id("staffReceipts") },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, [...ANY_MANAGE_PERMISSIONS]);
    await assertModuleOn(ctx, access.company._id, "receipts");
    const row = await requireCompanyDoc(await ctx.db.get(args.receiptId), access.company._id, "Receipt was not found.");
    if (!canManageFor(access.permissions, receiptKindOf(row))) {
      throw itamError("FORBIDDEN", "You do not have permission to manage this receipt.");
    }
    await assertReceiptInScope(ctx, access.scope, row);
    if (row.status !== "signed") {
      throw itamError("BAD_REQUEST", "Only a signed receipt has a signed copy to send.");
    }
    const to = row.signedCopyTo ?? row.emailedTo;
    if (!to) {
      throw itamError("BAD_REQUEST", "This person has no email address on file.");
    }
    await ctx.db.patch(row._id, { signedCopyTo: to, signedCopyDelivery: "queued" });
    await ctx.scheduler.runAfter(0, internal.receipts.dispatchSignedCopy, { receiptId: row._id, requestedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId: row.tenantId,
      actorUserId: access.user._id,
      action: "receipt.signed_copy_resent",
      entityTable: "staffReceipts",
      entityId: row._id,
      afterJson: JSON.stringify({ signedCopyTo: to }),
    });
    return { receiptId: row._id, to };
  },
});

/** Most extra copies one receipt can be sent as. */
const MAX_EXTRA_COPIES = 25;
/** Most copies one person can send, across all receipts. */
const COPIES_PER_HOUR = 10;
const COPIES_PER_DAY = 30;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Emails the signed PDF to an address someone chooses: a person found in the
 * company (account or directory, whose address the server looks up) or a
 * typed address. IT (`assets.assign` or `inventory.write`) and the recipient
 * themselves can send it.
 */
export const sendSignedCopyTo = mutation({
  args: {
    receiptId: v.id("staffReceipts"),
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    email: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    await assertModuleOn(ctx, access.company._id, "receipts");
    const row = await ctx.db.get(args.receiptId);
    const isRecipient = Boolean(row?.recipientUserId && row.recipientUserId === access.user._id);
    if (!row || row.tenantId !== access.company._id || !(isRecipient || canManageFor(access.permissions, receiptKindOf(row)))) {
      throw itamError("NOT_FOUND", "Receipt was not found.");
    }
    if (!isRecipient) await assertReceiptInScope(ctx, await loadLocationScope(ctx, access), row);
    if (row.status !== "signed") {
      throw itamError("BAD_REQUEST", "Only a signed receipt has a signed copy to send.");
    }
    let to: string | null;
    let name: string | undefined;
    if (args.userId || args.personId) {
      const found = await personEmail(ctx, access.company._id, { userId: args.userId, personId: args.personId });
      if (!found.email) throw itamError("BAD_REQUEST", `${found.name} has no email address. Type one instead.`);
      to = found.email;
      name = found.name;
    } else {
      to = usableEmail(args.email);
      if (!to) throw itamError("BAD_REQUEST", "Type a valid email address.");
    }
    const copies = row.extraCopies ?? [];
    if (copies.length >= MAX_EXTRA_COPIES) {
      throw itamError("BAD_REQUEST", `This receipt was already sent ${MAX_EXTRA_COPIES} times. Download the PDF instead.`);
    }
    // Per person across every receipt, so nobody can use Nidus to mail PDFs in bulk.
    const limited = await consumeRateLimits(
      ctx,
      [
        { key: `receipt-copy:user:${access.user._id}:hour`, windowMs: HOUR_MS, max: COPIES_PER_HOUR, message: "You sent a lot of copies this hour. Try again later, or download the PDF." },
        { key: `receipt-copy:user:${access.user._id}:day`, windowMs: DAY_MS, max: COPIES_PER_DAY, message: "You sent a lot of copies today. Try again tomorrow, or download the PDF." },
      ],
      1,
    );
    if (!limited.ok) throw itamError("BAD_REQUEST", limited.message);
    const requestedAt = Math.max(Date.now(), (copies.at(-1)?.requestedAt ?? 0) + 1);
    await ctx.db.patch(row._id, {
      extraCopies: [...copies, { to, ...(name ? { name } : {}), requestedAt, byUserId: access.user._id, delivery: "queued" }],
    });
    await ctx.scheduler.runAfter(0, internal.receipts.dispatchSignedCopy, { receiptId: row._id, requestedAt, to });
    await writeAudit(ctx, {
      tenantId: row.tenantId,
      actorUserId: access.user._id,
      action: "receipt.copy_sent",
      entityTable: "staffReceipts",
      entityId: row._id,
      afterJson: JSON.stringify({ to, userId: args.userId ?? null, personId: args.personId ?? null }),
    });
    return { to, name: name ?? null };
  },
});

/** The PDF for a signed-in viewer: the recipient, or anyone who reads custody history. */
export const pdfForViewer = internalQuery({
  args: { receiptId: v.id("staffReceipts") },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    await assertModuleOn(ctx, access.company._id, "receipts");
    const row = await ctx.db.get(args.receiptId);
    const isRecipient = Boolean(row?.recipientUserId && row.recipientUserId === access.user._id);
    if (!row || row.tenantId !== access.company._id || !(isRecipient || access.permissions.includes("people.read"))) {
      throw itamError("NOT_FOUND", "Receipt was not found.");
    }
    const scope = await loadLocationScope(ctx, access);
    if (!isRecipient && !scope.all && !(await receiptInScope(ctx, scope, row))) {
      throw itamError("NOT_FOUND", "Receipt was not found.");
    }
    const input = await pdfInput(ctx, row);
    if (!input) throw itamError("BAD_REQUEST", "Only a signed receipt can be downloaded.");
    return input;
  },
});

/** The PDF behind the emailed link, while the link works. */
export const pdfForLink = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const found = await rowForToken(ctx, args.token);
    if (!found.row || found.problem) throw itamError("NOT_FOUND", "This link is not valid any more.");
    const input = await pdfInput(ctx, found.row);
    if (!input) throw itamError("BAD_REQUEST", "Only a signed receipt can be downloaded.");
    return input;
  },
});

/** Download the signed PDF. Returns base64 so the browser or app can save it. */
export const downloadSignedPdf = action({
  args: { receiptId: v.id("staffReceipts") },
  handler: async (ctx, args): Promise<{ filename: string; base64: string }> => {
    const input = await ctx.runQuery(internal.receipts.pdfForViewer, { receiptId: args.receiptId });
    return { filename: pdfFilename(input.reference, input.kind), base64: toBase64(await buildSignedReceiptPdf(input)) };
  },
});

/** Public: download the signed PDF from the emailed link. The token is the only credential. */
export const downloadSignedPdfByLink = action({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<{ filename: string; base64: string }> => {
    const input = await ctx.runQuery(internal.receipts.pdfForLink, { token: args.token });
    return { filename: pdfFilename(input.reference, input.kind), base64: toBase64(await buildSignedReceiptPdf(input)) };
  },
});

// --- Manage ------------------------------------------------------------------

async function managedReceipt(ctx: MutationCtx, receiptId: Id<"staffReceipts">) {
  const access = await requireAnyScoped(ctx, [...ANY_MANAGE_PERMISSIONS]);
  await assertModuleOn(ctx, access.company._id, "receipts");
  const row = await requireCompanyDoc(await ctx.db.get(receiptId), access.company._id, "Receipt was not found.");
  if (!canManageFor(access.permissions, receiptKindOf(row))) {
    throw itamError("FORBIDDEN", "You do not have permission to manage this receipt.");
  }
  await assertReceiptInScope(ctx, access.scope, row);
  if (row.recipientUserId && row.recipientUserId === access.user._id && !access.permissions.includes("admin.access")) {
    throw itamError("BAD_REQUEST", "Someone else needs to change your receipt.");
  }
  return { access, row };
}

/** Sends a fresh link to a pending receipt's recipient. The earlier link stops working. */
export const resendEmail = mutation({
  args: { receiptId: v.id("staffReceipts") },
  handler: async (ctx, args) => {
    const { access, row } = await managedReceipt(ctx, args.receiptId);
    if (row.status !== "pending") {
      throw itamError("BAD_REQUEST", "Only a receipt waiting for a signature can be sent again.");
    }
    if (!row.emailedTo) {
      throw itamError("BAD_REQUEST", "This person has no email address on file.");
    }
    await ctx.db.patch(row._id, { emailDelivery: "queued" });
    await ctx.scheduler.runAfter(0, internal.receipts.dispatchEmail, { receiptId: row._id });
    await writeAudit(ctx, {
      tenantId: row.tenantId,
      actorUserId: access.user._id,
      action: "receipt.email_resent",
      entityTable: "staffReceipts",
      entityId: row._id,
      afterJson: JSON.stringify({ emailedTo: row.emailedTo }),
    });
    return { receiptId: row._id };
  },
});

/** Withdraws a pending or signed receipt. The row and signature stay as history. */
export const revoke = mutation({
  args: { receiptId: v.id("staffReceipts"), reason: v.string() },
  handler: async (ctx, args) => {
    const { access, row } = await managedReceipt(ctx, args.receiptId);
    if (row.status !== "pending" && row.status !== "signed") {
      throw itamError("BAD_REQUEST", "Only a pending or signed receipt can be revoked.");
    }
    const reason = args.reason.trim().slice(0, 400);
    if (reason.length < 3) {
      throw itamError("BAD_REQUEST", "Say why this receipt is revoked.");
    }
    const now = Date.now();
    await ctx.db.patch(row._id, { status: "revoked", revokedAt: now, revokedByUserId: access.user._id, revokeReason: reason });
    await writeAudit(ctx, {
      tenantId: row.tenantId,
      actorUserId: access.user._id,
      action: "receipt.revoked",
      entityTable: "staffReceipts",
      entityId: row._id,
      beforeJson: JSON.stringify({ status: row.status }),
      afterJson: JSON.stringify({ status: "revoked", reason, contentHash: row.contentHash, signatureHash: row.signatureHash ?? null }),
    });
    return { receiptId: row._id };
  },
});

/**
 * Replaces a receipt with a new pending one for the same person, listing the
 * same items as they are now. Assets returned or reassigned since are left
 * off. The old receipt becomes `superseded` and keeps its signature.
 */
export const reissue = mutation({
  args: { receiptId: v.id("staffReceipts"), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { access, row } = await managedReceipt(ctx, args.receiptId);
    if (row.status === "revoked" || row.status === "superseded") {
      throw itamError("BAD_REQUEST", "That receipt was already replaced or revoked.");
    }
    if (receiptKindOf(row) === "sale") {
      const disposal = row.disposalId ? await ctx.db.get(row.disposalId) : null;
      if (!disposal || disposal.tenantId !== access.company._id || disposal.method !== "resold") {
        throw itamError("BAD_REQUEST", "The disposal record was removed. Revoke this receipt instead.");
      }
      const asset = await scopedAsset(ctx, access.company._id, access.scope, disposal.assetId);
      const buyerUserId = disposal.buyerUserId ?? row.recipientUserId;
      const buyerPersonId = buyerUserId ? undefined : (disposal.buyerPersonId ?? row.recipientPersonId);
      const buyer = await resolveBuyer(ctx, access.company._id, {
        ...(buyerUserId ? { buyerUserId } : buyerPersonId ? { buyerPersonId } : {}),
        buyerName: disposal.buyerName ?? disposal.vendor ?? row.recipientName,
        buyerEmail: disposal.buyerEmail ?? row.recipientEmail,
      });
      const line = await buildSaleLine(ctx, disposal, asset);
      const created = await insertReceipt(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        recipient: buyer,
        lines: [line],
        kind: "sale",
        disposalId: disposal._id,
        note: args.note ?? row.note,
        supersedesReceiptId: row._id,
        inPerson: row.inPersonRequested === true && !buyer.email && !buyer.canSignIn,
      });
      await ctx.db.patch(row._id, { status: "superseded", supersededByReceiptId: created.receiptId });
      await writeAudit(ctx, {
        tenantId: row.tenantId,
        actorUserId: access.user._id,
        action: "receipt.superseded",
        entityTable: "staffReceipts",
        entityId: row._id,
        beforeJson: JSON.stringify({ status: row.status }),
        afterJson: JSON.stringify({
          status: "superseded",
          supersededByReceiptId: created.receiptId,
          droppedLines: 0,
        }),
      });
      return { ...created, droppedLines: 0 };
    }
    const recipient = await resolveRecipient(
      ctx,
      access.company._id,
      row.recipientUserId ? { userId: row.recipientUserId } : { personId: row.recipientPersonId },
    );
    const changed = new Set((await changedLines(ctx, row)).map((change) => change.index));
    const kept: ReceiptLine[] = readLines(row).filter((_, index) => !changed.has(index));
    if (kept.length === 0) {
      throw itamError("BAD_REQUEST", "Nothing on this receipt is still with this person. Revoke it instead.");
    }
    const lines = await buildLines(
      ctx,
      access.company._id,
      recipient,
      {
        assignmentIds: kept.flatMap((line) => (line.kind === "asset" ? [line.custodyAssignmentId as Id<"custodyAssignments">] : [])),
        stockMovementIds: kept.flatMap((line) => (line.kind === "stock" ? [line.stockMovementId as Id<"stockMovements">] : [])),
      },
      access,
    );
    const created = await insertReceipt(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      recipient,
      lines,
      note: args.note ?? row.note,
      supersedesReceiptId: row._id,
    });
    await ctx.db.patch(row._id, { status: "superseded", supersededByReceiptId: created.receiptId });
    await writeAudit(ctx, {
      tenantId: row.tenantId,
      actorUserId: access.user._id,
      action: "receipt.superseded",
      entityTable: "staffReceipts",
      entityId: row._id,
      beforeJson: JSON.stringify({ status: row.status }),
      afterJson: JSON.stringify({
        status: "superseded",
        supersededByReceiptId: created.receiptId,
        droppedLines: changed.size,
      }),
    });
    return { ...created, droppedLines: changed.size };
  },
});

/**
 * Admins only: removes the receipt row for good. Its emailed link stops
 * working. The audit row keeps a full copy (items, signature, hashes) so the
 * deletion itself is on record. Handoffs it completed stay complete.
 */
export const remove = mutation({
  args: { receiptId: v.id("staffReceipts"), reason: v.string() },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    await assertModuleOn(ctx, access.company._id, "receipts");
    const row = await requireCompanyDoc(await ctx.db.get(args.receiptId), access.company._id, "Receipt was not found.");
    const reason = args.reason.trim().slice(0, 400);
    if (reason.length < 3) {
      throw itamError("BAD_REQUEST", "Say why this receipt is deleted.");
    }
    const { linkTokenHash: _token, ...kept } = row;
    await ctx.db.delete(row._id);
    await writeAudit(ctx, {
      tenantId: row.tenantId,
      actorUserId: access.user._id,
      action: "receipt.deleted",
      entityTable: "staffReceipts",
      entityId: row._id,
      beforeJson: JSON.stringify(kept),
      afterJson: JSON.stringify({ deleted: true, reason }),
    });
    return { receiptId: row._id };
  },
});
