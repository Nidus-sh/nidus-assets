/**
 * Network scanner registration and discovery ingestion (#157).
 *
 * Customers run `@itam/network-scanner` inside their LAN (SNMP, ARP, mDNS) to
 * find unmanaged devices (printers, switches, APs, cameras, UPS, IoT) and push
 * batches to `POST https://<site>/api/v1/discovery/network`.
 *
 * Authentication accepts either:
 * - A scanner token (`nscan_…`) created in Administration → Integrations
 *   (no `api` module required; only the Device management entitlement).
 * - A company API key (`nds_…`) with `discovery.write` scope.
 *
 * Discovered devices flow into the existing `discoveryCandidates` review queue
 * under source `"network"`. Nothing becomes an official asset until approved
 * (or auto-linked when a serial uniquely matches an existing asset).
 */
import {
  NETWORK_SCANNER_TOKEN_PREFIX,
  NETWORK_SCANNERS_MAX,
  NETWORK_SCAN_BATCH_MAX,
  NETWORK_SCAN_RATE_PER_MINUTE,
  NETWORK_SCAN_SUBNETS_MAX,
  bytesToBase64Url,
  classifyNetworkDevice,
  isNetworkDiscoveryMethod,
  lookupOuiVendor,
  networkExternalId,
  normalizeIpAddress,
  normalizeMacAddress,
  normalizeSerial,
  normalizeSubnetCidr,
  sha256Hex,
  type NetworkDiscoveryMethod,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { hasEntitlement, requireEntitlement } from "./lib/billing";
import { requireCompanyDoc } from "./lib/company";
import { ingestSourceDevices, type IngestStats } from "./lib/discoveryIngest";
import { cleanText, type SourceDevice } from "./lib/discoveryModel";
import { itamError } from "./lib/errors";
import { assertUnscoped, denialFor, loadLocationScope } from "./lib/locationScope";
import { autoApprovePending, autoLinkSerialMatches } from "./discovery";
import { scheduleWarrantyLookupForAssets } from "./warranty";

type Reader = QueryCtx | MutationCtx;

function randomToken(bytes: number) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return bytesToBase64Url(buffer);
}

async function networkConfigRow(ctx: Reader, tenantId: Id<"tenants">) {
  const rows = await ctx.db
    .query("integrationConfigs")
    .withIndex("by_company_and_provider", (q) => q.eq("tenantId", tenantId).eq("provider", "network"))
    .take(5);
  rows.sort((left, right) => right.updatedAt - left.updatedAt);
  return rows[0] ?? null;
}

function cleanSubnets(values: string[] | undefined): string[] {
  if (!values) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const normalized = normalizeSubnetCidr(trimmed);
    if (!normalized) {
      throw itamError("BAD_REQUEST", `Subnet "${trimmed}" must be IPv4 CIDR between /16 and /32 (for example 10.0.10.0/24).`);
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  if (out.length > NETWORK_SCAN_SUBNETS_MAX) {
    throw itamError("BAD_REQUEST", `List at most ${NETWORK_SCAN_SUBNETS_MAX} subnets per scanner.`);
  }
  return out;
}

async function resolveScannerLocation(ctx: Reader, tenantId: Id<"tenants">, locationId: Id<"locations"> | undefined) {
  if (!locationId) return undefined;
  const location = await requireCompanyDoc(await ctx.db.get(locationId), tenantId, "Location was not found.");
  if (location.isArchived) {
    throw itamError("BAD_REQUEST", "Choose an active location for the scanner.");
  }
  return location._id;
}

function parseStats(raw: string | undefined): {
  seen: number;
  upserted: number;
  flaggedAbsent: number;
  assetsLinked: number;
  assetsCreated: number;
} | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (!value || typeof value !== "object") return null;
    return {
      seen: typeof value.seen === "number" ? value.seen : 0,
      upserted: typeof value.upserted === "number" ? value.upserted : 0,
      flaggedAbsent: typeof value.flaggedAbsent === "number" ? value.flaggedAbsent : 0,
      assetsLinked: typeof value.assetsLinked === "number" ? value.assetsLinked : 0,
      assetsCreated: typeof value.assetsCreated === "number" ? value.assetsCreated : 0,
    };
  } catch {
    return null;
  }
}

