import {
  canonicalJson,
  formatHandoffDate,
  RECEIPT_CUSTOM_TEXT_VERSION,
  RECEIPT_MAX_LINES,
  RECEIPT_TEXT_VERSION,
  SALE_RECEIPT_TEXT_VERSION,
  receiptReference,
  renderHandoffText,
  type BuyerKind,
  type ReceiptInvoiceRef,
  type ReceiptKind,
  type ReceiptLine,
  type ReceiptSignedVia,
} from "@itam/shared";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { writeAudit } from "./audit";
import { personForUser } from "./assignees";
import { itamError } from "./errors";
import { loadHandoffTemplate } from "./handoffTemplates";
import { inScope, type LocationScope } from "./locationScope";

/**
 * Staff receipts (#74). See DECISIONS.md "Staff receipts".
 *
 * The receipt freezes its lines when requested. `contentHash` covers the
 * company, recipient, lines, text version, requester, time, and note.
 * `signatureHash` covers the content hash plus who signed (their sign-in or
 * the address the link went to), when, and the stored signature.
 * Verification recomputes both from the row.
 */

type Reader = QueryCtx | MutationCtx;

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// --- Recipient ---------------------------------------------------------------

export function receiptKindOf(row: Pick<Doc<"staffReceipts">, "kind">): ReceiptKind {
  return row.kind ?? "handoff";
}

/** Who a receipt is for. For handoffs at least one id is set; for sales an outside buyer has neither. */
export type ReceiptRecipient = {
  userId?: Id<"users">;
  personId?: Id<"directoryPeople">;
  name: string;
  /** Where the signing link goes. */
  email: string | null;
  /** True when they can sign in to Nidus and sign there. */
  canSignIn: boolean;
};

export type ResolvedBuyer = ReceiptRecipient & {
  buyerKind: BuyerKind;
};

export function usableEmail(...values: Array<string | undefined | null>) {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed && trimmed.includes("@") && trimmed.length <= 254 && !/\s/.test(trimmed)) return trimmed;
  }
  return null;
}

function userCanSignIn(user: Doc<"users">) {
  return !user.isArchived && user.accountEnabled;
}

/**
 * An account holder or a directory person. They need an email address (for
 * the signing link) or a Nidus sign-in; with neither nobody could sign.
 */
export async function resolveRecipient(
  ctx: Reader,
  tenantId: Id<"tenants">,
  input: { userId?: Id<"users">; personId?: Id<"directoryPeople"> },
): Promise<ReceiptRecipient> {
  if (Boolean(input.userId) === Boolean(input.personId)) {
    throw itamError("BAD_REQUEST", "Choose one person.");
  }
  let recipient: ReceiptRecipient;
  if (input.userId) {
    const user = await ctx.db.get(input.userId);
    if (!user || user.tenantId !== tenantId || user.isArchived) {
      throw itamError("NOT_FOUND", "That person is not in this company.");
    }
    const person = await personForUser(ctx, tenantId, user._id);
    recipient = {
      userId: user._id,
      ...(person ? { personId: person._id } : {}),
      name: user.displayName,
      email: usableEmail(user.email, user.userPrincipalName, person?.mail, person?.userPrincipalName),
      canSignIn: userCanSignIn(user),
    };
  } else {
    const person = await ctx.db.get(input.personId!);
    if (!person || person.tenantId !== tenantId || person.excluded) {
      throw itamError("NOT_FOUND", "That person is not in this company.");
    }
    if (person.status !== "active") {
      throw itamError("BAD_REQUEST", "That person is disabled or has left the directory.");
    }
    const user = person.userId ? await ctx.db.get(person.userId) : null;
    const linked = user && user.tenantId === tenantId && !user.isArchived ? user : null;
    recipient = {
      ...(linked ? { userId: linked._id } : {}),
      personId: person._id,
      name: linked?.displayName ?? person.displayName,
      email: usableEmail(linked?.email, person.mail, person.userPrincipalName, linked?.userPrincipalName),
      canSignIn: linked ? userCanSignIn(linked) : false,
    };
  }
  if (!recipient.email && !recipient.canSignIn) {
    throw itamError("BAD_REQUEST", "This person has no email address and cannot sign in, so nobody could sign the receipt.");
  }
  return recipient;
}

/**
 * Resolves the buyer for an asset buyout/resale (#151): either a company
 * person (including departing/disabled directory people) or an outside party.
 * An explicit `buyerEmail` overrides the directory/account email (for example,
 * a departing employee's personal email).
 */
