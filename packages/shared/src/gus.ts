/**
 * Shared types, tool definitions, trace formatting, and approval-preview
 * helpers for Smart GUS (multi-step tool-calling Q&A + clarification +
 * approval-gated operational actions).
 */

import { ASSET_STATUS_LABELS } from "./model";
import { PROJECT_STATUS_LABELS, type CompanyFeature } from "./projects";
import type { Permission } from "./roles";

/** Maximum tool-calling rounds per GUS message before returning a final response. */
export const GUS_MAX_TOOL_ROUNDS = 6;
/** Maximum proposed write actions in a single approval card. */
export const GUS_MAX_PROPOSED_ACTIONS = 10;
/** How long a pending GUS action plan remains valid before expiring (30 min). */
export const GUS_PLAN_TTL_MS = 30 * 60_000;
/** Max characters in a single user message to GUS. */
export const GUS_MAX_MESSAGE_CHARS = 1200;
/** Max prior conversation messages passed as context. */
export const GUS_MAX_HISTORY_TURNS = 10;

export const GUS_RECORD_KINDS = ["asset", "stock", "license", "project", "contract"] as const;
export type GusRecordKind = (typeof GUS_RECORD_KINDS)[number];

export const GUS_PLAN_STATUSES = ["pending", "applied", "cancelled", "failed", "expired"] as const;
export type GusPlanStatus = (typeof GUS_PLAN_STATUSES)[number];

export const GUS_READ_TOOL_NAMES = [
  "nidus_overview",
  "list_locations",
  "list_categories",
  "search_people",
  "search_assets",
  "get_asset",
  "search_projects",
  "get_project",
  "search_stock",
  "list_repairs",
  "search_licenses",
  "search_contracts",
  "list_loaners",
  "list_refresh_forecast",
  "list_vendors",
  "search_purchase_orders",
  "list_discovery_queue",
  "search_tickets",
  "list_audit_campaigns",
  "list_ai_tools",
  "stock_forecast_summary",
] as const;

export const GUS_WRITE_TOOL_NAMES = [
  "create_asset",
  "update_asset",
  "assign_asset",
  "return_asset",
  "move_stock",
  "open_repair",
  "close_repair",
  "create_project",
  "update_project",
  "add_project_task",
  "complete_project_task",
  "link_asset_to_project",
  "create_contract",
  "update_contract",
  "create_license",
  "update_license",
  "schedule_checkout",
  "reserve_loaner",
] as const;

export const GUS_CLARIFY_TOOL_NAME = "ask_clarification" as const;

export type GusReadToolName = (typeof GUS_READ_TOOL_NAMES)[number];
export type GusWriteToolName = (typeof GUS_WRITE_TOOL_NAMES)[number];
export type GusToolName = GusReadToolName | GusWriteToolName | typeof GUS_CLARIFY_TOOL_NAME;

export type GusToolDef = {
  name: GusToolName;
  kind: "read" | "write" | "clarify";
  title: string;
  description: string;
  /** Every listed permission is required (empty = any GUS user). */
  permissions?: readonly Permission[];
  /** Optional enabled company module required for this tool. */
  feature?: CompanyFeature;
  /** True when the tool requires company-wide (all-locations) access. */
  requiresAllLocations?: boolean;
  inputSchema: Record<string, unknown>;
};

export type GusTraceStep = {
  id: string;
  tool: string;
  label: string;
  detail: string;
  kind: "read" | "propose" | "clarify";
  status: "ok" | "error";
};

export type GusFieldDiff = {
  field: string;
  before: string | null;
  after: string | null;
};

export type GusTargetRef = {
  kind: GusRecordKind;
  id: string;
  label: string;
};

export type GusProposedAction = {
  id: string;
  tool: GusWriteToolName;
  title: string;
  summary: string;
  target: GusTargetRef | null;
  changes: GusFieldDiff[];
  warnings: string[];
  args: Record<string, unknown>;
};

export type GusActionOutcome = {
  actionId: string;
  tool: GusWriteToolName;
  title: string;
  status: "applied" | "skipped" | "failed";
  message: string;
  record: GusTargetRef | null;
};

export type GusRecordCard = {
  id: string;
  kind: GusRecordKind;
  title: string;
  detail: string;
  date: string;
  cost: string;
};

export type GusPlanSummary = {
  planId: string;
  status: GusPlanStatus;
  summary: string;
  actions: GusProposedAction[];
  results: GusActionOutcome[];
  error: string | null;
  expiresAt: number;
  createdAt: number;
  decidedAt: number | null;
};

