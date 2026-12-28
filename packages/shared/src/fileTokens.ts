/**
 * Signed tokens for files kept in Cloudflare R2 (bucket bound to the itam-web
 * Worker), so uploaded images never sit in Convex file storage.
 *
 * Convex and the Worker share one secret (`ITAM_FILES_SECRET`):
 * - Convex signs short-lived upload tickets and read URLs. Read URLs for
 *   photos, invoices and tax files expire (12–24 hours); company branding
 *   (logos, favicons) is public anyway, so its links stay permanent.
 * - The Worker checks those, stores bytes in R2, and hands the client a signed
 *   receipt (key, size, sha256, type) that Convex verifies before recording it.
 * - Convex signs delete requests the Worker runs against R2.
 *
 * Keys look like `t/<tenantId>/<purpose>/<random>`, so every file belongs to
 * exactly one company and a whole company can be removed by prefix.
 */
import { base64UrlToBytes, bytesToBase64Url } from "./base64url";

export const FILE_PURPOSES = ["photo", "invoice", "branding", "tax", "app", "export", "contract"] as const;
export type FilePurpose = (typeof FILE_PURPOSES)[number];

/** Installer content types. Browsers send several different ones for the same file, so all are accepted. */
export const APP_INSTALLER_TYPES = [
  "application/x-apple-diskimage",
  "application/x-msdownload",
  "application/x-msi",
  "application/x-msdos-program",
  "application/vnd.ms-appx",
  "application/octet-stream",
  "application/zip",
] as const;

/** Content types the Worker accepts per purpose. Mutations apply their own, stricter checks. */
export const FILE_PURPOSE_TYPES: Record<FilePurpose, readonly string[]> = {
  photo: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif", "image/avif"],
  invoice: ["application/pdf", "image/jpeg", "image/png", "image/webp"],
  branding: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon"],
  /** Tax-exempt certificates an operator attaches (#98). */
  tax: ["application/pdf", "image/jpeg", "image/png", "image/webp"],
  /** Mac and Windows installers the operator publishes (see appDownloads.ts). */
  app: [...APP_INSTALLER_TYPES],
  /** Export center files (CSV, XLSX, PDF reports), written by Convex, never uploaded by a browser. */
  export: ["text/csv", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/pdf"],
  /** Contract PDFs uploaded for storage and optional AI renewal-term reading (#214). */
  contract: ["application/pdf"],
};

/** Upper bound per purpose; mutations may be stricter (favicons are 256 KB). */
export const FILE_PURPOSE_MAX_BYTES: Record<FilePurpose, number> = {
  photo: 25 * 1024 * 1024,
  invoice: 25 * 1024 * 1024,
  branding: 5 * 1024 * 1024,
  tax: 25 * 1024 * 1024,
  /**
   * Installers are read whole into the Worker (128 MB memory), so the cap stays
   * below what one request body can hold. The Worker also caps request bodies at 100 MB.
   */
  app: 80 * 1024 * 1024,
  export: 60 * 1024 * 1024,
  contract: 25 * 1024 * 1024,
};

/**
 * Installers can also go straight to R2 with a presigned URL (fileStore.ts,
 * `/files/direct`), which skips the Worker's body limit. Upload tickets for
 * installers carry this cap; the Worker path still holds to the one above.
 */
export const APP_DIRECT_MAX_BYTES = 500 * 1024 * 1024;

/** How long an upload ticket stays valid. */
export const FILE_UPLOAD_TTL_MS = 15 * 60 * 1000;

/** Uploads come back as `r2.<payload>.<sig>`; anything else is a legacy Convex storage id. */
export const FILE_RECEIPT_PREFIX = "r2.";

export type FileReceipt = { key: string; size: number; sha256: string; contentType: string };

const KEY_PATTERN = /^t\/[a-z0-9]{1,64}\/(photo|invoice|branding|tax|app|export|contract)\/[A-Za-z0-9-]{8,64}$/;
const PREFIX_PATTERN = /^t\/[a-z0-9]{1,64}\/$/;

export function isFileKey(value: string): boolean {
  return KEY_PATTERN.test(value);
}

export function isTenantFilePrefix(value: string): boolean {
  return PREFIX_PATTERN.test(value);
}

export function tenantFilePrefix(tenantId: string): string {
  return `t/${tenantId}/`;
}

export function newFileKey(tenantId: string, purpose: FilePurpose): string {
  return `${tenantFilePrefix(tenantId)}${purpose}/${crypto.randomUUID()}`;
}

export function filePurposeOf(key: string): FilePurpose | null {
  const match = KEY_PATTERN.exec(key);
  return match ? (match[1] as FilePurpose) : null;
}

export function normalizeFileContentType(value: string | null | undefined): string {
  const type = (value ?? "").split(";")[0]!.trim().toLowerCase();
  return type === "image/jpg" ? "image/jpeg" : type;
}

const encoder = new TextEncoder();
const keyCache = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keyCache.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
      "verify",
    ]);
    keyCache.set(secret, key);
  }
  return key;
}

