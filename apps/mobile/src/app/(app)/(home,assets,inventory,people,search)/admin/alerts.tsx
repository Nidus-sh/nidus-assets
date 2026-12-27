import { api } from "@itam/convex/api";
import { Picker, Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { ActionRow, ErrorNote, Field, FormScreen, Loading, Message, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";

export { RouteError as ErrorBoundary };

export default function AdminAlertsScreen() {
  const data = useLive(api.alerts.listRules, {});
  const updateRule = useMutation(api.alerts.updateRule);
  const updateTeams = useMutation(api.alerts.updateTeams);
  const updateSlack = useMutation(api.alerts.updateSlack);
  const setReorder = useMutation(api.stock.setDefaultReorderPoint);
  const evaluateNow = useMutation(api.alerts.evaluateNow);

  const [teamsOn, setTeamsOn] = useState(false);
  const [webhook, setWebhook] = useState("");
  const [slackOn, setSlackOn] = useState(false);
  const [slackWebhook, setSlackWebhook] = useState("");
  const [reorderCustom, setReorderCustom] = useState(false);
  const [reorderText, setReorderText] = useState("3");
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadedTeams = data.data?.teams?.enabled;
  const loadedSlack = data.data?.slack?.enabled;
  const loadedReorder = data.data?.defaultReorderPoint;
  useEffect(() => {
    if (data.status !== "ready") return;
    setTeamsOn(loadedTeams ?? false);
    setSlackOn(loadedSlack ?? false);
    setReorderCustom(loadedReorder != null);
    setReorderText(String(loadedReorder ?? 3));
    setFormKey((k) => k + 1);
  }, [data.status, loadedTeams, loadedSlack, loadedReorder]);

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true);
    setError(null);
    if (ok) setNotice(null);
    try {
      await fn();
      if (ok) setNotice(ok);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (data.status === "loading") {
    return (
      <>
        <Stack.Screen options={{ title: "Alerts" }} />
        <Loading />
      </>
    );
  }
  if (data.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Alerts" }} />
        <Message icon="warning" title="Couldn't load alerts" message={data.error} />
      </>
    );
  }

  const teamsLast4 = data.data.teams?.last4;
  const slackLast4 = data.data.slack?.last4;

  return (
    <>
      <Stack.Screen options={{ title: "Alerts" }} />
      <FormScreen>
        {notice ? (
          <Section>
            <SectionFooter>
              <Note>{notice}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />

        {data.data.rules.map((rule) => (
          <Section key={rule.key}>
            <Switch
              label={rule.label}
              value={rule.enabled}
              onValueChange={(enabled) =>
                void act(() =>
                  updateRule({
                    key: rule.key,
                    enabled,
                    severity: rule.severity,
                    email: rule.email,
                    teams: rule.teams,
                    slack: rule.slack,
                    push: rule.push,
                  }),
                )
              }
            />
            {rule.enabled ? (
              <>
                <Picker
                  selectedValue={rule.severity}
                  onValueChange={(severity) =>
                    void act(() =>
                      updateRule({
                        key: rule.key,
                        enabled: rule.enabled,
                        severity: severity === "urgent" ? "urgent" : "info",
                        email: rule.email,
                        teams: rule.teams,
                        slack: rule.slack,
                        push: rule.push,
                      }),
                    )
                  }
                >
                  <Picker.Item label="Severity: Info" value="info" />
                  <Picker.Item label="Severity: Urgent" value="urgent" />
                </Picker>
                <Switch
                  label="Email"
                  value={rule.email}
                  onValueChange={(email) =>
                    void act(() =>
                      updateRule({
                        key: rule.key,
                        enabled: rule.enabled,
                        severity: rule.severity,
                        email,
                        teams: rule.teams,
                        slack: rule.slack,
                        push: rule.push,
                      }),
                    )
                  }
                />
                <Switch
                  label="Teams"
                  value={rule.teams}
                  onValueChange={(teams) =>
                    void act(() =>
                      updateRule({
                        key: rule.key,
                        enabled: rule.enabled,
                        severity: rule.severity,
                        email: rule.email,
                        teams,
                        slack: rule.slack,
                        push: rule.push,
                      }),
                    )
                  }
                />
                <Switch
                  label="Slack"
                  value={rule.slack}
                  onValueChange={(slack) =>
                    void act(() =>
                      updateRule({
                        key: rule.key,
                        enabled: rule.enabled,
                        severity: rule.severity,
                        email: rule.email,
                        teams: rule.teams,
                        slack,
                        push: rule.push,
                      }),
                    )
                  }
                />
                <Switch
                  label="Push"
                  value={rule.push}
                  onValueChange={(push) =>
                    void act(() =>
                      updateRule({
                        key: rule.key,
                        enabled: rule.enabled,
                        severity: rule.severity,
                        email: rule.email,
                        teams: rule.teams,
                        slack: rule.slack,
                        push,
                      }),
                    )
                  }
                />
              </>
            ) : null}
            <SectionFooter>
              <Note>{rule.description}</Note>
            </SectionFooter>
          </Section>
        ))}

        <Section title="Microsoft Teams">
          <Switch label="Post to Teams" value={teamsOn} onValueChange={setTeamsOn} />
          <Field
            key={`teams-${formKey}`}
            placeholder={teamsLast4 ? `Webhook URL (…${teamsLast4})` : "Webhook URL"}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setWebhook}
          />
          <ActionRow
            label="Save Teams"
            disabled={busy}
            onPress={() =>
              void act(async () => {
                await updateTeams({ enabled: teamsOn, webhookUrl: webhook.trim() });
                setWebhook("");
                setFormKey((k) => k + 1);
              }, "Teams saved.")
            }
          />
          <SectionFooter>
            <Note>Leave the URL empty to keep the saved one.</Note>
          </SectionFooter>
        </Section>

        <Section title="Slack">
          <Switch label="Post to Slack" value={slackOn} onValueChange={setSlackOn} />
          <Field
            key={`slack-${formKey}`}
            placeholder={slackLast4 ? `Webhook URL (…${slackLast4})` : "https://hooks.slack.com/services/…"}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={setSlackWebhook}
          />
          <ActionRow
            label="Save Slack"
            disabled={busy}
            onPress={() =>
              void act(async () => {
                await updateSlack({ enabled: slackOn, webhookUrl: slackWebhook.trim() });
                setSlackWebhook("");
                setFormKey((k) => k + 1);
              }, "Slack saved.")
            }
          />
          <SectionFooter>
            <Note>Leave the URL empty to keep the saved one.</Note>
          </SectionFooter>
        </Section>

        <Section title="Low stock">
          <Switch label="Custom default" value={reorderCustom} onValueChange={setReorderCustom} />
          {reorderCustom ? (
            <Field
              key={`reorder-${formKey}`}
              label="Reorder at"
              defaultValue={reorderText}
              keyboardType="number-pad"
              onChangeText={setReorderText}
            />
          ) : null}
          <ActionRow
            label="Save reorder point"
            disabled={busy}
            onPress={() => {
              const parsed = Number.parseInt(reorderText, 10);
              const next = reorderCustom ? (Number.isFinite(parsed) && parsed >= 0 ? parsed : 3) : null;
              void act(() => setReorder({ reorderPoint: next }), "Reorder point saved.");
            }}
          />
          <SectionFooter>
            <Note>Used by stock items that don't set their own. The built-in default is 3.</Note>
          </SectionFooter>
        </Section>

        <Section>
          <ActionRow label="Check alerts now" disabled={busy} onPress={() => void act(() => evaluateNow({}), "Alerts checked.")} />
        </Section>
      </FormScreen>
    </>
  );
}
