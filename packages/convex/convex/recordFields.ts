import { customFieldCell, stockSearchText, validateCustomFields, validateFieldKey, type CustomFieldDraft } from "@itam/shared";
import { v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { loadFields } from "./assets";
import { requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { requireFeature } from "./lib/features";
import { requireAnyScoped, inScope } from "./lib/locationScope";
import { itemBalances } from "./lib/stockBalances";
import { customFieldValue, fieldType, recordKind } from "./validators";

type Kind = Infer<typeof recordKind>;
type Reader = QueryCtx | MutationCtx;

async function accessFor(ctx: Reader, kind: Kind) {
  const access = kind === "contracts" || kind === "softwareLicenses"
    ? await requireFeature(ctx, kind === "contracts" ? "contracts" : "licenses", "assets.read")
    : kind === "stockItems"
      ? await requireFeature(ctx, "inventory", "inventory.read")
      : await requireAnyScoped(
          ctx,
          kind === "assetModels"
            ? ["assets.read"]
            : kind === "users" || kind === "directoryPeople"
              ? ["people.read"]
              : ["assets.read", "inventory.read"],
        );
  // Shared company-wide records (`stockItems`, `assetModels`, `categories`, `contracts`, `softwareLicenses`) require unscoped access to edit (#66).
  const canEdit = kind === "users" || kind === "directoryPeople"
    ? access.permissions.includes("admin.access")
    : kind === "stockItems"
      ? access.scope.all && access.permissions.includes("inventory.write")
      : kind === "assetModels"
        ? access.scope.all && access.permissions.includes("assets.write")
        : kind === "locations"
          ? access.permissions.includes("assets.write") || access.permissions.includes("inventory.write")
          : access.scope.all &&
            (access.permissions.includes("assets.write") ||
              (kind === "categories" && access.permissions.includes("inventory.write")));
  return { ...access, canEdit };
}

type Access = Awaited<ReturnType<typeof accessFor>>;

function isArchivedRow(row: Doc<Kind>) {
  return "excluded" in row ? row.excluded : row.isArchived;
}

function canEditRow(access: Access, kind: Kind, row: Doc<Kind>) {
  if (!access.canEdit || isArchivedRow(row)) return false;
  if (kind === "categories") {
    const category = row as Doc<"categories">;
    return category.kind === "stock"
      ? access.permissions.includes("assets.write") || access.permissions.includes("inventory.write")
      : access.permissions.includes("assets.write");
  }
  return true;
}

async function definitions(ctx: Reader, tenantId: Id<"tenants">, kind: Kind) {
  return ctx.db.query("recordFieldDefinitions")
    .withIndex("by_company_kind", (q) => q.eq("tenantId", tenantId).eq("kind", kind)).take(41);
}

export async function activeDefinitions(ctx: Reader, tenantId: Id<"tenants">, kind: Kind) {
  return (await definitions(ctx, tenantId, kind)).filter((f) => !f.isArchived)
    .map(({ key, label, fieldType, required, allowedValues }) =>
      ({ key, label, fieldType, required, allowedValues, isArchived: false, defaultJson: null }));
}

export const settings = query({
  args: { kind: recordKind },
  handler: async (ctx, { kind }) => {
    const access = await requirePermission(ctx, "admin.access");
    return activeDefinitions(ctx, access.company._id, kind);
  },
});

export const define = mutation({
  args: { kind: recordKind, key: v.string(), label: v.string(), fieldType, required: v.boolean(), allowedValues: v.array(v.string()) },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const fields = await definitions(ctx, tenantId, args.kind);
    const label = args.label.trim();
    if (!validateFieldKey(args.key) || !label || label.length > 80) throw itamError("BAD_REQUEST", "Check the field key and label.");
    if (fields.some((f) => f.key === args.key)) throw itamError("BAD_REQUEST", "That field key is already used or archived.");
    if (fields.length >= 40) throw itamError("BAD_REQUEST", "This record type has reached its 40-field limit.");
    const allowedValues = args.fieldType === "select" ? [...new Set(args.allowedValues.map((value) => value.trim()).filter(Boolean))] : [];
    if (args.fieldType === "select" && (!allowedValues.length || allowedValues.length > 30 || allowedValues.some((value) => value.length > 100))) {
      throw itamError("BAD_REQUEST", "Use 1–30 options of at most 100 characters each.");
    }
    const entityId = await ctx.db.insert("recordFieldDefinitions", { ...args, tenantId, label, allowedValues, isArchived: false });
    await writeAudit(ctx, { tenantId, actorUserId: access.user._id, action: "catalog.field_created", entityTable: "recordFieldDefinitions", entityId });
  },
});

export const archive = mutation({
  args: { kind: recordKind, key: v.string() },
  handler: async (ctx, { kind, key }) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const field = (await definitions(ctx, tenantId, kind)).find((f) => f.key === key && !f.isArchived);
    if (!field) throw itamError("NOT_FOUND", "Field not found.");
    await ctx.db.patch(field._id, { isArchived: true });
    await writeAudit(ctx, { tenantId, actorUserId: access.user._id, action: "catalog.field_archived", entityTable: "recordFieldDefinitions", entityId: field._id });
  },
});

