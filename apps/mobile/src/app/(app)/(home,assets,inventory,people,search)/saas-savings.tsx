import { Picker } from "@expo/ui";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  LICENSE_BILLING_LABELS,
  SAAS_ACTIVITY_STATUS_LABELS,
  SAAS_SAVINGS_MANUAL_NOTE_MAX,
  SAAS_SAVINGS_REVIEW_STATUS_LABELS,
  SAAS_SAVINGS_REVIEW_STATUSES,
  SAAS_SAVINGS_SUGGESTION_KIND_LABELS,
  formatMinor,
  formatSavingsBucket,
  summarizePossibleSavings,
  type SaasSavingsAppSnapshot,
  type SaasSavingsBucket,
  type SaasSavingsLicenseSnapshot,
  type SaasSavingsManualReview,
  type SaasSavingsReviewStatus,
  type SaasSavingsSuggestion,
} from "@itam/shared";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Alert } from "react-native";
import {
  ActionRow,
  ErrorNote,
  Field,
  FormScreen,
  InfoRow,
  Loading,
  Message,
  NavRow,
  Note,
  Section,
  SectionFooter,
} from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { formatDateTime, formatDay } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary } from "~/components/ui";

function formatBuckets(buckets: readonly SaasSavingsBucket[], empty = "—") {
  if (buckets.length === 0) return empty;
  return buckets.map((bucket) => formatSavingsBucket(bucket, formatMinor)).join(" · ");
}

export default function SaasSavingsScreen() {
  const { access, can, has } = useSession();
  if (!access) return <Loading />;
  if (!has("licenses")) {
    return (
      <>
        <Stack.Screen options={{ title: "SaaS savings" }} />
        <Message
          icon="info"
          title="Software licenses is off"
          message="An admin can turn Software licenses on in Administration → Features."
        />
      </>
    );
  }
  if (!can("discovery.approve") || ("locationScope" in access && access.locationScope)) {
    return (
      <>
        <Stack.Screen options={{ title: "SaaS savings" }} />
        <FormScreen>
          <ErrorNote message="SaaS overlap and savings review requires Discovery approval permission across all locations." />
        </FormScreen>
      </>
    );
  }
  return <SaasSavingsBody />;
}

