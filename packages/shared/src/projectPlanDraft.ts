/**
 * Pure deterministic types, catalog grounding, validation, and per-currency
 * budget rollups for AI-assisted IT project planning (#222).
 *
 * Security & accuracy invariants:
 * - Zero Convex or DOM dependencies; runs identically on server, web, and mobile.
 * - Never converts between currencies: budgets stay strictly grouped per currency.
 * - Recorded stock and asset/category prices from the caller's accessible catalog
 *   always win over AI guesses and are explicitly labeled with their basis;
 *   estimates and unknown costs are labeled honestly.
 * - Draft tasks never include staff assignments; equipment items never reserve
 *   stock or assets.
 */

import { isDay, NOTES_MAX, TASK_TITLE_MAX } from "./projects";

/* -------------------------------- constants -------------------------------- */

export const PROJECT_PLAN_KINDS = ["rollout", "move", "refresh", "other"] as const;
export type ProjectPlanKind = (typeof PROJECT_PLAN_KINDS)[number];

export const PROJECT_PLAN_KIND_LABELS: Record<ProjectPlanKind, string> = {
  rollout: "Site / equipment rollout",
  move: "Office move",
  refresh: "Hardware refresh",
  other: "Other IT project",
};

export const PROJECT_PLAN_STATUSES = [
  "draft",
  "running",
  "ready",
  "applied",
  "discarded",
  "failed",
] as const;
export type ProjectPlanStatus = (typeof PROJECT_PLAN_STATUSES)[number];

export const PROJECT_PLAN_STATUS_LABELS: Record<ProjectPlanStatus, string> = {
  draft: "Manual draft",
  running: "Drafting with AI",
  ready: "Ready for review",
  applied: "Applied to project",
  discarded: "Discarded",
  failed: "AI failed (manual draft preserved)",
};

export const PROJECT_EQUIPMENT_KINDS = ["asset", "stock", "other"] as const;
export type ProjectEquipmentKind = (typeof PROJECT_EQUIPMENT_KINDS)[number];

export const PROJECT_EQUIPMENT_KIND_LABELS: Record<ProjectEquipmentKind, string> = {
  asset: "Asset / device",
  stock: "Consumable / stock",
  other: "Service / other",
};

export const PROJECT_COST_BASES = [
  "recorded_stock",
  "recorded_category",
  "recorded_asset_avg",
  "estimate",
  "unknown",
] as const;
export type ProjectCostBasis = (typeof PROJECT_COST_BASES)[number];

export const PROJECT_COST_BASIS_LABELS: Record<ProjectCostBasis, string> = {
  recorded_stock: "Recorded stock price",
  recorded_category: "Recorded replacement price",
  recorded_asset_avg: "Recorded asset average",
  estimate: "Estimate",
  unknown: "Unknown cost",
};

export function isRecordedCostBasis(basis: ProjectCostBasis): boolean {
  return (
    basis === "recorded_stock" ||
    basis === "recorded_category" ||
    basis === "recorded_asset_avg"
  );
}

export const PROJECT_PLAN_BRIEF_MAX = 2000;
export const PROJECT_PLAN_SUMMARY_MAX = 1000;
export const PROJECT_PLAN_ASSUMPTION_MAX = 320;
export const PROJECT_PLAN_NOTES_MAX = 2000;
export const PROJECT_PLAN_MAX_PHASES = 12;
export const PROJECT_PLAN_MAX_TASKS = 60;
export const PROJECT_PLAN_MAX_EQUIPMENT = 50;
export const PROJECT_PLAN_MAX_LIST_ITEMS = 12;
export const PROJECT_PLAN_MAX_QTY = 100_000;
export const PROJECT_PLAN_MAX_UNIT_MINOR = 100_000_000_00; // 100M major units

/* --------------------------------- snapshot -------------------------------- */

/** Sanitized stock item visible inside the caller's role & location scope. */
export type ProjectPlanCatalogStock = {
  stockItemId: string;
  sku: string;
  name: string;
  unit: string;
  categoryName: string | null;
  /** On-hand units strictly across locations accessible to the caller. */
  availableInStock: number;
  unitCostMinor: number | null;
  currency: string | null;
};

