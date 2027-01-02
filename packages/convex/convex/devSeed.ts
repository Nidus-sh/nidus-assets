/**
 * Local preview demo data. Fills the localhost preview company with a lived-in
 * catalog: people, locations, assets with custody history, stock with
 * movements, tickets, discovery candidates, notifications, and activity.
 *
 * Runs only when the local dev bypass is on (ITAM_LOCAL_DEV_BYPASS and a
 * localhost SITE_URL), and only once per company (it refuses when the company
 * already has assets).
 *
 * A normal password company for dev (no "Continue as local admin"):
 *
 *   pnpm exec convex run devSeed:createDevCompany '{"name":"Acme Demo","slug":"acme","ownerName":"…","ownerEmail":"…"}'
 *   pnpm exec convex run devSeed:run '{"slug":"acme"}'
 *
 * createDevCompany prints the owner's temporary password once; the owner must
 * change it at first sign-in. Without a slug, `run` seeds the local preview
 * company after a local admin sign-in.
 */
import { LOCAL_DEV_ADMIN_EMAIL, LOCAL_PREVIEW_SLUG } from "@itam/shared";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import { localDevBypassEnabled } from "./lib/localDevBypass";
import { hashPassword } from "./lib/password";
import { provisionCompany } from "./lib/provisionCompany";
import { generateTemporaryPassword } from "./lib/tempPassword";
import { signupPolicy } from "./lib/tenets";
import { purgeAuthUser } from "./lib/authCleanup";
import { releaseSlug } from "./tenantLifecycle";
import { seedCompanyData, seedIdentities } from "./lib/demoSeed";
import { internal } from "./_generated/api";

/**
 * Dev only: a password company with an Admin owner, the same way the operator
 * console provisions one (temporary password, must change at first sign-in).
 * The plaintext is generated here, hashed before the mutation, and returned once.
 */
export const createDevCompany = internalAction({
  args: { name: v.string(), slug: v.string(), ownerName: v.string(), ownerEmail: v.string() },
  handler: async (ctx, args): Promise<{ slug: string; ownerEmail: string; temporaryPassword: string }> => {
    if (!localDevBypassEnabled()) {
      throw new Error("createDevCompany only runs on a dev deployment (ITAM_LOCAL_DEV_BYPASS and a localhost SITE_URL).");
    }
    const temporaryPassword = generateTemporaryPassword();
    const created: { slug: string; ownerEmail: string } = await ctx.runMutation(internal.devSeed.createDevCompanyWithHash, {
      ...args,
      ownerPasswordHash: await hashPassword(temporaryPassword),
    });
    return { ...created, temporaryPassword };
  },
});

/**
 * Dev only: permanently deletes a company the same way the operator console
 * does (archive, release the subdomain, then `tenantLifecycle.deleteBatch` a
 * batch at a time), without an operator session. `confirmSlug` must repeat
 * the slug.
 *
 *   pnpm exec convex run devSeed:deleteDevCompany '{"slug":"demo","confirmSlug":"demo"}'
 */
export const deleteDevCompany = internalMutation({
  args: { slug: v.string(), confirmSlug: v.string() },
  handler: async (ctx, args) => {
    if (!localDevBypassEnabled()) {
      throw new Error("deleteDevCompany only runs on a dev deployment (ITAM_LOCAL_DEV_BYPASS and a localhost SITE_URL).");
    }
    const slug = args.slug.trim().toLowerCase();
    if (args.confirmSlug.trim().toLowerCase() !== slug) throw new Error(`Type "${slug}" again as confirmSlug.`);
    const company = await ctx.db
      .query("tenants")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!company) throw new Error(`No company "${slug}".`);
    const now = Date.now();
    if (company.status !== "archived") {
      await ctx.db.patch(company._id, { status: "archived", archivedAt: now, archivedFromStatus: company.status, updatedAt: now });
    }
    await releaseSlug(ctx, { ...company, status: "archived" }, now);
    await ctx.db.patch(company._id, { deletionStartedAt: company.deletionStartedAt ?? now, deletionDeletedRows: company.deletionDeletedRows ?? 0, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.tenantLifecycle.deleteBatch, { tenantId: company._id });
    return { started: true, slug, name: company.name };
  },
});

