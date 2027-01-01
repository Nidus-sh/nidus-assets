import { Link } from "@tanstack/react-router";
import { BookOpen, Bug, CreditCard, KeyRound, LifeBuoy, Mail, ShieldAlert, UserCog } from "lucide-react";
import type { ReactNode } from "react";
import { KitAppPage } from "~/components/marketing/kit/shell";
import { CheckList, Faq, FeatureCard, PageHero, Section } from "~/components/marketing/sections";
import { CONTACT_EMAIL } from "~/lib/seo";

/** Shown at the top of the privacy policy and terms. Change it whenever either text changes. */
export const LEGAL_UPDATED = "January 1, 2027";

const mail = (subject: string) => `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}`;

function MailLink({ subject, children }: { subject: string; children?: ReactNode }) {
  return (
    <a href={mail(subject)} className="font-medium text-primary underline-offset-4 hover:underline">
      {children ?? CONTACT_EMAIL}
    </a>
  );
}

function TextLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="font-medium text-primary underline-offset-4 hover:underline">
      {children}
    </Link>
  );
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} rel="noopener noreferrer" target="_blank" className="font-medium text-primary underline-offset-4 hover:underline">
      {children}
    </a>
  );
}

/* ----------------------------------- support ----------------------------------- */

export const helpFaq = [
  {
    q: "I forgot my password. How do I get back in?",
    a: "On your company's sign-in page, enter your email and choose Forgot password. We email a reset link that works once. If your company signs in with Microsoft, reset your password with Microsoft or your IT team instead.",
  },
  {
    q: "Which address do I sign in at?",
    a: "Each company has its own address, such as acme.nidus.sh. If you do not know yours, ask your company admin, or check an invite or password email from Nidus, which links to it.",
  },
  {
    q: "Can Nidus support add me to a company or change my role?",
    a: "No. Your company's owner and admins manage who has access and what each person can do. Ask them first; we can only make those changes at an owner's request.",
  },
  {
    q: "How do we cancel or change our plan?",
    a: "An owner or admin opens Administration → Billing. Change plan switches plans or add-ons straight away, and Manage billing opens the Stripe portal to cancel. You keep your plan until the end of the period you paid for, then move to the Free plan's limits. Nothing is deleted.",
  },
  {
    q: "How do I delete my account or my company's data?",
    a: "A person's account belongs to their company, so ask your company admin to remove you. To close a company and delete all of its data and files, the owner emails us from the owner's address. We confirm before anything is deleted, because it cannot be undone.",
  },
  {
    q: "How do I report a bug?",
    a: "Inside Nidus, open the menu with your name at the bottom of the sidebar and choose Report a bug. It sends the page you were on and any error codes you saw, and you can follow its status and our reply on the same page. If you cannot sign in, email us instead.",
  },
  {
    q: "Can we get a copy of our data?",
    a: "Yes. Admins can export assets, stock, people, and reports as CSV or Excel from the export center at any time. If you need something the export center does not cover, email us.",
  },
];

