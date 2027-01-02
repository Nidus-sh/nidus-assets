import { LOCAL_PREVIEW_SLUG } from "@itam/shared";
import { v } from "convex/values";
import { deleteTenantFiles } from "./lib/files";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { authUserIsExclusive, purgeAuthUser, revokeAuthSessions } from "./lib/authCleanup";
import { companyBySlug, requireSlug } from "./lib/company";
import { itamError } from "./lib/errors";
import { companyBySlugUnsafe, requireReadyOperator } from "./platform";

/**
 * Operator tenant lifecycle: archive (reversible), restore, release the
 * subdomain, and permanent delete. Delete runs as small scheduled batches so
 * no single transaction gets large, and every batch is safe to re-run.
 */

const ROW_BATCH = 200;
const USER_BATCH = 10;
const SESSION_USER_BATCH = 25;
const KEY_BATCH = 200;
const STATE_SCAN = 500;

/** Slug placeholder for a released subdomain. Fails the slug pattern, so no host routes to it. */
export function releasedSlugFor(tenantId: Id<"tenants">) {
  return `released.${tenantId}`;
}

/** The subdomain people know this company by, even after it is released. */
export function displaySlug(company: Doc<"tenants">) {
  return company.originalSlug ?? company.slug;
}

async function operatorCompany(ctx: MutationCtx, slug: string) {
  const { operator } = await requireReadyOperator(ctx);
  const company = await companyBySlugUnsafe(ctx, slug);
  if (!company) {
    throw itamError("NOT_FOUND", "Company was not found.");
  }
  if (company.slug === LOCAL_PREVIEW_SLUG) {
    throw itamError("BAD_REQUEST", "The localhost preview company is not managed here.");
  }
  return { operator, company };
}

/** Lets the console tell "deleted" apart from an error once a delete finishes. */
export const tenantExists = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    await requireReadyOperator(ctx);
    return (await companyBySlugUnsafe(ctx, args.slug)) !== null;
  },
});

/** Clears sign-in throttles and OAuth states keyed by a subdomain so a new owner starts clean. */
async function clearSlugKeyedRows(ctx: MutationCtx, slug: string) {
  for (const prefix of [`company-sign-in:email:${slug}:`, `owner-sign-in:email:${slug}:`]) {
    const rows = await ctx.db
      .query("authAttemptWindows")
      .withIndex("by_key", (q) => q.gte("key", prefix).lt("key", `${prefix}\uffff`))
      .take(KEY_BATCH);
    for (const row of rows) {
      await ctx.db.delete(row._id);
    }
  }
  // OAuth states live 15 minutes and have no slug index; a bounded scan is enough.
  const states = await ctx.db.query("signInStates").take(STATE_SCAN);
  for (const state of states) {
    if (state.slug === slug) {
      await ctx.db.delete(state._id);
    }
  }
}

export async function releaseSlug(ctx: MutationCtx, company: Doc<"tenants">, now: number) {
  if (company.slugReleasedAt) {
    return company.originalSlug ?? company.slug;
  }
  const original = company.slug;
  await ctx.db.patch(company._id, {
    slug: releasedSlugFor(company._id),
    originalSlug: original,
    slugReleasedAt: now,
    updatedAt: now,
  });
  await clearSlugKeyedRows(ctx, original);
  return original;
}

export const archiveTenant = mutation({
  args: { slug: v.string(), releaseSlug: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { operator, company } = await operatorCompany(ctx, args.slug);
    if (company.status === "archived") {
      throw itamError("BAD_REQUEST", "This company is already archived.");
    }
    const now = Date.now();
    const fromStatus = company.status;
    await ctx.db.patch(company._id, {
      status: "archived",
      archivedAt: now,
      archivedByOperatorId: operator._id,
      archivedFromStatus: fromStatus,
      updatedAt: now,
    });
    const released = args.releaseSlug === true;
    if (released) {
      await releaseSlug(ctx, company, now);
    }
    await ctx.scheduler.runAfter(0, internal.tenantLifecycle.revokeSessionsBatch, {
      tenantId: company._id,
      cursor: null,
    });
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: "platform.company_archived",
      entityTable: "tenants",
      entityId: company._id,
      beforeJson: JSON.stringify({ status: fromStatus }),
      afterJson: JSON.stringify({ status: "archived", slug: company.slug, slugReleased: released }),
    });
    const after = await ctx.db.get(company._id);
    return { slug: after?.slug ?? company.slug, slugReleased: released };
  },
});

