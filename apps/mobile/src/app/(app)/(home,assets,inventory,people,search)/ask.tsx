import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  GUS_MAX_HISTORY_TURNS,
  GUS_MAX_MESSAGE_CHARS,
  formatGusMoney,
  humanizeGusStatus,
  stripGusMarkdown,
  type GusPlanSummary,
  type GusTargetRef,
} from "@itam/shared";
import { Column, Switch, Text } from "@expo/ui";
import type { FunctionReturnType } from "convex/server";
import * as ImagePicker from "expo-image-picker";
import { Stack, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, NavRow, Note, PrimaryButton, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useAction, useLive, useMutation } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

export { RouteError as ErrorBoundary } from "~/components/ui";

type MdBlock =
  | { kind: "heading"; text: string }
  | { kind: "code"; text: string }
  | { kind: "bullet"; text: string }
  | { kind: "paragraph"; text: string };

function cleanInlineMd(raw: string): string {
  return raw
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .trim();
}

function parseGusBlocks(markdown: string): MdBlock[] {
  const out: MdBlock[] = [];
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let inCode = false;
  let codeLines: string[] = [];
  let paraLines: string[] = [];

  const flushPara = () => {
    if (paraLines.length > 0) {
      out.push({ kind: "paragraph", text: cleanInlineMd(paraLines.join(" ")) });
      paraLines = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      flushPara();
      if (inCode) {
        if (codeLines.length > 0) out.push({ kind: "code", text: codeLines.join("\n") });
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    if (!trimmed) {
      flushPara();
      continue;
    }
    const heading = /^#{1,4}\s+(.+)$/.exec(trimmed);
    if (heading) {
      flushPara();
      out.push({ kind: "heading", text: cleanInlineMd(heading[1]!) });
      continue;
    }
    const bullet = /^(?:[-*•]|\d+\.)\s+(.+)$/.exec(trimmed);
    if (bullet) {
      flushPara();
      out.push({ kind: "bullet", text: cleanInlineMd(bullet[1]!) });
      continue;
    }
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      flushPara();
      if (!/^\|[\s:-]+\|/.test(trimmed)) {
        const cells = trimmed
          .slice(1, -1)
          .split("|")
          .map((c) => cleanInlineMd(c))
          .filter(Boolean);
        if (cells.length > 0) out.push({ kind: "bullet", text: cells.join(" · ") });
      }
      continue;
    }
    paraLines.push(trimmed);
  }
  flushPara();
  if (codeLines.length > 0) out.push({ kind: "code", text: codeLines.join("\n") });
  return out;
}

function GusReplyBlocks({ reply }: { reply: string }) {
  const theme = useTheme();
  const blocks = parseGusBlocks(reply);
  if (blocks.length === 0) return <Note>{`GUS: ${stripGusMarkdown(reply)}`}</Note>;
  return (
    <Column spacing={6}>
      {blocks.map((block, idx) => {
        if (block.kind === "heading") {
          return (
            <Text key={idx} textStyle={{ color: theme.text, fontWeight: "700", fontSize: 15 }}>
              {block.text}
            </Text>
          );
        }
        if (block.kind === "code") {
          return (
            <Text key={idx} textStyle={{ color: theme.secondaryText, fontSize: 13 }}>
              {block.text}
            </Text>
          );
        }
        if (block.kind === "bullet") {
          return (
            <Text key={idx} textStyle={{ color: theme.text, fontSize: 14 }}>
              {`• ${block.text}`}
            </Text>
          );
        }
        return (
          <Text key={idx} textStyle={{ color: theme.text, fontSize: 15 }}>
            {block.text}
          </Text>
        );
      })}
    </Column>
  );
}

type AskAnswer = FunctionReturnType<typeof api.ask.ask>;
type Turn =
  | { id: string; question: string; answer: AskAnswer; decisionNote?: string }
  | { id: string; question: string; error: string };

export default function AskScreen() {
  const { can, access } = useSession();
  const allowed = can("assets.read") || can("inventory.read") || can("projects.read");
  const status = useLive(api.askData.status, allowed ? {} : "skip");
  if (!access || (allowed && status.status === "loading")) return <Loading />;
  return (
    <>
      <Stack.Screen options={{ title: "GUS" }} />
      {status.data?.enabled ? (
        <Chat
          key={access.user?.id + "-" + status.data.version}
          examples={status.data.examples}
          capabilities={status.data.capabilities}
          writeCapabilities={status.data.writeCapabilities}
          actionsEnabled={status.data.actionsEnabled}
          provider={status.data.provider}
          version={status.data.version}
        />
      ) : (
        <FormScreen>
          <Note>{status.error ?? "GUS is unavailable for this account."}</Note>
        </FormScreen>
      )}
    </>
  );
}

function parsePlanJson(raw: string | undefined): GusPlanSummary | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GusPlanSummary;
  } catch {
    return null;
  }
}

