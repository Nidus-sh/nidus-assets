/**
 * Automatic manufacturer warranty lookup (#143) for Dell, Lenovo and HP.
 *
 * - Per-company API credentials live in `integrationConfigs` under
 *   `warranty_dell`, `warranty_lenovo`, and `warranty_hp`.
 * - Discovery schedules `checkAssetsForCompany` when devices are created,
 *   linked, or updated.
 * - A daily cron (`refreshAll`) re-checks stale active assets so warranty
 *   alerts (`warranty_expiring`) stay current.
 * - Staff with `assets.write` can trigger `checkAsset` on demand from an
 *   asset's detail page.
 */
import {
  WARRANTY_PROVIDERS,
  WARRANTY_PROVIDER_LABELS,
  WARRANTY_RECHECK_MS,
  matchWarrantyProvider,
  warrantyIntegrationProvider,
  warrantyLookupLink,
  type WarrantyProvider,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { assertSecretOmitted, auditSecret } from "./lib/discoverySettings";
import { itamError } from "./lib/errors";
import { localDevBypassEnabled } from "./lib/localDevBypass";
import { assertInScope, assetOutOfScope, denialFor, requireScoped } from "./lib/locationScope";
import { sealSecret } from "./lib/secretBox";
import {
  fetchWarranties,
  sampleWarrantyResults,
  type WarrantyLookupResult,
  type WarrantyRuntime,
} from "./lib/warrantyFetch";
import {
  cleanWarrantyFields,
  cleanWarrantySecret,
  describeWarrantyRow,
  enabledWarrantyProviders,
  warrantyRow,
  warrantyRuntimeFromRow,
} from "./lib/warrantySettings";
import { warrantyProvider } from "./validators";

type Reader = QueryCtx | MutationCtx;

const CRON_BATCH = 50;
const ASSET_SCAN_CAP = 300;
const LOOKUP_BATCH_CAP = 50;
const ERROR_MAX = 160;
const COVERAGE_MAX = 160;

function warrantyDryRunMode(): "fixtures" | "fail" | null {
  const mode = process.env.ITAM_WARRANTY_DRY_RUN?.trim();
  if (mode === "fixtures" || mode === "fail") return mode;
  return null;
}

function fixturesEnabled(): boolean {
  return warrantyDryRunMode() === "fixtures" || localDevBypassEnabled();
}

async function primarySerial(ctx: Reader, tenantId: Id<"tenants">, assetId: Id<"assets">): Promise<string | null> {
  const rows = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .take(10);
  const mine = rows.filter((row) => row.tenantId === tenantId);
  const chosen = mine.find((row) => row.isPrimary) ?? mine[0];
  const raw = chosen?.serialRaw.trim() ?? "";
  return raw || null;
}

/**
 * Schedules background warranty checks for assets touched by discovery.
 * Skips scheduling when the company has no enabled warranty provider (unless
 * fixture dry-run mode is explicitly forced via `ITAM_WARRANTY_DRY_RUN`).
 */
export async function scheduleWarrantyLookupForAssets(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  assetIds: Iterable<Id<"assets">>,
) {
  const unique = [...new Set(assetIds)].slice(0, LOOKUP_BATCH_CAP);
  if (unique.length === 0) return false;
  const enabled = await enabledWarrantyProviders(ctx, tenantId);
  if (enabled.length === 0 && warrantyDryRunMode() !== "fixtures") {
    return false;
  }
  await ctx.scheduler.runAfter(0, internal.warranty.checkAssetsForCompany, {
    tenantId,
    assetIds: unique,
  });
  return true;
}

/* ---------------------------------- Settings ---------------------------------- */

export const getSettings = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const providers = [];
    for (const provider of WARRANTY_PROVIDERS) {
      providers.push(describeWarrantyRow(provider, await warrantyRow(ctx, access.company._id, provider)));
    }
    return {
      providers,
      sampleAllowed: fixturesEnabled(),
    };
  },
});

