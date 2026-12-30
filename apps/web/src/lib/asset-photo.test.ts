import assert from "node:assert/strict";
import test from "node:test";
import {
  countAssetPhotoReviewFlags,
  hasSupportedPhotoSignature,
  mergePhotoReadIntoAssetDraft,
  normalizeAssetPhotoRead,
  suggestedAssetNameFromPhoto,
  type RawAssetPhotoRead,
} from "@itam/shared";
import {
  applyPhotoSerialSelection,
  assetPhotoFileError,
  assetPhotoReaderLabel,
  buildSubmitSerials,
  duplicateSerialSignature,
  normalizeSerialDraftList,
} from "./asset-photo.ts";

function baseRaw(overrides: Partial<RawAssetPhotoRead> = {}): RawAssetPhotoRead {
  return {
    readability: "clear",
    photoNotes: [],
    manufacturer: { value: "Lenovo", status: "clear", sourceText: "Lenovo", note: null },
    model: { value: "ThinkPad X1 Carbon Gen 11", status: "clear", sourceText: "ThinkPad X1 Carbon", note: null },
    categoryName: { value: "Laptops", status: "clear", sourceText: null, note: null },
    serials: [{ value: "PF4AB123", label: "S/N", status: "clear", note: null }],
    multipleSerialsNote: null,
    ...overrides,
  };
}

test("normalizeAssetPhotoRead covers unreadable labels, missing model names, multiple serials, and unmatched categories", () => {
  const unreadable = normalizeAssetPhotoRead(
    baseRaw({
      readability: "clear",
      manufacturer: { value: null, status: "missing", sourceText: null, note: null },
      model: { value: null, status: "missing", sourceText: null, note: null },
      categoryName: { value: null, status: "missing", sourceText: null, note: null },
      serials: [],
    }),
    ["Laptops"],
  );
  assert.equal(unreadable.readability, "unreadable");
  assert.ok(unreadable.photoNotes[0]?.includes("No readable"));
  assert.equal(countAssetPhotoReviewFlags(unreadable), 1);

  const complex = normalizeAssetPhotoRead(
    baseRaw({
      model: { value: null, status: "missing", sourceText: null, note: null },
      categoryName: { value: "Ultrabooks", status: "clear", sourceText: null, note: null },
      serials: [
        { value: "SN-001", label: "Chassis S/N", status: "uncertain", note: "Blur on 0" },
        { value: "sn001", label: "Barcode", status: "clear", note: null },
        { value: "IMEI-99887766", label: "IMEI", status: "uncertain", note: "Check last digit" },
      ],
    }),
    ["Laptops", "Monitors"],
  );
  assert.equal(complex.readability, "partial");
  assert.equal(complex.model.value, null);
  assert.ok(complex.model.note?.includes("No model name"));
  assert.equal(complex.categoryName.value, null);
  assert.equal(complex.categoryName.status, "uncertain");
  assert.ok(complex.categoryName.note?.includes("Ultrabooks"));
  // Deduplicates SN-001 / sn001 keeping the clearer status.
  assert.equal(complex.serials.length, 2);
  assert.equal(complex.serials[0]?.status, "clear");
  assert.equal(complex.serials[0]?.normalized, "SN001");
  assert.equal(complex.serials[1]?.normalized, "IMEI99887766");
  assert.ok(complex.multipleSerialsNote?.includes("Multiple serial numbers"));
  assert.ok(countAssetPhotoReviewFlags(complex) >= 3);
});

test("suggestedAssetNameFromPhoto omits brand duplication and returns null when model is missing", () => {
  const normal = normalizeAssetPhotoRead(baseRaw());
  assert.equal(suggestedAssetNameFromPhoto(normal), "Lenovo ThinkPad X1 Carbon Gen 11");

  const alreadyPrefixed = normalizeAssetPhotoRead(
    baseRaw({
      manufacturer: { value: "Apple", status: "clear", sourceText: null, note: null },
      model: { value: "Apple MacBook Pro 14", status: "clear", sourceText: null, note: null },
    }),
  );
  assert.equal(suggestedAssetNameFromPhoto(alreadyPrefixed), "Apple MacBook Pro 14");

  const noModel = normalizeAssetPhotoRead(
    baseRaw({ model: { value: null, status: "missing", sourceText: null, note: null } }),
  );
  assert.equal(suggestedAssetNameFromPhoto(noModel), null);
});

