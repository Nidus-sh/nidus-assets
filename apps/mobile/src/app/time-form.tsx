import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { formatMinutes, parseDuration } from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { DateRow } from "~/components/date-row";
import { ProjectPicker } from "~/components/pickers";
import { HeaderTextButton } from "~/components/sheet";
import { ErrorNote, Field, FormScreen, Note, Section, SectionFooter } from "~/components/ui";
import { addDraft, isOffline } from "~/lib/drafts";
import { errorMessage, useLive } from "~/lib/data";
import { dayString, parseDay } from "~/lib/format";
import { useSession } from "~/lib/session";

/** Log time (optionally against a project and task), or edit an entry (`?entryId=`). */
export default function TimeFormSheet() {
  const params = useLocalSearchParams<{ projectId?: string; entry?: string }>();
  const { access, modules, can, has } = useSession();
  const config = useLive(api.timeEntries.config, {});
  const fallbackConfig: Config = {
    entriesNeedProject: modules?.entriesNeedProject ?? false,
    approvals: has("approvals"),
    projects: has("projects"),
    tasks: has("projectTasks"),
    canManage: can("timesheets.approve"),
    hasLaborRate: false,
    me: {
      userId: (access?.user?.id ?? "") as Id<"users">,
      name: access?.user?.displayName ?? "",
    },
  };
  let existing: Existing | null = null;
  try {
    existing = params.entry ? (JSON.parse(params.entry) as Existing) : null;
  } catch {
    existing = null;
  }
  return <TimeForm config={config.data ?? fallbackConfig} existing={existing} projectId={params.projectId ?? null} />;
}

type Config = NonNullable<ReturnType<typeof useLive<typeof api.timeEntries.config>>["data"]>;
/** The entry being edited, passed from the Time list. */
type Existing = {
  id: Id<"timeEntries">;
  day: string;
  minutes: number;
  projectId: string | null;
  taskId: string | null;
  billable: boolean;
  notes: string | null;
  userId: string | null;
  personId: string | null;
};

function TimeForm({ config, existing, projectId }: { config: Config; existing: Existing | null; projectId: string | null }) {
  const router = useRouter();
  const convex = useConvex();
  const { draftAccount } = useSession();
  const [day, setDay] = useState<Date | null>(existing ? parseDay(existing.day) : new Date());
  const [duration, setDuration] = useState(existing ? formatMinutes(existing.minutes) : "");
  const [project, setProject] = useState<string | null>(existing?.projectId ?? projectId);
  const [taskId, setTaskId] = useState<string>(existing?.taskId ?? "");
  const [billable, setBillable] = useState(existing?.billable ?? false);
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tasks = useLive(api.projects.tasks, config.tasks && project ? { projectId: project as Id<"projects"> } : "skip");
  const minutes = parseDuration(duration);
  const canSave = minutes != null && !!day && !busy && (!config.entriesNeedProject || !!project);

  async function save(submit: boolean) {
    if (minutes == null || !day) return;
    setBusy(true);
    setError(null);
    const input = {
      day: dayString(day),
      projectId: (project ?? undefined) as Id<"projects"> | undefined,
      taskId: (project && taskId ? taskId : undefined) as Id<"projectTasks"> | undefined,
      minutes,
      billable,
      notes: notes.trim() || undefined,
      submit: submit || undefined,
    };
    try {
      if (existing) {
        await convex.mutation(api.timeEntries.update, {
          ...input,
          entryId: existing.id,
          userId: (existing.userId ?? undefined) as Id<"users"> | undefined,
          personId: (existing.userId ? undefined : (existing.personId ?? undefined)) as Id<"directoryPeople"> | undefined,
        } as never);
      } else {
        await convex.mutation(api.timeEntries.create, input as never);
      }
      router.back();
    } catch (caught) {
      if (!existing && isOffline(caught) && draftAccount) {
        await addDraft("time", draftAccount, input);
        Alert.alert("Saved on this device", "Nidus couldn't be reached. The time is sent when you're back online.");
        router.back();
      } else setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen
        options={{
          title: existing ? "Edit time" : "Log time",
          headerLeft: () => <HeaderTextButton label="Cancel" onPress={() => router.back()} />,
          headerRight: () =>
            config.approvals ? (
              <HeaderTextButton
                label="Save"
                bold
                disabled={!canSave}
                onPress={() =>
                  Alert.alert("Save time", undefined, [
                    { text: "Save draft", onPress: () => void save(false) },
                    { text: "Save and submit", onPress: () => void save(true) },
                    { text: "Cancel", style: "cancel" },
                  ])
                }
              />
            ) : (
              <HeaderTextButton label={busy ? "Saving…" : "Save"} bold disabled={!canSave} onPress={() => void save(false)} />
            ),
        }}
      />
      <FormScreen>
        <Section>
          <DateRow title="Date" value={day} onChange={setDay} optional={false} />
          <Field placeholder="Time, e.g. 1:30" defaultValue={duration} keyboardType="numbers-and-punctuation" onChangeText={setDuration} />
          {config.projects ? (
            <ProjectPicker
              value={project}
              onChange={(id) => {
                setProject(id);
                setTaskId("");
              }}
            />
          ) : null}
          {config.tasks && project && (tasks.data?.tasks.filter((t) => !t.done).length ?? 0) > 0 ? (
            <Picker selectedValue={taskId} onValueChange={(value) => setTaskId(String(value))}>
              <Picker.Item label="No task" value="" />
              {tasks.data!.tasks
                .filter((t) => !t.done)
                .map((t) => (
                  <Picker.Item key={t.id} label={t.title} value={t.id} />
                ))}
            </Picker>
          ) : null}
          <Switch label="Billable" value={billable} onValueChange={setBillable} />
          <Field placeholder="Notes" defaultValue={notes} multiline onChangeText={setNotes} />
          {minutes != null ? (
            <SectionFooter>
              <Note>{`${formatMinutes(minutes)} hours`}</Note>
            </SectionFooter>
          ) : config.entriesNeedProject && !project ? (
            <SectionFooter>
              <Note>Choose a project. Your company asks for one on every entry.</Note>
            </SectionFooter>
          ) : null}
        </Section>
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
