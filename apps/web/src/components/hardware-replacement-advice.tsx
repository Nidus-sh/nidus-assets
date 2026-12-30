import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  AI_PROVIDER_LABELS,
  HARDWARE_REPLACEMENT_DECISIONS,
  HARDWARE_REPLACEMENT_DECISION_LABELS,
  HARDWARE_REPLACEMENT_PRIORITIES,
  HARDWARE_REPLACEMENT_PRIORITY_LABELS,
  TICKET_CLASSIFICATION_LABELS,
  formatMinor,
  readConvexError,
  type AiProvider,
  type HardwareAssetEvidenceSnapshot,
  type HardwareReplacementDecision,
  type HardwareReplacementDecisionStatus,
  type HardwareReplacementPriority,
  type HardwareReplacementRecommendation,
  type TicketClassification,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  HelpCircle,
  RotateCw,
  ShieldAlert,
  Sparkles,
  Wrench,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { OptionSelect } from "~/components/option-select";
import { Section, formatDate } from "~/components/page-kit";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";

export type AssetAdviceBadgeInfo = {
  priority: HardwareReplacementPriority;
  decisionStatus: HardwareReplacementDecisionStatus;
  plannedQuarter: string | null;
};

type Props = {
  initialRunId?: string;
  onAdviceByAsset?: (map: ReadonlyMap<string, AssetAdviceBadgeInfo>) => void;
};

function readerLabel(readBy: string | null): string | null {
  if (!readBy) return null;
  const [provider, ...rest] = readBy.split(":");
  const model = rest.join(":");
  if (!provider || !model) return readBy;
  const label = AI_PROVIDER_LABELS[provider as AiProvider];
  return label ? `${label} (${model})` : readBy;
}

const PRIORITY_TONE: Record<HardwareReplacementPriority, Tone> = {
  urgent: "bad",
  high: "warn",
  moderate: "info",
  watch: "neutral",
};

const DECISION_TONE: Record<HardwareReplacementDecisionStatus, Tone> = {
  open: "neutral",
  planned: "good",
  dismissed: "muted",
};

function policySummaryText(asset: HardwareAssetEvidenceSnapshot): string {
  if (!asset.policyBasis) return "No category refresh policy";
  const basisText =
    asset.policyBasis === "warranty"
      ? "Warranty end"
      : `${asset.policyMonths ?? "?"} months after purchase`;
  if (!asset.policyDueDay || asset.policyFiscalYear === null || asset.policyQuarter === null) {
    return `Date missing (${basisText})`;
  }
  const overdue =
    asset.policyOverdueDays !== null && asset.policyOverdueDays > 0
      ? ` · overdue by ${asset.policyOverdueDays}d`
      : "";
  return `FY${asset.policyFiscalYear} Q${asset.policyQuarter} · ${asset.policyDueDay} (${basisText}${overdue})`;
}

/**
 * AI-assisted hardware replacement prioritization extending Hardware refresh forecast (#217).
 * Shows reasons, supporting repair & support records, policy dates alongside suggestions,
 * explicit missing-vs-clean history status, and human replacement decisions without ever
 * changing asset records automatically.
 */
