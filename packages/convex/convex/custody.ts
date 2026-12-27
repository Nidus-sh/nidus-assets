import { ASSET_CONDITION_LABELS, ASSIGNMENT_ACK_TEXT_VERSION, LIST_CAP, type EmailDeliveryStatus } from "@itam/shared";
import { v, type ObjectType } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { requireAnyPermission, requirePermission } from "./lib/access";
import { assertInScope, denialFor, inScope, requireScoped } from "./lib/locationScope";
import { loadTenets, publicCompanyUrl, signupPolicy } from "./lib/tenets";
import { emailOutbound } from "./lib/notifyMode";
import { sendEmail } from "./lib/email/send";
import { acknowledgmentEmail, checkinEmail } from "./lib/email/templates";
import { writeAudit } from "./lib/audit";
import { companyEmailBrand } from "./lib/email/brand";
import { holderLabel, personForUser, resolveHolder } from "./lib/assignees";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { loadHandoffTemplate } from "./lib/handoffTemplates";
import { readIntunePrimaryUser, samePrincipal } from "./lib/intunePrimaryUser";
import { buildSignature } from "./lib/signatureEvidence";
import { buildLines, insertReceipt, resolveRecipient, usableEmail } from "./lib/receipts";
import { assetCondition, emailDeliveryStatus } from "./validators";

const DIRECTORY_MATCH_CAP = 500;

type Reader = QueryCtx | MutationCtx;

export const myAssignments = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireAnyPermission(ctx, ["assets.read", "acknowledgments.respond"]);
    const rows = await ctx.db
      .query("custodyAssignments")
      .withIndex("by_company_and_assignee", (q) =>
        q.eq("tenantId", access.company._id).eq("assigneeId", access.user._id),
      )
      .take(LIST_CAP);
    const assignments = [];
    for (const row of rows) {
      if (row.status !== "active") {
        continue;
      }
      const asset = await ctx.db.get(row.assetId);
      if (!asset || asset.tenantId !== access.company._id) {
        continue;
      }
      const ack = await latestAck(ctx, access.company._id, row._id);
      assignments.push({
        assignmentId: row._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        condition: asset.condition,
        acknowledgmentId: ack?.status === "pending" ? ack._id : null,
        acknowledgmentStatus: ack?.status ?? null,
        handoffComplete: row.acknowledgedAt !== undefined,
        assignedAt: row.assignedAt,
      });
    }
    return { assignments };
  },
});

export const pendingAcknowledgments = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "acknowledgments.respond");
    const rows = await ctx.db
      .query("acknowledgments")
      .withIndex("by_company_user_status", (q) =>
        q.eq("tenantId", access.company._id).eq("userId", access.user._id).eq("status", "pending"),
      )
      .take(LIST_CAP);
    const acknowledgments = [];
    for (const row of rows) {
      const assignment = await ctx.db.get(row.custodyAssignmentId);
      if (!assignment || assignment.tenantId !== access.company._id || assignment.status !== "active") {
        continue;
      }
      const asset = await ctx.db.get(assignment.assetId);
      if (!asset || asset.tenantId !== access.company._id) {
        continue;
      }
      acknowledgments.push({
        acknowledgmentId: row._id,
        assignmentId: assignment._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        requestedAt: row.requestedAt,
        textVersion: row.acknowledgmentTextVersion ?? ASSIGNMENT_ACK_TEXT_VERSION,
        emailDelivery: row.emailDelivery ?? null,
      });
    }
    return { acknowledgments };
  },
});

export const assignmentsForAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    if (!inScope(access.scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const rows = await ctx.db
      .query("custodyAssignments")
      .withIndex("by_company_asset_status", (q) =>
        q.eq("tenantId", access.company._id).eq("assetId", asset._id),
      )
      .take(LIST_CAP + 1);
    const capped = rows.length > LIST_CAP;
    const ordered = rows.slice(0, LIST_CAP).sort((left, right) => right.assignedAt - left.assignedAt);
    const assignments = [];
    for (const row of ordered) {
      assignments.push(await presentAssignment(ctx, access.company._id, row));
    }
    return { assignments, capped };
  },
});

/** Suggestion only. Matching a directory person does not write an assignment. */
export const intuneSuggestion = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    if (!inScope(access.scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const suggestion = await findIntuneSuggestion(ctx, access.company._id, asset._id);
    if (!suggestion) {
      return { suggestion: null };
    }
    return {
      suggestion: {
        userPrincipalName: suggestion.userPrincipalName,
        userId: suggestion.user?._id ?? null,
        /** Set when the primary user is a directory person with no Nidus account. */
        personId: suggestion.user ? null : (suggestion.person?._id ?? null),
        displayName: suggestion.user?.displayName ?? suggestion.person?.displayName ?? null,
        sourceAbsent: suggestion.sourceAbsent,
        matched: suggestion.user !== null || suggestion.person !== null,
      },
    };
  },
});

