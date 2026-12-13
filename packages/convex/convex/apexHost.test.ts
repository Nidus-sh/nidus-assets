/// <reference types="vite/client" />
import {
  DEFAULT_APEX_DOMAIN,
  RESERVED_COMPANY_SLUGS,
  authAllowedHosts,
  authCookieDomain,
  companyCookieDomain,
  deploymentTrustedOrigins,
  parseExtraTrustedOrigins,
  effectiveApexDomain,
  entraRegistrationRedirectUris,
  isCompanySlug,
  isReservedCompanySlug,
  resolveHostWithPreview,
  resolveRequestHost,
  sanitizeReturnPath,
  signInCallbackUrl,
} from "@itam/shared";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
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

const TENANT = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const SECRET = "northwind-client-secret";
const APEX = "nidus.sh";

const PLATFORM_LABELS = new Set(["platform", "admin"]);
const MARKETING_LABELS = new Set(["www", "app"]);

describe("apex host parsing", () => {
  test("defaults to nidus.sh and still treats loopback as the marketing apex", () => {
    const previous = process.env.ITAM_APEX_DOMAIN;
    delete process.env.ITAM_APEX_DOMAIN;
    try {
      expect(DEFAULT_APEX_DOMAIN).toBe("nidus.sh");
      expect(effectiveApexDomain("")).toBe("nidus.sh");
      expect(effectiveApexDomain("  Nidus.SH. ")).toBe("nidus.sh");
    } finally {
      if (previous === undefined) {
        delete process.env.ITAM_APEX_DOMAIN;
      } else {
        process.env.ITAM_APEX_DOMAIN = previous;
      }
    }

    expect(resolveRequestHost("nidus.sh", APEX)).toEqual({ kind: "apex" });
    expect(resolveRequestHost("www.nidus.sh", APEX)).toEqual({ kind: "apex" });
    expect(resolveRequestHost("app.nidus.sh:443", APEX)).toEqual({ kind: "apex" });
    expect(resolveRequestHost("platform.nidus.sh", APEX)).toEqual({ kind: "platform" });
    expect(resolveRequestHost("admin.nidus.sh", APEX)).toEqual({ kind: "platform" });
    expect(resolveRequestHost("acme.nidus.sh", APEX)).toEqual({ kind: "company", slug: "acme" });
    expect(resolveRequestHost("www.acme.nidus.sh", APEX)).toEqual({ kind: "ignored" });
    expect(resolveRequestHost("localhost:43123", APEX)).toEqual({ kind: "apex" });
    expect(resolveRequestHost("127.0.0.1:43123", APEX)).toEqual({ kind: "apex" });
    expect(resolveHostWithPreview("localhost:43123", "?previewHost=acme.nidus.sh", APEX)).toEqual({
      kind: "company",
      slug: "acme",
    });
    expect(resolveHostWithPreview("acme.nidus.sh", "?previewHost=other.nidus.sh", APEX)).toEqual({
      kind: "company",
      slug: "acme",
    });
    expect(resolveRequestHost("acme.nidus.localhost", "nidus.localhost")).toEqual({
      kind: "company",
      slug: "acme",
    });
  });

  test("reads ITAM_APEX_DOMAIN when no apex is saved", () => {
    const previous = process.env.ITAM_APEX_DOMAIN;
    process.env.ITAM_APEX_DOMAIN = "NIDUS.LOCALHOST.";
    try {
      expect(effectiveApexDomain("")).toBe("nidus.localhost");
      expect(effectiveApexDomain("staging.nidus.sh")).toBe("staging.nidus.sh");
    } finally {
      if (previous === undefined) {
        delete process.env.ITAM_APEX_DOMAIN;
      } else {
        process.env.ITAM_APEX_DOMAIN = previous;
      }
    }
  });

  test("reserves infrastructure slugs and refuses them as companies", () => {
    for (const slug of RESERVED_COMPANY_SLUGS) {
      expect(isReservedCompanySlug(slug)).toBe(true);
      expect(isCompanySlug(slug)).toBe(false);
      const resolved = resolveRequestHost(`${slug}.nidus.sh`, APEX);
      if (MARKETING_LABELS.has(slug)) {
        expect(resolved).toEqual({ kind: "apex" });
      } else if (PLATFORM_LABELS.has(slug)) {
        expect(resolved).toEqual({ kind: "platform" });
      } else {
        expect(resolved).toEqual({ kind: "ignored" });
      }
    }
    expect(isCompanySlug("acme")).toBe(true);
    for (const slug of ["auth", "mail", "status", "docs", "api", "nidus"]) {
      expect(resolveRequestHost(`${slug}.nidus.sh`, APEX)).toEqual({ kind: "ignored" });
    }
  });

  test("trusts company origins and sets a cookie domain only on a public apex", () => {
    expect(authCookieDomain("nidus.sh")).toBe("nidus.sh");
    expect(authCookieDomain("nidus.localhost")).toBeUndefined();
    expect(companyCookieDomain("acme.nidus.sh", "nidus.sh")).toBe("nidus.sh");
    expect(companyCookieDomain("127.0.0.1:43123", "nidus.sh")).toBeUndefined();
    expect(authAllowedHosts("nidus.sh")).toEqual(expect.arrayContaining(["nidus.sh", "*.nidus.sh", "127.0.0.1:*"]));
    const origins = deploymentTrustedOrigins("nidus.sh");
    expect(origins).toContain("https://nidus.sh");
    expect(origins).toContain("https://*.nidus.sh");
    expect(origins).toContain("https://admin.nidus.sh");
    expect(origins).not.toContain("https://acme.nidus.sh");
    expect(entraRegistrationRedirectUris({ apexDomain: "nidus.sh", slug: "acme", siteUrl: "https://nidus.sh" })).toEqual([
      "https://nidus.sh/api/auth/callback/microsoft",
      "https://assets.nidus.sh/api/auth/callback/microsoft",
      "https://www.nidus.sh/api/auth/callback/microsoft",
      "https://app.nidus.sh/api/auth/callback/microsoft",
      "https://acme.nidus.sh/api/auth/callback/microsoft",
    ]);
    expect(
      signInCallbackUrl({
        slug: "acme",
        apexDomain: "nidus.sh",
        pageUrl: "https://assets.nidus.sh/sign-in",
        returnTo: "/assets/123",
      }),
    ).toBe("https://assets.nidus.sh/acme/assets/123");
    expect(
      signInCallbackUrl({
        slug: "acme",
        apexDomain: "nidus.sh",
        pageUrl: "https://nidus.sh/sign-in",
      }),
    ).toBe("https://acme.nidus.sh/dashboard");
    expect(
      signInCallbackUrl({
        slug: "acme",
        apexDomain: "nidus.localhost",
        pageUrl: "http://127.0.0.1:43123/sign-in",
      }),
    ).toBe("http://acme.nidus.localhost:43123/dashboard");
  });

  test("return path is a safe same-origin path and the Entra callback keeps the company origin", () => {
    expect(sanitizeReturnPath("/admin/branding")).toBe("/admin/branding");
    expect(sanitizeReturnPath("/admin/branding?tab=logo#top")).toBe("/admin/branding?tab=logo#top");
    for (const hostile of [
      "https://evil.example/admin",
      "//evil.example/admin",
      "///evil.example/admin",
      "/\\evil.example",
      "\\\\evil.example",
      "/admin\\branding",
      "/%2fevil.example",
      "/%5cevil.example",
      "javascript:alert(1)",
      "",
      "dashboard",
      "/sign-in",
      "/sign-in?company=acme",
    ]) {
      expect(sanitizeReturnPath(hostile)).toBe("/dashboard");
    }
    expect(sanitizeReturnPath(undefined)).toBe("/dashboard");
    expect(
      signInCallbackUrl({
        slug: "acme",
        apexDomain: "nidus.sh",
        pageUrl: "https://nidus.sh/sign-in",
        returnTo: "/admin/branding",
      }),
    ).toBe("https://acme.nidus.sh/admin/branding");
    expect(
      signInCallbackUrl({
        slug: "acme",
        apexDomain: "nidus.sh",
        pageUrl: "https://acme.nidus.sh/sign-in",
        returnTo: "/reports?range=30d",
      }),
    ).toBe("https://acme.nidus.sh/reports?range=30d");
    for (const hostile of ["https://evil.example/admin", "//evil.example/admin", "/\\evil.example"]) {
      expect(
        signInCallbackUrl({
          slug: "acme",
          apexDomain: "nidus.sh",
          pageUrl: "https://nidus.sh/sign-in",
          returnTo: hostile,
        }),
      ).toBe("https://acme.nidus.sh/dashboard");
    }
  });
});

