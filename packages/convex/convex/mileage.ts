/**
 * Mileage tracking (#90): trips with distance, the company rate in force on
 * the trip's day, reimbursement, and toll/parking receipts in R2. Everyone
 * signed in may log their own trips while the module is on; approvers
 * (timesheets.approve) see and manage everyone's. Approvals (#91) live in
 * lib/entries.ts and are shared with the time log.
 */
import {
  convertDistance,
  DISTANCE_UNIT_LABELS,
  entryCounts,
  isDay,
  mileageRateError,
  NOTES_MAX,
  rateOn,
  reimbursementMinor,
  roundDistance,
  tripDistance,
  TRIP_STOPS_MAX,
  validateMoney,
  type DistanceUnit,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { mutation } from "./lib/costMutations";
import { appleMapsConfig } from "./lib/appleMaps";
import { writeAudit } from "./lib/audit";
import {
  applyDecision,
  assertEditable,
  canManageEntries,
  entryOwnerId,
  notifyDecision,
  notifySubmitted,
  requireEntry,
  resolveEntryPerson,
  savedStatus,
  type EntryActor,
} from "./lib/entries";
import { itamError } from "./lib/errors";
import { hasFeature, requireFeature } from "./lib/features";
import { deleteStoredFile, discardUploaded, fileUploadUrl, resolveUpload, storedFileUrl, uploadFields } from "./lib/files";
import { optionalProject } from "./lib/projects";
import { distanceUnit, entryStatus } from "./validators";

type Reader = QueryCtx | MutationCtx;

const PURPOSE_MAX = 200;
const PLACE_MAX = 200;
const LIST_LIMIT = 1000;
const TRIP_FILES_MAX = 10;
const RATE_FILL_MAX = 5000;
const CURRENCY = /^[A-Z]{3}$/;

async function requireMileage(ctx: Reader) {
  return await requireFeature(ctx, "mileage");
}

async function loadRates(ctx: Reader, tenantId: Id<"tenants">) {
  return await ctx.db
    .query("mileageRates")
    .withIndex("by_company_and_from", (q) => q.eq("tenantId", tenantId))
    .take(500);
}

/* --------------------------------- settings -------------------------------- */

/** What the mileage pages need to know: unit, rates, which related modules are on, and what the caller may do. */
export const config = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireMileage(ctx);
    const rates = await loadRates(ctx, access.company._id);
    return {
      unit: access.modules.distanceUnit,
      entriesNeedProject: access.modules.entriesNeedProject,
      approvals: hasFeature(access.modules, "approvals"),
      vehicles: hasFeature(access.modules, "vehicles"),
      projects: hasFeature(access.modules, "projects"),
      canManage: canManageEntries(access),
      canEditRates: access.permissions.includes("admin.access"),
      /** Whether the web can ask Apple Maps for driving distance (#103). */
      drivingDistance: appleMapsConfig() !== null,
      me: { userId: access.user._id, name: access.user.displayName },
      rates: rates
        .map((rate) => ({
          id: rate._id,
          unit: rate.unit,
          currency: rate.currency,
          rateMinor: rate.rateMinor,
          effectiveFrom: rate.effectiveFrom,
        }))
        .sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom)),
    };
  },
});

const PLACES_LIMIT = 500;

/**
 * Company locations to pick as trip places (#103), with their addresses so
 * the phone can calculate driving distance. Anyone who may log trips sees
 * them, also without asset or inventory access, and location scope does not
 * narrow them: a trip may go to any company location.
 */
export const places = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireMileage(ctx);
    const rows = await ctx.db
      .query("locations")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", access.company._id).eq("isArchived", false))
      .take(PLACES_LIMIT);
    return {
      places: rows
        .map((row) => ({ id: row._id, name: row.name, path: row.path, address: row.address ?? null }))
        .sort((left, right) => left.path.localeCompare(right.path)),
    };
  },
});

/** Trips from `from` on with no amount, in `unit`. Paid trips are left out: their money has already moved. */
async function unratedTrips(ctx: Reader, tenantId: Id<"tenants">, unit: DistanceUnit, from: string) {
  const rows = await ctx.db
    .query("mileageTrips")
    .withIndex("by_company_and_day", (q) => q.eq("tenantId", tenantId).gte("day", from))
    .take(RATE_FILL_MAX + 1);
  const trips = rows.filter((row) => row.unit === unit && row.rateMinor === undefined && row.status !== "paid");
  return { trips: trips.slice(0, RATE_FILL_MAX), truncated: rows.length > RATE_FILL_MAX };
}

