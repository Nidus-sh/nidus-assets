/// <reference types="vite/client" />
import { LOCAL_DEV_ADMIN_EMAIL } from "@itam/shared";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { createAuth, loadMicrosoftProviderOptions } from "./auth";
import {
  isLocalSiteUrl,
  localAdminRefreshPlan,
  localDevBypassEnabled,
  localEmailAuthRejection,
} from "./lib/localDevBypass";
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
  "ITAM_LOCAL_DEV_BYPASS",
  "ITAM_PLATFORM_ADMIN_EMAIL",
  "SITE_URL",
  "BETTER_AUTH_SECRET",
  "MICROSOFT_TENANT_ID",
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

async function withEnv(run: () => Promise<void>) {
  const restore = restoreEnv();
  try {
    await run();
  } finally {
    restore();
  }
}

function openLocalGate() {
  process.env.ITAM_LOCAL_DEV_BYPASS = "true";
  process.env.SITE_URL = "http://127.0.0.1:43123";
}

describe("local preview bypass", () => {
  test("stays off unless the flag and a localhost SITE_URL are both set", async () => {
    await withEnv(async () => {
    delete process.env.ITAM_LOCAL_DEV_BYPASS;
    process.env.SITE_URL = "http://127.0.0.1:43123";
    expect(localDevBypassEnabled()).toBe(false);
    expect(isLocalSiteUrl("http://localhost.attacker.example")).toBe(false);
    expect(isLocalSiteUrl("http://127.0.0.1.attacker.example")).toBe(false);

    process.env.ITAM_LOCAL_DEV_BYPASS = "true";
    process.env.SITE_URL = "https://nidus.example.com";
    expect(localDevBypassEnabled()).toBe(false);

    process.env.SITE_URL = "http://localhost:43123/";
    expect(localDevBypassEnabled()).toBe(true);
    process.env.SITE_URL = "http://127.0.0.1:43123";
    expect(localDevBypassEnabled()).toBe(true);

    expect(localAdminRefreshPlan(null)).toBe("signed_out");
    expect(localAdminRefreshPlan({ email: "ada@contoso.example" })).toBe("entra");
    expect(localAdminRefreshPlan({ email: LOCAL_DEV_ADMIN_EMAIL })).toBe("local");

    delete process.env.ITAM_LOCAL_DEV_BYPASS;
    expect(localAdminRefreshPlan({ email: LOCAL_DEV_ADMIN_EMAIL })).toBe("entra");
    expect(localEmailAuthRejection("/sign-up/email", "other@example.com")).toBeNull();
    });
  });

  test("rejects every email route except the preview admin while the gate is open", async () => {
    await withEnv(async () => {
    openLocalGate();
    expect(localEmailAuthRejection("/callback/microsoft", "ada@contoso.example")).toBeNull();
    expect(localEmailAuthRejection("/sign-in/email", `  ${LOCAL_DEV_ADMIN_EMAIL}  `)).toBeNull();
    expect(localEmailAuthRejection("/sign-up/email/", LOCAL_DEV_ADMIN_EMAIL)).toBeNull();
    expect(localEmailAuthRejection("/sign-up/email", "other@example.com")).toMatch(/preview admin/);
    expect(localEmailAuthRejection("/sign-in/email", undefined)).toMatch(/preview admin/);
    });
  });

  test("keeps email and password disabled until the gate is open", async () => {
    await withEnv(async () => {
    delete process.env.ITAM_LOCAL_DEV_BYPASS;
    delete process.env.ITAM_PLATFORM_ADMIN_EMAIL;
    process.env.SITE_URL = "http://127.0.0.1:43123";
    const off = createAuth({} as never);
    void off.$context.catch(() => undefined);
    expect(off.options.emailAndPassword?.enabled).toBe(false);

    delete process.env.ITAM_PLATFORM_ADMIN_EMAIL;
    process.env.ITAM_LOCAL_DEV_BYPASS = "true";
    process.env.SITE_URL = "https://nidus.example.com";
    const remote = createAuth({} as never);
    void remote.$context.catch(() => undefined);
    expect(remote.options.emailAndPassword?.enabled).toBe(false);

    openLocalGate();
    const local = createAuth({} as never);
    void local.$context.catch(() => undefined);
    expect(local.options.emailAndPassword?.enabled).toBe(true);
    const placeholder = await loadMicrosoftProviderOptions(
      {
        runQuery: async () => null,
      } as never,
      false,
    );
    expect(placeholder.clientId).toBe("unconfigured");
    });
  });

  test("does not grant admin when the gate is closed", async () => {
    await withEnv(async () => {
    delete process.env.ITAM_LOCAL_DEV_BYPASS;
    process.env.SITE_URL = "http://127.0.0.1:43123";
    const t = convexTest(schema, modules);
    expect(await t.query(api.system.localDevBypass, {})).toEqual({ enabled: false });
    await expect(
      t.mutation(internal.authz.ensureLocalAdmin, {
        betterAuthUserId: "ba-local",
        email: LOCAL_DEV_ADMIN_EMAIL,
      }),
    ).rejects.toThrow(/Local preview sign-in is off/);
    const users = await t.run(async (ctx) => ctx.db.query("users").take(5));
    expect(users).toEqual([]);
    });
  });

  test("does not grant admin when SITE_URL is not local", async () => {
    await withEnv(async () => {
    process.env.ITAM_LOCAL_DEV_BYPASS = "true";
    process.env.SITE_URL = "https://nidus.example.com";
    const t = convexTest(schema, modules);
    expect(await t.query(api.system.localDevBypass, {})).toEqual({ enabled: false });
    await expect(
      t.mutation(internal.authz.ensureLocalAdmin, {
        betterAuthUserId: "ba-local",
        email: LOCAL_DEV_ADMIN_EMAIL,
      }),
    ).rejects.toThrow(/Local preview sign-in is off/);
    });
  });

  test("creates the preview admin and allows the Entra admin screen without a tenant", async () => {
    await withEnv(async () => {
    openLocalGate();
    delete process.env.MICROSOFT_TENANT_ID;
    const t = convexTest(schema, modules);
    expect(await t.query(api.system.localDevBypass, {})).toEqual({ enabled: true });

    await expect(
      t.mutation(internal.authz.ensureLocalAdmin, {
        betterAuthUserId: "ba-local",
        email: "other@example.com",
      }),
    ).rejects.toThrow(/fixed admin/);

    await t.mutation(internal.authz.ensureLocalAdmin, {
      betterAuthUserId: "ba-local",
      email: LOCAL_DEV_ADMIN_EMAIL,
    });
    await t.mutation(internal.authz.ensureLocalAdmin, {
      betterAuthUserId: "ba-local",
      email: LOCAL_DEV_ADMIN_EMAIL,
    });

    const local = t.withIdentity({
      subject: "ba-local",
      email: LOCAL_DEV_ADMIN_EMAIL,
      name: "Local admin",
    });
    const access = await local.query(api.authz.getMyAccess, {});
    expect(access.status).toBe("allowed");
    expect(access.permissions).toContain("admin.access");
    expect(access.user?.email).toBe(LOCAL_DEV_ADMIN_EMAIL);
    expect(access.user?.entraObjectId).toBeNull();

    const settings = await local.query(api.entraConfig.getSettings, {});
    expect(settings.source).toBe("unconfigured");
    expect(settings.clientSecretConfigured).toBe(false);

    const stored = await t.run(async (ctx) => {
      const users = await ctx.db.query("users").take(5);
      const grants = await ctx.db.query("userRoleGrants").take(5);
      const audits = await ctx.db.query("auditEvents").take(10);
      return { users, grants, audits };
    });
    expect(stored.users).toHaveLength(1);
    expect(stored.users[0]?.entraObjectId).toBeUndefined();
    expect(stored.grants).toHaveLength(1);
    expect(stored.grants[0]?.source).toBe("local_dev");
    const localAudits = stored.audits.filter((event) => event.action === "auth.local_dev_admin_ensured");
    expect(localAudits).toHaveLength(1);
    expect(JSON.stringify(localAudits)).not.toContain("local-admin-dev-only");
    });
  });
});
