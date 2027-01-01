import type React from "react";
import {
  ADDON_KEYS,
  ADDON_MONTHLY_MINOR,
  ADDON_YEARLY_MINOR,
  ADDONS,
  addonsPurchasable,
  assetOverageMinor,
  CAP_GRACE_DAYS,
  CAP_GRACE_RATIO,
  CAP_WARN_RATIO,
  ENTITLEMENT_LABELS,
  entitlementAvailability,
  entitlementSource,
  formatPriceMinor,
  PLAN_KEYS,
  PLANS,
  planPriceMinor,
  SIGNUP_TRIAL_DAYS,
  type Entitlement,
  type PlanKey,
  YEARLY_MONTHS,
} from "@itam/shared";
import { useState, type FormEvent } from "react";
import type { Faq } from "~/components/marketing/kit/content";
import { FaqSection, HeroCentred, HeroCollage, HeroSplit, HeroTriptych, ListSection, SplitSection } from "~/components/marketing/kit/parts";
import { AUDIT, BILLING, DASHBOARD, ONBOARD, ROLE_CARD, ROLES, SIGN_IN, TENANT } from "~/components/marketing/kit/pieces";
import { InviteNote, KitShell, useMainAction } from "~/components/marketing/kit/shell";
import { useSignupOpen } from "~/lib/signup-cta";
import { CONTACT_EMAIL } from "~/lib/seo";

/*
  type: software. Heroes dealt per page (deal.mjs): pricing collage, security triptych, about centred,
  contact split. Nav, close, footer, buttons, palette and type as the home page.
*/

/* ----------------------------------- pricing ----------------------------------- */

function listWords(items: readonly string[]) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/* Freshdesk and the Datto part of device management are not shown on the marketing pages until they are
   confirmed working; the device management add-on is named by the sources that are. */
const SHOWN_ADDONS = ADDON_KEYS.filter((addon) => addon !== "freshdesk");
const addonLabel = (addon: (typeof ADDON_KEYS)[number]) =>
  addon === "datto" ? "Device management (Jamf, Kandji, Google, LAN scanner)" : ADDONS[addon].label;
const ENTITLEMENT_NAMES: Partial<Record<Entitlement, string>> = { datto: "Jamf, Kandji, Google & LAN discovery" };

const ADDON_PRICE_TEXT = `${formatPriceMinor(ADDON_MONTHLY_MINOR)} a month or ${formatPriceMinor(ADDON_YEARLY_MINOR)} a year`;
const ADDON_PLAN_LABELS = PLAN_KEYS.filter(addonsPurchasable).map((plan) => PLANS[plan].label);
const ADDON_INCLUDED_LABELS = PLAN_KEYS.filter((plan) => PLANS[plan].includesAllAddons).map((plan) => PLANS[plan].label);
const CAP_WARN_PERCENT = Math.round(CAP_WARN_RATIO * 100);
const CAP_GRACE_PERCENT = Math.round(CAP_GRACE_RATIO * 100);
const OVERAGE_PLANS = PLAN_KEYS.filter((plan) => assetOverageMinor(plan, "month") !== null);
const OVERAGE_PRICE_TEXT = listWords(OVERAGE_PLANS.map((plan) => `${PLANS[plan].label} ${formatPriceMinor(assetOverageMinor(plan, "month"))}`));