async function visible(ctx: Reader, access: Access, kind: Kind, row: Doc<Kind>, allowArchived = false) {
  if (row.tenantId !== access.company._id) return false;
  if (!allowArchived && isArchivedRow(row)) return false;
  if (kind === "locations") return inScope(access.scope, row._id as Id<"locations">);
  if (kind === "assetModels") return access.scope.all;
  if (kind === "stockItems" && !access.scope.all) {
    const balances = (await itemBalances(ctx, row._id as Id<"stockItems">)).filter((b) => b.tenantId === row.tenantId);
    return !balances.length || balances.some((b) => inScope(access.scope, b.locationId));
  }
  return true;
}

async function record(ctx: Reader, access: Access, kind: Kind, id: string) {
  const normalized = ctx.db.normalizeId(kind, id);
  const row = normalized && await ctx.db.get(normalized);
  if (!row || !await visible(ctx, access, kind, row)) throw itamError("NOT_FOUND", "Record not found.");
  return row;
}

function present(row: Doc<Kind>, keys: Set<string>, subtitle?: string | null) {
  return {
    id: row._id,
    name: "displayName" in row ? row.displayName : row.name,
    ...(subtitle ? { subtitle } : {}),
    values: (row.recordFields ?? []).filter((f) => keys.has(f.key)),
  };
}

// Existing assets store make and model as strings. Resolve the shared record
// from the authorized asset, so importing a new asset requires no backfill.
async function modelForAsset(ctx: Reader, access: Access, assetId: Id<"assets">, allowArchived = false) {
  const asset = await ctx.db.get(assetId);
  if (
    !asset ||
    asset.tenantId !== access.company._id ||
    (!allowArchived && asset.isArchived) ||
    !asset.model?.trim() ||
    !inScope(access.scope, asset.locationId)
  ) {
    return null;
  }
  const { tenantId, categoryId } = asset;
  const parts = [asset.make ?? "", asset.model].map((value) => value.trim());
  const modelKey = JSON.stringify(parts.map((value) => value.toLowerCase()));
  const existing = await ctx.db.query("assetModels").withIndex("by_company_category_model", (q) =>
    q.eq("tenantId", tenantId).eq("categoryId", categoryId).eq("modelKey", modelKey)).unique();
  return {
    asset,
    existing,
    identity: { tenantId, categoryId, modelKey, name: parts.filter(Boolean).join(" "), isArchived: false },
  };
}