export async function resolveBuyer(
  ctx: Reader,
  tenantId: Id<"tenants">,
  input: {
    buyerUserId?: Id<"users">;
    buyerPersonId?: Id<"directoryPeople">;
    buyerName?: string;
    buyerEmail?: string;
  },
): Promise<ResolvedBuyer> {
  const rawEmail = input.buyerEmail?.trim();
  const explicitEmail = rawEmail ? usableEmail(rawEmail) : null;
  if (rawEmail && !explicitEmail) {
    throw itamError("BAD_REQUEST", "Enter a valid buyer email address.");
  }
  if (input.buyerUserId && input.buyerPersonId) {
    const [user, person] = await Promise.all([ctx.db.get(input.buyerUserId), ctx.db.get(input.buyerPersonId)]);
    if (!user || user.tenantId !== tenantId || !person || person.tenantId !== tenantId || person.excluded) {
      throw itamError("NOT_FOUND", "That person is not in this company.");
    }
    const linked = await personForUser(ctx, tenantId, user._id);
    if (person.userId !== user._id && linked?._id !== person._id) {
      throw itamError("BAD_REQUEST", "Choose one buyer.");
    }
    return {
      buyerKind: "person",
      userId: user._id,
      personId: person._id,
      name: user.displayName,
      email: explicitEmail ?? usableEmail(user.email, user.userPrincipalName, person.mail, person.userPrincipalName),
      canSignIn: userCanSignIn(user),
    };
  }
  if (input.buyerUserId) {
    const user = await ctx.db.get(input.buyerUserId);
    if (!user || user.tenantId !== tenantId) {
      throw itamError("NOT_FOUND", "That person is not in this company.");
    }
    const person = await personForUser(ctx, tenantId, user._id);
    return {
      buyerKind: "person",
      userId: user._id,
      ...(person ? { personId: person._id } : {}),
      name: user.displayName,
      email: explicitEmail ?? usableEmail(user.email, user.userPrincipalName, person?.mail, person?.userPrincipalName),
      canSignIn: userCanSignIn(user),
    };
  }
  if (input.buyerPersonId) {
    const person = await ctx.db.get(input.buyerPersonId);
    if (!person || person.tenantId !== tenantId || person.excluded) {
      throw itamError("NOT_FOUND", "That person is not in this company.");
    }
    const user = person.userId ? await ctx.db.get(person.userId) : null;
    const linked = user && user.tenantId === tenantId && !user.isArchived ? user : null;
    return {
      buyerKind: "person",
      ...(linked ? { userId: linked._id } : {}),
      personId: person._id,
      name: linked?.displayName ?? person.displayName,
      email: explicitEmail ?? usableEmail(linked?.email, person.mail, person.userPrincipalName, linked?.userPrincipalName),
      canSignIn: linked ? userCanSignIn(linked) : false,
    };
  }
  const name = input.buyerName?.trim().slice(0, 120);
  if (!name) {
    throw itamError("BAD_REQUEST", "Enter who bought the asset.");
  }
  return {
    buyerKind: "outside",
    name,
    email: explicitEmail,
    canSignIn: false,
  };
}

/**
 * The address for anyone in the company picked to get a copy: an account or
 * a directory person. Null when they have none. Looser than
 * `resolveRecipient`: they only receive an email.
 */
export async function personEmail(
  ctx: Reader,
  tenantId: Id<"tenants">,
  input: { userId?: Id<"users">; personId?: Id<"directoryPeople"> },
): Promise<{ email: string | null; name: string }> {
  if (input.userId) {
    const user = await ctx.db.get(input.userId);
    if (!user || user.tenantId !== tenantId || user.isArchived) {
      throw itamError("NOT_FOUND", "That person is not in this company.");
    }
    const person = await personForUser(ctx, tenantId, user._id);
    return { email: usableEmail(user.email, user.userPrincipalName, person?.mail, person?.userPrincipalName), name: user.displayName };
  }
  if (input.personId) {
    const person = await ctx.db.get(input.personId);
    if (!person || person.tenantId !== tenantId || person.excluded) {
      throw itamError("NOT_FOUND", "That person is not in this company.");
    }
    return { email: usableEmail(person.mail, person.userPrincipalName), name: person.displayName };
  }
  throw itamError("BAD_REQUEST", "Choose a person or type an email address.");
}