const assignArgs = {
  assetId: v.id("assets"),
  /** An account holder. Pass this or `assigneePersonId`. */
  assigneeId: v.optional(v.id("users")),
  /** A directory person, with or without a Nidus account (#65). */
  assigneePersonId: v.optional(v.id("directoryPeople")),
  notes: v.optional(v.string()),
  acceptIntuneSuggestion: v.optional(v.boolean()),
  /**
   * Also ask the assignee to sign a staff receipt for it (#74). The link is
   * emailed, so directory people without a Nidus sign-in can sign too.
   */
  requestReceipt: v.optional(v.boolean()),
  /**
   * Make that receipt to be signed now on this device instead (no signing
   * email; the signed copy is emailed after). Implies `requestReceipt`.
   */
  signReceiptInPerson: v.optional(v.boolean()),
};

export const assign = mutation({
  args: assignArgs,
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.assign");
    const inPersonReceipt = args.signReceiptInPerson === true;
    return await assignAsset(ctx, access, args, {
      inCart: false,
      requestReceipt: args.requestReceipt === true || inPersonReceipt,
      inPersonReceipt,
    });
  },
});

/**
 * Assigns an asset to a location instead of a person: a conference-room
 * display, a front-desk printer, a kiosk. The asset becomes Assigned, held by
 * that location, and is moved there when it is elsewhere. Nobody signs, so no
 * acknowledgment or receipt is made. Return to stock ends it as usual.
 */
export const assignToLocation = mutation({
  args: {
    assetId: v.id("assets"),
    locationId: v.id("locations"),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.assign");
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), access.company._id, "Asset was not found.");
    assertInScope(
      access.scope,
      asset.locationId,
      denialFor(access, "custody.assigned"),
      "That asset is in a location outside the ones you can work in.",
    );
    if (asset.isArchived) {
      throw itamError("BAD_REQUEST", "Archived assets cannot be assigned.");
    }
    const location = await requireCompanyDoc(
      await ctx.db.get(args.locationId),
      access.company._id,
      "Location was not found.",
    );
    if (location.isArchived) {
      throw itamError("BAD_REQUEST", "That location is archived.");
    }
    assertInScope(access.scope, location._id, denialFor(access, "custody.assigned"), "Choose a location you can work in.");
    const active = await ctx.db
      .query("custodyAssignments")
      .withIndex("by_company_asset_status", (q) =>
        q.eq("tenantId", access.company._id).eq("assetId", asset._id).eq("status", "active"),
      )
      .take(1);
    if (active.length > 0 || asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
      throw itamError("BAD_REQUEST", "Return the asset before assigning it again.");
    }
    if (asset.scheduledCheckoutId) {
      throw itamError("BAD_REQUEST", "This asset is held for a scheduled checkout. Cancel or hand over that checkout first.");
    }
    const now = Date.now();
    const notes = args.notes?.trim().slice(0, 400);
    const assignmentId = await ctx.db.insert("custodyAssignments", {
      tenantId: access.company._id,
      assetId: asset._id,
      assigneeLocationId: location._id,
      assignedByUserId: access.user._id,
      status: "active",
      assignedAt: now,
      suggestedFromIntune: false,
      // Nobody can sign for a place, so the handoff is complete at once.
      acknowledgedAt: now,
      locationId: location._id,
      ...(notes ? { notes } : {}),
    });
    await ctx.db.patch(asset._id, {
      assigneeLocationId: location._id,
      locationId: location._id,
      status: "assigned",
      updatedAt: now,
    });
    if (asset.locationId !== location._id) {
      await ctx.db.insert("assetTransfers", {
        tenantId: access.company._id,
        assetId: asset._id,
        toLocationId: location._id,
        actorUserId: access.user._id,
        createdAt: now,
        ...(asset.locationId ? { fromLocationId: asset.locationId } : {}),
        note: "Assigned to this location",
      });
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "custody.assigned",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ status: asset.status, assigneeId: null, locationId: asset.locationId ?? null }),
      afterJson: JSON.stringify({
        status: "assigned",
        assigneeId: null,
        assigneeLocationId: location._id,
        assigneeKind: "location",
        locationId: location._id,
        assignmentId,
        handoffComplete: true,
      }),
    });
    return { assignmentId, locationName: location.name };
  },
});

type AssignAccess = Awaited<ReturnType<typeof requireScoped>>;

/**
 * Assigns one asset to a person. `inCart` (checkout, #cart): the asset goes on one checkout
 * receipt that the caller requests afterwards, so no per-asset receipt, inbox item or
 * acknowledgment email is sent here. The acknowledgment row is kept, and signing the receipt completes it.
 */
