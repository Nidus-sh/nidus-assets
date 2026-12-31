import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  PROJECT_COST_BASIS_LABELS,
  PROJECT_EQUIPMENT_KIND_LABELS,
  PROJECT_EQUIPMENT_KINDS,
  PROJECT_PLAN_BRIEF_MAX,
  PROJECT_PLAN_KIND_LABELS,
  PROJECT_PLAN_KINDS,
  PROJECT_PLAN_NOTES_MAX,
  PROJECT_PLAN_STATUS_LABELS,
  computeToAcquireQty,
  formatMinor,
  isRecordedCostBasis,
  readConvexError,
  summarizeProjectPlanBudget,
  type ProjectCostBasis,
  type ProjectEquipmentKind,
  type ProjectPlanDraft,
  type ProjectPlanEquipmentDraft,
  type ProjectPlanKind,
  type ProjectPlanStatus,
  type ProjectPlanTaskDraft,
} from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ClipboardList,
  Info,
  Package,
  Plus,
  RotateCw,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CheckField } from "~/components/check-field";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { BlockSkeleton } from "~/components/loading";
import { OptionSelect } from "~/components/option-select";
import { FilterSelect, Section, StatGrid, StatTile, Toolbar, formatWhen } from "~/components/page-kit";
import { ToneBadge, type Tone } from "~/components/status-badges";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";

const STATUS_TONES: Record<ProjectPlanStatus, Tone> = {
  draft: "neutral",
  running: "warn",
  ready: "warn",
  applied: "good",
  discarded: "muted",
  failed: "bad",
};

function costBasisTone(basis: ProjectCostBasis): Tone {
  if (isRecordedCostBasis(basis)) return "good";
  if (basis === "estimate") return "warn";
  return "bad";
}

function majorString(minor: number | null): string {
  if (minor === null) return "";
  return (minor / 100).toFixed(2);
}

