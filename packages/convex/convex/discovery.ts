import {
  assetSearchText,
  canonicalAssetTag,
  NETWORK_DEVICE_TYPE_LABELS,
  PULL_EXTERNAL_SOURCES,
  validateCustomFields,
  type ExtraField,
  type FieldSpec,
} from "@itam/shared";
import { v } from "convex/values";
import { assertAssetTagAvailable, findAssetByTag, intuneTagBase, isAssetTagFree, suffixedTag } from "./lib/assetTags";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requirePermission } from "./lib/access";
import { assertUnscoped, assetOutOfScope, denialFor, loadLocationScope } from "./lib/locationScope";
import { hasEntitlement, noteAssetsCreated, requireEntitlement } from "./lib/billing";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { loadTenets } from "./lib/tenets";
import { applyIntuneSuggestionsIfEnabled } from "./custody";
import { fetchDattoDevices, fetchIntuneDevices } from "./lib/discoveryFetch";
import {
  ingestSourceDevices,
  refreshAssetAbsence,
  sourceRecordForCandidate,
  type IngestStats,
} from "./lib/discoveryIngest";
import {
  dattoDeviceUrl,
  dattoWebRemoteUrl,
  intuneDeviceUrl,
  parseNetworkPayload,
  sampleDevices,
  suggestAssetTag,
  type DiscoveryBucket,
  type DiscoveryProvider,
  type SourceDevice,
} from "./lib/discoveryModel";
import {
  assertSecretOmitted,
  auditSecret,
  dattoEnvMatchesCompany,
  dattoRuntimeFromRow,
  describeDattoRow,
  describeIntuneRow,
  existingDattoSecrets,
  existingIntuneSecret,
  intuneEnvMatchesCompany,
  intuneRuntimeFromRow,
  normalizeDattoWrite,
  normalizeIntuneWrite,
  providerLabel,
  readDattoEnv,
  readIntuneEnv,
  type DattoRuntime,
  type IntuneRuntime,
  type PublicDattoSettings,
  type PublicIntuneSettings,
} from "./lib/discoverySettings";
import { loadEntraAuthMaterialForCompany } from "./lib/entraSettings";
import { itamError } from "./lib/errors";
import { localDevBypassEnabled } from "./lib/localDevBypass";
import { discoveryDecision } from "./validators";
import { sealSecret } from "./lib/secretBox";
import { fetchMdmDevices } from "./lib/mdmFetch";
import { describeMdmRow, mdmRow, mdmRuntimeFromRow } from "./lib/mdmSources";
import { entitlementFor, isMdmSource } from "./lib/mdmEntitlement";
import { externalSource } from "./validators";
import { scheduleWarrantyLookupForAssets } from "./warranty";

type Reader = QueryCtx | MutationCtx;

const DEVICE_CAP = 200;
const ASSET_NAME_MAX = 120;
const LIST_CAP = 50;

const deviceValidator = v.object({
  externalId: v.string(),
  name: v.string(),
  nameFromDevice: v.optional(v.boolean()),
  serialRaw: v.optional(v.string()),
  manufacturer: v.optional(v.string()),
  model: v.optional(v.string()),
  operatingSystem: v.optional(v.string()),
  userPrincipalName: v.optional(v.string()),
  consoleDeviceId: v.optional(v.string()),
  portalUrl: v.optional(v.string()),
  webRemoteUrl: v.optional(v.string()),
});

const providerValidator = externalSource;

const bucketValidator = v.union(
  v.literal("new"),
  v.literal("proposed"),
  v.literal("conflict"),
  v.literal("ignored"),
  v.literal("approved"),
  v.literal("absent"),
);

const intuneSettingsValidator = v.object({
  enabled: v.boolean(),
  source: v.union(v.literal("database"), v.literal("environment"), v.literal("unconfigured")),
  credentialSource: v.union(v.literal("entra"), v.literal("custom")),
  directoryId: v.union(v.string(), v.null()),
  clientId: v.union(v.string(), v.null()),
  clientSecretConfigured: v.boolean(),
  clientSecretLast4: v.union(v.string(), v.null()),
  updatedAt: v.union(v.number(), v.null()),
  problem: v.union(v.string(), v.null()),
});

const dattoSettingsValidator = v.object({
  enabled: v.boolean(),
  source: v.union(v.literal("database"), v.literal("environment"), v.literal("unconfigured")),
  apiUrl: v.union(v.string(), v.null()),
  username: v.union(v.string(), v.null()),
  apiKeyConfigured: v.boolean(),
  apiKeyLast4: v.union(v.string(), v.null()),
  apiSecretConfigured: v.boolean(),
  apiSecretLast4: v.union(v.string(), v.null()),
  passwordConfigured: v.boolean(),
  updatedAt: v.union(v.number(), v.null()),
  problem: v.union(v.string(), v.null()),
});

export const getSettings = query({
  args: {},
  returns: v.object({
    intune: intuneSettingsValidator,
    datto: dattoSettingsValidator,
    sampleSyncAllowed: v.boolean(),
  }),
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const intune = await publicIntune(ctx, access.company);
    const datto = await publicDatto(ctx, access.company);
    return {
      intune,
      datto,
      sampleSyncAllowed: localDevBypassEnabled(),
    };
  },
});

