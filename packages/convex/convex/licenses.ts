/**
 * Software licenses and SaaS seats (module `licenses`). Each license has a
 * seat count (absent = unlimited), a cost per billing period, and a renewal
 * day. Seats are held by a person (account or directory-only, #65) or by a
 * device. Renewal alerts come from the `renewals_due` alert rule
 * (lib/alertEval.ts), together with contracts.
 *
 * Read needs `assets.read`, changes need `assets.write`.
 */
import {
  LICENSE_NAME_MAX,
  LICENSE_SEATS_MAX,
  NOTES_MAX,
  annualCostMinor,
  daysUntil,
  isDay,
  renewalState,
  seatUsage,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { resolveHolder } from "./lib/assignees";
import { writeAudit } from "./lib/audit";
import { bumpSeatsUsed, countSeats, seatsUsed } from "./lib/childCounts";
import { itamError } from "./lib/errors";
import { requireFeature } from "./lib/features";
import { assertUnscoped, denialFor, inScope } from "./lib/locationScope";
import { resolveVendorRef } from "./lib/vendorMatch";

type Reader = QueryCtx | MutationCtx;

const LIST_CAP = 1000;
const SEAT_CAP = 5000;

const licenseKind = v.union(v.literal("subscription"), v.literal("perpetual"), v.literal("saas"));
const licenseBilling = v.union(v.literal("monthly"), v.literal("yearly"), v.literal("one_time"));

function today() {
  return new Date().toISOString().slice(0, 10);
}

function cleanText(value: string | undefined, max: number) {
  const text = value?.trim();
  return text ? text.slice(0, max) : undefined;
}

async function loadLicense(ctx: Reader, tenantId: Id<"tenants">, licenseId: Id<"softwareLicenses">) {
  const license = await ctx.db.get(licenseId);
  if (!license || license.tenantId !== tenantId) {
    throw itamError("NOT_FOUND", "License was not found.");
  }
  return license;
}

async function seatsOf(ctx: Reader, licenseId: Id<"softwareLicenses">) {
  return await ctx.db
    .query("licenseSeats")
    .withIndex("by_license", (q) => q.eq("licenseId", licenseId))
    .take(SEAT_CAP);
}

function summary(license: Doc<"softwareLicenses">, used: number, day: string) {
  const usage = seatUsage(used, license.seats ?? null);
  return {
    id: license._id,
    name: license.name,
    vendor: license.vendor ?? null,
    vendorId: license.vendorId ?? null,
    kind: license.kind,
    seats: license.seats ?? null,
    seatsUsed: usage.used,
    seatsFree: usage.free,
    overAllocated: usage.over,
    costMinor: license.costMinor ?? null,
    currency: license.currency ?? null,
    billing: license.billing ?? null,
    annualCostMinor: annualCostMinor(license.costMinor, license.billing),
    renewalDay: license.renewalDay ?? null,
    renewalState: renewalState(license.renewalDay, day),
    daysToRenewal: license.renewalDay ? daysUntil(license.renewalDay, day) : null,
    autoRenews: license.autoRenews,
    isArchived: license.isArchived,
  };
}

export const list = query({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "licenses", "assets.read");
    const tenantId = access.company._id;
    const rows = await ctx.db
      .query("softwareLicenses")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(LIST_CAP);
    if (args.includeArchived) {
      rows.push(
        ...(await ctx.db
          .query("softwareLicenses")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
          .take(LIST_CAP)),
      );
    }
    const day = today();
    const licenses = [];
    for (const row of rows) {
      licenses.push(summary(row, await seatsUsed(ctx, row), day));
    }
    licenses.sort((left, right) => left.name.localeCompare(right.name));
    const active = licenses.filter((license) => !license.isArchived);
    return {
      licenses,
      totals: {
        count: active.length,
        renewingSoon: active.filter((license) => license.renewalState === "soon" || license.renewalState === "overdue").length,
        overAllocated: active.filter((license) => license.overAllocated).length,
        // Only sums licenses in the company's most common currency, to avoid mixing.
        ...annualTotal(active),
      },
      canManage: access.scope.all && access.permissions.includes("assets.write"),
    };
  },
});

function annualTotal(licenses: Array<{ annualCostMinor: number; currency: string | null }>) {
  const byCurrency = new Map<string, number>();
  for (const license of licenses) {
    if (!license.currency || license.annualCostMinor === 0) continue;
    byCurrency.set(license.currency, (byCurrency.get(license.currency) ?? 0) + license.annualCostMinor);
  }
  let best: [string, number] | null = null;
  for (const entry of byCurrency) {
    if (!best || entry[1] > best[1]) best = entry;
  }
  return { annualCostMinor: best ? best[1] : 0, annualCurrency: best ? best[0] : null, mixedCurrencies: byCurrency.size > 1 };
}

