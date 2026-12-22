import { api } from "@itam/convex/api";
import { readConvexError } from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { toast } from "sonner";
import { formatWhen } from "./page-kit";
import { formatDay } from "./projects-kit";
import { ToneBadge } from "./status-badges";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

type Data = FunctionReturnType<typeof api.lifecycle.get>;
type Item = Data["returns"][number];
const labels = { requested: "Requested", shipped: "Shipped", received: "Received", inspected: "Inspected", cancelled: "Cancelled" };
const delivery = { pending: "Sending email…", sent: "Email sent", skipped: "Email not sent", failed: "Email failed" };
const actions = { request: "Request return", shipped: "Mark shipped", received: "Receive and check in", inspected: "Mark inspected" };
type Step = keyof typeof actions;

export function RemoteReturns({ data }: { data: Data }) {
  if (!data.returns.length) return null;
  return (
    <div className="ml-7 text-sm">
      <ul className="divide-y">
        {data.returns.map((item) => (
          <ReturnRow key={`${item.assignmentId}-${item.shipment?.details?.revision ?? 0}`} item={item} data={data} />
        ))}
      </ul>
      {data.checklist.status === "open" ? (
        <p className="mt-1 text-xs text-muted-foreground">
          This task completes when the last asset is checked in. You can also check in assets from their asset pages.
        </p>
      ) : null}
    </div>
  );
}

function ReturnRow({ item, data }: { item: Item; data: Data }) {
  const { checklist } = data;
  const shipment = item.shipment;
  const details = shipment?.details;
  const status = shipment?.status;
  const pending = status === "requested" || status === "shipped";
  const overdue = pending && shipment && shipment.dueDay < new Date().toISOString().slice(0, 10);
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useMutation(api.remoteReturns.request);
  const advance = useMutation(api.remoteReturns.advance);
  const title = step === "request" && shipment ? "Edit request" : step && actions[step];
  const canEdit = item.canRequest && checklist.status === "open";

  async function submit(form: FormData) {
    if (!step || busy) return;
    const value = (name: string) => String(form.get(name) ?? "").trim();
    const keys = { checklistId: checklist.id, assignmentId: item.assignmentId };
    setBusy(true);
    try {
      if (step === "request") {
        await request({
          ...keys,
          revision: details?.revision,
          address: value("address"),
          dueDay: value("dueDay"),
          email: value("email"),
          labelUrl: value("labelUrl"),
          tracking: value("tracking"),
        });
        toast.success(value("email") ? "Request saved. Email queued." : "Request saved without email.");
      } else {
        await advance({ ...keys, status: step, tracking: value("tracking") });
        toast.success(`${item.assetTag} · ${labels[step]}`);
      }
      setStep(null);
    } catch (error) {
      toast.error(readConvexError(error, "Could not update the return."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/assets/$assetId" params={{ assetId: item.assetId }} className="font-mono text-primary hover:underline">
            {item.assetTag}
          </Link>
          <span>{item.name}</span>
          {status ? <ToneBadge tone={pending ? "info" : status === "cancelled" ? "muted" : "good"}>{labels[status]}</ToneBadge> : null}
          {overdue ? <ToneBadge tone="bad">Overdue</ToneBadge> : null}
        </div>
        {shipment ? (
          <div className="space-y-1 text-xs text-muted-foreground">
            <p>
              Requested {formatWhen(shipment.requestedAt)}
              {pending ? ` · Due ${formatDay(shipment.dueDay)}` : null}
              {shipment.shippedAt ? ` · Shipped ${formatWhen(shipment.shippedAt)}` : null}
              {shipment.receivedAt ? ` · Received ${formatWhen(shipment.receivedAt)}` : null}
              {shipment.inspectedAt ? ` · Inspected ${formatWhen(shipment.inspectedAt)}` : null}
            </p>
            {details ? (
              <>
                <p className="break-words">Ship to {details.address.split("\n").join(", ")}</p>
                {details.tracking ? <p className="break-all">Tracking {details.tracking}</p> : null}
                {details.labelUrl ? (
                  <a href={details.labelUrl} target="_blank" rel="noreferrer" className="inline-block text-primary underline">
                    Open return label
                  </a>
                ) : null}
                {details.emailStatus ? (
                  <p className="break-all">
                    {delivery[details.emailStatus]} · {details.email}
                  </p>
                ) : null}
                {shipment.remindedAt ? <p>Last reminder {formatWhen(shipment.remindedAt)}</p> : null}
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          {!shipment || status === "requested" ? (
            <Button size="sm" variant="outline" onClick={() => setStep("request")}>
              {shipment ? "Edit request" : "Request return"}
            </Button>
          ) : null}
          {status === "requested" ? (
            <Button size="sm" variant="outline" onClick={() => setStep("shipped")}>
              Mark shipped
            </Button>
          ) : null}
          {pending && data.canReceive ? (
            <Button size="sm" onClick={() => setStep("received")}>
              Receive
            </Button>
          ) : null}
          {status === "received" ? (
            <Button size="sm" variant="outline" onClick={() => setStep("inspected")}>
              Mark inspected
            </Button>
          ) : null}
        </div>
      ) : null}
      <Dialog open={!!step} onOpenChange={(open) => !open && setStep(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {item.assetTag} · {item.name} · {checklist.personName}
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              void submit(new FormData(event.currentTarget));
            }}
          >
            {step === "request" ? (
              <>
                <label className="grid gap-1">
                  Ship to
                  <Textarea
                    name="address"
                    placeholder="IT department and full return address"
                    defaultValue={details?.address}
                    required
                    maxLength={500}
                  />
                </label>
                <label className="grid gap-1">
                  Return due
                  <Input name="dueDay" type="date" required defaultValue={details ? shipment?.dueDay : (checklist.dueDay ?? "")} />
                </label>
                <label className="grid gap-1">
                  Recipient email (optional)
                  <Input type="email" name="email" defaultValue={details ? details.email : (checklist.personEmail ?? "")} />
                </label>
                <p className="-mt-2 text-xs text-muted-foreground">
                  Use an address they can still access. Saving emails the instructions and sends weekly overdue reminders until shipment.
                  Leave blank to coordinate the return yourself.
                </p>
                <label className="grid gap-1">
                  Return label link (optional)
                  <Input name="labelUrl" type="url" placeholder="https://" maxLength={2048} defaultValue={details?.labelUrl} />
                </label>
              </>
            ) : null}
            {step === "request" || step === "shipped" ? (
              <label className="grid gap-1">
                Tracking number{step === "request" ? " (optional)" : ""}
                <Input name="tracking" defaultValue={details?.tracking} required={step === "shipped"} maxLength={120} />
              </label>
            ) : null}
            {step === "received" ? (
              <p>Confirm the device has arrived. This ends the assignment and returns the asset to stock at its current location.</p>
            ) : null}
            {step === "inspected" ? <p>Confirm that you inspected this device after check-in.</p> : null}
            <DialogFooter showCloseButton>
              <Button type="submit" disabled={busy}>
                {step === "request" ? "Save request" : title}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </li>
  );
}
