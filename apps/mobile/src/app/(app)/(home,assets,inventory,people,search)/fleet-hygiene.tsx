import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { HYGIENE_FINDING_KIND_LABELS } from "@itam/shared";
import { Stack, useRouter } from "expo-router";
import { Alert } from "react-native";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Note, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDateTime } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function FleetHygieneScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { run, busy } = useRun();
  const state = useLive(api.fleetHygiene.status, {});
  const startRun = useMutation(api.fleetHygiene.start);
  const setDecision = useMutation(api.fleetHygiene.setFindingDecision);
  const linkVendor = useMutation(api.fleetHygiene.linkVendorVariant);
  const createAudit = useMutation(api.auditCampaigns.create);

  if (state.status === "loading") {
    return (
      <>
        <Stack.Screen options={{ title: "Fleet Hygiene" }} />
        <Loading />
      </>
    );
  }
  if (state.status === "error" || !state.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Fleet Hygiene" }} />
        <Message icon="warning" title="Couldn't load fleet hygiene" message={state.error ?? "Unavailable."} />
      </>
    );
  }

  const data = state.data;
  const activeRun = data.latestRun;
  const snapshot = activeRun?.snapshot ?? null;
  const findings = snapshot?.findings ?? [];
  const ghostIds = snapshot?.ghostAssetIds ?? [];

  return (
    <>
      <Stack.Screen options={{ title: "Fleet Hygiene" }} />
      <FormScreen>
        {snapshot ? (
          <Section title="Fleet health">
            <InfoRow label="Hygiene score" value={`${snapshot.hygieneScore} / 100`} />
            <InfoRow label="Assets scanned" value={String(snapshot.scannedAssets)} />
            <InfoRow label="High severity" value={String(snapshot.countsBySeverity.high)} />
            <InfoRow label="Suspected ghosts" value={String(ghostIds.length)} />
            {activeRun ? (
              <InfoRow label="Last scan" value={`${formatDateTime(activeRun.updatedAt)} (${activeRun.status})`} />
            ) : null}
          </Section>
        ) : (
          <Section title="Fleet health">
            <Note>Run a hygiene scan to reconcile assets against discovery, custody, repairs, serials, and vendors.</Note>
          </Section>
        )}

        {data.canRun ? (
          <Section title="Actions">
            <ActionRow
              icon="refresh"
              label={busy ? "Scanning…" : "Run deterministic hygiene scan"}
              disabled={busy}
              onPress={() => void run(() => startRun({ useAi: false }), "Couldn't start hygiene scan")}
            />
            {data.aiEnabled ? (
              <ActionRow
                icon="sparkles"
                label={busy ? "Analyzing…" : "Run hygiene scan + AI review"}
                disabled={busy}
                onPress={() => void run(() => startRun({ useAi: true }), "Couldn't start AI hygiene scan")}
              />
            ) : null}
            {ghostIds.length > 0 ? (
              <ActionRow
                icon="verified"
                label={`Launch self-audit for ${ghostIds.length} suspected ghost${ghostIds.length === 1 ? "" : "s"}`}
                disabled={busy}
                onPress={() =>
                  void run(async () => {
                    const dueDay = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
                    const res = await createAudit({
                      name: `Ghost-asset check-in (${ghostIds.length})`,
                      dueDay,
                      assetIds: ghostIds.slice(0, 100) as Id<"assets">[],
                      sendEmails: true,
                    });
                    router.push(routes.audit(res.campaignId));
                  }, "Couldn't launch self-audit")
                }
              />
            ) : null}
          </Section>
        ) : null}

        {activeRun?.aiResult?.overview ? (
          <Section title="AI remediation priorities">
            <Note>{activeRun.aiResult.overview}</Note>
            {activeRun.aiResult.priorities.map((act) => (
              <InfoRow key={act.id} label={act.title} value={act.severity} />
            ))}
          </Section>
        ) : null}

        {snapshot ? (
          <Section title={`Findings (${findings.length})`}>
            {findings.length === 0 ? (
              <InfoRow label="No active hygiene issues" value="100%" />
            ) : (
              findings.map((finding) => {
                const decision = activeRun?.decisions[finding.id];
                const firstAssetId = finding.assetIds[0];
                return (
                  <NavRow
                    key={finding.id}
                    icon={finding.severity === "high" ? "warning" : "info"}
                    iconColor={
                      finding.severity === "high"
                        ? theme.danger
                        : finding.severity === "medium"
                          ? theme.warning
                          : theme.secondaryText
                    }
                    title={finding.title}
                    subtitle={[
                      HYGIENE_FINDING_KIND_LABELS[finding.kind],
                      finding.severity,
                      finding.detail,
                      decision && decision !== "open" ? `Decision: ${decision}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    onPress={() => {
                      const buttons: { text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void }[] = [];
                      if (firstAssetId) {
                        buttons.push({ text: "Open asset", onPress: () => router.push(routes.asset(firstAssetId)) });
                      }
                      if (
                        finding.kind === "unlinked_vendor" &&
                        finding.rawVendorName &&
                        finding.suggestedVendorId &&
                        data.canRun
                      ) {
                        const rawVendorName = finding.rawVendorName;
                        const vendorId = finding.suggestedVendorId as Id<"vendors">;
                        buttons.push({
                          text: `Link vendor${finding.suggestedVendorName ? ` → ${finding.suggestedVendorName}` : ""}`,
                          onPress: () =>
                            void run(() => linkVendor({ rawVendorName, vendorId }), "Couldn't link vendor"),
                        });
                      }
                      if (activeRun && data.canRun) {
                        buttons.push({
                          text: "Mark resolved",
                          onPress: () =>
                            void run(
                              () => setDecision({ runId: activeRun.id, findingId: finding.id, decision: "resolved" }),
                              "Couldn't save decision",
                            ),
                        });
                        buttons.push({
                          text: "Dismiss",
                          style: "destructive",
                          onPress: () =>
                            void run(
                              () => setDecision({ runId: activeRun.id, findingId: finding.id, decision: "dismissed" }),
                              "Couldn't save decision",
                            ),
                        });
                      }
                      buttons.push({ text: "Cancel", style: "cancel" });
                      Alert.alert(finding.title, finding.detail, buttons);
                    }}
                  />
                );
              })
            )}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