export const updateIntune = mutation({
  args: {
    enabled: v.boolean(),
    credentialSource: v.union(v.literal("entra"), v.literal("custom")),
    directoryId: v.optional(v.string()),
    clientId: v.optional(v.string()),
    clientSecret: v.optional(v.string()),
  },
  returns: v.object({
    updatedAt: v.number(),
    clientSecretConfigured: v.boolean(),
    clientSecretLast4: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    if (args.enabled) {
      await requireEntitlement(ctx, access.company, "intune");
    }
    const rows = await providerRows(ctx, access.company._id, "intune");
    const current = rows[0] ?? null;
    const now = Date.now();
    const next = normalizeIntuneWrite(args, existingIntuneSecret(current), now);
    const before = current ? intuneAuditBefore(current) : null;
    const after = {
      enabled: next.enabled,
      credentialSource: next.credentialSource,
      directoryId: next.directoryId,
      clientId: next.clientId,
      clientSecret: auditSecret(next.clientSecret),
    };
    assertSecretOmitted(after, [args.clientSecret, next.clientSecret]);
    const configId = await saveProvider(ctx, {
      rows,
      current,
      tenantId: access.company._id,
      provider: "intune",
      enabled: next.enabled,
      settingsJson: next.settingsJson,
      secretEnvName: "INTUNE_CLIENT_SECRET",
      secretValue: next.clientSecret ?? undefined,
      actorUserId: access.user._id,
      now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.intune_settings_updated",
      entityTable: "integrationConfigs",
      entityId: configId,
      ...(before ? { beforeJson: JSON.stringify(before) } : {}),
      afterJson: JSON.stringify(after),
    });
    return {
      updatedAt: now,
      clientSecretConfigured: after.clientSecret.configured,
      clientSecretLast4: after.clientSecret.last4,
    };
  },
});

export const updateDatto = mutation({
  args: {
    enabled: v.boolean(),
    apiUrl: v.string(),
    apiKey: v.optional(v.string()),
    apiSecret: v.optional(v.string()),
    /** Ignored. Older app builds send these; Datto RMM needs only the API key and secret key. */
    username: v.optional(v.string()),
    password: v.optional(v.string()),
  },
  returns: v.object({
    updatedAt: v.number(),
    apiSecretLast4: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    if (args.enabled) {
      await requireEntitlement(ctx, access.company, "datto");
    }
    const rows = await providerRows(ctx, access.company._id, "datto");
    const current = rows[0] ?? null;
    const now = Date.now();
    const existing = existingDattoSecrets(current);
    const next = normalizeDattoWrite(args, existing, now);
    const after = {
      enabled: next.enabled,
      apiUrl: next.apiUrl,
      apiKey: auditSecret(next.secrets.apiKey),
      apiSecret: auditSecret(next.secrets.apiSecret),
    };
    assertSecretOmitted(after, [args.apiKey, args.apiSecret, args.password, next.secrets.apiKey, next.secrets.apiSecret]);
    const configId = await saveProvider(ctx, {
      rows,
      current,
      tenantId: access.company._id,
      provider: "datto",
      enabled: next.enabled,
      settingsJson: next.settingsJson,
      secretEnvName: "DATTO_API_SECRET",
      secretValue: next.secretValue,
      actorUserId: access.user._id,
      now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.datto_settings_updated",
      entityTable: "integrationConfigs",
      entityId: configId,
      afterJson: JSON.stringify(after),
    });
    return { updatedAt: now, apiSecretLast4: after.apiSecret.last4 };
  },
});

const deviceLinkValidator = v.union(
  v.object({ state: v.literal("hidden") }),
  v.object({ state: v.literal("ready"), url: v.string() }),
  v.object({ state: v.literal("unavailable"), reason: v.string() }),
);

/**
 * This company's source records from one provider for an asset, newest first.
 * The tenant filter keeps another company's device ids out of any link.
 */
async function linkedSourceRecords(
  ctx: Reader,
  company: Doc<"tenants">,
  assetId: Id<"assets">,
  source: DiscoveryProvider,
) {
  return (
    await ctx.db
      .query("assetSourceRecords")
      .withIndex("by_asset", (q) => q.eq("assetId", assetId))
      .take(20)
  )
    .filter((record) => record.tenantId === company._id && record.source === source)
    .sort((left, right) => right.lastSeenAt - left.lastSeenAt);
}

/**
 * "Open in Intune" for one asset. Hidden unless this company's Intune
 * integration is on and the asset is linked to an Intune device. Only this
 * company's source records are read, so another company's device id never
 * reaches the link.
 */
export const intuneDeviceLink = query({
  args: { assetId: v.id("assets") },
  returns: deviceLinkValidator,
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "assets.read");
    if (await assetOutOfScope(ctx, access, args.assetId)) {
      return { state: "hidden" as const };
    }
    const company = access.company;
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), company._id, "Asset was not found.");
    if (!(await providerIsEnabled(ctx, company, "intune"))) {
      return { state: "hidden" as const };
    }
    const records = await linkedSourceRecords(ctx, company, asset._id, "intune");
    if (records.length === 0) {
      return { state: "hidden" as const };
    }
    const present = records.filter((record) => record.absentSince === undefined);
    if (present.length === 0) {
      return { state: "unavailable" as const, reason: "Intune no longer reports this device." };
    }
    for (const record of present) {
      const url = intuneDeviceUrl(record.externalId);
      if (url) {
        return { state: "ready" as const, url };
      }
    }
    return { state: "unavailable" as const, reason: "The linked Intune record has no valid managed device id." };
  },
});

function dattoPayloadIds(payloadJson: string) {
  const empty = { consoleDeviceId: null, portalUrl: null, webRemoteUrl: null };
  try {
    const value = JSON.parse(payloadJson) as Record<string, unknown>;
    const field = (key: string) => (typeof value[key] === "string" ? (value[key] as string) : null);
    return {
      consoleDeviceId: field("consoleDeviceId"),
      portalUrl: field("portalUrl"),
      webRemoteUrl: field("webRemoteUrl"),
    };
  } catch {
    return empty;
  }
}

type DattoPayloadIds = ReturnType<typeof dattoPayloadIds>;

/**
 * A Datto link for one asset: hidden unless this company's Datto integration
 * is on and the asset is linked to a Datto device, then the first present
 * record that can form a URL. Only this company's source records are read.
 */
async function dattoLink(
  ctx: Reader,
  company: Doc<"tenants">,
  assetId: Id<"assets">,
  buildUrl: (apiUrl: string | null, ids: DattoPayloadIds) => string | null,
) {
  const asset = await requireCompanyDoc(await ctx.db.get(assetId), company._id, "Asset was not found.");
  const settings = await publicDatto(ctx, company);
  if (!settings.enabled || settings.problem) {
    return { state: "hidden" as const };
  }
  const records = await linkedSourceRecords(ctx, company, asset._id, "datto");
  if (records.length === 0) {
    return { state: "hidden" as const };
  }
  const present = records.filter((record) => record.absentSince === undefined);
  if (present.length === 0) {
    return { state: "unavailable" as const, reason: "Datto RMM no longer reports this device." };
  }
  for (const record of present) {
    const url = buildUrl(settings.apiUrl, dattoPayloadIds(record.payloadJson));
    if (url) {
      return { state: "ready" as const, url };
    }
  }
  return {
    state: "unavailable" as const,
    reason: "The linked Datto record has no console device id yet. Run a Datto sync to pick it up.",
  };
}

/**
 * "Open in Datto RMM" for one asset. The URL comes from the device's stored
 * portalUrl, or from the company's Datto platform plus the numeric device id.
 */
export const dattoDeviceLink = query({
  args: { assetId: v.id("assets") },
  returns: deviceLinkValidator,
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "assets.read");
    if (await assetOutOfScope(ctx, access, args.assetId)) {
      return { state: "hidden" as const };
    }
    return await dattoLink(ctx, access.company, args.assetId, (apiUrl, ids) =>
      dattoDeviceUrl({ apiUrl, consoleDeviceId: ids.consoleDeviceId, portalUrl: ids.portalUrl }),
    );
  },
});

/**
 * "Datto Web Remote" for one asset. Same rules as dattoDeviceLink, and also
 * hidden from anyone without support.write, since it starts a remote session.
 * The URL comes from the device's stored webRemoteUrl, or
 * https://{platform}.rmm.datto.com/web-remote/{id}. Datto still asks the
 * user to sign in and checks their own Datto permissions.
 */
export const dattoWebRemoteLink = query({
  args: { assetId: v.id("assets") },
  returns: deviceLinkValidator,
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "assets.read");
    if (await assetOutOfScope(ctx, access, args.assetId)) {
      return { state: "hidden" as const };
    }
    if (!access.permissions.includes("support.write")) {
      return { state: "hidden" as const };
    }
    return await dattoLink(ctx, access.company, args.assetId, (apiUrl, ids) =>
      dattoWebRemoteUrl({ apiUrl, consoleDeviceId: ids.consoleDeviceId, webRemoteUrl: ids.webRemoteUrl }),
    );
  },
});

