import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { SHIPMENT_STATUSES, SHIPMENT_STATUS_LABELS, type ShipmentStatus } from "@itam/shared";
import { Picker } from "@expo/ui";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Linking } from "react-native";
import { ActionRow, Field, FormScreen, InfoRow, Loading, Message, NavRow, PrimaryButton, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDateTime } from "~/lib/format";
import { routes } from "~/lib/routes";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function ShipmentDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const shipmentId = id as Id<"shipments">;
  const router = useRouter();
  const { busy, run } = useRun();

  const data = useLive(api.shipments.get, { shipmentId });
  const updateStatus = useMutation(api.shipments.updateStatus);
  const removeShipment = useMutation(api.shipments.remove);

  const [status, setStatus] = useState<ShipmentStatus>("packed");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [formKey, setFormKey] = useState(0);

  useEffect(() => {
    if (!data.data) return;
    setStatus(data.data.shipment.status);
    setTrackingNumber(data.data.shipment.trackingNumber ?? "");
    setFormKey((k) => k + 1);
  }, [data.data]);

  if (data.status === "loading" && !data.data) return <Loading />;
  if (data.status === "error") return <Message icon="warning" title="Couldn't load shipment" message={data.error} />;
  const { shipment, assets, stockLines, canManage } = data.data;

  return (
    <>
      <Stack.Screen options={{ title: shipment.recipientName }} />
      <FormScreen>
        <Section title="Details">
          <InfoRow label="Status" value={shipment.statusLabel} />
          <InfoRow label="Direction" value={shipment.directionLabel} />
          <InfoRow label="Carrier" value={shipment.carrierLabel} />
          {shipment.trackingNumber ? <InfoRow label="Tracking" value={shipment.trackingNumber} /> : null}
          {shipment.recipientAddress ? <InfoRow label="Address" value={shipment.recipientAddress} /> : null}
          {shipment.shippedAt ? <InfoRow label="Shipped" value={formatDateTime(shipment.shippedAt)} /> : null}
          {shipment.deliveredAt ? <InfoRow label="Delivered" value={formatDateTime(shipment.deliveredAt)} /> : null}
          {shipment.notes ? <InfoRow label="Notes" value={shipment.notes} /> : null}
          {shipment.resolvedTrackingUrl ? (
            <ActionRow
              icon="link"
              label="Open carrier tracking"
              onPress={() => void Linking.openURL(shipment.resolvedTrackingUrl!)}
            />
          ) : null}
        </Section>

        {canManage ? (
          <Section title="Update tracking">
            <Picker selectedValue={status} onValueChange={(v) => setStatus(v as ShipmentStatus)}>
              {SHIPMENT_STATUSES.map((s) => (
                <Picker.Item key={s} label={`Stage: ${SHIPMENT_STATUS_LABELS[s]}`} value={s} />
              ))}
            </Picker>
            <Field
              key={`trk-${formKey}`}
              label="Tracking number"
              defaultValue={trackingNumber}
              onChangeText={setTrackingNumber}
            />
            <PrimaryButton
              label="Save update"
              disabled={busy}
              onPress={() =>
                void run(
                  () => updateStatus({ shipmentId: shipment.id, status, trackingNumber: trackingNumber.trim() }),
                  "Couldn't update shipment",
                )
              }
            />
            {shipment.status === "draft" || shipment.status === "cancelled" ? (
              <ActionRow
                icon="trash"
                label="Delete shipment"
                destructive
                disabled={busy}
                onPress={() =>
                  Alert.alert("Delete shipment?", "This removes the draft or cancelled shipment.", [
                    { text: "Cancel", style: "cancel" },
                    {
                      text: "Delete",
                      style: "destructive",
                      onPress: () =>
                        void run(async () => {
                          await removeShipment({ shipmentId: shipment.id });
                          router.back();
                        }),
                    },
                  ])
                }
              />
            ) : null}
          </Section>
        ) : null}

        {assets.length > 0 ? (
          <Section title={`Assets (${assets.length})`}>
            {assets.map((asset) => (
              <NavRow
                key={asset.id}
                icon="assets"
                title={`${asset.assetTag} · ${asset.name}`}
                value={asset.status}
                onPress={() => router.push(routes.asset(asset.id))}
              />
            ))}
          </Section>
        ) : null}

        {stockLines.length > 0 ? (
          <Section title={`Stock items (${stockLines.length})`}>
            {stockLines.map((line) => (
              <NavRow
                key={line.stockItemId}
                icon="inventory"
                title={`${line.sku} · ${line.name}`}
                value={`${line.quantity} ${line.unit}`}
                onPress={() => router.push(routes.stock(line.stockItemId))}
              />
            ))}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