export const getSettings = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const config = await networkConfigRow(ctx, tenantId);
    const entitled = await hasEntitlement(ctx, access.company, "datto");
    const rows = await ctx.db
      .query("networkScanners")
      .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
      .take(100);
    const active = rows
      .filter((row) => !row.revokedAt)
      .sort((left, right) => right.createdAt - left.createdAt);

    const locationNames = new Map<Id<"locations">, string>();
    for (const row of active) {
      if (row.locationId && !locationNames.has(row.locationId)) {
        const location = await ctx.db.get(row.locationId);
        if (location && location.tenantId === tenantId) {
          locationNames.set(row.locationId, location.path || location.name);
        }
      }
    }

    const runs = await ctx.db
      .query("integrationSyncRuns")
      .withIndex("by_company_provider_started", (q) => q.eq("tenantId", tenantId).eq("provider", "network"))
      .order("desc")
      .take(1);
    const lastRun = runs[0] ?? null;

    return {
      enabled: config?.enabled ?? false,
      entitled,
      updatedAt: config?.updatedAt ?? null,
      lastSync: lastRun
        ? {
            status: lastRun.status,
            startedAt: lastRun.startedAt,
            finishedAt: lastRun.finishedAt ?? null,
            error: lastRun.error ?? null,
            stats: parseStats(lastRun.statsJson),
          }
        : null,
      scanners: active.map((row) => ({
        id: row._id,
        name: row.name,
        locationId: row.locationId ?? null,
        locationName: row.locationId ? (locationNames.get(row.locationId) ?? null) : null,
        subnets: row.subnets ?? [],
        tokenPrefix: row.tokenPrefix,
        createdAt: row.createdAt,
        lastSeenAt: row.lastSeenAt ?? null,
        lastScannerVersion: row.lastScannerVersion ?? null,
        lastReportStats: parseStats(row.lastReportStatsJson),
        lastError: row.lastError ?? null,
      })),
    };
  },
});

export const setEnabled = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    if (args.enabled) {
      await requireEntitlement(ctx, access.company, "datto");
    }
    const current = await networkConfigRow(ctx, tenantId);
    const now = Date.now();
    const doc = {
      tenantId,
      provider: "network" as const,
      enabled: args.enabled,
      settingsJson: JSON.stringify({ mode: "push" }),
      updatedByUserId: access.user._id,
      updatedAt: now,
    };
    const configId = current ? current._id : await ctx.db.insert("integrationConfigs", doc);
    if (current) {
      await ctx.db.patch(current._id, doc);
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "network_scanner.settings_updated",
      entityTable: "integrationConfigs",
      entityId: configId,
      afterJson: JSON.stringify({ enabled: args.enabled }),
    });
    return { enabled: args.enabled, updatedAt: now };
  },
});

export const createScanner = mutation({
  args: {
    name: v.string(),
    locationId: v.optional(v.id("locations")),
    subnets: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    await requireEntitlement(ctx, access.company, "datto");
    const name = args.name.trim().replace(/\s+/g, " ").slice(0, 80);
    if (!name) {
      throw itamError("BAD_REQUEST", "Name the scanner after the office or network it scans.");
    }
    const locationId = await resolveScannerLocation(ctx, tenantId, args.locationId);
    const subnets = cleanSubnets(args.subnets);
    const existing = (
      await ctx.db
        .query("networkScanners")
        .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
        .take(100)
    ).filter((row) => !row.revokedAt);
    if (existing.length >= NETWORK_SCANNERS_MAX) {
      throw itamError("BAD_REQUEST", `A company can have at most ${NETWORK_SCANNERS_MAX} active scanners. Revoke one first.`);
    }

    const now = Date.now();
    const config = await networkConfigRow(ctx, tenantId);
    if (!config) {
      await ctx.db.insert("integrationConfigs", {
        tenantId,
        provider: "network",
        enabled: true,
        settingsJson: JSON.stringify({ mode: "push" }),
        updatedByUserId: access.user._id,
        updatedAt: now,
      });
    } else if (!config.enabled) {
      await ctx.db.patch(config._id, {
        enabled: true,
        updatedByUserId: access.user._id,
        updatedAt: now,
      });
    }

    const token = `${NETWORK_SCANNER_TOKEN_PREFIX}${randomToken(32)}`;
    const tokenPrefix = token.slice(0, NETWORK_SCANNER_TOKEN_PREFIX.length + 6);
    const scannerId = await ctx.db.insert("networkScanners", {
      tenantId,
      name,
      ...(locationId ? { locationId } : {}),
      ...(subnets.length > 0 ? { subnets } : {}),
      tokenPrefix,
      tokenHash: await sha256Hex(new TextEncoder().encode(token)),
      createdByUserId: access.user._id,
      createdAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "network_scanner.created",
      entityTable: "networkScanners",
      entityId: scannerId,
      afterJson: JSON.stringify({ name, locationId: locationId ?? null, subnets, tokenPrefix }),
    });
    // The full token is shown once; only its hash is kept.
    return { scannerId, token, tokenPrefix };
  },
});

