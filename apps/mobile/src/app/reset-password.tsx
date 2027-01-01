import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "@itam/convex/api";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, InfoRow, Loading, Note, Section, SectionFooter } from "~/components/ui";
import * as Auth from "~/lib/auth";
import { errorMessage, useLive } from "~/lib/data";
import { cleanCompanySlug } from "~/lib/safety";
import { LAST_COMPANY_KEY, LAST_EMAIL_KEY, useSession } from "~/lib/session";

export default function ResetPasswordSheet() {
  const params = useLocalSearchParams<{ token?: string; slug?: string }>();
  const router = useRouter();
  const session = useSession();

  const [token, setToken] = useState(params.token?.trim() ?? "");
  const [companyFallback, setCompanyFallback] = useState(params.slug ?? "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const info = useLive(
    api.emails.tokenInfo,
    token.trim().length >= 16 ? { token: token.trim() } : "skip",
  );

  const resolvedSlug = info.data?.companySlug ?? cleanCompanySlug(companyFallback);
  const isInvite = info.data?.purpose === "company_invite";

  async function onSubmit() {
    setError(null);
    if (!token.trim()) {
      setError("Paste or open the link from your email.");
      return;
    }
    if (resolvedSlug.length < 2) {
      setError("Enter your company slug.");
      return;
    }
    if (password.length < 12 || password.length > 128) {
      setError("Choose a password between 12 and 128 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    if (info.data?.email && password.toLowerCase() === info.data.email.toLowerCase()) {
      setError("Choose a password that is not your email address.");
      return;
    }

    setBusy(true);
    try {
      await Auth.completePasswordReset(session.backend, resolvedSlug, token.trim(), password);
      await AsyncStorage.setItem(LAST_COMPANY_KEY, resolvedSlug);
      if (info.data?.email) {
        await AsyncStorage.setItem(LAST_EMAIL_KEY, info.data.email);
      }
      setDone(true);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader
        title={isInvite ? "Set your password" : "Choose new password"}
        confirm={done ? undefined : "Save"}
        cancelLabel={done ? "Done" : "Cancel"}
        busy={busy}
        disabled={!token.trim() || resolvedSlug.length < 2 || password.length < 12 || password !== confirmPassword}
        onConfirm={done ? undefined : () => void onSubmit()}
      />
      <FormScreen>
        {done ? (
          <Section title="Password saved">
            <SectionFooter>
              <Note>
                {session.phase === "signedIn"
                  ? "Your new password is active."
                  : `Sign in to ${resolvedSlug}.nidus.sh with your email and new password.`}
              </Note>
            </SectionFooter>
            <ActionRow
              icon="check"
              label={session.phase === "signedIn" ? "Close" : "Continue to sign in"}
              onPress={() => router.back()}
            />
          </Section>
        ) : (
          <>
            {!params.token ? (
              <Section title="Reset token">
                <Field
                  label="Token"
                  placeholder="Paste token from email link"
                  defaultValue={token}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onChangeText={setToken}
                />
              </Section>
            ) : null}

            {token.trim().length >= 16 && info.status === "loading" ? <Loading /> : null}

            {token.trim().length >= 16 && info.status === "ready" && info.data === null ? (
              <Section>
                <SectionFooter>
                  <Note tone="danger">This link has expired or was already used. Request a new password reset email.</Note>
                </SectionFooter>
              </Section>
            ) : null}

            {info.data ? (
              <Section title="Account">
                {info.data.companyName ? <InfoRow label="Company" value={info.data.companyName} /> : null}
                <InfoRow label="Email" value={info.data.email} />
              </Section>
            ) : !info.data ? (
              <Section title="Company">
                <Field
                  label="Company slug"
                  placeholder="your-company"
                  defaultValue={companyFallback}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onChangeText={setCompanyFallback}
                />
              </Section>
            ) : null}

            <Section title="New password">
              <Field
                placeholder="New password (12+ characters)"
                secureTextEntry
                autoComplete="new-password"
                onChangeText={setPassword}
              />
              <Field
                placeholder="Confirm new password"
                secureTextEntry
                autoComplete="new-password"
                onChangeText={setConfirmPassword}
              />
              <SectionFooter>
                <Note>Use at least 12 characters.</Note>
              </SectionFooter>
            </Section>
          </>
        )}
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
