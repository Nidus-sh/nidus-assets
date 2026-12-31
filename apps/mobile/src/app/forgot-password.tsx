import AsyncStorage from "@react-native-async-storage/async-storage";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { SheetHeader } from "~/components/sheet";
import { ActionRow, ErrorNote, Field, FormScreen, Note, Section, SectionFooter } from "~/components/ui";
import * as Auth from "~/lib/auth";
import { errorMessage } from "~/lib/data";
import { routes } from "~/lib/routes";
import { cleanCompanySlug } from "~/lib/safety";
import { LAST_COMPANY_KEY, LAST_EMAIL_KEY, useSession } from "~/lib/session";

export default function ForgotPasswordSheet() {
  const params = useLocalSearchParams<{ slug?: string }>();
  const router = useRouter();
  const session = useSession();

  const [company, setCompany] = useState(params.slug ?? "");
  const [email, setEmail] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      if (!params.slug) {
        setCompany((await AsyncStorage.getItem(LAST_COMPANY_KEY)) ?? "");
      }
      setEmail((await AsyncStorage.getItem(LAST_EMAIL_KEY)) ?? "");
      setLoaded(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const slug = cleanCompanySlug(company);
  const emailValid = email.includes("@") && email.includes(".") && !email.includes(" ");

  async function onSubmit() {
    if (slug.length < 2 || !emailValid) return;
    setBusy(true);
    setError(null);
    try {
      await AsyncStorage.setItem(LAST_COMPANY_KEY, slug);
      await AsyncStorage.setItem(LAST_EMAIL_KEY, email.trim());
      await Auth.requestPasswordReset(session.backend, slug, email.trim());
      setSent(true);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return null;

  return (
    <>
      <SheetHeader
        title="Reset password"
        confirm={sent ? undefined : "Send link"}
        cancelLabel={sent ? "Done" : "Cancel"}
        busy={busy}
        disabled={slug.length < 2 || !emailValid}
        onConfirm={sent ? undefined : () => void onSubmit()}
      />
      <FormScreen>
        {sent ? (
          <Section title="Check your email">
            <SectionFooter>
              <Note>
                {`If an account with a confirmed email exists at ${email.trim()} for ${slug}.nidus.sh, we sent a password reset link. Open the link on this device or paste its token below.`}
              </Note>
            </SectionFooter>
            <ActionRow
              icon="key"
              label="I have a reset token"
              onPress={() => {
                router.back();
                router.push(routes.resetPassword({ slug }));
              }}
            />
            <ActionRow label="Back to sign in" onPress={() => router.back()} />
          </Section>
        ) : (
          <>
            <Section title="Account">
              <Field
                label="Company"
                placeholder="your-company"
                defaultValue={company}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setCompany}
              />
              <Field
                label="Work email"
                placeholder="you@company.com"
                defaultValue={email}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setEmail}
              />
              <SectionFooter>
                <Note>Passwords are per company. Microsoft sign-in accounts reset passwords with Microsoft instead.</Note>
              </SectionFooter>
            </Section>
            <Section>
              <ActionRow
                icon="key"
                label="Already have a reset token?"
                onPress={() => {
                  router.back();
                  router.push(routes.resetPassword({ slug: slug || undefined }));
                }}
              />
            </Section>
          </>
        )}
        <ErrorNote message={error} />
      </FormScreen>
    </>
  );
}
