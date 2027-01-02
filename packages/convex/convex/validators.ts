import {
  ADDON_KEYS,
  AI_PROVIDERS,
  BILLING_INTERVALS,
  BILLING_STATUSES,
  PLAN_KEYS,
  ACKNOWLEDGMENT_STATUSES,
  RECEIPT_KINDS,
  RECEIPT_STATUSES,
  RECEIPT_SIGNED_VIA,
  HANDOFF_TEMPLATE_KINDS,
  type HandoffTemplateKind,
  EMAIL_DELIVERY_STATUSES,
  ASSET_CONDITIONS,
  ASSET_OWNERSHIP,
  ASSET_STATUSES,
  ATTACHMENT_KINDS,
  CATEGORY_KINDS,
  CUSTODY_STATUSES,
  SCHEDULED_CHECKOUT_STATUSES,
  type ScheduledCheckoutStatus,
  DISCOVERY_DECISIONS,
  DISCOVERY_STATUSES,
  EXTERNAL_SOURCES,
  FIELD_TYPES,
  INTEGRATION_PROVIDERS,
  LOCATION_KINDS,
  LOCATION_SCOPES,
  MEMBERSHIP_SOURCES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_SEVERITIES,
  OUTBOUND_CHANNELS,
  DELIVERY_STATUSES,
  PERSON_LIFECYCLES,
  RELIABILITY_STATUSES,
  REPORT_FAMILIES,
  ALERT_RULE_KEYS,
  type ReportFamily,
  type AlertRuleKey,
  SERIAL_SOURCES,
  COUNT_LINE_KINDS,
  DISCREPANCY_SOURCES,
  DISCREPANCY_STATUSES,
  STOCK_MOVEMENT_TYPES,
  SYNC_STATUSES,
  TICKET_CLASSIFICATIONS,
  TICKET_LINK_SOURCES,
  TICKETING_PROVIDERS,
  type TicketingProvider,
  EQUIPMENT_REQUEST_KINDS,
  EQUIPMENT_REQUEST_STATUSES,
  EQUIPMENT_REQUEST_URGENCIES,
  PROBLEM_REPORT_CHANNELS,
  type EquipmentRequestKind,
  type EquipmentRequestStatus,
  type EquipmentRequestUrgency,
  type ProblemReportChannel,
  TICKET_ORIGINS,
  WARRANTY_PROVIDERS,
  WARRANTY_SOURCES,
  type AcknowledgmentStatus,
  type ReceiptKind,
  type ReceiptStatus,
  type ReceiptSignedVia,
  type EmailDeliveryStatus,
  type AssetCondition,
  type AssetStatus,
  type AttachmentKind,
  type CategoryKind,
  type CountLineKind,
  type CustodyStatus,
  type DiscrepancySource,
  type DiscrepancyStatus,
  type DiscoveryDecision,
  type DiscoveryStatus,
  type ExternalSource,
  type FieldType,
  type IntegrationProvider,
  type LocationKind,
  type LocationScope,
  type MembershipSource,
  type NotificationChannel,
  type NotificationSeverity,
  type OutboundChannel,
  type DeliveryStatus,
  type PersonLifecycle,
  type ReliabilityStatus,
  type SerialSource,
  type StockMovementType,
  type SyncStatus,
  type TicketClassification,
  type TicketLinkSource,
  type TicketOrigin,
  type WarrantyProvider,
  type WarrantySource,
} from "@itam/shared";
import {
  COMPANY_FEATURES,
  DISTANCE_UNITS,
  ENTRY_STATUSES,
  PROJECT_ASSET_ROLES,
  PROJECT_LINK_KINDS,
  PROJECT_STATUSES,
  VEHICLE_OWNERSHIP,
} from "@itam/shared";
import {
  TAX_EXEMPT_KINDS,
  VENDOR_KINDS,
  RMA_KINDS,
  RMA_STATUSES,
  EXTENDED_LABEL_SIZE_IDS,
  LABEL_BARCODE_KINDS,
  AUDIT_CAMPAIGN_STATUSES,
  AUDIT_RESPONSE_STATUSES,
  AI_TOOL_APPROVAL_STATUSES,
  AI_TOOL_CATEGORIES,
  AI_TOOL_RISK_LEVELS,
  AI_DATA_CLASSIFICATIONS,
  HYGIENE_DECISIONS,
  ASSET_RELATION_KINDS,
  COMPONENT_CATEGORIES,
  PM_INTERVAL_UNITS,
  SHIPMENT_DIRECTIONS,
  SHIPMENT_STATUSES,
  SHIPMENT_CARRIERS,
  AUTOMATION_TRIGGERS,
  AUTOMATION_OPERATORS,
  AUTOMATION_ACTION_KINDS,
  ENCRYPTION_STATES,
  COMPLIANCE_STATES,
  OS_EOL_STATUSES,
  DEPRECIATION_METHODS,
  type VendorKind,
  type RmaKind,
  type RmaStatus,
  type ExtendedLabelSizeId,
  type LabelBarcodeKind,
  type AuditCampaignStatus,
  type AuditResponseStatus,
  type AiToolApprovalStatus,
  type AiToolCategory,
  type AiToolRiskLevel,
  type AiDataClassification,
  type HygieneDecision,
  type AssetRelationKind,
  type ComponentCategory,
  type PmIntervalUnit,
  type ShipmentDirection,
  type ShipmentStatus,
  type ShipmentCarrier,
  type AutomationTrigger,
  type AutomationOperator,
  type AutomationActionKind,
  type EncryptionState,
  type ComplianceState,
  type OsEolStatus,
  type DepreciationMethod,
} from "@itam/shared";
import { EXPORT_FORMATS, EXPORT_KINDS, PERMISSIONS, REPORT_FREQUENCIES, ROLE_KEYS, type ExportKind, type Permission, type RoleKey } from "@itam/shared";
import { v, type Infer, type Validator } from "convex/values";

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Expect<T extends true> = T;

