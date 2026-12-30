import {
  ASSET_PHOTO_READ_MAX_BYTES,
  isAssetPhotoReadType,
  normalizeFileContentType,
  normalizeSerial,
  type AssetPhotoExtraction,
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
import { discardUploaded, fileUploadUrl, resolveUpload, storedFileUrl, uploadFields } from "./lib/files";
import { assertInScope, denialFor, inScope, loadLocationScope, requireScoped, type LocationScope } from "./lib/locationScope";
import { consumeRateLimits } from "./lib/rateLimit";

/** A read still "reading" after this long is treated as lost (the action died). */
const STALE_READ_MS = 5 * 60_000;
const FILE_NAME_MAX = 120;
const SERIAL_CHECK_CAP = 12;

type Reader = QueryCtx | MutationCtx;

function cleanPhotoName(value: string, contentType: string) {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const base = (cleaned || "equipment-photo").replace(/\.[^.]+$/, "") || "equipment-photo";
  const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
  return `${base.slice(0, FILE_NAME_MAX - ext.length - 1).trimEnd() || "equipment-photo"}.${ext}`;
}

async function resolveTargetLocation(
  ctx: Reader,
  access: Awaited<ReturnType<typeof requireScoped>>,
  locationId: Id<"locations"> | undefined,
  action: string,
) {
  if (!locationId) {
    if (!access.scope.all) {
      assertInScope(
        access.scope,
        undefined,
        denialFor(access, action),
        "Choose a location you can work in before reading an equipment photo with AI.",
      );
    }
    return null;
  }
  const location = await requireCompanyDoc(await ctx.db.get(locationId), access.company._id, "Location was not found.");
  if (location.isArchived) {
    throw itamError("BAD_REQUEST", "That location is archived.");
  }
  if (!access.scope.all) {
    assertInScope(
      access.scope,
      location._id,
      denialFor(access, action),
      "That location is outside the locations you can work in.",
    );
  }
  return location;
}

async function hasActiveScopedLocation(ctx: Reader, tenantId: Id<"tenants">, scope: LocationScope): Promise<boolean> {
  if (scope.all) return true;
  for (const locationId of scope.ids) {
    const row = await ctx.db.get(locationId);
    if (row && row.tenantId === tenantId && !row.isArchived) return true;
  }
  return false;
}

export type DuplicateSerialAssetMatch = {
  assetId: Id<"assets">;
  assetTag: string;
  name: string;
  status: Doc<"assets">["status"];
  isArchived: boolean;
  make: string | null;
  model: string | null;
  locationName: string | null;
};

export type SerialCheckGroup = {
  serialRaw: string;
  serialNormalized: string;
  assets: DuplicateSerialAssetMatch[];
};

async function findDuplicateSerialMatches(
  ctx: QueryCtx,
  tenantId: Id<"tenants">,
  scope: LocationScope,
  rawSerials: readonly string[],
): Promise<SerialCheckGroup[]> {
  const seenNormalized = new Set<string>();
  const locationNames = new Map<Id<"locations">, string | null>();
  const groups: SerialCheckGroup[] = [];

  for (const raw of rawSerials.slice(0, SERIAL_CHECK_CAP)) {
    const trimmed = raw.trim();
    const normalized = normalizeSerial(trimmed);
    if (!normalized || seenNormalized.has(normalized)) continue;
    seenNormalized.add(normalized);

    const rows = await ctx.db
      .query("assetSerials")
      .withIndex("by_company_and_serial", (q) => q.eq("tenantId", tenantId).eq("serialNormalized", normalized))
      .take(10);

    const matchedIds = new Set<Id<"assets">>();
    const assets: DuplicateSerialAssetMatch[] = [];
    for (const row of rows) {
      if (matchedIds.has(row.assetId)) continue;
      const asset = await ctx.db.get(row.assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(scope, asset.locationId)) continue;
      matchedIds.add(asset._id);
      let locationName: string | null = null;
      if (asset.locationId) {
        if (locationNames.has(asset.locationId)) {
          locationName = locationNames.get(asset.locationId) ?? null;
        } else {
          const loc = await ctx.db.get(asset.locationId);
          locationName = loc && loc.tenantId === tenantId ? loc.name : null;
          locationNames.set(asset.locationId, locationName);
        }
      }
      assets.push({
        assetId: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        status: asset.status,
        isArchived: asset.isArchived,
        make: asset.make ?? null,
        model: asset.model ?? null,
        locationName,
      });
    }
    if (assets.length > 0) {
      groups.push({ serialRaw: trimmed, serialNormalized: normalized, assets });
    }
  }
  return groups;
}

async function presentExtraction(ctx: QueryCtx, row: Doc<"assetPhotoExtractions">) {
  const stale = row.status === "reading" && Date.now() - row.updatedAt >= STALE_READ_MS;
  let result: AssetPhotoExtraction | null = null;
  if (row.resultJson) {
    try {
      result = JSON.parse(row.resultJson) as AssetPhotoExtraction;
    } catch {
      result = null;
    }
  }
  return {
    id: row._id,
    locationId: row.locationId ?? null,
    fileName: row.fileName,
    fileUrl: await storedFileUrl(ctx, row),
    hasStoredPhoto: Boolean(row.fileKey || row.storageId),
    status: stale ? ("failed" as const) : row.status,
    readBy: row.readBy ?? null,
    error: stale ? "The photo read did not finish. Try again, or enter the details manually." : (row.error ?? null),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    appliedAssetId: row.appliedAssetId ?? null,
    result,
  };
}

/**
 * Whether this caller can capture/upload an equipment or label photo and read
 * it with the company's AI provider.
 */
export const status = query({
  args: { locationId: v.optional(v.id("locations")) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const ai = await resolveAiFor(ctx, tenantId, "assetPhoto");
    const canWrite = access.permissions.includes("assets.write");
    const hasLocation = await hasActiveScopedLocation(ctx, tenantId, access.scope);
    const locationOutOfScope = Boolean(!access.scope.all && args.locationId && !inScope(access.scope, args.locationId));

    let disabledReason: string | null = null;
    if (!canWrite) {
      disabledReason = "Creating assets is required to read equipment photos with AI.";
    } else if (!hasLocation) {
      disabledReason = "You do not have an active location in your scope to create assets.";
    } else if (locationOutOfScope) {
      disabledReason = "Choose a location you can work in before reading an equipment photo with AI.";
    } else if (!ai.enabled) {
      disabledReason = ai.reason;
    }

    return {
      enabled: canWrite && hasLocation && !locationOutOfScope && ai.enabled,
      aiConfigured: ai.enabled,
      readBy: ai.enabled ? `${ai.call.provider}:${ai.call.model}` : null,
      disabledReason,
      scopedLocationRequired: !access.scope.all,
    };
  },
});

/** One-time R2 upload URL for an equipment/label photo. Enforces company, role, location scope, and AI opt-in first. */
export const generateUploadUrl = mutation({
  args: { locationId: v.optional(v.id("locations")) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    await resolveTargetLocation(ctx, access, args.locationId, "asset.photo_upload");
    const ai = await resolveAiFor(ctx, access.company._id, "assetPhoto");
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }
    return { uploadUrl: await fileUploadUrl(access.company._id, "photo") };
  },
});