/** Whether a stored holder (assignment assignee or stock recipient) is this recipient. */
function isRecipient(
  holder: { userId?: Id<"users">; personId?: Id<"directoryPeople"> },
  recipient: { userId?: Id<"users">; personId?: Id<"directoryPeople"> },
) {
  return Boolean(
    (recipient.userId && holder.userId === recipient.userId) ||
      (recipient.personId && holder.personId === recipient.personId),
  );
}

function rowRecipient(row: Pick<Doc<"staffReceipts">, "recipientUserId" | "recipientPersonId">) {
  return { userId: row.recipientUserId, personId: row.recipientPersonId };
}

// --- Hashes ------------------------------------------------------------------

type ContentFields = Pick<
  Doc<"staffReceipts">,
  | "tenantId"
  | "kind"
  | "disposalId"
  | "recipientUserId"
  | "recipientPersonId"
  | "recipientName"
  | "recipientEmail"
  | "linesJson"
  | "textVersion"
  | "note"
  | "requestedByUserId"
  | "requestedAt"
  | "supersedesReceiptId"
  | "customTitle"
  | "customIntro"
  | "customStatement"
  | "customFooter"
>;

export async function receiptContentHash(row: ContentFields): Promise<string> {
  if (row.kind === "sale") {
    return await sha256Hex(
      canonicalJson({
        kind: "nidus.sale_receipt",
        tenantId: row.tenantId,
        disposalId: row.disposalId ?? null,
        recipientUserId: row.recipientUserId ?? null,
        recipientPersonId: row.recipientPersonId ?? null,
        recipientName: row.recipientName,
        recipientEmail: row.recipientEmail ?? null,
        lines: JSON.parse(row.linesJson) as unknown,
        textVersion: row.textVersion,
        note: row.note ?? null,
        requestedByUserId: row.requestedByUserId,
        requestedAt: row.requestedAt,
        supersedesReceiptId: row.supersedesReceiptId ?? null,
      }),
    );
  }
  const hasCustom =
    row.customTitle !== undefined ||
    row.customIntro !== undefined ||
    row.customStatement !== undefined ||
    row.customFooter !== undefined;
  return await sha256Hex(
    canonicalJson({
      kind: "nidus.staff_receipt",
      tenantId: row.tenantId,
      recipientUserId: row.recipientUserId ?? null,
      recipientPersonId: row.recipientPersonId ?? null,
      recipientName: row.recipientName,
      recipientEmail: row.recipientEmail ?? null,
      lines: JSON.parse(row.linesJson) as unknown,
      textVersion: row.textVersion,
      note: row.note ?? null,
      requestedByUserId: row.requestedByUserId,
      requestedAt: row.requestedAt,
      supersedesReceiptId: row.supersedesReceiptId ?? null,
      ...(hasCustom
        ? {
            customTitle: row.customTitle ?? null,
            customIntro: row.customIntro ?? null,
            customStatement: row.customStatement ?? null,
            customFooter: row.customFooter ?? null,
          }
        : {}),
    }),
  );
}

/**
 * "user:<id>" for a signed-in signature, "email:<address>" for one from the
 * emailed link, and "in_person:<witness id>:<recipient ids>" for one signed on
 * an IT person's device.
 */
export function signerKey(
  via: ReceiptSignedVia,
  input: { userId?: Id<"users">; personId?: Id<"directoryPeople">; email?: string; witnessUserId?: Id<"users"> },
) {
  if (via === "session") return `user:${input.userId ?? ""}`;
  if (via === "email_link") return `email:${(input.email ?? "").toLowerCase()}`;
  return `in_person:${input.witnessUserId ?? ""}:${input.userId ?? ""}:${input.personId ?? ""}`;
}

export async function receiptSignatureHash(input: {
  contentHash: string;
  signer: string;
  signedAt: number;
  signatureFormat: string;
  signaturePayload: string;
}): Promise<string> {
  return await sha256Hex(
    canonicalJson({
      kind: "nidus.staff_receipt_signature",
      contentHash: input.contentHash,
      signer: input.signer,
      signedAt: input.signedAt,
      signatureFormat: input.signatureFormat,
      signaturePayload: input.signaturePayload,
      confirmed: true,
    }),
  );
}

