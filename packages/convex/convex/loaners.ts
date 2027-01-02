/**
 * Loaners and reservations (module `loaners`).
 *
 * People who can edit assets choose which assets are loaners. Anyone signed
 * in can see the pool and reserve a loaner for themselves; people who can
 * assign assets reserve for others and run the desk: check out, check in,
 * and walk-up loans. Active reservations on one asset never overlap. A loan
 * does not change custody or the asset's status; the loaner pool is the
 * source of truth for who has a loaner. Overdue loans feed the
 * `loans_overdue` alert rule.
 */
import { LOAN_BOOK_AHEAD_DAYS, LOAN_MAX_DAYS, canonicalAssetTag, isLoanActive, loanOverdue, utcDateKey, windowsOverlap } from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { findAssetByTag } from "./lib/assetTags";
import { resolveHolder } from "./lib/assignees";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { requireFeature } from "./lib/features";
import { inScope, type LocationScope } from "./lib/locationScope";
import { isAssetBlockedByOverduePm } from "./preventiveMaintenance";

type Reader = QueryCtx | MutationCtx;
type Access = Awaited<ReturnType<typeof requireFeature>>;

const DAY_MS = 86_400_000;
const POOL_CAP = 500;

function canRunDesk(access: Access) {
  return access.permissions.includes("assets.assign");
}

function requireDesk(access: Access) {
  if (!canRunDesk(access)) throw itamError("FORBIDDEN", "Only people who can assign assets can do this.");
}

async function poolRow(ctx: Reader, tenantId: Id<"tenants">, assetId: Id<"assets">) {
  const row = await ctx.db
    .query("loanerAssets")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .first();
  return row && row.tenantId === tenantId ? row : null;
}

async function loanerAsset(ctx: Reader, tenantId: Id<"tenants">, scope: LocationScope, assetId: Id<"assets">) {
  const asset = await ctx.db.get(assetId);
  if (!asset || asset.tenantId !== tenantId || !inScope(scope, asset.locationId) || !(await poolRow(ctx, tenantId, assetId))) {
    throw itamError("NOT_FOUND", "That asset is not a loaner.");
  }
  return asset;
}

/** Open loans (reserved or out) of one asset, read by status so old returned or cancelled loans can't hide them (#173). */
async function activeLoans(ctx: Reader, assetId: Id<"assets">) {
  const rows: Doc<"loans">[] = [];
  for (const status of ["reserved", "checked_out"] as const) {
    rows.push(
      ...(await ctx.db
        .query("loans")
        .withIndex("by_asset_and_status", (q) => q.eq("assetId", assetId).eq("status", status))
        .take(500)),
    );
  }
  return rows;
}

/** Most open loans (reserved or out) read for the pool page, per status. */
const OPEN_LOAN_CAP = 2000;

/** Every open loan in the company, grouped by asset: two index reads instead of one per pool asset (#172). */
async function openLoansByAsset(ctx: Reader, tenantId: Id<"tenants">) {
  const byAsset = new Map<Id<"assets">, Doc<"loans">[]>();
  for (const status of ["reserved", "checked_out"] as const) {
    const rows = await ctx.db
      .query("loans")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", status))
      .take(OPEN_LOAN_CAP);
    for (const loan of rows) {
      const list = byAsset.get(loan.assetId);
      if (list) list.push(loan);
      else byAsset.set(loan.assetId, [loan]);
    }
  }
  return byAsset;
}

function assertWindow(startAt: number, endAt: number, now: number) {
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) {
    throw itamError("BAD_REQUEST", "The return time must be after the start.");
  }
  if (endAt - startAt > LOAN_MAX_DAYS * DAY_MS) throw itamError("BAD_REQUEST", `A loan can last at most ${LOAN_MAX_DAYS} days.`);
  if (startAt > now + LOAN_BOOK_AHEAD_DAYS * DAY_MS) throw itamError("BAD_REQUEST", "That is too far ahead to book.");
  if (endAt < now) throw itamError("BAD_REQUEST", "That time has already passed.");
}