/**
 * Records an uploaded equipment/label photo and schedules AI extraction with
 * the company's configured provider. Nothing on `assets` is created until IT
 * reviews suggestions, checks duplicates, and submits the normal New Asset form.
 */
export const start = mutation({
  args: {
    storageId: v.string(),
    fileName: v.string(),
    contentType: v.string(),
    locationId: v.optional(v.id("locations")),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const file = await resolveUpload(ctx, tenantId, args.storageId, "photo");
    if (!file) {
      throw itamError("BAD_REQUEST", "Upload the photo before reading it.");
    }

    const reject = async (message: string, code: "BAD_REQUEST" | "FORBIDDEN" = "BAD_REQUEST"): Promise<never> => {
      await discardUploaded(ctx, file);
      throw itamError(code, message);
    };

    let location: Doc<"locations"> | null = null;
    try {
      location = await resolveTargetLocation(ctx, access, args.locationId, "asset.photo_read");
    } catch (error) {
      await discardUploaded(ctx, file);
      throw error;
    }

    const clientType = normalizeFileContentType(args.contentType);
    const storedType = normalizeFileContentType(file.contentType);
    if (!isAssetPhotoReadType(clientType) || (storedType && !isAssetPhotoReadType(storedType))) {
      await reject("Equipment photos for AI reading must be JPEG, PNG, or WebP.");
    }
    if (file.size <= 0 || file.size > ASSET_PHOTO_READ_MAX_BYTES) {
      await reject("Photos for AI reading must be non-empty and 20 MB or smaller.");
    }

    const ai = await resolveAiFor(ctx, tenantId, "assetPhoto");
    if (!ai.enabled) {
      await discardUploaded(ctx, file);
      throw itamError("BAD_REQUEST", ai.reason);
    }

    const limitMessage = "Too many equipment photo reads right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `asset-photo-read:user:${access.user._id}`, windowMs: 60_000, max: 15, message: limitMessage },
        { key: `asset-photo-read:company:${tenantId}`, windowMs: 60_000, max: 60, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      await reject(limit.message);
    }

    const finalType = isAssetPhotoReadType(storedType) ? storedType : clientType;
    const fileName = cleanPhotoName(args.fileName, finalType);
    const now = Date.now();
    const extractionId = await ctx.db.insert("assetPhotoExtractions", {
      tenantId,
      ...(location ? { locationId: location._id } : {}),
      ...uploadFields(file),
      fileName,
      contentType: finalType,
      contentSha256: file.sha256 ?? "",
      status: "reading",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.assetPhotoRead.read, { extractionId });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "asset.photo_read_started",
      entityTable: "assetPhotoExtractions",
      entityId: extractionId,
      afterJson: JSON.stringify({ extractionId, fileName, locationId: location?._id ?? null }),
    });
    return { extractionId };
  },
});