/** Sanitized asset category visible inside the caller's role & location scope. */
export type ProjectPlanCatalogCategory = {
  categoryId: string;
  name: string;
  kind: string;
  /** Available (unassigned, in-scope) assets in this category. */
  spareAssetsInScope: number;
  /** Recorded replacement budget from category refresh policy, if set. */
  replacementCostMinor: number | null;
  replacementCurrency: string | null;
  /** Recorded average purchase cost across in-scope owned assets (dominant currency). */
  recordedAssetAvgCostMinor: number | null;
  recordedAssetAvgCurrency: string | null;
  recordedAssetPriceCount: number;
};

/**
 * Sanitized planning snapshot sent to the AI provider (zero employee names,
 * emails, serial numbers, or out-of-scope locations/stock/assets).
 */
export type ProjectPlanSnapshot = {
  generatedDay: string;
  kind: ProjectPlanKind;
  brief: string;
  targetStartDay: string | null;
  targetDueDay: string | null;
  project: {
    projectId: string;
    name: string;
    code: string | null;
    status: string;
    startDay: string | null;
    dueDay: string | null;
    costCenter: string | null;
    budgetMinor: number | null;
    budgetCurrency: string | null;
    accessibleLocations: string[];
    existingTaskCount: number;
    existingTaskTitles: string[];
    hasProjectTasksModule: boolean;
    hasProjectCostsModule: boolean;
  };
  accessSummary: {
    includesInventory: boolean;
    includesAssets: boolean;
    locationScoped: boolean;
    accessibleLocationCount: number | null;
  };
  stockItems: ProjectPlanCatalogStock[];
  categories: ProjectPlanCatalogCategory[];
};

/* ---------------------------------- draft ---------------------------------- */

export type ProjectPlanPhase = {
  id: string;
  title: string;
  startDay: string | null;
  endDay: string | null;
  dateAssumption: string;
};

/** Draft checklist item — intentionally has NO staff assignee fields. */
export type ProjectPlanTaskDraft = {
  id: string;
  title: string;
  notes: string;
  phase: string | null;
  dueDay: string | null;
  dateAssumption: string;
};

/** Draft equipment line with explicit stock netting, cost basis, and assumptions. */
export type ProjectPlanEquipmentDraft = {
  id: string;
  name: string;
  kind: ProjectEquipmentKind;
  stockItemId: string | null;
  stockSku: string | null;
  categoryId: string | null;
  categoryName: string | null;
  quantity: number;
  availableInStock: number;
  toAcquireQty: number;
  unitCostMinor: number | null;
  currency: string | null;
  costBasis: ProjectCostBasis;
  quantityAssumption: string;
  costAssumption: string;
};

export type ProjectPlanDraft = {
  summary: string;
  startDay: string | null;
  dueDay: string | null;
  timelineAssumption: string;
  phases: ProjectPlanPhase[];
  tasks: ProjectPlanTaskDraft[];
  equipment: ProjectPlanEquipmentDraft[];
  assumptions: string[];
  risks: string[];
};

/* --------------------------- raw AI output shape --------------------------- */

export type RawProjectPlanPhase = {
  title: string;
  startDay: string | null;
  endDay: string | null;
  dateAssumption: string;
};

export type RawProjectPlanTask = {
  title: string;
  notes: string;
  phase: string | null;
  dueDay: string | null;
  dateAssumption: string;
};

export type RawProjectPlanEquipment = {
  name: string;
  kind: ProjectEquipmentKind;
  stockItemId: string | null;
  categoryId: string | null;
  quantity: number;
  unitCostMinor: number | null;
  currency: string | null;
  costBasis: ProjectCostBasis;
  quantityAssumption: string;
  costAssumption: string;
};

export type RawProjectPlanDraft = {
  summary: string;
  startDay: string | null;
  dueDay: string | null;
  timelineAssumption: string;
  phases: RawProjectPlanPhase[];
  tasks: RawProjectPlanTask[];
  equipment: RawProjectPlanEquipment[];
  assumptions: string[];
  risks: string[];
};

/* ----------------------------- budget summary ------------------------------ */

export type ProjectPlanBudgetCurrencyBucket = {
  currency: string;
  grossRecordedMinor: number;
  grossEstimatedMinor: number;
  grossKnownMinor: number;
  inStockValueMinor: number;
  netToAcquireRecordedMinor: number;
  netToAcquireEstimatedMinor: number;
  netToAcquireKnownMinor: number;
  recordedItemCount: number;
  estimatedItemCount: number;
};

