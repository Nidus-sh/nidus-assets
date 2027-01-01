import {
  LOCATION_ADDRESS_MAX,
  LOCATION_KIND_LABEL_MAX,
  cleanExtraFields,
  cleanLocationAddress,
  locationKindLabel,
  slugifyName,
  type ExtraField,
  type LocationKind,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { assertInScope, denialFor, inScope, requireAnyScoped } from "./lib/locationScope";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { extraField, locationKind } from "./validators";
import { toListItem } from "./assets";

const SCOPE_LOCATION_MESSAGE = "That location is outside the locations you can work in.";
const SCOPE_PARENT_MESSAGE = "Put it under a location you can work in.";
const LOCATION_LIST_CAP = 500;

export const list = query({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, ["assets.read", "inventory.read"]);
    const scanLimit = access.scope.all ? LOCATION_LIST_CAP + 1 : LOCATION_LIST_CAP * 2;
    const active = await ctx.db
      .query("locations")
      .withIndex("by_company_and_archived", (q) =>
        q.eq("tenantId", access.company._id).eq("isArchived", false),
      )
      .take(scanLimit);
    const archived = args.includeArchived
      ? await ctx.db
          .query("locations")
          .withIndex("by_company_and_archived", (q) =>
            q.eq("tenantId", access.company._id).eq("isArchived", true),
          )
          .take(scanLimit)
      : [];
    const scoped = [...active, ...archived].filter((location) => inScope(access.scope, location._id));
    const locations = scoped
      .map(summarize)
      .sort((left, right) => left.path.localeCompare(right.path))
      .slice(0, LOCATION_LIST_CAP);
    return {
      locations,
      capped:
        scoped.length > LOCATION_LIST_CAP ||
        active.length >= scanLimit ||
        archived.length >= scanLimit,
    };
  },
});

/** Most assets or stock rows `contents` returns. */
const CONTENTS_CAP = 500;
/** Most locations `contents` walks, the location and everything under it. */
const CONTENTS_LOCATIONS_CAP = 300;

/**
 * What is at a location (#118): its active assets and the stock on hand
 * there, plus everything in the rooms, shelves and bins under it. Assets come
 * only with `assets.read`, stock only with `inventory.read`.
 */
export const contents = query({
  args: { locationId: v.id("locations") },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, ["assets.read", "inventory.read"]);
    const tenantId = access.company._id;
    const root = await ctx.db.get(args.locationId);
    if (!root || root.tenantId !== tenantId || !inScope(access.scope, root._id)) {
      throw itamError("NOT_FOUND", "Location was not found.");
    }
    const places = new Map<Id<"locations">, Doc<"locations">>();
    const queue: Doc<"locations">[] = [root];
    let capped = false;
    while (queue.length > 0) {
      const place = queue.shift()!;
      if (places.has(place._id)) continue;
      if (places.size >= CONTENTS_LOCATIONS_CAP) {
        capped = true;
        break;
      }
      places.set(place._id, place);
      const children = await ctx.db
        .query("locations")
        .withIndex("by_company_and_parent", (q) => q.eq("tenantId", tenantId).eq("parentId", place._id))
        .take(200);
      for (const child of children) {
        if (!child.isArchived && inScope(access.scope, child._id)) queue.push(child);
      }
    }

    const canAssets = access.permissions.includes("assets.read");
    const canStock = access.permissions.includes("inventory.read");
    const assets = [];
    const stock = [];
    for (const place of places.values()) {
      if (canAssets && assets.length < CONTENTS_CAP) {
        const rows = await ctx.db
          .query("assets")
          .withIndex("by_company_and_location", (q) => q.eq("tenantId", tenantId).eq("locationId", place._id))
          .take(CONTENTS_CAP + 1 - assets.length);
        for (const asset of rows) {
          if (asset.isArchived) continue;
          if (assets.length >= CONTENTS_CAP) {
            capped = true;
            break;
          }
          assets.push(await toListItem(ctx, asset));
        }
      }
      if (canStock && stock.length < CONTENTS_CAP) {
        const balances = await ctx.db
          .query("stockBalances")
          .withIndex("by_location", (q) => q.eq("locationId", place._id))
          .take(CONTENTS_CAP + 1 - stock.length);
        for (const balance of balances) {
          if (balance.tenantId !== tenantId || balance.quantity === 0) continue;
          const item = await ctx.db.get(balance.stockItemId);
          if (!item || item.tenantId !== tenantId || item.isArchived) continue;
          if (stock.length >= CONTENTS_CAP) {
            capped = true;
            break;
          }
          stock.push({
            stockItemId: item._id,
            sku: item.sku,
            name: item.name,
            unit: item.unit,
            quantity: balance.quantity,
            locationId: place._id,
            locationName: place.name,
          });
        }
      }
    }
    assets.sort((left, right) => left.assetTag.localeCompare(right.assetTag));
    stock.sort((left, right) => left.sku.localeCompare(right.sku) || left.locationName.localeCompare(right.locationName));
    return { canAssets, canStock, assets, stock, capped };
  },
});

