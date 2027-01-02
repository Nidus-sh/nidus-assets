/**
 * Deterministic multi-source Fleet Hygiene & Ghost-Asset Detective +
 * AI grounding/normalization helpers.
 *
 * Zero PII (no employee names, emails, or serial numbers) is ever sent to
 * cloud AI providers. Deterministic checks identify concrete anomalies locally;
 * optional BYOK AI clusters fragmented vendor/model names and prioritizes
 * compliance/financial remediation steps.
 */

export const HYGIENE_FINDING_KINDS = [
  "suspected_ghost",
  "assignee_mismatch",
  "stale_pending",
  "stale_repair",
  "unacknowledged_handoff",
  "duplicate_serial",
  "unlinked_vendor",
  "missing_financials",
] as const;
export type HygieneFindingKind = (typeof HYGIENE_FINDING_KINDS)[number];

export const HYGIENE_FINDING_KIND_LABELS: Record<HygieneFindingKind, string> = {
  suspected_ghost: "Suspected ghost asset",
  assignee_mismatch: "MDM vs. custody mismatch",
  stale_pending: "Stale pending asset",
  stale_repair: "Long-running repair",
  unacknowledged_handoff: "Unacknowledged handoff",
  duplicate_serial: "Duplicate serial number",
  unlinked_vendor: "Unlinked vendor name",
  missing_financials: "Missing cost or warranty",
};

export const HYGIENE_SEVERITIES = ["high", "medium", "low"] as const;
export type HygieneSeverity = (typeof HYGIENE_SEVERITIES)[number];

export const HYGIENE_DECISIONS = ["open", "resolved", "dismissed"] as const;
export type HygieneDecision = (typeof HYGIENE_DECISIONS)[number];

export type HygieneFinding = {
  id: string;
  kind: HygieneFindingKind;
  severity: HygieneSeverity;
  title: string;
  detail: string;
  assetIds: string[];
  assetTags: string[];
  rawVendorName?: string;
  suggestedVendorId?: string;
  suggestedVendorName?: string;
  canLaunchSelfAudit: boolean;
};

export type HygieneSnapshot = {
  generatedDay: string;
  scannedAssets: number;
  findings: HygieneFinding[];
  countsByKind: Record<HygieneFindingKind, number>;
  countsBySeverity: Record<HygieneSeverity, number>;
  unlinkedVendorVariants: Array<{ rawName: string; count: number; suggestedVendorName: string | null }>;
  modelVariants: Array<{ make: string; models: string[] }>;
  ghostAssetIds: string[];
  hygieneScore: number;
};

export type HygieneAiPriority = {
  id: string;
  severity: HygieneSeverity;
  title: string;
  rationale: string;
  findingIds: string[];
  recommendedAction: string;
};

export type HygieneVendorNormalization = {
  canonicalName: string;
  variants: string[];
  rationale: string;
};

export type FleetHygieneAiResult = {
  overview: string;
  priorities: HygieneAiPriority[];
  vendorNormalizations: HygieneVendorNormalization[];
  caveats: string[];
};

export type RawFleetHygieneAi = {
  overview?: string;
  priorities?: Array<{
    severity?: string;
    title?: string;
    rationale?: string;
    findingIds?: string[];
    recommendedAction?: string;
  }>;
  vendorNormalizations?: Array<{
    canonicalName?: string;
    variants?: string[];
    rationale?: string;
  }>;
  caveats?: string[];
};

/** Computes a 0..100 deterministic hygiene health score from active findings. */
export function computeHygieneScore(scannedAssets: number, findings: ReadonlyArray<HygieneFinding>): number {
  if (scannedAssets <= 0) return 100;
  let penalty = 0;
  for (const finding of findings) {
    if (finding.severity === "high") penalty += 6;
    else if (finding.severity === "medium") penalty += 3;
    else penalty += 1;
  }
  const normalized = Math.min(100, Math.round((penalty / Math.max(10, scannedAssets * 0.4)) * 100));
  return Math.max(0, 100 - normalized);
}

/** Builds a zero-PII prompt snapshot safe to send to a company's BYO AI provider. */
export function sanitizeHygieneSnapshotForAi(snapshot: HygieneSnapshot) {
  return {
    generatedDay: snapshot.generatedDay,
    scannedAssets: snapshot.scannedAssets,
    hygieneScore: snapshot.hygieneScore,
    countsByKind: snapshot.countsByKind,
    countsBySeverity: snapshot.countsBySeverity,
    findings: snapshot.findings.slice(0, 80).map((f) => ({
      id: f.id,
      kind: f.kind,
      severity: f.severity,
      summary: HYGIENE_FINDING_KIND_LABELS[f.kind],
      assetCount: f.assetIds.length,
      rawVendorName: f.rawVendorName ?? null,
      suggestedVendorName: f.suggestedVendorName ?? null,
    })),
    unlinkedVendorVariants: snapshot.unlinkedVendorVariants.slice(0, 40),
    modelVariants: snapshot.modelVariants.slice(0, 30),
  };
}

/** Strips any hallucinated finding IDs or vendor variants from an AI synthesis pass. */
export function normalizeFleetHygieneResult(
  raw: RawFleetHygieneAi,
  snapshot: HygieneSnapshot,
): FleetHygieneAiResult {
  const validFindingIds = new Set(snapshot.findings.map((f) => f.id));
  const validVariants = new Set(snapshot.unlinkedVendorVariants.map((v) => v.rawName.toLowerCase()));

  const priorities: HygieneAiPriority[] = [];
  for (const [index, item] of (raw.priorities ?? []).slice(0, 10).entries()) {
    const title = item.title?.trim().slice(0, 160);
    const rationale = item.rationale?.trim().slice(0, 500);
    const recommendedAction = item.recommendedAction?.trim().slice(0, 300);
    if (!title || !rationale || !recommendedAction) continue;
    const findingIds = [...new Set((item.findingIds ?? []).filter((id) => validFindingIds.has(id)))];
    if (findingIds.length === 0 && snapshot.findings.length > 0) continue;
    const severity: HygieneSeverity =
      item.severity && (HYGIENE_SEVERITIES as readonly string[]).includes(item.severity)
        ? (item.severity as HygieneSeverity)
        : "medium";
    priorities.push({
      id: `priority-${index + 1}`,
      severity,
      title,
      rationale,
      findingIds,
      recommendedAction,
    });
  }

  const vendorNormalizations: HygieneVendorNormalization[] = [];
  for (const group of (raw.vendorNormalizations ?? []).slice(0, 15)) {
    const canonicalName = group.canonicalName?.trim().slice(0, 120);
    const variants = [...new Set((group.variants ?? []).map((v) => v.trim()).filter((v) => validVariants.has(v.toLowerCase())))];
    if (!canonicalName || variants.length === 0) continue;
    vendorNormalizations.push({
      canonicalName,
      variants,
      rationale: (group.rationale?.trim() || "Similar vendor naming across records.").slice(0, 240),
    });
  }

  const caveats = [...new Set((raw.caveats ?? []).map((c) => c.trim().slice(0, 240)).filter(Boolean))].slice(0, 6);
  const overview =
    raw.overview?.trim().slice(0, 800) ||
    `Scanned ${snapshot.scannedAssets} active assets and flagged ${snapshot.findings.length} hygiene findings.`;

  return { overview, priorities, vendorNormalizations, caveats };
}
