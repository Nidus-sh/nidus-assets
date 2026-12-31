import { api } from "@itam/convex/api";
import { Picker } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { EmptyState, FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { formatDay } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function LifecycleScreen() {
  const { can, has } = useSession();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const [status, setStatus] = useState<"open" | "done" | "cancelled">("open");

  const enabled = has("lifecycle");
  const list = useLive(api.lifecycle.list, enabled && can("people.read") ? { status } : "skip");

  if (!enabled) {
    return (
      <>
        <ScreenOptions options={{ title: "Onboarding" }} />
        <Message
          icon="checklist"
          title="Lifecycle is off"
          message="An admin can turn Onboarding and offboarding on in Administration → Features."
        />
      </>
    );
  }

  const canManage = Boolean(list.data?.canManage);

  return (
    <>
      <ScreenOptions
        options={{ title: "Onboarding & offboarding" }}
        columnRight={
          canManage
            ? () => <HeaderButton icon="add" label="Start checklist" onPress={() => router.push(routes.lifecycleStart())} />
            : undefined
        }
      />
      {!inColumn && canManage ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={toolbarIcons.add()}
            accessibilityLabel="Start checklist"
            onPress={() => router.push(routes.lifecycleStart())}
          />
        </Stack.Toolbar>
      ) : null}

      {list.status === "loading" && !list.data ? (
        <Loading />
      ) : list.status === "error" ? (
        <Message icon="warning" title="Couldn't load checklists" message={list.error} />
      ) : (
        <FormScreen>
          <Section>
            <NavRow
              icon="list"
              title="Checklist templates"
              subtitle="Steps and auto-start rules for hires and leavers"
              onPress={() => router.push(routes.lifecycleTemplates)}
            />
            <Picker selectedValue={status} onValueChange={(v) => setStatus(v as "open" | "done" | "cancelled")}>
              <Picker.Item label="Open checklists" value="open" />
              <Picker.Item label="Completed" value="done" />
              <Picker.Item label="Cancelled" value="cancelled" />
            </Picker>
          </Section>

          <Section>
            {list.data.checklists.length === 0 ? (
              <EmptyState
                icon="checklist"
                title={status === "open" ? "No open checklists" : "No checklists"}
                message={
                  status === "open"
                    ? "Start an onboarding or offboarding checklist, or turn on auto-start templates."
                    : undefined
                }
              />
            ) : null}
            {list.data.checklists.map((row) => (
              <NavRow
                key={row.id}
                icon={row.kind === "onboarding" ? "personCheck" : "signOut"}
                title={row.personName}
                subtitle={[
                  row.kind === "onboarding" ? "Onboarding" : "Offboarding",
                  row.dueDay ? `Due ${formatDay(row.dueDay)}` : null,
                  row.ownerName ? `Owner: ${row.ownerName}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={`${row.progress.done}/${row.progress.total}`}
                onPress={() => router.push(routes.lifecycleDetail(row.id))}
                selected={isSelected(routes.lifecycleDetail(row.id))}
              />
            ))}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
