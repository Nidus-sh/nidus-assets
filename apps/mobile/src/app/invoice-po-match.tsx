import { Picker, Switch } from "@expo/ui";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  PO_DISCREPANCY_LABELS,
  PO_MATCH_STATUS_LABELS,
  buildDeterministicPoMappings,
  evaluatePoMatchDeterministic,
  formatMinor,
  type InvoicePoLineMapping,
} from "@itam/shared";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { useOrdersAccess } from "~/components/order-invoice";
import { SheetHeader } from "~/components/sheet";
import {
  ActionRow,
  ErrorNote,
  Field,
  FormScreen,
  InfoRow,
  Loading,
  NavRow,
  Note,
  Section,
  SectionFooter,
} from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function InvoicePoMatchScreen() {
  const { invoiceId } = useLocalSearchParams<{ invoiceId?: string }>();
  const allowed = useOrdersAccess();
  if (!allowed || !invoiceId) {
    return (
      <>
        <SheetHeader title="Match invoice to PO" cancelLabel="Close" />
        <FormScreen>
          <ErrorNote message="Purchase order matching requires access to all locations and permission to create assets or receive stock." />
        </FormScreen>
      </>
    );
  }
  return <InvoicePoMatchBody invoiceId={invoiceId as Id<"invoices">} />;
}

