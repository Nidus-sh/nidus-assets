import {
  OFFLINE_COUNT_MAX_LINES,
  buildSearchText,
  canonicalAssetTag,
  canonicalSku,
  validateCustomFields,
  type AssetCondition,
  type CountLineKind,
  type FieldSpec,
} from "@itam/shared";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { assertInScope, denialFor, inScope, requireAnyScoped, type LocationScope } from "./lib/locationScope";
import { noteAssetsCreated } from "./lib/billing";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { findDiscrepancyByKey, recordDiscrepancy } from "./lib/discrepancy";
import { itamError } from "./lib/errors";
import { identifyInCompany, type ScanHit } from "./lib/identify";
import { loadTenets } from "./lib/tenets";
import { applyStockMovement, readOnHand } from "./stock";
import { assetCondition } from "./validators";

const lineInput = v.object({
  clientLineKey: v.string(),
  scannedCode: v.string(),
  countedQuantity: v.number(),
  condition: v.optional(assetCondition),
  note: v.optional(v.string()),
});

const COUNT_SESSION_LIST_CAP = 100;

export const list = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireAnyScoped(ctx, ["inventory.read", "assets.read"]);
    const scanLimit = access.scope.all ? COUNT_SESSION_LIST_CAP : COUNT_SESSION_LIST_CAP * 3;
    const rows = await ctx.db
      .query("countSessions")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", access.company._id).eq("status", "synced"))
      .order("desc")
      .take(scanLimit);
    const actorCache = new Map<Id<"users">, string>();
    const sessions = [];
    for (const row of rows) {
      if (!inScope(access.scope, row.locationId)) continue;
      if (sessions.length >= COUNT_SESSION_LIST_CAP) break;
      let startedByName = actorCache.get(row.startedByUserId);
      if (startedByName === undefined) {
        const actor = await ctx.db.get(row.startedByUserId);
        startedByName = actor && actor.tenantId === access.company._id ? actor.displayName : "Unknown";
        actorCache.set(row.startedByUserId, startedByName);
      }
      sessions.push({
        id: row._id,
        clientSessionKey: row.clientSessionKey,
        locationId: row.locationId ?? null,
        status: row.status,
        note: row.note ?? null,
        openedAt: row.openedAt,
        syncedAt: row.syncedAt ?? null,
        startedByUserId: row.startedByUserId,
        startedByName,
      });
    }
    return { sessions };
  },
});

/** Most lines `reviewLines` returns; enough for a large count's discrepancies. */
const REVIEW_LINE_CAP = 200;

/**
 * Lines of one synced count for photo capture on the phone. `get` stops at
 * LIST_CAP lines; a batched count can be much larger, so this reads the
 * whole session and returns discrepancies first (or only them).
 */
export const reviewLines = query({
  args: {
    sessionId: v.id("countSessions"),
    onlyDiscrepancies: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, ["inventory.read", "assets.read"]);
    const session = await requireCompanyDoc(
      await ctx.db.get(args.sessionId),
      access.company._id,
      "Count session was not found.",
    );
    if (!inScope(access.scope, session.locationId)) {
      throw itamError("NOT_FOUND", "Count session was not found.");
    }
    const rows = [];
    let total = 0;
    let discrepancies = 0;
    for await (const line of ctx.db
      .query("countLines")
      .withIndex("by_session", (q) => q.eq("sessionId", session._id))) {
      if (line.tenantId !== session.tenantId) {
        continue;
      }
      total += 1;
      if (line.discrepancy) {
        discrepancies += 1;
      }
      if (args.onlyDiscrepancies && !line.discrepancy) {
        continue;
      }
      rows.push(line);
    }
    rows.sort((a, b) => Number(b.discrepancy) - Number(a.discrepancy) || a.createdAt - b.createdAt);
    return {
      id: session._id,
      syncedAt: session.syncedAt ?? null,
      total,
      discrepancies,
      truncated: rows.length > REVIEW_LINE_CAP,
      lines: rows.slice(0, REVIEW_LINE_CAP).map((line) => ({
        id: line._id,
        scannedCode: line.scannedCode,
        kind: line.kind,
        countedQuantity: line.countedQuantity,
        expectedQuantity: line.expectedQuantity ?? null,
        discrepancy: line.discrepancy,
        reviewStatus: line.reviewStatus ?? (line.discrepancy ? "open" : "matched"),
      })),
    };
  },
});

