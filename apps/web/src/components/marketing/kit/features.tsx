import type { Faq } from "~/components/marketing/kit/content";
import {
  CardsSection,
  FaqSection,
  FEATURE_LINKS,
  HeroCentred,
  HeroCollage,
  HeroSplit,
  HeroTriptych,
  ListSection,
  SplitSection,
} from "~/components/marketing/kit/parts";
import {
  ALERT_CARD,
  ALERTS,
  ASSET_DETAIL,
  ASSET_LIST,
  COUNT_SHEET,
  CUSTODY_REPORT,
  DISCOVERY,
  DYMO_LABEL,
  EXPORTS,
  FORMATS,
  HANDOFF,
  IMPORT,
  LEDGER,
  PRINT_DIALOG,
  REPORT,
  RETURN,
  ROLES,
  SCAN_BOX,
  SCAN_PHONE,
  STOCK_NOTE,
  UNKNOWN,
} from "~/components/marketing/kit/pieces";
import { KitShell } from "~/components/marketing/kit/shell";

/*
  type: software. Heroes dealt per page (deal.mjs): features split, asset-inventory collage,
  mobile-scanning triptych, custody-audit centred, reports-alerts split. The rest as the home page:
  nav-mega, close-word, footer-dark, buttons arrow, the Nidus palette and Host Grotesk.
*/

const CLOSE = { title: "Track your first 50 assets free", line: "The Free plan is one person and 50 assets, with no end date." };

/* ---------------------------------- /features ---------------------------------- */

const featuresFaq: Faq[] = [
  {
    q: "Does Nidus track serialized devices and bulk stock?",
    a: "Yes. Devices are assets with a unique asset tag and optional serial numbers. Cables, adapters and spares are stock items with a balance at each location.",
  },
  {
    q: "Can Intune add assets on its own?",
    a: "No. They feed a discovery queue, and a person with permission approves a new asset or links the device to one you already have.",
  },
  {
    q: "Which roles are there?",
    a: "Admin, Manager, Tech, Inventory and Viewer. Access starts at none, and a location scope can limit anyone to one site.",
  },
  {
    q: "Is there a phone or desktop app?",
    a: "Yes. Nidus runs on iPhone and iPad (App Store), Android (Google Play beta or APK), and desktop for Mac, Windows (Microsoft Store or installer) and Linux Flatpak—with full feature parity, camera scanning, offline counts and manual LAN network scans.",
  },
  {
    q: "Are the AI features required?",
    a: "No. Nidus supplies no AI of its own. Every AI tool—GUS, invoice and contract PDF reading, photo reading, CSV mapping, SaaS savings, hardware refresh advice, ticket summaries, executive summaries, PO matching and project planning—stays off unless an admin adds the company's own Anthropic, OpenAI or Google Gemini key.",
  },
];