export const updateScanner = mutation({
  args: {
    scannerId: v.id("networkScanners"),
    name: v.string(),
    locationId: v.optional(v.id("locations")),
    subnets: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.scannerId), tenantId, "Network scanner was not found.");
    if (row.revokedAt) {
      throw itamError("BAD_REQUEST", "Revoked scanners cannot be edited.");
    }
    const name = args.name.trim().replace(/\s+/g, " ").slice(0, 80);
    if (!name) {
      throw itamError("BAD_REQUEST", "Name the scanner after the office or network it scans.");
    }
    const locationId = await resolveScannerLocation(ctx, tenantId, args.locationId);
    const subnets = cleanSubnets(args.subnets);
    await ctx.db.patch(row._id, {
      name,
      locationId,
      subnets: subnets.length > 0 ? subnets : undefined,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "network_scanner.updated",
      entityTable: "networkScanners",
      entityId: row._id,
      afterJson: JSON.stringify({ name, locationId: locationId ?? null, subnets }),
    });
    return { ok: true };
  },
});

export const revokeScanner = mutation({
  args: { scannerId: v.id("networkScanners") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(await ctx.db.get(args.scannerId), tenantId, "Network scanner was not found.");
    if (!row.revokedAt) {
      await ctx.db.patch(row._id, { revokedAt: Date.now() });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "network_scanner.revoked",
        entityTable: "networkScanners",
        entityId: row._id,
        afterJson: JSON.stringify({ name: row.name, tokenPrefix: row.tokenPrefix }),
      });
    }
    return { ok: true };
  },
});

export const getManualScanAccess = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "discovery.approve");
    const tenantId = access.company._id;
    const scope = await loadLocationScope(ctx, access);
    const entitled = await hasEntitlement(ctx, access.company, "datto");
    const config = await networkConfigRow(ctx, tenantId);
    const explicitlyDisabled = Boolean(config && !config.enabled);
    return {
      allowed: entitled && !explicitlyDisabled && scope.all,
      entitled,
      enabled: config?.enabled ?? false,
      explicitlyDisabled,
      scoped: !scope.all,
    };
  },
});

const manualNetworkDeviceValidator = v.object({
  externalId: v.optional(v.string()),
  name: v.optional(v.string()),
  hostname: v.optional(v.string()),
  ipAddress: v.optional(v.string()),
  macAddress: v.optional(v.string()),
  serial: v.optional(v.string()),
  manufacturer: v.optional(v.string()),
  model: v.optional(v.string()),
  operatingSystem: v.optional(v.string()),
  deviceType: v.optional(v.string()),
  discoveryMethods: v.optional(v.array(v.string())),
  locationHint: v.optional(v.string()),
  mdnsServices: v.optional(v.array(v.string())),
});

/**
 * Ingests an on-demand manual LAN scan run directly from Nidus Desktop or
 * Nidus Mobile by a signed-in approver. Always uses `markMissing: false` so an
 * ad-hoc scan from a roaming laptop or phone never flags devices at other sites
 * or from dedicated scanners as absent.
 */
