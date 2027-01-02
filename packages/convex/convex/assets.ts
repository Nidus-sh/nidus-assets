import {
  ASSET_CONDITION_LABELS,
  ASSET_OWNERSHIP_LABELS,
  ASSET_STATUSES,
  ASSET_STATUS_LABELS,
  BULK_ASSETS_MAX,
  LIST_CAP,
  assetSearchText,
  COST_CENTER_MAX,
  computeBookValueMinor,
  canonicalAssetTag,
  cleanExtraFields,
  matchesWarrantyFilter,
  normalizeCostCenter,
  normalizeSerial,
  recordMatchesVendor,
  validateCustomFields,
  validateMoney,
  vendorMatchKeys,
  isOwnedAsset,
  type AssetOwnership,
  type AssetStatus,
  type AssetWarrantyFilter,
  type ExtraField,
  type FieldSpec,
} from "@itam/shared";
import { paginationOptsValidator } from "convex/server";
import { v, type Infer } from "convex/values";

/** Who is changing an asset: a signed-in person, or an API key acting as the admin who issued it. */
export type AssetActor = { company: Doc<"tenants">; user: Doc<"users">; scope: LocationScope; via?: "api" };
import { storedFileUrl } from "./lib/files";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import { internalMutation, mutation } from "./lib/costMutations";
import { internal } from "./_generated/api";
import { requirePermission } from "./lib/access";
import { assertInScope, denialFor, inScope, requireScoped, scopedAssets, type LocationScope } from "./lib/locationScope";
import { noteAssetsCreated } from "./lib/billing";
import { loadTenets } from "./lib/tenets";
import { writeAudit } from "./lib/audit";
import { holderLabel } from "./lib/assignees";
import { costCenterResolver, depreciationPolicyLookup } from "./lib/fiscal";
import { requireCompanyDoc } from "./lib/company";
import { findDiscrepancyByKey, recordDiscrepancy } from "./lib/discrepancy";
import { itamError } from "./lib/errors";
import { assetCondition, assetOwnership, assetStatus, customFieldValue, extraField } from "./validators";
import { resolveAssetPreview } from "./lib/photos";
import { deleteAssetCascade, isTooMuchHistory } from "./lib/assetDelete";
import { resolveVendorRef } from "./lib/vendorMatch";
import {
  assertAssetTagAvailable,
  changeAssetTag,
  findAssetByTag,
  listAssetTagAliases,
  requireNewAssetTag,
} from "./lib/assetTags";
import { applyStockMovement, readOnHand } from "./stock";
import { scheduledSummaryForAsset } from "./scheduledCheckouts";

const EDITABLE_STATUSES = ["in_stock", "in_repair", "retired", "lost", "pending"] as const;

const serialInput = v.object({
  serialRaw: v.string(),
  isPrimary: v.boolean(),
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireScoped(ctx, "assets.read");
    const rows = access.scope.all
      ? await ctx.db
          .query("assets")
          .withIndex("by_company_and_archived", (q) =>
            q.eq("tenantId", access.company._id).eq("isArchived", false),
          )
          .take(LIST_CAP + 1)
      : (await scopedAssets(ctx, access.company._id, access.scope, SCOPED_CAP)).assets
          .filter((asset) => !asset.isArchived)
          .slice(0, LIST_CAP + 1);
    const assets = [];
    for (const asset of rows.slice(0, LIST_CAP)) {
      assets.push(await toListItem(ctx, asset));
    }
    return { assets, capped: rows.length > LIST_CAP };
  },
});

export const search = query({
  args: {
    query: v.string(),
    includeArchived: v.optional(v.boolean()),
    /** Only assets in this status. Archived rows still follow includeArchived. */
    status: v.optional(assetStatus),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const term = args.query.trim();
    const status = args.status;
    if (!term && !access.scope.all) {
      const rows = (await scopedAssets(ctx, access.company._id, access.scope, SCOPED_CAP)).assets.filter(
        (asset) => asset.isArchived === (args.includeArchived === true) && (!status || asset.status === status),
      );
      const assets = [];
      for (const asset of rows.slice(0, LIST_CAP)) {
        assets.push(await toListItem(ctx, asset));
      }
      return { assets, capped: rows.length > LIST_CAP };
    }
    if (!term && status) {
      const rows = await ctx.db
        .query("assets")
        .withIndex("by_company_and_status", (q) => q.eq("tenantId", access.company._id).eq("status", status))
        .filter((q) => q.eq(q.field("isArchived"), args.includeArchived === true))
        .take(LIST_CAP + 1);
      const assets = [];
      for (const asset of rows.slice(0, LIST_CAP)) {
        assets.push(await toListItem(ctx, asset));
      }
      return { assets, capped: rows.length > LIST_CAP };
    }
    if (!term) {
      const rows = await ctx.db
        .query("assets")
        .withIndex("by_company_and_archived", (q) =>
          q.eq("tenantId", access.company._id).eq("isArchived", args.includeArchived === true),
        )
        .take(LIST_CAP + 1);
      const assets = [];
      for (const asset of rows.slice(0, LIST_CAP)) {
        assets.push(await toListItem(ctx, asset));
      }
      return { assets, capped: rows.length > LIST_CAP };
    }
    const found = new Map<string, Doc<"assets">>();
    const tag = canonicalAssetTag(term);
    if (tag) {
      // Current tag first, then an old tag (labels printed before a rename).
      const exact = (await findAssetByTag(ctx, access.company._id, tag))?.asset;
      if (exact && (args.includeArchived || !exact.isArchived)) {
        found.set(exact._id, exact);
      }
    }
    const serial = normalizeSerial(term);
    if (serial) {
      const serials = await ctx.db
        .query("assetSerials")
        .withIndex("by_company_and_serial", (q) =>
          q.eq("tenantId", access.company._id).eq("serialNormalized", serial),
        )
        .take(10);
      for (const row of serials) {
        const asset = await ctx.db.get(row.assetId);
        if (asset && asset.tenantId === access.company._id && (args.includeArchived || !asset.isArchived)) {
          found.set(asset._id, asset);
        }
      }
    }
    const searchLimit = access.scope.all && !status ? LIST_CAP + 1 : LIST_CAP * 4;
    const searched = await ctx.db
      .query("assets")
      .withSearchIndex("search_text", (q) => {
        const searchedQuery = q.search("searchText", term).eq("tenantId", access.company._id);
        return args.includeArchived ? searchedQuery : searchedQuery.eq("isArchived", false);
      })
      .take(searchLimit);
    for (const asset of searched) {
      found.set(asset._id, asset);
    }
    const matched = [...found.values()].filter(
      (asset) => (!status || asset.status === status) && inScope(access.scope, asset.locationId),
    );
    const assets = [];
    for (const asset of matched.slice(0, LIST_CAP)) {
      assets.push(await toListItem(ctx, asset));
    }
    return { assets, capped: matched.length > LIST_CAP };
  },
});

/** Largest page a client may ask for. */
const PAGE_MAX = 100;
/** Most assets read for a location-scoped person (#66). */
const SCOPED_CAP = 2000;

/**
 * Asset list with a cursor, so any asset in a large company can be reached.
 * Without a term it walks the archived/status index. With a term it pages the
 * search index; an exact tag or serial match leads the first page and is left
 * out of later pages.
 */
