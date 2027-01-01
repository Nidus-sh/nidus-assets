import {
  APP_INSTALLER_TYPES,
  cleanAppStoreUrl,
  cleanMicrosoftStoreUrl,
  cleanReleaseUrl,
  releaseFileName,
  DOWNLOAD_ARCHES,
  DOWNLOAD_EXTENSIONS,
  DOWNLOAD_PLATFORM_LABELS,
  DOWNLOAD_PLATFORMS,
  downloadExtensionOk,
  DOWNLOAD_VERSION_PATTERN,
  APP_DIRECT_MAX_BYTES,
  FILE_UPLOAD_TTL_MS,
  isAppStoreUrl,
  isMicrosoftStoreUrl,
  isMultiArchPlatform,
  newFileKey,
  normalizeFileContentType,
  readFileReceipt,
  signedFileUrl,
  signedUploadUrl,
  type DownloadArch,
  type DownloadPlatform,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { requireActor } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { filesConfig, requireFilesConfig } from "./lib/files";
import { fetchLatestGitHubDesktopReleases } from "./lib/githubReleases";
import { requireReadyOperator } from "./platform";

/**
 * The Nidus apps for people to get. The App Store link (iPhone and iPad) is set
 * by the operator and shown on the marketing site and the dashboard. Mac and
 * Windows installers are uploaded by the operator to R2 under a platform
 * prefix and downloaded from the dashboard's Get apps page.
 */

/** Installers belong to no company, so they sit under this fixed prefix. */
const PLATFORM_PREFIX = "platform";
const APP_KEY_PREFIX = `t/${PLATFORM_PREFIX}/app/`;
const NOTES_MAX = 1000;
const HISTORY_PER_PLATFORM = 20;
/** Wait 24 hours before deleting superseded installers so in-flight signed links finish cleanly. */
const SUPERSEDED_DELETE_DELAY_MS = 24 * 60 * 60 * 1000;

type ReleaseRow = Doc<"appReleases">;

function normalizeArch(platform: DownloadPlatform, arch?: DownloadArch): DownloadArch | undefined {
  return isMultiArchPlatform(platform) ? (arch ?? "x64") : undefined;
}

/**
 * Clears `fileKey` on every older release for a platform (and architecture slot)
 * and schedules R2 deletion of those objects. Version history rows stay for
 * auditing; only the old files go.
 */
async function pruneSupersededFiles(
  ctx: MutationCtx,
  platform: DownloadPlatform,
  keepId: Id<"appReleases">,
  delayMs: number,
  arch?: DownloadArch,
): Promise<string[]> {
  const targetArch = normalizeArch(platform, arch);
  const rows = await ctx.db
    .query("appReleases")
    .withIndex("by_platform", (q) => q.eq("platform", platform))
    .collect();
  const keys: string[] = [];
  for (const row of rows) {
    if (normalizeArch(platform, row.arch) !== targetArch) continue;
    if (row._id !== keepId && row.fileKey) {
      keys.push(row.fileKey);
      await ctx.db.patch(row._id, { fileKey: undefined });
    }
  }
  if (keys.length > 0) {
    await ctx.scheduler.runAfter(delayMs, internal.files.deleteObjects, { keys, prefixes: [] });
  }
  return keys;
}

async function appStoreLink(ctx: QueryCtx | MutationCtx): Promise<string | null> {
  const row = await ctx.db
    .query("platformSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .unique();
  return cleanAppStoreUrl(row?.appStoreUrl);
}

async function microsoftStoreLink(ctx: QueryCtx | MutationCtx): Promise<string | null> {
  const row = await ctx.db
    .query("platformSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .unique();
  return cleanMicrosoftStoreUrl(row?.microsoftStoreUrl);
}

async function windowsEnabled(ctx: QueryCtx | MutationCtx): Promise<boolean> {
  const row = await ctx.db
    .query("platformSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .unique();
  return row?.windowsDownloadsEnabled === true;
}

/** Master switch for every desktop download (Mac, Windows, Linux). Unset means on. */
async function desktopDownloadsEnabled(ctx: QueryCtx | MutationCtx): Promise<boolean> {
  const row = await ctx.db
    .query("platformSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .unique();
  return row?.desktopDownloadsEnabled !== false;
}

const platformValidator = v.union(v.literal("mac"), v.literal("windows"), v.literal("linux"), v.literal("android"));
const archValidator = v.union(v.literal("x64"), v.literal("arm64"));

/**
 * Per-platform switch. Mac and Android are shown unless turned off; Windows
 * and Linux stay hidden until they are turned on, so a build can be staged first.
 */
async function platformEnabled(ctx: QueryCtx | MutationCtx, platform: DownloadPlatform): Promise<boolean> {
  const row = await ctx.db
    .query("platformSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .unique();
  if (platform === "mac") return row?.macDownloadsEnabled !== false;
  if (platform === "android") return row?.androidDownloadsEnabled !== false;
  if (platform === "windows") return row?.windowsDownloadsEnabled === true;
  return row?.linuxDownloadsEnabled === true;
}

/** Google Play closed beta signup on the Android card. Unset means off, so the plain APK card shows. */
async function androidPlayBetaEnabled(ctx: QueryCtx | MutationCtx): Promise<boolean> {
  const row = await ctx.db
    .query("platformSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .unique();
  return row?.androidPlayBetaEnabled === true;
}

const PLATFORM_SETTING = {
  mac: "macDownloadsEnabled",
  windows: "windowsDownloadsEnabled",
  linux: "linuxDownloadsEnabled",
  android: "androidDownloadsEnabled",
} as const satisfies Record<DownloadPlatform, string>;

async function latestRelease(
  ctx: QueryCtx | MutationCtx,
  platform: DownloadPlatform,
  arch?: DownloadArch,
): Promise<ReleaseRow | null> {
  if (isMultiArchPlatform(platform)) {
    const target = arch ?? "x64";
    const direct = await ctx.db
      .query("appReleases")
      .withIndex("by_platform_arch", (q) => q.eq("platform", platform).eq("arch", target))
      .order("desc")
      .first();
    if (target !== "x64") return direct;
    const legacy = await ctx.db
      .query("appReleases")
      .withIndex("by_platform_arch", (q) => q.eq("platform", platform).eq("arch", undefined))
      .order("desc")
      .first();
    if (!direct) return legacy;
    if (!legacy) return direct;
    return direct.publishedAt >= legacy.publishedAt ? direct : legacy;
  }
  return await ctx.db
    .query("appReleases")
    .withIndex("by_platform", (q) => q.eq("platform", platform))
    .order("desc")
    .first();
}

function summarize(row: ReleaseRow | null) {
  if (!row) return null;
  return {
    platform: row.platform,
    arch: row.arch ?? null,
    version: row.version,
    fileName: row.fileName,
    size: row.size ?? null,
    sha256: row.sha256 ?? null,
    externalUrl: row.externalUrl ?? null,
    notes: row.notes ?? null,
    publishedAt: row.publishedAt,
  };
}

async function loadDownloads(ctx: QueryCtx) {
  const on = await desktopDownloadsEnabled(ctx);
  const showMac = on && (await platformEnabled(ctx, "mac"));
  const showWindows = on && (await platformEnabled(ctx, "windows"));
  const showLinux = on && (await platformEnabled(ctx, "linux"));
  const showAndroid = await platformEnabled(ctx, "android");
  const mac = showMac ? await latestRelease(ctx, "mac") : null;
  const windowsX64 = showWindows ? await latestRelease(ctx, "windows", "x64") : null;
  const windowsArm64 = showWindows ? await latestRelease(ctx, "windows", "arm64") : null;
  const linuxX64 = showLinux ? await latestRelease(ctx, "linux", "x64") : null;
  const linuxArm64 = showLinux ? await latestRelease(ctx, "linux", "arm64") : null;
  const android = showAndroid ? await latestRelease(ctx, "android") : null;
  return {
    appStoreUrl: await appStoreLink(ctx),
    microsoftStoreUrl: showWindows ? await microsoftStoreLink(ctx) : null,
    downloadsEnabled: on,
    macEnabled: showMac,
    windowsEnabled: showWindows,
    linuxEnabled: showLinux,
    androidEnabled: showAndroid,
    androidPlayBeta: showAndroid && (await androidPlayBetaEnabled(ctx)),
    mac: summarize(mac),
    windows: summarize(windowsX64 ?? windowsArm64),
    windowsArches: { x64: summarize(windowsX64), arm64: summarize(windowsArm64) },
    linux: summarize(linuxX64 ?? linuxArm64),
    linuxArches: { x64: summarize(linuxX64), arm64: summarize(linuxArm64) },
    android: summarize(android),
  };
}

async function resolveDownloadLink(ctx: MutationCtx, args: { platform: DownloadPlatform; arch?: DownloadArch }) {
  if (args.platform !== "android" && !(await desktopDownloadsEnabled(ctx))) {
    throw itamError("NOT_FOUND", "Downloads are paused. Ask your IT team for a copy.");
  }
  if (!(await platformEnabled(ctx, args.platform))) {
    throw itamError("NOT_FOUND", "That app is not published yet.");
  }
  const row = await latestRelease(ctx, args.platform, args.arch);
  if (!row) {
    throw itamError("NOT_FOUND", "That app is not published yet.");
  }
  if (row.externalUrl) {
    return { url: row.externalUrl, fileName: row.fileName };
  }
  if (!row.fileKey) {
    throw itamError("NOT_FOUND", "That app is not published yet.");
  }
  const config = requireFilesConfig();
  return { url: await signedFileUrl(config.origin, config.secret, row.fileKey, Date.now(), row.fileName), fileName: row.fileName };
}

/** The App Store link only, for legacy callers on the public marketing site. */
export const publicLinks = query({
  args: {},
  handler: async (ctx) => ({ appStoreUrl: await appStoreLink(ctx), windowsEnabled: await windowsEnabled(ctx) }),
});

/** Public catalog of enabled Nidus apps for the marketing site's Download page. */
export const publicDownloads = query({
  args: {},
  handler: async (ctx) => loadDownloads(ctx),
});

/** Everything the signed-in Get apps page shows. Any signed-in company user may read it. */
export const downloads = query({
  args: {},
  handler: async (ctx) => {
    await requireActor(ctx);
    return loadDownloads(ctx);
  },
});

/**
 * A fresh, short-lived link to the current installer for the public Download
 * page. A mutation so signed R2 links are never served from the query cache.
 */
export const publicDownloadLink = mutation({
  args: {
    platform: platformValidator,
    arch: v.optional(archValidator),
  },
  handler: async (ctx, args) => resolveDownloadLink(ctx, args),
});

/**
 * A fresh, short-lived link to the current installer. A mutation so the link is
 * never served from the query cache, where it could outlive its expiry.
 */
export const downloadLink = mutation({
  args: {
    platform: platformValidator,
    arch: v.optional(archValidator),
  },
  handler: async (ctx, args) => {
    await requireActor(ctx);
    return resolveDownloadLink(ctx, args);
  },
});

/**
 * Publishes a release that lives on GitHub. Nothing is uploaded: the link is
 * stored as the current download for the platform, and it must be a GitHub
 * release asset (see isReleaseUrl).
 */
export const publishLink = mutation({
  args: {
    platform: platformValidator,
    arch: v.optional(archValidator),
    version: v.string(),
    url: v.string(),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const version = args.version.trim();
    if (!DOWNLOAD_VERSION_PATTERN.test(version)) {
      throw itamError("BAD_REQUEST", "The version looks like 1.14 or 1.14.2.");
    }
    const url = cleanReleaseUrl(args.url);
    if (!url) {
      throw itamError("BAD_REQUEST", "Use the GitHub release file link, such as https://github.com/owner/repo/releases/download/v1.0.0/app.zip.");
    }
    const notes = args.notes?.trim() || undefined;
    if (notes && notes.length > NOTES_MAX) {
      throw itamError("BAD_REQUEST", `Release notes are limited to ${NOTES_MAX} characters.`);
    }
    const arch = normalizeArch(args.platform, args.arch);
    const now = Date.now();
    const id = await ctx.db.insert("appReleases", {
      platform: args.platform,
      arch,
      version,
      fileName: releaseFileName(url),
      externalUrl: url,
      notes,
      publishedAt: now,
      publishedBy: operator.email,
    });
    await pruneSupersededFiles(ctx, args.platform, id, SUPERSEDED_DELETE_DELAY_MS, arch);
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.app_linked",
      entityTable: "appReleases",
      entityId: id,
      afterJson: JSON.stringify({ platform: args.platform, arch, version, url }),
    });
    return { id, version };
  },
});

/** Operator console: the App Store link and every installer published so far. */
export const operatorView = query({
  args: {},
  handler: async (ctx) => {
    await requireReadyOperator(ctx);
    const releases: ReleaseRow[] = [];
    for (const platform of DOWNLOAD_PLATFORMS) {
      releases.push(
        ...(await ctx.db
          .query("appReleases")
          .withIndex("by_platform", (q) => q.eq("platform", platform))
          .order("desc")
          .take(HISTORY_PER_PLATFORM)),
      );
    }
    releases.sort((a, b) => b.publishedAt - a.publishedAt);
    return {
      appStoreUrl: await appStoreLink(ctx),
      microsoftStoreUrl: await microsoftStoreLink(ctx),
      windowsEnabled: await windowsEnabled(ctx),
      macEnabled: await platformEnabled(ctx, "mac"),
      linuxEnabled: await platformEnabled(ctx, "linux"),
      androidEnabled: await platformEnabled(ctx, "android"),
      androidPlayBetaEnabled: await androidPlayBetaEnabled(ctx),
      desktopDownloadsEnabled: await desktopDownloadsEnabled(ctx),
      releases: releases.map((row) => ({ ...summarize(row)!, id: row._id, publishedBy: row.publishedBy })),
      uploadsEnabled: filesConfig() !== null,
    };
  },
});

/** Sets or clears the App Store link. Only apps.apple.com product pages are accepted. */
export const setAppStoreUrl = mutation({
  args: { url: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const trimmed = (args.url ?? "").trim();
    if (trimmed && !isAppStoreUrl(trimmed)) {
      throw itamError("BAD_REQUEST", "Use the App Store product page, such as https://apps.apple.com/app/nidus/id1234567890.");
    }
    const next = trimmed || null;
    const row = await ctx.db
      .query("platformSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    const before = row?.appStoreUrl ?? null;
    const now = Date.now();
    let id;
    if (row) {
      await ctx.db.patch(row._id, { appStoreUrl: next ?? undefined, updatedAt: now });
      id = row._id;
    } else {
      id = await ctx.db.insert("platformSettings", { key: "global", settingsJson: "{}", appStoreUrl: next ?? undefined, updatedAt: now });
    }
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.app_store_url_set",
      entityTable: "platformSettings",
      entityId: id,
      beforeJson: JSON.stringify({ appStoreUrl: before }),
      afterJson: JSON.stringify({ appStoreUrl: next }),
    });
    return { appStoreUrl: next };
  },
});

/** Sets or clears the Microsoft Store link for Windows. Only apps.microsoft.com product pages are accepted. */
export const setMicrosoftStoreUrl = mutation({
  args: { url: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const trimmed = (args.url ?? "").trim();
    if (trimmed && !isMicrosoftStoreUrl(trimmed)) {
      throw itamError("BAD_REQUEST", "Use the Microsoft Store product page, such as https://apps.microsoft.com/detail/9NXHQV2XPBG5.");
    }
    const next = trimmed || null;
    const row = await ctx.db
      .query("platformSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    const before = row?.microsoftStoreUrl ?? null;
    const now = Date.now();
    let id;
    if (row) {
      await ctx.db.patch(row._id, { microsoftStoreUrl: next ?? undefined, updatedAt: now });
      id = row._id;
    } else {
      id = await ctx.db.insert("platformSettings", {
        key: "global",
        settingsJson: "{}",
        microsoftStoreUrl: next ?? undefined,
        updatedAt: now,
      });
    }
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.microsoft_store_url_set",
      entityTable: "platformSettings",
      entityId: id,
      beforeJson: JSON.stringify({ microsoftStoreUrl: before }),
      afterJson: JSON.stringify({ microsoftStoreUrl: next }),
    });
    return { microsoftStoreUrl: next };
  },
});

/**
 * Pauses or resumes every desktop download (Mac, Windows, Linux) for people.
 * Uploads and history are untouched, so the paused builds can be restored
 * with a single switch.
 */
export const setDesktopDownloadsEnabled = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const before = await desktopDownloadsEnabled(ctx);
    const row = await ctx.db
      .query("platformSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    const now = Date.now();
    let id;
    if (row) {
      await ctx.db.patch(row._id, { desktopDownloadsEnabled: args.enabled, updatedAt: now });
      id = row._id;
    } else {
      id = await ctx.db.insert("platformSettings", { key: "global", settingsJson: "{}", desktopDownloadsEnabled: args.enabled, updatedAt: now });
    }
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.desktop_downloads_set",
      entityTable: "platformSettings",
      entityId: id,
      beforeJson: JSON.stringify({ enabled: before }),
      afterJson: JSON.stringify({ enabled: args.enabled }),
    });
    return { enabled: args.enabled };
  },
});

