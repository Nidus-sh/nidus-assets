import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import { AUDIT_CAMPAIGN_STATUS_LABELS, readConvexError } from "@itam/shared";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, ClipboardCheck, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useMyAccess } from "~/components/access-gate";
import { CheckField } from "~/components/check-field";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import {
  Page,
  PageHeader,
  StatGrid,
  StatTile,
  TableFrame,
  TableMessage,
  clickableRow,
} from "~/components/page-kit";
import { formatDay } from "~/components/projects-kit";
import { ScopeNotice } from "~/components/scope-notice";
import { ToneBadge } from "~/components/status-badges";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";

export const Route = createFileRoute("/_app/audits")({
  head: () => ({ meta: [{ title: "Self-audits · Nidus" }] }),
  component: AuditsPage,
});

function defaultDueDay() {
  return new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
}

function AuditsPage() {
  const access = useMyAccess();
  const navigate = useNavigate();
  const data = useQuery(api.auditCampaigns.list, {});
  const locations = useQuery(api.locations.list, {});
  const categories = useQuery(api.categories.list, {});
  const create = useMutation(api.auditCampaigns.create);

  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [dueDay, setDueDay] = useState(defaultDueDay);
  const [locationId, setLocationId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [note, setNote] = useState("");
  const [sendEmails, setSendEmails] = useState(true);
  const [busy, setBusy] = useState(false);

  if (access === undefined || data === undefined) {
    return <PageSkeleton variant="list" label="Loading self-audits…" />;
  }

  const openCount = data.campaigns.filter((c) => c.status === "open").length;
  const pendingTotal = data.campaigns
    .filter((c) => c.status === "open")
    .reduce((sum, c) => sum + c.progress.pending, 0);
  const openIssues = data.campaigns
    .filter((c) => c.status === "open")
    .reduce((sum, c) => sum + (c.progress.issues - c.progress.resolvedIssues), 0);

  async function onCreate(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const res = await create({
        name,
        dueDay,
        note: note.trim() || undefined,
        locationId: locationId ? (locationId as Id<"locations">) : undefined,
        categoryId: categoryId ? (categoryId as Id<"categories">) : undefined,
        sendEmails,
      });
      toast.success(`Launched self-audit for ${res.totalItems} assigned assets.`);
      setOpen(false);
      setName("");
      setNote("");
      setLocationId("");
      setCategoryId("");
      void navigate({ to: "/audits/$campaignId", params: { campaignId: res.campaignId } });
    } catch (error) {
      toast.error(readConvexError(error, "Could not launch self-audit."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page>
      <PageHeader
        title="Employee self-audits"
        description="Ask staff to verify their assigned equipment for SOC 2, ISO 27001, and ghost-asset checks."
        actions={
          data.canManage ? (
            <Button type="button" onClick={() => setOpen(true)}>
              <Plus />
              New campaign
            </Button>
          ) : null
        }
      />
      <ScopeNotice />

      <StatGrid>
        <StatTile label="Open campaigns" value={openCount} />
        <StatTile label="Waiting for response" value={pendingTotal} tone={pendingTotal > 0 ? "warn" : undefined} />
        <StatTile label="Open discrepancies" value={openIssues} tone={openIssues > 0 ? "bad" : undefined} />
        <StatTile label="Total campaigns" value={data.campaigns.length} />
      </StatGrid>

      <TableFrame>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Campaign</TableHead>
              <TableHead className="hidden md:table-cell">Scope</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Completion</TableHead>
              <TableHead className="hidden sm:table-cell">Due</TableHead>
              <TableHead className="w-8" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.campaigns.length === 0 ? (
              <TableMessage colSpan={6}>
                No self-audit campaigns yet. Launch one to ask holders to confirm their assigned devices.
              </TableMessage>
            ) : (
              data.campaigns.map((campaign) => (
                <TableRow
                  key={campaign.id}
                  {...clickableRow(() =>
                    void navigate({ to: "/audits/$campaignId", params: { campaignId: campaign.id } }),
                  )}
                >
                  <TableCell className="font-medium">
                    <Link
                      to="/audits/$campaignId"
                      params={{ campaignId: campaign.id }}
                      className="inline-flex items-center gap-2 hover:underline"
                    >
                      <ClipboardCheck className="size-4 text-muted-foreground" />
                      {campaign.name}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">{campaign.scopeLabel}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ToneBadge
                        tone={
                          campaign.status === "open"
                            ? campaign.overdue
                              ? "bad"
                              : "warn"
                            : campaign.status === "closed"
                              ? "good"
                              : "neutral"
                        }
                      >
                        {campaign.overdue ? "Overdue" : AUDIT_CAMPAIGN_STATUS_LABELS[campaign.status]}
                      </ToneBadge>
                      {campaign.progress.issues > campaign.progress.resolvedIssues ? (
                        <ToneBadge tone="bad">
                          {campaign.progress.issues - campaign.progress.resolvedIssues} flagged
                        </ToneBadge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    <span className="text-sm font-medium">{campaign.progress.completionPct}%</span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      ({campaign.progress.responded}/{campaign.progress.total})
                    </span>
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground sm:table-cell">
                    {formatDay(campaign.dueDay)}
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

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Launch self-audit campaign</DialogTitle>
            <DialogDescription>
              Sends an equipment check-in to each holder of matching assigned assets. Holders can confirm in My equipment or via a private email link.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => void onCreate(event)} className="flex flex-col gap-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="audit-name">Campaign name</FieldLabel>
                <Input
                  id="audit-name"
                  required
                  placeholder="Q1 2027 Hardware Check-in"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="audit-due">Due date</FieldLabel>
                <Input id="audit-due" type="date" required value={dueDay} onChange={(e) => setDueDay(e.target.value)} />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="audit-loc">Location (optional)</FieldLabel>
                  <OptionSelect
                    id="audit-loc"
                    value={locationId}
                    onValueChange={setLocationId}
                    options={[
                      { value: "", label: "All locations" },
                      ...(locations?.locations ?? []).map((loc) => ({ value: loc.id, label: loc.path })),
                    ]}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="audit-cat">Category (optional)</FieldLabel>
                  <OptionSelect
                    id="audit-cat"
                    value={categoryId}
                    onValueChange={setCategoryId}
                    options={[
                      { value: "", label: "All categories" },
                      ...(categories?.categories ?? [])
                        .filter((c) => c.kind !== "stock")
                        .map((cat) => ({ value: cat.id, label: cat.name })),
                    ]}
                  />
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="audit-note">Instructions for staff (optional)</FieldLabel>
                <Textarea
                  id="audit-note"
                  rows={2}
                  placeholder="Please confirm your laptop and monitor are still with you for our annual audit."
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </Field>
              <CheckField
                id="audit-email"
                label="Email private check-in links to holders"
                checked={sendEmails}
                onCheckedChange={setSendEmails}
              />
              <FieldDescription>
                Signed-in holders always see pending check-ins inside My equipment.
              </FieldDescription>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !name.trim()}>
                {busy ? "Launching…" : "Launch campaign"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