/** Recomputes the stored hashes. `signature` is null until the receipt is signed. */
export async function verifyReceipt(row: Doc<"staffReceipts">) {
  let content = false;
  try {
    content = (await receiptContentHash(row)) === row.contentHash;
  } catch {
    content = false;
  }
  let signature: boolean | null = null;
  if (row.signedAt !== undefined || row.signatureHash !== undefined) {
    signature =
      Boolean(row.signedAt && row.signatureFormat && row.signaturePayload && row.signatureHash && row.signedVia) &&
      (await receiptSignatureHash({
        contentHash: row.contentHash,
        signer: signerKey(row.signedVia!, {
          userId: row.recipientUserId,
          personId: row.recipientPersonId,
          email: row.signedEmail,
          witnessUserId: row.witnessedByUserId,
        }),
        signedAt: row.signedAt!,
        signatureFormat: row.signatureFormat!,
        signaturePayload: row.signaturePayload!,
      })) === row.signatureHash;
  }
  return { content, signature, intact: content && signature !== false };
}

export function readLines(row: Pick<Doc<"staffReceipts">, "linesJson">): ReceiptLine[] {
  try {
    const parsed = JSON.parse(row.linesJson) as unknown;
    return Array.isArray(parsed) ? (parsed as ReceiptLine[]) : [];
  } catch {
    return [];
  }
}

// --- Lines -------------------------------------------------------------------

async function invoiceRef(ctx: Reader, tenantId: Id<"tenants">, invoiceId: Id<"invoices">): Promise<ReceiptInvoiceRef | null> {
  const invoice = await ctx.db.get(invoiceId);
  if (!invoice || invoice.tenantId !== tenantId) return null;
  return {
    invoiceId: invoice._id,
    invoiceNumber: invoice.invoiceNumber ?? null,
    vendor: invoice.vendor ?? null,
    invoiceDate: invoice.invoiceDate ?? null,
  };
}

function newestInvoicesFirst(refs: ReceiptInvoiceRef[]) {
  return refs.sort((left, right) => (right.invoiceDate ?? 0) - (left.invoiceDate ?? 0)).slice(0, 3);
}

async function assetInvoices(ctx: Reader, tenantId: Id<"tenants">, assetId: Id<"assets">) {
  const links = await ctx.db
    .query("invoiceAssetLinks")
    .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", assetId))
    .take(10);
  const refs: ReceiptInvoiceRef[] = [];
  for (const link of links) {
    const ref = await invoiceRef(ctx, tenantId, link.invoiceId);
    if (ref) refs.push(ref);
  }
  return newestInvoicesFirst(refs);
}

async function stockInvoices(ctx: Reader, tenantId: Id<"tenants">, stockItemId: Id<"stockItems">) {
  const links = await ctx.db
    .query("invoiceStockLinks")
    .withIndex("by_company_and_stock", (q) => q.eq("tenantId", tenantId).eq("stockItemId", stockItemId))
    .take(20);
  const refs: ReceiptInvoiceRef[] = [];
  for (const link of links) {
    const ref = await invoiceRef(ctx, tenantId, link.invoiceId);
    if (ref) refs.push(ref);
  }
  return newestInvoicesFirst(refs);
}

async function primarySerial(ctx: Reader, assetId: Id<"assets">) {
  const serials = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .take(10);
  return (serials.find((row) => row.isPrimary) ?? serials[0])?.serialRaw ?? null;
}

export type LineRequest = {
  assignmentIds: Id<"custodyAssignments">[];
  stockMovementIds: Id<"stockMovements">[];
};

type LineAccess = {
  permissions: readonly string[];
  scope: LocationScope;
};

/**
 * Builds frozen lines for a recipient. Every asset must be actively assigned
 * to them and every stock movement must be an issue to them. Asset lines need
 * `assets.assign`, stock lines need `inventory.write`, and both respect the
 * caller's location scope.
 */
