/**
 * OpenAPI 3.1.0 specification generator for the Nidus Public REST API (`/api/v1`) (Wave 3E).
 */
import { API_SCOPES, WEBHOOK_EVENTS } from "./publicApi";

export function buildOpenApiSpec(serverOrigin: string) {
  const base = serverOrigin.replace(/\/+$/, "");
  return {
    openapi: "3.1.0",
    info: {
      title: "Nidus Assets Public API",
      version: "1.1.0",
      description:
        "Company-scoped REST API for assets, custody, inventory stock, vendors, shipments, repairs, contracts, licenses, purchase orders, and endpoint telemetry. Authenticate with `Authorization: Bearer nds_...`.",
    },
    servers: [{ url: `${base}/api/v1` }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "nds_...",
          description: `Scoped API key created under Administration -> API and webhooks. Supported scopes: ${API_SCOPES.join(", ")}.`,
        },
      },
      schemas: {
        Error: {
          type: "object",
          properties: { error: { type: "string" } },
          required: ["error"],
        },
        PaginatedList: {
          type: "object",
          properties: {
            data: { type: "array", items: { type: "object" } },
            nextCursor: { type: ["string", "null"] },
          },
          required: ["data", "nextCursor"],
        },
      },
    },
    security: [{ bearerAuth: [] }],
    paths: {
      "/openapi.json": {
        get: {
          summary: "OpenAPI 3.1 specification",
          security: [],
          responses: { "200": { description: "OpenAPI 3.1 JSON document" } },
        },
      },
      "/assets": {
        get: {
          summary: "List assets",
          parameters: [
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 200 } },
            { name: "cursor", in: "query", schema: { type: "string" } },
            { name: "archived", in: "query", schema: { type: "boolean" } },
          ],
          responses: { "200": { description: "Paginated asset list" } },
        },
        post: {
          summary: "Create an asset (scope: assets.write)",
          responses: { "201": { description: "Asset created" } },
        },
      },
      "/assets/{assetTag}": {
        get: {
          summary: "Get asset by tag",
          parameters: [{ name: "assetTag", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Asset record" }, "404": { description: "Not found" } },
        },
        patch: {
          summary: "Update asset fields (scope: assets.write)",
          parameters: [{ name: "assetTag", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Asset updated" } },
        },
      },
      "/assets/{assetTag}/assign": {
        post: {
          summary: "Assign asset to a user, directory person, or location (scope: assets.write)",
          parameters: [{ name: "assetTag", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Asset assigned" } },
        },
      },
      "/assets/{assetTag}/return": {
        post: {
          summary: "Return an assigned asset to stock (scope: assets.write)",
          parameters: [{ name: "assetTag", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Asset returned" } },
        },
      },
      "/assets/{assetTag}/telemetry": {
        post: {
          summary: "Upsert endpoint security posture & installed software (scope: assets.write)",
          parameters: [{ name: "assetTag", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Telemetry recorded" } },
        },
      },
      "/stock": {
        get: { summary: "List stock items and balances (scope: inventory.read)", responses: { "200": { description: "Stock list" } } },
      },
      "/stock/movements": {
        post: {
          summary: "Record stock receipt, issue, transfer, or adjustment (scope: inventory.write)",
          responses: { "201": { description: "Stock movement recorded" } },
        },
      },
      "/vendors": {
        get: { summary: "List vendors (scope: vendors.read)", responses: { "200": { description: "Vendor list" } } },
        post: { summary: "Create a vendor (scope: vendors.write)", responses: { "201": { description: "Vendor created" } } },
      },
      "/vendors/{vendorId}": {
        patch: {
          summary: "Update a vendor (scope: vendors.write)",
          parameters: [{ name: "vendorId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Vendor updated" } },
        },
      },
      "/shipments": {
        get: { summary: "List shipments (scope: shipments.read)", responses: { "200": { description: "Shipment list" } } },
        post: { summary: "Create a shipment (scope: shipments.write)", responses: { "201": { description: "Shipment created" } } },
      },
      "/shipments/{shipmentId}": {
        patch: {
          summary: "Update shipment stage or tracking (scope: shipments.write)",
          parameters: [{ name: "shipmentId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Shipment updated" } },
        },
      },
      "/repairs": {
        post: { summary: "Open a repair or maintenance record (scope: maintenance.write)", responses: { "201": { description: "Repair opened" } } },
      },
      "/contracts": {
        get: { summary: "List contracts (scope: contracts.read)", responses: { "200": { description: "Contract list" } } },
        post: { summary: "Create a contract (scope: contracts.write)", responses: { "201": { description: "Contract created" } } },
      },
      "/licenses": {
        get: { summary: "List software licenses (scope: licenses.read)", responses: { "200": { description: "License list" } } },
      },
      "/licenses/{licenseId}/seats": {
        post: {
          summary: "Assign a license seat to a user, person, or asset (scope: licenses.write)",
          parameters: [{ name: "licenseId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "201": { description: "Seat assigned" } },
        },
      },
      "/purchase-orders": {
        get: { summary: "List purchase orders (scope: purchase_orders.read)", responses: { "200": { description: "Purchase order list" } } },
        post: { summary: "Create a purchase order (scope: purchase_orders.write)", responses: { "201": { description: "Purchase order created" } } },
      },
      "/people": {
        get: { summary: "List directory people (scope: people.read)", responses: { "200": { description: "People list" } } },
      },
      "/users": {
        get: { summary: "List company user accounts (scope: people.read)", responses: { "200": { description: "Users list" } } },
      },
      "/locations": {
        get: { summary: "List locations (scope: assets.read)", responses: { "200": { description: "Locations list" } } },
      },
      "/categories": {
        get: { summary: "List categories (scope: assets.read)", responses: { "200": { description: "Categories list" } } },
      },
      "/models": {
        get: { summary: "List asset models (scope: assets.read)", responses: { "200": { description: "Models list" } } },
      },
      "/discovery/network": {
        post: {
          summary: "Submit LAN-discovered devices (scope: discovery.write or nscan_ token)",
          responses: { "200": { description: "Discovery batch ingested" } },
        },
      },
    },
    "x-webhook-events": [...WEBHOOK_EVENTS],
  };
}
