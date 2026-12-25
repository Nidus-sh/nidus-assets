import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { EQUIPMENT_REQUEST_URGENCY_LABELS, readConvexError } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Check, CheckCircle2, Wallet, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { TimeTable, TripTable } from "~/components/entry-tables";
import { PageSkeleton } from "~/components/loading";
import { Page, PageHeader, Section, TableFrame, TableMessage, formatDate } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/approvals")({
  head: () => ({ meta: [{ title: "Approvals · Nidus" }] }),
  component: ApprovalsPage,
});

function ApprovalsPage() {
  const timesheetsOn = useFeature("approvals");
  const access = useMyAccess();
  if (timesheetsOn === undefined || access === undefined) return <PageSkeleton variant="list" label="Loading approvals…" />;
  const canHardware = access?.permissions.includes("assets.assign") ?? false;
  const canTimesheets = Boolean(timesheetsOn && access?.permissions.includes("timesheets.approve"));
  if (!canHardware && !canTimesheets) {
    return (
      <Alert>
        <AlertTitle>Approvals are closed</AlertTitle>
        <AlertDescription>
          Approving hardware requests requires asset assignment access; approving trips and time needs the Approve mileage and time permission.
        </AlertDescription>
      </Alert>
    );
  }
  return <Queue />;
}

type EntryKind = "trips" | "time";

