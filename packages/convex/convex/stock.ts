import {
  ASSET_CONDITION_LABELS,
  MAX_REORDER_POINT,
  canonicalSku,
  cleanExtraFields,
  validateCustomFields,
  stockSearchText,
  effectiveReorderPoint,
  validateMoney,
  isValidReorderPoint,
  assetSearchText,
  canonicalAssetTag,
  normalizeSerial,
  type ExtraField,
  type StockMovementType,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import { mutation } from "./lib/costMutations";
import { requirePermission } from "./lib/access";
import { holderLabel, resolveHolder } from "./lib/assignees";
import {
  assertInScope,
  assertUnscoped,
  denialFor,
  inScope,
  requireAnyScoped,
  requireScoped,
  type LocationScope,
} from "./lib/locationScope";
import { writeAudit } from "./lib/audit";
import { buildLines, insertReceipt, resolveRecipient } from "./lib/receipts";
import { requireCompanyDoc } from "./lib/company";
import { findDiscrepancyByKey, recordDiscrepancy } from "./lib/discrepancy";
import { itamError } from "./lib/errors";
import { assertFeature, loadModules } from "./lib/features";
import { customFieldValue, assetCondition, extraField, stockMovementType } from "./validators";
import { findAssetByTag, nextFreeAssetTags } from "./lib/assetTags";
import { createAssetAs, loadFields } from "./assets";
import { assignAsset } from "./custody";
import { autoLinkSerialMatches } from "./discovery";
import { itemBalances } from "./lib/stockBalances";

const MAX_QTY = 1_000_000;
const STOCK_LIST_CAP = 500;
const STOCK_SEARCH_CAP = 200;

export const list = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireScoped(ctx, "inventory.read");
    const scanLimit = access.scope.all ? STOCK_LIST_CAP + 1 : STOCK_LIST_CAP * 2;
    const rows = await ctx.db
      .query("stockItems")
      .withIndex("by_company_and_archived", (q) =>
        q.eq("tenantId", access.company._id).eq("isArchived", false),
      )
      .take(scanLimit);
    const categoryNames = new Map<string, string | null>();
    const items = [];
    let moreVisible = false;
    for (const row of rows) {
      const balances = await itemBalances(ctx, row._id);
      const companyRows = balances.filter((balance) => balance.tenantId === access.company._id);
      if (!itemVisible(access.scope, companyRows)) continue;
      if (items.length >= STOCK_LIST_CAP) {
        moreVisible = true;
        break;
      }
      const own = companyRows.filter((balance) => inScope(access.scope, balance.locationId));
      let categoryName: string | null = null;
      if (row.categoryId) {
        if (!categoryNames.has(row.categoryId)) {
          const category = await ctx.db.get(row.categoryId);
          categoryNames.set(row.categoryId, category && category.tenantId === access.company._id ? category.name : null);
        }
        categoryName = categoryNames.get(row.categoryId) ?? null;
      }
      items.push({
        ...summarizeItem(row, access.company),
        categoryName,
        onHand: own.reduce((sum, balance) => sum + balance.quantity, 0),
        locationCount: own.filter((balance) => balance.quantity > 0).length,
      });
    }
    return {
      items,
      capped: moreVisible || rows.length >= scanLimit,
      defaultReorderPoint: companyReorderPoint(access.company),
    };
  },
});

export const search = query({
  args: {
    query: v.string(),
    includeArchived: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "inventory.read");
    const term = args.query.trim();
    const includeArchived = args.includeArchived === true;
    if (!term) {
      const scanLimit = access.scope.all ? STOCK_SEARCH_CAP + 1 : STOCK_SEARCH_CAP * 2;
      const rows = await ctx.db
        .query("stockItems")
        .withIndex("by_company_and_archived", (q) =>
          q.eq("tenantId", access.company._id).eq("isArchived", includeArchived),
        )
        .take(scanLimit);
      const visible = await visibleItems(ctx, access.scope, rows);
      return {
        items: visible.slice(0, STOCK_SEARCH_CAP).map((row) => summarizeItem(row, access.company)),
        capped: visible.length > STOCK_SEARCH_CAP || rows.length >= scanLimit,
      };
    }
    const found = new Map<string, Doc<"stockItems">>();
    const sku = canonicalSku(term);
    if (sku) {
      const exact = await ctx.db
        .query("stockItems")
        .withIndex("by_company_and_sku", (q) => q.eq("tenantId", access.company._id).eq("sku", sku))
        .unique();
      if (exact && (includeArchived || !exact.isArchived)) {
        found.set(exact._id, exact);
      }
    }
    const searched = await ctx.db
      .query("stockItems")
      .withSearchIndex("search_text", (q) => {
        const searchedQuery = q.search("searchText", term).eq("tenantId", access.company._id);
        return includeArchived ? searchedQuery : searchedQuery.eq("isArchived", false);
      })
      .take(STOCK_SEARCH_CAP + 1);
    for (const item of searched) {
      found.set(item._id, item);
    }
    const visible = await visibleItems(ctx, access.scope, [...found.values()]);
    return {
      items: visible.slice(0, STOCK_SEARCH_CAP).map((row) => summarizeItem(row, access.company)),
      capped: visible.length > STOCK_SEARCH_CAP,
    };
  },
});

