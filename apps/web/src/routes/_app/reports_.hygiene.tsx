import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  HYGIENE_FINDING_KIND_LABELS,
  HYGIENE_FINDING_KINDS,
  readConvexError,
  type HygieneFindingKind,
} from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ArrowLeft, Check, ClipboardCheck, Link2, RefreshCw, Sparkles, X } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageSkeleton } from "~/components/loading";
import {
  FilterSelect,
  Page,
  PageHeader,
  Section,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  Toolbar,
  formatWhen,
} from "~/components/page-kit";
import { ToneBadge } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";

export const Route = createFileRoute("/_app/reports_/hygiene")({
  head: () => ({ meta: [{ title: "Fleet hygiene · Nidus" }] }),
  component: FleetHygienePage,
});

function severityTone(sev: "high" | "medium" | "low") {
  if (sev === "high") return "bad" as const;
  if (sev === "medium") return "warn" as const;
  return "neutral" as const;
}

function FleetHygienePage() {
  const navigate = useNavigate();
  const data = useQuery(api.fleetHygiene.status, {});
  const start = useMutation(api.fleetHygiene.start);
  const setDecision = useMutation(api.fleetHygiene.setFindingDecision);
  const saveNotes = useMutation(api.fleetHygiene.saveManualNotes);
  const linkVendor = useMutation(api.fleetHygiene.linkVendorVariant);
  const createAudit = useMutation(api.auditCampaigns.create);

  const [kindFilter, setKindFilter] = useState<HygieneFindingKind | "all">("all");
  const [showResolved, setShowResolved] = useState(false);
  const [busy, setBusy] = useState<"det" | "ai" | "audit" | null>(null);
  const [notesDraft, setNotesDraft] = useState<string | null>(null);

  const run = data?.latestRun ?? null;
  const snapshot = run?.snapshot ?? null;

  const visibleFindings = useMemo(() => {
    if (!snapshot || !run) return [];
    return snapshot.findings.filter((f) => {
      if (kindFilter !== "all" && f.kind !== kindFilter) return false;
      const decision = run.decisions[f.id] ?? "open";
      if (!showResolved && decision !== "open") return false;
      return true;
    });
  }, [snapshot, run, kindFilter, showResolved]);

  if (data === undefined) {
    return <PageSkeleton variant="list" label="Loading fleet hygiene…" />;
  }

  const notesValue = notesDraft ?? run?.manualNotes ?? "";

  async function runScan(useAi: boolean) {
    setBusy(useAi ? "ai" : "det");
    try {
      await start({ useAi });
      setNotesDraft(null);
      toast.success(useAi ? "Started fleet hygiene scan with AI synthesis." : "Fleet hygiene scan completed.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not start fleet hygiene scan."));
    } finally {
      setBusy(null);
    }
  }

  async function launchGhostAudit(assetIds: string[], label: string) {
    if (assetIds.length === 0) return;
    setBusy("audit");
    try {
      const dueDay = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
      const res = await createAudit({
        name: `Ghost-asset check: ${label}`.slice(0, 110),
        dueDay,
        assetIds: assetIds as Id<"assets">[],
        note: "Triggered from Fleet hygiene to verify physical possession of assets with stale discovery or audit records.",
        sendEmails: true,
      });
      toast.success(`Launched self-audit for ${res.totalItems} assigned assets.`);
      void navigate({ to: "/audits/$campaignId", params: { campaignId: res.campaignId } });
    } catch (error) {
      toast.error(readConvexError(error, "Could not launch self-audit."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Page>
      <div className="mb-1">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to="/reports">
            <ArrowLeft />
            Reports
          </Link>
        </Button>
      </div>
      <PageHeader
        title="Fleet hygiene & ghost-asset detective"
        description="Reconciles assets against discovery, custody, repairs, acknowledgments, serials, and vendors to catch data drift."
        actions={
          data.canRun ? (
            <>
              <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void runScan(false)}>
                <RefreshCw />
                {busy === "det" ? "Scanning…" : "Run scan"}
              </Button>
              {data.aiEnabled ? (
                <Button type="button" disabled={busy !== null} onClick={() => void runScan(true)}>
                  <Sparkles />
                  {busy === "ai" ? "Analyzing…" : "Scan + AI review"}
                </Button>
              ) : null}
            </>
          ) : null
        }
      />

      {!data.aiEnabled && data.aiDisabledReason ? (
        <Alert>
          <AlertTitle>Deterministic mode</AlertTitle>
          <AlertDescription>
            {data.aiDisabledReason} Deterministic checks work without AI.
          </AlertDescription>
        </Alert>
      ) : null}

      {run?.status === "running" ? (
        <Alert>
          <AlertTitle>AI review in progress</AlertTitle>
          <AlertDescription>
            Deterministic findings are already ready below. AI prioritization ({run.readBy}) is finishing…
          </AlertDescription>
        </Alert>
      ) : null}

      {run?.status === "failed" && run.error ? (
        <Alert variant="destructive">
          <AlertTitle>AI synthesis failed</AlertTitle>
          <AlertDescription>{run.error} Your deterministic findings and notes remain intact.</AlertDescription>
        </Alert>
      ) : null}

      {!snapshot ? (
        <Alert>
          <AlertTitle>No hygiene scan yet</AlertTitle>
          <AlertDescription>
            Click Run scan to audit active assets for suspected ghost devices, MDM-vs-custody mismatches, duplicate serials, stale repairs, and unlinked vendors.
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <StatGrid>
            <StatTile
              label="Hygiene score"
              value={`${snapshot.hygieneScore}/100`}
              tone={snapshot.hygieneScore >= 85 ? "good" : snapshot.hygieneScore >= 60 ? "warn" : "bad"}
            />
            <StatTile
              label="High severity"
              value={snapshot.countsBySeverity.high}
              tone={snapshot.countsBySeverity.high > 0 ? "bad" : undefined}
            />
            <StatTile
              label="Suspected ghosts"
              value={snapshot.ghostAssetIds.length}
              tone={snapshot.ghostAssetIds.length > 0 ? "warn" : undefined}
            />
            <StatTile label="Assets scanned" value={snapshot.scannedAssets} />
          </StatGrid>

          {snapshot.ghostAssetIds.length > 0 && data.canRun ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 p-4">
              <div>
                <p className="text-sm font-medium">
                  {snapshot.ghostAssetIds.length} suspected ghost or long-unaudited{" "}
                  {snapshot.ghostAssetIds.length === 1 ? "asset" : "assets"}
                </p>
                <p className="text-xs text-muted-foreground">
                  Launch a targeted self-audit campaign to ask assigned holders to verify possession.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={busy !== null}
                onClick={() => void launchGhostAudit(snapshot.ghostAssetIds, snapshot.generatedDay)}
              >
                <ClipboardCheck />
                {busy === "audit" ? "Launching…" : "Launch ghost self-audit"}
              </Button>
            </div>
          ) : null}

          {run?.aiResult ? (
            <Section
              title="AI remediation priorities"
              description={`Generated ${formatWhen(run.updatedAt)}${run.readBy ? ` · ${run.readBy}` : ""} · Zero employee names, emails, or serial numbers sent.`}
            >
              <p className="text-sm">{run.aiResult.overview}</p>
              {run.aiResult.priorities.length > 0 ? (
                <div className="grid gap-3 md:grid-cols-2">
                  {run.aiResult.priorities.map((p) => (
                    <div key={p.id} className="flex flex-col gap-2 rounded-lg border p-4">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold">{p.title}</h3>
                        <ToneBadge tone={severityTone(p.severity)}>{p.severity}</ToneBadge>
                      </div>
                      <p className="text-xs text-muted-foreground">{p.rationale}</p>
                      <p className="text-xs font-medium">Next step: {p.recommendedAction}</p>
                    </div>
                  ))}
                </div>
              ) : null}
              {run.aiResult.vendorNormalizations.length > 0 ? (
                <div className="rounded-lg border p-4">
                  <h3 className="mb-2 text-sm font-semibold">Suggested vendor normalizations</h3>
                  <ul className="space-y-1.5 text-xs">
                    {run.aiResult.vendorNormalizations.map((g) => (
                      <li key={g.canonicalName}>
                        <span className="font-medium">{g.canonicalName}</span> ← {g.variants.join(", ")}{" "}
                        <span className="text-muted-foreground">({g.rationale})</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </Section>
          ) : null}

          <Section title="Findings" description={`Scanned ${snapshot.scannedAssets} active assets on ${snapshot.generatedDay}.`}>
            <Toolbar>
              <FilterSelect
                ariaLabel="Finding category"
                value={kindFilter}
                onValueChange={(v) => setKindFilter(v as HygieneFindingKind | "all")}
                options={[
                  { value: "all", label: `All findings (${snapshot.findings.length})` },
                  ...HYGIENE_FINDING_KINDS.map((k) => ({
                    value: k,
                    label: `${HYGIENE_FINDING_KIND_LABELS[k]} (${snapshot.countsByKind[k] ?? 0})`,
                  })),
                ]}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setShowResolved((v) => !v)}
              >
                {showResolved ? "Hide resolved/dismissed" : "Show resolved/dismissed"}
              </Button>
            </Toolbar>

            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Severity</TableHead>
                    <TableHead>Finding</TableHead>
                    <TableHead className="hidden md:table-cell">Assets</TableHead>
                    <TableHead className="w-56 text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleFindings.length === 0 ? (
                    <TableMessage colSpan={4}>No open hygiene findings in this category.</TableMessage>
                  ) : (
                    visibleFindings.map((finding) => {
                      const decision = run?.decisions[finding.id] ?? "open";
                      return (
                        <TableRow key={finding.id}>
                          <TableCell>
                            <div className="flex flex-col gap-1">
                              <ToneBadge tone={severityTone(finding.severity)}>{finding.severity}</ToneBadge>
                              <span className="text-[11px] text-muted-foreground">
                                {HYGIENE_FINDING_KIND_LABELS[finding.kind]}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <p className="text-sm font-medium">{finding.title}</p>
                            <p className="text-xs text-muted-foreground">{finding.detail}</p>
                          </TableCell>
                          <TableCell className="hidden md:table-cell">
                            <div className="flex flex-wrap gap-1">
                              {finding.assetTags.slice(0, 4).map((tag, idx) => {
                                const assetId = finding.assetIds[idx];
                                return assetId ? (
                                  <Link
                                    key={assetId}
                                    to="/assets/$assetId"
                                    params={{ assetId }}
                                    className="rounded border px-1.5 py-0.5 font-mono text-[11px] hover:bg-accent"
                                  >
                                    {tag}
                                  </Link>
                                ) : null;
                              })}
                              {finding.assetIds.length > 4 ? (
                                <span className="text-xs text-muted-foreground">
                                  +{finding.assetIds.length - 4} more
                                </span>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex flex-wrap justify-end gap-1.5">
                              {finding.kind === "unlinked_vendor" &&
                              finding.rawVendorName &&
                              finding.suggestedVendorId &&
                              data.canRun ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    void linkVendor({
                                      rawVendorName: finding.rawVendorName!,
                                      vendorId: finding.suggestedVendorId as Id<"vendors">,
                                    })
                                      .then((r) => {
                                        toast.success(`Linked ${r.updated} assets to ${finding.suggestedVendorName}.`);
                                        if (run) {
                                          void setDecision({
                                            runId: run.id,
                                            findingId: finding.id,
                                            decision: "resolved",
                                          });
                                        }
                                      })
                                      .catch((e: unknown) => toast.error(readConvexError(e, "Could not link vendor.")))
                                  }
                                >
                                  <Link2 />
                                  Link {finding.suggestedVendorName}
                                </Button>
                              ) : null}
                              {data.canRun && run ? (
                                decision === "open" ? (
                                  <>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() =>
                                        void setDecision({
                                          runId: run.id,
                                          findingId: finding.id,
                                          decision: "resolved",
                                        })
                                      }
                                    >
                                      <Check />
                                      Resolve
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() =>
                                        void setDecision({
                                          runId: run.id,
                                          findingId: finding.id,
                                          decision: "dismissed",
                                        })
                                      }
                                    >
                                      <X />
                                      Dismiss
                                    </Button>
                                  </>
                                ) : (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() =>
                                      void setDecision({ runId: run.id, findingId: finding.id, decision: "open" })
                                    }
                                  >
                                    Reopen ({decision})
                                  </Button>
                                )
                              ) : null}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </TableFrame>
          </Section>

          {run && data.canRun ? (
            <Section title="Audit notes" description="Preserved across retries and AI failures.">
              <div className="flex flex-col gap-2">
                <Textarea
                  rows={3}
                  placeholder="Record investigation notes or follow-ups for this hygiene pass…"
                  value={notesValue}
                  onChange={(e) => setNotesDraft(e.target.value)}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="self-start"
                  onClick={() =>
                    void saveNotes({ runId: run.id, notes: notesValue })
                      .then(() => toast.success("Notes saved."))
                      .catch((e: unknown) => toast.error(readConvexError(e, "Could not save notes.")))
                  }
                >
                  Save notes
                </Button>
              </div>
            </Section>
          ) : null}
        </>
      )}
    </Page>
  );
}
