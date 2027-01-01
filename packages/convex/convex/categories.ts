import { slugifyName, validateFieldKey, type CategoryKind } from "@itam/shared";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { requireAnyPermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { assertUnscoped, denialFor, requireAnyScoped, requireScoped } from "./lib/locationScope";
import { categoryKind, fieldType } from "./validators";

async function requireCategoryWrite(ctx: MutationCtx, kind: CategoryKind) {
  const access =
    kind === "stock"
      ? await requireAnyScoped(ctx, ["assets.write", "inventory.write"])
      : await requireScoped(ctx, "assets.write");
  assertUnscoped(access.scope, denialFor(access, "catalog.category_write"), "Editing categories");
  return access;
}

const CATEGORY_LIST_CAP = 500;

export const list = query({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.read", "inventory.read"]);
    const rows = await ctx.db
      .query("categories")
      .withIndex("by_company_and_archived", (q) =>
        q.eq("tenantId", access.company._id).eq("isArchived", false),
      )
      .take(CATEGORY_LIST_CAP + 1);
    let archived: typeof rows = [];
    if (args.includeArchived) {
      archived = await ctx.db
        .query("categories")
        .withIndex("by_company_and_archived", (q) =>
          q.eq("tenantId", access.company._id).eq("isArchived", true),
        )
        .take(CATEGORY_LIST_CAP + 1);
    }
    const combined = [...rows, ...archived]
      .sort((left, right) => Number(left.isArchived) - Number(right.isArchived) || left.name.localeCompare(right.name))
      .slice(0, CATEGORY_LIST_CAP);
    return {
      categories: combined.map(summarize),
      capped: rows.length > CATEGORY_LIST_CAP || archived.length > CATEGORY_LIST_CAP,
    };
  },
});

export const get = query({
  args: { categoryId: v.id("categories") },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.read", "inventory.read"]);
    const category = await requireCompanyDoc(
      await ctx.db.get(args.categoryId),
      access.company._id,
      "Category was not found.",
    );
    const fields = await ctx.db
      .query("categoryFields")
      .withIndex("by_category", (q) => q.eq("categoryId", category._id))
      .take(200);
    const visible = fields.filter((field) => field.tenantId === category.tenantId);
    visible.sort((left, right) => left.sortOrder - right.sortOrder);
    return {
      ...summarize(category),
      fields: visible.map((field) => ({
        id: field._id,
        key: field.key,
        label: field.label,
        fieldType: field.fieldType,
        required: field.required,
        allowedValues: field.allowedValues ?? [],
        defaultJson: field.defaultJson ?? null,
        validationJson: field.validationJson ?? null,
        sortOrder: field.sortOrder,
        isArchived: field.isArchived,
      })),
    };
  },
});

export const create = mutation({
  args: {
    name: v.string(),
    kind: categoryKind,
    description: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const name = cleanName(args.name);
    const access = await requireCategoryWrite(ctx, args.kind);
    const slug = await uniqueSlug(ctx, access.company._id, slugifyName(name));
    const now = Date.now();
    const categoryId = await ctx.db.insert("categories", {
      tenantId: access.company._id,
      name,
      slug,
      kind: args.kind,
      ...(args.description?.trim() ? { description: args.description.trim() } : {}),
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.category_created",
      entityTable: "categories",
      entityId: categoryId,
      afterJson: JSON.stringify({ name, slug, kind: args.kind }),
    });
    return { categoryId };
  },
});

export const update = mutation({
  args: {
    categoryId: v.id("categories"),
    name: v.string(),
    kind: categoryKind,
    description: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const name = cleanName(args.name);
    const existing = await ctx.db.get(args.categoryId);
    const access = await requireCategoryWrite(ctx, args.kind);
    const category = await requireCompanyDoc(existing, access.company._id, "Category was not found.");
    if (category.isArchived) {
      throw itamError("BAD_REQUEST", "Restore the category before editing it.");
    }
    await assertKindChange(ctx, category._id, category.kind, args.kind);
    const now = Date.now();
    await ctx.db.patch(category._id, {
      name,
      kind: args.kind,
      description: args.description?.trim() || undefined,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.category_updated",
      entityTable: "categories",
      entityId: category._id,
      beforeJson: JSON.stringify({ name: category.name, kind: category.kind }),
      afterJson: JSON.stringify({ name, kind: args.kind }),
    });
    return { categoryId: category._id };
  },
});