/** How many saved trips a new rate from `effectiveFrom` would give an amount to. Admins confirm this before adding it. */
export const missingRateCount = query({
  args: { unit: distanceUnit, effectiveFrom: v.string() },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "mileage", "admin.access");
    if (!isDay(args.effectiveFrom)) throw itamError("BAD_REQUEST", "Choose the day the rate starts.");
    const { trips, truncated } = await unratedTrips(ctx, access.company._id, args.unit, args.effectiveFrom);
    return { count: trips.length, truncated };
  },
});

/**
 * Add a rate from a day on. A trip keeps the rate in force on its day, so
 * trips that already had an amount never change. With `fillMissing`, saved
 * trips on or after that day that have no amount get one from the rate in
 * force on their day (unpaid trips only).
 */
export const addRate = mutation({
  args: { unit: distanceUnit, currency: v.string(), rateMinor: v.number(), effectiveFrom: v.string(), fillMissing: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "mileage", "admin.access");
    const currency = args.currency.trim().toUpperCase();
    if (!CURRENCY.test(currency)) throw itamError("BAD_REQUEST", "Use a three-letter currency code such as USD.");
    const rateError = mileageRateError(args.rateMinor);
    if (rateError) throw itamError("BAD_REQUEST", rateError);
    if (!isDay(args.effectiveFrom)) throw itamError("BAD_REQUEST", "Choose the day the rate starts.");
    const tenantId = access.company._id;
    const rates = await loadRates(ctx, tenantId);
    const same = rates.find((rate) => rate.unit === args.unit && rate.effectiveFrom === args.effectiveFrom);
    if (same) throw itamError("CONFLICT", "A rate for that unit already starts on that day. Remove it first.");
    const rateId = await ctx.db.insert("mileageRates", {
      tenantId,
      unit: args.unit,
      currency,
      rateMinor: args.rateMinor,
      effectiveFrom: args.effectiveFrom,
      createdByUserId: access.user._id,
      createdAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "mileage.rate_added",
      entityTable: "mileageRates",
      entityId: rateId,
      afterJson: JSON.stringify({ unit: args.unit, currency, rateMinor: args.rateMinor, effectiveFrom: args.effectiveFrom }),
    });
    let filled = 0;
    let truncated = false;
    if (args.fillMissing) {
      const withNew = [...rates, { unit: args.unit, currency, rateMinor: args.rateMinor, effectiveFrom: args.effectiveFrom }];
      const missing = await unratedTrips(ctx, tenantId, args.unit, args.effectiveFrom);
      truncated = missing.truncated;
      for (const trip of missing.trips) {
        const rate = rateOn(withNew, args.unit, trip.day);
        if (!rate) continue;
        await ctx.db.patch(trip._id, {
          rateMinor: rate.rateMinor,
          currency: rate.currency,
          reimbursementMinor: reimbursementMinor(trip.distance, rate.rateMinor),
        });
        filled += 1;
      }
      if (filled > 0) {
        await writeAudit(ctx, {
          tenantId,
          actorUserId: access.user._id,
          action: "mileage.rate_filled",
          entityTable: "mileageRates",
          entityId: rateId,
          afterJson: JSON.stringify({ trips: filled, truncated }),
        });
      }
    }
    return { rateId, filled, truncated };
  },
});

/** Remove a rate. Trips already saved keep the rate they used. */
export const removeRate = mutation({
  args: { rateId: v.id("mileageRates") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "mileage", "admin.access");
    const rate = await ctx.db.get(args.rateId);
    if (!rate || rate.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Rate was not found.");
    await ctx.db.delete(rate._id);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "mileage.rate_removed",
      entityTable: "mileageRates",
      entityId: rate._id,
      beforeJson: JSON.stringify({ unit: rate.unit, currency: rate.currency, rateMinor: rate.rateMinor, effectiveFrom: rate.effectiveFrom }),
    });
    return { removed: true };
  },
});

/* ---------------------------------- reads ---------------------------------- */