function parseMajorToMinor(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

function nextId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function ProjectPlanDrafter({ projectId }: { projectId: Id<"projects"> }) {
  const status = useQuery(api.projectPlans.status, { projectId });
  const startPlan = useMutation(api.projectPlans.start);
  const retryAi = useMutation(api.projectPlans.retryAi);
  const saveDraft = useMutation(api.projectPlans.saveDraft);
  const applyAiDraft = useMutation(api.projectPlans.applyAiDraft);
  const discardDraft = useMutation(api.projectPlans.discard);
  const applyPlan = useMutation(api.projectPlans.applyPlan);

  const [kind, setKind] = useState<ProjectPlanKind>("rollout");
  const [brief, setBrief] = useState("");
  const [targetStartDay, setTargetStartDay] = useState("");
  const [targetDueDay, setTargetDueDay] = useState("");
  const [startingMode, setStartingMode] = useState<null | "ai" | "manual">(null);

  const [selectedDraftId, setSelectedDraftId] = useState<Id<"projectPlanDrafts"> | null>(null);
  const activeDraftId = selectedDraftId ?? status?.latestDraft?.id ?? null;
  const detail = useQuery(api.projectPlans.get, activeDraftId ? { draftId: activeDraftId } : "skip");

  const [draft, setDraft] = useState<ProjectPlanDraft | null>(null);
  const [manualNotes, setManualNotes] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [applyingAi, setApplyingAi] = useState(false);
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyingPlan, setApplyingPlan] = useState(false);
  const [confirmTasks, setConfirmTasks] = useState(true);
  const [confirmTimeline, setConfirmTimeline] = useState(false);
  const [confirmBudget, setConfirmBudget] = useState(false);
  const [newAssumption, setNewAssumption] = useState("");
  const [newRisk, setNewRisk] = useState("");

  // Sync local editor when switching drafts or when server finishes a non-dirty update
  useEffect(() => {
    if (!detail?.editedDraft) {
      setDraft(null);
      setManualNotes("");
      setDirty(false);
      return;
    }
    setDraft(detail.editedDraft);
    setManualNotes(detail.manualNotes);
    setDirty(false);
  }, [detail?.id, detail?.updatedAt]);

  const budget = useMemo(
    () => (draft ? summarizeProjectPlanBudget(draft.equipment) : null),
    [draft],
  );

  if (status === undefined) {
    return <BlockSkeleton lines={5} label="Loading project planner…" />;
  }

  const readOnly =
    !status.canManage ||
    !detail ||
    detail.status === "applied" ||
    detail.status === "discarded";

  const handleStart = async (generateWithAi: boolean) => {
    if (!brief.trim()) {
      toast.error("Describe the rollout, move, or refresh first.");
      return;
    }
    setStartingMode(generateWithAi ? "ai" : "manual");
    try {
      const res = await startPlan({
        projectId,
        kind,
        brief: brief.trim(),
        ...(targetStartDay ? { targetStartDay } : {}),
        ...(targetDueDay ? { targetDueDay } : {}),
        generateWithAi,
      });
      setSelectedDraftId(res.draftId);
      setBrief("");
      toast.success(
        generateWithAi
          ? "Drafting project plan with AI…"
          : "Manual project plan draft created.",
      );
    } catch (error) {
      toast.error(readConvexError(error, "Could not start the project plan draft."));
    } finally {
      setStartingMode(null);
    }
  };

  const handleSave = async (silent = false): Promise<boolean> => {
    if (!detail || !draft) return false;
    setSaving(true);
    try {
      await saveDraft({
        draftId: detail.id,
        draftJson: JSON.stringify(draft),
        manualNotes,
      });
      setDirty(false);
      if (!silent) toast.success("Plan draft saved.");
      return true;
    } catch (error) {
      toast.error(readConvexError(error, "Could not save the project plan draft."));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleRetryAi = async () => {
    if (!detail) return;
    if (dirty) {
      const saved = await handleSave(true);
      if (!saved) return;
    }
    setRetrying(true);
    try {
      await retryAi({ draftId: detail.id });
      toast.success("Retrying AI project plan… Your manual draft and notes are preserved.");
    } catch (error) {
      toast.error(readConvexError(error, "Could not retry AI drafting."));
    } finally {
      setRetrying(false);
    }
  };

  const handleApplyAiDraft = async () => {
    if (!detail) return;
    setApplyingAi(true);
    try {
      await applyAiDraft({ draftId: detail.id });
      toast.success("Replaced draft with AI suggestions (notes kept).");
    } catch (error) {
      toast.error(readConvexError(error, "Could not apply the AI draft."));
    } finally {
      setApplyingAi(false);
    }
  };

  const openConfirmDialog = () => {
    if (!draft || !detail) return;
    setConfirmTasks(detail.hasProjectTasks && draft.tasks.length > 0);
    setConfirmTimeline(Boolean(draft.startDay || draft.dueDay));
    setConfirmBudget(Boolean(detail.hasProjectCosts && budget?.suggestedProjectBudget));
    setApplyOpen(true);
  };

  const handleConfirmApply = async () => {
    if (!detail || !draft) return;
    if (!confirmTasks && !confirmTimeline && !confirmBudget) {
      toast.error("Choose at least one change to apply.");
      return;
    }
    setApplyingPlan(true);
    try {
      if (dirty) {
        const saved = await handleSave(true);
        if (!saved) {
          setApplyingPlan(false);
          return;
        }
      }
      const res = await applyPlan({
        draftId: detail.id,
        createTasks: confirmTasks,
        applyTimeline: confirmTimeline,
        applyBudget: confirmBudget,
      });
      setApplyOpen(false);
      const parts: string[] = [];
      if (res.tasksCreated > 0) parts.push(`created ${res.tasksCreated} unassigned tasks`);
      if (res.timelineUpdated) parts.push("updated project dates");
      if (res.budgetUpdated) parts.push("updated project budget");
      toast.success(`Applied plan: ${parts.join(", ")}.`);
    } catch (error) {
      toast.error(readConvexError(error, "Could not apply the project plan."));
    } finally {
      setApplyingPlan(false);
    }
  };

  const patchDraft = (updater: (current: ProjectPlanDraft) => ProjectPlanDraft) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
  };

  const addCatalogStock = (stockItemId: string) => {
    const item = detail?.snapshot?.stockItems.find((s) => s.stockItemId === stockItemId);
    if (!item) return;
    const basis: ProjectCostBasis =
      item.unitCostMinor !== null && item.currency ? "recorded_stock" : "unknown";
    const row: ProjectPlanEquipmentDraft = {
      id: nextId("equip"),
      name: item.name,
      kind: "stock",
      stockItemId: item.stockItemId,
      stockSku: item.sku,
      categoryId: null,
      categoryName: item.categoryName,
      quantity: 1,
      availableInStock: item.availableInStock,
      toAcquireQty: computeToAcquireQty(1, item.availableInStock),
      unitCostMinor: item.unitCostMinor,
      currency: item.currency,
      costBasis: basis,
      quantityAssumption: "Added from accessible stock catalog; confirm quantity needed.",
      costAssumption:
        basis === "recorded_stock"
          ? `Uses recorded stock unit cost for SKU ${item.sku}.`
          : `Unknown cost — SKU ${item.sku} has no recorded unit cost in Nidus.`,
    };
    patchDraft((d) => ({ ...d, equipment: [...d.equipment, row] }));
  };

  const addCatalogCategory = (categoryId: string) => {
    const cat = detail?.snapshot?.categories.find((c) => c.categoryId === categoryId);
    if (!cat) return;
    let unitCostMinor: number | null = null;
    let currency: string | null = null;
    let costBasis: ProjectCostBasis = "unknown";
    let costAssumption = `Unknown cost — category "${cat.name}" has no recorded price in scope.`;
    if (cat.replacementCostMinor !== null && cat.replacementCurrency) {
      unitCostMinor = cat.replacementCostMinor;
      currency = cat.replacementCurrency;
      costBasis = "recorded_category";
      costAssumption = `Uses recorded refresh replacement price for category "${cat.name}".`;
    } else if (cat.recordedAssetAvgCostMinor !== null && cat.recordedAssetAvgCurrency) {
      unitCostMinor = cat.recordedAssetAvgCostMinor;
      currency = cat.recordedAssetAvgCurrency;
      costBasis = "recorded_asset_avg";
      costAssumption = `Uses recorded average purchase cost across ${cat.recordedAssetPriceCount} accessible "${cat.name}" assets.`;
    }
    const row: ProjectPlanEquipmentDraft = {
      id: nextId("equip"),
      name: cat.name,
      kind: "asset",
      stockItemId: null,
      stockSku: null,
      categoryId: cat.categoryId,
      categoryName: cat.name,
      quantity: 1,
      availableInStock: cat.spareAssetsInScope,
      toAcquireQty: computeToAcquireQty(1, cat.spareAssetsInScope),
      unitCostMinor,
      currency,
      costBasis,
      quantityAssumption: "Added from accessible asset category; confirm unit count and spares.",
      costAssumption,
    };
    patchDraft((d) => ({ ...d, equipment: [...d.equipment, row] }));
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Start a new plan draft */}
      <Section
        title="Project plan drafter"
        description="Describe a rollout, office move, or hardware refresh to draft a checklist, timeline, equipment list, and budget. Nothing is created, assigned, reserved, or notified until you review and confirm."
      >
        {status.canManage ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">New plan draft</CardTitle>
              <CardDescription>
                Uses accessible stock quantities and recorded catalog prices within your role and location scope.
                {status.enabled && status.provider && status.model
                  ? ` AI provider: ${status.provider}:${status.model}.`
                  : ""}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {!status.enabled && status.disabledReason ? (
                <Alert>
                  <Info className="size-4" />
                  <AlertTitle>AI project planning is off</AlertTitle>
                  <AlertDescription>
                    {status.disabledReason} You can still start and edit a manual plan draft below.
                  </AlertDescription>
                </Alert>
              ) : null}

              <div className="grid gap-4 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor="plan-kind">Project type</FieldLabel>
                  <OptionSelect
                    id="plan-kind"
                    value={kind}
                    onValueChange={(value) => setKind(value as ProjectPlanKind)}
                    options={PROJECT_PLAN_KINDS.map((k) => ({ value: k, label: PROJECT_PLAN_KIND_LABELS[k] }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="plan-start">Target start (optional)</FieldLabel>
                  <Input
                    id="plan-start"
                    type="date"
                    value={targetStartDay}
                    onChange={(event) => setTargetStartDay(event.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="plan-due">Target finish (optional)</FieldLabel>
                  <Input
                    id="plan-due"
                    type="date"
                    value={targetDueDay}
                    onChange={(event) => setTargetDueDay(event.target.value)}
                  />
                </Field>
              </div>

              <Field>
                <FieldLabel htmlFor="plan-brief">Describe the rollout, move, or refresh</FieldLabel>
                <Textarea
                  id="plan-brief"
                  rows={3}
                  maxLength={PROJECT_PLAN_BRIEF_MAX}
                  placeholder="Example: Refresh 18 engineering laptops at Headquarters over 3 weeks, add 18 USB-C docks and 2 spare laptops, migrate users in two waves, and decommission old devices."
                  value={brief}
                  onChange={(event) => setBrief(event.target.value)}
                />
                <FieldDescription>
                  Avoid pasting personal details or secrets. Only your brief, accessible location names, existing task titles, and permitted stock/category pricing are shared when AI is enabled.
                </FieldDescription>
              </Field>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={!status.enabled || startingMode !== null || !brief.trim()}
                  onClick={() => void handleStart(true)}
                >
                  {startingMode === "ai" ? <Spinner /> : <Sparkles />}
                  Draft plan with AI
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={startingMode !== null || !brief.trim()}
                  onClick={() => void handleStart(false)}
                >
                  {startingMode === "manual" ? <Spinner /> : <ClipboardList />}
                  Start manual plan
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Alert>
            <Info className="size-4" />
            <AlertTitle>Read-only plan view</AlertTitle>
            <AlertDescription>
              {status.isArchived
                ? "Restore this archived project before drafting or applying plans."
                : "Only the project owner or an admin with project write permission can create, edit, discard, or apply plan drafts."}
            </AlertDescription>
          </Alert>
        )}
      </Section>

      {/* Draft selector */}
      {status.recentDrafts.length > 0 ? (
        <Toolbar>
          <FilterSelect
            ariaLabel="Select plan draft"
            value={activeDraftId ?? ""}
            onValueChange={(value) => setSelectedDraftId(value as Id<"projectPlanDrafts">)}
            options={status.recentDrafts.map((row) => ({
              value: row.id,
              label: `${PROJECT_PLAN_KIND_LABELS[row.kind]} · ${PROJECT_PLAN_STATUS_LABELS[row.status]} · ${formatWhen(row.createdAt)}`,
            }))}
          />
          {detail ? (
            <div className="flex flex-wrap items-center gap-2">
              <ToneBadge tone={STATUS_TONES[detail.status]}>
                {PROJECT_PLAN_STATUS_LABELS[detail.status]}
              </ToneBadge>
              {detail.readBy ? <Badge variant="outline" className="font-mono text-xs">{detail.readBy}</Badge> : null}
              {dirty ? <Badge variant="secondary">Unsaved edits</Badge> : null}
            </div>
          ) : null}
        </Toolbar>
      ) : null}

      {/* Active draft editor & review */}
      {detail && draft ? (
        <div className="flex flex-col gap-6">
          {detail.status === "running" ? (
            <Alert>
              <Spinner />
              <AlertTitle>Drafting plan with AI…</AlertTitle>
              <AlertDescription>
                Building checklist tasks, timeline milestones, equipment quantities, and cost basis labels. Any manual edits you save remain protected.
              </AlertDescription>
            </Alert>
          ) : null}

          {detail.status === "failed" ? (
            <Alert variant="destructive">
              <AlertTriangle className="size-4" />
              <AlertTitle>AI drafting failed — your manual work is safe</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>{detail.error ?? "The AI provider did not return a plan. You can continue editing manually or retry."}</span>
                {status.canManage && status.enabled ? (
                  <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={() => void handleRetryAi()}>
                    {retrying ? <Spinner /> : <RotateCw />}
                    Retry AI draft
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          {detail.status === "applied" && detail.appliedSummary ? (
            <Alert>
              <CheckCircle2 className="size-4" />
              <AlertTitle>Plan applied{detail.appliedByName ? ` by ${detail.appliedByName}` : ""}</AlertTitle>
              <AlertDescription>
                Created {detail.appliedSummary.tasksCreated} unassigned tasks
                {detail.appliedSummary.timelineUpdated ? " · updated project dates" : ""}
                {detail.appliedSummary.budgetUpdated ? " · updated project budget" : ""}. Staff assignments, equipment reservations, and notifications were not changed automatically.
              </AlertDescription>
            </Alert>
          ) : null}

          {detail.status === "discarded" ? (
            <Alert>
              <Info className="size-4" />
              <AlertTitle>Plan discarded{detail.discardedByName ? ` by ${detail.discardedByName}` : ""}</AlertTitle>
              <AlertDescription>
                This draft was discarded without creating tasks or modifying the project.
              </AlertDescription>
            </Alert>
          ) : null}

          {!readOnly && detail.editedByOwner && detail.aiDraft ? (
            <Alert>
              <Sparkles className="size-4" />
              <AlertTitle>AI draft available alongside your manual edits</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>Your manual edits were kept intact. Replace them with the AI draft if you prefer.</span>
                <Button type="button" size="sm" variant="outline" disabled={applyingAi} onClick={() => void handleApplyAiDraft()}>
                  {applyingAi ? <Spinner /> : <Sparkles />}
                  Use AI draft
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Scope / access summary */}
          {detail.snapshot ? (
            <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
              <Badge variant="outline">
                Stock catalog: {detail.snapshot.accessSummary.includesInventory ? `${detail.snapshot.stockItems.length} items` : "Not included"}
              </Badge>
              <Badge variant="outline">
                Asset categories: {detail.snapshot.accessSummary.includesAssets ? `${detail.snapshot.categories.length} categories` : "Not included"}
              </Badge>
              {detail.snapshot.accessSummary.locationScoped ? (
                <Badge variant="outline">
                  Location-scoped ({detail.snapshot.accessSummary.accessibleLocationCount ?? 0} accessible locations)
                </Badge>
              ) : null}
            </div>
          ) : null}

          {/* Summary & Timeline */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Summary & timeline</CardTitle>
              <CardDescription>
                Dates and milestones show their underlying assumptions so you can adjust before applying.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Field>
                <FieldLabel htmlFor="draft-summary">Plan summary</FieldLabel>
                <Textarea
                  id="draft-summary"
                  rows={2}
                  disabled={readOnly}
                  value={draft.summary}
                  onChange={(event) => patchDraft((d) => ({ ...d, summary: event.target.value }))}
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field>
                  <FieldLabel htmlFor="draft-start-day">Start date</FieldLabel>
                  <Input
                    id="draft-start-day"
                    type="date"
                    disabled={readOnly}
                    value={draft.startDay ?? ""}
                    onChange={(event) => patchDraft((d) => ({ ...d, startDay: event.target.value || null }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="draft-due-day">Due date</FieldLabel>
                  <Input
                    id="draft-due-day"
                    type="date"
                    disabled={readOnly}
                    value={draft.dueDay ?? ""}
                    onChange={(event) => patchDraft((d) => ({ ...d, dueDay: event.target.value || null }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="draft-timeline-assumption">Date assumption</FieldLabel>
                  <Input
                    id="draft-timeline-assumption"
                    disabled={readOnly}
                    placeholder="Why these dates were assumed"
                    value={draft.timelineAssumption}
                    onChange={(event) => patchDraft((d) => ({ ...d, timelineAssumption: event.target.value }))}
                  />
                </Field>
              </div>

              {/* Phases */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Timeline phases ({draft.phases.length})</span>
                  {!readOnly ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        patchDraft((d) => ({
                          ...d,
                          phases: [
                            ...d.phases,
                            {
                              id: nextId("phase"),
                              title: "",
                              startDay: d.startDay,
                              endDay: d.dueDay,
                              dateAssumption: "",
                            },
                          ],
                        }))
                      }
                    >
                      <Plus />
                      Add phase
                    </Button>
                  ) : null}
                </div>
                {draft.phases.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No timeline phases listed yet.</p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {draft.phases.map((phase, idx) => (
                      <div key={phase.id} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[minmax(0,1fr)_9.5rem_9.5rem_auto]">
                        <Input
                          aria-label={`Phase ${idx + 1} title`}
                          disabled={readOnly}
                          placeholder="Phase name (e.g., Procurement & staging)"
                          value={phase.title}
                          onChange={(event) =>
                            patchDraft((d) => ({
                              ...d,
                              phases: d.phases.map((p, i) => (i === idx ? { ...p, title: event.target.value } : p)),
                            }))
                          }
                        />
                        <Input
                          aria-label={`Phase ${idx + 1} start date`}
                          type="date"
                          disabled={readOnly}
                          value={phase.startDay ?? ""}
                          onChange={(event) =>
                            patchDraft((d) => ({
                              ...d,
                              phases: d.phases.map((p, i) => (i === idx ? { ...p, startDay: event.target.value || null } : p)),
                            }))
                          }
                        />
                        <Input
                          aria-label={`Phase ${idx + 1} end date`}
                          type="date"
                          disabled={readOnly}
                          value={phase.endDay ?? ""}
                          onChange={(event) =>
                            patchDraft((d) => ({
                              ...d,
                              phases: d.phases.map((p, i) => (i === idx ? { ...p, endDay: event.target.value || null } : p)),
                            }))
                          }
                        />
                        {!readOnly ? (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label="Remove phase"
                            onClick={() =>
                              patchDraft((d) => ({ ...d, phases: d.phases.filter((_, i) => i !== idx) }))
                            }
                          >
                            <Trash2 />
                          </Button>
                        ) : <div />}
                        <div className="sm:col-span-4">
                          <Input
                            aria-label={`Phase ${idx + 1} date assumption`}
                            disabled={readOnly}
                            placeholder="Date assumption (e.g., assumes 5 business days vendor shipping)"
                            value={phase.dateAssumption}
                            onChange={(event) =>
                              patchDraft((d) => ({
                                ...d,
                                phases: d.phases.map((p, i) =>
                                  i === idx ? { ...p, dateAssumption: event.target.value } : p,
                                ),
                              }))
                            }
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Equipment list & Deterministic Budget */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Equipment list & budget</CardTitle>
              <CardDescription>
                Accessible stock is netted against needed quantities without reserving any items. Recorded prices, estimates, and unknown costs are labeled separately and never converted across currencies.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {budget ? (
                <>
                  <StatGrid>
                    <StatTile
                      label="Units needed"
                      value={String(budget.totalUnitsRequested)}
                      hint={`${budget.totalUnitsFromStock} in accessible stock · ${budget.totalUnitsToAcquire} to acquire`}
                    />
                    {budget.byCurrency.length === 0 ? (
                      <StatTile
                        label="Known acquisition cost"
                        value="—"
                        hint="No priced equipment yet"
                      />
                    ) : (
                      budget.byCurrency.map((bucket) => (
                        <StatTile
                          key={bucket.currency}
                          label={`Net to acquire (${bucket.currency})`}
                          value={formatMinor(bucket.netToAcquireKnownMinor, bucket.currency)}
                          hint={`Recorded: ${formatMinor(bucket.netToAcquireRecordedMinor, bucket.currency)} · Estimated: ${formatMinor(bucket.netToAcquireEstimatedMinor, bucket.currency)} · In-stock value: ${formatMinor(bucket.inStockValueMinor, bucket.currency)}`}
                        />
                      ))
                    )}
                    <StatTile
                      label="Unknown-cost items"
                      value={String(budget.unknownCostItemCount)}
                      hint={
                        budget.unknownCostItemCount > 0
                          ? budget.unknownCostItemNames.slice(0, 3).join(", ")
                          : "Every line has a recorded or estimated price"
                      }
                    />
                  </StatGrid>

                  {budget.mixedCurrencies ? (
                    <Alert>
                      <AlertTriangle className="size-4" />
                      <AlertTitle>Multiple currencies in equipment list</AlertTitle>
                      <AlertDescription>
                        Totals are shown per currency without conversion. Align items to one currency if you want to set a single project budget.
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  {budget.hasEstimates || budget.hasUnknownCosts ? (
                    <Alert>
                      <Info className="size-4" />
                      <AlertTitle>Budget includes unconfirmed pricing</AlertTitle>
                      <AlertDescription>
                        {budget.hasEstimates ? "Estimated prices are labeled in amber. " : ""}
                        {budget.hasUnknownCosts
                          ? `${budget.unknownCostItemCount} item(s) have unknown costs and are excluded from totals until priced.`
                          : ""}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                </>
              ) : null}

              {!readOnly ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      patchDraft((d) => ({
                        ...d,
                        equipment: [
                          ...d.equipment,
                          {
                            id: nextId("equip"),
                            name: "",
                            kind: "other",
                            stockItemId: null,
                            stockSku: null,
                            categoryId: null,
                            categoryName: null,
                            quantity: 1,
                            availableInStock: 0,
                            toAcquireQty: 1,
                            unitCostMinor: null,
                            currency: null,
                            costBasis: "unknown",
                            quantityAssumption: "",
                            costAssumption: "Unknown cost — awaiting quote.",
                          },
                        ],
                      }))
                    }
                  >
                    <Plus />
                    Add item
                  </Button>
                  {detail.snapshot && detail.snapshot.stockItems.length > 0 ? (
                    <FilterSelect
                      ariaLabel="Add from accessible stock"
                      value=""
                      onValueChange={(val) => {
                        if (val) addCatalogStock(val);
                      }}
                      options={[
                        { value: "", label: "Add from accessible stock…" },
                        ...detail.snapshot.stockItems.map((s) => ({
                          value: s.stockItemId,
                          label: `${s.name} (${s.sku}) · ${s.availableInStock} in stock${
                            s.unitCostMinor !== null && s.currency ? ` · ${formatMinor(s.unitCostMinor, s.currency)}` : ""
                          }`,
                        })),
                      ]}
                    />
                  ) : null}
                  {detail.snapshot && detail.snapshot.categories.length > 0 ? (
                    <FilterSelect
                      ariaLabel="Add from asset category"
                      value=""
                      onValueChange={(val) => {
                        if (val) addCatalogCategory(val);
                      }}
                      options={[
                        { value: "", label: "Add from asset category…" },
                        ...detail.snapshot.categories.map((c) => ({
                          value: c.categoryId,
                          label: `${c.name} · ${c.spareAssetsInScope} spare`,
                        })),
                      ]}
                    />
                  ) : null}
                </div>
              ) : null}

              {draft.equipment.length === 0 ? (
                <p className="text-sm text-muted-foreground">No equipment items listed yet.</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {draft.equipment.map((item, idx) => (
                    <div key={item.id} className="flex flex-col gap-3 rounded-md border p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Package className="size-4 text-muted-foreground" />
                          <ToneBadge tone={costBasisTone(item.costBasis)}>
                            {PROJECT_COST_BASIS_LABELS[item.costBasis]}
                          </ToneBadge>
                          {item.stockSku ? <Badge variant="outline">SKU {item.stockSku}</Badge> : null}
                          {item.categoryName && !item.stockSku ? (
                            <Badge variant="outline">{item.categoryName}</Badge>
                          ) : null}
                          <Badge variant="secondary">
                            In stock: {item.availableInStock} · To acquire: {computeToAcquireQty(item.quantity, item.availableInStock)}
                          </Badge>
                        </div>
                        {!readOnly ? (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            aria-label={`Remove ${item.name || "equipment item"}`}
                            onClick={() =>
                              patchDraft((d) => ({
                                ...d,
                                equipment: d.equipment.filter((_, i) => i !== idx),
                              }))
                            }
                          >
                            <Trash2 />
                          </Button>
                        ) : null}
                      </div>

                      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_5.5rem_7.5rem_5rem]">
                        <Field>
                          <FieldLabel>Item</FieldLabel>
                          <Input
                            disabled={readOnly}
                            placeholder="Equipment or service name"
                            value={item.name}
                            onChange={(event) =>
                              patchDraft((d) => ({
                                ...d,
                                equipment: d.equipment.map((row, i) =>
                                  i === idx ? { ...row, name: event.target.value } : row,
                                ),
                              }))
                            }
                          />
                        </Field>
                        <Field>
                          <FieldLabel>Kind</FieldLabel>
                          <OptionSelect
                            disabled={readOnly}
                            value={item.kind}
                            onValueChange={(value) =>
                              patchDraft((d) => ({
                                ...d,
                                equipment: d.equipment.map((row, i) =>
                                  i === idx ? { ...row, kind: value as ProjectEquipmentKind } : row,
                                ),
                              }))
                            }
                            options={PROJECT_EQUIPMENT_KINDS.map((k) => ({
                              value: k,
                              label: PROJECT_EQUIPMENT_KIND_LABELS[k],
                            }))}
                          />
                        </Field>
                        <Field>
                          <FieldLabel>Qty</FieldLabel>
                          <Input
                            type="number"
                            min={1}
                            disabled={readOnly}
                            value={item.quantity}
                            onChange={(event) => {
                              const nextQty = Math.max(1, Math.round(Number(event.target.value) || 1));
                              patchDraft((d) => ({
                                ...d,
                                equipment: d.equipment.map((row, i) =>
                                  i === idx
                                    ? {
                                        ...row,
                                        quantity: nextQty,
                                        toAcquireQty: computeToAcquireQty(nextQty, row.availableInStock),
                                      }
                                    : row,
                                ),
                              }));
                            }}
                          />
                        </Field>
                        <Field>
                          <FieldLabel>Unit price</FieldLabel>
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            disabled={readOnly}
                            placeholder="Unknown"
                            value={majorString(item.unitCostMinor)}
                            onChange={(event) => {
                              const minor = parseMajorToMinor(event.target.value);
                              patchDraft((d) => ({
                                ...d,
                                equipment: d.equipment.map((row, i) => {
                                  if (i !== idx) return row;
                                  if (minor === null) {
                                    return { ...row, unitCostMinor: null, costBasis: "unknown" };
                                  }
                                  return {
                                    ...row,
                                    unitCostMinor: minor,
                                    currency: row.currency ?? detail.snapshot?.project.budgetCurrency ?? "USD",
                                    costBasis: "estimate",
                                  };
                                }),
                              }));
                            }}
                          />
                        </Field>
                        <Field>
                          <FieldLabel>Currency</FieldLabel>
                          <Input
                            disabled={readOnly}
                            maxLength={3}
                            placeholder="USD"
                            value={item.currency ?? ""}
                            onChange={(event) => {
                              const curr = event.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || null;
                              patchDraft((d) => ({
                                ...d,
                                equipment: d.equipment.map((row, i) =>
                                  i === idx ? { ...row, currency: curr } : row,
                                ),
                              }));
                            }}
                          />
                        </Field>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field>
                          <FieldLabel>Quantity assumption</FieldLabel>
                          <Input
                            disabled={readOnly}
                            placeholder="Why this quantity is needed"
                            value={item.quantityAssumption}
                            onChange={(event) =>
                              patchDraft((d) => ({
                                ...d,
                                equipment: d.equipment.map((row, i) =>
                                  i === idx ? { ...row, quantityAssumption: event.target.value } : row,
                                ),
                              }))
                            }
                          />
                        </Field>
                        <Field>
                          <FieldLabel>Cost assumption</FieldLabel>
                          <Input
                            disabled={readOnly}
                            placeholder="Price source, estimate basis, or quote needed"
                            value={item.costAssumption}
                            onChange={(event) =>
                              patchDraft((d) => ({
                                ...d,
                                equipment: d.equipment.map((row, i) =>
                                  i === idx ? { ...row, costAssumption: event.target.value } : row,
                                ),
                              }))
                            }
                          />
                        </Field>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Checklist tasks */}
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">Draft checklist tasks ({draft.tasks.length})</CardTitle>
                <CardDescription>
                  Tasks stay unassigned until you assign staff manually on the Tasks tab. No notifications are sent when applying.
                </CardDescription>
              </div>
              {!readOnly ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    patchDraft((d) => ({
                      ...d,
                      tasks: [
                        ...d.tasks,
                        {
                          id: nextId("task"),
                          title: "",
                          notes: "",
                          phase: d.phases[0]?.title ?? null,
                          dueDay: d.dueDay,
                          dateAssumption: "",
                        },
                      ],
                    }))
                  }
                >
                  <Plus />
                  Add task
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {draft.tasks.length === 0 ? (
                <p className="text-sm text-muted-foreground">No checklist tasks drafted yet.</p>
              ) : (
                draft.tasks.map((task, idx) => (
                  <TaskDraftRow
                    key={task.id}
                    task={task}
                    index={idx}
                    total={draft.tasks.length}
                    readOnly={readOnly}
                    onChange={(next) =>
                      patchDraft((d) => ({
                        ...d,
                        tasks: d.tasks.map((row, i) => (i === idx ? next : row)),
                      }))
                    }
                    onMove={(delta) =>
                      patchDraft((d) => {
                        const target = idx + delta;
                        if (target < 0 || target >= d.tasks.length) return d;
                        const copy = [...d.tasks];
                        const [moved] = copy.splice(idx, 1);
                        copy.splice(target, 0, moved!);
                        return { ...d, tasks: copy };
                      })
                    }
                    onRemove={() =>
                      patchDraft((d) => ({
                        ...d,
                        tasks: d.tasks.filter((_, i) => i !== idx),
                      }))
                    }
                  />
                ))
              )}
            </CardContent>
          </Card>

          {/* Assumptions, risks & manual notes */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Assumptions, risks & notes</CardTitle>
              <CardDescription>
                Manual notes stay preserved across AI failures and retries.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <span className="text-sm font-medium">Assumptions</span>
                  <ul className="flex flex-col gap-1.5 text-sm">
                    {draft.assumptions.length === 0 ? (
                      <li className="text-muted-foreground">None listed.</li>
                    ) : (
                      draft.assumptions.map((text, idx) => (
                        <li key={`${text}-${idx}`} className="flex items-start justify-between gap-2 rounded border px-2.5 py-1.5">
                          <span>{text}</span>
                          {!readOnly ? (
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="size-6 shrink-0"
                              aria-label="Remove assumption"
                              onClick={() =>
                                patchDraft((d) => ({
                                  ...d,
                                  assumptions: d.assumptions.filter((_, i) => i !== idx),
                                }))
                              }
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          ) : null}
                        </li>
                      ))
                    )}
                  </ul>
                  {!readOnly ? (
                    <div className="flex gap-2">
                      <Input
                        placeholder="Add an assumption"
                        value={newAssumption}
                        onChange={(event) => setNewAssumption(event.target.value)}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!newAssumption.trim()}
                        onClick={() => {
                          const text = newAssumption.trim();
                          if (!text) return;
                          patchDraft((d) => ({ ...d, assumptions: [...d.assumptions, text] }));
                          setNewAssumption("");
                        }}
                      >
                        Add
                      </Button>
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-col gap-2">
                  <span className="text-sm font-medium">Risks & caveats</span>
                  <ul className="flex flex-col gap-1.5 text-sm">
                    {draft.risks.length === 0 ? (
                      <li className="text-muted-foreground">None listed.</li>
                    ) : (
                      draft.risks.map((text, idx) => (
                        <li key={`${text}-${idx}`} className="flex items-start justify-between gap-2 rounded border px-2.5 py-1.5">
                          <span>{text}</span>
                          {!readOnly ? (
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="size-6 shrink-0"
                              aria-label="Remove risk"
                              onClick={() =>
                                patchDraft((d) => ({
                                  ...d,
                                  risks: d.risks.filter((_, i) => i !== idx),
                                }))
                              }
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          ) : null}
                        </li>
                      ))
                    )}
                  </ul>
                  {!readOnly ? (
                    <div className="flex gap-2">
                      <Input
                        placeholder="Add a risk or dependency"
                        value={newRisk}
                        onChange={(event) => setNewRisk(event.target.value)}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!newRisk.trim()}
                        onClick={() => {
                          const text = newRisk.trim();
                          if (!text) return;
                          patchDraft((d) => ({ ...d, risks: [...d.risks, text] }));
                          setNewRisk("");
                        }}
                      >
                        Add
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>

              <Field>
                <FieldLabel htmlFor="plan-manual-notes">Owner notes</FieldLabel>
                <Textarea
                  id="plan-manual-notes"
                  rows={3}
                  disabled={readOnly}
                  maxLength={PROJECT_PLAN_NOTES_MAX}
                  placeholder="Vendor quotes, cutover window notes, or open questions for stakeholders…"
                  value={manualNotes}
                  onChange={(event) => {
                    setManualNotes(event.target.value);
                    setDirty(true);
                  }}
                />
              </Field>
            </CardContent>
          </Card>

          {/* Bottom confirmation & draft action bar */}
          {!readOnly ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4">
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={saving || !dirty} onClick={() => void handleSave()}>
                  {saving ? <Spinner /> : <Save />}
                  Save draft
                </Button>
                {status.enabled ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={retrying || detail.status === "running"}
                    onClick={() => void handleRetryAi()}
                  >
                    {retrying ? <Spinner /> : <RotateCw />}
                    Regenerate AI draft
                  </Button>
                ) : null}
                <ConfirmDialog
                  destructive
                  title="Discard this plan draft?"
                  description="Discarding closes this draft without creating any tasks, assigning staff, reserving equipment, or changing the project."
                  confirmLabel="Discard draft"
                  trigger={
                    <Button type="button" variant="ghost" className="text-destructive">
                      <Trash2 />
                      Discard draft
                    </Button>
                  }
                  onConfirm={async () => {
                    try {
                      await discardDraft({ draftId: detail.id });
                      toast.success("Plan draft discarded.");
                    } catch (error) {
                      toast.error(readConvexError(error, "Could not discard the draft."));
                      return false;
                    }
                  }}
                />
              </div>

              <Button
                type="button"
                disabled={detail.status === "running" || saving}
                onClick={openConfirmDialog}
              >
                <CheckCircle2 />
                Confirm & apply plan
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Explicit confirmation dialog before creating tasks or touching project fields */}
      <Dialog open={applyOpen} onOpenChange={setApplyOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm & apply project plan</DialogTitle>
            <DialogDescription>
              Choose which reviewed parts of this draft to apply to the project. No staff will be assigned, no equipment will be reserved, and no notifications will be sent.
            </DialogDescription>
          </DialogHeader>
          {draft && detail ? (
            <div className="flex flex-col gap-4 py-2">
              <div className="flex flex-col gap-1">
                <CheckField
                  id="apply-tasks"
                  label={`Create ${draft.tasks.length} unassigned checklist ${draft.tasks.length === 1 ? "task" : "tasks"}`}
                  checked={confirmTasks}
                  disabled={!detail.hasProjectTasks || draft.tasks.length === 0}
                  onCheckedChange={setConfirmTasks}
                />
                <p className="pl-6 text-xs text-muted-foreground">
                  {!detail.hasProjectTasks
                    ? "Project tasks module is turned off in Administration → Features."
                    : draft.tasks.length === 0
                      ? "Add at least one draft task to enable this option."
                      : "All tasks are created unchecked with no staff assignee and zero notifications."}
                </p>
              </div>
              <div className="flex flex-col gap-1">
                <CheckField
                  id="apply-timeline"
                  label="Update project start and due dates"
                  checked={confirmTimeline}
                  disabled={!draft.startDay && !draft.dueDay}
                  onCheckedChange={setConfirmTimeline}
                />
                <p className="pl-6 text-xs text-muted-foreground">
                  {draft.startDay || draft.dueDay
                    ? `${draft.startDay ?? "…"} → ${draft.dueDay ?? "…"}`
                    : "No start or due date is set on this draft."}
                </p>
              </div>
              <div className="flex flex-col gap-1">
                <CheckField
                  id="apply-budget"
                  label={
                    budget?.suggestedProjectBudget
                      ? `Set project budget to ${formatMinor(
                          budget.suggestedProjectBudget.amountMinor,
                          budget.suggestedProjectBudget.currency,
                        )} (net to acquire)`
                      : "Set project budget from equipment list"
                  }
                  checked={confirmBudget}
                  disabled={!detail.hasProjectCosts || !budget?.suggestedProjectBudget}
                  onCheckedChange={setConfirmBudget}
                />
                <p className="pl-6 text-xs text-muted-foreground">
                  {!detail.hasProjectCosts
                    ? "Project costs and budgets module is turned off in Administration → Features."
                    : budget?.mixedCurrencies
                      ? "Disabled because equipment spans multiple currencies."
                      : !budget?.suggestedProjectBudget
                        ? "Add at least one priced equipment item to compute a budget."
                        : [
                            budget.suggestedProjectBudget.includesEstimates ? "Includes estimated prices." : "Based on recorded prices.",
                            budget.suggestedProjectBudget.excludesUnknownItems
                              ? `Excludes ${budget.suggestedProjectBudget.unknownCostItemCount} unknown-cost item(s).`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" ")}
                </p>
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={applyingPlan} onClick={() => setApplyOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={applyingPlan || (!confirmTasks && !confirmTimeline && !confirmBudget)}
              onClick={() => void handleConfirmApply()}
            >
              {applyingPlan ? <Spinner /> : <CheckCircle2 />}
              Apply selected changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TaskDraftRow({
  task,
  index,
  total,
  readOnly,
  onChange,
  onMove,
  onRemove,
}: {
  task: ProjectPlanTaskDraft;
  index: number;
  total: number;
  readOnly: boolean;
  onChange: (next: ProjectPlanTaskDraft) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_9.5rem_auto]">
        <Input
          aria-label={`Task ${index + 1} title`}
          disabled={readOnly}
          placeholder="Task title"
          value={task.title}
          onChange={(event) => onChange({ ...task, title: event.target.value })}
        />
        <Input
          aria-label={`Task ${index + 1} phase`}
          disabled={readOnly}
          placeholder="Phase (optional)"
          value={task.phase ?? ""}
          onChange={(event) => onChange({ ...task, phase: event.target.value || null })}
        />
        <Input
          aria-label={`Task ${index + 1} due date`}
          type="date"
          disabled={readOnly}
          value={task.dueDay ?? ""}
          onChange={(event) => onChange({ ...task, dueDay: event.target.value || null })}
        />
        {!readOnly ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              disabled={index === 0}
              aria-label="Move task up"
              onClick={() => onMove(-1)}
            >
              <ArrowUp className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              disabled={index === total - 1}
              aria-label="Move task down"
              onClick={() => onMove(1)}
            >
              <ArrowDown className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label="Remove task"
              onClick={onRemove}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ) : null}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Input
          aria-label={`Task ${index + 1} notes`}
          disabled={readOnly}
          placeholder="Task details (optional)"
          value={task.notes}
          onChange={(event) => onChange({ ...task, notes: event.target.value })}
        />
        <Input
          aria-label={`Task ${index + 1} date assumption`}
          disabled={readOnly}
          placeholder="Date assumption"
          value={task.dateAssumption}
          onChange={(event) => onChange({ ...task, dateAssumption: event.target.value })}
        />
      </div>
      <div className="text-xs text-muted-foreground">Unassigned · assign staff separately after creating tasks</div>
    </div>
  );
}
