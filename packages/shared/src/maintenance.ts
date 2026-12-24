/**
 * Repairs, maintenance and disposal (module `maintenance`). A record is one
 * repair or service on one asset. A disposal retires the asset with how its
 * data was wiped and the certificates that prove it.
 */
export const MAINTENANCE_KINDS = ["repair", "maintenance", "upgrade", "inspection"] as const;
export type MaintenanceKind = (typeof MAINTENANCE_KINDS)[number];
export const MAINTENANCE_KIND_LABELS: Record<MaintenanceKind, string> = {
  repair: "Repair",
  maintenance: "Maintenance",
  upgrade: "Upgrade",
  inspection: "Inspection",
};

export const MAINTENANCE_STATUSES = ["open", "done", "cancelled"] as const;
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];

export const DISPOSAL_METHODS = ["recycled", "resold", "donated", "destroyed", "returned"] as const;
export type DisposalMethod = (typeof DISPOSAL_METHODS)[number];
export const DISPOSAL_METHOD_LABELS: Record<DisposalMethod, string> = {
  recycled: "Recycled (e-waste)",
  resold: "Resold",
  donated: "Donated",
  destroyed: "Destroyed",
  returned: "Returned to lessor or vendor",
};

/** NIST SP 800-88 levels, plus physical destruction and "no data". */
export const WIPE_METHODS = ["nist_clear", "nist_purge", "physical", "none", "not_applicable"] as const;
export type WipeMethod = (typeof WIPE_METHODS)[number];
export const WIPE_METHOD_LABELS: Record<WipeMethod, string> = {
  nist_clear: "Cleared (NIST 800-88 Clear)",
  nist_purge: "Purged (NIST 800-88 Purge)",
  physical: "Physically destroyed",
  none: "Not wiped",
  not_applicable: "No storage",
};

/** A disposal that left data on the device needs a reason in the notes. */
export function wipeNeedsNote(method: WipeMethod) {
  return method === "none";
}

/** A sale with a wipe method needs explicit confirmation that the device was wiped. */
export function wipeRequiresConfirmation(method: WipeMethod) {
  return method === "nist_clear" || method === "nist_purge" || method === "physical";
}

export const BUYER_KINDS = ["person", "outside"] as const;
export type BuyerKind = (typeof BUYER_KINDS)[number];