export async function buildLines(
  ctx: Reader,
  tenantId: Id<"tenants">,
  recipient: Pick<ReceiptRecipient, "userId" | "personId">,
  request: LineRequest,
  access: LineAccess,
): Promise<ReceiptLine[]> {
  const assignmentIds = [...new Set(request.assignmentIds)];
  const movementIds = [...new Set(request.stockMovementIds)];
  if (assignmentIds.length + movementIds.length === 0) {
    throw itamError("BAD_REQUEST", "Choose at least one item for the receipt.");
  }
  if (assignmentIds.length + movementIds.length > RECEIPT_MAX_LINES) {
    throw itamError("BAD_REQUEST", `A receipt can list at most ${RECEIPT_MAX_LINES} items.`);
  }
  if (assignmentIds.length > 0 && !access.permissions.includes("assets.assign")) {
    throw itamError("FORBIDDEN", "Missing permission assets.assign.");
  }
  if (movementIds.length > 0 && !access.permissions.includes("inventory.write")) {
    throw itamError("FORBIDDEN", "Missing permission inventory.write.");
  }
  const lines: ReceiptLine[] = [];
  for (const assignmentId of assignmentIds) {
    const assignment = await ctx.db.get(assignmentId);
    if (!assignment || assignment.tenantId !== tenantId) {
      throw itamError("NOT_FOUND", "That assignment was not found.");
    }
    const holder = { userId: assignment.assigneeId, personId: assignment.assigneePersonId };
    if (assignment.status !== "active" || !isRecipient(holder, recipient)) {
      throw itamError("BAD_REQUEST", "Only assets this person holds now can go on their receipt.");
    }
    const asset = await ctx.db.get(assignment.assetId);
    if (!asset || asset.tenantId !== tenantId) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    if (!inScope(access.scope, asset.locationId)) {
      throw itamError("FORBIDDEN", "That asset is in a location outside the ones you can work in.");
    }
    lines.push({
      kind: "asset",
      assetId: asset._id,
      custodyAssignmentId: assignment._id,
      assetTag: asset.assetTag,
      name: asset.name,
      serial: await primarySerial(ctx, asset._id),
      quantity: 1,
      unitCostMinor: asset.purchaseCostMinor ?? null,
      currency: asset.purchaseCurrency ?? null,
      invoices: await assetInvoices(ctx, tenantId, asset._id),
    });
  }
  for (const movementId of movementIds) {
    const movement = await ctx.db.get(movementId);
    if (!movement || movement.tenantId !== tenantId) {
      throw itamError("NOT_FOUND", "That stock issue was not found.");
    }
    const holder = { userId: movement.recipientUserId, personId: movement.recipientPersonId };
    if (movement.movementType !== "issue" || !isRecipient(holder, recipient)) {
      throw itamError("BAD_REQUEST", "Only stock issued to this person can go on their receipt.");
    }
    if (!inScope(access.scope, movement.fromLocationId)) {
      throw itamError("FORBIDDEN", "That stock was issued from a location outside the ones you can work in.");
    }
    const item = await ctx.db.get(movement.stockItemId);
    if (!item || item.tenantId !== tenantId) {
      throw itamError("NOT_FOUND", "Stock item was not found.");
    }
    lines.push({
      kind: "stock",
      stockMovementId: movement._id,
      stockItemId: item._id,
      sku: item.sku,
      name: item.name,
      unit: item.unit,
      quantity: Math.abs(movement.quantity),
      unitCostMinor: item.unitCostMinor ?? null,
      currency: item.unitCurrency ?? null,
      issuedAt: movement.createdAt,
      invoices: await stockInvoices(ctx, tenantId, item._id),
    });
  }
  return lines;
}

/** Builds the frozen sale line for a resold asset disposal (#151). */
export async function buildSaleLine(
  ctx: Reader,
  disposal: Doc<"assetDisposals">,
  asset: Doc<"assets">,
): Promise<Extract<ReceiptLine, { kind: "sale" }>> {
  if (disposal.proceedsMinor === undefined || !disposal.currency) {
    throw itamError("BAD_REQUEST", "Record a sale price before creating a sale receipt.");
  }
  return {
    kind: "sale",
    assetId: asset._id,
    disposalId: disposal._id,
    assetTag: asset.assetTag,
    name: asset.name,
    serial: await primarySerial(ctx, asset._id),
    quantity: 1,
    unitCostMinor: disposal.proceedsMinor,
    currency: disposal.currency,
    soldDay: disposal.disposedDay,
    wipeMethod: disposal.wipeMethod,
    wipeConfirmedAt: disposal.wipeConfirmedAt ?? null,
    wipeCertificateRef: disposal.wipeCertificateRef ?? null,
    invoices: [],
  };
}

/**
 * Lines that no longer match: an asset that was returned or reassigned since
 * the receipt was requested, or a sale disposal that was undone. Stock issues
 * are permanent movements and never change.
 */
