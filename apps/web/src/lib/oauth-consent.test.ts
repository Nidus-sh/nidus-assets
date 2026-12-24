import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeReturnPath } from "@itam/shared";
import { buildReturnPath, consentSession, needsOAuthSignIn } from "./oauth-consent.ts";

test("buildReturnPath preserves OAuth parameters and stays valid for sanitizeReturnPath", () => {
  const path = buildReturnPath({
    client_id: "https://chatgpt.com/oauth/client.json",
    redirect_uri: "https://platform.openai.com/apps-manage/oauth",
    response_type: "code",
    scope: "assets.read people.read",
    state: "opaque-state-123",
    code_challenge: "abcDEF1234567890_-abcDEF1234567890_-abcDEF12",
    code_challenge_method: "S256",
    resource: "https://nidus.sh/api/mcp",
  });
  assert.ok(path.startsWith("/oauth/authorize?"));
  assert.equal(path.includes("://"), false);
  assert.equal(sanitizeReturnPath(path), path);
  assert.equal(buildReturnPath({}), "/oauth/authorize");
});

test("consentSession waits for Convex auth before mounting protected queries", () => {
  assert.equal(consentSession({ isLoading: true, isAuthenticated: false }), "loading");
  assert.equal(consentSession({ isLoading: true, isAuthenticated: true }), "loading");
  assert.equal(consentSession({ isLoading: false, isAuthenticated: false }), "sign-in");
  assert.equal(consentSession({ isLoading: false, isAuthenticated: true }), "ready");
});

test("needsOAuthSignIn detects only UNAUTHENTICATED Convex errors", () => {
  assert.equal(needsOAuthSignIn({ data: { code: "UNAUTHENTICATED", message: "Sign in required." } }), true);
  assert.equal(needsOAuthSignIn({ data: { code: "FORBIDDEN", message: "Denied." } }), false);
  assert.equal(needsOAuthSignIn(new Error("Network error")), false);
  assert.equal(needsOAuthSignIn(null), false);
});
