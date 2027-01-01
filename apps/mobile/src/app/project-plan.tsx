import { Picker, Switch } from "@expo/ui";
import { api } from "@itam/convex/api";
import type { Id } from "@itam/convex/dataModel";
import {
  PROJECT_COST_BASIS_LABELS,
  PROJECT_PLAN_KIND_LABELS,
  PROJECT_PLAN_KINDS,
  PROJECT_PLAN_STATUS_LABELS,
  computeToAcquireQty,
  formatMinor,
  summarizeProjectPlanBudget,
  type ProjectPlanDraft,
  type ProjectPlanKind,
} from "@itam/shared";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Alert } from "react-native";
import { PromptModal } from "~/components/prompt-modal";
import { SheetHeader } from "~/components/sheet";
import {
  ActionRow,
  ErrorNote,
  Field,
  FormScreen,
  InfoRow,
  Loading,
  NavRow,
  Note,
  Section,
  SectionFooter,
} from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";

export { RouteError as ErrorBoundary } from "~/components/ui";

function nextId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export default function ProjectPlanScreen() {
  const { projectId } = useLocalSearchParams<{ projectId?: string }>();
  if (!projectId) {
    return (
      <>
        <SheetHeader title="Project plan" cancelLabel="Close" />
        <FormScreen>
          <ErrorNote message="Open this screen from a project." />
        </FormScreen>
      </>
    );
  }
  return <ProjectPlanBody projectId={projectId as Id<"projects">} />;
}