export const list = query({
  args: {
    /** "mine" (default) or "all" (approvers only). */
    who: v.optional(v.union(v.literal("mine"), v.literal("all"))),
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    projectId: v.optional(v.id("projects")),
    vehicleId: v.optional(v.id("vehicles")),
    status: v.optional(entryStatus),
    from: v.optional(v.string()),
    to: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireMileage(ctx);
    const tenantId = access.company._id;
    const manager = canManageEntries(access);
    const all = args.who === "all";
    if ((all || args.userId || args.personId) && !manager) {
      throw itamError("FORBIDDEN", "Missing permission timesheets.approve.");
    }
    const from = args.from && isDay(args.from) ? args.from : "0000-00-00";
    const to = args.to && isDay(args.to) ? args.to : "9999-99-99";
    let rows: Doc<"mileageTrips">[];
    if (args.projectId) {
      const projectId = args.projectId;
      rows = await ctx.db
        .query("mileageTrips")
        .withIndex("by_project_and_day", (q) => q.eq("projectId", projectId).gte("day", from).lte("day", to))
        .order("desc")
        .take(LIST_LIMIT);
      rows = rows.filter((row) => row.tenantId === tenantId);
    } else if (args.vehicleId) {
      const vehicleId = args.vehicleId;
      rows = await ctx.db
        .query("mileageTrips")
        .withIndex("by_vehicle_and_day", (q) => q.eq("vehicleId", vehicleId).gte("day", from).lte("day", to))
        .order("desc")
        .take(LIST_LIMIT);
      rows = rows.filter((row) => row.tenantId === tenantId);
    } else if (args.personId) {
      const personId = args.personId;
      rows = await ctx.db
        .query("mileageTrips")
        .withIndex("by_company_person_day", (q) => q.eq("tenantId", tenantId).eq("driverPersonId", personId).gte("day", from).lte("day", to))
        .order("desc")
        .take(LIST_LIMIT);
    } else if (all && args.status) {
      const status = args.status;
      rows = await ctx.db
        .query("mileageTrips")
        .withIndex("by_company_status_day", (q) => q.eq("tenantId", tenantId).eq("status", status).gte("day", from).lte("day", to))
        .order("desc")
        .take(LIST_LIMIT);
    } else if (all) {
      rows = await ctx.db
        .query("mileageTrips")
        .withIndex("by_company_and_day", (q) => q.eq("tenantId", tenantId).gte("day", from).lte("day", to))
        .order("desc")
        .take(LIST_LIMIT);
    } else {
      const userId = args.userId ?? access.user._id;
      rows = await ctx.db
        .query("mileageTrips")
        .withIndex("by_company_driver_day", (q) => q.eq("tenantId", tenantId).eq("driverUserId", userId).gte("day", from).lte("day", to))
        .order("desc")
        .take(LIST_LIMIT);
    }
    // A non-approver only ever sees their own trips, whatever the filter.
    if (!manager) rows = rows.filter((row) => row.driverUserId === access.user._id || row.createdByUserId === access.user._id);
    if (args.status) rows = rows.filter((row) => row.status === args.status);
    const trips = await describeTrips(ctx, tenantId, rows);
    return {
      trips,
      totals: tripTotals(rows, access.modules.distanceUnit),
      capped: rows.length >= LIST_LIMIT,
    };
  },
});

export async function describeTrips(ctx: Reader, tenantId: Id<"tenants">, rows: Doc<"mileageTrips">[]) {
  const names = new Map<string, string | null>();
  const nameOf = async (id: Id<"projects"> | Id<"vehicles"> | Id<"locations"> | undefined) => {
    if (!id) return null;
    if (!names.has(id)) {
      const doc = await ctx.db.get(id);
      names.set(id, doc && doc.tenantId === tenantId ? doc.name : null);
    }
    return names.get(id) ?? null;
  };
  const trips = [];
  for (const row of rows) {
    trips.push({
      id: row._id,
      day: row.day,
      driverUserId: row.driverUserId ?? null,
      driverPersonId: row.driverPersonId ?? null,
      driverName: row.driverName,
      projectId: row.projectId ?? null,
      projectName: await nameOf(row.projectId),
      vehicleId: row.vehicleId ?? null,
      vehicleName: await nameOf(row.vehicleId),
      fromLocationId: row.fromLocationId ?? null,
      from: (await nameOf(row.fromLocationId)) ?? row.fromText ?? null,
      toLocationId: row.toLocationId ?? null,
      to: (await nameOf(row.toLocationId)) ?? row.toText ?? null,
      fromText: row.fromText ?? null,
      toText: row.toText ?? null,
      stops: await describeStops(row.stops, nameOf),
      legDistances: row.legDistances ?? null,
      odometerStart: row.odometerStart ?? null,
      odometerEnd: row.odometerEnd ?? null,
      roundTrip: row.roundTrip,
      distance: row.distance,
      unit: row.unit,
      purpose: row.purpose,
      notes: row.notes ?? null,
      rateMinor: row.rateMinor ?? null,
      currency: row.currency ?? null,
      reimbursementMinor: row.reimbursementMinor ?? null,
      expenseMinor: row.expenseMinor ?? null,
      expenseCurrency: row.expenseCurrency ?? row.currency ?? null,
      status: row.status,
      rejectReason: row.rejectReason ?? null,
      submittedAt: row.submittedAt ?? null,
      decidedAt: row.decidedAt ?? null,
      paidAt: row.paidAt ?? null,
      createdAt: row.createdAt,
    });
  }
  return trips;
}

async function describeStops(
  stops: Doc<"mileageTrips">["stops"],
  nameOf: (id: Id<"locations"> | undefined) => Promise<string | null>,
) {
  const described = [];
  for (const stop of stops ?? []) {
    described.push({ locationId: stop.locationId ?? null, name: (await nameOf(stop.locationId)) ?? stop.text ?? "", text: stop.text ?? null });
  }
  return described;
}

