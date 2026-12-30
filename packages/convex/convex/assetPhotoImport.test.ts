/// <reference types="vite/client" />
import {
  handleFileRequest,
  type FileBucket,
  type FileObject,
  type RawAssetPhotoRead,
} from "@itam/shared";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

const ORIGIN = "https://files.test";
const SECRET = "test-files-secret-0123456789abcdef0123456789";
const ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");
const ANTHROPIC_KEY = "sk-ant-photo-000000001234";
const OPENAI_KEY = "sk-openai-photo-000005678";
const GEMINI_KEY = "test-gemini-photo-0009876";

const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

function fakeBucket() {
  const objects = new Map<string, { bytes: ArrayBuffer; contentType: string }>();
  const bucket: FileBucket = {
    head: async (key) => (objects.has(key) ? {} : null),
    get: async (key): Promise<FileObject | null> => {
      const found = objects.get(key);
      return found
        ? {
            body: new Blob([found.bytes]).stream(),
            size: found.bytes.byteLength,
            httpMetadata: { contentType: found.contentType },
          }
        : null;
    },
    put: async (key, value, options) => {
      if (options.onlyIf?.etagDoesNotMatch === "*" && objects.has(key)) return null;
      objects.set(key, { bytes: value, contentType: options.httpMetadata.contentType });
      return {};
    },
    delete: async (keys) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
    list: async ({ prefix }) => ({
      objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
      truncated: false,
    }),
  };
  return { bucket, objects };
}

function workerCall(bucket: FileBucket) {
  return (url: string, init?: RequestInit) =>
    handleFileRequest(new Request(url, init), { bucket, secret: SECRET, encryptionKey: ENCRYPTION_KEY });
}

async function uploadPhoto(
  actor: Awaited<ReturnType<typeof bootTwoCompanies>>["admin"],
  bucket: FileBucket,
  options?: {
    locationId?: Id<"locations">;
    bytes?: Uint8Array;
    contentType?: string;
  },
) {
  process.env.ITAM_FILES_ORIGIN = ORIGIN;
  process.env.ITAM_FILES_SECRET = SECRET;
  const call = workerCall(bucket);
  const contentType = options?.contentType ?? "image/jpeg";
  const bytes = options?.bytes ?? VALID_JPEG;
  const { uploadUrl } = await actor.mutation(
    api.assetPhotoImport.generateUploadUrl,
    options?.locationId ? { locationId: options.locationId } : {},
  );
  const res = await call(uploadUrl, {
    method: "POST",
    headers: { "content-type": contentType },
    body: new Blob([new Uint8Array(bytes)], { type: contentType }),
  });
  expect(res.status).toBe(200);
  const { storageId } = (await res.json()) as { storageId: string };
  return { storageId, call };
}

function sampleRawPhoto(overrides: Partial<RawAssetPhotoRead> = {}): RawAssetPhotoRead {
  return {
    readability: "clear",
    photoNotes: [],
    manufacturer: { value: "Dell", status: "clear", sourceText: "DELL Inc.", note: null },
    model: { value: "Latitude 5440", status: "clear", sourceText: "Latitude 5440", note: null },
    categoryName: { value: "Laptops", status: "clear", sourceText: "Laptop chassis", note: null },
    serials: [{ value: "DL-5440-9001", label: "Service Tag", status: "clear", note: null }],
    multipleSerialsNote: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.ITAM_FILES_ORIGIN;
  delete process.env.ITAM_FILES_SECRET;
});