export const saveSettings = mutation({
  args: {
    provider: warrantyProvider,
    enabled: v.boolean(),
    fields: v.record(v.string(), v.string()),
    /** Blank keeps the saved secret. */
    secret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const current = await warrantyRow(ctx, tenantId, args.provider);
    const fields = cleanWarrantyFields(args.provider, args.fields, args.enabled);
    const typed = args.secret?.trim() ? cleanWarrantySecret(args.provider, args.secret) : null;
    const secretValue = typed ? sealSecret(typed, "integration", tenantId) : current?.secretValue;
    if (args.enabled && !secretValue) {
      const secretName =
        args.provider === "dell"
          ? "client secret"
          : args.provider === "lenovo"
            ? "ClientId"
            : "API secret";
      throw itamError("BAD_REQUEST", `Enter the ${WARRANTY_PROVIDER_LABELS[args.provider]} ${secretName} once.`);
    }
    const now = Date.now();
    const providerKey = warrantyIntegrationProvider(args.provider);
    const document = {
      tenantId,
      provider: providerKey,
      enabled: args.enabled,
      settingsJson: JSON.stringify(fields),
      secretEnvName: `${providerKey.toUpperCase()}_SECRET`,
      ...(secretValue ? { secretValue } : {}),
      updatedByUserId: access.user._id,
      updatedAt: now,
    };
    const configId = current ? current._id : await ctx.db.insert("integrationConfigs", document);
    if (current) {
      await ctx.db.patch(current._id, document);
    }
    const after = {
      provider: args.provider,
      enabled: args.enabled,
      ...fields,
      secret: auditSecret(typed ?? (secretValue ? "configured-secret" : null)),
    };
    assertSecretOmitted(after, [args.secret, typed]);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "admin.warranty_settings_updated",
      entityTable: "integrationConfigs",
      entityId: configId,
      afterJson: JSON.stringify(after),
    });
    return {
      ok: true as const,
      updatedAt: now,
    };
  },
});

/* ------------------------------ Asset capability ------------------------------ */

export const assetCapability = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "assets.read");
    if (await assetOutOfScope(ctx, access, args.assetId)) {
      return { state: "hidden" as const, provider: null, providerLabel: null, reason: null, lookupUrl: null, lookupLabel: null };
    }
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), access.company._id, "Asset was not found.");
    if (asset.isArchived) {
      return { state: "hidden" as const, provider: null, providerLabel: null, reason: null, lookupUrl: null, lookupLabel: null };
    }
    const serial = await primarySerial(ctx, access.company._id, asset._id);
    const lookup = warrantyLookupLink(asset.make, serial);
    const lookupUrl = lookup?.url ?? null;
    const lookupLabel = lookup?.label ?? null;
    const provider = matchWarrantyProvider(asset.make);
    if (!provider) {
      return { state: "hidden" as const, provider: null, providerLabel: null, reason: null, lookupUrl, lookupLabel };
    }
    const providerLabel = WARRANTY_PROVIDER_LABELS[provider];
    if (!serial) {
      return {
        state: "unavailable" as const,
        provider,
        providerLabel,
        reason: "Add a serial number before checking warranty.",
        lookupUrl,
        lookupLabel,
      };
    }
    if (fixturesEnabled()) {
      return { state: "ready" as const, provider, providerLabel, reason: null, lookupUrl, lookupLabel };
    }
    const row = await warrantyRow(ctx, access.company._id, provider);
    if (!row?.enabled || !warrantyRuntimeFromRow(provider, row)) {
      return {
        state: "unavailable" as const,
        provider,
        providerLabel,
        reason: `Turn on ${providerLabel} warranty lookup in Administration → Integrations.`,
        lookupUrl,
        lookupLabel,
      };
    }
    return { state: "ready" as const, provider, providerLabel, reason: null, lookupUrl, lookupLabel };
  },
});

/* ---------------------------- Manual single check ----------------------------- */

export const prepareAssetCheck = internalQuery({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), access.company._id, "Asset was not found.");
    assertInScope(access.scope, asset.locationId, denialFor(access, "catalog.warranty_checked"));
    if (asset.isArchived) {
      throw itamError("BAD_REQUEST", "Restore the asset before checking its warranty.");
    }
    const provider = matchWarrantyProvider(asset.make);
    if (!provider) {
      throw itamError("BAD_REQUEST", "Automatic warranty lookup supports Dell, Lenovo and HP assets.");
    }
    const serial = await primarySerial(ctx, access.company._id, asset._id);
    if (!serial) {
      throw itamError("BAD_REQUEST", "Add a serial number to this asset before checking warranty.");
    }
    const row = await warrantyRow(ctx, access.company._id, provider);
    const runtime = row?.enabled ? warrantyRuntimeFromRow(provider, row) : null;
    if (!runtime && !fixturesEnabled() && warrantyDryRunMode() !== "fail") {
      throw itamError(
        "BAD_REQUEST",
        `${WARRANTY_PROVIDER_LABELS[provider]} warranty lookup is not configured. An admin can set it up in Administration → Integrations.`,
      );
    }
    return {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      assetId: asset._id,
      provider,
      serial,
      runtime,
    };
  },
});

