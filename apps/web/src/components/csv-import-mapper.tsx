import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CSV_IMPORT_ASSIST_DATE_FORMAT_LABELS,
  CSV_IMPORT_ASSIST_DATE_FORMATS,
  LEADING_ZERO_SENSITIVE_COLUMNS,
  applyCsvMappingAndCleanup,
  buildCsvTargetFields,
  cellOverrideKey,
  defaultManualCsvPlan,
  detectColumnDateFormat,
  extractCsvPreviewSample,
  extractCsvRecords,
  isDateTarget,
  isEnumTarget,
  isUppercaseTarget,
  isWholeNumberTarget,
  parseImportDate,
  parseImportMoney,
  readConvexError,
  sanitizeCleanupForTarget,
  type CsvAssistSuggestion,
  type CsvCellOverrideMap,
  type CsvColumnCleanup,
  type CsvColumnPlan,
  type CsvDateFormatMode,
  type CsvDuplicateFlag,
  type CsvTargetField,
  type ImportKind,
} from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, CheckCircle2, RefreshCw, RotateCcw, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { OptionSelect } from "~/components/option-select";
import { TableFrame, TableMessage } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";

const IGNORE_VALUE = "__ignore__";

const DATE_FORMAT_OPTIONS = CSV_IMPORT_ASSIST_DATE_FORMATS.map((value) => ({
  value,
  label: CSV_IMPORT_ASSIST_DATE_FORMAT_LABELS[value],
}));

