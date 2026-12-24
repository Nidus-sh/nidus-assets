# OpenAI Plugins & ChatGPT Apps Submission Kit — Nidus

The goal is a single Nidus plugin. Users install it, authorize Nidus and use its tools without entering an MCP URL. The publisher connects the hosted service once in the [Plugins dashboard](https://platform.openai.com/plugins).

---

## 1. Prerequisites

1. **Verify your OpenAI Platform organization**
   - Open `https://platform.openai.com/settings/organization/general` and complete **Individual** or **Business** verification.
   - Ensure your user has **Owner** or **Apps Management Write (`api.apps.write`)** permission.
2. **Build the Plugin ZIP**
   ```bash
   node plugins/openai-nidus/build-zip.mjs
   ```
   Choose the archive in `plugins/openai-nidus/dist/` for the intended destination.
   - **Public submission** uses `nidus-openai-plugin.zip`. Upload it to the developer dashboard with the MCP server included in the initial draft. Under **MCPs**, select **nidus → Connect**. Check the URL and OAuth settings, complete domain verification and sign in. Wait for the tool scan and check that `nidus_overview` and `search_assets` are present. See [OpenAI's submission guide](https://developers.openai.com/plugins/deploy/submission).
   - **Local Desktop testing** uses `nidus-desktop.zip`. Desktop 26.1218 rejects server-level `extensions` and skips the server. This archive discovers OAuth from the Nidus authentication challenge. A successful CLI test alone does not verify hosted ChatGPT access.
   - **Private testing with an existing registered app** uses `nidus-hosted.zip`. Set `NIDUS_OPENAI_APP_ID` to the verified Nidus app ID (`asdk_app_…`) for the build command. This optional archive uses a required [app mapping](https://developers.openai.com/plugins/build/plugins) instead of a second server. It works only for accounts with access to that registration. Keep this archive out of public submission.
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

### Verify a single installation

Use a test account with access to the intended registration and no standalone Nidus MCP configuration. Install the plugin and run setup. Confirm that Nidus asks for consent when needed and that the workspace name matches the test account. Run an asset lookup in a new chat and verify the Nidus tool call. Computer Use, browser automation and inventory exports do not count as a successful plugin test.

## 2. Listing Metadata (Copy-Paste)

| Field | Value |
| --- | --- |
| **Name** | `Nidus` |
| **Subtitle / Short description** | `Manage IT assets and inventory` |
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

> Enter credentials only in the secure reviewer fields in the OpenAI portal. Use the dedicated review account. Keep passwords out of the ZIP and review notes.

```text
Test account for Nidus App Review:
- Sign-in URL (triggered automatically by OAuth): https://nidus.sh/sign-in
- Company slug: appreview
- Email: apple@nidus.sh

How to sign in:
1. Click Connect / Sign in with Nidus in ChatGPT.
2. On the Nidus sign-in screen, enter "appreview" in the Company field and use the supplied reviewer credentials.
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
