// @ts-check
// Installs a new build of the app. The web page finds it (appDownloads:downloads,
// synced from GitHub Releases on Nidus-sh/nidus-assets or published on Platform
// console → Apps) and hands over the download link with the published size and
// SHA-256. Here the file is downloaded, checked against that SHA-256, and installed:
//   Mac      .zip or .dmg: the app inside must be signed by the same Developer ID
//            team with the same bundle id; it replaces this copy after the app
//            quits, then opens (as the Swift Mac app's updater did).
//   Windows  .exe: SHA256SUMS.txt and SHA256SUMS.txt.sig from the same GitHub
//            release tag are verified against the hardcoded Ed25519 public key
//            and the downloaded .exe digest must match the signed manifest entry
//            before the installer runs silently and reopens the app.
//   Linux    .flatpak: saved to Downloads for the person to install.

const electronModule = /** @type {typeof import("electron") | string} */ (require("electron"));
const electronApi = typeof electronModule === "object" && electronModule !== null ? electronModule : null;
const { execFile, spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const pkg = require("../package.json");
const urls = require("./urls");

/**
 * True when running as the Microsoft Store (AppX/MSIX) build. Checks:
 * 1. Electron's `process.windowsStore` flag (AppX package identity),
 * 2. The build-time `nidusDistribution: "microsoft-store"` stamp baked into `dist:win:store`, and
 * 3. Running from the Windows `WindowsApps` package directory.
 * @param {{ windowsStore?: boolean, platform?: string, execPath?: string }} [proc]
 * @param {{ nidusDistribution?: string }} [meta]
 * @returns {boolean}
 */
function isWindowsStoreBuild(proc = process, meta = /** @type {{ nidusDistribution?: string }} */ (pkg)) {
  if (/** @type {{ windowsStore?: boolean }} */ (proc).windowsStore) return true;
  if (meta?.nidusDistribution === "microsoft-store") return true;
  if (proc.platform === "win32" && /[\\/]WindowsApps[\\/]/i.test(String(proc.execPath ?? ""))) return true;
  return false;
}

/**
 * Ed25519 public key (SPKI PEM) paired with the GitHub Actions secret
 * `DESKTOP_UPDATE_SIGNING_KEY` used to sign `SHA256SUMS.txt` on desktop releases.
 */
const UPDATE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAgVLbmqYsnaRINGb4HEWfxHz9Jzy7bMhDJQTJk8BG0uQ=
-----END PUBLIC KEY-----`;

const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_SIGNATURE_BYTES = 4096;
const ED25519_SIGNATURE_LENGTH = 64;

/** @param {string} file @param {string[]} args */
function exec(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) =>
      error ? reject(new Error(stderr || error.message)) : resolve(`${stdout}${stderr}`),
    );
  });
}

/**
 * Streams the file to disk, reporting progress, and returns its SHA-256.
 * @param {string} url @param {string} target @param {number} size @param {(fraction: number) => void} onProgress
 * @param {typeof fetch} [fetchImpl]
 */
async function download(url, target, size, onProgress, fetchImpl) {
  const doFetch = fetchImpl ?? electronApi?.net.fetch;
  if (!doFetch) throw new Error("Network downloads are unavailable.");
  const response = await doFetch(url);
  if (!response.ok || !response.body) throw new Error(`The download failed (${response.status}).`);
  const expectedSize = size > 0 ? size : Number(response.headers.get("content-length")) || 0;
  const hash = crypto.createHash("sha256");
  const out = fs.createWriteStream(target);
  let received = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
    received += value.byteLength;
    if (!out.write(value)) await new Promise((resolve) => out.once("drain", () => resolve(undefined)));
    if (expectedSize > 0) onProgress(Math.min(0.99, received / expectedSize));
  }
  await new Promise((resolve, reject) => out.end((/** @type {any} */ error) => (error ? reject(error) : resolve(undefined))));
  return hash.digest("hex");
}

/**
 * Derives the `SHA256SUMS.txt` and `SHA256SUMS.txt.sig` URLs from the same
 * GitHub release tag directory as `releaseUrl`, validating every URL with
 * `urls.isGitHubReleaseUrl()`.
 * @param {string} releaseUrl
 * @returns {{ sumsUrl: string, sigUrl: string }}
 */
function manifestUrlsForRelease(releaseUrl) {
  if (!urls.isGitHubReleaseUrl(releaseUrl)) {
    throw new Error("Windows updates must come from a verified GitHub release.");
  }
  const parsed = new URL(releaseUrl);
  const slash = parsed.pathname.lastIndexOf("/");
  if (slash <= 0) {
    throw new Error("Windows updates must come from a verified GitHub release.");
  }
  const dir = parsed.pathname.slice(0, slash + 1);
  const sumsUrl = `${parsed.origin}${dir}SHA256SUMS.txt`;
  const sigUrl = `${parsed.origin}${dir}SHA256SUMS.txt.sig`;
  if (!urls.isGitHubReleaseUrl(sumsUrl) || !urls.isGitHubReleaseUrl(sigUrl)) {
    throw new Error("The release checksum URLs aren't valid.");
  }
  return { sumsUrl, sigUrl };
}

/**
 * Parses GNU `sha256sum` output (`<hex>  <filename>`) into a basename -> lowercase sha256 map.
 * @param {string} text
 * @returns {Map<string, string>}
 */
function parseSha256Sums(text) {
  /** @type {Map<string, string>} */
  const entries = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    const rawName = match[2].trim();
    const baseName = rawName.split(/[\\/]/).pop()?.trim();
    if (baseName) entries.set(baseName, hash);
  }
  return entries;
}

/**
 * Downloads a small verification artifact (`SHA256SUMS.txt` or `.sig`) with a strict byte cap.
 * @param {string} url
 * @param {number} maxBytes
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<Buffer>}
 */
async function fetchSmallBuffer(url, maxBytes, fetchImpl) {
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`Could not download update signature metadata (${response.status}).`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
    throw new Error("The update signature metadata has an unexpected size.");
  }
  return bytes;
}

/**
 * Verifies the Ed25519 signature over `SHA256SUMS.txt` and confirms `actualDigest`
 * matches the signed manifest entry for `fileName`. Fails closed on any mismatch or error.
 * @param {Buffer} sumsBuffer
 * @param {string} sigBase64
 * @param {string} fileName
 * @param {string} actualDigest
 * @param {string} [publicKeyPem]
 */
function verifySignedManifest(sumsBuffer, sigBase64, fileName, actualDigest, publicKeyPem = UPDATE_PUBLIC_KEY) {
  const key = publicKeyPem.trim();
  if (!key || !key.includes("BEGIN PUBLIC KEY")) {
    throw new Error("Update signature verification isn't configured in this build. Download the update manually.");
  }
  const trimmedSig = sigBase64.replace(/\s+/g, "");
  if (!trimmedSig || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmedSig)) {
    throw new Error("The update signature isn't valid. Nothing was changed.");
  }
  const sigBuffer = Buffer.from(trimmedSig, "base64");
  if (sigBuffer.byteLength !== ED25519_SIGNATURE_LENGTH) {
    throw new Error("The update signature isn't valid. Nothing was changed.");
  }
  let valid = false;
  try {
    valid = crypto.verify(null, sumsBuffer, key, sigBuffer);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new Error("The update's signature isn't valid. Nothing was changed.");
  }
  const entries = parseSha256Sums(sumsBuffer.toString("utf8"));
  const expected = entries.get(fileName);
  if (!expected || !/^[0-9a-f]{64}$/i.test(actualDigest)) {
    throw new Error("The downloaded update isn't listed in the signed release manifest. Nothing was changed.");
  }
  const expectedBuf = Buffer.from(expected.toLowerCase(), "hex");
  const actualBuf = Buffer.from(actualDigest.toLowerCase(), "hex");
  if (expectedBuf.byteLength !== actualBuf.byteLength || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new Error("The downloaded update didn't match the signed release checksum. Nothing was changed.");
  }
}

/**
 * Downloads and verifies `SHA256SUMS.txt` and `SHA256SUMS.txt.sig` from the
 * same GitHub release tag directory as `releaseUrl`.
 * @param {string} releaseUrl
 * @param {string} fileName
 * @param {string} actualDigest
 * @param {{ fetchImpl?: typeof fetch, publicKey?: string }} [options]
 */
async function verifyWindowsRelease(releaseUrl, fileName, actualDigest, options = {}) {
  const doFetch = options.fetchImpl ?? electronApi?.net.fetch;
  if (!doFetch) throw new Error("Network downloads are unavailable.");
  const { sumsUrl, sigUrl } = manifestUrlsForRelease(releaseUrl);
  const [sumsBuffer, sigRaw] = await Promise.all([
    fetchSmallBuffer(sumsUrl, MAX_MANIFEST_BYTES, doFetch),
    fetchSmallBuffer(sigUrl, MAX_SIGNATURE_BYTES, doFetch),
  ]);
  verifySignedManifest(sumsBuffer, sigRaw.toString("utf8"), fileName, actualDigest, options.publicKey ?? UPDATE_PUBLIC_KEY);
}

/** The Developer ID team of a signed app bundle. @param {string} bundle */
async function teamOf(bundle) {
  const info = /** @type {string} */ (await exec("/usr/bin/codesign", ["-dv", "--verbose=4", bundle]).catch(() => ""));
  return /TeamIdentifier=(\w+)/.exec(info)?.[1] ?? null;
}

/** @param {string} bundle */
async function bundleIdOf(bundle) {
  const value = /** @type {string} */ (await exec("/usr/bin/defaults", ["read", path.join(bundle, "Contents", "Info"), "CFBundleIdentifier"]).catch(() => ""));
  return value.trim() || null;
}

/** @param {string} bundle */
async function shortVersionOf(bundle) {
  const value = /** @type {string} */ (await exec("/usr/bin/defaults", ["read", path.join(bundle, "Contents", "Info"), "CFBundleShortVersionString"]).catch(() => ""));
  return value.trim() || null;
}

/** @param {string} a @param {string} b */
function compareSemver(a, b) {
  const parts = (/** @type {string} */ v) => v.split(/[-+]/)[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** @param {string} file @param {string} work */
async function installMac(file, work) {
  const current = path.resolve(process.execPath, "..", "..", "..");
  if (!current.endsWith(".app")) throw new Error("Only an installed copy of the app can update itself.");
  const source = path.join(work, "source");
  fs.mkdirSync(source);
  if (file.toLowerCase().endsWith(".dmg")) {
    const mount = path.join(work, "mount");
    fs.mkdirSync(mount);
    await exec("/usr/bin/hdiutil", ["attach", file, "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount]);
    try {
      const inside = fs.readdirSync(mount).find((name) => name.endsWith(".app"));
      if (!inside) throw new Error("The update has no app inside.");
      await exec("/usr/bin/ditto", [path.join(mount, inside), path.join(source, inside)]);
    } finally {
      await exec("/usr/bin/hdiutil", ["detach", mount, "-force"]).catch(() => undefined);
    }
  } else {
    await exec("/usr/bin/ditto", ["-x", "-k", file, source]);
  }
  const name = fs.readdirSync(source).find((entry) => entry.endsWith(".app"));
  if (!name) throw new Error("The update has no app inside.");
  const next = path.join(source, name);
  await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", next]).catch(() => {
    throw new Error("The update's signature isn't valid. Nothing was changed.");
  });
  const [ours, theirs, ourId, theirId, ourVer, theirVer] = await Promise.all([
    teamOf(current),
    teamOf(next),
    bundleIdOf(current),
    bundleIdOf(next),
    shortVersionOf(current),
    shortVersionOf(next),
  ]);
  if (!ours || ours !== theirs || !ourId || ourId !== theirId) {
    throw new Error("The update isn't the same app from the same developer. Nothing was changed.");
  }
  if (!theirVer || compareSemver(theirVer, "2.0.0") < 0 || (ourVer && compareSemver(theirVer, ourVer) < 0)) {
    throw new Error("The update is older than the installed version. Nothing was changed.");
  }
  try {
    fs.accessSync(path.dirname(current), fs.constants.W_OK);
  } catch {
    throw new Error(`The app's folder (${path.dirname(current)}) can't be written. Download the update from Get apps instead.`);
  }
  // Swap after this process exits; roll back if the copy fails; then reopen.
  const script = path.join(work, "swap.sh");
  fs.writeFileSync(
    script,
    `#!/bin/sh
tries=0
while kill -0 ${process.pid} 2>/dev/null; do
  tries=$((tries + 1))
  if [ "$tries" -ge 300 ]; then rm -rf "$3"; exit 1; fi
  sleep 0.2
done
old="$1"; new="$2"
rm -rf "$old.previous"
if ! mv "$old" "$old.previous"; then rm -rf "$3"; exit 1; fi
if /usr/bin/ditto "$new" "$old"; then rm -rf "$old.previous"; else rm -rf "$old"; mv "$old.previous" "$old"; fi
/usr/bin/xattr -dr com.apple.quarantine "$old" 2>/dev/null
/usr/bin/open "$old"
rm -rf "$3"
`,
    { mode: 0o700 },
  );
  spawn("/bin/sh", [script, current, next, work], { detached: true, stdio: "ignore" }).unref();
  electronApi?.app.quit();
}

/**
 * @param {string} file
 * @param {{
 *   spawnImpl?: typeof spawn,
 *   quit?: () => void,
 *   showItemInFolder?: (fullPath: string) => void,
 * }} [deps]
 */
function installWindows(file, deps = {}) {
  if (!file.toLowerCase().endsWith(".exe")) {
    const reveal = deps.showItemInFolder ?? electronApi?.shell.showItemInFolder;
    reveal?.(file);
    return { ok: true, message: "The update was downloaded. Open it to install." };
  }
  // The NSIS installer (one-click, per user): silent, then it reopens the app.
  const runSpawn = deps.spawnImpl ?? spawn;
  runSpawn(file, ["/S", "--force-run"], { detached: true, stdio: "ignore" }).unref();
  const quit = deps.quit ?? (() => electronApi?.app.quit());
  quit();
  return { ok: true };
}

/** @param {string} file */
function installLinux(file) {
  if (!electronApi) throw new Error("Downloads folder is unavailable.");
  const saved = path.join(electronApi.app.getPath("downloads"), path.basename(file));
  fs.copyFileSync(file, saved);
  electronApi.shell.showItemInFolder(saved);
  return { ok: true, message: "The update was saved to Downloads. Open it or run flatpak install to update." };
}

/**
 * @param {{ url: string, fileName: string, sha256: string, size: number }} release
 * @param {(url: string) => boolean} allowed  on Windows, only Nidus GitHub release links
 * @param {(fraction: number) => void} onProgress
 * @param {{
 *   isPackaged?: boolean,
 *   platform?: NodeJS.Platform,
 *   windowsStore?: boolean,
 *   fetchImpl?: typeof fetch,
 *   publicKey?: string,
 *   tmpDir?: string,
 *   spawnImpl?: typeof spawn,
 *   quit?: () => void,
 *   showItemInFolder?: (fullPath: string) => void,
 * }} [deps]
 * @returns {Promise<{ ok: boolean, message?: string }>}
 */
async function install(release, allowed, onProgress, deps = {}) {
  const windowsStore = deps.windowsStore ?? isWindowsStoreBuild();
  if (windowsStore) {
    return { ok: false, message: "Updates are handled automatically by the Microsoft Store." };
  }
  const isPackaged = deps.isPackaged ?? Boolean(electronApi?.app.isPackaged);
  if (!isPackaged) return { ok: false, message: "Updates install only in a packaged build." };
  if (!release || typeof release !== "object") {
    return { ok: false, message: "That update link isn't valid." };
  }
  const fileName = path.basename(String(release.fileName ?? ""));
  if (typeof release.url !== "string" || !allowed(release.url) || !/^[0-9a-f]{64}$/i.test(String(release.sha256)) || !fileName) {
    return { ok: false, message: "That update link isn't valid." };
  }
  const platform = deps.platform ?? process.platform;
  if (platform === "win32" && !urls.isGitHubReleaseUrl(release.url)) {
    return { ok: false, message: "Windows updates must come from a verified GitHub release." };
  }
  const work = fs.mkdtempSync(path.join(deps.tmpDir ?? os.tmpdir(), "nidus-update-"));
  const file = path.join(work, fileName);
  try {
    const digest = await download(release.url, file, Number(release.size) || 0, onProgress, deps.fetchImpl);
    if (digest.toLowerCase() !== release.sha256.toLowerCase()) {
      throw new Error("The download didn't match the published release. Nothing was changed.");
    }
    if (platform === "win32") {
      await verifyWindowsRelease(release.url, fileName, digest, {
        fetchImpl: deps.fetchImpl,
        publicKey: deps.publicKey,
      });
    }
    onProgress(1);
    if (platform === "darwin") {
      await installMac(file, work);
      return { ok: true };
    }
    if (platform === "win32") {
      return installWindows(file, deps);
    }
    const linuxResult = installLinux(file);
    fs.rmSync(work, { recursive: true, force: true });
    return linuxResult;
  } catch (error) {
    fs.rmSync(work, { recursive: true, force: true });
    return { ok: false, message: error instanceof Error ? error.message : "The update could not be installed." };
  }
}

module.exports = {
  UPDATE_PUBLIC_KEY,
  compareSemver,
  install,
  installWindows,
  isWindowsStoreBuild,
  manifestUrlsForRelease,
  parseSha256Sums,
  verifySignedManifest,
  verifyWindowsRelease,
};
