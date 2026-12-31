import { api } from "@itam/convex/api";
import type { PersonLifecycle } from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { HeaderButton } from "~/components/header";
import { EmptyState, FormScreen, InfoRow, Loading, LoadMore, Message, NavRow, Section } from "~/components/ui";
import { useLive, useLivePage } from "~/lib/data";
import { whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

type DirStatus = "" | "active" | "disabled" | "departed";

export default function PeopleScreen() {
  const { has } = useSession();
  const theme = useTheme();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());

  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [dirStatus, setDirStatus] = useState<DirStatus>("");
  const [department, setDepartment] = useState("");
  const [costCenter, setCostCenter] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [lifecycle, setLifecycle] = useState<PersonLifecycle | "">("");

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const facets = useLive(api.directory.facets, {});
  const stats = useLive(api.people.stats, {});
  const hasDirectory = facets.data?.hasDirectory ?? false;

  const dirPage = useLivePage(
    api.directory.listPeople,
    facets.status === "ready" && hasDirectory
      ? {
          search: debounced || undefined,
          status: dirStatus || undefined,
          department: department || undefined,
          costCenter: costCenter || undefined,
          showHidden: showHidden || undefined,
        }
      : "skip",
    { initialNumItems: 40 },
  );

  const accountPage = useLivePage(
    api.people.listPage,
    facets.status === "ready" && !hasDirectory
      ? {
          search: debounced || undefined,
          lifecycle: lifecycle || undefined,
        }
      : "skip",
    { initialNumItems: 40 },
  );

  return (
    <>
      <ScreenOptions
        options={{
          title: "People",
          headerSearchBarOptions: {
            placeholder: "Name, email, title, or department",
            onChangeText: (event) => setQuery(event.nativeEvent.text),
          },
        }}
        columnRight={
          has("receipts")
            ? () => <HeaderButton icon="signature" label="Receipts" onPress={() => router.push(routes.receipts)} />
            : undefined
        }
      />
      {!inColumn && has("receipts") ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button onPress={() => router.push(routes.receipts)}>Receipts</Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}

      {facets.status === "loading" && !facets.data ? (
        <Loading />
      ) : facets.status === "error" ? (
        <Message icon="warning" title="Couldn't load people" message={facets.error} />
      ) : (
        <FormScreen>
          {stats.data ? (
            <Section>
              {hasDirectory && facets.data ? (
                <InfoRow label="Directory people" value={whole(facets.data.visible)} />
              ) : null}
              <InfoRow label="Nidus accounts" value={whole(stats.data.total)} />
              <InfoRow label="Offboarding" value={whole(stats.data.offboarding)} />
              <InfoRow label="Holding gear" value={whole(stats.data.holding)} />
              {facets.data && facets.data.departedWithAssets > 0 ? (
                <InfoRow label="Departed with gear" value={whole(facets.data.departedWithAssets)} />
              ) : null}
            </Section>
          ) : null}

          {has("lifecycle") ? (
            <Section>
              <NavRow
                icon="checklist"
                title="Onboarding & offboarding"
                subtitle="Checklists, templates & scheduled handoffs"
                onPress={() => router.push(routes.lifecycle)}
              />
            </Section>
          ) : null}

          {hasDirectory && facets.data ? (
            <Section>
              <Picker selectedValue={dirStatus} onValueChange={(v) => setDirStatus(v as DirStatus)}>
                <Picker.Item label="All statuses" value="" />
                <Picker.Item label={`Active (${whole(facets.data.statusCounts.active)})`} value="active" />
                <Picker.Item label={`Disabled (${whole(facets.data.statusCounts.disabled)})`} value="disabled" />
                <Picker.Item label={`Departed (${whole(facets.data.statusCounts.departed)})`} value="departed" />
              </Picker>
              {facets.data.departments.length > 0 ? (
                <Picker selectedValue={department} onValueChange={(v) => setDepartment(String(v))}>
                  <Picker.Item label="All departments" value="" />
                  {facets.data.departments.map((d) => (
                    <Picker.Item key={d} label={`Dept: ${d}`} value={d} />
                  ))}
                </Picker>
              ) : null}
              {facets.data.costCenters.length > 0 ? (
                <Picker selectedValue={costCenter} onValueChange={(v) => setCostCenter(String(v))}>
                  <Picker.Item label="All cost centers" value="" />
                  {facets.data.costCenters.map((cc) => (
                    <Picker.Item key={cc} label={`Cost center: ${cc}`} value={cc} />
                  ))}
                </Picker>
              ) : null}
              {facets.data.unlicensedHidden > 0 || showHidden ? (
                <Switch label="Show unlicensed" value={showHidden} onValueChange={setShowHidden} />
              ) : null}
            </Section>
          ) : (
            <Section>
              <Picker selectedValue={lifecycle} onValueChange={(v) => setLifecycle(v as PersonLifecycle | "")}>
                <Picker.Item label="All statuses" value="" />
                <Picker.Item label="Active" value="active" />
                <Picker.Item label="Offboarding" value="offboarding" />
                <Picker.Item label="Offboarded" value="offboarded" />
              </Picker>
            </Section>
          )}

          <Section>
            {hasDirectory ? (
              <>
                {dirPage.results.map((person) => {
                  const warn = person.departedWithAssets > 0;
                  const target = person.userId
                    ? ({ pathname: "/person/[id]", params: { id: person.userId, personId: person.id } } as const)
                    : routes.directoryPerson(person.id);
                  return (
                    <NavRow
                      key={person.id}
                      icon={warn ? "warning" : "person"}
                      iconColor={warn ? theme.danger : undefined}
                      title={person.displayName}
                      subtitle={
                        [
                          person.jobTitle,
                          person.department,
                          person.costCenter,
                          person.mail ?? person.userPrincipalName,
                          warn ? `Departed with ${whole(person.departedWithAssets)} asset${person.departedWithAssets === 1 ? "" : "s"}` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || undefined
                      }
                      value={
                        person.status !== "active"
                          ? person.status.charAt(0).toUpperCase() + person.status.slice(1)
                          : person.userId
                            ? undefined
                            : "Directory"
                      }
                      onPress={() => router.push(target as never)}
                      selected={isSelected(person.userId ? routes.person(person.userId) : routes.directoryPerson(person.id))}
                    />
                  );
                })}
                {dirPage.status === "Exhausted" && dirPage.results.length === 0 ? (
                  <EmptyState icon="people" title="No matching people" />
                ) : null}
                <LoadMore status={dirPage.status} onLoad={() => dirPage.loadMore(40)} />
              </>
            ) : (
              <>
                {accountPage.results.map((person) => (
                  <NavRow
                    key={person.id}
                    icon="person"
                    title={person.displayName}
                    subtitle={[person.jobTitle, person.department, person.email].filter(Boolean).join(" · ") || undefined}
                    value={
                      person.activeAssignmentCount > 0
                        ? `${whole(person.activeAssignmentCount)} held`
                        : person.lifecycle !== "active"
                          ? person.lifecycle
                          : undefined
                    }
                    onPress={() => router.push(routes.person(person.id))}
                    selected={isSelected(routes.person(person.id))}
                  />
                ))}
                {accountPage.status === "Exhausted" && accountPage.results.length === 0 ? (
                  <EmptyState icon="people" title="No matching people" />
                ) : null}
                <LoadMore status={accountPage.status} onLoad={() => accountPage.loadMore(40)} />
              </>
            )}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