export const pricingFaq: Faq[] = [
  {
    q: "Is there a free trial?",
    a: `Yes. A new company can start a ${SIGNUP_TRIAL_DAYS}-day ${PLANS.business.label} trial with every add-on, and no card is needed. When it ends, pick a plan or drop to ${PLANS.free.label}'s limits. We email the owner first.`,
  },
  {
    q: "What happens if we go over our asset limit?",
    a: `Nothing stops working and adding assets is never blocked. On a paid web plan each extra asset is billed per month (${OVERAGE_PRICE_TEXT}) on the period's highest count. ${PLANS.free.label} reminds you from ${CAP_WARN_PERCENT}%, allows ${CAP_GRACE_PERCENT}% for ${CAP_GRACE_DAYS} days, then asks you to upgrade. App Store and Google Play plans work like ${PLANS.free.label}.`,
  },
  {
    q: "What are add-ons?",
    a: `${listWords(SHOWN_ADDONS.map(addonLabel))}, priced per company at ${ADDON_PRICE_TEXT} on ${listWords(ADDON_PLAN_LABELS)}. ${listWords(ADDON_INCLUDED_LABELS)} include all of them.`,
  },
  {
    q: "Can I have Intune without Entra?",
    a: `No. Intune discovery is part of the ${ADDONS.entra.label} add-on, with single sign-on and directory sync. Device management (Jamf, Kandji and Google) is a separate add-on.`,
  },
  { q: "Is single sign-on required?", a: `No. Every company signs in with email and password by default. Entra single sign-on comes with ${entitlementAvailability("sso")}.` },
  { q: "Is there a discount for paying yearly?", a: `Yes. Yearly billing is ${YEARLY_MONTHS} months for twelve, on plans and add-ons.` },
  {
    q: "Can we change or cancel our plan?",
    a: "Yes, any time in Administration → Billing. A change applies right away and is prorated. Cancelling keeps your plan to the end of the paid period, then moves you to Free's limits. Nothing is deleted.",
  },
  { q: "Are the prices before tax?", a: "Yes. Prices exclude sales tax and VAT. Link, which sells paid plans, calculates and collects tax where it applies." },
];

const PLAN_FEATURES: Record<Exclude<PlanKey, "enterprise">, string[]> = {
  free: ["Assets, stock and locations", "Phone app for scans and counts", "DYMO QR labels", "Custody and audit trail"],
  starter: ["Everything in Free", "Reports and month-end report", "Your logo, colours and tab icon", "Add-ons available"],
  team: ["Everything in Starter", "Unlimited users", "Room for a growing fleet", "Add-ons available"],
  business: ["Everything in Team", "Entra SSO and Intune", "Device management add-on", "Audit export"],
};

const COMPARE_ENTITLEMENTS: readonly Entitlement[] = ["reports", "branding", "auditExport", "sso", "intune", "datto"];

function limitLabel(value: number | null, empty: string) {
  return value === null ? empty : value.toLocaleString("en-US");
}

function cellFor(plan: PlanKey, entitlement: Entitlement) {
  const details = PLANS[plan];
  if (details.entitlements.includes(entitlement)) return <span aria-label="Included">✓</span>;
  if (entitlementSource(entitlement).kind === "addon") return details.includesAllAddons ? <span aria-label="Included">✓</span> : "Add-on";
  return <span aria-label="Not included">–</span>;
}

const PRICING_NOTE = `<div class="nxa nxa-card" aria-hidden="true"><h5>Assets this month</h5>
  <span class="nxa-pill nxa-pill--amber" style="width:max-content">34 over the Team plan</span>
  <dl class="nxa-dl"><dt>Active assets</dt><dt>Plan includes</dt><dd>1,034</dd><dd>1,000</dd></dl>
  <p>Adding assets still works. The 34 extra are ${formatPriceMinor(assetOverageMinor("team", "month"))} each on the next invoice.</p></div>`;