export const get = query({
  args: { stockItemId: v.id("stockItems") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "inventory.read");
    const item = await requireCompanyDoc(
      await ctx.db.get(args.stockItemId),
      access.company._id,
      "Stock item was not found.",
    );
    const balances = await itemBalances(ctx, item._id);
    if (!itemVisible(access.scope, balances.filter((row) => row.tenantId === access.company._id))) {
      throw itamError("NOT_FOUND", "Stock item was not found.");
    }
    const movements = (
      await ctx.db
        .query("stockMovements")
        .withIndex("by_company_and_item", (q) =>
          q.eq("tenantId", access.company._id).eq("stockItemId", item._id),
        )
        .order("desc")
        .take(access.scope.all ? 20 : 200)
    )
      // A scoped person sees movements that touched one of their locations.
      .filter((row) => inScope(access.scope, row.fromLocationId) || inScope(access.scope, row.toLocationId))
      .slice(0, 20);
    const locationNames = new Map<string, string | null>();
    const locationName = async (locationId: Id<"locations"> | undefined) => {
      if (!locationId) return null;
      if (!locationNames.has(locationId)) {
        const location = await ctx.db.get(locationId);
        locationNames.set(locationId, location && location.tenantId === access.company._id ? location.name : null);
      }
      return locationNames.get(locationId) ?? null;
    };
    const actorNames = new Map<string, string | null>();
    const actorName = async (userId: Id<"users">) => {
      if (!actorNames.has(userId)) {
        const user = await ctx.db.get(userId);
        actorNames.set(userId, user && user.tenantId === access.company._id ? user.displayName : null);
      }
      return actorNames.get(userId) ?? null;
    };
    const ownBalances = [];
    for (const row of balances) {
      if (row.tenantId !== access.company._id || !inScope(access.scope, row.locationId)) continue;
      ownBalances.push({
        locationId: row.locationId,
        locationName: await locationName(row.locationId),
        quantity: row.quantity,
      });
    }
    const movementRows = [];
    for (const row of movements) {
      movementRows.push({
        id: row._id,
        movementType: row.movementType,
        quantity: row.quantity,
        fromLocationId: row.fromLocationId ?? null,
        toLocationId: row.toLocationId ?? null,
        fromLocationName: await locationName(row.fromLocationId),
        toLocationName: await locationName(row.toLocationId),
        actorName: await actorName(row.actorUserId),
        recipient: await holderLabel(ctx, access.company._id, row.recipientUserId, row.recipientPersonId),
        recipientPersonId: row.recipientPersonId ?? null,
        recipientUserId: row.recipientUserId ?? null,
        issuedToLocationName: await locationName(row.issuedToLocationId),
        assets: await issuedAssets(ctx, access.company._id, row.assetIds),
        reason: row.reason ?? null,
        createdAt: row.createdAt,
      });
    }
    const category = item.categoryId ? await ctx.db.get(item.categoryId) : null;
    return {
      ...summarizeItem(item, access.company),
      fieldRows: category?.tenantId === item.tenantId && category.kind === "stock"
        ? (await ctx.db
            .query("categoryFields")
            .withIndex("by_category", (q) => q.eq("categoryId", category._id))
            .take(40))
            .filter((field) => field.tenantId === category.tenantId && !field.isArchived)
            .sort((left, right) => left.sortOrder - right.sortOrder)
            .flatMap((field) => {
              const stored = item.customFields?.find((row) => row.key === field.key);
              return stored ? [{ label: field.label, value: formatStockFieldValue(stored.valueJson) }] : [];
            })
        : [],
      /** Its category is "both", so an issue can also make assets (`move` with `asAssets`). */
      tracksAsAssets: Boolean(
        category && category.tenantId === access.company._id && !category.isArchived && category.kind === "both",
      ),
      /** The viewer may issue as assets: also holds assets.write and assets.assign. */
      canIssueAsAssets:
        access.permissions.includes("inventory.write") &&
        access.permissions.includes("assets.write") &&
        access.permissions.includes("assets.assign"),
      defaultReorderPoint: companyReorderPoint(access.company),
      balances: ownBalances,
      movements: movementRows,
    };
  },
});

function formatStockFieldValue(valueJson: string) {
  try {
    const parsed = JSON.parse(valueJson) as unknown;
    if (typeof parsed === "boolean") return parsed ? "Yes" : "No";
    if (parsed === null || parsed === undefined) return "";
    return String(parsed);
  } catch {
    return valueJson;
  }
}

async function stockFields(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  categoryId: Id<"categories"> | undefined,
  values: NonNullable<Doc<"stockItems">["customFields"]>,
  unchanged = false,
) {
  const category = categoryId
    ? unchanged
      ? await requireCompanyDoc(await ctx.db.get(categoryId), tenantId, "Category was not found.")
      : await requireStockCategory(ctx, tenantId, categoryId)
    : null;
  // Mixed categories define fields for individual assets at issue time.
  const fields = category?.kind === "stock" ? await loadFields(ctx, category) : [];
  const result = validateCustomFields(fields, values);
  if (!result.ok) throw itamError("BAD_REQUEST", result.error);
  return result.values.length ? result.values : undefined;
}

export const create = mutation({
  args: {
    sku: v.string(),
    name: v.string(),
    unit: v.optional(v.string()),
    description: v.optional(v.string()),
    categoryId: v.optional(v.id("categories")),
    customFields: v.optional(v.array(customFieldValue)),
    reorderPoint: v.optional(v.number()),
    condition: v.optional(assetCondition),
    extraFields: v.optional(v.array(extraField)),
    /** Cost of one unit in minor units (#70), with `unitCurrency`. */
    unitCostMinor: v.optional(v.number()),
    unitCurrency: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "inventory.write");
    // Stock items are company-wide, like `update` (#66).
    assertUnscoped(access.scope, denialFor(access, "stock.item_created"), "A new stock item");
    const sku = requireSku(args.sku);
    const unitCost = requireUnitCost(args.unitCostMinor, args.unitCurrency);
    const reorderPoint = args.reorderPoint === undefined ? undefined : requireReorderPoint(args.reorderPoint);
    const name = requireName(args.name);
    const extra = requireExtraFields(args.extraFields ?? []);
    const duplicate = await ctx.db
      .query("stockItems")
      .withIndex("by_company_and_sku", (q) => q.eq("tenantId", access.company._id).eq("sku", sku))
      .unique();
    if (duplicate) {
      throw itamError("BAD_REQUEST", "That SKU is already used in this company.");
    }
    const customFields = await stockFields(ctx, access.company._id, args.categoryId, args.customFields ?? []);
    const now = Date.now();
    const stockItemId = await ctx.db.insert("stockItems", {
      tenantId: access.company._id,
      sku,
      name,
      unit: cleanUnit(args.unit),
      searchText: stockSearchText({ sku, name, description: args.description, extraFields: extra, customFields }),
      isArchived: false,
      createdAt: now,
      updatedAt: now,
      ...(args.description?.trim() ? { description: args.description.trim().slice(0, 400) } : {}),
      customFields,
      ...(args.categoryId ? { categoryId: args.categoryId } : {}),
      ...(reorderPoint !== undefined ? { reorderPoint } : {}),
      ...(args.condition ? { condition: args.condition } : {}),
      ...(extra.length > 0 ? { extraFields: extra } : {}),
      ...unitCost,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "stock.item_created",
      entityTable: "stockItems",
      entityId: stockItemId,
      afterJson: JSON.stringify({ sku, name, ...(reorderPoint !== undefined ? { reorderPoint } : {}) }),
    });
    return { stockItemId };
  },
});

/**
 * Edits an item's details: name, unit, description, category, condition, and
 * custom fields. The SKU stays fixed because printed labels carry it. The item
 * is shared by every location, so this needs access to all locations, like
 * the reorder point.
 */
