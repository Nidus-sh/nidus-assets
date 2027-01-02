import { api } from "@itam/convex/api";
import {
  AUTOMATION_ACTION_KINDS,
  AUTOMATION_ACTION_LABELS,
  AUTOMATION_TRIGGERS,
  AUTOMATION_TRIGGER_LABELS,
  type AutomationActionKind,
  type AutomationTrigger,
} from "@itam/shared";
import { Picker } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { Alert } from "react-native";
import { ActionRow, EmptyState, Field, FormScreen, Loading, Message, NavRow, PrimaryButton, Section } from "~/components/ui";
import { useLive, useMutation, useRun } from "~/lib/data";
import { formatDateTime } from "~/lib/format";
import { useSession } from "~/lib/session";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function AdminAutomationScreen() {
  const { can } = useSession();
  const { busy, run } = useRun();
  const data = useLive(api.automation.list, can("admin.access") ? {} : "skip");
  const saveRule = useMutation(api.automation.save);
  const setEnabled = useMutation(api.automation.setEnabled);
  const dryRun = useMutation(api.automation.dryRun);
  const runRuleNow = useMutation(api.automation.runRuleNow);
  const removeRule = useMutation(api.automation.remove);

  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [trigger, setTrigger] = useState<AutomationTrigger>("stock.below_reorder");
  const [actionKind, setActionKind] = useState<AutomationActionKind>("notify_role");
  const [targetRole, setTargetRole] = useState<"admin" | "manager" | "tech">("manager");

  if (!can("admin.access")) {
    return (
      <>
        <Stack.Screen options={{ title: "Automation" }} />
        <Message icon="lock" title="Admin access required" message="Only company administrators can manage automation rules." />
      </>
    );
  }
  if (data.status === "loading" && !data.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Automation" }} />
        <Loading />
      </>
    );
  }
  if (data.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Automation" }} />
        <Message icon="warning" title="Couldn't load automation rules" message={data.error} />
      </>
    );
  }

  const { rules, runs, projects } = data.data;

  function submit() {
    if (name.trim().length < 2) {
      Alert.alert("Missing name", "Enter a name for this rule.");
      return;
    }
    const projectId = actionKind === "create_project_task" ? projects[0]?.id : undefined;
    if (actionKind === "create_project_task" && !projectId) {
      Alert.alert("Project needed", "Create an active project first.");
      return;
    }
    void run(async () => {
      await saveRule({
        name: name.trim(),
        trigger,
        conditions: [],
        actions: [
          {
            kind: actionKind,
            ...(actionKind === "notify_role" ? { targetRole, severity: "info" } : {}),
            ...(projectId ? { projectId } : {}),
            ...(actionKind === "fire_webhook" ? { webhookEvent: "automation.triggered" } : {}),
          },
        ],
        enabled: true,
      });
      setName("");
      setCreating(false);
    }, "Couldn't save rule");
  }

  return (
    <>
      <Stack.Screen options={{ title: "Automation" }} />
      <FormScreen>
        <Section>
          <ActionRow
            icon={creating ? "close" : "add"}
            label={creating ? "Close rule builder" : "New automation rule"}
            onPress={() => setCreating((v) => !v)}
          />
        </Section>

        {creating ? (
          <Section title="New rule">
            <Field label="Rule name" placeholder="Alert managers on low stock" onChangeText={setName} />
            <Picker selectedValue={trigger} onValueChange={(v) => setTrigger(v as AutomationTrigger)}>
              {AUTOMATION_TRIGGERS.map((t) => (
                <Picker.Item key={t} label={`When: ${AUTOMATION_TRIGGER_LABELS[t]}`} value={t} />
              ))}
            </Picker>
            <Picker selectedValue={actionKind} onValueChange={(v) => setActionKind(v as AutomationActionKind)}>
              {AUTOMATION_ACTION_KINDS.map((k) => (
                <Picker.Item key={k} label={`Then: ${AUTOMATION_ACTION_LABELS[k]}`} value={k} />
              ))}
            </Picker>
            {actionKind === "notify_role" ? (
              <Picker selectedValue={targetRole} onValueChange={(v) => setTargetRole(v as "admin" | "manager" | "tech")}>
                <Picker.Item label="Notify: Admins" value="admin" />
                <Picker.Item label="Notify: Managers" value="manager" />
                <Picker.Item label="Notify: Technicians" value="tech" />
              </Picker>
            ) : null}
            <PrimaryButton label="Save rule" disabled={busy} onPress={submit} />
          </Section>
        ) : null}

        <Section title={`Rules (${rules.length})`}>
          {rules.length === 0 ? (
            <EmptyState icon="bolt" title="No automation rules yet" message="Trigger alerts, discrepancies, project tasks, or webhooks." />
          ) : null}
          {rules.map((rule) => (
            <NavRow
              key={rule.id}
              icon="bolt"
              title={rule.name}
              subtitle={`${rule.triggerLabel} · ${rule.runCount} run${rule.runCount === 1 ? "" : "s"}`}
              value={rule.enabled ? "Active" : "Paused"}
              onPress={() =>
                Alert.alert(rule.name, rule.triggerLabel, [
                  {
                    text: "Dry run preview",
                    onPress: () =>
                      void run(async () => {
                        const res = await dryRun({ ruleId: rule.id });
                        Alert.alert("Dry run result", res.summary);
                      }),
                  },
                  {
                    text: "Run now",
                    onPress: () =>
                      void run(async () => {
                        const res = await runRuleNow({ ruleId: rule.id });
                        Alert.alert("Rule executed", res.summary);
                      }),
                  },
                  {
                    text: rule.enabled ? "Pause rule" : "Enable rule",
                    onPress: () => void run(() => setEnabled({ ruleId: rule.id, enabled: !rule.enabled })),
                  },
                  {
                    text: "Delete rule",
                    style: "destructive",
                    onPress: () => void run(() => removeRule({ ruleId: rule.id })),
                  },
                  { text: "Cancel", style: "cancel" },
                ])
              }
            />
          ))}
        </Section>

        {runs.length > 0 ? (
          <Section title={`Recent runs (${runs.length})`}>
            {runs.slice(0, 20).map((r) => (
              <NavRow
                key={r.id}
                icon={r.mode === "live" ? "play" : "info"}
                title={r.ruleName}
                subtitle={`${r.summary} · ${formatDateTime(r.createdAt)}`}
                value={r.mode === "live" ? "Live" : "Dry run"}
              />
            ))}
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
