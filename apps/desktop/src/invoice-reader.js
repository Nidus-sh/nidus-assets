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
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => {
      for (const line of String(chunk).split("\n")) {
        if (line.startsWith("progress: ")) onProgress?.(line.slice("progress: ".length));
      }
    });
    // Reading a long invoice takes a minute or two; give up after five.
    const timer = setTimeout(() => child.kill(), 5 * 60 * 1000);
    child.on("error", () => resolve(null));
    child.on("close", () => {
      clearTimeout(timer);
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

/**
 * @param {{ url: string, contentType: string, assetCategories: string[], stockCategories: string[] }} input
 * @param {(url: string) => boolean} allowed  only Nidus file links are fetched
 * @param {(line: string) => void} onProgress
 */
async function read(input, allowed, onProgress) {
  const extension = TYPES.get(input.contentType);
  if (!extension || typeof input.url !== "string" || !allowed(input.url)) {
    return { ok: false, message: "This file can't be read on this computer." };
  }
  const response = await net.fetch(input.url).catch(() => null);
  if (!response || !response.ok) {
    return { ok: false, message: "The invoice file could not be downloaded. Try again." };
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 25 * 1024 * 1024) {
    return { ok: false, message: "That invoice is too large to read here." };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nidus-invoice-"));
  const file = path.join(dir, `invoice${extension}`);
  try {
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    const names = (/** @type {unknown} */ list) => (Array.isArray(list) ? list.filter((n) => typeof n === "string").slice(0, 200) : []);
    const categories = JSON.stringify({ assetCategories: names(input.assetCategories), stockCategories: names(input.stockCategories) });
    const result = await run([file, input.contentType], categories, onProgress);
    if (!result) return { ok: false, message: "The invoice could not be read on this computer. Try again." };
    return result.ok ? { ok: true, read: result.read } : { ok: false, message: String(result.message ?? "The invoice could not be read.") };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { status, read };