async function assertFree(ctx: Reader, assetId: Id<"assets">, startAt: number, endAt: number, ignore?: Id<"loans">) {
  const out = await ctx.db.query("loans")
    .withIndex("by_asset_and_status", (q) => q.eq("assetId", assetId).eq("status", "checked_out"))
    .first();
  if (out && startAt <= Date.now()) {
    throw itamError("BAD_REQUEST", "That loaner is still checked out to someone else.");
  }
  if (out && windowsOverlap(startAt, endAt, out.startAt, out.endAt)) {
    throw itamError("BAD_REQUEST", `That time overlaps a loan for ${out.borrowerName}.`);
  }
  // Expired reservations must not crowd out a later conflict.
  const reservations = ctx.db.query("loans")
    .withIndex("by_asset_status_end", (q) => q.eq("assetId", assetId).eq("status", "reserved").gt("endAt", startAt));
  for await (const loan of reservations) {
    if (loan._id !== ignore && loan.startAt < endAt) {
      throw itamError("BAD_REQUEST", `That time overlaps a reservation for ${loan.borrowerName}.`);
    }
  }
}

async function borrowerFor(
  ctx: Reader,
  access: Access,
  input: { userId?: Id<"users">; personId?: Id<"directoryPeople"> },
) {
  if (!input.userId && !input.personId) {
    return { userId: access.user._id, personId: undefined, borrowerName: access.user.displayName };
  }
  if (input.userId !== access.user._id) requireDesk(access);
  const holder = await resolveHolder(ctx, access.company._id, input);
  return { userId: holder.userId, personId: holder.personId, borrowerName: holder.displayName };
}

function presentLoan(loan: Doc<"loans">, now: number) {
  return {
    id: loan._id,
    assetId: loan.assetId,
    borrowerName: loan.borrowerName,
    userId: loan.userId ?? null,
    startAt: loan.startAt,
    endAt: loan.endAt,
    status: loan.status,
    purpose: loan.purpose ?? null,
    overdue: loanOverdue(loan, now),
    checkedOutAt: loan.checkedOutAt ?? null,
    returnedAt: loan.returnedAt ?? null,
  };
}

/** The loaner pool with each asset's current loan and upcoming reservations. */
export const pool = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireFeature(ctx, "loaners");
    const tenantId = access.company._id;
    const now = Date.now();
    const rows = await ctx.db
      .query("loanerAssets")
      .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
      .take(POOL_CAP);
    const openByAsset = await openLoansByAsset(ctx, tenantId);
    const loaners = [];
    for (const row of rows) {
      const asset = await ctx.db.get(row.assetId);
      if (!asset || asset.tenantId !== tenantId || asset.isArchived || !inScope(access.scope, asset.locationId)) continue;
      const active = (openByAsset.get(asset._id) ?? []).sort((left, right) => left.startAt - right.startAt);
      const out = active.find((loan) => loan.status === "checked_out") ?? null;
      const upcoming = active.filter((loan) => loan.status === "reserved");
      const reservedNow = upcoming.find((loan) => loan.startAt <= now && loan.endAt > now) ?? null;
      const pmBlock = await isAssetBlockedByOverduePm(ctx, tenantId, asset, utcDateKey(now));
      loaners.push({
        assetId: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        notes: row.notes ?? null,
        pmBlocked: pmBlock.blocked,
        pmBlockTitle: pmBlock.scheduleTitle,
        state: out ? (loanOverdue(out, now) ? "overdue" : "checked_out") : reservedNow ? "reserved" : "available",
        current: out ? presentLoan(out, now) : reservedNow ? presentLoan(reservedNow, now) : null,
        upcoming: upcoming.slice(0, 5).map((loan) => presentLoan(loan, now)),
      });
    }
    loaners.sort((left, right) => left.assetTag.localeCompare(right.assetTag));
    return {
      loaners,
      canRunDesk: canRunDesk(access),
      canManagePool: access.permissions.includes("assets.write"),
      me: { userId: access.user._id, name: access.user.displayName },
    };
  },
});

/** The signed-in person's own reservations and loans. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireFeature(ctx, "loaners");
    const now = Date.now();
    const rows = await ctx.db
      .query("loans")
      .withIndex("by_company_and_user", (q) => q.eq("tenantId", access.company._id).eq("userId", access.user._id))
      .order("desc")
      .take(100);
    const loans = [];
    for (const row of rows) {
      if (!isLoanActive(row.status)) continue;
      const asset = await ctx.db.get(row.assetId);
      loans.push({ ...presentLoan(row, now), assetTag: asset?.assetTag ?? "", assetName: asset?.name ?? "" });
    }
    return { loans };
  },
});

/** Desk lookup by scanned or typed asset tag. */
export const deskLookup = query({
  args: { assetTag: v.string() },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "loaners", "assets.assign");
    const tenantId = access.company._id;
    const tag = canonicalAssetTag(args.assetTag);
    if (!tag) return { found: false as const };
    const found = await findAssetByTag(ctx, tenantId, tag);
    const asset = found?.asset ?? null;
    if (!asset || !inScope(access.scope, asset.locationId) || !(await poolRow(ctx, tenantId, asset._id))) {
      return { found: false as const };
    }
    const now = Date.now();
    const active = (await activeLoans(ctx, asset._id)).sort((left, right) => left.startAt - right.startAt);
    const out = active.find((loan) => loan.status === "checked_out") ?? null;
    const next = active.find((loan) => loan.status === "reserved" && loan.endAt > now) ?? null;
    return {
      found: true as const,
      assetId: asset._id,
      assetTag: asset.assetTag,
      name: asset.name,
      out: out ? presentLoan(out, now) : null,
      nextReservation: next ? presentLoan(next, now) : null,
    };
  },
});

