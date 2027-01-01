import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  DISTANCE_UNIT_LABELS,
  ENTRY_STATUS_LABELS,
  ENTRY_STATUSES,
  formatMinor,
  formatRate,
  mileageRateError,
  parseRateMajor,
  periodDays,
  readConvexError,
  type DistanceUnit,
  type EntryStatus,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useConvex, useMutation, useQuery } from "convex/react";
import { FileDown, Plus, Printer, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { TripTable } from "~/components/entry-tables";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { FilterSelect, Page, PageHeader, Section, StatGrid, StatTile, TableFrame, TableMessage, Toolbar } from "~/components/page-kit";
import { ModuleOff, formatDay, formatDistance, todayDay } from "~/components/projects-kit";
import { TripForm, newTripDraft } from "~/components/trip-form";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { useFeature } from "~/lib/features";

type Tab = "mine" | "all" | "rates";

export const Route = createFileRoute("/_app/mileage")({
  head: () => ({ meta: [{ title: "Mileage · Nidus" }] }),
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } =>
    search.tab === "mine" || search.tab === "all" || search.tab === "rates" ? { tab: search.tab } : {},
  component: MileagePage,
});

function MileagePage() {
  const on = useFeature("mileage");
  if (on === undefined) return <PageSkeleton variant="list" label="Loading mileage…" />;
  if (!on) return <ModuleOff feature="mileage" />;
  return <MileageContent />;
}

