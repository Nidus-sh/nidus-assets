import { KitCheckout } from "~/components/kits";
import { OptionSelect } from "~/components/option-select";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { LIFECYCLE_KIND_LABELS, readConvexError } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Check, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { RemoteReturns } from "~/components/remote-returns";
import { PageSkeleton } from "~/components/loading";
import { DetailList, Page, PageHeader, Section, StatGrid, StatTile, formatWhen } from "~/components/page-kit";
import { ModuleOff, formatDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { useFeature } from "~/lib/features";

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
  const data = useQuery(api.lifecycle.get, { checklistId: id });
  const setTaskDone = useMutation(api.lifecycle.setTaskDone);
  const addTask = useMutation(api.lifecycle.addTask);
  const freeSeats = useMutation(api.lifecycle.freeSeats);
  const close = useMutation(api.lifecycle.close);
  const issueReceipt = useMutation(api.lifecycle.issueReturnReceipt);
  const receiptsOn = useFeature("receipts");
  const kits = useQuery(api.kits.list, receiptsOn && data?.canManage && data.checklist.kind === "onboarding" ? {} : "skip");
  const [kitId, setKitId] = useState("");
  const [handoff, setHandoff] = useState<{ kitId: Id<"kits">; taskId: Id<"lifecycleTasks"> } | null>(null);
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
            return (
              <div className="flex flex-col gap-4" id="return-receipt">
                <DialogHeader>
                  <DialogTitle>Return receipt {receipt.number}</DialogTitle>
                </DialogHeader>
                <p className="text-sm">IT confirms it received these items back from {checklist.personName}.</p>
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
                  Issued by {receipt.issuedByName} on {formatWhen(receipt.issuedAt)}.
                </p>
                <div className="flex justify-end print:hidden">
                  <Button type="button" onClick={() => window.print()}>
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
