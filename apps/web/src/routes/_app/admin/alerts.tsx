import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import {
  DEFAULT_REORDER_POINT,
  MAX_REORDER_POINT,
  NOTIFICATION_SEVERITIES,
  readConvexError,
  type AlertRuleKey,
  type NotificationSeverity,
} from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { Page, PageHeader } from "~/components/page-kit";
import { SettingsActions, SettingsRow, SettingsSection } from "~/components/settings-section";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";

export const Route = createFileRoute("/_app/admin/alerts")({
  head: () => ({ meta: [{ title: "Alerts · Nidus" }] }),
  component: AlertsPage,
});

function AlertsPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const settings = useQuery(api.alerts.listRules, allowed ? {} : "skip");
  const evaluate = useMutation(api.alerts.evaluateNow);
  const [evaluating, setEvaluating] = useState(false);

  if (access === undefined || (allowed && settings === undefined)) {
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading alert rules…" />
      </Page>
    );
  }
  if (!allowed || !settings) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Alert rules require the Admin role.</AlertDescription>
      </Alert>
    );
  }

  return (
    <Page narrow>
      <PageHeader
        title="Alerts"
        description={<>Rules fan out only to people in this company. Info mail waits for the 07:15 UTC digest during quiet hours (20:00–07:00 UTC). Urgent alerts, including acknowledgment reminders, still go out. A missing device is flagged and is not retired.</>}
      />
      <SettingsSection
        card
        title="Run a check"
        description={settings.sampleAllowed ? "Local preview records deliveries as a dry run and does not call email, Teams or Slack." : "Live delivery still needs the email, Teams or Slack credentials. In-app alerts are stored either way."}
      >
        <SettingsActions className="pt-0">
          <Button
            type="button"
            disabled={evaluating}
            onClick={() => {
              setEvaluating(true);
              void evaluate({})
                .then((result) => toast.success(`${result.created} new alerts.`))
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not run alerts.")))
                .finally(() => setEvaluating(false));
            }}
          >
            {evaluating ? "Running…" : "Run alert check"}
          </Button>
        </SettingsActions>
      </SettingsSection>
      <SettingsSection
        flush
        title="Alert rules"
        description="Turn rules on or off and choose their severity and delivery channels. Changes save right away."
      >
        {settings.rules.map((rule) => (
          <RuleRow key={`${rule.key}:${rule.updatedAt ?? "default"}`} rule={rule} />
        ))}
      </SettingsSection>
      <ReorderDefaultCard
        key={`reorder:${settings.defaultReorderPoint ?? "builtin"}`}
        defaultReorderPoint={settings.defaultReorderPoint}
      />
      <TeamsCard
        key={`teams:${settings.teams.updatedAt ?? "none"}:${settings.teams.last4 ?? "none"}`}
        teams={settings.teams}
      />
      <SlackCard
        key={`slack:${settings.slack.updatedAt ?? "none"}:${settings.slack.last4 ?? "none"}`}
        slack={settings.slack}
      />
    </Page>
  );
}

type RuleDraft = {
  enabled: boolean;
  severity: NotificationSeverity;
  email: boolean;
  teams: boolean;
  slack: boolean;
  push: boolean;
};