describe("equipment and label photo AI reading (#216)", () => {
  test("uses a separate opt-in setting independent of invoice, contract, SaaS savings, and GUS", async () => {
    const { admin } = await bootTwoCompanies(["contracts", "invoices", "licenses", "discovery"]);

    await admin.mutation(api.ai.save, {
      invoiceReading: true,
      contractReading: true,
      saasSavings: true,
      askNidus: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      invoiceReading: true,
      contractReading: true,
      saasSavings: true,
      askNidus: true,
      assetPhotoReading: false,
      enabled: true,
    });
    expect(await admin.query(api.assetPhotoImport.status, {})).toMatchObject({
      enabled: false,
      aiConfigured: false,
      disabledReason: expect.stringContaining("Equipment photo reading is off"),
    });
    await expect(admin.mutation(api.assetPhotoImport.generateUploadUrl, {})).rejects.toThrow(
      /Equipment photo reading is off/,
    );

    // Enabling assetPhotoReading alone requires a key and leaves other AI toggles off.
    await admin.mutation(api.ai.removeKey, {});
    await expect(
      admin.mutation(api.ai.save, {
        invoiceReading: false,
        assetPhotoReading: true,
        provider: "openai",
        model: null,
      }),
    ).rejects.toThrow(/OpenAI API key/);

    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      assetPhotoReading: true,
      provider: "openai",
      model: "gpt-5.4",
      apiKey: OPENAI_KEY,
    });
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      invoiceReading: false,
      contractReading: false,
      saasSavings: false,
      askNidus: false,
      assetPhotoReading: true,
      enabled: true,
      readBy: "openai:gpt-5.4",
    });
    expect(await admin.query(api.invoiceImport.enabled, {})).toBe(false);
    expect((await admin.query(api.askData.status, {})).enabled).toBe(false);
    expect(await admin.query(api.assetPhotoImport.status, {})).toMatchObject({
      enabled: true,
      aiConfigured: true,
      readBy: "openai:gpt-5.4",
      scopedLocationRequired: false,
    });

    // Removing the key turns equipment photo reading off as well.
    await admin.mutation(api.ai.removeKey, {});
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      assetPhotoReading: false,
      enabled: false,
      keyLast4: null,
    });
  });

  test("enforces company, role, and location restrictions before sharing any data with the provider", async () => {
    const { t, admin, tech, viewer, other, userId } = await bootTwoCompanies();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("provider must not be called"));

    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      assetPhotoReading: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });

    const { locationId: locA } = await admin.mutation(api.locations.create, { name: "HQ North", kind: "office" });
    const { locationId: locB } = await admin.mutation(api.locations.create, { name: "Branch South", kind: "office" });
    const { categoryId } = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });

    // Create an existing asset in Branch South with serial OUT-OF-SCOPE-SN.
    await admin.mutation(api.assets.create, {
      assetTag: "SOU-001",
      name: "Branch South Laptop",
      categoryId,
      condition: "good",
      status: "in_stock",
      locationId: locB,
      serials: [{ serialRaw: "OUT-OF-SCOPE-SN", isPrimary: true }],
      customFields: [],
    });

    // Viewer lacks assets.write.
    expect(await viewer.query(api.assetPhotoImport.status, {})).toMatchObject({ enabled: false });
    await expect(viewer.mutation(api.assetPhotoImport.generateUploadUrl, {})).rejects.toThrow(/assets.write/);

    // Restrict tech to HQ North (locA) only.
    const techId = await userId("ba-tech");
    await admin.mutation(api.companyUsers.setLocationScope, { userId: techId, locationIds: [locA] });

    // Scoped tech must provide an in-scope location before upload/read.
    expect(await tech.query(api.assetPhotoImport.status, {})).toMatchObject({
      enabled: true,
      scopedLocationRequired: true,
    });
    expect(await tech.query(api.assetPhotoImport.status, { locationId: locB })).toMatchObject({
      enabled: false,
      disabledReason: expect.stringContaining("location you can work in"),
    });
    await expect(tech.mutation(api.assetPhotoImport.generateUploadUrl, {})).rejects.toThrow(/location you can work in/);
    await expect(tech.mutation(api.assetPhotoImport.generateUploadUrl, { locationId: locB })).rejects.toThrow(
      /outside the locations you can work in/,
    );

    // Out-of-scope existing asset is NEVER revealed by checkSerials.
    expect(await tech.query(api.assetPhotoImport.checkSerials, { serials: ["OUT-OF-SCOPE-SN"] })).toEqual({
      matches: [],
    });
    expect(
      (await admin.query(api.assetPhotoImport.checkSerials, { serials: ["OUT-OF-SCOPE-SN"] })).matches,
    ).toHaveLength(1);

    // Scoped tech starts a read for locA, then admin moves tech's scope to locB BEFORE the background action runs:
    // loadForRead must refuse and NEVER call fetch!
    const { bucket } = fakeBucket();
    const { storageId } = await uploadPhoto(tech, bucket, { locationId: locA });
    const { extractionId } = await tech.mutation(api.assetPhotoImport.start, {
      storageId,
      fileName: "label.jpg",
      contentType: "image/jpeg",
      locationId: locA,
    });
    await admin.mutation(api.companyUsers.setLocationScope, { userId: techId, locationIds: [locB] });
    await t.action(internal.assetPhotoRead.read, { extractionId });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Admin sees it failed due to location scope; tech (now only locB) and other company cannot view or retry it.
    expect((await admin.query(api.assetPhotoImport.get, { extractionId }))?.extraction).toMatchObject({
      status: "failed",
      error: expect.stringContaining("outside the locations"),
    });
    expect(await tech.query(api.assetPhotoImport.get, { extractionId })).toBeNull();
    await expect(tech.mutation(api.assetPhotoImport.retry, { extractionId })).rejects.toThrow(/outside the ones you can work in/);
    expect(await other.query(api.assetPhotoImport.get, { extractionId })).toBeNull();
    await expect(other.mutation(api.assetPhotoImport.retry, { extractionId })).rejects.toThrow(/not found/);
  });

  test("extracts details via Anthropic, checks duplicates, creates asset via normal flow, and attaches photo", async () => {
    const { t, admin } = await bootTwoCompanies();
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      assetPhotoReading: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    const { categoryId: laptopsId } = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    await admin.mutation(api.categories.create, { name: "Cables", kind: "stock" });
    const { locationId } = await admin.mutation(api.locations.create, { name: "Main Stockroom", kind: "room" });

    // Seed an existing asset with a conflicting serial so duplicate detection fires before save.
    const existing = await admin.mutation(api.assets.create, {
      assetTag: "LAP-100",
      name: "Existing Latitude",
      categoryId: laptopsId,
      condition: "good",
      status: "in_stock",
      locationId,
      serials: [{ serialRaw: "DL-5440-9001", isPrimary: true }],
      customFields: [],
    });

    const { bucket } = fakeBucket();
    const { storageId, call } = await uploadPhoto(admin, bucket);
    const raw = sampleRawPhoto();
    const requests: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(ORIGIN)) return await call(url, init);
      if (url.includes("api.anthropic.com")) {
        requests.push({ url, body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
        return Response.json({
          id: "msg_photo_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: JSON.stringify(raw) }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 150, output_tokens: 90 },
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { extractionId } = await admin.mutation(api.assetPhotoImport.start, {
      storageId,
      fileName: "latitude-label.jpg",
      contentType: "image/jpeg",
    });
    await t.action(internal.assetPhotoRead.read, { extractionId });

    // Only asset categories (not stock-only "Cables") and the base64 image were sent to Anthropic.
    expect(requests).toHaveLength(1);
    const msgContent = (requests[0]!.body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content;
    expect(msgContent[0]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/jpeg" } });
    expect(String(msgContent[1]!.text)).toContain('"Laptops"');
    expect(String(msgContent[1]!.text)).not.toContain('"Cables"');
    expect(String(msgContent[1]!.text)).not.toContain("LAP-100");

    // Review payload highlights the existing equipment match before saving.
    const loaded = await admin.query(api.assetPhotoImport.get, { extractionId });
    expect(loaded?.extraction.status).toBe("ready");
    expect(loaded?.matchedCategoryId).toBe(laptopsId);
    expect(loaded?.duplicateMatches).toEqual([
      {
        serialRaw: "DL-5440-9001",
        serialNormalized: "DL54409001",
        assets: [
          expect.objectContaining({
            assetId: existing.assetId,
            assetTag: "LAP-100",
            name: "Existing Latitude",
            locationName: "Main Stockroom",
          }),
        ],
      },
    ]);

    // Technician reviews, updates serial to a non-duplicate, creates via normal assets.create, and attaches photo.
    const { assetId } = await admin.mutation(api.assets.create, {
      assetTag: "LAP-101",
      name: "Dell Latitude 5440",
      categoryId: laptopsId,
      make: loaded!.extraction.result!.manufacturer.value!,
      model: loaded!.extraction.result!.model.value!,
      condition: "good",
      status: "in_stock",
      locationId,
      serials: [{ serialRaw: "DL-5440-9002", isPrimary: true }],
      customFields: [],
    });
    const applied = await admin.mutation(api.assetPhotoImport.markApplied, {
      extractionId,
      assetId,
      attachPhoto: true,
    });
    expect(applied.ok).toBe(true);
    expect(applied.attachmentId).toBeTruthy();

    const attachments = await admin.query(api.attachments.listForOwner, { ownerTable: "assets", assetId });
    expect(attachments.attachments).toHaveLength(1);
    expect(attachments.attachments[0]).toMatchObject({
      kind: "photo",
      fileName: "latitude-label.jpg",
      contentType: "image/jpeg",
    });

    // Cannot apply the same extraction to a different asset.
    await expect(
      admin.mutation(api.assetPhotoImport.markApplied, { extractionId, assetId: existing.assetId, attachPhoto: false }),
    ).rejects.toThrow(/already saved to another asset/);
  });

  test("covers multiple serials, uncertain fields, missing model names, and unmatched categories via OpenAI", async () => {
    const { t, admin } = await bootTwoCompanies();
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      assetPhotoReading: true,
      provider: "openai",
      model: "gpt-5.4",
      apiKey: OPENAI_KEY,
    });
    await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });

    const { bucket } = fakeBucket();
    const { storageId, call } = await uploadPhoto(admin, bucket, { bytes: VALID_PNG, contentType: "image/png" });
    const raw: RawAssetPhotoRead = {
      readability: "clear",
      photoNotes: ["Slight glare across bottom barcode."],
      manufacturer: { value: "Dell", status: "clear", sourceText: "DELL", note: null },
      model: { value: null, status: "missing", sourceText: null, note: null },
      categoryName: { value: "Notebooks", status: "clear", sourceText: null, note: null },
      serials: [
        { value: "7X9K2M1", label: "Service Tag", status: "clear", note: null },
        { value: "17283940511", label: "Express Service Code", status: "uncertain", note: "Last digit partially obscured by glare" },
        { value: "7x9k-2m1", label: "Barcode", status: "uncertain", note: "Duplicate of Service Tag" },
      ],
      multipleSerialsNote: null,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(ORIGIN)) return await call(url, init);
      if (url.includes("api.openai.com")) {
        return Response.json({
          id: "resp_photo_1",
          object: "response",
          created_at: 0,
          status: "completed",
          model: "gpt-5.4",
          output: [
            {
              type: "message",
              id: "msg_1",
              status: "completed",
              role: "assistant",
              content: [{ type: "output_text", text: JSON.stringify(raw), annotations: [] }],
            },
          ],
          usage: { input_tokens: 120, output_tokens: 90, total_tokens: 210 },
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { extractionId } = await admin.mutation(api.assetPhotoImport.start, {
      storageId,
      fileName: "service-tag.png",
      contentType: "image/png",
    });
    await t.action(internal.assetPhotoRead.read, { extractionId });

    const loaded = await admin.query(api.assetPhotoImport.get, { extractionId });
    const result = loaded!.extraction.result!;
    // Downgraded from clear -> partial because category and one serial are uncertain.
    expect(result.readability).toBe("partial");
    expect(result.manufacturer).toMatchObject({ value: "Dell", status: "clear" });
    expect(result.model).toMatchObject({
      value: null,
      status: "missing",
      note: expect.stringContaining("No model name"),
    });
    expect(result.categoryName).toMatchObject({
      value: null,
      status: "uncertain",
      note: expect.stringContaining("Notebooks"),
    });
    // Deduplicates 7X9K2M1 and 7x9k-2m1 (keeping the clear one), preserves both distinct serials + multi-serial note.
    expect(result.serials).toHaveLength(2);
    expect(result.serials[0]).toMatchObject({ value: "7X9K2M1", normalized: "7X9K2M1", status: "clear" });
    expect(result.serials[1]).toMatchObject({
      value: "17283940511",
      label: "Express Service Code",
      status: "uncertain",
    });
    expect(result.multipleSerialsNote).toContain("Multiple serial numbers");
  });

  test("covers unreadable labels via Google Gemini without inventing details", async () => {
    const { t, admin } = await bootTwoCompanies();
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      assetPhotoReading: true,
      provider: "gemini",
      model: null,
      apiKey: GEMINI_KEY,
    });
    const { bucket } = fakeBucket();
    const { storageId, call } = await uploadPhoto(admin, bucket);

    const unreadableRaw: RawAssetPhotoRead = {
      readability: "unreadable",
      photoNotes: ["Label is out of focus and heavily obscured by overhead glare."],
      manufacturer: { value: null, status: "missing", sourceText: null, note: null },
      model: { value: null, status: "missing", sourceText: null, note: null },
      categoryName: { value: null, status: "missing", sourceText: null, note: null },
      serials: [],
      multipleSerialsNote: null,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(ORIGIN)) return await call(url, init);
      if (url.includes("generativelanguage.googleapis.com")) {
        return Response.json({
          candidates: [
            {
              finishReason: "STOP",
              content: { parts: [{ text: JSON.stringify(unreadableRaw) }] },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { extractionId } = await admin.mutation(api.assetPhotoImport.start, {
      storageId,
      fileName: "blurry-label.jpg",
      contentType: "image/jpeg",
    });
    await t.action(internal.assetPhotoRead.read, { extractionId });

    const loaded = await admin.query(api.assetPhotoImport.get, { extractionId });
    expect(loaded?.extraction.status).toBe("ready");
    expect(loaded?.extraction.result).toMatchObject({
      readability: "unreadable",
      photoNotes: ["Label is out of focus and heavily obscured by overhead glare."],
      manufacturer: { value: null, status: "missing" },
      model: { value: null, status: "missing" },
      categoryName: { value: null, status: "missing" },
      serials: [],
      multipleSerialsNote: null,
    });
  });

  test("handles provider failures and corrupt images without losing manual asset creation or photo attachment", async () => {
    const { t, admin } = await bootTwoCompanies();
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      assetPhotoReading: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    const { categoryId } = await admin.mutation(api.categories.create, { name: "Monitors", kind: "asset" });
    const { bucket } = fakeBucket();

    // Case 1: Invalid image signature is rejected before hitting the AI provider.
    const bad = await uploadPhoto(admin, bucket, {
      bytes: new TextEncoder().encode("<html>not an image</html>"),
      contentType: "image/jpeg",
    });
    let aiCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(ORIGIN)) return await bad.call(url, init);
      aiCalls += 1;
      throw new Error("should not call provider for invalid signature");
    });
    const { extractionId: badId } = await admin.mutation(api.assetPhotoImport.start, {
      storageId: bad.storageId,
      fileName: "fake.jpg",
      contentType: "image/jpeg",
    });
    await t.action(internal.assetPhotoRead.read, { extractionId: badId });
    expect(aiCalls).toBe(0);
    expect((await admin.query(api.assetPhotoImport.get, { extractionId: badId }))?.extraction).toMatchObject({
      status: "failed",
      error: expect.stringContaining("readable JPEG, PNG, or WebP"),
    });

    // Case 2: Provider returns 429 rate-limit -> read fails cleanly, manual asset save still works & attaches photo!
    vi.restoreAllMocks();
    const good = await uploadPhoto(admin, bucket);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(ORIGIN)) return await good.call(url, init);
      return Response.json({ type: "error", error: { type: "rate_limit_error", message: "Too many requests" } }, { status: 429 });
    });
    const { extractionId } = await admin.mutation(api.assetPhotoImport.start, {
      storageId: good.storageId,
      fileName: "monitor-back.jpg",
      contentType: "image/jpeg",
    });
    await t.action(internal.assetPhotoRead.read, { extractionId });
    expect((await admin.query(api.assetPhotoImport.get, { extractionId }))?.extraction).toMatchObject({
      status: "failed",
      error: expect.stringContaining("rate limiting"),
      hasStoredPhoto: true,
    });

    // Retry re-queues without re-uploading.
    await admin.mutation(api.assetPhotoImport.retry, { extractionId });
    expect((await admin.query(api.assetPhotoImport.get, { extractionId }))?.extraction.status).toBe("reading");

    // Manual asset creation still succeeds and attaches the uploaded photo cleanly.
    const { assetId } = await admin.mutation(api.assets.create, {
      assetTag: "MON-400",
      name: "Dell U2723QE",
      categoryId,
      make: "Dell",
      model: "U2723QE",
      condition: "good",
      status: "in_stock",
      serials: [{ serialRaw: "CN-0812-MON", isPrimary: true }],
      customFields: [],
    });
    const attached = await admin.mutation(api.assetPhotoImport.markApplied, {
      extractionId,
      assetId,
      attachPhoto: true,
    });
    expect(attached.attachmentId).toBeTruthy();
    const gallery = await admin.query(api.attachments.listForOwner, { ownerTable: "assets", assetId });
    expect(gallery.attachments.some((row) => row.fileName === "monitor-back.jpg")).toBe(true);
  });
});