export const listPage = query({
  args: {
    paginationOpts: paginationOptsValidator,
    query: v.optional(v.string()),
    includeArchived: v.optional(v.boolean()),
    status: v.optional(assetStatus),
    ownership: v.optional(assetOwnership),
    condition: v.optional(assetCondition),
    categoryId: v.optional(v.id("categories")),
    locationId: v.optional(v.id("locations")),
    vendorId: v.optional(v.id("vendors")),
    warranty: v.optional(
      v.union(v.literal("expiring_30"), v.literal("expired"), v.literal("active"), v.literal("missing")),
    ),
    assignment: v.optional(v.union(v.literal("assigned"), v.literal("unassigned"))),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const archived = args.includeArchived === true;
    const status = args.status;
    const ownership = args.ownership;
    const condition = args.condition;
    const categoryId = args.categoryId;
    const locationId = args.locationId;
    const vendorId = args.vendorId;
    const warranty = args.warranty as AssetWarrantyFilter | undefined;
    const assignment = args.assignment;
    const term = args.query?.trim().slice(0, 200) ?? "";
    const now = Date.now();
    const paginationOpts = {
      ...args.paginationOpts,
      numItems: Math.min(Math.max(args.paginationOpts.numItems, 1), PAGE_MAX),
    };

    let locationFilterSet: Set<Id<"locations">> | null = null;
    if (locationId) {
      const locs = await ctx.db
        .query("locations")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500);
      const children = new Map<Id<"locations">, Id<"locations">[]>();
      for (const loc of locs) {
        if (!loc.parentId) continue;
        const list = children.get(loc.parentId);
        if (list) list.push(loc._id);
        else children.set(loc.parentId, [loc._id]);
      }
      locationFilterSet = new Set([locationId]);
      const stack: Id<"locations">[] = [locationId];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        for (const child of children.get(cur) ?? []) {
          if (!locationFilterSet.has(child)) {
            locationFilterSet.add(child);
            stack.push(child);
          }
        }
      }
    }

    let vendorFilterKeys: Set<string> | null = null;
    if (vendorId) {
      const vendorRow = await ctx.db.get(vendorId);
      if (vendorRow && vendorRow.tenantId === tenantId) {
        vendorFilterKeys = vendorMatchKeys(vendorRow);
      } else {
        return { page: [], isDone: true, continueCursor: "" };
      }
    }

    const hasExtraFacets = Boolean(condition || categoryId || locationId || vendorId || warranty || assignment);

    const isAssigned = (asset: Doc<"assets">) =>
      asset.status === "assigned" ||
      Boolean(asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId);

    // "Include archived" means archived rows too, so it reads both halves of the index.
    const keep = (asset: Doc<"assets">) =>
      (archived || !asset.isArchived) &&
      (!status || asset.status === status) &&
      (!ownership || (asset.ownership ?? "owned") === ownership) &&
      (!condition || asset.condition === condition) &&
      (!categoryId || asset.categoryId === categoryId) &&
      (!locationFilterSet || (asset.locationId !== undefined && locationFilterSet.has(asset.locationId))) &&
      (!vendorId ||
        (vendorFilterKeys !== null &&
          recordMatchesVendor({ vendorId: asset.vendorId, vendor: asset.vendor }, vendorId, vendorFilterKeys))) &&
      matchesWarrantyFilter(asset.warrantyExpiresAt, warranty, now) &&
      (!assignment || (assignment === "assigned" ? isAssigned(asset) : !isAssigned(asset))) &&
      inScope(access.scope, asset.locationId);

    if (!term && (!access.scope.all || hasExtraFacets)) {
      let sourceRows: Doc<"assets">[];
      if (!access.scope.all) {
        sourceRows = (await scopedAssets(ctx, tenantId, access.scope, SCOPED_CAP)).assets;
      } else if (categoryId) {
        sourceRows = await ctx.db
          .query("assets")
          .withIndex("by_company_and_category", (q) => q.eq("tenantId", tenantId).eq("categoryId", categoryId))
          .take(SCOPED_CAP);
      } else if (locationFilterSet && locationFilterSet.size === 1 && locationId) {
        sourceRows = await ctx.db
          .query("assets")
          .withIndex("by_company_and_location", (q) => q.eq("tenantId", tenantId).eq("locationId", locationId))
          .take(SCOPED_CAP);
      } else if (status && !archived) {
        sourceRows = await ctx.db
          .query("assets")
          .withIndex("by_company_archived_and_status", (q) =>
            q.eq("tenantId", tenantId).eq("isArchived", false).eq("status", status),
          )
          .take(SCOPED_CAP);
      } else if (!archived) {
        sourceRows = await ctx.db
          .query("assets")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
          .take(SCOPED_CAP);
      } else {
        sourceRows = await ctx.db
          .query("assets")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId))
          .take(SCOPED_CAP);
      }
      const rows = sourceRows
        .filter(keep)
        .sort((left, right) => right._creationTime - left._creationTime);
      const offset = Math.max(0, Number.parseInt(args.paginationOpts.cursor ?? "0", 10) || 0);
      const end = offset + paginationOpts.numItems;
      const page = [];
      for (const asset of rows.slice(offset, end)) page.push(await toListItem(ctx, asset));
      return { page, isDone: end >= rows.length, continueCursor: String(end) };
    }

    if (!term && ownership) {
      // Owned is stored as unset, so the index's `undefined` is owned.
      const result = await ctx.db
        .query("assets")
        .withIndex("by_company_and_ownership", (q) =>
          q.eq("tenantId", tenantId).eq("ownership", storedOwnership(ownership)),
        )
        .filter((q) =>
          q.and(
            archived ? true : q.eq(q.field("isArchived"), false),
            status ? q.eq(q.field("status"), status) : true,
          ),
        )
        .paginate(paginationOpts);
      const page = [];
      for (const asset of result.page) page.push(await toListItem(ctx, asset));
      return { ...result, page };
    }

    if (!term) {
      const base = status
        ? archived
          ? ctx.db
              .query("assets")
              .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", status))
          : ctx.db
              .query("assets")
              .withIndex("by_company_archived_and_status", (q) =>
                q.eq("tenantId", tenantId).eq("isArchived", false).eq("status", status),
              )
        : archived
          ? // Tenant prefix only: active assets first, then archived ones.
            ctx.db.query("assets").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId))
          : ctx.db
              .query("assets")
              .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false));
      const result = await base.paginate(paginationOpts);
      const page = [];
      for (const asset of result.page) page.push(await toListItem(ctx, asset));
      return { ...result, page };
    }

    const exact = new Map<Id<"assets">, Doc<"assets">>();
    const tag = canonicalAssetTag(term);
    if (tag) {
      const hit = (await findAssetByTag(ctx, tenantId, tag))?.asset;
      if (hit && keep(hit)) exact.set(hit._id, hit);
    }
    const serial = normalizeSerial(term);
    if (serial) {
      const serials = await ctx.db
        .query("assetSerials")
        .withIndex("by_company_and_serial", (q) => q.eq("tenantId", tenantId).eq("serialNormalized", serial))
        .take(10);
      for (const row of serials) {
        const asset = await ctx.db.get(row.assetId);
        if (asset && asset.tenantId === tenantId && keep(asset)) exact.set(asset._id, asset);
      }
    }
    const result = await ctx.db
      .query("assets")
      .withSearchIndex("search_text", (q) => {
        let scoped = q.search("searchText", term).eq("tenantId", tenantId);
        if (!archived) scoped = scoped.eq("isArchived", false);
        if (status) scoped = scoped.eq("status", status);
        return scoped;
      })
      .paginate(paginationOpts);
    const rows = [
      ...(args.paginationOpts.cursor === null ? [...exact.values()] : []),
      // `keep` also checks ownership, which the search index can't filter on (#173).
      ...result.page.filter((asset) => !exact.has(asset._id) && keep(asset)),
    ];
    const page = [];
    for (const asset of rows) page.push(await toListItem(ctx, asset));
    return { ...result, page };
  },
});

const COUNT_CAP = 5000;
/** Most active assets read across all statuses on the unscoped path, to stay well under Convex read limits. */
const COUNT_BUDGET = 8000;

/** Active (not archived) asset counts per status, for the list page tiles. */
export const statusCounts = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireScoped(ctx, "assets.read");
    const counts: Partial<Record<Doc<"assets">["status"], number>> = {};
    if (!access.scope.all) {
      const scoped = await scopedAssets(ctx, access.company._id, access.scope, COUNT_CAP);
      for (const status of ASSET_STATUSES) {
        counts[status] = scoped.assets.filter((asset) => !asset.isArchived && asset.status === status).length;
      }
      return { counts, capped: scoped.capped };
    }
    // The archived index skips archived rows, so old retired assets never use up the budget.
    let left = COUNT_BUDGET;
    let capped = false;
    for (const status of ASSET_STATUSES) {
      if (left <= 0) {
        counts[status] = 0;
        capped = true;
        continue;
      }
      const rows = await ctx.db
        .query("assets")
        .withIndex("by_company_archived_and_status", (q) =>
          q.eq("tenantId", access.company._id).eq("isArchived", false).eq("status", status),
        )
        .take(left + 1);
      if (rows.length > left) capped = true;
      counts[status] = Math.min(rows.length, left);
      left -= counts[status];
    }
    return { counts, capped };
  },
});

export const get = query({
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
    return await detail(ctx, asset);
  },
});

export const getByTag = query({
  args: { assetTag: v.string() },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const assetTag = canonicalAssetTag(args.assetTag);
    if (!assetTag) {
      return null;
    }
    // An old tag still opens the asset: printed labels keep working.
    const asset = (await findAssetByTag(ctx, access.company._id, assetTag))?.asset;
    if (!asset || asset.isArchived || !inScope(access.scope, asset.locationId)) {
      return null;
    }
    return await detail(ctx, asset);
  },
});

export const findBySerial = query({
  args: { serial: v.string() },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const serialNormalized = normalizeSerial(args.serial);
    if (!serialNormalized) {
      return [];
    }
    const serials = await ctx.db
      .query("assetSerials")
      .withIndex("by_company_and_serial", (q) =>
        q.eq("tenantId", access.company._id).eq("serialNormalized", serialNormalized),
      )
      .take(10);
    const assets = [];
    for (const serial of serials) {
      const asset = await ctx.db.get(serial.assetId);
      if (asset && asset.tenantId === access.company._id && !asset.isArchived && inScope(access.scope, asset.locationId)) {
        assets.push(await toListItem(ctx, asset));
      }
    }
    return assets;
  },
});

