import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { writeAudit } from "./audit";
import { loadTenets } from "./tenets";
import { upsertTelemetryAs } from "../endpointPosture";
import { assetSearchText } from "@itam/shared";
import {
  DISCOVERY_DEVICE_CAP,
  assetFieldFlags,
  classifyOpenCandidate,
  disagreementFlags,
  normalizeDevice,
  sourcePayload,
  type DiscoveryProvider,
  type NormalizedDevice,
  type SourceDevice,
} from "./discoveryModel";

const ASSET_NAME_MAX = 120;

export type IngestStats = {
  seen: number;
  upserted: number;
  flaggedAbsent: number;
  conflicts: number;
  proposed: number;
  assetsCreated: number;
  truncated: boolean;
};

export async function ingestSourceDevices(
  ctx: MutationCtx,
  args: {
    tenantId: Id<"tenants">;
    source: DiscoveryProvider;
    devices: SourceDevice[];
    seenAt: number;
    seenAssetIds?: Set<Id<"assets">>;
    scannerId?: Id<"networkScanners">;
    defaultLocationId?: Id<"locations">;
    /** Set false for partial/incremental pushes so unseen devices are not flagged absent. */
    markMissing?: boolean;
  },
): Promise<IngestStats> {
  const company = await ctx.db.get(args.tenantId);
  if (!company) {
    throw new Error("Company was not found.");
  }
  const truncated = args.devices.length > DISCOVERY_DEVICE_CAP;
  const incoming = new Map<string, NormalizedDevice>();
  for (const device of args.devices.slice(0, DISCOVERY_DEVICE_CAP)) {
    const normalized = normalizeDevice(device);
    if (normalized) {
      incoming.set(normalized.externalId, normalized);
    }
  }

  let upserted = 0;
  let conflicts = 0;
  let proposed = 0;
  const touchedAssets = new Set<string>();

  for (const device of incoming.values()) {
    const outcome = await upsertDevice(
      ctx,
      args.tenantId,
      args.source,
      device,
      args.seenAt,
      args.scannerId,
      args.defaultLocationId,
    );
    upserted += 1;
    if (outcome.status === "conflict") {
      conflicts += 1;
    }
    if (outcome.proposed) {
      proposed += 1;
    }
    if (outcome.assetId) {
      touchedAssets.add(outcome.assetId);
      args.seenAssetIds?.add(outcome.assetId);
    }
  }

  const flaggedAbsent =
    args.markMissing === false
      ? 0
      : await flagMissing(ctx, args.tenantId, args.source, incoming, args.seenAt, touchedAssets, args.scannerId);
  for (const assetId of touchedAssets) {
    await refreshAssetAbsence(ctx, args.tenantId, assetId as Id<"assets">);
  }

  return {
    seen: incoming.size,
    upserted,
    flaggedAbsent,
    conflicts,
    proposed,
    assetsCreated: 0,
    truncated,
  };
}

