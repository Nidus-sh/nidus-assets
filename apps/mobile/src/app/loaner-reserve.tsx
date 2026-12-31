import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Switch } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { DateRow } from "~/components/date-row";
import { type Recipient, RecipientSearch } from "~/components/pickers";
import { SheetHeader } from "~/components/sheet";
import { ErrorNote, Field, FormScreen, InfoRow, Section } from "~/components/ui";
import { errorMessage, useMutation } from "~/lib/data";
import { useSession } from "~/lib/session";

export default function LoanerReserveSheet() {
  const { assetId, assetLabel } = useLocalSearchParams<{ assetId: string; assetLabel?: string }>();
  const router = useRouter();
  const { can } = useSession();
  const reserve = useMutation(api.loaners.reserve);

  const canAssign = can("assets.assign");
  const [forSomeoneElse, setForSomeoneElse] = useState(false);
  const [borrower, setBorrower] = useState<Recipient | null>(null);
  const [startDate, setStartDate] = useState<Date | null>(() => new Date());
  const [endDate, setEndDate] = useState<Date | null>(() => new Date(Date.now() + 3 * 86_400_000));
  const [purpose, setPurpose] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = Boolean(assetId && startDate && endDate && (!forSomeoneElse || borrower)) && !busy;

  async function submit() {
    if (!ready || !startDate || !endDate) return;
    setBusy(true);
    setError(null);
    try {
      const startAt = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate(), 9, 0, 0).getTime();
      const endAt = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate(), 17, 0, 0).getTime();
      if (endAt <= startAt) throw new Error("Return date must be after the start date.");
      await reserve({
        assetId: assetId as Id<"assets">,
        startAt,
        endAt,
        ...(forSomeoneElse && borrower
          ? {
              userId: (borrower.userId ?? undefined) as Id<"users"> | undefined,
              personId: (borrower.userId ? undefined : (borrower.personId ?? undefined)) as Id<"directoryPeople"> | undefined,
            }
          : {}),
        purpose: purpose.trim() || undefined,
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
      <SheetHeader title="Reserve loaner" confirm="Reserve" disabled={!ready} busy={busy} onConfirm={() => void submit()} />
      <FormScreen>
        <Section>
          {assetLabel ? <InfoRow label="Device" value={assetLabel} /> : null}
          <DateRow title="Pick up" value={startDate} optional={false} onChange={setStartDate} />
          <DateRow title="Return" value={endDate} optional={false} onChange={setEndDate} />
          <Field label="Purpose" placeholder="Optional trip, presentation, repair backup…" defaultValue={purpose} onChangeText={setPurpose} />
        </Section>

        {canAssign ? (
          <Section title="Borrower">
            <Switch label="Reserve for someone else" value={forSomeoneElse} onValueChange={setForSomeoneElse} />
            {forSomeoneElse ? <RecipientSearch selected={borrower} onSelect={setBorrower} /> : null}
          </Section>
        ) : null}

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
