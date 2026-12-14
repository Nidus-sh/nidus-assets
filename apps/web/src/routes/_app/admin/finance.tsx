import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import { MONTH_NAMES, readConvexError, timeZoneNames } from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { PageHeader, TableFrame, TableMessage } from "~/components/page-kit";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { SettingsSection } from "~/components/settings-section";

export const Route = createFileRoute("/_app/admin/finance")({
  head: () => ({ meta: [{ title: "Finance · Nidus" }] }),
  component: FinancePage,
});

const MONTH_OPTIONS = MONTH_NAMES.map((name, index) => ({ value: String(index + 1), label: name }));

function readMonths(text: string, max: number) {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true as const, value: null };
  if (!/^\d+$/.test(trimmed) || Number(trimmed) < 1 || Number(trimmed) > max) return { ok: false as const };
  return { ok: true as const, value: Number(trimmed) };
}

function FinancePage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const policy = useQuery(api.fiscal.policy, allowed ? {} : "skip");

  if (access === undefined || (allowed && policy === undefined)) {
    return <PageSkeleton variant="settings" label="Loading finance settings…" />;
  }
  if (!allowed || !policy) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Finance settings require the Admin role.</AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Finance"
        description={
          <>
            How assets depreciate and when the fiscal year starts. Budgets per cost center are on the{" "}
            <Link to="/budgets" className="text-primary hover:underline">
              Budgets
            </Link>{" "}
            page.
          </>
        }
      />
      <PolicyCard
        key={`${policy.companyMonths ?? "default"}:${policy.fiscalYearStartMonth}`}
        companyMonths={policy.companyMonths}
        defaultMonths={policy.defaultMonths}
        maxMonths={policy.maxMonths}
        fiscalYearStartMonth={policy.fiscalYearStartMonth}
      />
      <TimeZoneCard key={policy.timeZone} timeZone={policy.timeZone} timeZoneSet={policy.timeZoneSet} />
      <SettingsSection
        title="By category"
        description={<>Give a category its own life, for example 60 months for servers. Blank follows the company ({policy.effectiveMonths}{" "} months).</>}
      >
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asset category</TableHead>
                <TableHead className="w-40">Months</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {policy.categories.length === 0 ? (
                <TableMessage colSpan={3}>No asset categories yet.</TableMessage>
              ) : (
                policy.categories.map((category) => (
                  <CategoryRow
                    key={`${category.id}:${category.months ?? "follow"}`}
                    categoryId={category.id}
                    name={category.name}
                    months={category.months}
                    companyMonths={policy.effectiveMonths}
                    maxMonths={policy.maxMonths}
                  />
                ))
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </SettingsSection>
    </div>
  );
}

function PolicyCard({
  companyMonths,
  defaultMonths,
  maxMonths,
  fiscalYearStartMonth,
}: {
  companyMonths: number | null;
  defaultMonths: number;
  maxMonths: number;
  fiscalYearStartMonth: number;
}) {
  const save = useMutation(api.fiscal.setPolicy);
  const [months, setMonths] = useState(companyMonths === null ? "" : String(companyMonths));
  const [startMonth, setStartMonth] = useState(String(fiscalYearStartMonth));
  const [pending, setPending] = useState(false);
  const read = readMonths(months, maxMonths);

  return (
    <SettingsSection
      title="Depreciation and fiscal year"
      description="Book value is straight-line from the purchase date to zero. Reports, the dashboard, and asset pages use it. Only owned assets depreciate: leased, rented, and vendor-managed gear has no book value. The fiscal year sets which purchases count against each year&apos;s budget."
    >
      <form
        className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!read.ok) return;
          setPending(true);
          void save({ depreciationMonths: read.value, fiscalYearStartMonth: Number(startMonth) })
            .then((result) =>
              toast.success(
                `Assets depreciate over ${result.effectiveMonths} months. The fiscal year starts in ${MONTH_NAMES[result.fiscalYearStartMonth - 1]}.`,
              ),
            )
            .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the finance settings.")))
            .finally(() => setPending(false));
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="depreciation-months">Depreciation life (months)</FieldLabel>
            <Input
              id="depreciation-months"
              inputMode="numeric"
              value={months}
              placeholder={String(defaultMonths)}
              aria-invalid={!read.ok || undefined}
              onChange={(event) => setMonths(event.target.value)}
            />
            <FieldDescription>
              Blank uses the default of {defaultMonths}. 1 to {maxMonths}.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="fiscal-start">Fiscal year starts in</FieldLabel>
            <OptionSelect id="fiscal-start" value={startMonth} onValueChange={setStartMonth} options={MONTH_OPTIONS} />
            <FieldDescription>A fiscal year is named for the year it ends in.</FieldDescription>
          </Field>
        </div>
        <Button type="submit" disabled={pending || !read.ok} className="self-start">
          Save
        </Button>
      </form>
    </SettingsSection>
  );
}

