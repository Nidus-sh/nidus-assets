/**
 * Category templates: the built-in ones (shared `categoryTemplates.ts`) and a
 * company's own (`categoryTemplates` table). Applying one creates a category
 * with its fields, or adds the missing fields to a category that already has
 * that name. Nothing stays linked afterwards.
 *
 * Reading needs `assets.read` or `inventory.read`; changing a company template
 * or applying one needs `assets.write` (stock-only templates also accept
 * `inventory.write`, like creating a stock category). A template's
 * depreciation life is applied only for callers with `admin.access`, the
 * permission that sets a category's life on Admin → Finance.
 */
import {
  BUILTIN_TEMPLATES,
  COMPANY_TEMPLATES_MAX,
  builtinTemplate,
  checkTemplate,
  readTemplateFile,
  slugifyName,
  type CategoryKind,
  type TemplateDraft,
  type TemplateField,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requireAnyPermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { assertUnscoped, denialFor, loadLocationScope, requireAnyScoped, requireScoped } from "./lib/locationScope";
import { categoryKind, fieldType } from "./validators";

type Reader = QueryCtx | MutationCtx;

const templateField = v.object({
  key: v.string(),
  label: v.string(),
  fieldType,
  required: v.optional(v.boolean()),
  allowedValues: v.optional(v.array(v.string())),
});

const draftArgs = {
  name: v.string(),
  description: v.optional(v.union(v.string(), v.null())),
  kind: categoryKind,
  depreciationMonths: v.optional(v.union(v.number(), v.null())),
  fields: v.array(templateField),
};

/** Either a built-in (`builtin:<key>`) or one of the company's templates. */
const sourceArgs = {
  builtinKey: v.optional(v.string()),
  templateId: v.optional(v.id("categoryTemplates")),
};

function present(row: Doc<"categoryTemplates">) {
  return {
    id: row._id,
    name: row.name,
    description: row.description ?? null,
    kind: row.kind,
    depreciationMonths: row.depreciationMonths ?? null,
    fields: row.fields,
    updatedAt: row.updatedAt,
  };
}

function cleaned(draft: TemplateDraft) {
  const checked = checkTemplate(draft);
  if (!checked.ok) throw itamError("BAD_REQUEST", checked.error);
  return checked.value;
}

function stored(draft: TemplateDraft) {
  return {
    name: draft.name,
    description: draft.description ?? undefined,
    kind: draft.kind,
    depreciationMonths: draft.depreciationMonths ?? undefined,
    fields: draft.fields.map((field) => ({
      key: field.key,
      label: field.label,
      fieldType: field.fieldType,
      required: field.required === true,
      ...(field.allowedValues ? { allowedValues: field.allowedValues } : {}),
    })),
  };
}

async function activeTemplates(ctx: Reader, tenantId: Id<"tenants">) {
  return await ctx.db
    .query("categoryTemplates")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(COMPANY_TEMPLATES_MAX + 1);
}

async function resolveSource(ctx: Reader, tenantId: Id<"tenants">, args: { builtinKey?: string; templateId?: Id<"categoryTemplates"> }) {
  if (args.builtinKey && args.templateId) throw itamError("BAD_REQUEST", "Pick one template.");
  if (args.builtinKey) {
    const builtin = builtinTemplate(args.builtinKey);
    if (!builtin) throw itamError("NOT_FOUND", "Template was not found.");
    return { label: builtin.key, draft: builtin as TemplateDraft };
  }
  if (args.templateId) {
    const row = await requireCompanyDoc(await ctx.db.get(args.templateId), tenantId, "Template was not found.");
    if (row.isArchived) throw itamError("NOT_FOUND", "Template was not found.");
    return { label: row._id as string, draft: { ...row, description: row.description ?? null } as TemplateDraft };
  }
  throw itamError("BAD_REQUEST", "Pick a template.");
}

/** An active category with this name (case-insensitive), if any. */
async function categoryNamed(ctx: Reader, tenantId: Id<"tenants">, name: string) {
  const wanted = name.trim().toLowerCase();
  const rows = await ctx.db
    .query("categories")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  return rows.find((row) => row.name.trim().toLowerCase() === wanted) ?? null;
}

async function fieldsOf(ctx: Reader, category: Doc<"categories">) {
  const rows = await ctx.db
    .query("categoryFields")
    .withIndex("by_category", (q) => q.eq("categoryId", category._id))
    .take(40);
  return rows.filter((row) => row.tenantId === category.tenantId);
}

async function requireApply(ctx: MutationCtx, kind: CategoryKind) {
  const access =
    kind === "stock"
      ? await requireAnyScoped(ctx, ["assets.write", "inventory.write"])
      : await requireScoped(ctx, "assets.write");
  assertUnscoped(access.scope, denialFor(access, "catalog.template_applied"), "Applying category templates");
  return access;
}

async function requireTemplateWrite(ctx: MutationCtx, action: string) {
  const access = await requireScoped(ctx, "assets.write");
  assertUnscoped(access.scope, denialFor(access, action), "Editing category templates");
  return access;
}

/** Built-in templates and the company's own. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireAnyPermission(ctx, ["assets.read", "inventory.read"]);
    const scope = await loadLocationScope(ctx, access);
    const rows = await activeTemplates(ctx, access.company._id);
    return {
      builtins: BUILTIN_TEMPLATES,
      company: rows.slice(0, COMPANY_TEMPLATES_MAX).map(present).sort((a, b) => a.name.localeCompare(b.name)),
      canEdit: scope.all && access.permissions.includes("assets.write"),
    };
  },
});

/** One company template; null once it is deleted (an open editor then says so instead of failing). */
export const get = query({
  args: { templateId: v.id("categoryTemplates") },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.read", "inventory.read"]);
    const scope = await loadLocationScope(ctx, access);
    const row = await requireCompanyDoc(await ctx.db.get(args.templateId), access.company._id, "Template was not found.");
    if (row.isArchived) return null;
    return { ...present(row), canEdit: scope.all && access.permissions.includes("assets.write") };
  },
});

