import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  recordKind,
  aiProvider,
  addonKey,
  billingInterval,
  billingStatus,
  taxExemptKind,
  vendorKind,
  rmaKind,
  rmaStatus,
  planKey,
  companyFeature,
  distanceUnit,
  entryStatus,
  equipmentRequestKind,
  equipmentRequestStatus,
  equipmentRequestUrgency,
  projectAssetRole,
  projectLinkKind,
  projectStatus,
  vehicleOwnership,
  acknowledgmentStatus,
  receiptKind,
  receiptStatus,
  receiptSignedVia,
  handoffTemplateKind,
  emailDeliveryStatus,
  assetCondition,
  assetOwnership,
  assetStatus,
  exportFormat,
  exportJobStatus,
  exportKind,
  reportFrequency,
  refreshPolicy,
  saasApp,
  saasActivity,
  attachmentKind,
  categoryKind,
  kitAsset,
  purchaseLine,
  purchaseStatus,
  kitStock,
  countLineKind,
  countReviewStatus,
  custodyStatus,
  scheduledCheckoutStatus,
  customFieldValue,
  extraField,
  discrepancySource,
  discrepancyStatus,
  discoveryDecision,
  discoveryStatus,
  externalSource,
  fieldType,
  integrationProvider,
  locationKind,
  locationScope,
  membershipSource,
  notificationChannel,
  notificationSeverity,
  outboundChannel,
  deliveryStatus,
  reportFamily,
  alertRuleKey,
  permission,
  personLifecycle,
  reliabilityStatus,
  roleKey,
  serialSource,
  stockMovementType,
  syncStatus,
  ticketClassification,
  ticketLinkSource,
  ticketOrigin,
  ticketingProvider,
  warrantySource,
  extendedLabelSizeId,
  labelBarcodeKind,
  auditCampaignStatus,
  auditResponseStatus,
  aiToolApprovalStatus,
  aiToolCategory,
  aiToolRiskLevel,
  aiDataClassification,
  assetRelationKind,
  componentCategory,
  pmIntervalUnit,
  shipmentDirection,
  shipmentStatus,
  shipmentCarrier,
  automationTrigger,
  automationCondition,
  automationAction,
  encryptionState,
  complianceState,
  depreciationMethod,
} from "./validators";

/**
 * One Convex deployment hosts many customer companies. `tenantId` is the
 * Nidus company. Microsoft's directory GUID stays on `entraDirectoryId` /
 * `entraTenantId` and is never used as the row scope by itself.
 *
 * Asset, stock, and custody writes that change official state update the
 * durable event, the current row, and auditEvents in one mutation.
 * A physical count records the variance and does not change on-hand.
 * An approved adjustment is a separate stock movement.
 * Intune and Datto write discovery candidates and source records only.
 * They do not insert, assign, retire, or delete assets.
 * Freshdesk writes tickets and asset links only. A reliability review is a
 * flag. It does not retire, archive, or delete the asset.
 */
