import { canonicalAssetTag, RECEIPT_MAX_LINES, type Permission } from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { findAssetByTag } from "./lib/assetTags";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, requireFeature } from "./lib/features";
import { assertUnscoped, denialFor, inScope, type LocationScope } from "./lib/locationScope";
import { openChecklistFor } from "./lib/lifecycle";
import { itemBalances } from "./lib/stockBalances";
import { kitAsset, kitStock } from "./validators";

type Reader = QueryCtx | MutationCtx;
type Kit = Doc<"kits">;
type Requirement = Kit["assets"][number];
const fields = { name: v.string(), assets: v.array(kitAsset), stock: v.array(kitStock) };
const kitId = v.id("kits");
const MAX_KITS = 100;

export async function activeKit(ctx: Reader, tenantId: Id<"tenants">, id: Id<"kits">) {
  const row = await ctx.db.get(id);
  return row && row.tenantId === tenantId && !row.isArchived ? row : null;
}

function canIssue(permissions: readonly Permission[], kit: Kit) {
  return (
    (!kit.assets.length || (permissions.includes("assets.read") && permissions.includes("assets.assign"))) &&
    (!kit.stock.length || (permissions.includes("inventory.read") && permissions.includes("inventory.write")))
  );
}

function catalog(ctx: Reader, tenantId: Id<"tenants">) {
  return ctx.db
    .query("kits")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(MAX_KITS);
}