/**
 * What applying would do: create a category, or add fields to the active
 * category that already has the name.
 */
export const applyPlan = query({
  args: { ...sourceArgs, name: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireAnyPermission(ctx, ["assets.read", "inventory.read"]);
    const tenantId = access.company._id;
    const { draft } = await resolveSource(ctx, tenantId, args);
    const name = args.name?.trim() || draft.name;
    const existing = await categoryNamed(ctx, tenantId, name);
    if (!existing) return { existing: null, missingFields: draft.fields.map((field) => field.key) };
    const have = new Set((await fieldsOf(ctx, existing)).filter((row) => !row.isArchived).map((row) => row.key));
    return {
      existing: { id: existing._id, name: existing.name, kind: existing.kind },
      missingFields: draft.fields.filter((field) => !have.has(field.key)).map((field) => field.key),
    };
  },
});

/**
 * Creates a category from a template, or with `mergeIntoCategoryId` adds the
 * template's missing fields to that category. Audit: `catalog.template_applied`.
 */
export const apply = mutation({
  args: { ...sourceArgs, name: v.optional(v.string()), mergeIntoCategoryId: v.optional(v.id("categories")) },
  handler: async (ctx, args) => {
    const preview = await requireAnyPermission(ctx, ["assets.read", "inventory.read"]);
    const source = await resolveSource(ctx, preview.company._id, args);
    const draft = cleaned(source.draft);
    const access = await requireApply(ctx, draft.kind);
    const tenantId = access.company._id;
    const now = Date.now();

    let category: Doc<"categories">;
    let created = false;
    if (args.mergeIntoCategoryId) {
      category = await requireCompanyDoc(await ctx.db.get(args.mergeIntoCategoryId), tenantId, "Category was not found.");
      if (category.isArchived) throw itamError("BAD_REQUEST", "Restore the category before adding fields to it.");
      if (category.kind !== "stock" && !access.permissions.includes("assets.write")) {
        throw itamError("FORBIDDEN", "Missing permission assets.write.");
      }
    } else {
      const name = (args.name?.trim() || draft.name).slice(0, 80);
      if (name.length < 2) throw itamError("BAD_REQUEST", "Category name must be 2–80 characters.");
      if (await categoryNamed(ctx, tenantId, name)) {
        throw itamError("BAD_REQUEST", `A category named ${name} already exists. Add the fields to it, or pick another name.`);
      }
      const canSetLife = access.permissions.includes("admin.access") && draft.kind === "asset";
      const categoryId = await ctx.db.insert("categories", {
        tenantId,
        name,
        slug: await uniqueSlug(ctx, tenantId, slugifyName(name)),
        kind: draft.kind,
        ...(draft.description ? { description: draft.description } : {}),
        ...(canSetLife && draft.depreciationMonths ? { depreciationMonths: draft.depreciationMonths } : {}),
        isArchived: false,
        createdAt: now,
        updatedAt: now,
      });
      category = (await ctx.db.get(categoryId))!;
      created = true;
    }

    const existing = await fieldsOf(ctx, category);
    const taken = new Set(existing.map((row) => row.key));
    let sortOrder = existing.length;
    const added: string[] = [];
    for (const field of draft.fields) {
      if (taken.has(field.key)) continue;
      if (sortOrder >= 40) throw itamError("BAD_REQUEST", "That category would have more than 40 fields.");
      await ctx.db.insert("categoryFields", {
        tenantId,
        categoryId: category._id,
        key: field.key,
        label: field.label,
        fieldType: field.fieldType,
        required: field.required === true,
        ...(field.allowedValues ? { allowedValues: field.allowedValues } : {}),
        sortOrder,
        isArchived: false,
      });
      sortOrder += 1;
      added.push(field.key);
    }
    if (!created && added.length > 0) await ctx.db.patch(category._id, { updatedAt: now });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "catalog.template_applied",
      entityTable: "categories",
      entityId: category._id,
      afterJson: JSON.stringify({ template: source.label, created, fieldsAdded: added }),
    });
    return { categoryId: category._id, created, fieldsAdded: added.length };
  },
});