const createArgs = {
    assetTag: v.string(),
    categoryId: v.id("categories"),
    name: v.string(),
    make: v.optional(v.string()),
    model: v.optional(v.string()),
    condition: assetCondition,
    status: assetStatus,
    locationId: v.optional(v.id("locations")),
    purchaseDate: v.optional(v.number()),
    purchaseCostMinor: v.optional(v.number()),
    purchaseCurrency: v.optional(v.string()),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    /** Cost center charged for the asset (#70). Omit to follow the holder's. */
    costCenter: v.optional(v.string()),
    warrantyExpiresAt: v.optional(v.number()),
    /** Source for an initial warranty date ("manual" or "invoice"). Defaults to "manual". */
    warrantySource: v.optional(v.union(v.literal("manual"), v.literal("invoice"))),
    /** Omit for owned. */
    ownership: v.optional(assetOwnership),
    notes: v.optional(v.string()),
    serials: v.array(serialInput),
    customFields: v.array(customFieldValue),
    extraFields: v.optional(v.array(extraField)),
    /** Inventory item to pull from; deducts 1 unit at `locationId` when on hand. */
    stockItemId: v.optional(v.id("stockItems")),
  };
export type CreateAssetArgs = Infer<ReturnType<typeof v.object<typeof createArgs>>>;

export const create = mutation({
  args: createArgs,
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    return await createAssetAs(ctx, access, args);
  },
});

/** Shared by the `create` mutation and the public API (where `access.user` is the admin who issued the key). */
export async function createAssetAs(
  ctx: MutationCtx,
  access: AssetActor,
  args: CreateAssetArgs,
  options?: { skipStockPull?: boolean },
) {
    const assetTag = requireTag(args.assetTag);
    assertEditableStatus(args.status);
    const category = await requireAssetCategory(ctx, access.company._id, args.categoryId);
    const location = await optionalLocation(ctx, access.company._id, args.locationId);
    if (!access.scope.all) {
      assertInScope(access.scope, location?._id, denialFor(access, "catalog.asset_created"), SCOPE_LOCATION_MESSAGE);
    }
    const stockItem = args.stockItemId
      ? await requireCompanyDoc(
          await ctx.db.get(args.stockItemId),
          access.company._id,
          "Inventory item was not found.",
        )
      : null;
    if (stockItem?.isArchived) {
      throw itamError("BAD_REQUEST", "Archived inventory items cannot be used for a new asset.");
    }
    if (stockItem?.categoryId) {
      const stockCategory = await ctx.db.get(stockItem.categoryId);
      if (stockCategory && stockCategory.tenantId === access.company._id && stockCategory.kind === "stock") {
        throw itamError(
          "BAD_REQUEST",
          "Quantity stock items cannot be turned into assets. Change the item's category to Assets and stock first.",
        );
      }
    }
    const moneyError = validateMoney(args.purchaseCostMinor, args.purchaseCurrency);
    if (moneyError) {
      throw itamError("BAD_REQUEST", moneyError);
    }
    const costCenter = optionalCostCenter(args.costCenter);
    const duplicate = await ctx.db
      .query("assets")
      .withIndex("by_company_and_tag", (q) =>
        q.eq("tenantId", access.company._id).eq("assetTag", assetTag),
      )
      .unique();
    const tenets = await loadTenets(ctx, access.company._id);
    if (duplicate && tenets.catalog.tagUniquePerCompany) {
      throw itamError("BAD_REQUEST", "That asset tag is already used in this company.");
    }
    if (!duplicate) {
      // An old tag of another asset stays reserved: its labels scan there.
      await assertAssetTagAvailable(ctx, access.company._id, assetTag);
    }
    const serials = normalizeSerialInputs(args.serials);
    if (!tenets.catalog.serialOptional && serials.length === 0) {
      throw itamError("BAD_REQUEST", "A serial number is required for this company.");
    }
    const fields = await loadFields(ctx, category);
    const custom = validateCustomFields(fields, args.customFields);
    if (!custom.ok) {
      throw itamError("BAD_REQUEST", custom.error);
    }
    const name = requireName(args.name);
    const extra = requireExtraFields(args.extraFields ?? []);
    const resolvedVendor = await resolveVendorRef(ctx, access.company._id, {
      vendorId: args.vendorId,
      vendor: args.vendor,
    });
    const now = Date.now();
    const assetId = await ctx.db.insert("assets", {
      tenantId: access.company._id,
      assetTag,
      categoryId: category._id,
      name,
      condition: args.condition,
      status: args.status,
      customFields: custom.values,
      searchText: assetSearchText(
        {
          assetTag,
          name,
          make: args.make,
          model: args.model,
          vendor: resolvedVendor.vendor,
          purchaseCostMinor: args.purchaseCostMinor,
          purchaseCurrency: args.purchaseCurrency,
          customFields: custom.values,
          extraFields: extra,
          notes: args.notes,
        },
        serials.map((serial) => serial.serialRaw),
      ),
      isArchived: false,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
      ...(args.make?.trim() ? { make: args.make.trim() } : {}),
      ...(args.model?.trim() ? { model: args.model.trim() } : {}),
      ...(location ? { locationId: location._id } : {}),
      ...(args.purchaseDate !== undefined ? { purchaseDate: args.purchaseDate } : {}),
      ...(args.purchaseCostMinor !== undefined
        ? {
            purchaseCostMinor: args.purchaseCostMinor,
            purchaseCurrency: args.purchaseCurrency?.trim().toUpperCase(),
          }
        : {}),
      ...(resolvedVendor.vendor ? { vendor: resolvedVendor.vendor } : {}),
      ...(resolvedVendor.vendorId ? { vendorId: resolvedVendor.vendorId } : {}),
      ...(costCenter ? { costCenter } : {}),
      ...(args.warrantyExpiresAt !== undefined
        ? { warrantyExpiresAt: args.warrantyExpiresAt, warrantySource: args.warrantySource ?? ("manual" as const) }
        : {}),
      ...(storedOwnership(args.ownership) ? { ownership: storedOwnership(args.ownership) } : {}),
      ...(args.notes?.trim() ? { notes: args.notes.trim() } : {}),
      ...(extra.length > 0 ? { extraFields: extra } : {}),
      ...(stockItem ? { stockItemId: stockItem._id } : {}),
    });
    for (const serial of serials) {
      await ctx.db.insert("assetSerials", {
        tenantId: access.company._id,
        assetId,
        ...serial,
        source: "itam",
        createdAt: now,
      });
    }
    let stockDeducted = false;
    if (stockItem && !options?.skipStockPull && location) {
      const onHand = await readOnHand(ctx, access.company._id, stockItem._id, location._id);
      if (onHand >= 1) {
        const moved = await applyStockMovement(ctx, {
          tenantId: access.company._id,
          actorUserId: access.user._id,
          stockItemId: stockItem._id,
          movementType: "issue",
          quantity: 1,
          fromLocationId: location._id,
          reason: `Created asset ${assetTag}`,
          scope: access.scope,
        });
        await ctx.db.patch(moved.movementId, { assetIds: [assetId] });
        stockDeducted = true;
      }
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.asset_created",
      entityTable: "assets",
      entityId: assetId,
      afterJson: JSON.stringify({
        assetTag,
        name,
        status: args.status,
        ownership: args.ownership ?? "owned",
        ...(stockItem ? { stockItemId: stockItem._id, stockDeducted } : {}),
      }),
      ...(access.via ? { metadataJson: JSON.stringify({ via: access.via }) } : {}),
    });
    await noteAssetsCreated(ctx, access.company._id);
    return { assetId, stockDeducted };
}

const updateArgs = {
    assetId: v.id("assets"),
    assetTag: v.string(),
    categoryId: v.id("categories"),
    name: v.string(),
    make: v.optional(v.string()),
    model: v.optional(v.string()),
    condition: assetCondition,
    status: assetStatus,
    locationId: v.optional(v.id("locations")),
    purchaseDate: v.optional(v.number()),
    purchaseCostMinor: v.optional(v.number()),
    purchaseCurrency: v.optional(v.string()),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.union(v.id("vendors"), v.null())),
    /** Omit to keep the asset's cost center; null or blank clears it (#70). */
    costCenter: v.optional(v.union(v.string(), v.null())),
    warrantyExpiresAt: v.optional(v.number()),
    /** Omit to keep the asset's ownership (older apps don't send it). */
    ownership: v.optional(assetOwnership),
    notes: v.optional(v.string()),
    serials: v.array(serialInput),
    customFields: v.array(customFieldValue),
    /** Omit to keep the asset's custom fields as they are. */
    extraFields: v.optional(v.array(extraField)),
  };
export type UpdateAssetArgs = Infer<ReturnType<typeof v.object<typeof updateArgs>>>;

export const update = mutation({
  args: updateArgs,
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    return await updateAssetAs(ctx, access, args);
  },
});

