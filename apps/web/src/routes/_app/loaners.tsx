import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { LOAN_STATUS_LABELS, readConvexError } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { CalendarPlus, MonitorSmartphone, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ItemSearchPicker, type ItemHit } from "~/components/item-search-picker";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  Section,
  SortHeader,
  TableFrame,
  TableMessage,
  Toolbar,
  ariaSortFor,
  formatWhen,
  type SortState,
} from "~/components/page-kit";
import { PersonPicker, type PickedPerson } from "~/components/person-picker";
import { ModuleOff } from "~/components/projects-kit";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/loaners")({
  head: () => ({ meta: [{ title: "Loaners · Nidus" }] }),
  component: LoanersPage,
});

function LoanersPage() {
  const on = useFeature("loaners");
  if (on === undefined) return <PageSkeleton variant="list" label="Loading loaners…" />;
  if (!on) return <ModuleOff feature="loaners" />;
  return <Pool />;
}

const STATE_TONES: Record<string, Tone> = { available: "good", reserved: "info", checked_out: "warn", overdue: "bad" };
const STATE_LABELS: Record<string, string> = { available: "Available", reserved: "Reserved now", checked_out: "Checked out", overdue: "Overdue" };

/** `datetime-local` value for a timestamp, in local time. */
export function localInput(ms: number) {
  const date = new Date(ms);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

type LoanerStateFilter = "" | "available" | "reserved" | "checked_out" | "overdue";
type LoanerSortKey = "loaner" | "state" | "next";

function cleanLoanerName(assetTag: string, name: string) {
  const trimmed = name.trim();
  if (!trimmed) return "";
  const escaped = assetTag.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return trimmed.replace(new RegExp(`^${escaped}(?:\\s*[·–—:-]\\s*|\\s+)?`, "i"), "").trim();
}

function Pool() {
  const data = useQuery(api.loaners.pool, {});
  const mine = useQuery(api.loaners.mine, {});
  const cancel = useMutation(api.loaners.cancel);
  const addToPool = useMutation(api.loaners.addToPool);
  const [reserving, setReserving] = useState<{ assetId: Id<"assets">; assetTag: string } | null>(null);
  const [addingLoaner, setAddingLoaner] = useState(false);
  const [pickedAsset, setPickedAsset] = useState<ItemHit | null>(null);
  const [addingBusy, setAddingBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<LoanerStateFilter>("");
  const [sort, setSort] = useState<SortState<LoanerSortKey>>({ key: "loaner", direction: "asc" });

  const loaners = useMemo(() => data?.loaners ?? [], [data?.loaners]);
  const sharedNote = useMemo(() => {
    if (loaners.length < 2) return null;
    const noteCounts = new Map<string, number>();
    for (const loaner of loaners) {
      const trimmed = loaner.notes?.trim();
      if (trimmed) noteCounts.set(trimmed, (noteCounts.get(trimmed) ?? 0) + 1);
    }
    return [...noteCounts.entries()].find(([, count]) => count === loaners.length || count >= 3)?.[0] ?? null;
  }, [loaners]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = loaners
      .filter((loaner) => !statusFilter || loaner.state === statusFilter)
      .filter(
        (loaner) =>
          !term ||
          loaner.assetTag.toLowerCase().includes(term) ||
          loaner.name.toLowerCase().includes(term) ||
          (loaner.current?.borrowerName ?? "").toLowerCase().includes(term) ||
          (loaner.upcoming[0]?.borrowerName ?? "").toLowerCase().includes(term),
      );
    return [...filtered].sort((left, right) => {
      let cmp = 0;
      if (sort.key === "loaner") cmp = left.assetTag.localeCompare(right.assetTag);
      else if (sort.key === "state") cmp = (STATE_LABELS[left.state] ?? left.state).localeCompare(STATE_LABELS[right.state] ?? right.state);
      else cmp = (left.upcoming[0]?.startAt ?? Number.MAX_SAFE_INTEGER) - (right.upcoming[0]?.startAt ?? Number.MAX_SAFE_INTEGER);
      return sort.direction === "asc" ? cmp : -cmp;
    });
  }, [loaners, search, sort.direction, sort.key, statusFilter]);

  async function submitAddLoaner() {
    if (!pickedAsset) return;
    setAddingBusy(true);
    try {
      await addToPool({ assetId: pickedAsset.id as Id<"assets"> });
      toast.success(`${pickedAsset.code} is now a loaner.`);
      setPickedAsset(null);
      setAddingLoaner(false);
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not add it."));
    } finally {
      setAddingBusy(false);
    }
  }

  return (
    <Page>
      <PageHeader
        title="Loaners"
        description="Spare devices people can borrow. Reserve one for when you need it; IT hands it over and checks it back in at the desk."
        actions={
          <>
            {data?.canRunDesk ? (
              <Button asChild variant="outline">
                <Link to="/loaners/desk">
                  <MonitorSmartphone />
                  Desk mode
                </Link>
              </Button>
            ) : null}
            {data?.canManagePool ? (
              <Button type="button" onClick={() => setAddingLoaner(true)}>
                <Plus />
                Add loaner
              </Button>
            ) : null}
          </>
        }
      />
      {mine && mine.loans.length > 0 ? (
        <Section title="Your reservations and loans">
          <ul className="flex flex-col divide-y rounded-lg border bg-card text-sm text-card-foreground">
            {mine.loans.map((loan) => {
              const displayName = cleanLoanerName(loan.assetTag, loan.assetName);
              return (
                <li key={loan.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span>
                    <span className="font-mono">{loan.assetTag}</span>
                    {displayName ? ` · ${displayName}` : ""} · {formatWhen(loan.startAt)} to {formatWhen(loan.endAt)}
                  </span>
                  <span className="flex items-center gap-2">
                    <ToneBadge tone={loan.overdue ? "bad" : loan.status === "checked_out" ? "warn" : "info"}>
                      {loan.overdue ? "Overdue" : LOAN_STATUS_LABELS[loan.status]}
                    </ToneBadge>
                    {loan.status === "reserved" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void cancel({ loanId: loan.id })
                            .then(() => toast.success("Reservation cancelled."))
                            .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not cancel it.")))
                        }
                      >
                        Cancel
                      </Button>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </Section>
      ) : null}
      <Section title="Loaner pool" description={sharedNote ?? undefined}>
        <Toolbar>
          <SearchInput value={search} onChange={setSearch} placeholder="Search tag, name, or borrower" />
          <FilterSelect
            ariaLabel="Status"
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as LoanerStateFilter)}
            options={[
              { value: "", label: "Any status" },
              { value: "available", label: "Available" },
              { value: "reserved", label: "Reserved now" },
              { value: "checked_out", label: "Checked out" },
              { value: "overdue", label: "Overdue" },
            ]}
          />
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={ariaSortFor(sort, "loaner")}>
                  <SortHeader column="loaner" sort={sort} onSort={setSort}>
                    Loaner
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "state")}>
                  <SortHeader column="state" sort={sort} onSort={setSort}>
                    Now
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden md:table-cell" aria-sort={ariaSortFor(sort, "next")}>
                  <SortHeader column="next" sort={sort} onSort={setSort}>
                    Next reservation
                  </SortHeader>
                </TableHead>
                <TableHead className="w-32" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data === undefined ? (
                <TableSkeleton colSpan={4} label="Loading loaners…" />
              ) : visible.length === 0 ? (
                <TableMessage colSpan={4}>
                  {loaners.length === 0
                    ? `No loaners yet.${data.canManagePool ? " Add an asset to the pool." : ""}`
                    : "No loaner matches these filters."}
                </TableMessage>
              ) : (
                visible.map((loaner) => {
                  const subtitle = cleanLoanerName(loaner.assetTag, loaner.name);
                  const rowNote = loaner.notes?.trim() && loaner.notes.trim() !== sharedNote ? loaner.notes.trim() : null;
                  return (
                    <TableRow key={loaner.assetId}>
                      <TableCell>
                        <Link to="/assets/$assetId" params={{ assetId: loaner.assetId }} className="font-mono font-medium text-primary hover:underline">
                          {loaner.assetTag}
                        </Link>
                        {subtitle ? <div className="text-sm">{subtitle}</div> : null}
                        {rowNote ? <div className="text-xs text-muted-foreground">{rowNote}</div> : null}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1.5">
                          <ToneBadge tone={STATE_TONES[loaner.state]}>{STATE_LABELS[loaner.state]}</ToneBadge>
                          {loaner.pmBlocked ? (
                            <ToneBadge tone="bad">Maintenance overdue</ToneBadge>
                          ) : null}
                        </div>
                        {loaner.pmBlocked && loaner.pmBlockTitle ? (
                          <div className="text-xs text-destructive">{loaner.pmBlockTitle}</div>
                        ) : null}
                        {loaner.current ? (
                          <div className="text-xs text-muted-foreground">
                            {loaner.current.borrowerName} · due {formatWhen(loaner.current.endAt)}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="hidden text-sm md:table-cell">
                        {loaner.upcoming[0] ? `${loaner.upcoming[0].borrowerName} · ${formatWhen(loaner.upcoming[0].startAt)}` : "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={loaner.pmBlocked}
                          title={loaner.pmBlocked ? `Paused until "${loaner.pmBlockTitle}" is serviced` : undefined}
                          onClick={() => setReserving({ assetId: loaner.assetId, assetTag: loaner.assetTag })}
                        >
                          <CalendarPlus />
                          Reserve
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </Section>

      <Dialog
        open={addingLoaner}
        onOpenChange={(open) => {
          setAddingLoaner(open);
          if (!open) setPickedAsset(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a loaner</DialogTitle>
            <DialogDescription>Pick an existing asset to make available in the loaner pool.</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="add-loaner-asset">Asset</FieldLabel>
            <ItemSearchPicker
              id="add-loaner-asset"
              kind="asset"
              selected={pickedAsset}
              clearable
              excludeIds={loaners.map((row) => row.assetId)}
              placeholder="Search by asset tag, serial, or name"
              ariaLabel="Add an asset to the loaner pool"
              onPick={setPickedAsset}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAddingLoaner(false)}>
              Cancel
            </Button>
            <Button type="button" disabled={!pickedAsset || addingBusy} onClick={() => void submitAddLoaner()}>
              <Plus />
              Add loaner
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reserving !== null} onOpenChange={(open) => !open && setReserving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reserve {reserving?.assetTag}</DialogTitle>
            <DialogDescription>Pick it up at the IT desk when your time starts.</DialogDescription>
          </DialogHeader>
          {reserving ? <ReserveForm assetId={reserving.assetId} forOthers={data?.canRunDesk ?? false} onDone={() => setReserving(null)} /> : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function ReserveForm({ assetId, forOthers, onDone }: { assetId: Id<"assets">; forOthers: boolean; onDone: () => void }) {
  const reserve = useMutation(api.loaners.reserve);
  const now = Date.now();
  const [start, setStart] = useState(localInput(now + 3_600_000));
  const [end, setEnd] = useState(localInput(now + 25 * 3_600_000));
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const [purpose, setPurpose] = useState("");
  const [pending, setPending] = useState(false);

  async function save() {
    setPending(true);
    try {
      await reserve({
        assetId,
        startAt: new Date(start).getTime(),
        endAt: new Date(end).getTime(),
        ...(person?.userId ? { userId: person.userId } : person?.personId ? { personId: person.personId } : {}),
        purpose: purpose.trim() || undefined,
      });
      toast.success("Reserved.");
      onDone();
    } catch (caught) {
      toast.error(readConvexError(caught, "Could not reserve it."));
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="reserve-start">From</FieldLabel>
          <Input id="reserve-start" type="datetime-local" value={start} onChange={(event) => setStart(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="reserve-end">Until</FieldLabel>
          <Input id="reserve-end" type="datetime-local" value={end} onChange={(event) => setEnd(event.target.value)} />
        </Field>
      </div>
      {forOthers ? (
        <Field>
          <FieldLabel htmlFor="reserve-person">For</FieldLabel>
          <PersonPicker id="reserve-person" value={person} clearable onChange={setPerson} placeholder="Yourself" />
          <FieldDescription>Leave empty to reserve it for yourself.</FieldDescription>
        </Field>
      ) : null}
      <Field>
        <FieldLabel htmlFor="reserve-purpose">What for</FieldLabel>
        <Input id="reserve-purpose" value={purpose} onChange={(event) => setPurpose(event.target.value)} placeholder="Optional" />
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="button" disabled={pending} onClick={() => void save()}>
          <Plus />
          Reserve
        </Button>
      </DialogFooter>
    </div>
  );
}