export async function assignAsset(
  ctx: MutationCtx,
  access: AssignAccess,
  args: ObjectType<typeof assignArgs>,
  options: { inCart: boolean; requestReceipt: boolean; inPersonReceipt?: boolean },
) {
  const asset = await requireCompanyDoc(
    await ctx.db.get(args.assetId),
    access.company._id,
    "Asset was not found.",
  );
  assertInScope(
    access.scope,
    asset.locationId,
    denialFor(access, "custody.assigned"),
    "That asset is in a location outside the ones you can work in.",
  );
  if (asset.isArchived) {
    throw itamError("BAD_REQUEST", "Archived assets cannot be assigned.");
  }
  const active = await ctx.db
    .query("custodyAssignments")
    .withIndex("by_company_asset_status", (q) =>
      q.eq("tenantId", access.company._id).eq("assetId", asset._id).eq("status", "active"),
    )
    .take(1);
  if (active.length > 0 || asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
    throw itamError("BAD_REQUEST", "Return the asset before assigning it again.");
  }
  if (asset.scheduledCheckoutId) {
    throw itamError("BAD_REQUEST", "This asset is held for a scheduled checkout. Cancel or hand over that checkout first.");
  }
  // Never creates an account: a directory-only person is stored by their directory id.
  const holder = await resolveHolder(ctx, access.company._id, {
    userId: args.assigneeId,
    personId: args.assigneePersonId,
  });
  const assignee = holder.userId ? await ctx.db.get(holder.userId) : null;
  const receiptRecipient = options.requestReceipt
    ? await resolveRecipient(
        ctx,
        access.company._id,
        holder.userId ? { userId: holder.userId } : { personId: holder.personId },
      )
    : null;
  const sendReceipt = async (assignmentId: Id<"custodyAssignments">) =>
    receiptRecipient
      ? await insertReceipt(ctx, {
          tenantId: access.company._id,
          actorUserId: access.user._id,
          recipient: receiptRecipient,
          lines: await buildLines(
            ctx,
            access.company._id,
            receiptRecipient,
            { assignmentIds: [assignmentId], stockMovementIds: [] },
            access,
          ),
          inPerson: options.inPersonReceipt === true,
        })
      : null;
  const suggestion = await findIntuneSuggestion(ctx, access.company._id, asset._id);
  let suggestedFromIntune = false;
  if (args.acceptIntuneSuggestion) {
    const matches = assignee
      ? suggestion?.user?._id === assignee._id
      : Boolean(holder.personId && suggestion?.person?._id === holder.personId);
    if (!matches) {
      throw itamError(
        "BAD_REQUEST",
        "Intune did not suggest that person. Confirm the primary user, or assign someone else without the Intune flag.",
      );
    }
    suggestedFromIntune = true;
  }
  const now = Date.now();
  const tenets = await loadTenets(ctx, access.company._id);
  const acknowledgmentRequired = tenets.custody.acknowledgmentRequired;
  const assignmentId = await ctx.db.insert("custodyAssignments", {
    tenantId: access.company._id,
    assetId: asset._id,
    ...(holder.userId ? { assigneeId: holder.userId } : {}),
    ...(holder.personId ? { assigneePersonId: holder.personId } : {}),
    assignedByUserId: access.user._id,
    status: "active",
    assignedAt: now,
    suggestedFromIntune,
    ...(acknowledgmentRequired ? {} : { acknowledgedAt: now }),
    ...(asset.locationId ? { locationId: asset.locationId } : {}),
    ...(args.notes?.trim() ? { notes: args.notes.trim().slice(0, 400) } : {}),
  });
  await ctx.db.patch(asset._id, {
    assigneeId: holder.userId,
    assigneePersonId: holder.personId,
    status: "assigned",
    updatedAt: now,
  });
  if (!assignee) {
    // Directory-only: nobody can sign in to acknowledge, so no request or
    // inbox item. When they first sign in, linking opens the request. A
    // requested receipt is emailed and can be signed without a sign-in.
    const directoryReceipt = await sendReceipt(assignmentId);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "custody.assigned",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ status: asset.status, assigneeId: null }),
      afterJson: JSON.stringify({
        status: "assigned",
        assigneeId: null,
        assigneePersonId: holder.personId,
        assigneeKind: "directory",
        assignmentId,
        acknowledgmentId: null,
        suggestedFromIntune,
        handoffComplete: !acknowledgmentRequired,
        receiptId: directoryReceipt?.receiptId ?? null,
      }),
    });
    return {
      assignmentId,
      acknowledgmentId: null,
      handoffComplete: !acknowledgmentRequired,
      emailDelivery: null,
      assigneeKind: "directory" as const,
      receiptId: directoryReceipt?.receiptId ?? null,
    };
  }
  const emailDelivery: EmailDeliveryStatus = assignee.email?.includes("@") ? "queued" : "no_address";
  const acknowledgmentId = await ctx.db.insert("acknowledgments", {
    tenantId: access.company._id,
    custodyAssignmentId: assignmentId,
    userId: assignee._id,
    status: acknowledgmentRequired ? "pending" : "signed",
    requestedAt: now,
    ...(acknowledgmentRequired ? {} : { signedAt: now }),
    acknowledgmentTextVersion: ASSIGNMENT_ACK_TEXT_VERSION,
    emailDelivery: acknowledgmentRequired ? (options.inCart ? "skipped" : emailDelivery) : "not_configured",
  });
  const storedDelivery = acknowledgmentRequired ? (options.inCart ? "skipped" : emailDelivery) : ("not_configured" as const);
  // A receipt brings its own inbox item, and signing it completes this acknowledgment too.
  const receipt = await sendReceipt(assignmentId);
  if (!receipt && !options.inCart) {
    await ctx.db.insert("notifications", {
      tenantId: access.company._id,
      userId: assignee._id,
      channel: "in_app",
      severity: "info",
      title: acknowledgmentRequired ? "Confirm this assignment" : "Assignment recorded",
      body: acknowledgmentRequired
        ? `${asset.assetTag} ${asset.name} is waiting for your acknowledgment.`
        : `${asset.assetTag} ${asset.name} was assigned without a signature because acknowledgment is not required.`,
      href: `/asset/${asset._id}`,
      isRead: false,
      createdAt: now,
    });
  }
  if (acknowledgmentRequired && emailDelivery === "queued" && !options.inCart) {
    await ctx.scheduler.runAfter(0, internal.custody.dispatchAcknowledgmentEmail, { acknowledgmentId });
  }
  await writeAudit(ctx, {
    tenantId: access.company._id,
    actorUserId: access.user._id,
    action: "custody.assigned",
    entityTable: "assets",
    entityId: asset._id,
    beforeJson: JSON.stringify({ status: asset.status, assigneeId: null }),
    afterJson: JSON.stringify({
      status: "assigned",
      assigneeId: assignee._id,
      assigneePersonId: holder.personId ?? null,
      assigneeKind: "account",
      assignmentId,
      acknowledgmentId,
      suggestedFromIntune,
      handoffComplete: !acknowledgmentRequired,
      emailDelivery: storedDelivery,
      receiptId: receipt?.receiptId ?? null,
    }),
  });
  return {
    assignmentId,
    acknowledgmentId,
    handoffComplete: !acknowledgmentRequired,
    emailDelivery: storedDelivery,
    assigneeKind: "account" as const,
    receiptId: receipt?.receiptId ?? null,
  };
}

