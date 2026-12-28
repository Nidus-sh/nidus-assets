import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  LICENSE_BILLING_LABELS,
  SAAS_ACTIVITY_STATUS_LABELS,
  SAAS_SAVINGS_MANUAL_NOTE_MAX,
  SAAS_SAVINGS_REVIEW_STATUS_LABELS,
  SAAS_SAVINGS_REVIEW_STATUSES,
  SAAS_SAVINGS_SUGGESTION_KIND_LABELS,
  SAAS_SAVINGS_SUGGESTION_KINDS,
  formatMinor,
  formatSavingsBucket,
  readConvexError,
  summarizePossibleSavings,
  type SaasSavingsActivityStatus,
  type SaasSavingsAppSnapshot,
  type SaasSavingsBucket,
  type SaasSavingsLicenseSnapshot,
  type SaasSavingsManualReview,
  type SaasSavingsReviewStatus,
  type SaasSavingsSuggestion,
  type SaasSavingsSuggestionKind,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, CheckCircle2, ExternalLink, RotateCw, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import {
  FilterSelect,
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  Toolbar,
  formatWhen,
} from "~/components/page-kit";
import { formatDay } from "~/components/projects-kit";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";

const ACTIVITY_TONES: Record<SaasSavingsActivityStatus, Tone> = {
  fresh: "good",
  stale: "warn",
  missing: "muted",
};

const REVIEW_TONES: Record<SaasSavingsReviewStatus, Tone> = {
  open: "neutral",
  planned: "good",
  dismissed: "muted",
};

const KIND_TONES: Record<SaasSavingsSuggestionKind, Tone> = {
  overlap: "warn",
  unused_seats: "warn",
  unassigned_seats: "neutral",
  unlinked_app: "bad",
};

function formatBucketsText(buckets: readonly SaasSavingsBucket[], emptyText = "—") {
  if (buckets.length === 0) return emptyText;
  return buckets.map((bucket) => formatSavingsBucket(bucket, formatMinor)).join(" · ");
}

