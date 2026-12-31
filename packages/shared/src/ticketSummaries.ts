/**
 * Shared types, PII redaction, deterministic ticket rollups (by asset, model,
 * and location), and strict AI output normalization for #219 ("Summarize
 * Freshdesk tickets and highlight recurring hardware problems").
 *
 * Pure module with no Convex/browser dependencies so both server and clients
 * compute identical counts, date ranges, and grounded findings.
 */

import { ticketCountsAsRecurring, ticketQualifies } from "./freshdesk";
import {
  ASSET_STATUS_LABELS,
  RELIABILITY_RECURRING_THRESHOLD,
  TICKET_CLASSIFICATION_LABELS,
  TICKETING_PROVIDER_LABELS,
  type AssetCondition,
  type AssetStatus,
  type TicketClassification,
  type TicketingProvider,
} from "./model";
import { DAY_MS, isoDate } from "./reporting";

export const TICKET_SUMMARY_SCOPES = ["asset", "fleet"] as const;
export type TicketSummaryScope = (typeof TICKET_SUMMARY_SCOPES)[number];

/** Allowed lookback windows in days (`0` means all recorded history). */
export const TICKET_SUMMARY_WINDOWS = [30, 90, 180, 365, 0] as const;
export type TicketSummaryWindowDays = (typeof TICKET_SUMMARY_WINDOWS)[number];

export const TICKET_SUMMARY_WINDOW_LABELS: Record<TicketSummaryWindowDays, string> = {
  30: "Last 30 days",
  90: "Last 90 days",
  180: "Last 180 days",
  365: "Last 12 months",
  0: "All recorded history",
};

export const TICKET_SUMMARY_FINDING_KINDS = ["asset_history", "model", "location"] as const;
export type TicketSummaryFindingKind = (typeof TICKET_SUMMARY_FINDING_KINDS)[number];

export const TICKET_SUMMARY_SEVERITIES = ["high", "moderate", "watch"] as const;
export type TicketSummarySeverity = (typeof TICKET_SUMMARY_SEVERITIES)[number];

export const TICKET_SUMMARY_SEVERITY_LABELS: Record<TicketSummarySeverity, string> = {
  high: "High",
  moderate: "Moderate",
  watch: "Watch",
};

export const TICKET_SUMMARY_REVIEW_STATUSES = ["open", "investigating", "resolved", "dismissed"] as const;
export type TicketSummaryReviewStatus = (typeof TICKET_SUMMARY_REVIEW_STATUSES)[number];

export const TICKET_SUMMARY_REVIEW_LABELS: Record<TicketSummaryReviewStatus, string> = {
  open: "Open",
  investigating: "Investigating",
  resolved: "Resolved",
  dismissed: "Dismissed",
};

export const TICKET_SUMMARY_MAX_TICKETS = 250;
export const TICKET_SUMMARY_MAX_ASSETS = 150;
export const TICKET_SUMMARY_SUBJECT_MAX = 180;
export const TICKET_SUMMARY_EXCERPT_MAX = 280;
export const TICKET_SUMMARY_MANUAL_NOTES_MAX = 2000;
export const TICKET_SUMMARY_DECISION_NOTE_MAX = 500;
export const TICKET_SUMMARY_MAX_FINDINGS = 24;

/** Threshold below which history is explicitly flagged as sparse. */
export const TICKET_SUMMARY_SPARSE_THRESHOLD = 3;

export function isTicketSummaryWindow(value: number): value is TicketSummaryWindowDays {
  return (TICKET_SUMMARY_WINDOWS as readonly number[]).includes(value);
}

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const URL_RE = /\b(?:https?:\/\/|mailto:|ftp:\/\/|www\.)[^\s<>()]+/gi;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g;
const ATTACHMENT_LINE_RE =
  /(?:^|\n)\s*(?:attachments?|attached files?|screenshots?|inline images?)\s*:[^\n]*/gi;
const FORWARDED_HEADER_RE =
  /(?:^|\n)\s*(?:from|to|cc|bcc|sent|reply-to|requester)\s*:[^\n]*/gi;
const ASSET_EMAIL_SIG_RE = /\b(?:thanks|regards|best|sincerely|cheers),?\s*\n[\s\S]{0,160}$/i;

/**
 * Sanitizes free-text ticket subject/excerpt before storing in the AI snapshot
 * or sending to a company's AI provider. Strips email addresses, URLs/links,
 * phone numbers, attachment headers, email forwarding headers, and signatures.
 */