function Chat({
  provider,
  version,
  examples,
  capabilities,
  writeCapabilities,
  actionsEnabled,
}: {
  provider: string;
  version: number;
  examples: string[];
  capabilities: string[];
  writeCapabilities: string[];
  actionsEnabled: boolean;
}) {
  const ask = useAction(api.ask.ask);
  const router = useRouter();
  const [text, setText] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [photo, setPhoto] = useState<{ base64: string; contentType: "image/jpeg" | "image/png" | "image/webp"; label: string } | null>(null);
  const [expandedTraces, setExpandedTraces] = useState<Set<string>>(() => new Set());
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());

  function clearInput() {
    setText("");
    setPhoto(null);
    setRevision((i) => i + 1);
  }

  async function pickPhoto(source: "camera" | "library") {
    try {
      const perm =
        source === "camera"
          ? await ImagePicker.requestCameraPermissionsAsync()
          : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert("Permission needed", "Allow camera or photo access to send photos to GUS.");
        return;
      }
      const res =
        source === "camera"
          ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.65, base64: true })
          : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.65, base64: true });
      const asset = res.assets?.[0];
      const base64 = asset?.base64;
      if (res.canceled || !asset || !base64) return;
      if (base64.length > 5_400_000) {
        Alert.alert("Photo too large", "Choose a smaller photo to attach to GUS.");
        return;
      }
      const rawMime = (asset.mimeType ?? "image/jpeg").toLowerCase();
      const contentType: "image/jpeg" | "image/png" | "image/webp" =
        rawMime === "image/png" ? "image/png" : rawMime === "image/webp" ? "image/webp" : "image/jpeg";
      setPhoto({
        base64,
        contentType,
        label: asset.fileName ?? "Attached photo",
      });
    } catch (caught) {
      Alert.alert("Could not attach photo", errorMessage(caught));
    }
  }

  function openTarget(target: GusTargetRef) {
    if (target.kind === "license") {
      router.push(routes.license(target.id));
    } else if (target.kind === "contract") {
      router.push(routes.contract(target.id));
    } else if (target.kind === "project") {
      router.push(routes.project(target.id));
    } else if (target.kind === "stock") {
      router.push(routes.stock(target.id));
    } else {
      router.push(routes.asset(target.id));
    }
  }

  async function submit(override?: string) {
    const attached = override ? null : photo;
    const question = (override ?? text).trim() || (attached ? "Read this photo and help me look it up in Nidus." : "");
    if (!question || busy) return;
    setBusy(true);
    clearInput();

    const history: Array<{ role: "user" | "assistant"; text: string }> = [];
    for (const t of turns.slice(-Math.floor(GUS_MAX_HISTORY_TURNS / 2))) {
      history.push({ role: "user", text: t.question });
      if ("answer" in t) {
        const parts = [stripGusMarkdown(t.answer.reply)];
        if (t.answer.rows.length > 0) {
          parts.push(
            `[Records referenced: ${t.answer.rows
              .slice(0, 6)
              .map((r) => `${r.kind}:${r.title}(${r.id})`)
              .join(", ")}]`,
          );
        }
        if (t.decisionNote) parts.push(`[User decision: ${t.decisionNote}]`);
        history.push({ role: "assistant", text: parts.join(" ").slice(0, GUS_MAX_MESSAGE_CHARS) });
      }
    }

    try {
      const answer = await ask({
        question,
        version,
        ...(history.length ? { history } : {}),
        ...(attached ? { imageBase64: attached.base64, imageContentType: attached.contentType } : {}),
      });
      setTurns((prev) => [...prev, { id: String(Date.now()), question: attached ? `${question} [Photo attached]` : question, answer }]);
    } catch (e) {
      setTurns((prev) => [...prev, { id: String(Date.now()), question, error: errorMessage(e) }]);
    } finally {
      setBusy(false);
    }
  }

  function recordDecision(turnId: string, note: string) {
    setTurns((prev) =>
      prev.map((t) => (t.id === turnId && "answer" in t ? { ...t, decisionNote: note } : t)),
    );
  }

  const latest = turns[turns.length - 1];
  const latestOptions = latest && "answer" in latest ? latest.answer.suggestions : [];
  const latestIsClarify = latest && "answer" in latest && latest.answer.kind === "clarify";

  return (
    <FormScreen>
      {turns.length === 0 ? (
        <Section title="GUS">
          <Note>
            {actionsEnabled
              ? `Hey! I'm GUS. Ask me about ${capabilities.length ? capabilities.join(", ") : "your records"}, or ask me to ${writeCapabilities.join(", ")}. I'll show every lookup I run, ask if anything is unclear, and always get your approval before applying changes.`
              : `Hey! I'm GUS. Ask me about ${capabilities.length ? capabilities.join(", ") : "your records"}. I'll show every lookup I run and ask if anything is unclear.`}
          </Note>
        </Section>
      ) : null}

      {turns.map((turn, index) => {
        const isLatest = index === turns.length - 1;
        if ("error" in turn) {
          return (
            <Section key={turn.id} title={`You: ${turn.question}`}>
              <ErrorNote message={turn.error} />
            </Section>
          );
        }
        const a = turn.answer;
        const traceOpen = expandedTraces.has(turn.id);
        const showAllRows = isLatest || expandedRows.has(turn.id);
        const visibleRows = showAllRows ? a.rows : a.rows.slice(0, 6);
        return (
          <Section key={turn.id} title={`You: ${turn.question}`}>
            {a.steps.length > 0 ? (
              <>
                <ActionRow
                  icon="search"
                  label={
                    traceOpen
                      ? `Hide ${a.steps.length} lookup step${a.steps.length === 1 ? "" : "s"}`
                      : `Checked ${a.steps.length} lookup${a.steps.length === 1 ? "" : "s"}`
                  }
                  onPress={() =>
                    setExpandedTraces((prev) => {
                      const next = new Set(prev);
                      if (next.has(turn.id)) next.delete(turn.id);
                      else next.add(turn.id);
                      return next;
                    })
                  }
                />
                {traceOpen
                  ? a.steps.map((step, si) => (
                      <InfoRow key={si} label={step.label} value={step.detail ?? "OK"} />
                    ))
                  : null}
              </>
            ) : null}
            {a.clarificationReason ? <Note>{a.clarificationReason}</Note> : null}
            <GusReplyBlocks reply={a.reply} />
            {a.actionPlanId ? (
              <MobileActionPlan
                planId={a.actionPlanId}
                initialPlan={parsePlanJson(a.actionPlanJson)}
                onOpenTarget={openTarget}
                onDecided={(note) => recordDecision(turn.id, note)}
              />
            ) : null}
            {a.rows.length > 0 && a.kind !== "proposal" ? (
              <>
                {visibleRows.map((r, i) => (
                  <NavRow
                    key={r.id + i}
                    title={r.title}
                    subtitle={[r.detail, formatGusMoney(r.cost), r.date].filter(Boolean).join(" · ")}
                    onPress={() => openTarget({ kind: r.kind, id: r.id, label: r.title })}
                  />
                ))}
                {!showAllRows && a.rows.length > 6 ? (
                  <ActionRow
                    label={`Show all ${a.rows.length} records`}
                    onPress={() =>
                      setExpandedRows((prev) => new Set(prev).add(turn.id))
                    }
                  />
                ) : null}
              </>
            ) : null}
          </Section>
        );
      })}

      {latestOptions.length > 0 && !busy ? (
        <Section title={latestIsClarify ? "Choose an answer" : "Follow up"}>
          {latestOptions.map((suggestion) => (
            <ActionRow key={suggestion} label={suggestion} onPress={() => void submit(suggestion)} />
          ))}
        </Section>
      ) : null}

      <Section title={turns.length ? "Reply to GUS" : "Ask GUS"}>
        <Field
          key={revision}
          defaultValue={text}
          placeholder={
            turns.length
              ? "Reply or ask a follow-up…"
              : actionsEnabled
                ? "Ask a question or ask GUS to draft a change…"
                : (examples[0] ?? "Ask about inventory or projects")
          }
          maxLength={GUS_MAX_MESSAGE_CHARS}
          onChangeText={setText}
          editable={!busy}
        />
        {photo ? (
          <>
            <InfoRow label="Attached photo" value={photo.label} />
            <ActionRow icon="close" label="Remove photo" destructive onPress={() => setPhoto(null)} />
          </>
        ) : (
          <ActionRow
            icon="camera"
            label="Attach equipment or label photo"
            disabled={busy}
            onPress={() =>
              Alert.alert("Attach photo for GUS", "Take a photo of a label or damaged device, or pick one from Photos.", [
                { text: "Take photo", onPress: () => void pickPhoto("camera") },
                { text: "Choose from library", onPress: () => void pickPhoto("library") },
                { text: "Cancel", style: "cancel" },
              ])
            }
          />
        )}
        <SectionFooter>
          <Note>
            {actionsEnabled
              ? `${provider} sees your chat, any attached photo, and lookups. Every edit requires your approval before applying.`
              : `${provider} sees your chat, any attached photo, and lookups. Read-only.`}
          </Note>
        </SectionFooter>
        <ActionRow
          label={busy ? "Checking records…" : "Send"}
          disabled={busy || (!text.trim() && !photo)}
          onPress={() => void submit()}
        />
        {turns.length > 0 ? (
          <ActionRow label="New chat" disabled={busy} onPress={() => setTurns([])} />
        ) : null}
      </Section>

      {turns.length === 0 && !busy ? (
        <Section title="Try asking">
          {examples.map((example) => (
            <ActionRow key={example} label={example} onPress={() => void submit(example)} />
          ))}
        </Section>
      ) : null}
    </FormScreen>
  );
}