/** Distance in the company unit and money per currency; counted = approved or paid. */
export function tripTotals(rows: Doc<"mileageTrips">[], unit: DistanceUnit) {
  let distance = 0;
  let countedDistance = 0;
  const money = new Map<string, { currency: string; reimbursementMinor: number; expenseMinor: number; countedMinor: number }>();
  const get = (currency: string) => {
    let row = money.get(currency);
    if (!row) {
      row = { currency, reimbursementMinor: 0, expenseMinor: 0, countedMinor: 0 };
      money.set(currency, row);
    }
    return row;
  };
  let missingRate = 0;
  for (const row of rows) {
    if (row.status === "rejected") continue;
    const converted = convertDistance(row.distance, row.unit, unit);
    distance += converted;
    const counts = entryCounts(row.status);
    if (counts) countedDistance += converted;
    if (row.currency && row.reimbursementMinor !== undefined) {
      const line = get(row.currency);
      line.reimbursementMinor += row.reimbursementMinor;
      if (counts) line.countedMinor += row.reimbursementMinor;
    } else {
      missingRate += 1;
    }
    const expenseCurrency = row.expenseCurrency ?? row.currency;
    if (row.expenseMinor && expenseCurrency) {
      const line = get(expenseCurrency);
      line.expenseMinor += row.expenseMinor;
      if (counts) line.countedMinor += row.expenseMinor;
    }
  }
  return {
    unit,
    trips: rows.filter((row) => row.status !== "rejected").length,
    distance: roundDistance(distance),
    countedDistance: roundDistance(countedDistance),
    money: [...money.values()].sort((left, right) => left.currency.localeCompare(right.currency)),
    missingRate,
  };
}

export const get = query({
  args: { tripId: v.id("mileageTrips") },
  handler: async (ctx, args) => {
    const access = await requireMileage(ctx);
    const trip = await requireEntry(ctx, access, "mileageTrips", args.tripId);
    const [described] = await describeTrips(ctx, access.company._id, [trip]);
    const decidedBy = trip.decidedByUserId ? await ctx.db.get(trip.decidedByUserId) : null;
    const files = await ctx.db
      .query("attachments")
      .withIndex("by_company_and_owner", (q) =>
        q.eq("tenantId", access.company._id).eq("ownerTable", "mileageTrips").eq("ownerId", trip._id),
      )
      .take(TRIP_FILES_MAX);
    const attachments = [];
    for (const file of files) {
      attachments.push({
        id: file._id,
        kind: file.kind,
        fileName: file.fileName,
        contentType: file.contentType,
        url: await storedFileUrl(ctx, file),
        createdAt: file.createdAt,
      });
    }
    const owner = entryOwnerId(trip) === access.user._id || trip.createdByUserId === access.user._id;
    return {
      trip: described,
      decidedByName: decidedBy && decidedBy.tenantId === access.company._id ? decidedBy.displayName : null,
      attachments,
      can: {
        edit: canEdit(access, trip),
        submit: hasFeature(access.modules, "approvals") && owner && (trip.status === "draft" || trip.status === "rejected"),
        decide: canManageEntries(access) && hasFeature(access.modules, "approvals"),
        pay: canManageEntries(access) && trip.status === "approved",
      },
    };
  },
});

function canEdit(access: EntryActor, trip: Doc<"mileageTrips">) {
  try {
    assertEditable(access, trip);
    return true;
  } catch {
    return false;
  }
}

/* --------------------------------- writes ---------------------------------- */

const tripFields = {
  day: v.string(),
  driverUserId: v.optional(v.id("users")),
  driverPersonId: v.optional(v.id("directoryPeople")),
  projectId: v.optional(v.id("projects")),
  vehicleId: v.optional(v.id("vehicles")),
  fromLocationId: v.optional(v.id("locations")),
  fromText: v.optional(v.string()),
  toLocationId: v.optional(v.id("locations")),
  toText: v.optional(v.string()),
  /** Places between from and to, in order. Unset or empty means a direct trip. */
  stops: v.optional(v.array(v.object({ locationId: v.optional(v.id("locations")), text: v.optional(v.string()) }))),
  /** One distance per leg (stops + 1) instead of a single distance; not with odometer readings. */
  legDistances: v.optional(v.array(v.number())),
  distance: v.optional(v.number()),
  odometerStart: v.optional(v.number()),
  odometerEnd: v.optional(v.number()),
  roundTrip: v.boolean(),
  /** Unset means the company unit. */
  unit: v.optional(distanceUnit),
  purpose: v.string(),
  notes: v.optional(v.string()),
  expenseMinor: v.optional(v.number()),
  expenseCurrency: v.optional(v.string()),
  /** Submit for approval right away (Approvals on). */
  submit: v.optional(v.boolean()),
};