const returnArgs = {
  assetId: v.id("assets"),
  returnCondition: v.optional(assetCondition),
  locationId: v.optional(v.id("locations")),
  notes: v.optional(v.string()),
  /** Optionally email the person a check-in confirmation using the company's check-in template (#155). */
  sendEmail: v.optional(v.boolean()),
};

export const returnToStock = mutation({
  args: returnArgs,
  returns: v.object({
    assignmentId: v.id("custodyAssignments"),
    checkinEmailQueued: v.optional(v.boolean()),
  }),
  handler: (ctx, args) => checkInAsset(ctx, args),
});

export async function checkInAsset(ctx: MutationCtx, args: ObjectType<typeof returnArgs>, expected?: Id<"custodyAssignments">) {
  const access = await requireScoped(ctx, "assets.assign");
  const asset = await requireCompanyDoc(
    await ctx.db.get(args.assetId),
    access.company._id,
    "Asset was not found.",
  );
  assertInScope(
    access.scope,
    asset.locationId,
    denialFor(access, "custody.returned"),
    "That asset is in a location outside the ones you can work in.",
  );
  const active = await ctx.db
    .query("custodyAssignments")
    .withIndex("by_company_asset_status", (q) =>
      q.eq("tenantId", access.company._id).eq("assetId", asset._id).eq("status", "active"),
    )
    .take(2);
  const assignment = active[0];
  if (!assignment) {
    throw itamError("BAD_REQUEST", "This asset has no active assignment.");
  }
  if (expected && (assignment._id !== expected || active.length !== 1)) {
    throw itamError("CONFLICT", "The assignment changed. Reload the checklist.");
  }
  let locationId = asset.locationId;
  if (args.locationId) {
    const location = await requireCompanyDoc(
      await ctx.db.get(args.locationId),
      access.company._id,
      "Location was not found.",
    );
    if (location.isArchived) {
      throw itamError("BAD_REQUEST", "That location is archived.");
    }
    assertInScope(access.scope, location._id, denialFor(access, "custody.returned"), "Choose a location you can work in.");
    locationId = location._id;
  }
  const now = Date.now();
  await ctx.db.patch(assignment._id, {
    status: "returned",
    returnedAt: now,
    ...(args.returnCondition ? { returnCondition: args.returnCondition } : {}),
    ...(args.notes?.trim() ? { notes: args.notes.trim().slice(0, 400) } : {}),
    ...(locationId ? { locationId } : {}),
  });
  await expirePending(ctx, access.company._id, assignment._id);
  await ctx.db.patch(asset._id, {
    assigneeId: undefined,
    assigneePersonId: undefined,
    assigneeLocationId: undefined,
    status: "in_stock",
    updatedAt: now,
    ...(args.returnCondition ? { condition: args.returnCondition } : {}),
    ...(locationId ? { locationId } : {}),
  });
  if (args.locationId && args.locationId !== asset.locationId) {
    await ctx.db.insert("assetTransfers", {
      tenantId: access.company._id,
      assetId: asset._id,
      toLocationId: args.locationId,
      actorUserId: access.user._id,
      createdAt: now,
      ...(asset.locationId ? { fromLocationId: asset.locationId } : {}),
      note: "Returned with the asset",
    });
  }
  let checkinEmailQueued: boolean | undefined;
  if (args.sendEmail === true && !assignment.assigneeLocationId) {
    let recipientName: string | null = null;
    let recipientEmail: string | null = null;
    if (assignment.assigneeId) {
      const holderUser = await ctx.db.get(assignment.assigneeId);
      if (holderUser && holderUser.tenantId === access.company._id) {
        const linkedPerson = await personForUser(ctx, access.company._id, holderUser._id);
        recipientName = holderUser.displayName;
        recipientEmail = usableEmail(
          holderUser.email,
          holderUser.userPrincipalName,
          linkedPerson?.mail,
          linkedPerson?.userPrincipalName,
        );
      }
    }
    if (!recipientEmail && assignment.assigneePersonId) {
      const holderPerson = await ctx.db.get(assignment.assigneePersonId);
      if (holderPerson && holderPerson.tenantId === access.company._id) {
        recipientName = recipientName ?? holderPerson.displayName;
        recipientEmail = usableEmail(holderPerson.mail, holderPerson.userPrincipalName);
      }
    }
    if (recipientEmail && recipientName) {
      checkinEmailQueued = true;
      await ctx.scheduler.runAfter(0, internal.custody.dispatchCheckinEmail, {
        tenantId: access.company._id,
        assignmentId: assignment._id,
        recipientName,
        recipientEmail,
        assetTag: asset.assetTag,
        assetName: asset.name,
        returnedAt: now,
        issuedByName: access.user.displayName,
        ...(args.returnCondition ? { conditionLabel: ASSET_CONDITION_LABELS[args.returnCondition] } : {}),
        ...(args.notes?.trim() ? { note: args.notes.trim().slice(0, 400) } : {}),
      });
    } else {
      checkinEmailQueued = false;
    }
  }
  await writeAudit(ctx, {
    tenantId: access.company._id,
    actorUserId: access.user._id,
    action: "custody.returned",
    entityTable: "assets",
    entityId: asset._id,
    beforeJson: JSON.stringify({
      status: asset.status,
      assigneeId: asset.assigneeId ?? null,
      assigneePersonId: asset.assigneePersonId ?? null,
      assigneeLocationId: asset.assigneeLocationId ?? null,
      isArchived: asset.isArchived,
    }),
    afterJson: JSON.stringify({
      status: "in_stock",
      assigneeId: null,
      assignmentId: assignment._id,
      isArchived: asset.isArchived,
      preserved: true,
      ...(checkinEmailQueued !== undefined ? { checkinEmailQueued } : {}),
    }),
  });
  return {
    assignmentId: assignment._id,
    ...(checkinEmailQueued !== undefined ? { checkinEmailQueued } : {}),
  };
}