export const update = mutation({
  args: {
    stockItemId: v.id("stockItems"),
    name: v.string(),
    unit: v.optional(v.string()),
    description: v.optional(v.string()),
    categoryId: v.optional(v.id("categories")),
    customFields: v.optional(v.array(customFieldValue)),
    /** Omit to clear the condition. */
    condition: v.optional(assetCondition),
    extraFields: v.array(extraField),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "inventory.write");
    assertUnscoped(access.scope, denialFor(access, "stock.item_updated"), "A stock item's details");
    const item = await requireCompanyDoc(
      await ctx.db.get(args.stockItemId),
      access.company._id,
      "Stock item was not found.",
    );
    if (item.isArchived) {
      throw itamError("BAD_REQUEST", "Restore the item before editing it.");
    }
    const name = requireName(args.name);
    const unit = cleanUnit(args.unit);
    const description = args.description?.trim().slice(0, 400) || undefined;
    const extra = requireExtraFields(args.extraFields);
    const unchanged = args.categoryId === item.categoryId;
    const customFields = unchanged && args.customFields === undefined
      ? item.customFields
      : await stockFields(ctx, item.tenantId, args.categoryId, args.customFields ?? [], unchanged);
    await ctx.db.patch(item._id, {
      customFields,
      name,
      unit,
      description,
      categoryId: args.categoryId,
      condition: args.condition,
      extraFields: extra.length > 0 ? extra : undefined,
      searchText: stockSearchText({
        sku: item.sku,
        name,
        description,
        extraFields: extra,
        customFields,
        recordFields: item.recordFields,
      }),
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId: item.tenantId,
      actorUserId: access.user._id,
      action: "stock.item_updated",
      entityTable: "stockItems",
      entityId: item._id,
      beforeJson: JSON.stringify({ name: item.name, unit: item.unit, condition: item.condition ?? null }),
      afterJson: JSON.stringify({ name, unit, condition: args.condition ?? null }),
    });
    return { stockItemId: item._id };
  },
});

/**
 * Sets one item's reorder point. Null clears it, so the item follows the
 * company default again.
 */
export const setReorderPoint = mutation({
  args: { stockItemId: v.id("stockItems"), reorderPoint: v.union(v.number(), v.null()) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "inventory.write");
    assertUnscoped(access.scope, denialFor(access, "stock.item_updated"), "A reorder point");
    const item = await requireCompanyDoc(
      await ctx.db.get(args.stockItemId),
      access.company._id,
      "Stock item was not found.",
    );
    const next = args.reorderPoint === null ? null : requireReorderPoint(args.reorderPoint);
    const before = item.reorderPoint ?? null;
    if (before !== next) {
      await ctx.db.patch(item._id, { reorderPoint: next ?? undefined, updatedAt: Date.now() });
      await writeAudit(ctx, {
        tenantId: item.tenantId,
        actorUserId: access.user._id,
        action: "stock.item_updated",
        entityTable: "stockItems",
        entityId: item._id,
        beforeJson: JSON.stringify({ reorderPoint: before }),
        afterJson: JSON.stringify({ reorderPoint: next }),
      });
    }
    return {
      reorderPoint: next,
      effectiveReorderPoint: effectiveReorderPoint(next, access.company.defaultReorderPoint),
    };
  },
});

/**
 * Sets the cost of one unit (#70). Null clears it. The item is shared by every
 * location, so this needs access to all locations, like the reorder point.
 */
export const setUnitCost = mutation({
  args: {
    stockItemId: v.id("stockItems"),
    unitCostMinor: v.union(v.number(), v.null()),
    unitCurrency: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "inventory.write");
    assertUnscoped(access.scope, denialFor(access, "stock.item_updated"), "A unit cost");
    const item = await requireCompanyDoc(
      await ctx.db.get(args.stockItemId),
      access.company._id,
      "Stock item was not found.",
    );
    const next = args.unitCostMinor === null ? null : requireUnitCost(args.unitCostMinor, args.unitCurrency);
    const before = { unitCostMinor: item.unitCostMinor ?? null, unitCurrency: item.unitCurrency ?? null };
    const after = { unitCostMinor: next?.unitCostMinor ?? null, unitCurrency: next?.unitCurrency ?? null };
    if (before.unitCostMinor !== after.unitCostMinor || before.unitCurrency !== after.unitCurrency) {
      await ctx.db.patch(item._id, {
        unitCostMinor: next?.unitCostMinor,
        unitCurrency: next?.unitCurrency,
        updatedAt: Date.now(),
      });
      await writeAudit(ctx, {
        tenantId: item.tenantId,
        actorUserId: access.user._id,
        action: "stock.item_updated",
        entityTable: "stockItems",
        entityId: item._id,
        beforeJson: JSON.stringify(before),
        afterJson: JSON.stringify(after),
      });
    }
    return after;
  },
});

/** Sets the company-wide reorder point used by items without their own. Null goes back to 3. */
export const setDefaultReorderPoint = mutation({
  args: { reorderPoint: v.union(v.number(), v.null()) },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const next = args.reorderPoint === null ? null : requireReorderPoint(args.reorderPoint);
    const before = access.company.defaultReorderPoint ?? null;
    if (before !== next) {
      await ctx.db.patch(access.company._id, { defaultReorderPoint: next ?? undefined });
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: "admin.default_reorder_point_updated",
        entityTable: "tenants",
        entityId: access.company._id,
        beforeJson: JSON.stringify({ defaultReorderPoint: before }),
        afterJson: JSON.stringify({ defaultReorderPoint: next }),
      });
    }
    return { defaultReorderPoint: effectiveReorderPoint(null, next) };
  },
});

/**
 * Removes a stock item from the active catalog (soft archive). Remaining
 * on-hand blocks it unless `writeOffRemaining` is set; then each location's
 * balance is zeroed by an explicit adjustment movement in the same mutation,
 * so the ledger still explains where the units went.
 */
export const archive = mutation({
  args: { stockItemId: v.id("stockItems"), writeOffRemaining: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "inventory.write");
    assertUnscoped(access.scope, denialFor(access, "stock.item_archived"), "Removing a stock item");
    const item = await requireCompanyDoc(
      await ctx.db.get(args.stockItemId),
      access.company._id,
      "Stock item was not found.",
    );
    if (item.isArchived) {
      return { stockItemId: item._id, writtenOff: 0 };
    }
    const balances = await itemBalances(ctx, item._id);
    const remaining = balances.filter((row) => row.tenantId === item.tenantId && row.quantity > 0);
    if (remaining.length > 0 && args.writeOffRemaining !== true) {
      throw itamError("BAD_REQUEST", "Move the remaining quantity before archiving this item.");
    }
    let writtenOff = 0;
    for (const row of remaining) {
      await applyStockMovement(ctx, {
        tenantId: item.tenantId,
        actorUserId: access.user._id,
        stockItemId: item._id,
        movementType: "adjustment",
        quantity: -row.quantity,
        toLocationId: row.locationId,
        reason: "Written off when the item was removed",
      });
      writtenOff += row.quantity;
    }
    const now = Date.now();
    await ctx.db.patch(item._id, { isArchived: true, archivedAt: now, updatedAt: now });
    await writeAudit(ctx, {
      tenantId: item.tenantId,
      actorUserId: access.user._id,
      action: "stock.item_archived",
      entityTable: "stockItems",
      entityId: item._id,
      ...(writtenOff > 0 ? { metadataJson: JSON.stringify({ writtenOff }) } : {}),
    });
    return { stockItemId: item._id, writtenOff };
  },
});

