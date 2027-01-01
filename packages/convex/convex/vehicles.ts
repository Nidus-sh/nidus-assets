/**
 * Vehicles for mileage (#93): company or personal, with the latest odometer
 * reading (trips move it forward) and an optional service interval by
 * distance or months. A daily cron sends one reminder when service is due.
 */
import { DEMO_COMPANY_SLUG, isDay, NOTES_MAX, roundDistance, vehicleServiceDue } from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, mutation, query } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { canManageEntries } from "./lib/entries";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules, requireFeature } from "./lib/features";
import { notifyUsers } from "./lib/notifyFanout";
import { approverIds } from "./lib/entries";
import { distanceUnit, vehicleOwnership } from "./validators";

async function requireVehicles(ctx: Parameters<typeof requireFeature>[0]) {
  const access = await requireFeature(ctx, "vehicles");
  return access;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

export const list = query({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireVehicles(ctx);
    const tenantId = access.company._id;
    const rows = await ctx.db
      .query("vehicles")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(500);
    if (args.includeArchived) {
      rows.push(
        ...(await ctx.db
          .query("vehicles")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
          .take(500)),
      );
    }
    const day = today();
    const vehicles = [];
    for (const row of rows) {
      const driver = row.driverUserId ? await ctx.db.get(row.driverUserId) : null;
      const due = vehicleServiceDue(row, day);
      vehicles.push({
        id: row._id,
        name: row.name,
        plate: row.plate ?? null,
        make: row.make ?? null,
        model: row.model ?? null,
        year: row.year ?? null,
        ownership: row.ownership,
        driverUserId: row.driverUserId ?? null,
        driverName: driver && driver.tenantId === tenantId ? driver.displayName : null,
        assetId: row.assetId ?? null,
        odometer: row.odometer ?? null,
        unit: row.unit,
        serviceDue: due.due,
        serviceReason: due.reason,
        isArchived: row.isArchived,
      });
    }
    vehicles.sort((left, right) => left.name.localeCompare(right.name));
    return { vehicles, canManage: canManageEntries(access) };
  },
});

export const get = query({
  args: { vehicleId: v.id("vehicles") },
  handler: async (ctx, args) => {
    const access = await requireVehicles(ctx);
    const tenantId = access.company._id;
    const vehicle = await ctx.db.get(args.vehicleId);
    if (!vehicle || vehicle.tenantId !== tenantId) throw itamError("NOT_FOUND", "Vehicle was not found.");
    const driver = vehicle.driverUserId ? await ctx.db.get(vehicle.driverUserId) : null;
    const asset = vehicle.assetId ? await ctx.db.get(vehicle.assetId) : null;
    const trips = await ctx.db
      .query("mileageTrips")
      .withIndex("by_vehicle_and_day", (q) => q.eq("vehicleId", vehicle._id))
      .take(5000);
    const counted = trips.filter((trip) => trip.tenantId === tenantId && trip.status !== "rejected");
    const due = vehicleServiceDue(vehicle, today());
    return {
      vehicle: {
        id: vehicle._id,
        name: vehicle.name,
        plate: vehicle.plate ?? null,
        make: vehicle.make ?? null,
        model: vehicle.model ?? null,
        year: vehicle.year ?? null,
        ownership: vehicle.ownership,
        driverUserId: vehicle.driverUserId ?? null,
        driverName: driver && driver.tenantId === tenantId ? driver.displayName : null,
        assetId: asset && asset.tenantId === tenantId ? asset._id : null,
        assetTag: asset && asset.tenantId === tenantId ? asset.assetTag : null,
        odometer: vehicle.odometer ?? null,
        unit: vehicle.unit,
        serviceIntervalDistance: vehicle.serviceIntervalDistance ?? null,
        serviceIntervalMonths: vehicle.serviceIntervalMonths ?? null,
        lastServiceOdometer: vehicle.lastServiceOdometer ?? null,
        lastServiceDay: vehicle.lastServiceDay ?? null,
        notes: vehicle.notes ?? null,
        isArchived: vehicle.isArchived,
      },
      serviceDue: due.due,
      serviceReason: due.reason,
      tripCount: counted.length,
      totalDistance: roundDistance(counted.reduce((sum, trip) => sum + (trip.unit === vehicle.unit ? trip.distance : 0), 0)),
      canManage: canManageEntries(access),
    };
  },
});

const vehicleFields = {
  name: v.string(),
  plate: v.optional(v.string()),
  make: v.optional(v.string()),
  model: v.optional(v.string()),
  year: v.optional(v.number()),
  ownership: vehicleOwnership,
  driverUserId: v.optional(v.id("users")),
  assetId: v.optional(v.id("assets")),
  odometer: v.optional(v.number()),
  unit: v.optional(distanceUnit),
  serviceIntervalDistance: v.optional(v.number()),
  serviceIntervalMonths: v.optional(v.number()),
  lastServiceOdometer: v.optional(v.number()),
  lastServiceDay: v.optional(v.string()),
  notes: v.optional(v.string()),
};

