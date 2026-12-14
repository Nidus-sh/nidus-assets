import { api } from "@itam/convex/api";
import { ConvexHttpClient } from "convex/browser";
import { apexFromEnv } from "~/lib/company-host";
import { faviconSource, faviconVersion } from "~/lib/favicon";
import { buildManifestResponse } from "~/lib/manifest-builder";
import type { ManifestCompany } from "~/lib/pwa-manifest";

async function companyFor(slug: string): Promise<ManifestCompany | null> {
  if (!slug || import.meta.env.VITE_CONVEX_URL.includes("placeholder.convex")) {
    return null;
  }
  try {
    const convex = new ConvexHttpClient(import.meta.env.VITE_CONVEX_URL);
    const branding = await convex.query(api.tenants.previewBySlug, { slug });
    if (!branding) return null;
    return {
      slug: branding.slug,
      name: branding.name,
      brandName: branding.brandName,
      primaryColor: branding.primaryColor,
      hasIcon: faviconSource(branding) !== null,
      iconVersion: faviconVersion(branding),
    };
  } catch {
    return null;
  }
}

/**
 * `/manifest.webmanifest` (and the older `/site.webmanifest`) for the request
 * host. Public branding only (the same fields the sign-in page shows); no
 * session is read, so the response is safe to cache briefly at the edge.
 */
export async function manifestResponse(request: Request): Promise<Response> {
  return buildManifestResponse(request, { apex: apexFromEnv(), loadCompany: companyFor });
}
