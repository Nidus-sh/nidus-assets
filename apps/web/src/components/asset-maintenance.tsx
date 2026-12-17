import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  DISPOSAL_METHODS,
  DISPOSAL_METHOD_LABELS,
  MAINTENANCE_KINDS,
  MAINTENANCE_KIND_LABELS,
  WIPE_METHODS,
  WIPE_METHOD_LABELS,
  formatMinor,
  readConvexError,
  type DisposalMethod,
  type MaintenanceKind,
  type WipeMethod,
} from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { Recycle, Wrench } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { costToMinor } from "~/components/license-form";
import { TableBlockSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { DetailList, Section, TableFrame, TableMessage, formatWhen } from "~/components/page-kit";
import { formatDay, todayDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { invoiceFileType, postInvoiceFile, prepareInvoiceFile } from "~/lib/invoice-file";

/** Repair history and disposal for one asset (module `maintenance`). */
export function AssetMaintenance({ assetId }: { assetId: Id<"assets"> }) {
  const data = useQuery(api.maintenance.forAsset, { assetId });
  const close = useMutation(api.maintenance.close);
  const undo = useMutation(api.maintenance.undoDisposal);
  const [logging, setLogging] = useState(false);
  const [disposing, setDisposing] = useState(false);

  if (data === undefined) return <TableBlockSkeleton rows={3} columns={4} />;
  const { records, disposal, canRepair, canDispose, assetHeld } = data;

  return (
    <div className="flex flex-col gap-6">
      <Section
        title="Repairs and maintenance"
        actions={
          canRepair && !disposal ? (
            <Button type="button" size="sm" onClick={() => setLogging(true)}>
              <Wrench />
              Log repair or service
            </Button>
          ) : null
        }
      >
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>What</TableHead>
                <TableHead className="hidden sm:table-cell">Vendor</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden md:table-cell text-right">Cost</TableHead>
                <TableHead className="w-32" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.length === 0 ? (
                <TableMessage colSpan={5}>No repairs or services recorded.</TableMessage>
              ) : (
                records.map((record) => (
                  <TableRow key={record.id}>
                    <TableCell>
                      <div className="font-medium">{record.title}</div>
                      <div className="text-xs text-muted-foreground">
                        {MAINTENANCE_KIND_LABELS[record.kind]} · {formatWhen(record.openedAt)}
                        {record.reference ? ` · ${record.reference}` : ""}
                      </div>
                      {record.resolution ? <div className="text-sm text-muted-foreground">{record.resolution}</div> : null}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{record.vendor ?? "—"}</TableCell>
                    <TableCell>
                      <ToneBadge tone={record.status === "open" ? "warn" : record.status === "done" ? "good" : "muted"}>
                        {record.status === "open" ? "Open" : record.status === "done" ? "Done" : "Cancelled"}
                      </ToneBadge>
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-right tabular-nums">
                      {record.costMinor !== null && record.currency ? formatMinor(record.costMinor, record.currency) : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {canRepair && record.status === "open" ? <CloseRecord recordId={record.id} onClose={close} /> : null}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>

      <Section
        title="Disposal"
        description="How the asset left the company, how its data was wiped, and the certificates that prove it."
        actions={
          canDispose && !disposal ? (
            <Button type="button" size="sm" variant="outline" disabled={assetHeld} onClick={() => setDisposing(true)}>
              <Recycle />
              {assetHeld ? "Return it before disposal" : "Record disposal"}
            </Button>
          ) : null
        }
      >
        {disposal ? (
          <div className="flex flex-col gap-3 rounded-lg border p-4">
            <DetailList
              items={[
                ["Method", DISPOSAL_METHOD_LABELS[disposal.method]],
                ["Date", formatDay(disposal.disposedDay)],
                ["Vendor", disposal.vendor ?? "—"],
                ["Data wipe", WIPE_METHOD_LABELS[disposal.wipeMethod]],
                ["Wipe certificate", disposal.wipeCertificateRef ?? "—"],
                ["E-waste certificate", disposal.ewasteCertificateRef ?? "—"],
                [
                  "Certificate file",
                  disposal.certificateUrl ? (
                    <a href={disposal.certificateUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                      {disposal.certificateFileName ?? "Open"}
                    </a>
                  ) : (
                    "—"
                  ),
                ],
                ["Proceeds", disposal.proceedsMinor !== null && disposal.currency ? formatMinor(disposal.proceedsMinor, disposal.currency) : "—"],
                ["Notes", disposal.notes ?? "—"],
              ]}
            />
            {canDispose ? (
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void undo({ disposalId: disposal.id })
                      .then(() => toast.success("Disposal removed; the asset has its earlier status again."))
                      .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not undo the disposal.")))
                  }
                >
                  Undo disposal
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Not disposed of.</p>
        )}
      </Section>

      <Dialog open={logging} onOpenChange={setLogging}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Log a repair or service</DialogTitle>
          </DialogHeader>
          {logging ? <LogRecord assetId={assetId} assetHeld={assetHeld} onDone={() => setLogging(false)} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={disposing} onOpenChange={setDisposing}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Record disposal</DialogTitle>
            <DialogDescription>The asset is marked Retired. Keep the wipe and e-waste certificates here for audits.</DialogDescription>
          </DialogHeader>
          {disposing ? <Dispose assetId={assetId} onDone={() => setDisposing(false)} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CloseRecord({
  recordId,
  onClose,
}: {
  recordId: Id<"maintenanceRecords">;
  onClose: (args: { recordId: Id<"maintenanceRecords">; outcome: "done" | "cancelled"; resolution?: string; costMinor?: number; currency?: string }) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [resolution, setResolution] = useState("");
  const [cost, setCost] = useState("");
  const [currency, setCurrency] = useState("USD");
  const finish = async (outcome: "done" | "cancelled") => {
    try {
      const costMinor = costToMinor(cost);
      await onClose({ recordId, outcome, resolution: resolution.trim() || undefined, ...(costMinor !== undefined ? { costMinor, currency } : {}) });
      toast.success(outcome === "done" ? "Marked done." : "Cancelled.");
      setOpen(false);
    } catch (caught) {
      toast.error(readConvexError(caught, caught instanceof Error ? caught.message : "Could not close the record."));
    }
  };
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        Close
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Close this record</DialogTitle>
            <DialogDescription>If it set the asset to In repair, the asset gets its earlier status back.</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="close-resolution">What was done</FieldLabel>
            <Textarea id="close-resolution" rows={3} value={resolution} onChange={(event) => setResolution(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="close-cost">Cost</FieldLabel>
            <div className="flex gap-2">
              <Input id="close-cost" inputMode="decimal" value={cost} onChange={(event) => setCost(event.target.value)} placeholder="0.00" />
              <Input aria-label="Currency" className="w-20" maxLength={3} value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} />
            </div>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => void finish("cancelled")}>
              Cancel record
            </Button>
            <Button type="button" onClick={() => void finish("done")}>
              Mark done
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function LogRecord({ assetId, assetHeld, onDone }: { assetId: Id<"assets">; assetHeld: boolean; onDone: () => void }) {
  const openRecord = useMutation(api.maintenance.open);
  const [kind, setKind] = useState<MaintenanceKind>("repair");
  const [title, setTitle] = useState("");
  const [vendor, setVendor] = useState("");
  const [reference, setReference] = useState("");
  const [markInRepair, setMarkInRepair] = useState(!assetHeld);
  const [pending, setPending] = useState(false);

  async function save() {
    setPending(true);
    try {
      await openRecord({ assetId, kind, title, vendor: vendor.trim() || undefined, reference: reference.trim() || undefined, markInRepair });
      toast.success("Logged.");
      onDone();
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not log it."));
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Field>
        <FieldLabel htmlFor="record-kind">Type</FieldLabel>
        <OptionSelect id="record-kind" value={kind} onValueChange={(value) => setKind(value as MaintenanceKind)} options={MAINTENANCE_KINDS.map((value) => ({ value, label: MAINTENANCE_KIND_LABELS[value] }))} />
      </Field>
      <Field>
        <FieldLabel htmlFor="record-title">What is being done</FieldLabel>
        <Input id="record-title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Replace battery" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="record-vendor">Vendor</FieldLabel>
          <Input id="record-vendor" value={vendor} onChange={(event) => setVendor(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="record-reference">Case or RMA number</FieldLabel>
          <Input id="record-reference" value={reference} onChange={(event) => setReference(event.target.value)} />
        </Field>
      </div>
      <CheckField
        id="record-in-repair"
        label={assetHeld ? "Mark In repair (return the asset first)" : "Mark the asset In repair until this is closed"}
        checked={markInRepair}
        disabled={assetHeld}
        onCheckedChange={setMarkInRepair}
      />
      <div className="flex justify-end">
        <Button type="button" disabled={pending || !title.trim()} onClick={() => void save()}>
          Log it
        </Button>
      </div>
    </div>
  );
}

function Dispose({ assetId, onDone }: { assetId: Id<"assets">; onDone: () => void }) {
  const dispose = useMutation(api.maintenance.dispose);
  const uploadUrl = useMutation(api.maintenance.generateCertificateUploadUrl);
  const [method, setMethod] = useState<DisposalMethod>("recycled");
  const [day, setDay] = useState(todayDay);
  const [vendor, setVendor] = useState("");
  const [wipe, setWipe] = useState<WipeMethod>("nist_purge");
  const [wipeRef, setWipeRef] = useState("");
  const [ewasteRef, setEwasteRef] = useState("");
  const [proceeds, setProceeds] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);

  async function save() {
    setPending(true);
    try {
      let certificate: { certificateStorageId: string; certificateFileName: string } | null = null;
      if (file) {
        if (!invoiceFileType(file)) throw new Error("Certificates must be a PDF or an image.");
        const ready = await prepareInvoiceFile(file);
        const { uploadUrl: url } = await uploadUrl({});
        certificate = { certificateStorageId: await postInvoiceFile(ready, url), certificateFileName: ready.name };
      }
      const proceedsMinor = costToMinor(proceeds);
      await dispose({
        assetId,
        method,
        disposedDay: day,
        vendor: vendor.trim() || undefined,
        wipeMethod: wipe,
        wipeCertificateRef: wipeRef.trim() || undefined,
        ewasteCertificateRef: ewasteRef.trim() || undefined,
        ...certificate,
        ...(proceedsMinor !== undefined ? { proceedsMinor, currency } : {}),
        notes: notes.trim() || undefined,
      });
      toast.success("Disposal recorded. The asset is now Retired.");
      onDone();
    } catch (caught) {
      toast.error(readConvexError(caught, caught instanceof Error ? caught.message : "Could not record the disposal."));
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="dispose-method">How it left</FieldLabel>
          <OptionSelect id="dispose-method" value={method} onValueChange={(value) => setMethod(value as DisposalMethod)} options={DISPOSAL_METHODS.map((value) => ({ value, label: DISPOSAL_METHOD_LABELS[value] }))} />
        </Field>
        <Field>
          <FieldLabel htmlFor="dispose-day">Date</FieldLabel>
          <Input id="dispose-day" type="date" value={day} onChange={(event) => setDay(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="dispose-vendor">Vendor or recipient</FieldLabel>
          <Input id="dispose-vendor" value={vendor} onChange={(event) => setVendor(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="dispose-wipe">Data wipe</FieldLabel>
          <OptionSelect id="dispose-wipe" value={wipe} onValueChange={(value) => setWipe(value as WipeMethod)} options={WIPE_METHODS.map((value) => ({ value, label: WIPE_METHOD_LABELS[value] }))} />
        </Field>
        <Field>
          <FieldLabel htmlFor="dispose-wipe-ref">Wipe certificate number</FieldLabel>
          <Input id="dispose-wipe-ref" value={wipeRef} onChange={(event) => setWipeRef(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="dispose-ewaste-ref">E-waste certificate number</FieldLabel>
          <Input id="dispose-ewaste-ref" value={ewasteRef} onChange={(event) => setEwasteRef(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="dispose-proceeds">Proceeds</FieldLabel>
          <div className="flex gap-2">
            <Input id="dispose-proceeds" inputMode="decimal" value={proceeds} onChange={(event) => setProceeds(event.target.value)} placeholder="0.00" />
            <Input aria-label="Currency" className="w-20" maxLength={3} value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} />
          </div>
        </Field>
        <Field>
          <FieldLabel htmlFor="dispose-file">Certificate file</FieldLabel>
          <Input id="dispose-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          <FieldDescription>PDF or image from the recycler or wipe tool.</FieldDescription>
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="dispose-notes">Notes</FieldLabel>
        <Textarea id="dispose-notes" rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
        {wipe === "none" ? <FieldDescription>Say why the device left without a data wipe.</FieldDescription> : null}
      </Field>
      <div className="flex justify-end">
        <Button type="button" disabled={pending || !day} onClick={() => void save()}>
          Record disposal
        </Button>
      </div>
    </div>
  );
}
