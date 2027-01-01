import { api } from "@itam/convex/api";
import { useMyAccess } from "~/components/access-gate";
import { readConvexError } from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  Page,
  PageHeader,
  SearchInput,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  formatWhen,
} from "~/components/page-kit";
import { PageSkeleton } from "~/components/loading";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";

export const Route = createFileRoute("/_app/admin/audit")({
  head: () => ({ meta: [{ title: "Audit and recovery · Nidus" }] }),
  component: AuditPage,
});

/** "custody.assigned" -> "Custody assigned"; "catalog.asset_created" -> "Asset created". */
function actionLabel(action: string) {
  const [area, rest] = action.includes(".") ? action.split(".", 2) : ["", action];
  const words = (rest ?? action).replace(/_/g, " ");
  const prefix = area === "catalog" || area === "rbac" || area === "dev" ? "" : `${area} `;
  const text = `${prefix}${words}`.trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function actionTone(action: string) {
  if (/delete|purge|archiv|removed|written|revok/.test(action)) return "bad" as const;
  if (/created|uploaded|added|restored|signed/.test(action)) return "good" as const;
  if (/assigned|returned|transferred|moved/.test(action)) return "info" as const;
  return "neutral" as const;
}

function AuditPage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("admin.access") ?? false;
  const audit = useQuery(api.reporting.listAudit, allowed ? {} : "skip");
  const recovery = useQuery(api.reporting.recoveryHistory, allowed ? {} : "skip");
  const check = useMutation(api.reporting.recoveryCheck);
  const [search, setSearch] = useState("");
  const [checking, setChecking] = useState(false);

  if (access === undefined || (allowed && (audit === undefined || recovery === undefined))) {
    return <PageSkeleton variant="list" label="Loading audit…" />;
  }
  if (!allowed || !audit || !recovery) {
    return (
      <Alert>
        <AlertTitle>Administration is closed</AlertTitle>
        <AlertDescription>Audit and recovery checks require the Admin role.</AlertDescription>
      </Alert>
    );
  }

  const latest = recovery.checks[0] ?? null;
  const term = search.trim().toLowerCase();
  const events = audit.events.filter(
    (event) =>
      !term ||
      event.action.toLowerCase().includes(term) ||
      event.actorName.toLowerCase().includes(term) ||
      event.entityTable.toLowerCase().includes(term) ||
      (event.detail ?? "").toLowerCase().includes(term),
  );

  return (
    <Page>
      <PageHeader
        title="Audit and recovery"
        description="Every change in this company, and a recovery posture check against the backup targets."
        actions={
          <Button
            type="button"
            variant="outline"
            disabled={checking}
            onClick={() => {
              setChecking(true);
              void check({})
                .then((result) => toast.success(`Recovery posture: ${result.posture}.`))
                .catch((error: unknown) => toast.error(readConvexError(error, "Could not record the check.")))
                .finally(() => setChecking(false));
            }}
          >
            <ShieldCheck />
            {checking ? "Checking…" : "Run recovery check"}
          </Button>
        }
      />

      <StatGrid>
        <StatTile label="Recent events" value={audit.events.length} hint="Latest 250" />
        <StatTile
          label="Recovery posture"
          value={<span className="text-lg">{latest ? latest.posture.charAt(0).toUpperCase() + latest.posture.slice(1) : "Not checked"}</span>}
          tone={latest ? (latest.posture === "gap" ? "bad" : "good") : undefined}
          hint={latest ? formatWhen(latest.checkedAt) : undefined}
        />
        <StatTile label="Recovery point" value={`${recovery.rpoHours}h`} hint="Target RPO" />
        <StatTile label="Recovery time" value={`${recovery.rtoHours}h`} hint="Target RTO" />
      </StatGrid>

      <Tabs defaultValue="events" className="gap-4">
        <TabsList>
          <TabsTrigger value="events">Activity</TabsTrigger>
          <TabsTrigger value="recovery">Recovery checks</TabsTrigger>
        </TabsList>

        <TabsContent value="events" className="flex flex-col gap-3">
          <Toolbar>
            <SearchInput value={search} onChange={setSearch} placeholder="Search action, person, or detail" />
          </Toolbar>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Action</TableHead>
                  <TableHead>By</TableHead>
                  <TableHead className="hidden lg:table-cell">Detail</TableHead>
                  <TableHead className="text-right">When</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.length === 0 ? (
                  <TableMessage colSpan={4}>{audit.events.length === 0 ? "No audit events yet." : "No event matches that search."}</TableMessage>
                ) : (
                  events.map((event) => (
                    <TableRow key={event.id}>
                      <TableCell>
                        <ToneBadge tone={actionTone(event.action)}>{actionLabel(event.action)}</ToneBadge>
                        <div className="mt-1 font-mono text-xs text-muted-foreground">{event.entityTable}</div>
                      </TableCell>
                      <TableCell>{event.actorName}</TableCell>
                      <TableCell className="hidden max-w-md truncate font-mono text-xs text-muted-foreground lg:table-cell">
                        {event.detail || "—"}
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap text-muted-foreground">{formatWhen(event.createdAt)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </TabsContent>

        <TabsContent value="recovery" className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            A check records posture against a provisional RPO of {recovery.rpoHours} hours and RTO of {recovery.rtoHours} hours.
            It does not restore data, delete rows, or archive assets.
            {latest?.notes ? ` Latest: ${latest.notes}` : ""}
          </p>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Posture</TableHead>
                  <TableHead className="text-right">Active</TableHead>
                  <TableHead className="text-right">Archived</TableHead>
                  <TableHead className="text-right">Missing files</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recovery.checks.length === 0 ? (
                  <TableMessage colSpan={5}>No check has been recorded yet.</TableMessage>
                ) : (
                  recovery.checks.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="text-muted-foreground">{formatWhen(row.checkedAt)}</TableCell>
                      <TableCell>
                        <ToneBadge tone={row.posture === "gap" ? "bad" : "good"}>{row.posture}</ToneBadge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{row.activeAssets}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.archivedAssets}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.attachmentsMissingStorage}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </TabsContent>
      </Tabs>
    </Page>
  );
}