export const get = query({
  args: { licenseId: v.id("softwareLicenses") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "licenses", "assets.read");
    const tenantId = access.company._id;
    const license = await loadLicense(ctx, tenantId, args.licenseId);
    const seats = await seatsOf(ctx, license._id);
    const owner = license.ownerUserId ? await ctx.db.get(license.ownerUserId) : null;
    const presented = [];
    for (const seat of seats) {
      if (seat.assetId) {
        const asset = await ctx.db.get(seat.assetId);
        if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) continue;
        presented.push({
          id: seat._id,
          holderName: seat.holderName,
          userId: seat.userId ?? null,
          personId: seat.personId ?? null,
          assetId: asset._id,
          assetTag: asset.assetTag,
          note: seat.note ?? null,
          assignedAt: seat.assignedAt,
        });
        continue;
      }
      presented.push({
        id: seat._id,
        holderName: seat.holderName,
        userId: seat.userId ?? null,
        personId: seat.personId ?? null,
        assetId: null,
        assetTag: null,
        note: seat.note ?? null,
        assignedAt: seat.assignedAt,
      });
    }
    presented.sort((left, right) => left.holderName.localeCompare(right.holderName));
    return {
      license: {
        ...summary(license, await seatsUsed(ctx, license), today()),
        ownerUserId: owner && owner.tenantId === tenantId ? owner._id : null,
        ownerName: owner && owner.tenantId === tenantId ? owner.displayName : null,
        notes: license.notes ?? null,
      },
      seats: presented,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

/** Licenses a person or device holds, for their record pages. */
export const forHolder = query({
  args: {
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    assetId: v.optional(v.id("assets")),
  },
  handler: async (ctx, args) => {
    const actor = await requireFeature(ctx, "licenses", "assets.read").catch(() => null);
    if (!actor) return { licenses: [] };
    const tenantId = actor.company._id;
    let seats: Doc<"licenseSeats">[] = [];
    if (args.userId) {
      seats = await ctx.db
        .query("licenseSeats")
        .withIndex("by_company_and_user", (q) => q.eq("tenantId", tenantId).eq("userId", args.userId))
        .take(200);
    } else if (args.personId) {
      seats = await ctx.db
        .query("licenseSeats")
        .withIndex("by_company_and_person", (q) => q.eq("tenantId", tenantId).eq("personId", args.personId))
        .take(200);
    } else if (args.assetId) {
      // Location scope (#66): a device outside the caller's locations shows no seats.
      const asset = await ctx.db.get(args.assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(actor.scope, asset.locationId)) return { licenses: [] };
      seats = await ctx.db
        .query("licenseSeats")
        .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", args.assetId))
        .take(200);
    }
    const licenses = [];
    for (const seat of seats) {
      const license = await ctx.db.get(seat.licenseId);
      if (license && license.tenantId === tenantId && !license.isArchived) {
        licenses.push({ seatId: seat._id, licenseId: license._id, name: license.name, vendor: license.vendor ?? null });
      }
    }
    return { licenses };
  },
});

const licenseFields = {
  name: v.string(),
  vendor: v.optional(v.string()),
  vendorId: v.optional(v.union(v.id("vendors"), v.null())),
  kind: licenseKind,
  seats: v.optional(v.number()),
  costMinor: v.optional(v.number()),
  currency: v.optional(v.string()),
  billing: v.optional(licenseBilling),
  renewalDay: v.optional(v.string()),
  autoRenews: v.boolean(),
  ownerUserId: v.optional(v.id("users")),
  notes: v.optional(v.string()),
};

type LicenseInput = {
  name: string;
  vendor?: string;
  vendorId?: Id<"vendors"> | null;
  kind: Doc<"softwareLicenses">["kind"];
  seats?: number;
  costMinor?: number;
  currency?: string;
  billing?: Doc<"softwareLicenses">["billing"];
  renewalDay?: string;
  autoRenews: boolean;
  ownerUserId?: Id<"users">;
  notes?: string;
};

async function cleanLicense(ctx: Reader, tenantId: Id<"tenants">, input: LicenseInput) {
  const name = cleanText(input.name, LICENSE_NAME_MAX);
  if (!name) throw itamError("BAD_REQUEST", "Give the license a name.");
  if (input.seats !== undefined && (!Number.isInteger(input.seats) || input.seats < 0 || input.seats > LICENSE_SEATS_MAX)) {
    throw itamError("BAD_REQUEST", "Seats must be a whole number, or blank for unlimited.");
  }
  if (input.costMinor !== undefined && (!Number.isInteger(input.costMinor) || input.costMinor < 0)) {
    throw itamError("BAD_REQUEST", "Cost must be zero or more.");
  }
  const currency = cleanText(input.currency, 3)?.toUpperCase();
  if (input.costMinor !== undefined && (!currency || !/^[A-Z]{3}$/.test(currency))) {
    throw itamError("BAD_REQUEST", "Choose a currency for the cost.");
  }
  if (input.renewalDay !== undefined && input.renewalDay !== "" && !isDay(input.renewalDay)) {
    throw itamError("BAD_REQUEST", "Renewal date must be a date.");
  }
  if (input.ownerUserId) {
    const owner = await ctx.db.get(input.ownerUserId);
    if (!owner || owner.tenantId !== tenantId) throw itamError("NOT_FOUND", "That owner is not in this company.");
  }
  const resolvedVendor = await resolveVendorRef(ctx, tenantId, {
    vendorId: input.vendorId === null ? undefined : input.vendorId,
    vendor: input.vendor,
  });
  return {
    name,
    vendor: cleanText(resolvedVendor.vendor, LICENSE_NAME_MAX),
    vendorId: resolvedVendor.vendorId,
    kind: input.kind,
    seats: input.seats,
    costMinor: input.costMinor,
    currency: input.costMinor !== undefined ? currency : undefined,
    billing: input.billing,
    renewalDay: input.renewalDay || undefined,
    autoRenews: input.autoRenews,
    ownerUserId: input.ownerUserId,
    notes: cleanText(input.notes, NOTES_MAX),
  };
}

export const create = mutation({
  args: licenseFields,
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "licenses", "assets.write");
    assertUnscoped(access.scope, denialFor(access, "license.created"), "Creating licenses");
    const tenantId = access.company._id;
    const clean = await cleanLicense(ctx, tenantId, args);
    const now = Date.now();
    const licenseId = await ctx.db.insert("softwareLicenses", {
      tenantId,
      ...clean,
      seatsUsed: 0,
      seatCountVerified: true,
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "license.created",
      entityTable: "softwareLicenses",
      entityId: licenseId,
      afterJson: JSON.stringify({ name: clean.name, seats: clean.seats ?? null }),
    });
    return { licenseId };
  },
});

