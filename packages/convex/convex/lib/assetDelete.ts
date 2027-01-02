import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { bumpContractAssetCount, bumpSeatsUsed } from "./childCounts";
import { DISCOVERY_DEVICE_CAP } from "./discoveryModel";
import { deleteStoredFile } from "./files";

/**
 * Upper bound per dependent table. An asset with more history than this is
 * not deleted in one mutation; the caller gets a clear error and can archive.
 */
export const ASSET_DELETE_ROW_CAP = 400;

export type AssetDeleteCounts = {
  serials: number;
  photos: number;
  transfers: number;
  assignments: number;
  scheduledCheckouts: number;
  acknowledgments: number;
  ticketLinks: number;
  reliabilityReviews: number;
  sourceRecordsUnlinked: number;
  discoveryReturned: number;
  invoiceLinks: number;
  licenseSeats: number;
  contractLinks: number;
  maintenance: number;
  rmas: number;
  disposals: number;
  loans: number;
  loanerEntries: number;
  projectLinks: number;
  vehiclesUnlinked: number;
};

type Released = {
  candidateId: Id<"discoveryCandidates">;
  source: string;
  externalId: string;
  status: Doc<"discoveryCandidates">["status"];
  absent: boolean;
};

class TooMuchHistory extends Error {}

async function capped<T>(rows: Promise<T[]>): Promise<T[]> {
  const list = await rows;
  if (list.length > ASSET_DELETE_ROW_CAP) {
    throw new TooMuchHistory();
  }
  return list;
}

export function isTooMuchHistory(error: unknown) {
  return error instanceof TooMuchHistory;
}

const REVIEW_FLAGS = (flag: string) =>
  flag === "serial_ambiguous" || flag.startsWith("disagree:") || flag.startsWith("asset_field:");

/**
 * Hard-delete one asset and the rows that only exist for it. Ledger-style
 * history owned by another record (count lines, discrepancies, the audit
 * log, discovery approvals) keeps its asset id as a historical reference;
 * their readers already treat a missing asset as null.
 *
 * Discovery: every source record linked to the asset is unlinked, and every
 * candidate that was approved into, or proposed for, the asset returns to
 * review with `requiresReview` so auto-approve cannot recreate it.
 */