export function HelpPage() {
  return (
    <KitAppPage>
      <PageHero
        path="/help"
        eyebrow="Support"
        title="Get help with Nidus"
        lead={
          <>
            Most answers are in the user guide. When they are not, email{" "}
            <a href={mail("Nidus support")} className="font-medium text-foreground underline-offset-4 hover:underline">
              {CONTACT_EMAIL}
            </a>{" "}
            and a person who has run IT will reply, usually within one business day.
          </>
        }
      />

      <Section eyebrow="Start here" title="Where to go">
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          <FeatureCard icon={BookOpen} title="User guide" to="/doc" linkLabel="Open the guide">
            Step-by-step help for assets, stock, scanning, custody, reports, integrations, and administration.
          </FeatureCard>
          <FeatureCard icon={KeyRound} title="Signing in" to="/doc/account" linkLabel="Account help">
            Passwords, two-step verification, passkeys, and signing out of other devices.
          </FeatureCard>
          <FeatureCard icon={UserCog} title="Access and roles" to="/doc/roles" linkLabel="Roles and permissions">
            Your company's admins decide who can see and change what. Ask them about missing access first.
          </FeatureCard>
          <FeatureCard icon={CreditCard} title="Plans and billing" to="/doc/billing" linkLabel="Billing help">
            Plans, limits, add-ons, and payments. Link (Stripe) handles card, receipt, and charge questions.
          </FeatureCard>
          <FeatureCard icon={ShieldAlert} title="Report a security issue" to="/security" linkLabel="How we protect data">
            Email <MailLink subject="Security report" /> with the subject "Security report". We read these first.
          </FeatureCard>
          <FeatureCard icon={LifeBuoy} title="Privacy requests" to="/privacy" linkLabel="Privacy policy">
            Ask for a copy of your data, a correction, or deletion. See the privacy policy for how we handle it.
          </FeatureCard>
        </div>
      </Section>

      <Section muted eyebrow="Bug reports" title="Report a bug from inside Nidus">
        <div className="grid gap-10 lg:grid-cols-2">
          <div className="grid content-start gap-4 text-base leading-7 text-muted-foreground">
            <p>
              Signed in to Nidus, open the menu with your name at the bottom of the sidebar and choose <strong>Report a bug</strong>.
              Say what happened and, if you can, add a screenshot. Anyone in your company can send one, whatever their role.
            </p>
            <p>
              The report goes straight to the Nidus team. You can follow it on the same page: we mark it{" "}
              <strong>Investigating</strong>, then <strong>Fixed</strong> or <strong>Closed</strong>, and our reply shows under it.
              Your company's admins can see every report from your company.
            </p>
            <div>
              <Link
                to="/doc/$slug"
                params={{ slug: "account" }}
                hash="bug-reports"
                className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                <Bug aria-hidden className="size-4" /> How bug reports work
              </Link>
            </div>
          </div>
          <div className="rounded-2xl border bg-card p-6">
            <h3 className="text-base font-semibold tracking-tight">Sent with every report</h3>
            <CheckList
              className="mt-4"
              items={[
                <>
                  <strong>The page you were on</strong>, so we open the same screen
                </>,
                <>
                  <strong>Error codes you saw today</strong>, such as NX-6C3B0F2A. You can leave them out.
                </>,
                <>
                  <strong>Your browser and its version</strong>
                </>,
                <>
                  <strong>Your name, email, and company</strong>, so we can reply
                </>,
              ]}
            />
            <p className="mt-5 text-sm leading-6 text-muted-foreground">
              Locked out, or Nidus down for your whole company? Email us instead, so a person sees it right away.
            </p>
          </div>
        </div>
      </Section>

      <Section eyebrow="Contact" title="Email support">
        <div className="grid gap-10 lg:grid-cols-2">
          <div className="grid content-start gap-4 text-base leading-7 text-muted-foreground">
            <p>
              Write to <MailLink subject="Nidus support" />. We answer Monday to Friday, usually within one business day, and sooner
              when Nidus is down or a sign-in is blocked for your whole company.
            </p>
            <p>
              If you use Nidus at work, your company's admins can fix most access problems faster than we can. Owners and admins can
              contact us about anything.
            </p>
            <div>
              <a
                href={mail("Nidus support")}
                className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                <Mail aria-hidden className="size-4" /> Email support
              </a>
            </div>
          </div>
          <div className="rounded-2xl border bg-card p-6">
            <h3 className="text-base font-semibold tracking-tight">Include this and we can help faster</h3>
            <CheckList
              className="mt-4"
              items={[
                <>
                  <strong>Your company address</strong>, such as acme.nidus.sh
                </>,
                <>
                  <strong>The error code</strong> if you saw one. It looks like NX-6C3B0F2A and lets us find the exact request.
                </>,
                <>
                  <strong>What you were doing</strong> and what you expected to happen
                </>,
                <>
                  <strong>Where:</strong> your browser, or the Nidus app on iPhone, iPad, Android, Mac, Windows, or Linux and its version
                </>,
                <>
                  <strong>A screenshot</strong> if it helps show the problem
                </>,
              ]}
            />
            <p className="mt-5 text-sm leading-6 text-muted-foreground">
              Never send a password, recovery code, or API key. Nidus support will never ask for one.
            </p>
          </div>
        </div>
      </Section>

      <Section muted eyebrow="Questions" title="Common questions">
        <Faq items={helpFaq} />
      </Section>
    </KitAppPage>
  );
}

/* ------------------------------------ legal ------------------------------------ */

type LegalSection = { id: string; title: string; body: ReactNode };

