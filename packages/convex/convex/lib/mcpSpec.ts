import type { ApiScope, CompanyFeature } from "@itam/shared";

export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MCP_SERVER_INFO = {
  name: "nidus-mcp",
  title: "Nidus IT Asset Management",
  version: "1.0.0",
  websiteUrl: "https://nidus.sh",
  icons: [
    {
      src: "https://nidus.sh/android-chrome-512.png",
      mimeType: "image/png",
      sizes: ["512x512"],
    },
  ],
} as const;

export const MCP_INSTRUCTIONS =
  "You are connected to Nidus, an IT asset and operations platform. Start with nidus_overview, list_locations, or list_categories if you need IDs or to see which modules are enabled. Search tools accept partial names, possessives (e.g. \"Mary's\"), and minor typos. Always confirm before running write tools that create, assign, move, or close records.";

export type McpToolAnnotations = {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: false;
};

export type McpToolDef = {
  name: string;
  description: string;
  scope?: ApiScope;
  feature?: CompanyFeature;
  kind: "read" | "write";
  annotations: McpToolAnnotations;
  inputSchema: Record<string, unknown>;
};

const emptySchema = { type: "object", properties: {}, additionalProperties: false };

export const MCP_TOOLS: readonly McpToolDef[] = [
  {
    name: "nidus_overview",
    description: "Get a high-level summary of this Nidus workspace: company name, enabled modules, record counts, locations, and categories.",
    kind: "read",
    annotations: { title: "Workspace overview", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: emptySchema,
  },
  {
    name: "list_locations",
    description: "List active offices, rooms, warehouses, and sites in Nidus.",
    scope: "assets.read",
    kind: "read",
    annotations: { title: "List locations", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional fuzzy filter on location name, code, or path." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_categories",
    description: "List active asset and stock categories in Nidus.",
    scope: "assets.read",
    kind: "read",
    annotations: { title: "List categories", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["asset", "stock", "both"], description: "Optional filter by category kind." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_people",
    description: "Search Nidus users and synced directory people by name, email, department, or title.",
    scope: "people.read",
    kind: "read",
    annotations: { title: "Search people", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Fuzzy search by name, email, title, or department." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max results (default 25)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_assets",
    description: "Search and filter IT assets by fuzzy name/tag/make/model/serial, status, location, holder, category, linked project, or warranty expiration window.",
    scope: "assets.read",
    kind: "read",
    annotations: { title: "Search assets", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Fuzzy search across asset tag, name, make, model, vendor, serial, and category." },
        status: { type: "string", enum: ["in_stock", "assigned", "in_repair", "retired", "lost", "pending"] },
        location: { type: "string", description: "Location name or path filter." },
        holder: { type: "string", description: "Assigned person or holder name filter." },
        category: { type: "string", description: "Category name filter." },
        project: { type: "string", description: "Filter assets linked to a project (name or code)." },
        warrantyAfter: { type: "string", description: "Inclusive YYYY-MM-DD lower bound on warranty expiration." },
        warrantyBefore: { type: "string", description: "Inclusive YYYY-MM-DD upper bound on warranty expiration." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max results to return (default 25)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_asset",
    description: "Get full details for a single asset by its asset tag or ID, including serials, holder, location, warranty, linked projects, and repairs.",
    scope: "assets.read",
    kind: "read",
    annotations: { title: "Get asset details", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        assetTag: { type: "string", description: "Asset tag (also resolves historical tag aliases)." },
        assetId: { type: "string", description: "Internal Nidus asset ID." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_asset",
    description: "Create a new IT asset in Nidus. Provide an assetTag, name, and category (by name or ID).",
    scope: "assets.write",
    kind: "write",
    annotations: { title: "Create asset", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["assetTag", "name"],
      properties: {
        assetTag: { type: "string", description: "Unique asset tag, e.g. LAP-0042." },
        name: { type: "string", description: "Asset display name, e.g. MacBook Pro 14." },
        category: { type: "string", description: "Category name (or supply categoryId)." },
        categoryId: { type: "string" },
        make: { type: "string" },
        model: { type: "string" },
        serials: { type: "array", items: { type: "string" }, description: "Serial numbers (first is primary)." },
        condition: { type: "string", enum: ["new", "good", "fair", "poor"] },
        status: { type: "string", enum: ["in_stock", "in_repair", "retired", "lost", "pending"] },
        location: { type: "string", description: "Location name or path (or supply locationId)." },
        locationId: { type: "string" },
        purchaseDate: { type: "string", description: "ISO date YYYY-MM-DD." },
        purchaseCostMinor: { type: "integer", description: "Cost in minor currency units (e.g. 129900 for $1,299.00)." },
        purchaseCurrency: { type: "string", description: "3-letter ISO currency code, e.g. USD." },
        vendor: { type: "string" },
        costCenter: { type: "string" },
        warrantyExpires: { type: "string", description: "Warranty expiration date YYYY-MM-DD." },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "update_asset",
    description: "Update fields on an existing asset identified by assetTag or assetId.",
    scope: "assets.write",
    kind: "write",
    annotations: { title: "Update asset", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        assetTag: { type: "string", description: "Current asset tag." },
        assetId: { type: "string", description: "Asset ID." },
        newAssetTag: { type: "string", description: "Optional new asset tag." },
        name: { type: "string" },
        category: { type: "string" },
        categoryId: { type: "string" },
        make: { type: "string" },
        model: { type: "string" },
        condition: { type: "string", enum: ["new", "good", "fair", "poor"] },
        status: { type: "string", enum: ["in_stock", "in_repair", "retired", "lost", "pending"] },
        location: { type: "string" },
        locationId: { type: "string" },
        purchaseDate: { type: "string" },
        purchaseCostMinor: { type: "integer" },
        purchaseCurrency: { type: "string" },
        vendor: { type: "string" },
        costCenter: { type: "string" },
        warrantyExpires: { type: "string" },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "assign_asset",
    description: "Assign an unheld asset to a user (by email, name, or userId), a directory person (by personId or email/name), or a location.",
    scope: "assets.write",
    kind: "write",
    annotations: { title: "Assign asset", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        assetTag: { type: "string" },
        assetId: { type: "string" },
        assignee: { type: "string", description: "Person's email or full name." },
        assigneeUserId: { type: "string" },
        assigneePersonId: { type: "string" },
        assigneeLocation: { type: "string", description: "Assign the asset to a shared location by name or ID instead of a person." },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "return_asset",
    description: "Check in / return an assigned asset back to in_stock, optionally recording return condition and destination location.",
    scope: "assets.write",
    kind: "write",
    annotations: { title: "Return asset to stock", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        assetTag: { type: "string" },
        assetId: { type: "string" },
        location: { type: "string", description: "Optional destination location name or ID." },
        returnCondition: { type: "string", enum: ["new", "good", "fair", "poor"] },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_projects",
    description: "Search IT projects by fuzzy name/code/description, status (open, planned, active, on_hold, done, cancelled), location, or owner.",
    scope: "projects.read",
    feature: "projects",
    kind: "read",
    annotations: { title: "Search projects", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Fuzzy match on project name, code, description, or cost center." },
        status: { type: "string", enum: ["open", "planned", "active", "on_hold", "done", "cancelled"] },
        location: { type: "string" },
        owner: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_project",
    description: "Get full details for a single project (by projectId, code, or fuzzy name), including its tasks, linked assets, members, locations, and budget.",
    scope: "projects.read",
    feature: "projects",
    kind: "read",
    annotations: { title: "Get project details", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        code: { type: "string" },
        name: { type: "string", description: "Project name (fuzzy matched)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_project",
    description: "Create a new IT project in Nidus.",
    scope: "projects.write",
    feature: "projects",
    kind: "write",
    annotations: { title: "Create project", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        code: { type: "string", description: "Optional uppercase code like REFRESH-2026." },
        description: { type: "string" },
        status: { type: "string", enum: ["planned", "active", "on_hold", "done", "cancelled"] },
        owner: { type: "string", description: "Owner email or name." },
        locations: { type: "array", items: { type: "string" }, description: "Location names or IDs." },
        startDay: { type: "string", description: "YYYY-MM-DD" },
        dueDay: { type: "string", description: "YYYY-MM-DD" },
        costCenter: { type: "string" },
        budgetMinor: { type: "integer", description: "Budget in minor currency units." },
        budgetCurrency: { type: "string", description: "3-letter ISO currency code." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "update_project",
    description: "Update a project's status, name, description, dates, cost center, or budget.",
    scope: "projects.write",
    feature: "projects",
    kind: "write",
    annotations: { title: "Update project", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        code: { type: "string" },
        projectName: { type: "string", description: "Find project by fuzzy name if projectId is omitted." },
        name: { type: "string", description: "New project name." },
        description: { type: "string" },
        status: { type: "string", enum: ["planned", "active", "on_hold", "done", "cancelled"] },
        startDay: { type: "string" },
        dueDay: { type: "string" },
        costCenter: { type: "string" },
        budgetMinor: { type: "integer" },
        budgetCurrency: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "add_project_task",
    description: "Add a checklist task to a project.",
    scope: "projects.write",
    feature: "projectTasks",
    kind: "write",
    annotations: { title: "Add project task", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["title"],
      properties: {
        projectId: { type: "string" },
        project: { type: "string", description: "Project code or fuzzy name if projectId is omitted." },
        title: { type: "string" },
        notes: { type: "string" },
        assignee: { type: "string", description: "Assignee email or name." },
        dueDay: { type: "string", description: "YYYY-MM-DD" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "complete_project_task",
    description: "Mark a project checklist task as done (or reopen it with done=false).",
    scope: "projects.write",
    feature: "projectTasks",
    kind: "write",
    annotations: { title: "Complete project task", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["taskId"],
      properties: {
        taskId: { type: "string" },
        done: { type: "boolean", description: "Defaults to true." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "link_asset_to_project",
    description: "Link an asset (by assetTag or assetId) to a project.",
    scope: "projects.write",
    feature: "projects",
    kind: "write",
    annotations: { title: "Link asset to project", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        project: { type: "string", description: "Project code or fuzzy name." },
        assetTag: { type: "string" },
        assetId: { type: "string" },
        role: { type: "string", enum: ["deployed", "replaced", "loaned", "other"] },
        note: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_stock",
    description: "Search inventory stock items, quantities on hand by location, and reorder points.",
    scope: "inventory.read",
    feature: "inventory",
    kind: "read",
    annotations: { title: "Search stock", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Fuzzy search on SKU, name, category, or description." },
        location: { type: "string" },
        lowStockOnly: { type: "boolean", description: "Only items at or below their reorder point." },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "move_stock",
    description: "Record a stock receipt, issue, return, transfer, or adjustment.",
    scope: "inventory.write",
    feature: "inventory",
    kind: "write",
    annotations: { title: "Move stock", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["movementType", "quantity"],
      properties: {
        sku: { type: "string", description: "Stock SKU (or supply stockItemId or name)." },
        stockItemId: { type: "string" },
        name: { type: "string" },
        movementType: { type: "string", enum: ["receipt", "issue", "return", "transfer", "adjustment"] },
        quantity: { type: "integer", description: "Quantity to move (negative allowed only for adjustment)." },
        fromLocation: { type: "string", description: "Source location name or ID (for issue/transfer)." },
        toLocation: { type: "string", description: "Destination location name or ID (for receipt/return/transfer/adjustment)." },
        recipient: { type: "string", description: "Recipient email or name (optional for issue)." },
        project: { type: "string", description: "Optional project code/name/ID (for issue)." },
        reason: { type: "string" },
        idempotencyKey: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_repairs",
    description: "List non-cancelled repair and maintenance records, optionally filtered by status, asset tag, or fuzzy query.",
    scope: "maintenance.read",
    feature: "maintenance",
    kind: "read",
    annotations: { title: "List repairs", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "done"] },
        assetTag: { type: "string" },
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "open_repair",
    description: "Open a repair or maintenance record on an asset.",
    scope: "maintenance.write",
    feature: "maintenance",
    kind: "write",
    annotations: { title: "Open repair", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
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
        markInRepair: { type: "boolean", description: "Set unheld asset status to in_repair (default false)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "close_repair",
    description: "Close an open repair or maintenance record as done or cancelled, optionally recording resolution and cost.",
    scope: "maintenance.write",
    feature: "maintenance",
    kind: "write",
    annotations: { title: "Close repair", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["recordId", "outcome"],
      properties: {
        recordId: { type: "string" },
        outcome: { type: "string", enum: ["done", "cancelled"] },
        resolution: { type: "string" },
        costMinor: { type: "integer" },
        currency: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_licenses",
    description: "Search software licenses and SaaS subscriptions with assigned seat counts, renewal dates, and annual spend.",
    scope: "licenses.read",
    feature: "licenses",
    kind: "read",
    annotations: { title: "Search licenses", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        renewBefore: { type: "string", description: "Inclusive YYYY-MM-DD upper bound on renewal date." },
        renewAfter: { type: "string", description: "Inclusive YYYY-MM-DD lower bound on renewal date." },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_contracts",
    description: "Search support, maintenance, lease, warranty, and service contracts with renewal state and covered asset counts.",
    scope: "contracts.read",
    feature: "contracts",
    kind: "read",
    annotations: { title: "Search contracts", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        state: { type: "string", enum: ["active", "decide_soon", "decision_passed", "ended"] },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_contract",
    description: "Create a new support, maintenance, lease, warranty, or service contract.",
    scope: "contracts.write",
    feature: "contracts",
    kind: "write",
    annotations: { title: "Create contract", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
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
      additionalProperties: false,
    },
  },
  {
    name: "list_loaners",
    description: "List active checked-out, reserved, or overdue loaner devices.",
    scope: "loaners.read",
    feature: "loaners",
    kind: "read",
    annotations: { title: "List loaners", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["checked_out", "reserved", "overdue"] },
        borrower: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_vendors",
    description: "Search active hardware, reseller, software, and repair vendors with support and RMA contact info.",
    scope: "assets.read",
    kind: "read",
    annotations: { title: "List vendors", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_audit_campaigns",
    description: "List employee self-audit / asset attestation campaigns with completion rates and flagged discrepancies.",
    scope: "assets.read",
    kind: "read",
    annotations: { title: "List self-audit campaigns", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "closed", "cancelled"] },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_ai_tools",
    description: "List registered and Shadow AI tools with approval status, risk level, DPA verification, and user counts.",
    scope: "assets.read",
    kind: "read",
    annotations: { title: "List AI Governance Register", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        approvalStatus: { type: "string", enum: ["under_review", "approved", "restricted", "prohibited"] },
        riskLevel: { type: "string", enum: ["low", "medium", "high", "critical"] },
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "stock_forecast_summary",
    description: "Get deterministic stock burn velocity, days of cover, upcoming stockouts, and suggested reorder quantities.",
    scope: "inventory.read",
    feature: "inventory",
    kind: "read",
    annotations: { title: "Stock demand forecast", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        risk: { type: "string", enum: ["stockout_now", "critical", "soon", "dead_stock", "healthy"] },
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
];

export const MCP_RESOURCES = [
  {
    uri: "nidus://overview",
    name: "Workspace overview",
    description: "Company modules, record counts, locations, and categories.",
    mimeType: "application/json",
  },
  {
    uri: "nidus://locations",
    name: "Active locations",
    description: "All active locations in this company.",
    mimeType: "application/json",
  },
  {
    uri: "nidus://categories",
    name: "Active categories",
    description: "All active asset and stock categories in this company.",
    mimeType: "application/json",
  },
] as const;

export const MCP_PROMPTS = [
  {
    name: "warranty-audit",
    description: "Review assets whose warranties expire soon and summarize replacement exposure.",
    arguments: [{ name: "days", description: "Lookahead window in days (default 90).", required: false }],
  },
  {
    name: "project-brief",
    description: "Summarize an IT project's status, budget, open tasks, and linked assets.",
    arguments: [{ name: "project", description: "Project name or code.", required: true }],
  },
  {
    name: "low-stock-check",
    description: "Identify inventory items at or below reorder points with quantities by location.",
    arguments: [],
  },
] as const;

export function allowedMcpTools(scopes: readonly string[], features: readonly CompanyFeature[]): McpToolDef[] {
  const scopeSet = new Set(scopes);
  const featureSet = new Set(features);
  return MCP_TOOLS.filter((tool) => {
    if (tool.scope && !scopeSet.has(tool.scope)) return false;
    if (tool.feature && !featureSet.has(tool.feature)) return false;
    return true;
  });
}

export function mcpToolByName(name: string): McpToolDef | undefined {
  return MCP_TOOLS.find((tool) => tool.name === name);
}

export function negotiateProtocolVersion(requested: unknown): string {
  if (typeof requested === "string" && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return MCP_PROTOCOL_VERSIONS[0];
}