/** Retries a failed (or re-reads a ready) photo extraction without re-uploading the image. */
export const retry = mutation({
  args: { extractionId: v.id("assetPhotoExtractions") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.extractionId),
      tenantId,
      "Equipment photo read was not found.",
    );
    if (!access.scope.all) {
      assertInScope(
        access.scope,
        row.locationId,
        denialFor(access, "asset.photo_read"),
        "That photo belongs to a location outside the ones you can work in.",
      );
    }
    if (row.status === "applied") {
      throw itamError("BAD_REQUEST", "That equipment photo read was already saved to an asset.");
    }
    if (!row.fileKey && !row.storageId) {
      throw itamError("BAD_REQUEST", "The uploaded photo is no longer available. Upload a new photo to read it.");
    }
    const now = Date.now();
    if (row.status === "reading" && now - row.updatedAt < STALE_READ_MS) {
      return { extractionId: row._id };
    }
    const ai = await resolveAiFor(ctx, tenantId, "assetPhoto");
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }
    const limitMessage = "Too many equipment photo reads right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `asset-photo-read:user:${access.user._id}`, windowMs: 60_000, max: 15, message: limitMessage },
        { key: `asset-photo-read:company:${tenantId}`, windowMs: 60_000, max: 60, message: limitMessage },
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
    await ctx.scheduler.runAfter(0, internal.assetPhotoRead.read, { extractionId: row._id });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "asset.photo_read_retried",
      entityTable: "assetPhotoExtractions",
      entityId: row._id,
      afterJson: JSON.stringify({ extractionId: row._id }),
    });
    return { extractionId: row._id };
  },
});

/** Loads one photo read along with its matched company category and in-scope duplicate serial check. */
export const get = query({
  args: { extractionId: v.id("assetPhotoExtractions") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const row = await ctx.db.get(args.extractionId);
    if (!row || row.tenantId !== tenantId) return null;
    if (!access.scope.all && !inScope(access.scope, row.locationId)) return null;

    const extraction = await presentExtraction(ctx, row);
    let matchedCategoryId: Id<"categories"> | null = null;
    if (extraction.result?.categoryName.value) {
      const wanted = extraction.result.categoryName.value.trim().toLowerCase();
      const categories = await ctx.db
        .query("categories")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .take(200);
      const found = categories.find((cat) => cat.kind !== "stock" && cat.name.trim().toLowerCase() === wanted);
      matchedCategoryId = found?._id ?? null;
    }

    const duplicateMatches = extraction.result
      ? await findDuplicateSerialMatches(
          ctx,
          tenantId,
          access.scope,
          extraction.result.serials.map((serial) => serial.value),
        )
      : [];

    return {
      extraction,
      matchedCategoryId,
      duplicateMatches,
      canManage: access.permissions.includes("assets.write"),
    };
  },
});

/**
 * Checks a list of candidate serial numbers against existing in-scope equipment
 * before saving a new asset. Respects company isolation and location scope.
 */
export const checkSerials = query({
  args: { serials: v.array(v.string()) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const matches = await findDuplicateSerialMatches(ctx, access.company._id, access.scope, args.serials);
    return { matches };
  },
});

/**
 * Marks a photo read as applied to a newly created asset and optionally attaches
 * the uploaded photo as an asset attachment (works even if the AI provider failed).
 */
