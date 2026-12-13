import {
  assetsCompanyUrl,
  extractCompanyFromAssetsPath,
  isAssetsAppHost,
  isCompanyRewriteInputPath,
  isTenantScopedAppPath,
  legacySubdomainRedirectUrl,
} from "@itam/shared";
import { describe, expect, test } from "vitest";

describe("Phase 1 assets.nidus.sh/<company> routing", () => {
  test("recognizes assets.<apex> hosts", () => {
    expect(isAssetsAppHost("assets.nidus.sh", "nidus.sh")).toBe(true);
    expect(isAssetsAppHost("assets.nidus.localhost:43123", "nidus.localhost")).toBe(true);
    expect(isAssetsAppHost("acme.nidus.sh", "nidus.sh")).toBe(false);
    expect(isAssetsAppHost("nidus.sh", "nidus.sh")).toBe(false);
  });

  test("extracts company slug prefixes and ignores app/reserved routes", () => {
    expect(extractCompanyFromAssetsPath("/acme")).toEqual({
      slug: "acme",
      restPath: "/dashboard",
    });
    expect(extractCompanyFromAssetsPath("/acme/")).toEqual({
      slug: "acme",
      restPath: "/dashboard",
    });
    expect(extractCompanyFromAssetsPath("/acme/assets/123")).toEqual({
      slug: "acme",
      restPath: "/assets/123",
    });
    expect(extractCompanyFromAssetsPath("/acme/sign-receipt")).toEqual({
      slug: "acme",
      restPath: "/sign-receipt",
    });
    expect(extractCompanyFromAssetsPath("/demo")).toBeNull();
    expect(extractCompanyFromAssetsPath("/demo/")).toBeNull();
    expect(extractCompanyFromAssetsPath("/demo/dashboard")).toEqual({
      slug: "demo",
      restPath: "/dashboard",
    });
    expect(extractCompanyFromAssetsPath("/demo/assets")).toEqual({
      slug: "demo",
      restPath: "/assets",
    });
    expect(extractCompanyFromAssetsPath("/dashboard")).toBeNull();
    expect(extractCompanyFromAssetsPath("/api/v1/assets")).toBeNull();
    expect(extractCompanyFromAssetsPath("/sign-in")).toBeNull();
    expect(extractCompanyFromAssetsPath("/folio")).toBeNull();
    expect(extractCompanyFromAssetsPath("/pdf")).toBeNull();
    expect(extractCompanyFromAssetsPath("/stock")).toBeNull();
  });

  test("rewrites company-prefixed app routes and public email/receipt action routes on input", () => {
    expect(isTenantScopedAppPath("/dashboard")).toBe(true);
    expect(isTenantScopedAppPath("/sign-receipt")).toBe(false);
    expect(isCompanyRewriteInputPath("/dashboard")).toBe(true);
    expect(isCompanyRewriteInputPath("/sign-receipt")).toBe(true);
    expect(isCompanyRewriteInputPath("/accept-invite")).toBe(true);
    expect(isCompanyRewriteInputPath("/reset-password")).toBe(true);
    expect(isCompanyRewriteInputPath("/verify-email")).toBe(true);
    expect(isCompanyRewriteInputPath("/sign-in")).toBe(true);
    expect(isCompanyRewriteInputPath("/api/auth/session")).toBe(false);
  });

  test("builds assets.<apex>/<company> URLs", () => {
    expect(assetsCompanyUrl("acme", "nidus.sh")).toBe("https://assets.nidus.sh/acme");
    expect(assetsCompanyUrl("acme", "nidus.sh", "/assets/123")).toBe(
      "https://assets.nidus.sh/acme/assets/123",
    );
  });

  test("maps legacy company subdomains to assets.<apex>/<company> while skipping apex, apps, and protocol paths", () => {
    expect(legacySubdomainRedirectUrl("https://acme.nidus.sh/", "nidus.sh")).toBe(
      "https://assets.nidus.sh/acme",
    );
    expect(
      legacySubdomainRedirectUrl("https://acme.nidus.sh/assets/123?tab=notes", "nidus.sh"),
    ).toBe("https://assets.nidus.sh/acme/assets/123?tab=notes");
    expect(legacySubdomainRedirectUrl("https://acme.nidus.sh/api/auth/callback/microsoft?code=1", "nidus.sh")).toBeNull();
    expect(legacySubdomainRedirectUrl("https://acme.nidus.sh/scim/v2/Users", "nidus.sh")).toBeNull();
    expect(legacySubdomainRedirectUrl("https://acme.nidus.sh/files/abc", "nidus.sh")).toBeNull();
    expect(legacySubdomainRedirectUrl("https://acme.nidus.sh/.well-known/apple-app-site-association", "nidus.sh")).toBeNull();
    expect(legacySubdomainRedirectUrl("https://nidus.sh/", "nidus.sh")).toBeNull();
    expect(legacySubdomainRedirectUrl("https://assets.nidus.sh/acme", "nidus.sh")).toBeNull();
    expect(legacySubdomainRedirectUrl("https://folio.nidus.sh/", "nidus.sh")).toBeNull();
    expect(legacySubdomainRedirectUrl("https://platform.nidus.sh/", "nidus.sh")).toBeNull();
    expect(legacySubdomainRedirectUrl("http://localhost:43123/dashboard", "nidus.sh")).toBeNull();
  });
});