export function HardwareReplacementAdvice({ initialRunId, onAdviceByAsset }: Props) {
  const status = useQuery(api.hardwareReplacements.status, {});
  const startRun = useMutation(api.hardwareReplacements.start);
  const retryRun = useMutation(api.hardwareReplacements.retry);
  const updateDecision = useMutation(api.hardwareReplacements.updateDecision);
  const updateManualNotes = useMutation(api.hardwareReplacements.updateManualNotes);

  const [selectedRunId, setSelectedRunId] = useState<Id<"hardwareReplacementRuns"> | null>(
    initialRunId ? (initialRunId as Id<"hardwareReplacementRuns">) : null,
  );
  const activeRunId = selectedRunId ?? status?.latestRun?.id ?? null;
  const runData = useQuery(
    api.hardwareReplacements.get,
    activeRunId ? { runId: activeRunId } : "skip",
  );

  const [starting, setStarting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);
  const [draftNotes, setDraftNotes] = useState("");
  const [notesTouched, setNotesTouched] = useState(false);
  const [priorityFilter, setPriorityFilter] = useState<HardwareReplacementPriority | "all">("all");
  const [decisionFilter, setDecisionFilter] = useState<HardwareReplacementDecisionStatus | "all">("all");

  // Sync manual notes when switching runs without clobbering active typing.
  const runIdKey = runData?.run.id ?? null;
  const serverNotes = runData?.run.manualNotes ?? "";
  useEffect(() => {
    setNotesTouched(false);
    setDraftNotes(serverNotes);
  }, [runIdKey, serverNotes]);

  const snapshot = runData?.snapshot ?? null;
  const result = runData?.result ?? null;
  const decisions = useMemo(() => runData?.decisions ?? {}, [runData?.decisions]);
  const assetById = useMemo(
    () => new Map((snapshot?.assets ?? []).map((asset) => [asset.assetId, asset])),
    [snapshot?.assets],
  );

  useEffect(() => {
    if (!onAdviceByAsset) return;
    const map = new Map<string, AssetAdviceBadgeInfo>();
    for (const rec of result?.recommendations ?? []) {
      const decision = decisions[rec.id];
      map.set(rec.assetId, {
        priority: rec.priority,
        decisionStatus: decision?.status ?? "open",
        plannedQuarter: decision?.plannedQuarter ?? null,
      });
    }
    onAdviceByAsset(map);
  }, [result, decisions, onAdviceByAsset]);

  const filteredRecommendations = useMemo(() => {
    return (result?.recommendations ?? []).filter((rec) => {
      if (priorityFilter !== "all" && rec.priority !== priorityFilter) return false;
      const decisionStatus = decisions[rec.id]?.status ?? "open";
      if (decisionFilter !== "all" && decisionStatus !== decisionFilter) return false;
      return true;
    });
  }, [result?.recommendations, priorityFilter, decisionFilter, decisions]);

  if (status === undefined) return null;

  const coverage = snapshot?.coverage ?? status.coverage;
  const activeRun = runData?.run ?? null;

  async function handleStart() {
    setStarting(true);
    try {
      const started = await startRun({
        ...(draftNotes.trim() ? { manualNotes: draftNotes.trim() } : {}),
      });
      setSelectedRunId(started.runId);
      setNotesTouched(false);
      toast.success("Hardware replacement prioritization started.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not start hardware replacement recommendations."));
    } finally {
      setStarting(false);
    }
  }

  async function handleRetry() {
    if (!activeRun) return;
    setRetrying(true);
    try {
      await retryRun({ runId: activeRun.id });
      toast.success("Hardware replacement analysis restarted.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not restart hardware replacement analysis."));
    } finally {
      setRetrying(false);
    }
  }

  async function handleSaveNotes() {
    if (!activeRun) return;
    setSavingNotes(true);
    try {
      await updateManualNotes({ runId: activeRun.id, manualNotes: draftNotes });
      setNotesTouched(false);
      toast.success("Planning notes saved.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not save planning notes."));
    } finally {
      setSavingNotes(false);
    }
  }

  const runIsRunning = activeRun?.status === "running";

  return (
    <Section
      title="Prioritized replacements (AI)"
      description={
        status.readBy
          ? `Weighs asset age, warranty status, repair costs, and linked support history alongside policy dates using ${readerLabel(status.readBy)}. Assets are never changed automatically.`
          : "Weighs asset age, warranty status, repair costs, and linked support history alongside policy dates. Assets are never changed automatically."
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {status.recentRuns.length > 1 ? (
            <OptionSelect
              ariaLabel="Replacement review run"
              className="w-56"
              value={activeRunId ?? ""}
              onValueChange={(value) => setSelectedRunId(value as Id<"hardwareReplacementRuns">)}
              options={status.recentRuns.map((item) => ({
                value: item.id,
                label: `${formatDate(item.createdAt)} · ${
                  item.status === "ready"
                    ? `${item.recommendationCount} prioritized`
                    : item.status === "failed"
                      ? "Failed"
                      : "Running…"
                }`,
              }))}
            />
          ) : null}
          {status.canManage ? (
            <Button
              type="button"
              size="sm"
              disabled={!status.enabled || starting || runIsRunning || status.ownedAssetCount === 0}
              onClick={() => void handleStart()}
            >
              {starting ? <Spinner /> : <Sparkles />}
              {status.latestRun ? "Run fresh analysis" : "Prioritize replacements"}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-5">
        {/* Evidence coverage bar: explicitly distinguishes available history from missing history */}
        <div className="grid gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-1 rounded-lg border bg-background p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Wrench className="size-3.5 text-muted-foreground" />
                Repair &amp; maintenance history
              </span>
              <ToneBadge tone={coverage.repairs.status === "available" ? "good" : "warn"}>
                {coverage.repairs.status === "available" ? "Tracked" : "Missing history"}
              </ToneBadge>
            </div>
            <p className="text-xs text-muted-foreground">{coverage.repairs.reason}</p>
          </div>
          <div className="flex flex-col gap-1 rounded-lg border bg-background p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <ShieldAlert className="size-3.5 text-muted-foreground" />
                Support &amp; Freshdesk history
              </span>
              <ToneBadge tone={coverage.support.status === "available" ? "good" : "warn"}>
                {coverage.support.status === "available" ? "Tracked" : "Missing history"}
              </ToneBadge>
            </div>
            <p className="text-xs text-muted-foreground">{coverage.support.reason}</p>
          </div>
        </div>

        {!status.enabled ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3.5 py-2.5 text-sm text-muted-foreground">
            <span>{status.disabledReason ?? "Hardware replacement recommendations are off."}</span>
            {!status.aiConfigured ? (
              <Link to="/admin/ai" className="text-foreground underline underline-offset-4">
                AI settings
              </Link>
            ) : null}
          </div>
        ) : null}

        {activeRun?.status === "running" ? (
          <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
            <Spinner />
            Evaluating {activeRun.evaluatedAssets} owned device{activeRun.evaluatedAssets === 1 ? "" : "s"}
            {activeRun.readBy ? ` with ${readerLabel(activeRun.readBy)}` : ""}… Policy dates remain visible below.
          </div>
        ) : null}

        {activeRun?.status === "failed" ? (
          <Alert variant="destructive">
            <AlertTitle>Hardware replacement analysis failed</AlertTitle>
            <AlertDescription className="flex flex-col gap-3">
              <span>
                {activeRun.error ?? "The AI provider could not complete this review."} Your planning notes, saved
                decisions, and policy-based forecast below are unchanged.
              </span>
              {status.canManage ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={retrying || !status.enabled}
                    onClick={() => void handleRetry()}
                  >
                    {retrying ? <Spinner /> : <RotateCw />}
                    Try again
                  </Button>
                </div>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        {/* Deterministic summary strip (shown even if AI failed, once a snapshot exists) */}
        {runData?.summary ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <ToneBadge tone="neutral">
              {runData.summary.evaluatedAssets} of {runData.summary.totalOwnedAssets} owned devices evaluated
            </ToneBadge>
            {runData.summary.overduePolicyCount > 0 ? (
              <ToneBadge tone="bad">{runData.summary.overduePolicyCount} past policy due</ToneBadge>
            ) : null}
            {runData.summary.expiredWarrantyCount > 0 ? (
              <ToneBadge tone="warn">{runData.summary.expiredWarrantyCount} expired warranty</ToneBadge>
            ) : null}
            {runData.summary.withRepairsCount > 0 ? (
              <ToneBadge tone="info">{runData.summary.withRepairsCount} with repairs</ToneBadge>
            ) : null}
            {runData.summary.withSupportTicketsCount > 0 ? (
              <ToneBadge tone="info">{runData.summary.withSupportTicketsCount} with support tickets</ToneBadge>
            ) : null}
            {runData.summary.cleanTrackedCount > 0 ? (
              <ToneBadge tone="good">{runData.summary.cleanTrackedCount} verified clean</ToneBadge>
            ) : null}
            {runData.summary.missingAgeCount > 0 ? (
              <ToneBadge tone="muted">{runData.summary.missingAgeCount} missing purchase date</ToneBadge>
            ) : null}
            {runData.summary.missingWarrantyCount > 0 ? (
              <ToneBadge tone="muted">{runData.summary.missingWarrantyCount} missing warranty</ToneBadge>
            ) : null}
          </div>
        ) : null}

        {/* Completed AI recommendations */}
        {activeRun?.status === "ready" && result ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3.5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium text-foreground">{result.overview}</p>
                {status.canManage ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={retrying || !status.enabled}
                    onClick={() => void handleRetry()}
                  >
                    {retrying ? <Spinner /> : <RotateCw />}
                    Refresh analysis
                  </Button>
                ) : null}
              </div>
              {result.caveats.length > 0 ? (
                <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                  {result.caveats.map((caveat, index) => (
                    <li key={index}>{caveat}</li>
                  ))}
                </ul>
              ) : null}
            </div>

            {result.recommendations.length > 0 ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">
                    {filteredRecommendations.length} of {result.recommendations.length} prioritized device
                    {result.recommendations.length === 1 ? "" : "s"}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    <OptionSelect
                      ariaLabel="Filter by priority"
                      className="w-40"
                      value={priorityFilter}
                      onValueChange={(value) => setPriorityFilter(value as HardwareReplacementPriority | "all")}
                      options={[
                        { value: "all", label: "All priorities" },
                        ...HARDWARE_REPLACEMENT_PRIORITIES.map((value) => ({
                          value,
                          label: HARDWARE_REPLACEMENT_PRIORITY_LABELS[value],
                        })),
                      ]}
                    />
                    <OptionSelect
                      ariaLabel="Filter by decision"
                      className="w-48"
                      value={decisionFilter}
                      onValueChange={(value) =>
                        setDecisionFilter(value as HardwareReplacementDecisionStatus | "all")
                      }
                      options={[
                        { value: "all", label: "All decisions" },
                        ...HARDWARE_REPLACEMENT_DECISIONS.map((value) => ({
                          value,
                          label: HARDWARE_REPLACEMENT_DECISION_LABELS[value],
                        })),
                      ]}
                    />
                  </div>
                </div>

                {filteredRecommendations.length === 0 ? (
                  <p className="rounded-lg border p-4 text-sm text-muted-foreground">
                    No prioritized devices match the selected filters.
                  </p>
                ) : (
                  <div className="flex flex-col gap-3">
                    {filteredRecommendations.map((rec) => {
                      const asset = assetById.get(rec.assetId);
                      if (!asset) return null;
                      return (
                        <RecommendationCard
                          key={rec.id}
                          runId={activeRun.id}
                          recommendation={rec}
                          asset={asset}
                          decision={decisions[rec.id] ?? null}
                          canManage={runData?.canManage ?? false}
                          onSaveDecision={async (input) => {
                            await updateDecision({
                              runId: activeRun.id,
                              recommendationId: rec.id,
                              status: input.status,
                              plannedQuarter: input.plannedQuarter,
                              note: input.note,
                            });
                          }}
                        />
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center gap-2 rounded-lg border p-4 text-sm text-muted-foreground">
                <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                No devices currently require acceleration ahead of the policy-based schedule below.
              </div>
            )}
          </div>
        ) : null}

        {/* Manual planning notes — preserved across retries and provider failures */}
        <div className="flex flex-col gap-2 border-t pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="hw-replacement-notes" className="text-sm font-medium">
              Manual planning notes
            </label>
            {activeRun && status.canManage ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={savingNotes || !notesTouched}
                onClick={() => void handleSaveNotes()}
              >
                {savingNotes ? <Spinner /> : null}
                Save notes
              </Button>
            ) : null}
          </div>
          <Textarea
            id="hw-replacement-notes"
            value={draftNotes}
            disabled={!status.canManage}
            rows={2}
            placeholder="Record budget constraints, department timing, or vendor lead times (preserved if AI fails or refreshes)…"
            onChange={(event) => {
              setDraftNotes(event.target.value);
              setNotesTouched(true);
            }}
          />
        </div>
      </div>
    </Section>
  );
}

function RecommendationCard({
  recommendation,
  asset,
  decision,
  canManage,
  onSaveDecision,
}: {
  runId: Id<"hardwareReplacementRuns">;
  recommendation: HardwareReplacementRecommendation;
  asset: HardwareAssetEvidenceSnapshot;
  decision: HardwareReplacementDecision | null;
  canManage: boolean;
  onSaveDecision: (input: {
    status: HardwareReplacementDecisionStatus;
    plannedQuarter: string | null;
    note: string;
  }) => Promise<void>;
}) {
  const [status, setStatus] = useState<HardwareReplacementDecisionStatus>(decision?.status ?? "open");
  const [plannedQuarter, setPlannedQuarter] = useState(decision?.plannedQuarter ?? "");
  const [note, setNote] = useState(decision?.note ?? "");
  const [saving, setSaving] = useState(false);

  const decisionStamp = decision?.updatedAt ?? 0;
  useEffect(() => {
    setStatus(decision?.status ?? "open");
    setPlannedQuarter(decision?.plannedQuarter ?? "");
    setNote(decision?.note ?? "");
  }, [decisionStamp, decision?.status, decision?.plannedQuarter, decision?.note]);

  const citedRepairs = useMemo(() => {
    const ids = new Set(recommendation.repairIds);
    return asset.repairs.filter((repair) => ids.has(repair.id));
  }, [asset.repairs, recommendation.repairIds]);

  const citedTickets = useMemo(() => {
    const ids = new Set(recommendation.ticketIds);
    return asset.tickets.filter((ticket) => ids.has(ticket.id));
  }, [asset.tickets, recommendation.ticketIds]);

  const repairSpendText =
    asset.repairSpendByCurrency.length > 0
      ? asset.repairSpendByCurrency.map((row) => formatMinor(row.amountMinor, row.currency)).join(" + ")
      : null;

  const dirty =
    status !== (decision?.status ?? "open") ||
    (status === "planned" ? plannedQuarter.trim() : "") !== (decision?.plannedQuarter ?? "") ||
    note.trim() !== (decision?.note ?? "");

  async function submitDecision() {
    setSaving(true);
    try {
      await onSaveDecision({
        status,
        plannedQuarter: status === "planned" ? plannedQuarter.trim() || null : null,
        note: note.trim(),
      });
      toast.success(`Decision saved for ${asset.assetTag}.`);
    } catch (error) {
      toast.error(readConvexError(error, "Could not save replacement decision."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-background p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <ToneBadge tone={PRIORITY_TONE[recommendation.priority]}>
              {HARDWARE_REPLACEMENT_PRIORITY_LABELS[recommendation.priority]}
            </ToneBadge>
            <Link
              to="/assets/$assetId"
              params={{ assetId: asset.assetId }}
              className="font-medium text-primary hover:underline"
            >
              {asset.assetTag} · {asset.name}
            </Link>
            <ToneBadge tone={DECISION_TONE[decision?.status ?? "open"]}>
              {HARDWARE_REPLACEMENT_DECISION_LABELS[decision?.status ?? "open"]}
              {decision?.status === "planned" && decision.plannedQuarter ? ` · ${decision.plannedQuarter}` : ""}
            </ToneBadge>
          </div>
          <p className="text-xs text-muted-foreground">
            {[
              asset.category,
              [asset.make, asset.model].filter(Boolean).join(" ") || null,
              asset.costCenter ?? "No cost center",
              asset.locationName,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {asset.replacementCurrency && asset.replacementEstimateMinor !== null ? (
          <div className="text-right text-xs tabular-nums">
            <div className="font-medium text-foreground">
              {formatMinor(asset.replacementEstimateMinor, asset.replacementCurrency)}
            </div>
            <div className="text-muted-foreground">
              {asset.priceSource === "category" ? "Category estimate" : "Purchase cost"}
            </div>
          </div>
        ) : null}
      </div>

      {/* Policy-based date alongside AI suggestion */}
      <div className="grid gap-2 rounded-md border bg-muted/25 p-3 text-xs md:grid-cols-2">
        <div>
          <span className="font-medium text-muted-foreground">Policy-based date</span>
          <p className="mt-0.5 text-sm font-medium text-foreground">{policySummaryText(asset)}</p>
        </div>
        <div>
          <span className="font-medium text-muted-foreground">AI suggestion</span>
          <p className="mt-0.5 text-sm font-medium text-foreground">{recommendation.recommendedTiming}</p>
          <p className="mt-0.5 text-muted-foreground">{recommendation.summary}</p>
        </div>
      </div>

      {/* 4-column evidence strip: Age, Warranty, Repairs, Support */}
      <div className="grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border p-2.5">
          <div className="flex items-center justify-between gap-1 text-muted-foreground">
            <span>Age</span>
            <ToneBadge tone={asset.ageStatus === "recorded" ? "neutral" : "warn"}>
              {asset.ageStatus === "recorded" ? "Recorded" : "Missing"}
            </ToneBadge>
          </div>
          <p className="mt-1 font-medium">
            {asset.ageMonths !== null ? `${asset.ageMonths} months` : "Purchase date missing"}
          </p>
          {asset.purchaseDay ? <p className="text-muted-foreground">Bought {asset.purchaseDay}</p> : null}
        </div>

        <div className="rounded-md border p-2.5">
          <div className="flex items-center justify-between gap-1 text-muted-foreground">
            <span>Warranty</span>
            <ToneBadge
              tone={
                asset.warrantyStatus === "expired"
                  ? "bad"
                  : asset.warrantyStatus === "expiring_soon"
                    ? "warn"
                    : asset.warrantyStatus === "active"
                      ? "good"
                      : "warn"
              }
            >
              {asset.warrantyStatus === "expired"
                ? "Expired"
                : asset.warrantyStatus === "expiring_soon"
                  ? "Expiring"
                  : asset.warrantyStatus === "active"
                    ? "Active"
                    : "Missing"}
            </ToneBadge>
          </div>
          <p className="mt-1 font-medium">
            {asset.warrantyExpiresDay ?? "No warranty date"}
          </p>
          {asset.warrantyDaysRemaining !== null ? (
            <p className="text-muted-foreground">
              {asset.warrantyDaysRemaining < 0
                ? `${Math.abs(asset.warrantyDaysRemaining)}d ago`
                : `In ${asset.warrantyDaysRemaining}d`}
            </p>
          ) : null}
        </div>

        <div className="rounded-md border p-2.5">
          <div className="flex items-center justify-between gap-1 text-muted-foreground">
            <span>Repairs</span>
            <ToneBadge
              tone={
                asset.repairHistoryStatus === "missing"
                  ? "warn"
                  : asset.repairHistoryStatus === "clean"
                    ? "good"
                    : "info"
              }
            >
              {asset.repairHistoryStatus === "missing"
                ? "Missing history"
                : asset.repairHistoryStatus === "clean"
                  ? "Clean"
                  : `${asset.repairCount} logged`}
            </ToneBadge>
          </div>
          <p className="mt-1 font-medium">
            {asset.repairHistoryStatus === "missing"
              ? "Not tracked"
              : asset.repairHistoryStatus === "clean"
                ? "0 repairs logged"
                : repairSpendText ?? `${asset.repairCount} repair${asset.repairCount === 1 ? "" : "s"}`}
          </p>
          {asset.repairCostSharePct !== null ? (
            <p className="text-muted-foreground">{asset.repairCostSharePct}% of asset cost</p>
          ) : asset.openRepairCount > 0 ? (
            <p className="text-muted-foreground">{asset.openRepairCount} currently open</p>
          ) : null}
        </div>

        <div className="rounded-md border p-2.5">
          <div className="flex items-center justify-between gap-1 text-muted-foreground">
            <span>Support</span>
            <ToneBadge
              tone={
                asset.supportHistoryStatus === "missing"
                  ? "warn"
                  : asset.supportHistoryStatus === "clean"
                    ? "good"
                    : asset.openReliabilityReview
                      ? "bad"
                      : "info"
              }
            >
              {asset.supportHistoryStatus === "missing"
                ? "Missing history"
                : asset.supportHistoryStatus === "clean"
                  ? "Clean"
                  : `${asset.totalTicketCount} ticket${asset.totalTicketCount === 1 ? "" : "s"}`}
            </ToneBadge>
          </div>
          <p className="mt-1 font-medium">
            {asset.supportHistoryStatus === "missing"
              ? "Not connected"
              : asset.supportHistoryStatus === "clean"
                ? "0 linked tickets"
                : `${asset.qualifyingTicketCount90d} qualifying in 90d`}
          </p>
          {asset.openReliabilityReview ? (
            <p className="text-destructive">Open reliability review</p>
          ) : asset.recurringTicketCount90d > 0 ? (
            <p className="text-muted-foreground">{asset.recurringTicketCount90d} recurring</p>
          ) : null}
        </div>
      </div>

      {/* Reasons */}
      <div className="flex flex-col gap-1 text-sm">
        <span className="text-xs font-medium text-muted-foreground">Reasons for prioritizing</span>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {recommendation.reasons.map((reason, idx) => (
            <li key={idx}>{reason}</li>
          ))}
        </ul>
        <p className="mt-1 text-xs text-muted-foreground">
          Suggested next step: {recommendation.recommendedAction}
        </p>
      </div>

      {/* Missing history / data gaps callout */}
      {recommendation.dataGaps.length > 0 ? (
        <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
          <HelpCircle className="mt-0.5 size-3.5 shrink-0" />
          <div className="flex flex-col gap-0.5">
            <span className="font-medium">Missing or incomplete history (not treated as clean)</span>
            {recommendation.dataGaps.map((gap, index) => (
              <span key={index}>{gap}</span>
            ))}
          </div>
        </div>
      ) : null}

      {/* Supporting records */}
      {citedRepairs.length > 0 || citedTickets.length > 0 || asset.openReliabilityReview ? (
        <div className="flex flex-col gap-2 rounded-md border bg-muted/20 p-3 text-xs">
          <span className="font-medium text-muted-foreground">Supporting records</span>
          {asset.openReliabilityReview ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-destructive">
                <AlertTriangle className="size-3.5" />
                Open reliability review ({asset.openReliabilityReview.qualifyingTicketCount} qualifying,{" "}
                {asset.openReliabilityReview.recurringIncidentCount} recurring · opened{" "}
                {asset.openReliabilityReview.openedDay})
              </span>
              <Link to="/assets/$assetId" params={{ assetId: asset.assetId }} className="underline underline-offset-4">
                Inspect asset
              </Link>
            </div>
          ) : null}
          {citedRepairs.map((repair) => (
            <div key={repair.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="font-medium">Repair:</span> {repair.title} ({repair.kind} · {repair.status} ·{" "}
                {repair.openedDay})
                {repair.costMinor !== null && repair.currency
                  ? ` · ${formatMinor(repair.costMinor, repair.currency)}`
                  : " · cost missing"}
              </span>
              <Link to="/assets/$assetId" params={{ assetId: asset.assetId }} className="underline underline-offset-4">
                View on asset
              </Link>
            </div>
          ))}
          {citedTickets.map((ticket) => (
            <div key={ticket.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="font-medium">
                  {ticket.providerLabel} #{ticket.ref}:
                </span>{" "}
                {ticket.subject} (
                {TICKET_CLASSIFICATION_LABELS[ticket.classification as TicketClassification] ?? ticket.classification} ·{" "}
                {ticket.openedDay})
              </span>
              <div className="flex items-center gap-2">
                {ticket.url ? (
                  <a
                    href={ticket.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 underline underline-offset-4"
                  >
                    Open ticket
                    <ExternalLink className="size-3" />
                  </a>
                ) : null}
                <Link to="/assets/$assetId" params={{ assetId: asset.assetId }} className="underline underline-offset-4">
                  Asset
                </Link>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Human decision controls — never modifies the asset */}
      {canManage ? (
        <div className="flex flex-col gap-2 border-t pt-3">
          <div className="grid gap-2 md:grid-cols-[12rem_9rem_minmax(0,1fr)_auto]">
            <OptionSelect
              ariaLabel={`Decision for ${asset.assetTag}`}
              value={status}
              onValueChange={(value) => setStatus(value as HardwareReplacementDecisionStatus)}
              options={HARDWARE_REPLACEMENT_DECISIONS.map((value) => ({
                value,
                label: HARDWARE_REPLACEMENT_DECISION_LABELS[value],
              }))}
            />
            <Input
              aria-label={`Planned quarter for ${asset.assetTag}`}
              placeholder="e.g. FY2027 Q2"
              value={plannedQuarter}
              disabled={status !== "planned"}
              maxLength={32}
              onChange={(event) => setPlannedQuarter(event.target.value)}
            />
            <Input
              aria-label={`Decision note for ${asset.assetTag}`}
              placeholder="Optional note (does not modify the asset record)"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            <Button type="button" size="sm" variant="outline" disabled={saving || !dirty} onClick={() => void submitDecision()}>
              {saving ? <Spinner /> : null}
              Save decision
            </Button>
          </div>
          {decision ? (
            <p className="text-xs text-muted-foreground">
              Last updated by {decision.updatedByName} on {formatDate(decision.updatedAt)}.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
