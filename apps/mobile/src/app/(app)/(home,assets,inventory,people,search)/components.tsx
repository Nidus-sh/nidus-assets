import { api } from "@itam/convex/api";
import {
  COMPONENT_CATEGORIES,
  COMPONENT_CATEGORY_LABELS,
  type ComponentCategory,
} from "@itam/shared";
import { Picker } from "@expo/ui";
import { useState } from "react";
import { Alert } from "react-native";
import { HeaderButton } from "~/components/header";
import { ActionRow, EmptyState, Field, FormScreen, InfoRow, Loading, Message, NavRow, PrimaryButton, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatMoney, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useIsSelected, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function ComponentsScreen() {
  const { can } = useSession();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const { busy, run } = useRun();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [category, setCategory] = useState<ComponentCategory>("memory");
  const [partNumber, setPartNumber] = useState("");
  const [vendor, setVendor] = useState("");
  const [totalQty, setTotalQty] = useState("1");

  const data = useLive(api.assetComponents.list, can("assets.read") ? { includeArchived: false } : "skip");
  const save = useMutation(api.assetComponents.save);

  if (!can("assets.read")) {
    return (
      <>
        <ScreenOptions options={{ title: "Components" }} />
        <Message icon="lock" title="Access required" message="Viewing components requires asset read permission." />
      </>
    );
  }

  const items = data.data?.items ?? [];
  const totalUnits = items.reduce((sum, i) => sum + i.totalQty, 0);
  const installedUnits = items.reduce((sum, i) => sum + i.installedQty, 0);
  const availableUnits = items.reduce((sum, i) => sum + i.availableQty, 0);

  function submit() {
    if (!name.trim()) {
      Alert.alert("Missing name", "Enter a component name.");
      return;
    }
    const qty = Number(totalQty);
    if (!Number.isInteger(qty) || qty < 0) {
      Alert.alert("Invalid quantity", "Enter a whole number 0 or more.");
      return;
    }
    void run(async () => {
      await save({
        name: name.trim(),
        category,
        partNumber: partNumber.trim() || undefined,
        vendor: vendor.trim() || undefined,
        totalQty: qty,
      });
      setName("");
      setPartNumber("");
      setVendor("");
      setTotalQty("1");
      setCreating(false);
    }, "Couldn't add component");
  }

  return (
    <>
      <ScreenOptions
        options={{ title: "Components" }}
        columnRight={
          data.data?.canManage
            ? () => <HeaderButton icon={creating ? "close" : "add"} label={creating ? "Close" : "Add"} onPress={() => setCreating((v) => !v)} />
            : undefined
        }
      />
      {data.status === "loading" && !data.data ? (
        <Loading />
      ) : data.status === "error" ? (
        <Message icon="warning" title="Couldn't load components" message={data.error} />
      ) : (
        <FormScreen>
          <Section>
            <InfoRow label="Component types" value={whole(items.length)} />
            <InfoRow label="Installed in assets" value={whole(installedUnits)} />
            <InfoRow label="Available spares" value={`${whole(availableUnits)} of ${whole(totalUnits)}`} />
            {data.data.canManage ? (
              <ActionRow
                icon={creating ? "close" : "add"}
                label={creating ? "Close form" : "Add hardware component"}
                onPress={() => setCreating((v) => !v)}
              />
            ) : null}
          </Section>

          {creating && data.data.canManage ? (
            <Section title="New component">
              <Field label="Name" placeholder="32GB DDR5 SO-DIMM, 1TB NVMe…" onChangeText={setName} />
              <Picker selectedValue={category} onValueChange={(v) => setCategory(v as ComponentCategory)}>
                {COMPONENT_CATEGORIES.map((c) => (
                  <Picker.Item key={c} label={`Type: ${COMPONENT_CATEGORY_LABELS[c]}`} value={c} />
                ))}
              </Picker>
              <Field label="Total quantity" keyboardType="number-pad" defaultValue="1" onChangeText={setTotalQty} />
              <Field label="Part number" placeholder="Optional" onChangeText={setPartNumber} />
              <Field label="Vendor" placeholder="Optional" onChangeText={setVendor} />
              <PrimaryButton label="Save component" disabled={busy} onPress={submit} />
            </Section>
          ) : null}

          <Section title={`Catalog (${items.length})`}>
            {items.length === 0 ? (
              <EmptyState icon="puzzle" title="No components yet" message="Track RAM, NVMe drives, SFP+ optics, GPUs, and spares." />
            ) : null}
            {items.map((item) => (
              <NavRow
                key={item.id}
                icon="puzzle"
                title={item.name}
                subtitle={[
                  item.categoryLabel,
                  item.partNumber,
                  item.vendor,
                  item.unitCostMinor != null && item.currency ? formatMoney(item.unitCostMinor, item.currency) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={`${item.availableQty}/${item.totalQty} avail`}
                selected={isSelected(routes.component(item.id))}
                onPress={() => router.push(routes.component(item.id))}
              />
            ))}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