export const GUS_TOOLS: readonly GusToolDef[] = [
  // ------------------------------------------------------------------ clarify
  {
    name: "ask_clarification",
    kind: "clarify",
    title: "Ask user for clarification",
    description:
      "Ask the user a concise clarifying question whenever a request is ambiguous, missing required details, or matches multiple people, assets, locations, categories, or projects. Supply up to 6 short clickable options when helpful so the user can pick with one click.",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string", description: "Clear, direct question for the user." },
        reason: { type: "string", description: "Optional brief context explaining what you checked or found." },
        options: {
          type: "array",
          items: { type: "string" },
          description: "Optional short clickable reply choices (up to 6).",
        },
      },
    },
  },

  // ------------------------------------------------------------------ read
  {
    name: "nidus_overview",
    kind: "read",
    title: "Workspace overview",
    description:
      "Get a summary of this company's Nidus workspace: enabled modules, counts of permitted assets/projects/stock, locations, and categories.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_locations",
    kind: "read",
    title: "List locations",
    description: "List active offices, rooms, sites, and storage locations the user can access.",
    permissions: ["assets.read"],
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional fuzzy filter on location name, code, or path." },
      },
    },
  },
  {
    name: "list_categories",
    kind: "read",
    title: "List categories",
    description: "List active asset and stock categories.",
    permissions: ["assets.read"],
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["asset", "stock", "both"], description: "Optional filter by kind." },
      },
    },
  },
  {
    name: "search_people",
    kind: "read",
    title: "Search people",
    description: "Search active Nidus users and synced directory people by name, email, department, or title.",
    permissions: ["people.read"],
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Name, email, title, or department (fuzzy matched)." },
        limit: { type: "integer", description: "Max results (1-50, default 20)." },
      },
    },
  },
  {
    name: "search_assets",
    kind: "read",
    title: "Search assets",
    description:
      "Search and filter non-archived IT assets by query (tag, name, make, model, serial, vendor, category), status, location, holder, category, linked project, purchase date range, or warranty expiration range.",
    permissions: ["assets.read"],
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Fuzzy search across tag, name, make, model, vendor, serial, and category." },
        status: { type: "string", enum: ["in_stock", "assigned", "in_repair", "retired", "lost", "pending"] },
        location: { type: "string", description: "Location name, code, or path." },
        holder: { type: "string", description: "Assigned person or holder name." },
        category: { type: "string", description: "Category name." },
        project: { type: "string", description: "Linked project name or code." },
        purchasedAfter: { type: "string", description: "Inclusive YYYY-MM-DD lower bound on purchase date." },
        purchasedBefore: { type: "string", description: "Inclusive YYYY-MM-DD upper bound on purchase date." },
        warrantyAfter: { type: "string", description: "Inclusive YYYY-MM-DD lower bound on warranty expiration." },
        warrantyBefore: { type: "string", description: "Inclusive YYYY-MM-DD upper bound on warranty expiration." },
        limit: { type: "integer", description: "Max results (1-50, default 25)." },
      },
    },
  },
  {
    name: "get_asset",
    kind: "read",
    title: "Inspect asset details",
    description:
      "Get full details for one asset by assetTag or assetId, including current status, condition, location, holder, serials, purchase cost, warranty, linked projects, recent repairs, and scheduled checkout hold.",
    permissions: ["assets.read"],
    inputSchema: {
      type: "object",
      properties: {
        assetTag: { type: "string", description: "Asset tag (also resolves former tag aliases)." },
        assetId: { type: "string", description: "Nidus asset ID." },
      },
    },
  },
  {
    name: "search_projects",
    kind: "read",
    title: "Search projects",
    description: "Search IT projects by name, code, description, status (open, planned, active, on_hold, done, cancelled), location, or owner.",
    permissions: ["projects.read"],
    feature: "projects",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        status: { type: "string", enum: ["open", "planned", "active", "on_hold", "done", "cancelled"] },
        location: { type: "string" },
        owner: { type: "string" },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "get_project",
    kind: "read",
    title: "Inspect project details",
    description: "Get full details for one project (by projectId, code, or name), including checklist tasks, linked assets, owner, budget, and locations.",
    permissions: ["projects.read"],
    feature: "projects",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        code: { type: "string" },
        name: { type: "string" },
      },
    },
  },
  {
    name: "search_stock",
    kind: "read",
    title: "Search stock",
    description: "Search consumable/quantity stock items, on-hand counts by location, and reorder points.",
    permissions: ["inventory.read"],
    feature: "inventory",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Fuzzy match on SKU, name, description, or category." },
        location: { type: "string" },
        lowStockOnly: { type: "boolean", description: "Only return items at or below their reorder point." },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "list_repairs",
    kind: "read",
    title: "List repairs",
    description: "List non-cancelled repair and maintenance records, optionally filtered by status (open, done), assetTag, or query.",
    permissions: ["assets.read"],
    feature: "maintenance",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "done"] },
        assetTag: { type: "string" },
        query: { type: "string" },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "search_licenses",
    kind: "read",
    title: "Search software licenses",
    description: "Search software licenses and SaaS subscriptions with assigned seats, renewal dates, and annual spend.",
    permissions: ["assets.read"],
    feature: "licenses",
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        renewAfter: { type: "string", description: "YYYY-MM-DD" },
        renewBefore: { type: "string", description: "YYYY-MM-DD" },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "search_contracts",
    kind: "read",
    title: "Search contracts",
    description: "Search support, maintenance, lease, warranty, and service contracts with renewal state and covered asset counts.",
    permissions: ["assets.read"],
    feature: "contracts",
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        state: { type: "string", enum: ["active", "decide_soon", "decision_passed", "ended"] },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "list_loaners",
    kind: "read",
    title: "List loaners",
    description: "List active checked-out, reserved, or overdue loaner devices.",
    permissions: ["assets.read"],
    feature: "loaners",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["checked_out", "reserved", "overdue"] },
        borrower: { type: "string" },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "list_refresh_forecast",
    kind: "read",
    title: "Hardware refresh forecast",
    description: "List eligible owned equipment due for hardware refresh by policy due date and replacement estimate.",
    permissions: ["assets.read", "reports.read"],
    feature: "reports",
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      properties: {
        dueAfter: { type: "string", description: "Inclusive YYYY-MM-DD lower bound." },
        dueBefore: { type: "string", description: "Inclusive YYYY-MM-DD upper bound." },
        query: { type: "string" },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "list_vendors",
    kind: "read",
    title: "Search vendors",
    description: "Search company vendors (hardware OEMs, resellers, software, repair depots) with support and RMA contacts.",
    permissions: ["assets.read"],
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Fuzzy match on vendor name, alias, or kind." },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "search_purchase_orders",
    kind: "read",
    title: "Search purchase orders",
    description: "Search hardware and stock purchase orders by PO number, vendor, cost center, or status.",
    permissions: ["assets.write"],
    feature: "invoices",
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "PO number, vendor, or cost center." },
        status: { type: "string", enum: ["ordered", "partial", "received", "cancelled"] },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "list_discovery_queue",
    kind: "read",
    title: "List discovery candidates",
    description: "List pending, conflicting, or recently discovered MDM/LAN devices waiting for IT review.",
    permissions: ["discovery.read"],
    feature: "discovery",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "conflict", "approved", "ignored"] },
        query: { type: "string", description: "Device name, serial, model, IP, or source." },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "search_tickets",
    kind: "read",
    title: "Search support tickets",
    description: "Search synced support tickets (Freshdesk, HaloPSA, ConnectWise, Autotask, Zendesk, JSM) by subject, provider, or classification.",
    permissions: ["support.read"],
    feature: "support",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        classification: { type: "string", enum: ["unclassified", "hardware", "software", "access", "request", "duplicate", "not_asset"] },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "list_audit_campaigns",
    kind: "read",
    title: "List self-audit campaigns",
    description: "List employee self-audit / asset attestation campaigns with completion rates, due dates, and open issues.",
    permissions: ["assets.read"],
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "closed", "cancelled"] },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "list_ai_tools",
    kind: "read",
    title: "List AI Governance Register",
    description: "List discovered and registered AI tools with approval status, risk level, DPA verification, and user counts.",
    permissions: ["assets.read"],
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      properties: {
        approvalStatus: { type: "string", enum: ["under_review", "approved", "restricted", "prohibited"] },
        riskLevel: { type: "string", enum: ["low", "medium", "high", "critical"] },
        query: { type: "string" },
        limit: { type: "integer" },
      },
    },
  },
  {
    name: "stock_forecast_summary",
    kind: "read",
    title: "Stock demand forecast",
    description: "Get deterministic stock burn velocity, days of cover, upcoming stockouts, and suggested reorder quantities.",
    permissions: ["inventory.read"],
    feature: "inventory",
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      properties: {
        risk: { type: "string", enum: ["stockout_now", "critical", "soon", "dead_stock", "healthy"] },
        query: { type: "string" },
        limit: { type: "integer" },
      },
    },
  },

  // ------------------------------------------------------------------ write (approval-gated!)
  {
    name: "create_asset",
    kind: "write",
    title: "Create asset",
    description:
      "Propose creating a new IT asset (requires user approval before saving). Always check list_categories and list_locations first if unsure about exact category/location names.",
    permissions: ["assets.write"],
    inputSchema: {
      type: "object",
      required: ["assetTag", "name", "category"],
      properties: {
        assetTag: { type: "string", description: "Unique asset tag, e.g. LAP-0042." },
        name: { type: "string", description: "Asset display name." },
        category: { type: "string", description: "Active asset category name or ID." },
        make: { type: "string" },
        model: { type: "string" },
        serials: { type: "array", items: { type: "string" }, description: "Serial numbers (first is primary)." },
        condition: { type: "string", enum: ["new", "good", "fair", "poor"] },
        status: { type: "string", enum: ["in_stock", "in_repair", "retired", "lost", "pending"] },
        location: { type: "string", description: "Location name, code, path, or ID." },
        purchaseDate: { type: "string", description: "YYYY-MM-DD" },
        purchaseCostMinor: { type: "integer", description: "Cost in minor units (e.g. 129900 for $1,299.00)." },
        purchaseCurrency: { type: "string", description: "3-letter ISO currency code, e.g. USD." },
        vendor: { type: "string" },
        costCenter: { type: "string" },
        warrantyExpires: { type: "string", description: "YYYY-MM-DD" },
        notes: { type: "string" },
      },
    },
  },
  {
    name: "update_asset",
    kind: "write",
    title: "Update asset",
    description:
      "Propose updating fields on an existing asset (requires user approval). Always inspect the asset first with get_asset or search_assets. Never use status=assigned here; use assign_asset instead.",
    permissions: ["assets.write"],
    inputSchema: {
      type: "object",
      properties: {
        assetTag: { type: "string" },
        assetId: { type: "string" },
        newAssetTag: { type: "string" },
        name: { type: "string" },
        category: { type: "string" },
        make: { type: "string" },
        model: { type: "string" },
        condition: { type: "string", enum: ["new", "good", "fair", "poor"] },
        status: { type: "string", enum: ["in_stock", "in_repair", "retired", "lost", "pending"] },
        location: { type: "string" },
        purchaseDate: { type: "string", description: "YYYY-MM-DD" },
        purchaseCostMinor: { type: "integer" },
        purchaseCurrency: { type: "string" },
        vendor: { type: "string" },
        costCenter: { type: "string" },
        warrantyExpires: { type: "string", description: "YYYY-MM-DD" },
        notes: { type: "string" },
      },
    },
  },
  {
    name: "assign_asset",
    kind: "write",
    title: "Assign asset",
    description:
      "Propose assigning an unassigned, unheld asset to a person (by email, name, userId, or personId) or to a shared location (requires user approval).",
    permissions: ["assets.assign"],
    inputSchema: {
      type: "object",
      properties: {
        assetTag: { type: "string" },
        assetId: { type: "string" },
        assignee: { type: "string", description: "Person's email or full name." },
        assigneeUserId: { type: "string" },
        assigneePersonId: { type: "string" },
        assigneeLocation: { type: "string", description: "Shared location name/code/ID instead of a person." },
        notes: { type: "string" },
      },
    },
  },
  {
    name: "return_asset",
    kind: "write",
    title: "Return asset to stock",
    description:
      "Propose checking in / returning an assigned asset back to in_stock, optionally updating return condition and destination location (requires user approval).",
    permissions: ["assets.assign"],
    inputSchema: {
      type: "object",
      properties: {
        assetTag: { type: "string" },
        assetId: { type: "string" },
        location: { type: "string", description: "Optional destination location name, code, or ID." },
        returnCondition: { type: "string", enum: ["new", "good", "fair", "poor"] },
        notes: { type: "string" },
      },
    },
  },
  {
    name: "move_stock",
    kind: "write",
    title: "Move stock",
    description:
      "Propose a stock receipt, issue, return, transfer, or adjustment (requires user approval). Check search_stock and list_locations first.",
    permissions: ["inventory.write"],
    feature: "inventory",
    inputSchema: {
      type: "object",
      required: ["movementType", "quantity"],
      properties: {
        sku: { type: "string" },
        stockItemId: { type: "string" },
        name: { type: "string" },
        movementType: { type: "string", enum: ["receipt", "issue", "return", "transfer", "adjustment"] },
        quantity: { type: "integer", description: "Positive integer (negative allowed only for adjustment)." },
        fromLocation: { type: "string", description: "Source location (for issue/transfer)." },
        toLocation: { type: "string", description: "Destination location (for receipt/return/transfer/adjustment)." },
        recipient: { type: "string", description: "Optional recipient name or email (for issue)." },
        project: { type: "string", description: "Optional project name/code (for issue)." },
        reason: { type: "string" },
      },
    },
  },
  {
    name: "open_repair",
    kind: "write",
    title: "Open repair record",
    description: "Propose opening a repair or maintenance record on an asset (requires user approval).",
    permissions: ["assets.write"],
    feature: "maintenance",
    inputSchema: {
      type: "object",
      required: ["title"],
      properties: {
        assetTag: { type: "string" },
        assetId: { type: "string" },
        kind: { type: "string", enum: ["repair", "maintenance", "upgrade", "inspection"] },
        title: { type: "string" },
        vendor: { type: "string" },
        reference: { type: "string" },
        markInRepair: { type: "boolean", description: "Set an unassigned asset's status to in_repair." },
      },
    },
  },
  {
    name: "close_repair",
    kind: "write",
    title: "Close repair record",
    description: "Propose closing an open repair or maintenance record as done or cancelled (requires user approval).",
    permissions: ["assets.write"],
    feature: "maintenance",
    inputSchema: {
      type: "object",
      required: ["recordId", "outcome"],
      properties: {
        recordId: { type: "string" },
        outcome: { type: "string", enum: ["done", "cancelled"] },
        resolution: { type: "string" },
        costMinor: { type: "integer", description: "Cost in minor units." },
        currency: { type: "string", description: "3-letter ISO currency code." },
      },
    },
  },
  {
    name: "create_project",
    kind: "write",
    title: "Create project",
    description: "Propose creating a new IT project (requires user approval).",
    permissions: ["projects.write"],
    feature: "projects",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        code: { type: "string", description: "Optional uppercase code like REFRESH-2026." },
        description: { type: "string" },
        status: { type: "string", enum: ["planned", "active", "on_hold", "done", "cancelled"] },
        owner: { type: "string", description: "Owner name or email (must be a Nidus user)." },
        locations: { type: "array", items: { type: "string" } },
        startDay: { type: "string", description: "YYYY-MM-DD" },
        dueDay: { type: "string", description: "YYYY-MM-DD" },
        costCenter: { type: "string" },
        budgetMinor: { type: "integer" },
        budgetCurrency: { type: "string" },
      },
    },
  },
  {
    name: "update_project",
    kind: "write",
    title: "Update project",
    description: "Propose updating an existing project's status, name, description, dates, cost center, or budget (requires user approval).",
    permissions: ["projects.write"],
    feature: "projects",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        code: { type: "string" },
        projectName: { type: "string", description: "Current project name to look up." },
        name: { type: "string", description: "New project name." },
        description: { type: "string" },
        status: { type: "string", enum: ["planned", "active", "on_hold", "done", "cancelled"] },
        startDay: { type: "string", description: "YYYY-MM-DD" },
        dueDay: { type: "string", description: "YYYY-MM-DD" },
        costCenter: { type: "string" },
        budgetMinor: { type: "integer" },
        budgetCurrency: { type: "string" },
      },
    },
  },
  {
    name: "add_project_task",
    kind: "write",
    title: "Add project task",
    description: "Propose adding a checklist task to a project (requires user approval).",
    permissions: ["projects.write"],
    feature: "projectTasks",
    inputSchema: {
      type: "object",
      required: ["title"],
      properties: {
        projectId: { type: "string" },
        project: { type: "string", description: "Project code or name." },
        title: { type: "string" },
        notes: { type: "string" },
        assignee: { type: "string", description: "Assignee name or email." },
        dueDay: { type: "string", description: "YYYY-MM-DD" },
      },
    },
  },
  {
    name: "complete_project_task",
    kind: "write",
    title: "Update project task",
    description: "Propose marking a project task done or reopening it (requires user approval).",
    permissions: ["projects.write"],
    feature: "projectTasks",
    inputSchema: {
      type: "object",
      required: ["taskId"],
      properties: {
        taskId: { type: "string" },
        done: { type: "boolean", description: "Defaults to true." },
      },
    },
  },
  {
    name: "link_asset_to_project",
    kind: "write",
    title: "Link asset to project",
    description: "Propose linking an asset to a project (requires user approval).",
    permissions: ["projects.write"],
    feature: "projects",
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        project: { type: "string" },
        assetTag: { type: "string" },
        assetId: { type: "string" },
        role: { type: "string", enum: ["deployed", "replaced", "loaned", "other"] },
        note: { type: "string" },
      },
    },
  },
  {
    name: "create_contract",
    kind: "write",
    title: "Create contract",
    description: "Propose creating a new support, maintenance, lease, warranty, or service contract (requires user approval).",
    permissions: ["assets.write"],
    feature: "contracts",
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      required: ["name", "kind"],
      properties: {
        name: { type: "string" },
        vendor: { type: "string" },
        kind: { type: "string", enum: ["support", "maintenance", "lease", "warranty", "service", "other"] },
        reference: { type: "string" },
        startDay: { type: "string", description: "YYYY-MM-DD" },
        endDay: { type: "string", description: "YYYY-MM-DD" },
        noticeDays: { type: "integer" },
        autoRenews: { type: "boolean" },
        costMinor: { type: "integer" },
        currency: { type: "string" },
        billing: { type: "string", enum: ["monthly", "yearly", "one_time"] },
        notes: { type: "string" },
      },
    },
  },
  {
    name: "update_contract",
    kind: "write",
    title: "Update contract",
    description: "Propose updating fields on an existing contract (requires user approval).",
    permissions: ["assets.write"],
    feature: "contracts",
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      properties: {
        contractId: { type: "string" },
        contractName: { type: "string", description: "Current contract name to look up." },
        name: { type: "string", description: "New contract name." },
        vendor: { type: "string" },
        kind: { type: "string", enum: ["support", "maintenance", "lease", "warranty", "service", "other"] },
        reference: { type: "string" },
        startDay: { type: "string", description: "YYYY-MM-DD" },
        endDay: { type: "string", description: "YYYY-MM-DD" },
        noticeDays: { type: "integer" },
        autoRenews: { type: "boolean" },
        costMinor: { type: "integer" },
        currency: { type: "string" },
        billing: { type: "string", enum: ["monthly", "yearly", "one_time"] },
        notes: { type: "string" },
      },
    },
  },
  {
    name: "create_license",
    kind: "write",
    title: "Create software license",
    description: "Propose creating a new software license or SaaS subscription (requires user approval).",
    permissions: ["assets.write"],
    feature: "licenses",
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      required: ["name", "kind"],
      properties: {
        name: { type: "string" },
        vendor: { type: "string" },
        kind: { type: "string", enum: ["saas", "perpetual", "volume", "other"] },
        seats: { type: "integer" },
        costMinor: { type: "integer" },
        currency: { type: "string" },
        billing: { type: "string", enum: ["monthly", "yearly", "one_time"] },
        renewalDay: { type: "string", description: "YYYY-MM-DD" },
        autoRenews: { type: "boolean" },
        notes: { type: "string" },
      },
    },
  },
  {
    name: "update_license",
    kind: "write",
    title: "Update software license",
    description: "Propose updating fields on an existing software license or SaaS subscription (requires user approval).",
    permissions: ["assets.write"],
    feature: "licenses",
    requiresAllLocations: true,
    inputSchema: {
      type: "object",
      properties: {
        licenseId: { type: "string" },
        licenseName: { type: "string", description: "Current license name to look up." },
        name: { type: "string", description: "New license name." },
        vendor: { type: "string" },
        kind: { type: "string", enum: ["saas", "perpetual", "volume", "other"] },
        seats: { type: "integer" },
        costMinor: { type: "integer" },
        currency: { type: "string" },
        billing: { type: "string", enum: ["monthly", "yearly", "one_time"] },
        renewalDay: { type: "string", description: "YYYY-MM-DD" },
        autoRenews: { type: "boolean" },
        notes: { type: "string" },
      },
    },
  },
  {
    name: "schedule_checkout",
    kind: "write",
    title: "Schedule future checkout",
    description: "Propose scheduling an unheld in-stock asset for automatic handover on a future YYYY-MM-DD date (requires user approval).",
    permissions: ["assets.assign"],
    inputSchema: {
      type: "object",
      required: ["scheduledDay"],
      properties: {
        assetTag: { type: "string" },
        assetId: { type: "string" },
        assignee: { type: "string", description: "Person's name or email." },
        assigneeLocation: { type: "string", description: "Shared location name if assigning to a room/place." },
        scheduledDay: { type: "string", description: "Future YYYY-MM-DD handover date." },
        notes: { type: "string" },
      },
    },
  },
  {
    name: "reserve_loaner",
    kind: "write",
    title: "Reserve loaner device",
    description: "Propose reserving a loaner-pool asset for a date/time window (requires user approval).",
    permissions: ["assets.assign"],
    feature: "loaners",
    inputSchema: {
      type: "object",
      required: ["startDay", "endDay"],
      properties: {
        assetTag: { type: "string" },
        assetId: { type: "string" },
        borrower: { type: "string", description: "Borrower name or email (defaults to signed-in user)." },
        startDay: { type: "string", description: "Start date YYYY-MM-DD." },
        endDay: { type: "string", description: "Return date YYYY-MM-DD." },
        purpose: { type: "string" },
      },
    },
  },
];

