/**
 * Employee self-audit & asset attestation campaigns.
 *
 * IT launches a campaign (all assigned assets, a location/category slice, or
 * a specific set of suspected ghost assets). Holders confirm each item via
 * My equipment or a private emailed link; mismatches open discrepancies and
 * confirmed items stamp `assets.lastAuditedAt`.
 */

export const AUDIT_CAMPAIGN_STATUSES = ["open", "closed", "cancelled"] as const;
export type AuditCampaignStatus = (typeof AUDIT_CAMPAIGN_STATUSES)[number];

export const AUDIT_CAMPAIGN_STATUS_LABELS: Record<AuditCampaignStatus, string> = {
  open: "Open",
  closed: "Closed",
  cancelled: "Cancelled",
};

export const AUDIT_RESPONSE_STATUSES = [
  "pending",
  "confirmed",
  "returned",
  "missing",
  "different_holder",
  "damaged",
] as const;
export type AuditResponseStatus = (typeof AUDIT_RESPONSE_STATUSES)[number];

export const AUDIT_RESPONSE_LABELS: Record<AuditResponseStatus, string> = {
  pending: "Waiting for response",
  confirmed: "Confirmed in possession",
  returned: "Already returned",
  missing: "Missing or lost",
  different_holder: "With someone else",
  damaged: "Damaged / needs attention",
};

export const AUDIT_SUBMIT_CHOICES = [
  "confirmed",
  "returned",
  "missing",
  "different_holder",
  "damaged",
] as const;
export type AuditSubmitChoice = (typeof AUDIT_SUBMIT_CHOICES)[number];

export const AUDIT_CAMPAIGN_NAME_MAX = 120;
export const AUDIT_CAMPAIGN_NOTE_MAX = 500;
export const AUDIT_RESPONSE_NOTE_MAX = 400;
export const AUDIT_CAMPAIGN_MAX_ASSETS = 500;
/** Public attestation links stay valid for 30 days. */
export const AUDIT_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function isAuditIssueResponse(status: AuditResponseStatus): boolean {
  return status === "returned" || status === "missing" || status === "different_holder" || status === "damaged";
}

export function isAuditCampaignOverdue(
  campaign: { status: AuditCampaignStatus; dueDay: string },
  today: string,
): boolean {
  return campaign.status === "open" && campaign.dueDay < today;
}

export type AuditCampaignProgress = {
  total: number;
  responded: number;
  confirmed: number;
  pending: number;
  issues: number;
  resolvedIssues: number;
  completionPct: number;
};

export function summarizeAuditProgress(
  items: ReadonlyArray<{ status: AuditResponseStatus; resolvedAt?: number | null }>,
): AuditCampaignProgress {
  let confirmed = 0;
  let pending = 0;
  let issues = 0;
  let resolvedIssues = 0;
  for (const item of items) {
    if (item.status === "pending") {
      pending += 1;
    } else if (item.status === "confirmed") {
      confirmed += 1;
    } else {
      issues += 1;
      if (item.resolvedAt) resolvedIssues += 1;
    }
  }
  const total = items.length;
  const responded = total - pending;
  const completionPct = total > 0 ? Math.round((responded / total) * 100) : 100;
  return { total, responded, confirmed, pending, issues, resolvedIssues, completionPct };
}
