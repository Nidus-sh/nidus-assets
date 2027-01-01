import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  PO_DISCREPANCY_LABELS,
  PO_MATCH_NOTES_MAX,
  PO_MATCH_STATUS_LABELS,
  buildDeterministicPoMappings,
  evaluatePoMatchDeterministic,
  formatMinor,
  readConvexError,
  type InvoicePoLineMapping,
  type PoDiscrepancySeverity,
  type PoLineComparisonStatus,
  type PoMatchRunStatus,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Info,
  Link2,
  ListChecks,
  RotateCw,
  Save,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useMyAccess } from "~/components/access-gate";
import { CheckField } from "~/components/check-field";
import { OptionSelect } from "~/components/option-select";
import { FilterSelect, StatGrid, StatTile, TableFrame, TableMessage, Toolbar, formatWhen } from "~/components/page-kit";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Spinner } from "~/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";

const RUN_STATUS_TONES: Record<PoMatchRunStatus, Tone> = {
  draft: "neutral",
  running: "warn",
  ready: "warn",
  approved: "good",
  failed: "bad",
};

const SEVERITY_TONES: Record<PoDiscrepancySeverity, Tone> = {
  high: "bad",
  medium: "warn",
  info: "neutral",
};

const LINE_STATUS_META: Record<PoLineComparisonStatus, { label: string; tone: Tone }> = {
  matched: { label: "Matched", tone: "good" },
  partial_invoice: { label: "Partial invoice", tone: "warn" },
  over_billed: { label: "Over-billed", tone: "bad" },
  price_mismatch: { label: "Price differs", tone: "bad" },
  unbilled: { label: "Unbilled", tone: "muted" },
  ahead_of_receipt: { label: "Billed ahead of receipt", tone: "warn" },
};

function signedMoney(minor: number, currency: string) {
  const prefix = minor > 0 ? "+" : minor < 0 ? "-" : "";
  return `${prefix}${formatMinor(Math.abs(minor), currency)}`;
}

