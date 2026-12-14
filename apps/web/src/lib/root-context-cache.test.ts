import assert from "node:assert/strict";
import test from "node:test";
import {
  clearClientRootAuth,
  getClientRootAuth,
  resetClientRootAuthForTest,
  seedClientRootAuth,
} from "./root-context-cache.ts";

test("root auth cache starts unknown, seeds once from SSR, and ignores repeat seeds", () => {
  resetClientRootAuthForTest();
  assert.deepEqual(getClientRootAuth(), { known: false });

  seedClientRootAuth("tok-1");
  assert.deepEqual(getClientRootAuth(), { known: true, isAuthenticated: true, token: "tok-1" });

  // Subsequent renders with stale props must not overwrite the cached state.
  seedClientRootAuth("tok-2");
  assert.deepEqual(getClientRootAuth(), { known: true, isAuthenticated: true, token: "tok-1" });
});

test("clearClientRootAuth marks the tab signed out so /sign-in never redirect-loops", () => {
  resetClientRootAuthForTest();
  seedClientRootAuth("tok-1");
  clearClientRootAuth();
  assert.deepEqual(getClientRootAuth(), { known: true, isAuthenticated: false, token: undefined });

  // Re-seeding during unmount/re-render stays signed out until full reload.
  seedClientRootAuth("tok-1");
  assert.deepEqual(getClientRootAuth(), { known: true, isAuthenticated: false, token: undefined });
});
