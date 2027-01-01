import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { MAINTENANCE_KINDS, MAINTENANCE_KIND_LABELS, type MaintenanceKind } from "@itam/shared";
import { Picker, Row, Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { parseMoneyToMinor } from "~/lib/format";
import { pickCode } from "~/lib/scan-bus";

/** Opens a new maintenance/repair record or closes an existing one (`?recordId=`). */
export default function RepairFormSheet() {
  const params = useLocalSearchParams<{
    assetId?: string;
    assetTag?: string;
    recordId?: string;
    recordTitle?: string;
    outcome?: "done" | "cancelled";
  }>();
  if (params.recordId) {
    return (
      <CloseRepairForm
        recordId={params.recordId as Id<"maintenanceRecords">}
        recordTitle={params.recordTitle ?? "Repair"}
        initialOutcome={params.outcome === "cancelled" ? "cancelled" : "done"}
      />
    );
  }
  return <OpenRepairForm initialAssetId={params.assetId} initialTag={params.assetTag} />;
}

function OpenRepairForm({ initialAssetId, initialTag }: { initialAssetId?: string; initialTag?: string }) {
  const router = useRouter();
  const convex = useConvex();
  const openRepair = useMutation(api.maintenance.open);
  const asset = useLive(
    api.assets.get,
    initialAssetId ? { assetId: initialAssetId as Id<"assets"> } : "skip",
  );

  const [tagInput, setTagInput] = useState(initialTag ?? "");
  const [kind, setKind] = useState<MaintenanceKind>("repair");
  const [title, setTitle] = useState("");
  const [vendor, setVendor] = useState("");
  const [reference, setReference] = useState("");
  const [markInRepair, setMarkInRepair] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const assetHeld = Boolean(asset.data?.assigneeId || asset.data?.assigneePersonId);
  const canSave = Boolean(title.trim()) && Boolean(initialAssetId || tagInput.trim()) && !busy;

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
      await openRepair({
        assetId: targetAssetId,
        kind,
        title: title.trim(),
        vendor: vendor.trim() || undefined,
        reference: reference.trim() || undefined,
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
      <SheetHeader
        title="Log repair"
        confirm="Save"
        disabled={!canSave}
        busy={busy}
        onConfirm={() => void submit()}
      />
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

        <Section title="Work">
          <Picker selectedValue={kind} onValueChange={(v) => setKind(v as MaintenanceKind)}>
            {MAINTENANCE_KINDS.map((k) => (
              <Picker.Item key={k} label={`Type: ${MAINTENANCE_KIND_LABELS[k]}`} value={k} />
            ))}
          </Picker>
          <Field label="Issue / summary" placeholder="e.g. Cracked display, battery service" defaultValue={title} onChangeText={setTitle} />
          <Field label="Vendor" placeholder="Optional repair shop or OEM" defaultValue={vendor} onChangeText={setVendor} />
          <Field label="Reference / RMA" placeholder="Optional ticket or RMA #" defaultValue={reference} onChangeText={setReference} />
          {!assetHeld ? (
            <Switch label="Set asset status to In repair" value={markInRepair} onValueChange={setMarkInRepair} />
          ) : (
            <SectionFooter>
              <Note>This device is currently assigned to a holder, so its custody status stays Assigned while the repair is logged.</Note>
            </SectionFooter>
          )}
        </Section>

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}

function CloseRepairForm({
  recordId,
  recordTitle,
  initialOutcome,
}: {
  recordId: Id<"maintenanceRecords">;
  recordTitle: string;
  initialOutcome: "done" | "cancelled";
}) {
  const router = useRouter();
  const closeRepair = useMutation(api.maintenance.close);
  const [outcome, setOutcome] = useState<"done" | "cancelled">(initialOutcome);
  const [resolution, setResolution] = useState("");
  const [costText, setCostText] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const costMinor = costText.trim() ? parseMoneyToMinor(costText) : null;
      if (costText.trim() && (costMinor === null || costMinor < 0)) {
        throw new Error("Enter a valid repair cost.");
      }
      await closeRepair({
        recordId,
        outcome,
        resolution: resolution.trim() || undefined,
        costMinor: costMinor ?? undefined,
        currency: costMinor !== null ? currency.trim().toUpperCase() || "USD" : undefined,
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
        title="Close repair"
        confirm="Save"
        busy={busy}
        onConfirm={() => void submit()}
      />
      <FormScreen>
        <Section title={recordTitle}>
          <Picker selectedValue={outcome} onValueChange={(v) => setOutcome(v as "done" | "cancelled")}>
            <Picker.Item label="Completed" value="done" />
            <Picker.Item label="Cancelled" value="cancelled" />
          </Picker>
          <Field
            label="Resolution"
            placeholder="What was done or replaced"
            defaultValue={resolution}
            multiline
            onChangeText={setResolution}
          />
          <Field
            label="Cost"
            placeholder="0.00 (optional)"
            defaultValue={costText}
            keyboardType="decimal-pad"
            onChangeText={setCostText}
          />
          <Field
            label="Currency"
            placeholder="USD"
            defaultValue={currency}
            autoCapitalize="characters"
            maxLength={3}
            onChangeText={setCurrency}
          />
        </Section>
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
