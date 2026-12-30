import { Picker } from "@expo/ui";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  HARDWARE_REPLACEMENT_DECISIONS,
  HARDWARE_REPLACEMENT_DECISION_LABELS,
  HARDWARE_REPLACEMENT_PRIORITIES,
  HARDWARE_REPLACEMENT_PRIORITY_LABELS,
  TICKET_CLASSIFICATION_LABELS,
  formatMinor,
  type HardwareAssetEvidenceSnapshot,
  type HardwareReplacementDecision,
  type HardwareReplacementDecisionStatus,
  type HardwareReplacementPriority,
  type HardwareReplacementRecommendation,
  type TicketClassification,
} from "@itam/shared";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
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

function policyLine(asset: HardwareAssetEvidenceSnapshot): string {
  if (!asset.policyBasis) return "No category refresh policy";
  const basis =
    asset.policyBasis === "warranty"
      ? "Warranty end"
      : `${asset.policyMonths ?? "?"} mo after purchase`;
  if (!asset.policyDueDay || asset.policyFiscalYear === null || asset.policyQuarter === null) {
    return `Date missing (${basis})`;
  }
  const overdue =
    asset.policyOverdueDays !== null && asset.policyOverdueDays > 0
      ? ` · overdue ${asset.policyOverdueDays}d`
      : "";
  return `FY${asset.policyFiscalYear} Q${asset.policyQuarter} · ${asset.policyDueDay} (${basis}${overdue})`;
}

export default function HardwareReplacementsScreen() {
  const { access, can, has } = useSession();
  if (!access) return <Loading />;
  if (!has("reports")) {
    return (
      <>
        <Stack.Screen options={{ title: "Replacement advice" }} />
        <Message
          icon="info"
          title="Reports and budgets is off"
          message="An admin can turn Reports and budgets on in Administration → Features."
        />
      </>
    );
  }
  if (!can("reports.read") || !can("assets.read") || ("locationScope" in access && access.locationScope)) {
    return (
      <>
        <Stack.Screen options={{ title: "Replacement advice" }} />
        <FormScreen>
          <ErrorNote message="Hardware replacement recommendations require Reports and Assets access across all locations." />
        </FormScreen>
      </>
    );
  }
  return <HardwareReplacementsBody />;
}