export function FeaturesPage() {
  return (
    <KitShell current="features" close={CLOSE}>
      <HeroSplit
        kicker="Web, iPhone, iPad, Android, Mac, Windows and Linux"
        title="Asset tracking features for IT teams"
        lead="Devices, spare stock, where it all lives and who has it, in one record. Every part works with the others, with roles and an audit trail underneath."
        secondary={{ href: "/security", label: "Read about security" }}
        visual={ASSET_LIST}
        label="The Nidus asset list for Chicago HQ, with each device's holder and status"
      />
      <CardsSection
        id="areas"
        title={
          <>
            Four parts of one asset record. <span className="muted">Each one feeds the next.</span>
          </>
        }
        cards={[
          { ...FEATURE_LINKS[0], title: "Tracks assets and stock", body: "Tagged devices and SKU balances, moved through one ledger.", visual: STOCK_NOTE },
          { ...FEATURE_LINKS[1], title: "Scans and prints asset labels", body: "Phone camera scanning and DYMO QR labels from the browser.", visual: DYMO_LABEL },
          { ...FEATURE_LINKS[2], title: "Records every asset handoff", body: "Assign to anyone in your directory and collect a signature.", visual: HANDOFF },
          { ...FEATURE_LINKS[3], title: "Reports on the whole fleet", body: "Six report families, exports and an alert inbox.", visual: ALERT_CARD },
        ]}
      />
      <SplitSection
        id="integrations"
        surface
        title="Integrations, LAN scanning and MCP"
        lead="An admin connects each tool for their company, and saved secrets can't be read back. Devices found by MDM or LAN scans wait in a queue for a person to approve."
        rows={[
          { name: "Microsoft Entra", value: "SSO, hourly people sync, SaaS discovery" },
          { name: "Device discovery", value: "Intune, Jamf, Kandji, Google, LAN scanner" },
          { name: "Alerts and warranties", value: "Teams, Slack, email; Dell, Lenovo, HP APIs" },
          { name: "API and MCP", value: "REST API, webhooks, SCIM, OAuth 2.1 MCP" },
        ]}
        link={{ href: "/pricing", label: "See which plans include them" }}
        visual={DISCOVERY}
        label="The Nidus discovery queue with devices from Intune waiting to be linked or approved"
      />
      <ListSection
        id="modules"
        title="Optional IT modules and bring-your-own AI"
        lead="Keep the workspace focused. Turn on operational modules and opt-in AI workflows only when your team needs them."
        items={[
          {
            name: "Procurement and kits",
            value: "Purchase orders with partial receiving, equipment kits, automatic warranty lookups and invoice-to-PO matching.",
          },
          {
            name: "Lifecycle and self-service",
            value: "Onboarding and offboarding checklists, scheduled checkouts, remote return tracking, asset buyouts and My equipment for staff.",
          },
          {
            name: "Licenses, contracts and ops",
            value: "Software seats, Entra SaaS overlap review, contracts with renewal alerts, repairs, loaner desk, projects, mileage and time.",
          },
          {
            name: "GUS and BYO-key AI",
            value: "Built-in GUS assistant with clarifying questions and approval-gated changes, plus opt-in AI readers and summaries with your own API key.",
          },
        ]}
        visual={ASSET_DETAIL}
        label="A Nidus asset record with custody, warranty, history and linked documents"
      />
      <SplitSection
        id="platform"
        surface
        title="Roles, location scopes and your own subdomain"
        lead="Each company signs in at its own address with its own logo and colours. A person sees only what their role and location scope allow."
        rows={[
          { name: "Roles", value: "Admin, Manager, Tech, Inventory, Viewer" },
          { name: "Scopes", value: "A site and every location under it" },
          { name: "Sign-in", value: "Email, two-step, passkeys, Entra" },
        ]}
        link={{ href: "/security", label: "Read about security" }}
        visual={ROLES}
        visualSize="sm"
        label="A person's role and location scope in Nidus, with their signed-in sessions"
      />
      <FaqSection title="Questions about features" lead="What IT teams ask first about the asset record." items={featuresFaq} icons={["microsoft-icon", "teams", "google-icon", "apple"]} />
    </KitShell>
  );
}

/* ------------------------------ asset & inventory ------------------------------ */

export const assetInventoryFaq: Faq[] = [
  {
    q: "Does Nidus track serialized devices and bulk stock?",
    a: "Yes. Devices are assets with a unique asset tag and optional serial numbers. Consumables and spares are stock items (SKUs) with a balance at each location.",
  },
  {
    q: "Can discovery tools create assets automatically?",
    a: "Not by default. Intune and the other device sources feed a discovery queue. A person with permission approves a new asset or links the device to an existing one.",
  },
  {
    q: "What happens to an asset we retire?",
    a: "Assets are archived, not deleted, by default. The history, custody and audit trail stay in place, and reports can include archived assets.",
  },
  {
    q: "Can we bring in our existing spreadsheet?",
    a: "Yes. Fill in a CSV template for assets or stock and upload it. A dry run lists every row it would create, update or reject, and the import commits only when every row is valid. Up to 500 rows a file.",
  },
  {
    q: "How does Nidus decide when stock is low?",
    a: "Each SKU can have its own reorder point; the rest use your company default. A daily alert lists items that are out or at their reorder point.",
  },
];

