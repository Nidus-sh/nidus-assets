import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "@itam/convex/api";
import { Column, Picker, RNHostView, Row, Text } from "@expo/ui";
import { fillMaxWidth, weight } from "@expo/ui/jetpack-compose/modifiers";
import { useConvex } from "convex/react";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { ActionRow, Field, FormScreen, NavRow, Note, PrimaryButton, Section, SectionFooter, SectionHeader } from "~/components/ui";
import * as Auth from "~/lib/auth";
import { BACKENDS, backendById, backendSelectable } from "~/lib/backend";
import { errorMessage, useLive } from "~/lib/data";
import { routes } from "~/lib/routes";
import { cleanCompanySlug, isSsoCallback } from "~/lib/safety";
import { LAST_COMPANY_KEY, LAST_EMAIL_KEY, useSession } from "~/lib/session";
import { ThemeProvider, useTheme } from "~/lib/theme";

type Step = "identify" | "microsoft" | "password" | "code" | "recovery";

export default function SignInScreen() {
  return (
    <ThemeProvider forceDark>
      <SignIn />
    </ThemeProvider>
  );
}

/**
 * Two steps: the company first, then what its `signInOptions` call for. A
 * Microsoft company goes straight to Microsoft; any other (or unknown) company
 * gets email and password, so the app does not reveal which companies exist.
 */