function literals<const T extends readonly [string, string, ...string[]]>(
  values: T,
): Validator<T[number]> {
  const [first, second, ...rest] = values;
  return v.union(
    v.literal(first),
    v.literal(second),
    ...rest.map((value) => v.literal(value)),
  ) as Validator<T[number]>;
}

export const aiProvider = literals(AI_PROVIDERS);
export const roleKey = literals(ROLE_KEYS);
export const permission = literals(PERMISSIONS);
export const assetStatus = literals(ASSET_STATUSES);
export const assetCondition = literals(ASSET_CONDITIONS);
export const assetOwnership = literals(ASSET_OWNERSHIP);
export const categoryKind = literals(CATEGORY_KINDS);
export const fieldType = literals(FIELD_TYPES);
export const locationKind = literals(LOCATION_KINDS);
export const serialSource = literals(SERIAL_SOURCES);
export const externalSource = literals(EXTERNAL_SOURCES);
export const stockMovementType = literals(STOCK_MOVEMENT_TYPES);
export const countLineKind = literals(COUNT_LINE_KINDS);
export const discrepancySource = literals(DISCREPANCY_SOURCES);
export const discrepancyStatus = literals(DISCREPANCY_STATUSES);
export const countReviewStatus = v.union(
  v.literal("open"),
  v.literal("matched"),
  v.literal("dismissed"),
  v.literal("adjusted"),
);
export const custodyStatus = literals(CUSTODY_STATUSES);
export const scheduledCheckoutStatus = literals(SCHEDULED_CHECKOUT_STATUSES);
export const acknowledgmentStatus = literals(ACKNOWLEDGMENT_STATUSES);
export const receiptKind = literals(RECEIPT_KINDS);
export const receiptStatus = literals(RECEIPT_STATUSES);
export const receiptSignedVia = literals(RECEIPT_SIGNED_VIA);
export const handoffTemplateKind = literals(HANDOFF_TEMPLATE_KINDS);
export const emailDeliveryStatus = literals(EMAIL_DELIVERY_STATUSES);
export const discoveryStatus = literals(DISCOVERY_STATUSES);
export const discoveryDecision = literals(DISCOVERY_DECISIONS);
export const personLifecycle = literals(PERSON_LIFECYCLES);
export const notificationChannel = literals(NOTIFICATION_CHANNELS);
export const notificationSeverity = literals(NOTIFICATION_SEVERITIES);
export const outboundChannel = literals(OUTBOUND_CHANNELS);
export const deliveryStatus = literals(DELIVERY_STATUSES);
export const reportFamily = literals(REPORT_FAMILIES);
export const alertRuleKey = literals(ALERT_RULE_KEYS);
export const integrationProvider = literals(INTEGRATION_PROVIDERS);
export const ticketingProvider = literals(TICKETING_PROVIDERS);
export const syncStatus = literals(SYNC_STATUSES);
export const ticketOrigin = literals(TICKET_ORIGINS);
export const ticketLinkSource = literals(TICKET_LINK_SOURCES);
export const ticketClassification = literals(TICKET_CLASSIFICATIONS);
export const reliabilityStatus = literals(RELIABILITY_STATUSES);
export const attachmentKind = literals(ATTACHMENT_KINDS);
export const locationScope = literals(LOCATION_SCOPES);
export const membershipSource = literals(MEMBERSHIP_SOURCES);
export const warrantyProvider = literals(WARRANTY_PROVIDERS);
export const warrantySource = literals(WARRANTY_SOURCES);
export const equipmentRequestKind = literals(EQUIPMENT_REQUEST_KINDS);
export const equipmentRequestStatus = literals(EQUIPMENT_REQUEST_STATUSES);
export const equipmentRequestUrgency = literals(EQUIPMENT_REQUEST_URGENCIES);
export const problemReportChannel = literals(PROBLEM_REPORT_CHANNELS);

