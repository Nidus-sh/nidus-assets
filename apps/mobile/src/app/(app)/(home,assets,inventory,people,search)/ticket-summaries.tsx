import { Picker } from "@expo/ui";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  TICKET_SUMMARY_MANUAL_NOTES_MAX,
  TICKET_SUMMARY_REVIEW_LABELS,
  TICKET_SUMMARY_REVIEW_STATUSES,
  TICKET_SUMMARY_SEVERITY_LABELS,
  TICKET_SUMMARY_WINDOW_LABELS,
  TICKET_SUMMARY_WINDOWS,
  TICKETING_PROVIDER_LABELS,
  TICKETING_PROVIDERS,
  type TicketSummaryFinding,
  type TicketSummaryReviewStatus,
  type TicketSummaryWindowDays,
  type TicketingProvider,
} from "@itam/shared";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Linking } from "react-native";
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
import { formatDateTime } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

function periodText(startDay: string | null, endDay: string | null, fallback: string): string {
  if (startDay && endDay) return startDay === endDay ? startDay : `${startDay} → ${endDay}`;
  return startDay ?? endDay ?? fallback;
}

export default function TicketSummariesScreen() {
  const { access, can, has } = useSession();
  const { assetId, runId } = useLocalSearchParams<{ assetId?: string; runId?: string }>();
  const title = assetId ? "Asset ticket summary" : "Ticket summary (AI)";

  if (!access) return <Loading />;
  if (!has("support")) {
    return (
      <>
        <Stack.Screen options={{ title }} />
        <Message
          icon="info"
          title="Support tickets is off"
          message="An admin can turn Support tickets on in Administration → Features."
        />
      </>
    );
  }
  if (!can("support.read") || !can("assets.read")) {
    return (
      <>
        <Stack.Screen options={{ title }} />
        <FormScreen>
          <ErrorNote message="Support ticket summaries require Support read and Assets read permissions." />
        </FormScreen>
      </>
    );
  }
  return <TicketSummariesBody assetId={assetId} initialRunId={runId} title={title} />;
}