type TripInput = {
  day: string;
  driverUserId?: Id<"users">;
  driverPersonId?: Id<"directoryPeople">;
  projectId?: Id<"projects">;
  vehicleId?: Id<"vehicles">;
  fromLocationId?: Id<"locations">;
  fromText?: string;
  toLocationId?: Id<"locations">;
  toText?: string;
  stops?: { locationId?: Id<"locations">; text?: string }[];
  legDistances?: number[];
  distance?: number;
  odometerStart?: number;
  odometerEnd?: number;
  roundTrip: boolean;
  unit?: DistanceUnit;
  purpose: string;
  notes?: string;
  expenseMinor?: number;
  expenseCurrency?: string;
  submit?: boolean;
};

async function cleanTrip(ctx: MutationCtx, access: EntryActor, input: TripInput) {
  const tenantId = access.company._id;
  if (!isDay(input.day)) throw itamError("BAD_REQUEST", "Choose the day of the trip.");
  const person = await resolveEntryPerson(ctx, access, { userId: input.driverUserId, personId: input.driverPersonId });
  if (access.modules.entriesNeedProject && !input.projectId) {
    throw itamError("BAD_REQUEST", "Choose the project this trip was for.");
  }
  if (input.projectId && !hasFeature(access.modules, "projects")) {
    throw itamError("BAD_REQUEST", "Projects are turned off for this company.");
  }
  const project = await optionalProject(ctx, tenantId, input.projectId);
  let vehicle: Doc<"vehicles"> | null = null;
  if (input.vehicleId) {
    if (!hasFeature(access.modules, "vehicles")) throw itamError("BAD_REQUEST", "Vehicles are turned off for this company.");
    vehicle = await ctx.db.get(input.vehicleId);
    if (!vehicle || vehicle.tenantId !== tenantId) throw itamError("NOT_FOUND", "Vehicle was not found.");
    if (vehicle.isArchived) throw itamError("BAD_REQUEST", "That vehicle is archived.");
  }
  const unit = vehicle?.unit ?? input.unit ?? access.modules.distanceUnit;
  const rawStops = input.stops ?? [];
  if (rawStops.length > TRIP_STOPS_MAX) throw itamError("BAD_REQUEST", `A trip can have at most ${TRIP_STOPS_MAX} stops.`);
  const stops = rawStops.map((stop) =>
    stop.locationId ? { locationId: stop.locationId } : { text: stop.text?.trim().slice(0, PLACE_MAX) || undefined },
  );
  if (stops.some((stop) => !("locationId" in stop) && !stop.text)) throw itamError("BAD_REQUEST", "Name every stop, or remove the empty ones.");
  const odometer = input.odometerStart !== undefined || input.odometerEnd !== undefined;
  const legs = !odometer && input.legDistances?.length ? input.legDistances : undefined;
  if (legs && legs.length !== stops.length + 1) {
    throw itamError("BAD_REQUEST", "Enter one distance for each leg: from the start to each stop, then to the end.");
  }
  for (const id of [input.fromLocationId, input.toLocationId, ...stops.map((stop) => ("locationId" in stop ? stop.locationId : undefined))]) {
    if (!id) continue;
    const location = await ctx.db.get(id);
    if (!location || location.tenantId !== tenantId) throw itamError("NOT_FOUND", "A location was not found.");
  }
  const fromText = input.fromLocationId ? undefined : input.fromText?.trim().slice(0, PLACE_MAX) || undefined;
  const toText = input.toLocationId ? undefined : input.toText?.trim().slice(0, PLACE_MAX) || undefined;
  const distance = tripDistance({
    distance: input.distance,
    odometerStart: input.odometerStart,
    odometerEnd: input.odometerEnd,
    legs,
    roundTrip: input.roundTrip,
  });
  if (!distance.ok) throw itamError("BAD_REQUEST", distance.error);
  const purpose = input.purpose.trim().replace(/\s+/g, " ");
  if (!purpose) throw itamError("BAD_REQUEST", "Say what the trip was for.");
  if (purpose.length > PURPOSE_MAX) throw itamError("BAD_REQUEST", `The purpose is at most ${PURPOSE_MAX} characters.`);
  const notes = input.notes?.trim() ?? "";
  if (notes.length > NOTES_MAX) throw itamError("BAD_REQUEST", `Notes are at most ${NOTES_MAX} characters.`);
  const rate = rateOn(await loadRates(ctx, tenantId), unit, input.day);
  const expenseCurrency = input.expenseMinor ? input.expenseCurrency?.trim().toUpperCase() || rate?.currency : undefined;
  if (input.expenseMinor) {
    const moneyError = validateMoney(input.expenseMinor, expenseCurrency);
    if (moneyError) throw itamError("BAD_REQUEST", moneyError.replace("Purchase cost", "Tolls and parking"));
  }
  return {
    fields: {
      day: input.day,
      driverUserId: person.userId,
      driverPersonId: person.personId,
      driverName: person.name,
      projectId: project?._id,
      vehicleId: vehicle?._id,
      fromLocationId: input.fromLocationId,
      fromText,
      toLocationId: input.toLocationId,
      toText,
      stops: stops.length ? stops : undefined,
      legDistances: legs?.map((leg) => Math.round(leg * 10) / 10),
      odometerStart: input.odometerStart ?? undefined,
      odometerEnd: input.odometerEnd ?? undefined,
      roundTrip: input.roundTrip,
      distance: distance.total,
      unit,
      purpose,
      notes: notes || undefined,
      rateMinor: rate?.rateMinor,
      currency: rate?.currency,
      reimbursementMinor: rate ? reimbursementMinor(distance.total, rate.rateMinor) : undefined,
      expenseMinor: input.expenseMinor || undefined,
      expenseCurrency: input.expenseMinor ? expenseCurrency : undefined,
    },
    vehicle,
  };
}

