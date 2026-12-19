/**
 * CSV imports for assets and stock (issue #62). See DECISIONS.md "CSV import".
 *
 * `preview*` is a query: it parses and checks the file against current data
 * and writes nothing. `commit*` is one mutation that runs the same plan inside
 * its transaction and applies it only when every row is valid. Any row error,
 * or any thrown error, leaves the company exactly as it was: there is no
 * partial import. The rule for blank cells is the same everywhere: a blank
 * cell leaves the current value alone, so an import never clears a field.
 */
import {
  CSV_IMPORT_MAX_ISSUES,
  RECORD_FIELD_COLUMN_PREFIX,
  assetSearchText,
  stockSearchText,
  canonicalAssetTag,
  canonicalSku,
  MAX_REORDER_POINT,
  normalizeSerial,
  parseImportBoolean,
  parseImportCondition,
  parseImportOwnership,
  parseImportDate,
  parseImportMoney,
  parseImportStatus,
  parseImportWhole,
  readImportTable,
  validateCustomFields,
  validateMoney,
  type AssetCondition,
  type AssetOwnership,
  type AssetStatus,
  type CustomFieldDraft,
  type FieldSpec,
  type ImportIssue,
  type ImportKind,
  type ImportRow,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import { mutation } from "./lib/costMutations";
import { loadFields, replaceSerials } from "./assets";
import { requirePermission } from "./lib/access";
import { assertUnscoped, denialFor, loadLocationScope } from "./lib/locationScope";
import { findAssetByTag } from "./lib/assetTags";
import { writeAudit } from "./lib/audit";
import { noteAssetsCreated } from "./lib/billing";
import { loadTenets } from "./lib/tenets";
import { assertModuleOn } from "./lib/features";
import { activeDefinitions } from "./recordFields";
import { applyStockMovement } from "./stock";

type Reader = QueryCtx | MutationCtx;
type TenantId = Id<"tenants">;

const MAX_QTY = 1_000_000;
const importArgs = { csv: v.string(), fileName: v.optional(v.string()) };

export type ImportRowResult = {
  row: number;
  /** Asset tag or SKU. */
  key: string;
  action: "create" | "update" | "unchanged";
  /** What changes, in words, e.g. `name`, `on hand 0 → 12 at HQ-1`. */
  changes: string[];
};

export type ImportPreview = {
  ok: boolean;
  rowCount: number;
  created: number;
  updated: number;
  unchanged: number;
  rows: ImportRowResult[];
  issues: ImportIssue[];
  /** True when there were more issues than returned. */
  issuesCapped: boolean;
};

// ---------------------------------------------------------------- queries

/** Category columns in the selected import template. */
export const assetTemplateFields = query({
  args: { kind: v.optional(v.union(v.literal("stock"), v.literal("assets"))) },
  handler: async (ctx, { kind }) => {
    const access = await requirePermission(ctx, kind === "stock" ? "inventory.write" : "assets.write");
    await assertModuleOn(ctx, access.company._id, "imports");
    const categories = (await loadCategories(ctx, access.company._id)).filter(
      (category) => !category.isArchived && (kind === "stock" ? category.kind === "stock" : category.kind !== "stock"),
    );
    const byKey = new Map<string, { key: string; label: string; fieldType: string; categories: string[] }>();
    for (const category of categories) {
      for (const field of await loadFields(ctx, category)) {
        if (field.isArchived) {
          continue;
        }
        const entry = byKey.get(field.key) ?? { key: field.key, label: field.label, fieldType: field.fieldType, categories: [] };
        entry.categories.push(category.name);
        byKey.set(field.key, entry);
      }
    }
    return { fields: [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key)) };
  },
});

export const previewAssets = query({
  args: importArgs,
  handler: async (ctx, args): Promise<ImportPreview> => {
    const access = await requirePermission(ctx, "assets.write");
    await assertModuleOn(ctx, access.company._id, "imports");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "import.assets_previewed"), "A CSV import");
    return toPreview(await planAssets(ctx, access.company._id, args.csv));
  },
});

export const previewStock = query({
  args: importArgs,
  handler: async (ctx, args): Promise<ImportPreview> => {
    const access = await requirePermission(ctx, "inventory.write");
    await assertModuleOn(ctx, access.company._id, "imports");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "import.stock_previewed"), "A CSV import");
    return toPreview(await planStock(ctx, access.company._id, args.csv));
  },
});

/** The last few committed imports of one kind, newest first. */
export const recent = query({
  args: { kind: v.union(v.literal("assets"), v.literal("stock")) },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, args.kind === "assets" ? "assets.write" : "inventory.write");
    const runs = await ctx.db
      .query("importRuns")
      .withIndex("by_company_and_created", (q) => q.eq("tenantId", access.company._id))
      .order("desc")
      .take(40);
    const mine = runs.filter((run) => run.kind === args.kind).slice(0, 10);
    const out = [];
    for (const run of mine) {
      const actor = await ctx.db.get(run.actorUserId);
      out.push({
        id: run._id,
        fileName: run.fileName ?? null,
        actorName: actor?.tenantId === access.company._id ? actor.displayName : "Unknown",
        rowCount: run.rowCount,
        created: run.createdCount,
        updated: run.updatedCount,
        unchanged: run.unchangedCount,
        createdAt: run.createdAt,
      });
    }
    return { runs: out };
  },
});

// -------------------------------------------------------------- mutations