export const create = mutation({
  args: draftArgs,
  handler: async (ctx, args) => {
    const access = await requireTemplateWrite(ctx, "catalog.template_created");
    return { templateId: await insertTemplate(ctx, access, cleaned(args), "catalog.template_created") };
  },
});

export const update = mutation({
  args: { templateId: v.id("categoryTemplates"), ...draftArgs },
  handler: async (ctx, args) => {
    const access = await requireTemplateWrite(ctx, "catalog.template_updated");
    const row = await requireCompanyDoc(await ctx.db.get(args.templateId), access.company._id, "Template was not found.");
    if (row.isArchived) throw itamError("NOT_FOUND", "Template was not found.");
    const { templateId: _ignored, ...draft } = args;
    const next = stored(cleaned(draft));
    await ctx.db.patch(row._id, { ...next, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.template_updated",
      entityTable: "categoryTemplates",
      entityId: row._id,
      beforeJson: JSON.stringify({ name: row.name, fields: row.fields.length }),
      afterJson: JSON.stringify({ name: next.name, fields: next.fields.length }),
    });
    return { templateId: row._id };
  },
});

export const archive = mutation({
  args: { templateId: v.id("categoryTemplates") },
  handler: async (ctx, args) => {
    const access = await requireTemplateWrite(ctx, "catalog.template_archived");
    const row = await requireCompanyDoc(await ctx.db.get(args.templateId), access.company._id, "Template was not found.");
    if (row.isArchived) return { templateId: row._id };
    await ctx.db.patch(row._id, { isArchived: true, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "catalog.template_archived",
      entityTable: "categoryTemplates",
      entityId: row._id,
      beforeJson: JSON.stringify({ name: row.name }),
    });
    return { templateId: row._id };
  },
});

/** Turns a category and its active fields into a company template. */
export const saveFromCategory = mutation({
  args: { categoryId: v.id("categories"), name: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireTemplateWrite(ctx, "catalog.template_created");
    const category = await requireCompanyDoc(await ctx.db.get(args.categoryId), access.company._id, "Category was not found.");
    const fields = (await fieldsOf(ctx, category))
      .filter((row) => !row.isArchived)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(
        (row): TemplateField => ({
          key: row.key,
          label: row.label,
          fieldType: row.fieldType,
          required: row.required,
          ...(row.allowedValues ? { allowedValues: row.allowedValues } : {}),
        }),
      );
    const draft = cleaned({
      name: args.name?.trim() || category.name,
      description: category.description ?? null,
      kind: category.kind,
      depreciationMonths: category.depreciationMonths ?? null,
      fields,
    });
    return { templateId: await insertTemplate(ctx, access, draft, "catalog.template_created") };
  },
});

/** Adds a template from a downloaded template file (JSON text). */
export const importFile = mutation({
  args: { json: v.string() },
  handler: async (ctx, args) => {
    const access = await requireTemplateWrite(ctx, "catalog.template_imported");
    const read = readTemplateFile(args.json);
    if (!read.ok) throw itamError("BAD_REQUEST", read.error);
    return { templateId: await insertTemplate(ctx, access, read.value, "catalog.template_imported") };
  },
});

async function insertTemplate(
  ctx: MutationCtx,
  access: { company: { _id: Id<"tenants"> }; user: { _id: Id<"users"> } },
  draft: TemplateDraft,
  action: string,
) {
  const tenantId = access.company._id;
  if ((await activeTemplates(ctx, tenantId)).length >= COMPANY_TEMPLATES_MAX) {
    throw itamError("BAD_REQUEST", `A company can keep at most ${COMPANY_TEMPLATES_MAX} templates. Delete some first.`);
  }
  const now = Date.now();
  const templateId = await ctx.db.insert("categoryTemplates", {
    tenantId,
    ...stored(draft),
    createdByUserId: access.user._id,
    isArchived: false,
    createdAt: now,
    updatedAt: now,
  });
  await writeAudit(ctx, {
    tenantId,
    actorUserId: access.user._id,
    action,
    entityTable: "categoryTemplates",
    entityId: templateId,
    afterJson: JSON.stringify({ name: draft.name, kind: draft.kind, fields: draft.fields.length }),
  });
  return templateId;
}

async function uniqueSlug(ctx: MutationCtx, tenantId: Id<"tenants">, base: string) {
  let slug = base || "category";
  for (let suffix = 2; suffix <= 41; suffix += 1) {
    const taken = await ctx.db
      .query("categories")
      .withIndex("by_company_and_slug", (q) => q.eq("tenantId", tenantId).eq("slug", slug))
      .unique();
    if (!taken) return slug;
    slug = `${base}-${suffix}`;
  }
  throw itamError("BAD_REQUEST", "A unique category slug could not be reserved.");
}
