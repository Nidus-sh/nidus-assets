/**
 * Public API and outbound webhooks (module `api`).
 *
 * API keys look like `nds_<43 base64url chars>`; Nidus stores only a SHA-256
 * hash and the first characters for display. Each key has read scopes.
 *
 * Webhook events are a stable public contract mapped from internal audit
 * actions, so internal renames never break subscribers.
 */
export const API_SCOPES = [
  "assets.read",
  "assets.write",
  "people.read",
  "inventory.read",
  "inventory.write",
  "projects.read",
  "projects.write",
  "maintenance.read",
  "maintenance.write",
  "licenses.read",
  "licenses.write",
  "contracts.read",
  "contracts.write",
  "loaners.read",
  "discovery.write",
  "vendors.read",
  "vendors.write",
  "shipments.read",
  "shipments.write",
  "purchase_orders.read",
  "purchase_orders.write",
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export const API_SCOPE_LABELS: Record<ApiScope, string> = {
  "assets.read": "Read assets, categories, models & locations",
  "assets.write": "Create, update, assign & return assets",
  "people.read": "Read people & directory",
  "inventory.read": "Read stock & balances",
  "inventory.write": "Receive, issue & transfer stock",
  "projects.read": "Read projects, links & tasks",
  "projects.write": "Create/update projects, tasks & links",
  "maintenance.read": "Read repairs & maintenance",
  "maintenance.write": "Open & close repairs",
  "licenses.read": "Read software licenses",
  "licenses.write": "Assign & release license seats",
  "contracts.read": "Read contracts",
  "contracts.write": "Create contracts",
  "loaners.read": "Read loaners & active loans",
  "discovery.write": "Report discovered network devices",
  "vendors.read": "Read vendors & spend",
  "vendors.write": "Create & update vendors",
  "shipments.read": "Read shipments & tracking",
  "shipments.write": "Create & update shipments",
  "purchase_orders.read": "Read purchase orders",
  "purchase_orders.write": "Create purchase orders",
};

export const API_READ_SCOPES: readonly ApiScope[] = API_SCOPES.filter((scope) => scope.endsWith(".read"));

export const API_KEY_PREFIX = "nds_";
export const API_RATE_PER_MINUTE = 120;
export const API_PAGE_MAX = 200;
export const API_KEYS_MAX = 20;
export const WEBHOOKS_MAX = 10;

export const WEBHOOK_EVENTS = [
  "asset.created",
  "asset.updated",
  "asset.archived",
  "asset.restored",
  "asset.deleted",
  "asset.assigned",
  "asset.returned",
  "asset.disposed",
  "stock.moved",
  "license.seat_assigned",
  "license.seat_released",
  "contract.created",
  "contract.updated",
  "loan.checked_out",
  "loan.returned",
  "maintenance.opened",
  "maintenance.closed",
  "person.left",
  "receipt.signed",
  "automation.triggered",
  "purchase_order.created",
  "purchase_order.approved",
  "purchase_order.received",
  "shipment.created",
  "shipment.updated",
  "vendor.created",
  "vendor.updated",
  "audit.created",
  "audit.completed",
  "equipment_request.created",
  "equipment_request.decided",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Internal audit action → public webhook event. Unmapped actions send nothing. */
export const AUDIT_TO_WEBHOOK: Record<string, WebhookEvent> = {
  "catalog.asset_created": "asset.created",
  "catalog.asset_updated": "asset.updated",
  "catalog.asset_transferred": "asset.updated",
  "asset.tag_changed": "asset.updated",
  "catalog.asset_archived": "asset.archived",
  "catalog.asset_restored": "asset.restored",
  "asset.deleted": "asset.deleted",
  "custody.assigned": "asset.assigned",
  "custody.intune_auto_assigned": "asset.assigned",
  "custody.returned": "asset.returned",
  "asset.disposed": "asset.disposed",
  // Going back to the lessor is a disposal with method "returned", not a custody return.
  "asset.returned_to_lessor": "asset.disposed",
  "stock.moved": "stock.moved",
  "license.seat_assigned": "license.seat_assigned",
  "license.seat_released": "license.seat_released",
  "contract.created": "contract.created",
  "contract.updated": "contract.updated",
  "loan.checked_out": "loan.checked_out",
  "loan.returned": "loan.returned",
  "maintenance.opened": "maintenance.opened",
  "maintenance.done": "maintenance.closed",
  "maintenance.cancelled": "maintenance.closed",
  "directory.person_departed": "person.left",
  "directory.person_disabled": "person.left",
  "receipt.signed": "receipt.signed",
  "purchase.ordered": "purchase_order.created",
  "purchase.submitted_for_approval": "purchase_order.created",
  "purchase.approved": "purchase_order.approved",
  "purchase.received": "purchase_order.received",
  "shipment.created": "shipment.created",
  "shipment.updated": "shipment.updated",
  "vendor.created": "vendor.created",
  "vendor.updated": "vendor.updated",
  "audit.campaign_created": "audit.created",
  "audit.campaign_closed": "audit.completed",
  "self_service.request_submitted": "equipment_request.created",
  "self_service.request_decided": "equipment_request.decided",
};

/** Seconds to wait before retry `attempt` (1-based); null once we give up. */
export function webhookRetryDelay(attempt: number) {
  const delays = [30, 120, 600, 3600, 6 * 3600];
  return attempt <= delays.length ? delays[attempt - 1]! : null;
}
