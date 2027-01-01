/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import {
  cleanAppStoreUrl,
  cleanMicrosoftStoreUrl,
  cleanReleaseUrl,
  downloadExtensionOk,
  downloadFileName,
  formatInstallerSize,
  githubReleaseFromRedirectPath,
  githubReleaseRedirectPath,
  isAppStoreUrl,
  isMicrosoftStoreUrl,
  MICROSOFT_STORE_URL,
  newFileKey,
  releaseFileName,
  signFileReceipt,
  signedFileUrl,
  verifyFileRead,
} from "@itam/shared";
import { api, internal } from "./_generated/api";
import { findLatestDesktopRelease, parseAssetDigest, parseSha256Sums, pickPlatformAsset } from "./lib/githubReleases";
import { totpCode } from "./lib/totp";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./http.ts",
  "!./entra.ts",
]);

const OPERATOR = "ops@nidus.example";
const FILES_SECRET = "test-files-secret-0123456789abcdef0123456789";
const ENV_KEYS = ["ITAM_LOCAL_DEV_BYPASS", "ITAM_PLATFORM_ADMIN_EMAIL", "SITE_URL", "ITAM_FILES_ORIGIN", "ITAM_FILES_SECRET"] as const;

async function withOperatorEnv(run: () => Promise<void>) {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) saved.set(key, process.env[key]);
  try {
    delete process.env.ITAM_LOCAL_DEV_BYPASS;
    process.env.ITAM_PLATFORM_ADMIN_EMAIL = OPERATOR;
    process.env.SITE_URL = "http://127.0.0.1:43123";
    process.env.ITAM_FILES_ORIGIN = "https://files.test";
    process.env.ITAM_FILES_SECRET = FILES_SECRET;
    await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function setupOperator() {
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(api.platform.bootstrap, { email: OPERATOR, displayName: "Ops", bootstrapCode: "test-bootstrap-code-0123456789" });
  const operator = t.withIdentity({ subject: "op-1", email: OPERATOR, name: "Ops", sessionId: "sess-op-1" });
  await operator.mutation(api.platform.linkSession, {});
  const started = await operator.mutation(api.platform.beginTotpEnrollment, {});
  await operator.mutation(api.platform.confirmTotp, { code: await totpCode(started.secret, Date.now()) });
  return { t, operator };
}

async function fakeUploadReceipt(contentType = "application/zip") {
  const key = newFileKey("platform", "app");
  const receipt = await signFileReceipt(FILES_SECRET, {
    key,
    size: 120 * 1024 * 1024,
    sha256: "a".repeat(64),
    contentType,
  });
  return { key, receipt };
}

describe("App Store link", () => {
  test("only App Store product pages over https are accepted", () => {
    expect(isAppStoreUrl("https://apps.apple.com/app/nidus/id1234567890")).toBe(true);
    expect(isAppStoreUrl("http://apps.apple.com/app/nidus/id1234567890")).toBe(false);
    expect(isAppStoreUrl("https://apps.apple.com.evil.example/app/x")).toBe(false);
    expect(isAppStoreUrl("https://apps.apple.com/")).toBe(false);
    expect(isAppStoreUrl("not a url")).toBe(false);
  });

  test("an empty or foreign link is no link", () => {
    expect(cleanAppStoreUrl("   ")).toBeNull();
    expect(cleanAppStoreUrl(null)).toBeNull();
    expect(cleanAppStoreUrl("https://example.com/app")).toBeNull();
    expect(cleanAppStoreUrl(" https://apps.apple.com/app/nidus/id1 ")).toBe("https://apps.apple.com/app/nidus/id1");
  });
});

describe("Microsoft Store link", () => {
  test("only Microsoft Store product pages over https are accepted", () => {
    expect(isMicrosoftStoreUrl(MICROSOFT_STORE_URL)).toBe(true);
    expect(isMicrosoftStoreUrl("https://apps.microsoft.com/store/detail/nidus-for-it/9NXHQV2XPBG5")).toBe(true);
    expect(isMicrosoftStoreUrl("http://apps.microsoft.com/detail/9NXHQV2XPBG5")).toBe(false);
    expect(isMicrosoftStoreUrl("https://apps.microsoft.com.evil.example/detail/9NXHQV2XPBG5")).toBe(false);
    expect(isMicrosoftStoreUrl("https://apps.microsoft.com/")).toBe(false);
    expect(isMicrosoftStoreUrl("not a url")).toBe(false);
  });

  test("an empty or foreign link is no link", () => {
    expect(cleanMicrosoftStoreUrl("   ")).toBeNull();
    expect(cleanMicrosoftStoreUrl(null)).toBeNull();
    expect(cleanMicrosoftStoreUrl("https://example.com/app")).toBeNull();
    expect(cleanMicrosoftStoreUrl(` ${MICROSOFT_STORE_URL} `)).toBe(MICROSOFT_STORE_URL);
  });
});

describe("installers", () => {
  test("installer links carry a signed file name, so a Windows download keeps .exe", async () => {
    const key = newFileKey("platform", "app");
    const now = Date.now();
    const url = new URL(await signedFileUrl("https://nidus.example", FILES_SECRET, key, now, "nidus-desktop-2.0.0-win-x64.exe"));
    const name = url.searchParams.get("name");
    expect(name).toBe("nidus-desktop-2.0.0-win-x64.exe");
    const check = (n: string | null) => verifyFileRead(FILES_SECRET, key, url.searchParams.get("sig")!, url.searchParams.get("exp"), now, n);
    expect(await check(name)).not.toBe(false);
    expect(await check("other.exe")).toBe(false);
    expect(await check(null)).toBe(false);
    // Only plain names; never quotes or paths that could break the header.
    expect(downloadFileName('a".exe')).toBeNull();
    expect(downloadFileName("../a.exe")).toBeNull();
    // Other files never get a name.
    const photo = new URL(await signedFileUrl("https://nidus.example", FILES_SECRET, newFileKey("t1", "photo"), now, "x.jpg"));
    expect(photo.searchParams.get("name")).toBeNull();
  });

  test("each platform takes its own installer types only", () => {
    expect(downloadExtensionOk("mac", "Nidus-for-IT-1.14.dmg")).toBe(true);
    expect(downloadExtensionOk("mac", "Nidus.exe")).toBe(false);
    expect(downloadExtensionOk("windows", "Nidus-Setup.exe")).toBe(true);
    expect(downloadExtensionOk("windows", "Nidus.dmg")).toBe(false);
  });

  test("sizes read in MB for installers", () => {
    expect(formatInstallerSize(80 * 1024 * 1024)).toBe("80 MB");
    expect(formatInstallerSize(2 * 1024 * 1024 * 1024)).toBe("2.0 GB");
  });

  test("Linux takes Flatpak bundles only", () => {
    expect(downloadExtensionOk("linux", "nidus-desktop-2.1.0-linux-x64.flatpak")).toBe(true);
    expect(downloadExtensionOk("linux", "nidus-desktop-2.1.0-linux-arm64.flatpak")).toBe(true);
    expect(downloadExtensionOk("linux", "nidus-desktop-0.1.1-linux-x86_64.tar.gz")).toBe(false);
    expect(downloadExtensionOk("linux", "Nidus.AppImage")).toBe(false);
    expect(downloadExtensionOk("linux", "Nidus.deb")).toBe(false);
    expect(downloadExtensionOk("linux", "Nidus.exe")).toBe(false);
  });
});

describe("GitHub release links", () => {
  test("only https GitHub release files are accepted", () => {
    const asset = "https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v0.1.1/nidus-desktop-0.1.1-linux-x86_64.tar.gz";
    expect(cleanReleaseUrl(` ${asset} `)).toBe(asset);
    expect(cleanReleaseUrl("http://github.com/Nidus-sh/nidus-assets/releases/download/v1/app.zip")).toBeNull();
    expect(cleanReleaseUrl("https://github.com.evil.example/Nidus-sh/nidus-assets/releases/download/v1/app.zip")).toBeNull();
    expect(cleanReleaseUrl("https://github.com/Nidus-sh/nidus-assets")).toBeNull();
    expect(cleanReleaseUrl("https://example.com/releases/download/v1/app.zip")).toBeNull();
  });

  test("the file name comes from the link", () => {
    expect(releaseFileName("https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v0.1.1/nidus%20app.tar.gz?x=1")).toBe("nidus app.tar.gz");
  });

  test("GitHub release redirect paths round-trip for Nidus desktop tags only", () => {
    const asset = "https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v2.1.0/nidus-desktop-2.1.0-mac-arm64.dmg";
    const path = githubReleaseRedirectPath(asset);
    expect(path).toBe("/files/github-release/desktop-v2.1.0/nidus-desktop-2.1.0-mac-arm64.dmg");
    expect(githubReleaseFromRedirectPath(path!)).toBe(asset);
    expect(githubReleaseRedirectPath("https://github.com/other/repo/releases/download/desktop-v2.1.0/a.dmg")).toBeNull();
    expect(githubReleaseRedirectPath("https://github.com/Nidus-sh/nidus-assets/releases/download/v1.0.0/a.dmg")).toBeNull();
    expect(githubReleaseFromRedirectPath("/files/github-release/v1.0.0/a.dmg")).toBeNull();
    expect(githubReleaseFromRedirectPath("/files/github-release/desktop-v2.1.0/..")).toBeNull();
  });
});

describe("old installer cleanup", () => {
  test("publishing a newer build schedules deletion of superseded files for that platform only", async () => {
    await withOperatorEnv(async () => {
      const { t, operator } = await setupOperator();
      const mac1 = await fakeUploadReceipt("application/zip");
      const mac2 = await fakeUploadReceipt("application/zip");
      const win1 = await fakeUploadReceipt("application/x-msdownload");

      const firstMac = await operator.mutation(api.appDownloads.publish, {
        platform: "mac",
        version: "2.0.0",
        fileName: "nidus-desktop-2.0.0-mac-arm64.zip",
        upload: mac1.receipt,
      });
      const firstWin = await operator.mutation(api.appDownloads.publish, {
        platform: "windows",
        version: "2.0.0",
        fileName: "nidus-desktop-2.0.0-win-x64.exe",
        upload: win1.receipt,
      });

      const beforeSecond = Date.now();
      const secondMac = await operator.mutation(api.appDownloads.publish, {
        platform: "mac",
        version: "2.0.1",
        fileName: "nidus-desktop-2.0.1-mac-arm64.zip",
        upload: mac2.receipt,
      });

      const rows = await t.run(async (ctx) => ({
        mac1: await ctx.db.get(firstMac.id),
        mac2: await ctx.db.get(secondMac.id),
        win1: await ctx.db.get(firstWin.id),
        jobs: await ctx.db.system.query("_scheduled_functions").collect(),
      }));

      expect(rows.mac1?.fileKey).toBeUndefined();
      expect(rows.mac2?.fileKey).toBe(mac2.key);
      expect(rows.win1?.fileKey).toBe(win1.key);

      const deleteJobs = rows.jobs.filter((job) => job.name.includes("deleteObjects"));
      expect(deleteJobs).toHaveLength(1);
      expect(deleteJobs[0]!.args).toEqual([{ keys: [mac1.key], prefixes: [] }]);
      expect(deleteJobs[0]!.scheduledTime).toBeGreaterThanOrEqual(beforeSecond + 24 * 60 * 60 * 1000 - 1000);

      // History still shows both Mac builds.
      const view = await operator.query(api.appDownloads.operatorView, {});
      expect(view.releases.filter((r) => r.platform === "mac").map((r) => r.version)).toEqual(["2.0.1", "2.0.0"]);

      // Switching Windows to a GitHub link also schedules deletion of the previous uploaded Windows file.
      await operator.mutation(api.appDownloads.publishLink, {
        platform: "windows",
        version: "2.0.1",
        url: "https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v2.0.1/nidus-desktop-2.0.1-win-x64.exe",
      });

      const afterLink = await t.run(async (ctx) => ({
        win1: await ctx.db.get(firstWin.id),
        jobs: await ctx.db.system.query("_scheduled_functions").collect(),
      }));
      expect(afterLink.win1?.fileKey).toBeUndefined();
      const winDelete = afterLink.jobs.filter((job) => job.name.includes("deleteObjects"));
      expect(winDelete).toHaveLength(2);
      expect(winDelete[1]!.args).toEqual([{ keys: [win1.key], prefixes: [] }]);
    });
  });

  test("pruneOldFiles removes already-superseded files across platforms while keeping the latest", async () => {
    await withOperatorEnv(async () => {
      const { t } = await setupOperator();
      const oldMacKey = newFileKey("platform", "app");
      const newMacKey = newFileKey("platform", "app");
      const onlyLinuxKey = newFileKey("platform", "app");

      const ids = await t.run(async (ctx) => ({
        oldMac: await ctx.db.insert("appReleases", {
          platform: "mac",
          version: "1.24.0",
          fileKey: oldMacKey,
          fileName: "nidus-1.24.0.dmg",
          size: 100,
          sha256: "b".repeat(64),
          contentType: "application/x-apple-diskimage",
          publishedAt: 1000,
          publishedBy: OPERATOR,
        }),
        newMac: await ctx.db.insert("appReleases", {
          platform: "mac",
          version: "2.0.0",
          fileKey: newMacKey,
          fileName: "nidus-2.0.0.zip",
          size: 200,
          sha256: "c".repeat(64),
          contentType: "application/zip",
          publishedAt: 2000,
          publishedBy: OPERATOR,
        }),
        onlyLinux: await ctx.db.insert("appReleases", {
          platform: "linux",
          arch: "x64",
          version: "2.0.0",
          fileKey: onlyLinuxKey,
          fileName: "nidus-2.0.0-linux-x64.flatpak",
          size: 300,
          sha256: "d".repeat(64),
          contentType: "application/octet-stream",
          publishedAt: 2000,
          publishedBy: OPERATOR,
        }),
      }));

      const result = await t.mutation(internal.appDownloads.pruneOldFiles, {});
      expect(result).toEqual({ deleted: 1 });

      const after = await t.run(async (ctx) => ({
        oldMac: await ctx.db.get(ids.oldMac),
        newMac: await ctx.db.get(ids.newMac),
        onlyLinux: await ctx.db.get(ids.onlyLinux),
        jobs: await ctx.db.system.query("_scheduled_functions").collect(),
      }));
      expect(after.oldMac?.fileKey).toBeUndefined();
      expect(after.newMac?.fileKey).toBe(newMacKey);
      expect(after.onlyLinux?.fileKey).toBe(onlyLinuxKey);
      const deleteJobs = after.jobs.filter((job) => job.name.includes("deleteObjects"));
      expect(deleteJobs).toHaveLength(1);
      expect(deleteJobs[0]!.args).toEqual([{ keys: [oldMacKey], prefixes: [] }]);
    });
  });
});

describe("GitHub desktop release sync", () => {
  test("parses SHA256SUMS.txt and GitHub asset digests", () => {
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    const sums = parseSha256Sums(`# checksums\n${hashA}  nidus-desktop-2.1.0-mac-arm64.dmg\n${hashB} *downloads/nidus-desktop-2.1.0-win-x64.exe\ninvalid line\n`);
    expect(sums.get("nidus-desktop-2.1.0-mac-arm64.dmg")).toBe(hashA);
    expect(sums.get("nidus-desktop-2.1.0-win-x64.exe")).toBe(hashB);
    expect(parseAssetDigest(`sha256:${hashA.toUpperCase()}`)).toBe(hashA);
    expect(parseAssetDigest("md5:1234")).toBeUndefined();
  });

  test("picks the primary installer per platform and architecture from GitHub release assets", () => {
    const base = "https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v2.1.0";
    const assets = [
      { name: "nidus-desktop-2.1.0-mac-arm64.zip", browser_download_url: `${base}/nidus-desktop-2.1.0-mac-arm64.zip`, size: 100 },
      { name: "nidus-desktop-2.1.0-mac-arm64.dmg", browser_download_url: `${base}/nidus-desktop-2.1.0-mac-arm64.dmg`, size: 110 },
      { name: "nidus-desktop-2.1.0-win-x64.zip", browser_download_url: `${base}/nidus-desktop-2.1.0-win-x64.zip`, size: 120 },
      { name: "nidus-desktop-2.1.0-win-x64.exe", browser_download_url: `${base}/nidus-desktop-2.1.0-win-x64.exe`, size: 130 },
      { name: "nidus-desktop-2.1.0-win-arm64.zip", browser_download_url: `${base}/nidus-desktop-2.1.0-win-arm64.zip`, size: 125 },
      { name: "nidus-desktop-2.1.0-win-arm64.exe", browser_download_url: `${base}/nidus-desktop-2.1.0-win-arm64.exe`, size: 135 },
      { name: "nidus-desktop-2.1.0-linux-x64.AppImage", browser_download_url: `${base}/nidus-desktop-2.1.0-linux-x64.AppImage`, size: 140 },
      { name: "nidus-desktop-2.1.0-linux-x64.flatpak", browser_download_url: `${base}/nidus-desktop-2.1.0-linux-x64.flatpak`, size: 150 },
      { name: "nidus-desktop-2.1.0-linux-arm64.flatpak", browser_download_url: `${base}/nidus-desktop-2.1.0-linux-arm64.flatpak`, size: 155 },
      { name: "SHA256SUMS.txt", browser_download_url: `${base}/SHA256SUMS.txt`, size: 500 },
    ];
    expect(pickPlatformAsset(assets, "mac")?.name).toBe("nidus-desktop-2.1.0-mac-arm64.dmg");
    expect(pickPlatformAsset(assets, "windows", "x64")?.name).toBe("nidus-desktop-2.1.0-win-x64.exe");
    expect(pickPlatformAsset(assets, "windows", "arm64")?.name).toBe("nidus-desktop-2.1.0-win-arm64.exe");
    expect(pickPlatformAsset(assets, "linux", "x64")?.name).toBe("nidus-desktop-2.1.0-linux-x64.flatpak");
    expect(pickPlatformAsset(assets, "linux", "arm64")?.name).toBe("nidus-desktop-2.1.0-linux-arm64.flatpak");
  });

  test("ignores drafts, prereleases, and non-desktop tags", () => {
    const found = findLatestDesktopRelease([
      { tag_name: "desktop-v2.2.0", draft: true },
      { tag_name: "desktop-v2.2.0-rc.1", prerelease: true },
      { tag_name: "v1.0.0" },
      { tag_name: "desktop-v2.1.0", published_at: "2026-12-06T12:00:00Z" },
    ]);
    expect(found?.version).toBe("2.1.0");
  });

  test("syncFromGitHub records releases with SHA-256, is idempotent, and never downgrades", async () => {
    await withOperatorEnv(async () => {
      const { t, operator } = await setupOperator();
      const macHash = "1".repeat(64);
      const winX64Hash = "2".repeat(64);
      const winArm64Hash = "4".repeat(64);
      const linuxX64Hash = "3".repeat(64);
      const linuxArm64Hash = "5".repeat(64);
      const base = "https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v2.1.0";
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.startsWith("https://api.github.com/repos/Nidus-sh/nidus-assets/releases")) {
          return new Response(
            JSON.stringify([
              {
                tag_name: "desktop-v2.1.0",
                body: "Desktop 2.1.0 notes",
                published_at: "2026-12-06T12:00:00Z",
                assets: [
                  {
                    name: "nidus-desktop-2.1.0-mac-arm64.dmg",
                    browser_download_url: `${base}/nidus-desktop-2.1.0-mac-arm64.dmg`,
                    size: 115_000_000,
                    digest: `sha256:${macHash}`,
                  },
                  {
                    name: "nidus-desktop-2.1.0-win-x64.exe",
                    browser_download_url: `${base}/nidus-desktop-2.1.0-win-x64.exe`,
                    size: 105_000_000,
                  },
                  {
                    name: "nidus-desktop-2.1.0-win-arm64.exe",
                    browser_download_url: `${base}/nidus-desktop-2.1.0-win-arm64.exe`,
                    size: 103_000_000,
                    digest: `sha256:${winArm64Hash}`,
                  },
                  {
                    name: "nidus-desktop-2.1.0-linux-x64.flatpak",
                    browser_download_url: `${base}/nidus-desktop-2.1.0-linux-x64.flatpak`,
                    size: 120_000_000,
                    digest: `sha256:${linuxX64Hash}`,
                  },
                  {
                    name: "nidus-desktop-2.1.0-linux-arm64.flatpak",
                    browser_download_url: `${base}/nidus-desktop-2.1.0-linux-arm64.flatpak`,
                    size: 118_000_000,
                    digest: `sha256:${linuxArm64Hash}`,
                  },
                  {
                    name: "SHA256SUMS.txt",
                    browser_download_url: `${base}/SHA256SUMS.txt`,
                    size: 300,
                  },
                ],
              },
            ]),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === `${base}/SHA256SUMS.txt`) {
          return new Response(null, {
            status: 302,
            headers: { location: "https://objects.githubusercontent.com/nidus/SHA256SUMS.txt" },
          });
        }
        if (url === "https://objects.githubusercontent.com/nidus/SHA256SUMS.txt") {
          return new Response(`${winX64Hash}  nidus-desktop-2.1.0-win-x64.exe\n`, { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;

      try {
        const first = await operator.action(api.appDownloads.syncFromGitHub, {});
        expect(first).toEqual({ version: "2.1.0", updated: ["mac", "windows", "linux"], skipped: [] });

        const view = await operator.query(api.appDownloads.operatorView, {});
        const mac = view.releases.find((r) => r.platform === "mac");
        const winX64 = view.releases.find((r) => r.platform === "windows" && r.arch === "x64");
        const winArm64 = view.releases.find((r) => r.platform === "windows" && r.arch === "arm64");
        const linuxX64 = view.releases.find((r) => r.platform === "linux" && r.arch === "x64");
        const linuxArm64 = view.releases.find((r) => r.platform === "linux" && r.arch === "arm64");
        expect(mac?.sha256).toBe(macHash);
        expect(winX64?.sha256).toBe(winX64Hash);
        expect(winArm64?.sha256).toBe(winArm64Hash);
        expect(linuxX64?.sha256).toBe(linuxX64Hash);
        expect(linuxArm64?.sha256).toBe(linuxArm64Hash);
        expect(mac?.externalUrl).toBe(`${base}/nidus-desktop-2.1.0-mac-arm64.dmg`);
        expect(mac?.size).toBe(115_000_000);
        expect(mac?.publishedBy).toBe("github");

        // Second sync is a no-op.
        const second = await operator.action(api.appDownloads.syncFromGitHub, {});
        expect(second).toEqual({ version: "2.1.0", updated: [], skipped: ["mac", "windows", "linux"] });

        // A newer manual release on Mac is not downgraded by an older GitHub release.
        const newerMac = await fakeUploadReceipt("application/zip");
        await operator.mutation(api.appDownloads.publish, {
          platform: "mac",
          version: "2.2.0",
          fileName: "nidus-desktop-2.2.0-mac-arm64.zip",
          upload: newerMac.receipt,
        });
        const third = await t.action(internal.appDownloads.syncGitHubReleases, {});
        expect(third).toEqual({ version: "2.1.0", updated: [], skipped: ["mac", "windows", "linux"] });
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });
});

describe("public downloads", () => {
  test("unauthenticated visitors see enabled platforms and can resolve links", async () => {
    await withOperatorEnv(async () => {
      const { t, operator } = await setupOperator();
      const macUrl = "https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v2.0.3/nidus-desktop-2.0.3-mac-arm64.dmg";
      const winUrl = "https://github.com/Nidus-sh/nidus-assets/releases/download/desktop-v2.0.3/nidus-desktop-2.0.3-win-x64.exe";
      const apkUrl = "https://github.com/Nidus-sh/nidus-assets/releases/download/android-v2.1.2/nidus-2.1.2.apk";

      await operator.mutation(api.appDownloads.setAppStoreUrl, { url: "https://apps.apple.com/app/nidus/id1234567890" });
      await operator.mutation(api.appDownloads.publishLink, { platform: "mac", version: "2.0.3", url: macUrl });
      await operator.mutation(api.appDownloads.publishLink, { platform: "windows", arch: "x64", version: "2.0.3", url: winUrl });
      await operator.mutation(api.appDownloads.publishLink, { platform: "android", version: "2.1.2", url: apkUrl });

      // Windows is hidden until enabled.
      const before = await t.query(api.appDownloads.publicDownloads, {});
      expect(before.appStoreUrl).toBe("https://apps.apple.com/app/nidus/id1234567890");
      expect(before.macEnabled).toBe(true);
      expect(before.mac?.externalUrl).toBe(macUrl);
      expect(before.androidEnabled).toBe(true);
      expect(before.android?.externalUrl).toBe(apkUrl);
      expect(before.windowsEnabled).toBe(false);
      expect(before.windows).toBeNull();

      await expect(t.mutation(api.appDownloads.publicDownloadLink, { platform: "windows", arch: "x64" })).rejects.toThrow();
      const macLink = await t.mutation(api.appDownloads.publicDownloadLink, { platform: "mac" });
      expect(macLink.url).toBe(macUrl);

      await operator.mutation(api.appDownloads.setPlatformEnabled, { platform: "windows", enabled: true });
      const after = await t.query(api.appDownloads.publicDownloads, {});
      expect(after.windowsEnabled).toBe(true);
      expect(after.windowsArches.x64?.externalUrl).toBe(winUrl);
      const winLink = await t.mutation(api.appDownloads.publicDownloadLink, { platform: "windows", arch: "x64" });
      expect(winLink.url).toBe(winUrl);
    });
  });

  test("the Google Play beta signup is off until the operator turns it on", async () => {
    await withOperatorEnv(async () => {
      const { t, operator } = await setupOperator();

      const before = await t.query(api.appDownloads.publicDownloads, {});
      expect(before.androidEnabled).toBe(true);
      expect(before.androidPlayBeta).toBe(false);
      expect((await operator.query(api.appDownloads.operatorView, {})).androidPlayBetaEnabled).toBe(false);

      await expect(t.mutation(api.appDownloads.setAndroidPlayBetaEnabled, { enabled: true })).rejects.toThrow();

      await operator.mutation(api.appDownloads.setAndroidPlayBetaEnabled, { enabled: true });
      expect((await t.query(api.appDownloads.publicDownloads, {})).androidPlayBeta).toBe(true);
      expect((await operator.query(api.appDownloads.operatorView, {})).androidPlayBetaEnabled).toBe(true);

      // Hiding the Android app hides the beta signup too.
      await operator.mutation(api.appDownloads.setPlatformEnabled, { platform: "android", enabled: false });
      const hidden = await t.query(api.appDownloads.publicDownloads, {});
      expect(hidden.androidEnabled).toBe(false);
      expect(hidden.androidPlayBeta).toBe(false);

      await operator.mutation(api.appDownloads.setPlatformEnabled, { platform: "android", enabled: true });
      await operator.mutation(api.appDownloads.setAndroidPlayBetaEnabled, { enabled: false });
      expect((await t.query(api.appDownloads.publicDownloads, {})).androidPlayBeta).toBe(false);
    });
  });

  test("the Microsoft Store link is operator-managed and respects the Windows and desktop switches", async () => {
    await withOperatorEnv(async () => {
      const { t, operator } = await setupOperator();

      expect((await t.query(api.appDownloads.publicDownloads, {})).microsoftStoreUrl).toBeNull();
      expect((await operator.query(api.appDownloads.operatorView, {})).microsoftStoreUrl).toBeNull();

      await expect(t.mutation(api.appDownloads.setMicrosoftStoreUrl, { url: MICROSOFT_STORE_URL })).rejects.toThrow();
      await expect(
        operator.mutation(api.appDownloads.setMicrosoftStoreUrl, { url: "https://example.com/windows" }),
      ).rejects.toThrow();

      await operator.mutation(api.appDownloads.setMicrosoftStoreUrl, { url: MICROSOFT_STORE_URL });
      expect((await operator.query(api.appDownloads.operatorView, {})).microsoftStoreUrl).toBe(MICROSOFT_STORE_URL);
      // Hidden until the Windows app switch is enabled.
      expect((await t.query(api.appDownloads.publicDownloads, {})).microsoftStoreUrl).toBeNull();

      await operator.mutation(api.appDownloads.setPlatformEnabled, { platform: "windows", enabled: true });
      expect((await t.query(api.appDownloads.publicDownloads, {})).microsoftStoreUrl).toBe(MICROSOFT_STORE_URL);

      // Pausing desktop downloads hides the Microsoft Store link too.
      await operator.mutation(api.appDownloads.setDesktopDownloadsEnabled, { enabled: false });
      expect((await t.query(api.appDownloads.publicDownloads, {})).microsoftStoreUrl).toBeNull();

      await operator.mutation(api.appDownloads.setDesktopDownloadsEnabled, { enabled: true });
      await operator.mutation(api.appDownloads.setMicrosoftStoreUrl, { url: null });
      expect((await t.query(api.appDownloads.publicDownloads, {})).microsoftStoreUrl).toBeNull();
    });
  });
});
