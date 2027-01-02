import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  AUDIT_RESPONSE_LABELS,
  AUDIT_SUBMIT_CHOICES,
  EQUIPMENT_REQUEST_KINDS,
  EQUIPMENT_REQUEST_KIND_LABELS,
  EQUIPMENT_REQUEST_STATUS_LABELS,
  EQUIPMENT_REQUEST_URGENCIES,
  EQUIPMENT_REQUEST_URGENCY_LABELS,
  PROBLEM_REPORT_CHANNEL_LABELS,
  type AuditResponseStatus,
  type EquipmentRequestKind,
  type EquipmentRequestUrgency,
  type ProblemReportChannel,
  type TicketingProvider,
} from "@itam/shared";
import { Picker } from "@expo/ui";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { ActionRow, Field, FormScreen, InfoRow, Loading, Message, NavRow, Note, Section, SectionFooter } from "~/components/ui";
import { useAction, useLive, useMutation, useRun } from "~/lib/data";
import { formatDate, formatMoney, relativeTime } from "~/lib/format";
import { routes } from "~/lib/routes";
import { useTheme } from "~/lib/theme";
import {
  defaultProblemReportSelection,
  isProblemTicketingAvailable,
  problemTicketChannelLabel,
} from "~/lib/ticketing";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function MyEquipmentScreen() {
  const router = useRouter();
  const theme = useTheme();
  const { busy, run } = useRun();
  const state = useLive(api.selfService.myEquipment, {});
  const pendingAudits = useLive(api.auditCampaigns.myPending, {});

  const submitRequest = useMutation(api.selfService.submitRequest);
  const cancelRequest = useMutation(api.selfService.cancelRequest);
  const declineReceipt = useMutation(api.receipts.decline);
  const submitOwnAudit = useMutation(api.auditCampaigns.submitOwn);
  const reportProblem = useAction(api.selfService.reportProblem);

  const [requestOpen, setRequestOpen] = useState(false);
  const [reqKind, setReqKind] = useState<EquipmentRequestKind>("new_hardware");
  const [reqTitle, setReqTitle] = useState("");
  const [reqDetails, setReqDetails] = useState("");
  const [reqUrgency, setReqUrgency] = useState<EquipmentRequestUrgency>("normal");
  const [reqAssetId, setReqAssetId] = useState("");
  const [reqCategoryId, setReqCategoryId] = useState("");
  const [reqCatalogItemId, setReqCatalogItemId] = useState("");

  const [problemTarget, setProblemTarget] = useState<{ assetId: Id<"assets">; assetTag: string; name: string } | null>(null);
  const [problemChannel, setProblemChannel] = useState<ProblemReportChannel>("repair");
  const [problemProvider, setProblemProvider] = useState<TicketingProvider | undefined>(undefined);
  const [problemSummary, setProblemSummary] = useState("");
  const [problemDetails, setProblemDetails] = useState("");

  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <Message icon="warning" title="Couldn't load" message={state.error} />;
  const data = state.data;
  const ticketingProviders = data.problemReporting.ticketingProviders ?? [];
  const ticketingAvailable = isProblemTicketingAvailable(data.problemReporting);

  function openRequest(preset?: {
    kind: EquipmentRequestKind;
    assetId?: Id<"assets">;
    categoryId?: Id<"categories"> | null;
    catalogItemId?: Id<"catalogItems">;
    title?: string;
    details?: string;
  }) {
    setReqKind(preset?.kind ?? "new_hardware");
    setReqAssetId(preset?.assetId ?? "");
    setReqTitle(preset?.title ?? "");
    setReqDetails(preset?.details ?? "");
    setReqUrgency("normal");
    setReqCategoryId(preset?.categoryId ?? "");
    setReqCatalogItemId(preset?.catalogItemId ?? "");
    setProblemTarget(null);
    setRequestOpen(true);
  }

  function openProblem(target: { assetId: Id<"assets">; assetTag: string; name: string }) {
    setRequestOpen(false);
    setProblemTarget(target);
    const defaults = defaultProblemReportSelection(data.problemReporting);
    setProblemChannel(defaults.channel);
    setProblemProvider(defaults.provider);
    setProblemSummary("");
    setProblemDetails("");
  }

  function sendRequest() {
    if (reqTitle.trim().length < 2) {
      Alert.alert("Missing details", "Describe what you need (at least 2 characters).");
      return;
    }
    void run(async () => {
      await submitRequest({
        kind: reqKind,
        title: reqTitle.trim(),
        urgency: reqUrgency,
        ...(reqDetails.trim() ? { details: reqDetails.trim() } : {}),
        ...(reqKind === "replacement" && reqAssetId ? { assetId: reqAssetId as Id<"assets"> } : {}),
        ...(reqCategoryId ? { categoryId: reqCategoryId as Id<"categories"> } : {}),
        ...(reqCatalogItemId ? { catalogItemId: reqCatalogItemId as Id<"catalogItems"> } : {}),
      });
      setRequestOpen(false);
      Alert.alert("Request submitted", "Your request was sent to IT Approvals.");
    }, "Couldn't submit request");
  }

  function sendProblem() {
    if (!problemTarget) return;
    if (problemSummary.trim().length < 3) {
      Alert.alert("Missing summary", "Briefly describe the problem (at least 3 characters).");
      return;
    }
    void run(async () => {
      const outcome = await reportProblem({
        assetId: problemTarget.assetId,
        channel: problemChannel,
        ...(problemChannel !== "repair" && problemProvider ? { provider: problemProvider } : {}),
        summary: problemSummary.trim(),
        ...(problemDetails.trim() ? { details: problemDetails.trim() } : {}),
      });
      setProblemTarget(null);
      Alert.alert("Problem reported", outcome.message);
    }, "Couldn't report problem");
  }

  return (
    <>
      <Stack.Screen options={{ title: "My equipment" }} />
      <FormScreen>
        {pendingAudits.data && pendingAudits.data.items.length > 0 ? (
          <Section title="Equipment check-in requested">
            {pendingAudits.data.items.map((item) => (
              <NavRow
                key={item.id}
                icon="verified"
                iconColor={theme.warning}
                title={item.assetName}
                subtitle={`${item.assetTag} · ${item.campaignName}${item.dueDay ? ` · due ${item.dueDay}` : ""}`}
                value="Respond"
                onPress={() =>
                  Alert.alert(
                    `${item.assetTag} · ${item.assetName}`,
                    `Confirm the status of this device for “${item.campaignName}”.`,
                    [
                      ...AUDIT_SUBMIT_CHOICES.map((choice) => ({
                        text: AUDIT_RESPONSE_LABELS[choice],
                        style: (choice === "missing" || choice === "different_holder" ? "destructive" : "default") as
                          | "default"
                          | "destructive",
                        onPress: () =>
                          void run(
                            () =>
                              submitOwnAudit({
                                attestationId: item.id,
                                status: choice as Exclude<AuditResponseStatus, "pending">,
                              }),
                            "Couldn't submit check-in",
                          ),
                      })),
                      { text: "Cancel", style: "cancel" },
                    ],
                  )
                }
              />
            ))}
          </Section>
        ) : null}

        {data.handoffs.receipts.length > 0 ? (
          <Section title="Pending handoff receipts">
            {data.handoffs.receipts.map((receipt) => (
              <NavRow
                key={receipt.id}
                icon="signature"
                iconColor={theme.warning}
                title={receipt.reference}
                subtitle={receipt.items.map((item) => item.label).join(", ")}
                value={relativeTime(receipt.requestedAt)}
                onPress={() =>
                  Alert.alert(`Receipt ${receipt.reference}`, "Accept and sign this handoff, or decline it.", [
                    { text: "Accept and sign", onPress: () => router.push(routes.receipt(receipt.id)) },
                    {
                      text: "Decline",
                      style: "destructive",
                      onPress: () =>
                        void run(() => declineReceipt({ receiptId: receipt.id }), "Couldn't decline receipt"),
                    },
                    { text: "Cancel", style: "cancel" },
                  ])
                }
              />
            ))}
          </Section>
        ) : null}

        {data.handoffs.acknowledgments.length > 0 ? (
          <Section title="Pending acknowledgments">
            {data.handoffs.acknowledgments.map((ack) => (
              <NavRow
                key={ack.acknowledgmentId}
                icon="signature"
                iconColor={theme.warning}
                title={ack.name}
                subtitle={`${ack.assetTag} · requested ${relativeTime(ack.requestedAt)}`}
                onPress={() =>
                  router.push({
                    pathname: "/acknowledge/[id]",
                    params: { id: ack.acknowledgmentId, name: ack.name, tag: ack.assetTag },
                  })
                }
              />
            ))}
          </Section>
        ) : null}

        {data.catalogItems.length > 0 ? (
          <Section title={`Standard hardware catalog (${data.catalogItems.length})`}>
            {data.catalogItems.map((item) => (
              <NavRow
                key={item.id}
                icon="assets"
                title={item.name}
                subtitle={[item.specs, item.vendor, item.departmentTag].filter(Boolean).join(" · ") || item.description || undefined}
                value={
                  item.estimatedCostMinor != null && item.currency
                    ? formatMoney(item.estimatedCostMinor, item.currency)
                    : "Request"
                }
                onPress={() =>
                  openRequest({
                    kind: item.kind,
                    categoryId: item.categoryId,
                    catalogItemId: item.id,
                    title: item.name,
                    details: item.specs ?? undefined,
                  })
                }
              />
            ))}
          </Section>
        ) : null}

        <Section>
          <ActionRow
            icon="add"
            label={requestOpen ? "Close request form" : "Request hardware"}
            onPress={() => (requestOpen ? setRequestOpen(false) : openRequest())}
          />
        </Section>

        {requestOpen ? (
          <Section title="Request hardware">
            <Picker selectedValue={reqKind} onValueChange={(v) => setReqKind(String(v) as EquipmentRequestKind)}>
              {EQUIPMENT_REQUEST_KINDS.map((kind) => (
                <Picker.Item key={kind} label={`Type: ${EQUIPMENT_REQUEST_KIND_LABELS[kind]}`} value={kind} />
              ))}
            </Picker>
            {reqKind === "replacement" && data.assets.length > 0 ? (
              <Picker selectedValue={reqAssetId} onValueChange={(v) => setReqAssetId(String(v))}>
                <Picker.Item label="Device: not linked" value="" />
                {data.assets.map((asset) => (
                  <Picker.Item key={asset.assetId} label={`Device: ${asset.assetTag} · ${asset.name}`} value={asset.assetId} />
                ))}
              </Picker>
            ) : null}
            {data.categories.length > 0 ? (
              <Picker selectedValue={reqCategoryId} onValueChange={(v) => setReqCategoryId(String(v))}>
                <Picker.Item label="Category: any" value="" />
                {data.categories.map((cat) => (
                  <Picker.Item key={cat.id} label={`Category: ${cat.name}`} value={cat.id} />
                ))}
              </Picker>
            ) : null}
            <Picker selectedValue={reqUrgency} onValueChange={(v) => setReqUrgency(String(v) as EquipmentRequestUrgency)}>
              {EQUIPMENT_REQUEST_URGENCIES.map((level) => (
                <Picker.Item key={level} label={`Urgency: ${EQUIPMENT_REQUEST_URGENCY_LABELS[level]}`} value={level} />
              ))}
            </Picker>
            <Field label="What do you need?" defaultValue={reqTitle} onChangeText={setReqTitle} placeholder="e.g. USB-C dock or 27-inch monitor" />
            <Field label="Details (optional)" defaultValue={reqDetails} onChangeText={setReqDetails} placeholder="Model preference or reason" />
            <ActionRow icon="check" label={busy ? "Submitting…" : "Submit request"} disabled={busy} onPress={sendRequest} />
            <SectionFooter>
              <Note>Requests go to IT Approvals. You will be notified when IT responds.</Note>
            </SectionFooter>
          </Section>
        ) : null}

        {problemTarget ? (
          <Section title={`Report a problem · ${problemTarget.assetTag}`}>
            {ticketingAvailable ? (
              <Picker selectedValue={problemChannel} onValueChange={(v) => setProblemChannel(String(v) as ProblemReportChannel)}>
                <Picker.Item label={PROBLEM_REPORT_CHANNEL_LABELS.repair} value="repair" />
                <Picker.Item label={problemTicketChannelLabel(ticketingProviders)} value="ticket" />
              </Picker>
            ) : null}
            {ticketingAvailable && problemChannel !== "repair" && ticketingProviders.length > 1 ? (
              <Picker
                selectedValue={problemProvider ?? ticketingProviders[0].provider}
                onValueChange={(v) => setProblemProvider(String(v) as TicketingProvider)}
              >
                {ticketingProviders.map((item) => (
                  <Picker.Item key={item.provider} label={`Provider: ${item.label}`} value={item.provider} />
                ))}
              </Picker>
            ) : null}
            <Field label="What is wrong?" defaultValue={problemSummary} onChangeText={setProblemSummary} placeholder="e.g. Battery drains fast" />
            <Field label="Details (optional)" defaultValue={problemDetails} onChangeText={setProblemDetails} placeholder="When it started or error text" />
            <ActionRow icon="repair" label={busy ? "Sending…" : "Send report"} disabled={busy} onPress={sendProblem} />
            <ActionRow icon="close" label="Cancel" onPress={() => setProblemTarget(null)} />
          </Section>
        ) : null}

        <Section title={`Assets (${data.assets.length})`}>
          {data.assets.length === 0 ? (
            <InfoRow label="No assets assigned to you" value="" />
          ) : (
            data.assets.map((asset) => (
              <NavRow
                key={asset.assignmentId}
                icon="assets"
                title={asset.name}
                subtitle={[
                  asset.assetTag,
                  [asset.make, asset.model].filter(Boolean).join(" ") || asset.categoryName,
                  asset.handoffComplete ? "Accepted" : "Pending handoff",
                  asset.openRepairCount > 0 ? `${asset.openRepairCount} open repair` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onPress={() =>
                  Alert.alert(asset.name, asset.assetTag, [
                    ...(data.canReadAssets
                      ? [{ text: "Open asset", onPress: () => router.push(routes.asset(asset.assetId)) }]
                      : []),
                    {
                      text: "Report a problem",
                      onPress: () => openProblem({ assetId: asset.assetId, assetTag: asset.assetTag, name: asset.name }),
                    },
                    {
                      text: "Request replacement",
                      onPress: () =>
                        openRequest({
                          kind: "replacement",
                          assetId: asset.assetId,
                          title: `Replace ${asset.name}`,
                        }),
                    },
                    { text: "Cancel", style: "cancel" },
                  ])
                }
              />
            ))
          )}
        </Section>

        <Section title={`Loaners (${data.loaners.length})`}>
          {data.loaners.length === 0 ? (
            <InfoRow label="No active or reserved loaners" value="" />
          ) : (
            data.loaners.map((loan) => (
              <NavRow
                key={loan.loanId}
                icon="clock"
                iconColor={loan.overdue ? theme.danger : undefined}
                title={loan.assetName}
                subtitle={`${loan.assetTag} · ${formatDate(loan.startAt)} – ${formatDate(loan.endAt)}`}
                value={loan.overdue ? "Overdue" : loan.status === "checked_out" ? "Checked out" : "Reserved"}
                onPress={
                  loan.status === "checked_out"
                    ? () => openProblem({ assetId: loan.assetId, assetTag: loan.assetTag, name: loan.assetName })
                    : undefined
                }
              />
            ))
          )}
        </Section>

        <Section title={`Issued stock (${data.stock.length})`}>
          {data.stock.length === 0 ? (
            <InfoRow label="No stock issued to you" value="" />
          ) : (
            data.stock.map((item) => (
              <InfoRow
                key={item.movementId}
                label={`${item.name} (${item.sku})`}
                value={`${item.quantity} ${item.unit} · ${formatDate(item.issuedAt)}`}
              />
            ))
          )}
        </Section>

        <Section title={`Hardware requests (${data.requests.length})`}>
          {data.requests.length === 0 ? (
            <InfoRow label="No requests yet" value="" />
          ) : (
            data.requests.map((req) => (
              <NavRow
                key={req.id}
                icon="list"
                title={req.title}
                subtitle={[
                  req.kindLabel,
                  req.assetTag ? `Replacing ${req.assetTag}` : null,
                  req.decisionNote ? `IT: ${req.decisionNote}` : null,
                  formatDate(req.createdAt),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={EQUIPMENT_REQUEST_STATUS_LABELS[req.status]}
                onPress={
                  req.status === "pending"
                    ? () =>
                        Alert.alert(req.title, "Cancel this hardware request?", [
                          { text: "Keep", style: "cancel" },
                          {
                            text: "Cancel request",
                            style: "destructive",
                            onPress: () => void run(() => cancelRequest({ requestId: req.id }), "Couldn't cancel"),
                          },
                        ])
                    : undefined
                }
              />
            ))
          )}
        </Section>
      </FormScreen>
    </>
  );
}
