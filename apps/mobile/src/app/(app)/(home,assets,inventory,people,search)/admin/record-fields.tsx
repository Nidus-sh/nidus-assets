import { api } from "@itam/convex/api";
import { FIELD_TYPE_LABELS, FIELD_TYPES, validateFieldKey, type FieldType } from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { RECORD_KIND_LABELS, type RecordFieldKind } from "~/components/record-fields";
import { ActionRow, EmptyState, ErrorNote, Field, FormScreen, InfoRow, Loading, Message, NavRow, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation, useRun } from "~/lib/data";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary };

const KINDS: RecordFieldKind[] = [
  "assetModels",
  "softwareLicenses",
  "contracts",
  "users",
  "directoryPeople",
  "locations",
  "categories",
  "stockItems",
];

const keyFrom = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/^_+|_+$/g, "")
    .slice(0, 41);

function cellText(valueJson: string | undefined): string {
  if (!valueJson) return "";
  try {
    const val: unknown = JSON.parse(valueJson);
    if (typeof val === "boolean") return val ? "Yes" : "No";
    if (typeof val === "string" || typeof val === "number") return String(val);
  } catch {
    // Ignore
  }
  return "";
}

export default function AdminRecordFieldsScreen() {
  const { can } = useSession();
  const { busy, run } = useRun();
  const [kind, setKind] = useState<RecordFieldKind>("assetModels");
  const [view, setView] = useState<"definitions" | "values">("definitions");
  const [cursor, setCursor] = useState<string | null>(null);

  const settings = useLive(api.recordFields.settings, can("admin.access") ? { kind } : "skip");
  const report = useLive(
    api.recordFields.report,
    can("admin.access") && view === "values" ? { kind, cursor } : "skip",
  );
  const defineField = useMutation(api.recordFields.define);
  const archiveField = useMutation(api.recordFields.archive);

  const [label, setLabel] = useState("");
  const [customKey, setCustomKey] = useState("");
  const [fieldType, setFieldType] = useState<FieldType>("text");
  const [required, setRequired] = useState(false);
  const [options, setOptions] = useState("");
  const [formKey, setFormKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!can("admin.access")) {
    return (
      <>
        <Stack.Screen options={{ title: "Custom fields" }} />
        <Message icon="lock" title="Admin access required" message="Only company administrators can configure custom fields." />
      </>
    );
  }

  const derivedKey = keyFrom(customKey.trim() || label);
  const validKey = validateFieldKey(derivedKey);

  async function addField() {
    setError(null);
    const allowedValues =
      fieldType === "select"
        ? options
            .split(/[\n,]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    setSaving(true);
    try {
      await defineField({
        kind,
        key: derivedKey,
        label: label.trim(),
        fieldType,
        required,
        allowedValues,
      });
      setLabel("");
      setCustomKey("");
      setOptions("");
      setRequired(false);
      setFormKey((k) => k + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "Custom fields" }} />
      <FormScreen>
        <Section>
          <Picker
            selectedValue={kind}
            onValueChange={(next) => {
              setKind(next as RecordFieldKind);
              setCursor(null);
            }}
          >
            {KINDS.map((k) => (
              <Picker.Item key={k} label={`Record type: ${RECORD_KIND_LABELS[k]}`} value={k} />
            ))}
          </Picker>
          <Picker selectedValue={view} onValueChange={(next) => setView(next as "definitions" | "values")}>
            <Picker.Item label="View: Field definitions" value="definitions" />
            <Picker.Item label="View: Record values" value="values" />
          </Picker>
          <SectionFooter>
            <Note>
              {kind === "assetModels"
                ? "Asset model fields are shared by every asset of the same make and model. Per-asset fields live on each Category."
                : `Fields added here appear on every ${RECORD_KIND_LABELS[kind].toLowerCase()} record and in exports.`}
            </Note>
          </SectionFooter>
        </Section>

        {view === "definitions" ? (
          <>
            <Section title={`Active fields (${settings.data?.length ?? 0})`}>
              {settings.status === "loading" && !settings.data ? <Loading /> : null}
              {settings.data?.length === 0 ? (
                <EmptyState
                  icon="list"
                  title="No custom fields yet"
                  message={`Add typed fields for ${RECORD_KIND_LABELS[kind].toLowerCase()} below.`}
                />
              ) : null}
              {(settings.data ?? []).map((f) => (
                <NavRow
                  key={f.key}
                  title={`${f.label}${f.required ? " · required" : ""}`}
                  subtitle={
                    f.key + (f.allowedValues?.length ? ` · ${f.allowedValues.join(", ")}` : "")
                  }
                  value={FIELD_TYPE_LABELS[f.fieldType as FieldType] ?? f.fieldType}
                  onPress={() =>
                    Alert.alert(
                      `Archive ${f.label}?`,
                      "Existing records keep their stored values, and this field leaves forms and exports.",
                      [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Archive",
                          style: "destructive",
                          onPress: () => void run(() => archiveField({ kind, key: f.key })),
                        },
                      ],
                    )
                  }
                />
              ))}
              {(settings.data?.length ?? 0) > 0 ? (
                <SectionFooter>
                  <Note>Tap a field to archive it.</Note>
                </SectionFooter>
              ) : null}
            </Section>

            <Section title="Add field">
              <Field
                key={`lbl-${formKey}`}
                label="Label"
                placeholder="Support tier"
                onChangeText={setLabel}
              />
              <Field
                key={`key-${formKey}`}
                label="Key"
                placeholder={derivedKey || "support_tier"}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setCustomKey}
              />
              <Picker selectedValue={fieldType} onValueChange={(v) => setFieldType(v as FieldType)}>
                {FIELD_TYPES.map((t) => (
                  <Picker.Item key={t} label={`Type: ${FIELD_TYPE_LABELS[t]}`} value={t} />
                ))}
              </Picker>
              <Switch label="Required" value={required} onValueChange={setRequired} />
              {fieldType === "select" ? (
                <Field
                  key={`opt-${formKey}`}
                  placeholder="Choices (one per line or comma-separated)"
                  multiline
                  numberOfLines={4}
                  onChangeText={setOptions}
                />
              ) : null}
              <ActionRow
                icon="add"
                label={saving ? "Adding…" : "Add custom field"}
                disabled={saving || busy || !label.trim() || !validKey}
                onPress={() => void addField()}
              />
              <SectionFooter>
                <Note>Keys start with a letter and use lowercase letters, numbers, and underscores.</Note>
              </SectionFooter>
            </Section>
            <ErrorNote message={error} />
          </>
        ) : (
          <Section title={`Values · ${RECORD_KIND_LABELS[kind]}`}>
            {report.status === "loading" && !report.data ? <Loading /> : null}
            {report.status === "error" ? <Note tone="danger">{report.error}</Note> : null}
            {report.data && report.data.fields.length === 0 ? (
              <InfoRow label="No custom fields defined for this record type." value="" />
            ) : null}
            {report.data && report.data.fields.length > 0 && report.data.rows.length === 0 ? (
              <EmptyState icon="list" title="No records" message="Records of this type will appear here with their custom field values." />
            ) : null}
            {(report.data?.rows ?? []).map((row) => {
              const summary = (report.data?.fields ?? [])
                .map((f) => {
                  const found = row.values.find((v) => v.key === f.key);
                  const txt = cellText(found?.valueJson);
                  return txt ? `${f.label}: ${txt}` : null;
                })
                .filter(Boolean)
                .join(" · ");
              return (
                <NavRow
                  key={row.id}
                  title={row.name}
                  subtitle={[row.subtitle, summary || "No values set"].filter(Boolean).join(" · ")}
                />
              );
            })}
            {cursor ? (
              <ActionRow label="Back to first page" onPress={() => setCursor(null)} />
            ) : null}
            {report.data?.cursor ? (
              <ActionRow label="Next 50 records" onPress={() => setCursor(report.data!.cursor)} />
            ) : null}
          </Section>
        )}
      </FormScreen>
    </>
  );
}