export function InvoicePoMatcher({
  invoiceId,
  linked,
}: {
  invoiceId: Id<"invoices">;
  linked: boolean;
}) {
  const access = useMyAccess();
  const status = useQuery(api.invoicePoMatching.status, { invoiceId });
  const startMatch = useMutation(api.invoicePoMatching.start);
  const retryAi = useMutation(api.invoicePoMatching.retryAi);
  const updateReview = useMutation(api.invoicePoMatching.updateReview);
  const applyAiSuggestions = useMutation(api.invoicePoMatching.applyAiSuggestions);
  const approveLink = useMutation(api.invoicePoMatching.approveLink);

  const [selectedRunId, setSelectedRunId] = useState<Id<"invoicePoMatchRuns"> | null>(null);
  const [startingMode, setStartingMode] = useState<null | "ai" | "manual">(null);
  const [retrying, setRetrying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applyingAi, setApplyingAi] = useState(false);
  const [approving, setApproving] = useState(false);

  const [draftOrderId, setDraftOrderId] = useState<string>("");
  const [draftMappings, setDraftMappings] = useState<InvoicePoLineMapping[]>([]);
  const [draftNotes, setDraftNotes] = useState("");
  const [dirty, setDirty] = useState(false);
  const [ackDiscrepancies, setAckDiscrepancies] = useState(false);

  const effectiveRunId = selectedRunId ?? status?.latestRun?.id ?? null;
  const run = useQuery(api.invoicePoMatching.get, effectiveRunId ? { runId: effectiveRunId } : "skip");

  const loadedKey = run ? `${run.id}:${run.updatedAt}:${run.selectedOrderId ?? ""}` : "";
  useEffect(() => {
    if (!run || dirty) return;
    setDraftOrderId(run.selectedOrderId ?? "");
    setDraftMappings(run.mappings);
    setDraftNotes(run.manualNotes);
    setAckDiscrepancies(false);
  }, [loadedKey, run, dirty]);

  const snapshot = run?.snapshot ?? null;
  const selectedOrder = useMemo(
    () => snapshot?.candidateOrders.find((c) => c.orderId === draftOrderId) ?? null,
    [snapshot, draftOrderId],
  );

  // Live deterministic recalculation as the user changes PO or line mappings before saving!
  const liveComparison = useMemo(() => {
    if (!snapshot || !draftOrderId) return null;
    return evaluatePoMatchDeterministic(snapshot, draftOrderId, draftMappings);
  }, [snapshot, draftOrderId, draftMappings]);

  const otherChargeLines = useMemo(
    () => (snapshot?.invoiceLines ?? []).filter((l) => l.kind === "other"),
    [snapshot],
  );
  const itemLines = useMemo(
    () => (snapshot?.invoiceLines ?? []).filter((l) => l.kind !== "other"),
    [snapshot],
  );

  if (status === undefined) return null;

  async function handleStart(generateWithAi: boolean) {
    setStartingMode(generateWithAi ? "ai" : "manual");
    try {
      const { runId } = await startMatch({ invoiceId, generateWithAi });
      setSelectedRunId(runId);
      setDirty(false);
      setAckDiscrepancies(false);
      toast.success(generateWithAi ? "Matching invoice lines to purchase orders with AI…" : "Manual PO reconciliation started.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not start purchase order matching."));
    } finally {
      setStartingMode(null);
    }
  }

  async function handleRetry() {
    if (!run) return;
    setRetrying(true);
    try {
      await retryAi({ runId: run.id });
      toast.success("Retrying AI PO match… Your manual mappings and notes are preserved.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not retry AI PO matching."));
    } finally {
      setRetrying(false);
    }
  }

  async function handleSaveEdits() {
    if (!run) return;
    setSaving(true);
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
      toast.success("PO match edits saved.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not save PO match edits."));
    } finally {
      setSaving(false);
    }
  }

  async function handleApplyAi() {
    if (!run) return;
    setApplyingAi(true);
    try {
      await applyAiSuggestions({ runId: run.id });
      setDirty(false);
      toast.success("Applied AI PO and line suggestions.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not apply AI suggestions."));
    } finally {
      setApplyingAi(false);
    }
  }

  async function handleApproveLink() {
    if (!run) return;
    if (dirty) {
      toast.error("Save your PO and line mapping edits before approving the link.");
      return;
    }
    setApproving(true);
    try {
      const result = await approveLink({
        runId: run.id,
        acknowledgeDiscrepancies: liveComparison?.cleanMatch ? false : ackDiscrepancies,
      });
      toast.success(`Approved and linked invoice to ${result.orderNumber}. Receive deliveries separately on the PO.`);
    } catch (error) {
      toast.error(readConvexError(error, "Could not approve and link this invoice."));
    } finally {
      setApproving(false);
    }
  }

  function handleSelectOrder(nextOrderId: string) {
    setDraftOrderId(nextOrderId);
    setAckDiscrepancies(false);
    if (snapshot && nextOrderId) {
      const order = snapshot.candidateOrders.find((c) => c.orderId === nextOrderId);
      setDraftMappings(order ? buildDeterministicPoMappings(snapshot.invoiceLines, order) : []);
    } else {
      setDraftMappings([]);
    }
    setDirty(true);
  }

  function handleRemapLine(invoiceLineIndex: number, rawPoValue: string) {
    const poLineIndex = rawPoValue === "" ? null : Number(rawPoValue);
    setDraftMappings((prev) => {
      const exists = prev.some((m) => m.invoiceLineIndex === invoiceLineIndex);
      const updated: InvoicePoLineMapping = {
        invoiceLineIndex,
        poLineIndex: Number.isInteger(poLineIndex) ? poLineIndex : null,
        confidence: "manual",
        reason: poLineIndex === null ? "Marked unmatched manually" : "Mapped manually",
        manualOverride: true,
      };
      return exists ? prev.map((m) => (m.invoiceLineIndex === invoiceLineIndex ? updated : m)) : [...prev, updated];
    });
    setDirty(true);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Line-item reconciliation & discrepancy check</CardTitle>
        <CardDescription>
          Compare extracted invoice lines against purchase orders for quantities, unit prices, taxes, currencies, split
          invoices, partial deliveries, and possible duplicate billing. Linking requires approval and stays separate from
          receiving deliveries or payment.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Toolbar>
          <Button
            type="button"
            disabled={startingMode !== null || !status.enabled}
            title={status.enabled ? undefined : (status.disabledReason ?? undefined)}
            onClick={() => void handleStart(true)}
          >
            {startingMode === "ai" ? <Spinner /> : <Sparkles />}
            Match lines with AI
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={startingMode !== null}
            onClick={() => void handleStart(false)}
          >
            {startingMode === "manual" ? <Spinner /> : <ListChecks />}
            Match manually
          </Button>
          {status.recentRuns.length > 1 ? (
            <FilterSelect
              id="po-match-history"
              ariaLabel="Recent reconciliation runs"
              value={effectiveRunId ?? ""}
              onValueChange={(value) => {
                setSelectedRunId(value as Id<"invoicePoMatchRuns">);
                setDirty(false);
              }}
              options={status.recentRuns.map((item) => ({
                value: item.id,
                label: `${item.selectedOrderNumber ?? "Unselected"} · ${PO_MATCH_STATUS_LABELS[item.status]}`,
              }))}
            />
          ) : null}
        </Toolbar>

        {!status.hasExtraction ? (
          <Alert>
            <Info className="size-4" />
            <AlertTitle>No extracted invoice lines yet</AlertTitle>
            <AlertDescription>
              Run the invoice reader below first to match individual line items, or use <strong>Match manually</strong>{" "}
              to compare header totals and check for duplicate billing.
            </AlertDescription>
          </Alert>
        ) : null}

        {!status.enabled ? (
          <Alert>
            <Info className="size-4" />
            <AlertTitle>AI PO matching is turned off</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-2">
              <span>
                {status.disabledReason ?? "Invoice-to-PO AI matching is off."} Manual deterministic matching works at any
                time.
              </span>
              {access?.permissions.includes("admin.access") ? (
                <Link to="/admin/ai" className="font-medium underline">
                  Configure AI settings
                </Link>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        {run && snapshot ? (
          <div className="flex flex-col gap-4 border-t pt-4">
            {/* Run header */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <ToneBadge tone={RUN_STATUS_TONES[run.status]}>{PO_MATCH_STATUS_LABELS[run.status]}</ToneBadge>
                {liveComparison?.isSplitInvoice ? <ToneBadge tone="warn">Split invoice</ToneBadge> : null}
                {liveComparison?.overlappingCandidateIds.length ? (
                  <ToneBadge tone="warn">Overlapping vendor reference</ToneBadge>
                ) : null}
                {snapshot.duplicateSignals.length > 0 ? (
                  <ToneBadge tone="bad">Possible duplicate billing</ToneBadge>
                ) : null}
              </div>
              <span className="text-xs text-muted-foreground">
                {run.readBy ? `AI: ${run.readBy}` : "Deterministic"}
                {run.approvedAt ? ` · Approved ${formatWhen(run.approvedAt)}` : ""}
              </span>
            </div>

            {run.status === "running" ? (
              <Alert>
                <Spinner />
                <AlertTitle>Matching invoice lines to candidate purchase orders…</AlertTitle>
                <AlertDescription>
                  Deterministic calculations are already active below; any manual overrides you save will not be
                  overwritten.
                </AlertDescription>
              </Alert>
            ) : null}

            {run.status === "failed" ? (
              <Alert variant="destructive">
                <AlertTriangle className="size-4" />
                <AlertTitle>AI matching failed — manual work preserved</AlertTitle>
                <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                  <span>
                    {run.error ?? "The AI provider could not complete matching."} Your PO selection, line mappings, and
                    notes stay intact below and can still be approved manually.
                  </span>
                  {status.enabled ? (
                    <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={() => void handleRetry()}>
                      {retrying ? <Spinner /> : <RotateCw />}
                      Retry AI match
                    </Button>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            {run.aiResult && run.editedByUser ? (
              <Alert>
                <Info className="size-4" />
                <AlertTitle>Manual overrides preserved</AlertTitle>
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span>{run.aiResult.summary}</span>
                  <Button type="button" size="sm" variant="outline" disabled={applyingAi} onClick={() => void handleApplyAi()}>
                    {applyingAi ? <Spinner /> : <Sparkles />}
                    Apply AI suggestions
                  </Button>
                </AlertDescription>
              </Alert>
            ) : run.aiResult ? (
              <div className="rounded-lg border bg-muted/30 p-3 text-sm">
                <p className="font-medium">AI match summary</p>
                <p className="mt-1 text-muted-foreground">{run.aiResult.summary}</p>
                {run.aiResult.reviewNotes.length > 0 ? (
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                    {run.aiResult.reviewNotes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {/* Candidate PO selector */}
            <Field>
              <FieldLabel htmlFor="po-match-order">Candidate purchase order</FieldLabel>
              <OptionSelect
                id="po-match-order"
                ariaLabel="Candidate purchase order"
                value={draftOrderId}
                placeholder={snapshot.candidateOrders.length ? "Select a purchase order…" : "No eligible purchase orders"}
                onValueChange={handleSelectOrder}
                options={snapshot.candidateOrders.map((c) => {
                  const aiRank = run.aiResult?.candidateRankings.find((r) => r.orderId === c.orderId);
                  const splitTag =
                    c.linkedInvoices.length > 0
                      ? ` · ${c.linkedInvoices.length} prior ${c.linkedInvoices.length === 1 ? "invoice" : "invoices"}`
                      : "";
                  const aiTag = aiRank ? ` · AI ${aiRank.confidence}` : "";
                  return {
                    value: c.orderId,
                    label: `${c.number} · ${c.vendor} · ${formatMinor(c.totalMinor, c.currency)}${splitTag}${aiTag}`,
                  };
                })}
              />
              {selectedOrder ? (
                <FieldDescription className="flex flex-wrap items-center gap-3">
                  <span>
                    Cost center: {selectedOrder.costCenter} · Expected: {selectedOrder.expectedDay} · Status:{" "}
                    {selectedOrder.status}
                  </span>
                  <Link
                    to="/purchase-orders"
                    search={{ order: selectedOrder.orderId }}
                    className="inline-flex items-center gap-1 underline"
                  >
                    Open PO
                    <ExternalLink className="size-3" />
                  </Link>
                </FieldDescription>
              ) : null}
            </Field>

            {/* Deterministic financial summary */}
            {liveComparison ? (
              <div className="flex flex-col gap-4">
                <StatGrid>
                  <StatTile
                    label={`PO ${liveComparison.orderNumber} subtotal`}
                    value={formatMinor(liveComparison.poSubtotalMinor, liveComparison.poCurrency)}
                    hint={
                      liveComparison.priorLinkedInvoiceCount > 0
                        ? `Prior split invoices: ${formatMinor(liveComparison.priorLinkedMerchandiseMinor, liveComparison.poCurrency)}`
                        : `${liveComparison.lineComparisons.length} PO lines`
                    }
                  />
                  <StatTile
                    label="Invoice merchandise"
                    value={
                      liveComparison.invoiceCurrency
                        ? formatMinor(liveComparison.amounts.merchandiseMinor, liveComparison.invoiceCurrency)
                        : "Missing currency"
                    }
                    hint={
                      liveComparison.invoiceCurrency && liveComparison.amounts.taxMinor > 0
                        ? `Tax: ${formatMinor(liveComparison.amounts.taxMinor, liveComparison.invoiceCurrency)}${liveComparison.amounts.shippingOrFeesMinor > 0 ? ` · Ship/fees: ${formatMinor(liveComparison.amounts.shippingOrFeesMinor, liveComparison.invoiceCurrency)}` : ""}`
                        : "Pre-tax items"
                    }
                  />
                  <StatTile
                    label="Invoice stated total"
                    value={
                      liveComparison.amounts.statedTotalMinor !== null && liveComparison.invoiceCurrency
                        ? formatMinor(liveComparison.amounts.statedTotalMinor, liveComparison.invoiceCurrency)
                        : "Not recorded"
                    }
                    tone={!liveComparison.currencyMatch ? "warn" : undefined}
                    hint={
                      liveComparison.currencyMatch
                        ? `Currency matches (${liveComparison.poCurrency})`
                        : `Currency: ${liveComparison.invoiceCurrency ?? "Unknown"} vs PO ${liveComparison.poCurrency}`
                    }
                  />
                  <StatTile
                    label={liveComparison.priorLinkedInvoiceCount > 0 ? "Cumulative variance" : "Merchandise variance"}
                    value={
                      !liveComparison.currencyMatch
                        ? "Not converted"
                        : liveComparison.priorLinkedInvoiceCount > 0 && liveComparison.cumulativeVarianceMinor !== null
                          ? signedMoney(liveComparison.cumulativeVarianceMinor, liveComparison.poCurrency)
                          : liveComparison.merchandiseVarianceMinor !== null
                            ? signedMoney(liveComparison.merchandiseVarianceMinor, liveComparison.poCurrency)
                            : "—"
                    }
                    tone={liveComparison.cleanMatch ? "good" : liveComparison.highSeverityCount > 0 ? "bad" : "warn"}
                    hint={
                      liveComparison.cleanMatch
                        ? "No discrepancies found"
                        : `${liveComparison.highSeverityCount} high · ${liveComparison.mediumSeverityCount} medium · ${liveComparison.infoCount} info`
                    }
                  />
                </StatGrid>

                {/* Discrepancy flags */}
                {liveComparison.discrepancies.length > 0 ? (
                  <div className="flex flex-col gap-2">
                    <h4 className="text-sm font-medium">
                      Flagged discrepancies ({liveComparison.discrepancies.length})
                    </h4>
                    <div className="flex flex-col gap-2">
                      {liveComparison.discrepancies.map((d) => (
                        <div key={d.id} className="flex flex-col gap-1 rounded-lg border p-3 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <ToneBadge tone={SEVERITY_TONES[d.severity]}>{d.severity.toUpperCase()}</ToneBadge>
                            <ToneBadge tone="neutral">{PO_DISCREPANCY_LABELS[d.kind]}</ToneBadge>
                            <span className="font-medium">{d.title}</span>
                          </div>
                          <p className="text-xs text-muted-foreground">{d.detail}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <Alert>
                    <CheckCircle2 className="size-4" />
                    <AlertTitle>All checked quantities, prices, currencies, and totals match</AlertTitle>
                    <AlertDescription>
                      Review the line mapping below and approve linking when ready.
                    </AlertDescription>
                  </Alert>
                )}

                {/* Possible duplicate sibling invoice links */}
                {snapshot.duplicateSignals.length > 0 ? (
                  <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
                    <p className="font-medium text-destructive">Possible duplicate invoices in this company</p>
                    <ul className="mt-1 space-y-1 text-xs">
                      {snapshot.duplicateSignals.map((sig) => (
                        <li key={sig.invoiceId} className="flex flex-wrap items-center gap-2">
                          <Link
                            to="/invoices/$invoiceId"
                            params={{ invoiceId: sig.invoiceId as Id<"invoices"> }}
                            className="font-medium underline"
                          >
                            {sig.invoiceNumber ?? sig.invoiceId}
                          </Link>
                          <span className="text-muted-foreground">
                            {sig.reason}
                            {sig.amountMinor !== null && sig.currency
                              ? ` · ${formatMinor(sig.amountMinor, sig.currency)}`
                              : ""}
                            {sig.linkedOrderNumber ? ` · Linked to ${sig.linkedOrderNumber}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {/* Interactive invoice line -> PO line mapping table */}
                {itemLines.length > 0 && selectedOrder ? (
                  <div className="flex flex-col gap-2">
                    <h4 className="text-sm font-medium">Invoice line mapping</h4>
                    <TableFrame className="overflow-x-auto">
                      <Table stack={false}>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Invoice line</TableHead>
                            <TableHead className="text-right">Qty</TableHead>
                            <TableHead className="text-right">Unit price</TableHead>
                            <TableHead>Matched PO line</TableHead>
                            <TableHead>Match</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {itemLines.map((line) => {
                            const mapping = draftMappings.find((m) => m.invoiceLineIndex === line.index);
                            const currentVal =
                              mapping?.poLineIndex === null || mapping?.poLineIndex === undefined
                                ? ""
                                : String(mapping.poLineIndex);
                            return (
                              <TableRow key={line.index}>
                                <TableCell>
                                  <div className="font-medium">{line.description}</div>
                                  <div className="text-xs text-muted-foreground">
                                    {[line.partNumber, line.manufacturer, line.model].filter(Boolean).join(" · ") || line.kind}
                                  </div>
                                </TableCell>
                                <TableCell className="text-right tabular-nums">{line.quantity}</TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {line.unitPriceMinor !== null && snapshot.currency
                                    ? formatMinor(line.unitPriceMinor, snapshot.currency)
                                    : "—"}
                                </TableCell>
                                <TableCell className="min-w-52">
                                  <OptionSelect
                                    ariaLabel={`Match ${line.description} to PO line`}
                                    value={currentVal}
                                    onValueChange={(value) => handleRemapLine(line.index, value)}
                                    options={[
                                      { value: "", label: "Unmatched (not on PO)" },
                                      ...selectedOrder.lines.map((pl) => ({
                                        value: String(pl.index),
                                        label: `${pl.sku ? `${pl.sku} · ` : ""}${pl.name} (${pl.quantity} × ${formatMinor(pl.unitCostMinor, selectedOrder.currency)})`,
                                      })),
                                    ]}
                                  />
                                </TableCell>
                                <TableCell>
                                  <ToneBadge tone={currentVal === "" ? "warn" : mapping?.manualOverride ? "info" : "good"}>
                                    {currentVal === "" ? "Unmatched" : mapping?.confidence ?? "manual"}
                                  </ToneBadge>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </TableFrame>
                    {otherChargeLines.length > 0 ? (
                      <p className="text-xs text-muted-foreground">
                        Non-item charges on invoice:{" "}
                        {otherChargeLines
                          .map(
                            (l) =>
                              `${l.description} (${l.otherChargeKind ?? "other"}${l.lineTotalMinor !== null && snapshot.currency ? `: ${formatMinor(l.lineTotalMinor, snapshot.currency)}` : ""})`,
                          )
                          .join(" · ")}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {/* PO line-by-line deterministic comparison */}
                <div className="flex flex-col gap-2">
                  <h4 className="text-sm font-medium">Purchase order line reconciliation</h4>
                  <TableFrame className="overflow-x-auto">
                    <Table stack={false}>
                      <TableHeader>
                        <TableRow>
                          <TableHead>PO line</TableHead>
                          <TableHead className="text-right">Ordered</TableHead>
                          <TableHead className="text-right">Received</TableHead>
                          {liveComparison.priorLinkedInvoiceCount > 0 ? (
                            <TableHead className="text-right">Prior billed</TableHead>
                          ) : null}
                          <TableHead className="text-right">This invoice</TableHead>
                          <TableHead className="text-right">PO unit</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {liveComparison.lineComparisons.length === 0 ? (
                          <TableMessage colSpan={7}>No lines on this purchase order.</TableMessage>
                        ) : (
                          liveComparison.lineComparisons.map((lc) => {
                            const meta = LINE_STATUS_META[lc.status];
                            return (
                              <TableRow key={lc.poLineIndex}>
                                <TableCell>
                                  <div className="font-medium">
                                    {lc.sku ? `${lc.sku} · ` : ""}
                                    {lc.name}
                                  </div>
                                </TableCell>
                                <TableCell className="text-right tabular-nums">{lc.orderedQty}</TableCell>
                                <TableCell className="text-right tabular-nums">{lc.receivedQty}</TableCell>
                                {liveComparison.priorLinkedInvoiceCount > 0 ? (
                                  <TableCell className="text-right tabular-nums">{lc.priorBilledQty}</TableCell>
                                ) : null}
                                <TableCell className="text-right tabular-nums">{lc.thisInvoiceQty}</TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {formatMinor(lc.poUnitCostMinor, liveComparison.poCurrency)}
                                </TableCell>
                                <TableCell>
                                  <ToneBadge tone={meta.tone}>{meta.label}</ToneBadge>
                                </TableCell>
                              </TableRow>
                            );
                          })
                        )}
                      </TableBody>
                    </Table>
                  </TableFrame>
                </div>
              </div>
            ) : null}

            {/* Reviewer notes & approval actions */}
            <Field>
              <FieldLabel htmlFor="po-match-notes">Reviewer notes</FieldLabel>
              <Textarea
                id="po-match-notes"
                rows={2}
                maxLength={PO_MATCH_NOTES_MAX}
                value={draftNotes}
                placeholder="Note approved price variance, split-shipment reference, or AP handoff context…"
                onChange={(e) => {
                  setDraftNotes(e.target.value);
                  setDirty(true);
                }}
              />
              <FieldDescription>
                Saved independently of AI runs—preserved even if an AI provider fails or is retried.
              </FieldDescription>
            </Field>

            {liveComparison && !liveComparison.cleanMatch && !linked ? (
              <CheckField
                id="po-match-ack"
                label="I have reviewed the flagged discrepancies above and approve linking this invoice to the purchase order."
                checked={ackDiscrepancies}
                onCheckedChange={setAckDiscrepancies}
              />
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" disabled={saving || !dirty} onClick={() => void handleSaveEdits()}>
                  {saving ? <Spinner /> : <Save />}
                  Save edits
                </Button>
                {status.enabled && run.status !== "running" ? (
                  <Button type="button" variant="ghost" disabled={retrying} onClick={() => void handleRetry()}>
                    {retrying ? <Spinner /> : <RotateCw />}
                    {run.aiResult ? "Re-run AI match" : "Run AI match"}
                  </Button>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!linked ? (
                  <Button
                    type="button"
                    disabled={
                      approving ||
                      run.status === "running" ||
                      !draftOrderId ||
                      dirty ||
                      Boolean(liveComparison && !liveComparison.cleanMatch && !ackDiscrepancies)
                    }
                    onClick={() => void handleApproveLink()}
                  >
                    {approving ? <Spinner /> : <Link2 />}
                    Approve & link to PO
                  </Button>
                ) : selectedOrder ? (
                  <Button variant="outline" asChild>
                    <Link to="/purchase-orders" search={{ order: selectedOrder.orderId }}>
                      Open {selectedOrder.number} to receive delivery
                    </Link>
                  </Button>
                ) : null}
              </div>
            </div>

            <p className="text-xs text-muted-foreground">
              Linking records the invoice-to-PO association only. Receive deliveries into inventory separately on the
              purchase order, and handle vendor payment separately in accounting.
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