/**
 * Connects an existing asset to an inventory item (or disconnects it when
 * `stockItemId` is null). Supports fixing a standalone asset created by
 * mistake or bringing a bought-out leased item into inventory, with an
 * explicit choice to leave on-hand stock alone, add 1 unit (+1 receipt),
 * or pull 1 unit (-1 issue) at a chosen location.
 */
export const linkInventory = mutation({
  args: {
    assetId: v.id("assets"),
    stockItemId: v.union(v.id("stockItems"), v.null()),
    stockAction: v.optional(v.union(v.literal("none"), v.literal("add"), v.literal("pull"))),
    locationId: v.optional(v.id("locations")),
    markOwned: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    guardAsset(access, asset, "catalog.asset_inventory_linked");
    if (asset.isArchived) {
      throw itamError("BAD_REQUEST", "Archived assets cannot change inventory links.");
    }
    const stockAction = args.stockAction ?? "none";
    const now = Date.now();

    if (args.stockItemId === null) {
      if (stockAction !== "none") {
        throw itamError("BAD_REQUEST", "Choose an inventory item before changing stock counts.");
      }
      await ctx.db.patch(asset._id, {
        stockItemId: undefined,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: "catalog.asset_inventory_unlinked",
        entityTable: "assets",
        entityId: asset._id,
        beforeJson: JSON.stringify({ stockItemId: asset.stockItemId ?? null }),
        afterJson: JSON.stringify({ stockItemId: null }),
      });
      return { linked: false, stockChanged: "none" as const, markedOwned: false };
    }

    const stockItem = await requireCompanyDoc(
      await ctx.db.get(args.stockItemId),
      access.company._id,
      "Inventory item was not found.",
    );
    if (stockItem.isArchived) {
      throw itamError("BAD_REQUEST", "Archived inventory items cannot be linked to an asset.");
    }
    if (stockItem.categoryId) {
      const stockCategory = await ctx.db.get(stockItem.categoryId);
      if (stockCategory && stockCategory.tenantId === access.company._id && stockCategory.kind === "stock") {
        throw itamError(
          "BAD_REQUEST",
          "Quantity stock items cannot be linked to assets. Change the item's category to Assets and stock first.",
        );
      }
    }

    if (stockAction === "add") {
      await requirePermission(ctx, "inventory.write");
      const targetLocationId = args.locationId ?? asset.locationId;
      const location = await optionalLocation(ctx, access.company._id, targetLocationId);
      if (!location) {
        throw itamError("BAD_REQUEST", "Choose a location to add 1 unit to inventory.");
      }
      if (!access.scope.all) {
        assertInScope(access.scope, location._id, denialFor(access, "catalog.asset_inventory_linked"), SCOPE_LOCATION_MESSAGE);
      }
      const moved = await applyStockMovement(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        stockItemId: stockItem._id,
        movementType: "receipt",
        quantity: 1,
        toLocationId: location._id,
        reason: `Added from asset ${asset.assetTag}`,
        scope: access.scope,
      });
      await ctx.db.patch(moved.movementId, { assetIds: [asset._id] });
    } else if (stockAction === "pull") {
      const targetLocationId = args.locationId ?? asset.locationId;
      const location = await optionalLocation(ctx, access.company._id, targetLocationId);
      if (!location) {
        throw itamError("BAD_REQUEST", "Choose a location with stock on hand to pull 1 unit.");
      }
      if (!access.scope.all) {
        assertInScope(access.scope, location._id, denialFor(access, "catalog.asset_inventory_linked"), SCOPE_LOCATION_MESSAGE);
      }
      const onHand = await readOnHand(ctx, access.company._id, stockItem._id, location._id);
      if (onHand < 1) {
        throw itamError("BAD_REQUEST", "No stock on hand at that location to pull.");
      }
      const moved = await applyStockMovement(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        stockItemId: stockItem._id,
        movementType: "issue",
        quantity: 1,
        fromLocationId: location._id,
        reason: `Pulled for asset ${asset.assetTag}`,
        scope: access.scope,
      });
      await ctx.db.patch(moved.movementId, { assetIds: [asset._id] });
    }

    const markedOwned = args.markOwned === true && !isOwnedAsset(asset.ownership);
    await ctx.db.patch(asset._id, {
      stockItemId: stockItem._id,
      ...(markedOwned ? { ownership: undefined } : {}),
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.asset_inventory_linked",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ stockItemId: asset.stockItemId ?? null, ownership: asset.ownership ?? "owned" }),
      afterJson: JSON.stringify({
        stockItemId: stockItem._id,
        sku: stockItem.sku,
        stockAction,
        ownership: markedOwned ? "owned" : (asset.ownership ?? "owned"),
      }),
    });
    return { linked: true, stockChanged: stockAction, markedOwned };
  },
});

/** Shared by the `update` mutation and the public API (where `access.user` is the admin who issued the key). */
export async function updateAssetAs(ctx: MutationCtx, access: AssetActor, args: UpdateAssetArgs) {
    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    guardAsset(access, asset, "catalog.asset_updated");
    if (asset.isArchived) {
      throw itamError("BAD_REQUEST", "Restore the asset before editing it.");
    }
    // Someone holds it: details and condition stay editable, but status and
    // location follow custody (return to stock, transfer).
    const held =
      asset.status === "assigned" ||
      Boolean(asset.assigneeId) ||
      Boolean(asset.assigneePersonId) ||
      Boolean(asset.assigneeLocationId);
    if (held) {
      if (args.status !== asset.status) {
        throw itamError("BAD_REQUEST", "Return the asset before changing its status.");
      }
    } else {
      assertEditableStatus(args.status);
      if (asset.scheduledCheckoutId && (args.status === "retired" || args.status === "lost")) {
        throw itamError("BAD_REQUEST", "Cancel the scheduled checkout before marking this asset retired or lost.");
      }
    }
    const assetTag = requireTag(args.assetTag);
    const category = await requireAssetCategory(ctx, access.company._id, args.categoryId);
    const location = await optionalLocation(ctx, access.company._id, args.locationId);
    if (held && location?._id !== asset.locationId) {
      throw itamError("BAD_REQUEST", "Move an assigned asset with a transfer.");
    }
    if (location?._id !== asset.locationId) {
      // Clearing the location counts too: an unlocated asset is outside every scope.
      assertInScope(access.scope, location?._id, denialFor(access, "catalog.asset_updated"), SCOPE_LOCATION_MESSAGE);
    }
    const moneyError = validateMoney(args.purchaseCostMinor, args.purchaseCurrency);
    if (moneyError) {
      throw itamError("BAD_REQUEST", moneyError);
    }
    const costCenter =
      args.costCenter === undefined ? asset.costCenter : (optionalCostCenter(args.costCenter ?? undefined) ?? undefined);
    if (assetTag !== asset.assetTag) {
      // Same rules as updateTag: conflict check, alias for the old tag,
      // `asset.tag_changed` audit.
      await changeAssetTag(ctx, { asset, nextTag: assetTag, actorUserId: access.user._id, now: Date.now() });
    }
    const serials = normalizeSerialInputs(args.serials);
    const tenets = await loadTenets(ctx, access.company._id);
    if (!tenets.catalog.serialOptional && serials.length === 0) {
      throw itamError("BAD_REQUEST", "A serial number is required for this company.");
    }
    const fields = await loadFields(ctx, category);
    const custom = validateCustomFields(fields, args.customFields);
    if (!custom.ok) {
      throw itamError("BAD_REQUEST", custom.error);
    }
    const name = requireName(args.name);
    const ownership = args.ownership === undefined ? asset.ownership : storedOwnership(args.ownership);
    const extra = args.extraFields === undefined ? (asset.extraFields ?? []) : requireExtraFields(args.extraFields);
    const resolvedVendor = await resolveVendorRef(ctx, access.company._id, {
      vendorId: args.vendorId === null ? undefined : args.vendorId,
      vendor: args.vendor,
    });
    const now = Date.now();
    await ctx.db.patch(asset._id, {
      assetTag,
      categoryId: category._id,
      name,
      condition: args.condition,
      status: args.status,
      customFields: custom.values,
      extraFields: extra.length > 0 ? extra : undefined,
      searchText: assetSearchText(
        {
          assetTag,
          name,
          make: args.make,
          model: args.model,
          vendor: resolvedVendor.vendor,
          purchaseCostMinor: args.purchaseCostMinor,
          purchaseCurrency: args.purchaseCurrency,
          customFields: custom.values,
          extraFields: extra,
          notes: args.notes,
        },
        serials.map((serial) => serial.serialRaw),
      ),
      make: args.make?.trim() || undefined,
      model: args.model?.trim() || undefined,
      locationId: location?._id,
      purchaseDate: args.purchaseDate,
      purchaseCostMinor: args.purchaseCostMinor,
      purchaseCurrency: args.purchaseCurrency?.trim().toUpperCase(),
      vendor: resolvedVendor.vendor,
      vendorId: resolvedVendor.vendorId,
      costCenter,
      warrantyExpiresAt: args.warrantyExpiresAt,
      ...(args.warrantyExpiresAt !== asset.warrantyExpiresAt
        ? {
            warrantySource: args.warrantyExpiresAt !== undefined ? ("manual" as const) : undefined,
            warrantyCoverage: undefined,
            warrantyCheckError: undefined,
          }
        : {}),
      ownership,
      notes: args.notes?.trim() || undefined,
      updatedAt: now,
    });
    if (await serialsChanged(ctx, asset, serials)) {
      // Unchanged serials keep their source (Intune, Datto), so only rewrite on a real edit.
      await replaceSerials(ctx, asset, serials, now);
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.asset_updated",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({
        assetTag: asset.assetTag,
        name: asset.name,
        status: asset.status,
        condition: asset.condition,
        ownership: asset.ownership ?? "owned",
      }),
      afterJson: JSON.stringify({
        assetTag,
        name,
        status: args.status,
        condition: args.condition,
        ownership: ownership ?? "owned",
      }),
      ...(access.via ? { metadataJson: JSON.stringify({ via: access.via }) } : {}),
    });
    if (asset.status !== args.status) {
      const hasAutoRule = await ctx.db
        .query("automationRules")
        .withIndex("by_company_trigger_enabled", (q) =>
          q.eq("tenantId", access.company._id).eq("trigger", "asset.status_changed").eq("enabled", true),
        )
        .first();
      if (hasAutoRule) {
        await ctx.scheduler.runAfter(0, internal.automation.evaluateTrigger, {
          tenantId: access.company._id,
          trigger: "asset.status_changed",
          label: `${assetTag} ${name} (${asset.status} -> ${args.status})`,
          payloadJson: JSON.stringify({
            assetTag,
            name,
            status: args.status,
            previousStatus: asset.status,
            category: category.name,
            location: location?.name ?? "",
            costCenter: costCenter ?? "",
            ownership: ownership ?? "owned",
          }),
          assetId: asset._id,
          actorUserId: access.user._id,
        });
      }
    }
    return { assetId: asset._id };
}

