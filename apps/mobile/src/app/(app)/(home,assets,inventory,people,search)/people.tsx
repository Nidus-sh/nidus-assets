import { api } from "@itam/convex/api";
import { Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { FormScreen, InfoRow, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useLive } from "~/lib/data";
import { whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function PeopleScreen() {
  const { has } = useSession();
  const router = useListRouter();
  const [showHidden, setShowHidden] = useState(false);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const people = useLive(api.people.searchRecipients, { search: debounced, limit: 100, showHidden });
  const stats = useLive(api.people.stats, {});

  return (
    <>
      <ScreenOptions
        options={{
          title: "People",
          headerSearchBarOptions: { placeholder: "Name or email", onChangeText: (event) => setQuery(event.nativeEvent.text) },
        }}
      />
      {has("receipts") ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button onPress={() => router.push(routes.receipts)}>Receipts</Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      {(people.status === "loading" && !people.data) || (stats.status === "loading" && !stats.data) ? (
        <Loading />
      ) : people.status === "error" ? (
        <Message icon="warning" title="Couldn't load" message={people.error} />
      ) : (
        <FormScreen>
          {stats.data ? (
            <Section>
              <InfoRow label="Accounts" value={whole(stats.data.total)} />
              <InfoRow label="Offboarding" value={whole(stats.data.offboarding)} />
              <InfoRow label="Holding gear" value={whole(stats.data.holding)} />
            </Section>
          ) : null}
          {people.data.hidingUnlicensed || showHidden ? (
            <Section>
              <Switch label="Show unlicensed" value={showHidden} onValueChange={setShowHidden} />
            </Section>
          ) : null}
          <Section>
            {people.data.recipients.map((person) => (
              <NavRow
                key={person.key}
                icon="person"
                title={person.displayName}
                subtitle={person.detail ?? person.email ?? undefined}
                value={person.userId ? undefined : "Directory"}
                onPress={() =>
                  router.push(
                    person.userId
                      ? { pathname: "/person/[id]", params: { id: person.userId, personId: person.personId ?? "" } }
                      : routes.directoryPerson(person.personId ?? ""),
                  )
                }
              />
            ))}
            {people.data.recipients.length === 0 ? <NavRow title="No people" /> : null}
            {people.data.more ? (
              <SectionFooter>
                <Note>Showing the first 100. Search to find someone else.</Note>
              </SectionFooter>
            ) : null}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
