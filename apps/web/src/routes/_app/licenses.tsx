import { useMyAccess } from "~/components/access-gate";
import { useScoped } from "~/components/scope-notice";
import { FieldReports } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import { LICENSE_KIND_LABELS, formatMinor, type RenewalState } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ChevronRight, Plus } from "lucide-react";
import { useState } from "react";
import { CheckField } from "~/components/check-field";
import { LicenseForm, emptyLicense } from "~/components/license-form";
import { PageSkeleton, TableSkeleton } from "~/components/loading";
import { Page, PageHeader, StatGrid, StatTile, TableFrame, TableMessage, Toolbar, clickableRow } from "~/components/page-kit";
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

function LicenseList() {
  const navigate = useNavigate();
  const access = useMyAccess();
  const scoped = useScoped();
  const [archived, setArchived] = useState(false);
  const [adding, setAdding] = useState(false);
  const listed = useQuery(api.licenses.list, archived ? { includeArchived: true } : {});

  return (
    <Page>
      <PageHeader
        title="Licenses"
        description="Software licenses and SaaS subscriptions: how many seats you pay for, who holds them, and when each renews."
        actions={
          <>
            {!scoped && access?.permissions.includes("discovery.read") ? (
              <Button asChild variant="outline"><Link to="/discovery" search={{ view: "saas" }}>SaaS apps</Link></Button>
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
          <StatTile label="Licenses" value={listed.totals.count} />
          <StatTile label="Renewing in 30 days" value={listed.totals.renewingSoon} tone={listed.totals.renewingSoon > 0 ? "warn" : undefined} />
          <StatTile label="Over their seat count" value={listed.totals.overAllocated} tone={listed.totals.overAllocated > 0 ? "bad" : undefined} />
          <StatTile
            label="Yearly cost"
            value={listed.totals.annualCurrency ? formatMinor(listed.totals.annualCostMinor, listed.totals.annualCurrency) : "—"}
            hint={listed.totals.mixedCurrencies ? `${listed.totals.annualCurrency} licenses only` : undefined}
          />
        </StatGrid>
      ) : null}
      <Toolbar>
        <CheckField id="licenses-archived" label="Archived" checked={archived} onCheckedChange={setArchived} />
      </Toolbar>
      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>License</TableHead>
              <TableHead className="hidden sm:table-cell">Type</TableHead>
              <TableHead className="text-right">Seats</TableHead>
              <TableHead>Renewal</TableHead>
              <TableHead className="hidden md:table-cell text-right">Per year</TableHead>
              <TableHead className="w-8" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {listed === undefined ? (
              <TableSkeleton colSpan={6} label="Loading licenses…" />
            ) : listed.licenses.length === 0 ? (
              <TableMessage colSpan={6}>No licenses yet.</TableMessage>
            ) : (
              listed.licenses.map((license) => (
                <TableRow key={license.id} {...clickableRow(() => void navigate({ to: "/licenses/$licenseId", params: { licenseId: license.id } }))}>
                  <TableCell>
                    <div className="font-medium">{license.name}</div>
                    {license.vendor ? <div className="text-xs text-muted-foreground">{license.vendor}</div> : null}
                    {license.isArchived ? <ToneBadge tone="muted">Archived</ToneBadge> : null}
                  </TableCell>
                  <TableCell className="hidden sm:table-cell text-sm">{LICENSE_KIND_LABELS[license.kind]}</TableCell>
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
                  <TableCell className="hidden md:table-cell text-right tabular-nums">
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
