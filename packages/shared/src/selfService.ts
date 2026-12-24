/**
 * Staff self-service portal (#144): hardware requests and device problem reports.
 */

export const EQUIPMENT_REQUEST_KINDS = ["new_hardware", "replacement", "accessory"] as const;
export type EquipmentRequestKind = (typeof EQUIPMENT_REQUEST_KINDS)[number];

export const EQUIPMENT_REQUEST_KIND_LABELS: Record<EquipmentRequestKind, string> = {
  new_hardware: "New hardware",
  replacement: "Replacement",
  accessory: "Accessory",
};

export const EQUIPMENT_REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "fulfilled",
  "cancelled",
] as const;
export type EquipmentRequestStatus = (typeof EQUIPMENT_REQUEST_STATUSES)[number];

export const EQUIPMENT_REQUEST_STATUS_LABELS: Record<EquipmentRequestStatus, string> = {
  pending: "Waiting for approval",
  approved: "Approved",
  rejected: "Declined",
  fulfilled: "Fulfilled",
  cancelled: "Cancelled",
};

export const EQUIPMENT_REQUEST_URGENCIES = ["normal", "soon", "urgent"] as const;
export type EquipmentRequestUrgency = (typeof EQUIPMENT_REQUEST_URGENCIES)[number];

export const EQUIPMENT_REQUEST_URGENCY_LABELS: Record<EquipmentRequestUrgency, string> = {
  normal: "Standard",
  soon: "Needed soon",
  urgent: "Urgent (blocking work)",
};

export const PROBLEM_REPORT_CHANNELS = ["repair", "ticket", "freshdesk"] as const;
export type ProblemReportChannel = (typeof PROBLEM_REPORT_CHANNELS)[number];

export const PROBLEM_REPORT_CHANNEL_LABELS: Record<ProblemReportChannel, string> = {
  repair: "Open a repair",
  ticket: "Open a support ticket",
  freshdesk: "Open a Freshdesk ticket",
};
