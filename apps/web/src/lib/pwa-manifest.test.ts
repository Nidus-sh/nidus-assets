import assert from "node:assert/strict";
import test from "node:test";
import {
  APP_SHORTCUTS,
  buildManifest,
  companyIconUrl,
  DEFAULT_MANIFEST_ICONS,
  PWA_THEME_DEFAULT,
  shortAppName,
  type WebAppManifest,
} from "./pwa-manifest.ts";

const HEX = /^#[0-9a-f]{6}$/;

/** The checks Chrome's installability audit makes, plus our own invariants. */
function assertInstallable(manifest: WebAppManifest) {
  assert.ok(manifest.name.length > 0 && manifest.name.length <= 45, "name present and readable");
  assert.ok(manifest.short_name.length > 0 && manifest.short_name.length <= 12, "short_name fits a launcher");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.id, "/");
  assert.ok(manifest.start_url.startsWith("/"), "start_url is same-origin");
  assert.ok(new URL(manifest.start_url, "https://x.example").pathname.startsWith(manifest.scope), "start_url within scope");
  assert.match(manifest.theme_color, HEX);
  assert.match(manifest.background_color, HEX);
  const anyIcon = manifest.icons.find(
    (icon) => icon.purpose === "any" && (icon.sizes === "any" || Number(icon.sizes.split("x")[0]) >= 192),
  );
  assert.ok(anyIcon, "has a 192px+ (or scalable) any icon");
  assert.ok(manifest.icons.some((icon) => icon.purpose === "maskable"), "has a maskable icon");
  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith("/"), `${icon.src} is same-origin`);
    assert.match(icon.type, /^image\/(png|svg\+xml)$/);
  }
  for (const shortcut of manifest.shortcuts) {
    assert.ok(shortcut.url.startsWith("/"), "shortcut stays in scope");
  }
  // Round-trips as JSON (the route serializes it).
  assert.deepEqual(JSON.parse(JSON.stringify(manifest)), manifest);
}

const acme = {
  slug: "acme",
  name: "Acme Corporation",
  brandName: "Acme IT",
  primaryColor: "#0E7490",
  hasIcon: true,
  iconVersion: "abc123",
};

test("apex manifest is installable with the default Nidus icons and no shortcuts", () => {
  const manifest = buildManifest({ kind: "apex" }, null);
  assertInstallable(manifest);
  assert.equal(manifest.name, "Nidus Assets");
  assert.equal(manifest.icons, DEFAULT_MANIFEST_ICONS);
  assert.deepEqual(manifest.shortcuts, []);
  assert.equal(manifest.theme_color, PWA_THEME_DEFAULT);
});

test("platform manifest starts in the operator console without tenant shortcuts", () => {
  const manifest = buildManifest({ kind: "platform" }, null);
  assertInstallable(manifest);
  assert.equal(manifest.start_url, "/platform?source=pwa");
  assert.deepEqual(manifest.shortcuts, []);
});

test("company manifest uses the company's name, color, and icon tiles", () => {
  const manifest = buildManifest({ kind: "company", slug: "acme" }, acme);
  assertInstallable(manifest);
  assert.equal(manifest.name, "Acme IT · Nidus Assets");
  assert.equal(manifest.short_name, "Acme IT");
  assert.equal(manifest.theme_color, "#0e7490");
  assert.deepEqual(
    manifest.icons.map((icon) => [icon.purpose, icon.src]),
    [
      ["any", "/company-icon/acme?manifest=any&v=abc123"],
      ["maskable", "/company-icon/acme?manifest=maskable&bg=0e7490&v=abc123"],
    ],
  );
  assert.deepEqual(
    manifest.shortcuts.map((shortcut) => shortcut.short_name),
    ["Scan", "Assets", "Discovery"],
  );
});

test("company without an icon falls back to Nidus icons; a bad color falls back to the default", () => {
  const manifest = buildManifest({ kind: "company", slug: "acme" }, { ...acme, hasIcon: false, primaryColor: "red" });
  assertInstallable(manifest);
  assert.equal(manifest.icons, DEFAULT_MANIFEST_ICONS);
  assert.equal(manifest.theme_color, PWA_THEME_DEFAULT);
});

test("unknown company host still gets an installable manifest", () => {
  const manifest = buildManifest({ kind: "company", slug: "ghost" }, null);
  assertInstallable(manifest);
  assert.equal(manifest.name, "Nidus Assets");
  assert.equal(manifest.shortcuts, APP_SHORTCUTS);
});

test("short names fit 12 characters", () => {
  assert.equal(shortAppName("Acme"), "Acme");
  assert.equal(shortAppName("  Northwind   Traders "), "Northwind");
  assert.equal(shortAppName("Supercalifragilistic Inc"), "Supercalifra");
  assert.equal(shortAppName("   "), "Nidus");
});

test("company icon URLs encode the slug and drop an invalid background", () => {
  assert.equal(companyIconUrl("a b", "any"), "/company-icon/a%20b?manifest=any");
  assert.equal(companyIconUrl("acme", "maskable", undefined, "javascript:"), "/company-icon/acme?manifest=maskable");
  assert.equal(companyIconUrl("acme", "maskable", "v1", "#FFFFFF"), "/company-icon/acme?manifest=maskable&bg=ffffff&v=v1");
});

test("shortcuts point at real app pages", () => {
  assert.deepEqual(
    APP_SHORTCUTS.map((shortcut) => new URL(shortcut.url, "https://x.example").pathname),
    ["/scan", "/assets", "/discovery"],
  );
});
