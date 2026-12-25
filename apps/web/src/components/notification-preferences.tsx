import { api } from "@itam/convex/api";
import { readConvexError } from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { toast } from "sonner";
import { BlockSkeleton } from "~/components/loading";
import { SettingsRow, SettingsSection } from "~/components/settings-section";
import { ToneBadge } from "~/components/status-badges";
import { Switch } from "~/components/ui/switch";

type Prefs = { digest: boolean; email: boolean; push: boolean; mutedRules: string[]; billingEmails: boolean };

/** Profile → Notifications: a person's own digest, channels, and muted alerts. */
export function NotificationPreferences() {
  const data = useQuery(api.notifications.myPreferences, {});
  if (data === undefined) {
    return <BlockSkeleton lines={6} label="Loading notification preferences…" className="bg-card" />;
  }
  const initial: Prefs = {
    digest: data.digest,
    email: data.email,
    push: data.push,
    mutedRules: data.rules.filter((rule) => rule.muted).map((rule) => rule.key),
    billingEmails: data.billingEmails,
  };
  return <PreferencesForm key={JSON.stringify(initial)} initial={initial} data={data} />;
}

function PreferencesForm({
  initial,
  data,
}: {
  initial: Prefs;
  data: FunctionReturnType<typeof api.notifications.myPreferences>;
}) {
  const update = useMutation(api.notifications.updateMyPreferences);
  const [prefs, setPrefs] = useState(initial);

  const save = (next: Prefs) => {
    const previous = prefs;
    setPrefs(next);
    update(next).catch((error: unknown) => {
      setPrefs(previous);
      toast.error(readConvexError(error, "Could not save your notification settings."));
    });
  };

  const toggleRule = (key: string, on: boolean) => {
    const muted = on ? prefs.mutedRules.filter((item) => item !== key) : [...prefs.mutedRules, key];
    save({ ...prefs, mutedRules: muted });
  };

  return (
    <div className="flex flex-col gap-8">
      <SettingsSection
        id="notifications"
        flush
        title="Daily digest"
        description={`One email each morning (after ${data.digestTimeUtc} UTC) that rolls up informational alerts held overnight. Turn it off and those alerts stay in your inbox only.`}
      >
        <SettingsRow
          htmlFor="pref-digest"
          title="Send me the daily digest"
          control={<Switch id="pref-digest" checked={prefs.digest} onCheckedChange={(digest) => save({ ...prefs, digest })} />}
        />
      </SettingsSection>

      <SettingsSection
        flush
        title="How alerts reach you"
        description="Applies to the company alerts below. Everything still shows in your inbox. Approvals, scheduled reports, and service notices are not affected."
      >
        <SettingsRow
          htmlFor="pref-email"
          title="Email"
          control={<Switch id="pref-email" checked={prefs.email} onCheckedChange={(email) => save({ ...prefs, email })} />}
        />
        <SettingsRow
          htmlFor="pref-push"
          title="Push to the Nidus app"
          control={<Switch id="pref-push" checked={prefs.push} onCheckedChange={(push) => save({ ...prefs, push })} />}
        />
      </SettingsSection>

      {data.billingOwner ? (
        <SettingsSection
          flush
          title="Billing reminders"
          description="As the workspace owner you get an email before a trial or a free add-on ends. Billing receipts from Stripe are separate."
        >
          <SettingsRow
            htmlFor="pref-billing"
            title="Email me before a trial or free add-on ends"
            control={
              <Switch
                id="pref-billing"
                checked={prefs.billingEmails}
                onCheckedChange={(billingEmails) => save({ ...prefs, billingEmails })}
              />
            }
          />
        </SettingsSection>
      ) : null}

      <SettingsSection
        flush
        title="Alerts you receive"
        description="Turn off an alert to stop getting it at all, in your inbox and everywhere else. Admins choose which alerts the company sends."
      >
        {data.rules.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground">Your role doesn't receive any company alerts.</p>
        ) : (
          data.rules.map((rule) => (
            <SettingsRow
              key={rule.key}
              htmlFor={`pref-rule-${rule.key}`}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  {rule.label}
                  {rule.severity === "urgent" ? <ToneBadge tone="bad">Urgent</ToneBadge> : null}
                  {rule.companyEnabled ? null : <ToneBadge tone="muted">Off for the company</ToneBadge>}
                </span>
              }
              description={rule.description}
              control={
                <Switch
                  id={`pref-rule-${rule.key}`}
                  checked={!prefs.mutedRules.includes(rule.key)}
                  disabled={!rule.companyEnabled}
                  onCheckedChange={(on) => toggleRule(rule.key, on)}
                />
              }
            />
          ))
        )}
      </SettingsSection>
    </div>
  );
}