export const submitManualScan = mutation({
  args: {
    devices: v.array(manualNetworkDeviceValidator),
    locationId: v.optional(v.id("locations")),
    scannerLabel: v.optional(v.string()),
    scannerVersion: v.optional(v.string()),
    platform: v.optional(v.union(v.literal("desktop"), v.literal("ios"), v.literal("android"))),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "discovery.approve");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "network_scanner.manual_scan"), "Network scanning");
    const tenantId = access.company._id;
    await requireEntitlement(ctx, access.company, "datto");

    const config = await networkConfigRow(ctx, tenantId);
    if (config && !config.enabled) {
      throw itamError("BAD_REQUEST", "Network scanner discovery is turned off for this company.");
    }
    if (args.devices.length > NETWORK_SCAN_BATCH_MAX) {
      throw itamError("BAD_REQUEST", `Send at most ${NETWORK_SCAN_BATCH_MAX} devices per batch.`);
    }

    const locationId = await resolveScannerLocation(ctx, tenantId, args.locationId);
    let locationName: string | undefined;
    if (locationId) {
      const location = await ctx.db.get(locationId);
      if (location && location.tenantId === tenantId) {
        locationName = location.path || location.name;
      }
    }

    const now = Date.now();
    if (!config) {
      await ctx.db.insert("integrationConfigs", {
        tenantId,
        provider: "network",
        enabled: true,
        settingsJson: JSON.stringify({ mode: "push" }),
        updatedByUserId: access.user._id,
        updatedAt: now,
      });
    }

    const scannerLabel = cleanText(args.scannerLabel, 80) ?? "Manual scan";
    const scannerVersion = cleanText(args.scannerVersion, 40);

    const parsed: SourceDevice[] = [];
    let skipped = 0;
    for (const raw of args.devices) {
      const device = parseIncomingNetworkDevice(raw, scannerLabel, locationName);
      if (device) {
        parsed.push(device);
      } else {
        skipped += 1;
      }
    }

    const seenAssetIds = new Set<Id<"assets">>();
    const stats = await ingestSourceDevices(ctx, {
      tenantId,
      source: "network",
      devices: parsed,
      seenAt: now,
      seenAssetIds,
      ...(locationId ? { defaultLocationId: locationId } : {}),
      markMissing: false,
    });
    const assetsLinked = await autoLinkSerialMatches(ctx, tenantId, undefined, seenAssetIds);
    const autoCreated = await autoApprovePending(ctx, tenantId, seenAssetIds);
    await scheduleWarrantyLookupForAssets(ctx, tenantId, seenAssetIds);

    const combined = {
      ...stats,
      assetsLinked,
      assetsCreated: stats.assetsCreated + autoCreated,
      skipped,
    };

    const runId = await ctx.db.insert("integrationSyncRuns", {
      tenantId,
      provider: "network",
      startedAt: now,
      finishedAt: Date.now(),
      status: "succeeded",
      statsJson: JSON.stringify(combined),
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "network_scanner.manual_scan",
      entityTable: "integrationSyncRuns",
      entityId: runId,
      afterJson: JSON.stringify({
        scannerLabel,
        locationId: locationId ?? null,
        platform: args.platform ?? null,
        ...(scannerVersion ? { scannerVersion } : {}),
        ...combined,
      }),
    });

    return {
      ok: true as const,
      scanner: scannerLabel,
      stats: combined,
    };
  },
});

/** Validates a scanner bearer token (`nscan_…`), checks entitlement, enabled state, and per-scanner rate limit. */
export const authorizeScanner = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<
    | {
        ok: true;
        tenantId: Id<"tenants">;
        scannerId: Id<"networkScanners">;
        scannerName: string;
        locationName: string | null;
      }
    | { ok: false; status: number; message: string }
  > => {
    const row = await ctx.db
      .query("networkScanners")
      .withIndex("by_hash", (q) => q.eq("tokenHash", args.tokenHash))
      .first();
    if (!row || row.revokedAt) {
      return { ok: false, status: 401, message: "Invalid scanner token." };
    }
    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ok: false, status: 403, message: "This company is not active." };
    }
    if (!(await hasEntitlement(ctx, company, "datto"))) {
      return {
        ok: false,
        status: 403,
        message: "Network scanning needs the Device management add-on or the Business plan.",
      };
    }
    const config = await networkConfigRow(ctx, row.tenantId);
    if (config && !config.enabled) {
      return { ok: false, status: 403, message: "Network scanner discovery is turned off for this company." };
    }

    const now = Date.now();
    const sameWindow = row.rateWindowStart !== undefined && now - row.rateWindowStart < 60_000;
    const nextCount = sameWindow ? (row.rateWindowCount ?? 0) + 1 : 1;
    if (nextCount > NETWORK_SCAN_RATE_PER_MINUTE) {
      return {
        ok: false,
        status: 429,
        message: `Too many scan reports. Slow down to ${NETWORK_SCAN_RATE_PER_MINUTE} a minute.`,
      };
    }
    await ctx.db.patch(row._id, {
      rateWindowStart: sameWindow ? row.rateWindowStart : now,
      rateWindowCount: nextCount,
    });

    let locationName: string | null = null;
    if (row.locationId) {
      const location = await ctx.db.get(row.locationId);
      if (location && location.tenantId === row.tenantId && !location.isArchived) {
        locationName = location.path || location.name;
      }
    }
    return {
      ok: true,
      tenantId: row.tenantId,
      scannerId: row._id,
      scannerName: row.name,
      locationName,
    };
  },
});