/**
 * The vehicle's odometer follows its highest reading. A start reading below
 * the last known one is returned as a warning; the trip still saves.
 */
async function noteOdometer(ctx: MutationCtx, vehicle: Doc<"vehicles"> | null, start?: number, end?: number) {
  if (!vehicle) return null;
  let warning: string | null = null;
  if (start !== undefined && vehicle.odometer !== undefined && start < vehicle.odometer) {
    warning = `The starting odometer (${start}) is below the last reading for ${vehicle.name} (${vehicle.odometer}).`;
  }
  if (end !== undefined && (vehicle.odometer === undefined || end > vehicle.odometer)) {
    await ctx.db.patch(vehicle._id, { odometer: end, updatedAt: Date.now() });
  }
  return warning;
}

function clean<T extends Record<string, unknown>>(value: T) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

export const create = mutation({
  args: tripFields,
  handler: async (ctx, args) => {
    const access = await requireMileage(ctx);
    const { fields, vehicle } = await cleanTrip(ctx, access, args);
    const status = savedStatus(access.modules, args.submit === true);
    const now = Date.now();
    const tripId = await ctx.db.insert("mileageTrips", {
      tenantId: access.company._id,
      ...clean(fields),
      status,
      ...(status === "submitted" ? { submittedAt: now } : {}),
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    const warning = await noteOdometer(ctx, vehicle, fields.odometerStart, fields.odometerEnd);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "mileage.trip_logged",
      entityTable: "mileageTrips",
      entityId: tripId,
      afterJson: JSON.stringify({ day: fields.day, distance: fields.distance, unit: fields.unit, status, projectId: fields.projectId ?? null }),
    });
    if (fields.projectId) await auditProject(ctx, access, fields.projectId, "projects.trip_logged", { tripId, distance: fields.distance });
    if (status === "submitted") await notifySubmitted(ctx, access, "trip", 1);
    return { tripId, status, warning, rateMissing: fields.rateMinor === undefined };
  },
});

export const update = mutation({
  args: { tripId: v.id("mileageTrips"), ...tripFields },
  handler: async (ctx, { tripId, ...input }) => {
    const access = await requireMileage(ctx);
    const trip = await requireEntry(ctx, access, "mileageTrips", tripId);
    assertEditable(access, trip);
    const { fields, vehicle } = await cleanTrip(ctx, access, input);
    // An approver editing a submitted trip keeps it submitted; an owner's edit goes back to draft or submitted.
    const status =
      trip.status === "submitted" && !input.submit ? "submitted" : savedStatus(access.modules, input.submit === true);
    const now = Date.now();
    await ctx.db.replace(trip._id, {
      tenantId: trip.tenantId,
      ...clean(fields),
      status,
      ...(status === "submitted" ? { submittedAt: trip.submittedAt ?? now } : {}),
      createdByUserId: trip.createdByUserId,
      createdAt: trip.createdAt,
      updatedAt: now,
    });
    const warning = await noteOdometer(ctx, vehicle, fields.odometerStart, fields.odometerEnd);
    await writeAudit(ctx, {
      tenantId: trip.tenantId,
      actorUserId: access.user._id,
      action: "mileage.trip_updated",
      entityTable: "mileageTrips",
      entityId: trip._id,
      beforeJson: JSON.stringify({ day: trip.day, distance: trip.distance, status: trip.status }),
      afterJson: JSON.stringify({ day: fields.day, distance: fields.distance, status }),
    });
    if (status === "submitted" && trip.status !== "submitted") await notifySubmitted(ctx, access, "trip", 1);
    return { tripId: trip._id, status, warning, rateMissing: fields.rateMinor === undefined };
  },
});

