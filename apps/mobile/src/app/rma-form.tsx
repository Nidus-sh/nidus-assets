import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  RMA_KINDS,
  RMA_KIND_LABELS,
  RMA_OPEN_STATUSES,
  RMA_STATUS_LABELS,
  type RmaKind,
  type RmaStatus,
} from "@itam/shared";
import { Picker, Row, Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, Note, Section, SectionFooter, SelectPicker } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { parseMoneyToMinor } from "~/lib/format";
import { pickCode } from "~/lib/scan-bus";

export default function RmaFormSheet() {
  const params = useLocalSearchParams<{
    rmaId?: string;
    mode?: "open" | "edit" | "close";
    outcome?: "closed" | "cancelled";
    assetId?: string;
    assetTag?: string;
    vendorId?: string;
    vendorName?: string;
  }>();

  if (params.rmaId && params.mode === "close") {
    return (
      <CloseRmaSheet
        rmaId={params.rmaId as Id<"rmaClaims">}
        initialOutcome={params.outcome === "cancelled" ? "cancelled" : "closed"}
      />
    );
  }
  if (params.rmaId && params.mode === "edit") {
    return <EditRmaSheet rmaId={params.rmaId as Id<"rmaClaims">} />;
  }
  return (
    <OpenRmaSheet
      initialAssetId={params.assetId}
      initialTag={params.assetTag}
      initialVendorId={params.vendorId}
      initialVendorName={params.vendorName}
    />
  );
}

