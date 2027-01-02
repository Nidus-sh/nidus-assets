import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import type { Id } from "@itam/convex/dataModel";
import {
  DEPRECIATION_METHODS,
  DEPRECIATION_METHOD_LABELS,
  MAX_SALVAGE_PCT,
  MONTH_NAMES,
  formatMinor,
  readConvexError,
  timeZoneNames,
  type DepreciationMethod,
} from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { MoneyFields, moneyDraft, readMoney } from "~/components/money-fields";
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { Page, TableFrame, TableMessage } from "~/components/page-kit";
import { SettingsActions, SettingsSection } from "~/components/settings-section";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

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
    return (
      <Page narrow>
        <PageSkeleton variant="settings" label="Loading finance settings…" />
      </Page>
    );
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
    <Page narrow>
      <p className="max-w-2xl text-sm text-muted-foreground">
        Configure asset depreciation, fiscal year, and hardware refresh cycles. Cost center budgets live on{" "}
        <Link to="/budgets" className="text-primary hover:underline">
          Budgets
        </Link>
        .
      </p>
      <PolicyCard
        key={`${policy.companyMonths ?? "default"}:${policy.fiscalYearStartMonth}:${policy.depreciationMethod}:${policy.salvageValuePct}`}
        companyMonths={policy.companyMonths}
        defaultMonths={policy.defaultMonths}
        maxMonths={policy.maxMonths}
        depreciationMethod={policy.depreciationMethod}
        salvageValuePct={policy.salvageValuePct}
        fiscalYearStartMonth={policy.fiscalYearStartMonth}
      />
      <PoApprovalCard
        key={`po-threshold:${policy.poApprovalThresholdMinor ?? "off"}`}
        thresholdMinor={policy.poApprovalThresholdMinor}
      />
      <TimeZoneCard key={policy.timeZone} timeZone={policy.timeZone} timeZoneSet={policy.timeZoneSet} />
      <SettingsSection
        title="Depreciation by category"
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
      <RefreshSettings categories={policy.refreshCategories} maxMonths={policy.maxMonths} />
    </Page>
  );
}

