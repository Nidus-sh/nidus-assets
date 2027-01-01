import { api } from "@itam/convex/api";
import { formatMinor, formatRate, periodDays, tripRoute } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { Printer } from "lucide-react";
import { useState } from "react";
import { PageSkeleton } from "~/components/loading";
import { Page, PageHeader, Toolbar } from "~/components/page-kit";
import { PersonPicker, type PickedPerson } from "~/components/person-picker";
import { ModuleOff, formatDay, formatDistance } from "~/components/projects-kit";
import { Button } from "~/components/ui/button";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/mileage_/statement")({
  head: () => ({ meta: [{ title: "Mileage statement · Nidus" }] }),
  component: StatementPage,
});

function StatementPage() {
  const on = useFeature("mileage");
  if (on === undefined) return <PageSkeleton variant="detail" label="Loading…" />;
  if (!on) return <ModuleOff feature="mileage" />;
  return <Statement />;
}

/** The calendar month `offset` months from this one (0 = this month, -1 = last month), in the browser's time zone. */
function monthRange(offset: number) {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  return periodDays(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`)!;
}

/**
 * A printable reimbursement statement (#95): approved and paid trips for one
 * person and date range. Print or save as PDF from the browser.
 */
function Statement() {
  const config = useQuery(api.mileage.config, {});
  const [range, setRange] = useState(() => monthRange(-1));
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const statement = useQuery(
    api.mileage.statement,
    range.from && range.to && range.to >= range.from
      ? {
          from: range.from,
          to: range.to,
          ...(person?.userId ? { userId: person.userId } : person?.personId ? { personId: person.personId } : {}),
        }
      : "skip",
  );

  return (
    <Page className="print:gap-3">
      <div className="print:hidden">
        <PageHeader
          eyebrow={
            <Link to="/mileage" className="hover:underline">
              Mileage
            </Link>
          }
          title="Reimbursement statement"
          description="Approved and paid trips only. Print it, or choose Save as PDF in the print dialog."
          actions={
            <Button type="button" onClick={() => window.print()} disabled={!statement}>
              <Printer />
              Print
            </Button>
          }
        />
      </div>
      <Toolbar className="print:hidden">
        <div className="flex gap-2 self-end">
          <Button type="button" variant="outline" onClick={() => setRange(monthRange(0))}>
            This month
          </Button>
          <Button type="button" variant="outline" onClick={() => setRange(monthRange(-1))}>
            Last month
          </Button>
        </div>
        <Field className="w-auto">
          <FieldLabel htmlFor="statement-from">From</FieldLabel>
          <Input id="statement-from" type="date" value={range.from} onChange={(event) => setRange((current) => ({ ...current, from: event.target.value }))} />
        </Field>
        <Field className="w-auto">
          <FieldLabel htmlFor="statement-to">To</FieldLabel>
          <Input id="statement-to" type="date" value={range.to} onChange={(event) => setRange((current) => ({ ...current, to: event.target.value }))} />
        </Field>
        {config?.canManage ? (
          <Field className="w-full min-w-0 sm:w-auto sm:min-w-56">
            <FieldLabel htmlFor="statement-person">Person</FieldLabel>
            <PersonPicker id="statement-person" value={person} placeholder={config.me.name} onChange={setPerson} />
          </Field>
        ) : null}
      </Toolbar>

      {statement === undefined ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <article className="flex flex-col gap-4 rounded-lg border p-4 sm:p-6 print:border-0 print:p-0">
          <header className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-xl font-semibold">{statement.company}</h2>
              <p className="text-sm text-muted-foreground">Mileage reimbursement statement</p>
            </div>
            <div className="sm:text-right text-sm">
              <div className="font-medium">{statement.person}</div>
              <div className="text-muted-foreground">
                {formatDay(statement.from)} to {formatDay(statement.to)}
              </div>
            </div>
          </header>
          <div className="-mx-2 overflow-x-auto px-2 print:mx-0 print:overflow-visible print:px-0">
          <table className="w-full min-w-[34rem] text-sm print:min-w-0">
            <thead className="border-b text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-2 pr-2 font-medium">Date</th>
                <th className="py-2 pr-2 font-medium">Purpose</th>
                <th className="py-2 pr-2 font-medium">Route</th>
                <th className="py-2 pr-2 text-right font-medium">Distance</th>
                <th className="py-2 pr-2 text-right font-medium">Rate</th>
                <th className="py-2 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody>
              {statement.trips.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-muted-foreground">
                    No approved trips in this period.
                  </td>
                </tr>
              ) : (
                statement.trips.map((trip) => (
                  <tr key={trip.id} className="border-b last:border-b-0">
                    <td className="py-2 pr-2 whitespace-nowrap">{formatDay(trip.day)}</td>
                    <td className="py-2 pr-2">
                      {trip.purpose}
                      {trip.projectName ? <div className="text-xs text-muted-foreground">{trip.projectName}</div> : null}
                    </td>
                    <td className="py-2 pr-2 text-muted-foreground">{tripRoute(trip.from, trip.stops, trip.to)}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{formatDistance(trip.distance, trip.unit)}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{trip.rateMinor !== null && trip.currency ? formatRate(trip.rateMinor, trip.currency, trip.unit) : "—"}</td>
                    <td className="py-2 text-right tabular-nums">
                      {trip.reimbursementMinor !== null && trip.currency ? formatMinor(trip.reimbursementMinor, trip.currency) : "—"}
                      {trip.expenseMinor && trip.expenseCurrency ? (
                        <div className="text-xs text-muted-foreground">+ {formatMinor(trip.expenseMinor, trip.expenseCurrency)} tolls/parking</div>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          </div>
          <footer className="flex flex-col items-end gap-1 border-t pt-3 text-sm">
            <div>
              Total distance <span className="font-medium tabular-nums">{formatDistance(statement.totals.countedDistance, statement.totals.unit)}</span>
            </div>
            {statement.totals.money.map((row) => (
              <div key={row.currency} className="text-base">
                Total due <span className="font-semibold tabular-nums">{formatMinor(row.countedMinor, row.currency)}</span>
              </div>
            ))}
            {statement.excluded > 0 ? (
              <div className="text-xs text-muted-foreground print:hidden">
                {statement.excluded} trip{statement.excluded === 1 ? " is" : "s are"} not approved yet and not included.
              </div>
            ) : null}
            <div className="text-xs text-muted-foreground">Generated {new Date(statement.generatedAt).toLocaleString()}</div>
          </footer>
        </article>
      )}
    </Page>
  );
}
