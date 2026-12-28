import { LICENSE_BILLING_LABELS, type LicenseBilling, type LicenseKind, type RenewalState } from "./licenses";

/**
 * AI-assisted SaaS overlap and potential savings review (#215).
 *
 * Builds on Entra SaaS discovery (#150) and Software licenses. All savings
 * figures are calculated deterministically from recorded license prices,
 * strictly separating currencies and billing periods. Missing or stale
 * sign-in activity is never treated as inactivity, and Nidus never cancels
 * a subscription or releases a seat automatically.
 */

export const SAAS_SAVINGS_SUGGESTION_KINDS = [
  "overlap",
  "unused_seats",
  "unassigned_seats",
  "unlinked_app",
] as const;
export type SaasSavingsSuggestionKind = (typeof SAAS_SAVINGS_SUGGESTION_KINDS)[number];

export const SAAS_SAVINGS_SUGGESTION_KIND_LABELS: Record<SaasSavingsSuggestionKind, string> = {
  overlap: "Overlapping subscriptions",
  unused_seats: "Potentially unused seats",
  unassigned_seats: "Unassigned paid seats",
  unlinked_app: "Unlinked active app",
};

export const SAAS_ACTIVITY_STATUSES = ["fresh", "stale", "missing"] as const;
export type SaasSavingsActivityStatus = (typeof SAAS_ACTIVITY_STATUSES)[number];

export const SAAS_ACTIVITY_STATUS_LABELS: Record<SaasSavingsActivityStatus, string> = {
  fresh: "Fresh sign-in activity",
  stale: "Stale sign-in activity",
  missing: "Activity missing",
};

export const SAAS_SAVINGS_REVIEW_STATUSES = ["open", "planned", "dismissed"] as const;
export type SaasSavingsReviewStatus = (typeof SAAS_SAVINGS_REVIEW_STATUSES)[number];

export const SAAS_SAVINGS_REVIEW_STATUS_LABELS: Record<SaasSavingsReviewStatus, string> = {
  open: "Open",
  planned: "Planned",
  dismissed: "Dismissed",
};

export const SAAS_SAVINGS_MANUAL_NOTE_MAX = 500;
export const SAAS_SAVINGS_TITLE_MAX = 140;
export const SAAS_SAVINGS_TEXT_MAX = 500;
export const SAAS_SAVINGS_OVERVIEW_MAX = 600;
export const SAAS_SAVINGS_EVIDENCE_ITEM_MAX = 240;
export const SAAS_SAVINGS_MAX_SUGGESTIONS = 30;
export const SAAS_SAVINGS_MAX_LICENSES = 200;
export const SAAS_SAVINGS_MAX_APPS = 200;
/** Matches saas.ts MAX_AGE: Entra snapshots older than 48 hours are stale. */
export const SAAS_SAVINGS_STALE_MS = 48 * 3_600_000;

const BILLING_ORDER: Record<LicenseBilling, number> = {
  monthly: 0,
  yearly: 1,
  one_time: 2,
};

export type SaasSavingsBucket = {
  currency: string;
  billing: LicenseBilling;
  amountMinor: number;
  basis?: string;
};

export type SaasSavingsLicenseContribution = {
  licenseId: string;
  currency: string;
  billing: LicenseBilling;
  amountMinor: number;
  basis: string;
};

export type SaasSavingsLinkedApp = {
  appId: string;
  name: string;
  users: number;
  lastUsed: number | null;
};

export type SaasSavingsSeatBreakdown = {
  active: number;
  unused: number;
  recent: number;
  unknown: number;
};

export type SaasSavingsLicenseSnapshot = {
  id: string;
  name: string;
  vendor: string | null;
  kind: LicenseKind;
  seats: number | null;
  seatsUsed: number;
  seatsFree: number | null;
  costMinor: number | null;
  currency: string | null;
  billing: LicenseBilling | null;
  renewalDay: string | null;
  daysToRenewal: number | null;
  renewalState: RenewalState;
  autoRenews: boolean;
  linkedApps: SaasSavingsLinkedApp[];
  activityStatus: SaasSavingsActivityStatus;
  activityReason: string;
  /** Populated only when `activityStatus === "fresh"`. */
  seatBreakdown: SaasSavingsSeatBreakdown | null;
};