export function AssetInventoryPage() {
  return (
    <KitShell current="features" close={CLOSE}>
      <HeroCollage
        title="Asset and stock tracking for IT"
        lead="Tagged devices and spare stock across offices, rooms, shelves and bins. Every receipt, transfer and adjustment is on one ledger, so on-hand numbers mean something."
        proof="Imports from CSV, 500 rows a file, with a dry run first."
        secondary={{ href: "/features/mobile-scanning", label: "See scanning" }}
        main={ASSET_LIST}
        note={STOCK_NOTE}
        label="The Nidus asset list, with a transfer of USB-C cables to Austin confirmed beside it"
      />
      <ListSection
        id="assets"
        title="Assets with a tag, a holder and a history"
        items={[
          { name: "Asset tags and serials", value: "Unique QR tags (renaming keeps old labels working), multiple serials, typed custom fields and AI photo reading." },
          { name: "Orders, kits and warranties", value: "Receive from purchase orders, bundle equipment kits, and pull Dell, Lenovo and HP warranty dates automatically." },
          { name: "Nested locations and LAN scans", value: "Offices, rooms, shelves and bins, plus unmanaged LAN device discovery from Desktop, Mobile, CLI or Docker." },
          { name: "Invoices, ownership and buyouts", value: "Attach invoices and match lines to POs, track leased gear, and record wipe-verified disposals or staff buyouts." },
        ]}
        visual={DISCOVERY}
        label="Devices found by Intune, each waiting to be linked to an asset or approved"
      />
      <SplitSection
        id="stock"
        surface
        title="Stock on one movement ledger"
        lead="Receipts, issues, returns, transfers and adjustments write to the same ledger with an audit row. A move that would take a balance below zero is refused."
        rows={[
          { name: "Transfers", value: "Shipped, then confirmed on arrival" },
          { name: "Counts", value: "Variance recorded, not overwritten" },
          { name: "Reorder points", value: "Per SKU, with a daily alert" },
        ]}
        visual={LEDGER}
        label="The ledger of one USB-C cable SKU: issues, a transfer, a count and a receipt"
      />
      <SplitSection
        id="import"
        title="Asset import from CSV, all rows or none"
        lead="Upload any spreadsheet or start from a template. Optional AI column mapping cleans headers and flags duplicates, then a dry run checks every row before committing."
        rows={[
          { name: "Templates", value: "Assets and stock, with custom record fields" },
          { name: "Export center", value: "CSV, Excel and PDF in the background, kept 7 days" },
        ]}
        visual={IMPORT}
        label="A CSV import dry run in Nidus: 1,196 assets to create, 8 to update, no errors"
      />
      <FaqSection title="Questions about assets and stock" lead="Tags, retired devices, spreadsheets and reorder points." items={assetInventoryFaq} />
    </KitShell>
  );
}

/* -------------------------------- mobile & labels ------------------------------- */

export const mobileScanningFaq: Faq[] = [
  { q: "Which barcode types can Nidus scan?", a: "QR, Code 128, Code 39, EAN-13, EAN-8, UPC-A, UPC-E, Data Matrix and PDF417." },
  {
    q: "Which DYMO label sizes are supported?",
    a: "LabelWriter 30334, 30336, 30252, 30347 and the 30333 two-up label. With DYMO Connect installed, Nidus prints straight to the LabelWriter; otherwise through the browser print dialog.",
  },
  {
    q: "Is there a phone and desktop app?",
    a: "Yes. Get Nidus for iPhone and iPad from the App Store, Android via Google Play beta or APK, and desktop for Mac, Windows (Microsoft Store or installer) and Linux Flatpak. Every app shares the same live data.",
  },
  { q: "Can we use a handheld barcode scanner?", a: "Yes. USB and Bluetooth scanners that type into the page work in the Scan box, alongside the phone camera." },
];

