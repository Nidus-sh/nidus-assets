/**
 * Contracts (module `contracts`): support, maintenance, lease, extended
 * warranty and service agreements, and the assets each one covers. Renewal
 * alerts come from the `renewals_due` alert rule (lib/alertEval.ts), so they
 * follow the company's alert settings and channels.
 *
 * Read needs `assets.read`, changes need `assets.write`.
 */
import {
  CONTRACT_COVERAGE_MAX,
  CONTRACT_NOTICE_MAX_DAYS,
  LICENSE_NAME_MAX,
  NOTES_MAX,
  annualCostMinor,
  contractDecisionDay,
  contractState,
  daysUntil,
  isDay,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { writeAudit } from "./lib/audit";
import { bumpContractAssetCount, contractAssetCount, countContractAssets } from "./lib/childCounts";
import { itamError } from "./lib/errors";
import { requireFeature } from "./lib/features";
import { storedFileUrl } from "./lib/files";
import { assertUnscoped, denialFor, inScope } from "./lib/locationScope";
import { resolveVendorRef } from "./lib/vendorMatch";

type Reader = QueryCtx | MutationCtx;

const LIST_CAP = 1000;
const COVERED_CAP = 2000;
const ADD_CAP = 200;

const contractKind = v.union(
  v.literal("support"),
  v.literal("maintenance"),
  v.literal("lease"),
  v.literal("warranty"),
  v.literal("service"),
  v.literal("other"),
);
const billing = v.union(v.literal("monthly"), v.literal("yearly"), v.literal("one_time"));

function today() {
  return new Date().toISOString().slice(0, 10);
}

function cleanText(value: string | undefined, max: number) {
  const text = value?.trim();
  return text ? text.slice(0, max) : undefined;
}

async function loadContract(ctx: Reader, tenantId: Id<"tenants">, contractId: Id<"contracts">) {
  const contract = await ctx.db.get(contractId);
  if (!contract || contract.tenantId !== tenantId) throw itamError("NOT_FOUND", "Contract was not found.");
  return contract;
}

async function coveredRows(ctx: Reader, contractId: Id<"contracts">) {
  return await ctx.db
    .query("contractAssets")
    .withIndex("by_contract", (q) => q.eq("contractId", contractId))
    .take(COVERED_CAP);
}

function summary(contract: Doc<"contracts">, covered: number, day: string) {
  const decisionDay = contract.endDay ? contractDecisionDay(contract.endDay, contract.noticeDays) : null;
  return {
    id: contract._id,
    name: contract.name,
    vendor: contract.vendor ?? null,
    vendorId: contract.vendorId ?? null,
    kind: contract.kind,
    reference: contract.reference ?? null,
    startDay: contract.startDay ?? null,
    endDay: contract.endDay ?? null,
    noticeDays: contract.noticeDays ?? null,
    decisionDay,
    daysToDecision: decisionDay ? daysUntil(decisionDay, day) : null,
    state: contractState(contract, day),
    autoRenews: contract.autoRenews,
    costMinor: contract.costMinor ?? null,
    currency: contract.currency ?? null,
    billing: contract.billing ?? null,
    annualCostMinor: annualCostMinor(contract.costMinor, contract.billing),
    coveredAssets: covered,
    isArchived: contract.isArchived,
  };
}

export const list = query({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "contracts", "assets.read");
    const tenantId = access.company._id;
    const rows = await ctx.db
      .query("contracts")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(LIST_CAP);
    if (args.includeArchived) {
      rows.push(
        ...(await ctx.db
          .query("contracts")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
          .take(LIST_CAP)),
      );
    }
    const day = today();
    const contracts = [];
    for (const row of rows) contracts.push(summary(row, await contractAssetCount(ctx, row), day));
    contracts.sort((left, right) => (left.decisionDay ?? "9999").localeCompare(right.decisionDay ?? "9999") || left.name.localeCompare(right.name));
    const active = contracts.filter((contract) => !contract.isArchived);
    return {
      contracts,
      totals: {
        count: active.length,
        decideSoon: active.filter((contract) => contract.state === "decide_soon" || contract.state === "decision_passed").length,
        ended: active.filter((contract) => contract.state === "ended").length,
      },
      canManage: access.scope.all && access.permissions.includes("assets.write"),
    };
  },
});

