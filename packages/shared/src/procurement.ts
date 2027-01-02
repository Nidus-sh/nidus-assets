/**
 * Curated hardware procurement catalog and purchase-order approval thresholds.
 */

export const CATALOG_ITEM_NAME_MAX = 120;
export const CATALOG_ITEM_DESC_MAX = 600;
export const CATALOG_ITEM_SPECS_MAX = 400;
export const CATALOG_ITEMS_MAX = 200;

/**
 * True when a company has configured a PO approval threshold (>= 0) and the PO's
 * total meets or exceeds it. A null/undefined threshold disables PO approvals.
 */
export function needsPoApproval(
  totalMinor: number,
  thresholdMinor: number | null | undefined,
): boolean {
  if (thresholdMinor === null || thresholdMinor === undefined) return false;
  if (!Number.isFinite(thresholdMinor) || thresholdMinor < 0) return false;
  return totalMinor >= thresholdMinor;
}
