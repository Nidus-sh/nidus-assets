/**
 * Fleet Hygiene & Ghost-Asset Detective.
 *
 * Runs a deterministic multi-source reconciliation across active assets,
 * external discovery records, custody assignments, open repairs, pending
 * acknowledgments, serial numbers, and the vendor directory. Works completely
 * without AI, and supports an optional BYOK AI synthesis pass
 * (`aiSettings.fleetHygiene`, zero PII) that prioritizes compliance/financial
 * risks and clusters fragmented vendor/model names.
 */
import {
  HYGIENE_FINDING_KINDS,
  computeHygieneScore,
  vendorNameKey,
  type FleetHygieneAiResult,
  type HygieneDecision,
  type HygieneFinding,
  type HygieneFindingKind,
  type HygieneSeverity,
  type HygieneSnapshot,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { resolveAiFor } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { assertUnscoped, denialFor, requireScoped } from "./lib/locationScope";
import { matchVendorInMemory } from "./lib/vendorMatch";
import { hygieneDecision } from "./validators";

type Reader = QueryCtx | MutationCtx;

const ASSET_SCAN_CAP = 2000;
const DAY_MS = 86_400_000;
const GHOST_ABSENT_DAYS = 60;
const GHOST_UNAUDITED_DAYS = 180;
const STALE_PENDING_DAYS = 14;
const STALE_REPAIR_DAYS = 30;
const STALE_ACK_DAYS = 7;

async function buildHygieneSnapshot(ctx: Reader, tenantId: Id<"tenants">, now: number): Promise<HygieneSnapshot> {
  const assets = await ctx.db
    .query("assets")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(ASSET_SCAN_CAP);

  const vendors = await ctx.db
    .query("vendors")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);

  const openRepairs = await ctx.db
    .query("maintenanceRecords")
    .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
    .take(500);

  const pendingAcks = await ctx.db
    .query("acknowledgments")
    .withIndex("by_company_user_status", (q) => q.eq("tenantId", tenantId))
    .filter((q) => q.eq(q.field("status"), "pending"))
    .take(500);

  const assetById = new Map<Id<"assets">, Doc<"assets">>();
  for (const a of assets) assetById.set(a._id, a);

  const userEmailCache = new Map<Id<"users">, string | null>();
  const personEmailCache = new Map<Id<"directoryPeople">, string | null>();

  async function holderEmailFor(asset: Doc<"assets">): Promise<string | null> {
    if (asset.assigneeId) {
      if (!userEmailCache.has(asset.assigneeId)) {
        const u = await ctx.db.get(asset.assigneeId);
        userEmailCache.set(
          asset.assigneeId,
          u && u.tenantId === tenantId ? (u.email ?? u.userPrincipalName ?? null)?.toLowerCase() ?? null : null,
        );
      }
      const email = userEmailCache.get(asset.assigneeId);
      if (email) return email;
    }
    if (asset.assigneePersonId) {
      if (!personEmailCache.has(asset.assigneePersonId)) {
        const p = await ctx.db.get(asset.assigneePersonId);
        personEmailCache.set(
          asset.assigneePersonId,
          p && p.tenantId === tenantId ? (p.mail ?? p.userPrincipalName ?? null)?.toLowerCase() ?? null : null,
        );
      }
      return personEmailCache.get(asset.assigneePersonId) ?? null;
    }
    return null;
  }

  const findings: HygieneFinding[] = [];
  const ghostAssetIds: string[] = [];
  const unlinkedVendors = new Map<string, { rawName: string; assetIds: string[]; assetTags: string[]; suggested: Doc<"vendors"> | null }>();
  const makeModels = new Map<string, Set<string>>();
  const serialToAssets = new Map<string, Array<{ id: string; tag: string }>>();
  let missingFinancialAssets: Array<{ id: string; tag: string }> = [];

  for (const asset of assets) {
    if (asset.status === "retired") continue;

    // Track models per make for taxonomy cleanup.
    if (asset.make?.trim() && asset.model?.trim()) {
      const mk = asset.make.trim();
      let set = makeModels.get(mk);
      if (!set) {
        set = new Set();
        makeModels.set(mk, set);
      }
      set.add(asset.model.trim());
    }

    // 1. Suspected ghost assets (source absent > 60d or assigned & unaudited > 180d & older than 180d).
    const absentOld =
      asset.sourceAbsentSince !== undefined && now - asset.sourceAbsentSince >= GHOST_ABSENT_DAYS * DAY_MS;
    const assignedAndUnaudited =
      asset.status === "assigned" &&
      (asset.assigneeId || asset.assigneePersonId) &&
      now - asset.createdAt >= GHOST_UNAUDITED_DAYS * DAY_MS &&
      (!asset.lastAuditedAt || now - asset.lastAuditedAt >= GHOST_UNAUDITED_DAYS * DAY_MS);

    if (absentOld) {
      ghostAssetIds.push(asset._id);
      const days = Math.floor((now - asset.sourceAbsentSince!) / DAY_MS);
      findings.push({
        id: `ghost:${asset._id}`,
        kind: "suspected_ghost",
        severity: "high",
        title: `${asset.assetTag} missing from discovery for ${days} days`,
        detail: `${asset.name} is still ${asset.status.replace("_", " ")} in Nidus but has not checked in from its linked discovery source in ${days} days.`,
        assetIds: [asset._id],
        assetTags: [asset.assetTag],
        canLaunchSelfAudit: Boolean(asset.assigneeId || asset.assigneePersonId),
      });
    } else if (assignedAndUnaudited) {
      ghostAssetIds.push(asset._id);
      findings.push({
        id: `unaudited:${asset._id}`,
        kind: "suspected_ghost",
        severity: "medium",
        title: `${asset.assetTag} has not been audited in over ${GHOST_UNAUDITED_DAYS} days`,
        detail: `${asset.name} is assigned with no physical or self-audit confirmation on record in the past ${GHOST_UNAUDITED_DAYS} days.`,
        assetIds: [asset._id],
        assetTags: [asset.assetTag],
        canLaunchSelfAudit: true,
      });
    }

    // 2. MDM vs. custody assignee mismatch (checked locally; emails never leave Convex).
    const sources = await ctx.db
      .query("assetSourceRecords")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(6);
    if (sources.length > 0) {
      const custodyEmail = await holderEmailFor(asset);
      for (const src of sources) {
        if (src.absentSince) continue;
        let upn: string | null = null;
        try {
          const parsed = JSON.parse(src.payloadJson) as { userPrincipalName?: string | null };
          upn = parsed.userPrincipalName?.trim().toLowerCase() || null;
        } catch {
          upn = null;
        }
        if (upn && custodyEmail && upn !== custodyEmail) {
          findings.push({
            id: `mismatch:${asset._id}:${src.source}`,
            kind: "assignee_mismatch",
            severity: "high",
            title: `${asset.assetTag} assignee disagrees with ${src.source.toUpperCase()}`,
            detail: `${asset.name} is assigned to one holder in Nidus, while ${src.source} reports a different primary signed-in user.`,
            assetIds: [asset._id],
            assetTags: [asset.assetTag],
            canLaunchSelfAudit: true,
          });
          break;
        }
        if (upn && !custodyEmail && asset.status === "in_stock") {
          findings.push({
            id: `mismatch-stock:${asset._id}:${src.source}`,
            kind: "assignee_mismatch",
            severity: "medium",
            title: `${asset.assetTag} marked In stock but active in ${src.source.toUpperCase()}`,
            detail: `${asset.name} is listed as in stock, yet ${src.source} sees a signed-in user on the device.`,
            assetIds: [asset._id],
            assetTags: [asset.assetTag],
            canLaunchSelfAudit: false,
          });
          break;
        }
      }
    }

    // 3. Stale pending assets (> 14 days).
    if (asset.status === "pending" && now - asset.updatedAt >= STALE_PENDING_DAYS * DAY_MS) {
      const days = Math.floor((now - asset.updatedAt) / DAY_MS);
      findings.push({
        id: `pending:${asset._id}`,
        kind: "stale_pending",
        severity: "medium",
        title: `${asset.assetTag} stuck in Pending for ${days} days`,
        detail: `${asset.name} has remained in Pending status for ${days} days without moving to In stock or Assigned.`,
        assetIds: [asset._id],
        assetTags: [asset.assetTag],
        canLaunchSelfAudit: false,
      });
    }

    // 4. Unlinked free-text vendor strings.
    if (!asset.vendorId && asset.vendor?.trim()) {
      const key = vendorNameKey(asset.vendor);
      let bucket = unlinkedVendors.get(key);
      if (!bucket) {
        bucket = {
          rawName: asset.vendor.trim(),
          assetIds: [],
          assetTags: [],
          suggested: matchVendorInMemory(vendors, asset.vendor),
        };
        unlinkedVendors.set(key, bucket);
      }
      bucket.assetIds.push(asset._id);
      bucket.assetTags.push(asset.assetTag);
    }

    // 5. Missing purchase cost or warranty on active owned assets.
    if ((asset.ownership ?? "owned") === "owned" && asset.purchaseCostMinor === undefined && asset.warrantyExpiresAt === undefined) {
      missingFinancialAssets.push({ id: asset._id, tag: asset.assetTag });
    }

    // 6. Duplicate serial detection across active assets.
    const serials = await ctx.db
      .query("assetSerials")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(5);
    for (const row of serials) {
      const list = serialToAssets.get(row.serialNormalized);
      if (list) list.push({ id: asset._id, tag: asset.assetTag });
      else serialToAssets.set(row.serialNormalized, [{ id: asset._id, tag: asset.assetTag }]);
    }
  }

  // Duplicate serials across 2+ active assets.
  for (const [serialKey, group] of serialToAssets.entries()) {
    const uniqueIds = [...new Set(group.map((g) => g.id))];
    if (uniqueIds.length < 2) continue;
    const tags = [...new Set(group.map((g) => g.tag))];
    findings.push({
      id: `dup-serial:${serialKey.slice(0, 24)}`,
      kind: "duplicate_serial",
      severity: "high",
      title: `Duplicate serial across ${tags.slice(0, 3).join(", ")}`,
      detail: `${uniqueIds.length} active assets share the same normalized serial number (${tags.join(", ")}). Review for duplicate asset records.`,
      assetIds: uniqueIds,
      assetTags: tags,
      canLaunchSelfAudit: false,
    });
  }

  // Stale open repairs (> 30d).
  for (const repair of openRepairs) {
    if (now - repair.openedAt < STALE_REPAIR_DAYS * DAY_MS) continue;
    const asset = assetById.get(repair.assetId);
    if (!asset) continue;
    const days = Math.floor((now - repair.openedAt) / DAY_MS);
    findings.push({
      id: `repair:${repair._id}`,
      kind: "stale_repair",
      severity: "medium",
      title: `${asset.assetTag} open repair for ${days} days`,
      detail: `Repair "${repair.title}" has been open for ${days} days without closing.`,
      assetIds: [asset._id],
      assetTags: [asset.assetTag],
      canLaunchSelfAudit: false,
    });
  }

  // Unacknowledged handoffs (> 7d).
  const staleAckAssets = new Map<string, { id: string; tag: string; days: number }>();
  for (const ack of pendingAcks) {
    if (now - ack.requestedAt < STALE_ACK_DAYS * DAY_MS) continue;
    const custody = await ctx.db.get(ack.custodyAssignmentId);
    if (!custody || custody.tenantId !== tenantId) continue;
    const asset = assetById.get(custody.assetId);
    if (!asset) continue;
    staleAckAssets.set(asset._id, { id: asset._id, tag: asset.assetTag, days: Math.floor((now - ack.requestedAt) / DAY_MS) });
  }
  if (staleAckAssets.size > 0) {
    const list = [...staleAckAssets.values()];
    findings.push({
      id: `stale-acks:all`,
      kind: "unacknowledged_handoff",
      severity: "medium",
      title: `${list.length} ${list.length === 1 ? "handoff" : "handoffs"} unacknowledged for ${STALE_ACK_DAYS}+ days`,
      detail: `Assigned holders have not signed custody acknowledgments for: ${list.slice(0, 6).map((x) => x.tag).join(", ")}${list.length > 6 ? ` and ${list.length - 6} more` : ""}.`,
      assetIds: list.map((x) => x.id),
      assetTags: list.map((x) => x.tag),
      canLaunchSelfAudit: true,
    });
  }

  // Unlinked vendor name buckets.
  const unlinkedVendorVariants: HygieneSnapshot["unlinkedVendorVariants"] = [];
  for (const [key, bucket] of unlinkedVendors.entries()) {
    unlinkedVendorVariants.push({
      rawName: bucket.rawName,
      count: bucket.assetIds.length,
      suggestedVendorName: bucket.suggested?.name ?? null,
    });
    findings.push({
      id: `vendor:${key.slice(0, 32)}`,
      kind: "unlinked_vendor",
      severity: "low",
      title: `"${bucket.rawName}" on ${bucket.assetIds.length} ${bucket.assetIds.length === 1 ? "asset" : "assets"} is not linked to a vendor record`,
      detail: bucket.suggested
        ? `Matches existing vendor "${bucket.suggested.name}". Link in one click to unify spend and RMA tracking.`
        : `Create or link a vendor record for "${bucket.rawName}" to consolidate reporting.`,
      assetIds: bucket.assetIds,
      assetTags: bucket.assetTags.slice(0, 10),
      rawVendorName: bucket.rawName,
      ...(bucket.suggested ? { suggestedVendorId: bucket.suggested._id, suggestedVendorName: bucket.suggested.name } : {}),
      canLaunchSelfAudit: false,
    });
  }

  // Aggregate missing financials as one crisp finding so it doesn't spam the list.
  if (missingFinancialAssets.length > 0) {
    findings.push({
      id: "missing-financials:all",
      kind: "missing_financials",
      severity: "low",
      title: `${missingFinancialAssets.length} active owned ${missingFinancialAssets.length === 1 ? "asset lacks" : "assets lack"} cost and warranty data`,
      detail: `Depreciation, hardware refresh forecasts, and budget actuals are incomplete for ${missingFinancialAssets.slice(0, 5).map((a) => a.tag).join(", ")}${missingFinancialAssets.length > 5 ? ` and ${missingFinancialAssets.length - 5} more` : ""}.`,
      assetIds: missingFinancialAssets.slice(0, 100).map((a) => a.id),
      assetTags: missingFinancialAssets.slice(0, 10).map((a) => a.tag),
      canLaunchSelfAudit: false,
    });
  }

  const sevRank: Record<HygieneSeverity, number> = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || b.assetIds.length - a.assetIds.length);

  const countsByKind = Object.fromEntries(HYGIENE_FINDING_KINDS.map((k) => [k, 0])) as Record<HygieneFindingKind, number>;
  const countsBySeverity: Record<HygieneSeverity, number> = { high: 0, medium: 0, low: 0 };
  for (const f of findings) {
    countsByKind[f.kind] += 1;
    countsBySeverity[f.severity] += 1;
  }

  const modelVariants = [...makeModels.entries()]
    .filter(([, models]) => models.size >= 2)
    .map(([make, models]) => ({ make, models: [...models].sort().slice(0, 20) }))
    .slice(0, 25);

  const uniqueGhostIds = [...new Set(ghostAssetIds)];
  return {
    generatedDay: new Date(now).toISOString().slice(0, 10),
    scannedAssets: assets.length,
    findings: findings.slice(0, 150),
    countsByKind,
    countsBySeverity,
    unlinkedVendorVariants: unlinkedVendorVariants.sort((a, b) => b.count - a.count).slice(0, 40),
    modelVariants,
    ghostAssetIds: uniqueGhostIds,
    hygieneScore: computeHygieneScore(assets.length, findings),
  };
}

