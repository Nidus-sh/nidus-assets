/**
 * Web app manifest for the installable Nidus PWA. Pure (no imports) so
 * `node --test` can load it. The `/manifest.webmanifest` route builds one per
 * host: the apex and platform hosts get the Nidus app, a company subdomain
 * gets its own name, colors, and icon so an installed app looks like the
 * company's, not Nidus's.
 */

export const PWA_BACKGROUND_LIGHT = "#fafafa";
export const PWA_BACKGROUND_DARK = "#0f0f11";
export const PWA_THEME_DEFAULT = "#18181b";

export type ManifestIcon = { src: string; sizes: string; type: string; purpose: "any" | "maskable" | "monochrome" };
export type ManifestShortcut = { name: string; short_name?: string; description?: string; url: string; icons?: ManifestIcon[] };

export type WebAppManifest = {
  id: string;
  name: string;
  short_name: string;
  description: string;
  lang: string;
  dir: "ltr";
  start_url: string;
  scope: string;
  display: "standalone";
  display_override: string[];
  orientation: "any";
  background_color: string;
  theme_color: string;
  categories: string[];
  prefer_related_applications: false;
  /** Reopen the running app (and navigate it) instead of a second window. */
  launch_handler: { client_mode: string[] };
  /** Open in-scope links (emails, chat) in the installed app where supported. */
  handle_links: "preferred";
  icons: ManifestIcon[];
  shortcuts: ManifestShortcut[];
};

/** Default Nidus PNG icons (192 and 512 any, 512 maskable) plus the SVG mark. */
export const DEFAULT_MANIFEST_ICONS: ManifestIcon[] = [
  { src: "/android-chrome-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
  { src: "/android-chrome-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
  { src: "/android-chrome-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  { src: "/favicon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
];

const SHORTCUT_ICON: ManifestIcon[] = [
  { src: "/android-chrome-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
];

/** Home-screen long-press shortcuts. Each page still checks permissions. */
export const APP_SHORTCUTS: ManifestShortcut[] = [
  { name: "Scan a label", short_name: "Scan", description: "Scan an asset, stock, or location label", url: "/scan?source=pwa", icons: SHORTCUT_ICON },
  { name: "Assets", short_name: "Assets", description: "Search and open assets", url: "/assets?source=pwa", icons: SHORTCUT_ICON },
  { name: "Discovery", short_name: "Discovery", description: "Review devices from your MDM and RMM tools", url: "/discovery?source=pwa", icons: SHORTCUT_ICON },
];

export type ManifestCompany = {
  slug: string;
  name: string;
  brandName: string;
  primaryColor: string;
  /** Company has a favicon or logo that `/company-icon/<slug>` can serve. */
  hasIcon: boolean;
  /** Cache-buster for the company icon URLs. */
  iconVersion?: string;
};

export type ManifestHost = { kind: "apex" } | { kind: "platform" } | { kind: "company"; slug: string } | { kind: "ignored" };

const HEX = /^#[0-9a-f]{6}$/i;

/** Short name on the home screen: at most 12 characters so launchers do not cut it. */
export function shortAppName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, " ");
  if (trimmed.length <= 12) return trimmed || "Nidus";
  const firstWord = trimmed.split(" ")[0] ?? trimmed;
  return firstWord.length <= 12 ? firstWord : firstWord.slice(0, 12);
}

export function companyIconUrl(slug: string, purpose: "any" | "maskable", version?: string, background?: string) {
  const params = new URLSearchParams({ manifest: purpose });
  if (background && HEX.test(background)) params.set("bg", background.slice(1).toLowerCase());
  if (version) params.set("v", version);
  return `/company-icon/${encodeURIComponent(slug)}?${params.toString()}`;
}

function base(): Omit<WebAppManifest, "name" | "short_name" | "description" | "theme_color" | "icons" | "shortcuts"> {
  return {
    id: "/",
    lang: "en",
    dir: "ltr",
    start_url: "/dashboard?source=pwa",
    scope: "/",
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    orientation: "any",
    background_color: PWA_BACKGROUND_LIGHT,
    categories: ["business", "productivity", "utilities"],
    prefer_related_applications: false,
    launch_handler: { client_mode: ["navigate-existing", "auto"] },
    handle_links: "preferred",
  };
}

/** Manifest for a host. `company` is null when the company is unknown or inactive. */
export function buildManifest(host: ManifestHost, company: ManifestCompany | null): WebAppManifest {
  if (host.kind === "platform") {
    return {
      ...base(),
      start_url: "/platform?source=pwa",
      scope: "/",
      name: "Nidus Platform",
      short_name: "Nidus Ops",
      description: "Nidus platform operator console.",
      theme_color: PWA_THEME_DEFAULT,
      icons: DEFAULT_MANIFEST_ICONS,
      shortcuts: [],
    };
  }
  if (host.kind === "company" && company) {
    const display = company.brandName.trim() || company.name.trim() || "Nidus Assets";
    const theme = HEX.test(company.primaryColor) ? company.primaryColor.toLowerCase() : PWA_THEME_DEFAULT;
    const icons: ManifestIcon[] = company.hasIcon
      ? [
          { src: companyIconUrl(company.slug, "any", company.iconVersion), sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: companyIconUrl(company.slug, "maskable", company.iconVersion, theme), sizes: "any", type: "image/svg+xml", purpose: "maskable" },
        ]
      : DEFAULT_MANIFEST_ICONS;
    return {
      ...base(),
      name: `${display} · Nidus Assets`,
      short_name: shortAppName(display),
      description: `${company.name} IT assets and inventory on Nidus Assets.`,
      theme_color: theme,
      icons,
      shortcuts: APP_SHORTCUTS,
    };
  }
  // Apex (and unknown company hosts): sign-in lives at /sign-in, which sends
  // a signed-in person on to their dashboard.
  return {
    ...base(),
    name: "Nidus Assets",
    short_name: "Nidus Assets",
    description:
      "Built by IT, for IT. IT asset and inventory management for modern teams.",
    theme_color: PWA_THEME_DEFAULT,
    icons: DEFAULT_MANIFEST_ICONS,
    shortcuts: host.kind === "company" ? APP_SHORTCUTS : [],
  };
}
