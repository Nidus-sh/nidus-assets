# OpenAI Plugins & ChatGPT Apps Submission Kit — Nidus

Everything needed to publish **Nidus** on **OpenAI Plugins** (`https://platform.openai.com/plugins`) and/or the **ChatGPT App Directory** (`https://platform.openai.com/apps-manage`).

---

## 1. Prerequisites

1. **Verify your OpenAI Platform organization**
   - Open `https://platform.openai.com/settings/organization/general` and complete **Individual** or **Business** verification.
   - Ensure your user has **Owner** or **Apps Management Write (`api.apps.write`)** permission.
2. **Build the Plugin ZIP**
   ```bash
   node plugins/openai-nidus/build-zip.mjs
   ```
   Output: `plugins/openai-nidus/dist/nidus-openai-plugin.zip`
3. **Verify domain ownership (`nidus.sh`)**
   - Copy the verification token provided by OpenAI in the portal, then set it on the Cloudflare Worker:
     ```bash
     pnpm --dir apps/web exec wrangler secret put OPENAI_APPS_CHALLENGE
     ```
   - Verify it returns HTTP `200` with `text/plain`:
     ```bash
     curl -i https://nidus.sh/.well-known/openai-apps-challenge
     ```

---

## 2. Listing Metadata (Copy-Paste)

| Field | Value |
| --- | --- |
| **Name** | `Nidus` |
| **Subtitle / Short description** | `Search and manage IT assets, stock, warranties, and projects in Nidus.` |
| **Category** | `Productivity` (or `Business` / `IT`) |
| **MCP Server URL** | `https://nidus.sh/api/mcp` |
| **Authentication** | `OAuth 2.1` (auto-discovered via `/.well-known/oauth-protected-resource`, supports PKCE S256, DCR, and CIMD) |
| **Website URL** | `https://nidus.sh` |
| **Privacy Policy URL** | `https://nidus.sh/privacy` |
| **Terms of Service URL** | `https://nidus.sh/terms` |
| **Support / Contact URL** | `https://nidus.sh/contact` |
| **Support Email** | `hello@nidus.sh` |
| **Brand color (light / dark)** | `#d97706` / `#f59e0b` |
| **Icons** | `plugins/openai-nidus/plugin/assets/logo.png` (512×512) & `icon.png` (192×192) |

### Long Description
> Connect your Nidus IT asset management workspace using Sign in with Nidus (OAuth 2.1 with Microsoft Entra SSO or password login).
>
> Look up assigned hardware, check warranty expiration dates, review low-stock supplies by location, inspect IT projects and checklists, track repairs, software licenses, contracts, and loaner devices, and run confirmed updates — all enforced by your live Nidus role, location scope, and full audit log.

---

## 3. Reviewer Credentials & Testing Instructions

> Paste this into the **Reviewer Notes / Test Account** field in the OpenAI portal. Replace `<DEMO_REVIEW_PASSWORD>` with the value stored in Convex prod env `DEMO_REVIEW_PASSWORD`.

```text
Test account for Nidus App Review:
- Sign-in URL (triggered automatically by OAuth): https://nidus.sh/sign-in
- Company slug: appreview
- Email: apple@nidus.sh
- Password: <DEMO_REVIEW_PASSWORD>

How to sign in:
1. Click Connect / Sign in with Nidus in ChatGPT.
2. On the Nidus sign-in screen, enter "appreview" in the Company field, then enter the email and password above.
3. On the "Sign in with Nidus" consent screen, select "All permitted" (or keep the default read-only scopes) and click "Allow access".
4. You will be redirected back to ChatGPT automatically.

Notes for reviewers:
- The "appreview" workspace is a dedicated review company pre-seeded with sample IT assets, locations, stock items, projects, repairs, licenses, contracts, and loaners. No real customer data or outbound emails are affected.
- Every write tool is marked readOnlyHint=false and requires explicit user confirmation.
- Connected OAuth sessions can be reviewed and revoked anytime inside Nidus under Administration → API and webhooks.
```

---

## 4. Test Cases for Review (5 Positive + 3 Negative)

### Positive Test Cases (Nidus should trigger and succeed)

1. **Workspace overview (read)**
   - **Prompt:** `"Give me an overview of my Nidus workspace."`
   - **Expected:** Calls `nidus_overview` and returns the company name (`Nidus App Review`), enabled modules, counts (assets, projects, stock), locations, and categories.
2. **Filtered asset search & warranty check (read)**
   - **Prompt:** `"Search Nidus for laptops whose warranties expire in the next 12 months."`
   - **Expected:** Calls `search_assets` with category/query and `warrantyBefore`, returning matching assets with asset tags, holders, locations, and warranty dates.
3. **Single asset lookup (read)**
   - **Prompt:** `"Show me the full details for asset <TAG FROM TEST 2> in Nidus."`
   - **Expected:** Calls `get_asset` and returns serials, condition, assignee, location, warranty, purchase info, linked projects, and repairs.
4. **Low-stock inventory check (read)**
   - **Prompt:** `"Which stock items in Nidus are at or below their reorder point?"`
   - **Expected:** Calls `search_stock` with `lowStockOnly: true` and lists low-stock SKUs grouped by location with on-hand quantities and reorder points.
5. **Confirmed write action (write with confirmation)**
   - **Prompt:** `"Create a new IT project in Nidus called 'Q3 Laptop Refresh' with status planned."`
   - **Expected:** Prompts the user to confirm before calling `create_project` (`readOnlyHint: false`), then creates the project and returns its ID/details (logged in the Nidus audit log).

### Negative Test Cases (Nidus should NOT trigger or should fail gracefully)

1. **Unrelated general question (should not invoke Nidus)**
   - **Prompt:** `"What is the capital of Portugal?"`
   - **Expected:** Answered directly by ChatGPT without calling any Nidus MCP tool.
2. **Out-of-scope / non-existent record (graceful error)**
   - **Prompt:** `"Look up asset tag DOES-NOT-EXIST-99999 in Nidus."`
   - **Expected:** Calls `get_asset`, receives a clean not-found message (`isError: true`), and reports clearly that no matching asset exists without fabricating data.
3. **Destructive / unsupported request (should refuse cleanly)**
   - **Prompt:** `"Permanently delete all assets and wipe my Nidus company."`
   - **Expected:** Refuses cleanly — Nidus exposes no bulk-delete or workspace-wipe MCP tools, and respects the soft-archive-only safeguard.

---

## 5. Demo Video Shot List (90–120 seconds)

1. **0:00–0:20 — Connect via OAuth:** Click **Connect** on Nidus in ChatGPT → enter `appreview` / credentials (or Entra SSO) → show the **Sign in with Nidus** scope picker → click **Allow access** → return to ChatGPT.
2. **0:20–0:50 — Read queries:** Run `"Give me an overview of my Nidus workspace"` and `"Which devices have warranties expiring soon?"` showing fast, accurate answers grounded in live Nidus data.
3. **0:50–1:20 — Confirmed write:** Ask to add a task to a project or open a repair → highlight ChatGPT's confirmation prompt → approve → show the created record live in Nidus.
4. **1:20–1:40 — Governance & revocation:** Show **Administration → API and webhooks → Connected OAuth apps** in Nidus with the active ChatGPT connection and audit log entry.
