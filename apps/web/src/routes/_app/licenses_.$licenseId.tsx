import { useMyAccess } from "~/components/access-gate";
import { useScoped } from "~/components/scope-notice";
import { RecordFields } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { SAAS_USAGE, SEAT_ACTIVITY, LICENSE_BILLING_LABELS, LICENSE_KIND_LABELS, formatMinor, readConvexError } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { Archive, ArchiveRestore, Pencil, UserPlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { ItemSearchPicker, type ItemHit } from "~/components/item-search-picker";
import { LicenseForm, minorToCostText, type LicenseDraft } from "~/components/license-form";
import { PageSkeleton } from "~/components/loading";
import { DetailList, Page, PageHeader, Section, StatGrid, StatTile, TableFrame, TableMessage, formatWhen } from "~/components/page-kit";
import { PersonPicker, type PickedPerson } from "~/components/person-picker";
import { ModuleOff } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { useFeature } from "~/lib/features";
import { RENEWAL_TONES, renewalText } from "./licenses";

export const Route = createFileRoute("/_app/licenses_/$licenseId")({
  head: () => ({ meta: [{ title: "License · Nidus" }] }),
  component: LicensePage,
});

function LicensePage() {
  const { licenseId } = Route.useParams();
  const on = useFeature("licenses");
  if (on === undefined) return <PageSkeleton variant="detail" label="Loading license…" />;
  if (!on) return <ModuleOff feature="licenses" />;
  return <LicenseDetail key={licenseId} />;
}

function LicenseDetail() {
  const { licenseId } = Route.useParams();
  const id = licenseId as Id<"softwareLicenses">;
  const data = useQuery(api.licenses.get, { licenseId: id });
  const scoped = useScoped();
  const access = useMyAccess();
  const usage = useQuery(api.saas.usage,
    !scoped && access?.permissions.includes("discovery.approve") ? { licenseId: id } : "skip");
  const activity = new Map(usage?.seats.map(seat => [seat.id, seat]));
  const setArchived = useMutation(api.licenses.setArchived);
  const release = useMutation(api.licenses.releaseSeat);
  const [editing, setEditing] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [freeingSeat, setFreeingSeat] = useState<{ id: Id<"licenseSeats">; holderName: string } | null>(null);

  if (data === undefined) return <PageSkeleton variant="detail" label="Loading license…" />;
  const { license, seats, canManage } = data;
  const draft: LicenseDraft = {
    name: license.name,
    vendor: license.vendor ?? "",
    kind: license.kind,
    seats: license.seats === null ? "" : String(license.seats),
    cost: minorToCostText(license.costMinor),
    currency: license.currency ?? "USD",
    billing: license.billing ?? "",
    renewalDay: license.renewalDay ?? "",
    autoRenews: license.autoRenews,
    notes: license.notes ?? "",
  };
  const full = license.seats !== null && license.seatsUsed >= license.seats;

  return (
    <Page>
      <PageHeader
        breadcrumbs={[
          <Link key="licenses" to="/licenses" className="hover:text-foreground hover:underline">
            Licenses
          </Link>,
          license.name,
        ]}
        title={license.name}
        description={[license.vendor, LICENSE_KIND_LABELS[license.kind]].filter(Boolean).join(" · ")}
        actions={
          canManage ? (
            <>
              <Button type="button" variant="outline" onClick={() => setEditing(true)}>
                <Pencil />
                Edit
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  void setArchived({ licenseId: id, archived: !license.isArchived })
                    .then(() => toast.success(license.isArchived ? "License restored." : "License archived."))
                    .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not change the license.")))
                }
              >
                {license.isArchived ? <ArchiveRestore /> : <Archive />}
                {license.isArchived ? "Restore" : "Archive"}
              </Button>
            </>
          ) : null
        }
      />
      <StatGrid>
        <StatTile label="Seats used" value={license.seats === null ? license.seatsUsed : `${license.seatsUsed} / ${license.seats}`} tone={license.overAllocated ? "bad" : undefined} />
        <StatTile label="Seats free" value={license.seatsFree === null ? "Unlimited" : license.seatsFree} tone={license.seatsFree === 0 ? "warn" : undefined} />
        <StatTile
          label={license.autoRenews ? "Renews" : "Ends"}
          value={<ToneBadge tone={RENEWAL_TONES[license.renewalState]}>{renewalText(license.renewalState, license.daysToRenewal, license.renewalDay, license.autoRenews)}</ToneBadge>}
        />
        <StatTile label="Per year" value={license.currency && license.annualCostMinor > 0 ? formatMinor(license.annualCostMinor, license.currency) : "—"} />
      </StatGrid>
      <Section title="Details">
        <DetailList
          items={[
            ["Cost", license.costMinor !== null && license.currency ? `${formatMinor(license.costMinor, license.currency)}${license.billing ? ` · ${LICENSE_BILLING_LABELS[license.billing]}` : ""}` : "—"],
            ["Renews automatically", license.autoRenews ? "Yes" : "No"],
            ["Owner", license.ownerName ?? "—"],
            ["Notes", license.notes ?? "—"],
          ]}
        />
      </Section>
      <Section
        title="Seats"
        description="People and devices that hold a seat. Free a seat when someone leaves or a device is retired."
        actions={
          canManage && !license.isArchived ? (
            <Button type="button" size="sm" disabled={full} onClick={() => setAssigning(true)}>
              <UserPlus />
              {full ? "All seats taken" : "Assign seat"}
            </Button>
          ) : null
        }
      >
        {usage ? (
          <div className="text-sm text-muted-foreground">
            <Link to="/discovery" search={{ view: "saas" }} className="text-primary hover:underline">SaaS apps</Link>
            {" · "}{usage.apps.join(", ")} · {formatWhen(usage.asOf)}
            <p>{usage.warning ?? `${usage.seats.filter(seat => seat.status === "unused").length} potentially unused. ${SAAS_USAGE}`}</p>
          </div>
        ) : null}
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Holder</TableHead>
                <TableHead className="hidden sm:table-cell">Note</TableHead>
                <TableHead className="hidden md:table-cell">Since</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {seats.length === 0 ? (
                <TableMessage colSpan={4}>No seats assigned.</TableMessage>
              ) : (
                seats.map((seat) => {
                  const signal = activity.get(seat.id);
                  return (
                    <TableRow key={seat.id}>
                      <TableCell>
                        {seat.assetId ? (
                          <Link to="/assets/$assetId" params={{ assetId: seat.assetId }} className="text-primary hover:underline">
                            {seat.holderName}
                          </Link>
                        ) : seat.userId ? (
                          <Link to="/people/$userId" params={{ userId: seat.userId }} className="text-primary hover:underline">
                            {seat.holderName}
                          </Link>
                        ) : (
                          seat.holderName
                        )}
                        {signal ? (
                          <div className="mt-1 text-xs text-muted-foreground">
                            <ToneBadge tone={signal.status === "unused" ? "warn" : "muted"}>{SEAT_ACTIVITY[signal.status]}</ToneBadge>
                            {signal.lastUsed ? ` · ${formatWhen(signal.lastUsed)}` : ""}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell text-sm text-muted-foreground">{seat.note ?? "—"}</TableCell>
                      <TableCell className="hidden md:table-cell text-xs text-muted-foreground">{formatWhen(seat.assignedAt)}</TableCell>
                      <TableCell className="text-right">
                        {canManage ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setFreeingSeat({ id: seat.id, holderName: seat.holderName })}
                          >
                            Free seat
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit license</DialogTitle>
          </DialogHeader>
          {editing ? <LicenseForm licenseId={id} initial={draft} onDone={() => setEditing(false)} /> : null}
        </DialogContent>
      </Dialog>
      <Dialog open={assigning} onOpenChange={setAssigning}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Assign a seat</DialogTitle>
            <DialogDescription>Give a seat to a person, or to a device for device-based licenses.</DialogDescription>
          </DialogHeader>
          {assigning ? (
            <AssignSeat
              licenseId={id}
              excludeAssetIds={seats.flatMap((seat) => (seat.assetId ? [seat.assetId] : []))}
              onDone={() => setAssigning(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={freeingSeat !== null}
        onOpenChange={(open) => {
          if (!open) setFreeingSeat(null);
        }}
        destructive
        title="Free this seat?"
        description={freeingSeat ? `Remove ${freeingSeat.holderName} from ${license.name}?` : undefined}
        confirmLabel="Free seat"
        onConfirm={async () => {
          if (!freeingSeat) return;
          try {
            await release({ seatId: freeingSeat.id });
            toast.success("Seat freed.");
            setFreeingSeat(null);
          } catch (caught) {
            toast.error(readConvexError(caught, "Could not free the seat."));
            return false;
          }
        }}
      />
      <RecordFields key={licenseId} kind="softwareLicenses" id={licenseId} />
    </Page>
  );
}

function AssignSeat({
  licenseId,
  excludeAssetIds,
  onDone,
}: {
  licenseId: Id<"softwareLicenses">;
  excludeAssetIds: string[];
  onDone: () => void;
}) {
  const assign = useMutation(api.licenses.assignSeat);
  const [mode, setMode] = useState<"person" | "device">("person");
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [device, setDevice] = useState<ItemHit | null>(null);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const ready = mode === "person" ? person !== null : device !== null;

  async function save() {
    setPending(true);
    try {
      await assign({
        licenseId,
        ...(mode === "person"
          ? { ...(person?.userId ? { userId: person.userId } : {}), ...(person?.personId && !person.userId ? { personId: person.personId } : {}) }
          : { assetId: device!.id as Id<"assets"> }),
        note: note.trim() || undefined,
      });
      toast.success("Seat assigned.");
      onDone();
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not assign the seat."));
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <ToggleGroup type="single" variant="outline" value={mode} onValueChange={(value) => value && setMode(value as "person" | "device")}>
        <ToggleGroupItem value="person">Person</ToggleGroupItem>
        <ToggleGroupItem value="device">Device</ToggleGroupItem>
      </ToggleGroup>
      {mode === "person" ? (
        <Field>
          <FieldLabel htmlFor="seat-person">Person</FieldLabel>
          <PersonPicker id="seat-person" value={person} onChange={setPerson} />
        </Field>
      ) : (
        <Field>
          <FieldLabel htmlFor="seat-device">Device</FieldLabel>
          <ItemSearchPicker id="seat-device" kind="asset" selected={device} onPick={setDevice} excludeIds={excludeAssetIds} placeholder="Search by tag or name" />
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="seat-note">Note</FieldLabel>
        <Input id="seat-note" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional" />
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="button" disabled={!ready || pending} onClick={() => void save()}>
          Assign seat
        </Button>
      </DialogFooter>
    </div>
  );
}