export const applyAssetResult = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    assetId: v.id("assets"),
    actorUserId: v.optional(v.id("users")),
    provider: warrantyProvider,
    found: v.boolean(),
    expiresAt: v.optional(v.number()),
    coverage: v.optional(v.string()),
    error: v.optional(v.string()),
    checkedAt: v.number(),
  },
  handler: async (ctx, args) => {
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.tenantId !== args.tenantId || asset.isArchived) {
      return { updated: false as const };
    }
    const before = {
      warrantyExpiresAt: asset.warrantyExpiresAt ?? null,
      warrantyCoverage: asset.warrantyCoverage ?? null,
      warrantySource: asset.warrantySource ?? null,
    };
    const coverage = args.coverage?.trim().slice(0, COVERAGE_MAX) || undefined;
    const error = args.error?.trim().slice(0, ERROR_MAX) || undefined;
    if (error) {
      await ctx.db.patch(asset._id, {
        warrantyCheckedAt: args.checkedAt,
        warrantyCheckError: error,
        updatedAt: args.checkedAt,
      });
      return { updated: true as const };
    }
    if (!args.found || args.expiresAt === undefined) {
      await ctx.db.patch(asset._id, {
        warrantyCheckedAt: args.checkedAt,
        warrantyCheckError: `No warranty record found at ${WARRANTY_PROVIDER_LABELS[args.provider]}.`,
        updatedAt: args.checkedAt,
      });
      return { updated: true as const };
    }
    await ctx.db.patch(asset._id, {
      warrantyExpiresAt: args.expiresAt,
      warrantyCoverage: coverage,
      warrantySource: args.provider,
      warrantyCheckedAt: args.checkedAt,
      warrantyCheckError: undefined,
      updatedAt: args.checkedAt,
    });
    await writeAudit(ctx, {
      tenantId: args.tenantId,
      ...(args.actorUserId ? { actorUserId: args.actorUserId } : {}),
      action: "catalog.warranty_checked",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify(before),
      afterJson: JSON.stringify({
        warrantyExpiresAt: args.expiresAt,
        warrantyCoverage: coverage ?? null,
        warrantySource: args.provider,
      }),
    });
    return { updated: true as const };
  },
});

async function runVendorLookup(
  provider: WarrantyProvider,
  runtime: WarrantyRuntime | null,
  serials: string[],
  now: number,
): Promise<WarrantyLookupResult[]> {
  const mode = warrantyDryRunMode();
  if (mode === "fail") {
    throw new Error(`${WARRANTY_PROVIDER_LABELS[provider]} warranty API request failed (503).`);
  }
  if (mode === "fixtures" || (!runtime && localDevBypassEnabled())) {
    return sampleWarrantyResults(provider, serials, now);
  }
  if (!runtime) {
    throw new Error(`${WARRANTY_PROVIDER_LABELS[provider]} warranty credentials are not configured.`);
  }
  return await fetchWarranties(runtime, serials);
}

export const checkAsset = action({
  args: { assetId: v.id("assets") },
  handler: async (
    ctx,
    args,
  ): Promise<{
    ok: boolean;
    found: boolean;
    provider: WarrantyProvider;
    expiresAt: number | null;
    coverage: string | null;
    checkedAt: number;
    message: string;
  }> => {
    const prepared = await ctx.runQuery(internal.warranty.prepareAssetCheck, { assetId: args.assetId });
    const now = Date.now();
    try {
      const results = await runVendorLookup(prepared.provider, prepared.runtime, [prepared.serial], now);
      const result = results[0] ?? { serial: prepared.serial, found: false, expiresAt: null, coverage: null };
      await ctx.runMutation(internal.warranty.applyAssetResult, {
        tenantId: prepared.tenantId,
        assetId: prepared.assetId,
        actorUserId: prepared.actorUserId,
        provider: prepared.provider,
        found: result.found,
        ...(result.expiresAt !== null ? { expiresAt: result.expiresAt } : {}),
        ...(result.coverage ? { coverage: result.coverage } : {}),
        checkedAt: now,
      });
      const label = WARRANTY_PROVIDER_LABELS[prepared.provider];
      return {
        ok: true,
        found: result.found,
        provider: prepared.provider,
        expiresAt: result.expiresAt,
        coverage: result.coverage,
        checkedAt: now,
        message: result.found
          ? `Warranty updated from ${label}.`
          : `No warranty record was found at ${label} for serial ${prepared.serial}.`,
      };
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Warranty check failed.";
      await ctx.runMutation(internal.warranty.applyAssetResult, {
        tenantId: prepared.tenantId,
        assetId: prepared.assetId,
        actorUserId: prepared.actorUserId,
        provider: prepared.provider,
        found: false,
        error: message,
        checkedAt: now,
      });
      return {
        ok: false,
        found: false,
        provider: prepared.provider,
        expiresAt: null,
        coverage: null,
        checkedAt: now,
        message,
      };
    }
  },
});

