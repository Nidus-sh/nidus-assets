import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "@itam/convex/api";
import { suggestSlug } from "@itam/shared";
import { Row, Text } from "@expo/ui";
import { useConvex } from "convex/react";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { ActionRow, Field, FormScreen, Note, PrimaryButton, Section, SectionFooter } from "~/components/ui";
import * as Auth from "~/lib/auth";
import { errorMessage } from "~/lib/data";
import { cleanCompanySlug } from "~/lib/safety";
import { LAST_COMPANY_KEY, LAST_EMAIL_KEY, signupToken, useSession } from "~/lib/session";
import { useTheme } from "~/lib/theme";

type SlugCheck = { status: "available" | "taken" | "reserved" | "invalid"; message: string; signupEnabled: boolean };

/** `companyPasswordProblem` on the server: 12 to 128 characters, not the email. */
function passwordProblem(password: string, email: string) {
  if (!password) return null;
  if (password.length < 12) return "Use at least 12 characters.";
  if (password.length > 128) return "Use at most 128 characters.";
  if (email && password.toLowerCase().includes(email)) return "Don't use your email in the password.";
  return null;
}

/**
 * "Create a company" (#100): the web's `/start` signup. The app always starts the
 * 14-day Business trial with no card; plans are bought later in Account → Plan & billing.
 * Nothing is created until the owner opens the emailed link: on this device it opens the
 * app (`/start/confirm`) and signs them in; from another device they paste it here.
 */
export default function CreateCompanyScreen() {
  const session = useSession();
  const convex = useConvex();
  const theme = useTheme();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [ownerName, setOwnerName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [check, setCheck] = useState<SlugCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [pastedLink, setPastedLink] = useState("");

  const cleanSlug = cleanCompanySlug(slug);
  const cleanEmail = email.trim().toLowerCase();
  const emailLooksValid = cleanEmail.includes("@") && cleanEmail.includes(".") && !cleanEmail.includes(" ");
  const problem = passwordProblem(password, cleanEmail);
  const available = check?.status === "available" && check.signupEnabled;
  const canSubmit =
    name.trim().length >= 2 && available && ownerName.trim().length >= 2 && emailLooksValid && password.length >= 12 && !problem;
  const pastedToken = signupToken(pastedLink.trim());

  // Check the subdomain once typing pauses.
  useEffect(() => {
    if (!cleanSlug) {
      setCheck(null);
      setChecking(false);
      return;
    }
    let current = true;
    setChecking(true);
    const timer = setTimeout(() => {
      convex
        .query(api.signup.check, { slug: cleanSlug })
        .then((result) => current && setCheck(result))
        .catch(() => current && setCheck(null))
        .finally(() => current && setChecking(false));
    }, 350);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [cleanSlug, convex]);

  async function submit() {
    if (!canSubmit || busy) return;
    setBusy(true);
    setError(null);
    try {
      await Auth.requestSignup(session.backend, {
        name: name.trim(),
        slug: cleanSlug,
        ownerName: ownerName.trim(),
        email: cleanEmail,
        password,
        client: Platform.OS === "android" ? "android" : "ios",
      });
      setPassword("");
      setSentTo(cleanEmail);
      await AsyncStorage.multiSet([
        [LAST_COMPANY_KEY, cleanSlug],
        [LAST_EMAIL_KEY, cleanEmail],
      ]);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function confirmPasted() {
    if (!pastedToken || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!(await session.confirmSignup(pastedToken))) {
        setError("That link was already used. Go back and sign in with your email and password.");
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const slugNote = checking
    ? "Checking…"
    : check && cleanSlug
      ? !check.signupEnabled
        ? "Signup is closed right now. Contact Nidus and we will set up your company."
        : check.status === "available"
          ? `nidus.sh/${cleanSlug} is available.`
          : check.message
      : "Your company's Nidus address. You can't change it later.";
  const slugTone = check && cleanSlug && !checking && !available ? "danger" : "secondary";

  if (sentTo) {
    return (
      <FormScreen>
        <Section title="Check your email">
          <Note tone="secondary">{`We sent a link to ${sentTo}. Open it on this device to finish; it works for 24 hours.`}</Note>
        </Section>
        <Section title="Email on another device?">
          <Field
            placeholder="https://nidus.sh/start/confirm?…"
            accessibilityLabel="Confirmation link"
            onChangeText={setPastedLink}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            onSubmitEditing={() => void confirmPasted()}
          />
          <SectionFooter>
            <Note>Paste the link from the email here.</Note>
          </SectionFooter>
        </Section>
        <Section>
          <PrimaryButton label={busy ? "Signing in…" : "Continue"} disabled={busy || !pastedToken} onPress={() => void confirmPasted()} />
          <ActionRow
            label="Use a different email"
            icon="chevronLeft"
            onPress={() => {
              setSentTo(null);
              setError(null);
              setPastedLink("");
            }}
          />
          {error ? (
            <SectionFooter>
              <Note tone="danger">{error}</Note>
            </SectionFooter>
          ) : null}
        </Section>
      </FormScreen>
    );
  }

  return (
    <FormScreen>
      <Section title="Company">
        <Field
          placeholder="Company name"
          accessibilityLabel="Company name"
          onChangeText={(value) => {
            setName(value);
            if (!slugEdited) setSlug(suggestSlug(value));
          }}
          autoComplete="organization"
          returnKeyType="next"
        />
        <Row spacing={4} alignment="center">
          <Text textStyle={{ color: theme.tertiaryText }}>nidus.sh/</Text>
          <Field
            // Follows the name until it is edited by hand.
            key={slugEdited ? "edited" : `suggested-${slug}`}
            placeholder="your-company"
            accessibilityLabel="Company address"
            defaultValue={slug}
            onChangeText={(value) => {
              setSlug(value);
              setSlugEdited(true);
            }}
            keyboardType="ascii-capable"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="next"
          />
        </Row>
        <SectionFooter>
          <Note tone={slugTone}>{slugNote}</Note>
        </SectionFooter>
      </Section>

      <Section title="You">
        <Field placeholder="Your name" accessibilityLabel="Your name" onChangeText={setOwnerName} autoComplete="name" returnKeyType="next" />
        <Field
          placeholder="you@company.com"
          accessibilityLabel="Work email"
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="username"
          returnKeyType="next"
        />
        <Field
          placeholder="Password (12 or more characters)"
          accessibilityLabel="Password"
          secureTextEntry
          onChangeText={setPassword}
          autoComplete="new-password"
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
        />
        <SectionFooter>
          <Note tone={problem ? "danger" : "secondary"}>{problem ?? "You become the company's owner."}</Note>
        </SectionFooter>
      </Section>

      <Section>
        <PrimaryButton label={busy ? "Sending…" : "Create company"} disabled={busy || !canSubmit} onPress={() => void submit()} />
        <ActionRow label="Terms of service" icon="link" onPress={() => void WebBrowser.openBrowserAsync("https://nidus.sh/terms")} />
        <ActionRow label="Privacy policy" icon="link" onPress={() => void WebBrowser.openBrowserAsync("https://nidus.sh/privacy")} />
        <SectionFooter>
          <Note tone={error ? "danger" : "secondary"}>
            {error ?? "Start with 14 days of Business, free. No card needed. By continuing you agree to the terms and privacy policy."}
          </Note>
        </SectionFooter>
      </Section>
    </FormScreen>
  );
}
