import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  SHIPMENT_CARRIERS,
  SHIPMENT_CARRIER_LABELS,
  SHIPMENT_DIRECTIONS,
  SHIPMENT_DIRECTION_LABELS,
  type ShipmentCarrier,
  type ShipmentDirection,
} from "@itam/shared";
import { Picker } from "@expo/ui";
import { useState } from "react";
import { Alert } from "react-native";
import { HeaderButton } from "~/components/header";
import { ActionRow, EmptyState, Field, FormScreen, InfoRow, Loading, Message, NavRow, PrimaryButton, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, whole } from "~/lib/format";
import { awaitPick } from "~/lib/pick-bus";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useIsSelected, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function ShipmentsScreen() {
  const { can } = useSession();
  const theme = useTheme();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const { busy, run } = useRun();

  const [creating, setCreating] = useState(false);
  const [direction, setDirection] = useState<ShipmentDirection>("outbound_deployment");
  const [carrier, setCarrier] = useState<ShipmentCarrier>("ups");
  const [recipientName, setRecipientName] = useState("");
  const [recipientAddress, setRecipientAddress] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [assetIds, setAssetIds] = useState<Array<{ id: Id<"assets">; label: string }>>([]);

  const data = useLive(api.shipments.list, can("assets.read") ? {} : "skip");
  const createShipment = useMutation(api.shipments.create);

  if (!can("assets.read")) {
    return (
      <>
        <ScreenOptions options={{ title: "Shipments" }} />
        <Message icon="lock" title="Access required" message="Viewing shipments requires asset read permission." />
      </>
    );
  }

  async function addAsset() {
    const picked = await awaitPick(() => router.push("/asset-picker"));
    if (!picked) return;
    setAssetIds((prev) =>
      prev.some((a) => a.id === picked.id) ? prev : [...prev, { id: picked.id as Id<"assets">, label: picked.name }],
    );
  }

  function submit() {
    if (!recipientName.trim()) {
      Alert.alert("Missing recipient", "Enter who this shipment is going to.");
      return;
    }
    void run(async () => {
      const res = await createShipment({
        direction,
        status: "packed",
        carrier,
        recipientName: recipientName.trim(),
        recipientAddress: recipientAddress.trim() || undefined,
        trackingNumber: trackingNumber.trim() || undefined,
        assetIds: assetIds.map((a) => a.id),
      });
      setRecipientName("");
      setRecipientAddress("");
      setTrackingNumber("");
      setAssetIds([]);
      setCreating(false);
      router.push(routes.shipment(res.shipmentId));
    }, "Couldn't create shipment");
  }

  const rows = data.data?.shipments ?? [];

  return (
    <>
      <ScreenOptions
        options={{ title: "Shipments" }}
        columnRight={
          data.data?.canManage
            ? () => <HeaderButton icon={creating ? "close" : "add"} label={creating ? "Close" : "New"} onPress={() => setCreating((v) => !v)} />
            : undefined
        }
      />
      {data.status === "loading" && !data.data ? (
        <Loading />
      ) : data.status === "error" ? (
        <Message icon="warning" title="Couldn't load shipments" message={data.error} />
      ) : (
        <FormScreen>
          <Section>
            <InfoRow label="Open shipments" value={whole(data.data.summary.open)} />
            <InfoRow label="In transit" value={whole(data.data.summary.inTransit)} />
            <InfoRow label="Delivered" value={whole(data.data.summary.delivered)} />
            {data.data.summary.exception > 0 ? (
              <InfoRow label="Exceptions" value={whole(data.data.summary.exception)} />
            ) : null}
            {data.data.canManage ? (
              <ActionRow
                icon={creating ? "close" : "add"}
                label={creating ? "Close form" : "New shipment"}
                onPress={() => setCreating((v) => !v)}
              />
            ) : null}
          </Section>

          {creating && data.data.canManage ? (
            <Section title="Create shipment">
              <Picker selectedValue={direction} onValueChange={(v) => setDirection(v as ShipmentDirection)}>
                {SHIPMENT_DIRECTIONS.map((d) => (
                  <Picker.Item key={d} label={SHIPMENT_DIRECTION_LABELS[d]} value={d} />
                ))}
              </Picker>
              <Picker selectedValue={carrier} onValueChange={(v) => setCarrier(v as ShipmentCarrier)}>
                {SHIPMENT_CARRIERS.map((c) => (
                  <Picker.Item key={c} label={`Carrier: ${SHIPMENT_CARRIER_LABELS[c]}`} value={c} />
                ))}
              </Picker>
              <Field label="Recipient name" placeholder="Employee or vendor depot" onChangeText={setRecipientName} />
              <Field label="Shipping address" placeholder="Optional" onChangeText={setRecipientAddress} />
              <Field label="Tracking number" placeholder="Optional" onChangeText={setTrackingNumber} />
              <ActionRow
                icon="add"
                label={`Add asset to box (${assetIds.length} added)`}
                onPress={() => void addAsset()}
              />
              {assetIds.map((a) => (
                <NavRow
                  key={a.id}
                  icon="assets"
                  title={a.label}
                  value="Remove"
                  onPress={() => setAssetIds((prev) => prev.filter((item) => item.id !== a.id))}
                />
              ))}
              <PrimaryButton label="Create shipment" disabled={busy} onPress={submit} />
            </Section>
          ) : null}

          <Section title={`Shipments (${rows.length})`}>
            {rows.length === 0 ? (
              <EmptyState icon="truck" title="No shipments yet" message="Track outbound deployments, vendor RMA packages, and returns." />
            ) : null}
            {rows.map((row) => (
              <NavRow
                key={row.id}
                icon={row.status === "exception" ? "warning" : "truck"}
                iconColor={row.status === "exception" ? theme.danger : undefined}
                title={row.recipientName}
                subtitle={[
                  row.directionLabel,
                  row.carrierLabel,
                  row.trackingNumber,
                  row.assetTags.length > 0 ? row.assetTags.slice(0, 2).join(", ") : null,
                  formatDate(row.createdAt),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={row.statusLabel}
                selected={isSelected(routes.shipment(row.id))}
                onPress={() => router.push(routes.shipment(row.id))}
              />
            ))}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
