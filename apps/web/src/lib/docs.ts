/**
 * The Nidus user guide at nidus.sh/doc (#102). Pure data, no React or Vite
 * imports, so `seo.ts` can register every page for the sitemap and tests can
 * run under `node --test`.
 *
 * Text may use **bold** and `code`; `components/docs/doc-page.tsx` renders them.
 * Keep the copy to what the product does today, like the marketing pages.
 */

export { docPath, docSlugForAppPath, docsHref } from "./docs-links.ts";

export type DocBlock =
  | { kind: "p"; text: string }
  | { kind: "steps"; items: string[] }
  | { kind: "list"; items: string[] }
  | { kind: "note"; text: string }
  | { kind: "table"; head: string[]; rows: string[][] };

export type DocSection = { id: string; heading: string; blocks: DocBlock[] };

export type DocPage = {
  slug: string;
  title: string;
  /** Meta description and the lead under the title, roughly 120–160 characters. */
  summary: string;
  group: DocGroupKey;
  sections: DocSection[];
};

export const DOC_GROUPS = [
  { key: "start", label: "Getting started" },
  { key: "everyday", label: "Assets and stock" },
  { key: "data", label: "Integrations and data" },
  { key: "field", label: "Projects and field work" },
  { key: "admin", label: "Administration" },
] as const;

export type DocGroupKey = (typeof DOC_GROUPS)[number]["key"];

const p = (text: string): DocBlock => ({ kind: "p", text });
const steps = (...items: string[]): DocBlock => ({ kind: "steps", items });
const list = (...items: string[]): DocBlock => ({ kind: "list", items });
const note = (text: string): DocBlock => ({ kind: "note", text });

