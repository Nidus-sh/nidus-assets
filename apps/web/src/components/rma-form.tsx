import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  RMA_KINDS,
  RMA_KIND_LABELS,
  RMA_OPEN_STATUSES,
  RMA_STATUS_LABELS,
  readConvexError,
  type RmaKind,
  type RmaStatus,
} from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { ItemSearchPicker, type ItemHit } from "~/components/item-search-picker";
import { costToMinor } from "~/components/license-form";
import { OptionSelect } from "~/components/option-select";
import { todayDay } from "~/components/projects-kit";
import { type Tone } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { DialogFooter } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { VendorInput, type VendorOption } from "~/components/vendor-picker";

export const RMA_STATUS_TONES: Record<RmaStatus, Tone> = {
  requested: "warn",
  approved: "info",
  shipped: "info",
  at_vendor: "warn",
  return_shipped: "info",
  closed: "good",
  cancelled: "muted",
};

export function StartRmaForm({
  fixedAssetId,
  assetHeld = false,
  initialVendorName = "",
  initialVendorId,
  initialWarrantyCovered = true,
  contracts = [],
  onDone,
  onCancel,
}: {
  fixedAssetId?: Id<"assets">;
  assetHeld?: boolean;
  initialVendorName?: string;
  initialVendorId?: Id<"vendors">;
  initialWarrantyCovered?: boolean;
  contracts?: ReadonlyArray<{ id: Id<"contracts">; name: string; vendor: string | null }>;
  onDone: (rmaId: Id<"rmaClaims">) => void;
  onCancel?: () => void;
}) {
  const openRma = useMutation(api.rmas.open);
  const vendorOptions = useQuery(api.vendors.options, {});
  const [pickedAsset, setPickedAsset] = useState<ItemHit | null>(null);
  const pickedContext = useQuery(
    api.rmas.forAsset,
    !fixedAssetId && pickedAsset ? { assetId: pickedAsset.id as Id<"assets"> } : "skip",
  );
  const effectiveAssetHeld = fixedAssetId ? assetHeld : (pickedContext?.assetContext.assetHeld ?? false);
  const effectiveRetired = !fixedAssetId && (pickedContext?.assetContext.isRetired ?? false);
  const effectiveContracts = contracts.length > 0 ? contracts : (pickedContext?.contracts ?? []);
  const [vendorName, setVendorName] = useState(initialVendorName);
  const [vendorId, setVendorId] = useState<Id<"vendors"> | undefined>(initialVendorId);
  const [selectedVendor, setSelectedVendor] = useState<VendorOption | null>(null);
  const [kind, setKind] = useState<RmaKind>("warranty_repair");
  const [rmaNumber, setRmaNumber] = useState("");
  const [reason, setReason] = useState("");
  const [issueNotes, setIssueNotes] = useState("");
  const [contractId, setContractId] = useState<string>("");
  const [warrantyCovered, setWarrantyCovered] = useState(initialWarrantyCovered);
  const [expectedReturnDay, setExpectedReturnDay] = useState("");
  const [outboundCarrier, setOutboundCarrier] = useState("");
  const [outboundTracking, setOutboundTracking] = useState("");
  const [markInRepair, setMarkInRepair] = useState(!assetHeld);
  const [pending, setPending] = useState(false);

  const resolvedVendorHint =
    selectedVendor ?? (vendorId ? (vendorOptions ?? []).find((item) => item.id === vendorId) ?? null : null);

  async function submit() {
    const assetId = fixedAssetId ?? (pickedAsset?.id as Id<"assets"> | undefined);
    if (!assetId) {
      toast.error("Choose an asset first.");
      return;
    }
    if (!vendorName.trim() && !vendorId) {
      toast.error("Choose or enter the vendor handling this RMA.");
      return;
    }
    if (!reason.trim()) {
      toast.error("Say why the asset is being returned.");
      return;
    }
    setPending(true);
    try {
      const created = await openRma({
        assetId,
        ...(vendorId ? { vendorId } : {}),
        vendorName: vendorName.trim() || undefined,
        contractId: contractId ? (contractId as Id<"contracts">) : undefined,
        kind,
        rmaNumber: rmaNumber.trim() || undefined,
        reason: reason.trim(),
        issueNotes: issueNotes.trim() || undefined,
        warrantyCovered,
        expectedReturnDay: expectedReturnDay || undefined,
        outboundCarrier: outboundCarrier.trim() || undefined,
        outboundTracking: outboundTracking.trim() || undefined,
        markInRepair: effectiveAssetHeld ? false : markInRepair,
      });
      toast.success("RMA opened.");
      onDone(created.rmaId);
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not open the RMA."));
      setPending(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {!fixedAssetId ? (
        <Field>
          <FieldLabel htmlFor="rma-asset-picker">Asset</FieldLabel>
          <ItemSearchPicker
            id="rma-asset-picker"
            kind="asset"
            selected={pickedAsset}
            clearable
            onPick={(next) => {
              setPickedAsset(next);
              setContractId("");
            }}
            placeholder="Search asset tag, serial, or name"
          />
          {effectiveRetired ? (
            <FieldDescription className="text-destructive">This asset is retired and cannot open an RMA.</FieldDescription>
          ) : null}
        </Field>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="rma-vendor">Vendor</FieldLabel>
          <VendorInput
            id="rma-vendor"
            value={vendorName}
            required
            onChange={(val, id) => {
              setVendorName(val);
              setVendorId(id);
            }}
            onSelectVendor={setSelectedVendor}
            placeholder="Dell, Apple, Cisco…"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="rma-kind">RMA type</FieldLabel>
          <OptionSelect
            id="rma-kind"
            value={kind}
            onValueChange={(value) => setKind(value as RmaKind)}
            options={RMA_KINDS.map((entry) => ({ value: entry, label: RMA_KIND_LABELS[entry] }))}
          />
        </Field>
      </div>

      {resolvedVendorHint && (resolvedVendorHint.rmaPortalUrl || resolvedVendorHint.rmaInstructions) ? (
        <div className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-foreground">
            <span>{resolvedVendorHint.name} RMA policy</span>
            {resolvedVendorHint.rmaPortalUrl ? (
              <a
                href={resolvedVendorHint.rmaPortalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                Open RMA portal
                <ExternalLink className="size-3" />
              </a>
            ) : null}
          </div>
          {resolvedVendorHint.rmaInstructions ? <p className="mt-1 whitespace-pre-wrap">{resolvedVendorHint.rmaInstructions}</p> : null}
        </div>
      ) : null}

      <Field>
        <FieldLabel htmlFor="rma-reason">Reason</FieldLabel>
        <Input
          id="rma-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="Motherboard failure, dead USB-C port, cracked display…"
          required
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="rma-number">RMA / case number</FieldLabel>
          <Input
            id="rma-number"
            value={rmaNumber}
            onChange={(event) => setRmaNumber(event.target.value)}
            placeholder="Leave blank if waiting on vendor"
          />
          <FieldDescription>Adding an RMA number starts the claim in Approved.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="rma-expected">Expected return date</FieldLabel>
          <Input
            id="rma-expected"
            type="date"
            value={expectedReturnDay}
            onChange={(event) => setExpectedReturnDay(event.target.value)}
          />
        </Field>
      </div>

      {effectiveContracts.length > 0 ? (
        <Field>
          <FieldLabel htmlFor="rma-contract">Covering contract (optional)</FieldLabel>
          <OptionSelect
            id="rma-contract"
            value={contractId}
            onValueChange={setContractId}
            options={[
              { value: "", label: "None" },
              ...effectiveContracts.map((c) => ({ value: c.id, label: c.vendor ? `${c.name} (${c.vendor})` : c.name })),
            ]}
          />
        </Field>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="rma-out-carrier">Outbound carrier (optional)</FieldLabel>
          <Input
            id="rma-out-carrier"
            value={outboundCarrier}
            onChange={(event) => setOutboundCarrier(event.target.value)}
            placeholder="UPS, FedEx…"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="rma-out-tracking">Outbound tracking (optional)</FieldLabel>
          <Input
            id="rma-out-tracking"
            value={outboundTracking}
            onChange={(event) => setOutboundTracking(event.target.value)}
          />
        </Field>
      </div>

      <Field>
        <FieldLabel htmlFor="rma-notes">Troubleshooting & notes (optional)</FieldLabel>
        <Textarea
          id="rma-notes"
          rows={2}
          value={issueNotes}
          onChange={(event) => setIssueNotes(event.target.value)}
          placeholder="Diagnostics run, accessories included, case notes…"
        />
      </Field>

      <div className="flex flex-col gap-2">
        <CheckField
          id="rma-warranty"
          label="Covered under warranty or support contract"
          checked={warrantyCovered}
          onCheckedChange={setWarrantyCovered}
        />
        <CheckField
          id="rma-in-repair"
          label={
            effectiveAssetHeld
              ? "Mark asset as In repair (return asset first)"
              : "Mark asset as In repair until this RMA closes"
          }
          checked={effectiveAssetHeld ? false : markInRepair}
          disabled={effectiveAssetHeld}
          onCheckedChange={setMarkInRepair}
        />
      </div>

      <DialogFooter>
        {onCancel ? (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" disabled={pending || effectiveRetired}>
          {pending ? "Opening…" : "Start RMA"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function EditRmaForm({
  rmaId,
  initial,
  onDone,
  onCancel,
}: {
  rmaId: Id<"rmaClaims">;
  initial: {
    vendorName: string;
    vendorId: Id<"vendors"> | null;
    kind: RmaKind;
    status: RmaStatus;
    rmaNumber: string;
    reason: string;
    issueNotes: string;
    warrantyCovered: boolean;
    outboundCarrier: string;
    outboundTracking: string;
    shippedDay: string;
    returnCarrier: string;
    returnTracking: string;
    expectedReturnDay: string;
    replacementSerial: string;
  };
  onDone: () => void;
  onCancel?: () => void;
}) {
  const update = useMutation(api.rmas.update);
  const [vendorName, setVendorName] = useState(initial.vendorName);
  const [vendorId, setVendorId] = useState<Id<"vendors"> | undefined>(initial.vendorId ?? undefined);
  const [kind, setKind] = useState<RmaKind>(initial.kind);
  const [status, setStatus] = useState<RmaStatus>(initial.status);
  const [rmaNumber, setRmaNumber] = useState(initial.rmaNumber);
  const [reason, setReason] = useState(initial.reason);
  const [issueNotes, setIssueNotes] = useState(initial.issueNotes);
  const [warrantyCovered, setWarrantyCovered] = useState(initial.warrantyCovered);
  const [outboundCarrier, setOutboundCarrier] = useState(initial.outboundCarrier);
  const [outboundTracking, setOutboundTracking] = useState(initial.outboundTracking);
  const [shippedDay, setShippedDay] = useState(initial.shippedDay);
  const [returnCarrier, setReturnCarrier] = useState(initial.returnCarrier);
  const [returnTracking, setReturnTracking] = useState(initial.returnTracking);
  const [expectedReturnDay, setExpectedReturnDay] = useState(initial.expectedReturnDay);
  const [replacementSerial, setReplacementSerial] = useState(initial.replacementSerial);
  const [pending, setPending] = useState(false);

  async function save() {
    setPending(true);
    try {
      await update({
        rmaId,
        ...(vendorId ? { vendorId } : {}),
        vendorName: vendorName.trim(),
        kind,
        status,
        rmaNumber: rmaNumber.trim(),
        reason: reason.trim(),
        issueNotes: issueNotes.trim(),
        warrantyCovered,
        outboundCarrier: outboundCarrier.trim(),
        outboundTracking: outboundTracking.trim(),
        shippedDay: shippedDay || "",
        returnCarrier: returnCarrier.trim(),
        returnTracking: returnTracking.trim(),
        expectedReturnDay: expectedReturnDay || "",
        replacementSerial: replacementSerial.trim(),
      });
      toast.success("RMA updated.");
      onDone();
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not update the RMA."));
      setPending(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="edit-rma-vendor">Vendor</FieldLabel>
          <VendorInput
            id="edit-rma-vendor"
            value={vendorName}
            required
            onChange={(val, id) => {
              setVendorName(val);
              setVendorId(id);
            }}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-rma-status">Stage</FieldLabel>
          <OptionSelect
            id="edit-rma-status"
            value={status}
            onValueChange={(value) => setStatus(value as RmaStatus)}
            options={RMA_OPEN_STATUSES.map((entry) => ({ value: entry, label: RMA_STATUS_LABELS[entry] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-rma-kind">Type</FieldLabel>
          <OptionSelect
            id="edit-rma-kind"
            value={kind}
            onValueChange={(value) => setKind(value as RmaKind)}
            options={RMA_KINDS.map((entry) => ({ value: entry, label: RMA_KIND_LABELS[entry] }))}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-rma-number">RMA / case number</FieldLabel>
          <Input id="edit-rma-number" value={rmaNumber} onChange={(event) => setRmaNumber(event.target.value)} />
        </Field>
      </div>

      <Field>
        <FieldLabel htmlFor="edit-rma-reason">Reason</FieldLabel>
        <Input id="edit-rma-reason" value={reason} onChange={(event) => setReason(event.target.value)} required />
      </Field>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="edit-rma-shipped-day">Shipped date</FieldLabel>
          <Input id="edit-rma-shipped-day" type="date" value={shippedDay} onChange={(event) => setShippedDay(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-rma-out-carrier">Outbound carrier</FieldLabel>
          <Input id="edit-rma-out-carrier" value={outboundCarrier} onChange={(event) => setOutboundCarrier(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-rma-out-tracking">Outbound tracking</FieldLabel>
          <Input id="edit-rma-out-tracking" value={outboundTracking} onChange={(event) => setOutboundTracking(event.target.value)} />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="edit-rma-expected">Expected return</FieldLabel>
          <Input id="edit-rma-expected" type="date" value={expectedReturnDay} onChange={(event) => setExpectedReturnDay(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-rma-ret-carrier">Return carrier</FieldLabel>
          <Input id="edit-rma-ret-carrier" value={returnCarrier} onChange={(event) => setReturnCarrier(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="edit-rma-ret-tracking">Return tracking</FieldLabel>
          <Input id="edit-rma-ret-tracking" value={returnTracking} onChange={(event) => setReturnTracking(event.target.value)} />
        </Field>
      </div>

      <Field>
        <FieldLabel htmlFor="edit-rma-rep-serial">Replacement serial number (if swapped)</FieldLabel>
        <Input
          id="edit-rma-rep-serial"
          value={replacementSerial}
          onChange={(event) => setReplacementSerial(event.target.value)}
          placeholder="Optional — can be applied to the asset on close"
        />
      </Field>

      <Field>
        <FieldLabel htmlFor="edit-rma-notes">Notes</FieldLabel>
        <Textarea id="edit-rma-notes" rows={2} value={issueNotes} onChange={(event) => setIssueNotes(event.target.value)} />
      </Field>

      <CheckField
        id="edit-rma-warranty"
        label="Covered under warranty or support contract"
        checked={warrantyCovered}
        onCheckedChange={setWarrantyCovered}
      />

      <DialogFooter>
        {onCancel ? (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save changes"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function CloseRmaForm({
  rmaId,
  initialReplacementSerial = "",
  defaultOutcome = "closed",
  onDone,
  onCancel,
}: {
  rmaId: Id<"rmaClaims">;
  initialReplacementSerial?: string;
  defaultOutcome?: "closed" | "cancelled";
  onDone: () => void;
  onCancel?: () => void;
}) {
  const closeRma = useMutation(api.rmas.close);
  const [outcome, setOutcome] = useState<"closed" | "cancelled">(defaultOutcome);
  const [receivedBackDay, setReceivedBackDay] = useState(todayDay());
  const [resolution, setResolution] = useState("");
  const [replacementSerial, setReplacementSerial] = useState(initialReplacementSerial);
  const [applyReplacementSerial, setApplyReplacementSerial] = useState(Boolean(initialReplacementSerial));
  const [cost, setCost] = useState("");
  const [credit, setCredit] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    try {
      const costMinor = costToMinor(cost);
      const creditMinor = costToMinor(credit);
      const needsCurrency = costMinor !== undefined || creditMinor !== undefined;
      const result = await closeRma({
        rmaId,
        outcome,
        receivedBackDay: outcome === "closed" ? receivedBackDay || undefined : undefined,
        resolution: resolution.trim() || undefined,
        replacementSerial: outcome === "closed" ? replacementSerial.trim() || undefined : undefined,
        applyReplacementSerial: outcome === "closed" && Boolean(replacementSerial.trim()) && applyReplacementSerial,
        costMinor,
        creditMinor,
        currency: needsCurrency ? currency.trim().toUpperCase() : undefined,
      });
      toast.success(
        outcome === "cancelled"
          ? "RMA cancelled."
          : result.replacementSerialApplied
            ? "RMA closed and asset primary serial updated."
            : "RMA closed.",
      );
      onDone();
    } catch (caught) {
      toast.error(readConvexError(caught, caught instanceof Error ? caught.message : "Could not close the RMA."));
      setPending(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="close-rma-outcome">Outcome</FieldLabel>
          <OptionSelect
            id="close-rma-outcome"
            value={outcome}
            onValueChange={(value) => setOutcome(value as "closed" | "cancelled")}
            options={[
              { value: "closed", label: "Completed / Closed" },
              { value: "cancelled", label: "Cancelled" },
            ]}
          />
        </Field>
        {outcome === "closed" ? (
          <Field>
            <FieldLabel htmlFor="close-rma-received">Received back date</FieldLabel>
            <Input
              id="close-rma-received"
              type="date"
              value={receivedBackDay}
              onChange={(event) => setReceivedBackDay(event.target.value)}
            />
          </Field>
        ) : null}
      </div>

      {outcome === "closed" ? (
        <>
          <Field>
            <FieldLabel htmlFor="close-rma-serial">Replacement serial number (if unit was swapped)</FieldLabel>
            <Input
              id="close-rma-serial"
              value={replacementSerial}
              onChange={(event) => {
                setReplacementSerial(event.target.value);
                if (event.target.value.trim() && !replacementSerial.trim()) {
                  setApplyReplacementSerial(true);
                }
              }}
              placeholder="Leave blank if same unit was repaired"
            />
          </Field>
          {replacementSerial.trim() ? (
            <div className="flex flex-col gap-1">
              <CheckField
                id="close-rma-apply-serial"
                label="Update the asset's primary serial number to this replacement serial"
                checked={applyReplacementSerial}
                onCheckedChange={setApplyReplacementSerial}
              />
              <p className="pl-6 text-xs text-muted-foreground">
                The previous serial stays on the asset as a secondary serial for audit history.
              </p>
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-3">
            <Field>
              <FieldLabel htmlFor="close-rma-cost">Fee / repair cost</FieldLabel>
              <Input id="close-rma-cost" inputMode="decimal" value={cost} onChange={(event) => setCost(event.target.value)} placeholder="0.00" />
            </Field>
            <Field>
              <FieldLabel htmlFor="close-rma-credit">Refund / credit</FieldLabel>
              <Input id="close-rma-credit" inputMode="decimal" value={credit} onChange={(event) => setCredit(event.target.value)} placeholder="0.00" />
            </Field>
            <Field>
              <FieldLabel htmlFor="close-rma-currency">Currency</FieldLabel>
              <Input id="close-rma-currency" value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} maxLength={3} />
            </Field>
          </div>
        </>
      ) : null}

      <Field>
        <FieldLabel htmlFor="close-rma-resolution">Resolution notes</FieldLabel>
        <Textarea
          id="close-rma-resolution"
          rows={3}
          value={resolution}
          onChange={(event) => setResolution(event.target.value)}
          placeholder="What the vendor fixed, replaced, or credited…"
        />
      </Field>

      <DialogFooter>
        {onCancel ? (
          <Button type="button" variant="outline" onClick={onCancel}>
            Keep open
          </Button>
        ) : null}
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : outcome === "cancelled" ? "Cancel RMA" : "Close RMA"}
        </Button>
      </DialogFooter>
    </form>
  );
}