export function CsvImportMapper({
  kind,
  fileName,
  rawCsv,
  checking,
  disabled,
  onRunDryRun,
  onDirtyChange,
}: {
  kind: ImportKind;
  fileName: string;
  rawCsv: string;
  checking: boolean;
  disabled: boolean;
  onRunDryRun: (canonicalCsv: string) => void;
  onDirtyChange?: () => void;
}) {
  const status = useQuery(api.csvImportAssist.status, { kind });
  const startAssist = useMutation(api.csvImportAssist.start);
  const retryAssist = useMutation(api.csvImportAssist.retry);

  const extracted = useMemo(() => extractCsvRecords(rawCsv), [rawCsv]);
  const targets: CsvTargetField[] = useMemo(
    () => status?.targets ?? buildCsvTargetFields(kind),
    [status?.targets, kind],
  );
  const targetOptions = useMemo(
    () => [
      { value: IGNORE_VALUE, label: "Ignore column" },
      ...targets.map((field) => ({
        value: field.key,
        label:
          field.kind === "standard"
            ? `${field.key}${field.required === "always" ? " (required)" : field.required === "create" ? " (new rows)" : ""}`
            : field.label,
      })),
    ],
    [targets],
  );

  const [plans, setPlans] = useState<CsvColumnPlan[]>(() =>
    extracted.ok ? defaultManualCsvPlan(extracted, kind, buildCsvTargetFields(kind)) : [],
  );
  const [touchedColumns, setTouchedColumns] = useState<Set<number>>(() => new Set());
  const [cellOverrides, setCellOverrides] = useState<CsvCellOverrideMap>({});
  const [activeRunId, setActiveRunId] = useState<Id<"csvImportAssistRuns"> | null>(null);
  const [startingAi, setStartingAi] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [appliedSuggestion, setAppliedSuggestion] = useState<CsvAssistSuggestion | null>(null);
  const [keptManualCount, setKeptManualCount] = useState(0);
  const appliedRunStamp = useRef<string | null>(null);
  const syncedTargets = useRef(false);

  // Re-run baseline header match once server custom/record targets load if user has not edited anything yet.
  useEffect(() => {
    if (!extracted.ok || !status?.targets || syncedTargets.current) return;
    syncedTargets.current = true;
    if (touchedColumns.size === 0 && !activeRunId) {
      setPlans(defaultManualCsvPlan(extracted, kind, status.targets));
    }
  }, [extracted, status?.targets, kind, touchedColumns.size, activeRunId]);

  const activeRun = useQuery(api.csvImportAssist.get, activeRunId ? { runId: activeRunId } : "skip");

  // Merge AI suggestion into unedited columns when run finishes (preserving any manual edits!).
  useEffect(() => {
    if (!activeRun || activeRun.status !== "ready" || !activeRun.suggestion) return;
    const stamp = `${activeRun.id}:${activeRun.updatedAt}`;
    if (appliedRunStamp.current === stamp) return;
    appliedRunStamp.current = stamp;

    const suggestion = activeRun.suggestion;
    setAppliedSuggestion(suggestion);
    setStartError(null);

    const kept = suggestion.columns.filter((col) => touchedColumns.has(col.sourceIndex)).length;
    setPlans((current) => {
      const byIndex = new Map(suggestion.columns.map((col) => [col.sourceIndex, col]));
      return current.map((plan) => {
        if (touchedColumns.has(plan.sourceIndex)) {
          return plan;
        }
        const suggested = byIndex.get(plan.sourceIndex);
        return suggested ?? plan;
      });
    });
    setKeptManualCount(kept);
    onDirtyChange?.();
    toast.success(
      kept > 0
        ? `AI suggestions applied. Kept your ${kept} manual column override${kept === 1 ? "" : "s"}.`
        : "AI column mappings and cleanup suggestions applied.",
    );
  }, [activeRun, touchedColumns, onDirtyChange]);

  const application = useMemo(() => {
    if (!extracted.ok) return null;
    return applyCsvMappingAndCleanup(extracted, kind, plans, targets, cellOverrides);
  }, [extracted, kind, plans, targets, cellOverrides]);

  const duplicateArgs = useMemo(() => {
    if (!application || status?.scopeBlocked) return null;
    if (application.extractedKeys.length === 0 && application.extractedSerials.length === 0) return null;
    return {
      kind,
      keys: application.extractedKeys,
      ...(kind === "assets" ? { serials: application.extractedSerials } : {}),
    };
  }, [application, kind, status?.scopeBlocked]);

  const serverDuplicates = useQuery(api.csvImportAssist.checkDuplicates, duplicateArgs ?? "skip");

  const allDuplicates: CsvDuplicateFlag[] = useMemo(() => {
    if (!application) return [];
    return [...application.inFileDuplicates, ...(serverDuplicates?.flags ?? [])];
  }, [application, serverDuplicates?.flags]);

  if (!extracted.ok) {
    return (
      <Alert variant="destructive">
        <AlertTriangle className="size-4" />
        <AlertTitle>Could not read CSV</AlertTitle>
        <AlertDescription>
          {extracted.row !== null ? `Row ${extracted.row}: ` : ""}
          {extracted.error}
        </AlertDescription>
      </Alert>
    );
  }

  const aiRunning = startingAi || activeRun?.status === "running";
  const aiFailedError =
    startError ?? (activeRun?.status === "failed" ? activeRun.error ?? "AI mapping failed." : null);

  function updateColumn(sourceIndex: number, updater: (plan: CsvColumnPlan) => CsvColumnPlan) {
    setPlans((current) => current.map((plan) => (plan.sourceIndex === sourceIndex ? updater(plan) : plan)));
    setTouchedColumns((prev) => {
      const next = new Set(prev);
      next.add(sourceIndex);
      return next;
    });
    onDirtyChange?.();
  }

  function setColumnTarget(sourceIndex: number, nextTarget: string | null) {
    updateColumn(sourceIndex, (plan) => {
      const values = extracted.ok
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
      const nextCleanup = sanitizeCleanupForTarget(nextTarget, suggested, targets);
      return {
        ...plan,
        targetColumn: nextTarget,
        confidence: nextTarget ? "clear" : "unmapped",
        reason: nextTarget ? "Mapped manually" : "Ignored",
        cleanup: nextCleanup,
      };
    });
  }

  function updateColumnCleanup(sourceIndex: number, patch: Partial<CsvColumnCleanup>) {
    updateColumn(sourceIndex, (plan) => ({
      ...plan,
      cleanup: sanitizeCleanupForTarget(plan.targetColumn, { ...plan.cleanup, ...patch }, targets),
    }));
  }

  function setCellOverride(row: number, targetColumn: string, value: string) {
    const key = cellOverrideKey(row, targetColumn);
    setCellOverrides((current) => ({ ...current, [key]: value }));
    onDirtyChange?.();
  }

  function clearCellOverride(row: number, targetColumn: string) {
    const key = cellOverrideKey(row, targetColumn);
    setCellOverrides((current) => {
      if (!Object.prototype.hasOwnProperty.call(current, key)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    onDirtyChange?.();
  }

  function resetToBaseline() {
    if (!extracted.ok) return;
    setPlans(defaultManualCsvPlan(extracted, kind, targets));
    setTouchedColumns(new Set());
    setCellOverrides({});
    setKeptManualCount(0);
    onDirtyChange?.();
  }

  function applyAiToAllColumns() {
    if (!appliedSuggestion) return;
    const byIndex = new Map(appliedSuggestion.columns.map((col) => [col.sourceIndex, col]));
    setPlans((current) => current.map((plan) => byIndex.get(plan.sourceIndex) ?? plan));
    setTouchedColumns(new Set());
    setKeptManualCount(0);
    onDirtyChange?.();
    toast.success("Applied AI suggestions to every column.");
  }

  async function requestAiSuggestions() {
    if (!extracted.ok) return;
    setStartingAi(true);
    setStartError(null);
    try {
      if (activeRun && activeRun.status === "failed") {
        const res = await retryAssist({ runId: activeRun.id });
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
    } catch (error) {
      const message = readConvexError(error, "Could not start AI CSV mapping.");
      setStartError(message);
      toast.error(message);
    } finally {
      setStartingAi(false);
    }
  }

  const canRunDryRun =
    Boolean(application) &&
    application!.mappedColumnCount > 0 &&
    application!.missingRequiredColumns.length === 0 &&
    application!.duplicateTargetColumns.length === 0 &&
    !checking &&
    !disabled;

  const overrideCount = Object.keys(cellOverrides).length;
  const duplicateErrorCount = allDuplicates.filter((d) => d.severity === "error").length;

  return (
    <div className="flex flex-col gap-5 rounded-lg border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-base font-semibold">Map & clean columns before dry run</h3>
          <p className="text-sm text-muted-foreground">
            {fileName} · {extracted.rows.length} {extracted.rows.length === 1 ? "row" : "rows"} ·{" "}
            {application?.mappedColumnCount ?? 0} of {extracted.headers.length} columns mapped
            {application && application.totalChangedCells > 0
              ? ` · ${application.totalChangedCells} cell${application.totalChangedCells === 1 ? "" : "s"} cleaned`
              : ""}
            {overrideCount > 0 ? ` · ${overrideCount} manual override${overrideCount === 1 ? "" : "s"}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {status?.enabled ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={aiRunning || disabled}
              onClick={() => void requestAiSuggestions()}
            >
              {aiRunning ? <Spinner /> : <Sparkles />}
              {aiRunning
                ? "Analyzing sample…"
                : activeRun?.status === "failed"
                  ? "Try AI again"
                  : appliedSuggestion
                    ? "Re-run AI suggestion"
                    : "Suggest with AI"}
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={resetToBaseline}>
            <RotateCcw />
            Reset
          </Button>
        </div>
      </div>

      {status && !status.enabled ? (
        <p className="text-xs text-muted-foreground">
          {status.scopeBlocked
            ? status.disabledReason
            : "AI mapping is off. Map and clean columns manually below, or an admin can turn on AI CSV mapping in Administration → AI."}
        </p>
      ) : status?.enabled ? (
        <p className="text-xs text-muted-foreground">
          AI mapping sends only the column headers, up to 10 sample rows, and your allowed import column names to{" "}
          <span className="font-mono">{status.readBy}</span>. Existing inventory stays in Nidus.
        </p>
      ) : null}

      {aiFailedError ? (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertTitle>AI suggestion unavailable</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{aiFailedError} Your manual column mappings, cleanup choices, and overrides were kept.</span>
            {status?.enabled ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={aiRunning || disabled}
                onClick={() => void requestAiSuggestions()}
              >
                <RefreshCw />
                Try again
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {appliedSuggestion ? (
        <Alert>
          <CheckCircle2 className="size-4" />
          <AlertTitle>AI suggestion ready</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{appliedSuggestion.summary}</p>
            {appliedSuggestion.duplicateHints.length > 0 ? (
              <ul className="list-disc pl-5 text-xs">
                {appliedSuggestion.duplicateHints.map((hint, idx) => (
                  <li key={idx}>{hint}</li>
                ))}
              </ul>
            ) : null}
            {keptManualCount > 0 ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-xs text-muted-foreground">
                  Kept {keptManualCount} column{keptManualCount === 1 ? "" : "s"} you edited manually.
                </span>
                <Button type="button" variant="outline" size="sm" onClick={applyAiToAllColumns}>
                  Apply AI to all columns
                </Button>
              </div>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {application &&
      (application.missingRequiredColumns.length > 0 ||
        application.duplicateTargetColumns.length > 0 ||
        application.ambiguousColumns.length > 0) ? (
        <Alert variant={application.missingRequiredColumns.length > 0 || application.duplicateTargetColumns.length > 0 ? "destructive" : "default"}>
          <AlertTriangle className="size-4" />
          <AlertTitle>Check column mappings</AlertTitle>
          <AlertDescription className="space-y-1 text-sm">
            {application.missingRequiredColumns.length > 0 ? (
              <p>
                Map a column to required field:{" "}
                <span className="font-mono">{application.missingRequiredColumns.join(", ")}</span>.
              </p>
            ) : null}
            {application.duplicateTargetColumns.length > 0 ? (
              <p>
                More than one source column maps to:{" "}
                <span className="font-mono">{application.duplicateTargetColumns.join(", ")}</span>. Keep only one.
              </p>
            ) : null}
            {application.ambiguousColumns.length > 0 ? (
              <p>
                {application.ambiguousColumns.length} ambiguous header
                {application.ambiguousColumns.length === 1 ? "" : "s"} need confirmation below.
              </p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {application && (application.warnings.length > 0 || (appliedSuggestion?.warnings.length ?? 0) > 0) ? (
        <div className="rounded-md border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground space-y-1">
          <p className="font-medium text-foreground">Data checks & leading-zero protection</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {[...new Set([...application.warnings, ...(appliedSuggestion?.warnings ?? [])])].map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Column mapping & per-column cleanup table */}
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-56">Uploaded column</TableHead>
              <TableHead className="w-60">Nidus field</TableHead>
              <TableHead className="w-36">Status</TableHead>
              <TableHead>Per-column cleanup</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plans.map((plan) => {
              const sampleValues = extracted.rows
                .slice(0, 3)
                .map((row) => row.cells[plan.sourceIndex] ?? "")
                .filter((val) => val.trim() !== "");
              const stats = application?.columnStats[plan.sourceIndex];
              const isManual = touchedColumns.has(plan.sourceIndex);
              const showDate = isDateTarget(plan.targetColumn, targets);
              const showCurrency = plan.targetColumn === "purchase_cost";
              const showEnum = isEnumTarget(plan.targetColumn, targets);
              const showUppercase = isUppercaseTarget(plan.targetColumn);
              const showSplitSerials = plan.targetColumn === "additional_serials";
              const showWholeCommas = isWholeNumberTarget(plan.targetColumn, targets);
              const leadingZeroProtected =
                plan.targetColumn !== null && LEADING_ZERO_SENSITIVE_COLUMNS.has(plan.targetColumn);

              return (
                <TableRow key={plan.sourceIndex}>
                  <TableCell className="align-top whitespace-normal">
                    <div className="font-medium text-sm">{plan.sourceHeader}</div>
                    {sampleValues.length > 0 ? (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {sampleValues.map((val, idx) => (
                          <code
                            key={idx}
                            className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                          >
                            {val.length > 26 ? `${val.slice(0, 25)}…` : val}
                          </code>
                        ))}
                      </div>
                    ) : (
                      <div className="mt-1 text-xs text-muted-foreground">All blank in preview</div>
                    )}
                    {stats && stats.leadingZeroCount > 0 ? (
                      <div className="mt-1.5">
                        <ToneBadge tone="info">
                          {leadingZeroProtected ? "Leading zeros kept" : `${stats.leadingZeroCount} leading-zero value${stats.leadingZeroCount === 1 ? "" : "s"}`}
                        </ToneBadge>
                      </div>
                    ) : null}
                    {stats && stats.scientificNotationCount > 0 ? (
                      <div className="mt-1.5">
                        <ToneBadge tone="bad">Scientific notation</ToneBadge>
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="align-top whitespace-normal">
                    <OptionSelect
                      ariaLabel={`Target column for ${plan.sourceHeader}`}
                      value={plan.targetColumn ?? IGNORE_VALUE}
                      onValueChange={(value) => setColumnTarget(plan.sourceIndex, value === IGNORE_VALUE ? null : value)}
                      options={targetOptions}
                      disabled={disabled}
                    />
                    {plan.confidence === "ambiguous" && plan.suggestedAlternatives.length > 0 ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        <span className="text-[11px] text-muted-foreground">Try:</span>
                        {plan.suggestedAlternatives.map((alt) => (
                          <button
                            key={alt}
                            type="button"
                            className="rounded border px-1.5 py-0.5 font-mono text-[11px] hover:bg-muted"
                            onClick={() => setColumnTarget(plan.sourceIndex, alt)}
                          >
                            {alt}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="align-top whitespace-normal">
                    <div className="flex flex-col gap-1">
                      <div>
                        {isManual ? (
                          <ToneBadge tone="info">Manual</ToneBadge>
                        ) : plan.confidence === "ambiguous" ? (
                          <ToneBadge tone="warn">Ambiguous</ToneBadge>
                        ) : plan.targetColumn ? (
                          <ToneBadge tone="good">Clear</ToneBadge>
                        ) : (
                          <ToneBadge tone="muted">Ignored</ToneBadge>
                        )}
                      </div>
                      {plan.reason ? <p className="text-xs text-muted-foreground">{plan.reason}</p> : null}
                    </div>
                  </TableCell>
                  <TableCell className="align-top whitespace-normal">
                    {!plan.targetColumn ? (
                      <span className="text-xs text-muted-foreground">Column will be skipped.</span>
                    ) : (
                      <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                          <label className="flex items-center gap-1.5">
                            <Checkbox
                              checked={plan.cleanup.trimWhitespace}
                              onCheckedChange={(checked) =>
                                updateColumnCleanup(plan.sourceIndex, { trimWhitespace: checked === true })
                              }
                            />
                            <span>Trim spaces</span>
                          </label>
                          {showCurrency ? (
                            <label className="flex items-center gap-1.5">
                              <Checkbox
                                checked={plan.cleanup.stripCurrency}
                                onCheckedChange={(checked) =>
                                  updateColumnCleanup(plan.sourceIndex, { stripCurrency: checked === true })
                                }
                              />
                              <span>Strip $ and commas</span>
                            </label>
                          ) : null}
                          {showEnum ? (
                            <label className="flex items-center gap-1.5">
                              <Checkbox
                                checked={plan.cleanup.normalizeEnum}
                                onCheckedChange={(checked) =>
                                  updateColumnCleanup(plan.sourceIndex, { normalizeEnum: checked === true })
                                }
                              />
                              <span>Normalize labels</span>
                            </label>
                          ) : null}
                          {showUppercase ? (
                            <label className="flex items-center gap-1.5">
                              <Checkbox
                                checked={plan.cleanup.uppercase}
                                onCheckedChange={(checked) =>
                                  updateColumnCleanup(plan.sourceIndex, { uppercase: checked === true })
                                }
                              />
                              <span>Uppercase</span>
                            </label>
                          ) : null}
                          {showSplitSerials ? (
                            <label className="flex items-center gap-1.5">
                              <Checkbox
                                checked={plan.cleanup.splitSerials}
                                onCheckedChange={(checked) =>
                                  updateColumnCleanup(plan.sourceIndex, { splitSerials: checked === true })
                                }
                              />
                              <span>Split serials with ;</span>
                            </label>
                          ) : null}
                          {showWholeCommas ? (
                            <label className="flex items-center gap-1.5">
                              <Checkbox
                                checked={plan.cleanup.stripCommasWhole}
                                onCheckedChange={(checked) =>
                                  updateColumnCleanup(plan.sourceIndex, { stripCommasWhole: checked === true })
                                }
                              />
                              <span>Strip commas</span>
                            </label>
                          ) : null}
                        </div>

                        {showDate ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs text-muted-foreground">Date format:</span>
                            <div className="w-52">
                              <OptionSelect
                                ariaLabel={`Date format for ${plan.sourceHeader}`}
                                value={plan.cleanup.dateFormat}
                                onValueChange={(value) =>
                                  updateColumnCleanup(plan.sourceIndex, { dateFormat: value as CsvDateFormatMode })
                                }
                                options={DATE_FORMAT_OPTIONS}
                                disabled={disabled}
                              />
                            </div>
                            {stats && stats.ambiguousDateCount > 0 ? (
                              <ToneBadge tone="warn">
                                {stats.ambiguousDateCount} ambiguous date{stats.ambiguousDateCount === 1 ? "" : "s"}
                              </ToneBadge>
                            ) : null}
                          </div>
                        ) : null}

                        {stats && (stats.changedCount > 0 || stats.warningCount > 0) ? (
                          <p className="text-[11px] text-muted-foreground">
                            {stats.changedCount > 0
                              ? `${stats.changedCount} cell${stats.changedCount === 1 ? "" : "s"} cleaned`
                              : ""}
                            {stats.changedCount > 0 && stats.warningCount > 0 ? " · " : ""}
                            {stats.warningCount > 0
                              ? `${stats.warningCount} warning${stats.warningCount === 1 ? "" : "s"}`
                              : ""}
                          </p>
                        ) : null}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableFrame>

      {/* Likely duplicates (in-file + existing Nidus inventory) */}
      {allDuplicates.length > 0 ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold">Likely duplicates & existing matches</h4>
            <ToneBadge tone={duplicateErrorCount > 0 ? "bad" : "warn"}>
              {allDuplicates.length} flagged
            </ToneBadge>
          </div>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-24">Level</TableHead>
                  <TableHead className="w-28">Rows</TableHead>
                  <TableHead className="w-40">Value</TableHead>
                  <TableHead>Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {allDuplicates.map((flag) => (
                  <TableRow key={flag.id}>
                    <TableCell>
                      <ToneBadge tone={flag.severity === "error" ? "bad" : "warn"}>
                        {flag.severity === "error" ? "Conflict" : "Review"}
                      </ToneBadge>
                    </TableCell>
                    <TableCell className="tabular-nums text-xs">{flag.rows.join(", ")}</TableCell>
                    <TableCell className="font-mono text-xs">{flag.value}</TableCell>
                    <TableCell className="text-sm whitespace-normal">{flag.message}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableFrame>
        </div>
      ) : null}

      {/* Before / after values & manual cell overrides */}
      {application ? (
        <Tabs defaultValue={application.changes.length > 0 ? "changes" : "preview"}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList>
              <TabsTrigger value="changes">
                Before & after ({application.changes.length}
                {application.changesCapped ? "+" : ""})
              </TabsTrigger>
              <TabsTrigger value="preview">
                Mapped preview (first {application.previewRows.length})
              </TabsTrigger>
            </TabsList>
            <p className="text-xs text-muted-foreground">
              Override any cell before running the dry run.
            </p>
          </div>

          <TabsContent value="changes" className="mt-3">
            <TableFrame>
              <Table stack={false}>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-16">Row</TableHead>
                    <TableHead className="w-36">Column</TableHead>
                    <TableHead>Before</TableHead>
                    <TableHead>After</TableHead>
                    <TableHead className="w-56">Override before dry run</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {application.changes.length === 0 ? (
                    <TableMessage colSpan={5}>
                      No cell values changed by cleanup rules. Switch to Mapped preview to inspect or override individual cells.
                    </TableMessage>
                  ) : (
                    application.changes.map((change) => {
                      const oKey = cellOverrideKey(change.row, change.targetColumn);
                      const hasOverride = Object.prototype.hasOwnProperty.call(cellOverrides, oKey);
                      return (
                        <TableRow key={`${change.row}:${change.targetColumn}:${change.sourceIndex}`}>
                          <TableCell className="tabular-nums text-xs">{change.row}</TableCell>
                          <TableCell className="font-mono text-xs">{change.targetColumn}</TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground whitespace-normal">
                            {change.before || "—"}
                          </TableCell>
                          <TableCell className="whitespace-normal">
                            <div className="font-mono text-xs font-medium">{change.after || "—"}</div>
                            {change.note ? (
                              <div className={`mt-0.5 text-[11px] ${change.warning ? "text-destructive" : "text-muted-foreground"}`}>
                                {change.note}
                              </div>
                            ) : null}
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1.5">
                              <Input
                                aria-label={`Override row ${change.row} ${change.targetColumn}`}
                                className="h-8 font-mono text-xs"
                                value={hasOverride ? cellOverrides[oKey]! : change.after}
                                onChange={(event) =>
                                  setCellOverride(change.row, change.targetColumn, event.target.value)
                                }
                              />
                              {hasOverride ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 px-2 text-xs"
                                  onClick={() => clearCellOverride(change.row, change.targetColumn)}
                                >
                                  Undo
                                </Button>
                              ) : null}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                  {application.changesCapped ? (
                    <TableMessage colSpan={5}>
                      Showing the first {application.changes.length} changed or flagged cells. All rows will be cleaned in the dry run.
                    </TableMessage>
                  ) : null}
                </TableBody>
              </Table>
            </TableFrame>
          </TabsContent>

          <TabsContent value="preview" className="mt-3">
            <TableFrame>
              <Table stack={false}>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-16">Row</TableHead>
                    {(application.previewRows[0]?.cells ?? []).map((cell) => (
                      <TableHead key={cell.targetColumn} className="font-mono text-xs">
                        {cell.targetColumn}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {application.previewRows.length === 0 ? (
                    <TableMessage colSpan={2}>Map at least one column to preview rows.</TableMessage>
                  ) : (
                    application.previewRows.map((row) => (
                      <TableRow key={row.row}>
                        <TableCell className="tabular-nums text-xs align-top">{row.row}</TableCell>
                        {row.cells.map((cell) => {
                          const oKey = cellOverrideKey(row.row, cell.targetColumn);
                          const hasOverride = Object.prototype.hasOwnProperty.call(cellOverrides, oKey);
                          return (
                            <TableCell key={cell.targetColumn} className="align-top min-w-36 whitespace-normal">
                              {cell.changed ? (
                                <div className="mb-1 font-mono text-[11px] text-muted-foreground line-through">
                                  {cell.before || "—"}
                                </div>
                              ) : null}
                              <Input
                                aria-label={`Preview value row ${row.row} ${cell.targetColumn}`}
                                className={`h-7 font-mono text-xs ${cell.warning ? "border-destructive" : ""}`}
                                value={hasOverride ? cellOverrides[oKey]! : cell.after}
                                onChange={(event) => setCellOverride(row.row, cell.targetColumn, event.target.value)}
                              />
                              {cell.warning ? (
                                <p className="mt-0.5 text-[11px] text-destructive">{cell.warning}</p>
                              ) : null}
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableFrame>
          </TabsContent>
        </Tabs>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <p className="text-xs text-muted-foreground">
          Running the dry run checks every row against current Nidus validation and duplicate rules. Nothing is saved until you commit in Step 3.
        </p>
        <Button
          type="button"
          disabled={!canRunDryRun}
          onClick={() => {
            if (application) onRunDryRun(application.canonicalCsv);
          }}
        >
          {checking ? <Spinner /> : null}
          {checking ? "Running dry run…" : "Run dry run with mapped CSV"}
        </Button>
      </div>
    </div>
  );
}