export const get = query({
  args: { sessionId: v.id("countSessions") },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, ["inventory.read", "assets.read"]);
    const session = await requireCompanyDoc(
      await ctx.db.get(args.sessionId),
      access.company._id,
      "Count session was not found.",
    );
    if (!inScope(access.scope, session.locationId)) {
      throw itamError("NOT_FOUND", "Count session was not found.");
    }
    const lines = await ctx.db
      .query("countLines")
      .withIndex("by_session", (q) => q.eq("sessionId", session._id))
      .take(OFFLINE_COUNT_MAX_LINES);
    return {
      id: session._id,
      clientSessionKey: session.clientSessionKey,
      locationId: session.locationId ?? null,
      status: session.status,
      note: session.note ?? null,
      openedAt: session.openedAt,
      syncedAt: session.syncedAt ?? null,
      startedByUserId: session.startedByUserId,
      lines: lines
        .filter((line) => line.tenantId === session.tenantId)
        .map((line) => ({
          id: line._id,
          clientLineKey: line.clientLineKey,
          scannedCode: line.scannedCode,
          kind: line.kind,
          assetId: line.assetId ?? null,
          stockItemId: line.stockItemId ?? null,
          countedQuantity: line.countedQuantity,
          expectedQuantity: line.expectedQuantity ?? null,
          discrepancy: line.discrepancy,
          reviewStatus: line.reviewStatus ?? (line.discrepancy ? "open" : "matched"),
          condition: line.condition ?? null,
          note: line.note ?? null,
          createdAt: line.createdAt,
        })),
    };
  },
});

export const sync = mutation({
  args: {
    clientSessionKey: v.string(),
    locationId: v.optional(v.id("locations")),
    locationCode: v.optional(v.string()),
    note: v.optional(v.string()),
    lines: v.array(lineInput),
  },
  handler: async (ctx, args) => {
    const access = await requireAnyScoped(ctx, ["inventory.write", "assets.write"]);
    const clientSessionKey = requireKey(args.clientSessionKey, "Session key");
    if (args.lines.length === 0) {
      throw itamError("BAD_REQUEST", "Add at least one count line.");
    }
    if (args.lines.length > 40) {
      throw itamError("BAD_REQUEST", "Sync at most 40 count lines at a time.");
    }
    let requestedLocationId = args.locationId;
    if (args.locationCode?.trim()) {
      const matches = await identifyInCompany(ctx, access.company._id, `LOC:${args.locationCode.trim()}`);
      const location = matches.find((hit) => hit.kind === "location");
      if (!location || location.kind !== "location") {
        throw itamError("BAD_REQUEST", "That location code is not in this company.");
      }
      requestedLocationId = location.locationId;
    }
    if (requestedLocationId) {
      const location = await requireCompanyDoc(
        await ctx.db.get(requestedLocationId),
        access.company._id,
        "Location was not found.",
      );
      if (location.isArchived) {
        throw itamError("BAD_REQUEST", "That location is archived.");
      }
      requestedLocationId = location._id;
    }
    // A scoped person counts only in their own locations (#66).
    assertInScope(
      access.scope,
      requestedLocationId,
      denialFor(access, "count.synced"),
      "Count in a location you can work in.",
    );

    const now = Date.now();
    const existing = await ctx.db
      .query("countSessions")
      .withIndex("by_company_and_client_key", (q) =>
        q.eq("tenantId", access.company._id).eq("clientSessionKey", clientSessionKey),
      )
      .unique();

    if (existing) {
      assertInScope(
        access.scope,
        existing.locationId,
        denialFor(access, "count.synced"),
        "Count in a location you can work in.",
      );
    }

    // A large count arrives in batches under one session key. A later batch
    // keeps the location the session already has, even when it names none.
    let locationId = requestedLocationId ?? existing?.locationId;
    let locationConflict = false;
    if (existing?.locationId && requestedLocationId && existing.locationId !== requestedLocationId) {
      locationConflict = true;
      locationId = existing.locationId;
    }
    if (!locationId) {
      for (const line of args.lines) {
        const hits = await identifyInCompany(ctx, access.company._id, line.scannedCode);
        const only = onlyLocation(hits);
        if (only) {
          assertInScope(
            access.scope,
            only.locationId,
            denialFor(access, "count.synced"),
            "Count in a location you can work in.",
          );
          locationId = only.locationId;
          break;
        }
      }
    }

    const sessionId =
      existing?._id ??
      (await ctx.db.insert("countSessions", {
        tenantId: access.company._id,
        clientSessionKey,
        status: "open",
        startedByUserId: access.user._id,
        openedAt: now,
        ...(locationId ? { locationId } : {}),
        ...(args.note?.trim() ? { note: args.note.trim().slice(0, 200) } : {}),
      }));

    let applied = 0;
    let skipped = 0;
    let unresolved = 0;
    let discrepancies = 0;
    for (const line of args.lines) {
      const clientLineKey = requireKey(line.clientLineKey, "Line key");
      const prior = await ctx.db
        .query("countLines")
        .withIndex("by_company_session_line", (q) =>
          q.eq("tenantId", access.company._id).eq("sessionId", sessionId).eq("clientLineKey", clientLineKey),
        )
        .unique();
      if (prior) {
        skipped += 1;
        continue;
      }
      const outcome = await applyLine(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        scope: access.scope,
        sessionId,
        locationId,
        canWriteAssets: access.permissions.includes("assets.write"),
        clientLineKey,
        scannedCode: line.scannedCode.trim().slice(0, 80),
        countedQuantity: requireCount(line.countedQuantity),
        condition: line.condition,
        note: line.note?.trim().slice(0, 200),
        now,
      });
      applied += 1;
      if (outcome.kind === "unresolved") {
        unresolved += 1;
      }
      if (outcome.discrepancy) {
        discrepancies += 1;
      }
    }

    if (locationConflict && existing?.locationId && requestedLocationId) {
      const conflictKey = `loc:${clientSessionKey}`.slice(0, 80);
      const priorConflict = await findDiscrepancyByKey(ctx, access.company._id, conflictKey);
      if (!priorConflict) {
        await recordDiscrepancy(ctx, {
          tenantId: access.company._id,
          actorUserId: access.user._id,
          source: "count",
          countSessionId: sessionId,
          locationId: existing.locationId,
          idempotencyKey: conflictKey,
          note: "A later sync named a different location. The original count location was kept.",
          expected: { locationId: existing.locationId },
          actual: { locationId: requestedLocationId },
        });
        discrepancies += 1;
      }
    }

    if (applied === 0 && existing) {
      return { sessionId, applied, skipped, unresolved, discrepancies, replayed: true as const };
    }

    await ctx.db.patch(sessionId, {
      status: "synced",
      syncedAt: now,
      ...(locationId ? { locationId } : {}),
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "inventory.count_synced",
      entityTable: "countSessions",
      entityId: sessionId,
      afterJson: JSON.stringify({ applied, skipped, unresolved, discrepancies }),
    });
    return { sessionId, applied, skipped, unresolved, discrepancies, replayed: false as const };
  },
});