export const status = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireScoped(ctx, "assets.read");
    assertUnscoped(access.scope, denialFor(access, "fleet_hygiene.view"), "Fleet hygiene");
    const tenantId = access.company._id;
    const ai = await resolveAiFor(ctx, tenantId, "fleetHygiene");
    const latest = await ctx.db
      .query("fleetHygieneRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .first();

    let snapshot: HygieneSnapshot | null = null;
    let aiResult: FleetHygieneAiResult | null = null;
    let decisions: Record<string, HygieneDecision> = {};
    if (latest) {
      try {
        snapshot = JSON.parse(latest.snapshotJson) as HygieneSnapshot;
      } catch {
        snapshot = null;
      }
      if (latest.resultJson) {
        try {
          aiResult = JSON.parse(latest.resultJson) as FleetHygieneAiResult;
        } catch {
          aiResult = null;
        }
      }
      if (latest.decisionsJson) {
        try {
          decisions = JSON.parse(latest.decisionsJson) as Record<string, HygieneDecision>;
        } catch {
          decisions = {};
        }
      }
    }

    return {
      aiEnabled: ai.enabled,
      aiDisabledReason: ai.enabled ? null : ai.reason,
      canRun: access.scope.all && access.permissions.includes("assets.write"),
      latestRun: latest
        ? {
            id: latest._id,
            status: latest.status,
            mode: latest.mode,
            readBy: latest.readBy ?? null,
            error: latest.error ?? null,
            snapshot,
            aiResult,
            decisions,
            manualNotes: latest.manualNotes ?? "",
            createdAt: latest.createdAt,
            updatedAt: latest.updatedAt,
          }
        : null,
    };
  },
});

