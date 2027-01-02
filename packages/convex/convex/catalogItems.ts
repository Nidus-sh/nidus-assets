/**
 * Curated hardware procurement catalog for staff self-service requests (Wave 2C).
 *
 * IT defines standard hardware bundles/items (e.g. "Engineering MacBook Pro 16",
 * "USB-C Travel Dock") with estimated cost, specs, and optional links to a
 * category, vendor, kit, or stock item. Any signed-in staff member can browse
 * active items on "My equipment" to prefill hardware requests.
 */
import {
  CATALOG_ITEMS_MAX,
  CATALOG_ITEM_DESC_MAX,
  CATALOG_ITEM_NAME_MAX,
  CATALOG_ITEM_SPECS_MAX,
  EQUIPMENT_REQUEST_KIND_LABELS,
  validateMoney,
} from "@itam/shared";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { requireActor, requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { assertUnscoped, denialFor, loadLocationScope } from "./lib/locationScope";
import { resolveVendorRef } from "./lib/vendorMatch";
import { equipmentRequestKind } from "./validators";

function cleanText(raw: string | undefined, max: number) {
  const s = raw?.trim();
  return s ? s.slice(0, max) : undefined;
}

export const list = query({
  args: {
    includeInactive: v.optional(v.boolean()),
    includeArchived: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    const tenantId = access.company._id;
    const scope = await loadLocationScope(ctx, access);
    const canManage =
      (access.permissions.includes("assets.write") && scope.all) ||
      access.permissions.includes("admin.access");

    const rows = await ctx.db
      .query("catalogItems")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(CATALOG_ITEMS_MAX);
    if (canManage && args.includeArchived) {
      rows.push(
        ...(await ctx.db
          .query("catalogItems")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
          .take(CATALOG_ITEMS_MAX)),
      );
    }

    const items = [];
    for (const row of rows) {
      if (!canManage && !row.isActive) continue;
      if (canManage && !args.includeInactive && !row.isActive && !row.isArchived) continue;
      const category = row.categoryId ? await ctx.db.get(row.categoryId) : null;
      const kit = row.kitId ? await ctx.db.get(row.kitId) : null;
      const stockItem = row.stockItemId ? await ctx.db.get(row.stockItemId) : null;
      items.push({
        id: row._id,
        name: row.name,
        description: row.description ?? null,
        specs: row.specs ?? null,
        kind: row.kind,
        kindLabel: EQUIPMENT_REQUEST_KIND_LABELS[row.kind],
        categoryId: category && category.tenantId === tenantId ? category._id : null,
        categoryName: category && category.tenantId === tenantId ? category.name : null,
        vendor: row.vendor ?? null,
        vendorId: row.vendorId ?? null,
        estimatedCostMinor: row.estimatedCostMinor ?? null,
        currency: row.currency ?? null,
        kitId: kit && kit.tenantId === tenantId ? kit._id : null,
        kitName: kit && kit.tenantId === tenantId ? kit.name : null,
        stockItemId: stockItem && stockItem.tenantId === tenantId ? stockItem._id : null,
        stockItemSku: stockItem && stockItem.tenantId === tenantId ? stockItem.sku : null,
        departmentTag: row.departmentTag ?? null,
        isActive: row.isActive,
        isArchived: row.isArchived,
        updatedAt: row.updatedAt,
      });
    }
    items.sort(
      (a, b) =>
        Number(a.isArchived) - Number(b.isArchived) ||
        Number(b.isActive) - Number(a.isActive) ||
        a.name.localeCompare(b.name),
    );
    return { items, canManage };
  },
});

export const save = mutation({
  args: {
    itemId: v.optional(v.id("catalogItems")),
    name: v.string(),
    description: v.optional(v.string()),
    specs: v.optional(v.string()),
    kind: equipmentRequestKind,
    categoryId: v.optional(v.id("categories")),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    estimatedCostMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    kitId: v.optional(v.id("kits")),
    stockItemId: v.optional(v.id("stockItems")),
    departmentTag: v.optional(v.string()),
    isActive: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "assets.write");
    const scope = await loadLocationScope(ctx, access);
    if (!access.permissions.includes("admin.access")) {
      assertUnscoped(scope, denialFor(access, "catalog.item_saved"), "Hardware catalog");
    }
    const tenantId = access.company._id;
    const name = cleanText(args.name, CATALOG_ITEM_NAME_MAX);
    if (!name || name.length < 2) {
      throw itamError("BAD_REQUEST", "Enter a catalog item name.");
    }
    const description = cleanText(args.description, CATALOG_ITEM_DESC_MAX);
    const specs = cleanText(args.specs, CATALOG_ITEM_SPECS_MAX);
    const departmentTag = cleanText(args.departmentTag, 60);

    let estimatedCostMinor: number | undefined;
    let currency: string | undefined;
    if (args.estimatedCostMinor !== undefined) {
      const code = args.currency?.trim().toUpperCase() ?? "";
      const err = validateMoney(args.estimatedCostMinor, code);
      if (err) throw itamError("BAD_REQUEST", err.replace("Purchase cost", "Estimated cost"));
      estimatedCostMinor = args.estimatedCostMinor;
      currency = code;
    }

    let categoryId: Id<"categories"> | undefined;
    if (args.categoryId) {
      const cat = await requireCompanyDoc(await ctx.db.get(args.categoryId), tenantId, "Category was not found.");
      if (cat.isArchived || cat.kind === "stock") {
        throw itamError("BAD_REQUEST", "Choose an active asset category.");
      }
      categoryId = cat._id;
    }
    let kitId: Id<"kits"> | undefined;
    if (args.kitId) {
      const kit = await requireCompanyDoc(await ctx.db.get(args.kitId), tenantId, "Kit was not found.");
      if (kit.isArchived) throw itamError("BAD_REQUEST", "Choose an active kit.");
      kitId = kit._id;
    }
    let stockItemId: Id<"stockItems"> | undefined;
    if (args.stockItemId) {
      const stock = await requireCompanyDoc(await ctx.db.get(args.stockItemId), tenantId, "Stock item was not found.");
      if (stock.isArchived) throw itamError("BAD_REQUEST", "Choose an active stock item.");
      stockItemId = stock._id;
    }

    const resolvedVendor = await resolveVendorRef(ctx, tenantId, {
      vendorId: args.vendorId,
      vendor: args.vendor,
    });
    const now = Date.now();

    if (args.itemId) {
      const existing = await requireCompanyDoc(
        await ctx.db.get(args.itemId),
        tenantId,
        "Catalog item was not found.",
      );
      await ctx.db.patch(existing._id, {
        name,
        description,
        specs,
        kind: args.kind,
        categoryId,
        vendor: cleanText(resolvedVendor.vendor, 120),
        vendorId: resolvedVendor.vendorId,
        estimatedCostMinor,
        currency,
        kitId,
        stockItemId,
        departmentTag,
        ...(args.isActive !== undefined ? { isActive: args.isActive } : {}),
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "procurement.catalog_item_updated",
        entityTable: "catalogItems",
        entityId: existing._id,
        afterJson: JSON.stringify({ name, kind: args.kind, isActive: args.isActive ?? existing.isActive }),
      });
      return { itemId: existing._id };
    }

    const currentActive = await ctx.db
      .query("catalogItems")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(CATALOG_ITEMS_MAX + 1);
    if (currentActive.length >= CATALOG_ITEMS_MAX) {
      throw itamError("BAD_REQUEST", `A company can keep at most ${CATALOG_ITEMS_MAX} active catalog items.`);
    }

    const itemId = await ctx.db.insert("catalogItems", {
      tenantId,
      name,
      ...(description ? { description } : {}),
      ...(specs ? { specs } : {}),
      kind: args.kind,
      ...(categoryId ? { categoryId } : {}),
      ...(resolvedVendor.vendor ? { vendor: cleanText(resolvedVendor.vendor, 120) } : {}),
      ...(resolvedVendor.vendorId ? { vendorId: resolvedVendor.vendorId } : {}),
      ...(estimatedCostMinor !== undefined ? { estimatedCostMinor, currency } : {}),
      ...(kitId ? { kitId } : {}),
      ...(stockItemId ? { stockItemId } : {}),
      ...(departmentTag ? { departmentTag } : {}),
      isActive: args.isActive ?? true,
      isArchived: false,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "procurement.catalog_item_created",
      entityTable: "catalogItems",
      entityId: itemId,
      afterJson: JSON.stringify({ name, kind: args.kind }),
    });
    return { itemId };
  },
});

export const setArchived = mutation({
  args: { itemId: v.id("catalogItems"), isArchived: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "assets.write");
    const scope = await loadLocationScope(ctx, access);
    if (!access.permissions.includes("admin.access")) {
      assertUnscoped(scope, denialFor(access, "catalog.item_archived"), "Hardware catalog");
    }
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.itemId),
      tenantId,
      "Catalog item was not found.",
    );
    await ctx.db.patch(row._id, {
      isArchived: args.isArchived,
      ...(args.isArchived ? { isActive: false } : {}),
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: args.isArchived ? "procurement.catalog_item_archived" : "procurement.catalog_item_restored",
      entityTable: "catalogItems",
      entityId: row._id,
      afterJson: JSON.stringify({ name: row.name, isArchived: args.isArchived }),
    });
    return { ok: true };
  },
});
