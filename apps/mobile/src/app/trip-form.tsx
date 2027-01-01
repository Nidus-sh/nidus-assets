import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Picker, Switch } from "@expo/ui";
import { useAction, useConvex } from "convex/react";
import * as ImagePicker from "expo-image-picker";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "react-native";
import { DateRow } from "~/components/date-row";
import { GpsTripSection } from "~/components/gps-trip";
import { ProjectPicker } from "~/components/pickers";
import { HeaderTextButton } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, Loading, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { addDraft, isOffline } from "~/lib/drafts";
import { errorMessage, useLive } from "~/lib/data";
import { preparePhoto, uploadToSignedUrl } from "~/lib/files";
import { dayString, minorToInput, parseDay } from "~/lib/format";
import { awaitPick } from "~/lib/pick-bus";
import { useSession } from "~/lib/session";
import { distanceIn, MAX_STOPS, type PlaceDraft, useTrips } from "~/lib/trips";

type Measure = "distance" | "odometer" | "gps";
type Stop = { id: string; place: PlaceDraft; leg: string };
const EMPTY: PlaceDraft = { name: "" };
const number = (text: string) => {
  const value = Number(text.trim().replace(",", "."));
  return text.trim() && Number.isFinite(value) ? value : null;
};
const placeSubtitle = (place: PlaceDraft) => (place.address && place.address !== place.name ? place.address : undefined);
/** A short label for the leg that ends at this place. */
const legLabel = (place: PlaceDraft, fallback: string) => {
  const name = place.name.trim() || fallback;
  return `To ${name.length > 18 ? `${name.slice(0, 17)}…` : name}`;
};
const savedText = (place: PlaceDraft) => (place.address?.trim() || place.name.trim()).slice(0, 200) || undefined;

/** Log a trip: typed distance, per-leg distances, odometer readings, or a GPS-tracked drive. */
export default function TripFormSheet() {
  const params = useLocalSearchParams<{ projectId?: string; tripId?: string }>();
  const editingTripId = params.tripId ? (params.tripId as Id<"mileageTrips">) : null;
  const existingTrip = useLive(api.mileage.get, editingTripId ? { tripId: editingTripId } : "skip");
  if (editingTripId && !existingTrip.data) return <Loading />;
  return (
    <TripFormBody
      params={params}
      editingTripId={editingTripId}
      existing={existingTrip.data?.trip ?? null}
    />
  );
}

type ExistingTrip = NonNullable<ReturnType<typeof useLive<typeof api.mileage.get>>["data"]>["trip"];

