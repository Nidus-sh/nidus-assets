import { api } from "@itam/convex/api";
import {
  COMPLIANCE_STATE_LABELS,
  ENCRYPTION_STATE_LABELS,
  OS_EOL_STATUS_LABELS,
  type ComplianceState,
  type EncryptionState,
  type OsEolStatus,
} from "@itam/shared";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { ArrowLeft, ShieldAlert, ShieldCheck } from "lucide-react";
import { useMemo, useState } from "react";
import { useMyAccess } from "~/components/access-gate";
import { PageSkeleton } from "~/components/loading";
import {
  FilterSelect,
  Page,
  PageHeader,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  formatDate,
} from "~/components/page-kit";
import { Input } from "~/components/ui/input";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";

export const Route = createFileRoute("/_app/reports_/posture")({
  head: () => ({ meta: [{ title: "Endpoint posture · Nidus" }] }),
  component: EndpointPosturePage,
});

function encryptionTone(state: EncryptionState): Tone {
  if (state === "encrypted") return "good";
  if (state === "not_encrypted") return "bad";
  return "muted";
}

function complianceTone(state: ComplianceState): Tone {
  if (state === "compliant") return "good";
  if (state === "noncompliant") return "bad";
  if (state === "in_grace_period") return "warn";
  return "muted";
}

function eolTone(status: OsEolStatus): Tone {
  if (status === "supported") return "good";
  if (status === "approaching_eol") return "warn";
  if (status === "eol") return "bad";
  return "muted";
}

