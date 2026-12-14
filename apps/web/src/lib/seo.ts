/**
 * Marketing SEO helpers. Pure functions with no Vite or React imports so they
 * run under `node --test`. `seo-head.ts` binds them to the build's site URL.
 *
 * Marketing pages exist only on the apex host (nidus.sh). Company subdomains,
 * the operator console, and app routes are never indexable.
 */

import { DOC_PAGE_META, docPath } from "./docs-links.ts";
import {
  BILLING_CURRENCY,
  BILLING_INTERVALS,
  formatPriceMinor,
  PLAN_KEYS,
  PLANS,
  planPriceMinor,
  type BillingInterval,
} from "../../../../packages/shared/src/billing.ts";

export const SITE_NAME = "Nidus";
export const TAGLINE = "Built by IT, for IT";
export const DEFAULT_ORIGIN = "https://nidus.sh";
export const OG_IMAGE_PATH = "/og-image.png";
export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export const OG_IMAGE_ALT = "Nidus — Built by IT, for IT. Asset and inventory management for IT teams.";
/**
 * Public contact address used by every "Request access" / "Get in touch" CTA.
 * There is no waitlist backend: CTAs open the visitor's mail client.
 * The mailbox must exist (for example Cloudflare Email Routing on nidus.sh).
 */
export const CONTACT_EMAIL = "hello@nidus.sh";

export type MarketingPage = {
  /** Clean path with no trailing slash ("/" for home). */
  path: string;
  /** Short name for navigation and breadcrumbs. */
  name: string;
  /** Full document title. Unique per page, under ~60 characters. */
  title: string;
  /** Meta description. Unique per page, roughly 120–160 characters. */
  description: string;
  /** Parent path for breadcrumbs. Home has none. */
  parent?: string;
  changefreq: "weekly" | "monthly" | "yearly";
  priority: number;
};

/**
 * Sitemap `lastmod` for every marketing page. Bump it when marketing copy
 * changes, so crawlers know to come back. Google uses it; changefreq and
 * priority are ignored.
 */
export const MARKETING_LASTMOD = "2026-12-10";

export const MARKETING_PAGES: readonly MarketingPage[] = [
  {
    path: "/",
    name: "Home",
    title: "Nidus · IT asset and inventory management, built by IT",
    description:
      "Nidus is a platform for IT teams. Track assets and stock, scan and print DYMO labels, record custody, sync Intune and Entra, each company on its own subdomain.",
    changefreq: "weekly",
    priority: 1,
  },
  {
    path: "/features",
    name: "Features",
    title: "Features · Nidus IT asset and inventory platform",
    description:
      "Everything in Nidus today: assets and stock, custody, scanning, DYMO labels, counts, CSV import and export, an alert inbox, reports, integrations, and scoped roles.",
    parent: "/",
    changefreq: "monthly",
    priority: 0.9,
  },
  {
    path: "/features/asset-inventory",
    name: "Asset & inventory tracking",
    title: "Asset and inventory tracking · Nidus",
    description:
      "Track tagged devices and quantity stock across locations in one ledger. Transfers, approved adjustments, reorder points, invoices, and CSV import and export.",
    parent: "/features",
    changefreq: "monthly",
    priority: 0.8,
  },
  {
    path: "/features/mobile-scanning",
    name: "Mobile scanning & labels",
    title: "Mobile QR and barcode scanning with DYMO labels · Nidus",
    description:
      "Scan asset, stock, and location labels with a phone camera or handheld scanner, run counts, and print DYMO QR labels straight to your LabelWriter.",
    parent: "/features",
    changefreq: "monthly",
    priority: 0.8,
  },
  {
    path: "/features/custody-audit",
    name: "Custody & audit",
    title: "Custody, acknowledgments, and audit trail · Nidus",
    description:
      "Assign devices to anyone in your directory, collect signed acknowledgments, confirm returns, and keep an audit trail of every catalog, custody, and stock change.",
    parent: "/features",
    changefreq: "monthly",
    priority: 0.8,
  },
  {
    path: "/features/reports-alerts",
    name: "Reports & alerts",
    title: "IT asset reports, dashboards, and alerts · Nidus",
    description:
      "Six report families with Excel and PDF export, a CSV export center, permission-aware dashboards, and an alert inbox for warranties, low stock, and failed syncs.",
    parent: "/features",
    changefreq: "monthly",
    priority: 0.8,
  },
  {
    path: "/pricing",
    name: "Pricing",
    title: "Pricing: plans and add-ons · Nidus",
    description:
      `Nidus plans from Free (${PLANS.free.assetCap} assets) to ${PLANS.business.label} at ${formatPriceMinor(PLANS.business.monthlyMinor)} a month, plus ${PLANS.enterprise.label}. Pay per extra asset, never blocked. Entra and device management add-ons.`,
    parent: "/",
    changefreq: "monthly",
    priority: 0.7,
  },
  {
    path: "/download",
    name: "Download",
    title: "Download Nidus · Phone, tablet, and desktop apps",
    description:
      "Download the Nidus apps for iPhone, iPad, Android, Mac, Windows (x64 and ARM64), and Linux Flatpak. Sign in to your company workspace on any device.",
    parent: "/",
    changefreq: "monthly",
    priority: 0.8,
  },
  {
    path: "/security",
    name: "Security",
    title: "Security, tenant isolation, and SSO · Nidus",
    description:
      "How Nidus isolates each company, enforces deny-by-default and location-scoped roles, offers two-step and passkeys, and adds Microsoft Entra SSO as an option.",
    parent: "/",
    changefreq: "monthly",
    priority: 0.7,
  },
  {
    path: "/about",
    name: "About",
    title: "About Nidus · Built by IT, for IT",
    description:
      "Nidus is built by IT people for IT teams. It starts with asset and inventory management and is growing into a wider platform for running IT.",
    parent: "/",
    changefreq: "yearly",
    priority: 0.6,
  },
  {
    path: "/contact",
    name: "Request access",
    title: "Request access or get in touch · Nidus",
    description:
      "Tell Nidus about your IT team: questions, a walkthrough, Enterprise terms, or help setting up your company subdomain.",
    parent: "/",
    changefreq: "yearly",
    priority: 0.6,
  },
  {
    path: "/help",
    name: "Support",
    title: "Support · Nidus",
    description:
      "Get help with Nidus: the user guide, sign-in and account help, billing questions, security reports, and how to email support with what we need to answer fast.",
    parent: "/",
    changefreq: "monthly",
    priority: 0.6,
  },
  {
    path: "/privacy",
    name: "Privacy policy",
    title: "Privacy policy · Nidus",
    description:
      "How Nidus handles personal information: what we collect, why, the providers that help run the service, how long we keep it, and the choices you have.",
    parent: "/",
    changefreq: "yearly",
    priority: 0.3,
  },
  {
    path: "/terms",
    name: "Terms of Service",
    title: "Terms of Service · Nidus",
    description:
      "The terms for using Nidus: accounts and company workspaces, acceptable use, your data, plans and billing through Link, cancellation, and liability.",
    parent: "/",
    changefreq: "yearly",
    priority: 0.3,
  },
  {
    path: "/doc",
    name: "Docs",
    title: "Nidus docs · How to use Nidus",
    description:
      "The Nidus user guide: sign in, track assets and stock, scan and print labels, assign devices, connect Intune, Datto, and Freshdesk, and run your company.",
    parent: "/",
    changefreq: "weekly",
    priority: 0.7,
  },
  ...DOC_PAGE_META.map(
    (page): MarketingPage => ({
      path: docPath(page.slug),
      name: page.title,
      title: `${page.title} · Nidus`,
      description: page.summary,
      parent: "/doc",
      changefreq: "monthly",
      priority: 0.6,
    }),
  ),
];

