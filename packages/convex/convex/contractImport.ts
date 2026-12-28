import {
  CONTRACT_READ_MAX_BYTES,
  normalizeFileContentType,
  type ContractExtraction,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { grantsForUser } from "./lib/access";
import { resolveAiFor } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules, requireFeature } from "./lib/features";
import { discardUploaded, fileUploadUrl, resolveUpload, storedFileUrl, uploadFields } from "./lib/files";
import { assertUnscoped, denialFor, loadLocationScope } from "./lib/locationScope";
import { consumeRateLimits } from "./lib/rateLimit";

/** A read still "reading" after this long is treated as lost (the action died). */
const STALE_READ_MS = 5 * 60_000;
const FILE_NAME_MAX = 120;
const MATCH_SCAN_CAP = 300;
const RECENT_CAP = 10;

type Reader = QueryCtx | MutationCtx;

function cleanFileName(value: string) {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.toLowerCase().endsWith(".pdf")) return cleaned.slice(0, FILE_NAME_MAX);
  return `${cleaned.slice(0, FILE_NAME_MAX - 4).trimEnd()}.pdf`;
}

async function requireContractAiAccess(ctx: Reader, permission: "assets.read" | "assets.write", action: string) {
  const access = await requireFeature(ctx, "contracts", permission);
  assertUnscoped(access.scope, denialFor(access, action), "Reading a contract with AI");
  return access;
}

async function presentExtraction(ctx: QueryCtx, row: Doc<"contractExtractions">) {
  const stale = row.status === "reading" && Date.now() - row.updatedAt >= STALE_READ_MS;
  let result: ContractExtraction | null = null;
  if (row.resultJson) {
    try {
      result = JSON.parse(row.resultJson) as ContractExtraction;
    } catch {
      result = null;
    }
  }
  return {
    id: row._id,
    contractId: row.contractId ?? null,
    fileName: row.fileName,
    fileUrl: await storedFileUrl(ctx, row),
    status: stale ? ("failed" as const) : row.status,
    readBy: row.readBy ?? null,
    error: stale ? "The read did not finish. Try again, or enter the terms manually." : (row.error ?? null),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    appliedContractId: row.appliedContractId ?? null,
    result,
  };
}

async function matchingContracts(ctx: QueryCtx, tenantId: Id<"tenants">, result: ContractExtraction | null) {
  if (!result) return [];
  const ref = result.terms.reference.value?.trim().toLowerCase() ?? "";
  const vendor = result.terms.vendor.value?.trim().toLowerCase() ?? "";
  const name = result.terms.name.value?.trim().toLowerCase() ?? "";
  if (!ref && !vendor && !name) return [];

  const rows = await ctx.db
    .query("contracts")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(MATCH_SCAN_CAP);

  const scored: Array<{ contract: Doc<"contracts">; score: number; reason: string }> = [];
  for (const row of rows) {
    const rowRef = row.reference?.trim().toLowerCase() ?? "";
    const rowVendor = row.vendor?.trim().toLowerCase() ?? "";
    const rowName = row.name.trim().toLowerCase();
    if (ref && rowRef && rowRef === ref) {
      scored.push({ contract: row, score: 3, reason: "Same contract number" });
    } else if (vendor && rowVendor && (rowVendor === vendor || rowVendor.includes(vendor) || vendor.includes(rowVendor))) {
      scored.push({ contract: row, score: 2, reason: "Same vendor" });
    } else if (name && (rowName === name || rowName.includes(name) || name.includes(rowName))) {
      scored.push({ contract: row, score: 1, reason: "Similar name" });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.contract.name.localeCompare(b.contract.name));
  return scored.slice(0, 5).map(({ contract, reason }) => ({
    id: contract._id,
    name: contract.name,
    vendor: contract.vendor ?? null,
    reference: contract.reference ?? null,
    endDay: contract.endDay ?? null,
    reason,
  }));
}

/**
 * Whether this caller can upload and read contract PDFs with AI, plus the latest
 * read for a contract when `contractId` is passed.
 */
export const status = query({
  args: { contractId: v.optional(v.id("contracts")) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "contracts", "assets.read");
    const tenantId = access.company._id;
    const ai = await resolveAiFor(ctx, tenantId, "contract");
    const canWrite = access.permissions.includes("assets.write");
    const unscoped = access.scope.all;
    let disabledReason: string | null = null;
    if (!canWrite) {
      disabledReason = "Editing assets is required to read contract PDFs.";
    } else if (!unscoped) {
      disabledReason = "Reading a contract with AI covers every location, so it needs access to all locations.";
    } else if (!ai.enabled) {
      disabledReason = ai.reason;
    }

    let latestExtraction = null;
    if (args.contractId && unscoped) {
      const contract = await ctx.db.get(args.contractId);
      if (contract && contract.tenantId === tenantId) {
        const latest = await ctx.db
          .query("contractExtractions")
          .withIndex("by_company_contract", (q) => q.eq("tenantId", tenantId).eq("contractId", contract._id))
          .order("desc")
          .first();
        if (latest) {
          latestExtraction = await presentExtraction(ctx, latest);
        }
      }
    }

    return {
      enabled: canWrite && unscoped && ai.enabled,
      aiConfigured: ai.enabled,
      readBy: ai.enabled ? `${ai.call.provider}:${ai.call.model}` : null,
      disabledReason,
      latestExtraction,
    };
  },
});