export function sanitizeTicketTextForAi(raw: string | null | undefined, maxLen: number): string {
  if (!raw) return "";
  let cleaned = raw
    .replace(/\r\n?/g, "\n")
    .replace(ATTACHMENT_LINE_RE, "")
    .replace(FORWARDED_HEADER_RE, "")
    .replace(ASSET_EMAIL_SIG_RE, "")
    .replace(EMAIL_RE, "[email redacted]")
    .replace(URL_RE, "[link redacted]")
    .replace(PHONE_RE, "[phone redacted]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length > maxLen) {
    cleaned = `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
  }
  return cleaned;
}

/** Deterministic anonymized ticket evidence passed to the AI provider (no requester email, rawJson, or attachments). */
export type TicketSummaryTicketEvidence = {
  ticketId: string;
  ticketRef: string;
  provider: TicketingProvider;
  providerLabel: string;
  openedDay: string;
  openedAt: number;
  status: string;
  classification: TicketClassification;
  classificationLabel: string;
  qualifying: boolean;
  recurringType: boolean;
  subject: string;
  excerpt: string | null;
  assetIds: string[];
};

/** Deterministic anonymized asset evidence (no employee name, email, or serial number). */
export type TicketSummaryAssetEvidence = {
  assetId: string;
  assetTag: string;
  name: string;
  category: string;
  make: string | null;
  model: string | null;
  modelKey: string;
  modelLabel: string;
  locationId: string | null;
  locationName: string;
  status: AssetStatus;
  statusLabel: string;
  condition: AssetCondition;
  ticketCount: number;
  qualifyingTicketCount: number;
  openTicketCount: number;
  repeatedClassifications: Array<{ classification: TicketClassification; label: string; count: number }>;
  firstTicketDay: string | null;
  lastTicketDay: string | null;
};

export type TicketSummaryClassificationCount = {
  classification: TicketClassification;
  label: string;
  count: number;
};

/** Deterministic model or location hardware rollup computed strictly from linked records. */
export type TicketSummaryGroupRollup = {
  groupKind: "model" | "location";
  key: string;
  label: string;
  category: string | null;
  ticketCount: number;
  qualifyingTicketCount: number;
  openTicketCount: number;
  affectedAssetCount: number;
  repeatedAssetCount: number;
  periodStartDay: string | null;
  periodEndDay: string | null;
  classificationCounts: TicketSummaryClassificationCount[];
  assetIds: string[];
  ticketIds: string[];
  isRecurring: boolean;
};

export type TicketSummarySnapshot = {
  scope: TicketSummaryScope;
  windowDays: TicketSummaryWindowDays;
  windowLabel: string;
  periodStartDay: string | null;
  periodEndDay: string | null;
  generatedAtDay: string;
  providerFilter: TicketingProvider | null;
  scopeDescription: string;
  asset: TicketSummaryAssetEvidence | null;
  totalTickets: number;
  qualifyingTickets: number;
  nonQualifyingTickets: number;
  openTickets: number;
  distinctAssets: number;
  repeatedAssetCount: number;
  truncatedTickets: boolean;
  classificationCounts: TicketSummaryClassificationCount[];
  sparseHistory: boolean;
  sparseHistoryReason: string | null;
  assets: TicketSummaryAssetEvidence[];
  tickets: TicketSummaryTicketEvidence[];
  byModel: TicketSummaryGroupRollup[];
  byLocation: TicketSummaryGroupRollup[];
};

export type TicketSummaryAssetInput = {
  assetId: string;
  assetTag: string;
  name: string;
  category: string;
  make: string | null;
  model: string | null;
  locationId: string | null;
  locationName: string | null;
  status: AssetStatus;
  condition: AssetCondition;
};

export type TicketSummaryTicketInput = {
  ticketId: string;
  externalTicketId: string;
  provider: TicketingProvider;
  openedAt: number;
  status: string;
  classification: TicketClassification;
  subject: string;
  descriptionExcerpt: string | null;
  assetIds: string[];
};

export type BuildTicketSummarySnapshotInput = {
  scope: TicketSummaryScope;
  windowDays: TicketSummaryWindowDays;
  now: number;
  providerFilter: TicketingProvider | null;
  scopeDescription: string;
  targetAsset?: TicketSummaryAssetInput | null;
  assets: TicketSummaryAssetInput[];
  tickets: TicketSummaryTicketInput[];
};

function ticketRefFor(provider: TicketingProvider, externalTicketId: string): string {
  const id = externalTicketId.trim();
  if (!id) return "#?";
  if (provider === "jira_sm" || provider === "autotask" || /^[A-Z]{2,}-\d+$/i.test(id)) return id;
  return id.startsWith("#") ? id : `#${id}`;
}

function modelIdentity(asset: TicketSummaryAssetInput): { key: string; label: string } {
  const make = asset.make?.trim() ?? "";
  const model = asset.model?.trim() ?? "";
  const category = asset.category.trim() || "Uncategorized";
  if (make && model) {
    const label = model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
    return { key: `model:${label.toLowerCase()}`, label };
  }
  if (model) return { key: `model:${model.toLowerCase()}`, label: model };
  if (make) return { key: `make:${make.toLowerCase()}:${category.toLowerCase()}`, label: `${make} (${category})` };
  return { key: `unspecified:${category.toLowerCase()}`, label: `Unspecified model (${category})` };
}

function isTicketOpenStatus(status: string): boolean {
  const lower = status.trim().toLowerCase();
  if (!lower) return false;
  return !/(closed|resolved|done|cancelled|canceled|solved|completed)/.test(lower);
}

function countClassifications(tickets: readonly TicketSummaryTicketEvidence[]): TicketSummaryClassificationCount[] {
  const map = new Map<TicketClassification, number>();
  for (const t of tickets) {
    map.set(t.classification, (map.get(t.classification) ?? 0) + 1);
  }
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([classification, count]) => ({
      classification,
      label: TICKET_CLASSIFICATION_LABELS[classification] ?? classification,
      count,
    }));
}