const PAGE_BY_PATH = new Map(MARKETING_PAGES.map((page) => [page.path, page]));

export function normalizePath(pathname: string): string {
  const bare = (pathname.split(/[?#]/)[0] ?? "/").replace(/\/{2,}/g, "/");
  if (bare === "" || bare === "/") {
    return "/";
  }
  return bare.endsWith("/") ? bare.slice(0, -1) : bare;
}

export function marketingPage(path: string): MarketingPage {
  const page = PAGE_BY_PATH.get(normalizePath(path));
  if (!page) {
    throw new Error(`Unknown marketing page: ${path}`);
  }
  return page;
}

export function isMarketingPath(pathname: string): boolean {
  return PAGE_BY_PATH.has(normalizePath(pathname));
}

export function normalizeOrigin(origin: string | undefined | null): string {
  const value = (origin ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^/]+$/i.test(value) ? value : DEFAULT_ORIGIN;
}

export function absoluteUrl(origin: string, path: string): string {
  const base = normalizeOrigin(origin);
  const clean = normalizePath(path);
  return clean === "/" ? `${base}/` : `${base}${clean}`;
}

/** Safe for embedding inside a <script type="application/ld+json"> element. */
export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function breadcrumbTrail(path: string): MarketingPage[] {
  const trail: MarketingPage[] = [];
  let current: MarketingPage | undefined = marketingPage(path);
  while (current) {
    trail.unshift(current);
    current = current.parent ? PAGE_BY_PATH.get(current.parent) : undefined;
  }
  return trail;
}

export function breadcrumbJsonLd(origin: string, path: string) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: breadcrumbTrail(path).map((page, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: page.name,
      item: absoluteUrl(origin, page.path),
    })),
  };
}

export function organizationJsonLd(origin: string) {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${absoluteUrl(origin, "/")}#organization`,
    name: SITE_NAME,
    url: absoluteUrl(origin, "/"),
    logo: `${normalizeOrigin(origin)}/android-chrome-512.png`,
    slogan: TAGLINE,
    email: CONTACT_EMAIL,
  };
}

export function websiteJsonLd(origin: string) {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${absoluteUrl(origin, "/")}#website`,
    name: SITE_NAME,
    url: absoluteUrl(origin, "/"),
    inLanguage: "en",
    publisher: { "@id": `${absoluteUrl(origin, "/")}#organization` },
  };
}

/**
 * One offer per priced plan and billing period, from the shared catalog.
 * Enterprise is custom, so it has no offer.
 */
