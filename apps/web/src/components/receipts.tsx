import { KitCheckout } from "./kits";
import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import {
  RECEIPT_KIND_LABELS,
  RECEIPT_LEGAL_NOTE,
  RECEIPT_STATUS_LABELS,
  WIPE_METHOD_LABELS,
  formatMinor,
  readConvexError,
  receiptStatement,
  type ReceiptKind,
  type ReceiptLine,
  type ReceiptStatus,
} from "@itam/shared";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import { ChevronRight, Download, FileSignature, Send, ShoppingCart, TabletSmartphone } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { LocationCombobox } from "~/components/location-picker";
import { PersonPicker, type PickedPerson } from "~/components/person-picker";
import { Section, TableFrame, TableMessage, clickableRow, formatDate } from "~/components/page-kit";
import { formatDay } from "~/components/projects-kit";
import { SignaturePad } from "~/components/signature-pad";
import { ToneBadge } from "~/components/status-badges";
import { receiptConfirmText } from "~/lib/asset-sale";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { useFeature } from "~/lib/features";

const STATUS_TONES: Record<ReceiptStatus, "good" | "warn" | "bad" | "muted"> = {
  pending: "warn",
  signed: "good",
  declined: "bad",
  revoked: "muted",
  superseded: "muted",
};

export function ReceiptStatusBadge({ status, itemsChanged }: { status: ReceiptStatus; itemsChanged?: boolean | null }) {
  return (
    <span className="flex flex-wrap gap-1">
      <ToneBadge tone={STATUS_TONES[status]}>{RECEIPT_STATUS_LABELS[status]}</ToneBadge>
      {itemsChanged ? <ToneBadge tone="bad">Items changed</ToneBadge> : null}
    </span>
  );
}

function lineValue(line: ReceiptLine) {
  if (line.unitCostMinor === null || !line.currency) return null;
  return formatMinor(line.unitCostMinor * line.quantity, line.currency);
}

/** Totals per currency, for lines that have a recorded cost. */
function totals(lines: ReceiptLine[]) {
  const sums = new Map<string, number>();
  for (const line of lines) {
    if (line.unitCostMinor === null || !line.currency) continue;
    sums.set(line.currency, (sums.get(line.currency) ?? 0) + line.unitCostMinor * line.quantity);
  }
  return [...sums].map(([currency, amount]) => formatMinor(amount, currency));
}