function MobileActionPlan({
  planId,
  initialPlan,
  onOpenTarget,
  onDecided,
}: {
  planId: Id<"gusActionPlans">;
  initialPlan: GusPlanSummary | null;
  onOpenTarget: (target: GusTargetRef) => void;
  onDecided: (note: string) => void;
}) {
  const theme = useTheme();
  const live = useLive(api.gusTools.getPlan, { planId });
  const approvePlan = useMutation(api.gusTools.approvePlan);
  const cancelPlan = useMutation(api.gusTools.cancelPlan);

  const plan = live.data ?? initialPlan;
  const [selectedIds, setSelectedIds] = useState<string[]>(() => initialPlan?.actions.map((a) => a.id) ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (plan && selectedIds.length === 0 && plan.actions.length > 0 && plan.status === "pending") {
      setSelectedIds(plan.actions.map((a) => a.id));
    }
  }, [plan, selectedIds.length]);

  if (!plan) return null;
  const isPending = plan.status === "pending";
  const multi = plan.actions.length > 1;
  const selectedSet = new Set(selectedIds);

  async function onApprove() {
    if (!plan) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await approvePlan({
        planId,
        ...(multi ? { selectedActionIds: selectedIds } : {}),
      });
      const count = res.plan.results.filter((r) => r.status === "applied").length;
      onDecided(`Approved and applied ${count} change(s): ${res.plan.results.map((r) => r.message).join("; ")}`);
    } catch (caught) {
      setErr(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onCancel() {
    setBusy(true);
    setErr(null);
    try {
      await cancelPlan({ planId });
      onDecided("Cancelled proposed changes (nothing applied).");
    } catch (caught) {
      setErr(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <InfoRow
        label="Proposed changes"
        value={
          plan.status === "pending"
            ? "Awaiting approval"
            : plan.status === "applied"
              ? "Applied"
              : plan.status === "cancelled"
                ? "Cancelled"
                : "Expired"
        }
      />

      {plan.status === "applied" && plan.results.length > 0
        ? plan.results.map((outcome) => (
            <NavRow
              key={outcome.actionId}
              icon="checkCircle"
              iconColor={outcome.status === "applied" ? theme.success : theme.secondaryText}
              title={outcome.message}
              subtitle={outcome.record?.label}
              onPress={outcome.record ? () => onOpenTarget(outcome.record!) : undefined}
            />
          ))
        : plan.actions.map((action, idx) => {
            const included = !multi || selectedSet.has(action.id);
            return (
              <Section key={action.id} title={`${multi ? `${idx + 1}. ` : ""}${action.title}`}>
                {isPending && multi ? (
                  <Switch
                    label="Include this change"
                    value={included}
                    onValueChange={(v) =>
                      setSelectedIds((prev) =>
                        v ? (prev.includes(action.id) ? prev : [...prev, action.id]) : prev.filter((x) => x !== action.id),
                      )
                    }
                  />
                ) : null}
                <Note>{action.summary}</Note>
                {action.target ? (
                  <NavRow
                    title={`Inspect ${action.target.label}`}
                    onPress={() => onOpenTarget(action.target!)}
                  />
                ) : null}
                {action.changes.map((diff) => {
                  const fmt = (val: string | null) => {
                    if (val === null) return "—";
                    const f = diff.field.toLowerCase();
                    if (f.includes("status") || f.includes("condition") || f === "state") {
                      return humanizeGusStatus(val) || val;
                    }
                    return formatGusMoney(val);
                  };
                  return (
                    <InfoRow
                      key={diff.field}
                      label={diff.field}
                      value={diff.before ? `${fmt(diff.before)} → ${fmt(diff.after)}` : fmt(diff.after)}
                    />
                  );
                })}
                {action.warnings.map((w, i) => (
                  <Note key={i}>{`Note: ${w}`}</Note>
                ))}
              </Section>
            );
          })}

      <ErrorNote message={err} />

      {isPending ? (
        <>
          <PrimaryButton
            label={busy ? "Applying…" : multi ? `Approve & apply (${selectedIds.length})` : "Approve & apply"}
            disabled={busy || (multi && selectedIds.length === 0)}
            onPress={() => void onApprove()}
          />
          <ActionRow label="Cancel proposal" destructive disabled={busy} onPress={() => void onCancel()} />
        </>
      ) : null}
    </>
  );
}
