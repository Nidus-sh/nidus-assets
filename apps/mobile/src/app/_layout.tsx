import * as Linking from "expo-linking";
import { DarkTheme, DefaultTheme, ThemeProvider as NavigationThemeProvider, Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useEffect, useMemo } from "react";
import { Platform } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { isAnySsoCallback } from "~/lib/safety";
import { SessionProvider, signupToken, useSession } from "~/lib/session";
import { ThemeProvider, useTheme } from "~/lib/theme";

void SplashScreen.preventAutoHideAsync();
SplashScreen.setOptions({ fade: true, duration: 200 });

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <SessionProvider>
          <ThemeProvider>
            <NavigationTheme>
              <Gate />
            </NavigationTheme>
          </ThemeProvider>
        </SessionProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

/**
 * React Navigation's theme. Native stack headers take their light or dark style from it
 * (`experimental_userInterfaceStyle`), so without it every header, its blur and its glass
 * buttons stay light in dark mode.
 */
function NavigationTheme({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const value = useMemo(() => {
    const base = theme.dark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      dark: theme.dark,
      colors: {
        ...base.colors,
        primary: theme.tint,
        background: theme.groupedBackground,
        card: theme.groupedBackground,
        text: theme.text,
        border: theme.separator,
      },
    };
  }, [theme]);
  return <NavigationThemeProvider value={value}>{children}</NavigationThemeProvider>;
}

/** Routes drawn without a sheet's header. */
const FULL_SCREEN = new Set(["index", "sign-in", "change-password-required", "(app)", "scan"]);
/** Modal sheets that host their own nested Stack header. */
const NESTED_SHEETS = new Set(["account"]);

const sheet = {
  presentation: "modal",
  headerShown: true,
  headerLargeTitle: false,
  headerShadowVisible: false,
} as const;

/** Sign-in until there is a session, then the app (or the forced password change). */
function Gate() {
  const session = useSession();
  const theme = useTheme();
  const { phase, access } = session;

  useEffect(() => {
    if (phase !== "restoring") void SplashScreen.hideAsync();
  }, [phase]);

  // A company created in the app is confirmed from its emailed link (Universal Link / App Link).
  const url = Linking.useLinkingURL();
  useEffect(() => {
    const token = url ? signupToken(url) : null;
    if (token) session.setPendingSignupToken(token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  // Android Microsoft sign-in returns here via deep link (both warm onNewIntent and cold start).
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const handle = (incoming: string | null) => {
      if (!incoming || !isAnySsoCallback(incoming)) return;
      session.setPendingSsoUrl(incoming);
    };
    const initial = Linking.getLinkingURL();
    if (initial && isAnySsoCallback(initial)) {
      Linking.clearInitialURL();
      handle(initial);
    }
    const sub = Linking.addEventListener("url", (event) => handle(event.url));
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  const signedIn = phase === "signedIn";
  const mustChange = signedIn && access?.status === "password_change_required";

  return (
    <>
      <StatusBar style={!signedIn || theme.dark ? "light" : "dark"} />
      <Stack
        screenOptions={({ route }) =>
          // Every route outside the app shell and sign-in is a sheet opened from some screen.
          FULL_SCREEN.has(route.name)
            ? { headerShown: false, contentStyle: { backgroundColor: theme.groupedBackground } }
            : NESTED_SHEETS.has(route.name)
              ? { presentation: "modal", headerShown: false, contentStyle: { backgroundColor: theme.sheetBackground } }
              : {
                  ...sheet,
                  headerTintColor: theme.tint,
                  headerTitleStyle: { color: theme.text },
                  headerStyle: { backgroundColor: theme.sheetBackground },
                  contentStyle: { backgroundColor: theme.sheetBackground },
                }
        }
      >
        <Stack.Screen name="index" options={{ animation: "none" }} />
        <Stack.Screen name="public-sign-receipt" options={{ ...sheet, presentation: "fullScreenModal" }} />
        <Stack.Screen name="reset-password" options={{ title: "Reset password" }} />
        <Stack.Screen name="verify-email" options={{ title: "Confirm email" }} />
        <Stack.Protected guard={!signedIn && phase !== "restoring"}>
          <Stack.Screen name="sign-in" />
          <Stack.Screen name="create-company" options={{ title: "Create a company" }} />
          <Stack.Screen name="forgot-password" options={{ title: "Reset password" }} />
        </Stack.Protected>
        <Stack.Protected guard={mustChange}>
          <Stack.Screen name="change-password-required" />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && !mustChange}>
          <Stack.Screen name="(app)" />
          <Stack.Screen name="account" options={{ presentation: "modal", headerShown: false }} />
          <Stack.Screen name="scan" options={{ presentation: "fullScreenModal", animation: "fade" }} />
          <Stack.Screen
            name="photo-viewer"
            options={{ presentation: "fullScreenModal", animation: "fade", headerShown: false, contentStyle: { backgroundColor: "#000" } }}
          />
          <Stack.Screen name="sign-receipt/[id]" options={{ ...sheet, presentation: "fullScreenModal" }} />
        </Stack.Protected>
      </Stack>
    </>
  );
}