/** The frozen item list. `changes` marks lines that no longer match (an asset returned since). */
export function ReceiptLinesTable({
  lines,
  changes = [],
  linkItems,
}: {
  lines: ReceiptLine[];
  changes?: Array<{ index: number; reason: string }>;
  /** Link tags and SKUs to their pages; off for staff who cannot open them. */
  linkItems: { assets: boolean; stock: boolean; invoices: boolean };
}) {
  const changed = new Map(changes.map((change) => [change.index, change.reason]));
  const sum = totals(lines);
  const allSale = lines.length > 0 && lines.every((line) => line.kind === "sale");
  return (
    <TableFrame>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Item</TableHead>
            <TableHead className="text-right">Qty</TableHead>
            <TableHead className="hidden text-right sm:table-cell">{allSale ? "Price" : "Value"}</TableHead>
            <TableHead className="hidden md:table-cell">Invoice</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.length === 0 ? <TableMessage colSpan={4}>No items.</TableMessage> : null}
          {lines.map((line, index) => {
            const reason = changed.get(index);
            const code = line.kind === "stock" ? line.sku : line.assetTag;
            const codeNode =
              (line.kind === "asset" || line.kind === "sale") && linkItems.assets ? (
                <Link to="/assets/$assetId" params={{ assetId: line.assetId }} className="hover:underline">
                  {code}
                </Link>
              ) : line.kind === "stock" && linkItems.stock ? (
                <Link to="/inventory/$itemId" params={{ itemId: line.stockItemId }} className="hover:underline">
                  {code}
                </Link>
              ) : (
                code
              );
            return (
              <TableRow key={index} className={reason ? "opacity-70" : undefined}>
                <TableCell className="whitespace-normal">
                  <div className="font-medium">{line.name}</div>
                  <div className="font-mono text-xs text-muted-foreground">
                    {codeNode}
                    {(line.kind === "asset" || line.kind === "sale") && line.serial ? ` · SN ${line.serial}` : null}
                    {line.kind === "stock" ? ` · issued ${formatDate(line.issuedAt)}` : null}
                    {line.kind === "sale" ? ` · sold ${formatDay(line.soldDay)}` : null}
                  </div>
                  {line.kind === "sale" ? (
                    <div className="mt-1 text-xs text-muted-foreground">
                      Data wipe: {WIPE_METHOD_LABELS[line.wipeMethod]}
                      {line.wipeConfirmedAt ? " (confirmed)" : ""}
                      {line.wipeCertificateRef ? ` · Cert ${line.wipeCertificateRef}` : ""}
                    </div>
                  ) : null}
                  {reason ? (
                    <ToneBadge tone="bad" className="mt-1">
                      Changed: {reason}
                    </ToneBadge>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {line.quantity}
                  {line.kind === "stock" ? ` ${line.unit}` : null}
                </TableCell>
                <TableCell className="hidden text-right tabular-nums sm:table-cell">{lineValue(line) ?? "—"}</TableCell>
                <TableCell className="hidden whitespace-normal md:table-cell">
                  {line.invoices.length === 0
                    ? "—"
                    : line.invoices.map((invoice) => {
                        const label = invoice.invoiceNumber ?? invoice.vendor ?? "Invoice";
                        return (
                          <div key={invoice.invoiceId} className="text-sm">
                            {linkItems.invoices ? (
                              <Link to="/invoices/$invoiceId" params={{ invoiceId: invoice.invoiceId }} className="hover:underline">
                                {label}
                              </Link>
                            ) : (
                              label
                            )}
                            {invoice.vendor && invoice.invoiceNumber ? (
                              <span className="text-muted-foreground"> · {invoice.vendor}</span>
                            ) : null}
                          </div>
                        );
                      })}
                </TableCell>
              </TableRow>
            );
          })}
          {sum.length > 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell className="text-sm text-muted-foreground">{allSale ? "Sale price" : "Recorded value"}</TableCell>
              <TableCell />
              <TableCell className="text-right font-medium tabular-nums">{sum.join(" + ")}</TableCell>
              <TableCell className="hidden md:table-cell" />
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </TableFrame>
  );
}

/** The signing form: typed name, optional drawing, and the confirm box. Used signed in and from the emailed link. */
export function ReceiptSignForm({
  defaultName,
  onSign,
  onDecline,
  kind = "handoff",
  statement,
  footer,
  declineDescription = "Tell IT what does not match. They can send you a corrected receipt.",
}: {
  defaultName: string;
  onSign: (input: { signerName: string; strokesJson?: string }) => Promise<unknown>;
  onDecline: (reason?: string) => Promise<unknown>;
  kind?: ReceiptKind;
  /** The statement the person agrees to. In person it names the witness and the emailed copy. */
  statement?: string;
  /** Optional small print below the confirmation checkbox. `undefined` uses the default legal note; `null` hides it. */
  footer?: string | null;
  declineDescription?: string;
}) {
  const [signerName, setSignerName] = useState(defaultName);
  const [strokesJson, setStrokesJson] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [declineReason, setDeclineReason] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = confirmed && signerName.trim().length >= 2 && !busy;
  const resolvedStatement = statement ?? receiptStatement(kind, false);
  const resolvedFooter = footer === undefined ? RECEIPT_LEGAL_NOTE : footer;

  async function submit() {
    setBusy(true);
    try {
      await onSign({ signerName, ...(strokesJson ? { strokesJson } : {}) });
      toast.success("Receipt signed");
    } catch (error) {
      toast.error(readConvexError(error, "Could not sign this receipt."));
    } finally {
      setBusy(false);
    }
  }

  async function submitDecline() {
    setBusy(true);
    try {
      await onDecline(declineReason.trim() || undefined);
      setDeclining(false);
      toast.success("Receipt declined. IT has been told.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not decline this receipt."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title={kind === "sale" ? "Sign this sale receipt" : "Sign this receipt"} description={resolvedStatement}>
      <div className="flex flex-col gap-4 rounded-lg border p-4">
        <Field>
          <FieldLabel htmlFor="receipt-signer">Your full name</FieldLabel>
          <Input
            id="receipt-signer"
            autoComplete="name"
            value={signerName}
            onChange={(event) => setSignerName(event.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel>Signature (optional drawing)</FieldLabel>
          <SignaturePad onChange={setStrokesJson} />
          <FieldDescription>Draw with your finger, pen, or mouse. Your typed name is your signature if you skip this.</FieldDescription>
        </Field>
        <CheckField
          id="receipt-confirm"
          checked={confirmed}
          onCheckedChange={setConfirmed}
          label={receiptConfirmText(kind)}
        />
        {resolvedFooter ? <p className="text-xs text-muted-foreground">{resolvedFooter}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => setDeclining(true)}>
            Something is wrong
          </Button>
          <Button type="button" disabled={!ready} onClick={() => void submit()}>
            <FileSignature />
            Sign receipt
          </Button>
        </div>
      </div>
      <Dialog open={declining} onOpenChange={setDeclining}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Decline this receipt</DialogTitle>
            <DialogDescription>{declineDescription}</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="decline-reason">What is wrong? (optional)</FieldLabel>
            <Textarea
              id="decline-reason"
              value={declineReason}
              maxLength={400}
              onChange={(event) => setDeclineReason(event.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeclining(false)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void submitDecline()}>
              Decline receipt
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  );
}

/** Signing while signed in to Nidus as the recipient. */
export function ReceiptSigner({
  receiptId,
  defaultName,
  kind = "handoff",
  statement,
  footer,
}: {
  receiptId: Id<"staffReceipts">;
  defaultName: string;
  kind?: ReceiptKind;
  statement?: string;
  footer?: string | null;
}) {
  const sign = useMutation(api.receipts.sign);
  const decline = useMutation(api.receipts.decline);
  return (
    <ReceiptSignForm
      kind={kind}
      defaultName={defaultName}
      statement={statement}
      footer={footer}
      onSign={(input) => sign({ receiptId, confirmed: true, ...input })}
      onDecline={(reason) => decline({ receiptId, ...(reason ? { reason } : {}) })}
    />
  );
}

type ReceiptSummary = {
  id: string;
  reference: string;
  kind?: ReceiptKind;
  status: ReceiptStatus;
  recipientName: string;
  lineCount: number;
  requestedAt: number;
  signedAt: number | null;
  itemsChanged?: boolean | null;
};

/** A receipts table. `showRecipient` adds the person column on company-wide lists. */
export function ReceiptsTable({
  receipts,
  showRecipient,
  empty,
}: {
  receipts: ReceiptSummary[] | undefined;
  showRecipient: boolean;
  empty: string;
}) {
  const navigate = useNavigate();
  const columns = showRecipient ? 5 : 4;
  return (
    <TableFrame>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Receipt</TableHead>
            {showRecipient ? <TableHead>Recipient</TableHead> : null}
            <TableHead>Status</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Requested</TableHead>
            <TableHead className="w-8" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {receipts === undefined ? <TableMessage colSpan={columns}>Loading…</TableMessage> : null}
          {receipts?.length === 0 ? <TableMessage colSpan={columns}>{empty}</TableMessage> : null}
          {receipts?.map((row) => (
            <TableRow
              key={row.id}
              {...clickableRow(() => void navigate({ to: "/receipts/$receiptId", params: { receiptId: row.id } }))}
            >
              <TableCell>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-medium">{row.reference}</span>
                  {row.kind === "sale" ? <ToneBadge tone="info">{RECEIPT_KIND_LABELS.sale}</ToneBadge> : null}
                </div>
                <div className="text-xs text-muted-foreground">
                  {row.lineCount} {row.lineCount === 1 ? "item" : "items"}
                </div>
              </TableCell>
              {showRecipient ? <TableCell className="whitespace-normal">{row.recipientName}</TableCell> : null}
              <TableCell>
                <ReceiptStatusBadge status={row.status} itemsChanged={row.itemsChanged} />
                {row.signedAt ? <div className="mt-1 text-xs text-muted-foreground">{formatDate(row.signedAt)}</div> : null}
              </TableCell>
              <TableCell className="hidden text-right text-muted-foreground sm:table-cell">{formatDate(row.requestedAt)}</TableCell>
              <TableCell>
                <ChevronRight className="size-4 text-muted-foreground" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableFrame>
  );
}

/** Receipts on a person's page, with "Request receipt" for IT. Pass the account, the directory entry, or both. */
/** Hidden while the receipts module is off (#86). */
export function PersonReceipts(props: Parameters<typeof PersonReceiptsGated>[0]) {
  const on = useFeature("receipts");
  if (!on) return null;
  return <PersonReceiptsGated {...props} />;
}

function PersonReceiptsGated({
  userId,
  personId,
  showCheckoutActions = true,
}: {
  userId?: Id<"users">;
  personId?: Id<"directoryPeople">;
  /** Set false when Check out / Check out kit are already surfaced in the page header. */
  showCheckoutActions?: boolean;
}) {
  const access = useMyAccess();
  const listed = useQuery(api.receipts.forPerson, { ...(userId ? { userId } : {}), ...(personId ? { personId } : {}) });
  const [requesting, setRequesting] = useState(false);
  const [issuingKit, setIssuingKit] = useState(false);
  const [checkingOut, setCheckingOut] = useState(false);
  const permissions = access?.permissions ?? [];
  const canRequest = permissions.some((permission) => permission === "assets.assign" || permission === "inventory.write");
  if (!canRequest && listed?.receipts.length === 0) return null;
  const target = userId ? { userId } : { personId: personId! };
  return (
    <Section
      title="Signed receipts"
      description="Receipts this person signs for what IT handed them: on your device in person, from an emailed link, or signed in."
      actions={
        canRequest ? (
          <div className="flex flex-wrap gap-2">
            {showCheckoutActions ? (
              <>
                <Button type="button" variant="outline" onClick={() => setCheckingOut(true)}>
                  <ShoppingCart />
                  Check out
                </Button>
                <Button type="button" variant="outline" onClick={() => setIssuingKit(true)}>
                  Check out kit
                </Button>
              </>
            ) : null}
            <Button type="button" variant="outline" onClick={() => setRequesting(true)}>
              <FileSignature />
              Request receipt
            </Button>
          </div>
        ) : null
      }
    >
      <ReceiptsTable receipts={listed?.receipts} showRecipient={false} empty="No receipts yet." />
      {requesting ? <RequestReceiptDialog target={target} onClose={() => setRequesting(false)} /> : null}
      {issuingKit ? <KitCheckout target={target} close={() => setIssuingKit(false)} /> : null}
      {checkingOut ? <CheckoutDialog target={target} onClose={() => setCheckingOut(false)} /> : null}
    </Section>
  );
}

function RequestReceiptDialog({
  target,
  onClose,
}: {
  target: { userId: Id<"users"> } | { personId: Id<"directoryPeople"> };
  onClose: () => void;
}) {
  const candidates = useQuery(api.receipts.candidates, target);
  const request = useMutation(api.receipts.request);
  const navigate = useNavigate();
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  // Default: everything not already on a pending or signed receipt.
  const defaults = new Set<string>([
    ...(candidates?.assets ?? []).filter((row) => !row.onReceipt).map((row) => `a:${row.assignmentId}`),
    ...(candidates?.stock ?? []).filter((row) => !row.onReceipt).map((row) => `s:${row.movementId}`),
  ]);
  const selected = picked ?? defaults;
  const toggle = (key: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(key);
    else next.delete(key);
    setPicked(next);
  };

  async function submit(signInPerson: boolean) {
    setBusy(true);
    try {
      const keys = [...selected];
      const created = await request({
        ...target,
        assignmentIds: keys.filter((key) => key.startsWith("a:")).map((key) => key.slice(2) as Id<"custodyAssignments">),
        stockMovementIds: keys.filter((key) => key.startsWith("s:")).map((key) => key.slice(2) as Id<"stockMovements">),
        ...(note.trim() ? { note } : {}),
        ...(signInPerson ? { signInPerson: true } : {}),
      });
      onClose();
      if (created.inPerson) {
        void navigate({ to: "/receipts/$receiptId/sign", params: { receiptId: created.receiptId } });
        return;
      }
      toast.success(created.emailed ? `Receipt ${created.reference} emailed to them` : `Receipt ${created.reference} sent to their inbox`);
      void navigate({ to: "/receipts/$receiptId", params: { receiptId: created.receiptId } });
    } catch (error) {
      toast.error(readConvexError(error, "Could not request the receipt."));
    } finally {
      setBusy(false);
    }
  }

  const empty = candidates && candidates.assets.length === 0 && candidates.stock.length === 0;
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Request a signed receipt</DialogTitle>
          <DialogDescription>
            {candidates?.emailTo
              ? `We email ${candidates.emailTo} a private link to sign. They do not need to sign in.`
              : `${candidates?.recipientName ?? "This person"} has no email address, so they sign from their Nidus inbox.`}{" "}
            If they are with you, choose <strong>Sign on this device</strong> and hand them your phone, tablet or computer
            {candidates?.emailTo ? "; we email them the signed copy" : ""}. Nobody can sign for them.
          </DialogDescription>
        </DialogHeader>
        {candidates === undefined ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {candidates && !candidates.reachable ? <p className="text-sm text-destructive">{candidates.reason}</p> : null}
        {empty ? <p className="text-sm text-muted-foreground">They hold no assets and have no stock issued that you can list.</p> : null}
        {candidates && candidates.assets.length > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Assets they hold</legend>
            {candidates.assets.map((row) => (
              <PickRow
                key={row.assignmentId}
                id={`a:${row.assignmentId}`}
                checked={selected.has(`a:${row.assignmentId}`)}
                onChange={toggle}
                title={row.name}
                detail={`${row.assetTag} · since ${formatDate(row.assignedAt)}`}
                onReceipt={row.onReceipt}
              />
            ))}
          </fieldset>
        ) : null}
        {candidates && candidates.stock.length > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Stock issued to them</legend>
            {candidates.stock.map((row) => (
              <PickRow
                key={row.movementId}
                id={`s:${row.movementId}`}
                checked={selected.has(`s:${row.movementId}`)}
                onChange={toggle}
                title={`${row.quantity} ${row.unit} · ${row.name}`}
                detail={`${row.sku} · issued ${formatDate(row.issuedAt)}`}
                onReceipt={row.onReceipt}
              />
            ))}
          </fieldset>
        ) : null}
        <Field>
          <FieldLabel htmlFor="receipt-note">Note for them (optional)</FieldLabel>
          <Textarea id="receipt-note" value={note} maxLength={400} onChange={(event) => setNote(event.target.value)} />
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy || selected.size === 0 || !candidates?.reachable}
            onClick={() => void submit(true)}
          >
            <TabletSmartphone />
            Sign on this device
          </Button>
          <Button
            type="button"
            disabled={busy || selected.size === 0 || !candidates?.reachable}
            onClick={() => void submit(false)}
          >
            Send for signature ({selected.size})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PickRow({
  id,
  checked,
  onChange,
  title,
  detail,
  onReceipt,
}: {
  id: string;
  checked: boolean;
  onChange: (key: string, on: boolean) => void;
  title: string;
  detail: string;
  onReceipt: { reference: string; status: "pending" | "signed" } | null;
}) {
  const inputId = `pick-${id.replace(":", "-")}`;
  return (
    <div className="flex items-start gap-3 rounded-md border p-2">
      <Checkbox id={inputId} checked={checked} onCheckedChange={(value) => onChange(id, value === true)} className="mt-0.5" />
      <label htmlFor={inputId} className="flex min-w-0 flex-1 flex-col text-sm">
        <span className="font-medium">{title}</span>
        <span className="font-mono text-xs text-muted-foreground">{detail}</span>
        {onReceipt ? (
          <span className="text-xs text-muted-foreground">
            {onReceipt.status === "pending" ? "Waiting for signature on" : "Already signed on"} {onReceipt.reference}
          </span>
        ) : null}
      </label>
    </div>
  );
}

/** Dashboard prompt for the signed-in person's receipts that wait for them. */
export function PendingReceiptsPrompt({ receipts }: { receipts: ReceiptSummary[] }) {
  const pending = receipts.filter((row) => row.status === "pending");
  if (pending.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-4">
      <div className="flex items-center gap-2">
        <FileSignature className="size-4" />
        <h2 className="text-base font-semibold">
          {pending.length === 1 ? "A receipt is waiting for your signature" : `${pending.length} receipts are waiting for your signature`}
        </h2>
      </div>
      <ul className="flex flex-col gap-1 text-sm">
        {pending.map((row) => (
          <li key={row.id}>
            <Link to="/receipts/$receiptId" params={{ receiptId: row.id }} className="font-medium underline-offset-4 hover:underline">
              {row.kind === "sale" ? "Sale receipt" : "Receipt"} <span className="font-mono">{row.reference}</span>
            </Link>{" "}
            <span className="text-muted-foreground">
              · {row.lineCount} {row.lineCount === 1 ? "item" : "items"} · sent {formatDate(row.requestedAt)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// --- Checkout cart -----------------------------------------------------------------

/** `available`: what the chosen location holds, reported by its row. Undefined until the balances load. */
type CartStock = {
  stockItemId: string;
  sku: string;
  name: string;
  unit: string;
  quantity: string;
  fromLocationId: string;
  available?: number;
};

/** A whole number of at least 1, or null. The location's balance is checked in CartStockRow and again by the server. */
function cartQuantity(quantityText: string) {
  const quantity = Number(quantityText);
  return Number.isInteger(quantity) && quantity >= 1 ? quantity : null;
}

/**
 * Assets and stock for one person in one cart. Check out assigns the assets,
 * issues the stock, and sends one receipt for all of it. Hidden while the
 * receipts module is off (#86), like the request dialog.
 */
export function CheckoutDialog({
  target,
  onClose,
}: {
  target: { userId: Id<"users"> } | { personId: Id<"directoryPeople"> };
  onClose: () => void;
}) {
  const access = useMyAccess();
  const permissions = access?.permissions ?? [];
  const canAssets = permissions.includes("assets.assign") && permissions.includes("assets.read");
  const canStock = permissions.includes("inventory.write") && permissions.includes("inventory.read");
  const recipient = useQuery(api.receipts.candidates, target);
  const assetRows = useQuery(api.assets.list, canAssets ? {} : "skip");
  const stockRows = useQuery(api.stock.list, canStock ? {} : "skip");
  const checkout = useMutation(api.receipts.checkout);
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [assetCart, setAssetCart] = useState<Map<string, string>>(new Map());
  const [stockCart, setStockCart] = useState<Map<string, CartStock>>(new Map());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const needle = search.trim().toLowerCase();
  const matches = (...values: Array<string | null | undefined>) =>
    needle === "" || values.some((value) => value?.toLowerCase().includes(needle));
  // Only assets nobody holds and that are in stock can be handed out.
  const freeAssets = (assetRows?.assets ?? []).filter(
    (row) =>
      row.status === "in_stock" &&
      !row.assigneeId &&
      !row.assigneePersonId &&
      matches(row.assetTag, row.name, row.make, row.model),
  );
  const stockItems = (stockRows?.items ?? []).filter((row) => row.onHand > 0 && matches(row.sku, row.name));

  const toggleAsset = (id: string, label: string, on: boolean) => {
    setAssetCart((prev) => {
      const next = new Map(prev);
      if (on) next.set(id, label);
      else next.delete(id);
      return next;
    });
  };
  const toggleStock = (row: { id: string; sku: string; name: string; unit: string }, on: boolean) => {
    setStockCart((prev) => {
      const next = new Map(prev);
      if (on) next.set(row.id, { stockItemId: row.id, sku: row.sku, name: row.name, unit: row.unit, quantity: "1", fromLocationId: "" });
      else next.delete(row.id);
      return next;
    });
  };
  // Stable, so the cart rows' effects do not re-run on every render. Skips no-op updates.
  const patchStock = useCallback((stockItemId: string, patch: Partial<CartStock>) => {
    setStockCart((prev) => {
      const current = prev.get(stockItemId);
      if (!current) return prev;
      const changed = (Object.keys(patch) as Array<keyof CartStock>).some((key) => current[key] !== patch[key]);
      if (!changed) return prev;
      const next = new Map(prev);
      next.set(stockItemId, { ...current, ...patch });
      return next;
    });
  }, []);

  const itemCount = assetCart.size + stockCart.size;
  const stockLines = [...stockCart.values()];
  // A stock line is ready when it has a location, a whole quantity, and that location holds at least that much.
  const stockReady = stockLines.every((line) => {
    const quantity = cartQuantity(line.quantity);
    return line.fromLocationId !== "" && quantity !== null && line.available !== undefined && quantity <= line.available;
  });

  async function submit(signInPerson: boolean) {
    setBusy(true);
    try {
      const created = await checkout({
        ...target,
        assetIds: [...assetCart.keys()] as Id<"assets">[],
        stock: stockLines.map((line) => ({
          stockItemId: line.stockItemId as Id<"stockItems">,
          fromLocationId: line.fromLocationId as Id<"locations">,
          quantity: Number(line.quantity),
        })),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(signInPerson ? { signInPerson: true } : {}),
      });
      onClose();
      if (created.inPerson) {
        void navigate({ to: "/receipts/$receiptId/sign", params: { receiptId: created.receiptId } });
        return;
      }
      toast.success(created.emailed ? `Receipt ${created.reference} emailed to them` : `Receipt ${created.reference} sent to their inbox`);
      void navigate({ to: "/receipts/$receiptId", params: { receiptId: created.receiptId } });
    } catch (error) {
      toast.error(readConvexError(error, "Could not check out the cart. Nothing was assigned or issued."));
    } finally {
      setBusy(false);
    }
  }

  const nothingToPick = assetRows !== undefined && stockRows !== undefined && freeAssets.length === 0 && stockItems.length === 0 && needle === "";
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Check out to {recipient?.recipientName ?? "this person"}</DialogTitle>
          <DialogDescription>
            Pick assets and stock for them. Check out assigns the assets, issues the stock, and sends one receipt to sign
            {recipient?.emailTo ? ` to ${recipient.emailTo}` : " to their Nidus inbox"}, or lets them sign on this device now. Nothing is changed unless the whole cart goes through.
          </DialogDescription>
        </DialogHeader>
        {recipient && !recipient.reachable ? <p className="text-sm text-destructive">{recipient.reason}</p> : null}

        <Field>
          <FieldLabel htmlFor="checkout-search">Find an asset or stock item</FieldLabel>
          <Input id="checkout-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Tag, name, SKU" />
        </Field>

        {canAssets ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Assets in stock</legend>
            {assetRows === undefined ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
            {assetRows && freeAssets.length === 0 ? <p className="text-sm text-muted-foreground">No free assets match.</p> : null}
            {freeAssets.map((row) => (
              <PickRow
                key={row.id}
                id={`ca:${row.id}`}
                checked={assetCart.has(row.id)}
                onChange={(_key, on) => toggleAsset(row.id, `${row.assetTag} ${row.name}`, on)}
                title={row.name}
                detail={`${row.assetTag}${row.locationName ? ` · ${row.locationName}` : ""}`}
                onReceipt={null}
              />
            ))}
          </fieldset>
        ) : null}

        {canStock ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Stock on hand</legend>
            {stockRows === undefined ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
            {stockRows && stockItems.length === 0 ? <p className="text-sm text-muted-foreground">No stock on hand matches.</p> : null}
            {stockItems.map((row) => (
              <PickRow
                key={row.id}
                id={`cs:${row.id}`}
                checked={stockCart.has(row.id)}
                onChange={(_key, on) => toggleStock({ id: row.id, sku: row.sku, name: row.name, unit: row.unit }, on)}
                title={row.name}
                detail={`${row.sku} · ${row.onHand} ${row.unit} on hand`}
                onReceipt={null}
              />
            ))}
          </fieldset>
        ) : null}

        {nothingToPick ? <p className="text-sm text-muted-foreground">Nothing is free to hand out right now.</p> : null}

        <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3">
          <div className="text-sm font-medium">Cart ({itemCount})</div>
          {itemCount === 0 ? <p className="text-sm text-muted-foreground">Add assets or stock above.</p> : null}
          {[...assetCart].map(([id, label]) => (
            <div key={id} className="flex items-center justify-between gap-2 text-sm">
              <span>{label}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => toggleAsset(id, label, false)}>
                Remove
              </Button>
            </div>
          ))}
          {stockLines.map((line) => (
            <CartStockRow
              key={line.stockItemId}
              line={line}
              onPatch={patchStock}
              onRemove={() => toggleStock({ id: line.stockItemId, sku: line.sku, name: line.name, unit: line.unit }, false)}
            />
          ))}
        </div>

        <Field>
          <FieldLabel htmlFor="checkout-note">Note for them (optional)</FieldLabel>
          <Textarea id="checkout-note" value={note} maxLength={400} onChange={(event) => setNote(event.target.value)} />
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy || itemCount === 0 || !stockReady || !recipient?.reachable}
            onClick={() => void submit(true)}
          >
            <TabletSmartphone />
            Check out and sign here
          </Button>
          <Button
            type="button"
            disabled={busy || itemCount === 0 || !stockReady || !recipient?.reachable}
            onClick={() => void submit(false)}
          >
            <ShoppingCart />
            Check out and send receipt ({itemCount})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One stock line in the cart: quantity and the location it leaves from. Reads that location's balance. */
function CartStockRow({
  line,
  onPatch,
  onRemove,
}: {
  line: CartStock;
  onPatch: (stockItemId: string, patch: Partial<CartStock>) => void;
  onRemove: () => void;
}) {
  const onChange = (patch: Partial<CartStock>) => onPatch(line.stockItemId, patch);
  const detail = useQuery(api.stock.get, { stockItemId: line.stockItemId as Id<"stockItems"> });
  const balances = (detail?.balances ?? []).filter((row) => row.quantity > 0);
  const locationOptions = balances.map((row) => ({
    id: row.locationId,
    name: row.locationName ?? "Unknown location",
    detail: `${row.quantity} on hand`,
  }));
  const available = balances.find((row) => row.locationId === line.fromLocationId)?.quantity;

  // Start from the location holding the most, once the balances load.
  const largestLocation = balances.reduce<string | null>((best, row) => {
    const current = balances.find((entry) => entry.locationId === best);
    return !current || row.quantity > current.quantity ? row.locationId : best;
  }, null);
  useEffect(() => {
    if (line.fromLocationId === "" && largestLocation) onPatch(line.stockItemId, { fromLocationId: largestLocation });
  }, [line.stockItemId, line.fromLocationId, largestLocation, onPatch]);
  // Tell the dialog what this location holds, so Check out waits for a line that fits.
  useEffect(() => {
    onPatch(line.stockItemId, { available });
  }, [line.stockItemId, available, onPatch]);

  const quantity = cartQuantity(line.quantity);
  const invalid = line.fromLocationId !== "" && (quantity === null || available === undefined || quantity > available);
  return (
    <div className="grid gap-2 rounded-md border bg-background p-2 sm:grid-cols-[1fr_6rem_1fr_auto] sm:items-end">
      <div className="min-w-0 text-sm">
        <div className="font-medium">{line.name}</div>
        <div className="font-mono text-xs text-muted-foreground">{line.sku}</div>
      </div>
      <Field>
        <FieldLabel htmlFor={`cart-qty-${line.stockItemId}`}>Qty ({line.unit})</FieldLabel>
        <Input
          id={`cart-qty-${line.stockItemId}`}
          inputMode="numeric"
          value={line.quantity}
          onChange={(event) => onChange({ quantity: event.target.value })}
          aria-invalid={invalid}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`cart-from-${line.stockItemId}`}>From</FieldLabel>
        <LocationCombobox
          id={`cart-from-${line.stockItemId}`}
          value={line.fromLocationId}
          onValueChange={(value) => onChange({ fromLocationId: value })}
          locations={locationOptions}
          loading={detail === undefined}
          placeholder={balances.length === 0 ? "Nothing on hand" : "Pick a location"}
        />
        {invalid ? (
          <FieldDescription className="text-destructive">
            {available === undefined ? "Pick a location with stock." : `Enter 1 to ${available}, what this location holds.`}
          </FieldDescription>
        ) : null}
      </Field>
      <Button type="button" variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove ${line.name}`}>
        Remove
      </Button>
    </div>
  );
}

// --- Signed PDF ----------------------------------------------------------------------

/** Saves a base64 PDF from the server as a file. Works in phone and tablet browsers too. */
export function saveBase64Pdf(filename: string, base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** "Download PDF" for a signed receipt: the recipient, or anyone who reads custody history. */
export function DownloadReceiptPdfButton({
  receiptId,
  variant = "outline",
  label = "Download PDF",
}: {
  receiptId: Id<"staffReceipts">;
  variant?: "outline" | "default";
  label?: string;
}) {
  const download = useAction(api.receipts.downloadSignedPdf);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const file = await download({ receiptId });
      saveBase64Pdf(file.filename, file.base64);
    } catch (error) {
      toast.error(readConvexError(error, "Could not make the PDF."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button type="button" variant={variant} disabled={busy} onClick={() => void run()}>
      <Download />
      {busy ? "Preparing…" : label}
    </Button>
  );
}

/**
 * Email the signed PDF to someone: search the people and directory list (the
 * server looks up their address), or type any address.
 */
export function SendReceiptCopyDialog({
  receiptId,
  reference,
  onClose,
}: {
  receiptId: Id<"staffReceipts">;
  reference: string;
  onClose: () => void;
}) {
  const send = useMutation(api.receipts.sendSignedCopyTo);
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const typed = email.trim();
  const ready = (person !== null || /^[^\s@]+@[^\s@]+$/.test(typed)) && !busy;

  async function submit() {
    setBusy(true);
    try {
      const sent = await send({
        receiptId,
        ...(person
          ? person.userId
            ? { userId: person.userId }
            : { personId: person.personId! }
          : { email: typed }),
      });
      toast.success(`Signed copy on its way to ${sent.name ? `${sent.name} (${sent.to})` : sent.to}`);
      onClose();
    } catch (error) {
      toast.error(readConvexError(error, "Could not send the copy."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send a copy of receipt {reference}</DialogTitle>
          <DialogDescription>
            The signed PDF is emailed as an attachment. Pick someone from your people and directory, or type any email address.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="copy-person">Person</FieldLabel>
          <PersonPicker
            id="copy-person"
            value={person}
            placeholder="Search name or email"
            onChange={(picked) => {
              setPerson(picked);
              setEmail("");
            }}
          />
          <FieldDescription>Their email address on file is used.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="copy-email">Or an email address</FieldLabel>
          <Input
            id="copy-email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="name@example.com"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (event.target.value) setPerson(null);
            }}
          />
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={!ready} onClick={() => void submit()}>
            <Send />
            Send copy
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
