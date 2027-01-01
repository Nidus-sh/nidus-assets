import { api } from "@itam/convex/api";
import {
  DOWNLOAD_ARCH_LABELS,
  DOWNLOAD_ARCHES,
  DOWNLOAD_PLATFORM_LABELS,
  formatInstallerSize,
  GITHUB_DESKTOP_RELEASES_URL,
  GITHUB_DESKTOP_REPO,
  isMultiArchPlatform,
  MICROSOFT_STORE_URL,
  readConvexError,
  type DownloadArch,
  type DownloadPlatform,
} from "@itam/shared";
import { createFileRoute } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { formatWhen } from "~/components/operator/format";
import { Page, PageHeader, Section, TableFrame, TableMessage } from "~/components/page-kit";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Field, FieldLabel } from "~/components/ui/field";
import { Input } from "~/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "~/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "~/components/ui/table";
import { INSTALLER_MAX_BYTES, installerAccept, installerProblem, postInstaller } from "~/lib/app-installers";

export const Route = createFileRoute("/platform/_console/apps")({
  component: AppsPage,
});

/** Platforms the operator uploads an installer for. */
const PLATFORMS: DownloadPlatform[] = ["mac", "windows", "linux", "android"];
const ALL_PLATFORMS: DownloadPlatform[] = ["mac", "windows", "linux", "android"];

