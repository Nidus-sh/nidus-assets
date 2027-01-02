import { Picker } from "@expo/ui";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { filterSaasApps, SAAS_FILTERS, SAAS_SETUP, SAAS_USAGE, SEAT_ACTIVITY } from "@itam/shared";
import { usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, NavRow, Note, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDateTime } from "~/lib/format";
import { useSession } from "~/lib/session";
import { routes } from "~/lib/routes";

export { RouteError as ErrorBoundary } from "~/components/ui";
type App = FunctionReturnType<typeof api.saas.list>["page"][number];

export default function SaasScreen() {
  const { access, can } = useSession();
  if (!access) return <Loading />;
  if (!can("discovery.read") || ("locationScope" in access && access.locationScope)) {
    return (
      <FormScreen>
        <ErrorNote message="SaaS discovery requires Discovery access across all locations." />
      </FormScreen>
    );
  }
  return <Apps />;
}

function Apps() {
  const router = useRouter();
  const { appId } = useLocalSearchParams<{ appId?: string }>();
  const state = useLive(api.saas.status, {});
  const setSync = useMutation(api.saas.setSync);
  const { run, busy } = useRun();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(40);
  const { results, status, loadMore } = usePaginatedQuery(
    api.saas.list,
    state.data?.asOf ? { asOf: state.data.asOf } : "skip",
    { initialNumItems: 150 },
  );
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(150);
  }, [status, loadMore]);
  if (state.error)
    return (
      <FormScreen>
        <ErrorNote message={state.error} />
      </FormScreen>
    );
  if (!state.data) return <Loading />;
  const { asOf, canAdmin, enabled, configured, running, error, canReview, canLink } = state.data;
  if (appId) {
    if (asOf && status !== "Exhausted") return <Loading />;
    const app = results.find((row) => row.appId === appId);
    return app ? (
      <AppDetail key={app.id + app.licenseId + app.unapproved} app={app} canReview={canReview} licenses={canLink} />
    ) : (
      <FormScreen>
        <ErrorNote message="This app is no longer in Discovery." />
      </FormScreen>
    );
  }
  const apps = filterSaasApps(results, filter, search);
  return (
    <>
      <Stack.Screen options={{ title: "SaaS apps" }} />
      <FormScreen>
        <Section title="Microsoft Entra">
          <Note>Users are people with a successful sign-in in the last 30 days. Consent alone does not count as use.</Note>
          {asOf ? <InfoRow label="Last successful sync" value={formatDateTime(asOf)} /> : null}
          {error ? <Note tone="danger">{error}</Note> : null}
          {!enabled || error ? (
            <Note>{canAdmin ? SAAS_SETUP : "Ask an admin to check the Microsoft Entra connection."}</Note>
          ) : null}
          {canAdmin && !configured ? (
            <NavRow title="Configure Entra" onPress={() => router.push(routes.adminPage("entra"))} />
          ) : null}
          {canAdmin && configured ? (
            <ActionRow
              disabled={running || busy}
              label={running ? "Syncing…" : enabled ? "Sync now" : "Enable daily sync"}
              onPress={() => void run(() => setSync({ enabled: true }))}
            />
          ) : null}
          {canAdmin && enabled ? (
            <ActionRow
              destructive
              disabled={busy}
              label="Turn off"
              onPress={() =>
                Alert.alert(
                  "Turn off SaaS discovery?",
                  "Synced app activity will be removed. License links and decisions will be kept.",
                  [
                    { text: "Cancel", style: "cancel" },
                    { text: "Turn off", style: "destructive", onPress: () => void run(() => setSync({ enabled: false })) },
                  ],
                )
              }
            />
          ) : null}
        </Section>
        {canLink ? (
          <Section title="Overlap, savings & AI governance">
            <NavRow
              title="Review overlapping SaaS & savings"
              subtitle="Compare licenses, seats, sign-ins, renewals, and recorded costs"
              onPress={() => router.push(routes.saasSavings())}
            />
            <NavRow
              title="Shadow AI & AI Governance"
              subtitle="Track discovered AI tools, OAuth risk, and compliance status"
              onPress={() => router.push(routes.aiGovernance)}
            />
          </Section>
        ) : null}
        {asOf ? (
          <Section title={status === "Exhausted" ? `${apps.length} apps` : "Loading apps…"}>
            <Field placeholder="App, publisher, license or scope" onChangeText={setSearch} />
            <Picker selectedValue={filter} onValueChange={(value) => setFilter(String(value))}>
              {SAAS_FILTERS.map((item) => (
                <Picker.Item key={item.value} {...item} />
              ))}
            </Picker>
            {apps.slice(0, limit).map((app) => (
              <NavRow
                key={app.id}
                title={app.name}
                subtitle={`${app.users} users · ${app.grants} grants · ${app.lastUsed ? formatDateTime(app.lastUsed) : "No sign-ins"}`}
                value={app.licenseName ?? (app.unapproved ? "Unapproved" : "Review")}
                onPress={() => router.push(routes.saasApp(app.appId))}
              />
            ))}
            {apps.length > limit ? <ActionRow label="Show more apps" onPress={() => setLimit(limit + 40)} /> : null}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}

function AppDetail({ app, canReview, licenses }: { app: App; canReview: boolean; licenses: boolean }) {
  const listed = useLive(api.licenses.list, canReview && licenses ? {} : "skip");
  const review = useMutation(api.saas.review);
  const { busy, run } = useRun();
  const [decision, setDecision] = useState<string>(app.licenseId ?? (app.unapproved ? "unapproved" : "clear"));
  return (
    <>
      <Stack.Screen options={{ title: app.name, headerLargeTitle: false }} />
      <FormScreen>
        <Section title={app.publisher ?? app.name}>
          <Note>{app.appId}</Note>
          <InfoRow label="Users in 30 days" value={String(app.users)} />
          <InfoRow label="Last sign-in" value={app.lastUsed ? formatDateTime(app.lastUsed) : "None observed"} />
          <InfoRow label="OAuth grants" value={String(app.grants)} />
          {app.tenantConsent ? <Note>Includes company-wide consent.</Note> : null}
          {app.scopeCount ? (
            <Note>
              {app.scopes.join(", ") +
                (app.scopeCount > app.scopes.length ? ` and ${app.scopeCount - app.scopes.length} more` : "")}
            </Note>
          ) : null}
          <InfoRow label="Review" value={app.licenseName ?? (app.unapproved ? "Unapproved" : "Needs review")} />
        </Section>
        {app.canEdit ? (
          <Section title="Review app">
            <Picker selectedValue={decision} onValueChange={(value) => setDecision(String(value))}>
              <Picker.Item label="Needs review" value="clear" />
              <Picker.Item label="Unapproved" value="unapproved" />
              {listed.data?.licenses.map((license) => (
                <Picker.Item key={license.id} label={`Link to ${license.name}`} value={license.id} />
              ))}
            </Picker>
            {!licenses ? <Note>Linking requires Software licenses and permission to edit licenses.</Note> : null}
            <Note>Marking an app unapproved leaves Microsoft access unchanged.</Note>
            <ActionRow
              label="Save review"
              disabled={busy || (licenses && !listed.data)}
              onPress={() =>
                void run(async () => {
                  await review({
                    id: app.id,
                    decision:
                      decision === "clear" || decision === "unapproved" ? decision : (decision as Id<"softwareLicenses">),
                  });
                  Alert.alert("App review saved", app.name);
                })
              }
            />
          </Section>
        ) : null}
        <ErrorNote message={listed.error} />
        {app.licenseId && canReview ? <LicenseUsage licenseId={app.licenseId} /> : null}
      </FormScreen>
    </>
  );
}

function LicenseUsage({ licenseId }: { licenseId: Id<"softwareLicenses"> }) {
  const usage = useLive(api.saas.usage, { licenseId });
  const [limit, setLimit] = useState(40);
  if (usage.error) return <ErrorNote message={usage.error} />;
  if (!usage.data) return null;
  const seats = [...usage.data.seats].sort((a, b) => Number(b.status === "unused") - Number(a.status === "unused"));
  return (
    <Section title="License seats">
      <Note>{usage.data.warning ?? SAAS_USAGE}</Note>
      {seats.slice(0, limit).map((seat) => (
        <NavRow
          key={seat.id}
          title={seat.holder}
          subtitle={seat.lastUsed ? formatDateTime(seat.lastUsed) : undefined}
          value={SEAT_ACTIVITY[seat.status]}
        />
      ))}
      {seats.length > limit ? <ActionRow label="Show more seats" onPress={() => setLimit(limit + 40)} /> : null}
    </Section>
  );
}
