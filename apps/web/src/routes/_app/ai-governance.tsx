import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  AI_DATA_CLASSIFICATION_LABELS,
  AI_DATA_CLASSIFICATIONS,
  AI_TOOL_APPROVAL_LABELS,
  AI_TOOL_APPROVAL_STATUSES,
  AI_TOOL_CATEGORIES,
  AI_TOOL_CATEGORY_LABELS,
  AI_TOOL_RISK_LABELS,
  AI_TOOL_RISK_LEVELS,
  readConvexError,
  type AiDataClassification,
  type AiToolApprovalStatus,
  type AiToolCategory,
  type AiToolRiskLevel,
} from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useConvex, useMutation, useQuery } from "convex/react";
import { Download, Plus, RefreshCw, ShieldAlert, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { PageSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import {
  FilterSelect,
  Page,
  PageHeader,
  SearchInput,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";

export const Route = createFileRoute("/_app/ai-governance")({
  head: () => ({ meta: [{ title: "AI Governance · Nidus" }] }),
  component: AiGovernancePage,
});

function riskTone(risk: AiToolRiskLevel) {
  if (risk === "critical" || risk === "high") return "bad" as const;
  if (risk === "medium") return "warn" as const;
  return "good" as const;
}

function approvalTone(status: AiToolApprovalStatus) {
  if (status === "approved") return "good" as const;
  if (status === "prohibited") return "bad" as const;
  if (status === "restricted") return "warn" as const;
  return "neutral" as const;
}

function AiGovernancePage() {
  const convex = useConvex();
  const data = useQuery(api.aiGovernance.overview, {});
  const syncSaas = useMutation(api.aiGovernance.syncFromSaas);
  const saveTool = useMutation(api.aiGovernance.saveTool);
  const startAiReview = useMutation(api.aiGovernance.startAiReview);

  const [term, setTerm] = useState("");
  const [approvalFilter, setApprovalFilter] = useState<AiToolApprovalStatus | "all">("all");
  const [riskFilter, setRiskFilter] = useState<AiToolRiskLevel | "all">("all");
  const [busy, setBusy] = useState<"sync" | "ai" | "export" | "save" | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<Id<"aiToolsRegistry"> | null>(null);
  const [name, setName] = useState("");
  const [vendor, setVendor] = useState("");
  const [category, setCategory] = useState<AiToolCategory>("llm_assistant");
  const [approvalStatus, setApprovalStatus] = useState<AiToolApprovalStatus>("under_review");
  const [riskLevel, setRiskLevel] = useState<AiToolRiskLevel>("medium");
  const [dataClassification, setDataClassification] = useState<AiDataClassification>("internal");
  const [dpaVerified, setDpaVerified] = useState(false);
  const [zeroRetentionVerified, setZeroRetentionVerified] = useState(false);
  const [userCount, setUserCount] = useState("0");
  const [notes, setNotes] = useState("");

  const aiByToolId = useMemo(() => {
    const map = new Map<string, { plainEnglishRisk: string; recommendedAction: string; overlapNote: string | null }>();
    for (const item of data?.latestRun?.result?.items ?? []) {
      map.set(item.toolId, item);
    }
    return map;
  }, [data?.latestRun?.result]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const q = term.trim().toLowerCase();
    return data.tools.filter((tool) => {
      if (approvalFilter !== "all" && tool.approvalStatus !== approvalFilter) return false;
      if (riskFilter !== "all" && tool.riskLevel !== riskFilter) return false;
      if (!q) return true;
      return (
        tool.name.toLowerCase().includes(q) ||
        (tool.vendor ?? "").toLowerCase().includes(q) ||
        AI_TOOL_CATEGORY_LABELS[tool.category].toLowerCase().includes(q)
      );
    });
  }, [data, term, approvalFilter, riskFilter]);

  if (data === undefined) {
    return <PageSkeleton variant="list" label="Loading AI Governance Register…" />;
  }

  function openNew() {
    setEditingId(null);
    setName("");
    setVendor("");
    setCategory("llm_assistant");
    setApprovalStatus("under_review");
    setRiskLevel("medium");
    setDataClassification("public");
    setDpaVerified(false);
    setZeroRetentionVerified(false);
    setUserCount("0");
    setNotes("");
    setDialogOpen(true);
  }

  function openEdit(tool: NonNullable<typeof data>["tools"][number]) {
    setEditingId(tool.id);
    setName(tool.name);
    setVendor(tool.vendor ?? "");
    setCategory(tool.category);
    setApprovalStatus(tool.approvalStatus);
    setRiskLevel(tool.riskLevel);
    setDataClassification(tool.dataClassification);
    setDpaVerified(tool.dpaVerified);
    setZeroRetentionVerified(tool.zeroRetentionVerified);
    setUserCount(String(tool.userCount));
    setNotes(tool.notes ?? "");
    setDialogOpen(true);
  }

  async function onSave(event: React.FormEvent) {
    event.preventDefault();
    setBusy("save");
    try {
      await saveTool({
        ...(editingId ? { toolId: editingId } : {}),
        name,
        vendor: vendor.trim() || undefined,
        category,
        approvalStatus,
        riskLevel,
        dataClassification,
        dpaVerified,
        zeroRetentionVerified,
        userCount: Number(userCount) || 0,
        notes: notes.trim() || undefined,
      });
      toast.success(editingId ? "AI tool updated." : "AI tool added to register.");
      setDialogOpen(false);
    } catch (error) {
      toast.error(readConvexError(error, "Could not save AI tool."));
    } finally {
      setBusy(null);
    }
  }

  async function onExportCsv() {
    setBusy("export");
    try {
      const exported = await convex.query(api.aiGovernance.exportCsv, {});
      const blob = new Blob([exported.body], { type: exported.contentType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = exported.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(readConvexError(error, "Could not export AI Governance Register."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Page>
      <PageHeader
        title="Shadow AI & AI Governance"
        description="Discover GenAI apps from Entra SaaS, track DPA and zero-retention status, and export SOC 2 / ISO 27001 / EU AI Act evidence."
        actions={
          <>
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void onExportCsv()}>
              <Download />
              {busy === "export" ? "Exporting…" : "Export CSV"}
            </Button>
            {data.canManage && data.discoveryEnabled ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy("sync");
                  try {
                    const res = await syncSaas({});
                    toast.success(`Scanned ${res.scanned} SaaS apps: ${res.added} new AI tools detected, ${res.updated} refreshed.`);
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not scan Entra SaaS apps."));
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                <RefreshCw />
                {busy === "sync" ? "Scanning…" : "Scan Entra SaaS"}
              </Button>
            ) : null}
            {data.canManage && data.aiEnabled ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy !== null || data.tools.length === 0}
                onClick={async () => {
                  setBusy("ai");
                  try {
                    await startAiReview({});
                    toast.success("Started AI risk review.");
                  } catch (error) {
                    toast.error(readConvexError(error, "Could not start AI risk review."));
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                <Sparkles />
                {busy === "ai" ? "Analyzing…" : "AI risk review"}
              </Button>
            ) : null}
            {data.canManage ? (
              <Button type="button" onClick={openNew}>
                <Plus />
                Register AI tool
              </Button>
            ) : null}
          </>
        }
      />

      <StatGrid>
        <StatTile label="Registered AI tools" value={data.totals.total} />
        <StatTile
          label="Under review"
          value={data.totals.underReview}
          tone={data.totals.underReview > 0 ? "warn" : undefined}
        />
        <StatTile
          label="High / critical risk"
          value={data.totals.highRisk}
          tone={data.totals.highRisk > 0 ? "bad" : undefined}
        />
        <StatTile
          label="Missing DPA"
          value={data.totals.missingDpa}
          tone={data.totals.missingDpa > 0 ? "warn" : undefined}
        />
      </StatGrid>

      {data.latestRun?.status === "running" ? (
        <Alert>
          <AlertTitle>AI risk analysis running</AlertTitle>
          <AlertDescription>Evaluating OAuth scopes and governance posture ({data.latestRun.readBy})…</AlertDescription>
        </Alert>
      ) : null}

      {data.latestRun?.result ? (
        <Section
          title="AI governance risk brief"
          description={`Updated ${formatWhen(data.latestRun.updatedAt)}${data.latestRun.readBy ? ` · ${data.latestRun.readBy}` : ""}`}
        >
          <p className="text-sm">{data.latestRun.result.overview}</p>
        </Section>
      ) : null}

      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={term} onChange={setTerm} placeholder="Search AI tool, vendor, category…" />
          <FilterSelect
            ariaLabel="Approval status"
            value={approvalFilter}
            onValueChange={(v) => setApprovalFilter(v as AiToolApprovalStatus | "all")}
            options={[
              { value: "all", label: "Any status" },
              ...AI_TOOL_APPROVAL_STATUSES.map((s) => ({ value: s, label: AI_TOOL_APPROVAL_LABELS[s] })),
            ]}
          />
          <FilterSelect
            ariaLabel="Risk level"
            value={riskFilter}
            onValueChange={(v) => setRiskFilter(v as AiToolRiskLevel | "all")}
            options={[
              { value: "all", label: "Any risk" },
              ...AI_TOOL_RISK_LEVELS.map((r) => ({ value: r, label: AI_TOOL_RISK_LABELS[r] })),
            ]}
          />
        </Toolbar>

        <TableFrame>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>AI tool</TableHead>
                <TableHead>Approval</TableHead>
                <TableHead>Risk</TableHead>
                <TableHead className="hidden md:table-cell">Controls</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Users</TableHead>
                <TableHead className="w-24 text-right" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableMessage colSpan={6}>
                  No AI tools registered yet. Run Scan Entra SaaS or click Register AI tool to start your AI register.
                </TableMessage>
              ) : (
                filtered.map((tool) => {
                  const aiNote = aiByToolId.get(tool.id);
                  return (
                    <TableRow key={tool.id}>
                      <TableCell>
                        <div className="font-medium">{tool.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {[tool.vendor, AI_TOOL_CATEGORY_LABELS[tool.category], tool.source === "entra" ? "Entra SaaS" : "Manual"]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                        {tool.flaggedScopes.length > 0 ? (
                          <div className="mt-1 flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                            <ShieldAlert className="size-3" />
                            Scopes: {tool.flaggedScopes.slice(0, 3).join(", ")}
                          </div>
                        ) : null}
                        {aiNote ? (
                          <p className="mt-1 text-xs text-muted-foreground">
                            {aiNote.plainEnglishRisk} — <span className="font-medium text-foreground">{aiNote.recommendedAction}</span>
                          </p>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <ToneBadge tone={approvalTone(tool.approvalStatus)}>
                          {AI_TOOL_APPROVAL_LABELS[tool.approvalStatus]}
                        </ToneBadge>
                      </TableCell>
                      <TableCell>
                        <ToneBadge tone={riskTone(tool.riskLevel)}>{AI_TOOL_RISK_LABELS[tool.riskLevel]}</ToneBadge>
                      </TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground md:table-cell">
                        <div>{AI_DATA_CLASSIFICATION_LABELS[tool.dataClassification]}</div>
                        <div>
                          DPA: {tool.dpaVerified ? "Verified" : "Missing"} · Zero-retention:{" "}
                          {tool.zeroRetentionVerified ? "Yes" : "No"}
                        </div>
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums sm:table-cell">{tool.userCount}</TableCell>
                      <TableCell className="text-right">
                        {data.canManage ? (
                          <Button type="button" size="sm" variant="outline" onClick={() => openEdit(tool)}>
                            Review
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableFrame>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingId ? "Review AI tool" : "Register AI tool"}</DialogTitle>
            <DialogDescription>
              Document approval posture, allowed data classification, DPA, and zero-retention compliance for audits.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void onSave(e)} className="flex flex-col gap-4">
            <FieldGroup>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="ait-name">Tool name</FieldLabel>
                  <Input id="ait-name" required value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="ait-vendor">Vendor / publisher</FieldLabel>
                  <Input id="ait-vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="ait-cat">Category</FieldLabel>
                  <OptionSelect
                    id="ait-cat"
                    value={category}
                    onValueChange={(v) => setCategory(v as AiToolCategory)}
                    options={AI_TOOL_CATEGORIES.map((c) => ({ value: c, label: AI_TOOL_CATEGORY_LABELS[c] }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="ait-status">Approval status</FieldLabel>
                  <OptionSelect
                    id="ait-status"
                    value={approvalStatus}
                    onValueChange={(v) => setApprovalStatus(v as AiToolApprovalStatus)}
                    options={AI_TOOL_APPROVAL_STATUSES.map((s) => ({ value: s, label: AI_TOOL_APPROVAL_LABELS[s] }))}
                  />
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor="ait-risk">Risk level</FieldLabel>
                  <OptionSelect
                    id="ait-risk"
                    value={riskLevel}
                    onValueChange={(v) => setRiskLevel(v as AiToolRiskLevel)}
                    options={AI_TOOL_RISK_LEVELS.map((r) => ({ value: r, label: AI_TOOL_RISK_LABELS[r] }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="ait-data">Allowed data</FieldLabel>
                  <OptionSelect
                    id="ait-data"
                    value={dataClassification}
                    onValueChange={(v) => setDataClassification(v as AiDataClassification)}
                    options={AI_DATA_CLASSIFICATIONS.map((d) => ({
                      value: d,
                      label: AI_DATA_CLASSIFICATION_LABELS[d],
                    }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="ait-users">Active users</FieldLabel>
                  <Input id="ait-users" type="number" min={0} value={userCount} onChange={(e) => setUserCount(e.target.value)} />
                </Field>
              </div>
              <div className="flex flex-wrap gap-4 pt-1">
                <CheckField id="ait-dpa" label="DPA signed & verified" checked={dpaVerified} onCheckedChange={setDpaVerified} />
                <CheckField
                  id="ait-zr"
                  label="Zero training / retention verified"
                  checked={zeroRetentionVerified}
                  onCheckedChange={setZeroRetentionVerified}
                />
              </div>
              <Field>
                <FieldLabel htmlFor="ait-notes">Governance notes</FieldLabel>
                <Textarea id="ait-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy === "save" || !name.trim()}>
                {busy === "save" ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
