import assert from "node:assert/strict";
import test from "node:test";
import {
  accessGateDecision,
  backgroundRefreshFailure,
  cleanRefreshError,
  isTransientRefreshError,
  REFRESH_RETRY_DELAYS_MS,
  REVOKED_SESSION_RELOAD_WINDOW_MS,
  revokedSessionAction,
} from "./access-gate-state.ts";

test("accessGateDecision trusts server-rendered allowed access even while Convex auth attaches", () => {
  assert.equal(accessGateDecision({ authLoading: true, isAuthenticated: false, accessStatus: "allowed" }), "continue");
  assert.equal(accessGateDecision({ authLoading: true, isAuthenticated: false, accessStatus: "signed_out" }), "loading");
  assert.equal(accessGateDecision({ authLoading: false, isAuthenticated: true, accessStatus: "signed_out" }), "loading");
  assert.equal(accessGateDecision({ authLoading: false, isAuthenticated: false, accessStatus: "signed_out" }), "signed-out");
  assert.equal(accessGateDecision({ authLoading: false, isAuthenticated: true, accessStatus: undefined }), "loading");
  assert.equal(accessGateDecision({ authLoading: false, isAuthenticated: true, accessStatus: "denied" }), "continue");
  assert.equal(accessGateDecision({ authLoading: false, isAuthenticated: true, accessStatus: "password_change_required" }), "continue");
});

test("revokedSessionAction reloads once if cookie session is live and breaks loops within the window", () => {
  const now = 1_000_000;
  assert.equal(revokedSessionAction({ cookieSessionLive: false, lastReloadAt: null, now }), "sign-out");
  assert.equal(revokedSessionAction({ cookieSessionLive: true, lastReloadAt: null, now }), "reload");
  assert.equal(
    revokedSessionAction({ cookieSessionLive: true, lastReloadAt: now - REVOKED_SESSION_RELOAD_WINDOW_MS + 1, now }),
    "sign-out",
  );
  assert.equal(
    revokedSessionAction({ cookieSessionLive: true, lastReloadAt: now - REVOKED_SESSION_RELOAD_WINDOW_MS, now }),
    "reload",
  );
});

test("backgroundRefreshFailure retries transient drops, ignores exhaustion when allowed, and shows non-transient errors", () => {
  assert.equal(isTransientRefreshError("Connection lost while action was in flight"), true);
  assert.equal(isTransientRefreshError("Missing Entra group"), false);

  assert.deepEqual(
    backgroundRefreshFailure({ message: "Failed to fetch", attempt: 0, accessStatus: "allowed" }),
    { action: "retry", delayMs: REFRESH_RETRY_DELAYS_MS[0] },
  );
  assert.deepEqual(
    backgroundRefreshFailure({ message: "Failed to fetch", attempt: 1, accessStatus: "pending" }),
    { action: "retry", delayMs: REFRESH_RETRY_DELAYS_MS[1] },
  );
  assert.deepEqual(
    backgroundRefreshFailure({ message: "Failed to fetch", attempt: 2, accessStatus: "allowed" }),
    { action: "ignore" },
  );
  const shown = backgroundRefreshFailure({ message: "Failed to fetch", attempt: 2, accessStatus: "pending" });
  assert.equal(shown.action, "show");
  assert.match(shown.message, /connection dropped/i);

  const nonTransient = backgroundRefreshFailure({
    message: "[CONVEX A(entra:refreshMyAccess)] [Request ID: abc] Server Error Uncaught ConvexError: Entra secret expired Called by client",
    attempt: 0,
    accessStatus: "allowed",
  });
  assert.deepEqual(nonTransient, { action: "show", message: "Entra secret expired" });
  assert.equal(cleanRefreshError(""), "Access check failed.");
});
