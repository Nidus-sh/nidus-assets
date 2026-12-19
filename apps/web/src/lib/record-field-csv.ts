import { parseCsv, parseImportBoolean, validateCustomFields, type CustomFieldDraft, type FieldSpec, type FieldType } from "@itam/shared";

export type RecordFieldSpec = {
  key: string;
  label: string;
  fieldType: FieldType;
  required: boolean;
  allowedValues: string[];
  defaultJson: string | null;
  isArchived: boolean;
};

const NEUTRALIZED_FORMULA_PREFIX = /^'(?=[=+\-@\t\r＝＋－＠])/;

/** Human-readable display for a raw field value (booleans show as Yes / No). */
export function displayFieldValue(fieldType: FieldType, raw: string | undefined) {
  if (raw === undefined || raw === "") return "—";
  if (fieldType === "boolean") {
    if (raw === "true") return "Yes";
    if (raw === "false") return "No";
  }
  return raw;
}

/**
 * Parses an exported custom-fields CSV (`id,name,<field keys...>`) back into
 * validated `recordFields.save` updates. Skips blank lines, strips formula
 * neutralization apostrophes, and accepts `true`/`false`/`yes`/`no` (any case)
 * for boolean fields so files edited in Excel round-trip cleanly.
 */
export function parseFieldUpdates(
  text: string,
  fields: readonly RecordFieldSpec[],
): Array<{ id: string; values: CustomFieldDraft[] }> {
  const parsed = parseCsv(text);
  if (!parsed.ok) throw new Error(parsed.error);
  const [header, ...body] = parsed.records;
  const expected = ["id", "name", ...fields.map((f) => f.key)];
  if (!header || header.length !== expected.length || expected.some((key, i) => key !== header[i])) {
    throw new Error("Use the current CSV export headers.");
  }
  const rows = body
    .map((cells, index) => ({ cells, rowNumber: index + 2 }))
    .filter(({ cells }) => cells.some((cell) => cell.trim() !== ""));
  if (!rows.length || rows.length > 100) throw new Error("Import 1–100 records at a time.");

  const specs: FieldSpec[] = fields.map((field) => ({
    key: field.key,
    label: field.label,
    fieldType: field.fieldType,
    required: field.required,
    allowedValues: field.allowedValues,
    ...(field.defaultJson ? { defaultJson: field.defaultJson } : {}),
    isArchived: false,
  }));

  return rows.map(({ cells, rowNumber }) => {
    const id = cells[0]?.trim() ?? "";
    if (!id || cells.length !== expected.length) throw new Error(`Check CSV row ${rowNumber}.`);
    const drafts: CustomFieldDraft[] = [];
    for (let index = 0; index < fields.length; index += 1) {
      const field = fields[index]!;
      const raw = (cells[index + 2] ?? "").replace(NEUTRALIZED_FORMULA_PREFIX, "").trim();
      if (!raw) continue;
      if (field.fieldType === "boolean") {
        const bool = parseImportBoolean(raw);
        if (bool === null) throw new Error(`Row ${rowNumber}: ${field.label} must be true/false or yes/no.`);
        drafts.push({ key: field.key, valueJson: JSON.stringify(bool) });
      } else if (field.fieldType === "number") {
        const num = Number(raw);
        if (!Number.isFinite(num)) throw new Error(`Row ${rowNumber}: ${field.label} must be a number.`);
        drafts.push({ key: field.key, valueJson: JSON.stringify(num) });
      } else {
        drafts.push({ key: field.key, valueJson: JSON.stringify(raw) });
      }
    }
    const checked = validateCustomFields(specs, drafts);
    if (!checked.ok) throw new Error(`Row ${rowNumber}: ${checked.error}`);
    return { id, values: checked.values };
  });
}