export const update = mutation({
  args: { licenseId: v.id("softwareLicenses"), ...licenseFields },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "licenses", "assets.write");
    assertUnscoped(access.scope, denialFor(access, "license.updated"), "Editing licenses");
    const tenantId = access.company._id;
    const license = await loadLicense(ctx, tenantId, args.licenseId);
    const { licenseId, ...input } = args;
    const clean = await cleanLicense(ctx, tenantId, input);
    await ctx.db.patch(license._id, { ...clean, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "license.updated",
      entityTable: "softwareLicenses",
      entityId: licenseId,
      beforeJson: JSON.stringify({ name: license.name, seats: license.seats ?? null, renewalDay: license.renewalDay ?? null }),
      afterJson: JSON.stringify({ name: clean.name, seats: clean.seats ?? null, renewalDay: clean.renewalDay ?? null }),
    });
    return { ok: true };
  },
});

export const setArchived = mutation({
  args: { licenseId: v.id("softwareLicenses"), archived: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "licenses", "assets.write");
    assertUnscoped(access.scope, denialFor(access, "license.archived"), "Archiving licenses");
    const tenantId = access.company._id;
    const license = await loadLicense(ctx, tenantId, args.licenseId);
    await ctx.db.patch(license._id, { isArchived: args.archived, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: args.archived ? "license.archived" : "license.restored",
      entityTable: "softwareLicenses",
      entityId: license._id,
    });
    return { ok: true };
  },
});

