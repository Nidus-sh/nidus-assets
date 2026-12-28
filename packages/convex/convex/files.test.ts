/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import {
  APP_DIRECT_MAX_BYTES,
  handleFileRequest,
  newFileKey,
  presignS3Url,
  readFileReceipt,
  sha256Hex,
  signedFileUrl,
  signedUploadUrl,
  type FileBucket,
  type FileObject,
} from "@itam/shared";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./http.ts",
  "!./entra.ts",
]);

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const CLIENT_B = "33333333-3333-4333-8333-333333333333";
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const OTHER_OID = "56565656-5656-4565-8565-565656565656";

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-admin",
    entraObjectId: ADMIN_OID,
    entraTenantId: TENANT_A,
    displayName: "Ada Admin",
    groupIds: [ADMIN_GROUP],
    source: "graph",
  });
  await t.mutation(internal.tenants.provision, {
    name: "Northwind",
    slug: "northwind",
    entraDirectoryId: TENANT_B,
    clientId: CLIENT_B,
    clientSecret: "northwind-secret",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-other",
    entraObjectId: OTHER_OID,
    entraTenantId: TENANT_B,
    displayName: "Bea North",
    groupIds: [],
    source: "graph",
  });
  return {
    t,
    admin: t.withIdentity({ subject: "ba-admin" }),
    other: t.withIdentity({ subject: "ba-other" }),
  };
}

const ORIGIN = "https://files.test";
const SECRET = "test-files-secret-0123456789abcdef0123456789";
const ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64url");