export const queue = query({
  args: {
    bucket: bucketValidator,
    /** Matches device name, serial, make, model, or source id (case-insensitive). */
    search: v.optional(v.string()),
    source: v.optional(externalSource),
    /** Exact manufacturer, as listed in `manufacturers`. */
    manufacturer: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "discovery.read");
    const companyId = access.company._id;
    const counts = await bucketCounts(ctx, companyId);
    const rows = await ctx.db
      .query("discoveryCandidates")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", companyId))
      .take(DEVICE_CAP);
    const inThisBucket = rows.filter((row) => inBucket(row, args.bucket));
    const term = args.search?.trim().toLowerCase().slice(0, 100) ?? "";
    const filtered = inThisBucket.filter((row) => {
      if (args.source && row.source !== args.source) return false;
      if (args.manufacturer && row.manufacturer !== args.manufacturer) return false;
      if (!term) return true;
      const net = row.source === "network" ? parseNetworkPayload(row.payloadJson) : null;
      return [
        row.displayName,
        row.serialRaw,
        row.manufacturer,
        row.model,
        row.externalId,
        net?.ipAddress,
        net?.macAddress,
        net?.deviceType ? NETWORK_DEVICE_TYPE_LABELS[net.deviceType] : null,
        net?.scannerName,
        net?.locationHint,
      ].some((field) => field?.toLowerCase().includes(term));
    });
    const page = filtered.slice(0, LIST_CAP);
    const candidates = [];
    for (const row of page) {
      candidates.push(await presentCandidate(ctx, row));
    }
    return {
      bucket: args.bucket,
      candidates,
      capped: filtered.length > LIST_CAP,
      /** Devices in this bucket that match the search and filters. */
      matching: filtered.length,
      /** Manufacturers seen in this bucket, for the filter. */
      manufacturers: [
        ...new Set(inThisBucket.flatMap((row) => (row.manufacturer?.trim() ? [row.manufacturer] : []))),
      ].sort((left, right) => left.localeCompare(right)),
      counts,
      health: {
        intune: await providerHealth(ctx, access.company, "intune"),
        datto: await providerHealth(ctx, access.company, "datto"),
        jamf: await providerHealth(ctx, access.company, "jamf"),
        kandji: await providerHealth(ctx, access.company, "kandji"),
        google: await providerHealth(ctx, access.company, "google"),
        network: await providerHealth(ctx, access.company, "network"),
      },
      sampleSyncAllowed: localDevBypassEnabled(),
    };
  },
});

export const decide = mutation({
  args: {
    candidateId: v.id("discoveryCandidates"),
    decision: discoveryDecision,
    categoryId: v.optional(v.id("categories")),
    assetTag: v.optional(v.string()),
    assetId: v.optional(v.id("assets")),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "discovery.approve");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "discovery.decided"), "Discovery approval");
    const candidate = await requireCompanyDoc(
      await ctx.db.get(args.candidateId),
      access.company._id,
      "Discovery candidate was not found.",
    );
    if (candidate.status === "approved") {
      throw itamError("BAD_REQUEST", "This source device is already linked to an official asset.");
    }
    if (candidate.status === "ignored" && args.decision !== "ignore" && args.decision !== "reject") {
      throw itamError("BAD_REQUEST", "Reopen the candidate before approving it.");
    }
    const notes = args.notes?.trim();
    if (notes && notes.length > 500) {
      throw itamError("BAD_REQUEST", "Notes must be 500 characters or fewer.");
    }
    const now = Date.now();
    if (args.decision === "ignore" || args.decision === "reject") {
      await ctx.db.patch(candidate._id, { status: "ignored" });
      await ctx.db.insert("discoveryApprovals", {
        tenantId: access.company._id,
        candidateId: candidate._id,
        decision: args.decision,
        decidedByUserId: access.user._id,
        decidedAt: now,
        ...(notes ? { notes } : {}),
      });
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: args.decision === "ignore" ? "discovery.ignored" : "discovery.rejected",
        entityTable: "discoveryCandidates",
        entityId: candidate._id,
        afterJson: JSON.stringify({ decision: args.decision }),
      });
      return { candidateId: candidate._id, assetId: null, assetTag: null };
    }

    const sourceRecord = await sourceRecordForCandidate(ctx, candidate);
    if (sourceRecord?.assetId) {
      throw itamError("BAD_REQUEST", "This source device is already linked to an official asset.");
    }
    const serialHits = candidate.serialNormalized
      ? await serialAssets(ctx, access.company._id, candidate.serialNormalized, true)
      : [];

    let assetId: Id<"assets">;
    if (args.decision === "approve_create") {
      if (serialHits.length > 0) {
        throw itamError(
          "BAD_REQUEST",
          "An asset in this company already has this serial. Link that asset instead of creating another.",
        );
      }
      if (!args.categoryId) {
        throw itamError("BAD_REQUEST", "Choose a category before creating an asset.");
      }
      assetId = await createFromCandidate(ctx, {
        companyId: access.company._id,
        actorId: access.user._id,
        candidate,
        categoryId: args.categoryId,
        assetTag: args.assetTag,
        now,
      });
    } else {
      assetId = await resolveLinkTarget(ctx, access.company._id, candidate, args.assetId, args.assetTag);
      await attachSerialIfFree(ctx, access.company._id, assetId, candidate, now);
    }

    await linkSource(ctx, access.company._id, candidate, sourceRecord, assetId, now);
    await ctx.db.patch(candidate._id, {
      status: "approved",
      proposedAssetId: assetId,
      requiresReview: undefined,
    });
    await ctx.db.insert("discoveryApprovals", {
      tenantId: access.company._id,
      candidateId: candidate._id,
      decision: args.decision,
      decidedByUserId: access.user._id,
      decidedAt: now,
      resultingAssetId: assetId,
      ...(notes ? { notes } : {}),
    });
    await refreshAssetAbsence(ctx, access.company._id, assetId);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: args.decision === "approve_create" ? "discovery.approved_create" : "discovery.approved_link",
      entityTable: "assets",
      entityId: assetId,
      afterJson: JSON.stringify({
        candidateId: candidate._id,
        source: candidate.source,
        externalId: candidate.externalId,
        decision: args.decision,
      }),
      metadataJson: JSON.stringify({ recordKind: "external_source" }),
    });
    await scheduleWarrantyLookupForAssets(ctx, access.company._id, [assetId]);
    const assetTag = (await ctx.db.get(assetId))?.assetTag ?? null;
    return { candidateId: candidate._id, assetId, assetTag };
  },
});

export const reopen = mutation({
  args: { candidateId: v.id("discoveryCandidates") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "discovery.approve");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "discovery.decided"), "Discovery approval");
    const candidate = await requireCompanyDoc(
      await ctx.db.get(args.candidateId),
      access.company._id,
      "Discovery candidate was not found.",
    );
    if (candidate.status !== "ignored") {
      throw itamError("BAD_REQUEST", "Only an ignored candidate can be reopened.");
    }
    const status = candidate.conflictFlags.some(
      (flag) => flag === "serial_ambiguous" || flag.startsWith("disagree:") || flag.startsWith("asset_field:"),
    )
      ? "conflict"
      : "pending";
    await ctx.db.patch(candidate._id, { status });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "discovery.reopened",
      entityTable: "discoveryCandidates",
      entityId: candidate._id,
      afterJson: JSON.stringify({ status }),
    });
    return { candidateId: candidate._id, status };
  },
});

export const loadSample = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "discovery.approve");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "discovery.decided"), "Discovery approval");
    if (!localDevBypassEnabled()) {
      throw itamError(
        "FORBIDDEN",
        "Sample discovery devices are only loaded for the localhost preview.",
      );
    }
    const seenAt = Date.now();
    const seenAssetIds = new Set<Id<"assets">>();
    const intune = await ingestSourceDevices(ctx, {
      tenantId: access.company._id,
      source: "intune",
      devices: sampleDevices("intune"),
      seenAt,
      seenAssetIds,
    });
    const datto = await ingestSourceDevices(ctx, {
      tenantId: access.company._id,
      source: "datto",
      devices: sampleDevices("datto"),
      seenAt,
      seenAssetIds,
    });
    const network = await ingestSourceDevices(ctx, {
      tenantId: access.company._id,
      source: "network",
      devices: sampleDevices("network"),
      seenAt,
      seenAssetIds,
    });
    const assetsCreated = await autoApprovePending(ctx, access.company._id, seenAssetIds);
    await applyIntuneSuggestionsIfEnabled(ctx, access.company._id);
    await scheduleWarrantyLookupForAssets(ctx, access.company._id, seenAssetIds);
    return { intune, datto, network, assetsCreated };
  },
});

