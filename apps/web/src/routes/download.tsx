import { convexQuery } from "@convex-dev/react-query";
import { api } from "@itam/convex/api";
import {
  ANDROID_BETA_GROUP_URL,
  ANDROID_PLAY_TESTING_URL,
  GITHUB_DESKTOP_RELEASES_URL,
  GITHUB_DESKTOP_REPO,
} from "@itam/shared";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { AppDownloadsGrid } from "~/components/app-downloads-grid";
import { KitAppPage } from "~/components/marketing/kit/shell";
import { Breadcrumbs, Eyebrow } from "~/components/marketing/sections";
import { kitHead } from "~/lib/kit-head";
import { apexOnly } from "~/lib/marketing-route";
import { convexIsPlaceholder } from "~/lib/utils";

export const Route = createFileRoute("/download")({
  head: () => kitHead("/download"),
  beforeLoad: apexOnly,
  component: DownloadPage,
});

function DownloadPage() {
  const skipped = convexIsPlaceholder();
  const { data: view, isError } = useQuery(convexQuery(api.appDownloads.publicDownloads, skipped ? "skip" : {}));

  return (
    <KitAppPage
      current="download"
      close={{
        title: "Track your first 50 assets free",
        line: "Every app signs in to your company workspace and shows the same data.",
      }}
    >
      <div className="mx-auto max-w-6xl px-6 py-14 sm:py-20">
        <Breadcrumbs path="/download" />
        <div className="mt-6 max-w-2xl space-y-3">
          <Eyebrow>Apps</Eyebrow>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Download Nidus</h1>
          <p className="text-base leading-7 text-muted-foreground">
            Nidus runs on iPhone, iPad, Android, Mac, Windows, and Linux. Sign in with your company account on each one, or
            use the web app in any modern browser.
          </p>
        </div>

        <div className="mt-10">
          {skipped || isError ? (
            <div className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">Direct release info could not be loaded right now.</p>
              <p className="mt-1">
                Download the latest Mac, Windows, Linux, and Android builds from{" "}
                <a
                  href={GITHUB_DESKTOP_RELEASES_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
                >
                  GitHub Releases
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
                , or join the Android Google Play beta by joining the{" "}
                <a
                  href={ANDROID_BETA_GROUP_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
                >
                  beta Google Group
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>{" "}
                and then{" "}
                <a
                  href={ANDROID_PLAY_TESTING_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
                >
                  opting in on Google Play
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
                .
              </p>
            </div>
          ) : (
            <AppDownloadsGrid view={view} isPublic />
          )}
        </div>

        <div className="mt-12 grid gap-6 border-t pt-10 md:grid-cols-3">
          <div className="space-y-2">
            <h2 className="text-base font-medium">Phone and tablet</h2>
            <p className="text-sm leading-6 text-muted-foreground">
              Scan asset tags, SKUs, and location labels, run counts offline, assign devices, take photos, and log mileage
              trips on iPhone, iPad, and Android. On Android, join the Nidus Android Beta Google Group first, then opt in
              on Google Play with the same Google account to install and receive automatic updates.
            </p>
          </div>
          <div className="space-y-2">
            <h2 className="text-base font-medium">Desktop (Mac, Windows, Linux)</h2>
            <p className="text-sm leading-6 text-muted-foreground">
              The full Nidus workspace in its own window with automatic updates. On a Mac, Apple Intelligence reads invoices
              on the device and Continuity Camera scans with your iPhone.
            </p>
          </div>
          <div className="space-y-2">
            <h2 className="text-base font-medium">Checksums and install help</h2>
            <p className="text-sm leading-6 text-muted-foreground">
              Desktop and Android builds are published on{" "}
              <a
                href={GITHUB_DESKTOP_RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
              >
                GitHub Releases
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
              . Read the{" "}
              <a href="/doc/apps" className="font-medium text-primary underline-offset-4 hover:underline">
                phone, tablet, and desktop guide
              </a>{" "}
              for Linux Flatpak and checksum commands.
            </p>
          </div>
        </div>
        <div className="mt-10 border-t pt-6">
          <p className="text-xs text-muted-foreground">
            Nidus is open source (AGPLv3).{" "}
            <a
              href={`https://github.com/${GITHUB_DESKTOP_REPO}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 underline-offset-4 hover:text-foreground hover:underline"
            >
              View source code on GitHub
              <ExternalLink className="size-3" aria-hidden />
            </a>
          </p>
        </div>
      </div>
    </KitAppPage>
  );
}