export const get = query({
  args: { contractId: v.id("contracts") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "contracts", "assets.read");
    const tenantId = access.company._id;
    const contract = await loadContract(ctx, tenantId, args.contractId);
    const rows = await coveredRows(ctx, contract._id);
    const assets = [];
    for (const row of rows) {
      const asset = await ctx.db.get(row.assetId);
      // Assets outside the viewer's location scope are left out.
      if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) continue;
      assets.push({
        linkId: row._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        status: asset.status,
        isArchived: asset.isArchived,
      });
    }
    assets.sort((left, right) => left.assetTag.localeCompare(right.assetTag));
    const owner = contract.ownerUserId ? await ctx.db.get(contract.ownerUserId) : null;
    const canSeeDocument = access.scope.all;
    const documentUrl =
      canSeeDocument && contract.documentFileKey
        ? await storedFileUrl(ctx, { fileKey: contract.documentFileKey })
        : null;
    return {
      contract: {
        ...summary(contract, assets.length, today()),
        ownerUserId: owner && owner.tenantId === tenantId ? owner._id : null,
        ownerName: owner && owner.tenantId === tenantId ? owner.displayName : null,
        coverage: contract.coverage ?? null,
        documentFileName: canSeeDocument ? (contract.documentFileName ?? null) : null,
        documentUrl,
        notes: contract.notes ?? null,
      },
      assets,
      canManage: access.scope.all && access.permissions.includes("assets.write"),
    };
  },
});

/** Contracts covering one asset, for its record page. Empty when the module is off. */
export const forAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "contracts", "assets.read").catch(() => null);
    if (!access) return { contracts: [] };
    const tenantId = access.company._id;
    // Location scope (#66): nothing for an asset outside the caller's locations.
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) return { contracts: [] };
    const links = await ctx.db
      .query("contractAssets")
      .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", args.assetId))
      .take(100);
    const day = today();
    const contracts = [];
    for (const link of links) {
      const contract = await ctx.db.get(link.contractId);
      if (contract && contract.tenantId === tenantId && !contract.isArchived) contracts.push(summary(contract, 0, day));
    }
    return { contracts };
  },
});

const contractFields = {
  name: v.string(),
  vendor: v.optional(v.string()),
  vendorId: v.optional(v.union(v.id("vendors"), v.null())),
  kind: contractKind,
  reference: v.optional(v.string()),
  startDay: v.optional(v.string()),
  endDay: v.optional(v.string()),
  noticeDays: v.optional(v.number()),
  autoRenews: v.boolean(),
  costMinor: v.optional(v.number()),
  currency: v.optional(v.string()),
  billing: v.optional(billing),
  ownerUserId: v.optional(v.id("users")),
  coverage: v.optional(v.string()),
  notes: v.optional(v.string()),
  extractionId: v.optional(v.id("contractExtractions")),
};

type ContractInput = {
  name: string;
  vendor?: string;
  vendorId?: Id<"vendors"> | null;
  kind: Doc<"contracts">["kind"];
  reference?: string;
  startDay?: string;
  endDay?: string;
  noticeDays?: number;
  autoRenews: boolean;
  costMinor?: number;
  currency?: string;
  billing?: Doc<"contracts">["billing"];
  ownerUserId?: Id<"users">;
  coverage?: string;
  notes?: string;
  extractionId?: Id<"contractExtractions">;
};

