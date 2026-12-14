import { normalizeCompanySlug, resolveRequestHost } from "@itam/shared";
import { requestHost } from "./company-pin.ts";
import { buildManifest, type ManifestCompany } from "./pwa-manifest.ts";

/** Pure manifest HTTP response builder so tests can verify headers and company/apex behavior. */
export async function buildManifestResponse(
  request: Request,
  options: {
    apex: string;
    loadCompany: (slug: string) => Promise<ManifestCompany | null>;
  },
): Promise<Response> {
  const host = resolveRequestHost(requestHost(request), options.apex);
  const company = host.kind === "company" ? await options.loadCompany(normalizeCompanySlug(host.slug)) : null;
  return new Response(JSON.stringify(buildManifest(host, company), null, 2), {
    headers: {
      "content-type": "application/manifest+json; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}