/**
 * Deterministically builds the anonymized evidence snapshot + model/location
 * hardware rollups from live Nidus records. Never includes requester emails,
 * attachments, employee names, or serial numbers.
 */
export function buildTicketSummarySnapshot(input: BuildTicketSummarySnapshotInput): TicketSummarySnapshot {
  const cutoff = input.windowDays > 0 ? input.now - input.windowDays * DAY_MS : null;
  const generatedAtDay = isoDate(input.now);
  const windowLabel = TICKET_SUMMARY_WINDOW_LABELS[input.windowDays];

  const assetById = new Map<string, TicketSummaryAssetInput>();
  for (const a of input.assets) assetById.set(a.assetId, a);
  if (input.targetAsset) assetById.set(input.targetAsset.assetId, input.targetAsset);

  // Filter tickets by window, provider, and in-scope assets, newest first.
  const filteredTickets: TicketSummaryTicketEvidence[] = [];
  const sortedRaw = [...input.tickets].sort((a, b) => b.openedAt - a.openedAt);

  for (const raw of sortedRaw) {
    if (cutoff !== null && raw.openedAt < cutoff) continue;
    if (input.providerFilter && raw.provider !== input.providerFilter) continue;
    const validAssetIds = [...new Set(raw.assetIds.filter((id) => assetById.has(id)))];
    if (validAssetIds.length === 0) continue;
    if (input.scope === "asset" && input.targetAsset && !validAssetIds.includes(input.targetAsset.assetId)) {
      continue;
    }
    const cleanSubject = sanitizeTicketTextForAi(raw.subject, TICKET_SUMMARY_SUBJECT_MAX) || `Ticket ${raw.externalTicketId}`;
    const cleanExcerpt = sanitizeTicketTextForAi(raw.descriptionExcerpt, TICKET_SUMMARY_EXCERPT_MAX) || null;
    const qualifying = ticketQualifies(raw.classification);
    filteredTickets.push({
      ticketId: raw.ticketId,
      ticketRef: ticketRefFor(raw.provider, raw.externalTicketId),
      provider: raw.provider,
      providerLabel: TICKETING_PROVIDER_LABELS[raw.provider],
      openedDay: isoDate(raw.openedAt),
      openedAt: raw.openedAt,
      status: raw.status.trim() || "Open",
      classification: raw.classification,
      classificationLabel: TICKET_CLASSIFICATION_LABELS[raw.classification] ?? raw.classification,
      qualifying,
      recurringType: qualifying && ticketCountsAsRecurring(raw.classification),
      subject: cleanSubject,
      excerpt: cleanExcerpt,
      assetIds: input.scope === "asset" && input.targetAsset ? [input.targetAsset.assetId] : validAssetIds,
    });
  }

  const truncatedTickets = filteredTickets.length > TICKET_SUMMARY_MAX_TICKETS;
  const boundedTickets = filteredTickets.slice(0, TICKET_SUMMARY_MAX_TICKETS);

  // Aggregate per-asset metrics deterministically.
  const ticketsByAsset = new Map<string, TicketSummaryTicketEvidence[]>();
  for (const ticket of boundedTickets) {
    for (const assetId of ticket.assetIds) {
      const list = ticketsByAsset.get(assetId);
      if (list) list.push(ticket);
      else ticketsByAsset.set(assetId, [ticket]);
    }
  }

  function buildAssetEvidence(asset: TicketSummaryAssetInput): TicketSummaryAssetEvidence {
    const list = ticketsByAsset.get(asset.assetId) ?? [];
    const modelInfo = modelIdentity(asset);
    const byClass = countClassifications(list.filter((t) => t.recurringType));
    const repeatedClassifications = byClass.filter((c) => c.count >= 2);
    const days = list.map((t) => t.openedDay).sort();
    return {
      assetId: asset.assetId,
      assetTag: asset.assetTag,
      name: asset.name,
      category: asset.category.trim() || "Uncategorized",
      make: asset.make?.trim() || null,
      model: asset.model?.trim() || null,
      modelKey: modelInfo.key,
      modelLabel: modelInfo.label,
      locationId: asset.locationId,
      locationName: asset.locationName?.trim() || "Unassigned location",
      status: asset.status,
      statusLabel: ASSET_STATUS_LABELS[asset.status] ?? asset.status,
      condition: asset.condition,
      ticketCount: list.length,
      qualifyingTicketCount: list.filter((t) => t.qualifying).length,
      openTicketCount: list.filter((t) => isTicketOpenStatus(t.status)).length,
      repeatedClassifications,
      firstTicketDay: days[0] ?? null,
      lastTicketDay: days[days.length - 1] ?? null,
    };
  }

  const targetAssetEvidence = input.targetAsset ? buildAssetEvidence(input.targetAsset) : null;
  const affectedAssets: TicketSummaryAssetEvidence[] =
    input.scope === "asset" && targetAssetEvidence
      ? [targetAssetEvidence]
      : [...ticketsByAsset.keys()]
          .map((id) => assetById.get(id))
          .filter((a): a is TicketSummaryAssetInput => Boolean(a))
          .map(buildAssetEvidence)
          .sort((a, b) => b.qualifyingTicketCount - a.qualifyingTicketCount || b.ticketCount - a.ticketCount || a.assetTag.localeCompare(b.assetTag))
          .slice(0, TICKET_SUMMARY_MAX_ASSETS);

  const assetEvidenceById = new Map(affectedAssets.map((a) => [a.assetId, a]));

  // Build deterministic rollups by model and by location (for fleet scope, and single-asset context too).
  function buildRollups(groupKind: "model" | "location"): TicketSummaryGroupRollup[] {
    const groups = new Map<
      string,
      {
        label: string;
        category: string | null;
        assetIds: Set<string>;
        ticketMap: Map<string, TicketSummaryTicketEvidence>;
      }
    >();

    for (const ticket of boundedTickets) {
      for (const assetId of ticket.assetIds) {
        const asset = assetEvidenceById.get(assetId);
        if (!asset) continue;
        const key = groupKind === "model" ? asset.modelKey : `loc:${asset.locationId ?? "none"}`;
        const label = groupKind === "model" ? asset.modelLabel : asset.locationName;
        const existing = groups.get(key);
        if (existing) {
          existing.assetIds.add(assetId);
          existing.ticketMap.set(ticket.ticketId, ticket);
        } else {
          groups.set(key, {
            label,
            category: groupKind === "model" ? asset.category : null,
            assetIds: new Set([assetId]),
            ticketMap: new Map([[ticket.ticketId, ticket]]),
          });
        }
      }
    }

    const rollups: TicketSummaryGroupRollup[] = [];
    for (const [key, g] of groups) {
      const groupTickets = [...g.ticketMap.values()].sort((a, b) => b.openedAt - a.openedAt);
      const days = groupTickets.map((t) => t.openedDay).sort();
      const qualifyingCount = groupTickets.filter((t) => t.qualifying).length;
      const openCount = groupTickets.filter((t) => isTicketOpenStatus(t.status)).length;
      const assetIds = [...g.assetIds];
      const repeatedAssetCount = assetIds.filter((id) => (assetEvidenceById.get(id)?.ticketCount ?? 0) >= 2).length;
      const classCounts = countClassifications(groupTickets);
      const hasRepeatedClass = groupTickets.filter((t) => t.recurringType).length >= 2;
      const isRecurring =
        qualifyingCount >= 2 ||
        groupTickets.length >= RELIABILITY_RECURRING_THRESHOLD ||
        repeatedAssetCount > 0 ||
        (assetIds.length >= 2 && hasRepeatedClass);

      rollups.push({
        groupKind,
        key,
        label: g.label,
        category: g.category,
        ticketCount: groupTickets.length,
        qualifyingTicketCount: qualifyingCount,
        openTicketCount: openCount,
        affectedAssetCount: assetIds.length,
        repeatedAssetCount,
        periodStartDay: days[0] ?? null,
        periodEndDay: days[days.length - 1] ?? null,
        classificationCounts: classCounts,
        assetIds,
        ticketIds: groupTickets.map((t) => t.ticketId),
        isRecurring,
      });
    }

    return rollups
      .sort(
        (a, b) =>
          Number(b.isRecurring) - Number(a.isRecurring) ||
          b.qualifyingTicketCount - a.qualifyingTicketCount ||
          b.ticketCount - a.ticketCount ||
          b.affectedAssetCount - a.affectedAssetCount ||
          a.label.localeCompare(b.label),
      )
      .slice(0, 30);
  }

  const byModel = buildRollups("model");
  const byLocation = buildRollups("location");

  const allDays = boundedTickets.map((t) => t.openedDay).sort();
  const periodStartDay =
    allDays[0] ?? (cutoff !== null ? isoDate(cutoff) : null);
  const periodEndDay =
    allDays[allDays.length - 1] ?? (boundedTickets.length > 0 ? generatedAtDay : cutoff !== null ? generatedAtDay : null);

  const qualifyingTickets = boundedTickets.filter((t) => t.qualifying).length;
  const openTickets = boundedTickets.filter((t) => isTicketOpenStatus(t.status)).length;
  const repeatedAssetCount = affectedAssets.filter((a) => a.ticketCount >= 2).length;

  let sparseHistory = false;
  let sparseHistoryReason: string | null = null;
  if (boundedTickets.length === 0) {
    sparseHistory = true;
    sparseHistoryReason =
      input.scope === "asset"
        ? `No linked support tickets were recorded for this asset in ${windowLabel.toLowerCase()}.`
        : `No linked support tickets were recorded for your accessible locations in ${windowLabel.toLowerCase()}.`;
  } else if (boundedTickets.length < TICKET_SUMMARY_SPARSE_THRESHOLD) {
    sparseHistory = true;
    sparseHistoryReason = `Only ${boundedTickets.length} linked ${boundedTickets.length === 1 ? "ticket was" : "tickets were"} recorded in ${windowLabel.toLowerCase()}, so treat any pattern or suggested cause as preliminary.`;
  }

  return {
    scope: input.scope,
    windowDays: input.windowDays,
    windowLabel,
    periodStartDay,
    periodEndDay,
    generatedAtDay,
    providerFilter: input.providerFilter,
    scopeDescription: input.scopeDescription,
    asset: targetAssetEvidence,
    totalTickets: boundedTickets.length,
    qualifyingTickets,
    nonQualifyingTickets: boundedTickets.length - qualifyingTickets,
    openTickets,
    distinctAssets: affectedAssets.filter((a) => a.ticketCount > 0).length,
    repeatedAssetCount,
    truncatedTickets,
    classificationCounts: countClassifications(boundedTickets),
    sparseHistory,
    sparseHistoryReason,
    assets: affectedAssets,
    tickets: boundedTickets,
    byModel,
    byLocation,
  };
}

