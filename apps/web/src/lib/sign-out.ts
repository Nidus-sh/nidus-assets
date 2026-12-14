import { toast } from "sonner";
import { authClient } from "~/lib/auth-client";
import { clearClientRootAuth } from "~/lib/root-context-cache";

export const SIGN_OUT_FAILED = "Could not sign out. Check your connection and try again.";

/**
 * Sign out, then load `to`. Better Auth returns an HTTP failure as `{ error }`
 * and throws only on a network failure; both leave the session in place, so
 * the person is told instead of the button doing nothing.
 */
export async function signOutAndGo(to = "/sign-in"): Promise<boolean> {
  try {
    const result = await authClient.signOut();
    if (result?.error) throw new Error(result.error.message ?? SIGN_OUT_FAILED);
  } catch {
    toast.error(SIGN_OUT_FAILED);
    return false;
  }
  clearClientRootAuth();
  window.location.assign(to);
  return true;
}