function EndpointPosturePage() {
  const access = useMyAccess();
  const allowed = access?.permissions.includes("assets.read") ?? false;
  const data = useQuery(api.endpointPosture.overview, allowed ? {} : "skip");
  const [tab, setTab] = useState("endpoints");
  const [search, setSearch] = useState("");
  const [riskFilter, setRiskFilter] = useState("all");

  const filteredEndpoints = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.endpoints.filter((ep) => {
      if (riskFilter === "issues" && ep.riskScore === 0) return false;
      if (riskFilter === "eol" && ep.eolStatus !== "eol" && ep.eolStatus !== "approaching_eol") return false;
      if (riskFilter === "unencrypted" && ep.encryptionState !== "not_encrypted") return false;
      if (riskFilter === "noncompliant" && ep.complianceState !== "noncompliant") return false;
      if (!q) return true;
      return (
        ep.assetTag.toLowerCase().includes(q) ||
        ep.name.toLowerCase().includes(q) ||
        (ep.osDisplay?.toLowerCase().includes(q) ?? false) ||
        (ep.assigneeName?.toLowerCase().includes(q) ?? false) ||
        (ep.locationName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [data, search, riskFilter]);

  const eolEndpoints = useMemo(
    () => (data?.endpoints ?? []).filter((ep) => ep.eolStatus === "eol" || ep.eolStatus === "approaching_eol"),
    [data],
  );

  const filteredSoftware = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    if (!q) return data.softwareSam;
    return data.softwareSam.filter(
      (sw) =>
        sw.name.toLowerCase().includes(q) ||
        (sw.publisher?.toLowerCase().includes(q) ?? false) ||
        (sw.matchedLicenseName?.toLowerCase().includes(q) ?? false),
    );
  }, [data, search]);

  if (access === undefined || (allowed && data === undefined)) {
    return <PageSkeleton variant="list" label="Loading endpoint posture…" />;
  }
  if (!allowed || !data) {
    return (
      <Alert>
        <AlertTitle>Endpoint posture is closed</AlertTitle>
        <AlertDescription>Viewing endpoint security posture requires the assets read permission.</AlertDescription>
      </Alert>
    );
  }

  const { summary } = data;
  const unlicensedApps = data.softwareSam.filter((sw) => sw.unlicensed).length;
  const overSubscribedApps = data.softwareSam.filter((sw) => sw.overSubscribed).length;
  const securityRisks = summary.unencrypted + summary.noncompliant;

  return (
    <Page>
      <PageHeader
        title="Endpoint posture & OS lifecycle"
        description="Disk encryption, compliance posture, OS end-of-life exposure, and installed desktop software reconciliation across active assets."
        actions={
          <Button variant="outline" asChild>
            <Link to="/reports">
              <ArrowLeft />
              Reports
            </Link>
          </Button>
        }
      />

      <StatGrid>
        <StatTile
          label="Active endpoints"
          value={summary.total}
          hint={`${summary.encrypted} encrypted · ${summary.compliant} compliant`}
        />
        <StatTile
          label="Security risks"
          value={securityRisks}
          tone={securityRisks > 0 ? "bad" : "good"}
          hint={`${summary.unencrypted} unencrypted · ${summary.noncompliant} non-compliant`}
        />
        <StatTile
          label="OS end of life"
          value={summary.eolCount + summary.approachingEolCount}
          tone={summary.eolCount > 0 ? "bad" : summary.approachingEolCount > 0 ? "warn" : "good"}
          hint={`${summary.eolCount} past EOL · ${summary.approachingEolCount} within 180 days`}
        />
        <StatTile
          label="Desktop software SAM"
          value={data.softwareSam.length}
          tone={overSubscribedApps > 0 ? "bad" : unlicensedApps > 0 ? "warn" : undefined}
          hint={`${overSubscribedApps} over-subscribed · ${unlicensedApps} unlicensed`}
        />
      </StatGrid>

      <Tabs value={tab} onValueChange={setTab} className="gap-4">
        <TabsList>
          <TabsTrigger value="endpoints">Endpoints ({data.endpoints.length})</TabsTrigger>
          <TabsTrigger value="eol">OS EOL risk ({eolEndpoints.length})</TabsTrigger>
          <TabsTrigger value="software">Installed software SAM ({data.softwareSam.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="endpoints" className="flex flex-col gap-3">
          <Toolbar>
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tag, name, OS, holder, location…"
              className="max-w-sm"
            />
            <FilterSelect
              id="posture-risk-filter"
              ariaLabel="Filter endpoints"
              value={riskFilter}
              onValueChange={setRiskFilter}
              placeholder="All endpoints"
              options={[
                { value: "all", label: "All endpoints" },
                { value: "issues", label: "Any risk" },
                { value: "eol", label: "OS EOL / approaching" },
                { value: "unencrypted", label: "Not encrypted" },
                { value: "noncompliant", label: "Non-compliant" },
              ]}
            />
          </Toolbar>

          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Asset</TableHead>
                  <TableHead>Operating system</TableHead>
                  <TableHead>OS lifecycle</TableHead>
                  <TableHead>Encryption</TableHead>
                  <TableHead>Compliance</TableHead>
                  <TableHead className="hidden md:table-cell">Specs</TableHead>
                  <TableHead className="hidden lg:table-cell">Last check-in</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredEndpoints.length === 0 ? (
                  <TableMessage colSpan={7}>
                    {data.endpoints.length === 0
                      ? "No active assets found."
                      : "No endpoints match the current filter."}
                  </TableMessage>
                ) : (
                  filteredEndpoints.map((ep) => (
                    <TableRow key={ep.assetId}>
                      <TableCell>
                        <Link
                          to="/assets/$assetId"
                          params={{ assetId: ep.assetId }}
                          className="font-medium text-primary hover:underline"
                        >
                          <span className="font-mono text-xs">{ep.assetTag}</span> · {ep.name}
                        </Link>
                        <div className="text-xs text-muted-foreground">
                          {[ep.assigneeName, ep.locationName].filter(Boolean).join(" · ") || "Unassigned"}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">{ep.osDisplay ?? <span className="text-muted-foreground">—</span>}</TableCell>
                      <TableCell>
                        <ToneBadge tone={eolTone(ep.eolStatus)}>{OS_EOL_STATUS_LABELS[ep.eolStatus]}</ToneBadge>
                        {ep.eolDay ? (
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            {ep.eolDay}
                            {ep.daysRemaining !== null
                              ? ep.daysRemaining < 0
                                ? ` (${Math.abs(ep.daysRemaining)}d ago)`
                                : ` (${ep.daysRemaining}d left)`
                              : ""}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <ToneBadge tone={encryptionTone(ep.encryptionState)}>
                          {ENCRYPTION_STATE_LABELS[ep.encryptionState]}
                        </ToneBadge>
                      </TableCell>
                      <TableCell>
                        <ToneBadge tone={complianceTone(ep.complianceState)}>
                          {COMPLIANCE_STATE_LABELS[ep.complianceState]}
                        </ToneBadge>
                      </TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                        {[
                          ep.ramGb !== null ? `${ep.ramGb} GB RAM` : null,
                          ep.storageFreeGb !== null && ep.storageTotalGb !== null
                            ? `${ep.storageFreeGb}/${ep.storageTotalGb} GB free`
                            : null,
                          ep.batteryHealthPct !== null ? `${ep.batteryHealthPct}% battery` : null,
                          ep.softwareCount > 0 ? `${ep.softwareCount} apps` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "—"}
                      </TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
                        {ep.lastCheckInAt ? formatDate(ep.lastCheckInAt) : "—"}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableFrame>
        </TabsContent>

        <TabsContent value="eol" className="flex flex-col gap-3">
          {eolEndpoints.length === 0 ? (
            <Alert>
              <ShieldCheck className="size-4" />
              <AlertTitle>No OS end-of-life exposure detected</AlertTitle>
              <AlertDescription>
                None of the active endpoints with reported OS versions are past end of life or within 180 days of EOL.
              </AlertDescription>
            </Alert>
          ) : (
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Asset</TableHead>
                    <TableHead>Operating system</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>EOL date</TableHead>
                    <TableHead>Holder</TableHead>
                    <TableHead>Location</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {eolEndpoints.map((ep) => (
                    <TableRow key={ep.assetId}>
                      <TableCell>
                        <Link
                          to="/assets/$assetId"
                          params={{ assetId: ep.assetId }}
                          className="font-medium text-primary hover:underline"
                        >
                          <span className="font-mono text-xs">{ep.assetTag}</span> · {ep.name}
                        </Link>
                      </TableCell>
                      <TableCell>{ep.osDisplay}</TableCell>
                      <TableCell>
                        <ToneBadge tone={eolTone(ep.eolStatus)}>{OS_EOL_STATUS_LABELS[ep.eolStatus]}</ToneBadge>
                      </TableCell>
                      <TableCell className="text-sm tabular-nums">
                        {ep.eolDay ?? "—"}
                        {ep.daysRemaining !== null ? (
                          <span className="ml-1 text-xs text-muted-foreground">
                            ({ep.daysRemaining < 0 ? `${Math.abs(ep.daysRemaining)}d overdue` : `${ep.daysRemaining}d`})
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-muted-foreground">{ep.assigneeName ?? "—"}</TableCell>
                      <TableCell className="text-muted-foreground">{ep.locationName ?? "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableFrame>
          )}
        </TabsContent>

        <TabsContent value="software" className="flex flex-col gap-3">
          <Toolbar>
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search installed software or license…"
              className="max-w-sm"
            />
          </Toolbar>
          <TableFrame>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Software title</TableHead>
                  <TableHead>Installs</TableHead>
                  <TableHead>Matched license</TableHead>
                  <TableHead>Licensed seats</TableHead>
                  <TableHead>SAM status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredSoftware.length === 0 ? (
                  <TableMessage colSpan={5}>
                    {data.softwareSam.length === 0
                      ? "No installed software reported yet. Add software on an asset's Security & software tab or push telemetry via POST /api/v1/assets/{tag}/telemetry."
                      : "No software matches your search."}
                  </TableMessage>
                ) : (
                  filteredSoftware.map((sw) => (
                    <TableRow key={sw.nameKey}>
                      <TableCell>
                        <div className="font-medium">{sw.name}</div>
                        {sw.publisher ? <div className="text-xs text-muted-foreground">{sw.publisher}</div> : null}
                      </TableCell>
                      <TableCell className="tabular-nums font-medium">{sw.installCount}</TableCell>
                      <TableCell>
                        {sw.matchedLicenseName ? (
                          <Link to="/licenses" className="text-primary hover:underline">
                            {sw.matchedLicenseName}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">No matching license</span>
                        )}
                      </TableCell>
                      <TableCell className="tabular-nums text-muted-foreground">
                        {sw.licenseSeats !== null ? sw.licenseSeats : sw.matchedLicenseName ? "Unlimited" : "—"}
                      </TableCell>
                      <TableCell>
                        {sw.overSubscribed ? (
                          <ToneBadge tone="bad">
                            <ShieldAlert className="mr-1 inline size-3" />
                            Over-subscribed
                          </ToneBadge>
                        ) : sw.unlicensed ? (
                          <ToneBadge tone="warn">Unlicensed</ToneBadge>
                        ) : (
                          <ToneBadge tone="good">Licensed</ToneBadge>
                        )}
                      </TableCell>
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
