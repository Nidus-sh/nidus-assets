import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  PROJECT_ASSET_ROLE_LABELS,
  PROJECT_ASSET_ROLES,
  PROJECT_COST_SOURCE_LABELS,
  PROJECT_STATUS_LABELS,
  PROJECT_STATUSES,
  formatMinor,
  formatMinutes,
  readConvexError,
  type ProjectAssetRole,
  type ProjectStatus,
} from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ArrowDown, ArrowUp, Archive, ArchiveRestore, Clock, Gauge, Link2, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { TimeTable, TripTable } from "~/components/entry-tables";
import { ItemSearchPicker, type ItemHit } from "~/components/item-search-picker";
import { BlockSkeleton, PageSkeleton, TableSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { DetailList, Page, PageHeader, Section, StatGrid, StatTile, TableFrame, TableMessage, formatDate, formatWhen } from "~/components/page-kit";
import { PersonPicker, type PickedPerson } from "~/components/person-picker";
import { ProjectForm, type ProjectDraft } from "~/components/project-form";
import { ProjectPlanDrafter } from "~/components/project-plan-drafter";
import { ModuleOff, ProjectStatusBadge, formatDay, formatDistance } from "~/components/projects-kit";
import { TimeEntryForm, newTimeDraft } from "~/components/time-entry-form";
import { TripForm, newTripDraft } from "~/components/trip-form";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useFeature } from "~/lib/features";
import { formatTicketRef } from "~/lib/ticketing";
import { useDebounced } from "~/lib/use-debounced";

export const Route = createFileRoute("/_app/projects_/$projectId")({
  head: () => ({ meta: [{ title: "Project · Nidus" }] }),
  component: ProjectPage,
});

function ProjectPage() {
  const { projectId } = Route.useParams() as { projectId: Id<"projects"> };
  const on = useFeature("projects");
  if (on === undefined) return <PageSkeleton variant="detail" label="Loading project…" />;
  if (!on) return <ModuleOff feature="projects" />;
  return <ProjectDetail key={projectId} />;
}

type Detail = NonNullable<ReturnType<typeof useDetail>>;
function useDetail(projectId: Id<"projects">) {
  return useQuery(api.projects.get, { projectId });
}

