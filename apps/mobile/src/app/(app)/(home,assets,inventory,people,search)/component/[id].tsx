import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { Alert } from "react-native";
import { ActionRow, EmptyState, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, formatMoney, whole } from "~/lib/format";
import { awaitPick } from "~/lib/pick-bus";
import { routes } from "~/lib/routes";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function ComponentDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const componentId = id as Id<"assetComponents">;
  const router = useRouter();
  const { busy, run } = useRun();

  const data = useLive(api.assetComponents.get, { componentId });
  const install = useMutation(api.assetComponents.install);
  const remove = useMutation(api.assetComponents.remove);
  const setArchived = useMutation(api.assetComponents.setArchived);

  if (data.status === "loading" && !data.data) return <Loading />;
  if (data.status === "error") return <Message icon="warning" title="Couldn't load component" message={data.error} />;
  const { component, assignments, canManage } = data.data;
  const active = assignments.filter((a) => a.removedAt === null);

  async function pickAssetToInstall() {
    const picked = await awaitPick(() => router.push("/asset-picker"));
    if (!picked) return;
    await run(
      () => install({ componentId: component.id, assetId: picked.id as Id<"assets">, quantity: 1 }),
      "Couldn't install component",
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: component.name }} />
      <FormScreen>
        <Section title="Summary">
          <InfoRow label="Type" value={component.categoryLabel} />
          <InfoRow label="Total quantity" value={whole(component.totalQty)} />
          <InfoRow label="Installed" value={whole(component.installedQty)} />
          <InfoRow label="Available" value={whole(component.availableQty)} />
          {component.partNumber ? <InfoRow label="Part number" value={component.partNumber} /> : null}
          {component.vendor ? <InfoRow label="Vendor" value={component.vendor} /> : null}
          {component.locationName ? <InfoRow label="Location" value={component.locationName} /> : null}
          {component.unitCostMinor != null && component.currency ? (
            <InfoRow label="Unit cost" value={formatMoney(component.unitCostMinor, component.currency)} />
          ) : null}
          {component.notes ? <InfoRow label="Notes" value={component.notes} /> : null}
        </Section>

        {canManage ? (
          <Section title="Actions">
            {!component.isArchived && component.availableQty > 0 ? (
              <ActionRow icon="add" label="Install 1 unit into an asset…" disabled={busy} onPress={() => void pickAssetToInstall()} />
            ) : null}
            <ActionRow
              icon="archive"
              label={component.isArchived ? "Restore component" : "Archive component"}
              destructive={!component.isArchived}
              disabled={busy}
              onPress={() => void run(() => setArchived({ componentId: component.id, isArchived: !component.isArchived }))}
            />
          </Section>
        ) : null}

        <Section title={`Installed in assets (${active.length})`}>
          {active.length === 0 ? (
            <EmptyState icon="assets" title="Not installed" message="Install units into parent assets to track upgrades." />
          ) : null}
          {active.map((row) => (
            <NavRow
              key={row.id}
              icon="assets"
              title={`${row.assetTag} · ${row.assetName}`}
              subtitle={[
                `${row.quantity} unit${row.quantity === 1 ? "" : "s"}`,
                row.serialNumber ? `S/N ${row.serialNumber}` : null,
                row.note,
                `Installed ${formatDate(row.installedAt)}`,
              ]
                .filter(Boolean)
                .join(" · ")}
              onPress={() =>
                Alert.alert(`${row.assetTag} · ${row.assetName}`, undefined, [
                  { text: "Open asset", onPress: () => router.push(routes.asset(row.assetId)) },
                  ...(canManage
                    ? [
                        {
                          text: "Remove back to spares",
                          style: "destructive" as const,
                          onPress: () => void run(() => remove({ assignmentId: row.id }), "Couldn't remove component"),
                        },
                      ]
                    : []),
                  { text: "Cancel", style: "cancel" },
                ])
              }
            />
          ))}
        </Section>
      </FormScreen>
    </>
  );
}