function AppsPage() {
  const view = useQuery(api.appDownloads.operatorView, {});
  return (
    <Page>
      <PageHeader
        title="Apps"
        description="The App Store link for iPhone and iPad, the Microsoft Store link for Windows, the Android app, and the Mac, Windows and Linux downloads shown on the marketing Download page and the signed-in Get apps page. Windows and Linux stay hidden until their switches are on."
      />
      {view ? (
        <>
          <AppStoreSection current={view.appStoreUrl} />
          <MicrosoftStoreSection current={view.microsoftStoreUrl} windowsShown={view.windowsEnabled && view.desktopDownloadsEnabled} />
          <DownloadsToggle enabled={view.desktopDownloadsEnabled} />
          <PlatformToggles enabled={{ mac: view.macEnabled, windows: view.windowsEnabled, linux: view.linuxEnabled, android: view.androidEnabled }} />
          <AndroidPlayBetaToggle enabled={view.androidPlayBetaEnabled} androidShown={view.androidEnabled} />
          <GitHubSyncSection />
          <Section title="Installers (manual upload)" description="Optional fallback. Each upload becomes the current download for its platform. Older installer files are removed from storage after 24 hours; version history stays below.">
            {view.uploadsEnabled ? null : (
              <p className="text-sm text-destructive">File uploads are not set up on this deployment (ITAM_FILES_ORIGIN and ITAM_FILES_SECRET).</p>
            )}
            <div className="grid gap-4 lg:grid-cols-2">
              {PLATFORMS.map((platform) => (
                <InstallerCard
                  key={platform}
                  platform={platform}
                  releases={view.releases.filter((release) => release.platform === platform)}
                  disabled={!view.uploadsEnabled}
                />
              ))}
            </div>
          </Section>
          <Section
            title="Linked releases (GitHub)"
            description="Optional manual override. Point a platform at a specific GitHub release file link instead of waiting for automatic sync."
          >
            <div className="grid gap-4 lg:grid-cols-3">
              {ALL_PLATFORMS.map((platform) => (
                <ReleaseLinkCard
                  key={platform}
                  platform={platform}
                  releases={view.releases.filter((release) => release.platform === platform && release.externalUrl)}
                />
              ))}
            </div>
          </Section>
          <Section title="History" description="Every published installer and link, newest first.">
            <TableFrame>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Published</TableHead>
                    <TableHead>Platform</TableHead>
                    <TableHead>Version</TableHead>
                    <TableHead>File</TableHead>
                    <TableHead>Size</TableHead>
                    <TableHead>SHA-256</TableHead>
                    <TableHead>By</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {view.releases.length === 0 ? (
                    <TableMessage colSpan={7}>Nothing published yet.</TableMessage>
                  ) : (
                    view.releases.map((release) => (
                      <TableRow key={release.id}>
                        <TableCell>{formatWhen(release.publishedAt)}</TableCell>
                        <TableCell>
                          {DOWNLOAD_PLATFORM_LABELS[release.platform]}
                          {release.arch ? ` (${release.arch})` : ""}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{release.version}</TableCell>
                        <TableCell className="max-w-56 truncate">{release.fileName}</TableCell>
                        <TableCell>{release.size == null ? "Linked" : formatInstallerSize(release.size)}</TableCell>
                        <TableCell className="font-mono text-xs" title={release.sha256 ?? undefined}>
                          {release.sha256 ? `${release.sha256.slice(0, 12)}…` : "—"}
                        </TableCell>
                        <TableCell>{release.publishedBy}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableFrame>
          </Section>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Loading…</p>
      )}
    </Page>
  );
}

function DownloadsToggle({ enabled }: { enabled: boolean }) {
  const setEnabled = useMutation(api.appDownloads.setDesktopDownloadsEnabled);
  const [pending, setPending] = useState(false);
  const change = (next: boolean) => {
    setPending(true);
    void setEnabled({ enabled: next })
      .then(() => toast.success(next ? "Desktop downloads are on." : "Desktop downloads are paused for everyone."))
      .catch((caught: unknown) => toast.error(readConvexError(caught, "Save failed.")))
      .finally(() => setPending(false));
  };
  return (
    <Card>
      <CardContent className="flex items-center justify-between gap-4 pt-6">
        <div>
          <p className="text-sm font-medium">Desktop downloads</p>
          <p className="text-sm text-muted-foreground">
            {enabled
              ? "The Mac, Windows and Linux apps are shown on the Download and Get apps pages and can be downloaded."
              : "Paused: Mac, Windows and Linux downloads are hidden and cannot be downloaded. Uploads are kept, so turning this back on restores them."}
          </p>
        </div>
        <Switch id="desktop-downloads-enabled" aria-label="Desktop downloads" checked={enabled} disabled={pending} onCheckedChange={change} />
      </CardContent>
    </Card>
  );
}

function PlatformToggles({ enabled }: { enabled: Record<DownloadPlatform, boolean> }) {
  return (
    <Card>
      <CardContent className="flex flex-col divide-y pt-2">
        {ALL_PLATFORMS.map((platform) => (
          <PlatformToggle key={platform} platform={platform} enabled={enabled[platform]} />
        ))}
      </CardContent>
    </Card>
  );
}

function PlatformToggle({ platform, enabled }: { platform: DownloadPlatform; enabled: boolean }) {
  const label = DOWNLOAD_PLATFORM_LABELS[platform];
  const setEnabled = useMutation(api.appDownloads.setPlatformEnabled);
  const [pending, setPending] = useState(false);
  const change = (next: boolean) => {
    setPending(true);
    void setEnabled({ platform, enabled: next })
      .then(() => toast.success(next ? `The ${label} app is shown to people.` : `The ${label} app is hidden.`))
      .catch((caught: unknown) => toast.error(readConvexError(caught, "Save failed.")))
      .finally(() => setPending(false));
  };
  return (
    <div className="flex items-center justify-between gap-4 py-4">
      <div>
        <p className="text-sm font-medium">Show the {label} app</p>
        <p className="text-sm text-muted-foreground">
          {enabled
            ? `Shown on the Get apps page${platform === "windows" ? " and the marketing site" : ""}.`
            : "Hidden for now. Uploads still work, so a build can be staged first."}
        </p>
      </div>
      <Switch
        id={`${platform}-enabled`}
        aria-label={`Show the ${label} app`}
        checked={enabled}
        disabled={pending}
        onCheckedChange={change}
      />
    </div>
  );
}

function AndroidPlayBetaToggle({ enabled, androidShown }: { enabled: boolean; androidShown: boolean }) {
  const setEnabled = useMutation(api.appDownloads.setAndroidPlayBetaEnabled);
  const [pending, setPending] = useState(false);
  const change = (next: boolean) => {
    setPending(true);
    void setEnabled({ enabled: next })
      .then(() => toast.success(next ? "The Google Play beta signup is shown." : "The Android card shows the APK download."))
      .catch((caught: unknown) => toast.error(readConvexError(caught, "Save failed.")))
      .finally(() => setPending(false));
  };
  return (
    <Card>
      <CardContent className="flex items-center justify-between gap-4 pt-6">
        <div>
          <p className="text-sm font-medium">Google Play beta signup</p>
          <p className="text-sm text-muted-foreground">
            {enabled
              ? "The Android card shows the steps to join the beta Google Group and opt in on Google Play. The APK stays as a small direct link."
              : "Off: the Android card shows the plain APK download."}
            {androidShown ? "" : " The Android app is hidden right now, so this has no effect until it is shown."}
          </p>
        </div>
        <Switch
          id="android-play-beta-enabled"
          aria-label="Google Play beta signup"
          checked={enabled}
          disabled={pending}
          onCheckedChange={change}
        />
      </CardContent>
    </Card>
  );
}

function GitHubSyncSection() {
  const sync = useAction(api.appDownloads.syncFromGitHub);
  const [pending, setPending] = useState(false);

  const run = () => {
    setPending(true);
    void sync({})
      .then((result) => {
        if (!result.version) {
          toast.message("No desktop-v* releases found on GitHub yet.");
        } else if (result.updated.length > 0) {
          const names = result.updated.map((p) => DOWNLOAD_PLATFORM_LABELS[p]).join(", ");
          toast.success(`Synced v${result.version} from GitHub (${names}).`);
        } else {
          toast.success(`Already up to date with GitHub v${result.version}.`);
        }
      })
      .catch((caught: unknown) => toast.error(readConvexError(caught, "GitHub sync failed.")))
      .finally(() => setPending(false));
  };

  return (
    <Section
      title="GitHub Releases"
      description={`Desktop (desktop-v*) and Android (android-v*) builds sync automatically every 15 minutes from ${GITHUB_DESKTOP_REPO}. Get apps and the desktop updater both download directly from GitHub.`}
    >
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
          <div className="text-sm text-muted-foreground">
            Source:{" "}
            <a href={GITHUB_DESKTOP_RELEASES_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-foreground underline underline-offset-4">
              {GITHUB_DESKTOP_REPO}
            </a>
          </div>
          <Button type="button" variant="outline" disabled={pending} onClick={run}>
            {pending ? "Syncing…" : "Sync from GitHub now"}
          </Button>
        </CardContent>
      </Card>
    </Section>
  );
}

function AppStoreSection({ current }: { current: string | null }) {
  const setUrl = useMutation(api.appDownloads.setAppStoreUrl);
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const value = draft ?? current ?? "";
  const dirty = draft !== null && draft.trim() !== (current ?? "");

  const save = (url: string | null) => {
    setPending(true);
    void setUrl({ url })
      .then((result) => {
        setDraft(null);
        toast.success(result.appStoreUrl ? "App Store link saved." : "App Store link removed.");
      })
      .catch((caught: unknown) => toast.error(readConvexError(caught, "Save failed.")))
      .finally(() => setPending(false));
  };

  return (
    <Section
      title="App Store (iPhone and iPad)"
      description="Paste the App Store product page for Nidus. Apple's badge appears on the marketing site and on the Get apps page only while this is set."
    >
      <Card>
        <CardContent className="flex flex-col gap-4 pt-6">
          <Field>
            <FieldLabel htmlFor="app-store-url">Product page</FieldLabel>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="app-store-url"
                type="url"
                placeholder="https://apps.apple.com/app/nidus/id…"
                value={value}
                onChange={(event) => setDraft(event.target.value)}
              />
              <Button type="button" disabled={!dirty || pending} onClick={() => save(value.trim() || null)}>
                Save link
              </Button>
              {current ? (
                <Button type="button" variant="outline" disabled={pending} onClick={() => save(null)}>
                  Remove
                </Button>
              ) : null}
            </div>
          </Field>
          <p className="text-sm text-muted-foreground">
            Only apps.apple.com links are accepted. {current ? "The badge is live." : "No badge is shown until a link is saved."}
          </p>
        </CardContent>
      </Card>
    </Section>
  );
}

function MicrosoftStoreSection({ current, windowsShown }: { current: string | null; windowsShown: boolean }) {
  const setUrl = useMutation(api.appDownloads.setMicrosoftStoreUrl);
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const value = draft ?? current ?? "";
  const dirty = draft !== null && draft.trim() !== (current ?? "");

  const save = (url: string | null) => {
    setPending(true);
    void setUrl({ url })
      .then((result) => {
        setDraft(null);
        toast.success(result.microsoftStoreUrl ? "Microsoft Store link saved." : "Microsoft Store link removed.");
      })
      .catch((caught: unknown) => toast.error(readConvexError(caught, "Save failed.")))
      .finally(() => setPending(false));
  };

  return (
    <Section
      title="Microsoft Store (Windows)"
      description="Paste the Microsoft Store product page for Nidus for IT. While set, the Windows card recommends the signed Microsoft Store install and keeps direct x64 and ARM64 installers as a fallback."
    >
      <Card>
        <CardContent className="flex flex-col gap-4 pt-6">
          <Field>
            <FieldLabel htmlFor="microsoft-store-url">Product page</FieldLabel>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="microsoft-store-url"
                type="url"
                placeholder={MICROSOFT_STORE_URL}
                value={value}
                onChange={(event) => setDraft(event.target.value)}
              />
              {value.trim() !== MICROSOFT_STORE_URL ? (
                <Button type="button" variant="outline" disabled={pending} onClick={() => setDraft(MICROSOFT_STORE_URL)}>
                  Use Nidus listing
                </Button>
              ) : null}
              <Button type="button" disabled={!dirty || pending} onClick={() => save(value.trim() || null)}>
                Save link
              </Button>
              {current ? (
                <Button type="button" variant="outline" disabled={pending} onClick={() => save(null)}>
                  Remove
                </Button>
              ) : null}
            </div>
          </Field>
          <p className="text-sm text-muted-foreground">
            Only apps.microsoft.com links are accepted.{" "}
            {current
              ? windowsShown
                ? "The Microsoft Store card is live."
                : "Saved, but hidden until Desktop downloads and Show the Windows app are both on."
              : "Direct installers are shown until a Microsoft Store link is saved."}
          </p>
        </CardContent>
      </Card>
    </Section>
  );
}

type ReleaseItem = {
  arch: DownloadArch | null;
  version: string;
  fileName: string;
  size: number | null;
  sha256: string | null;
  externalUrl: string | null;
  notes: string | null;
  publishedAt: number;
};

function findCurrentRelease(releases: readonly ReleaseItem[], platform: DownloadPlatform, arch: DownloadArch): ReleaseItem | null {
  if (!isMultiArchPlatform(platform)) return releases[0] ?? null;
  return releases.find((release) => (release.arch ?? "x64") === arch) ?? null;
}

function ReleaseLinkCard({ platform, releases }: { platform: DownloadPlatform; releases: readonly ReleaseItem[] }) {
  const label = DOWNLOAD_PLATFORM_LABELS[platform];
  const multiArch = isMultiArchPlatform(platform);
  const publishLink = useMutation(api.appDownloads.publishLink);
  const [arch, setArch] = useState<DownloadArch>("x64");
  const [version, setVersion] = useState("");
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [pending, setPending] = useState(false);

  const current = findCurrentRelease(releases, platform, arch);

  const submit = () => {
    if (!version.trim()) return toast.error("Enter the version, such as 1.14.2.");
    if (!url.trim()) return toast.error("Paste the GitHub release file link.");
    setPending(true);
    void publishLink({
      platform,
      arch: multiArch ? arch : undefined,
      version: version.trim(),
      url: url.trim(),
      notes: notes.trim() || undefined,
    })
      .then(() => {
        toast.success(`${label}${multiArch ? ` (${arch})` : ""} ${version.trim()} now links to the GitHub release.`);
        setVersion("");
        setUrl("");
        setNotes("");
      })
      .catch((caught: unknown) => toast.error(readConvexError(caught, "Save failed.")))
      .finally(() => setPending(false));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          {label}
          {current ? <Badge variant="secondary">v{current.version}</Badge> : <Badge variant="outline">Not linked</Badge>}
        </CardTitle>
        <CardDescription>
          {current ? `Linked: ${current.externalUrl}` : `Link the ${label} file on a GitHub release.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-3">
          {multiArch ? (
            <Field>
              <FieldLabel htmlFor={`${platform}-link-arch`}>Architecture</FieldLabel>
              <Select value={arch} onValueChange={(value) => setArch(value as DownloadArch)}>
                <SelectTrigger id={`${platform}-link-arch`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DOWNLOAD_ARCHES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {DOWNLOAD_ARCH_LABELS[item]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${platform}-link-version`}>Version</FieldLabel>
            <Input id={`${platform}-link-version`} placeholder="0.1.1" value={version} onChange={(event) => setVersion(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${platform}-link-url`}>GitHub release file link</FieldLabel>
            <Input
              id={`${platform}-link-url`}
              type="url"
              placeholder="https://github.com/…/releases/download/…/file"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${platform}-link-notes`}>Release notes (optional)</FieldLabel>
            <Input id={`${platform}-link-notes`} value={notes} onChange={(event) => setNotes(event.target.value)} />
          </Field>
        </div>
        <div className="flex justify-end">
          <Button type="button" disabled={pending} onClick={submit}>
            {pending ? "Saving…" : "Save link"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function InstallerCard({ platform, releases, disabled }: { platform: DownloadPlatform; releases: readonly ReleaseItem[]; disabled: boolean }) {
  const label = DOWNLOAD_PLATFORM_LABELS[platform];
  const multiArch = isMultiArchPlatform(platform);
  const uploadUrl = useMutation(api.appDownloads.uploadUrl);
  const publish = useMutation(api.appDownloads.publish);
  const [arch, setArch] = useState<DownloadArch>("x64");
  const [version, setVersion] = useState("");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const current = findCurrentRelease(releases, platform, arch);

  const submit = async () => {
    if (!file) return toast.error("Choose an installer first.");
    const problem = installerProblem(platform, file);
    if (problem) return toast.error(problem);
    if (!version.trim()) return toast.error("Enter the version, such as 1.14.2.");
    setPending(true);
    try {
      setStatus("Uploading…");
      const { uploadUrl: url } = await uploadUrl({});
      const upload = await postInstaller(platform, file, url, (fraction) => setStatus(`Uploading… ${Math.round(fraction * 100)}%`));
      setStatus("Publishing…");
      await publish({
        platform,
        arch: multiArch ? arch : undefined,
        version: version.trim(),
        fileName: file.name,
        upload,
        notes: notes.trim() || undefined,
      });
      toast.success(`${label}${multiArch ? ` (${arch})` : ""} ${version.trim()} is now the download.`);
      setFile(null);
      setVersion("");
      setNotes("");
    } catch (caught: unknown) {
      toast.error(readConvexError(caught, "Publish failed."));
    } finally {
      setPending(false);
      setStatus(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          {label} app
          {current ? <Badge variant="secondary">v{current.version}</Badge> : <Badge variant="outline">Not published</Badge>}
        </CardTitle>
        <CardDescription>
          {current
            ? `${current.fileName} · ${current.size == null ? "linked" : formatInstallerSize(current.size)} · published ${formatWhen(current.publishedAt)}`
            : `Upload the ${label} installer people will download.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {current?.sha256 ? (
          <p className="break-all font-mono text-xs text-muted-foreground">SHA-256 {current.sha256}</p>
        ) : null}
        {multiArch ? (
          <Field>
            <FieldLabel htmlFor={`${platform}-arch`}>Architecture</FieldLabel>
            <Select value={arch} onValueChange={(value) => setArch(value as DownloadArch)}>
              <SelectTrigger id={`${platform}-arch`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DOWNLOAD_ARCHES.map((item) => (
                  <SelectItem key={item} value={item}>
                    {DOWNLOAD_ARCH_LABELS[item]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${platform}-version`}>Version</FieldLabel>
            <Input id={`${platform}-version`} placeholder="1.14.2" value={version} onChange={(event) => setVersion(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${platform}-file`}>Installer</FieldLabel>
            <Input
              id={`${platform}-file`}
              type="file"
              accept={installerAccept(platform)}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </Field>
        </div>
        <Field>
          <FieldLabel htmlFor={`${platform}-notes`}>Release notes (optional)</FieldLabel>
          <Input id={`${platform}-notes`} value={notes} onChange={(event) => setNotes(event.target.value)} />
        </Field>
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-muted-foreground">{status ?? (file ? `${file.name} · ${formatInstallerSize(file.size)}` : `Up to ${formatInstallerSize(INSTALLER_MAX_BYTES)}.`)}</span>
          <Button type="button" disabled={disabled || pending || !file} onClick={() => void submit()}>
            {pending ? "Working…" : "Upload and publish"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
