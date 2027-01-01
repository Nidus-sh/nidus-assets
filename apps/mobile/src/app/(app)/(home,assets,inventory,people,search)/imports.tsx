import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CSV_IMPORT_ASSIST_DATE_FORMAT_LABELS,
  CSV_IMPORT_ASSIST_DATE_FORMATS,
  LEADING_ZERO_SENSITIVE_COLUMNS,
  applyCsvMappingAndCleanup,
  buildCsvTargetFields,
  cellOverrideKey,
  csvNeedsMappingOrCleanup,
  defaultManualCsvPlan,
  detectColumnDateFormat,
  extractCsvPreviewSample,
  extractCsvRecords,
  importTemplateCsv,
  isDateTarget,
  isEnumTarget,
  isUppercaseTarget,
  isWholeNumberTarget,
  parseImportDate,
  parseImportMoney,
  sanitizeCleanupForTarget,
  type CsvAssistSuggestion,
  type CsvCellOverrideMap,
  type CsvColumnCleanup,
  type CsvColumnPlan,
  type CsvDateFormatMode,
  type CsvDuplicateFlag,
  type CsvTargetField,
} from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { Stack } from "expo-router";
import * as Sharing from "expo-sharing";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, NavRow, Note, PrimaryButton, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useDebounced, useLive, useMutation } from "~/lib/data";
import { formatDate, whole } from "~/lib/format";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

const IGNORE_VALUE = "__ignore__";

type Preview = {
  ok: boolean;
  rowCount: number;
  created: number;
  updated: number;
  unchanged: number;
  issues: { message: string; row?: number | null; column?: string | null }[];
  issuesCapped: boolean;
  rows: { key: string; action: string; changes: string[] }[];
};