export const exportKind = literals(EXPORT_KINDS);
export const companyFeature = literals(COMPANY_FEATURES);
export const planKey = literals(PLAN_KEYS);
export const addonKey = literals(ADDON_KEYS);
export const billingInterval = literals(BILLING_INTERVALS);
export const billingStatus = literals(BILLING_STATUSES);
export const taxExemptKind = literals(TAX_EXEMPT_KINDS);
export const vendorKind = literals(VENDOR_KINDS);
export const rmaKind = literals(RMA_KINDS);
export const rmaStatus = literals(RMA_STATUSES);
export const extendedLabelSizeId = literals(EXTENDED_LABEL_SIZE_IDS);
export const labelBarcodeKind = literals(LABEL_BARCODE_KINDS);
export const auditCampaignStatus = literals(AUDIT_CAMPAIGN_STATUSES);
export const auditResponseStatus = literals(AUDIT_RESPONSE_STATUSES);
export const aiToolApprovalStatus = literals(AI_TOOL_APPROVAL_STATUSES);
export const aiToolCategory = literals(AI_TOOL_CATEGORIES);
export const aiToolRiskLevel = literals(AI_TOOL_RISK_LEVELS);
export const aiDataClassification = literals(AI_DATA_CLASSIFICATIONS);
export const hygieneDecision = literals(HYGIENE_DECISIONS);
export const assetRelationKind = literals(ASSET_RELATION_KINDS);
export const componentCategory = literals(COMPONENT_CATEGORIES);
export const pmIntervalUnit = literals(PM_INTERVAL_UNITS);
export const shipmentDirection = literals(SHIPMENT_DIRECTIONS);
export const shipmentStatus = literals(SHIPMENT_STATUSES);
export const shipmentCarrier = literals(SHIPMENT_CARRIERS);
export const automationTrigger = literals(AUTOMATION_TRIGGERS);
export const automationOperator = literals(AUTOMATION_OPERATORS);
export const automationActionKind = literals(AUTOMATION_ACTION_KINDS);
export const encryptionState = literals(ENCRYPTION_STATES);
export const complianceState = literals(COMPLIANCE_STATES);
export const osEolStatus = literals(OS_EOL_STATUSES);
export const depreciationMethod = literals(DEPRECIATION_METHODS);

export const automationCondition = v.object({
  field: v.string(),
  op: automationOperator,
  value: v.string(),
});

export const automationAction = v.object({
  kind: automationActionKind,
  targetRole: v.optional(v.union(v.literal("admin"), v.literal("manager"), v.literal("tech"))),
  severity: v.optional(v.union(v.literal("info"), v.literal("warn"), v.literal("urgent"))),
  titleTemplate: v.optional(v.string()),
  messageTemplate: v.optional(v.string()),
  projectId: v.optional(v.string()),
  webhookEvent: v.optional(v.string()),
});
export const distanceUnit = literals(DISTANCE_UNITS);
export const entryStatus = literals(ENTRY_STATUSES);
export const projectStatus = literals(PROJECT_STATUSES);
export const projectLinkKind = literals(PROJECT_LINK_KINDS);
export const projectAssetRole = literals(PROJECT_ASSET_ROLES);
export const vehicleOwnership = literals(VEHICLE_OWNERSHIP);
export const exportFormat = literals(EXPORT_FORMATS);
export const reportFrequency = literals(REPORT_FREQUENCIES);
export const exportJobStatus = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("ready"),
  v.literal("failed"),
);