export function MobileScanningPage() {
  return (
    <KitShell current="features" close={CLOSE}>
      <HeroTriptych
        title="Asset scanning and DYMO labels"
        lead="A phone becomes the scanner, counts run from the stockroom, and QR labels print to the LabelWriter you have. On iPhone, iPad and Android."
        label="Nidus on an iPhone finding laptop LAP-1042 from its QR label, a printed DYMO label and a stock count"
        pieces={[SCAN_PHONE, DYMO_LABEL, UNKNOWN]}
      />
      <CardsSection
        id="scanning"
        title={
          <>
            Asset scans look things up. <span className="muted">They never create anything.</span>
          </>
        }
        cards={[
          { title: "Reads nine barcode formats", body: "QR, Code 128, EAN, UPC and more, from the phone camera.", visual: FORMATS },
          { title: "Works with USB scanners", body: "Handheld scanners type straight into the Scan box. No pairing.", visual: SCAN_BOX },
          { title: "Keeps unknown codes aside", body: "A code that matches nothing stays unresolved for review.", visual: UNKNOWN },
        ]}
      />
      <SplitSection
        id="counts"
        surface
        title="Offline counts, on-device invoice reading and LAN scans"
        lead="Run stockroom counts without signal, read invoices on Apple hardware with Apple Intelligence, snap equipment labels for serials, or run a manual LAN scan from your phone or laptop."
        rows={[
          { name: "Offline counts", value: "Synced in batches; variances become discrepancies" },
          { name: "Local tools", value: "Manual LAN scans and Continuity Camera on Mac" },
        ]}
        visual={COUNT_SHEET}
        label="A count of Bin 1 in Nidus with one variance and one unknown code"
      />
      <SplitSection
        id="labels"
        title="DYMO QR labels in five LabelWriter sizes"
        lead="Print an asset tag, a SKU or a location label with its QR code and name. With DYMO Connect, Nidus remembers the printer for each label size and skips the print dialog."
        rows={[
          { name: "Sizes", value: "30334, 30336, 30252, 30347, 30333" },
          { name: "QR content", value: "The same code the scanner reads" },
        ]}
        visual={PRINT_DIALOG}
        visualSize="sm"
        label="The Nidus print dialog for a DYMO label, with the remembered LabelWriter"
      />
      <FaqSection title="Questions about scanning" lead="Formats, labels, the app and handheld scanners." items={mobileScanningFaq} icons={["apple"]} />
    </KitShell>
  );
}

/* -------------------------------- custody & audit ------------------------------- */

export const custodyAuditFaq: Faq[] = [
  {
    q: "How does someone acknowledge a device?",
    a: "The assignee accepts the handoff with a typed name or a drawn signature. Nidus stores it with a timestamp and the version of the acknowledgment text.",
  },
  { q: "Are people reminded about pending acknowledgments?", a: "Yes, at 24 hours and again at 72 hours, through the channels your company has set up." },
  {
    q: "Can we assign a device to someone without a login?",
    a: "Yes, with directory sync on. Anyone synced from Entra can hold assets and stock. If they sign in later, their devices move to their account and an acknowledgment opens.",
  },
  {
    q: "What does the audit trail cover?",
    a: "Catalog changes, custody, stock movements, discovery decisions, role mapping and admin settings, each with who, when, and the values before and after.",
  },
];