export const syncNow = mutation({
  args: { provider: providerValidator },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    if (args.provider === "network") {
      throw itamError(
        "BAD_REQUEST",
        "Network scanners push discoveries from your local network. Run the scanner on your network to send a new scan.",
      );
    }
    await requireEntitlement(ctx, access.company, entitlementFor(args.provider));
    const configured = await providerIsEnabled(ctx, access.company, args.provider);
    if (!configured) {
      throw itamError("BAD_REQUEST", `${providerLabel(args.provider)} is not enabled for this company.`);
    }
    await ctx.scheduler.runAfter(0, internal.discovery.syncProvider, {
      tenantId: access.company._id,
      provider: args.provider,
    });
    return { scheduled: true as const };
  },
});

export const applySyncBatch = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    provider: providerValidator,
    devices: v.array(deviceValidator),
    seenAt: v.number(),
    runId: v.optional(v.id("integrationSyncRuns")),
  },
  handler: async (ctx, args): Promise<IngestStats> => {
    const seenAssetIds = new Set<Id<"assets">>();
    const stats = await ingestSourceDevices(ctx, {
      tenantId: args.tenantId,
      source: args.provider,
      devices: args.devices,
      seenAt: args.seenAt,
      seenAssetIds,
    });
    const linked = await autoLinkSerialMatches(ctx, args.tenantId, undefined, seenAssetIds);
    const result = {
      ...stats,
      assetsLinked: linked,
      assetsCreated: stats.assetsCreated + (await autoApprovePending(ctx, args.tenantId, seenAssetIds)),
    };
    await applyIntuneSuggestionsIfEnabled(ctx, args.tenantId);
    await scheduleWarrantyLookupForAssets(ctx, args.tenantId, seenAssetIds);
    if (args.runId) {
      const run = await ctx.db.get(args.runId);
      if (run && run.tenantId === args.tenantId) {
        await ctx.db.patch(run._id, {
          status: "succeeded",
          finishedAt: Date.now(),
          statsJson: JSON.stringify(result),
          error: undefined,
        });
      }
    }
    return result;
  },
});

export const beginSyncRun = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    provider: providerValidator,
  },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active") {
      return { started: false as const, runId: null };
    }
    const enabled = await providerIsEnabled(ctx, company, args.provider);
    if (!enabled) {
      return { started: false as const, runId: null };
    }
    const recent = await ctx.db
      .query("integrationSyncRuns")
      .withIndex("by_company_provider_started", (q) =>
        q.eq("tenantId", args.tenantId).eq("provider", args.provider),
      )
      .order("desc")
      .take(1);
    const current = recent[0];
    if (current?.status === "running" && Date.now() - current.startedAt < 10 * 60 * 1000) {
      return { started: false as const, runId: null };
    }
    const runId = await ctx.db.insert("integrationSyncRuns", {
      tenantId: args.tenantId,
      provider: args.provider,
      startedAt: Date.now(),
      status: "running",
    });
    return { started: true as const, runId };
  },
});

export const finishSyncRun = internalMutation({
  args: {
    runId: v.id("integrationSyncRuns"),
    status: v.union(v.literal("succeeded"), v.literal("failed")),
    error: v.optional(v.string()),
    statsJson: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) {
      return { updated: false as const };
    }
    await ctx.db.patch(run._id, {
      status: args.status,
      finishedAt: Date.now(),
      ...(args.error ? { error: args.error.slice(0, 300) } : { error: undefined }),
      ...(args.statsJson ? { statsJson: args.statsJson } : {}),
    });
    return { updated: true as const };
  },
});

/** Config rows read per cron step. Each sync then runs as its own action, so one failure stays with it. */
const SYNC_BATCH = 50;

/**
 * Hourly: walks every provider's config rows a page at a time and schedules one
 * sync per enabled, active, entitled company. Each step schedules the next.
 */
export const syncAll = internalMutation({
  args: { providerIndex: v.optional(v.number()), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args): Promise<{ scheduled: number }> => {
    const index = args.providerIndex ?? 0;
    const provider = PULL_EXTERNAL_SOURCES[index];
    if (!provider) return { scheduled: 0 };
    const page = await ctx.db
      .query("integrationConfigs")
      .withIndex("by_provider", (q) => q.eq("provider", provider))
      .paginate({ numItems: SYNC_BATCH, cursor: args.cursor ?? null });
    let scheduled = 0;
    for (const row of page.page) {
      if (!row.enabled) continue;
      const company = await ctx.db.get(row.tenantId);
      if (company?.status !== "active" || !(await hasEntitlement(ctx, company, entitlementFor(provider)))) continue;
      await ctx.scheduler.runAfter(0, internal.discovery.syncProvider, { tenantId: row.tenantId, provider });
      scheduled += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.discovery.syncAll, { providerIndex: index, cursor: page.continueCursor });
    } else if (index + 1 < PULL_EXTERNAL_SOURCES.length) {
      await ctx.scheduler.runAfter(0, internal.discovery.syncAll, { providerIndex: index + 1, cursor: null });
    }
    return { scheduled };
  },
});

export const loadRuntime = internalQuery({
  args: {
    tenantId: v.id("tenants"),
    provider: providerValidator,
  },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active") {
      return { ok: false as const, error: "Company was not found." };
    }
    if (args.provider === "network") {
      return { ok: false as const, error: "Network scanner is a push-only source." };
    }
    if (isMdmSource(args.provider)) {
      const row = await mdmRow(ctx, company._id, args.provider);
      const runtime =
        row && row.enabled && (await hasEntitlement(ctx, company, entitlementFor(args.provider)))
          ? mdmRuntimeFromRow(args.provider, row)
          : null;
      if (!runtime) {
        return { ok: false as const, error: `${providerLabel(args.provider)} credentials are not configured.` };
      }
      return { ok: true as const, provider: "mdm" as const, mdm: runtime };
    }
    if (args.provider === "intune") {
      const runtime = await resolveIntuneRuntime(ctx, company);
      if (!runtime) {
        return { ok: false as const, error: "Intune credentials are not configured." };
      }
      return { ok: true as const, provider: "intune" as const, intune: runtime };
    }
    const runtime = await resolveDattoRuntime(ctx, company);
    if (!runtime) {
      return { ok: false as const, error: "Datto credentials are not configured." };
    }
    return { ok: true as const, provider: "datto" as const, datto: runtime };
  },
});

export const syncProvider = internalAction({
  args: {
    tenantId: v.id("tenants"),
    provider: providerValidator,
  },
  handler: async (ctx, args): Promise<{ ok: true; stats: IngestStats } | { ok: false; skipped: boolean }> => {
    const started = await ctx.runMutation(internal.discovery.beginSyncRun, args);
    if (!started.started || !started.runId) {
      return { ok: false as const, skipped: true as const };
    }
    try {
      const devices = await devicesForSync(ctx, args.tenantId, args.provider);
      const stats = await ctx.runMutation(internal.discovery.applySyncBatch, {
        tenantId: args.tenantId,
        provider: args.provider,
        devices,
        seenAt: Date.now(),
        runId: started.runId,
      });
      return { ok: true as const, stats };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Sync failed.";
      await ctx.runMutation(internal.discovery.finishSyncRun, {
        runId: started.runId,
        status: "failed",
        error: message.slice(0, 300),
      });
      return { ok: false as const, skipped: false as const };
    }
  },
});

async function devicesForSync(
  ctx: ActionCtx,
  tenantId: Id<"tenants">,
  provider: DiscoveryProvider,
): Promise<SourceDevice[]> {
  const mode = process.env.ITAM_DISCOVERY_DRY_RUN?.trim();
  if (mode === "fail") {
    throw new Error(`${providerLabel(provider)} token request failed (401).`);
  }
  if (mode === "fixtures" || localDevBypassEnabled()) {
    return sampleDevices(provider);
  }
  const runtime = await ctx.runQuery(internal.discovery.loadRuntime, { tenantId, provider });
  if (!runtime.ok) {
    throw new Error(runtime.error);
  }
  if (runtime.provider === "mdm") {
    return await fetchMdmDevices(runtime.mdm);
  }
  if (runtime.provider === "intune") {
    return await fetchIntuneDevices(runtime.intune);
  }
  return await fetchDattoDevices(runtime.datto);
}