export const create = mutation({
  args: {
    name: v.string(),
    kind: locationKind,
    /** Custom name for kind "other", e.g. "Cabinet". */
    kindLabel: v.optional(v.string()),
    parentId: v.optional(v.id("locations")),
    code: v.optional(v.string()),
    extraFields: v.optional(v.array(extraField)),
    /** Street address (#103). */
    address: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, ["assets.write", "inventory.write"]);
    const name = cleanName(args.name);
    const address = cleanAddress(args.address);
    const code = cleanCode(args.code);
    const kindLabel = cleanKindLabel(args.kind, args.kindLabel);
    const extra = requireExtraFields(args.extraFields ?? []);
    const parent = await parentOrNull(ctx, access.company._id, args.parentId);
    // A scoped person adds locations only under one they work in (#66).
    assertInScope(access.scope, parent?._id, denialFor(access, "catalog.location_created"), SCOPE_PARENT_MESSAGE);
    await assertCodeAvailable(ctx, access.company._id, code, null);
    const path = await buildPath(ctx, access.company._id, parent, name);
    const now = Date.now();
    const locationId = await ctx.db.insert("locations", {
      tenantId: access.company._id,
      name,
      kind: args.kind,
      path,
      ...(kindLabel ? { kindLabel } : {}),
      ...(extra.length > 0 ? { extraFields: extra } : {}),
      ...(code ? { code } : {}),
      ...(address ? { address } : {}),
      ...(parent ? { parentId: parent._id } : {}),
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.location_created",
      entityTable: "locations",
      entityId: locationId,
      afterJson: JSON.stringify({ name, kind: args.kind, kindLabel, path, code, address }),
    });
    return { locationId };
  },
});

