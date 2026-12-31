import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { PROJECT_ASSET_ROLE_LABELS, PROJECT_STATUS_LABELS, PROJECT_STATUSES, type ProjectAssetRole, type ProjectStatus } from "@itam/shared";
import { Picker, Row, Text } from "@expo/ui";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Linking } from "react-native";
import { ActionRow, Field, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDay, formatMoney, whole } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { formatTicketNumber, openInProviderLabel, ticketingProviderLabel } from "~/lib/ticketing";
import { useTrips } from "~/lib/trips";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function ProjectDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const projectId = id as Id<"projects">;
  const router = useRouter();
  const theme = useTheme();
  const { can, has } = useSession();
  const trips = useTrips();
  const { run } = useRun();
  const detail = useLive(api.projects.get, { projectId });
  const taskFeature = !!detail.data?.features.includes("projectTasks");
  const tasks = useLive(api.projects.tasks, taskFeature ? { projectId } : "skip");
  const links = useLive(api.projects.links, can("assets.read") || can("inventory.read") || can("support.read") ? { projectId } : "skip");
  const setStatus = useMutation(api.projects.setStatus);
  const addTask = useMutation(api.projects.addTask);
  const setTaskDone = useMutation(api.projects.setTaskDone);
  const unlink = useMutation(api.projects.unlink);
  const [newTask, setNewTask] = useState("");
  const [taskKey, setTaskKey] = useState(0);

  if (detail.status === "loading") return <Loading />;
  if (detail.status === "error") return <Message icon="warning" title="Couldn't load" message={detail.error} />;
  const d = detail.data;
  const p = d.project;
  const l = links.data;
  const confirmUnlink = (linkId: string, label: string) =>
    Alert.alert(`Unlink ${label}?`, undefined, [
      { text: "Cancel", style: "cancel" },
      { text: "Unlink", style: "destructive", onPress: () => void run(() => unlink({ linkId: linkId as Id<"projectLinks"> })) },
    ]);
  const submitTask = () => {
    const title = newTask.trim();
    if (!title) return;
    setNewTask("");
    setTaskKey((key) => key + 1);
    void run(() => addTask({ projectId, title }));
  };

  return (
    <>
      <Stack.Screen options={{ title: p.name, headerLargeTitle: false }} />
      <FormScreen>
        <Section>
          <InfoRow label="Status" value={`${PROJECT_STATUS_LABELS[p.status as ProjectStatus]}${p.code ? ` · ${p.code}` : ""}`} />
          {p.description ? <Text textStyle={{ color: theme.text }}>{p.description}</Text> : null}
          {p.ownerName ? <InfoRow label="Owner" value={p.ownerName} /> : null}
          {p.startDay || p.dueDay ? <InfoRow label="Dates" value={`${p.startDay ? formatDay(p.startDay) : "…"} → ${p.dueDay ? formatDay(p.dueDay) : "…"}`} /> : null}
          {p.costCenter ? <InfoRow label="Cost center" value={p.costCenter} /> : null}
          {p.budgetMinor != null && p.budgetCurrency && d.features.includes("projectCosts") ? (
            <InfoRow label="Budget" value={formatMoney(p.budgetMinor, p.budgetCurrency)} />
          ) : null}
          {d.members.length ? <InfoRow label="Members" value={d.members.map((m) => m.name).join(", ")} /> : null}
          {d.locations.map((place) => (
            <NavRow key={place.id} icon="location" title={place.path} onPress={() => router.push(routes.location(place.id))} />
          ))}
        </Section>

        {d.canEdit ? (
          <Section>
            <Picker selectedValue={p.status} onValueChange={(value) => void run(() => setStatus({ projectId, status: value as ProjectStatus }))}>
              {PROJECT_STATUSES.map((value) => (
                <Picker.Item key={value} label={`Status: ${PROJECT_STATUS_LABELS[value]}`} value={value} />
              ))}
            </Picker>
          </Section>
        ) : null}

        {!p.isArchived ? (
          <Section>
            <NavRow
              icon="sparkles"
              title="Draft project plan"
              subtitle="Checklist, timeline, equipment & budget"
              onPress={() => router.push(routes.projectPlan(projectId))}
            />
            {has("mileage") ? <NavRow icon="car" title="Log a trip" onPress={() => router.push({ pathname: "/trip-form", params: { projectId } })} /> : null}
            {has("mileage") && !trips.active ? <NavRow icon="location" title="Start a GPS trip" onPress={() => void trips.start(projectId)} /> : null}
            {has("timeLog") ? <NavRow icon="clock" title="Log time" onPress={() => router.push({ pathname: "/time-form", params: { projectId } })} /> : null}
          </Section>
        ) : null}

        {taskFeature && tasks.data ? (
          <Section title="Tasks">
            {tasks.data.tasks.map((task) => (
              <NavRow
                key={task.id}
                icon={task.done ? "checkCircle" : "task"}
                iconColor={task.done ? theme.success : theme.secondaryText}
                title={task.title}
                subtitle={[task.assigneeName, task.dueDay ? formatDay(task.dueDay) : null].filter(Boolean).join(" · ") || undefined}
                onPress={tasks.data!.canEdit || task.mine ? () => void run(() => setTaskDone({ taskId: task.id, done: !task.done })) : undefined}
              />
            ))}
            {tasks.data.canEdit ? (
              <Row key={taskKey} spacing={8} alignment="center">
                <Field placeholder="Add a task" returnKeyType="done" onChangeText={setNewTask} onSubmitEditing={submitTask} />
                <ActionRow icon="add" label="Add" disabled={!newTask.trim()} onPress={submitTask} />
              </Row>
            ) : null}
          </Section>
        ) : null}

        {l && l.assets.length ? (
          <Section title="Assets">
            {l.assets.map((asset) => (
              <NavRow
                key={asset.linkId}
                icon="assets"
                title={asset.assetTag}
                subtitle={asset.name}
                value={PROJECT_ASSET_ROLE_LABELS[asset.role as ProjectAssetRole] ?? asset.role}
                onPress={() => router.push(routes.asset(asset.assetId))}
              />
            ))}
          </Section>
        ) : null}

        {l && l.can?.invoices && (l.invoices.length || d.canEdit) ? (
          <Section title="Invoices">
            {l.invoices.map((link) => (
              <NavRow
                key={link.linkId}
                icon="document"
                title={link.invoiceNumber ?? link.fileName}
                subtitle={link.vendor ?? undefined}
                value={link.amountMinor != null ? formatMoney(link.amountMinor, link.currency ?? "USD") : undefined}
                onPress={() =>
                  d.canEdit
                    ? Alert.alert(link.invoiceNumber ?? link.fileName, undefined, [
                        { text: "Open invoice", onPress: () => router.push(routes.invoice(link.invoiceId)) },
                        { text: "Unlink", style: "destructive", onPress: () => confirmUnlink(link.linkId, link.invoiceNumber ?? link.fileName) },
                        { text: "Cancel", style: "cancel" },
                      ])
                    : router.push(routes.invoice(link.invoiceId))
                }
              />
            ))}
            {d.canEdit ? <ActionRow icon="link" label="Link an invoice" onPress={() => router.push({ pathname: "/project-link", params: { projectId, kind: "invoice" } })} /> : null}
          </Section>
        ) : null}

        {l && l.can?.tickets && (l.tickets.length || d.canEdit) ? (
          <Section title="Support tickets">
            {l.tickets.map((link) => {
              const ticketNum = formatTicketNumber(link.externalTicketId ?? link.freshdeskTicketId, link.provider);
              const providerName = ticketingProviderLabel(link.provider, link.providerLabel);
              return (
                <NavRow
                  key={link.linkId}
                  title={`${ticketNum} ${link.subject}`.trim()}
                  subtitle={providerName}
                  value={link.status.charAt(0).toUpperCase() + link.status.slice(1)}
                  onPress={() =>
                    Alert.alert(ticketNum || link.subject, `${providerName} · ${link.subject}`, [
                      ...(link.url
                        ? [{ text: openInProviderLabel(link.provider, link.providerLabel), onPress: () => void Linking.openURL(link.url!) }]
                        : []),
                      ...(d.canEdit ? [{ text: "Unlink", style: "destructive" as const, onPress: () => confirmUnlink(link.linkId, ticketNum || link.subject) }] : []),
                      { text: "Cancel", style: "cancel" as const },
                    ])
                  }
                />
              );
            })}
            {d.canEdit ? <ActionRow icon="link" label="Link a ticket" onPress={() => router.push({ pathname: "/project-link", params: { projectId, kind: "ticket" } })} /> : null}
          </Section>
        ) : null}

        {l && l.stock.length ? (
          <Section title="Stock issued">
            {l.stock.map((row, index) => (
              <InfoRow key={index} label={row.name} value={`${whole(row.quantity)} ${row.unit}`} />
            ))}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
