import { api } from "@itam/convex/api";
import {
  COMPLIANCE_STATE_LABELS,
  ENCRYPTION_STATE_LABELS,
  OS_EOL_STATUS_LABELS,
} from "@itam/shared";
import { Picker } from "@expo/ui";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { FormScreen, InfoRow, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

type ViewMode = "endpoints" | "eol" | "software";

export default function EndpointPostureScreen() {
  const { can } = useSession();
  const router = useRouter();
  const theme = useTheme();
  const [view, setView] = useState<ViewMode>("endpoints");
  const data = useLive(api.endpointPosture.overview, can("assets.read") ? {} : "skip");

  if (!can("assets.read")) {
    return (
      <>
        <Stack.Screen options={{ title: "Endpoint posture", headerLargeTitle: false }} />
        <Message icon="lock" title="Not available" message="Endpoint posture requires asset read access." />
      </>
    );
  }
  if (data.status === "loading" && !data.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Endpoint posture", headerLargeTitle: false }} />
        <Loading />
      </>
    );
  }
  if (data.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Endpoint posture", headerLargeTitle: false }} />
        <Message icon="warning" title="Couldn't load posture" message={data.error} />
      </>
    );
  }

  const d = data.data;
  const { summary } = d;
  const eolList = d.endpoints.filter((ep) => ep.eolStatus === "eol" || ep.eolStatus === "approaching_eol");
  const unlicensed = d.softwareSam.filter((sw) => sw.unlicensed).length;
  const overSubscribed = d.softwareSam.filter((sw) => sw.overSubscribed).length;

  return (
    <>
      <Stack.Screen options={{ title: "Endpoint posture", headerLargeTitle: false }} />
      <FormScreen>
        <Section title="Fleet summary">
          <InfoRow label="Active endpoints" value={String(summary.total)} />
          <InfoRow label="Encrypted / Unencrypted" value={`${summary.encrypted} / ${summary.unencrypted}`} />
          <InfoRow label="Compliant / Non-compliant" value={`${summary.compliant} / ${summary.noncompliant}`} />
          <InfoRow
            label="OS end of life"
            value={`${summary.eolCount} past EOL · ${summary.approachingEolCount} soon`}
          />
          <InfoRow
            label="Installed software SAM"
            value={`${d.softwareSam.length} titles (${overSubscribed} over · ${unlicensed} unlicensed)`}
          />
        </Section>

        <Section>
          <Picker selectedValue={view} onValueChange={(v) => setView(v as ViewMode)}>
            <Picker.Item label={`Endpoints (${d.endpoints.length})`} value="endpoints" />
            <Picker.Item label={`OS EOL risk (${eolList.length})`} value="eol" />
            <Picker.Item label={`Installed software (${d.softwareSam.length})`} value="software" />
          </Picker>
        </Section>

        {view === "endpoints" ? (
          <Section title="Endpoints">
            {d.endpoints.length === 0 ? <InfoRow label="No active assets" value="" /> : null}
            {d.endpoints.slice(0, 100).map((ep) => (
              <NavRow
                key={ep.assetId}
                icon={ep.riskScore > 0 ? "warning" : "verified"}
                iconColor={ep.riskScore >= 40 ? theme.danger : ep.riskScore > 0 ? theme.warning : theme.success}
                title={`${ep.assetTag} · ${ep.name}`}
                subtitle={[
                  ep.osDisplay ?? "OS unknown",
                  ENCRYPTION_STATE_LABELS[ep.encryptionState],
                  COMPLIANCE_STATE_LABELS[ep.complianceState],
                ].join(" · ")}
                value={OS_EOL_STATUS_LABELS[ep.eolStatus]}
                onPress={() => router.push(routes.asset(ep.assetId))}
              />
            ))}
            {d.endpoints.length > 100 ? (
              <SectionFooter>
                <Note>Showing top 100 endpoints sorted by highest risk.</Note>
              </SectionFooter>
            ) : null}
          </Section>
        ) : null}

        {view === "eol" ? (
          <Section title="OS end-of-life exposure">
            {eolList.length === 0 ? (
              <InfoRow label="No OS EOL exposure" value="All supported" />
            ) : (
              eolList.map((ep) => (
                <NavRow
                  key={ep.assetId}
                  icon="warning"
                  iconColor={ep.eolStatus === "eol" ? theme.danger : theme.warning}
                  title={`${ep.assetTag} · ${ep.name}`}
                  subtitle={[ep.osDisplay, ep.eolDay ? `EOL ${ep.eolDay}` : null, ep.assigneeName].filter(Boolean).join(" · ")}
                  value={OS_EOL_STATUS_LABELS[ep.eolStatus]}
                  onPress={() => router.push(routes.asset(ep.assetId))}
                />
              ))
            )}
          </Section>
        ) : null}

        {view === "software" ? (
          <Section title="Installed software SAM">
            {d.softwareSam.length === 0 ? (
              <InfoRow label="No installed software reported" value="" />
            ) : (
              d.softwareSam.slice(0, 100).map((sw) => (
                <NavRow
                  key={sw.nameKey}
                  icon={sw.overSubscribed || sw.unlicensed ? "warning" : "verified"}
                  iconColor={sw.overSubscribed ? theme.danger : sw.unlicensed ? theme.warning : theme.success}
                  title={sw.name}
                  subtitle={[
                    `${sw.installCount} install${sw.installCount === 1 ? "" : "s"}`,
                    sw.matchedLicenseName
                      ? `License: ${sw.matchedLicenseName}${sw.licenseSeats !== null ? ` (${sw.licenseSeats} seats)` : ""}`
                      : "Unlicensed",
                  ].join(" · ")}
                  value={sw.overSubscribed ? "Over" : sw.unlicensed ? "Unlicensed" : "OK"}
                  onPress={() => router.push(routes.licenses)}
                />
              ))
            )}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