export const commitAssets = mutation({
  args: importArgs,
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "assets.write");
    await assertModuleOn(ctx, access.company._id, "imports");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "import.assets_committed"), "A CSV import");
    const tenantId = access.company._id;
    const plan = await planAssets(ctx, tenantId, args.csv);
    const preview = toPreview(plan);
    if (!preview.ok) {
      return { ...preview, importRunId: null };
    }
    const now = Date.now();
    const importRunId = await recordRun(ctx, {
      tenantId,
      actorUserId: access.user._id,
      kind: "assets",
      fileName: args.fileName,
      preview,
      now,
    });
    const metadataJson = JSON.stringify({ importRunId });
    for (const step of plan.steps) {
      if (step.action === "create") {
        const assetId = await ctx.db.insert("assets", {
          ...step.insert,
          tenantId,
          createdByUserId: access.user._id,
          createdAt: now,
          updatedAt: now,
        });
        for (const serial of step.serials ?? []) {
          await ctx.db.insert("assetSerials", { tenantId, assetId, ...serial, source: "import", createdAt: now });
        }
        await writeAudit(ctx, {
          tenantId,
          actorUserId: access.user._id,
          action: "catalog.asset_created",
          entityTable: "assets",
          entityId: assetId,
          afterJson: JSON.stringify({ assetTag: step.insert.assetTag, name: step.insert.name, status: step.insert.status }),
          metadataJson,
        });
      } else if (step.action === "update") {
        await ctx.db.patch(step.asset._id, { ...step.patch, updatedAt: now });
        if (step.serials) {
          await replaceSerials(ctx, step.asset, step.serials, now, "import");
        }
        const after = { ...step.asset, ...step.patch };
        await writeAudit(ctx, {
          tenantId,
          actorUserId: access.user._id,
          action: "catalog.asset_updated",
          entityTable: "assets",
          entityId: step.asset._id,
          beforeJson: JSON.stringify({ assetTag: step.asset.assetTag, name: step.asset.name, status: step.asset.status }),
          afterJson: JSON.stringify({ assetTag: after.assetTag, name: after.name, status: after.status, changed: step.changes }),
          metadataJson,
        });
      }
    }
    const created = plan.steps.filter((step) => step.action === "create").length;
    if (created > 0) {
      // Asset caps are soft (#97): an import is never refused for the cap; the recount drives the nudge.
      await noteAssetsCreated(ctx, tenantId, created);
    }
    return { ...preview, importRunId };
  },
});

export const commitStock = mutation({
  args: importArgs,
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "inventory.write");
    await assertModuleOn(ctx, access.company._id, "imports");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "import.stock_committed"), "A CSV import");
    const tenantId = access.company._id;
    const plan = await planStock(ctx, tenantId, args.csv);
    const preview = toPreview(plan);
    if (!preview.ok) {
      return { ...preview, importRunId: null };
    }
    const now = Date.now();
    const importRunId = await recordRun(ctx, {
      tenantId,
      actorUserId: access.user._id,
      kind: "stock",
      fileName: args.fileName,
      preview,
      now,
    });
    const metadataJson = JSON.stringify({ importRunId });
    for (const item of plan.items) {
      let stockItemId: Id<"stockItems">;
      if (item.existing) {
        stockItemId = item.existing._id;
        if (Object.keys(item.patch).length > 0) {
          const next = { ...item.existing, ...item.patch };
          await ctx.db.patch(stockItemId, {
            ...item.patch,
            searchText: stockSearchText(next),
            updatedAt: now,
          });
          await writeAudit(ctx, {
            tenantId,
            actorUserId: access.user._id,
            action: "stock.item_updated",
            entityTable: "stockItems",
            entityId: stockItemId,
            beforeJson: JSON.stringify(pick(item.existing, Object.keys(item.patch))),
            // A cleared reorder point is undefined in the patch; record it as null.
            afterJson: JSON.stringify(pick(item.patch, Object.keys(item.patch))),
            metadataJson,
          });
        }
      } else {
        const fields = item.create!;
        stockItemId = await ctx.db.insert("stockItems", {
          tenantId,
          sku: item.sku,
          name: fields.name,
          unit: fields.unit,
          searchText: stockSearchText({
            sku: item.sku,
            name: fields.name,
            description: fields.description,
            customFields: fields.customFields,
            recordFields: fields.recordFields,
          }),
          isArchived: false,
          createdAt: now,
          updatedAt: now,
          ...(fields.description ? { description: fields.description } : {}),
          ...(fields.customFields?.length ? { customFields: fields.customFields } : {}),
          ...(fields.recordFields?.length ? { recordFields: fields.recordFields } : {}),
          ...(fields.categoryId ? { categoryId: fields.categoryId } : {}),
          ...(fields.reorderPoint !== undefined ? { reorderPoint: fields.reorderPoint } : {}),
        });
        await writeAudit(ctx, {
          tenantId,
          actorUserId: access.user._id,
          action: "stock.item_created",
          entityTable: "stockItems",
          entityId: stockItemId,
          afterJson: JSON.stringify({ sku: item.sku, name: fields.name }),
          metadataJson,
        });
      }
      for (const balance of item.balances) {
        const delta = balance.to - balance.from;
        if (delta === 0) {
          continue;
        }
        // Same ledger path as a manual adjustment: movement, balance, and
        // `stock.moved` audit together.
        await applyStockMovement(ctx, {
          tenantId,
          actorUserId: access.user._id,
          stockItemId,
          movementType: "adjustment",
          quantity: delta,
          toLocationId: balance.location._id,
          reason: "CSV import",
        });
      }
    }
    return { ...preview, importRunId };
  },
});

