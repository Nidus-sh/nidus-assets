export const ASSET_STATUSES = [
  "in_stock",
  "assigned",
  "in_repair",
  "retired",
  "lost",
  "pending",
] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const ASSET_STATUS_LABELS: Record<AssetStatus, string> = {
  in_stock: "In stock",
  assigned: "Assigned",
  in_repair: "In repair",
  retired: "Retired",
  lost: "Lost",
  pending: "Pending",
};

export const ASSET_CONDITIONS = [
  "new",
  "good",
  "fair",
  "poor",
  "damaged",
  "unknown",
] as const;
export type AssetCondition = (typeof ASSET_CONDITIONS)[number];

export const ASSET_CONDITION_LABELS: Record<AssetCondition, string> = {
  new: "New",
  good: "Good",
  fair: "Fair",
  poor: "Poor",
  damaged: "Damaged",
  unknown: "Unknown",
};

/**
 * Who owns an asset. Unset means owned. Anything but owned has no book value:
 * leased, rented and vendor-managed gear is not depreciated, and its lease
 * terms live on a contract of kind `lease`.
 */
export const ASSET_OWNERSHIP = ["owned", "leased", "rented", "vendor_managed"] as const;
export type AssetOwnership = (typeof ASSET_OWNERSHIP)[number];

export const ASSET_OWNERSHIP_LABELS: Record<AssetOwnership, string> = {
  owned: "Owned",
  leased: "Leased",
  rented: "Rented",
  vendor_managed: "Vendor-managed",
};

/** Whether an asset counts toward owned book value and depreciation. Unset means owned. */
export function isOwnedAsset(ownership?: AssetOwnership | null) {
  return ownership == null || ownership === "owned";
}

export const CATEGORY_KINDS = ["asset", "stock", "both"] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

export const CATEGORY_KIND_LABELS: Record<CategoryKind, string> = {
  asset: "Tagged assets",
  stock: "Quantity stock",
  both: "Assets and stock",
};

export const FIELD_TYPES = [
  "text",
  "number",
  "date",
  "select",
  "boolean",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  select: "Select",
  boolean: "Yes / no",
};

export const LOCATION_KINDS = [
  "office",
  "room",
  "shelf",
  "bin",
  "other",
] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];

export const LOCATION_KIND_LABELS: Record<LocationKind, string> = {
  office: "Office",
  room: "Room",
  shelf: "Shelf",
  bin: "Bin",
  other: "Other",
};

/** What a location's kind reads as: its custom name when the kind is "other" and one is set. */
export function locationKindLabel(kind: LocationKind, kindLabel?: string | null) {
  if (kind === "other" && kindLabel?.trim()) {
    return kindLabel.trim();
  }
  return LOCATION_KIND_LABELS[kind];
}

export const SERIAL_SOURCES = ["itam", "intune", "datto", "jamf", "kandji", "google", "network", "import"] as const;
export type SerialSource = (typeof SERIAL_SOURCES)[number];

export const EXTERNAL_SOURCES = ["intune", "datto", "jamf", "kandji", "google", "network"] as const;
/** Cloud-polled external device sources (everything except push-based `network` scanners). */
export const PULL_EXTERNAL_SOURCES = ["intune", "datto", "jamf", "kandji", "google"] as const;
export type PullExternalSource = (typeof PULL_EXTERNAL_SOURCES)[number];
/** Device sources added after Intune and Datto: one generic settings and sync path (lib/mdmSources.ts). */
export const MDM_SOURCES = ["jamf", "kandji", "google"] as const;
export type MdmSource = (typeof MDM_SOURCES)[number];
export const EXTERNAL_SOURCE_LABELS: Record<(typeof EXTERNAL_SOURCES)[number], string> = {
  intune: "Intune",
  datto: "Datto RMM",
  jamf: "Jamf Pro",
  kandji: "Kandji",
  google: "Google Workspace",
  network: "Network scanner",
};
export type ExternalSource = (typeof EXTERNAL_SOURCES)[number];

export const STOCK_MOVEMENT_TYPES = [
  "receipt",
  "issue",
  "return",
  "transfer",
  "adjustment",
  "count",
] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const STOCK_MOVEMENT_LABELS: Record<StockMovementType, string> = {
  receipt: "Receipt",
  issue: "Issue",
  return: "Return",
  transfer: "Transfer",
  adjustment: "Adjustment",
  count: "Count",
};

export const COUNT_LINE_KINDS = ["asset", "stock", "location", "unresolved"] as const;
export type CountLineKind = (typeof COUNT_LINE_KINDS)[number];

export const DISCREPANCY_SOURCES = ["count", "stock_transfer", "asset_transfer", "self_audit", "automation"] as const;
export type DiscrepancySource = (typeof DISCREPANCY_SOURCES)[number];

export const DISCREPANCY_SOURCE_LABELS: Record<DiscrepancySource, string> = {
  count: "Count",
  stock_transfer: "Stock transfer",
  asset_transfer: "Asset transfer",
  self_audit: "Self-audit",
  automation: "Automation rule",
};

export const DISCREPANCY_STATUSES = ["open", "dismissed", "adjusted"] as const;
export type DiscrepancyStatus = (typeof DISCREPANCY_STATUSES)[number];

export const DISCREPANCY_STATUS_LABELS: Record<DiscrepancyStatus, string> = {
  open: "Open",
  dismissed: "Dismissed",
  adjusted: "Adjusted",
};

export const CUSTODY_STATUSES = ["active", "returned", "cancelled"] as const;
export type CustodyStatus = (typeof CUSTODY_STATUSES)[number];

