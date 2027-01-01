import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  LICENSE_BILLING_LABELS,
  LICENSE_KIND_LABELS,
  type LicenseBilling,
  type LicenseKind,
} from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { DateRow } from "~/components/date-row";
import { SheetHeader } from "~/components/sheet";
import { ErrorNote, Field, FormScreen, Loading, Section } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { dayString, minorToInput, parseDay, parseMoneyToMinor } from "~/lib/format";
import { routes } from "~/lib/routes";

const KINDS: LicenseKind[] = ["subscription", "saas", "perpetual"];
const BILLINGS: LicenseBilling[] = ["monthly", "yearly", "one_time"];

export default function LicenseFormSheet() {
  const { licenseId } = useLocalSearchParams<{ licenseId?: string }>();
  const existing = useLive(
    api.licenses.get,
    licenseId ? { licenseId: licenseId as Id<"softwareLicenses"> } : "skip",
  );
  if (licenseId && !existing.data) return <Loading />;
  return <Form licenseId={licenseId as Id<"softwareLicenses"> | undefined} current={existing.data?.license ?? null} />;
}

type Current = NonNullable<ReturnType<typeof useLive<typeof api.licenses.get>>["data"]>["license"];

function Form({ licenseId, current }: { licenseId?: Id<"softwareLicenses">; current: Current | null }) {
  const router = useRouter();
  const create = useMutation(api.licenses.create);
  const update = useMutation(api.licenses.update);

  const [name, setName] = useState(current?.name ?? "");
  const [vendor, setVendor] = useState(current?.vendor ?? "");
  const [kind, setKind] = useState<LicenseKind>(current?.kind ?? "subscription");
  const [seatsText, setSeatsText] = useState(current?.seats != null ? String(current.seats) : "");
  const [costText, setCostText] = useState(minorToInput(current?.costMinor));
  const [currency, setCurrency] = useState(current?.currency ?? "USD");
  const [billing, setBilling] = useState<LicenseBilling>(current?.billing ?? "yearly");
  const [renewalDate, setRenewalDate] = useState<Date | null>(parseDay(current?.renewalDay));
  const [autoRenews, setAutoRenews] = useState(current?.autoRenews ?? true);
  const [notes, setNotes] = useState(current?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (kind === "perpetual" && !current) {
      setBilling("one_time");
      setAutoRenews(false);
    }
  }, [kind, current]);

  async function save() {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const trimmedSeats = seatsText.trim();
      const seats = trimmedSeats ? Math.max(1, Math.round(Number(trimmedSeats))) : undefined;
      if (trimmedSeats && (!Number.isFinite(Number(trimmedSeats)) || Number(trimmedSeats) < 1)) {
        throw new Error("Seats must be a positive whole number, or blank for unlimited.");
      }
      const costMinor = costText.trim() ? parseMoneyToMinor(costText) : null;
      if (costText.trim() && (costMinor === null || costMinor < 0)) {
        throw new Error("Enter a valid cost amount.");
      }
      const cur = currency.trim().toUpperCase() || "USD";
      const payload = {
        name: name.trim(),
        vendor: vendor.trim() || undefined,
        kind,
        seats,
        costMinor: costMinor ?? undefined,
        currency: costMinor !== null ? cur : undefined,
        billing: costMinor !== null ? billing : undefined,
        renewalDay: renewalDate ? dayString(renewalDate) : "",
        autoRenews,
        notes: notes.trim() || undefined,
      };
      if (licenseId) {
        await update({ licenseId, ...payload });
      } else {
        const created = await create(payload);
        router.replace(routes.license(created.licenseId));
        return;
      }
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
        title={licenseId ? "Edit license" : "New license"}
        confirm={licenseId ? "Save" : "Create"}
        disabled={!name.trim()}
        busy={busy}
        onConfirm={() => void save()}
      />
      <FormScreen>
        <Section title="Software">
          <Field label="Name" placeholder="e.g. Microsoft 365 Business Premium" defaultValue={name} onChangeText={setName} />
          <Field label="Vendor" placeholder="e.g. Microsoft" defaultValue={vendor} onChangeText={setVendor} />
          <Picker selectedValue={kind} onValueChange={(v) => setKind(v as LicenseKind)}>
            {KINDS.map((k) => (
              <Picker.Item key={k} label={`Type: ${LICENSE_KIND_LABELS[k]}`} value={k} />
            ))}
          </Picker>
          <Field
            label="Seats"
            placeholder="Unlimited"
            defaultValue={seatsText}
            keyboardType="number-pad"
            onChangeText={setSeatsText}
          />
        </Section>

        <Section title="Billing & renewal">
          <Field
            label="Total cost"
            placeholder="0.00"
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
          <Picker selectedValue={billing} onValueChange={(v) => setBilling(v as LicenseBilling)}>
            {BILLINGS.map((b) => (
              <Picker.Item key={b} label={`Billing: ${LICENSE_BILLING_LABELS[b]}`} value={b} />
            ))}
          </Picker>
          <DateRow title="Renewal date" value={renewalDate} onChange={setRenewalDate} />
          <Switch label="Auto-renews" value={autoRenews} onValueChange={setAutoRenews} />
        </Section>

        <Section title="Notes">
          <Field placeholder="License key reference, procurement notes…" defaultValue={notes} multiline onChangeText={setNotes} />
        </Section>

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