async function upsertDevice(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  source: DiscoveryProvider,
  device: NormalizedDevice,
  seenAt: number,
  scannerId?: Id<"networkScanners">,
  defaultLocationId?: Id<"locations">,
) {
  const sourceRecord = await findSourceRecord(ctx, tenantId, source, device.externalId);
  if (source === "intune" && sourceRecord?.assetId) {
    await syncDiscoveredAssetName(ctx, tenantId, sourceRecord.assetId, device, seenAt);
  }
  if (
    sourceRecord?.assetId &&
    (device.operatingSystem ||
      device.encryptionState ||
      device.complianceState ||
      device.ramGb !== undefined ||
      device.storageTotalGb !== undefined ||
      device.batteryHealthPct !== undefined ||
      device.ipAddress)
  ) {
    const linkedAsset = await ctx.db.get(sourceRecord.assetId);
    if (linkedAsset && linkedAsset.tenantId === tenantId && !linkedAsset.isArchived) {
      await upsertTelemetryAs(
        ctx,
        tenantId,
        undefined,
        {
          assetId: linkedAsset._id,
          source,
          encryptionState: device.encryptionState,
          complianceState: device.complianceState,
          lastCheckInAt: device.lastCheckInAt ?? seenAt,
          osName: device.operatingSystem ?? undefined,
          ramGb: device.ramGb,
          storageTotalGb: device.storageTotalGb,
          storageFreeGb: device.storageFreeGb,
          batteryHealthPct: device.batteryHealthPct,
          ipAddress: device.ipAddress ?? undefined,
        },
        { via: "discovery" },
      );
    }
  }
  const matches = device.serialNormalized
    ? await activeAssetsForSerial(ctx, tenantId, device.serialNormalized)
    : [];
  const peers = await peerDevices(ctx, tenantId, source, device);
  const disagree = disagreementFlags(
    device,
    peers.map((peer) => ({
      source: peer.source,
      name: peer.displayName ?? "Unnamed device",
      manufacturer: peer.manufacturer ?? null,
      model: peer.model ?? null,
    })),
    source,
  );
  const assetFlags = matches.length === 1 ? assetFieldFlags(device, matches[0] ?? null) : [];
  const classified = classifyOpenCandidate({
    serial: device.serialNormalized,
    matchCount: matches.length,
    disagreement: disagree.length > 0,
    assetFieldMismatch: assetFlags.length > 0,
  });
  const flags = [...classified.flags, ...disagree, ...assetFlags];
  const proposedAsset = classified.propose ? matches[0] : undefined;

  const existing = await findCandidate(ctx, tenantId, source, device.externalId);
  const locked = existing && (existing.status === "approved" || existing.status === "ignored");
  const status = locked ? existing.status : classified.status;
  const proposedAssetId = locked ? existing.proposedAssetId : proposedAsset?._id;
  const payloadJson = sourcePayload(source, device);
  const patch = {
    serialNormalized: device.serialNormalized ?? undefined,
    serialRaw: device.serialRaw ?? undefined,
    displayName: device.name,
    manufacturer: device.manufacturer ?? undefined,
    model: device.model ?? undefined,
    proposedAssetId,
    status,
    conflictFlags: flags,
    payloadJson,
    lastSeenAt: seenAt,
    absentSince: undefined,
    ...(scannerId ? { scannerId } : {}),
    ...(defaultLocationId ? { defaultLocationId } : {}),
  };
  if (existing) {
    await ctx.db.patch(existing._id, patch);
  } else {
    await ctx.db.insert("discoveryCandidates", {
      tenantId,
      source,
      externalId: device.externalId,
      ...patch,
      firstSeenAt: seenAt,
    });
  }

  if (sourceRecord) {
    await ctx.db.patch(sourceRecord._id, {
      payloadJson,
      lastSeenAt: seenAt,
      absentSince: undefined,
      ...(scannerId ? { scannerId } : {}),
    });
  } else {
    await ctx.db.insert("assetSourceRecords", {
      tenantId,
      source,
      externalId: device.externalId,
      ...(scannerId ? { scannerId } : {}),
      payloadJson,
      lastSeenAt: seenAt,
    });
  }

  if (!locked) {
    await refreshPeerFlags(ctx, peers, device, source);
  }

  return {
    status,
    proposed: Boolean(proposedAssetId) && !locked,
    assetId: sourceRecord?.assetId,
  };
}

/**
 * Keep an Intune-created asset's name in step with the Intune device name,
 * but only while nobody has renamed it: the asset is renamed when its name
 * still equals `discoveryName` (what discovery set). A person's edit, an
 * asset made by hand, or a linked pre-existing asset (no `discoveryName`)
 * is left alone; the candidate's asset_field:name flag shows the difference.
 * A model/serial fallback name never replaces a name.
 */
