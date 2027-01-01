import { api } from "@itam/convex/api";
import { Stack } from "expo-router";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function LocationsScreen() {
  const { can } = useSession();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const locations = useLive(api.locations.list, {});
  const canEdit = can("assets.write") || can("inventory.write");
  return (
    <>
      <ScreenOptions
        options={{ title: "Locations" }}
        columnRight={canEdit ? () => <HeaderButton icon="add" label="New location" onPress={() => router.push("/location-form")} /> : undefined}
      />
      {!inColumn && canEdit ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={toolbarIcons.add()} accessibilityLabel="New location" onPress={() => router.push("/location-form")} />
        </Stack.Toolbar>
      ) : null}
      {locations.status === "loading" ? (
        <Loading />
      ) : locations.status === "error" ? (
        <Message icon="warning" title="Couldn't load" message={locations.error} />
      ) : locations.data.locations.length === 0 ? (
        <Message icon="location" title="No locations" />
      ) : (
        <FormScreen>
          <Section>
            {locations.data.locations.map((location) => (
              <NavRow
                key={location.id}
                icon="location"
                title={`${"   ".repeat(Math.max(0, location.path.split("/").filter(Boolean).length - 1))}${location.name}`}
                subtitle={location.kindName}
                value={location.code ?? undefined}
                onPress={() => router.push(routes.location(location.id))} selected={isSelected(routes.location(location.id))}
              />
            ))}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
