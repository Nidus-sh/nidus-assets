/**
 * Public API and outbound webhooks (module `api`).
 *
 * - Admins create API keys (shown once; only a SHA-256 hash is stored) with
 *   read scopes. `GET https://<site>/api/v1/...` is proxied by the web Worker
 *   to the Convex HTTP route in http.ts, which calls `authorize` (key, module
 *   and rate limit) and then `read`.
 * - Webhook endpoints get a signed POST for each subscribed event. Events come
 *   from the audit log (lib/webhooks.ts). Signature header:
 *   `Nidus-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`.
 *   Failed deliveries retry with backoff; 50 failures in a row turn the
 *   endpoint off.
 */
import { apiFields, parseFieldValue } from "./recordFields";
import {
  API_KEYS_MAX,
  API_KEY_PREFIX,
  API_PAGE_MAX,
  API_RATE_PER_MINUTE,
  API_SCOPES,
  ASSET_CONDITIONS,
  ASSET_OWNERSHIP,
  COMPLIANCE_STATES,
  CONTRACT_KINDS,
  ENCRYPTION_STATES,
  MAINTENANCE_KINDS,
  SHIPMENT_CARRIERS,
  SHIPMENT_DIRECTIONS,
  SHIPMENT_STATUSES,
  STOCK_MOVEMENT_TYPES,
  VENDOR_KINDS,
  WEBHOOKS_MAX,
  WEBHOOK_EVENTS,
  bytesToBase64Url,
  canonicalAssetTag,
  canonicalSku,
  carrierTrackingUrl,
  cleanCustomTrackingUrl,
  cleanVendorUrl,
  needsPoApproval,
  sha256Hex,
  validateMoney,
  vendorNameKey,
  webhookRetryDelay,
  type ApiScope,
  type AssetCondition,
  type AssetOwnership,
  type ComplianceState,
  type ContractKind,
  type EncryptionState,
  type MaintenanceKind,
  type ShipmentCarrier,
  type ShipmentDirection,
  type ShipmentStatus,
  type StockMovementType,
  type VendorKind,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./lib/costMutations";
import { grantsForUser, requirePermission } from "./lib/access";
import { createAssetAs, updateAssetAs, type CreateAssetArgs, type UpdateAssetArgs } from "./assets";
import { assignAsset } from "./custody";
import { replaceInstalledSoftwareAs, upsertTelemetryAs } from "./endpointPosture";
import { applyStockMovement } from "./stock";
import { findAssetByTag } from "./lib/assetTags";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { assertFeature, hasFeature, loadModules } from "./lib/features";
import { publicHttpsOrigin } from "./lib/mdmSources";
import { outboundFetchWithin } from "./lib/outbound";
import { queueDeliveries } from "./lib/webhooks";
import { bumpSeatsUsed, seatsUsed } from "./lib/childCounts";
import { openSecret, sealSecret } from "./lib/secretBox";

const DISABLE_AFTER_FAILURES = 50;
const DELIVERY_TIMEOUT_MS = 10_000;

function randomToken(bytes: number) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return bytesToBase64Url(buffer);
}

async function requireApiAdmin(ctx: Parameters<typeof requirePermission>[0]) {
  const access = await requirePermission(ctx, "admin.access");
  assertFeature(await loadModules(ctx, access.company._id), "api");
  return access;
}

/** https on a public name; the path may be anything. */
function cleanWebhookUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (!publicHttpsOrigin(url.origin) || url.toString().length > 500) return null;
  url.hash = "";
  return url.toString();
}

/* ---------------------------------- API keys --------------------------------- */

export const listKeys = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireApiAdmin(ctx);
    const rows = await ctx.db
      .query("apiKeys")
      .withIndex("by_company", (q) => q.eq("tenantId", access.company._id))
      .take(100);
    return {
      keys: rows
        .filter((row) => !row.revokedAt)
        .map((row) => ({ id: row._id, name: row.name, prefix: row.prefix, scopes: row.scopes, createdAt: row.createdAt, lastUsedAt: row.lastUsedAt ?? null })),
    };
  },
});