export function gusToolByName(name: string): GusToolDef | undefined {
  return GUS_TOOLS.find((tool) => tool.name === name);
}

/** Filters GUS tools to the exact set allowed by live permissions, enabled modules, location scope, and admin toggle. */
export function allowedGusTools(
  permissions: readonly Permission[],
  features: readonly CompanyFeature[],
  allLocations: boolean,
  actionsEnabled: boolean,
): GusToolDef[] {
  const permSet = new Set(permissions);
  const featSet = new Set(features);
  return GUS_TOOLS.filter((tool) => {
    if (tool.kind === "write" && !actionsEnabled) return false;
    if (tool.requiresAllLocations && !allLocations) return false;
    if (tool.feature && !featSet.has(tool.feature)) return false;
    if (tool.permissions && !tool.permissions.every((p) => permSet.has(p))) return false;
    return true;
  });
}

export function isGusWriteTool(name: string): name is GusWriteToolName {
  return (GUS_WRITE_TOOL_NAMES as readonly string[]).includes(name);
}

const GUS_STATUS_LABELS: Record<string, string> = {
  ...ASSET_STATUS_LABELS,
  ...PROJECT_STATUS_LABELS,
  active: "Active",
  decide_soon: "Decide soon",
  decision_passed: "Decision passed",
  ended: "Ended",
  open: "Open",
  done: "Done",
  cancelled: "Cancelled",
  checked_out: "Checked out",
  reserved: "Reserved",
  overdue: "Overdue",
  new: "New",
  good: "Good",
  fair: "Fair",
  poor: "Poor",
};

