import { api } from "@itam/convex/api";
import { DISPOSAL_METHOD_LABELS, MAINTENANCE_KIND_LABELS, WIPE_METHOD_LABELS, type DisposalMethod, type MaintenanceKind, type WipeMethod } from "@itam/shared";
import { Stack } from "expo-router";
import { Alert, Linking } from "react-native";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { EmptyState, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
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

  if (!enabled) {
    return (
      <>
        <ScreenOptions options={{ title: "Repairs" }} />
        <Message
          icon="repair"
          title="Maintenance is off"
          message="An admin can turn Maintenance and repairs on in Administration → Features."
        />
      </>
    );
  }

  const canWrite = can("assets.write");
  const openLogRepair = () => router.push(routes.repairForm());

  return (
    <>
      <ScreenOptions
        options={{ title: "Repairs" }}
        columnRight={canWrite ? () => <HeaderButton icon="add" label="Log repair" onPress={openLogRepair} /> : undefined}
      />
      {!inColumn && canWrite ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={toolbarIcons.add()} accessibilityLabel="Log repair" onPress={openLogRepair} />
        </Stack.Toolbar>
      ) : null}

      {overview.status === "loading" && !overview.data ? (
        <Loading />
      ) : overview.status === "error" ? (
        <Message icon="warning" title="Couldn't load repairs" message={overview.error} />
      ) : (
        <FormScreen>
          <Section>
            <InfoRow label="Open repairs" value={whole(overview.data.records.length)} />
            <InfoRow label="Recorded disposals" value={whole(overview.data.disposals.length)} />
            {overview.data.missingWipeEvidence > 0 ? (
              <InfoRow label="Missing wipe evidence" value={whole(overview.data.missingWipeEvidence)} />
            ) : null}
          </Section>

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
