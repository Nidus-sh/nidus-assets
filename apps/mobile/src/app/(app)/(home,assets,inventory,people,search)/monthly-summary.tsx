import { Picker } from "@expo/ui";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  MONTHLY_SUMMARY_STATUS_LABELS,
  formatMinor,
  monthlySummaryMarkdown,
  monthlySummaryPdf,
  type CurrencyBucket,
  type CurrencyPeriodDelta,
} from "@itam/shared";
import { File, Paths } from "expo-file-system";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import * as Sharing from "expo-sharing";
import { useEffect, useState } from "react";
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

function formatBuckets(buckets: readonly CurrencyBucket[], empty = "None") {
  if (buckets.length === 0) return empty;
  return buckets.map((b) => `${formatMinor(b.amountMinor, b.currency)} (${b.count})`).join(" · ");
}

function formatDelta(d: CurrencyPeriodDelta) {
  const sign = d.deltaMinor > 0 ? "+" : d.deltaMinor < 0 ? "-" : "";
  const diff = formatMinor(Math.abs(d.deltaMinor), d.currency);
  const pct = d.deltaPct === null ? "" : ` (${d.deltaPct > 0 ? "+" : ""}${d.deltaPct}%)`;
  return `${d.currency}: ${formatMinor(d.currentMinor, d.currency)} vs ${formatMinor(d.priorMinor, d.currency)} (${sign}${diff}${pct})`;
}

export default function MonthlyExecutiveSummaryScreen() {
  const { access, can, has } = useSession();
  const { summaryId, period } = useLocalSearchParams<{ summaryId?: string; period?: string }>();

  if (!access) return <Loading />;
  if (!has("reports")) {
    return (
      <>
        <Stack.Screen options={{ title: "Monthly summary" }} />
        <Message
          icon="info"
          title="Reports is off"
          message="An admin can turn Reports on in Administration → Features."
        />
      </>
    );
  }
  const scoped = "locationScope" in access && Boolean(access.locationScope);
  if (scoped) {
    return (
      <>
        <Stack.Screen options={{ title: "Monthly summary" }} />
        <Message
          icon="lock"
          title="All-locations access required"
          message="Monthly executive summaries combine company-wide spending, inventory totals, and fiscal-year budgets."
        />
      </>
    );
  }
  if (!can("reports.read") || !can("assets.read")) {
    return (
      <>
        <Stack.Screen options={{ title: "Monthly summary" }} />
        <FormScreen>
          <ErrorNote message="Monthly executive summaries require Reports read and Assets read permissions." />
        </FormScreen>
      </>
    );
  }

  return <MonthlySummaryBody initialSummaryId={summaryId} initialPeriod={period} />;
}

