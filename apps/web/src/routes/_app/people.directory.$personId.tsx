import { RecordFields } from "~/components/record-fields";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ConvexError } from "convex/values";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { PageSkeleton, TableBlockSkeleton } from "~/components/loading";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { ChevronRight } from "lucide-react";
import { Initials } from "~/components/initials";
import { DetailList, Page, PageHeader, Section, StatGrid, StatTile, formatWhen } from "~/components/page-kit";
import { PersonReceipts } from "~/components/receipts";
import { IssuedStock, LIFECYCLE_LABELS, LifecycleActions, PersonAssets, lifecycleTone } from "~/components/person-assets";
import { ToneBadge } from "~/components/status-badges";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";

export const Route = createFileRoute("/_app/people/directory/$personId")({
  component: DirectoryPersonPage,
});

type Field = "displayName" | "jobTitle" | "department" | "officeLocation" | "costCenter" | "managerEntraId";

const LABELS: Record<Field, string> = {
  displayName: "Name",
  jobTitle: "Job title",
  department: "Department",
  officeLocation: "Office",
  costCenter: "Cost center",
  managerEntraId: "Manager",
};

function errorText(error: unknown) {
  if (error instanceof ConvexError) {
    const data = error.data as { message?: string } | string;
    return typeof data === "string" ? data : (data.message ?? "Request failed.");
  }
  return "Request failed.";
}

function DirectoryPersonPage() {
  const { personId } = Route.useParams();
  const data = useQuery(api.directory.getPerson, { personId: personId as Id<"directoryPeople"> });
  const account = useQuery(api.people.get, data?.person.userId ? { userId: data.person.userId } : "skip");
  // Custody and stock held by the directory row and the account (#65); works without an account.
  const holdings = useQuery(api.people.directoryHoldings, { personId: personId as Id<"directoryPeople"> });
  if (data === undefined) return <PageSkeleton variant="detail" label="Loading person…" />;
  const { person, overrides, canEdit, editingEnabled, syncCostCenter, directReports, directReportsCapped } = data;
  const reportCount = `${directReports.length}${directReportsCapped ? "+" : ""}`;
  const fields: Field[] = ["displayName", "jobTitle", "department", "officeLocation", ...(syncCostCenter ? (["costCenter"] as const) : []), "managerEntraId"];
  const current = (field: Field) => (field === "managerEntraId" ? (person.manager?.displayName ?? null) : (person[field] ?? null));
  const holding = holdings?.currentAssets.length ?? 0;
  const unsigned = holdings?.currentAssets.filter((row) => !row.handoffComplete).length ?? 0;
  const hasHoldings = holding > 0 || (holdings?.history.length ?? 0) > 0 || (holdings?.stockIssued.length ?? 0) > 0;

  return (
    <Page>
      <PageHeader
        eyebrow={
          <span className="flex items-center gap-1">
            <Link to="/people" className="hover:text-foreground hover:underline">
              People
            </Link>
            <ChevronRight className="size-3" />
          </span>
        }
        title={
          <span className="flex items-center gap-3">
            <Initials name={person.displayName} className="size-10 text-sm" />
            {person.displayName}
          </span>
        }
        description={
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <ToneBadge tone={person.status === "active" ? "good" : person.status === "disabled" ? "warn" : "muted"}>
              {person.status.charAt(0).toUpperCase() + person.status.slice(1)}
            </ToneBadge>
            {person.userType === "Guest" ? <ToneBadge tone="info">Guest</ToneBadge> : null}
            {person.userId ? null : <ToneBadge tone="muted">No Nidus account</ToneBadge>}
            {person.unlicensed ? <ToneBadge tone="muted">Unlicensed</ToneBadge> : null}
            {account ? (
              <ToneBadge tone={lifecycleTone(account.person.lifecycle)}>{LIFECYCLE_LABELS[account.person.lifecycle]}</ToneBadge>
            ) : null}
            <span className="break-all">{person.mail ?? person.userPrincipalName}</span>
          </span>
        }
        actions={
          account && person.userId ? <LifecycleActions userId={person.userId} lifecycle={account.person.lifecycle} /> : null
        }
      />

      {person.departedWithAssets > 0 ? (
        <Alert variant="destructive">
          <AlertTitle>Left the directory with assets</AlertTitle>
          <AlertDescription>
            {person.departedWithAssets} asset{person.departedWithAssets === 1 ? " is" : "s are"} still assigned. Return each one
            from its asset page.
          </AlertDescription>
        </Alert>
      ) : null}

      <StatGrid>
        <StatTile label="Holding" value={holdings ? holding : "—"} hint="Assets assigned now" />
        <StatTile
          label="Unsigned"
          value={holdings ? unsigned : "—"}
          tone={unsigned > 0 ? "warn" : undefined}
          hint={person.userId ? "Handoffs not signed" : "Signed at first sign-in"}
        />
        <StatTile label="Direct reports" value={reportCount} />
        <StatTile
          label="Last synced"
          value={<span className="text-lg">{formatWhen(person.lastSyncedAt)}</span>}
          hint={person.accountEnabled ? "Account enabled" : "Account disabled"}
        />
      </StatGrid>

      <Tabs defaultValue={holding > 0 ? "assets" : "profile"} className="gap-4">
        <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] sm:w-auto">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          {person.userId || hasHoldings ? <TabsTrigger value="assets">Assets</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="profile">
          <div className="grid gap-6 lg:grid-cols-2">
            <Section
              title="Profile"
              description={editingEnabled ? "Edits here stay in Nidus. The directory value is kept." : "Editing is off. These follow the directory."}
            >
              <div className="flex flex-col divide-y rounded-lg border px-4 pt-3">
                {fields.map((field) => (
                  <FieldRow
                    key={field}
                    personId={person.id}
                    field={field}
                    value={current(field)}
                    override={overrides[field]}
                    canEdit={canEdit}
                  />
                ))}
              </div>
            </Section>
            <Section title="From the directory" description="Read-only. Updated from Entra on every sync.">
              <div className="rounded-lg border p-4">
                <DetailList
                  items={[
                    ["Employee ID", person.employeeId],
                    ["Company", person.companyName],
                    ...(syncCostCenter ? ([["Division", person.division]] as Array<[string, string | null | undefined]>) : []),
                    ["City", [person.city, person.country].filter(Boolean).join(", ") || null],
                    ["Account", person.accountEnabled ? "Enabled" : "Disabled"],
                    ["Last synced", new Date(person.lastSyncedAt).toLocaleString()],
                  ]}
                />
                {directReports.length > 0 ? (
                  <DirectReports reports={directReports} count={reportCount} capped={directReportsCapped} />
                ) : null}
              </div>
            </Section>
          </div>
        </TabsContent>
        {person.userId || hasHoldings ? (
          <TabsContent value="assets" className="flex flex-col gap-6">
            {holdings ? (
              <>
                <PersonAssets current={holdings.currentAssets} history={holdings.history} />
                <IssuedStock rows={holdings.stockIssued} />
                <PersonReceipts personId={person.id} {...(person.userId ? { userId: person.userId } : {})} />
              </>
            ) : (
              <TableBlockSkeleton rows={4} columns={3} />
            )}
          </TabsContent>
        ) : null}
      </Tabs>
      <RecordFields key={personId} kind="directoryPeople" id={personId} />
    </Page>
  );
}

