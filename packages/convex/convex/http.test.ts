/// <reference types="vite/client" />
import betterAuthTest from "@convex-dev/better-auth/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "./schema";

const httpModules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./entra.ts",
]);

function bootHttp() {
  process.env.CONVEX_SITE_URL = "https://test.convex.site";
  process.env.SITE_URL = "http://127.0.0.1:43123";
  const t = convexTest(schema, httpModules);
  betterAuthTest.register(t);
  return t;
}

describe("HTTP routing (http.ts)", () => {
  test("redirects /.well-known/openid-configuration to Better Auth Convex OIDC metadata", async () => {
    const t = bootHttp();
    const response = await t.fetch("/.well-known/openid-configuration", { method: "GET" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://test.convex.site/api/auth/convex/.well-known/openid-configuration",
    );
  });

  test("rejects invalid tokens on GET and POST /email/unsubscribe with 400", async () => {
    const t = bootHttp();
    const getRes = await t.fetch("/email/unsubscribe?token=not-a-real-token", { method: "GET" });
    expect(getRes.status).toBe(400);
    expect(await getRes.text()).toMatch(/does not work/i);

    const postRes = await t.fetch("/email/unsubscribe?token=not-a-real-token", { method: "POST" });
    expect(postRes.status).toBe(400);
    expect(await postRes.text()).toMatch(/does not work/i);
  });

  test("rejects unauthenticated /api/v1/* and /scim/v2/* requests with 401", async () => {
    const t = bootHttp();
    const apiRes = await t.fetch("/api/v1/assets", { method: "GET" });
    expect(apiRes.status).toBe(401);

    const apiWriteRes = await t.fetch("/api/v1/assets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "MacBook" }),
    });
    expect(apiWriteRes.status).toBe(401);

    const scimRes = await t.fetch("/scim/v2/Users", { method: "GET" });
    expect(scimRes.status).toBe(401);
  });

  test("rejects unauthenticated /freshdesk/webhook and invalid /stripe/webhook signatures", async () => {
    const t = bootHttp();
    const freshdeskRes = await t.fetch("/freshdesk/webhook/unknown-company", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket_id: 1 }),
    });
    expect([401, 404]).toContain(freshdeskRes.status);

    const stripeRes = await t.fetch("/stripe/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(stripeRes.status).toBeGreaterThanOrEqual(400);
    expect(stripeRes.status).toBeLessThan(600);
  });
});