function OpenRmaSheet({
  initialAssetId,
  initialTag,
  initialVendorId,
  initialVendorName,
}: {
  initialAssetId?: string;
  initialTag?: string;
  initialVendorId?: string;
  initialVendorName?: string;
}) {
  const router = useRouter();
  const convex = useConvex();
  const openRma = useMutation(api.rmas.open);
  const asset = useLive(api.assets.get, initialAssetId ? { assetId: initialAssetId as Id<"assets"> } : "skip");
  const vendorOptions = useLive(api.vendors.options, {});

  const [tagInput, setTagInput] = useState(initialTag ?? "");
  const [vendorName, setVendorName] = useState(initialVendorName ?? "");
  const [vendorId, setVendorId] = useState<string>(initialVendorId ?? "");
  const [kind, setKind] = useState<RmaKind>("warranty_repair");
  const [reason, setReason] = useState("");
  const [rmaNumber, setRmaNumber] = useState("");
  const [expectedReturnDay, setExpectedReturnDay] = useState("");
  const [outboundCarrier, setOutboundCarrier] = useState("");
  const [outboundTracking, setOutboundTracking] = useState("");
  const [issueNotes, setIssueNotes] = useState("");
  const [warrantyCovered, setWarrantyCovered] = useState(true);
  const [markInRepair, setMarkInRepair] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const assetHeld = Boolean(asset.data?.assigneeId || asset.data?.assigneePersonId);
  const canSave = Boolean(reason.trim()) && Boolean(vendorName.trim() || vendorId) && Boolean(initialAssetId || tagInput.trim()) && !busy;

  async function submit() {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      let targetAssetId = initialAssetId as Id<"assets"> | undefined;
      if (!targetAssetId) {
        const code = tagInput.trim();
        const found = await convex.query(api.scan.identify, { code });
        const hit = found.matches.find((m) => m.kind === "asset");
        if (!hit || hit.kind !== "asset") throw new Error(`No asset matches ${code}.`);
        targetAssetId = hit.assetId;
      }
      await openRma({
        assetId: targetAssetId,
        ...(vendorId ? { vendorId: vendorId as Id<"vendors"> } : {}),
        vendorName: vendorName.trim() || undefined,
        kind,
        reason: reason.trim(),
        rmaNumber: rmaNumber.trim() || undefined,
        expectedReturnDay: expectedReturnDay.trim() || undefined,
        outboundCarrier: outboundCarrier.trim() || undefined,
        outboundTracking: outboundTracking.trim() || undefined,
        issueNotes: issueNotes.trim() || undefined,
        warrantyCovered,
        markInRepair: assetHeld ? false : markInRepair,
      });
      router.back();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader title="Start RMA" confirm="Save" disabled={!canSave} busy={busy} onConfirm={() => void submit()} />
      <FormScreen>
        <Section title="Asset">
          {initialAssetId && asset.data ? (
            <InfoRow label={asset.data.assetTag} value={asset.data.name} />
          ) : (
            <Row spacing={8} alignment="center">
              <Field
                placeholder="Asset tag or serial"
                defaultValue={tagInput}
                autoCapitalize="characters"
                autoCorrect={false}
                onChangeText={setTagInput}
              />
              <ActionRow
                icon="scan"
                label="Scan"
                onPress={() =>
                  void pickCode(router, "Scan asset").then((code) => {
                    if (code) setTagInput(code);
                  })
                }
              />
            </Row>
          )}
        </Section>

        <Section title="Vendor & claim">
          {(vendorOptions.data?.length ?? 0) > 0 ? (
            <SelectPicker
              accessibilityLabel="Saved vendor"
              selectedValue={vendorId}
              onValueChange={(val) => {
                setVendorId(val);
                const picked = vendorOptions.data?.find((v) => v.id === val);
                if (picked) setVendorName(picked.name);
              }}
            >
              <Picker.Item label="Vendor: Custom / type below" value="" />
              {(vendorOptions.data ?? []).map((v) => (
                <Picker.Item key={v.id} label={`Vendor: ${v.name}`} value={v.id} />
              ))}
            </SelectPicker>
          ) : null}
          <Field
            label="Vendor name"
            placeholder="Dell, Apple, Cisco…"
            defaultValue={vendorName}
            onChangeText={(val) => {
              setVendorName(val);
              if (vendorId) setVendorId("");
            }}
          />
          <SelectPicker
            accessibilityLabel="RMA type"
            selectedValue={kind}
            onValueChange={(v) => setKind(v as RmaKind)}
          >
            {RMA_KINDS.map((k) => (
              <Picker.Item key={k} label={`Type: ${RMA_KIND_LABELS[k]}`} value={k} />
            ))}
          </SelectPicker>
          <Field label="Reason" placeholder="Motherboard fault, dead port…" defaultValue={reason} onChangeText={setReason} />
          <Field label="RMA / case #" placeholder="Optional" defaultValue={rmaNumber} onChangeText={setRmaNumber} />
          <Field label="Expected return" placeholder="YYYY-MM-DD (optional)" defaultValue={expectedReturnDay} onChangeText={setExpectedReturnDay} />
          <Switch label="Covered under warranty" value={warrantyCovered} onValueChange={setWarrantyCovered} />
          {!assetHeld ? (
            <Switch label="Set asset status to In repair" value={markInRepair} onValueChange={setMarkInRepair} />
          ) : (
            <SectionFooter>
              <Note>This asset is assigned, so its status stays Assigned until returned.</Note>
            </SectionFooter>
          )}
        </Section>

        <Section title="Shipping & notes">
          <Field label="Outbound carrier" placeholder="UPS, FedEx…" defaultValue={outboundCarrier} onChangeText={setOutboundCarrier} />
          <Field label="Outbound tracking" placeholder="Optional" defaultValue={outboundTracking} onChangeText={setOutboundTracking} />
          <Field label="Notes" placeholder="Diagnostics or case details…" defaultValue={issueNotes} multiline onChangeText={setIssueNotes} />
        </Section>

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}

function EditRmaSheet({ rmaId }: { rmaId: Id<"rmaClaims"> }) {
  const router = useRouter();
  const detail = useLive(api.rmas.get, { rmaId });
  const updateRma = useMutation(api.rmas.update);

  const [initialized, setInitialized] = useState(false);
  const [status, setStatus] = useState<RmaStatus>("requested");
  const [kind, setKind] = useState<RmaKind>("warranty_repair");
  const [rmaNumber, setRmaNumber] = useState("");
  const [reason, setReason] = useState("");
  const [outboundCarrier, setOutboundCarrier] = useState("");
  const [outboundTracking, setOutboundTracking] = useState("");
  const [shippedDay, setShippedDay] = useState("");
  const [returnCarrier, setReturnCarrier] = useState("");
  const [returnTracking, setReturnTracking] = useState("");
  const [expectedReturnDay, setExpectedReturnDay] = useState("");
  const [replacementSerial, setReplacementSerial] = useState("");
  const [issueNotes, setIssueNotes] = useState("");
  const [warrantyCovered, setWarrantyCovered] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialized || !detail.data) return;
    const r = detail.data.rma;
    setStatus(r.status as RmaStatus);
    setKind(r.kind as RmaKind);
    setRmaNumber(r.rmaNumber ?? "");
    setReason(r.reason);
    setOutboundCarrier(r.outboundCarrier ?? "");
    setOutboundTracking(r.outboundTracking ?? "");
    setShippedDay(r.shippedDay ?? "");
    setReturnCarrier(r.returnCarrier ?? "");
    setReturnTracking(r.returnTracking ?? "");
    setExpectedReturnDay(r.expectedReturnDay ?? "");
    setReplacementSerial(r.replacementSerial ?? "");
    setIssueNotes(r.issueNotes ?? "");
    setWarrantyCovered(r.warrantyCovered);
    setInitialized(true);
  }, [detail.data, initialized]);

  if (!initialized) return <Loading />;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await updateRma({
        rmaId,
        status,
        kind,
        rmaNumber: rmaNumber.trim(),
        reason: reason.trim(),
        outboundCarrier: outboundCarrier.trim(),
        outboundTracking: outboundTracking.trim(),
        shippedDay: shippedDay.trim(),
        returnCarrier: returnCarrier.trim(),
        returnTracking: returnTracking.trim(),
        expectedReturnDay: expectedReturnDay.trim(),
        replacementSerial: replacementSerial.trim(),
        issueNotes: issueNotes.trim(),
        warrantyCovered,
      });
      router.back();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader title="Edit RMA" confirm="Save" disabled={!reason.trim()} busy={busy} onConfirm={() => void save()} />
      <FormScreen>
        <Section title="Claim">
          <SelectPicker
            accessibilityLabel="Stage"
            selectedValue={status}
            onValueChange={(v) => setStatus(v as RmaStatus)}
          >
            {RMA_OPEN_STATUSES.map((s) => (
              <Picker.Item key={s} label={`Stage: ${RMA_STATUS_LABELS[s]}`} value={s} />
            ))}
          </SelectPicker>
          <SelectPicker
            accessibilityLabel="Type"
            selectedValue={kind}
            onValueChange={(v) => setKind(v as RmaKind)}
          >
            {RMA_KINDS.map((k) => (
              <Picker.Item key={k} label={`Type: ${RMA_KIND_LABELS[k]}`} value={k} />
            ))}
          </SelectPicker>
          <Field label="RMA / case #" defaultValue={rmaNumber} onChangeText={setRmaNumber} />
          <Field label="Reason" defaultValue={reason} onChangeText={setReason} />
          <Switch label="Covered under warranty" value={warrantyCovered} onValueChange={setWarrantyCovered} />
        </Section>

        <Section title="Tracking & serial">
          <Field label="Outbound carrier" defaultValue={outboundCarrier} onChangeText={setOutboundCarrier} />
          <Field label="Outbound tracking" defaultValue={outboundTracking} onChangeText={setOutboundTracking} />
          <Field label="Shipped date (YYYY-MM-DD)" defaultValue={shippedDay} onChangeText={setShippedDay} />
          <Field label="Return carrier" defaultValue={returnCarrier} onChangeText={setReturnCarrier} />
          <Field label="Return tracking" defaultValue={returnTracking} onChangeText={setReturnTracking} />
          <Field label="Expected return (YYYY-MM-DD)" defaultValue={expectedReturnDay} onChangeText={setExpectedReturnDay} />
          <Field label="Replacement serial" defaultValue={replacementSerial} autoCapitalize="characters" onChangeText={setReplacementSerial} />
          <Field label="Notes" defaultValue={issueNotes} multiline onChangeText={setIssueNotes} />
        </Section>

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}

