import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { ASSET_CONDITION_LABELS, ASSET_CONDITIONS, type AssetCondition } from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { LocationPicker } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ErrorNote, Field, FormScreen, InfoRow, Loading, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";

export default function ReturnAssetSheet() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const assetId = id as Id<"assets">;
  const router = useRouter();
  const asset = useLive(api.assets.get, { assetId });
  const returnToStock = useMutation(api.custody.returnToStock);
  const [condition, setCondition] = useState<AssetCondition>("good");
  const [locationId, setLocationId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [sendEmail, setSendEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (asset.data && asset.data.condition !== "unknown") setCondition(asset.data.condition);
  }, [asset.data?.condition]);

  if (!asset.data) return <Loading />;
  return (
    <>
      <SheetHeader
        title="Return"
        confirm="Return"
        busy={busy}
        onConfirm={() =>
          void (async () => {
            setBusy(true);
            try {
              const isPersonHolder = asset.data?.assigneeKind !== "location";
              await returnToStock({
                assetId,
                returnCondition: condition,
                locationId: (locationId ?? undefined) as Id<"locations"> | undefined,
                notes: notes.trim() || undefined,
                ...(sendEmail && isPersonHolder ? { sendEmail: true } : {}),
              });
              router.back();
            } catch (caught) {
              setError(errorMessage(caught));
            } finally {
              setBusy(false);
            }
          })()
        }
      />
      <FormScreen>
        <Section>
          <InfoRow label="Asset" value={asset.data.name} />
          {asset.data.assigneeName ? <InfoRow label="From" value={asset.data.assigneeName} /> : null}
        </Section>
        <Section>
          <Picker selectedValue={condition} onValueChange={(value) => setCondition(value as AssetCondition)}>
            {ASSET_CONDITIONS.map((value) => (
              <Picker.Item key={value} label={`Condition: ${ASSET_CONDITION_LABELS[value]}`} value={value} />
            ))}
          </Picker>
          <LocationPicker value={locationId} onChange={setLocationId} noneLabel="Return to: keep current location" />
          <Field placeholder="Notes" multiline onChangeText={setNotes} />
        </Section>
        {asset.data.assigneeKind !== "location" ? (
          <Section>
            <Switch label="Email check-in confirmation" value={sendEmail} onValueChange={setSendEmail} />
            <SectionFooter>
              <Note>Uses your company's check-in email template if the person has an email address on file.</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