/** Owned is stored as unset, so there is one way to say it. */
function storedOwnership(ownership: AssetOwnership | undefined) {
  return ownership && ownership !== "owned" ? ownership : undefined;
}

const BACKFILL_BATCH = 100;

/**
 * Rebuilds `searchText` for every asset (all companies), a batch at a time,
 * so assets saved before search covered vendor, cost, category and custom
 * fields, and notes become findable by them. Safe to run again. Run once
 * after deploying: `npx convex run assets:backfillSearchText` (add `--prod`).
 */
export const backfillSearchText = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("assets")
      .paginate({ cursor: args.cursor ?? null, numItems: BACKFILL_BATCH });
    let updated = 0;
    for (const asset of page.page) {
      const serials = await ctx.db
        .query("assetSerials")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(12);
      const searchText = assetSearchText(
        asset,
        serials.filter((serial) => serial.tenantId === asset.tenantId).map((serial) => serial.serialRaw),
      );
      if (searchText !== asset.searchText) {
        // updatedAt is left alone: nothing a person sees changed.
        await ctx.db.patch(asset._id, { searchText });
        updated += 1;
      }
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.assets.backfillSearchText, { cursor: page.continueCursor });
    }
    return { scanned: page.page.length, updated, done: page.isDone };
  },
});

/**
 * Change only the asset tag (the QR payload). Needs `assets.write`. Allowed
 * while the asset is assigned (relabeling a device in someone's hands is
 * normal), not while it is archived. The old tag is kept as an alias so
 * labels already printed still scan. Audit: `asset.tag_changed`.
 */
export const updateTag = mutation({
  args: { assetId: v.id("assets"), assetTag: v.string() },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    guardAsset(access, asset, "catalog.asset_tag_changed");
    if (asset.isArchived) {
      throw itamError("BAD_REQUEST", "Restore the asset before changing its tag.");
    }
    const assetTag = requireNewAssetTag(args.assetTag);
    const changed = await changeAssetTag(ctx, {
      asset,
      nextTag: assetTag,
      actorUserId: access.user._id,
      now: Date.now(),
    });
    return { assetId: asset._id, assetTag, changed, previousTag: changed ? asset.assetTag : null };
  },
});

export const archive = mutation({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.archive");
    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    guardAsset(access, asset, "catalog.asset_archived");
    if (asset.assigneeId || asset.status === "assigned") {
      throw itamError("BAD_REQUEST", "Return the asset before archiving it.");
    }
    if (asset.scheduledCheckoutId) {
      throw itamError("BAD_REQUEST", "Cancel the scheduled checkout before archiving this asset.");
    }
    const now = Date.now();
    await ctx.db.patch(asset._id, { isArchived: true, archivedAt: now, updatedAt: now });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.asset_archived",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ assetTag: asset.assetTag, isArchived: false }),
      afterJson: JSON.stringify({ assetTag: asset.assetTag, isArchived: true }),
    });
    return { assetId: asset._id };
  },
});

/**
 * Permanent delete. Gated by `assets.archive` (Admin, Manager) and by the
 * platform tenet `catalog.softArchiveOnly` (on by default). Rows that only
 * exist for the asset are removed; a linked Intune or Datto device goes back
 * to Discovery for review. The audit row `asset.deleted` survives.
 */
export const purge = mutation({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.archive");
    const tenets = await loadTenets(ctx, access.company._id);
    if (tenets.catalog.softArchiveOnly) {
      throw itamError(
        "BAD_REQUEST",
        "Soft archive is the only removal. Hard delete is disabled by the Soft archive only setting.",
      );
    }
    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    guardAsset(access, asset, "catalog.asset_purged");
    if (asset.assigneeId || asset.status === "assigned") {
      throw itamError("BAD_REQUEST", "Return the asset before deleting it.");
    }
    if (asset.scheduledCheckoutId) {
      throw itamError("BAD_REQUEST", "Cancel the scheduled checkout before deleting this asset.");
    }
    const now = Date.now();
    let result: Awaited<ReturnType<typeof deleteAssetCascade>>;
    try {
      result = await deleteAssetCascade(ctx, asset, now);
    } catch (error) {
      if (isTooMuchHistory(error)) {
        throw itamError("BAD_REQUEST", "This asset has too much history to delete at once. Archive it instead.");
      }
      throw error;
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "asset.deleted",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({
        assetTag: asset.assetTag,
        name: asset.name,
        status: asset.status,
        isArchived: asset.isArchived,
      }),
      metadataJson: JSON.stringify({
        deletedBy: { userId: access.user._id, name: access.user.displayName },
        removed: result.counts,
        discoveryReturned: result.released,
      }),
    });
    for (const released of result.released) {
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: "discovery.returned_after_delete",
        entityTable: "discoveryCandidates",
        entityId: released.candidateId,
        afterJson: JSON.stringify({ status: released.status, requiresReview: true, absent: released.absent }),
        metadataJson: JSON.stringify({ deletedAssetId: asset._id, assetTag: asset.assetTag }),
      });
    }
    return {
      assetId: asset._id,
      assetTag: asset.assetTag,
      discoveryReturned: result.released.length,
      discoveryReturnedAbsent: result.released.filter((row) => row.absent).length,
    };
  },
});

export const restore = mutation({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.archive");
    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    guardAsset(access, asset, "catalog.asset_restored");
    await ctx.db.patch(asset._id, {
      isArchived: false,
      archivedAt: undefined,
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.asset_restored",
      entityTable: "assets",
      entityId: asset._id,
    });
    return { assetId: asset._id };
  },
});

const transferArgs = {
  assetId: v.id("assets"),
  toLocationId: v.id("locations"),
  expectedFromLocationId: v.optional(v.id("locations")),
  actualFromLocationId: v.optional(v.id("locations")),
  note: v.optional(v.string()),
  idempotencyKey: v.optional(v.string()),
};
type TransferArgs = Infer<ReturnType<typeof v.object<typeof transferArgs>>>;

export const transferLocation = mutation({
  args: transferArgs,
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    return await transferAssetAs(ctx, access, args);
  },
});

/** Most assets one `moveToLocation` call moves. */
export const MOVE_TO_LOCATION_MAX = 100;

/**
 * Puts several assets at one location (#118), each as a normal transfer
 * (history row, audit). Assets already there are skipped. All or nothing:
 * one asset that cannot move (archived, outside the caller's scope) stops
 * the whole call.
 */
export const moveToLocation = mutation({
  args: {
    assetIds: v.array(v.id("assets")),
    toLocationId: v.id("locations"),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const assetIds = [...new Set(args.assetIds)];
    if (assetIds.length === 0) {
      throw itamError("BAD_REQUEST", "Choose at least one asset.");
    }
    if (assetIds.length > MOVE_TO_LOCATION_MAX) {
      throw itamError("BAD_REQUEST", `Move at most ${MOVE_TO_LOCATION_MAX} assets at a time.`);
    }
    let moved = 0;
    let alreadyThere = 0;
    for (const assetId of assetIds) {
      const asset = await requireCompanyDoc(await ctx.db.get(assetId), access.company._id, "Asset was not found.");
      if (asset.locationId === args.toLocationId) {
        guardAsset(access, asset, "catalog.asset_transferred");
        alreadyThere += 1;
        continue;
      }
      await transferAssetAs(ctx, access, { assetId, toLocationId: args.toLocationId, note: args.note });
      moved += 1;
    }
    return { moved, alreadyThere };
  },
});

