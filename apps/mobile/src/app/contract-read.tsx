import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CONTRACT_KINDS,
  CONTRACT_KIND_LABELS,
  CONTRACT_NOTICE_MAX_DAYS,
  CONTRACT_READ_MAX_BYTES,
  LICENSE_BILLING,
  LICENSE_BILLING_LABELS,
  contractDecisionDay,
  emptyContractReviewDraft,
  formatSourceCitation,
  isDay,
  mergeExtractionIntoContractDraft,
  minorToEditableCost,
  type ContractDraftField,
  type ContractKind,
  type ContractReviewDraft,
  type ContractTermField,
  type LicenseBilling,
} from "@itam/shared";
import { Picker, Row } from "@expo/ui";
import * as DocumentPicker from "expo-document-picker";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Linking } from "react-native";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { uploadToSignedUrl } from "~/lib/files";
import { formatDay, parseMoneyToMinor } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useTheme } from "~/lib/theme";

function termSummary<T>(term: ContractTermField<T> | undefined): { tone: "muted" | "warning" | "danger"; text: string } | null {
  if (!term) return null;
  const cite = formatSourceCitation(term);
  const parts: string[] = [];
  if (term.status === "extracted") {
    if (cite) parts.push(`Source: ${cite}`);
  } else if (term.status === "conflict") {
    parts.push(`Conflicting — review${cite ? ` (${cite})` : ""}`);
  } else if (term.status === "ambiguous") {
    parts.push(`Ambiguous — review${cite ? ` (${cite})` : ""}`);
  } else {
    parts.push("Not found in PDF");
  }
  if (term.note) parts.push(term.note);
  if (term.quote) parts.push(`“${term.quote}”`);
  for (const conflict of term.conflicts) {
    const ref = formatSourceCitation(conflict);
    parts.push(`Conflict${ref ? ` (${ref})` : ""}: ${conflict.quote ?? "conflicting clause"}`);
  }
  if (parts.length === 0) return null;
  return {
    tone: term.status === "conflict" ? "danger" : term.status === "extracted" ? "muted" : "warning",
    text: parts.join(" · "),
  };
}

