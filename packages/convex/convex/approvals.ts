/**
 * Approvals queue (#91, #144):
 * - Hardware requests from the staff self-service portal (`assets.assign`, always on).
 * - Trips and time entries waiting for an approver (`approvals` module + `timesheets.approve`).
 */
import { v } from "convex/values";
import { query } from "./_generated/server";
import { requireActor } from "./lib/access";
import { canManageEntries } from "./lib/entries";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules } from "./lib/features";
import { describeTrips } from "./mileage";
import { describeRequests } from "./selfService";
import { describeEntries } from "./timeEntries";

export const queue = query({
  args: { status: v.optional(v.union(v.literal("submitted"), v.literal("approved"))) },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    const tenantId = access.company._id;
    const modules = await loadModules(ctx, tenantId);
    const canApproveHardware = access.permissions.includes("assets.assign");
    const canApproveTimesheets = hasFeature(modules, "approvals") && canManageEntries(access);
    if (!canApproveHardware && !canApproveTimesheets) {
      throw itamError("FORBIDDEN", "Approvals require asset assignment or timesheet approval access.");
    }
    const status = args.status ?? "submitted";
    const hardwareStatus = status === "submitted" ? "pending" : "approved";
    const hardwareRequests = canApproveHardware
      ? await describeRequests(
          ctx,
          tenantId,
          await ctx.db
            .query("equipmentRequests")
            .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", hardwareStatus))
            .order("desc")
            .take(300),
        )
      : null;
    const trips =
      canApproveTimesheets && hasFeature(modules, "mileage")
        ? await describeTrips(
            ctx,
            tenantId,
            await ctx.db
              .query("mileageTrips")
              .withIndex("by_company_status_day", (q) => q.eq("tenantId", tenantId).eq("status", status))
              .order("desc")
              .take(300),
          )
        : null;
    const entries =
      canApproveTimesheets && hasFeature(modules, "timeLog")
        ? await describeEntries(
            ctx,
            tenantId,
            await ctx.db
              .query("timeEntries")
              .withIndex("by_company_status_day", (q) => q.eq("tenantId", tenantId).eq("status", status))
              .order("desc")
              .take(300),
            { ...access, modules },
          )
        : null;
    return {
      hardwareRequests,
      trips,
      entries,
      unit: modules.distanceUnit,
      canApproveHardware,
      canApproveTimesheets,
    };
  },
});

/** Count of items waiting for approval, for nav badges and dashboard cards. */
export const waiting = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireActor(ctx).catch(() => null);
    if (!access) return { count: 0, hardwareCount: 0, timesheetCount: 0 };
    const tenantId = access.company._id;
    const modules = await loadModules(ctx, tenantId);
    let hardwareCount = 0;
    let timesheetCount = 0;
    if (access.permissions.includes("assets.assign")) {
      hardwareCount = (
        await ctx.db
          .query("equipmentRequests")
          .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "pending"))
          .take(100)
      ).length;
    }
    if (hasFeature(modules, "approvals") && canManageEntries(access)) {
      if (hasFeature(modules, "mileage")) {
        timesheetCount += (
          await ctx.db
            .query("mileageTrips")
            .withIndex("by_company_status_day", (q) => q.eq("tenantId", tenantId).eq("status", "submitted"))
            .take(100)
        ).length;
      }
      if (hasFeature(modules, "timeLog")) {
        timesheetCount += (
          await ctx.db
            .query("timeEntries")
            .withIndex("by_company_status_day", (q) => q.eq("tenantId", tenantId).eq("status", "submitted"))
            .take(100)
        ).length;
      }
    }
    return { count: hardwareCount + timesheetCount, hardwareCount, timesheetCount };
  },
});
