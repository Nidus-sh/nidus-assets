import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  AUDIT_CAMPAIGN_STATUS_LABELS,
  isAuditIssueResponse,
  readConvexError,
  type AuditResponseStatus,
} from "@itam/shared";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ArrowLeft, BellRing, Check, CheckCircle2, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { PageSkeleton } from "~/components/loading";
import {
  FilterSelect,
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
import { formatDay } from "~/components/projects-kit";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";

export const Route = createFileRoute("/_app/audits_/$campaignId")({
  head: () => ({ meta: [{ title: "Self-audit campaign · Nidus" }] }),
  component: AuditCampaignDetailPage,
});

function AuditCampaignDetailPage() {
  const { campaignId } = Route.useParams();
  const data = useQuery(api.auditCampaigns.get, { campaignId: campaignId as Id<"auditCampaigns"> });
  const remind = useMutation(api.auditCampaigns.remindPending);
  const setStatus = useMutation(api.auditCampaigns.setStatus);
  const resolveIssue = useMutation(api.auditCampaigns.resolveIssue);

  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState<"all" | "pending" | "confirmed" | "issues">("all");
  const [reminding, setReminding] = useState(false);

  const filtered = useMemo(() => {
    if (!data) return [];
    const q = term.trim().toLowerCase();
    return data.items.filter((item) => {
      if (filter === "pending" && item.status !== "pending") return false;
      if (filter === "confirmed" && item.status !== "confirmed") return false;
      if (filter === "issues" && !isAuditIssueResponse(item.status as AuditResponseStatus)) return false;
      if (!q) return true;
      return (
        item.assetTag.toLowerCase().includes(q) ||
        item.assetName.toLowerCase().includes(q) ||
        item.holderName.toLowerCase().includes(q) ||
        (item.locationName ?? "").toLowerCase().includes(q)
      );
    });
  }, [data, filter, term]);

  if (data === undefined) {
    return <PageSkeleton variant="detail" label="Loading audit campaign…" />;
  }

  const { campaign } = data;

  return (
    <Page>
      <div className="mb-1">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to="/audits">
            <ArrowLeft />
            Self-audits
          </Link>
        </Button>
      </div>
      <PageHeader
        title={campaign.name}
        description={`${campaign.scopeLabel} · Due ${formatDay(campaign.dueDay)}${campaign.createdByName ? ` · Created by ${campaign.createdByName}` : ""}`}
        actions={
          data.canManage && campaign.status === "open" ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={reminding || campaign.progress.pending === 0}
                onClick={async () => {
                  setReminding(true);
                  try {
                    const res = await remind({ campaignId: campaign.id });
                    toast.success(
                      res.remindedHolders > 0
                        ? `Sent reminders to ${res.remindedHolders} ${res.remindedHolders === 1 ? "holder" : "holders"}.`
                        : "Everyone has already responded.",
                    );
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not send reminders."));
                  } finally {
                    setReminding(false);
                  }
                }}
              >
                <BellRing />
                {reminding ? "Reminding…" : "Remind pending"}
              </Button>
              <ConfirmDialog
                title="Close this self-audit campaign?"
                description="Closing stops new responses and preserves the final attestation record for compliance."
                confirmLabel="Close campaign"
                trigger={
                  <Button type="button" variant="outline">
                    <CheckCircle2 />
                    Close
                  </Button>
                }
                onConfirm={async () => {
                  try {
                    await setStatus({ campaignId: campaign.id, status: "closed" });
                    toast.success("Campaign closed.");
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not close campaign."));
                    return false;
                  }
                }}
              />
              <ConfirmDialog
                destructive
                title="Cancel this campaign?"
                description="Holders will no longer be asked to confirm items in this campaign."
                confirmLabel="Cancel campaign"
                trigger={
                  <Button type="button" variant="ghost" className="text-destructive">
                    <XCircle />
                    Cancel
                  </Button>
                }
                onConfirm={async () => {
                  try {
                    await setStatus({ campaignId: campaign.id, status: "cancelled" });
                    toast.success("Campaign cancelled.");
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not cancel campaign."));
                    return false;
                  }
                }}
              />
            </>
          ) : (
            <ToneBadge tone={campaign.status === "closed" ? "good" : "neutral"}>
              {AUDIT_CAMPAIGN_STATUS_LABELS[campaign.status]}
            </ToneBadge>
          )
        }
      />

      {campaign.note ? <p className="text-sm text-muted-foreground">{campaign.note}</p> : null}

      <StatGrid>
        <StatTile label="Completion" value={`${campaign.progress.completionPct}%`} />
        <StatTile label="Confirmed" value={campaign.progress.confirmed} tone="good" />
        <StatTile
          label="Pending"
          value={campaign.progress.pending}
          tone={campaign.progress.pending > 0 ? "warn" : undefined}
        />
        <StatTile
          label="Flagged issues"
          value={campaign.progress.issues}
          tone={campaign.progress.issues > campaign.progress.resolvedIssues ? "bad" : undefined}
        />
      </StatGrid>

      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={term} onChange={setTerm} placeholder="Search tag, asset, holder, location…" />
          <FilterSelect
            ariaLabel="Response filter"
            value={filter}
            onValueChange={(v) => setFilter(v as typeof filter)}
            options={[
              { value: "all", label: `All (${data.items.length})` },
              { value: "issues", label: `Flagged issues (${campaign.progress.issues})` },
              { value: "pending", label: `Pending (${campaign.progress.pending})` },
              { value: "confirmed", label: `Confirmed (${campaign.progress.confirmed})` },
            ]}
          />
        </Toolbar>

        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Asset</TableHead>
                <TableHead>Holder</TableHead>
                <TableHead>Response</TableHead>
                <TableHead className="hidden md:table-cell">Note / Details</TableHead>
                <TableHead className="w-32 text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableMessage colSpan={5}>No attestation rows match this filter.</TableMessage>
              ) : (
                filtered.map((item) => {
                  const issue = isAuditIssueResponse(item.status as AuditResponseStatus);
                  return (
                    <TableRow key={item.id}>
                      <TableCell>
                        <Link
                          to="/assets/$assetId"
                          params={{ assetId: item.assetId }}
                          className="font-mono text-xs font-medium hover:underline"
                        >
                          {item.assetTag}
                        </Link>
                        <div className="text-xs text-muted-foreground">{item.assetName}</div>
                      </TableCell>
                      <TableCell>
                        <div className="text-sm font-medium">{item.holderName}</div>
                        <div className="text-xs text-muted-foreground">{item.locationName ?? "—"}</div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-1">
                          <ToneBadge
                            tone={
                              item.status === "confirmed"
                                ? "good"
                                : item.status === "pending"
                                  ? "neutral"
                                  : item.resolvedAt
                                    ? "good"
                                    : "bad"
                            }
                          >
                            {item.resolvedAt ? `${item.statusLabel} · Resolved` : item.statusLabel}
                          </ToneBadge>
                          {item.respondedAt ? (
                            <span className="text-xs text-muted-foreground">{formatWhen(item.respondedAt)}</span>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="hidden max-w-xs text-xs text-muted-foreground md:table-cell">
                        {item.responseNote || (item.emailedAt ? `Emailed ${formatWhen(item.emailedAt)}` : "—")}
                      </TableCell>
                      <TableCell className="text-right">
                        {issue && !item.resolvedAt && data.canManage ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              void resolveIssue({ attestationId: item.id })
                                .then(() => toast.success("Flagged item marked resolved."))
                                .catch((error: unknown) =>
                                  toast.error(readConvexError(error, "Could not resolve issue.")),
                                )
                            }
                          >
                            <Check />
                            Resolve
                          </Button>
                        ) : (
                          <Link
                            to="/assets/$assetId"
                            params={{ assetId: item.assetId }}
                            className="text-xs text-muted-foreground hover:underline"
                          >
                            Open asset
                          </Link>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </div>
    </Page>
  );
}
