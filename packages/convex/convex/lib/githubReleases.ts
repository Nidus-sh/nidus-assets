import {
  cleanReleaseUrl,
  DOWNLOAD_VERSION_PATTERN,
  GITHUB_ANDROID_TAG_PREFIX,
  GITHUB_DESKTOP_REPO,
  GITHUB_DESKTOP_TAG_PREFIX,
  type DownloadArch,
  type DownloadPlatform,
} from "@itam/shared";
import { outboundFetch } from "./outbound";

export type GitHubReleaseAsset = {
  name: string;
  browser_download_url: string;
  size: number;
  digest?: string | null;
};

export type GitHubRelease = {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  body?: string | null;
  published_at?: string | null;
  assets?: GitHubReleaseAsset[];
};

export type SyncedPlatformRelease = {
  platform: DownloadPlatform;
  arch?: DownloadArch;
  version: string;
  fileName: string;
  externalUrl: string;
  size: number;
  sha256?: string;
  notes?: string;
  publishedAt: number;
};

const ALLOWED_REPO_DOWNLOAD_PREFIXES = [
  `https://github.com/${GITHUB_DESKTOP_REPO}/releases/download/`,
  "https://github.com/Nidus-sh/Nidus/releases/download/",
] as const;

function isAllowedRepoDownloadUrl(url: string | null | undefined): boolean {
  return Boolean(url && ALLOWED_REPO_DOWNLOAD_PREFIXES.some((prefix) => url.startsWith(prefix)));
}
const SHA256_HEX = /^[0-9a-f]{64}$/i;
const NOTES_MAX = 1000;

/** Parses GNU `sha256sum` output (`<hex>  <filename>`) into a filename -> sha256 map. */
export function parseSha256Sums(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (!match) continue;
    const hash = match[1]!.toLowerCase();
    const rawName = match[2]!.trim();
    const baseName = rawName.split(/[\\/]/).pop()?.trim();
    if (baseName) map.set(baseName, hash);
  }
  return map;
}

/** Extracts a 64-char SHA-256 hex digest from GitHub's `asset.digest` field (`sha256:<hex>`). */
export function parseAssetDigest(digest: string | null | undefined): string | undefined {
  if (!digest) return undefined;
  const trimmed = digest.trim();
  const hex = trimmed.toLowerCase().startsWith("sha256:") ? trimmed.slice(7) : trimmed;
  return SHA256_HEX.test(hex) ? hex.toLowerCase() : undefined;
}

function isArm64AssetName(lower: string): boolean {
  return /(?:^|[-_.])(arm64|aarch64)(?:[-_.]|$)/.test(lower);
}

function isX64AssetName(lower: string): boolean {
  return /(?:^|[-_.])(x64|x86_64|amd64)(?:[-_.]|$)/.test(lower);
}

/** Picks the primary installer asset for a platform (and optional architecture) from a GitHub release's assets. */
export function pickPlatformAsset(
  assets: readonly GitHubReleaseAsset[],
  platform: DownloadPlatform,
  arch?: DownloadArch,
): GitHubReleaseAsset | null {
  const valid = assets.filter((asset) => {
    const url = cleanReleaseUrl(asset.browser_download_url);
    return isAllowedRepoDownloadUrl(url) && asset.size > 0;
  });

  const findExt = (ext: string, extra?: (lower: string) => boolean) =>
    valid.find((asset) => {
      const lower = asset.name.toLowerCase();
      return lower.endsWith(ext) && (!extra || extra(lower));
    }) ?? null;

  const findForArch = (ext: string, extra?: (lower: string) => boolean) => {
    if (arch === "arm64") {
      return findExt(ext, (lower) => isArm64AssetName(lower) && (!extra || extra(lower)));
    }
    if (arch === "x64") {
      return (
        findExt(ext, (lower) => isX64AssetName(lower) && (!extra || extra(lower))) ??
        findExt(ext, (lower) => !isArm64AssetName(lower) && (!extra || extra(lower)))
      );
    }
    return findExt(ext, extra);
  };

  if (platform === "mac") {
    return (
      findExt(".dmg") ??
      findExt(".pkg") ??
      findExt(".zip", (lower) => lower.includes("mac") || lower.includes("darwin") || lower.includes("arm64"))
    );
  }
  if (platform === "windows") {
    return (
      findForArch(".exe") ??
      findForArch(".msi") ??
      findForArch(".msixbundle") ??
      findForArch(".msix") ??
      findForArch(".zip", (lower) => lower.includes("win"))
    );
  }
  if (platform === "android") {
    return findExt(".apk");
  }
  return findForArch(".flatpak");
}

/** Finds the latest published (non-draft, non-prerelease) release matching `prefix`. */
function findLatestReleaseByPrefix(
  releases: readonly GitHubRelease[],
  prefix: string,
): { release: GitHubRelease; version: string } | null {
  for (const release of releases) {
    if (release.draft || release.prerelease) continue;
    if (!release.tag_name.startsWith(prefix)) continue;
    const version = release.tag_name.slice(prefix.length).trim();
    if (!DOWNLOAD_VERSION_PATTERN.test(version)) continue;
    return { release, version };
  }
  return null;
}

