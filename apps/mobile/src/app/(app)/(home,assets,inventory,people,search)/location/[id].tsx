import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { Alert, Linking, Platform } from "react-native";
import { RecordFieldsSection } from "~/components/record-fields";
import { AssetRow } from "~/components/rows";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, InfoRow, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { whole } from "~/lib/format";
import { useRecents } from "~/lib/recents";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function LocationDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const locationId = id as Id<"locations">;
  const router = useRouter();
  const { can } = useSession();
  const recents = useRecents();
  const { run } = useRun();
  const all = useLive(api.locations.list, {});
  const contents = useLive(api.locations.contents, { locationId });
  const archive = useMutation(api.locations.archive);
  const location = all.data?.locations.find((row) => row.id === locationId);

  useEffect(() => {
    if (location) recents.remember({ kind: "location", id: location.id, title: location.name, subtitle: location.code ?? location.path });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location?.id]);

  if (all.status === "loading") return <Loading />;
  if (all.status === "error") return <Message icon="warning" title="Couldn't load" message={all.error} />;
  if (!location) return <Message icon="location" title="Location not found" />;
  const children = all.data.locations.filter((row) => row.parentId === location.id);
  const parent = all.data.locations.find((row) => row.id === location.parentId);
  const canEdit = can("assets.write") || can("inventory.write");
  const c = contents.data;
  const mapsUrl = location.address
    ? Platform.OS === "ios"
      ? `https://maps.apple.com/?q=${encodeURIComponent(location.address)}`
      : `geo:0,0?q=${encodeURIComponent(location.address)}`
    : null;

  return (
    <>
      <Stack.Screen options={{ title: location.name, headerLargeTitle: false }} />
      {canEdit ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="More">
            {can("assets.write") ? (
              <Stack.Toolbar.MenuAction icon={toolbarIcons.inventory()} onPress={() => router.push({ pathname: "/add-assets-here", params: { locationId } })}>
                Add assets here
              </Stack.Toolbar.MenuAction>
            ) : null}
            {can("inventory.write") ? (
              <Stack.Toolbar.MenuAction icon={toolbarIcons.add()} onPress={() => router.push({ pathname: "/add-stock-here", params: { locationId } })}>
                Add stock here
              </Stack.Toolbar.MenuAction>
            ) : null}
            <Stack.Toolbar.MenuAction icon={toolbarIcons.edit()} onPress={() => router.push({ pathname: "/location-form", params: { id: locationId } })}>
              Edit
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction icon={toolbarIcons.add()} onPress={() => router.push({ pathname: "/location-form", params: { parentId: locationId } })}>
              Add a location inside
            </Stack.Toolbar.MenuAction>
            {location.code ? (
              <Stack.Toolbar.MenuAction
                icon={toolbarIcons.qr()}
                onPress={() => router.push({ pathname: "/label", params: { code: `LOC:${location.code}`, title: location.name, subtitle: location.kindName } })}
              >
                Label
              </Stack.Toolbar.MenuAction>
            ) : null}
            <Stack.Toolbar.MenuAction
              icon={toolbarIcons.archive()}
              destructive
              onPress={() =>
                Alert.alert(`Archive ${location.name}?`, "Move assets and stock out first. Archived locations leave pickers and lists.", [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Archive",
                    style: "destructive",
                    onPress: () =>
                      void run(async () => {
                        await archive({ locationId });
                        router.back();
                      }),
                  },
                ])
              }
            >
              Archive
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}
      <FormScreen>
        <Section>
          <InfoRow label="Kind" value={location.kindName} />
          {location.code ? <InfoRow label="Code" value={location.code} /> : null}
          {location.code ? <InfoRow label="Label" value={`LOC:${location.code}`} /> : null}
          {location.address ? <InfoRow label="Address" value={location.address} /> : null}
          {mapsUrl ? <NavRow icon="location" title="Open in Maps" onPress={() => void Linking.openURL(mapsUrl)} /> : null}
          <InfoRow label="Path" value={location.path} />
          {parent ? <NavRow title="Inside" value={parent.name} onPress={() => router.push(routes.location(parent.id))} /> : null}
        </Section>
        <RecordFieldsSection kind="locations" id={locationId} />
        {location.extraFields.length > 0 ? (
          <Section title="Custom fields">
            {location.extraFields.map((field) => (
              <InfoRow key={field.label} label={field.label} value={field.value} />
            ))}
          </Section>
        ) : null}
        {children.length > 0 ? (
          <Section title="Inside this location">
            {children.map((child) => (
              <NavRow key={child.id} icon="location" title={child.name} value={child.kindName} onPress={() => router.push(routes.location(child.id))} />
            ))}
          </Section>
        ) : null}
        {c?.canAssets ? (
          <Section title={`Assets (${c.assets.length})`}>
            {c.assets.length === 0 ? <InfoRow label="No assets are at this location." value="" /> : null}
            {c.assets.map((asset) => (
              <AssetRow key={asset.id} asset={asset} onPress={() => router.push(routes.asset(asset.id))} />
            ))}
            {c.assets.some((asset) => asset.locationId !== locationId) ? (
              <SectionFooter>
                <Note>Here and in the locations under it.</Note>
              </SectionFooter>
            ) : null}
          </Section>
        ) : null}
        {c?.canStock ? (
          <Section title={`Stock (${c.stock.length})`}>
            {c.stock.length === 0 ? <InfoRow label="No stock is on hand at this location." value="" /> : null}
            {c.stock.map((row) => (
              <NavRow
                key={`${row.stockItemId}-${row.locationId}`}
                icon="inventory"
                title={row.name}
                subtitle={row.locationId === locationId ? row.sku : `${row.sku} · ${row.locationName}`}
                value={`${whole(row.quantity)} ${row.unit}`}
                onPress={() => router.push(routes.stock(row.stockItemId))}
              />
            ))}
          </Section>
        ) : null}
        {c?.capped ? (
          <Section>
            <SectionFooter>
              <Note>This location holds more than this list shows. Search for the rest.</Note>
            </SectionFooter>
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