/** Asset or stock CSV import: map & clean columns, dry run first, then all rows go in together or none do. */
export default function ImportScreen() {
  const theme = useTheme();
  const convex = useConvex();
  const { can } = useSession();
  const [kind, setKind] = useState<"assets" | "stock">(can("assets.write") ? "assets" : "stock");
  const [rawCsv, setRawCsv] = useState<string | null>(null);
  const [activeCsv, setActiveCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [showMapper, setShowMapper] = useState(false);
  const [mapperDirty, setMapperDirty] = useState(false);
  const [plans, setPlans] = useState<CsvColumnPlan[]>([]);
  const [touchedColumns, setTouchedColumns] = useState<Set<number>>(() => new Set());
  const [cellOverrides, setCellOverrides] = useState<CsvCellOverrideMap>({});
  const [activeRunId, setActiveRunId] = useState<Id<"csvImportAssistRuns"> | null>(null);
  const [startingAi, setStartingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [appliedSuggestion, setAppliedSuggestion] = useState<CsvAssistSuggestion | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const appliedRunStamp = useRef<string | null>(null);

  const recent = useLive(api.imports.recent, { kind });
  const templateFields = useLive(api.imports.assetTemplateFields, { kind });
  const assistStatus = useLive(api.csvImportAssist.status, { kind });
  const activeRun = useLive(api.csvImportAssist.get, activeRunId ? { runId: activeRunId } : "skip");
  const startAssist = useMutation(api.csvImportAssist.start);
  const retryAssist = useMutation(api.csvImportAssist.retry);

  const targets: CsvTargetField[] = useMemo(
    () => assistStatus.data?.targets ?? buildCsvTargetFields(kind),
    [assistStatus.data?.targets, kind],
  );

  const extracted = useMemo(() => (rawCsv ? extractCsvRecords(rawCsv) : null), [rawCsv]);
  const debouncedOverrides = useDebounced(cellOverrides, 200);

  const application = useMemo(() => {
    if (!extracted || !extracted.ok) return null;
    return applyCsvMappingAndCleanup(extracted, kind, plans, targets, debouncedOverrides);
  }, [extracted, kind, plans, targets, debouncedOverrides]);

  const duplicateArgs = useMemo(() => {
    if (!application || !showMapper || assistStatus.data?.scopeBlocked) return "skip" as const;
    if (application.extractedKeys.length === 0 && application.extractedSerials.length === 0) return "skip" as const;
    return {
      kind,
      keys: application.extractedKeys,
      ...(kind === "assets" ? { serials: application.extractedSerials } : {}),
    };
  }, [application, kind, showMapper, assistStatus.data?.scopeBlocked]);

  const serverDuplicates = useLive(api.csvImportAssist.checkDuplicates, duplicateArgs);

  const allDuplicates: CsvDuplicateFlag[] = useMemo(() => {
    if (!application) return [];
    return [...application.inFileDuplicates, ...(serverDuplicates.data?.flags ?? [])];
  }, [application, serverDuplicates.data?.flags]);

  // Apply AI suggestion into unedited columns when complete (preserving manual work!).
  useEffect(() => {
    const run = activeRun.data;
    if (!run || run.status !== "ready" || !run.suggestion) return;
    const stamp = `${run.id}:${run.updatedAt}`;
    if (appliedRunStamp.current === stamp) return;
    appliedRunStamp.current = stamp;
    const suggestion = run.suggestion;
    setAppliedSuggestion(suggestion);
    setAiError(null);
    setPlans((current) => {
      const byIndex = new Map(suggestion.columns.map((col) => [col.sourceIndex, col]));
      return current.map((plan) => (touchedColumns.has(plan.sourceIndex) ? plan : (byIndex.get(plan.sourceIndex) ?? plan)));
    });
    if (preview) setMapperDirty(true);
  }, [activeRun.data, touchedColumns, preview]);

  function resetState() {
    setRawCsv(null);
    setActiveCsv(null);
    setFileName("");
    setShowMapper(false);
    setMapperDirty(false);
    setPlans([]);
    setTouchedColumns(new Set());
    setCellOverrides({});
    setActiveRunId(null);
    setAiError(null);
    setAppliedSuggestion(null);
    setPreview(null);
    setError(null);
    appliedRunStamp.current = null;
  }

  async function runDryRun(csvText: string, name: string) {
    setBusy(true);
    setError(null);
    setPreview(null);
    setActiveCsv(csvText);
    setMapperDirty(false);
    try {
      const query = kind === "assets" ? api.imports.previewAssets : api.imports.previewStock;
      setPreview((await convex.query(query, { csv: csvText, fileName: name })) as Preview);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function choose() {
    const result = await DocumentPicker.getDocumentAsync({
      type: ["text/csv", "text/comma-separated-values", "text/plain"],
      copyToCacheDirectory: true,
    });
    if (result.canceled) return;
    const picked = result.assets[0];
    setError(null);
    setDone(null);
    setPreview(null);
    setActiveRunId(null);
    setAiError(null);
    setAppliedSuggestion(null);
    setTouchedColumns(new Set());
    setCellOverrides({});
    setMapperDirty(false);
    appliedRunStamp.current = null;

    try {
      const MAX_CSV_BYTES = 5 * 1024 * 1024;
      if (typeof picked.size === "number" && picked.size > MAX_CSV_BYTES) {
        setError("CSV files must be 5 MB or smaller. Split larger spreadsheets into smaller batches.");
        return;
      }
      const text = await new File(picked.uri).text();
      if (text.length > MAX_CSV_BYTES) {
        setError("CSV files must be 5 MB or smaller. Split larger spreadsheets into smaller batches.");
        return;
      }
      setRawCsv(text);
      setFileName(picked.name);
      const parsed = extractCsvRecords(text);
      if (parsed.ok) {
        setPlans(defaultManualCsvPlan(parsed, kind, targets));
      } else {
        setPlans([]);
      }
      const needsMapping = csvNeedsMappingOrCleanup(kind, text);
      setShowMapper(needsMapping);
      if (!needsMapping) {
        await runDryRun(text, picked.name);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  function updateColumn(sourceIndex: number, updater: (plan: CsvColumnPlan) => CsvColumnPlan) {
    setPlans((current) => current.map((plan) => (plan.sourceIndex === sourceIndex ? updater(plan) : plan)));
    setTouchedColumns((prev) => {
      const next = new Set(prev);
      next.add(sourceIndex);
      return next;
    });
    if (preview) setMapperDirty(true);
  }

  function setColumnTarget(sourceIndex: number, nextTarget: string | null) {
    updateColumn(sourceIndex, (plan) => {
      const values =
        extracted && extracted.ok
          ? extracted.rows.map((row) => (row.cells[sourceIndex] ?? "").trim()).filter(Boolean)
          : [];
      const suggested: Partial<CsvColumnCleanup> = { ...plan.cleanup };
      if (nextTarget && nextTarget !== plan.targetColumn) {
        if (isDateTarget(nextTarget, targets)) {
          const hasNonIso = values.some((value) => parseImportDate(value) === null);
          if (hasNonIso) {
            const inferred = detectColumnDateFormat(values);
            suggested.dateFormat =
              inferred === "mdy"
                ? "mdy"
                : inferred === "dmy"
                  ? "dmy"
                  : inferred === "month_name"
                    ? "month_name"
                    : inferred === "iso"
                      ? "iso_slash"
                      : "auto";
          }
        } else if (nextTarget === "purchase_cost") {
          suggested.stripCurrency = values.some((value) => parseImportMoney(value) === null);
        } else if (isEnumTarget(nextTarget, targets)) {
          suggested.normalizeEnum = true;
        } else if (nextTarget === "currency") {
          suggested.uppercase = values.some((value) => value !== value.toUpperCase());
        } else if (nextTarget === "additional_serials") {
          suggested.splitSerials = values.some((value) => /[,\r\n]/.test(value));
        } else if (isWholeNumberTarget(nextTarget, targets)) {
          suggested.stripCommasWhole = values.some((value) => /[,\s]/.test(value));
        }
      }
      return {
        ...plan,
        targetColumn: nextTarget,
        confidence: nextTarget ? "clear" : "unmapped",
        reason: nextTarget ? "Mapped manually" : "Ignored",
        cleanup: sanitizeCleanupForTarget(nextTarget, suggested, targets),
      };
    });
  }

  function updateCleanup(sourceIndex: number, patch: Partial<CsvColumnCleanup>) {
    updateColumn(sourceIndex, (plan) => ({
      ...plan,
      cleanup: sanitizeCleanupForTarget(plan.targetColumn, { ...plan.cleanup, ...patch }, targets),
    }));
  }

  async function requestAiSuggestions() {
    if (!extracted || !extracted.ok) return;
    setStartingAi(true);
    setAiError(null);
    try {
      if (activeRun.data && activeRun.data.status === "failed") {
        const res = await retryAssist({ runId: activeRun.data.id });
        setActiveRunId(res.runId);
      } else {
        const sample = extractCsvPreviewSample(extracted);
        const res = await startAssist({
          kind,
          fileName,
          headers: sample.headers,
          sampleRows: sample.sampleRows,
          totalRows: sample.totalRows,
        });
        setActiveRunId(res.runId);
      }
    } catch (caught) {
      setAiError(errorMessage(caught));
    } finally {
      setStartingAi(false);
    }
  }

  async function commit() {
    if (!activeCsv || mapperDirty) return;
    setBusy(true);
    setError(null);
    try {
      const mutation = kind === "assets" ? api.imports.commitAssets : api.imports.commitStock;
      const result = (await convex.mutation(mutation, { csv: activeCsv, fileName })) as Preview;
      if (result.ok) {
        setDone(`Imported: ${whole(result.created)} new, ${whole(result.updated)} updated.`);
        resetState();
      } else {
        setPreview(result);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const aiRunning = startingAi || activeRun.data?.status === "running";
  const aiFailureText =
    aiError ?? (activeRun.data?.status === "failed" ? (activeRun.data.error ?? "AI mapping failed.") : null);
  const canRunMappedDryRun =
    Boolean(application) &&
    application!.mappedColumnCount > 0 &&
    application!.missingRequiredColumns.length === 0 &&
    application!.duplicateTargetColumns.length === 0 &&
    !busy;

  return (
    <>
      <Stack.Screen options={{ title: "Import CSV" }} />
      <FormScreen>
        <Section>
          <Picker
            selectedValue={kind}
            onValueChange={(value) => {
              setKind(value as "assets" | "stock");
              resetState();
            }}
          >
            {can("assets.write") ? <Picker.Item label="Assets" value="assets" /> : null}
            {can("inventory.write") ? <Picker.Item label="Stock" value="stock" /> : null}
          </Picker>
          <ActionRow
            icon="upload"
            label={busy ? "Reading…" : rawCsv ? "Choose another file" : "Choose CSV file"}
            disabled={busy}
            onPress={() => void choose()}
          />
          <ActionRow
            icon="download"
            label={`Download ${kind === "stock" ? "stock" : "assets"} CSV template`}
            disabled={busy}
            onPress={() =>
              void (async () => {
                try {
                  const customKeys = (templateFields.data?.fields ?? []).map((f) => f.key);
                  const csv = importTemplateCsv(kind, customKeys);
                  const name = `${kind}-import-template.csv`;
                  const out = new File(Paths.cache, name);
                  if (out.exists) out.delete();
                  out.create();
                  out.write(csv);
                  await Sharing.shareAsync(out.uri, {
                    mimeType: "text/csv",
                    dialogTitle: name,
                  });
                } catch (caught) {
                  setError(errorMessage(caught));
                }
              })()
            }
          />
          {rawCsv ? <InfoRow label="File" value={fileName} /> : null}
          {rawCsv ? (
            <ActionRow
              label={showMapper ? "Hide column mapper" : "Map & clean columns"}
              disabled={busy}
              onPress={() => setShowMapper((open) => !open)}
            />
          ) : null}
          <SectionFooter>
            <Note>
              {kind === "stock"
                ? "Upload a template CSV or any spreadsheet CSV. Columns map to sku, name, unit, description, category, reorder_point, location, quantity, plus custom fields."
                : "Upload a template CSV or any spreadsheet CSV. Columns map to asset_tag, name, category, status, condition, location, make, model, serial, dates, cost, notes, plus category fields."}
            </Note>
          </SectionFooter>
        </Section>

        <ErrorNote message={error} />

        {done ? (
          <Section>
            <NavRow icon="checkCircle" iconColor={theme.success} title={done} />
          </Section>
        ) : null}

        {rawCsv && showMapper && extracted && !extracted.ok ? (
          <ErrorNote message={extracted.row ? `Row ${extracted.row}: ${extracted.error}` : extracted.error} />
        ) : null}

        {rawCsv && showMapper && extracted && extracted.ok && application ? (
          <>
            <Section title="Map & clean before dry run">
              <InfoRow
                label="Mapped columns"
                value={`${whole(application.mappedColumnCount)} of ${whole(extracted.headers.length)}`}
              />
              <InfoRow label="Rows" value={whole(application.rowCount)} />
              {application.totalChangedCells > 0 ? (
                <InfoRow label="Cleaned cells" value={whole(application.totalChangedCells)} />
              ) : null}
              {assistStatus.data?.enabled ? (
                <ActionRow
                  label={
                    aiRunning
                      ? "Analyzing sample…"
                      : activeRun.data?.status === "failed"
                        ? "Try AI mapping again"
                        : "Suggest mappings with AI"
                  }
                  disabled={aiRunning || busy}
                  onPress={() => void requestAiSuggestions()}
                />
              ) : null}
              <SectionFooter>
                <Note>
                  {assistStatus.data?.enabled
                    ? `AI sends only column headers, up to 10 sample rows, and allowed column names to ${assistStatus.data.readBy}. Leading zeros are preserved as text.`
                    : (assistStatus.data?.disabledReason ??
                      "AI mapping is off. Map and clean columns manually below, or enable AI CSV mapping in Administration → AI.")}
                </Note>
              </SectionFooter>
            </Section>

            {aiFailureText ? (
              <ErrorNote message={`${aiFailureText} Your manual mappings and overrides were kept.`} />
            ) : null}

            {appliedSuggestion ? (
              <Section title="AI summary">
                <NavRow icon="checkCircle" iconColor={theme.success} title={appliedSuggestion.summary} />
              </Section>
            ) : null}

            {application.missingRequiredColumns.length > 0 ? (
              <ErrorNote message={`Map a column to required field: ${application.missingRequiredColumns.join(", ")}.`} />
            ) : null}
            {application.duplicateTargetColumns.length > 0 ? (
              <ErrorNote message={`Only one column can map to: ${application.duplicateTargetColumns.join(", ")}.`} />
            ) : null}

            {application.warnings.length > 0 ? (
              <Section title="Data checks">
                {application.warnings.map((warning, idx) => (
                  <NavRow key={idx} icon="warning" iconColor={theme.warning} title={warning} />
                ))}
              </Section>
            ) : null}

            {plans.map((plan) => {
              const samplePreview = extracted.rows
                .slice(0, 3)
                .map((row) => row.cells[plan.sourceIndex] ?? "")
                .filter((val) => val.trim() !== "")
                .join(" · ");
              const stats = application.columnStats[plan.sourceIndex];
              const showDate = isDateTarget(plan.targetColumn, targets);
              const showCurrency = plan.targetColumn === "purchase_cost";
              const showEnum = isEnumTarget(plan.targetColumn, targets);
              const showUppercase = isUppercaseTarget(plan.targetColumn);
              const showSplitSerials = plan.targetColumn === "additional_serials";
              const showWholeCommas = isWholeNumberTarget(plan.targetColumn, targets);
              const lzNote =
                stats && stats.leadingZeroCount > 0 && plan.targetColumn && LEADING_ZERO_SENSITIVE_COLUMNS.has(plan.targetColumn)
                  ? "Leading zeros kept as text."
                  : null;

              return (
                <Section key={plan.sourceIndex} title={plan.sourceHeader}>
                  {samplePreview ? <InfoRow label="Sample" value={samplePreview} /> : null}
                  <Picker
                    selectedValue={plan.targetColumn ?? IGNORE_VALUE}
                    onValueChange={(value) =>
                      setColumnTarget(plan.sourceIndex, value === IGNORE_VALUE ? null : String(value))
                    }
                  >
                    <Picker.Item label="Ignore column" value={IGNORE_VALUE} />
                    {targets.map((field) => (
                      <Picker.Item key={field.key} label={field.key} value={field.key} />
                    ))}
                  </Picker>
                  {plan.targetColumn ? (
                    <>
                      <Switch
                        label="Trim spaces"
                        value={plan.cleanup.trimWhitespace}
                        onValueChange={(value) => updateCleanup(plan.sourceIndex, { trimWhitespace: value })}
                      />
                      {showDate ? (
                        <Picker
                          selectedValue={plan.cleanup.dateFormat}
                          onValueChange={(value) =>
                            updateCleanup(plan.sourceIndex, { dateFormat: value as CsvDateFormatMode })
                          }
                        >
                          {CSV_IMPORT_ASSIST_DATE_FORMATS.map((fmt) => (
                            <Picker.Item key={fmt} label={`Date: ${CSV_IMPORT_ASSIST_DATE_FORMAT_LABELS[fmt]}`} value={fmt} />
                          ))}
                        </Picker>
                      ) : null}
                      {showCurrency ? (
                        <Switch
                          label="Strip $ and commas"
                          value={plan.cleanup.stripCurrency}
                          onValueChange={(value) => updateCleanup(plan.sourceIndex, { stripCurrency: value })}
                        />
                      ) : null}
                      {showEnum ? (
                        <Switch
                          label="Normalize labels"
                          value={plan.cleanup.normalizeEnum}
                          onValueChange={(value) => updateCleanup(plan.sourceIndex, { normalizeEnum: value })}
                        />
                      ) : null}
                      {showUppercase ? (
                        <Switch
                          label="Uppercase"
                          value={plan.cleanup.uppercase}
                          onValueChange={(value) => updateCleanup(plan.sourceIndex, { uppercase: value })}
                        />
                      ) : null}
                      {showSplitSerials ? (
                        <Switch
                          label="Split serials with ;"
                          value={plan.cleanup.splitSerials}
                          onValueChange={(value) => updateCleanup(plan.sourceIndex, { splitSerials: value })}
                        />
                      ) : null}
                      {showWholeCommas ? (
                        <Switch
                          label="Strip commas"
                          value={plan.cleanup.stripCommasWhole}
                          onValueChange={(value) => updateCleanup(plan.sourceIndex, { stripCommasWhole: value })}
                        />
                      ) : null}
                    </>
                  ) : null}
                  {plan.reason || lzNote ? (
                    <SectionFooter>
                      <Note>{[plan.reason, lzNote].filter(Boolean).join(" ")}</Note>
                    </SectionFooter>
                  ) : null}
                </Section>
              );
            })}

            {allDuplicates.length > 0 ? (
              <Section title="Likely duplicates & existing matches">
                {allDuplicates.map((flag) => (
                  <NavRow
                    key={flag.id}
                    icon="warning"
                    iconColor={flag.severity === "error" ? theme.danger : theme.warning}
                    title={flag.message}
                    subtitle={`Rows ${flag.rows.join(", ")} · ${flag.value}`}
                  />
                ))}
              </Section>
            ) : null}

            {application.changes.length > 0 ? (
              <Section title={`Before & after (${whole(application.changes.length)})`}>
                {application.changes.slice(0, 20).map((change) => {
                  const oKey = cellOverrideKey(change.row, change.targetColumn);
                  const currentVal = Object.prototype.hasOwnProperty.call(cellOverrides, oKey)
                    ? cellOverrides[oKey]!
                    : change.after;
                  return (
                    <Field
                      key={`${change.row}:${change.targetColumn}:${change.sourceIndex}`}
                      label={`Row ${change.row} ${change.targetColumn} (was: ${change.before || "blank"})`}
                      defaultValue={currentVal}
                      autoCapitalize="none"
                      autoCorrect={false}
                      onChangeText={(next) => {
                        setCellOverrides((prev) => ({ ...prev, [oKey]: next }));
                        if (preview) setMapperDirty(true);
                      }}
                    />
                  );
                })}
                <SectionFooter>
                  <Note>Edit any value above to override it before running the dry run.</Note>
                </SectionFooter>
              </Section>
            ) : null}

            <Section>
              <PrimaryButton
                label={busy ? "Running dry run…" : "Run dry run with mapped CSV"}
                disabled={!canRunMappedDryRun}
                onPress={() => {
                  if (!extracted || !extracted.ok) return;
                  const latest = applyCsvMappingAndCleanup(extracted, kind, plans, targets, cellOverrides);
                  void runDryRun(latest.canonicalCsv, fileName);
                }}
              />
            </Section>
          </>
        ) : null}

        {preview ? (
          <>
            {mapperDirty ? (
              <ErrorNote message="Mapping or cleanup changed. Run the dry run again before importing." />
            ) : null}
            <Section title="Dry run">
              <InfoRow label="Rows" value={whole(preview.rowCount)} />
              <InfoRow label="New" value={whole(preview.created)} />
              <InfoRow label="Updated" value={whole(preview.updated)} />
              <InfoRow label="Unchanged" value={whole(preview.unchanged)} />
            </Section>
            {preview.issues.length ? (
              <Section title="Fix these first">
                {preview.issues.map((issue: Preview["issues"][number], index: number) => (
                  <NavRow
                    key={index}
                    icon="warning"
                    iconColor={theme.danger}
                    title={issue.message}
                    subtitle={[issue.row != null ? `Row ${whole(issue.row)}` : null, issue.column].filter(Boolean).join(" · ") || undefined}
                  />
                ))}
                {preview.issuesCapped ? <Note>More issues not shown.</Note> : null}
              </Section>
            ) : null}
            <Section title="Changes">
              {preview.rows
                .filter((row: Preview["rows"][number]) => row.action !== "unchanged")
                .slice(0, 100)
                .map((row: Preview["rows"][number]) => (
                  <NavRow
                    key={`${row.key}-${row.changes.join(",")}`}
                    title={row.key}
                    subtitle={row.changes.join(", ") || undefined}
                    value={row.action.charAt(0).toUpperCase() + row.action.slice(1)}
                  />
                ))}
            </Section>
            <Section>
              <PrimaryButton
                label={`Import ${whole(preview.rowCount)} rows`}
                disabled={!preview.ok || busy || mapperDirty}
                onPress={() => void commit()}
              />
              <SectionFooter>
                <Note>All rows go in together, or none do.</Note>
              </SectionFooter>
            </Section>
          </>
        ) : null}

        {recent.data && recent.data.runs.length ? (
          <Section title="Recent imports">
            {recent.data.runs.map((row) => (
              <NavRow
                key={row.id}
                title={row.fileName ?? "Import"}
                subtitle={`${whole(row.created)} new · ${whole(row.updated)} updated · by ${row.actorName}`}
                value={formatDate(row.createdAt)}
              />
            ))}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