export const customFieldValue = v.object({
  key: v.string(),
  valueJson: v.string(),
});

/** A free-form field on one record (see `cleanExtraFields` in @itam/shared). */
export const extraField = v.object({
  label: v.string(),
  value: v.string(),
});

export type SchemaValidatorChecks = [
  Expect<Equal<Infer<typeof roleKey>, RoleKey>>,
  Expect<Equal<Infer<typeof permission>, Permission>>,
  Expect<Equal<Infer<typeof assetStatus>, AssetStatus>>,
  Expect<Equal<Infer<typeof assetCondition>, AssetCondition>>,
  Expect<Equal<Infer<typeof categoryKind>, CategoryKind>>,
  Expect<Equal<Infer<typeof fieldType>, FieldType>>,
  Expect<Equal<Infer<typeof locationKind>, LocationKind>>,
  Expect<Equal<Infer<typeof serialSource>, SerialSource>>,
  Expect<Equal<Infer<typeof externalSource>, ExternalSource>>,
  Expect<Equal<Infer<typeof stockMovementType>, StockMovementType>>,
  Expect<Equal<Infer<typeof countLineKind>, CountLineKind>>,
  Expect<Equal<Infer<typeof discrepancySource>, DiscrepancySource>>,
  Expect<Equal<Infer<typeof discrepancyStatus>, DiscrepancyStatus>>,
  Expect<Equal<Infer<typeof custodyStatus>, CustodyStatus>>,
  Expect<Equal<Infer<typeof scheduledCheckoutStatus>, ScheduledCheckoutStatus>>,
  Expect<Equal<Infer<typeof acknowledgmentStatus>, AcknowledgmentStatus>>,
  Expect<Equal<Infer<typeof receiptKind>, ReceiptKind>>,
  Expect<Equal<Infer<typeof receiptStatus>, ReceiptStatus>>,
  Expect<Equal<Infer<typeof receiptSignedVia>, ReceiptSignedVia>>,
  Expect<Equal<Infer<typeof handoffTemplateKind>, HandoffTemplateKind>>,
  Expect<Equal<Infer<typeof emailDeliveryStatus>, EmailDeliveryStatus>>,
  Expect<Equal<Infer<typeof discoveryStatus>, DiscoveryStatus>>,
  Expect<Equal<Infer<typeof discoveryDecision>, DiscoveryDecision>>,
  Expect<Equal<Infer<typeof personLifecycle>, PersonLifecycle>>,
  Expect<Equal<Infer<typeof notificationChannel>, NotificationChannel>>,
  Expect<Equal<Infer<typeof notificationSeverity>, NotificationSeverity>>,
  Expect<Equal<Infer<typeof outboundChannel>, OutboundChannel>>,
  Expect<Equal<Infer<typeof deliveryStatus>, DeliveryStatus>>,
  Expect<Equal<Infer<typeof reportFamily>, ReportFamily>>,
  Expect<Equal<Infer<typeof alertRuleKey>, AlertRuleKey>>,
  Expect<Equal<Infer<typeof integrationProvider>, IntegrationProvider>>,
  Expect<Equal<Infer<typeof ticketingProvider>, TicketingProvider>>,
  Expect<Equal<Infer<typeof syncStatus>, SyncStatus>>,
  Expect<Equal<Infer<typeof ticketOrigin>, TicketOrigin>>,
  Expect<Equal<Infer<typeof ticketLinkSource>, TicketLinkSource>>,
  Expect<Equal<Infer<typeof ticketClassification>, TicketClassification>>,
  Expect<Equal<Infer<typeof reliabilityStatus>, ReliabilityStatus>>,
  Expect<Equal<Infer<typeof attachmentKind>, AttachmentKind>>,
  Expect<Equal<Infer<typeof locationScope>, LocationScope>>,
  Expect<Equal<Infer<typeof membershipSource>, MembershipSource>>,
  Expect<Equal<Infer<typeof warrantyProvider>, WarrantyProvider>>,
  Expect<Equal<Infer<typeof warrantySource>, WarrantySource>>,
  Expect<Equal<Infer<typeof equipmentRequestKind>, EquipmentRequestKind>>,
  Expect<Equal<Infer<typeof equipmentRequestStatus>, EquipmentRequestStatus>>,
  Expect<Equal<Infer<typeof equipmentRequestUrgency>, EquipmentRequestUrgency>>,
  Expect<Equal<Infer<typeof problemReportChannel>, ProblemReportChannel>>,
  Expect<Equal<Infer<typeof exportKind>, ExportKind>>,
  Expect<Equal<Infer<typeof vendorKind>, VendorKind>>,
  Expect<Equal<Infer<typeof rmaKind>, RmaKind>>,
  Expect<Equal<Infer<typeof rmaStatus>, RmaStatus>>,
  Expect<Equal<Infer<typeof extendedLabelSizeId>, ExtendedLabelSizeId>>,
  Expect<Equal<Infer<typeof labelBarcodeKind>, LabelBarcodeKind>>,
  Expect<Equal<Infer<typeof auditCampaignStatus>, AuditCampaignStatus>>,
  Expect<Equal<Infer<typeof auditResponseStatus>, AuditResponseStatus>>,
  Expect<Equal<Infer<typeof aiToolApprovalStatus>, AiToolApprovalStatus>>,
  Expect<Equal<Infer<typeof aiToolCategory>, AiToolCategory>>,
  Expect<Equal<Infer<typeof aiToolRiskLevel>, AiToolRiskLevel>>,
  Expect<Equal<Infer<typeof aiDataClassification>, AiDataClassification>>,
  Expect<Equal<Infer<typeof hygieneDecision>, HygieneDecision>>,
  Expect<Equal<Infer<typeof assetRelationKind>, AssetRelationKind>>,
  Expect<Equal<Infer<typeof componentCategory>, ComponentCategory>>,
  Expect<Equal<Infer<typeof pmIntervalUnit>, PmIntervalUnit>>,
  Expect<Equal<Infer<typeof shipmentDirection>, ShipmentDirection>>,
  Expect<Equal<Infer<typeof shipmentStatus>, ShipmentStatus>>,
  Expect<Equal<Infer<typeof shipmentCarrier>, ShipmentCarrier>>,
  Expect<Equal<Infer<typeof automationTrigger>, AutomationTrigger>>,
  Expect<Equal<Infer<typeof automationOperator>, AutomationOperator>>,
  Expect<Equal<Infer<typeof automationActionKind>, AutomationActionKind>>,
  Expect<Equal<Infer<typeof encryptionState>, EncryptionState>>,
  Expect<Equal<Infer<typeof complianceState>, ComplianceState>>,
  Expect<Equal<Infer<typeof osEolStatus>, OsEolStatus>>,
  Expect<Equal<Infer<typeof depreciationMethod>, DepreciationMethod>>,
];