export const releaseSubdomain = mutation({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const { operator, company } = await operatorCompany(ctx, args.slug);
    if (company.status !== "archived") {
      throw itamError("BAD_REQUEST", "Archive this company before releasing its subdomain.");
    }
    if (company.slugReleasedAt) {
      throw itamError("BAD_REQUEST", "This subdomain was already released.");
    }
    const original = await releaseSlug(ctx, company, Date.now());
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: "platform.company_slug_released",
      entityTable: "tenants",
      entityId: company._id,
      afterJson: JSON.stringify({ slug: original }),
    });
    return { slug: releasedSlugFor(company._id), originalSlug: original };
  },
});

export const restoreTenant = mutation({
  args: { slug: v.string(), newSlug: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { operator, company } = await operatorCompany(ctx, args.slug);
    if (company.status !== "archived") {
      throw itamError("BAD_REQUEST", "Only an archived company can be restored.");
    }
    if (company.deletionStartedAt) {
      throw itamError("BAD_REQUEST", "This company is being deleted and cannot be restored.");
    }
    let slug = company.slug;
    if (company.slugReleasedAt) {
      const wanted = args.newSlug?.trim() ? args.newSlug : (company.originalSlug ?? "");
      slug = requireSlug(wanted);
      const holder = await companyBySlug(ctx, slug);
      if (holder && holder._id !== company._id) {
        throw itamError(
          "BAD_REQUEST",
          `The subdomain "${slug}" now belongs to another company. Restore under a new subdomain.`,
        );
      }
    } else if (args.newSlug?.trim() && requireSlug(args.newSlug) !== company.slug) {
      throw itamError("BAD_REQUEST", "This company still holds its subdomain. Restore it without a new one.");
    }
    const now = Date.now();
    const status = company.archivedFromStatus ?? "active";
    await ctx.db.patch(company._id, {
      status,
      slug,
      archivedAt: undefined,
      archivedByOperatorId: undefined,
      archivedFromStatus: undefined,
      originalSlug: undefined,
      slugReleasedAt: undefined,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: company._id,
      actorOperatorId: operator._id,
      action: "platform.company_restored",
      entityTable: "tenants",
      entityId: company._id,
      beforeJson: JSON.stringify({ status: "archived", slug: company.originalSlug ?? company.slug }),
      afterJson: JSON.stringify({ status, slug }),
    });
    return { slug, status };
  },
});

export const deleteTenantPermanently = mutation({
  args: { slug: v.string(), confirmSlug: v.string() },
  handler: async (ctx, args) => {
    const { operator, company } = await operatorCompany(ctx, args.slug);
    if (company.status !== "archived") {
      throw itamError("BAD_REQUEST", "Archive this company before deleting it.");
    }
    const shown = displaySlug(company);
    if (args.confirmSlug.trim().toLowerCase() !== shown) {
      throw itamError("BAD_REQUEST", `Type "${shown}" to confirm deletion.`);
    }
    if (company.deletionStartedAt) {
      await ctx.scheduler.runAfter(0, internal.tenantLifecycle.deleteBatch, { tenantId: company._id });
      return { started: false, slug: shown };
    }
    const now = Date.now();
    await releaseSlug(ctx, company, now);
    await ctx.db.patch(company._id, {
      deletionStartedAt: now,
      deletionByOperatorId: operator._id,
      deletionDeletedRows: 0,
      updatedAt: now,
    });
    // No tenantId: this record must outlive the company's own audit rows.
    await writeAudit(ctx, {
      actorOperatorId: operator._id,
      action: "platform.company_deletion_started",
      entityTable: "tenants",
      entityId: company._id,
      afterJson: JSON.stringify({ slug: shown, name: company.name }),
    });
    await ctx.scheduler.runAfter(0, internal.tenantLifecycle.deleteBatch, { tenantId: company._id });
    return { started: true, slug: shown };
  },
});

