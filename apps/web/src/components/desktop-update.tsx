import { api } from "@itam/convex/api";
import { githubReleaseRedirectPath, readConvexError } from "@itam/shared";
import { useMutation, useQuery } from "convex/react";
import { Download, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { canPromptDesktopUpdate, desktop, desktopArch, desktopPlatform, isNewerVersion } from "~/lib/desktop";

const DISMISS_KEY = "nidus.desktopUpdateLater";

/**
 * In the desktop app only: offers the newest build for this OS (synced from
 * GitHub Releases on Nidus-sh/nidus-assets, or published on Platform console → Apps).
 * The app downloads it, checks it against the published SHA-256, installs it
 * and relaunches (apps/desktop/src/updater.js). "Later" hides that version
 * until the next launch.
 */
export function DesktopUpdateBanner() {
  const [bridge, setBridge] = useState<ReturnType<typeof desktop>>(null);
  useEffect(() => setBridge(desktop()), []);
  const platform = bridge ? desktopPlatform(bridge.platform) : null;
  const updatesEnabled = canPromptDesktopUpdate(bridge);
  const downloads = useQuery(api.appDownloads.downloads, updatesEnabled ? {} : "skip");
  const downloadLink = useMutation(api.appDownloads.downloadLink);
  const [progress, setProgress] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      return window.sessionStorage.getItem(DISMISS_KEY);
    } catch {
      return null;
    }
  });

  if (!updatesEnabled || !bridge?.updates || !platform || !downloads) return null;
  const arch = platform === "windows" || platform === "linux" ? (desktopArch(bridge.arch) ?? "x64") : undefined;
  const release =
    platform === "windows"
      ? downloads.windowsArches[arch!]
      : platform === "linux"
        ? downloads.linuxArches[arch!]
        : downloads[platform];
  if (!release || !release.sha256 || release.size == null) return null;
  if (!isNewerVersion(release.version, bridge.version) || dismissed === release.version) return null;

  const install = async () => {
    const updates = bridge.updates;
    if (!updates) return;
    setProgress(0);
    const stop = updates.onProgress((fraction) => setProgress(fraction));
    try {
      const link = await downloadLink({ platform, arch });
      const redirectPath = platform === "windows" ? null : githubReleaseRedirectPath(link.url);
      const url = redirectPath ? new URL(redirectPath, window.location.origin).toString() : link.url;
      const outcome = await updates.install({ url, fileName: link.fileName, sha256: release.sha256!, size: release.size! });
      if (!outcome.ok) toast.error(outcome.message ?? "The update could not be installed.");
    } catch (error: unknown) {
      toast.error(readConvexError(error, "The update could not be downloaded."));
    } finally {
      stop();
      setProgress(null);
    }
  };

  const later = () => {
    setDismissed(release.version);
    try {
      window.sessionStorage.setItem(DISMISS_KEY, release.version);
    } catch {
      // Hiding the banner for this session is a convenience only.
    }
  };

  return (
    <div role="status" className="mb-3 flex items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
      <Download aria-hidden className="size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="font-medium">Nidus for IT {release.version} is available.</span>{" "}
        {progress === null
          ? `You have ${bridge.version ?? "an older version"}.${release.notes ? ` ${release.notes}` : ""}`
          : progress >= 1
            ? "Installing… The app restarts when it's done."
            : `Downloading… ${Math.round(progress * 100)}%`}
      </p>
      {progress === null ? (
        <>
          <Button type="button" size="sm" onClick={() => void install()}>
            Update and restart
          </Button>
          <Button type="button" size="icon" variant="ghost" className="-my-1 size-7 shrink-0" aria-label="Later" onClick={later}>
            <X />
          </Button>
        </>
      ) : null}
    </div>
  );
}