/* ---------------------------- AI output grounding ---------------------------- */

export type RawTicketSummaryFinding = {
  kind: TicketSummaryFindingKind;
  groupKey?: string | null;
  groupLabel: string;
  severity: TicketSummarySeverity;
  headline: string;
  ticketIds: string[];
  assetIds?: string[];
  observations: string[];
  suggestedCauses: string[];
  recommendedChecks: string[];
};

export type RawTicketSummaryAnalysis = {
  overview: string;
  observedFacts: string[];
  suggestedCauses: string[];
  dataCaveats: string[];
  findings: RawTicketSummaryFinding[];
};

export type TicketSummaryFinding = {
  id: string;
  kind: TicketSummaryFindingKind;
  groupKey: string | null;
  groupLabel: string;
  severity: TicketSummarySeverity;
  headline: string;
  ticketCount: number;
  qualifyingTicketCount: number;
  affectedAssetCount: number;
  periodStartDay: string | null;
  periodEndDay: string | null;
  ticketIds: string[];
  assetIds: string[];
  observations: string[];
  suggestedCauses: string[];
  recommendedChecks: string[];
};

export type TicketSummaryResult = {
  overview: string;
  observedFacts: string[];
  suggestedCauses: string[];
  dataCaveats: string[];
  findings: TicketSummaryFinding[];
};