function CloseRmaSheet({
  rmaId,
  initialOutcome,
}: {
  rmaId: Id<"rmaClaims">;
  initialOutcome: "closed" | "cancelled";
}) {
  const router = useRouter();
  const detail = useLive(api.rmas.get, { rmaId });
  const closeRma = useMutation(api.rmas.close);
  const [outcome, setOutcome] = useState<"closed" | "cancelled">(initialOutcome);
  const [replacementSerial, setReplacementSerial] = useState("");
  const [applyReplacementSerial, setApplyReplacementSerial] = useState(true);
  const [resolution, setResolution] = useState("");
  const [costText, setCostText] = useState("");
  const [creditText, setCreditText] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [seeded, setSeeded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (seeded || !detail.data) return;
    if (detail.data.rma.replacementSerial) setReplacementSerial(detail.data.rma.replacementSerial);
    setSeeded(true);
  }, [detail.data, seeded]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const costMinor = costText.trim() ? parseMoneyToMinor(costText) : null;
      const creditMinor = creditText.trim() ? parseMoneyToMinor(creditText) : null;
      if (costText.trim() && (costMinor === null || costMinor < 0)) throw new Error("Enter a valid cost.");
      if (creditText.trim() && (creditMinor === null || creditMinor < 0)) throw new Error("Enter a valid credit.");
      const hasMoney = costMinor !== null || creditMinor !== null;
      await closeRma({
        rmaId,
        outcome,
        resolution: resolution.trim() || undefined,
        replacementSerial: outcome === "closed" ? replacementSerial.trim() || undefined : undefined,
        applyReplacementSerial: outcome === "closed" && Boolean(replacementSerial.trim()) && applyReplacementSerial,
        costMinor: costMinor ?? undefined,
        creditMinor: creditMinor ?? undefined,
        currency: hasMoney ? currency.trim().toUpperCase() || "USD" : undefined,
      });
      router.back();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader
        title={outcome === "cancelled" ? "Cancel RMA" : "Close RMA"}
        confirm="Save"
        busy={busy}
        onConfirm={() => void submit()}
      />
      <FormScreen>
        <Section title="Outcome">
          <SelectPicker
            accessibilityLabel="Result"
            selectedValue={outcome}
            onValueChange={(v) => setOutcome(v as "closed" | "cancelled")}
          >
            <Picker.Item label="Result: Completed / Closed" value="closed" />
            <Picker.Item label="Result: Cancelled" value="cancelled" />
          </SelectPicker>
          {outcome === "closed" ? (
            <>
              <Field
                label="Replacement serial (if swapped)"
                placeholder="Optional"
                defaultValue={replacementSerial}
                autoCapitalize="characters"
                onChangeText={setReplacementSerial}
              />
              {replacementSerial.trim() ? (
                <Switch
                  label="Update asset's primary serial"
                  value={applyReplacementSerial}
                  onValueChange={setApplyReplacementSerial}
                />
              ) : null}
              <Field label="Fee / cost" placeholder="0.00 (optional)" defaultValue={costText} keyboardType="decimal-pad" onChangeText={setCostText} />
              <Field label="Credit / refund" placeholder="0.00 (optional)" defaultValue={creditText} keyboardType="decimal-pad" onChangeText={setCreditText} />
              <Field label="Currency" placeholder="USD" defaultValue={currency} autoCapitalize="characters" maxLength={3} onChangeText={setCurrency} />
            </>
          ) : null}
          <Field
            label="Resolution"
            placeholder="What the vendor repaired, swapped, or credited"
            defaultValue={resolution}
            multiline
            onChangeText={setResolution}
          />
        </Section>
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