export const remove = mutation({
  args: { tripId: v.id("mileageTrips") },
  handler: async (ctx, args) => {
    const access = await requireMileage(ctx);
    const trip = await requireEntry(ctx, access, "mileageTrips", args.tripId);
    assertEditable(access, trip);
    const files = await ctx.db
      .query("attachments")
      .withIndex("by_company_and_owner", (q) => q.eq("tenantId", trip.tenantId).eq("ownerTable", "mileageTrips").eq("ownerId", trip._id))
      .take(TRIP_FILES_MAX);
    for (const file of files) {
      await deleteStoredFile(ctx, file);
      await ctx.db.delete(file._id);
    }
    await ctx.db.delete(trip._id);
    await writeAudit(ctx, {
      tenantId: trip.tenantId,
      actorUserId: access.user._id,
      action: "mileage.trip_removed",
      entityTable: "mileageTrips",
      entityId: trip._id,
      beforeJson: JSON.stringify({ day: trip.day, distance: trip.distance, driverName: trip.driverName, status: trip.status }),
    });
    return { removed: true };
  },
});

/** Submit, approve, reject, mark paid, or reopen a paid trip, for one or more trips. */
export const decide = mutation({
  args: {
    tripIds: v.array(v.id("mileageTrips")),
    decision: v.union(v.literal("submit"), v.literal("approve"), v.literal("reject"), v.literal("pay"), v.literal("reopen")),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireMileage(ctx);
    if (args.tripIds.length === 0 || args.tripIds.length > 200) throw itamError("BAD_REQUEST", "Choose 1 to 200 trips.");
    const reason = args.reason?.trim().slice(0, 300);
    if (args.decision === "reject" && !reason) throw itamError("BAD_REQUEST", "Say why the trip is rejected.");
    let changed = 0;
    for (const tripId of args.tripIds) {
      const trip = await requireEntry(ctx, access, "mileageTrips", tripId);
      const result = applyDecision(access, trip, args.decision);
      if (!result) continue;
      await ctx.db.patch(trip._id, {
        ...result.patch,
        ...(args.decision === "reject" ? { rejectReason: reason } : {}),
        updatedAt: Date.now(),
      });
      await writeAudit(ctx, {
        tenantId: trip.tenantId,
        actorUserId: access.user._id,
        action: `mileage.trip_${result.status}`,
        entityTable: "mileageTrips",
        entityId: trip._id,
        beforeJson: JSON.stringify({ status: trip.status }),
        afterJson: JSON.stringify({ status: result.status, ...(reason ? { reason } : {}) }),
      });
      if (result.status === "approved" && args.decision === "approve") {
        await notifyDecision(ctx, access, entryOwnerId(trip), "approved", `trip on ${trip.day}`);
      }
      if (result.status === "rejected") {
        await notifyDecision(ctx, access, entryOwnerId(trip), "rejected", `trip on ${trip.day}`, reason);
      }
      changed += 1;
    }
    if (args.decision === "submit" && changed > 0) await notifySubmitted(ctx, access, changed === 1 ? "trip" : "trips", changed);
    return { changed };
  },
});

async function auditProject(ctx: MutationCtx, access: EntryActor, projectId: Id<"projects">, action: string, after: object) {
  await writeAudit(ctx, {
    tenantId: access.company._id,
    actorUserId: access.user._id,
    action,
    entityTable: "projects",
    entityId: projectId,
    afterJson: JSON.stringify(after),
  });
}

/* ------------------------------- attachments ------------------------------- */

/** Upload URL for a toll/parking receipt (PDF or image) or an odometer photo. */
export const uploadUrl = mutation({
  args: { tripId: v.id("mileageTrips"), kind: v.union(v.literal("receipt"), v.literal("photo")) },
  handler: async (ctx, args) => {
    const access = await requireMileage(ctx);
    const trip = await requireEntry(ctx, access, "mileageTrips", args.tripId);
    assertEditable(access, trip);
    return { uploadUrl: await fileUploadUrl(access.company._id, args.kind === "receipt" ? "invoice" : "photo") };
  },
});