export const archive = mutation({
  args: { categoryId: v.id("categories") },
  handler: async (ctx, args) => {
    const existing = await ctx.db.get(args.categoryId);
    if (!existing) {
      throw itamError("NOT_FOUND", "Category was not found.");
    }
    const access = await requireCategoryWrite(ctx, existing.kind);
    const category = await requireCompanyDoc(existing, access.company._id, "Category was not found.");
    await assertCategoryUnused(ctx, category._id);
    const now = Date.now();
    await ctx.db.patch(category._id, { isArchived: true, archivedAt: now, updatedAt: now });
    const fields = await ctx.db
      .query("categoryFields")
      .withIndex("by_category", (q) => q.eq("categoryId", category._id))
      .take(40);
    for (const field of fields) {
      if (field.tenantId === category.tenantId && !field.isArchived) {
        await ctx.db.patch(field._id, { isArchived: true, archivedAt: now });
      }
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.category_archived",
      entityTable: "categories",
      entityId: category._id,
    });
    return { categoryId: category._id };
  },
});

export const createField = mutation({
  args: {
    categoryId: v.id("categories"),
    key: v.string(),
    label: v.string(),
    fieldType,
    required: v.boolean(),
    allowedValues: v.optional(v.array(v.string())),
    defaultJson: v.optional(v.string()),
    validationJson: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db.get(args.categoryId);
    if (!existing) {
      throw itamError("NOT_FOUND", "Category was not found.");
    }
    const access = await requireCategoryWrite(ctx, existing.kind);
    const category = await requireCompanyDoc(
      existing,
      access.company._id,
      "Category was not found.",
    );
    const key = args.key.trim();
    if (!validateFieldKey(key)) {
      throw itamError("BAD_REQUEST", "Field keys use lowercase letters, numbers, and underscores.");
    }
    const label = args.label.trim();
    if (label.length < 1 || label.length > 80) {
      throw itamError("BAD_REQUEST", "Field label must be 1–80 characters.");
    }
    const duplicate = await ctx.db
      .query("categoryFields")
      .withIndex("by_company_category_key", (q) =>
        q.eq("tenantId", category.tenantId).eq("categoryId", category._id).eq("key", key),
      )
      .unique();
    if (duplicate) {
      throw itamError("BAD_REQUEST", "That field key already exists on this category.");
    }
    const allowedValues = args.fieldType === "select" ? cleanAllowed(args.allowedValues ?? []) : undefined;
    if (args.fieldType === "select" && (!allowedValues || allowedValues.length < 1)) {
      throw itamError("BAD_REQUEST", "Select fields need at least one allowed value.");
    }
    const siblings = await ctx.db
      .query("categoryFields")
      .withIndex("by_category", (q) => q.eq("categoryId", category._id))
      .take(41);
    if (siblings.length >= 40) {
      throw itamError("BAD_REQUEST", "This category has reached its 40-field limit.");
    }
    const fieldId = await ctx.db.insert("categoryFields", {
      tenantId: category.tenantId,
      categoryId: category._id,
      key,
      label,
      fieldType: args.fieldType,
      required: args.required,
      ...(allowedValues ? { allowedValues } : {}),
      ...(args.defaultJson?.trim() ? { defaultJson: args.defaultJson.trim() } : {}),
      ...(args.validationJson?.trim() ? { validationJson: args.validationJson.trim() } : {}),
      sortOrder: siblings.length,
      isArchived: false,
    });
    await writeAudit(ctx, {
      tenantId: category.tenantId,
      actorUserId: access.user._id,
      action: "catalog.field_created",
      entityTable: "categoryFields",
      entityId: fieldId,
      afterJson: JSON.stringify({ categoryId: category._id, key, fieldType: args.fieldType }),
    });
    return { fieldId };
  },
});

