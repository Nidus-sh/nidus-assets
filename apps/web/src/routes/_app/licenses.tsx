import { useMyAccess } from "~/components/access-gate";
import { useScoped } from "~/components/scope-notice";
import { FieldReports } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { LICENSE_KIND_LABELS, formatMinor, type RenewalState } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ChevronRight, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { CheckField } from "~/components/check-field";
import { LicenseForm, emptyLicense } from "~/components/license-form";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
  SortHeader,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  ariaSortFor,
  clickableRow,
  type SortState,
} from "~/components/page-kit";
import { ModuleOff, formatDay } from "~/components/projects-kit";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { useFeature } from "~/lib/features";

export const Route = createFileRoute("/_app/licenses")({
  head: () => ({ meta: [{ title: "Licenses · Nidus" }] }),
  component: LicensesPage,
});

function LicensesPage() {
  const on = useFeature("licenses");
  if (on === undefined) return <PageSkeleton variant="list" label="Loading licenses…" />;
  if (!on) return <ModuleOff feature="licenses" />;
  return <LicenseList />;
}

export const RENEWAL_TONES: Record<RenewalState, Tone> = { none: "muted", ok: "neutral", soon: "warn", overdue: "bad" };

export function renewalText(state: RenewalState, days: number | null, day: string | null, autoRenews: boolean) {
  if (state === "none" || !day) return "No date";
  if (state === "overdue") return `${autoRenews ? "Renewed" : "Ended"} ${formatDay(day)}`;
  if (days === 0) return "Today";
  return state === "soon" ? `In ${days} day${days === 1 ? "" : "s"}` : formatDay(day);
}

type LicenseFilter = "" | "soon" | "over" | "overdue";
type LicenseSortKey = "name" | "kind" | "seats" | "renewal" | "cost";