/** Finds the latest published (non-draft, non-prerelease) `desktop-v*` release. */
export function findLatestDesktopRelease(releases: readonly GitHubRelease[]): { release: GitHubRelease; version: string } | null {
  return findLatestReleaseByPrefix(releases, GITHUB_DESKTOP_TAG_PREFIX);
}

/** Finds the latest published (non-draft, non-prerelease) `android-v*` release. */
export function findLatestAndroidRelease(releases: readonly GitHubRelease[]): { release: GitHubRelease; version: string } | null {
  return findLatestReleaseByPrefix(releases, GITHUB_ANDROID_TAG_PREFIX);
}

function isAllowedGitHubAssetRedirect(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    (url.hostname === "github.com" || url.hostname.endsWith(".githubusercontent.com"))
  );
}

/**
 * Fetches SHA256SUMS.txt from a GitHub release asset, following at most one
 * validated redirect to `*.githubusercontent.com`.
 */
async function fetchSha256Sums(asset: GitHubReleaseAsset): Promise<Map<string, string>> {
  const headers: Record<string, string> = { "User-Agent": "Nidus-Desktop-Sync" };
  const first = await outboundFetch(asset.browser_download_url, { headers });
  let response = first;
  if (first.status >= 300 && first.status < 400) {
    const location = first.headers.get("location");
    if (!location || !isAllowedGitHubAssetRedirect(location)) return new Map();
    response = await outboundFetch(location, { headers });
  }
  if (!response.ok) return new Map();
  return parseSha256Sums(await response.text());
}

type ReleaseTarget = { platform: DownloadPlatform; arch?: DownloadArch };

async function collectReleaseAssets(
  release: GitHubRelease,
  version: string,
  targets: readonly ReleaseTarget[],
): Promise<SyncedPlatformRelease[]> {
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const picked = targets
    .map((target) => ({
      platform: target.platform,
      arch: target.arch,
      asset: pickPlatformAsset(assets, target.platform, target.arch),
    }))
    .filter((entry): entry is { platform: DownloadPlatform; arch: DownloadArch | undefined; asset: GitHubReleaseAsset } => entry.asset !== null);

  if (picked.length === 0) return [];

  let checksums: Map<string, string> | null = null;
  const needsChecksums = picked.some(({ asset }) => !parseAssetDigest(asset.digest));
  if (needsChecksums) {
    const sumsAsset = assets.find((asset) => asset.name.toLowerCase() === "sha256sums.txt");
    if (sumsAsset && isAllowedRepoDownloadUrl(cleanReleaseUrl(sumsAsset.browser_download_url))) {
      checksums = await fetchSha256Sums(sumsAsset);
    }
  }

  const notes = release.body?.trim().slice(0, NOTES_MAX) || undefined;
  const parsedDate = release.published_at ? Date.parse(release.published_at) : Number.NaN;
  const publishedAt = Number.isFinite(parsedDate) ? parsedDate : Date.now();

  const synced: SyncedPlatformRelease[] = [];
  for (const { platform, arch, asset } of picked) {
    const externalUrl = cleanReleaseUrl(asset.browser_download_url);
    if (!externalUrl) continue;
    const sha256 = parseAssetDigest(asset.digest) ?? checksums?.get(asset.name);
    synced.push({
      platform,
      arch,
      version,
      fileName: asset.name.slice(0, 200),
      externalUrl,
      size: asset.size,
      sha256,
      notes,
      publishedAt,
    });
  }
  return synced;
}

const DESKTOP_TARGETS: readonly ReleaseTarget[] = [
  { platform: "mac" },
  { platform: "windows", arch: "x64" },
  { platform: "windows", arch: "arm64" },
  { platform: "linux", arch: "x64" },
  { platform: "linux", arch: "arm64" },
];

/**
 * Fetches the latest `desktop-v*` and `android-v*` releases from GitHub
 * (`Nidus-sh/Nidus`) and resolves the installer URL, size, and SHA-256 for
 * Mac, Windows (x64 & arm64), Linux Flatpak (x64 & arm64), and Android.
 */
export async function fetchLatestGitHubDesktopReleases(): Promise<{
  version: string | null;
  releases: SyncedPlatformRelease[];
}> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "Nidus-Desktop-Sync",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await outboundFetch(`https://api.github.com/repos/${GITHUB_DESKTOP_REPO}/releases?per_page=20`, { headers });
  if (!response.ok) {
    throw new Error(`GitHub returned ${response.status} while checking releases.`);
  }
  const payload = (await response.json()) as unknown;
  if (!Array.isArray(payload)) {
    throw new Error("GitHub returned an unexpected releases response.");
  }
  const list = payload as GitHubRelease[];
  const desktop = findLatestDesktopRelease(list);
  const android = findLatestAndroidRelease(list);
  const synced: SyncedPlatformRelease[] = [];
  if (desktop) {
    synced.push(...(await collectReleaseAssets(desktop.release, desktop.version, DESKTOP_TARGETS)));
  }
  if (android) {
    synced.push(...(await collectReleaseAssets(android.release, android.version, [{ platform: "android" }])));
  }

  return { version: desktop?.version ?? android?.version ?? null, releases: synced };
}
