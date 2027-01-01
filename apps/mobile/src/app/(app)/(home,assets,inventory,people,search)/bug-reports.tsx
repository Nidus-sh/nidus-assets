import { api } from "@itam/convex/api";
import { Switch } from "@expo/ui";
import * as ImagePicker from "expo-image-picker";
import { Stack } from "expo-router";
import { useState } from "react";
import { Alert, Linking, Platform } from "react-native";
import { ActionRow, EmptyState, ErrorNote, Field, FormScreen, InfoRow, Loading, Message, NavRow, Note, RouteError, Section, SectionFooter } from "~/components/ui";
import { errorMessage, useLive, useMutation } from "~/lib/data";
import { preparePhoto, uploadToSignedUrl } from "~/lib/files";
import { formatDateTime } from "~/lib/format";

export { RouteError as ErrorBoundary };

const STATUS_LABELS: Record<string, string> = {
  new: "Submitted",
  investigating: "Investigating",
  fixed: "Fixed",
  closed: "Closed",
};

export default function BugReportsScreen() {
  const context = useLive(api.bugReports.formContext, {});
  const list = useLive(api.bugReports.listForCompany, {});
  const getUploadUrl = useMutation(api.bugReports.generateScreenshotUploadUrl);
  const submit = useMutation(api.bugReports.submit);

  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [expected, setExpected] = useState("");
  const [extraCodes, setExtraCodes] = useState("");
  const [includeRecent, setIncludeRecent] = useState(true);
  const [screenshotUri, setScreenshotUri] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function pickScreenshot() {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert("Allow access", "Turn on Photos for Nidus in Settings to attach a screenshot.");
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.9,
    });
    if (picked.canceled || !picked.assets[0]) return;
    const asset = picked.assets[0];
    const resized = await preparePhoto(asset.uri, asset.width, asset.height);
    setScreenshotUri(resized);
  }

  async function onSubmit() {
    setError(null);
    setNotice(null);
    if (title.trim().length < 4) {
      setError("Give a short summary of at least 4 characters.");
      return;
    }
    if (details.trim().length < 10) {
      setError("Describe what happened in a sentence or two.");
      return;
    }
    setBusy(true);
    try {
      let screenshot: string | undefined;
      if (screenshotUri) {
        const { uploadUrl } = await getUploadUrl({});
        screenshot = await uploadToSignedUrl(uploadUrl, screenshotUri, "image/jpeg");
      }
      const codes = extraCodes
        .split(/[\s,]+/)
        .map((c) => c.trim())
        .filter(Boolean);
      await submit({
        title: title.trim(),
        details: details.trim(),
        expected: expected.trim() || undefined,
        errorCodes: codes.length > 0 ? codes : undefined,
        includeRecentErrors: includeRecent,
        path: "mobile",
        userAgent: `Nidus Mobile (${Platform.OS} ${String(Platform.Version)})`,
        screenshot,
      });
      setTitle("");
      setDetails("");
      setExpected("");
      setExtraCodes("");
      setScreenshotUri(null);
      setFormKey((k) => k + 1);
      setNotice("Bug report sent to the Nidus team. Thank you!");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const recentErrors = context.data?.recentErrors ?? [];

  return (
    <>
      <Stack.Screen options={{ title: "Report a bug" }} />
      {list.status === "loading" && !list.data ? (
        <Loading />
      ) : list.status === "error" ? (
        <Message icon="warning" title="Couldn't load reports" message={list.error} />
      ) : (
        <FormScreen>
          {notice ? (
            <Section>
              <SectionFooter>
                <Note>{notice}</Note>
              </SectionFooter>
            </Section>
          ) : null}
          <ErrorNote message={error} />

          <Section title="Send a report">
            <Field
              key={`t-${formKey}`}
              label="Summary"
              placeholder="What went wrong?"
              onChangeText={setTitle}
            />
            <Field
              key={`d-${formKey}`}
              placeholder="Steps or details of what happened"
              multiline
              numberOfLines={4}
              onChangeText={setDetails}
            />
            <Field
              key={`e-${formKey}`}
              placeholder="What you expected (optional)"
              multiline
              numberOfLines={2}
              onChangeText={setExpected}
            />
            <Field
              key={`c-${formKey}`}
              label="Error codes"
              placeholder="Optional (e.g. NX-1A2B)"
              autoCapitalize="characters"
              autoCorrect={false}
              onChangeText={setExtraCodes}
            />
            {recentErrors.length > 0 ? (
              <Switch
                label={`Attach ${recentErrors.length} recent error code${recentErrors.length === 1 ? "" : "s"}`}
                value={includeRecent}
                onValueChange={setIncludeRecent}
              />
            ) : null}
            {screenshotUri ? (
              <>
                <InfoRow label="Screenshot" value="Attached" />
                <ActionRow
                  destructive
                  label="Remove screenshot"
                  onPress={() => setScreenshotUri(null)}
                />
              </>
            ) : (
              <ActionRow icon="photo" label="Attach screenshot" onPress={() => void pickScreenshot()} />
            )}
            <ActionRow
              icon="bug"
              label={busy ? "Sending…" : "Send bug report"}
              disabled={busy || title.trim().length < 4 || details.trim().length < 10}
              onPress={() => void onSubmit()}
            />
          </Section>

          <Section
            title={
              list.data.companyWide
                ? `Company reports (${list.data.reports.length})`
                : `Your reports (${list.data.reports.length})`
            }
          >
            {list.data.reports.length === 0 ? (
              <EmptyState
                icon="bug"
                title="No bug reports yet"
                message="Reports you submit and replies from the Nidus team appear here."
              />
            ) : null}
            {list.data.reports.map((rep) => (
              <NavRow
                key={rep.id}
                icon="bug"
                title={rep.title}
                subtitle={[
                  list.data.companyWide && !rep.mine ? rep.reporterName : null,
                  formatDateTime(rep.createdAt),
                  rep.errorCodes.length > 0 ? rep.errorCodes.join(", ") : null,
                  rep.operatorNote ? `Reply: ${rep.operatorNote}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={STATUS_LABELS[rep.status] ?? rep.status}
                onPress={() =>
                  Alert.alert(
                    rep.title,
                    [
                      rep.details,
                      rep.expected ? `\nExpected: ${rep.expected}` : null,
                      rep.operatorNote ? `\nNidus team: ${rep.operatorNote}` : null,
                    ]
                      .filter(Boolean)
                      .join("\n"),
                    [
                      ...(rep.screenshotUrl
                        ? [
                            {
                              text: "Open screenshot",
                              onPress: () => void Linking.openURL(rep.screenshotUrl!),
                            },
                          ]
                        : []),
                      { text: "Close", style: "cancel" as const },
                    ],
                  )
                }
              />
            ))}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
