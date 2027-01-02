/**
 * RMA (Return Merchandise Authorization) tracking under the `maintenance`
 * module. Tracks warranty repairs, advance replacements, depot repairs, and
 * hardware refunds/credits from initial vendor request through shipment,
 * replacement serial swap, and closeout.
 */

export const RMA_KINDS = [
  "warranty_repair",
  "advance_replacement",
  "replacement",
  "depot_repair",
  "refund",
  "credit",
] as const;
export type RmaKind = (typeof RMA_KINDS)[number];

export const RMA_KIND_LABELS: Record<RmaKind, string> = {
  warranty_repair: "Warranty repair",
  advance_replacement: "Advance replacement",
  replacement: "Standard replacement",
  depot_repair: "Out-of-warranty repair",
  refund: "Refund",
  credit: "Vendor credit",
};

export const RMA_STATUSES = [
  "requested",
  "approved",
  "shipped",
  "at_vendor",
  "return_shipped",
  "closed",
  "cancelled",
] as const;
export type RmaStatus = (typeof RMA_STATUSES)[number];

export const RMA_OPEN_STATUSES = [
  "requested",
  "approved",
  "shipped",
  "at_vendor",
  "return_shipped",
] as const satisfies readonly RmaStatus[];
export type RmaOpenStatus = (typeof RMA_OPEN_STATUSES)[number];

export const RMA_STATUS_LABELS: Record<RmaStatus, string> = {
  requested: "Requested",
  approved: "Approved",
  shipped: "Shipped to vendor",
  at_vendor: "At vendor",
  return_shipped: "Return shipped",
  closed: "Closed",
  cancelled: "Cancelled",
};

export const RMA_STAGE_ORDER: readonly RmaStatus[] = [
  "requested",
  "approved",
  "shipped",
  "at_vendor",
  "return_shipped",
  "closed",
];

export function isRmaOpen(status: RmaStatus): boolean {
  return status !== "closed" && status !== "cancelled";
}

/** True when an open RMA has an expected return date strictly before `today` (YYYY-MM-DD). */
export function isRmaOverdue(
  rma: { status: RmaStatus; expectedReturnDay?: string | null },
  today: string,
): boolean {
  if (!isRmaOpen(rma.status) || !rma.expectedReturnDay) return false;
  return rma.expectedReturnDay < today;
}

/** Suggested next workflow stage for quick progression in the UI. */
export function nextRmaStage(status: RmaStatus): RmaStatus | null {
  switch (status) {
    case "requested":
      return "approved";
    case "approved":
      return "shipped";
    case "shipped":
      return "at_vendor";
    case "at_vendor":
      return "return_shipped";
    case "return_shipped":
      return "closed";
    default:
      return null;
  }
}

export function rmaStageActionLabel(next: RmaStatus): string {
  switch (next) {
    case "approved":
      return "Mark approved";
    case "shipped":
      return "Mark shipped";
    case "at_vendor":
      return "Mark received by vendor";
    case "return_shipped":
      return "Mark return shipped";
    case "closed":
      return "Close RMA";
    default:
      return RMA_STATUS_LABELS[next];
  }
}
