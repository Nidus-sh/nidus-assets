import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Picker, Switch } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { DateRow } from "~/components/date-row";
import { LocationPicker, ProjectPicker, type Recipient, RecipientSearch, ScanLocationRow } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { Field, FormScreen, InfoRow, Loading, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { dayString } from "~/lib/format";
import { useSession } from "~/lib/session";

/** Give an asset to a person (who signs for it) or put it in a place (nobody signs). */
export default function AssignAssetSheet() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const assetId = id as Id<"assets">;
  const router = useRouter();
  const { has, can } = useSession();
  const asset = useLive(api.assets.get, { assetId });
  const assign = useMutation(api.custody.assign);
  const assignToLocation = useMutation(api.custody.assignToLocation);
  const scheduleCheckout = useMutation(api.scheduledCheckouts.create);
  const linkProject = useMutation(api.projects.link);
  const [holder, setHolder] = useState<"person" | "location">("person");
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [locationId, setLocationId] = useState<string | null>(null);
  const [startDate, setStartDate] = useState<Date | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [signHere, setSignHere] = useState(false);
  const [requestReceipt, setRequestReceipt] = useState(false);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offersProject = has("projects") && can("projects.write") && !startDate;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      let receiptId: string | null = null;
      const note = notes.trim() || undefined;
      if (startDate) {
        const startDay = dayString(startDate);
        if (holder === "location") {
          if (!locationId) return;
          await scheduleCheckout({
            assetId,
            assigneeLocationId: locationId as Id<"locations">,
            startDay,
            notes: note,
          });
        } else if (recipient) {
          await scheduleCheckout({
            assetId,
            assigneeId: (recipient.userId ?? undefined) as Id<"users"> | undefined,
            assigneePersonId: recipient.userId ? undefined : ((recipient.personId ?? undefined) as Id<"directoryPeople"> | undefined),
            startDay,
            requestReceipt: has("receipts") && requestReceipt ? true : undefined,
            notes: note,
          });
        } else {
          return;
        }
        router.back();
        return;
      }
      if (holder === "location") {
        if (!locationId) return;
        await assignToLocation({ assetId, locationId: locationId as Id<"locations">, notes: note });
      } else if (recipient) {
        const inPerson = signHere && has("receipts");
        const emailReceipt = !inPerson && requestReceipt && has("receipts");
        const result = await assign({
          assetId,
          assigneeId: (recipient.userId ?? undefined) as Id<"users"> | undefined,
          assigneePersonId: recipient.userId ? undefined : ((recipient.personId ?? undefined) as Id<"directoryPeople"> | undefined),
          notes: note,
          requestReceipt: emailReceipt || inPerson || undefined,
          signReceiptInPerson: inPerson || undefined,
        });
        receiptId = (result as { receiptId?: string | null } | null)?.receiptId ?? null;
      } else {
        return;
      }
      if (projectId) {
        try {
          await linkProject({ projectId: projectId as Id<"projects">, kind: "asset", targetId: assetId, assetRole: "deployed" });
        } catch (caught) {
          setError(`Assigned, but not added to the project: ${errorMessage(caught)}`);
          return;
        }
      }
      if (receiptId) {
        router.replace({ pathname: "/sign-receipt/[id]", params: { id: receiptId, mode: "inPerson" } });
        return;
      }
      router.back();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!asset.data) return <Loading />;
  const ready = holder === "person" ? recipient != null : locationId != null;

  return (
    <>
      <SheetHeader
        title={startDate ? "Schedule checkout" : "Assign"}
        confirm={startDate ? "Schedule" : "Assign"}
        onConfirm={() => void submit()}
        disabled={!ready}
        busy={busy}
      />
      <FormScreen>
        <Section>
          <InfoRow label="Asset" value={asset.data.name} />
          <InfoRow label="Tag" value={asset.data.assetTag} />
        </Section>
        <Section>
          <Picker selectedValue={holder} onValueChange={(value) => setHolder(value as "person" | "location")}>
            <Picker.Item label="Assign to a person" value="person" />
            <Picker.Item label="Assign to a location" value="location" />
          </Picker>
        </Section>
        {holder === "person" ? (
          <Section title="Give to">
            <RecipientSearch selected={recipient} onSelect={setRecipient} />
          </Section>
        ) : (
          <Section>
            <LocationPicker value={locationId} onChange={setLocationId} />
            <ScanLocationRow onLocation={setLocationId} onError={setError} />
            <SectionFooter>
              <Note>For things that live in a place, such as a room display or a shared printer. The asset moves there and nobody signs for it.</Note>
            </SectionFooter>
          </Section>
        )}
        {offersProject ? (
          <Section>
            <ProjectPicker value={projectId} onChange={setProjectId} />
            <SectionFooter>
              <Note>Optional. The asset is added to the project as deployed.</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <Section>
          <DateRow title="Start date" value={startDate} onChange={setStartDate} />
          <SectionFooter>
            <Note>Leave blank to assign now, or pick a future date to hold this asset until then.</Note>
          </SectionFooter>
        </Section>
        {has("receipts") && holder === "person" && recipient ? (
          startDate ? (
            <Section>
              <Switch label="Email a receipt to sign on start date" value={requestReceipt} onValueChange={setRequestReceipt} />
            </Section>
          ) : (
            <Section>
              <Switch
                label="Email a receipt to sign"
                value={requestReceipt && !signHere}
                onValueChange={(on) => {
                  setRequestReceipt(on);
                  if (on) setSignHere(false);
                }}
              />
              <Switch
                label="Sign a receipt on this device now"
                value={signHere}
                onValueChange={(on) => {
                  setSignHere(on);
                  if (on) setRequestReceipt(false);
                }}
              />
              <SectionFooter>
                <Note>
                  {signHere
                    ? "After you assign, hand them this device to sign. You are the witness, and they are emailed a signed copy."
                    : "Emailing a receipt sends a signing link to their email address."}
                </Note>
              </SectionFooter>
            </Section>
          )
        ) : null}
        <Section>
          <Field placeholder="Notes" multiline onChangeText={setNotes} />
          {holder === "person" ? (
            <SectionFooter>
              <Note>
                {recipient?.directoryOnly
                  ? "This person has no Nidus sign-in, so no acknowledgment is collected."
                  : "Account holders are asked to sign for the equipment."}
              </Note>
            </SectionFooter>
          ) : null}
        </Section>
        {error ? (
          <Section>
            <SectionFooter>
              <Note tone="danger">{error}</Note>
            </SectionFooter>
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