/** One-time R2 upload URL for a contract PDF. Enforces company, role, location scope, and AI opt-in first. */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requireContractAiAccess(ctx, "assets.write", "contract.upload_pdf");
    const ai = await resolveAiFor(ctx, access.company._id, "contract");
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }
    return { uploadUrl: await fileUploadUrl(access.company._id, "contract") };
  },
});

/**
 * Records an uploaded contract PDF and schedules AI term extraction with the
 * company's configured provider. Nothing on `contracts` changes until IT confirms.
 */
export const start = mutation({
  args: {
    storageId: v.string(),
    fileName: v.string(),
    contentType: v.string(),
    contractId: v.optional(v.id("contracts")),
  },
  handler: async (ctx, args) => {
    const access = await requireContractAiAccess(ctx, "assets.write", "contract.read_ai");
    const tenantId = access.company._id;
    const file = await resolveUpload(ctx, tenantId, args.storageId, "contract");
    if (!file) {
      throw itamError("BAD_REQUEST", "Upload the contract PDF before reading it.");
    }

    const reject = async (message: string): Promise<never> => {
      await discardUploaded(ctx, file);
      throw itamError("BAD_REQUEST", message);
    };

    const fileName = cleanFileName(args.fileName);
    if (!fileName) await reject("A file name is required.");
    if (file.size <= 0 || file.size > CONTRACT_READ_MAX_BYTES) {
      await reject("Contract PDFs must be non-empty and 20 MB or smaller.");
    }
    const clientType = normalizeFileContentType(args.contentType);
    const storedType = normalizeFileContentType(file.contentType);
    if (clientType !== "application/pdf" || (storedType && storedType !== "application/pdf")) {
      await reject("Contracts must be uploaded as a PDF.");
    }

    if (args.contractId) {
      const contract = await ctx.db.get(args.contractId);
      if (!contract || contract.tenantId !== tenantId) {
        await discardUploaded(ctx, file);
        throw itamError("NOT_FOUND", "Contract was not found.");
      }
    }

    const ai = await resolveAiFor(ctx, tenantId, "contract");
    if (!ai.enabled) {
      await discardUploaded(ctx, file);
      throw itamError("BAD_REQUEST", ai.reason);
    }

    const limitMessage = "Too many contract reads right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `contract-read:user:${access.user._id}`, windowMs: 60_000, max: 10, message: limitMessage },
        { key: `contract-read:company:${tenantId}`, windowMs: 60_000, max: 40, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      await reject(limit.message);
    }

    const now = Date.now();
    const extractionId = await ctx.db.insert("contractExtractions", {
      tenantId,
      ...(args.contractId ? { contractId: args.contractId } : {}),
      ...uploadFields(file),
      fileName,
      contentType: "application/pdf",
      contentSha256: file.sha256 ?? "",
      status: "reading",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.contractRead.read, { extractionId });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "contract.read_started",
      entityTable: args.contractId ? "contracts" : "contractExtractions",
      entityId: args.contractId ?? extractionId,
      afterJson: JSON.stringify({ extractionId, fileName }),
    });
    return { extractionId };
  },
});

/** Retries a failed (or re-reads a ready) contract PDF extraction without re-uploading. */
export const retry = mutation({
  args: { extractionId: v.id("contractExtractions") },
  handler: async (ctx, args) => {
    const access = await requireContractAiAccess(ctx, "assets.write", "contract.read_ai");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.extractionId),
      tenantId,
      "Contract PDF read was not found.",
    );
    if (row.status === "applied") {
      throw itamError("BAD_REQUEST", "That contract PDF read was already saved to a contract.");
    }
    const now = Date.now();
    if (row.status === "reading" && now - row.updatedAt < STALE_READ_MS) {
      return { extractionId: row._id };
    }
    const ai = await resolveAiFor(ctx, tenantId, "contract");
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }
    const limitMessage = "Too many contract reads right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `contract-read:user:${access.user._id}`, windowMs: 60_000, max: 10, message: limitMessage },
        { key: `contract-read:company:${tenantId}`, windowMs: 60_000, max: 40, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }
    await ctx.db.patch(row._id, {
      status: "reading",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      error: undefined,
      requestedByUserId: access.user._id,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.contractRead.read, { extractionId: row._id });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "contract.read_retried",
      entityTable: row.contractId ? "contracts" : "contractExtractions",
      entityId: row.contractId ?? row._id,
      afterJson: JSON.stringify({ extractionId: row._id }),
    });
    return { extractionId: row._id };
  },
});