function HardwareReplacementsBody() {
  const router = useRouter();
  const theme = useTheme();
  const { runId: paramRunId } = useLocalSearchParams<{ runId?: string }>();
  const status = useLive(api.hardwareReplacements.status, {});
  const startRun = useMutation(api.hardwareReplacements.start);
  const retryRun = useMutation(api.hardwareReplacements.retry);
  const saveNotes = useMutation(api.hardwareReplacements.updateManualNotes);

  const [selectedRunId, setSelectedRunId] = useState<Id<"hardwareReplacementRuns"> | null>(
    paramRunId ? (paramRunId as Id<"hardwareReplacementRuns">) : null,
  );
  const [priorityFilter, setPriorityFilter] = useState<HardwareReplacementPriority | "all">("all");
  const [decisionFilter, setDecisionFilter] = useState<HardwareReplacementDecisionStatus | "all">("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState("");
  const [notesDirty, setNotesDirty] = useState(false);
  const [notesKey, setNotesKey] = useState(0);

  const effectiveRunId = selectedRunId ?? status.data?.latestRun?.id ?? null;
  const detail = useLive(
    api.hardwareReplacements.get,
    effectiveRunId ? { runId: effectiveRunId } : "skip",
  );

  const loadedId = detail.data?.run.id ?? null;
  const loadedNotes = detail.data?.run.manualNotes ?? "";
  useEffect(() => {
    if (!notesDirty) {
      setNotesDraft(loadedNotes);
      setNotesKey((k) => k + 1);
    }
  }, [loadedId, loadedNotes, notesDirty]);

  const snapshot = detail.data?.snapshot ?? null;
  const result = detail.data?.result ?? null;
  const decisions = useMemo(() => detail.data?.decisions ?? {}, [detail.data?.decisions]);
  const assetById = useMemo(
    () => new Map((snapshot?.assets ?? []).map((asset) => [asset.assetId, asset])),
    [snapshot?.assets],
  );

  const filtered = useMemo(() => {
    return (result?.recommendations ?? []).filter((rec) => {
      if (priorityFilter !== "all" && rec.priority !== priorityFilter) return false;
      const decisionStatus = decisions[rec.id]?.status ?? "open";
      if (decisionFilter !== "all" && decisionStatus !== decisionFilter) return false;
      return true;
    });
  }, [result?.recommendations, priorityFilter, decisionFilter, decisions]);

  if (status.status === "loading" && !status.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Replacement advice" }} />
        <Loading />
      </>
    );
  }
  if (status.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Replacement advice" }} />
        <Message icon="warning" title="Couldn't load replacement advice" message={status.error} />
      </>
    );
  }

  const info = status.data!;
  const coverage = snapshot?.coverage ?? info.coverage;
  const run = detail.data?.run ?? null;
  const canManage = detail.data?.canManage ?? info.canManage;

  async function onStart() {
    setBusy(true);
    setError(null);
    try {
      const started = await startRun({ ...(notesDraft.trim() ? { manualNotes: notesDraft.trim() } : {}) });
      setSelectedRunId(started.runId);
      setNotesDirty(false);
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
      Alert.alert("Notes saved", "Planning notes stay intact if AI fails or refreshes.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "Replacement advice", headerLargeTitle: false }} />
      <FormScreen>
        <ErrorNote message={error} />

        <Section title="Evidence coverage">
          <NavRow
            icon={coverage.repairs.status === "available" ? "checkCircle" : "warning"}
            iconColor={coverage.repairs.status === "available" ? theme.success : theme.warning}
            title={`Repairs: ${coverage.repairs.status === "available" ? "Tracked" : "Missing history"}`}
            subtitle={coverage.repairs.reason}
          />
          <NavRow
            icon={coverage.support.status === "available" ? "checkCircle" : "warning"}
            iconColor={coverage.support.status === "available" ? theme.success : theme.warning}
            title={`Support tickets: ${coverage.support.status === "available" ? "Tracked" : "Missing history"}`}
            subtitle={coverage.support.reason}
          />
          <SectionFooter>
            <Note>Missing history is never treated as a clean record. Assets are never changed automatically.</Note>
          </SectionFooter>
        </Section>

        <Section title="Analysis">
          {!info.enabled ? (
            <NavRow
              icon="warning"
              iconColor={theme.warning}
              title="AI replacement advice is unavailable"
              subtitle={info.disabledReason ?? "An admin can turn it on in Administration → AI."}
            />
          ) : null}
          {info.recentRuns.length > 1 ? (
            <Picker
              selectedValue={effectiveRunId ?? ""}
              onValueChange={(value) => {
                setSelectedRunId(value ? (String(value) as Id<"hardwareReplacementRuns">) : null);
                setNotesDirty(false);
              }}
            >
              {info.recentRuns.map((item) => (
                <Picker.Item
                  key={item.id}
                  label={`${formatDateTime(item.createdAt)} · ${
                    item.status === "ready"
                      ? `${item.recommendationCount} prioritized`
                      : item.status === "failed"
                        ? "Failed"
                        : "Running…"
                  }`}
                  value={item.id}
                />
              ))}
            </Picker>
          ) : null}
          {canManage ? (
            <ActionRow
              icon="sparkles"
              label={busy ? "Working…" : info.latestRun ? "Run fresh analysis" : "Prioritize replacements"}
              disabled={busy || !info.enabled || run?.status === "running" || info.ownedAssetCount === 0}
              onPress={() => void onStart()}
            />
          ) : null}
          {run?.status === "running" ? (
            <InfoRow label="Status" value={`Evaluating ${run.evaluatedAssets} owned devices…`} />
          ) : null}
          {run?.status === "failed" ? (
            <>
              <NavRow
                icon="warning"
                iconColor={theme.danger}
                title="Analysis failed"
                subtitle={`${run.error ?? "Provider error."} Your notes, decisions, and forecast are unchanged.`}
              />
              {canManage ? (
                <ActionRow
                  icon="refresh"
                  label={busy ? "Retrying…" : "Try again"}
                  disabled={busy || !info.enabled}
                  onPress={() => void onRetry()}
                />
              ) : null}
            </>
          ) : null}
          {run?.status === "ready" && canManage ? (
            <ActionRow
              icon="refresh"
              label="Refresh analysis"
              disabled={busy || !info.enabled}
              onPress={() => void onRetry()}
            />
          ) : null}
        </Section>

        {detail.data?.summary ? (
          <Section title="Snapshot summary">
            <InfoRow
              label="Evaluated"
              value={`${detail.data.summary.evaluatedAssets} of ${detail.data.summary.totalOwnedAssets} owned`}
            />
            <InfoRow label="Past policy due" value={String(detail.data.summary.overduePolicyCount)} />
            <InfoRow label="Expired warranty" value={String(detail.data.summary.expiredWarrantyCount)} />
            <InfoRow label="With repairs" value={String(detail.data.summary.withRepairsCount)} />
            <InfoRow label="With support tickets" value={String(detail.data.summary.withSupportTicketsCount)} />
            <InfoRow label="Verified clean" value={String(detail.data.summary.cleanTrackedCount)} />
            <InfoRow label="Missing purchase date" value={String(detail.data.summary.missingAgeCount)} />
            <InfoRow label="Missing warranty date" value={String(detail.data.summary.missingWarrantyCount)} />
          </Section>
        ) : null}

        {run?.status === "ready" && result ? (
          <>
            <Section title="Overview">
              <Note>{result.overview}</Note>
              {result.caveats.map((caveat, index) => (
                <NavRow key={index} icon="warning" iconColor={theme.warning} title={caveat} />
              ))}
            </Section>

            <Section title={`Prioritized devices (${filtered.length})`}>
              <Picker
                selectedValue={priorityFilter}
                onValueChange={(value) => setPriorityFilter(value as HardwareReplacementPriority | "all")}
              >
                <Picker.Item label="All priorities" value="all" />
                {HARDWARE_REPLACEMENT_PRIORITIES.map((value) => (
                  <Picker.Item key={value} label={HARDWARE_REPLACEMENT_PRIORITY_LABELS[value]} value={value} />
                ))}
              </Picker>
              <Picker
                selectedValue={decisionFilter}
                onValueChange={(value) => setDecisionFilter(value as HardwareReplacementDecisionStatus | "all")}
              >
                <Picker.Item label="All decisions" value="all" />
                {HARDWARE_REPLACEMENT_DECISIONS.map((value) => (
                  <Picker.Item key={value} label={HARDWARE_REPLACEMENT_DECISION_LABELS[value]} value={value} />
                ))}
              </Picker>
              {filtered.length === 0 ? <Note>No devices match these filters.</Note> : null}
            </Section>

            {filtered.map((rec) => {
              const asset = assetById.get(rec.assetId);
              if (!asset) return null;
              return (
                <MobileRecommendationSection
                  key={rec.id}
                  runId={run.id}
                  recommendation={rec}
                  asset={asset}
                  decision={decisions[rec.id] ?? null}
                  canManage={canManage}
                  onOpenAsset={() => router.push(routes.asset(asset.assetId))}
                />
              );
            })}
          </>
        ) : null}

        <Section title="Manual planning notes">
          <Field
            key={notesKey}
            placeholder="Budget constraints, department timing, or vendor lead times…"
            defaultValue={notesDraft}
            multiline
            numberOfLines={3}
            onChangeText={(text) => {
              setNotesDraft(text);
              setNotesDirty(true);
            }}
          />
          {run && canManage ? (
            <ActionRow
              label={busy ? "Saving…" : "Save notes"}
              disabled={busy || !notesDirty}
              onPress={() => void onSaveNotes()}
            />
          ) : null}
        </Section>
      </FormScreen>
    </>
  );
}

function MobileRecommendationSection({
  runId,
  recommendation,
  asset,
  decision,
  canManage,
  onOpenAsset,
}: {
  runId: Id<"hardwareReplacementRuns">;
  recommendation: HardwareReplacementRecommendation;
  asset: HardwareAssetEvidenceSnapshot;
  decision: HardwareReplacementDecision | null;
  canManage: boolean;
  onOpenAsset: () => void;
}) {
  const theme = useTheme();
  const updateDecision = useMutation(api.hardwareReplacements.updateDecision);
  const [status, setStatus] = useState<HardwareReplacementDecisionStatus>(decision?.status ?? "open");
  const [plannedQuarter, setPlannedQuarter] = useState(decision?.plannedQuarter ?? "");
  const [note, setNote] = useState(decision?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const stamp = decision?.updatedAt ?? 0;
  useEffect(() => {
    setStatus(decision?.status ?? "open");
    setPlannedQuarter(decision?.plannedQuarter ?? "");
    setNote(decision?.note ?? "");
    setFormKey((k) => k + 1);
  }, [stamp, decision?.status, decision?.plannedQuarter, decision?.note]);

  const citedRepairs = asset.repairs.filter((repair) => recommendation.repairIds.includes(repair.id));
  const citedTickets = asset.tickets.filter((ticket) => recommendation.ticketIds.includes(ticket.id));
  const repairSpend = asset.repairSpendByCurrency
    .map((row) => formatMinor(row.amountMinor, row.currency))
    .join(" + ");

  const dirty =
    status !== (decision?.status ?? "open") ||
    (status === "planned" ? plannedQuarter.trim() : "") !== (decision?.plannedQuarter ?? "") ||
    note.trim() !== (decision?.note ?? "");

  async function saveDecision() {
    setSaving(true);
    try {
      await updateDecision({
        runId,
        recommendationId: recommendation.id,
        status,
        plannedQuarter: status === "planned" ? plannedQuarter.trim() || null : null,
        note: note.trim() || undefined,
      });
      Alert.alert("Decision saved", `${asset.assetTag} updated without changing the asset record.`);
    } catch (caught) {
      Alert.alert("Could not save decision", errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section
      title={`${HARDWARE_REPLACEMENT_PRIORITY_LABELS[recommendation.priority]} · ${asset.assetTag} · ${asset.name}`}
    >
      <NavRow
        title="Open asset"
        subtitle={[
          asset.category,
          [asset.make, asset.model].filter(Boolean).join(" ") || null,
          asset.costCenter ?? "No cost center",
        ]
          .filter(Boolean)
          .join(" · ")}
        value={
          asset.replacementCurrency && asset.replacementEstimateMinor !== null
            ? formatMinor(asset.replacementEstimateMinor, asset.replacementCurrency)
            : undefined
        }
        onPress={onOpenAsset}
      />
      <InfoRow label="Policy date" value={policyLine(asset)} />
      <InfoRow label="AI timing" value={recommendation.recommendedTiming} />
      <InfoRow
        label="Age"
        value={asset.ageMonths !== null ? `${asset.ageMonths} months` : "Missing purchase date"}
      />
      <InfoRow
        label="Warranty"
        value={
          asset.warrantyExpiresDay
            ? `${asset.warrantyStatus.replace("_", " ")} (${asset.warrantyExpiresDay})`
            : "Missing warranty date"
        }
      />
      <InfoRow
        label="Repairs"
        value={
          asset.repairHistoryStatus === "missing"
            ? "Missing history"
            : asset.repairHistoryStatus === "clean"
              ? "Clean (0 repairs)"
              : [
                  `${asset.repairCount} logged`,
                  repairSpend || null,
                  asset.repairCostSharePct !== null ? `${asset.repairCostSharePct}% of cost` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
        }
      />
      <InfoRow
        label="Support"
        value={
          asset.supportHistoryStatus === "missing"
            ? "Missing history"
            : asset.supportHistoryStatus === "clean"
              ? "Clean (0 tickets)"
              : `${asset.totalTicketCount} total · ${asset.qualifyingTicketCount90d} in 90d`
        }
      />
      <Note>{`${recommendation.summary} ${recommendation.reasons.join(" ")} Next step: ${recommendation.recommendedAction}`}</Note>
      {recommendation.dataGaps.length > 0 ? (
        <NavRow
          icon="warning"
          iconColor={theme.warning}
          title="Missing history (not treated as clean)"
          subtitle={recommendation.dataGaps.join(" ")}
        />
      ) : null}
      {asset.openReliabilityReview ? (
        <NavRow
          icon="warning"
          iconColor={theme.danger}
          title="Open reliability review"
          subtitle={`${asset.openReliabilityReview.qualifyingTicketCount} qualifying · ${asset.openReliabilityReview.recurringIncidentCount} recurring`}
          onPress={onOpenAsset}
        />
      ) : null}
      {citedRepairs.map((repair) => (
        <NavRow
          key={repair.id}
          title={`Repair: ${repair.title}`}
          subtitle={[
            repair.kind,
            repair.status,
            repair.openedDay,
            repair.costMinor !== null && repair.currency ? formatMinor(repair.costMinor, repair.currency) : "cost missing",
          ].join(" · ")}
          onPress={onOpenAsset}
        />
      ))}
      {citedTickets.map((ticket) => (
        <NavRow
          key={ticket.id}
          title={`${ticket.providerLabel} #${ticket.ref} · ${ticket.subject}`}
          subtitle={[
            TICKET_CLASSIFICATION_LABELS[ticket.classification as TicketClassification] ?? ticket.classification,
            ticket.openedDay,
          ].join(" · ")}
          onPress={() => {
            if (ticket.url) void Linking.openURL(ticket.url);
            else onOpenAsset();
          }}
        />
      ))}
      {canManage ? (
        <>
          <Picker
            selectedValue={status}
            onValueChange={(value) => setStatus(value as HardwareReplacementDecisionStatus)}
          >
            {HARDWARE_REPLACEMENT_DECISIONS.map((value) => (
              <Picker.Item
                key={value}
                label={`Decision: ${HARDWARE_REPLACEMENT_DECISION_LABELS[value]}`}
                value={value}
              />
            ))}
          </Picker>
          {status === "planned" ? (
            <Field
              key={`q-${formKey}`}
              label="Target quarter"
              placeholder="FY2027 Q2"
              defaultValue={plannedQuarter}
              onChangeText={setPlannedQuarter}
            />
          ) : null}
          <Field
            key={`n-${formKey}`}
            label="Decision note"
            placeholder="Optional note (asset record stays unchanged)"
            defaultValue={note}
            onChangeText={setNote}
          />
          <ActionRow
            label={saving ? "Saving…" : "Save decision"}
            disabled={saving || !dirty}
            onPress={() => void saveDecision()}
          />
        </>
      ) : null}
    </Section>
  );
}
