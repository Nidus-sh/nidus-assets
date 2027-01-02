/**
 * Safe, deterministic No-Code IT Automation Rules Engine (Trigger -> Conditions -> Actions).
 *
 * Uses a strictly declarative condition AST (no eval, no arbitrary code) and
 * bounded template interpolation so company admins can automate alerts,
 * discrepancies, project tasks, and webhooks safely with dry-run previews.
 */

export const AUTOMATION_TRIGGERS = [
  "asset.status_changed",
  "asset.warranty_expiring",
  "stock.below_reorder",
  "person.offboarding_started",
  "loan.overdue",
  "audit.overdue",
  "maintenance.due",
] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

export const AUTOMATION_TRIGGER_LABELS: Record<AutomationTrigger, string> = {
  "asset.status_changed": "Asset status changes",
  "asset.warranty_expiring": "Asset warranty expiring soon",
  "stock.below_reorder": "Stock falls at or below reorder point",
  "person.offboarding_started": "Offboarding checklist starts",
  "loan.overdue": "Loaner becomes overdue",
  "audit.overdue": "Self-audit campaign is overdue",
  "maintenance.due": "Preventive maintenance is due",
};

export const AUTOMATION_OPERATORS = ["eq", "neq", "contains", "gte", "lte", "in"] as const;
export type AutomationOperator = (typeof AUTOMATION_OPERATORS)[number];

export const AUTOMATION_OPERATOR_LABELS: Record<AutomationOperator, string> = {
  eq: "equals",
  neq: "does not equal",
  contains: "contains",
  gte: "is at least (>=)",
  lte: "is at most (<=)",
  in: "is one of (comma-separated)",
};

export const AUTOMATION_ACTION_KINDS = [
  "notify_role",
  "flag_discrepancy",
  "create_project_task",
  "fire_webhook",
] as const;
export type AutomationActionKind = (typeof AUTOMATION_ACTION_KINDS)[number];

export const AUTOMATION_ACTION_LABELS: Record<AutomationActionKind, string> = {
  notify_role: "Send alert to role (Inbox / Email / Slack / Teams)",
  flag_discrepancy: "Open a discrepancy for review",
  create_project_task: "Create a project task",
  fire_webhook: "Send outbound webhook event",
};

export type AutomationCondition = {
  field: string;
  op: AutomationOperator;
  value: string;
};

export type AutomationAction = {
  kind: AutomationActionKind;
  targetRole?: "admin" | "manager" | "tech";
  severity?: "info" | "warn" | "urgent";
  titleTemplate?: string;
  messageTemplate?: string;
  projectId?: string;
  webhookEvent?: string;
};

export const AUTOMATION_RULE_NAME_MAX = 100;
export const AUTOMATION_RULES_MAX = 50;
export const AUTOMATION_CONDITIONS_MAX = 8;
export const AUTOMATION_ACTIONS_MAX = 5;

export const AUTOMATION_TRIGGER_FIELDS: Record<AutomationTrigger, ReadonlyArray<{ key: string; label: string }>> = {
  "asset.status_changed": [
    { key: "status", label: "New status" },
    { key: "previousStatus", label: "Previous status" },
    { key: "category", label: "Category name" },
    { key: "location", label: "Location name" },
    { key: "costCenter", label: "Cost center" },
    { key: "ownership", label: "Ownership" },
  ],
  "asset.warranty_expiring": [
    { key: "daysRemaining", label: "Days remaining" },
    { key: "category", label: "Category name" },
    { key: "location", label: "Location name" },
    { key: "costCenter", label: "Cost center" },
  ],
  "stock.below_reorder": [
    { key: "sku", label: "SKU" },
    { key: "name", label: "Item name" },
    { key: "onHand", label: "On-hand quantity" },
    { key: "reorderPoint", label: "Reorder point" },
    { key: "category", label: "Category name" },
  ],
  "person.offboarding_started": [
    { key: "department", label: "Department" },
    { key: "heldAssetCount", label: "Held asset count" },
  ],
  "loan.overdue": [
    { key: "daysOverdue", label: "Days overdue" },
    { key: "assetTag", label: "Asset tag" },
    { key: "category", label: "Category name" },
  ],
  "audit.overdue": [
    { key: "pendingCount", label: "Pending items" },
    { key: "campaignName", label: "Campaign name" },
  ],
  "maintenance.due": [
    { key: "daysUntilDue", label: "Days until due" },
    { key: "scheduleTitle", label: "Schedule title" },
    { key: "category", label: "Category name" },
  ],
};

function normalizeValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim().toLowerCase();
}

/** Evaluates a single declarative condition against a flat event payload. */
export function evaluateAutomationCondition(
  condition: AutomationCondition,
  payload: Record<string, string | number | boolean | null | undefined>,
): boolean {
  const actual = payload[condition.field];
  const expected = condition.value.trim();
  const actualStr = normalizeValue(actual);
  const expectedStr = expected.toLowerCase();

  switch (condition.op) {
    case "eq":
      return actualStr === expectedStr;
    case "neq":
      return actualStr !== expectedStr;
    case "contains":
      return expectedStr.length > 0 && actualStr.includes(expectedStr);
    case "in": {
      const choices = expected
        .split(",")
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean);
      return choices.includes(actualStr);
    }
    case "gte": {
      const a = Number(actual);
      const b = Number(expected);
      return Number.isFinite(a) && Number.isFinite(b) && a >= b;
    }
    case "lte": {
      const a = Number(actual);
      const b = Number(expected);
      return Number.isFinite(a) && Number.isFinite(b) && a <= b;
    }
  }
}

/** Evaluates ALL conditions (logical AND) against a payload; empty conditions match all events for that trigger. */
export function evaluateAutomationConditions(
  conditions: ReadonlyArray<AutomationCondition>,
  payload: Record<string, string | number | boolean | null | undefined>,
): boolean {
  return conditions.every((c) => evaluateAutomationCondition(c, payload));
}

/** Safely interpolates `{{field}}` tokens from a flat payload, stripping control chars and capping length. */
export function renderAutomationTemplate(
  template: string,
  payload: Record<string, string | number | boolean | null | undefined>,
  maxLen = 300,
): string {
  const replaced = template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const val = payload[key];
    return val === null || val === undefined ? "" : String(val);
  });
  return replaced.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}
