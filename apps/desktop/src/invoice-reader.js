// @ts-check
// Reads invoices on a Mac with Apple Intelligence, through the helper in
// native/invoice-reader (the iOS app's on-device reader, built as a command-line
// tool). The web page asks for it through the preload; the file is downloaded
// from Nidus to a temporary file, read here, and deleted. Nothing but the
// result leaves the computer.

const { app, net } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** Where the helper is: bundled under Resources/native, or build/native when running from source. */
function helperPath() {
  const bundled = path.join(process.resourcesPath, "native", "nidus-invoice-reader");
  const local = path.join(__dirname, "..", "build", "native", "nidus-invoice-reader");
  return app.isPackaged ? bundled : local;
}

/**
 * Runs the helper and parses the one JSON line it prints.
 * @param {string[]} args
 * @param {string} input
 * @param {(line: string) => void} [onProgress]
 * @returns {Promise<any>}
 */
function run(args, input, onProgress) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(helperPath(), args, { stdio: ["pipe", "pipe", "pipe"] });
    } catch {
      resolve(null);
      return;
    }
    let out = "";
    let errBuf = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => {
      errBuf += String(chunk);
      const lines = errBuf.split("\n");
      errBuf = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("progress: ")) onProgress?.(line.slice("progress: ".length));
      }
    });
    // Reading a long invoice takes a minute or two; give up after five.
    const timer = setTimeout(() => child.kill(), 5 * 60 * 1000);
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", () => {
      clearTimeout(timer);
      if (errBuf.startsWith("progress: ")) onProgress?.(errBuf.slice("progress: ".length));
      try {
        resolve(JSON.parse(out.trim().split("\n").pop() ?? ""));
      } catch {
        resolve(null);
      }
    });
    child.stdin.end(input);
  });
}

/** @returns {Promise<{ available: boolean, reason?: string }>} */
async function status() {
  if (process.platform !== "darwin" || process.arch !== "arm64" || !fs.existsSync(helperPath())) {
    return { available: false, reason: "Reading invoices on this computer needs a Mac with Apple silicon." };
  }
  const result = await run(["--check"], "");
  return result && typeof result.available === "boolean" ? result : { available: false, reason: "Apple Intelligence is not available right now." };
}

const TYPES = new Map([
  ["application/pdf", ".pdf"],
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
]);

const MAX_INVOICE_BYTES = 25 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60 * 1000;
let readingInvoice = false;

/**
 * @param {Response} response
 * @param {number} maxBytes
 * @returns {Promise<Buffer | "too_large" | null>}
 */
async function readBoundedBuffer(response, maxBytes) {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return "too_large";
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    return buf.byteLength > maxBytes ? "too_large" : buf;
  }
  const reader = response.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return "too_large";
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

/**
 * @param {{ url: string, contentType: string, assetCategories: string[], stockCategories: string[] } | null | undefined} input
 * @param {(url: string) => boolean} allowed  only Nidus file links are fetched
 * @param {(line: string) => void} onProgress
 */
async function read(input, allowed, onProgress) {
  if (!input || typeof input !== "object") {
    return { ok: false, message: "This file can't be read on this computer." };
  }
  const extension = TYPES.get(input.contentType);
  if (!extension || typeof input.url !== "string" || !allowed(input.url)) {
    return { ok: false, message: "This file can't be read on this computer." };
  }
  if (readingInvoice) {
    return { ok: false, message: "Another invoice is already being read on this computer." };
  }
  readingInvoice = true;
  let dir = "";
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    const response = await net.fetch(input.url, { signal: controller.signal }).catch(() => null);
    let bytes = null;
    try {
      if (!response || !response.ok) {
        return { ok: false, message: "The invoice file could not be downloaded. Try again." };
      }
      bytes = await readBoundedBuffer(response, MAX_INVOICE_BYTES);
    } finally {
      clearTimeout(timer);
    }
    if (bytes === "too_large") {
      return { ok: false, message: "That invoice is too large to read here." };
    }
    if (!bytes || bytes.byteLength === 0) {
      return { ok: false, message: "The invoice file could not be downloaded. Try again." };
    }
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nidus-invoice-"));
    const file = path.join(dir, `invoice${extension}`);
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    const names = (/** @type {unknown} */ list) => (Array.isArray(list) ? list.filter((n) => typeof n === "string").slice(0, 200) : []);
    const categories = JSON.stringify({ assetCategories: names(input.assetCategories), stockCategories: names(input.stockCategories) });
    const result = await run([file, input.contentType], categories, onProgress);
    if (!result) return { ok: false, message: "The invoice could not be read on this computer. Try again." };
    return result.ok ? { ok: true, read: result.read } : { ok: false, message: String(result.message ?? "The invoice could not be read.") };
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    readingInvoice = false;
  }
}

module.exports = { status, read };