async function applyLine(
  ctx: MutationCtx,
  args: {
    tenantId: Id<"tenants">;
    actorUserId: Id<"users">;
    scope: LocationScope;
    sessionId: Id<"countSessions">;
    locationId?: Id<"locations">;
    canWriteAssets: boolean;
    clientLineKey: string;
    scannedCode: string;
    countedQuantity: number;
    condition?: AssetCondition;
    note?: string;
    now: number;
  },
) {
  const tenets = await loadTenets(ctx, args.tenantId);
  let hits = await identifyInCompany(ctx, args.tenantId, args.scannedCode);
  if (hits.length === 0 && !tenets.operations.countSyncNeverAutoCreates) {
    const created = await materializeUnknownCode(ctx, args);
    if (created) {
      hits = [created];
    }
  }
  const assets = hits.filter((hit) => hit.kind === "asset");
  const stock = hits.filter((hit) => hit.kind === "stock");
  const locations = hits.filter((hit) => hit.kind === "location");
  let kind: CountLineKind = "unresolved";
  let assetId: Id<"assets"> | undefined;
  let stockItemId: Id<"stockItems"> | undefined;
  let expectedQuantity: number | undefined;
  let note = args.note;
  let discrepancy = true;

  if (locations.length === 1 && assets.length === 0 && stock.length === 0) {
    const hit = locations[0] as Extract<ScanHit, { kind: "location" }>;
    kind = "location";
    if (!args.locationId || args.locationId === hit.locationId) {
      discrepancy = false;
      note = note ?? "Location label matches this count.";
    } else {
      discrepancy = true;
      note = note ?? "Scanned location does not match the count location. The count stayed at the original location.";
    }
  } else if (assets.length === 1 && stock.length === 0 && locations.length === 0) {
    const hit = assets[0] as Extract<ScanHit, { kind: "asset" }>;
    kind = "asset";
    assetId = hit.assetId;
    discrepancy = args.countedQuantity !== 1;
    const asset = await ctx.db.get(hit.assetId);
    if (asset && args.locationId && asset.locationId !== args.locationId) {
      discrepancy = true;
      note = note ?? "Asset location did not match this count. The count did not move it.";
    }
    const assetInScope = asset ? inScope(args.scope, asset.locationId) : false;
    if (args.condition && asset && args.canWriteAssets && assetInScope && asset.condition !== args.condition) {
      await ctx.db.patch(asset._id, { condition: args.condition, updatedAt: args.now });
      await writeAudit(ctx, {
        tenantId: args.tenantId,
        actorUserId: args.actorUserId,
        action: "catalog.asset_condition_observed",
        entityTable: "assets",
        entityId: asset._id,
        beforeJson: JSON.stringify({ condition: asset.condition }),
        afterJson: JSON.stringify({ condition: args.condition, source: "count" }),
      });
    } else if (args.condition && asset && (!args.canWriteAssets || !assetInScope) && asset.condition !== args.condition) {
      note = note ?? "Condition was stored on the count and not written onto the asset.";
      discrepancy = true;
    }
  } else if (stock.length === 1 && assets.length === 0 && locations.length === 0) {
    const hit = stock[0] as Extract<ScanHit, { kind: "stock" }>;
    kind = "stock";
    stockItemId = hit.stockItemId;
    if (!args.locationId) {
      discrepancy = true;
      note = note ?? "Stock count needs a location before on-hand can be compared. Nothing was changed.";
    } else {
      expectedQuantity = await readOnHand(ctx, args.tenantId, hit.stockItemId, args.locationId);
      discrepancy = args.countedQuantity !== expectedQuantity;
      if (discrepancy && !tenets.operations.adjustmentsNeedApproval) {
        const delta = args.countedQuantity - expectedQuantity;
        if (delta !== 0) {
          try {
            await applyStockMovement(ctx, {
              tenantId: args.tenantId,
              actorUserId: args.actorUserId,
              stockItemId: hit.stockItemId,
              movementType: "adjustment",
              quantity: delta,
              toLocationId: args.locationId,
              reason: "Count sync applied the variance because adjustment approval is off.",
              idempotencyKey: `count-adjust:${args.sessionId}:${args.clientLineKey}`,
              ...(args.scope.all ? {} : { scope: args.scope }),
            });
            discrepancy = false;
            note = note ?? "On-hand was updated from this count.";
          } catch {
            note = note ?? "The variance could not be applied. On-hand was not changed.";
          }
        }
      } else if (discrepancy) {
        note = note ?? "On-hand was not changed. Approve an adjustment to update it.";
      }
    }
  } else if (hits.length === 0) {
    kind = "unresolved";
    discrepancy = true;
    note = note ?? "No matching asset, stock item, or location. Nothing was created.";
  } else {
    kind = "unresolved";
    discrepancy = true;
    note = note ?? "That code matched more than one record, so nothing was changed.";
  }

  const lineId = await ctx.db.insert("countLines", {
    tenantId: args.tenantId,
    sessionId: args.sessionId,
    clientLineKey: args.clientLineKey,
    scannedCode: args.scannedCode,
    kind,
    countedQuantity: args.countedQuantity,
    discrepancy,
    reviewStatus: discrepancy ? "open" : "matched",
    createdAt: args.now,
    ...(assetId ? { assetId } : {}),
    ...(stockItemId ? { stockItemId } : {}),
    ...(expectedQuantity !== undefined ? { expectedQuantity } : {}),
    ...(args.condition ? { condition: args.condition } : {}),
    ...(note ? { note } : {}),
  });
  if (discrepancy) {
    await recordDiscrepancy(ctx, {
      tenantId: args.tenantId,
      actorUserId: args.actorUserId,
      source: "count",
      countSessionId: args.sessionId,
      countLineId: lineId,
      ...(assetId ? { assetId } : {}),
      ...(stockItemId ? { stockItemId } : {}),
      ...(args.locationId ? { locationId: args.locationId } : {}),
      ...(note ? { note } : {}),
      expected: {
        quantity: expectedQuantity ?? (kind === "asset" ? 1 : null),
        locationId: args.locationId ?? null,
      },
      actual: {
        quantity: args.countedQuantity,
        code: args.scannedCode,
        kind,
      },
    });
  }
  return { kind, discrepancy };
}