function PolicyCard({
  companyMonths,
  defaultMonths,
  maxMonths,
  depreciationMethod,
  salvageValuePct,
  fiscalYearStartMonth,
}: {
  companyMonths: number | null;
  defaultMonths: number;
  maxMonths: number;
  depreciationMethod: DepreciationMethod;
  salvageValuePct: number;
  fiscalYearStartMonth: number;
}) {
  const save = useMutation(api.fiscal.setPolicy);
  const [months, setMonths] = useState(companyMonths === null ? "" : String(companyMonths));
  const [method, setMethod] = useState<DepreciationMethod>(depreciationMethod);
  const [salvage, setSalvage] = useState(salvageValuePct === 0 ? "" : String(salvageValuePct));
  const [startMonth, setStartMonth] = useState(String(fiscalYearStartMonth));
  const [pending, setPending] = useState(false);
  const read = readMonths(months, maxMonths);
  const salvageValid =
    salvage.trim() === "" ||
    (/^\d+$/.test(salvage.trim()) && Number(salvage.trim()) >= 0 && Number(salvage.trim()) <= MAX_SALVAGE_PCT);
  const parsedSalvage = salvage.trim() === "" ? 0 : Number(salvage.trim());

  return (
    <SettingsSection
      card
      title="Depreciation and fiscal year"
      description={
        <>
          Configure straight-line or declining-balance depreciation with an optional salvage-value floor. Reports,
          asset TCO, and monthly{" "}
          <Link to="/exports" className="text-primary hover:underline">
            GL depreciation journals
          </Link>{" "}
          use this policy. Only owned assets depreciate.
        </>
      }
    >
      <form
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!read.ok || !salvageValid) return;
          setPending(true);
          void save({
            depreciationMonths: read.value,
            fiscalYearStartMonth: Number(startMonth),
            depreciationMethod: method,
            salvageValuePct: parsedSalvage,
          })
            .then((result) =>
              toast.success(
                `Assets depreciate via ${DEPRECIATION_METHOD_LABELS[result.effectiveMethod]} over ${result.effectiveMonths} months (${result.effectiveSalvagePct}% salvage). Fiscal year starts in ${MONTH_NAMES[result.fiscalYearStartMonth - 1]}.`,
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
            <FieldLabel htmlFor="depreciation-method">Depreciation method</FieldLabel>
            <OptionSelect
              id="depreciation-method"
              value={method}
              onValueChange={(val) => setMethod(val as DepreciationMethod)}
              options={DEPRECIATION_METHODS.map((m) => ({ value: m, label: DEPRECIATION_METHOD_LABELS[m] }))}
            />
            <FieldDescription>Declining methods switch to straight-line cleanly at the end of life.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="salvage-pct">Salvage value floor (%)</FieldLabel>
            <Input
              id="salvage-pct"
              inputMode="numeric"
              value={salvage}
              placeholder="0"
              aria-invalid={!salvageValid || undefined}
              onChange={(event) => setSalvage(event.target.value)}
            />
            <FieldDescription>Residual percentage kept on the books (0–{MAX_SALVAGE_PCT}%).</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="fiscal-start">Fiscal year starts in</FieldLabel>
            <OptionSelect id="fiscal-start" value={startMonth} onValueChange={setStartMonth} options={MONTH_OPTIONS} />
            <FieldDescription>A fiscal year is named for the year it ends in.</FieldDescription>
          </Field>
        </div>
        <SettingsActions>
          <Button type="submit" disabled={pending || !read.ok || !salvageValid}>
            Save
          </Button>
        </SettingsActions>
      </form>
    </SettingsSection>
  );
}

function PoApprovalCard({ thresholdMinor }: { thresholdMinor: number | null }) {
  const save = useMutation(api.fiscal.setPoApprovalThreshold);
  const [amount, setAmount] = useState(
    thresholdMinor === null ? "" : (thresholdMinor / 100).toFixed(2).replace(/\.00$/, ""),
  );
  const [pending, setPending] = useState(false);

  function parseMinor(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true as const, value: null };
    if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return { ok: false as const };
    return { ok: true as const, value: Math.round(Number(trimmed) * 100) };
  }
  const parsed = parseMinor(amount);

  return (
    <SettingsSection
      card
      title="Purchase order approvals"
      description="Optional spending threshold for purchase orders. Orders at or above this amount start in Pending approval until an admin or finance approver signs off."
    >
      <form
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!parsed.ok) return;
          setPending(true);
          void save({ thresholdMinor: parsed.value })
            .then((res) =>
              toast.success(
                res.poApprovalThresholdMinor === null
                  ? "Purchase order approval threshold turned off."
                  : `Orders of ${(res.poApprovalThresholdMinor / 100).toFixed(2)} or more now require approval.`,
              ),
            )
            .catch((error: unknown) => toast.error(readConvexError(error, "Could not save threshold.")))
            .finally(() => setPending(false));
        }}
      >
        <Field>
          <FieldLabel htmlFor="po-approval-threshold">Approval threshold (major units, e.g. 2500)</FieldLabel>
          <Input
            id="po-approval-threshold"
            inputMode="decimal"
            value={amount}
            placeholder="Off (no approval required)"
            aria-invalid={!parsed.ok || undefined}
            onChange={(e) => setAmount(e.target.value)}
          />
          <FieldDescription>Leave blank to skip approval and create purchase orders directly as Ordered. Enter 0 to require approval for every PO.</FieldDescription>
        </Field>
        <SettingsActions>
          <Button type="submit" disabled={pending || !parsed.ok}>
            Save threshold
          </Button>
        </SettingsActions>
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
      card
      title="Time zone"
      description={<>Where a month starts and ends for the month-end report, and the day and hour scheduled reports run. {timeZoneSet ? null : " Not set yet, so UTC is used."}</>}
    >
      <form
        className="flex min-w-0 flex-col gap-4"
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
        <SettingsActions>
          <Button type="submit" disabled={pending || value === timeZone}>
            Save
          </Button>
        </SettingsActions>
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

type RefreshCategory = FunctionReturnType<typeof api.fiscal.policy>["refreshCategories"][number];