async function recordRun(
  ctx: MutationCtx,
  args: {
    tenantId: TenantId;
    actorUserId: Id<"users">;
    kind: ImportKind;
    fileName: string | undefined;
    preview: ImportPreview;
    now: number;
  },
) {
  const fileName = args.fileName?.trim().slice(0, 120) || undefined;
  const importRunId = await ctx.db.insert("importRuns", {
    tenantId: args.tenantId,
    kind: args.kind,
    actorUserId: args.actorUserId,
    rowCount: args.preview.rowCount,
    createdCount: args.preview.created,
    updatedCount: args.preview.updated,
    unchangedCount: args.preview.unchanged,
    createdAt: args.now,
    ...(fileName ? { fileName } : {}),
  });
  await writeAudit(ctx, {
    tenantId: args.tenantId,
    actorUserId: args.actorUserId,
    action: args.kind === "assets" ? "import.assets_committed" : "import.stock_committed",
    entityTable: "importRuns",
    entityId: importRunId,
    afterJson: JSON.stringify({
      fileName: fileName ?? null,
      rows: args.preview.rowCount,
      created: args.preview.created,
      updated: args.preview.updated,
      unchanged: args.preview.unchanged,
    }),
  });
  return importRunId;
}

// --------------------------------------------------------- shared lookups

async function loadCategories(ctx: Reader, tenantId: TenantId) {
  const active = await ctx.db
    .query("categories")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  const archived = await ctx.db
    .query("categories")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
    .take(500);
  return [...active, ...archived];
}

async function loadLocations(ctx: Reader, tenantId: TenantId) {
  const active = await ctx.db
    .query("locations")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(2000);
  const archived = await ctx.db
    .query("locations")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
    .take(2000);
  return [...active, ...archived];
}

type Resolved<T> = { ok: true; value: T } | { ok: false; message: string };

/** Category by slug, then by name (case-insensitive). An active match wins over an archived one. */
function categoryResolver(categories: Doc<"categories">[], want: "asset" | "stock") {
  return (raw: string): Resolved<Doc<"categories">> => {
    const needle = raw.trim().toLowerCase();
    const bySlug = categories.filter((category) => category.slug === needle);
    const byName = categories.filter((category) => category.name.trim().toLowerCase() === needle);
    const matches = bySlug.length > 0 ? bySlug : byName;
    const active = matches.filter((category) => !category.isArchived);
    if (active.length > 1) {
      return { ok: false, message: `More than one category is named ${raw}. Use its slug instead.` };
    }
    const category = active[0] ?? matches[0];
    if (!category) {
      return { ok: false, message: `No category is named ${raw}.` };
    }
    if (category.isArchived) {
      return { ok: false, message: `Category ${category.name} is archived.` };
    }
    if (want === "asset" && category.kind === "stock") {
      return { ok: false, message: `Category ${category.name} is for stock, not tagged assets.` };
    }
    if (want === "stock" && category.kind === "asset") {
      return { ok: false, message: `Category ${category.name} is for tagged assets, not stock.` };
    }
    return { ok: true, value: category };
  };
}

/** Location by code, then path (`/hq/room-101`, leading slash optional), then a unique name. */
function locationResolver(locations: Doc<"locations">[]) {
  return (raw: string): Resolved<Doc<"locations">> => {
    const text = raw.trim();
    const lower = text.toLowerCase();
    const path = lower.startsWith("/") ? lower : `/${lower}`;
    const byCode = locations.filter((location) => location.code !== undefined && location.code === text.toUpperCase());
    const byPath = locations.filter((location) => location.path === path);
    const byName = locations.filter((location) => location.name.trim().toLowerCase() === lower);
    const matches = byCode.length > 0 ? byCode : byPath.length > 0 ? byPath : byName;
    const active = matches.filter((location) => !location.isArchived);
    if (active.length > 1) {
      return { ok: false, message: `More than one location is named ${text}. Use its code or path instead.` };
    }
    const location = active[0] ?? matches[0];
    if (!location) {
      return { ok: false, message: `No location matches ${text}.` };
    }
    if (location.isArchived) {
      return { ok: false, message: `Location ${location.name} is archived.` };
    }
    return { ok: true, value: location };
  };
}

/** A non-blank cell, or undefined. A column missing from the file reads as blank. */
function cell(row: ImportRow, key: string) {
  const value = row.values[key];
  return value === undefined || value === "" ? undefined : value;
}

function toPreview(plan: { issues: ImportIssue[]; results: ImportRowResult[]; rowCount: number }): ImportPreview {
  const issues = [...plan.issues].sort((a, b) => (a.row ?? 0) - (b.row ?? 0));
  const count = (action: ImportRowResult["action"]) => plan.results.filter((row) => row.action === action).length;
  return {
    ok: issues.length === 0,
    rowCount: plan.rowCount,
    created: count("create"),
    updated: count("update"),
    unchanged: count("unchanged"),
    rows: plan.results,
    issues: issues.slice(0, CSV_IMPORT_MAX_ISSUES),
    issuesCapped: issues.length > CSV_IMPORT_MAX_ISSUES,
  };
}

function pick<T extends object>(doc: T, keys: string[]) {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    out[key] = (doc as Record<string, unknown>)[key] ?? null;
  }
  return out;
}

// ------------------------------------------------------------------ assets

type SerialInput = { serialRaw: string; serialNormalized: string; isPrimary: boolean };

type AssetInsert = Omit<Doc<"assets">, "_id" | "_creationTime" | "tenantId" | "createdByUserId" | "createdAt" | "updatedAt">;
type AssetPatch = Partial<Omit<AssetInsert, "isArchived">>;

type AssetStep =
  | { action: "create"; row: number; insert: AssetInsert; serials: SerialInput[] | null }
  | { action: "update"; row: number; asset: Doc<"assets">; patch: AssetPatch; serials: SerialInput[] | null; changes: string[] }
  | { action: "unchanged"; row: number; asset: Doc<"assets"> };

const ASSET_TEXT_LIMITS = { make: 120, model: 120, vendor: 120, notes: 2000 } as const;