/** Validates a raw network device object from the HTTP report into a `SourceDevice`, or null if unusable. */
function parseIncomingNetworkDevice(
  raw: unknown,
  scannerName: string | undefined,
  defaultLocationHint: string | undefined,
): SourceDevice | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const strField = (key: string, max: number) =>
    typeof item[key] === "string" ? cleanText(item[key], max) : null;

  const ipAddress = normalizeIpAddress(typeof item.ipAddress === "string" ? item.ipAddress : typeof item.ip === "string" ? item.ip : null);
  const macAddress = normalizeMacAddress(typeof item.macAddress === "string" ? item.macAddress : typeof item.mac === "string" ? item.mac : null);
  const serialRaw = strField("serial", 120) ?? strField("serialRaw", 120) ?? strField("serialNumber", 120);
  const serialNormalized = serialRaw ? normalizeSerial(serialRaw) : null;
  const externalId = networkExternalId({
    externalId: strField("externalId", 180),
    macAddress,
    serialNormalized,
    ipAddress,
  });
  if (!externalId) return null;

  const hostname = strField("hostname", 160);
  const explicitName = strField("name", 160);
  const model = strField("model", 120);
  const rawMfg = strField("manufacturer", 120) ?? strField("vendor", 120);
  const manufacturer = rawMfg ?? lookupOuiVendor(macAddress);
  const operatingSystem = strField("operatingSystem", 120) ?? strField("sysDescr", 120);
  const locationHint = strField("locationHint", 120) ?? strField("sysLocation", 120) ?? defaultLocationHint ?? null;

  const rawMethods = Array.isArray(item.discoveryMethods)
    ? item.discoveryMethods
    : Array.isArray(item.methods)
      ? item.methods
      : [];
  const discoveryMethods: NetworkDiscoveryMethod[] = [
    ...new Set(rawMethods.filter((m): m is NetworkDiscoveryMethod => typeof m === "string" && isNetworkDiscoveryMethod(m))),
  ];
  const mdnsServices = Array.isArray(item.mdnsServices)
    ? [...new Set(item.mdnsServices.filter((s): s is string => typeof s === "string").map((s) => cleanText(s, 60)).filter((s): s is string => Boolean(s)))].slice(0, 12)
    : [];

  const deviceType = classifyNetworkDevice({
    deviceType: strField("deviceType", 40),
    name: explicitName ?? hostname,
    manufacturer,
    model,
    operatingSystem,
    mdnsServices,
    sysServices: typeof item.sysServices === "number" ? item.sysServices : null,
  });

  const nameFromDevice = Boolean(explicitName || hostname);
  const fallbackName = [manufacturer, model].filter(Boolean).join(" ") || ipAddress || macAddress || "Network device";
  const name = explicitName ?? hostname ?? fallbackName;

  return {
    externalId,
    name,
    nameFromDevice,
    ...(serialRaw ? { serialRaw } : {}),
    ...(manufacturer ? { manufacturer } : {}),
    ...(model ? { model } : {}),
    ...(operatingSystem ? { operatingSystem } : {}),
    ...(ipAddress ? { ipAddress } : {}),
    ...(macAddress ? { macAddress } : {}),
    deviceType,
    ...(discoveryMethods.length > 0 ? { discoveryMethods } : {}),
    ...(scannerName ? { scannerName } : {}),
    ...(locationHint ? { locationHint } : {}),
    ...(mdnsServices.length > 0 ? { mdnsServices } : {}),
  };
}