function RefreshSettings({ categories, maxMonths }: { categories: RefreshCategory[]; maxMonths: number }) {
  const [id, setId] = useState("");
  const selected = categories.find((category) => category.id === id) ?? categories[0];
  return (
    <SettingsSection
      card
      title="Hardware refresh"
      description={<>Choose when to replace owned devices independently of depreciation.{" "}
        <Link className="text-primary hover:underline" to="/budgets" search={{ view: "refresh" }}>View forecast</Link>
      </>}
    >
      {selected ? (
        <>
          <Field>
            <FieldLabel htmlFor="refresh-category">Asset category</FieldLabel>
            <OptionSelect
              id="refresh-category"
              value={selected.id}
              onValueChange={setId}
              options={categories.map(({ id, name, policy }) => {
                const timing = !policy ? "Off" : policy.schedule.basis === "warranty" ? "Warranty end" : `${policy.schedule.months} months`;
                const price = policy?.replacement;
                return { value: id, label: `${name} · ${timing}${price ? " · " + formatMinor(price.amountMinor, price.currency) : ""}` };
              })}
            />
          </Field>
          <RefreshForm key={selected.id + JSON.stringify(selected.policy)} category={selected} maxMonths={maxMonths} />
        </>
      ) : <p className="text-sm text-muted-foreground">Add an asset category to set a refresh policy.</p>}
    </SettingsSection>
  );
}

function RefreshForm({ category, maxMonths }: { category: RefreshCategory; maxMonths: number }) {
  const save = useMutation(api.fiscal.setRefreshPolicy);
  const { policy } = category;
  const [basis, setBasis] = useState<string>(policy?.schedule.basis ?? "off");
  const [months, setMonths] = useState(policy?.schedule.basis === "purchase" ? String(policy.schedule.months) : "");
  const [price, setPrice] = useState(() => moneyDraft(policy?.replacement?.amountMinor, policy?.replacement?.currency));
  const [pending, setPending] = useState(false);
  const money = readMoney(price, "Replacement cost");
  const age = readMonths(months, maxMonths);
  const invalidAge = basis === "purchase" && (!age.ok || age.value === null);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (invalidAge || (basis !== "off" && !money.ok)) return;
        setPending(true);
        void save({
          categoryId: category.id,
          policy: basis === "off" ? null : {
            schedule: basis === "purchase" ? { basis, months: Number(months) } : { basis: "warranty" },
            ...(money.ok && money.value ? { replacement: { amountMinor: money.value.minor, currency: money.value.currency } } : {}),
          },
        })
          .then(() => toast.success(`Saved the refresh policy for ${category.name}.`))
          .catch((error: unknown) => toast.error(readConvexError(error, "Could not save the refresh policy.")))
          .finally(() => setPending(false));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="refresh-basis">Replace at</FieldLabel>
          <OptionSelect
            id="refresh-basis"
            value={basis}
            onValueChange={setBasis}
            options={[
              { value: "off", label: "Off" },
              { value: "purchase", label: "Age since purchase" },
              { value: "warranty", label: "Warranty end" },
            ]}
          />
        </Field>
        {basis === "purchase" ? (
          <Field>
            <FieldLabel htmlFor="refresh-age">Months after purchase</FieldLabel>
            <Input id="refresh-age" inputMode="numeric" placeholder="48" value={months}
              aria-invalid={invalidAge || undefined} onChange={(event) => setMonths(event.target.value)} />
            <FieldDescription>Enter 1 to {maxMonths} whole months.</FieldDescription>
          </Field>
        ) : null}
      </div>
      {basis !== "off" ? (
        <div className="flex flex-col gap-2">
          <MoneyFields id="refresh-price" label="Replacement cost per device" value={price} onChange={setPrice} />
          <FieldDescription>Leave blank to use each device&apos;s purchase cost and currency.</FieldDescription>
          {!money.ok ? <FieldError>{money.error}</FieldError> : null}
        </div>
      ) : null}
      <SettingsActions>
        <Button type="submit" disabled={pending || invalidAge || (basis !== "off" && !money.ok)}>
          Save refresh policy
        </Button>
      </SettingsActions>
    </form>
  );
}
