import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { ENTRY_STATUS_LABELS, type EntryStatus } from "@itam/shared";
import { Text } from "@expo/ui";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Alert, Linking } from "react-native";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { preparePhoto, uploadToSignedUrl } from "~/lib/files";
import { formatDay, formatMoney } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

const leg = (place: string, value: number | undefined, unit: string) => (value == null ? place : `${place} (${Math.round(value * 10) / 10} ${unit})`);

export default function TripDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const tripId = id as Id<"mileageTrips">;
  const router = useRouter();
  const theme = useTheme();
  const { busy, run } = useRun();
  const detail = useLive(api.mileage.get, { tripId });
  const decide = useMutation(api.mileage.decide);
  const remove = useMutation(api.mileage.remove);
  const uploadUrl = useMutation(api.mileage.uploadUrl);
  const recordFile = useMutation(api.mileage.recordFile);
  const removeFile = useMutation(api.mileage.removeFile);
  if (detail.status === "loading") return <Loading />;
  if (detail.status === "error") return <Message icon="warning" title="Couldn't load" message={detail.error} />;
  const { trip, attachments, can } = detail.data;

  async function addPhotos() {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    const picked = permission.granted
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 4, quality: 0.9 });
    if (picked.canceled) return;
    await run(async () => {
      for (const [index, image] of picked.assets.entries()) {
        const uri = await preparePhoto(image.uri, image.width, image.height);
        const { uploadUrl: url } = await uploadUrl({ tripId, kind: "photo" });
        const storageId = await uploadToSignedUrl(url, uri, "image/jpeg");
        await recordFile({ tripId, kind: "photo", storageId, fileName: `trip-${Date.now()}-${index + 1}.jpg`, contentType: "image/jpeg" });
      }
    }, "Photo not added");
  }

  async function addPdfReceipt() {
    const picked = await DocumentPicker.getDocumentAsync({
      type: ["application/pdf", "image/*"],
      copyToCacheDirectory: true,
    });
    if (picked.canceled || !picked.assets[0]) return;
    const f = picked.assets[0];
    const mime = f.mimeType ?? "application/pdf";
    await run(async () => {
      const { uploadUrl: url } = await uploadUrl({ tripId, kind: "receipt" });
      const storageId = await uploadToSignedUrl(url, f.uri, mime);
      await recordFile({
        tripId,
        kind: "receipt",
        storageId,
        fileName: f.name,
        contentType: mime,
      });
    }, "Receipt not added");
  }

  return (
    <>
      <Stack.Screen options={{ title: trip.purpose, headerLargeTitle: false }} />
      {can.edit ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={toolbarIcons.edit()}
            accessibilityLabel="Edit trip"
            onPress={() => router.push(routes.tripForm(tripId))}
          />
        </Stack.Toolbar>
      ) : null}
      <FormScreen>
        <Section>
          <InfoRow label={ENTRY_STATUS_LABELS[trip.status as EntryStatus]} value={formatDay(trip.day)} />
          <InfoRow label="Driver" value={trip.driverName} />
          <InfoRow label="Distance" value={`${Math.round(trip.distance * 10) / 10} ${trip.unit}${trip.roundTrip ? " (round trip)" : ""}`} />
          {trip.odometerStart != null && trip.odometerEnd != null ? <InfoRow label="Odometer" value={`${trip.odometerStart} → ${trip.odometerEnd}`} /> : null}
          {trip.from ? <InfoRow label="From" value={trip.from} /> : null}
          {(trip.stops ?? []).map((stop, index) => (
            <InfoRow key={index} label={`Stop ${index + 1}`} value={leg(stop.name, trip.legDistances?.[index], trip.unit)} />
          ))}
          {trip.to ? <InfoRow label="To" value={leg(trip.to, trip.legDistances?.[trip.stops?.length ?? 0], trip.unit)} /> : null}
          <InfoRow
            label="Reimbursement"
            value={trip.reimbursementMinor != null && trip.currency ? formatMoney(trip.reimbursementMinor, trip.currency) : "No rate for this day"}
          />
          {trip.expenseMinor != null && trip.expenseCurrency ? <InfoRow label="Tolls and parking" value={formatMoney(trip.expenseMinor, trip.expenseCurrency)} /> : null}
          {trip.projectId ? <NavRow title="Project" value={trip.projectName ?? "Project"} onPress={() => router.push(routes.project(trip.projectId!))} /> : null}
          {trip.vehicleName ? <InfoRow label="Vehicle" value={trip.vehicleName} /> : null}
          {trip.notes ? <Text textStyle={{ color: theme.text }}>{trip.notes}</Text> : null}
          {trip.status === "rejected" && trip.rejectReason ? <NavRow icon="cancel" iconColor={theme.danger} title={`Rejected: ${trip.rejectReason}`} /> : null}
        </Section>
        <Section title="Photos and receipts">
          {attachments.map((file) => (
            <NavRow
              key={file.id}
              icon={file.kind === "photo" ? "photo" : "document"}
              title={file.fileName}
              onPress={
                can.edit
                  ? () =>
                      Alert.alert(file.fileName, undefined, [
                        ...(file.url ? [{ text: "Open", onPress: () => void Linking.openURL(file.url!) }] : []),
                        {
                          text: "Remove",
                          style: "destructive" as const,
                          onPress: () => void run(() => removeFile({ attachmentId: file.id })),
                        },
                        { text: "Cancel", style: "cancel" as const },
                      ])
                  : file.url
                    ? () => void Linking.openURL(file.url!)
                    : undefined
              }
            />
          ))}
          {can.edit ? (
            <>
              <ActionRow icon="camera" label={busy ? "Uploading…" : "Add odometer or receipt photo"} disabled={busy} onPress={() => void addPhotos()} />
              <ActionRow icon="upload" label="Attach PDF receipt" disabled={busy} onPress={() => void addPdfReceipt()} />
            </>
          ) : null}
        </Section>
        {can.edit ? (
          <Section>
            <ActionRow icon="edit" label="Edit trip" onPress={() => router.push(routes.tripForm(tripId))} />
          </Section>
        ) : null}
        {can.submit ? (
          <Section>
            <ActionRow icon="upload" label="Submit for approval" onPress={() => void run(() => decide({ tripIds: [tripId], decision: "submit" }))} />
          </Section>
        ) : null}
        {can.edit ? (
          <Section>
            <ActionRow
              label="Delete trip"
              destructive
              onPress={() =>
                Alert.alert("Delete this trip?", undefined, [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Delete",
                    style: "destructive",
                    onPress: () =>
                      void run(async () => {
                        await remove({ tripId });
                        router.back();
                      }),
                  },
                ])
              }
            />
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