export const signAcknowledgment = mutation({
  args: {
    acknowledgmentId: v.id("acknowledgments"),
    signerName: v.string(),
    strokesJson: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "acknowledgments.respond");
    const ack = await ownPendingAck(ctx, access.company._id, access.user._id, args.acknowledgmentId);
    const now = Date.now();
    const signature = buildSignature(args.signerName, args.strokesJson, now);
    await ctx.db.patch(ack._id, {
      status: "signed",
      signedAt: now,
      signatureFormat: signature.format,
      signaturePayload: signature.payload,
    });
    await ctx.db.patch(ack.custodyAssignmentId, { acknowledgedAt: now });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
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
      }),
    });
    return { acknowledgmentId: ack._id, handoffComplete: true as const, signedAt: now };
  },
});

export const declineAcknowledgment = mutation({
  args: { acknowledgmentId: v.id("acknowledgments") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "acknowledgments.respond");
    const ack = await ownPendingAck(ctx, access.company._id, access.user._id, args.acknowledgmentId);
    const now = Date.now();
    await ctx.db.patch(ack._id, { status: "declined", signedAt: now });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "custody.acknowledgment_declined",
      entityTable: "acknowledgments",
      entityId: ack._id,
      afterJson: JSON.stringify({ handoffComplete: false }),
    });
    return { acknowledgmentId: ack._id, handoffComplete: false as const };
  },
});