async function cleanContract(ctx: Reader, tenantId: Id<"tenants">, input: ContractInput) {
  const name = cleanText(input.name, LICENSE_NAME_MAX);
  if (!name) throw itamError("BAD_REQUEST", "Give the contract a name.");
  for (const [label, day] of [
    ["Start", input.startDay],
    ["End", input.endDay],
  ] as const) {
    if (day && !isDay(day)) throw itamError("BAD_REQUEST", `${label} date must be a date.`);
  }
  if (input.startDay && input.endDay && input.endDay < input.startDay) {
    throw itamError("BAD_REQUEST", "The end date is before the start date.");
  }
  if (
    input.noticeDays !== undefined &&
    (!Number.isInteger(input.noticeDays) || input.noticeDays < 0 || input.noticeDays > CONTRACT_NOTICE_MAX_DAYS)
  ) {
    throw itamError("BAD_REQUEST", `Notice must be 0 to ${CONTRACT_NOTICE_MAX_DAYS} days.`);
  }
  if (input.costMinor !== undefined && (!Number.isInteger(input.costMinor) || input.costMinor < 0)) {
    throw itamError("BAD_REQUEST", "Cost must be zero or more.");
  }
  const currency = cleanText(input.currency, 3)?.toUpperCase();
  if (input.costMinor !== undefined && (!currency || !/^[A-Z]{3}$/.test(currency))) {
    throw itamError("BAD_REQUEST", "Choose a currency for the cost.");
  }
  if (input.ownerUserId) {
    const owner = await ctx.db.get(input.ownerUserId);
    if (!owner || owner.tenantId !== tenantId) throw itamError("NOT_FOUND", "That owner is not in this company.");
  }
  const resolvedVendor = await resolveVendorRef(ctx, tenantId, {
    vendorId: input.vendorId === null ? undefined : input.vendorId,
    vendor: input.vendor,
  });
  return {
    name,
    vendor: cleanText(resolvedVendor.vendor, LICENSE_NAME_MAX),
    vendorId: resolvedVendor.vendorId,
    kind: input.kind,
    reference: cleanText(input.reference, 120),
    startDay: input.startDay || undefined,
    endDay: input.endDay || undefined,
    noticeDays: input.noticeDays,
    autoRenews: input.autoRenews,
    costMinor: input.costMinor,
    currency: input.costMinor !== undefined ? currency : undefined,
    billing: input.billing,
    ownerUserId: input.ownerUserId,
    coverage: cleanText(input.coverage, CONTRACT_COVERAGE_MAX),
    notes: cleanText(input.notes, NOTES_MAX),
  };
}

async function resolveExtractionForApply(
  ctx: MutationCtx,
  access: Awaited<ReturnType<typeof requireFeature>>,
  extractionId: Id<"contractExtractions"> | undefined,
  targetContractId?: Id<"contracts">,
) {
  if (!extractionId) return null;
  assertUnscoped(access.scope, denialFor(access, "contract.apply_read"), "Applying a contract PDF read");
  const extraction = await ctx.db.get(extractionId);
  if (!extraction || extraction.tenantId !== access.company._id) {
    throw itamError("NOT_FOUND", "Contract PDF read was not found.");
  }
  if (
    extraction.status === "applied" &&
    extraction.appliedContractId &&
    extraction.appliedContractId !== targetContractId
  ) {
    throw itamError("BAD_REQUEST", "That contract PDF read was already applied to another contract.");
  }
  return extraction;
}

export const create = mutation({
  args: contractFields,
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "contracts", "assets.write");
    assertUnscoped(access.scope, denialFor(access, "contract.created"), "Creating contracts");
    const tenantId = access.company._id;
    const extraction = await resolveExtractionForApply(ctx, access, args.extractionId);
    const clean = await cleanContract(ctx, tenantId, args);
    const now = Date.now();
    const documentFields = extraction?.fileKey
      ? { documentFileKey: extraction.fileKey, documentFileName: extraction.fileName }
      : {};
    const contractId = await ctx.db.insert("contracts", {
      tenantId,
      ...clean,
      ...documentFields,
      assetCount: 0,
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });
    if (extraction) {
      await ctx.db.patch(extraction._id, {
        status: "applied",
        appliedContractId: contractId,
        appliedByUserId: access.user._id,
        updatedAt: now,
      });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "contract.created",
      entityTable: "contracts",
      entityId: contractId,
      afterJson: JSON.stringify({
        name: clean.name,
        endDay: clean.endDay ?? null,
        ...(extraction ? { extractionId: extraction._id } : {}),
      }),
    });
    return { contractId };
  },
});

