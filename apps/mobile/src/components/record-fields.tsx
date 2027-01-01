import { api } from "@itam/convex/api";
import type { FieldType } from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useEffect, useState } from "react";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { DateRow } from "./date-row";
import { ActionRow, Field, InfoRow, Note, Section, SectionFooter } from "./ui";

export type RecordFieldKind =
  | "assetModels"
  | "softwareLicenses"
  | "contracts"
  | "users"
  | "directoryPeople"
  | "locations"
  | "categories"
  | "stockItems";

export const RECORD_KIND_LABELS: Record<RecordFieldKind, string> = {
  assetModels: "Asset models",
  softwareLicenses: "Software licenses",
  contracts: "Contracts",
  users: "Accounts",
  directoryPeople: "Directory people",
  locations: "Locations",
  categories: "Categories",
  stockItems: "Stock items",
};

function plainValue(valueJson: string | undefined): string {
  if (!valueJson) return "";
  try {
    const parsed: unknown = JSON.parse(valueJson);
    if (typeof parsed === "string") return parsed;
    if (typeof parsed === "boolean") return parsed ? "true" : "false";
    if (typeof parsed === "number") return String(parsed);
  } catch {
    // Ignore malformed JSON
  }
  return "";
}

function displayFieldValue(fieldType: FieldType, raw: string): string {
  if (!raw) return "—";
  if (fieldType === "boolean") return raw === "true" ? "Yes" : "No";
  return raw;
}

/**
 * Custom record fields for any of the 8 supported record kinds.
 * Returns null when no active custom fields are defined for that kind.
 */
export function RecordFieldsSection({
  kind,
  id,
  title,
}: {
  kind: RecordFieldKind;
  id: string;
  title?: string;
}) {
  const query = useLive(api.recordFields.get, id ? { kind, id } : "skip");
  const save = useMutation(api.recordFields.save);
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const data = query.data;
  const valuesKey = data ? JSON.stringify(data.values) : "";

  useEffect(() => {
    if (!data) return;
    const next: Record<string, string> = {};
    for (const v of data.values) {
      next[v.key] = plainValue(v.valueJson);
    }
    setDrafts(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, valuesKey]);

  if (!data || data.fields.length === 0) return null;

  const sectionTitle =
    title ?? (kind === "assetModels" ? `Model fields · ${data.name}` : "Custom fields");

  async function onSave() {
    if (!data) return;
    setError(null);
    const out: { key: string; valueJson: string }[] = [];
    for (const field of data.fields) {
      const raw = (drafts[field.key] ?? "").trim();
      if (!raw) {
        if (field.required) {
          setError(`${field.label} is required.`);
          return;
        }
        continue;
      }
      if (field.fieldType === "number") {
        const num = Number(raw);
        if (!Number.isFinite(num)) {
          setError(`${field.label} must be a number.`);
          return;
        }
        out.push({ key: field.key, valueJson: String(num) });
      } else if (field.fieldType === "boolean") {
        out.push({ key: field.key, valueJson: raw === "true" ? "true" : "false" });
      } else {
        out.push({ key: field.key, valueJson: JSON.stringify(raw) });
      }
    }
    setBusy(true);
    try {
      await save({ kind, rows: [{ id, values: out }] });
      setEditing(false);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title={sectionTitle}>
      {editing ? (
        <>
          {data.fields.map((field) => {
            const label = field.label + (field.required ? " *" : "");
            const val = drafts[field.key] ?? "";
            const setVal = (next: string) =>
              setDrafts((prev) => ({ ...prev, [field.key]: next }));
            if (field.fieldType === "select") {
              return (
                <Picker key={field.key} selectedValue={val} onValueChange={(next) => setVal(String(next))}>
                  <Picker.Item label={`${label}: none`} value="" />
                  {(field.allowedValues ?? []).map((opt) => (
                    <Picker.Item key={opt} label={`${label}: ${opt}`} value={opt} />
                  ))}
                </Picker>
              );
            }
            if (field.fieldType === "boolean") {
              return (
                <Switch
                  key={field.key}
                  label={label}
                  value={val === "true"}
                  onValueChange={(on) => setVal(on ? "true" : "false")}
                />
              );
            }
            if (field.fieldType === "date") {
              const [y, m, d] = val.split("-").map(Number);
              return (
                <DateRow
                  key={field.key}
                  title={label}
                  value={y && m && d ? new Date(y, m - 1, d) : null}
                  onChange={(date) =>
                    setVal(
                      date
                        ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
                        : "",
                    )
                  }
                />
              );
            }
            return (
              <Field
                key={field.key}
                label={label}
                defaultValue={val}
                keyboardType={field.fieldType === "number" ? "decimal-pad" : "default"}
                onChangeText={setVal}
              />
            );
          })}
          <ActionRow
            icon="check"
            label={busy ? "Saving…" : "Save custom fields"}
            disabled={busy}
            onPress={() => void onSave()}
          />
          <ActionRow
            label="Cancel"
            disabled={busy}
            onPress={() => {
              setEditing(false);
              setError(null);
            }}
          />
          {error ? (
            <SectionFooter>
              <Note tone="danger">{error}</Note>
            </SectionFooter>
          ) : null}
        </>
      ) : (
        <>
          {data.fields.map((field) => (
            <InfoRow
              key={field.key}
              label={field.label}
              value={displayFieldValue(field.fieldType as FieldType, drafts[field.key] ?? "")}
            />
          ))}
          {data.canEdit ? (
            <ActionRow icon="edit" label="Edit custom fields" onPress={() => setEditing(true)} />
          ) : null}
          {kind === "assetModels" ? (
            <SectionFooter>
              <Note>Shared by every asset of this make and model in this category.</Note>
            </SectionFooter>
          ) : null}
        </>
      )}
    </Section>
  );
}
