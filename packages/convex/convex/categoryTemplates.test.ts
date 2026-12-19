import {
  BUILTIN_TEMPLATES,
  TEMPLATE_FIELDS_MAX,
  checkTemplate,
  readTemplateFile,
  templateFileJson,
  validateFieldKey,
} from "@itam/shared";
import { describe, expect, test } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api } from "./_generated/api";

describe("built-in templates", () => {
  test("every built-in is valid and keys are unique", () => {
    const keys = new Set<string>();
    for (const template of BUILTIN_TEMPLATES) {
      expect(keys.has(template.key)).toBe(false);
      keys.add(template.key);
      const checked = checkTemplate(template);
      expect(checked, template.key).toMatchObject({ ok: true });
      for (const field of template.fields) expect(validateFieldKey(field.key), field.key).toBe(true);
    }
    expect(BUILTIN_TEMPLATES.length).toBeGreaterThanOrEqual(25);
  });

  test("checkTemplate and template files", () => {
    expect(checkTemplate({ name: "X", kind: "asset", fields: [] })).toMatchObject({ ok: false });
    expect(checkTemplate({ name: "Toner", kind: "stock", fields: [{ key: "a", label: "A", fieldType: "text" }] })).toMatchObject({
      ok: true,
    });
    expect(
      checkTemplate({ name: "Dup", kind: "asset", fields: [{ key: "a", label: "A", fieldType: "text" }, { key: "a", label: "B", fieldType: "text" }] }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/used twice/) });
    expect(checkTemplate({ name: "Sel", kind: "asset", fields: [{ key: "s", label: "S", fieldType: "select", allowedValues: [" "] }] })).toMatchObject({
      ok: false,
    });
    const many = Array.from({ length: TEMPLATE_FIELDS_MAX + 1 }, (_, index) => ({ key: `f${index}`, label: "F", fieldType: "text" as const }));
    expect(checkTemplate({ name: "Many", kind: "asset", fields: many })).toMatchObject({ ok: false });

    const file = templateFileJson({ name: "Printers", kind: "asset", depreciationMonths: 60, fields: [{ key: "ip", label: "IP", fieldType: "text" }] });
    expect(readTemplateFile(file)).toMatchObject({ ok: true, value: { name: "Printers", depreciationMonths: 60 } });
    expect(readTemplateFile("{")).toMatchObject({ ok: false, error: expect.stringMatching(/JSON/) });
    expect(readTemplateFile(JSON.stringify({ name: "x" }))).toMatchObject({ ok: false, error: expect.stringMatching(/not a Nidus/) });
  });
});

