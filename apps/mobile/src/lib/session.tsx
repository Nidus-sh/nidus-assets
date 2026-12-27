import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "@itam/convex/api";
import { ConvexProvider, ConvexReactClient, useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import * as SecureStore from "expo-secure-store";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as Auth from "./auth";
import { type Backend, saveBackend, savedBackend } from "./backend";
import { clearQueryCache } from "./data";
import { clearAccountDrafts } from "./drafts";
import { countDraftKey, endsSession, singleFlight } from "./safety";
import { trips } from "./trips";
import { clearLegacySession, readLegacySession } from "../../modules/nidus-native/src";

export type MyAccess = FunctionReturnType<typeof api.authz.getMyAccess>;
export type CompanyModules = FunctionReturnType<typeof api.companyModules.mine>;
type Phase = "restoring" | "signedOut" | "signedIn";

/** Modules on before the flags load (`DEFAULT_FEATURES` in packages/shared/src/projects.ts). */
const DEFAULT_MODULES = ["inventory", "invoices", "discovery", "support", "receipts", "reports", "exports", "imports"];
/** `DEMO_COMPANY_SLUG` in packages/shared/src/company.ts. */
export const DEMO_SLUG = "demo";

const KEYCHAIN = { keychainService: "sh.nidus.app.session" } as const;
const tokenKey = (backend: Backend) => `session.${backend.id}`;

export const LAST_COMPANY_KEY = "nidus.lastCompany";
export const LAST_EMAIL_KEY = "nidus.lastEmail";

type SessionValue = {
  backend: Backend;
  phase: Phase;
  /** Null until `authz:getMyAccess` answers. */
  access: MyAccess | null;
  accessError: string | null;
  modules: CompanyModules | null;
  isDemo: boolean;
  sessionToken: string | null;
  /** Whose offline drafts this device sends: `backend:userId`. */
  draftAccount: string | null;
  can: (permission: string) => boolean;
  has: (feature: string) => boolean;
  selectBackend: (backend: Backend) => Promise<void>;
  signInWithPassword: (input: { slug: string; email: string; password: string; code?: string }) => Promise<boolean>;
  begin: (token: string) => Promise<void>;
  signInDemo: () => Promise<void>;
  confirmSignup: (token: string) => Promise<boolean>;
  changePassword: (current: string, next: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Set by push registration so sign-out can unregister this device. */
  pushToken: React.MutableRefObject<string | null>;
  /** A company-signup link that arrived while signed out (`/start/confirm?token=`). */
  pendingSignupToken: string | null;
  setPendingSignupToken: (token: string | null) => void;
  /** A Microsoft sign-in return link that arrived via Linking (Android). */
  pendingSsoUrl: string | null;
  setPendingSsoUrl: (url: string | null) => void;
};

const SessionContext = createContext<SessionValue | null>(null);

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession outside SessionProvider");
  return value;
}

function jwtExpiry(jwt: string) {
  try {
    const part = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), "=")));
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * Sign-in state for the selected backend, plus the live Convex client.
 * Unlike the Swift app (HTTP calls), every screen subscribes with `useQuery`
 * and updates live.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [backend, setBackend] = useState<Backend | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [demo, setDemo] = useState(false);
  const [pendingSignupToken, setPendingSignupToken] = useState<string | null>(null);
  const [pendingSsoUrl, setPendingSsoUrl] = useState<string | null>(null);
  const pushToken = useRef<string | null>(null);

  // Restore the saved backend and its session (migrating once from the Swift app's Keychain item on iOS).
  useEffect(() => {
    void (async () => {
      const saved = await savedBackend();
      let stored = await SecureStore.getItemAsync(tokenKey(saved), KEYCHAIN).catch(() => null);
      if (!stored) {
        const legacy = readLegacySession(saved.id);
        if (legacy) {
          stored = legacy;
          await SecureStore.setItemAsync(tokenKey(saved), legacy, KEYCHAIN)
            .then(() => clearLegacySession(saved.id))
            .catch(() => undefined);
        }
      }
      setBackend(saved);
      setToken(stored);
      setRestored(true);
    })();
  }, []);

  const client = useMemo(
    () => (backend ? new ConvexReactClient(backend.convexUrl, { unsavedChangesWarning: false }) : null),
    [backend],
  );
  useEffect(() => () => void client?.close(), [client]);

  const persist = useCallback(
    async (next: string | null, isDemo: boolean) => {
      if (!backend) return;
      // The demo's token lives only in memory, so closing the app leaves the demo.
      // Dev builds keep it so a Metro reload does not sign the demo out.
      // An unsigned simulator build has no keychain; the session then lasts until the app closes.
      if (next && (!isDemo || __DEV__)) {
        await SecureStore.setItemAsync(tokenKey(backend), next, KEYCHAIN).catch((error: unknown) => {
          if (__DEV__) console.warn("Session not saved:", error);
        });
      }
      if (!next) await SecureStore.deleteItemAsync(tokenKey(backend), KEYCHAIN).catch(() => undefined);
      setDemo(isDemo && !!next);
      setToken(next);
    },
    [backend],
  );

  const endSession = useCallback(
    async (callServer: boolean) => {
      if (!backend) return;
      if (callServer && client && pushToken.current) {
        await client.mutation(api.push.unregisterDevice, { token: pushToken.current }).catch(() => undefined);
      }
      if (callServer && token) await Auth.signOut(backend, token);
      await persist(null, false);
    },
    [backend, client, persist, token],
  );

  // Hand the Convex client a JWT fetcher for this session.
  const jwt = useRef<{ value: string; expires: number } | null>(null);
  // Queries wait until Convex has accepted this session's JWT; before that they run signed out.
  const [authed, setAuthed] = useState<string | null>(null);
  // Bumped to hand Convex the fetcher again after a temporary failure (no signal, a 5xx, a 403).
  const [authAttempt, setAuthAttempt] = useState(0);
  const authFailures = useRef(0);
  useEffect(() => {
    jwt.current = null;
    setAuthed(null);
    clearQueryCache();
    if (!client || !backend) return;
    if (!token) {
      client.clearAuth();
      return;
    }
    // Why the last fetch failed: only a 401 ends the session.
    let failure: "unauthorized" | "temporary" | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    // Requests that start together after expiry share one call to convex/token.
    const fetchFresh = singleFlight(async () => {
      const value = await Auth.convexToken(backend, token);
      jwt.current = { value, expires: jwtExpiry(value) ?? Date.now() + 5 * 60_000 };
      return value;
    });
    client.setAuth(
      async ({ forceRefreshToken }) => {
        const cached = jwt.current;
        if (!forceRefreshToken && cached && cached.expires - Date.now() > 60_000) return cached.value;
        try {
          const value = await fetchFresh();
          failure = null;
          return value;
        } catch (error) {
          failure = endsSession(error) ? "unauthorized" : "temporary";
          return null;
        }
      },
      (isAuthenticated) => {
        if (isAuthenticated) {
          authFailures.current = 0;
          setAuthed(token);
          return;
        }
        if (failure === "temporary") {
          // Keep the session; try again in a while (5 s, then up to a minute).
          const delay = Math.min(60_000, 5_000 * 2 ** Math.min(authFailures.current, 4));
          authFailures.current += 1;
          retry = setTimeout(() => setAuthAttempt((n) => n + 1), delay);
          return;
        }
        // A 401, or Convex refused a fresh token: the session is over.
        void endSession(false);
      },
    );
    return () => {
      if (retry) clearTimeout(retry);
    };
  }, [backend, client, token, endSession, authAttempt]);

  if (!backend || !client || !restored) {
    return null;
  }

  return (
    <ConvexProvider client={client}>
      <AccessProvider
        backend={backend}
        token={authed === token ? token : null}
        hasToken={!!token}
        demo={demo}
        persist={persist}
        endSession={endSession}
        setBackend={setBackend}
        pushToken={pushToken}
        pendingSignupToken={pendingSignupToken}
        setPendingSignupToken={setPendingSignupToken}
        pendingSsoUrl={pendingSsoUrl}
        setPendingSsoUrl={setPendingSsoUrl}
      >
        {children}
      </AccessProvider>
    </ConvexProvider>
  );
}