const MONEY_TEXT_RE = /^([A-Z]{3})\s+(-?\d[\d,]*(?:\.\d{1,2})?)$/;

/** Converts raw backend enum statuses (e.g. `in_stock`, `assigned`) into readable labels. */
export function humanizeGusStatus(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  return GUS_STATUS_LABELS[trimmed.toLowerCase()] ?? trimmed;
}

/** Formats `USD 1399.00` into a clean display currency like `$1,399.00`. */
export function formatGusMoney(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const match = MONEY_TEXT_RE.exec(trimmed);
  if (!match) return trimmed;
  const currency = match[1]!;
  const numeric = Number(match[2]!.replace(/,/g, ""));
  if (!Number.isFinite(numeric)) return trimmed;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(numeric);
  } catch {
    return trimmed;
  }
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function joinDistinctTitle(primary: unknown, secondary: unknown, fallback?: unknown): string {
  const p = cleanText(primary);
  const s = cleanText(secondary);
  const f = cleanText(fallback);
  if (p && s && p.toLowerCase() !== s.toLowerCase()) return `${p} · ${s}`;
  if (p && f && p.toLowerCase() !== f.toLowerCase()) return `${p} · ${f}`;
  return p || s || f;
}

function assetDescriptor(item: Record<string, unknown>): string {
  const make = cleanText(item.make);
  const model = cleanText(item.model);
  if (make && model) {
    return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
  }
  return make || model || cleanText(item.category);
}