/**
 * Bulk-update fields across up to 100 assets at once (status, condition,
 * location, cost center, vendor, or category). Enforces caller location scope
 * on every asset and skips held/scheduled assets when a status change would
 * conflict with active custody.
 */
export const bulkUpdate = mutation({
  args: {
    assetIds: v.array(v.id("assets")),
    status: v.optional(assetStatus),
    condition: v.optional(assetCondition),
    locationId: v.optional(v.id("locations")),
    categoryId: v.optional(v.id("categories")),
    vendorId: v.optional(v.union(v.id("vendors"), v.null())),
    vendor: v.optional(v.string()),
    costCenter: v.optional(v.union(v.string(), v.null())),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const assetIds = [...new Set(args.assetIds)];
    if (assetIds.length === 0) throw itamError("BAD_REQUEST", "Choose at least one asset.");
    if (assetIds.length > BULK_ASSETS_MAX) {
      throw itamError("BAD_REQUEST", `Update at most ${BULK_ASSETS_MAX} assets at a time.`);
    }
    if (args.status === "assigned") {
      throw itamError("BAD_REQUEST", "Assign assets through Checkout so custody is recorded.");
    }
    const hasFieldChange =
      args.status !== undefined ||
      args.condition !== undefined ||
      args.locationId !== undefined ||
      args.categoryId !== undefined ||
      args.vendorId !== undefined ||
      args.vendor !== undefined ||
      args.costCenter !== undefined;
    if (!hasFieldChange) {
      throw itamError("BAD_REQUEST", "Choose at least one field to update.");
    }

    if (args.locationId) {
      const loc = await requireCompanyDoc(await ctx.db.get(args.locationId), tenantId, "Location was not found.");
      if (loc.isArchived) throw itamError("BAD_REQUEST", "That location is archived.");
      assertInScope(access.scope, loc._id, denialFor(access, "catalog.asset_bulk_updated"), SCOPE_LOCATION_MESSAGE);
    }

    let nextCategory: Doc<"categories"> | null = null;
    if (args.categoryId) {
      const cat = await requireCompanyDoc(await ctx.db.get(args.categoryId), tenantId, "Category was not found.");
      if (cat.isArchived || cat.kind === "stock") {
        throw itamError("BAD_REQUEST", "Choose an active asset category.");
      }
      nextCategory = cat;
    }

    let resolvedVendor: { vendorId: Id<"vendors"> | undefined; vendor: string | undefined } | null = null;
    if (args.vendorId !== undefined || args.vendor !== undefined) {
      resolvedVendor =
        args.vendorId === null && !args.vendor?.trim()
          ? { vendorId: undefined, vendor: undefined }
          : await resolveVendorRef(ctx, tenantId, {
              ...(args.vendorId ? { vendorId: args.vendorId } : {}),
              ...(args.vendor !== undefined ? { vendor: args.vendor } : {}),
            });
    }

    let nextCostCenter: string | undefined | null = undefined;
    if (args.costCenter !== undefined) {
      if (args.costCenter === null || !args.costCenter.trim()) {
        nextCostCenter = null;
      } else {
        const cleaned = normalizeCostCenter(args.costCenter);
        if (!cleaned) throw itamError("BAD_REQUEST", `Cost center must be ${COST_CENTER_MAX} characters or fewer.`);
        nextCostCenter = cleaned;
      }
    }

    const now = Date.now();
    let updated = 0;
    const skipped: Array<{ assetTag: string; reason: string }> = [];

    for (const assetId of assetIds) {
      const asset = await requireCompanyDoc(await ctx.db.get(assetId), tenantId, "Asset was not found.");
      guardAsset(access, asset, "catalog.asset_bulk_updated");
      if (asset.isArchived) {
        skipped.push({ assetTag: asset.assetTag, reason: "Archived" });
        continue;
      }
      const held =
        asset.status === "assigned" ||
        Boolean(asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId);
      if (args.status !== undefined && held) {
        skipped.push({ assetTag: asset.assetTag, reason: "Currently assigned (return first)" });
        continue;
      }
      if (args.status !== undefined && asset.scheduledCheckoutId && args.status !== "in_stock") {
        skipped.push({ assetTag: asset.assetTag, reason: "Held by scheduled checkout" });
        continue;
      }

      if (args.locationId && asset.locationId !== args.locationId) {
        await transferAssetAs(ctx, access, {
          assetId: asset._id,
          toLocationId: args.locationId,
          note: args.note,
        });
      }

      const patch: Partial<Doc<"assets">> = {};
      if (args.status !== undefined && asset.status !== args.status) patch.status = args.status;
      if (args.condition !== undefined && asset.condition !== args.condition) patch.condition = args.condition;
      if (nextCategory && asset.categoryId !== nextCategory._id) patch.categoryId = nextCategory._id;
      if (resolvedVendor) {
        patch.vendorId = resolvedVendor.vendorId;
        patch.vendor = resolvedVendor.vendor;
      }
      if (nextCostCenter !== undefined) {
        patch.costCenter = nextCostCenter ?? undefined;
      }

      if (Object.keys(patch).length > 0) {
        const fresh = (await ctx.db.get(asset._id))!;
        const serials = await ctx.db
          .query("assetSerials")
          .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
          .take(20);
        const searchText = assetSearchText(
          {
            assetTag: fresh.assetTag,
            name: fresh.name,
            make: fresh.make,
            model: fresh.model,
            vendor: patch.vendor !== undefined ? patch.vendor : fresh.vendor,
            purchaseCostMinor: fresh.purchaseCostMinor,
            purchaseCurrency: fresh.purchaseCurrency,
            customFields: fresh.customFields,
            extraFields: fresh.extraFields,
            notes: fresh.notes,
          },
          serials.map((s) => s.serialRaw),
        );
        await ctx.db.patch(asset._id, { ...patch, searchText, updatedAt: now });
      }
      updated += 1;
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "catalog.assets_bulk_updated",
      entityTable: "assets",
      entityId: assetIds[0]!,
      afterJson: JSON.stringify({
        requested: assetIds.length,
        updated,
        skippedCount: skipped.length,
        fields: {
          ...(args.status ? { status: args.status } : {}),
          ...(args.condition ? { condition: args.condition } : {}),
          ...(args.locationId ? { locationId: args.locationId } : {}),
          ...(args.categoryId ? { categoryId: args.categoryId } : {}),
          ...(resolvedVendor ? { vendor: resolvedVendor.vendor ?? null } : {}),
          ...(nextCostCenter !== undefined ? { costCenter: nextCostCenter } : {}),
        },
      }),
    });

    return { updated, skipped };
  },
});

/** Bulk-archive up to 100 unheld, non-scheduled-checkout assets. */
export const bulkArchive = mutation({
  args: { assetIds: v.array(v.id("assets")) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.archive");
    const tenantId = access.company._id;
    const assetIds = [...new Set(args.assetIds)];
    if (assetIds.length === 0) throw itamError("BAD_REQUEST", "Choose at least one asset.");
    if (assetIds.length > BULK_ASSETS_MAX) {
      throw itamError("BAD_REQUEST", `Archive at most ${BULK_ASSETS_MAX} assets at a time.`);
    }
    const now = Date.now();
    let archived = 0;
    const skipped: Array<{ assetTag: string; reason: string }> = [];

    for (const assetId of assetIds) {
      const asset = await requireCompanyDoc(await ctx.db.get(assetId), tenantId, "Asset was not found.");
      guardAsset(access, asset, "catalog.asset_archived");
      if (asset.isArchived) {
        skipped.push({ assetTag: asset.assetTag, reason: "Already archived" });
        continue;
      }
      if (asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId || asset.status === "assigned") {
        skipped.push({ assetTag: asset.assetTag, reason: "Currently assigned" });
        continue;
      }
      if (asset.scheduledCheckoutId) {
        skipped.push({ assetTag: asset.assetTag, reason: "Held by scheduled checkout" });
        continue;
      }
      await ctx.db.patch(asset._id, { isArchived: true, archivedAt: now, updatedAt: now });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "catalog.asset_archived",
        entityTable: "assets",
        entityId: asset._id,
        beforeJson: JSON.stringify({ assetTag: asset.assetTag, isArchived: false }),
        afterJson: JSON.stringify({ assetTag: asset.assetTag, isArchived: true, bulk: true }),
      });
      archived += 1;
    }

    return { archived, skipped };
  },
});