/** Re-queues a deletion that stopped (for example after a deploy). Safe to call any time. */
export const resumeTenantDeletion = mutation({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const { company } = await operatorCompany(ctx, args.slug);
    if (!company.deletionStartedAt) {
      throw itamError("BAD_REQUEST", "This company is not being deleted.");
    }
    await ctx.scheduler.runAfter(0, internal.tenantLifecycle.deleteBatch, { tenantId: company._id });
    return { resumed: true };
  },
});

/** Ends Better Auth sessions for every user of an archived company, a page at a time. */
export const revokeSessionsBatch = internalMutation({
  args: { tenantId: v.id("tenants"), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "archived") {
      return { done: true };
    }
    const page = await ctx.db
      .query("users")
      .withIndex("by_tenant", (q) => q.eq("tenantId", args.tenantId))
      .paginate({ numItems: SESSION_USER_BATCH, cursor: args.cursor });
    for (const user of page.page) {
      if (await authUserIsExclusive(ctx, user.betterAuthUserId, user._id)) {
        await revokeAuthSessions(ctx, user.betterAuthUserId);
      }
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.tenantLifecycle.revokeSessionsBatch, {
        tenantId: args.tenantId,
        cursor: page.continueCursor,
      });
    }
    return { done: page.isDone };
  },
});

type Step = {
  table: string;
  run: (ctx: MutationCtx, tenantId: Id<"tenants">) => Promise<{ deleted: number; more: boolean }>;
};

/** Deletes up to ROW_BATCH rows the query returns; `more` means the table may have rows left. */
async function deleteRows(ctx: MutationCtx, rows: { _id: Id<any> }[]) {
  for (const row of rows) {
    await ctx.db.delete(row._id);
  }
  return { deleted: rows.length, more: rows.length > 0 };
}

