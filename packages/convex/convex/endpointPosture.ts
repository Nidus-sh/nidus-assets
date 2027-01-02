/**
 * Endpoint Security Posture, Installed Software SAM & OS End-of-Life (Wave 3A).
 */
import {
  INSTALLED_SOFTWARE_MAX_PER_ASSET,
  matchOsLifecycle,
  matchSoftwareLicense,
  normalizeSoftwareName,
  summarizeEndpointPosture,
  utcDateKey,
  type ComplianceState,
  type EncryptionState,
  type OsLifecycleRule,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { inScope, requireScoped } from "./lib/locationScope";
import { outboundFetchWithin } from "./lib/outbound";
import { complianceState, encryptionState, externalSource } from "./validators";

type Reader = QueryCtx | MutationCtx;

const TELEMETRY_SOURCE = v.union(externalSource, v.literal("manual"), v.literal("api"));
const ASSET_SCAN_CAP = 1500;
const FALLBACK_SOURCE_LOOKUP_CAP = 300;
const ENDOFLIFE_PRODUCTS = ["windows", "windows-server", "macos", "ios", "ubuntu", "rhel", "debian"] as const;

function cleanText(raw: string | undefined, max: number) {
  const s = raw?.trim();
  return s ? s.slice(0, max) : undefined;
}

function finiteNonNeg(value: number | undefined, field: string, max: number) {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value < 0 || value > max) {
    throw itamError("BAD_REQUEST", `${field} must be between 0 and ${max}.`);
  }
  return Math.round(value * 100) / 100;
}

export async function loadOsRules(ctx: Reader): Promise<OsLifecycleRule[]> {
  const rows = await ctx.db.query("osLifecycleCache").take(400);
  return rows.map((row) => ({
    product: row.product,
    cycle: row.cycle,
    eolDay: row.eolDay ?? null,
    latest: row.latest,
    lts: row.lts,
  }));
}

async function fallbackSourceOs(
  ctx: Reader,
  tenantId: Id<"tenants">,
  assetId: Id<"assets">,
): Promise<{ osDisplay: string | null; lastCheckInAt: number | null; source: Doc<"assetTelemetry">["source"] | null; ipAddress: string | null }> {
  const records = await ctx.db
    .query("assetSourceRecords")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .take(5);
  let bestOs: string | null = null;
  let bestSeen: number | null = null;
  let bestSource: Doc<"assetTelemetry">["source"] | null = null;
  let bestIp: string | null = null;
  for (const rec of records) {
    if (rec.tenantId !== tenantId) continue;
    try {
      const parsed = JSON.parse(rec.payloadJson) as Record<string, unknown>;
      const os = typeof parsed.operatingSystem === "string" ? parsed.operatingSystem.trim() : "";
      const ip = typeof parsed.ipAddress === "string" ? parsed.ipAddress.trim() : "";
      if (os && (!bestOs || rec.lastSeenAt > (bestSeen ?? 0))) {
        bestOs = os;
        bestSource = rec.source;
      }
      if (ip && !bestIp) bestIp = ip;
      if (bestSeen === null || rec.lastSeenAt > bestSeen) {
        bestSeen = rec.lastSeenAt;
        if (!bestSource) bestSource = rec.source;
      }
    } catch {
      // Ignore malformed legacy payload JSON
    }
  }
  return { osDisplay: bestOs, lastCheckInAt: bestSeen, source: bestSource, ipAddress: bestIp };
}

export function combineOsDisplay(osName?: string | null, osVersion?: string | null): string | null {
  const parts = [osName?.trim(), osVersion?.trim()].filter(Boolean) as string[];
  if (parts.length === 0) return null;
  if (parts.length === 2 && parts[0]!.toLowerCase().includes(parts[1]!.toLowerCase())) {
    return parts[0]!;
  }
  return parts.join(" ");
}

export type TelemetryUpsertInput = {
  assetId: Id<"assets">;
  source: Doc<"assetTelemetry">["source"];
  encryptionState?: EncryptionState;
  complianceState?: ComplianceState;
  lastCheckInAt?: number;
  osName?: string;
  osVersion?: string;
  cpuModel?: string;
  ramGb?: number;
  storageTotalGb?: number;
  storageFreeGb?: number;
  batteryHealthPct?: number;
  ipAddress?: string;
};

