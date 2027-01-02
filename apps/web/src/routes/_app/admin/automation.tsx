import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  AUTOMATION_ACTION_KINDS,
  AUTOMATION_ACTION_LABELS,
  AUTOMATION_OPERATORS,
  AUTOMATION_OPERATOR_LABELS,
  AUTOMATION_TRIGGERS,
  AUTOMATION_TRIGGER_FIELDS,
  AUTOMATION_TRIGGER_LABELS,
  WEBHOOK_EVENTS,
  readConvexError,
  type AutomationAction,
  type AutomationActionKind,
  type AutomationCondition,
  type AutomationOperator,
  type AutomationTrigger,
} from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { FlaskConical, Play, Plus, Trash2, Workflow } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useMyAccess } from "~/components/access-gate";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { Page, TableFrame, TableMessage, formatWhen } from "~/components/page-kit";
import { SettingsSection } from "~/components/settings-section";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

export const Route = createFileRoute("/_app/admin/automation")({
  head: () => ({ meta: [{ title: "Automation · Nidus" }] }),
  component: AutomationPage,
});

function AutomationPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const data = useQuery(api.automation.list, allowed ? {} : "skip");
  const setEnabled = useMutation(api.automation.setEnabled);
  const dryRun = useMutation(api.automation.dryRun);
  const runRuleNow = useMutation(api.automation.runRuleNow);
  const removeRule = useMutation(api.automation.remove);

  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    ruleName: string;
    matchedCount: number;
    checkedCount: number;
    sampleLabels: string[];
    actionsPreview: string[];
    summary: string;
  } | null>(null);

  if (access === undefined || (allowed && data === undefined)) {
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading automation rules…" />
      </Page>
    );
  }
  if (!allowed || !data) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Automation rules require the Admin role.</AlertDescription>
      </Alert>
    );
  }

  return (
    <Page narrow>
      <p className="max-w-2xl text-sm text-muted-foreground">
        Build deterministic Trigger → Conditions → Actions rules to notify roles, open discrepancies, create project
        tasks, or send outbound webhooks. Always preview with Dry run before turning a rule live.
      </p>

      <SettingsSection
        title={`Automation rules (${data.rules.length})`}
        description="Rules evaluate strictly against your company's records with no arbitrary scripts."
        actions={
          <Button type="button" size="sm" onClick={() => setCreating(true)}>
            <Plus />
            New rule
          </Button>
        }
      >
        {data.rules.length === 0 ? (
          <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
            <div className="flex items-center gap-2 font-medium text-foreground">
              <Workflow className="size-4" />
              No automation rules yet
            </div>
            <p>Create a rule such as “When stock falls below reorder, notify Managers” or “When maintenance is due, create a project task.”</p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {data.rules.map((rule) => (
              <div key={rule.id} className="flex flex-col gap-3 rounded-lg border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      <span>{rule.name}</span>
                      <ToneBadge tone={rule.enabled ? "good" : "muted"}>
                        {rule.enabled ? "Active" : "Paused"}
                      </ToneBadge>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      When <span className="font-medium text-foreground">{rule.triggerLabel}</span> ·{" "}
                      {rule.conditions.length === 0
                        ? "all events"
                        : `${rule.conditions.length} condition${rule.conditions.length === 1 ? "" : "s"}`}{" "}
                      → {rule.actions.map((a) => AUTOMATION_ACTION_LABELS[a.kind]).join(", ")}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Ran {rule.runCount} time{rule.runCount === 1 ? "" : "s"}
                      {rule.lastRunAt ? ` · Last run ${formatWhen(rule.lastRunAt)}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Switch
                      aria-label={`Toggle ${rule.name}`}
                      checked={rule.enabled}
                      onCheckedChange={(checked) => {
                        void setEnabled({ ruleId: rule.id, enabled: checked })
                          .then(() => toast.success(checked ? "Rule enabled." : "Rule paused."))
                          .catch((e: unknown) => toast.error(readConvexError(e, "Could not update rule.")));
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyId === rule.id}
                      onClick={() => {
                        setBusyId(rule.id);
                        void dryRun({ ruleId: rule.id })
                          .then((res) => setPreview({ ruleName: rule.name, ...res }))
                          .catch((e: unknown) => toast.error(readConvexError(e, "Dry run failed.")))
                          .finally(() => setBusyId(null));
                      }}
                    >
                      <FlaskConical />
                      Dry run
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyId === rule.id}
                      onClick={() => {
                        setBusyId(rule.id);
                        void runRuleNow({ ruleId: rule.id })
                          .then((res) => toast.success(res.summary))
                          .catch((e: unknown) => toast.error(readConvexError(e, "Could not run rule.")))
                          .finally(() => setBusyId(null));
                      }}
                    >
                      <Play />
                      Run now
                    </Button>
                    <ConfirmDialog
                      trigger={
                        <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${rule.name}`}>
                          <Trash2 />
                        </Button>
                      }
                      title={`Delete "${rule.name}"?`}
                      description="This removes the rule and its run history."
                      confirmLabel="Delete"
                      destructive
                      onConfirm={async () => {
                        try {
                          await removeRule({ ruleId: rule.id });
                          toast.success("Automation rule deleted.");
                        } catch (e) {
                          toast.error(readConvexError(e, "Could not delete rule."));
                          return false;
                        }
                      }}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingsSection>

      <SettingsSection title="Recent runs" description="Dry runs and live executions across all automation rules.">
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rule</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>Result</TableHead>
                <TableHead className="hidden sm:table-cell">When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.runs.length === 0 ? (
                <TableMessage colSpan={4}>No automation runs yet.</TableMessage>
              ) : (
                data.runs.map((run) => (
                  <TableRow key={run.id}>
                    <TableCell>
                      <div className="font-medium">{run.ruleName}</div>
                      <div className="text-xs text-muted-foreground">{run.triggerLabel}</div>
                    </TableCell>
                    <TableCell>
                      <ToneBadge tone={run.mode === "live" ? "info" : "neutral"}>
                        {run.mode === "live" ? "Live" : "Dry run"}
                      </ToneBadge>
                    </TableCell>
                    <TableCell className="text-sm">{run.summary}</TableCell>
                    <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">
                      {formatWhen(run.createdAt)}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </SettingsSection>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>New automation rule</DialogTitle>
            <DialogDescription>Pick a trigger, optional conditions, and what Nidus should do when matched.</DialogDescription>
          </DialogHeader>
          {creating ? <RuleBuilderForm projects={data.projects} onDone={() => setCreating(false)} /> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={preview !== null} onOpenChange={(o) => (o ? null : setPreview(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Dry run: {preview?.ruleName}</DialogTitle>
            <DialogDescription>{preview?.summary}</DialogDescription>
          </DialogHeader>
          {preview ? (
            <div className="flex flex-col gap-3 text-sm">
              <div>
                <div className="font-medium">Actions that would run</div>
                <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                  {preview.actionsPreview.map((label, i) => (
                    <li key={i}>{label}</li>
                  ))}
                </ul>
              </div>
              {preview.sampleLabels.length > 0 ? (
                <div>
                  <div className="font-medium">Sample matched records</div>
                  <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                    {preview.sampleLabels.map((label, i) => (
                      <li key={i}>{label}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" onClick={() => setPreview(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function RuleBuilderForm({
  projects,
  onDone,
}: {
  projects: Array<{ id: Id<"projects">; name: string }>;
  onDone: () => void;
}) {
  const saveRule = useMutation(api.automation.save);
  const [name, setName] = useState("");
  const [trigger, setTrigger] = useState<AutomationTrigger>("stock.below_reorder");
  const [conditions, setConditions] = useState<AutomationCondition[]>([]);
  const [actionKind, setActionKind] = useState<AutomationActionKind>("notify_role");
  const [targetRole, setTargetRole] = useState<"admin" | "manager" | "tech">("manager");
  const [severity, setSeverity] = useState<"info" | "warn" | "urgent">("info");
  const [titleTemplate, setTitleTemplate] = useState("");
  const [messageTemplate, setMessageTemplate] = useState("");
  const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? "");
  const [webhookEvent, setWebhookEvent] = useState<string>("automation.triggered");
  const [busy, setBusy] = useState(false);

  const fields = AUTOMATION_TRIGGER_FIELDS[trigger];

  async function submit() {
    const action: AutomationAction = {
      kind: actionKind,
      ...(actionKind === "notify_role" ? { targetRole, severity } : {}),
      ...(titleTemplate.trim() ? { titleTemplate: titleTemplate.trim() } : {}),
      ...(messageTemplate.trim() ? { messageTemplate: messageTemplate.trim() } : {}),
      ...(actionKind === "create_project_task" && projectId ? { projectId } : {}),
      ...(actionKind === "fire_webhook" ? { webhookEvent } : {}),
    };
    setBusy(true);
    try {
      await saveRule({
        name: name.trim(),
        trigger,
        conditions: conditions.filter((c) => c.field && c.value.trim()),
        actions: [action],
        enabled: true,
      });
      toast.success("Automation rule created.");
      onDone();
    } catch (error) {
      toast.error(readConvexError(error, "Could not save rule."));
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field>
        <FieldLabel htmlFor="auto-name">Rule name</FieldLabel>
        <Input
          id="auto-name"
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Alert managers when chargers fall low"
        />
      </Field>

      <Field>
        <FieldLabel>Trigger</FieldLabel>
        <OptionSelect
          value={trigger}
          onValueChange={(v) => {
            setTrigger(v as AutomationTrigger);
            setConditions([]);
          }}
          options={AUTOMATION_TRIGGERS.map((t) => ({ value: t, label: AUTOMATION_TRIGGER_LABELS[t] }))}
        />
      </Field>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <FieldLabel>Conditions (optional, all must match)</FieldLabel>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              setConditions((prev) => [...prev, { field: fields[0]?.key ?? "status", op: "eq", value: "" }])
            }
          >
            <Plus />
            Add condition
          </Button>
        </div>
        {conditions.map((cond, idx) => (
          <div key={idx} className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
            <OptionSelect
              value={cond.field}
              onValueChange={(v) =>
                setConditions((prev) => prev.map((c, i) => (i === idx ? { ...c, field: v } : c)))
              }
              options={fields.map((f) => ({ value: f.key, label: f.label }))}
            />
            <OptionSelect
              value={cond.op}
              onValueChange={(v) =>
                setConditions((prev) =>
                  prev.map((c, i) => (i === idx ? { ...c, op: v as AutomationOperator } : c)),
                )
              }
              options={AUTOMATION_OPERATORS.map((o) => ({ value: o, label: AUTOMATION_OPERATOR_LABELS[o] }))}
            />
            <Input
              value={cond.value}
              placeholder="Value"
              onChange={(e) =>
                setConditions((prev) => prev.map((c, i) => (i === idx ? { ...c, value: e.target.value } : c)))
              }
            />
            <Button
              type="button"
              variant="ghost"
              aria-label="Remove condition"
              onClick={() => setConditions((prev) => prev.filter((_, i) => i !== idx))}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
      </div>

      <Field>
        <FieldLabel>Action</FieldLabel>
        <OptionSelect
          value={actionKind}
          onValueChange={(v) => setActionKind(v as AutomationActionKind)}
          options={AUTOMATION_ACTION_KINDS.map((k) => ({ value: k, label: AUTOMATION_ACTION_LABELS[k] }))}
        />
      </Field>

      {actionKind === "notify_role" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel>Notify role</FieldLabel>
            <OptionSelect
              value={targetRole}
              onValueChange={(v) => setTargetRole(v as "admin" | "manager" | "tech")}
              options={[
                { value: "admin", label: "Admins" },
                { value: "manager", label: "Managers" },
                { value: "tech", label: "Technicians" },
              ]}
            />
          </Field>
          <Field>
            <FieldLabel>Severity</FieldLabel>
            <OptionSelect
              value={severity}
              onValueChange={(v) => setSeverity(v as "info" | "warn" | "urgent")}
              options={[
                { value: "info", label: "Info" },
                { value: "warn", label: "Warning" },
                { value: "urgent", label: "Urgent" },
              ]}
            />
          </Field>
        </div>
      ) : null}

      {actionKind === "create_project_task" ? (
        <Field>
          <FieldLabel>Project</FieldLabel>
          {projects.length === 0 ? (
            <p className="text-xs text-muted-foreground">Create an active project first to assign automated tasks.</p>
          ) : (
            <OptionSelect
              value={projectId}
              onValueChange={setProjectId}
              options={projects.map((p) => ({ value: p.id, label: p.name }))}
            />
          )}
        </Field>
      ) : null}

      {actionKind === "fire_webhook" ? (
        <Field>
          <FieldLabel>Webhook event</FieldLabel>
          <OptionSelect
            value={webhookEvent}
            onValueChange={setWebhookEvent}
            options={WEBHOOK_EVENTS.map((ev) => ({ value: ev, label: ev }))}
          />
        </Field>
      ) : null}

      <Field>
        <FieldLabel htmlFor="auto-title">Title template (optional)</FieldLabel>
        <Input
          id="auto-title"
          maxLength={160}
          value={titleTemplate}
          onChange={(e) => setTitleTemplate(e.target.value)}
          placeholder={`e.g. Low stock: {{name}} ({{onHand}} left)`}
        />
        <FieldDescription>
          Available fields: {fields.map((f) => `{{${f.key}}}`).join(", ")}
        </FieldDescription>
      </Field>

      <Field>
        <FieldLabel htmlFor="auto-msg">Message template (optional)</FieldLabel>
        <Input
          id="auto-msg"
          maxLength={300}
          value={messageTemplate}
          onChange={(e) => setMessageTemplate(e.target.value)}
          placeholder="Optional note or task description"
        />
      </Field>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={busy || !name.trim() || (actionKind === "create_project_task" && !projectId)}
        >
          Save rule
        </Button>
      </DialogFooter>
    </form>
  );
}
