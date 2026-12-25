import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { LIFECYCLE_KINDS, LIFECYCLE_KIND_LABELS, readConvexError, type LifecycleKind } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { Page, PageHeader, Section, TableFrame, TableMessage, Toolbar, clickableRow } from "~/components/page-kit";
import { PersonPicker, type PickedPerson } from "~/components/person-picker";
import { ModuleOff, formatDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/lifecycle")({
  head: () => ({ meta: [{ title: "Onboarding · Nidus" }] }),
  component: LifecyclePage,
});

function LifecyclePage() {
  const on = useFeature("lifecycle");
  if (on === undefined) return <PageSkeleton variant="list" label="Loading checklists…" />;
  if (!on) return <ModuleOff feature="lifecycle" />;
  return <Checklists />;
}

type Template = { kitId?: Id<"kits">; id: Id<"lifecycleTemplates">; kind: LifecycleKind; name: string; steps: Array<{ title: string; description?: string }>; autoStart: boolean };

function Checklists() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<"open" | "done" | "cancelled">("open");
  const listed = useQuery(api.lifecycle.list, { status });
  const templates = useQuery(api.lifecycle.listTemplates, {});
  const [starting, setStarting] = useState(false);
  const [editing, setEditing] = useState<Template | "new" | null>(null);
  const canManage = listed?.canManage ?? false;

  return (
    <Page>
      <PageHeader
        title="Onboarding and offboarding"
        description="Checklists for people joining and leaving. Directory sync starts them from an auto-start template; offboarding tracks the assets and license seats the person still holds."
        actions={
          canManage ? (
            <Button type="button" onClick={() => setStarting(true)}>
              <Plus />
              Start checklist
            </Button>
          ) : null
        }
      />
      <Toolbar>
        <ToggleGroup type="single" variant="outline" value={status} onValueChange={(value) => value && setStatus(value as typeof status)}>
          <ToggleGroupItem value="open">Open</ToggleGroupItem>
          <ToggleGroupItem value="done">Done</ToggleGroupItem>
          <ToggleGroupItem value="cancelled">Cancelled</ToggleGroupItem>
        </ToggleGroup>
      </Toolbar>
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Checklist</TableHead>
              <TableHead className="text-right">Progress</TableHead>
              <TableHead className="hidden md:table-cell">Due</TableHead>
              <TableHead className="w-8" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {listed === undefined ? (
              <TableSkeleton colSpan={5} label="Loading checklists…" />
            ) : listed.checklists.length === 0 ? (
              <TableMessage colSpan={5}>{status === "open" ? "No open checklists." : "Nothing here yet."}</TableMessage>
            ) : (
              listed.checklists.map((row) => (
                <TableRow key={row.id} {...clickableRow(() => void navigate({ to: "/lifecycle/$checklistId", params: { checklistId: row.id } }))}>
                  <TableCell>
                    <Link
                      to="/lifecycle/$checklistId"
                      params={{ checklistId: row.id }}
                      className="block font-medium hover:underline"
                    >
                      {row.personName}
                    </Link>
                    {row.personStatus && row.personStatus !== "active" ? (
                      <ToneBadge tone="muted">{row.personStatus === "departed" ? "Left the directory" : "Disabled"}</ToneBadge>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <ToneBadge tone={row.kind === "offboarding" ? "warn" : "info"}>{LIFECYCLE_KIND_LABELS[row.kind]}</ToneBadge>
                    {row.trigger === "directory" ? <span className="ml-2 text-xs text-muted-foreground">from directory sync</span> : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.progress.done} / {row.progress.total}
                  </TableCell>
                  <TableCell className="hidden md:table-cell text-sm">{row.dueDay ? formatDay(row.dueDay) : "—"}</TableCell>
                  <TableCell>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableFrame>

      <Section
        title="Templates"
        description="The steps each checklist starts with. Mark one template per kind to start automatically when directory sync sees someone join or leave."
        actions={
          canManage ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setEditing("new")}>
              <Plus />
              New template
            </Button>
          ) : null
        }
      >
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Template</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead className="text-right">Steps</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {templates === undefined ? (
                <TableSkeleton colSpan={4} label="Loading templates…" />
              ) : templates.templates.length === 0 ? (
                <TableMessage colSpan={4}>No templates yet. Offboarding checklists still get the asset and license tasks.</TableMessage>
              ) : (
                templates.templates.map((template) => (
                  <TableRow key={template.id}>
                    <TableCell>
                      {template.name}
                      {template.autoStart ? <ToneBadge tone="good" className="ml-2">Starts automatically</ToneBadge> : null}
                    </TableCell>
                    <TableCell>{LIFECYCLE_KIND_LABELS[template.kind]}</TableCell>
                    <TableCell className="text-right tabular-nums">{template.steps.length + (template.kitId ? 1 : 0)}</TableCell>
                    <TableCell className="text-right">
                      {canManage ? (
                        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(template)}>
                          <Pencil />
                          Edit
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>

      <Dialog open={starting} onOpenChange={setStarting}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Start a checklist</DialogTitle>
            <DialogDescription>For someone in your Microsoft directory.</DialogDescription>
          </DialogHeader>
          {starting ? (
            <StartChecklist
              templates={templates?.templates ?? []}
              onDone={(checklistId) => {
                setStarting(false);
                void navigate({ to: "/lifecycle/$checklistId", params: { checklistId } });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editing === "new" ? "New template" : "Edit template"}</DialogTitle>
          </DialogHeader>
          {editing ? <TemplateForm template={editing === "new" ? null : editing} onDone={() => setEditing(null)} /> : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function StartChecklist({ templates, onDone }: { templates: Template[]; onDone: (checklistId: Id<"lifecycleChecklists">) => void }) {
  const start = useMutation(api.lifecycle.start);
  const [kind, setKind] = useState<LifecycleKind>("onboarding");
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [dueDay, setDueDay] = useState("");
  const [pending, setPending] = useState(false);
  const options = templates.filter((template) => template.kind === kind);

  async function save() {
    if (!person?.personId) {
      toast.error("Choose someone from the directory. This person has a Nidus account but no directory record.");
      return;
    }
    setPending(true);
    try {
      const created = await start({
        personId: person.personId,
        kind,
        ...(templateId ? { templateId: templateId as Id<"lifecycleTemplates"> } : {}),
        ...(dueDay ? { dueDay } : {}),
      });
      onDone(created.checklistId);
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not start the checklist."));
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <ToggleGroup
        type="single"
        variant="outline"
        value={kind}
        onValueChange={(value) => {
          if (!value) return;
          setKind(value as LifecycleKind);
          setTemplateId("");
        }}
      >
        {LIFECYCLE_KINDS.map((value) => (
          <ToggleGroupItem key={value} value={value}>
            {LIFECYCLE_KIND_LABELS[value]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Field>
        <FieldLabel htmlFor="lifecycle-person">Person</FieldLabel>
        <PersonPicker id="lifecycle-person" directoryOnly clearable value={person} onChange={setPerson} />
      </Field>
      <Field>
        <FieldLabel htmlFor="lifecycle-template">Template</FieldLabel>
        <OptionSelect
          id="lifecycle-template"
          value={templateId}
          onValueChange={setTemplateId}
          options={[{ value: "", label: "No template" }, ...options.map((template) => ({ value: template.id, label: template.name }))]}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="lifecycle-due">Due</FieldLabel>
        <Input id="lifecycle-due" type="date" value={dueDay} onChange={(event) => setDueDay(event.target.value)} />
        <FieldDescription>For example their first or last day.</FieldDescription>
      </Field>
      <div className="flex justify-end">
        <Button type="button" disabled={!person || pending} onClick={() => void save()}>
          Start checklist
        </Button>
      </div>
    </div>
  );
}

function TemplateForm({ template, onDone }: { template: Template | null; onDone: () => void }) {
  const saveTemplate = useMutation(api.lifecycle.saveTemplate);
  const archive = useMutation(api.lifecycle.archiveTemplate);
  const [kind, setKind] = useState<LifecycleKind>(template?.kind ?? "onboarding");
  const [name, setName] = useState(template?.name ?? "");
  const receipts = useFeature("receipts");
  const kits = useQuery(api.kits.list, receipts && kind === "onboarding" ? {} : "skip");
  const [kitId, setKitId] = useState<string>(template?.kitId ?? "");
  const [steps, setSteps] = useState((template?.steps ?? []).map((step) => step.title).join("\n"));
  const [autoStart, setAutoStart] = useState(template?.autoStart ?? false);
  const [pending, setPending] = useState(false);

  async function save() {
    setPending(true);
    try {
      await saveTemplate({
        ...(template ? { templateId: template.id } : {}),
        kind,
        name,
        kitId: kind === "onboarding" && receipts && kitId ? kitId as Id<"kits"> : undefined,
        steps: steps
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .map((title) => ({ title })),
        autoStart,
      });
      toast.success("Template saved.");
      onDone();
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not save the template."));
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <ToggleGroup type="single" variant="outline" value={kind} onValueChange={(value) => value && setKind(value as LifecycleKind)}>
        {LIFECYCLE_KINDS.map((value) => (
          <ToggleGroupItem key={value} value={value}>
            {LIFECYCLE_KIND_LABELS[value]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Field>
        <FieldLabel htmlFor="template-name">Name</FieldLabel>
        <Input id="template-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Standard new starter" />
      </Field>
      <Field>
        <FieldLabel htmlFor="template-steps">Steps</FieldLabel>
        <Textarea id="template-steps" rows={8} value={steps} onChange={(event) => setSteps(event.target.value)} placeholder={"Order a laptop\nCreate the account\nAdd to groups"} />
        <FieldDescription>
          One step per line.{kind === "offboarding" ? " Collecting assets and freeing license seats are added for you." : ""}
        </FieldDescription>
      </Field>
      {kits ? (
        <Field>
          <FieldLabel htmlFor="template-kit">Equipment kit</FieldLabel>
          <OptionSelect id="template-kit" value={kitId} onValueChange={setKitId} options={[
            { value: "", label: "No kit" },
            ...(kitId && !kits.kits.some(kit => kit.id === kitId) ? [{ value: kitId, label: "Archived kit · choose a replacement" }] : []),
            ...kits.kits.map(kit => ({ value: kit.id, label: kit.name })),
          ]} />
          <FieldDescription>Each new checklist gets a checkout task. Manage kits in Inventory.</FieldDescription>
        </Field>
      ) : null}
      <CheckField id="template-auto" label="Start automatically from directory sync" checked={autoStart} onCheckedChange={setAutoStart} />
      <div className="flex justify-between gap-2">
        {template ? (
          <ConfirmDialog
            trigger={
              <Button type="button" variant="ghost" disabled={pending}>
                Remove template
              </Button>
            }
            title={`Remove “${template.name}”?`}
            description="Existing checklists stay intact, and this template will no longer be available for new checklists."
            confirmLabel="Remove template"
            destructive
            onConfirm={async () => {
              try {
                await archive({ templateId: template.id });
                toast.success("Template removed.");
                onDone();
              } catch (caught: unknown) {
                toast.error(readConvexError(caught, "Could not remove the template."));
                return false;
              }
            }}
          />
        ) : (
          <span />
        )}
        <Button type="button" disabled={pending || !name.trim()} onClick={() => void save()}>
          Save template
        </Button>
      </div>
    </div>
  );
}