function LegalDocument({
  path,
  eyebrow,
  title,
  lead,
  sections,
}: {
  path: string;
  eyebrow: string;
  title: string;
  lead: ReactNode;
  sections: LegalSection[];
}) {
  return (
    <KitAppPage>
      <PageHero path={path} eyebrow={eyebrow} title={title} lead={lead} />
      <div className="mx-auto grid max-w-6xl gap-10 px-4 pb-20 sm:px-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-14">
        <nav aria-label="On this page" className="lg:sticky lg:top-24 lg:self-start">
          <p className="text-sm text-muted-foreground">Last updated {LEGAL_UPDATED}</p>
          <ol className="mt-4 hidden gap-2 border-l pl-4 text-sm text-muted-foreground lg:grid">
            {sections.map((section, index) => (
              <li key={section.id}>
                <a href={`#${section.id}`} className="hover:text-foreground">
                  {index + 1}. {section.title}
                </a>
              </li>
            ))}
          </ol>
        </nav>
        <article className="grid max-w-3xl gap-12">
          {sections.map((section, index) => (
            <section key={section.id} id={section.id} className="scroll-mt-24">
              <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">
                {index + 1}. {section.title}
              </h2>
              <div className="mt-4 grid gap-4 text-base leading-7 text-muted-foreground [&_li]:pl-1 [&_strong]:font-medium [&_strong]:text-foreground [&_ul]:grid [&_ul]:list-disc [&_ul]:gap-2 [&_ul]:pl-5">
                {section.body}
              </div>
            </section>
          ))}
        </article>
      </div>
    </KitAppPage>
  );
}

/* ------------------------------------ privacy ----------------------------------- */

const subprocessors: [string, string, string][] = [
  ["Convex", "Database and backend that stores and processes workspace data", "United States"],
  ["Cloudflare", "Website hosting, delivery, and encrypted storage for photos, invoices, and logos (R2)", "Global network"],
  ["Resend", "Sending account emails: invites, password resets, receipts, alerts, and scheduled reports", "United States"],
  ["Stripe and Link", "Checkout, subscriptions, tax, and payment support; Link is the seller of record", "United States and worldwide"],
  ["PostHog", "Limited product analytics on the web app (see below)", "United States"],
  ["Apple", "Apple Maps driving distance for mileage, when a company uses it", "United States"],
];