async function syncDiscoveredAssetName(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  assetId: Id<"assets">,
  device: NormalizedDevice,
  seenAt: number,
) {
  if (device.nameFromDevice === false) {
    return "fallback" as const;
  }
  const asset = await ctx.db.get(assetId);
  if (!asset || asset.tenantId !== tenantId || asset.isArchived) {
    return "missing" as const;
  }
  const nextName = device.name.slice(0, ASSET_NAME_MAX).trim();
  if (!nextName || asset.discoveryName === undefined || asset.name === nextName) {
    return "unchanged" as const;
  }
  if (asset.name !== asset.discoveryName) {
    return "edited" as const;
  }
  const serials = await ctx.db
    .query("assetSerials")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(20);
  await ctx.db.patch(asset._id, {
    name: nextName,
    discoveryName: nextName,
    searchText: assetSearchText(
      { ...asset, name: nextName },
      serials.map((serial) => serial.serialRaw),
    ),
    updatedAt: seenAt,
  });
  await writeAudit(ctx, {
    tenantId,
    action: "discovery.asset_renamed",
    entityTable: "assets",
    entityId: asset._id,
    beforeJson: JSON.stringify({ name: asset.name }),
    afterJson: JSON.stringify({ name: nextName }),
    metadataJson: JSON.stringify({ source: "intune" }),
  });
  return "renamed" as const;
}

async function refreshPeerFlags(
  ctx: MutationCtx,
  peers: Array<Doc<"discoveryCandidates">>,
  device: NormalizedDevice,
  source: DiscoveryProvider,
) {
  for (const peer of peers) {
    if (peer.status === "approved" || peer.status === "ignored") {
      continue;
    }
    const peerDevice: NormalizedDevice = {
      externalId: peer.externalId,
      name: peer.displayName ?? "Unnamed device",
      serialRaw: peer.serialRaw ?? null,
      serialNormalized: peer.serialNormalized ?? null,
      manufacturer: peer.manufacturer ?? null,
      model: peer.model ?? null,
      operatingSystem: null,
      userPrincipalName: null,
    };
    const otherPeers = [
      { ...device, source },
      ...peers
        .filter((other) => other._id !== peer._id)
        .map((other) => ({
          source: other.source,
          name: other.displayName ?? "Unnamed device",
          manufacturer: other.manufacturer ?? null,
          model: other.model ?? null,
        })),
    ];
    const disagree = disagreementFlags(peerDevice, otherPeers, peer.source);
    const nextFlags = [
      ...peer.conflictFlags.filter((flag) => !flag.startsWith("disagree:") && flag !== "precedence:intune"),
      ...disagree,
    ];
    const status =
      nextFlags.some((flag) => flag.startsWith("disagree:") || flag === "serial_ambiguous" || flag.startsWith("asset_field:"))
        ? "conflict"
        : peer.status === "conflict"
          ? "pending"
          : peer.status;
    await ctx.db.patch(peer._id, { conflictFlags: nextFlags, status });
  }
}

async function flagMissing(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  source: DiscoveryProvider,
  incoming: Map<string, NormalizedDevice>,
  seenAt: number,
  touchedAssets: Set<string>,
  scannerId?: Id<"networkScanners">,
) {
  let flagged = 0;
  const candidates = await ctx.db
    .query("discoveryCandidates")
    .withIndex("by_company_source_external", (q) => q.eq("tenantId", tenantId).eq("source", source))
    .take(DISCOVERY_DEVICE_CAP);
  for (const candidate of candidates) {
    if (scannerId && candidate.scannerId !== scannerId) {
      continue;
    }
    if (incoming.has(candidate.externalId) || candidate.absentSince) {
      continue;
    }
    await ctx.db.patch(candidate._id, { absentSince: seenAt });
    flagged += 1;
  }
  const records = await ctx.db
    .query("assetSourceRecords")
    .withIndex("by_company_source_external", (q) => q.eq("tenantId", tenantId).eq("source", source))
    .take(DISCOVERY_DEVICE_CAP);
  for (const record of records) {
    if (scannerId && record.scannerId !== scannerId) {
      continue;
    }
    if (incoming.has(record.externalId)) {
      if (record.assetId) {
        touchedAssets.add(record.assetId);
      }
      continue;
    }
    if (!record.absentSince) {
      await ctx.db.patch(record._id, { absentSince: seenAt });
      flagged += 1;
    }
    if (record.assetId) {
      touchedAssets.add(record.assetId);
    }
  }
  return flagged;
}

