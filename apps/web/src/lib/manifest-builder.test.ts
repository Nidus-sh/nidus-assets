import assert from "node:assert/strict";
import test from "node:test";
import { buildManifestResponse } from "./manifest-builder.ts";

test("buildManifestResponse serves default Nidus manifest on apex without loading a company", async () => {
  let called = 0;
  const response = await buildManifestResponse(new Request("https://nidus.sh/manifest.webmanifest"), {
    apex: "nidus.sh",
    loadCompany: async () => {
      called += 1;
      return null;
    },
  });

  assert.equal(called, 0);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/manifest+json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const json = (await response.json()) as { name: string };
  assert.equal(json.name, "Nidus");
});

test("buildManifestResponse loads branded company manifest from subdomain host (ignoring forwarded host)", async () => {
  const seenSlugs: string[] = [];
  const response = await buildManifestResponse(
    new Request("https://acme.nidus.sh/manifest.webmanifest", {
      headers: { "x-forwarded-host": "other.nidus.sh" },
    }),
    {
      apex: "nidus.sh",
      loadCompany: async (slug) => {
        seenSlugs.push(slug);
        return {
          slug,
          name: "Acme Corp",
          brandName: "Acme IT",
          primaryColor: "#0f766e",
          hasIcon: true,
          iconVersion: "v1",
        };
      },
    },
  );

  assert.deepEqual(seenSlugs, ["acme"]);
  const json = (await response.json()) as { name: string; short_name: string; theme_color: string };
  assert.equal(json.name, "Acme IT · Nidus");
  assert.equal(json.short_name, "Acme IT");
  assert.equal(json.theme_color, "#0f766e");
});