export const emailTarget = internalQuery({
  args: { acknowledgmentId: v.id("acknowledgments") },
  handler: async (ctx, args) => {
    const ack = await ctx.db.get(args.acknowledgmentId);
    if (!ack || ack.emailDelivery !== "queued" || ack.status !== "pending") {
      return null;
    }
    const user = await ctx.db.get(ack.userId);
    const assignment = await ctx.db.get(ack.custodyAssignmentId);
    if (!user || !assignment || user.tenantId !== ack.tenantId || assignment.tenantId !== ack.tenantId) {
      return null;
    }
    const asset = await ctx.db.get(assignment.assetId);
    const company = await ctx.db.get(ack.tenantId);
    if (!asset || asset.tenantId !== ack.tenantId || !company || !user.email) {
      return null;
    }
    const policy = await signupPolicy(ctx);
    const assignedBy = await ctx.db.get(assignment.assignedByUserId);
    const template = (await loadHandoffTemplate(ctx, ack.tenantId, "checkout_email")).fields;
    return {
      email: user.email,
      personName: user.displayName,
      assetTag: asset.assetTag,
      assetName: asset.name,
      assignedAt: assignment.assignedAt,
      issuedByName: assignedBy && assignedBy.tenantId === ack.tenantId ? assignedBy.displayName : null,
      note: assignment.notes ?? null,
      timeZone: company.timeZone ?? null,
      template,
      brand: await companyEmailBrand(ctx, company),
      signInUrl: publicCompanyUrl(company.slug, policy.apexDomain),
    };
  },
});

export const recordEmailDelivery = internalMutation({
  args: {
    acknowledgmentId: v.id("acknowledgments"),
    emailDelivery: emailDeliveryStatus,
    emailMessageId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const ack = await ctx.db.get(args.acknowledgmentId);
    if (!ack || ack.emailDelivery !== "queued") {
      return { updated: false as const };
    }
    if (args.emailDelivery === "queued" || args.emailDelivery === "no_address") {
      return { updated: false as const };
    }
    if (args.emailDelivery === "sent") {
      const emailMessageId = args.emailMessageId?.trim() ?? "";
      if (!emailMessageId) {
        throw itamError("BAD_REQUEST", "A sent acknowledgment email needs the provider message id.");
      }
      await ctx.db.patch(ack._id, { emailDelivery: "sent", emailMessageId });
      return { updated: true as const };
    }
    await ctx.db.patch(ack._id, { emailDelivery: args.emailDelivery });
    return { updated: true as const };
  },
});

/**
 * Sends only when ITAM_EMAIL_API_KEY and ITAM_EMAIL_FROM are set.
 * Missing credentials stay `not_configured` and never write emailMessageId.
 */
export const dispatchAcknowledgmentEmail = internalAction({
  args: { acknowledgmentId: v.id("acknowledgments") },
  handler: async (ctx, args) => {
    const record = (emailDelivery: "not_configured" | "skipped" | "failed" | "sent", emailMessageId?: string) =>
      ctx.runMutation(internal.custody.recordEmailDelivery, {
        acknowledgmentId: args.acknowledgmentId,
        emailDelivery,
        ...(emailMessageId ? { emailMessageId } : {}),
      });
    if (!emailOutbound().configured) {
      await record("not_configured");
      return { sent: false as const, reason: "not_configured" as const };
    }
    const target = await ctx.runQuery(internal.custody.emailTarget, {
      acknowledgmentId: args.acknowledgmentId,
    });
    if (!target) {
      await record("skipped");
      return { sent: false as const, reason: "skipped" as const };
    }
    const rendered = acknowledgmentEmail(target.brand, {
      assetTag: target.assetTag,
      assetName: target.assetName,
      signInUrl: target.signInUrl,
      personName: target.personName,
      assignedAt: target.assignedAt,
      issuedByName: target.issuedByName,
      note: target.note,
      timeZone: target.timeZone,
      template: target.template,
    });
    const result = await sendEmail({
      to: target.email,
      ...rendered,
      category: "custody_acknowledgment",
      idempotencyKey: `ack:${args.acknowledgmentId}`,
    });
    if (result.status === "sent") {
      await record("sent", result.id);
      return { sent: true as const, reason: "sent" as const };
    }
    if (result.status === "skipped") {
      await record(result.reason === "not_configured" ? "not_configured" : "skipped");
      return { sent: false as const, reason: "skipped" as const };
    }
    await record("failed");
    return { sent: false as const, reason: "failed" as const };
  },
});

export const checkinEmailContext = internalQuery({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active") return null;
    const template = (await loadHandoffTemplate(ctx, company._id, "checkin_email")).fields;
    return {
      brand: await companyEmailBrand(ctx, company),
      timeZone: company.timeZone ?? null,
      template,
    };
  },
});

