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
  ASSET_OWNERSHIP,
  WEBHOOKS_MAX,
  WEBHOOK_EVENTS,
  bytesToBase64Url,
  canonicalAssetTag,
  sha256Hex,
  webhookRetryDelay,
  type ApiScope,
  type AssetOwnership,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation } from "./lib/costMutations";
import { grantsForUser, requirePermission } from "./lib/access";
import { createAssetAs, updateAssetAs, type CreateAssetArgs, type UpdateAssetArgs } from "./assets";
import { findAssetByTag } from "./lib/assetTags";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { assertFeature, hasFeature, loadModules } from "./lib/features";
import { publicHttpsOrigin } from "./lib/mdmSources";
import { outboundFetchWithin } from "./lib/outbound";
import { queueDeliveries } from "./lib/webhooks";
import { seatsUsed } from "./lib/childCounts";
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
 * POST /api/v1/assets and PATCH /api/v1/assets/{tag}. Runs the same checks as
 * the app (tags, categories, serials, custom fields, status rules) as the
 * admin who issued the key, and writes the audit log with `via: api`.
 * Errors throw, so nothing is half-written; http.ts turns them into 400s.
 */
export const write = internalMutation({
  args: { keyId: v.id("apiKeys"), method: v.union(v.literal("POST"), v.literal("PATCH")), id: v.optional(v.string()), body: v.any() },
  handler: async (ctx, args): Promise<{ status: number; body: unknown }> => {
    const key = await ctx.db.get(args.keyId);
    if (!key || key.revokedAt) return { status: 401, body: { error: "Invalid API key." } };
    if (!key.scopes.includes("assets.write")) return { status: 403, body: { error: "This key cannot change assets." } };
    const company = await ctx.db.get(key.tenantId);
    if (!company || company.status !== "active") return { status: 403, body: { error: "This company is suspended." } };
    const user = await ctx.db.get(key.createdByUserId);
    if (!user || user.tenantId !== key.tenantId || user.isArchived || !user.accountEnabled) {
      return { status: 403, body: { error: "The admin who created this key no longer has access. Create a new key." } };
    }
    // The key writes as its creator, so it holds only what they hold now: an
    // admin who was demoted (or lost asset write) takes the key's writes with them.
    const { permissions } = await grantsForUser(ctx, user);
    if (!permissions.includes("admin.access") || !permissions.includes("assets.write")) {
      return { status: 403, body: { error: "The admin who created this key no longer has access. Create a new key." } };
    }
    const actor = { company, user, scope: { all: true as const }, via: "api" as const };
    const body = args.body && typeof args.body === "object" && !Array.isArray(args.body) ? (args.body as Record<string, unknown>) : {};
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
        categoryId: await resolveCategory(ctx, key.tenantId, body),
        name: optionalText(body.name) ?? "",
        make: optionalText(body.make),
        model: optionalText(body.model),
        condition: (optionalText(body.condition) ?? "good") as CreateAssetArgs["condition"],
        status: (optionalText(body.status) ?? "in_stock") as CreateAssetArgs["status"],
        locationId: await resolveLocation(ctx, key.tenantId, body),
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
    const found = await findAssetByTag(ctx, key.tenantId, canonical);
    const asset = found?.asset ?? null;
    if (!asset) return { status: 404, body: { error: "Asset was not found." } };
    const currentSerials = await ctx.db.query("assetSerials").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(20);
    const has = (field: string) => Object.prototype.hasOwnProperty.call(body, field);
    await updateAssetAs(ctx, actor, {
      assetId: asset._id,
      assetTag: optionalText(body.assetTag) ?? asset.assetTag,
      categoryId: has("category") || has("categoryId") ? await resolveCategory(ctx, key.tenantId, body) : asset.categoryId,
      name: optionalText(body.name) ?? asset.name,
      make: has("make") ? optionalText(body.make) : asset.make,
      model: has("model") ? optionalText(body.model) : asset.model,
      condition: (optionalText(body.condition) ?? asset.condition) as UpdateAssetArgs["condition"],
      status: (optionalText(body.status) ?? asset.status) as UpdateAssetArgs["status"],
      locationId: has("location") || has("locationId") ? await resolveLocation(ctx, key.tenantId, body) : asset.locationId,
      purchaseDate: has("purchaseDate") ? isoToMs(body.purchaseDate, "purchaseDate") : asset.purchaseDate,
      ...(has("purchaseCostMinor") ? money : { purchaseCostMinor: asset.purchaseCostMinor, purchaseCurrency: asset.purchaseCurrency }),
      vendor: has("vendor") ? optionalText(body.vendor) : asset.vendor,
      ...(has("costCenter") ? { costCenter: optionalText(body.costCenter) ?? null } : {}),
      warrantyExpiresAt: has("warrantyExpires") ? isoToMs(body.warrantyExpires, "warrantyExpires") : asset.warrantyExpiresAt,
      // Omitted keeps it; null goes back to owned.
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
  },
});
