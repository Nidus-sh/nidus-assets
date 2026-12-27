import { api } from "@itam/convex/api";
import { Switch } from "@expo/ui";
import { useConvex } from "convex/react";
import { Stack } from "expo-router";
import { useState } from "react";
import { ActionRow, FormScreen, Loading, Message, Note, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useAction, useLive, useMutation, useRun } from "~/lib/data";
import { registerPushDevice } from "~/lib/push";
import { useSession } from "~/lib/session";

/** How alerts reach this person, and which company alerts they get. */
export default function NotificationSettingsScreen() {
  const convex = useConvex();
  const { isDemo, pushToken } = useSession();
  const prefs = useLive(api.notifications.myPreferences, {});
  const update = useMutation(api.notifications.updateMyPreferences);
  const sendTest = useAction(api.pushNode.sendTest);
  const [testing, setTesting] = useState(false);
  const [testNote, setTestNote] = useState<string | null>(null);
  const { run } = useRun();
  if (prefs.status === "loading") return <Loading />;
  if (prefs.status === "error") return <Message icon="warning" title="Couldn't load" message={prefs.error} />;
  const data = prefs.data;
  const muted = data.rules.filter((rule) => rule.muted).map((rule) => rule.key);
  const save = (patch: Partial<{ digest: boolean; email: boolean; push: boolean; mutedRules: string[]; billingEmails: boolean }>) =>
    void run(() =>
      update({
        digest: data.digest,
        email: data.email,
        push: data.push,
        mutedRules: muted,
        billingEmails: data.billingEmails,
        ...patch,
      }),
    );

  return (
    <>
      <Stack.Screen options={{ title: "Notifications" }} />
      <FormScreen>
        <Section>
          <Switch label="Daily digest" value={data.digest} onValueChange={(digest) => save({ digest })} />
          <SectionFooter>
            <Note>{`One email each morning, after ${data.digestTimeUtc} UTC, that rolls up informational alerts held overnight. Turn it off and those alerts stay in your inbox only.`}</Note>
          </SectionFooter>
        </Section>
        <Section title="How alerts reach you">
          <Switch label="Email" value={data.email} onValueChange={(email) => save({ email })} />
          <Switch label="Push to this app" value={data.push} onValueChange={(push) => save({ push })} />
          <SectionFooter>
            <Note>For the company alerts below. They still show in your inbox. Approvals, scheduled reports, and service notices aren't affected.</Note>
          </SectionFooter>
        </Section>
        <Section title="Alerts you receive">
          {data.rules.length === 0 ? <Note>Your role doesn't receive any company alerts.</Note> : null}
          {data.rules.map((rule) => (
            <Switch
              key={rule.key}
              label={rule.companyEnabled ? rule.label : `${rule.label} (off for the company)`}
              value={!rule.muted}
              disabled={!rule.companyEnabled}
              onValueChange={(on) => save({ mutedRules: on ? muted.filter((key) => key !== rule.key) : [...muted, rule.key] })}
            />
          ))}
          <SectionFooter>
            <Note>Turn off an alert to stop getting it at all, in your inbox too. Admins choose which alerts the company sends.</Note>
          </SectionFooter>
        </Section>
        {data.billingOwner ? (
          <Section title="Billing">
            <Switch label="Trial and plan reminders" value={data.billingEmails} onValueChange={(billingEmails) => save({ billingEmails })} />
          </Section>
        ) : null}
        <Section>
          <ActionRow
            icon="bell"
            label={testing ? "Sending test notification…" : "Send test notification"}
            disabled={testing}
            onPress={() =>
              void (async () => {
                setTesting(true);
                setTestNote(null);
                try {
                  if (!isDemo && !pushToken.current) {
                    await registerPushDevice(convex, pushToken);
                  }
                  const res = await sendTest({});
                  setTestNote(
                    res.status === "sent"
                      ? `Sent (${res.detail}).`
                      : res.status === "skipped"
                        ? "No push device registered on this account yet."
                        : res.status === "not_configured"
                          ? "Push notifications are not configured on this server."
                          : `Could not send (${res.detail}).`,
                  );
                } catch (caught) {
                  setTestNote(errorMessage(caught));
                } finally {
                  setTesting(false);
                }
              })()
            }
          />
          {testNote ? (
            <SectionFooter>
              <Note>{testNote}</Note>
            </SectionFooter>
          ) : null}
        </Section>
      </FormScreen>
    </>
  );
}