export async function deleteAssetCascade(ctx: MutationCtx, asset: Doc<"assets">, now: number) {
  const tenantId = asset.tenantId;
  const counts: AssetDeleteCounts = {
    serials: 0,
    photos: 0,
    transfers: 0,
    assignments: 0,
    scheduledCheckouts: 0,
    acknowledgments: 0,
    ticketLinks: 0,
    reliabilityReviews: 0,
    sourceRecordsUnlinked: 0,
    discoveryReturned: 0,
    invoiceLinks: 0,
    licenseSeats: 0,
    contractLinks: 0,
    maintenance: 0,
    rmas: 0,
    disposals: 0,
    loans: 0,
    loanerEntries: 0,
    projectLinks: 0,
    vehiclesUnlinked: 0,
  };

  const serials = await capped(
    ctx.db.query("assetSerials").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(ASSET_DELETE_ROW_CAP + 1),
  );
  const attachments = await capped(
    ctx.db
      .query("attachments")
      .withIndex("by_company_and_owner", (q) =>
        q.eq("tenantId", tenantId).eq("ownerTable", "assets").eq("ownerId", asset._id),
      )
      .take(ASSET_DELETE_ROW_CAP + 1),
  );
  const transfers = await capped(
    ctx.db.query("assetTransfers").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(ASSET_DELETE_ROW_CAP + 1),
  );
  const assignments = await capped(
    ctx.db
      .query("custodyAssignments")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(ASSET_DELETE_ROW_CAP + 1),
  );
  const scheduledCheckouts = await capped(
    ctx.db
      .query("scheduledCheckouts")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(ASSET_DELETE_ROW_CAP + 1),
  );
  const ticketLinks = await capped(
    ctx.db.query("ticketAssetLinks").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(ASSET_DELETE_ROW_CAP + 1),
  );
  const reviews = await capped(
    ctx.db
      .query("reliabilityReviews")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(ASSET_DELETE_ROW_CAP + 1),
  );
  const sourceRecords = await capped(
    ctx.db
      .query("assetSourceRecords")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(ASSET_DELETE_ROW_CAP + 1),
  );

  const tagAliases = await capped(
    ctx.db.query("assetTagAliases").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(ASSET_DELETE_ROW_CAP + 1),
  );
  const invoiceLinks = await capped(
    ctx.db
      .query("invoiceAssetLinks")
      .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id))
      .take(ASSET_DELETE_ROW_CAP + 1),
  );

  // Optional modules. Each row here only exists for this asset.
  const licenseSeats = await capped(
    ctx.db
      .query("licenseSeats")
      .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id))
      .take(ASSET_DELETE_ROW_CAP + 1),
  );
  const contractLinks = await capped(
    ctx.db
      .query("contractAssets")
      .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id))
      .take(ASSET_DELETE_ROW_CAP + 1),
  );
  const maintenance = await capped(
    ctx.db.query("maintenanceRecords").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(ASSET_DELETE_ROW_CAP + 1),
  );
  const rmas = await capped(
    ctx.db.query("rmaClaims").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(ASSET_DELETE_ROW_CAP + 1),
  );
  const disposals = await capped(
    ctx.db.query("assetDisposals").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(ASSET_DELETE_ROW_CAP + 1),
  );
  const loans = await capped(
    ctx.db.query("loans").withIndex("by_asset_and_start", (q) => q.eq("assetId", asset._id)).take(ASSET_DELETE_ROW_CAP + 1),
  );
  const loanerEntries = await capped(
    ctx.db.query("loanerAssets").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(ASSET_DELETE_ROW_CAP + 1),
  );
  const projectLinks = await capped(
    ctx.db
      .query("projectLinks")
      .withIndex("by_company_kind_target", (q) => q.eq("tenantId", tenantId).eq("kind", "asset").eq("targetId", asset._id))
      .take(ASSET_DELETE_ROW_CAP + 1),
  );
  const vehicles = await capped(
    ctx.db
      .query("vehicles")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId))
      .filter((q) => q.eq(q.field("assetId"), asset._id))
      .take(ASSET_DELETE_ROW_CAP + 1),
  );

  const mine = <T extends { tenantId: Id<"tenants"> }>(rows: T[]) => rows.filter((row) => row.tenantId === tenantId);

  // Old tags are released with the asset so a new asset may use them.
  for (const alias of mine(tagAliases)) {
    await ctx.db.delete(alias._id);
  }
  for (const serial of mine(serials)) {
    await ctx.db.delete(serial._id);
    counts.serials += 1;
  }
  for (const attachment of mine(attachments)) {
    // A storage file that is already gone must not block the delete.
    await deleteStoredFile(ctx, attachment);
    await ctx.db.delete(attachment._id);
    counts.photos += 1;
  }
  for (const transfer of mine(transfers)) {
    await ctx.db.delete(transfer._id);
    counts.transfers += 1;
  }
  for (const assignment of mine(assignments)) {
    const acks = await capped(
      ctx.db
        .query("acknowledgments")
        .withIndex("by_assignment", (q) => q.eq("custodyAssignmentId", assignment._id))
        .take(ASSET_DELETE_ROW_CAP + 1),
    );
    for (const ack of mine(acks)) {
      await ctx.db.delete(ack._id);
      counts.acknowledgments += 1;
    }
    await ctx.db.delete(assignment._id);
    counts.assignments += 1;
  }
  for (const scheduled of mine(scheduledCheckouts)) {
    await ctx.db.delete(scheduled._id);
    counts.scheduledCheckouts += 1;
  }
  for (const link of mine(ticketLinks)) {
    await ctx.db.delete(link._id);
    counts.ticketLinks += 1;
  }
  for (const link of mine(invoiceLinks)) {
    await ctx.db.delete(link._id);
    counts.invoiceLinks += 1;
  }
  for (const review of mine(reviews)) {
    await ctx.db.delete(review._id);
    counts.reliabilityReviews += 1;
  }

  for (const seat of mine(licenseSeats)) {
    await ctx.db.delete(seat._id);
    await bumpSeatsUsed(ctx, seat.licenseId, -1);
    counts.licenseSeats += 1;
  }
  for (const link of mine(contractLinks)) {
    await ctx.db.delete(link._id);
    await bumpContractAssetCount(ctx, link.contractId, -1);
    counts.contractLinks += 1;
  }
  for (const record of mine(maintenance)) {
    await ctx.db.delete(record._id);
    counts.maintenance += 1;
  }
  for (const rma of mine(rmas)) {
    await ctx.db.delete(rma._id);
    counts.rmas += 1;
  }
  for (const disposal of mine(disposals)) {
    if (disposal.certificateFileKey) {
      await deleteStoredFile(ctx, { fileKey: disposal.certificateFileKey });
    }
    await ctx.db.delete(disposal._id);
    counts.disposals += 1;
  }
  for (const loan of mine(loans)) {
    await ctx.db.delete(loan._id);
    counts.loans += 1;
  }
  for (const entry of mine(loanerEntries)) {
    await ctx.db.delete(entry._id);
    counts.loanerEntries += 1;
  }
  for (const link of mine(projectLinks)) {
    await ctx.db.delete(link._id);
    counts.projectLinks += 1;
  }
  // A vehicle outlives its asset record; only the link goes.
  for (const vehicle of mine(vehicles)) {
    await ctx.db.patch(vehicle._id, { assetId: undefined });
    counts.vehiclesUnlinked += 1;
  }

  // Clean up asset relationships, installed component assignments, and asset-scoped PM schedules.
  const outRelations = await ctx.db
    .query("assetRelations")
    .withIndex("by_source", (q) => q.eq("sourceAssetId", asset._id))
    .take(ASSET_DELETE_ROW_CAP);
  const inRelations = await ctx.db
    .query("assetRelations")
    .withIndex("by_target", (q) => q.eq("targetAssetId", asset._id))
    .take(ASSET_DELETE_ROW_CAP);
  for (const rel of [...outRelations, ...inRelations]) {
    if (rel.tenantId === tenantId) await ctx.db.delete(rel._id);
  }
  const compAssigns = await ctx.db
    .query("componentAssignments")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(ASSET_DELETE_ROW_CAP);
  for (const assign of compAssigns) {
    if (assign.tenantId !== tenantId) continue;
    if (assign.removedAt === undefined) {
      const comp = await ctx.db.get(assign.componentId);
      if (comp && comp.tenantId === tenantId) {
        await ctx.db.patch(comp._id, {
          availableQty: Math.min(comp.totalQty, comp.availableQty + assign.quantity),
          updatedAt: now,
        });
      }
    }
    await ctx.db.delete(assign._id);
  }
  const pmSchedules = await ctx.db
    .query("maintenanceSchedules")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(ASSET_DELETE_ROW_CAP);
  for (const sched of pmSchedules) {
    if (sched.tenantId === tenantId) await ctx.db.delete(sched._id);
  }
  const telemetryRows = await ctx.db
    .query("assetTelemetry")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(ASSET_DELETE_ROW_CAP);
  for (const row of telemetryRows) {
    if (row.tenantId === tenantId) await ctx.db.delete(row._id);
  }
  const installedSwRows = await ctx.db
    .query("assetInstalledSoftware")
    .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
    .take(ASSET_DELETE_ROW_CAP);
  for (const row of installedSwRows) {
    if (row.tenantId === tenantId) await ctx.db.delete(row._id);
  }

  const released = await releaseDiscovery(ctx, asset, mine(sourceRecords), now);
  counts.sourceRecordsUnlinked = mine(sourceRecords).length;
  counts.discoveryReturned = released.length;

  await ctx.db.delete(asset._id);
  return { counts, released };
}