export type SaasSavingsAppSnapshot = {
  appId: string;
  name: string;
  publisher: string | null;
  users: number;
  grants: number;
  tenantConsent: boolean;
  lastUsed: number | null;
  unapproved: boolean;
  licenseId: string | null;
  licenseName: string | null;
};

export type SaasSavingsSharedPair = {
  leftLicenseId: string;
  rightLicenseId: string;
  sharedHolders: number;
};

export type SaasSavingsSnapshot = {
  capturedAt: number;
  today: string;
  activityStatus: SaasSavingsActivityStatus;
  activityReason: string;
  entraAsOf: number | null;
  licensesTruncated: boolean;
  appsTruncated: boolean;
  licenses: SaasSavingsLicenseSnapshot[];
  apps: SaasSavingsAppSnapshot[];
  /** Anonymized count of distinct people holding seats on both licenses. */
  sharedSeatPairs: SaasSavingsSharedPair[];
  /** Total recorded license spend, strictly separated by currency and billing period. */
  recordedSpend: SaasSavingsBucket[];
};

export type RawSaasSavingsSuggestion = {
  kind: SaasSavingsSuggestionKind;
  title: string;
  summary: string;
  rationale: string;
  licenseIds: string[];
  retireLicenseIds: string[];
  appIds: string[];
  evidence: string[];
  recommendedAction: string;
};

export type RawSaasSavingsAnalysis = {
  overview: string;
  caveats: string[];
  suggestions: RawSaasSavingsSuggestion[];
};

export type SaasSavingsSuggestion = {
  id: string;
  kind: SaasSavingsSuggestionKind;
  title: string;
  summary: string;
  rationale: string;
  licenseIds: string[];
  retireLicenseIds: string[];
  appIds: string[];
  activityStatus: SaasSavingsActivityStatus;
  activityNote: string;
  evidence: string[];
  renewalNotes: string[];
  sharedHolderNotes: string[];
  recommendedAction: string;
  /** Deterministically computed possible savings, separated by currency and billing period. */
  savings: SaasSavingsBucket[];
  /** Per-license contributions used to prevent double-counting in summary totals. */
  licenseContributions: SaasSavingsLicenseContribution[];
  savingsNote: string | null;
};

export type SaasSavingsResult = {
  overview: string;
  caveats: string[];
  suggestions: SaasSavingsSuggestion[];
  totalPossibleSavings: SaasSavingsBucket[];
  cappedDoubleCount: boolean;
};

export type SaasSavingsManualReview = {
  status: SaasSavingsReviewStatus;
  note: string | null;
  updatedAt: number;
  updatedByName?: string | null;
};

export type DeterministicSaasSummary = {
  licenseCount: number;
  pricedLicenseCount: number;
  renewingSoonCount: number;
  overdueRenewalCount: number;
  unassignedLicenseCount: number;
  unassignedSeatCount: number;
  unassignedSavings: SaasSavingsBucket[];
  freshUnusedLicenseCount: number;
  freshUnusedSeatCount: number;
  freshUnusedSavings: SaasSavingsBucket[];
  unlinkedActiveAppCount: number;
  recordedSpend: SaasSavingsBucket[];
};

function cleanStr(value: string | null | undefined, max: number): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function uniqueStrings(values: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values ?? []) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function isRecurringBilling(billing: LicenseBilling | null | undefined): billing is "monthly" | "yearly" {
  return billing === "monthly" || billing === "yearly";
}

function sortBuckets(buckets: SaasSavingsBucket[]): SaasSavingsBucket[] {
  return buckets.sort(
    (a, b) => a.currency.localeCompare(b.currency) || BILLING_ORDER[a.billing] - BILLING_ORDER[b.billing],
  );
}

/**
 * Merges savings entries strictly within identical `(currency, billing)` pairs.
 * Never converts currencies and never blends monthly, yearly, or one-time periods.
 */
