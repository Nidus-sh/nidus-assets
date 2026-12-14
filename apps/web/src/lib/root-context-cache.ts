/**
 * Client-side cache for the root route's initial auth snapshot so client-side
 * navigations and hover preloads (`defaultPreload: "intent"`) do not fire
 * `/_serverFn` round-trips on every link hover or route transition.
 *
 * Sign-in and sign-out use full-page reloads (`window.location.assign`), and
 * client-side session loss clears this cache explicitly so redirecting to
 * `/sign-in` never loops.
 */

export type ClientRootAuth =
  | { known: false }
  | { known: true; isAuthenticated: boolean; token: string | undefined };

let state: ClientRootAuth = { known: false };

export function getClientRootAuth(): ClientRootAuth {
  return state;
}

/** Seed from the SSR-hydrated root route context once (no-op once already known). */
export function seedClientRootAuth(token: string | undefined, isAuthenticated = !!token): void {
  if (state.known) return;
  state = { known: true, isAuthenticated, token };
}

/** Mark the current tab signed out so `/sign-in` does not redirect back to `/_app`. */
export function clearClientRootAuth(): void {
  state = { known: true, isAuthenticated: false, token: undefined };
}

/** Reset to unknown (for unit tests). */
export function resetClientRootAuthForTest(): void {
  state = { known: false };
}