async function planAssets(ctx: Reader, tenantId: TenantId, csv: string) {
  const issues: ImportIssue[] = [];
  const results: ImportRowResult[] = [];
  const steps: AssetStep[] = [];
  const table = readImportTable("assets", csv);
  if (!table.ok) {
    return { issues: table.issues, results, steps, rowCount: 0 };
  }

  const categories = await loadCategories(ctx, tenantId);
  const resolveCategory = categoryResolver(categories, "asset");
  const resolveLocation = locationResolver(await loadLocations(ctx, tenantId));
  const tenets = await loadTenets(ctx, tenantId);
  const fieldCache = new Map<Id<"categories">, FieldSpec[]>();
  const fieldsOf = async (category: Doc<"categories">) => {
    let fields = fieldCache.get(category._id);
    if (!fields) {
      fields = await loadFields(ctx, category);
      fieldCache.set(category._id, fields);
    }
    return fields;
  };
  const tagRows = new Map<string, number>();
  const serialRows = new Map<string, number>();

  for (const row of table.rows) {
    const problems: ImportIssue[] = [];
    const flag = (column: string | null, message: string) => problems.push({ row: row.row, column, message });

    // Key: the tag. It is never changed by an import.
    const rawTag = cell(row, "asset_tag");
    const assetTag = rawTag ? canonicalAssetTag(rawTag) : null;
    if (!rawTag) {
      flag("asset_tag", "Asset tag is required.");
    } else if (!assetTag) {
      flag("asset_tag", `${rawTag} is not a valid asset tag. Use letters, numbers, and . _ / -, up to 40 characters.`);
    } else if (tagRows.has(assetTag)) {
      flag("asset_tag", `Asset tag ${assetTag} is also on row ${tagRows.get(assetTag)}.`);
    } else {
      tagRows.set(assetTag, row.row);
    }
    let existing: Doc<"assets"> | null = null;
    if (assetTag) {
      const found = await findAssetByTag(ctx, tenantId, assetTag);
      if (found?.viaAlias) {
        flag("asset_tag", `${assetTag} is a former tag of asset ${found.asset.assetTag}. Its old labels still scan there.`);
      } else if (found) {
        existing = found.asset;
      }
    }

    // Plain columns.
    const name = cell(row, "name");
    if (name !== undefined && name.length > 120) {
      flag("name", "Name must be 120 characters or fewer.");
    }
    const rawStatus = cell(row, "status");
    let status: AssetStatus | undefined;
    if (rawStatus) {
      const parsed = parseImportStatus(rawStatus);
      if (!parsed) {
        flag("status", `${rawStatus} is not a status.`);
      } else if (parsed === "assigned") {
        flag("status", "Assigned is set only by a custody handoff.");
      } else {
        status = parsed;
      }
    }
    const rawCondition = cell(row, "condition");
    let condition: AssetCondition | undefined;
    if (rawCondition) {
      condition = parseImportCondition(rawCondition) ?? undefined;
      if (!condition) {
        flag("condition", `${rawCondition} is not a condition.`);
      }
    }
    const rawOwnership = cell(row, "ownership");
    let ownership: AssetOwnership | undefined;
    if (rawOwnership) {
      ownership = parseImportOwnership(rawOwnership) ?? undefined;
      if (!ownership) {
        flag("ownership", `${rawOwnership} is not an ownership (owned, leased, rented, vendor_managed).`);
      }
    }
    let category: Doc<"categories"> | undefined;
    const rawCategory = cell(row, "category");
    if (rawCategory) {
      const resolved = resolveCategory(rawCategory);
      if (resolved.ok) {
        category = resolved.value;
      } else {
        flag("category", resolved.message);
      }
    }
    let location: Doc<"locations"> | undefined;
    const rawLocation = cell(row, "location");
    if (rawLocation) {
      const resolved = resolveLocation(rawLocation);
      if (resolved.ok) {
        location = resolved.value;
      } else {
        flag("location", resolved.message);
      }
    }
    const text: Partial<Record<keyof typeof ASSET_TEXT_LIMITS, string>> = {};
    for (const [key, limit] of Object.entries(ASSET_TEXT_LIMITS) as Array<[keyof typeof ASSET_TEXT_LIMITS, number]>) {
      const value = cell(row, key);
      if (value !== undefined && value.length > limit) {
        flag(key, `${key} must be ${limit} characters or fewer.`);
      } else if (value !== undefined) {
        text[key] = value;
      }
    }
    const dates: { purchaseDate?: number; warrantyExpiresAt?: number } = {};
    for (const [column, key] of [
      ["purchase_date", "purchaseDate"],
      ["warranty_expires", "warrantyExpiresAt"],
    ] as const) {
      const raw = cell(row, column);
      if (raw) {
        const ms = parseImportDate(raw);
        if (ms === null) {
          flag(column, `${raw} is not a YYYY-MM-DD date.`);
        } else {
          dates[key] = ms;
        }
      }
    }
    const rawCost = cell(row, "purchase_cost");
    let cost: number | undefined;
    if (rawCost) {
      cost = parseImportMoney(rawCost) ?? undefined;
      if (cost === undefined) {
        flag("purchase_cost", `${rawCost} is not an amount. Use digits with up to two decimals, no currency sign or commas.`);
      }
    }
    const currency = cell(row, "currency")?.toUpperCase();

    // Serials: when either serial column has a value, the list replaces the asset's serials.
    let serials: SerialInput[] | null = null;
    const rawSerial = cell(row, "serial");
    const rawExtra = cell(row, "additional_serials");
    if (rawSerial || rawExtra) {
      const raws = [rawSerial, ...(rawExtra ?? "").split(";")].map((value) => value?.trim() ?? "").filter(Boolean);
      const seen = new Set<string>();
      serials = [];
      for (const serialRaw of raws) {
        const serialNormalized = normalizeSerial(serialRaw);
        const column = serialRaw === rawSerial ? "serial" : "additional_serials";
        if (!serialNormalized || serialRaw.length > 100) {
          flag(column, `${serialRaw} is not a usable serial.`);
          continue;
        }
        if (seen.has(serialNormalized)) {
          flag(column, `Serial ${serialRaw} is listed twice.`);
          continue;
        }
        seen.add(serialNormalized);
        serials.push({ serialRaw, serialNormalized, isPrimary: serials.length === 0 });
      }
      if (serials.length > 8) {
        flag("additional_serials", "An asset can store at most 8 serials.");
      }
      for (const serial of serials) {
        const otherRow = serialRows.get(serial.serialNormalized);
        if (otherRow !== undefined) {
          flag("serial", `Serial ${serial.serialRaw} is also on row ${otherRow}.`);
          continue;
        }
        serialRows.set(serial.serialNormalized, row.row);
        const holders = await ctx.db
          .query("assetSerials")
          .withIndex("by_company_and_serial", (q) => q.eq("tenantId", tenantId).eq("serialNormalized", serial.serialNormalized))
          .take(5);
        const other = holders.find((holder) => holder.assetId !== existing?._id);
        if (other) {
          const holder = await ctx.db.get(other.assetId);
          flag("serial", `Serial ${serial.serialRaw} is already on asset ${holder?.assetTag ?? "another asset"}.`);
        }
      }
    }

    // Custom field cells that have a value.
    const customCells = Object.entries(row.custom).filter(([, value]) => value !== "");

    if (problems.length > 0 || !assetTag) {
      issues.push(...problems);
      continue;
    }

    if (!existing) {
      // ---- create
      if (!name) {
        flag("name", "Name is required for a new asset.");
      }
      if (!category) {
        flag("category", "Category is required for a new asset.");
      }
      if (!tenets.catalog.serialOptional && !serials?.length) {
        flag("serial", "A serial number is required for this company.");
      }
      const moneyError = validateMoney(cost, currency);
      if (moneyError) {
        flag(cost === undefined ? "purchase_cost" : "currency", moneyError);
      }
      let customFields: CustomFieldDraft[] = [];
      if (category) {
        const specs = await fieldsOf(category);
        const drafts = customDrafts(specs, customCells, category, flag);
        if (drafts) {
          const checked = validateCustomFields(specs, drafts);
          if (checked.ok) {
            customFields = checked.values;
          } else {
            flag(null, checked.error);
          }
        }
      }
      if (problems.length > 0 || !name || !category) {
        issues.push(...problems);
        continue;
      }
      const insert: AssetInsert = {
        assetTag,
        categoryId: category._id,
        name,
        condition: condition ?? "unknown",
        status: status ?? "in_stock",
        customFields,
        searchText: assetSearchText(
          {
            assetTag,
            name,
            make: text.make,
            model: text.model,
            vendor: text.vendor,
            purchaseCostMinor: cost !== undefined && currency ? cost : undefined,
            purchaseCurrency: cost !== undefined && currency ? currency : undefined,
            customFields,
            notes: text.notes,
          },
          (serials ?? []).map((serial) => serial.serialRaw),
        ),
        isArchived: false,
        ...(text.make ? { make: text.make } : {}),
        ...(text.model ? { model: text.model } : {}),
        ...(location ? { locationId: location._id } : {}),
        ...(dates.purchaseDate !== undefined ? { purchaseDate: dates.purchaseDate } : {}),
        ...(cost !== undefined && currency ? { purchaseCostMinor: cost, purchaseCurrency: currency } : {}),
        ...(text.vendor ? { vendor: text.vendor } : {}),
        ...(dates.warrantyExpiresAt !== undefined ? { warrantyExpiresAt: dates.warrantyExpiresAt } : {}),
        ...(ownership && ownership !== "owned" ? { ownership } : {}),
        ...(text.notes ? { notes: text.notes } : {}),
      };
      steps.push({ action: "create", row: row.row, insert, serials });
      results.push({ row: row.row, key: assetTag, action: "create", changes: [] });
      continue;
    }

    // ---- update
    const asset = existing;
    if (asset.isArchived) {
      issues.push({ row: row.row, column: "asset_tag", message: `Asset ${assetTag} is archived. Restore it before importing changes.` });
      continue;
    }
    const patch: AssetPatch = {};
    const changes: string[] = [];
    const set = <K extends keyof AssetPatch>(key: K, label: string, value: AssetPatch[K] | undefined) => {
      if (value !== undefined && value !== asset[key as keyof Doc<"assets">]) {
        patch[key] = value;
        changes.push(label);
      }
    };
    set("name", "name", name);
    set("status", "status", status);
    set("condition", "condition", condition);
    set("categoryId", "category", category?._id);
    set("locationId", "location", location?._id);
    set("make", "make", text.make);
    set("model", "model", text.model);
    set("vendor", "vendor", text.vendor);
    set("notes", "notes", text.notes);
    set("purchaseDate", "purchase date", dates.purchaseDate);
    set("warrantyExpiresAt", "warranty", dates.warrantyExpiresAt);
    if (ownership) {
      // Owned is stored as unset, so `set` (which skips undefined) can't clear it.
      const stored = ownership === "owned" ? undefined : ownership;
      if (stored !== asset.ownership) {
        patch.ownership = stored;
        changes.push("ownership");
      }
    }
    if (cost !== undefined || currency !== undefined) {
      const nextCost = cost ?? asset.purchaseCostMinor;
      const nextCurrency = currency ?? asset.purchaseCurrency;
      const moneyError = validateMoney(nextCost, nextCurrency);
      if (moneyError) {
        flag(cost === undefined ? "purchase_cost" : "currency", moneyError);
      } else {
        set("purchaseCostMinor", "purchase cost", nextCost);
        set("purchaseCurrency", "currency", nextCurrency);
      }
    }
    const nextCategory = category ?? categories.find((candidate) => candidate._id === asset.categoryId);
    if (nextCategory && (category || customCells.length > 0)) {
      // Keep stored values the (new) category still defines; cells override them.
      const specs = await fieldsOf(nextCategory);
      const active = new Set(specs.filter((spec) => !spec.isArchived).map((spec) => spec.key));
      const drafts = customDrafts(specs, customCells, nextCategory, flag);
      if (drafts) {
        const provided = new Set(drafts.map((draft) => draft.key));
        const kept = asset.customFields.filter((value) => active.has(value.key) && !provided.has(value.key));
        const checked = validateCustomFields(specs, [...kept, ...drafts]);
        if (!checked.ok) {
          flag(null, checked.error);
        } else if (!sameCustomFields(asset.customFields, checked.values)) {
          patch.customFields = checked.values;
          changes.push("custom fields");
        }
      }
    }
    let serialChange: SerialInput[] | null = null;
    if (serials) {
      const current = await ctx.db
        .query("assetSerials")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(12);
      const before = current
        .filter((serial) => serial.tenantId === tenantId)
        .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
        .map((serial) => serial.serialNormalized);
      const after = serials.map((serial) => serial.serialNormalized);
      const samePrimary = before[0] === after[0];
      const sameSet = before.length === after.length && after.every((serial) => before.includes(serial));
      if (!samePrimary || !sameSet) {
        serialChange = serials;
        changes.push("serials");
      }
    }
    if (problems.length > 0) {
      issues.push(...problems);
      continue;
    }
    if (changes.length === 0) {
      steps.push({ action: "unchanged", row: row.row, asset });
      results.push({ row: row.row, key: assetTag, action: "unchanged", changes: [] });
      continue;
    }
    if (asset.status === "assigned" || asset.assigneeId) {
      issues.push({
        row: row.row,
        column: null,
        message: `Asset ${assetTag} is assigned. Return it before importing catalog changes (${changes.join(", ")}).`,
      });
      continue;
    }
    {
      // Any change can touch a searched detail (vendor, cost, fields, notes), so rebuild every time.
      const serialRaws = serialChange
        ? serialChange.map((serial) => serial.serialRaw)
        : (
            await ctx.db
              .query("assetSerials")
              .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
              .take(12)
          ).map((serial) => serial.serialRaw);
      const next = { ...asset, ...patch };
      patch.searchText = assetSearchText(next, serialRaws);
    }
    steps.push({ action: "update", row: row.row, asset, patch, serials: serialChange, changes });
    results.push({ row: row.row, key: assetTag, action: "update", changes });
  }

  return { issues, results, steps, rowCount: table.rows.length };
}