function RuleRow({
  rule,
}: {
  rule: {
    key: AlertRuleKey;
    label: string;
    description: string;
    enabled: boolean;
    severity: NotificationSeverity;
    email: boolean;
    teams: boolean;
    slack: boolean;
    push: boolean;
  };
}) {
  const update = useMutation(api.alerts.updateRule);
  const [draft, setDraft] = useState<RuleDraft>({
    enabled: rule.enabled,
    severity: rule.severity,
    email: rule.email,
    teams: rule.teams,
    slack: rule.slack,
    push: rule.push,
  });

  function apply(patch: Partial<RuleDraft>) {
    const previous = draft;
    const next = { ...draft, ...patch };
    setDraft(next);
    void update({ key: rule.key, ...next }).catch((error: unknown) => {
      setDraft(previous);
      toast.error(readConvexError(error, "Could not save the rule."));
    });
  }

  return (
    <SettingsRow
      htmlFor={`${rule.key}-enabled`}
      title={
        <span className="flex flex-wrap items-center gap-2">
          {rule.label}
          {draft.enabled ? (
            <ToneBadge tone={draft.severity === "urgent" ? "bad" : "info"}>
              {draft.severity === "urgent" ? "Urgent" : "Info"}
            </ToneBadge>
          ) : (
            <ToneBadge tone="muted">Off</ToneBadge>
          )}
        </span>
      }
      description={rule.description}
      control={
        <Switch
          id={`${rule.key}-enabled`}
          checked={draft.enabled}
          onCheckedChange={(enabled) => apply({ enabled })}
        />
      }
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-1 text-sm">
        <div className="flex items-center gap-2">
          <label htmlFor={`${rule.key}-severity`} className="text-xs text-muted-foreground">
            Severity
          </label>
          <OptionSelect
            id={`${rule.key}-severity`}
            value={draft.severity}
            onValueChange={(value) => apply({ severity: value as NotificationSeverity })}
            options={NOTIFICATION_SEVERITIES.map((item) => ({
              value: item,
              label: item === "urgent" ? "Urgent" : "Info",
            }))}
            className="h-8 w-28"
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label htmlFor={`${rule.key}-email`} className="flex items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              id={`${rule.key}-email`}
              checked={draft.email}
              onCheckedChange={(checked) => apply({ email: checked === true })}
            />
            <span className="text-foreground">Email</span>
          </label>
          <label htmlFor={`${rule.key}-teams`} className="flex items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              id={`${rule.key}-teams`}
              checked={draft.teams}
              onCheckedChange={(checked) => apply({ teams: checked === true })}
            />
            <span className="text-foreground">Teams</span>
          </label>
          <label htmlFor={`${rule.key}-slack`} className="flex items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              id={`${rule.key}-slack`}
              checked={draft.slack}
              onCheckedChange={(checked) => apply({ slack: checked === true })}
            />
            <span className="text-foreground">Slack</span>
          </label>
          <label htmlFor={`${rule.key}-push`} className="flex items-center gap-2 text-xs text-muted-foreground">
            <Checkbox
              id={`${rule.key}-push`}
              checked={draft.push}
              onCheckedChange={(checked) => apply({ push: checked === true })}
            />
            <span className="text-foreground">Mobile push</span>
          </label>
        </div>
      </div>
    </SettingsRow>
  );
}

function ReorderDefaultCard({ defaultReorderPoint }: { defaultReorderPoint: number | null }) {
  const save = useMutation(api.stock.setDefaultReorderPoint);
  const [value, setValue] = useState(defaultReorderPoint === null ? "" : String(defaultReorderPoint));
  const [pending, setPending] = useState(false);
  const trimmed = value.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : null;
  const invalid = trimmed !== "" && (parsed === null || parsed > MAX_REORDER_POINT);

  return (
    <SettingsSection
      card
      title="Default reorder point"
      description="Stock items without their own reorder point show as low, and join the low-stock alert, at or below this many units. Set a single item's value from its page in Inventory."
    >
      <form
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (invalid) return;
          setPending(true);
          void save({ reorderPoint: trimmed === "" ? null : parsed })
            .then((result) => toast.success(`Default reorder point is ${result.defaultReorderPoint}.`))
            .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the default.")))
            .finally(() => setPending(false));
        }}
      >
        <Field className="max-w-xs">
          <FieldLabel htmlFor="default-reorder-point">Low at or below</FieldLabel>
          <Input
            id="default-reorder-point"
            inputMode="numeric"
            value={value}
            placeholder={String(DEFAULT_REORDER_POINT)}
            aria-invalid={invalid || undefined}
            onChange={(event) => setValue(event.target.value)}
          />
          <FieldDescription>Leave blank for the built-in default of {DEFAULT_REORDER_POINT}.</FieldDescription>
        </Field>
        <SettingsActions>
          <Button type="submit" disabled={pending || invalid}>
            Save default
          </Button>
        </SettingsActions>
      </form>
    </SettingsSection>
  );
}