export function aggregateSavingsBuckets(
  entries: readonly { currency: string; billing: LicenseBilling; amountMinor: number; basis?: string }[],
): SaasSavingsBucket[] {
  const map = new Map<string, { currency: string; billing: LicenseBilling; amountMinor: number; bases: string[] }>();
  for (const entry of entries) {
    const currency = entry.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) continue;
    if (!Number.isFinite(entry.amountMinor) || entry.amountMinor <= 0) continue;
    const rounded = Math.round(entry.amountMinor);
    if (rounded <= 0) continue;
    const key = `${currency}:${entry.billing}`;
    const existing = map.get(key);
    if (existing) {
      existing.amountMinor += rounded;
      if (entry.basis && !existing.bases.includes(entry.basis)) existing.bases.push(entry.basis);
    } else {
      map.set(key, {
        currency,
        billing: entry.billing,
        amountMinor: rounded,
        bases: entry.basis ? [entry.basis] : [],
      });
    }
  }
  const out: SaasSavingsBucket[] = [];
  for (const item of map.values()) {
    out.push({
      currency: item.currency,
      billing: item.billing,
      amountMinor: item.amountMinor,
      ...(item.bases.length > 0 ? { basis: item.bases.join("; ") } : {}),
    });
  }
  return sortBuckets(out);
}

/** Sums recorded license costs strictly separated by currency and billing period. */
export function computeRecordedSpend(
  licenses: readonly Pick<SaasSavingsLicenseSnapshot, "costMinor" | "currency" | "billing">[],
): SaasSavingsBucket[] {
  const entries: Array<{ currency: string; billing: LicenseBilling; amountMinor: number }> = [];
  for (const license of licenses) {
    if (license.costMinor == null || license.costMinor <= 0 || !license.currency || !license.billing) continue;
    entries.push({
      currency: license.currency,
      billing: license.billing,
      amountMinor: license.costMinor,
    });
  }
  return aggregateSavingsBuckets(entries);
}

/**
 * Summarizes possible savings across suggestions, separating currencies and
 * billing periods and capping each license's contribution at its recorded cost
 * so overlapping suggestions on the same license never double-count.
 */
export function summarizePossibleSavings(
  suggestions: readonly Pick<SaasSavingsSuggestion, "id" | "licenseContributions">[],
  licenses: readonly Pick<SaasSavingsLicenseSnapshot, "id" | "costMinor" | "currency" | "billing">[],
  reviews?: Record<string, Pick<SaasSavingsManualReview, "status">>,
  options?: { excludeDismissed?: boolean },
): { buckets: SaasSavingsBucket[]; cappedDoubleCount: boolean } {
  const licenseById = new Map(licenses.map((license) => [license.id, license]));
  const perLicense = new Map<string, { currency: string; billing: LicenseBilling; amountMinor: number }>();
  let cappedDoubleCount = false;

  for (const suggestion of suggestions) {
    if (options?.excludeDismissed && reviews?.[suggestion.id]?.status === "dismissed") continue;
    for (const contribution of suggestion.licenseContributions) {
      if (contribution.amountMinor <= 0) continue;
      const key = `${contribution.licenseId}:${contribution.currency}:${contribution.billing}`;
      const existing = perLicense.get(key);
      if (existing) {
        existing.amountMinor += contribution.amountMinor;
      } else {
        perLicense.set(key, {
          currency: contribution.currency,
          billing: contribution.billing,
          amountMinor: contribution.amountMinor,
        });
      }
    }
  }

  const entries: Array<{ currency: string; billing: LicenseBilling; amountMinor: number }> = [];
  for (const [key, item] of perLicense.entries()) {
    const licenseId = key.split(":")[0]!;
    const license = licenseById.get(licenseId);
    const maxCap = license?.costMinor != null && license.costMinor > 0 ? license.costMinor : item.amountMinor;
    if (item.amountMinor > maxCap) {
      cappedDoubleCount = true;
    }
    entries.push({
      currency: item.currency,
      billing: item.billing,
      amountMinor: Math.min(item.amountMinor, maxCap),
    });
  }

  return {
    buckets: aggregateSavingsBuckets(entries),
    cappedDoubleCount,
  };
}

function billingUnitSuffix(billing: LicenseBilling): string {
  if (billing === "monthly") return "/ month";
  if (billing === "yearly") return "/ year";
  return "(one-time)";
}

