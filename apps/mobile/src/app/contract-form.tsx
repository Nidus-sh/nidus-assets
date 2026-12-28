import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  CONTRACT_KINDS,
  CONTRACT_KIND_LABELS,
  CONTRACT_NOTICE_MAX_DAYS,
  LICENSE_BILLING,
  LICENSE_BILLING_LABELS,
  type ContractKind,
  type LicenseBilling,
} from "@itam/shared";
import { Picker, Row, Switch } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { DateRow } from "~/components/date-row";
import { SheetHeader } from "~/components/sheet";
import { ErrorNote, Field, FormScreen, Loading, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { dayString, minorToInput, parseDay, parseMoneyToMinor } from "~/lib/format";
import { routes } from "~/lib/routes";

/** Add or edit a contract record manually. */
export default function ContractFormSheet() {
  const { contractId } = useLocalSearchParams<{ contractId?: string }>();
  const id = contractId as Id<"contracts"> | undefined;
  const existing = useLive(api.contracts.get, id ? { contractId: id } : "skip");
  if (id && !existing.data) return <Loading />;
  return <ContractEditor contractId={id} existing={existing.data?.contract} />;
}

function ContractEditor({
  contractId,
  existing,
}: {
  contractId?: Id<"contracts">;
  existing?: {
    name: string;
    vendor: string | null;
    kind: ContractKind;
    reference: string | null;
    coverage: string | null;
    startDay: string | null;
    endDay: string | null;
    noticeDays: number | null;
    autoRenews: boolean;
    costMinor: number | null;
    currency: string | null;
    billing: LicenseBilling | null;
    notes: string | null;
  };
}) {
  const router = useRouter();
  const create = useMutation(api.contracts.create);
  const update = useMutation(api.contracts.update);

  const [name, setName] = useState(existing?.name ?? "");
  const [vendor, setVendor] = useState(existing?.vendor ?? "");
  const [kind, setKind] = useState<ContractKind>(existing?.kind ?? "support");
  const [reference, setReference] = useState(existing?.reference ?? "");
  const [coverage, setCoverage] = useState(existing?.coverage ?? "");
  const [startDate, setStartDate] = useState<Date | null>(parseDay(existing?.startDay));
  const [endDate, setEndDate] = useState<Date | null>(parseDay(existing?.endDay));
  const [noticeDays, setNoticeDays] = useState(existing ? (existing.noticeDays == null ? "" : String(existing.noticeDays)) : "30");
  const [autoRenews, setAutoRenews] = useState(existing?.autoRenews ?? false);
  const [cost, setCost] = useState(minorToInput(existing?.costMinor));
  const [currency, setCurrency] = useState(existing?.currency ?? "USD");
  const [billing, setBilling] = useState<LicenseBilling | "">(existing?.billing ?? "yearly");
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const cleanName = name.trim();
      if (!cleanName) throw new Error("Give the contract a name.");
      const startDay = startDate ? dayString(startDate) : undefined;
      const endDay = endDate ? dayString(endDate) : undefined;
      if (startDay && endDay && endDay < startDay) {
        throw new Error("The end date is before the start date.");
      }
      const rawNotice = noticeDays.trim();
      let parsedNotice: number | undefined;
      if (rawNotice) {
        if (!/^\d+$/.test(rawNotice)) throw new Error(`Notice must be 0 to ${CONTRACT_NOTICE_MAX_DAYS} days.`);
        parsedNotice = Number(rawNotice);
        if (parsedNotice > CONTRACT_NOTICE_MAX_DAYS) throw new Error(`Notice must be 0 to ${CONTRACT_NOTICE_MAX_DAYS} days.`);
      }
      let costMinor: number | undefined;
      if (cost.trim()) {
        const minor = parseMoneyToMinor(cost);
        if (minor == null || minor < 0) throw new Error("Enter cost as a number.");
        costMinor = minor;
      }
      const code = currency.trim().toUpperCase();
      if (costMinor !== undefined && !/^[A-Z]{3}$/.test(code)) {
        throw new Error("Choose a 3-letter currency code, like USD.");
      }
      const fields = {
        name: cleanName,
        vendor: vendor.trim() || undefined,
        kind,
        reference: reference.trim() || undefined,
        coverage: coverage.trim() || undefined,
        startDay,
        endDay,
        noticeDays: parsedNotice,
        autoRenews,
        costMinor,
        currency: costMinor !== undefined ? code : undefined,
        billing: billing || undefined,
        notes: notes.trim() || undefined,
      };
      if (contractId) {
        await update({ contractId, ...fields });
        router.back();
      } else {
        const created = await create(fields);
        router.replace(routes.contract(created.contractId));
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader
        title={contractId ? "Edit contract" : "Add contract"}
        confirm="Save"
        busy={busy}
        disabled={!name.trim()}
        onConfirm={() => void save()}
      />
      <FormScreen>
        <ErrorNote message={error} />
        <Section title="Contract">
          <Field label="Name" placeholder="Dell ProSupport Plus" defaultValue={name} onChangeText={setName} />
          <Field label="Vendor" placeholder="Vendor" defaultValue={vendor} onChangeText={setVendor} />
          <Picker selectedValue={kind} onValueChange={(value) => setKind(value as ContractKind)}>
            {CONTRACT_KINDS.map((value) => (
              <Picker.Item key={value} label={`Type: ${CONTRACT_KIND_LABELS[value]}`} value={value} />
            ))}
          </Picker>
          <Field label="Contract number" placeholder="Optional" defaultValue={reference} autoCapitalize="characters" onChangeText={setReference} />
          <Field label="Coverage" placeholder="Covered hardware, sites, or SLA scope" defaultValue={coverage} multiline onChangeText={setCoverage} />
        </Section>

        <Section title="Dates and renewal">
          <DateRow title="Starts" value={startDate} onChange={setStartDate} />
          <DateRow title="Ends" value={endDate} onChange={setEndDate} />
          <Field label="Notice period (days)" placeholder="30" defaultValue={noticeDays} keyboardType="number-pad" onChangeText={setNoticeDays} />
          <Switch label="Renews automatically" value={autoRenews} onValueChange={setAutoRenews} />
          <SectionFooter>
            <Note>The weekly Renewals due alert counts down to the end date minus the notice period.</Note>
          </SectionFooter>
        </Section>

        <Section title="Cost">
          <Row spacing={8} alignment="center">
            <Field label="Cost" placeholder="0.00" defaultValue={cost} keyboardType="decimal-pad" onChangeText={setCost} />
            <Field placeholder="USD" defaultValue={currency} autoCapitalize="characters" maxLength={3} onChangeText={setCurrency} />
          </Row>
          <Picker selectedValue={billing} onValueChange={(value) => setBilling(value as LicenseBilling | "")}>
            <Picker.Item label="Billed: Not set" value="" />
            {LICENSE_BILLING.map((value) => (
              <Picker.Item key={value} label={`Billed: ${LICENSE_BILLING_LABELS[value]}`} value={value} />
            ))}
          </Picker>
        </Section>

        <Section title="Notes">
          <Field placeholder="Notes" defaultValue={notes} multiline onChangeText={setNotes} />
        </Section>
      </FormScreen>
    </>
  );
}