export const recordFile = mutation({
  args: {
    tripId: v.id("mileageTrips"),
    kind: v.union(v.literal("receipt"), v.literal("photo")),
    storageId: v.string(),
    fileName: v.string(),
    contentType: v.string(),
  },
  handler: async (ctx, args) => {
    const access = await requireMileage(ctx);
    const trip = await requireEntry(ctx, access, "mileageTrips", args.tripId);
    assertEditable(access, trip);
    const existing = await ctx.db
      .query("attachments")
      .withIndex("by_company_and_owner", (q) => q.eq("tenantId", trip.tenantId).eq("ownerTable", "mileageTrips").eq("ownerId", trip._id))
      .take(TRIP_FILES_MAX);
    const purpose = args.kind === "receipt" ? "invoice" : "photo";
    const file = await resolveUpload(ctx, access.company._id, args.storageId, purpose);
    if (!file) throw itamError("BAD_REQUEST", "Upload the file before recording it.");
    if (existing.length >= TRIP_FILES_MAX) {
      await discardUploaded(ctx, file);
      throw itamError("BAD_REQUEST", `A trip can have at most ${TRIP_FILES_MAX} files.`);
    }
    const fileName = args.fileName.trim().slice(0, 120) || "file";
    const contentType = args.contentType.trim().toLowerCase().slice(0, 80);
    const attachmentId = await ctx.db.insert("attachments", {
      tenantId: trip.tenantId,
      ownerTable: "mileageTrips",
      ownerId: trip._id,
      ...uploadFields(file),
      kind: args.kind === "receipt" ? "document" : "photo",
      fileName,
      contentType,
      createdByUserId: access.user._id,
      createdAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId: trip.tenantId,
      actorUserId: access.user._id,
      action: "mileage.file_added",
      entityTable: "mileageTrips",
      entityId: trip._id,
      afterJson: JSON.stringify({ attachmentId, kind: args.kind, fileName }),
    });
    if (args.kind === "photo" && /hei[cf]/.test(contentType)) {
      await ctx.scheduler.runAfter(0, internal.photoConvert.convertAttachment, { attachmentId });
    }
    return { attachmentId };
  },
});

export const removeFile = mutation({
  args: { attachmentId: v.id("attachments") },
  handler: async (ctx, args) => {
    const access = await requireMileage(ctx);
    const file = await ctx.db.get(args.attachmentId);
    if (!file || file.tenantId !== access.company._id || file.ownerTable !== "mileageTrips") {
      throw itamError("NOT_FOUND", "File was not found.");
    }
    const tripId = ctx.db.normalizeId("mileageTrips", file.ownerId);
    if (!tripId) throw itamError("NOT_FOUND", "File was not found.");
    const trip = await requireEntry(ctx, access, "mileageTrips", tripId);
    assertEditable(access, trip);
    await deleteStoredFile(ctx, file);
    await ctx.db.delete(file._id);
    await writeAudit(ctx, {
      tenantId: trip.tenantId,
      actorUserId: access.user._id,
      action: "mileage.file_removed",
      entityTable: "mileageTrips",
      entityId: trip._id,
      beforeJson: JSON.stringify({ attachmentId: file._id, fileName: file.fileName }),
    });
    return { removed: true };
  },
});

/* -------------------------------- statement -------------------------------- */

/**
 * A printable reimbursement statement (#95) for one person and one period:
 * their approved and paid trips, distance, and amounts. Approvers can print
 * anyone's; others only their own.
 */
export const statement = query({
  args: {
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    from: v.string(),
    to: v.string(),
  },
  handler: async (ctx, args) => {
    const access = await requireMileage(ctx);
    if (!isDay(args.from) || !isDay(args.to) || args.to < args.from) throw itamError("BAD_REQUEST", "Choose a date range.");
    const tenantId = access.company._id;
    const forOther = (args.userId && args.userId !== access.user._id) || args.personId;
    if (forOther && !canManageEntries(access)) throw itamError("FORBIDDEN", "Missing permission timesheets.approve.");
    let rows: Doc<"mileageTrips">[];
    let name: string;
    if (args.personId) {
      const personId = args.personId;
      const person = await ctx.db.get(personId);
      if (!person || person.tenantId !== tenantId) throw itamError("NOT_FOUND", "That person is not in this company.");
      name = person.displayName;
      rows = await ctx.db
        .query("mileageTrips")
        .withIndex("by_company_person_day", (q) => q.eq("tenantId", tenantId).eq("driverPersonId", personId).gte("day", args.from).lte("day", args.to))
        .take(LIST_LIMIT);
    } else {
      const userId = args.userId ?? access.user._id;
      const user = await ctx.db.get(userId);
      if (!user || user.tenantId !== tenantId) throw itamError("NOT_FOUND", "That person is not in this company.");
      name = user.displayName;
      rows = await ctx.db
        .query("mileageTrips")
        .withIndex("by_company_driver_day", (q) => q.eq("tenantId", tenantId).eq("driverUserId", userId).gte("day", args.from).lte("day", args.to))
        .take(LIST_LIMIT);
    }
    const counted = rows.filter((row) => entryCounts(row.status)).sort((left, right) => left.day.localeCompare(right.day));
    return {
      company: access.company.brandName || access.company.name,
      person: name,
      from: args.from,
      to: args.to,
      unit: access.modules.distanceUnit,
      unitLabel: DISTANCE_UNIT_LABELS[access.modules.distanceUnit].plural,
      trips: await describeTrips(ctx, tenantId, counted),
      totals: tripTotals(counted, access.modules.distanceUnit),
      excluded: rows.length - counted.length,
      generatedAt: Date.now(),
    };
  },
});

