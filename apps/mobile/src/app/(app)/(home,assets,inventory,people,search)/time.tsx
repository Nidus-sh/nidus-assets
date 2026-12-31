import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { ENTRY_STATUS_LABELS, type EntryStatus, formatMinutes } from "@itam/shared";
import { Picker } from "@expo/ui";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { DraftsSection } from "~/components/drafts";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, FormScreen, InfoRow, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { dayString, formatDay } from "~/lib/format";

export { RouteError as ErrorBoundary } from "~/components/ui";

/** Monday-start week `back` weeks ago. */
function weekRange(back: number) {
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7) - back * 7);
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  return { from: dayString(monday), to: dayString(sunday), label: back === 0 ? "This week" : back === 1 ? "Last week" : `${back} weeks ago` };
}

export default function TimeScreen() {
  const router = useRouter();
  const { run } = useRun();
  const [back, setBack] = useState(0);
  const [who, setWho] = useState<"mine" | "all">("mine");
  const range = weekRange(back);
  const config = useLive(api.timeEntries.config, {});
  const canManage = Boolean(config.data?.canManage);
  const effectiveWho = canManage ? who : "mine";
  const list = useLive(api.timeEntries.list, { who: effectiveWho, from: range.from, to: range.to });
  const remove = useMutation(api.timeEntries.remove);
  const decide = useMutation(api.timeEntries.decide);
  const entries = list.data?.entries ?? [];
  const drafts = entries.filter((entry) => entry.editable && (entry.status === "draft" || entry.status === "rejected"));
  return (
    <>
      <Stack.Screen options={{ title: "Time" }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon={toolbarIcons.add()} accessibilityLabel="Log time" onPress={() => router.push("/time-form")} />
      </Stack.Toolbar>
      <FormScreen>
        <Section>
          {canManage ? (
            <Picker selectedValue={who} onValueChange={(v) => setWho(v as "mine" | "all")}>
              <Picker.Item label="My time" value="mine" />
              <Picker.Item label="Everyone" value="all" />
            </Picker>
          ) : null}
          <Picker selectedValue={back} onValueChange={(value) => setBack(Number(value))}>
            {Array.from({ length: 12 }, (_, i) => (
              <Picker.Item key={i} label={weekRange(i).label} value={i} />
            ))}
          </Picker>
          {list.data?.totals ? (
            <>
              <InfoRow label="Hours" value={formatMinutes(list.data.totals.minutes)} />
              <InfoRow label="Billable" value={formatMinutes(list.data.totals.billableMinutes)} />
            </>
          ) : null}
        </Section>
        <DraftsSection kind="time" />
        <Section title="Entries">
          {list.data && entries.length === 0 ? <NavRow title="No time this week" subtitle="Tap + to log time." /> : null}
          {entries.map((entry) => (
            <NavRow
              key={entry.id}
              icon="clock"
              title={`${formatMinutes(entry.minutes)} · ${entry.projectName ?? "No project"}`}
              subtitle={[
                effectiveWho === "all" ? entry.personName : null,
                formatDay(entry.day),
                entry.taskTitle,
                entry.billable ? "Billable" : null,
                entry.notes,
              ]
                .filter(Boolean)
                .join(" · ")}
              value={ENTRY_STATUS_LABELS[entry.status as EntryStatus]}
              onPress={
                entry.editable
                  ? () =>
                      Alert.alert(formatMinutes(entry.minutes), entry.projectName ?? undefined, [
                        { text: "Edit", onPress: () =>
                            router.push({
                              pathname: "/time-form",
                              params: {
                                entry: JSON.stringify({
                                  id: entry.id,
                                  day: entry.day,
                                  minutes: entry.minutes,
                                  projectId: entry.projectId,
                                  taskId: entry.taskId,
                                  billable: entry.billable,
                                  notes: entry.notes,
                                  userId: entry.userId,
                                  personId: entry.personId,
                                }),
                              },
                            }) },
                        { text: "Delete", style: "destructive", onPress: () => void run(() => remove({ entryId: entry.id })) },
                        { text: "Cancel", style: "cancel" },
                      ])
                  : undefined
              }
            />
          ))}
        </Section>
        {config.data?.approvals && drafts.length ? (
          <Section>
            <ActionRow
              icon="upload"
              label={`Submit ${drafts.length} entr${drafts.length === 1 ? "y" : "ies"} for approval`}
              onPress={() => void run(() => decide({ entryIds: drafts.map((entry) => entry.id as Id<"timeEntries">), decision: "submit" }))}
            />
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