export function SaasSavingsReview({ initialRunId }: { initialRunId?: Id<"saasSavingsRuns"> }) {
  const status = useQuery(api.saasSavings.status, {});
  const startRun = useMutation(api.saasSavings.start);
  const retryRun = useMutation(api.saasSavings.retry);
  const updateManualNotes = useMutation(api.saasSavings.updateManualNotes);

  const [selectedRunId, setSelectedRunId] = useState<Id<"saasSavingsRuns"> | null>(initialRunId ?? null);
  const [kindFilter, setKindFilter] = useState<string>("");
  const [reviewFilter, setReviewFilter] = useState<string>("");
  const [starting, setStarting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [draftNotes, setDraftNotes] = useState("");
  const [notesDirty, setNotesDirty] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);

  useEffect(() => {
    if (initialRunId) {
      setSelectedRunId(initialRunId);
      setNotesDirty(false);
    }
  }, [initialRunId]);

  const effectiveRunId = selectedRunId ?? status?.latestRun?.id ?? null;
  const runData = useQuery(
    api.saasSavings.get,
    status?.canView && effectiveRunId ? { runId: effectiveRunId } : "skip",
  );

  // Sync saved manual notes into the editor only when switching runs and user hasn't edited locally.
  const loadedRunId = runData?.run.id ?? null;
  const loadedRunNotes = runData?.run.manualNotes ?? "";
  useEffect(() => {
    if (!notesDirty) {
      setDraftNotes(loadedRunNotes);
    }
  }, [loadedRunId, loadedRunNotes, notesDirty]);

  const run = runData?.run ?? null;
  const canManage = runData?.canManage ?? status?.canWrite ?? false;

  const licenseById = useMemo(
    () => new Map((run?.snapshot?.licenses ?? []).map((license) => [license.id, license])),
    [run?.snapshot?.licenses],
  );
  const appById = useMemo(
    () => new Map((run?.snapshot?.apps ?? []).map((app) => [app.appId, app])),
    [run?.snapshot?.apps],
  );

  const activeSavings = useMemo(() => {
    if (!run?.result || !run.snapshot) return { buckets: [] as SaasSavingsBucket[], cappedDoubleCount: false };
    return summarizePossibleSavings(run.result.suggestions, run.snapshot.licenses, run.reviews, {
      excludeDismissed: true,
    });
  }, [run?.result, run?.snapshot, run?.reviews]);

  if (status === undefined) {
    return <PageSkeleton variant="detail" label="Loading SaaS overlap and savings…" />;
  }

  async function handleStart() {
    setStarting(true);
    try {
      const { runId } = await startRun(
        draftNotes.trim() && !effectiveRunId ? { manualNotes: draftNotes.trim() } : {},
      );
      setSelectedRunId(runId);
      setNotesDirty(false);
      toast.success("SaaS overlap and savings review started.");
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not start the SaaS overlap review."));
    } finally {
      setStarting(false);
    }
  }

  async function handleRetry(runId: Id<"saasSavingsRuns">) {
    setRetrying(true);
    try {
      await retryRun({ runId });
      toast.success("Retrying SaaS overlap review. Your manual notes are preserved.");
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not retry the SaaS overlap review."));
    } finally {
      setRetrying(false);
    }
  }

  async function handleSaveNotes() {
    if (!run) return;
    setSavingNotes(true);
    try {
      await updateManualNotes({ runId: run.id, manualNotes: draftNotes });
      setNotesDirty(false);
      toast.success("Manual review notes saved.");
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not save manual review notes."));
    } finally {
      setSavingNotes(false);
    }
  }

  const allSuggestions = run?.result?.suggestions ?? [];
  const visibleSuggestions = allSuggestions.filter((item) => {
    if (kindFilter && item.kind !== kindFilter) return false;
    const itemStatus = run?.reviews[item.id]?.status ?? "open";
    if (reviewFilter && itemStatus !== reviewFilter) return false;
    return true;
  });

  const isRunning = run?.status === "running" || status.latestRun?.status === "running";
  const openCount = allSuggestions.filter((item) => (run?.reviews[item.id]?.status ?? "open") === "open").length;
  const plannedCount = allSuggestions.filter((item) => run?.reviews[item.id]?.status === "planned").length;
  const dismissedCount = allSuggestions.filter((item) => run?.reviews[item.id]?.status === "dismissed").length;

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="licenses" to="/licenses" className="hover:text-foreground hover:underline">
            Licenses
          </Link>,
          "Overlap & savings",
        ]}
        title="SaaS overlap and savings"
        description="Compare software licenses, linked Entra apps, assigned seats, sign-in evidence, renewal dates, and recorded costs. Nidus never cancels a subscription or releases a seat automatically."
        actions={
          <>
            {status.canView ? (
              <Button asChild variant="outline">
                <Link to="/discovery" search={{ view: "saas" }}>
                  SaaS apps
                </Link>
              </Button>
            ) : null}
            {!status.aiConfigured && status.canAdmin ? (
              <Button asChild variant="outline">
                <Link to="/admin/ai">Configure AI</Link>
              </Button>
            ) : null}
            {status.canRun ? (
              <Button type="button" disabled={starting || isRunning} onClick={() => void handleStart()}>
                {starting || isRunning ? <Spinner /> : <Sparkles />}
                {isRunning ? "Analyzing…" : "Analyze with AI"}
              </Button>
            ) : null}
          </>
        }
      />

      {!status.canView ? (
        <Alert>
          <AlertTitle>SaaS overlap review is unavailable</AlertTitle>
          <AlertDescription>{status.disabledReason ?? "You do not have access to this page."}</AlertDescription>
        </Alert>
      ) : (
        <>
          {!status.canRun && status.disabledReason ? (
            <Alert>
              <AlertTitle>AI review is not enabled</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span>{status.disabledReason}</span>
                {status.canAdmin ? (
                  <Link to="/admin/ai" className="font-medium text-primary underline underline-offset-4">
                    Open Administration → AI
                  </Link>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          <Alert>
            <AlertTitle className="flex flex-wrap items-center gap-2">
              <span>Entra sign-in evidence</span>
              <ToneBadge tone={ACTIVITY_TONES[status.activityStatus]}>
                {SAAS_ACTIVITY_STATUS_LABELS[status.activityStatus]}
              </ToneBadge>
            </AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {status.activityReason}
                {status.entraAsOf ? ` Last sync: ${formatWhen(status.entraAsOf)}.` : ""}
              </span>
              <Link to="/discovery" search={{ view: "saas" }} className="font-medium text-primary underline underline-offset-4">
                Open SaaS apps
              </Link>
            </AlertDescription>
          </Alert>

          <StatGrid>
            <StatTile
              label="Active licenses"
              value={run?.snapshot ? run.snapshot.licenses.length : status.licenseCount}
              hint={run?.snapshot ? `${run.snapshot.apps.length} Entra apps in snapshot` : undefined}
            />
            <StatTile
              label="Recorded spend"
              value={formatBucketsText(run?.snapshot?.recordedSpend ?? status.recordedSpend)}
              hint="Separated by currency and billing period"
            />
            <StatTile
              label="Possible savings"
              value={run?.result ? formatBucketsText(activeSavings.buckets, "None calculated") : "—"}
              hint={
                activeSavings.cappedDoubleCount
                  ? "Excludes dismissed items; capped per license to avoid double-counting"
                  : "Calculated from recorded prices; excludes dismissed items"
              }
            />
            <StatTile
              label="Suggestions"
              value={run?.result ? allSuggestions.length : "—"}
              hint={
                run?.result
                  ? `${openCount} open · ${plannedCount} planned · ${dismissedCount} dismissed`
                  : status.readBy
                    ? `Ready (${status.readBy})`
                    : undefined
              }
            />
          </StatGrid>

          {run?.status === "running" ? (
            <Alert>
              <AlertTitle className="flex items-center gap-2">
                <Spinner />
                Analyzing SaaS subscriptions…
              </AlertTitle>
              <AlertDescription>
                Comparing anonymized license records, linked Entra apps, seat counts, and renewal dates with{" "}
                <span className="font-mono">{run.readBy}</span>. No employee names or emails are shared.
              </AlertDescription>
            </Alert>
          ) : null}

          {run?.status === "failed" ? (
            <Alert variant="destructive">
              <AlertTriangle className="size-4" />
              <AlertTitle>AI review could not finish</AlertTitle>
              <AlertDescription className="space-y-3">
                <p>{run.error ?? "The AI provider could not complete this review."}</p>
                <p className="text-xs">
                  Your licenses, seats, Entra app reviews, manual notes, and any earlier completed review were not
                  changed.
                </p>
                <div className="flex flex-wrap gap-2">
                  {status.canRun ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={retrying}
                      onClick={() => void handleRetry(run.id)}
                    >
                      {retrying ? <Spinner /> : <RotateCw />}
                      Retry analysis
                    </Button>
                  ) : null}
                  {status.latestReadyRun && status.latestReadyRun.id !== run.id ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setSelectedRunId(status.latestReadyRun!.id);
                        setNotesDirty(false);
                      }}
                    >
                      View last completed review
                    </Button>
                  ) : null}
                </div>
              </AlertDescription>
            </Alert>
          ) : null}

          {run?.result ? (
            <Section
              title="Review suggestions"
              description={run.result.overview}
              actions={
                run.readBy ? (
                  <span className="text-xs text-muted-foreground">
                    {formatWhen(run.updatedAt)} · <span className="font-mono">{run.readBy}</span>
                  </span>
                ) : null
              }
            >
              {run.result.caveats.length > 0 ? (
                <Alert>
                  <AlertTitle>Important notes on this review</AlertTitle>
                  <AlertDescription>
                    <ul className="list-disc space-y-1 pl-4">
                      {run.result.caveats.map((caveat) => (
                        <li key={caveat}>{caveat}</li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              ) : null}

              {allSuggestions.length > 0 ? (
                <Toolbar>
                  <FilterSelect
                    ariaLabel="Suggestion type"
                    value={kindFilter}
                    onValueChange={setKindFilter}
                    options={[
                      { value: "", label: "All types" },
                      ...SAAS_SAVINGS_SUGGESTION_KINDS.map((kind) => ({
                        value: kind,
                        label: SAAS_SAVINGS_SUGGESTION_KIND_LABELS[kind],
                      })),
                    ]}
                  />
                  <FilterSelect
                    ariaLabel="Review status"
                    value={reviewFilter}
                    onValueChange={setReviewFilter}
                    options={[
                      { value: "", label: "All statuses" },
                      ...SAAS_SAVINGS_REVIEW_STATUSES.map((value) => ({
                        value,
                        label: SAAS_SAVINGS_REVIEW_STATUS_LABELS[value],
                      })),
                    ]}
                  />
                  <span className="text-sm text-muted-foreground">
                    Showing {visibleSuggestions.length} of {allSuggestions.length} suggestions
                  </span>
                </Toolbar>
              ) : null}

              {visibleSuggestions.length === 0 ? (
                <Card>
                  <CardContent className="pt-6 text-sm text-muted-foreground">
                    {allSuggestions.length === 0
                      ? "No overlapping subscriptions or clear savings suggestions were found from the current records."
                      : "No suggestion matches these filters."}
                  </CardContent>
                </Card>
              ) : (
                <div className="flex flex-col gap-4">
                  {visibleSuggestions.map((suggestion) => (
                    <SuggestionCard
                      key={`${run.id}:${suggestion.id}`}
                      runId={run.id}
                      suggestion={suggestion}
                      review={run.reviews[suggestion.id]}
                      licenseById={licenseById}
                      appById={appById}
                      canManage={canManage}
                    />
                  ))}
                </div>
              )}
            </Section>
          ) : null}

          {run?.deterministicSummary ? (
            <Section
              title="Snapshot facts"
              description="Calculated directly from your recorded licenses and Entra snapshot (available even if AI is unavailable)."
            >
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Renewals</CardTitle>
                    <CardDescription>Upcoming and overdue license renewals</CardDescription>
                  </CardHeader>
                  <CardContent className="text-sm">
                    <p>
                      {run.deterministicSummary.renewingSoonCount} renewing within 30 days ·{" "}
                      {run.deterministicSummary.overdueRenewalCount} overdue
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Unassigned paid seats</CardTitle>
                    <CardDescription>Purchased seats currently not assigned</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-1 text-sm">
                    <p>
                      {run.deterministicSummary.unassignedSeatCount} seats across{" "}
                      {run.deterministicSummary.unassignedLicenseCount} licenses
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Pro-rata recorded cost: {formatBucketsText(run.deterministicSummary.unassignedSavings, "Not priced")}
                    </p>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Potentially unused seats</CardTitle>
                    <CardDescription>Only counted when Entra sign-in activity is fresh</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-1 text-sm">
                    {run.snapshot?.activityStatus === "fresh" ? (
                      <>
                        <p>
                          {run.deterministicSummary.freshUnusedSeatCount} seats across{" "}
                          {run.deterministicSummary.freshUnusedLicenseCount} linked licenses
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Pro-rata recorded cost:{" "}
                          {formatBucketsText(run.deterministicSummary.freshUnusedSavings, "None or unpriced")}
                        </p>
                      </>
                    ) : (
                      <p className="text-muted-foreground">
                        Not calculated — {SAAS_ACTIVITY_STATUS_LABELS[run.snapshot?.activityStatus ?? "missing"].toLowerCase()}.
                      </p>
                    )}
                  </CardContent>
                </Card>
              </div>
            </Section>
          ) : null}

          {run && canManage ? (
            <Section
              title="Manual review notes"
              description="Keep context, renewal decisions, or owner sign-offs for this review. Notes are preserved if an AI retry fails."
            >
              <Card>
                <CardContent className="flex flex-col gap-3 pt-6">
                  <Field>
                    <FieldLabel htmlFor="saas-savings-manual-notes">Notes</FieldLabel>
                    <Textarea
                      id="saas-savings-manual-notes"
                      rows={3}
                      value={draftNotes}
                      onChange={(event) => {
                        setDraftNotes(event.target.value);
                        setNotesDirty(true);
                      }}
                      placeholder="Example: Finance confirmed keeping Zoom until Q3 renewal; check with Design before releasing 4 seats."
                    />
                    <FieldDescription>
                      Saved in Nidus only — never sent to your AI provider and never lost on provider errors.
                    </FieldDescription>
                  </Field>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={savingNotes || !notesDirty}
                      onClick={() => void handleSaveNotes()}
                    >
                      {savingNotes ? <Spinner /> : null}
                      Save notes
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </Section>
          ) : null}

          {status.recentRuns.length > 0 ? (
            <Section title="Recent reviews" description="Switch between past runs without losing manual review decisions.">
              <div className="flex flex-col gap-2">
                {status.recentRuns.map((item) => {
                  const active = item.id === effectiveRunId;
                  return (
                    <Card key={item.id} className={active ? "border-primary" : undefined}>
                      <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                            <span>{formatWhen(item.createdAt)}</span>
                            <ToneBadge
                              tone={
                                item.status === "ready" ? "good" : item.status === "failed" ? "bad" : "neutral"
                              }
                            >
                              {item.status === "ready" ? "Ready" : item.status === "failed" ? "Failed" : "Running"}
                            </ToneBadge>
                            <ToneBadge tone={ACTIVITY_TONES[item.activityStatus]}>
                              {SAAS_ACTIVITY_STATUS_LABELS[item.activityStatus]}
                            </ToneBadge>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {item.status === "ready"
                              ? `${item.suggestionCount} suggestions · ${item.reviewedCount} reviewed · ${formatBucketsText(item.totalPossibleSavings, "No priced savings")}`
                              : (item.error ?? "In progress…")}
                            {item.readBy ? ` · ${item.readBy}` : ""}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          {item.status === "failed" && status.canRun ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={retrying}
                              onClick={() => void handleRetry(item.id)}
                            >
                              Retry
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="sm"
                            variant={active ? "secondary" : "outline"}
                            onClick={() => {
                              setSelectedRunId(item.id);
                              setNotesDirty(false);
                            }}
                          >
                            {active ? "Viewing" : "Open"}
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            </Section>
          ) : (
            <Card>
              <CardContent className="pt-6 text-sm text-muted-foreground">
                No AI SaaS overlap review has been run yet. Choose <strong>Analyze with AI</strong> above to compare your
                recorded licenses, linked Entra apps, assigned seats, sign-in evidence, renewal dates, and costs.
              </CardContent>
            </Card>
          )}
        </>
      )}
    </Page>
  );
}

function SuggestionCard({
  runId,
  suggestion,
  review,
  licenseById,
  appById,
  canManage,
}: {
  runId: Id<"saasSavingsRuns">;
  suggestion: SaasSavingsSuggestion;
  review: SaasSavingsManualReview | undefined;
  licenseById: Map<string, SaasSavingsLicenseSnapshot>;
  appById: Map<string, SaasSavingsAppSnapshot>;
  canManage: boolean;
}) {
  const saveReview = useMutation(api.saasSavings.updateSuggestionReview);
  const savedStatus: SaasSavingsReviewStatus = review?.status ?? "open";
  const savedNote = review?.note ?? "";

  const [draftStatus, setDraftStatus] = useState<SaasSavingsReviewStatus>(savedStatus);
  const [draftNote, setDraftNote] = useState(savedNote);
  const [saving, setSaving] = useState(false);

  const dirty = draftStatus !== savedStatus || draftNote.trim() !== savedNote;
  const retireSet = new Set(suggestion.retireLicenseIds);

  async function handleSave() {
    setSaving(true);
    try {
      await saveReview({
        runId,
        suggestionId: suggestion.id,
        status: draftStatus,
        note: draftNote.trim() || undefined,
      });
      toast.success("Suggestion review saved.");
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not save the suggestion review."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <ToneBadge tone={KIND_TONES[suggestion.kind]}>
              {SAAS_SAVINGS_SUGGESTION_KIND_LABELS[suggestion.kind]}
            </ToneBadge>
            <ToneBadge tone={ACTIVITY_TONES[suggestion.activityStatus]}>
              {SAAS_ACTIVITY_STATUS_LABELS[suggestion.activityStatus]}
            </ToneBadge>
            <ToneBadge tone={REVIEW_TONES[savedStatus]}>
              {SAAS_SAVINGS_REVIEW_STATUS_LABELS[savedStatus]}
            </ToneBadge>
          </div>
          {suggestion.savings.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold tabular-nums">
              {suggestion.savings.map((bucket) => (
                <ToneBadge key={`${bucket.currency}:${bucket.billing}`} tone="good">
                  Possible savings: {formatSavingsBucket(bucket, formatMinor)}
                </ToneBadge>
              ))}
            </div>
          ) : null}
        </div>
        <CardTitle className="text-base">{suggestion.title}</CardTitle>
        <CardDescription>{suggestion.summary}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="text-foreground">{suggestion.rationale}</p>

        {suggestion.savings.length > 0 ? (
          <div className="space-y-1 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">How possible savings were calculated</p>
            <ul className="list-disc space-y-0.5 pl-4">
              {suggestion.savings.map((bucket) => (
                <li key={`${bucket.currency}:${bucket.billing}`}>
                  <strong>{formatSavingsBucket(bucket, formatMinor)}</strong>
                  {bucket.basis ? ` — ${bucket.basis}` : ""}
                </li>
              ))}
            </ul>
            {suggestion.savingsNote ? <p>{suggestion.savingsNote}</p> : null}
          </div>
        ) : suggestion.savingsNote ? (
          <p className="text-xs text-muted-foreground">{suggestion.savingsNote}</p>
        ) : null}

        <p className="text-xs text-muted-foreground">
          <strong>Activity evidence:</strong> {suggestion.activityNote}
        </p>

        {suggestion.licenseIds.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Licenses</p>
            <div className="flex flex-col gap-1.5">
              {suggestion.licenseIds.map((id) => {
                const license = licenseById.get(id);
                if (!license) return null;
                const priceText =
                  license.costMinor !== null && license.currency
                    ? `${formatMinor(license.costMinor, license.currency)}${license.billing ? ` (${LICENSE_BILLING_LABELS[license.billing]})` : ""}`
                    : "No price recorded";
                const seatsText =
                  license.seats === null
                    ? `${license.seatsUsed} assigned · unlimited`
                    : `${license.seatsUsed} / ${license.seats} seats`;
                return (
                  <div
                    key={id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to="/licenses/$licenseId"
                        params={{ licenseId: id as Id<"softwareLicenses"> }}
                        className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                      >
                        {license.name}
                        <ExternalLink className="size-3" aria-hidden />
                      </Link>
                      {license.vendor ? <span className="text-muted-foreground">{license.vendor}</span> : null}
                      {retireSet.has(id) ? <ToneBadge tone="warn">Consolidation candidate</ToneBadge> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
                      <span>{seatsText}</span>
                      <span>{priceText}</span>
                      {license.renewalDay ? (
                        <span>
                          {license.autoRenews ? "Renews" : "Ends"} {formatDay(license.renewalDay)}
                        </span>
                      ) : null}
                      {license.seatBreakdown ? (
                        <span>
                          {license.seatBreakdown.active} active · {license.seatBreakdown.unused} potentially unused
                        </span>
                      ) : (
                        <span>{SAAS_ACTIVITY_STATUS_LABELS[license.activityStatus]}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {suggestion.appIds.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Entra SaaS apps</p>
            <div className="flex flex-wrap gap-2">
              {suggestion.appIds.map((appId) => {
                const app = appById.get(appId);
                if (!app) return null;
                return (
                  <Link
                    key={appId}
                    to="/discovery"
                    search={{ view: "saas", appId }}
                    className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs hover:bg-muted"
                  >
                    <span className="font-medium text-primary">{app.name}</span>
                    <span className="text-muted-foreground">
                      {app.users} users (30d)
                      {app.licenseName ? ` · Linked to ${app.licenseName}` : app.unapproved ? " · Unapproved" : " · Unlinked"}
                    </span>
                    <ExternalLink className="size-3 text-muted-foreground" aria-hidden />
                  </Link>
                );
              })}
            </div>
          </div>
        ) : null}

        {suggestion.sharedHolderNotes.length > 0 || suggestion.renewalNotes.length > 0 || suggestion.evidence.length > 0 ? (
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Evidence</p>
            <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              {suggestion.sharedHolderNotes.map((line) => (
                <li key={line}>{line}</li>
              ))}
              {suggestion.renewalNotes.map((line) => (
                <li key={line}>{line}</li>
              ))}
              {suggestion.evidence.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="rounded-md border bg-muted/20 p-3 text-xs">
          <p className="font-medium text-foreground">Suggested manual check</p>
          <p className="mt-0.5 text-muted-foreground">{suggestion.recommendedAction}</p>
        </div>

        {canManage ? (
          <div className="flex flex-col gap-2 border-t pt-3 sm:flex-row sm:items-end">
            <div className="sm:w-44">
              <Field>
                <FieldLabel htmlFor={`status-${suggestion.id}`}>Decision</FieldLabel>
                <OptionSelect
                  id={`status-${suggestion.id}`}
                  value={draftStatus}
                  onValueChange={(value) => setDraftStatus(value as SaasSavingsReviewStatus)}
                  options={SAAS_SAVINGS_REVIEW_STATUSES.map((value) => ({
                    value,
                    label: SAAS_SAVINGS_REVIEW_STATUS_LABELS[value],
                  }))}
                />
              </Field>
            </div>
            <div className="flex-1">
              <Field>
                <FieldLabel htmlFor={`note-${suggestion.id}`}>Manual note</FieldLabel>
                <Input
                  id={`note-${suggestion.id}`}
                  maxLength={SAAS_SAVINGS_MANUAL_NOTE_MAX}
                  value={draftNote}
                  onChange={(event) => setDraftNote(event.target.value)}
                  placeholder="Optional review note (e.g., confirmed with team owner)"
                />
              </Field>
            </div>
            <Button type="button" size="sm" variant="outline" disabled={saving || !dirty} onClick={() => void handleSave()}>
              {saving ? <Spinner /> : <CheckCircle2 />}
              Save
            </Button>
          </div>
        ) : review?.note ? (
          <p className="border-t pt-2 text-xs text-muted-foreground">
            Note: {review.note}
            {review.updatedByName ? ` — ${review.updatedByName}` : ""}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