function monthOptions() {
  const now = new Date();
  const months: string[] = [];
  for (let back = 0; back < 18; back += 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - back, 1);
    months.push(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`);
  }
  return months;
}

function monthLabel(period: string) {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, 1)).toLocaleDateString([], { month: "long", year: "numeric", timeZone: "UTC" });
}

function MileageContent() {
  const config = useQuery(api.mileage.config, {});
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [logging, setLogging] = useState(false);
  if (config === undefined) return <PageSkeleton variant="list" label="Loading mileage…" />;
  const tab: Tab = search.tab === "all" && config.canManage ? "all" : search.tab === "rates" ? "rates" : "mine";

  return (
    <Page>
      <PageHeader
        title="Mileage"
        description={`Trips driven for work, in ${DISTANCE_UNIT_LABELS[config.unit].plural}. Each trip keeps the rate in force on its day.`}
        actions={
          <>
            {config.canManage ? (
              <Button asChild variant="outline">
                <Link to="/exports" search={{ kind: "mileage" }}>
                  <FileDown />
                  Export
                </Link>
              </Button>
            ) : null}
            <Button asChild variant="outline">
              <Link to="/exports" search={{ kind: "mileage_report" }}>
                <FileDown />
                My report
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/mileage/statement">
                <Printer />
                Statement
              </Link>
            </Button>
            <Button type="button" onClick={() => setLogging(true)}>
              <Plus />
              Log trip
            </Button>
          </>
        }
      />
      <Tabs value={tab} onValueChange={(value) => void navigate({ to: "/mileage", search: { tab: value as Tab } })} className="gap-4">
        <TabsList>
          <TabsTrigger value="mine">My trips</TabsTrigger>
          {config.canManage ? <TabsTrigger value="all">Everyone</TabsTrigger> : null}
          <TabsTrigger value="rates">Rates</TabsTrigger>
        </TabsList>
        <TabsContent value="mine">
          <TripList who="mine" />
        </TabsContent>
        {config.canManage ? (
          <TabsContent value="all">
            <TripList who="all" />
          </TabsContent>
        ) : null}
        <TabsContent value="rates">
          <Rates rates={config.rates} canEdit={config.canEditRates} unit={config.unit} />
        </TabsContent>
      </Tabs>
      <Dialog open={logging} onOpenChange={setLogging}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Log a trip</DialogTitle>
          </DialogHeader>
          {logging ? <TripForm initial={newTripDraft()} onDone={() => setLogging(false)} /> : null}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function TripList({ who }: { who: "mine" | "all" }) {
  const [months] = useState(monthOptions);
  const [period, setPeriod] = useState(months[0]!);
  const [status, setStatus] = useState<EntryStatus | "">("");
  const range = period ? periodDays(period) : null;
  const listed = useQuery(api.mileage.list, {
    who,
    ...(range ? { from: range.from, to: range.to } : {}),
    ...(status ? { status } : {}),
  });
  return (
    <div className="flex flex-col gap-4">
      <Toolbar>
        <FilterSelect
          ariaLabel="Month"
          value={period}
          onValueChange={setPeriod}
          options={[...months.map((value) => ({ value, label: monthLabel(value) })), { value: "", label: "All time" }]}
        />
        <FilterSelect
          ariaLabel="Status"
          value={status}
          onValueChange={(value) => setStatus(value as EntryStatus | "")}
          options={[{ value: "", label: "Any status" }, ...ENTRY_STATUSES.map((value) => ({ value, label: ENTRY_STATUS_LABELS[value] }))]}
        />
      </Toolbar>
      {listed ? (
        <StatGrid>
          <StatTile label="Trips" value={listed.totals.trips} />
          <StatTile label="Distance" value={formatDistance(listed.totals.distance, listed.totals.unit)} hint={`${formatDistance(listed.totals.countedDistance, listed.totals.unit)} approved`} />
          {listed.totals.money.map((row) => (
            <StatTile
              key={row.currency}
              label={`Reimbursement (${row.currency})`}
              value={formatMinor(row.reimbursementMinor + row.expenseMinor, row.currency)}
              hint={`${formatMinor(row.countedMinor, row.currency)} approved`}
            />
          ))}
          {listed.totals.missingRate > 0 ? (
            <StatTile label="No rate" value={listed.totals.missingRate} tone="warn" hint="Trips on days with no mileage rate" />
          ) : null}
        </StatGrid>
      ) : null}
      <TripTable trips={listed?.trips} showDriver={who === "all"} empty={who === "mine" ? "No trips in this period. Log one." : "No trips in this period."} />
      {listed?.capped ? <p className="text-sm text-muted-foreground">Showing the first 1,000 trips. Pick a month to see the rest.</p> : null}
    </div>
  );
}

function Rates({
  rates,
  canEdit,
  unit,
}: {
  rates: Array<{ id: Id<"mileageRates">; unit: DistanceUnit; currency: string; rateMinor: number; effectiveFrom: string }>;
  canEdit: boolean;
  unit: DistanceUnit;
}) {
  const convex = useConvex();
  const add = useMutation(api.mileage.addRate);
  const remove = useMutation(api.mileage.removeRate);
  const [rateUnit, setRateUnit] = useState<DistanceUnit>(unit);
  const [currency, setCurrency] = useState(rates[0]?.currency ?? "USD");
  const [rate, setRate] = useState("");
  const [from, setFrom] = useState(todayDay());
  const [busy, setBusy] = useState(false);
  /** A rate waiting for the admin to decide about saved trips that have no amount. */
  const [pending, setPending] = useState<{ unit: DistanceUnit; currency: string; rateMinor: number; from: string; count: number; truncated: boolean } | null>(null);

  async function addRate(draft: { unit: DistanceUnit; currency: string; rateMinor: number; from: string }, fillMissing: boolean) {
    setBusy(true);
    try {
      const result = await add({
        unit: draft.unit,
        currency: draft.currency,
        rateMinor: draft.rateMinor,
        effectiveFrom: draft.from,
        fillMissing,
      });
      setPending(null);
      setRate("");
      toast.success(result.filled > 0 ? `Rate added. ${result.filled} saved trip${result.filled === 1 ? "" : "s"} got an amount.` : "Rate added.");
      if (result.truncated) toast.message("Some trips were past the limit for one save and still have no amount. Edit each one to give it an amount.");
    } catch (caught: unknown) {
      toast.error(readConvexError(caught, "Could not add the rate."));
    } finally {
      setBusy(false);
    }
  }
  const today = todayDay();
  const current = rates.filter((row) => row.effectiveFrom <= today);

  return (
    <Section
      title="Mileage rates"
      description="A rate applies from its start day until the next one for the same unit. Trips keep the rate they were saved with, so changing rates never changes old trips. A new rate can also give unpaid trips that have no amount one, after you confirm."
    >
      {canEdit ? (
        <form
          className="grid gap-3 sm:grid-cols-[8rem_7rem_9rem_10rem_auto] sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            const minor = parseRateMajor(rate);
            const error = minor === null ? "Enter the rate per unit, e.g. 0.70." : mileageRateError(minor);
            if (error || minor === null) {
              toast.error(error ?? "Enter the rate.");
              return;
            }
            const draft = { unit: rateUnit, currency, rateMinor: minor, from };
            setBusy(true);
            void convex
              .query(api.mileage.missingRateCount, { unit: rateUnit, effectiveFrom: from })
              .then((missing) => {
                if (missing.count === 0) return addRate(draft, false);
                setPending({ ...draft, count: missing.count, truncated: missing.truncated });
              })
              .catch((caught: unknown) => toast.error(readConvexError(caught, "Could not check saved trips.")))
              .finally(() => setBusy(false));
          }}
        >
          <Field>
            <FieldLabel htmlFor="rate-unit">Unit</FieldLabel>
            <OptionSelect id="rate-unit" value={rateUnit} onValueChange={(value) => setRateUnit(value as DistanceUnit)} options={[{ value: "mi", label: "Mile" }, { value: "km", label: "Kilometer" }]} />
          </Field>
          <Field>
            <FieldLabel htmlFor="rate-currency">Currency</FieldLabel>
            <Input id="rate-currency" maxLength={3} value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} />
          </Field>
          <Field>
            <FieldLabel htmlFor="rate-amount">Rate per unit</FieldLabel>
            <Input id="rate-amount" inputMode="decimal" placeholder="0.70" value={rate} onChange={(event) => setRate(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="rate-from">Starts</FieldLabel>
            <Input id="rate-from" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
          </Field>
          <Button type="submit" disabled={busy}>
            Add rate
          </Button>
        </form>
      ) : null}
      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Give saved trips an amount?</AlertDialogTitle>
            <AlertDialogDescription>
              {pending
                ? `${pending.count}${pending.truncated ? " or more" : ""} saved trip${pending.count === 1 ? "" : "s"} from ${formatDay(pending.from)} on ${pending.count === 1 ? "has" : "have"} no amount. Filling them in uses this rate. Trips that already have an amount, and paid trips, do not change.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button variant="outline" disabled={busy} onClick={() => pending && void addRate(pending, false)}>
              Add rate only
            </Button>
            <AlertDialogAction disabled={busy} onClick={() => pending && void addRate(pending, true)}>
              Add rate and fill in trips
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Starts</TableHead>
              <TableHead>Rate</TableHead>
              <TableHead />
              {canEdit ? <TableHead className="w-10" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rates.length === 0 ? (
              <TableMessage colSpan={4}>
                {canEdit ? "No rates yet. Trips are logged without an amount until a rate covers their day." : "No rates yet. An admin sets them."}
              </TableMessage>
            ) : (
              rates.map((row) => {
                const inForce = current.find((item) => item.unit === row.unit)?.id === row.id;
                return (
                  <TableRow key={row.id}>
                    <TableCell>{formatDay(row.effectiveFrom)}</TableCell>
                    <TableCell className="tabular-nums">{formatRate(row.rateMinor, row.currency, row.unit)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{inForce ? "In force" : row.effectiveFrom > today ? "Upcoming" : ""}</TableCell>
                    {canEdit ? (
                      <TableCell>
                        <ConfirmDialog
                          destructive
                          title="Remove mileage rate?"
                          description={`Remove the ${formatRate(row.rateMinor, row.currency, row.unit)} rate starting ${formatDay(row.effectiveFrom)}? Saved trips keep the rate they were logged with.`}
                          confirmLabel="Remove rate"
                          trigger={
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-8"
                              aria-label="Remove rate"
                            >
                              <Trash2 />
                            </Button>
                          }
                          onConfirm={async () => {
                            try {
                              await remove({ rateId: row.id });
                              toast.success("Rate removed. Saved trips keep their rate.");
                            } catch (caught) {
                              toast.error(readConvexError(caught, "Could not remove the rate."));
                              return false;
                            }
                          }}
                        />
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableFrame>
    </Section>
  );
}
