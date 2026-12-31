import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  MONTHLY_SUMMARY_FIELD_MAX,
  MONTHLY_SUMMARY_NOTES_MAX,
  MONTHLY_SUMMARY_SECTION_LABELS,
  MONTHLY_SUMMARY_STATUS_LABELS,
  MONTHLY_SUMMARY_TITLE_MAX,
  formatMinor,
  monthlySummaryMarkdown,
  monthlySummaryPdf,
  readConvexError,
  type CurrencyBucket,
  type CurrencyPeriodDelta,
  type MonthlyExecutiveSnapshot,
  type MonthlyRiskModuleStatus,
  type MonthlySummarySectionKey,
  type MonthlySummaryStatus,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  FileDown,
  FileText,
  Info,
  RotateCw,
  Save,
  Sparkles,
  Unlock,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useMyAccess } from "~/components/access-gate";
import { PageSkeleton } from "~/components/loading";
import {
  FilterSelect,
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  formatWhen,
} from "~/components/page-kit";
import { useScoped } from "~/components/scope-notice";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";

const STATUS_TONES: Record<MonthlySummaryStatus, Tone> = {
  draft: "neutral",
  running: "warn",
  ready: "warn",
  approved: "good",
  failed: "bad",
};

const SECTION_TONES: Record<MonthlySummarySectionKey, Tone> = {
  spending: "neutral",
  inventory: "good",
  budgets: "warn",
  risks: "bad",
};

function formatBucketsInline(buckets: readonly CurrencyBucket[], emptyLabel = "None") {
  if (buckets.length === 0) return emptyLabel;
  return buckets.map((b) => `${formatMinor(b.amountMinor, b.currency)} (${b.count})`).join(" · ");
}

function formatDelta(delta: CurrencyPeriodDelta) {
  const sign = delta.deltaMinor > 0 ? "+" : delta.deltaMinor < 0 ? "-" : "";
  const amount = formatMinor(Math.abs(delta.deltaMinor), delta.currency);
  const pct = delta.deltaPct === null ? "" : ` (${delta.deltaPct > 0 ? "+" : ""}${delta.deltaPct}%)`;
  return `${delta.currency}: ${formatMinor(delta.currentMinor, delta.currency)} vs ${formatMinor(delta.priorMinor, delta.currency)} (${sign}${amount}${pct})`;
}

function moduleStatusNote(status: MonthlyRiskModuleStatus) {
  if (status === "module_off") return "Module off";
  if (status === "no_permission") return "No permission";
  return null;
}

