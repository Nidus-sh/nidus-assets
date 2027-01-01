import { api } from "@itam/convex/api";
import { PROJECT_STATUS_LABELS, type ProjectStatus } from "@itam/shared";
import { Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function ProjectsScreen() {
  const { can } = useSession();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const canWrite = can("projects.write");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [openOnly, setOpenOnly] = useState(true);
  const [mine, setMine] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const list = useLive(api.projects.list, { search: debounced || undefined, status: openOnly ? "open" : undefined, mine: mine || undefined });
  return (
    <>
      <ScreenOptions
        options={{ title: "Projects", headerSearchBarOptions: { placeholder: "Name, code, or cost center", onChangeText: (event) => setSearch(event.nativeEvent.text) } }}
        columnRight={canWrite ? () => <HeaderButton icon="add" label="New project" onPress={() => router.push(routes.projectForm())} /> : undefined}
      />
      {!inColumn && canWrite ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={toolbarIcons.add()}
            accessibilityLabel="New project"
            onPress={() => router.push(routes.projectForm())}
          />
        </Stack.Toolbar>
      ) : null}
      {list.status === "loading" && !list.data ? (
        <Loading />
      ) : list.status === "error" ? (
        <Message icon="warning" title="Couldn't load" message={list.error} />
      ) : (
        <FormScreen>
          <Section>
            <Switch label="Open only" value={openOnly} onValueChange={setOpenOnly} />
            <Switch label="Mine" value={mine} onValueChange={setMine} />
          </Section>
          <Section>
            {list.data.projects.length === 0 ? <NavRow title="No projects" /> : null}
            {list.data.projects.map((project) => (
              <NavRow
                key={project.id}
                icon="folder"
                title={project.name}
                subtitle={[project.code, project.ownerName, project.openTasks != null ? `${whole(project.openTasks)} open tasks` : null].filter(Boolean).join(" · ") || undefined}
                value={PROJECT_STATUS_LABELS[project.status as ProjectStatus]}
                onPress={() => router.push(routes.project(project.id))} selected={isSelected(routes.project(project.id))}
              />
            ))}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
