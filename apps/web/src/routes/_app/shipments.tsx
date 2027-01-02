import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  SHIPMENT_CARRIERS,
  SHIPMENT_CARRIER_LABELS,
  SHIPMENT_DIRECTIONS,
  SHIPMENT_DIRECTION_LABELS,
  SHIPMENT_STATUSES,
  SHIPMENT_STATUS_LABELS,
  readConvexError,
  type ShipmentCarrier,
  type ShipmentDirection,
  type ShipmentStatus,
} from "@itam/shared";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, ExternalLink, Plus, Truck } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ItemSearchPicker, type ItemHit } from "~/components/item-search-picker";
import { TableSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  clickableRow,
  formatDate,
} from "~/components/page-kit";
import { PersonPicker, type PickedPerson } from "~/components/person-picker";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";

export const Route = createFileRoute("/_app/shipments")({
  head: () => ({ meta: [{ title: "Shipments · Nidus" }] }),
  component: ShipmentsPage,
});

export function shipmentStatusTone(status: ShipmentStatus) {
  if (status === "delivered") return "good" as const;
  if (status === "exception") return "bad" as const;
  if (status === "shipped" || status === "in_transit") return "info" as const;
  if (status === "packed" || status === "draft") return "warn" as const;
  return "muted" as const;
}