/** Upload a contract PDF, review AI-proposed terms with citations, and save to Contracts without losing manual edits. */
export default function ContractReadSheet() {
  const params = useLocalSearchParams<{ contractId?: string; extractionId?: string }>();
  const initialContractId = (params.contractId || undefined) as Id<"contracts"> | undefined;
  const initialExtractionId = (params.extractionId || undefined) as Id<"contractExtractions"> | undefined;
  const router = useRouter();
  const theme = useTheme();

  const status = useLive(api.contractImport.status, initialContractId ? { contractId: initialContractId } : {});
  const listed = useLive(api.contracts.list, {});
  const [targetContractId, setTargetContractId] = useState<Id<"contracts"> | "">(initialContractId ?? "");
  const [extractionId, setExtractionId] = useState<Id<"contractExtractions"> | null>(initialExtractionId ?? null);

  const targetContract = useLive(
    api.contracts.get,
    targetContractId ? { contractId: targetContractId as Id<"contracts"> } : "skip",
  );
  const extractionData = useLive(api.contractImport.get, extractionId ? { extractionId } : "skip");

  const generateUploadUrl = useMutation(api.contractImport.generateUploadUrl);
  const startRead = useMutation(api.contractImport.start);
  const retryRead = useMutation(api.contractImport.retry);
  const createContract = useMutation(api.contracts.create);
  const updateContract = useMutation(api.contracts.update);

  const [draft, setDraft] = useState<ContractReviewDraft>(() => emptyContractReviewDraft());
  const [touched, setTouched] = useState<Set<ContractDraftField>>(() => new Set());
  const [fieldRevision, setFieldRevision] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const seededContractRef = useRef<string | null>(null);
  const appliedStampRef = useRef<string | null>(null);

  useEffect(() => {
    if (!targetContractId || !targetContract.data?.contract) return;
    if (seededContractRef.current === targetContractId) return;
    seededContractRef.current = targetContractId;
    const c = targetContract.data.contract;
    const base: ContractReviewDraft = {
      name: c.name,
      vendor: c.vendor ?? "",
      kind: c.kind,
      reference: c.reference ?? "",
      coverage: c.coverage ?? "",
      startDay: c.startDay ?? "",
      endDay: c.endDay ?? "",
      noticeDays: c.noticeDays == null ? "" : String(c.noticeDays),
      autoRenews: c.autoRenews ? "yes" : "no",
      cost: minorToEditableCost(c.costMinor),
      currency: c.currency ?? "",
      billing: c.billing ?? "",
      notes: c.notes ?? "",
    };
    setDraft((current) => {
      const next = { ...current };
      for (const key of Object.keys(base) as ContractDraftField[]) {
        if (!touched.has(key) && !current[key]) next[key] = base[key] as never;
      }
      return next;
    });
    setFieldRevision((n) => n + 1);
  }, [targetContractId, targetContract.data, touched]);

  const extraction = extractionData.data?.extraction ?? null;
  useEffect(() => {
    if (!extraction || extraction.status !== "ready" || !extraction.result) return;
    const stamp = `${extraction.id}:${extraction.updatedAt}`;
    if (appliedStampRef.current === stamp) return;
    appliedStampRef.current = stamp;
    setDraft((current) => mergeExtractionIntoContractDraft(current, touched, extraction.result!));
    setFieldRevision((n) => n + 1);
  }, [extraction, touched]);

  function edit<K extends ContractDraftField>(key: K, value: ContractReviewDraft[K]) {
    setTouched((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function pickAndReadPdf() {
    setError(null);
    const picked = await DocumentPicker.getDocumentAsync({
      type: ["application/pdf"],
      copyToCacheDirectory: true,
    });
    if (picked.canceled) return;
    const asset = picked.assets[0];
    if ((asset.size ?? 0) > CONTRACT_READ_MAX_BYTES) {
      setError("Contract PDFs must be 20 MB or smaller.");
      return;
    }
    setUploading(true);
    try {
      const { uploadUrl } = await generateUploadUrl({});
      const storageId = await uploadToSignedUrl(uploadUrl, asset.uri, "application/pdf");
      const started = await startRead({
        storageId,
        fileName: asset.name,
        contentType: "application/pdf",
        ...(targetContractId ? { contractId: targetContractId as Id<"contracts"> } : {}),
      });
      setExtractionId(started.extractionId);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setUploading(false);
    }
  }

  async function onRetry() {
    if (!extraction) return;
    setRetrying(true);
    setError(null);
    try {
      await retryRead({ extractionId: extraction.id });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRetrying(false);
    }
  }

  async function onSave() {
    setError(null);
    const cleanName = draft.name.trim();
    if (!cleanName) return setError("Give the contract a name before saving.");
    if (!draft.kind) return setError("Choose a contract type before saving.");
    const startDay = draft.startDay.trim() || undefined;
    const endDay = draft.endDay.trim() || undefined;
    if (startDay && !isDay(startDay)) return setError("Start date must be YYYY-MM-DD.");
    if (endDay && !isDay(endDay)) return setError("End date must be YYYY-MM-DD.");
    if (startDay && endDay && endDay < startDay) return setError("The end date cannot be before the start date.");
    const rawNotice = draft.noticeDays.trim();
    let parsedNotice: number | undefined;
    if (rawNotice) {
      if (!/^\d+$/.test(rawNotice) || Number(rawNotice) > CONTRACT_NOTICE_MAX_DAYS) {
        return setError(`Notice period must be 0 to ${CONTRACT_NOTICE_MAX_DAYS} days.`);
      }
      parsedNotice = Number(rawNotice);
    }
    if (draft.autoRenews !== "yes" && draft.autoRenews !== "no") {
      return setError("Confirm whether this contract renews automatically before saving.");
    }
    let costMinor: number | undefined;
    if (draft.cost.trim()) {
      const minor = parseMoneyToMinor(draft.cost);
      if (minor == null || minor < 0) return setError("Enter recurring cost as a number.");
      costMinor = minor;
    }
    const currency = draft.currency.trim().toUpperCase();
    if (costMinor !== undefined && !/^[A-Z]{3}$/.test(currency)) {
      return setError("Enter a 3-letter currency code (such as USD).");
    }

    setSaving(true);
    try {
      const attachExtraction =
        extraction && (extraction.status !== "applied" || extraction.appliedContractId === targetContractId)
          ? extraction.id
          : undefined;
      const fields = {
        name: cleanName,
        vendor: draft.vendor.trim() || undefined,
        kind: draft.kind,
        reference: draft.reference.trim() || undefined,
        coverage: draft.coverage.trim() || undefined,
        startDay,
        endDay,
        noticeDays: parsedNotice,
        autoRenews: draft.autoRenews === "yes",
        costMinor,
        currency: costMinor !== undefined ? currency : undefined,
        billing: draft.billing || undefined,
        notes: draft.notes.trim() || undefined,
        ...(attachExtraction ? { extractionId: attachExtraction } : {}),
      };
      if (targetContractId) {
        const id = targetContractId as Id<"contracts">;
        await updateContract({ contractId: id, ...fields });
        router.replace(routes.contract(id));
      } else {
        const created = await createContract(fields);
        router.replace(routes.contract(created.contractId));
      }
    } catch (caught) {
      setError(errorMessage(caught));
      setSaving(false);
    }
  }

  const result = extraction?.result ?? null;
  const activeContracts = (listed.data?.contracts ?? []).filter((row) => !row.isArchived);
  const decisionPreview =
    draft.endDay.trim() && isDay(draft.endDay.trim())
      ? contractDecisionDay(
          draft.endDay.trim(),
          draft.noticeDays.trim() && /^\d+$/.test(draft.noticeDays.trim()) ? Number(draft.noticeDays.trim()) : 0,
        )
      : null;

  function renderEvidence<T>(term: ContractTermField<T> | undefined) {
    const info = termSummary(term);
    if (!info) return null;
    return (
      <Note tone={info.tone === "danger" ? "danger" : undefined}>
        {info.text}
      </Note>
    );
  }

  return (
    <>
      <SheetHeader
        title="Read contract PDF"
        confirm="Save"
        busy={saving}
        onConfirm={() => void onSave()}
      />
      <FormScreen>
        <ErrorNote message={error} />

        {status.data && !status.data.enabled ? (
          <Section>
            <NavRow
              icon="warning"
              iconColor={theme.warning}
              title="AI contract reading is unavailable"
              subtitle={status.data.disabledReason ?? "Turn on contract reading in Administration → AI."}
            />
          </Section>
        ) : null}

        <Section title="Contract PDF">
          {extraction ? <InfoRow label="File" value={extraction.fileName} /> : null}
          {extraction?.fileUrl ? (
            <NavRow icon="pdf" title="Open PDF" onPress={() => void Linking.openURL(extraction.fileUrl!)} />
          ) : null}
          {status.data?.enabled ? (
            <ActionRow
              icon="upload"
              label={uploading ? "Uploading…" : extraction ? "Upload different PDF" : "Choose contract PDF"}
              disabled={uploading}
              onPress={() => void pickAndReadPdf()}
            />
          ) : null}
          {extraction && extraction.status !== "reading" && extraction.status !== "applied" && status.data?.enabled ? (
            <ActionRow
              icon="refresh"
              label={retrying ? "Starting…" : extraction.status === "failed" ? "Try reading again" : "Read again"}
              disabled={retrying}
              onPress={() => void onRetry()}
            />
          ) : null}
          {extraction?.status === "reading" ? (
            <SectionFooter>
              <Note>Reading contract terms… You can already edit the fields below without losing your entries.</Note>
            </SectionFooter>
          ) : null}
          {extraction?.status === "failed" ? (
            <SectionFooter>
              <Note tone="danger">
                {`${extraction.error ?? "AI reading failed."} Your manual entries below stay intact — retry or finish and tap Save.`}
              </Note>
            </SectionFooter>
          ) : null}
        </Section>

        {result && (result.isScanned || result.flags.length > 0) ? (
          <Section title="Flagged for review">
            {result.isScanned ? (
              <NavRow
                icon="warning"
                iconColor={theme.warning}
                title="Scanned PDF detected"
                subtitle="Verify dates, costs, and notice periods against the original PDF."
              />
            ) : null}
            {result.flags.map((flag, idx) => (
              <NavRow
                key={`${flag.field}-${idx}`}
                icon="warning"
                iconColor={flag.severity === "conflict" ? theme.danger : theme.warning}
                title={flag.message}
              />
            ))}
          </Section>
        ) : null}

        {!initialContractId ? (
          <Section title="Save to">
            <Picker
              selectedValue={targetContractId}
              onValueChange={(value) => {
                seededContractRef.current = null;
                setTargetContractId(value as Id<"contracts"> | "");
              }}
            >
              <Picker.Item label="Create new contract" value="" />
              {activeContracts.map((contract) => (
                <Picker.Item key={contract.id} label={`Update: ${contract.name}`} value={contract.id} />
              ))}
            </Picker>
          </Section>
        ) : null}

        <Section title="Contract">
          <Field
            key={`name-${fieldRevision}`}
            label="Name"
            placeholder="Dell ProSupport Plus"
            defaultValue={draft.name}
            onChangeText={(value) => edit("name", value)}
          />
          {renderEvidence(result?.terms.name)}

          <Field
            key={`vendor-${fieldRevision}`}
            label="Vendor"
            placeholder="Vendor"
            defaultValue={draft.vendor}
            onChangeText={(value) => edit("vendor", value)}
          />
          {renderEvidence(result?.terms.vendor)}

          <Picker selectedValue={draft.kind} onValueChange={(value) => edit("kind", value as ContractKind | "")}>
            <Picker.Item label="Type: Choose a type" value="" />
            {CONTRACT_KINDS.map((value) => (
              <Picker.Item key={value} label={`Type: ${CONTRACT_KIND_LABELS[value]}`} value={value} />
            ))}
          </Picker>
          {renderEvidence(result?.terms.kind)}

          <Field
            key={`ref-${fieldRevision}`}
            label="Contract number"
            placeholder="Optional"
            defaultValue={draft.reference}
            autoCapitalize="characters"
            onChangeText={(value) => edit("reference", value)}
          />
          {renderEvidence(result?.terms.reference)}

          <Field
            key={`coverage-${fieldRevision}`}
            label="Coverage"
            placeholder="Covered hardware, sites, or SLA scope"
            defaultValue={draft.coverage}
            multiline
            onChangeText={(value) => edit("coverage", value)}
          />
          {renderEvidence(result?.terms.coverage)}
        </Section>

        <Section title="Dates and renewal">
          <Field
            key={`start-${fieldRevision}`}
            label="Start date (YYYY-MM-DD)"
            placeholder="2027-01-01"
            defaultValue={draft.startDay}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(value) => edit("startDay", value)}
          />
          {renderEvidence(result?.terms.startDay)}

          <Field
            key={`end-${fieldRevision}`}
            label="End date (YYYY-MM-DD)"
            placeholder="2028-01-01"
            defaultValue={draft.endDay}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(value) => edit("endDay", value)}
          />
          {renderEvidence(result?.terms.endDay)}

          <Picker
            selectedValue={draft.autoRenews}
            onValueChange={(value) => edit("autoRenews", value as "" | "yes" | "no")}
          >
            <Picker.Item label="Auto-renewal: Needs review" value="" />
            <Picker.Item label="Auto-renewal: Yes" value="yes" />
            <Picker.Item label="Auto-renewal: No" value="no" />
          </Picker>
          {renderEvidence(result?.terms.autoRenews)}

          <Field
            key={`notice-${fieldRevision}`}
            label="Notice period (days)"
            placeholder="e.g. 60"
            defaultValue={draft.noticeDays}
            keyboardType="number-pad"
            onChangeText={(value) => edit("noticeDays", value)}
          />
          {renderEvidence(result?.terms.noticeDays)}

          {decisionPreview ? (
            <SectionFooter>
              <Note>{`Renewal decision date: ${formatDay(decisionPreview)}. Saving uses the weekly Renewals due alert.`}</Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section title="Cost">
          <Row spacing={8} alignment="center">
            <Field
              key={`cost-${fieldRevision}`}
              label="Cost"
              placeholder="0.00"
              defaultValue={draft.cost}
              keyboardType="decimal-pad"
              onChangeText={(value) => edit("cost", value)}
            />
            <Field
              key={`currency-${fieldRevision}`}
              placeholder="USD"
              defaultValue={draft.currency}
              autoCapitalize="characters"
              maxLength={3}
              onChangeText={(value) => edit("currency", value.toUpperCase())}
            />
          </Row>
          {renderEvidence(result?.terms.costMinor)}
          {renderEvidence(result?.terms.currency)}

          <Picker selectedValue={draft.billing} onValueChange={(value) => edit("billing", value as LicenseBilling | "")}>
            <Picker.Item label="Billed: Not set" value="" />
            {LICENSE_BILLING.map((value) => (
              <Picker.Item key={value} label={`Billed: ${LICENSE_BILLING_LABELS[value]}`} value={value} />
            ))}
          </Picker>
          {renderEvidence(result?.terms.billing)}
        </Section>

        <Section title="Notes">
          <Field
            key={`notes-${fieldRevision}`}
            placeholder="Notes"
            defaultValue={draft.notes}
            multiline
            onChangeText={(value) => edit("notes", value)}
          />
        </Section>
      </FormScreen>
    </>
  );
}