export const assignSeat = mutation({
  args: {
    licenseId: v.id("softwareLicenses"),
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    assetId: v.optional(v.id("assets")),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "licenses", "assets.write");
    const tenantId = access.company._id;
    const license = await loadLicense(ctx, tenantId, args.licenseId);
    if (license.isArchived) throw itamError("BAD_REQUEST", "Restore the license before assigning seats.");
    // Older backfills could stop at 5,000. Recount once before trusting that counter.
    let used = license.seatsUsed;
    if (!license.seatCountVerified || used === undefined) {
      used = await countSeats(ctx, license._id);
      await ctx.db.patch(license._id, { seatsUsed: used, seatCountVerified: true });
    }
    if (license.seats !== undefined && used >= license.seats) {
      throw itamError("BAD_REQUEST", "Every seat is taken. Free a seat or raise the seat count first.");
    }
    let holder: { userId?: Id<"users">; personId?: Id<"directoryPeople">; assetId?: Id<"assets">; holderName: string };
    if (args.assetId) {
      if (args.userId || args.personId) throw itamError("BAD_REQUEST", "Assign a seat to a person or a device, not both.");
      const asset = await ctx.db.get(args.assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "That device is not in this company.");
      }
      if (await ctx.db.query("licenseSeats").withIndex("by_license_asset", (q) => q.eq("licenseId", license._id).eq("assetId", asset._id)).first()) throw itamError("BAD_REQUEST", "That device already has a seat.");
      holder = { assetId: asset._id, holderName: `${asset.assetTag} · ${asset.name}` };
    } else {
      const resolved = await resolveHolder(ctx, tenantId, { userId: args.userId, personId: args.personId });
      const taken =
        (resolved.userId && await ctx.db.query("licenseSeats")
          .withIndex("by_license_user", (q) => q.eq("licenseId", license._id).eq("userId", resolved.userId)).first()) ||
        (resolved.personId && await ctx.db.query("licenseSeats")
          .withIndex("by_license_person", (q) => q.eq("licenseId", license._id).eq("personId", resolved.personId)).first());
      if (taken) throw itamError("BAD_REQUEST", `${resolved.displayName} already has a seat.`);
      holder = { userId: resolved.userId, personId: resolved.personId, holderName: resolved.displayName };
    }
    const now = Date.now();
    const seatId = await ctx.db.insert("licenseSeats", {
      tenantId,
      licenseId: license._id,
      ...holder,
      note: cleanText(args.note, 200),
      assignedAt: now,
      assignedByUserId: access.user._id,
    });
    await bumpSeatsUsed(ctx, license._id, 1);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "license.seat_assigned",
      entityTable: "softwareLicenses",
      entityId: license._id,
      afterJson: JSON.stringify({ seatId, holder: holder.holderName }),
    });
    return { seatId };
  },
});

export const releaseSeat = mutation({
  args: { seatId: v.id("licenseSeats") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "licenses", "assets.write");
    const tenantId = access.company._id;
    const seat = await ctx.db.get(args.seatId);
    if (!seat || seat.tenantId !== tenantId) throw itamError("NOT_FOUND", "Seat was not found.");
    // A device seat follows the device's location scope, like assignSeat (#66).
    if (seat.assetId) {
      const asset = await ctx.db.get(seat.assetId);
      if (asset && asset.tenantId === tenantId && !inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Seat was not found.");
      }
    }
    await ctx.db.delete(seat._id);
    await bumpSeatsUsed(ctx, seat.licenseId, -1);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "license.seat_released",
      entityTable: "softwareLicenses",
      entityId: seat.licenseId,
      beforeJson: JSON.stringify({ holder: seat.holderName }),
    });
    return { ok: true };
  },
});

/** Frees every seat a person holds (offboarding). Returns how many were freed. */
export async function releaseSeatsForPerson(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  holder: { userId?: Id<"users">; personId?: Id<"directoryPeople"> },
) {
  const rows: Doc<"licenseSeats">[] = [];
  if (holder.userId) {
    rows.push(
      ...(await ctx.db
        .query("licenseSeats")
        .withIndex("by_company_and_user", (q) => q.eq("tenantId", tenantId).eq("userId", holder.userId))
        .take(200)),
    );
  }
  if (holder.personId) {
    for (const seat of await ctx.db
      .query("licenseSeats")
      .withIndex("by_company_and_person", (q) => q.eq("tenantId", tenantId).eq("personId", holder.personId))
      .take(200)) {
      if (!rows.some((row) => row._id === seat._id)) rows.push(seat);
    }
  }
  for (const seat of rows) {
    await ctx.db.delete(seat._id);
    await bumpSeatsUsed(ctx, seat.licenseId, -1);
  }
  return rows.length;
}

/** Compatibility entry point for the original backfill. Large counts use the paged worker. */
export const backfillSeatsUsed = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const page = await ctx.db.query("softwareLicenses").paginate({ numItems: 20, cursor: args.cursor ?? null });
    let filled = 0;
    for (const license of page.page) {
      if (license.seatCountVerified && license.seatsUsed !== undefined) continue;
      const sample = await ctx.db.query("licenseSeats").withIndex("by_license", q => q.eq("licenseId", license._id)).take(101);
      if (sample.length > 100) {
        await ctx.scheduler.runAfter(0, internal.rollups.seats, { id: license._id });
        continue;
      }
      await ctx.db.patch(license._id, { seatsUsed: sample.length, seatCountVerified: true });
      filled += 1;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.licenses.backfillSeatsUsed, { cursor: page.continueCursor });
    return { filled };
  },
});
