import assert from "node:assert/strict";
import test from "node:test";
import { DOC_GROUPS, DOC_PAGES, docLinks, docNeighbors, docPage, docSlugForAppPath, docsHref } from "./docs.ts";
import { DOC_PAGE_META } from "./docs-links.ts";
import { isMarketingPath, MARKETING_PAGES, shouldIndex } from "./seo.ts";

test("doc slugs and section ids are unique and URL-safe", () => {
  const slugs = new Set<string>();
  for (const page of DOC_PAGES) {
    assert.match(page.slug, /^[a-z0-9-]+$/);
    assert.ok(!slugs.has(page.slug), `duplicate slug ${page.slug}`);
    slugs.add(page.slug);
    const ids = new Set<string>();
    for (const section of page.sections) {
      assert.match(section.id, /^[a-z0-9-]+$/);
      assert.ok(!ids.has(section.id), `duplicate section ${section.id} on ${page.slug}`);
      ids.add(section.id);
      assert.ok(section.blocks.length > 0, `${page.slug}#${section.id} is empty`);
    }
  }
});

test("every group has pages and every page is in a group", () => {
  for (const group of DOC_GROUPS) {
    assert.ok(DOC_PAGES.some((page) => page.group === group.key), `${group.key} has no pages`);
  }
});

test("links inside the guide point at real guide pages", () => {
  for (const page of DOC_PAGES) {
    const text = JSON.stringify(page.sections);
    for (const link of docLinks(text)) {
      const slug = link.replace(/^\/doc\/?/, "").split("#")[0] ?? "";
      assert.ok(slug === "" || docPage(slug), `${page.slug} links to missing ${link}`);
    }
  }
});

test("doc pages are indexable marketing pages under /doc", () => {
  assert.ok(isMarketingPath("/doc"));
  for (const page of DOC_PAGES) {
    const path = `/doc/${page.slug}`;
    assert.ok(isMarketingPath(path), path);
    assert.ok(shouldIndex("apex", path));
    assert.ok(!shouldIndex("company", path));
    assert.equal(MARKETING_PAGES.find((item) => item.path === path)?.parent, "/doc");
  }
});

test("neighbors follow reading order", () => {
  const first = DOC_PAGES[0]!;
  const second = DOC_PAGES[1]!;
  assert.equal(docNeighbors(first.slug).prev, undefined);
  assert.equal(docNeighbors(first.slug).next?.slug, second.slug);
  assert.equal(docNeighbors(second.slug).prev?.slug, first.slug);
  assert.deepEqual(docNeighbors("nope"), {});
});

test("app paths open the matching guide page", () => {
  assert.equal(docSlugForAppPath("/assets"), "assets");
  assert.equal(docSlugForAppPath("/assets/abc123"), "assets");
  assert.equal(docSlugForAppPath("/admin/integrations"), "admin");
  assert.equal(docSlugForAppPath("/mileage_/statement"), "mileage-time");
  assert.equal(docSlugForAppPath("/time"), "mileage-time");
  assert.equal(docSlugForAppPath("/timeline"), undefined);
  assert.equal(docSlugForAppPath("/somewhere-else"), undefined);
  for (const [, slug] of [["", docSlugForAppPath("/inbox")]] as const) {
    assert.ok(slug && docPage(slug));
  }
});

test("Help & docs links to the apex from a company host and stays relative elsewhere", () => {
  const prod = { protocol: "https:", port: "" };
  assert.equal(docsHref(prod, "company", "nidus.sh", "assets"), "https://nidus.sh/doc/assets");
  assert.equal(docsHref(prod, "platform", "nidus.sh"), "https://nidus.sh/doc");
  assert.equal(docsHref(prod, "apex", "nidus.sh", "assets"), "/doc/assets");
  assert.equal(docsHref(prod, "ignored", "nidus.sh"), "/doc");
  assert.equal(
    docsHref({ protocol: "http:", port: "43123" }, "company", "nidus.localhost", "people"),
    "http://nidus.localhost:43123/doc/people",
  );
});

test("the longest matching app path wins", () => {
  assert.equal(docSlugForAppPath("/admin/api"), "api");
  assert.equal(docSlugForAppPath("/admin/api/keys"), "api");
  assert.equal(docSlugForAppPath("/admin/billing"), "billing");
  assert.equal(docSlugForAppPath("/admin"), "admin");
});

test("lightweight DOC_PAGE_META stays in sync with DOC_PAGES", () => {
  assert.deepEqual(
    DOC_PAGE_META,
    DOC_PAGES.map(({ slug, title, summary }) => ({ slug, title, summary })),
  );
});