export const update = mutation({
  args: {
    locationId: v.id("locations"),
    name: v.string(),
    kind: locationKind,
    /** Custom name for kind "other". Omit to keep it; send "" to clear it. */
    kindLabel: v.optional(v.string()),
    parentId: v.optional(v.id("locations")),
    code: v.optional(v.string()),
    /** Omit to keep the location's custom fields as they are. */
    extraFields: v.optional(v.array(extraField)),
    /** Street address (#103). Omit to keep it; send "" to clear it. */
    address: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, ["assets.write", "inventory.write"]);
    const location = await requireCompanyDoc(
      await ctx.db.get(args.locationId),
      access.company._id,
      "Location was not found.",
    );
    assertInScope(access.scope, location._id, denialFor(access, "catalog.location_updated"), SCOPE_LOCATION_MESSAGE);
    if (location.isArchived) {
      throw itamError("BAD_REQUEST", "Archived locations stay as history.");
    }
    const name = cleanName(args.name);
    const code = cleanCode(args.code);
    const kindLabel = cleanKindLabel(args.kind, args.kindLabel ?? location.kindLabel);
    const extra =
      args.extraFields === undefined ? (location.extraFields ?? []) : requireExtraFields(args.extraFields);
    const address = args.address === undefined ? location.address : cleanAddress(args.address);
    const parent = await parentOrNull(ctx, access.company._id, args.parentId);
    if (parent?._id !== location.parentId) {
      assertInScope(access.scope, parent?._id, denialFor(access, "catalog.location_updated"), SCOPE_PARENT_MESSAGE);
    }
    if (parent && (parent._id === location._id || parent.path.startsWith(`${location.path}/`))) {
      throw itamError("BAD_REQUEST", "A location cannot move under itself.");
    }
    await assertCodeAvailable(ctx, access.company._id, code, location._id);
    const path = await buildPath(ctx, access.company._id, parent, name, location._id);
    const now = Date.now();
    await ctx.db.patch(location._id, {
      name,
      kind: args.kind,
      kindLabel,
      extraFields: extra.length > 0 ? extra : undefined,
      address,
      path,
      code: code ?? undefined,
      parentId: parent?._id,
      updatedAt: now,
    });
    await rewriteDescendants(ctx, location, path);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.location_updated",
      entityTable: "locations",
      entityId: location._id,
      beforeJson: JSON.stringify({ name: location.name, path: location.path, kind: location.kind, kindLabel: location.kindLabel, address: location.address }),
      afterJson: JSON.stringify({ name, path, kind: args.kind, kindLabel, address }),
    });
    return { locationId: location._id };
  },
});

export const archive = mutation({
  args: { locationId: v.id("locations") },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, ["assets.write", "inventory.write"]);
    const location = await requireCompanyDoc(
      await ctx.db.get(args.locationId),
      access.company._id,
      "Location was not found.",
    );
    assertInScope(access.scope, location._id, denialFor(access, "catalog.location_archived"), SCOPE_LOCATION_MESSAGE);
    const children = await ctx.db
      .query("locations")
      .withIndex("by_company_and_parent", (q) =>
        q.eq("tenantId", location.tenantId).eq("parentId", location._id),
      )
      .collect();
    if (children.some((child) => !child.isArchived)) {
      throw itamError("BAD_REQUEST", "Archive child locations first.");
    }
    for await (const asset of ctx.db
      .query("assets")
      .withIndex("by_company_and_location", (q) =>
        q.eq("tenantId", location.tenantId).eq("locationId", location._id),
      )) {
      if (!asset.isArchived) {
        throw itamError("BAD_REQUEST", "Move the assets at this location first.");
      }
    }
    for await (const balance of ctx.db
      .query("stockBalances")
      .withIndex("by_location", (q) => q.eq("locationId", location._id))) {
      if (balance.tenantId === location.tenantId && balance.quantity > 0) {
        throw itamError("BAD_REQUEST", "Move the stock at this location first.");
      }
    }
    const now = Date.now();
    await ctx.db.patch(location._id, { isArchived: true, archivedAt: now, updatedAt: now });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.location_archived",
      entityTable: "locations",
      entityId: location._id,
    });
    return { locationId: location._id };
  },
});

function summarize(location: Doc<"locations">) {
  return {
    id: location._id,
    name: location.name,
    code: location.code ?? null,
    kind: location.kind as LocationKind,
    /** Custom name for kind "other", or null. */
    kindLabel: location.kind === "other" ? (location.kindLabel ?? null) : null,
    /** What the kind reads as: the custom name for "other", else the standard label. */
    kindName: locationKindLabel(location.kind, location.kindLabel),
    extraFields: location.extraFields ?? [],
    /** Street address, or null. */
    address: location.address ?? null,
    parentId: location.parentId ?? null,
    path: location.path,
    isArchived: location.isArchived,
  };
}

function cleanName(name: string) {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 80) {
    throw itamError("BAD_REQUEST", "Location name must be 1–80 characters.");
  }
  return trimmed;
}

