import { KitCheckout } from "~/components/kits";
import { OptionSelect } from "~/components/option-select";
import { useMyAccess } from "~/components/access-gate";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  buildPrintableReturnReceiptHtml,
  LIFECYCLE_KIND_LABELS,
  SCHEDULED_CHECKOUT_STATUS_LABELS,
  readConvexError,
} from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { CalendarClock, Check, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { RemoteReturns } from "~/components/remote-returns";
import { PageSkeleton } from "~/components/loading";
import { DetailList, Page, PageHeader, Section, StatGrid, StatTile, formatWhen } from "~/components/page-kit";
import { ModuleOff, formatDay, shiftDay, todayDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { useFeature } from "~/lib/features";
import { printHtmlDocument } from "~/lib/print-html";
import { useDebounced } from "~/lib/use-debounced";

export const Route = createFileRoute("/_app/lifecycle_/$checklistId")({
  head: () => ({ meta: [{ title: "Checklist · Nidus" }] }),
  component: ChecklistPage,
});

function ChecklistPage() {
  const on = useFeature("lifecycle");
  if (on === undefined) return <PageSkeleton variant="detail" label="Loading checklist…" />;
  if (!on) return <ModuleOff feature="lifecycle" />;
  return <ChecklistDetail />;
}

function ChecklistDetail() {
  const { checklistId } = Route.useParams();
  const id = checklistId as Id<"lifecycleChecklists">;
  const access = useMyAccess();
  const data = useQuery(api.lifecycle.get, { checklistId: id });
  const setTaskDone = useMutation(api.lifecycle.setTaskDone);
  const addTask = useMutation(api.lifecycle.addTask);
  const freeSeats = useMutation(api.lifecycle.freeSeats);
  const close = useMutation(api.lifecycle.close);
  const issueReceipt = useMutation(api.lifecycle.issueReturnReceipt);
  const completeScheduledNow = useMutation(api.scheduledCheckouts.completeNow);
  const cancelScheduled = useMutation(api.scheduledCheckouts.cancel);
  const receiptsOn = useFeature("receipts");
  const kits = useQuery(api.kits.list, receiptsOn && data?.canManage && data.checklist.kind === "onboarding" ? {} : "skip");
  const [kitId, setKitId] = useState("");
  const [handoff, setHandoff] = useState<{ kitId: Id<"kits">; taskId: Id<"lifecycleTasks"> } | null>(null);
  const [schedulingAsset, setSchedulingAsset] = useState(false);
  const [newTask, setNewTask] = useState("");
  const [printing, setPrinting] = useState<string | null>(null);

  if (data === undefined) return <PageSkeleton variant="detail" label="Loading checklist…" />;
  const { checklist, tasks, progress, canManage } = data;
  const open = checklist.status === "open";
  const editable = canManage && open;
  const activeKits = new Map(kits?.kits.map(kit => [kit.id, kit]));
  const awaitingReturns = data.returns.some(item => item.shipment);

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="lifecycle" to="/lifecycle" className="hover:text-foreground hover:underline">
            Onboarding and offboarding
          </Link>,
          checklist.personName,
        ]}
        title={`${LIFECYCLE_KIND_LABELS[checklist.kind]}: ${checklist.personName}`}
        description={[checklist.personTitle, checklist.personDepartment, checklist.personEmail].filter(Boolean).join(" · ")}
        actions={
          editable ? (
            <>
              <ConfirmDialog
                trigger={
                  <Button type="button" variant="outline">
                    Cancel checklist
                  </Button>
                }
                title="Cancel this checklist?"
                description={`Cancel the ${LIFECYCLE_KIND_LABELS[checklist.kind].toLowerCase()} checklist for ${checklist.personName}? Remaining tasks will no longer be tracked.`}
                confirmLabel="Cancel checklist"
                cancelLabel="Keep open"
                destructive
                onConfirm={async () => {
                  try {
                    await close({ checklistId: id, outcome: "cancelled" });
                    toast.success("Checklist cancelled.");
                  } catch (caught: unknown) {
                    toast.error(readConvexError(caught, "Could not cancel the checklist."));
                    return false;
                  }
                }}
              />
              <Button
                type="button"
                disabled={!progress.complete}
                onClick={() =>
                  void close({ checklistId: id, outcome: "done" })
                    .then(() => toast.success("Checklist done."))
                    .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not close the checklist.")))
                }
              >
                <Check />
                Mark done
              </Button>
            </>
          ) : null
        }
      />
      <StatGrid>
        <StatTile label="Progress" value={`${progress.done} / ${progress.total}`} tone={progress.complete ? "good" : undefined} />
        <StatTile label="Status" value={checklist.status === "open" ? "Open" : checklist.status === "done" ? "Done" : "Cancelled"} />
        <StatTile label="Due" value={checklist.dueDay ? formatDay(checklist.dueDay) : "—"} />
        <StatTile label="Started" value={formatWhen(checklist.startedAt)} hint={checklist.trigger === "directory" ? "By directory sync" : undefined} />
      </StatGrid>
      {checklist.personStatus && checklist.personStatus !== "active" ? (
        <p className="text-sm text-muted-foreground">
          {checklist.personName} is {checklist.personStatus === "departed" ? "no longer in the directory" : "disabled in the directory"}.
        </p>
      ) : null}
      <Section title="Tasks">
        <ul className="flex flex-col divide-y rounded-lg border bg-card text-card-foreground">
          {tasks.map((task) => (
            <li key={task.id} className="flex flex-col gap-2 px-3 py-3">
              <div className="flex items-start gap-3">
                <Checkbox
                  id={`task-${task.id}`}
                  checked={task.done}
                  disabled={
                    !editable || !!task.kitReceiptId ||
                    (!!task.kitId && !!receiptsOn && (!kits || activeKits.has(task.kitId))) ||
                    (task.kind === "return_assets" && awaitingReturns)
                  }
                  onCheckedChange={(checked) =>
                    void setTaskDone({ taskId: task.id, done: checked === true }).catch((caught: unknown) =>
                      toast.error(readConvexError(caught, "Could not update the task.")),
                    )
                  }
                  aria-label={task.title}
                />
                <div className="min-w-0 flex-1">
                  <label htmlFor={`task-${task.id}`} className={task.done ? "text-muted-foreground line-through" : "font-medium"}>
                    {task.title}
                  </label>
                  {task.description ? <p className="text-sm text-muted-foreground">{task.description}</p> : null}
                  {task.kind !== "manual" ? <ToneBadge tone="muted" className="mt-1">Tracked automatically</ToneBadge> : null}
                </div>
              </div>
              {task.kitReceiptId && receiptsOn ? (
                <Link className="ml-7 text-sm underline" to="/receipts/$receiptId" params={{ receiptId: task.kitReceiptId }}>View receipt</Link>
              ) : task.kitId && !task.done && editable && kits ? (
                activeKits.get(task.kitId)?.canIssue ? (
                  <Button className="ml-7 self-start" size="sm" variant="outline"
                    onClick={() => setHandoff({ kitId: task.kitId!, taskId: task.id })}>
                    Check out kit
                  </Button>
                ) : <p className="ml-7 text-sm text-muted-foreground">This kit is unavailable or requires additional permissions.</p>
              ) : null}
              {task.kind === "return_assets" ? <RemoteReturns data={data} /> : null}
              {task.kind === "free_licenses" && task.heldSeats > 0 ? (
                <div className="ml-7 flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-muted-foreground">
                    Holds {task.heldSeats} license seat{task.heldSeats === 1 ? "" : "s"}.
                  </span>
                  {editable ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void freeSeats({ checklistId: id })
                          .then((result) => toast.success(`Freed ${result.freed} seat${result.freed === 1 ? "" : "s"}.`))
                          .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not free the seats.")))
                      }
                    >
                      Free all seats
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        {handoff ? <KitCheckout initial={handoff.kitId} taskId={handoff.taskId} target={{ personId: checklist.personId }} close={() => setHandoff(null)} /> : null}
        {editable && kits?.kits.length ? (
          <div className="flex gap-2">
            <OptionSelect ariaLabel="Equipment kit" value={kitId} onValueChange={setKitId}
              options={[{ value: "", label: "Choose kit" }, ...kits.kits.map(kit => ({ value: kit.id, label: kit.name }))]} />
            <Button variant="outline" disabled={!kitId} onClick={() => {
              void addTask({ checklistId: id, title: "", kitId: kitId as Id<"kits"> })
                .then(() => setKitId(""))
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not add the kit.")));
            }}><Plus />Add kit</Button>
          </div>
        ) : null}
        {editable ? (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const title = newTask.trim();
              if (!title) return;
              void addTask({ checklistId: id, title })
                .then(() => setNewTask(""))
                .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not add the task.")));
            }}
          >
            <Input value={newTask} onChange={(event) => setNewTask(event.target.value)} placeholder="Add a task" aria-label="New task" />
            <Button type="submit" variant="outline" disabled={!newTask.trim()}>
              <Plus />
              Add
            </Button>
          </form>
        ) : null}
      </Section>
      {checklist.kind === "onboarding" ? (
        <Section
          title="Upcoming handoffs"
          description="Assets held for this person until their start date. They assign automatically on that date."
          actions={
            editable && data.canAssign ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setSchedulingAsset(true)}>
                <CalendarClock />
                Schedule asset
              </Button>
            ) : null
          }
        >
          {data.scheduledCheckouts.length === 0 ? (
            <p className="text-sm text-muted-foreground">No assets scheduled yet.</p>
          ) : (
            <ul className="flex flex-col divide-y rounded-lg border bg-card text-sm text-card-foreground">
              {data.scheduledCheckouts.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to="/assets/$assetId"
                        params={{ assetId: item.assetId }}
                        className="font-medium hover:underline"
                      >
                        {item.assetName}
                      </Link>
                      <span className="font-mono text-xs text-muted-foreground">{item.assetTag}</span>
                      <ToneBadge
                        tone={
                          item.status === "scheduled"
                            ? "warn"
                            : item.status === "completed"
                              ? "good"
                              : item.status === "failed"
                                ? "bad"
                                : "muted"
                        }
                      >
                        {SCHEDULED_CHECKOUT_STATUS_LABELS[item.status]}
                      </ToneBadge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Starts {formatDay(item.startDay)}
                      {item.requestReceipt ? " · emails receipt" : ""}
                      {item.notes ? ` · ${item.notes}` : ""}
                      {item.failureReason ? ` · ${item.failureReason}` : ""}
                    </p>
                  </div>
                  {item.status === "scheduled" && data.canAssign ? (
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          void completeScheduledNow({ scheduledCheckoutId: item.id })
                            .then(() => toast.success(`${item.assetTag} assigned now.`))
                            .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not assign.")))
                        }
                      >
                        Hand over now
                      </Button>
                      <ConfirmDialog
                        trigger={
                          <Button type="button" size="sm" variant="ghost">
                            Cancel
                          </Button>
                        }
                        title="Cancel this scheduled handoff?"
                        description={`Release the hold on ${item.assetTag} for ${checklist.personName}?`}
                        confirmLabel="Cancel hold"
                        cancelLabel="Keep hold"
                        destructive
                        onConfirm={async () => {
                          try {
                            await cancelScheduled({ scheduledCheckoutId: item.id });
                            toast.success("Scheduled handoff cancelled.");
                          } catch (caught: unknown) {
                            toast.error(readConvexError(caught, "Could not cancel."));
                            return false;
                          }
                        }}
                      />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <Dialog open={schedulingAsset} onOpenChange={setSchedulingAsset}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Schedule an asset handoff</DialogTitle>
                <DialogDescription>
                  Hold an in-stock asset for {checklist.personName} until their start date.
                </DialogDescription>
              </DialogHeader>
              {schedulingAsset ? (
                <ScheduleChecklistAssetForm
                  checklistId={id}
                  personId={checklist.personId}
                  defaultDay={checklist.dueDay}
                  receiptsOn={Boolean(data.receiptsOn)}
                  onDone={() => setSchedulingAsset(false)}
                />
              ) : null}
            </DialogContent>
          </Dialog>
        </Section>
      ) : null}
      {checklist.kind === "offboarding" ? (
        <Section
          title="Return receipts"
          description="A receipt for everything they handed back, emailed to them and kept here to print."
          actions={
            editable && data.returnable > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  void issueReceipt({ checklistId: id, sendEmail: true })
                    .then((result) => toast.success(result.emailed ? `Receipt ${result.number} issued and emailed.` : `Receipt ${result.number} issued. No email address on file.`))
                    .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not issue the receipt.")))
                }
              >
                Issue return receipt
              </Button>
            ) : null
          }
        >
          {data.receipts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {data.returnable > 0 ? `${data.returnable} returned asset${data.returnable === 1 ? "" : "s"} can go on a receipt.` : "Nothing returned yet."}
            </p>
          ) : (
            <ul className="flex flex-col divide-y rounded-lg border bg-card text-sm text-card-foreground">
              {data.receipts.map((receipt) => (
                <li key={receipt.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span>
                    <span className="font-mono">{receipt.number}</span> · {receipt.items.length} item{receipt.items.length === 1 ? "" : "s"} ·{" "}
                    {formatWhen(receipt.issuedAt)}
                    <span className="ml-2 text-xs text-muted-foreground">
                      {receipt.email
                        ? receipt.emailStatus === "sent"
                          ? `Emailed to ${receipt.email}`
                          : receipt.emailStatus === "not_sent"
                            ? "Sending…"
                            : receipt.emailStatus === "not_configured"
                              ? "Email is not set up"
                              : "Email failed"
                        : "Not emailed"}
                    </span>
                  </span>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setPrinting(receipt.id)}>
                    View and print
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}
      <Dialog open={printing !== null} onOpenChange={(open) => !open && setPrinting(null)}>
        <DialogContent className="sm:max-w-xl">
          {(() => {
            const receipt = data.receipts.find((row) => row.id === printing);
            if (!receipt) return null;
            const heading = receipt.customHeading?.trim() || `Return receipt ${receipt.number}`;
            const body = receipt.customBody?.trim() || `IT confirms it received these items back from ${checklist.personName}.`;
            const footer = receipt.customFooter?.trim() || null;
            const companyName = access?.company?.brandName?.trim() || access?.company?.name || "Nidus";
            return (
              <div className="flex flex-col gap-4" id="return-receipt">
                <DialogHeader>
                  <DialogTitle>{heading}</DialogTitle>
                </DialogHeader>
                <p className="whitespace-pre-line text-sm">{body}</p>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-muted-foreground">
                      <th className="py-1 font-medium">Asset</th>
                      <th className="py-1 font-medium">Name</th>
                      <th className="py-1 font-medium">Returned</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receipt.items.map((item) => (
                      <tr key={item.assetId} className="border-t">
                        <td className="py-1 font-mono">{item.assetTag}</td>
                        <td className="py-1">{item.name}</td>
                        <td className="py-1">{formatDay(new Date(item.returnedAt).toISOString().slice(0, 10))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="text-xs text-muted-foreground">
                  Receipt {receipt.number} · Issued by {receipt.issuedByName} on {formatWhen(receipt.issuedAt)}.
                </p>
                {footer ? <p className="text-xs text-muted-foreground">{footer}</p> : null}
                <div className="flex justify-end print:hidden">
                  <Button
                    type="button"
                    onClick={() =>
                      printHtmlDocument(
                        buildPrintableReturnReceiptHtml({
                          companyName,
                          primaryColor: access?.company?.primaryColor ?? null,
                          logoUrl: access?.company?.logoUrl ?? null,
                          heading,
                          body,
                          footer,
                          number: receipt.number,
                          personName: checklist.personName,
                          issuedByName: receipt.issuedByName,
                          issuedAtText: formatWhen(receipt.issuedAt),
                          items: receipt.items.map((item) => {
                            const isoDay = new Date(item.returnedAt).toISOString().slice(0, 10);
                            return {
                              assetTag: item.assetTag,
                              name: item.name,
                              returnedDay: formatDay(isoDay) ?? isoDay,
                            };
                          }),
                        }),
                      )
                    }
                  >
                    Print
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>
      <Section title="Details">
        <DetailList
          items={[
            ["Owner", checklist.ownerName ?? "—"],
            ["Closed", checklist.closedAt ? formatWhen(checklist.closedAt) : "—"],
          ]}
        />
      </Section>
    </Page>
  );
}

function ScheduleChecklistAssetForm({
  checklistId,
  personId,
  defaultDay,
  receiptsOn,
  onDone,
}: {
  checklistId: Id<"lifecycleChecklists">;
  personId: Id<"directoryPeople">;
  defaultDay: string | null;
  receiptsOn: boolean;
  onDone: () => void;
}) {
  const create = useMutation(api.scheduledCheckouts.create);
  const tomorrow = shiftDay(todayDay(), 1);
  const initialDay = defaultDay && defaultDay >= tomorrow ? defaultDay : tomorrow;
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search.trim());
  const candidates = useQuery(api.assets.search, { query: debounced, status: "in_stock" });
  const available = (candidates?.assets ?? []).filter((asset) => !asset.scheduledCheckout && !asset.isArchived);
  const [assetId, setAssetId] = useState("");
  const [startDay, setStartDay] = useState(initialDay);
  const [requestReceipt, setRequestReceipt] = useState(false);
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!assetId || !startDay) return;
    setPending(true);
    try {
      const result = await create({
        assetId: assetId as Id<"assets">,
        assigneePersonId: personId,
        checklistId,
        startDay,
        ...(requestReceipt ? { requestReceipt: true } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      toast.success(`Scheduled for ${formatDay(result.startDay)}.`);
      onDone();
    } catch (caught: unknown) {
      toast.error(readConvexError(caught, "Could not schedule the asset."));
      setPending(false);
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
      <Field>
        <FieldLabel htmlFor="schedule-asset-search">Find an in-stock asset</FieldLabel>
        <Input
          id="schedule-asset-search"
          value={search}
          placeholder="Search tag, name, serial…"
          onChange={(event) => setSearch(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="schedule-asset-pick">Asset</FieldLabel>
        <OptionSelect
          id="schedule-asset-pick"
          value={assetId}
          onValueChange={setAssetId}
          options={[
            { value: "", label: candidates === undefined ? "Loading…" : available.length === 0 ? "No free in-stock assets" : "Choose an asset" },
            ...available.map((asset) => ({
              value: asset.id,
              label: `${asset.assetTag} · ${asset.name}`,
            })),
          ]}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="schedule-asset-day">Start date</FieldLabel>
        <Input
          id="schedule-asset-day"
          type="date"
          min={tomorrow}
          value={startDay}
          onChange={(event) => setStartDay(event.target.value)}
        />
        <FieldDescription>The asset is held until this date, then assigned automatically.</FieldDescription>
      </Field>
      {receiptsOn ? (
        <CheckField
          id="schedule-asset-receipt"
          checked={requestReceipt}
          onCheckedChange={setRequestReceipt}
          label="Email a staff receipt to sign on the start date"
        />
      ) : null}
      <Field>
        <FieldLabel htmlFor="schedule-asset-notes">Notes (optional)</FieldLabel>
        <Input
          id="schedule-asset-notes"
          value={notes}
          placeholder="For example: staged on shelf B"
          onChange={(event) => setNotes(event.target.value)}
        />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending || !assetId || !startDay}>
          Schedule checkout
        </Button>
      </div>
    </form>
  );
}