export const createKey = mutation({
  args: { name: v.string(), scopes: v.array(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireApiAdmin(ctx);
    const tenantId = access.company._id;
    const name = args.name.trim().slice(0, 80);
    if (!name) throw itamError("BAD_REQUEST", "Name the key after what uses it.");
    const scopes = [...new Set(args.scopes)];
    if (scopes.length === 0 || !scopes.every((scope) => (API_SCOPES as readonly string[]).includes(scope))) {
      throw itamError("BAD_REQUEST", "Choose what the key can read.");
    }
    const active = (await ctx.db.query("apiKeys").withIndex("by_company", (q) => q.eq("tenantId", tenantId)).take(100)).filter((row) => !row.revokedAt);
    if (active.length >= API_KEYS_MAX) throw itamError("BAD_REQUEST", `A company can have at most ${API_KEYS_MAX} keys. Revoke one first.`);
    const key = `${API_KEY_PREFIX}${randomToken(32)}`;
    const keyId = await ctx.db.insert("apiKeys", {
      tenantId,
      name,
      prefix: key.slice(0, API_KEY_PREFIX.length + 6),
      keyHash: await sha256Hex(new TextEncoder().encode(key)),
      scopes,
      createdByUserId: access.user._id,
      createdAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "api.key_created",
      entityTable: "apiKeys",
      entityId: keyId,
      afterJson: JSON.stringify({ name, scopes }),
    });
    // The only time the full key is returned.
    return { keyId, key };
  },
});

export const revokeKey = mutation({
  args: { keyId: v.id("apiKeys") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const row = await ctx.db.get(args.keyId);
    if (!row || row.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Key was not found.");
    await ctx.db.patch(row._id, { revokedAt: Date.now() });
    await writeAudit(ctx, { tenantId: row.tenantId, actorUserId: access.user._id, action: "api.key_revoked", entityTable: "apiKeys", entityId: row._id });
    return { ok: true };
  },
});

/** Rate limit shards per key. Each holds a quarter of the per-minute limit, so the total never goes over it. */
const RATE_SHARDS = 4;
const RATE_PER_SHARD = Math.floor(API_RATE_PER_MINUTE / RATE_SHARDS);
/** `lastUsedAt` is written at most this often, so reads don't all write the key row. */
const LAST_USED_EVERY_MS = 60_000;

/**
 * Takes one request from a shard of the key's per-minute limit. Starts at a
 * random shard so parallel requests touch different rows (#172), and moves on
 * only when that shard is full, so the key still gets its whole limit.
 */
async function takeRateSlot(ctx: MutationCtx, key: Doc<"apiKeys">, now: number) {
  const first = Math.floor(Math.random() * RATE_SHARDS);
  for (let step = 0; step < RATE_SHARDS; step += 1) {
    const shard = (first + step) % RATE_SHARDS;
    const row = await ctx.db
      .query("apiRateShards")
      .withIndex("by_key_and_shard", (q) => q.eq("keyId", key._id).eq("shard", shard))
      .unique();
    const sameWindow = row !== null && now - row.windowStart < 60_000;
    const count = sameWindow ? row.count + 1 : 1;
    if (count > RATE_PER_SHARD) continue;
    if (row) await ctx.db.patch(row._id, { windowStart: sameWindow ? row.windowStart : now, count });
    else await ctx.db.insert("apiRateShards", { tenantId: key.tenantId, keyId: key._id, shard, windowStart: now, count });
    return true;
  }
  return false;
}

/** Checks a key for one request: active, module on, and within the per-minute limit. */
export const authorize = internalMutation({
  args: { keyHash: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<{ ok: true; tenantId: Id<"tenants">; scopes: string[]; keyId: Id<"apiKeys"> } | { ok: false; status: number; message: string }> => {
    const row = await ctx.db
      .query("apiKeys")
      .withIndex("by_hash", (q) => q.eq("keyHash", args.keyHash))
      .first();
    if (!row || row.revokedAt) return { ok: false, status: 401, message: "Invalid API key." };
    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active" || !hasFeature(await loadModules(ctx, row.tenantId), "api")) {
      return { ok: false, status: 403, message: "The API is not turned on for this company." };
    }
    const now = Date.now();
    if (!(await takeRateSlot(ctx, row, now))) {
      return { ok: false, status: 429, message: `Too many requests. Slow down to ${API_RATE_PER_MINUTE} a minute.` };
    }
    if (row.lastUsedAt === undefined || now - row.lastUsedAt >= LAST_USED_EVERY_MS) {
      await ctx.db.patch(row._id, { lastUsedAt: now });
    }
    return { ok: true, tenantId: row.tenantId, scopes: row.scopes, keyId: row._id };
  },
});

/* ----------------------------------- reading ---------------------------------- */

const RESOURCE_SCOPE: Record<string, ApiScope> = {
  assets: "assets.read",
  people: "people.read",
  users: "people.read",
  models: "assets.read",
  categories: "assets.read",
  locations: "assets.read",
  stock: "inventory.read",
  licenses: "licenses.read",
  contracts: "contracts.read",
  vendors: "vendors.read",
  shipments: "shipments.read",
  "purchase-orders": "purchase_orders.read",
};

async function presentAsset(ctx: QueryCtx, asset: Doc<"assets">) {
  const category = await ctx.db.get(asset.categoryId);
  const location = asset.locationId ? await ctx.db.get(asset.locationId) : null;
  const holderUser = asset.assigneeId ? await ctx.db.get(asset.assigneeId) : null;
  const holderPerson = !holderUser && asset.assigneePersonId ? await ctx.db.get(asset.assigneePersonId) : null;
  const holderLocation =
    !holderUser && !holderPerson && asset.assigneeLocationId ? await ctx.db.get(asset.assigneeLocationId) : null;
  const serials = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(10);
  return {
    id: asset._id,
    assetTag: asset.assetTag,
    name: asset.name,
    make: asset.make ?? null,
    model: asset.model ?? null,
    status: asset.status,
    condition: asset.condition,
    category: category?.name ?? null,
    location: location?.name ?? null,
    holder: holderUser
      ? { name: holderUser.displayName, email: holderUser.email ?? null }
      : holderPerson
        ? { name: holderPerson.displayName, email: holderPerson.mail ?? holderPerson.userPrincipalName ?? null }
        : holderLocation
          ? { name: holderLocation.name, email: null, kind: "location" as const }
          : null,
    serials: serials.map((row) => row.serialRaw),
    purchaseDate: asset.purchaseDate ?? null,
    purchaseCostMinor: asset.purchaseCostMinor ?? null,
    purchaseCurrency: asset.purchaseCurrency ?? null,
    warrantyExpiresAt: asset.warrantyExpiresAt ? new Date(asset.warrantyExpiresAt).toISOString() : null,
    warrantyCoverage: asset.warrantyCoverage ?? null,
    warrantySource: asset.warrantySource ?? null,
    warrantyCheckedAt: asset.warrantyCheckedAt ? new Date(asset.warrantyCheckedAt).toISOString() : null,
    ownership: asset.ownership ?? "owned",
    costCenter: asset.costCenter ?? null,
    archived: asset.isArchived,
    updatedAt: new Date(asset.updatedAt).toISOString(),
  };
}

export const read = internalQuery({
  args: {
    tenantId: v.id("tenants"),
    scopes: v.array(v.string()),
    resource: v.string(),
    id: v.optional(v.string()),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
    archived: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<{ status: number; body: unknown }> => {
    const scope = RESOURCE_SCOPE[args.resource];
    if (!scope) return { status: 404, body: { error: "Unknown resource." } };
    if (!args.scopes.includes(scope)) return { status: 403, body: { error: `This key cannot read ${args.resource}.` } };
    const modules = await loadModules(ctx, args.tenantId);
    if ((args.resource === "licenses" && !hasFeature(modules, "licenses")) || (args.resource === "contracts" && !hasFeature(modules, "contracts"))) {
      return { status: 404, body: { error: `${args.resource} are turned off for this company.` } };
    }
    if (args.resource === "stock" && !hasFeature(modules, "inventory")) return { status: 404, body: { error: "Inventory is turned off." } };
    if (args.resource === "purchase-orders" && !hasFeature(modules, "invoices")) {
      return { status: 404, body: { error: "Purchase orders are turned off for this company." } };
    }
    const numItems = Math.max(1, Math.min(API_PAGE_MAX, Math.floor(args.limit ?? 50)));
    const paginationOpts = { numItems, cursor: args.cursor ?? null };
    const tenantId = args.tenantId;

    if (args.resource === "assets") {
      if (args.id) {
        const canonical = canonicalAssetTag(args.id) ?? args.id.toUpperCase();
        const found = await findAssetByTag(ctx, tenantId, canonical);
        const asset = found?.asset ?? null;
        return asset ? { status: 200, body: await presentAsset(ctx, asset) } : { status: 404, body: { error: "Asset was not found." } };
      }
      const page = await ctx.db
        .query("assets")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", args.archived ?? false))
        .paginate(paginationOpts);
      const data = [];
      for (const asset of page.page) data.push(await presentAsset(ctx, asset));
      return { status: 200, body: { data, nextCursor: page.isDone ? null : page.continueCursor } };
    }
    if (args.resource === "categories") {
      const fields = await apiFields(ctx, tenantId, "categories");
      const page = await ctx.db
        .query("categories")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", args.archived ?? false))
        .paginate(paginationOpts);
      return {
        status: 200,
        body: {
          data: page.page.map((row) => ({
            id: row._id,
            name: row.name,
            slug: row.slug,
            kind: row.kind,
            description: row.description ?? null,
            archived: row.isArchived,
            updatedAt: new Date(row.updatedAt).toISOString(),
            customFields: fields(row.recordFields),
          })),
          nextCursor: page.isDone ? null : page.continueCursor,
        },
      };
    }
    if (args.resource === "locations") {
      const fields = await apiFields(ctx, tenantId, "locations");
      const page = await ctx.db
        .query("locations")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", args.archived ?? false))
        .paginate(paginationOpts);
      return {
        status: 200,
        body: {
          data: page.page.map((row) => ({
            id: row._id,
            name: row.name,
            code: row.code ?? null,
            kind: row.kind,
            path: row.path,
            parentId: row.parentId ?? null,
            address: row.address ?? null,
            archived: row.isArchived,
            updatedAt: new Date(row.updatedAt).toISOString(),
            customFields: fields(row.recordFields),
          })),
          nextCursor: page.isDone ? null : page.continueCursor,
        },
      };
    }
    if (args.resource === "models") {
      const fields = await apiFields(ctx, tenantId, "assetModels");
      const page = await ctx.db
        .query("assetModels")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", args.archived ?? false))
        .paginate(paginationOpts);
      const categoryNames = new Map<Id<"categories">, string | null>();
      const data = [];
      for (const row of page.page) {
        if (!categoryNames.has(row.categoryId)) {
          const category = await ctx.db.get(row.categoryId);
          categoryNames.set(row.categoryId, category && category.tenantId === tenantId ? category.name : null);
        }
        data.push({
          id: row._id,
          name: row.name,
          categoryId: row.categoryId,
          category: categoryNames.get(row.categoryId) ?? null,
          archived: row.isArchived,
          customFields: fields(row.recordFields),
        });
      }
      return {
        status: 200,
        body: {
          data,
          nextCursor: page.isDone ? null : page.continueCursor,
        },
      };
    }
    if (args.resource === "users") {
      const fields = await apiFields(ctx, tenantId, "users");
      const page = await ctx.db
        .query("users")
        .withIndex("by_tenant_archived_and_lifecycle", (q) =>
          q.eq("tenantId", tenantId).eq("isArchived", args.archived ?? false),
        )
        .paginate(paginationOpts);
      return {
        status: 200,
        body: {
          data: page.page.map((row) => ({
            id: row._id,
            displayName: row.displayName,
            email: row.email ?? null,
            userPrincipalName: row.userPrincipalName ?? null,
            department: row.department ?? null,
            jobTitle: row.jobTitle ?? null,
            lifecycle: row.lifecycle,
            archived: row.isArchived,
            updatedAt: new Date(row.updatedAt).toISOString(),
            customFields: fields(row.recordFields),
          })),
          nextCursor: page.isDone ? null : page.continueCursor,
        },
      };
    }
    if (args.resource === "people") {
      const fields = await apiFields(ctx, tenantId, "directoryPeople");
      const page = await ctx.db
        .query("directoryPeople")
        .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
        .paginate(paginationOpts);
      return {
        status: 200,
        body: {
          data: page.page
            .filter((row) => !row.excluded)
            .map((row) => ({
              id: row._id,
              customFields: fields(row.recordFields),
              displayName: row.displayName,
              email: row.mail ?? null,
              userPrincipalName: row.userPrincipalName ?? null,
              jobTitle: row.jobTitle ?? null,
              department: row.department ?? null,
              status: row.status,
            })),
          nextCursor: page.isDone ? null : page.continueCursor,
        },
      };
    }
    if (args.resource === "stock") {
      const fields = await apiFields(ctx, tenantId, "stockItems");
      const categoryKeys = new Map<Id<"categories">, Set<string>>();
      const page = await ctx.db
        .query("stockItems")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", args.archived ?? false))
        .paginate(paginationOpts);
      const data = [];
      for (const item of page.page) {
        const balances = await ctx.db
          .query("stockBalances")
          .withIndex("by_item_and_location", (q) => q.eq("stockItemId", item._id))
          .take(200);
        if (item.categoryId && !categoryKeys.has(item.categoryId)) {
          const category = await ctx.db.get(item.categoryId);
          const specs = category?.tenantId === tenantId && category.kind === "stock" && !category.isArchived
            ? await ctx.db.query("categoryFields").withIndex("by_category", q => q.eq("categoryId", category._id)).take(40)
            : [];
          categoryKeys.set(item.categoryId, new Set(specs.filter(f => f.tenantId === tenantId && !f.isArchived).map(f => f.key)));
        }
        const keys = item.categoryId && categoryKeys.get(item.categoryId);
        data.push({
          id: item._id,
          customFields: fields(item.recordFields),
          categoryFields: Object.fromEntries(
            (item.customFields ?? []).filter((f) => keys?.has(f.key)).map((f) => [f.key, parseFieldValue(f.valueJson)]),
          ),
          sku: item.sku,
          name: item.name,
          unit: item.unit ?? null,
          reorderPoint: item.reorderPoint ?? null,
          onHand: balances.reduce((sum, row) => sum + row.quantity, 0),
        });
      }
      return { status: 200, body: { data, nextCursor: page.isDone ? null : page.continueCursor } };
    }
    if (args.resource === "licenses") {
      const fields = await apiFields(ctx, tenantId, "softwareLicenses");
      const page = await ctx.db
        .query("softwareLicenses")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", args.archived ?? false))
        .paginate(paginationOpts);
      const data = [];
      for (const license of page.page) {
        data.push({
          id: license._id,
          customFields: fields(license.recordFields),
          name: license.name,
          vendor: license.vendor ?? null,
          kind: license.kind,
          seats: license.seats ?? null,
          seatsUsed: await seatsUsed(ctx, license),
          renewalDay: license.renewalDay ?? null,
          autoRenews: license.autoRenews,
          costMinor: license.costMinor ?? null,
          currency: license.currency ?? null,
          billing: license.billing ?? null,
        });
      }
      return { status: 200, body: { data, nextCursor: page.isDone ? null : page.continueCursor } };
    }
    if (args.resource === "vendors") {
      if (args.id) {
        const vendorId = ctx.db.normalizeId("vendors", args.id);
        const vendor = vendorId ? await ctx.db.get(vendorId) : null;
        if (!vendor || vendor.tenantId !== tenantId) return { status: 404, body: { error: "Vendor was not found." } };
        return {
          status: 200,
          body: {
            id: vendor._id,
            name: vendor.name,
            kind: vendor.kind,
            website: vendor.website ?? null,
            supportEmail: vendor.supportEmail ?? null,
            supportPhone: vendor.supportPhone ?? null,
            accountNumber: vendor.accountNumber ?? null,
            paymentTerms: vendor.paymentTerms ?? null,
            rmaPortalUrl: vendor.rmaPortalUrl ?? null,
            archived: vendor.isArchived,
            updatedAt: new Date(vendor.updatedAt).toISOString(),
          },
        };
      }
      const page = await ctx.db
        .query("vendors")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", args.archived ?? false))
        .paginate(paginationOpts);
      return {
        status: 200,
        body: {
          data: page.page.map((vendor) => ({
            id: vendor._id,
            name: vendor.name,
            kind: vendor.kind,
            website: vendor.website ?? null,
            supportEmail: vendor.supportEmail ?? null,
            supportPhone: vendor.supportPhone ?? null,
            accountNumber: vendor.accountNumber ?? null,
            paymentTerms: vendor.paymentTerms ?? null,
            archived: vendor.isArchived,
            updatedAt: new Date(vendor.updatedAt).toISOString(),
          })),
          nextCursor: page.isDone ? null : page.continueCursor,
        },
      };
    }
    if (args.resource === "shipments") {
      if (args.id) {
        const shipmentId = ctx.db.normalizeId("shipments", args.id);
        const shipment = shipmentId ? await ctx.db.get(shipmentId) : null;
        if (!shipment || shipment.tenantId !== tenantId) return { status: 404, body: { error: "Shipment was not found." } };
        return {
          status: 200,
          body: {
            id: shipment._id,
            direction: shipment.direction,
            status: shipment.status,
            carrier: shipment.carrier,
            trackingNumber: shipment.trackingNumber ?? null,
            trackingUrl: shipment.trackingUrl ?? null,
            recipientName: shipment.recipientName,
            recipientEmail: shipment.recipientEmail ?? null,
            assetIds: shipment.assetIds,
            notes: shipment.notes ?? null,
            shippedAt: shipment.shippedAt ? new Date(shipment.shippedAt).toISOString() : null,
            deliveredAt: shipment.deliveredAt ? new Date(shipment.deliveredAt).toISOString() : null,
            createdAt: new Date(shipment.createdAt).toISOString(),
            updatedAt: new Date(shipment.updatedAt).toISOString(),
          },
        };
      }
      const page = await ctx.db
        .query("shipments")
        .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
        .order("desc")
        .paginate(paginationOpts);
      return {
        status: 200,
        body: {
          data: page.page.map((shipment) => ({
            id: shipment._id,
            direction: shipment.direction,
            status: shipment.status,
            carrier: shipment.carrier,
            trackingNumber: shipment.trackingNumber ?? null,
            trackingUrl: shipment.trackingUrl ?? null,
            recipientName: shipment.recipientName,
            recipientEmail: shipment.recipientEmail ?? null,
            assetIds: shipment.assetIds,
            createdAt: new Date(shipment.createdAt).toISOString(),
            updatedAt: new Date(shipment.updatedAt).toISOString(),
          })),
          nextCursor: page.isDone ? null : page.continueCursor,
        },
      };
    }
    if (args.resource === "purchase-orders") {
      if (args.id) {
        const poId = ctx.db.normalizeId("purchaseOrders", args.id);
        const byId = poId ? await ctx.db.get(poId) : null;
        const po =
          byId && byId.tenantId === tenantId
            ? byId
            : await ctx.db
                .query("purchaseOrders")
                .withIndex("by_company_number", (q) => q.eq("tenantId", tenantId).eq("number", args.id!))
                .first();
        if (!po) return { status: 404, body: { error: "Purchase order was not found." } };
        return {
          status: 200,
          body: {
            id: po._id,
            number: po.number,
            vendor: po.vendor,
            expectedDay: po.expectedDay,
            costCenter: po.costCenter,
            currency: po.currency,
            totalMinor: po.totalMinor,
            status: po.status,
            lines: po.lines,
            createdAt: new Date(po.createdAt).toISOString(),
            updatedAt: new Date(po.updatedAt).toISOString(),
          },
        };
      }
      const page = await ctx.db
        .query("purchaseOrders")
        .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
        .order("desc")
        .paginate(paginationOpts);
      return {
        status: 200,
        body: {
          data: page.page.map((po) => ({
            id: po._id,
            number: po.number,
            vendor: po.vendor,
            expectedDay: po.expectedDay,
            costCenter: po.costCenter,
            currency: po.currency,
            totalMinor: po.totalMinor,
            status: po.status,
            lineCount: po.lines.length,
            createdAt: new Date(po.createdAt).toISOString(),
            updatedAt: new Date(po.updatedAt).toISOString(),
          })),
          nextCursor: page.isDone ? null : page.continueCursor,
        },
      };
    }
    const fields = await apiFields(ctx, tenantId, "contracts");
    const page = await ctx.db
      .query("contracts")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", args.archived ?? false))
      .paginate(paginationOpts);
    return {
      status: 200,
      body: {
        data: page.page.map((contract) => ({
          id: contract._id,
          customFields: fields(contract.recordFields),
          name: contract.name,
          vendor: contract.vendor ?? null,
          kind: contract.kind,
          reference: contract.reference ?? null,
          startDay: contract.startDay ?? null,
          endDay: contract.endDay ?? null,
          noticeDays: contract.noticeDays ?? null,
          autoRenews: contract.autoRenews,
        })),
        nextCursor: page.isDone ? null : page.continueCursor,
      },
    };
  },
});

/* ---------------------------------- webhooks ---------------------------------- */

export const listWebhooks = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireApiAdmin(ctx);
    const rows = await ctx.db
      .query("webhookEndpoints")
      .withIndex("by_company", (q) => q.eq("tenantId", access.company._id))
      .take(WEBHOOKS_MAX + 5);
    const endpoints = [];
    for (const row of rows) {
      const recent = await ctx.db
        .query("webhookDeliveries")
        .withIndex("by_endpoint_and_created", (q) => q.eq("endpointId", row._id))
        .order("desc")
        .take(10);
      endpoints.push({
        id: row._id,
        url: row.url,
        events: row.events,
        enabled: row.enabled,
        description: row.description ?? null,
        consecutiveFailures: row.consecutiveFailures,
        lastDeliveryAt: row.lastDeliveryAt ?? null,
        recent: recent.map((delivery) => ({
          id: delivery._id,
          event: delivery.event,
          status: delivery.status,
          attempts: delivery.attempts,
          responseStatus: delivery.responseStatus ?? null,
          error: delivery.error ?? null,
          createdAt: delivery.createdAt,
        })),
      });
    }
    return { endpoints };
  },
});

