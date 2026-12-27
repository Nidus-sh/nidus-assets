import { ASSIGNMENT_ACK_TEXT_VERSION } from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { writeAudit } from "./audit";
import { itamError } from "./errors";

type Reader = QueryCtx | MutationCtx;

/**
 * Who holds an asset or received stock (#65). An account holder has a
 * `users` row (they can sign in); a directory-only person exists only as a
 * synced `directoryPeople` row. Both ids are kept when a person has both.
 * Resolving a holder never creates a user or a Better Auth account.
 */
export type HolderKind = "account" | "directory";

/** How a holder is shown: a person, or a location an asset was assigned to. */
export type HolderLabelKind = HolderKind | "location";

export type ResolvedHolder = {
  userId: Id<"users"> | undefined;
  personId: Id<"directoryPeople"> | undefined;
  displayName: string;
  email: string | null;
  kind: HolderKind;
};

export async function resolveHolder(
  ctx: Reader,
  tenantId: Id<"tenants">,
  input: { userId?: Id<"users">; personId?: Id<"directoryPeople"> },
): Promise<ResolvedHolder> {
  if (Boolean(input.userId) === Boolean(input.personId)) {
    throw itamError("BAD_REQUEST", "Choose one person.");
  }
  if (input.userId) {
    const user = await ctx.db.get(input.userId);
    if (!user || user.tenantId !== tenantId) {
      throw itamError("NOT_FOUND", "That person is not in this company.");
    }
    requireActiveAccount(user);
    const person = await personForUser(ctx, tenantId, user._id);
    return accountHolder(user, person);
  }
  const person = await ctx.db.get(input.personId!);
  if (!person || person.tenantId !== tenantId || person.excluded) {
    throw itamError("NOT_FOUND", "That person is not in this company.");
  }
  if (person.status !== "active") {
    throw itamError("BAD_REQUEST", "That person is disabled or has left the directory.");
  }
  if (person.userId) {
    const user = await ctx.db.get(person.userId);
    // An archived account no longer signs in, so the person counts as directory-only.
    if (user && user.tenantId === tenantId && !user.isArchived) {
      requireActiveAccount(user);
      return accountHolder(user, person);
    }
  }
  return {
    userId: undefined,
    personId: person._id,
    displayName: person.displayName,
    email: person.mail ?? person.userPrincipalName ?? null,
    kind: "directory",
  };
}

function requireActiveAccount(user: Doc<"users">) {
  if (user.isArchived || !user.accountEnabled || user.lifecycle !== "active") {
    throw itamError("BAD_REQUEST", "That person cannot take custody.");
  }
}

function accountHolder(user: Doc<"users">, person: Doc<"directoryPeople"> | null): ResolvedHolder {
  return {
    userId: user._id,
    personId: person?._id,
    displayName: user.displayName,
    email: user.email ?? user.userPrincipalName ?? null,
    kind: "account",
  };
}

export async function personForUser(ctx: Reader, tenantId: Id<"tenants">, userId: Id<"users">) {
  const rows = await ctx.db
    .query("directoryPeople")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(5);
  return rows.find((row) => row.tenantId === tenantId && !row.excluded) ?? null;
}

/**
 * Display name and kind for a stored holder; the account name wins when both
 * exist. A location holder (an asset assigned to a place) is used only when
 * no person is set.
 */
export async function holderLabel(
  ctx: Reader,
  tenantId: Id<"tenants">,
  userId: Id<"users"> | undefined,
  personId: Id<"directoryPeople"> | undefined,
  locationId?: Id<"locations">,
): Promise<{ name: string; kind: HolderLabelKind } | null> {
  if (userId) {
    const user = await ctx.db.get(userId);
    if (user && user.tenantId === tenantId) return { name: user.displayName, kind: "account" };
  }
  if (personId) {
    const person = await ctx.db.get(personId);
    if (person && person.tenantId === tenantId) {
      return { name: person.displayName, kind: person.userId ? "account" : "directory" };
    }
  }
  if (locationId) {
    const location = await ctx.db.get(locationId);
    if (location && location.tenantId === tenantId) return { name: location.name, kind: "location" };
  }
  return null;
}

/**
 * A directory person just got a Nidus account (first Microsoft sign-in).
 * Their active custody moves onto the account so it shows under "My assets",
 * and an acknowledgment opens when the company requires one and none was
 * recorded. Nothing is returned or reassigned.
 */
export async function adoptDirectoryCustody(ctx: MutationCtx, person: Doc<"directoryPeople">, user: Doc<"users">) {
  if (person.tenantId !== user.tenantId) return 0;
  const rows = await ctx.db
    .query("custodyAssignments")
    .withIndex("by_company_and_assignee_person", (q) =>
      q.eq("tenantId", person.tenantId).eq("assigneePersonId", person._id),
    )
    .take(200);
  const now = Date.now();
  let adopted = 0;
  for (const row of rows) {
    if (row.status !== "active" || row.assigneeId) continue;
    await ctx.db.patch(row._id, { assigneeId: user._id });
    const asset = await ctx.db.get(row.assetId);
    if (asset && asset.tenantId === person.tenantId && asset.assigneePersonId === person._id && !asset.assigneeId) {
      await ctx.db.patch(asset._id, { assigneeId: user._id, updatedAt: now });
    }
    if (row.acknowledgedAt === undefined && asset) {
      await ctx.db.insert("acknowledgments", {
        tenantId: person.tenantId,
        custodyAssignmentId: row._id,
        userId: user._id,
        status: "pending",
        requestedAt: now,
        acknowledgmentTextVersion: ASSIGNMENT_ACK_TEXT_VERSION,
        emailDelivery: "not_configured",
      });
      await ctx.db.insert("notifications", {
        tenantId: person.tenantId,
        userId: user._id,
        channel: "in_app",
        severity: "info",
        title: "Confirm this assignment",
        body: `${asset.assetTag} ${asset.name} is waiting for your acknowledgment.`,
        href: `/asset/${asset._id}`,
        isRead: false,
        createdAt: now,
      });
    }
    adopted += 1;
  }
  const scheduledRows = await ctx.db
    .query("scheduledCheckouts")
    .withIndex("by_company_and_assignee_person", (q) =>
      q.eq("tenantId", person.tenantId).eq("assigneePersonId", person._id).eq("status", "scheduled"),
    )
    .take(200);
  for (const scheduled of scheduledRows) {
    if (!scheduled.assigneeId) {
      await ctx.db.patch(scheduled._id, { assigneeId: user._id, updatedAt: now });
    }
  }
  if (adopted > 0) {
    await writeAudit(ctx, {
      tenantId: person.tenantId,
      actorUserId: user._id,
      action: "custody.directory_holder_linked",
      entityTable: "directoryPeople",
      entityId: person._id,
      afterJson: JSON.stringify({ userId: user._id, assignments: adopted }),
    });
  }
  return adopted;
}