export const markApplied = mutation({
  args: {
    extractionId: v.id("assetPhotoExtractions"),
    assetId: v.id("assets"),
    attachPhoto: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    const tenantId = access.company._id;
    const extraction = await requireCompanyDoc(
      await ctx.db.get(args.extractionId),
      tenantId,
      "Equipment photo read was not found.",
    );
    if (!access.scope.all) {
      assertInScope(
        access.scope,
        extraction.locationId,
        denialFor(access, "asset.photo_apply"),
        "That photo belongs to a location outside the ones you can work in.",
      );
    }
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), tenantId, "Asset was not found.");
    if (!access.scope.all) {
      assertInScope(
        access.scope,
        asset.locationId,
        denialFor(access, "asset.photo_apply"),
        "That asset is in a location outside the ones you can work in.",
      );
    }
    if (extraction.status === "applied" && extraction.appliedAssetId && extraction.appliedAssetId !== asset._id) {
      throw itamError("BAD_REQUEST", "That equipment photo read was already saved to another asset.");
    }

    const now = Date.now();
    let attachmentId: Id<"attachments"> | null = null;
    const shouldAttach = args.attachPhoto === true && Boolean(extraction.fileKey || extraction.storageId);
    if (shouldAttach) {
      attachmentId = await ctx.db.insert("attachments", {
        tenantId,
        ownerTable: "assets",
        ownerId: asset._id,
        ...(extraction.fileKey ? { fileKey: extraction.fileKey } : {}),
        ...(extraction.storageId ? { storageId: extraction.storageId } : {}),
        kind: "photo",
        fileName: extraction.fileName,
        contentType: extraction.contentType,
        createdByUserId: access.user._id,
        createdAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "catalog.attachment_recorded",
        entityTable: "assets",
        entityId: asset._id,
        afterJson: JSON.stringify({ attachmentId, kind: "photo", fileName: extraction.fileName }),
      });
    }

    await ctx.db.patch(extraction._id, {
      status: "applied",
      appliedAssetId: asset._id,
      appliedByUserId: access.user._id,
      // Transfer sole stored-file ownership to the attachment row when attached.
      ...(shouldAttach ? { fileKey: undefined, storageId: undefined } : {}),
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "asset.photo_read_applied",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({ extractionId: extraction._id, attached: shouldAttach, attachmentId }),
    });
    return { ok: true as const, attachmentId };
  },
});

/**
 * Re-verifies active company, requester status, `assets.write`, live location
 * scope, and `assetPhoto` AI opt-in right before the Node action downloads the
 * photo or sends anything to an AI provider. Sends only active asset category
 * names alongside the photo (no existing assets, serials, or people).
 */
export const loadForRead = internalQuery({
  args: { extractionId: v.id("assetPhotoExtractions") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.extractionId);
    if (!row || row.status !== "reading") return null;

    const empty = {
      ai: null,
      url: null,
      contentType: row.contentType,
      fileName: row.fileName,
      assetCategories: [] as string[],
    };

    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ...empty, aiDisabledReason: "This company is suspended." };
    }

    const requester = await ctx.db.get(row.requestedByUserId);
    if (
      !requester ||
      requester.tenantId !== row.tenantId ||
      requester.isArchived ||
      !requester.accountEnabled ||
      requester.lifecycle !== "active"
    ) {
      return { ...empty, aiDisabledReason: "The requesting account is no longer active." };
    }

    const { permissions } = await grantsForUser(ctx, requester);
    if (!permissions.includes("assets.write")) {
      return { ...empty, aiDisabledReason: "The requesting user no longer has permission to create assets." };
    }

    const scope = await loadLocationScope(ctx, { user: requester, permissions });
    if (!scope.all) {
      if (!row.locationId || !inScope(scope, row.locationId)) {
        return { ...empty, aiDisabledReason: "That location is outside the locations you can work in." };
      }
      const location = await ctx.db.get(row.locationId);
      if (!location || location.tenantId !== row.tenantId || location.isArchived) {
        return { ...empty, aiDisabledReason: "The target location is no longer available." };
      }
    }

    const ai = await resolveAiFor(ctx, row.tenantId, "assetPhoto");
    if (!ai.enabled) {
      return { ...empty, aiDisabledReason: ai.reason };
    }
    if (row.readBy !== `${ai.call.provider}:${ai.call.model}`) {
      return { ...empty, aiDisabledReason: "The AI provider or model changed. Start the read again." };
    }

    const categories = await ctx.db
      .query("categories")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", row.tenantId).eq("isArchived", false))
      .take(200);

    return {
      ai: ai.call,
      aiDisabledReason: null,
      url: await storedFileUrl(ctx, row),
      contentType: row.contentType,
      fileName: row.fileName,
      assetCategories: categories.filter((cat) => cat.kind !== "stock").map((cat) => cat.name),
    };
  },
});

export const finishRead = internalMutation({
  args: {
    extractionId: v.id("assetPhotoExtractions"),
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