const privacySections: LegalSection[] = [
  {
    id: "scope",
    title: "Who we are and what this covers",
    body: (
      <>
        <p>
          Nidus ("Nidus", "we", "us") runs nidus.sh, the company sites at their own subdomains (such as acme.nidus.sh), and the Nidus apps
          for iPhone, iPad, Android, Mac, Windows, and Linux. Together these are the "Service". This policy explains what personal information we handle, why,
          and the choices you have.
        </p>
        <p>
          Nidus is sold to organizations ("Customers"). Information a Customer and its people put into their company workspace, or sync
          into it from tools like Microsoft Entra, is <strong>Customer Data</strong>. For Customer Data, the Customer decides what is
          collected and why, and Nidus processes it on the Customer's behalf and under its instructions. If you use Nidus through your
          employer, your employer's own privacy notice also applies, and requests about that data are best sent to them first.
        </p>
        <p>
          For information about our own website visitors, people who contact us, and Customer billing and account contacts, Nidus
          decides how it is used and is responsible for it.
        </p>
      </>
    ),
  },
  {
    id: "collect",
    title: "Information we collect",
    body: (
      <>
        <p>
          <strong>Account information.</strong> Your name, work email, company, role, and sign-in details. Passwords are stored only as
          salted hashes. If you turn on two-step verification or add a passkey, we store what is needed to check them. For each signed-in
          session we keep the IP address, browser or device type, and times so you can see and end your sessions.
        </p>
        <p>
          <strong>Workspace content.</strong> What your company records in Nidus: assets, serial numbers, stock, locations, categories,
          invoices, photos, custody and handoff records, signed receipts (including the signer's name and signature), projects, tasks,
          costs, mileage trips, time entries, vehicles, approvals, alerts, and the audit trail of who changed what and when.
        </p>
        <p>
          <strong>Data from connected tools.</strong> When a company connects an integration, we receive what it provides:
        </p>
        <ul>
          <li>
            Microsoft Entra ID: directory people (name, email, job title, department, office, employee ID, manager, cost center, license and account status) and
            security groups, plus Microsoft sign-in for single sign-on.
          </li>
          <li>Microsoft Intune and Datto RMM: managed devices, their serial numbers, models, and assigned users.</li>
          <li>Freshdesk: tickets linked to assets.</li>
          <li>Microsoft Teams: the webhook a company sets up to receive alerts.</li>
        </ul>
        <p>
          <strong>The phone, tablet, and desktop apps.</strong> The app asks before using these, and you can turn each off in Settings:
        </p>
        <ul>
          <li>
            Camera, to scan asset tags, serial numbers, SKUs, and location labels, and to take photos you choose to attach. Scanning
            happens on the device; only the photos you attach are uploaded.
          </li>
          <li>Photo library, only for photos you pick to attach.</li>
          <li>
            Location, only while the app is in use, to fill in where a trip started or ended and to count distance while you track a trip.
            The route stays on your device; Nidus receives only the places and distance you save with the trip.
          </li>
          <li>
            Local network, only when you start a manual LAN network scan in the desktop or mobile app to find unmanaged devices on your
            network. Scanning runs locally on your device; only the devices you review and submit are uploaded to Nidus.
          </li>
        </ul>
        <p>
          <strong>Contact and support.</strong> When you use the contact form or email us: your name, email, company, team size, and
          message. We use your IP address briefly to limit abuse of the form.
        </p>
        <p>
          <strong>Demo feedback.</strong> If you leave feedback when you exit the public demo: the email you enter, your answers, and the
          page you left from. We use them only to improve Nidus and, if you'd like, to follow up.
        </p>
        <p>
          <strong>Billing.</strong> Payments are taken by Stripe through Link. We never see or store full card numbers. We receive the
          customer and subscription records we need to run your plan: plan, status, billing contact, and renewal dates.
        </p>
        <p>
          <strong>Product analytics.</strong> On the web app we may send a small set of events to PostHog: page views (the path only),
          signups, successful sign-ins and the method used, and when an asset or user is added. You are identified only by an internal
          Nidus ID, and your company only by its subdomain. We never send names, emails, asset details, or anything you type. Automatic
          click capture and session recording are off, the platform console is never tracked, and we honor your browser's Do Not Track
          setting. The native app sends no analytics.
        </p>
        <p>
          <strong>Error reports.</strong> When something fails, the app records an error code, the action that failed, and a short
          technical message, so we can fix it.
        </p>
      </>
    ),
  },
  {
    id: "use",
    title: "How we use information",
    body: (
      <>
        <ul>
          <li>To provide, secure, and support the Service, including sign-in, syncing, alerts, emails, and reports your company sets up.</li>
          <li>To keep accounts safe: slowing repeated failed sign-ins, ending sessions, and sending notices when security settings change.</li>
          <li>To bill Customers and manage plans, trials, and limits.</li>
          <li>To answer questions and requests, and to tell account owners about important changes to the Service.</li>
          <li>To understand, in aggregate, which features are used, and to find and fix errors.</li>
          <li>To meet legal obligations and enforce our terms.</li>
        </ul>
        <p>
          We do not sell personal information, we do not use it for advertising, and we do not share it for cross-context behavioral
          advertising. We do not use Customer Data to train AI models.
        </p>
        <p>
          Where the law requires a legal basis, we rely on performing our contract with the Customer, our legitimate interests in running
          and securing the Service, your consent where we ask for it (such as camera or location access), and legal obligations.
        </p>
      </>
    ),
  },
  {
    id: "ai",
    title: "AI features and connected AI assistants",
    body: (
      <>
        <p>
          Nidus supplies no AI of its own. Every AI feature is off by default and can be turned on separately in{" "}
          <strong>Administration → AI</strong> using your company’s own Anthropic, OpenAI, or Google Gemini API key. On compatible
          Macs, iPhones, and iPads, invoice reading can also run on the device with Apple Intelligence without sending the file to an
          external AI provider.
        </p>
        <ul>
          <li>
            <strong>Document, photo, and CSV readers.</strong> Invoice reading and contract PDF reading send the selected file (and
            active category names for invoices) to your AI provider so a person can review extracted details before saving. Equipment and
            label photo reading sends only the chosen photo and active asset category names. CSV import mapping sends only column headers,
            up to ten sample rows, and allowed target fields—never the full spreadsheet or existing inventory.
          </li>
          <li>
            <strong>GUS (the built-in assistant).</strong> GUS sends your message, recent chat turns, and the workspace records returned
            by read tools permitted under your live role, enabled modules, and location scope to your company’s AI provider so GUS can
            answer multi-step questions and ask clarifying questions. When an admin separately enables GUS actions, GUS can also stage
            before-and-after previews of day-to-day updates; nothing is applied until a person clicks Approve, and destructive deletes and
            security or billing changes are never available through GUS.
          </li>
          <li>
            <strong>Operational and financial analysis.</strong> SaaS overlap and savings reviews, hardware replacement recommendations,
            support ticket summaries, monthly executive summaries, invoice-to-PO matching, and IT project plan drafts each re-check your
            live permissions, enabled modules, and location scope before calling your AI provider. They send only the sanitized or
            aggregate summaries needed for the review—excluding employee names, emails, requester addresses, and raw serial numbers (with
            inline contact details redacted from ticket text). No records are modified, canceled, reserved, or assigned automatically.
          </li>
        </ul>
        <p>
          Companies that enable the API and MCP module can also connect third-party AI assistants, such as ChatGPT or Claude, through
          OAuth 2.1 or a company API key. When a signed-in person approves an OAuth connection, only the records returned by the tools
          they run under their role, location scope, and granted permissions are shared with that client. Admins and users can review
          or revoke connected apps at any time in <strong>Administration → API and webhooks</strong>.
        </p>
        <p>
          The company’s agreement with its AI provider or connected client governs those requests. Unless a company adds an AI key and
          turns on an AI feature, or connects an MCP client, nothing is sent to an AI provider.
        </p>
      </>
    ),
  },
  {
    id: "sharing",
    title: "How information is shared",
    body: (
      <>
        <p>
          <strong>Within your company.</strong> People in your company can see workspace content according to the roles and location
          scopes their admins set. Each company's data is isolated from every other company.
        </p>
        <p>
          <strong>Service providers.</strong> We use these providers to run Nidus. They process information only to provide their service
          to us, under contracts that protect it.
        </p>
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <thead className="bg-muted/50 text-foreground">
              <tr>
                <th className="px-4 py-2.5 font-medium">Provider</th>
                <th className="px-4 py-2.5 font-medium">Purpose</th>
                <th className="px-4 py-2.5 font-medium">Location</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {subprocessors.map(([name, purpose, where]) => (
                <tr key={name}>
                  <td className="px-4 py-2.5 font-medium text-foreground">{name}</td>
                  <td className="px-4 py-2.5">{purpose}</td>
                  <td className="px-4 py-2.5">{where}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          <strong>Integrations your company connects.</strong> Services your company chooses to connect—such as Microsoft (Entra ID,
          Intune, Teams), Jamf, Kandji, Google Workspace, Datto RMM, Slack, ticketing tools (Freshdesk, HaloPSA, ConnectWise, Autotask,
          Zendesk, Jira Service Management), manufacturer warranty APIs (Dell, Lenovo, HP), and AI providers (Anthropic, OpenAI, Google
          Gemini)—receive or provide data only when your company connects them, under your company's own agreements with them.
        </p>
        <p>
          <strong>Legal and safety.</strong> We may disclose information if the law requires it, to protect the rights, safety, or
          property of our users or others, or as part of a merger, acquisition, or sale of assets, in which case this policy continues to
          apply to the information transferred. We tell Customers about requests for their data where the law allows.
        </p>
      </>
    ),
  },
  {
    id: "cookies",
    title: "Cookies and local storage",
    body: (
      <>
        <p>We use a small number of cookies and browser storage, all for running the Service:</p>
        <ul>
          <li>A session cookie that keeps you signed in, shared across nidus.sh and your company's subdomain.</li>
          <li>A cookie that remembers which company you last signed in to.</li>
          <li>Browser storage for preferences such as theme and colors, and for offline counts and drafts on your device.</li>
          <li>PostHog storage for the limited analytics described above, only on the web app and only when analytics is enabled.</li>
        </ul>
        <p>We do not use advertising or cross-site tracking cookies.</p>
      </>
    ),
  },
  {
    id: "retention",
    title: "How long we keep information",
    body: (
      <>
        <ul>
          <li>Workspace content is kept while the Customer's account is open, until the Customer deletes it.</li>
          <li>Exports and generated reports are deleted automatically after 7 days.</li>
          <li>
            When a company is permanently deleted, its records, users, sessions, and stored files are deleted. Copies in backups expire on
            their normal schedule.
          </li>
          <li>Contact and support messages are kept as long as needed to answer them and keep a record of the conversation.</li>
          <li>Billing records are kept as long as tax and accounting law requires.</li>
        </ul>
      </>
    ),
  },
  {
    id: "security",
    title: "Security",
    body: (
      <p>
        Data travels over HTTPS. Uploaded photos, invoices, and logos are encrypted with AES-256 before they are stored. Access within a
        company is deny-by-default, integration keys cannot be read back once saved, and changes that matter are recorded in an audit
        trail. No system is perfectly secure; if we learn of a breach that affects your information, we will notify the affected Customers
        and people as the law requires. Read more on our <TextLink to="/security">security page</TextLink>.
      </p>
    ),
  },
  {
    id: "rights",
    title: "Your rights and choices",
    body: (
      <>
        <p>
          Depending on where you live, you may have the right to access, correct, delete, or receive a copy of your personal information,
          to object to or restrict some processing, and to withdraw consent. You can update your name, password, two-step verification,
          and passkeys yourself from your profile.
        </p>
        <p>
          For information in a company workspace, contact that company's admins, who control it. If you contact us instead, we will
          pass your request to the Customer and help them respond. For anything else, email <MailLink subject="Privacy request" />. We
          may need to confirm your identity first, and we will not treat you differently for using these rights.
        </p>
        <p>
          If you are in the European Economic Area, the United Kingdom, or Switzerland, you may also complain to your local data protection
          authority. California residents have the rights above under the CCPA; we do not sell or share personal information as that law
          defines it.
        </p>
      </>
    ),
  },
  {
    id: "transfers",
    title: "International transfers",
    body: (
      <p>
        Nidus and its main providers are based in the United States, so information may be processed there and in other countries where
        our providers operate. Where the law requires it, we rely on safeguards such as the European Commission's Standard Contractual
        Clauses for these transfers.
      </p>
    ),
  },
  {
    id: "children",
    title: "Children",
    body: (
      <p>
        Nidus is a business tool and is not directed to children under 16. We do not knowingly collect their personal information. If you
        believe a child has given us information, contact us and we will delete it.
      </p>
    ),
  },
  {
    id: "changes",
    title: "Changes to this policy",
    body: (
      <p>
        We may update this policy as Nidus changes. The date at the top shows the latest version. If a change is significant, we will tell
        account owners by email or in the app before it takes effect.
      </p>
    ),
  },
  {
    id: "contact",
    title: "Contact us",
    body: (
      <p>
        Questions or requests about privacy: <MailLink subject="Privacy question" />. For general help, see{" "}
        <TextLink to="/help">Support</TextLink>.
      </p>
    ),
  },
];

export function PrivacyPage() {
  return (
    <LegalDocument
      path="/privacy"
      eyebrow="Legal"
      title="Privacy policy"
      lead="What information Nidus handles, why, who helps us run the Service, and the choices you have. The short version: your company's data is your company's, we collect what the Service needs, and we never sell it."
      sections={privacySections}
    />
  );
}

/* ------------------------------------- terms ------------------------------------ */

const termsSections: LegalSection[] = [
  {
    id: "agreement",
    title: "Agreement",
    body: (
      <>
        <p>
          These Terms of Service ("Terms") are an agreement between Nidus ("Nidus", "we", "us") and the organization that signs up for or
          uses Nidus ("Customer", "you"). They cover nidus.sh, every company subdomain, and the Nidus apps for iPhone, iPad, Android, Mac, Windows, and Linux (the
          "Service").
        </p>
        <p>
          By creating a company, accepting an invite, or using the Service, you agree to these Terms. If you accept them for an
          organization, you confirm you have authority to bind it. If you use Nidus as a member of a Customer's company, you also agree to
          use it as these Terms and your company allow. A separate signed agreement with Nidus, such as an Enterprise contract, takes
          precedence where it conflicts with these Terms.
        </p>
      </>
    ),
  },
  {
    id: "service",
    title: "The Service",
    body: (
      <>
        <p>
          Nidus is a platform for IT teams to track assets and inventory, custody, and related work. Each Customer gets its own company
          workspace at its own subdomain. Some features are available only on certain plans or as add-ons, as described on our{" "}
          <TextLink to="/pricing">pricing page</TextLink>.
        </p>
        <p>
          Nidus is growing, and we change and improve it often. We may add, change, or remove features. If we remove a feature that is
          material to a paid plan, we will give reasonable notice. Features we mark as early access or preview are provided as they are and
          may change or end.
        </p>
      </>
    ),
  },
  {
    id: "accounts",
    title: "Accounts and company workspaces",
    body: (
      <ul>
        <li>
          The company owner and admins control the workspace: who has access, each person's role and location scope, integrations, and
          settings. The Customer is responsible for everything done under its accounts.
        </li>
        <li>Keep sign-in details secret, use accurate information, and tell us promptly at {CONTACT_EMAIL} about any unauthorized use.</li>
        <li>Each account is for one person. Do not share accounts.</li>
        <li>
          Your subdomain identifies your company. We may reclaim a subdomain that infringes someone's rights or impersonates another
          organization.
        </li>
      </ul>
    ),
  },
  {
    id: "acceptable-use",
    title: "Acceptable use",
    body: (
      <>
        <p>You will not, and will not let anyone else:</p>
        <ul>
          <li>Break the law, or infringe or misuse anyone's rights, including privacy rights, through the Service.</li>
          <li>Upload malware, or content that is unlawful, harassing, or that you do not have the right to share.</li>
          <li>
            Try to get into another company's workspace, test or bypass security without our written permission, or interfere with the
            Service or other Customers.
          </li>
          <li>Scrape, overload, or make automated requests beyond normal use of the apps.</li>
          <li>Copy, resell, or reverse engineer the Service, or use it to build a competing product.</li>
        </ul>
        <p>
          Found a security issue? Report it to <MailLink subject="Security report" />. We welcome good-faith reports.
        </p>
      </>
    ),
  },
  {
    id: "customer-data",
    title: "Your data",
    body: (
      <>
        <p>
          You own your Customer Data: everything your company puts into Nidus or syncs into it. You give Nidus permission to host, copy,
          process, and display it only as needed to provide, secure, and support the Service, and as described in our{" "}
          <TextLink to="/privacy">privacy policy</TextLink>. We do not sell it and we do not use it to train AI models.
        </p>
        <p>
          You are responsible for your Customer Data and for having the right to use it, including giving any notices and getting any
          consents your employees and others need. That includes directory data you sync, signed receipts, and mileage and time records
          your people log.
        </p>
        <p>
          You can export your data from the Service at any time. After your account ends, you have 30 days to ask us for an export, after
          which we may delete your Customer Data.
        </p>
      </>
    ),
  },
  {
    id: "third-party",
    title: "Integrations and AI providers",
    body: (
      <>
        <p>
          Nidus can connect to services you choose, such as Microsoft (Entra ID, Intune, Teams), Jamf, Kandji, Google Workspace, Datto
          RMM, Slack, ticketing tools (Freshdesk, HaloPSA, ConnectWise, Autotask, Zendesk, Jira Service Management), manufacturer
          warranty APIs (Dell, Lenovo, HP), Anthropic, OpenAI, and Google Gemini. Your use of those services is governed by your
          agreements with their providers. When you connect one, you authorize Nidus to exchange data with it on your behalf. We are not
          responsible for those services, their availability, or how they handle data.
        </p>
        <p>
          AI features use your own provider account and key. AI output can be wrong. Nidus shows it for a person to review before anything
          is saved, and you are responsible for what you confirm. When you connect an external AI assistant through MCP (via OAuth or an
          API key), it acts with the permissions and scopes granted to that connection, and you are responsible for actions run or
          confirmed through it.
        </p>
      </>
    ),
  },
  {
    id: "plans-billing",
    title: "Plans, payment, and cancellation",
    body: (
      <>
        <ul>
          <li>
            <strong>Plans and limits.</strong> Plans and add-ons, their prices, and their asset and user limits are shown on the pricing
            page and in Administration → Billing. Nidus never stops you adding, editing, or scanning assets because of a limit. On
            Starter, Team, and Business paid through the website, each active asset over the plan&apos;s allotment is charged at the price
            per extra asset shown on the pricing page, on the highest count in the billing period, with the next invoice. On Free and on
            plans bought through the App Store or Google Play the limit is soft and we may ask you to upgrade.
          </li>
          <li>
            <strong>Payment.</strong> Paid plans are sold through Link, Stripe's checkout service, which is the seller of record and
            handles payment, receipts, and payment support. Link's own terms apply to the purchase. Prices exclude tax; Link calculates and
            collects sales tax or VAT where it applies.
          </li>
          <li>
            <strong>Renewal.</strong> Subscriptions renew automatically each month or year until canceled. Plan changes take effect right
            away and are prorated on your next invoice.
          </li>
          <li>
            <strong>Cancellation.</strong> Cancel at any time from Manage billing. You keep your plan until the end of the period you paid
            for, then move to the Free plan's limits. Nothing is deleted when you cancel.
          </li>
          <li>
            <strong>Refunds.</strong> Fees already paid are non-refundable, except where the law requires otherwise or we agree in writing.
          </li>
          <li>
            <strong>Trials.</strong> A trial with no plan chosen moves to the Free plan's limits when it ends. We email the owner before
            it does.
          </li>
          <li>
            <strong>Price changes.</strong> We will give at least 30 days' notice before a price increase applies to your renewal.
          </li>
          <li>
            <strong>Late payment.</strong> If a payment fails, we and Link will remind you and retry. If it stays unpaid, we may move the
            company to the Free plan's limits.
          </li>
        </ul>
        <p>Enterprise pricing and terms are set by a separate agreement.</p>
      </>
    ),
  },
  {
    id: "ip",
    title: "Our property and feedback",
    body: (
      <p>
        Nidus, its software, design, and brand belong to us and our licensors. These Terms give you the right to use the Service while your
        account is in good standing, and no other rights. If you send us ideas or feedback, we may use them freely, without obligation to
        you.
      </p>
    ),
  },
  {
    id: "confidentiality",
    title: "Confidentiality and security",
    body: (
      <p>
        We keep your Customer Data confidential and protect it with reasonable technical and organizational measures, described on our{" "}
        <TextLink to="/security">security page</TextLink>. Our staff access a company's data only to provide support you ask for, to keep
        the Service secure and working, or where the law requires it.
      </p>
    ),
  },
  {
    id: "termination",
    title: "Suspension and termination",
    body: (
      <>
        <p>
          You can stop using the Service at any time. To close your company and delete its data, the owner can email us. We may suspend or
          end access if you materially breach these Terms and do not fix it within 15 days of notice, or right away if that is needed to
          stop harm to the Service, other Customers, or anyone else, or to comply with the law. Where we can, we will tell you first and
          give you a chance to export your data.
        </p>
        <p>
          Sections that by their nature should continue, including your data, ownership, disclaimers, limits of liability, and indemnity,
          survive the end of these Terms.
        </p>
      </>
    ),
  },
  {
    id: "disclaimers",
    title: "Disclaimers",
    body: (
      <p>
        We work hard to keep Nidus accurate, available, and secure, but the Service is provided "as is" and "as available". To the extent the
        law allows, we disclaim all warranties, express or implied, including merchantability, fitness for a particular purpose, and
        non-infringement. We do not promise that the Service will be uninterrupted or error-free, or that data from integrations,
        depreciation and budget figures, driving distances, or AI-read invoices will be complete or correct. Check figures before you rely
        on them for accounting, tax, or legal purposes.
      </p>
    ),
  },
  {
    id: "liability",
    title: "Limitation of liability",
    body: (
      <>
        <p>
          To the extent the law allows, neither party is liable for indirect, incidental, special, consequential, or punitive damages, or
          for lost profits, revenue, or data, even if told they were possible.
        </p>
        <p>
          To the extent the law allows, each party's total liability arising from these Terms or the Service is limited to the amount the
          Customer paid Nidus for the Service in the 12 months before the claim, or US $100 if that is greater. These limits do not apply
          to a party's indemnity obligations, a Customer's payment obligations, or liability that cannot be limited by law.
        </p>
      </>
    ),
  },
  {
    id: "indemnity",
    title: "Indemnity",
    body: (
      <p>
        You will defend and indemnify Nidus against third-party claims arising from your Customer Data or from your use of the Service in
        breach of these Terms or the law, and pay resulting damages and reasonable costs, provided we tell you promptly about the claim and
        let you control its defense.
      </p>
    ),
  },
  {
    id: "apple",
    title: "The Nidus app from Apple's App Store",
    body: (
      <>
        <p>If you get the Nidus app from Apple's App Store, these extra terms apply:</p>
        <ul>
          <li>These Terms are between you and Nidus, not Apple. Nidus, not Apple, is responsible for the app and its content.</li>
          <li>You may use the app on Apple devices you own or control, as Apple's Usage Rules allow.</li>
          <li>Apple has no obligation to provide maintenance or support for the app.</li>
          <li>
            If the app fails to meet a warranty that applies, you may tell Apple, and Apple will refund the app's purchase price, if any.
            Apple has no other warranty obligation for the app.
          </li>
          <li>
            Nidus, not Apple, is responsible for claims about the app, including product liability, legal or regulatory compliance,
            consumer protection, and intellectual property claims.
          </li>
          <li>You confirm you are not in a country under US embargo or on a US government list of prohibited or restricted parties.</li>
          <li>Apple and its subsidiaries are third-party beneficiaries of these Terms and may enforce them against you.</li>
        </ul>
      </>
    ),
  },
  {
    id: "general",
    title: "General",
    body: (
      <ul>
        <li>
          <strong>Changes to these Terms.</strong> We may update these Terms. We will give account owners at least 30 days' notice of a
          material change by email or in the app. Continuing to use the Service after a change takes effect means you accept it.
        </li>
        <li>
          <strong>Law and disputes.</strong> These Terms are governed by the laws of the United States and the state where Nidus is
          organized, without regard to conflict-of-law rules. The parties will first try to settle any dispute informally by email.
        </li>
        <li>
          <strong>Notices.</strong> We send notices to the company owner's email. Send notices to us at {CONTACT_EMAIL}.
        </li>
        <li>
          <strong>Other terms.</strong> You may not transfer these Terms without our consent, except with a merger or sale of your
          business. If part of these Terms cannot be enforced, the rest still applies. Not enforcing a term is not a waiver. Neither party
          is liable for delays caused by events beyond its reasonable control. These Terms, the privacy policy, and any signed order are the
          whole agreement about the Service.
        </li>
      </ul>
    ),
  },
  {
    id: "contact",
    title: "Contact",
    body: (
      <p>
        Questions about these Terms: <MailLink subject="Terms of Service" />. For help using Nidus, see{" "}
        <TextLink to="/help">Support</TextLink>. Apple's standard licensed application end user license agreement is available at{" "}
        <ExternalLink href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/">apple.com</ExternalLink>; where it
        conflicts with these Terms for the iOS app, these Terms apply.
      </p>
    ),
  },
];

export function TermsPage() {
  return (
    <LegalDocument
      path="/terms"
      eyebrow="Legal"
      title="Terms of Service"
      lead="The agreement between Nidus and the organizations that use it: what we provide, what we expect, how billing works, and what happens to your data."
      sections={termsSections}
    />
  );
}
