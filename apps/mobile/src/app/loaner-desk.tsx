import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Row } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { DateRow } from "~/components/date-row";
import { type Recipient, RecipientSearch } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Message, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { formatDate } from "~/lib/format";
import { pickCode } from "~/lib/scan-bus";
import { useSession } from "~/lib/session";

export default function LoanerDeskSheet() {
  const params = useLocalSearchParams<{ tag?: string }>();
  const router = useRouter();
  const { can, has } = useSession();
  const [tag, setTag] = useState(params.tag ?? "");
  const [borrower, setBorrower] = useState<Recipient | null>(null);
  const [dueDate, setDueDate] = useState<Date | null>(() => new Date(Date.now() + 7 * 86_400_000));
  const [returnNotes, setReturnNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedTag = tag.trim();
  const lookup = useLive(
    api.loaners.deskLookup,
    has("loaners") && can("assets.assign") && trimmedTag ? { assetTag: trimmedTag } : "skip",
  );
  const checkOut = useMutation(api.loaners.checkOut);
  const checkIn = useMutation(api.loaners.checkIn);

  if (!has("loaners") || !can("assets.assign")) {
    return (
      <>
        <SheetHeader title="Loaner desk" cancelLabel="Close" />
        <Message icon="lock" title="Not allowed" message="Running the loaner desk requires equipment assignment access." />
      </>
    );
  }

  const found = lookup.data && lookup.data.found ? lookup.data : null;

  async function doCheckIn() {
    if (!found) return;
    setBusy(true);
    setError(null);
    try {
      const res = await checkIn({ assetId: found.assetId, notes: returnNotes.trim() || undefined });
      Alert.alert("Checked in", res.late ? `${found.assetTag} was returned after its due date.` : `${found.assetTag} is available again.`);
      setReturnNotes("");
      setTag("");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function doHandOverReservation(loanId: Id<"loans">, borrowerName: string) {
    setBusy(true);
    setError(null);
    try {
      await checkOut({ loanId });
      Alert.alert("Checked out", `Handed over to ${borrowerName}.`);
      setTag("");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function doWalkUpCheckOut() {
    if (!found || !borrower || !dueDate) return;
    setBusy(true);
    setError(null);
    try {
      const endAt = new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate(), 17, 0, 0).getTime();
      await checkOut({
        assetId: found.assetId,
        userId: (borrower.userId ?? undefined) as Id<"users"> | undefined,
        personId: (borrower.userId ? undefined : (borrower.personId ?? undefined)) as Id<"directoryPeople"> | undefined,
        endAt,
      });
      Alert.alert("Checked out", `${found.assetTag} is checked out to ${borrower.displayName}.`);
      setBorrower(null);
      setTag("");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader title="Loaner desk" cancelLabel="Close" />
      <FormScreen>
        <Section title="Scan or enter loaner tag">
          <Row spacing={8} alignment="center">
            <Field
              placeholder="Asset tag"
              defaultValue={tag}
              autoCapitalize="characters"
              autoCorrect={false}
              onChangeText={setTag}
            />
            <ActionRow
              icon="scan"
              label="Scan"
              onPress={() =>
                void pickCode(router, "Scan loaner tag").then((code) => {
                  if (code) setTag(code);
                })
              }
            />
          </Row>
          {trimmedTag && lookup.data && !lookup.data.found ? (
            <SectionFooter>
              <Note tone="danger">{`${trimmedTag} is not in the loaner pool (or is outside your location scope).`}</Note>
            </SectionFooter>
          ) : null}
        </Section>

        {found ? (
          <>
            <Section title="Device">
              <InfoRow label="Asset" value={`${found.assetTag} · ${found.name}`} />
              <InfoRow label="Status" value={found.out ? (found.out.overdue ? "Overdue" : "Checked out") : "In pool"} />
            </Section>

            {found.out ? (
              <Section title="Return to desk">
                <InfoRow label="Borrower" value={found.out.borrowerName} />
                <InfoRow label="Due" value={formatDate(found.out.endAt)} />
                {found.out.purpose ? <InfoRow label="Purpose" value={found.out.purpose} /> : null}
                <Field
                  label="Return notes"
                  placeholder="Optional condition notes"
                  defaultValue={returnNotes}
                  onChangeText={setReturnNotes}
                />
                <ActionRow icon="check" label={busy ? "Checking in…" : "Check in now"} disabled={busy} onPress={() => void doCheckIn()} />
              </Section>
            ) : (
              <>
                {found.nextReservation ? (
                  <Section title="Reserved">
                    <InfoRow label="Reserved for" value={found.nextReservation.borrowerName} />
                    <InfoRow
                      label="Window"
                      value={`${formatDate(found.nextReservation.startAt)} – ${formatDate(found.nextReservation.endAt)}`}
                    />
                    {found.nextReservation.purpose ? <InfoRow label="Purpose" value={found.nextReservation.purpose} /> : null}
                    <ActionRow
                      icon="hand"
                      label={`Hand over to ${found.nextReservation.borrowerName}`}
                      disabled={busy}
                      onPress={() => void doHandOverReservation(found.nextReservation!.id, found.nextReservation!.borrowerName)}
                    />
                  </Section>
                ) : null}

                <Section title="Walk-up check out">
                  <RecipientSearch selected={borrower} onSelect={setBorrower} />
                  <DateRow title="Due back" value={dueDate} optional={false} onChange={setDueDate} />
                  <ActionRow
                    icon="check"
                    label={busy ? "Checking out…" : "Check out loaner"}
                    disabled={busy || !borrower || !dueDate}
                    onPress={() => void doWalkUpCheckOut()}
                  />
                </Section>
              </>
            )}
          </>
        ) : null}

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