function fieldDrafts(
  specs: FieldSpec[],
  cells: Array<[string, string]>,
  columnPrefix: string,
  unknownMessage: (key: string) => string,
  flag: (column: string | null, message: string) => void,
): CustomFieldDraft[] | null {
  const drafts: CustomFieldDraft[] = [];
  let ok = true;
  for (const [key, raw] of cells) {
    const column = `${columnPrefix}${key}`;
    const spec = specs.find((candidate) => candidate.key === key && !candidate.isArchived);
    if (!spec) {
      flag(column, unknownMessage(key));
      ok = false;
      continue;
    }
    if (spec.fieldType === "number") {
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        flag(column, `${spec.label} must be a number.`);
        ok = false;
        continue;
      }
      drafts.push({ key, valueJson: JSON.stringify(value) });
    } else if (spec.fieldType === "boolean") {
      const value = parseImportBoolean(raw);
      if (value === null) {
        flag(column, `${spec.label} must be yes or no.`);
        ok = false;
        continue;
      }
      drafts.push({ key, valueJson: JSON.stringify(value) });
    } else {
      drafts.push({ key, valueJson: JSON.stringify(raw) });
    }
  }
  return ok ? drafts : null;
}

/** Cell text to a custom field draft, by the field's type. Null when a cell was rejected. */
function customDrafts(
  specs: FieldSpec[],
  cells: Array<[string, string]>,
  category: Doc<"categories">,
  flag: (column: string | null, message: string) => void,
): CustomFieldDraft[] | null {
  return fieldDrafts(specs, cells, "field:", (key) => `Category ${category.name} has no field ${key}.`, flag);
}