describe("tenants.provision reserved slugs", () => {
  test("rejects reserved subdomains on the default nidus.sh apex", async () => {
    const previous = {
      signup: process.env.ITAM_SIGNUP_ENABLED,
      apex: process.env.ITAM_APEX_DOMAIN,
      site: process.env.SITE_URL,
    };
    process.env.ITAM_SIGNUP_ENABLED = "true";
    delete process.env.ITAM_APEX_DOMAIN;
    process.env.SITE_URL = "http://127.0.0.1:43123";
    try {
      const t = convexTest(schema, modules);
      expect(await t.query(api.system.signupAvailable, {})).toMatchObject({ apexDomain: "nidus.sh" });
      for (const slug of ["www", "app", "admin", "api", "platform", "auth", "mail", "status", "docs"]) {
        const preview = await t.query(api.signup.check, { slug });
        expect(preview.status).toBe("reserved");
        expect(preview.message).toMatch(/reserved/i);
        await expect(
          t.mutation(internal.tenants.provision, {
            name: "Reserved",
            slug,
            entraDirectoryId: TENANT,
            clientId: CLIENT,
            clientSecret: SECRET,
          }),
        ).rejects.toThrow(/reserved/i);
      }
      const created = await t.mutation(internal.tenants.provision, {
        name: "Northwind",
        slug: "northwind",
        entraDirectoryId: TENANT,
        clientId: CLIENT,
        clientSecret: SECRET,
      });
      expect(created.url).toBe("https://northwind.nidus.sh");

      process.env.ITAM_APEX_DOMAIN = "nidus.localhost";
      const local = await t.mutation(internal.tenants.provision, {
        name: "Contoso",
        slug: "contoso",
        entraDirectoryId: "55555555-5555-4555-8555-555555555555",
        clientId: CLIENT,
        clientSecret: SECRET,
      });
      expect(local.url).toBe("http://contoso.nidus.localhost:43123");
    } finally {
      if (previous.signup === undefined) delete process.env.ITAM_SIGNUP_ENABLED;
      else process.env.ITAM_SIGNUP_ENABLED = previous.signup;
      if (previous.apex === undefined) delete process.env.ITAM_APEX_DOMAIN;
      else process.env.ITAM_APEX_DOMAIN = previous.apex;
      if (previous.site === undefined) delete process.env.SITE_URL;
      else process.env.SITE_URL = previous.site;
    }
  });
});

