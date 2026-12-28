import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CONTRACT_KINDS,
  CONTRACT_KIND_LABELS,
  LICENSE_BILLING,
  LICENSE_BILLING_LABELS,
  contractDecisionDay,
  emptyContractReviewDraft,
  formatMinor,
  formatSourceCitation,
  isDay,
  mergeExtractionIntoContractDraft,
  minorToEditableCost,
  readConvexError,
  type ContractDraftField,
  type ContractExtraction,
  type ContractKind,
  type ContractReviewDraft,
  type ContractTermField,
  type LicenseBilling,
} from "@itam/shared";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, CheckCircle2, ExternalLink, FileText, RotateCw, Sparkles, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { OptionSelect } from "~/components/option-select";
import { Page, PageHeader, Section, formatDate } from "~/components/page-kit";
import { formatDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import {
  CONTRACT_PDF_ACCEPT,
  buildContractSavePayload,
  contractDraftFromExisting,
  contractPdfError,
  contractReaderLabel,
  postContractPdf,
} from "~/lib/contract-read";

type ContractPdfReviewProps = {
  initialContractId?: Id<"contracts">;
  initialExtractionId?: Id<"contractExtractions">;
};

export function ContractPdfReview({ initialContractId, initialExtractionId }: ContractPdfReviewProps) {
  const navigate = useNavigate();
  const status = useQuery(api.contractImport.status, initialContractId ? { contractId: initialContractId } : {});
  const listed = useQuery(api.contracts.list, {});
  const initialContractData = useQuery(
    api.contracts.get,
    initialContractId ? { contractId: initialContractId } : "skip",
  );
  const recent = useQuery(api.contractImport.listRecent, initialContractId ? { contractId: initialContractId } : {});

  const [extractionId, setExtractionId] = useState<Id<"contractExtractions"> | null>(initialExtractionId ?? null);
  const [targetContractId, setTargetContractId] = useState<Id<"contracts"> | null>(initialContractId ?? null);
  const targetContractData = useQuery(
    api.contracts.get,
    targetContractId ? { contractId: targetContractId } : "skip",
  );
  const extractionData = useQuery(api.contractImport.get, extractionId ? { extractionId } : "skip");

  const generateUploadUrl = useMutation(api.contractImport.generateUploadUrl);
  const startRead = useMutation(api.contractImport.start);
  const retryRead = useMutation(api.contractImport.retry);
  const createContract = useMutation(api.contracts.create);
  const updateContract = useMutation(api.contracts.update);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [saving, setSaving] = useState(false);

  const [draft, setDraft] = useState<ContractReviewDraft>(() => emptyContractReviewDraft());
  const [touched, setTouched] = useState<Set<ContractDraftField>>(() => new Set());
  const seededContractRef = useRef<string | null>(null);
  const appliedExtractionStampRef = useRef<string | null>(null);

  // Sync URL extractionId when navigating directly to a read.
  useEffect(() => {
    if (initialExtractionId && initialExtractionId !== extractionId) {
      setExtractionId(initialExtractionId);
    }
  }, [initialExtractionId, extractionId]);

  // Seed untouched fields when targeting an existing contract (without wiping manual edits).
  useEffect(() => {
    if (!targetContractId || !targetContractData?.contract) return;
    if (seededContractRef.current === targetContractId) return;
    seededContractRef.current = targetContractId;
    const base = contractDraftFromExisting(targetContractData.contract);
    setDraft((current) => {
      const next = { ...current };
      for (const key of Object.keys(base) as ContractDraftField[]) {
        if (!touched.has(key) && !current[key]) {
          next[key] = base[key] as never;
        }
      }
      return next;
    });
  }, [targetContractId, targetContractData, touched]);

  // Merge clear AI-extracted terms once per ready read revision, preserving every field the user already edited.
  const extraction = extractionData?.extraction ?? null;
  useEffect(() => {
    if (!extraction || extraction.status !== "ready" || !extraction.result) return;
    const stamp = `${extraction.id}:${extraction.updatedAt}`;
    if (appliedExtractionStampRef.current === stamp) return;
    appliedExtractionStampRef.current = stamp;
    setDraft((current) => mergeExtractionIntoContractDraft(current, touched, extraction.result!));
  }, [extraction, touched]);

  function editField<K extends ContractDraftField>(key: K, value: ContractReviewDraft[K]) {
    setTouched((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function applySuggested<K extends ContractDraftField>(key: K, value: ContractReviewDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function handleFile(file: File | null | undefined) {
    if (!file) return;
    const problem = contractPdfError(file);
    if (problem) {
      setUploadError(problem);
      toast.error(problem);
      return;
    }
    setUploadError(null);
    setUploading(true);
    try {
      const { uploadUrl } = await generateUploadUrl({});
      const storageId = await postContractPdf(file, uploadUrl);
      const started = await startRead({
        storageId,
        fileName: file.name,
        contentType: "application/pdf",
        ...(targetContractId ? { contractId: targetContractId } : {}),
      });
      setExtractionId(started.extractionId);
      void navigate({
        to: "/contracts/read",
        replace: true,
        search: {
          ...(targetContractId ? { contractId: targetContractId } : {}),
          extractionId: started.extractionId,
        },
      });
    } catch (caught) {
      const message = readConvexError(caught, caught instanceof Error ? caught.message : "Could not upload the contract PDF.");
      setUploadError(message);
      toast.error(message);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleRetry() {
    if (!extraction) return;
    setRetrying(true);
    try {
      await retryRead({ extractionId: extraction.id });
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not restart the read."));
    } finally {
      setRetrying(false);
    }
  }

  async function handleSave() {
    const validated = buildContractSavePayload(draft);
    if (!validated.ok) {
      toast.error(validated.error);
      return;
    }
    setSaving(true);
    try {
      const attachExtraction =
        extraction && (extraction.status !== "applied" || extraction.appliedContractId === targetContractId)
          ? extraction.id
          : undefined;
      if (targetContractId) {
        await updateContract({
          contractId: targetContractId,
          ...validated.payload,
          ...(attachExtraction ? { extractionId: attachExtraction } : {}),
        });
        toast.success("Contract updated.");
        void navigate({ to: "/contracts/$contractId", params: { contractId: targetContractId } });
      } else {
        const created = await createContract({
          ...validated.payload,
          ...(attachExtraction ? { extractionId: attachExtraction } : {}),
        });
        toast.success("Contract saved.");
        void navigate({ to: "/contracts/$contractId", params: { contractId: created.contractId } });
      }
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not save the contract."));
      setSaving(false);
    }
  }

  const result: ContractExtraction | null = extraction?.result ?? null;
  const activeContracts = useMemo(
    () => (listed?.contracts ?? []).filter((row) => !row.isArchived),
    [listed],
  );
  const decisionPreview = useMemo(() => {
    const end = draft.endDay.trim();
    if (!end || !isDay(end)) return null;
    const rawNotice = draft.noticeDays.trim();
    const notice = rawNotice && /^\d+$/.test(rawNotice) ? Number(rawNotice) : 0;
    return contractDecisionDay(end, notice);
  }, [draft.endDay, draft.noticeDays]);

  const conflictFlags = (result?.flags ?? []).filter((flag) => flag.severity === "conflict");
  const warningFlags = (result?.flags ?? []).filter((flag) => flag.severity === "warning");
  const recentUnapplied = (recent?.extractions ?? []).filter((row) => row.status !== "applied" && row.id !== extraction?.id);

  if (status === undefined) {
    return (
      <Page narrow>
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          Loading contract reader…
        </p>
      </Page>
    );
  }

  const breadcrumbs = initialContractId && initialContractData?.contract
    ? [
        <Link key="contracts" to="/contracts" className="hover:text-foreground hover:underline">
          Contracts
        </Link>,
        <Link
          key="contract"
          to="/contracts/$contractId"
          params={{ contractId: initialContractId }}
          className="hover:text-foreground hover:underline"
        >
          {initialContractData.contract.name}
        </Link>,
        "Read PDF",
      ]
    : [
        <Link key="contracts" to="/contracts" className="hover:text-foreground hover:underline">
          Contracts
        </Link>,
        "Read contract PDF",
      ];

  return (
    <Page>
      <PageHeader
        breadcrumbs={breadcrumbs}
        title="Read contract PDF"
        description={
          status.readBy
            ? `Upload a contract PDF to extract renewal terms with ${contractReaderLabel(status.readBy)}. Review citations and flagged fields before saving.`
            : "Upload a contract PDF and review terms before saving to Contracts."
        }
        actions={
          <Button type="button" variant="outline" asChild>
            <Link
              to={initialContractId ? "/contracts/$contractId" : "/contracts"}
              params={initialContractId ? { contractId: initialContractId } : undefined}
            >
              Back
            </Link>
          </Button>
        }
      />

      {!status.enabled ? (
        <Alert>
          <AlertTitle>AI contract reading is unavailable</AlertTitle>
          <AlertDescription>
            {status.disabledReason ?? "An admin can turn on contract reading in Administration → AI."}
            {" "}You can still enter contract terms manually below and save.
          </AlertDescription>
        </Alert>
      ) : null}

      <Section
        title="Contract PDF"
        description="PDF up to 20 MB. Sent only to your company's configured AI provider after verifying your company, role, and location access."
        actions={
          status.enabled ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept={CONTRACT_PDF_ACCEPT}
                className="sr-only"
                onChange={(event) => void handleFile(event.target.files?.[0])}
              />
              <Button
                type="button"
                variant={extraction ? "outline" : "default"}
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? <Spinner /> : <Upload />}
                {extraction ? "Upload different PDF" : "Choose PDF"}
              </Button>
              {extraction && extraction.status !== "reading" && extraction.status !== "applied" ? (
                <Button type="button" variant="outline" disabled={retrying} onClick={() => void handleRetry()}>
                  {retrying ? <Spinner /> : <RotateCw />}
                  {extraction.status === "failed" ? "Try again" : "Read again"}
                </Button>
              ) : null}
            </>
          ) : null
        }
      >
        {uploadError ? (
          <Alert variant="destructive" className="mb-3">
            <AlertTitle>Upload failed</AlertTitle>
            <AlertDescription>{uploadError}</AlertDescription>
          </Alert>
        ) : null}

        {extraction ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm">
            <div className="flex min-w-0 items-center gap-2.5">
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="truncate font-medium">{extraction.fileName}</div>
                <div className="text-xs text-muted-foreground">
                  Uploaded {formatDate(extraction.createdAt)}
                  {extraction.readBy ? ` · ${contractReaderLabel(extraction.readBy)}` : ""}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {extraction.status === "reading" ? <ToneBadge tone="muted">Reading…</ToneBadge> : null}
              {extraction.status === "ready" ? <ToneBadge tone="good">Ready for review</ToneBadge> : null}
              {extraction.status === "failed" ? <ToneBadge tone="bad">Read failed</ToneBadge> : null}
              {extraction.status === "applied" ? <ToneBadge tone="good">Saved</ToneBadge> : null}
              {extraction.fileUrl ? (
                <Button type="button" variant="outline" size="sm" asChild>
                  <a href={extraction.fileUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink />
                    Open PDF
                  </a>
                </Button>
              ) : null}
            </div>
          </div>
        ) : status.enabled ? (
          <div
            className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-6 py-8 text-center text-sm text-muted-foreground"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              void handleFile(event.dataTransfer.files?.[0]);
            }}
          >
            <Sparkles className="size-5 text-muted-foreground" />
            <p className="font-medium text-foreground">Drop a contract PDF here, or click Choose PDF</p>
            <p className="text-xs">
              Digital and scanned PDFs are supported. Missing, ambiguous, or conflicting terms stay blank and flagged for review.
            </p>
          </div>
        ) : null}

        {!extraction && recentUnapplied.length > 0 ? (
          <div className="mt-3 space-y-2">
            <p className="text-xs font-medium text-muted-foreground">Recent reads waiting for review</p>
            <div className="divide-y rounded-lg border">
              {recentUnapplied.slice(0, 5).map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted/50"
                  onClick={() => {
                    setExtractionId(row.id);
                    if (row.contractId && !initialContractId) setTargetContractId(row.contractId);
                  }}
                >
                  <span className="truncate font-medium">{row.fileName}</span>
                  <ToneBadge tone={row.status === "failed" ? "bad" : row.status === "ready" ? "good" : "muted"}>
                    {row.status === "failed" ? "Failed" : row.status === "ready" ? "Ready" : "Reading…"}
                  </ToneBadge>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </Section>

      {extraction?.status === "reading" ? (
        <Alert>
          <Spinner className="size-4" />
          <AlertTitle>Reading contract terms</AlertTitle>
          <AlertDescription>
            Extracting vendor, coverage, term dates, cost, auto-renewal, and notice period
            {extraction.readBy ? ` with ${contractReaderLabel(extraction.readBy)}` : ""}. You can already type details
            below — any field you edit manually will be kept.
          </AlertDescription>
        </Alert>
      ) : null}

      {extraction?.status === "failed" ? (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertTitle>AI reading failed — your manual edits are safe</AlertTitle>
          <AlertDescription>
            <p>{extraction.error ?? "The provider could not read this PDF."}</p>
            <p className="mt-1">
              Click <strong>Try again</strong> above, or finish filling in the contract form below and save manually.
              Your uploaded PDF will still be attached to the saved contract.
            </p>
          </AlertDescription>
        </Alert>
      ) : null}

      {result ? (
        <div className="flex flex-col gap-3">
          {result.isScanned ? (
            <Alert>
              <AlertTriangle className="size-4" />
              <AlertTitle>Scanned PDF detected</AlertTitle>
              <AlertDescription>
                Double-check dates, recurring cost, currency, and cancellation notice days against the original PDF before saving.
              </AlertDescription>
            </Alert>
          ) : null}

          {result.flags.length > 0 ? (
            <Alert variant={conflictFlags.length > 0 ? "destructive" : "default"}>
              <AlertTriangle className="size-4" />
              <AlertTitle>
                {conflictFlags.length > 0
                  ? `${conflictFlags.length} conflicting term${conflictFlags.length === 1 ? "" : "s"} and ${warningFlags.length} item${warningFlags.length === 1 ? "" : "s"} flagged for review`
                  : `${warningFlags.length} item${warningFlags.length === 1 ? "" : "s"} flagged for review`}
              </AlertTitle>
              <AlertDescription>
                <p>Missing, ambiguous, and conflicting terms were left blank so nothing uncertain is saved by accident.</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
                  {result.flags.map((flag, idx) => (
                    <li key={`${flag.field}-${idx}`}>{flag.message}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : (
            <Alert>
              <CheckCircle2 className="size-4" />
              <AlertTitle>All key terms extracted with citations</AlertTitle>
              <AlertDescription>
                Review each proposed term and its source page or clause below before saving.
              </AlertDescription>
            </Alert>
          )}

          {result.documentNotes.length > 0 ? (
            <div className="rounded-lg border px-4 py-3 text-xs text-muted-foreground">
              <div className="font-medium text-foreground">Document notes</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {result.documentNotes.map((note, idx) => (
                  <li key={idx}>{note}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {!targetContractId && (extractionData?.matchedContracts.length ?? 0) > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-4 py-3 text-sm">
              <div>
                <span className="font-medium">Existing contract match:</span>{" "}
                {extractionData!.matchedContracts[0]!.name} ({extractionData!.matchedContracts[0]!.reason})
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setTargetContractId(extractionData!.matchedContracts[0]!.id)}
              >
                Update existing contract instead
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <Section
        title="Review and save contract"
        description="Confirm the proposed terms below. Saving reuses Contracts and your company's weekly Renewals due alert."
      >
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
        >
          {!initialContractId ? (
            <Field>
              <FieldLabel htmlFor="review-target">Save to</FieldLabel>
              <OptionSelect
                id="review-target"
                value={targetContractId ?? ""}
                onValueChange={(value) => {
                  const next = (value || null) as Id<"contracts"> | null;
                  seededContractRef.current = null;
                  setTargetContractId(next);
                }}
                options={[
                  { value: "", label: "Create a new contract record" },
                  ...activeContracts.map((contract) => ({
                    value: contract.id,
                    label: `Update: ${contract.name}${contract.vendor ? ` (${contract.vendor})` : ""}`,
                  })),
                ]}
              />
            </Field>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="review-name">Contract name</FieldLabel>
              <Input
                id="review-name"
                value={draft.name}
                onChange={(event) => editField("name", event.target.value)}
                placeholder="Dell ProSupport Plus"
              />
              <TermEvidence
                term={result?.terms.name}
                currentValue={draft.name}
                suggestedValue={result?.terms.name.value ?? null}
                onApply={(val) => applySuggested("name", val)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="review-vendor">Vendor</FieldLabel>
              <Input
                id="review-vendor"
                value={draft.vendor}
                onChange={(event) => editField("vendor", event.target.value)}
                placeholder="Vendor name"
              />
              <TermEvidence
                term={result?.terms.vendor}
                currentValue={draft.vendor}
                suggestedValue={result?.terms.vendor.value ?? null}
                onApply={(val) => applySuggested("vendor", val)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="review-kind">Type</FieldLabel>
              <OptionSelect
                id="review-kind"
                value={draft.kind}
                onValueChange={(value) => editField("kind", value as ContractKind | "")}
                options={[
                  { value: "", label: "Choose a type" },
                  ...CONTRACT_KINDS.map((kind) => ({ value: kind, label: CONTRACT_KIND_LABELS[kind] })),
                ]}
              />
              <TermEvidence
                term={result?.terms.kind}
                currentValue={draft.kind}
                suggestedValue={result?.terms.kind.value ?? null}
                suggestedLabel={result?.terms.kind.value ? CONTRACT_KIND_LABELS[result.terms.kind.value] : null}
                onApply={(val) => applySuggested("kind", val as ContractKind)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="review-reference">Contract number</FieldLabel>
              <Input
                id="review-reference"
                value={draft.reference}
                onChange={(event) => editField("reference", event.target.value)}
                placeholder="MSA / agreement reference"
              />
              <TermEvidence
                term={result?.terms.reference}
                currentValue={draft.reference}
                suggestedValue={result?.terms.reference.value ?? null}
                onApply={(val) => applySuggested("reference", val)}
              />
            </Field>

            <Field className="sm:col-span-2">
              <FieldLabel htmlFor="review-coverage">Coverage</FieldLabel>
              <Textarea
                id="review-coverage"
                value={draft.coverage}
                onChange={(event) => editField("coverage", event.target.value)}
                placeholder="Covered hardware, sites, or SLA scope"
                rows={2}
              />
              <TermEvidence
                term={result?.terms.coverage}
                currentValue={draft.coverage}
                suggestedValue={result?.terms.coverage.value ?? null}
                onApply={(val) => applySuggested("coverage", val)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="review-start">Start date</FieldLabel>
              <Input
                id="review-start"
                type="date"
                value={draft.startDay}
                onChange={(event) => editField("startDay", event.target.value)}
              />
              <TermEvidence
                term={result?.terms.startDay}
                currentValue={draft.startDay}
                suggestedValue={result?.terms.startDay.value ?? null}
                onApply={(val) => applySuggested("startDay", val)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="review-end">End date</FieldLabel>
              <Input
                id="review-end"
                type="date"
                value={draft.endDay}
                onChange={(event) => editField("endDay", event.target.value)}
              />
              <TermEvidence
                term={result?.terms.endDay}
                currentValue={draft.endDay}
                suggestedValue={result?.terms.endDay.value ?? null}
                onApply={(val) => applySuggested("endDay", val)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="review-cost">Recurring cost</FieldLabel>
              <Input
                id="review-cost"
                inputMode="decimal"
                value={draft.cost}
                onChange={(event) => editField("cost", event.target.value)}
                placeholder="0.00"
              />
              <TermEvidence
                term={result?.terms.costMinor}
                currentValue={draft.cost}
                suggestedValue={
                  result?.terms.costMinor.value !== null && result?.terms.costMinor.value !== undefined
                    ? minorToEditableCost(result.terms.costMinor.value)
                    : null
                }
                suggestedLabel={
                  result?.terms.costMinor.value !== null && result?.terms.costMinor.value !== undefined
                    ? formatMinor(result.terms.costMinor.value, result.terms.currency.value ?? (draft.currency || "USD"))
                    : null
                }
                onApply={(val) => applySuggested("cost", val)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="review-currency">Currency</FieldLabel>
              <Input
                id="review-currency"
                maxLength={3}
                value={draft.currency}
                onChange={(event) => editField("currency", event.target.value.toUpperCase())}
                placeholder="USD"
              />
              <TermEvidence
                term={result?.terms.currency}
                currentValue={draft.currency}
                suggestedValue={result?.terms.currency.value ?? null}
                onApply={(val) => applySuggested("currency", val)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="review-billing">Billed</FieldLabel>
              <OptionSelect
                id="review-billing"
                value={draft.billing}
                onValueChange={(value) => editField("billing", value as LicenseBilling | "")}
                options={[
                  { value: "", label: "Not set" },
                  ...LICENSE_BILLING.map((billing) => ({ value: billing, label: LICENSE_BILLING_LABELS[billing] })),
                ]}
              />
              <TermEvidence
                term={result?.terms.billing}
                currentValue={draft.billing}
                suggestedValue={result?.terms.billing.value ?? null}
                suggestedLabel={result?.terms.billing.value ? LICENSE_BILLING_LABELS[result.terms.billing.value] : null}
                onApply={(val) => applySuggested("billing", val as LicenseBilling)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="review-auto">Renews automatically</FieldLabel>
              <OptionSelect
                id="review-auto"
                value={draft.autoRenews}
                onValueChange={(value) => editField("autoRenews", value as "" | "yes" | "no")}
                options={[
                  { value: "", label: "Needs review (choose Yes or No)" },
                  { value: "yes", label: "Yes — renews automatically" },
                  { value: "no", label: "No — expires unless renewed" },
                ]}
              />
              <TermEvidence
                term={result?.terms.autoRenews}
                currentValue={draft.autoRenews}
                suggestedValue={
                  result?.terms.autoRenews.value === true
                    ? "yes"
                    : result?.terms.autoRenews.value === false
                      ? "no"
                      : null
                }
                suggestedLabel={
                  result?.terms.autoRenews.value === true
                    ? "Yes"
                    : result?.terms.autoRenews.value === false
                      ? "No"
                      : null
                }
                onApply={(val) => applySuggested("autoRenews", val as "yes" | "no")}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="review-notice">Cancellation notice period (days)</FieldLabel>
              <Input
                id="review-notice"
                inputMode="numeric"
                value={draft.noticeDays}
                onChange={(event) => editField("noticeDays", event.target.value)}
                placeholder="e.g. 60"
              />
              <FieldDescription>
                Days before the end date you must cancel or renegotiate. Renewal reminders count down to that decision day.
              </FieldDescription>
              <TermEvidence
                term={result?.terms.noticeDays}
                currentValue={draft.noticeDays}
                suggestedValue={
                  result?.terms.noticeDays.value !== null && result?.terms.noticeDays.value !== undefined
                    ? String(result.terms.noticeDays.value)
                    : null
                }
                suggestedLabel={
                  result?.terms.noticeDays.value !== null && result?.terms.noticeDays.value !== undefined
                    ? `${result.terms.noticeDays.value} days`
                    : null
                }
                onApply={(val) => applySuggested("noticeDays", val)}
              />
            </Field>
          </div>

          <Field>
            <FieldLabel htmlFor="review-notes">Notes</FieldLabel>
            <Textarea
              id="review-notes"
              value={draft.notes}
              onChange={(event) => editField("notes", event.target.value)}
              rows={3}
              placeholder="Any renewal notes, contacts, or exceptions"
            />
          </Field>

          {decisionPreview ? (
            <div className="rounded-lg border bg-muted/30 px-4 py-3 text-sm">
              <span className="font-medium">Renewal decision date:</span> {formatDay(decisionPreview)}. The weekly{" "}
              <strong>Renewals due</strong> alert notifies people who can edit assets within 30 days of this date.
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="outline" asChild>
              <Link
                to={initialContractId ? "/contracts/$contractId" : "/contracts"}
                params={initialContractId ? { contractId: initialContractId } : undefined}
              >
                Cancel
              </Link>
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Spinner /> : null}
              {targetContractId ? "Confirm and update contract" : "Confirm and save contract"}
            </Button>
          </div>
        </form>
      </Section>
    </Page>
  );
}

function TermEvidence<T>({
  term,
  currentValue,
  suggestedValue,
  suggestedLabel,
  onApply,
}: {
  term: ContractTermField<T> | undefined;
  currentValue: string;
  suggestedValue: string | null;
  suggestedLabel?: string | null;
  onApply: (value: string) => void;
}) {
  if (!term) return null;
  const citation = formatSourceCitation(term);
  const differs = term.status === "extracted" && suggestedValue !== null && currentValue !== suggestedValue;

  return (
    <div className="mt-1.5 space-y-1 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        {term.status === "extracted" ? (
          <ToneBadge tone="good">{citation ?? "Extracted"}</ToneBadge>
        ) : term.status === "conflict" ? (
          <ToneBadge tone="bad">Conflicting — review{citation ? ` · ${citation}` : ""}</ToneBadge>
        ) : term.status === "ambiguous" ? (
          <ToneBadge tone="warn">Ambiguous — review{citation ? ` · ${citation}` : ""}</ToneBadge>
        ) : (
          <ToneBadge tone="warn">Not found in PDF</ToneBadge>
        )}
        {differs ? (
          <button
            type="button"
            className="text-primary underline-offset-2 hover:underline"
            onClick={() => onApply(suggestedValue)}
          >
            Use suggested ({suggestedLabel ?? suggestedValue})
          </button>
        ) : null}
      </div>
      {term.note ? <p className="text-muted-foreground">{term.note}</p> : null}
      {term.quote ? <p className="italic text-muted-foreground">“{term.quote}”</p> : null}
      {term.conflicts.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-4 text-destructive">
          {term.conflicts.map((ref, idx) => {
            const refLabel = formatSourceCitation(ref);
            return (
              <li key={idx}>
                {refLabel ? <span className="font-medium">{refLabel}: </span> : null}
                {ref.quote ? `“${ref.quote}”` : "Conflicting clause"}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
