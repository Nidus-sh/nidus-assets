/**
 * Where people get the Nidus apps. iPhone and iPad go through the App Store
 * (the operator sets the link); Mac and Windows installers are uploaded by the
 * operator and downloaded from the dashboard.
 */

export const DOWNLOAD_PLATFORMS = ["mac", "windows", "linux", "android"] as const;
export type DownloadPlatform = (typeof DOWNLOAD_PLATFORMS)[number];

export const DOWNLOAD_ARCHES = ["x64", "arm64"] as const;
export type DownloadArch = (typeof DOWNLOAD_ARCHES)[number];

export const DOWNLOAD_ARCH_LABELS: Record<DownloadArch, string> = {
  x64: "x64 (Intel / AMD)",
  arm64: "ARM64",
};

/** Platforms that ship separate x64 and arm64 installers. */
export const MULTI_ARCH_PLATFORMS = ["windows", "linux"] as const;
export type MultiArchPlatform = (typeof MULTI_ARCH_PLATFORMS)[number];

export function isMultiArchPlatform(platform: DownloadPlatform): platform is MultiArchPlatform {
  return platform === "windows" || platform === "linux";
}

/** Public GitHub repository and tag prefixes for app releases. */
export const GITHUB_DESKTOP_REPO = "Nidus-sh/nidus-assets";
export const GITHUB_DESKTOP_TAG_PREFIX = "desktop-v";
export const GITHUB_ANDROID_TAG_PREFIX = "android-v";
export const GITHUB_DESKTOP_RELEASES_URL = `https://github.com/${GITHUB_DESKTOP_REPO}/releases`;

/** Android Google Play closed beta signup and install links. */
export const ANDROID_BETA_GROUP_URL = "https://groups.google.com/g/nidus-android-beta";
export const ANDROID_PLAY_TESTING_URL = "https://play.google.com/apps/testing/sh.nidus.app";
export const ANDROID_PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=sh.nidus.app";

/** Default Microsoft Store product page for Nidus for IT on Windows. */
export const MICROSOFT_STORE_URL = "https://apps.microsoft.com/detail/9NXHQV2XPBG5";

export const DOWNLOAD_PLATFORM_LABELS: Record<DownloadPlatform, string> = {
  mac: "Mac",
  windows: "Windows",
  linux: "Linux",
  android: "Android",
};

/** File extensions the operator may upload for each platform. */
export const DOWNLOAD_EXTENSIONS: Record<DownloadPlatform, readonly string[]> = {
  mac: [".dmg", ".pkg", ".zip"],
  windows: [".exe", ".msi", ".msix", ".msixbundle", ".zip"],
  linux: [".flatpak"],
  android: [".apk"],
};

/**
 * A download hosted on GitHub: a release asset (github.com/<owner>/<repo>/releases/...).
 * The operator links these instead of uploading, so the file stays with the release.
 */
export function isReleaseUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    (url.hostname === "github.com" || url.hostname === "www.github.com") &&
    /^\/[^/]+\/[^/]+\/releases\/(download|tag)\//.test(url.pathname)
  );
}

/** Trims the link the operator typed. Returns null when it is not a GitHub release link. */
export function cleanReleaseUrl(value: string): string | null {
  const trimmed = value.trim();
  return isReleaseUrl(trimmed) ? trimmed : null;
}

/** The file name at the end of a release link, without any query string. */
export function releaseFileName(value: string): string {
  const last = new URL(value).pathname.split("/").filter(Boolean).pop() ?? "download";
  return decodeURIComponent(last).slice(0, 200);
}

const GITHUB_RELEASE_DOWNLOAD_RE = /^\/Nidus-sh\/nidus-assets\/releases\/download\/([^/]+)\/([^/]+)$/;

/**
 * Converts a `Nidus-sh/nidus-assets` GitHub release download URL into a same-origin
 * `/files/github-release/<tag>/<fileName>` redirect path so older desktop
 * builds (whose updater only allows `<nidus>/files/*`) can download it.
 */
export function githubReleaseRedirectPath(externalUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(externalUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") return null;
  const match = GITHUB_RELEASE_DOWNLOAD_RE.exec(url.pathname);
  if (!match) return null;
  const tag = match[1]!;
  const file = match[2]!;
  if (!tag.startsWith(GITHUB_DESKTOP_TAG_PREFIX) || tag.includes("..") || file.includes("..")) return null;
  return `/files/github-release/${tag}/${file}`;
}

/**
 * Resolves `/files/github-release/<tag>/<fileName>` back into the GitHub
 * release download URL on `Nidus-sh/nidus-assets`. Returns null for anything else.
 */
export function githubReleaseFromRedirectPath(pathname: string): string | null {
  const match = /^\/files\/github-release\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (!match) return null;
  const tag = match[1]!;
  const file = match[2]!;
  if (!tag.startsWith(GITHUB_DESKTOP_TAG_PREFIX) || tag.includes("..") || file.includes("..")) return null;
  return `https://github.com/${GITHUB_DESKTOP_REPO}/releases/download/${tag}/${file}`;
}

export const DOWNLOAD_VERSION_PATTERN = /^\d+(\.\d+){0,3}([-+][0-9A-Za-z.-]{1,32})?$/;

/** Apple's App Store product pages. Anything else is refused. */
export function isAppStoreUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === "https:" && url.hostname === "apps.apple.com" && url.pathname.length > 1;
}

/** Normalizes the link the operator typed: trims it, and an empty value means no link. */
export function cleanAppStoreUrl(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed) {
    return null;
  }
  return isAppStoreUrl(trimmed) ? trimmed : null;
}

/** Microsoft Store product pages. Anything else is refused. */
export function isMicrosoftStoreUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === "https:" && url.hostname === "apps.microsoft.com" && url.pathname.length > 1;
}

/** Normalizes the Microsoft Store link the operator typed: trims it, and an empty value means no link. */
export function cleanMicrosoftStoreUrl(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed) {
    return null;
  }
  return isMicrosoftStoreUrl(trimmed) ? trimmed : null;
}

export function downloadExtensionOk(platform: DownloadPlatform, fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return DOWNLOAD_EXTENSIONS[platform].some((extension) => lower.endsWith(extension));
}

export function formatInstallerSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