async function materializeUnknownCode(
  ctx: MutationCtx,
  args: {
    tenantId: Id<"tenants">;
    actorUserId: Id<"users">;
    scope: LocationScope;
    locationId?: Id<"locations">;
    scannedCode: string;
    now: number;
  },
): Promise<ScanHit | null> {
  const upper = args.scannedCode.trim().toUpperCase();
  if (upper.startsWith("LOC:")) {
    if (!args.scope.all) {
      return null;
    }
    const code = upper.slice(4).trim();
    if (!/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(code)) {
      return null;
    }
    const leaf = code.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "loc";
    const locationId = await ctx.db.insert("locations", {
      tenantId: args.tenantId,
      name: code,
      code,
      kind: "other",
      path: `/${leaf}`,
      isArchived: false,
      createdAt: args.now,
      updatedAt: args.now,
    });
    await writeAudit(ctx, {
      tenantId: args.tenantId,
      actorUserId: args.actorUserId,
      action: "catalog.location_created",
      entityTable: "locations",
      entityId: locationId,
      afterJson: JSON.stringify({ code, source: "count_sync" }),
    });
    return { kind: "location", locationId, code, name: code };
  }
  if (upper.startsWith("SKU:")) {
    if (!args.scope.all) {
      return null;
    }
    const sku = canonicalSku(upper.slice(4).trim());
    if (!sku) {
      return null;
    }
    const stockItemId = await ctx.db.insert("stockItems", {
      tenantId: args.tenantId,
      sku,
      name: sku,
      unit: "each",
      searchText: buildSearchText([sku]),
      isArchived: false,
      createdAt: args.now,
      updatedAt: args.now,
    });
    await writeAudit(ctx, {
      tenantId: args.tenantId,
      actorUserId: args.actorUserId,
      action: "stock.item_created",
      entityTable: "stockItems",
      entityId: stockItemId,
      afterJson: JSON.stringify({ sku, source: "count_sync" }),
    });
    return { kind: "stock", stockItemId, sku, name: sku };
  }
  const tag = canonicalAssetTag(args.scannedCode);
  if (!tag) {
    return null;
  }
  const categories = await ctx.db
    .query("categories")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", args.tenantId).eq("isArchived", false))
    .take(20);
  const category = categories.find((row) => row.tenantId === args.tenantId && row.kind !== "stock");
  if (!category) {
    return null;
  }
  const fields = await ctx.db
    .query("categoryFields")
    .withIndex("by_category", (q) => q.eq("categoryId", category._id))
    .take(40);
  const specs: FieldSpec[] = fields
    .filter((field) => field.tenantId === args.tenantId)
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
  const custom = validateCustomFields(specs, []);
  if (!custom.ok) {
    return null;
  }
  if (!args.scope.all && (!args.locationId || !inScope(args.scope, args.locationId))) {
    return null;
  }
  const assetId = await ctx.db.insert("assets", {
    tenantId: args.tenantId,
    assetTag: tag,
    categoryId: category._id,
    name: tag,
    condition: "unknown",
    status: "in_stock",
    ...(args.locationId ? { locationId: args.locationId } : {}),
    customFields: custom.values,
    searchText: buildSearchText([tag]),
    isArchived: false,
    createdByUserId: args.actorUserId,
    createdAt: args.now,
    updatedAt: args.now,
  });
  await writeAudit(ctx, {
    tenantId: args.tenantId,
    actorUserId: args.actorUserId,
    action: "catalog.asset_created",
    entityTable: "assets",
    entityId: assetId,
    afterJson: JSON.stringify({ assetTag: tag, source: "count_sync" }),
  });
  await noteAssetsCreated(ctx, args.tenantId);
  return { kind: "asset", assetId, assetTag: tag, name: tag };
}

function onlyLocation(hits: ScanHit[]) {
  if (hits.length === 1 && hits[0]?.kind === "location") {
    return hits[0];
  }
  return null;
}

function requireKey(raw: string, label: string) {
  const key = raw.trim();
  if (!/^[A-Za-z0-9._:-]{1,80}$/.test(key)) {
    throw itamError("BAD_REQUEST", `${label} uses letters, numbers, and . _ : -.`);
  }
  return key;
}

function requireCount(quantity: number) {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1_000_000) {
    throw itamError("BAD_REQUEST", "Counted quantity must be a whole number.");
  }
  return quantity;
}
