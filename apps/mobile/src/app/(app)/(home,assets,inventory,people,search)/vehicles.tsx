import { api } from "@itam/convex/api";
import { Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { EmptyState, FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function VehiclesScreen() {
  const { has } = useSession();
  const theme = useTheme();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const [includeArchived, setIncludeArchived] = useState(false);

  const enabled = has("vehicles") && has("mileage");
  const list = useLive(api.vehicles.list, enabled ? { includeArchived } : "skip");

  if (!enabled) {
    return (
      <>
        <ScreenOptions options={{ title: "Vehicles" }} />
        <Message
          icon="car"
          title="Vehicles is off"
          message="An admin can turn Vehicles on (under Mileage) in Administration → Features."
        />
      </>
    );
  }

  return (
    <>
      <ScreenOptions
        options={{ title: "Vehicles" }}
        columnRight={() => <HeaderButton icon="add" label="Add vehicle" onPress={() => router.push(routes.vehicleForm())} />}
      />
      {!inColumn ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={toolbarIcons.add()}
            accessibilityLabel="Add vehicle"
            onPress={() => router.push(routes.vehicleForm())}
          />
        </Stack.Toolbar>
      ) : null}

      {list.status === "loading" && !list.data ? (
        <Loading />
      ) : list.status === "error" ? (
        <Message icon="warning" title="Couldn't load vehicles" message={list.error} />
      ) : (
        <FormScreen>
          <Section>
            <Switch label="Show archived" value={includeArchived} onValueChange={setIncludeArchived} />
          </Section>

          <Section>
            {list.data.vehicles.length === 0 ? (
              <EmptyState icon="car" title="No vehicles" message="Tap + to add a company fleet vehicle or personal car." />
            ) : null}
            {list.data.vehicles.map((v) => (
              <NavRow
                key={v.id}
                icon={v.serviceDue ? "warning" : "car"}
                iconColor={v.serviceDue ? theme.warning : undefined}
                title={v.name}
                subtitle={[
                  v.plate,
                  [v.year, v.make, v.model].filter(Boolean).join(" ") || null,
                  v.ownership === "company" ? "Company" : "Personal",
                  v.driverName,
                  v.serviceDue ? (v.serviceReason ?? "Service due") : null,
                  v.isArchived ? "Archived" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={v.odometer != null ? `${whole(v.odometer)} ${v.unit}` : undefined}
                onPress={() => router.push(routes.vehicle(v.id))}
                selected={isSelected(routes.vehicle(v.id))}
              />
            ))}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
