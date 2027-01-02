import { api } from "@itam/convex/api";
import {
  DISPOSAL_METHOD_LABELS,
  MAINTENANCE_KIND_LABELS,
  RMA_KIND_LABELS,
  RMA_STATUS_LABELS,
  WIPE_METHOD_LABELS,
  type DisposalMethod,
  type MaintenanceKind,
  type RmaKind,
  type RmaStatus,
  type WipeMethod,
} from "@itam/shared";
import { Stack } from "expo-router";
import { Alert, Linking } from "react-native";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, EmptyState, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, formatDay, formatMoney, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function RepairsScreen() {
  const { can, has } = useSession();
  const theme = useTheme();
  const router = useListRouter();
  const inColumn = Boolean(useListColumn());
  const enabled = has("maintenance");
  const overview = useLive(api.maintenance.overview, enabled && can("assets.read") ? {} : "skip");
  const rmaOverview = useLive(api.rmas.overview, enabled && can("assets.read") ? { includeClosed: true } : "skip");
  const pmOverview = useLive(api.preventiveMaintenance.list, enabled && can("assets.read") ? { includeInactive: false } : "skip");
  const completePm = useMutation(api.preventiveMaintenance.completeNow);
  const togglePm = useMutation(api.preventiveMaintenance.setActive);
  const { run } = useRun();

  if (!enabled) {
    return (
      <>
        <ScreenOptions options={{ title: "Repairs & RMAs" }} />
        <Message
          icon="repair"
          title="Repairs, RMAs and disposal is off"
          message="An admin can turn Repairs, RMAs and disposal on in Administration → Features."
        />
      </>
    );
  }

  const canWrite = can("assets.write");
  const openLogRepair = () => router.push(routes.repairForm());
  const openStartRma = () => router.push(routes.rmaForm());
  const openAddMenu = () =>
    Alert.alert("Repairs & RMAs", undefined, [
      { text: "Start RMA", onPress: openStartRma },
      { text: "Log repair or service", onPress: openLogRepair },
      { text: "Cancel", style: "cancel" },
    ]);

  const allRmas = [...(rmaOverview.data?.open ?? []), ...(rmaOverview.data?.recentClosed ?? [])];

  return (
    <>
      <ScreenOptions
        options={{ title: "Repairs & RMAs" }}
        columnRight={canWrite ? () => <HeaderButton icon="add" label="Add" onPress={openAddMenu} /> : undefined}
      />
      {!inColumn && canWrite ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.add()} accessibilityLabel="Add repair or RMA">
            <Stack.Toolbar.MenuAction icon="shippingbox" onPress={openStartRma}>
              Start RMA
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction icon="wrench.and.screwdriver" onPress={openLogRepair}>
              Log repair or service
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}

      {overview.status === "loading" && !overview.data ? (
        <Loading />
      ) : overview.status === "error" ? (
        <Message icon="warning" title="Couldn't load repairs" message={overview.error} />
      ) : (
        <FormScreen>
          <Section>
            <InfoRow label="Open RMAs" value={whole(rmaOverview.data?.open.length ?? 0)} />
            {(rmaOverview.data?.overdueCount ?? 0) > 0 ? (
              <InfoRow label="Overdue RMAs" value={whole(rmaOverview.data!.overdueCount)} />
            ) : null}
            <InfoRow label="Open repairs" value={whole(overview.data.records.length)} />
            {pmOverview.data ? (
              <InfoRow
                label="PM compliance"
                value={`${pmOverview.data.summary.compliantPct}% (${whole(pmOverview.data.summary.overdue)} overdue)`}
              />
            ) : null}
            <InfoRow label="Recorded disposals" value={whole(overview.data.disposals.length)} />
            {overview.data.missingWipeEvidence > 0 ? (
              <InfoRow label="Missing wipe evidence" value={whole(overview.data.missingWipeEvidence)} />
            ) : null}
          </Section>

          <Section title={`Hardware RMAs (${allRmas.length})`}>
            {allRmas.length === 0 ? (
              <EmptyState icon="truck" title="No RMAs yet" message="Track vendor returns, advance replacements, and replacement serials." />
            ) : null}
            {allRmas.map((rma) => (
              <NavRow
                key={rma.id}
                icon={rma.overdue ? "warning" : "truck"}
                iconColor={rma.overdue ? theme.danger : undefined}
                title={`${rma.assetTag} · ${rma.reason}`}
                subtitle={[
                  rma.vendorName,
                  rma.rmaNumber,
                  RMA_KIND_LABELS[rma.kind as RmaKind],
                  rma.expectedReturnDay ? `Due ${formatDay(rma.expectedReturnDay)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={rma.overdue ? "Overdue" : RMA_STATUS_LABELS[rma.status as RmaStatus]}
                onPress={() => router.push(routes.rma(rma.id))}
              />
            ))}
            {canWrite ? <ActionRow icon="add" label="Start RMA" onPress={openStartRma} /> : null}
          </Section>

          {pmOverview.data && pmOverview.data.schedules.length > 0 ? (
            <Section title={`Preventive schedules (${pmOverview.data.schedules.length})`}>
              {pmOverview.data.schedules.map((sched) => (
                <NavRow
                  key={sched.id}
                  icon={sched.overdue ? "warning" : "calendar"}
                  iconColor={sched.overdue ? theme.danger : sched.dueSoon ? theme.warning : undefined}
                  title={sched.title}
                  subtitle={[
                    sched.targetType === "asset" ? (sched.assetTag ?? "Asset") : `Category: ${sched.categoryName ?? ""}`,
                    `Every ${sched.intervalValue} ${sched.intervalUnit}`,
                    sched.blockLoanersWhenOverdue ? "Blocks overdue loaners" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  value={sched.overdue ? `Overdue · ${formatDay(sched.nextDueDay)}` : formatDay(sched.nextDueDay)}
                  onPress={() =>
                    Alert.alert(sched.title, `Next due ${formatDay(sched.nextDueDay)}`, [
                      ...(canWrite
                        ? [
                            {
                              text: "Mark cycle complete",
                              onPress: () => void run(() => completePm({ scheduleId: sched.id })),
                            },
                            {
                              text: "Pause schedule",
                              onPress: () => void run(() => togglePm({ scheduleId: sched.id, isActive: false })),
                            },
                          ]
                        : []),
                      ...(sched.assetId ? [{ text: "Open asset", onPress: () => router.push(routes.asset(sched.assetId!)) }] : []),
                      { text: "Cancel", style: "cancel" },
                    ])
                  }
                />
              ))}
            </Section>
          ) : null}

          <Section title={`Open work (${overview.data.records.length})`}>
            {overview.data.records.length === 0 ? (
              <EmptyState icon="repair" title="No open repairs" message="Tap + to log a repair, upgrade, or inspection." />
            ) : null}
            {overview.data.records.map((rec) => (
              <NavRow
                key={rec.id}
                icon="repair"
                title={`${rec.assetTag} · ${rec.title}`}
                subtitle={[
                  rec.assetName,
                  MAINTENANCE_KIND_LABELS[rec.kind as MaintenanceKind] ?? rec.kind,
                  rec.vendor,
                  rec.reference ? `Ref ${rec.reference}` : null,
                  `Opened ${formatDate(rec.openedAt)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onPress={() =>
                  Alert.alert(`${rec.assetTag} · ${rec.title}`, rec.assetName, [
                    ...(canWrite
                      ? [
                          {
                            text: "Complete repair…",
                            onPress: () =>
                              router.push(
                                routes.repairForm({
                                  recordId: rec.id,
                                  assetId: rec.assetId,
                                  recordTitle: rec.title,
                                  outcome: "done",
                                }),
                              ),
                          },
                          {
                            text: "Cancel repair…",
                            style: "destructive" as const,
                            onPress: () =>
                              router.push(
                                routes.repairForm({
                                  recordId: rec.id,
                                  assetId: rec.assetId,
                                  recordTitle: rec.title,
                                  outcome: "cancelled",
                                }),
                              ),
                          },
                        ]
                      : []),
                    { text: "Open asset", onPress: () => router.push(routes.asset(rec.assetId)) },
                    { text: "Cancel", style: "cancel" as const },
                  ])
                }
              />
            ))}
          </Section>

          {overview.data.disposals.length > 0 ? (
            <Section title={`Disposals & sales (${overview.data.disposals.length})`}>
              {overview.data.disposals.map((disp) => {
                const missingWipe = disp.wipeMethod === "none" || (!disp.wipeCertificateRef && !disp.certificateUrl && disp.wipeMethod !== "not_applicable");
                return (
                  <NavRow
                    key={disp.id}
                    icon={missingWipe ? "warning" : "archive"}
                    iconColor={missingWipe ? theme.warning : undefined}
                    title={`${disp.assetTag} · ${disp.assetName}`}
                    subtitle={[
                      DISPOSAL_METHOD_LABELS[disp.method as DisposalMethod] ?? disp.method,
                      formatDay(disp.disposedDay),
                      WIPE_METHOD_LABELS[disp.wipeMethod as WipeMethod] ?? disp.wipeMethod,
                      disp.buyerName ?? disp.vendor,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    value={
                      disp.proceedsMinor != null && disp.currency
                        ? formatMoney(disp.proceedsMinor, disp.currency)
                        : undefined
                    }
                    onPress={() => {
                      if (disp.certificateUrl) {
                        Alert.alert(`${disp.assetTag} · ${disp.assetName}`, undefined, [
                          { text: "Open asset", onPress: () => router.push(routes.asset(disp.assetId)) },
                          {
                            text: disp.certificateFileName ? `Open ${disp.certificateFileName}` : "Open certificate",
                            onPress: () => void Linking.openURL(disp.certificateUrl!),
                          },
                          { text: "Cancel", style: "cancel" },
                        ]);
                      } else {
                        router.push(routes.asset(disp.assetId));
                      }
                    }}
                  />
                );
              })}
            </Section>
          ) : null}
        </FormScreen>
      )}
    </>
  );
}