/** Shows or hides the Windows app for people. Uploads work either way, so a build can be staged first. */
export const setWindowsEnabled = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const before = await windowsEnabled(ctx);
    const row = await ctx.db
      .query("platformSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    const now = Date.now();
    let id;
    if (row) {
      await ctx.db.patch(row._id, { windowsDownloadsEnabled: args.enabled, updatedAt: now });
      id = row._id;
    } else {
      id = await ctx.db.insert("platformSettings", { key: "global", settingsJson: "{}", windowsDownloadsEnabled: args.enabled, updatedAt: now });
    }
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.windows_downloads_set",
      entityTable: "platformSettings",
      entityId: id,
      beforeJson: JSON.stringify({ enabled: before }),
      afterJson: JSON.stringify({ enabled: args.enabled }),
    });
    return { enabled: args.enabled };
  },
});

/** Shows or hides one platform's app for people (Mac, Windows, Linux or Android). Uploads work either way. */
export const setPlatformEnabled = mutation({
  args: {
    platform: platformValidator,
    enabled: v.boolean(),
  },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const before = await platformEnabled(ctx, args.platform);
    const field = PLATFORM_SETTING[args.platform];
    const row = await ctx.db
      .query("platformSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    const now = Date.now();
    let id;
    if (row) {
      await ctx.db.patch(row._id, { [field]: args.enabled, updatedAt: now });
      id = row._id;
    } else {
      id = await ctx.db.insert("platformSettings", { key: "global", settingsJson: "{}", [field]: args.enabled, updatedAt: now });
    }
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: `platform.${args.platform}_downloads_set`,
      entityTable: "platformSettings",
      entityId: id,
      beforeJson: JSON.stringify({ enabled: before }),
      afterJson: JSON.stringify({ enabled: args.enabled }),
    });
    return { platform: args.platform, enabled: args.enabled };
  },
});