function labelDate(prefix: string, raw: unknown): string {
  const d = cleanText(raw);
  return d ? `${prefix} ${d}` : "";
}

export function formatGusDiffValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  const text = String(value).trim();
  return text || null;
}

/** Produces a concise, user-friendly "What GUS did" trace entry for one tool invocation. */
export function summarizeGusToolCall(
  id: string,
  toolName: string,
  args: Record<string, unknown>,
  outcome: { ok: true; data?: Record<string, unknown>; proposal?: GusProposedAction } | { ok: false; error: string },
): GusTraceStep {
  const def = gusToolByName(toolName);
  const kind: GusTraceStep["kind"] =
    toolName === GUS_CLARIFY_TOOL_NAME ? "clarify" : def?.kind === "write" ? "propose" : "read";

  if (!outcome.ok) {
    return {
      id,
      tool: toolName,
      label: def?.title ?? toolName,
      detail: outcome.error.slice(0, 180),
      kind,
      status: "error",
    };
  }

  if (toolName === GUS_CLARIFY_TOOL_NAME) {
    return {
      id,
      tool: toolName,
      label: "Asked for clarification",
      detail: String(args.question ?? "").slice(0, 140),
      kind: "clarify",
      status: "ok",
    };
  }

  if (outcome.proposal) {
    return {
      id,
      tool: toolName,
      label: `Drafted: ${outcome.proposal.title}`,
      detail: "Staged for your approval (not applied yet)",
      kind: "propose",
      status: "ok",
    };
  }

  const data = outcome.data ?? {};
  const queryArg =
    typeof args.query === "string" && args.query.trim()
      ? `“${args.query.trim()}”`
      : typeof args.assetTag === "string" && args.assetTag.trim()
        ? args.assetTag.trim()
        : typeof args.name === "string" && args.name.trim()
          ? `“${args.name.trim()}”`
          : typeof args.code === "string" && args.code.trim()
            ? args.code.trim()
            : typeof args.location === "string" && args.location.trim()
              ? args.location.trim()
              : typeof args.holder === "string" && args.holder.trim()
                ? args.holder.trim()
                : "";

  const total =
    typeof data.totalMatches === "number"
      ? data.totalMatches
      : typeof data.count === "number"
        ? data.count
        : null;

  let detail = "";
  if (toolName === "nidus_overview") {
    detail = "Loaded workspace modules, counts, locations, and categories";
  } else if (toolName === "get_asset" && typeof data.assetTag === "string") {
    detail = joinDistinctTitle(data.assetTag, data.name, assetDescriptor(data));
  } else if (toolName === "get_project" && typeof data.name === "string") {
    detail = `${data.name}${typeof data.status === "string" ? ` (${humanizeGusStatus(data.status)})` : ""}`;
  } else if (total !== null) {
    detail = `${queryArg ? `${queryArg} · ` : ""}${total} ${total === 1 ? "match" : "matches"}`;
  } else if (queryArg) {
    detail = queryArg;
  } else {
    detail = "Completed";
  }

  return {
    id,
    tool: toolName,
    label: def?.title ?? toolName,
    detail: detail.slice(0, 180),
    kind: "read",
    status: "ok",
  };
}