describe("category templates", () => {
  test("applying a built-in creates the category and fields, then merges only missing fields", async () => {
    const { admin, viewer } = await bootTwoCompanies();
    const plan = await admin.query(api.categoryTemplates.applyPlan, { builtinKey: "builtin:switch" });
    expect(plan.existing).toBeNull();

    const applied = await admin.mutation(api.categoryTemplates.apply, { builtinKey: "builtin:switch" });
    expect(applied).toMatchObject({ created: true });
    const category = await admin.query(api.categories.get, { categoryId: applied.categoryId });
    const builtin = BUILTIN_TEMPLATES.find((row) => row.key === "builtin:switch")!;
    expect(category.name).toBe("Network switches");
    expect(category.fields.map((field) => field.key)).toEqual(builtin.fields.map((field) => field.key));
    expect(category.fields.find((field) => field.key === "poe")?.fieldType).toBe("boolean");

    // Same name again is refused unless it merges.
    await expect(admin.mutation(api.categoryTemplates.apply, { builtinKey: "builtin:switch" })).rejects.toThrow(/already exists/);
    await admin.mutation(api.categories.archiveField, { fieldId: category.fields[0]!.id });
    const merge = await admin.query(api.categoryTemplates.applyPlan, { builtinKey: "builtin:switch" });
    expect(merge.existing?.id).toBe(applied.categoryId);
    expect(merge.missingFields).toEqual([builtin.fields[0]!.key]);
    // An archived field keeps its key, so merging adds nothing for it.
    const merged = await admin.mutation(api.categoryTemplates.apply, { builtinKey: "builtin:switch", mergeIntoCategoryId: applied.categoryId });
    expect(merged).toMatchObject({ created: false, fieldsAdded: 0 });

    // A renamed copy works; viewers can read but not apply.
    expect((await admin.mutation(api.categoryTemplates.apply, { builtinKey: "builtin:switch", name: "Core switches" })).created).toBe(true);
    await expect(viewer.mutation(api.categoryTemplates.apply, { builtinKey: "builtin:ups" })).rejects.toThrow();
    expect((await viewer.query(api.categoryTemplates.list, {})).canEdit).toBe(false);
    await expect(admin.mutation(api.categoryTemplates.apply, { builtinKey: "builtin:nope" })).rejects.toThrow(/not found/);
  });

  test("admins get the template's depreciation life", async () => {
    const { admin } = await bootTwoCompanies();
    const { categoryId } = await admin.mutation(api.categoryTemplates.apply, { builtinKey: "builtin:server" });
    const policy = await admin.query(api.fiscal.policy, {});
    expect(policy.categories.find((row) => row.id === categoryId)?.months).toBe(60);
  });

  test("company templates: create, save from a category, edit, file round-trip, archive, and isolation", async () => {
    const { admin, other, viewer } = await bootTwoCompanies();
    const { templateId } = await admin.mutation(api.categoryTemplates.create, {
      name: "Copiers (MSP)",
      kind: "asset",
      depreciationMonths: 48,
      fields: [
        { key: "meter", label: "Meter", fieldType: "number" },
        { key: "plan", label: "Service plan", fieldType: "select", allowedValues: ["Gold", "Silver", "Gold"] },
      ],
    });
    let listed = await admin.query(api.categoryTemplates.list, {});
    expect(listed.company.map((row) => row.name)).toEqual(["Copiers (MSP)"]);
    expect(listed.company[0]!.fields[1]!.allowedValues).toEqual(["Gold", "Silver"]);
    await expect(viewer.mutation(api.categoryTemplates.create, { name: "No", kind: "asset", fields: [] })).rejects.toThrow();
    await expect(
      admin.mutation(api.categoryTemplates.create, { name: "Bad", kind: "asset", fields: [{ key: "Bad Key", label: "x", fieldType: "text" }] }),
    ).rejects.toThrow(/Field key/);

    // Apply the company template.
    const applied = await admin.mutation(api.categoryTemplates.apply, { templateId });
    expect((await admin.query(api.categories.get, { categoryId: applied.categoryId })).fields.map((field) => field.key)).toEqual(["meter", "plan"]);

    // Save that category back as a new template.
    const saved = await admin.mutation(api.categoryTemplates.saveFromCategory, { categoryId: applied.categoryId, name: "Copiers v2" });
    const copy = (await admin.query(api.categoryTemplates.get, { templateId: saved.templateId }))!;
    expect(copy).toMatchObject({ name: "Copiers v2", kind: "asset", fields: [{ key: "meter" }, { key: "plan" }] });

    await admin.mutation(api.categoryTemplates.update, {
      templateId,
      name: "Copiers",
      kind: "asset",
      fields: [{ key: "meter", label: "Meter count", fieldType: "number", required: true }],
    });
    expect(await admin.query(api.categoryTemplates.get, { templateId })).toMatchObject({
      name: "Copiers",
      depreciationMonths: null,
      fields: [{ key: "meter", label: "Meter count", required: true }],
    });

    // File round-trip into another company.
    const file = templateFileJson({ ...copy, description: copy.description });
    const imported = await other.mutation(api.categoryTemplates.importFile, { json: file });
    expect((await other.query(api.categoryTemplates.get, { templateId: imported.templateId }))?.name).toBe("Copiers v2");
    await expect(other.mutation(api.categoryTemplates.importFile, { json: "{}" })).rejects.toThrow(/not a Nidus/);

    // Each company sees only its own.
    await expect(other.query(api.categoryTemplates.get, { templateId })).rejects.toThrow();
    await expect(other.mutation(api.categoryTemplates.apply, { templateId })).rejects.toThrow();
    expect((await other.query(api.categoryTemplates.list, {})).company.map((row) => row.name)).toEqual(["Copiers v2"]);

    await admin.mutation(api.categoryTemplates.archive, { templateId });
    listed = await admin.query(api.categoryTemplates.list, {});
    expect(listed.company.map((row) => row.name)).toEqual(["Copiers v2"]);
    await expect(admin.mutation(api.categoryTemplates.apply, { templateId })).rejects.toThrow(/not found/);
    expect(await admin.query(api.categoryTemplates.get, { templateId })).toBeNull();
  });
});