export type ProjectPlanSuggestedBudget = {
  amountMinor: number;
  currency: string;
  includesEstimates: boolean;
  excludesUnknownItems: boolean;
  unknownCostItemCount: number;
};

export type ProjectPlanBudgetSummary = {
  byCurrency: ProjectPlanBudgetCurrencyBucket[];
  unknownCostItemCount: number;
  unknownCostItemNames: string[];
  totalUnitsRequested: number;
  totalUnitsFromStock: number;
  totalUnitsToAcquire: number;
  hasRecordedCosts: boolean;
  hasEstimates: boolean;
  hasUnknownCosts: boolean;
  mixedCurrencies: boolean;
  suggestedProjectBudget: ProjectPlanSuggestedBudget | null;
};

/* --------------------------------- helpers --------------------------------- */

const CURRENCY_RE = /^[A-Z]{3}$/;

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, max);
}

function cleanMultiline(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function cleanDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return isDay(trimmed) ? trimmed : null;
}

function cleanCurrency(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase();
  return CURRENCY_RE.test(upper) ? upper : null;
}

function cleanPositiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (rounded < 1) return fallback;
  return Math.min(rounded, max);
}

function cleanNonNegativeInt(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  if (rounded < 0) return 0;
  return Math.min(rounded, max);
}

function cleanMinor(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded < 0 || rounded > PROJECT_PLAN_MAX_UNIT_MINOR) return null;
  return rounded;
}

