import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CATEGORY_KIND_LABELS,
  CATEGORY_KINDS,
  FIELD_TYPE_LABELS,
  FIELD_TYPES,
  validateFieldKey,
  type CategoryKind,
  type FieldType,
  type TemplateField,
} from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, Loading, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";

const keyFrom = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/^_+|_+$/g, "")
    .slice(0, 41);

export default function CategoryTemplateFormSheet() {
  const { templateId } = useLocalSearchParams<{ templateId?: string }>();
  const existing = useLive(
    api.categoryTemplates.get,
    templateId ? { templateId: templateId as Id<"categoryTemplates"> } : "skip",
  );
  if (templateId && existing.status === "loading") return <Loading />;
  return <Form templateId={templateId as Id<"categoryTemplates"> | undefined} current={existing.data ?? null} />;
}

type Current = NonNullable<ReturnType<typeof useLive<typeof api.categoryTemplates.get>>["data"]>;

function Form({
  templateId,
  current,
}: {
  templateId: Id<"categoryTemplates"> | undefined;
  current: Current | null;
}) {
  const router = useRouter();
  const create = useMutation(api.categoryTemplates.create);
  const update = useMutation(api.categoryTemplates.update);

  const [name, setName] = useState(current?.name ?? "");
  const [kind, setKind] = useState<CategoryKind>((current?.kind as CategoryKind | undefined) ?? "asset");
  const [description, setDescription] = useState(current?.description ?? "");
  const [months, setMonths] = useState(current?.depreciationMonths ? String(current.depreciationMonths) : "");
  const [fields, setFields] = useState<TemplateField[]>(() =>
    (current?.fields ?? []).map((f) => ({
      key: f.key,
      label: f.label,
      fieldType: f.fieldType as FieldType,
      required: f.required,
      allowedValues: f.allowedValues ? [...f.allowedValues] : undefined,
    })),
  );

  const [fieldLabel, setFieldLabel] = useState("");
  const [fieldKey, setFieldKey] = useState("");
  const [fieldType, setFieldType] = useState<FieldType>("text");
  const [fieldReq, setFieldReq] = useState(false);
  const [fieldOpts, setFieldOpts] = useState("");
  const [fieldFormKey, setFieldFormKey] = useState(0);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const derivedKey = keyFrom(fieldKey.trim() || fieldLabel);

  function addField() {
    setError(null);
    if (!fieldLabel.trim() || !validateFieldKey(derivedKey)) {
      setError("Enter a field label and valid lowercase key.");
      return;
    }
    if (fields.some((f) => f.key === derivedKey)) {
      setError(`Field key “${derivedKey}” is already in this template.`);
      return;
    }
    const allowedValues =
      fieldType === "select"
        ? fieldOpts
            .split(/[\n,]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
    if (fieldType === "select" && (!allowedValues || allowedValues.length === 0)) {
      setError("Add at least one option for a select field.");
      return;
    }
    setFields((prev) => [
      ...prev,
      {
        key: derivedKey,
        label: fieldLabel.trim(),
        fieldType,
        required: fieldReq,
        ...(allowedValues ? { allowedValues } : {}),
      },
    ]);
    setFieldLabel("");
    setFieldKey("");
    setFieldOpts("");
    setFieldReq(false);
    setFieldFormKey((k) => k + 1);
  }

  async function onSave() {
    setError(null);
    const trimmedMonths = months.trim();
    let depreciationMonths: number | null = null;
    if (kind === "asset" && trimmedMonths) {
      const parsed = Number(trimmedMonths);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 240) {
        setError("Depreciation life must be 1 to 240 whole months.");
        return;
      }
      depreciationMonths = parsed;
    }
    setBusy(true);
    try {
      const draft = {
        name: name.trim(),
        description: description.trim() || null,
        kind,
        depreciationMonths,
        fields,
      };
      if (templateId) {
        await update({ templateId, ...draft });
      } else {
        await create(draft);
      }
      router.back();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader
        title={templateId ? "Edit template" : "New template"}
        confirm="Save"
        busy={busy}
        disabled={name.trim().length < 2}
        onConfirm={() => void onSave()}
      />
      <FormScreen>
        <Section title="Template">
          <Field label="Name" placeholder="Conference rooms" defaultValue={name} onChangeText={setName} />
          <Picker selectedValue={kind} onValueChange={(v) => setKind(v as CategoryKind)}>
            {CATEGORY_KINDS.map((k) => (
              <Picker.Item key={k} label={`Holds: ${CATEGORY_KIND_LABELS[k]}`} value={k} />
            ))}
          </Picker>
          <Field
            label="Description"
            placeholder="Optional summary"
            defaultValue={description}
            onChangeText={setDescription}
          />
          {kind === "asset" ? (
            <Field
              label="Depreciation (months)"
              placeholder="Optional (e.g. 36)"
              defaultValue={months}
              keyboardType="number-pad"
              onChangeText={setMonths}
            />
          ) : null}
        </Section>

        <Section title={`Fields (${fields.length})`}>
          {fields.map((f, idx) => (
            <NavRow
              key={f.key}
              title={`${f.label}${f.required ? " · required" : ""}`}
              subtitle={f.key + (f.allowedValues?.length ? ` · ${f.allowedValues.join(", ")}` : "")}
              value={FIELD_TYPE_LABELS[f.fieldType]}
              onPress={() => setFields((prev) => prev.filter((_, i) => i !== idx))}
            />
          ))}
          {fields.length > 0 ? (
            <SectionFooter>
              <Note>Tap a field to remove it from this template.</Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section title="Add a field">
          <Field
            key={`fl-${fieldFormKey}`}
            label="Label"
            placeholder="Display size"
            onChangeText={setFieldLabel}
          />
          <Field
            key={`fk-${fieldFormKey}`}
            label="Key"
            placeholder={derivedKey || "display_size"}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setFieldKey}
          />
          <Picker selectedValue={fieldType} onValueChange={(v) => setFieldType(v as FieldType)}>
            {FIELD_TYPES.map((t) => (
              <Picker.Item key={t} label={`Type: ${FIELD_TYPE_LABELS[t]}`} value={t} />
            ))}
          </Picker>
          <Switch label="Required" value={fieldReq} onValueChange={setFieldReq} />
          {fieldType === "select" ? (
            <Field
              key={`fo-${fieldFormKey}`}
              placeholder="Choices (one per line or comma-separated)"
              multiline
              numberOfLines={3}
              onChangeText={setFieldOpts}
            />
          ) : null}
          <ActionRow
            icon="add"
            label="Add field to template"
            disabled={!fieldLabel.trim()}
            onPress={addField}
          />
        </Section>

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