/**
 * Upserts security posture & hardware telemetry for one asset. Shared by the
 * authenticated UI mutation, MDM discovery ingest, and `/api/v1/assets/{tag}/telemetry`.
 */
export async function upsertTelemetryAs(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  actorUserId: Id<"users"> | undefined,
  input: TelemetryUpsertInput,
  options?: { via?: "api" | "discovery" },
) {
  const asset = await requireCompanyDoc(await ctx.db.get(input.assetId), tenantId, "Asset was not found.");
  const ramGb = finiteNonNeg(input.ramGb, "RAM (GB)", 16_384);
  const storageTotalGb = finiteNonNeg(input.storageTotalGb, "Storage total (GB)", 1_000_000);
  const storageFreeGb = finiteNonNeg(input.storageFreeGb, "Storage free (GB)", 1_000_000);
  const batteryHealthPct = finiteNonNeg(input.batteryHealthPct, "Battery health (%)", 100);
  const now = Date.now();

  const existing = (
    await ctx.db
      .query("assetTelemetry")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(5)
  ).find((row) => row.tenantId === tenantId);

  const nextPatch = {
    source: input.source,
    encryptionState: input.encryptionState ?? existing?.encryptionState ?? "unknown",
    complianceState: input.complianceState ?? existing?.complianceState ?? "unknown",
    lastCheckInAt: input.lastCheckInAt ?? existing?.lastCheckInAt ?? now,
    osName: input.osName !== undefined ? cleanText(input.osName, 120) : existing?.osName,
    osVersion: input.osVersion !== undefined ? cleanText(input.osVersion, 80) : existing?.osVersion,
    cpuModel: input.cpuModel !== undefined ? cleanText(input.cpuModel, 120) : existing?.cpuModel,
    ramGb: ramGb !== undefined ? ramGb : existing?.ramGb,
    storageTotalGb: storageTotalGb !== undefined ? storageTotalGb : existing?.storageTotalGb,
    storageFreeGb: storageFreeGb !== undefined ? storageFreeGb : existing?.storageFreeGb,
    batteryHealthPct: batteryHealthPct !== undefined ? batteryHealthPct : existing?.batteryHealthPct,
    ipAddress: input.ipAddress !== undefined ? cleanText(input.ipAddress, 64) : existing?.ipAddress,
    updatedAt: now,
  };

  let telemetryId: Id<"assetTelemetry">;
  if (existing) {
    await ctx.db.patch(existing._id, nextPatch);
    telemetryId = existing._id;
  } else {
    telemetryId = await ctx.db.insert("assetTelemetry", {
      tenantId,
      assetId: asset._id,
      ...nextPatch,
    });
  }

  if (options?.via !== "discovery") {
    await writeAudit(ctx, {
      tenantId,
      actorUserId,
      action: "posture.telemetry_updated",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({
        assetTag: asset.assetTag,
        source: nextPatch.source,
        encryptionState: nextPatch.encryptionState,
        complianceState: nextPatch.complianceState,
        os: combineOsDisplay(nextPatch.osName, nextPatch.osVersion),
      }),
      metadataJson: options?.via ? JSON.stringify({ via: options.via }) : undefined,
    });
  }

  return telemetryId;
}

/**
 * Replaces installed software entries for an asset from a given source and
 * matches titles against active `softwareLicenses`.
 */
