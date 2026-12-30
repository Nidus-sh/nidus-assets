import { normalizeFileContentType } from "./fileTokens";
import { normalizeSerial } from "./ids";

/** Hard limit for photos sent to an AI vision provider (matches invoice/contract AI limits). */
export const ASSET_PHOTO_READ_MAX_BYTES = 20 * 1024 * 1024;

/** Image types supported consistently across Anthropic, OpenAI, and Google Gemini vision APIs. */
export const ASSET_PHOTO_READ_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type AssetPhotoReadType = (typeof ASSET_PHOTO_READ_TYPES)[number];

export const ASSET_PHOTO_FIELD_STATUSES = ["clear", "uncertain", "missing"] as const;
export type AssetPhotoFieldStatus = (typeof ASSET_PHOTO_FIELD_STATUSES)[number];

export const ASSET_PHOTO_SERIAL_STATUSES = ["clear", "uncertain"] as const;
export type AssetPhotoSerialStatus = (typeof ASSET_PHOTO_SERIAL_STATUSES)[number];

export const ASSET_PHOTO_READABILITY = ["clear", "partial", "unreadable"] as const;
export type AssetPhotoReadability = (typeof ASSET_PHOTO_READABILITY)[number];

/** Matches `assets.create` maximum serials per asset. */
export const ASSET_PHOTO_MAX_SERIALS = 8;
export const ASSET_PHOTO_TEXT_MAX = 120;
export const ASSET_PHOTO_SOURCE_TEXT_MAX = 160;
export const ASSET_PHOTO_NOTE_MAX = 240;
export const ASSET_PHOTO_SERIAL_MAX = 80;
export const ASSET_PHOTO_SERIAL_LABEL_MAX = 48;

export type AssetPhotoField<T> = {
  value: T | null;
  status: AssetPhotoFieldStatus;
  sourceText: string | null;
  note: string | null;
};

export type AssetPhotoSerialCandidate = {
  value: string;
  normalized: string;
  label: string | null;
  status: AssetPhotoSerialStatus;
  note: string | null;
};

export type AssetPhotoExtraction = {
  readability: AssetPhotoReadability;
  photoNotes: string[];
  manufacturer: AssetPhotoField<string>;
  model: AssetPhotoField<string>;
  categoryName: AssetPhotoField<string>;
  serials: AssetPhotoSerialCandidate[];
  multipleSerialsNote: string | null;
};

export type RawAssetPhotoField = {
  value: string | null;
  status: AssetPhotoFieldStatus;
  sourceText: string | null;
  note: string | null;
};

export type RawAssetPhotoSerial = {
  value: string;
  label: string | null;
  status: AssetPhotoSerialStatus;
  note: string | null;
};

export type RawAssetPhotoRead = {
  readability: AssetPhotoReadability;
  photoNotes: string[];
  manufacturer: RawAssetPhotoField;
  model: RawAssetPhotoField;
  categoryName: RawAssetPhotoField;
  serials: RawAssetPhotoSerial[];
  multipleSerialsNote: string | null;
};

export type AssetSerialDraft = {
  serialRaw: string;
  isPrimary: boolean;
};

export type AssetPhotoDraftField = "name" | "make" | "model" | "categoryId" | "serials";

export type AssetPhotoDraft = {
  name: string;
  make: string;
  model: string;
  categoryId: string;
  serials: AssetSerialDraft[];
};

export function isAssetPhotoReadType(contentType: string | null | undefined): contentType is AssetPhotoReadType {
  const normalized = normalizeFileContentType(contentType);
  return (ASSET_PHOTO_READ_TYPES as readonly string[]).includes(normalized);
}