function LicenseList() {
  const navigate = useNavigate();
  const access = useMyAccess();
  const scoped = useScoped();
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<LicenseFilter>("");
  const [sort, setSort] = useState<SortState<LicenseSortKey>>({ key: "name", direction: "asc" });
  const listed = useQuery(api.licenses.list, archived ? { includeArchived: true } : {});

  const pickFilter = (next: LicenseFilter) => setStatusFilter((current) => (current === next ? "" : next));
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = (listed?.licenses ?? [])
      .filter((license) => {
        if (statusFilter === "soon") return license.renewalState === "soon";
        if (statusFilter === "over") return license.overAllocated;
        if (statusFilter === "overdue") return license.renewalState === "overdue";
        return true;
      })
      .filter(
        (license) =>
          !term ||
          license.name.toLowerCase().includes(term) ||
          (license.vendor ?? "").toLowerCase().includes(term) ||
          LICENSE_KIND_LABELS[license.kind].toLowerCase().includes(term),
      );
    return [...filtered].sort((left, right) => {
      let cmp = 0;
      if (sort.key === "name") cmp = left.name.localeCompare(right.name);
      else if (sort.key === "kind") cmp = LICENSE_KIND_LABELS[left.kind].localeCompare(LICENSE_KIND_LABELS[right.kind]);
      else if (sort.key === "seats") cmp = left.seatsUsed - right.seatsUsed;
      else if (sort.key === "renewal") {
        const a = left.renewalDay ?? "9999-99-99";
        const b = right.renewalDay ?? "9999-99-99";
        cmp = a.localeCompare(b);
      } else if (sort.key === "cost") {
        cmp = left.annualCostMinor - right.annualCostMinor;
      }
      return sort.direction === "asc" ? cmp : -cmp;
    });
  }, [listed?.licenses, search, sort.direction, sort.key, statusFilter]);

  return (
    <Page>
      <PageHeader
        title="Licenses"
        description="Software licenses and SaaS subscriptions: how many seats you pay for, who holds them, and when each renews."
        actions={
          <>
            {!scoped && access?.permissions.includes("discovery.approve") ? (
              <Button asChild variant="outline">
                <Link to="/licenses/savings">Overlap & savings</Link>
              </Button>
            ) : null}
            {!scoped && access?.permissions.includes("discovery.read") ? (
              <Button asChild variant="outline">
                <Link to="/discovery" search={{ view: "saas" }}>
                  SaaS apps
                </Link>
              </Button>
            ) : null}
            {listed?.canManage ? (
              <Button type="button" onClick={() => setAdding(true)}>
                <Plus />
                Add license
              </Button>
            ) : null}
          </>
        }
      />
      {listed ? (
        <StatGrid>
          <StatTile label="Licenses" value={listed.totals.count} onClick={() => setStatusFilter("")} active={statusFilter === ""} />
          <StatTile
            label="Renewing in 30 days"
            value={listed.totals.renewingSoon}
            tone={listed.totals.renewingSoon > 0 ? "warn" : undefined}
            onClick={() => pickFilter("soon")}
            active={statusFilter === "soon"}
          />
          <StatTile
            label="Over their seat count"
            value={listed.totals.overAllocated}
            tone={listed.totals.overAllocated > 0 ? "bad" : undefined}
            onClick={() => pickFilter("over")}
            active={statusFilter === "over"}
          />
          <StatTile
            label="Yearly cost"
            value={listed.totals.annualCurrency ? formatMinor(listed.totals.annualCostMinor, listed.totals.annualCurrency) : "—"}
            hint={listed.totals.mixedCurrencies ? `${listed.totals.annualCurrency} licenses only` : undefined}
          />
        </StatGrid>
      ) : null}
      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={search} onChange={setSearch} placeholder="Search license or vendor" />
          <FilterSelect
            ariaLabel="Status"
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as LicenseFilter)}
            options={[
              { value: "", label: "Any status" },
              { value: "soon", label: "Renewing in 30 days" },
              { value: "over", label: "Over seat count" },
              { value: "overdue", label: "Overdue" },
            ]}
          />
          <CheckField id="licenses-archived" label="Include archived" checked={archived} onCheckedChange={setArchived} />
        </Toolbar>
        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={ariaSortFor(sort, "name")}>
                  <SortHeader column="name" sort={sort} onSort={setSort}>
                    License
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden sm:table-cell" aria-sort={ariaSortFor(sort, "kind")}>
                  <SortHeader column="kind" sort={sort} onSort={setSort}>
                    Type
                  </SortHeader>
                </TableHead>
                <TableHead className="text-right" aria-sort={ariaSortFor(sort, "seats")}>
                  <SortHeader column="seats" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                    Seats
                  </SortHeader>
                </TableHead>
                <TableHead aria-sort={ariaSortFor(sort, "renewal")}>
                  <SortHeader column="renewal" sort={sort} onSort={setSort}>
                    Renewal
                  </SortHeader>
                </TableHead>
                <TableHead className="hidden text-right md:table-cell" aria-sort={ariaSortFor(sort, "cost")}>
                  <SortHeader column="cost" sort={sort} onSort={setSort} defaultDirection="desc" align="right">
                    Per year
                  </SortHeader>
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {listed === undefined ? (
                <TableSkeleton colSpan={6} label="Loading licenses…" />
              ) : visible.length === 0 ? (
                <TableMessage colSpan={6}>
                  {listed.licenses.length === 0 ? "No licenses yet." : "No license matches these filters."}
                </TableMessage>
              ) : (
                visible.map((license) => (
                  <TableRow
                    key={license.id}
                    {...clickableRow(
                      () => void navigate({ to: "/licenses/$licenseId", params: { licenseId: license.id } }),
                      `Open ${license.name}`,
                    )}
                  >
                    <TableCell>
                      <div>
                        <Link
                          to="/licenses/$licenseId"
                          params={{ licenseId: license.id }}
                          className="font-medium hover:underline"
                        >
                          {license.name}
                        </Link>
                      </div>
                      {license.vendor ? <div className="text-xs text-muted-foreground">{license.vendor}</div> : null}
                      {license.isArchived ? <ToneBadge tone="muted">Archived</ToneBadge> : null}
                    </TableCell>
                    <TableCell className="hidden text-sm sm:table-cell">{LICENSE_KIND_LABELS[license.kind]}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {license.seats === null ? `${license.seatsUsed} · unlimited` : `${license.seatsUsed} / ${license.seats}`}
                      {license.overAllocated ? (
                        <div>
                          <ToneBadge tone="bad">Over</ToneBadge>
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <ToneBadge tone={RENEWAL_TONES[license.renewalState]}>
                        {renewalText(license.renewalState, license.daysToRenewal, license.renewalDay, license.autoRenews)}
                      </ToneBadge>
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums md:table-cell">
                      {license.currency && license.annualCostMinor > 0 ? formatMinor(license.annualCostMinor, license.currency) : "—"}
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
      </div>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Add license</DialogTitle>
            <DialogDescription>Seats can be given to people or devices after you save.</DialogDescription>
          </DialogHeader>
          {adding ? (
            <LicenseForm
              initial={emptyLicense()}
              onDone={(licenseId) => {
                setAdding(false);
                void navigate({ to: "/licenses/$licenseId", params: { licenseId } });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <FieldReports kind="softwareLicenses" />
    </Page>
  );
}