export const update = mutation({
  args: { contractId: v.id("contracts"), ...contractFields },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "contracts", "assets.write");
    assertUnscoped(access.scope, denialFor(access, "contract.updated"), "Editing contracts");
    const tenantId = access.company._id;
    const contract = await loadContract(ctx, tenantId, args.contractId);
    const extraction = await resolveExtractionForApply(ctx, access, args.extractionId, contract._id);
    const { contractId, ...input } = args;
    const clean = await cleanContract(ctx, tenantId, input);
    const now = Date.now();
    const documentFields = extraction?.fileKey
      ? { documentFileKey: extraction.fileKey, documentFileName: extraction.fileName }
      : {};
    await ctx.db.patch(contract._id, { ...clean, ...documentFields, updatedAt: now });
    if (extraction) {
      await ctx.db.patch(extraction._id, {
        status: "applied",
        appliedContractId: contract._id,
        appliedByUserId: access.user._id,
        updatedAt: now,
      });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "contract.updated",
      entityTable: "contracts",
      entityId: contractId,
      beforeJson: JSON.stringify({ name: contract.name, endDay: contract.endDay ?? null }),
      afterJson: JSON.stringify({
        name: clean.name,
        endDay: clean.endDay ?? null,
        ...(extraction ? { extractionId: extraction._id } : {}),
      }),
    });
    return { ok: true };
  },
});

export const setArchived = mutation({
  args: { contractId: v.id("contracts"), archived: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "contracts", "assets.write");
    assertUnscoped(access.scope, denialFor(access, "contract.archived"), "Archiving contracts");
    const tenantId = access.company._id;
    const contract = await loadContract(ctx, tenantId, args.contractId);
    await ctx.db.patch(contract._id, { isArchived: args.archived, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: args.archived ? "contract.archived" : "contract.restored",
      entityTable: "contracts",
      entityId: contract._id,
    });
    return { ok: true };
  },
});

export const addAssets = mutation({
  args: { contractId: v.id("contracts"), assetIds: v.array(v.id("assets")) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "contracts", "assets.write");
    const tenantId = access.company._id;
    const contract = await loadContract(ctx, tenantId, args.contractId);
    if (args.assetIds.length > ADD_CAP) throw itamError("BAD_REQUEST", `Add at most ${ADD_CAP} assets at a time.`);
    const existing = new Set((await coveredRows(ctx, contract._id)).map((row) => row.assetId));
    const now = Date.now();
    let added = 0;
    for (const assetId of args.assetIds) {
      if (existing.has(assetId)) continue;
      const asset = await ctx.db.get(assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "An asset is not in this company.");
      }
      await ctx.db.insert("contractAssets", { tenantId, contractId: contract._id, assetId, addedAt: now });
      existing.add(assetId);
      added += 1;
    }
    if (added > 0) {
      await bumpContractAssetCount(ctx, contract._id, added);
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "contract.assets_added",
        entityTable: "contracts",
        entityId: contract._id,
        afterJson: JSON.stringify({ added }),
      });
    }
    return { added };
  },
});

export const removeAsset = mutation({
  args: { linkId: v.id("contractAssets") },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "contracts", "assets.write");
    const tenantId = access.company._id;
    const link = await ctx.db.get(args.linkId);
    if (!link || link.tenantId !== tenantId) throw itamError("NOT_FOUND", "That asset is not on this contract.");
    const asset = await ctx.db.get(link.assetId);
    if (asset && asset.tenantId === tenantId && !inScope(access.scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "That asset is not on this contract.");
    }
    await ctx.db.delete(link._id);
    await bumpContractAssetCount(ctx, link.contractId, -1);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "contract.asset_removed",
      entityTable: "contracts",
      entityId: link.contractId,
      beforeJson: JSON.stringify({ assetId: link.assetId }),
    });
    return { ok: true };
  },
});

/** One-off after #172: stores `assetCount` on every contract that lacks it. Run until it stops rescheduling. */
export const backfillAssetCount = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const page = await ctx.db.query("contracts").paginate({ numItems: 100, cursor: args.cursor ?? null });
    let filled = 0;
    for (const contract of page.page) {
      if (contract.assetCount !== undefined) continue;
      await ctx.db.patch(contract._id, { assetCount: await countContractAssets(ctx, contract._id) });
      filled += 1;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.contracts.backfillAssetCount, { cursor: page.continueCursor });
    return { filled };
  },
});
