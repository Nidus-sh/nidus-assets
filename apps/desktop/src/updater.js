// @ts-check
// Installs a new build of the app. The web page finds it (appDownloads:downloads,
// synced from GitHub Releases on Nidus-sh/Nidus or published on Platform console
// → Apps) and hands over the download link with the published size and SHA-256.
// Here the file is downloaded, checked against that SHA-256, and installed:
//   Mac      .zip or .dmg: the app inside must be signed by the same Developer ID
//            team with the same bundle id; it replaces this copy after the app
//            quits, then opens (as the Swift Mac app's updater did).
//   Windows  .exe: the installer runs silently and reopens the app.
//   Linux    .flatpak: saved to Downloads for the person to install.

const { app, net, shell } = require("electron");
const { execFile, spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** @param {string} file @param {string[]} args */
function exec(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(`${stdout}${stderr}`)));
  });
}

/**
 * Streams the file to disk, reporting progress, and returns its SHA-256.
 * @param {string} url @param {string} target @param {number} size @param {(fraction: number) => void} onProgress
 */
async function download(url, target, size, onProgress) {
  const response = await net.fetch(url);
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
  const [ours, theirs, ourId, theirId] = await Promise.all([teamOf(current), teamOf(next), bundleIdOf(current), bundleIdOf(next)]);
  if (!ours || ours !== theirs || !ourId || ourId !== theirId) {
    throw new Error("The update isn't the same app from the same developer. Nothing was changed.");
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
while kill -0 ${process.pid} 2>/dev/null; do sleep 0.2; done
old="$1"; new="$2"
mv "$old" "$old.previous" || exit 1
if /usr/bin/ditto "$new" "$old"; then rm -rf "$old.previous"; else rm -rf "$old"; mv "$old.previous" "$old"; fi
/usr/bin/xattr -dr com.apple.quarantine "$old" 2>/dev/null
/usr/bin/open "$old"
rm -rf "$3"
`,
    { mode: 0o700 },
  );
  spawn("/bin/sh", [script, current, next, work], { detached: true, stdio: "ignore" }).unref();
  app.quit();
}

/** @param {string} file */
function installWindows(file) {
  if (!file.toLowerCase().endsWith(".exe")) {
    shell.showItemInFolder(file);
    return { ok: true, message: "The update was downloaded. Open it to install." };
  }
  // The NSIS installer (one-click, per user): silent, then it reopens the app.
  spawn(file, ["/S", "--force-run"], { detached: true, stdio: "ignore" }).unref();
  app.quit();
  return { ok: true };
}

/** @param {string} file */
function installLinux(file) {
  const saved = path.join(app.getPath("downloads"), path.basename(file));
  fs.copyFileSync(file, saved);
  shell.showItemInFolder(saved);
  return { ok: true, message: "The update was saved to Downloads. Open it or run flatpak install to update." };
}

/**
 * @param {{ url: string, fileName: string, sha256: string, size: number }} release
 * @param {(url: string) => boolean} allowed  only Nidus GitHub release or signed Nidus file links
 * @param {(fraction: number) => void} onProgress
 * @returns {Promise<{ ok: boolean, message?: string }>}
 */
async function install(release, allowed, onProgress) {
  if (!app.isPackaged) return { ok: false, message: "Updates install only in a packaged build." };
  const fileName = path.basename(String(release.fileName ?? ""));
  if (typeof release.url !== "string" || !allowed(release.url) || !/^[0-9a-f]{64}$/i.test(String(release.sha256)) || !fileName) {
    return { ok: false, message: "That update link isn't valid." };
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "nidus-update-"));
  const file = path.join(work, fileName);
  try {
    const digest = await download(release.url, file, Number(release.size) || 0, onProgress);
    if (digest.toLowerCase() !== release.sha256.toLowerCase()) {
      throw new Error("The download didn't match the published release. Nothing was changed.");
    }
    onProgress(1);
    if (process.platform === "darwin") {
      await installMac(file, work);
      return { ok: true };
    }
    return process.platform === "win32" ? installWindows(file) : installLinux(file);
  } catch (error) {
    fs.rmSync(work, { recursive: true, force: true });
    return { ok: false, message: error instanceof Error ? error.message : "The update could not be installed." };
  }
}

module.exports = { install };
