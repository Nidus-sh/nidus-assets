import {
  ASSET_CONDITIONS,
  ASSET_OWNERSHIP,
  ASSET_STATUSES,
  type AssetCondition,
  type AssetOwnership,
  type AssetStatus,
} from "./model";

/**
 * Multi-facet asset filters and Saved Views (personal or company-shared).
 */

export const ASSET_WARRANTY_FILTERS = ["expiring_30", "expired", "active", "missing"] as const;
export type AssetWarrantyFilter = (typeof ASSET_WARRANTY_FILTERS)[number];

export const ASSET_WARRANTY_FILTER_LABELS: Record<AssetWarrantyFilter, string> = {
  expiring_30: "Expiring in 30 days",
  expired: "Expired",
  active: "Under warranty",
  missing: "No warranty date",
};

export const ASSET_ASSIGNMENT_FILTERS = ["assigned", "unassigned"] as const;
export type AssetAssignmentFilter = (typeof ASSET_ASSIGNMENT_FILTERS)[number];

export const ASSET_ASSIGNMENT_FILTER_LABELS: Record<AssetAssignmentFilter, string> = {
  assigned: "Assigned",
  unassigned: "Unassigned",
};

export const SAVED_VIEW_NAME_MAX = 80;
export const SAVED_VIEWS_MAX = 50;
export const BULK_ASSETS_MAX = 100;

export type AssetSavedViewFilters = {
  query?: string;
  status?: AssetStatus;
  ownership?: AssetOwnership;
  condition?: AssetCondition;
  categoryId?: string;
  locationId?: string;
  vendorId?: string;
  warranty?: AssetWarrantyFilter;
  assignment?: AssetAssignmentFilter;
  includeArchived?: boolean;
};

export function cleanSavedViewFilters(raw: AssetSavedViewFilters | null | undefined): AssetSavedViewFilters {
  if (!raw) return {};
  const out: AssetSavedViewFilters = {};
  const q = raw.query?.trim().slice(0, 120);
  if (q) out.query = q;
  if (raw.status && (ASSET_STATUSES as readonly string[]).includes(raw.status)) out.status = raw.status;
  if (raw.ownership && (ASSET_OWNERSHIP as readonly string[]).includes(raw.ownership)) out.ownership = raw.ownership;
  if (raw.condition && (ASSET_CONDITIONS as readonly string[]).includes(raw.condition)) out.condition = raw.condition;
  if (raw.categoryId?.trim()) out.categoryId = raw.categoryId.trim();
  if (raw.locationId?.trim()) out.locationId = raw.locationId.trim();
  if (raw.vendorId?.trim()) out.vendorId = raw.vendorId.trim();
  if (raw.warranty && (ASSET_WARRANTY_FILTERS as readonly string[]).includes(raw.warranty)) out.warranty = raw.warranty;
  if (raw.assignment && (ASSET_ASSIGNMENT_FILTERS as readonly string[]).includes(raw.assignment)) {
    out.assignment = raw.assignment;
  }
  if (raw.includeArchived === true) out.includeArchived = true;
  return out;
}

export function matchesWarrantyFilter(
  warrantyExpiresAt: number | null | undefined,
  filter: AssetWarrantyFilter | undefined,
  now: number,
): boolean {
  if (!filter) return true;
  if (filter === "missing") return warrantyExpiresAt == null;
  if (warrantyExpiresAt == null) return false;
  if (filter === "expired") return warrantyExpiresAt < now;
  if (filter === "expiring_30") {
    const horizon = now + 30 * 86_400_000;
    return warrantyExpiresAt >= now && warrantyExpiresAt <= horizon;
  }
  return warrantyExpiresAt >= now;
}
