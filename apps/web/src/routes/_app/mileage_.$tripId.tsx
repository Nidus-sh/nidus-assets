import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { formatMinor, formatRate, readConvexError } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Check, FileText, Pencil, Send, Trash2, Undo2, Wallet, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { FilePicker } from "~/components/file-picker";
import { PageSkeleton } from "~/components/loading";
import { DetailList, Page, PageHeader, Section, formatDate } from "~/components/page-kit";
import { EntryStatusBadge, ModuleOff, formatDay, formatDistance } from "~/components/projects-kit";
import { TripForm, draftFromTrip } from "~/components/trip-form";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { useFeature } from "~/lib/features";
import { compressImage, isImageFile } from "~/lib/image-compress";

export const Route = createFileRoute("/_app/mileage_/$tripId")({
  head: () => ({ meta: [{ title: "Trip · Nidus" }] }),
  component: TripPage,
});

function TripPage() {
  const on = useFeature("mileage");
  if (on === undefined) return <PageSkeleton variant="detail" label="Loading trip…" />;
  if (!on) return <ModuleOff feature="mileage" />;
  return <TripDetail />;
}

function TripDetail() {
  const { tripId } = Route.useParams() as { tripId: Id<"mileageTrips"> };
  const navigate = useNavigate();
  const detail = useQuery(api.mileage.get, { tripId });
  const decide = useMutation(api.mileage.decide);
  const remove = useMutation(api.mileage.remove);
  const [editing, setEditing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  if (detail === undefined) return <PageSkeleton variant="detail" label="Loading trip…" />;
  const { trip, can } = detail;

  const act = (decision: "submit" | "approve" | "reject" | "pay" | "reopen", done: string, extra?: { reason: string }) =>
    void decide({ tripIds: [tripId], decision, ...extra })
      .then(() => toast.success(done))
      .catch((error: unknown) => toast.error(readConvexError(error, "Could not update the trip.")));

  return (
    <Page>
      <PageHeader
        eyebrow={
          <Link to="/mileage" className="hover:underline">
            Mileage
          </Link>
        }
        title={trip.purpose}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <EntryStatusBadge status={trip.status} />
            <span>
              {formatDay(trip.day)} · {trip.driverName}
            </span>
          </span>
        }
        actions={
          <>
            {can.edit ? (
              <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                <Pencil />
                Edit
              </Button>
            ) : null}
            {can.submit ? (
              <Button type="button" onClick={() => act("submit", "Submitted for approval.")}>
                <Send />
                Submit
              </Button>
            ) : null}
            {can.decide && (trip.status === "submitted" || trip.status === "draft") ? (
              <Button type="button" onClick={() => act("approve", "Approved.")}>
                <Check />
                Approve
              </Button>
            ) : null}
            {can.decide && trip.status !== "rejected" && trip.status !== "paid" ? (
              <Button type="button" variant="outline" onClick={() => setRejecting(true)}>
                <X />
                Reject
              </Button>
            ) : null}
            {can.pay ? (
              <Button type="button" variant="outline" onClick={() => act("pay", "Marked paid.")}>
                <Wallet />
                Mark paid
              </Button>
            ) : null}
            {trip.status === "paid" && can.decide ? (
              <Button type="button" variant="ghost" onClick={() => act("reopen", "Marked unpaid.")}>
                <Undo2 />
                Unpaid
              </Button>
            ) : null}
            {can.edit ? (
              <ConfirmDialog
                destructive
                title="Delete this trip?"
                description="This permanently deletes the trip and any attached receipts or photos."
                confirmLabel="Delete trip"
                trigger={
                  <Button type="button" variant="ghost" size="icon" aria-label="Delete trip">
                    <Trash2 />
                  </Button>
                }
                onConfirm={async () => {
                  try {
                    await remove({ tripId });
                    toast.success("Trip deleted.");
                    void navigate({ to: "/mileage" });
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not delete the trip."));
                    return false;
                  }
                }}
              />
            ) : null}
          </>
        }
      />

      <Section title="Trip">
        <DetailList
          items={[
            ["Distance", `${formatDistance(trip.distance, trip.unit)}${trip.roundTrip ? " (round trip)" : ""}`],
            ["Odometer", trip.odometerStart !== null && trip.odometerEnd !== null ? `${trip.odometerStart} → ${trip.odometerEnd}` : null],
            ["From", trip.from],
            ...trip.stops.map((stop, index): [string, string] => [
              `Stop ${index + 1}`,
              trip.legDistances ? `${stop.name} (${formatDistance(trip.legDistances[index] ?? 0, trip.unit)})` : stop.name,
            ]),
            ["To", trip.legDistances && trip.to ? `${trip.to} (${formatDistance(trip.legDistances[trip.stops.length] ?? 0, trip.unit)})` : trip.to],
            ["Rate", trip.rateMinor !== null && trip.currency ? formatRate(trip.rateMinor, trip.currency, trip.unit) : "No rate covered this day"],
            ["Reimbursement", trip.reimbursementMinor !== null && trip.currency ? formatMinor(trip.reimbursementMinor, trip.currency) : null],
            ["Tolls and parking", trip.expenseMinor && trip.expenseCurrency ? formatMinor(trip.expenseMinor, trip.expenseCurrency) : null],
            [
              "Project",
              trip.projectId ? (
                <Link to="/projects/$projectId" params={{ projectId: trip.projectId }} className="text-primary hover:underline">
                  {trip.projectName ?? "Project"}
                </Link>
              ) : null,
            ],
            [
              "Vehicle",
              trip.vehicleId ? (
                <Link to="/vehicles/$vehicleId" params={{ vehicleId: trip.vehicleId }} className="text-primary hover:underline">
                  {trip.vehicleName ?? "Vehicle"}
                </Link>
              ) : null,
            ],
            ["Notes", trip.notes],
            ["Submitted", formatDate(trip.submittedAt)],
            ["Decided", trip.decidedAt ? `${formatDate(trip.decidedAt)}${detail.decidedByName ? ` by ${detail.decidedByName}` : ""}` : null],
            ...(trip.rejectReason && trip.status === "rejected" ? ([["Rejected because", trip.rejectReason]] as Array<[string, string]>) : []),
            ["Paid", formatDate(trip.paidAt)],
          ]}
        />
      </Section>

      <TripFiles tripId={tripId} files={detail.attachments} canEdit={can.edit} />

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit trip</DialogTitle>
          </DialogHeader>
          {editing ? <TripForm initial={draftFromTrip(trip)} onDone={() => setEditing(false)} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject trip</DialogTitle>
            <DialogDescription>The driver sees the reason and can fix and resubmit the trip.</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              act("reject", "Rejected.", { reason });
              setRejecting(false);
              setReason("");
            }}
          >
            <Field>
              <FieldLabel htmlFor="reject-reason">Reason</FieldLabel>
              <Input id="reject-reason" required maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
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

function TripFiles({
  tripId,
  files,
  canEdit,
}: {
  tripId: Id<"mileageTrips">;
  files: Array<{ id: Id<"attachments">; kind: string; fileName: string; contentType: string; url: string | null }>;
  canEdit: boolean;
}) {
  const uploadUrl = useMutation(api.mileage.uploadUrl);
  const record = useMutation(api.mileage.recordFile);
  const removeFile = useMutation(api.mileage.removeFile);
  const [busy, setBusy] = useState(false);

  async function upload(file: File, kind: "receipt" | "photo") {
    setBusy(true);
    try {
      const blob = kind === "photo" && isImageFile(file) ? await compressImage(file, "photo") : file;
      const { uploadUrl: url } = await uploadUrl({ tripId, kind });
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": blob.type }, body: blob });
      if (!response.ok) throw new Error(`Upload failed (${response.status}).`);
      const { storageId } = (await response.json()) as { storageId: string };
      await record({ tripId, kind, storageId, fileName: file.name, contentType: blob.type });
      toast.success(kind === "photo" ? "Photo added." : "Receipt added.");
    } catch (error) {
      toast.error(readConvexError(error, "Upload failed."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Receipts and photos" description="Toll and parking receipts (PDF or image) and odometer photos. Stored encrypted in Nidus file storage.">
      {canEdit ? (
        <div className="flex flex-wrap gap-3">
          <FilePicker
            id="trip-receipt"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            buttonLabel="Add receipt"
            hint="PDF, JPEG, PNG, or WebP."
            disabled={busy}
            onFile={(file) => void upload(file, "receipt")}
          />
          <FilePicker
            id="trip-photo"
            accept="image/*"
            buttonLabel="Add odometer photo"
            disabled={busy}
            onFile={(file) => void upload(file, "photo")}
          />
        </div>
      ) : null}
      {files.length === 0 ? (
        <p className="text-sm text-muted-foreground">No files.</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {files.map((file) => (
            <li key={file.id} className="flex items-center gap-3 p-3">
              {file.contentType.startsWith("image/") && file.url ? (
                <img src={file.url} alt="" className="size-12 rounded object-cover" />
              ) : (
                <span className="flex size-12 items-center justify-center rounded bg-muted text-muted-foreground">
                  <FileText className="size-5" />
                </span>
              )}
              <div className="min-w-0 flex-1">
                {file.url ? (
                  <a href={file.url} target="_blank" rel="noreferrer" className="truncate font-medium text-primary hover:underline">
                    {file.fileName}
                  </a>
                ) : (
                  <span className="truncate">{file.fileName}</span>
                )}
                <div className="text-xs text-muted-foreground">{file.kind === "photo" ? "Photo" : "Receipt"}</div>
              </div>
              {canEdit ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${file.fileName}`}
                  onClick={() =>
                    void removeFile({ attachmentId: file.id })
                      .then(() => toast.success("File removed."))
                      .catch((error: unknown) => toast.error(readConvexError(error, "Could not remove the file.")))
                  }
                >
                  <Trash2 />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