function Queue() {
  const [status, setStatus] = useState<"submitted" | "approved">("submitted");
  const queue = useQuery(api.approvals.queue, { status });
  const decideTrips = useMutation(api.mileage.decide);
  const decideTime = useMutation(api.timeEntries.decide);
  const decideRequest = useMutation(api.selfService.decideRequest);
  const [selected, setSelected] = useState<Record<EntryKind, Set<string>>>({ trips: new Set(), time: new Set() });
  const [rejecting, setRejecting] = useState<EntryKind | null>(null);
  const [decliningReq, setDecliningReq] = useState<{ id: Id<"equipmentRequests">; title: string } | null>(null);
  const [reason, setReason] = useState("");
  const [busyReq, setBusyReq] = useState<string | null>(null);

  const toggle = (kind: EntryKind) => (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current[kind]);
      if (on) next.add(id);
      else next.delete(id);
      return { ...current, [kind]: next };
    });

  async function act(kind: EntryKind, decision: "approve" | "reject" | "pay", why?: string) {
    const ids = [...selected[kind]];
    if (ids.length === 0) {
      toast.error("Tick the entries first.");
      return;
    }
    try {
      const result =
        kind === "trips"
          ? await decideTrips({ tripIds: ids as Id<"mileageTrips">[], decision, ...(why ? { reason: why } : {}) })
          : await decideTime({ entryIds: ids as Id<"timeEntries">[], decision, ...(why ? { reason: why } : {}) });
      toast.success(`${decision === "approve" ? "Approved" : decision === "reject" ? "Rejected" : "Marked paid"}: ${result.changed}.`);
      setSelected((current) => ({ ...current, [kind]: new Set() }));
    } catch (error) {
      toast.error(readConvexError(error, "Could not update the entries."));
    }
  }

  async function actRequest(
    requestId: Id<"equipmentRequests">,
    decision: "approve" | "reject" | "fulfill",
    note?: string,
  ) {
    setBusyReq(requestId);
    try {
      await decideRequest({ requestId, decision, ...(note ? { note } : {}) });
      toast.success(
        decision === "approve"
          ? "Hardware request approved"
          : decision === "reject"
            ? "Hardware request declined"
            : "Hardware request marked fulfilled",
      );
    } catch (error) {
      toast.error(readConvexError(error, "Could not update the request."));
    } finally {
      setBusyReq(null);
    }
  }

  const actions = (kind: EntryKind) =>
    status === "submitted" ? (
      <div className="flex gap-2">
        <Button type="button" size="sm" onClick={() => void act(kind, "approve")} disabled={selected[kind].size === 0}>
          <Check />
          Approve
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setRejecting(kind)} disabled={selected[kind].size === 0}>
          <X />
          Reject
        </Button>
      </div>
    ) : (
      <Button type="button" size="sm" variant="outline" onClick={() => void act(kind, "pay")} disabled={selected[kind].size === 0}>
        <Wallet />
        Mark paid
      </Button>
    );

  if (queue === undefined) return <PageSkeleton variant="list" label="Loading approvals…" />;

  const description =
    queue.canApproveHardware && queue.canApproveTimesheets
      ? "Review staff hardware requests, trips, and time entries. Requesters are notified in-app and by email."
      : queue.canApproveHardware
        ? "Review staff hardware requests from My equipment. Requesters are notified in-app and by email."
        : "Tick trips or time, then approve or reject them. Owners are told by in-app notice and email.";

  return (
    <Page>
      <PageHeader title="Approvals" description={description} />
      <Tabs value={status} onValueChange={(value) => setStatus(value as "submitted" | "approved")}>
        <TabsList>
          <TabsTrigger value="submitted">Waiting</TabsTrigger>
          <TabsTrigger value="approved">
            {queue.canApproveTimesheets && !queue.canApproveHardware ? "Approved, not paid" : "Approved"}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {queue.hardwareRequests ? (
        <Section title={`Hardware requests (${queue.hardwareRequests.length})`}>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Requester</TableHead>
                  <TableHead>Request</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {queue.hardwareRequests.length === 0 ? (
                  <TableMessage colSpan={5}>
                    {status === "submitted" ? "No hardware requests waiting." : "No approved hardware requests awaiting fulfillment."}
                  </TableMessage>
                ) : (
                  queue.hardwareRequests.map((req) => (
                    <TableRow key={req.id}>
                      <TableCell>
                        <div className="font-medium">{req.requesterName}</div>
                        {req.requesterEmail ? (
                          <div className="text-xs text-muted-foreground">{req.requesterEmail}</div>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{req.title}</span>
                          {req.urgency === "urgent" ? (
                            <ToneBadge tone="bad">{EQUIPMENT_REQUEST_URGENCY_LABELS.urgent}</ToneBadge>
                          ) : req.urgency === "soon" ? (
                            <ToneBadge tone="warn">{EQUIPMENT_REQUEST_URGENCY_LABELS.soon}</ToneBadge>
                          ) : null}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {req.categoryName ? <span>{req.categoryName}</span> : null}
                          {req.categoryName && req.assetId && req.assetTag ? " · " : null}
                          {req.assetId && req.assetTag ? (
                            <Link to="/assets/$assetId" params={{ assetId: req.assetId }} className="hover:underline">
                              Replacing <span className="font-mono">{req.assetTag}</span>
                            </Link>
                          ) : null}
                        </div>
                        {req.details ? <p className="mt-1 text-xs text-muted-foreground">{req.details}</p> : null}
                      </TableCell>
                      <TableCell className="text-sm">{req.kindLabel}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{formatDate(req.createdAt)}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-wrap justify-end gap-2">
                          {status === "submitted" ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                disabled={busyReq === req.id}
                                onClick={() => void actRequest(req.id, "approve")}
                              >
                                <Check />
                                Approve
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busyReq === req.id}
                                onClick={() => void actRequest(req.id, "fulfill")}
                              >
                                <CheckCircle2 />
                                Fulfill
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busyReq === req.id}
                                onClick={() => {
                                  setDecliningReq({ id: req.id, title: req.title });
                                  setReason("");
                                }}
                              >
                                <X />
                                Decline
                              </Button>
                            </>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busyReq === req.id}
                              onClick={() => void actRequest(req.id, "fulfill")}
                            >
                              <CheckCircle2 />
                              Mark fulfilled
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      {queue.trips ? (
        <Section title={`Trips (${queue.trips.length})`} actions={actions("trips")}>
          <TripTable
            trips={queue.trips}
            showDriver
            empty={status === "submitted" ? "No trips waiting." : "No approved trips waiting for payment."}
            selected={selected.trips}
            onToggle={toggle("trips")}
          />
        </Section>
      ) : null}
      {queue.entries ? (
        <Section title={`Time (${queue.entries.length})`} actions={actions("time")}>
          <TimeTable
            entries={queue.entries}
            showPerson
            empty={status === "submitted" ? "No time waiting." : "No approved time waiting for payment."}
            selected={selected.time}
            onToggle={toggle("time")}
          />
        </Section>
      ) : null}

      <Dialog open={rejecting !== null} onOpenChange={(open) => (open ? null : setRejecting(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject {rejecting === "trips" ? "trips" : "time"}</DialogTitle>
            <DialogDescription>The owner sees the reason and can fix and resubmit.</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (rejecting) void act(rejecting, "reject", reason);
              setRejecting(null);
              setReason("");
            }}
          >
            <Field>
              <FieldLabel htmlFor="approval-reason">Reason</FieldLabel>
              <Input id="approval-reason" required maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRejecting(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive">
                Reject
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={decliningReq !== null} onOpenChange={(open) => (open ? null : setDecliningReq(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Decline hardware request</DialogTitle>
            <DialogDescription>{decliningReq?.title ?? ""}</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (decliningReq) void actRequest(decliningReq.id, "reject", reason);
              setDecliningReq(null);
              setReason("");
            }}
          >
            <Field>
              <FieldLabel htmlFor="hardware-decline-reason">Reason</FieldLabel>
              <Input
                id="hardware-decline-reason"
                required
                maxLength={400}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Explain why this request was declined"
              />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDecliningReq(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive">
                Decline
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