/**
 * Turns the Google Play closed beta signup on the Android card on or off.
 * Off shows the plain APK download. The Android app switch still hides the card.
 */
export const setAndroidPlayBetaEnabled = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const before = await androidPlayBetaEnabled(ctx);
    const row = await ctx.db
      .query("platformSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    const now = Date.now();
    let id;
    if (row) {
      await ctx.db.patch(row._id, { androidPlayBetaEnabled: args.enabled, updatedAt: now });
      id = row._id;
    } else {
      id = await ctx.db.insert("platformSettings", { key: "global", settingsJson: "{}", androidPlayBetaEnabled: args.enabled, updatedAt: now });
    }
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.android_play_beta_set",
      entityTable: "platformSettings",
      entityId: id,
      beforeJson: JSON.stringify({ enabled: before }),
      afterJson: JSON.stringify({ enabled: args.enabled }),
    });
    return { enabled: args.enabled };
  },
});

/** A one-time upload ticket for an installer (Worker upload up to 80 MB, direct to R2 up to 500 MB). The publish step checks the file's name and type. */
export const uploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireReadyOperator(ctx);
    const config = requireFilesConfig();
    return {
      uploadUrl: await signedUploadUrl(config.origin, config.secret, {
        key: newFileKey(PLATFORM_PREFIX, "app"),
        // Up to 80 MB can go through the Worker; larger installers use the same
        // ticket for a presigned upload straight to R2 (/files/direct).
        maxBytes: APP_DIRECT_MAX_BYTES,
        expiresAt: Date.now() + FILE_UPLOAD_TTL_MS,
      }),
    };
  },
});