export async function replaceInstalledSoftwareAs(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  assetId: Id<"assets">,
  source: Doc<"assetInstalledSoftware">["source"],
  items: ReadonlyArray<{ name: string; version?: string; publisher?: string }>,
) {
  await requireCompanyDoc(await ctx.db.get(assetId), tenantId, "Asset was not found.");
  const licenses = (
    await ctx.db
      .query("softwareLicenses")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(500)
  ).map((lic) => ({ id: lic._id, name: lic.name }));

  const existing = await ctx.db
    .query("assetInstalledSoftware")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .take(INSTALLED_SOFTWARE_MAX_PER_ASSET + 50);
  for (const row of existing) {
    if (row.tenantId === tenantId && row.source === source) {
      await ctx.db.delete(row._id);
    }
  }

  const now = Date.now();
  const seenKeys = new Set<string>();
  let inserted = 0;
  for (const raw of items) {
    if (inserted >= INSTALLED_SOFTWARE_MAX_PER_ASSET) break;
    const name = cleanText(raw.name, 140);
    if (!name) continue;
    const nameKey = normalizeSoftwareName(name);
    if (!nameKey || seenKeys.has(nameKey)) continue;
    seenKeys.add(nameKey);
    const matched = matchSoftwareLicense(name, licenses);
    await ctx.db.insert("assetInstalledSoftware", {
      tenantId,
      assetId,
      name,
      nameKey,
      version: cleanText(raw.version, 60),
      publisher: cleanText(raw.publisher, 100),
      source,
      matchedLicenseId: matched?.id,
      updatedAt: now,
    });
    inserted += 1;
  }
  return inserted;
}

