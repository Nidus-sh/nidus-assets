import type { JSX } from "react";
import { marketingHead } from "~/lib/seo-head";
import kitCss from "~/styles/kit.css?url";
import kitBackgroundsUrl from "~/styles/kit/backgrounds.js?url";

/**
 * Head for the marketing pages built on the design kit in `public/kit`
 * (system.css, layout, motion, cards). The kit is plain CSS and ES modules,
 * loaded only on these routes, so the signed-in app never sees it.
 *
 * The inline script sets the kit's `<html>` attributes before the first paint
 * (page type, radius, ground, button look, motion layer, hero entrance) and
 * `KitShell` removes them again when the visitor leaves for the app.
 */
export const KIT_HTML_ATTRS = {
  "data-type": "software",
  "data-radius": "soft",
  "data-ground": "sand",
  "data-buttons": "arrow",
  "data-motion": "",
  "data-kit": "",
} as const;

export const KIT_FONTS = "https://fonts.googleapis.com/css2?family=Host+Grotesk:wght@400..700&family=JetBrains+Mono:wght@400..500&display=swap";

export const KIT_CSS = [kitCss];

/** The kit's moment loader and the moments these pages deal (references/moments.md). */
const KIT_PRELOAD = [
  "/kit/moments/moments.js",
  "/kit/moments/lib.js",
  "/kit/moments/iris-opens/moment.js",
  "/kit/moments/counter-rolls/moment.js",
];

export const kitInitScript = `(function(){var d=document.documentElement;var a=${JSON.stringify(KIT_HTML_ATTRS)};for(var k in a)d.setAttribute(k,a[k]);d.classList.remove('dark');d.style.colorScheme='light';d.classList.add('mo-js');setTimeout(function(){d.classList.add('mo-safe')},2500)})();`;

type Meta = JSX.IntrinsicElements["meta"] | { title: string } | Record<string, unknown>;
type Head = { meta?: Meta[]; links?: JSX.IntrinsicElements["link"][]; scripts?: JSX.IntrinsicElements["script"][] };

/** Adds the kit's metas, stylesheets, preloads and head scripts to any route's head. */
export function withKit<T extends Head>(head: T) {
  return {
    ...head,
    meta: [...(head.meta ?? []), { name: "site-kind", content: "software" }, { name: "page-type", content: "software" }],
    links: [
      ...(head.links ?? []),
      { rel: "stylesheet", href: KIT_FONTS } as JSX.IntrinsicElements["link"],
      ...KIT_CSS.map((href) => ({ rel: "stylesheet", href })),
      ...KIT_PRELOAD.map((href) => ({ rel: "modulepreload", href })),
    ],
    scripts: [{ children: kitInitScript }, { src: kitBackgroundsUrl, defer: true }, ...(head.scripts ?? [])] as JSX.IntrinsicElements["script"][],
  };
}

export function kitHead(path: string, extraJsonLd: readonly unknown[] = []) {
  return withKit(marketingHead(path, extraJsonLd));
}