export const addToPool = mutation({
  args: { assetId: v.id("assets"), notes: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "loaners", "assets.write");
    const tenantId = access.company._id;
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) throw itamError("NOT_FOUND", "Asset was not found.");
    if (asset.isArchived || asset.status === "retired" || asset.status === "lost" || asset.status === "in_repair") {
      throw itamError("BAD_REQUEST", "Only available, unarchived assets can be added to the loaner pool.");
    }
    if (asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
      throw itamError("BAD_REQUEST", "Return the asset before adding it to the loaner pool.");
    }
    if (await poolRow(ctx, tenantId, asset._id)) return { added: false };
    await ctx.db.insert("loanerAssets", { tenantId, assetId: asset._id, notes: args.notes?.trim().slice(0, 200) || undefined, addedAt: Date.now() });
    await writeAudit(ctx, { tenantId, actorUserId: access.user._id, action: "loaner.added", entityTable: "assets", entityId: asset._id });
    return { added: true };
  },
});

export const removeFromPool = mutation({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "loaners", "assets.write");
    const tenantId = access.company._id;
    const asset = await loanerAsset(ctx, tenantId, access.scope, args.assetId);
    if ((await activeLoans(ctx, asset._id)).some((loan) => loan.status === "checked_out")) {
      throw itamError("BAD_REQUEST", "Check the loaner in before removing it from the pool.");
    }
    const row = await poolRow(ctx, tenantId, asset._id);
    if (row) await ctx.db.delete(row._id);
    // Future reservations on it are cancelled.
    for (const loan of await activeLoans(ctx, asset._id)) await ctx.db.patch(loan._id, { status: "cancelled" });
    await writeAudit(ctx, { tenantId, actorUserId: access.user._id, action: "loaner.removed", entityTable: "assets", entityId: asset._id });
    return { ok: true };
  },
});

export const reserve = mutation({
  args: {
    assetId: v.id("assets"),
    startAt: v.number(),
    endAt: v.number(),
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    purpose: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "loaners");
    const tenantId = access.company._id;
    const asset = await loanerAsset(ctx, tenantId, access.scope, args.assetId);
    const now = Date.now();
    const pmBlock = await isAssetBlockedByOverduePm(ctx, tenantId, asset, utcDateKey(now));
    if (pmBlock.blocked) {
      throw itamError(
        "BAD_REQUEST",
        `This loaner has overdue preventive maintenance (${pmBlock.scheduleTitle}) and cannot be booked until serviced.`,
      );
    }
    assertWindow(args.startAt, args.endAt, now);
    await assertFree(ctx, asset._id, args.startAt, args.endAt);
    const borrower = await borrowerFor(ctx, access, { userId: args.userId, personId: args.personId });
    const loanId = await ctx.db.insert("loans", {
      tenantId,
      assetId: asset._id,
      ...borrower,
      startAt: args.startAt,
      endAt: args.endAt,
      status: "reserved",
      purpose: args.purpose?.trim().slice(0, 200) || undefined,
      createdByUserId: access.user._id,
      createdAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "loan.reserved",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({ loanId, borrower: borrower.borrowerName, startAt: args.startAt, endAt: args.endAt }),
    });
    return { loanId };
  },
});

export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "loaners");
    const loan = await ctx.db.get(args.loanId);
    if (!loan || loan.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Reservation was not found.");
    if (loan.userId !== access.user._id) {
      requireDesk(access);
      // The desk cancels someone else's reservation only for a loaner in its locations (#66).
      const asset = await ctx.db.get(loan.assetId);
      if (asset && asset.tenantId === access.company._id && !inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Reservation was not found.");
      }
    }
    if (loan.status !== "reserved") throw itamError("BAD_REQUEST", "Only a reservation that has not been picked up can be cancelled.");
    await ctx.db.patch(loan._id, { status: "cancelled" });
    return { ok: true };
  },
});

