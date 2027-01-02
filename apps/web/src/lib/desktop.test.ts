import assert from "node:assert/strict";
import test from "node:test";
import { canPromptDesktopUpdate, desktopPlatform, isNewerVersion, desktopKindFromUserAgent } from "./desktop.ts";

test("canPromptDesktopUpdate disables update prompts on Microsoft Store builds and when updates bridge is absent", () => {
  const updates = {
    install: async () => ({ ok: true }),
    onProgress: () => () => undefined,
  };
  assert.equal(canPromptDesktopUpdate(null), false);
  assert.equal(canPromptDesktopUpdate({ platform: "win32", version: "2.1.0", updates }), true);
  assert.equal(canPromptDesktopUpdate({ platform: "darwin", version: "2.1.0", updates }), true);
  assert.equal(canPromptDesktopUpdate({ platform: "win32", version: "2.1.0", windowsStore: true, updates }), false);
  assert.equal(canPromptDesktopUpdate({ platform: "win32", version: "2.1.0", windowsStore: true }), false);
  assert.equal(canPromptDesktopUpdate({ platform: "win32", version: "2.1.0" }), false);
  assert.equal(canPromptDesktopUpdate({ platform: "freebsd", version: "2.1.0", updates }), false);
});

test("versions compare part by part", () => {
  assert.ok(isNewerVersion("2.0.0", "1.25"));
  assert.ok(isNewerVersion("2.0.1", "2.0"));
  assert.ok(isNewerVersion("2.10.0", "2.9.9"));
  assert.ok(!isNewerVersion("2.0", "2.0.0"));
  assert.ok(!isNewerVersion("1.9", "2.0.0"));
  assert.ok(!isNewerVersion("2.0.0", null));
});

test("the desktop OS maps to its download platform", () => {
  assert.equal(desktopPlatform("darwin"), "mac");
  assert.equal(desktopPlatform("win32"), "windows");
  assert.equal(desktopPlatform("linux"), "linux");
  assert.equal(desktopPlatform("freebsd"), null);
});

test("desktopKindFromUserAgent spots the desktop app and its OS", () => {
  const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
  assert.equal(desktopKindFromUserAgent(chrome), null);
  assert.equal(desktopKindFromUserAgent(`${chrome} NidusDesktop/2.1.0`), "mac");
  assert.equal(desktopKindFromUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 NidusDesktop/2.1.0"), "windows");
  assert.equal(desktopKindFromUserAgent("Mozilla/5.0 (X11; Linux x86_64) Chrome/130 NidusDesktop/2.1.0"), "linux");
  assert.equal(desktopKindFromUserAgent(""), null);
  assert.equal(desktopKindFromUserAgent(undefined), null);
});