/** Only kind "other" keeps a custom name; other kinds drop it. */
function cleanKindLabel(kind: LocationKind, raw: string | undefined) {
  if (kind !== "other") {
    return undefined;
  }
  const label = raw?.trim().replace(/\s+/g, " ") ?? "";
  if (label.length > LOCATION_KIND_LABEL_MAX) {
    throw itamError("BAD_REQUEST", `The kind name must be ${LOCATION_KIND_LABEL_MAX} characters or fewer.`);
  }
  return label || undefined;
}

function cleanAddress(raw: string | undefined) {
  const address = cleanLocationAddress(raw);
  if (address.length > LOCATION_ADDRESS_MAX) {
    throw itamError("BAD_REQUEST", `The address must be ${LOCATION_ADDRESS_MAX} characters or fewer.`);
  }
  return address || undefined;
}

function requireExtraFields(rows: ExtraField[]) {
  const cleaned = cleanExtraFields(rows);
  if (!cleaned.ok) {
    throw itamError("BAD_REQUEST", cleaned.error);
  }
  return cleaned.values;
}

function cleanCode(code: string | undefined) {
  const trimmed = code?.trim().toUpperCase() ?? "";
  if (!trimmed) {
    return null;
  }
  if (!/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(trimmed)) {
    throw itamError("BAD_REQUEST", "Location codes use letters, numbers, _ and -.");
  }
  return trimmed;
}

async function parentOrNull(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  parentId: Id<"locations"> | undefined,
) {
  if (!parentId) {
    return null;
  }
  const parent = await requireCompanyDoc(
    await ctx.db.get(parentId),
    tenantId,
    "Parent location was not found.",
  );
  if (parent.isArchived) {
    throw itamError("BAD_REQUEST", "Parent location is archived.");
  }
  if (parent.path.split("/").length > 8) {
    throw itamError("BAD_REQUEST", "Locations can nest eight levels deep.");
  }
  return parent;
}

async function assertCodeAvailable(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  code: string | null,
  exceptId: Id<"locations"> | null,
) {
  if (!code) {
    return;
  }
  const existing = await ctx.db
    .query("locations")
    .withIndex("by_company_and_code", (q) => q.eq("tenantId", tenantId).eq("code", code))
    .unique();
  if (existing && existing._id !== exceptId) {
    throw itamError("BAD_REQUEST", "That location code is already used.");
  }
}

async function buildPath(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  parent: Doc<"locations"> | null,
  name: string,
  exceptId?: Id<"locations">,
) {
  const leaf = slugifyName(name);
  const base = parent ? `${parent.path}/${leaf}` : `/${leaf}`;
  let path = base;
  let suffix = 2;
  while (await pathTaken(ctx, tenantId, path, exceptId)) {
    path = `${base}-${suffix}`;
    suffix += 1;
    if (suffix > 30) {
      throw itamError("BAD_REQUEST", "A unique location path could not be reserved.");
    }
  }
  return path;
}

async function pathTaken(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  path: string,
  exceptId?: Id<"locations">,
) {
  for await (const location of ctx.db
    .query("locations")
    .withIndex("by_path", (q) => q.eq("path", path))) {
    if (location.tenantId === tenantId && location._id !== exceptId) {
      return true;
    }
  }
  return false;
}

async function rewriteDescendants(ctx: MutationCtx, location: Doc<"locations">, nextPath: string) {
  if (location.path === nextPath) {
    return;
  }
  const descendants = await ctx.db
    .query("locations")
    .withIndex("by_company_and_parent", (q) =>
      q.eq("tenantId", location.tenantId).eq("parentId", location._id),
    )
    .collect();
  for (const child of descendants) {
    const suffix = child.path.slice(location.path.length);
    const childPath = `${nextPath}${suffix}`;
    await ctx.db.patch(child._id, { path: childPath, updatedAt: Date.now() });
    await rewriteDescendants(ctx, child, childPath);
  }
}