export function formatSavingsBucket(
  bucket: Pick<SaasSavingsBucket, "currency" | "billing" | "amountMinor">,
  formatMinorFn: (minor: number, currency: string) => string,
): string {
  return `${formatMinorFn(bucket.amountMinor, bucket.currency)} ${billingUnitSuffix(bucket.billing)}`;
}

function buildRenewalNotes(licenses: readonly SaasSavingsLicenseSnapshot[]): string[] {
  const notes: string[] = [];
  for (const license of licenses) {
    if (!license.renewalDay) continue;
    const autoText = license.autoRenews ? "auto-renews" : "ends";
    if (license.daysToRenewal !== null && license.daysToRenewal < 0) {
      notes.push(`${license.name}: ${license.autoRenews ? "renewed" : "ended"} on ${license.renewalDay}`);
    } else if (license.daysToRenewal === 0) {
      notes.push(`${license.name}: ${autoText} today (${license.renewalDay})`);
    } else if (license.daysToRenewal !== null && license.daysToRenewal <= 60) {
      notes.push(
        `${license.name}: ${autoText} ${license.renewalDay} (in ${license.daysToRenewal} day${license.daysToRenewal === 1 ? "" : "s"})`,
      );
    } else {
      notes.push(`${license.name}: ${autoText} ${license.renewalDay}`);
    }
  }
  return notes;
}

function buildSharedHolderNotes(
  licenseIds: readonly string[],
  licenseById: Map<string, SaasSavingsLicenseSnapshot>,
  pairs: readonly SaasSavingsSharedPair[],
): string[] {
  if (licenseIds.length < 2) return [];
  const idSet = new Set(licenseIds);
  const notes: string[] = [];
  for (const pair of pairs) {
    if (pair.sharedHolders <= 0) continue;
    if (!idSet.has(pair.leftLicenseId) || !idSet.has(pair.rightLicenseId)) continue;
    const left = licenseById.get(pair.leftLicenseId);
    const right = licenseById.get(pair.rightLicenseId);
    if (!left || !right) continue;
    notes.push(
      `${pair.sharedHolders} ${pair.sharedHolders === 1 ? "person holds" : "people hold"} seats in both ${left.name} and ${right.name}`,
    );
  }
  return notes;
}

function resolveSuggestionActivity(
  licenses: readonly SaasSavingsLicenseSnapshot[],
  snapshot: SaasSavingsSnapshot,
): { status: SaasSavingsActivityStatus; note: string } {
  if (licenses.length === 0) {
    return {
      status: snapshot.activityStatus,
      note: snapshot.activityReason,
    };
  }
  if (licenses.some((license) => license.activityStatus === "stale")) {
    return {
      status: "stale",
      note: "Entra sign-in activity is stale (older than 48 hours or last sync failed). Sync again before treating any seat as inactive.",
    };
  }
  if (licenses.some((license) => license.activityStatus === "missing")) {
    const missingNames = licenses
      .filter((license) => license.activityStatus === "missing")
      .map((license) => license.name);
    return {
      status: "missing",
      note: `Sign-in activity is missing for ${missingNames.join(", ")}. Missing activity does not mean seats are inactive.`,
    };
  }
  return {
    status: "fresh",
    note: "Backed by fresh Entra sign-in evidence from the last 30 days. Check with seat holders before making changes.",
  };
}

/**
 * Validates and normalizes an AI provider's raw SaaS savings output against the
 * company snapshot:
 * - Drops hallucinated IDs and ungrounded suggestions without record links.
 * - Drops `unused_seats` suggestions unless fresh Entra sign-in evidence exists.
 * - Computes all possible savings deterministically from recorded license prices,
 *   separating currencies and billing periods.
 * - Prevents double-counting in summary totals.
 */