async function sign(secret: string, message: string): Promise<string> {
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(message));
  return bytesToBase64Url(new Uint8Array(signature));
}

async function verify(secret: string, message: string, signature: string): Promise<boolean> {
  let bytes: Uint8Array;
  try {
    bytes = base64UrlToBytes(signature);
  } catch {
    return false;
  }
  // crypto.subtle.verify compares in constant time.
  return await crypto.subtle.verify("HMAC", await hmacKey(secret), bytes as BufferSource, encoder.encode(message));
}

const readMessage = (key: string, expiresAt?: number, name?: string) =>
  (expiresAt === undefined ? `get\n${key}` : `get\n${key}\n${expiresAt}`) + (name ? `\nname\n${name}` : "");

/**
 * The name an installer downloads as (`nidus-desktop-2.0.0-win-x64.exe`).
 * Without it the browser names the file after its random key, with no `.exe`.
 * Only plain names: letters, digits, dot, dash, underscore, space, plus, parentheses.
 */
export function downloadFileName(value: string | null | undefined): string | null {
  const name = (value ?? "").trim();
  if (!name || name.length > 200 || !/^[\w.\- +()]+$/.test(name) || name.startsWith(".")) return null;
  return name;
}
const uploadMessage = (key: string, maxBytes: number, expiresAt: number) => `put\n${key}\n${maxBytes}\n${expiresAt}`;
const receiptMessage = (payload: string) => `receipt\n${payload}`;
const deleteMessage = (body: string) => `delete\n${body}`;

/**
 * Read links for private files expire at a 12-hour boundary at least 12 hours
 * away, so a link is valid for 12–24 hours and stays the same (cacheable) for
 * 12 hours at a time. Branding links are permanent: logos go into emails.
 */
export const FILE_READ_BUCKET_MS = 12 * 60 * 60 * 1000;

export function fileReadExpiry(now: number): number {
  return (Math.floor(now / FILE_READ_BUCKET_MS) + 2) * FILE_READ_BUCKET_MS;
}

/** Installers are public builds, not personal data, so they are stored unencrypted (see fileStore.ts). */
export function isPlainStoredPurpose(key: string) {
  return filePurposeOf(key) === "app";
}

/**
 * Files that always download, never open in the browser, under a file name
 * signed into the link: installers and export center files.
 */
export function isDownloadOnlyPurpose(key: string) {
  const purpose = filePurposeOf(key);
  return purpose === "app" || purpose === "export";
}

function permanentReadPurpose(key: string) {
  return filePurposeOf(key) === "branding";
}

/**
 * A read link. `downloadName` (installers and exports only) is signed into the
 * link and sent back as the download's file name, so a Windows installer saves
 * as `.exe` and an export keeps its `.csv` or `.xlsx` name.
 */
export async function signedFileUrl(origin: string, secret: string, key: string, now = Date.now(), downloadName?: string): Promise<string> {
  const base = `${origin.replace(/\/+$/, "")}/files/${key}`;
  if (permanentReadPurpose(key)) {
    return `${base}?sig=${await sign(secret, readMessage(key))}`;
  }
  const expiresAt = fileReadExpiry(now);
  const name = isDownloadOnlyPurpose(key) ? downloadFileName(downloadName) : null;
  if (name) {
    return `${base}?exp=${expiresAt}&name=${encodeURIComponent(name)}&sig=${await sign(secret, readMessage(key, expiresAt, name))}`;
  }
  return `${base}?exp=${expiresAt}&sig=${await sign(secret, readMessage(key, expiresAt))}`;
}

/**
 * Checks a read link. Returns the expiry (null for a permanent branding link),
 * or false when the link is invalid or has expired.
 */