type VehicleInput = {
  name: string;
  plate?: string;
  make?: string;
  model?: string;
  year?: number;
  ownership: "company" | "personal";
  driverUserId?: Id<"users">;
  assetId?: Id<"assets">;
  odometer?: number;
  unit?: "mi" | "km";
  serviceIntervalDistance?: number;
  serviceIntervalMonths?: number;
  lastServiceOdometer?: number;
  lastServiceDay?: string;
  notes?: string;
};

function short(value: string | undefined, max: number, label: string) {
  const text = value?.trim() ?? "";
  if (text.length > max) throw itamError("BAD_REQUEST", `${label} is at most ${max} characters.`);
  return text || undefined;
}

function positive(value: number | undefined, label: string, integer = false) {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value < 0 || value > 10_000_000 || (integer && !Number.isInteger(value))) {
    throw itamError("BAD_REQUEST", `${label} must be a positive number.`);
  }
  return value;
}

export const save = mutation({
  args: { vehicleId: v.optional(v.id("vehicles")), ...vehicleFields },
  handler: async (ctx, { vehicleId, ...input }: { vehicleId?: Id<"vehicles"> } & VehicleInput) => {
    const access = await requireVehicles(ctx);
    const tenantId = access.company._id;
    const existing = vehicleId ? await ctx.db.get(vehicleId) : null;
    if (vehicleId && (!existing || existing.tenantId !== tenantId)) throw itamError("NOT_FOUND", "Vehicle was not found.");
    // Approvers manage every vehicle; anyone may add or edit their own personal vehicle.
    const own = input.ownership === "personal" && (input.driverUserId ?? access.user._id) === access.user._id;
    const ownExisting = !existing || (existing.ownership === "personal" && existing.driverUserId === access.user._id);
    if (!canManageEntries(access) && !(own && ownExisting)) {
      throw itamError("FORBIDDEN", "Only approvers manage company vehicles. You can add your own personal vehicle.");
    }
    const name = short(input.name, 80, "A vehicle name");
    if (!name) throw itamError("BAD_REQUEST", "Give the vehicle a name.");
    if (input.year !== undefined && (!Number.isInteger(input.year) || input.year < 1950 || input.year > 2100)) {
      throw itamError("BAD_REQUEST", "Enter a real model year.");
    }
    const driverUserId = input.ownership === "personal" && !input.driverUserId ? access.user._id : input.driverUserId;
    if (driverUserId) {
      const driver = await ctx.db.get(driverUserId);
      if (!driver || driver.tenantId !== tenantId) throw itamError("NOT_FOUND", "The driver is not in this company.");
    }
    if (input.assetId) {
      const asset = await ctx.db.get(input.assetId);
      if (!asset || asset.tenantId !== tenantId) throw itamError("NOT_FOUND", "Asset was not found.");
    }
    if (input.lastServiceDay && !isDay(input.lastServiceDay)) throw itamError("BAD_REQUEST", "The last service date must be a real day.");
    const notes = short(input.notes, NOTES_MAX, "Notes");
    const now = Date.now();
    const fields = {
      name,
      plate: short(input.plate, 20, "A plate"),
      make: short(input.make, 60, "Make"),
      model: short(input.model, 60, "Model"),
      year: input.year,
      ownership: input.ownership,
      driverUserId,
      assetId: input.assetId,
      odometer: positive(input.odometer, "The odometer"),
      unit: input.unit ?? existing?.unit ?? access.modules.distanceUnit,
      serviceIntervalDistance: positive(input.serviceIntervalDistance, "The service distance") || undefined,
      serviceIntervalMonths: positive(input.serviceIntervalMonths, "The service months", true) || undefined,
      lastServiceOdometer: positive(input.lastServiceOdometer, "The last service odometer"),
      lastServiceDay: input.lastServiceDay || undefined,
      notes,
    };
    const serviceChanged =
      existing &&
      (existing.lastServiceDay !== fields.lastServiceDay || existing.lastServiceOdometer !== fields.lastServiceOdometer);
    const clean = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as typeof fields;
    let id: Id<"vehicles">;
    if (existing) {
      await ctx.db.replace(existing._id, {
        tenantId,
        ...clean,
        ...(existing.serviceNotifiedAt && !serviceChanged ? { serviceNotifiedAt: existing.serviceNotifiedAt } : {}),
        isArchived: existing.isArchived,
        ...(existing.archivedAt ? { archivedAt: existing.archivedAt } : {}),
        createdAt: existing.createdAt,
        updatedAt: now,
      });
      id = existing._id;
    } else {
      id = await ctx.db.insert("vehicles", { tenantId, ...clean, isArchived: false, createdAt: now, updatedAt: now });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: existing ? "vehicles.updated" : "vehicles.created",
      entityTable: "vehicles",
      entityId: id,
      afterJson: JSON.stringify({ name, ownership: input.ownership, odometer: fields.odometer ?? null }),
    });
    return { vehicleId: id };
  },
});

