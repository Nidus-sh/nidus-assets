import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  SHIPMENT_CARRIERS,
  SHIPMENT_CARRIER_LABELS,
  SHIPMENT_STATUSES,
  SHIPMENT_STATUS_LABELS,
  readConvexError,
  type ShipmentCarrier,
  type ShipmentStatus,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ExternalLink, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import {
  DetailList,
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  formatWhen,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { shipmentStatusTone } from "./shipments";

export const Route = createFileRoute("/_app/shipments_/$shipmentId")({
  head: () => ({ meta: [{ title: "Shipment · Nidus" }] }),
  component: ShipmentDetailPage,
});

function ShipmentDetailPage() {
  const { shipmentId } = Route.useParams();
  const navigate = useNavigate();
  const data = useQuery(api.shipments.get, { shipmentId: shipmentId as Id<"shipments"> });
  const updateStatus = useMutation(api.shipments.updateStatus);
  const removeShipment = useMutation(api.shipments.remove);

  const [status, setStatus] = useState<ShipmentStatus | "">("");
  const [carrier, setCarrier] = useState<ShipmentCarrier | "">("");
  const [trackingNumber, setTrackingNumber] = useState<string | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (data === undefined) return <PageSkeleton variant="detail" label="Loading shipment…" />;
  const { shipment, assets, stockLines, canManage } = data;
  const activeStatus = (status || shipment.status) as ShipmentStatus;
  const activeCarrier = (carrier || shipment.carrier) as ShipmentCarrier;
  const activeTracking = trackingNumber ?? shipment.trackingNumber ?? "";
  const activeNotes = notes ?? shipment.notes ?? "";

  async function saveUpdate() {
    setBusy(true);
    try {
      await updateStatus({
        shipmentId: shipment.id,
        status: activeStatus,
        carrier: activeCarrier,
        trackingNumber: activeTracking,
        notes: activeNotes,
      });
      toast.success(`Shipment marked ${SHIPMENT_STATUS_LABELS[activeStatus]}.`);
    } catch (error) {
      toast.error(readConvexError(error, "Could not update shipment."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="shipments" to="/shipments" className="hover:text-foreground hover:underline">
            Shipments
          </Link>,
          shipment.recipientName,
        ]}
        title={shipment.recipientName}
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <ToneBadge tone={shipmentStatusTone(shipment.status)}>{shipment.statusLabel}</ToneBadge>
            <span>{shipment.directionLabel}</span>
            <span>· {shipment.carrierLabel}</span>
          </span>
        }
        actions={
          <>
            {shipment.resolvedTrackingUrl ? (
              <Button asChild variant="outline">
                <a href={shipment.resolvedTrackingUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink />
                  Track package
                </a>
              </Button>
            ) : null}
            {canManage && (shipment.status === "draft" || shipment.status === "cancelled") ? (
              <ConfirmDialog
                trigger={
                  <Button type="button" variant="outline">
                    <Trash2 />
                    Delete
                  </Button>
                }
                title="Delete shipment?"
                description="This removes the draft or cancelled shipment record."
                confirmLabel="Delete"
                destructive
                onConfirm={async () => {
                  try {
                    await removeShipment({ shipmentId: shipment.id });
                    toast.success("Shipment deleted.");
                    void navigate({ to: "/shipments" });
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not delete shipment."));
                    return false;
                  }
                }}
              />
            ) : null}
          </>
        }
      />

      <StatGrid>
        <StatTile
          label="Status"
          value={shipment.statusLabel}
          tone={
            shipment.status === "delivered"
              ? "good"
              : shipment.status === "exception"
                ? "bad"
                : shipment.status === "draft" || shipment.status === "packed"
                  ? "warn"
                  : undefined
          }
        />
        <StatTile label="Carrier" value={shipment.carrierLabel} />
        <StatTile label="Tagged assets" value={assets.length} />
        <StatTile label="Stock lines" value={stockLines.length} />
      </StatGrid>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex flex-col gap-6">
          <Section title="Shipment details">
            <DetailList
              items={[
                ["Direction", shipment.directionLabel],
                ["Recipient", shipment.recipientName],
                ["Email", shipment.recipientEmail],
                ["Address", shipment.recipientAddress],
                [
                  "Tracking number",
                  shipment.trackingNumber ? <span className="font-mono">{shipment.trackingNumber}</span> : null,
                ],
                [
                  "Vendor",
                  shipment.vendorId && shipment.vendorName ? (
                    <Link to="/vendors/$vendorId" params={{ vendorId: shipment.vendorId }} className="text-primary hover:underline">
                      {shipment.vendorName}
                    </Link>
                  ) : (
                    shipment.vendorName
                  ),
                ],
                [
                  "RMA",
                  shipment.rmaId ? (
                    <Link to="/repairs/rmas/$rmaId" params={{ rmaId: shipment.rmaId }} className="text-primary hover:underline">
                      {shipment.rmaNumber ?? "Open RMA"}
                    </Link>
                  ) : null,
                ],
                ["Shipped", shipment.shippedAt ? formatWhen(shipment.shippedAt) : null],
                ["Delivered", shipment.deliveredAt ? formatWhen(shipment.deliveredAt) : null],
                ["Created by", shipment.createdByName],
                ["Notes", shipment.notes],
              ]}
            />
          </Section>

          <Section title={`Assets (${assets.length})`}>
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Tag</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {assets.length === 0 ? (
                    <TableMessage colSpan={3}>No tagged assets in this shipment.</TableMessage>
                  ) : (
                    assets.map((asset) => (
                      <TableRow key={asset.id}>
                        <TableCell>
                          <Link
                            to="/assets/$assetId"
                            params={{ assetId: asset.id }}
                            className="font-mono text-sm font-medium text-primary hover:underline"
                          >
                            {asset.assetTag}
                          </Link>
                        </TableCell>
                        <TableCell>{asset.name}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{asset.status}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableFrame>
          </Section>

          {stockLines.length > 0 ? (
            <Section title={`Accessories & stock (${stockLines.length})`}>
              <TableFrame>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>SKU</TableHead>
                      <TableHead>Item</TableHead>
                      <TableHead className="text-right">Quantity</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {stockLines.map((line) => (
                      <TableRow key={line.stockItemId}>
                        <TableCell className="font-mono text-xs">{line.sku}</TableCell>
                        <TableCell>
                          <Link
                            to="/inventory/$itemId"
                            params={{ itemId: line.stockItemId }}
                            className="text-primary hover:underline"
                          >
                            {line.name}
                          </Link>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {line.quantity} {line.unit}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableFrame>
            </Section>
          ) : null}
        </div>

        {canManage ? (
          <Section title="Update tracking & stage">
            <form
              className="flex flex-col gap-4 rounded-lg border bg-card p-4"
              onSubmit={(e) => {
                e.preventDefault();
                void saveUpdate();
              }}
            >
              <Field>
                <FieldLabel>Status</FieldLabel>
                <OptionSelect
                  value={activeStatus}
                  onValueChange={(v) => setStatus(v as ShipmentStatus)}
                  options={SHIPMENT_STATUSES.map((s) => ({ value: s, label: SHIPMENT_STATUS_LABELS[s] }))}
                />
              </Field>
              <Field>
                <FieldLabel>Carrier</FieldLabel>
                <OptionSelect
                  value={activeCarrier}
                  onValueChange={(v) => setCarrier(v as ShipmentCarrier)}
                  options={SHIPMENT_CARRIERS.map((c) => ({ value: c, label: SHIPMENT_CARRIER_LABELS[c] }))}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="detail-tracking">Tracking number</FieldLabel>
                <Input
                  id="detail-tracking"
                  maxLength={120}
                  value={activeTracking}
                  onChange={(e) => setTrackingNumber(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="detail-notes">Notes</FieldLabel>
                <Textarea
                  id="detail-notes"
                  rows={3}
                  maxLength={800}
                  value={activeNotes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </Field>
              <Button type="submit" disabled={busy}>
                Save update
              </Button>
            </form>
          </Section>
        ) : null}
      </div>
    </Page>
  );
}