async function transferAssetAs(ctx: MutationCtx, access: AssetActor, args: TransferArgs) {
    const key = cleanTransferKey(args.idempotencyKey);
    if (key) {
      const existing = await ctx.db
        .query("assetTransfers")
        .withIndex("by_company_and_idempotency", (q) =>
          q.eq("tenantId", access.company._id).eq("idempotencyKey", key),
        )
        .unique();
      if (existing) {
        if (existing.assetId !== args.assetId || existing.toLocationId !== args.toLocationId) {
          throw itamError("BAD_REQUEST", "That idempotency key was already used for another transfer.");
        }
        const discrepancy = await findDiscrepancyByKey(ctx, access.company._id, key);
        return {
          transferId: existing._id,
          discrepancyId: discrepancy?._id ?? null,
          replayed: true as const,
          moved: true as const,
        };
      }
      const discrepancyOnly = await findDiscrepancyByKey(ctx, access.company._id, key);
      if (discrepancyOnly) {
        if (discrepancyOnly.assetId !== args.assetId || discrepancyOnly.source !== "asset_transfer") {
          throw itamError("BAD_REQUEST", "That idempotency key was already used for another transfer.");
        }
        return {
          transferId: null,
          discrepancyId: discrepancyOnly._id,
          replayed: true as const,
          moved: false as const,
        };
      }
    }

    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    guardAsset(access, asset, "catalog.asset_transferred");
    if (asset.isArchived) {
      throw itamError("BAD_REQUEST", "Archived assets are not moved.");
    }
    const location = await requireCompanyDoc(
      await ctx.db.get(args.toLocationId),
      access.company._id,
      "Location was not found.",
    );
    if (location.isArchived) {
      throw itamError("BAD_REQUEST", "That location is archived.");
    }
    assertInScope(access.scope, location._id, denialFor(access, "catalog.asset_transferred"), SCOPE_LOCATION_MESSAGE);
    const expectedFrom = args.expectedFromLocationId
      ? await requireActiveLocation(ctx, access.company._id, args.expectedFromLocationId)
      : null;
    const actualFrom = args.actualFromLocationId
      ? await requireActiveLocation(ctx, access.company._id, args.actualFromLocationId)
      : null;
    const systemFrom = asset.locationId ?? null;
    const fromLocation = systemFrom ? await ctx.db.get(systemFrom) : null;
    const discrepancy =
      (expectedFrom !== null && expectedFrom._id !== systemFrom) ||
      (actualFrom !== null && actualFrom._id !== systemFrom);
    const moving = location._id !== systemFrom;
    if (!moving && !discrepancy) {
      throw itamError("BAD_REQUEST", "The asset is already at that location.");
    }

    const expected = {
      locationId: expectedFrom?._id ?? systemFrom,
      path: expectedFrom?.path ?? fromLocation?.path ?? null,
    };
    const actual = {
      locationId: actualFrom?._id ?? systemFrom,
      path: actualFrom?.path ?? fromLocation?.path ?? null,
      toLocationId: location._id,
      toPath: location.path,
      assigneeId: asset.assigneeId ?? null,
    };
    const note = args.note?.trim().slice(0, 200);

    if (!moving) {
      const discrepancyId = await recordDiscrepancy(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        source: "asset_transfer",
        assetId: asset._id,
        locationId: location._id,
        ...(key ? { idempotencyKey: key } : {}),
        ...(note ? { note } : {}),
        expected,
        actual: { ...actual, moved: false },
      });
      return { transferId: null, discrepancyId, replayed: false as const, moved: false as const };
    }

    const now = Date.now();
    const transferId = await ctx.db.insert("assetTransfers", {
      tenantId: access.company._id,
      assetId: asset._id,
      toLocationId: location._id,
      actorUserId: access.user._id,
      discrepancy,
      createdAt: now,
      ...(systemFrom ? { fromLocationId: systemFrom } : {}),
      ...(expectedFrom ? { expectedFromLocationId: expectedFrom._id } : {}),
      ...(actualFrom ? { actualFromLocationId: actualFrom._id } : {}),
      ...(asset.assigneeId ? { assigneeId: asset.assigneeId } : {}),
      ...(note ? { note } : {}),
      ...(key ? { idempotencyKey: key } : {}),
    });
    await ctx.db.patch(asset._id, {
      locationId: location._id,
      updatedAt: now,
      // An asset assigned to a place is held by wherever it is moved to.
      ...(asset.assigneeLocationId ? { assigneeLocationId: location._id } : {}),
    });
    if (asset.assigneeLocationId) {
      const held = await ctx.db
        .query("custodyAssignments")
        .withIndex("by_company_asset_status", (q) =>
          q.eq("tenantId", access.company._id).eq("assetId", asset._id).eq("status", "active"),
        )
        .take(1);
      if (held[0]?.assigneeLocationId) {
        await ctx.db.patch(held[0]._id, { assigneeLocationId: location._id, locationId: location._id });
      }
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.asset_transferred",
      entityTable: "assetTransfers",
      entityId: transferId,
      beforeJson: JSON.stringify({
        locationId: systemFrom,
        assigneeId: asset.assigneeId ?? null,
        fromPath: fromLocation?.path ?? null,
      }),
      afterJson: JSON.stringify({
        locationId: location._id,
        toPath: location.path,
        assetId: asset._id,
        assigneeId: asset.assigneeId ?? null,
        discrepancy,
      }),
    });
    const discrepancyId = discrepancy
      ? await recordDiscrepancy(ctx, {
          tenantId: access.company._id,
          actorUserId: access.user._id,
          source: "asset_transfer",
          assetId: asset._id,
          assetTransferId: transferId,
          locationId: location._id,
          ...(key ? { idempotencyKey: key } : {}),
          ...(note ? { note } : {}),
          expected,
          actual: { ...actual, moved: true },
        })
      : null;
    return { transferId, discrepancyId, replayed: false as const, moved: true as const };
}

const SCOPE_LOCATION_MESSAGE = "Choose a location you can work in.";

/** Location scope (#66): writes to an asset outside the caller's locations are refused. */
function guardAsset(
  access: { user: Doc<"users">; scope: LocationScope },
  asset: Doc<"assets">,
  action: string,
) {
  assertInScope(
    access.scope,
    asset.locationId,
    denialFor(access, action),
    "That asset is in a location outside the ones you can work in.",
  );
}

export async function toListItem(ctx: QueryCtx | MutationCtx, asset: Doc<"assets">) {
  const category = await ctx.db.get(asset.categoryId);
  const location = asset.locationId ? await ctx.db.get(asset.locationId) : null;
  const assignee = await holderLabel(
    ctx,
    asset.tenantId,
    asset.assigneeId,
    asset.assigneePersonId,
    asset.assigneeLocationId,
  );
  const primarySerialRow = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .first();
  return {
    id: asset._id,
    assetTag: asset.assetTag,
    make: asset.make ?? null,
    model: asset.model ?? null,
    primarySerial: primarySerialRow?.serialRaw ?? null,
    vendor: asset.vendor ?? null,
    vendorId: asset.vendorId ?? null,
    warrantyExpiresAt: asset.warrantyExpiresAt ?? null,
    lastAuditedAt: asset.lastAuditedAt ?? null,
    assigneeName: assignee?.name ?? null,
    /** "directory" when the holder has no Nidus login (#65); "location" when assigned to a place. */
    assigneeKind: assignee?.kind ?? null,
    name: asset.name,
    status: asset.status,
    statusLabel: ASSET_STATUS_LABELS[asset.status],
    condition: asset.condition,
    conditionLabel: ASSET_CONDITION_LABELS[asset.condition],
    /** Owned, leased, rented or vendor-managed. Only owned assets have a book value. */
    ownership: asset.ownership ?? "owned",
    ownershipLabel: ASSET_OWNERSHIP_LABELS[asset.ownership ?? "owned"],
    categoryName: category && category.tenantId === asset.tenantId ? category.name : "Uncategorized",
    locationName: location && location.tenantId === asset.tenantId ? location.name : null,
    locationId: asset.locationId ?? null,
    assigneeId: asset.assigneeId ?? null,
    assigneePersonId: asset.assigneePersonId ?? null,
    assigneeLocationId: asset.assigneeLocationId ?? null,
    scheduledCheckout: await scheduledSummaryForAsset(ctx, asset),
    isArchived: asset.isArchived,
  };
}