test("mergePhotoReadIntoAssetDraft preserves manual work and skips uncertain, multiple, and duplicate serials", () => {
  const clearResult = normalizeAssetPhotoRead(
    baseRaw({
      model: { value: "ThinkPad T14", status: "uncertain", sourceText: "T14?", note: "Blurry sticker" },
    }),
    ["Laptops"],
  );
  const current = {
    name: "Hand Typed Name",
    make: "",
    model: "",
    categoryId: "",
    serials: [{ serialRaw: "", isPrimary: true }],
  };
  const touched = new Set<"name">(["name"]);

  // Duplicate serial prevents auto-filling serial silently; uncertain model stays empty for review.
  const mergedDup = mergePhotoReadIntoAssetDraft({
    current,
    touched,
    result: clearResult,
    matchedCategoryId: "cat_laptops",
    duplicateNormalizedSerials: new Set(["PF4AB123"]),
  });
  assert.equal(mergedDup.next.name, "Hand Typed Name");
  assert.equal(mergedDup.next.make, "Lenovo");
  assert.equal(mergedDup.next.model, "");
  assert.equal(mergedDup.next.categoryId, "cat_laptops");
  assert.equal(mergedDup.next.serials[0]?.serialRaw, "");
  assert.deepEqual(mergedDup.appliedFields, ["make", "categoryId"]);

  // Multiple serials are not silently guessed either.
  const multi = normalizeAssetPhotoRead(
    baseRaw({
      serials: [
        { value: "PF4AB123", label: "S/N", status: "clear", note: null },
        { value: "99887766", label: "Express", status: "clear", note: null },
      ],
    }),
    ["Laptops"],
  );
  const mergedMulti = mergePhotoReadIntoAssetDraft({
    current: { name: "", make: "", model: "", categoryId: "", serials: [{ serialRaw: "", isPrimary: true }] },
    touched: new Set(),
    result: multi,
    matchedCategoryId: "cat_laptops",
  });
  assert.equal(mergedMulti.next.serials[0]?.serialRaw, "");
  assert.equal(mergedMulti.next.name, "Lenovo ThinkPad X1 Carbon Gen 11");
  assert.deepEqual(mergedMulti.appliedFields, ["make", "model", "categoryId", "name"]);

  // Single clear non-duplicate serial auto-fills cleanly.
  const single = normalizeAssetPhotoRead(baseRaw(), ["Laptops"]);
  const mergedSingle = mergePhotoReadIntoAssetDraft({
    current: { name: "", make: "", model: "", categoryId: "", serials: [{ serialRaw: "", isPrimary: true }] },
    touched: new Set(),
    result: single,
    matchedCategoryId: "cat_laptops",
  });
  assert.deepEqual(mergedSingle.next.serials, [{ serialRaw: "PF4AB123", isPrimary: true }]);
});

test("photo signature, file validation, serial list helpers, and duplicate signature", () => {
  assert.equal(hasSupportedPhotoSignature(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg"), true);
  assert.equal(hasSupportedPhotoSignature(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image/png"), true);
  assert.equal(
    hasSupportedPhotoSignature(new TextEncoder().encode("RIFFxxxxWEBP"), "image/webp"),
    true,
  );
  assert.equal(hasSupportedPhotoSignature(new TextEncoder().encode("%PDF-1.7"), "image/jpeg"), false);

  assert.equal(assetPhotoFileError({ name: "label.jpg", type: "image/jpeg", size: 1024 } as File), null);
  assert.equal(assetPhotoFileError({ name: "IMG_1234.HEIC", type: "", size: 1024 } as File), null);
  assert.ok(assetPhotoFileError({ name: "doc.pdf", type: "application/pdf", size: 1024 } as File));
  assert.ok(assetPhotoFileError({ name: "huge.jpg", type: "image/jpeg", size: 25 * 1024 * 1024 } as File));

  assert.deepEqual(applyPhotoSerialSelection(["SN-A", "SN-B", "sn-a"], "SN-B"), [
    { serialRaw: "SN-A", isPrimary: false },
    { serialRaw: "SN-B", isPrimary: true },
  ]);
  assert.deepEqual(
    buildSubmitSerials([
      { serialRaw: "  ", isPrimary: true },
      { serialRaw: "SN-2", isPrimary: false },
      { serialRaw: "SN-3", isPrimary: false },
    ]),
    [
      { serialRaw: "SN-2", isPrimary: true },
      { serialRaw: "SN-3", isPrimary: false },
    ],
  );
  assert.deepEqual(normalizeSerialDraftList([]), [{ serialRaw: "", isPrimary: true }]);

  assert.equal(
    duplicateSerialSignature([
      {
        serialRaw: "SN-2",
        serialNormalized: "SN2",
        assets: [{ assetId: "b", assetTag: "B", name: "B", status: "in_stock", isArchived: false, make: null, model: null, locationName: null }],
      },
      {
        serialRaw: "SN-1",
        serialNormalized: "SN1",
        assets: [{ assetId: "a", assetTag: "A", name: "A", status: "in_stock", isArchived: false, make: null, model: null, locationName: null }],
      },
    ]),
    "SN1:a|SN2:b",
  );
  assert.equal(assetPhotoReaderLabel("anthropic:claude-opus-5-5"), "Anthropic (claude-opus-5-5)");
  assert.equal(assetPhotoReaderLabel("gemini:gemini-3.5-flash-lite"), "Google Gemini (gemini-3.5-flash-lite)");
});
