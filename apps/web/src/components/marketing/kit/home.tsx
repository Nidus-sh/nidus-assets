import type React from "react";
import { formatPriceMinor, PLANS } from "@itam/shared";
import { InviteNote, KitShell, Raw, useMainAction } from "~/components/marketing/kit/shell";
import { homeFaq } from "~/components/marketing/kit/content";
import { ALERT_CARD as ALERTS_CARD, DASHBOARD as HERO_WINDOW, DYMO_LABEL as LABEL_CARD, HANDOFF as HANDOFF_CARD, INVENTORY, SCAN_BOX as SCAN_CARD, TENANT } from "~/components/marketing/kit/pieces";

/*
  type: software (IT asset and inventory SaaS)
  deal: hero centred, nav nav-mega, close close-word, footer footer-dark, rhythm surface-pairs,
        buttons arrow, mark: the client's own nest logo, ground sand, palette from the client's
        own ink and amber (start.mjs brand), type host (Host Grotesk + JetBrains Mono)
  effect: painterly-landscape in the hero window; card ground grain-gradient (stills)
  moments: iris-opens on #integrations (the surface band opens), counter-rolls on the pricing facts
*/




const HUB = JSON.stringify({
  layout: "hub",
  alt: "Nidus connects to Microsoft Intune, Entra ID, Google, Apple devices, Microsoft Teams and Excel files.",
  center: { label: "Nidus", icon: "nidus" },
  spokes: [
    { label: "Intune", icon: "microsoft-icon" },
    { label: "Entra ID", icon: "microsoft-icon" },
    { label: "Google", icon: "google-icon" },
    { label: "Jamf and Kandji", icon: "apple" },
    { label: "Teams", icon: "teams" },
    { label: "CSV and Excel", icon: "xlsx" },
  ],
});