/** Puts an archived stock item back in the catalog. Written-off units stay written off. */
export const restore = mutation({
  args: { stockItemId: v.id("stockItems") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "inventory.write");
    assertUnscoped(access.scope, denialFor(access, "stock.item_restored"), "Restoring a stock item");
    const item = await requireCompanyDoc(
      await ctx.db.get(args.stockItemId),
      access.company._id,
      "Stock item was not found.",
    );
    if (!item.isArchived) {
      return { stockItemId: item._id };
    }
    await ctx.db.patch(item._id, { isArchived: false, archivedAt: undefined, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId: item.tenantId,
      actorUserId: access.user._id,
      action: "stock.item_restored",
      entityTable: "stockItems",
      entityId: item._id,
    });
    return { stockItemId: item._id };
  },
});

export const confirmTransfer = mutation({
  args: {
    stockItemId: v.id("stockItems"),
    fromLocationId: v.id("locations"),
    toLocationId: v.id("locations"),
    expectedQuantity: v.number(),
    actualQuantity: v.number(),
    idempotencyKey: v.optional(v.string()),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "inventory.write");
    const key = cleanKey(args.idempotencyKey);
    const expectedQuantity = requireWhole(args.expectedQuantity, "Expected quantity");
    const actualQuantity = requireWhole(args.actualQuantity, "Confirmed quantity");
    if (expectedQuantity === 0 && actualQuantity === 0) {
      throw itamError("BAD_REQUEST", "Enter the quantity you expected and the quantity you confirmed.");
    }

    if (key) {
      const existingMovement = await ctx.db
        .query("stockMovements")
        .withIndex("by_company_and_idempotency", (q) =>
          q.eq("tenantId", access.company._id).eq("idempotencyKey", key),
        )
        .unique();
      if (existingMovement) {
        if (
          existingMovement.stockItemId !== args.stockItemId ||
          existingMovement.movementType !== "transfer" ||
          existingMovement.quantity !== actualQuantity ||
          existingMovement.fromLocationId !== args.fromLocationId ||
          existingMovement.toLocationId !== args.toLocationId
        ) {
          throw itamError("BAD_REQUEST", "That idempotency key was already used for another transfer.");
        }
        const discrepancy = await findDiscrepancyByKey(ctx, access.company._id, key);
        return {
          applied: true as const,
          replayed: true as const,
          movementId: existingMovement._id,
          discrepancyId: discrepancy?._id ?? null,
        };
      }
      const existingDiscrepancy = await findDiscrepancyByKey(ctx, access.company._id, key);
      if (existingDiscrepancy) {
        if (existingDiscrepancy.stockItemId !== args.stockItemId || existingDiscrepancy.source !== "stock_transfer") {
          throw itamError("BAD_REQUEST", "That idempotency key was already used for another transfer.");
        }
        return {
          applied: false as const,
          replayed: true as const,
          movementId: null,
          discrepancyId: existingDiscrepancy._id,
        };
      }
    }

    const item = await requireCompanyDoc(
      await ctx.db.get(args.stockItemId),
      access.company._id,
      "Stock item was not found.",
    );
    if (item.isArchived) {
      throw itamError("BAD_REQUEST", "Archived stock items cannot move.");
    }
    const from = await requireLocation(ctx, access.company._id, args.fromLocationId, "A source location is required.");
    const to = await requireLocation(ctx, access.company._id, args.toLocationId, "A destination location is required.");
    // Both ends change on-hand, so both must be in the caller's locations (#66).
    assertInScope(access.scope, from._id, denialFor(access, "inventory.transfer_confirmed"), SCOPE_MESSAGE);
    assertInScope(access.scope, to._id, denialFor(access, "inventory.transfer_confirmed"), SCOPE_MESSAGE);
    if (from._id === to._id) {
      throw itamError("BAD_REQUEST", "Transfer locations must be different.");
    }
    const onHand = await readQuantity(ctx, access.company._id, item._id, from._id);
    const applied = actualQuantity > 0 && onHand >= actualQuantity;
    const variance = expectedQuantity !== actualQuantity;
    let movementId: Id<"stockMovements"> | null = null;
    if (applied) {
      const movement = await applyStockMovement(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        stockItemId: item._id,
        movementType: "transfer",
        quantity: actualQuantity,
        fromLocationId: from._id,
        toLocationId: to._id,
        ...(args.reason?.trim() ? { reason: args.reason.trim().slice(0, 200) } : {}),
        ...(key ? { idempotencyKey: key } : {}),
      });
      movementId = movement.movementId;
    }
    let discrepancyId: Id<"discrepancies"> | null = null;
    if (!applied || variance) {
      const note = applied
        ? "Confirmed quantity differed from the expected quantity."
        : "Transfer was not applied because on-hand is lower than the confirmed quantity.";
      discrepancyId = await recordDiscrepancy(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        source: "stock_transfer",
        stockItemId: item._id,
        locationId: from._id,
        ...(movementId ? { stockMovementId: movementId } : {}),
        ...(key ? { idempotencyKey: key } : {}),
        note,
        expected: {
          quantity: expectedQuantity,
          fromLocationId: from._id,
          fromPath: from.path,
          toLocationId: to._id,
          toPath: to.path,
        },
        actual: {
          quantity: actualQuantity,
          applied,
          onHand,
          fromPath: from.path,
          toPath: to.path,
        },
      });
    } else if (movementId) {
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: "inventory.transfer_confirmed",
        entityTable: "stockMovements",
        entityId: movementId,
        afterJson: JSON.stringify({
          expectedQuantity,
          actualQuantity,
          fromPath: from.path,
          toPath: to.path,
          sku: item.sku,
        }),
      });
    }
    return { applied, replayed: false as const, movementId, discrepancyId };
  },
});

