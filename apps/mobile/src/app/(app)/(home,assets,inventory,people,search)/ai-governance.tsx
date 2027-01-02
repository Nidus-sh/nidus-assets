import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  AI_DATA_CLASSIFICATIONS,
  AI_DATA_CLASSIFICATION_LABELS,
  AI_TOOL_APPROVAL_LABELS,
  AI_TOOL_APPROVAL_STATUSES,
  AI_TOOL_CATEGORIES,
  AI_TOOL_CATEGORY_LABELS,
  AI_TOOL_RISK_LABELS,
  AI_TOOL_RISK_LEVELS,
  type AiDataClassification,
  type AiToolApprovalStatus,
  type AiToolCategory,
  type AiToolRiskLevel,
} from "@itam/shared";
import { Picker, Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useState } from "react";
import { Alert } from "react-native";
import {
  ActionRow,
  EmptyState,
  Field,
  FormScreen,
  InfoRow,
  Loading,
  Message,
  NavRow,
  Note,
  Section,
} from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { useTheme } from "~/lib/theme";
import { ScreenOptions } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function AiGovernanceScreen() {
  const theme = useTheme();
  const convex = useConvex();
  const { run, busy } = useRun();
  const overview = useLive(api.aiGovernance.overview, {});
  const syncFromSaas = useMutation(api.aiGovernance.syncFromSaas);
  const saveTool = useMutation(api.aiGovernance.saveTool);
  const setArchived = useMutation(api.aiGovernance.setArchived);
  const startAiReview = useMutation(api.aiGovernance.startAiReview);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<Id<"aiToolsRegistry"> | null>(null);
  const [name, setName] = useState("");
  const [vendor, setVendor] = useState("");
  const [category, setCategory] = useState<AiToolCategory>("llm_assistant");
  const [approvalStatus, setApprovalStatus] = useState<AiToolApprovalStatus>("under_review");
  const [riskLevel, setRiskLevel] = useState<AiToolRiskLevel>("medium");
  const [dataClassification, setDataClassification] = useState<AiDataClassification>("public");
  const [dpaVerified, setDpaVerified] = useState(false);
  const [zeroRetentionVerified, setZeroRetentionVerified] = useState(false);
  const [notes, setNotes] = useState("");

  if (overview.status === "loading") {
    return (
      <>
        <ScreenOptions options={{ title: "AI Governance" }} />
        <Loading />
      </>
    );
  }
  if (overview.status === "error" || !overview.data) {
    return (
      <>
        <ScreenOptions options={{ title: "AI Governance" }} />
        <Message icon="warning" title="Couldn't load AI register" message={overview.error ?? "Unavailable."} />
      </>
    );
  }

  const data = overview.data;
  const shadowCount = data.tools.filter((t) => t.approvalStatus !== "approved").length;
  const highRiskCount = data.tools.filter((t) => t.riskLevel === "high" || t.riskLevel === "critical").length;
  const approvedCount = data.tools.filter((t) => t.approvalStatus === "approved").length;
  const dpaCount = data.tools.filter((t) => t.dpaVerified).length;

  function openNew() {
    setEditingId(null);
    setName("");
    setVendor("");
    setCategory("llm_assistant");
    setApprovalStatus("under_review");
    setRiskLevel("medium");
    setDataClassification("public");
    setDpaVerified(false);
    setZeroRetentionVerified(false);
    setNotes("");
    setFormOpen(true);
  }

  function openEdit(tool: (typeof data.tools)[number]) {
    setEditingId(tool.id);
    setName(tool.name);
    setVendor(tool.vendor ?? "");
    setCategory(tool.category);
    setApprovalStatus(tool.approvalStatus);
    setRiskLevel(tool.riskLevel);
    setDataClassification(tool.dataClassification);
    setDpaVerified(tool.dpaVerified);
    setZeroRetentionVerified(tool.zeroRetentionVerified);
    setNotes(tool.notes ?? "");
    setFormOpen(true);
  }

  function onSave() {
    if (name.trim().length < 2) {
      Alert.alert("Missing name", "Enter the AI tool name.");
      return;
    }
    void run(async () => {
      await saveTool({
        ...(editingId ? { toolId: editingId } : {}),
        name: name.trim(),
        ...(vendor.trim() ? { vendor: vendor.trim() } : {}),
        category,
        approvalStatus,
        riskLevel,
        dataClassification,
        dpaVerified,
        zeroRetentionVerified,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      setFormOpen(false);
      setEditingId(null);
    }, "Couldn't save AI tool");
  }

  async function onExportCsv() {
    await run(async () => {
      const doc = await convex.query(api.aiGovernance.exportCsv, {});
      const file = new File(Paths.cache, doc.filename);
      if (file.exists) file.delete();
      file.create();
      file.write(doc.body);
      await Sharing.shareAsync(file.uri, { mimeType: doc.contentType, dialogTitle: doc.filename });
    }, "Couldn't export CSV");
  }

  return (
    <>
      <ScreenOptions options={{ title: "AI Governance" }} />
      <FormScreen>
        <Section title="Register overview">
          <InfoRow label="Tracked AI tools" value={String(data.tools.length)} />
          <InfoRow label="Unapproved / under review" value={String(shadowCount)} />
          <InfoRow label="High / critical risk" value={String(highRiskCount)} />
          <InfoRow label="Approved" value={String(approvedCount)} />
          <InfoRow label="DPA verified" value={String(dpaCount)} />
        </Section>

        <Section title="Actions">
          {data.canManage ? (
            <>
              <ActionRow
                icon="sync"
                label={busy ? "Scanning…" : "Scan Entra SaaS for Shadow AI"}
                disabled={busy}
                onPress={() =>
                  void run(async () => {
                    const res = await syncFromSaas({});
                    Alert.alert(
                      "Entra AI scan finished",
                      `${res.added} new tool(s), ${res.updated} updated from ${res.scanned} Entra app(s).`,
                    );
                  }, "Couldn't scan Entra apps")
                }
              />
              <ActionRow
                icon={formOpen ? "close" : "add"}
                label={formOpen ? "Close tool form" : "Register AI tool"}
                onPress={() => (formOpen ? setFormOpen(false) : openNew())}
              />
            </>
          ) : null}
          {data.aiEnabled && data.canManage ? (
            <ActionRow
              icon="sparkles"
              label={busy ? "Reviewing…" : "Run AI risk review"}
              disabled={busy}
              onPress={() => void run(() => startAiReview({}), "Couldn't run AI review")}
            />
          ) : null}
          <ActionRow
            icon="download"
            label="Export compliance CSV (SOC 2 / EU AI Act)"
            disabled={busy}
            onPress={() => void onExportCsv()}
          />
        </Section>

        {formOpen ? (
          <Section title={editingId ? "Edit AI tool" : "Register AI tool"}>
            <Field label="Tool name" defaultValue={name} placeholder="e.g. ChatGPT Enterprise" onChangeText={setName} />
            <Field label="Vendor" defaultValue={vendor} placeholder="e.g. OpenAI" onChangeText={setVendor} />
            <Picker selectedValue={category} onValueChange={(v) => setCategory(String(v) as AiToolCategory)}>
              {AI_TOOL_CATEGORIES.map((c) => (
                <Picker.Item key={c} label={`Category: ${AI_TOOL_CATEGORY_LABELS[c]}`} value={c} />
              ))}
            </Picker>
            <Picker selectedValue={approvalStatus} onValueChange={(v) => setApprovalStatus(String(v) as AiToolApprovalStatus)}>
              {AI_TOOL_APPROVAL_STATUSES.map((s) => (
                <Picker.Item key={s} label={`Status: ${AI_TOOL_APPROVAL_LABELS[s]}`} value={s} />
              ))}
            </Picker>
            <Picker selectedValue={riskLevel} onValueChange={(v) => setRiskLevel(String(v) as AiToolRiskLevel)}>
              {AI_TOOL_RISK_LEVELS.map((r) => (
                <Picker.Item key={r} label={`Risk: ${AI_TOOL_RISK_LABELS[r]}`} value={r} />
              ))}
            </Picker>
            <Picker selectedValue={dataClassification} onValueChange={(v) => setDataClassification(String(v) as AiDataClassification)}>
              {AI_DATA_CLASSIFICATIONS.map((d) => (
                <Picker.Item key={d} label={`Data allowed: ${AI_DATA_CLASSIFICATION_LABELS[d]}`} value={d} />
              ))}
            </Picker>
            <Switch label="DPA verified" value={dpaVerified} onValueChange={setDpaVerified} />
            <Switch label="Zero data retention verified" value={zeroRetentionVerified} onValueChange={setZeroRetentionVerified} />
            <Field label="Notes" defaultValue={notes} placeholder="Review notes or policy guardrails" onChangeText={setNotes} />
            <ActionRow icon="check" label={busy ? "Saving…" : "Save AI tool"} disabled={busy} onPress={onSave} />
          </Section>
        ) : null}

        {data.latestRun?.result?.overview ? (
          <Section title="AI risk review">
            <Note>{data.latestRun.result.overview}</Note>
            {data.latestRun.result.items.map((item) => (
              <InfoRow key={item.toolId} label={item.plainEnglishRisk} value={item.recommendedAction} />
            ))}
          </Section>
        ) : null}

        <Section title={`AI tools (${data.tools.length})`}>
          {data.tools.length === 0 ? (
            <EmptyState
              icon="shield"
              title="No AI tools registered"
              message="Scan Microsoft Entra SaaS apps or register tools manually to build your AI governance register."
            />
          ) : (
            data.tools.map((tool) => (
              <NavRow
                key={tool.id}
                icon={tool.riskLevel === "critical" || tool.riskLevel === "high" ? "warning" : "shield"}
                iconColor={
                  tool.riskLevel === "critical"
                    ? theme.danger
                    : tool.riskLevel === "high" || tool.approvalStatus === "prohibited"
                      ? theme.warning
                      : theme.tint
                }
                title={tool.name}
                subtitle={[
                  AI_TOOL_APPROVAL_LABELS[tool.approvalStatus],
                  AI_TOOL_RISK_LABELS[tool.riskLevel],
                  AI_TOOL_CATEGORY_LABELS[tool.category],
                  `${tool.userCount} user${tool.userCount === 1 ? "" : "s"}`,
                  tool.dpaVerified ? "DPA ✓" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                onPress={
                  data.canManage
                    ? () =>
                        Alert.alert(tool.name, tool.vendor ?? AI_TOOL_CATEGORY_LABELS[tool.category], [
                          { text: "Edit review", onPress: () => openEdit(tool) },
                          {
                            text: "Archive tool",
                            style: "destructive",
                            onPress: () =>
                              void run(() => setArchived({ toolId: tool.id, isArchived: true }), "Couldn't archive tool"),
                          },
                          { text: "Cancel", style: "cancel" },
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