export const overview = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const now = Date.now();
    const today = utcDateKey(now);

    const [rawAssets, telemetryRows, softwareRows, rules, licenses, categories, locations] = await Promise.all([
      ctx.db
        .query("assets")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .take(ASSET_SCAN_CAP),
      ctx.db
        .query("assetTelemetry")
        .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
        .take(2000),
      ctx.db
        .query("assetInstalledSoftware")
        .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
        .take(5000),
      loadOsRules(ctx),
      ctx.db
        .query("softwareLicenses")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500),
      ctx.db
        .query("categories")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .take(300),
      ctx.db
        .query("locations")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500),
    ]);

    const scopedAssets = rawAssets.filter(
      (asset) => asset.tenantId === tenantId && asset.status !== "retired" && inScope(access.scope, asset.locationId),
    );
    const scopedIds = new Set(scopedAssets.map((a) => a._id));
    const telemetryByAsset = new Map<Id<"assets">, Doc<"assetTelemetry">>();
    for (const row of telemetryRows) {
      if (row.tenantId === tenantId) telemetryByAsset.set(row.assetId, row);
    }
    const categoryNameById = new Map(categories.map((c) => [c._id, c.name]));
    const locationNameById = new Map(locations.map((l) => [l._id, l.name]));
    const licenseById = new Map(licenses.map((l) => [l._id, l]));
    const licenseMatchList = licenses.map((l) => ({ id: l._id, name: l.name }));

    const swCountByAsset = new Map<Id<"assets">, number>();
    const samBuckets = new Map<
      string,
      {
        nameKey: string;
        name: string;
        publisher: string | null;
        assetIds: Set<Id<"assets">>;
        matchedLicenseId: Id<"softwareLicenses"> | null;
      }
    >();

    for (const sw of softwareRows) {
      if (sw.tenantId !== tenantId || !scopedIds.has(sw.assetId)) continue;
      swCountByAsset.set(sw.assetId, (swCountByAsset.get(sw.assetId) ?? 0) + 1);
      const matchedLicId =
        (sw.matchedLicenseId && licenseById.has(sw.matchedLicenseId) ? sw.matchedLicenseId : null) ??
        matchSoftwareLicense(sw.name, licenseMatchList)?.id ??
        null;
      const bucketKey = matchedLicId ? `lic:${matchedLicId}` : `app:${sw.nameKey}`;
      let bucket = samBuckets.get(bucketKey);
      if (!bucket) {
        const matchedLic = matchedLicId ? licenseById.get(matchedLicId) ?? null : null;
        bucket = {
          nameKey: bucketKey,
          name: matchedLic ? matchedLic.name : sw.name,
          publisher: sw.publisher ?? null,
          assetIds: new Set(),
          matchedLicenseId: matchedLicId,
        };
        samBuckets.set(bucketKey, bucket);
      }
      bucket.assetIds.add(sw.assetId);
      if (!bucket.publisher && sw.publisher) bucket.publisher = sw.publisher;
    }

    let fallbackLookups = 0;
    const endpoints = [];
    for (const asset of scopedAssets) {
      const tel = telemetryByAsset.get(asset._id);
      let osDisplay = combineOsDisplay(tel?.osName, tel?.osVersion);
      let lastCheckInAt = tel?.lastCheckInAt ?? null;
      let source: Doc<"assetTelemetry">["source"] | null = tel?.source ?? null;
      let ipAddress = tel?.ipAddress ?? null;

      if (!tel && fallbackLookups < FALLBACK_SOURCE_LOOKUP_CAP) {
        fallbackLookups += 1;
        const fb = await fallbackSourceOs(ctx, tenantId, asset._id);
        osDisplay = fb.osDisplay;
        lastCheckInAt = fb.lastCheckInAt;
        source = fb.source;
        ipAddress = fb.ipAddress;
      }

      const lifecycle = matchOsLifecycle(osDisplay, rules, today);
      const enc: EncryptionState = tel?.encryptionState ?? "unknown";
      const comp: ComplianceState = tel?.complianceState ?? "unknown";

      let assigneeName: string | null = null;
      if (asset.assigneeId) {
        const u = await ctx.db.get(asset.assigneeId);
        if (u && u.tenantId === tenantId) assigneeName = u.displayName;
      } else if (asset.assigneePersonId) {
        const p = await ctx.db.get(asset.assigneePersonId);
        if (p && p.tenantId === tenantId) assigneeName = p.displayName;
      }

      const riskScore =
        (lifecycle.status === "eol" ? 50 : lifecycle.status === "approaching_eol" ? 20 : 0) +
        (comp === "noncompliant" ? 40 : comp === "in_grace_period" ? 15 : 0) +
        (enc === "not_encrypted" ? 35 : 0);

      endpoints.push({
        assetId: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        categoryName: categoryNameById.get(asset.categoryId) ?? null,
        locationName: asset.locationId ? locationNameById.get(asset.locationId) ?? null : null,
        assigneeName,
        hasTelemetry: Boolean(tel),
        source,
        encryptionState: enc,
        complianceState: comp,
        osDisplay,
        osName: tel?.osName ?? null,
        osVersion: tel?.osVersion ?? null,
        eolStatus: lifecycle.status,
        eolDay: lifecycle.eolDay,
        daysRemaining: lifecycle.daysRemaining,
        lastCheckInAt,
        cpuModel: tel?.cpuModel ?? null,
        ramGb: tel?.ramGb ?? null,
        storageTotalGb: tel?.storageTotalGb ?? null,
        storageFreeGb: tel?.storageFreeGb ?? null,
        batteryHealthPct: tel?.batteryHealthPct ?? null,
        ipAddress,
        softwareCount: swCountByAsset.get(asset._id) ?? 0,
        riskScore,
        updatedAt: tel?.updatedAt ?? null,
      });
    }

    endpoints.sort((a, b) => b.riskScore - a.riskScore || a.assetTag.localeCompare(b.assetTag));

    const summary = summarizeEndpointPosture(
      endpoints.map((ep) => ({
        encryptionState: ep.encryptionState,
        complianceState: ep.complianceState,
        eolStatus: ep.eolStatus,
        lastCheckInAt: ep.lastCheckInAt,
      })),
      now,
    );

    const softwareSam = [...samBuckets.values()]
      .map((bucket) => {
        const lic = bucket.matchedLicenseId ? licenseById.get(bucket.matchedLicenseId) ?? null : null;
        const installCount = bucket.assetIds.size;
        const licenseSeats = lic?.seats ?? null;
        const overSubscribed = Boolean(lic && licenseSeats !== null && installCount > licenseSeats);
        return {
          nameKey: bucket.nameKey,
          name: bucket.name,
          publisher: bucket.publisher,
          installCount,
          matchedLicenseId: lic?._id ?? null,
          matchedLicenseName: lic?.name ?? null,
          licenseSeats,
          seatsUsed: lic?.seatsUsed ?? null,
          unlicensed: !lic,
          overSubscribed,
        };
      })
      .sort(
        (a, b) =>
          Number(b.overSubscribed) - Number(a.overSubscribed) ||
          Number(b.unlicensed) - Number(a.unlicensed) ||
          b.installCount - a.installCount ||
          a.name.localeCompare(b.name),
      );

    return {
      summary,
      endpoints,
      softwareSam,
      cachedOsRulesCount: rules.length,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

export const forAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) {
      return null;
    }
    const today = utcDateKey(Date.now());
    const [telRows, swRows, rules, licenses] = await Promise.all([
      ctx.db
        .query("assetTelemetry")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(5),
      ctx.db
        .query("assetInstalledSoftware")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(INSTALLED_SOFTWARE_MAX_PER_ASSET),
      loadOsRules(ctx),
      ctx.db
        .query("softwareLicenses")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500),
    ]);

    const telemetry = telRows.find((r) => r.tenantId === tenantId) ?? null;
    const fb = !telemetry ? await fallbackSourceOs(ctx, tenantId, asset._id) : null;
    const effectiveOs = combineOsDisplay(telemetry?.osName, telemetry?.osVersion) ?? fb?.osDisplay ?? null;
    const osLifecycle = matchOsLifecycle(effectiveOs, rules, today);
    const licenseById = new Map(licenses.map((l) => [l._id, l]));
    const licenseList = licenses.map((l) => ({ id: l._id, name: l.name }));

    const installedSoftware = swRows
      .filter((r) => r.tenantId === tenantId)
      .map((row) => {
        const licId =
          (row.matchedLicenseId && licenseById.has(row.matchedLicenseId) ? row.matchedLicenseId : null) ??
          matchSoftwareLicense(row.name, licenseList)?.id ??
          null;
        const lic = licId ? licenseById.get(licId) ?? null : null;
        return {
          _id: row._id,
          name: row.name,
          version: row.version ?? null,
          publisher: row.publisher ?? null,
          source: row.source,
          matchedLicenseId: lic?._id ?? null,
          matchedLicenseName: lic?.name ?? null,
          licenseSeats: lic?.seats ?? null,
          updatedAt: row.updatedAt,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      telemetry,
      fallback: fb,
      effectiveOs,
      osLifecycle,
      installedSoftware,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

export const recordTelemetry = mutation({
  args: {
    assetId: v.id("assets"),
    source: v.optional(TELEMETRY_SOURCE),
    encryptionState: v.optional(encryptionState),
    complianceState: v.optional(complianceState),
    lastCheckInAt: v.optional(v.number()),
    osName: v.optional(v.string()),
    osVersion: v.optional(v.string()),
    cpuModel: v.optional(v.string()),
    ramGb: v.optional(v.number()),
    storageTotalGb: v.optional(v.number()),
    storageFreeGb: v.optional(v.number()),
    batteryHealthPct: v.optional(v.number()),
    ipAddress: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), tenantId, "Asset was not found.");
    if (!inScope(access.scope, asset.locationId)) {
      throw itamError("FORBIDDEN", "You can only update assets in your assigned locations.");
    }
    const id = await upsertTelemetryAs(ctx, tenantId, access.user._id, {
      ...args,
      source: args.source ?? "manual",
    });
    return { id };
  },
});

export const addInstalledSoftware = mutation({
  args: {
    assetId: v.id("assets"),
    name: v.string(),
    version: v.optional(v.string()),
    publisher: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), tenantId, "Asset was not found.");
    if (!inScope(access.scope, asset.locationId)) {
      throw itamError("FORBIDDEN", "You can only update assets in your assigned locations.");
    }
    const name = cleanText(args.name, 140);
    if (!name) throw itamError("BAD_REQUEST", "Software name is required.");
    const nameKey = normalizeSoftwareName(name);
    if (!nameKey) throw itamError("BAD_REQUEST", "Software name must include letters or numbers.");

    const existingRows = (
      await ctx.db
        .query("assetInstalledSoftware")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(INSTALLED_SOFTWARE_MAX_PER_ASSET + 5)
    ).filter((r) => r.tenantId === tenantId);

    const existing = existingRows.find((r) => r.nameKey === nameKey);
    if (!existing && existingRows.length >= INSTALLED_SOFTWARE_MAX_PER_ASSET) {
      throw itamError("BAD_REQUEST", `An asset can store at most ${INSTALLED_SOFTWARE_MAX_PER_ASSET} installed software titles.`);
    }

    const licenses = (
      await ctx.db
        .query("softwareLicenses")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500)
    ).map((l) => ({ id: l._id, name: l.name }));
    const matched = matchSoftwareLicense(name, licenses);
    const now = Date.now();

    let id: Id<"assetInstalledSoftware">;
    if (existing) {
      await ctx.db.patch(existing._id, {
        name,
        version: cleanText(args.version, 60),
        publisher: cleanText(args.publisher, 100),
        matchedLicenseId: matched?.id,
        updatedAt: now,
      });
      id = existing._id;
    } else {
      id = await ctx.db.insert("assetInstalledSoftware", {
        tenantId,
        assetId: asset._id,
        name,
        nameKey,
        version: cleanText(args.version, 60),
        publisher: cleanText(args.publisher, 100),
        source: "manual",
        matchedLicenseId: matched?.id,
        updatedAt: now,
      });
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "posture.software_updated",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({ assetTag: asset.assetTag, name, version: args.version, matchedLicenseId: matched?.id }),
    });
    return { id, matchedLicenseId: matched?.id ?? null };
  },
});