export const list = query({
  args: { personId: v.optional(v.id("directoryPeople")) },
  returns: v.object({
    onboarding: v.array(v.object({ kitId, taskId: v.id("lifecycleTasks") })),
    canManage: v.boolean(),
    kits: v.array(
      v.object({
        id: kitId,
        name: v.string(),
        revision: v.number(),
        canIssue: v.boolean(),
        assetCount: v.number(),
        stockCount: v.number(),
        definition: v.union(v.null(), v.object(fields)),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "receipts", ["assets.assign", "inventory.write", "people.write"]);
    const canManage = access.scope.all && access.permissions.includes("inventory.write");
    const rows = await catalog(ctx, access.company._id);
    const onboarding = [];
    if (args.personId && access.permissions.includes("people.write") && hasFeature(access.modules, "lifecycle")) {
      const checklist = await openChecklistFor(ctx, args.personId, "onboarding");
      if (checklist?.tenantId === access.company._id) {
        const tasks = await ctx.db
          .query("lifecycleTasks")
          .withIndex("by_checklist", (q) => q.eq("checklistId", checklist._id))
          .take(100);
        for (const task of tasks) {
          if (task.kitId && !task.doneAt && rows.some((row) => row._id === task.kitId && canIssue(access.permissions, row))) {
            onboarding.push({ kitId: task.kitId, taskId: task._id });
          }
        }
      }
    }
    return {
      onboarding,
      canManage,
      kits: rows
        .map((row) => ({
          id: row._id,
          name: row.name,
          revision: row.revision,
          canIssue: canIssue(access.permissions, row),
          assetCount: row.assets.reduce((sum, line) => sum + line.quantity, 0),
          stockCount: row.stock.reduce((sum, line) => sum + line.quantity, 0),
          definition: canManage ? { name: row.name, assets: row.assets, stock: row.stock } : null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  },
});

async function manager(ctx: MutationCtx) {
  const access = await requireFeature(ctx, "receipts", "inventory.write");
  assertUnscoped(access.scope, denialFor(access, "kit.updated"), "A kit definition");
  return access;
}

export const save = mutation({
  args: { ...fields, kitId: v.optional(kitId) },
  returns: kitId,
  handler: async (ctx, args) => {
    const {
      company: { _id: tenantId },
      user,
    } = await manager(ctx);
    const name = args.name.trim();
    if (!name || name.length > 120) throw itamError("BAD_REQUEST", "Give the kit a name of up to 120 characters.");
    const assets = args.assets.map((line) => ({ ...line, model: line.model?.trim() || undefined }));
    const stock = args.stock;
    if (
      [...assets, ...stock].some((line) => !Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 1_000_000)
    ) {
      throw itamError("BAD_REQUEST", "Enter whole quantities from 1 to 1,000,000.");
    }
    const count = assets.reduce((sum, line) => sum + line.quantity, stock.length);
    if (!count || count > RECEIPT_MAX_LINES)
      throw itamError("BAD_REQUEST", `Choose 1 to ${RECEIPT_MAX_LINES} receipt lines. Each asset counts separately.`);
    if (new Set(stock.map((line) => line.stockItemId)).size !== stock.length) {
      throw itamError("BAD_REQUEST", "Combine duplicate stock items into one quantity.");
    }
    for (const line of assets) {
      const category = await requireCompanyDoc(await ctx.db.get(line.categoryId), tenantId, "Category was not found.");
      if (category.isArchived || category.kind === "stock") throw itamError("BAD_REQUEST", "Choose an active asset category.");
      if ((line.model?.length ?? 0) > 200) throw itamError("BAD_REQUEST", "Use a model of up to 200 characters.");
    }
    for (const line of stock) {
      const item = await requireCompanyDoc(await ctx.db.get(line.stockItemId), tenantId, "Stock item was not found.");
      if (item.isArchived) throw itamError("BAD_REQUEST", "Choose an active stock item.");
    }
    const rows = await catalog(ctx, tenantId);
    if (rows.some((row) => row._id !== args.kitId && row.name.toLowerCase() === name.toLowerCase())) {
      throw itamError("BAD_REQUEST", "Another kit already has that name.");
    }
    let id = args.kitId;
    if (id) {
      const row = await activeKit(ctx, tenantId, id);
      if (!row) throw itamError("NOT_FOUND", "Kit was not found.");
      await ctx.db.patch(id, { name, assets, stock, revision: row.revision + 1 });
    } else {
      if (rows.length >= MAX_KITS) throw itamError("BAD_REQUEST", "Archive an unused kit first.");
      id = await ctx.db.insert("kits", { tenantId, name, assets, stock, revision: 1, isArchived: false });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: user._id,
      action: "kit.saved",
      entityTable: "kits",
      entityId: id,
      afterJson: JSON.stringify({ name, count }),
    });
    return id;
  },
});

export const archive = mutation({
  args: { kitId },
  returns: v.null(),
  handler: async (ctx, args) => {
    const {
      company: { _id: tenantId },
      user,
    } = await manager(ctx);
    const row = await activeKit(ctx, tenantId, args.kitId);
    if (!row) throw itamError("NOT_FOUND", "Kit was not found.");
    await ctx.db.patch(row._id, { isArchived: true });
    await writeAudit(ctx, { tenantId, actorUserId: user._id, action: "kit.archived", entityTable: "kits", entityId: row._id });
    return null;
  },
});

async function available(ctx: Reader, scope: LocationScope, line: Requirement, asset: Doc<"assets">) {
  if (
    asset.isArchived ||
    asset.status !== "in_stock" ||
    asset.assigneeId ||
    asset.assigneeLocationId ||
    asset.assigneePersonId ||
    asset.scheduledCheckoutId ||
    asset.categoryId !== line.categoryId ||
    !inScope(scope, asset.locationId) ||
    (line.model && asset.model?.trim().toLowerCase() !== line.model.toLowerCase())
  )
    return false;
  const held = await ctx.db
    .query("custodyAssignments")
    .withIndex("by_company_asset_status", (q) => q.eq("tenantId", asset.tenantId).eq("assetId", asset._id).eq("status", "active"))
    .first();
  const loan = await ctx.db
    .query("loans")
    .withIndex("by_asset_and_status", (q) => q.eq("assetId", asset._id).eq("status", "checked_out"))
    .first();
  const reserved = await ctx.db
    .query("loans")
    .withIndex("by_asset_status_end", (q) => q.eq("assetId", asset._id).eq("status", "reserved").gt("endAt", Date.now()))
    .first();
  return !held && !loan && !reserved;
}

const option = v.object({ id: v.id("assets"), label: v.string() });
function assetOption(asset: Doc<"assets">) {
  return { id: asset._id, label: `${asset.assetTag} · ${asset.name}` };
}

// A tag (including an old printed tag) can reach assets outside the short pick list.
export const scan = query({
  args: { kitId, line: v.number(), tag: v.string() },
  returns: v.union(option, v.null()),
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "receipts", "assets.read");
    const tenantId = access.company._id;
    const kit = await activeKit(ctx, tenantId, args.kitId);
    const line = kit?.assets[args.line];
    const tag = canonicalAssetTag(args.tag);
    if (!kit || !canIssue(access.permissions, kit) || !line || !tag) return null;
    const asset = (await findAssetByTag(ctx, tenantId, tag))?.asset;
    return asset && (await available(ctx, access.scope, line, asset)) ? assetOption(asset) : null;
  },
});

export const prepare = query({
  args: { kitId },
  returns: v.union(
    v.null(),
    v.object({
      name: v.string(),
      revision: v.number(),
      assets: v.array(v.object({ label: v.string(), quantity: v.number(), options: v.array(option) })),
      stock: v.array(
        v.object({
          ...kitStock.fields,
          label: v.string(),
          locations: v.array(v.object({ id: v.id("locations"), label: v.string() })),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "receipts", ["assets.assign", "inventory.write"]);
    const tenantId = access.company._id;
    const kit = await activeKit(ctx, tenantId, args.kitId);
    if (!kit || !canIssue(access.permissions, kit)) return null;
    const assets = [];
    for (const line of kit.assets) {
      const category = await ctx.db.get(line.categoryId);
      if (!category || category.tenantId !== tenantId || category.isArchived) return null;
      const candidates = await ctx.db
        .query("assets")
        .withIndex("by_company_category_available", (q) =>
          q.eq("tenantId", tenantId).eq("categoryId", line.categoryId).eq("isArchived", false).eq("status", "in_stock"),
        )
        .take(Math.floor(1000 / kit.assets.length));
      const options = [];
      for (const asset of candidates) {
        if (await available(ctx, access.scope, line, asset)) options.push(assetOption(asset));
        if (options.length === RECEIPT_MAX_LINES) break;
      }
      assets.push({ label: [category.name, line.model].filter(Boolean).join(" · "), quantity: line.quantity, options });
    }
    // Many stock lines often share a storeroom. Read each location once and
    // bound the list even for a 50-line kit with 200 balances per item.
    const locationNames = new Map<Id<"locations">, string | null>();
    const stock = [];
    for (const line of kit.stock) {
      const item = await ctx.db.get(line.stockItemId);
      if (!item || item.tenantId !== tenantId || item.isArchived) return null;
      const balances = (await itemBalances(ctx, item._id)).filter((b) => b.tenantId === tenantId);
      const own = balances.filter((b) => inScope(access.scope, b.locationId));
      if (balances.length && !own.length) return null;
      const locations = [];
      for (const balance of own.sort((a, b) => b.quantity - a.quantity)) {
        if (balance.quantity < line.quantity) continue;
        if (!locationNames.has(balance.locationId)) {
          if (locationNames.size >= 2000) continue;
          const location = await ctx.db.get(balance.locationId);
          locationNames.set(
            balance.locationId,
            location && location.tenantId === tenantId && !location.isArchived ? location.name : null,
          );
        }
        const name = locationNames.get(balance.locationId);
        if (name) locations.push({ id: balance.locationId, label: `${name} · ${balance.quantity} on hand` });
      }
      stock.push({ ...line, label: `${line.quantity} × ${item.name} · ${item.sku}`, locations });
    }
    return { name: kit.name, revision: kit.revision, assets, stock };
  },
});

// Validate the reviewed cart again inside receipts.checkout. Never trust a client
// to preserve the template, or a pick list to still reflect current custody.
export async function checkKit(
  ctx: MutationCtx,
  access: { company: Doc<"tenants">; scope: LocationScope; permissions: readonly Permission[] },
  selection: { kitId: Id<"kits">; revision: number; taskId?: Id<"lifecycleTasks"> },
  assetIds: Id<"assets">[],
  stock: Kit["stock"],
  personId?: Id<"directoryPeople">,
) {
  const tenantId = access.company._id;
  const kit = await activeKit(ctx, tenantId, selection.kitId);
  if (!kit || kit.revision !== selection.revision) throw itamError("BAD_REQUEST", "This kit changed. Choose it again.");
  if (!canIssue(access.permissions, kit)) throw itamError("FORBIDDEN", "You cannot issue all the items in this kit.");
  let index = 0;
  for (const line of kit.assets) {
    const category = await ctx.db.get(line.categoryId);
    if (!category || category.tenantId !== tenantId || category.isArchived)
      throw itamError("BAD_REQUEST", "This category is unavailable.");
    for (let n = 0; n < line.quantity; n++) {
      const id = assetIds[index++];
      const asset = id && (await ctx.db.get(id));
      if (!asset || asset.tenantId !== tenantId || !(await available(ctx, access.scope, line, asset))) {
        throw itamError("BAD_REQUEST", "Choose a free asset matching each kit line.");
      }
    }
  }
  if (
    assetIds.length !== index ||
    stock.length !== kit.stock.length ||
    kit.stock.some((line, i) => line.stockItemId !== stock[i]?.stockItemId || line.quantity !== stock[i]?.quantity)
  ) {
    throw itamError("BAD_REQUEST", "The cart must match the entire kit.");
  }
  if (selection.taskId) {
    await requireFeature(ctx, "lifecycle", "people.write");
    const task = await requireCompanyDoc(await ctx.db.get(selection.taskId), tenantId, "Task was not found.");
    const checklist = await requireCompanyDoc(await ctx.db.get(task.checklistId), tenantId, "Checklist was not found.");
    if (
      task.kitId !== kit._id ||
      task.doneAt ||
      task.kitReceiptId ||
      checklist.status !== "open" ||
      checklist.kind !== "onboarding" ||
      checklist.personId !== personId
    ) {
      throw itamError("BAD_REQUEST", "Choose the open onboarding task for this person and kit.");
    }
  }
  return kit;
}