export const createWebhook = mutation({
  args: { url: v.string(), events: v.array(v.string()), description: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireApiAdmin(ctx);
    const tenantId = access.company._id;
    const url = cleanWebhookUrl(args.url);
    if (!url) throw itamError("BAD_REQUEST", "The URL must be https on a public address.");
    const events = [...new Set(args.events)];
    if (events.length === 0 || !events.every((event) => (WEBHOOK_EVENTS as readonly string[]).includes(event))) {
      throw itamError("BAD_REQUEST", "Choose at least one event.");
    }
    const existing = await ctx.db.query("webhookEndpoints").withIndex("by_company", (q) => q.eq("tenantId", tenantId)).take(WEBHOOKS_MAX + 1);
    if (existing.length >= WEBHOOKS_MAX) throw itamError("BAD_REQUEST", `A company can have at most ${WEBHOOKS_MAX} webhooks.`);
    const secret = `whsec_${randomToken(32)}`;
    const endpointId = await ctx.db.insert("webhookEndpoints", {
      tenantId,
      url,
      secret: sealSecret(secret, "integration", tenantId),
      events,
      enabled: true,
      description: args.description?.trim().slice(0, 120) || undefined,
      createdByUserId: access.user._id,
      createdAt: Date.now(),
      consecutiveFailures: 0,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "api.webhook_created",
      entityTable: "webhookEndpoints",
      entityId: endpointId,
      afterJson: JSON.stringify({ url, events }),
    });
    // The signing secret is shown once.
    return { endpointId, secret };
  },
});