function ShipmentsPage() {
  const navigate = useNavigate();
  const [direction, setDirection] = useState<string>("");
  const [status, setStatus] = useState<string>("");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);

  const data = useQuery(api.shipments.list, {
    ...(direction ? { direction: direction as ShipmentDirection } : {}),
    ...(status ? { status: status as ShipmentStatus } : {}),
  });

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.shipments ?? []).filter((row) => {
      if (!term) return true;
      return (
        row.recipientName.toLowerCase().includes(term) ||
        (row.trackingNumber ?? "").toLowerCase().includes(term) ||
        row.assetTags.some((t) => t.toLowerCase().includes(term)) ||
        row.carrierLabel.toLowerCase().includes(term) ||
        (row.vendorName ?? "").toLowerCase().includes(term)
      );
    });
  }, [data?.shipments, search]);

  return (
    <Page>
      <PageHeader
        title="Shipments"
        description="Track outbound equipment deployments, vendor RMA shipments, and inbound returns."
        actions={
          data?.canManage ? (
            <Button type="button" onClick={() => setCreating(true)}>
              <Plus />
              New shipment
            </Button>
          ) : null
        }
      />

      {data ? (
        <StatGrid>
          <StatTile label="Open shipments" value={data.summary.open} />
          <StatTile label="In transit" value={data.summary.inTransit} tone={data.summary.inTransit > 0 ? "warn" : undefined} />
          <StatTile label="Delivered" value={data.summary.delivered} tone="good" />
          <StatTile
            label="Exceptions"
            value={data.summary.exception}
            tone={data.summary.exception > 0 ? "bad" : undefined}
          />
        </StatGrid>
      ) : null}

      <Toolbar>
        <SearchInput value={search} onChange={setSearch} placeholder="Search recipient, asset tag, tracking #, or carrier" />
        <FilterSelect
          ariaLabel="Direction"
          value={direction}
          onValueChange={setDirection}
          options={[
            { value: "", label: "All directions" },
            ...SHIPMENT_DIRECTIONS.map((d) => ({ value: d, label: SHIPMENT_DIRECTION_LABELS[d] })),
          ]}
        />
        <FilterSelect
          ariaLabel="Status"
          value={status}
          onValueChange={setStatus}
          options={[
            { value: "", label: "All statuses" },
            ...SHIPMENT_STATUSES.map((s) => ({ value: s, label: SHIPMENT_STATUS_LABELS[s] })),
          ]}
        />
      </Toolbar>

      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Recipient</TableHead>
              <TableHead className="hidden sm:table-cell">Direction</TableHead>
              <TableHead>Contents</TableHead>
              <TableHead>Carrier & tracking</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="hidden md:table-cell">Created</TableHead>
              <TableHead className="w-8" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {data === undefined ? (
              <TableSkeleton colSpan={7} label="Loading shipments…" />
            ) : rows.length === 0 ? (
              <TableMessage colSpan={7}>
                <span className="inline-flex items-center gap-2">
                  <Truck className="size-4 text-muted-foreground" />
                  No shipments match these filters.
                </span>
              </TableMessage>
            ) : (
              rows.map((row) => (
                <TableRow
                  key={row.id}
                  {...clickableRow(
                    () => void navigate({ to: "/shipments/$shipmentId", params: { shipmentId: row.id } }),
                    `Open shipment to ${row.recipientName}`,
                  )}
                >
                  <TableCell>
                    <div className="font-medium">{row.recipientName}</div>
                    {row.recipientEmail ? (
                      <div className="text-xs text-muted-foreground">{row.recipientEmail}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">{row.directionLabel}</TableCell>
                  <TableCell className="text-sm">
                    {row.assetTags.length > 0 ? (
                      <span className="font-mono text-xs">{row.assetTags.slice(0, 3).join(", ")}</span>
                    ) : null}
                    {row.assetTags.length > 3 ? (
                      <span className="text-xs text-muted-foreground"> +{row.assetTags.length - 3}</span>
                    ) : null}
                    {row.stockLineCount > 0 ? (
                      <span className="text-xs text-muted-foreground">
                        {row.assetTags.length > 0 ? " · " : ""}
                        {row.stockLineCount} stock line{row.stockLineCount === 1 ? "" : "s"}
                      </span>
                    ) : null}
                    {row.assetTags.length === 0 && row.stockLineCount === 0 ? "—" : null}
                  </TableCell>
                  <TableCell className="text-sm">
                    <div>{row.carrierLabel}</div>
                    {row.trackingNumber ? (
                      row.resolvedTrackingUrl ? (
                        <a
                          href={row.resolvedTrackingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-xs text-primary hover:underline"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {row.trackingNumber}
                          <ExternalLink className="size-3" />
                        </a>
                      ) : (
                        <span className="font-mono text-xs text-muted-foreground">{row.trackingNumber}</span>
                      )
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <ToneBadge tone={shipmentStatusTone(row.status)}>{row.statusLabel}</ToneBadge>
                  </TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                    {formatDate(row.createdAt)}
                  </TableCell>
                  <TableCell>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </TableFrame>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Create shipment</DialogTitle>
            <DialogDescription>Pack tagged assets or accessories and attach carrier tracking.</DialogDescription>
          </DialogHeader>
          {creating ? (
            <CreateShipmentForm
              onDone={(shipmentId) => {
                setCreating(false);
                if (shipmentId) {
                  void navigate({ to: "/shipments/$shipmentId", params: { shipmentId } });
                }
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function CreateShipmentForm({ onDone }: { onDone: (shipmentId?: Id<"shipments">) => void }) {
  const createShipment = useMutation(api.shipments.create);
  const [direction, setDirection] = useState<ShipmentDirection>("outbound_deployment");
  const [status, setStatus] = useState<"draft" | "packed" | "shipped">("packed");
  const [carrier, setCarrier] = useState<ShipmentCarrier>("ups");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [trackingUrl, setTrackingUrl] = useState("");
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [recipientName, setRecipientName] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [recipientAddress, setRecipientAddress] = useState("");
  const [assets, setAssets] = useState<ItemHit[]>([]);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      const res = await createShipment({
        direction,
        status,
        carrier,
        trackingNumber: trackingNumber.trim() || undefined,
        trackingUrl: trackingUrl.trim() || undefined,
        ...(person?.userId ? { recipientUserId: person.userId } : {}),
        ...(person?.personId ? { recipientPersonId: person.personId } : {}),
        recipientName: recipientName.trim() || person?.displayName || undefined,
        recipientEmail: recipientEmail.trim() || undefined,
        recipientAddress: recipientAddress.trim() || undefined,
        assetIds: assets.map((a) => a.id as Id<"assets">),
        notes: notes.trim() || undefined,
      });
      toast.success("Shipment created.");
      onDone(res.shipmentId);
    } catch (error) {
      toast.error(readConvexError(error, "Could not create shipment."));
      setBusy(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field>
          <FieldLabel>Direction</FieldLabel>
          <OptionSelect
            value={direction}
            onValueChange={(v) => setDirection(v as ShipmentDirection)}
            options={SHIPMENT_DIRECTIONS.map((d) => ({ value: d, label: SHIPMENT_DIRECTION_LABELS[d] }))}
          />
        </Field>
        <Field>
          <FieldLabel>Stage</FieldLabel>
          <OptionSelect
            value={status}
            onValueChange={(v) => setStatus(v as "draft" | "packed" | "shipped")}
            options={[
              { value: "draft", label: "Draft" },
              { value: "packed", label: "Packed" },
              { value: "shipped", label: "Shipped" },
            ]}
          />
        </Field>
        <Field>
          <FieldLabel>Carrier</FieldLabel>
          <OptionSelect
            value={carrier}
            onValueChange={(v) => setCarrier(v as ShipmentCarrier)}
            options={SHIPMENT_CARRIERS.map((c) => ({ value: c, label: SHIPMENT_CARRIER_LABELS[c] }))}
          />
        </Field>
      </div>

      <Field>
        <FieldLabel>Recipient (staff member, optional)</FieldLabel>
        <PersonPicker
          value={person}
          clearable
          onChange={(p) => {
            setPerson(p);
            if (p && !recipientName.trim()) setRecipientName(p.displayName);
          }}
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="ship-recipient-name">Recipient name</FieldLabel>
          <Input
            id="ship-recipient-name"
            required={!person}
            maxLength={140}
            value={recipientName}
            onChange={(e) => setRecipientName(e.target.value)}
            placeholder="Alex Rivera or Vendor RMA Depot"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="ship-recipient-email">Recipient email (optional)</FieldLabel>
          <Input
            id="ship-recipient-email"
            type="email"
            maxLength={160}
            value={recipientEmail}
            onChange={(e) => setRecipientEmail(e.target.value)}
          />
        </Field>
      </div>

      <Field>
        <FieldLabel htmlFor="ship-address">Shipping address (optional)</FieldLabel>
        <Input
          id="ship-address"
          maxLength={300}
          value={recipientAddress}
          onChange={(e) => setRecipientAddress(e.target.value)}
          placeholder="123 Main St, Austin, TX 78701"
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="ship-tracking">Tracking number (optional)</FieldLabel>
          <Input
            id="ship-tracking"
            maxLength={120}
            value={trackingNumber}
            onChange={(e) => setTrackingNumber(e.target.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="ship-url">Custom https:// tracking URL (optional)</FieldLabel>
          <Input
            id="ship-url"
            type="url"
            value={trackingUrl}
            onChange={(e) => setTrackingUrl(e.target.value)}
            placeholder="https://..."
          />
        </Field>
      </div>

      <Field>
        <FieldLabel>Assets in box</FieldLabel>
        <ItemSearchPicker
          kind="asset"
          selected={null}
          excludeIds={assets.map((a) => a.id)}
          placeholder="Add assets by tag, serial, or name"
          onPick={(hit) => {
            if (hit) setAssets((prev) => [...prev, hit]);
          }}
        />
        {assets.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {assets.map((a) => (
              <span
                key={a.id}
                className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 text-xs"
              >
                <span className="font-mono font-medium">{a.code}</span>
                <span>{a.name}</span>
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => setAssets((prev) => prev.filter((item) => item.id !== a.id))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
      </Field>

      <Field>
        <FieldLabel htmlFor="ship-notes">Notes (optional)</FieldLabel>
        <Textarea id="ship-notes" rows={2} maxLength={800} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onDone()}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || (!person && !recipientName.trim())}>
          Create shipment
        </Button>
      </DialogFooter>
    </form>
  );
}