function SaasSavingsBody() {
  const router = useRouter();
  const { runId: paramRunId } = useLocalSearchParams<{ runId?: string }>();
  const status = useLive(api.saasSavings.status, {});
  const startRun = useMutation(api.saasSavings.start);
  const retryRun = useMutation(api.saasSavings.retry);
  const saveNotes = useMutation(api.saasSavings.updateManualNotes);

  const [selectedRunId, setSelectedRunId] = useState<Id<"saasSavingsRuns"> | null>(
    paramRunId ? (paramRunId as Id<"saasSavingsRuns">) : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState("");
  const [notesDirty, setNotesDirty] = useState(false);
  const [notesKey, setNotesKey] = useState(0);

  const effectiveRunId = selectedRunId ?? status.data?.latestRun?.id ?? null;
  const detail = useLive(
    api.saasSavings.get,
    status.data?.canView && effectiveRunId ? { runId: effectiveRunId } : "skip",
  );

  const loadedId = detail.data?.run.id ?? null;
  const loadedNotes = detail.data?.run.manualNotes ?? "";
  useEffect(() => {
    if (!notesDirty) {
      setNotesDraft(loadedNotes);
      setNotesKey((k) => k + 1);
    }
  }, [loadedId, loadedNotes, notesDirty]);

  const run = detail.data?.run ?? null;
  const canManage = detail.data?.canManage ?? status.data?.canWrite ?? false;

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

  if (status.error) {
    return (
      <>
        <Stack.Screen options={{ title: "SaaS savings" }} />
        <FormScreen>
          <ErrorNote message={status.error} />
        </FormScreen>
      </>
    );
  }
  if (!status.data) {
    return (
      <>
        <Stack.Screen options={{ title: "SaaS savings" }} />
        <Loading />
      </>
    );
  }

  const info = status.data;
  const isRunning = run?.status === "running" || info.latestRun?.status === "running";

  async function onStart() {
    setBusy(true);
    setError(null);
    try {
      const { runId } = await startRun({});
      setSelectedRunId(runId);
      setNotesDirty(false);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onRetry(runId: Id<"saasSavingsRuns">) {
    setBusy(true);
    setError(null);
    try {
      await retryRun({ runId });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onSaveNotes() {
    if (!run) return;
    setBusy(true);
    setError(null);
    try {
      await saveNotes({ runId: run.id, manualNotes: notesDraft });
      setNotesDirty(false);
      Alert.alert("Notes saved", "Your manual review notes were saved.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "SaaS savings" }} />
      <FormScreen>
        <ErrorNote message={error ?? detail.error} />

        <Section title="Overview">
          <Note>
            Compares active software licenses, linked Entra apps, assigned seats, sign-in evidence, renewal dates, and
            recorded costs. Nidus never cancels a subscription or releases a seat automatically.
          </Note>
          <InfoRow label="Active licenses" value={String(run?.snapshot?.licenses.length ?? info.licenseCount)} />
          <InfoRow label="Recorded spend" value={formatBuckets(run?.snapshot?.recordedSpend ?? info.recordedSpend)} />
          <InfoRow label="Entra activity" value={SAAS_ACTIVITY_STATUS_LABELS[info.activityStatus]} />
          {info.entraAsOf ? <InfoRow label="Last Entra sync" value={formatDateTime(info.entraAsOf)} /> : null}
          <Note>{info.activityReason}</Note>
          <NavRow title="Open SaaS apps" onPress={() => router.push(routes.saas)} />
          {!info.aiConfigured && info.canAdmin ? (
            <NavRow title="Configure AI" subtitle={info.disabledReason ?? undefined} onPress={() => router.push(routes.adminPage("ai"))} />
          ) : null}
          {!info.canRun && !info.canAdmin && info.disabledReason ? <Note>{info.disabledReason}</Note> : null}
          {info.canRun ? (
            <ActionRow
              label={isRunning || busy ? "Analyzing…" : "Analyze with AI"}
              disabled={isRunning || busy}
              onPress={() => void onStart()}
            />
          ) : null}
        </Section>

        {run?.status === "running" ? (
          <Section title="In progress">
            <Note>
              {`Analyzing anonymized license and Entra app data with ${run.readBy ?? "your configured AI provider"}. No employee names or emails are shared.`}
            </Note>
          </Section>
        ) : null}

        {run?.status === "failed" ? (
          <Section title="AI review failed">
            <Note tone="danger">{run.error ?? "The AI provider could not complete this review."}</Note>
            <Note>Your licenses, seats, Entra decisions, manual notes, and prior completed reviews are unchanged.</Note>
            {info.canRun ? (
              <ActionRow label="Retry analysis" disabled={busy} onPress={() => void onRetry(run.id)} />
            ) : null}
            {info.latestReadyRun && info.latestReadyRun.id !== run.id ? (
              <NavRow
                title="View last completed review"
                subtitle={formatDateTime(info.latestReadyRun.createdAt)}
                onPress={() => {
                  setSelectedRunId(info.latestReadyRun!.id);
                  setNotesDirty(false);
                }}
              />
            ) : null}
          </Section>
        ) : null}

        {run?.result ? (
          <>
            <Section title="Possible savings">
              <Note>{run.result.overview}</Note>
              <InfoRow
                label="Active suggestions"
                value={formatBuckets(activeSavings.buckets, "None calculated")}
              />
              {activeSavings.cappedDoubleCount ? (
                <Note>Totals exclude dismissed items and are capped per license to avoid double-counting.</Note>
              ) : (
                <Note>Separated by currency and billing period; excludes dismissed items.</Note>
              )}
              {run.result.caveats.map((caveat) => (
                <Note key={caveat}>{caveat}</Note>
              ))}
            </Section>

            {run.result.suggestions.length === 0 ? (
              <Section title="Suggestions">
                <Note>No overlapping subscriptions or clear savings suggestions were found from the current records.</Note>
              </Section>
            ) : (
              run.result.suggestions.map((suggestion) => (
                <SuggestionSection
                  key={`${run.id}:${suggestion.id}`}
                  runId={run.id}
                  suggestion={suggestion}
                  review={run.reviews[suggestion.id]}
                  licenseById={licenseById}
                  appById={appById}
                  canManage={canManage}
                  onOpenApp={(appId) => router.push(routes.saasApp(appId))}
                />
              ))
            )}
          </>
        ) : null}

        {run?.deterministicSummary ? (
          <Section title="Snapshot facts">
            <InfoRow
              label="Renewals"
              value={`${run.deterministicSummary.renewingSoonCount} soon · ${run.deterministicSummary.overdueRenewalCount} overdue`}
            />
            <InfoRow
              label="Unassigned seats"
              value={`${run.deterministicSummary.unassignedSeatCount} across ${run.deterministicSummary.unassignedLicenseCount} licenses`}
            />
            <InfoRow
              label="Unassigned cost"
              value={formatBuckets(run.deterministicSummary.unassignedSavings, "Not priced")}
            />
            <InfoRow
              label="Potentially unused"
              value={
                run.snapshot?.activityStatus === "fresh"
                  ? `${run.deterministicSummary.freshUnusedSeatCount} seats`
                  : SAAS_ACTIVITY_STATUS_LABELS[run.snapshot?.activityStatus ?? "missing"]
              }
            />
            <SectionFooter>
              <Note>Snapshot facts are calculated directly from your Nidus records even if AI is unavailable.</Note>
            </SectionFooter>
          </Section>
        ) : null}

        {run && canManage ? (
          <Section title="Manual review notes">
            <Field
              key={`notes-${notesKey}`}
              label="Notes"
              placeholder="Optional notes preserved across retries"
              defaultValue={notesDraft}
              onChangeText={(text) => {
                setNotesDraft(text);
                setNotesDirty(true);
              }}
            />
            <ActionRow
              label={busy ? "Saving…" : "Save notes"}
              disabled={busy || !notesDirty}
              onPress={() => void onSaveNotes()}
            />
          </Section>
        ) : null}

        {info.recentRuns.length > 1 ? (
          <Section title="Recent reviews">
            {info.recentRuns.map((item) => (
              <NavRow
                key={item.id}
                title={formatDateTime(item.createdAt)}
                subtitle={
                  item.status === "ready"
                    ? `${item.suggestionCount} suggestions · ${formatBuckets(item.totalPossibleSavings, "No priced savings")}`
                    : (item.error ?? "Running…")
                }
                value={item.id === effectiveRunId ? "Viewing" : item.status}
                onPress={() => {
                  setSelectedRunId(item.id);
                  setNotesDirty(false);
                }}
              />
            ))}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}

function SuggestionSection({
  runId,
  suggestion,
  review,
  licenseById,
  appById,
  canManage,
  onOpenApp,
}: {
  runId: Id<"saasSavingsRuns">;
  suggestion: SaasSavingsSuggestion;
  review: SaasSavingsManualReview | undefined;
  licenseById: Map<string, SaasSavingsLicenseSnapshot>;
  appById: Map<string, SaasSavingsAppSnapshot>;
  canManage: boolean;
  onOpenApp: (appId: string) => void;
}) {
  const saveReview = useMutation(api.saasSavings.updateSuggestionReview);
  const savedStatus: SaasSavingsReviewStatus = review?.status ?? "open";
  const savedNote = review?.note ?? "";

  const [draftStatus, setDraftStatus] = useState<SaasSavingsReviewStatus>(savedStatus);
  const [draftNote, setDraftNote] = useState(savedNote);
  const [saving, setSaving] = useState(false);

  const dirty = draftStatus !== savedStatus || draftNote.trim() !== savedNote;
  const retireSet = new Set(suggestion.retireLicenseIds);

  async function onSave() {
    setSaving(true);
    try {
      await saveReview({
        runId,
        suggestionId: suggestion.id,
        status: draftStatus,
        note: draftNote.trim().slice(0, SAAS_SAVINGS_MANUAL_NOTE_MAX) || undefined,
      });
      Alert.alert("Saved", "Your review decision was saved.");
    } catch (caught) {
      Alert.alert("Save failed", errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section title={suggestion.title}>
      <InfoRow label="Type" value={SAAS_SAVINGS_SUGGESTION_KIND_LABELS[suggestion.kind]} />
      <InfoRow label="Activity" value={SAAS_ACTIVITY_STATUS_LABELS[suggestion.activityStatus]} />
      <InfoRow label="Possible savings" value={formatBuckets(suggestion.savings, "None calculated")} />
      <Note>{suggestion.summary}</Note>
      <Note>{suggestion.rationale}</Note>
      <Note>{suggestion.activityNote}</Note>
      {suggestion.savingsNote ? <Note>{suggestion.savingsNote}</Note> : null}

      {suggestion.licenseIds.map((id) => {
        const license = licenseById.get(id);
        if (!license) return null;
        const price =
          license.costMinor !== null && license.currency
            ? `${formatMinor(license.costMinor, license.currency)}${license.billing ? ` (${LICENSE_BILLING_LABELS[license.billing]})` : ""}`
            : "Unpriced";
        const seats = license.seats === null ? `${license.seatsUsed} assigned` : `${license.seatsUsed}/${license.seats} seats`;
        const renewal = license.renewalDay ? ` · ${license.autoRenews ? "Renews" : "Ends"} ${formatDay(license.renewalDay)}` : "";
        return (
          <InfoRow
            key={id}
            label={retireSet.has(id) ? `${license.name} (candidate)` : license.name}
            value={`${seats} · ${price}${renewal}`}
          />
        );
      })}

      {suggestion.appIds.map((appId) => {
        const app = appById.get(appId);
        if (!app) return null;
        return (
          <NavRow
            key={appId}
            title={app.name}
            subtitle={`${app.users} users (30d) · ${app.licenseName ? `Linked to ${app.licenseName}` : "Unlinked"}`}
            value="Open app"
            onPress={() => onOpenApp(appId)}
          />
        );
      })}

      {suggestion.sharedHolderNotes.map((line) => (
        <Note key={line}>{`• ${line}`}</Note>
      ))}
      {suggestion.renewalNotes.map((line) => (
        <Note key={line}>{`• ${line}`}</Note>
      ))}
      {suggestion.evidence.map((line) => (
        <Note key={line}>{`• ${line}`}</Note>
      ))}
      <Note>{`Next manual check: ${suggestion.recommendedAction}`}</Note>

      {canManage ? (
        <>
          <Picker
            selectedValue={draftStatus}
            onValueChange={(value) => setDraftStatus(value as SaasSavingsReviewStatus)}
          >
            {SAAS_SAVINGS_REVIEW_STATUSES.map((value) => (
              <Picker.Item key={value} label={SAAS_SAVINGS_REVIEW_STATUS_LABELS[value]} value={value} />
            ))}
          </Picker>
          <Field
            label="Manual note"
            placeholder="Optional review note"
            defaultValue={draftNote}
            onChangeText={setDraftNote}
          />
          <ActionRow
            label={saving ? "Saving…" : "Save decision"}
            disabled={saving || !dirty}
            onPress={() => void onSave()}
          />
        </>
      ) : review?.note ? (
        <InfoRow label="Review note" value={review.note} />
      ) : null}
    </Section>
  );
}