export const ACKNOWLEDGMENT_STATUSES = [
  "pending",
  "signed",
  "declined",
  "expired",
] as const;
export type AcknowledgmentStatus = (typeof ACKNOWLEDGMENT_STATUSES)[number];

/** Durable email workflow state. `sent` is written only after a provider accepts the message. */
export const EMAIL_DELIVERY_STATUSES = [
  "queued",
  "sent",
  "failed",
  "not_configured",
  "no_address",
  "skipped",
] as const;
export type EmailDeliveryStatus = (typeof EMAIL_DELIVERY_STATUSES)[number];

export const DISCOVERY_STATUSES = [
  "pending",
  "approved",
  "ignored",
  "conflict",
] as const;
export type DiscoveryStatus = (typeof DISCOVERY_STATUSES)[number];

export const DISCOVERY_DECISIONS = [
  "approve_create",
  "approve_link",
  "ignore",
  "reject",
] as const;
export type DiscoveryDecision = (typeof DISCOVERY_DECISIONS)[number];

export const PERSON_LIFECYCLES = [
  "active",
  "offboarding",
  "offboarded",
] as const;
export type PersonLifecycle = (typeof PERSON_LIFECYCLES)[number];

export const NOTIFICATION_CHANNELS = [
  "in_app",
  "email",
  "teams",
  "slack",
  "push",
] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_SEVERITIES = ["info", "urgent"] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export const OUTBOUND_CHANNELS = ["email", "teams", "slack", "push"] as const;
export type OutboundChannel = (typeof OUTBOUND_CHANNELS)[number];

export const DELIVERY_STATUSES = [
  "queued",
  "sent",
  "failed",
  "not_configured",
  "dry_run",
  "skipped",
  "held",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const INTEGRATION_PROVIDERS = [
  "entra",
  "intune",
  "datto",
  "jamf",
  "kandji",
  "google",
  "network",
  "freshdesk",
  "halopsa",
  "connectwise",
  "autotask",
  "zendesk",
  "jira_sm",
  "teams",
  "slack",
  "email",
  "warranty_dell",
  "warranty_lenovo",
  "warranty_hp",
] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export const TICKETING_PROVIDERS = [
  "freshdesk",
  "halopsa",
  "connectwise",
  "autotask",
  "zendesk",
  "jira_sm",
] as const;
export type TicketingProvider = (typeof TICKETING_PROVIDERS)[number];

export const ADDITIONAL_TICKETING_PROVIDERS = [
  "halopsa",
  "connectwise",
  "autotask",
  "zendesk",
  "jira_sm",
] as const;
export type AdditionalTicketingProvider = (typeof ADDITIONAL_TICKETING_PROVIDERS)[number];

export const TICKETING_PROVIDER_LABELS: Record<TicketingProvider, string> = {
  freshdesk: "Freshdesk",
  halopsa: "HaloPSA",
  connectwise: "ConnectWise",
  autotask: "Autotask",
  zendesk: "Zendesk",
  jira_sm: "Jira Service Management",
};

export const SYNC_STATUSES = ["running", "succeeded", "failed"] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

export const TICKET_ORIGINS = ["webhook_new", "manual"] as const;
export type TicketOrigin = (typeof TICKET_ORIGINS)[number];

export const TICKET_LINK_SOURCES = ["asset_tag", "manual", "sidebar"] as const;
export type TicketLinkSource = (typeof TICKET_LINK_SOURCES)[number];

export const TICKET_CLASSIFICATIONS = [
  "unclassified",
  "hardware",
  "software",
  "access",
  "request",
  "duplicate",
  "not_asset",
] as const;
export type TicketClassification = (typeof TICKET_CLASSIFICATIONS)[number];

export const TICKET_CLASSIFICATION_LABELS: Record<TicketClassification, string> = {
  unclassified: "Unclassified",
  hardware: "Hardware",
  software: "Software",
  access: "Access",
  request: "Request",
  duplicate: "Duplicate",
  not_asset: "Not an asset",
};

/** Human classifications that stay out of the five-in-90 count. */
export const NONQUALIFYING_TICKET_CLASSIFICATIONS = ["duplicate", "not_asset"] as const;

/**
 * Provisional recurring-issue classes. Unclassified tickets never form a subtype.
 * Confirmed replacement reviews still use the five-in-90 count.
 */
export const RECURRING_TICKET_CLASSIFICATIONS = ["hardware", "software", "access"] as const;

export const RELIABILITY_WINDOW_DAYS = 90;
export const RELIABILITY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
export const RELIABILITY_QUALIFYING_THRESHOLD = 5;
export const RELIABILITY_RECURRING_THRESHOLD = 3;

export const RELIABILITY_STATUSES = [
  "open",
  "dismissed",
  "replacement_recommended",
] as const;
export type ReliabilityStatus = (typeof RELIABILITY_STATUSES)[number];

export const RELIABILITY_STATUS_LABELS: Record<ReliabilityStatus, string> = {
  open: "Open review",
  dismissed: "Dismissed",
  replacement_recommended: "Replacement recommended",
};

export const ATTACHMENT_KINDS = ["photo", "document", "other"] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

export const LOCATION_SCOPES = ["all", "assigned_locations"] as const;
export type LocationScope = (typeof LOCATION_SCOPES)[number];

export const MEMBERSHIP_SOURCES = ["graph", "token"] as const;
export type MembershipSource = (typeof MEMBERSHIP_SOURCES)[number];