function ProjectDetail() {
  const { projectId } = Route.useParams() as { projectId: Id<"projects"> };
  const detail = useDetail(projectId);
  const setStatus = useMutation(api.projects.setStatus);
  const setArchived = useMutation(api.projects.setArchived);
  const [editing, setEditing] = useState(false);

  if (detail === undefined) return <PageSkeleton variant="detail" label="Loading project…" />;
  const { project, canEdit, features } = detail;
  const has = (feature: string) => (features as string[]).includes(feature);

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="projects" to="/projects" className="hover:text-foreground hover:underline">
            Projects
          </Link>,
          project.name,
        ]}
        title={project.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <ProjectStatusBadge status={project.status} />
            {project.code ? <span>{project.code}</span> : null}
            {project.isArchived ? <span>Archived</span> : null}
          </span>
        }
        actions={
          canEdit ? (
            <>
              <OptionSelect
                ariaLabel="Status"
                className="w-36"
                value={project.status}
                onValueChange={(value) =>
                  void setStatus({ projectId, status: value as ProjectStatus })
                    .then(() => toast.success(`Marked ${PROJECT_STATUS_LABELS[value as ProjectStatus].toLowerCase()}.`))
                    .catch((error: unknown) => toast.error(readConvexError(error, "Could not change the status.")))
                }
                options={PROJECT_STATUSES.map((value) => ({ value, label: PROJECT_STATUS_LABELS[value] }))}
              />
              <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                <Pencil />
                Edit
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="icon" aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() =>
                      void setArchived({ projectId, archived: !project.isArchived })
                        .then(() => toast.success(project.isArchived ? "Project restored." : "Project archived."))
                        .catch((error: unknown) => toast.error(readConvexError(error, "Could not change the project.")))
                    }
                  >
                    {project.isArchived ? <ArchiveRestore /> : <Archive />}
                    {project.isArchived ? "Restore" : "Archive"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : null
        }
      />

      <Overview detail={detail} />

      <Tabs defaultValue={has("projectTasks") ? "tasks" : "plan"} className="gap-4">
        <TabsList>
          {has("projectTasks") ? <TabsTrigger value="tasks">Tasks</TabsTrigger> : null}
          <TabsTrigger value="plan">Plan</TabsTrigger>
          <TabsTrigger value="linked">Linked records</TabsTrigger>
          {has("mileage") ? <TabsTrigger value="mileage">Mileage</TabsTrigger> : null}
          {has("timeLog") ? <TabsTrigger value="time">Time</TabsTrigger> : null}
          {has("projectCosts") ? <TabsTrigger value="costs">Costs</TabsTrigger> : null}
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
        {has("projectTasks") ? (
          <TabsContent value="tasks">
            <TasksPanel projectId={projectId} />
          </TabsContent>
        ) : null}
        <TabsContent value="plan">
          <ProjectPlanDrafter projectId={projectId} />
        </TabsContent>
        <TabsContent value="linked">
          <LinkedPanel projectId={projectId} />
        </TabsContent>
        {has("mileage") ? (
          <TabsContent value="mileage">
            <MileagePanel projectId={projectId} archived={project.isArchived} />
          </TabsContent>
        ) : null}
        {has("timeLog") ? (
          <TabsContent value="time">
            <TimePanel projectId={projectId} archived={project.isArchived} />
          </TabsContent>
        ) : null}
        {has("projectCosts") ? (
          <TabsContent value="costs">
            <CostsPanel projectId={projectId} />
          </TabsContent>
        ) : null}
        <TabsContent value="activity">
          <ActivityPanel activity={detail.activity} />
        </TabsContent>
      </Tabs>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit project</DialogTitle>
            <DialogDescription>{project.name}</DialogDescription>
          </DialogHeader>
          {editing ? <ProjectForm initial={draftOf(detail)} onDone={() => setEditing(false)} /> : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function draftOf(detail: Detail): ProjectDraft {
  const { project } = detail;
  return {
    projectId: project.id,
    name: project.name,
    code: project.code ?? "",
    description: project.description ?? "",
    status: project.status,
    owner: project.ownerUserId
      ? { key: project.ownerUserId, kind: "account", userId: project.ownerUserId, personId: null, displayName: project.ownerName ?? "Owner" }
      : null,
    members: detail.members.map((member) => ({
      key: member.userId ?? member.personId ?? member.name,
      kind: member.userId ? "account" : "directory",
      userId: member.userId,
      personId: member.personId,
      displayName: member.name,
    })),
    startDay: project.startDay ?? "",
    dueDay: project.dueDay ?? "",
    costCenter: project.costCenter ?? "",
    locationIds: detail.locations.map((row) => row.id),
    budgetMinor: project.budgetMinor,
    budgetCurrency: project.budgetCurrency,
    extraFields: project.extraFields,
  };
}

function Overview({ detail }: { detail: Detail }) {
  const { project } = detail;
  const showBudget = (detail.features as string[]).includes("projectCosts");
  return (
    <Section title="Overview">
      {project.description ? <p className="whitespace-pre-wrap text-sm">{project.description}</p> : null}
      <DetailList
        items={[
          ["Owner", project.ownerName],
          ["Dates", project.startDay || project.dueDay ? `${formatDay(project.startDay) ?? "…"} → ${formatDay(project.dueDay) ?? "…"}` : null],
          ["Cost center", project.costCenter],
          ...(showBudget
            ? ([["Budget", project.budgetMinor !== null && project.budgetCurrency ? formatMinor(project.budgetMinor, project.budgetCurrency) : null]] as Array<[string, string | null]>)
            : []),
          ["Members", detail.members.length > 0 ? detail.members.map((member) => member.name).join(", ") : null],
          [
            "Locations",
            detail.locations.length > 0 ? (
              <span className="flex flex-wrap gap-x-2">
                {detail.locations.map((location) => (
                  <Link key={location.id} to="/locations/$locationId" params={{ locationId: location.id }} className="text-primary hover:underline">
                    {location.name}
                  </Link>
                ))}
              </span>
            ) : null,
          ],
          ...project.extraFields.map((field) => [field.label, field.value] as [string, string]),
          ["Created", `${formatDate(project.createdAt)}${project.createdByName ? ` by ${project.createdByName}` : ""}`],
          ...(project.completedAt ? ([["Closed", formatDate(project.completedAt)]] as Array<[string, string | null]>) : []),
        ]}
      />
    </Section>
  );
}

/* ---------------------------------- tasks ---------------------------------- */

function TasksPanel({ projectId }: { projectId: Id<"projects"> }) {
  const tasks = useQuery(api.projects.tasks, { projectId });
  const add = useMutation(api.projects.addTask);
  const setDone = useMutation(api.projects.setTaskDone);
  const move = useMutation(api.projects.moveTask);
  const remove = useMutation(api.projects.removeTask);
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState<PickedPerson | null>(null);
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [removingTask, setRemovingTask] = useState<{ id: Id<"projectTasks">; title: string } | null>(null);
  const open = tasks?.tasks.filter((task) => !task.done).length ?? 0;

  return (
    <Section title="Tasks" description={tasks ? `${open} open of ${tasks.tasks.length}.` : undefined}>
      {tasks?.canEdit ? (
        <form
          className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_14rem_10rem_auto]"
          onSubmit={(event) => {
            event.preventDefault();
            setBusy(true);
            void add({
              projectId,
              title,
              ...(assignee?.userId ? { assigneeUserId: assignee.userId } : assignee?.personId ? { assigneePersonId: assignee.personId } : {}),
              ...(due ? { dueDay: due } : {}),
            })
              .then(() => {
                setTitle("");
                setAssignee(null);
                setDue("");
              })
              .catch((error: unknown) => toast.error(readConvexError(error, "Could not add the task.")))
              .finally(() => setBusy(false));
          }}
        >
          <Input aria-label="New task" placeholder="Add a task" required maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
          <PersonPicker value={assignee} clearable placeholder="Assignee" onChange={setAssignee} />
          <Input aria-label="Due date" type="date" value={due} onChange={(event) => setDue(event.target.value)} />
          <Button type="submit" disabled={busy}>
            <Plus />
            Add
          </Button>
        </form>
      ) : null}
      <TableFrame>
        <Table>
          <TableBody>
            {tasks === undefined ? (
              <TableSkeleton colSpan={4} rows={4} label="Loading tasks…" />
            ) : tasks.tasks.length === 0 ? (
              <TableMessage colSpan={4}>No tasks yet.</TableMessage>
            ) : (
              tasks.tasks.map((task, index) => {
                const canTick = tasks.canEdit || task.mine;
                return (
                  <TableRow key={task.id}>
                    <TableCell className="w-8">
                      <Checkbox
                        aria-label={task.done ? `Reopen ${task.title}` : `Tick off ${task.title}`}
                        checked={task.done}
                        disabled={!canTick}
                        onCheckedChange={(value) =>
                          void setDone({ taskId: task.id, done: value === true }).catch((error: unknown) =>
                            toast.error(readConvexError(error, "Could not update the task.")),
                          )
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <div className={task.done ? "text-muted-foreground line-through" : "font-medium"}>{task.title}</div>
                      {task.notes ? <div className="text-xs text-muted-foreground">{task.notes}</div> : null}
                    </TableCell>
                    <TableCell className="hidden text-sm sm:table-cell">{task.assigneeName ?? <span className="text-muted-foreground">Unassigned</span>}</TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">{formatDay(task.dueDay) ?? ""}</TableCell>
                    {tasks.canEdit ? (
                      <TableCell className="w-10">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${task.title}`}>
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem disabled={index === 0} onSelect={() => void move({ taskId: task.id, direction: "up" })}>
                              <ArrowUp />
                              Move up
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={index === tasks.tasks.length - 1} onSelect={() => void move({ taskId: task.id, direction: "down" })}>
                              <ArrowDown />
                              Move down
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={() => setRemovingTask({ id: task.id, title: task.title })}
                            >
                              <Trash2 />
                              Remove
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableFrame>
      <ConfirmDialog
        open={removingTask !== null}
        onOpenChange={(open) => {
          if (!open) setRemovingTask(null);
        }}
        destructive
        title="Remove task?"
        description={removingTask ? `Remove “${removingTask.title}” from this project?` : undefined}
        confirmLabel="Remove task"
        onConfirm={async () => {
          if (!removingTask) return;
          try {
            await remove({ taskId: removingTask.id });
            toast.success("Task removed.");
            setRemovingTask(null);
          } catch (error) {
            toast.error(readConvexError(error, "Could not remove the task."));
            return false;
          }
        }}
      />
    </Section>
  );
}

/* --------------------------------- linked ---------------------------------- */

type LinkKind = "asset" | "invoice" | "ticket";

function LinkedPanel({ projectId }: { projectId: Id<"projects"> }) {
  const links = useQuery(api.projects.links, { projectId });
  const unlink = useMutation(api.projects.unlink);
  const [linking, setLinking] = useState<LinkKind | null>(null);
  const [unlinking, setUnlinking] = useState<{ linkId: Id<"projectLinks">; label: string } | null>(null);
  if (links === undefined) return <BlockSkeleton lines={4} label="Loading linked records…" />;
  const requestUnlink = (linkId: Id<"projectLinks">, label: string) => setUnlinking({ linkId, label });
  const addButton = (kind: LinkKind, label: string) =>
    links.canEdit ? (
      <Button type="button" variant="outline" size="sm" onClick={() => setLinking(kind)}>
        <Link2 />
        {label}
      </Button>
    ) : null;

  return (
    <div className="flex flex-col gap-8">
      {links.can.assets ? (
        <Section title="Assets" description="Devices deployed, replaced or loaned on this project." actions={addButton("asset", "Link asset")}>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead className="hidden md:table-cell">Holder or location</TableHead>
                  <TableHead className="hidden sm:table-cell text-right">Cost</TableHead>
                  {links.canEdit ? <TableHead className="w-10" /> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {links.assets.length === 0 ? (
                  <TableMessage colSpan={5}>No assets linked.</TableMessage>
                ) : (
                  links.assets.map((row) => (
                    <TableRow key={row.linkId}>
                      <TableCell>
                        <Link to="/assets/$assetId" params={{ assetId: row.assetId }} className="font-medium text-primary hover:underline">
                          {row.assetTag}
                        </Link>
                        <div className="text-xs text-muted-foreground">{row.name}</div>
                      </TableCell>
                      <TableCell>{PROJECT_ASSET_ROLE_LABELS[row.role]}</TableCell>
                      <TableCell className="hidden md:table-cell">{row.holderName ?? row.locationName ?? "—"}</TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">
                        {row.costMinor !== null && row.currency ? formatMinor(row.costMinor, row.currency) : "—"}
                      </TableCell>
                      {links.canEdit ? <UnlinkCell label={row.assetTag} onRemove={() => requestUnlink(row.linkId, row.assetTag)} /> : null}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      {links.can.stock ? (
        <Section
          title="Stock issued"
          description="Issue stock to this project from the stock item's page; pick the project in the issue form."
        >
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead className="text-right">Quantity</TableHead>
                  <TableHead className="hidden md:table-cell">To</TableHead>
                  <TableHead className="hidden sm:table-cell text-right">Value</TableHead>
                  <TableHead className="hidden sm:table-cell">Date</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {links.stock.length === 0 ? (
                  <TableMessage colSpan={5}>No stock issued to this project.</TableMessage>
                ) : (
                  links.stock.map((row) => (
                    <TableRow key={row.movementId}>
                      <TableCell>
                        <Link to="/inventory/$itemId" params={{ itemId: row.stockItemId }} className="font-medium text-primary hover:underline">
                          {row.sku}
                        </Link>
                        <div className="text-xs text-muted-foreground">{row.name}</div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.quantity} {row.unit}
                      </TableCell>
                      <TableCell className="hidden md:table-cell">{row.recipientName ?? "—"}</TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">
                        {row.valueMinor !== null && row.currency ? formatMinor(row.valueMinor, row.currency) : "—"}
                      </TableCell>
                      <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">{formatDate(row.createdAt)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      {links.can.invoices ? (
        <Section title="Invoices" actions={addButton("invoice", "Link invoice")}>
          <TableFrame>
            <Table>
              <TableBody>
                {links.invoices.length === 0 ? (
                  <TableMessage colSpan={4}>No invoices linked.</TableMessage>
                ) : (
                  links.invoices.map((row) => (
                    <TableRow key={row.linkId}>
                      <TableCell>
                        <Link to="/invoices/$invoiceId" params={{ invoiceId: row.invoiceId }} className="font-medium text-primary hover:underline">
                          {row.invoiceNumber ?? row.fileName}
                        </Link>
                        <div className="text-xs text-muted-foreground">{[row.vendor, formatDate(row.invoiceDate)].filter(Boolean).join(" · ")}</div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.amountMinor !== null && row.currency ? formatMinor(row.amountMinor, row.currency) : "—"}
                      </TableCell>
                      {links.canEdit ? <UnlinkCell label={row.invoiceNumber ?? row.fileName} onRemove={() => requestUnlink(row.linkId, row.invoiceNumber ?? row.fileName)} /> : null}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      {links.can.tickets ? (
        <Section title="Support tickets" actions={addButton("ticket", "Link ticket")}>
          <TableFrame>
            <Table>
              <TableBody>
                {links.tickets.length === 0 ? (
                  <TableMessage colSpan={3}>No tickets linked.</TableMessage>
                ) : (
                  links.tickets.map((row) => {
                    const ticketRef = formatTicketRef(row.provider, row.externalTicketId);
                    return (
                      <TableRow key={row.linkId}>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline" className="font-normal">
                              {row.providerLabel}
                            </Badge>
                            {row.url ? (
                              <a href={row.url} target="_blank" rel="noreferrer" className="font-mono font-medium text-primary hover:underline">
                                {ticketRef}
                              </a>
                            ) : (
                              <span className="font-mono font-medium">{ticketRef}</span>
                            )}
                          </div>
                          <div className="text-xs text-muted-foreground">{row.subject}</div>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">{row.status}</TableCell>
                        {links.canEdit ? <UnlinkCell label={ticketRef} onRemove={() => requestUnlink(row.linkId, ticketRef)} /> : null}
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      <Dialog open={linking !== null} onOpenChange={(open) => (open ? null : setLinking(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{linking === "asset" ? "Link an asset" : linking === "invoice" ? "Link an invoice" : "Link a ticket"}</DialogTitle>
            <DialogDescription>Search, then pick one.</DialogDescription>
          </DialogHeader>
          {linking ? (
            <LinkPicker
              kind={linking}
              projectId={projectId}
              excludeAssetIds={links.assets.map((row) => row.assetId)}
              onDone={() => setLinking(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={unlinking !== null}
        onOpenChange={(open) => {
          if (!open) setUnlinking(null);
        }}
        destructive
        title="Unlink record?"
        description={unlinking ? `Unlink ${unlinking.label} from this project?` : undefined}
        confirmLabel="Unlink"
        onConfirm={async () => {
          if (!unlinking) return;
          try {
            await unlink({ linkId: unlinking.linkId });
            toast.success("Unlinked.");
            setUnlinking(null);
          } catch (error) {
            toast.error(readConvexError(error, "Could not unlink."));
            return false;
          }
        }}
      />
    </div>
  );
}

function UnlinkCell({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <TableCell className="w-10 text-right">
      <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Unlink ${label}`} onClick={onRemove}>
        <Trash2 />
      </Button>
    </TableCell>
  );
}

function LinkPicker({
  kind,
  projectId,
  excludeAssetIds,
  onDone,
}: {
  kind: LinkKind;
  projectId: Id<"projects">;
  excludeAssetIds: string[];
  onDone: () => void;
}) {
  const link = useMutation(api.projects.link);
  const [text, setText] = useState("");
  const term = useDebounced(text.trim(), 250);
  const [role, setRole] = useState<ProjectAssetRole>("deployed");
  const [pickedAsset, setPickedAsset] = useState<ItemHit | null>(null);
  const [busy, setBusy] = useState(false);
  const invoices = useQuery(api.invoices.search, kind === "invoice" ? { query: term } : "skip");
  const tickets = useQuery(api.projects.ticketOptions, kind === "ticket" ? { search: term } : "skip");

  if (kind === "asset") {
    return (
      <div className="flex flex-col gap-4">
        <Field>
          <FieldLabel htmlFor="link-asset-picker">Asset</FieldLabel>
          <ItemSearchPicker
            id="link-asset-picker"
            kind="asset"
            selected={pickedAsset}
            clearable
            excludeIds={excludeAssetIds}
            placeholder="Search by asset tag, serial, or name"
            onPick={setPickedAsset}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="link-role">Role on this project</FieldLabel>
          <OptionSelect
            id="link-role"
            value={role}
            onValueChange={(value) => setRole(value as ProjectAssetRole)}
            options={PROJECT_ASSET_ROLES.map((value) => ({ value, label: PROJECT_ASSET_ROLE_LABELS[value] }))}
          />
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDone}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!pickedAsset || busy}
            onClick={() => {
              if (!pickedAsset) return;
              setBusy(true);
              void link({ projectId, kind: "asset", targetId: pickedAsset.id, assetRole: role })
                .then(() => {
                  toast.success(`Linked ${pickedAsset.code}.`);
                  onDone();
                })
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not link.")))
                .finally(() => setBusy(false));
            }}
          >
            Link asset
          </Button>
        </DialogFooter>
      </div>
    );
  }

  const options: Array<{ id: string; title: string; detail: string }> =
    kind === "invoice"
      ? (invoices?.invoices ?? []).slice(0, 20).map((row) => ({ id: row.id, title: row.invoiceNumber ?? row.fileName, detail: row.vendor ?? row.fileName }))
      : (tickets?.tickets ?? []).map((row) => ({
          id: row.id,
          title: `${row.providerLabel} · ${formatTicketRef(row.provider, row.externalTicketId)}`,
          detail: row.subject,
        }));

  return (
    <div className="flex flex-col gap-3">
      <Input autoFocus placeholder={kind === "invoice" ? "Invoice number or vendor" : "Subject or ticket number"} value={text} onChange={(event) => setText(event.target.value)} />
      <div className="flex max-h-72 flex-col overflow-y-auto rounded-md border bg-card">
        {options.length === 0 ? (
          <p className="p-3 text-sm text-muted-foreground">No matches.</p>
        ) : (
          options.map((option) => (
            <button
              key={option.id}
              type="button"
              className="flex flex-col items-start border-b px-3 py-2 text-left last:border-b-0 hover:bg-accent/50"
              onClick={() =>
                void link({ projectId, kind, targetId: option.id })
                  .then(() => {
                    toast.success(`Linked ${option.title}.`);
                    onDone();
                  })
                  .catch((error: unknown) => toast.error(readConvexError(error, "Could not link.")))
              }
            >
              <span className="font-medium">{option.title}</span>
              <span className="text-xs text-muted-foreground">{option.detail}</span>
            </button>
          ))
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
      </DialogFooter>
    </div>
  );
}

/* --------------------------------- mileage --------------------------------- */

function MileagePanel({ projectId, archived }: { projectId: Id<"projects">; archived: boolean }) {
  const config = useQuery(api.mileage.config, {});
  const listed = useQuery(api.mileage.list, config ? { projectId, ...(config.canManage ? { who: "all" as const } : {}) } : "skip");
  const [logging, setLogging] = useState(false);
  return (
    <Section
      title="Mileage"
      description={
        config && !config.canManage ? "Your trips on this project. Approvers see everyone's." : "Trips logged against this project."
      }
      actions={
        !archived ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setLogging(true)}>
            <Gauge />
            Log trip
          </Button>
        ) : null
      }
    >
      {listed ? (
        <StatGrid>
          <StatTile label="Trips" value={listed.totals.trips} />
          <StatTile label="Distance" value={formatDistance(listed.totals.distance, listed.totals.unit)} />
          {listed.totals.money.map((row) => (
            <StatTile key={row.currency} label={`Reimbursement (${row.currency})`} value={formatMinor(row.reimbursementMinor + row.expenseMinor, row.currency)} hint={`${formatMinor(row.countedMinor, row.currency)} approved`} />
          ))}
        </StatGrid>
      ) : null}
      <TripTable trips={listed?.trips} showDriver={config?.canManage} showProject={false} empty="No trips on this project yet." />
      <Dialog open={logging} onOpenChange={setLogging}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Log a trip</DialogTitle>
          </DialogHeader>
          {logging ? <TripForm initial={newTripDraft(projectId)} onDone={() => setLogging(false)} /> : null}
        </DialogContent>
      </Dialog>
    </Section>
  );
}

/* ---------------------------------- time ----------------------------------- */

function TimePanel({ projectId, archived }: { projectId: Id<"projects">; archived: boolean }) {
  const config = useQuery(api.timeEntries.config, {});
  const listed = useQuery(api.timeEntries.list, config ? { projectId, ...(config.canManage ? { who: "all" as const } : {}) } : "skip");
  const [logging, setLogging] = useState(false);
  return (
    <Section
      title="Time"
      description={config && !config.canManage ? "Your time on this project." : "Time logged against this project."}
      actions={
        !archived ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setLogging(true)}>
            <Clock />
            Log time
          </Button>
        ) : null
      }
    >
      {listed ? (
        <StatGrid>
          <StatTile label="Hours" value={formatMinutes(listed.totals.minutes)} hint={`${formatMinutes(listed.totals.countedMinutes)} approved`} />
          <StatTile label="Billable" value={formatMinutes(listed.totals.billableMinutes)} />
          {listed.totals.cost.map((row) => (
            <StatTile key={row.currency} label="Labor cost" value={formatMinor(row.amountMinor, row.currency)} hint="Approved time" />
          ))}
        </StatGrid>
      ) : null}
      <TimeTable entries={listed?.entries} showPerson={config?.canManage} showProject={false} empty="No time on this project yet." />
      <Dialog open={logging} onOpenChange={setLogging}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Log time</DialogTitle>
          </DialogHeader>
          {logging ? <TimeEntryForm initial={newTimeDraft(projectId)} onDone={() => setLogging(false)} /> : null}
        </DialogContent>
      </Dialog>
    </Section>
  );
}

/* ---------------------------------- costs ---------------------------------- */

function CostsPanel({ projectId }: { projectId: Id<"projects"> }) {
  const costs = useQuery(api.projects.costs, { projectId });
  if (costs === undefined) return <BlockSkeleton lines={4} label="Loading costs…" />;
  const over = costs.remainingMinor !== null && costs.remainingMinor < 0;
  return (
    <Section title="Costs" description="Approved mileage and time only. Assets bought on a linked invoice count once, under the invoice. Replaced and loaned assets are not counted.">
      <StatGrid>
        {costs.budget ? <StatTile label="Budget" value={formatMinor(costs.budget.amountMinor, costs.budget.currency)} /> : null}
        {costs.totals.length === 0 ? <StatTile label="Spent" value="—" /> : null}
        {costs.totals.map((row) => (
          <StatTile key={row.currency} label={`Spent (${row.currency})`} value={formatMinor(row.amountMinor, row.currency)} />
        ))}
        {costs.budget && costs.remainingMinor !== null ? (
          <StatTile label="Remaining" value={formatMinor(costs.remainingMinor, costs.budget.currency)} tone={over ? "bad" : "good"} />
        ) : null}
      </StatGrid>
      {costs.otherCurrencies.length > 0 ? (
        <Alert>
          <AlertTitle>More than one currency</AlertTitle>
          <AlertDescription>
            Spend in {costs.otherCurrencies.join(", ")} is not converted and is not counted against the {costs.budget?.currency} budget.
          </AlertDescription>
        </Alert>
      ) : null}
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Source</TableHead>
              <TableHead className="text-right">Items</TableHead>
              <TableHead className="text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {costs.lines.length === 0 ? (
              <TableMessage colSpan={3}>Nothing counted yet.</TableMessage>
            ) : (
              costs.lines.map((line) => (
                <TableRow key={`${line.source}|${line.currency}`}>
                  <TableCell>{PROJECT_COST_SOURCE_LABELS[line.source]}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {line.count}
                    {line.missing > 0 ? <div className="text-xs text-muted-foreground">{line.missing} with no amount</div> : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{line.currency ? formatMinor(line.amountMinor, line.currency) : "Unknown"}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableFrame>
    </Section>
  );
}

/* -------------------------------- activity --------------------------------- */

const ACTION_LABELS: Record<string, string> = {
  "projects.created": "Created the project",
  "projects.updated": "Edited the project",
  "projects.status_changed": "Changed the status",
  "projects.archived": "Archived the project",
  "projects.restored": "Restored the project",
  "projects.linked": "Linked a record",
  "projects.unlinked": "Unlinked a record",
  "projects.task_added": "Added a task",
  "projects.task_done": "Ticked off a task",
  "projects.task_reopened": "Reopened a task",
  "projects.task_removed": "Removed a task",
  "projects.trip_logged": "Logged a trip",
};

function ActivityPanel({ activity }: { activity: Detail["activity"] }) {
  return (
    <TableFrame>
      <Table>
        <TableBody>
          {activity.length === 0 ? (
            <TableMessage colSpan={3}>No activity yet.</TableMessage>
          ) : (
            activity.map((event) => (
              <TableRow key={event.id}>
                <TableCell>{ACTION_LABELS[event.action] ?? event.action}</TableCell>
                <TableCell className="text-sm text-muted-foreground">{event.actorName ?? "—"}</TableCell>
                <TableCell className="text-right text-sm text-muted-foreground">{formatWhen(event.createdAt)}</TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </TableFrame>
  );
}