/** Verifies magic bytes for JPEG, PNG, or WebP before sending image data to an AI provider. */
export function hasSupportedPhotoSignature(bytes: Uint8Array, contentType: string): boolean {
  const type = normalizeFileContentType(contentType);
  if (type === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (type === "image/png") {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (type === "image/webp") {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    );
  }
  return false;
}

function cleanText(value: string | null | undefined, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function normalizeField(raw: RawAssetPhotoField | undefined, max: number): AssetPhotoField<string> {
  const rawStatus: AssetPhotoFieldStatus =
    raw && (ASSET_PHOTO_FIELD_STATUSES as readonly string[]).includes(raw.status) ? raw.status : "missing";
  const sourceText = cleanText(raw?.sourceText, ASSET_PHOTO_SOURCE_TEXT_MAX);
  const note = cleanText(raw?.note, ASSET_PHOTO_NOTE_MAX);
  const value = rawStatus === "missing" ? null : cleanText(raw?.value, max);
  const status: AssetPhotoFieldStatus =
    value === null ? (rawStatus === "uncertain" && (note || sourceText) ? "uncertain" : "missing") : rawStatus;
  return { value, status, sourceText, note };
}

function normalizeCategoryField(
  raw: RawAssetPhotoField | undefined,
  allowedCategories?: readonly string[],
): AssetPhotoField<string> {
  const field = normalizeField(raw, ASSET_PHOTO_TEXT_MAX);
  if (!field.value || !allowedCategories || allowedCategories.length === 0) {
    return field;
  }
  const lower = field.value.toLowerCase();
  const exact = allowedCategories.find((name) => name.trim().toLowerCase() === lower);
  if (exact) {
    return { ...field, value: exact };
  }
  const note = field.note
    ? field.note
    : `Suggested “${field.value}”, which does not match an active asset category. Choose a category manually.`;
  return {
    value: null,
    status: "uncertain",
    sourceText: field.sourceText ?? field.value,
    note: note.slice(0, ASSET_PHOTO_NOTE_MAX),
  };
}

function normalizeSerialCandidates(raw: readonly RawAssetPhotoSerial[] | undefined): AssetPhotoSerialCandidate[] {
  if (!Array.isArray(raw)) return [];
  const byNormalized = new Map<string, AssetPhotoSerialCandidate>();
  for (const entry of raw) {
    const value = cleanText(entry?.value, ASSET_PHOTO_SERIAL_MAX);
    if (!value) continue;
    const normalized = normalizeSerial(value);
    if (normalized.length < 3) continue;
    const status: AssetPhotoSerialStatus = entry.status === "clear" ? "clear" : "uncertain";
    const label = cleanText(entry.label, ASSET_PHOTO_SERIAL_LABEL_MAX);
    const note = cleanText(entry.note, ASSET_PHOTO_NOTE_MAX);
    const existing = byNormalized.get(normalized);
    if (!existing) {
      if (byNormalized.size >= ASSET_PHOTO_MAX_SERIALS) continue;
      byNormalized.set(normalized, { value, normalized, label, status, note });
      continue;
    }
    if (existing.status === "uncertain" && status === "clear") {
      byNormalized.set(normalized, {
        value,
        normalized,
        label: label ?? existing.label,
        status: "clear",
        note: note ?? existing.note,
      });
    } else if (!existing.label && label) {
      existing.label = label;
    }
  }
  return [...byNormalized.values()];
}

/**
 * Cleans an AI provider's equipment/label photo extraction so unreadable labels,
 * uncertain fields, missing model names, and multiple serial numbers always
 * reach the review UI in a consistent, bounded shape.
 */
export function normalizeAssetPhotoRead(
  raw: RawAssetPhotoRead,
  allowedCategories?: readonly string[],
): AssetPhotoExtraction {
  const manufacturer = normalizeField(raw.manufacturer, ASSET_PHOTO_TEXT_MAX);
  const model = normalizeField(raw.model, ASSET_PHOTO_TEXT_MAX);
  const categoryName = normalizeCategoryField(raw.categoryName, allowedCategories);
  const serials = normalizeSerialCandidates(raw.serials);

  const photoNotes: string[] = [];
  const seenNotes = new Set<string>();
  for (const item of Array.isArray(raw.photoNotes) ? raw.photoNotes : []) {
    const cleaned = cleanText(item, ASSET_PHOTO_NOTE_MAX);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seenNotes.has(key)) continue;
    seenNotes.add(key);
    photoNotes.push(cleaned);
    if (photoNotes.length >= 6) break;
  }

  if (model.value === null && manufacturer.value !== null && !model.note) {
    model.note = "No model name was visible on this photo. Enter it manually if known.";
  }

  const hasAnySuggestion =
    manufacturer.value !== null || model.value !== null || categoryName.value !== null || serials.length > 0;

  let readability: AssetPhotoReadability = (ASSET_PHOTO_READABILITY as readonly string[]).includes(raw.readability)
    ? raw.readability
    : hasAnySuggestion
      ? "partial"
      : "unreadable";

  if (!hasAnySuggestion) {
    readability = "unreadable";
    if (photoNotes.length === 0) {
      photoNotes.push(
        "No readable manufacturer, model, category, or serial number was found in this photo. Try a sharper, well-lit photo or enter the details manually.",
      );
    }
  } else if (
    readability === "clear" &&
    (manufacturer.status === "uncertain" ||
      model.status === "uncertain" ||
      categoryName.status === "uncertain" ||
      serials.some((serial) => serial.status === "uncertain"))
  ) {
    readability = "partial";
  }

  let multipleSerialsNote = cleanText(raw.multipleSerialsNote, ASSET_PHOTO_NOTE_MAX);
  if (serials.length > 1 && !multipleSerialsNote) {
    multipleSerialsNote =
      "Multiple serial numbers were found in this photo. Choose which serial is primary and remove any that belong to another part or accessory.";
  } else if (serials.length <= 1) {
    multipleSerialsNote = null;
  }

  return {
    readability,
    photoNotes,
    manufacturer,
    model,
    categoryName,
    serials,
    multipleSerialsNote,
  };
}

/**
 * Builds a clean asset display name from extracted manufacturer and model.
 * Returns null when the model name is missing so a brand-only string never
 * overwrites or stands in for a missing model.
 */
export function suggestedAssetNameFromPhoto(
  result: Pick<AssetPhotoExtraction, "manufacturer" | "model">,
  options?: { clearOnly?: boolean },
): string | null {
  const clearOnly = options?.clearOnly ?? false;
  const model =
    result.model.value && (!clearOnly || result.model.status === "clear") ? result.model.value.trim() : "";
  if (!model) return null;
  const make =
    result.manufacturer.value && (!clearOnly || result.manufacturer.status === "clear")
      ? result.manufacturer.value.trim()
      : "";
  if (!make) return model.slice(0, ASSET_PHOTO_TEXT_MAX);
  if (
    model.toLowerCase() === make.toLowerCase() ||
    model.toLowerCase().startsWith(`${make.toLowerCase()} `) ||
    model.toLowerCase().startsWith(`${make.toLowerCase()}-`)
  ) {
    return model.slice(0, ASSET_PHOTO_TEXT_MAX);
  }
  return `${make} ${model}`.slice(0, ASSET_PHOTO_TEXT_MAX);
}

/** Count of uncertain suggestions and multi-serial choices that need technician review. */
export function countAssetPhotoReviewFlags(result: AssetPhotoExtraction): number {
  let count = 0;
  if (result.manufacturer.status === "uncertain") count += 1;
  if (result.model.status === "uncertain") count += 1;
  if (result.categoryName.status === "uncertain") count += 1;
  count += result.serials.filter((serial) => serial.status === "uncertain").length;
  if (result.serials.length > 1) count += 1;
  if (result.readability === "unreadable") count += 1;
  return count;
}

/**
 * Non-destructively merges only unambiguous ("clear") suggestions from a photo
 * read into untouched, empty fields of the New Asset form. Uncertain fields,
 * duplicate serials, multiple serials, and anything the technician already
 * typed stay untouched for explicit review.
 */
export function mergePhotoReadIntoAssetDraft(input: {
  current: AssetPhotoDraft;
  touched: ReadonlySet<AssetPhotoDraftField>;
  result: AssetPhotoExtraction;
  matchedCategoryId: string | null;
  duplicateNormalizedSerials?: ReadonlySet<string>;
}): { next: AssetPhotoDraft; appliedFields: AssetPhotoDraftField[] } {
  const { current, touched, result, matchedCategoryId, duplicateNormalizedSerials } = input;
  const next: AssetPhotoDraft = {
    ...current,
    serials: current.serials.map((row) => ({ ...row })),
  };
  const appliedFields: AssetPhotoDraftField[] = [];

  if (!touched.has("make") && !current.make.trim() && result.manufacturer.status === "clear" && result.manufacturer.value) {
    next.make = result.manufacturer.value;
    appliedFields.push("make");
  }
  if (!touched.has("model") && !current.model.trim() && result.model.status === "clear" && result.model.value) {
    next.model = result.model.value;
    appliedFields.push("model");
  }
  if (!touched.has("categoryId") && !current.categoryId && result.categoryName.status === "clear" && matchedCategoryId) {
    next.categoryId = matchedCategoryId;
    appliedFields.push("categoryId");
  }
  if (!touched.has("name") && !current.name.trim()) {
    const suggestedName = suggestedAssetNameFromPhoto(result, { clearOnly: true });
    if (suggestedName) {
      next.name = suggestedName;
      appliedFields.push("name");
    }
  }
  const hasExistingSerials = current.serials.some((row) => row.serialRaw.trim().length > 0);
  if (!touched.has("serials") && !hasExistingSerials && result.serials.length === 1) {
    const only = result.serials[0]!;
    const isDuplicate = duplicateNormalizedSerials?.has(only.normalized) ?? false;
    if (only.status === "clear" && !isDuplicate) {
      next.serials = [{ serialRaw: only.value, isPrimary: true }];
      appliedFields.push("serials");
    }
  }

  return { next, appliedFields };
}