function InvoicePoMatchBody({ invoiceId }: { invoiceId: Id<"invoices"> }) {
  const router = useRouter();
  const theme = useTheme();
  const { can } = useSession();

  const status = useLive(api.invoicePoMatching.status, { invoiceId });
  const startMatch = useMutation(api.invoicePoMatching.start);
  const retryAi = useMutation(api.invoicePoMatching.retryAi);
  const updateReview = useMutation(api.invoicePoMatching.updateReview);
  const applyAi = useMutation(api.invoicePoMatching.applyAiSuggestions);
  const approveLink = useMutation(api.invoicePoMatching.approveLink);

  const [selectedRunId, setSelectedRunId] = useState<Id<"invoicePoMatchRuns"> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [draftOrderId, setDraftOrderId] = useState("");
  const [draftMappings, setDraftMappings] = useState<InvoicePoLineMapping[]>([]);
  const [draftNotes, setDraftNotes] = useState("");
  const [dirty, setDirty] = useState(false);
  const [ackDiscrepancies, setAckDiscrepancies] = useState(false);
  const [notesKey, setNotesKey] = useState(0);

  const effectiveRunId = selectedRunId ?? status.data?.latestRun?.id ?? null;
  const runState = useLive(api.invoicePoMatching.get, effectiveRunId ? { runId: effectiveRunId } : "skip");
  const run = runState.data ?? null;
  const snapshot = run?.snapshot ?? null;

  const loadedKey = run ? `${run.id}:${run.updatedAt}:${run.selectedOrderId ?? ""}` : "";
  useEffect(() => {
    if (!run || dirty) return;
    setDraftOrderId(run.selectedOrderId ?? "");
    setDraftMappings(run.mappings);
    setDraftNotes(run.manualNotes);
    setAckDiscrepancies(false);
    setNotesKey((k) => k + 1);
  }, [loadedKey, run, dirty]);

  const selectedOrder = useMemo(
    () => snapshot?.candidateOrders.find((c) => c.orderId === draftOrderId) ?? null,
    [snapshot, draftOrderId],
  );
  const comparison = useMemo(() => {
    if (!snapshot || !draftOrderId) return null;
    return evaluatePoMatchDeterministic(snapshot, draftOrderId, draftMappings);
  }, [snapshot, draftOrderId, draftMappings]);

  if (status.status === "loading" && !status.data) {
    return (
      <>
        <SheetHeader title="Match invoice to PO" cancelLabel="Close" />
        <Loading />
      </>
    );
  }
  if (status.status === "error") {
    return (
      <>
        <SheetHeader title="Match invoice to PO" cancelLabel="Close" />
        <FormScreen>
          <ErrorNote message={status.error} />
        </FormScreen>
      </>
    );
  }

  const s = status.data!;
  const isLinked = Boolean(s.linkedOrderId);

  async function onStart(generateWithAi: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await startMatch({ invoiceId, generateWithAi });
      setSelectedRunId(res.runId);
      setDirty(false);
      setNotice(generateWithAi ? "Matching lines with AI…" : "Manual PO reconciliation started.");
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
    setNotice(null);
    try {
      await retryAi({ runId: run.id });
      setNotice("Retrying AI match… Manual edits preserved.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onSave() {
    if (!run) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await updateReview({
        runId: run.id,
        selectedOrderId: draftOrderId ? (draftOrderId as Id<"purchaseOrders">) : null,
        mappings: draftMappings.map((m) => ({
          invoiceLineIndex: m.invoiceLineIndex,
          poLineIndex: m.poLineIndex,
          reason: m.reason,
        })),
        manualNotes: draftNotes,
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
    if (!run) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await applyAi({ runId: run.id });
      setDirty(false);
      setNotice("Applied AI suggestions.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onApprove() {
    if (!run) return;
    if (dirty) {
      setError("Save your edits before approving the link.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await approveLink({
        runId: run.id,
        acknowledgeDiscrepancies: comparison?.cleanMatch ? false : ackDiscrepancies,
      });
      setNotice(`Linked to ${result.orderNumber}. Receive deliveries separately on the PO.`);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const itemLines = (snapshot?.invoiceLines ?? []).filter((l) => l.kind !== "other");

  return (
    <>
      <SheetHeader title="Match invoice to PO" cancelLabel="Close" />
      <FormScreen>
        <ErrorNote message={error} />
        {notice ? (
          <Section>
            <Note>{notice}</Note>
          </Section>
        ) : null}

        <Section title="Start reconciliation">
          <ActionRow
            label={busy ? "Working…" : "Match lines with AI"}
            disabled={busy || !s.enabled}
            onPress={() => void onStart(true)}
          />
          <ActionRow label="Match manually" disabled={busy} onPress={() => void onStart(false)} />
          {!s.enabled ? (
            <SectionFooter>
              <Note>
                {`${s.disabledReason ?? "AI PO matching is turned off."} Deterministic manual matching works at any time.`}
              </Note>
            </SectionFooter>
          ) : null}
          {!s.enabled && can("admin.access") ? (
            <NavRow title="Configure AI settings" icon="sparkles" onPress={() => router.push(routes.adminPage("ai"))} />
          ) : null}
        </Section>

        {s.recentRuns.length > 1 ? (
          <Section title="Reconciliation runs">
            <Picker
              selectedValue={effectiveRunId ?? ""}
              onValueChange={(value) => {
                setSelectedRunId(value as Id<"invoicePoMatchRuns">);
                setDirty(false);
              }}
            >
              {s.recentRuns.map((r) => (
                <Picker.Item
                  key={r.id}
                  label={`${PO_MATCH_STATUS_LABELS[r.status]}${r.selectedOrderNumber ? ` · ${r.selectedOrderNumber}` : ""}`}
                  value={r.id}
                />
              ))}
            </Picker>
          </Section>
        ) : null}

        {run && snapshot ? (
          <>
            <Section title="Status">
              <InfoRow label="Status" value={PO_MATCH_STATUS_LABELS[run.status]} />
              {run.readBy ? <InfoRow label="AI" value={run.readBy} /> : null}
              {run.status === "failed" ? (
                <>
                  <NavRow
                    icon="warning"
                    iconColor={theme.danger}
                    title={run.error ?? "AI matching failed"}
                    subtitle="Your manual mappings and notes are preserved."
                  />
                  {s.enabled ? (
                    <ActionRow label="Retry AI match" disabled={busy} onPress={() => void onRetry()} />
                  ) : null}
                </>
              ) : null}
              {run.aiResult && run.editedByUser ? (
                <ActionRow label="Apply AI suggestions" disabled={busy} onPress={() => void onApplyAi()} />
              ) : null}
              {run.aiResult?.summary ? <Note>{run.aiResult.summary}</Note> : null}
            </Section>

            <Section title="Candidate purchase order">
              <Picker
                selectedValue={draftOrderId}
                onValueChange={(value) => {
                  const next = String(value);
                  setDraftOrderId(next);
                  setAckDiscrepancies(false);
                  const found = snapshot.candidateOrders.find((c) => c.orderId === next);
                  setDraftMappings(found ? buildDeterministicPoMappings(snapshot.invoiceLines, found) : []);
                  setDirty(true);
                }}
              >
                <Picker.Item label="Choose order" value="" />
                {snapshot.candidateOrders.map((c) => (
                  <Picker.Item
                    key={c.orderId}
                    value={c.orderId}
                    label={`${c.number} · ${c.vendor} (${formatMinor(c.totalMinor, c.currency)})${c.linkedInvoices.length ? ` · ${c.linkedInvoices.length} linked` : ""}`}
                  />
                ))}
              </Picker>
              {selectedOrder ? (
                <>
                  <NavRow
                    title={`Open ${selectedOrder.number}`}
                    subtitle={`${selectedOrder.vendor} · ${selectedOrder.status}`}
                    onPress={() => router.push({ pathname: "/purchase-orders", params: { id: selectedOrder.orderId } })}
                  />
                  {selectedOrder.lines.map((pl) => (
                    <InfoRow
                      key={pl.index}
                      label={`${pl.name} (${pl.received}/${pl.quantity} received)`}
                      value={formatMinor(pl.unitCostMinor, selectedOrder.currency)}
                    />
                  ))}
                  {selectedOrder.linkedInvoices.map((li) => (
                    <NavRow
                      key={li.invoiceId}
                      icon="document"
                      title={`Linked invoice · ${li.invoiceNumber ?? li.vendor ?? li.invoiceDateDay ?? li.invoiceId}`}
                      value={li.amountMinor != null && li.currency ? formatMinor(li.amountMinor, li.currency) : undefined}
                      onPress={() => router.push(routes.invoice(li.invoiceId))}
                    />
                  ))}
                </>
              ) : null}
            </Section>

            {comparison ? (
              <>
                <Section title="Deterministic totals">
                  <InfoRow
                    label={`PO ${comparison.orderNumber}`}
                    value={formatMinor(comparison.poSubtotalMinor, comparison.poCurrency)}
                  />
                  {comparison.priorLinkedInvoiceCount > 0 ? (
                    <InfoRow
                      label={`Prior split invoices (${comparison.priorLinkedInvoiceCount})`}
                      value={formatMinor(comparison.priorLinkedMerchandiseMinor, comparison.poCurrency)}
                    />
                  ) : null}
                  <InfoRow
                    label="Invoice merchandise"
                    value={
                      comparison.invoiceCurrency
                        ? formatMinor(comparison.amounts.merchandiseMinor, comparison.invoiceCurrency)
                        : "Missing currency"
                    }
                  />
                  {comparison.amounts.taxMinor > 0 && comparison.invoiceCurrency ? (
                    <InfoRow
                      label="Invoice tax"
                      value={formatMinor(comparison.amounts.taxMinor, comparison.invoiceCurrency)}
                    />
                  ) : null}
                  <InfoRow
                    label="Invoice total"
                    value={
                      comparison.amounts.statedTotalMinor !== null && comparison.invoiceCurrency
                        ? formatMinor(comparison.amounts.statedTotalMinor, comparison.invoiceCurrency)
                        : "Not recorded"
                    }
                  />
                  <InfoRow
                    label="Currency check"
                    value={
                      comparison.currencyMatch
                        ? `Matches (${comparison.poCurrency})`
                        : `Mismatch (${comparison.invoiceCurrency ?? "—"} vs ${comparison.poCurrency})`
                    }
                  />
                </Section>

                <Section title={`Discrepancies (${comparison.discrepancies.length})`}>
                  {comparison.discrepancies.length === 0 ? (
                    <NavRow icon="checkCircle" iconColor={theme.success} title="No discrepancies found" />
                  ) : (
                    comparison.discrepancies.map((d) => (
                      <NavRow
                        key={d.id}
                        icon={d.severity === "info" ? "info" : "warning"}
                        iconColor={d.severity === "high" ? theme.danger : d.severity === "medium" ? theme.warning : undefined}
                        title={`${PO_DISCREPANCY_LABELS[d.kind]}: ${d.title}`}
                        subtitle={d.detail}
                      />
                    ))
                  )}
                </Section>

                {itemLines.length > 0 && selectedOrder ? (
                  <Section title="Invoice line mapping">
                    {itemLines.map((line) => {
                      const current = draftMappings.find((m) => m.invoiceLineIndex === line.index);
                      const val =
                        current?.poLineIndex === null || current?.poLineIndex === undefined
                          ? ""
                          : String(current.poLineIndex);
                      return (
                        <Picker
                          key={line.index}
                          selectedValue={val}
                          onValueChange={(nextVal) => {
                            const poIdx = String(nextVal) === "" ? null : Number(nextVal);
                            setDraftMappings((prev) => {
                              const entry: InvoicePoLineMapping = {
                                invoiceLineIndex: line.index,
                                poLineIndex: poIdx !== null && Number.isInteger(poIdx) ? poIdx : null,
                                confidence: "manual",
                                reason: poIdx === null ? "Marked unmatched manually" : "Mapped manually",
                                manualOverride: true,
                              };
                              return prev.some((m) => m.invoiceLineIndex === line.index)
                                ? prev.map((m) => (m.invoiceLineIndex === line.index ? entry : m))
                                : [...prev, entry];
                            });
                            setDirty(true);
                          }}
                        >
                          <Picker.Item label={`${line.description} (${line.quantity}) → Unmatched`} value="" />
                          {selectedOrder.lines.map((pl) => (
                            <Picker.Item
                              key={pl.index}
                              value={String(pl.index)}
                              label={`${line.description} (${line.quantity}) → ${pl.name} (${pl.quantity} × ${formatMinor(pl.unitCostMinor, selectedOrder.currency)})`}
                            />
                          ))}
                        </Picker>
                      );
                    })}
                  </Section>
                ) : null}

                <Section title="Approval & notes">
                  <Field
                    key={`notes-${notesKey}`}
                    label="Reviewer notes"
                    defaultValue={draftNotes}
                    multiline
                    onChangeText={(value) => {
                      setDraftNotes(value);
                      setDirty(true);
                    }}
                  />
                  <ActionRow label="Save edits" disabled={busy || !dirty} onPress={() => void onSave()} />
                  {!isLinked && !comparison.cleanMatch ? (
                    <Switch
                      label="Acknowledge discrepancies before linking"
                      value={ackDiscrepancies}
                      onValueChange={setAckDiscrepancies}
                    />
                  ) : null}
                  {!isLinked ? (
                    <ActionRow
                      label="Approve & link to PO"
                      disabled={busy || run.status === "running" || !draftOrderId || dirty || (!comparison.cleanMatch && !ackDiscrepancies)}
                      onPress={() => void onApprove()}
                    />
                  ) : null}
                  <SectionFooter>
                    <Note>
                      Linking associates this invoice with the PO only. Receive deliveries separately on the purchase order, and handle payment externally.
                    </Note>
                  </SectionFooter>
                </Section>
              </>
            ) : null}
          </>
        ) : null}
      </FormScreen>
    </>
  );
}