/* ----------------------- Batch discovery & scheduled cron --------------------- */

type BatchGroup = {
  provider: WarrantyProvider;
  runtime: WarrantyRuntime | null;
  items: Array<{ assetId: Id<"assets">; serial: string }>;
};

export const loadBatchTargets = internalQuery({
  args: {
    tenantId: v.id("tenants"),
    assetIds: v.optional(v.array(v.id("assets"))),
    now: v.number(),
  },
  handler: async (ctx, args): Promise<BatchGroup[]> => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active") {
      return [];
    }
    const fixtureOnly = warrantyDryRunMode() === "fixtures";
    const runtimes = new Map<WarrantyProvider, WarrantyRuntime | null>();
    for (const provider of WARRANTY_PROVIDERS) {
      const row = await warrantyRow(ctx, args.tenantId, provider);
      const runtime = row?.enabled ? warrantyRuntimeFromRow(provider, row) : null;
      if (runtime) {
        runtimes.set(provider, runtime);
      } else if (fixtureOnly) {
        runtimes.set(provider, null);
      }
    }
    if (runtimes.size === 0) {
      return [];
    }

    const candidates: Doc<"assets">[] = [];
    if (args.assetIds && args.assetIds.length > 0) {
      for (const assetId of args.assetIds.slice(0, LOOKUP_BATCH_CAP)) {
        const asset = await ctx.db.get(assetId);
        if (asset && asset.tenantId === args.tenantId && !asset.isArchived) {
          candidates.push(asset);
        }
      }
    } else {
      const active = await ctx.db
        .query("assets")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", args.tenantId).eq("isArchived", false))
        .take(ASSET_SCAN_CAP);
      candidates.push(...active);
    }

    const grouped = new Map<WarrantyProvider, Array<{ assetId: Id<"assets">; serial: string }>>();
    let total = 0;
    for (const asset of candidates) {
      if (total >= LOOKUP_BATCH_CAP) break;
      const provider = matchWarrantyProvider(asset.make);
      if (!provider || !runtimes.has(provider)) continue;
      // Never silently overwrite a date a person manually entered.
      if (asset.warrantyExpiresAt !== undefined && asset.warrantySource === "manual") continue;
      if (asset.warrantyCheckedAt !== undefined && args.now - asset.warrantyCheckedAt < WARRANTY_RECHECK_MS) {
        continue;
      }
      const serial = await primarySerial(ctx, args.tenantId, asset._id);
      if (!serial) continue;
      const list = grouped.get(provider) ?? [];
      list.push({ assetId: asset._id, serial });
      grouped.set(provider, list);
      total += 1;
    }

    const groups: BatchGroup[] = [];
    for (const [provider, items] of grouped) {
      groups.push({ provider, runtime: runtimes.get(provider) ?? null, items });
    }
    return groups;
  },
});

