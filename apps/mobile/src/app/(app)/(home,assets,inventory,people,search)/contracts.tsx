import { api } from "@itam/convex/api";
import { CONTRACT_KIND_LABELS, type ContractState } from "@itam/shared";
import { Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { formatDay } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

function stateSummary(
  state: ContractState,
  decisionDay: string | null,
  daysToDecision: number | null,
  endDay: string | null,
) {
  if (state === "no_end") return "No end date";
  if (state === "ended") return `Ended ${formatDay(endDay)}`;
  if (state === "decision_passed") return `Notice passed · ends ${formatDay(endDay)}`;
  if (state === "decide_soon") {
    return daysToDecision === 0 ? "Decide today" : `Decide in ${daysToDecision}d`;
  }
  return `Decide by ${formatDay(decisionDay)}`;
}

export default function ContractsScreen() {
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const theme = useTheme();
  const { has } = useSession();
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const enabled = has("contracts");
  const list = useLive(api.contracts.list, enabled ? (archived ? { includeArchived: true } : {}) : "skip");
  const aiStatus = useLive(api.contractImport.status, enabled && list.data?.canManage ? {} : "skip");

  if (!enabled) {
    return (
      <>
        <ScreenOptions options={{ title: "Contracts" }} />
        <Message icon="document" title="Contracts is off" message="An admin can turn Contracts on in Administration → Features." />
      </>
    );
  }

  const term = search.trim().toLowerCase();
  const visible = (list.data?.contracts ?? []).filter(
    (contract) =>
      !term ||
      contract.name.toLowerCase().includes(term) ||
      (contract.vendor ?? "").toLowerCase().includes(term) ||
      (contract.reference ?? "").toLowerCase().includes(term) ||
      CONTRACT_KIND_LABELS[contract.kind].toLowerCase().includes(term),
  );

  const openAddContract = () => {
    if (aiStatus.data?.enabled) {
      Alert.alert("Add contract", undefined, [
        { text: "Read PDF with AI", onPress: () => router.push(routes.contractRead()) },
        { text: "Add contract manually", onPress: () => router.push(routes.contractForm()) },
        { text: "Cancel", style: "cancel" },
      ]);
    } else {
      router.push(routes.contractForm());
    }
  };

  return (
    <>
      <ScreenOptions
        options={{
          title: "Contracts",
          headerSearchBarOptions: {
            placeholder: "Contract, vendor, or number",
            onChangeText: (event) => setSearch(event.nativeEvent.text),
          },
        }}
        columnRight={list.data?.canManage ? () => <HeaderButton icon="add" label="Add contract" onPress={openAddContract} /> : undefined}
      />
      {!inColumn && list.data?.canManage ? (
        <Stack.Toolbar placement="right">
          {aiStatus.data?.enabled ? (
            <Stack.Toolbar.Menu icon={toolbarIcons.add()} accessibilityLabel="Add contract">
              <Stack.Toolbar.MenuAction onPress={() => router.push(routes.contractRead())}>
                Read PDF with AI
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction onPress={() => router.push(routes.contractForm())}>
                Add contract manually
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          ) : (
            <Stack.Toolbar.Button
              icon={toolbarIcons.add()}
              accessibilityLabel="Add contract"
              onPress={() => router.push(routes.contractForm())}
            />
          )}
        </Stack.Toolbar>
      ) : null}

      {list.status === "loading" && !list.data ? (
        <Loading />
      ) : list.status === "error" ? (
        <Message icon="warning" title="Couldn't load contracts" message={list.error} />
      ) : (
        <FormScreen>
          {list.data?.canManage && aiStatus.data?.enabled ? (
            <Section>
              <NavRow
                icon="sparkles"
                iconColor={theme.tint}
                title="Read contract PDF with AI"
                subtitle="Extract renewal terms with page and clause citations"
                onPress={() => router.push(routes.contractRead())}
              />
            </Section>
          ) : null}

          <Section>
            <Switch label="Include archived" value={archived} onValueChange={setArchived} />
          </Section>

          <Section>
            {visible.length === 0 ? <NavRow title={list.data.contracts.length === 0 ? "No contracts yet" : "No matches"} /> : null}
            {visible.map((contract) => (
              <NavRow
                key={contract.id}
                icon="document"
                iconColor={
                  contract.state === "decision_passed"
                    ? theme.danger
                    : contract.state === "decide_soon"
                      ? theme.warning
                      : undefined
                }
                title={contract.name}
                subtitle={[contract.vendor, CONTRACT_KIND_LABELS[contract.kind], contract.isArchived ? "Archived" : null]
                  .filter(Boolean)
                  .join(" · ")}
                value={stateSummary(contract.state, contract.decisionDay, contract.daysToDecision, contract.endDay)}
                onPress={() => router.push(routes.contract(contract.id))}
                selected={isSelected(routes.contract(contract.id))}
              />
            ))}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