function cleanStringList(values: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of values) {
    const text = cleanText(item, maxLen);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeDayPair(start: string | null, end: string | null): { startDay: string | null; endDay: string | null } {
  if (start && end && end < start) {
    return { startDay: start, endDay: start };
  }
  return { startDay: start, endDay: end };
}

export function computeToAcquireQty(quantity: number, availableInStock: number): number {
  const q = Math.max(0, Math.round(quantity));
  const avail = Math.max(0, Math.round(availableInStock));
  return Math.max(0, q - Math.min(q, avail));
}

/**
 * Deterministically builds an editable manual starter draft so project owners
 * can plan immediately even when AI is turned off or unavailable.
 */
export function buildEmptyProjectPlanDraft(snapshot: ProjectPlanSnapshot): ProjectPlanDraft {
  const pair = normalizeDayPair(
    cleanDay(snapshot.targetStartDay) ?? cleanDay(snapshot.project.startDay),
    cleanDay(snapshot.targetDueDay) ?? cleanDay(snapshot.project.dueDay),
  );
  const assumptions: string[] = [];
  if (!snapshot.accessSummary.includesInventory) {
    assumptions.push("Inventory stock balances and stock prices were not included (Inventory module off or no inventory.read permission).");
  }
  if (!snapshot.accessSummary.includesAssets) {
    assumptions.push("Asset categories and recorded asset prices were not included (no assets.read permission).");
  }
  if (snapshot.accessSummary.locationScoped) {
    assumptions.push("Stock counts and recorded asset prices reflect only locations within your location scope.");
  }

  return {
    summary: snapshot.brief.slice(0, PROJECT_PLAN_SUMMARY_MAX),
    startDay: pair.startDay,
    dueDay: pair.endDay,
    timelineAssumption:
      pair.startDay || pair.endDay
        ? "Dates initialized from the project or requested target dates; adjust milestones after confirming lead times."
        : "No start or due dates set yet; enter target dates once vendor lead times and site access are confirmed.",
    phases: [],
    tasks: [],
    equipment: [],
    assumptions,
    risks: [],
  };
}

/**
 * Grounds an AI-generated project plan against the real accessible catalog:
 * - Recorded stock counts and unit prices from `snapshot.stockItems` override
 *   AI guesses whenever an item matches a real stock item.
 * - Recorded category replacement costs or in-scope asset averages from
 *   `snapshot.categories` override AI guesses whenever an item matches a real
 *   asset category.
 * - Any unrecorded price with a number is explicitly forced to `costBasis: "estimate"`.
 * - Any item lacking a price is explicitly forced to `costBasis: "unknown"`.
 * - Quantities, dates, and assumptions are validated and normalized.
 */
export function normalizeProjectPlanAiDraft(
  raw: RawProjectPlanDraft,
  snapshot: ProjectPlanSnapshot,
): ProjectPlanDraft {
  const stockById = new Map(snapshot.stockItems.map((s) => [s.stockItemId, s]));
  const categoryById = new Map(snapshot.categories.map((c) => [c.categoryId, c]));

  const pair = normalizeDayPair(
    cleanDay(raw.startDay) ?? cleanDay(snapshot.targetStartDay) ?? cleanDay(snapshot.project.startDay),
    cleanDay(raw.dueDay) ?? cleanDay(snapshot.targetDueDay) ?? cleanDay(snapshot.project.dueDay),
  );

  const phases: ProjectPlanPhase[] = [];
  for (const [idx, item] of (raw.phases ?? []).entries()) {
    if (phases.length >= PROJECT_PLAN_MAX_PHASES) break;
    const title = cleanText(item.title, 120);
    if (!title) continue;
    const phaseDays = normalizeDayPair(cleanDay(item.startDay), cleanDay(item.endDay));
    phases.push({
      id: `phase-${idx + 1}`,
      title,
      startDay: phaseDays.startDay,
      endDay: phaseDays.endDay,
      dateAssumption:
        cleanText(item.dateAssumption, PROJECT_PLAN_ASSUMPTION_MAX) ||
        "Estimated milestone timing based on project brief; verify against site and vendor lead times.",
    });
  }

  const tasks: ProjectPlanTaskDraft[] = [];
  for (const [idx, item] of (raw.tasks ?? []).entries()) {
    if (tasks.length >= PROJECT_PLAN_MAX_TASKS) break;
    const title = cleanText(item.title, TASK_TITLE_MAX);
    if (!title) continue;
    tasks.push({
      id: `task-${idx + 1}`,
      title,
      notes: cleanMultiline(item.notes, NOTES_MAX),
      phase: cleanText(item.phase, 80) || null,
      dueDay: cleanDay(item.dueDay),
      dateAssumption:
        cleanText(item.dateAssumption, PROJECT_PLAN_ASSUMPTION_MAX) ||
        (cleanDay(item.dueDay)
          ? "Target date estimated from project schedule; confirm before assigning staff."
          : "No due date assumed yet."),
    });
  }

  const equipment: ProjectPlanEquipmentDraft[] = [];
  for (const [idx, item] of (raw.equipment ?? []).entries()) {
    if (equipment.length >= PROJECT_PLAN_MAX_EQUIPMENT) break;
    const rawName = cleanText(item.name, 160);
    const matchedStock = item.stockItemId ? stockById.get(item.stockItemId) ?? null : null;
    const matchedCategory = !matchedStock && item.categoryId ? categoryById.get(item.categoryId) ?? null : null;
    const name = rawName || matchedStock?.name || matchedCategory?.name || "";
    if (!name) continue;

    const quantity = cleanPositiveInt(item.quantity, 1, PROJECT_PLAN_MAX_QTY);
    const aiUnitCost = cleanMinor(item.unitCostMinor);
    const aiCurrency = cleanCurrency(item.currency);

    let kind: ProjectEquipmentKind = PROJECT_EQUIPMENT_KINDS.includes(item.kind) ? item.kind : "other";
    let stockItemId: string | null = null;
    let stockSku: string | null = null;
    let categoryId: string | null = null;
    let categoryName: string | null = null;
    let availableInStock = 0;
    let unitCostMinor: number | null = null;
    let currency: string | null = null;
    let costBasis: ProjectCostBasis = "unknown";
    let defaultCostAssumption = "No recorded price available in Nidus; enter a vendor quote before budgeting.";

    if (matchedStock) {
      kind = "stock";
      stockItemId = matchedStock.stockItemId;
      stockSku = matchedStock.sku;
      categoryName = matchedStock.categoryName;
      availableInStock = Math.max(0, Math.round(matchedStock.availableInStock));
      if (matchedStock.unitCostMinor !== null && matchedStock.currency) {
        unitCostMinor = matchedStock.unitCostMinor;
        currency = matchedStock.currency;
        costBasis = "recorded_stock";
        defaultCostAssumption = `Uses recorded stock unit cost for SKU ${matchedStock.sku}.`;
      } else if (aiUnitCost !== null && aiCurrency) {
        unitCostMinor = aiUnitCost;
        currency = aiCurrency;
        costBasis = "estimate";
        defaultCostAssumption = `AI estimate — SKU ${matchedStock.sku} has no recorded unit cost in Nidus.`;
      } else {
        costBasis = "unknown";
        defaultCostAssumption = `Unknown cost — SKU ${matchedStock.sku} has no recorded unit cost in Nidus.`;
      }
    } else if (matchedCategory) {
      kind = "asset";
      categoryId = matchedCategory.categoryId;
      categoryName = matchedCategory.name;
      availableInStock = Math.max(0, Math.round(matchedCategory.spareAssetsInScope));
      if (matchedCategory.replacementCostMinor !== null && matchedCategory.replacementCurrency) {
        unitCostMinor = matchedCategory.replacementCostMinor;
        currency = matchedCategory.replacementCurrency;
        costBasis = "recorded_category";
        defaultCostAssumption = `Uses recorded refresh replacement price for category "${matchedCategory.name}".`;
      } else if (
        matchedCategory.recordedAssetAvgCostMinor !== null &&
        matchedCategory.recordedAssetAvgCurrency
      ) {
        unitCostMinor = matchedCategory.recordedAssetAvgCostMinor;
        currency = matchedCategory.recordedAssetAvgCurrency;
        costBasis = "recorded_asset_avg";
        defaultCostAssumption = `Uses recorded average purchase cost across ${matchedCategory.recordedAssetPriceCount} accessible "${matchedCategory.name}" ${matchedCategory.recordedAssetPriceCount === 1 ? "asset" : "assets"}.`;
      } else if (aiUnitCost !== null && aiCurrency) {
        unitCostMinor = aiUnitCost;
        currency = aiCurrency;
        costBasis = "estimate";
        defaultCostAssumption = `AI estimate — category "${matchedCategory.name}" has no recorded replacement or purchase price in scope.`;
      } else {
        costBasis = "unknown";
        defaultCostAssumption = `Unknown cost — category "${matchedCategory.name}" has no recorded price in scope.`;
      }
    } else {
      // Unmatched item: cannot claim accessible catalog stock or recorded catalog price.
      availableInStock = 0;
      if (aiUnitCost !== null && aiCurrency) {
        unitCostMinor = aiUnitCost;
        currency = aiCurrency;
        costBasis = "estimate";
        defaultCostAssumption = "AI estimate — item is not matched to a priced catalog record in Nidus.";
      } else {
        costBasis = "unknown";
        defaultCostAssumption = "Unknown cost — obtain a vendor quote or link to a catalog item.";
      }
    }

    const aiCostAssumption = cleanText(item.costAssumption, PROJECT_PLAN_ASSUMPTION_MAX);
    const costAssumption = isRecordedCostBasis(costBasis)
      ? defaultCostAssumption
      : aiCostAssumption || defaultCostAssumption;

    equipment.push({
      id: `equip-${idx + 1}`,
      name,
      kind,
      stockItemId,
      stockSku,
      categoryId,
      categoryName,
      quantity,
      availableInStock,
      toAcquireQty: computeToAcquireQty(quantity, availableInStock),
      unitCostMinor,
      currency,
      costBasis,
      quantityAssumption:
        cleanText(item.quantityAssumption, PROJECT_PLAN_ASSUMPTION_MAX) ||
        `Estimated quantity (${quantity}) derived from project brief; confirm headcount and spares.`,
      costAssumption,
    });
  }

  const assumptions = cleanStringList(raw.assumptions, PROJECT_PLAN_MAX_LIST_ITEMS, PROJECT_PLAN_ASSUMPTION_MAX);
  if (snapshot.accessSummary.locationScoped) {
    const scopeNote =
      "Accessible stock counts and recorded asset prices reflect only locations within your location scope.";
    if (!assumptions.some((a) => a.toLowerCase().includes("location scope"))) {
      assumptions.push(scopeNote);
    }
  }
  if (!snapshot.accessSummary.includesInventory) {
    const invNote =
      "Stock balances and stock prices were not available for this draft; verify stock on hand separately.";
    if (!assumptions.some((a) => a.toLowerCase().includes("stock balances"))) {
      assumptions.push(invNote);
    }
  }

  return {
    summary:
      cleanText(raw.summary, PROJECT_PLAN_SUMMARY_MAX) ||
      snapshot.brief.slice(0, PROJECT_PLAN_SUMMARY_MAX),
    startDay: pair.startDay,
    dueDay: pair.endDay,
    timelineAssumption:
      cleanText(raw.timelineAssumption, PROJECT_PLAN_ASSUMPTION_MAX) ||
      "Dates are draft estimates based on your brief and should be confirmed against lead times and site access.",
    phases,
    tasks,
    equipment,
    assumptions: assumptions.slice(0, PROJECT_PLAN_MAX_LIST_ITEMS),
    risks: cleanStringList(raw.risks, PROJECT_PLAN_MAX_LIST_ITEMS, PROJECT_PLAN_ASSUMPTION_MAX),
  };
}

/**
 * Validates and sanitizes an owner-edited draft before saving to Convex.
 * Recomputes `toAcquireQty` deterministically, enforces date & cost invariants,
 * and ensures unknown/estimated costs are never mislabeled.
 */
export function sanitizeEditedProjectPlanDraft(
  input: unknown,
  snapshot: ProjectPlanSnapshot | null,
): { ok: true; draft: ProjectPlanDraft } | { ok: false; error: string } {
  if (!input || typeof input !== "object") {
    return { ok: false, error: "Plan draft data is missing or invalid." };
  }
  const obj = input as Record<string, unknown>;
  const stockById = new Map((snapshot?.stockItems ?? []).map((s) => [s.stockItemId, s]));
  const categoryById = new Map((snapshot?.categories ?? []).map((c) => [c.categoryId, c]));

  const rawStart = typeof obj.startDay === "string" && obj.startDay.trim() ? obj.startDay.trim() : null;
  const rawDue = typeof obj.dueDay === "string" && obj.dueDay.trim() ? obj.dueDay.trim() : null;
  if (rawStart && !isDay(rawStart)) return { ok: false, error: "Project start date must be a valid YYYY-MM-DD day." };
  if (rawDue && !isDay(rawDue)) return { ok: false, error: "Project due date must be a valid YYYY-MM-DD day." };
  if (rawStart && rawDue && rawDue < rawStart) {
    return { ok: false, error: "Project due date cannot be before the start date." };
  }

  const rawPhases = Array.isArray(obj.phases) ? obj.phases : [];
  if (rawPhases.length > PROJECT_PLAN_MAX_PHASES) {
    return { ok: false, error: `A plan can have at most ${PROJECT_PLAN_MAX_PHASES} timeline phases.` };
  }
  const phases: ProjectPlanPhase[] = [];
  for (const [idx, raw] of rawPhases.entries()) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    const title = cleanText(p.title, 120);
    if (!title) continue;
    const pStart = typeof p.startDay === "string" && p.startDay.trim() ? p.startDay.trim() : null;
    const pEnd = typeof p.endDay === "string" && p.endDay.trim() ? p.endDay.trim() : null;
    if (pStart && !isDay(pStart)) return { ok: false, error: `Phase "${title}" has an invalid start date.` };
    if (pEnd && !isDay(pEnd)) return { ok: false, error: `Phase "${title}" has an invalid end date.` };
    if (pStart && pEnd && pEnd < pStart) {
      return { ok: false, error: `Phase "${title}" end date cannot be before its start date.` };
    }
    phases.push({
      id: cleanText(p.id, 48) || `phase-${idx + 1}`,
      title,
      startDay: pStart,
      endDay: pEnd,
      dateAssumption: cleanText(p.dateAssumption, PROJECT_PLAN_ASSUMPTION_MAX),
    });
  }

  const rawTasks = Array.isArray(obj.tasks) ? obj.tasks : [];
  if (rawTasks.length > PROJECT_PLAN_MAX_TASKS) {
    return { ok: false, error: `A plan draft can have at most ${PROJECT_PLAN_MAX_TASKS} checklist tasks.` };
  }
  const tasks: ProjectPlanTaskDraft[] = [];
  for (const [idx, raw] of rawTasks.entries()) {
    if (!raw || typeof raw !== "object") continue;
    const t = raw as Record<string, unknown>;
    const title = cleanText(t.title, TASK_TITLE_MAX);
    if (!title) continue;
    const due = typeof t.dueDay === "string" && t.dueDay.trim() ? t.dueDay.trim() : null;
    if (due && !isDay(due)) return { ok: false, error: `Task "${title}" has an invalid due date.` };
    tasks.push({
      id: cleanText(t.id, 48) || `task-${idx + 1}`,
      title,
      notes: cleanMultiline(t.notes, NOTES_MAX),
      phase: cleanText(t.phase, 80) || null,
      dueDay: due,
      dateAssumption: cleanText(t.dateAssumption, PROJECT_PLAN_ASSUMPTION_MAX),
    });
  }

  const rawEquipment = Array.isArray(obj.equipment) ? obj.equipment : [];
  if (rawEquipment.length > PROJECT_PLAN_MAX_EQUIPMENT) {
    return { ok: false, error: `A plan draft can list at most ${PROJECT_PLAN_MAX_EQUIPMENT} equipment items.` };
  }
  const equipment: ProjectPlanEquipmentDraft[] = [];
  for (const [idx, raw] of rawEquipment.entries()) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as Record<string, unknown>;
    const name = cleanText(e.name, 160);
    if (!name) continue;
    const kind: ProjectEquipmentKind =
      typeof e.kind === "string" && (PROJECT_EQUIPMENT_KINDS as readonly string[]).includes(e.kind)
        ? (e.kind as ProjectEquipmentKind)
        : "other";
    const stockItemId = typeof e.stockItemId === "string" && stockById.has(e.stockItemId) ? e.stockItemId : null;
    const matchedStock = stockItemId ? stockById.get(stockItemId)! : null;
    const categoryId =
      !matchedStock && typeof e.categoryId === "string" && categoryById.has(e.categoryId) ? e.categoryId : null;
    const matchedCategory = categoryId ? categoryById.get(categoryId)! : null;

    const quantity = cleanPositiveInt(e.quantity, 1, PROJECT_PLAN_MAX_QTY);
    const availableInStock = matchedStock
      ? matchedStock.availableInStock
      : matchedCategory
        ? matchedCategory.spareAssetsInScope
        : cleanNonNegativeInt(e.availableInStock, PROJECT_PLAN_MAX_QTY);

    const rawUnit = cleanMinor(e.unitCostMinor);
    const rawCurr = cleanCurrency(e.currency);
    let unitCostMinor: number | null = rawUnit !== null && rawCurr !== null ? rawUnit : null;
    let currency: string | null = unitCostMinor !== null ? rawCurr : null;
    let costBasis: ProjectCostBasis =
      typeof e.costBasis === "string" && (PROJECT_COST_BASES as readonly string[]).includes(e.costBasis)
        ? (e.costBasis as ProjectCostBasis)
        : "unknown";

    if (unitCostMinor === null || currency === null) {
      unitCostMinor = null;
      currency = null;
      costBasis = "unknown";
    } else if (costBasis === "unknown") {
      costBasis = "estimate";
    } else if (
      costBasis === "recorded_stock" &&
      (!matchedStock || matchedStock.unitCostMinor !== unitCostMinor || matchedStock.currency !== currency)
    ) {
      costBasis = "estimate";
    } else if (
      costBasis === "recorded_category" &&
      (!matchedCategory ||
        matchedCategory.replacementCostMinor !== unitCostMinor ||
        matchedCategory.replacementCurrency !== currency)
    ) {
      costBasis = "estimate";
    } else if (
      costBasis === "recorded_asset_avg" &&
      (!matchedCategory ||
        matchedCategory.recordedAssetAvgCostMinor !== unitCostMinor ||
        matchedCategory.recordedAssetAvgCurrency !== currency)
    ) {
      costBasis = "estimate";
    }

    equipment.push({
      id: cleanText(e.id, 48) || `equip-${idx + 1}`,
      name,
      kind,
      stockItemId,
      stockSku: matchedStock?.sku ?? null,
      categoryId,
      categoryName: matchedStock?.categoryName ?? matchedCategory?.name ?? null,
      quantity,
      availableInStock,
      toAcquireQty: computeToAcquireQty(quantity, availableInStock),
      unitCostMinor,
      currency,
      costBasis,
      quantityAssumption: cleanText(e.quantityAssumption, PROJECT_PLAN_ASSUMPTION_MAX),
      costAssumption: cleanText(e.costAssumption, PROJECT_PLAN_ASSUMPTION_MAX),
    });
  }

  return {
    ok: true,
    draft: {
      summary: cleanText(obj.summary, PROJECT_PLAN_SUMMARY_MAX),
      startDay: rawStart,
      dueDay: rawDue,
      timelineAssumption: cleanText(obj.timelineAssumption, PROJECT_PLAN_ASSUMPTION_MAX),
      phases,
      tasks,
      equipment,
      assumptions: cleanStringList(obj.assumptions, PROJECT_PLAN_MAX_LIST_ITEMS, PROJECT_PLAN_ASSUMPTION_MAX),
      risks: cleanStringList(obj.risks, PROJECT_PLAN_MAX_LIST_ITEMS, PROJECT_PLAN_ASSUMPTION_MAX),
    },
  };
}