function TimeZoneCard({ timeZone, timeZoneSet }: { timeZone: string; timeZoneSet: boolean }) {
  const save = useMutation(api.fiscal.setTimeZone);
  const [value, setValue] = useState(timeZone);
  const [pending, setPending] = useState(false);
  const [options] = useState(() => {
    const names = timeZoneNames();
    return (names.includes(timeZone) ? names : [timeZone, ...names]).map((name) => ({ value: name, label: name.replace(/_/g, " ") }));
  });
  const browserZone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return null;
    }
  })();

  function submit(next: string) {
    setPending(true);
    void save({ timeZone: next })
      .then((result) =>
        toast.success(
          `Time zone set to ${result.timeZone}.${result.schedulesMoved > 0 ? ` ${result.schedulesMoved} scheduled report${result.schedulesMoved === 1 ? "" : "s"} moved to it.` : ""}`,
        ),
      )
      .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the time zone.")))
      .finally(() => setPending(false));
  }

  return (
    <SettingsSection
      title="Time zone"
      description={<>Where a month starts and ends for the month-end report, and the day and hour scheduled reports run. {timeZoneSet ? null : " Not set yet, so UTC is used."}</>}
    >
      <form
        className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5"
        onSubmit={(event) => {
          event.preventDefault();
          submit(value);
        }}
      >
        <Field>
          <FieldLabel htmlFor="company-time-zone">Company time zone</FieldLabel>
          <OptionSelect id="company-time-zone" value={value} onValueChange={setValue} options={options} />
          <FieldDescription>
            Scheduled reports keep their day and hour in the new zone.
            {browserZone && browserZone !== value ? (
              <>
                {" "}
                <button type="button" className="text-primary hover:underline" onClick={() => setValue(browserZone)}>
                  Use {browserZone.replace(/_/g, " ")}
                </button>
              </>
            ) : null}
          </FieldDescription>
        </Field>
        <Button type="submit" disabled={pending || value === timeZone} className="self-start">
          Save
        </Button>
      </form>
    </SettingsSection>
  );
}

function CategoryRow({
  categoryId,
  name,
  months,
  companyMonths,
  maxMonths,
}: {
  categoryId: Id<"categories">;
  name: string;
  months: number | null;
  companyMonths: number;
  maxMonths: number;
}) {
  const save = useMutation(api.fiscal.setCategoryDepreciation);
  const [value, setValue] = useState(months === null ? "" : String(months));
  const [pending, setPending] = useState(false);
  const read = readMonths(value, maxMonths);
  const dirty = read.ok && read.value !== months;

  return (
    <TableRow>
      <TableCell className="font-medium">{name}</TableCell>
      <TableCell>
        <Input
          aria-label={`Depreciation months for ${name}`}
          inputMode="numeric"
          className="h-8"
          value={value}
          placeholder={String(companyMonths)}
          aria-invalid={!read.ok || undefined}
          onChange={(event) => setValue(event.target.value)}
        />
      </TableCell>
      <TableCell className="text-right">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending || !dirty}
          onClick={() => {
            if (!read.ok) return;
            setPending(true);
            void save({ categoryId, depreciationMonths: read.value })
              .then((result) => toast.success(`${name} depreciates over ${result.effectiveMonths} months.`))
              .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the category.")))
              .finally(() => setPending(false));
          }}
        >
          Save
        </Button>
      </TableCell>
    </TableRow>
  );
}