function MonthlySummaryBody({
  initialSummaryId,
  initialPeriod,
}: {
  initialSummaryId?: string;
  initialPeriod?: string;
}) {
  const router = useRouter();
  const theme = useTheme();
  const { can } = useSession();

  const status = useLive(api.monthlyExecutiveSummaries.status, {});
  const createSummary = useMutation(api.monthlyExecutiveSummaries.create);
  const retryAi = useMutation(api.monthlyExecutiveSummaries.retryAi);
  const saveDraft = useMutation(api.monthlyExecutiveSummaries.saveDraft);
  const applyAiDraft = useMutation(api.monthlyExecutiveSummaries.applyAiDraft);
  const setApproval = useMutation(api.monthlyExecutiveSummaries.setApproval);

  const [selectedId, setSelectedId] = useState<Id<"monthlyExecutiveSummaries"> | null>(
    initialSummaryId ? (initialSummaryId as Id<"monthlyExecutiveSummaries">) : null,
  );
  const [period, setPeriod] = useState<string>(initialPeriod ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [overview, setOverview] = useState("");
  const [spendingSummary, setSpendingSummary] = useState("");
  const [inventorySummary, setInventorySummary] = useState("");
  const [budgetSummary, setBudgetSummary] = useState("");
  const [risksSummary, setRisksSummary] = useState("");
  const [nextSteps, setNextSteps] = useState("");
  const [ownerNotes, setOwnerNotes] = useState("");
  const [dirty, setDirty] = useState(false);
  const [formKey, setFormKey] = useState(0);

  useEffect(() => {
    if (!status.data || period) return;
    const candidate =
      (initialPeriod && status.data.availablePeriods.some((p) => p.period === initialPeriod) ? initialPeriod : null) ??
      status.data.availablePeriods[1]?.period ??
      status.data.availablePeriods[0]?.period ??
      "";
    setPeriod(candidate);
  }, [status.data, period, initialPeriod]);

  const effectiveId = selectedId ?? status.data?.latestSummary?.id ?? null;
  const detail = useLive(
    api.monthlyExecutiveSummaries.get,
    effectiveId ? { summaryId: effectiveId } : "skip",
  );

  const loadedKey = detail.data ? `${detail.data.id}:${detail.data.editedDraft?.updatedAt ?? 0}` : "";
  useEffect(() => {
    const edited = detail.data?.editedDraft;
    if (!edited || dirty) return;
    setTitle(edited.title);
    setOverview(edited.overview);
    setSpendingSummary(edited.spendingSummary);
    setInventorySummary(edited.inventorySummary);
    setBudgetSummary(edited.budgetSummary);
    setRisksSummary(edited.risksSummary);
    setNextSteps(edited.nextSteps);
    setOwnerNotes(edited.ownerNotes);
    setFormKey((k) => k + 1);
  }, [loadedKey, dirty]);

  if (status.status === "loading" && !status.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Monthly summary" }} />
        <Loading />
      </>
    );
  }
  if (status.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Monthly summary" }} />
        <Message icon="warning" title="Couldn't load" message={status.error} />
      </>
    );
  }

  const s = status.data!;
  const row = detail.data;
  const snapshot = row?.snapshot ?? null;

  async function onCreate(generateWithAi: boolean) {
    if (!period) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createSummary({ period, generateWithAi });
      setSelectedId(created.summaryId);
      setDirty(false);
      setNotice(generateWithAi ? "Drafting executive summary with AI…" : "Manual summary created.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onRetryAi() {
    if (!row) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await retryAi({ summaryId: row.id });
      setNotice("Retrying AI draft… Your manual edits are preserved.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onSaveEdits() {
    if (!row) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await saveDraft({
        summaryId: row.id,
        title,
        overview,
        spendingSummary,
        inventorySummary,
        budgetSummary,
        risksSummary,
        nextSteps,
        ownerNotes,
      });
      setDirty(false);
      setNotice("Edits saved.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onApplyAi() {
    if (!row) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await applyAiDraft({ summaryId: row.id });
      setDirty(false);
      setNotice("Copied AI draft into the editor.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onSetApproval(approved: boolean) {
    if (!row) return;
    if (dirty) {
      setError("Save your edits first before changing review approval.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await setApproval({ summaryId: row.id, approved });
      setNotice(approved ? "Marked reviewed and ready to share." : "Reopened as a draft.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function shareExport(format: "md" | "pdf") {
    if (!row || !snapshot) return;
    setError(null);
    try {
      const exportDoc = {
        snapshot,
        edited: {
          title,
          overview,
          spendingSummary,
          inventorySummary,
          budgetSummary,
          risksSummary,
          nextSteps,
          ownerNotes,
          editedByOwner: row.editedDraft?.editedByOwner ?? dirty,
          updatedAt: row.editedDraft?.updatedAt ?? row.updatedAt,
        },
        aiDraft: row.aiDraft,
        status: row.status,
        reviewedByName: row.reviewedByName,
        reviewedAtDay: row.reviewedAtDay,
      };
      const fileName = `executive-summary-${row.period}.${format}`;
      const body = format === "pdf" ? monthlySummaryPdf(exportDoc) : monthlySummaryMarkdown(exportDoc);
      const file = new File(Paths.cache, fileName);
      if (file.exists) file.delete();
      file.create();
      file.write(body);
      await Sharing.shareAsync(file.uri, {
        mimeType: format === "pdf" ? "application/pdf" : "text/markdown",
        dialogTitle: fileName,
      });
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "Monthly summary" }} />
      <FormScreen>
        <ErrorNote message={error} />
        {notice ? (
          <Section>
            <Note>{notice}</Note>
          </Section>
        ) : null}

        <Section title="Report month">
          <Picker selectedValue={period} onValueChange={setPeriod}>
            {s.availablePeriods.map((item, idx) => (
              <Picker.Item
                key={item.period}
                label={idx === 0 ? `${item.label} (in progress)` : item.label}
                value={item.period}
              />
            ))}
          </Picker>
          {s.canCreate ? (
            <>
              <ActionRow
                label={busy ? "Working…" : "Draft with AI"}
                disabled={busy || !s.enabled || !period}
                onPress={() => void onCreate(true)}
              />
              <ActionRow
                label="Create manual summary"
                disabled={busy || !period}
                onPress={() => void onCreate(false)}
              />
            </>
          ) : null}
          {!s.enabled ? (
            <SectionFooter>
              <Note>
                {`${s.disabledReason ?? "AI monthly summaries are turned off."} Manual summaries remain available.`}
              </Note>
            </SectionFooter>
          ) : null}
          {!s.enabled && can("admin.access") ? (
            <NavRow title="Configure AI settings" icon="sparkles" onPress={() => router.push(routes.adminPage("ai"))} />
          ) : null}
        </Section>

        {s.recentSummaries.length > 0 ? (
          <Section title="Recent summaries">
            <Picker
              selectedValue={effectiveId ?? ""}
              onValueChange={(value) => {
                setSelectedId(value as Id<"monthlyExecutiveSummaries">);
                setDirty(false);
              }}
            >
              {s.recentSummaries.map((item) => (
                <Picker.Item
                  key={item.id}
                  label={`${item.periodLabel} · ${MONTHLY_SUMMARY_STATUS_LABELS[item.status]}`}
                  value={item.id}
                />
              ))}
            </Picker>
          </Section>
        ) : null}

        {row && snapshot ? (
          <>
            <Section title="Period & status">
              <InfoRow label="Status" value={MONTHLY_SUMMARY_STATUS_LABELS[row.status]} />
              <InfoRow
                label="Calendar month"
                value={`${snapshot.periodLabel} (${snapshot.periodStartDay} → ${snapshot.periodEndDay})`}
              />
              <InfoRow label="Fiscal period" value={`FY${snapshot.fiscalYear} Q${snapshot.fiscalQuarter}`} />
              <InfoRow label="Time zone" value={snapshot.timeZone} />
              <InfoRow
                label="Currencies"
                value={snapshot.currenciesPresent.length ? snapshot.currenciesPresent.join(", ") : "None"}
              />
              {snapshot.isPartialMonth ? (
                <InfoRow
                  label="Partial month"
                  value={`${snapshot.daysElapsed} of ${snapshot.totalDaysInMonth} days`}
                />
              ) : null}
              <InfoRow label="Owner" value={row.ownerName} />
              {row.reviewedAt ? (
                <InfoRow
                  label="Reviewed"
                  value={`${row.reviewedByName ?? "Owner"} · ${formatDateTime(row.reviewedAt)}`}
                />
              ) : null}
            </Section>

            {row.status === "failed" ? (
              <Section title="AI draft failed">
                <NavRow
                  icon="warning"
                  iconColor={theme.danger}
                  title={row.error ?? "AI provider failed"}
                  subtitle="Deterministic totals and manual edits remain preserved."
                />
                {row.canEdit && s.enabled ? (
                  <ActionRow label="Retry AI draft" disabled={busy} onPress={() => void onRetryAi()} />
                ) : null}
              </Section>
            ) : null}

            <Section title={`Comparison vs. ${snapshot.comparison.priorPeriodLabel}`}>
              <InfoRow
                label="Comparable"
                value={snapshot.comparison.comparable ? "Yes" : "Withheld (not comparable)"}
              />
              {snapshot.comparison.comparable ? (
                <>
                  {row.aiDraft?.comparisonNote ? <Note>{row.aiDraft.comparisonNote}</Note> : null}
                  {snapshot.comparison.invoiceSpendDeltas.map((d) => (
                    <Note key={`inv-${d.currency}`}>{`Invoices · ${formatDelta(d)}`}</Note>
                  ))}
                  {snapshot.comparison.assetPurchaseDeltas.map((d) => (
                    <Note key={`pur-${d.currency}`}>{`Purchases · ${formatDelta(d)}`}</Note>
                  ))}
                </>
              ) : (
                snapshot.comparison.reasons.map((r) => <Note key={r}>{`• ${r}`}</Note>)
              )}
            </Section>

            {snapshot.missingDataItems.length > 0 ? (
              <Section title="Missing data disclosures">
                {snapshot.missingDataItems.map((item) => (
                  <Note key={item}>{`• ${item}`}</Note>
                ))}
              </Section>
            ) : null}

            {row.aiDraft && row.aiDraft.claims.length > 0 ? (
              <Section title="Section-linked highlights">
                {row.aiDraft.claims.map((claim) => (
                  <NavRow
                    key={claim.id}
                    title={`[${claim.sectionLabel}]${claim.currencies.length ? ` (${claim.currencies.join(", ")})` : ""}`}
                    subtitle={`${claim.text}${claim.caveat ? `\nCaveat: ${claim.caveat}` : ""}`}
                  />
                ))}
              </Section>
            ) : null}

            <Section title="Owner review & edit">
              {row.canEdit && row.aiDraft && row.editedDraft?.editedByOwner ? (
                <ActionRow label="Apply AI draft to editor" disabled={busy} onPress={() => void onApplyAi()} />
              ) : null}
              <Field
                key={`title-${formKey}`}
                label="Title"
                defaultValue={title}
                editable={row.canEdit}
                onChangeText={(v) => {
                  setTitle(v);
                  setDirty(true);
                }}
              />
              <Field
                key={`overview-${formKey}`}
                label="Overview"
                defaultValue={overview}
                editable={row.canEdit}
                multiline
                onChangeText={(v) => {
                  setOverview(v);
                  setDirty(true);
                }}
              />
              <Field
                key={`spending-${formKey}`}
                label="Spending"
                defaultValue={spendingSummary}
                editable={row.canEdit}
                multiline
                onChangeText={(v) => {
                  setSpendingSummary(v);
                  setDirty(true);
                }}
              />
              <Field
                key={`inventory-${formKey}`}
                label="Inventory changes"
                defaultValue={inventorySummary}
                editable={row.canEdit}
                multiline
                onChangeText={(v) => {
                  setInventorySummary(v);
                  setDirty(true);
                }}
              />
              <Field
                key={`budgets-${formKey}`}
                label={`Budget variances (FY${snapshot.fiscalYear})`}
                defaultValue={budgetSummary}
                editable={row.canEdit}
                multiline
                onChangeText={(v) => {
                  setBudgetSummary(v);
                  setDirty(true);
                }}
              />
              <Field
                key={`risks-${formKey}`}
                label={`Upcoming risks (${snapshot.risks.horizonDays}d)`}
                defaultValue={risksSummary}
                editable={row.canEdit}
                multiline
                onChangeText={(v) => {
                  setRisksSummary(v);
                  setDirty(true);
                }}
              />
              <Field
                key={`next-${formKey}`}
                label="Next steps"
                defaultValue={nextSteps}
                editable={row.canEdit}
                multiline
                onChangeText={(v) => {
                  setNextSteps(v);
                  setDirty(true);
                }}
              />
              <Field
                key={`notes-${formKey}`}
                label="Reviewer notes"
                defaultValue={ownerNotes}
                editable={row.canEdit}
                multiline
                onChangeText={(v) => {
                  setOwnerNotes(v);
                  setDirty(true);
                }}
              />
              {row.canEdit ? (
                <>
                  <ActionRow label="Save edits" disabled={busy || !dirty} onPress={() => void onSaveEdits()} />
                  {row.status === "approved" ? (
                    <ActionRow label="Reopen draft" disabled={busy} onPress={() => void onSetApproval(false)} />
                  ) : (
                    <ActionRow
                      label="Mark reviewed & ready to share"
                      disabled={busy || row.status === "running" || dirty}
                      onPress={() => void onSetApproval(true)}
                    />
                  )}
                </>
              ) : null}
              <ActionRow label="Share Markdown (.md)" onPress={() => void shareExport("md")} />
              <ActionRow label="Share PDF (.pdf)" onPress={() => void shareExport("pdf")} />
            </Section>

            <Section title="Report totals">
              <InfoRow
                label="Invoices"
                value={formatBuckets(snapshot.spending.invoicesByCurrency, snapshot.spending.invoicesAvailable ? "None" : "Module off")}
              />
              <InfoRow label="Asset purchases" value={formatBuckets(snapshot.spending.assetPurchasesByCurrency)} />
              <InfoRow label="Asset sales" value={formatBuckets(snapshot.spending.assetSalesByCurrency)} />
              <InfoRow
                label="Assets"
                value={`+${snapshot.inventory.assetsAddedCount} added · ${snapshot.inventory.activeAssetsAtEnd} active`}
              />
              <InfoRow
                label="Stock"
                value={
                  snapshot.inventory.inventoryAvailable
                    ? `+${snapshot.inventory.stockReceiptsUnits} / -${snapshot.inventory.stockIssuesUnits} · ${snapshot.inventory.stockUnitsAtEnd} on hand`
                    : "Unavailable"
                }
              />
              <InfoRow
                label={`FY${snapshot.fiscalYear} budgets`}
                value={`${snapshot.budgets.configuredBudgetCount} configured · ${snapshot.budgets.overBudgetCount} over`}
              />
              <InfoRow label="Warranties expiring (90d)" value={String(snapshot.risks.warrantiesExpiringCount)} />
              <InfoRow label="Refresh due (90d)" value={String(snapshot.risks.refreshDueCount)} />
            </Section>
          </>
        ) : null}
      </FormScreen>
    </>
  );
}
