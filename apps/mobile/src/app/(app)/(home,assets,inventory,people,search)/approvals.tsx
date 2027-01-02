import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { formatMinutes, tripRoute } from "@itam/shared";
import { Picker } from "@expo/ui";
import { useState } from "react";
import { Alert } from "react-native";
import { PromptModal } from "~/components/prompt-modal";
import { ActionRow, EmptyState, FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, formatDay, formatMoney } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";
import { ScreenOptions, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

type RejectTarget =
  | { kind: "hardware"; id: Id<"equipmentRequests">; title: string; decision: "approve" | "reject" }
  | { kind: "po"; id: Id<"purchaseOrders">; number: string; revision: number }
  | { kind: "trip"; id: Id<"mileageTrips">; title: string }
  | { kind: "time"; id: Id<"timeEntries">; title: string };

export default function ApprovalsScreen() {
  const { can, has } = useSession();
  const theme = useTheme();
  const router = useListRouter();
  const { busy, run } = useRun();
  const [status, setStatus] = useState<"submitted" | "approved">("submitted");
  const [prompt, setPrompt] = useState<RejectTarget | null>(null);

  const canHardware = can("assets.assign");
  const canTimesheets = has("approvals") && can("timesheets.approve");
  const canPo =
    has("invoices") &&
    (can("admin.access") || can("reports.read")) &&
    (can("assets.write") || can("inventory.write"));
  const allowed = canHardware || canTimesheets || canPo;

  const queue = useLive(api.approvals.queue, allowed ? { status } : "skip");
  const decideHardware = useMutation(api.selfService.decideRequest);
  const approvePo = useMutation(api.purchaseOrders.approve);
  const rejectPo = useMutation(api.purchaseOrders.reject);
  const decideTrips = useMutation(api.mileage.decide);
  const decideTime = useMutation(api.timeEntries.decide);

  if (!allowed) {
    return (
      <>
        <ScreenOptions options={{ title: "Approvals" }} />
        <Message
          icon="lock"
          title="Approvals access required"
          message="Approving requests requires equipment assignment or timesheet approval permissions."
        />
      </>
    );
  }

  const data = queue.data;
  const hardware = data?.hardwareRequests ?? [];
  const purchaseOrders = data?.purchaseOrders ?? [];
  const trips = data?.trips ?? [];
  const entries = data?.entries ?? [];
  const isEmpty = hardware.length === 0 && purchaseOrders.length === 0 && trips.length === 0 && entries.length === 0;

  return (
    <>
      <ScreenOptions options={{ title: "Approvals" }} />
      {queue.status === "loading" && !data ? (
        <Loading />
      ) : queue.status === "error" ? (
        <Message icon="warning" title="Couldn't load approvals" message={queue.error} />
      ) : (
        <FormScreen>
          <Section>
            <Picker selectedValue={status} onValueChange={(v) => setStatus(v as "submitted" | "approved")}>
              <Picker.Item label="Waiting for approval" value="submitted" />
              <Picker.Item label="Approved (ready to fulfill or pay)" value="approved" />
            </Picker>
          </Section>

          {isEmpty ? (
            <Section>
              <EmptyState
                icon="checkCircle"
                title={status === "submitted" ? "Nothing waiting" : "Nothing pending fulfillment"}
                message={
                  status === "submitted"
                    ? "Submitted hardware requests, trips, and time entries appear here."
                    : "Approved requests waiting for fulfillment or payout appear here."
                }
              />
            </Section>
          ) : null}

          {data?.canApproveHardware && hardware.length > 0 ? (
            <Section title={`Hardware requests (${hardware.length})`}>
              {hardware.map((req) => {
                const urgentColor =
                  req.urgency === "urgent" ? theme.danger : req.urgency === "soon" ? theme.warning : undefined;
                const meta = [
                  req.requesterName,
                  req.kindLabel,
                  req.urgency !== "normal" ? req.urgency.toUpperCase() : null,
                  req.categoryName,
                  req.assetTag ? `${req.assetTag}${req.assetName ? ` · ${req.assetName}` : ""}` : null,
                  formatDate(req.createdAt),
                  req.details,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <NavRow
                    key={req.id}
                    icon={req.urgency === "urgent" ? "warning" : "assets"}
                    iconColor={urgentColor}
                    title={req.title}
                    subtitle={meta}
                    value={req.statusLabel}
                    onPress={() =>
                      Alert.alert(req.title, [req.requesterName, req.details].filter(Boolean).join("\n\n"), [
                        ...(req.status === "pending"
                          ? [
                              {
                                text: "Approve",
                                onPress: () =>
                                  void run(() => decideHardware({ requestId: req.id, decision: "approve" })),
                              },
                              {
                                text: "Approve with note…",
                                onPress: () =>
                                  setPrompt({ kind: "hardware", id: req.id, title: req.title, decision: "approve" }),
                              },
                              {
                                text: "Decline…",
                                style: "destructive" as const,
                                onPress: () =>
                                  setPrompt({ kind: "hardware", id: req.id, title: req.title, decision: "reject" }),
                              },
                            ]
                          : []),
                        ...(req.status === "pending" || req.status === "approved"
                          ? [
                              {
                                text: "Mark fulfilled",
                                onPress: () =>
                                  void run(() => decideHardware({ requestId: req.id, decision: "fulfill" })),
                              },
                            ]
                          : []),
                        ...(req.purchaseOrderId
                          ? [
                              {
                                text: "Open linked PO",
                                onPress: () => router.push(routes.purchaseOrders(req.purchaseOrderId!)),
                              },
                            ]
                          : []),
                        ...(req.assetId
                          ? [{ text: "Open asset", onPress: () => router.push(routes.asset(req.assetId!)) }]
                          : []),
                        { text: "Cancel", style: "cancel" as const },
                      ])
                    }
                  />
                );
              })}
            </Section>
          ) : null}

          {data?.canApprovePurchaseOrders && purchaseOrders.length > 0 ? (
            <Section title={`Purchase orders (${purchaseOrders.length})`}>
              {purchaseOrders.map((po) => (
                <NavRow
                  key={po.id}
                  icon="document"
                  title={`${po.number} · ${po.vendor}`}
                  subtitle={`${po.costCenter} · by ${po.createdByName} · expected ${formatDay(po.expectedDay)}`}
                  value={formatMoney(po.totalMinor, po.currency)}
                  onPress={() =>
                    Alert.alert(`${po.number} · ${po.vendor}`, formatMoney(po.totalMinor, po.currency), [
                      ...(status === "submitted"
                        ? [
                            {
                              text: "Approve",
                              onPress: () => void run(() => approvePo({ orderId: po.id, revision: po.revision })),
                            },
                            {
                              text: "Decline…",
                              style: "destructive" as const,
                              onPress: () =>
                                setPrompt({ kind: "po", id: po.id, number: po.number, revision: po.revision }),
                            },
                          ]
                        : []),
                      { text: "Open PO", onPress: () => router.push(routes.purchaseOrders(po.id)) },
                      { text: "Cancel", style: "cancel" as const },
                    ])
                  }
                />
              ))}
            </Section>
          ) : null}

          {data?.canApproveTimesheets && trips.length > 0 ? (
            <Section title={`Mileage trips (${trips.length})`}>
              {trips.length > 1 ? (
                <ActionRow
                  icon="check"
                  label={status === "submitted" ? `Approve all ${trips.length} trips` : `Mark all ${trips.length} trips paid`}
                  disabled={busy}
                  onPress={() =>
                    void run(() =>
                      decideTrips({
                        tripIds: trips.map((t) => t.id),
                        decision: status === "submitted" ? "approve" : "pay",
                      }),
                    )
                  }
                />
              ) : null}
              {trips.map((trip) => {
                const totalMinor = (trip.reimbursementMinor ?? 0) + (trip.expenseMinor ?? 0);
                const money =
                  trip.reimbursementMinor != null || trip.expenseMinor != null
                    ? formatMoney(totalMinor, trip.currency ?? trip.expenseCurrency ?? "USD")
                    : undefined;
                return (
                  <NavRow
                    key={trip.id}
                    icon="car"
                    title={`${trip.driverName} · ${trip.purpose}`}
                    subtitle={[
                      formatDay(trip.day),
                      `${Math.round(trip.distance * 10) / 10} ${trip.unit}`,
                      tripRoute(trip.from, trip.stops, trip.to) || null,
                      trip.projectName,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    value={money}
                    onPress={() =>
                      Alert.alert(`${trip.driverName} · ${trip.purpose}`, formatDay(trip.day), [
                        ...(status === "submitted"
                          ? [
                              {
                                text: "Approve",
                                onPress: () => void run(() => decideTrips({ tripIds: [trip.id], decision: "approve" })),
                              },
                              {
                                text: "Reject…",
                                style: "destructive" as const,
                                onPress: () =>
                                  setPrompt({ kind: "trip", id: trip.id, title: `${trip.driverName} · ${trip.purpose}` }),
                              },
                            ]
                          : [
                              {
                                text: "Mark paid",
                                onPress: () => void run(() => decideTrips({ tripIds: [trip.id], decision: "pay" })),
                              },
                              {
                                text: "Reject…",
                                style: "destructive" as const,
                                onPress: () =>
                                  setPrompt({ kind: "trip", id: trip.id, title: `${trip.driverName} · ${trip.purpose}` }),
                              },
                            ]),
                        { text: "Open trip", onPress: () => router.push(routes.trip(trip.id)) },
                        { text: "Cancel", style: "cancel" as const },
                      ])
                    }
                  />
                );
              })}
            </Section>
          ) : null}

          {data?.canApproveTimesheets && entries.length > 0 ? (
            <Section title={`Time entries (${entries.length})`}>
              {entries.length > 1 ? (
                <ActionRow
                  icon="check"
                  label={status === "submitted" ? `Approve all ${entries.length} entries` : `Mark all ${entries.length} entries paid`}
                  disabled={busy}
                  onPress={() =>
                    void run(() =>
                      decideTime({
                        entryIds: entries.map((e) => e.id),
                        decision: status === "submitted" ? "approve" : "pay",
                      }),
                    )
                  }
                />
              ) : null}
              {entries.map((entry) => (
                <NavRow
                  key={entry.id}
                  icon="clock"
                  title={`${entry.personName} · ${formatMinutes(entry.minutes)}`}
                  subtitle={[
                    formatDay(entry.day),
                    entry.projectName,
                    entry.taskTitle,
                    entry.billable ? "Billable" : null,
                    entry.notes,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  value={entry.costMinor != null && entry.currency ? formatMoney(entry.costMinor, entry.currency) : undefined}
                  onPress={() =>
                    Alert.alert(`${entry.personName} · ${formatMinutes(entry.minutes)}`, entry.notes ?? formatDay(entry.day), [
                      ...(status === "submitted"
                        ? [
                            {
                              text: "Approve",
                              onPress: () =>
                                void run(() => decideTime({ entryIds: [entry.id], decision: "approve" })),
                            },
                            {
                              text: "Reject…",
                              style: "destructive" as const,
                              onPress: () =>
                                setPrompt({
                                  kind: "time",
                                  id: entry.id,
                                  title: `${entry.personName} · ${formatMinutes(entry.minutes)}`,
                                }),
                            },
                          ]
                        : [
                            {
                              text: "Mark paid",
                              onPress: () => void run(() => decideTime({ entryIds: [entry.id], decision: "pay" })),
                            },
                            {
                              text: "Reject…",
                              style: "destructive" as const,
                              onPress: () =>
                                setPrompt({
                                  kind: "time",
                                  id: entry.id,
                                  title: `${entry.personName} · ${formatMinutes(entry.minutes)}`,
                                }),
                            },
                          ]),
                      { text: "Cancel", style: "cancel" as const },
                    ])
                  }
                />
              ))}
            </Section>
          ) : null}
        </FormScreen>
      )}

      <PromptModal
        visible={prompt !== null}
        title={
          prompt?.kind === "hardware"
            ? prompt.decision === "approve"
              ? "Approve request"
              : "Decline request"
            : prompt?.kind === "po"
              ? `Decline ${prompt.number}`
              : "Reject entry"
        }
        message={prompt?.kind === "po" ? prompt.number : prompt?.title}
        placeholder={
          prompt?.kind === "hardware" && prompt.decision === "approve"
            ? "Optional note for requester"
            : "Reason (required)"
        }
        confirmLabel={
          prompt?.kind === "hardware"
            ? prompt.decision === "approve"
              ? "Approve"
              : "Decline"
            : prompt?.kind === "po"
              ? "Decline PO"
              : "Reject"
        }
        destructive={!(prompt?.kind === "hardware" && prompt.decision === "approve")}
        onCancel={() => setPrompt(null)}
        onConfirm={(text) => {
          const target = prompt;
          const trimmed = text.trim();
          if (!target) return;
          if (!(target.kind === "hardware" && target.decision === "approve") && !trimmed) {
            Alert.alert("Reason required", "Enter a short reason before rejecting.");
            return;
          }
          setPrompt(null);
          if (target.kind === "hardware") {
            void run(() =>
              decideHardware({
                requestId: target.id,
                decision: target.decision,
                note: trimmed || undefined,
              }),
            );
          } else if (target.kind === "po") {
            void run(() => rejectPo({ orderId: target.id, revision: target.revision, note: trimmed }));
          } else if (target.kind === "trip") {
            void run(() => decideTrips({ tripIds: [target.id], decision: "reject", reason: trimmed }));
          } else {
            void run(() => decideTime({ entryIds: [target.id], decision: "reject", reason: trimmed }));
          }
        }}
      />
    </>
  );
}