function sameCustomFields(a: CustomFieldDraft[], b: CustomFieldDraft[]) {
  if (a.length !== b.length) {
    return false;
  }
  const byKey = new Map(a.map((value) => [value.key, value.valueJson]));
  return b.every((value) => byKey.get(value.key) === value.valueJson);
}

// ------------------------------------------------------------------- stock

type StockItemPlan = {
  sku: string;
  firstRow: number;
  existing: Doc<"stockItems"> | null;
  create: { customFields?: CustomFieldDraft[]; recordFields?: CustomFieldDraft[]; name: string; unit: string; description?: string; categoryId?: Id<"categories">; reorderPoint?: number } | null;
  patch: Partial<Pick<Doc<"stockItems">, "name" | "unit" | "description" | "categoryId" | "reorderPoint" | "customFields" | "recordFields">>;
  balances: Array<{ row: number; location: Doc<"locations">; from: number; to: number }>;
};

async function planStock(ctx: Reader, tenantId: TenantId, csv: string) {
  const issues: ImportIssue[] = [];
  const results: ImportRowResult[] = [];
  const items: StockItemPlan[] = [];
  const table = readImportTable("stock", csv);
  if (!table.ok) {
    return { issues: table.issues, results, items, rowCount: 0 };
  }
  const categories = await loadCategories(ctx, tenantId);
  const resolveCategory = categoryResolver(categories, "stock");
  const specsByCategory = new Map<string, FieldSpec[]>();
  const stockRecordSpecs: FieldSpec[] = (await activeDefinitions(ctx, tenantId, "stockItems")).map((field) => ({
    key: field.key,
    label: field.label,
    fieldType: field.fieldType,
    required: field.required,
    allowedValues: field.allowedValues,
    isArchived: false,
  }));
  const resolveLocation = locationResolver(await loadLocations(ctx, tenantId));

  // First pass: check each row, and group rows by SKU.
  /** `reorderPoint: null` is the literal `default`: clear the item's own value. */
  type Fields = { name?: string; unit?: string; description?: string; category?: Doc<"categories">; reorderPoint?: number | null };
  type Group = { custom: Map<string, string>; recordCustom: Map<string, string>; sku: string; rows: number[]; fields: Fields; fieldRows: Partial<Record<keyof Fields, number>>; balances: Array<{ row: number; location: Doc<"locations">; quantity: number }> };
  const groups = new Map<string, Group>();
  const balanceRows = new Map<string, number>();
  const badSkus = new Set<string>();
  for (const row of table.rows) {
    const problems: ImportIssue[] = [];
    const flag = (column: string | null, message: string) => problems.push({ row: row.row, column, message });
    const rawSku = cell(row, "sku");
    const sku = rawSku ? canonicalSku(rawSku) : null;
    if (!rawSku) {
      flag("sku", "SKU is required.");
    } else if (!sku) {
      flag("sku", `${rawSku} is not a valid SKU. Use letters, numbers, and . _ / -, up to 40 characters.`);
    }
    const fields: Fields = {};
    const name = cell(row, "name");
    if (name !== undefined) {
      if (name.length > 80) flag("name", "Name must be 80 characters or fewer.");
      else fields.name = name;
    }
    const unit = cell(row, "unit");
    if (unit !== undefined) {
      if (unit.length > 20) flag("unit", "Unit must be 20 characters or fewer.");
      else fields.unit = unit;
    }
    const description = cell(row, "description");
    if (description !== undefined) {
      if (description.length > 400) flag("description", "Description must be 400 characters or fewer.");
      else fields.description = description;
    }
    const rawCategory = cell(row, "category");
    if (rawCategory) {
      const resolved = resolveCategory(rawCategory);
      if (resolved.ok) fields.category = resolved.value;
      else flag("category", resolved.message);
    }
    const rawReorder = cell(row, "reorder_point");
    if (rawReorder) {
      if (rawReorder.trim().toLowerCase() === "default") {
        fields.reorderPoint = null;
      } else {
        const parsed = parseImportWhole(rawReorder, 0, MAX_REORDER_POINT);
        if (parsed === null) flag("reorder_point", `${rawReorder} is not a whole number from 0 to ${MAX_REORDER_POINT}, or default.`);
        else fields.reorderPoint = parsed;
      }
    }
    const rawLocation = cell(row, "location");
    const rawQuantity = cell(row, "quantity");
    let location: Doc<"locations"> | undefined;
    let quantity: number | undefined;
    if (rawLocation) {
      const resolved = resolveLocation(rawLocation);
      if (resolved.ok) location = resolved.value;
      else flag("location", resolved.message);
    }
    if (rawQuantity) {
      const parsed = parseImportWhole(rawQuantity, 0, MAX_QTY);
      if (parsed === null) flag("quantity", `${rawQuantity} is not a whole number from 0 to ${MAX_QTY}.`);
      else quantity = parsed;
    }
    if (rawQuantity && !rawLocation) {
      flag("location", "A quantity needs a location.");
    }
    if (rawLocation && !rawQuantity) {
      flag("quantity", "Add the on-hand quantity for this location, or leave location blank.");
    }

    if (sku) {
      const group = groups.get(sku) ?? { custom: new Map<string, string>(), recordCustom: new Map<string, string>(), sku, rows: [], fields: {}, fieldRows: {}, balances: [] };
      groups.set(sku, group);
      group.rows.push(row.row);
      for (const [key, value] of Object.entries(row.custom)) {
        const trimmed = value.trim();
        if (!trimmed) continue;
        if (group.custom.has(key) && group.custom.get(key) !== trimmed) flag("field:" + key, "Conflicting values for " + sku);
        group.custom.set(key, trimmed);
      }
      for (const [key, value] of Object.entries(row.recordCustom ?? {})) {
        const trimmed = value.trim();
        if (!trimmed) continue;
        if (group.recordCustom.has(key) && group.recordCustom.get(key) !== trimmed) {
          flag(`${RECORD_FIELD_COLUMN_PREFIX}${key}`, `Conflicting values for ${sku}`);
        }
        group.recordCustom.set(key, trimmed);
      }
      for (const key of ["name", "unit", "description", "category", "reorderPoint"] as const) {
        const value = fields[key];
        if (value === undefined) continue;
        const prior = group.fields[key];
        const same = key === "category" ? (prior as Doc<"categories"> | undefined)?._id === (value as Doc<"categories">)._id : prior === value;
        if (prior !== undefined && !same) {
          const column = key === "reorderPoint" ? "reorder_point" : key;
          flag(column, `SKU ${sku} has a different ${column.replace("_", " ")} on row ${group.fieldRows[key]}.`);
        } else if (prior === undefined) {
          (group.fields as Record<string, unknown>)[key] = value;
          group.fieldRows[key] = row.row;
        }
      }
      if (location && quantity !== undefined) {
        const balanceKey = `${sku}\u0000${location._id}`;
        const other = balanceRows.get(balanceKey);
        if (other !== undefined) {
          flag("location", `SKU ${sku} at ${location.name} is also on row ${other}.`);
        } else {
          balanceRows.set(balanceKey, row.row);
          group.balances.push({ row: row.row, location, quantity });
        }
      }
      if (problems.length > 0) badSkus.add(sku);
    }
    issues.push(...problems);
  }

  // Second pass: compare each SKU with what is stored.
  for (const group of groups.values()) {
    const firstRow = group.rows[0]!;
    const existing = await ctx.db
      .query("stockItems")
      .withIndex("by_company_and_sku", (q) => q.eq("tenantId", tenantId).eq("sku", group.sku))
      .unique();
    if (existing?.isArchived) {
      issues.push({ row: firstRow, column: "sku", message: `Stock item ${group.sku} is archived. Restore it before importing.` });
      continue;
    }
    if (!existing && !group.fields.name) {
      issues.push({ row: firstRow, column: "name", message: `Name is required for new stock item ${group.sku}.` });
      continue;
    }
    if (badSkus.has(group.sku)) {
      continue;
    }
    const plan: StockItemPlan = { sku: group.sku, firstRow, existing, create: null, patch: {}, balances: [] };
    const itemChanges: string[] = [];
    if (existing) {
      const { name, unit, description, category, reorderPoint } = group.fields;
      if (name !== undefined && name !== existing.name) (plan.patch.name = name), itemChanges.push("name");
      if (unit !== undefined && unit !== existing.unit) (plan.patch.unit = unit), itemChanges.push("unit");
      if (description !== undefined && description !== existing.description) (plan.patch.description = description), itemChanges.push("description");
      if (category && category._id !== existing.categoryId) (plan.patch.categoryId = category._id), itemChanges.push("category");
      if (reorderPoint !== undefined && reorderPoint !== (existing.reorderPoint ?? null)) {
        // undefined in a patch unsets the field: back to the company default.
        plan.patch.reorderPoint = reorderPoint ?? undefined;
        itemChanges.push(reorderPoint === null ? "reorder point → default" : `reorder point → ${reorderPoint}`);
      }
    } else {
      plan.create = {
        name: group.fields.name!,
        unit: group.fields.unit ?? "each",
        ...(group.fields.description ? { description: group.fields.description } : {}),
        ...(group.fields.category ? { categoryId: group.fields.category._id } : {}),
        ...(typeof group.fields.reorderPoint === "number" ? { reorderPoint: group.fields.reorderPoint } : {}),
      };
    }
    if (!existing || plan.patch.categoryId || group.custom.size) {
      const category = group.fields.category ?? categories.find(c => c._id === existing?.categoryId);
      if (category?.kind === "stock") {
        let specs = specsByCategory.get(category._id);
        if (!specs) {
          specs = await loadFields(ctx, category);
          specsByCategory.set(category._id, specs);
        }
        const drafts = customDrafts(specs, [...group.custom], category, (column, message) =>
          issues.push({ row: firstRow, column, message }));
        if (!drafts) continue;
        const kept = (existing?.categoryId === category._id ? existing.customFields ?? [] : [])
          .filter(f => !group.custom.has(f.key) && specs.some(spec => !spec.isArchived && spec.key === f.key));
        const checked = validateCustomFields(specs, [...kept, ...drafts]);
        if (!checked.ok) {
          issues.push({ row: firstRow, column: null, message: checked.error });
          continue;
        }
        if (plan.create) plan.create.customFields = checked.values;
        else if (!sameCustomFields(existing?.customFields ?? [], checked.values)) {
          plan.patch.customFields = checked.values;
          itemChanges.push("custom fields");
        }
      } else if (group.custom.size) {
        issues.push({ row: firstRow, column: "category", message: "Choose a stock category for category fields." });
        continue;
      } else if (plan.patch.categoryId) {
        plan.patch.customFields = undefined;
      }
    }
    if (group.recordCustom.size > 0) {
      const drafts = fieldDrafts(
        stockRecordSpecs,
        [...group.recordCustom],
        RECORD_FIELD_COLUMN_PREFIX,
        (key) => `Stock items have no custom field ${key}.`,
        (column, message) => issues.push({ row: firstRow, column, message }),
      );
      if (!drafts) continue;
      const kept = (existing?.recordFields ?? []).filter(
        (f) => !group.recordCustom.has(f.key) && stockRecordSpecs.some((spec) => !spec.isArchived && spec.key === f.key),
      );
      const checked = validateCustomFields(stockRecordSpecs, [...kept, ...drafts]);
      if (!checked.ok) {
        issues.push({ row: firstRow, column: null, message: checked.error });
        continue;
      }
      if (plan.create) plan.create.recordFields = checked.values;
      else if (!sameCustomFields(existing?.recordFields ?? [], checked.values)) {
        plan.patch.recordFields = checked.values;
        itemChanges.push("record fields");
      }
    }
    const balanceChanges = new Map<number, string>();
    for (const balance of group.balances) {
      const from = existing ? await onHand(ctx, tenantId, existing._id, balance.location._id) : 0;
      plan.balances.push({ row: balance.row, location: balance.location, from, to: balance.quantity });
      if (from !== balance.quantity) {
        balanceChanges.set(balance.row, `on hand ${from} → ${balance.quantity} at ${balance.location.code ?? balance.location.name}`);
      }
    }
    items.push(plan);
    for (const row of group.rows) {
      const changes = [...(row === firstRow ? itemChanges : [])];
      const balanceChange = balanceChanges.get(row);
      if (balanceChange) changes.push(balanceChange);
      const action = !existing && row === firstRow ? "create" : changes.length > 0 ? "update" : "unchanged";
      results.push({ row, key: group.sku, action, changes: !existing && row === firstRow ? ["new item", ...changes] : changes });
    }
  }
  results.sort((a, b) => a.row - b.row);
  return { issues, results, items, rowCount: table.rows.length };
}

async function onHand(ctx: Reader, tenantId: TenantId, stockItemId: Id<"stockItems">, locationId: Id<"locations">) {
  const row = await ctx.db
    .query("stockBalances")
    .withIndex("by_company_item_location", (q) =>
      q.eq("tenantId", tenantId).eq("stockItemId", stockItemId).eq("locationId", locationId),
    )
    .unique();
  return row?.quantity ?? 0;
}
