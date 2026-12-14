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
import { SwitchField } from "~/components/switch-field";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { PageHeader } from "~/components/page-kit";
import { SettingsSection } from "~/components/settings-section";

export const Route = createFileRoute("/_app/admin/alerts")({
  component: AlertsPage,
});

function AlertsPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const settings = useQuery(api.alerts.listRules, allowed ? {} : "skip");
  const evaluate = useMutation(api.alerts.evaluateNow);

  if (access === undefined || (allowed && settings === undefined)) {
    return <PageSkeleton variant="settings" label="Loading alert rules…" />;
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
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Alerts"
        description={<>Rules fan out only to people in this company. Info mail waits for the 07:15 UTC digest during quiet hours (20:00–07:00 UTC). Urgent alerts, including acknowledgment reminders, still go out. A missing device is flagged and is not retired.</>}
      />
      <SettingsSection
        title="Run a check"
        description={settings.sampleAllowed ? "Local preview records deliveries as a dry run and does not call email or Teams." : "Live delivery still needs the email or Teams credentials. In-app alerts are stored either way."}
      >
        <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
          <Button
            type="button"
            onClick={() => {
              void evaluate({})
                .then((result) => toast.success(`${result.created} new alerts.`))
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not run alerts.")));
            }}
          >
            Run alert check
          </Button>
        </div>
      </SettingsSection>
      {settings.rules.map((rule) => (
        <RuleCard key={`${rule.key}:${rule.updatedAt ?? "default"}`} rule={rule} />
      ))}
      <ReorderDefaultCard
        key={`reorder:${settings.defaultReorderPoint ?? "builtin"}`}
        defaultReorderPoint={settings.defaultReorderPoint}
      />
      <TeamsCard
        key={`${settings.teams.updatedAt ?? "none"}:${settings.teams.last4 ?? "none"}`}
        teams={settings.teams}
      />
    </div>
  );
}

function RuleCard({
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
    push: boolean;
  };
}) {
  const update = useMutation(api.alerts.updateRule);
  const [enabled, setEnabled] = useState(rule.enabled);
  const [severity, setSeverity] = useState(rule.severity);
  const [email, setEmail] = useState(rule.email);
  const [teams, setTeams] = useState(rule.teams);
  const [push, setPush] = useState(rule.push);
  const [pending, setPending] = useState(false);

  return (
    <SettingsSection title={rule.label} description={rule.description}>
      <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
        <SwitchField id={`${rule.key}-enabled`} label="Enabled" checked={enabled} onCheckedChange={setEnabled} />
        <Field className="max-w-xs">
          <FieldLabel htmlFor={`${rule.key}-severity`}>Severity</FieldLabel>
          <OptionSelect
            id={`${rule.key}-severity`}
            value={severity}
            onValueChange={(value) => setSeverity(value as NotificationSeverity)}
            options={NOTIFICATION_SEVERITIES.map((item) => ({ value: item, label: item }))}
          />
        </Field>
        <div className="flex flex-wrap gap-4">
          <SwitchField id={`${rule.key}-email`} label="Email" checked={email} onCheckedChange={setEmail} />
          <SwitchField id={`${rule.key}-teams`} label="Teams" checked={teams} onCheckedChange={setTeams} />
          <SwitchField id={`${rule.key}-push`} label="Mobile push" checked={push} onCheckedChange={setPush} />
        </div>
        <Button
          type="button"
          disabled={pending}
          onClick={() => {
            setPending(true);
            void update({ key: rule.key, enabled, severity, email, teams, push })
              .then(() => toast.success("Alert rule saved."))
              .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the rule.")))
              .finally(() => setPending(false));
          }}
        >
          Save rule
        </Button>
      </div>
    </SettingsSection>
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
      title="Default reorder point"
      description="Stock items without their own reorder point show as low, and join the low-stock alert, at or below this many units. Set a single item&apos;s value from its page in Inventory."
    >
      <form
        className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5"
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
        <Button type="submit" disabled={pending || invalid}>
          Save default
        </Button>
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
      title="Teams webhook"
      description={<>Write-only https URL for this company. {teams.configured && teams.last4 ? `Saved URL ends in ${teams.last4}.` : "No URL is stored yet."}{" "} Source: {teams.source}. Leave the field blank to keep the saved URL. In Teams, add the Workflows template &ldquo;Post to a channel when a webhook request is received&rdquo; to the channel and paste its URL here.</>}
    >
      <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5">
        <SwitchField id="teams-enabled" label="Enabled" checked={enabled} onCheckedChange={setEnabled} />
        <Input
          type="password"
          autoComplete="off"
          value={webhookUrl}
          placeholder="https://"
          onChange={(event) => setWebhookUrl(event.target.value)}
        />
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
      </div>
    </SettingsSection>
  );
}