export const createDevCompanyWithHash = internalMutation({
  args: { name: v.string(), slug: v.string(), ownerName: v.string(), ownerEmail: v.string(), ownerPasswordHash: v.string() },
  handler: async (ctx, args) => {
    if (!localDevBypassEnabled()) throw new Error("createDevCompany only runs on a dev deployment.");
    const policy = await signupPolicy(ctx);
    const created = await provisionCompany(
      ctx,
      {
        name: args.name,
        slug: args.slug,
        ssoAddonEnabled: false,
        ownerPasswordHash: args.ownerPasswordHash,
        mustChangePassword: true,
        primaryContactName: args.ownerName,
        primaryContactEmail: args.ownerEmail,
        // No billing: dev companies are legacy (unlimited), as the old "internal" label was.
      },
      { apexDomain: policy.apexDomain },
    );
    if (!created.ownerUserId) throw new Error("The owner sign-in was not created.");
    return { slug: created.slug, ownerEmail: args.ownerEmail.trim().toLowerCase() };
  },
});

export const run = internalMutation({
  args: { force: v.optional(v.boolean()), slug: v.optional(v.string()) },
  handler: async (ctx, args) => {
    if (!localDevBypassEnabled()) {
      throw new Error("devSeed only runs with ITAM_LOCAL_DEV_BYPASS=true and a localhost SITE_URL.");
    }
    const slug = args.slug?.trim().toLowerCase() || LOCAL_PREVIEW_SLUG;
    const company = await ctx.db
      .query("tenants")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!company) {
      throw new Error(slug === LOCAL_PREVIEW_SLUG
        ? "No local preview company yet. Sign in once with 'Continue as local admin', then rerun."
        : `No company "${slug}". Run devSeed:createDevCompany first.`);
    }
    const tenantId = company._id;
    const existingAsset = await ctx.db
      .query("assets")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId))
      .first();
    if (existingAsset && !args.force) {
      throw new Error("The preview company already has assets. Pass {\"force\": true} to add another batch anyway.");
    }
    const admin = (
      await ctx.db
        .query("users")
        .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
        .collect()
    ).find((user) => (company.ownerUserId ? user._id === company.ownerUserId : user.email?.toLowerCase() === LOCAL_DEV_ADMIN_EMAIL));
    if (!admin) {
      throw new Error("Admin user not found in the company.");
    }

    return await seedCompanyData(ctx, tenantId, admin, { directory: "sync" });
  },
});

/**
 * One-off for a company seeded before people came from the fake directory:
 * moves each seeded account onto a fake-directory identity, renames assets
 * named after their old holder, and removes the stale directory rows. Run
 * directory:syncAll afterwards to link and refresh them.
 */
export const adoptFakeDirectory = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!localDevBypassEnabled()) throw new Error("devSeed only runs with the local dev bypass.");
    const company = await ctx.db
      .query("tenants")
      .withIndex("by_slug", (q) => q.eq("slug", LOCAL_PREVIEW_SLUG))
      .unique();
    if (!company) throw new Error("No local preview company.");
    const tenantId = company._id;
    const users = (
      await ctx.db
        .query("users")
        .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
        .collect()
    )
      .filter((user) => user.betterAuthUserId.startsWith("seed:"))
      .sort((a, b) => a._creationTime - b._creationTime);
    const identities = seedIdentities(users.length);
    const code = (name: string) => {
      const [first = "", last = ""] = name.split(" ");
      return `${first.toUpperCase()}${last.charAt(0).toUpperCase()}`;
    };
    let moved = 0;
    let renamed = 0;
    for (const [index, user] of users.entries()) {
      const identity = identities[index];
      if (!identity || user.entraObjectId === identity.id) continue;
      const oldCode = code(user.displayName);
      const newCode = code(identity.displayName);
      await ctx.db.patch(user._id, {
        betterAuthUserId: `seed:${identity.id}`,
        entraObjectId: identity.id,
        email: identity.mail,
        displayName: identity.displayName,
        userPrincipalName: identity.userPrincipalName,
        department: identity.department,
        jobTitle: identity.jobTitle,
        updatedAt: Date.now(),
      });
      moved += 1;
      const held = await ctx.db
        .query("assets")
        .withIndex("by_company_and_assignee", (q) => q.eq("tenantId", tenantId).eq("assigneeId", user._id))
        .collect();
      for (const asset of held) {
        if (!asset.name.endsWith(`-${oldCode}`)) continue;
        const name = asset.name.slice(0, -oldCode.length) + newCode;
        await ctx.db.patch(asset._id, { name, searchText: asset.searchText.replace(asset.name, name) });
        renamed += 1;
      }
    }
    let removed = 0;
    const rows = await ctx.db
      .query("directoryPeople")
      .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
      .collect();
    for (const row of rows) {
      if (row.entraObjectId.startsWith("00000000-0000-4000-8000-") || row.entraObjectId.startsWith("00000000-0000-4000-9000-")) {
        await ctx.db.delete(row._id);
        removed += 1;
      }
    }
    return { moved, renamed, removed };
  },
});