function intuneAuditBefore(row: Doc<"integrationConfigs">) {
  let parsed: Record<string, unknown> = {};
  try {
    const value = JSON.parse(row.settingsJson) as unknown;
    if (value && typeof value === "object") {
      parsed = value as Record<string, unknown>;
    }
  } catch {
    parsed = {};
  }
  return {
    enabled: row.enabled,
    credentialSource: parsed.credentialSource === "custom" ? "custom" : "entra",
    directoryId: typeof parsed.directoryId === "string" ? parsed.directoryId : null,
    clientId: typeof parsed.clientId === "string" ? parsed.clientId : null,
    clientSecret: auditSecret(existingIntuneSecret(row)),
  };
}

async function publicIntune(ctx: Reader, company: Doc<"tenants">): Promise<PublicIntuneSettings> {
  const row = await newestRow(ctx, company._id, "intune");
  if (row) {
    return describeIntuneRow(row);
  }
  if (intuneEnvMatchesCompany(company.entraDirectoryId)) {
    return describeIntuneRow(null);
  }
  return {
    enabled: false,
    source: "unconfigured",
    credentialSource: "entra",
    directoryId: null,
    clientId: null,
    clientSecretConfigured: false,
    clientSecretLast4: null,
    updatedAt: null,
    problem: null,
  };
}

async function publicDatto(ctx: Reader, company: Doc<"tenants">): Promise<PublicDattoSettings> {
  const row = await newestRow(ctx, company._id, "datto");
  if (row) {
    return describeDattoRow(row);
  }
  if (dattoEnvMatchesCompany(company.slug)) {
    return describeDattoRow(null);
  }
  return {
    enabled: false,
    source: "unconfigured",
    apiUrl: null,
    username: null,
    apiKeyConfigured: false,
    apiKeyLast4: null,
    apiSecretConfigured: false,
    apiSecretLast4: null,
    passwordConfigured: false,
    updatedAt: null,
    problem: null,
  };
}

async function providerHealth(ctx: Reader, company: Doc<"tenants">, provider: DiscoveryProvider) {
  if (provider === "network") {
    const configRows = (
      await ctx.db
        .query("integrationConfigs")
        .withIndex("by_company_and_provider", (q) => q.eq("tenantId", company._id).eq("provider", "network"))
        .take(5)
    ).sort((left, right) => right.updatedAt - left.updatedAt);
    const config = configRows[0] ?? null;
    const scanners = (
      await ctx.db
        .query("networkScanners")
        .withIndex("by_company", (q) => q.eq("tenantId", company._id))
        .take(50)
    ).filter((row) => !row.revokedAt);
    const runs = await ctx.db
      .query("integrationSyncRuns")
      .withIndex("by_company_provider_started", (q) => q.eq("tenantId", company._id).eq("provider", "network"))
      .order("desc")
      .take(1);
    const run = runs[0] ?? null;
    return {
      enabled: config?.enabled ?? false,
      configured: scanners.length > 0 || Boolean(run),
      source: config || scanners.length > 0 ? ("database" as const) : ("unconfigured" as const),
      problem: null as string | null,
      lastStatus: run?.status ?? null,
      lastStartedAt: run?.startedAt ?? null,
      lastFinishedAt: run?.finishedAt ?? null,
      lastError: run?.error ?? null,
      lastStats: run?.statsJson ?? null,
    };
  }
  if (isMdmSource(provider)) {
    const row = await mdmRow(ctx, company._id, provider);
    const described = describeMdmRow(provider, row);
    const runs = await ctx.db
      .query("integrationSyncRuns")
      .withIndex("by_company_provider_started", (q) => q.eq("tenantId", company._id).eq("provider", provider))
      .order("desc")
      .take(1);
    const run = runs[0] ?? null;
    return {
      enabled: described.enabled,
      configured: Boolean(row && mdmRuntimeFromRow(provider, row)),
      source: row ? ("database" as const) : ("unconfigured" as const),
      problem: described.problem,
      lastStatus: run?.status ?? null,
      lastStartedAt: run?.startedAt ?? null,
      lastFinishedAt: run?.finishedAt ?? null,
      lastError: run?.error ?? null,
    };
  }
  const intune = provider === "intune" ? await publicIntune(ctx, company) : null;
  const datto = provider === "datto" ? await publicDatto(ctx, company) : null;
  const settings = intune ?? datto;
  if (!settings) {
    throw new Error("Discovery provider was not found.");
  }
  const configured = intune
    ? intune.source !== "unconfigured" &&
      (intune.credentialSource === "entra" || intune.clientSecretConfigured) &&
      !intune.problem
    : Boolean(datto && datto.source !== "unconfigured" && datto.apiSecretConfigured && !datto.problem);
  const runs = await ctx.db
    .query("integrationSyncRuns")
    .withIndex("by_company_provider_started", (q) =>
      q.eq("tenantId", company._id).eq("provider", provider),
    )
    .order("desc")
    .take(1);
  const run = runs[0] ?? null;
  return {
    enabled: settings.enabled,
    configured: settings.source !== "unconfigured" && configured && !settings.problem,
    source: settings.source,
    problem: settings.problem,
    lastStatus: run?.status ?? null,
    lastStartedAt: run?.startedAt ?? null,
    lastFinishedAt: run?.finishedAt ?? null,
    lastError: run?.error ?? null,
    lastStats: run?.statsJson ?? null,
  };
}

function inBucket(row: Doc<"discoveryCandidates">, bucket: DiscoveryBucket) {
  if (bucket === "absent") {
    return row.absentSince !== undefined;
  }
  // A device whose asset was deleted while it was missing from the source
  // stays in Absent only. It returns to review when a sync sees it again.
  if (row.assetDeletedAt !== undefined && row.absentSince !== undefined) {
    return false;
  }
  if (bucket === "new") {
    return row.status === "pending" && !row.proposedAssetId;
  }
  if (bucket === "proposed") {
    return row.status === "pending" && Boolean(row.proposedAssetId);
  }
  if (bucket === "conflict") {
    return row.status === "conflict";
  }
  if (bucket === "ignored") {
    return row.status === "ignored";
  }
  return row.status === "approved";
}

async function bucketCounts(ctx: Reader, tenantId: Id<"tenants">) {
  const rows = await ctx.db
    .query("discoveryCandidates")
    .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId))
    .take(DEVICE_CAP);
  const counts = { new: 0, proposed: 0, conflict: 0, ignored: 0, approved: 0, absent: 0 };
  for (const row of rows) {
    if (row.absentSince !== undefined) {
      counts.absent += 1;
      if (row.assetDeletedAt !== undefined) {
        continue;
      }
    }
    if (row.status === "pending" && !row.proposedAssetId) {
      counts.new += 1;
    } else if (row.status === "pending" && row.proposedAssetId) {
      counts.proposed += 1;
    } else if (row.status === "conflict") {
      counts.conflict += 1;
    } else if (row.status === "ignored") {
      counts.ignored += 1;
    } else if (row.status === "approved") {
      counts.approved += 1;
    }
  }
  return counts;
}

