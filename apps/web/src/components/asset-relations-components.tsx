import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  ASSET_RELATION_KINDS,
  ASSET_RELATION_LABELS,
  readConvexError,
  type AssetRelationKind,
} from "@itam/shared";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, CheckCircle2, Cpu, GitBranch, MoveRight, Plus, Unlink } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { LocationPicker } from "~/components/catalog-pickers";
import { ItemSearchPicker, type ItemHit } from "~/components/item-search-picker";
import { OptionSelect } from "~/components/option-select";
import { Section, TableFrame, TableMessage, formatDate } from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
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
import { useFeature } from "~/lib/features";

/**
 * Asset detail panel showing:
 * - Downstream impact alert if other active assets depend on this asset
 * - Parent/child & dependency asset relationships (link, unlink, move children with parent)
 * - Installed internal hardware components (install from catalog, remove back to spares)
 * - Applicable preventive maintenance schedules (complete now)
 */
export function AssetRelationsAndComponents({
  assetId,
  assetArchived,
}: {
  assetId: Id<"assets">;
  assetArchived: boolean;
}) {
  const maintenanceOn = useFeature("maintenance");
  const relations = useQuery(api.assetRelations.forAsset, { assetId });
  const installed = useQuery(api.assetComponents.forAsset, { assetId });
  const componentCatalog = useQuery(api.assetComponents.list, { includeArchived: false });
  const pmData = useQuery(api.preventiveMaintenance.forAsset, maintenanceOn ? { assetId } : "skip");
  const locations = useQuery(api.locations.list, {});

  const linkRelation = useMutation(api.assetRelations.link);
  const unlinkRelation = useMutation(api.assetRelations.unlink);
  const moveChildren = useMutation(api.assetRelations.moveChildrenWithParent);
  const installComponent = useMutation(api.assetComponents.install);
  const removeComponent = useMutation(api.assetComponents.remove);
  const completePm = useMutation(api.preventiveMaintenance.completeNow);

  const [linkOpen, setLinkOpen] = useState(false);
  const [linkDirection, setLinkDirection] = useState<"outgoing" | "incoming">("outgoing");
  const [linkKind, setLinkKind] = useState<AssetRelationKind>("parent_of");
  const [linkPeer, setLinkPeer] = useState<ItemHit | null>(null);
  const [linkNote, setLinkNote] = useState("");
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveLocationId, setMoveLocationId] = useState("");
  const [installOpen, setInstallOpen] = useState(false);
  const [pickCompId, setPickCompId] = useState("");
  const [compQty, setCompQty] = useState("1");
  const [compSerial, setCompSerial] = useState("");
  const [compNote, setCompNote] = useState("");
  const [busy, setBusy] = useState(false);

  const availableComponents = (componentCatalog?.items ?? []).filter((c) => !c.isArchived && c.availableQty > 0);
  const hasChildren = (relations?.outgoing ?? []).some((r) => r.kind === "parent_of" || r.kind === "attached_to");

  return (
    <div className="flex flex-col gap-6">
      {relations && relations.downstreamImpact.length > 0 ? (
        <Alert>
          <AlertTriangle className="size-4" />
          <AlertTitle>
            Downstream impact: {relations.downstreamImpact.length} active asset
            {relations.downstreamImpact.length === 1 ? "" : "s"} depend on this device
          </AlertTitle>
          <AlertDescription className="flex flex-wrap gap-x-3 gap-y-1">
            <span>Taking this asset offline affects:</span>
            {relations.downstreamImpact.slice(0, 8).map((dep) => (
              <Link
                key={dep.id}
                to="/assets/$assetId"
                params={{ assetId: dep.id }}
                className="font-mono text-xs font-medium text-primary hover:underline"
              >
                {dep.assetTag} ({dep.name})
              </Link>
            ))}
            {relations.downstreamImpact.length > 8 ? (
              <span>and {relations.downstreamImpact.length - 8} more.</span>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <Section
        title="Relationships & hierarchy"
        description="Link racks, switches, docks, UPS power sources, and dependent devices."
        actions={
          relations?.canManage && !assetArchived ? (
            <div className="flex flex-wrap gap-2">
              {hasChildren ? (
                <Button type="button" size="sm" variant="outline" onClick={() => setMoveOpen(true)}>
                  <MoveRight />
                  Move children
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="outline" onClick={() => setLinkOpen(true)}>
                <GitBranch />
                Link asset
              </Button>
            </div>
          ) : null
        }
      >
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Relationship</TableHead>
                <TableHead>Related asset</TableHead>
                <TableHead className="hidden sm:table-cell">Note</TableHead>
                {relations?.canManage ? <TableHead className="text-right">Action</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {!relations ? (
                <TableMessage colSpan={relations === undefined ? 3 : 4}>Loading relationships…</TableMessage>
              ) : relations.outgoing.length === 0 && relations.incoming.length === 0 ? (
                <TableMessage colSpan={relations.canManage ? 4 : 3}>No linked assets yet.</TableMessage>
              ) : (
                [
                  ...relations.outgoing.map((r) => ({ ...r, key: `out:${r.id}` })),
                  ...relations.incoming.map((r) => ({ ...r, key: `in:${r.id}` })),
                ].map((row) => (
                  <TableRow key={row.key}>
                    <TableCell className="text-sm font-medium">{row.label}</TableCell>
                    <TableCell>
                      <Link
                        to="/assets/$assetId"
                        params={{ assetId: row.peer.id }}
                        className="font-medium text-primary hover:underline"
                      >
                        <span className="font-mono text-xs">{row.peer.assetTag}</span> · {row.peer.name}
                      </Link>
                    </TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">
                      {row.note ?? "—"}
                    </TableCell>
                    {relations.canManage ? (
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            void unlinkRelation({ relationId: row.id })
                              .then(() => toast.success("Relationship removed."))
                              .catch((e: unknown) => toast.error(readConvexError(e, "Could not unlink asset.")));
                          }}
                        >
                          <Unlink />
                          Unlink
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

      <Section
        title="Installed components"
        description="RAM, drives, optics, and internal upgrades installed in this asset."
        actions={
          installed?.canManage && !assetArchived ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setInstallOpen(true)}>
              <Cpu />
              Install component
            </Button>
          ) : null
        }
      >
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Component</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="hidden sm:table-cell">Serial / Note</TableHead>
                <TableHead className="hidden md:table-cell">Installed</TableHead>
                {installed?.canManage ? <TableHead className="text-right">Action</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {!installed ? (
                <TableMessage colSpan={4}>Loading components…</TableMessage>
              ) : installed.installed.length === 0 ? (
                <TableMessage colSpan={installed.canManage ? 5 : 4}>No internal components installed.</TableMessage>
              ) : (
                installed.installed.map((item) => (
                  <TableRow key={item.assignmentId}>
                    <TableCell>
                      <Link
                        to="/components/$componentId"
                        params={{ componentId: item.componentId }}
                        className="font-medium text-primary hover:underline"
                      >
                        {item.name}
                      </Link>
                      <div className="text-xs text-muted-foreground">
                        {[item.categoryLabel, item.partNumber].filter(Boolean).join(" · ")}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{item.quantity}</TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground sm:table-cell">
                      {[item.serialNumber ? `S/N ${item.serialNumber}` : null, item.note].filter(Boolean).join(" · ") || "—"}
                    </TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                      {formatDate(item.installedAt)}
                    </TableCell>
                    {installed.canManage ? (
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            void removeComponent({ assignmentId: item.assignmentId })
                              .then(() => toast.success("Component returned to spare stock."))
                              .catch((e: unknown) => toast.error(readConvexError(e, "Could not remove component.")));
                          }}
                        >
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

      {maintenanceOn && pmData && pmData.schedules.length > 0 ? (
        <Section
          title="Preventive maintenance schedules"
          description={
            pmData.loanerBlocked
              ? `Loaner bookings are paused until "${pmData.loanerBlockTitle}" is completed.`
              : "Recurring inspections and servicing that apply to this asset."
          }
        >
          <div className="flex flex-col gap-2">
            {pmData.schedules.map((sched) => (
              <div key={sched.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    <span>{sched.title}</span>
                    {sched.overdue ? (
                      <ToneBadge tone="bad">Overdue · {sched.nextDueDay}</ToneBadge>
                    ) : sched.dueSoon ? (
                      <ToneBadge tone="warn">Due soon · {sched.nextDueDay}</ToneBadge>
                    ) : (
                      <ToneBadge tone="good">Next due {sched.nextDueDay}</ToneBadge>
                    )}
                    {sched.targetType === "category" ? <ToneBadge tone="neutral">Category rule</ToneBadge> : null}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Every {sched.intervalValue} {sched.intervalUnit}
                    {sched.checklistSteps.length > 0 ? ` · ${sched.checklistSteps.length} checklist steps` : ""}
                  </div>
                </div>
                {pmData.canManage && sched.isActive ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void completePm({ scheduleId: sched.id, assetId })
                        .then((res) => toast.success(`Completed. Next due ${res.nextDueDay}.`))
                        .catch((e: unknown) => toast.error(readConvexError(e, "Could not complete maintenance.")));
                    }}
                  >
                    <CheckCircle2 />
                    Complete now
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Dialog open={linkOpen} onOpenChange={setLinkOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Link related asset</DialogTitle>
            <DialogDescription>Connect parent/child hardware, power feeds, network uplinks, or dependencies.</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!linkPeer) return;
              setBusy(true);
              const peerId = linkPeer.id as Id<"assets">;
              void linkRelation({
                sourceAssetId: linkDirection === "outgoing" ? assetId : peerId,
                targetAssetId: linkDirection === "outgoing" ? peerId : assetId,
                kind: linkKind,
                note: linkNote.trim() || undefined,
              })
                .then(() => {
                  toast.success("Assets linked.");
                  setLinkOpen(false);
                  setLinkPeer(null);
                  setLinkNote("");
                })
                .catch((err: unknown) => toast.error(readConvexError(err, "Could not link assets.")))
                .finally(() => setBusy(false));
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel>Direction</FieldLabel>
                <OptionSelect
                  value={linkDirection}
                  onValueChange={(v) => setLinkDirection(v as "outgoing" | "incoming")}
                  options={[
                    { value: "outgoing", label: "This asset → other asset" },
                    { value: "incoming", label: "Other asset → this asset" },
                  ]}
                />
              </Field>
              <Field>
                <FieldLabel>Relationship</FieldLabel>
                <OptionSelect
                  value={linkKind}
                  onValueChange={(v) => setLinkKind(v as AssetRelationKind)}
                  options={ASSET_RELATION_KINDS.map((k) => ({ value: k, label: ASSET_RELATION_LABELS[k] }))}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel>Related asset</FieldLabel>
              <ItemSearchPicker
                kind="asset"
                selected={linkPeer}
                clearable
                excludeIds={[assetId]}
                placeholder="Search by tag, serial, or name"
                onPick={setLinkPeer}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="rel-note">Note (optional)</FieldLabel>
              <Input id="rel-note" maxLength={300} value={linkNote} onChange={(e) => setLinkNote(e.target.value)} placeholder="Port 24, U12, PDU Outlet 3…" />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setLinkOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !linkPeer}>
                Link
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={moveOpen} onOpenChange={setMoveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Move children with this asset</DialogTitle>
            <DialogDescription>Transfer this asset and its direct child or docked assets to a new location together.</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!moveLocationId) return;
              setBusy(true);
              void moveChildren({ parentAssetId: assetId, targetLocationId: moveLocationId as Id<"locations"> })
                .then((res) => {
                  toast.success(`Moved ${res.moved} asset${res.moved === 1 ? "" : "s"}.`);
                  setMoveOpen(false);
                })
                .catch((err: unknown) => toast.error(readConvexError(err, "Could not move assets.")))
                .finally(() => setBusy(false));
            }}
          >
            <Field>
              <FieldLabel>Destination location</FieldLabel>
              <LocationPicker
                ariaLabel="Destination location"
                locations={locations?.locations ?? []}
                loading={locations === undefined}
                value={moveLocationId}
                onValueChange={setMoveLocationId}
              />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setMoveOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !moveLocationId}>
                Move together
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={installOpen} onOpenChange={setInstallOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Install component</DialogTitle>
            <DialogDescription>Choose a component with available spare stock.</DialogDescription>
          </DialogHeader>
          {availableComponents.length === 0 ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">No components with spare stock are available yet.</p>
              <Button asChild variant="outline">
                <Link to="/components">
                  <Plus />
                  Add components first
                </Link>
              </Button>
            </div>
          ) : (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                const compId = (pickCompId || availableComponents[0]!.id) as Id<"assetComponents">;
                setBusy(true);
                void installComponent({
                  componentId: compId,
                  assetId,
                  quantity: Number(compQty),
                  serialNumber: compSerial.trim() || undefined,
                  note: compNote.trim() || undefined,
                })
                  .then(() => {
                    toast.success("Component installed.");
                    setInstallOpen(false);
                    setCompQty("1");
                    setCompSerial("");
                    setCompNote("");
                  })
                  .catch((err: unknown) => toast.error(readConvexError(err, "Could not install component.")))
                  .finally(() => setBusy(false));
              }}
            >
              <Field>
                <FieldLabel>Component</FieldLabel>
                <OptionSelect
                  value={pickCompId || availableComponents[0]!.id}
                  onValueChange={setPickCompId}
                  options={availableComponents.map((c) => ({
                    value: c.id,
                    label: `${c.name} (${c.availableQty} avail)`,
                  }))}
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="asset-comp-qty">Quantity</FieldLabel>
                  <Input id="asset-comp-qty" type="number" min={1} required value={compQty} onChange={(e) => setCompQty(e.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="asset-comp-sn">Part serial (optional)</FieldLabel>
                  <Input id="asset-comp-sn" maxLength={80} value={compSerial} onChange={(e) => setCompSerial(e.target.value)} />
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="asset-comp-note">Note (optional)</FieldLabel>
                <Input id="asset-comp-note" maxLength={200} value={compNote} onChange={(e) => setCompNote(e.target.value)} placeholder="Slot / bay…" />
              </Field>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setInstallOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy}>
                  Install
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
