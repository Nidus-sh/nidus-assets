import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { ENTRY_STATUS_LABELS, type EntryStatus, tripRoute } from "@itam/shared";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { PromptModal } from "~/components/prompt-modal";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDay, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function VehicleDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const vehicleId = id as Id<"vehicles">;
  const router = useRouter();
  const theme = useTheme();
  const { access } = useSession();
  const { run } = useRun();

  const detail = useLive(api.vehicles.get, { vehicleId });
  const canManage = Boolean(detail.data?.canManage);
  const trips = useLive(
    api.mileage.list,
    detail.data ? { vehicleId, ...(canManage ? { who: "all" as const } : {}) } : "skip",
  );
  const recordService = useMutation(api.vehicles.recordService);
  const setArchived = useMutation(api.vehicles.setArchived);
  const [serviceOpen, setServiceOpen] = useState(false);

  if (detail.status === "loading" && !detail.data) return <Loading />;
  if (detail.status === "error") return <Message icon="warning" title="Couldn't load vehicle" message={detail.error} />;
  if (!detail.data) return <Message icon="car" title="Vehicle not found" />;

  const { vehicle: v, serviceDue, serviceReason, tripCount, totalDistance } = detail.data;
  const isDriver = Boolean(v.driverUserId && v.driverUserId === access?.user?.id);
  const canEdit = canManage || (v.ownership === "personal" && isDriver);
  const canService = canManage || isDriver;

  return (
    <>
      <Stack.Screen options={{ title: v.name, headerLargeTitle: false }} />
      {canEdit ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="More">
            <Stack.Toolbar.MenuAction
              icon={toolbarIcons.edit()}
              onPress={() => router.push(routes.vehicleForm(vehicleId))}
            >
              Edit vehicle
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction
              onPress={() => void run(() => setArchived({ vehicleId, archived: !v.isArchived }))}
            >
              {v.isArchived ? "Restore" : "Archive"}
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}

      <FormScreen>
        {serviceDue ? (
          <Section>
            <NavRow icon="warning" iconColor={theme.warning} title={serviceReason ?? "Service is due"} />
          </Section>
        ) : null}

        <Section title="Details">
          <InfoRow label="Ownership" value={v.ownership === "company" ? "Company fleet" : "Personal"} />
          {v.plate ? <InfoRow label="License plate" value={v.plate} /> : null}
          {v.make || v.model || v.year ? (
            <InfoRow label="Make & model" value={[v.year, v.make, v.model].filter(Boolean).join(" ")} />
          ) : null}
          {v.driverName ? <InfoRow label="Primary driver" value={v.driverName} /> : null}
          <InfoRow label="Odometer" value={v.odometer != null ? `${whole(v.odometer)} ${v.unit}` : "—"} />
          <InfoRow label="Recorded trips" value={`${whole(tripCount)} (${Math.round(totalDistance * 10) / 10} ${v.unit})`} />
          {v.assetId ? (
            <NavRow
              icon="assets"
              title={`Linked asset · ${v.assetTag ?? "Open"}`}
              onPress={() => router.push(routes.asset(v.assetId!))}
            />
          ) : null}
          {v.notes ? <InfoRow label="Notes" value={v.notes} /> : null}
        </Section>

        <Section title="Service & maintenance">
          <InfoRow
            label="Distance interval"
            value={v.serviceIntervalDistance != null ? `Every ${whole(v.serviceIntervalDistance)} ${v.unit}` : "—"}
          />
          <InfoRow
            label="Time interval"
            value={v.serviceIntervalMonths != null ? `Every ${v.serviceIntervalMonths} months` : "—"}
          />
          <InfoRow label="Last service date" value={v.lastServiceDay ? formatDay(v.lastServiceDay) : "—"} />
          <InfoRow
            label="Last service odometer"
            value={v.lastServiceOdometer != null ? `${whole(v.lastServiceOdometer)} ${v.unit}` : "—"}
          />
          {canService && !v.isArchived ? (
            <ActionRow icon="repair" label="Record service…" onPress={() => setServiceOpen(true)} />
          ) : null}
        </Section>

        {(trips.data?.trips.length ?? 0) > 0 ? (
          <Section title={`Recent trips (${trips.data!.trips.length})`}>
            {trips.data!.trips.slice(0, 30).map((t) => (
              <NavRow
                key={t.id}
                icon="car"
                title={t.purpose}
                subtitle={[
                  formatDay(t.day),
                  `${Math.round(t.distance * 10) / 10} ${t.unit}`,
                  tripRoute(t.from, t.stops, t.to) || null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={ENTRY_STATUS_LABELS[t.status as EntryStatus]}
                onPress={() => router.push(routes.trip(t.id))}
              />
            ))}
          </Section>
        ) : null}
      </FormScreen>

      <PromptModal
        visible={serviceOpen}
        title="Record service"
        message={`Enter the current odometer (${v.unit}) or leave blank to keep the existing reading.`}
        placeholder={v.odometer != null ? String(Math.round(v.odometer)) : `Odometer (${v.unit})`}
        defaultValue={v.odometer != null ? String(Math.round(v.odometer)) : ""}
        confirmLabel="Record"
        onCancel={() => setServiceOpen(false)}
        onConfirm={(val) => {
          setServiceOpen(false);
          const num = val.trim() ? Number(val.trim()) : undefined;
          void run(() =>
            recordService({
              vehicleId,
              odometer: num !== undefined && Number.isFinite(num) ? Math.max(0, Math.round(num)) : undefined,
            }),
          );
        }}
      />
    </>
  );
}
