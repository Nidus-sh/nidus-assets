import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { readConvexError } from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Check, Wallet, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { TimeTable, TripTable } from "~/components/entry-tables";
import { PageSkeleton } from "~/components/loading";
import { Page, PageHeader, Section } from "~/components/page-kit";
import { ModuleOff } from "~/components/projects-kit";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/approvals")({
  head: () => ({ meta: [{ title: "Approvals · Nidus" }] }),
  component: ApprovalsPage,
});

function ApprovalsPage() {
  const on = useFeature("approvals");
  const access = useMyAccess();
  if (on === undefined || access === undefined) return <PageSkeleton variant="list" label="Loading approvals…" />;
  if (!on) return <ModuleOff feature="approvals" />;
  if (!access?.permissions.includes("timesheets.approve")) {
    return (
      <Alert>
        <AlertTitle>Approvals are closed</AlertTitle>
        <AlertDescription>Approving trips and time needs the Approve mileage and time permission.</AlertDescription>
      </Alert>
    );
  }
  return <Queue />;
}

type Kind = "trips" | "time";

function Queue() {
  const [status, setStatus] = useState<"submitted" | "approved">("submitted");
  const queue = useQuery(api.approvals.queue, { status });
  const decideTrips = useMutation(api.mileage.decide);
  const decideTime = useMutation(api.timeEntries.decide);
  const [selected, setSelected] = useState<Record<Kind, Set<string>>>({ trips: new Set(), time: new Set() });
  const [rejecting, setRejecting] = useState<Kind | null>(null);
  const [reason, setReason] = useState("");

  const toggle = (kind: Kind) => (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current[kind]);
      if (on) next.add(id);
      else next.delete(id);
      return { ...current, [kind]: next };
    });

  async function act(kind: Kind, decision: "approve" | "reject" | "pay", why?: string) {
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

  const actions = (kind: Kind) =>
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

  return (
    <Page>
      <PageHeader title="Approvals" description="Tick trips or time, then approve or reject them. Owners are told by in-app notice and email." />
      <Tabs value={status} onValueChange={(value) => setStatus(value as "submitted" | "approved")}>
        <TabsList>
          <TabsTrigger value="submitted">Waiting</TabsTrigger>
          <TabsTrigger value="approved">Approved, not paid</TabsTrigger>
        </TabsList>
      </Tabs>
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
            <div className="flex justify-end">
              <Button type="submit" variant="destructive">
                Reject
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