/**
 * Dev only: permanently delete the `local-preview` company (and its users,
 * Better Auth accounts and data) with the same scheduled batches as an
 * operator delete. The operator console refuses this company, so it lives here.
 */
export const deleteLocalPreview = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!localDevBypassEnabled()) throw new Error("deleteLocalPreview only runs on a dev deployment.");
    const company = await ctx.db
      .query("tenants")
      .withIndex("by_slug", (q) => q.eq("slug", LOCAL_PREVIEW_SLUG))
      .unique();
    if (!company) return { started: false, reason: "No local preview company." };
    const now = Date.now();
    await ctx.db.patch(company._id, {
      status: "archived",
      deletionStartedAt: company.deletionStartedAt ?? now,
      deletionDeletedRows: company.deletionDeletedRows ?? 0,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.tenantLifecycle.deleteBatch, { tenantId: company._id });
    return { started: true, tenantId: company._id };
  },
});

/**
 * Dev only: remove the retired fixed local operator
 * (`local-operator@nidus.localhost`), its passkeys and email tokens, and its
 * Better Auth sign-in. Audit rows keep their operator id as history.
 */
export const deleteLocalOperator = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!localDevBypassEnabled()) throw new Error("deleteLocalOperator only runs on a dev deployment.");
    const email = "local-operator@nidus.localhost";
    const operator = (await ctx.db.query("platformOperators").collect()).find((row) => row.email === email);
    if (!operator) return { deleted: false, reason: "No local operator." };
    for (const passkey of await ctx.db.query("platformPasskeys").withIndex("by_operator", (q) => q.eq("operatorId", operator._id)).collect()) {
      await ctx.db.delete(passkey._id);
    }
    for (const token of await ctx.db.query("emailTokens").withIndex("by_operator_and_purpose", (q) => q.eq("operatorId", operator._id)).collect()) {
      await ctx.db.delete(token._id);
    }
    const authPurged = operator.betterAuthUserId ? await purgeAuthUser(ctx, operator.betterAuthUserId) : true;
    await ctx.db.delete(operator._id);
    return { deleted: true, authPurged };
  },
});

const RESEED_BATCH = 200;

async function deleteBatchRows(ctx: MutationCtx, rows: { _id: Id<any> }[]) {
  for (const row of rows) {
    await ctx.db.delete(row._id);
  }
  return rows.length;
}

