/**
 * Internal hardware components (RAM kits, NVMe drives, SFP+ optics, GPUs, PSUs)
 * tracked by quantity and installed into / removed from parent assets (Wave 2A).
 */
import {
  COMPONENT_CATEGORY_LABELS,
  COMPONENT_NAME_MAX,
  COMPONENT_NOTES_MAX,
  COMPONENT_QTY_MAX,
} from "@itam/shared";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { inScope, requireScoped } from "./lib/locationScope";
import { resolveVendorRef } from "./lib/vendorMatch";
import { componentCategory } from "./validators";

const LIST_CAP = 500;

function cleanText(raw: string | undefined, max: number) {
  const s = raw?.trim();
  return s ? s.slice(0, max) : undefined;
}

export const list = query({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const rows = await ctx.db
      .query("assetComponents")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(LIST_CAP);
    if (args.includeArchived) {
      rows.push(
        ...(await ctx.db
          .query("assetComponents")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
          .take(LIST_CAP)),
      );
    }

    const locCache = new Map<Id<"locations">, string | null>();
    const locName = async (locId?: Id<"locations">) => {
      if (!locId) return null;
      if (!locCache.has(locId)) {
        const l = await ctx.db.get(locId);
        locCache.set(locId, l && l.tenantId === tenantId ? l.name : null);
      }
      return locCache.get(locId) ?? null;
    };

    const items = [];
    for (const row of rows) {
      if (row.locationId && !inScope(access.scope, row.locationId)) continue;
      items.push({
        id: row._id,
        name: row.name,
        category: row.category,
        categoryLabel: COMPONENT_CATEGORY_LABELS[row.category],
        partNumber: row.partNumber ?? null,
        vendor: row.vendor ?? null,
        vendorId: row.vendorId ?? null,
        locationId: row.locationId ?? null,
        locationName: await locName(row.locationId),
        totalQty: row.totalQty,
        availableQty: row.availableQty,
        installedQty: Math.max(0, row.totalQty - row.availableQty),
        unitCostMinor: row.unitCostMinor ?? null,
        currency: row.currency ?? null,
        notes: row.notes ?? null,
        isArchived: row.isArchived,
        updatedAt: row.updatedAt,
      });
    }
    items.sort((a, b) => Number(a.isArchived) - Number(b.isArchived) || a.name.localeCompare(b.name));
    return {
      items,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

export const get = query({
  args: { componentId: v.id("assetComponents") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.componentId), tenantId, "Component was not found.");
    if (row.locationId && !inScope(access.scope, row.locationId)) {
      throw itamError("NOT_FOUND", "Component was not found.");
    }
    const loc = row.locationId ? await ctx.db.get(row.locationId) : null;
    const assigns = await ctx.db
      .query("componentAssignments")
      .withIndex("by_component", (q) => q.eq("componentId", row._id))
      .order("desc")
      .take(250);

    const assignments = [];
    for (const a of assigns) {
      if (a.tenantId !== tenantId) continue;
      const asset = await ctx.db.get(a.assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) continue;
      assignments.push({
        id: a._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        assetName: asset.name,
        quantity: a.quantity,
        serialNumber: a.serialNumber ?? null,
        note: a.note ?? null,
        installedAt: a.installedAt,
        removedAt: a.removedAt ?? null,
      });
    }

    return {
      component: {
        id: row._id,
        name: row.name,
        category: row.category,
        categoryLabel: COMPONENT_CATEGORY_LABELS[row.category],
        partNumber: row.partNumber ?? null,
        vendor: row.vendor ?? null,
        vendorId: row.vendorId ?? null,
        locationId: row.locationId ?? null,
        locationName: loc && loc.tenantId === tenantId ? loc.name : null,
        totalQty: row.totalQty,
        availableQty: row.availableQty,
        installedQty: Math.max(0, row.totalQty - row.availableQty),
        unitCostMinor: row.unitCostMinor ?? null,
        currency: row.currency ?? null,
        notes: row.notes ?? null,
        isArchived: row.isArchived,
        updatedAt: row.updatedAt,
      },
      assignments,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

export const forAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), tenantId, "Asset was not found.");
    if (!inScope(access.scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const rows = await ctx.db
      .query("componentAssignments")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .order("desc")
      .take(200);

    const installed = [];
    for (const row of rows) {
      if (row.tenantId !== tenantId || row.removedAt !== undefined) continue;
      const comp = await ctx.db.get(row.componentId);
      if (!comp || comp.tenantId !== tenantId) continue;
      installed.push({
        assignmentId: row._id,
        componentId: comp._id,
        name: comp.name,
        category: comp.category,
        categoryLabel: COMPONENT_CATEGORY_LABELS[comp.category],
        partNumber: comp.partNumber ?? null,
        quantity: row.quantity,
        serialNumber: row.serialNumber ?? null,
        note: row.note ?? null,
        installedAt: row.installedAt,
      });
    }

    const availableComponents = (
      await ctx.db
        .query("assetComponents")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .take(LIST_CAP)
    )
      .filter((c) => c.availableQty > 0 && (!c.locationId || inScope(access.scope, c.locationId)))
      .map((c) => ({
        id: c._id,
        name: c.name,
        categoryLabel: COMPONENT_CATEGORY_LABELS[c.category],
        partNumber: c.partNumber ?? null,
        availableQty: c.availableQty,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      installed,
      availableComponents,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

export const save = mutation({
  args: {
    componentId: v.optional(v.id("assetComponents")),
    name: v.string(),
    category: componentCategory,
    partNumber: v.optional(v.string()),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    locationId: v.optional(v.id("locations")),
    totalQty: v.number(),
    unitCostMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const name = args.name.trim().replace(/\s+/g, " ").slice(0, COMPONENT_NAME_MAX);
    if (name.length < 2) throw itamError("BAD_REQUEST", "Enter a component name (at least 2 characters).");
    if (!Number.isInteger(args.totalQty) || args.totalQty < 0 || args.totalQty > COMPONENT_QTY_MAX) {
      throw itamError("BAD_REQUEST", `Total quantity must be a whole number between 0 and ${COMPONENT_QTY_MAX}.`);
    }
    if (args.locationId) {
      const loc = await requireCompanyDoc(await ctx.db.get(args.locationId), tenantId, "Location was not found.");
      if (!inScope(access.scope, loc._id)) throw itamError("FORBIDDEN", "Location is outside your access scope.");
    }
    let unitCostMinor: number | undefined;
    let currency: string | undefined;
    if (args.unitCostMinor !== undefined) {
      if (!Number.isInteger(args.unitCostMinor) || args.unitCostMinor < 0) {
        throw itamError("BAD_REQUEST", "Unit cost must be zero or more.");
      }
      const code = (args.currency ?? "USD").trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(code)) throw itamError("BAD_REQUEST", "Choose a valid 3-letter currency code.");
      unitCostMinor = args.unitCostMinor;
      currency = code;
    }

    const vendorRef = await resolveVendorRef(ctx, tenantId, {
      vendor: args.vendor,
      vendorId: args.vendorId,
    });
    const partNumber = cleanText(args.partNumber, 80);
    const notes = cleanText(args.notes, COMPONENT_NOTES_MAX);
    const now = Date.now();

    if (args.componentId) {
      const existing = await requireCompanyDoc(await ctx.db.get(args.componentId), tenantId, "Component was not found.");
      const installedQty = Math.max(0, existing.totalQty - existing.availableQty);
      if (args.totalQty < installedQty) {
        throw itamError(
          "BAD_REQUEST",
          `Total quantity cannot be less than the ${installedQty} unit(s) currently installed in assets.`,
        );
      }
      const nextAvailable = args.totalQty - installedQty;
      await ctx.db.patch(existing._id, {
        name,
        category: args.category,
        partNumber,
        vendor: vendorRef.vendor,
        vendorId: vendorRef.vendorId,
        locationId: args.locationId,
        totalQty: args.totalQty,
        availableQty: nextAvailable,
        unitCostMinor,
        currency,
        notes,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "component.updated",
        entityTable: "assetComponents",
        entityId: existing._id,
        afterJson: JSON.stringify({ name, totalQty: args.totalQty, availableQty: nextAvailable }),
      });
      return { componentId: existing._id };
    }

    const componentId = await ctx.db.insert("assetComponents", {
      tenantId,
      name,
      category: args.category,
      ...(partNumber ? { partNumber } : {}),
      ...(vendorRef.vendor ? { vendor: vendorRef.vendor } : {}),
      ...(vendorRef.vendorId ? { vendorId: vendorRef.vendorId } : {}),
      ...(args.locationId ? { locationId: args.locationId } : {}),
      totalQty: args.totalQty,
      availableQty: args.totalQty,
      ...(unitCostMinor !== undefined ? { unitCostMinor, currency } : {}),
      ...(notes ? { notes } : {}),
      isArchived: false,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "component.created",
      entityTable: "assetComponents",
      entityId: componentId,
      afterJson: JSON.stringify({ name, category: args.category, totalQty: args.totalQty }),
    });
    return { componentId };
  },
});

export const setArchived = mutation({
  args: { componentId: v.id("assetComponents"), isArchived: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.componentId), tenantId, "Component was not found.");
    await ctx.db.patch(row._id, { isArchived: args.isArchived, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: args.isArchived ? "component.archived" : "component.restored",
      entityTable: "assetComponents",
      entityId: row._id,
    });
    return { ok: true };
  },
});

export const install = mutation({
  args: {
    componentId: v.id("assetComponents"),
    assetId: v.id("assets"),
    quantity: v.number(),
    serialNumber: v.optional(v.string()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    if (!Number.isInteger(args.quantity) || args.quantity < 1) {
      throw itamError("BAD_REQUEST", "Quantity must be a whole number of 1 or more.");
    }
    const comp = await requireCompanyDoc(await ctx.db.get(args.componentId), tenantId, "Component was not found.");
    if (comp.isArchived) throw itamError("BAD_REQUEST", "Restore this component before installing it.");
    if (comp.availableQty < args.quantity) {
      throw itamError("BAD_REQUEST", `Only ${comp.availableQty} unit(s) available to install.`);
    }
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), tenantId, "Asset was not found.");
    if (asset.isArchived || !inScope(access.scope, asset.locationId)) {
      throw itamError("FORBIDDEN", "Asset is archived or outside your location scope.");
    }

    const now = Date.now();
    const serialNumber = cleanText(args.serialNumber, 80);
    const note = cleanText(args.note, 300);
    await ctx.db.patch(comp._id, {
      availableQty: comp.availableQty - args.quantity,
      updatedAt: now,
    });
    const assignmentId = await ctx.db.insert("componentAssignments", {
      tenantId,
      componentId: comp._id,
      assetId: asset._id,
      quantity: args.quantity,
      ...(serialNumber ? { serialNumber } : {}),
      ...(note ? { note } : {}),
      installedByUserId: access.user._id,
      installedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "component.installed",
      entityTable: "componentAssignments",
      entityId: assignmentId,
      afterJson: JSON.stringify({
        componentName: comp.name,
        assetTag: asset.assetTag,
        quantity: args.quantity,
      }),
    });
    return { assignmentId };
  },
});

export const remove = mutation({
  args: { assignmentId: v.id("componentAssignments") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.assignmentId), tenantId, "Installation was not found.");
    if (row.removedAt !== undefined) return { ok: true };
    const asset = await ctx.db.get(row.assetId);
    if (asset && asset.tenantId === tenantId && !inScope(access.scope, asset.locationId)) {
      throw itamError("FORBIDDEN", "That asset is outside your location scope.");
    }

    const now = Date.now();
    await ctx.db.patch(row._id, { removedAt: now, removedByUserId: access.user._id });
    const comp = await ctx.db.get(row.componentId);
    if (comp && comp.tenantId === tenantId) {
      await ctx.db.patch(comp._id, {
        availableQty: Math.min(comp.totalQty, comp.availableQty + row.quantity),
        updatedAt: now,
      });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "component.removed",
      entityTable: "componentAssignments",
      entityId: row._id,
      afterJson: JSON.stringify({ componentId: row.componentId, assetId: row.assetId, quantity: row.quantity }),
    });
    return { ok: true };
  },
});
