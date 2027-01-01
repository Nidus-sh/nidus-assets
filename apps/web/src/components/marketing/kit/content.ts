import { ADDON_MONTHLY_MINOR, formatPriceMinor, PLANS } from "@itam/shared";

export type Faq = { q: string; a: string };

export const homeFaq: Faq[] = [
  {
    q: "Can we import our asset spreadsheet?",
    a: "Yes. Upload assets or stock as CSV and Nidus runs a dry run first, listing every row it would change. The import then commits all rows or none.",
  },
  {
    q: "Does a scan ever create an asset?",
    a: "No. A scan only looks a code up. Discovery from Intune suggests matches, and a person with permission approves each one.",
  },
  {
    q: "Which apps are there?",
    a: "The web app, native phone and tablet apps for iPhone, iPad (App Store) and Android (Google Play beta or APK), and a desktop app for Mac, Windows (Microsoft Store or installer) and Linux Flatpak. Each signs in to your company the same way.",
  },
  {
    q: "How do the AI features and GUS work?",
    a: "Every AI feature is off by default and uses your company's own Anthropic, OpenAI or Google Gemini key (plus on-device Apple Intelligence invoice reading on Apple hardware). GUS answers questions and stages approval-gated edits; nothing saves without a person confirming.",
  },
  {
    q: "What happens over the asset limit?",
    a: "Nothing stops working and adding assets is never blocked. On a paid web plan each extra asset is billed per month with the next invoice.",
  },
  {
    q: "Is single sign-on in every plan?",
    a: `Email and password with two-step and passkeys come with every plan. Entra single sign-on is an add-on at ${formatPriceMinor(ADDON_MONTHLY_MINOR)} a month, included on ${PLANS.business.label}.`,
  },
];