export async function changedLines(ctx: Reader, row: Doc<"staffReceipts">) {
  const changes: Array<{ index: number; reason: string }> = [];
  const lines = readLines(row);
  for (const [index, line] of lines.entries()) {
    if (line.kind === "sale") {
      const disposal = await ctx.db.get(line.disposalId as Id<"assetDisposals">);
      if (!disposal || disposal.tenantId !== row.tenantId || disposal.method !== "resold") {
        changes.push({ index, reason: "The disposal record was removed." });
      }
      continue;
    }
    if (line.kind !== "asset") continue;
    const assignment = await ctx.db.get(line.custodyAssignmentId as Id<"custodyAssignments">);
    if (!assignment || assignment.tenantId !== row.tenantId) {
      changes.push({ index, reason: "The assignment no longer exists." });
    } else if (assignment.status !== "active") {
      changes.push({ index, reason: assignment.status === "returned" ? "Returned." : "Assignment ended." });
    } else if (!isRecipient({ userId: assignment.assigneeId, personId: assignment.assigneePersonId }, rowRecipient(row))) {
      changes.push({ index, reason: "Now assigned to someone else." });
    }
  }
  return changes;
}

/** This recipient's receipts with one status, found by account and by directory entry. */
export async function recipientReceipts(
  ctx: Reader,
  tenantId: Id<"tenants">,
  recipient: { userId?: Id<"users">; personId?: Id<"directoryPeople"> },
  status: Doc<"staffReceipts">["status"],
) {
  const rows = new Map<Id<"staffReceipts">, Doc<"staffReceipts">>();
  if (recipient.userId) {
    const byUser = await ctx.db
      .query("staffReceipts")
      .withIndex("by_company_recipient_status", (q) =>
        q.eq("tenantId", tenantId).eq("recipientUserId", recipient.userId).eq("status", status),
      )
      .take(100);
    for (const row of byUser) rows.set(row._id, row);
  }
  if (recipient.personId) {
    const byPerson = await ctx.db
      .query("staffReceipts")
      .withIndex("by_company_person_status", (q) =>
        q.eq("tenantId", tenantId).eq("recipientPersonId", recipient.personId).eq("status", status),
      )
      .take(100);
    for (const row of byPerson) rows.set(row._id, row);
  }
  return [...rows.values()];
}

export function lineKey(line: ReceiptLine) {
  if (line.kind === "asset") return `a:${line.custodyAssignmentId}`;
  if (line.kind === "sale") return `d:${line.disposalId}`;
  return `s:${line.stockMovementId}`;
}

// --- Create ------------------------------------------------------------------

/**
 * Inserts a pending receipt, emails the signing link when the person has an
 * address, adds an inbox item when they have a sign-in, and writes the audit
 * row. A pending receipt that already lists one of the items blocks the new
 * one, unless it is the receipt being replaced.
 */