function AccessProvider(props: {
  backend: Backend;
  token: string | null;
  /** A session exists but Convex has not accepted it yet (restoring or signing in). */
  hasToken: boolean;
  demo: boolean;
  persist: (token: string | null, demo: boolean) => Promise<void>;
  endSession: (callServer: boolean) => Promise<void>;
  setBackend: (backend: Backend) => void;
  pushToken: React.MutableRefObject<string | null>;
  pendingSignupToken: string | null;
  setPendingSignupToken: (token: string | null) => void;
  pendingSsoUrl: string | null;
  setPendingSsoUrl: (url: string | null) => void;
  children: ReactNode;
}) {
  const { backend, token, demo, persist, endSession } = props;
  const access = useQuery(api.authz.getMyAccess, token ? {} : "skip");
  const modules = useQuery(api.companyModules.mine, token && access?.status === "allowed" ? {} : "skip");
  const refreshMyAccess = useAction(api.entra.refreshMyAccess);
  const [accessError, setAccessError] = useState<string | null>(null);
  const refreshed = useRef<string | null>(null);

  // A first sign-in shows "pending" until the role sync runs; ask for it once per session.
  useEffect(() => {
    if (!token || !access) return;
    if (access.status === "signed_out" || access.sessionRevoked) {
      void endSession(false);
      return;
    }
    if ((access.status === "pending" || access.status === "denied") && refreshed.current !== token) {
      refreshed.current = token;
      refreshMyAccess({})
        .then((result) => setAccessError(result.status === "synced" ? null : result.message))
        .catch((error: unknown) => setAccessError(error instanceof Error ? error.message : String(error)));
    }
  }, [access, token, endSession, refreshMyAccess]);

  // While the token is set and access is still loading, show the splash (restore) or keep the sign-in busy.
  const phase: Phase = !props.hasToken ? "signedOut" : !token || access === undefined ? "restoring" : "signedIn";
  const current = access && access.status !== "signed_out" ? access : null;
  const company = current && "company" in current ? (current.company as { slug: string } | null) : null;
  const isDemo = demo || ((current && "demo" in current ? current.demo : undefined) ?? company?.slug === DEMO_SLUG);

  const value = useMemo<SessionValue>(() => {
    const permissions = new Set<string>(current?.permissions ?? []);
    const features = modules ? new Set(modules.features) : new Set(DEFAULT_MODULES);
    return {
      backend,
      phase,
      access: current,
      accessError,
      modules: modules ?? null,
      isDemo,
      sessionToken: token,
      draftAccount: current?.user?.id ? `${backend.id}:${current.user.id}` : null,
      can: (permission) => permissions.has(permission),
      has: (feature) => features.has(feature),
      selectBackend: async (next) => {
        if (token || next.id === backend.id) return;
        await saveBackend(next);
        props.setBackend(next);
      },
      signInWithPassword: async (input) => {
        const result = await Auth.signInWithPassword(backend, input);
        if (result.kind === "secondFactorRequired") return false;
        await persist(result.token, false);
        return true;
      },
      begin: (next) => persist(next, false),
      signInDemo: async () => persist(await Auth.signInDemo(backend), true),
      confirmSignup: async (link) => {
        const result = await Auth.confirmSignup(backend, link);
        if (result.slug) await AsyncStorage.setItem(LAST_COMPANY_KEY, result.slug);
        if (result.kind === "signedIn") {
          await persist(result.token, false);
          return true;
        }
        return false;
      },
      changePassword: async (currentPassword, next) => {
        if (!token) throw new Auth.NidusError("Your session ended. Sign in again.", "UNAUTHORIZED", 401);
        const rotated = await Auth.changePassword(backend, token, currentPassword, next);
        if (rotated) await persist(rotated, demo);
      },
      signOut: async () => {
        // Nothing of this person's stays on the device: the trip, cached company places, and unsent drafts.
        const account = current?.user?.id ? `${backend.id}:${current.user.id}` : null;
        await trips.clearForSignOut().catch(() => undefined);
        if (account) {
          await clearAccountDrafts(account).catch(() => undefined);
          await AsyncStorage.removeItem(countDraftKey(account)).catch(() => undefined);
        }
        await endSession(true);
      },
      pushToken: props.pushToken,
      pendingSignupToken: props.pendingSignupToken,
      setPendingSignupToken: props.setPendingSignupToken,
      pendingSsoUrl: props.pendingSsoUrl,
      setPendingSsoUrl: props.setPendingSsoUrl,
    };
  }, [backend, phase, current, accessError, modules, isDemo, token, persist, endSession, demo, props]);

  return <SessionContext.Provider value={value}>{props.children}</SessionContext.Provider>;
}

export { signupToken } from "./safety";