/** Loads one contract PDF read with source citations, flags, and matching existing contracts. */
export const get = query({
  args: { extractionId: v.id("contractExtractions") },
  handler: async (ctx, args) => {
    const access = await requireContractAiAccess(ctx, "assets.read", "contract.read_view");
    const tenantId = access.company._id;
    const row = await ctx.db.get(args.extractionId);
    if (!row || row.tenantId !== tenantId) return null;
    const extraction = await presentExtraction(ctx, row);
    const matchedContracts = await matchingContracts(ctx, tenantId, extraction.result);
    return {
      extraction,
      matchedContracts,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

/** Recent contract PDF reads for this company (or one contract). Empty for location-scoped callers. */
export const listRecent = query({
  args: { contractId: v.optional(v.id("contracts")) },
  handler: async (ctx, args) => {
    const access = await requireFeature(ctx, "contracts", "assets.read");
    if (!access.scope.all) return { extractions: [] };
    const tenantId = access.company._id;
    const rows = args.contractId
      ? await ctx.db
          .query("contractExtractions")
          .withIndex("by_company_contract", (q) => q.eq("tenantId", tenantId).eq("contractId", args.contractId))
          .order("desc")
          .take(RECENT_CAP)
      : await ctx.db
          .query("contractExtractions")
          .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
          .order("desc")
          .take(RECENT_CAP);
    const extractions = [];
    for (const row of rows) {
      extractions.push(await presentExtraction(ctx, row));
    }
    return { extractions };
  },
});

/**
 * Re-verifies company status, module enablement, requester role, all-locations
 * scope, and AI provider settings immediately before the background action
 * downloads the PDF or calls the AI provider.
 */
export const loadForRead = internalQuery({
  args: { extractionId: v.id("contractExtractions") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.extractionId);
    if (!row || row.status !== "reading") return null;

    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "This company is suspended.", url: null, contentType: row.contentType, fileName: row.fileName };
    }
    const modules = await loadModules(ctx, row.tenantId);
    if (!hasFeature(modules, "contracts")) {
      return { ai: null, aiDisabledReason: "Contracts is turned off for this company.", url: null, contentType: row.contentType, fileName: row.fileName };
    }

    const requester = await ctx.db.get(row.requestedByUserId);
    if (!requester || requester.tenantId !== row.tenantId || requester.isArchived || !requester.accountEnabled || requester.lifecycle !== "active") {
      return { ai: null, aiDisabledReason: "The requesting account is no longer active.", url: null, contentType: row.contentType, fileName: row.fileName };
    }
    const { permissions } = await grantsForUser(ctx, requester);
    if (!permissions.includes("assets.write")) {
      return { ai: null, aiDisabledReason: "The requesting user no longer has permission to edit contracts.", url: null, contentType: row.contentType, fileName: row.fileName };
    }
    const scope = await loadLocationScope(ctx, { user: requester, permissions });
    if (!scope.all) {
      return {
        ai: null,
        aiDisabledReason: "Reading a contract with AI covers every location, so it needs access to all locations.",
        url: null,
        contentType: row.contentType,
        fileName: row.fileName,
      };
    }

    if (row.contractId) {
      const contract = await ctx.db.get(row.contractId);
      if (!contract || contract.tenantId !== row.tenantId) {
        return { ai: null, aiDisabledReason: "The contract was not found.", url: null, contentType: row.contentType, fileName: row.fileName };
      }
    }

    const ai = await resolveAiFor(ctx, row.tenantId, "contract");
    if (!ai.enabled) {
      return { ai: null, aiDisabledReason: ai.reason, url: null, contentType: row.contentType, fileName: row.fileName };
    }
    if (row.readBy !== `${ai.call.provider}:${ai.call.model}`) {
      return {
        ai: null,
        aiDisabledReason: "The AI provider or model changed. Start the read again.",
        url: null,
        contentType: row.contentType,
        fileName: row.fileName,
      };
    }

    return {
      ai: ai.call,
      aiDisabledReason: null,
      url: await storedFileUrl(ctx, row),
      contentType: row.contentType,
      fileName: row.fileName,
    };
  },
});

export const finishRead = internalMutation({
  args: {
    extractionId: v.id("contractExtractions"),
    resultJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.extractionId);
    if (!row || row.status !== "reading") return;
    await ctx.db.patch(row._id, {
      status: args.resultJson ? "ready" : "failed",
      ...(args.resultJson ? { resultJson: args.resultJson, error: undefined } : {}),
      ...(args.error ? { error: args.error.slice(0, 300) } : {}),
      updatedAt: Date.now(),
    });
  },
});