export async function insertReceipt(
  ctx: MutationCtx,
  input: {
    tenantId: Id<"tenants">;
    actorUserId: Id<"users">;
    recipient: ReceiptRecipient;
    lines: ReceiptLine[];
    kind?: ReceiptKind;
    disposalId?: Id<"assetDisposals">;
    note?: string;
    supersedesReceiptId?: Id<"staffReceipts">;
    /** To be signed on IT's device now: no signing email and no inbox item. */
    inPerson?: boolean;
  },
) {
  const { recipient } = input;
  const kind: ReceiptKind = input.kind ?? "handoff";
  const inPerson = input.inPerson === true;
  if (kind === "sale") {
    if (!input.disposalId) {
      throw itamError("BAD_REQUEST", "A sale receipt must link to a disposal.");
    }
    if (!inPerson && !recipient.email && !recipient.canSignIn) {
      throw itamError("BAD_REQUEST", "Enter a buyer email address, or choose Sign in person.");
    }
    const existing = await ctx.db
      .query("staffReceipts")
      .withIndex("by_company_and_disposal", (q) => q.eq("tenantId", input.tenantId).eq("disposalId", input.disposalId))
      .take(20);
    const active = existing.find(
      (row) => row._id !== input.supersedesReceiptId && (row.status === "pending" || row.status === "signed"),
    );
    if (active) {
      throw itamError(
        "BAD_REQUEST",
        `This sale already has a ${active.status} receipt (${receiptReference(active.contentHash)}). Reissue or revoke that one first.`,
      );
    }
  } else {
    const keys = new Set(input.lines.map(lineKey));
    const duplicates = (await recipientReceipts(ctx, input.tenantId, recipient, "pending")).filter(
      (row) => row._id !== input.supersedesReceiptId && readLines(row).some((line) => keys.has(lineKey(line))),
    );
    if (duplicates.length > 0) {
      throw itamError(
        "BAD_REQUEST",
        `Some of these items are already waiting for a signature on receipt ${receiptReference(duplicates[0]!.contentHash)}. Reissue or revoke that one first.`,
      );
    }
  }
  const now = Date.now();
  const note = input.note?.trim().slice(0, 400) || undefined;
  let customWording:
    | { customTitle: string; customIntro: string; customStatement: string; customFooter: string }
    | null = null;
  if (kind === "handoff") {
    const printable = await loadHandoffTemplate(ctx, input.tenantId, "printable_receipt");
    if (printable.isCustom) {
      const [company, actor] = await Promise.all([ctx.db.get(input.tenantId), ctx.db.get(input.actorUserId)]);
      const companyName = company?.brandName?.trim() || company?.name || "";
      const assetsText = input.lines
        .map((line) =>
          line.kind === "asset"
            ? `${line.assetTag} ${line.name}`
            : line.kind === "stock"
              ? `${line.quantity} ${line.unit} ${line.name}`
              : `${line.assetTag} ${line.name}`,
        )
        .join(", ");
      const values = {
        company: companyName,
        person: recipient.name,
        assets: assetsText,
        date: formatHandoffDate(now, company?.timeZone ?? null),
        issued_by: actor && actor.tenantId === input.tenantId ? actor.displayName : companyName,
        note: note ?? "",
      };
      const preserve = { preserveKeys: ["reference"] as const };
      customWording = {
        customTitle: renderHandoffText(printable.fields.title, values, preserve),
        customIntro: renderHandoffText(printable.fields.intro, values, preserve),
        customStatement: renderHandoffText(printable.fields.statement, values, preserve),
        customFooter: renderHandoffText(printable.fields.footer, values, preserve),
      };
    }
  }
  const fields = {
    tenantId: input.tenantId,
    kind: kind === "sale" ? ("sale" as const) : undefined,
    disposalId: kind === "sale" ? input.disposalId : undefined,
    recipientUserId: recipient.userId,
    recipientPersonId: recipient.personId,
    recipientName: recipient.name,
    recipientEmail: recipient.email ?? undefined,
    linesJson: canonicalJson(input.lines),
    textVersion:
      kind === "sale"
        ? SALE_RECEIPT_TEXT_VERSION
        : customWording
          ? RECEIPT_CUSTOM_TEXT_VERSION
          : RECEIPT_TEXT_VERSION,
    note,
    requestedByUserId: input.actorUserId,
    requestedAt: now,
    supersedesReceiptId: input.supersedesReceiptId,
    ...customWording,
  };
  const contentHash = await receiptContentHash(fields);
  const receiptId = await ctx.db.insert("staffReceipts", {
    tenantId: fields.tenantId,
    ...(fields.kind ? { kind: fields.kind } : {}),
    ...(fields.disposalId ? { disposalId: fields.disposalId } : {}),
    recipientName: fields.recipientName,
    linesJson: fields.linesJson,
    lineCount: input.lines.length,
    textVersion: fields.textVersion,
    requestedByUserId: fields.requestedByUserId,
    requestedAt: fields.requestedAt,
    contentHash,
    status: "pending",
    ...(inPerson ? { inPersonRequested: true } : { emailDelivery: recipient.email ? ("queued" as const) : ("no_address" as const) }),
    ...(recipient.email ? { emailedTo: recipient.email } : {}),
    ...(recipient.userId ? { recipientUserId: recipient.userId } : {}),
    ...(recipient.personId ? { recipientPersonId: recipient.personId } : {}),
    ...(fields.recipientEmail ? { recipientEmail: fields.recipientEmail } : {}),
    ...(note ? { note } : {}),
    ...(input.supersedesReceiptId ? { supersedesReceiptId: input.supersedesReceiptId } : {}),
    ...customWording,
  });
  if (kind === "sale" && input.disposalId) {
    await ctx.db.patch(input.disposalId, { saleReceiptId: receiptId });
  }
  const reference = receiptReference(contentHash);
  const count = input.lines.length;
  if (recipient.email && !inPerson) {
    await ctx.scheduler.runAfter(0, internal.receipts.dispatchEmail, { receiptId });
  }
  if (recipient.userId && recipient.canSignIn && !inPerson) {
    await ctx.db.insert("notifications", {
      tenantId: input.tenantId,
      userId: recipient.userId,
      channel: "in_app",
      severity: "info",
      title: kind === "sale" ? "Sign your sale receipt" : "Sign for your items",
      body:
        kind === "sale"
          ? `Sale receipt ${reference} is waiting for your signature.`
          : `${count} ${count === 1 ? "item is" : "items are"} waiting for your signature on receipt ${reference}.`,
      href: `/receipts/${receiptId}`,
      isRead: false,
      createdAt: now,
    });
  }
  await writeAudit(ctx, {
    tenantId: input.tenantId,
    actorUserId: input.actorUserId,
    action: input.supersedesReceiptId ? "receipt.reissued" : "receipt.requested",
    entityTable: "staffReceipts",
    entityId: receiptId,
    afterJson: JSON.stringify({
      kind,
      status: "pending",
      disposalId: input.disposalId ?? null,
      recipientUserId: recipient.userId ?? null,
      recipientPersonId: recipient.personId ?? null,
      emailedTo: inPerson ? null : recipient.email,
      inPerson,
      lineCount: count,
      lines: input.lines.map(lineKey),
      contentHash,
      supersedesReceiptId: input.supersedesReceiptId ?? null,
    }),
  });
  return { receiptId, contentHash, reference, emailed: Boolean(recipient.email) && !inPerson, inPerson };
}