const RESEED_STEPS: Array<{
  table: string;
  run: (ctx: MutationCtx, id: Id<"tenants">) => Promise<number>;
}> = [
  { table: "invoiceExtractions", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("invoiceExtractions").withIndex("by_company_invoice", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "invoiceAssetLinks", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("invoiceAssetLinks").withIndex("by_company_invoice_asset", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "invoiceStockLinks", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("invoiceStockLinks").withIndex("by_company_invoice_stock", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "purchaseOrders", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("purchaseOrders").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "invoices", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("invoices").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "countLines", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("countLines").withIndex("by_company_session_line", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "countSessions", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("countSessions").withIndex("by_company_and_client_key", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "discrepancies", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("discrepancies").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "ticketAssetLinks", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("ticketAssetLinks").withIndex("by_company_ticket_asset", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "tickets", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("tickets").withIndex("by_company_and_freshdesk", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "reliabilityReviews", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("reliabilityReviews").withIndex("by_company_and_asset", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "acknowledgments", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("acknowledgments").withIndex("by_company_user_status", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "staffReceipts", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("staffReceipts").withIndex("by_company_and_requested", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "handoffTemplates", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("handoffTemplates").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "returnReceipts", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("returnReceipts").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "remoteReturns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("remoteReturns").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "equipmentRequests", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("equipmentRequests").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "bugReports", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("bugReports").withIndex("by_tenant_and_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "exportJobs", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("exportJobs").withIndex("by_company_user_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "attachments", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("attachments").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "saasReviews", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("saasReviews").withIndex("by_app", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "saasActivity", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("saasActivity").withIndex("by_app", (q) => q.eq("tenantId", id)).take(80)) },
  { table: "saasApps", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("saasApps").withIndex("by_snapshot", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "custodyAssignments", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("custodyAssignments").withIndex("by_company_asset_status", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "scheduledCheckouts", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("scheduledCheckouts").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetTransfers", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetTransfers").withIndex("by_company_and_asset", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetTagAliases", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetTagAliases").withIndex("by_company_and_tag", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetSerials", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetSerials").withIndex("by_company_and_serial", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetSourceRecords", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetSourceRecords").withIndex("by_company_source_external", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "discoveryApprovals", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("discoveryApprovals").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "discoveryCandidates", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("discoveryCandidates").withIndex("by_company_source_external", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetDisposals", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetDisposals").withIndex("by_company_and_day", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetPhotoExtractions", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetPhotoExtractions").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "contractExtractions", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("contractExtractions").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "contractAssets", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("contractAssets").withIndex("by_company_and_asset", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "contracts", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("contracts").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "costCenterBudgets", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("costCenterBudgets").withIndex("by_company_year", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "saasSavingsRuns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("saasSavingsRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "hardwareReplacementRuns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("hardwareReplacementRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "csvImportAssistRuns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("csvImportAssistRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "gusActionPlans", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("gusActionPlans").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "ticketSummaryRuns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("ticketSummaryRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "monthlyExecutiveSummaries", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("monthlyExecutiveSummaries").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "invoicePoMatchRuns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("invoicePoMatchRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "projectPlanDrafts", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("projectPlanDrafts").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "savedViews", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("savedViews").withIndex("by_company_and_kind", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "labelSettings", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("labelSettings").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "auditAttestations", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("auditAttestations").withIndex("by_company_and_campaign", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "auditCampaigns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("auditCampaigns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "aiGovernanceRuns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("aiGovernanceRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "aiToolsRegistry", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("aiToolsRegistry").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "fleetHygieneRuns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("fleetHygieneRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "stockForecastRuns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("stockForecastRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetRelations", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetRelations").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "componentAssignments", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("componentAssignments").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetComponents", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetComponents").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "maintenanceSchedules", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("maintenanceSchedules").withIndex("by_company_active", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "catalogItems", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("catalogItems").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "shipments", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("shipments").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "automationRuns", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("automationRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "automationRules", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("automationRules").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetTelemetry", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetTelemetry").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetInstalledSoftware", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetInstalledSoftware").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "licenseSeats", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("licenseSeats").withIndex("by_company_and_user", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "softwareLicenses", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("softwareLicenses").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  {
    table: "lifecycleChecklists",
    run: async (ctx, id) => {
      const lists = await ctx.db.query("lifecycleChecklists").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(25);
      let deleted = 0;
      for (const list of lists) {
        const tasks = await ctx.db.query("lifecycleTasks").withIndex("by_checklist", (q) => q.eq("checklistId", list._id)).collect();
        for (const task of tasks) {
          await ctx.db.delete(task._id);
          deleted += 1;
        }
        await ctx.db.delete(list._id);
        deleted += 1;
      }
      return deleted;
    },
  },
  { table: "lifecycleTemplates", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("lifecycleTemplates").withIndex("by_company_and_kind", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "kits", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("kits").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "loans", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("loans").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "loanerAssets", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("loanerAssets").withIndex("by_company", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "rmaClaims", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("rmaClaims").withIndex("by_company_and_opened", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "maintenanceRecords", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("maintenanceRecords").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "mileageTrips", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("mileageTrips").withIndex("by_company_and_day", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "mileageRates", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("mileageRates").withIndex("by_company_and_from", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "timeEntries", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("timeEntries").withIndex("by_company_and_day", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "vehicles", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("vehicles").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "projectLinks", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("projectLinks").withIndex("by_company_kind_target", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "projectTasks", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("projectTasks").withIndex("by_company_assignee_done", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "projects", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("projects").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "reportSchedules", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("reportSchedules").withIndex("by_company_owner", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assets", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assets").withIndex("by_company_and_tag", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "stockMovements", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("stockMovements").withIndex("by_company_and_item", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "stockBalances", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("stockBalances").withIndex("by_company_item_location", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "stockItems", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("stockItems").withIndex("by_company_and_sku", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "assetModels", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("assetModels").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "recordFieldDefinitions", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("recordFieldDefinitions").withIndex("by_company_kind", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "categoryFields", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("categoryFields").withIndex("by_company_category_key", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "categories", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("categories").withIndex("by_company_and_slug", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "locations", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("locations").withIndex("by_company_and_parent", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "vendors", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("vendors").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "notifications", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("notifications").withIndex("by_company_user_read", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "directoryPeople", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("directoryPeople").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  { table: "auditEvents", run: async (ctx, id) => deleteBatchRows(ctx, await ctx.db.query("auditEvents").withIndex("by_company_and_created", (q) => q.eq("tenantId", id)).take(RESEED_BATCH)) },
  {
    // Remove only seeded placeholder users so real sign-ins and owner credentials stay intact.
    table: "users",
    run: async (ctx, id) => {
      const rows = (
        await ctx.db.query("users").withIndex("by_tenant", (q) => q.eq("tenantId", id)).collect()
      ).filter((user) => user.betterAuthUserId.startsWith("seed:"));
      return await deleteBatchRows(ctx, rows.slice(0, RESEED_BATCH));
    },
  },
];

/**
 * Dev only: wipe a company's seeded catalog and module rows in place (keeping
 * the company, its branding, modules, owner, and real logins intact) and
 * re-run `devSeed:run`.
 *
 *   pnpm exec convex run devSeed:reseed '{"slug":"acme"}'
 */
export const reseed = internalMutation({
  args: { slug: v.optional(v.string()) },
  handler: async (ctx, args) => {
    if (!localDevBypassEnabled()) {
      throw new Error("devSeed:reseed only runs with ITAM_LOCAL_DEV_BYPASS=true and a localhost SITE_URL.");
    }
    const slug = args.slug?.trim().toLowerCase() || LOCAL_PREVIEW_SLUG;
    const company = await ctx.db
      .query("tenants")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!company) {
      throw new Error(`No company "${slug}".`);
    }
    await ctx.scheduler.runAfter(0, internal.devSeed.reseedBatch, { tenantId: company._id, slug });
    return { started: true, slug, tenantId: company._id };
  },
});

export const reseedBatch = internalMutation({
  args: { tenantId: v.id("tenants"), slug: v.string() },
  handler: async (ctx, args) => {
    if (!localDevBypassEnabled()) {
      throw new Error("devSeed:reseedBatch only runs with ITAM_LOCAL_DEV_BYPASS=true and a localhost SITE_URL.");
    }
    for (const step of RESEED_STEPS) {
      const deleted = await step.run(ctx, args.tenantId);
      if (deleted > 0) {
        await ctx.scheduler.runAfter(0, internal.devSeed.reseedBatch, args);
        return { done: false, table: step.table, deleted };
      }
    }
    await ctx.scheduler.runAfter(0, internal.devSeed.run, { slug: args.slug });
    return { done: true, reseeded: args.slug };
  },
});