export type TicketSummaryFindingDecision = {
  status: TicketSummaryReviewStatus;
  note: string | null;
  updatedAt: number;
};

function clipLine(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1).trimEnd()}…` : cleaned;
}

function cleanStringList(values: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of values) {
    const text = clipLine(item, maxChars);
    if (!text) continue;
    const norm = text.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Grounds every AI finding strictly against the deterministic snapshot:
 * - Drops hallucinated/out-of-scope ticketIds and assetIds.
 * - Recomputes ticketCount, qualifyingTicketCount, affectedAssetCount, and
 *   periodStartDay/periodEndDay strictly from real snapshot records.
 * - Separates observations from suggestedCauses and preserves sparse-history caveats.
 */
export function normalizeTicketSummaryResult(
  raw: RawTicketSummaryAnalysis,
  snapshot: TicketSummarySnapshot,
): TicketSummaryResult {
  const ticketById = new Map(snapshot.tickets.map((t) => [t.ticketId, t]));
  const assetById = new Map(snapshot.assets.map((a) => [a.assetId, a]));
  const modelByKey = new Map(snapshot.byModel.map((g) => [g.key, g]));
  const locationByKey = new Map(snapshot.byLocation.map((g) => [g.key, g]));
  const modelByLabel = new Map(snapshot.byModel.map((g) => [g.label.toLowerCase(), g]));
  const locationByLabel = new Map(snapshot.byLocation.map((g) => [g.label.toLowerCase(), g]));

  const findings: TicketSummaryFinding[] = [];
  const usedIds = new Set<string>();

  for (const item of raw.findings ?? []) {
    if (findings.length >= TICKET_SUMMARY_MAX_FINDINGS) break;
    const kind: TicketSummaryFindingKind = (TICKET_SUMMARY_FINDING_KINDS as readonly string[]).includes(item.kind)
      ? item.kind
      : snapshot.scope === "asset"
        ? "asset_history"
        : "model";
    const severity: TicketSummarySeverity = (TICKET_SUMMARY_SEVERITIES as readonly string[]).includes(item.severity)
      ? item.severity
      : "watch";

    const rawGroupKey = clipLine(item.groupKey ?? "", 120) || null;
    const rawGroupLabel = clipLine(item.groupLabel, 140);

    // Match model or location rollup if applicable so ticket membership stays accurate.
    const matchedRollup =
      kind === "model"
        ? (rawGroupKey ? modelByKey.get(rawGroupKey) : undefined) ?? modelByLabel.get(rawGroupLabel.toLowerCase())
        : kind === "location"
          ? (rawGroupKey ? locationByKey.get(rawGroupKey) : undefined) ?? locationByLabel.get(rawGroupLabel.toLowerCase())
          : undefined;
    const allowedTicketSet = matchedRollup ? new Set(matchedRollup.ticketIds) : null;

    const groundedTicketIds: string[] = [];
    const seenTicketIds = new Set<string>();
    for (const id of item.ticketIds ?? []) {
      if (typeof id !== "string" || seenTicketIds.has(id)) continue;
      if (!ticketById.has(id)) continue;
      if (allowedTicketSet && !allowedTicketSet.has(id)) continue;
      seenTicketIds.add(id);
      groundedTicketIds.push(id);
    }

    // Drop any finding that cites zero real tickets when tickets exist!
    if (groundedTicketIds.length === 0) continue;

    const groundedTickets = groundedTicketIds
      .map((id) => ticketById.get(id)!)
      .sort((a, b) => a.openedAt - b.openedAt);

    // Recompute affected assets strictly from the grounded tickets (plus any valid AI-cited assets in those tickets).
    const ticketAssetIds = new Set<string>();
    for (const t of groundedTickets) {
      for (const aId of t.assetIds) {
        if (assetById.has(aId)) {
          if (!matchedRollup || matchedRollup.assetIds.includes(aId)) {
            ticketAssetIds.add(aId);
          }
        }
      }
    }
    const groundedAssetIds = [...ticketAssetIds];

    const groupKey = matchedRollup?.key ?? rawGroupKey;
    const groupLabel =
      matchedRollup?.label ??
      rawGroupLabel ??
      (snapshot.asset ? `${snapshot.asset.assetTag} · ${snapshot.asset.name}` : "Support pattern");

    const baseId = `${kind}:${groupKey ?? groupLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix++}`;
    }
    usedIds.add(id);

    const headline = clipLine(item.headline, 180) || groupLabel;
    const observations = cleanStringList(item.observations, 6, 300);
    const suggestedCauses = cleanStringList(item.suggestedCauses, 5, 300);
    const recommendedChecks = cleanStringList(item.recommendedChecks, 5, 260);
    if (observations.length === 0) {
      observations.push(
        `${groundedTickets.length} linked ${groundedTickets.length === 1 ? "ticket" : "tickets"} recorded between ${groundedTickets[0]!.openedDay} and ${groundedTickets[groundedTickets.length - 1]!.openedDay}.`,
      );
    }

    findings.push({
      id,
      kind,
      groupKey,
      groupLabel,
      severity,
      headline,
      ticketCount: groundedTickets.length,
      qualifyingTicketCount: groundedTickets.filter((t) => t.qualifying).length,
      affectedAssetCount: groundedAssetIds.length,
      periodStartDay: groundedTickets[0]?.openedDay ?? null,
      periodEndDay: groundedTickets[groundedTickets.length - 1]?.openedDay ?? null,
      ticketIds: groundedTicketIds,
      assetIds: groundedAssetIds,
      observations,
      suggestedCauses,
      recommendedChecks,
    });
  }

  const severityRank: Record<TicketSummarySeverity, number> = { high: 0, moderate: 1, watch: 2 };
  findings.sort(
    (a, b) =>
      severityRank[a.severity] - severityRank[b.severity] ||
      b.qualifyingTicketCount - a.qualifyingTicketCount ||
      b.ticketCount - a.ticketCount,
  );

  const observedFacts = cleanStringList(raw.observedFacts, 8, 320);
  const suggestedCauses = cleanStringList(raw.suggestedCauses, 6, 320);
  const dataCaveats = cleanStringList(raw.dataCaveats, 6, 300);

  if (snapshot.sparseHistory && snapshot.sparseHistoryReason) {
    const hasSparseCaveat = dataCaveats.some((line) => /sparse|few|only \d|no linked|preliminary|limited/i.test(line));
    if (!hasSparseCaveat) dataCaveats.unshift(snapshot.sparseHistoryReason);
  }
  if (snapshot.truncatedTickets) {
    dataCaveats.push(`Only the latest ${TICKET_SUMMARY_MAX_TICKETS} linked tickets in this period were analyzed.`);
  }

  const fallbackOverview =
    snapshot.totalTickets === 0
      ? snapshot.sparseHistoryReason ?? "No linked support tickets were found in this time period."
      : `${snapshot.totalTickets} linked ${snapshot.totalTickets === 1 ? "ticket" : "tickets"} (${snapshot.qualifyingTickets} qualifying) reviewed across ${snapshot.distinctAssets} ${snapshot.distinctAssets === 1 ? "asset" : "assets"} in ${snapshot.windowLabel.toLowerCase()}.`;

  return {
    overview: clipLine(raw.overview, 600) || fallbackOverview,
    observedFacts:
      observedFacts.length > 0
        ? observedFacts
        : snapshot.totalTickets > 0
          ? [
              `${snapshot.totalTickets} linked ${snapshot.totalTickets === 1 ? "ticket" : "tickets"} (${snapshot.qualifyingTickets} qualifying, ${snapshot.openTickets} open) recorded between ${snapshot.periodStartDay ?? "—"} and ${snapshot.periodEndDay ?? "—"}.`,
            ]
          : [],
    suggestedCauses,
    dataCaveats,
    findings,
  };
}