export function normalizeSaasSavingsResult(
  raw: RawSaasSavingsAnalysis,
  snapshot: SaasSavingsSnapshot,
): SaasSavingsResult {
  const licenseById = new Map(snapshot.licenses.map((license) => [license.id, license]));
  const appById = new Map(snapshot.apps.map((app) => [app.appId, app]));

  const suggestions: SaasSavingsSuggestion[] = [];
  const seenIds = new Set<string>();

  for (const item of raw.suggestions ?? []) {
    if (suggestions.length >= SAAS_SAVINGS_MAX_SUGGESTIONS) break;
    if (!(SAAS_SAVINGS_SUGGESTION_KINDS as readonly string[]).includes(item.kind)) continue;

    let licenseIds = uniqueStrings(item.licenseIds).filter((id) => licenseById.has(id));
    let appIds = uniqueStrings(item.appIds).filter((id) => appById.has(id));
    let retireLicenseIds: string[] = [];
    const contributions: SaasSavingsLicenseContribution[] = [];
    const savingsNotes: string[] = [];

    if (item.kind === "overlap") {
      // Attach any linked apps already mentioned, and verify >= 2 distinct underlying records.
      const linkedAppIdsOfLicenses = new Set(
        licenseIds.flatMap((id) => licenseById.get(id)?.linkedApps.map((app) => app.appId) ?? []),
      );
      const distinctUnlinkedAppIds = appIds.filter((appId) => !linkedAppIdsOfLicenses.has(appId));
      if (licenseIds.length + distinctUnlinkedAppIds.length < 2) continue;

      const licenseSet = new Set(licenseIds);
      retireLicenseIds = uniqueStrings(item.retireLicenseIds).filter((id) => licenseSet.has(id));
      // Never suggest retiring every overlapping license at once when comparing 2+ licenses.
      if (licenseIds.length >= 2 && retireLicenseIds.length >= licenseIds.length) {
        retireLicenseIds = [];
        savingsNotes.push("Choose which overlapping subscription to keep before estimating consolidation savings.");
      }

      for (const retireId of retireLicenseIds) {
        const license = licenseById.get(retireId)!;
        if (license.costMinor != null && license.costMinor > 0 && license.currency && isRecurringBilling(license.billing)) {
          contributions.push({
            licenseId: license.id,
            currency: license.currency,
            billing: license.billing,
            amountMinor: license.costMinor,
            basis: `Recorded ${LICENSE_BILLING_LABELS[license.billing].toLowerCase()} cost of ${license.name} if consolidated`,
          });
        } else if (license.billing === "one_time") {
          savingsNotes.push(`${license.name} is recorded as a one-time purchase, so no recurring savings are calculated.`);
        } else {
          savingsNotes.push(`${license.name} has no recurring price recorded in Nidus.`);
        }
      }
      if (retireLicenseIds.length === 0 && savingsNotes.length === 0) {
        savingsNotes.push("Review which overlapping tool fits best to estimate consolidation savings.");
      }
    } else if (item.kind === "unused_seats") {
      // Strictly require fresh Entra activity and at least one potentially unused seat.
      licenseIds = licenseIds.filter((id) => {
        const license = licenseById.get(id)!;
        return license.activityStatus === "fresh" && (license.seatBreakdown?.unused ?? 0) > 0;
      });
      if (licenseIds.length === 0) continue;

      // Ensure linked Entra apps are referenced as underlying records.
      const linkedApps = licenseIds.flatMap((id) => licenseById.get(id)!.linkedApps.map((app) => app.appId));
      appIds = uniqueStrings([...appIds, ...linkedApps]).filter((id) => appById.has(id));

      for (const id of licenseIds) {
        const license = licenseById.get(id)!;
        const unused = license.seatBreakdown!.unused;
        if (
          license.seats != null &&
          license.seats > 0 &&
          license.costMinor != null &&
          license.costMinor > 0 &&
          license.currency &&
          isRecurringBilling(license.billing)
        ) {
          const reclaimable = Math.min(unused, license.seats);
          const proRata = Math.round((license.costMinor * reclaimable) / license.seats);
          if (proRata > 0) {
            contributions.push({
              licenseId: license.id,
              currency: license.currency,
              billing: license.billing,
              amountMinor: proRata,
              basis: `Pro-rata estimate for ${reclaimable} potentially unused of ${license.seats} seats on ${license.name}`,
            });
          }
        } else if (license.seats == null) {
          savingsNotes.push(`${license.name} has unlimited seats, so per-seat savings cannot be calculated.`);
        } else if (license.billing === "one_time") {
          savingsNotes.push(`${license.name} is a one-time license with no recurring per-seat savings.`);
        } else {
          savingsNotes.push(`${license.name} has no recurring cost and seat price recorded.`);
        }
      }
    } else if (item.kind === "unassigned_seats") {
      licenseIds = licenseIds.filter((id) => {
        const license = licenseById.get(id)!;
        return license.seats != null && license.seats > 0 && (license.seatsFree ?? 0) > 0;
      });
      if (licenseIds.length === 0) continue;

      for (const id of licenseIds) {
        const license = licenseById.get(id)!;
        const free = license.seatsFree!;
        if (
          license.costMinor != null &&
          license.costMinor > 0 &&
          license.currency &&
          isRecurringBilling(license.billing)
        ) {
          const proRata = Math.round((license.costMinor * free) / license.seats!);
          if (proRata > 0) {
            contributions.push({
              licenseId: license.id,
              currency: license.currency,
              billing: license.billing,
              amountMinor: proRata,
              basis: `Pro-rata estimate for ${free} unassigned of ${license.seats} seats on ${license.name}`,
            });
          }
        } else if (license.billing === "one_time") {
          savingsNotes.push(`${license.name} is a one-time purchase with no recurring seat reduction savings.`);
        } else {
          savingsNotes.push(`${license.name} has no recurring price recorded.`);
        }
      }
    } else if (item.kind === "unlinked_app") {
      appIds = appIds.filter((appId) => appById.get(appId)?.licenseId === null);
      if (appIds.length === 0) continue;
      licenseIds = [];
      savingsNotes.push("No price is recorded for unlinked apps. Link each app to a software license to track cost.");
    }

    if (licenseIds.length === 0 && appIds.length === 0) continue;

    const sortedLicenses = [...licenseIds].sort();
    const sortedApps = [...appIds].sort();
    const stableId = `${item.kind}:${sortedLicenses.join(",")}:${sortedApps.join(",")}`;
    if (seenIds.has(stableId)) continue;
    seenIds.add(stableId);

    const referencedLicenses = licenseIds.map((id) => licenseById.get(id)!);
    const activity = resolveSuggestionActivity(referencedLicenses, snapshot);
    const title = cleanStr(item.title, SAAS_SAVINGS_TITLE_MAX) || SAAS_SAVINGS_SUGGESTION_KIND_LABELS[item.kind];
    const summary = cleanStr(item.summary, SAAS_SAVINGS_TEXT_MAX) || title;
    const rationale = cleanStr(item.rationale, SAAS_SAVINGS_TEXT_MAX) || summary;
    const evidence = (item.evidence ?? [])
      .map((line) => cleanStr(line, SAAS_SAVINGS_EVIDENCE_ITEM_MAX))
      .filter(Boolean)
      .slice(0, 6);
    const recommendedAction =
      cleanStr(item.recommendedAction, SAAS_SAVINGS_EVIDENCE_ITEM_MAX) ||
      "Review the linked records and confirm with owners before making any subscription or seat change.";

    suggestions.push({
      id: stableId,
      kind: item.kind,
      title,
      summary,
      rationale,
      licenseIds,
      retireLicenseIds,
      appIds,
      activityStatus: activity.status,
      activityNote: activity.note,
      evidence,
      renewalNotes: buildRenewalNotes(referencedLicenses),
      sharedHolderNotes: buildSharedHolderNotes(licenseIds, licenseById, snapshot.sharedSeatPairs),
      recommendedAction,
      savings: aggregateSavingsBuckets(contributions),
      licenseContributions: contributions,
      savingsNote: savingsNotes.length > 0 ? savingsNotes.join(" ") : null,
    });
  }

  const caveats: string[] = [];
  if (snapshot.activityStatus === "missing") {
    caveats.push(snapshot.activityReason);
  } else if (snapshot.activityStatus === "stale") {
    caveats.push(snapshot.activityReason);
  }
  if (snapshot.licensesTruncated) {
    caveats.push(`Only the first ${SAAS_SAVINGS_MAX_LICENSES} active licenses were included in this analysis.`);
  }
  if (snapshot.appsTruncated) {
    caveats.push(`Only the top ${SAAS_SAVINGS_MAX_APPS} Entra SaaS apps were included in this analysis.`);
  }
  for (const rawCaveat of raw.caveats ?? []) {
    const cleaned = cleanStr(rawCaveat, SAAS_SAVINGS_EVIDENCE_ITEM_MAX);
    if (cleaned && !caveats.includes(cleaned)) caveats.push(cleaned);
  }

  const summary = summarizePossibleSavings(suggestions, snapshot.licenses);
  const overview =
    cleanStr(raw.overview, SAAS_SAVINGS_OVERVIEW_MAX) ||
    (suggestions.length > 0
      ? `Found ${suggestions.length} SaaS review suggestion${suggestions.length === 1 ? "" : "s"} based on recorded licenses and available Entra activity.`
      : "No overlapping subscriptions or clear savings opportunities were identified from the current records.");

  return {
    overview,
    caveats: caveats.slice(0, 8),
    suggestions,
    totalPossibleSavings: summary.buckets,
    cappedDoubleCount: summary.cappedDoubleCount,
  };
}