export const archiveField = mutation({
  args: { fieldId: v.id("categoryFields") },
  handler: async (ctx, args) => {
    const existingField = await ctx.db.get(args.fieldId);
    if (!existingField) {
      throw itamError("NOT_FOUND", "Field was not found.");
    }
    const category = await ctx.db.get(existingField.categoryId);
    const access = await requireCategoryWrite(ctx, category?.kind ?? "asset");
    const field = await requireCompanyDoc(
      existingField,
      access.company._id,
      "Field was not found.",
    );
    await ctx.db.patch(field._id, { isArchived: true, archivedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.field_archived",
      entityTable: "categoryFields",
      entityId: field._id,
    });
    return { fieldId: field._id };
  },
});

function summarize(category: {
  _id: Id<"categories">;
  name: string;
  slug: string;
  description?: string;
  kind: CategoryKind;
  isArchived: boolean;
}) {
  return {
    id: category._id,
    name: category.name,
    slug: category.slug,
    description: category.description ?? null,
    kind: category.kind,
    isArchived: category.isArchived,
  };
}

function cleanName(name: string) {
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 80) {
    throw itamError("BAD_REQUEST", "Category name must be 2–80 characters.");
  }
  return trimmed;
}

function cleanAllowed(values: string[]) {
  const cleaned = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  if (cleaned.length > 30) {
    throw itamError("BAD_REQUEST", "Select fields can list at most 30 values.");
  }
  return cleaned;
}

async function uniqueSlug(ctx: MutationCtx, tenantId: Id<"tenants">, base: string) {
  let slug = base;
  let suffix = 2;
  while (
    await ctx.db
      .query("categories")
      .withIndex("by_company_and_slug", (q) => q.eq("tenantId", tenantId).eq("slug", slug))
      .unique()
  ) {
    slug = `${base}-${suffix}`;
    suffix += 1;
    if (suffix > 40) {
      throw itamError("BAD_REQUEST", "A unique category slug could not be reserved.");
    }
  }
  return slug;
}

async function assertKindChange(
  ctx: MutationCtx,
  categoryId: Id<"categories">,
  from: CategoryKind,
  to: CategoryKind,
) {
  if (from === to) {
    return;
  }
  if (from !== "stock" && to === "stock") {
    const category = await ctx.db.get(categoryId);
    if (!category) {
      return;
    }
    const activeAsset = await ctx.db
      .query("assets")
      .withIndex("by_company_category_available", (q) =>
        q.eq("tenantId", category.tenantId).eq("categoryId", categoryId).eq("isArchived", false),
      )
      .first();
    if (activeAsset) {
      throw itamError("BAD_REQUEST", "This category still has assets.");
    }
  }
}

async function assertCategoryUnused(ctx: MutationCtx, categoryId: Id<"categories">) {
  const category = await ctx.db.get(categoryId);
  if (!category) {
    return;
  }
  const activeAsset = await ctx.db
    .query("assets")
    .withIndex("by_company_category_available", (q) =>
      q.eq("tenantId", category.tenantId).eq("categoryId", categoryId).eq("isArchived", false),
    )
    .first();
  if (activeAsset) {
    throw itamError("BAD_REQUEST", "Archive or move the assets in this category first.");
  }
  const activeStock = await ctx.db
    .query("stockItems")
    .withIndex("by_company_category_archived", (q) =>
      q.eq("tenantId", category.tenantId).eq("categoryId", categoryId).eq("isArchived", false),
    )
    .first();
  if (activeStock) {
    throw itamError("BAD_REQUEST", "Archive or move the stock items in this category first.");
  }
}