export const move = mutation({
  args: {
    stockItemId: v.id("stockItems"),
    movementType: stockMovementType,
    quantity: v.number(),
    fromLocationId: v.optional(v.id("locations")),
    toLocationId: v.optional(v.id("locations")),
    reason: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    /** Issue only (#65): the account holder or directory person who received it. */
    recipientUserId: v.optional(v.id("users")),
    recipientPersonId: v.optional(v.id("directoryPeople")),
    /** Issue only: the place the stock went to be used. A person, a place, both, or neither. */
    issuedToLocationId: v.optional(v.id("locations")),
    /** Receipt only (#72): the invoice this stock was bought on. */
    invoiceId: v.optional(v.id("invoices")),
    /** Issue only (#74): ask the recipient to sign a staff receipt (emailed link, or in the app). */
    requestReceipt: v.optional(v.boolean()),
    /** Issue only (#88): the project the stock is used on. Needs Projects turned on. */
    projectId: v.optional(v.id("projects")),
    /**
     * Issue only: also make one asset per unit, assigned to the recipient.
     * The item's category must be kind "both"; needs assets.write and
     * assets.assign as well. One row per unit, at most ISSUE_AS_ASSETS_MAX.
     */
    asAssets: v.optional(
      v.array(
        v.object({
          assetTag: v.string(),
          serial: v.optional(v.string()),
        }),
      ),
    ),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "inventory.write");
    const { requestReceipt, asAssets, ...movement } = args;
    if (requestReceipt && movement.movementType !== "issue") {
      throw itamError("BAD_REQUEST", "Only an issue can ask for a signed receipt.");
    }
    const result = await applyStockMovement(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      ...movement,
      scope: access.scope,
    });
    if (result.replayed) {
      const row = await ctx.db.get(result.movementId);
      return { ...result, receiptId: null, assetIds: row?.assetIds ?? [], assetsCreated: null };
    }
    // Checked after the movement so a replay is answered first; a failed
    // check throws and rolls the movement back with it.
    const units = asAssets ? await checkIssueAsAssets(ctx, access, movement, asAssets) : null;
    const issued = units ? await issueUnitsAsAssets(ctx, access, result.movementId, units) : null;
    const assetIds = issued?.assetIds ?? [];
    /** How many of `assetIds` are new; the rest were assets the company already had. */
    const assetsCreated = issued?.created ?? 0;
    if (!requestReceipt) {
      return { ...result, receiptId: null, assetIds, assetsCreated };
    }
    const row = await ctx.db.get(result.movementId);
    if (!row || (!row.recipientUserId && !row.recipientPersonId)) {
      throw itamError("BAD_REQUEST", "Choose who received the stock to ask them for a signed receipt.");
    }
    const recipient = await resolveRecipient(
      ctx,
      access.company._id,
      row.recipientUserId ? { userId: row.recipientUserId } : { personId: row.recipientPersonId },
    );
    const receipt = await insertReceipt(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      recipient,
      lines: await buildLines(
        ctx,
        access.company._id,
        recipient,
        { assignmentIds: issued?.assignmentIds ?? [], stockMovementIds: [row._id] },
        access,
      ),
    });
    return { ...result, receiptId: receipt.receiptId, assetIds, assetsCreated };
  },
});

async function issuedAssets(ctx: QueryCtx, tenantId: Id<"tenants">, ids: Id<"assets">[] | undefined) {
  const rows: Array<{ id: Id<"assets">; assetTag: string }> = [];
  for (const id of ids ?? []) {
    const asset = await ctx.db.get(id);
    if (asset && asset.tenantId === tenantId) {
      rows.push({ id: asset._id, assetTag: asset.assetTag });
    }
  }
  return rows;
}

/** Most units one issue can turn into assets (keeps the receipt under its line cap). */
export const ISSUE_AS_ASSETS_MAX = 25;

type MoveAccess = Awaited<ReturnType<typeof requireScoped>>;
/**
 * One unit of an issue-as-assets: a new asset to make, or an asset the company
 * already has (found by its tag or serial) to hand over instead.
 */
type IssueUnit =
  | { kind: "new"; assetTag: string; serialRaw: string | null }
  | { kind: "existing"; asset: Doc<"assets">; serialRaw: string | null; addSerial: boolean };

/** Free asset tags to prefill when issuing a stock item as assets. */
export const suggestAssetTags = query({
  args: { stockItemId: v.id("stockItems"), count: v.number() },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, ["inventory.write", "assets.write"]);
    const item = await requireCompanyDoc(
      await ctx.db.get(args.stockItemId),
      access.company._id,
      "Stock item was not found.",
    );
    const count = Math.max(0, Math.min(ISSUE_AS_ASSETS_MAX, Math.floor(args.count)));
    return await nextFreeAssetTags(ctx, access.company._id, item.sku, count);
  },
});

/** Every check for an issue-as-assets request, before anything is written. */
async function checkIssueAsAssets(
  ctx: MutationCtx,
  access: MoveAccess,
  movement: {
    stockItemId: Id<"stockItems">;
    movementType: StockMovementType;
    quantity: number;
    recipientUserId?: Id<"users">;
    recipientPersonId?: Id<"directoryPeople">;
  },
  rows: Array<{ assetTag: string; serial?: string }>,
): Promise<{ item: Doc<"stockItems">; categoryId: Id<"categories">; units: IssueUnit[] }> {
  if (movement.movementType !== "issue") {
    throw itamError("BAD_REQUEST", "Only an issue can create assets.");
  }
  if (!access.permissions.includes("assets.write") || !access.permissions.includes("assets.assign")) {
    throw itamError("FORBIDDEN", "Issuing as assets needs permission to create and assign assets.");
  }
  if (!movement.recipientUserId && !movement.recipientPersonId) {
    throw itamError("BAD_REQUEST", "Choose who received it to issue it as assets.");
  }
  if (rows.length !== movement.quantity) {
    throw itamError("BAD_REQUEST", "Give one asset tag for each unit issued.");
  }
  if (rows.length < 1 || rows.length > ISSUE_AS_ASSETS_MAX) {
    throw itamError("BAD_REQUEST", `Issue 1 to ${ISSUE_AS_ASSETS_MAX} units as assets at a time.`);
  }
  const item = await requireCompanyDoc(
    await ctx.db.get(movement.stockItemId),
    access.company._id,
    "Stock item was not found.",
  );
  const category = item.categoryId ? await ctx.db.get(item.categoryId) : null;
  if (!category || category.tenantId !== access.company._id || category.isArchived || category.kind !== "both") {
    throw itamError("BAD_REQUEST", "This item's category isn't tracked as assets. Set its category to Asset and stock.");
  }
  const tags = new Set<string>();
  const serials = new Set<string>();
  const existingIds = new Set<string>();
  const units: IssueUnit[] = [];
  for (const row of rows) {
    const tag = row.assetTag.trim().toUpperCase();
    if (tags.has(tag)) {
      throw itamError("BAD_REQUEST", `Asset tag ${tag} is used twice.`);
    }
    tags.add(tag);
    const serialRaw = row.serial?.trim() || null;
    const normalized = serialRaw ? normalizeSerial(serialRaw) : null;
    if (normalized) {
      if (serials.has(normalized)) {
        throw itamError("BAD_REQUEST", `Serial ${serialRaw} is entered twice.`);
      }
      serials.add(normalized);
    }
    const canonical = canonicalAssetTag(row.assetTag);
    const byTag = canonical ? (await findAssetByTag(ctx, access.company._id, canonical))?.asset ?? null : null;
    const bySerial = normalized ? await assetsWithSerial(ctx, access.company._id, normalized) : [];
    let existing: Doc<"assets"> | null = null;
    let addSerial = false;
    if (byTag) {
      // The tag is an asset the company already has: hand that one over.
      if (bySerial.some((asset) => asset._id !== byTag._id)) {
        throw itamError("BAD_REQUEST", `Serial ${serialRaw} is on another asset, not ${byTag.assetTag}.`);
      }
      existing = byTag;
      addSerial = Boolean(normalized) && bySerial.length === 0;
    } else if (bySerial.length > 1) {
      throw itamError(
        "BAD_REQUEST",
        `Serial ${serialRaw} is on more than one asset. Type the asset tag of the one you are handing over.`,
      );
    } else if (bySerial.length === 1) {
      existing = bySerial[0] ?? null;
    }
    if (existing) {
      assertIssuableAsset(existing);
      if (existingIds.has(existing._id)) {
        throw itamError("BAD_REQUEST", `Asset ${existing.assetTag} is in the list twice.`);
      }
      existingIds.add(existing._id);
      units.push({ kind: "existing", asset: existing, serialRaw, addSerial });
    } else {
      units.push({ kind: "new", assetTag: row.assetTag, serialRaw });
    }
  }
  return { item, categoryId: category._id, units };
}