export function planOffersJsonLd(origin: string) {
  const url = absoluteUrl(origin, "/pricing");
  const offers: unknown[] = [];
  for (const plan of PLAN_KEYS) {
    for (const interval of BILLING_INTERVALS) {
      const minor = planPriceMinor(plan, interval);
      if (minor === null) continue;
      offers.push({
        "@type": "Offer",
        name: `${PLANS[plan].label} plan, billed ${interval === "year" ? "yearly" : "monthly"}`,
        url,
        price: (minor / 100).toFixed(2),
        priceCurrency: BILLING_CURRENCY,
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price: (minor / 100).toFixed(2),
          priceCurrency: BILLING_CURRENCY,
          billingDuration: { "@type": "QuantitativeValue", value: 1, unitCode: billingUnitCode(interval) },
        },
      });
    }
  }
  return offers;
}

function billingUnitCode(interval: BillingInterval) {
  return interval === "year" ? "ANN" : "MON";
}

export function softwareApplicationJsonLd(origin: string) {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    url: absoluteUrl(origin, "/"),
    applicationCategory: "BusinessApplication",
    applicationSubCategory: "IT asset management",
    operatingSystem: "Web, iOS, iPadOS, Android, macOS, Windows, Linux",
    description: marketingPage("/").description,
    image: `${normalizeOrigin(origin)}${OG_IMAGE_PATH}`,
    publisher: { "@id": `${absoluteUrl(origin, "/")}#organization` },
    offers: planOffersJsonLd(origin),
  };
}

export type HeadMeta = Record<string, string>;
export type HeadLink = Record<string, string>;
export type HeadScript = { type: string; children: string };
export type MarketingHead = { meta: HeadMeta[]; links: HeadLink[]; scripts: HeadScript[] };

export function buildMarketingHead(
  origin: string,
  path: string,
  extraJsonLd: readonly unknown[] = [],
): MarketingHead {
  const page = marketingPage(path);
  const url = absoluteUrl(origin, page.path);
  const image = `${normalizeOrigin(origin)}${OG_IMAGE_PATH}`;
  const jsonLd: unknown[] = [...extraJsonLd];
  if (page.parent) {
    jsonLd.push(breadcrumbJsonLd(origin, page.path));
  }
  return {
    meta: [
      { title: page.title },
      { name: "description", content: page.description },
      { name: "robots", content: "index, follow, max-image-preview:large" },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: SITE_NAME },
      { property: "og:locale", content: "en_US" },
      { property: "og:title", content: page.title },
      { property: "og:description", content: page.description },
      { property: "og:url", content: url },
      { property: "og:image", content: image },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: String(OG_IMAGE_WIDTH) },
      { property: "og:image:height", content: String(OG_IMAGE_HEIGHT) },
      { property: "og:image:alt", content: OG_IMAGE_ALT },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: page.title },
      { name: "twitter:description", content: page.description },
      { name: "twitter:image", content: image },
      { name: "twitter:image:alt", content: OG_IMAGE_ALT },
    ],
    links: [{ rel: "canonical", href: url }],
    scripts: jsonLd.map((value) => ({ type: "application/ld+json", children: serializeJsonLd(value) })),
  };
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildSitemapXml(
  origin: string,
  pages: readonly MarketingPage[] = MARKETING_PAGES,
  lastmod?: string,
): string {
  const entries = pages
    .map((page) => {
      const parts = [
        `    <loc>${xmlEscape(absoluteUrl(origin, page.path))}</loc>`,
        lastmod ? `    <lastmod>${xmlEscape(lastmod)}</lastmod>` : null,
        `    <changefreq>${page.changefreq}</changefreq>`,
        `    <priority>${page.priority.toFixed(1)}</priority>`,
      ].filter(Boolean);
      return `  <url>\n${parts.join("\n")}\n  </url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

/** Paths crawlers must not enter on the apex: operator console, auth, and app routes. */
export const ROBOTS_DISALLOW: readonly string[] = [
  "/platform",
  "/api/",
  "/_serverFn/",
  "/sign-in",
  "/forgot-password",
  "/reset-password",
  "/accept-invite",
  "/verify-email",
  "/sign-receipt",
  "/unsubscribe",
  "/signup",
  "/start",
  "/access-denied",
  "/dashboard",
  "/assets",
  "/invoices",
  "/inventory",
  "/locations",
  "/categories",
  "/people",
  "/discovery",
  "/reports",
  "/support",
  "/admin",
];

export function buildRobotsTxt(origin: string, indexable: boolean): string {
  if (!indexable) {
    return "User-agent: *\nDisallow: /\n";
  }
  const lines = ["User-agent: *", "Allow: /", ...ROBOTS_DISALLOW.map((path) => `Disallow: ${path}`)];
  return `${lines.join("\n")}\n\nSitemap: ${normalizeOrigin(origin)}/sitemap.xml\n`;
}

/** Only marketing pages on the apex host may be indexed. Everything else gets X-Robots-Tag: noindex. */
export function shouldIndex(hostKind: string, pathname: string): boolean {
  return hostKind === "apex" && isMarketingPath(pathname);
}