export const applyBatchResults = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    provider: warrantyProvider,
    checkedAt: v.number(),
    entries: v.array(
      v.object({
        assetId: v.id("assets"),
        found: v.boolean(),
        expiresAt: v.optional(v.number()),
        coverage: v.optional(v.string()),
        error: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    let updated = 0;
    for (const entry of args.entries) {
      const asset = await ctx.db.get(entry.assetId);
      if (!asset || asset.tenantId !== args.tenantId || asset.isArchived) continue;
      if (asset.warrantyExpiresAt !== undefined && asset.warrantySource === "manual") continue;
      const error = entry.error?.trim().slice(0, ERROR_MAX) || undefined;
      if (error) {
        await ctx.db.patch(asset._id, {
          warrantyCheckedAt: args.checkedAt,
          warrantyCheckError: error,
          updatedAt: args.checkedAt,
        });
        continue;
      }
      if (!entry.found || entry.expiresAt === undefined) {
        await ctx.db.patch(asset._id, {
          warrantyCheckedAt: args.checkedAt,
          warrantyCheckError: `No warranty record found at ${WARRANTY_PROVIDER_LABELS[args.provider]}.`,
          updatedAt: args.checkedAt,
        });
        continue;
      }
      const coverage = entry.coverage?.trim().slice(0, COVERAGE_MAX) || undefined;
      const changed =
        asset.warrantyExpiresAt !== entry.expiresAt ||
        asset.warrantyCoverage !== coverage ||
        asset.warrantySource !== args.provider;
      const before = {
        warrantyExpiresAt: asset.warrantyExpiresAt ?? null,
        warrantyCoverage: asset.warrantyCoverage ?? null,
        warrantySource: asset.warrantySource ?? null,
      };
      await ctx.db.patch(asset._id, {
        warrantyExpiresAt: entry.expiresAt,
        warrantyCoverage: coverage,
        warrantySource: args.provider,
        warrantyCheckedAt: args.checkedAt,
        warrantyCheckError: undefined,
        updatedAt: args.checkedAt,
      });
      if (changed) {
        await writeAudit(ctx, {
          tenantId: args.tenantId,
          action: "catalog.warranty_checked",
          entityTable: "assets",
          entityId: asset._id,
          beforeJson: JSON.stringify(before),
          afterJson: JSON.stringify({
            warrantyExpiresAt: entry.expiresAt,
            warrantyCoverage: coverage ?? null,
            warrantySource: args.provider,
          }),
        });
      }
      updated += 1;
    }
    return { updated };
  },
});

export const checkAssetsForCompany = internalAction({
  args: {
    tenantId: v.id("tenants"),
    assetIds: v.optional(v.array(v.id("assets"))),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ checked: number; updated: number; failed: number }> => {
    const now = args.now ?? Date.now();
    const groups = await ctx.runQuery(internal.warranty.loadBatchTargets, {
      tenantId: args.tenantId,
      assetIds: args.assetIds,
      now,
    });
    let checked = 0;
    let updated = 0;
    let failed = 0;
    for (const group of groups) {
      const serials = group.items.map((item) => item.serial);
      checked += group.items.length;
      try {
        const results = await runVendorLookup(group.provider, group.runtime, serials, now);
        const entries = group.items.map((item, idx) => {
          const hit = results[idx] ?? { serial: item.serial, found: false, expiresAt: null, coverage: null };
          return {
            assetId: item.assetId,
            found: hit.found,
            ...(hit.expiresAt !== null ? { expiresAt: hit.expiresAt } : {}),
            ...(hit.coverage ? { coverage: hit.coverage } : {}),
          };
        });
        const applied = await ctx.runMutation(internal.warranty.applyBatchResults, {
          tenantId: args.tenantId,
          provider: group.provider,
          checkedAt: now,
          entries,
        });
        updated += applied.updated;
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : "Warranty check failed.";
        failed += group.items.length;
        await ctx.runMutation(internal.warranty.applyBatchResults, {
          tenantId: args.tenantId,
          provider: group.provider,
          checkedAt: now,
          entries: group.items.map((item) => ({
            assetId: item.assetId,
            found: false,
            error: message,
          })),
        });
      }
    }
    return { checked, updated, failed };
  },
});

/** Daily cron: schedules warranty refresh for every active company with an enabled warranty API. */
export const refreshAll = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const page = await ctx.db.query("tenants").paginate({ numItems: CRON_BATCH, cursor: args.cursor ?? null });
    let scheduled = 0;
    const forceFixtures = warrantyDryRunMode() === "fixtures";
    for (const company of page.page) {
      if (company.status !== "active") continue;
      const enabled = await enabledWarrantyProviders(ctx, company._id);
      if (enabled.length === 0 && !forceFixtures) continue;
      await ctx.scheduler.runAfter(0, internal.warranty.checkAssetsForCompany, {
        tenantId: company._id,
        now,
      });
      scheduled += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.warranty.refreshAll, { cursor: page.continueCursor, now });
    }
    return { scheduled };
  },
});
