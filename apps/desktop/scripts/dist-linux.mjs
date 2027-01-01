// @ts-check
// Builds a self-contained Linux .flatpak bundle with AppStream metadata,
// hicolor icons (16–512px), and Flathub's runtime-repo embedded so GNOME
// Software, KDE Discover, and `flatpak install` can fetch org.freedesktop.Platform
// automatically and display the full app listing.
//
// Usage: node scripts/dist-linux.mjs [--x64 | --arm64]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "..", "..");

export const FLATHUB_REPO_URL = "https://dl.flathub.org/repo/flathub.flatpakrepo";
export const FLATPAK_BRANCH = "stable";
export const ICON_SIZES = [16, 32, 48, 64, 128, 256, 512];

export const FINISH_ARGS = [
  "--share=ipc",
  "--socket=wayland",
  "--socket=fallback-x11",
  "--device=dri",
  "--socket=pulseaudio",
  "--share=network",
  "--filesystem=xdg-download",
  "--talk-name=org.freedesktop.Notifications",
  "--talk-name=org.freedesktop.secrets",
  "--env=XCURSOR_PATH=/run/host/user-share/icons:/run/host/share/icons",
];

/** @param {string} arch */
export function resolveArch(arch) {
  if (arch === "x64" || arch === "x86_64") {
    return { arch: "x64", flatpakArch: "x86_64", unpackedDir: "linux-unpacked" };
  }
  if (arch === "arm64" || arch === "aarch64") {
    return { arch: "arm64", flatpakArch: "aarch64", unpackedDir: "linux-arm64-unpacked" };
  }
  throw new Error(`Unsupported Linux arch: ${arch} (expected x64 or arm64)`);
}

/** @param {{ appId: string, productName: string, synopsis: string, executableName: string }} opts */
export function buildDesktopEntry({ appId, productName, synopsis, executableName }) {
  return [
    "[Desktop Entry]",
    `Name=${productName}`,
    `Comment=${synopsis}`,
    `Exec=${executableName} %U`,
    "Terminal=false",
    "Type=Application",
    `Icon=${appId}`,
    `StartupWMClass=${executableName}`,
    "StartupNotify=true",
    "Categories=Office;Utility;",
    "Keywords=IT;ITAM;assets;inventory;Nidus;",
    "",
  ].join("\n");
}

/** @param {{ appId: string, executableName: string }} opts */
export function buildWrapperScript({ appId, executableName }) {
  return [
    "#!/bin/sh",
    'export TMPDIR="$XDG_RUNTIME_DIR/app/$FLATPAK_ID"',
    `exec zypak-wrapper "/app/lib/${appId}/${executableName}" --ozone-platform-hint=auto "$@"`,
    "",
  ].join("\n");
}

/**
 * Ensures the top `<release>` element matches `version` so package.json bumps
 * never leave stale release metadata in the AppStream XML.
 * @param {string} xml
 * @param {string} version
 * @param {string} [today]
 */
export function syncMetainfoVersion(xml, version, today = new Date().toISOString().slice(0, 10)) {
  const match = xml.match(/<release\s+version="([^"]+)"\s+date="([^"]+)"\s*\/>/);
  if (!match || match[1] === version) return xml;
  return xml.replace(match[0], `<release version="${version}" date="${today}" />`);
}

/**
 * @param {{
 *   appId: string,
 *   executableName: string,
 *   runtimeVersion: string,
 *   baseVersion: string,
 *   stageDir: string,
 *   unpackedDir: string,
 * }} opts
 */
export function buildManifest({ appId, executableName, runtimeVersion, baseVersion, stageDir, unpackedDir }) {
  return {
    id: appId,
    runtime: "org.freedesktop.Platform",
    "runtime-version": runtimeVersion,
    sdk: "org.freedesktop.Sdk",
    base: "org.electronjs.Electron2.BaseApp",
    "base-version": baseVersion,
    branch: FLATPAK_BRANCH,
    command: executableName,
    "separate-locales": false,
    "finish-args": FINISH_ARGS,
    "build-options": {
      "no-debuginfo": true,
      strip: false,
    },
    modules: [
      {
        name: executableName,
        buildsystem: "simple",
        "build-commands": [
          `install -Dm755 ${executableName}.sh /app/bin/${executableName}`,
          `mkdir -p /app/lib/${appId}`,
          `cp -a app/. /app/lib/${appId}/`,
          `install -Dm644 ${appId}.desktop /app/share/applications/${appId}.desktop`,
          `install -Dm644 ${appId}.metainfo.xml /app/share/metainfo/${appId}.metainfo.xml`,
          `install -Dm644 copyright /app/share/doc/${appId}/copyright`,
          `for s in ${ICON_SIZES.join(" ")}; do install -Dm644 icons/\${s}x\${s}.png /app/share/icons/hicolor/\${s}x\${s}/apps/${appId}.png; done`,
        ],
        sources: [
          { type: "dir", path: stageDir },
          { type: "dir", path: unpackedDir, dest: "app" },
        ],
      },
    ],
  };
}