export const start = mutation({
  args: { useAi: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "fleet_hygiene.run"), "Fleet hygiene");
    const tenantId = access.company._id;

    const recent = await ctx.db
      .query("fleetHygieneRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(5);
    if (recent.some((r) => r.requestedByUserId === access.user._id && r.status === "running")) {
      throw itamError("CONFLICT", "A fleet hygiene scan is already running.");
    }

    const ai = args.useAi ? await resolveAiFor(ctx, tenantId, "fleetHygiene") : { enabled: false as const, reason: "" };
    if (args.useAi && !ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }

    const now = Date.now();
    const snapshot = await buildHygieneSnapshot(ctx, tenantId, now);
    const runId = await ctx.db.insert("fleetHygieneRuns", {
      tenantId,
      status: ai.enabled ? "running" : "ready",
      mode: ai.enabled ? "ai" : "deterministic",
      ...(ai.enabled ? { readBy: `${ai.call.provider}:${ai.call.model}` } : {}),
      snapshotJson: JSON.stringify(snapshot),
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });

    if (ai.enabled) {
      await ctx.scheduler.runAfter(0, internal.fleetHygieneAnalyze.run, { runId });
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "fleet_hygiene.scan_started",
      entityTable: "fleetHygieneRuns",
      entityId: runId,
      afterJson: JSON.stringify({
        mode: ai.enabled ? "ai" : "deterministic",
        scannedAssets: snapshot.scannedAssets,
        findings: snapshot.findings.length,
        hygieneScore: snapshot.hygieneScore,
      }),
    });
    return { runId };
  },
});

