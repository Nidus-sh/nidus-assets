/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api";
import { createAuth, isPlaceholderMicrosoftOptions, loadMicrosoftProviderOptions } from "./auth";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./http.ts",
  "!./entra.ts",
]);

const ENV_KEYS = [
  "MICROSOFT_TENANT_ID",
  "MICROSOFT_CLIENT_ID",
  "MICROSOFT_CLIENT_SECRET",
  "SITE_URL",
  "BETTER_AUTH_SECRET",
  "ITAM_LOCAL_DEV_BYPASS",
  "ITAM_PLATFORM_ADMIN_EMAIL",
] as const;

function restoreEnv() {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    saved.set(key, process.env[key]);
  }
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}

function unconfiguredEnv() {
  delete process.env.MICROSOFT_TENANT_ID;
  delete process.env.MICROSOFT_CLIENT_ID;
  delete process.env.MICROSOFT_CLIENT_SECRET;
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  delete process.env.ITAM_PLATFORM_ADMIN_EMAIL;
  process.env.SITE_URL = "https://acme.nidus.sh";
  process.env.BETTER_AUTH_SECRET = "test-better-auth-secret-value-32ch";
}

describe("auth without Entra configured", () => {
  test("provider options resolve to the inert placeholder and never throw", async () => {
    const restore = restoreEnv();
    try {
      unconfiguredEnv();
      // Action-style ctx (runQuery only), as in the HTTP auth handler.
      const fromRuntime = await loadMicrosoftProviderOptions(
        { runQuery: async () => null } as never,
        false,
      );
      expect(isPlaceholderMicrosoftOptions(fromRuntime)).toBe(true);
      expect(fromRuntime.clientId).toBe("unconfigured");

      // Static / env-only ctx with no Microsoft env vars.
      const fromEnv = await loadMicrosoftProviderOptions({} as never, false);
      expect(isPlaceholderMicrosoftOptions(fromEnv)).toBe(true);

      // DB ctx against an empty deployment (no saved Entra anywhere).
      const t = convexTest(schema, modules);
      const fromDb = await t.run(async (ctx) => {
        const options = await loadMicrosoftProviderOptions(ctx as never, false, null);
        return { clientId: options.clientId, tenantId: options.tenantId };
      });
      expect(isPlaceholderMicrosoftOptions(fromDb)).toBe(true);
    } finally {
      restore();
    }
  });

  test("createAuth builds and its Microsoft provider resolves without throwing", async () => {
    const restore = restoreEnv();
    try {
      unconfiguredEnv();
      const auth = createAuth({ runQuery: async () => null } as never);
      void auth.$context.catch(() => undefined);
      const provider = auth.options.socialProviders?.microsoft;
      expect(typeof provider).toBe("function");
      if (typeof provider !== "function") return;
      const resolved = await provider();
      expect(isPlaceholderMicrosoftOptions(resolved)).toBe(true);
    } finally {
      restore();
    }
  });

  test("non-Microsoft auth routes work and Microsoft sign-in is rejected", async () => {
    const restore = restoreEnv();
    try {
      unconfiguredEnv();
      const auth = createAuth({ runQuery: async () => null } as never);

      const ok = await auth.handler(
        new Request("https://acme.nidus.sh/api/auth/ok"),
      );
      expect(ok.status).toBe(200);

      const session = await auth.handler(
        new Request("https://acme.nidus.sh/api/auth/get-session"),
      );
      expect(session.status).toBe(200);

      const microsoft = await auth.handler(
        new Request("https://acme.nidus.sh/api/auth/sign-in/social", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ provider: "microsoft", callbackURL: "/dashboard" }),
        }),
      );
      expect(microsoft.status).toBeGreaterThanOrEqual(400);
      expect(microsoft.headers.get("set-cookie") ?? "").not.toContain("session");
      const bodyText = await microsoft.text();
      expect(bodyText).not.toContain("00000000-0000-0000-0000-000000000000");

      const callback = await auth.handler(
        new Request(
          "https://acme.nidus.sh/api/auth/callback/microsoft?code=fake-code&state=fake-state",
        ),
      );
      // Callback failures surface as an error redirect, never a session.
      expect(callback.status).not.toBe(200);
      expect(callback.headers.get("set-cookie") ?? "").not.toContain("session_token");
      expect(callback.headers.get("location") ?? "").not.toContain(
        "00000000-0000-0000-0000-000000000000",
      );
    } finally {
      restore();
    }
  });

  test("company without the SSO add-on stays on the placeholder even with Entra material", async () => {
    const restore = restoreEnv();
    try {
      unconfiguredEnv();
      const t = convexTest(schema, modules);
      const provisioned = await t.mutation(internal.tenants.provision, {
        name: "Acme",
        slug: "acme",
        ssoAddonEnabled: false,
        ownerPassword: "owner-password-123",
        primaryContactName: "Ada Owner",
        primaryContactEmail: "ada@example.com",
      });
      expect(provisioned.ssoAddonEnabled).toBe(false);
      // Even with valid saved Entra material, no SSO add-on means inert.
      await t.run(async (ctx) => {
        const company = await ctx.db
          .query("tenants")
          .withIndex("by_slug", (q) => q.eq("slug", "acme"))
          .unique();
        await ctx.db.insert("integrationConfigs", {
          tenantId: company!._id,
          provider: "entra",
          enabled: true,
          settingsJson: JSON.stringify({
            tenantId: "44444444-4444-4444-4444-444444444444",
            clientId: "55555555-5555-5555-5555-555555555555",
            authority: "https://login.microsoftonline.com",
            scopes: ["openid", "profile", "email", "offline_access", "User.Read", "GroupMember.Read.All"],
            clientSecretUpdatedAt: null,
          }),
          secretValue: "stored-secret-value-99",
          updatedAt: Date.now(),
        });
      });
      const options = await t.run(async (ctx) => {
        const loaded = await loadMicrosoftProviderOptions(ctx as never, false, "acme");
        return { clientId: loaded.clientId, tenantId: loaded.tenantId };
      });
      expect(isPlaceholderMicrosoftOptions(options)).toBe(true);
    } finally {
      restore();
    }
  });

  test("configured SSO company still resolves its real Entra settings", async () => {
    const restore = restoreEnv();
    try {
      unconfiguredEnv();
      const t = convexTest(schema, modules);
      await t.mutation(internal.tenants.provision, {
        name: "Northwind",
        slug: "northwind",
        ssoAddonEnabled: true,
        entraDirectoryId: "44444444-4444-4444-4444-444444444444",
        clientId: "55555555-5555-5555-5555-555555555555",
        clientSecret: "northwind-client-secret",
        primaryContactName: "Ada Admin",
        primaryContactEmail: "ada@northwind.example",
      });
      const options = await t.run(async (ctx) => {
        const loaded = await loadMicrosoftProviderOptions(ctx as never, false, "northwind");
        return { clientId: loaded.clientId, tenantId: loaded.tenantId, clientSecret: loaded.clientSecret };
      });
      expect(isPlaceholderMicrosoftOptions(options)).toBe(false);
      expect(options.tenantId).toBe("44444444-4444-4444-4444-444444444444");
      expect(options.clientId).toBe("55555555-5555-5555-5555-555555555555");
      expect(options.clientSecret).toBe("northwind-client-secret");
    } finally {
      restore();
    }
  });
});
