import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  DISPOSAL_METHODS,
  DISPOSAL_METHOD_LABELS,
  MAINTENANCE_KINDS,
  MAINTENANCE_KIND_LABELS,
  RMA_KIND_LABELS,
  RMA_STATUS_LABELS,
  WIPE_METHODS,
  WIPE_METHOD_LABELS,
  formatMinor,
  readConvexError,
  wipeRequiresConfirmation,
  type BuyerKind,
  type DisposalMethod,
  type MaintenanceKind,
  type WipeMethod,
} from "@itam/shared";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { FileSignature, HandCoins, PackageCheck, Recycle, TabletSmartphone, Wrench } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { costToMinor } from "~/components/license-form";
import { TableBlockSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { DetailList, Section, TableFrame, TableMessage, clickableRow, formatDate, formatWhen } from "~/components/page-kit";
import { PersonPicker, type PickedPerson } from "~/components/person-picker";
import { formatDay, todayDay } from "~/components/projects-kit";
import { ReceiptStatusBadge } from "~/components/receipts";
import { RMA_STATUS_TONES, StartRmaForm } from "~/components/rma-form";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { VendorInput } from "~/components/vendor-picker";
import { buyerPersonArgs, isValidEmailAddress, parseSalePriceMinor, validateDisposalDraft } from "~/lib/asset-sale";
import { invoiceFileType, postInvoiceFile, prepareInvoiceFile } from "~/lib/invoice-file";

type AssetMaintenanceData = NonNullable<FunctionReturnType<typeof api.maintenance.forAsset>>;
type AssetDisposal = NonNullable<AssetMaintenanceData["disposal"]>;
type LastHolder = AssetMaintenanceData["lastHolder"];

function lastHolderToPerson(holder: LastHolder): PickedPerson | null {
  if (!holder) return null;
  if (holder.userId) {
    return { key: `u:${holder.userId}`, kind: "account", userId: holder.userId, personId: null, displayName: holder.name };
  }
  if (holder.personId) {
    return { key: `p:${holder.personId}`, kind: "directory", userId: null, personId: holder.personId, displayName: holder.name };
  }
  return null;
}

/** Repair history and disposal for one asset (module `maintenance`). */
export function AssetMaintenance({ assetId }: { assetId: Id<"assets"> }) {
  const navigate = useNavigate();
  const data = useQuery(api.maintenance.forAsset, { assetId });
  const rmaData = useQuery(api.rmas.forAsset, { assetId });
  const close = useMutation(api.maintenance.close);
  const undo = useMutation(api.maintenance.undoDisposal);
  const [logging, setLogging] = useState(false);
  const [startingRma, setStartingRma] = useState(false);
  const [disposeStartMethod, setDisposeStartMethod] = useState<DisposalMethod | null>(null);
  const [sendingReceipt, setSendingReceipt] = useState(false);

  if (data === undefined) return <TableBlockSkeleton rows={3} columns={4} />;
  const { records, disposal, canRepair, canDispose, assetHeld, receiptsEnabled, lastHolder } = data;
  const isSale = disposal?.method === "resold";
  const hasSignedSaleReceipt = disposal?.saleReceipt?.status === "signed";
  const canSendSaleReceipt =
    Boolean(disposal) &&
    isSale &&
    canDispose &&
    receiptsEnabled &&
    (!disposal?.saleReceipt || (disposal.saleReceipt.status !== "pending" && disposal.saleReceipt.status !== "signed"));

  return (
    <div className="flex flex-col gap-6">
      <Section
        title="Hardware RMAs"
        description="Warranty returns, advance replacements, and vendor depot claims for this asset."
        actions={
          canRepair && !disposal ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setStartingRma(true)}>
              <PackageCheck />
              Start RMA
            </Button>
          ) : null
        }
      >
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>RMA & reason</TableHead>
                <TableHead className="hidden sm:table-cell">Vendor</TableHead>
                <TableHead>Stage</TableHead>
                <TableHead className="hidden md:table-cell">Expected return</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!rmaData || rmaData.rmas.length === 0 ? (
                <TableMessage colSpan={4}>No RMAs recorded for this asset.</TableMessage>
              ) : (
                rmaData.rmas.map((rma) => (
                  <TableRow
                    key={rma.id}
                    {...clickableRow(
                      () => void navigate({ to: "/repairs/rmas/$rmaId", params: { rmaId: rma.id } }),
                      `Open RMA ${rma.rmaNumber ?? rma.reason}`,
                    )}
                  >
                    <TableCell>
                      <div className="font-medium">{rma.reason}</div>
                      <div className="text-xs text-muted-foreground">
                        {[rma.rmaNumber, RMA_KIND_LABELS[rma.kind], formatWhen(rma.openedAt)].filter(Boolean).join(" · ")}
                      </div>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">{rma.vendorName}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1.5">
                        <ToneBadge tone={RMA_STATUS_TONES[rma.status]}>{RMA_STATUS_LABELS[rma.status]}</ToneBadge>
                        {rma.overdue ? <ToneBadge tone="bad">Overdue</ToneBadge> : null}
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                      {rma.expectedReturnDay ? formatDay(rma.expectedReturnDay) : "—"}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>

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
        title="Disposal and sale"
        description="How the asset left the company, how its data was wiped, buyout details, and the certificates or receipt that prove it."
        actions={
          canDispose && !disposal ? (
            assetHeld ? (
              <Button type="button" size="sm" variant="outline" disabled>
                <Recycle />
                Return it before disposal
              </Button>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setDisposeStartMethod("resold")}>
                  <HandCoins />
                  Sell asset
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setDisposeStartMethod("recycled")}>
                  <Recycle />
                  Record disposal
                </Button>
              </div>
            )
          ) : null
        }
      >
        {disposal ? (
          <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
            <DetailList bare items={disposalDetailItems(disposal, receiptsEnabled)} />
            {canDispose ? (
              <div className="flex flex-wrap items-center gap-2">
                {canSendSaleReceipt ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => setSendingReceipt(true)}>
                    <FileSignature />
                    Send sale receipt
                  </Button>
                ) : null}
                <ConfirmDialog
                  trigger={
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={hasSignedSaleReceipt}
                      title={
                        hasSignedSaleReceipt ? "Revoke the signed sale receipt before undoing this disposal." : undefined
                      }
                    >
                      Undo disposal
                    </Button>
                  }
                  title="Undo disposal?"
                  description="This removes the disposal record and restores the asset to its earlier status. Audit history is kept."
                  confirmLabel="Undo disposal"
                  destructive
                  onConfirm={async () => {
                    try {
                      await undo({ disposalId: disposal.id });
                      toast.success("Disposal removed; the asset has its earlier status again.");
                    } catch (caught: unknown) {
                      toast.error(readConvexError(caught, "Could not undo the disposal."));
                      return false;
                    }
                  }}
                />
                {hasSignedSaleReceipt ? (
                  <span className="text-xs text-muted-foreground">Revoke the signed sale receipt before undoing this disposal.</span>
                ) : null}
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
      <Dialog open={startingRma} onOpenChange={setStartingRma}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Start a hardware RMA</DialogTitle>
            <DialogDescription>
              {rmaData?.assetContext.warrantyActive && rmaData.assetContext.warrantyExpiresAt
                ? `Active warranty through ${formatDate(rmaData.assetContext.warrantyExpiresAt)}${rmaData.assetContext.warrantyCoverage ? ` (${rmaData.assetContext.warrantyCoverage})` : ""}.`
                : "Track return authorization, shipments, and replacement unit serials."}
            </DialogDescription>
          </DialogHeader>
          {startingRma ? (
            <StartRmaForm
              fixedAssetId={assetId}
              assetHeld={assetHeld}
              initialVendorId={rmaData?.assetContext.vendorId ?? undefined}
              initialVendorName={rmaData?.assetContext.vendor ?? rmaData?.assetContext.make ?? ""}
              initialWarrantyCovered={rmaData?.assetContext.warrantyActive ?? true}
              contracts={rmaData?.contracts ?? []}
              onCancel={() => setStartingRma(false)}
              onDone={(rmaId) => {
                setStartingRma(false);
                void navigate({ to: "/repairs/rmas/$rmaId", params: { rmaId } });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={disposeStartMethod !== null} onOpenChange={(open) => (open ? null : setDisposeStartMethod(null))}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          {disposeStartMethod ? (
            <Dispose
              assetId={assetId}
              initialMethod={disposeStartMethod}
              receiptsEnabled={receiptsEnabled}
              lastHolder={lastHolder}
              onDone={() => setDisposeStartMethod(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {sendingReceipt && disposal ? (
        <RequestSaleReceiptDialog disposal={disposal} onClose={() => setSendingReceipt(false)} />
      ) : null}
    </div>
  );
}

function disposalDetailItems(disposal: AssetDisposal, receiptsEnabled: boolean): Array<[string, ReactNode]> {
  const isSale = disposal.method === "resold";
  const buyerNode: ReactNode = (() => {
    const label = disposal.buyerName ?? disposal.vendor;
    if (!label) return "—";
    const linked = disposal.buyerUserId ? (
      <Link to="/people/$userId" params={{ userId: disposal.buyerUserId }} className="text-primary hover:underline">
        {label}
      </Link>
    ) : disposal.buyerPersonId ? (
      <Link to="/people/directory/$personId" params={{ personId: disposal.buyerPersonId }} className="text-primary hover:underline">
        {label}
      </Link>
    ) : (
      label
    );
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        {linked}
        {disposal.buyerKind ? (
          <ToneBadge tone="muted">{disposal.buyerKind === "person" ? "Company person" : "Outside party"}</ToneBadge>
        ) : null}
      </span>
    );
  })();

  const items: Array<[string, ReactNode]> = [
    ["Method", DISPOSAL_METHOD_LABELS[disposal.method]],
    [isSale ? "Sale date" : "Date", formatDay(disposal.disposedDay)],
  ];
  if (isSale) {
    items.push(["Buyer", buyerNode]);
    if (disposal.buyerEmail) items.push(["Buyer email", disposal.buyerEmail]);
    items.push([
      "Sale price",
      disposal.proceedsMinor !== null && disposal.currency ? formatMinor(disposal.proceedsMinor, disposal.currency) : "—",
    ]);
  } else {
    items.push(["Vendor", disposal.vendor ?? "—"]);
  }
  items.push(["Data wipe", WIPE_METHOD_LABELS[disposal.wipeMethod]]);
  if (disposal.wipeConfirmedAt) {
    items.push([
      "Wipe confirmed",
      `${formatWhen(disposal.wipeConfirmedAt)}${disposal.wipeConfirmedByName ? ` by ${disposal.wipeConfirmedByName}` : ""}`,
    ]);
  }
  items.push(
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
  );
  if (!isSale) {
    items.push([
      "Proceeds",
      disposal.proceedsMinor !== null && disposal.currency ? formatMinor(disposal.proceedsMinor, disposal.currency) : "—",
    ]);
  }
  if (isSale && (disposal.saleReceipt || receiptsEnabled)) {
    items.push([
      "Sale receipt",
      disposal.saleReceipt ? (
        <span className="inline-flex flex-wrap items-center gap-2">
          <Link
            to="/receipts/$receiptId"
            params={{ receiptId: disposal.saleReceipt.id }}
            className="font-mono text-primary hover:underline"
          >
            {disposal.saleReceipt.reference}
          </Link>
          <ReceiptStatusBadge status={disposal.saleReceipt.status} />
          {disposal.saleReceipt.signedAt ? (
            <span className="text-xs text-muted-foreground">Signed {formatDate(disposal.saleReceipt.signedAt)}</span>
          ) : null}
        </span>
      ) : (
        "Not issued"
      ),
    ]);
  }
  items.push(["Notes", disposal.notes ?? "—"]);
  return items;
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
          <VendorInput id="record-vendor" value={vendor} onChange={(val) => setVendor(val)} />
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

function BuyerKindSwitch({ value, onChange }: { value: BuyerKind; onChange: (next: BuyerKind) => void }) {
  return (
    <div role="radiogroup" aria-label="Buyer type" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
      {(["person", "outside"] as const).map((kind) => (
        <button
          key={kind}
          type="button"
          role="radio"
          aria-checked={value === kind}
          onClick={() => onChange(kind)}
          className={
            "rounded-md px-2 py-1 text-xs font-medium transition-colors " +
            (value === kind ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")
          }
        >
          {kind === "person" ? "Company person" : "Outside party"}
        </button>
      ))}
    </div>
  );
}

function Dispose({
  assetId,
  initialMethod,
  receiptsEnabled,
  lastHolder,
  onDone,
}: {
  assetId: Id<"assets">;
  initialMethod: DisposalMethod;
  receiptsEnabled: boolean;
  lastHolder: LastHolder;
  onDone: () => void;
}) {
  const dispose = useMutation(api.maintenance.dispose);
  const uploadUrl = useMutation(api.maintenance.generateCertificateUploadUrl);
  const navigate = useNavigate();
  const lastHolderPerson = lastHolderToPerson(lastHolder);
  const [method, setMethod] = useState<DisposalMethod>(initialMethod);
  const [day, setDay] = useState(todayDay);
  const [vendor, setVendor] = useState("");
  const [buyerKind, setBuyerKind] = useState<BuyerKind>("person");
  const [buyerPerson, setBuyerPerson] = useState<PickedPerson | null>(() => (initialMethod === "resold" ? lastHolderPerson : null));
  const [buyerName, setBuyerName] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [wipe, setWipe] = useState<WipeMethod>("nist_purge");
  const [wipeConfirmed, setWipeConfirmed] = useState(false);
  const [wipeRef, setWipeRef] = useState("");
  const [ewasteRef, setEwasteRef] = useState("");
  const [proceeds, setProceeds] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [requestReceipt, setRequestReceipt] = useState(receiptsEnabled);
  const [signInPerson, setSignInPerson] = useState(false);
  const [receiptNote, setReceiptNote] = useState("");
  const [pending, setPending] = useState(false);

  const isSale = method === "resold";
  const needsWipeConfirmation = isSale && wipeRequiresConfirmation(wipe);
  const validationError = validateDisposalDraft({
    method,
    disposedDay: day,
    wipeMethod: wipe,
    wipeConfirmed,
    notes,
    buyerKind,
    hasBuyerPerson: buyerPerson !== null,
    buyerName,
    buyerEmail,
    priceText: proceeds,
    currency,
    receiptsEnabled,
    requestReceipt,
    signInPerson,
  });

  function onMethodChange(next: DisposalMethod) {
    setMethod(next);
    if (next === "resold" && buyerKind === "person" && !buyerPerson && lastHolderPerson) {
      setBuyerPerson(lastHolderPerson);
    }
  }

  function onWipeChange(next: WipeMethod) {
    setWipe(next);
    if (!wipeRequiresConfirmation(next)) {
      setWipeConfirmed(false);
    }
  }

  async function save() {
    if (validationError) {
      toast.error(validationError);
      return;
    }
    setPending(true);
    try {
      let certificate: { certificateStorageId: string; certificateFileName: string } | null = null;
      if (file) {
        if (!invoiceFileType(file)) throw new Error("Certificates must be a PDF or an image.");
        const ready = await prepareInvoiceFile(file);
        const { uploadUrl: url } = await uploadUrl({});
        certificate = { certificateStorageId: await postInvoiceFile(ready, url), certificateFileName: ready.name };
      }
      const trimmedCurrency = currency.trim().toUpperCase();
      let proceedsMinor: number | undefined;
      if (isSale) {
        const parsed = parseSalePriceMinor(proceeds);
        if (!parsed.ok) throw new Error(parsed.error);
        proceedsMinor = parsed.minor;
      } else {
        proceedsMinor = costToMinor(proceeds);
      }

      const trimmedEmail = buyerEmail.trim();
      const result = await dispose({
        assetId,
        method,
        disposedDay: day,
        ...(!isSale && vendor.trim() ? { vendor: vendor.trim() } : {}),
        ...(isSale && buyerKind === "person" ? buyerPersonArgs(buyerPerson) : {}),
        ...(isSale && buyerKind === "outside" ? { buyerName: buyerName.trim() } : {}),
        ...(isSale && trimmedEmail ? { buyerEmail: trimmedEmail } : {}),
        wipeMethod: wipe,
        ...(needsWipeConfirmation ? { wipeConfirmed: true } : {}),
        wipeCertificateRef: wipeRef.trim() || undefined,
        ewasteCertificateRef: ewasteRef.trim() || undefined,
        ...certificate,
        ...(proceedsMinor !== undefined ? { proceedsMinor, currency: trimmedCurrency } : {}),
        notes: notes.trim() || undefined,
        ...(isSale && receiptsEnabled && requestReceipt
          ? {
              requestReceipt: true,
              ...(signInPerson ? { signInPerson: true } : {}),
              ...(receiptNote.trim() ? { receiptNote: receiptNote.trim() } : {}),
            }
          : {}),
      });
      onDone();
      if (result.receiptId && isSale && receiptsEnabled && requestReceipt && signInPerson) {
        void navigate({ to: "/receipts/$receiptId/sign", params: { receiptId: result.receiptId } });
        return;
      }
      if (result.receiptId) {
        toast.success(`Sale recorded. Receipt ${result.receiptReference ?? ""} is ready.`, {
          action: {
            label: "Open receipt",
            onClick: () => void navigate({ to: "/receipts/$receiptId", params: { receiptId: result.receiptId! } }),
          },
        });
        return;
      }
      toast.success(isSale ? "Sale recorded. The asset is now Retired." : "Disposal recorded. The asset is now Retired.");
    } catch (caught) {
      toast.error(readConvexError(caught, caught instanceof Error ? caught.message : "Could not record the disposal."));
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{isSale ? "Sell asset" : "Record disposal"}</DialogTitle>
        <DialogDescription>
          {isSale
            ? "The asset is marked Retired. Record the buyer, price, wipe confirmation, and an optional signed sale receipt."
            : "The asset is marked Retired. Keep the wipe and e-waste certificates here for audits."}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="dispose-method">How it left</FieldLabel>
          <OptionSelect
            id="dispose-method"
            value={method}
            onValueChange={(value) => onMethodChange(value as DisposalMethod)}
            options={DISPOSAL_METHODS.map((value) => ({ value, label: DISPOSAL_METHOD_LABELS[value] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="dispose-day">{isSale ? "Sale date" : "Date"}</FieldLabel>
          <Input id="dispose-day" type="date" value={day} onChange={(event) => setDay(event.target.value)} />
        </Field>
      </div>

      {isSale ? (
        <div className="flex flex-col gap-3 rounded-lg border p-3">
          <Field>
            <FieldLabel>Buyer</FieldLabel>
            <BuyerKindSwitch value={buyerKind} onChange={setBuyerKind} />
          </Field>
          {buyerKind === "person" ? (
            <>
              <Field>
                <FieldLabel htmlFor="dispose-buyer-person">Person</FieldLabel>
                <PersonPicker
                  id="dispose-buyer-person"
                  value={buyerPerson}
                  clearable
                  onChange={setBuyerPerson}
                  placeholder="Select a person"
                />
                {lastHolderPerson && buyerPerson?.key !== lastHolderPerson.key ? (
                  <FieldDescription>
                    <button
                      type="button"
                      className="text-primary hover:underline"
                      onClick={() => setBuyerPerson(lastHolderPerson)}
                    >
                      Use last holder: {lastHolderPerson.displayName}
                    </button>
                  </FieldDescription>
                ) : null}
              </Field>
              <Field>
                <FieldLabel htmlFor="dispose-buyer-email">Buyer email override (optional)</FieldLabel>
                <Input
                  id="dispose-buyer-email"
                  type="email"
                  inputMode="email"
                  value={buyerEmail}
                  onChange={(event) => setBuyerEmail(event.target.value)}
                  placeholder={lastHolder && buyerPerson?.key === lastHolderPerson?.key && lastHolder.email ? lastHolder.email : "personal@example.com"}
                />
                <FieldDescription>Leave blank to use their company email, or enter a personal email for the sale receipt.</FieldDescription>
              </Field>
            </>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="dispose-buyer-name">Buyer name</FieldLabel>
                <Input
                  id="dispose-buyer-name"
                  value={buyerName}
                  onChange={(event) => setBuyerName(event.target.value)}
                  placeholder="Alex Rivera or Acme Liquidators"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="dispose-buyer-email">Buyer email (optional)</FieldLabel>
                <Input
                  id="dispose-buyer-email"
                  type="email"
                  inputMode="email"
                  value={buyerEmail}
                  onChange={(event) => setBuyerEmail(event.target.value)}
                  placeholder="buyer@example.com"
                />
              </Field>
            </div>
          )}
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        {!isSale ? (
          <Field>
            <FieldLabel htmlFor="dispose-vendor">Vendor or recipient</FieldLabel>
            <Input id="dispose-vendor" value={vendor} onChange={(event) => setVendor(event.target.value)} />
          </Field>
        ) : null}
        <Field>
          <FieldLabel htmlFor="dispose-proceeds">{isSale ? "Sale price" : "Proceeds"}</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="dispose-proceeds"
              inputMode="decimal"
              value={proceeds}
              onChange={(event) => setProceeds(event.target.value)}
              placeholder="0.00"
            />
            <Input
              aria-label="Currency"
              className="w-20"
              maxLength={3}
              value={currency}
              onChange={(event) => setCurrency(event.target.value.toUpperCase())}
            />
          </div>
          {isSale ? <FieldDescription>Use 0.00 for a $0 buyout or transfer.</FieldDescription> : null}
        </Field>
        <Field>
          <FieldLabel htmlFor="dispose-wipe">Data wipe</FieldLabel>
          <OptionSelect
            id="dispose-wipe"
            value={wipe}
            onValueChange={(value) => onWipeChange(value as WipeMethod)}
            options={WIPE_METHODS.map((value) => ({ value, label: WIPE_METHOD_LABELS[value] }))}
          />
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
          <FieldLabel htmlFor="dispose-file">Certificate file</FieldLabel>
          <Input
            id="dispose-file"
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
          <FieldDescription>PDF or image from the recycler or wipe tool.</FieldDescription>
        </Field>
      </div>

      {needsWipeConfirmation ? (
        <CheckField
          id="dispose-wipe-confirmed"
          checked={wipeConfirmed}
          onCheckedChange={setWipeConfirmed}
          label="I confirm company data was wiped from this device before handover."
        />
      ) : null}

      <Field>
        <FieldLabel htmlFor="dispose-notes">Notes</FieldLabel>
        <Textarea id="dispose-notes" rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
        {wipe === "none" ? <FieldDescription>Say why the device left without a data wipe.</FieldDescription> : null}
      </Field>

      {isSale && receiptsEnabled ? (
        <div className="flex flex-col gap-3 rounded-lg border p-3">
          <CheckField
            id="dispose-request-receipt"
            checked={requestReceipt}
            onCheckedChange={setRequestReceipt}
            label="Create a signed sale receipt"
          />
          {requestReceipt ? (
            <>
              <CheckField
                id="dispose-sign-in-person"
                checked={signInPerson}
                onCheckedChange={setSignInPerson}
                label="Buyer is here: sign on this device now"
              />
              {!signInPerson && buyerKind === "outside" && !buyerEmail.trim() ? (
                <p className="text-xs text-muted-foreground">
                  Enter a buyer email above to send a signing link, or choose sign on this device.
                </p>
              ) : null}
              <Field>
                <FieldLabel htmlFor="dispose-receipt-note">Receipt note (optional)</FieldLabel>
                <Textarea
                  id="dispose-receipt-note"
                  rows={2}
                  maxLength={400}
                  value={receiptNote}
                  onChange={(event) => setReceiptNote(event.target.value)}
                  placeholder="Sold as-is with charger."
                />
              </Field>
            </>
          ) : null}
        </div>
      ) : null}

      <div className="flex justify-end">
        <Button type="button" disabled={pending || validationError !== null} onClick={() => void save()}>
          {isSale ? "Record sale" : "Record disposal"}
        </Button>
      </div>
    </div>
  );
}

function RequestSaleReceiptDialog({ disposal, onClose }: { disposal: AssetDisposal; onClose: () => void }) {
  const requestSale = useMutation(api.receipts.requestSale);
  const navigate = useNavigate();
  const [buyerEmail, setBuyerEmail] = useState(disposal.buyerEmail ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const trimmedEmail = buyerEmail.trim();
  const emailValid = trimmedEmail === "" || isValidEmailAddress(trimmedEmail);
  const canEmail = emailValid && (trimmedEmail !== "" || disposal.buyerKind === "person");

  async function submit(signInPerson: boolean) {
    if (!emailValid) {
      toast.error("Enter a valid buyer email address.");
      return;
    }
    setBusy(true);
    try {
      const created = await requestSale({
        disposalId: disposal.id,
        ...(trimmedEmail ? { buyerEmail: trimmedEmail } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(signInPerson ? { signInPerson: true } : {}),
      });
      onClose();
      if (created.inPerson) {
        void navigate({ to: "/receipts/$receiptId/sign", params: { receiptId: created.receiptId } });
        return;
      }
      toast.success(
        created.emailed
          ? `Sale receipt ${created.reference} emailed to the buyer.`
          : `Sale receipt ${created.reference} sent to their inbox.`,
      );
      void navigate({ to: "/receipts/$receiptId", params: { receiptId: created.receiptId } });
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not create the sale receipt."));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send sale receipt</DialogTitle>
          <DialogDescription>
            Create a tamper-evident sale receipt for {disposal.buyerName ?? "the buyer"}. They can sign from an emailed link without
            signing in, or sign in person on this device.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="sale-receipt-email">
            Buyer email {disposal.buyerKind === "person" ? "(optional override)" : ""}
          </FieldLabel>
          <Input
            id="sale-receipt-email"
            type="email"
            inputMode="email"
            value={buyerEmail}
            onChange={(event) => setBuyerEmail(event.target.value)}
            placeholder="buyer@example.com"
          />
          <FieldDescription>
            {disposal.buyerKind === "person"
              ? "Leave blank to use their company email, or enter a personal email."
              : "Required to email a signing link. Leave blank if they are signing on this device."}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="sale-receipt-note">Note for the buyer (optional)</FieldLabel>
          <Textarea
            id="sale-receipt-note"
            rows={3}
            maxLength={400}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="outline" disabled={busy || !emailValid} onClick={() => void submit(true)}>
            <TabletSmartphone />
            Sign on this device
          </Button>
          <Button type="button" disabled={busy || !canEmail} onClick={() => void submit(false)}>
            <FileSignature />
            Email sale receipt
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