export const DOC_PAGES: readonly DocPage[] = [
  // ---------------------------------------------------------------- start
  {
    slug: "getting-started",
    group: "start",
    title: "Getting started",
    summary:
      "Sign in to your company's Nidus address, find your way around the dashboard, sidebar, and search, and learn what each part of the app is for.",
    sections: [
      {
        id: "your-address",
        heading: "Your company's address",
        blocks: [
          p(
            "Every company on Nidus has its own address, such as `acme.nidus.sh`. Your data, branding, and sign-in settings live there and nowhere else. If you are not sure of the address, ask your IT admin, or go to **nidus.sh**, choose **Sign in**, and enter your work email.",
          ),
        ],
      },
      {
        id: "start-a-company",
        heading: "Starting a new company",
        blocks: [
          p(
            "Go to **nidus.sh/start** and enter your company name, the subdomain you want (Nidus checks it is free as you type), your name, your work email, and a password. Then choose how to start:",
          ),
          list(
            "**14-day Business trial** (the default): every plan feature and add-on, no card. Before it ends, choose a plan on the Billing page, or the company moves to the Free plan's limits. Nothing is deleted.",
            "**Free**: one person and up to 50 assets, with no end date.",
            "**Pick a plan now**: Starter, Team, or Business, monthly or yearly. After you confirm your email you go straight to a secure checkout, and the plan shows on the Billing page once the payment goes through.",
          ),
          p(
            "Nidus emails you a link. Open it to create the company: you are signed in as its owner on your new address, and the dashboard shows a short **Get started** checklist (add a location, add an asset, invite a teammate). The subdomain is not reserved until you open the link, and the link works once and for 24 hours.",
          ),
          p(
            "In the Nidus app for iPhone, iPad, and Android, tap **Create a company** on the sign-in screen and fill in the same details. The app always starts the 14-day Business trial. Open the emailed link on the same device and the app signs you in; if the email is on another device, paste the link into the app instead.",
          ),
          note(
            "Everyone signs in with email and password to start. Microsoft Entra single sign-on can be set up later under **Administration → Entra**. If signup is closed, the page says so; use **Request access** on nidus.sh and we will set up your company.",
          ),
        ],
      },
      {
        id: "sign-in",
        heading: "Signing in",
        blocks: [
          p("Your company chooses how people sign in:"),
          list(
            "**Email and password** is the default. Your admin adds you and either emails you an invite link or gives you a first password, which you change when you first sign in.",
            "**Microsoft (Entra) sign-in** is available when your company has the SSO add-on. Choose **Continue with Microsoft** and use your work account. Your roles come from your Entra groups.",
          ),
          p(
            "Forgot your password? Choose **Forgot password** on the sign-in page and follow the emailed link. You can add two-step verification and passkeys from your profile; see [Your account](/doc/account).",
          ),
        ],
      },
      {
        id: "find-your-way",
        heading: "Finding your way around",
        blocks: [
          list(
            "**Sidebar**: every page you can open, grouped by area. You only see what your role allows and what your company has turned on, so two people can see different menus.",
            "**Dashboard**: your tasks (receipts to sign, assignments to confirm, tasks due), asset and stock numbers, and integration health. You can hide cards you don't need.",
            "**Search**: press **⌘K** (Mac) or **Ctrl+K** (Windows), or use the search box at the top of the sidebar, to jump to a page, an asset, a stock item, or a person.",
            "**Inbox**: alerts and notices for you, such as low stock or a failed sync. See [Inbox and alerts](/doc/alerts).",
            "**User menu** (bottom of the sidebar): your profile, the light or dark theme, **Help & docs**, installing the app, and sign out.",
          ),
          p("On a phone, the main pages sit in a tab bar at the bottom, and **More** opens the full menu."),
        ],
      },
      {
        id: "first-steps",
        heading: "A good first hour",
        blocks: [
          p("If you are setting Nidus up for your team, this order works well:"),
          steps(
            "Add your **locations** (offices, rooms, shelves) and **categories** (laptops, monitors, cables). See [Locations and categories](/doc/locations-categories).",
            "Bring in what you already have with a **CSV import**, or connect **Intune** or **Datto** and approve devices from Discovery. See [CSV import and export](/doc/import-export) and [Discovery](/doc/discovery).",
            "Add your people, or turn on the Entra directory sync. See [People and directory](/doc/people).",
            "Print **labels** and stick them on. See [Scanning and labels](/doc/scanning-labels).",
            "Invite your team and give each person a role. See [Roles and permissions](/doc/roles).",
          ),
        ],
      },
    ],
  },
  {
    slug: "account",
    group: "start",
    title: "Your account",
    summary:
      "Change your name and password, turn on two-step verification, add passkeys, pick your own colors and theme, report a bug, and sign out of Nidus on every device.",
    sections: [
      {
        id: "profile",
        heading: "Your profile",
        blocks: [
          p("Open the user menu at the bottom of the sidebar and choose **Profile**. From there you can:"),
          list(
            "Change your display name. If your company uses Microsoft sign-in, your name stays as you set it; **Use Microsoft name** goes back to the directory name.",
            "Change your password. Changing it signs you out everywhere else.",
            "Choose **My colors** to use your own primary and accent colors instead of the company's.",
          ),
        ],
      },
      {
        id: "two-step",
        heading: "Two-step verification and passkeys",
        blocks: [
          p(
            "Under **Two-step verification**, scan the QR code with an authenticator app (such as Microsoft Authenticator or 1Password) and enter the code to turn it on. Save the recovery codes it shows somewhere safe; each one gets you in once if you lose your phone.",
          ),
          p(
            "Under **Passkeys**, add a passkey to sign in with Face ID, Touch ID, Windows Hello, or a security key instead of typing a password.",
          ),
          note("If your company signs in with Microsoft, two-step verification is handled by your Microsoft account instead."),
        ],
      },
      {
        id: "bug-reports",
        heading: "Report a bug",
        blocks: [
          p(
            "Open the user menu and choose **Report a bug**. Give a short summary, say what happened and what you expected, and add a screenshot if it helps. Anyone signed in can send a report, whatever their role.",
          ),
          p(
            "Nidus fills in the page you were on and lists the error codes (such as NX-6C3B0F2A) you saw in the last day. Untick **Include the error codes you saw today** to leave them out. Your browser version is sent too.",
          ),
          p(
            "Your reports stay on the same page with their status: **Received**, **Investigating**, **Fixed**, or **Closed**, plus any reply from the Nidus team. Admins see every report from the company.",
          ),
          note("If you cannot sign in, or Nidus is down for everyone, email support instead."),
        ],
      },
      {
        id: "theme",
        heading: "Theme and sign out",
        blocks: [
          p(
            "The user menu has **Light**, **Dark**, and **System** themes. **Sign out** is at the bottom of the same menu.",
          ),
        ],
      },
    ],
  },
  {
    slug: "roles",
    group: "start",
    title: "Roles and permissions",
    summary:
      "What each Nidus role can do, how location scope limits someone to their own sites, and why parts of the menu can differ from one person to the next.",
    sections: [
      {
        id: "roles",
        heading: "The five roles",
        blocks: [
          p(
            "Access is deny-by-default: you can do only what your roles allow. An admin gives roles on **Administration → Users**, or maps them to Entra groups when the company uses Microsoft sign-in.",
          ),
          {
            kind: "table",
            head: ["Role", "What it is for"],
            rows: [
              ["Admin", "Everything, including users, sign-in, integrations, branding, features, and the audit log."],
              ["Manager", "Assets, custody, stock, discovery approval, reports, and approving mileage and time. Cannot change sign-in settings."],
              ["Tech", "Look up, create, edit, and assign assets; read stock; link support tickets; work on projects."],
              ["Inventory", "Receive, issue, transfer, and count stock. Reads assets."],
              ["Viewer", "Read-only access to assets, stock, people, support, and reports."],
            ],
          },
          p("Everyone can sign their own receipts and acknowledgments, and log their own mileage and time when those modules are on."),
        ],
      },
      {
        id: "location-scope",
        heading: "Location scope",
        blocks: [
          p(
            "An admin can limit a person to some locations on **Administration → Users → person → Locations**. They then see and change only the assets and stock in those locations and every location under them. With no locations ticked, they work everywhere.",
          ),
          list(
            "An asset with no location is outside every scope.",
            "Company-wide pages (Reports, Budgets, Exports, CSV import) are hidden for scoped people.",
            "Moving something into or out of a scoped site needs someone who is not scoped.",
            "Admins are never scoped.",
          ),
        ],
      },
      {
        id: "modules",
        heading: "Why my menu looks different",
        blocks: [
          p(
            "Your company turns optional modules on and off on **Administration → Features**. If a page such as Inventory, Projects, or Mileage is missing, either the module is off or your role does not include it. Ask your admin.",
          ),
        ],
      },
    ],
  },
  {
    slug: "apps",
    group: "start",
    title: "Phone, tablet, and desktop",
    summary:
      "Use Nidus on any device: install the web app, get the phone and tablet app for iPhone, iPad, and Android, or install the desktop app for Mac, Windows, and Linux.",
    sections: [
      {
        id: "install",
        heading: "Install the web app or get a native app",
        blocks: [
          p(
            "Nidus works in any modern browser and can be installed like an app. In Chrome or Edge, open the user menu and choose **Install app**. On an iPhone or iPad in Safari, tap **Share**, then **Add to Home Screen**. To install the native apps for iPhone, iPad, Android, Mac, Windows, or Linux, visit the [Download page](/download) or open **Get apps** from your user menu.",
          ),
        ],
      },
      {
        id: "ios",
        heading: "The phone and tablet app (iPhone, iPad, and Android)",
        blocks: [
          p("The native Nidus app signs in to the same company and shows the same data. It is built for work away from a desk:"),
          list(
            "Scan asset tags, SKUs, and location labels with the camera.",
            "Look up and assign assets, issue stock, collect signatures, and take photos.",
            "Log trips (by distance, odometer, or GPS) and time. Active GPS trips show a Live Activity on iPhone and an ongoing notification on Android. If you have no signal, trips and time are saved on the phone and sent later.",
            "On iPad, Android tablets, and foldables, a sidebar shows the list and the record side by side.",
          ),
          note("Platform and company administration stays on the web."),
        ],
      },
      {
        id: "desktop",
        heading: "The desktop app (Mac, Windows, and Linux)",
        blocks: [
          p("**Nidus for IT** is Nidus in its own window, with every page of the web app. It runs on Mac, Windows (Microsoft Store or x64 and ARM64 installers), and Linux (x64 and ARM64 Flatpak). It keeps you signed in, remembers where you were, and updates automatically—through the Microsoft Store on Store installs, or via the in-app **Update and restart** bar on Mac and direct Windows installs."),
          list(
            "**Read invoices on a Mac**: on a Mac with Apple Intelligence, **Read invoice** reads the file on the Mac itself, so no AI key is needed and the file isn't sent anywhere to be read.",
            "**Run manual LAN network scans**: from **Discovery** in the desktop (or mobile) app, scan your local subnet with ARP, mDNS, TCP, and SNMP and review discovered devices before submitting them.",
            "**Use your iPhone as the camera**: on **Scan**, a Mac picks your iPhone (Continuity Camera) when it is nearby, locked, and signed in to the same Apple Account. On any computer, choose another camera from the list next to **Stop camera**; your choice is remembered.",
            "**Install on Windows**: choose **Get it from Microsoft** for signed Microsoft Store packages with automatic updates, or use the direct x64/ARM64 installer.",
            "**Install on Linux**: download the `.flatpak` bundle for x64 or ARM64 and run `flatpak install <file>.flatpak` (or open it in your software center).",
          ),
          note("If you used the earlier Mac app, it updates to the new one by itself. Sign in once more after the update."),
        ],
      },
      {
        id: "get",
        heading: "Get the apps",
        blocks: [
          p(
            "Open the [Download page](/download) on nidus.sh, or open the user menu inside Nidus and choose **Get apps**. On iPhone or iPad, choose **Download on the App Store**. On Windows, choose **Get it from Microsoft** (Microsoft Store) when shown, or use the direct x64/ARM64 installer. Android (Google Play beta or APK), Mac, and Linux Flatpak (x64 and ARM64) downloads are on the same page, with the version and a SHA-256 checksum for each direct installer.",
          ),
          p("When the Android card shows **Google Play beta**, install the Android app through the closed beta:"),
          steps(
            "Select **1. Join beta group** on the Download or Get apps page and join the **Nidus Android Beta** Google Group with the same Google account you use in Google Play.",
            "Select **2. Opt in on Google Play** and choose **Become a tester**.",
            "Follow the Google Play download link on that page to install **Nidus** and receive automatic updates.",
          ),
          p(
            "To check a desktop or direct APK download, compare its checksum with the one on the page. On a Mac, run `shasum -a 256 <file>` in Terminal. On Windows, run `certutil -hashfile <file> SHA256` in PowerShell. On Linux, run `sha256sum <file>`.",
          ),
        ],
      },
    ],
  },

  // ---------------------------------------------------------------- everyday
  {
    slug: "assets",
    group: "everyday",
    title: "Assets",
    summary:
      "Add tagged devices with serials, costs, and custom fields, mark leased gear, change a tag without breaking old labels, add photos, move assets, and archive them.",
    sections: [
      {
        id: "what",
        heading: "What an asset is",
        blocks: [
          p(
            "An asset is one tracked thing with its own **asset tag**: a laptop, a monitor, a phone. Things you count by quantity, such as cables or toner, are stock instead; see [Inventory](/doc/inventory).",
          ),
          p(
            "The tag is unique in your company. Tags are stored in capitals, spaces become hyphens, and they may use letters, digits, and `. _ / -` up to 40 characters. Serial numbers are optional and an asset can have more than one.",
          ),
        ],
      },
      {
        id: "add",
        heading: "Adding an asset",
        blocks: [
          steps(
            "Go to **Assets** and choose **New asset**.",
            "Pick an **Assets and stock** inventory item to pull from, choose **New item** to add it to inventory first, or choose **Standalone asset** for one-off, fixed, or leased **Tagged assets**.",
            "Review the tag, name, category, location, and cost (pre-filled when pulling from inventory). Scanning a label fills in the tag.",
            "Add serials, purchase date, warranty, and any custom fields the category has.",
            "Save. When linked to an inventory item and the chosen location has stock on hand, 1 unit is pulled automatically. You can print its label straight away.",
          ),
          p(
            "To link an existing asset to an inventory SKU later (for example after buying out a leased item or fixing a standalone entry), open the asset and choose **Connect to inventory** in Details. You can link without changing stock on hand, add 1 unit to inventory, pull 1 unit from inventory, or mark a leased asset as Owned at the same time.",
          ),
          p(
            "To add many at once, use **Import CSV** on the Assets page. Devices from Intune or Datto come in through [Discovery](/doc/discovery).",
          ),
        ],
      },
      {
        id: "photo-read",
        heading: "Suggesting asset details from a photo (AI)",
        blocks: [
          p(
            "To suggest manufacturer, model, category, and serial numbers from a device or label photo, an admin turns on **Let people read equipment and label photos with AI** under **Administration → AI** and saves the company's Anthropic, OpenAI, or Google Gemini API key. This opt-in is separate from GUS, invoice reading, contract reading, and SaaS overlap review, and Nidus supplies no AI of its own.",
          ),
          steps(
            "On web, open **Assets → From photo** (or open **New asset** and use **Read from equipment or label photo (AI)**). On iPhone, iPad, or Android, open **New asset** and choose **Take equipment photo** or **Choose label photo**.",
            "Access checks your company, asset-creation permission, and location scope before uploading or sharing the photo with your AI provider. Location-scoped technicians choose an in-scope location first. Only the photo and your active asset category names go to the provider.",
            "Review every suggestion before saving. Clear suggestions can pre-fill empty untouched fields without overwriting anything you already typed. Uncertain fields are highlighted to verify, missing model names stay blank, and unreadable labels are flagged so you can retake the photo or enter details by hand.",
            "When a label contains multiple serial numbers (such as a Service Tag and Express Service Code, or a chassis serial and IMEI), pick which serials to include and choose the primary serial.",
            "Nidus checks every suggested or entered serial against existing equipment in your access scope before saving. If a match exists, open the existing asset to verify before confirming a new record, then save through the normal **New asset** flow. You can also attach the uploaded photo to the new asset.",
          ),
          note(
            "If the AI provider fails or is rate-limited, everything you typed stays intact, you can retry without re-uploading, and the uploaded photo can still attach when you save the asset manually.",
          ),
        ],
      },
      {
        id: "ownership",
        heading: "Owned and leased assets",
        blocks: [
          p(
            "Every asset has an **Ownership**: Owned, Leased, Rented, or Vendor-managed (gear your ISP or MSP owns, such as a modem or a managed switch). New assets are Owned. Set it when you add the asset or with **Edit**, or with the `ownership` column in a CSV import.",
          ),
          p(
            "Only owned assets depreciate. For the rest, the cost field reads **Buyout value**, the asset has no book value, and reports, the dashboard, budgets, and the month-end report leave it out of their totals. Filter the Assets list by ownership to see everything you lease.",
          ),
          p(
            "Keep the lease itself (lessor, dates, monthly cost, notice period) on a **Lease** contract in [Contracts](/doc/contracts) and add the assets it covers. The asset page then shows the lease and when it ends, and the dashboard shows your monthly lease spend. A leased asset with no lease linked says so on its page.",
          ),
          p(
            "When a lease is close to its decision date, the renewals alert names the assets still on it, for example *Copier lease (return or buy out PRN-1001, PRN-1002 and 4 more by 2027-03-01)*. When gear goes back, open it and choose **Return to lessor** under **Lease return**: say when, to whom, and how its data was wiped. The asset becomes Retired and drops off the lease alert. **Undo return** puts back its earlier status. This works without the Maintenance module and needs the permission to archive assets.",
          ),
        ],
      },
      {
        id: "edit",
        heading: "Editing and changing the tag",
        blocks: [
          p(
            "Open the asset and choose **Edit**. To change the tag, use the tag button on the asset page. The old tag is kept as an alias, so labels printed before still scan to the same asset, and no other asset can take it.",
          ),
          note("An assigned asset's catalog details are locked until it is returned. An archived asset must be restored before you change it."),
        ],
      },
      {
        id: "photos",
        heading: "Photos",
        blocks: [
          p(
            "On the asset page, use **Take photo** or **Choose from library**. Pick one photo as the preview. HEIC photos from iPhones are converted to JPEG so every browser can show them. **Remove photo** deletes one.",
          ),
        ],
      },
      {
        id: "move",
        heading: "Moving an asset",
        blocks: [
          p(
            "Use **Transfer** on the asset page to move it to another location. If you found it somewhere other than where Nidus expected, say where; Nidus records the difference as a discrepancy so it can be checked.",
          ),
        ],
      },
      {
        id: "bulk-saved-views",
        heading: "Filters, saved views, and bulk actions",
        blocks: [
          p(
            "Filter the **Assets** list by status, ownership, condition, category, location (including sub-locations), vendor (matching aliases), warranty status, and assignment. Save any combination as a personal **Saved view**, or share it with the whole company if you are an admin or company-wide editor.",
          ),
          p(
            "Select up to 100 assets at once to edit status, condition, location, category, cost center, or vendor in bulk, print a multi-label batch, launch a targeted self-audit campaign, or bulk archive. Assigned, loaned, or in-repair assets are safely skipped when an action would break custody or maintenance rules.",
          ),
        ],
      },
      {
        id: "relations-components-shipments",
        heading: "Relationships, components, and shipments",
        blocks: [
          p(
            "Open an asset's **Relations & parts** tab to link parent and child hardware (such as a rack, switch, and access points), power feeds, or dependencies. Nidus prevents loops in directional hierarchies, warns you about active downstream assets before taking infrastructure offline, and lets you transfer a parent and its direct children together.",
          ),
          p(
            "Track internal parts like RAM kits, NVMe drives, SFP+ optics, GPUs, and power supplies on **Components**. Installing a component into an asset reduces spare stock automatically; removing it returns the spare to available stock.",
          ),
          p(
            "Use **Shipments** to track outbound employee deployments, vendor RMA packages, and inbound returns with UPS, FedEx, USPS, DHL, or custom HTTPS tracking links.",
          ),
        ],
      },
      {
        id: "archive",
        heading: "Archive and delete",
        blocks: [
          p(
            "**Archive** takes an asset out of everyday lists and reports while keeping its history. **Restore** brings it back. An assigned asset must be returned first.",
          ),
          p(
            "**Delete permanently** removes the asset and its photos for good. It is off for most companies, because the platform keeps a soft-archive-only rule on by default. The audit trail keeps a record either way.",
          ),
        ],
      },
    ],
  },
  {
    slug: "custody",
    group: "everyday",
    title: "Assigning and returning",
    summary:
      "Hand an asset to someone, collect their signed acknowledgment, assign to directory people who have no account, and return devices to stock when they come back.",
    sections: [
      {
        id: "assign",
        heading: "Assigning an asset",
        blocks: [
          steps(
            "Open the asset and use the **Assign** form.",
            "Pick the person. The list includes people with a Nidus account and people from your directory who have no account (marked **No account**).",
            "Optionally tick **Email them a receipt to sign**, and pick a project if Projects is on.",
            "Confirm. The asset's status becomes **Assigned**.",
          ),
          p(
            "If Intune knows the device's primary user, Nidus suggests that person. Nothing is assigned until someone confirms it.",
          ),
        ],
      },
      {
        id: "assign-location",
        heading: "Assigning an asset to a location",
        blocks: [
          p(
            "Some things belong to a place rather than a person: a conference-room display, a front-desk printer, a kiosk. On the asset's **Assign** form, switch to **Location** and pick the place (in the app you can also scan its location label). The asset becomes **Assigned**, held by that location, and moves there if it was somewhere else.",
          ),
          p(
            "Nobody signs for a location, so no acknowledgment or receipt is sent. The assignment shows in the asset's history and on the location's page. Moving the asset later moves the assignment with it. **Return to stock** ends it as usual.",
          ),
        ],
      },
      {
        id: "schedule",
        heading: "Scheduling a future checkout",
        blocks: [
          p(
            "Prepare a handoff ahead of time—for example, a laptop for someone starting Monday—by choosing a future **Start date** on the asset's **Assign** form (for a person or a location), or by choosing **Schedule asset** on an onboarding checklist.",
          ),
          p(
            "While an asset is held, its status stays **In stock** with a **Held** badge, and nobody else can assign, archive, dispose of, or issue it in a kit. You can still edit its details or transfer it to a staging shelf.",
          ),
          p(
            "On the start date (in the company's time zone), Nidus assigns the asset automatically and sends any requested acknowledgment or staff receipt. Upcoming handoffs appear on the **Dashboard**, on onboarding checklists, and on the person's page. From the asset or checklist you can **Hand over now**, **Change date**, or **Cancel hold** at any time.",
          ),
        ],
      },
      {
        id: "acknowledgment",
        heading: "Acknowledgments",
        blocks: [
          p(
            "When the person has an account, they get an inbox item and an email asking them to acknowledge the handoff. They type their name (and can draw a signature) to sign. Until they sign, the asset shows the handoff as not complete. Declining does not return the asset.",
          ),
          p(
            "People without an account cannot sign in, so no acknowledgment is sent. Use a [staff receipt](/doc/receipts) to get their signature by email instead. If they later get an account, the unsigned handoffs move to them automatically.",
          ),
        ],
      },
      {
        id: "return",
        heading: "Returning an asset",
        blocks: [
          p(
            "Choose **Return to stock** on the asset page and pick where it is going. Optionally tick **Email check-in confirmation** to send the person a return email using your company's check-in template. The assignment stays in the asset's history. When someone leaves the company, offboarding them asks for their assets back without changing anything until they are returned.",
          ),
        ],
      },
    ],
  },
  {
    slug: "receipts",
    group: "everyday",
    title: "Staff receipts",
    summary:
      "Have someone sign for the equipment and stock they hold, in person on your device or from an emailed link. They get a signed PDF; you keep a tamper-evident record.",
    sections: [
      {
        id: "request",
        heading: "Requesting a receipt",
        blocks: [
          p("A receipt lists the assets a person holds, stock issued to them, or a device sold to them. Start one from:"),
          list(
            "The assign form (**Email them a receipt to sign**).",
            "A stock issue.",
            "A person's page (**Request receipt**).",
            "An asset's **Repairs** tab (**Sell asset** or **Send sale receipt** on a resold disposal).",
          ),
          p(
            "To hand someone several things at once, use **Check out** on their page. Pick unassigned assets in stock and stock on hand, then **Check out and send receipt**. Nidus assigns the assets, issues the stock, and sends one receipt covering all of it. Nothing is changed unless the whole cart goes through. Stock comes from the location you pick, and each line can't be more than that location holds.",
          ),
          p(
            "The person gets an email with a link they can sign from without signing in. The link works for 14 days. People with an account can also sign from **Receipts** or their dashboard.",
          ),
        ],
      },
      {
        id: "find",
        heading: "Finding a receipt",
        blocks: [
          p(
            "**Receipts** lists every receipt, newest first, for people who can see People. Search by the person's name or email, the receipt's reference (such as AB12-CD34), or an item's asset tag, serial, SKU or name, and filter by type (equipment or sale receipt) and status.",
          ),
          p(
            "In the phone and tablet app, open **Receipts** from Home, the sidebar, or the button at the top of **People**. **Mine** shows the receipts you were asked to sign.",
          ),
        ],
      },
      {
        id: "in-person",
        heading: "Signing in person",
        blocks: [
          p(
            "When the person is with you, they can sign on your device instead: a phone or tablet browser, a computer, or the Nidus app on phone, tablet, or desktop.",
          ),
          list(
            "In **Request receipt**, choose **Sign on this device**. In **Check out**, choose **Check out and sign here**. When you assign an asset, tick **Email them a receipt to sign** and then **They're here: sign it on this device instead**. In the app, open the person and tap **Sign a receipt on this device**, or turn on **Sign a receipt on this device now** when you assign.",
            "For a receipt that is already waiting, open it and choose **Sign on this device**.",
            "Hand them the device. They check the items, type their name, can draw a signature, and tick **I received every item**. They can also tap **Something is wrong** to decline.",
          ),
          p(
            "No signing link is emailed for a receipt made to sign in person. If they can't sign now, use **Email signing link** on the receipt. You are recorded as the witness and can't witness your own receipt.",
          ),
        ],
      },
      {
        id: "sign",
        heading: "Signing",
        blocks: [
          p(
            "The recipient checks the items, ticks **I received every item**, types their name, and can draw a signature. They can also decline with a reason. The person who asked gets an inbox item either way. Signing also completes each asset's handoff.",
          ),
          p(
            "However they sign, Nidus emails them a signed copy as a PDF: the items, the statement, their signature, how and when they signed, and the receipt's fingerprints. The receipt page shows whether it was sent; **Resend their copy** sends it again.",
          ),
          list(
            "**Print** on any receipt prints a clean copy: pending receipts print as a blank paper acceptance form with signature and date lines; signed receipts print with the signature drawing, timestamp, and SHA-256 fingerprints.",
            "**Download PDF** on a signed receipt saves the signed PDF. In the app it opens in Quick Look, where you can share, print, or save it to Files. The person can also download it from their emailed link while the link works. An expired link shows nothing from the receipt; ask IT to send it again.",
            "**Send a copy** emails the PDF to anyone: search your people and directory (their address on file is used) or type an address. IT and the person who signed can send copies. The receipt lists every copy sent, to whom, and by whom.",
          ),
          p(
            "Company admins can customize the wording of checkout, check-in, receipt request, signed receipt emails, and the printable acceptance form under **Administration → General → Templates** (or **Admin → Templates** on mobile). Receipts already created keep the wording they were issued with.",
          ),
          note("Do not forward the email: whoever holds the link can sign. This is a basic audit record, not a certified e-signature."),
        ],
      },
      {
        id: "changes",
        heading: "When items change",
        blocks: [
          p(
            "If an asset on a pending receipt is returned or reassigned, the receipt shows **Items changed**. **Reissue** sends a fresh receipt with what the person holds now. **Revoke** cancels it with a reason and keeps it on record. **Resend email** sends a new link and stops the old one. Admins can also delete a receipt for good.",
          ),
          p("Every receipt carries a content and signature hash, and the receipt page checks them each time it opens."),
        ],
      },
    ],
  },
  {
    slug: "inventory",
    group: "everyday",
    title: "Inventory",
    summary:
      "Track quantity stock by SKU and location: receive, issue, and transfer units, set reorder points and unit costs, and get a daily low-stock summary.",
    sections: [
      {
        id: "kits",
        heading: "Equipment kits",
        blocks: [
          p("With Staff receipts on, open **Inventory → Kits**. In the mobile app, open **Receipts → Kits**. Anyone who can move stock across all locations can create, edit and archive kits."),
          p("Choose **New kit** and give it a name. Add asset categories and quantities. Leave the model blank for any model, or enter the exact model from the asset record. Add stock by name or SKU and set the units per person. Each tagged asset and each stock line counts toward the 50-line receipt limit."),
          p("Choose **Check out** beside a kit, or **Check out kit** on a person’s page. Pick or scan a different free tag for each asset. Each stock item must come from one location with enough on hand. You need permission to issue every item."),
          p("Choose **Check out and sign here** or **Check out and send receipt**. The person gets one receipt. If a tag is taken or stock runs short, nothing is issued."),
        ],
      },
      {
        id: "items",
        heading: "Stock items",
        blocks: [
          p(
            "A stock item is something you count rather than tag one by one, identified by its **SKU**. Each location has its own on-hand number. Go to **Inventory** to see every item, its total, and whether it is low or out.",
          ),
        ],
      },
      {
        id: "moves",
        heading: "Receiving, issuing, and transferring",
        blocks: [
          list(
            "**Receive** adds units at a location.",
            "**Issue** takes units out, to a person if you like (people without an account count too) and to a project when Projects is on. You can ask the person to sign a receipt.",
            "**Transfer** moves units from one location to another. If the amount that arrives differs from what was sent, Nidus records a discrepancy.",
          ),
          p("Every move is written to the item's ledger with who did it and when. On-hand can never go below zero."),
        ],
      },
      {
        id: "as-assets",
        heading: "Issuing stock as assets",
        blocks: [
          p(
            "Some things you buy in bulk but track one by one once they are handed out, like laptops. Give their category the kind **Assets and stock**. When you issue the item to a person, **Create an asset for each unit** is on: each unit becomes an asset assigned to them, with its own tag and serial.",
          ),
          list(
            "Tags are suggested from the SKU (for example `LT-14-0001`). Change any of them or scan a label you already stuck on.",
            "To hand over an asset you already have, type or scan its tag or serial in a row. That asset is assigned instead of a new one; a serial you type for it is added to it. It must not be archived, retired, lost or already assigned.",
            "Add the serial: when Intune, Datto, Jamf, Kandji or Google reports a device with that serial, Discovery links it to the asset automatically.",
            "Up to 25 units at a time. A signed receipt, if you ask for one, lists the issue and every asset.",
            "You need permission to create and assign assets. The Inventory role issues stock but cannot issue it as assets.",
          ),
        ],
      },
      {
        id: "reorder",
        heading: "Reorder points and costs",
        blocks: [
          p(
            "An item is **low** when its total on hand is at or below its reorder point, and **out** at zero. Set the point on the item page (**Reorder at**); without one, the company default from **Administration → Alerts** applies (3 unless changed). A reorder point of 0 means the item is only ever flagged when out.",
          ),
          p("A **unit cost** on the item adds value columns to the stock report and receipts."),
          note("Everyone who can view stock gets one low-stock summary in their inbox each day."),
        ],
      },
      {
        id: "demand-forecast",
        heading: "Demand forecasting and replenishment POs",
        blocks: [
          p(
            "Open **Inventory → Demand forecast** (web or mobile) to review deterministic 30-, 90-, and 180-day burn velocity, historical PO lead times, incoming PO quantities, upcoming onboarding kit demand, days of cover, and projected stockout dates.",
          ),
          p(
            "Apply suggested reorder points with one click or select SKUs to draft a replenishment purchase order pre-filled with suggested quantities and vendors. An admin can optionally enable **Stock demand forecasting (AI)** under **Administration → AI** for plain-English burn-spike and dead-stock insights (zero PII is shared).",
          ),
        ],
      },
    ],
  },
  {
    slug: "scanning-labels",
    group: "everyday",
    title: "Scanning and labels",
    summary:
      "Scan asset tags, SKUs, and location labels with a camera or handheld scanner, and print QR labels on DYMO LabelWriter stock from the browser or DYMO Connect.",
    sections: [
      {
        id: "scan",
        heading: "Scanning",
        blocks: [
          p(
            "Open **Scan** and point the camera at a label, or type the code. A USB or Bluetooth handheld scanner that types the code works too. Nidus opens what it finds.",
          ),
          {
            kind: "table",
            head: ["Label holds", "Opens"],
            rows: [
              ["The asset tag, for example `LT-0142`", "That asset (old tags still work)"],
              ["`SKU:` and the SKU", "That stock item"],
              ["`LOC:` and the location code", "That location"],
            ],
          },
          p("QR codes, Code 128, Code 39, EAN, UPC, Data Matrix, and PDF417 are all read."),
        ],
      },
      {
        id: "print",
        heading: "Printing labels (DYMO, Zebra, Brother, and Avery)",
        blocks: [
          p(
            "Choose **Print label** on an asset, stock item, or location—or select multiple assets for batch printing. Nidus supports DYMO LabelWriter rolls (`30334`, `30336`, `30252`, `30347`, `30333`), Zebra thermal stocks (`2×1`, `2.25×1.25`, `4×2` with **Download ZPL** for direct ZPL-II printing), Brother QL (`DK-1201`, `DK-1209`), and Avery Letter sheets (`5160` 30-up and `5163` 10-up).",
          ),
          p(
            "Admins can customize the default stock, barcode format (**QR code**, **Code 128**, or **both**), printed fields (company name, tag, name, model, serial), and return-if-found footer under **Administration → Templates**.",
          ),
          p(
            "If **DYMO Connect** is running on your computer, Nidus can print straight to a LabelWriter. Otherwise the browser print dialog opens (set margins to **None** and scale to **100%**), or download `.zpl` for Zebra printers.",
          ),
        ],
      },
    ],
  },
  {
    slug: "counts",
    group: "everyday",
    title: "Counts and discrepancies",
    summary:
      "Count a shelf or a room by scanning, even with no signal, then review expected against counted, and approve stock adjustments or dismiss differences.",
    sections: [
      {
        id: "count",
        heading: "Running a count",
        blocks: [
          steps(
            "On **Inventory**, open the **Offline count** panel.",
            "Scan a location label (`LOC:`) to set where you are counting.",
            "Scan each item. Scan a SKU once per unit, or type a quantity. Scan asset tags to confirm assets are there.",
            "Choose **Sync count** when you are done. Counts are saved on the device until then, so you can count without a connection.",
          ),
          p("A count never changes on-hand by itself and never creates items. Unknown codes are kept for review."),
        ],
      },
      {
        id: "review",
        heading: "Reviewing discrepancies",
        blocks: [
          p(
            "Differences between expected and counted, unknown codes, and transfer mismatches appear as discrepancies. For a stock difference, **Adjust** sets on-hand to the counted number (it is refused if on-hand changed since the count). **Dismiss** closes it with no change. You can add photos to count lines after syncing.",
          ),
        ],
      },
      {
        id: "self-audits",
        heading: "Employee self-audit campaigns",
        blocks: [
          p(
            "Open **Self-audits** to ask assigned holders to verify they still have their equipment—for a whole company, a location, a category, or a selected list of assets. Employees can confirm or flag missing, damaged, returned, or transferred items either from **My equipment** or from a one-time no-login email link.",
          ),
          p(
            "Confirmations stamp each asset's last-audited timestamp. Flagged items automatically open a `self_audit` discrepancy and notify IT asset editors, and overdue campaigns trigger the `audit_overdue` alert rule.",
          ),
        ],
      },
    ],
  },
  {
    slug: "locations-categories",
    group: "everyday",
    title: "Locations and categories",
    summary:
      "Build your location tree of sites, rooms, shelves, and bins, and set up asset and stock categories with their own custom fields and depreciation life.",
    sections: [
      {
        id: "locations",
        heading: "Locations",
        blocks: [
          p(
            "Locations nest: a site holds rooms, a room holds shelves, a shelf holds bins. Give each a short **code** for its `LOC:` label. Open a location to see everything in it and below it, and print its label.",
          ),
          p(
            "A location's page lists the **assets** and the **stock** on hand there and in every location under it. Choose **Add assets** to pick one or more assets by tag, serial, or name and move them in. Each one is recorded as a transfer and keeps its holder. Choose **Add stock** to receive new units there, or to move units in from another location that has them. The phone, tablet, and desktop apps have the same lists and actions on a location.",
          ),
          p(
            "Give a site its street **address**. The address opens in Maps, and trips to that location use it to work out the driving distance.",
          ),
        ],
      },
      {
        id: "categories",
        heading: "Categories and custom fields",
        blocks: [
          p(
            "Categories group assets and stock (Laptops, Monitors, Cables). Each category can add **custom fields**, such as RAM or screen size, which then appear on its assets and as `field:` columns in CSV import and export. A category can also set its own depreciation life. Open a category to change its name, description, or **Used for** (Asset, Stock, or Both), add or remove custom fields, or **Delete category**. Deleting hides the category and its fields; move or archive its assets and stock items first, because a category that still has them cannot be deleted.",
          ),
          p(
            "Admins can open **Categories → Custom fields by record type** to add fields for licenses, contracts, stock items, locations, categories, asset models, user accounts, and directory people. Open a record to edit its fields. Required fields are checked when you save the field set. User accounts and directory profiles have separate values.",
          ),
          p(
            "On an asset with a model name, **Shared model fields** apply to every asset in the same category with the same make and model, ignoring case. The model appears in reports after its first save. Stock-only categories can define additional fields for inventory. For categories used by both assets and stock, category fields apply to the tagged assets.",
          ),
          p(
            "Expand **Custom fields** below a list or open **Reports → Custom field report**. Export a page, edit the field columns, then import up to 100 rows at a time. Keep the IDs and headers unchanged. Blank cells clear optional values. To change stock category fields, select the category first or use the stock import template.",
          ),
        ],
      },
      {
        id: "templates",
        heading: "Category templates",
        blocks: [
          p(
            "On **Categories**, choose **From a template** to start a category with the fields that kind of equipment needs. There are built-in templates for servers, switches, firewalls, access points, storage, UPSs, printers and copiers, laptops, phones, meeting-room gear, cameras, and more, each with fields such as hostname, IP address, MAC address, firmware, rack and U position, or end of support. Pick one, check the name, and choose **Create category**. When an admin applies it, the category also gets the template's depreciation life.",
          ),
          p(
            "If you already have a category with that name, Nidus offers to add only the missing fields to it and leaves everything else alone. Applying copies the template: changing or deleting the template later never changes your categories.",
          ),
          p(
            "Make your own with **New template**, or open a category and choose **Save as template**. Built-in templates can be copied and edited with **Copy and edit**. **Download** saves a template as a file, and **Import file** adds one, so you can reuse a setup in another company.",
          ),
        ],
      },
    ],
  },
  {
    slug: "vendors",
    group: "everyday",
    title: "Vendors",
    summary:
      "Keep manufacturers, resellers, software providers, repair depots, and recyclers in one directory with contacts, RMA policies, aliases, and spend roll-ups.",
    sections: [
      {
        id: "directory",
        heading: "Vendor directory",
        blocks: [
          p(
            "**Vendors** keeps every hardware maker, reseller, software vendor, repair depot, carrier, and recycler in one place. Store account numbers, payment terms, rep and support contacts, support portals, and RMA portal instructions.",
          ),
          p(
            "Anyone with asset or stock read access can view vendors. People who can edit assets or stock across all locations can add, edit, archive, and import vendors.",
          ),
        ],
      },
      {
        id: "aliases-and-import",
        heading: "Importing existing names and aliases",
        blocks: [
          p(
            "Already have vendor names typed across assets, purchase orders, invoices, contracts, licenses, repairs, or disposals? Choose **Import from records** on **Vendors** to turn those names into vendor records in one step, or attach variants (such as **Dell depot** or **Dell Inc.**) as **Alternate names (aliases)** on an existing vendor so older records roll up cleanly.",
          ),
        ],
      },
      {
        id: "spend-and-records",
        heading: "Spend summary and linked records",
        blocks: [
          p(
            "Open any vendor to see its linked assets, RMAs, purchase orders, invoices, contracts, software licenses, repairs, and disposals. Spend totals stay separated by currency without converting currencies, and each tab follows your enabled modules and location scope.",
          ),
        ],
      },
    ],
  },
  {
    slug: "people",
    group: "everyday",
    title: "People and directory",
    summary:
      "See who holds what, sync your Microsoft Entra directory every hour, assign to people who never sign in, and offboard people when they leave.",
    sections: [
      {
        id: "people",
        heading: "People",
        blocks: [
          p(
            "**People** lists everyone in your company: people with a Nidus account and people from your directory. Open someone to see the assets they hold, the stock issued to them, their receipts, and their custody history.",
          ),
        ],
      },
      {
        id: "directory",
        heading: "Directory sync",
        blocks: [
          p(
            "With Microsoft Entra connected, Nidus reads your directory every hour, including names, emails, departments, and managers. Directory people do not get an account; they can still hold assets and sign receipts by email. By default, people with no Microsoft license are hidden from the unfiltered list; a search by name or email always finds them.",
          ),
        ],
      },
      {
        id: "offboarding",
        heading: "Offboarding",
        blocks: [
          p(
            "**Start offboarding** on a person's page flags every asset they hold for return. Nothing is returned or archived until IT returns each one; mark them **Offboarded** when they are done.",
          ),
        ],
      },
    ],
  },

  // ---------------------------------------------------------------- data
  {
    slug: "onboarding",
    group: "data",
    title: "Onboarding and offboarding",
    summary:
      "Checklists for people joining and leaving your company, started by Microsoft directory sync, with asset collection and license clean-up built in.",
    sections: [
      {
        id: "templates",
        heading: "Templates",
        blocks: [
          p(
            "An admin turns on **Onboarding and offboarding** in **Administration → Features**. On **Onboarding**, people who can edit people create templates: a name and one step per line. Mark one template of each kind **Start automatically from directory sync**.",
          ),
          p("Choose an **Equipment kit** in an onboarding template, or use **Add kit** on an open checklist. Use **Check out kit** on the task to issue it to that person. On mobile, open the person, tap **Check out kit** and choose the kit under **Onboarding**. Checkout completes the task and links the receipt. Signing can happen later."),
          p("Use **Upcoming handoffs → Schedule asset** on an open onboarding checklist to hold an in-stock device for the new hire's start date. Any asset scheduled for that person from an asset page also appears on their onboarding checklist."),
        ],
      },
      {
        id: "automatic",
        heading: "What starts automatically",
        blocks: [
          list(
            "When directory sync sees someone disabled or removed, it starts an offboarding checklist from the auto-start offboarding template.",
            "When someone new appears after your first full sync, it starts an onboarding checklist from the auto-start onboarding template. The first import never starts checklists.",
            "A person never has two open checklists of the same kind. You can also start one by hand with **Start checklist**.",
          ),
        ],
      },
      {
        id: "offboarding",
        heading: "Offboarding tasks that track themselves",
        blocks: [
          p(
            "Every offboarding checklist starts with **Collect every asset they hold**, which lists what the person still has and ticks itself when nothing is left; **Give them a return receipt**, which ticks itself once you choose **Issue return receipt** (it lists what they handed back, is emailed to their directory address and can be printed); and, with Software licenses on, **Free their license seats**, with a button that frees them all. Mark the checklist **Done** when every task is ticked, or **Cancel** it.",
          ),
        ],
      },
      {
        id: "remote-returns",
        heading: "Get equipment back by mail",
        blocks: [
          p(
            "Open the offboarding checklist and choose **Request return** beside each device. On mobile, open the person's directory page while the checklist is open. You need permission to edit people and access to the device's location.",
          ),
          list(
            "Enter your shipping destination and the return due date. If you already have a label, paste its HTTPS link. Use an email address the person can still access, or leave it blank to send instructions yourself. Saving or editing a request emails the details when an address is present.",
            "Choose **Mark shipped** and enter the tracking number. The requester and checklist owner get weekly overdue reminders in their inbox until receipt. The person returning the device gets overdue emails only until you record shipment or receipt.",
            "When the device arrives, choose **Receive** and confirm check-in. You need permission to assign assets. This puts the device back in stock at its current location. You can also return it from the asset page to choose another location.",
            "The collection task ticks itself after the last device comes back. Choose **Mark inspected** after checking the device. Issue the return receipt separately before closing the checklist.",
          ),
        ],
      },
    ],
  },
  {
    slug: "discovery",
    group: "data",
    title: "Device and SaaS discovery",
    summary:
      "Review devices from Intune, Datto, Jamf, Kandji, Google Workspace, or your own LAN network scanners. Discover SaaS apps in Microsoft Entra and match them to software licenses.",
    sections: [
      {
        id: "how",
        heading: "How Discovery works",
        blocks: [
          p(
            "Once connected on **Administration → Integrations**, each source syncs every hour (Jamf Pro computers and mobile devices, Kandji devices, Google Workspace Chromebooks). Jamf, Kandji and Google Workspace come with the Datto add-on. Each device lands in the **Discovery** queue, and nothing becomes a new asset until someone with approval rights confirms it. When manufacturer warranty lookup (Dell, Lenovo or HP) is turned on, discovered devices with a matching maker and serial automatically fill in their warranty end date and coverage.",
          ),
          list(
            "A device whose serial matches exactly one asset is linked to it automatically on sync, even if its name, make or model differ. A make or model the asset is missing is filled in from the device.",
            "A new device can be approved as a new asset, named and tagged after its device name.",
            "Two matches, no serial, or a field that disagrees stays in the queue for a person to decide.",
            "**Ignore** hides a device you don't track.",
          ),
        ],
      },
      {
        id: "network-scanning",
        heading: "Network scanning for unmanaged devices",
        blocks: [
          p(
            "Find gear that no MDM manages — printers, switches, access points, firewalls, IP cameras, UPS units, NAS appliances, VoIP phones, and IoT devices — by running the small Nidus network scanner inside your LAN.",
          ),
          list(
            "Open **Administration → Integrations → Device discovery → Network scanner**, turn it on, and click **Add scanner** for each office or VLAN. Copy the one-time `nscan_…` token.",
            "Run the scanner with Node 22+ or Docker (`--network host`). It discovers devices via **ARP**, **mDNS**, and **SNMP v1/v2c** (Printer-MIB, Entity-MIB, MIB-2) and pushes batches to `POST /api/v1/discovery/network`.",
            "For on-demand scans without deploying a standalone scanner, open **Discovery** in **Nidus for Mac, Windows and Linux** and click **Scan this network** (full ARP, mDNS, and SNMP), or tap **Scan Wi-Fi network** in the **Nidus phone/tablet app** (mDNS, SNMP, and TCP; mobile OSes restrict access to the system ARP table, so non-SNMP devices may not report a MAC address). Manual scans let you preview devices before uploading and never mark devices from dedicated scanners absent.",
            "Devices land in the same **Discovery** queue with IP address, MAC address, device type, and discovery method. Approving a new device automatically copies its IP, MAC, and scanner site location onto the asset.",
            "Each scanner tracks its own missing devices independently, so multi-office scanners never mark another site's equipment absent.",
          ),
        ],
      },
      {
        id: "saas-discovery",
        heading: "Discover SaaS apps with Microsoft Entra",
        blocks: [
          p(
            "Open **Discovery → SaaS apps** on the web or phone. An admin can enable daily sync or sync now. Use the company’s Entra SSO app. Grant admin consent for the Microsoft Graph **application** permissions `Directory.Read.All` and `AuditLog.Read.All`. Reading sign-in logs requires Entra ID P1 or P2. People sync is independent.",
          ),
          p(
            "The Users column counts each person once per app if they signed in successfully in the last 30 days. Last sign-in is the most recent success in that window. OAuth grants show delegated consent and whether it covers the whole company. Consent alone does not count as use.",
          ),
          p(
            "With approval rights and access to all locations, choose **Review**. Link an active software license, mark the app **Unapproved**, or return it to **Needs review**. Unapproved records your decision in Nidus and leaves Microsoft access unchanged. Turn on **Software licenses** for license matching.",
          ),
          p(
            "A failed sync keeps the last complete list. Turning off SaaS discovery removes synced activity and keeps your review decisions and license links for the same directory.",
          ),
          p(
            "With **Software licenses** turned on, choose **Overlap & savings** to compare linked apps, assigned seats, sign-in evidence, renewal dates, and license costs (see [Overlapping SaaS and savings](/doc/licenses#saas-savings)).",
          ),
        ],
      },
      {
        id: "ai-governance",
        heading: "Shadow AI discovery and AI Governance Register",
        blocks: [
          p(
            "Open **AI Governance** to scan synced Microsoft Entra SaaS apps for known GenAI, coding, meeting, and automation tools or register AI tools manually. Nidus scores OAuth permission risks deterministically (flagging tenant-wide `Mail`, `Files`, and `Directory` scopes without a verified DPA) and tracks approval status, allowed data classification, DPA, and zero-data-retention status.",
          ),
          p(
            "Export the full register to CSV for SOC 2, ISO 27001, or EU AI Act audits. An admin can optionally enable **Shadow AI & OAuth scope risk review (AI)** under **Administration → AI** for plain-English risk summaries and overlap notes (no employee names or emails are sent).",
          ),
        ],
      },
      {
        id: "absent",
        heading: "Devices that disappear",
        blocks: [
          p(
            "If a linked device stops appearing in Intune or Datto, Nidus flags the asset as missing from the source. It never retires or deletes the asset for you.",
          ),
          p("From a linked asset you can jump to the device in Intune, or open Datto RMM and Datto Web Remote. Datto serial numbers, makes and models come from each device's audit, so Datto devices match existing assets by serial."),
        ],
      },
    ],
  },
  {
    slug: "support",
    group: "data",
    title: "Support tickets",
    summary:
      "Connect Freshdesk, HaloPSA, ConnectWise, Autotask, Zendesk, or Jira Service Management to link tickets to assets and review repeat repairs.",
    sections: [
      {
        id: "providers",
        heading: "Supported ticketing systems",
        blocks: [
          p(
            "Connect one or more ticketing systems on **Administration → Integrations**. Each connector syncs new tickets hourly, links tickets by recognized asset tag, and never creates an asset automatically. Secrets are write-only; use **Test connection** and **Sync new tickets** to verify a connector after saving.",
          ),
          {
            kind: "table",
            head: ["Provider", "Credentials on Administration → Integrations"],
            rows: [
              ["Freshdesk", "Domain (`acme.freshdesk.com`), API key, webhook secret, optional asset tag custom field."],
              ["HaloPSA", "HaloPSA URL, API application Client ID and Client secret (`read:tickets`, `edit:tickets`), optional tenant, ticket type ID, asset tag field, and webhook secret."],
              ["ConnectWise", "ConnectWise PSA URL, Company ID, Public and Private API keys, Developer Client ID, optional service board, asset tag custom field, and webhook secret."],
              ["Autotask", "Autotask zone URL, API user username, API secret, API tracking identifier, optional account ID, queue ID, asset tag UDF, and webhook secret."],
              ["Zendesk", "Subdomain, agent email, API token, optional asset tag custom field ID, and webhook secret."],
              ["Jira Service Management", "Atlassian site URL, account email, Atlassian API token, optional project key, issue type, asset tag custom field ID, and webhook secret."],
            ],
          },
        ],
      },
      {
        id: "linking",
        heading: "Opening and linking tickets",
        blocks: [
          list(
            "**Automatic matching**: new tickets that name an asset tag in their subject or configured asset tag field link to that asset automatically.",
            "**Open from an asset**: on an asset's **Support** tab, choose **New ticket** to create a ticket directly in a connected provider (or open the provider portal with asset details copied) and link it immediately.",
            "**Link by hand**: on **Support** or an asset's **Support** tab, pick the provider and enter a ticket number, Jira issue key, or ticket URL. When the provider is connected, Nidus fetches the live subject and status.",
            "**Projects and self-service**: link tickets from any provider on a project's **Linked records** tab. Staff can also open a linked support ticket from **My equipment → Report problem**.",
          ),
        ],
      },
      {
        id: "sidebar",
        heading: "Webhooks and sidebar apps",
        blocks: [
          p(
            "When a webhook secret is saved, **Administration → Integrations** shows a **Webhook URL** (for instant ticket intake with `Authorization: Bearer <webhook secret>`) and a **Sidebar endpoint** with a separate **Sidebar token**.",
          ),
          p(
            "Use the **Sidebar token** in a helpdesk sidebar app, custom tab, pod, or Forge panel — never the webhook secret. The sidebar endpoint looks up linked assets by `?assetTag=` or `?ticketId=` and links tickets, cannot create tickets, and rotates whenever you change the webhook secret.",
          ),
        ],
      },
      {
        id: "reviews",
        heading: "Replacement reviews",
        blocks: [
          p(
            "An asset with five qualifying hardware tickets in 90 days across any connected provider opens a reliability review on **Support**, so you can decide whether to repair or replace it.",
          ),
        ],
      },
      {
        id: "ai-summaries",
        heading: "Ticket summaries and recurring hardware problems (AI)",
        blocks: [
          p(
            "To summarize an asset's support history or surface recurring hardware issues by model and by location, an admin turns on **Let people summarize support tickets and recurring hardware issues with AI** under **Administration → AI** with the company's Anthropic, OpenAI, or Google Gemini API key. This opt-in is separate from other AI features, and Nidus supplies no AI of its own.",
          ),
          list(
            "**Single-asset summary**: open an asset's **Support** tab and choose **Summarize with AI** to condense its linked tickets over the selected period (30, 90, 180, or 365 days, or all recorded history).",
            "**Recurring problems by model and location**: open **Support → AI summary** (or **Support → Ticket summary & recurring hardware (AI)** in the mobile app) to aggregate linked tickets across your accessible locations and highlight hardware patterns grouped by model and by location.",
            "**Grounded counts and clear separation**: ticket counts, qualifying counts, affected asset counts, and date ranges are calculated directly from Nidus records. Every finding links back to its supporting tickets and assets, and separates **Observed from tickets** from **Suggested possible causes (unverified)**.",
            "**Privacy and access**: summaries respect the **Support tickets** module, support and asset permissions, and each user's location scope. Requester emails, raw ticket payloads, attachments, employee names, and serial numbers are never sent to the AI provider, and inline emails, phone numbers, and URLs are redacted before sending.",
            "**Sparse histories and provider failures**: sparse ticket histories are flagged explicitly rather than stretched into false patterns. If an AI provider fails, deterministic counts, model/location rollups, finding review statuses, and **Investigation notes (manual)** remain intact and you can retry at any time.",
          ),
        ],
      },
    ],
  },
  {
    slug: "invoices",
    group: "data",
    title: "Invoices",
    summary:
      "Upload purchase invoices, link them to assets and stock, record amounts and vendors, and have AI (your own key, or Apple Intelligence on a device) read the details.",
    sections: [
      {
        id: "purchase-orders",
        heading: "Purchase orders and deliveries",
        blocks: [
          p(
            "On web or mobile, open **Invoices → Purchase orders → New order**. Enter a unique order number, vendor, cost center, expected date and currency. For each line, choose an existing stock item or enter an asset category and model, then add the quantity and unit cost. Saving records the order in Nidus. Send it to the vendor separately.",
          ),
          p(
            "You need access to all locations and write permission for each kind of item on the order. An order can have up to 50 lines and 250 tagged assets. You can cancel an order before the first delivery if no invoice is linked.",
          ),
          p(
            "Open the order and select the delivery location. Enter only the stock quantities that arrived. Scan or enter one serial per asset, up to 25 assets per delivery. Receiving creates tagged assets and updates stock counts. Repeat for any remaining items.",
          ),
          p(
            "Open the invoice and read it or search for the order by number. Check the suggested match and any differences in vendor, currency, total, model, SKU, quantity or price against the full order. Confirm the link yourself. One purchase order can link to a single invoice or multiple split invoices, arriving before or after the goods.",
          ),
          p(
            "Receive items through the linked order to avoid duplicates. Unlinking removes the invoice links the order created and keeps your deliveries and manual links intact.",
          ),
        ],
      },
      {
        id: "po-matching",
        heading: "Matching invoice lines to purchase orders",
        blocks: [
          p(
            "On any invoice page (web or mobile), use **Line-item reconciliation & discrepancy check** under **Purchase order** to match extracted invoice lines against open purchase orders. To let AI suggest matching purchase orders and line items from verbose vendor descriptions, an admin turns on **Let people match invoice lines to purchase orders with AI** under **Administration → AI** with the company's Anthropic, OpenAI, or Google Gemini API key. This opt-in is separate from invoice reading and other AI features, and Nidus supplies no AI of its own. Deterministic manual matching works even when AI is turned off.",
          ),
          list(
            "**Access and privacy:** requires the Invoices module, all-locations access, and write permission for the item types on each candidate purchase order (`assets.write` for assets, `inventory.write` for stock). Only sanitized invoice line summaries and permitted purchase order summaries go to your AI provider (never employee names, emails, file keys, or raw serial numbers).",
            "**Deterministic math and flags:** Nidus calculates every quantity, unit price, tax, shipping/fee, currency, subtotal, and grand total deterministically without converting across currencies. It flags unmatched invoice lines, remaining unbilled PO lines, partial deliveries (billed ahead of receipt), split-invoice over-billing, possible duplicate invoices (same invoice number, same vendor/amount within 30 days, or overlapping serial numbers), and overlapping vendor or PO references.",
            "**Separate approval, receiving, and payment:** matching never links records automatically—you review and override any line mapping, explicitly acknowledge any flagged discrepancies, and click **Approve & link to PO**. Linking associates the invoice with the PO only; receive deliveries into inventory separately on the purchase order, and handle vendor payments separately.",
            "**Provider failure resilience:** if the AI provider fails or is retried later, your selected purchase order, manual line mappings, and reviewer notes stay intact and can still be approved manually.",
          ),
        ],
      },
      {
        id: "upload",
        heading: "Uploading and linking",
        blocks: [
          p(
            "On **Invoices**, upload a PDF or photo, then set the number, vendor, date, and amount. Link it to the assets and stock it paid for. Linked invoices show on each asset, on receipts, and in the month-end report.",
          ),
        ],
      },
      {
        id: "ai",
        heading: "Reading an invoice with AI",
        blocks: [
          p(
            "If your admin has added an Anthropic, OpenAI, or Google Gemini API key on **Administration → AI**, Nidus can read an uploaded invoice and propose its lines. You review every line before anything is created. Nidus does not provide AI itself; the invoice goes only to your company's own provider.",
          ),
          p(
            "In the Nidus app on iPhone, iPad, or Mac, open an invoice and tap **Read on this device**. Apple Intelligence reads the file on the device itself: it is not sent to any AI provider, and no API key is needed. Then tap **Review** to check each line and create or link the assets and stock. A read done on a device also shows on the invoice's web page, so you can review it there instead. It needs a device with Apple Intelligence turned on. The app can also read with your company's AI key, or you can tap **Add items by hand** and search for assets already in Nidus.",
          ),
        ],
      },
      {
        id: "catalog-and-po-approvals",
        heading: "Hardware catalog and purchase order approvals",
        blocks: [
          p(
            "Managers can define standard hardware options under **Approvals → Hardware catalog**. Staff see active catalog items on **My equipment** and can prefill hardware requests in one click. Once a request is approved, IT can convert it directly into a linked purchase order.",
          ),
          p(
            "Admins can set an optional **Purchase order approval threshold** under **Administration → Finance**. Any purchase order at or above that amount starts in **Pending approval** until an admin or finance approver signs off on **Approvals** or the purchase order page.",
          ),
        ],
      },
    ],
  },
  {
    slug: "licenses",
    group: "data",
    title: "Software licenses",
    summary:
      "Track software licenses and SaaS subscriptions: how many seats you pay for, who or which device holds each seat, what they cost, and when they renew.",
    sections: [
      {
        id: "turn-on",
        heading: "Turning it on",
        blocks: [
          p(
            "An admin turns on **Software licenses** in **Administration → Features**. Anyone who can see assets can see licenses; people who can edit assets add licenses and give out seats.",
          ),
        ],
      },
      {
        id: "seats",
        heading: "Seats",
        blocks: [
          p(
            "Link a license in **Discovery → SaaS apps** to review Entra activity on the license page or in the linked app on mobile. A seat held for at least 30 days with no successful sign-in to any linked app is **Potentially unused**. Device seats and people without a matching Entra identity show **Unknown**. Some people stay signed in or use other login methods. Check with them before freeing a seat.",
          ),
          p(
            "Open a license and choose **Assign seat** to give a seat to a person (including people who only exist in your Microsoft directory) or to a device for device-based licenses. Leave **Seats** blank for an unlimited license.",
          ),
          list(
            "When every seat is taken, Nidus will not assign another until you free one or raise the seat count.",
            "**Free seat** gives a seat back, for example when someone leaves.",
            "A license with more seats in use than it allows is marked **Over**.",
          ),
        ],
      },
      {
        id: "renewals",
        heading: "Renewals and cost",
        blocks: [
          p(
            "Set **Renews or ends on** and the weekly **Renewals due** alert lists the license during the 30 days before (see [Contracts and renewals](/doc/contracts#renewals)). The list shows what renews in the next 30 days and a yearly cost: monthly prices count twelve times, one-time purchases are left out.",
          ),
        ],
      },
      {
        id: "saas-savings",
        heading: "Overlapping SaaS subscriptions and potential savings",
        blocks: [
          p(
            "Open **Licenses → Overlap & savings** (or **Discovery → SaaS apps → Overlap & savings** on web or mobile) to compare active software licenses, linked and unlinked Entra apps, assigned seats, shared seat holders, 30-day sign-in evidence, renewal dates, and recorded license prices.",
          ),
          p(
            "To run an AI review, an admin turns on **Let managers analyze SaaS overlap and savings with AI** under **Administration → AI** with the company's Anthropic, OpenAI, or Google Gemini API key. This opt-in is separate from GUS, invoice reading, and contract reading, and Nidus supplies no AI of its own.",
          ),
          list(
            "**Permissions and privacy:** requires **Software licenses** and **Discovery**, discovery approval and asset edit permissions, and access to all locations. Nidus checks company status, roles, and location scope before sharing anything with the provider, and sends only anonymized license and app counts (no employee names, emails, or Entra IDs).",
            "**Traceable suggestions and separated savings:** every suggestion explains why it was raised and links to the underlying licenses and Entra apps. Possible savings are calculated from your recorded license prices with currencies and billing periods kept separate (monthly, yearly, and one-time are never mixed, and summary totals avoid double-counting the same license).",
            "**Missing or stale activity is not inactivity:** if Entra sync is off, older than 48 hours, or failed, or if a license has no linked app or only device/non-Entra seats, Nidus marks activity as **Missing** or **Stale** and never flags seats as potentially unused.",
            "**Human review only:** record **Open**, **Planned**, or **Dismissed** and add manual notes on any suggestion. Nidus never cancels a subscription or releases a seat automatically. If the AI provider fails, your licenses, seats, Entra decisions, manual notes, and earlier completed reviews stay intact and you can retry.",
          ),
        ],
      },
    ],
  },
  {
    slug: "contracts",
    group: "data",
    title: "Contracts and renewals",
    summary:
      "Keep support, maintenance, lease and extended warranty contracts with the assets they cover, and get a heads-up before you have to decide on renewal.",
    sections: [
      {
        id: "contracts",
        heading: "Contracts",
        blocks: [
          p(
            "An admin turns on **Contracts** in **Administration → Features**. People who can edit assets add a contract with its coverage, dates, cost and **notice period**: how long before the end you must cancel or renegotiate. Add the assets it covers from the contract page; each asset's page lists its contracts and license seats.",
          ),
        ],
      },
      {
        id: "ai-reading",
        heading: "Reading a contract PDF with AI",
        blocks: [
          p(
            "To extract renewal terms from a PDF, an admin turns on **Let people read contracts with AI** under **Administration → AI** and saves the company's Anthropic, OpenAI, or Google Gemini API key. Contract reading is a separate opt-in from invoice reading and GUS, and Nidus supplies no AI of its own.",
          ),
          p(
            "Open **Contracts → Read PDF with AI** (or open an existing contract and choose **Read PDF with AI**) to upload a PDF up to 20 MB. Access checks your company, the Contracts module, edit-assets permission, and all-locations access before the PDF is shared with your AI provider.",
          ),
          list(
            "Every proposed term (vendor, coverage, start and end dates, currency, recurring cost, billing frequency, auto-renewal, and cancellation notice period) displays its source page, clause, and a short quote from the PDF.",
            "Missing, illegible, ambiguous, or conflicting terms (such as scanned pages or conflicting dates between clauses) are left blank and flagged for review rather than guessed.",
            "If the AI provider fails, any manual edits you typed stay intact and the uploaded PDF still attaches when you save the contract manually.",
            "Confirming saves a new contract or updates an existing one, attaches the PDF, and feeds directly into the existing **Renewals due** alerts.",
          ),
        ],
      },
      {
        id: "renewals",
        heading: "Renewal alerts",
        blocks: [
          p(
            "The **Renewals due** alert rule sends a weekly summary of contracts whose notice deadline is within 30 days and licenses that renew within 30 days, to people who can edit assets. Turn it off or change its channels in **Administration → Alerts**. Asset warranty dates keep their own **Warranty expiring** rule.",
          ),
        ],
      },
    ],
  },
  {
    slug: "repairs-disposal",
    group: "data",
    title: "Repairs, RMAs, and disposal",
    summary:
      "Track hardware RMAs from request through replacement serial swap, keep each asset's repair history, and record disposals with wipe certificates.",
    sections: [
      {
        id: "rmas",
        heading: "Hardware RMAs",
        blocks: [
          p(
            "An admin turns on **Repairs, RMAs and disposal** in **Administration → Features**. Choose **Start RMA** on **Repairs & RMAs**, on an asset's **Repairs** tab, or on a [vendor's](/doc/vendors) page to track a warranty repair, advance replacement, depot repair, refund, or credit.",
          ),
          p(
            "Each RMA moves through **Requested → Approved → Shipped to vendor → At vendor → Return shipped → Closed** with outbound and return carrier tracking, expected return dates (overdue RMAs are flagged automatically), covering contract links, and vendor RMA portal instructions. When a vendor swaps the unit, enter the replacement serial on close and tick **Update the asset's primary serial number**—Nidus makes the replacement serial primary and keeps the original serial searchable in history.",
          ),
        ],
      },
      {
        id: "repairs",
        heading: "Repairs and maintenance",
        blocks: [
          p(
            "On an asset's **Repairs** tab or on **Repairs & RMAs**, people who can edit assets choose **Log repair or service** with the vendor and case number. If nobody holds the asset, you can mark it **In repair** until the record is closed; closing it puts back the status it had.",
          ),
        ],
      },
      {
        id: "disposal",
        heading: "Disposal, buyouts, and certificates",
        blocks: [
          p(
            "People who can archive assets choose **Record disposal** or **Sell asset** on an asset's **Repairs** tab: how it left (recycled, resold, donated, destroyed or returned), the data wipe (NIST 800-88 Clear or Purge, physical destruction, or none), the wipe and e-waste certificate numbers, and the certificate file. The asset becomes **Retired**. A disposal without a wipe needs a note saying why. **Undo disposal** removes a record entered by mistake (revoke a signed sale receipt first).",
          ),
          p(
            "For a buyout or resale (**Resold**), pick a company person (including the last holder, even if they left) or enter an outside buyer, record the sale price and date, and tick the wipe confirmation box when the device was wiped. With **Staff receipts** on, you can create a signed [sale receipt](/doc/receipts) right away or later from the disposal record. You can also enter a personal email override for a departing employee, or have the buyer sign on your device.",
          ),
          p("The **Repairs & RMAs** page lists open RMAs, open repairs, disposals, buyers, proceeds, sale receipts, and counts disposals that claim a wipe but have no certificate number or file, so audit gaps stand out."),
        ],
      },
      {
        id: "preventive-schedules",
        heading: "Preventive maintenance schedules",
        blocks: [
          p(
            "Create recurring schedules on **Repairs & RMAs** for an individual asset or an entire asset category with day or month intervals, lead days, and checklist steps. A daily job opens maintenance records as each schedule enters its lead window, and the **Preventive maintenance due** alert rule summarizes overdue or upcoming cycles.",
          ),
          p(
            "Schedules with **Pause loaner bookings while overdue** turned on stop new loaner reservations and checkouts for covered assets until IT marks the cycle complete.",
          ),
        ],
      },
    ],
  },
  {
    slug: "loaners",
    group: "data",
    title: "Loaners and reservations",
    summary: "Keep a pool of loaner devices that people can reserve, and check them out and back in at the IT desk or on a shared iPad.",
    sections: [
      {
        id: "pool",
        heading: "The loaner pool",
        blocks: [
          p(
            "An admin turns on **Loaners and reservations** in **Administration → Features**. People who can edit assets add devices to the pool on **Loaners**. A loan does not change who holds the asset in custody; the pool shows who has each loaner.",
          ),
        ],
      },
      {
        id: "reserve",
        heading: "Reserving",
        blocks: [
          p(
            "Anyone signed in can **Reserve** a loaner for themselves for up to 90 days, up to a year ahead. People who can assign assets can reserve for someone else. Two reservations for one loaner never overlap.",
          ),
        ],
      },
      {
        id: "desk",
        heading: "The desk (shared iPad)",
        blocks: [
          p(
            "**Desk mode** is made for a shared iPad or desk computer signed in as IT. Scan or type the tag: if the loaner is out, **Check in**; if someone reserved it, **Hand over**; otherwise pick a person and a return time and **Check out**.",
          ),
          p("The **Loans overdue** alert rule sends a daily summary of loaners still out past their return time."),
        ],
      },
    ],
  },
  {
    slug: "import-export",
    group: "data",
    title: "CSV import and export",
    summary:
      "Load assets and stock from a spreadsheet with a dry run first, and download CSV or Excel files of assets, stock, tickets, locations, and more.",
    sections: [
      {
        id: "import",
        heading: "Importing",
        blocks: [
          steps(
            "On **Assets** or **Inventory**, choose **Import CSV**.",
            "Download the template or upload any spreadsheet CSV file (up to 500 rows).",
            "If the columns do not match the template—or need date, currency, or label cleanup—Nidus opens **Map & clean columns** before the dry run. You can also open it anytime to adjust mappings.",
            "Review suggested mappings, ambiguous headers, per-column cleanup rules, before-and-after values, and likely duplicate flags. Override any column mapping, date format, or individual cell before running the dry run.",
            "Run the dry run to check every row against current company data. If every row is fine, commit. Either the whole file is saved or nothing is.",
          ),
          list(
            "Assets match by tag and stock by SKU. A match updates; anything else is created.",
            "A blank cell leaves the stored value alone, so an import never clears a field.",
            "Leading zeros on asset tags, SKUs, serial numbers, and locations (such as `00123`) are always preserved as exact text. Nidus warns if a spreadsheet already saved long numbers in scientific notation.",
            "Differing date formats (`MM/DD/YYYY`, `DD/MM/YYYY`, `YYYY/MM/DD`, or month names) can be normalized to `YYYY-MM-DD`. Ambiguous dates such as `03/04/2026` are flagged so you can choose the column's format or override individual cells instead of guessing.",
            "For stock, `quantity` sets on hand at that location and is recorded as an adjustment.",
            "Up to 500 rows per file.",
          ),
          p(
            "To suggest column mappings and per-column cleanup with AI, an admin turns on **Let people map and clean up CSV imports with AI** under **Administration → AI** and saves the company's Anthropic, OpenAI, or Google Gemini API key. This opt-in is separate from other AI features, and Nidus supplies no AI of its own.",
          ),
          p(
            "AI mapping enforces the same company, role, module, and all-locations rules as CSV imports before sharing any data. Only the uploaded column headers, up to 10 sample rows, and your allowed import column names (including custom fields) are sent to your provider; full files and existing inventory records stay in Nidus. If the provider fails, your manual mappings, cleanup settings, and cell overrides remain intact.",
          ),
        ],
      },
      {
        id: "export",
        heading: "Exporting",
        blocks: [
          p(
            "**Exports** builds a file in the background and lists it when it is ready. Downloads are kept for 7 days. Choose the kind (assets, asset sales, stock, tickets, locations, categories, and projects, mileage, or time when those are on), the filters, and CSV or Excel.",
          ),
          note("To import an export back, delete its read-only columns (such as `assigned_to` and timestamps) first."),
        ],
      },
    ],
  },
  {
    slug: "reports",
    group: "data",
    title: "Reports and budgets",
    summary:
      "Run asset, custody, stock, discovery, reliability, and financial reports, schedule them by email, build the month-end report, and track cost center budgets.",
    sections: [
      {
        id: "reports",
        heading: "Reports",
        blocks: [
          p(
            "**Reports** has six families: asset inventory, custody and acknowledgments, stock balances, discovery queue, reliability reviews, and financial forecast. Filter, save the view, and export to Excel or PDF.",
          ),
          p(
            "Financial figures use your company's configured depreciation method (straight-line, 150% declining balance, or 200% double-declining balance) and optional salvage-value floor over the category's life, else the company's (set on **Administration → Finance**), else 36 months. Each asset page also shows its **Total cost of ownership** (purchase + repairs + prorated contracts and licenses − resale proceeds, kept strictly per currency), and **Exports → GL depreciation journal** generates monthly double-entry CSV/Excel journals. Leased, rented, and vendor-managed assets show as **Not owned** and are not depreciated.",
          ),
        ],
      },
      {
        id: "schedules",
        heading: "Scheduled reports",
        blocks: [
          p("Schedule a report to be emailed daily, weekly, or monthly. It runs with your permissions, as you."),
        ],
      },
      {
        id: "month-end",
        heading: "Month-end report",
        blocks: [
          p(
            "The month-end report covers one month: what was received, what went out, and any asset sales (with buyer, price, wipe confirmation, and receipt status), along with costs, cost centers, and the invoices behind each unit. You can print the current month too; it covers what is dated so far. Scheduled monthly, it covers the previous month.",
          ),
          p(
            "**Download with invoices** saves a .zip with the report and an `invoices` folder. It holds the invoices dated in the month, plus the invoice behind anything given out to staff that month, even when that invoice is older. A receipt with nothing given out still names its invoice, but an invoice dated in another month is not in the folder.",
          ),
        ],
      },
      {
        id: "monthly-executive-summary",
        heading: "Monthly executive summary",
        blocks: [
          p(
            "Open **Reports → Monthly summary** (or choose **Executive summary** on the **Month-end report** card under **Exports**, or **Reports → Monthly executive summary** on mobile) to draft a concise leadership summary of monthly spending, inventory changes, fiscal-year cost-center budget variances, and upcoming 90-day risks from your existing report totals.",
          ),
          p(
            "To draft the narrative with AI, an admin turns on **Let report owners draft executive summaries for monthly reports with AI** under **Administration → AI** with the company's Anthropic, OpenAI, or Google Gemini API key. This opt-in is separate from other AI features, and Nidus supplies no AI of its own. Report owners can also create and export a manual summary even when AI is turned off.",
          ),
          list(
            "**Access and privacy:** requires Reports and Assets access across all locations (creating and editing also requires Assets write access). Optional modules—Invoices, Inventory, Support, Contracts, and Software licenses—are included only when enabled and permitted for the report owner. Only aggregate totals, counts, and cost-center variances go to your AI provider (never employee names, emails, serial numbers, or file names).",
            "**Currencies, fiscal periods, and comparability:** every monetary total is reported separately by currency without conversion, calendar months are distinguished from fiscal-year budget periods (including partial months), empty months and missing costs are disclosed explicitly, and month-over-month deltas appear only when both periods are complete, active, in the same fiscal year, and free of missing-cost gaps.",
            "**Section-linked claims and owner review:** every AI highlight links directly to its report section (Spending, Inventory changes, Budget variances, or Upcoming risks). Only the report owner or an admin can edit the draft and click **Mark reviewed & ready to share** before exporting as Markdown or PDF; exports carry a draft notice until reviewed.",
            "**Provider failure resilience:** if the AI provider fails or is retried later, deterministic report totals and any manual edits already saved by the report owner stay intact and are never overwritten.",
          ),
        ],
      },
      {
        id: "endpoint-posture",
        heading: "Endpoint security posture, installed software SAM, and OS end-of-life",
        blocks: [
          p(
            "Open **Reports → Endpoint posture** (or each asset's **Security & software** tab) to track disk encryption, device compliance, hardware health, OS end-of-life exposure, and installed desktop software across your active fleet.",
          ),
          p(
            "Nidus syncs OS lifecycle schedules daily from endoflife.date (with a built-in baseline for Windows, macOS, iOS, Ubuntu, RHEL, and Debian) and surfaces an **OS end-of-life approaching** alert when devices are past EOL or within 180 days. Installed software titles are reconciled automatically against your active **Software licenses** to highlight unlicensed apps and over-subscribed titles.",
          ),
        ],
      },
      {
        id: "fleet-hygiene",
        heading: "Fleet hygiene and ghost-asset detective",
        blocks: [
          p(
            "Open **Reports → Fleet hygiene** (web or mobile) to run a deterministic reconciliation across active assets, MDM discovery, custody assignments, open repairs, pending acknowledgments, serial numbers, and vendors. Nidus computes a 0–100 hygiene score and surfaces suspected ghost assets, MDM-vs-custody mismatches, duplicate serials, stale repairs, unlinked vendors, and missing financial data.",
          ),
          p(
            "From the findings list, link unlinked vendor variants in one click, launch a targeted self-audit campaign for suspected ghost assets, and track resolved or dismissed items. An admin can optionally turn on **Fleet hygiene & ghost-asset prioritization (AI)** under **Administration → AI** to prioritize remediation steps and suggest vendor/model normalizations without sending employee names, emails, or serial numbers.",
          ),
        ],
      },
      {
        id: "budgets",
        heading: "Budgets",
        blocks: [
          p(
            "**Budgets** compares spend and asset sale proceeds against a budget per cost center and fiscal year, and lists devices sold in that year. Admins add budgets here and set the fiscal year start in **Administration → Finance**. A fiscal year is named for the year it ends in.",
          ),
          p(
            "In **Administration → Finance → Hardware refresh**, choose a category and set an age in months from purchase or use the warranty end date. Enter a replacement cost per device or leave it blank to use each purchase price. Choose **Off** to remove a category from the forecast. These settings do not change depreciation.",
          ),
          p(
            "**Budgets → Hardware refresh** shows owned devices due each fiscal quarter. Choose a year, then filter the device list by quarter and cost center. The balance compares the full annual budget with planned replacements in the same currency. Actual purchases stay on Budgets. Archived, lost and retired devices are excluded. Devices without a price are counted separately. Choose **Missing dates** to find devices that need a purchase or warranty date.",
          ),
          p(
            "On mobile, open **Reports → Hardware refresh forecast** to review devices and edit policies as an admin. Use **Export forecast** to download all years. On the web, choose **Export or schedule** for a CSV or Excel file covering all years. Each row represents one device. Sum replacement costs within each currency. The annual budget repeats for each device in the same year, cost center and currency, so count it once.",
          ),
          p(
            "To prioritize replacements using asset age, warranty status, repair costs, and linked Freshdesk or ticketing history alongside policy dates, an admin turns on **Let managers prioritize hardware replacements with AI** under **Administration → AI** with the company's Anthropic, OpenAI, or Google Gemini key. This opt-in is separate from other AI features, and Nidus supplies no AI of its own.",
          ),
          list(
            "**Access and privacy:** requires Reports and Assets access across all locations. Repair records are included only when Maintenance is on; support tickets are included only when Support is on and you can view tickets. Only anonymized device summaries (no employee names, emails, or serial numbers) go to your AI provider.",
            "**Policy dates and supporting records:** every recommendation keeps the device's policy-based refresh date visible and links directly to its asset page, repair records, support tickets, and any open reliability review.",
            "**Missing history vs clean records:** Nidus explicitly flags missing purchase dates, missing warranty dates, turned-off Maintenance, or unconnected ticketing so missing history is never mistaken for a clean record.",
            "**Human planning only:** choose **Needs review**, **Plan replacement** (with an optional target quarter), or **Keep current schedule**, and record planning notes on web (**Budgets → Hardware refresh**) or mobile (**Reports → Hardware refresh → Prioritized replacements**). Nidus never edits, retires, or archives assets automatically. If the AI provider fails, your notes, decisions, and policy forecast stay intact and you can retry.",
          ),
        ],
      },
    ],
  },
  {
    slug: "alerts",
    group: "data",
    title: "Inbox and alerts",
    summary:
      "Read alerts for expiring warranties, low stock, unsigned handoffs, the discovery backlog, and failed syncs in your inbox, by email, in Microsoft Teams, or in Slack.",
    sections: [
      {
        id: "inbox",
        heading: "Your inbox",
        blocks: [
          p(
            "**Inbox** collects what needs you: receipts and acknowledgments to sign, approvals, tasks, and alerts your role receives. The bell shows how many are unread.",
          ),
        ],
      },
      {
        id: "rules",
        heading: "Alert rules",
        blocks: [
          p("Admins switch alert rules on and off and choose email, Teams, Slack, or mobile push on **Administration → Alerts**:"),
          list(
            "Warranty expiring in the next 30 days.",
            "Low or out-of-stock items, as one daily summary.",
            "Unsigned acknowledgments, reminded at 24 and 72 hours.",
            "Discovery backlog and devices missing from the source.",
            "Open reliability reviews.",
            "A failed Intune, Datto RMM, Jamf Pro, Kandji, Google Workspace, or ticketing sync.",
          ),
          p(
            "Informational email, Teams, and Slack messages wait during quiet hours. Held emails arrive in one morning digest, and held Teams and Slack posts go out at the same time. Urgent alerts send right away. Teams needs a webhook URL from the Workflows template \"Post to a channel when a webhook request is received\" (only Teams and Power Automate URLs are accepted). Slack needs an Incoming Webhook URL (`https://hooks.slack.com/…`). Each alert posts once to each configured channel, however many people receive it.",
          ),
        ],
      },
      {
        id: "my-settings",
        heading: "Your own alert settings",
        blocks: [
          p("Open **Profile → Notifications** (or **My settings** on the Inbox) to choose what reaches you:"),
          list(
            "**Daily digest**: turn the morning digest email off. Alerts it would have rolled up stay in your inbox.",
            "**Email** and **Push**: stop company alerts from reaching you that way. They still show in your inbox.",
            "**Alerts you receive**: turn off an alert you don't want at all. You only see the alerts your role gets, and an alert the company has switched off can't be turned on here.",
            "**Billing reminders** (workspace owner only): the email before a trial or a free add-on ends.",
          ),
          p(
            "Alert emails, the digest, and billing reminders also have an **Unsubscribe** link at the bottom. It opens a page that turns that one kind of email off without signing in, and offers an undo. Mail apps that show their own Unsubscribe button use the same setting. Account, security, invite, and receipt emails can't be unsubscribed.",
          ),
          p(
            "These settings don't change approvals, scheduled reports, or vehicle service notices, and acknowledgment reminders can't be turned off. Teams and Slack posts go to shared channels, so your settings don't affect them.",
          ),
        ],
      },
      {
        id: "automation-rules",
        heading: "No-code automation rules",
        blocks: [
          p(
            "Admins can build Trigger → Conditions → Actions rules under **Administration → Automation** to notify roles, open discrepancies for review, create project tasks, or send outbound webhooks when assets change status, stock falls low, loaners or audits go overdue, or preventive maintenance comes due.",
          ),
          p(
            "Use **Dry run** on any rule to preview matching records without side effects, and review the execution log to audit every dry run and live run.",
          ),
        ],
      },
    ],
  },

  // ---------------------------------------------------------------- field
  {
    slug: "projects",
    group: "field",
    title: "Projects",
    summary:
      "Run IT projects in Nidus: owners and members, tasks with due dates, linked assets, invoices, and tickets, and costs counted against the project budget.",
    sections: [
      {
        id: "projects",
        heading: "Projects",
        blocks: [
          p(
            "Turn on **Projects** on **Administration → Features**. A project has a name, an optional code, a status (planned, active, on hold, done, cancelled), an owner, members, dates, a cost center, locations, and a budget.",
          ),
          p(
            "Link assets (deployed, replaced, loaned), invoices, and support tickets to a project. Stock issued to a project is linked automatically.",
          ),
        ],
      },
      {
        id: "tasks",
        heading: "Tasks",
        blocks: [
          p(
            "With **Project tasks** on, add tasks with an assignee and due date. Assignees see them under **My tasks** and can tick them off.",
          ),
        ],
      },
      {
        id: "costs",
        heading: "Costs",
        blocks: [
          p(
            "With **Project costs** on, the project adds up linked invoices, assets, issued stock at its unit cost, and approved mileage, tolls, and labor. Anything without an amount is shown as missing, never guessed. Projects over budget show on the dashboard and on Budgets.",
          ),
        ],
      },
      {
        id: "ai-plan",
        heading: "Draft a project plan with AI",
        blocks: [
          p(
            "Open the **Plan** tab on any project (or **Draft project plan** in the mobile app) to describe a rollout, office move, or hardware refresh and draft a checklist, timeline, equipment list, and budget. To enable AI drafting, an admin turns on the separate **Let project owners draft IT project plans with AI** switch in **Administration → AI** with an Anthropic, OpenAI, or Google Gemini API key. Manual plan drafts work even when AI is turned off.",
          ),
          list(
            "**Uses accessible stock and recorded prices**: when your role and modules include Inventory or Assets, Nidus checks on-hand stock quantities, spare devices, and recorded unit/replacement prices strictly within your company and location scope. Out-of-scope locations, employee names, emails, and serial numbers are never sent to the AI provider.",
            "**Honest cost labels and assumptions**: recorded catalog prices are labeled as recorded, ballpark figures are labeled as **Estimate**, and unpriced items are labeled as **Unknown cost** and excluded from totals. Multi-currency lists stay grouped per currency without conversion. Every quantity and date shows the assumption behind it.",
            "**Edit or discard before applying**: only the project owner (or an admin) can edit, discard, or apply a draft. Clicking **Confirm & apply plan** creates unchecked, unassigned tasks (and optionally updates project dates or a single-currency budget) — Nidus never assigns staff, reserves equipment, or sends notifications without confirmation.",
            "**Resilient to provider failures**: if your AI provider fails or times out, your manual edits and notes remain intact so you can keep editing manually or retry AI later.",
          ),
        ],
      },
    ],
  },
  {
    slug: "mileage-time",
    group: "field",
    title: "Mileage, time, and vehicles",
    summary:
      "Log trips and hours, submit them for approval, track vehicles and service reminders, and print a mileage reimbursement statement for any date range.",
    sections: [
      {
        id: "mileage",
        heading: "Mileage",
        blocks: [
          p(
            "Turn on **Mileage** on **Administration → Features**, and set the unit (miles or km) there. Approvers set rates on the **Rates** tab of **Mileage**. Then anyone can log a trip:",
          ),
          list(
            "Enter the distance, or odometer start and end. Add up to 10 stops between From and To.",
            "Tick **Round trip** to double it.",
            "Add tolls or parking, and photos of receipts or the odometer.",
            "On the phone app (iPhone and Android), **GPS** counts the distance while you drive. Only the distance and place names are saved.",
            "On the phone app, tap From, To, or a stop to pick a company location or type an address. Once every place is set, the driving distance is filled in for you; **Calculate driving distance** works it out again.",
            "On the web, pick company locations or type addresses, then choose **Calculate driving distance**. Apple Maps fills in each leg. Either way, the trip notes say when the distance came from Apple Maps.",
          ),
          p(
            "While you fill in a trip, the form shows its reimbursement: the distance times the rate in force on the trip's day. Each saved trip keeps that rate, so changing rates later never changes saved trips. When an admin adds a rate, Nidus lists the unpaid saved trips from its start day that have no amount, and offers to give them one from their day's rate. Trips that already have an amount, and paid trips, do not change. **Statement** prints a reimbursement statement for one person and date range; **This month** or **Last month** fills in the dates.",
          ),
        ],
      },
      {
        id: "time",
        heading: "Time",
        blocks: [
          p(
            "With **Time** on, log hours on **Time**, optionally against a project and task, and mark them billable. If the company sets an hourly cost, labor cost is worked out for you.",
          ),
          p("**My report** on Mileage and Time downloads your own month as CSV, Excel, or PDF. The current month is listed too, and covers what is dated so far."),
        ],
      },
      {
        id: "approvals",
        heading: "Approvals",
        blocks: [
          p(
            "**Approvals** is where IT reviews staff hardware requests submitted from **My equipment** (new hardware, replacements, and accessories), approving, declining with a note, or marking them fulfilled. Staff can also view their assigned assets, issued stock, and loaners, report a problem on a held device (opening a repair or a support ticket), and accept or decline pending handoffs from **My equipment** on web or the mobile app.",
          ),
          p(
            "With **Mileage and time approvals** on, trips and time also appear here: draft → submitted → approved or rejected → paid. Rejected entries come back with a reason to fix and resubmit.",
          ),
        ],
      },
      {
        id: "vehicles",
        heading: "Vehicles",
        blocks: [
          p(
            "With **Vehicles** on, approvers manage company vehicles and anyone can add a personal one. Trips move the odometer forward, and Nidus reminds the driver when service is due by distance or by months.",
          ),
        ],
      },
    ],
  },

  // ---------------------------------------------------------------- admin
  {
    slug: "admin",
    group: "admin",
    title: "Company administration",
    summary:
      "Add users, connect Microsoft Entra, device sources, and ticketing, choose features, set branding and finance options, and review the audit log.",
    sections: [
      {
        id: "ask-nidus",
        heading: "GUS",
        blocks: [
          p("In **Administration → AI**, turn on **Let people chat with GUS**, save your provider key, and test the connection. To let GUS also propose day-to-day edits and operational changes, turn on the separate **Let GUS propose edits and actions (requires approval)** switch. Open **GUS** from the header button on any page (or press **⌘J** / **Ctrl+J**), or go to **Search → GUS** on mobile."),
          p("GUS runs multi-step lookups across assets, projects, tasks, purchases, warranties, hardware refresh dates, stock, repairs, software licenses, contracts, loaners, people, and locations—always respecting your role, enabled features, and location scope. Every reply includes a collapsible trace showing exactly which lookups and checks GUS ran. If a request is ambiguous, missing details, or matches more than one record, GUS asks a clarifying question with clickable choices instead of guessing."),
          p("When **GUS actions** are turned on and your role has write permission, you can ask GUS to create or edit assets, assign or return equipment, move stock, open or close repairs, manage projects and tasks, link assets to projects, or create and edit contracts and licenses. GUS never writes directly—it stages a **Proposed changes** card showing target record links, exact before-and-after field changes, and per-step checkboxes. Nothing is saved until you click **Approve & apply**, and every approved action is audited. Destructive deletes, archives, and admin or security settings remain outside GUS."),
          p("Your AI provider receives your chat messages and only the specific records fetched by GUS's lookup tools for that conversation (strictly limited to your permissions and locations). Avoid pasting secrets into chat. Admins can see request and token counts for the current model and enter optional USD prices per million input and output tokens to estimate measured token cost."),
        ],
      },
      {
        id: "users",
        heading: "Users",
        blocks: [
          p(
            "On **Administration → Users**, choose **Add person**, pick a role, and either **Email them an invite link** or set a first password. Open a person to change their roles, name, location scope, or password.",
          ),
        ],
      },
      {
        id: "entra",
        heading: "Microsoft Entra sign-in and groups",
        blocks: [
          p(
            "With the Microsoft Entra add-on or the Business plan, enter your Microsoft tenant and app details on **Administration → Entra**. On **Groups**, map Entra security groups to Nidus roles; people get their roles from their groups each time they sign in.",
          ),
        ],
      },
      {
        id: "integrations",
        heading: "Integrations",
        blocks: [
          p(
            "**Administration → Integrations** connects Intune (directory ID, application ID, client secret), Datto RMM (API URL, API key and API secret key from a Datto user's API details), Jamf Pro (URL and API client), Kandji (API URL and token), Google Workspace ChromeOS devices (service account with domain-wide delegation), ticketing (Freshdesk, HaloPSA, ConnectWise, Autotask, Zendesk, and Jira Service Management), and manufacturer warranty lookup (Dell TechDirect v5, Lenovo eSupport WebAPI v2.5, and HP Warranty API v2). Secrets are write-only: once saved, only their last four characters are shown. Intune comes with the Entra add-on; Datto and Ticketing are add-ons of their own. All three are included from Business. Warranty lookup checks newly created or updated discovered devices, re-checks weekly on a daily schedule, feeds the **Warranty expiring** alert rule, and adds a **Check warranty** button on supported assets. When no warranty API is set up (or for Apple devices), assets show a direct **Look up at Dell / Lenovo / HP / Apple** link, and invoice review and asset forms offer one-click **+1 yr / +2 yr / +3 yr** warranty presets from the purchase or invoice date.",
          ),
        ],
      },
      {
        id: "features",
        heading: "Features",
        blocks: [
          p(
            "**Administration → Features** switches modules on and off. Inventory, Invoices, Discovery, Support, Receipts, Reports and budgets, and Exports and import start on. Projects, tasks, costs, Mileage, Time, Vehicles, and Approvals start off. Turning a module off hides it and keeps its data.",
          ),
        ],
      },
      {
        id: "more",
        heading: "Everything else",
        blocks: [
          list(
            "**Alerts**: alert rules, the Teams webhook, and the default reorder point.",
            "**Finance** sets depreciation, the fiscal year start and hardware refresh policies.",
            "**AI** lets you choose Anthropic, OpenAI, or Google Gemini for GUS, invoice reading, invoice-to-PO matching, contract reading, SaaS overlap and savings review, equipment and label photo reading, hardware replacement recommendations, CSV import mapping, support ticket summaries, monthly executive summaries, and IT project plan drafting. Turn on each feature separately. For Gemini, create a Gemini API key in Google AI Studio. Leave the model blank to use the suggested default. Save your settings and test the connection.",
            "**Branding**: company name, logo, colors, and favicon, used on your address and installed app.",
            "**Templates**: customize the wording of checkout, check-in, receipt request, and signed receipt emails plus the printable receipt and acceptance form, using placeholders such as `{{person}}`, `{{assets}}`, `{{date}}`, and `{{company}}`, with live preview and reset to default.",
            "**Audit**: every change, who made it, and when, plus a recovery check.",
            "**Owner recovery**: a way back in for the company owner if sign-in breaks.",
            "**Feature requests**: ask for features and upvote other companies' requests.",
            "**Billing**: your plan, add-ons, usage, and limits. See [Plans and billing](/doc/billing).",
          ),
        ],
      },
    ],
  },
  {
    slug: "api",
    group: "admin",
    title: "API and webhooks",
    summary: "Read and update your Nidus data from other tools with a company API key, and get signed webhooks when assets, stock, licenses and more change.",
    sections: [
      {
        id: "keys",
        heading: "API keys",
        blocks: [
          p(
            "An admin turns on **Public API and webhooks** in **Administration → Features**, then creates a key on **Administration → API and webhooks** and chooses what it can read. The key is shown once. Send it as `Authorization: Bearer nds_…` to your company's own address, for example `https://acme.nidus.sh/api/v1/assets`.",
          ),
          list(
            "`GET /api/v1/openapi.json` returns the public OpenAPI 3.1.0 specification (no auth required) for importing into Postman, Insomnia, or SDK generators.",
            "`GET /api/v1/assets`, `/assets/{tag}`, `/people`, `/users`, `/stock`, `/vendors`, `/shipments`, `/purchase-orders`, `/licenses`, `/contracts`, `/categories`, `/models`, and `/locations` list records with `?limit=` (up to 200), `?cursor=`, and `?archived=true`.",
            "Write endpoints enforce per-resource scopes and the issuing admin's live permissions: `POST/PATCH /api/v1/assets`, `POST /api/v1/assets/{tag}/assign`, `/return`, `/telemetry`, `POST /api/v1/stock/movements`, `POST/PATCH /api/v1/vendors`, `POST/PATCH /api/v1/shipments`, `POST /api/v1/repairs`, `POST /api/v1/contracts`, `POST /api/v1/licenses/{id}/seats`, `POST /api/v1/purchase-orders`, and `POST /api/v1/discovery/network`.",
            "Keys are limited to 120 requests a minute. Revoke a key at any time.",
          ),
        ],
      },
      {
        id: "mcp",
        heading: "MCP for ChatGPT and AI agents",
        blocks: [
          p(
            "With **Public API and webhooks** on, Nidus exposes a Streamable HTTP Model Context Protocol (MCP) server at `https://nidus.sh/api/mcp` (works for any company via **Sign in with Nidus (OAuth 2.1 + PKCE)** — using your existing Microsoft Entra SSO or password login and enforcing each person's live roles and location scope) as well as your company host (`https://<your company>.nidus.sh/api/mcp`). You can also connect with a company API key (`Authorization: Bearer nds_…`) created on **Administration → API and webhooks**.",
          ),
          p(
            "Works with ChatGPT Apps and Custom Connectors, Claude, Cursor, Codex, T3 Code, and any standard MCP client. Discovery metadata is published at `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` with Dynamic Client Registration (`/oauth/register`) and Client ID Metadata Documents (CIMD). Admins can review and revoke connected OAuth apps on **Administration → API and webhooks**. Every write is logged in the audit log.",
          ),
        ],
      },
      {
        id: "scim",
        heading: "SCIM provisioning",
        blocks: [
          p(
            "With **SCIM provisioning** on, create a SCIM token on **Administration → API and webhooks** and give your identity provider (Okta, Entra ID, OneLogin) the base URL `https://<your company>.nidus.sh/scim/v2` and the token. Users it creates appear as directory people; deactivating someone disables them and removing them marks them as left, which starts offboarding when you have an auto-start template. Groups and their members are kept too and listed on that page; Nidus roles still come from your Entra group mappings.",
          ),
        ],
      },
      {
        id: "webhooks",
        heading: "Webhooks",
        blocks: [
          p(
            "Add an https URL and pick events such as `asset.created`, `asset.assigned`, `asset.disposed`, `stock.moved` or `person.left`. Each delivery is a JSON POST with `Nidus-Event` and `Nidus-Signature: t=…,v1=…`, where `v1` is the HMAC-SHA256 of `<t>.<body>` using the signing secret shown once when you add the webhook. Failed deliveries retry for about 7 hours; 50 failures in a row turn the webhook off. **Send test** sends a `ping`.",
          ),
        ],
      },
    ],
  },
  {
    slug: "billing",
    group: "admin",
    title: "Plans and billing",
    summary:
      "What each Nidus plan includes, soft asset and user limits, add-ons, paying by card or in the app, tax, and Administration → Billing.",
    sections: [
      {
        id: "plans",
        heading: "Plans",
        blocks: [
          {
            kind: "table",
            head: ["Plan", "Price", "Assets", "Users", "Includes"],
            rows: [
              ["Free", "$0", "50", "1", "Assets, stock, scanning, labels, custody"],
              ["Starter", "$49/mo", "250", "5", "Free, plus reports and your own branding"],
              ["Team", "$129/mo", "1,000", "Unlimited", "Starter, with unlimited users"],
              ["Business", "$299/mo", "3,000", "Unlimited", "Team, plus every add-on and audit export"],
              ["Enterprise / MSP", "Custom", "Custom", "Unlimited", "Everything, on your terms"],
            ],
          },
          p("Paying yearly costs ten months for twelve, on plans and add-ons."),
        ],
      },
      {
        id: "add-ons",
        heading: "Add-ons",
        blocks: [
          p(
            "On Free, Starter, and Team you can add **Microsoft Entra** (single sign-on, directory sync, and Intune discovery, together), **Device management** (Datto RMM, Jamf Pro, Kandji, Google Workspace ChromeOS devices, and LAN network scanners), and **Ticketing** (Freshdesk, HaloPSA, ConnectWise, Autotask, Zendesk, and Jira Service Management) for $20 a month or $200 a year each. Business and Enterprise include all three.",
          ),
          note("Without an add-on its settings stay saved, but nothing syncs and its pages are hidden. Turn it back on and it picks up where it left off."),
        ],
      },
      {
        id: "limits",
        heading: "Asset and user limits",
        blocks: [
          p(
            "Each plan includes a number of active assets. Archived assets do not count. Nidus recounts every hour and never stops you adding, editing, or scanning assets because of the limit.",
          ),
          {
            kind: "table",
            head: ["Plan", "Assets included", "Each extra asset"],
            rows: [
              ["Free", "50", "Not available: upgrade for more"],
              ["Starter", "250", "$0.25 a month"],
              ["Team", "1,000", "$0.15 a month"],
              ["Business", "3,000", "$0.10 a month"],
              ["Enterprise / MSP", "Custom", "Custom"],
            ],
          },
          list(
            "**Pay per extra asset.** On Starter, Team, and Business paid on the website, each active asset over your plan's allotment is billed. Nidus keeps the highest count over the allotment during the billing period, and that number times your plan's price is added to your next invoice. Yearly billing adds it at the yearly renewal, at ten months' rate per asset.",
            "Nothing extra is billed during a trial, or while Nidus grants you a bigger plan. Changing plan starts the count again under the new plan's allotment.",
            "When the extra assets would cost more than the next plan up, **Administration → Billing** says which plan would cost less.",
            "**Free, and plans bought in the iPhone or iPad app**, are not billed per extra asset (the App Store cannot bill that way). From 90% of the plan's assets you see a reminder at the top of the app, you can go up to 10% over for 30 days, and after that the reminder stays until you upgrade or archive assets.",
            "Free includes one user and Starter five. At the limit, inviting someone new asks you to upgrade. People who already have access keep it.",
          ),
        ],
      },
      {
        id: "billing-page",
        heading: "Administration → Billing",
        blocks: [
          p(
            "**Administration → Billing** shows your plan, assets and users against the limits, add-ons, what your plan includes, and what the next renewal costs, including any extra assets so far this period. **Extra assets** explains your plan's price per extra asset. Anything Nidus granted you for free shows as **Granted by Nidus** with its end date, and is never charged.",
          ),
          p(
            "Companies that joined before plans existed see **Early access terms**: no limits, and every integration they already use, until we move them onto a plan with them.",
          ),
        ],
      },
      {
        id: "paying",
        heading: "Paying and changing plan",
        blocks: [
          p(
            "Owners and admins choose a plan under **Choose a plan** on the Billing page: pick Starter, Team, or Business, monthly or yearly, and any add-ons, then **Continue to payment**. You pay on a secure checkout page run by Link, Stripe's checkout service, and come back to Billing, where the new plan shows within a few seconds. During a trial you are not charged until the trial ends.",
          ),
          p(
            "Once you pay, **Change plan** upgrades, downgrades, switches between monthly and yearly, or changes add-ons straight away. Stripe credits the unused part of your old plan and charges the difference on your next invoice.",
          ),
          p(
            "**Manage billing** opens Stripe's customer portal, where you update your card, download invoices, and cancel. After canceling you keep your plan until the end of the period you paid for, then move to the Free plan's limits.",
          ),
          p(
            "Link (Stripe) is the seller of record for Nidus subscriptions. Receipts, invoices, and trial reminders come from Link, and the charge shows on your card statement as `LINK.COM* NIDUS`. You can also see your order and manage the subscription at [link.com](https://link.com), and Link support can help with payment questions.",
          ),
          p(
            "In the Nidus app for iPhone and iPad, owners and admins open **Account → Plan & billing** to see the plan, trial, usage, and add-ons, and to subscribe through the App Store: Starter monthly or yearly, and Team or Business monthly. Team and Business yearly are bought on the web, because Apple's price ceiling is below their yearly price. App Store plans are billed to the Apple account that buys them and renew until you cancel in that account's Subscriptions settings (or **Manage subscription** in the app). **Restore purchases** applies a plan bought on another device. Add-ons for Starter and Team are bought on the web. If the app does not list plans to buy, in-app purchase is not available yet; choose a plan on the web instead.",
          ),
          p(
            "A company pays through one of the two at a time. While Stripe bills it, the app sends you to the web to change the plan. While the App Store bills it, the web Billing page says so and plan changes happen in the app. To switch, cancel the current subscription and choose again once it ends.",
          ),
          p(
            "Plans bought in the App Store are not billed per extra asset. Going over the plan's assets shows a reminder to choose a bigger plan; to pay per extra asset instead, pay on the web.",
          ),
          list(
            "During a trial that Nidus runs, admins see the days left at the top of the app, with a link to choose a plan. A trial that ends with no plan chosen moves to the Free plan's limits. The owner gets an email three days before. Nothing is deleted.",
            "If a payment fails, admins see a banner with a link to update the card. Everything keeps working while Stripe retries.",
            "Enterprise terms are set by contract; talk to us to change them.",
          ),
        ],
      },
      {
        id: "tax",
        heading: "Sales tax and VAT",
        blocks: [
          p(
            "Link (Stripe), as the seller of record, works out sales tax or VAT at checkout from your billing address, collects it, and pays it to the tax authorities. Prices may show in your local currency at checkout. Receipts and invoices show the tax lines.",
          ),
          note("Nidus can't apply tax exemption certificates for now, and plans are paid by card or another method at checkout, not by invoice."),
        ],
      },
    ],
  },
];

const PAGE_BY_SLUG = new Map(DOC_PAGES.map((page) => [page.slug, page]));

export function docPage(slug: string): DocPage | undefined {
  return PAGE_BY_SLUG.get(slug);
}

/** The page before and after this one in reading order. */
export function docNeighbors(slug: string): { prev?: DocPage; next?: DocPage } {
  const index = DOC_PAGES.findIndex((page) => page.slug === slug);
  if (index === -1) return {};
  return { prev: DOC_PAGES[index - 1], next: DOC_PAGES[index + 1] };
}

export function docsByGroup(): { key: DocGroupKey; label: string; pages: DocPage[] }[] {
  return DOC_GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    pages: DOC_PAGES.filter((page) => page.group === group.key),
  }));
}

/** Find every in-guide link, `[text](/doc/slug)`, for tests. */
export function docLinks(text: string): string[] {
  return [...text.matchAll(/\]\((\/doc[^)]*)\)/g)].map((match) => match[1] ?? "");
}