function TicketSummariesBody({
  assetId,
  initialRunId,
  title,
}: {
  assetId?: string;
  initialRunId?: string;
  title: string;
}) {
  const router = useRouter();
  const theme = useTheme();
  const scope = assetId ? ("asset" as const) : ("fleet" as const);

  const status = useLive(
    api.ticketSummaries.status,
    assetId ? { scope: "asset", assetId: assetId as Id<"assets"> } : { scope: "fleet" },
  );
  const startRun = useMutation(api.ticketSummaries.start);
  const retryRun = useMutation(api.ticketSummaries.retry);
  const saveNotes = useMutation(api.ticketSummaries.updateManualNotes);
  const saveDecision = useMutation(api.ticketSummaries.updateFindingDecision);

  const [selectedRunId, setSelectedRunId] = useState<Id<"ticketSummaryRuns"> | null>(
    initialRunId ? (initialRunId as Id<"ticketSummaryRuns">) : null,
  );
  const [windowDays, setWindowDays] = useState<TicketSummaryWindowDays>(90);
  const [providerFilter, setProviderFilter] = useState<TicketingProvider | "all">("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState("");
  const [notesDirty, setNotesDirty] = useState(false);
  const [notesKey, setNotesKey] = useState(0);

  const effectiveRunId = selectedRunId ?? status.data?.latestRun?.id ?? null;
  const detail = useLive(
    api.ticketSummaries.get,
    effectiveRunId ? { runId: effectiveRunId } : "skip",
  );

  const loadedId = detail.data?.id ?? null;
  const loadedNotes = detail.data?.manualNotes ?? "";
  useEffect(() => {
    if (!notesDirty) {
      setNotesDraft(loadedNotes);
      setNotesKey((k) => k + 1);
    }
  }, [loadedId, loadedNotes, notesDirty]);

  if (status.status === "loading" && !status.data) {
    return (
      <>
        <Stack.Screen options={{ title }} />
        <Loading />
      </>
    );
  }
  if (status.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title }} />
        <Message icon="warning" title="Couldn't load" message={status.error} />
      </>
    );
  }

  const s = status.data!;
  const run = detail.data;
  const snapshot = run?.snapshot ?? null;
  const result = run?.result ?? null;
  const decisions = run?.decisions ?? {};
  const ticketHrefs = run?.ticketHrefs ?? {};
  const isRunning = run?.status === "running" || busy;

  const ticketById = new Map((snapshot?.tickets ?? []).map((t) => [t.ticketId, t]));
  const assetById = new Map((snapshot?.assets ?? []).map((a) => [a.assetId, a]));

  async function onStart() {
    setBusy(true);
    setError(null);
    try {
      const notes = notesDraft.trim();
      const started = await startRun({
        scope,
        ...(assetId ? { assetId: assetId as Id<"assets"> } : {}),
        windowDays,
        providerFilter: scope === "fleet" && providerFilter !== "all" ? providerFilter : null,
        ...(notes ? { manualNotes: notes } : {}),
      });
      setSelectedRunId(started.runId);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onRetry() {
    if (!run) return;
    setBusy(true);
    setError(null);
    try {
      await retryRun({ runId: run.id });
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
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  function reviewFinding(finding: TicketSummaryFinding) {
    if (!run) return;
    const buttons: Array<{ text: string; style?: "cancel" | "destructive"; onPress?: () => void }> = [];
    for (const tid of finding.ticketIds.slice(0, 3)) {
      const ticket = ticketById.get(tid);
      const href = ticketHrefs[tid];
      if (ticket && href) {
        buttons.push({
          text: `Open ${ticket.ticketRef}`,
          onPress: () => void Linking.openURL(href),
        });
      }
    }
    for (const aid of finding.assetIds.slice(0, 2)) {
      const asset = assetById.get(aid);
      if (asset) {
        buttons.push({
          text: `Open ${asset.assetTag}`,
          onPress: () => router.push(routes.asset(aid)),
        });
      }
    }
    if (run.canWrite) {
      for (const nextStatus of TICKET_SUMMARY_REVIEW_STATUSES) {
        buttons.push({
          text: `Mark ${TICKET_SUMMARY_REVIEW_LABELS[nextStatus]}`,
          onPress: () =>
            void saveDecision({
              runId: run.id,
              findingId: finding.id,
              status: nextStatus as TicketSummaryReviewStatus,
            }).catch((caught) => setError(errorMessage(caught))),
        });
      }
    }
    buttons.push({ text: "Cancel", style: "cancel" });
    Alert.alert(
      finding.headline,
      [
        `${finding.ticketCount} tickets (${finding.qualifyingTicketCount} qualifying) · ${periodText(finding.periodStartDay, finding.periodEndDay, "—")}`,
        finding.observations.length ? `\nObserved:\n• ${finding.observations.join("\n• ")}` : "",
        finding.suggestedCauses.length ? `\nSuggested causes (unverified):\n• ${finding.suggestedCauses.join("\n• ")}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      buttons,
    );
  }

  return (
    <>
      <Stack.Screen options={{ title }} />
      <FormScreen>
        <ErrorNote message={error} />

        {!s.enabled ? (
          <Section title="AI ticket summaries are off">
            <Note>{s.disabledReason ?? "An admin can turn this on in Administration → AI."}</Note>
          </Section>
        ) : null}

        <Section title="Run summary">
          <Picker
            selectedValue={String(windowDays)}
            onValueChange={(value) => setWindowDays(Number(value) as TicketSummaryWindowDays)}
          >
            {TICKET_SUMMARY_WINDOWS.map((days) => (
              <Picker.Item key={days} label={TICKET_SUMMARY_WINDOW_LABELS[days]} value={String(days)} />
            ))}
          </Picker>
          {scope === "fleet" ? (
            <Picker
              selectedValue={providerFilter}
              onValueChange={(value) => setProviderFilter(String(value) as TicketingProvider | "all")}
            >
              <Picker.Item label="Provider: All" value="all" />
              {TICKETING_PROVIDERS.map((p) => (
                <Picker.Item key={p} label={`Provider: ${TICKETING_PROVIDER_LABELS[p]}`} value={p} />
              ))}
            </Picker>
          ) : null}
          {s.canRun ? (
            <ActionRow
              label={isRunning ? "Summarizing…" : run ? "Run new summary" : "Summarize with AI"}
              disabled={!s.enabled || isRunning}
              onPress={() => void onStart()}
            />
          ) : null}
          <SectionFooter>
            <Note>
              Uses sanitized ticket text and hardware metadata only (never requester emails, attachments, employee names, or serial numbers).
            </Note>
          </SectionFooter>
        </Section>

        {s.recentRuns.length > 1 ? (
          <Section title="Recent summaries">
            <Picker
              selectedValue={effectiveRunId ?? ""}
              onValueChange={(value) => {
                setSelectedRunId(value as Id<"ticketSummaryRuns">);
                setNotesDirty(false);
              }}
            >
              {s.recentRuns.map((r) => (
                <Picker.Item
                  key={r.id}
                  label={`${(TICKET_SUMMARY_WINDOW_LABELS as Record<number, string>)[r.windowDays] ?? `${r.windowDays} days`} · ${formatDateTime(r.createdAt)}`}
                  value={r.id}
                />
              ))}
            </Picker>
          </Section>
        ) : null}

        {run?.status === "failed" ? (
          <Section title="Provider error">
            <ErrorNote message={run.error ?? "The AI provider failed to return a summary. Your manual notes and ticket counts are intact."} />
            {s.enabled && s.canRun ? (
              <ActionRow label="Retry summary" disabled={isRunning} onPress={() => void onRetry()} />
            ) : null}
          </Section>
        ) : null}

        {snapshot ? (
          <Section title="Recorded counts">
            <InfoRow label="Period" value={periodText(snapshot.periodStartDay, snapshot.periodEndDay, snapshot.windowLabel)} />
            <InfoRow label="Scope" value={snapshot.scopeDescription} />
            <InfoRow label="Linked tickets" value={`${snapshot.totalTickets} (${snapshot.qualifyingTickets} qualifying)`} />
            <InfoRow label="Still open" value={String(snapshot.openTickets)} />
            {scope === "fleet" ? (
              <InfoRow
                label="Affected assets"
                value={
                  snapshot.repeatedAssetCount > 0
                    ? `${snapshot.distinctAssets} (${snapshot.repeatedAssetCount} repeated)`
                    : String(snapshot.distinctAssets)
                }
              />
            ) : null}
            {run?.readBy ? <InfoRow label="Analyzed by" value={`${run.readBy} · ${formatDateTime(run.createdAt)}`} /> : null}
            {snapshot.sparseHistory && snapshot.sparseHistoryReason ? <Note>{snapshot.sparseHistoryReason}</Note> : null}
          </Section>
        ) : null}

        {result ? (
          <>
            <Section title="Summary">
              <Note>{result.overview}</Note>
            </Section>
            {result.observedFacts.length > 0 ? (
              <Section title="Observed from tickets">
                {result.observedFacts.map((fact, idx) => (
                  <Note key={idx}>{`• ${fact}`}</Note>
                ))}
              </Section>
            ) : null}
            {result.suggestedCauses.length > 0 ? (
              <Section title="Suggested possible causes (unverified)">
                {result.suggestedCauses.map((cause, idx) => (
                  <Note key={idx}>{`• ${cause}`}</Note>
                ))}
              </Section>
            ) : null}
            {result.findings.length > 0 ? (
              <Section title={scope === "asset" ? "Key support patterns" : "Recurring hardware findings"}>
                {result.findings.map((finding) => {
                  const decision = decisions[finding.id];
                  return (
                    <NavRow
                      key={finding.id}
                      icon={finding.severity === "high" ? "warning" : "info"}
                      iconColor={finding.severity === "high" ? theme.warning : theme.secondaryText}
                      title={`${finding.groupLabel}: ${finding.headline}`}
                      subtitle={`${finding.ticketCount} tickets (${finding.qualifyingTicketCount} qualifying) · ${periodText(finding.periodStartDay, finding.periodEndDay, "—")}`}
                      value={
                        decision && decision.status !== "open"
                          ? TICKET_SUMMARY_REVIEW_LABELS[decision.status]
                          : TICKET_SUMMARY_SEVERITY_LABELS[finding.severity]
                      }
                      onPress={() => reviewFinding(finding)}
                    />
                  );
                })}
              </Section>
            ) : null}
          </>
        ) : null}

        {scope === "fleet" && snapshot && snapshot.byModel.length > 0 ? (
          <Section title="By hardware model">
            {snapshot.byModel.slice(0, 8).map((group) => (
              <InfoRow
                key={group.key}
                label={group.label}
                value={`${group.ticketCount} tickets · ${group.affectedAssetCount} ${group.affectedAssetCount === 1 ? "asset" : "assets"}${group.isRecurring ? " · Recurring" : ""}`}
              />
            ))}
          </Section>
        ) : null}

        {scope === "fleet" && snapshot && snapshot.byLocation.length > 0 ? (
          <Section title="By location">
            {snapshot.byLocation.slice(0, 8).map((group) => (
              <InfoRow
                key={group.key}
                label={group.label}
                value={`${group.ticketCount} tickets · ${group.affectedAssetCount} ${group.affectedAssetCount === 1 ? "asset" : "assets"}${group.isRecurring ? " · Recurring" : ""}`}
              />
            ))}
          </Section>
        ) : null}

        {run ? (
          <Section title="Manual investigation notes">
            <Field
              key={`notes-${notesKey}`}
              defaultValue={notesDraft}
              placeholder="Record manual findings or follow-up steps…"
              maxLength={TICKET_SUMMARY_MANUAL_NOTES_MAX}
              editable={run.canWrite && !busy}
              onChangeText={(value) => {
                setNotesDraft(value);
                setNotesDirty(true);
              }}
            />
            {run.canWrite ? (
              <ActionRow label="Save notes" disabled={!notesDirty || busy} onPress={() => void onSaveNotes()} />
            ) : null}
            <SectionFooter>
              <Note>Notes are saved independently and preserved across provider errors and retries.</Note>
            </SectionFooter>
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
