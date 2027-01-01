import { api } from "@itam/convex/api";
import { ENTRY_STATUS_LABELS, type EntryStatus, tripRoute } from "@itam/shared";
import { Picker } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { HeaderButton } from "~/components/header";
import { GpsTripSection } from "~/components/gps-trip";
import { DraftsSection } from "~/components/drafts";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, InfoRow, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { formatDay, formatMoney, whole } from "~/lib/format";
import { monthRange } from "~/lib/months";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function MileageScreen() {
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const { modules, has } = useSession();
  const [back, setBack] = useState(0);
  const [who, setWho] = useState<"mine" | "all">("mine");
  const range = monthRange(back);
  const config = useLive(api.mileage.config, {});
  const canManage = Boolean(config.data?.canManage);
  const effectiveWho = canManage ? who : "mine";
  const list = useLive(api.mileage.list, { who: effectiveWho, from: range.from, to: range.to });
  const unit = (modules?.distanceUnit as "mi" | "km") ?? "mi";
  const totals = list.data?.totals;
  return (
    <>
      <ScreenOptions
        options={{ title: "Mileage" }}
        columnRight={() => <HeaderButton icon="add" label="Log trip" onPress={() => router.push("/trip-form")} />}
      />
      {!inColumn ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={toolbarIcons.add()} accessibilityLabel="Log trip" onPress={() => router.push("/trip-form")} />
        </Stack.Toolbar>
      ) : null}
      <FormScreen>
        <GpsTripSection unit={unit} />
        <Section>
          {canManage ? (
            <Picker selectedValue={who} onValueChange={(v) => setWho(v as "mine" | "all")}>
              <Picker.Item label="My trips" value="mine" />
              <Picker.Item label="Everyone" value="all" />
            </Picker>
          ) : null}
          <Picker selectedValue={back} onValueChange={(value) => setBack(Number(value))}>
            {Array.from({ length: 12 }, (_, i) => (
              <Picker.Item key={i} label={monthRange(i).label} value={i} />
            ))}
          </Picker>
          {totals ? (
            <>
              <InfoRow label="Trips" value={whole(totals.trips)} />
              <InfoRow label="Distance" value={`${Math.round(totals.distance * 10) / 10} ${totals.unit}`} />
              {totals.money.map((money) => (
                <InfoRow key={money.currency} label="Reimbursement" value={formatMoney(money.reimbursementMinor + money.expenseMinor, money.currency)} />
              ))}
            </>
          ) : null}
          <NavRow
            icon="pdf"
            title="Reimbursement statement"
            subtitle="Print or share a PDF mileage statement"
            onPress={() => router.push(routes.mileageStatement)}
          />
          {has("vehicles") ? (
            <NavRow
              icon="car"
              title="Vehicles"
              subtitle="Company fleet & personal cars"
              onPress={() => router.push(routes.vehicles)}
            />
          ) : null}
          <NavRow
            icon="money"
            title="Mileage rates"
            onPress={() => router.push(routes.mileageRates)}
          />
        </Section>
        <DraftsSection kind="trip" />
        <Section title="Trips">
          {list.data && list.data.trips.length === 0 ? <NavRow title="No trips this month" subtitle="Tap + to log one." /> : null}
          {(list.data?.trips ?? []).map((trip) => (
            <NavRow
              key={trip.id}
              icon="car"
              title={trip.purpose}
              subtitle={[
                effectiveWho === "all" ? trip.driverName : null,
                formatDay(trip.day),
                `${Math.round(trip.distance * 10) / 10} ${trip.unit}`,
                tripRoute(trip.from, trip.stops, trip.to) || null,
                trip.projectName,
              ]
                .filter(Boolean)
                .join(" · ")}
              value={ENTRY_STATUS_LABELS[trip.status as EntryStatus]}
              onPress={() => router.push(routes.trip(trip.id))} selected={isSelected(routes.trip(trip.id))}
            />
          ))}
        </Section>
      </FormScreen>
    </>
  );
}