export type NetworkReportResult =
  | {
      status: 200;
      body: {
        ok: true;
        source: "network";
        scanner: string | null;
        stats: IngestStats & { assetsLinked: number; skipped: number };
      };
    }
  | { status: number; body: { error: string } };

/**
 * Ingests a batch of network-discovered devices pushed by a registered scanner
 * or an API key with `discovery.write`.
 */
export const ingestReport = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    scannerId: v.optional(v.id("networkScanners")),
    scannerName: v.optional(v.string()),
    locationName: v.optional(v.string()),
    body: v.any(),
  },
  handler: async (ctx, args): Promise<NetworkReportResult> => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active") {
      return { status: 403, body: { error: "Company is not active." } };
    }
    if (!(await hasEntitlement(ctx, company, "datto"))) {
      return {
        status: 403,
        body: { error: "Network scanning needs the Device management add-on or the Business plan." },
      };
    }
    const config = await networkConfigRow(ctx, args.tenantId);
    if (config && !config.enabled) {
      return { status: 403, body: { error: "Network scanner discovery is turned off for this company." } };
    }

    if (!args.body || typeof args.body !== "object" || Array.isArray(args.body)) {
      return { status: 400, body: { error: "Send a JSON object with a `devices` array." } };
    }
    const payload = args.body as Record<string, unknown>;
    if (!Array.isArray(payload.devices)) {
      return { status: 400, body: { error: "`devices` must be an array." } };
    }
    if (payload.devices.length > NETWORK_SCAN_BATCH_MAX) {
      return {
        status: 400,
        body: { error: `Send at most ${NETWORK_SCAN_BATCH_MAX} devices per request.` },
      };
    }

    const now = Date.now();
    const scannerVersion = typeof payload.scannerVersion === "string" ? cleanText(payload.scannerVersion, 40) : null;
    const explicitScannerName = typeof payload.scannerName === "string" ? cleanText(payload.scannerName, 80) : null;
    const effectiveScannerName = args.scannerName ?? explicitScannerName ?? undefined;
    // Partial/incremental batches can set `complete: false` to avoid marking unseen devices absent.
    // API-key pushes without a registered scanner default to `complete: false` unless explicitly `true`.
    const complete =
      typeof payload.complete === "boolean"
        ? payload.complete
        : Boolean(args.scannerId);

    const parsed: SourceDevice[] = [];
    let skipped = 0;
    for (const raw of payload.devices) {
      const device = parseIncomingNetworkDevice(raw, effectiveScannerName, args.locationName);
      if (device) {
        parsed.push(device);
      } else {
        skipped += 1;
      }
    }

    const seenAssetIds = new Set<Id<"assets">>();
    const stats = await ingestSourceDevices(ctx, {
      tenantId: args.tenantId,
      source: "network",
      devices: parsed,
      seenAt: now,
      seenAssetIds,
      ...(args.scannerId ? { scannerId: args.scannerId } : {}),
      markMissing: complete,
    });
    const assetsLinked = await autoLinkSerialMatches(ctx, args.tenantId, undefined, seenAssetIds);
    const autoCreated = await autoApprovePending(ctx, args.tenantId, seenAssetIds);
    await scheduleWarrantyLookupForAssets(ctx, args.tenantId, seenAssetIds);

    const combined = {
      ...stats,
      assetsLinked,
      assetsCreated: stats.assetsCreated + autoCreated,
      skipped,
    };

    await ctx.db.insert("integrationSyncRuns", {
      tenantId: args.tenantId,
      provider: "network",
      startedAt: now,
      finishedAt: Date.now(),
      status: "succeeded",
      statsJson: JSON.stringify(combined),
    });

    if (args.scannerId) {
      const scanner: Doc<"networkScanners"> | null = await ctx.db.get(args.scannerId);
      if (scanner && scanner.tenantId === args.tenantId) {
        await ctx.db.patch(scanner._id, {
          lastSeenAt: now,
          ...(scannerVersion ? { lastScannerVersion: scannerVersion } : {}),
          lastReportStatsJson: JSON.stringify(combined),
          lastError: undefined,
        });
      }
    }

    return {
      status: 200,
      body: {
        ok: true,
        source: "network",
        scanner: effectiveScannerName ?? null,
        stats: combined,
      },
    };
  },
});