export const removeInstalledSoftware = mutation({
  args: { id: v.id("assetInstalledSoftware") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.id), tenantId, "Installed software entry was not found.");
    const asset = await requireCompanyDoc(await ctx.db.get(row.assetId), tenantId, "Asset was not found.");
    if (!inScope(access.scope, asset.locationId)) {
      throw itamError("FORBIDDEN", "You can only update assets in your assigned locations.");
    }
    await ctx.db.delete(row._id);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "posture.software_removed",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ assetTag: asset.assetTag, name: row.name, version: row.version }),
    });
    return { removed: true };
  },
});

export const saveOsLifecycleBatch = internalMutation({
  args: {
    rows: v.array(
      v.object({
        product: v.string(),
        cycle: v.string(),
        eolDay: v.optional(v.string()),
        latest: v.optional(v.string()),
        lts: v.optional(v.boolean()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    let upserted = 0;
    for (const item of args.rows) {
      const product = item.product.trim().toLowerCase();
      const cycle = item.cycle.trim().toLowerCase();
      if (!product || !cycle) continue;
      const existing = await ctx.db
        .query("osLifecycleCache")
        .withIndex("by_product_cycle", (q) => q.eq("product", product).eq("cycle", cycle))
        .first();
      if (existing) {
        await ctx.db.patch(existing._id, {
          eolDay: item.eolDay,
          latest: item.latest,
          lts: item.lts,
          updatedAt: now,
        });
      } else {
        await ctx.db.insert("osLifecycleCache", {
          product,
          cycle,
          eolDay: item.eolDay,
          latest: item.latest,
          lts: item.lts,
          updatedAt: now,
        });
      }
      upserted += 1;
    }
    return { upserted };
  },
});

/** Daily sync of OS end-of-life schedules from https://endoflife.date/api/{product}.json */
export const syncOsLifecycle = internalAction({
  args: {},
  handler: async (ctx) => {
    const fetchFn = outboundFetchWithin(8_000);
    const batch: Array<{ product: string; cycle: string; eolDay?: string; latest?: string; lts?: boolean }> = [];
    let syncedProducts = 0;

    for (const product of ENDOFLIFE_PRODUCTS) {
      try {
        const res = await fetchFn(`https://endoflife.date/api/${product}.json`, {
          headers: { Accept: "application/json" },
        });
        if (!res.ok) continue;
        const json = (await res.json()) as unknown;
        if (!Array.isArray(json)) continue;
        syncedProducts += 1;
        for (const entry of json.slice(0, 40)) {
          if (!entry || typeof entry !== "object") continue;
          const rec = entry as Record<string, unknown>;
          const cycle = typeof rec.cycle === "string" ? rec.cycle.trim() : typeof rec.cycle === "number" ? String(rec.cycle) : "";
          if (!cycle) continue;
          const eolDay =
            typeof rec.eol === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rec.eol)
              ? rec.eol
              : undefined;
          const latest = typeof rec.latest === "string" ? rec.latest.trim().slice(0, 60) : undefined;
          const lts = typeof rec.lts === "boolean" ? rec.lts : Boolean(rec.lts);
          batch.push({ product, cycle, eolDay, latest, lts });
        }
      } catch {
        // Non-fatal: built-in OS_EOL_CATALOG still provides baseline coverage
      }
    }

    if (batch.length > 0) {
      await ctx.runMutation(internal.endpointPosture.saveOsLifecycleBatch, { rows: batch });
    }
    return { syncedProducts, syncedCycles: batch.length };
  },
});