/** Active (not archived) assets that carry this serial. */
async function assetsWithSerial(ctx: MutationCtx, tenantId: Id<"tenants">, serialNormalized: string) {
  const rows = await ctx.db
    .query("assetSerials")
    .withIndex("by_company_and_serial", (q) => q.eq("tenantId", tenantId).eq("serialNormalized", serialNormalized))
    .take(8);
  const assets: Doc<"assets">[] = [];
  for (const row of rows) {
    const asset = await ctx.db.get(row.assetId);
    if (asset && asset.tenantId === tenantId && !asset.isArchived && !assets.some((seen) => seen._id === asset._id)) {
      assets.push(asset);
    }
  }
  return assets;
}

/** An existing asset can be handed over when it is active, in hand, and held by nobody. */
function assertIssuableAsset(asset: Doc<"assets">) {
  if (asset.isArchived) {
    throw itamError("BAD_REQUEST", `Asset ${asset.assetTag} is archived. Restore it before issuing it.`);
  }
  if (asset.status === "assigned" || asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
    throw itamError("BAD_REQUEST", `Asset ${asset.assetTag} is already assigned. Return it before issuing it.`);
  }
  if (asset.status === "retired" || asset.status === "lost") {
    throw itamError("BAD_REQUEST", `Asset ${asset.assetTag} is ${asset.status}. Change its status before issuing it.`);
  }
}

/** Create and assign one asset per unit, then link any device discovery already saw. */
async function issueUnitsAsAssets(
  ctx: MutationCtx,
  access: MoveAccess,
  movementId: Id<"stockMovements">,
  plan: { item: Doc<"stockItems">; categoryId: Id<"categories">; units: IssueUnit[] },
) {
  const movement = await ctx.db.get(movementId);
  if (!movement) {
    throw itamError("NOT_FOUND", "Stock movement was not found.");
  }
  const { item } = plan;
  const assetIds: Id<"assets">[] = [];
  const assignmentIds: Id<"custodyAssignments">[] = [];
  const now = Date.now();
  let created = 0;
  for (const unit of plan.units) {
    const assetId = unit.kind === "existing" ? unit.asset._id : await createIssuedAsset(ctx, access, plan, movement, unit);
    if (unit.kind === "existing") {
      if (unit.addSerial && unit.serialRaw) {
        await addPrimarySerialIfMissing(ctx, access.company._id, unit.asset._id, unit.serialRaw, now);
      }
    } else {
      created += 1;
    }
    const assigned = await assignAsset(
      ctx,
      access,
      {
        assetId,
        ...(movement.recipientUserId
          ? { assigneeId: movement.recipientUserId }
          : { assigneePersonId: movement.recipientPersonId }),
      },
      { inCart: true, requestReceipt: false },
    );
    assetIds.push(assetId);
    assignmentIds.push(assigned.assignmentId);
  }
  await ctx.db.patch(movementId, { assetIds });
  await writeAudit(ctx, {
    tenantId: access.company._id,
    actorUserId: access.user._id,
    action: "stock.issued_as_assets",
    entityTable: "stockMovements",
    entityId: movementId,
    afterJson: JSON.stringify({ stockItemId: item._id, assetIds, created, existing: assetIds.length - created }),
  });
  for (const unit of plan.units) {
    if (unit.serialRaw) {
      await autoLinkSerialMatches(ctx, access.company._id, normalizeSerial(unit.serialRaw));
    }
  }
  return { assetIds, assignmentIds, created };
}

async function createIssuedAsset(
  ctx: MutationCtx,
  access: MoveAccess,
  plan: { item: Doc<"stockItems">; categoryId: Id<"categories"> },
  movement: Doc<"stockMovements">,
  unit: Extract<IssueUnit, { kind: "new" }>,
) {
  const { item } = plan;
  const { assetId } = await createAssetAs(
    ctx,
    access,
    {
      assetTag: unit.assetTag,
      categoryId: plan.categoryId,
      name: item.name,
      condition: item.condition ?? "new",
      status: "in_stock",
      locationId: movement.issuedToLocationId ?? movement.fromLocationId,
      ...(item.unitCostMinor !== undefined && item.unitCurrency
        ? { purchaseCostMinor: item.unitCostMinor, purchaseCurrency: item.unitCurrency }
        : {}),
      serials: unit.serialRaw ? [{ serialRaw: unit.serialRaw, isPrimary: true }] : [],
      customFields: [],
      stockItemId: item._id,
    },
    { skipStockPull: true },
  );
  return assetId;
}

/** Give an existing asset the serial typed for it, as its primary when it has none. */
async function addPrimarySerialIfMissing(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  assetId: Id<"assets">,
  serialRaw: string,
  now: number,
) {
  const serialNormalized = normalizeSerial(serialRaw);
  const own = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .take(8);
  if (own.some((row) => row.serialNormalized === serialNormalized)) {
    return;
  }
  await ctx.db.insert("assetSerials", {
    tenantId,
    assetId,
    serialRaw,
    serialNormalized,
    isPrimary: !own.some((row) => row.isPrimary),
    source: "itam",
    createdAt: now,
  });
  const asset = await ctx.db.get(assetId);
  if (asset) {
    await ctx.db.patch(assetId, {
      searchText: assetSearchText(asset, [...own.map((row) => row.serialRaw), serialRaw]),
      updatedAt: now,
    });
  }
}