export async function refreshAssetAbsence(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  assetId: Id<"assets">,
) {
  const asset = await ctx.db.get(assetId);
  if (!asset || asset.tenantId !== tenantId) {
    return;
  }
  const records = await ctx.db
    .query("assetSourceRecords")
    .withIndex("by_asset", (q) => q.eq("assetId", assetId))
    .take(10);
  const mine = records.filter((record) => record.tenantId === tenantId);
  const previousStatus = asset.status;
  const previousArchived = asset.isArchived;
  const allAbsent = mine.length > 0 && mine.every((record) => record.absentSince !== undefined);
  const tenets = await loadTenets(ctx, tenantId);
  if (allAbsent && !tenets.discovery.neverAutoRetireOnAbsence && !asset.assigneeId && asset.status !== "assigned") {
    const since = Math.max(...mine.map((record) => record.absentSince ?? 0));
    await ctx.db.patch(asset._id, {
      sourceAbsentSince: since,
      status: "retired",
      isArchived: true,
      archivedAt: asset.archivedAt ?? since,
      updatedAt: since,
    });
    await writeAudit(ctx, {
      tenantId,
      action: "discovery.absence_retired",
      entityTable: "assets",
      entityId: asset._id,
      beforeJson: JSON.stringify({ status: previousStatus, isArchived: previousArchived }),
      afterJson: JSON.stringify({ status: "retired", isArchived: true, sourceAbsentSince: since }),
    });
    return;
  }
  if (mine.length === 0 || mine.some((record) => record.absentSince === undefined)) {
    if (asset.sourceAbsentSince !== undefined) {
      await ctx.db.patch(asset._id, { sourceAbsentSince: undefined });
    }
  } else {
    const since = Math.max(...mine.map((record) => record.absentSince ?? 0));
    if (asset.sourceAbsentSince !== since) {
      await ctx.db.patch(asset._id, { sourceAbsentSince: since });
    }
  }
  const after = await ctx.db.get(asset._id);
  if (!after || after.status !== previousStatus || after.isArchived !== previousArchived) {
    throw new Error("Source absence changed official asset state.");
  }
}

async function activeAssetsForSerial(ctx: MutationCtx, tenantId: Id<"tenants">, serial: string) {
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
    if (asset && asset.tenantId === tenantId && !asset.isArchived) {
      assets.push(asset);
    }
  }
  return assets;
}

async function peerDevices(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  source: DiscoveryProvider,
  device: NormalizedDevice,
) {
  if (!device.serialNormalized) {
    return [];
  }
  const rows = await ctx.db
    .query("discoveryCandidates")
    .withIndex("by_company_and_serial", (q) =>
      q.eq("tenantId", tenantId).eq("serialNormalized", device.serialNormalized ?? undefined),
    )
    .take(8);
  return rows.filter(
    (row) => row.source !== source && row.externalId !== device.externalId,
  ) as Array<Doc<"discoveryCandidates"> & { source: DiscoveryProvider }>;
}

async function findCandidate(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  source: DiscoveryProvider,
  externalId: string,
) {
  const rows = await ctx.db
    .query("discoveryCandidates")
    .withIndex("by_company_source_external", (q) =>
      q.eq("tenantId", tenantId).eq("source", source).eq("externalId", externalId),
    )
    .take(1);
  return rows[0] ?? null;
}

type ReadDb = {
  get: MutationCtx["db"]["get"];
  query: MutationCtx["db"]["query"];
};

async function findSourceRecord(
  ctx: { db: ReadDb },
  tenantId: Id<"tenants">,
  source: DiscoveryProvider,
  externalId: string,
) {
  const rows = await ctx.db
    .query("assetSourceRecords")
    .withIndex("by_company_source_external", (q) =>
      q.eq("tenantId", tenantId).eq("source", source).eq("externalId", externalId),
    )
    .take(1);
  return rows[0] ?? null;
}

export async function sourceRecordForCandidate(
  ctx: { db: ReadDb },
  candidate: Doc<"discoveryCandidates">,
) {
  return await findSourceRecord(ctx, candidate.tenantId, candidate.source, candidate.externalId);
}
