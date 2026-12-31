import { api } from "@itam/convex/api";
import { Column, ListItem, Text } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { ActionRow, FormScreen, InfoRow, Loading, Message, RouteError, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDateTime, whole } from "~/lib/format";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary };

export default function AdminAuditScreen() {
  const theme = useTheme();
  const { busy, run } = useRun();
  const [search, setSearch] = useState("");
  const audit = useLive(api.reporting.listAudit, {});
  const recovery = useLive(api.reporting.recoveryHistory, {});
  const runRecoveryCheck = useMutation(api.reporting.recoveryCheck);

  if (audit.status === "loading" && !audit.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Audit log" }} />
        <Loading />
      </>
    );
  }
  if (audit.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Audit log" }} />
        <Message icon="warning" title="Couldn't load audit log" message={audit.error} />
      </>
    );
  }

  const term = search.trim().toLowerCase();
  const events = audit.data.events.filter(
    (e) =>
      !term ||
      e.action.toLowerCase().includes(term) ||
      e.actorName.toLowerCase().includes(term) ||
      e.entityTable.toLowerCase().includes(term) ||
      (e.detail ?? "").toLowerCase().includes(term),
  );
  const latestCheck = recovery.data?.checks[0] ?? null;

  return (
    <>
      <Stack.Screen
        options={{
          title: "Audit log",
          headerSearchBarOptions: {
            placeholder: "Action, actor, table, or detail",
            onChangeText: (event) => setSearch(event.nativeEvent.text),
          },
        }}
      />
      <FormScreen>
        {recovery.data ? (
          <Section title="Recovery & data integrity">
            <InfoRow
              label="Target posture"
              value={`RPO ${recovery.data.rpoHours}h · RTO ${recovery.data.rtoHours}h`}
            />
            {latestCheck ? (
              <>
                <InfoRow
                  label="Latest check"
                  value={`${latestCheck.posture.toUpperCase()} · ${formatDateTime(latestCheck.checkedAt)}`}
                />
                <InfoRow
                  label="Records verified"
                  value={`${whole(latestCheck.activeAssets)} active · ${whole(latestCheck.archivedAssets)} archived`}
                />
              </>
            ) : null}
            <ActionRow
              icon="shield"
              label={busy ? "Checking…" : "Run recovery integrity check"}
              disabled={busy}
              onPress={() => void run(() => runRecoveryCheck({}))}
            />
          </Section>
        ) : null}

        <Section title={`Recent audit events (${events.length})`}>
          {events.length === 0 ? (
            <ListItem>
              <Text textStyle={{ color: theme.secondaryText }}>
                {term ? `Nothing matches “${search}”.` : "No audit events yet"}
              </Text>
            </ListItem>
          ) : null}
          {events.map((event) => (
            <ListItem
              key={event.id}
              trailing={<Text textStyle={{ fontSize: 12, color: theme.secondaryText }}>{formatDateTime(event.createdAt)}</Text>}
              supportingText={
                <Column spacing={2}>
                  <Text textStyle={{ fontSize: 13, color: theme.secondaryText }}>{`${event.actorName} · ${event.entityTable}`}</Text>
                  {event.detail ? (
                    <Text textStyle={{ fontSize: 11, color: theme.tertiaryText }} numberOfLines={3}>
                      {event.detail}
                    </Text>
                  ) : null}
                </Column>
              }
            >
              <Text textStyle={{ color: theme.text, fontWeight: "500" }}>{event.action}</Text>
            </ListItem>
          ))}
        </Section>
      </FormScreen>
    </>
  );
}
