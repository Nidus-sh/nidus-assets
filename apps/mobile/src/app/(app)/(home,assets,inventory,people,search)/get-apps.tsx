import { api } from "@itam/convex/api";
import {
  ANDROID_BETA_GROUP_URL,
  ANDROID_PLAY_TESTING_URL,
  type DownloadArch,
  type DownloadPlatform,
} from "@itam/shared";
import * as Clipboard from "expo-clipboard";
import { Stack } from "expo-router";
import { useState } from "react";
import { Linking, Share } from "react-native";
import { ActionRow, ErrorNote, FormScreen, InfoRow, Loading, Message, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { formatDate } from "~/lib/format";

export { RouteError as ErrorBoundary };

type ReleaseSummary = {
  platform: DownloadPlatform;
  arch: string | null;
  version: string;
  fileName: string;
  size: number | null;
  sha256: string | null;
  externalUrl: string | null;
  notes: string | null;
  publishedAt: number;
};

function formatBytes(bytes: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export default function GetAppsScreen() {
  const catalog = useLive(api.appDownloads.downloads, {});
  const getLink = useMutation(api.appDownloads.downloadLink);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (catalog.status === "loading" && !catalog.data) {
    return (
      <>
        <Stack.Screen options={{ title: "Get apps" }} />
        <Loading />
      </>
    );
  }
  if (catalog.status === "error") {
    return (
      <>
        <Stack.Screen options={{ title: "Get apps" }} />
        <Message icon="warning" title="Couldn't load apps" message={catalog.error} />
      </>
    );
  }

  const d = catalog.data;

  async function openOrShare(
    platform: DownloadPlatform,
    arch: DownloadArch | undefined,
    mode: "open" | "share",
  ) {
    const key = `${platform}-${arch ?? "default"}-${mode}`;
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      const res = await getLink({ platform, ...(arch ? { arch } : {}) });
      if (mode === "open") {
        await Linking.openURL(res.url);
      } else {
        await Share.share({
          title: res.fileName,
          message: res.url,
          url: res.url,
        });
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusyKey(null);
    }
  }

  function renderRelease(
    title: string,
    platform: DownloadPlatform,
    release: ReleaseSummary | null,
    arch?: DownloadArch,
  ) {
    if (!release) return null;
    const keyBase = `${platform}-${arch ?? "default"}`;
    const meta = [
      `v${release.version}`,
      formatBytes(release.size),
      `Published ${formatDate(release.publishedAt)}`,
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <Section key={keyBase} title={title}>
        <InfoRow label="Release" value={meta} />
        <InfoRow label="File" value={release.fileName} />
        <ActionRow
          icon="download"
          label={busyKey === `${keyBase}-open` ? "Preparing link…" : `Download ${title}`}
          disabled={Boolean(busyKey)}
          onPress={() => void openOrShare(platform, arch, "open")}
        />
        <ActionRow
          icon="share"
          label="Share download link"
          disabled={Boolean(busyKey)}
          onPress={() => void openOrShare(platform, arch, "share")}
        />
        {release.sha256 ? (
          <ActionRow
            icon="key"
            label={`Copy SHA-256 (${release.sha256.slice(0, 12)}…)`}
            onPress={() =>
              void Clipboard.setStringAsync(release.sha256!).then(() =>
                setNotice(`${title} SHA-256 copied.`),
              )
            }
          />
        ) : null}
        {release.notes ? (
          <SectionFooter>
            <Note>{release.notes}</Note>
          </SectionFooter>
        ) : null}
      </Section>
    );
  }

  const hasAny =
    Boolean(d.appStoreUrl) ||
    Boolean(d.microsoftStoreUrl) ||
    Boolean(d.androidPlayBeta) ||
    Boolean(d.android) ||
    Boolean(d.mac) ||
    Boolean(d.windowsArches.x64) ||
    Boolean(d.windowsArches.arm64) ||
    Boolean(d.linuxArches.x64) ||
    Boolean(d.linuxArches.arm64);

  return (
    <>
      <Stack.Screen options={{ title: "Get apps" }} />
      <FormScreen>
        {notice ? (
          <Section>
            <SectionFooter>
              <Note>{notice}</Note>
            </SectionFooter>
          </Section>
        ) : null}
        <ErrorNote message={error} />

        {d.appStoreUrl ? (
          <Section title="iPhone & iPad">
            <ActionRow
              icon="download"
              label="Open in the App Store"
              onPress={() => void Linking.openURL(d.appStoreUrl!)}
            />
            <ActionRow
              icon="share"
              label="Share App Store link"
              onPress={() =>
                void Share.share({ message: d.appStoreUrl!, url: d.appStoreUrl! })
              }
            />
          </Section>
        ) : null}

        {d.androidEnabled && d.androidPlayBeta ? (
          <Section title="Android (Google Play beta)">
            <ActionRow
              icon="people"
              label="1. Join beta Google Group"
              onPress={() => void Linking.openURL(ANDROID_BETA_GROUP_URL)}
            />
            <ActionRow
              icon="download"
              label="2. Opt in on Google Play"
              onPress={() => void Linking.openURL(ANDROID_PLAY_TESTING_URL)}
            />
            <ActionRow
              icon="share"
              label="Share Google Play beta link"
              onPress={() =>
                void Share.share({ message: ANDROID_PLAY_TESTING_URL, url: ANDROID_PLAY_TESTING_URL })
              }
            />
            <SectionFooter>
              <Note>Use the same Google account in the beta group and Google Play for automatic updates.</Note>
            </SectionFooter>
          </Section>
        ) : null}

        {d.androidEnabled ? renderRelease(d.androidPlayBeta ? "Android (direct APK)" : "Android", "android", d.android) : null}
        {d.macEnabled ? renderRelease("macOS", "mac", d.mac) : null}
        {d.windowsEnabled && d.microsoftStoreUrl ? (
          <Section title="Windows (Microsoft Store)">
            <ActionRow
              icon="download"
              label="Open in the Microsoft Store"
              onPress={() => void Linking.openURL(d.microsoftStoreUrl!)}
            />
            <ActionRow
              icon="share"
              label="Share Microsoft Store link"
              onPress={() =>
                void Share.share({ message: d.microsoftStoreUrl!, url: d.microsoftStoreUrl! })
              }
            />
            <SectionFooter>
              <Note>Signed for Windows 10 and 11 (x64 and ARM64) with automatic updates from the Microsoft Store.</Note>
            </SectionFooter>
          </Section>
        ) : null}
        {d.windowsEnabled ? renderRelease("Windows (x64)", "windows", d.windowsArches.x64, "x64") : null}
        {d.windowsEnabled ? renderRelease("Windows (ARM64)", "windows", d.windowsArches.arm64, "arm64") : null}
        {d.linuxEnabled ? renderRelease("Linux (x64)", "linux", d.linuxArches.x64, "x64") : null}
        {d.linuxEnabled ? renderRelease("Linux (ARM64)", "linux", d.linuxArches.arm64, "arm64") : null}

        {!hasAny ? (
          <Section>
            <InfoRow label="No installer downloads are published right now." value="" />
          </Section>
        ) : null}
      </FormScreen>
    </>
  );
}