export async function applyStockMovement(
  ctx: MutationCtx,
  args: {
    tenantId: Id<"tenants">;
    actorUserId: Id<"users">;
    stockItemId: Id<"stockItems">;
    movementType: StockMovementType;
    quantity: number;
    fromLocationId?: Id<"locations">;
    toLocationId?: Id<"locations">;
    reason?: string;
    idempotencyKey?: string;
    recipientUserId?: Id<"users">;
    recipientPersonId?: Id<"directoryPeople">;
    /** Issue only: where the stock went to be used. Recorded, never added to a balance. */
    issuedToLocationId?: Id<"locations">;
    /** Receipt only (#72): the invoice the stock was bought on. Also links the item to the invoice. */
    invoiceId?: Id<"invoices">;
    /** Issue only (#88): the project the stock is used on. */
    projectId?: Id<"projects">;
    /** The caller's location scope (#66). Internal callers (import, write-off) pass none. */
    scope?: LocationScope;
  },
) {
  const key = cleanKey(args.idempotencyKey);
  if (key) {
    const existing = await ctx.db
      .query("stockMovements")
      .withIndex("by_company_and_idempotency", (q) =>
        q.eq("tenantId", args.tenantId).eq("idempotencyKey", key),
      )
      .unique();
    if (existing) {
      if (existing.stockItemId !== args.stockItemId) {
        throw itamError("BAD_REQUEST", "That idempotency key was already used for another stock item.");
      }
      return { movementId: existing._id, replayed: true as const };
    }
  }

  const item = await requireCompanyDoc(
    await ctx.db.get(args.stockItemId),
    args.tenantId,
    "Stock item was not found.",
  );
  if (item.isArchived) {
    throw itamError("BAD_REQUEST", "Archived stock items cannot move.");
  }
  const plan = planMovement(args.movementType, args.quantity);
  const from = plan.from
    ? await requireLocation(ctx, args.tenantId, args.fromLocationId, "A source location is required.")
    : null;
  const to = plan.to
    ? await requireLocation(ctx, args.tenantId, args.toLocationId, "A destination location is required.")
    : null;
  if (from && to && from._id === to._id) {
    throw itamError("BAD_REQUEST", "Transfer locations must be different.");
  }
  if (args.scope) {
    const denial = { tenantId: args.tenantId, userId: args.actorUserId, action: "stock.moved" };
    if (from) assertInScope(args.scope, from._id, denial, SCOPE_MESSAGE);
    if (to) assertInScope(args.scope, to._id, denial, SCOPE_MESSAGE);
  }
  if (plan.from && args.toLocationId && args.movementType === "issue") {
    throw itamError("BAD_REQUEST", "An issue records only the source location.");
  }
  if (args.issuedToLocationId && args.movementType !== "issue") {
    throw itamError("BAD_REQUEST", "Only an issue records the location it went to.");
  }
  const issuedTo = args.issuedToLocationId
    ? await requireLocation(ctx, args.tenantId, args.issuedToLocationId, "Choose where the stock went.")
    : null;
  if (issuedTo && args.scope) {
    assertInScope(args.scope, issuedTo._id, { tenantId: args.tenantId, userId: args.actorUserId, action: "stock.moved" }, SCOPE_MESSAGE);
  }
  if (args.invoiceId && args.movementType !== "receipt") {
    throw itamError("BAD_REQUEST", "Only a receipt records an invoice.");
  }
  if (args.invoiceId) {
    await requireCompanyDoc(await ctx.db.get(args.invoiceId), args.tenantId, "Invoice was not found.");
  }
  if (args.projectId) {
    if (args.movementType !== "issue") {
      throw itamError("BAD_REQUEST", "Only an issue records a project.");
    }
    assertFeature(await loadModules(ctx, args.tenantId), "projects");
    const project = await requireCompanyDoc(await ctx.db.get(args.projectId), args.tenantId, "Project was not found.");
    if (project.isArchived) {
      throw itamError("BAD_REQUEST", "That project is archived.");
    }
  }
  const wantsRecipient = Boolean(args.recipientUserId || args.recipientPersonId);
  if (wantsRecipient && args.movementType !== "issue") {
    throw itamError("BAD_REQUEST", "Only an issue records who received the stock.");
  }
  // Never creates an account: a directory-only person is stored by their directory id.
  const recipient = wantsRecipient
    ? await resolveHolder(ctx, args.tenantId, { userId: args.recipientUserId, personId: args.recipientPersonId })
    : null;

  const now = Date.now();
  const movementId = await ctx.db.insert("stockMovements", {
    tenantId: args.tenantId,
    stockItemId: item._id,
    movementType: args.movementType,
    quantity: plan.storedQuantity,
    actorUserId: args.actorUserId,
    createdAt: now,
    ...(from ? { fromLocationId: from._id } : {}),
    ...(to ? { toLocationId: to._id } : {}),
    ...(args.reason?.trim() ? { reason: args.reason.trim().slice(0, 200) } : {}),
    ...(key ? { idempotencyKey: key } : {}),
    ...(recipient?.userId ? { recipientUserId: recipient.userId } : {}),
    ...(recipient?.personId ? { recipientPersonId: recipient.personId } : {}),
    ...(issuedTo ? { issuedToLocationId: issuedTo._id } : {}),
    ...(args.invoiceId ? { invoiceId: args.invoiceId } : {}),
    ...(args.projectId ? { projectId: args.projectId } : {}),
  });
  if (args.invoiceId) {
    const invoiceId = args.invoiceId;
    const linked = await ctx.db
      .query("invoiceStockLinks")
      .withIndex("by_company_invoice_stock", (q) => q.eq("tenantId", args.tenantId).eq("invoiceId", invoiceId).eq("stockItemId", item._id))
      .first();
    if (!linked) {
      await ctx.db.insert("invoiceStockLinks", {
        tenantId: args.tenantId,
        invoiceId,
        stockItemId: item._id,
        linkedByUserId: args.actorUserId,
        createdAt: now,
      });
    }
  }

  const balances: { from?: number; to?: number } = {};
  if (from && plan.fromDelta !== 0) {
    balances.from = await adjustBalance(ctx, args.tenantId, item._id, from._id, plan.fromDelta, now);
  }
  if (to && plan.toDelta !== 0) {
    balances.to = await adjustBalance(ctx, args.tenantId, item._id, to._id, plan.toDelta, now);
  }
  if (args.movementType === "count" && to && plan.toDelta === 0) {
    balances.to = await readQuantity(ctx, args.tenantId, item._id, to._id);
  }

  await writeAudit(ctx, {
    tenantId: args.tenantId,
    actorUserId: args.actorUserId,
    action: "stock.moved",
    entityTable: "stockMovements",
    entityId: movementId,
    afterJson: JSON.stringify({
      sku: item.sku,
      movementType: args.movementType,
      quantity: plan.storedQuantity,
      balances,
      ...(issuedTo ? { issuedToLocationId: issuedTo._id, issuedToLocationName: issuedTo.name } : {}),
      ...(args.projectId ? { projectId: args.projectId } : {}),
      ...(recipient
        ? {
            recipientUserId: recipient.userId ?? null,
            recipientPersonId: recipient.personId ?? null,
            recipientKind: recipient.kind,
          }
        : {}),
    }),
  });
  return { movementId, replayed: false as const };
}

function planMovement(movementType: StockMovementType, quantity: number) {
  if (movementType === "adjustment" || movementType === "count") {
    if (!Number.isSafeInteger(quantity) || Math.abs(quantity) > MAX_QTY) {
      throw itamError("BAD_REQUEST", "Quantity must be a whole number.");
    }
    if (movementType === "adjustment" && quantity === 0) {
      throw itamError("BAD_REQUEST", "An adjustment needs a non-zero quantity.");
    }
    return {
      storedQuantity: quantity,
      from: false,
      to: true,
      fromDelta: 0,
      toDelta: quantity,
    };
  }
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_QTY) {
    throw itamError("BAD_REQUEST", "Quantity must be a positive whole number.");
  }
  if (movementType === "issue") {
    return { storedQuantity: -quantity, from: true, to: false, fromDelta: -quantity, toDelta: 0 };
  }
  if (movementType === "transfer") {
    return { storedQuantity: quantity, from: true, to: true, fromDelta: -quantity, toDelta: quantity };
  }
  return { storedQuantity: quantity, from: false, to: true, fromDelta: 0, toDelta: quantity };
}

