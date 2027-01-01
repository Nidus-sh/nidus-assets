import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Picker } from "@expo/ui";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { DateRow } from "~/components/date-row";
import { SheetHeader } from "~/components/sheet";
import { ErrorNote, Field, FormScreen, Loading, Section } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { dayString, parseDay } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";

export default function VehicleFormSheet() {
  const { vehicleId } = useLocalSearchParams<{ vehicleId?: string }>();
  const existing = useLive(api.vehicles.get, vehicleId ? { vehicleId: vehicleId as Id<"vehicles"> } : "skip");
  if (vehicleId && !existing.data) return <Loading />;
  return <Form vehicleId={vehicleId as Id<"vehicles"> | undefined} current={existing.data?.vehicle ?? null} />;
}

type Current = NonNullable<ReturnType<typeof useLive<typeof api.vehicles.get>>["data"]>["vehicle"];

function Form({ vehicleId, current }: { vehicleId?: Id<"vehicles">; current: Current | null }) {
  const router = useRouter();
  const { access, can, modules } = useSession();
  const saveVehicle = useMutation(api.vehicles.save);
  const canManage = can("timesheets.approve");

  const [name, setName] = useState(current?.name ?? "");
  const [ownership, setOwnership] = useState<"company" | "personal">(
    current?.ownership ?? (canManage ? "company" : "personal"),
  );
  const [plate, setPlate] = useState(current?.plate ?? "");
  const [make, setMake] = useState(current?.make ?? "");
  const [model, setModel] = useState(current?.model ?? "");
  const [year, setYear] = useState(current?.year != null ? String(current.year) : "");
  const [odometer, setOdometer] = useState(current?.odometer != null ? String(current.odometer) : "");
  const [unit, setUnit] = useState<"mi" | "km">(current?.unit ?? ((modules?.distanceUnit as "mi" | "km") ?? "mi"));
  const [intervalDist, setIntervalDist] = useState(
    current?.serviceIntervalDistance != null ? String(current.serviceIntervalDistance) : "",
  );
  const [intervalMonths, setIntervalMonths] = useState(
    current?.serviceIntervalMonths != null ? String(current.serviceIntervalMonths) : "",
  );
  const [lastOdo, setLastOdo] = useState(
    current?.lastServiceOdometer != null ? String(current.lastServiceOdometer) : "",
  );
  const [lastDay, setLastDay] = useState<Date | null>(parseDay(current?.lastServiceDay));
  const [notes, setNotes] = useState(current?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const optInt = (raw: string) => {
    const t = raw.trim();
    if (!t) return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? Math.round(n) : undefined;
  };

  async function submit() {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await saveVehicle({
        vehicleId,
        name: name.trim(),
        ownership: canManage ? ownership : "personal",
        driverUserId:
          !canManage && access?.user?.id
            ? (access.user.id as Id<"users">)
            : current?.driverUserId ?? undefined,
        plate: plate.trim() || undefined,
        make: make.trim() || undefined,
        model: model.trim() || undefined,
        year: optInt(year),
        odometer: optInt(odometer),
        unit,
        serviceIntervalDistance: optInt(intervalDist),
        serviceIntervalMonths: optInt(intervalMonths),
        lastServiceOdometer: optInt(lastOdo),
        lastServiceDay: lastDay ? dayString(lastDay) : undefined,
        notes: notes.trim() || undefined,
      });
      if (!vehicleId) {
        router.replace(routes.vehicle(saved.vehicleId));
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
        title={vehicleId ? "Edit vehicle" : "Add vehicle"}
        confirm="Save"
        disabled={!name.trim()}
        busy={busy}
        onConfirm={() => void submit()}
      />
      <FormScreen>
        <Section title="Vehicle">
          <Field label="Name" placeholder="e.g. Van #2 or Personal Civic" defaultValue={name} onChangeText={setName} />
          {canManage ? (
            <Picker selectedValue={ownership} onValueChange={(v) => setOwnership(v as "company" | "personal")}>
              <Picker.Item label="Company fleet" value="company" />
              <Picker.Item label="Personal vehicle" value="personal" />
            </Picker>
          ) : null}
          <Field label="Plate" placeholder="Optional" defaultValue={plate} autoCapitalize="characters" onChangeText={setPlate} />
          <Field label="Make" placeholder="e.g. Ford" defaultValue={make} onChangeText={setMake} />
          <Field label="Model" placeholder="e.g. Transit" defaultValue={model} onChangeText={setModel} />
          <Field label="Year" placeholder="e.g. 2025" defaultValue={year} keyboardType="number-pad" onChangeText={setYear} />
          <Field label="Odometer" placeholder="Current reading" defaultValue={odometer} keyboardType="number-pad" onChangeText={setOdometer} />
          <Picker selectedValue={unit} onValueChange={(v) => setUnit(v as "mi" | "km")}>
            <Picker.Item label="Unit: Miles (mi)" value="mi" />
            <Picker.Item label="Unit: Kilometers (km)" value="km" />
          </Picker>
        </Section>

        <Section title="Service reminders">
          <Field
            label={`Every (${unit})`}
            placeholder="e.g. 5000"
            defaultValue={intervalDist}
            keyboardType="number-pad"
            onChangeText={setIntervalDist}
          />
          <Field
            label="Every (months)"
            placeholder="e.g. 6"
            defaultValue={intervalMonths}
            keyboardType="number-pad"
            onChangeText={setIntervalMonths}
          />
          <Field
            label={`Last service (${unit})`}
            placeholder="Optional"
            defaultValue={lastOdo}
            keyboardType="number-pad"
            onChangeText={setLastOdo}
          />
          <DateRow title="Last service date" value={lastDay} onChange={setLastDay} />
        </Section>

        <Section title="Notes">
          <Field placeholder="VIN, fleet card, parking spot…" defaultValue={notes} multiline onChangeText={setNotes} />
        </Section>

        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