export const updateWebhook = mutation({
  args: { endpointId: v.id("webhookEndpoints"), enabled: v.boolean(), events: v.array(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireApiAdmin(ctx);
    const row = await ctx.db.get(args.endpointId);
    if (!row || row.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Webhook was not found.");
    const events = [...new Set(args.events)];
    if (events.length === 0 || !events.every((event) => (WEBHOOK_EVENTS as readonly string[]).includes(event))) {
      throw itamError("BAD_REQUEST", "Choose at least one event.");
    }
    await ctx.db.patch(row._id, { enabled: args.enabled, events, ...(args.enabled && !row.enabled ? { consecutiveFailures: 0 } : {}) });
    return { ok: true };
  },
});

export const deleteWebhook = mutation({
  args: { endpointId: v.id("webhookEndpoints") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const row = await ctx.db.get(args.endpointId);
    if (!row || row.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Webhook was not found.");
    for (const delivery of await ctx.db
      .query("webhookDeliveries")
      .withIndex("by_endpoint_and_created", (q) => q.eq("endpointId", row._id))
      .take(500)) {
      await ctx.db.delete(delivery._id);
    }
    await ctx.db.delete(row._id);
    await writeAudit(ctx, { tenantId: row.tenantId, actorUserId: access.user._id, action: "api.webhook_deleted", entityTable: "webhookEndpoints", entityId: row._id });
    return { ok: true };
  },
});

export const sendTest = mutation({
  args: { endpointId: v.id("webhookEndpoints") },
  handler: async (ctx, args) => {
    const access = await requireApiAdmin(ctx);
    const row = await ctx.db.get(args.endpointId);
    if (!row || row.tenantId !== access.company._id) throw itamError("NOT_FOUND", "Webhook was not found.");
    await queueDeliveries(ctx, row.tenantId, [row._id], "ping", { occurredAt: new Date().toISOString(), data: { message: "Test from Nidus" } });
    return { ok: true };
  },
});

export const deliveryMaterial = internalQuery({
  args: { deliveryId: v.id("webhookDeliveries") },
  handler: async (ctx, args) => {
    const delivery = await ctx.db.get(args.deliveryId);
    if (!delivery || delivery.status !== "pending") return null;
    const endpoint = await ctx.db.get(delivery.endpointId);
    if (!endpoint || !endpoint.enabled) return null;
    return { url: endpoint.url, secret: openSecret(endpoint.secret, "integration", endpoint.tenantId), payloadJson: delivery.payloadJson, event: delivery.event, attempts: delivery.attempts };
  },
});

export const recordAttempt = internalMutation({
  args: { deliveryId: v.id("webhookDeliveries"), ok: v.boolean(), responseStatus: v.optional(v.number()), error: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const delivery = await ctx.db.get(args.deliveryId);
    if (!delivery) return null;
    const endpoint = await ctx.db.get(delivery.endpointId);
    const attempts = delivery.attempts + 1;
    const now = Date.now();
    if (args.ok) {
      await ctx.db.patch(delivery._id, { status: "sent", attempts, responseStatus: args.responseStatus, error: undefined, deliveredAt: now });
      if (endpoint) await ctx.db.patch(endpoint._id, { consecutiveFailures: 0, lastDeliveryAt: now });
      return null;
    }
    const retryIn = webhookRetryDelay(attempts);
    await ctx.db.patch(delivery._id, {
      status: retryIn === null ? "failed" : "pending",
      attempts,
      responseStatus: args.responseStatus,
      error: args.error?.slice(0, 200),
    });
    if (endpoint) {
      const failures = endpoint.consecutiveFailures + 1;
      await ctx.db.patch(endpoint._id, { consecutiveFailures: failures, ...(failures >= DISABLE_AFTER_FAILURES ? { enabled: false } : {}) });
    }
    if (retryIn !== null) await ctx.scheduler.runAfter(retryIn * 1000, internal.publicApi.deliver, { deliveryId: delivery._id });
    return null;
  },
});

export async function signWebhook(secret: string, timestamp: number, body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`)));
  return [...mac].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const deliver = internalAction({
  args: { deliveryId: v.id("webhookDeliveries") },
  handler: async (ctx, args) => {
    const material = await ctx.runQuery(internal.publicApi.deliveryMaterial, args);
    if (!material) return null;
    if (!cleanWebhookUrl(material.url)) {
      await ctx.runMutation(internal.publicApi.recordAttempt, {
        deliveryId: args.deliveryId,
        ok: false,
        error: "Webhook URL is not allowed.",
      });
      return null;
    }
    const timestamp = Math.floor(Date.now() / 1000);
    try {
      const response = await outboundFetchWithin(DELIVERY_TIMEOUT_MS)(material.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Nidus-Webhooks/1",
          "Nidus-Event": material.event,
          "Nidus-Delivery": args.deliveryId,
          "Nidus-Signature": `t=${timestamp},v1=${await signWebhook(material.secret, timestamp, material.payloadJson)}`,
        },
        body: material.payloadJson,
      });
      await ctx.runMutation(internal.publicApi.recordAttempt, {
        deliveryId: args.deliveryId,
        ok: response.status >= 200 && response.status < 300,
        responseStatus: response.status,
        ...(response.ok ? {} : { error: `HTTP ${response.status}` }),
      });
    } catch (error) {
      await ctx.runMutation(internal.publicApi.recordAttempt, {
        deliveryId: args.deliveryId,
        ok: false,
        error: error instanceof Error ? error.message : "Request failed",
      });
    }
    return null;
  },
});

/** Daily: drop deliveries older than 30 days. */
export const pruneDeliveries = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db
      .query("webhookDeliveries")
      .withIndex("by_created", (q) => q.lt("createdAt", Date.now() - 30 * 86_400_000))
      .take(500);
    for (const row of old) await ctx.db.delete(row._id);
    if (old.length === 500) await ctx.scheduler.runAfter(0, internal.publicApi.pruneDeliveries, {});
    return { deleted: old.length };
  },
});

/* ----------------------------------- writing ---------------------------------- */

function isoToMs(value: unknown, label: string) {
  if (value === undefined || value === null || value === "") return undefined;
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(ms)) throw itamError("BAD_REQUEST", `${label} must be an ISO date, like 2027-01-31.`);
  return ms;
}

function ownershipFrom(value: unknown): AssetOwnership | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "string" && (ASSET_OWNERSHIP as readonly string[]).includes(value)) return value as AssetOwnership;
  throw itamError("BAD_REQUEST", `ownership must be one of ${ASSET_OWNERSHIP.join(", ")}.`);
}

function optionalText(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

async function resolveCategory(ctx: QueryCtx, tenantId: Id<"tenants">, body: Record<string, unknown>) {
  if (typeof body.categoryId === "string") {
    const id = ctx.db.normalizeId("categories", body.categoryId);
    const row = id ? await ctx.db.get(id) : null;
    if (row && row.tenantId === tenantId) return row._id;
  }
  if (typeof body.category === "string") {
    const wanted = body.category.trim().toLowerCase();
    const rows = await ctx.db.query("categories").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false)).take(500);
    const row = rows.find((candidate) => candidate.name.toLowerCase() === wanted && candidate.kind !== "stock");
    if (row) return row._id;
  }
  throw itamError("BAD_REQUEST", "Give an asset category by `category` (its name) or `categoryId`.");
}

async function resolveLocation(ctx: QueryCtx, tenantId: Id<"tenants">, body: Record<string, unknown>) {
  if (typeof body.locationId === "string") {
    const id = ctx.db.normalizeId("locations", body.locationId);
    const row = id ? await ctx.db.get(id) : null;
    if (row && row.tenantId === tenantId) return row._id;
    throw itamError("BAD_REQUEST", "That locationId is not in this company.");
  }
  if (typeof body.location === "string") {
    const wanted = body.location.trim().toLowerCase();
    const rows = await ctx.db.query("locations").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false)).take(2000);
    const row = rows.find((candidate) => candidate.path.toLowerCase() === wanted || candidate.name.toLowerCase() === wanted);
    if (!row) throw itamError("BAD_REQUEST", `No location named ${body.location}.`);
    return row._id;
  }
  return undefined;
}

function customFieldsFrom(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.entries(value as Record<string, unknown>).map(([key, field]) => ({ key, valueJson: JSON.stringify(field) }));
}

/**
 * Full write parity across `/api/v1` (Wave 3E):
 * - POST/PATCH /api/v1/assets/{tag?}
 * - POST /api/v1/assets/{tag}/assign, /return, /telemetry
 * - POST /api/v1/stock/movements
 * - POST/PATCH /api/v1/vendors/{id?}
 * - POST/PATCH /api/v1/shipments/{id?}
 * - POST /api/v1/repairs
 * - POST /api/v1/contracts
 * - POST /api/v1/licenses/{id}/seats
 * - POST /api/v1/purchase-orders
 *
 * Runs the same checks as the app as the admin who issued the key, and writes
 * the audit log with `via: api`. Errors throw so nothing is half-written.
 */
export const write = internalMutation({
  args: {
    keyId: v.id("apiKeys"),
    method: v.union(v.literal("POST"), v.literal("PATCH")),
    resource: v.optional(v.string()),
    id: v.optional(v.string()),
    subresource: v.optional(v.string()),
    body: v.any(),
  },
  handler: async (ctx, args): Promise<{ status: number; body: unknown }> => {
    const key = await ctx.db.get(args.keyId);
    if (!key || key.revokedAt) return { status: 401, body: { error: "Invalid API key." } };
    const company = await ctx.db.get(key.tenantId);
    if (!company || company.status !== "active") return { status: 403, body: { error: "This company is suspended." } };
    const modules = await loadModules(ctx, key.tenantId);
    if (!hasFeature(modules, "api")) return { status: 403, body: { error: "The API is not turned on for this company." } };
    const user = await ctx.db.get(key.createdByUserId);
    if (!user || user.tenantId !== key.tenantId || user.isArchived || !user.accountEnabled) {
      return { status: 403, body: { error: "The admin who created this key no longer has access. Create a new key." } };
    }
    const { roles, permissions } = await grantsForUser(ctx, user);
    if (!permissions.includes("admin.access")) {
      return { status: 403, body: { error: "The admin who created this key no longer has access. Create a new key." } };
    }
    const tenantId = key.tenantId;
    const resource = args.resource ?? "assets";
    const body = args.body && typeof args.body === "object" && !Array.isArray(args.body) ? (args.body as Record<string, unknown>) : {};
    const now = Date.now();
    const viaMeta = JSON.stringify({ via: "api" });

    const requireWriteAccess = (scope: ApiScope, perm: (typeof permissions)[number], label: string) => {
      if (!key.scopes.includes(scope)) {
        return { status: 403, body: { error: `This key cannot change ${label} (missing ${scope} scope).` } };
      }
      if (!permissions.includes(perm)) {
        return { status: 403, body: { error: "The admin who created this key no longer has access. Create a new key." } };
      }
      return null;
    };

    const resolvePersonOrUser = async (raw: Record<string, unknown>) => {
      if (typeof raw.userId === "string") {
        const uid = ctx.db.normalizeId("users", raw.userId);
        const u = uid ? await ctx.db.get(uid) : null;
        if (!u || u.tenantId !== tenantId) throw itamError("BAD_REQUEST", "User was not found in this company.");
        return { userId: u._id, personId: undefined };
      }
      if (typeof raw.personId === "string") {
        const pid = ctx.db.normalizeId("directoryPeople", raw.personId);
        const p = pid ? await ctx.db.get(pid) : null;
        if (!p || p.tenantId !== tenantId) throw itamError("BAD_REQUEST", "Directory person was not found in this company.");
        return { userId: undefined, personId: p._id };
      }
      if (typeof raw.email === "string" && raw.email.trim()) {
        const wanted = raw.email.trim().toLowerCase();
        const users = await ctx.db
          .query("users")
          .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
          .take(500);
        const u = users.find((row) => !row.isArchived && row.email?.toLowerCase() === wanted);
        if (u) return { userId: u._id, personId: undefined };
        const people = await ctx.db
          .query("directoryPeople")
          .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
          .take(500);
        const p = people.find(
          (row) => !row.excluded && (row.mail?.toLowerCase() === wanted || row.userPrincipalName?.toLowerCase() === wanted),
        );
        if (p) return { userId: undefined, personId: p._id };
        throw itamError("BAD_REQUEST", `No active user or directory person with email ${raw.email}.`);
      }
      return { userId: undefined, personId: undefined };
    };

    /* ---------------------------------- assets ---------------------------------- */
    if (resource === "assets") {
      if (args.subresource === "assign") {
        if (args.method !== "POST" || !args.id) return { status: 405, body: { error: "POST /api/v1/assets/{assetTag}/assign." } };
        const denied = requireWriteAccess("assets.write", "assets.assign", "asset assignments");
        if (denied) return denied;
        const canonical = canonicalAssetTag(args.id) ?? args.id.toUpperCase();
        const found = await findAssetByTag(ctx, tenantId, canonical);
        const asset = found?.asset ?? null;
        if (!asset) return { status: 404, body: { error: "Asset was not found." } };
        const locationId = await resolveLocation(ctx, tenantId, body);
        const notes = optionalText(body.notes)?.trim().slice(0, 400);
        if (locationId && !body.userId && !body.personId && !body.email) {
          if (asset.isArchived) throw itamError("BAD_REQUEST", "Archived assets cannot be assigned.");
          const active = await ctx.db
            .query("custodyAssignments")
            .withIndex("by_company_asset_status", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id).eq("status", "active"))
            .take(1);
          if (active.length > 0 || asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
            throw itamError("BAD_REQUEST", "Return the asset before assigning it again.");
          }
          if (asset.scheduledCheckoutId) throw itamError("BAD_REQUEST", "This asset is held for a scheduled checkout.");
          await ctx.db.insert("custodyAssignments", {
            tenantId,
            assetId: asset._id,
            assigneeLocationId: locationId,
            assignedByUserId: user._id,
            status: "active",
            assignedAt: now,
            suggestedFromIntune: false,
            acknowledgedAt: now,
            locationId,
            ...(notes ? { notes } : {}),
          });
          await ctx.db.patch(asset._id, { assigneeLocationId: locationId, locationId, status: "assigned", updatedAt: now });
          await writeAudit(ctx, {
            tenantId,
            actorUserId: user._id,
            action: "custody.assigned",
            entityTable: "assets",
            entityId: asset._id,
            afterJson: JSON.stringify({ assetTag: asset.assetTag, assigneeLocationId: locationId }),
            metadataJson: viaMeta,
          });
          return { status: 200, body: await presentAsset(ctx, (await ctx.db.get(asset._id))!) };
        }
        const target = await resolvePersonOrUser(body);
        if (!target.userId && !target.personId) {
          throw itamError("BAD_REQUEST", "Give userId, personId, email, or locationId to assign this asset.");
        }
        await assignAsset(
          ctx,
          { company, user, roles, permissions, scope: { all: true } },
          { assetId: asset._id, assigneeId: target.userId, assigneePersonId: target.personId, notes },
          { inCart: false, requestReceipt: false },
        );
        return { status: 200, body: await presentAsset(ctx, (await ctx.db.get(asset._id))!) };
      }

      if (args.subresource === "return") {
        if (args.method !== "POST" || !args.id) return { status: 405, body: { error: "POST /api/v1/assets/{assetTag}/return." } };
        const denied = requireWriteAccess("assets.write", "assets.assign", "asset returns");
        if (denied) return denied;
        const canonical = canonicalAssetTag(args.id) ?? args.id.toUpperCase();
        const found = await findAssetByTag(ctx, tenantId, canonical);
        const asset = found?.asset ?? null;
        if (!asset) return { status: 404, body: { error: "Asset was not found." } };
        const active = await ctx.db
          .query("custodyAssignments")
          .withIndex("by_company_asset_status", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id).eq("status", "active"))
          .take(2);
        const assignment = active[0];
        if (!assignment) throw itamError("BAD_REQUEST", "This asset has no active assignment.");
        const locationId = (await resolveLocation(ctx, tenantId, body)) ?? asset.locationId;
        const condRaw = optionalText(body.condition) ?? optionalText(body.returnCondition);
        if (condRaw && !(ASSET_CONDITIONS as readonly string[]).includes(condRaw)) {
          throw itamError("BAD_REQUEST", `condition must be one of ${ASSET_CONDITIONS.join(", ")}.`);
        }
        const returnCondition = condRaw as AssetCondition | undefined;
        const notes = optionalText(body.notes)?.trim().slice(0, 400);
        await ctx.db.patch(assignment._id, {
          status: "returned",
          returnedAt: now,
          ...(returnCondition ? { returnCondition } : {}),
          ...(notes ? { notes } : {}),
        });
        await ctx.db.patch(asset._id, {
          assigneeId: undefined,
          assigneePersonId: undefined,
          assigneeLocationId: undefined,
          status: "in_stock",
          ...(locationId ? { locationId } : {}),
          ...(returnCondition ? { condition: returnCondition } : {}),
          updatedAt: now,
        });
        await writeAudit(ctx, {
          tenantId,
          actorUserId: user._id,
          action: "custody.returned",
          entityTable: "assets",
          entityId: asset._id,
          afterJson: JSON.stringify({ assetTag: asset.assetTag, returnCondition: returnCondition ?? asset.condition }),
          metadataJson: viaMeta,
        });
        return { status: 200, body: await presentAsset(ctx, (await ctx.db.get(asset._id))!) };
      }

      if (args.subresource === "telemetry") {
        if (args.method !== "POST" || !args.id) return { status: 405, body: { error: "POST /api/v1/assets/{assetTag}/telemetry." } };
        const denied = requireWriteAccess("assets.write", "assets.write", "asset telemetry");
        if (denied) return denied;
        const canonical = canonicalAssetTag(args.id) ?? args.id.toUpperCase();
        const found = await findAssetByTag(ctx, tenantId, canonical);
        const asset = found?.asset ?? null;
        if (!asset) return { status: 404, body: { error: "Asset was not found." } };
        const encRaw = optionalText(body.encryptionState);
        if (encRaw && !(ENCRYPTION_STATES as readonly string[]).includes(encRaw)) {
          throw itamError("BAD_REQUEST", `encryptionState must be one of ${ENCRYPTION_STATES.join(", ")}.`);
        }
        const compRaw = optionalText(body.complianceState);
        if (compRaw && !(COMPLIANCE_STATES as readonly string[]).includes(compRaw)) {
          throw itamError("BAD_REQUEST", `complianceState must be one of ${COMPLIANCE_STATES.join(", ")}.`);
        }
        const telemetryId = await upsertTelemetryAs(
          ctx,
          tenantId,
          user._id,
          {
            assetId: asset._id,
            source: "api",
            encryptionState: encRaw as EncryptionState | undefined,
            complianceState: compRaw as ComplianceState | undefined,
            lastCheckInAt:
              typeof body.lastCheckInAt === "number"
                ? body.lastCheckInAt
                : isoToMs(body.lastCheckInAt, "lastCheckInAt"),
            osName: optionalText(body.osName),
            osVersion: optionalText(body.osVersion),
            cpuModel: optionalText(body.cpuModel),
            ramGb: typeof body.ramGb === "number" ? body.ramGb : undefined,
            storageTotalGb: typeof body.storageTotalGb === "number" ? body.storageTotalGb : undefined,
            storageFreeGb: typeof body.storageFreeGb === "number" ? body.storageFreeGb : undefined,
            batteryHealthPct: typeof body.batteryHealthPct === "number" ? body.batteryHealthPct : undefined,
            ipAddress: optionalText(body.ipAddress),
          },
          { via: "api" },
        );
        let installedSoftwareCount: number | undefined;
        if (Array.isArray(body.installedSoftware)) {
          const swItems = body.installedSoftware
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
            .map((item) => ({
              name: typeof item.name === "string" ? item.name : "",
              version: typeof item.version === "string" ? item.version : undefined,
              publisher: typeof item.publisher === "string" ? item.publisher : undefined,
            }))
            .filter((item) => item.name.trim().length > 0);
          installedSoftwareCount = await replaceInstalledSoftwareAs(ctx, tenantId, asset._id, "api", swItems);
        }
        return {
          status: 200,
          body: {
            assetId: asset._id,
            assetTag: asset.assetTag,
            telemetryId,
            ...(installedSoftwareCount !== undefined ? { installedSoftwareCount } : {}),
          },
        };
      }

      if (args.subresource) return { status: 404, body: { error: "Unknown asset endpoint." } };

      const denied = requireWriteAccess("assets.write", "assets.write", "assets");
      if (denied) return denied;
      const actor = { company, user, scope: { all: true as const }, via: "api" as const };
      const serials = Array.isArray(body.serials)
        ? body.serials.filter((value): value is string => typeof value === "string").map((serialRaw, index) => ({ serialRaw, isPrimary: index === 0 }))
        : undefined;
      const money =
        body.purchaseCostMinor === null
          ? { purchaseCostMinor: undefined, purchaseCurrency: undefined }
          : body.purchaseCostMinor !== undefined
            ? { purchaseCostMinor: Number(body.purchaseCostMinor), purchaseCurrency: optionalText(body.purchaseCurrency) }
            : {};

      if (args.method === "POST") {
        if (args.id) return { status: 405, body: { error: "POST to /api/v1/assets without a tag." } };
        const created = await createAssetAs(ctx, actor, {
          assetTag: optionalText(body.assetTag) ?? "",
          categoryId: await resolveCategory(ctx, tenantId, body),
          name: optionalText(body.name) ?? "",
          make: optionalText(body.make),
          model: optionalText(body.model),
          condition: (optionalText(body.condition) ?? "good") as CreateAssetArgs["condition"],
          status: (optionalText(body.status) ?? "in_stock") as CreateAssetArgs["status"],
          locationId: await resolveLocation(ctx, tenantId, body),
          purchaseDate: isoToMs(body.purchaseDate, "purchaseDate"),
          ...money,
          vendor: optionalText(body.vendor),
          costCenter: optionalText(body.costCenter),
          warrantyExpiresAt: isoToMs(body.warrantyExpires, "warrantyExpires"),
          ownership: ownershipFrom(body.ownership),
          notes: optionalText(body.notes),
          serials: serials ?? [],
          customFields: customFieldsFrom(body.customFields) ?? [],
        });
        const asset = (await ctx.db.get(created.assetId))!;
        return { status: 201, body: await presentAsset(ctx, asset) };
      }

      if (!args.id) return { status: 405, body: { error: "PATCH /api/v1/assets/{assetTag}." } };
      const canonical = canonicalAssetTag(args.id) ?? args.id.toUpperCase();
      const found = await findAssetByTag(ctx, tenantId, canonical);
      const asset = found?.asset ?? null;
      if (!asset) return { status: 404, body: { error: "Asset was not found." } };
      const currentSerials = await ctx.db.query("assetSerials").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(20);
      const has = (field: string) => Object.prototype.hasOwnProperty.call(body, field);
      await updateAssetAs(ctx, actor, {
        assetId: asset._id,
        assetTag: optionalText(body.assetTag) ?? asset.assetTag,
        categoryId: has("category") || has("categoryId") ? await resolveCategory(ctx, tenantId, body) : asset.categoryId,
        name: optionalText(body.name) ?? asset.name,
        make: has("make") ? optionalText(body.make) : asset.make,
        model: has("model") ? optionalText(body.model) : asset.model,
        condition: (optionalText(body.condition) ?? asset.condition) as UpdateAssetArgs["condition"],
        status: (optionalText(body.status) ?? asset.status) as UpdateAssetArgs["status"],
        locationId: has("location") || has("locationId") ? await resolveLocation(ctx, tenantId, body) : asset.locationId,
        purchaseDate: has("purchaseDate") ? isoToMs(body.purchaseDate, "purchaseDate") : asset.purchaseDate,
        ...(has("purchaseCostMinor") ? money : { purchaseCostMinor: asset.purchaseCostMinor, purchaseCurrency: asset.purchaseCurrency }),
        vendor: has("vendor") ? optionalText(body.vendor) : asset.vendor,
        ...(has("costCenter") ? { costCenter: optionalText(body.costCenter) ?? null } : {}),
        warrantyExpiresAt: has("warrantyExpires") ? isoToMs(body.warrantyExpires, "warrantyExpires") : asset.warrantyExpiresAt,
        ...(has("ownership") ? { ownership: ownershipFrom(body.ownership) ?? "owned" } : {}),
        notes: has("notes") ? optionalText(body.notes) : asset.notes,
        serials: serials ?? currentSerials.map((row) => ({ serialRaw: row.serialRaw, isPrimary: row.isPrimary })),
        customFields: (() => {
          const changes = customFieldsFrom(body.customFields);
          if (!changes) return asset.customFields;
          const merged = new Map(asset.customFields.map((row) => [row.key, row.valueJson]));
          for (const row of changes) merged.set(row.key, row.valueJson);
          return [...merged].map(([key, valueJson]) => ({ key, valueJson }));
        })(),
      });
      return { status: 200, body: await presentAsset(ctx, (await ctx.db.get(asset._id))!) };
    }

    /* ------------------------------ stock movements ------------------------------ */
    if (resource === "stock") {
      if (args.method !== "POST" || args.id !== "movements" || args.subresource) {
        return { status: 405, body: { error: "POST /api/v1/stock/movements." } };
      }
      const denied = requireWriteAccess("inventory.write", "inventory.write", "stock");
      if (denied) return denied;
      if (!hasFeature(modules, "inventory")) return { status: 404, body: { error: "Inventory is turned off." } };

      let stockItemId: Id<"stockItems"> | null = null;
      if (typeof body.stockItemId === "string") {
        const id = ctx.db.normalizeId("stockItems", body.stockItemId);
        const item = id ? await ctx.db.get(id) : null;
        if (item && item.tenantId === tenantId) stockItemId = item._id;
      } else if (typeof body.sku === "string") {
        const sku = canonicalSku(body.sku) ?? body.sku.trim().toUpperCase();
        const item = await ctx.db
          .query("stockItems")
          .withIndex("by_company_and_sku", (q) => q.eq("tenantId", tenantId).eq("sku", sku))
          .first();
        if (item) stockItemId = item._id;
      }
      if (!stockItemId) throw itamError("BAD_REQUEST", "Give a valid `stockItemId` or `sku`.");

      const moveType = optionalText(body.movementType);
      if (!moveType || !(STOCK_MOVEMENT_TYPES as readonly string[]).includes(moveType)) {
        throw itamError("BAD_REQUEST", `movementType must be one of ${STOCK_MOVEMENT_TYPES.join(", ")}.`);
      }
      const quantity = Number(body.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw itamError("BAD_REQUEST", "quantity must be a positive whole number.");
      }
      const fromLocationId =
        body.fromLocationId || body.fromLocation
          ? await resolveLocation(ctx, tenantId, { locationId: body.fromLocationId, location: body.fromLocation })
          : undefined;
      const toLocationId =
        body.toLocationId || body.toLocation
          ? await resolveLocation(ctx, tenantId, { locationId: body.toLocationId, location: body.toLocation })
          : undefined;
      const moved = await applyStockMovement(ctx, {
        tenantId,
        actorUserId: user._id,
        stockItemId,
        movementType: moveType as StockMovementType,
        quantity,
        fromLocationId,
        toLocationId,
        reason: optionalText(body.reason),
        idempotencyKey: optionalText(body.idempotencyKey),
      });
      return { status: 201, body: { movementId: moved.movementId, replayed: moved.replayed } };
    }

    /* ---------------------------------- vendors ---------------------------------- */
    if (resource === "vendors") {
      const denied = requireWriteAccess("vendors.write", "assets.write", "vendors");
      if (denied) return denied;
      if (args.subresource) return { status: 404, body: { error: "Unknown vendor endpoint." } };

      if (args.method === "POST") {
        if (args.id) return { status: 405, body: { error: "POST /api/v1/vendors without an id." } };
        const name = optionalText(body.name)?.trim().slice(0, 120) ?? "";
        if (!name) throw itamError("BAD_REQUEST", "Vendor name is required.");
        const kindRaw = optionalText(body.kind) ?? "other";
        if (!(VENDOR_KINDS as readonly string[]).includes(kindRaw)) {
          throw itamError("BAD_REQUEST", `kind must be one of ${VENDOR_KINDS.join(", ")}.`);
        }
        const keyName = vendorNameKey(name);
        const dup = await ctx.db
          .query("vendors")
          .withIndex("by_company_and_name_key", (q) => q.eq("tenantId", tenantId).eq("nameKey", keyName))
          .first();
        if (dup) throw itamError("BAD_REQUEST", `A vendor named ${name} already exists.`);
        const websiteParsed = body.website ? cleanVendorUrl(optionalText(body.website)) : { ok: true as const, url: undefined };
        if (!websiteParsed.ok) throw itamError("BAD_REQUEST", websiteParsed.error);
        const rmaParsed = body.rmaPortalUrl ? cleanVendorUrl(optionalText(body.rmaPortalUrl)) : { ok: true as const, url: undefined };
        if (!rmaParsed.ok) throw itamError("BAD_REQUEST", rmaParsed.error);
        const vendorId = await ctx.db.insert("vendors", {
          tenantId,
          name,
          nameKey: keyName,
          aliases: [],
          kind: kindRaw as VendorKind,
          ...(websiteParsed.url ? { website: websiteParsed.url } : {}),
          ...(optionalText(body.supportEmail)?.trim() ? { supportEmail: optionalText(body.supportEmail)!.trim().slice(0, 160) } : {}),
          ...(optionalText(body.supportPhone)?.trim() ? { supportPhone: optionalText(body.supportPhone)!.trim().slice(0, 60) } : {}),
          ...(optionalText(body.accountNumber)?.trim() ? { accountNumber: optionalText(body.accountNumber)!.trim().slice(0, 80) } : {}),
          ...(optionalText(body.paymentTerms)?.trim() ? { paymentTerms: optionalText(body.paymentTerms)!.trim().slice(0, 80) } : {}),
          ...(rmaParsed.url ? { rmaPortalUrl: rmaParsed.url } : {}),
          ...(optionalText(body.notes)?.trim() ? { notes: optionalText(body.notes)!.trim().slice(0, 1000) } : {}),
          isArchived: false,
          createdByUserId: user._id,
          createdAt: now,
          updatedAt: now,
        });
        await writeAudit(ctx, {
          tenantId,
          actorUserId: user._id,
          action: "vendor.created",
          entityTable: "vendors",
          entityId: vendorId,
          afterJson: JSON.stringify({ name, kind: kindRaw }),
          metadataJson: viaMeta,
        });
        return { status: 201, body: { id: vendorId, name, kind: kindRaw } };
      }

      if (!args.id) return { status: 405, body: { error: "PATCH /api/v1/vendors/{vendorId}." } };
      const vendorId = ctx.db.normalizeId("vendors", args.id);
      const vendor = vendorId ? await ctx.db.get(vendorId) : null;
      if (!vendor || vendor.tenantId !== tenantId) return { status: 404, body: { error: "Vendor was not found." } };
      const name = optionalText(body.name)?.trim().slice(0, 120) || vendor.name;
      const kindRaw = optionalText(body.kind) ?? vendor.kind;
      if (!(VENDOR_KINDS as readonly string[]).includes(kindRaw)) {
        throw itamError("BAD_REQUEST", `kind must be one of ${VENDOR_KINDS.join(", ")}.`);
      }
      const patch: Partial<Doc<"vendors">> = {
        name,
        nameKey: vendorNameKey(name),
        kind: kindRaw as VendorKind,
        updatedAt: now,
      };
      if (Object.prototype.hasOwnProperty.call(body, "supportEmail")) {
        patch.supportEmail = optionalText(body.supportEmail)?.trim().slice(0, 160) || undefined;
      }
      if (Object.prototype.hasOwnProperty.call(body, "supportPhone")) {
        patch.supportPhone = optionalText(body.supportPhone)?.trim().slice(0, 60) || undefined;
      }
      if (Object.prototype.hasOwnProperty.call(body, "paymentTerms")) {
        patch.paymentTerms = optionalText(body.paymentTerms)?.trim().slice(0, 80) || undefined;
      }
      if (Object.prototype.hasOwnProperty.call(body, "notes")) {
        patch.notes = optionalText(body.notes)?.trim().slice(0, 1000) || undefined;
      }
      await ctx.db.patch(vendor._id, patch);
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "vendor.updated",
        entityTable: "vendors",
        entityId: vendor._id,
        afterJson: JSON.stringify({ name, kind: kindRaw }),
        metadataJson: viaMeta,
      });
      return { status: 200, body: { id: vendor._id, name, kind: kindRaw } };
    }

    /* --------------------------------- shipments --------------------------------- */
    if (resource === "shipments") {
      const denied = requireWriteAccess("shipments.write", "assets.write", "shipments");
      if (denied) return denied;
      if (args.subresource) return { status: 404, body: { error: "Unknown shipment endpoint." } };

      if (args.method === "POST") {
        if (args.id) return { status: 405, body: { error: "POST /api/v1/shipments without an id." } };
        const recipientName = optionalText(body.recipientName)?.trim().slice(0, 120) ?? "";
        if (!recipientName) throw itamError("BAD_REQUEST", "recipientName is required.");
        const dirRaw = optionalText(body.direction) ?? "outbound_deployment";
        if (!(SHIPMENT_DIRECTIONS as readonly string[]).includes(dirRaw)) {
          throw itamError("BAD_REQUEST", `direction must be one of ${SHIPMENT_DIRECTIONS.join(", ")}.`);
        }
        const carrierRaw = optionalText(body.carrier) ?? "ups";
        if (!(SHIPMENT_CARRIERS as readonly string[]).includes(carrierRaw)) {
          throw itamError("BAD_REQUEST", `carrier must be one of ${SHIPMENT_CARRIERS.join(", ")}.`);
        }
        const statusRaw = optionalText(body.status) ?? "draft";
        if (!(SHIPMENT_STATUSES as readonly string[]).includes(statusRaw)) {
          throw itamError("BAD_REQUEST", `status must be one of ${SHIPMENT_STATUSES.join(", ")}.`);
        }
        const assetIds: Id<"assets">[] = [];
        if (Array.isArray(body.assetTags)) {
          for (const rawTag of body.assetTags.slice(0, 50)) {
            if (typeof rawTag !== "string") continue;
            const found = await findAssetByTag(ctx, tenantId, canonicalAssetTag(rawTag) ?? rawTag.toUpperCase());
            if (found?.asset) assetIds.push(found.asset._id);
          }
        }
        const trackingNumber = optionalText(body.trackingNumber)?.trim().slice(0, 80) || undefined;
        const customUrl = body.trackingUrl ? cleanCustomTrackingUrl(optionalText(body.trackingUrl) ?? "") ?? undefined : undefined;
        const trackingUrl = customUrl ?? carrierTrackingUrl(carrierRaw as ShipmentCarrier, trackingNumber) ?? undefined;
        const shipmentId = await ctx.db.insert("shipments", {
          tenantId,
          direction: dirRaw as ShipmentDirection,
          status: statusRaw as ShipmentStatus,
          carrier: carrierRaw as ShipmentCarrier,
          ...(trackingNumber ? { trackingNumber } : {}),
          ...(trackingUrl ? { trackingUrl } : {}),
          recipientName,
          ...(optionalText(body.recipientEmail)?.trim() ? { recipientEmail: optionalText(body.recipientEmail)!.trim().slice(0, 160) } : {}),
          ...(optionalText(body.recipientAddress)?.trim() ? { recipientAddress: optionalText(body.recipientAddress)!.trim().slice(0, 300) } : {}),
          assetIds,
          stockLines: [],
          ...(optionalText(body.notes)?.trim() ? { notes: optionalText(body.notes)!.trim().slice(0, 500) } : {}),
          ...(statusRaw === "shipped" || statusRaw === "in_transit" ? { shippedAt: now } : {}),
          ...(statusRaw === "delivered" ? { shippedAt: now, deliveredAt: now } : {}),
          createdByUserId: user._id,
          createdAt: now,
          updatedAt: now,
        });
        await writeAudit(ctx, {
          tenantId,
          actorUserId: user._id,
          action: "shipment.created",
          entityTable: "shipments",
          entityId: shipmentId,
          afterJson: JSON.stringify({ recipientName, direction: dirRaw, status: statusRaw, carrier: carrierRaw, trackingNumber }),
          metadataJson: viaMeta,
        });
        return { status: 201, body: { id: shipmentId, status: statusRaw, trackingNumber: trackingNumber ?? null, trackingUrl: trackingUrl ?? null } };
      }

      if (!args.id) return { status: 405, body: { error: "PATCH /api/v1/shipments/{shipmentId}." } };
      const shipmentId = ctx.db.normalizeId("shipments", args.id);
      const shipment = shipmentId ? await ctx.db.get(shipmentId) : null;
      if (!shipment || shipment.tenantId !== tenantId) return { status: 404, body: { error: "Shipment was not found." } };
      const nextStatus = (optionalText(body.status) ?? shipment.status) as ShipmentStatus;
      if (!(SHIPMENT_STATUSES as readonly string[]).includes(nextStatus)) {
        throw itamError("BAD_REQUEST", `status must be one of ${SHIPMENT_STATUSES.join(", ")}.`);
      }
      const nextCarrier = (optionalText(body.carrier) ?? shipment.carrier) as ShipmentCarrier;
      if (!(SHIPMENT_CARRIERS as readonly string[]).includes(nextCarrier)) {
        throw itamError("BAD_REQUEST", `carrier must be one of ${SHIPMENT_CARRIERS.join(", ")}.`);
      }
      const trackingNumber = Object.prototype.hasOwnProperty.call(body, "trackingNumber")
        ? optionalText(body.trackingNumber)?.trim().slice(0, 80) || undefined
        : shipment.trackingNumber;
      const trackingUrl = carrierTrackingUrl(nextCarrier, trackingNumber) ?? shipment.trackingUrl;
      await ctx.db.patch(shipment._id, {
        status: nextStatus,
        carrier: nextCarrier,
        trackingNumber,
        trackingUrl,
        ...(Object.prototype.hasOwnProperty.call(body, "notes") ? { notes: optionalText(body.notes)?.trim().slice(0, 500) || undefined } : {}),
        ...(nextStatus === "shipped" && !shipment.shippedAt ? { shippedAt: now } : {}),
        ...(nextStatus === "delivered" && !shipment.deliveredAt ? { deliveredAt: now, shippedAt: shipment.shippedAt ?? now } : {}),
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "shipment.updated",
        entityTable: "shipments",
        entityId: shipment._id,
        afterJson: JSON.stringify({ status: nextStatus, trackingNumber }),
        metadataJson: viaMeta,
      });
      return { status: 200, body: { id: shipment._id, status: nextStatus, trackingNumber: trackingNumber ?? null } };
    }

    /* ---------------------------------- repairs ---------------------------------- */
    if (resource === "repairs") {
      if (args.method !== "POST" || args.id || args.subresource) return { status: 405, body: { error: "POST /api/v1/repairs." } };
      const denied = requireWriteAccess("maintenance.write", "assets.write", "repairs");
      if (denied) return denied;
      if (!hasFeature(modules, "maintenance")) return { status: 404, body: { error: "Maintenance is turned off for this company." } };
      let asset: Doc<"assets"> | null = null;
      if (typeof body.assetTag === "string") {
        asset = (await findAssetByTag(ctx, tenantId, canonicalAssetTag(body.assetTag) ?? body.assetTag.toUpperCase()))?.asset ?? null;
      } else if (typeof body.assetId === "string") {
        const aid = ctx.db.normalizeId("assets", body.assetId);
        const found = aid ? await ctx.db.get(aid) : null;
        if (found && found.tenantId === tenantId) asset = found;
      }
      if (!asset) throw itamError("BAD_REQUEST", "Give a valid `assetTag` or `assetId`.");
      const title = optionalText(body.title)?.trim().slice(0, 140) ?? "";
      if (!title) throw itamError("BAD_REQUEST", "title is required.");
      const kindRaw = optionalText(body.kind) ?? "repair";
      if (!(MAINTENANCE_KINDS as readonly string[]).includes(kindRaw)) {
        throw itamError("BAD_REQUEST", `kind must be one of ${MAINTENANCE_KINDS.join(", ")}.`);
      }
      let costMinor: number | undefined;
      let currency: string | undefined;
      if (body.costMinor !== undefined && body.costMinor !== null) {
        const err = validateMoney(Number(body.costMinor), optionalText(body.currency) ?? "");
        if (err) throw itamError("BAD_REQUEST", err);
        costMinor = Number(body.costMinor);
        currency = optionalText(body.currency)!.trim().toUpperCase();
      }
      const repairId = await ctx.db.insert("maintenanceRecords", {
        tenantId,
        assetId: asset._id,
        kind: kindRaw as MaintenanceKind,
        status: "open",
        title,
        ...(optionalText(body.vendor)?.trim() ? { vendor: optionalText(body.vendor)!.trim().slice(0, 120) } : {}),
        ...(optionalText(body.reference)?.trim() ? { reference: optionalText(body.reference)!.trim().slice(0, 80) } : {}),
        ...(costMinor !== undefined ? { costMinor, currency } : {}),
        previousStatus: asset.status,
        openedAt: now,
        openedByUserId: user._id,
      });
      if (asset.status !== "in_repair") {
        await ctx.db.patch(asset._id, { status: "in_repair", updatedAt: now });
      }
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "maintenance.opened",
        entityTable: "maintenanceRecords",
        entityId: repairId,
        afterJson: JSON.stringify({ assetTag: asset.assetTag, kind: kindRaw, title }),
        metadataJson: viaMeta,
      });
      return { status: 201, body: { id: repairId, assetId: asset._id, assetTag: asset.assetTag, status: "open" } };
    }

    /* --------------------------------- contracts --------------------------------- */
    if (resource === "contracts") {
      if (args.method !== "POST" || args.id || args.subresource) return { status: 405, body: { error: "POST /api/v1/contracts." } };
      const denied = requireWriteAccess("contracts.write", "assets.write", "contracts");
      if (denied) return denied;
      if (!hasFeature(modules, "contracts")) return { status: 404, body: { error: "Contracts are turned off for this company." } };
      const name = optionalText(body.name)?.trim().slice(0, 140) ?? "";
      if (!name) throw itamError("BAD_REQUEST", "Contract name is required.");
      const kindRaw = optionalText(body.kind) ?? "support";
      if (!(CONTRACT_KINDS as readonly string[]).includes(kindRaw)) {
        throw itamError("BAD_REQUEST", `kind must be one of ${CONTRACT_KINDS.join(", ")}.`);
      }
      let costMinor: number | undefined;
      let currency: string | undefined;
      if (body.costMinor !== undefined && body.costMinor !== null) {
        const err = validateMoney(Number(body.costMinor), optionalText(body.currency) ?? "");
        if (err) throw itamError("BAD_REQUEST", err);
        costMinor = Number(body.costMinor);
        currency = optionalText(body.currency)!.trim().toUpperCase();
      }
      const contractId = await ctx.db.insert("contracts", {
        tenantId,
        name,
        kind: kindRaw as ContractKind,
        ...(optionalText(body.vendor)?.trim() ? { vendor: optionalText(body.vendor)!.trim().slice(0, 120) } : {}),
        ...(optionalText(body.reference)?.trim() ? { reference: optionalText(body.reference)!.trim().slice(0, 80) } : {}),
        ...(optionalText(body.startDay)?.trim() ? { startDay: optionalText(body.startDay)!.trim().slice(0, 10) } : {}),
        ...(optionalText(body.endDay)?.trim() ? { endDay: optionalText(body.endDay)!.trim().slice(0, 10) } : {}),
        ...(typeof body.noticeDays === "number" && Number.isInteger(body.noticeDays) && body.noticeDays >= 0
          ? { noticeDays: body.noticeDays }
          : {}),
        autoRenews: body.autoRenews === true,
        ...(costMinor !== undefined ? { costMinor, currency } : {}),
        ...(optionalText(body.notes)?.trim() ? { notes: optionalText(body.notes)!.trim().slice(0, 1000) } : {}),
        assetCount: 0,
        isArchived: false,
        createdAt: now,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "contract.created",
        entityTable: "contracts",
        entityId: contractId,
        afterJson: JSON.stringify({ name, kind: kindRaw }),
        metadataJson: viaMeta,
      });
      return { status: 201, body: { id: contractId, name, kind: kindRaw } };
    }

    /* ------------------------------- license seats ------------------------------- */
    if (resource === "licenses") {
      if (args.method !== "POST" || !args.id || args.subresource !== "seats") {
        return { status: 405, body: { error: "POST /api/v1/licenses/{licenseId}/seats." } };
      }
      const denied = requireWriteAccess("licenses.write", "assets.write", "licenses");
      if (denied) return denied;
      if (!hasFeature(modules, "licenses")) return { status: 404, body: { error: "Licenses are turned off for this company." } };
      const licenseId = ctx.db.normalizeId("softwareLicenses", args.id);
      const license = licenseId ? await ctx.db.get(licenseId) : null;
      if (!license || license.tenantId !== tenantId || license.isArchived) {
        return { status: 404, body: { error: "License was not found." } };
      }
      const used = await seatsUsed(ctx, license);
      if (license.seats !== undefined && used >= license.seats) {
        throw itamError("BAD_REQUEST", "All seats for this license are already assigned.");
      }
      let assetId: Id<"assets"> | undefined;
      let holderName = "";
      if (typeof body.assetTag === "string") {
        const found = await findAssetByTag(ctx, tenantId, canonicalAssetTag(body.assetTag) ?? body.assetTag.toUpperCase());
        if (!found?.asset) throw itamError("BAD_REQUEST", `Asset ${body.assetTag} was not found.`);
        assetId = found.asset._id;
        holderName = `${found.asset.assetTag} · ${found.asset.name}`;
      } else if (typeof body.assetId === "string") {
        const aid = ctx.db.normalizeId("assets", body.assetId);
        const found = aid ? await ctx.db.get(aid) : null;
        if (!found || found.tenantId !== tenantId) throw itamError("BAD_REQUEST", "Asset was not found.");
        assetId = found._id;
        holderName = `${found.assetTag} · ${found.name}`;
      }
      const target = assetId ? { userId: undefined, personId: undefined } : await resolvePersonOrUser(body);
      if (!assetId && !target.userId && !target.personId) {
        throw itamError("BAD_REQUEST", "Give userId, personId, email, assetTag, or assetId for the seat.");
      }
      if (!holderName) {
        if (target.userId) {
          holderName = (await ctx.db.get(target.userId))?.displayName ?? "User";
        } else if (target.personId) {
          holderName = (await ctx.db.get(target.personId))?.displayName ?? "Person";
        }
      }
      const seatId = await ctx.db.insert("licenseSeats", {
        tenantId,
        licenseId: license._id,
        holderName,
        ...(target.userId ? { userId: target.userId } : {}),
        ...(target.personId ? { personId: target.personId } : {}),
        ...(assetId ? { assetId } : {}),
        ...(optionalText(body.notes)?.trim() ? { note: optionalText(body.notes)!.trim().slice(0, 300) } : {}),
        assignedByUserId: user._id,
        assignedAt: now,
      });
      await bumpSeatsUsed(ctx, license._id, 1);
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "license.seat_assigned",
        entityTable: "softwareLicenses",
        entityId: license._id,
        afterJson: JSON.stringify({ license: license.name, seatId, assetId, userId: target.userId, personId: target.personId }),
        metadataJson: viaMeta,
      });
      return { status: 201, body: { id: seatId, licenseId: license._id } };
    }

    /* ------------------------------ purchase orders ------------------------------ */
    if (resource === "purchase-orders") {
      if (args.method !== "POST" || args.id || args.subresource) {
        return { status: 405, body: { error: "POST /api/v1/purchase-orders." } };
      }
      const denied = requireWriteAccess("purchase_orders.write", "assets.write", "purchase orders");
      if (denied) return denied;
      if (!hasFeature(modules, "invoices")) return { status: 404, body: { error: "Purchase orders are turned off for this company." } };
      const number = optionalText(body.number)?.trim().slice(0, 60) ?? "";
      const vendor = optionalText(body.vendor)?.trim().slice(0, 120) ?? "";
      const expectedDay = optionalText(body.expectedDay)?.trim() ?? "";
      const costCenter = optionalText(body.costCenter)?.trim().slice(0, 64) ?? "";
      const currency = optionalText(body.currency)?.trim().toUpperCase() ?? "";
      if (!number || !vendor || !/^\d{4}-\d{2}-\d{2}$/.test(expectedDay) || !costCenter || currency.length !== 3) {
        throw itamError("BAD_REQUEST", "number, vendor, expectedDay (YYYY-MM-DD), costCenter, and 3-letter currency are required.");
      }
      const dup = await ctx.db
        .query("purchaseOrders")
        .withIndex("by_company_number", (q) => q.eq("tenantId", tenantId).eq("number", number))
        .first();
      if (dup) throw itamError("BAD_REQUEST", `Purchase order ${number} already exists.`);
      if (!Array.isArray(body.lines) || body.lines.length === 0) {
        throw itamError("BAD_REQUEST", "lines must be a non-empty array.");
      }
      const lines = [];
      let totalMinor = 0;
      for (const raw of body.lines.slice(0, 100)) {
        if (!raw || typeof raw !== "object") continue;
        const rec = raw as Record<string, unknown>;
        const lineName = typeof rec.name === "string" ? rec.name.trim().slice(0, 140) : "";
        const quantity = Number(rec.quantity);
        const unitCostMinor = Number(rec.unitCostMinor);
        if (!lineName || !Number.isInteger(quantity) || quantity <= 0 || !Number.isInteger(unitCostMinor) || unitCostMinor < 0) {
          throw itamError("BAD_REQUEST", "Each PO line needs name, positive whole quantity, and non-negative unitCostMinor.");
        }
        totalMinor += quantity * unitCostMinor;
        lines.push({
          name: lineName,
          ...(typeof rec.sku === "string" && rec.sku.trim() ? { sku: rec.sku.trim().slice(0, 60) } : {}),
          quantity,
          unitCostMinor,
          received: 0,
          assetIds: [],
        });
      }
      const status = needsPoApproval(totalMinor, company.poApprovalThresholdMinor) ? ("pending_approval" as const) : ("ordered" as const);
      const poId = await ctx.db.insert("purchaseOrders", {
        tenantId,
        number,
        vendor,
        expectedDay,
        costCenter,
        currency,
        totalMinor,
        lines,
        status,
        revision: 1,
        createdByUserId: user._id,
        createdAt: now,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "purchase_order.created",
        entityTable: "purchaseOrders",
        entityId: poId,
        afterJson: JSON.stringify({ number, vendor, totalMinor, currency, status }),
        metadataJson: viaMeta,
      });
      return { status: 201, body: { id: poId, number, status, totalMinor, currency } };
    }

    return { status: 405, body: { error: `Writes are not supported on /api/v1/${resource}.` } };
  },
});