/** Extracts grounded clickable record cards from a GUS read tool output. */
export function extractGusRecords(toolName: string, data: unknown): GusRecordCard[] {
  if (!data || typeof data !== "object") return [];
  const obj = data as Record<string, unknown>;
  const out: GusRecordCard[] = [];

  const push = (row: GusRecordCard) => {
    if (row.id && row.title) out.push(row);
  };

  if (toolName === "get_asset" && typeof obj.id === "string") {
    const loc = obj.location && typeof obj.location === "object" ? String((obj.location as { name?: string }).name ?? "") : "";
    const holder = obj.holder && typeof obj.holder === "object" ? String((obj.holder as { name?: string }).name ?? "") : "";
    push({
      id: obj.id,
      kind: "asset",
      title: joinDistinctTitle(obj.assetTag, obj.name, assetDescriptor(obj)),
      detail: [humanizeGusStatus(obj.status), holder, loc].filter(Boolean).join(" · "),
      date: labelDate("Warranty", obj.warrantyExpires),
      cost: formatGusMoney(obj.purchaseCost),
    });
  } else if (toolName === "search_assets" && Array.isArray(obj.assets)) {
    for (const item of obj.assets as Array<Record<string, unknown>>) {
      if (typeof item.id !== "string") continue;
      push({
        id: item.id,
        kind: "asset",
        title: joinDistinctTitle(item.assetTag, item.name, assetDescriptor(item)),
        detail: [humanizeGusStatus(item.status), cleanText(item.holder), cleanText(item.location)].filter(Boolean).join(" · "),
        date: labelDate("Warranty", item.warrantyExpires),
        cost: formatGusMoney(item.purchaseCost),
      });
    }
  } else if (toolName === "list_refresh_forecast" && Array.isArray(obj.assets)) {
    for (const item of obj.assets as Array<Record<string, unknown>>) {
      if (typeof item.id !== "string") continue;
      push({
        id: item.id,
        kind: "asset",
        title: joinDistinctTitle(item.assetTag, item.name, assetDescriptor(item)),
        detail: [cleanText(item.category), cleanText(item.priceSource)].filter(Boolean).join(" · "),
        date: labelDate("Refresh", item.dueDay),
        cost: formatGusMoney(item.estimate),
      });
    }
  } else if (toolName === "search_stock" && Array.isArray(obj.stock)) {
    for (const item of obj.stock as Array<Record<string, unknown>>) {
      if (typeof item.id !== "string") continue;
      push({
        id: item.id,
        kind: "stock",
        title: joinDistinctTitle(item.sku, item.name),
        detail: `${String(item.onHand ?? 0)} ${String(item.unit ?? "each")} on hand${item.lowStock ? " · Low stock" : ""}`,
        date: "",
        cost: "",
      });
    }
  } else if (toolName === "search_projects" && Array.isArray(obj.projects)) {
    for (const item of obj.projects as Array<Record<string, unknown>>) {
      if (typeof item.id !== "string") continue;
      push({
        id: item.id,
        kind: "project",
        title: joinDistinctTitle(item.code, item.name),
        detail: [cleanText(item.statusLabel) || humanizeGusStatus(item.status), cleanText(item.owner)].filter(Boolean).join(" · "),
        date: labelDate("Due", item.dueDay),
        cost: formatGusMoney(item.budget),
      });
    }
  } else if (toolName === "get_project" && typeof obj.id === "string") {
    push({
      id: obj.id,
      kind: "project",
      title: joinDistinctTitle(obj.code, obj.name),
      detail: [humanizeGusStatus(obj.status), cleanText(obj.owner)].filter(Boolean).join(" · "),
      date: labelDate("Due", obj.dueDay),
      cost: formatGusMoney(obj.budget),
    });
  } else if (toolName === "search_contracts" && Array.isArray(obj.contracts)) {
    for (const item of obj.contracts as Array<Record<string, unknown>>) {
      if (typeof item.id !== "string") continue;
      push({
        id: item.id,
        kind: "contract",
        title: joinDistinctTitle(item.reference, item.name),
        detail: [cleanText(item.vendor), humanizeGusStatus(item.state)].filter(Boolean).join(" · "),
        date: labelDate("Ends", item.endDay),
        cost: formatGusMoney(item.annualCost),
      });
    }
  } else if (toolName === "search_licenses" && Array.isArray(obj.licenses)) {
    for (const item of obj.licenses as Array<Record<string, unknown>>) {
      if (typeof item.id !== "string") continue;
      push({
        id: item.id,
        kind: "license",
        title: cleanText(item.name),
        detail: [cleanText(item.vendor), `${String(item.seatsUsed ?? 0)} seats used`].filter(Boolean).join(" · "),
        date: labelDate("Renews", item.renewalDay),
        cost: formatGusMoney(item.annualCost),
      });
    }
  } else if (toolName === "list_repairs" && Array.isArray(obj.repairs)) {
    for (const item of obj.repairs as Array<Record<string, unknown>>) {
      if (typeof item.assetId !== "string") continue;
      push({
        id: item.assetId,
        kind: "asset",
        title: joinDistinctTitle(item.assetTag, item.assetName),
        detail: [cleanText(item.title), humanizeGusStatus(item.status)].filter(Boolean).join(" · "),
        date: labelDate("Opened", item.openedAt),
        cost: formatGusMoney(item.cost),
      });
    }
  } else if (toolName === "list_loaners" && Array.isArray(obj.loaners)) {
    for (const item of obj.loaners as Array<Record<string, unknown>>) {
      if (typeof item.assetId !== "string") continue;
      push({
        id: item.assetId,
        kind: "asset",
        title: joinDistinctTitle(item.assetTag, item.assetName),
        detail: [humanizeGusStatus(item.status), cleanText(item.borrower)].filter(Boolean).join(" · "),
        date: labelDate("Due", item.dueAt),
        cost: "",
      });
    }
  }

  return out;
}