export function PricingPage() {
  const [yearly, setYearly] = useState(false);
  const interval = yearly ? "year" : "month";
  const open = useSignupOpen();
  const plans = (["free", "starter", "team", "business"] as const).map((key) => ({ key, ...PLANS[key] }));
  return (
    <KitShell current="pricing" close={{ title: "Talk to us about your fleet", line: "More than 3,000 assets, several companies or your own terms: Enterprise and MSP plans are custom." }}>
      <HeroCollage
        title="Pricing for IT asset tracking"
        lead={`Free for one person and ${PLANS.free.assetCap} assets. Paid plans start at ${formatPriceMinor(PLANS.starter.monthlyMinor)} a month, and going over your assets costs a little per asset; Nidus never stops your work.`}
        proof={`Yearly billing is ${YEARLY_MONTHS} months for twelve.`}
        secondary={{ href: "#plans", label: "Compare the plans" }}
        main={BILLING}
        note={PRICING_NOTE}
        label="Nidus billing on the Team plan, with 34 assets over the plan billed per asset"
      />

      <section className="section" id="plans" aria-labelledby="plans-h" style={{ "--h": 1 } as React.CSSProperties}>
        <div className="wrap">
          <div className="section-head--split">
            <h2 id="plans-h">
              Plans. <span className="muted">Priced by the assets and people you track.</span>
            </h2>
            <div className="nx-switch" role="tablist" aria-label="Billing period">
              <button type="button" role="tab" aria-selected={!yearly} onClick={() => setYearly(false)}>
                Monthly
              </button>
              <button type="button" role="tab" aria-selected={yearly} onClick={() => setYearly(true)}>
                Yearly
              </button>
            </div>
          </div>
          <InviteNote className="nx-invite--plans" />
          <div className="nx-plans">
            {plans.map((plan) => {
              const featured = plan.key === "business";
              const price = planPriceMinor(plan.key, interval);
              const overage = assetOverageMinor(plan.key, "month");
              const href = open ? `/start?plan=${plan.key}${plan.key === "free" ? "" : `&interval=${interval}`}` : "/contact";
              return (
                <article key={plan.key} className={`card card--plan m-nolift${featured ? " is-featured" : ""}`}>
                  {featured ? <span className="badge">Every add-on included</span> : null}
                  <h3>{plan.label} plan</h3>
                  <p>{plan.summary}</p>
                  <p className="price">
                    {formatPriceMinor(price)}
                    {price ? <span className="t-small muted"> / {yearly ? "year" : "month"}</span> : null}
                  </p>
                  <p className="t-small muted">
                    {limitLabel(plan.assetCap, "Custom")} assets · {plan.userCap === null ? "unlimited users" : `${plan.userCap} ${plan.userCap === 1 ? "user" : "users"}`}
                    {overage !== null ? `, then ${formatPriceMinor(overage)} an asset a month` : ""}
                  </p>
                  <a className={`btn ${featured ? "btn--primary" : "btn--secondary"}`} href={href}>
                    {open ? (plan.key === "free" ? "Start free" : `Choose ${plan.label}`) : "Request access"}
                  </a>
                  <ul>
                    {PLAN_FEATURES[plan.key].map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      <section className="section ground-surface" id="compare" aria-labelledby="compare-h" style={{ "--h": 2 } as React.CSSProperties}>
        <div className="wrap">
          <div className="section-head">
            <h2 id="compare-h">
              Compare plans and add-ons. <span className="muted">Each add-on is {ADDON_PRICE_TEXT} per company.</span>
            </h2>
          </div>
          <table className="nx-table">
            <caption className="sr-only">What each plan includes</caption>
            <thead>
              <tr>
                <th scope="col">Feature</th>
                {PLAN_KEYS.map((plan) => (
                  <th key={plan} scope="col">
                    {PLANS[plan].label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Assets included</th>
                {PLAN_KEYS.map((plan) => (
                  <td key={plan}>{limitLabel(PLANS[plan].assetCap, "Custom")}</td>
                ))}
              </tr>
              <tr>
                <th scope="row">Each extra asset, monthly</th>
                {PLAN_KEYS.map((plan) => {
                  const minor = assetOverageMinor(plan, "month");
                  return <td key={plan}>{minor !== null ? formatPriceMinor(minor) : plan === "enterprise" ? "Custom" : "Upgrade"}</td>;
                })}
              </tr>
              <tr>
                <th scope="row">Users</th>
                {PLAN_KEYS.map((plan) => (
                  <td key={plan}>{PLANS[plan].userCap === null ? "Unlimited" : PLANS[plan].userCap}</td>
                ))}
              </tr>
              {COMPARE_ENTITLEMENTS.map((entitlement) => (
                <tr key={entitlement}>
                  <th scope="row">{ENTITLEMENT_NAMES[entitlement] ?? ENTITLEMENT_LABELS[entitlement]}</th>
                  {PLAN_KEYS.map((plan) => (
                    <td key={plan}>{cellFor(plan, entitlement)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="t-small muted">
            Add-ons are sold on {listWords(ADDON_PLAN_LABELS)}; {listWords(ADDON_INCLUDED_LABELS)} include them. {PLANS.enterprise.label}: {PLANS.enterprise.summary.toLowerCase()}
          </p>
        </div>
      </section>

      <FaqSection title="Questions about pricing" lead="Trials, limits, add-ons, tax and cancelling." items={pricingFaq} />
    </KitShell>
  );
}

/* ---------------------------------- security ----------------------------------- */

export const securityFaq: Faq[] = [
  {
    q: "Can one company see another company's data?",
    a: "No. Every record belongs to one company, and every query loads the company from the signed-in user. Another company's record returns the same not-found as one that doesn't exist.",
  },
  { q: "How are passwords stored?", a: "As salted PBKDF2 hashes, scoped to one company. Passwords are 12 to 128 characters, and repeated failed sign-ins are slowed down." },
  {
    q: "Do you support two-step verification and passkeys?",
    a: "Yes. Anyone can turn on an authenticator app with ten recovery codes, or add a passkey, and can see and end their signed-in sessions.",
  },
  {
    q: "What if our single sign-on breaks?",
    a: "The company owner can enroll a break-glass recovery sign-in, a password plus an authenticator app, that works when Microsoft sign-in does not.",
  },
  {
    q: "How are AI features and MCP connections controlled?",
    a: "Every AI feature is off by default and uses your own Anthropic, OpenAI or Google Gemini key. External MCP clients (like ChatGPT or Claude) authenticate with OAuth 2.1 or scoped API keys, inherit the user's live role and location scope, and can be revoked anytime.",
  },
];

export function SecurityPage() {
  return (
    <KitShell current="security" close={{ title: "Send us your security questionnaire", line: `We answer it directly and say plainly where Nidus stands. ${CONTACT_EMAIL}` }}>
      <HeroTriptych
        title="Security for every Nidus company"
        lead="Each company is isolated, access starts at none, and the changes that matter leave an audit trail."
        label="Nidus sign-in for one company, a person's role and location scope, and a laptop's history"
        pieces={[SIGN_IN, ROLE_CARD, AUDIT]}
      />
      <SplitSection
        id="tenancy"
        title="Company isolation from the first query"
        lead="The company comes from the signed-in user, never from the request. A person belongs to one company, and the same email in two companies is two accounts."
        rows={[
          { name: "Address", value: "Its own subdomain and branding" },
          { name: "Other companies", value: "Their records are not found" },
        ]}
        visual={TENANT}
        label="Northfield's own Nidus at northfield.nidus.sh, with its logo and colours"
      />
      <SplitSection
        id="sign-in"
        surface
        title="Sign-in with email, passkeys or Entra"
        lead="Email and password for every company, with two-step verification or a passkey. Entra single sign-on is an add-on, with roles from security groups."
        rows={[
          { name: "Passwords", value: "12 to 128 characters, failures slowed" },
          { name: "Sessions", value: "See each device and end any of them" },
          { name: "Owner recovery", value: "Password and authenticator, break-glass" },
        ]}
        link={{ href: "/pricing", label: "See the single sign-on add-on" }}
        visual={SIGN_IN}
        visualSize="sm"
        label="The Northfield IT sign-in page with email, password and Continue with Microsoft"
      />
      <ListSection
        id="access"
        title="Access by role, deny by default"
        items={[
          { name: "Five roles", value: "Admin, Manager, Tech, Inventory and Viewer, each a fixed permission set." },
          { name: "Location scopes", value: "Out-of-scope records are hidden and out-of-scope changes refused—including in GUS, AI reviews and MCP." },
          { name: "Session and OAuth revocation", value: "A password change or admin reset ends sessions at once, and connected MCP apps can be revoked anytime." },
          { name: "Sealed write-only secrets", value: "Integration, webhook and AI keys are encrypted per company and can't be read back; screens show only the last four characters." },
        ]}
        visual={ROLES}
        label="Tomasz Wolny's role set to Tech, scoped to Austin"
      />
      <FaqSection title="Questions about security" lead="Isolation, passwords, two-step and recovery." items={securityFaq} icons={["microsoft-icon", "apple"]} />
    </KitShell>
  );
}

/* ------------------------------------ about ------------------------------------ */

export function AboutPage() {
  return (
    <KitShell current="about" close={{ title: "Track your first 50 assets free", line: "The Free plan is one person and 50 assets, with no end date." }}>
      <HeroCentred
        pill={{ href: "/contact", text: "Onboarding IT teams now", more: "Get in touch" }}
        title="About Nidus, IT software built by IT"
        lead="We have counted stockrooms at quarter end, chased unsigned laptop handoffs and reconciled three spreadsheets that disagreed. Nidus is the asset system we wanted."
        secondary={{ href: "/features", label: "See the features" }}
        window={DASHBOARD}
        bare
        label="The Nidus dashboard: 287 active assets, 154 assigned, 91 in stock, and what needs attention"
      />
      <SplitSection
        id="why"
        title="Asset software that respects the record"
        lead="Asset tools tend to be heavy procurement suites, or light trackers that can't say who has a laptop or why a count is off. Nidus is built around an IT team's day, from receiving stock to handing a laptop to a new hire."
        rows={[
          { name: "First", value: "Assets and inventory" },
          { name: "Next", value: "More IT work on the same record" },
        ]}
        visual={ONBOARD}
        visualSize="sm"
        label="A new company on Nidus: its subdomain, its owner's invite and 1,204 assets imported"
      />
      <ListSection
        id="principles"
        surface
        title="How we build the Nidus platform"
        items={[
          { name: "People in the loop", value: "Automation suggests. Someone with the right role decides." },
          { name: "Nothing silent", value: "Changes that matter leave an audit row with a before and after." },
          { name: "Field-ready", value: "Scanning, counts and labels work where IT works." },
          { name: "Your brand", value: "Every company gets its own subdomain and its own look." },
        ]}
        visual={AUDIT}
        label="The history of laptop LAP-1042, every change with who and when"
      />
    </KitShell>
  );
}

/* ----------------------------------- contact ----------------------------------- */

type ContactState = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "error"; message: string; field?: string };

const fieldIds: Record<string, string> = { name: "contact-name", email: "contact-email", company: "contact-company", teamSize: "contact-size", message: "contact-message" };

export function ContactPage() {
  const signupOpen = useSignupOpen();
  const action = useMainAction();
  const [state, setState] = useState<ContactState>({ kind: "idle" });
  const sending = state.kind === "sending";
  const fieldError = state.kind === "error" ? state.field : undefined;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const field = (name: string) => String(data.get(name) ?? "");
    setState({ kind: "sending" });
    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: field("name"),
          email: field("email"),
          company: field("company"),
          teamSize: field("size"),
          message: field("message"),
          ssoInterest: data.get("sso") === "on",
          website: field("website"),
        }),
      });
      const result = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; field?: string } | null;
      if (response.ok && result?.ok) {
        form.reset();
        setState({ kind: "sent" });
        return;
      }
      setState({ kind: "error", message: result?.message ?? "We could not send your message.", ...(result?.field ? { field: result.field } : {}) });
      const id = result?.field ? fieldIds[result.field] : undefined;
      if (id) document.getElementById(id)?.focus();
    } catch {
      setState({ kind: "error", message: "We could not reach Nidus. Check your connection and try again." });
    }
  }

  const invalid = (name: string) => (fieldError === name ? { "aria-invalid": true, "aria-describedby": "contact-error" } : {});

  return (
    <KitShell current="contact" close={{ title: "Track your first 50 assets free", line: "The Free plan is one person and 50 assets, with no end date." }}>
      <HeroSplit
        kicker="We reply within one business day"
        title="Contact Nidus about your IT team"
        lead={
          signupOpen
            ? "A walkthrough, Enterprise terms or a question about your setup: tell us about your environment and we reply by email. To start now, create your company yourself."
            : "Signup is by invitation while we onboard early teams. Tell us about your environment and we reply by email to set up your company's subdomain."
        }
        secondary={{ href: "#request", label: "Write to us" }}
        visual={ONBOARD}
        label="A new company on Nidus: its subdomain, its owner's invite and 1,204 assets imported"
      />
      <section className="section" id="request" aria-labelledby="request-h" style={{ "--hm": 2 } as React.CSSProperties}>
        <div className="wrap">
          <div className="grid grid--top">
            <div className="span-6">
              <h2 id="request-h">{signupOpen ? "Send the Nidus team a message" : "Request access to Nidus"}</h2>
              {state.kind === "sent" ? (
                <div className="stack-4" role="status">
                  <p className="t-lead">Your message is in. We reply by email within one business day.</p>
                  <button type="button" className="btn btn--secondary" onClick={() => setState({ kind: "idle" })}>
                    Send another message
                  </button>
                </div>
              ) : (
                <form className="nx-form" onSubmit={onSubmit} aria-busy={sending} noValidate={false}>
                  <div className="field">
                    <label htmlFor="contact-name">Your name</label>
                    <input id="contact-name" name="name" autoComplete="name" required maxLength={100} disabled={sending} {...invalid("name")} />
                  </div>
                  <div className="field">
                    <label htmlFor="contact-email">Work email</label>
                    <input id="contact-email" name="email" type="email" autoComplete="email" required maxLength={254} disabled={sending} {...invalid("email")} />
                  </div>
                  <div className="field">
                    <label htmlFor="contact-company">Company</label>
                    <input id="contact-company" name="company" autoComplete="organization" required maxLength={120} disabled={sending} {...invalid("company")} />
                  </div>
                  <div className="field">
                    <label htmlFor="contact-size">IT team size</label>
                    <input id="contact-size" name="size" inputMode="numeric" maxLength={20} disabled={sending} {...invalid("teamSize")} />
                  </div>
                  <div className="field field--full">
                    <label htmlFor="contact-message">What should Nidus handle for you?</label>
                    <textarea id="contact-message" name="message" rows={4} maxLength={4000} disabled={sending} {...invalid("message")} />
                  </div>
                  <label className="nx-check">
                    <input type="checkbox" name="sso" disabled={sending} />
                    <span>We are interested in the Microsoft Entra single sign-on add-on</span>
                  </label>
                  <div aria-hidden="true" className="nx-honeypot">
                    <label htmlFor="contact-website">Website</label>
                    <input id="contact-website" name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
                  </div>
                  {state.kind === "error" ? (
                    <p id="contact-error" className="field__error" role="alert">
                      {state.message}
                    </p>
                  ) : null}
                  <div className="btn-row">
                    <button className="btn btn--primary" type="submit" disabled={sending}>
                      {sending ? "Sending" : "Send the message"}
                    </button>
                  </div>
                  <p className="t-small muted">We use these details only to reply to you.</p>
                </form>
              )}
            </div>
            <div className="span-5 start-8 stack-4">
              <h3>What happens next</h3>
              <ul className="rows nx-items">
                <li>
                  <span className="rows__name">We reply</span>
                  <p>To learn about your team, your sites and your devices.</p>
                </li>
                <li>
                  <span className="rows__name">We create your company</span>
                  <p>With its own subdomain and your branding.</p>
                </li>
                <li>
                  <span className="rows__name">Your owner signs in</span>
                  <p>From an emailed invite link, choosing their own password.</p>
                </li>
              </ul>
              <a className="link" href={`mailto:${CONTACT_EMAIL}`}>
                Email the Nidus team
              </a>
              {signupOpen ? (
                <a className="link" href={action.href}>
                  {action.label}
                </a>
              ) : null}
            </div>
          </div>
        </div>
      </section>
    </KitShell>
  );
}