/** Record a service now: the current odometer and today become the last service. */
export const recordService = mutation({
  args: { vehicleId: v.id("vehicles"), odometer: v.optional(v.number()), day: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireVehicles(ctx);
    const vehicle = await ctx.db.get(args.vehicleId);
    if (!vehicle || vehicle.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Vehicle was not found.");
    if (!canManageEntries(access) && vehicle.driverUserId !== access.user._id) {
      throw itamError("FORBIDDEN", "Only approvers or the vehicle's driver record service.");
    }
    const day = args.day ?? today();
    if (!isDay(day)) throw itamError("BAD_REQUEST", "Choose the service day.");
    const odometer = positive(args.odometer ?? vehicle.odometer, "The odometer");
    await ctx.db.patch(vehicle._id, {
      lastServiceDay: day,
      lastServiceOdometer: odometer,
      odometer: odometer !== undefined && (vehicle.odometer === undefined || odometer > vehicle.odometer) ? odometer : vehicle.odometer,
      serviceNotifiedAt: undefined,
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId: vehicle.tenantId,
      actorUserId: access.user._id,
      action: "vehicles.serviced",
      entityTable: "vehicles",
      entityId: vehicle._id,
      afterJson: JSON.stringify({ day, odometer: odometer ?? null }),
    });
    return { ok: true };
  },
});

export const setArchived = mutation({
  args: { vehicleId: v.id("vehicles"), archived: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireVehicles(ctx);
    const vehicle = await ctx.db.get(args.vehicleId);
    if (!vehicle || vehicle.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Vehicle was not found.");
    if (!canManageEntries(access) && !(vehicle.ownership === "personal" && vehicle.driverUserId === access.user._id)) {
      throw itamError("FORBIDDEN", "Only approvers manage company vehicles.");
    }
    const now = Date.now();
    await ctx.db.patch(vehicle._id, { isArchived: args.archived, archivedAt: args.archived ? now : undefined, updatedAt: now });
    await writeAudit(ctx, {
      tenantId: vehicle.tenantId,
      actorUserId: access.user._id,
      action: args.archived ? "vehicles.archived" : "vehicles.restored",
      entityTable: "vehicles",
      entityId: vehicle._id,
    });
    return { archived: args.archived };
  },
});

/** Daily: one in-app and email reminder per vehicle when its service falls due. */
export const remindService = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const day = today();
    const now = Date.now();
    const page = await ctx.db.query("vehicles").paginate({ numItems: 200, cursor: args.cursor ?? null });
    const rows = page.page;
    let reminded = 0;
    const companyOn = new Map<string, boolean>();
    for (const vehicle of rows) {
      if (vehicle.isArchived || vehicle.serviceNotifiedAt) continue;
      const due = vehicleServiceDue(vehicle, day);
      if (!due.due) continue;
      let on = companyOn.get(vehicle.tenantId);
      if (on === undefined) {
        const company = await ctx.db.get(vehicle.tenantId);
        on = Boolean(
          company &&
            company.status === "active" &&
            company.slug !== DEMO_COMPANY_SLUG &&
            hasFeature(await loadModules(ctx, vehicle.tenantId), "vehicles"),
        );
        companyOn.set(vehicle.tenantId, on);
      }
      if (!on) continue;
      const userIds = vehicle.driverUserId ? [vehicle.driverUserId] : [];
      if (vehicle.ownership === "company") userIds.push(...(await approverIds(ctx, vehicle.tenantId)));
      if (userIds.length > 0) {
        await notifyUsers(ctx, {
          tenantId: vehicle.tenantId,
          userIds,
          severity: "info",
          title: `${vehicle.name} is due for service`,
          body: due.reason ?? "Its service interval has passed.",
          href: `/vehicles/${vehicle._id}`,
          digestKey: `vehicle_service:${vehicle._id}:${day}`,
          ruleKey: "vehicle_service_due",
          channels: ["email"],
          now,
        });
      }
      await ctx.db.patch(vehicle._id, { serviceNotifiedAt: now });
      reminded += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.vehicles.remindService, { cursor: page.continueCursor });
    }
    return { reminded };
  },
});