async function releaseDiscovery(
  ctx: MutationCtx,
  asset: Doc<"assets">,
  sourceRecords: Array<Doc<"assetSourceRecords">>,
  now: number,
): Promise<Released[]> {
  const tenantId = asset.tenantId;
  const linkedKeys = new Set<string>();
  for (const record of sourceRecords) {
    linkedKeys.add(`${record.source}:${record.externalId}`);
    await ctx.db.patch(record._id, { assetId: undefined });
  }
  const candidates = await ctx.db
    .query("discoveryCandidates")
    .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId))
    .take(DISCOVERY_DEVICE_CAP * 4);
  const released: Released[] = [];
  for (const candidate of candidates) {
    const linked = linkedKeys.has(`${candidate.source}:${candidate.externalId}`);
    const proposed = candidate.proposedAssetId === asset._id;
    if (!linked && !proposed) {
      continue;
    }
    const conflictFlags = candidate.conflictFlags.filter((flag) => !flag.startsWith("asset_field:"));
    if (candidate.status === "ignored" && !linked) {
      // A person ignored this device. Only drop the dead proposal.
      await ctx.db.patch(candidate._id, { proposedAssetId: undefined, conflictFlags });
      continue;
    }
    const status = conflictFlags.some(REVIEW_FLAGS) ? "conflict" : "pending";
    await ctx.db.patch(candidate._id, {
      status,
      proposedAssetId: undefined,
      conflictFlags,
      requiresReview: true,
      assetDeletedAt: now,
    });
    released.push({
      candidateId: candidate._id,
      source: candidate.source,
      externalId: candidate.externalId,
      status,
      absent: candidate.absentSince !== undefined,
    });
  }
  return released;
}