export function MarketingHome() {
  const action = useMainAction();
  const plans = ["starter", "team", "business"] as const;
  return (
    <KitShell
      close={{
        title: "Track your first 50 assets free",
        line: action.open ? `${action.hint}. The Free plan stays free for one person.` : "The Free plan is one person and 50 assets, with no end date.",
      }}
    >
      <section className="hero hero--centred" aria-labelledby="hero-h">
        <div className="wrap">
          <div className="hero-text">
            <div className="hero__c">
              <a className="pill" href="/download">
                <span>Nidus for iPhone, iPad, Android, Mac, Windows and Linux</span>
                <span className="muted">Download the apps</span>
              </a>
              <h1 id="hero-h">
                Asset and inventory software for IT
              </h1>
              <p className="hero__lead">
                Scan a label, assign the laptop, count the stockroom. Nidus pulls devices from Intune and people from Entra.
                Free for one person and 50 assets.
              </p>
              <div className="btn-row">
                <a className="btn btn--primary" href={action.href}>
                  {action.label}
                </a>
                <a className="btn btn--secondary" href="/demo">
                  Try the live demo
                </a>
              </div>
              <InviteNote />
            </div>
            <Raw
              className="hero__window"
              role="img"
              aria-label="The Nidus dashboard as a laptop is assigned: the Assigned count goes from 154 to 155 and a signature is requested"
              html={HERO_WINDOW}
            />
          </div>
        </div>
      </section>

      <section className="section" id="ledger" aria-labelledby="ledger-h">
        <div className="wrap">
          <div className="grid">
            <h2 id="ledger-h" className="span-5">
              Inventory on one stock ledger
            </h2>
            <div className="span-6 start-7">
              <p className="t-lead">
                Receipts, transfers, issues and counts all post to one ledger with who did it. A count records the variance; stock
                changes only when someone approves the adjustment.
              </p>
              <a className="link" href="/features/asset-inventory">
                See asset and stock tracking
              </a>
            </div>
          </div>
          <div className="frame nx-frame nx-app-frame fill" role="img" aria-label="The Nidus Inventory page for Chicago HQ: USB-C cables and Ethernet adapters low, a backpack out of stock">
            <Raw className="stage nx-shot-stage" html={INVENTORY} />
          </div>
        </div>
      </section>

      <section className="section g2" id="features" aria-labelledby="features-h">
        <div className="wrap">
          <div className="group">
            <div className="section-head">
              <h2 id="features-h">
                Asset tracking for the stockroom floor. <span className="muted">Scan it, label it, hand it over, hear about it.</span>
              </h2>
            </div>
            <div className="grid">
              <a className="card card--row card--open span-6" href="/features/mobile-scanning">
                <h3>Finds any asset tag with a phone camera</h3>
                <p>QR, Code 128, EAN and six more formats. A scan looks a code up and never creates an asset on its own.</p>
                <div className="panel" data-fx="grain-gradient" data-fx-seed="21" data-fx-palette='{"bg":"#d9ccb7","surface":"#e9e0d2","ink":"#2a2622","accent":"#a8794a"}' data-fx-params='{"grainMotion":0,"speed":0}'>
                  <div className="stage stage--fade-b">
                    <Raw className="at-rise fit to-edge" style={{ "--fit-max": "400px", "--ax": "max(24px, 50% - 200px)", "--ay": "48px" }} html={SCAN_CARD} />
                  </div>
                </div>
              </a>
              <a className="card card--row card--open span-6" href="/features/mobile-scanning">
                <h3>Prints DYMO QR asset labels</h3>
                <p>Five LabelWriter sizes. With DYMO Connect it prints straight to the printer you picked last time.</p>
                <div className="panel" data-fx="grain-gradient" data-fx-seed="34" data-fx-palette='{"bg":"#c6d3df","surface":"#d6e0e9","ink":"#25303a","accent":"#3f6a92"}' data-fx-params='{"grainMotion":0,"speed":0}'>
                  <div className="stage">
                    <Raw className="at-rise fit" style={{ "--fit-max": "360px", "--ax": "max(24px, 50% - 180px)", "--ay": "64px", "--ay-sm": "40px" }} html={LABEL_CARD} />
                  </div>
                </div>
              </a>
            </div>
          </div>
          <div className="grid">
            <a className="card card--row card--open span-6" href="/features/custody-audit">
              <h3>Collects a signature at every asset handoff</h3>
              <p>Assign devices now or schedule future checkouts with your own receipt wording. People sign with a typed or drawn name.</p>
              <div className="panel" data-fx="grain-gradient" data-fx-seed="47" data-fx-palette='{"bg":"#cdd6c6","surface":"#dce3d6","ink":"#262d24","accent":"#6c8e63"}' data-fx-params='{"grainMotion":0,"speed":0}'>
                <div className="stage stage--fade-b">
                  <Raw className="at-rise fit" style={{ "--fit-max": "380px", "--ax": "max(24px, 50% - 190px)", "--ay": "calc(100% - 200px)", "--ay-sm": "calc(100% - 180px)" }} html={HANDOFF_CARD} />
                </div>
              </div>
            </a>
            <a className="card card--row card--open span-6" href="/features/reports-alerts">
              <h3>Sends inventory alerts to Teams and Slack</h3>
              <p>Alert rules fill an inbox in Nidus and post to Microsoft Teams, Slack, or email—with quiet hours and morning digests.</p>
              <div className="panel" data-fx="grain-gradient" data-fx-seed="58" data-fx-palette='{"bg":"#d9ccb7","surface":"#e9e0d2","ink":"#2a2622","accent":"#a8794a"}' data-fx-params='{"grainMotion":0,"speed":0}'>
                <div className="stage stage--fade-b">
                  <Raw className="at-rise fit" style={{ "--fit-max": "400px", "--ax": "max(24px, 50% - 200px)", "--ay": "calc(100% - 180px)", "--ay-sm": "calc(100% - 180px)" }} html={ALERTS_CARD} />
                </div>
              </div>
            </a>
          </div>
        </div>
      </section>

      <section className="section ground-surface" style={{ "--hm": 2 } as React.CSSProperties} id="integrations" data-moment="iris-opens" data-moment-opts='{"from": "base"}' aria-labelledby="int-h">
        <div className="wrap">
          <div className="grid">
            <div className="span-5">
              <h2 id="int-h">Devices from Intune, people from Entra</h2>
              <p className="t-lead">
                Managed devices and LAN scans land in one discovery queue, and a person approves each match before the catalog changes.
                Directory people sync every hour, with departments, managers, SaaS usage and leavers.
              </p>
              <ul className="rows">
                <li><span className="rows__name">Device sources</span><span className="rows__value">Intune, Jamf, Kandji, Google, LAN scanner</span></li>
                <li><span className="rows__name">Alerts</span><span className="rows__value">Inbox, email, Microsoft Teams, Slack</span></li>
                <li><span className="rows__name">AI and MCP</span><span className="rows__value">Optional GUS, BYO-key AI, ChatGPT and Claude</span></li>
              </ul>
              <a className="link" href="/features">
                See every integration
              </a>
            </div>
            <div className="frame frame--split frame--lit span-6 start-7">
              <div className="dg" data-diagram data-icon-base="/kit/icons/">
                <script type="application/json" dangerouslySetInnerHTML={{ __html: HUB }} />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="section ground-surface" style={{ "--hm": 2 } as React.CSSProperties} id="tenants" aria-labelledby="tenants-h">
        <div className="wrap">
          <div className="grid">
            <div className="span-5">
              <h2 id="tenants-h">Each company’s assets on its own subdomain</h2>
              <p className="t-lead">
                Northfield signs in at northfield.nidus.sh, with its own name, logo and colours. Catalogs, stock, people and settings stay inside
                that company, and a record from another company is not found.
              </p>
              <ul className="rows">
                <li><span className="rows__name">Sign-in</span><span className="rows__value">Email, two-step, passkeys</span></li>
                <li><span className="rows__name">Single sign-on</span><span className="rows__value">Entra, as an add-on</span></li>
                <li><span className="rows__name">Access</span><span className="rows__value">Five roles, location scopes</span></li>
              </ul>
              <a className="link" href="/security">
                Read how Nidus keeps companies apart
              </a>
            </div>
            <div className="frame frame--split nx-frame span-6 start-7" role="img" aria-label="Northfield's own Nidus at northfield.nidus.sh, in its teal branding">
              <Raw className="stage nx-shot-stage" html={TENANT} />
            </div>
          </div>
        </div>
      </section>

      <section className="section" style={{ "--hm": 2 } as React.CSSProperties} id="pricing" aria-labelledby="pricing-h">
        <div className="wrap">
          <div className="section-head">
            <h2 id="pricing-h">
              Pricing. <span className="muted">Free for one person and 50 assets; pay as the fleet grows.</span>
            </h2>
          </div>
          <div className="grid">
            {plans.map((key) => {
              const plan = PLANS[key];
              const featured = key === "team";
              return (
                <article key={key} className={`card card--plan m-nolift span-4${featured ? " is-featured" : ""}`}>
                  <h3>{plan.label} plan</h3>
                  <p>{plan.summary}</p>
                  <p className="price">
                    {formatPriceMinor(plan.monthlyMinor ?? 0)}
                    <span className="t-small muted"> / month</span>
                  </p>
                  {featured ? (
                    <a className="btn btn--primary" href={action.href}>
                      {action.label}
                    </a>
                  ) : (
                    <a className="btn btn--secondary" href="/pricing">
                      Compare plans
                    </a>
                  )}
                  <ul>
                    <li>Up to {plan.assetCap?.toLocaleString("en-US")} assets</li>
                    <li>{plan.userCap ? `${plan.userCap} people` : "Unlimited people"}</li>
                    <li>{plan.includesAllAddons ? "Every add-on included" : "Reports and your branding"}</li>
                  </ul>
                </article>
              );
            })}
          </div>
          <div className="nx-figures" data-moment="counter-rolls">
            <div><p className="t-stat">50</p><p className="t-small muted">assets on the Free plan</p></div>
            <div><p className="t-stat">9</p><p className="t-small muted">barcode formats the camera reads</p></div>
            <div><p className="t-stat">5</p><p className="t-small muted">roles, deny by default</p></div>
            <div><p className="t-stat">60</p><p className="t-small muted">minutes between directory syncs</p></div>
          </div>
        </div>
      </section>

      <section className="section" id="faq" aria-labelledby="faq-h">
        <div className="wrap">
          <div className="grid grid--top">
            <div className="span-5">
              <h2 id="faq-h">Questions</h2>
              <p className="t-lead">What IT teams ask before they move off the spreadsheet.</p>
              <a className="link" href="/contact">
                Ask us something else
              </a>
              <ul className="nx-icons" aria-label="Apps and file formats">
                <li><img className="ic ic-40 ic-ink" src="/kit/icons/apple.svg" alt="iPhone, iPad and Mac apps" width={33} height={40} /></li>
                <li><img className="ic ic-40" src="/kit/icons/microsoft-windows-icon.svg" alt="Windows app" width={40} height={40} /></li>
                <li><img className="ic ic-40" src="/kit/icons/xlsx.svg" alt="Excel export" width={40} height={40} /></li>
                <li><img className="ic ic-40" src="/kit/icons/pdf2.svg" alt="PDF reports" width={40} height={40} /></li>
                <li><img className="ic ic-40" src="/kit/icons/teams.svg" alt="Microsoft Teams alerts" width={40} height={37} /></li>
              </ul>
            </div>
            <div className="faq span-6 start-7">
              {homeFaq.map((item) => (
                <div className="faq__item" key={item.q}>
                  <h3>{item.q}</h3>
                  <p>{item.a}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </KitShell>
  );
}