function TripFormBody({
  params,
  editingTripId,
  existing,
}: {
  params: { projectId?: string; tripId?: string };
  editingTripId: Id<"mileageTrips"> | null;
  existing: ExistingTrip | null;
}) {
  const router = useRouter();
  const convex = useConvex();
  const { modules, draftAccount } = useSession();
  const trip = useTrips();
  const config = useLive(api.mileage.config, {});
  const vehicles = useLive(api.vehicles.list, config.data?.vehicles ? {} : "skip");
  const drivingDistance = useAction(api.mileageRoute.drivingDistance);
  const tracked = !editingTripId && (trip.active || trip.phase === "stopped");

  const initialMeasure: Measure = existing
    ? existing.odometerStart != null && existing.odometerEnd != null
      ? "odometer"
      : "distance"
    : tracked
      ? "gps"
      : "distance";
  const existingOneWay = existing
    ? existing.roundTrip
      ? Math.round((existing.distance / 2) * 10) / 10
      : existing.distance
    : null;

  const [day, setDay] = useState<Date | null>(existing ? parseDay(existing.day) : new Date());
  const [purpose, setPurpose] = useState(existing?.purpose ?? "");
  const [projectId, setProjectId] = useState<string | null>(
    existing?.projectId ?? params.projectId ?? (tracked ? trip.projectId : null),
  );
  const [vehicleId, setVehicleId] = useState(existing?.vehicleId ?? "");
  const [from, setFrom] = useState<PlaceDraft>(
    existing?.from ? { name: existing.from, locationId: existing.fromLocationId ?? null } : EMPTY,
  );
  const [to, setTo] = useState<PlaceDraft>(
    existing?.to ? { name: existing.to, locationId: existing.toLocationId ?? null } : EMPTY,
  );
  const [stops, setStops] = useState<Stop[]>(() =>
    (existing?.stops ?? []).map((s, idx) => ({
      id: `stop-${idx}`,
      place: { name: s.name, locationId: s.locationId ?? null },
      leg: existing?.legDistances?.[idx] != null ? String(existing.legDistances[idx]) : "",
    })),
  );
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [lastLeg, setLastLeg] = useState(
    existing?.stops?.length && existing.legDistances?.[existing.stops.length] != null
      ? String(existing.legDistances[existing.stops.length])
      : "",
  );
  const [measure, setMeasure] = useState<Measure>(initialMeasure);
  const [distance, setDistance] = useState(
    existingOneWay != null && !(existing?.stops?.length) ? String(existingOneWay) : "",
  );
  const [odometerStart, setOdometerStart] = useState(
    existing?.odometerStart != null ? String(existing.odometerStart) : "",
  );
  const [odometerEnd, setOdometerEnd] = useState(
    existing?.odometerEnd != null ? String(existing.odometerEnd) : "",
  );
  const [roundTrip, setRoundTrip] = useState(existing?.roundTrip ?? false);
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [tolls, setTolls] = useState(minorToInput(existing?.expenseMinor));
  const [photos, setPhotos] = useState<string[]>([]);
  const savedProgress = useRef<{ tripId?: string; photosDone: number }>({ photosDone: 0 });
  const [calculating, setCalculating] = useState(false);
  const [calculated, setCalculated] = useState<string[] | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unit = ((vehicles.data?.vehicles ?? []).find((v) => v.id === vehicleId)?.unit ?? config.data?.unit ?? modules?.distanceUnit ?? "mi") as "mi" | "km";
  const perLeg = measure === "distance" && stops.length > 0;
  const fields = perLeg ? [...stops.map((s) => s.leg), lastLeg] : [distance];
  const legs = useMemo(() => {
    const values = [...stops.map((s) => s.leg), lastLeg].map(number);
    return values.every((v) => (v ?? 0) > 0) ? (values as number[]) : null;
  }, [stops, lastLeg]);
  const gpsDistance = measure === "gps" && trip.phase === "stopped" ? Math.round(distanceIn(unit) * 10) / 10 || null : null;
  const oneWay =
    measure === "gps"
      ? gpsDistance
      : measure === "odometer"
        ? (() => {
            const start = number(odometerStart);
            const end = number(odometerEnd);
            return start != null && end != null && end > start ? end - start : null;
          })()
        : perLeg
          ? (legs?.reduce((a, b) => a + b, 0) ?? null)
          : number(distance);
  const counted = oneWay && oneWay > 0 ? (roundTrip ? oneWay * 2 : oneWay) : null;
  const calculatedUnchanged = measure === "distance" && !!calculated && calculated.join("|") === fields.join("|");
  const canSave = !!purpose.trim() && counted != null && !busy && !trip.active && stops.every((s) => s.place.name.trim()) && (!config.data?.entriesNeedProject || !!projectId);

  // A tracked trip fills in its places as they resolve.
  useEffect(() => {
    if (measure !== "gps") return;
    let changed = false;
    if (!from.name && trip.origin?.place) {
      setFrom(trip.origin.place);
      changed = true;
    }
    const next = [...stops];
    for (const point of trip.stops) {
      const existing = next.find((s) => s.id === point.id);
      if (existing) {
        if (!existing.place.name && point.place) {
          existing.place = point.place;
          changed = true;
        }
      } else if (!removed.has(point.id) && next.length < MAX_STOPS) {
        next.push({ id: point.id, place: point.place ?? EMPTY, leg: "" });
        changed = true;
      }
    }
    if (changed) setStops(next);
    if (!to.name && trip.phase === "stopped" && trip.destination?.place) {
      setTo(trip.destination.place);
      changed = true;
    }
    if (changed) setFormKey((key) => key + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measure, trip.origin, trip.stops, trip.destination, trip.phase]);

  useEffect(() => {
    trip.setFormOpen?.(true);
    return () => trip.setFormOpen?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function choosePlace(title: string, current: PlaceDraft, set: (place: PlaceDraft) => void, clearLabel?: string) {
    const picked = await awaitPick(() =>
      router.push({
        pathname: "/place-search",
        params: { title, current: current.locationId ? "" : (current.address ?? current.name), clearable: clearLabel ? "1" : "0", clearLabel: clearLabel ?? "" },
      }),
    );
    if (!picked) return;
    set(picked.cleared ? EMPTY : { name: picked.name, address: picked.address ?? null, locationId: picked.locationId ?? null });
    setFormKey((key) => key + 1);
  }

  async function calculate() {
    const route = [from, ...stops.map((s) => s.place), to];
    if (route.some((p) => !p.name.trim()) || calculating) return;
    setCalculating(true);
    setError(null);
    try {
      const result = await drivingDistance({
        places: route.map((p) => (p.locationId ? { locationId: p.locationId as Id<"locations"> } : { text: savedText(p) })),
      });
      if (!result.ok) throw new Error(result.message);
      const factor = result.unit === unit ? 1 : unit === "km" ? 1.609344 : 1 / 1.609344;
      const text = result.legs.map((value) => String(Math.round(value * factor * 10) / 10));
      if (stops.length) {
        setStops((rows) => rows.map((row, i) => ({ ...row, leg: text[i] ?? row.leg })));
        setLastLeg(text[stops.length] ?? "");
        setCalculated(text);
      } else {
        setDistance(text[0] ?? "");
        setCalculated([text[0] ?? ""]);
      }
      setFormKey((key) => key + 1);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setCalculating(false);
    }
  }

  async function pickTripPhotos(fromCamera: boolean) {
    const remaining = Math.max(1, 4 - photos.length);
    if (fromCamera) {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert("Camera access is off", "Turn on Camera for Nidus in Settings, or choose a photo from your library.");
        return;
      }
      const picked = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9 });
      if (picked.canceled) return;
      const prepared = await Promise.all(picked.assets.map((image) => preparePhoto(image.uri, image.width, image.height)));
      setPhotos((rows) => [...rows, ...prepared].slice(0, 4));
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsMultipleSelection: true,
      selectionLimit: remaining,
      quality: 0.9,
    });
    if (picked.canceled) return;
    const prepared = await Promise.all(picked.assets.map((image) => preparePhoto(image.uri, image.width, image.height)));
    setPhotos((rows) => [...rows, ...prepared].slice(0, 4));
  }

  function addPhotos() {
    Alert.alert("Add trip photo", undefined, [
      { text: "Take photo", onPress: () => void pickTripPhotos(true) },
      { text: "Choose from library", onPress: () => void pickTripPhotos(false) },
      { text: "Cancel", style: "cancel" },
    ]);
  }

  async function save(submit: boolean) {
    if (!day) return;
    setBusy(true);
    setError(null);
    const tollsMinor = number(tolls);
    const input = {
      day: dayString(day),
      projectId: (projectId ?? undefined) as Id<"projects"> | undefined,
      vehicleId: (vehicleId || undefined) as Id<"vehicles"> | undefined,
      fromLocationId: (from.locationId ?? undefined) as Id<"locations"> | undefined,
      fromText: from.locationId ? undefined : savedText(from),
      toLocationId: (to.locationId ?? undefined) as Id<"locations"> | undefined,
      toText: to.locationId ? undefined : savedText(to),
      stops: stops.length
        ? stops.map((s) => ({ locationId: (s.place.locationId ?? undefined) as Id<"locations"> | undefined, text: s.place.locationId ? undefined : savedText(s.place) }))
        : undefined,
      legDistances: perLeg ? (legs ?? undefined) : undefined,
      distance: measure === "gps" ? (gpsDistance ?? undefined) : measure === "odometer" || perLeg ? undefined : (number(distance) ?? undefined),
      odometerStart: measure === "odometer" ? (number(odometerStart) ?? undefined) : undefined,
      odometerEnd: measure === "odometer" ? (number(odometerEnd) ?? undefined) : undefined,
      roundTrip,
      purpose: purpose.trim(),
      notes:
        [notes.trim() || null, measure === "gps" ? "Distance tracked by GPS." : calculatedUnchanged ? "Driving distance from Apple Maps." : null].filter(Boolean).join("\n") ||
        undefined,
      expenseMinor: tollsMinor && tollsMinor > 0 ? Math.round(tollsMinor * 100) : undefined,
      submit: submit || undefined,
    };
    // How far this save got: a retry (or the offline draft) carries on instead of saving the trip twice.
    const progress = savedProgress.current;
    try {
      if (editingTripId) {
        await convex.mutation(api.mileage.update, { tripId: editingTripId, ...input } as never);
        progress.tripId = editingTripId;
      } else if (!progress.tripId) {
        const saved = await convex.mutation(api.mileage.create, input as never);
        progress.tripId = (saved as { tripId: string }).tripId;
      }
      const tripId = progress.tripId as Id<"mileageTrips">;
      for (let index = progress.photosDone; index < photos.length; index += 1) {
        const { uploadUrl } = await convex.mutation(api.mileage.uploadUrl, { tripId, kind: "photo" });
        const storageId = await uploadToSignedUrl(uploadUrl, photos[index], "image/jpeg");
        await convex.mutation(api.mileage.recordFile, { tripId, kind: "photo", storageId, fileName: `trip-${index + 1}.jpg`, contentType: "image/jpeg" });
        progress.photosDone = index + 1;
      }
      if (measure === "gps") await trip.reset();
      router.back();
    } catch (caught) {
      if (isOffline(caught) && draftAccount) {
        await addDraft("trip", draftAccount, input, photos, { tripId: progress.tripId, photosDone: progress.photosDone });
        if (measure === "gps") await trip.reset();
        Alert.alert("Saved on this device", "Nidus couldn't be reached. The trip is sent when you're back online.");
        router.back();
      } else {
        setError(errorMessage(caught));
      }
    } finally {
      setBusy(false);
    }
  }

  const cancel = () => {
    if (trip.active || (measure === "gps" && trip.phase === "stopped")) {
      Alert.alert(
        trip.active ? "The trip is still being tracked." : "This tracked trip is not saved yet.",
        trip.active
          ? "Tracking goes on, on the Lock Screen and in Mileage. When you end the trip, Nidus opens it to save."
          : "Mileage shows the tracked trip until you save or discard it.",
        [
          { text: trip.active ? "Keep tracking" : "Save it later", onPress: () => router.back() },
          {
            text: "Discard trip",
            style: "destructive",
            onPress: () => {
              void trip.reset();
              router.back();
            },
          },
          { text: "Keep editing", style: "cancel" },
        ],
      );
    } else router.back();
  };

  const saveButton = () =>
    config.data?.approvals ? (
      <HeaderTextButton
        label={busy ? "Saving…" : "Save"}
        bold
        disabled={!canSave}
        onPress={() =>
          Alert.alert("Save trip", undefined, [
            { text: "Save draft", onPress: () => void save(false) },
            { text: "Save and submit", onPress: () => void save(true) },
            { text: "Cancel", style: "cancel" },
          ])
        }
      />
    ) : (
      <HeaderTextButton label={busy ? "Saving…" : "Save"} bold disabled={!canSave} onPress={() => void save(false)} />
    );

  return (
    <>
      <Stack.Screen
        options={{
          title: editingTripId ? "Edit trip" : "Log a trip",
          headerLeft: () => <HeaderTextButton label="Cancel" onPress={cancel} />,
          headerRight: saveButton,
          gestureEnabled: !(trip.active || (measure === "gps" && trip.phase === "stopped")),
        }}
      />
      <FormScreen key={formKey}>
        <Section>
          <DateRow title="Date" value={day} onChange={setDay} optional={false} />
          <Field placeholder="What was it for?" defaultValue={purpose} onChangeText={setPurpose} />
          {config.data?.projects ? <ProjectPicker value={projectId} onChange={setProjectId} /> : null}
          {config.data?.vehicles && (vehicles.data?.vehicles.length ?? 0) > 0 ? (
            <Picker
              selectedValue={vehicleId}
              onValueChange={(value) => {
                const id = String(value);
                setVehicleId(id);
                const reading = vehicles.data?.vehicles.find((v) => v.id === id)?.odometer;
                if (reading != null && !odometerStart && measure !== "gps") {
                  setMeasure("odometer");
                  setOdometerStart(String(reading));
                  setFormKey((key) => key + 1);
                }
              }}
            >
              <Picker.Item label="No vehicle" value="" />
              {vehicles.data!.vehicles.map((v) => (
                <Picker.Item key={v.id} label={v.plate ? `${v.name} · ${v.plate}` : v.name} value={v.id} />
              ))}
            </Picker>
          ) : null}
          {config.data?.entriesNeedProject && !projectId ? (
            <SectionFooter>
              <Note>Choose a project. Your company asks for one on every trip.</Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section title="Route">
          <NavRow icon="location" title={from.name || "From"} subtitle={placeSubtitle(from)} onPress={() => void choosePlace("From", from, setFrom)} />
          {stops.map((stop, index) => (
            <NavRow
              key={stop.id}
              icon="location"
              title={stop.place.name || `Stop ${index + 1}`}
              subtitle={placeSubtitle(stop.place)}
              onPress={() =>
                void choosePlace(
                  `Stop ${index + 1}`,
                  stop.place,
                  (place) => {
                    // "Remove stop" in the place sheet comes back as an empty place.
                    if (!place.name) {
                      setRemoved((set) => new Set(set).add(stop.id));
                      setStops((rows) => rows.filter((row) => row.id !== stop.id));
                    } else setStops((rows) => rows.map((row) => (row.id === stop.id ? { ...row, place } : row)));
                  },
                  "Remove stop",
                )
              }
            />
          ))}
          <NavRow icon="flag" title={to.name || "To"} subtitle={placeSubtitle(to)} onPress={() => void choosePlace("To", to, setTo)} />
          {stops.length < MAX_STOPS ? (
            <ActionRow icon="add" label="Add stop" onPress={() => setStops((rows) => [...rows, { id: Math.random().toString(36).slice(2, 10), place: EMPTY, leg: "" }])} />
          ) : null}
          {stops.length ? (
            <SectionFooter>
              <Note>Tap a stop to change or remove it.</Note>
            </SectionFooter>
          ) : null}
        </Section>

        <Section>
          <Picker selectedValue={measure} enabled={!trip.active} onValueChange={(value) => setMeasure(value as Measure)}>
            <Picker.Item label="Measure by distance" value="distance" />
            <Picker.Item label="Measure by odometer" value="odometer" />
            <Picker.Item label="Measure by GPS" value="gps" />
          </Picker>
          {measure === "gps" ? (
            <NavRow title="Distance" value={gpsDistance ? `${gpsDistance.toFixed(1)} ${unit}` : "Track the drive below"} />
          ) : measure === "odometer" ? (
            <>
              <Field label="Odometer start" placeholder="0" textAlign="right" defaultValue={odometerStart} keyboardType="decimal-pad" onChangeText={setOdometerStart} />
              <Field label="Odometer end" placeholder="0" textAlign="right" defaultValue={odometerEnd} keyboardType="decimal-pad" onChangeText={setOdometerEnd} />
            </>
          ) : perLeg ? (
            <>
              {stops.map((stop, index) => (
                <Field
                  key={stop.id}
                  label={legLabel(stop.place, `Stop ${index + 1}`)}
                  placeholder={unit}
                  textAlign="right"
                  defaultValue={stop.leg}
                  keyboardType="decimal-pad"
                  onChangeText={(leg) => setStops((rows) => rows.map((row) => (row.id === stop.id ? { ...row, leg } : row)))}
                />
              ))}
              <Field label={legLabel(to, "To")} placeholder={unit} textAlign="right" defaultValue={lastLeg} keyboardType="decimal-pad" onChangeText={setLastLeg} />
              <NavRow title="Distance one way" value={legs ? `${Math.round(legs.reduce((a, b) => a + b, 0) * 10) / 10} ${unit}` : "Enter every leg"} />
            </>
          ) : (
            <Field label={`Distance one way (${unit})`} placeholder="0" textAlign="right" defaultValue={distance} keyboardType="decimal-pad" onChangeText={setDistance} />
          )}
          {measure === "distance" && config.data?.drivingDistance ? (
            <ActionRow
              icon="car"
              label={calculating ? "Calculating…" : "Calculate driving distance"}
              disabled={calculating || [from, ...stops.map((s) => s.place), to].some((p) => !p.name.trim())}
              onPress={() => void calculate()}
            />
          ) : null}
          <Switch label="Round trip" value={roundTrip} onValueChange={setRoundTrip} />
          <SectionFooter>
            <Note>
              {[
                perLeg ? "Enter the distance of each leg, from the place before it. They are added up." : null,
                counted ? `Counts ${Math.round(counted * 10) / 10} ${unit}.` : null,
                measure === "distance" && config.data?.drivingDistance
                  ? calculatedUnchanged
                    ? "Driving distance from Apple Maps. Check it before you save."
                    : "Pick every place to calculate the driving distance."
                  : null,
                measure === "gps" ? "GPS counts the whole drive. Turn on Round trip only if you tracked one way." : null,
              ]
                .filter(Boolean)
                .join(" ")}
            </Note>
          </SectionFooter>
        </Section>

        {measure === "gps" ? <GpsTripSection unit={unit} projectId={projectId} onSave={() => undefined} /> : null}

        <Section>
          <Field placeholder="Tolls and parking (optional)" defaultValue={tolls} keyboardType="decimal-pad" onChangeText={setTolls} />
          <Field placeholder="Notes" defaultValue={notes} multiline onChangeText={setNotes} />
          <ActionRow
            icon="camera"
            disabled={photos.length >= 4}
            label={photos.length ? `${photos.length} photo${photos.length === 1 ? "" : "s"} queued (max 4)` : "Add odometer or receipt photo"}
            onPress={addPhotos}
          />
          {photos.map((uri, idx) => (
            <ActionRow
              key={`${uri}-${idx}`}
              icon="trash"
              destructive
              label={`Remove queued photo ${idx + 1}`}
              onPress={() => setPhotos((rows) => rows.filter((_, i) => i !== idx))}
            />
          ))}
        </Section>
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