function SignIn() {
  const session = useSession();
  const convex = useConvex();
  const theme = useTheme();
  const router = useRouter();
  const [company, setCompany] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<Step>("identify");
  const [brandName, setBrandName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Remounts the uncontrolled fields when a value is set from code.
  const [formKey, setFormKey] = useState(0);

  const slug = cleanCompanySlug(company);
  const emailLooksValid = email.includes("@") && email.includes(".") && !email.includes(" ");
  const signup = useLive(api.system.signupAvailable, {});
  const recoveryAvailable = useLive(
    api.ownerRecovery.signInAvailable,
    step !== "identify" && slug.length >= 2 ? { slug } : "skip",
  );
  const signupEnabled = signup.data?.enabled !== false;
  const canOwnerRecover = Boolean(recoveryAvailable.data?.available);

  useEffect(() => {
    void (async () => {
      setCompany((await AsyncStorage.getItem(LAST_COMPANY_KEY)) ?? "");
      setEmail((await AsyncStorage.getItem(LAST_EMAIL_KEY)) ?? "");
      setLoaded(true);
    })();
  }, []);

  // A signup link arrived: create the company and sign in.
  useEffect(() => {
    const token = session.pendingSignupToken;
    if (!token) return;
    session.setPendingSignupToken(null);
    void run(async () => {
      if (!(await session.confirmSignup(token))) {
        reset();
        setCompany((await AsyncStorage.getItem(LAST_COMPANY_KEY)) ?? company);
        setFormKey((key) => key + 1);
        throw new Error("Your company is already set up. Sign in with your email and password.");
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.pendingSignupToken]);

  // Android (or cold-started) Microsoft sign-in return arrived through Linking.
  useEffect(() => {
    const url = session.pendingSsoUrl;
    if (!url || busy) return;
    session.setPendingSsoUrl(null);
    void run(async () => {
      const pending = await Auth.consumePendingSso();
      if (!pending || pending.backendId !== session.backend.id) {
        throw new Error("Microsoft sign-in expired. Start again.");
      }
      setStep("microsoft");
      await finishMicrosoftCallback(url, pending.callbackUrl, pending.verifier);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.pendingSsoUrl, busy]);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    void Auth.clearPendingSso();
    setStep("identify");
    setPassword("");
    setCode("");
    setError(null);
    setBrandName(null);
  }

  async function finishMicrosoftCallback(url: string, expectedCallback: string, verifier: string) {
    // Only the callback this app asked for may finish the sign-in.
    if (!isSsoCallback(url, expectedCallback)) {
      throw new Error("Microsoft sign-in did not complete. Try again.");
    }
    const params = new URL(url).searchParams;
    const failure = params.get("error");
    if (failure) throw new Error(Auth.microsoftMessage(failure));
    const authCode = params.get("code");
    if (!authCode) throw new Error("Microsoft sign-in did not complete. Try again.");
    await session.begin(await Auth.exchangeMicrosoftCode(session.backend, authCode, verifier));
  }

  async function microsoft() {
    const pkce = await Auth.createPkce();
    const startUrl = Auth.microsoftStartUrl(session.backend, slug, pkce.challenge);
    const callbackUrl = Auth.microsoftCallbackUrl(session.backend);
    if (Platform.OS === "android") {
      // Android has no ASWebAuthenticationSession; openAuthSessionAsync races AppState against Linking
      // and drops callbacks after MFA app switches or process restarts. Open a Custom Tab in this task
      // and finish when the deep link arrives at the root Linking listener.
      await Auth.savePendingSso({
        verifier: pkce.verifier,
        backendId: session.backend.id,
        callbackUrl,
        startedAt: Date.now(),
      });
      await WebBrowser.openBrowserAsync(startUrl, { createTask: false, showInRecents: false });
      return;
    }
    const result = await WebBrowser.openAuthSessionAsync(
      startUrl,
      callbackUrl,
      // The production return is an https Universal Link; without this the session waits for a URL scheme named "https".
      { preferEphemeralSession: true, preferUniversalLinks: true },
    );
    if (result.type !== "success") return; // Closed: the Microsoft step offers a retry.
    await finishMicrosoftCallback(result.url, callbackUrl, pkce.verifier);
  }

  const continueFromIdentify = () =>
    run(async () => {
      if (slug.length < 2) return;
      await AsyncStorage.setItem(LAST_COMPANY_KEY, slug);
      const [options, preview] = await Promise.all([
        convex.query(api.companyUsers.signInOptions, { slug }),
        convex.query(api.tenants.previewBySlug, { slug }).catch(() => null),
      ]);
      setBrandName(preview?.brandName ?? null);
      const usesMicrosoft = options.found && options.microsoftEnabled && options.ssoConfigured;
      if (usesMicrosoft) {
        setStep("microsoft");
        await microsoft();
        return;
      }
      if (options.found && !options.passwordEnabled) {
        throw new Error("This company has no sign-in method configured yet. Ask your company admin.");
      }
      setStep("password");
    });

  const submitPassword = () =>
    run(async () => {
      if (!password || !emailLooksValid) return;
      await AsyncStorage.setItem(LAST_EMAIL_KEY, email.trim());
      try {
        const done = await session.signInWithPassword({
          slug,
          email: email.trim(),
          password,
          code: step === "code" ? code.trim() : undefined,
        });
        if (!done) setStep("code");
      } catch (caught) {
        if (step === "code") throw caught;
        const detail = errorMessage(caught);
        if (/too many|locked|wait|try again in|network|offline|fetch|timed out|unavailable/i.test(detail)) {
          throw caught;
        }
        throw new Error("Sign-in failed. Check the company, email and password.");
      }
    });

  const submitRecovery = () =>
    run(async () => {
      if (!emailLooksValid || !password || code.trim().length < 6) return;
      await AsyncStorage.setItem(LAST_EMAIL_KEY, email.trim());
      const token = await Auth.signInOwnerRecovery(session.backend, {
        slug,
        email: email.trim(),
        password,
        code: code.trim(),
      });
      await session.begin(token);
    });

  const subtitle = {
    identify: "Enter your company to continue.",
    microsoft: "This company signs in with Microsoft.",
    password: "Passwords are per company. The same email in another company has a separate password.",
    code: "Enter the 6-digit code from your authenticator app, or a recovery code.",
    recovery: "Break-glass owner recovery: enter the owner email, recovery password, and 6-digit authenticator code.",
  }[step];

  if (!loaded) return null;

  return (
    <FormScreen key={formKey}>
      <Section>
        <SectionHeader>
          <Column
            alignment="center"
            spacing={8}
            style={{ paddingVertical: 24, width: "100%" }}
            modifiers={Platform.OS === "android" ? [fillMaxWidth()] : undefined}
          >
            <RNHostView matchContents>
              <Image source={require("../../assets/splash-mark.png")} style={{ width: 64, height: 64 }} />
            </RNHostView>
            <Text textStyle={{ fontSize: 34, fontWeight: "bold", color: theme.text }}>Nidus</Text>
            <Text textStyle={{ fontSize: 17, color: theme.secondaryText }}>Built by IT, for IT.</Text>
          </Column>
        </SectionHeader>
      </Section>

      <Section title={brandName ? `Sign in to ${brandName}` : "Sign in"}>
        {step === "identify" ? (
          <Row
            spacing={6}
            alignment="center"
            modifiers={Platform.OS === "android" ? [fillMaxWidth()] : undefined}
          >
            <Field
              placeholder="your-company"
              accessibilityLabel="Company"
              defaultValue={company}
              onChangeText={setCompany}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="organization"
              returnKeyType="next"
              onSubmitEditing={() => void continueFromIdentify()}
              style={Platform.OS === "android" ? { paddingVertical: 10, paddingHorizontal: 0 } : undefined}
              modifiers={Platform.OS === "android" ? [weight(1)] : undefined}
            />
            <Text textStyle={{ color: theme.tertiaryText }} numberOfLines={1}>.nidus.sh</Text>
          </Row>
        ) : null}
        {step === "password" ? (
          <>
            <Field
              placeholder="you@company.com"
              accessibilityLabel="Work email"
              defaultValue={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="username"
            />
            <Field
              placeholder="Password"
              secureTextEntry
              onChangeText={setPassword}
              autoComplete="current-password"
              returnKeyType="go"
              onSubmitEditing={() => void submitPassword()}
            />
          </>
        ) : null}
        {step === "code" ? (
          <Field
            placeholder="Verification code"
            onChangeText={setCode}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="one-time-code"
            returnKeyType="go"
            onSubmitEditing={() => void submitPassword()}
          />
        ) : null}
        {step === "recovery" ? (
          <>
            <Field
              placeholder="owner@company.com"
              accessibilityLabel="Owner email"
              defaultValue={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Field
              placeholder="Recovery password"
              secureTextEntry
              onChangeText={setPassword}
            />
            <Field
              placeholder="6-digit authenticator code"
              keyboardType="number-pad"
              autoComplete="one-time-code"
              onChangeText={setCode}
              returnKeyType="go"
              onSubmitEditing={() => void submitRecovery()}
            />
          </>
        ) : null}
        <SectionFooter>
          <Note>{subtitle}</Note>
        </SectionFooter>
      </Section>

      <Section>
        {step === "identify" ? (
          <PrimaryButton label={busy ? "Checking…" : "Continue"} disabled={busy || slug.length < 2} onPress={continueFromIdentify} />
        ) : null}
        {step === "microsoft" ? (
          <PrimaryButton
            label={busy ? "Opening Microsoft…" : "Continue with Microsoft"}
            disabled={busy}
            onPress={() => void run(microsoft)}
          />
        ) : null}
        {step === "password" ? (
          <PrimaryButton
            label={busy ? "Signing in…" : "Sign in"}
            disabled={busy || !password || !emailLooksValid}
            onPress={submitPassword}
          />
        ) : null}
        {step === "code" ? (
          <PrimaryButton label={busy ? "Verifying…" : "Verify"} disabled={busy || code.trim().length < 6} onPress={submitPassword} />
        ) : null}
        {step === "recovery" ? (
          <PrimaryButton
            label={busy ? "Signing in…" : "Sign in with owner recovery"}
            disabled={busy || !emailLooksValid || !password || code.trim().length < 6}
            onPress={submitRecovery}
          />
        ) : null}
        {step === "password" ? (
          <ActionRow
            icon="mail"
            label="Forgot password?"
            onPress={() => router.push(routes.forgotPassword(slug))}
          />
        ) : null}
        {canOwnerRecover && (step === "microsoft" || step === "password") ? (
          <ActionRow
            icon="key"
            label="Owner recovery sign-in"
            onPress={() => {
              setPassword("");
              setCode("");
              setError(null);
              setStep("recovery");
            }}
          />
        ) : null}
        {step !== "identify" ? <ActionRow label="Change company" icon="chevronLeft" onPress={reset} /> : null}
        {error ? (
          <SectionFooter>
            <Note tone="danger">{error}</Note>
          </SectionFooter>
        ) : null}
      </Section>

      {step === "identify" ? (
        <Section>
          <NavRow
            icon="demo"
            title="Try the demo"
            subtitle="Explore a sample company. No account needed."
            onPress={() => void run(session.signInDemo)}
          />
          {signupEnabled ? (
            <NavRow icon="company" title="Create a company" subtitle="Start a 14-day Business trial." onPress={() => router.push("/create-company")} />
          ) : null}
        </Section>
      ) : null}

      {backendSelectable ? (
        <Section title="Developer backend">
          <Picker
            selectedValue={session.backend.id}
            onValueChange={(id) => void session.selectBackend(backendById(String(id)))}
          >
            {BACKENDS.map((backend) => (
              <Picker.Item key={backend.id} label={backend.label} value={backend.id} />
            ))}
          </Picker>
          <SectionFooter>
            <Note>{`${session.backend.deployment}. Release builds only contain Production. Each backend keeps its own sign-in.${Platform.OS === "android" ? " Microsoft sign-in on Development needs the local web server." : ""}`}</Note>
          </SectionFooter>
        </Section>
      ) : null}
    </FormScreen>
  );
}