async function presentCandidate(ctx: Reader, row: Doc<"discoveryCandidates">) {
  let proposedAssetTag: string | null = null;
  let proposedAssetName: string | null = null;
  if (row.proposedAssetId) {
    const asset = await ctx.db.get(row.proposedAssetId);
    if (asset && asset.tenantId === row.tenantId) {
      proposedAssetTag = asset.assetTag;
      proposedAssetName = asset.name;
    }
  }
  const sourceRecord = await sourceRecordForCandidate(ctx, row);
  const net = row.source === "network" ? parseNetworkPayload(row.payloadJson) : null;
  return {
    id: row._id,
    source: row.source,
    externalId: row.externalId,
    displayName: row.displayName ?? "Unnamed device",
    serialRaw: row.serialRaw ?? null,
    manufacturer: row.manufacturer ?? null,
    model: row.model ?? null,
    status: row.status,
    conflictFlags: row.conflictFlags,
    proposedAssetId: proposedAssetTag ? row.proposedAssetId ?? null : null,
    proposedAssetTag,
    proposedAssetName,
    absentSince: row.absentSince ?? null,
    requiresReview: row.requiresReview === true,
    assetDeletedAt: row.assetDeletedAt ?? null,
    lastSeenAt: row.lastSeenAt,
    linkedAssetId: sourceRecord?.assetId && sourceRecord.tenantId === row.tenantId ? sourceRecord.assetId : null,
    ipAddress: net?.ipAddress ?? null,
    macAddress: net?.macAddress ?? null,
    deviceType: net?.deviceType ?? null,
    discoveryMethods: net?.discoveryMethods ?? [],
    scannerName: net?.scannerName ?? null,
    locationHint: net?.locationHint ?? null,
    mdnsServices: net?.mdnsServices ?? [],
    recordKind: "external_source" as const,
  };
}

const AUTO_APPROVE_BATCH = 30;

export async function autoApprovePending(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  seenAssetIds?: Set<Id<"assets">>,
) {
  const tenets = await loadTenets(ctx, tenantId);
  if (tenets.discovery.requireHumanApproval) {
    return 0;
  }
  const categories = await ctx.db
    .query("categories")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(20);
  const category = categories.find((row) => row.tenantId === tenantId && row.kind !== "stock");
  if (!category) {
    return 0;
  }
  const pending = await ctx.db
    .query("discoveryCandidates")
    .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "pending"))
    .take(DEVICE_CAP);
  let created = 0;
  const now = Date.now();
  for (const candidate of pending) {
    if (created >= AUTO_APPROVE_BATCH) {
      break;
    }
    // requiresReview: its asset was deleted by a person, so only a person
    // may make it an asset again (see DECISIONS.md).
    if (candidate.tenantId !== tenantId || candidate.conflictFlags.length > 0 || candidate.requiresReview) {
      continue;
    }
    const sourceRecord = await sourceRecordForCandidate(ctx, candidate);
    if (sourceRecord?.assetId) {
      continue;
    }
    // A serial that is already on an asset is linked by autoLinkSerialMatches,
    // never turned into a second asset.
    if (
      candidate.proposedAssetId ||
      (candidate.serialNormalized &&
        (await serialAssets(ctx, tenantId, candidate.serialNormalized, true)).length > 0)
    ) {
      continue;
    }
    try {
      const assetId = await createFromCandidate(ctx, {
        companyId: tenantId,
        candidate,
        categoryId: category._id,
        now,
      });
      await linkSource(ctx, tenantId, candidate, sourceRecord, assetId, now);
      await ctx.db.patch(candidate._id, { status: "approved", proposedAssetId: assetId });
      await ctx.db.insert("discoveryApprovals", {
        tenantId,
        candidateId: candidate._id,
        decision: "approve_create",
        decidedAt: now,
        resultingAssetId: assetId,
        notes: "Created because human approval is turned off for this company.",
      });
      await refreshAssetAbsence(ctx, tenantId, assetId);
      await writeAudit(ctx, {
        tenantId,
        action: "discovery.auto_approved",
        entityTable: "assets",
        entityId: assetId,
        afterJson: JSON.stringify({
          candidateId: candidate._id,
          source: candidate.source,
          externalId: candidate.externalId,
        }),
      });
      seenAssetIds?.add(assetId);
      created += 1;
    } catch {
      continue;
    }
  }
  return created;
}

const AUTO_LINK_BATCH = 50;
const LINKABLE_STATUSES = ["pending", "conflict"] as const;

/**
 * Link discovered devices to the one asset that has the same serial, with no
 * person in the loop. Runs on every sync (whatever discovery.requireHumanApproval
 * says: linking creates nothing) and right after stock is issued as assets.
 * Skipped: no serial, a serial on 2+ assets, an ignored candidate, one whose
 * asset a person deleted (requiresReview), and devices already linked. A
 * make/model the asset lacks is filled in from the device. See DECISIONS.md.
 */
export async function autoLinkSerialMatches(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  serialNormalized?: string,
  seenAssetIds?: Set<Id<"assets">>,
) {
  const candidates: Doc<"discoveryCandidates">[] = [];
  if (serialNormalized) {
    const rows = await ctx.db
      .query("discoveryCandidates")
      .withIndex("by_company_and_serial", (q) => q.eq("tenantId", tenantId).eq("serialNormalized", serialNormalized))
      .take(20);
    candidates.push(...rows.filter((row) => (LINKABLE_STATUSES as readonly string[]).includes(row.status)));
  } else {
    for (const status of LINKABLE_STATUSES) {
      const rows = await ctx.db
        .query("discoveryCandidates")
        .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", status))
        .take(DEVICE_CAP);
      candidates.push(...rows.filter((row) => row.proposedAssetId));
    }
  }
  let linked = 0;
  const linkedIds: Id<"assets">[] = [];
  const now = Date.now();
  for (const candidate of candidates) {
    if (linked >= AUTO_LINK_BATCH) {
      break;
    }
    if (candidate.tenantId !== tenantId || candidate.requiresReview || !candidate.serialNormalized) {
      continue;
    }
    const matches = await serialAssets(ctx, tenantId, candidate.serialNormalized, false);
    const asset = matches.length === 1 ? matches[0] : undefined;
    if (!asset) {
      continue;
    }
    const sourceRecord = await sourceRecordForCandidate(ctx, candidate);
    if (sourceRecord?.assetId) {
      continue;
    }
    await linkSource(ctx, tenantId, candidate, sourceRecord, asset._id, now);
    await fillBlankMakeModel(ctx, asset, candidate, now);
    await ctx.db.patch(candidate._id, { status: "approved", proposedAssetId: asset._id });
    await ctx.db.insert("discoveryApprovals", {
      tenantId,
      candidateId: candidate._id,
      decision: "approve_link",
      decidedAt: now,
      resultingAssetId: asset._id,
      notes: "Linked automatically: the serial matches this asset.",
    });
    await refreshAssetAbsence(ctx, tenantId, asset._id);
    await writeAudit(ctx, {
      tenantId,
      action: "discovery.auto_linked",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({
        candidateId: candidate._id,
        source: candidate.source,
        externalId: candidate.externalId,
        serial: candidate.serialRaw ?? candidate.serialNormalized,
      }),
      metadataJson: JSON.stringify({ recordKind: "external_source" }),
    });
    seenAssetIds?.add(asset._id);
    linkedIds.push(asset._id);
    linked += 1;
  }
  if (!seenAssetIds && linkedIds.length > 0) {
    await scheduleWarrantyLookupForAssets(ctx, tenantId, linkedIds);
  }
  return linked;
}

