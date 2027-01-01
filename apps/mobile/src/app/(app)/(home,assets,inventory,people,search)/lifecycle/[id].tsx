import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { Row } from "@expo/ui";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Linking } from "react-native";
import { DateRow } from "~/components/date-row";
import { toolbarIcons } from "~/components/toolbar";
import { ActionRow, Field, FormScreen, InfoRow, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { dayString, formatDate, formatDay, parseDay } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function LifecycleDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const checklistId = id as Id<"lifecycleChecklists">;
  const router = useRouter();
  const theme = useTheme();
  const { access } = useSession();
  const { busy, run } = useRun();

  const detail = useLive(api.lifecycle.get, { checklistId });
  const setTaskDone = useMutation(api.lifecycle.setTaskDone);
  const addTask = useMutation(api.lifecycle.addTask);
  const freeSeats = useMutation(api.lifecycle.freeSeats);
  const closeChecklist = useMutation(api.lifecycle.close);
  const issueReturnReceipt = useMutation(api.lifecycle.issueReturnReceipt);
  const completeScheduled = useMutation(api.scheduledCheckouts.completeNow);
  const cancelScheduled = useMutation(api.scheduledCheckouts.cancel);
  const requestReturn = useMutation(api.remoteReturns.request);
  const advanceReturn = useMutation(api.remoteReturns.advance);

  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [editingReturnId, setEditingReturnId] = useState<string | null>(null);
  const [retAddress, setRetAddress] = useState("");
  const [retDue, setRetDue] = useState<Date | null>(null);
  const [retEmail, setRetEmail] = useState("");
  const [retLabelUrl, setRetLabelUrl] = useState("");
  const [retTracking, setRetTracking] = useState("");

  if (detail.status === "loading" && !detail.data) return <Loading />;
  if (detail.status === "error") return <Message icon="warning" title="Couldn't load checklist" message={detail.error} />;
  if (!detail.data) return <Message icon="checklist" title="Checklist not found" />;

  const d = detail.data;
  const c = d.checklist;
  const isOpen = c.status === "open";
  const locationScoped = Boolean(access && "locationScope" in access && access.locationScope);

  async function submitNewTask() {
    const title = newTaskTitle.trim();
    if (!title) return;
    await run(async () => {
      await addTask({ checklistId, title });
      setNewTaskTitle("");
    });
  }

  return (
    <>
      <Stack.Screen
        options={{
          title: `${c.personName} · ${c.kind === "onboarding" ? "Onboarding" : "Offboarding"}`,
          headerLargeTitle: false,
        }}
      />
      {d.canManage && isOpen ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={toolbarIcons.more()} accessibilityLabel="More">
            {d.progress.complete ? (
              <Stack.Toolbar.MenuAction
                icon={toolbarIcons.check()}
                onPress={() => void run(() => closeChecklist({ checklistId, outcome: "done" }))}
              >
                Complete checklist
              </Stack.Toolbar.MenuAction>
            ) : null}
            <Stack.Toolbar.MenuAction
              onPress={() =>
                Alert.alert("Cancel checklist?", "Open tasks remain recorded on this cancelled checklist.", [
                  { text: "Keep open", style: "cancel" },
                  {
                    text: "Cancel checklist",
                    style: "destructive",
                    onPress: () => void run(() => closeChecklist({ checklistId, outcome: "cancelled" })),
                  },
                ])
              }
            >
              Cancel checklist
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}

      <FormScreen>
        <Section title="Summary">
          <NavRow
            icon="person"
            title={c.personName}
            subtitle={[c.personTitle, c.personDepartment, c.personEmail].filter(Boolean).join(" · ") || undefined}
            value="Open person"
            onPress={() => router.push(routes.directoryPerson(c.personId))}
          />
          <InfoRow label="Type" value={c.kind === "onboarding" ? "Onboarding" : "Offboarding"} />
          <InfoRow label="Status" value={c.status.charAt(0).toUpperCase() + c.status.slice(1)} />
          <InfoRow label="Progress" value={`${d.progress.done} of ${d.progress.total} tasks`} />
          {c.dueDay ? <InfoRow label="Due" value={formatDay(c.dueDay)} /> : null}
          {c.ownerName ? <InfoRow label="Owner" value={c.ownerName} /> : null}
        </Section>

        <Section title={`Tasks (${d.progress.done}/${d.progress.total})`}>
          {d.tasks.map((task) => (
            <NavRow
              key={task.id}
              icon={task.done ? "checkCircle" : "checkCircleOutline"}
              iconColor={task.done ? theme.success : theme.secondaryText}
              title={task.title}
              subtitle={
                [
                  task.description,
                  task.kind === "free_licenses" && task.heldSeats > 0 ? `${task.heldSeats} active license seats` : null,
                  task.kind === "return_assets" && task.heldAssets.length > 0
                    ? `${task.heldAssets.length} held devices`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || undefined
              }
              onPress={() => {
                if (!d.canManage || !isOpen) return;
                const actions: Array<{ text: string; style?: "cancel" | "destructive"; onPress?: () => void }> = [
                  {
                    text: task.done ? "Mark incomplete" : "Mark done",
                    onPress: () => void run(() => setTaskDone({ taskId: task.id, done: !task.done })),
                  },
                ];
                if (task.kitId && !task.done && d.receiptsOn) {
                  actions.push({
                    text: "Issue equipment kit…",
                    onPress: () =>
                      router.push({
                        pathname: "/kits",
                        params: { kitId: task.kitId!, personId: c.personId, taskId: task.id },
                      }),
                  });
                }
                if (task.kitReceiptId) {
                  actions.push({
                    text: "Open kit receipt",
                    onPress: () => router.push(routes.receipt(task.kitReceiptId!)),
                  });
                }
                if (task.kind === "free_licenses" && task.heldSeats > 0 && d.licensesOn && !locationScoped) {
                  actions.push({
                    text: `Release all ${task.heldSeats} license seats`,
                    style: "destructive",
                    onPress: () => void run(() => freeSeats({ checklistId })),
                  });
                }
                if (task.kind === "return_receipt" && c.kind === "offboarding" && d.returnable > 0) {
                  actions.push({
                    text: c.personEmail ? "Issue & email return receipt" : "Issue return receipt",
                    onPress: () =>
                      void run(() => issueReturnReceipt({ checklistId, sendEmail: Boolean(c.personEmail) })),
                  });
                }
                actions.push({ text: "Cancel", style: "cancel" });
                Alert.alert(task.title, task.description ?? undefined, actions);
              }}
            />
          ))}

          {d.canManage && isOpen ? (
            <Row spacing={8} alignment="center">
              <Field
                placeholder="Add a checklist task…"
                defaultValue={newTaskTitle}
                onChangeText={setNewTaskTitle}
                onSubmitEditing={() => void submitNewTask()}
              />
              <ActionRow icon="add" label="Add" disabled={busy || !newTaskTitle.trim()} onPress={() => void submitNewTask()} />
            </Row>
          ) : null}
        </Section>

        {d.scheduledCheckouts.length > 0 ? (
          <Section title="Scheduled handoffs">
            {d.scheduledCheckouts.map((sc) => (
              <NavRow
                key={sc.id}
                icon="calendar"
                title={`${sc.assetTag} · ${sc.assetName}`}
                subtitle={`For ${sc.assigneeName} · ${formatDay(sc.startDay)}`}
                value={sc.status.charAt(0).toUpperCase() + sc.status.slice(1)}
                onPress={() =>
                  Alert.alert(`${sc.assetTag} · ${sc.assetName}`, `Scheduled for ${formatDay(sc.startDay)}`, [
                    ...(d.canAssign && sc.status === "scheduled"
                      ? [
                          {
                            text: "Hand over now",
                            onPress: () => void run(() => completeScheduled({ scheduledCheckoutId: sc.id })),
                          },
                          {
                            text: "Cancel scheduled handoff",
                            style: "destructive" as const,
                            onPress: () => void run(() => cancelScheduled({ scheduledCheckoutId: sc.id })),
                          },
                        ]
                      : []),
                    { text: "Open asset", onPress: () => router.push(routes.asset(sc.assetId)) },
                    { text: "Close", style: "cancel" as const },
                  ])
                }
              />
            ))}
          </Section>
        ) : null}

        {d.returns.length > 0 ? (
          <Section title="Equipment returns">
            {d.returns.map((item) => {
              const sh = item.shipment;
              const isEditing = editingReturnId === item.assignmentId;
              if (isEditing) {
                return (
                  <Section key={item.assignmentId} title={`Return request · ${item.assetTag}`}>
                    <Field label="Ship-to address" placeholder="Warehouse or IT desk address" multiline defaultValue={retAddress} onChangeText={setRetAddress} />
                    <DateRow title="Due date" value={retDue} optional={false} onChange={setRetDue} />
                    <Field label="Recipient email" autoCapitalize="none" keyboardType="email-address" defaultValue={retEmail} onChangeText={setRetEmail} />
                    <Field label="Return label URL" autoCapitalize="none" autoCorrect={false} placeholder="https://…" defaultValue={retLabelUrl} onChangeText={setRetLabelUrl} />
                    <Field label="Tracking number" autoCorrect={false} defaultValue={retTracking} onChangeText={setRetTracking} />
                    <ActionRow
                      icon="check"
                      label="Save return request"
                      disabled={busy || !retAddress.trim() || !retDue}
                      onPress={() =>
                        void run(async () => {
                          await requestReturn({
                            checklistId,
                            assignmentId: item.assignmentId,
                            revision: sh?.details?.revision,
                            address: retAddress.trim(),
                            dueDay: retDue ? dayString(retDue) : "",
                            email: retEmail.trim() || undefined,
                            labelUrl: retLabelUrl.trim() || undefined,
                            tracking: retTracking.trim() || undefined,
                          });
                          setEditingReturnId(null);
                        })
                      }
                    />
                    <ActionRow label="Cancel" onPress={() => setEditingReturnId(null)} />
                  </Section>
                );
              }
              return (
                <NavRow
                  key={item.assignmentId}
                  icon="truck"
                  title={`${item.assetTag} · ${item.name}`}
                  subtitle={
                    sh
                      ? [
                          `Status: ${sh.status}`,
                          `Due ${formatDay(sh.dueDay)}`,
                          sh.details?.tracking ? `Tracking ${sh.details.tracking}` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : "Still held"
                  }
                  onPress={() => {
                    const actions: Array<{ text: string; style?: "cancel" | "destructive"; onPress?: () => void }> = [];
                    if (item.canRequest && (!sh || sh.status === "requested")) {
                      actions.push({
                        text: sh ? "Edit return request…" : "Request remote return…",
                        onPress: () => {
                          setRetAddress(sh?.details?.address ?? "");
                          setRetDue(parseDay(sh?.dueDay ?? c.dueDay) ?? new Date(Date.now() + 7 * 86_400_000));
                          setRetEmail(sh?.details?.email ?? c.personEmail ?? "");
                          setRetLabelUrl(sh?.details?.labelUrl ?? "");
                          setRetTracking(sh?.details?.tracking ?? "");
                          setEditingReturnId(item.assignmentId);
                        },
                      });
                    }
                    if (item.canRequest && sh?.status === "requested") {
                      actions.push({
                        text: "Mark shipped",
                        onPress: () =>
                          void run(() => advanceReturn({ checklistId, assignmentId: item.assignmentId, status: "shipped" })),
                      });
                    }
                    if (item.canRequest && d.canReceive && (sh?.status === "requested" || sh?.status === "shipped")) {
                      actions.push({
                        text: "Receive & check in",
                        onPress: () =>
                          void run(() => advanceReturn({ checklistId, assignmentId: item.assignmentId, status: "received" })),
                      });
                    }
                    if (item.canRequest && sh?.status === "received") {
                      actions.push({
                        text: "Mark inspected",
                        onPress: () =>
                          void run(() => advanceReturn({ checklistId, assignmentId: item.assignmentId, status: "inspected" })),
                      });
                    }
                    if (sh?.details?.labelUrl) {
                      actions.push({
                        text: "Open return label",
                        onPress: () => void Linking.openURL(sh.details!.labelUrl!),
                      });
                    }
                    actions.push({ text: "Open asset", onPress: () => router.push(routes.asset(item.assetId)) });
                    actions.push({ text: "Close", style: "cancel" });
                    Alert.alert(`${item.assetTag} · ${item.name}`, undefined, actions);
                  }}
                />
              );
            })}
          </Section>
        ) : null}

        {c.kind === "offboarding" && (d.receipts.length > 0 || (d.canManage && d.returnable > 0)) ? (
          <Section title="Return receipts">
            {d.receipts.map((rec) => (
              <InfoRow
                key={rec.id}
                label={rec.number}
                value={`${rec.items.length} items · ${formatDate(rec.issuedAt)}`}
              />
            ))}
            {d.canManage && isOpen && d.returnable > 0 ? (
              <ActionRow
                icon="receipt"
                label={c.personEmail ? "Issue & email return receipt" : "Issue return receipt"}
                disabled={busy}
                onPress={() =>
                  void run(() => issueReturnReceipt({ checklistId, sendEmail: Boolean(c.personEmail) }))
                }
              />
            ) : null}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