/**
 * Deterministic baseline facts from the company snapshot, displayed even when
 * an AI provider call fails or before an AI run is started.
 */
export function buildDeterministicSaasSummary(snapshot: SaasSavingsSnapshot): DeterministicSaasSummary {
  let pricedLicenseCount = 0;
  let renewingSoonCount = 0;
  let overdueRenewalCount = 0;
  let unassignedLicenseCount = 0;
  let unassignedSeatCount = 0;
  let freshUnusedLicenseCount = 0;
  let freshUnusedSeatCount = 0;

  const unassignedEntries: Array<{ currency: string; billing: LicenseBilling; amountMinor: number }> = [];
  const unusedEntries: Array<{ currency: string; billing: LicenseBilling; amountMinor: number }> = [];

  for (const license of snapshot.licenses) {
    if (license.costMinor != null && license.costMinor > 0 && license.currency) pricedLicenseCount++;
    if (license.renewalState === "soon") renewingSoonCount++;
    if (license.renewalState === "overdue") overdueRenewalCount++;

    if (license.seats != null && license.seats > 0 && license.seatsFree != null && license.seatsFree > 0) {
      unassignedLicenseCount++;
      unassignedSeatCount += license.seatsFree;
      if (license.costMinor != null && license.costMinor > 0 && license.currency && isRecurringBilling(license.billing)) {
        const proRata = Math.round((license.costMinor * license.seatsFree) / license.seats);
        if (proRata > 0) {
          unassignedEntries.push({ currency: license.currency, billing: license.billing, amountMinor: proRata });
        }
      }
    }

    if (license.activityStatus === "fresh" && license.seatBreakdown && license.seatBreakdown.unused > 0) {
      freshUnusedLicenseCount++;
      freshUnusedSeatCount += license.seatBreakdown.unused;
      if (
        license.seats != null &&
        license.seats > 0 &&
        license.costMinor != null &&
        license.costMinor > 0 &&
        license.currency &&
        isRecurringBilling(license.billing)
      ) {
        const reclaimable = Math.min(license.seatBreakdown.unused, license.seats);
        const proRata = Math.round((license.costMinor * reclaimable) / license.seats);
        if (proRata > 0) {
          unusedEntries.push({ currency: license.currency, billing: license.billing, amountMinor: proRata });
        }
      }
    }
  }

  const unlinkedActiveAppCount = snapshot.apps.filter((app) => app.licenseId === null && app.users > 0).length;

  return {
    licenseCount: snapshot.licenses.length,
    pricedLicenseCount,
    renewingSoonCount,
    overdueRenewalCount,
    unassignedLicenseCount,
    unassignedSeatCount,
    unassignedSavings: aggregateSavingsBuckets(unassignedEntries),
    freshUnusedLicenseCount,
    freshUnusedSeatCount,
    freshUnusedSavings: aggregateSavingsBuckets(unusedEntries),
    unlinkedActiveAppCount,
    recordedSpend: snapshot.recordedSpend,
  };
}
