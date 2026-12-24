export type AuthorizeSearch = {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  scope?: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  resource?: string;
};

/** Keep the registered callback inside the original request, never as the sign-in destination. */
export function buildReturnPath(search: AuthorizeSearch): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === "string" && value) params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `/oauth/authorize?${qs}` : "/oauth/authorize";
}

/** The router's cookie snapshot can outlive the session checked by requireActor. */
export function needsOAuthSignIn(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("data" in error)) return false;
  const data = error.data;
  return !!data && typeof data === "object" && "code" in data && data.code === "UNAUTHENTICATED";
}

export function consentSession(auth: { isLoading: boolean; isAuthenticated: boolean }) {
  if (auth.isLoading) return "loading";
  return auth.isAuthenticated ? "ready" : "sign-in";
}