export async function verifyFileRead(
  secret: string,
  key: string,
  signature: string,
  expires: string | null = null,
  now = Date.now(),
  name: string | null = null,
): Promise<number | null | false> {
  if (!isFileKey(key)) {
    return false;
  }
  if (expires === null || expires === "") {
    return permanentReadPurpose(key) && (await verify(secret, readMessage(key), signature)) ? null : false;
  }
  const expiresAt = Number(expires);
  if (!Number.isSafeInteger(expiresAt) || expiresAt < now || expiresAt > now + 3 * FILE_READ_BUCKET_MS) {
    return false;
  }
  if (name) {
    const clean = isDownloadOnlyPurpose(key) ? downloadFileName(name) : null;
    return clean === name && (await verify(secret, readMessage(key, expiresAt, name), signature)) ? expiresAt : false;
  }
  return (await verify(secret, readMessage(key, expiresAt), signature)) ? expiresAt : false;
}

/**
 * Proof that a request to Convex came through the web Worker. Derived from the
 * shared files secret, so no extra secret has to be deployed. The Worker sends
 * it as `x-itam-worker`; Convex trusts forwarded client IPs and runs the
 * contact form only when it matches.
 */
export async function workerProxyToken(secret: string): Promise<string> {
  return await sign(secret, "worker-proxy\nv1");
}

export async function verifyWorkerProxyToken(secret: string, token: string | null | undefined): Promise<boolean> {
  if (!token || token.length > 200) {
    return false;
  }
  return await verify(secret, "worker-proxy\nv1", token);
}

export async function signedUploadUrl(
  origin: string,
  secret: string,
  ticket: { key: string; maxBytes: number; expiresAt: number },
): Promise<string> {
  const sig = await sign(secret, uploadMessage(ticket.key, ticket.maxBytes, ticket.expiresAt));
  const params = new URLSearchParams({
    k: ticket.key,
    max: String(ticket.maxBytes),
    exp: String(ticket.expiresAt),
    sig,
  });
  return `${origin.replace(/\/+$/, "")}/files/upload?${params}`;
}

export async function verifyUploadTicket(
  secret: string,
  params: URLSearchParams,
  now: number,
): Promise<{ key: string; maxBytes: number } | null> {
  const key = params.get("k") ?? "";
  const maxBytes = Number(params.get("max"));
  const expiresAt = Number(params.get("exp"));
  const sig = params.get("sig") ?? "";
  if (!isFileKey(key) || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isSafeInteger(expiresAt)) {
    return null;
  }
  if (expiresAt < now || !(await verify(secret, uploadMessage(key, maxBytes, expiresAt), sig))) {
    return null;
  }
  return { key, maxBytes };
}

export async function signFileReceipt(secret: string, receipt: FileReceipt): Promise<string> {
  const payload = bytesToBase64Url(encoder.encode(JSON.stringify(receipt)));
  return `${FILE_RECEIPT_PREFIX}${payload}.${await sign(secret, receiptMessage(payload))}`;
}

export async function readFileReceipt(secret: string, token: string): Promise<FileReceipt | null> {
  if (!token.startsWith(FILE_RECEIPT_PREFIX) || token.length > 2000) {
    return null;
  }
  const [payload, sig, extra] = token.slice(FILE_RECEIPT_PREFIX.length).split(".");
  if (!payload || !sig || extra !== undefined || !(await verify(secret, receiptMessage(payload), sig))) {
    return null;
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payload))) as Partial<FileReceipt>;
    if (
      typeof parsed.key !== "string" ||
      !isFileKey(parsed.key) ||
      typeof parsed.size !== "number" ||
      typeof parsed.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(parsed.sha256) ||
      typeof parsed.contentType !== "string"
    ) {
      return null;
    }
    return { key: parsed.key, size: parsed.size, sha256: parsed.sha256, contentType: parsed.contentType };
  } catch {
    return null;
  }
}

/** Body for the Worker's delete endpoint: exact keys and/or whole-company prefixes. */
export type FileDeleteRequest = { keys: string[]; prefixes: string[]; expiresAt: number };

export async function signFileDelete(secret: string, body: string): Promise<string> {
  return await sign(secret, deleteMessage(body));
}

export async function verifyFileDelete(secret: string, body: string, signature: string): Promise<boolean> {
  return await verify(secret, deleteMessage(body), signature);
}

export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