async function fillBlankMakeModel(
  ctx: MutationCtx,
  asset: Doc<"assets">,
  candidate: Doc<"discoveryCandidates">,
  now: number,
) {
  const make = !asset.make?.trim() && candidate.manufacturer?.trim() ? candidate.manufacturer.trim() : undefined;
  const model = !asset.model?.trim() && candidate.model?.trim() ? candidate.model.trim() : undefined;
  if (!make && !model) {
    return;
  }
  const next = { ...asset, ...(make ? { make } : {}), ...(model ? { model } : {}) };
  const serials = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(20);
  await ctx.db.patch(asset._id, {
    ...(make ? { make } : {}),
    ...(model ? { model } : {}),
    searchText: assetSearchText(next, serials.map((serial) => serial.serialRaw)),
    updatedAt: now,
  });
}

/** Asset name for a discovered device: its trimmed source name, max 120 chars. */
export function discoveredAssetName(displayName: string | undefined) {
  return displayName?.replace(/\s+/g, " ").trim().slice(0, ASSET_NAME_MAX).trim() || "Discovered device";
}

async function createFromCandidate(
  ctx: MutationCtx,
  args: {
    companyId: Id<"tenants">;
    actorId?: Id<"users">;
    candidate: Doc<"discoveryCandidates">;
    categoryId: Id<"categories">;
    assetTag?: string;
    now: number;
  },
) {
  const category = await requireCompanyDoc(
    await ctx.db.get(args.categoryId),
    args.companyId,
    "Category was not found.",
  );
  if (category.isArchived || category.kind === "stock") {
    throw itamError("BAD_REQUEST", "Choose an active asset category.");
  }
  const fields = await ctx.db
    .query("categoryFields")
    .withIndex("by_category", (q) => q.eq("categoryId", category._id))
    .take(40);
  const specs: FieldSpec[] = fields
    .filter((field) => field.tenantId === args.companyId)
    .map((field) => ({
      key: field.key,
      label: field.label,
      fieldType: field.fieldType,
      required: field.required,
      allowedValues: field.allowedValues,
      defaultJson: field.defaultJson,
      validationJson: field.validationJson,
      isArchived: field.isArchived,
    }));
  const custom = validateCustomFields(specs, []);
  if (!custom.ok) {
    throw itamError("BAD_REQUEST", custom.error);
  }
  const device = {
    externalId: args.candidate.externalId,
    // The source's device name (Intune deviceName, e.g. LT-KROFNRKAN), cut to
    // the asset name limit.
    name: discoveredAssetName(args.candidate.displayName),
    serialRaw: args.candidate.serialRaw ?? null,
    serialNormalized: args.candidate.serialNormalized ?? null,
    manufacturer: args.candidate.manufacturer ?? null,
    model: args.candidate.model ?? null,
    operatingSystem: null,
    userPrincipalName: null,
  };
  const requestedTag = args.assetTag ? canonicalAssetTag(args.assetTag) : null;
  if (args.assetTag && !requestedTag) {
    throw itamError("BAD_REQUEST", "Asset tags use letters, numbers, and . _ / -.");
  }
  let assetTag = requestedTag;
  if (requestedTag) {
    const taken = await ctx.db
      .query("assets")
      .withIndex("by_company_and_tag", (q) => q.eq("tenantId", args.companyId).eq("assetTag", requestedTag))
      .first();
    if (taken) {
      throw itamError("CONFLICT", `Asset tag ${requestedTag} is already used by "${taken.name}" in this company.`);
    }
    await assertAssetTagAvailable(ctx, args.companyId, requestedTag);
  } else {
    assetTag = await defaultDiscoveryTag(ctx, args.companyId, args.candidate, device);
  }
  if (!assetTag) {
    throw itamError("BAD_REQUEST", "A unique asset tag could not be reserved.");
  }
  const tenets = await loadTenets(ctx, args.companyId);
  if (!tenets.catalog.serialOptional && !device.serialNormalized) {
    throw itamError("BAD_REQUEST", "A serial number is required for this company.");
  }
  let locationId: Id<"locations"> | undefined;
  let extraFields: ExtraField[] | undefined;
  if (args.candidate.source === "network") {
    if (args.candidate.scannerId) {
      const scanner = await ctx.db.get(args.candidate.scannerId);
      if (scanner && scanner.tenantId === args.companyId && scanner.locationId) {
        const location = await ctx.db.get(scanner.locationId);
        if (location && location.tenantId === args.companyId && !location.isArchived) {
          locationId = location._id;
        }
      }
    }
    if (!locationId && args.candidate.defaultLocationId) {
      const location = await ctx.db.get(args.candidate.defaultLocationId);
      if (location && location.tenantId === args.companyId && !location.isArchived) {
        locationId = location._id;
      }
    }
    const net = parseNetworkPayload(args.candidate.payloadJson);
    const fieldsList: ExtraField[] = [];
    if (net.ipAddress) fieldsList.push({ label: "IP address", value: net.ipAddress });
    if (net.macAddress) fieldsList.push({ label: "MAC address", value: net.macAddress });
    if (net.deviceType) fieldsList.push({ label: "Device type", value: NETWORK_DEVICE_TYPE_LABELS[net.deviceType] });
    if (net.locationHint) fieldsList.push({ label: "Network location", value: net.locationHint });
    if (fieldsList.length > 0) extraFields = fieldsList;
  }
  const assetId = await ctx.db.insert("assets", {
    tenantId: args.companyId,
    assetTag,
    categoryId: category._id,
    name: device.name,
    discoveryName: device.name,
    condition: "unknown",
    status: "in_stock",
    ...(locationId ? { locationId } : {}),
    customFields: custom.values,
    ...(extraFields ? { extraFields } : {}),
    searchText: assetSearchText(
      {
        assetTag,
        name: device.name,
        make: device.manufacturer,
        model: device.model,
        customFields: custom.values,
        extraFields,
      },
      device.serialRaw ? [device.serialRaw] : [],
    ),
    isArchived: false,
    ...(args.actorId ? { createdByUserId: args.actorId } : {}),
    createdAt: args.now,
    updatedAt: args.now,
    ...(device.manufacturer ? { make: device.manufacturer } : {}),
    ...(device.model ? { model: device.model } : {}),
  });
  if (device.serialRaw && device.serialNormalized) {
    await ctx.db.insert("assetSerials", {
      tenantId: args.companyId,
      assetId,
      serialRaw: device.serialRaw,
      serialNormalized: device.serialNormalized,
      isPrimary: true,
      source: args.candidate.source,
      createdAt: args.now,
    });
  }
  await noteAssetsCreated(ctx, args.companyId);
  return assetId;
}

/**
 * Tag for an asset created from a discovered device when nobody typed one.
 * Intune: the device name (deviceName → managedDeviceName → "model serial",
 * the same chain as the asset name), in the tag alphabet, with -2, -3… on a
 * collision. No usable Intune name, and every Datto device: the generated
 * INT-/DAT-<serial> tag as before. A tag is only chosen here, at creation;
 * a resync never changes it. See DECISIONS.md.
 */
async function defaultDiscoveryTag(
  ctx: MutationCtx,
  companyId: Id<"tenants">,
  candidate: Doc<"discoveryCandidates">,
  device: Parameters<typeof suggestAssetTag>[1],
) {
  if (candidate.source === "intune") {
    const base = intuneTagBase(candidate.displayName);
    if (base) {
      for (let suffix = 1; suffix < 50; suffix += 1) {
        const guess = canonicalAssetTag(suffixedTag(base, suffix));
        if (guess && (await isAssetTagFree(ctx, companyId, guess))) {
          return guess;
        }
      }
    }
  }
  for (let suffix = 1; suffix < 20; suffix += 1) {
    const canonical = canonicalAssetTag(suggestAssetTag(candidate.source, device, suffix));
    if (canonical && (await isAssetTagFree(ctx, companyId, canonical))) {
      return canonical;
    }
  }
  return null;
}