const STEPS: Step[] = [
  {
    // First, so nobody can sign in while the rest is removed.
    table: "users",
    run: async (ctx, tenantId) => {
      const rows = await ctx.db.query("users").withIndex("by_tenant", (q) => q.eq("tenantId", tenantId)).take(USER_BATCH);
      let deleted = 0;
      for (const user of rows) {
        if (await authUserIsExclusive(ctx, user.betterAuthUserId, user._id)) {
          if (!(await purgeAuthUser(ctx, user.betterAuthUserId))) {
            return { deleted, more: true };
          }
        }
        await ctx.db.delete(user._id);
        deleted += 1;
      }
      return { deleted, more: rows.length > 0 };
    },
  },
  // Credentials and sign-in tokens next, so nothing can reach the company's data.
  { table: "companyPasskeys", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("companyPasskeys").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "emailTokens", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("emailTokens").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "pushDevices", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("pushDevices").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "apiRateShards", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("apiRateShards").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "apiKeys", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("apiKeys").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "scimTokens", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("scimTokens").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "scimGroups", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("scimGroups").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "webhookDeliveries", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("webhookDeliveries").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "webhookEndpoints", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("webhookEndpoints").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "signupRequests", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("signupRequests").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "companyCredentials", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("companyCredentials").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "ownerRecovery", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("ownerRecovery").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "saasSettings", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("saasSettings").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "saasApps", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("saasApps").withIndex("by_snapshot", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "saasActivity", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("saasActivity").withIndex("by_app", (q) => q.eq("tenantId", id)).take(80)) },
  { table: "saasReviews", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("saasReviews").withIndex("by_app", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "saasSavingsRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("saasSavingsRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "hardwareReplacementRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("hardwareReplacementRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "csvImportAssistRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("csvImportAssistRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "gusActionPlans", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("gusActionPlans").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "ticketSummaryRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("ticketSummaryRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "monthlyExecutiveSummaries", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("monthlyExecutiveSummaries").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "invoicePoMatchRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("invoicePoMatchRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "projectPlanDrafts", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("projectPlanDrafts").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "integrationConfigs", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("integrationConfigs").withIndex("by_company_and_provider", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "integrationSyncRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("integrationSyncRuns").withIndex("by_company_provider_started", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "networkScanners", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("networkScanners").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "userRoleGrants", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("userRoleGrants").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "userGroupMemberships", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("userGroupMemberships").withIndex("by_company_and_group", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "entraGroupRoleMappings", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("entraGroupRoleMappings").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  {
    table: "attachments",
    run: async (ctx, id) => {
      const rows = await ctx.db.query("attachments").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH);
      for (const row of rows) {
        if (row.storageId) {
          await deleteStorage(ctx, row.storageId);
        }
        await ctx.db.delete(row._id);
      }
      return { deleted: rows.length, more: rows.length > 0 };
    },
  },
  { table: "costCenterBudgets", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("costCenterBudgets").withIndex("by_company_year", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "aiSettings", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("aiSettings").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "bugReports", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("bugReports").withIndex("by_tenant_and_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "equipmentRequests", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("equipmentRequests").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "clientErrors", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("clientErrors").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "reportSchedules", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("reportSchedules").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  {
    table: "exportJobs",
    run: async (ctx, id) => {
      const rows = await ctx.db.query("exportJobs").withIndex("by_company_user_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH);
      for (const row of rows) {
        if (row.storageId) {
          await deleteStorage(ctx, row.storageId);
        }
        await ctx.db.delete(row._id);
      }
      return { deleted: rows.length, more: rows.length > 0 };
    },
  },
  { table: "invoiceExtractions", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("invoiceExtractions").withIndex("by_company_invoice", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "invoiceAssetLinks", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("invoiceAssetLinks").withIndex("by_company_and_invoice", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "invoiceStockLinks", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("invoiceStockLinks").withIndex("by_company_and_invoice", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "purchaseOrders", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("purchaseOrders").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  {
    table: "invoices",
    run: async (ctx, id) => {
      const rows = await ctx.db.query("invoices").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH);
      for (const row of rows) {
        // R2 files go with the company prefix at the end; only legacy Convex files are deleted here.
        if (row.storageId) {
          await deleteStorage(ctx, row.storageId);
        }
        await ctx.db.delete(row._id);
      }
      return { deleted: rows.length, more: rows.length > 0 };
    },
  },
  { table: "countLines", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("countLines").withIndex("by_company_session_line", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "countSessions", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("countSessions").withIndex("by_company_and_client_key", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "discrepancies", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("discrepancies").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "ticketAssetLinks", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("ticketAssetLinks").withIndex("by_company_ticket_asset", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "tickets", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("tickets").withIndex("by_company_and_freshdesk", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "reliabilityReviews", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("reliabilityReviews").withIndex("by_company_and_asset", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "custodyAssignments", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("custodyAssignments").withIndex("by_company_asset_status", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "scheduledCheckouts", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("scheduledCheckouts").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "staffReceipts", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("staffReceipts").withIndex("by_company_and_requested", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "handoffTemplates", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("handoffTemplates").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "acknowledgments", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("acknowledgments").withIndex("by_company_user_status", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "assetTransfers", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assetTransfers").withIndex("by_company_and_asset", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "assetTagAliases", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assetTagAliases").withIndex("by_company_and_tag", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "assetSerials", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assetSerials").withIndex("by_company_and_serial", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "assetSourceRecords", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assetSourceRecords").withIndex("by_company_source_external", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "discoveryApprovals", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("discoveryApprovals").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "discoveryCandidates", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("discoveryCandidates").withIndex("by_company_source_external", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  // Optional modules. Children before parents, all before assets.
  { table: "lifecycleTasks", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("lifecycleTasks").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "remoteReturns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("remoteReturns").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "returnReceipts", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("returnReceipts").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "lifecycleChecklists", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("lifecycleChecklists").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "lifecycleTemplates", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("lifecycleTemplates").withIndex("by_company_and_kind", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "kits", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("kits").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "licenseSeats", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("licenseSeats").withIndex("by_company_and_asset", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "softwareLicenses", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("softwareLicenses").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  {
    table: "contractExtractions",
    run: async (ctx, id) => {
      const rows = await ctx.db.query("contractExtractions").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH);
      for (const row of rows) {
        if (row.storageId) {
          await deleteStorage(ctx, row.storageId);
        }
        await ctx.db.delete(row._id);
      }
      return { deleted: rows.length, more: rows.length > 0 };
    },
  },
  {
    table: "assetPhotoExtractions",
    run: async (ctx, id) => {
      const rows = await ctx.db.query("assetPhotoExtractions").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH);
      for (const row of rows) {
        if (row.storageId) {
          await deleteStorage(ctx, row.storageId);
        }
        await ctx.db.delete(row._id);
      }
      return { deleted: rows.length, more: rows.length > 0 };
    },
  },
  { table: "contractAssets", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("contractAssets").withIndex("by_company_and_asset", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "contracts", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("contracts").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "projectTasks", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("projectTasks").withIndex("by_company_assignee_done", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "projectLinks", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("projectLinks").withIndex("by_company_kind_target", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "mileageTrips", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("mileageTrips").withIndex("by_company_and_day", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "timeEntries", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("timeEntries").withIndex("by_company_and_day", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "projects", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("projects").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "vehicles", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("vehicles").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "mileageRates", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("mileageRates").withIndex("by_company_and_from", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "rmaClaims", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("rmaClaims").withIndex("by_company_and_opened", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "maintenanceRecords", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("maintenanceRecords").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  // Certificate files are under the company's R2 prefix, removed at the end.
  { table: "assetDisposals", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assetDisposals").withIndex("by_company_and_day", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "loans", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("loans").withIndex("by_company_and_status", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "loanerAssets", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("loanerAssets").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "assets", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assets").withIndex("by_company_and_tag", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "stockMovements", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("stockMovements").withIndex("by_company_and_item", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "stockBalances", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("stockBalances").withIndex("by_company_item_location", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "stockItems", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("stockItems").withIndex("by_company_and_sku", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "assetModels", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assetModels").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "recordFieldDefinitions", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("recordFieldDefinitions").withIndex("by_company_kind", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "categoryFields", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("categoryFields").withIndex("by_company_category_key", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "categories", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("categories").withIndex("by_company_and_slug", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "locations", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("locations").withIndex("by_company_and_parent", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "vendors", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("vendors").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "notifications", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("notifications").withIndex("by_company_user_read", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "notificationDeliveries", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("notificationDeliveries").withIndex("by_company_and_user", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "alertRules", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("alertRules").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "savedReports", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("savedReports").withIndex("by_company_and_owner", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "savedViews", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("savedViews").withIndex("by_company_and_kind", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "labelSettings", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("labelSettings").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "auditAttestations", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("auditAttestations").withIndex("by_company_and_campaign", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "auditCampaigns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("auditCampaigns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "aiGovernanceRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("aiGovernanceRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "aiToolsRegistry", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("aiToolsRegistry").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "fleetHygieneRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("fleetHygieneRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "stockForecastRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("stockForecastRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "assetRelations", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assetRelations").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "componentAssignments", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("componentAssignments").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "assetComponents", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assetComponents").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "maintenanceSchedules", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("maintenanceSchedules").withIndex("by_company_active", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "catalogItems", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("catalogItems").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "shipments", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("shipments").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "automationRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("automationRuns").withIndex("by_company_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "automationRules", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("automationRules").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "assetTelemetry", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assetTelemetry").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "assetInstalledSoftware", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("assetInstalledSoftware").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "dashboardLayouts", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("dashboardLayouts").withIndex("by_company_and_user", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "recoveryChecks", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("recoveryChecks").withIndex("by_company_and_checked", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "platformTenetOverrides", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("platformTenetOverrides").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "userLocationScopes", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("userLocationScopes").withIndex("by_company_and_location", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "userAppearance", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("userAppearance").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "notificationPreferences", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("notificationPreferences").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "companyModules", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("companyModules").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "categoryTemplates", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("categoryTemplates").withIndex("by_company_and_archived", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "importRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("importRuns").withIndex("by_company_and_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  {
    // Requests are shared by every company, so only this company's votes go.
    table: "featureRequestVotes",
    run: async (ctx, id) => {
      const rows = await ctx.db.query("featureRequestVotes").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH);
      for (const row of rows) {
        await ctx.db.delete(row._id);
        const request = await ctx.db.get(row.requestId);
        if (request) {
          await ctx.db.patch(request._id, { voteCount: Math.max(0, request.voteCount - 1) });
        }
      }
      return { deleted: rows.length, more: rows.length > 0 };
    },
  },
  { table: "emailLog", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("emailLog").withIndex("by_tenant_and_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "directorySyncRuns", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("directorySyncRuns").withIndex("by_tenant_and_started", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "directorySettings", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("directorySettings").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "directoryPeople", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("directoryPeople").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  // Billing rows stop the usage and Stripe crons from scanning a deleted company.
  { table: "companyBilling", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("companyBilling").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "billingGrants", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("billingGrants").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "stripeEvents", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("stripeEvents").withIndex("by_tenant", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "mcpOAuthCodes", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("mcpOAuthCodes").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  { table: "mcpOAuthTokens", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("mcpOAuthTokens").withIndex("by_company", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
  // Last, so the company's history survives until everything else is gone.
  { table: "auditEvents", run: async (ctx, id) => deleteRows(ctx, await ctx.db.query("auditEvents").withIndex("by_company_and_created", (q) => q.eq("tenantId", id)).take(ROW_BATCH)) },
];

/** Every table that holds rows keyed by a company, in deletion order. */
export const TENANT_DATA_TABLES = STEPS.map((step) => step.table);

async function deleteStorage(ctx: MutationCtx, storageId: Id<"_storage">) {
  try {
    await ctx.storage.delete(storageId);
  } catch {
    // Already gone: deletion stays idempotent.
  }
}

/**
 * One deletion batch: removes rows from the first table that still has any,
 * then schedules itself. When every table is empty it deletes the logo and
 * the company row. A missing company means the work is already done.
 */
export const deleteBatch = internalMutation({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || !company.deletionStartedAt || company.status !== "archived") {
      return { done: true };
    }
    for (const step of STEPS) {
      const result = await step.run(ctx, company._id);
      if (result.deleted > 0 || result.more) {
        await ctx.db.patch(company._id, {
          deletionTable: step.table,
          deletionDeletedRows: (company.deletionDeletedRows ?? 0) + result.deleted,
        });
        await ctx.scheduler.runAfter(0, internal.tenantLifecycle.deleteBatch, { tenantId: company._id });
        return { done: false, table: step.table, deleted: result.deleted };
      }
    }
    const slug = displaySlug(company);
    await clearSlugKeyedRows(ctx, slug);
    if (company.logoStorageId) {
      await deleteStorage(ctx, company.logoStorageId);
    }
    if (company.faviconStorageId) {
      await deleteStorage(ctx, company.faviconStorageId);
    }
    // Every R2 file (photos, invoices, logo, favicon) is under the company prefix.
    await deleteTenantFiles(ctx, company._id);
    await ctx.db.delete(company._id);
    await writeAudit(ctx, {
      ...(company.deletionByOperatorId ? { actorOperatorId: company.deletionByOperatorId } : {}),
      action: "platform.company_deleted",
      entityTable: "tenants",
      entityId: company._id,
      afterJson: JSON.stringify({ slug, name: company.name, deletedRows: company.deletionDeletedRows ?? 0 }),
    });
    return { done: true };
  },
});
