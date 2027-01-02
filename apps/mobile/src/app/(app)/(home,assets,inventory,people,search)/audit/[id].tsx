import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  AUDIT_CAMPAIGN_STATUS_LABELS,
  AUDIT_RESPONSE_LABELS,
  isAuditIssueResponse,
  type AuditResponseStatus,
} from "@itam/shared";
import { Picker } from "@expo/ui";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { ActionRow, FormScreen, InfoRow, Loading, Message, NavRow, Note, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function AuditDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const theme = useTheme();
  const { run, busy } = useRun();
  const detail = useLive(api.auditCampaigns.get, id ? { campaignId: id as Id<"auditCampaigns"> } : "skip");
  const remindPending = useMutation(api.auditCampaigns.remindPending);
  const setStatus = useMutation(api.auditCampaigns.setStatus);
  const resolveIssue = useMutation(api.auditCampaigns.resolveIssue);

  const [filter, setFilter] = useState<"all" | "pending" | "issues" | "confirmed">("all");

  if (detail.status === "loading") {
    return (
      <>
        <Stack.Screen options={{ title: "Self-Audit" }} />
        <Loading />
      </>
    );
  }
  if (detail.status === "error" || !detail.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Self-Audit" }} />
        <Message icon="warning" title="Couldn't load campaign" message={detail.error ?? "Campaign not found."} />
      </>
    );
  }

  const { campaign, items, canManage } = detail.data;
  const { progress } = campaign;
  const visible = items.filter((a) => {
    if (filter === "pending") return a.status === "pending";
    if (filter === "confirmed") return a.status === "confirmed";
    if (filter === "issues") return isAuditIssueResponse(a.status as AuditResponseStatus);
    return true;
  });

  return (
    <>
      <Stack.Screen options={{ title: campaign.name }} />
      <FormScreen>
        <Section title="Summary">
          <InfoRow label="Status" value={AUDIT_CAMPAIGN_STATUS_LABELS[campaign.status]} />
          <InfoRow label="Scope" value={campaign.scopeLabel} />
          <InfoRow label="Responded" value={`${progress.responded} of ${progress.total} (${progress.completionPct}%)`} />
          <InfoRow label="Confirmed" value={String(progress.confirmed)} />
          <InfoRow label="Issues flagged" value={String(progress.issues)} />
          <InfoRow label="Pending" value={String(progress.pending)} />
          <InfoRow label="Due date" value={campaign.dueDay} />
          {campaign.note ? <Note>{campaign.note}</Note> : null}
        </Section>

        {canManage && campaign.status === "open" ? (
          <Section title="Actions">
            {progress.pending > 0 ? (
              <ActionRow
                icon="mail"
                label={busy ? "Sending…" : `Remind pending (${progress.pending})`}
                disabled={busy}
                onPress={() =>
                  void run(async () => {
                    const res = await remindPending({ campaignId: campaign.id });
                    Alert.alert("Reminders queued", `${res.remindedHolders} holder(s) reminded.`);
                  }, "Couldn't send reminders")
                }
              />
            ) : null}
            <ActionRow
              icon="checkCircle"
              label="Close campaign"
              disabled={busy}
              onPress={() =>
                void run(() => setStatus({ campaignId: campaign.id, status: "closed" }), "Couldn't close campaign")
              }
            />
            <ActionRow
              icon="close"
              label="Cancel campaign"
              destructive
              disabled={busy}
              onPress={() =>
                void run(() => setStatus({ campaignId: campaign.id, status: "cancelled" }), "Couldn't cancel campaign")
              }
            />
          </Section>
        ) : null}

        <Section title={`Responses (${visible.length})`}>
          <Picker selectedValue={filter} onValueChange={(v) => setFilter(String(v) as typeof filter)}>
            <Picker.Item label={`All (${items.length})`} value="all" />
            <Picker.Item label={`Pending (${progress.pending})`} value="pending" />
            <Picker.Item label={`Issues (${progress.issues})`} value="issues" />
            <Picker.Item label={`Confirmed (${progress.confirmed})`} value="confirmed" />
          </Picker>
          {visible.map((row) => {
            const statusKey = row.status as AuditResponseStatus;
            const isIssue = isAuditIssueResponse(statusKey);
            const resolved = Boolean(row.resolvedAt);
            return (
              <NavRow
                key={row.id}
                icon={isIssue ? (resolved ? "checkCircle" : "warning") : statusKey === "confirmed" ? "verified" : "clock"}
                iconColor={isIssue && !resolved ? theme.warning : statusKey === "confirmed" ? theme.success : theme.secondaryText}
                title={`${row.assetTag} · ${row.assetName}`}
                subtitle={[
                  row.holderName,
                  AUDIT_RESPONSE_LABELS[statusKey],
                  row.responseNote,
                  resolved ? "Resolved" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onPress={() => {
                  const buttons: { text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void }[] = [
                    { text: "Open asset", onPress: () => router.push(routes.asset(row.assetId)) },
                  ];
                  if (canManage && isIssue && !resolved) {
                    buttons.push({
                      text: "Mark resolved",
                      onPress: () =>
                        void run(() => resolveIssue({ attestationId: row.id }), "Couldn't resolve issue"),
                    });
                  }
                  buttons.push({ text: "Cancel", style: "cancel" });
                  Alert.alert(row.assetTag, row.responseNote ?? `${row.holderName} · ${AUDIT_RESPONSE_LABELS[statusKey]}`, buttons);
                }}
              />
            );
          })}
        </Section>
      </FormScreen>
    </>
  );
}