/** Hands over a reserved loaner, or makes a walk-up loan when no reservation is given. */
export const checkOut = mutation({
  args: {
    loanId: v.optional(v.id("loans")),
    assetId: v.optional(v.id("assets")),
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    endAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "loaners", "assets.assign");
    const tenantId = access.company._id;
    const now = Date.now();
    let loan: Doc<"loans">;
    if (args.loanId) {
      const found = await ctx.db.get(args.loanId);
      if (!found || found.tenantId !== tenantId) throw itamError("NOT_FOUND", "Reservation was not found.");
      const asset = await loanerAsset(ctx, tenantId, access.scope, found.assetId);
      const pmBlock = await isAssetBlockedByOverduePm(ctx, tenantId, asset, utcDateKey(now));
      if (pmBlock.blocked) {
        throw itamError(
          "BAD_REQUEST",
          `This loaner has overdue preventive maintenance (${pmBlock.scheduleTitle}) and cannot be checked out until serviced.`,
        );
      }
      if (asset.scheduledCheckoutId) throw itamError("BAD_REQUEST", "That asset is held for a scheduled checkout.");
      if (found.status !== "reserved") throw itamError("BAD_REQUEST", "That reservation is not waiting to be picked up.");
      if (found.endAt <= now) throw itamError("BAD_REQUEST", "That reservation has expired.");
      assertWindow(Math.min(now, found.startAt), found.endAt, now);
      await assertFree(ctx, found.assetId, now, found.endAt, found._id);
      loan = found;
    } else {
      if (!args.assetId || !args.endAt || (!args.userId && !args.personId)) {
        throw itamError("BAD_REQUEST", "Choose the loaner, who takes it, and when it comes back.");
      }
      const asset = await loanerAsset(ctx, tenantId, access.scope, args.assetId);
      const pmBlock = await isAssetBlockedByOverduePm(ctx, tenantId, asset, utcDateKey(now));
      if (pmBlock.blocked) {
        throw itamError(
          "BAD_REQUEST",
          `This loaner has overdue preventive maintenance (${pmBlock.scheduleTitle}) and cannot be checked out until serviced.`,
        );
      }
      if (asset.scheduledCheckoutId) throw itamError("BAD_REQUEST", "That asset is held for a scheduled checkout.");
      assertWindow(now, args.endAt, now);
      await assertFree(ctx, asset._id, now, args.endAt);
      const borrower = await borrowerFor(ctx, access, { userId: args.userId, personId: args.personId });
      const loanId = await ctx.db.insert("loans", {
        tenantId,
        assetId: asset._id,
        ...borrower,
        startAt: now,
        endAt: args.endAt,
        status: "reserved",
        createdByUserId: access.user._id,
        createdAt: now,
      });
      loan = (await ctx.db.get(loanId))!;
    }
    await ctx.db.patch(loan._id, { status: "checked_out", checkedOutAt: now, checkedOutByUserId: access.user._id, startAt: Math.min(loan.startAt, now) });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "loan.checked_out",
      entityTable: "assets",
      entityId: loan.assetId,
      afterJson: JSON.stringify({ loanId: loan._id, borrower: loan.borrowerName, dueAt: loan.endAt }),
    });
    return { loanId: loan._id };
  },
});

export const checkIn = mutation({
  args: { assetId: v.id("assets"), notes: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "loaners", "assets.assign");
    const tenantId = access.company._id;
    const asset = await loanerAsset(ctx, tenantId, access.scope, args.assetId);
    const out = (await activeLoans(ctx, asset._id)).find((loan) => loan.status === "checked_out");
    if (!out) throw itamError("BAD_REQUEST", "That loaner is not checked out.");
    const now = Date.now();
    await ctx.db.patch(out._id, {
      status: "returned",
      returnedAt: now,
      returnedByUserId: access.user._id,
      returnNotes: args.notes?.trim().slice(0, 500) || undefined,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "loan.returned",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({ loanId: out._id, borrower: out.borrowerName, late: now > out.endAt }),
    });
    return { loanId: out._id, late: now > out.endAt };
  },
});

/** Overdue loans in a company, for the alert rule. */
export async function overdueLoans(ctx: Reader, tenantId: Id<"tenants">, now: number) {
  const rows = await ctx.db
    .query("loans")
    .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "checked_out"))
    .take(500);
  const overdue = [];
  for (const row of rows) {
    if (!loanOverdue(row, now)) continue;
    const asset = await ctx.db.get(row.assetId);
    overdue.push({ assetTag: asset?.assetTag ?? "?", borrowerName: row.borrowerName });
  }
  return overdue;
}