export const setFindingDecision = mutation({
  args: {
    runId: v.id("fleetHygieneRuns"),
    findingId: v.string(),
    decision: hygieneDecision,
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "fleet_hygiene.decide"), "Fleet hygiene");
    const run = await requireCompanyDoc(await ctx.db.get(args.runId), access.company._id, "Run was not found.");
    let map: Record<string, HygieneDecision> = {};
    if (run.decisionsJson) {
      try {
        map = JSON.parse(run.decisionsJson) as Record<string, HygieneDecision>;
      } catch {
        map = {};
      }
    }
    map[args.findingId] = args.decision;
    await ctx.db.patch(run._id, { decisionsJson: JSON.stringify(map), updatedAt: Date.now() });
    return { ok: true };
  },
});

export const saveManualNotes = mutation({
  args: { runId: v.id("fleetHygieneRuns"), notes: v.string() },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "fleet_hygiene.notes"), "Fleet hygiene");
    const run = await requireCompanyDoc(await ctx.db.get(args.runId), access.company._id, "Run was not found.");
    await ctx.db.patch(run._id, { manualNotes: args.notes.trim().slice(0, 2000), updatedAt: Date.now() });
    return { ok: true };
  },
});

/** Links all assets carrying `rawVendorName` to an existing canonical vendor record in one click. */
export const linkVendorVariant = mutation({
  args: {
    rawVendorName: v.string(),
    vendorId: v.id("vendors"),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "fleet_hygiene.link_vendor"), "Fleet hygiene");
    const tenantId = access.company._id;
    const vendor = await requireCompanyDoc(await ctx.db.get(args.vendorId), tenantId, "Vendor was not found.");
    const targetKey = vendorNameKey(args.rawVendorName);
    if (!targetKey) throw itamError("BAD_REQUEST", "Provide a vendor name.");
    const assets = await ctx.db
      .query("assets")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(ASSET_SCAN_CAP);
    const now = Date.now();
    let updated = 0;
    for (const asset of assets) {
      if (!asset.vendorId && vendorNameKey(asset.vendor) === targetKey) {
        await ctx.db.patch(asset._id, { vendorId: vendor._id, vendor: vendor.name, updatedAt: now });
        updated += 1;
      }
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "fleet_hygiene.vendor_normalized",
      entityTable: "vendors",
      entityId: vendor._id,
      afterJson: JSON.stringify({ rawVendorName: args.rawVendorName, canonicalName: vendor.name, updated }),
    });
    return { updated };
  },
});

export const loadForRun = internalQuery({
  args: { runId: v.id("fleetHygieneRuns") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.status !== "running") return null;
    const company = await ctx.db.get(run.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "Company is not active.", snapshotJson: null };
    }
    const ai = await resolveAiFor(ctx, run.tenantId, "fleetHygiene");
    return {
      ai: ai.enabled ? ai.call : null,
      aiDisabledReason: ai.enabled ? null : ai.reason,
      snapshotJson: run.snapshotJson,
    };
  },
});

export const finishRun = internalMutation({
  args: {
    runId: v.id("fleetHygieneRuns"),
    resultJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return;
    await ctx.db.patch(run._id, {
      status: args.error ? "failed" : "ready",
      ...(args.resultJson ? { resultJson: args.resultJson } : {}),
      error: args.error,
      updatedAt: Date.now(),
    });
  },
});
