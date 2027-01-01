# Nidus

Multi-tenant IT asset and inventory management, built by IT, for IT. Live at [nidus.sh](https://nidus.sh).

Nidus tracks tagged devices and quantity-based stock in one place. Each company runs on its own subdomain (such as `acme.nidus.sh`) with isolated data, branding, and Microsoft Entra ID single sign-on. Web, mobile, and desktop clients all share one backend.

## Goals

- **One source of truth for IT hardware and stock.** Replace scattered spreadsheets, MDM exports, and disconnected closet counts with a single record of every device, consumable, location, and holder.
- **Built for day-to-day IT work.** Cover the full hardware lifecycle: reading invoices, pulling new assets from inventory, printing and scanning QR labels, collecting signed staff receipts, tracking repairs and loaners, and reconciling counts offline.
- **Native where it matters.** Keep web, mobile (iPhone, iPad, Android), and desktop (macOS, Windows, Linux) in feature parity while using native capabilities like camera scanning, Dymo label printing, GPS trip tracking, and on-device invoice reading.
- **Modular without bloat.** Keep core asset and inventory tracking fast and focused. Optional modules—such as projects, licenses, contracts, maintenance, loaners, lifecycle checklists, and mileage/time tracking—stay off until a company turns them on.
- **Isolated and secure by default.** Enforce strict tenant boundaries, deny-by-default role-based access mapped from Entra ID groups, per-company encrypted integration secrets, and a full audit log.

## What Nidus Covers

- **Assets & Inventory**: Tagged devices, quantity-based stock, custom record fields, custody history, ownership and lease tracking, purchase orders, equipment kits, automatic warranty lookups (Dell, Lenovo, HP), QR/barcode scanning, offline inventory counts, and DYMO label printing.
- **People, Discovery & Ticketing**: Entra ID directory sync and SaaS discovery, SCIM v2 provisioning, MDM discovery (Intune, Jamf, Kandji, Google Workspace, Datto), unmanaged LAN network scanning (CLI/Docker, Desktop, and Mobile), and multi-provider ticketing (Freshdesk, HaloPSA, ConnectWise, Autotask, Zendesk, Jira Service Management).
- **Custody & Lifecycle**: Signed staff receipts with editable checkout/check-in/receipt templates, scheduled future checkouts, onboarding/offboarding checklists, remote offboarding returns, staff self-service (**My equipment**), maintenance, wipe-verified disposals, and asset buyouts.
- **Finance, Reporting & Alerts**: Depreciation, cost center budgets, hardware refresh forecasts, CSV/XLSX/PDF exports, scheduled recurring reports, month-end packets with invoices, and alert routing to Inbox, email, Microsoft Teams, and Slack.
- **Optional AI & MCP**: Built-in **GUS** assistant (multi-step tool lookups, clarifying questions, and approval-gated changes), remote Streamable HTTP MCP server with OAuth 2.1 + PKCE (for ChatGPT, Claude, and other MCP clients), on-device Apple Intelligence invoice reading, and opt-in BYO-key AI workflows (invoices, contract PDFs, equipment photos, CSV mapping, SaaS savings, hardware replacement advice, ticket summaries, executive summaries, invoice-to-PO matching, and project plan drafts) using your company's own Anthropic, OpenAI, or Google Gemini key.
- **Platform & Security**: White-label subdomains, Entra ID SSO, passkeys and TOTP, break-glass owner recovery, deny-by-default RBAC with location scopes, per-company sealed secrets, public API and webhooks, and a platform operator console.

## Project Structure

```text
apps/web                Web application on TanStack Start and Cloudflare Workers
apps/mobile             Phone and tablet app (Expo: iOS, iPadOS, Android)
apps/desktop            Desktop app (Electron: macOS, Windows via Microsoft Store/NSIS, Linux Flatpak)
packages/convex         Shared backend, auth, permissions, integrations, and R2 file storage
packages/shared         Shared domain logic, roles, permissions, and validation
packages/network-scanner Unmanaged LAN discovery scanner (CLI, Docker, and desktop bundle)
```

## License

Nidus is open source software licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-or-later`)** — see [LICENSE](LICENSE) for full terms.

- You may use, self-host, modify, and redistribute Nidus freely under the terms of the AGPLv3.
- If you run a modified version of Nidus as a network service (including hosted SaaS or MSP offerings), the AGPLv3 requires you to make the complete corresponding source code available under the same license.
- **Commercial licensing:** If you want to use, modify, or white-label Nidus without AGPLv3 obligations, commercial licenses are available — contact [hello@nidus.sh](mailto:hello@nidus.sh).
- **Trademarks:** The Nidus name, logos, and app identifiers are protected separately — see [TRADEMARK.md](TRADEMARK.md).
- **Contributing:** External contributors agree to the Contributor License Agreement in [CLA.md](CLA.md).
