import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  AI_PROVIDER_LABELS,
  TICKET_SUMMARY_MANUAL_NOTES_MAX,
  TICKET_SUMMARY_REVIEW_LABELS,
  TICKET_SUMMARY_REVIEW_STATUSES,
  TICKET_SUMMARY_SEVERITY_LABELS,
  TICKET_SUMMARY_WINDOW_LABELS,
  TICKET_SUMMARY_WINDOWS,
  TICKETING_PROVIDER_LABELS,
  TICKETING_PROVIDERS,
  readConvexError,
  type AiProvider,
  type TicketSummaryFinding,
  type TicketSummaryFindingDecision,
  type TicketSummaryFindingKind,
  type TicketSummaryGroupRollup,
  type TicketSummaryReviewStatus,
  type TicketSummaryScope,
  type TicketSummarySeverity,
  type TicketSummarySnapshot,
  type TicketSummaryTicketEvidence,
  type TicketSummaryWindowDays,
  type TicketingProvider,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import {
  AlertTriangle,
  CalendarRange,
  CheckCircle2,
  ExternalLink,
  HelpCircle,
  Info,
  Laptop,
  MapPin,
  RotateCw,
  Sparkles,
  Wrench,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { OptionSelect } from "~/components/option-select";
import { Section, formatDate } from "~/components/page-kit";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";

type Props = {
  scope: TicketSummaryScope;
  assetId?: Id<"assets">;
  initialRunId?: string;
};

const SEVERITY_TONE: Record<TicketSummarySeverity, Tone> = {
  high: "bad",
  moderate: "warn",
  watch: "info",
};

const REVIEW_TONE: Record<TicketSummaryReviewStatus, Tone> = {
  open: "neutral",
  investigating: "info",
  resolved: "good",
  dismissed: "muted",
};

const KIND_LABELS: Record<TicketSummaryFindingKind, string> = {
  asset_history: "Asset history",
  model: "By model",
  location: "By location",
};

function readerLabel(readBy: string | null): string | null {
  if (!readBy) return null;
  const [provider, ...rest] = readBy.split(":");
  const model = rest.join(":");
  if (!provider || !model) return readBy;
  const label = AI_PROVIDER_LABELS[provider as AiProvider];
  return label ? `${label} (${model})` : readBy;
}

function periodText(startDay: string | null, endDay: string | null, fallback: string): string {
  if (startDay && endDay) return startDay === endDay ? startDay : `${startDay} → ${endDay}`;
  if (startDay) return `Since ${startDay}`;
  if (endDay) return `Through ${endDay}`;
  return fallback;
}

/**
 * AI-assisted support ticket summarizer & recurring hardware detector (#219).
 * Works both inside a single Asset's Support tab (`scope="asset"`) and inside
 * Support → AI summary (`scope="fleet"`), separating factual observations from
 * suggested causes, linking every finding to real tickets/assets, and preserving
 * manual notes across provider failures.
 */
export function TicketSummaryPanel({ scope, assetId, initialRunId }: Props) {
  const status = useQuery(
    api.ticketSummaries.status,
    scope === "asset" ? (assetId ? { scope: "asset", assetId } : "skip") : { scope: "fleet" },
  );
  const startRun = useMutation(api.ticketSummaries.start);
  const retryRun = useMutation(api.ticketSummaries.retry);
  const updateDecision = useMutation(api.ticketSummaries.updateFindingDecision);
  const updateManualNotes = useMutation(api.ticketSummaries.updateManualNotes);

  const [selectedRunId, setSelectedRunId] = useState<Id<"ticketSummaryRuns"> | null>(
    initialRunId ? (initialRunId as Id<"ticketSummaryRuns">) : null,
  );
  const [windowDays, setWindowDays] = useState<TicketSummaryWindowDays>(90);
  const [providerFilter, setProviderFilter] = useState<TicketingProvider | "all">("all");
  const [kindFilter, setKindFilter] = useState<"all" | "model" | "location">("all");
  const [starting, setStarting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);
  const [draftNotes, setDraftNotes] = useState("");
  const [notesTouched, setNotesTouched] = useState(false);

  const activeRunId = selectedRunId ?? status?.latestRun?.id ?? null;
  const runData = useQuery(api.ticketSummaries.get, activeRunId ? { runId: activeRunId } : "skip");

  useEffect(() => {
    setSelectedRunId(initialRunId ? (initialRunId as Id<"ticketSummaryRuns">) : null);
  }, [assetId, scope, initialRunId]);

  useEffect(() => {
    if (runData) {
      setDraftNotes(runData.manualNotes);
      setNotesTouched(false);
    }
  }, [runData?.id, runData?.manualNotes]);

  const snapshot = runData?.snapshot ?? null;
  const result = runData?.result ?? null;
  const decisions = runData?.decisions ?? {};
  const ticketHrefs = runData?.ticketHrefs ?? {};

  const ticketById = useMemo(() => {
    const map = new Map<string, TicketSummaryTicketEvidence>();
    if (snapshot) {
      for (const ticket of snapshot.tickets) map.set(ticket.ticketId, ticket);
    }
    return map;
  }, [snapshot]);

  const assetById = useMemo(() => {
    const map = new Map<string, TicketSummarySnapshot["assets"][number]>();
    if (snapshot) {
      for (const asset of snapshot.assets) map.set(asset.assetId, asset);
    }
    return map;
  }, [snapshot]);

  const filteredFindings = useMemo(() => {
    const list = result?.findings ?? [];
    if (scope === "asset" || kindFilter === "all") return list;
    return list.filter((finding) => finding.kind === kindFilter);
  }, [result?.findings, scope, kindFilter]);

  if (status === undefined) return null;

  const isRunning = runData?.status === "running" || starting || retrying;
  const canRun = status.enabled && status.canRun;

  async function handleStart() {
    if (!canRun || starting) return;
    setStarting(true);
    try {
      const notes = draftNotes.trim();
      const started = await startRun({
        scope,
        ...(scope === "asset" && assetId ? { assetId } : {}),
        windowDays,
        providerFilter: scope === "fleet" && providerFilter !== "all" ? providerFilter : null,
        ...(notes ? { manualNotes: notes } : {}),
      });
      setSelectedRunId(started.runId);
      toast.success("Summarizing linked support tickets…");
    } catch (error: unknown) {
      toast.error(readConvexError(error, "Could not start the support ticket summary."));
    } finally {
      setStarting(false);
    }
  }

  async function handleRetry() {
    if (!runData || !canRun || retrying) return;
    setRetrying(true);
    try {
      await retryRun({ runId: runData.id });
      toast.success("Retrying support ticket summary…");
    } catch (error: unknown) {
      toast.error(readConvexError(error, "Could not retry the support ticket summary."));
    } finally {
      setRetrying(false);
    }
  }

  async function handleSaveNotes() {
    if (!runData || !runData.canWrite || savingNotes) return;
    setSavingNotes(true);
    try {
      await updateManualNotes({ runId: runData.id, manualNotes: draftNotes });
      setNotesTouched(false);
      toast.success("Investigation notes saved.");
    } catch (error: unknown) {
      toast.error(readConvexError(error, "Could not save investigation notes."));
    } finally {
      setSavingNotes(false);
    }
  }

  return (
    <Section
      title={scope === "asset" ? "Support history summary (AI)" : "AI ticket summary & recurring hardware"}
      description={
        scope === "asset"
          ? "Summarizes this asset's linked tickets, separating recorded observations from suggested causes without sending requester emails or attachments."
          : `Summarizes linked support tickets across ${status.scopeSummary.toLowerCase()} and surfaces recurring hardware problems by model and by location.`
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-40">
            <OptionSelect
              ariaLabel="Time period"
              value={String(windowDays)}
              onValueChange={(value) => setWindowDays(Number(value) as TicketSummaryWindowDays)}
              options={TICKET_SUMMARY_WINDOWS.map((days) => ({
                value: String(days),
                label: TICKET_SUMMARY_WINDOW_LABELS[days],
              }))}
            />
          </div>
          {scope === "fleet" ? (
            <div className="w-40">
              <OptionSelect
                ariaLabel="Ticketing provider"
                value={providerFilter}
                onValueChange={(value) => setProviderFilter(value as TicketingProvider | "all")}
                options={[
                  { value: "all", label: "All providers" },
                  ...TICKETING_PROVIDERS.map((p) => ({ value: p, label: TICKETING_PROVIDER_LABELS[p] })),
                ]}
              />
            </div>
          ) : null}
          {status.recentRuns.length > 1 ? (
            <div className="w-44">
              <OptionSelect
                ariaLabel="Previous runs"
                value={activeRunId ?? ""}
                onValueChange={(value) => setSelectedRunId(value as Id<"ticketSummaryRuns">)}
                options={status.recentRuns.map((run) => ({
                  value: run.id,
                  label: `${formatDate(run.createdAt)} · ${run.windowLabel}`,
                }))}
              />
            </div>
          ) : null}
          {status.canRun ? (
            <Button type="button" size="sm" disabled={!canRun || isRunning} onClick={() => void handleStart()}>
              {isRunning ? <Spinner className="size-3.5" /> : <Sparkles className="size-3.5" />}
              {isRunning ? "Summarizing…" : runData ? "Run new summary" : "Summarize with AI"}
            </Button>
          ) : null}
        </div>
      }
    >
      {!status.enabled ? (
        <Alert>
          <Info className="size-4" />
          <AlertTitle>AI ticket summaries are off</AlertTitle>
          <AlertDescription>
            {status.disabledReason ?? "An admin can turn on Support ticket summaries in Administration → AI."}
          </AlertDescription>
        </Alert>
      ) : null}

      {runData?.status === "failed" ? (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertTitle>AI summary did not complete</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {runData.error ?? "The AI provider failed to return a summary."} Your deterministic ticket counts,
              model/location rollups, and manual investigation notes are still intact below.
            </span>
            {canRun ? (
              <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={() => void handleRetry()}>
                <RotateCw className="size-3.5" />
                {retrying ? "Retrying…" : "Retry summary"}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {runData?.status === "running" ? (
        <div className="flex items-center gap-2.5 rounded-xl border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          <span>
            Analyzing sanitized support tickets with {readerLabel(runData.readBy) ?? "your AI provider"}…
          </span>
        </div>
      ) : null}

      {snapshot ? (
        <div className="space-y-4">
          {/* Deterministic period & record counts */}
          <div className="rounded-xl border bg-card/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <CalendarRange className="size-3.5 text-muted-foreground" />
                  {periodText(snapshot.periodStartDay, snapshot.periodEndDay, snapshot.windowLabel)}
                </span>
                <Badge variant="outline" className="font-normal">
                  {snapshot.windowLabel}
                </Badge>
                <Badge variant="outline" className="font-normal">
                  {snapshot.scopeDescription}
                </Badge>
                {snapshot.providerFilter ? (
                  <Badge variant="outline" className="font-normal">
                    {TICKETING_PROVIDER_LABELS[snapshot.providerFilter]}
                  </Badge>
                ) : null}
              </div>
              {runData?.readBy ? (
                <span className="text-[11px] text-muted-foreground">
                  {readerLabel(runData.readBy)} · {formatDate(runData.createdAt)}
                </span>
              ) : null}
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <MetricBox label="Linked tickets" value={snapshot.totalTickets} />
              <MetricBox label="Qualifying" value={snapshot.qualifyingTickets} />
              <MetricBox label="Still open" value={snapshot.openTickets} />
              <MetricBox
                label={scope === "asset" ? "Repeated types" : "Affected assets"}
                value={
                  scope === "asset"
                    ? (snapshot.asset?.repeatedClassifications.length ?? 0)
                    : snapshot.distinctAssets
                }
                hint={
                  scope === "fleet" && snapshot.repeatedAssetCount > 0
                    ? `${snapshot.repeatedAssetCount} with repeat tickets`
                    : undefined
                }
              />
            </div>

            {snapshot.classificationCounts.length > 0 ? (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {snapshot.classificationCounts.map((item) => (
                  <Badge key={item.classification} variant="secondary" className="font-normal tabular-nums">
                    {item.label}: {item.count}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          {/* Sparse history warning */}
          {snapshot.sparseHistory && snapshot.sparseHistoryReason ? (
            <Alert>
              <HelpCircle className="size-4" />
              <AlertTitle>Sparse ticket history</AlertTitle>
              <AlertDescription>{snapshot.sparseHistoryReason}</AlertDescription>
            </Alert>
          ) : null}

          {/* AI overview + strictly separated Observations vs Suggested Causes */}
          {result ? (
            <div className="space-y-3 rounded-xl border bg-card p-4">
              <div className="space-y-1">
                <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Summary</p>
                <p className="text-sm leading-relaxed text-foreground">{result.overview}</p>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-lg border bg-background/70 p-3 space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span className="text-xs font-semibold text-foreground">Observed from tickets</span>
                  </div>
                  {result.observedFacts.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No recurring observations recorded.</p>
                  ) : (
                    <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-foreground/90">
                      {result.observedFacts.map((fact, idx) => (
                        <li key={idx}>{fact}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <Wrench className="size-3.5 text-amber-600 dark:text-amber-400" />
                      Suggested possible causes
                    </span>
                    <ToneBadge tone="warn">Unverified</ToneBadge>
                  </div>
                  {result.suggestedCauses.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Not enough evidence to suggest underlying hardware causes yet.
                    </p>
                  ) : (
                    <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-foreground/90">
                      {result.suggestedCauses.map((cause, idx) => (
                        <li key={idx}>{cause}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {result.dataCaveats.length > 0 ? (
                <div className="space-y-1 border-t pt-2.5 text-xs text-muted-foreground">
                  {result.dataCaveats.map((caveat, idx) => (
                    <p key={idx}>Note: {caveat}</p>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Grounded AI findings with ticket links, counts, period, and separated observations/causes */}
          {result && result.findings.length > 0 ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-foreground">
                  {scope === "asset" ? "Key support patterns" : "Recurring hardware findings"}
                </p>
                {scope === "fleet" ? (
                  <div className="flex items-center gap-1.5">
                    {(["all", "model", "location"] as const).map((mode) => (
                      <Button
                        key={mode}
                        type="button"
                        size="sm"
                        variant={kindFilter === mode ? "secondary" : "ghost"}
                        className="h-7 text-xs"
                        onClick={() => setKindFilter(mode)}
                      >
                        {mode === "all" ? "All" : mode === "model" ? "By model" : "By location"}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>

              {filteredFindings.length === 0 ? (
                <p className="text-xs text-muted-foreground">No findings in this group filter.</p>
              ) : (
                <div className="space-y-3">
                  {filteredFindings.map((finding) => (
                    <FindingCard
                      key={finding.id}
                      finding={finding}
                      decision={decisions[finding.id]}
                      canWrite={Boolean(runData?.canWrite)}
                      ticketById={ticketById}
                      assetById={assetById}
                      ticketHrefs={ticketHrefs}
                      onSaveDecision={async (nextStatus, nextNote) => {
                        if (!runData) return;
                        await updateDecision({
                          runId: runData.id,
                          findingId: finding.id,
                          status: nextStatus,
                          note: nextNote,
                        });
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {/* Deterministic Model & Location rollups (always available even when AI fails!) */}
          {scope === "fleet" && (snapshot.byModel.length > 0 || snapshot.byLocation.length > 0) ? (
            <div className="grid gap-3 lg:grid-cols-2">
              <RollupCard
                title="By hardware model"
                icon={<Laptop className="size-3.5 text-muted-foreground" />}
                rollups={snapshot.byModel}
                ticketById={ticketById}
                ticketHrefs={ticketHrefs}
              />
              <RollupCard
                title="By location"
                icon={<MapPin className="size-3.5 text-muted-foreground" />}
                rollups={snapshot.byLocation}
                ticketById={ticketById}
                ticketHrefs={ticketHrefs}
              />
            </div>
          ) : null}

          {/* Manual investigation notes (preserved across failures and retries) */}
          {runData ? (
            <div className="space-y-2 rounded-xl border bg-card/60 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={`ticket-summary-notes-${runData.id}`} className="text-xs font-semibold text-foreground">
                  Investigation notes (manual)
                </label>
                <span className="text-[11px] text-muted-foreground">
                  Saved independently of AI runs and preserved if a provider fails.
                </span>
              </div>
              <Textarea
                id={`ticket-summary-notes-${runData.id}`}
                rows={3}
                maxLength={TICKET_SUMMARY_MANUAL_NOTES_MAX}
                disabled={!runData.canWrite}
                value={draftNotes}
                placeholder="Record technician findings, warranty batches, docking firmware checks, or follow-up actions…"
                onChange={(event) => {
                  setDraftNotes(event.target.value);
                  setNotesTouched(true);
                }}
              />
              {runData.canWrite ? (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={savingNotes || !notesTouched}
                    onClick={() => void handleSaveNotes()}
                  >
                    {savingNotes ? <Spinner className="size-3.5" /> : null}
                    Save notes
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : status.enabled ? (
        <p className="text-sm text-muted-foreground">
          {scope === "asset"
            ? "Run an AI summary to condense this asset's ticket timeline, count recurring issues, and separate observed facts from suggested causes."
            : "Run an AI summary to surface recurring hardware problems grouped by model and by location across your accessible support tickets."}
        </p>
      ) : null}
    </Section>
  );
}

function MetricBox({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="rounded-lg border bg-background/70 px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{value.toLocaleString()}</p>
      {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function FindingCard({
  finding,
  decision,
  canWrite,
  ticketById,
  assetById,
  ticketHrefs,
  onSaveDecision,
}: {
  finding: TicketSummaryFinding;
  decision: TicketSummaryFindingDecision | undefined;
  canWrite: boolean;
  ticketById: ReadonlyMap<string, TicketSummaryTicketEvidence>;
  assetById: ReadonlyMap<string, TicketSummarySnapshot["assets"][number]>;
  ticketHrefs: Record<string, string | null>;
  onSaveDecision: (status: TicketSummaryReviewStatus, note: string) => Promise<void>;
}) {
  const [statusVal, setStatusVal] = useState<TicketSummaryReviewStatus>(decision?.status ?? "open");
  const [note, setNote] = useState(decision?.note ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setStatusVal(decision?.status ?? "open");
    setNote(decision?.note ?? "");
  }, [decision?.status, decision?.note]);

  const dirty = statusVal !== (decision?.status ?? "open") || note.trim() !== (decision?.note ?? "");

  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <ToneBadge tone={SEVERITY_TONE[finding.severity]}>
              {TICKET_SUMMARY_SEVERITY_LABELS[finding.severity]}
            </ToneBadge>
            <Badge variant="outline" className="font-normal">
              {KIND_LABELS[finding.kind]}
            </Badge>
            <span className="text-xs font-medium text-foreground">{finding.groupLabel}</span>
            {decision && decision.status !== "open" ? (
              <ToneBadge tone={REVIEW_TONE[decision.status]}>
                {TICKET_SUMMARY_REVIEW_LABELS[decision.status]}
              </ToneBadge>
            ) : null}
          </div>
          <p className="text-sm font-semibold text-foreground">{finding.headline}</p>
        </div>

        <div className="text-right text-xs text-muted-foreground tabular-nums">
          <p className="font-medium text-foreground">
            {finding.ticketCount} {finding.ticketCount === 1 ? "ticket" : "tickets"}
            {finding.qualifyingTicketCount !== finding.ticketCount
              ? ` (${finding.qualifyingTicketCount} qualifying)`
              : ""}
            {finding.affectedAssetCount > 0
              ? ` · ${finding.affectedAssetCount} ${finding.affectedAssetCount === 1 ? "asset" : "assets"}`
              : ""}
          </p>
          <p>{periodText(finding.periodStartDay, finding.periodEndDay, "Recorded period")}</p>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Observed</p>
          <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-foreground/95">
            {finding.observations.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
        <div className="space-y-1">
          <p className="text-[11px] font-semibold tracking-wide text-amber-700 uppercase dark:text-amber-400">
            Suggested causes (hypotheses)
          </p>
          {finding.suggestedCauses.length === 0 ? (
            <p className="text-xs text-muted-foreground">No specific cause suggested yet.</p>
          ) : (
            <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-foreground/90">
              {finding.suggestedCauses.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {finding.recommendedChecks.length > 0 ? (
        <div className="space-y-1 rounded-lg border bg-muted/30 px-3 py-2">
          <p className="text-[11px] font-semibold text-muted-foreground uppercase">Recommended IT checks</p>
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-foreground/90">
            {finding.recommendedChecks.map((check, i) => (
              <li key={i}>{check}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Supporting tickets & affected assets */}
      <div className="space-y-2 border-t pt-2.5">
        {finding.assetIds.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">Assets:</span>
            {finding.assetIds.map((id) => {
              const asset = assetById.get(id);
              return (
                <Link
                  key={id}
                  to="/assets/$assetId"
                  params={{ assetId: id }}
                  className="inline-flex items-center rounded-md border bg-background px-2 py-0.5 font-mono text-[11px] text-foreground hover:border-brand hover:text-brand"
                >
                  {asset ? asset.assetTag : id}
                </Link>
              );
            })}
          </div>
        ) : null}

        <div className="space-y-1">
          <p className="text-[11px] font-medium text-muted-foreground">
            Linked tickets ({finding.ticketIds.length})
          </p>
          <ul className="divide-y rounded-lg border bg-background/70 text-xs">
            {finding.ticketIds.map((id) => {
              const ticket = ticketById.get(id);
              if (!ticket) return null;
              const href = ticketHrefs[id] ?? null;
              return (
                <li key={id} className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5">
                  <div className="min-w-0 flex-1">
                    {href ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-4 hover:text-brand hover:underline"
                      >
                        <span className="font-mono">{ticket.ticketRef}</span>
                        <span className="truncate">{ticket.subject}</span>
                        <ExternalLink className="size-3 shrink-0 text-muted-foreground" />
                      </a>
                    ) : (
                      <span className="font-medium text-foreground">
                        <span className="font-mono">{ticket.ticketRef}</span> {ticket.subject}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Badge variant="outline" className="font-normal">
                      {ticket.classificationLabel}
                    </Badge>
                    <span className="tabular-nums">{ticket.openedDay}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      {canWrite ? (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
          <div className="w-36">
            <OptionSelect
              ariaLabel="Finding status"
              value={statusVal}
              onValueChange={(value) => setStatusVal(value as TicketSummaryReviewStatus)}
              options={TICKET_SUMMARY_REVIEW_STATUSES.map((s) => ({
                value: s,
                label: TICKET_SUMMARY_REVIEW_LABELS[s],
              }))}
            />
          </div>
          <Input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Optional technician note…"
            className="h-8 flex-1 text-xs"
            maxLength={500}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            disabled={saving || !dirty}
            onClick={() => {
              setSaving(true);
              void onSaveDecision(statusVal, note)
                .then(() => toast.success("Finding status updated."))
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not save finding status.")))
                .finally(() => setSaving(false));
            }}
          >
            {saving ? <Spinner className="size-3" /> : null}
            Save
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RollupCard({
  title,
  icon,
  rollups,
  ticketById,
  ticketHrefs,
}: {
  title: string;
  icon: React.ReactNode;
  rollups: readonly TicketSummaryGroupRollup[];
  ticketById: ReadonlyMap<string, TicketSummaryTicketEvidence>;
  ticketHrefs: Record<string, string | null>;
}) {
  return (
    <div className="rounded-xl border bg-card/70 p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
          {icon}
          {title}
        </span>
        <span className="text-[11px] text-muted-foreground">Computed from linked records</span>
      </div>
      {rollups.length === 0 ? (
        <p className="text-xs text-muted-foreground">No linked ticket groups in this period.</p>
      ) : (
        <ul className="divide-y rounded-lg border bg-background/70 text-xs">
          {rollups.slice(0, 8).map((group) => (
            <li key={group.key} className="space-y-1.5 px-3 py-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">{group.label}</span>
                    {group.isRecurring ? <ToneBadge tone="warn">Recurring</ToneBadge> : null}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {group.affectedAssetCount} {group.affectedAssetCount === 1 ? "asset" : "assets"}
                    {group.repeatedAssetCount > 0 ? ` (${group.repeatedAssetCount} repeated)` : ""} ·{" "}
                    {periodText(group.periodStartDay, group.periodEndDay, "—")}
                  </p>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <p className="font-semibold text-foreground">
                    {group.ticketCount} {group.ticketCount === 1 ? "ticket" : "tickets"}
                  </p>
                  <p className="text-[11px] text-muted-foreground">{group.qualifyingTicketCount} qualifying</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-1">
                {group.ticketIds.slice(0, 5).map((id) => {
                  const ticket = ticketById.get(id);
                  if (!ticket) return null;
                  const href = ticketHrefs[id] ?? null;
                  return href ? (
                    <a
                      key={id}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[10.5px] text-foreground hover:border-brand hover:text-brand"
                    >
                      {ticket.ticketRef}
                    </a>
                  ) : (
                    <span
                      key={id}
                      className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground"
                    >
                      {ticket.ticketRef}
                    </span>
                  );
                })}
                {group.ticketIds.length > 5 ? (
                  <span className="px-1 py-0.5 text-[10.5px] text-muted-foreground">
                    +{group.ticketIds.length - 5} more
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
