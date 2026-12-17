// @ts-check
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const desktopDir = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, "package.json"), "utf8"));

/** @returns {Promise<typeof import("../scripts/dist-linux.mjs")>} */
function loadDistLinux() {
  return import(pathToFileURL(path.join(desktopDir, "scripts", "dist-linux.mjs")).href);
}

/** Reads width and height from a PNG IHDR chunk. @param {string} file */
function pngSize(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${file} must be a PNG`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test("hicolor Linux icon set has all required sizes <= 512px", async () => {
  const { ICON_SIZES } = await loadDistLinux();
  for (const size of ICON_SIZES) {
    assert.ok(size <= 512, "Flatpak forbids icons larger than 512px");
    const file = path.join(desktopDir, "build", "icons", `${size}x${size}.png`);
    assert.ok(fs.existsSync(file), `Missing ${file}`);
    assert.deepEqual(pngSize(file), { width: size, height: size });
  }
});

test("AppStream metainfo XML has complete metadata for GNOME Software", () => {
  const appId = pkg.build.appId;
  const xmlPath = path.join(desktopDir, "build", "flatpak", `${appId}.metainfo.xml`);
  const xml = fs.readFileSync(xmlPath, "utf8");

  assert.match(xml, new RegExp(`<id>${appId.replace(/\./g, "\\.")}</id>`));
  assert.match(xml, new RegExp(`<name>${pkg.build.productName}</name>`));
  assert.match(xml, /<summary>[^<]+<\/summary>/);
  assert.match(xml, /<metadata_license>CC0-1\.0<\/metadata_license>/);
  assert.match(xml, /<project_license>AGPL-3\.0-or-later<\/project_license>/);
  assert.match(xml, /<developer id="sh\.nidus">/);
  assert.match(xml, new RegExp(`<launchable type="desktop-id">${appId.replace(/\./g, "\\.")}\\.desktop</launchable>`));
  for (const name of ["dashboard.png", "assets.png", "inventory.png"]) {
    const file = path.join(desktopDir, "build", "flatpak", "screenshots", name);
    assert.ok(fs.existsSync(file), `Missing screenshot ${file}`);
    const { width, height } = pngSize(file);
    assert.match(
      xml,
      new RegExp(`<image type="source" width="${width}" height="${height}">https://raw\\.githubusercontent\\.com/Nidus-sh/nidus-assets/main/apps/desktop/build/flatpak/screenshots/${name}</image>`),
    );
  }
  assert.match(xml, /<url type="homepage">https:\/\/nidus\.sh<\/url>/);
  assert.match(xml, /<content_rating type="oars-1\.1"\s*\/>/);
  assert.match(xml, /<recommends>[\s\S]*<control>keyboard<\/control>[\s\S]*<control>pointing<\/control>/);
  assert.match(xml, /<requires>[\s\S]*<display_length/);
  assert.match(xml, new RegExp(`<release version="${pkg.version.replace(/\./g, "\\.")}" date="\\d{4}-\\d{2}-\\d{2}"\\s*/>`));
});

test("dist-linux helpers produce valid manifest, desktop entry, wrapper, and synced metainfo", async () => {
  const {
    FLATHUB_REPO_URL,
    FLATPAK_BRANCH,
    resolveArch,
    buildDesktopEntry,
    buildWrapperScript,
    buildManifest,
    syncMetainfoVersion,
  } = await loadDistLinux();

  assert.equal(FLATHUB_REPO_URL, "https://dl.flathub.org/repo/flathub.flatpakrepo");
  assert.equal(FLATPAK_BRANCH, "stable");
  assert.deepEqual(resolveArch("x64"), { arch: "x64", flatpakArch: "x86_64", unpackedDir: "linux-unpacked" });
  assert.deepEqual(resolveArch("arm64"), { arch: "arm64", flatpakArch: "aarch64", unpackedDir: "linux-arm64-unpacked" });
  assert.throws(() => resolveArch("ia32"));

  const desktop = buildDesktopEntry({
    appId: "sh.nidus.app.prod",
    productName: "Nidus for IT",
    synopsis: "IT asset and inventory management",
    executableName: "nidus-desktop",
  });
  assert.match(desktop, /^Name=Nidus for IT$/m);
  assert.match(desktop, /^Icon=sh\.nidus\.app\.prod$/m);
  assert.match(desktop, /^Exec=nidus-desktop %U$/m);
  assert.match(desktop, /^StartupWMClass=nidus-desktop$/m);

  const wrapper = buildWrapperScript({ appId: "sh.nidus.app.prod", executableName: "nidus-desktop" });
  assert.match(wrapper, /exec zypak-wrapper "\/app\/lib\/sh\.nidus\.app\.prod\/nidus-desktop" --ozone-platform-hint=auto "\$@"/);

  const manifest = buildManifest({
    appId: "sh.nidus.app.prod",
    executableName: "nidus-desktop",
    runtimeVersion: "25.08",
    baseVersion: "25.08",
    stageDir: "/tmp/stage",
    unpackedDir: "/tmp/unpacked",
  });
  assert.equal(manifest.id, "sh.nidus.app.prod");
  assert.equal(manifest.branch, "stable");
  assert.ok(manifest["finish-args"].includes("--socket=wayland"));
  assert.ok(manifest["finish-args"].includes("--socket=fallback-x11"));
  assert.ok(manifest["finish-args"].includes("--filesystem=xdg-download"));
  assert.ok(!manifest["finish-args"].includes("--filesystem=home"));
  assert.ok(manifest.modules[0]["build-commands"].some((c) => c.includes("/app/share/metainfo/sh.nidus.app.prod.metainfo.xml")));

  const sampleXml = '<releases>\n  <release version="2.0.1" date="2026-12-01" />\n</releases>';
  assert.equal(syncMetainfoVersion(sampleXml, "2.0.1", "2026-12-08"), sampleXml);
  assert.equal(
    syncMetainfoVersion(sampleXml, "2.0.3", "2026-12-08"),
    '<releases>\n  <release version="2.0.3" date="2026-12-08" />\n</releases>',
  );
});