export const get = query({
  args: { kind: recordKind, id: v.string() },
  handler: async (ctx, { kind, id }) => {
    const access = await accessFor(ctx, kind);
    const fields = await activeDefinitions(ctx, access.company._id, kind);
    if (!fields.length) return null;
    const assetId = kind === "assetModels" && ctx.db.normalizeId("assets", id);
    if (assetId) {
      const model = await modelForAsset(ctx, access, assetId, true);
      if (!model || model.existing?.isArchived) return null;
      const keys = new Set(fields.map((f) => f.key));
      return {
        fields,
        canEdit: access.canEdit && !model.asset.isArchived,
        id,
        name: model.identity.name,
        values: (model.existing?.recordFields ?? []).filter((f) => keys.has(f.key)),
      };
    }
    const normalized = ctx.db.normalizeId(kind, id);
    const row = normalized && await ctx.db.get(normalized);
    if (!row || !await visible(ctx, access, kind, row, true)) return null;
    return { fields, canEdit: canEditRow(access, kind, row), ...present(row, new Set(fields.map((f) => f.key))) };
  },
});

async function stockSpecs(ctx: Reader, tenantId: Id<"tenants">, kind: Kind, categoryId: Id<"categories">) {
  const category = await ctx.db.get(categoryId);
  if (kind !== "stockItems" || !category || category.tenantId !== tenantId || category.kind !== "stock" || category.isArchived) {
    throw itamError("NOT_FOUND", "Stock category not found.");
  }
  return (await loadFields(ctx, category)).filter((f) => !f.isArchived);
}

export const report = query({
  args: { kind: recordKind, categoryId: v.optional(v.id("categories")), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { kind, cursor, categoryId }) => {
    const access = await accessFor(ctx, kind);
    const tenantId = access.company._id;
    const fields = categoryId
      ? (await stockSpecs(ctx, tenantId, kind, categoryId)).map((f) => ({
          ...f, allowedValues: f.allowedValues ?? [], defaultJson: f.defaultJson ?? null,
        }))
      : await activeDefinitions(ctx, tenantId, kind);
    if (kind === "assetModels" && !access.scope.all) {
      return { fields, rows: [], canEdit: false, cursor: null };
    }
    const keys = new Set(fields.map((f) => f.key));
    const opts = { numItems: 50, cursor };
    const page = categoryId
      ? await ctx.db.query("stockItems").withIndex("by_company_category_archived", (q) =>
          q.eq("tenantId", tenantId).eq("categoryId", categoryId).eq("isArchived", false)).paginate(opts)
      : kind === "users"
        ? await ctx.db.query("users").withIndex("by_tenant_archived_and_lifecycle", (q) =>
            q.eq("tenantId", tenantId).eq("isArchived", false)).paginate(opts)
        : kind === "directoryPeople"
          ? await ctx.db.query("directoryPeople").withIndex("by_tenant", (q) => q.eq("tenantId", tenantId)).paginate(opts)
          : await ctx.db.query(kind).withIndex("by_company_and_archived", (q) =>
              q.eq("tenantId", tenantId).eq("isArchived", false)).paginate(opts);
    const categoryNames = new Map<Id<"categories">, string>();
    const rows = [];
    for (const row of page.page) {
      if (!await visible(ctx, access, kind, row)) continue;
      let subtitle: string | null = null;
      if (kind === "assetModels") {
        const modelRow = row as Doc<"assetModels">;
        if (!categoryNames.has(modelRow.categoryId)) {
          const category = await ctx.db.get(modelRow.categoryId);
          categoryNames.set(modelRow.categoryId, category && category.tenantId === tenantId ? category.name : "");
        }
        subtitle = categoryNames.get(modelRow.categoryId) || null;
      }
      const entry = present(row, keys, subtitle);
      if (categoryId) entry.values = ("customFields" in row ? row.customFields ?? [] : []).filter((f) => keys.has(f.key));
      rows.push(entry);
    }
    return { fields, rows, canEdit: access.canEdit, cursor: page.isDone ? null : page.continueCursor };
  },
});

