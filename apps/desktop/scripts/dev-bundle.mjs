// Development runs on a Mac use Electron's own app bundle, which says
// "Electron" in the menu bar and the Dock and has Electron's icon. This renames
// that bundle to "Nidus for IT.app" (the Dock shows the bundle's file name;
// node_modules/electron/path.txt points `electron .` at it), names it "Nidus
// for IT" in the menu bar, and gives it the Nidus icon compiled from
// build/Nidus.icon (with Assets.car, so it follows System Settings →
// Appearance → Icon & widget style like the packaged app). It only touches
// node_modules/electron, runs after install and before `npm start`, and does
// nothing when the bundle is already done or on Windows and Linux.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, copyFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") process.exit(0);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const dist = path.join(root, "node_modules/electron/dist");
const pathFile = path.join(root, "node_modules/electron/path.txt");
const APP_NAME = "Nidus Assets";
const bundle = path.join(dist, `${APP_NAME}.app`);
const legacyBundle = path.join(dist, "Nidus for IT.app");
const stock = path.join(dist, "Electron.app");
// A fresh `install-electron` puts Electron.app back; migrate older dev bundles too.
if (existsSync(stock)) {
  rmSync(bundle, { recursive: true, force: true });
  rmSync(legacyBundle, { recursive: true, force: true });
  renameSync(stock, bundle);
} else if (existsSync(legacyBundle) && !existsSync(bundle)) {
  renameSync(legacyBundle, bundle);
}
if (existsSync(bundle)) writeFileSync(pathFile, `${APP_NAME}.app/Contents/MacOS/Electron`);
const plist = path.join(bundle, "Contents/Info.plist");
const resources = path.join(bundle, "Contents/Resources");
const icon = path.join(root, "build/Nidus.icon");
const marker = path.join(resources, ".nidus-dev-bundle");
if (!existsSync(plist)) process.exit(0);

const stamp = [
  APP_NAME,
  ...[path.join(icon, "icon.json"), ...readdirSync(path.join(icon, "Assets")).map((f) => path.join(icon, "Assets", f))].map(
    (f) => statSync(f).mtimeMs,
  ),
].join(",");
if (existsSync(marker) && readFileSync(marker, "utf8") === stamp) process.exit(0);

const set = (key, value) => execFileSync("/usr/bin/plutil", ["-replace", key, "-string", value, plist]);
set("CFBundleName", APP_NAME);
set("CFBundleDisplayName", APP_NAME);

try {
  const out = mkdtempSync(path.join(tmpdir(), "nidus-icon-"));
  execFileSync("xcrun", [
    "actool", icon, "--compile", out, "--output-format", "human-readable-text",
    "--output-partial-info-plist", path.join(out, "info.plist"), "--app-icon", "Nidus",
    "--include-all-app-icons", "--target-device", "mac", "--minimum-deployment-target", "26.0", "--platform", "macosx",
  ], { stdio: "ignore" });
  copyFileSync(path.join(out, "Assets.car"), path.join(resources, "Assets.car"));
  copyFileSync(path.join(out, "Nidus.icns"), path.join(resources, "electron.icns"));
  set("CFBundleIconName", "Nidus");
  rmSync(out, { recursive: true, force: true });
} catch {
  console.warn("Could not compile build/Nidus.icon (needs Xcode 26 or later); the dev app keeps Electron's icon.");
}

writeFileSync(marker, stamp);
// The edits break Electron's signature; sign it again for this Mac only (ad hoc).
execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "ignore" });

// Tell Launch Services the bundle changed, so the Dock and menu bar pick it up.
execFileSync("/usr/bin/touch", [bundle]);
const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
if (existsSync(lsregister)) execFileSync(lsregister, ["-f", bundle], { stdio: "ignore" });
console.log("Development app bundle: Nidus Assets, with the Nidus icon.");