function FieldRow(props: {
  personId: Id<"directoryPeople">;
  field: Field;
  value: string | null;
  override?: { displayValue: string | null; directoryValue: string | null; editedBy: string | null; editedAt: number };
  canEdit: boolean;
}) {
  const edit = useMutation(api.directory.editPerson);
  const reset = useMutation(api.directory.resetField);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(props.value ?? "");
  const [managerSearch, setManagerSearch] = useState("");
  const isManager = props.field === "managerEntraId";
  const matches = useQuery(api.directory.searchPeople, isManager && editing && managerSearch.trim() ? { search: managerSearch } : "skip");

  const save = async (value: string) => {
    try {
      await edit({ personId: props.personId, field: props.field, value });
      setEditing(false);
      toast.success(`${LABELS[props.field]} saved.`);
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  const onReset = async () => {
    try {
      await reset({ personId: props.personId, field: props.field });
      toast.success("Reset to the directory value.");
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <div className="flex flex-col gap-1 py-3 first:pt-0" data-testid={`field-${props.field}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs text-muted-foreground">{LABELS[props.field]}</div>
          {!editing ? <div className="text-sm">{props.value ?? "—"}</div> : null}
        </div>
        {props.canEdit && !editing ? (
          <Button size="sm" variant="ghost" onClick={() => { setDraft(props.value ?? ""); setEditing(true); }}>
            Edit
          </Button>
        ) : null}
      </div>
      {editing && !isManager ? (
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void save(draft); }}>
          <Input aria-label={LABELS[props.field]} value={draft} onChange={(event) => setDraft(event.target.value)} autoFocus />
          <Button type="submit" size="sm">Save</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
        </form>
      ) : null}
      {editing && isManager ? (
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <Input aria-label="Search for a manager" placeholder="Search by name" value={managerSearch} onChange={(event) => setManagerSearch(event.target.value)} autoFocus />
            <Button type="button" size="sm" variant="ghost" onClick={() => void save("")}>No manager</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
          {(matches ?? []).filter((m) => m.id !== props.personId).map((match) => (
            <Button key={match.id} type="button" size="sm" variant="outline" className="justify-start" onClick={() => void save(match.id)}>
              {match.displayName}
              {match.jobTitle ? <span className="text-muted-foreground"> · {match.jobTitle}</span> : null}
            </Button>
          ))}
        </div>
      ) : null}
      {props.override ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="secondary">Edited</Badge>
          <span>
            by {props.override.editedBy ?? "someone"} · {new Date(props.override.editedAt).toLocaleDateString()} · directory value:{" "}
            {props.override.directoryValue ?? "empty"}
          </span>
          {props.canEdit ? (
            <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => void onReset()}>
              Reset to directory value
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const REPORTS_PREVIEW = 8;

/** Compact two-column list; long teams show a preview and expand into a scroll box. */
function DirectReports({
  reports,
  count,
  capped,
}: {
  reports: Array<{ id: Id<"directoryPeople">; displayName: string }>;
  count: string;
  capped: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? reports : reports.slice(0, REPORTS_PREVIEW);
  const hidden = reports.length - shown.length;
  return (
    <div className="mt-4 border-t pt-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <span className="text-xs text-muted-foreground">Direct reports</span>
        <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
      </div>
      <ul className={expanded ? "grid max-h-80 gap-1 overflow-y-auto pr-1 sm:grid-cols-2" : "grid gap-1 sm:grid-cols-2"}>
        {shown.map((report) => (
          <li key={report.id} className="min-w-0">
            <Link
              to="/people/directory/$personId"
              params={{ personId: report.id }}
              className="flex items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-muted"
            >
              <Initials name={report.displayName} className="size-6 text-[10px]" />
              <span className="truncate">{report.displayName}</span>
            </Link>
          </li>
        ))}
      </ul>
      {reports.length > REPORTS_PREVIEW ? (
        <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => setExpanded((value) => !value)}>
          {expanded ? "Show fewer" : `Show ${hidden} more`}
        </Button>
      ) : null}
      {expanded && capped ? (
        <p className="mt-1 text-xs text-muted-foreground">Showing the first 50 reports.</p>
      ) : null}
    </div>
  );
}