// --- Sign --------------------------------------------------------------------

/**
 * Completes the handoff for each asset on a signed receipt: the account
 * holder's pending acknowledgment is signed with the same signature, and the
 * assignment is marked acknowledged (also for directory-only people, so
 * linking their account later does not ask again).
 */
export async function completeHandoffs(
  ctx: MutationCtx,
  row: Doc<"staffReceipts">,
  signature: { format: string; payload: string; signerName: string },
  now: number,
  actorUserId: Id<"users"> | undefined,
) {
  const signed: string[] = [];
  for (const line of readLines(row)) {
    if (line.kind !== "asset") continue;
    const assignmentId = line.custodyAssignmentId as Id<"custodyAssignments">;
    const assignment = await ctx.db.get(assignmentId);
    if (!assignment || assignment.tenantId !== row.tenantId) continue;
    const acks = row.recipientUserId
      ? await ctx.db
          .query("acknowledgments")
          .withIndex("by_assignment", (q) => q.eq("custodyAssignmentId", assignmentId))
          .take(5)
      : [];
    for (const ack of acks) {
      if (ack.tenantId !== row.tenantId || ack.userId !== row.recipientUserId || ack.status !== "pending") continue;
      await ctx.db.patch(ack._id, {
        status: "signed",
        signedAt: now,
        signatureFormat: signature.format,
        signaturePayload: signature.payload,
      });
      await writeAudit(ctx, {
        tenantId: row.tenantId,
        ...(actorUserId ? { actorUserId } : {}),
        action: "custody.acknowledgment_signed",
        entityTable: "acknowledgments",
        entityId: ack._id,
        beforeJson: JSON.stringify({ status: "pending", handoffComplete: false }),
        afterJson: JSON.stringify({
          status: "signed",
          signatureFormat: signature.format,
          signerName: signature.signerName,
          signedAt: now,
          handoffComplete: true,
          viaReceiptId: row._id,
        }),
      });
      signed.push(ack._id);
    }
    if (assignment.acknowledgedAt === undefined) {
      await ctx.db.patch(assignmentId, { acknowledgedAt: now });
    }
  }
  return signed;
}

/**
 * True when every item on the receipt is in the scope (#66), by the same rule
 * as creating one: an asset's current location, a stock line's issue location.
 * Items that no longer exist are skipped.
 */
export async function receiptInScope(ctx: Reader, scope: LocationScope, row: Doc<"staffReceipts">) {
  if (scope.all) return true;
  for (const line of readLines(row)) {
    if (line.kind === "asset" || line.kind === "sale") {
      const asset = await ctx.db.get(line.assetId as Id<"assets">);
      if (asset && asset.tenantId === row.tenantId && !inScope(scope, asset.locationId)) return false;
    } else {
      const movement = await ctx.db.get(line.stockMovementId as Id<"stockMovements">);
      if (movement && movement.tenantId === row.tenantId && !inScope(scope, movement.fromLocationId)) return false;
    }
  }
  return true;
}
