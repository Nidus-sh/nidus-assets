import {
  AI_PROVIDER_LABELS,
  ASSET_PHOTO_MAX_SERIALS,
  ASSET_PHOTO_READ_MAX_BYTES,
  isAssetPhotoReadType,
  normalizeFileContentType,
  normalizeSerial,
  type AiProvider,
  type AssetSerialDraft,
} from "@itam/shared";
import { compressImage, isImageFile, renameForType } from "~/lib/image-compress";

export type SerialDuplicateAsset = {
  assetId: string;
  assetTag: string;
  name: string;
  status: string;
  isArchived: boolean;
  make: string | null;
  model: string | null;
  locationName: string | null;
};

export type SerialDuplicateGroup = {
  serialRaw: string;
  serialNormalized: string;
  assets: SerialDuplicateAsset[];
};

export function assetPhotoReaderLabel(readBy: string | null): string | null {
  if (!readBy) return null;
  const [provider, ...rest] = readBy.split(":");
  const model = rest.join(":");
  if (!provider || !model) return readBy;
  const label = AI_PROVIDER_LABELS[provider as AiProvider];
  return label ? `${label} (${model})` : readBy;
}

export function assetPhotoFileError(file: File): string | null {
  if (!isImageFile(file)) {
    return "Choose a JPEG, PNG, WebP, or HEIC photo.";
  }
  if (file.size <= 0 || file.size > ASSET_PHOTO_READ_MAX_BYTES) {
    return "Equipment photos must be non-empty and 20 MB or smaller.";
  }
  return null;
}

/**
 * Prepares a captured or uploaded equipment/label photo for AI reading:
 * keeps up to 2400px JPEG for crisp label text, converts HEIC/other formats to
 * JPEG, and guarantees the output is JPEG, PNG, or WebP.
 */
export async function prepareAssetPhotoForRead(file: File): Promise<File> {
  const compressed = await compressImage(file, "document");
  const candidateType = normalizeFileContentType(compressed.type || file.type);
  if (isAssetPhotoReadType(candidateType)) {
    if (compressed === file) {
      return new File([file], file.name, { type: candidateType });
    }
    return new File([compressed], renameForType(file.name, candidateType), { type: candidateType });
  }
  if (typeof document !== "undefined") {
    try {
      const bitmap = await createImageBitmap(compressed);
      try {
        const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(bitmap, 0, 0, width, height);
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
          if (blob) {
            return new File([blob], renameForType(file.name, "image/jpeg"), { type: "image/jpeg" });
          }
        }
      } finally {
        bitmap.close();
      }
    } catch {
      // Fall through to validation error.
    }
  }
  throw new Error("Equipment photos for AI reading must be JPEG, PNG, or WebP.");
}

export async function postAssetPhoto(file: File, uploadUrl: string): Promise<string> {
  const contentType = normalizeFileContentType(file.type);
  if (!isAssetPhotoReadType(contentType)) {
    throw new Error("Equipment photos for AI reading must be JPEG, PNG, or WebP.");
  }
  if (file.size <= 0 || file.size > ASSET_PHOTO_READ_MAX_BYTES) {
    throw new Error("Equipment photos must be non-empty and 20 MB or smaller.");
  }
  const response = await fetch(uploadUrl, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: file,
  });
  if (!response.ok) {
    throw new Error(`Photo upload failed (${response.status}).`);
  }
  const body = (await response.json()) as { storageId?: string };
  if (!body.storageId) {
    throw new Error("Upload did not return a file id.");
  }
  return body.storageId;
}

/** Ensures non-empty serial drafts have exactly one primary entry and stay within the 8-serial cap. */
export function normalizeSerialDraftList(serials: readonly AssetSerialDraft[]): AssetSerialDraft[] {
  const trimmed = serials.slice(0, ASSET_PHOTO_MAX_SERIALS).map((row) => ({
    serialRaw: row.serialRaw,
    isPrimary: row.isPrimary,
  }));
  if (trimmed.length === 0) {
    return [{ serialRaw: "", isPrimary: true }];
  }
  const primaryIndex = trimmed.findIndex((row) => row.isPrimary && row.serialRaw.trim().length > 0);
  const fallbackIndex = trimmed.findIndex((row) => row.isPrimary);
  const activePrimary = primaryIndex >= 0 ? primaryIndex : fallbackIndex >= 0 ? fallbackIndex : 0;
  return trimmed.map((row, index) => ({ ...row, isPrimary: index === activePrimary }));
}

/** Serial rows ready to submit to `api.assets.create`, deduplicated by normalized serial. */
export function buildSubmitSerials(serials: readonly AssetSerialDraft[]): AssetSerialDraft[] {
  const seen = new Set<string>();
  const out: AssetSerialDraft[] = [];
  for (const row of serials) {
    const raw = row.serialRaw.trim();
    const normalized = normalizeSerial(raw);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push({ serialRaw: raw, isPrimary: row.isPrimary });
    if (out.length >= ASSET_PHOTO_MAX_SERIALS) break;
  }
  if (out.length > 0 && !out.some((row) => row.isPrimary)) {
    out[0] = { ...out[0]!, isPrimary: true };
  }
  let foundPrimary = false;
  return out.map((row) => {
    if (!row.isPrimary) return row;
    if (!foundPrimary) {
      foundPrimary = true;
      return row;
    }
    return { ...row, isPrimary: false };
  });
}

/** Converts multi-serial photo review checkboxes + primary selection into form serial drafts. */
export function applyPhotoSerialSelection(
  selectedSerials: readonly string[],
  primarySerial: string | null,
): AssetSerialDraft[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const value of selectedSerials) {
    const raw = value.trim();
    const normalized = normalizeSerial(raw);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(raw);
    if (unique.length >= ASSET_PHOTO_MAX_SERIALS) break;
  }
  if (unique.length === 0) return [{ serialRaw: "", isPrimary: true }];
  const primaryNormalized = primarySerial ? normalizeSerial(primarySerial) : "";
  const primaryIndex = primaryNormalized
    ? unique.findIndex((raw) => normalizeSerial(raw) === primaryNormalized)
    : 0;
  const chosen = primaryIndex >= 0 ? primaryIndex : 0;
  return unique.map((serialRaw, index) => ({ serialRaw, isPrimary: index === chosen }));
}

/** Stable signature of duplicate matches so user confirmation resets if different duplicates appear. */
export function duplicateSerialSignature(groups: readonly SerialDuplicateGroup[]): string {
  return [...groups]
    .sort((a, b) => a.serialNormalized.localeCompare(b.serialNormalized))
    .map((group) => {
      const ids = [...group.assets].map((asset) => asset.assetId).sort().join(",");
      return `${group.serialNormalized}:${ids}`;
    })
    .join("|");
}