/** Publishes an uploaded installer as the platform's current download. */
export const publish = mutation({
  args: {
    platform: platformValidator,
    arch: v.optional(archValidator),
    version: v.string(),
    fileName: v.string(),
    upload: v.string(),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { operator } = await requireReadyOperator(ctx);
    const config = requireFilesConfig();
    const version = args.version.trim();
    if (!DOWNLOAD_VERSION_PATTERN.test(version)) {
      throw itamError("BAD_REQUEST", "The version looks like 1.14 or 1.14.2.");
    }
    const fileName = args.fileName.trim();
    if (!fileName || fileName.length > 200 || /[\\/]/.test(fileName) || !downloadExtensionOk(args.platform, fileName)) {
      throw itamError("BAD_REQUEST", `${DOWNLOAD_PLATFORM_LABELS[args.platform]} installers must be ${DOWNLOAD_EXTENSIONS[args.platform].join(", ")}.`);
    }
    const receipt = await readFileReceipt(config.secret, args.upload);
    if (!receipt || !receipt.key.startsWith(APP_KEY_PREFIX)) {
      throw itamError("BAD_REQUEST", "That upload is not valid. Try again.");
    }
    const contentType = normalizeFileContentType(receipt.contentType);
    if (!(APP_INSTALLER_TYPES as readonly string[]).includes(contentType)) {
      throw itamError("BAD_REQUEST", "That file type is not an installer.");
    }
    const notes = args.notes?.trim() || undefined;
    if (notes && notes.length > NOTES_MAX) {
      throw itamError("BAD_REQUEST", `Release notes are limited to ${NOTES_MAX} characters.`);
    }
    const already = await ctx.db
      .query("appReleases")
      .withIndex("by_platform", (q) => q.eq("platform", args.platform))
      .collect();
    if (already.some((row) => row.fileKey === receipt.key)) {
      throw itamError("CONFLICT", "That file is already published.");
    }
    const arch = normalizeArch(args.platform, args.arch);
    const now = Date.now();
    const id = await ctx.db.insert("appReleases", {
      platform: args.platform,
      arch,
      version,
      fileKey: receipt.key,
      fileName,
      size: receipt.size,
      sha256: receipt.sha256,
      contentType,
      notes,
      publishedAt: now,
      publishedBy: operator.email,
    });
    await pruneSupersededFiles(ctx, args.platform, id, SUPERSEDED_DELETE_DELAY_MS, arch);
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.app_published",
      entityTable: "appReleases",
      entityId: id,
      afterJson: JSON.stringify({ platform: args.platform, arch, version, fileName, size: receipt.size, sha256: receipt.sha256 }),
    });
    return { id, version };
  },
});

