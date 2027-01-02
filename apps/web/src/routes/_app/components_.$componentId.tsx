import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { formatMinor, readConvexError } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Archive, ArchiveRestore, Pencil, Plus, Undo2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ItemSearchPicker, type ItemHit } from "~/components/item-search-picker";
import { PageSkeleton } from "~/components/loading";
import {
  DetailList,
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  formatDate,
} from "~/components/page-kit";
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
import { ComponentForm } from "./components";

export const Route = createFileRoute("/_app/components_/$componentId")({
  head: () => ({ meta: [{ title: "Component · Nidus" }] }),
  component: ComponentDetailPage,
});

function ComponentDetailPage() {
  const { componentId } = Route.useParams();
  const data = useQuery(api.assetComponents.get, { componentId: componentId as Id<"assetComponents"> });
  const setArchived = useMutation(api.assetComponents.setArchived);
  const install = useMutation(api.assetComponents.install);
  const remove = useMutation(api.assetComponents.remove);

  const [editing, setEditing] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [targetAsset, setTargetAsset] = useState<ItemHit | null>(null);
  const [qty, setQty] = useState("1");
  const [serialNumber, setSerialNumber] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  if (data === undefined) return <PageSkeleton variant="detail" label="Loading component…" />;
  const { component, assignments, canManage } = data;
  const activeAssignments = assignments.filter((a) => a.removedAt === null);
  const pastAssignments = assignments.filter((a) => a.removedAt !== null);

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="components" to="/components" className="hover:text-foreground hover:underline">
            Components
          </Link>,
          component.name,
        ]}
        title={component.name}
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <ToneBadge tone="neutral">{component.categoryLabel}</ToneBadge>
            {component.isArchived ? <ToneBadge tone="muted">Archived</ToneBadge> : null}
            {component.partNumber ? <span className="font-mono text-xs">{component.partNumber}</span> : null}
          </span>
        }
        actions={
          canManage ? (
            <>
              {!component.isArchived && component.availableQty > 0 ? (
                <Button type="button" onClick={() => setInstalling(true)}>
                  <Plus />
                  Install into asset
                </Button>
              ) : null}
              <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                <Pencil />
                Edit
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  void setArchived({ componentId: component.id, isArchived: !component.isArchived })
                    .then(() => toast.success(component.isArchived ? "Component restored." : "Component archived."))
                    .catch((e: unknown) => toast.error(readConvexError(e, "Could not update component.")));
                }}
              >
                {component.isArchived ? <ArchiveRestore /> : <Archive />}
                {component.isArchived ? "Restore" : "Archive"}
              </Button>
            </>
          ) : null
        }
      />

      <StatGrid>
        <StatTile label="Total quantity" value={component.totalQty} />
        <StatTile label="Installed" value={component.installedQty} />
        <StatTile
          label="Available"
          value={component.availableQty}
          tone={component.availableQty > 0 ? "good" : "warn"}
        />
        <StatTile
          label="Unit cost"
          value={
            component.unitCostMinor !== null && component.currency
              ? formatMinor(component.unitCostMinor, component.currency)
              : "—"
          }
        />
      </StatGrid>

      <Section title="Details">
        <DetailList
          items={[
            ["Type", component.categoryLabel],
            ["Part number", component.partNumber ? <span className="font-mono">{component.partNumber}</span> : null],
            [
              "Vendor",
              component.vendor ? (
                component.vendorId ? (
                  <Link to="/vendors/$vendorId" params={{ vendorId: component.vendorId }} className="text-primary hover:underline">
                    {component.vendor}
                  </Link>
                ) : (
                  component.vendor
                )
              ) : null,
            ],
            ["Storage location", component.locationName],
            ["Notes", component.notes],
          ]}
        />
      </Section>

      <Section title={`Installed in assets (${activeAssignments.length})`}>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asset</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="hidden sm:table-cell">Serial / Note</TableHead>
                <TableHead className="hidden md:table-cell">Installed</TableHead>
                {canManage ? <TableHead className="text-right">Actions</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {activeAssignments.length === 0 ? (
                <TableMessage colSpan={canManage ? 5 : 4}>No units currently installed in an asset.</TableMessage>
              ) : (
                activeAssignments.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <Link to="/assets/$assetId" params={{ assetId: row.assetId }} className="font-medium text-primary hover:underline">
                        <span className="font-mono text-xs">{row.assetTag}</span> · {row.assetName}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.quantity}</TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">
                      {[row.serialNumber ? `S/N ${row.serialNumber}` : null, row.note].filter(Boolean).join(" · ") || "—"}
                    </TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                      {formatDate(row.installedAt)}
                    </TableCell>
                    {canManage ? (
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            void remove({ assignmentId: row.id })
                              .then(() => toast.success("Component removed and returned to spare stock."))
                              .catch((e: unknown) => toast.error(readConvexError(e, "Could not remove component.")));
                          }}
                        >
                          <Undo2 />
                          Remove
                        </Button>
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>

      {pastAssignments.length > 0 ? (
        <Section title={`Removal history (${pastAssignments.length})`}>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead>Installed</TableHead>
                  <TableHead>Removed</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pastAssignments.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <Link to="/assets/$assetId" params={{ assetId: row.assetId }} className="hover:underline">
                        <span className="font-mono text-xs">{row.assetTag}</span> · {row.assetName}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.quantity}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatDate(row.installedAt)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {row.removedAt ? formatDate(row.removedAt) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableFrame>
        </Section>
      ) : null}

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit component</DialogTitle>
            <DialogDescription>Update quantity, part number, storage location, or unit cost.</DialogDescription>
          </DialogHeader>
          {editing ? <ComponentForm initial={component} onDone={() => setEditing(false)} /> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={installing} onOpenChange={setInstalling}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Install into asset</DialogTitle>
            <DialogDescription>
              {component.availableQty} spare unit{component.availableQty === 1 ? "" : "s"} available.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!targetAsset) return;
              setBusy(true);
              void install({
                componentId: component.id,
                assetId: targetAsset.id as Id<"assets">,
                quantity: Number(qty),
                serialNumber: serialNumber.trim() || undefined,
                note: note.trim() || undefined,
              })
                .then(() => {
                  toast.success(`Installed in ${targetAsset.code}.`);
                  setInstalling(false);
                  setTargetAsset(null);
                  setQty("1");
                  setSerialNumber("");
                  setNote("");
                })
                .catch((err: unknown) => toast.error(readConvexError(err, "Could not install component.")))
                .finally(() => setBusy(false));
            }}
          >
            <Field>
              <FieldLabel>Target asset</FieldLabel>
              <ItemSearchPicker
                kind="asset"
                selected={targetAsset}
                clearable
                placeholder="Search by asset tag, serial, or name"
                onPick={setTargetAsset}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="install-qty">Quantity</FieldLabel>
                <Input
                  id="install-qty"
                  type="number"
                  min={1}
                  max={component.availableQty}
                  required
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="install-sn">Part serial (optional)</FieldLabel>
                <Input id="install-sn" maxLength={80} value={serialNumber} onChange={(e) => setSerialNumber(e.target.value)} />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="install-note">Note (optional)</FieldLabel>
              <Input id="install-note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Slot A1, Bay 2…" />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setInstalling(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !targetAsset}>
                Install
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