export default defineSchema({
  tenants: defineTable({
    slug: v.string(),
    name: v.string(),
    brandName: v.string(),
    /**
     * `archived` is the reversible operator archive: data stays, every
     * sign-in is blocked, and the tenant is hidden from the default list.
     */
    status: v.union(v.literal("active"), v.literal("suspended"), v.literal("archived")),
    entraDirectoryId: v.optional(v.string()),
    /**
     * Whether the company may use Microsoft Entra SSO. For a company on a
     * plan (#97) this mirrors its billing entitlement and only lib/billing.ts
     * writes it. For a legacy company (no `companyBilling` row) it is the old
     * standalone add-on flag. Optional for migration: undefined on a company
     * that already has an Entra directory is treated as enabled (see lib/sso.ts).
     */
    ssoAddonEnabled: v.optional(v.boolean()),
    primaryColor: v.string(),
    accentColor: v.string(),
    /** Legacy Convex storage file; new logos use `logoFileKey` (R2, see lib/files.ts). */
    logoStorageId: v.optional(v.id("_storage")),
    logoFileKey: v.optional(v.string()),
    /** Content type of the R2 logo (Convex storage kept it in file metadata). */
    logoContentType: v.optional(v.string()),
    /**
     * Fill behind the logo tile (sidebar, sign-in), lowercase `#rrggbb`.
     * Unset means transparent, the original look.
     */
    logoBackgroundColor: v.optional(v.string()),
    /** Uploaded tab icon (PNG, SVG, or ICO, 256 KB max). Unset falls back to the logo, then the Nidus icon. */
    faviconStorageId: v.optional(v.id("_storage")),
    /** R2 key for the favicon; replaces `faviconStorageId`. */
    faviconFileKey: v.optional(v.string()),
    faviconContentType: v.optional(v.string()),
    /** Fill (lowercase `#rrggbb`) behind the favicon, with padding. Unset means transparent. */
    faviconBackgroundColor: v.optional(v.string()),
    /** Whether the logo stands in for a missing favicon. Unset means yes. */
    faviconUseLogo: v.optional(v.boolean()),
    primaryContactName: v.optional(v.string()),
    primaryContactEmail: v.optional(v.string()),
    /**
     * The company owner. Set from the signup bootstrap admin, or claimed by
     * an Admin when no owner exists. Not an authorization role by itself.
     */
    ownerUserId: v.optional(v.id("users")),
    /**
     * Retired by plans (#97, `companyBilling`). Old rows may still hold the
     * operator label and ceilings; nothing reads them.
     */
    plan: v.optional(v.union(v.literal("standard"), v.literal("internal"))),
    userLimit: v.optional(v.number()),
    /** Stock reorder point for items without their own. Unset means 3. */
    defaultReorderPoint: v.optional(v.number()),
    /** Straight-line depreciation life in months (#70). Unset means 36. Categories can override. */
    depreciationMonths: v.optional(v.number()),
    /** Depreciation method (Wave 3D). Unset means straight_line. Categories can override. */
    depreciationMethod: v.optional(depreciationMethod),
    /** Salvage value percentage floor (0-90, Wave 3D). Unset means 0. Categories can override. */
    salvageValuePct: v.optional(v.number()),
    /** First month (1-12) of the fiscal year for budgets (#70). Unset means January. */
    fiscalYearStartMonth: v.optional(v.number()),
    /** Optional PO approval threshold in minor units; POs >= threshold start in pending_approval. */
    poApprovalThresholdMinor: v.optional(v.number()),
    /**
     * IANA time zone, e.g. "America/Chicago". Unset means UTC. Sets where a
     * month starts for the month-end report and when scheduled reports run.
     */
    timeZone: v.optional(v.string()),
    /** Retired with `plan` (#97). */
    assetLimit: v.optional(v.number()),
    /** Lifecycle (all optional, so no migration). Set by tenantLifecycle.ts. */
    archivedAt: v.optional(v.number()),
    archivedByOperatorId: v.optional(v.id("platformOperators")),
    /** Status to return to on restore. */
    archivedFromStatus: v.optional(v.union(v.literal("active"), v.literal("suspended"))),
    /**
     * Set when the operator released the subdomain. `slug` then holds an
     * unroutable `released.<id>` placeholder so the original can be reused.
     */
    originalSlug: v.optional(v.string()),
    slugReleasedAt: v.optional(v.number()),
    /** Permanent delete in progress. The tenant row is removed last. */
    deletionStartedAt: v.optional(v.number()),
    deletionByOperatorId: v.optional(v.id("platformOperators")),
    deletionTable: v.optional(v.string()),
    deletionDeletedRows: v.optional(v.number()),
    /**
     * Self-service signup (#99): true while the dashboard shows the getting
     * started checklist. Cleared when the owner dismisses it.
     */
    onboardingOpen: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_entra_directory", ["entraDirectoryId"])
    .index("by_status", ["status"]),

  /** Maps a Microsoft OAuth `state` to the company slug for the callback. */
  signInStates: defineTable({
    state: v.string(),
    slug: v.string(),
    createdAt: v.number(),
  }).index("by_state", ["state"]),

  /**
   * A company user's own dashboard colors. Absent row or absent field means
   * the user follows the company branding (so admin changes still apply).
   */
  userAppearance: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    primaryColor: v.optional(v.string()),
    accentColor: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_user", ["userId"])
    .index("by_tenant", ["tenantId"]),

  users: defineTable({
    recordFields: v.optional(v.array(customFieldValue)),
    tenantId: v.id("tenants"),
    betterAuthUserId: v.string(),
    entraObjectId: v.optional(v.string()),
    entraTenantId: v.optional(v.string()),
    email: v.optional(v.string()),
    displayName: v.string(),
    userPrincipalName: v.optional(v.string()),
    department: v.optional(v.string()),
    jobTitle: v.optional(v.string()),
    lifecycle: personLifecycle,
    accountEnabled: v.boolean(),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
    lastMembershipSyncAt: v.optional(v.number()),
    membershipSyncError: v.optional(v.string()),
    /** Last successful company password sign-in. */
    lastSignInAt: v.optional(v.number()),
    /**
     * Set when the person (or an admin/operator) chose `displayName` in Nidus.
     * Directory sync then keeps it instead of copying the Entra name.
     * Absent means the name follows the directory (or the name given at creation).
     */
    displayNameEditedAt: v.optional(v.number()),
    /** Latest name the Entra directory reported, kept so an edit can be undone. */
    directoryDisplayName: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_better_auth_user_id", ["betterAuthUserId"])
    .index("by_entra_object_id", ["entraObjectId"])
    .index("by_tenant", ["tenantId"])
    .index("by_tenant_and_lifecycle", ["tenantId", "lifecycle"])
    .index("by_tenant_archived_and_lifecycle", ["tenantId", "isArchived", "lifecycle"])
    .index("by_lifecycle", ["lifecycle"])
    .index("by_is_archived", ["isArchived"])
    // People pickers and the account list search name or email on the server, not a capped page.
    .searchIndex("search_name", {
      searchField: "displayName",
      filterFields: ["tenantId", "isArchived", "lifecycle"],
    })
    .searchIndex("search_email", {
      searchField: "email",
      filterFields: ["tenantId", "isArchived", "lifecycle"],
    }),

  roles: defineTable({
    key: roleKey,
    name: v.string(),
    description: v.string(),
    isSystem: v.boolean(),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  rolePermissions: defineTable({
    roleId: v.id("roles"),
    permission,
  })
    .index("by_role", ["roleId"])
    .index("by_role_and_permission", ["roleId", "permission"]),

  entraGroupRoleMappings: defineTable({
    tenantId: v.id("tenants"),
    entraTenantId: v.string(),
    entraGroupObjectId: v.string(),
    roleId: v.id("roles"),
    displayLabel: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_group", ["entraGroupObjectId"])
    .index("by_tenant_and_group", ["entraTenantId", "entraGroupObjectId"])
    .index("by_company", ["tenantId"])
    .index("by_company_and_group", ["tenantId", "entraGroupObjectId"])
    .index("by_role", ["roleId"]),

  userGroupMemberships: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    entraTenantId: v.string(),
    entraGroupObjectId: v.string(),
    source: membershipSource,
    observedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_group", ["entraGroupObjectId"])
    .index("by_user_and_group", ["userId", "entraGroupObjectId"])
    .index("by_company_and_group", ["tenantId", "entraGroupObjectId"]),

  userRoleGrants: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    roleId: v.id("roles"),
    source: v.union(
      v.literal("entra_group"),
      v.literal("local_dev"),
      v.literal("signup_bootstrap"),
      v.literal("direct"),
    ),
    entraGroupObjectId: v.optional(v.string()),
    locationScope,
    grantedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_and_role", ["userId", "roleId"])
    .index("by_role", ["roleId"])
    .index("by_company", ["tenantId"]),

  /**
   * Location scope (#66). A user with rows here works only in these
   * locations and the locations under them; no rows means every location.
   * `admin.access` holders are never scoped. Set by a company admin and kept
   * across Entra group refreshes, which only replace `userRoleGrants`.
   */
  userLocationScopes: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    locationId: v.id("locations"),
    grantedByUserId: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_company_and_location", ["tenantId", "locationId"]),

  categories: defineTable({
    recordFields: v.optional(v.array(customFieldValue)),
    tenantId: v.id("tenants"),
    name: v.string(),
    slug: v.string(),
    description: v.optional(v.string()),
    kind: categoryKind,
    refreshPolicy: v.optional(refreshPolicy),
    /** Depreciation life for assets in this category (#70). Unset follows the company. */
    depreciationMonths: v.optional(v.number()),
    /** Depreciation method override for this category (Wave 3D). Unset follows the company. */
    depreciationMethod: v.optional(depreciationMethod),
    /** Salvage value percentage floor override (0-90, Wave 3D). Unset follows the company. */
    salvageValuePct: v.optional(v.number()),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_company_and_slug", ["tenantId", "slug"])
    .index("by_company_and_archived", ["tenantId", "isArchived"]),

  /**
   * A company's own category templates (phase 4). Applying one copies it into
   * a category; nothing stays linked. Built-in templates live in shared
   * `categoryTemplates.ts`, not here.
   */
  categoryTemplates: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    description: v.optional(v.string()),
    kind: categoryKind,
    depreciationMonths: v.optional(v.number()),
    fields: v.array(
      v.object({
        key: v.string(),
        label: v.string(),
        fieldType,
        required: v.boolean(),
        allowedValues: v.optional(v.array(v.string())),
      }),
    ),
    createdByUserId: v.id("users"),
    isArchived: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company_and_archived", ["tenantId", "isArchived"]),

  assetModels: defineTable({
    tenantId: v.id("tenants"),
    categoryId: v.id("categories"),
    name: v.string(),
    modelKey: v.string(),
    isArchived: v.boolean(),
    recordFields: v.optional(v.array(customFieldValue)),
  })
    .index("by_company_and_archived", ["tenantId", "isArchived"])
    .index("by_company_category_model", ["tenantId", "categoryId", "modelKey"]),

  recordFieldDefinitions: defineTable({
    tenantId: v.id("tenants"),
    kind: recordKind,
    key: v.string(),
    label: v.string(),
    fieldType,
    required: v.boolean(),
    allowedValues: v.array(v.string()),
    isArchived: v.boolean(),
  }).index("by_company_kind", ["tenantId", "kind"]),

  categoryFields: defineTable({
    tenantId: v.id("tenants"),
    categoryId: v.id("categories"),
    key: v.string(),
    label: v.string(),
    fieldType,
    required: v.boolean(),
    allowedValues: v.optional(v.array(v.string())),
    defaultJson: v.optional(v.string()),
    validationJson: v.optional(v.string()),
    sortOrder: v.number(),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
  })
    .index("by_category", ["categoryId"])
    .index("by_company_category_key", ["tenantId", "categoryId", "key"]),

  locations: defineTable({
    recordFields: v.optional(v.array(customFieldValue)),
    tenantId: v.id("tenants"),
    name: v.string(),
    code: v.optional(v.string()),
    kind: locationKind,
    /** Custom name for kind "other" (e.g. "Cabinet"). Ignored for other kinds. */
    kindLabel: v.optional(v.string()),
    parentId: v.optional(v.id("locations")),
    path: v.string(),
    /** Free-form fields, e.g. "Floor: 3" or "Door code: on the badge". */
    extraFields: v.optional(v.array(extraField)),
    /** Street address (#103), one line; trips use it to calculate driving distance. */
    address: v.optional(v.string()),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_parent", ["parentId"])
    .index("by_company_and_parent", ["tenantId", "parentId"])
    .index("by_company_and_code", ["tenantId", "code"])
    .index("by_company_and_archived", ["tenantId", "isArchived"])
    .index("by_path", ["path"]),

  assets: defineTable({
    tenantId: v.id("tenants"),
    assetTag: v.string(),
    categoryId: v.id("categories"),
    name: v.string(),
    /**
     * The name discovery last set (e.g. the Intune device name). A resync
     * renames the asset only while `name` still equals this, so a name a
     * person typed is never overwritten. Unset for hand-made assets.
     */
    discoveryName: v.optional(v.string()),
    make: v.optional(v.string()),
    model: v.optional(v.string()),
    condition: assetCondition,
    status: assetStatus,
    locationId: v.optional(v.id("locations")),
    /** The account holder holding the asset. Unset for a directory-only holder (#65). */
    assigneeId: v.optional(v.id("users")),
    /**
     * The directory person holding the asset. Set for directory-only holders,
     * who have no Nidus login, and alongside `assigneeId` when the holder has both.
     */
    assigneePersonId: v.optional(v.id("directoryPeople")),
    /**
     * The location holding the asset when it is assigned to a place rather
     * than a person (a conference-room display, a front-desk printer). Then
     * `locationId` is the same location and no person is set.
     */
    assigneeLocationId: v.optional(v.id("locations")),
    purchaseDate: v.optional(v.number()),
    purchaseCostMinor: v.optional(v.number()),
    purchaseCurrency: v.optional(v.string()),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    /**
     * Cost center charged for the asset (#70). Unset means the holder's
     * directory cost center, when there is one.
     */
    costCenter: v.optional(v.string()),
    warrantyExpiresAt: v.optional(v.number()),
    /** Coverage level or entitlement name from the maker (e.g. ProSupport Plus). */
    warrantyCoverage: v.optional(v.string()),
    /** Where the warranty date came from (dell, lenovo, hp, or manual). */
    warrantySource: v.optional(warrantySource),
    /** When Nidus last checked this asset's warranty with the maker's API. */
    warrantyCheckedAt: v.optional(v.number()),
    /** Short status note when the last check found no warranty or failed. */
    warrantyCheckError: v.optional(v.string()),
    /**
     * Owned, leased, rented or vendor-managed. Unset means owned. Only owned
     * assets have a book value; lease terms live on a `lease` contract.
     */
    ownership: v.optional(assetOwnership),
    customFields: v.array(customFieldValue),
    /** Free-form fields a person added to this asset, beyond its category fields. */
    extraFields: v.optional(v.array(extraField)),
    notes: v.optional(v.string()),
    searchText: v.string(),
    /**
     * Set when every linked source record is missing.
     * The default tenet flags this and does not retire or archive.
     */
    sourceAbsentSince: v.optional(v.number()),
    /**
     * Photo attachment chosen as the asset's preview. Optional: when unset,
     * or when it no longer points at one of this asset's photos, the newest
     * photo is the preview.
     */
    previewAttachmentId: v.optional(v.id("attachments")),
    /** Inventory item this asset was pulled from, when created from stock. */
    stockItemId: v.optional(v.id("stockItems")),
    /** Active future checkout holding this asset until its start date (#154). */
    scheduledCheckoutId: v.optional(v.id("scheduledCheckouts")),
    /** Last verified physical or employee self-audit timestamp & actor. */
    lastAuditedAt: v.optional(v.number()),
    lastAuditedByUserId: v.optional(v.id("users")),
    lastAuditedMethod: v.optional(v.union(v.literal("self_audit"), v.literal("count"), v.literal("manual"))),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_asset_tag", ["assetTag"])
    .index("by_company_and_tag", ["tenantId", "assetTag"])
    .index("by_company_and_category", ["tenantId", "categoryId"])
    .index("by_company_category_available", ["tenantId", "categoryId", "isArchived", "status"])
    .index("by_company_and_status", ["tenantId", "status"])
    .index("by_company_and_location", ["tenantId", "locationId"])
    .index("by_company_and_assignee", ["tenantId", "assigneeId"])
    .index("by_company_and_assignee_person", ["tenantId", "assigneePersonId"])
    .index("by_company_and_assignee_location", ["tenantId", "assigneeLocationId"])
    .index("by_company_and_archived", ["tenantId", "isArchived"])
    .index("by_company_archived_and_status", ["tenantId", "isArchived", "status"])
    .index("by_company_and_ownership", ["tenantId", "ownership"])
    .index("by_company_and_stock_item", ["tenantId", "stockItemId"])
    .index("by_company_and_vendor", ["tenantId", "vendorId"])
    .searchIndex("search_text", {
      searchField: "searchText",
      filterFields: ["tenantId", "isArchived", "status"],
    }),

  assetSerials: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    serialRaw: v.string(),
    serialNormalized: v.string(),
    isPrimary: v.boolean(),
    source: serialSource,
    createdAt: v.number(),
  })
    .index("by_serial_normalized", ["serialNormalized"])
    .index("by_company_and_serial", ["tenantId", "serialNormalized"])
    .index("by_asset", ["assetId"]),

  /**
   * Tags an asset used before a rename. Printed labels and QR codes carry the
   * old tag, so scans and tag lookups fall back here. A retired tag stays
   * reserved for its asset (another asset cannot take it); the asset itself
   * may take it back, which removes the row. See DECISIONS.md.
   */
  assetTagAliases: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    /** Canonical (uppercase) tag, same format as assets.assetTag. */
    tag: v.string(),
    retiredAt: v.number(),
    retiredByUserId: v.optional(v.id("users")),
  })
    .index("by_company_and_tag", ["tenantId", "tag"])
    .index("by_asset", ["assetId"]),

  assetSourceRecords: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.optional(v.id("assets")),
    source: externalSource,
    externalId: v.string(),
    scannerId: v.optional(v.id("networkScanners")),
    payloadJson: v.string(),
    lastSeenAt: v.number(),
    absentSince: v.optional(v.number()),
  })
    .index("by_company_source_external", ["tenantId", "source", "externalId"])
    .index("by_asset", ["assetId"]),

  assetTransfers: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    fromLocationId: v.optional(v.id("locations")),
    toLocationId: v.id("locations"),
    expectedFromLocationId: v.optional(v.id("locations")),
    actualFromLocationId: v.optional(v.id("locations")),
    assigneeId: v.optional(v.id("users")),
    actorUserId: v.id("users"),
    note: v.optional(v.string()),
    discrepancy: v.optional(v.boolean()),
    idempotencyKey: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_company_and_asset", ["tenantId", "assetId"])
    .index("by_company_and_created", ["tenantId", "createdAt"])
    .index("by_company_and_idempotency", ["tenantId", "idempotencyKey"])
    .index("by_asset", ["assetId"]),

  purchaseOrders: defineTable({
    tenantId: v.id("tenants"),
    number: v.string(),
    vendor: v.string(),
    vendorId: v.optional(v.id("vendors")),
    expectedDay: v.string(),
    costCenter: v.string(),
    currency: v.string(),
    totalMinor: v.number(),
    lines: v.array(purchaseLine),
    status: purchaseStatus,
    revision: v.number(),
    invoiceId: v.optional(v.id("invoices")),
    approvedByUserId: v.optional(v.id("users")),
    approvedAt: v.optional(v.number()),
    approvalNote: v.optional(v.string()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company", ["tenantId"])
    .index("by_company_number", ["tenantId", "number"])
    .index("by_company_and_vendor", ["tenantId", "vendorId"]),

  kits: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    assets: v.array(kitAsset),
    stock: v.array(kitStock),
    revision: v.number(),
    isArchived: v.boolean(),
  }).index("by_company_and_archived", ["tenantId", "isArchived"]),

  stockItems: defineTable({
    recordFields: v.optional(v.array(customFieldValue)),
    customFields: v.optional(v.array(customFieldValue)),
    tenantId: v.id("tenants"),
    sku: v.string(),
    name: v.string(),
    categoryId: v.optional(v.id("categories")),
    unit: v.string(),
    description: v.optional(v.string()),
    /**
     * Low at or below this many units. Unset uses the company's
     * `defaultReorderPoint`, then 3 (the fixed threshold before #64).
     */
    reorderPoint: v.optional(v.number()),
    /** Condition of the stock on hand. Unset until someone records it. */
    condition: v.optional(assetCondition),
    /** Cost of one unit in minor units (#70). Set together with `unitCurrency`. */
    unitCostMinor: v.optional(v.number()),
    unitCurrency: v.optional(v.string()),
    /** Free-form fields a person added to this item. */
    extraFields: v.optional(v.array(extraField)),
    searchText: v.string(),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_category_archived", ["tenantId", "categoryId", "isArchived"])
    .index("by_sku", ["sku"])
    .index("by_company_and_sku", ["tenantId", "sku"])
    .index("by_company_and_archived", ["tenantId", "isArchived"])
    .searchIndex("search_text", {
      searchField: "searchText",
      filterFields: ["tenantId", "isArchived"],
    }),

  stockBalances: defineTable({
    tenantId: v.id("tenants"),
    stockItemId: v.id("stockItems"),
    locationId: v.id("locations"),
    quantity: v.number(),
    updatedAt: v.number(),
  })
    .index("by_item_and_location", ["stockItemId", "locationId"])
    .index("by_company_item_location", ["tenantId", "stockItemId", "locationId"])
    .index("by_item", ["stockItemId"])
    .index("by_location", ["locationId"]),

  stockMovements: defineTable({
    tenantId: v.id("tenants"),
    stockItemId: v.id("stockItems"),
    movementType: stockMovementType,
    quantity: v.number(),
    fromLocationId: v.optional(v.id("locations")),
    toLocationId: v.optional(v.id("locations")),
    actorUserId: v.id("users"),
    /** Who received an issue (#65): an account holder, a directory person, or both. */
    recipientUserId: v.optional(v.id("users")),
    /** Receipts only: the invoice this stock was bought on, so issued units trace back to it (#72). */
    invoiceId: v.optional(v.id("invoices")),
    /** Resolve the current invoice through the order, even when linked after delivery. */
    purchaseOrderId: v.optional(v.id("purchaseOrders")),
    recipientPersonId: v.optional(v.id("directoryPeople")),
    /** Issues only: where the stock went to be used (a room, a site). Not stock on hand there; balances never read it. */
    issuedToLocationId: v.optional(v.id("locations")),
    /** Issues only: the project the stock was used on (#88). */
    projectId: v.optional(v.id("projects")),
    /** Issues only: the assets made from this issue, one per unit, held by the recipient. */
    assetIds: v.optional(v.array(v.id("assets"))),
    reason: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_item", ["stockItemId"])
    .index("by_company_and_recipient_user", ["tenantId", "recipientUserId"])
    .index("by_company_and_recipient_person", ["tenantId", "recipientPersonId"])
    .index("by_item_project", ["stockItemId", "projectId"])
    .index("by_company_and_item", ["tenantId", "stockItemId"])
    .index("by_company_type_created", ["tenantId", "movementType", "createdAt"])
    .index("by_actor", ["actorUserId"])
    .index("by_company_and_idempotency", ["tenantId", "idempotencyKey"])
    .index("by_company_and_invoice", ["tenantId", "invoiceId"])
    .index("by_project", ["projectId"])
    .index("by_created", ["createdAt"]),

  /**
   * One committed CSV import (issue #62). Written in the same mutation as
   * every row it created or changed, so a run row exists only for an import
   * that fully applied. Per-row audit events carry its id in metadataJson.
   */
  /**
   * Export center (issue #63). A background action writes the CSV to file
   * storage; the row and the file are deleted after EXPORT_RETENTION_MS.
   */
  exportJobs: defineTable({
    tenantId: v.id("tenants"),
    requestedByUserId: v.id("users"),
    kind: exportKind,
    includeArchived: v.boolean(),
    assetStatus: v.optional(assetStatus),
    /** Unset = CSV (jobs before #71). */
    format: v.optional(exportFormat),
    /** Set when a report schedule started the job (#71). */
    scheduleId: v.optional(v.id("reportSchedules")),
    /** Month a month-end report covers, `YYYY-MM` (#72). Unset for every other kind. */
    period: v.optional(v.string()),
    /** The company's time zone when a month-end report was queued; its month and dates follow it. */
    timeZone: v.optional(v.string()),
    /**
     * Month-end report: the month's invoices and where each goes in the
     * download. The files stay in R2; the browser fetches them by signed link
     * and packs them with the report (dataExports.invoiceFiles).
     */
    invoiceFiles: v.optional(v.array(v.object({ invoiceId: v.id("invoices"), path: v.string() }))),
    status: exportJobStatus,
    fileName: v.string(),
    /** The finished file in R2 (`t/<tenantId>/export/...`, encrypted by the Worker). */
    fileKey: v.optional(v.string()),
    /** Legacy: files written to Convex storage before exports moved to R2. Expire with the job. */
    storageId: v.optional(v.id("_storage")),
    rowCount: v.optional(v.number()),
    byteSize: v.optional(v.number()),
    /** True when the file stopped at EXPORT_MAX_ROWS. */
    truncated: v.optional(v.boolean()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    expiresAt: v.number(),
  })
    .index("by_company_user_created", ["tenantId", "requestedByUserId", "createdAt"])
    .index("by_expires", ["expiresAt"]),

  /**
   * A scheduled report (#71): an export that runs as its owner on a weekly or
   * monthly cadence. Each run is an ordinary `exportJobs` row in the owner's
   * recent exports; the owner gets an inbox notice (and an email when chosen).
   * A run is skipped, and the schedule paused, when the owner can no longer
   * export the module.
   */
  reportSchedules: defineTable({
    tenantId: v.id("tenants"),
    ownerUserId: v.id("users"),
    name: v.string(),
    kind: exportKind,
    format: exportFormat,
    includeArchived: v.boolean(),
    assetStatus: v.optional(assetStatus),
    frequency: reportFrequency,
    dayOfWeek: v.optional(v.number()),
    dayOfMonth: v.optional(v.number()),
    hourUtc: v.number(),
    /** Email the owner a link when the file is ready, besides the inbox notice. */
    emailOwner: v.boolean(),
    enabled: v.boolean(),
    nextRunAt: v.number(),
    lastRunAt: v.optional(v.number()),
    lastJobId: v.optional(v.id("exportJobs")),
    lastStatus: v.optional(v.union(v.literal("ready"), v.literal("failed"), v.literal("skipped"))),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_owner", ["tenantId", "ownerUserId"])
    .index("by_company", ["tenantId"])
    .index("by_enabled_next", ["enabled", "nextRunAt"]),

  importRuns: defineTable({
    tenantId: v.id("tenants"),
    kind: v.union(v.literal("assets"), v.literal("stock")),
    fileName: v.optional(v.string()),
    actorUserId: v.id("users"),
    rowCount: v.number(),
    createdCount: v.number(),
    updatedCount: v.number(),
    unchangedCount: v.number(),
    createdAt: v.number(),
  }).index("by_company_and_created", ["tenantId", "createdAt"]),

  custodyAssignments: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    /**
     * Account holder. Unset when the assignee is a directory person with no
     * Nidus login (#65); linking their first sign-in fills it in.
     */
    assigneeId: v.optional(v.id("users")),
    /** Directory person, when the assignee was picked from the directory. */
    assigneePersonId: v.optional(v.id("directoryPeople")),
    /** Location holder, when the asset was assigned to a place. No acknowledgment applies. */
    assigneeLocationId: v.optional(v.id("locations")),
    assignedByUserId: v.id("users"),
    status: custodyStatus,
    assignedAt: v.number(),
    returnedAt: v.optional(v.number()),
    returnCondition: v.optional(assetCondition),
    locationId: v.optional(v.id("locations")),
    suggestedFromIntune: v.boolean(),
    /** Set when the assignee signs. Custody can be active before this exists. */
    acknowledgedAt: v.optional(v.number()),
    /** Set by offboarding. Does not return or archive the asset. */
    returnRequestedAt: v.optional(v.number()),
    notes: v.optional(v.string()),
  })
    .index("by_asset", ["assetId"])
    .index("by_assignee", ["assigneeId"])
    .index("by_company_asset_status", ["tenantId", "assetId", "status"])
    .index("by_user_status", ["tenantId", "assigneeId", "status", "returnedAt"])
    .index("by_person_status", ["tenantId", "assigneePersonId", "status", "returnedAt"])
    .index("by_company_and_assignee", ["tenantId", "assigneeId"])
    .index("by_company_and_assignee_person", ["tenantId", "assigneePersonId"])
    .index("by_company_and_status", ["tenantId", "status"])
    .index("by_status", ["status"]),

  /**
   * Future asset handoffs (#154). While `status === "scheduled"`, the asset's
   * `scheduledCheckoutId` points here so nobody else can assign, dispose, or
   * kit-checkout it. On `startDay` (in the company's time zone), the cron
   * creates a real `custodyAssignments` row and clears the hold.
   */
  scheduledCheckouts: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    assigneeId: v.optional(v.id("users")),
    assigneePersonId: v.optional(v.id("directoryPeople")),
    assigneeLocationId: v.optional(v.id("locations")),
    /** Calendar date (`YYYY-MM-DD`) in the company's time zone. */
    startDay: v.string(),
    /** UTC ms when `startDay` begins in the company's time zone. */
    dueAt: v.number(),
    requestReceipt: v.optional(v.boolean()),
    notes: v.optional(v.string()),
    checklistId: v.optional(v.id("lifecycleChecklists")),
    status: scheduledCheckoutStatus,
    scheduledByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    completedByUserId: v.optional(v.id("users")),
    assignmentId: v.optional(v.id("custodyAssignments")),
    receiptId: v.optional(v.id("staffReceipts")),
    cancelledAt: v.optional(v.number()),
    cancelledByUserId: v.optional(v.id("users")),
    failureReason: v.optional(v.string()),
  })
    .index("by_asset", ["assetId"])
    .index("by_asset_and_status", ["assetId", "status"])
    .index("by_company_and_status", ["tenantId", "status", "startDay"])
    .index("by_company_and_assignee", ["tenantId", "assigneeId", "status"])
    .index("by_company_and_assignee_person", ["tenantId", "assigneePersonId", "status"])
    .index("by_checklist", ["checklistId", "status"])
    .index("by_status_and_due", ["status", "dueAt"]),

  acknowledgments: defineTable({
    tenantId: v.id("tenants"),
    custodyAssignmentId: v.id("custodyAssignments"),
    userId: v.id("users"),
    status: acknowledgmentStatus,
    requestedAt: v.number(),
    signedAt: v.optional(v.number()),
    signatureFormat: v.optional(v.string()),
    signaturePayload: v.optional(v.string()),
    acknowledgmentTextVersion: v.optional(v.string()),
    emailDelivery: v.optional(emailDeliveryStatus),
    /** Provider id. Present only after a real send succeeds. */
    emailMessageId: v.optional(v.string()),
  })
    .index("by_assignment", ["custodyAssignmentId"])
    .index("by_user", ["userId"])
    .index("by_company_user_status", ["tenantId", "userId", "status"])
    .index("by_company_and_status", ["tenantId", "status"])
    .index("by_status", ["status"]),

  /**
   * A staff receipt (#74): the named recipient signs for a list of assets and
   * issued stock. `linesJson` is frozen when the receipt is requested.
   * `contentHash` is SHA-256 over the canonical content; `signatureHash`
   * chains the signature onto it. Recomputing both is the tamper check.
   * Rows are never deleted or edited after signing, except the status moving
   * to `revoked` or `superseded`.
   */
  staffReceipts: defineTable({
    tenantId: v.id("tenants"),
    /** Unset means "handoff" (equipment issued to staff). "sale" is an asset buyout/sale receipt (#151). */
    kind: v.optional(receiptKind),
    /** For "sale" receipts: the disposal record this sale receipt belongs to. */
    disposalId: v.optional(v.id("assetDisposals")),
    /**
     * The only person who can sign: an account holder, a directory person, or
     * both. A directory-only person or outside buyer signs from the emailed link
     * or in person on IT's device.
     */
    recipientUserId: v.optional(v.id("users")),
    recipientPersonId: v.optional(v.id("directoryPeople")),
    recipientName: v.string(),
    recipientEmail: v.optional(v.string()),
    status: receiptStatus,
    linesJson: v.string(),
    lineCount: v.number(),
    textVersion: v.string(),
    note: v.optional(v.string()),
    requestedByUserId: v.id("users"),
    requestedAt: v.number(),
    contentHash: v.string(),
    signedAt: v.optional(v.number()),
    signatureFormat: v.optional(v.string()),
    signaturePayload: v.optional(v.string()),
    signatureHash: v.optional(v.string()),
    /** How the recipient proved who they are when signing. */
    signedVia: v.optional(receiptSignedVia),
    /** The address the signing link went to, when signed from the email. */
    signedEmail: v.optional(v.string()),
    /**
     * Signed in person on this IT person's device (`signedVia: "in_person"`).
     * They were signed in, handed the device over, and are the witness.
     */
    witnessedByUserId: v.optional(v.id("users")),
    /**
     * Created to be signed on IT's device right away: the signing link is not
     * emailed (IT can still send it later with "Email signing link").
     */
    inPersonRequested: v.optional(v.boolean()),
    /** The signed copy (PDF) emailed to the recipient after signing. */
    signedCopyTo: v.optional(v.string()),
    signedCopyDelivery: v.optional(emailDeliveryStatus),
    signedCopySentAt: v.optional(v.number()),
    /** Extra copies of the signed PDF sent to an address someone chose, newest last (at most 25). */
    extraCopies: v.optional(
      v.array(
        v.object({
          to: v.string(),
          name: v.optional(v.string()),
          requestedAt: v.number(),
          byUserId: v.id("users"),
          delivery: emailDeliveryStatus,
        }),
      ),
    ),
    /**
     * Emailed signing link. Only the SHA-256 of the token is stored; the
     * token itself exists only in the email. A resend replaces it.
     */
    linkTokenHash: v.optional(v.string()),
    linkExpiresAt: v.optional(v.number()),
    emailedTo: v.optional(v.string()),
    emailedAt: v.optional(v.number()),
    emailDelivery: v.optional(emailDeliveryStatus),
    emailMessageId: v.optional(v.string()),
    declinedAt: v.optional(v.number()),
    declineReason: v.optional(v.string()),
    revokedAt: v.optional(v.number()),
    revokedByUserId: v.optional(v.id("users")),
    revokeReason: v.optional(v.string()),
    supersedesReceiptId: v.optional(v.id("staffReceipts")),
    supersededByReceiptId: v.optional(v.id("staffReceipts")),
    /**
     * Frozen custom printable receipt wording captured at request time (#155).
     * Unset when the company used default wording so existing receipts keep
     * identical content hashes. `{{reference}}` is resolved from `contentHash`
     * at display/print/PDF time.
     */
    customTitle: v.optional(v.string()),
    customIntro: v.optional(v.string()),
    customStatement: v.optional(v.string()),
    customFooter: v.optional(v.string()),
  })
    .index("by_company_and_requested", ["tenantId", "requestedAt"])
    .index("by_company_status_requested", ["tenantId", "status", "requestedAt"])
    .index("by_company_recipient_requested", ["tenantId", "recipientUserId", "requestedAt"])
    .index("by_company_recipient_status", ["tenantId", "recipientUserId", "status"])
    .index("by_company_person_requested", ["tenantId", "recipientPersonId", "requestedAt"])
    .index("by_company_person_status", ["tenantId", "recipientPersonId", "status"])
    .index("by_company_and_disposal", ["tenantId", "disposalId"])
    .index("by_link_token_hash", ["linkTokenHash"]),

  /** Per-company editable email and printable receipt templates (#155). */
  handoffTemplates: defineTable({
    tenantId: v.id("tenants"),
    kind: handoffTemplateKind,
    subject: v.optional(v.string()),
    heading: v.optional(v.string()),
    body: v.optional(v.string()),
    title: v.optional(v.string()),
    intro: v.optional(v.string()),
    statement: v.optional(v.string()),
    footer: v.optional(v.string()),
    updatedAt: v.number(),
    updatedByUserId: v.optional(v.id("users")),
  })
    .index("by_company", ["tenantId"])
    .index("by_company_and_kind", ["tenantId", "kind"]),

  // Publish all three Graph feeds together by swapping the current snapshot ID.
  saasSettings: defineTable({
    tenantId: v.id("tenants"), directoryId: v.string(), enabled: v.boolean(),
    running: v.optional(v.string()), startedAt: v.number(), error: v.optional(v.string()),
    snapshot: v.optional(v.string()), asOf: v.optional(v.number()), count: v.optional(v.number()),
  }).index("by_company", ["tenantId"]).index("by_enabled", ["enabled"]),
  saasApps: defineTable({
    tenantId: v.id("tenants"), snapshot: v.string(), ...saasApp,
  }).index("by_snapshot", ["tenantId", "snapshot", "name"])
    .index("by_app", ["tenantId", "snapshot", "appId"]),
  saasActivity: defineTable({
    tenantId: v.id("tenants"), snapshot: v.string(), ...saasActivity,
  }).index("by_app", ["tenantId", "snapshot", "appId"]),
  saasReviews: defineTable({
    tenantId: v.id("tenants"), directoryId: v.string(), appId: v.string(),
    licenseId: v.optional(v.id("softwareLicenses")), unapproved: v.boolean(),
  }).index("by_app", ["tenantId", "directoryId", "appId"])
    .index("by_license", ["tenantId", "directoryId", "licenseId"]),

  /**
   * AI-assisted SaaS overlap and potential savings review (#215). Stores an
   * anonymized company snapshot (licenses, linked Entra apps, seat counts,
   * activity freshness) before calling the AI provider, plus per-suggestion
   * manual review dispositions/notes preserved across retries and failures.
   */
  saasSavingsRuns: defineTable({
    tenantId: v.id("tenants"),
    status: v.union(v.literal("running"), v.literal("ready"), v.literal("failed")),
    /** e.g. "anthropic:claude-opus-5-5", recorded when the run starts. */
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    snapshotJson: v.string(),
    resultJson: v.optional(v.string()),
    manualNotes: v.optional(v.string()),
    reviewsJson: v.optional(v.string()),
    requestedByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company_created", ["tenantId", "createdAt"]),

  discoveryCandidates: defineTable({
    tenantId: v.id("tenants"),
    source: externalSource,
    externalId: v.string(),
    scannerId: v.optional(v.id("networkScanners")),
    defaultLocationId: v.optional(v.id("locations")),
    serialNormalized: v.optional(v.string()),
    proposedAssetId: v.optional(v.id("assets")),
    status: discoveryStatus,
    conflictFlags: v.array(v.string()),
    payloadJson: v.string(),
    displayName: v.optional(v.string()),
    manufacturer: v.optional(v.string()),
    model: v.optional(v.string()),
    serialRaw: v.optional(v.string()),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    absentSince: v.optional(v.number()),
    /**
     * Set when the official asset this device was linked to (or proposed
     * for) was permanently deleted. The device goes back to review, and
     * auto-approve skips it until a person decides again. See DECISIONS.md.
     */
    requiresReview: v.optional(v.boolean()),
    assetDeletedAt: v.optional(v.number()),
  })
    .index("by_company_source_external", ["tenantId", "source", "externalId"])
    .index("by_company_and_status", ["tenantId", "status"])
    .index("by_company_and_serial", ["tenantId", "serialNormalized"]),

  discoveryApprovals: defineTable({
    tenantId: v.id("tenants"),
    candidateId: v.id("discoveryCandidates"),
    decision: discoveryDecision,
    /** Omitted when a platform tenet created the asset without a person. */
    decidedByUserId: v.optional(v.id("users")),
    decidedAt: v.number(),
    notes: v.optional(v.string()),
    resultingAssetId: v.optional(v.id("assets")),
  })
    .index("by_candidate", ["candidateId"])
    .index("by_company", ["tenantId"]),

  tickets: defineTable({
    tenantId: v.id("tenants"),
    /** Ticketing provider (#152). Unset means "freshdesk" (legacy rows). */
    provider: v.optional(ticketingProvider),
    freshdeskTicketId: v.string(),
    subject: v.string(),
    status: v.string(),
    /** Optional preventive maintenance schedule that generated this record. */
    scheduleId: v.optional(v.id("maintenanceSchedules")),
    openedAt: v.number(),
    url: v.optional(v.string()),
    requesterEmail: v.optional(v.string()),
    origin: ticketOrigin,
    classification: ticketClassification,
    classifiedAt: v.optional(v.number()),
    classifiedByUserId: v.optional(v.id("users")),
    /** Tags read from the ticket. Unmatched tags never create an asset. */
    assetTagsSeen: v.array(v.string()),
    descriptionExcerpt: v.optional(v.string()),
    rawJson: v.optional(v.string()),
  })
    .index("by_company_and_freshdesk", ["tenantId", "freshdeskTicketId"])
    .index("by_company_provider_ticket", ["tenantId", "provider", "freshdeskTicketId"])
    .index("by_company_and_opened", ["tenantId", "openedAt"])
    .index("by_opened_at", ["openedAt"]),

  ticketAssetLinks: defineTable({
    tenantId: v.id("tenants"),
    ticketId: v.id("tickets"),
    assetId: v.id("assets"),
    linkSource: ticketLinkSource,
    /** Copied from the ticket so the 90-day window can use this index. */
    /** Optional preventive maintenance schedule that generated this record. */
    scheduleId: v.optional(v.id("maintenanceSchedules")),
    openedAt: v.number(),
    qualifying: v.boolean(),
    linkedAt: v.number(),
    linkedByUserId: v.optional(v.id("users")),
  })
    .index("by_ticket", ["ticketId"])
    .index("by_asset", ["assetId"])
    .index("by_company_ticket_asset", ["tenantId", "ticketId", "assetId"])
    .index("by_company_asset_opened", ["tenantId", "assetId", "openedAt"]),

  reliabilityReviews: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    windowStart: v.number(),
    windowEnd: v.number(),
    qualifyingTicketCount: v.number(),
    recurringIncidentCount: v.optional(v.number()),
    status: reliabilityStatus,
    /** Optional preventive maintenance schedule that generated this record. */
    scheduleId: v.optional(v.id("maintenanceSchedules")),
    openedAt: v.number(),
    resolvedAt: v.optional(v.number()),
  })
    .index("by_asset", ["assetId"])
    .index("by_company_and_asset", ["tenantId", "assetId"])
    .index("by_company_and_status", ["tenantId", "status"]),

  notifications: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    channel: notificationChannel,
    severity: notificationSeverity,
    title: v.string(),
    body: v.string(),
    href: v.optional(v.string()),
    isRead: v.boolean(),
    readAt: v.optional(v.number()),
    /** Hidden from the inbox. Per user, like read state. */
    dismissedAt: v.optional(v.number()),
    digestKey: v.optional(v.string()),
    ruleKey: v.optional(v.string()),
    includedInDigestAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_company_user_read", ["tenantId", "userId", "isRead"])
    .index("by_company_user_digest", ["tenantId", "userId", "digestKey"])
    .index("by_company_user_created", ["tenantId", "userId", "createdAt"])
    .index("by_created", ["createdAt"]),

  notificationDeliveries: defineTable({
    tenantId: v.id("tenants"),
    notificationId: v.id("notifications"),
    userId: v.id("users"),
    channel: outboundChannel,
    status: deliveryStatus,
    detail: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_notification", ["notificationId"])
    .index("by_company_and_user", ["tenantId", "userId"])
    .index("by_company_channel_status", ["tenantId", "channel", "status"]),

  /** A person's own alert settings (Profile → Notifications). No row = defaults. */
  notificationPreferences: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    digest: v.boolean(),
    email: v.boolean(),
    push: v.boolean(),
    mutedRules: v.array(alertRuleKey),
    /** Trial and free-grant ending reminders (owners). Missing = on. */
    billingEmails: v.optional(v.boolean()),
    updatedAt: v.number(),
  }).index("by_user", ["userId"])
    .index("by_tenant", ["tenantId"]),

  alertRules: defineTable({
    tenantId: v.id("tenants"),
    key: alertRuleKey,
    enabled: v.boolean(),
    severity: notificationSeverity,
    email: v.boolean(),
    teams: v.boolean(),
    slack: v.optional(v.boolean()),
    push: v.boolean(),
    updatedByUserId: v.optional(v.id("users")),
    updatedAt: v.number(),
  })
    .index("by_company", ["tenantId"])
    .index("by_company_and_key", ["tenantId", "key"]),

  savedReports: defineTable({
    tenantId: v.id("tenants"),
    ownerUserId: v.id("users"),
    name: v.string(),
    family: reportFamily,
    filtersJson: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company_and_owner", ["tenantId", "ownerUserId"]),

  dashboardLayouts: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    hiddenCardKeys: v.array(v.string()),
    updatedAt: v.number(),
  }).index("by_company_and_user", ["tenantId", "userId"]),

  recoveryChecks: defineTable({
    tenantId: v.id("tenants"),
    checkedAt: v.number(),
    actorUserId: v.id("users"),
    rpoHours: v.number(),
    rtoHours: v.number(),
    activeAssets: v.number(),
    archivedAssets: v.number(),
    attachmentCount: v.number(),
    attachmentsMissingStorage: v.number(),
    latestAuditAt: v.optional(v.number()),
    posture: v.union(v.literal("within_rpo"), v.literal("gap"), v.literal("no_activity")),
    notes: v.string(),
  }).index("by_company_and_checked", ["tenantId", "checkedAt"]),

  /**
   * Company-scoped email/password credentials for non-SSO sign-in. One row
   * per company user. The same email may exist in another company as a
   * separate row/user. Password hash is write-only; queries must not return it.
   * A global Better Auth credential account cannot provide this isolation
   * (one Better Auth user per email deployment-wide), so the hash lives here
   * and sign-in exchanges it for a Better Auth session (lib/companySignInPlugin).
   */
  companyCredentials: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    email: v.string(),
    passwordHash: v.string(),
    passwordSetAt: v.number(),
    /**
     * Set when the password is an operator-issued temporary one. Every
     * company function refuses this user until they choose a new password.
     */
    mustChangePassword: v.optional(v.boolean()),
    /**
     * Authenticator-app second factor for password sign-in. The secret is
     * write-only: queries must not return it. `totpEnrolledAt` absent means a
     * started but unconfirmed enrollment (or none), so sign-in does not ask.
     */
    totpSecret: v.optional(v.string()),
    totpEnrolledAt: v.optional(v.number()),
    /** Last accepted TOTP time-step counter. A code at or below it is a replay. */
    totpLastCounter: v.optional(v.number()),
    /** SHA-256 hashes of unused one-time recovery codes. Write-only. */
    recoveryCodeHashes: v.optional(v.array(v.string())),
    /**
     * Set when the person proved they read this address (accepted an invite,
     * finished a reset, or clicked a confirmation link). Password reset links
     * are only sent to confirmed addresses. Cleared if the email changes.
     */
    emailVerifiedAt: v.optional(v.number()),
    /** True while the account exists but its owner has not set a password from the invite link. */
    invitePending: v.optional(v.boolean()),
    disabledAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_email", ["tenantId", "email"])
    .index("by_user", ["userId"])
    .index("by_company", ["tenantId"]),

  /**
   * Passkeys for company password users (not Entra users, not operators).
   * Public COSE key only; queries must not return `publicKeyCose`. A passkey
   * signs in only on its own company, and replaces password plus code.
   */
  companyPasskeys: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    credentialId: v.string(),
    publicKeyCose: v.string(),
    algorithm: v.union(v.literal("ES256"), v.literal("RS256")),
    signCount: v.number(),
    nickname: v.string(),
    aaguid: v.string(),
    backedUp: v.boolean(),
    discoverable: v.optional(v.boolean()),
    transports: v.optional(v.array(v.string())),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
  })
    .index("by_credential_id", ["credentialId"])
    .index("by_user", ["userId"])
    .index("by_tenant", ["tenantId"]),

  /**
   * Bug reports from anyone signed in to a company, to the platform operators.
   * The reporter sees their own; company admins see the company's. Context
   * (page, browser, recent error codes) is captured with the report. The
   * optional screenshot is an R2 `photo` key owned by the company.
   */
  bugReports: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    title: v.string(),
    details: v.string(),
    expected: v.optional(v.string()),
    errorCodes: v.array(v.string()),
    path: v.optional(v.string()),
    userAgent: v.optional(v.string()),
    screenshotKey: v.optional(v.string()),
    status: v.union(v.literal("new"), v.literal("investigating"), v.literal("fixed"), v.literal("closed")),
    /** Shown to the reporter and the company's admins. */
    operatorNote: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_created", ["createdAt"])
    .index("by_tenant_and_created", ["tenantId", "createdAt"])
    .index("by_user_and_created", ["userId", "createdAt"]),

  /**
   * Product feature requests from company admins to the platform operators.
   * Global (not per company): a similar request from another company becomes
   * a vote on the same row. Other companies only ever see the title, status,
   * vote count and the operator's note; each company's own wording stays in
   * its vote's `note`. `description` is the first company's wording.
   */
  featureRequests: defineTable({
    title: v.string(),
    description: v.string(),
    /** Stemmed title and description words for the search index. */
    searchText: v.string(),
    status: v.union(
      v.literal("open"),
      v.literal("planned"),
      v.literal("in_progress"),
      v.literal("shipped"),
      v.literal("declined"),
      v.literal("merged"),
    ),
    /** Number of companies voting (one vote per company). */
    voteCount: v.number(),
    createdByTenantId: v.id("tenants"),
    createdByUserId: v.id("users"),
    /** Shown to every voting company, e.g. "Planned for March". */
    operatorNote: v.optional(v.string()),
    mergedIntoId: v.optional(v.id("featureRequests")),
    createdAt: v.number(),
    updatedAt: v.number(),
    lastVotedAt: v.number(),
  })
    .index("by_last_voted", ["lastVotedAt"])
    .index("by_creator_company_and_created", ["createdByTenantId", "createdAt"])
    .searchIndex("search_text", { searchField: "searchText", filterFields: ["status"] }),

  /** One row per company per request. `note` is that company's own wording. */
  featureRequestVotes: defineTable({
    requestId: v.id("featureRequests"),
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    note: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_request", ["requestId"])
    .index("by_company", ["tenantId"])
    .index("by_request_and_company", ["requestId", "tenantId"]),

  companyPasskeyChallenges: defineTable({
    challenge: v.string(),
    purpose: v.union(v.literal("register"), v.literal("authenticate")),
    /** Registration only: the signed-in user the passkey is being added for. */
    userId: v.optional(v.id("users")),
    rpId: v.string(),
    origin: v.string(),
    expiresAt: v.number(),
  }).index("by_challenge", ["challenge"]),

  /**
   * Platform operators are not tenant users and do not receive company grants.
   * The TOTP secret is write-only. Queries must not return it.
   */
  platformOperators: defineTable({
    email: v.string(),
    displayName: v.string(),
    betterAuthUserId: v.optional(v.string()),
    totpSecret: v.optional(v.string()),
    totpEnrolled: v.boolean(),
    /** Last TOTP check on any session. Informational: the console gate reads `operatorSessionFactors`. */
    totpVerifiedAt: v.optional(v.number()),
    /** Last passkey assertion on any session. Informational, like `totpVerifiedAt`. */
    passkeyVerifiedAt: v.optional(v.number()),
    /** Last accepted TOTP time-step counter. A code at or below it is a replay. */
    totpLastCounter: v.optional(v.number()),
    disabledAt: v.optional(v.number()),
    /**
     * PBKDF2 hash of a one-time setup code. Present until the invited operator
     * sets a password. Queries must not return it.
     */
    setupCodeHash: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_email", ["email"])
    .index("by_better_auth_user", ["betterAuthUserId"]),

  /**
   * Second factor satisfied on one Better Auth session (the JWT `sessionId`).
   * The console gate trusts only this row, so a code entered on one device
   * does not unlock another session for the same operator.
   */
  operatorSessionFactors: defineTable({
    operatorId: v.id("platformOperators"),
    sessionId: v.string(),
    method: v.union(v.literal("totp"), v.literal("passkey")),
    verifiedAt: v.number(),
  })
    .index("by_session", ["sessionId"])
    .index("by_operator", ["operatorId"]),

  /**
   * Public COSE key only. Queries that serve the console must not return
   * `publicKeyCose`. WebAuthn has no private key on the server.
   */
  platformPasskeys: defineTable({
    operatorId: v.id("platformOperators"),
    credentialId: v.string(),
    publicKeyCose: v.string(),
    algorithm: v.union(v.literal("ES256"), v.literal("RS256")),
    signCount: v.number(),
    nickname: v.string(),
    aaguid: v.string(),
    backedUp: v.boolean(),
    discoverable: v.optional(v.boolean()),
    transports: v.optional(v.array(v.string())),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
  })
    .index("by_credential_id", ["credentialId"])
    .index("by_operator", ["operatorId"]),

  platformPasskeyChallenges: defineTable({
    challenge: v.string(),
    purpose: v.union(v.literal("register"), v.literal("authenticate")),
    operatorId: v.optional(v.id("platformOperators")),
    rpId: v.string(),
    origin: v.string(),
    expiresAt: v.number(),
  }).index("by_challenge", ["challenge"]),

  /**
   * Break-glass email, password, and TOTP for the company owner only.
   * One row per company. The password hash and TOTP secret are write-only.
   * Queries that serve the admin UI must not return them.
   */
  ownerRecovery: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    email: v.string(),
    passwordHash: v.optional(v.string()),
    passwordSetAt: v.optional(v.number()),
    totpSecret: v.optional(v.string()),
    totpEnrolled: v.boolean(),
    totpVerifiedAt: v.optional(v.number()),
    /** Last accepted TOTP time-step counter. A code at or below it is a replay. */
    totpLastCounter: v.optional(v.number()),
    disabledAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company", ["tenantId"])
    .index("by_user", ["userId"]),

  /**
   * Sliding failure stamps for owner recovery and platform TOTP.
   * The key is a company+email, a client IP, or an operator id. Stamps older
   * than the window are ignored, so this cannot be a permanent lock.
   */
  /**
   * Public contact form submissions from the marketing site. Stored before any
   * email is attempted so a message is never lost. No IP or device data.
   */
  contactSubmissions: defineTable({
    name: v.string(),
    email: v.string(),
    company: v.string(),
    teamSize: v.string(),
    message: v.string(),
    ssoInterest: v.boolean(),
    createdAt: v.number(),
    emailStatus: v.union(v.literal("pending"), v.literal("sent"), v.literal("failed")),
    emailError: v.optional(v.string()),
    /** Random one-time token that lets the web Worker report delivery for this row only. */
    deliveryToken: v.optional(v.string()),
  })
    .index("by_created", ["createdAt"])
    .index("by_email_and_created", ["email", "createdAt"]),

  /**
   * Feedback from visitors leaving the public demo (`demo.nidus.sh`). Not tied
   * to the demo company, so the nightly demo reset keeps it. The email is what
   * the visitor typed; it is not verified.
   */
  demoFeedback: defineTable({
    email: v.string(),
    thoughts: v.string(),
    wish: v.string(),
    /** The page they were on when they left. */
    path: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_created", ["createdAt"])
    .index("by_email_and_created", ["email", "createdAt"]),

  authAttemptWindows: defineTable({
    key: v.string(),
    failures: v.array(v.number()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  /**
   * One-time emailed links: password reset, invite (set first password) and
   * email confirmation. Only the SHA-256 of the token is stored; the token
   * itself exists in the email and in the action that sent it. `tokenHash`
   * is empty until the delivery action generates the token.
   */
  emailTokens: defineTable({
    purpose: v.union(
      v.literal("company_password_reset"),
      v.literal("company_invite"),
      v.literal("company_email_verify"),
      v.literal("operator_password_reset"),
      v.literal("operator_invite"),
    ),
    tokenHash: v.string(),
    email: v.string(),
    tenantId: v.optional(v.id("tenants")),
    userId: v.optional(v.id("users")),
    operatorId: v.optional(v.id("platformOperators")),
    /** Display name of whoever sent an invite, for the email copy only. */
    invitedBy: v.optional(v.string()),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    /** Set when a newer link of the same purpose replaced this one. */
    revokedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_token_hash", ["tokenHash"])
    .index("by_user_and_purpose", ["userId", "purpose"])
    .index("by_operator_and_purpose", ["operatorId", "purpose"])
    .index("by_expires", ["expiresAt"])
    .index("by_tenant", ["tenantId"]),

  /**
   * A company signup waiting for its email confirmation (#99, signup.ts).
   * The company does not exist until the link is used; then `tenantId` is
   * set. Only the SHA-256 of the token is stored, and `tokenHash` is empty
   * until the delivery action makes the token. Old rows are pruned daily.
   */
  signupRequests: defineTable({
    tokenHash: v.string(),
    name: v.string(),
    slug: v.string(),
    ownerName: v.string(),
    email: v.string(),
    /** PBKDF2 hash of the owner's password; the plaintext never reaches a Convex function. */
    passwordHash: v.string(),
    plan: v.union(
      v.object({ kind: v.literal("trial") }),
      v.object({ kind: v.literal("free") }),
      v.object({
        kind: v.literal("paid"),
        plan: v.union(v.literal("starter"), v.literal("team"), v.literal("business")),
        interval: v.union(v.literal("month"), v.literal("year")),
      }),
    ),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    /** Set when a newer request for the same email replaced this one. */
    revokedAt: v.optional(v.number()),
    tenantId: v.optional(v.id("tenants")),
    /** Started in the iOS/Mac app (#100): the emailed link opens the app (`/start/confirm?app=1`). */
    client: v.optional(v.literal("ios")),
    createdAt: v.number(),
  })
    .index("by_token_hash", ["tokenHash"])
    .index("by_email", ["email"])
    .index("by_created", ["createdAt"])
    .index("by_tenant", ["tenantId"]),

  /** Outbound email log: what was sent, to whom, and the provider id. Never the body. */
  emailLog: defineTable({
    category: v.string(),
    to: v.string(),
    tenantId: v.optional(v.id("tenants")),
    status: v.union(v.literal("sent"), v.literal("skipped"), v.literal("failed")),
    reason: v.optional(v.string()),
    providerId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_created", ["createdAt"])
    .index("by_tenant_and_created", ["tenantId", "createdAt"]),

  /** Singleton `global` row. Absent means every tenet uses the safe default. */
  platformSettings: defineTable({
    key: v.literal("global"),
    settingsJson: v.string(),
    /** Nonprofit discount for companies without their own (#97). Unset means NONPROFIT_DEFAULT_PERCENT. */
    nonprofitDiscountPercent: v.optional(v.number()),
    /** App Store product page for the iPhone and iPad app (apps.apple.com only). Unset hides the badge. */
    appStoreUrl: v.optional(v.string()),
    /** Microsoft Store product page for the Windows app (apps.microsoft.com only). Unset shows direct installers only. */
    microsoftStoreUrl: v.optional(v.string()),
    /** Shows the Windows app on the Get apps page and marketing site. Unset or false hides it. */
    windowsDownloadsEnabled: v.optional(v.boolean()),
    /** Shows the Mac app on Get apps. Unset or true shows it; false hides it. */
    macDownloadsEnabled: v.optional(v.boolean()),
    /** Shows the Linux app on Get apps. Unset or false hides it. */
    linuxDownloadsEnabled: v.optional(v.boolean()),
    /** Shows the Android APK on Get apps. Unset or true shows it; false hides it. */
    androidDownloadsEnabled: v.optional(v.boolean()),
    /** Shows the Google Play closed beta signup steps on the Android card instead of the plain APK download. Unset or false hides them. */
    androidPlayBetaEnabled: v.optional(v.boolean()),
    /** Master switch for every desktop download (Mac, Windows, Linux) on Get apps. Unset or true shows them; false pauses all of them. */
    desktopDownloadsEnabled: v.optional(v.boolean()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  /**
   * A Mac, Windows or Linux app the operator published (appDownloads.ts). An
   * uploaded installer lives in R2 under the platform prefix; a linked release
   * (externalUrl) points at a file hosted elsewhere, such as a GitHub release.
   * Every publish is kept as history, and the newest row per platform is the
   * current download.
   */
  appReleases: defineTable({
    platform: v.union(v.literal("mac"), v.literal("windows"), v.literal("linux"), v.literal("android")),
    arch: v.optional(v.union(v.literal("x64"), v.literal("arm64"))),
    version: v.string(),
    fileKey: v.optional(v.string()),
    fileName: v.string(),
    size: v.optional(v.number()),
    sha256: v.optional(v.string()),
    contentType: v.optional(v.string()),
    externalUrl: v.optional(v.string()),
    notes: v.optional(v.string()),
    publishedAt: v.number(),
    publishedBy: v.string(),
  })
    .index("by_platform", ["platform", "publishedAt"])
    .index("by_platform_arch", ["platform", "arch", "publishedAt"]),

  /**
   * A company's plan and subscription (#97). No row means a legacy company
   * from before plans: unlimited, with the access it already had, until an
   * operator moves it onto a plan. Payments are a later issue; until then an
   * operator sets this from the console.
   */
  companyBilling: defineTable({
    tenantId: v.id("tenants"),
    plan: planKey,
    interval: billingInterval,
    /** Paid add-ons. Business and above include all of them anyway. */
    addons: v.array(addonKey),
    status: billingStatus,
    trialEndsAt: v.optional(v.number()),
    /** End of the current paid term; the next renewal is priced at this time. */
    currentPeriodEnd: v.optional(v.number()),
    /** Enterprise only. Unset means no cap. */
    customAssetCap: v.optional(v.number()),
    customUserCap: v.optional(v.number()),
    /** Last recount of active assets and users (cron, and after creates near the cap). */
    assetCount: v.optional(v.number()),
    userCount: v.optional(v.number()),
    usageCheckedAt: v.optional(v.number()),
    /** When active assets first went over the cap; cleared once back under. Starts the 30-day allowance. */
    capReachedAt: v.optional(v.number()),
    /** Nonprofit pricing, set only by an operator after support checked eligibility. */
    nonprofit: v.optional(
      v.object({
        /** Unset means the platform default. */
        percent: v.optional(v.number()),
        expiresAt: v.optional(v.number()),
        /** Internal: registration number, how it was verified. Never shown to the company. */
        note: v.string(),
        setAt: v.number(),
        setByOperatorId: v.id("platformOperators"),
      }),
    ),
    updatedByOperatorId: v.optional(v.id("platformOperators")),
    /**
     * Stripe (#98). Once a subscription exists, Stripe is the source of truth
     * for plan, interval, add-ons, status and dates: every webhook refetches
     * the subscription and writes it here (`stripe.ts`).
     */
    stripeCustomerId: v.optional(v.string()),
    stripeSubscriptionId: v.optional(v.string()),
    /** Stripe's own status (`incomplete`, `unpaid`, …), kept for the console. */
    stripeStatus: v.optional(v.string()),
    /** Canceled in the portal; access lasts until `currentPeriodEnd`. */
    cancelAtPeriodEnd: v.optional(v.boolean()),
    stripeSyncedAt: v.optional(v.number()),
    /** What Nidus last sent Stripe, so the daily reconcile only calls when something changed. */
    stripeCouponPercent: v.optional(v.number()),
    stripeTaxExempt: v.optional(v.string()),
    /** The owner was emailed that a trial with no payment set up ends soon. */
    trialReminderSentAt: v.optional(v.number()),
    /**
     * Set up by support only (#98): an operator records the certificate after
     * checking it outside Nidus. The certificate file is in R2 (purpose `tax`).
     * Removal or expiry clears this and sets the Stripe customer back to `none`.
     */
    taxExempt: v.optional(
      v.object({
        kind: taxExemptKind,
        certificateNumber: v.string(),
        /** State, province or country that issued it. */
        region: v.string(),
        expiresAt: v.optional(v.number()),
        fileKey: v.optional(v.string()),
        fileContentType: v.optional(v.string()),
        fileName: v.optional(v.string()),
        setAt: v.number(),
        setByOperatorId: v.id("platformOperators"),
      }),
    ),
    /**
     * Apple in-app purchase (#100, `appStore.ts`). The company's StoreKit
     * `appAccountToken`, made once and set on every purchase from the app.
     */
    appleAccountToken: v.optional(v.string()),
    /**
     * Set while the App Store bills the company. Like Stripe, Apple is then
     * the source of truth: every change is refetched from the App Store
     * Server API. A company never has a live Stripe and Apple subscription
     * at once (checkout on either side refuses).
     */
    appleOriginalTransactionId: v.optional(v.string()),
    appleProductId: v.optional(v.string()),
    /** The API's status: 1 active, 2 expired, 3 billing retry, 4 grace, 5 revoked. */
    appleStatus: v.optional(v.number()),
    appleAutoRenew: v.optional(v.boolean()),
    appleEnvironment: v.optional(v.union(v.literal("Production"), v.literal("Sandbox"))),
    appleSyncedAt: v.optional(v.number()),
    /** Google Play Billing (`playBilling.ts`), mirroring Apple in-app purchase for Android. */
    playAccountToken: v.optional(v.string()),
    playPurchaseToken: v.optional(v.string()),
    playProductId: v.optional(v.string()),
    playStatus: v.optional(v.string()),
    playAutoRenew: v.optional(v.boolean()),
    playSyncedAt: v.optional(v.number()),
    /**
     * Pay-per-asset overage (2026-11-22, `stripe.reportOverage`). Stripe-billed
     * Starter, Team and Business pay for active assets over the plan's
     * allotment, at the peak seen in the billing period, in arrears. The peak
     * restarts with each period (`overagePeriodEnd`) and each plan change.
     */
    stripeOverageItem: v.optional(v.boolean()),
    overagePeriodEnd: v.optional(v.number()),
    overagePlan: v.optional(planKey),
    overagePeak: v.optional(v.number()),
    /** What Stripe's meter holds for this period (the last value sent). */
    overageReported: v.optional(v.number()),
    overageReportedAt: v.optional(v.number()),
    /** Makes every meter event identifier unique. */
    overageSeq: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_tenant", ["tenantId"])
    .index("by_stripe_customer", ["stripeCustomerId"])
    .index("by_apple_original_transaction", ["appleOriginalTransactionId"])
    .index("by_apple_account_token", ["appleAccountToken"])
    .index("by_play_purchase_token", ["playPurchaseToken"])
    .index("by_play_account_token", ["playAccountToken"])
    .index("by_status_and_trial", ["status", "trialEndsAt"])
    .index("by_tax_exempt_expires", ["taxExempt.expiresAt"]),

  /**
   * Stripe webhook events already handled (#98), so a retry or a replay is a
   * no-op. Pruned after 30 days; Stripe stops retrying after three.
   */
  stripeEvents: defineTable({
    eventId: v.string(),
    type: v.string(),
    tenantId: v.optional(v.id("tenants")),
    receivedAt: v.number(),
  })
    .index("by_event_id", ["eventId"])
    .index("by_received", ["receivedAt"])
    .index("by_tenant", ["tenantId"]),

  /**
   * An operator comp (#97): a plan or an add-on for free, until `endsAt` or
   * for good. It wins over the subscription while it lasts. `closedAt` is set
   * when an operator removes it or the cron ends it; the row stays as history.
   */
  billingGrants: defineTable({
    tenantId: v.id("tenants"),
    kind: v.union(v.literal("plan"), v.literal("addon")),
    plan: v.optional(planKey),
    addon: v.optional(addonKey),
    /** Unset means permanent. */
    endsAt: v.optional(v.number()),
    reason: v.string(),
    grantedByOperatorId: v.id("platformOperators"),
    grantedAt: v.number(),
    reminderSentAt: v.optional(v.number()),
    closedAt: v.optional(v.number()),
    closeReason: v.optional(v.union(v.literal("removed"), v.literal("expired"))),
    closedByOperatorId: v.optional(v.id("platformOperators")),
  })
    .index("by_tenant", ["tenantId"])
    .index("by_closed_and_ends", ["closedAt", "endsAt"]),

  /** Partial override. Signup stays global. */
  platformTenetOverrides: defineTable({
    tenantId: v.id("tenants"),
    settingsJson: v.string(),
    updatedAt: v.number(),
  }).index("by_company", ["tenantId"]),

  /**
   * One error code a person was shown (NX-XXXXXXXX), reported by the browser
   * (clientErrors.ts). Operators search it on the platform console. Kept 30 days.
   */
  clientErrors: defineTable({
    code: v.string(),
    tenantId: v.optional(v.id("tenants")),
    userId: v.optional(v.id("users")),
    requestId: v.optional(v.string()),
    functionName: v.optional(v.string()),
    functionKind: v.optional(v.string()),
    /** The underlying message without the backend wrapping; often blank in production. */
    detail: v.optional(v.string()),
    /** What the person saw. */
    shown: v.optional(v.string()),
    path: v.optional(v.string()),
    host: v.optional(v.string()),
    userAgent: v.optional(v.string()),
    count: v.number(),
    createdAt: v.number(),
    lastSeenAt: v.number(),
  })
    .index("by_code", ["code"])
    .index("by_created", ["createdAt"])
    .index("by_tenant", ["tenantId"])
    .index("by_user_and_created", ["userId", "createdAt"]),

  auditEvents: defineTable({
    tenantId: v.optional(v.id("tenants")),
    actorUserId: v.optional(v.id("users")),
    actorOperatorId: v.optional(v.id("platformOperators")),
    action: v.string(),
    entityTable: v.string(),
    entityId: v.string(),
    beforeJson: v.optional(v.string()),
    afterJson: v.optional(v.string()),
    metadataJson: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_entity", ["entityTable", "entityId"])
    .index("by_company_and_entity", ["tenantId", "entityTable", "entityId"])
    .index("by_actor", ["actorUserId"])
    .index("by_action", ["action"])
    .index("by_created", ["createdAt"])
    .index("by_company_and_created", ["tenantId", "createdAt"]),

  /**
   * Non-secret integration settings live in `settingsJson`. Entra OIDC stores
   * the client secret in `secretValue` for the owning company only.
   */
  integrationConfigs: defineTable({
    tenantId: v.id("tenants"),
    provider: integrationProvider,
    enabled: v.boolean(),
    settingsJson: v.string(),
    secretEnvName: v.optional(v.string()),
    secretValue: v.optional(v.string()),
    updatedByUserId: v.optional(v.id("users")),
    updatedAt: v.number(),
  })
    .index("by_provider", ["provider"])
    .index("by_company_and_provider", ["tenantId", "provider"]),

  integrationSyncRuns: defineTable({
    tenantId: v.id("tenants"),
    provider: integrationProvider,
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    status: syncStatus,
    error: v.optional(v.string()),
    statsJson: v.optional(v.string()),
  })
    .index("by_company_provider_started", ["tenantId", "provider", "startedAt"])
    .index("by_status", ["status"]),

  /** Customer-run LAN scanners (#157) pushing unmanaged devices over the API. */
  networkScanners: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    locationId: v.optional(v.id("locations")),
    subnets: v.optional(v.array(v.string())),
    tokenPrefix: v.string(),
    tokenHash: v.string(),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    revokedAt: v.optional(v.number()),
    lastSeenAt: v.optional(v.number()),
    lastScannerVersion: v.optional(v.string()),
    lastReportStatsJson: v.optional(v.string()),
    lastError: v.optional(v.string()),
    rateWindowStart: v.optional(v.number()),
    rateWindowCount: v.optional(v.number()),
  })
    .index("by_company", ["tenantId"])
    .index("by_hash", ["tokenHash"]),

  attachments: defineTable({
    tenantId: v.id("tenants"),
    ownerTable: v.string(),
    ownerId: v.string(),
    /** Legacy Convex storage file; new uploads use `fileKey` (R2, see lib/files.ts). */
    storageId: v.optional(v.id("_storage")),
    fileKey: v.optional(v.string()),
    kind: attachmentKind,
    fileName: v.string(),
    contentType: v.string(),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  })
    .index("by_company_and_owner", ["tenantId", "ownerTable", "ownerId"])
    .index("by_company", ["tenantId"]),

  /**
   * A purchase invoice for the company. One file is stored once. Assets and
   * stock items point at it through link rows, so one invoice can cover many of each.
   */
  invoices: defineTable({
    purchaseOrderId: v.optional(v.id("purchaseOrders")),
    tenantId: v.id("tenants"),
    invoiceNumber: v.optional(v.string()),
    fileName: v.string(),
    contentType: v.string(),
    /** Legacy Convex storage file; new uploads use `fileKey` (R2, see lib/files.ts). Exactly one is set. */
    storageId: v.optional(v.id("_storage")),
    fileKey: v.optional(v.string()),
    contentSha256: v.string(),
    /** Invoice total in minor units (#70). Set together with `currency`. */
    amountMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    /** Date printed on the invoice, UTC midnight. */
    invoiceDate: v.optional(v.number()),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    searchText: v.string(),
    uploadedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  })
    .index("by_company", ["tenantId"])
    .index("by_company_and_po", ["tenantId", "purchaseOrderId"])
    .index("by_company_and_vendor", ["tenantId", "vendorId"])
    .index("by_company_and_hash", ["tenantId", "contentSha256"])
    .index("by_company_and_number", ["tenantId", "invoiceNumber"])
    .index("by_storage", ["storageId"])
    .index("by_file_key", ["fileKey"])
    .searchIndex("search_text", {
      searchField: "searchText",
      filterFields: ["tenantId"],
    }),

  /**
   * A cost center's budget for one fiscal year and currency (#70). Actual
   * spend is the purchase cost of assets bought in that year and charged to
   * the cost center (see fiscal.ts).
   */
  costCenterBudgets: defineTable({
    tenantId: v.id("tenants"),
    costCenter: v.string(),
    /** Lowercased `costCenter`, so one name is one budget. */
    costCenterKey: v.string(),
    fiscalYear: v.number(),
    currency: v.string(),
    amountMinor: v.number(),
    notes: v.optional(v.string()),
    updatedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_year", ["tenantId", "fiscalYear"])
    .index("by_company_year_center", ["tenantId", "fiscalYear", "costCenterKey", "currency"]),

  /**
   * A company's own AI provider and key for reading invoices. Nidus supplies
   * no AI: no row (or no key) means invoice reading is off.
   * `apiKey` is write-only: queries return only its last four characters.
   */
  aiSettings: defineTable({
    tenantId: v.id("tenants"),
    invoiceReading: v.boolean(),
    contractReading: v.optional(v.boolean()),
    saasSavings: v.optional(v.boolean()),
    assetPhotoReading: v.optional(v.boolean()),
    hardwareReplacements: v.optional(v.boolean()),
    csvImportAssist: v.optional(v.boolean()),
    ticketSummaries: v.optional(v.boolean()),
    monthlyExecutiveSummary: v.optional(v.boolean()),
    invoicePoMatching: v.optional(v.boolean()),
    projectPlanning: v.optional(v.boolean()),
    fleetHygiene: v.optional(v.boolean()),
    stockForecasting: v.optional(v.boolean()),
    aiGovernance: v.optional(v.boolean()),
    askNidus: v.optional(v.boolean()),
    askNidusActions: v.optional(v.boolean()),
    askRates: v.optional(v.object({ input: v.number(), output: v.number() })),
    askUsage: v.optional(v.object({
      requests: v.number(), metered: v.number(), input: v.number(), output: v.number(),
    })),
    provider: aiProvider,
    model: v.optional(v.string()),
    apiKey: v.optional(v.string()),
    /** Which provider `apiKey` belongs to, so a key is never sent to the other one. */
    apiKeyProvider: v.optional(aiProvider),
    apiKeyLast4: v.optional(v.string()),
    updatedByUserId: v.optional(v.id("users")),
    updatedAt: v.number(),
  }).index("by_tenant", ["tenantId"]),

  /**
   * One AI read of an invoice file (#70 follow-up). Claude pulls the vendor,
   * totals and line items; a person reviews them and confirms what to create.
   * `resultJson` is the parsed extraction (see invoiceImport.ts).
   */
  invoiceExtractions: defineTable({
    tenantId: v.id("tenants"),
    invoiceId: v.id("invoices"),
    status: v.union(v.literal("reading"), v.literal("ready"), v.literal("failed"), v.literal("applied")),
    /** e.g. "anthropic:claude-opus-5-5" or "openai:gpt-5.5", recorded when the read starts. */
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    resultJson: v.optional(v.string()),
    requestedByUserId: v.id("users"),
    appliedByUserId: v.optional(v.id("users")),
    appliedSummaryJson: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_invoice", ["tenantId", "invoiceId"])
    .index("by_company_invoice_status", ["tenantId", "invoiceId", "status"]),

  invoiceAssetLinks: defineTable({
    purchaseOrderId: v.optional(v.id("purchaseOrders")),
    tenantId: v.id("tenants"),
    invoiceId: v.id("invoices"),
    assetId: v.id("assets"),
    linkedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  })
    .index("by_company_invoice_asset", ["tenantId", "invoiceId", "assetId"])
    .index("by_company_and_asset", ["tenantId", "assetId"])
    .index("by_company_and_invoice", ["tenantId", "invoiceId"]),

  invoiceStockLinks: defineTable({
    purchaseOrderId: v.optional(v.id("purchaseOrders")),
    tenantId: v.id("tenants"),
    invoiceId: v.id("invoices"),
    stockItemId: v.id("stockItems"),
    linkedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  })
    .index("by_company_invoice_stock", ["tenantId", "invoiceId", "stockItemId"])
    .index("by_company_and_stock", ["tenantId", "stockItemId"])
    .index("by_company_and_invoice", ["tenantId", "invoiceId"]),

  countSessions: defineTable({
    tenantId: v.id("tenants"),
    locationId: v.optional(v.id("locations")),
    clientSessionKey: v.string(),
    status: v.union(v.literal("open"), v.literal("synced")),
    note: v.optional(v.string()),
    startedByUserId: v.id("users"),
    /** Optional preventive maintenance schedule that generated this record. */
    scheduleId: v.optional(v.id("maintenanceSchedules")),
    openedAt: v.number(),
    syncedAt: v.optional(v.number()),
  })
    .index("by_company_and_client_key", ["tenantId", "clientSessionKey"])
    .index("by_company_and_status", ["tenantId", "status"]),

  countLines: defineTable({
    tenantId: v.id("tenants"),
    sessionId: v.id("countSessions"),
    clientLineKey: v.string(),
    scannedCode: v.string(),
    kind: countLineKind,
    assetId: v.optional(v.id("assets")),
    stockItemId: v.optional(v.id("stockItems")),
    countedQuantity: v.number(),
    expectedQuantity: v.optional(v.number()),
    discrepancy: v.boolean(),
    reviewStatus: v.optional(countReviewStatus),
    condition: v.optional(assetCondition),
    note: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_session", ["sessionId"])
    .index("by_company_session_line", ["tenantId", "sessionId", "clientLineKey"]),

  /**
   * Expected versus actual for a transfer or a count. Recording a row never
   * changes a stock balance. An approved count adjustment is a later mutation.
   */
  discrepancies: defineTable({
    tenantId: v.id("tenants"),
    source: discrepancySource,
    status: discrepancyStatus,
    countSessionId: v.optional(v.id("countSessions")),
    countLineId: v.optional(v.id("countLines")),
    stockMovementId: v.optional(v.id("stockMovements")),
    assetTransferId: v.optional(v.id("assetTransfers")),
    assetId: v.optional(v.id("assets")),
    stockItemId: v.optional(v.id("stockItems")),
    locationId: v.optional(v.id("locations")),
    expectedJson: v.string(),
    actualJson: v.string(),
    note: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    actorUserId: v.id("users"),
    createdAt: v.number(),
    resolvedByUserId: v.optional(v.id("users")),
    resolvedAt: v.optional(v.number()),
  })
    .index("by_company_and_status", ["tenantId", "status"])
    .index("by_company_and_created", ["tenantId", "createdAt"])
    .index("by_company_and_idempotency", ["tenantId", "idempotencyKey"])
    .index("by_count_line", ["countLineId"]),

  /**
   * Everyone in the company's Entra directory, including people who never
   * sign in. DECISIONS.md (Directory people sync). Top-level profile fields
   * are the effective values (override when edited, else directory);
   * `directoryValues` always holds the last value Graph reported.
   */
  directoryPeople: defineTable({
    recordFields: v.optional(v.array(customFieldValue)),
    tenantId: v.id("tenants"),
    entraObjectId: v.string(),
    displayName: v.string(),
    mail: v.optional(v.string()),
    userPrincipalName: v.optional(v.string()),
    jobTitle: v.optional(v.string()),
    department: v.optional(v.string()),
    officeLocation: v.optional(v.string()),
    companyName: v.optional(v.string()),
    employeeId: v.optional(v.string()),
    costCenter: v.optional(v.string()),
    division: v.optional(v.string()),
    managerEntraId: v.optional(v.string()),
    managerPersonId: v.optional(v.id("directoryPeople")),
    accountEnabled: v.boolean(),
    usageLocation: v.optional(v.string()),
    city: v.optional(v.string()),
    country: v.optional(v.string()),
    userType: v.union(v.literal("Member"), v.literal("Guest")),
    status: v.union(v.literal("active"), v.literal("disabled"), v.literal("departed")),
    /** Hidden because the company turned off guest sync. Never deleted. */
    excluded: v.boolean(),
    /** From Graph assignedLicenses. undefined = not read yet (treated as licensed). */
    hasLicense: v.optional(v.boolean()),
    /** Lowercased name + mail + UPN for the search index. */
    searchText: v.optional(v.string()),
    departedAt: v.optional(v.number()),
    /** Active custody assignments held when the person departed or was disabled. */
    departedWithAssets: v.optional(v.number()),
    lastSyncedAt: v.number(),
    lastSeenRunId: v.optional(v.id("directorySyncRuns")),
    userId: v.optional(v.id("users")),
    directoryValues: v.object({
      displayName: v.optional(v.string()),
      jobTitle: v.optional(v.string()),
      department: v.optional(v.string()),
      officeLocation: v.optional(v.string()),
      costCenter: v.optional(v.string()),
      managerEntraId: v.optional(v.string()),
    }),
    overrides: v.record(
      v.string(),
      v.object({ value: v.string(), editedBy: v.id("users"), editedAt: v.number() }),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_tenant", ["tenantId"])
    .index("by_tenant_and_object", ["tenantId", "entraObjectId"])
    .index("by_tenant_and_department", ["tenantId", "department"])
    .index("by_tenant_and_cost_center", ["tenantId", "costCenter"])
    .index("by_tenant_and_upn", ["tenantId", "userPrincipalName"])
    .index("by_tenant_and_mail", ["tenantId", "mail"])
    .index("by_tenant_and_status", ["tenantId", "status"])
    .index("by_tenant_and_user_type", ["tenantId", "userType"])
    .index("by_tenant_and_manager", ["tenantId", "managerEntraId"])
    .index("by_user", ["userId"])
    .searchIndex("search_text", {
      searchField: "searchText",
      filterFields: ["tenantId", "department", "costCenter", "status", "userType", "excluded"],
    }),

  /** One resumable directory sync. A failed or expired run resumes from nextLink. */
  directorySyncRuns: defineTable({
    tenantId: v.id("tenants"),
    status: v.union(v.literal("running"), v.literal("paused"), v.literal("failed"), v.literal("done")),
    mode: v.union(v.literal("full"), v.literal("delta")),
    trigger: v.union(v.literal("cron"), v.literal("manual")),
    /** Next Graph page to fetch. Unset once paging finished. */
    nextLink: v.optional(v.string()),
    /** Set when the last page arrives; later runs start from it. */
    deltaLink: v.optional(v.string()),
    /**
     * Graph refused `$select=manager`, so this run's links (and its deltaLink)
     * carry no manager data; managers are looked up one by one instead (#71).
     */
    managerDropped: v.optional(v.boolean()),
    pagesDone: v.number(),
    upserted: v.number(),
    departed: v.number(),
    attempts: v.number(),
    error: v.optional(v.string()),
    errorKind: v.optional(
      v.union(v.literal("permission"), v.literal("auth"), v.literal("throttled"), v.literal("config"), v.literal("other")),
    ),
    leaseId: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    retryAt: v.optional(v.number()),
    startedAt: v.number(),
    updatedAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index("by_tenant_and_started", ["tenantId", "startedAt"])
    .index("by_tenant_and_status", ["tenantId", "status"]),

  /** Per-company directory toggles. A missing row means every toggle is on. */
  directorySettings: defineTable({
    tenantId: v.id("tenants"),
    syncEnabled: v.boolean(),
    includeGuests: v.boolean(),
    syncCostCenter: v.boolean(),
    allowEditing: v.boolean(),
    /** Hide people with no Microsoft license from the default People list. undefined = on. */
    hideUnlicensed: v.optional(v.boolean()),
    /** Bumped when sync starts reading new fields; older rows force one full resync. */
    dataVersion: v.optional(v.number()),
    /** Set when a toggle needs the next run to be a full pass. */
    fullResyncRequested: v.optional(v.boolean()),
    updatedByUserId: v.optional(v.id("users")),
    updatedAt: v.number(),
  }).index("by_tenant", ["tenantId"]),

  /**
   * Optional modules a company admin turned on (#86), and their settings.
   * No row means every module is off. Turning one off keeps its data.
   */
  companyModules: defineTable({
    tenantId: v.id("tenants"),
    /** Opt-in modules switched on. */
    enabled: v.array(companyFeature),
    /** Default-on modules switched off. */
    disabled: v.optional(v.array(companyFeature)),
    distanceUnit: distanceUnit,
    /** Trips and time must name a project. */
    entriesNeedProject: v.boolean(),
    /** Labor cost per hour in minor units, with its currency (#92). */
    laborRateMinor: v.optional(v.number()),
    laborCurrency: v.optional(v.string()),
    updatedByUserId: v.optional(v.id("users")),
    updatedAt: v.number(),
  }).index("by_tenant", ["tenantId"]),

  /** An IT project (#87): a refresh, an office move, a rollout. */
  projects: defineTable({
    costRevision: v.optional(v.number()),
    costLines: v.optional(v.array(v.object({
      source: v.union(v.literal("invoices"), v.literal("assets"), v.literal("stock"), v.literal("mileage"), v.literal("expenses"), v.literal("labor")),
      currency: v.string(), amountMinor: v.number(), count: v.number(), missing: v.number(),
    }))),
    tenantId: v.id("tenants"),
    name: v.string(),
    code: v.optional(v.string()),
    description: v.optional(v.string()),
    status: projectStatus,
    ownerUserId: v.optional(v.id("users")),
    /** Account holders and directory people working on it. */
    members: v.array(
      v.object({
        userId: v.optional(v.id("users")),
        personId: v.optional(v.id("directoryPeople")),
      }),
    ),
    /** Days, `YYYY-MM-DD`. */
    startDay: v.optional(v.string()),
    dueDay: v.optional(v.string()),
    completedAt: v.optional(v.number()),
    costCenter: v.optional(v.string()),
    locationIds: v.array(v.id("locations")),
    /** Budget for the whole project (#94), in minor units. */
    budgetMinor: v.optional(v.number()),
    budgetCurrency: v.optional(v.string()),
    extraFields: v.optional(v.array(extraField)),
    searchText: v.string(),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_archived_budget", ["tenantId", "isArchived", "budgetMinor"])
    .index("by_company_and_archived", ["tenantId", "isArchived"])
    .index("by_company_and_code", ["tenantId", "code"])
    .index("by_company_and_owner", ["tenantId", "ownerUserId"])
    .searchIndex("search_text", {
      searchField: "searchText",
      filterFields: ["tenantId", "isArchived"],
    }),

  /** An asset, invoice, or Freshdesk ticket linked to a project (#88). */
  projectLinks: defineTable({
    tenantId: v.id("tenants"),
    projectId: v.id("projects"),
    kind: projectLinkKind,
    /** The linked row's id (assets, invoices, or tickets). */
    targetId: v.string(),
    assetRole: v.optional(projectAssetRole),
    note: v.optional(v.string()),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  })
    .index("by_project_kind_target", ["projectId", "kind", "targetId"])
    .index("by_project_and_kind", ["projectId", "kind"])
    .index("by_company_kind_target", ["tenantId", "kind", "targetId"]),

  /** A checklist item in a project (#89). */
  projectTasks: defineTable({
    tenantId: v.id("tenants"),
    projectId: v.id("projects"),
    title: v.string(),
    notes: v.optional(v.string()),
    assigneeUserId: v.optional(v.id("users")),
    assigneePersonId: v.optional(v.id("directoryPeople")),
    dueDay: v.optional(v.string()),
    done: v.boolean(),
    doneAt: v.optional(v.number()),
    doneByUserId: v.optional(v.id("users")),
    sortKey: v.number(),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project_and_sort", ["projectId", "sortKey"])
    .index("by_company_assignee_done", ["tenantId", "assigneeUserId", "done"]),

  /** Mileage rate history (#90). A trip keeps the rate in force on its day. */
  mileageRates: defineTable({
    tenantId: v.id("tenants"),
    unit: distanceUnit,
    currency: v.string(),
    /** Minor units per distance unit; may hold a fraction (72.5). */
    rateMinor: v.number(),
    effectiveFrom: v.string(),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  }).index("by_company_and_from", ["tenantId", "effectiveFrom"]),

  /** A company or personal vehicle used for trips (#93). */
  /**
   * Software licenses and SaaS subscriptions (module `licenses`). `seats`
   * absent means unlimited. Cost is minor units per `billing` period.
   */
  softwareLicenses: defineTable({
    recordFields: v.optional(v.array(customFieldValue)),
    tenantId: v.id("tenants"),
    name: v.string(),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    kind: v.union(v.literal("subscription"), v.literal("perpetual"), v.literal("saas")),
    seats: v.optional(v.number()),
    /** Seats assigned, kept by `lib/childCounts.ts`. Missing on old rows: count the seats. */
    seatsUsed: v.optional(v.number()),
    /** Counts from the old capped backfill need verification before assignment. */
    seatRevision: v.optional(v.number()),
    seatCountVerified: v.optional(v.boolean()),
    costMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    billing: v.optional(v.union(v.literal("monthly"), v.literal("yearly"), v.literal("one_time"))),
    /** YYYY-MM-DD the subscription renews or the contract ends. */
    renewalDay: v.optional(v.string()),
    autoRenews: v.boolean(),
    ownerUserId: v.optional(v.id("users")),
    notes: v.optional(v.string()),
    isArchived: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_archived", ["tenantId", "isArchived"])
    .index("by_company_and_vendor", ["tenantId", "vendorId"]),

  /**
   * Contracts (module `contracts`): support, maintenance, lease, extended
   * warranty and service agreements. `noticeDays` before `endDay` is the day a
   * decision is due, which the `renewals_due` alert rule uses.
   */
  contracts: defineTable({
    recordFields: v.optional(v.array(customFieldValue)),
    tenantId: v.id("tenants"),
    name: v.string(),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    kind: v.union(
      v.literal("support"),
      v.literal("maintenance"),
      v.literal("lease"),
      v.literal("warranty"),
      v.literal("service"),
      v.literal("other"),
    ),
    reference: v.optional(v.string()),
    startDay: v.optional(v.string()),
    endDay: v.optional(v.string()),
    noticeDays: v.optional(v.number()),
    autoRenews: v.boolean(),
    costMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    billing: v.optional(v.union(v.literal("monthly"), v.literal("yearly"), v.literal("one_time"))),
    ownerUserId: v.optional(v.id("users")),
    coverage: v.optional(v.string()),
    documentFileKey: v.optional(v.string()),
    documentFileName: v.optional(v.string()),
    notes: v.optional(v.string()),
    /** Covered assets, kept by `lib/childCounts.ts`. Missing on old rows: count the links. */
    assetCount: v.optional(v.number()),
    isArchived: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_archived", ["tenantId", "isArchived"])
    .index("by_company_and_vendor", ["tenantId", "vendorId"]),

  /**
   * One AI read of an uploaded contract PDF (#214). Proposed renewal terms stay
   * here with source page/clause citations until IT reviews and confirms them.
   */
  contractExtractions: defineTable({
    tenantId: v.id("tenants"),
    contractId: v.optional(v.id("contracts")),
    fileKey: v.optional(v.string()),
    storageId: v.optional(v.id("_storage")),
    fileName: v.string(),
    contentType: v.string(),
    contentSha256: v.string(),
    status: v.union(v.literal("reading"), v.literal("ready"), v.literal("failed"), v.literal("applied")),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    resultJson: v.optional(v.string()),
    requestedByUserId: v.id("users"),
    appliedContractId: v.optional(v.id("contracts")),
    appliedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_created", ["tenantId", "createdAt"])
    .index("by_company_contract", ["tenantId", "contractId"]),

  /**
   * One AI read of an uploaded equipment or label photo (#216). Proposed
   * manufacturer, model, category, and serial numbers stay here until IT
   * reviews them, checks duplicate serials, and saves through New asset.
   */
  assetPhotoExtractions: defineTable({
    tenantId: v.id("tenants"),
    locationId: v.optional(v.id("locations")),
    fileKey: v.optional(v.string()),
    storageId: v.optional(v.id("_storage")),
    fileName: v.string(),
    contentType: v.string(),
    contentSha256: v.string(),
    status: v.union(v.literal("reading"), v.literal("ready"), v.literal("failed"), v.literal("applied")),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    resultJson: v.optional(v.string()),
    requestedByUserId: v.id("users"),
    appliedAssetId: v.optional(v.id("assets")),
    appliedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_created", ["tenantId", "createdAt"])
    .index("by_company_requester_created", ["tenantId", "requestedByUserId", "createdAt"]),

  /**
   * One AI hardware replacement review extending the hardware refresh forecast
   * with evidence from age, warranty status, repair costs, and support history (#217).
   * Human decisions (`open`/`planned`/`dismissed`) and manual notes live here and
   * never modify `assets` automatically.
   */
  hardwareReplacementRuns: defineTable({
    tenantId: v.id("tenants"),
    status: v.union(v.literal("running"), v.literal("ready"), v.literal("failed")),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    snapshotJson: v.string(),
    resultJson: v.optional(v.string()),
    decisionsJson: v.optional(v.string()),
    manualNotes: v.optional(v.string()),
    includesSupportHistory: v.boolean(),
    includesRepairHistory: v.boolean(),
    requestedByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company_created", ["tenantId", "createdAt"]),

  /**
   * One AI CSV column mapping and cleanup suggestion run (#218). Only headers,
   * up to 10 sample rows, and allowed import target columns are stored and sent
   * to the company's AI provider. Never writes inventory directly.
   */
  csvImportAssistRuns: defineTable({
    tenantId: v.id("tenants"),
    kind: v.union(v.literal("assets"), v.literal("stock")),
    fileName: v.optional(v.string()),
    status: v.union(v.literal("running"), v.literal("ready"), v.literal("failed")),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    sampleJson: v.string(),
    resultJson: v.optional(v.string()),
    requestedByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_created", ["tenantId", "createdAt"])
    .index("by_company_user_created", ["tenantId", "requestedByUserId", "createdAt"]),

  /**
   * Pending or applied action proposals drafted by GUS. Every proposed write
   * is previewed with before/after diffs and NEVER executes until the
   * requesting user explicitly approves it in `gusTools.approvePlan`.
   */
  gusActionPlans: defineTable({
    tenantId: v.id("tenants"),
    requestedByUserId: v.id("users"),
    status: v.union(v.literal("pending"), v.literal("applied"), v.literal("cancelled"), v.literal("failed")),
    summary: v.string(),
    actionsJson: v.string(),
    resultsJson: v.optional(v.string()),
    error: v.optional(v.string()),
    expiresAt: v.number(),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
  })
    .index("by_company_created", ["tenantId", "createdAt"])
    .index("by_company_user_created", ["tenantId", "requestedByUserId", "createdAt"]),

  /**
   * One AI support ticket summary and recurring hardware problem analysis run
   * (#219). Scoped either to a single asset or to linked support tickets across
   * the requester's accessible locations. Stores only anonymized/sanitized
   * ticket and asset snapshots (never requester emails, rawJson, attachments,
   * employee names, or serial numbers). Manual notes and review statuses live
   * here and survive provider failures.
   */
  ticketSummaryRuns: defineTable({
    tenantId: v.id("tenants"),
    scope: v.union(v.literal("asset"), v.literal("fleet")),
    assetId: v.optional(v.id("assets")),
    windowDays: v.number(),
    providerFilter: v.optional(ticketingProvider),
    /** Sorted allowed location IDs when the run was created under a location scope; omitted when unscoped. */
    scopeLocationIds: v.optional(v.array(v.id("locations"))),
    status: v.union(v.literal("running"), v.literal("ready"), v.literal("failed")),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    snapshotJson: v.string(),
    resultJson: v.optional(v.string()),
    decisionsJson: v.optional(v.string()),
    manualNotes: v.optional(v.string()),
    requestedByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_created", ["tenantId", "createdAt"])
    .index("by_company_scope_created", ["tenantId", "scope", "createdAt"])
    .index("by_company_asset_created", ["tenantId", "assetId", "createdAt"]),

  /**
   * One owner-reviewed monthly executive summary (#220) combining deterministic
   * monthly spending, inventory changes, fiscal-year budget variances, and
   * upcoming risks with an optional AI-generated draft. Report owners can edit
   * and approve the narrative before export or distribution; manual edits
   * survive AI provider failures and retries intact.
   */
  monthlyExecutiveSummaries: defineTable({
    tenantId: v.id("tenants"),
    ownerUserId: v.id("users"),
    period: v.string(),
    timeZone: v.string(),
    fiscalYear: v.number(),
    fiscalQuarter: v.number(),
    isPartialMonth: v.boolean(),
    status: v.union(
      v.literal("draft"),
      v.literal("running"),
      v.literal("ready"),
      v.literal("approved"),
      v.literal("failed"),
    ),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    snapshotJson: v.string(),
    aiDraftJson: v.optional(v.string()),
    editedDraftJson: v.string(),
    includesSupport: v.boolean(),
    includesContracts: v.boolean(),
    includesLicenses: v.boolean(),
    includesInventory: v.boolean(),
    includesInvoices: v.boolean(),
    reviewedAt: v.optional(v.number()),
    reviewedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_created", ["tenantId", "createdAt"])
    .index("by_company_period_created", ["tenantId", "period", "createdAt"]),

  /**
   * One invoice-to-purchase-order reconciliation and AI line-matching run
   * (#221). Stores a sanitized snapshot of invoice lines, candidate POs, split
   * invoice siblings, and duplicate-billing signals, plus the user's manual
   * overrides and approval state. Never links records, receives inventory, or
   * triggers payment automatically.
   */
  invoicePoMatchRuns: defineTable({
    tenantId: v.id("tenants"),
    invoiceId: v.id("invoices"),
    extractionId: v.optional(v.id("invoiceExtractions")),
    requestedByUserId: v.id("users"),
    status: v.union(
      v.literal("draft"),
      v.literal("running"),
      v.literal("ready"),
      v.literal("approved"),
      v.literal("failed"),
    ),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    snapshotJson: v.string(),
    aiResultJson: v.optional(v.string()),
    selectedOrderId: v.optional(v.id("purchaseOrders")),
    mappingsJson: v.string(),
    editedByUser: v.boolean(),
    manualNotes: v.optional(v.string()),
    linkedOrderId: v.optional(v.id("purchaseOrders")),
    approvedAt: v.optional(v.number()),
    approvedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_created", ["tenantId", "createdAt"])
    .index("by_company_invoice_created", ["tenantId", "invoiceId", "createdAt"]),

  /**
   * One IT project plan draft (#222): checklist, timeline, equipment list,
   * assumptions, and per-currency budget built manually or with the company's
   * configured AI provider. Never creates tasks, assigns staff, reserves
   * equipment, or sends notifications until the project owner explicitly
   * confirms and applies the draft.
   */
  projectPlanDrafts: defineTable({
    tenantId: v.id("tenants"),
    projectId: v.id("projects"),
    requestedByUserId: v.id("users"),
    kind: v.union(v.literal("rollout"), v.literal("move"), v.literal("refresh"), v.literal("other")),
    brief: v.string(),
    targetStartDay: v.optional(v.string()),
    targetDueDay: v.optional(v.string()),
    status: v.union(
      v.literal("draft"),
      v.literal("running"),
      v.literal("ready"),
      v.literal("applied"),
      v.literal("discarded"),
      v.literal("failed"),
    ),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    snapshotJson: v.string(),
    aiDraftJson: v.optional(v.string()),
    editedDraftJson: v.string(),
    editedByOwner: v.boolean(),
    manualNotes: v.optional(v.string()),
    /** Sorted allowed location IDs when built under a location scope; omitted when unscoped. */
    scopeLocationIds: v.optional(v.array(v.id("locations"))),
    includesInventory: v.boolean(),
    includesAssets: v.boolean(),
    appliedAt: v.optional(v.number()),
    appliedByUserId: v.optional(v.id("users")),
    appliedSummaryJson: v.optional(v.string()),
    discardedAt: v.optional(v.number()),
    discardedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_created", ["tenantId", "createdAt"])
    .index("by_company_project_created", ["tenantId", "projectId", "createdAt"]),

  /** An asset covered by a contract. */
  contractAssets: defineTable({
    tenantId: v.id("tenants"),
    contractId: v.id("contracts"),
    assetId: v.id("assets"),
    addedAt: v.number(),
  })
    .index("by_contract", ["contractId"])
    .index("by_company_and_asset", ["tenantId", "assetId"]),

  /** Onboarding or offboarding steps (module `lifecycle`). `autoStart` templates start when directory sync sees a join or leave. */
  lifecycleTemplates: defineTable({
    kitId: v.optional(v.id("kits")),
    tenantId: v.id("tenants"),
    kind: v.union(v.literal("onboarding"), v.literal("offboarding")),
    name: v.string(),
    steps: v.array(v.object({ title: v.string(), description: v.optional(v.string()) })),
    autoStart: v.boolean(),
    isArchived: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company_and_kind", ["tenantId", "kind"]),

  /** One onboarding or offboarding run for one directory person. */
  lifecycleChecklists: defineTable({
    tenantId: v.id("tenants"),
    kind: v.union(v.literal("onboarding"), v.literal("offboarding")),
    personId: v.id("directoryPeople"),
    personName: v.string(),
    templateId: v.optional(v.id("lifecycleTemplates")),
    status: v.union(v.literal("open"), v.literal("done"), v.literal("cancelled")),
    trigger: v.union(v.literal("directory"), v.literal("manual")),
    ownerUserId: v.optional(v.id("users")),
    dueDay: v.optional(v.string()),
    startedAt: v.number(),
    closedAt: v.optional(v.number()),
    createdByUserId: v.optional(v.id("users")),
  })
    .index("by_company_and_status", ["tenantId", "status"])
    .index("by_person_kind_status", ["personId", "kind", "status"]),

  /** One shipping request per checklist and custody period. Receipt comes from custody. */
  remoteReturns: defineTable({
    tenantId: v.id("tenants"),
    checklistId: v.id("lifecycleChecklists"),
    assignmentId: v.id("custodyAssignments"),
    assetId: v.id("assets"),
    assetTag: v.string(),
    name: v.string(),
    requestedBy: v.id("users"),
    requestedAt: v.number(),
    address: v.string(),
    dueDay: v.string(),
    email: v.optional(v.string()),
    labelUrl: v.optional(v.string()),
    tracking: v.optional(v.string()),
    shippedAt: v.optional(v.number()),
    inspectedAt: v.optional(v.number()),
    revision: v.number(),
    emailStatus: v.optional(v.union(v.literal("pending"), v.literal("sent"), v.literal("failed"), v.literal("skipped"))),
    remindedAt: v.optional(v.number()),
  })
    .index("by_checklist_assignment", ["checklistId", "assignmentId"])
    .index("by_tenant", ["tenantId"]),

  /** IT's receipt to a leaver for the assets they handed back (offboarding). */
  returnReceipts: defineTable({
    tenantId: v.id("tenants"),
    checklistId: v.id("lifecycleChecklists"),
    personId: v.id("directoryPeople"),
    personName: v.string(),
    number: v.string(),
    items: v.array(
      v.object({
        assetId: v.id("assets"),
        assetTag: v.string(),
        name: v.string(),
        returnedAt: v.number(),
        condition: v.optional(v.string()),
      }),
    ),
    issuedAt: v.number(),
    issuedByUserId: v.id("users"),
    issuedByName: v.string(),
    email: v.optional(v.string()),
    emailStatus: v.union(v.literal("not_sent"), v.literal("sent"), v.literal("failed"), v.literal("not_configured")),
    /** Frozen custom check-in wording captured when the return receipt was issued (#155). */
    customHeading: v.optional(v.string()),
    customBody: v.optional(v.string()),
    customFooter: v.optional(v.string()),
  }).index("by_checklist", ["checklistId"])
    .index("by_tenant", ["tenantId"]),

  lifecycleTasks: defineTable({
    kitId: v.optional(v.id("kits")),
    kitReceiptId: v.optional(v.id("staffReceipts")),
    tenantId: v.id("tenants"),
    checklistId: v.id("lifecycleChecklists"),
    order: v.number(),
    kind: v.union(v.literal("manual"), v.literal("return_assets"), v.literal("return_receipt"), v.literal("free_licenses")),
    title: v.string(),
    description: v.optional(v.string()),
    doneAt: v.optional(v.number()),
    doneByUserId: v.optional(v.id("users")),
  }).index("by_checklist", ["checklistId"])
    .index("by_tenant", ["tenantId"]),

  /** First-class vendor directory tying together assets, POs, invoices, contracts, licenses, repairs, and RMAs. */
  vendors: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    /** Normalized primary name (lowercase collapsed whitespace) for uniqueness & matching. */
    nameKey: v.string(),
    /** Alternate strings (e.g. "Dell Inc.", "Dell depot") that roll up into this vendor. */
    aliases: v.optional(v.array(v.string())),
    kind: vendorKind,
    website: v.optional(v.string()),
    supportUrl: v.optional(v.string()),
    accountNumber: v.optional(v.string()),
    contactName: v.optional(v.string()),
    contactEmail: v.optional(v.string()),
    contactPhone: v.optional(v.string()),
    supportEmail: v.optional(v.string()),
    supportPhone: v.optional(v.string()),
    paymentTerms: v.optional(v.string()),
    rmaPortalUrl: v.optional(v.string()),
    rmaInstructions: v.optional(v.string()),
    notes: v.optional(v.string()),
    isArchived: v.boolean(),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_archived", ["tenantId", "isArchived"])
    .index("by_company_and_name_key", ["tenantId", "nameKey"]),

  /** Hardware RMA claims (module `maintenance`): warranty returns, advance replacements, depot repairs, and refunds/credits. */
  rmaClaims: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    vendorId: v.optional(v.id("vendors")),
    vendorName: v.string(),
    contractId: v.optional(v.id("contracts")),
    maintenanceRecordId: v.optional(v.id("maintenanceRecords")),
    rmaNumber: v.optional(v.string()),
    status: rmaStatus,
    kind: rmaKind,
    reason: v.string(),
    issueNotes: v.optional(v.string()),
    warrantyCovered: v.boolean(),
    /** Asset primary serial snapshot when the RMA opened. */
    originalSerial: v.optional(v.string()),
    /** Replacement unit serial number when vendor swaps the hardware. */
    replacementSerial: v.optional(v.string()),
    replacementSerialApplied: v.optional(v.boolean()),
    outboundCarrier: v.optional(v.string()),
    outboundTracking: v.optional(v.string()),
    shippedDay: v.optional(v.string()),
    returnCarrier: v.optional(v.string()),
    returnTracking: v.optional(v.string()),
    expectedReturnDay: v.optional(v.string()),
    receivedBackDay: v.optional(v.string()),
    costMinor: v.optional(v.number()),
    creditMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    resolution: v.optional(v.string()),
    /** Asset status before this RMA set it to in_repair; restored on close/cancel. */
    previousAssetStatus: v.optional(v.string()),
    /** Optional preventive maintenance schedule that generated this record. */
    scheduleId: v.optional(v.id("maintenanceSchedules")),
    openedAt: v.number(),
    openedByUserId: v.id("users"),
    approvedAt: v.optional(v.number()),
    shippedAt: v.optional(v.number()),
    vendorReceivedAt: v.optional(v.number()),
    returnShippedAt: v.optional(v.number()),
    closedAt: v.optional(v.number()),
    closedByUserId: v.optional(v.id("users")),
    updatedAt: v.number(),
  })
    .index("by_asset", ["assetId"])
    .index("by_company_and_status", ["tenantId", "status"])
    .index("by_company_and_vendor", ["tenantId", "vendorId"])
    .index("by_company_and_opened", ["tenantId", "openedAt"]),

  /** One repair, service, upgrade or inspection of one asset (module `maintenance`). */
  maintenanceRecords: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    kind: v.union(v.literal("repair"), v.literal("maintenance"), v.literal("upgrade"), v.literal("inspection")),
    status: v.union(v.literal("open"), v.literal("done"), v.literal("cancelled")),
    title: v.string(),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    reference: v.optional(v.string()),
    costMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    /** Asset status before this record set it to in_repair; restored on close. */
    previousStatus: v.optional(v.string()),
    resolution: v.optional(v.string()),
    /** Optional preventive maintenance schedule that generated this record. */
    scheduleId: v.optional(v.id("maintenanceSchedules")),
    openedAt: v.number(),
    openedByUserId: v.id("users"),
    closedAt: v.optional(v.number()),
    closedByUserId: v.optional(v.id("users")),
  })
    .index("by_asset", ["assetId"])
    .index("by_company_and_status", ["tenantId", "status"])
    .index("by_company_and_vendor", ["tenantId", "vendorId"]),

  /** How an asset left the company, with data-wipe and e-waste evidence. One per asset. */
  assetDisposals: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    method: v.union(v.literal("recycled"), v.literal("resold"), v.literal("donated"), v.literal("destroyed"), v.literal("returned")),
    disposedDay: v.string(),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    wipeMethod: v.union(
      v.literal("nist_clear"),
      v.literal("nist_purge"),
      v.literal("physical"),
      v.literal("none"),
      v.literal("not_applicable"),
    ),
    wipeCertificateRef: v.optional(v.string()),
    ewasteCertificateRef: v.optional(v.string()),
    /** Certificate file in R2 (invoice purpose: PDF or image). */
    certificateFileKey: v.optional(v.string()),
    certificateFileName: v.optional(v.string()),
    proceedsMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    /** Sale/buyout (#151): buyer when method is "resold" (company person or outside party). */
    buyerUserId: v.optional(v.id("users")),
    buyerPersonId: v.optional(v.id("directoryPeople")),
    buyerName: v.optional(v.string()),
    buyerEmail: v.optional(v.string()),
    /** Sale/buyout (#151): when IT confirmed the device was wiped before sale. */
    wipeConfirmedAt: v.optional(v.number()),
    wipeConfirmedByUserId: v.optional(v.id("users")),
    /** Sale/buyout (#151): latest sale receipt created for this disposal. */
    saleReceiptId: v.optional(v.id("staffReceipts")),
    notes: v.optional(v.string()),
    /** Asset status before disposal, so an undo can restore it. */
    previousStatus: v.string(),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_asset", ["assetId"])
    .index("by_company_and_day", ["tenantId", "disposedDay"])
    .index("by_company_and_vendor", ["tenantId", "vendorId"]),

  /** Assets in the loaner pool (module `loaners`). */
  loanerAssets: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    notes: v.optional(v.string()),
    addedAt: v.number(),
  })
    .index("by_company", ["tenantId"])
    .index("by_asset", ["assetId"]),

  /** A reservation or loan of one loaner asset. Active ones never overlap on one asset. */
  loans: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    borrowerName: v.string(),
    startAt: v.number(),
    endAt: v.number(),
    status: v.union(v.literal("reserved"), v.literal("checked_out"), v.literal("returned"), v.literal("cancelled")),
    purpose: v.optional(v.string()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    checkedOutAt: v.optional(v.number()),
    checkedOutByUserId: v.optional(v.id("users")),
    returnedAt: v.optional(v.number()),
    returnedByUserId: v.optional(v.id("users")),
    returnNotes: v.optional(v.string()),
  })
    .index("by_asset_and_start", ["assetId", "startAt"])
    .index("by_asset_and_status", ["assetId", "status"])
    .index("by_asset_status_end", ["assetId", "status", "endAt"])
    .index("by_company_and_status", ["tenantId", "status"])
    .index("by_company_and_user", ["tenantId", "userId"]),

  /** Per-company API keys (module `api`). Only the SHA-256 hash is stored. */
  apiKeys: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    /** First characters of the key, shown so people can tell keys apart. */
    prefix: v.string(),
    keyHash: v.string(),
    scopes: v.array(v.string()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    /** Old per-key rate limit window. No longer written; see `apiRateShards` (#172). */
    windowStart: v.optional(v.number()),
    windowCount: v.optional(v.number()),
  })
    .index("by_hash", ["keyHash"])
    .index("by_company", ["tenantId"]),

  /**
   * Per-key rate limit counters, split across a few rows (#172). A request
   * writes one shard, so parallel requests with one key rarely conflict and
   * the `apiKeys` row is not written on every request.
   */
  apiRateShards: defineTable({
    tenantId: v.id("tenants"),
    keyId: v.id("apiKeys"),
    shard: v.number(),
    windowStart: v.number(),
    count: v.number(),
  })
    .index("by_key_and_shard", ["keyId", "shard"])
    .index("by_company", ["tenantId"]),

  /** Outbound webhook subscriptions. `secret` signs each delivery (HMAC-SHA256). */
  webhookEndpoints: defineTable({
    tenantId: v.id("tenants"),
    url: v.string(),
    secret: v.string(),
    events: v.array(v.string()),
    enabled: v.boolean(),
    description: v.optional(v.string()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    consecutiveFailures: v.number(),
    lastDeliveryAt: v.optional(v.number()),
  }).index("by_company", ["tenantId"]),

  webhookDeliveries: defineTable({
    tenantId: v.id("tenants"),
    endpointId: v.id("webhookEndpoints"),
    event: v.string(),
    payloadJson: v.string(),
    status: v.union(v.literal("pending"), v.literal("sent"), v.literal("failed")),
    attempts: v.number(),
    responseStatus: v.optional(v.number()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    deliveredAt: v.optional(v.number()),
  })
    .index("by_endpoint_and_created", ["endpointId", "createdAt"])
    .index("by_created", ["createdAt"])
    .index("by_tenant", ["tenantId"]),

  /** iOS devices that can receive push notifications for a signed-in user (APNs). */
  pushDevices: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    /** APNs device token (lowercase hex) on iOS, or FCM registration token on Android. */
    token: v.string(),
    platform: v.optional(v.union(v.literal("ios"), v.literal("android"))),
    environment: v.union(v.literal("production"), v.literal("sandbox")),
    /** The app's bundle id (Debug and Release builds differ); the APNs topic. Unset on older apps. */
    bundleId: v.optional(v.string()),
    createdAt: v.number(),
    lastSeenAt: v.number(),
    /** Set when APNs answers that the token is no longer valid. */
    disabledAt: v.optional(v.number()),
  })
    .index("by_user", ["userId"])
    .index("by_token", ["token"])
    .index("by_tenant", ["tenantId"]),

  /** Groups an identity provider pushes over SCIM, with their directory-people members. */
  scimGroups: defineTable({
    tenantId: v.id("tenants"),
    displayName: v.string(),
    externalId: v.optional(v.string()),
    memberIds: v.array(v.id("directoryPeople")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company", ["tenantId"]),

  /** SCIM bearer tokens (module `scim`). Only the SHA-256 hash is stored. */
  scimTokens: defineTable({
    tenantId: v.id("tenants"),
    prefix: v.string(),
    tokenHash: v.string(),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_company", ["tenantId"]),

  /** One seat of a license, held by a person (account or directory-only) or a device. */
  licenseSeats: defineTable({
    tenantId: v.id("tenants"),
    licenseId: v.id("softwareLicenses"),
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    assetId: v.optional(v.id("assets")),
    holderName: v.string(),
    note: v.optional(v.string()),
    assignedAt: v.number(),
    assignedByUserId: v.optional(v.id("users")),
  })
    .index("by_license", ["licenseId"])
    .index("by_license_asset", ["licenseId", "assetId"])
    .index("by_license_user", ["licenseId", "userId"])
    .index("by_license_person", ["licenseId", "personId"])
    .index("by_company_and_user", ["tenantId", "userId"])
    .index("by_company_and_person", ["tenantId", "personId"])
    .index("by_company_and_asset", ["tenantId", "assetId"]),

  vehicles: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    plate: v.optional(v.string()),
    make: v.optional(v.string()),
    model: v.optional(v.string()),
    year: v.optional(v.number()),
    ownership: vehicleOwnership,
    driverUserId: v.optional(v.id("users")),
    /** A company vehicle may also be an asset. */
    assetId: v.optional(v.id("assets")),
    /** Latest known odometer reading, in `unit`. */
    odometer: v.optional(v.number()),
    unit: distanceUnit,
    serviceIntervalDistance: v.optional(v.number()),
    serviceIntervalMonths: v.optional(v.number()),
    lastServiceOdometer: v.optional(v.number()),
    lastServiceDay: v.optional(v.string()),
    /** Set when the service reminder went out; cleared when service is recorded. */
    serviceNotifiedAt: v.optional(v.number()),
    notes: v.optional(v.string()),
    isArchived: v.boolean(),
    archivedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company_and_archived", ["tenantId", "isArchived"]),

  /** One trip driven for work (#90). */
  mileageTrips: defineTable({
    tenantId: v.id("tenants"),
    day: v.string(),
    driverUserId: v.optional(v.id("users")),
    driverPersonId: v.optional(v.id("directoryPeople")),
    driverName: v.string(),
    projectId: v.optional(v.id("projects")),
    vehicleId: v.optional(v.id("vehicles")),
    fromLocationId: v.optional(v.id("locations")),
    fromText: v.optional(v.string()),
    toLocationId: v.optional(v.id("locations")),
    toText: v.optional(v.string()),
    /** Places visited between `from` and `to`, in order. */
    stops: v.optional(v.array(v.object({ locationId: v.optional(v.id("locations")), text: v.optional(v.string()) }))),
    /** Distance of each leg (from → stops → to) when typed per leg; their sum is `distance` one way. */
    legDistances: v.optional(v.array(v.number())),
    odometerStart: v.optional(v.number()),
    odometerEnd: v.optional(v.number()),
    roundTrip: v.boolean(),
    /** Total distance counted, round trip included, in `unit`. */
    distance: v.number(),
    unit: distanceUnit,
    purpose: v.string(),
    notes: v.optional(v.string()),
    /** The rate used; null when the company had no rate for that day and unit. */
    rateMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    reimbursementMinor: v.optional(v.number()),
    /** Tolls and parking, in `currency` (or `expenseCurrency` when there is no rate). */
    expenseMinor: v.optional(v.number()),
    expenseCurrency: v.optional(v.string()),
    status: entryStatus,
    submittedAt: v.optional(v.number()),
    decidedAt: v.optional(v.number()),
    decidedByUserId: v.optional(v.id("users")),
    rejectReason: v.optional(v.string()),
    paidAt: v.optional(v.number()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_day", ["tenantId", "day"])
    .index("by_company_driver_day", ["tenantId", "driverUserId", "day"])
    .index("by_company_person_day", ["tenantId", "driverPersonId", "day"])
    .index("by_company_status_day", ["tenantId", "status", "day"])
    .index("by_project_and_day", ["projectId", "day"])
    .index("by_vehicle_and_day", ["vehicleId", "day"]),

  /** Time spent on work (#92). */
  timeEntries: defineTable({
    tenantId: v.id("tenants"),
    day: v.string(),
    userId: v.optional(v.id("users")),
    personId: v.optional(v.id("directoryPeople")),
    personName: v.string(),
    projectId: v.optional(v.id("projects")),
    taskId: v.optional(v.id("projectTasks")),
    minutes: v.number(),
    billable: v.boolean(),
    notes: v.optional(v.string()),
    /** Hourly cost used; unset when the company had none. */
    rateMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    costMinor: v.optional(v.number()),
    status: entryStatus,
    submittedAt: v.optional(v.number()),
    decidedAt: v.optional(v.number()),
    decidedByUserId: v.optional(v.id("users")),
    rejectReason: v.optional(v.string()),
    paidAt: v.optional(v.number()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_day", ["tenantId", "day"])
    .index("by_company_user_day", ["tenantId", "userId", "day"])
    .index("by_company_person_day", ["tenantId", "personId", "day"])
    .index("by_company_status_day", ["tenantId", "status", "day"])
    .index("by_project_and_day", ["projectId", "day"]),

  /**
   * Staff self-service hardware requests (#144): new hardware, replacements,
   * and accessories requested by any signed-in staff member. Requests land in
   * Approvals for IT to approve, decline, or mark fulfilled.
   */
  equipmentRequests: defineTable({
    tenantId: v.id("tenants"),
    requesterUserId: v.id("users"),
    kind: equipmentRequestKind,
    title: v.string(),
    details: v.optional(v.string()),
    urgency: equipmentRequestUrgency,
    /** Asset being replaced when kind is "replacement". */
    assetId: v.optional(v.id("assets")),
    /** Optional category requested. */
    categoryId: v.optional(v.id("categories")),
    /** Optional curated catalog item chosen by the requester. */
    catalogItemId: v.optional(v.id("catalogItems")),
    /** Optional PO created from this approved hardware request. */
    purchaseOrderId: v.optional(v.id("purchaseOrders")),
    status: equipmentRequestStatus,
    decidedByUserId: v.optional(v.id("users")),
    decidedAt: v.optional(v.number()),
    decisionNote: v.optional(v.string()),
    fulfilledByUserId: v.optional(v.id("users")),
    fulfilledAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_status", ["tenantId", "status", "createdAt"])
    .index("by_company_and_requester", ["tenantId", "requesterUserId", "createdAt"]),

  /**
   * Fixed-window counters for rate limits (lib/rateLimit.ts). One row per
   * key and window, e.g. "maps:user:<id>" for one hour. Pruned daily.
   */
  rateLimitBuckets: defineTable({
    key: v.string(),
    windowStart: v.number(),
    count: v.number(),
  })
    .index("by_key_and_window", ["key", "windowStart"])
    .index("by_window", ["windowStart"]),

  /** Dynamically registered OAuth 2.1 clients (ChatGPT, Claude, etc.) for /api/mcp. */
  mcpOAuthClients: defineTable({
    clientId: v.string(),
    clientName: v.string(),
    redirectUris: v.array(v.string()),
    grantTypes: v.array(v.string()),
    tokenEndpointAuthMethod: v.string(),
    clientUri: v.optional(v.string()),
    isCimd: v.optional(v.boolean()),
    refreshedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_client_id", ["clientId"])
    .index("by_created", ["createdAt"]),

  /** Short-lived one-time PKCE authorization codes for /oauth/authorize -> /oauth/token. */
  mcpOAuthCodes: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    clientId: v.string(),
    codeHash: v.string(),
    redirectUri: v.string(),
    codeChallenge: v.string(),
    scopes: v.array(v.string()),
    resource: v.optional(v.string()),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_code_hash", ["codeHash"])
    .index("by_company", ["tenantId"])
    .index("by_expires", ["expiresAt"]),

  /** Per-user OAuth 2.1 access and refresh tokens for /api/mcp (hashed at rest). */
  mcpOAuthTokens: defineTable({
    tenantId: v.id("tenants"),
    userId: v.id("users"),
    clientId: v.string(),
    clientName: v.string(),
    accessTokenHash: v.string(),
    refreshTokenHash: v.string(),
    scopes: v.array(v.string()),
    accessExpiresAt: v.number(),
    refreshExpiresAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_access_hash", ["accessTokenHash"])
    .index("by_refresh_hash", ["refreshTokenHash"])
    .index("by_company", ["tenantId"])
    .index("by_company_and_user", ["tenantId", "userId"])
    .index("by_refresh_expires", ["refreshExpiresAt"]),

  /** Personal or company-shared saved asset filter views. */
  savedViews: defineTable({
    tenantId: v.id("tenants"),
    kind: v.literal("assets"),
    name: v.string(),
    filtersJson: v.string(),
    shared: v.boolean(),
    ownerUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_kind", ["tenantId", "kind"])
    .index("by_company_owner", ["tenantId", "ownerUserId"]),

  /** Per-company default label printer size, barcode mode, and printed fields. */
  labelSettings: defineTable({
    tenantId: v.id("tenants"),
    defaultSizeId: extendedLabelSizeId,
    barcodeKind: labelBarcodeKind,
    showTag: v.boolean(),
    showName: v.boolean(),
    showSerial: v.boolean(),
    showModel: v.boolean(),
    showCompany: v.boolean(),
    footerText: v.optional(v.string()),
    updatedByUserId: v.optional(v.id("users")),
    updatedAt: v.number(),
  }).index("by_tenant", ["tenantId"]),

  /** Employee self-audit & asset attestation campaigns. */
  auditCampaigns: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    note: v.optional(v.string()),
    status: auditCampaignStatus,
    dueDay: v.string(),
    scopeLabel: v.string(),
    locationId: v.optional(v.id("locations")),
    categoryId: v.optional(v.id("categories")),
    totalItems: v.number(),
    createdByUserId: v.id("users"),
    closedByUserId: v.optional(v.id("users")),
    closedAt: v.optional(v.number()),
    lastRemindedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_status", ["tenantId", "status"])
    .index("by_company_created", ["tenantId", "createdAt"]),

  /** One asset attestation row per assigned asset included in an audit campaign. */
  auditAttestations: defineTable({
    tenantId: v.id("tenants"),
    campaignId: v.id("auditCampaigns"),
    assetId: v.id("assets"),
    assetTag: v.string(),
    assetName: v.string(),
    assetSerial: v.optional(v.string()),
    locationId: v.optional(v.id("locations")),
    locationName: v.optional(v.string()),
    holderUserId: v.optional(v.id("users")),
    holderPersonId: v.optional(v.id("directoryPeople")),
    holderName: v.string(),
    holderEmail: v.optional(v.string()),
    /** SHA-256 hex hash of the private no-login link token sent to this holder. */
    tokenHash: v.optional(v.string()),
    tokenExpiresAt: v.optional(v.number()),
    status: auditResponseStatus,
    responseNote: v.optional(v.string()),
    respondedAt: v.optional(v.number()),
    respondedVia: v.optional(v.union(v.literal("in_app"), v.literal("email_link"))),
    discrepancyId: v.optional(v.id("discrepancies")),
    resolvedByUserId: v.optional(v.id("users")),
    resolvedAt: v.optional(v.number()),
    resolutionNote: v.optional(v.string()),
    emailedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_campaign", ["campaignId"])
    .index("by_company_and_campaign", ["tenantId", "campaignId"])
    .index("by_company_and_holder_user", ["tenantId", "holderUserId", "status"])
    .index("by_company_and_holder_person", ["tenantId", "holderPersonId", "status"])
    .index("by_token_hash", ["tokenHash"]),

  /** Shadow AI & AI Governance Register (discovered from Entra SaaS + manual entries). */
  aiToolsRegistry: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    nameKey: v.string(),
    source: v.union(v.literal("entra"), v.literal("manual")),
    appId: v.optional(v.string()),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    licenseId: v.optional(v.id("softwareLicenses")),
    category: aiToolCategory,
    approvalStatus: aiToolApprovalStatus,
    riskLevel: aiToolRiskLevel,
    dataClassification: aiDataClassification,
    dpaVerified: v.boolean(),
    zeroRetentionVerified: v.boolean(),
    tenantConsent: v.boolean(),
    scopes: v.array(v.string()),
    userCount: v.number(),
    ownerUserId: v.optional(v.id("users")),
    detectionReason: v.optional(v.string()),
    notes: v.optional(v.string()),
    isArchived: v.boolean(),
    createdByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_archived", ["tenantId", "isArchived"])
    .index("by_company_and_app_id", ["tenantId", "appId"])
    .index("by_company_and_name_key", ["tenantId", "nameKey"]),

  /** Optional BYOK AI risk analysis runs for the AI Governance Register. */
  aiGovernanceRuns: defineTable({
    tenantId: v.id("tenants"),
    status: v.union(v.literal("running"), v.literal("ready"), v.literal("failed")),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    snapshotJson: v.optional(v.string()),
    resultJson: v.optional(v.string()),
    requestedByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company_created", ["tenantId", "createdAt"]),

  /** Fleet Hygiene & Ghost-Asset Detective runs (deterministic + optional BYOK AI). */
  fleetHygieneRuns: defineTable({
    tenantId: v.id("tenants"),
    status: v.union(v.literal("running"), v.literal("ready"), v.literal("failed")),
    mode: v.union(v.literal("deterministic"), v.literal("ai")),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    snapshotJson: v.string(),
    resultJson: v.optional(v.string()),
    decisionsJson: v.optional(v.string()),
    manualNotes: v.optional(v.string()),
    requestedByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company_created", ["tenantId", "createdAt"]),

  /** Stock Demand Forecasting & Smart Replenishment runs (deterministic + optional BYOK AI). */
  stockForecastRuns: defineTable({
    tenantId: v.id("tenants"),
    status: v.union(v.literal("running"), v.literal("ready"), v.literal("failed")),
    mode: v.union(v.literal("deterministic"), v.literal("ai")),
    readBy: v.optional(v.string()),
    error: v.optional(v.string()),
    targetCoverDays: v.number(),
    defaultLeadTimeDays: v.number(),
    snapshotJson: v.string(),
    resultJson: v.optional(v.string()),
    manualNotes: v.optional(v.string()),
    requestedByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company_created", ["tenantId", "createdAt"]),

  /** Asset-to-asset relationships (parent/child hierarchy, dependencies, power/network links). */
  assetRelations: defineTable({
    tenantId: v.id("tenants"),
    sourceAssetId: v.id("assets"),
    targetAssetId: v.id("assets"),
    kind: assetRelationKind,
    note: v.optional(v.string()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_company", ["tenantId"])
    .index("by_source", ["sourceAssetId"])
    .index("by_target", ["targetAssetId"]),

  /** Internal/installed hardware components (RAM, NVMe, optics, GPUs) tracked by quantity. */
  assetComponents: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    category: componentCategory,
    partNumber: v.optional(v.string()),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    locationId: v.optional(v.id("locations")),
    totalQty: v.number(),
    availableQty: v.number(),
    unitCostMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    notes: v.optional(v.string()),
    isArchived: v.boolean(),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_and_archived", ["tenantId", "isArchived"])
    .index("by_company_and_vendor", ["tenantId", "vendorId"]),

  /** Components installed inside a specific parent asset. */
  componentAssignments: defineTable({
    tenantId: v.id("tenants"),
    componentId: v.id("assetComponents"),
    assetId: v.id("assets"),
    quantity: v.number(),
    serialNumber: v.optional(v.string()),
    note: v.optional(v.string()),
    installedByUserId: v.id("users"),
    installedAt: v.number(),
    removedAt: v.optional(v.number()),
    removedByUserId: v.optional(v.id("users")),
  })
    .index("by_company", ["tenantId"])
    .index("by_component", ["componentId"])
    .index("by_asset", ["assetId"]),

  /** Preventive / recurring maintenance schedules for an asset or an entire category. */
  maintenanceSchedules: defineTable({
    tenantId: v.id("tenants"),
    title: v.string(),
    targetType: v.union(v.literal("asset"), v.literal("category")),
    assetId: v.optional(v.id("assets")),
    categoryId: v.optional(v.id("categories")),
    intervalValue: v.number(),
    intervalUnit: pmIntervalUnit,
    leadDays: v.number(),
    nextDueDay: v.string(),
    checklistSteps: v.array(v.string()),
    defaultVendor: v.optional(v.string()),
    defaultVendorId: v.optional(v.id("vendors")),
    blockLoanersWhenOverdue: v.boolean(),
    isActive: v.boolean(),
    lastCompletedAt: v.optional(v.number()),
    lastGeneratedDay: v.optional(v.string()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_active", ["tenantId", "isActive"])
    .index("by_asset", ["assetId"])
    .index("by_category", ["categoryId"]),

  /** Curated standard hardware catalog for staff self-service requests. */
  catalogItems: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    description: v.optional(v.string()),
    specs: v.optional(v.string()),
    kind: equipmentRequestKind,
    categoryId: v.optional(v.id("categories")),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    estimatedCostMinor: v.optional(v.number()),
    currency: v.optional(v.string()),
    kitId: v.optional(v.id("kits")),
    stockItemId: v.optional(v.id("stockItems")),
    departmentTag: v.optional(v.string()),
    isActive: v.boolean(),
    isArchived: v.boolean(),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_company_and_archived", ["tenantId", "isArchived"]),

  /** Unified outbound deployment, vendor RMA, and inbound return shipments. */
  shipments: defineTable({
    tenantId: v.id("tenants"),
    direction: shipmentDirection,
    status: shipmentStatus,
    carrier: shipmentCarrier,
    trackingNumber: v.optional(v.string()),
    trackingUrl: v.optional(v.string()),
    recipientName: v.string(),
    recipientEmail: v.optional(v.string()),
    recipientAddress: v.optional(v.string()),
    recipientUserId: v.optional(v.id("users")),
    recipientPersonId: v.optional(v.id("directoryPeople")),
    vendorId: v.optional(v.id("vendors")),
    rmaId: v.optional(v.id("rmaClaims")),
    lifecycleChecklistId: v.optional(v.id("lifecycleChecklists")),
    assetIds: v.array(v.id("assets")),
    stockLines: v.array(v.object({ stockItemId: v.id("stockItems"), quantity: v.number() })),
    notes: v.optional(v.string()),
    shippedAt: v.optional(v.number()),
    deliveredAt: v.optional(v.number()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company_created", ["tenantId", "createdAt"])
    .index("by_company_status", ["tenantId", "status"])
    .index("by_company_vendor", ["tenantId", "vendorId"]),

  /** No-code IT automation rules (Trigger -> Conditions -> Actions). */
  automationRules: defineTable({
    tenantId: v.id("tenants"),
    name: v.string(),
    trigger: automationTrigger,
    conditions: v.array(automationCondition),
    actions: v.array(automationAction),
    enabled: v.boolean(),
    runCount: v.number(),
    lastRunAt: v.optional(v.number()),
    createdByUserId: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_company", ["tenantId"])
    .index("by_company_trigger_enabled", ["tenantId", "trigger", "enabled"]),

  /** Execution log for automation rules (live runs and dry runs). */
  automationRuns: defineTable({
    tenantId: v.id("tenants"),
    ruleId: v.id("automationRules"),
    ruleName: v.string(),
    trigger: automationTrigger,
    mode: v.union(v.literal("live"), v.literal("dry_run")),
    matchedCount: v.number(),
    actionsExecuted: v.number(),
    status: v.union(v.literal("ok"), v.literal("failed")),
    summary: v.string(),
    error: v.optional(v.string()),
    triggeredByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
  })
    .index("by_company_created", ["tenantId", "createdAt"])
    .index("by_rule_created", ["ruleId", "createdAt"]),

  /** Endpoint security posture & hardware/OS telemetry per asset (Wave 3A). */
  assetTelemetry: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    source: v.union(externalSource, v.literal("manual"), v.literal("api")),
    encryptionState,
    complianceState,
    lastCheckInAt: v.optional(v.number()),
    osName: v.optional(v.string()),
    osVersion: v.optional(v.string()),
    cpuModel: v.optional(v.string()),
    ramGb: v.optional(v.number()),
    storageTotalGb: v.optional(v.number()),
    storageFreeGb: v.optional(v.number()),
    batteryHealthPct: v.optional(v.number()),
    ipAddress: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_asset", ["assetId"])
    .index("by_company", ["tenantId"])
    .index("by_company_compliance", ["tenantId", "complianceState"]),

  /** Installed desktop software per asset matched against softwareLicenses (Wave 3A SAM). */
  assetInstalledSoftware: defineTable({
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    name: v.string(),
    nameKey: v.string(),
    version: v.optional(v.string()),
    publisher: v.optional(v.string()),
    source: v.union(externalSource, v.literal("manual"), v.literal("api")),
    matchedLicenseId: v.optional(v.id("softwareLicenses")),
    updatedAt: v.number(),
  })
    .index("by_asset", ["assetId"])
    .index("by_company", ["tenantId"])
    .index("by_company_name_key", ["tenantId", "nameKey"]),

  /** Shared global OS end-of-life lifecycle cache synced daily from endoflife.date (Wave 3A). */
  osLifecycleCache: defineTable({
    product: v.string(),
    cycle: v.string(),
    eolDay: v.optional(v.string()),
    latest: v.optional(v.string()),
    lts: v.optional(v.boolean()),
    updatedAt: v.number(),
  }).index("by_product_cycle", ["product", "cycle"]),
});