describe("extra trusted origins (PR previews on dev)", () => {
  test("keeps https origins and one workers.dev wildcard form, drops the rest", () => {
    expect(
      parseExtraTrustedOrigins(
        " https://*.dev-4ba.workers.dev , https://Preview.Example.com/ ,http://insecure.example.com, https://*.example.com," +
          " https://a.b.workers.dev/path, https://*.*.workers.dev, *, https://host:8443, https://*.dev-4ba.workers.dev",
      ),
    ).toEqual(["https://*.dev-4ba.workers.dev", "https://preview.example.com"]);
    expect(parseExtraTrustedOrigins(undefined)).toEqual([]);
    expect(parseExtraTrustedOrigins("")).toEqual([]);
  });

  test("only a loopback (dev) site URL uses the setting; production never does", async () => {
    const { staticTrustedOrigins } = await import("./auth");
    const before = process.env.ITAM_EXTRA_TRUSTED_ORIGINS;
    process.env.ITAM_EXTRA_TRUSTED_ORIGINS = "https://*.dev-4ba.workers.dev";
    try {
      expect(staticTrustedOrigins("http://127.0.0.1:43123")).toEqual(["http://127.0.0.1:43123", "https://*.dev-4ba.workers.dev"]);
      expect(staticTrustedOrigins("https://nidus.sh")).toEqual(["https://nidus.sh"]);
    } finally {
      if (before === undefined) delete process.env.ITAM_EXTRA_TRUSTED_ORIGINS;
      else process.env.ITAM_EXTRA_TRUSTED_ORIGINS = before;
    }
  });
});