export const recordKind = v.union(
  v.literal("assetModels"),
  v.literal("softwareLicenses"),
  v.literal("contracts"),
  v.literal("users"),
  v.literal("directoryPeople"),
  v.literal("locations"),
  v.literal("categories"),
  v.literal("stockItems"),
);

export const purchaseStatus = v.union(
  v.literal("pending_approval"),
  v.literal("ordered"),
  v.literal("partial"),
  v.literal("received"),
  v.literal("cancelled"),
);
export const purchaseLine = v.object({
  name: v.string(),
  categoryId: v.optional(v.id("categories")),
  stockItemId: v.optional(v.id("stockItems")),
  sku: v.optional(v.string()),
  quantity: v.number(),
  unitCostMinor: v.number(),
  received: v.number(),
  assetIds: v.array(v.id("assets")),
});

export const kitAsset = v.object({
  categoryId: v.id("categories"),
  model: v.optional(v.string()),
  quantity: v.number(),
});
export const kitStock = v.object({ stockItemId: v.id("stockItems"), quantity: v.number() });

export const refreshPolicy = v.object({
  schedule: v.union(
    v.object({ basis: v.literal("purchase"), months: v.number() }),
    v.object({ basis: v.literal("warranty") }),
  ),
  replacement: v.optional(v.object({ amountMinor: v.number(), currency: v.string() })),
});

export const saasApp = {
  appId: v.string(), name: v.string(), publisher: v.optional(v.string()),
  grants: v.number(), tenantConsent: v.boolean(), scopes: v.array(v.string()), scopeCount: v.number(),
  users: v.number(), lastUsed: v.optional(v.number()),
};
export const saasActivity = {
  appId: v.string(),
  users: v.array(v.object({ objectId: v.string(), lastUsed: v.number() })),
};