/** Sends a check-in confirmation email after an asset is returned to stock (#155). */
export const dispatchCheckinEmail = internalAction({
  args: {
    tenantId: v.id("tenants"),
    assignmentId: v.id("custodyAssignments"),
    recipientName: v.string(),
    recipientEmail: v.string(),
    assetTag: v.string(),
    assetName: v.string(),
    returnedAt: v.number(),
    issuedByName: v.string(),
    conditionLabel: v.optional(v.string()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const context = await ctx.runQuery(internal.custody.checkinEmailContext, { tenantId: args.tenantId });
    if (!context) return { status: "skipped" as const };
    const rendered = checkinEmail(context.brand, {
      personName: args.recipientName,
      issuedByName: args.issuedByName,
      returnedAt: args.returnedAt,
      items: [{ assetTag: args.assetTag, name: args.assetName, returnedAt: args.returnedAt }],
      condition: args.conditionLabel ?? null,
      note: args.note ?? null,
      timeZone: context.timeZone,
      template: context.template,
    });
    const result = await sendEmail({
      to: args.recipientEmail,
      ...rendered,
      category: "custody_checkin",
      idempotencyKey: `checkin:${args.assignmentId}:${args.returnedAt}`,
    });
    await ctx.runMutation(internal.emails.logEmail, {
      category: "custody_checkin",
      to: args.recipientEmail,
      tenantId: args.tenantId,
      result,
    });
    return { status: result.status };
  },
});

async function presentAssignment(ctx: Reader, tenantId: Id<"tenants">, row: Doc<"custodyAssignments">) {
  const assignee = await holderLabel(ctx, tenantId, row.assigneeId, row.assigneePersonId, row.assigneeLocationId);
  const ack = await latestAck(ctx, tenantId, row._id);
  return {
    id: row._id,
    status: row.status,
    assigneeId: row.assigneeId ?? null,
    assigneePersonId: row.assigneePersonId ?? null,
    assigneeLocationId: row.assigneeLocationId ?? null,
    /**
     * "directory": a directory person with no Nidus login, so no acknowledgment can be collected yet.
     * "location": assigned to a place; nobody signs.
     */
    assigneeKind: assignee?.kind ?? null,
    assigneeName: assignee?.name ?? "Unknown",
    assignedAt: row.assignedAt,
    returnedAt: row.returnedAt ?? null,
    returnCondition: row.returnCondition ?? null,
    suggestedFromIntune: row.suggestedFromIntune,
    notes: row.notes ?? null,
    acknowledgmentId: ack?._id ?? null,
    acknowledgmentStatus: ack?.status ?? null,
    acknowledgedAt: row.acknowledgedAt ?? null,
    handoffComplete: row.acknowledgedAt !== undefined,
    returnRequestedAt: row.returnRequestedAt ?? null,
    emailDelivery: ack?.emailDelivery ?? null,
    signedAt: ack?.signedAt ?? null,
    signerName: signerNameFrom(ack?.signaturePayload),
    signatureFormat: ack?.signatureFormat ?? null,
  };
}

function signerNameFrom(payload: string | undefined) {
  if (!payload) {
    return null;
  }
  try {
    const parsed = JSON.parse(payload) as { signerName?: unknown };
    return typeof parsed.signerName === "string" ? parsed.signerName : null;
  } catch {
    return null;
  }
}

async function latestAck(ctx: Reader, tenantId: Id<"tenants">, assignmentId: Id<"custodyAssignments">) {
  const rows = await ctx.db
    .query("acknowledgments")
    .withIndex("by_assignment", (q) => q.eq("custodyAssignmentId", assignmentId))
    .take(5);
  return rows.find((row) => row.tenantId === tenantId) ?? null;
}

async function ownPendingAck(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  userId: Id<"users">,
  acknowledgmentId: Id<"acknowledgments">,
) {
  const ack = await requireCompanyDoc(
    await ctx.db.get(acknowledgmentId),
    tenantId,
    "Acknowledgment was not found.",
  );
  if (ack.userId !== userId) {
    throw itamError("NOT_FOUND", "Acknowledgment was not found.");
  }
  if (ack.status !== "pending") {
    throw itamError("BAD_REQUEST", "That acknowledgment is no longer pending.");
  }
  const assignment = await ctx.db.get(ack.custodyAssignmentId);
  if (!assignment || assignment.tenantId !== tenantId || assignment.status !== "active") {
    throw itamError("BAD_REQUEST", "That assignment is no longer active.");
  }
  return ack;
}

async function expirePending(ctx: MutationCtx, tenantId: Id<"tenants">, assignmentId: Id<"custodyAssignments">) {
  const rows = await ctx.db
    .query("acknowledgments")
    .withIndex("by_assignment", (q) => q.eq("custodyAssignmentId", assignmentId))
    .take(5);
  for (const row of rows) {
    if (row.tenantId === tenantId && row.status === "pending") {
      await ctx.db.patch(row._id, { status: "expired" });
    }
  }
}

async function findIntuneSuggestion(ctx: Reader, tenantId: Id<"tenants">, assetId: Id<"assets">) {
  const records = await ctx.db
    .query("assetSourceRecords")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .take(20);
  const intune = records
    .filter((record) => record.tenantId === tenantId && record.source === "intune")
    .sort((left, right) => right.lastSeenAt - left.lastSeenAt);
  for (const record of intune) {
    const userPrincipalName = readIntunePrimaryUser(record.payloadJson);
    if (!userPrincipalName) {
      continue;
    }
    const people = await ctx.db
      .query("users")
      .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
      .take(DIRECTORY_MATCH_CAP);
    const user =
      people.find(
        (person) =>
          !person.isArchived &&
          (samePrincipal(person.userPrincipalName, userPrincipalName) ||
            samePrincipal(person.email, userPrincipalName)),
      ) ?? null;
    // No account: the primary user may still be a synced directory person (#65).
    const person = user ? null : await directoryPersonByPrincipal(ctx, tenantId, userPrincipalName);
    return {
      userPrincipalName,
      user,
      person,
      sourceAbsent: record.absentSince !== undefined,
    };
  }
  return null;
}

async function directoryPersonByPrincipal(ctx: Reader, tenantId: Id<"tenants">, principal: string) {
  const trimmed = principal.trim();
  for (const candidate of new Set([trimmed, trimmed.toLowerCase()])) {
    const byUpn = await ctx.db
      .query("directoryPeople")
      .withIndex("by_tenant_and_upn", (q) => q.eq("tenantId", tenantId).eq("userPrincipalName", candidate))
      .take(2);
    const byMail = await ctx.db
      .query("directoryPeople")
      .withIndex("by_tenant_and_mail", (q) => q.eq("tenantId", tenantId).eq("mail", candidate))
      .take(2);
    const match = [...byUpn, ...byMail].find((row) => !row.excluded && row.status === "active");
    if (match) return match;
  }
  return null;
}

/**
 * Default tenet: Intune primary user is a suggestion and this writes nothing.
 * When the tenet is off, an unassigned linked asset is assigned to the matched person.
 */
export async function applyIntuneSuggestionsIfEnabled(ctx: MutationCtx, tenantId: Id<"tenants">) {
  const tenets = await loadTenets(ctx, tenantId);
  if (tenets.custody.intunePrimaryUserSuggestionOnly) {
    return { assigned: 0 };
  }
  const records = await ctx.db
    .query("assetSourceRecords")
    .withIndex("by_company_source_external", (q) => q.eq("tenantId", tenantId).eq("source", "intune"))
    .take(30);
  let assigned = 0;
  for (const record of records) {
    if (!record.assetId || record.tenantId !== tenantId) {
      continue;
    }
    const asset = await ctx.db.get(record.assetId);
    if (
      !asset ||
      asset.tenantId !== tenantId ||
      asset.isArchived ||
      asset.assigneeId ||
      asset.assigneePersonId ||
      asset.assigneeLocationId ||
      asset.scheduledCheckoutId
    ) {
      continue;
    }
    const suggestion = await findIntuneSuggestion(ctx, tenantId, asset._id);
    if (!suggestion?.user || suggestion.user.lifecycle !== "active") {
      continue;
    }
    const now = Date.now();
    const acknowledgmentRequired = tenets.custody.acknowledgmentRequired;
    const assignmentId = await ctx.db.insert("custodyAssignments", {
      tenantId,
      assetId: asset._id,
      assigneeId: suggestion.user._id,
      assignedByUserId: suggestion.user._id,
      status: "active",
      assignedAt: now,
      suggestedFromIntune: true,
      notes: "Applied from the Intune primary user because suggestion-only is off.",
      ...(acknowledgmentRequired ? {} : { acknowledgedAt: now }),
      ...(asset.locationId ? { locationId: asset.locationId } : {}),
    });
    await ctx.db.insert("acknowledgments", {
      tenantId,
      custodyAssignmentId: assignmentId,
      userId: suggestion.user._id,
      status: acknowledgmentRequired ? "pending" : "signed",
      requestedAt: now,
      ...(acknowledgmentRequired ? {} : { signedAt: now }),
      acknowledgmentTextVersion: ASSIGNMENT_ACK_TEXT_VERSION,
      emailDelivery: "not_configured",
    });
    await ctx.db.patch(asset._id, { assigneeId: suggestion.user._id, status: "assigned", updatedAt: now });
    await writeAudit(ctx, {
      tenantId,
      action: "custody.intune_auto_assigned",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({ assigneeId: suggestion.user._id, suggestedFromIntune: true }),
    });
    assigned += 1;
  }
  return { assigned };
}