function triggerDownload(body: string, fileName: string, contentType: string) {
  const blob = new Blob([body], { type: contentType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

type EditorFields = {
  title: string;
  overview: string;
  spendingSummary: string;
  inventorySummary: string;
  budgetSummary: string;
  risksSummary: string;
  nextSteps: string;
  ownerNotes: string;
};

const EMPTY_EDITOR: EditorFields = {
  title: "",
  overview: "",
  spendingSummary: "",
  inventorySummary: "",
  budgetSummary: "",
  risksSummary: "",
  nextSteps: "",
  ownerNotes: "",
};

export function MonthlyExecutiveSummaryView({
  initialSummaryId,
  initialPeriod,
}: {
  initialSummaryId?: Id<"monthlyExecutiveSummaries">;
  initialPeriod?: string;
}) {
  const access = useMyAccess();
  const scoped = useScoped();
  const hasPerms = Boolean(
    access?.permissions.includes("reports.read") && access?.permissions.includes("assets.read"),
  );
  const allowed = hasPerms && !scoped;

  const status = useQuery(api.monthlyExecutiveSummaries.status, allowed ? {} : "skip");
  const createSummary = useMutation(api.monthlyExecutiveSummaries.create);
  const retryAi = useMutation(api.monthlyExecutiveSummaries.retryAi);
  const saveDraft = useMutation(api.monthlyExecutiveSummaries.saveDraft);
  const applyAiDraft = useMutation(api.monthlyExecutiveSummaries.applyAiDraft);
  const setApproval = useMutation(api.monthlyExecutiveSummaries.setApproval);

  const [selectedId, setSelectedId] = useState<Id<"monthlyExecutiveSummaries"> | null>(initialSummaryId ?? null);
  const [period, setPeriod] = useState<string>(initialPeriod ?? "");
  const [creatingMode, setCreatingMode] = useState<null | "ai" | "manual">(null);
  const [retrying, setRetrying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applyingAi, setApplyingAi] = useState(false);
  const [approving, setApproving] = useState(false);

  const [editor, setEditor] = useState<EditorFields>(EMPTY_EDITOR);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (initialSummaryId) {
      setSelectedId(initialSummaryId);
      setDirty(false);
    }
  }, [initialSummaryId]);

  useEffect(() => {
    if (!status) return;
    if (!period) {
      const candidate =
        (initialPeriod && status.availablePeriods.some((p) => p.period === initialPeriod) ? initialPeriod : null) ??
        status.availablePeriods[1]?.period ??
        status.availablePeriods[0]?.period ??
        "";
      setPeriod(candidate);
    }
  }, [status, period, initialPeriod]);

  const effectiveId = selectedId ?? status?.latestSummary?.id ?? null;
  const detail = useQuery(
    api.monthlyExecutiveSummaries.get,
    allowed && effectiveId ? { summaryId: effectiveId } : "skip",
  );

  // Hydrate editor from server whenever switching summaries or receiving an update while clean.
  const loadedKey = detail ? `${detail.id}:${detail.editedDraft?.updatedAt ?? 0}` : "";
  useEffect(() => {
    if (!detail?.editedDraft || dirty) return;
    setEditor({
      title: detail.editedDraft.title,
      overview: detail.editedDraft.overview,
      spendingSummary: detail.editedDraft.spendingSummary,
      inventorySummary: detail.editedDraft.inventorySummary,
      budgetSummary: detail.editedDraft.budgetSummary,
      risksSummary: detail.editedDraft.risksSummary,
      nextSteps: detail.editedDraft.nextSteps,
      ownerNotes: detail.editedDraft.ownerNotes,
    });
  }, [loadedKey, detail?.editedDraft, dirty]);

  const exportDoc = useMemo(() => {
    if (!detail?.snapshot) return null;
    return {
      snapshot: detail.snapshot,
      edited: {
        ...editor,
        editedByOwner: detail.editedDraft?.editedByOwner ?? dirty,
        updatedAt: detail.editedDraft?.updatedAt ?? detail.updatedAt,
      },
      aiDraft: detail.aiDraft,
      status: detail.status,
      reviewedByName: detail.reviewedByName,
      reviewedAtDay: detail.reviewedAtDay,
    };
  }, [detail, editor, dirty]);

  if (access === undefined || (allowed && status === undefined)) {
    return <PageSkeleton variant="detail" label="Loading monthly executive summaries…" />;
  }

  if (scoped) {
    return (
      <Page>
        <Alert>
          <AlertTitle>All-locations access required</AlertTitle>
          <AlertDescription>
            Monthly executive summaries combine company-wide spending, inventory totals, and fiscal-year budgets, so
            they are available only to people with access to all locations.
          </AlertDescription>
        </Alert>
      </Page>
    );
  }

  if (!allowed || !status) {
    return (
      <Page>
        <Alert>
          <AlertTitle>Monthly executive summaries are closed</AlertTitle>
          <AlertDescription>
            Viewing monthly executive summaries requires Reports and Asset read permissions.
          </AlertDescription>
        </Alert>
      </Page>
    );
  }

  async function handleCreate(generateWithAi: boolean) {
    if (!period) {
      toast.error("Choose a month first.");
      return;
    }
    setCreatingMode(generateWithAi ? "ai" : "manual");
    try {
      const { summaryId } = await createSummary({ period, generateWithAi });
      setSelectedId(summaryId);
      setDirty(false);
      toast.success(generateWithAi ? "Drafting monthly executive summary with AI…" : "Manual monthly summary created.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not create the monthly executive summary."));
    } finally {
      setCreatingMode(null);
    }
  }

  async function handleRetryAi() {
    if (!detail) return;
    setRetrying(true);
    try {
      await retryAi({ summaryId: detail.id });
      toast.success("Retrying AI draft… Your manual edits are preserved.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not retry the AI draft."));
    } finally {
      setRetrying(false);
    }
  }

  async function handleSaveEdits() {
    if (!detail) return;
    setSaving(true);
    try {
      await saveDraft({
        summaryId: detail.id,
        ...editor,
      });
      setDirty(false);
      toast.success("Executive summary edits saved.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not save edits."));
    } finally {
      setSaving(false);
    }
  }

  async function handleApplyAiDraft() {
    if (!detail) return;
    setApplyingAi(true);
    try {
      await applyAiDraft({ summaryId: detail.id });
      setDirty(false);
      toast.success("Copied AI draft into the editor.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not apply the AI draft."));
    } finally {
      setApplyingAi(false);
    }
  }

  async function handleSetApproval(approved: boolean) {
    if (!detail) return;
    if (dirty) {
      toast.error("Save your edits first before changing review approval.");
      return;
    }
    setApproving(true);
    try {
      await setApproval({ summaryId: detail.id, approved });
      toast.success(approved ? "Marked reviewed and ready to share." : "Reopened as a draft.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not update review status."));
    } finally {
      setApproving(false);
    }
  }

  async function handleCopyMarkdown() {
    if (!exportDoc) return;
    try {
      await navigator.clipboard.writeText(monthlySummaryMarkdown(exportDoc));
      toast.success(
        detail?.status === "approved"
          ? "Reviewed executive summary copied as Markdown."
          : "Draft executive summary copied as Markdown.",
      );
    } catch {
      toast.error("Could not copy to clipboard.");
    }
  }

  function handleDownloadMarkdown() {
    if (!exportDoc || !detail) return;
    triggerDownload(
      monthlySummaryMarkdown(exportDoc),
      `executive-summary-${detail.period}.md`,
      "text/markdown;charset=utf-8",
    );
  }

  function handleDownloadPdf() {
    if (!exportDoc || !detail) return;
    triggerDownload(monthlySummaryPdf(exportDoc), `executive-summary-${detail.period}.pdf`, "application/pdf");
  }

  const updateField = <K extends keyof EditorFields>(key: K, value: EditorFields[K]) => {
    setEditor((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
  };

  const snapshot = detail?.snapshot ?? null;

  return (
    <Page>
      <PageHeader
        title="Monthly executive summary"
        description={`Draft, verify, and edit executive summaries of monthly spending, inventory changes, FY budget variances, and upcoming risks. Months follow ${status.timeZone}.`}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link to="/reports">
                <ArrowLeft />
                Reports
              </Link>
            </Button>
            <Button variant="outline" asChild>
              <Link to="/exports" search={{ kind: "month_end" }}>
                <FileDown />
                Month-end export
              </Link>
            </Button>
          </>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>Generate or switch summary</CardTitle>
          <CardDescription>
            Choose a month to snapshot totals. AI drafting uses only aggregate totals (no names, emails, or serials) and
            never shares anything until an admin enables it.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Toolbar>
            <FilterSelect
              id="monthly-summary-period"
              ariaLabel="Report month"
              value={period}
              onValueChange={setPeriod}
              options={status.availablePeriods.map((item, idx) => ({
                value: item.period,
                label: idx === 0 ? `${item.label} (in progress)` : item.label,
              }))}
            />
            {status.canCreate ? (
              <>
                <Button
                  type="button"
                  disabled={creatingMode !== null || !status.enabled || !period}
                  title={status.enabled ? undefined : (status.disabledReason ?? undefined)}
                  onClick={() => void handleCreate(true)}
                >
                  {creatingMode === "ai" ? <Spinner /> : <Sparkles />}
                  Draft with AI
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={creatingMode !== null || !period}
                  onClick={() => void handleCreate(false)}
                >
                  {creatingMode === "manual" ? <Spinner /> : <FileText />}
                  Create manual summary
                </Button>
              </>
            ) : null}
            {status.recentSummaries.length > 0 ? (
              <FilterSelect
                id="monthly-summary-history"
                ariaLabel="Recent summaries"
                value={effectiveId ?? ""}
                onValueChange={(value) => {
                  setSelectedId(value as Id<"monthlyExecutiveSummaries">);
                  setDirty(false);
                }}
                options={status.recentSummaries.map((item) => ({
                  value: item.id,
                  label: `${item.periodLabel} · ${MONTHLY_SUMMARY_STATUS_LABELS[item.status]}`,
                }))}
              />
            ) : null}
          </Toolbar>

          {!status.enabled ? (
            <Alert>
              <Info className="size-4" />
              <AlertTitle>AI drafting is turned off</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>
                  {status.disabledReason ?? "Monthly executive summary AI drafting is not enabled."}{" "}
                  You can still create and export manual summaries at any time.
                </span>
                {access?.permissions.includes("admin.access") ? (
                  <Link to="/admin/ai" className="font-medium underline">
                    Configure AI settings
                  </Link>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      {detail === undefined && effectiveId ? (
        <PageSkeleton variant="detail" label="Loading selected summary…" />
      ) : null}

      {!detail && !effectiveId ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No monthly executive summaries yet. Pick a month above and choose <strong>Draft with AI</strong> or{" "}
            <strong>Create manual summary</strong>.
          </CardContent>
        </Card>
      ) : null}

      {detail && snapshot ? (
        <div className="flex flex-col gap-6">
          {/* Status & metadata bar */}
          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-5">
              <div className="flex flex-wrap items-center gap-2">
                <ToneBadge tone={STATUS_TONES[detail.status]}>
                  {MONTHLY_SUMMARY_STATUS_LABELS[detail.status]}
                </ToneBadge>
                <ToneBadge tone="neutral">
                  {snapshot.periodLabel} ({snapshot.periodStartDay} to {snapshot.periodEndDay})
                </ToneBadge>
                <ToneBadge tone="neutral">
                  FY{snapshot.fiscalYear} Q{snapshot.fiscalQuarter}
                </ToneBadge>
                {snapshot.isPartialMonth ? (
                  <ToneBadge tone="warn">
                    Partial month ({snapshot.daysElapsed}/{snapshot.totalDaysInMonth} days)
                  </ToneBadge>
                ) : null}
                {snapshot.currenciesPresent.length > 0 ? (
                  <ToneBadge tone="neutral">
                    Currencies: {snapshot.currenciesPresent.join(", ")} (no conversion)
                  </ToneBadge>
                ) : (
                  <ToneBadge tone="muted">No monetary currencies recorded</ToneBadge>
                )}
              </div>
              <div className="text-xs text-muted-foreground">
                Owner: {detail.ownerName}
                {detail.readBy ? ` · AI: ${detail.readBy}` : " · Manual"}
                {detail.reviewedAt ? ` · Reviewed ${formatWhen(detail.reviewedAt)}` : ""}
              </div>
            </CardContent>
          </Card>

          {/* Running / failure / empty-month banners */}
          {detail.status === "running" ? (
            <Alert>
              <Spinner />
              <AlertTitle>Drafting executive summary with AI…</AlertTitle>
              <AlertDescription>
                Deterministic report totals are already ready below. Any edits you make will not be overwritten.
              </AlertDescription>
            </Alert>
          ) : null}

          {detail.status === "failed" ? (
            <Alert variant="destructive">
              <AlertTriangle className="size-4" />
              <AlertTitle>AI draft failed — manual work preserved</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  {detail.error ?? "The AI provider could not complete the draft."} All deterministic totals and your
                  manual edits remain intact below and can still be edited, approved, and exported.
                </span>
                {detail.canEdit && status.enabled ? (
                  <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={() => void handleRetryAi()}>
                    {retrying ? <Spinner /> : <RotateCw />}
                    Retry AI draft
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          {snapshot.isEmptyMonth ? (
            <Alert>
              <Info className="size-4" />
              <AlertTitle>Empty month ({snapshot.periodLabel})</AlertTitle>
              <AlertDescription>
                No invoices, asset purchases, sales, asset additions, or stock movements were recorded during{" "}
                {snapshot.periodLabel}. Month-end holdings, FY{snapshot.fiscalYear} budget context, and upcoming risks
                are shown below.
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Comparability card */}
          <Card>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                Period comparison ({snapshot.periodLabel} vs. {snapshot.comparison.priorPeriodLabel})
                <ToneBadge tone={snapshot.comparison.comparable ? "good" : "warn"}>
                  {snapshot.comparison.comparable ? "Comparable" : "Withheld — not comparable"}
                </ToneBadge>
              </CardTitle>
              <CardDescription>
                Month-over-month deltas are shown only when both months are complete, active, in the same fiscal year,
                and free of missing-cost gaps, without ever converting currencies.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-sm">
              {snapshot.comparison.comparable ? (
                <>
                  {detail.aiDraft?.comparisonNote ? <p>{detail.aiDraft.comparisonNote}</p> : null}
                  {snapshot.comparison.invoiceSpendDeltas.length > 0 ? (
                    <div>
                      <p className="font-medium">Invoice spend deltas</p>
                      <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                        {snapshot.comparison.invoiceSpendDeltas.map((d) => (
                          <li key={`inv-${d.currency}`}>{formatDelta(d)}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {snapshot.comparison.assetPurchaseDeltas.length > 0 ? (
                    <div>
                      <p className="font-medium">Asset purchase deltas</p>
                      <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                        {snapshot.comparison.assetPurchaseDeltas.map((d) => (
                          <li key={`pur-${d.currency}`}>{formatDelta(d)}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {snapshot.comparison.inventoryActivityDelta ? (
                    <p className="text-muted-foreground">
                      Inventory activity: {snapshot.comparison.inventoryActivityDelta.currentAssetsAdded} assets added
                      (prior: {snapshot.comparison.inventoryActivityDelta.priorAssetsAdded}) · stock receipts{" "}
                      {snapshot.comparison.inventoryActivityDelta.currentStockReceiptsUnits} units (prior:{" "}
                      {snapshot.comparison.inventoryActivityDelta.priorStockReceiptsUnits}) · stock issues{" "}
                      {snapshot.comparison.inventoryActivityDelta.currentStockIssuesUnits} units (prior:{" "}
                      {snapshot.comparison.inventoryActivityDelta.priorStockIssuesUnits}).
                    </p>
                  ) : null}
                </>
              ) : (
                <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                  {snapshot.comparison.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {/* Missing data disclosures */}
          {snapshot.missingDataItems.length > 0 ? (
            <Alert>
              <AlertTriangle className="size-4" />
              <AlertTitle>
                Data completeness & missing data ({snapshot.missingDataItems.length})
              </AlertTitle>
              <AlertDescription>
                <ul className="mt-1 list-disc space-y-1 pl-4">
                  {snapshot.missingDataItems.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Section-linked AI claims */}
          {detail.aiDraft && detail.aiDraft.claims.length > 0 ? (
            <Section
              title="Section-linked highlights"
              description="Each claim links to its underlying report section below and lists only currencies present in that section."
            >
              <div className="grid gap-3 md:grid-cols-2">
                {detail.aiDraft.claims.map((claim) => (
                  <Card key={claim.id}>
                    <CardContent className="flex flex-col gap-2 pt-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={`#section-${claim.section}`}
                          className="inline-flex items-center hover:opacity-80"
                        >
                          <ToneBadge tone={SECTION_TONES[claim.section]}>{claim.sectionLabel}</ToneBadge>
                        </a>
                        {claim.currencies.map((cur) => (
                          <ToneBadge key={cur} tone="neutral">
                            {cur}
                          </ToneBadge>
                        ))}
                      </div>
                      <p className="text-sm">{claim.text}</p>
                      {claim.caveat ? (
                        <p className="text-xs text-muted-foreground">Caveat: {claim.caveat}</p>
                      ) : null}
                    </CardContent>
                  </Card>
                ))}
              </div>
              {detail.aiDraft.dataCaveats.length > 0 ? (
                <div className="mt-3 rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">AI caveats</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4">
                    {detail.aiDraft.dataCaveats.map((caveat) => (
                      <li key={caveat}>{caveat}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </Section>
          ) : null}

          {/* Report owner review & edit form */}
          <Section
            title="Report owner review & export"
            description={
              detail.canEdit
                ? "Review and edit every section before marking approved and exporting or distributing."
                : `Read-only view. Only ${detail.ownerName} or an admin can edit or approve this summary.`
            }
          >
            <Card>
              <CardContent className="flex flex-col gap-4 pt-5">
                {detail.canEdit && detail.aiDraft && detail.editedDraft?.editedByOwner ? (
                  <Alert>
                    <Info className="size-4" />
                    <AlertTitle>Manual edits kept separate from AI draft</AlertTitle>
                    <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Your manual edits were preserved. You can review the AI claims above or replace the editor with
                        the latest AI draft.
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={applyingAi}
                        onClick={() => void handleApplyAiDraft()}
                      >
                        {applyingAi ? <Spinner /> : <Sparkles />}
                        Apply AI draft to editor
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : null}

                <Field>
                  <FieldLabel htmlFor="summary-title">Executive summary title</FieldLabel>
                  <Input
                    id="summary-title"
                    value={editor.title}
                    maxLength={MONTHLY_SUMMARY_TITLE_MAX}
                    disabled={!detail.canEdit}
                    onChange={(e) => updateField("title", e.target.value)}
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="summary-overview">Overview</FieldLabel>
                  <Textarea
                    id="summary-overview"
                    rows={3}
                    value={editor.overview}
                    maxLength={MONTHLY_SUMMARY_FIELD_MAX}
                    disabled={!detail.canEdit}
                    onChange={(e) => updateField("overview", e.target.value)}
                  />
                </Field>

                <div className="grid gap-4 md:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="summary-spending">
                      1. {MONTHLY_SUMMARY_SECTION_LABELS.spending}
                    </FieldLabel>
                    <Textarea
                      id="summary-spending"
                      rows={4}
                      value={editor.spendingSummary}
                      maxLength={MONTHLY_SUMMARY_FIELD_MAX}
                      disabled={!detail.canEdit}
                      onChange={(e) => updateField("spendingSummary", e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="summary-inventory">
                      2. {MONTHLY_SUMMARY_SECTION_LABELS.inventory}
                    </FieldLabel>
                    <Textarea
                      id="summary-inventory"
                      rows={4}
                      value={editor.inventorySummary}
                      maxLength={MONTHLY_SUMMARY_FIELD_MAX}
                      disabled={!detail.canEdit}
                      onChange={(e) => updateField("inventorySummary", e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="summary-budgets">
                      3. {MONTHLY_SUMMARY_SECTION_LABELS.budgets} (FY{snapshot.fiscalYear})
                    </FieldLabel>
                    <Textarea
                      id="summary-budgets"
                      rows={4}
                      value={editor.budgetSummary}
                      maxLength={MONTHLY_SUMMARY_FIELD_MAX}
                      disabled={!detail.canEdit}
                      onChange={(e) => updateField("budgetSummary", e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="summary-risks">
                      4. {MONTHLY_SUMMARY_SECTION_LABELS.risks} ({snapshot.risks.horizonDays} days)
                    </FieldLabel>
                    <Textarea
                      id="summary-risks"
                      rows={4}
                      value={editor.risksSummary}
                      maxLength={MONTHLY_SUMMARY_FIELD_MAX}
                      disabled={!detail.canEdit}
                      onChange={(e) => updateField("risksSummary", e.target.value)}
                    />
                  </Field>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="summary-next-steps">Recommended next steps</FieldLabel>
                    <Textarea
                      id="summary-next-steps"
                      rows={3}
                      value={editor.nextSteps}
                      maxLength={MONTHLY_SUMMARY_FIELD_MAX}
                      disabled={!detail.canEdit}
                      placeholder="- Follow up on missing invoice costs..."
                      onChange={(e) => updateField("nextSteps", e.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="summary-owner-notes">Reviewer notes</FieldLabel>
                    <Textarea
                      id="summary-owner-notes"
                      rows={3}
                      value={editor.ownerNotes}
                      maxLength={MONTHLY_SUMMARY_NOTES_MAX}
                      disabled={!detail.canEdit}
                      placeholder="Optional context for finance or leadership..."
                      onChange={(e) => updateField("ownerNotes", e.target.value)}
                    />
                    <FieldDescription>Included in Markdown and PDF exports.</FieldDescription>
                  </Field>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    {detail.canEdit ? (
                      <>
                        <Button
                          type="button"
                          disabled={saving || !dirty}
                          onClick={() => void handleSaveEdits()}
                        >
                          {saving ? <Spinner /> : <Save />}
                          Save edits
                        </Button>
                        {detail.status === "approved" ? (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={approving}
                            onClick={() => void handleSetApproval(false)}
                          >
                            {approving ? <Spinner /> : <Unlock />}
                            Reopen draft
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={approving || detail.status === "running" || dirty}
                            title={dirty ? "Save edits before marking reviewed" : undefined}
                            onClick={() => void handleSetApproval(true)}
                          >
                            {approving ? <Spinner /> : <CheckCircle2 />}
                            Mark reviewed & ready to share
                          </Button>
                        )}
                        {status.enabled && detail.status !== "running" ? (
                          <Button
                            type="button"
                            variant="ghost"
                            disabled={retrying}
                            onClick={() => void handleRetryAi()}
                          >
                            {retrying ? <Spinner /> : <RotateCw />}
                            {detail.aiDraft ? "Refresh AI draft" : "Draft with AI"}
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="outline" onClick={() => void handleCopyMarkdown()}>
                      <Copy />
                      Copy Markdown
                    </Button>
                    <Button type="button" variant="outline" onClick={handleDownloadMarkdown}>
                      <FileText />
                      Download .md
                    </Button>
                    <Button type="button" variant="outline" onClick={handleDownloadPdf}>
                      <FileDown />
                      Download PDF
                    </Button>
                  </div>
                </div>

                {detail.status !== "approved" ? (
                  <p className="text-xs text-muted-foreground">
                    Exports currently include a <strong>DRAFT</strong> watermark until the report owner marks this
                    summary reviewed.
                  </p>
                ) : null}
              </CardContent>
            </Card>
          </Section>

          {/* Grounded Report Sections */}
          <GroundedSnapshotSections snapshot={snapshot} />
        </div>
      ) : null}
    </Page>
  );
}

function GroundedSnapshotSections({ snapshot }: { snapshot: MonthlyExecutiveSnapshot }) {
  const { spending, inventory, budgets, risks } = snapshot;

  return (
    <div className="flex flex-col gap-6">
      {/* 1. Spending */}
      <div id="section-spending" className="scroll-mt-16">
        <Section
          title={`1. ${MONTHLY_SUMMARY_SECTION_LABELS.spending} (${snapshot.periodLabel})`}
          description="Monthly totals reported separately by currency without conversion."
        >
          <StatGrid>
            <StatTile
              label="Invoices"
              value={formatBucketsInline(spending.invoicesByCurrency, spending.invoicesAvailable ? "None" : "Module off")}
              hint={
                spending.invoicesAvailable
                  ? `${spending.invoiceCount} total · ${spending.invoicesMissingAmount} missing amount`
                  : "Invoices module is turned off"
              }
            />
            <StatTile
              label="Owned asset purchases"
              value={formatBucketsInline(spending.assetPurchasesByCurrency)}
              hint={`${spending.assetPurchaseCount} total · ${spending.assetPurchasesMissingCost} missing cost`}
            />
            <StatTile
              label="Asset sales proceeds"
              value={formatBucketsInline(spending.assetSalesByCurrency)}
              hint={`${spending.assetSaleCount} sales · ${spending.assetSalesMissingProceeds} missing proceeds`}
            />
          </StatGrid>
        </Section>
      </div>

      {/* 2. Inventory changes */}
      <div id="section-inventory" className="scroll-mt-16">
        <Section
          title={`2. ${MONTHLY_SUMMARY_SECTION_LABELS.inventory} (${snapshot.periodLabel})`}
          description="Asset additions, retirements/archives, disposals, and stock movements during the month."
        >
          <StatGrid>
            <StatTile
              label="Assets added"
              value={String(inventory.assetsAddedCount)}
              hint={`${inventory.assetsArchivedCount} archived · ${inventory.assetsDisposedCount} disposed`}
            />
            <StatTile
              label="Active assets at month end"
              value={String(inventory.activeAssetsAtEnd)}
              hint={`${inventory.activeAssetsMissingCost} owned assets missing cost`}
            />
            <StatTile
              label="Stock movements"
              value={
                inventory.inventoryAvailable
                  ? `+${inventory.stockReceiptsUnits} / -${inventory.stockIssuesUnits}`
                  : "Unavailable"
              }
              hint={
                inventory.inventoryAvailable
                  ? `${inventory.stockReceiptsCount} receipts · ${inventory.stockIssuesCount} issues · net ${inventory.stockNetUnitChange >= 0 ? "+" : ""}${inventory.stockNetUnitChange} units`
                  : "Inventory module off or no read permission"
              }
            />
            <StatTile
              label="Stock on hand at month end"
              value={inventory.inventoryAvailable ? `${inventory.stockUnitsAtEnd} units` : "—"}
              hint={
                inventory.inventoryAvailable
                  ? `${inventory.stockItemsAtEnd} items · ${inventory.stockItemsMissingCost} missing unit cost`
                  : undefined
              }
            />
          </StatGrid>
        </Section>
      </div>

      {/* 3. Budget variances */}
      <div id="section-budgets" className="scroll-mt-16">
        <Section
          title={`3. ${MONTHLY_SUMMARY_SECTION_LABELS.budgets} (FY${budgets.fiscalYear})`}
          description={`Fiscal year ${budgets.fiscalStartDay} to ${budgets.fiscalEndDay} · ${budgets.configuredBudgetCount} budgets configured · ${budgets.overBudgetCount} over budget.`}
        >
          <TableFrame className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Cost center</TableHead>
                  <TableHead>Currency</TableHead>
                  <TableHead className="text-right">Budget</TableHead>
                  <TableHead className="text-right">Actual spend</TableHead>
                  <TableHead className="text-right">Sale proceeds</TableHead>
                  <TableHead className="text-right">Remaining</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {budgets.rows.length === 0 ? (
                  <TableMessage colSpan={7}>
                    No cost-center budgets or FY{budgets.fiscalYear} asset spend recorded yet.
                  </TableMessage>
                ) : (
                  budgets.rows.map((row) => (
                    <TableRow key={`${row.costCenter}-${row.currency}`}>
                      <TableCell className="font-medium">{row.costCenter}</TableCell>
                      <TableCell>{row.currency}</TableCell>
                      <TableCell className="text-right">
                        {row.budgetMinor === null ? "—" : formatMinor(row.budgetMinor, row.currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatMinor(row.actualMinor, row.currency)} ({row.assetCount})
                      </TableCell>
                      <TableCell className="text-right">
                        {row.proceedsMinor > 0 ? formatMinor(row.proceedsMinor, row.currency) : "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        {row.remainingMinor === null ? "—" : formatMinor(row.remainingMinor, row.currency)}
                      </TableCell>
                      <TableCell>
                        {row.budgetMinor === null ? (
                          <ToneBadge tone="muted">No budget</ToneBadge>
                        ) : row.overBudget ? (
                          <ToneBadge tone="bad">
                            Over{row.variancePct !== null ? ` (+${row.variancePct}%)` : ""}
                          </ToneBadge>
                        ) : (
                          <ToneBadge tone="good">
                            Within{row.variancePct !== null ? ` (${row.variancePct}%)` : ""}
                          </ToneBadge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
          {budgets.unassignedSpendByCurrency.length > 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">
              FY{budgets.fiscalYear} spend without a cost center:{" "}
              {formatBucketsInline(budgets.unassignedSpendByCurrency)}.
            </p>
          ) : null}
        </Section>
      </div>

      {/* 4. Upcoming risks */}
      <div id="section-risks" className="scroll-mt-16">
        <Section
          title={`4. ${MONTHLY_SUMMARY_SECTION_LABELS.risks} (next ${risks.horizonDays} days)`}
          description={`As of ${risks.asOfDay}. Modules that are off or outside your role are explicitly marked.`}
        >
          <StatGrid>
            <StatTile
              label="Warranties expiring"
              value={String(risks.warrantiesExpiringCount)}
              hint={`${risks.warrantiesExpiredActiveCount} already expired · ${risks.assetsMissingWarrantyCount} missing date`}
            />
            <StatTile
              label="Hardware refresh due"
              value={risks.refreshPolicyCount > 0 ? String(risks.refreshDueCount) : "No policy"}
              hint={`${risks.refreshPolicyCount} category refresh ${risks.refreshPolicyCount === 1 ? "policy" : "policies"}`}
            />
            <StatTile
              label="Open reliability reviews"
              value={moduleStatusNote(risks.supportStatus) ?? String(risks.openReliabilityReviewsCount)}
              hint={risks.supportStatus === "available" ? "Assets flagged from repeat support tickets" : undefined}
            />
            <StatTile
              label="Contracts ending / decision due"
              value={moduleStatusNote(risks.contractsStatus) ?? String(risks.contractsExpiringCount)}
              hint={
                risks.contractsStatus === "available"
                  ? `${risks.contractsDecisionPassedCount} past notice deadline`
                  : undefined
              }
            />
            <StatTile
              label="Software licenses renewing"
              value={moduleStatusNote(risks.licensesStatus) ?? String(risks.licensesRenewingCount)}
            />
            <StatTile
              label="Low stock items"
              value={moduleStatusNote(risks.inventoryStatus) ?? String(risks.lowStockItemsCount)}
            />
          </StatGrid>
        </Section>
      </div>
    </div>
  );
}