async function detail(ctx: QueryCtx | MutationCtx, asset: Doc<"assets">) {
  const serials = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(10);
  const audits = await ctx.db
    .query("auditEvents")
    .withIndex("by_company_and_entity", (q) =>
      q.eq("tenantId", asset.tenantId).eq("entityTable", "assets").eq("entityId", asset._id),
    )
    .order("desc")
    .take(15);
  const preview = await resolveAssetPreview(ctx, asset);
  const tenets = await loadTenets(ctx, asset.tenantId);
  const sourceLinks = await ctx.db
    .query("assetSourceRecords")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(10);
  const stockItem = asset.stockItemId ? await ctx.db.get(asset.stockItemId) : null;
  const linkedStockItem =
    stockItem && stockItem.tenantId === asset.tenantId
      ? { id: stockItem._id, sku: stockItem.sku, name: stockItem.name }
      : null;
  return {
    ...(await toListItem(ctx, asset)),
    stockItem: linkedStockItem,
    /** False while the platform tenet "Soft archive only" is on. */
    hardDeleteEnabled: !tenets.catalog.softArchiveOnly,
    discoverySources: [
      ...new Set(sourceLinks.filter((row) => row.tenantId === asset.tenantId).map((row) => row.source)),
    ],
    categoryId: asset.categoryId,
    locationId: asset.locationId ?? null,
    make: asset.make ?? null,
    model: asset.model ?? null,
    notes: asset.notes ?? null,
    purchaseDate: asset.purchaseDate ?? null,
    purchaseCostMinor: asset.purchaseCostMinor ?? null,
    purchaseCurrency: asset.purchaseCurrency ?? null,
    vendor: asset.vendor ?? null,
    vendorId: asset.vendorId ?? null,
    /** The asset's own cost center (#70); null follows the holder. */
    costCenter: asset.costCenter ?? null,
    /** The cost center budgets charge: the asset's own, else its holder's directory cost center. */
    chargedCostCenter: await (await costCenterResolver(ctx, asset.tenantId))(asset),
    ...(await depreciation(ctx, asset)),
    warrantyExpiresAt: asset.warrantyExpiresAt ?? null,
    warrantyCoverage: asset.warrantyCoverage ?? null,
    warrantySource: asset.warrantySource ?? null,
    warrantyCheckedAt: asset.warrantyCheckedAt ?? null,
    warrantyCheckError: asset.warrantyCheckError ?? null,
    customFields: asset.customFields,
    extraFields: asset.extraFields ?? [],
    sourceAbsentSince: asset.sourceAbsentSince ?? null,
    previewPhotoUrl: preview ? await storedFileUrl(ctx, preview) : null,
    serials: serials
      .filter((serial) => serial.tenantId === asset.tenantId)
      .map((serial) => ({
        serialRaw: serial.serialRaw,
        isPrimary: serial.isPrimary,
      })),
    /** Tags this asset used before; their labels still scan to it. */
    previousTags: await listAssetTagAliases(ctx, asset._id),
    history: audits.map((event) => ({
      action: event.action,
      createdAt: event.createdAt,
    })),
  };
}

async function requireActiveLocation(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  locationId: Id<"locations">,
) {
  const location = await requireCompanyDoc(await ctx.db.get(locationId), tenantId, "Location was not found.");
  if (location.isArchived) {
    throw itamError("BAD_REQUEST", "That location is archived.");
  }
  return location;
}

function cleanTransferKey(raw: string | undefined) {
  const key = raw?.trim() ?? "";
  if (!key) {
    return null;
  }
  if (key.length > 80) {
    throw itamError("BAD_REQUEST", "Idempotency key must be 80 characters or fewer.");
  }
  return key;
}

function requireTag(raw: string) {
  const tag = canonicalAssetTag(raw);
  if (!tag) {
    throw itamError("BAD_REQUEST", "Asset tags use letters, numbers, and . _ / -.");
  }
  return tag;
}

function requireExtraFields(rows: ExtraField[]) {
  const cleaned = cleanExtraFields(rows);
  if (!cleaned.ok) {
    throw itamError("BAD_REQUEST", cleaned.error);
  }
  return cleaned.values;
}

async function serialsChanged(
  ctx: MutationCtx,
  asset: Doc<"assets">,
  next: Array<{ serialRaw: string; serialNormalized: string; isPrimary: boolean }>,
) {
  const existing = (
    await ctx.db
      .query("assetSerials")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(12)
  ).filter((serial) => serial.tenantId === asset.tenantId);
  const key = (rows: Array<{ serialRaw: string; isPrimary: boolean }>) =>
    rows
      .map((row) => `${row.isPrimary ? "1" : "0"}:${row.serialRaw}`)
      .sort()
      .join("\n");
  return key(existing) !== key(next);
}

/** Book value today with the asset's depreciation life, method, and salvage floor (#70 + Wave 3D). */
async function depreciation(ctx: QueryCtx | MutationCtx, asset: Doc<"assets">) {
  const policyOf = await depreciationPolicyLookup(ctx, asset.tenantId);
  const policy = policyOf(asset);
  // Leased, rented and vendor-managed gear is not the company's to depreciate.
  const book =
    isOwnedAsset(asset.ownership) &&
    asset.purchaseCostMinor !== undefined &&
    asset.purchaseDate !== undefined &&
    asset.purchaseCurrency
      ? computeBookValueMinor(asset.purchaseCostMinor, asset.purchaseDate, Date.now(), policy.months, {
          method: policy.method,
          salvagePct: policy.salvagePct,
        })
      : null;
  return {
    depreciationMonths: policy.months,
    depreciationMethod: policy.method,
    salvageValuePct: policy.salvagePct,
    bookValueMinor: book,
  };
}

function optionalCostCenter(raw: string | undefined) {
  if (!raw?.trim()) {
    return undefined;
  }
  const costCenter = normalizeCostCenter(raw);
  if (!costCenter) {
    throw itamError("BAD_REQUEST", `Cost center must be ${COST_CENTER_MAX} characters or fewer.`);
  }
  return costCenter;
}

function requireName(name: string) {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 120) {
    throw itamError("BAD_REQUEST", "Asset name must be 1–120 characters.");
  }
  return trimmed;
}

function assertEditableStatus(status: AssetStatus) {
  if (!(EDITABLE_STATUSES as readonly string[]).includes(status)) {
    throw itamError("BAD_REQUEST", "Assigned status is set only by a custody handoff.");
  }
}

async function requireAssetCategory(ctx: MutationCtx, tenantId: Id<"tenants">, categoryId: Id<"categories">) {
  const category = await requireCompanyDoc(
    await ctx.db.get(categoryId),
    tenantId,
    "Category was not found.",
  );
  if (category.isArchived || category.kind === "stock") {
    throw itamError("BAD_REQUEST", "Choose an active asset category.");
  }
  return category;
}

async function optionalLocation(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  locationId: Id<"locations"> | undefined,
) {
  if (!locationId) {
    return null;
  }
  const location = await requireCompanyDoc(
    await ctx.db.get(locationId),
    tenantId,
    "Location was not found.",
  );
  if (location.isArchived) {
    throw itamError("BAD_REQUEST", "That location is archived.");
  }
  return location;
}

function normalizeSerialInputs(serials: Array<{ serialRaw: string; isPrimary: boolean }>) {
  if (serials.length > 8) {
    throw itamError("BAD_REQUEST", "An asset can store at most 8 serials.");
  }
  const normalized = [];
  const seen = new Set<string>();
  for (const serial of serials) {
    const serialRaw = serial.serialRaw.trim();
    const serialNormalized = normalizeSerial(serialRaw);
    if (!serialNormalized) {
      continue;
    }
    if (seen.has(serialNormalized)) {
      throw itamError("BAD_REQUEST", "The same serial was entered twice.");
    }
    seen.add(serialNormalized);
    normalized.push({ serialRaw, serialNormalized, isPrimary: serial.isPrimary });
  }
  if (normalized.length > 0 && !normalized.some((serial) => serial.isPrimary)) {
    normalized[0] = { ...normalized[0], isPrimary: true };
  }
  const primary = normalized.filter((serial) => serial.isPrimary);
  if (primary.length > 1) {
    throw itamError("BAD_REQUEST", "Only one serial can be primary.");
  }
  return normalized;
}

export async function loadFields(ctx: QueryCtx | MutationCtx, category: Doc<"categories">): Promise<FieldSpec[]> {
  const fields = await ctx.db
    .query("categoryFields")
    .withIndex("by_category", (q) => q.eq("categoryId", category._id))
    .take(40);
  return fields
    .filter((field) => field.tenantId === category.tenantId)
    .map((field) => ({
      key: field.key,
      label: field.label,
      fieldType: field.fieldType,
      required: field.required,
      allowedValues: field.allowedValues,
      defaultJson: field.defaultJson,
      validationJson: field.validationJson,
      isArchived: field.isArchived,
    }));
}

export async function replaceSerials(
  ctx: MutationCtx,
  asset: Doc<"assets">,
  serials: Array<{ serialRaw: string; serialNormalized: string; isPrimary: boolean }>,
  now: number,
  source: "itam" | "import" = "itam",
) {
  const existing = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(12);
  for (const serial of existing) {
    if (serial.tenantId === asset.tenantId) {
      await ctx.db.delete(serial._id);
    }
  }
  for (const serial of serials) {
    await ctx.db.insert("assetSerials", {
      tenantId: asset.tenantId,
      assetId: asset._id,
      ...serial,
      source,
      createdAt: now,
    });
  }
}