async function requireLocation(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  locationId: Id<"locations"> | undefined,
  missing: string,
) {
  if (!locationId) {
    throw itamError("BAD_REQUEST", missing);
  }
  const location = await requireCompanyDoc(await ctx.db.get(locationId), tenantId, "Location was not found.");
  if (location.isArchived) {
    throw itamError("BAD_REQUEST", "That location is archived.");
  }
  return location;
}

export async function readOnHand(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  stockItemId: Id<"stockItems">,
  locationId: Id<"locations">,
) {
  return await readQuantity(ctx, tenantId, stockItemId, locationId);
}

async function readQuantity(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  stockItemId: Id<"stockItems">,
  locationId: Id<"locations">,
) {
  const row = await ctx.db
    .query("stockBalances")
    .withIndex("by_company_item_location", (q) =>
      q.eq("tenantId", tenantId).eq("stockItemId", stockItemId).eq("locationId", locationId),
    )
    .unique();
  return row?.quantity ?? 0;
}

async function adjustBalance(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  stockItemId: Id<"stockItems">,
  locationId: Id<"locations">,
  delta: number,
  now: number,
) {
  const row = await ctx.db
    .query("stockBalances")
    .withIndex("by_company_item_location", (q) =>
      q.eq("tenantId", tenantId).eq("stockItemId", stockItemId).eq("locationId", locationId),
    )
    .unique();
  const next = (row?.quantity ?? 0) + delta;
  if (!Number.isSafeInteger(next) || next < 0) {
    throw itamError("BAD_REQUEST", "That movement would make the on-hand quantity negative.");
  }
  if (row) {
    await ctx.db.patch(row._id, { quantity: next, updatedAt: now });
  } else {
    await ctx.db.insert("stockBalances", {
      tenantId,
      stockItemId,
      locationId,
      quantity: next,
      updatedAt: now,
    });
  }
  return next;
}

const SCOPE_MESSAGE = "That location is outside the locations you can work in.";

/**
 * Location scope (#66): a scoped person sees items stocked in one of their
 * locations, and catalog entries never stocked anywhere (so they can receive
 * them). Items stocked only elsewhere are hidden.
 */
function itemVisible(scope: LocationScope, balances: Doc<"stockBalances">[]) {
  if (scope.all || balances.length === 0) return true;
  return balances.some((balance) => inScope(scope, balance.locationId));
}

async function visibleItems(ctx: QueryCtx, scope: LocationScope, items: Doc<"stockItems">[]) {
  if (scope.all) return items;
  const visible = [];
  for (const item of items) {
    const balances = await itemBalances(ctx, item._id);
    if (itemVisible(scope, balances.filter((row) => row.tenantId === item.tenantId))) visible.push(item);
  }
  return visible;
}

function summarizeItem(item: Doc<"stockItems">, company: Pick<Doc<"tenants">, "defaultReorderPoint">) {
  return {
    id: item._id,
    sku: item.sku,
    name: item.name,
    unit: item.unit,
    description: item.description ?? null,
    categoryId: item.categoryId ?? null,
    condition: item.condition ?? null,
    conditionLabel: item.condition ? ASSET_CONDITION_LABELS[item.condition] : null,
    customFields: item.customFields ?? [],
    extraFields: item.extraFields ?? [],
    isArchived: item.isArchived,
    /** The item's own reorder point, or null when it follows the company default. */
    reorderPoint: isValidReorderPoint(item.reorderPoint) ? item.reorderPoint : null,
    /** The reorder point in effect: the item's own, else the company default, else 3. */
    effectiveReorderPoint: effectiveReorderPoint(item.reorderPoint, company.defaultReorderPoint),
    /** Cost of one unit in minor units (#70), or null when not recorded. */
    unitCostMinor: item.unitCostMinor !== undefined && item.unitCurrency ? item.unitCostMinor : null,
    unitCurrency: item.unitCostMinor !== undefined && item.unitCurrency ? item.unitCurrency : null,
  };
}

/** Unit cost fields to store, or undefined when neither is given. Throws on a bad pair. */
function requireUnitCost(cost: number | undefined, currency: string | undefined) {
  const error = validateMoney(cost, currency);
  if (error) {
    throw itamError("BAD_REQUEST", error.replace("Purchase cost", "Unit cost"));
  }
  if (cost === undefined) {
    return undefined;
  }
  return { unitCostMinor: cost, unitCurrency: (currency ?? "").trim().toUpperCase() };
}

function companyReorderPoint(company: Pick<Doc<"tenants">, "defaultReorderPoint">) {
  return effectiveReorderPoint(null, company.defaultReorderPoint);
}

function requireReorderPoint(value: number) {
  if (!isValidReorderPoint(value)) {
    throw itamError("BAD_REQUEST", `Reorder point must be a whole number from 0 to ${MAX_REORDER_POINT.toLocaleString("en-US")}.`);
  }
  return value;
}

function requireWhole(quantity: number, label: string) {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > MAX_QTY) {
    throw itamError("BAD_REQUEST", `${label} must be a whole number.`);
  }
  return quantity;
}

function requireSku(raw: string) {
  const sku = canonicalSku(raw);
  if (!sku) {
    throw itamError("BAD_REQUEST", "SKU must start with a letter or number and stay within 40 characters.");
  }
  return sku;
}

async function requireStockCategory(ctx: MutationCtx, tenantId: Id<"tenants">, categoryId: Id<"categories">) {
  const category = await requireCompanyDoc(await ctx.db.get(categoryId), tenantId, "Category was not found.");
  if (category.isArchived || (category.kind !== "stock" && category.kind !== "both")) {
    throw itamError("BAD_REQUEST", "Stock items use a stock category.");
  }
  return category;
}

function requireExtraFields(rows: ExtraField[]) {
  const cleaned = cleanExtraFields(rows);
  if (!cleaned.ok) {
    throw itamError("BAD_REQUEST", cleaned.error);
  }
  return cleaned.values;
}

function requireName(raw: string) {
  const name = raw.trim();
  if (name.length < 1 || name.length > 80) {
    throw itamError("BAD_REQUEST", "Stock name must be 1–80 characters.");
  }
  return name;
}

function cleanUnit(raw: string | undefined) {
  const unit = raw?.trim() || "each";
  if (unit.length > 20) {
    throw itamError("BAD_REQUEST", "Unit must be 20 characters or fewer.");
  }
  return unit;
}

function cleanKey(raw: string | undefined) {
  const key = raw?.trim() ?? "";
  if (!key) {
    return null;
  }
  if (key.length > 80) {
    throw itamError("BAD_REQUEST", "Idempotency key must be 80 characters or fewer.");
  }
  return key;
}