async function resolveLinkTarget(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  candidate: Doc<"discoveryCandidates">,
  assetId: Id<"assets"> | undefined,
  assetTag: string | undefined,
) {
  if (assetId) {
    const asset = await requireCompanyDoc(await ctx.db.get(assetId), tenantId, "Asset was not found.");
    if (asset.isArchived) {
      throw itamError("BAD_REQUEST", "Restore the asset before linking a source device.");
    }
    return asset._id;
  }
  if (assetTag?.trim()) {
    const tag = canonicalAssetTag(assetTag);
    if (!tag) {
      throw itamError("BAD_REQUEST", "Asset tags use letters, numbers, and . _ / -.");
    }
    const asset = (await findAssetByTag(ctx, tenantId, tag))?.asset;
    if (!asset || asset.isArchived) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    return asset._id;
  }
  if (candidate.proposedAssetId) {
    const asset = await requireCompanyDoc(
      await ctx.db.get(candidate.proposedAssetId),
      tenantId,
      "Asset was not found.",
    );
    if (asset.isArchived) {
      throw itamError("BAD_REQUEST", "Restore the asset before linking a source device.");
    }
    return asset._id;
  }
  throw itamError("BAD_REQUEST", "Choose an asset to link. A serial match was not unique.");
}

async function attachSerialIfFree(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  assetId: Id<"assets">,
  candidate: Doc<"discoveryCandidates">,
  now: number,
) {
  if (!candidate.serialRaw || !candidate.serialNormalized) {
    return;
  }
  const hits = await serialAssets(ctx, tenantId, candidate.serialNormalized, true);
  if (hits.some((asset) => asset._id !== assetId)) {
    return;
  }
  if (hits.some((asset) => asset._id === assetId)) {
    return;
  }
  const existing = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .take(8);
  const hasPrimary = existing.some((serial) => serial.tenantId === tenantId && serial.isPrimary);
  await ctx.db.insert("assetSerials", {
    tenantId,
    assetId,
    serialRaw: candidate.serialRaw,
    serialNormalized: candidate.serialNormalized,
    isPrimary: !hasPrimary,
    source: candidate.source,
    createdAt: now,
  });
}

async function linkSource(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  candidate: Doc<"discoveryCandidates">,
  sourceRecord: Doc<"assetSourceRecords"> | null,
  assetId: Id<"assets">,
  now: number,
) {
  if (sourceRecord?.assetId && sourceRecord.assetId !== assetId) {
    throw itamError("BAD_REQUEST", "This source device is already linked to an official asset.");
  }
  if (sourceRecord) {
    await ctx.db.patch(sourceRecord._id, { assetId, lastSeenAt: now });
    return;
  }
  await ctx.db.insert("assetSourceRecords", {
    tenantId,
    assetId,
    source: candidate.source,
    externalId: candidate.externalId,
    payloadJson: candidate.payloadJson,
    lastSeenAt: now,
    ...(candidate.absentSince ? { absentSince: candidate.absentSince } : {}),
  });
}

async function serialAssets(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  serial: string,
  includeArchived: boolean,
) {
  const serials = await ctx.db
    .query("assetSerials")
    .withIndex("by_company_and_serial", (q) => q.eq("tenantId", tenantId).eq("serialNormalized", serial))
    .take(8);
  const assets: Doc<"assets">[] = [];
  const seen = new Set<string>();
  for (const serialRow of serials) {
    if (seen.has(serialRow.assetId)) {
      continue;
    }
    seen.add(serialRow.assetId);
    const asset = await ctx.db.get(serialRow.assetId);
    if (!asset || asset.tenantId !== tenantId) {
      continue;
    }
    if (!includeArchived && asset.isArchived) {
      continue;
    }
    assets.push(asset);
  }
  return assets;
}

async function providerRows(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  provider: "intune" | "datto" | "entra",
) {
  const rows = await ctx.db
    .query("integrationConfigs")
    .withIndex("by_company_and_provider", (q) => q.eq("tenantId", tenantId).eq("provider", provider))
    .take(5);
  rows.sort((left, right) => right.updatedAt - left.updatedAt);
  return rows;
}

async function newestRow(ctx: Reader, tenantId: Id<"tenants">, provider: "intune" | "datto") {
  const rows = await ctx.db
    .query("integrationConfigs")
    .withIndex("by_company_and_provider", (q) => q.eq("tenantId", tenantId).eq("provider", provider))
    .take(5);
  rows.sort((left, right) => right.updatedAt - left.updatedAt);
  return rows[0] ?? null;
}

async function saveProvider(
  ctx: MutationCtx,
  args: {
    rows: Doc<"integrationConfigs">[];
    current: Doc<"integrationConfigs"> | null;
    tenantId: Id<"tenants">;
    provider: "intune" | "datto";
    enabled: boolean;
    settingsJson: string;
    secretEnvName: string;
    secretValue?: string;
    actorUserId: Id<"users">;
    now: number;
  },
) {
  const document = {
    tenantId: args.tenantId,
    provider: args.provider,
    enabled: args.enabled,
    settingsJson: args.settingsJson,
    secretEnvName: args.secretEnvName,
    ...(args.secretValue ? { secretValue: sealSecret(args.secretValue, "integration", args.tenantId) } : { secretValue: undefined }),
    updatedByUserId: args.actorUserId,
    updatedAt: args.now,
  };
  const configId = args.current
    ? args.current._id
    : await ctx.db.insert("integrationConfigs", document);
  if (args.current) {
    await ctx.db.patch(args.current._id, document);
  }
  for (const extra of args.rows.slice(1)) {
    await ctx.db.delete(extra._id);
  }
  return configId;
}

async function providerIsEnabled(ctx: Reader, company: Doc<"tenants">, provider: DiscoveryProvider) {
  if (provider === "network") {
    const rows = (
      await ctx.db
        .query("integrationConfigs")
        .withIndex("by_company_and_provider", (q) => q.eq("tenantId", company._id).eq("provider", "network"))
        .take(5)
    ).sort((left, right) => right.updatedAt - left.updatedAt);
    return Boolean(rows[0]?.enabled);
  }
  if (isMdmSource(provider)) {
    const row = await mdmRow(ctx, company._id, provider);
    return Boolean(row?.enabled && mdmRuntimeFromRow(provider, row));
  }
  const settings = provider === "intune" ? await publicIntune(ctx, company) : await publicDatto(ctx, company);
  return settings.enabled && !settings.problem;
}

async function resolveIntuneRuntime(ctx: Reader, company: Doc<"tenants">): Promise<IntuneRuntime | null> {
  // Intune comes with the Entra add-on (#97). Without it nothing syncs; settings stay.
  if (!(await hasEntitlement(ctx, company, "intune"))) {
    return null;
  }
  const row = await newestRow(ctx, company._id, "intune");
  if (row) {
    if (!row.enabled) {
      return null;
    }
    const described = describeIntuneRow(row);
    if (described.credentialSource === "entra") {
      const material = await loadEntraAuthMaterialForCompany(ctx, company.slug);
      if (material.status !== "ready") {
        return null;
      }
      return {
        directoryId: material.config.tenantId,
        clientId: material.config.clientId,
        clientSecret: material.config.clientSecret,
      };
    }
    return intuneRuntimeFromRow(row);
  }
  if (intuneEnvMatchesCompany(company.entraDirectoryId)) {
    return readIntuneEnv();
  }
  return null;
}

async function resolveDattoRuntime(ctx: Reader, company: Doc<"tenants">): Promise<DattoRuntime | null> {
  if (!(await hasEntitlement(ctx, company, "datto"))) {
    return null;
  }
  const row = await newestRow(ctx, company._id, "datto");
  if (row) {
    return dattoRuntimeFromRow(row);
  }
  if (dattoEnvMatchesCompany(company.slug)) {
    return readDattoEnv();
  }
  return null;
}