function TeamsCard({
  teams,
}: {
  teams: {
    enabled: boolean;
    source: "database" | "environment" | "unconfigured";
    configured: boolean;
    last4: string | null;
    updatedAt: number | null;
  };
}) {
  const update = useMutation(api.alerts.updateTeams);
  const [enabled, setEnabled] = useState(teams.enabled);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [pending, setPending] = useState(false);

  return (
    <SettingsSection
      card
      title="Teams webhook"
      description={<>Write-only https URL for this company. {teams.configured && teams.last4 ? `Saved URL ends in ${teams.last4}.` : "No URL is stored yet."}{" "} Source: {teams.source}. Leave the field blank to keep the saved URL. In Teams, add the Workflows template &ldquo;Post to a channel when a webhook request is received&rdquo; to the channel and paste its URL here.</>}
    >
      <div className="-mx-5 -mt-5 border-b">
        <SettingsRow
          htmlFor="teams-enabled"
          title="Send alerts to Microsoft Teams"
          control={<Switch id="teams-enabled" checked={enabled} onCheckedChange={setEnabled} />}
        />
      </div>
      <Field>
        <FieldLabel htmlFor="teams-webhook-url">Webhook URL</FieldLabel>
        <Input
          id="teams-webhook-url"
          type="password"
          autoComplete="off"
          value={webhookUrl}
          placeholder="https://"
          onChange={(event) => setWebhookUrl(event.target.value)}
        />
      </Field>
      <SettingsActions>
        <Button
          type="button"
          disabled={pending}
          onClick={() => {
            setPending(true);
            void update({ enabled, webhookUrl })
              .then(() => {
                setWebhookUrl("");
                toast.success("Teams webhook saved.");
              })
              .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the webhook.")))
              .finally(() => setPending(false));
          }}
        >
          Save webhook
        </Button>
      </SettingsActions>
    </SettingsSection>
  );
}

function SlackCard({
  slack,
}: {
  slack: {
    enabled: boolean;
    source: "database" | "environment" | "unconfigured";
    configured: boolean;
    last4: string | null;
    updatedAt: number | null;
  };
}) {
  const update = useMutation(api.alerts.updateSlack);
  const [enabled, setEnabled] = useState(slack.enabled);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [pending, setPending] = useState(false);

  return (
    <SettingsSection
      card
      title="Slack webhook"
      description={<>Write-only https URL for this company. {slack.configured && slack.last4 ? `Saved URL ends in ${slack.last4}.` : "No URL is stored yet."}{" "} Source: {slack.source}. Leave the field blank to keep the saved URL. In Slack, create an Incoming Webhook for the channel and paste its https://hooks.slack.com/… URL here.</>}
    >
      <div className="-mx-5 -mt-5 border-b">
        <SettingsRow
          htmlFor="slack-enabled"
          title="Send alerts to Slack"
          control={<Switch id="slack-enabled" checked={enabled} onCheckedChange={setEnabled} />}
        />
      </div>
      <Field>
        <FieldLabel htmlFor="slack-webhook-url">Webhook URL</FieldLabel>
        <Input
          id="slack-webhook-url"
          type="password"
          autoComplete="off"
          value={webhookUrl}
          placeholder="https://hooks.slack.com/services/…"
          onChange={(event) => setWebhookUrl(event.target.value)}
        />
      </Field>
      <SettingsActions>
        <Button
          type="button"
          disabled={pending}
          onClick={() => {
            setPending(true);
            void update({ enabled, webhookUrl })
              .then(() => {
                setWebhookUrl("");
                toast.success("Slack webhook saved.");
              })
              .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the webhook.")))
              .finally(() => setPending(false));
          }}
        >
          Save webhook
        </Button>
      </SettingsActions>
    </SettingsSection>
  );
}