/**
 * Deterministically summarizes project equipment costs per currency without
 * ever converting between currencies. Clearly separates recorded prices from
 * estimates and flags unknown-cost items.
 */
export function summarizeProjectPlanBudget(
  equipment: readonly ProjectPlanEquipmentDraft[],
): ProjectPlanBudgetSummary {
  const buckets = new Map<string, ProjectPlanBudgetCurrencyBucket>();
  const unknownCostItemNames: string[] = [];
  let totalUnitsRequested = 0;
  let totalUnitsFromStock = 0;
  let totalUnitsToAcquire = 0;
  let hasRecordedCosts = false;
  let hasEstimates = false;

  for (const item of equipment) {
    const qty = Math.max(0, Math.round(item.quantity));
    const avail = Math.max(0, Math.round(item.availableInStock));
    const fromStock = Math.min(qty, avail);
    const toAcquire = computeToAcquireQty(qty, avail);
    totalUnitsRequested += qty;
    totalUnitsFromStock += fromStock;
    totalUnitsToAcquire += toAcquire;

    if (item.costBasis === "unknown" || item.unitCostMinor === null || !item.currency) {
      unknownCostItemNames.push(item.name);
      continue;
    }

    const currency = item.currency.toUpperCase();
    const bucket = buckets.get(currency) ?? {
      currency,
      grossRecordedMinor: 0,
      grossEstimatedMinor: 0,
      grossKnownMinor: 0,
      inStockValueMinor: 0,
      netToAcquireRecordedMinor: 0,
      netToAcquireEstimatedMinor: 0,
      netToAcquireKnownMinor: 0,
      recordedItemCount: 0,
      estimatedItemCount: 0,
    };

    const gross = qty * item.unitCostMinor;
    const stockVal = fromStock * item.unitCostMinor;
    const net = toAcquire * item.unitCostMinor;

    bucket.inStockValueMinor += stockVal;
    if (isRecordedCostBasis(item.costBasis)) {
      hasRecordedCosts = true;
      bucket.grossRecordedMinor += gross;
      bucket.netToAcquireRecordedMinor += net;
      bucket.recordedItemCount += 1;
    } else {
      hasEstimates = true;
      bucket.grossEstimatedMinor += gross;
      bucket.netToAcquireEstimatedMinor += net;
      bucket.estimatedItemCount += 1;
    }
    bucket.grossKnownMinor = bucket.grossRecordedMinor + bucket.grossEstimatedMinor;
    bucket.netToAcquireKnownMinor = bucket.netToAcquireRecordedMinor + bucket.netToAcquireEstimatedMinor;
    buckets.set(currency, bucket);
  }

  const byCurrency = [...buckets.values()].sort(
    (a, b) => b.netToAcquireKnownMinor - a.netToAcquireKnownMinor || a.currency.localeCompare(b.currency),
  );
  const unknownCostItemCount = unknownCostItemNames.length;
  const mixedCurrencies = byCurrency.length > 1;
  const single = byCurrency.length === 1 ? byCurrency[0]! : null;

  const suggestedProjectBudget: ProjectPlanSuggestedBudget | null =
    single && !mixedCurrencies
      ? {
          amountMinor: single.netToAcquireKnownMinor,
          currency: single.currency,
          includesEstimates: single.netToAcquireEstimatedMinor > 0,
          excludesUnknownItems: unknownCostItemCount > 0,
          unknownCostItemCount,
        }
      : null;

  return {
    byCurrency,
    unknownCostItemCount,
    unknownCostItemNames,
    totalUnitsRequested,
    totalUnitsFromStock,
    totalUnitsToAcquire,
    hasRecordedCosts,
    hasEstimates,
    hasUnknownCosts: unknownCostItemCount > 0,
    mixedCurrencies,
    suggestedProjectBudget,
  };
}
