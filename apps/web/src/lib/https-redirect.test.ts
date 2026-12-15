import assert from "node:assert/strict";
import test from "node:test";
import { httpsRedirectResponse, isLoopbackHostname } from "./https-redirect.ts";

test("redirects non-loopback http requests to https with 308 and no Set-Cookie", () => {
  const apex = httpsRedirectResponse(new Request("http://nidus.sh/"));
  assert.ok(apex);
  assert.equal(apex.status, 308);
  assert.equal(apex.headers.get("location"), "https://nidus.sh/");
  assert.equal(apex.headers.get("set-cookie"), null);
  assert.deepEqual(apex.headers.getSetCookie(), []);

  const tenant = httpsRedirectResponse(new Request("http://acme.nidus.sh/assets?tab=active&page=2"));
  assert.ok(tenant);
  assert.equal(tenant.status, 308);
  assert.equal(tenant.headers.get("location"), "https://acme.nidus.sh/assets?tab=active&page=2");
  assert.equal(tenant.headers.get("set-cookie"), null);

  const post = httpsRedirectResponse(new Request("http://acme.nidus.sh/api/v1/assets?limit=10", { method: "POST" }));
  assert.ok(post);
  assert.equal(post.status, 308);
  assert.equal(post.headers.get("location"), "https://acme.nidus.sh/api/v1/assets?limit=10");
  assert.equal(post.headers.get("set-cookie"), null);
});

test("allows http on loopback hosts and https everywhere", () => {
  for (const url of [
    "http://localhost/",
    "http://localhost:43123/dashboard?tab=1",
    "http://nidus.localhost:43123/",
    "http://acme.nidus.localhost:43123/assets",
    "http://127.0.0.1:43123/sign-in",
    "http://[::1]:43123/",
    "https://nidus.sh/",
    "https://acme.nidus.sh/dashboard",
  ]) {
    assert.equal(httpsRedirectResponse(new Request(url)), null, `${url} should not redirect`);
  }
});

test("isLoopbackHostname distinguishes loopback from public hosts", () => {
  assert.equal(isLoopbackHostname("localhost"), true);
  assert.equal(isLoopbackHostname("acme.nidus.localhost"), true);
  assert.equal(isLoopbackHostname("127.0.0.1"), true);
  assert.equal(isLoopbackHostname("[::1]"), true);
  assert.equal(isLoopbackHostname("nidus.sh"), false);
  assert.equal(isLoopbackHostname("localhost.nidus.sh"), false);
});