/** @param {string} cmd @param {string[]} args @param {string} [cwd] */
function run(cmd, args, cwd = desktopDir) {
  execFileSync(cmd, args, { cwd, stdio: "inherit" });
}

/** @param {string} flatpakArch @param {string} runtimeVersion */
function hasUserSdk(flatpakArch, runtimeVersion) {
  try {
    execFileSync("flatpak", ["info", "--user", `org.freedesktop.Sdk/${flatpakArch}/${runtimeVersion}`], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function main() {
  const arg = process.argv.slice(2).find((a) => a === "--x64" || a === "--arm64");
  const { arch, flatpakArch, unpackedDir: unpackedRel } = resolveArch(
    arg ? arg.slice(2) : process.arch === "arm64" ? "arm64" : "x64",
  );

  const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, "package.json"), "utf8"));
  const appId = pkg.build.appId;
  const productName = pkg.build.productName;
  const executableName = pkg.build.executableName;
  const synopsis = pkg.build.linux.synopsis;
  const runtimeVersion = pkg.build.flatpak.runtimeVersion;
  const baseVersion = pkg.build.flatpak.baseVersion;

  const scannerBundle = path.join(desktopDir, "build", "network-scanner.cjs");
  if (!fs.existsSync(scannerBundle)) {
    const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
    run(pnpm, ["--filter", "@itam/network-scanner", "build:desktop"], repoRoot);
  }

  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  run(npx, ["electron-builder", "--linux", "dir", `--${arch}`, "--publish", "never"]);

  const unpackedDir = path.join(desktopDir, "dist", unpackedRel);
  if (!fs.existsSync(path.join(unpackedDir, executableName))) {
    throw new Error(`Expected Electron binary at ${path.join(unpackedDir, executableName)}`);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "nidus-flatpak-"));
  const stageDir = path.join(workDir, "stage");
  const buildDir = path.join(workDir, "build");
  const repoDir = path.join(workDir, "repo");
  const stateDir = path.join(workDir, "state");
  fs.mkdirSync(path.join(stageDir, "icons"), { recursive: true });

  try {
    fs.writeFileSync(
      path.join(stageDir, `${executableName}.sh`),
      buildWrapperScript({ appId, executableName }),
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(stageDir, `${appId}.desktop`),
      buildDesktopEntry({ appId, productName, synopsis, executableName }),
    );
    const metainfoSrc = path.join(desktopDir, "build", "flatpak", `${appId}.metainfo.xml`);
    const metainfoXml = syncMetainfoVersion(fs.readFileSync(metainfoSrc, "utf8"), pkg.version);
    fs.writeFileSync(path.join(stageDir, `${appId}.metainfo.xml`), metainfoXml);
    fs.copyFileSync(path.join(repoRoot, "LICENSE"), path.join(stageDir, "copyright"));

    for (const size of ICON_SIZES) {
      const src = path.join(desktopDir, "build", "icons", `${size}x${size}.png`);
      if (!fs.existsSync(src)) throw new Error(`Missing Linux icon ${src}`);
      fs.copyFileSync(src, path.join(stageDir, "icons", `${size}x${size}.png`));
    }

    const manifestPath = path.join(workDir, `${appId}.json`);
    const manifest = buildManifest({
      appId,
      executableName,
      runtimeVersion,
      baseVersion,
      stageDir,
      unpackedDir,
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const builderArgs = [
      ...(hasUserSdk(flatpakArch, runtimeVersion) ? ["--user"] : []),
      "--force-clean",
      "--disable-cache",
      `--state-dir=${stateDir}`,
      `--arch=${flatpakArch}`,
      `--repo=${repoDir}`,
      `--default-branch=${FLATPAK_BRANCH}`,
      buildDir,
      manifestPath,
    ];
    run("flatpak-builder", builderArgs, workDir);

    const appInfoXml = path.join(buildDir, "files", "share", "app-info", "xmls", `${appId}.xml.gz`);
    const appInfoIcon = path.join(buildDir, "files", "share", "app-info", "icons", "flatpak", "128x128", `${appId}.png`);
    if (!fs.existsSync(appInfoXml)) {
      throw new Error(`AppStream composition did not produce ${appInfoXml}`);
    }
    if (!fs.existsSync(appInfoIcon)) {
      throw new Error(`AppStream composition did not produce ${appInfoIcon}`);
    }

    const bundlePath = path.join(desktopDir, "dist", `nidus-desktop-${pkg.version}-linux-${arch}.flatpak`);
    run(
      "flatpak",
      [
        "build-bundle",
        `--arch=${flatpakArch}`,
        `--runtime-repo=${FLATHUB_REPO_URL}`,
        repoDir,
        bundlePath,
        appId,
        FLATPAK_BRANCH,
      ],
      workDir,
    );
    console.log(`Built ${bundlePath}`);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