export function CustodyAuditPage() {
  return (
    <KitShell current="features" close={CLOSE}>
      <HeroCentred
        title="Asset custody with signed handoffs"
        lead="Assign hardware to people, collect a signature, confirm returns and keep a trail of every change. Reminders go out at 24 and 72 hours."
        secondary={{ href: "/security", label: "Read about security" }}
        window={ASSET_DETAIL}
        label="The Nidus page for laptop LAP-1042, assigned to Inés Varga with her acknowledgment pending"
      />
      <ListSection
        id="handoffs"
        title="Assignment, scheduled handoffs, receipts and returns"
        items={[
          { name: "Assign or schedule", value: "Hand over now or hold a device for a future start date, with Intune user suggestions and editable templates." },
          { name: "Sign and self-serve", value: "Collect typed or drawn signatures in-app or by emailed link, and let staff view holdings in My equipment." },
          { name: "Remote returns and buyouts", value: "Track offboarding return shipments, inspect gear back into stock, or issue a signed buyout receipt." },
          { name: "Reconcile", value: "Discrepancies from counts and transfers wait for review with a full before-and-after audit row." },
        ]}
        visual={RETURN}
        label="Returning phone PHN-0077 to the Austin IT Cage in Nidus"
      />
      <SplitSection
        id="evidence"
        surface
        title="A custody record you can hand to an auditor"
        lead="Nidus writes each change and its audit event together, so the record and its history can't drift apart. Archived assets keep their custody and history."
        rows={[
          { name: "Report", value: "Custody and acknowledgments, Excel or PDF" },
          { name: "Photos", value: "On assets and count lines, for condition" },
        ]}
        visual={CUSTODY_REPORT}
        label="The custody and acknowledgments report, with one handoff still unsigned"
      />
      <FaqSection title="Questions about custody" lead="Signatures, reminders, directory people and the audit trail." items={custodyAuditFaq} />
    </KitShell>
  );
}

/* -------------------------------- reports & alerts ------------------------------ */

export const reportsAlertsFaq: Faq[] = [
  {
    q: "Which reports are included?",
    a: "Asset inventory, custody and acknowledgments, stock balances, the discovery queue and a financial forecast. Each can be filtered, saved and exported.",
  },
  { q: "Where do alerts go?", a: "To each person's Nidus inbox, with an unread count in the sidebar, and—as you configure each rule—to email, Microsoft Teams and Slack." },
  {
    q: "Can we export raw data and schedule reports?",
    a: "Yes. The export center builds CSV, Excel and PDF files (plus month-end bundles with invoices) in the background, and admins can schedule recurring reports to run automatically.",
  },
  { q: "Can alerts wait until morning?", a: "Informational email, Teams and Slack alerts wait out quiet hours and roll into a daily digest. Urgent alerts still send." },
];

export function ReportsAlertsPage() {
  return (
    <KitShell current="features" close={CLOSE}>
      <HeroSplit
        kicker="Excel, CSV, PDF and scheduled reports"
        title="Asset reports and alerts for IT"
        lead="Reports for IT and finance, hardware refresh forecasts, scheduled month-end packets, and alert rules delivered to your inbox, email, Teams or Slack."
        secondary={{ href: "/features/asset-inventory", label: "See asset tracking" }}
        visual={REPORT}
        label="The Nidus financial forecast report: purchase cost, book value and monthly spend"
      />
      <ListSection
        id="reports"
        title="Reports, forecasts and executive summaries"
        items={[
          { name: "Inventory, custody and stock", value: "Every device, unsigned handoff, movement and balance by location." },
          { name: "Financials and month-end", value: "Depreciation, cost center budgets, buyout proceeds and monthly zip packets with invoices." },
          { name: "Hardware refresh and SaaS", value: "Category refresh policies, replacement priorities and Entra SaaS overlap savings." },
          { name: "Scheduled and AI summaries", value: "Recurring report deliveries plus opt-in AI monthly executive summaries reviewed before export." },
        ]}
        visual={EXPORTS}
        label="The Nidus export center with Excel and PDF files ready to download"
      />
      <SplitSection
        id="alerts"
        surface
        title="Alert rules in one inbox, Teams and Slack"
        lead="Warranties ending, contract renewals, overdue loaners, unsigned handoffs, discovery backlog, failed syncs and low stock—each one a rule you turn on."
        rows={[
          { name: "Inbox", value: "Unread counts in the sidebar" },
          { name: "Email, Teams and Slack", value: "Quiet hours, then a daily digest" },
        ]}
        visual={ALERTS}
        label="The Nidus alert inbox: warranties ending, low stock and an unsigned handoff"
      />
      <FaqSection title="Questions about reports" lead="Report families, alert channels, raw exports and quiet hours." items={reportsAlertsFaq} icons={["xlsx", "pdf2", "teams"]} />
    </KitShell>
  );
}