function ProjectPlanBody({ projectId }: { projectId: Id<"projects"> }) {
  const status = useLive(api.projectPlans.status, { projectId });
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
  const [briefKey, setBriefKey] = useState(0);

  const [selectedDraftId, setSelectedDraftId] = useState<Id<"projectPlanDrafts"> | null>(null);
  const effectiveDraftId = selectedDraftId ?? status.data?.latestDraft?.id ?? null;
  const detailState = useLive(api.projectPlans.get, effectiveDraftId ? { draftId: effectiveDraftId } : "skip");
  const detail = detailState.data ?? null;

  const [draft, setDraft] = useState<ProjectPlanDraft | null>(null);
  const [manualNotes, setManualNotes] = useState("");
  const [dirty, setDirty] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskKey, setNewTaskKey] = useState(0);
  const [newEquipName, setNewEquipName] = useState("");
  const [newEquipKey, setNewEquipKey] = useState(0);
  const [editingPlanTask, setEditingPlanTask] = useState<{ id: string; title: string } | null>(null);
  const [editingEquipQty, setEditingEquipQty] = useState<{ id: string; name: string; quantity: number } | null>(null);

  const [confirmTasks, setConfirmTasks] = useState(true);
  const [confirmTimeline, setConfirmTimeline] = useState(false);
  const [confirmBudget, setConfirmBudget] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadedKey = detail ? `${detail.id}:${detail.updatedAt}` : "";
  useEffect(() => {
    if (!detail?.editedDraft || dirty) return;
    setDraft(detail.editedDraft);
    setManualNotes(detail.manualNotes);
    setConfirmTasks(detail.hasProjectTasks && detail.editedDraft.tasks.length > 0);
    setConfirmTimeline(Boolean(detail.editedDraft.startDay || detail.editedDraft.dueDay));
    const b = summarizeProjectPlanBudget(detail.editedDraft.equipment);
    setConfirmBudget(Boolean(detail.hasProjectCosts && b.suggestedProjectBudget));
    setFormKey((k) => k + 1);
  }, [loadedKey, detail, dirty]);

  const budget = useMemo(() => (draft ? summarizeProjectPlanBudget(draft.equipment) : null), [draft]);

  if (status.status === "loading" && !status.data) {
    return (
      <>
        <SheetHeader title="Project plan" cancelLabel="Close" />
        <Loading />
      </>
    );
  }
  if (status.status === "error") {
    return (
      <>
        <SheetHeader title="Project plan" cancelLabel="Close" />
        <FormScreen>
          <ErrorNote message={status.error} />
        </FormScreen>
      </>
    );
  }

  const s = status.data!;
  const readOnly = !s.canManage || !detail || detail.status === "applied" || detail.status === "discarded";

  async function onStart(generateWithAi: boolean) {
    if (!brief.trim()) {
      setError("Describe the rollout, move, or refresh first.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await startPlan({
        projectId,
        kind,
        brief: brief.trim(),
        ...(targetStartDay.trim() ? { targetStartDay: targetStartDay.trim() } : {}),
        ...(targetDueDay.trim() ? { targetDueDay: targetDueDay.trim() } : {}),
        generateWithAi,
      });
      setSelectedDraftId(res.draftId);
      setDirty(false);
      setBrief("");
      setBriefKey((k) => k + 1);
      setNotice(generateWithAi ? "Drafting project plan with AI…" : "Manual plan draft created.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onSave(silent = false): Promise<boolean> {
    if (!detail || !draft) return false;
    setBusy(true);
    setError(null);
    if (!silent) setNotice(null);
    try {
      await saveDraft({
        draftId: detail.id,
        draftJson: JSON.stringify(draft),
        manualNotes,
      });
      setDirty(false);
      if (!silent) setNotice("Plan draft saved.");
      return true;
    } catch (caught) {
      setError(errorMessage(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function onRetry() {
    if (!detail) return;
    if (dirty) {
      const saved = await onSave(true);
      if (!saved) return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await retryAi({ draftId: detail.id });
      setNotice("Retrying AI project plan. Manual edits and notes are preserved.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function onUseAiDraft() {
    if (!detail) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await applyAiDraft({ draftId: detail.id });
      setDirty(false);
      setNotice("Loaded AI draft (notes kept).");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  function onConfirmDiscard() {
    if (!detail) return;
    Alert.alert(
      "Discard plan draft?",
      "Discarding closes this draft without creating tasks, assigning staff, reserving equipment, or changing the project.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Discard",
          style: "destructive",
          onPress: () =>
            void (async () => {
              setBusy(true);
              setError(null);
              try {
                await discardDraft({ draftId: detail.id });
                setDirty(false);
                setNotice("Plan draft discarded.");
              } catch (caught) {
                setError(errorMessage(caught));
              } finally {
                setBusy(false);
              }
            })(),
        },
      ],
    );
  }

  function onConfirmApply() {
    if (!detail || !draft) return;
    if (!confirmTasks && !confirmTimeline && !confirmBudget) {
      setError("Select at least one change to apply.");
      return;
    }
    Alert.alert(
      "Apply project plan?",
      "Applies only the selected items. Tasks are created unassigned, no equipment is reserved, and no notifications are sent.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Apply",
          onPress: () =>
            void (async () => {
              setBusy(true);
              setError(null);
              setNotice(null);
              try {
                if (dirty) {
                  const saved = await onSave(true);
                  if (!saved) return;
                }
                const res = await applyPlan({
                  draftId: detail.id,
                  createTasks: confirmTasks,
                  applyTimeline: confirmTimeline,
                  applyBudget: confirmBudget,
                });
                setNotice(
                  `Applied plan: ${res.tasksCreated} unassigned tasks${res.timelineUpdated ? ", dates updated" : ""}${res.budgetUpdated ? ", budget updated" : ""}.`,
                );
              } catch (caught) {
                setError(errorMessage(caught));
              } finally {
                setBusy(false);
              }
            })(),
        },
      ],
    );
  }

  function patchDraft(updater: (current: ProjectPlanDraft) => ProjectPlanDraft) {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
  }

  return (
    <>
      <SheetHeader title="Project plan" cancelLabel="Close" />
      <FormScreen>
        {notice ? (
          <Section>
            <SectionFooter>
              <Note>{notice}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />

        {s.canManage ? (
          <Section title="New plan draft">
            <Picker selectedValue={kind} onValueChange={(value) => setKind(value as ProjectPlanKind)}>
              {PROJECT_PLAN_KINDS.map((k) => (
                <Picker.Item key={k} label={PROJECT_PLAN_KIND_LABELS[k]} value={k} />
              ))}
            </Picker>
            <Field
              key={`brief-${briefKey}`}
              label="Brief"
              placeholder="Describe the rollout, move, or refresh…"
              defaultValue={brief}
              multiline
              onChangeText={setBrief}
            />
            <Field
              key={`start-${briefKey}`}
              label="Target start"
              placeholder="YYYY-MM-DD (optional)"
              defaultValue={targetStartDay}
              autoCapitalize="none"
              onChangeText={setTargetStartDay}
            />
            <Field
              key={`due-${briefKey}`}
              label="Target finish"
              placeholder="YYYY-MM-DD (optional)"
              defaultValue={targetDueDay}
              autoCapitalize="none"
              onChangeText={setTargetDueDay}
            />
            <ActionRow
              icon="sparkles"
              label={busy ? "Working…" : "Draft plan with AI"}
              disabled={busy || !s.enabled || !brief.trim()}
              onPress={() => void onStart(true)}
            />
            <ActionRow
              label="Start manual plan"
              disabled={busy || !brief.trim()}
              onPress={() => void onStart(false)}
            />
            <SectionFooter>
              <Note>
                {s.enabled
                  ? `Uses accessible stock and recorded prices within your role and location scope (${s.provider}:${s.model}). Nothing is created, assigned, reserved, or notified without confirmation.`
                  : `${s.disabledReason ?? "AI project planning is off."} Manual plan drafts still work.`}
              </Note>
            </SectionFooter>
          </Section>
        ) : (
          <Section>
            <SectionFooter>
              <Note>Only the project owner or an admin can draft, edit, discard, or apply plans on this project.</Note>
            </SectionFooter>
          </Section>
        )}

        {s.recentDrafts.length > 0 ? (
          <Section title="Drafts">
            <Picker
              selectedValue={effectiveDraftId ?? ""}
              onValueChange={(value) => {
                setSelectedDraftId(value as Id<"projectPlanDrafts">);
                setDirty(false);
              }}
            >
              {s.recentDrafts.map((row) => (
                <Picker.Item
                  key={row.id}
                  label={`${PROJECT_PLAN_KIND_LABELS[row.kind]} · ${PROJECT_PLAN_STATUS_LABELS[row.status]}`}
                  value={row.id}
                />
              ))}
            </Picker>
          </Section>
        ) : null}

        {detail && draft ? (
          <>
            <Section title="Status">
              <InfoRow label="State" value={PROJECT_PLAN_STATUS_LABELS[detail.status]} />
              {detail.readBy ? <InfoRow label="AI model" value={detail.readBy} /> : null}
              {detail.error ? <ErrorNote message={detail.error} /> : null}
              {detail.status === "failed" && s.canManage && s.enabled ? (
                <ActionRow label="Retry AI draft" disabled={busy} onPress={() => void onRetry()} />
              ) : null}
              {!readOnly && detail.editedByOwner && detail.aiDraft ? (
                <ActionRow label="Use AI draft (keeps notes)" disabled={busy} onPress={() => void onUseAiDraft()} />
              ) : null}
            </Section>

            <Section title="Timeline & assumptions">
              <Field
                key={`summary-${formKey}`}
                label="Summary"
                defaultValue={draft.summary}
                editable={!readOnly}
                multiline
                onChangeText={(value) => patchDraft((d) => ({ ...d, summary: value }))}
              />
              <Field
                key={`dstart-${formKey}`}
                label="Start day"
                placeholder="YYYY-MM-DD"
                defaultValue={draft.startDay ?? ""}
                editable={!readOnly}
                autoCapitalize="none"
                onChangeText={(value) => patchDraft((d) => ({ ...d, startDay: value.trim() || null }))}
              />
              <Field
                key={`ddue-${formKey}`}
                label="Due day"
                placeholder="YYYY-MM-DD"
                defaultValue={draft.dueDay ?? ""}
                editable={!readOnly}
                autoCapitalize="none"
                onChangeText={(value) => patchDraft((d) => ({ ...d, dueDay: value.trim() || null }))}
              />
              <Field
                key={`tassume-${formKey}`}
                label="Date assumption"
                defaultValue={draft.timelineAssumption}
                editable={!readOnly}
                multiline
                onChangeText={(value) => patchDraft((d) => ({ ...d, timelineAssumption: value }))}
              />
              {draft.phases.map((phase) => (
                <InfoRow
                  key={phase.id}
                  label={phase.title}
                  value={`${phase.startDay ?? "…"} → ${phase.endDay ?? "…"}`}
                />
              ))}
            </Section>

            {budget ? (
              <Section title="Budget summary">
                <InfoRow
                  label="Units"
                  value={`${budget.totalUnitsRequested} needed · ${budget.totalUnitsFromStock} in stock · ${budget.totalUnitsToAcquire} to acquire`}
                />
                {budget.byCurrency.map((bucket) => (
                  <InfoRow
                    key={bucket.currency}
                    label={`Net to acquire (${bucket.currency})`}
                    value={formatMinor(bucket.netToAcquireKnownMinor, bucket.currency)}
                  />
                ))}
                <InfoRow label="Unknown-cost items" value={String(budget.unknownCostItemCount)} />
                <SectionFooter>
                  <Note>
                    {`${budget.mixedCurrencies ? "Multiple currencies are shown separately without conversion. " : ""}${
                      budget.hasEstimates ? "Includes estimated prices. " : ""
                    }${
                      budget.hasUnknownCosts
                        ? `${budget.unknownCostItemCount} unknown-cost item(s) excluded from totals until priced.`
                        : "Recorded catalog prices and estimates are separated."
                    }`}
                  </Note>
                </SectionFooter>
              </Section>
            ) : null}

            <Section title={`Equipment (${draft.equipment.length})`}>
              {draft.equipment.map((item) => {
                const toAcquire = computeToAcquireQty(item.quantity, item.availableInStock);
                const priceText =
                  item.unitCostMinor !== null && item.currency
                    ? `${formatMinor(item.unitCostMinor, item.currency)} (${PROJECT_COST_BASIS_LABELS[item.costBasis]})`
                    : PROJECT_COST_BASIS_LABELS[item.costBasis];
                return (
                  <NavRow
                    key={item.id}
                    title={`${item.name} ×${item.quantity}`}
                    subtitle={`${item.availableInStock} in stock · ${toAcquire} to buy`}
                    value={priceText}
                    onPress={
                      readOnly
                        ? undefined
                        : () =>
                            Alert.alert(item.name, `Quantity: ${item.quantity}`, [
                              {
                                text: "Change quantity…",
                                onPress: () =>
                                  setEditingEquipQty({
                                    id: item.id,
                                    name: item.name,
                                    quantity: item.quantity,
                                  }),
                              },
                              {
                                text: "Remove item",
                                style: "destructive",
                                onPress: () =>
                                  patchDraft((d) => ({
                                    ...d,
                                    equipment: d.equipment.filter((e) => e.id !== item.id),
                                  })),
                              },
                              { text: "Cancel", style: "cancel" },
                            ])
                    }
                  />
                );
              })}
              {draft.equipment.map((item, idx) => (
                <SectionFooter key={`a-${item.id}`}>
                  <Note>
                    {`${idx + 1}. ${item.name}: ${item.quantityAssumption || "No qty assumption"} · ${item.costAssumption || "No cost assumption"}`}
                  </Note>
                </SectionFooter>
              ))}
              {!readOnly ? (
                <>
                  <Field
                    key={`newequip-${newEquipKey}`}
                    label="Add equipment"
                    placeholder="Item name (unknown cost)"
                    defaultValue={newEquipName}
                    onChangeText={setNewEquipName}
                  />
                  <ActionRow
                    icon="add"
                    label="Add equipment item"
                    disabled={!newEquipName.trim()}
                    onPress={() => {
                      const name = newEquipName.trim();
                      if (!name) return;
                      patchDraft((d) => ({
                        ...d,
                        equipment: [
                          ...d.equipment,
                          {
                            id: nextId("equip"),
                            name,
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
                            quantityAssumption: "Added manually; confirm quantity.",
                            costAssumption: "Unknown cost — awaiting quote.",
                          },
                        ],
                      }));
                      setNewEquipName("");
                      setNewEquipKey((k) => k + 1);
                    }}
                  />
                </>
              ) : null}
            </Section>

            <Section title={`Checklist tasks (${draft.tasks.length})`}>
              {draft.tasks.map((task, idx) => (
                <NavRow
                  key={task.id}
                  title={`${idx + 1}. ${task.title}`}
                  value={task.dueDay ?? "Unassigned"}
                  onPress={
                    readOnly
                      ? undefined
                      : () =>
                          Alert.alert(task.title, undefined, [
                            {
                              text: "Edit title…",
                              onPress: () => setEditingPlanTask({ id: task.id, title: task.title }),
                            },
                            {
                              text: "Remove task",
                              style: "destructive",
                              onPress: () =>
                                patchDraft((d) => ({
                                  ...d,
                                  tasks: d.tasks.filter((t) => t.id !== task.id),
                                })),
                            },
                            { text: "Cancel", style: "cancel" },
                          ])
                  }
                />
              ))}
              {!readOnly ? (
                <>
                  <Field
                    key={`newtask-${newTaskKey}`}
                    label="Add task"
                    placeholder="Unassigned task title"
                    defaultValue={newTaskTitle}
                    onChangeText={setNewTaskTitle}
                  />
                  <ActionRow
                    icon="add"
                    label="Add task"
                    disabled={!newTaskTitle.trim()}
                    onPress={() => {
                      const title = newTaskTitle.trim();
                      if (!title) return;
                      patchDraft((d) => ({
                        ...d,
                        tasks: [
                          ...d.tasks,
                          {
                            id: nextId("task"),
                            title,
                            notes: "",
                            phase: null,
                            dueDay: d.dueDay,
                            dateAssumption: "Added manually.",
                          },
                        ],
                      }));
                      setNewTaskTitle("");
                      setNewTaskKey((k) => k + 1);
                    }}
                  />
                </>
              ) : null}
              <SectionFooter>
                <Note>All tasks are created unchecked and unassigned. No notifications are sent automatically.</Note>
              </SectionFooter>
            </Section>

            <Section title="Owner notes">
              <Field
                key={`notes-${formKey}`}
                label="Notes"
                placeholder="Notes stay intact across AI failures and retries…"
                defaultValue={manualNotes}
                editable={!readOnly}
                multiline
                onChangeText={(value) => {
                  setManualNotes(value);
                  setDirty(true);
                }}
              />
            </Section>

            {!readOnly ? (
              <Section title="Confirm & apply">
                <Switch
                  label={`Create ${draft.tasks.length} unassigned tasks`}
                  value={confirmTasks && detail.hasProjectTasks && draft.tasks.length > 0}
                  onValueChange={setConfirmTasks}
                />
                <Switch
                  label="Update project start/due dates"
                  value={confirmTimeline && Boolean(draft.startDay || draft.dueDay)}
                  onValueChange={setConfirmTimeline}
                />
                <Switch
                  label="Set project budget (net to acquire)"
                  value={confirmBudget && Boolean(detail.hasProjectCosts && budget?.suggestedProjectBudget)}
                  onValueChange={setConfirmBudget}
                />
                <ActionRow label="Save draft" disabled={busy || !dirty} onPress={() => void onSave()} />
                <ActionRow
                  label="Confirm & apply plan"
                  disabled={busy || detail.status === "running"}
                  onPress={onConfirmApply}
                />
                <ActionRow label="Discard draft" destructive disabled={busy} onPress={onConfirmDiscard} />
              </Section>
            ) : null}
          </>
        ) : null}
      </FormScreen>
      <PromptModal
        visible={Boolean(editingPlanTask)}
        title="Edit task title"
        defaultValue={editingPlanTask?.title ?? ""}
        placeholder="Task title"
        confirmLabel="Save"
        onCancel={() => setEditingPlanTask(null)}
        onConfirm={(val) => {
          const target = editingPlanTask;
          setEditingPlanTask(null);
          if (!target || !val.trim()) return;
          patchDraft((d) => ({
            ...d,
            tasks: d.tasks.map((t) => (t.id === target.id ? { ...t, title: val.trim() } : t)),
          }));
        }}
      />
      <PromptModal
        visible={Boolean(editingEquipQty)}
        title={editingEquipQty ? `${editingEquipQty.name} quantity` : "Quantity"}
        defaultValue={editingEquipQty ? String(editingEquipQty.quantity) : "1"}
        placeholder="Quantity"
        confirmLabel="Save"
        onCancel={() => setEditingEquipQty(null)}
        onConfirm={(val) => {
          const target = editingEquipQty;
          setEditingEquipQty(null);
          const qty = Math.floor(Number(val.trim()));
          if (!target || !Number.isFinite(qty) || qty < 1) return;
          patchDraft((d) => ({
            ...d,
            equipment: d.equipment.map((e) =>
              e.id === target.id
                ? { ...e, quantity: qty, toAcquireQty: computeToAcquireQty(qty, e.availableInStock) }
                : e,
            ),
          }));
        }}
      />
    </>
  );
}