/** In-memory stand-in for the Worker's R2 binding. */
function fakeBucket() {
  const objects = new Map<string, { bytes: ArrayBuffer; contentType: string }>();
  const bucket: FileBucket = {
    head: async (key) => (objects.has(key) ? {} : null),
    get: async (key): Promise<FileObject | null> => {
      const found = objects.get(key);
      return found
        ? { body: new Blob([found.bytes]).stream(), size: found.bytes.byteLength, httpMetadata: { contentType: found.contentType } }
        : null;
    },
    put: async (key, value, options) => {
      // R2 returns null when the `onlyIf` precondition fails.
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

function worker(bucket: FileBucket, now?: () => number) {
  return (url: string, init?: RequestInit) =>
    handleFileRequest(new Request(url, init), { bucket, secret: SECRET, encryptionKey: ENCRYPTION_KEY, ...(now ? { now } : {}) });
}

async function uploadTo(call: ReturnType<typeof worker>, uploadUrl: string, body: string, type: string) {
  const response = await call(uploadUrl, { method: "POST", headers: { "content-type": type }, body });
  expect(response.status).toBe(200);
  return ((await response.json()) as { storageId: string }).storageId;
}

function useFilesEnv() {
  process.env.ITAM_FILES_ORIGIN = ORIGIN;
  process.env.ITAM_FILES_SECRET = SECRET;
}

afterEach(() => {
  delete process.env.ITAM_FILES_ORIGIN;
  delete process.env.ITAM_FILES_SECRET;
});

test("the Worker refuses to run without an encryption key", async () => {
  const response = await handleFileRequest(new Request(`${ORIGIN}/files/upload`, { method: "POST" }), {
    bucket: fakeBucket().bucket,
    secret: SECRET,
    encryptionKey: null,
  });
  expect(response.status).toBe(503);
});

test("files default to nidus.sh URLs", async () => {
  process.env.ITAM_FILES_SECRET = SECRET;
  const { admin } = await boot();
  const { uploadUrl } = await admin.mutation(api.attachments.generateUploadUrl, {});
  expect(uploadUrl.startsWith("https://nidus.sh/files/upload?")).toBe(true);
});

async function makeAsset(client: ReturnType<Awaited<ReturnType<typeof boot>>["t"]["withIdentity"]>, tag: string) {
  const category = await client.mutation(api.categories.create, { name: `Cat ${tag}`, kind: "asset" });
  const created = await client.mutation(api.assets.create, {
    assetTag: tag,
    categoryId: category.categoryId,
    name: `Asset ${tag}`,
    condition: "good",
    status: "in_stock",
    serials: [],
    customFields: [],
  });
  return created.assetId;
}

describe("R2 file uploads", () => {
  test("a photo goes to R2, not Convex storage, and reads back through a signed URL", async () => {
    useFilesEnv();
    const { t, admin } = await boot();
    const { bucket, objects } = fakeBucket();
    const call = worker(bucket);
    const assetId = await makeAsset(admin, "R2-1");

    const { uploadUrl } = await admin.mutation(api.attachments.generateUploadUrl, {});
    expect(uploadUrl.startsWith(`${ORIGIN}/files/upload?`)).toBe(true);
    const storageId = await uploadTo(call, uploadUrl, "jpeg-bytes", "image/jpeg");
    await admin.mutation(api.attachments.record, {
      ownerTable: "assets",
      assetId,
      storageId,
      kind: "photo",
      fileName: "front.jpg",
      contentType: "image/jpeg",
    });

    expect(objects.size).toBe(1);
    // At rest in R2 the file is ciphertext with a generic type.
    const [atRest] = [...objects.values()];
    expect(atRest!.contentType).toBe("application/octet-stream");
    expect(new TextDecoder().decode(atRest!.bytes)).not.toContain("jpeg-bytes");
    const stored = await t.run(async (ctx) => await ctx.db.system.query("_storage").collect());
    expect(stored).toHaveLength(0);

    const listed = await admin.query(api.attachments.listForOwner, { ownerTable: "assets", assetId });
    const url = listed.attachments[0]!.url!;
    expect(url.startsWith(`${ORIGIN}/files/t/`)).toBe(true);
    const read = await call(url);
    expect(read.status).toBe(200);
    expect(await read.text()).toBe("jpeg-bytes");
    expect(read.headers.get("content-type")).toBe("image/jpeg");
    expect(read.headers.get("content-security-policy")).toContain("sandbox");

    // A blob copied to another key does not decrypt there.
    const [[key, blob]] = [...objects.entries()];
    const otherKey = key!.replace(/[^/]+$/, "00000000-0000-4000-8000-000000000000");
    objects.set(otherKey, blob!);
    const { signedFileUrl } = await import("@itam/shared");
    expect((await call(await signedFileUrl(ORIGIN, SECRET, otherKey))).status).toBe(500);

    // Upload tickets are single use.
    const reuse = await call(uploadUrl, { method: "POST", headers: { "content-type": "image/jpeg" }, body: "again" });
    expect(reuse.status).toBe(409);
    // A tampered signature is refused.
    expect((await call(url.replace(/sig=.*/, "sig=AAAA"))).status).toBe(403);

    // Photo links expire: a day later the same link is refused, and the
    // expiry cannot be pushed out without breaking the signature.
    expect(url).toMatch(/[?&]exp=\d+&sig=/);
    expect(read.headers.get("cache-control")).not.toContain("immutable");
    const later = worker(bucket, () => Date.now() + 25 * 60 * 60 * 1000);
    expect((await later(url)).status).toBe(403);
    const pushed = url.replace(/exp=(\d+)/, (_, exp) => `exp=${Number(exp) + 12 * 60 * 60 * 1000}`);
    expect((await call(pushed)).status).toBe(403);
    // Without an expiry a private file link is refused.
    expect((await call(url.replace(/exp=\d+&/, ""))).status).toBe(403);
  });

  test("an export downloads as an attachment under its signed name; the name cannot be swapped", async () => {
    const { bucket } = fakeBucket();
    const call = worker(bucket);
    const key = newFileKey("tenant1", "export");
    const upload = await signedUploadUrl(ORIGIN, SECRET, { key, maxBytes: 1024, expiresAt: Date.now() + 60_000 });
    await uploadTo(call, upload, "tag,name\nLT-1,Laptop\n", "text/csv;charset=utf-8");
    const url = await signedFileUrl(ORIGIN, SECRET, key, Date.now(), "nidus-acme-assets.csv");
    const response = await call(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="nidus-acme-assets.csv"');
    expect(await response.text()).toContain("LT-1");
    // Stored encrypted, like every private file.
    const stored = await bucket.get(key);
    expect(new TextDecoder().decode(await new Response(stored!.body).arrayBuffer())).not.toContain("LT-1");
    expect((await call(url.replace("nidus-acme-assets.csv", "evil.html"))).status).toBe(403);
    // A browser cannot upload an export: the Worker accepts only the export types.
    const other = await signedUploadUrl(ORIGIN, SECRET, { key: newFileKey("tenant1", "export"), maxBytes: 1024, expiresAt: Date.now() + 60_000 });
    expect((await call(other, { method: "POST", headers: { "content-type": "text/html" }, body: "<script>" })).status).toBe(415);
  });

  test("a plain Convex storage id is refused outside tests", async () => {
    useFilesEnv();
    const { t, admin } = await boot();
    const assetId = await makeAsset(admin, "R2-LEGACY");
    const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob(["x"], { type: "image/jpeg" })));
    delete process.env.ITAM_ALLOW_LEGACY_UPLOADS;
    await expect(
      admin.mutation(api.attachments.record, {
        ownerTable: "assets",
        assetId,
        storageId,
        kind: "photo",
        fileName: "old.jpg",
        contentType: "image/jpeg",
      }),
    ).rejects.toThrow(/not valid/);
  });

  test("two uploads racing on one ticket store the file once", async () => {
    useFilesEnv();
    const { admin } = await boot();
    const { bucket, objects } = fakeBucket();
    // Both requests pass the head() fast path before either writes.
    const racing: FileBucket = { ...bucket, head: async () => null };
    const call = worker(racing);
    const { uploadUrl } = await admin.mutation(api.attachments.generateUploadUrl, {});
    const first = await call(uploadUrl, { method: "POST", headers: { "content-type": "image/jpeg" }, body: "one" });
    const second = await call(uploadUrl, { method: "POST", headers: { "content-type": "image/jpeg" }, body: "two" });
    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(objects.size).toBe(1);
  });

  test("an upload for one company cannot be recorded by another", async () => {
    useFilesEnv();
    const { admin, other } = await boot();
    const call = worker(fakeBucket().bucket);
    await other.mutation(api.categories.create, { name: "Cat", kind: "asset" });
    const { uploadUrl } = await admin.mutation(api.attachments.generateUploadUrl, {});
    const storageId = await uploadTo(call, uploadUrl, "bytes", "image/png");
    const theirs = await makeAsset(other, "R2-2");
    await expect(
      other.mutation(api.attachments.record, {
        ownerTable: "assets",
        assetId: theirs,
        storageId,
        kind: "photo",
        fileName: "x.png",
        contentType: "image/png",
      }),
    ).rejects.toThrow(/not valid/);
  });

  test("a photo ticket cannot be used for an invoice, and forged receipts fail", async () => {
    useFilesEnv();
    const { admin } = await boot();
    const call = worker(fakeBucket().bucket);
    const { uploadUrl } = await admin.mutation(api.attachments.generateUploadUrl, {});
    const storageId = await uploadTo(call, uploadUrl, "bytes", "image/png");
    await expect(
      admin.mutation(api.invoices.save, { storageId, fileName: "inv.png", contentType: "image/png" }),
    ).rejects.toThrow(/not valid/);
    const receipt = (await readFileReceipt(SECRET, storageId))!;
    const forged = `r2.${Buffer.from(JSON.stringify({ ...receipt, size: 1 })).toString("base64url")}.${storageId.split(".")[2]}`;
    await expect(
      admin.mutation(api.attachments.record, {
        ownerTable: "assets",
        assetId: await makeAsset(admin, "R2-3"),
        storageId: forged,
        kind: "photo",
        fileName: "x.png",
        contentType: "image/png",
      }),
    ).rejects.toThrow(/not valid/);
  });

  test("invoices dedupe by content and the duplicate upload is deleted", async () => {
    useFilesEnv();
    const { t, admin } = await boot();
    const call = worker(fakeBucket().bucket);
    const first = await admin.mutation(api.invoices.generateUploadUrl, {});
    const a = await admin.mutation(api.invoices.save, {
      storageId: await uploadTo(call, first.uploadUrl, "%PDF-1 same", "application/pdf"),
      fileName: "a.pdf",
      contentType: "application/pdf",
    });
    const second = await admin.mutation(api.invoices.generateUploadUrl, {});
    const b = await admin.mutation(api.invoices.save, {
      storageId: await uploadTo(call, second.uploadUrl, "%PDF-1 same", "application/pdf"),
      fileName: "b.pdf",
      contentType: "application/pdf",
    });
    expect(a.ok && b.ok && b.reused && b.invoiceId === a.invoiceId).toBe(true);
    const scheduled = await t.run(async (ctx) => await ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.some((job) => job.name.includes("deleteObjects"))).toBe(true);
  });

  test("uploads refuse expired tickets and disallowed types; deletes need a signature", async () => {
    useFilesEnv();
    const { admin } = await boot();
    const { bucket, objects } = fakeBucket();
    const { uploadUrl } = await admin.mutation(api.attachments.generateUploadUrl, {});
    const late = worker(bucket, () => Date.now() + 60 * 60 * 1000);
    expect((await late(uploadUrl, { method: "POST", headers: { "content-type": "image/png" }, body: "x" })).status).toBe(403);
    const call = worker(bucket);
    expect((await call(uploadUrl, { method: "POST", headers: { "content-type": "text/html" }, body: "<b>" })).status).toBe(415);
    await uploadTo(call, uploadUrl, "x", "image/png");
    const body = JSON.stringify({ keys: [...objects.keys()], prefixes: [], expiresAt: Date.now() + 60_000 });
    expect((await call(`${ORIGIN}/files/delete`, { method: "POST", body })).status).toBe(403);
    expect(objects.size).toBe(1);
  });

  test("without R2 configured, uploads fail clearly instead of falling back to Convex storage", async () => {
    process.env.ITAM_FILES_ORIGIN = ORIGIN;
    const { admin } = await boot();
    await expect(admin.mutation(api.attachments.generateUploadUrl, {})).rejects.toThrow(/not set up/);
  });

  test("contract PDFs encrypt in R2, accept PDF only, and cannot cross purposes", async () => {
    useFilesEnv();
    const { admin } = await boot();
    const { bucket, objects } = fakeBucket();
    const call = worker(bucket);
    await admin.mutation(api.companyModules.save, {
      enabled: ["contracts"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      contractReading: true,
      provider: "anthropic",
      model: null,
      apiKey: "sk-ant-test-0000000000001234",
    });
    const { uploadUrl } = await admin.mutation(api.contractImport.generateUploadUrl, {});
    expect((await call(uploadUrl, { method: "POST", headers: { "content-type": "image/png" }, body: "png" })).status).toBe(415);
    const storageId = await uploadTo(call, uploadUrl, "%PDF-1.7 contract body", "application/pdf");
    expect(objects.size).toBe(1);
    const [stored] = [...objects.values()];
    expect(stored!.contentType).toBe("application/octet-stream");
    expect(new TextDecoder().decode(stored!.bytes)).not.toContain("contract body");
    // A contract receipt cannot be recorded as an invoice.
    await admin.mutation(api.companyModules.save, {
      enabled: ["contracts", "invoices"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    await expect(
      admin.mutation(api.invoices.save, { storageId, fileName: "c.pdf", contentType: "application/pdf" }),
    ).rejects.toThrow(/not valid/);
  });
});

describe("direct installer uploads to R2", () => {
  const R2 = { accountId: "acct123", bucket: "nidus-files", accessKeyId: "AKID", secretAccessKey: "r2-secret" };
  const direct = (bucket: FileBucket, withR2 = true) => (url: string, init?: RequestInit) =>
    handleFileRequest(new Request(url, init), { bucket, secret: SECRET, encryptionKey: ENCRYPTION_KEY, direct: withR2 ? R2 : null });
  const ticketFor = async (purpose: "app" | "photo") =>
    signedUploadUrl(ORIGIN, SECRET, { key: newFileKey("platform", purpose), maxBytes: APP_DIRECT_MAX_BYTES, expiresAt: Date.now() + 60_000 });
  const step = (uploadUrl: string, path: string) => uploadUrl.replace("/files/upload?", `${path}?`);
  const presignBody = (size: number, contentType = "application/x-msdownload") => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ size, contentType }),
  });

  test("the signer matches AWS's published Signature Version 4 example", async () => {
    const url = await presignS3Url({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      expiresSeconds: 86400,
      now: Date.UTC(2013, 4, 24),
    });
    expect(url).toMatch(/X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
  });

  test("a large installer gets a presigned PUT for its ticket's key, with the type signed in", async () => {
    const { bucket } = fakeBucket();
    const uploadUrl = await ticketFor("app");
    const key = new URL(uploadUrl).searchParams.get("k")!;
    const response = await direct(bucket)(step(uploadUrl, "/files/direct"), presignBody(120 * 1024 * 1024));
    expect(response.status).toBe(200);
    const { url, headers } = (await response.json()) as { url: string; headers: Record<string, string> };
    const put = new URL(url);
    expect(put.host).toBe("acct123.r2.cloudflarestorage.com");
    expect(decodeURIComponent(put.pathname)).toBe(`/nidus-files/${key}`);
    expect(put.searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host");
    expect(headers).toEqual({ "content-type": "application/x-msdownload" });
  });

  test("presigning refuses other files, oversized or wrong types, and runs only when set up", async () => {
    const { bucket } = fakeBucket();
    const app = await ticketFor("app");
    expect((await direct(bucket, false)(step(app, "/files/direct"), presignBody(10))).status).toBe(503);
    expect((await direct(bucket)(step(await ticketFor("photo"), "/files/direct"), presignBody(10, "image/png"))).status).toBe(400);
    expect((await direct(bucket)(step(app, "/files/direct"), presignBody(APP_DIRECT_MAX_BYTES + 1))).status).toBe(413);
    expect((await direct(bucket)(step(app, "/files/direct"), presignBody(10, "text/html"))).status).toBe(415);
  });

  test("completing hashes what arrived in the bucket and returns the usual receipt", async () => {
    const { bucket, objects } = fakeBucket();
    const uploadUrl = await ticketFor("app");
    const key = new URL(uploadUrl).searchParams.get("k")!;
    const call = direct(bucket);
    expect((await call(step(uploadUrl, "/files/direct/complete"), { method: "POST" })).status).toBe(404);
    const bytes = new TextEncoder().encode("MZ fake installer").buffer as ArrayBuffer;
    objects.set(key, { bytes, contentType: "application/x-msdownload" });
    const response = await call(step(uploadUrl, "/files/direct/complete"), { method: "POST" });
    expect(response.status).toBe(200);
    const { storageId } = (await response.json()) as { storageId: string };
    expect(await readFileReceipt(SECRET, storageId)).toEqual({ key, size: bytes.byteLength, sha256: await sha256Hex(bytes), contentType: "application/x-msdownload" });
    // A presign for a key that already holds a file is refused.
    expect((await call(step(uploadUrl, "/files/direct"), presignBody(10))).status).toBe(409);
  });

  test("a file that arrived with the wrong type is deleted", async () => {
    const { bucket, objects } = fakeBucket();
    const uploadUrl = await ticketFor("app");
    const key = new URL(uploadUrl).searchParams.get("k")!;
    objects.set(key, { bytes: new TextEncoder().encode("<html>").buffer as ArrayBuffer, contentType: "text/html" });
    expect((await direct(bucket)(step(uploadUrl, "/files/direct/complete"), { method: "POST" })).status).toBe(413);
    expect(objects.has(key)).toBe(false);
  });
});