/**
 * Deletes R2 files for any already-superseded releases across every platform
 * and architecture slot, keeping each latest build intact. Run manually via
 * Convex CLI if needed.
 */
export const pruneOldFiles = internalMutation({
  args: {},
  handler: async (ctx) => {
    let deleted = 0;
    for (const platform of DOWNLOAD_PLATFORMS) {
      const arches: (DownloadArch | undefined)[] = isMultiArchPlatform(platform) ? [...DOWNLOAD_ARCHES] : [undefined];
      for (const arch of arches) {
        const latest = await latestRelease(ctx, platform, arch);
        if (!latest) continue;
        const keys = await pruneSupersededFiles(ctx, platform, latest._id, 0, arch);
        deleted += keys.length;
      }
    }
    return { deleted };
  },
});

/** Compares dotted numeric versions (e.g. "2.0.10" > "2.0.2"). */
function compareVersions(a: string, b: string): number {
  const parts = (value: string) => value.split(/[-+]/)[0]!.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export const assertOperator = internalQuery({
  args: {},
  handler: async (ctx) => {
    const { operator } = await requireReadyOperator(ctx);
    return { operatorId: operator._id };
  },
});

const syncedReleaseValidator = v.object({
  platform: platformValidator,
  arch: v.optional(archValidator),
  version: v.string(),
  fileName: v.string(),
  externalUrl: v.string(),
  size: v.number(),
  sha256: v.optional(v.string()),
  notes: v.optional(v.string()),
  publishedAt: v.number(),
});

/**
 * Records desktop releases synced from GitHub (`Nidus-sh/nidus-assets`). Skips any
 * platform/arch slot that is already on the same release or a newer version.
 */
export const applyGitHubReleases = internalMutation({
  args: {
    releases: v.array(syncedReleaseValidator),
    actorOperatorId: v.optional(v.id("platformOperators")),
  },
  handler: async (ctx, args) => {
    const updatedSet = new Set<DownloadPlatform>();
    const seenSet = new Set<DownloadPlatform>();
    const now = Date.now();
    for (const entry of args.releases) {
      seenSet.add(entry.platform);
      const arch = normalizeArch(entry.platform, entry.arch);
      const latest = await latestRelease(ctx, entry.platform, arch);
      if (latest) {
        const cmp = compareVersions(entry.version, latest.version);
        if (cmp < 0) continue;
        if (
          cmp === 0 &&
          latest.externalUrl === entry.externalUrl &&
          latest.fileName === entry.fileName &&
          latest.size === entry.size &&
          latest.sha256 === entry.sha256
        ) {
          continue;
        }
      }
      const id = await ctx.db.insert("appReleases", {
        platform: entry.platform,
        arch,
        version: entry.version,
        fileName: entry.fileName,
        externalUrl: entry.externalUrl,
        size: entry.size,
        sha256: entry.sha256,
        notes: entry.notes,
        publishedAt: now,
        publishedBy: "github",
      });
      await pruneSupersededFiles(ctx, entry.platform, id, SUPERSEDED_DELETE_DELAY_MS, arch);
      await writeAudit(ctx, {
        actorOperatorId: args.actorOperatorId,
        action: "platform.app_synced_github",
        entityTable: "appReleases",
        entityId: id,
        afterJson: JSON.stringify({
          platform: entry.platform,
          arch,
          version: entry.version,
          fileName: entry.fileName,
          url: entry.externalUrl,
          size: entry.size,
          sha256: entry.sha256,
        }),
      });
      updatedSet.add(entry.platform);
    }
    const updated = [...updatedSet];
    const skipped = [...seenSet].filter((platform) => !updatedSet.has(platform));
    return { updated, skipped };
  },
});

/** Cron job: pulls the latest `desktop-v*` release from GitHub into `appReleases`. */
export const syncGitHubReleases = internalAction({
  args: {},
  handler: async (ctx): Promise<{ version: string | null; updated: DownloadPlatform[]; skipped: DownloadPlatform[] }> => {
    const { version, releases } = await fetchLatestGitHubDesktopReleases();
    if (releases.length === 0) {
      return { version, updated: [], skipped: [] };
    }
    const result: { updated: DownloadPlatform[]; skipped: DownloadPlatform[] } = await ctx.runMutation(
      internal.appDownloads.applyGitHubReleases,
      { releases },
    );
    return { version, ...result };
  },
});

/** Operator console button: syncs the latest `desktop-v*` release from GitHub immediately. */
export const syncFromGitHub = action({
  args: {},
  handler: async (ctx): Promise<{ version: string | null; updated: DownloadPlatform[]; skipped: DownloadPlatform[] }> => {
    const { operatorId } = await ctx.runQuery(internal.appDownloads.assertOperator, {});
    let fetched: Awaited<ReturnType<typeof fetchLatestGitHubDesktopReleases>>;
    try {
      fetched = await fetchLatestGitHubDesktopReleases();
    } catch (error: unknown) {
      throw itamError("BAD_REQUEST", error instanceof Error ? error.message : "Could not reach GitHub Releases.");
    }
    if (fetched.releases.length === 0) {
      return { version: fetched.version, updated: [], skipped: [] };
    }
    const result: { updated: DownloadPlatform[]; skipped: DownloadPlatform[] } = await ctx.runMutation(
      internal.appDownloads.applyGitHubReleases,
      { releases: fetched.releases, actorOperatorId: operatorId },
    );
    return { version: fetched.version, ...result };
  },
});