export const save = mutation({
  args: { kind: recordKind, categoryId: v.optional(v.id("categories")), rows: v.array(v.object({ id: v.string(), values: v.array(customFieldValue) })) },
  handler: async (ctx, { kind, rows, categoryId }) => {
    const access = await accessFor(ctx, kind);
    if (!access.canEdit) throw itamError("FORBIDDEN", "You cannot edit these fields.");
    if (!rows.length || rows.length > 100 || new Set(rows.map((r) => r.id)).size !== rows.length) {
      throw itamError("BAD_REQUEST", "Supply 1–100 distinct records.");
    }
    const tenantId = access.company._id;
    const fields = categoryId ? await stockSpecs(ctx, tenantId, kind, categoryId) : await definitions(ctx, tenantId, kind);
    const now = Date.now();
    for (const input of rows) {
      let id = input.id;
      const assetId = kind === "assetModels" && ctx.db.normalizeId("assets", id);
      if (assetId) {
        const model = await modelForAsset(ctx, access, assetId);
        if (!model) throw itamError("NOT_FOUND", "Asset model not found.");
        id = model.existing?._id ?? await ctx.db.insert("assetModels", model.identity);
      }
      const row = await record(ctx, access, kind, id);
      if (!canEditRow(access, kind, row)) {
        throw itamError("FORBIDDEN", "You cannot edit these fields.");
      }
      const checked = validateCustomFields(fields, input.values);
      if (!checked.ok) throw itamError("BAD_REQUEST", checked.error);
      if (categoryId) {
        if (!("sku" in row) || row.categoryId !== categoryId) throw itamError("BAD_REQUEST", "Stock category mismatch.");
        const stockRow = row as Doc<"stockItems">;
        await ctx.db.patch(stockRow._id, {
          customFields: checked.values,
          searchText: stockSearchText({
            sku: stockRow.sku,
            name: stockRow.name,
            description: stockRow.description,
            extraFields: stockRow.extraFields,
            customFields: checked.values,
            recordFields: stockRow.recordFields,
          }),
          updatedAt: now,
        });
      } else if (kind === "stockItems") {
        const stockRow = row as Doc<"stockItems">;
        await ctx.db.patch(stockRow._id, {
          recordFields: checked.values,
          searchText: stockSearchText({
            sku: stockRow.sku,
            name: stockRow.name,
            description: stockRow.description,
            extraFields: stockRow.extraFields,
            customFields: stockRow.customFields,
            recordFields: checked.values,
          }),
          updatedAt: now,
        });
      } else if (kind === "assetModels") {
        await ctx.db.patch(row._id, { recordFields: checked.values });
      } else {
        await ctx.db.patch(row._id, { recordFields: checked.values, updatedAt: now });
      }
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "catalog.record_fields_updated",
        entityTable: kind,
        entityId: row._id,
        afterJson: JSON.stringify(checked.values.map((f) => f.key)),
      });
    }
  },
});

export function parseFieldValue(valueJson: string): unknown {
  try {
    return JSON.parse(valueJson) as unknown;
  } catch {
    return valueJson;
  }
}

export async function apiFields(ctx: Reader, tenantId: Id<"tenants">, kind: Kind) {
  const keys = new Set((await activeDefinitions(ctx, tenantId, kind)).map((f) => f.key));
  return (values: CustomFieldDraft[] = []) =>
    Object.fromEntries(values.filter((f) => keys.has(f.key)).map((f) => [f.key, parseFieldValue(f.valueJson)]));
}

export async function exportFieldEntries(ctx: Reader, tenantId: Id<"tenants">, kind: Kind, keyPrefix = "") {
  const keys = new Set((await activeDefinitions(ctx, tenantId, kind)).map((f) => f.key));
  return (values: CustomFieldDraft[] = []) =>
    values
      .filter((f) => keys.has(f.key))
      .map((f) => ({ key: `${keyPrefix}${f.key}`, value: customFieldCell(f.valueJson) }));
}
