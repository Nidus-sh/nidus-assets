/**
 * Shadow AI Discovery & AI Governance Register.
 *
 * Scans Entra SaaS discovered apps with deterministic AI tool detection &
 * OAuth scope-risk scoring, allows manual registration of AI tools/MCP
 * connections, tracks approval status, DPA/zero-retention verification,
 * data classification, and business owners, exports compliance CSVs, and
 * supports an optional BYOK AI risk analysis (`aiSettings.aiGovernance`).
 */
import {
  AI_TOOL_NAME_MAX,
  AI_TOOL_NOTES_MAX,
  buildAiGovernanceCsv,
  detectKnownAiApp,
  scoreOAuthScopeRisk,
  vendorNameKey,
  type AiGovernanceAiResult,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { resolveAiFor } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules } from "./lib/features";
import { assertUnscoped, denialFor, requireScoped } from "./lib/locationScope";
import { resolveVendorRef } from "./lib/vendorMatch";
import {
  aiDataClassification,
  aiToolApprovalStatus,
  aiToolCategory,
  aiToolRiskLevel,
} from "./validators";

const LIST_CAP = 500;

function cleanText(value: string | undefined, max: number) {
  const s = value?.trim();
  return s ? s.slice(0, max) : undefined;
}

async function presentTool(ctx: QueryCtx, tenantId: Id<"tenants">, row: Awaited<ReturnType<QueryCtx["db"]["get"]>> & {}) {
  const tool = row as import("./_generated/dataModel").Doc<"aiToolsRegistry">;
  const owner = tool.ownerUserId ? await ctx.db.get(tool.ownerUserId) : null;
  const license = tool.licenseId ? await ctx.db.get(tool.licenseId) : null;
  const assessment = scoreOAuthScopeRisk({
    scopes: tool.scopes,
    tenantConsent: tool.tenantConsent,
    publisher: tool.vendor,
    dpaVerified: tool.dpaVerified,
    zeroRetentionVerified: tool.zeroRetentionVerified,
    approvalStatus: tool.approvalStatus,
  });
  return {
    id: tool._id,
    name: tool.name,
    source: tool.source,
    appId: tool.appId ?? null,
    vendor: tool.vendor ?? null,
    vendorId: tool.vendorId ?? null,
    licenseId: license && license.tenantId === tenantId ? license._id : null,
    licenseName: license && license.tenantId === tenantId ? license.name : null,
    category: tool.category,
    approvalStatus: tool.approvalStatus,
    riskLevel: tool.riskLevel,
    computedRiskLevel: assessment.riskLevel,
    flaggedScopes: assessment.flaggedScopes,
    riskReasons: assessment.reasons,
    dataClassification: tool.dataClassification,
    dpaVerified: tool.dpaVerified,
    zeroRetentionVerified: tool.zeroRetentionVerified,
    tenantConsent: tool.tenantConsent,
    scopes: tool.scopes,
    userCount: tool.userCount,
    ownerUserId: owner && owner.tenantId === tenantId ? owner._id : null,
    ownerName: owner && owner.tenantId === tenantId ? owner.displayName : null,
    detectionReason: tool.detectionReason ?? null,
    notes: tool.notes ?? null,
    isArchived: tool.isArchived,
    updatedAt: tool.updatedAt,
  };
}

export const overview = query({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    assertUnscoped(access.scope, denialFor(access, "ai_governance.view"), "AI Governance Register");
    const tenantId = access.company._id;
    const rows = await ctx.db
      .query("aiToolsRegistry")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(LIST_CAP);
    if (args.includeArchived) {
      rows.push(
        ...(await ctx.db
          .query("aiToolsRegistry")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
          .take(LIST_CAP)),
      );
    }

    const tools = [];
    for (const row of rows) {
      tools.push(await presentTool(ctx, tenantId, row));
    }
    const riskOrder = { critical: 0, high: 1, medium: 2, low: 3 };
    tools.sort(
      (a, b) =>
        Number(a.isArchived) - Number(b.isArchived) ||
        riskOrder[a.riskLevel] - riskOrder[b.riskLevel] ||
        b.userCount - a.userCount ||
        a.name.localeCompare(b.name),
    );

    const active = tools.filter((t) => !t.isArchived);
    const modules = await loadModules(ctx, tenantId);
    const ai = await resolveAiFor(ctx, tenantId, "aiGovernance");
    const latestRun = await ctx.db
      .query("aiGovernanceRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .first();

    let aiResult: AiGovernanceAiResult | null = null;
    if (latestRun?.resultJson) {
      try {
        aiResult = JSON.parse(latestRun.resultJson) as AiGovernanceAiResult;
      } catch {
        aiResult = null;
      }
    }

    return {
      tools,
      totals: {
        total: active.length,
        underReview: active.filter((t) => t.approvalStatus === "under_review").length,
        approved: active.filter((t) => t.approvalStatus === "approved").length,
        prohibited: active.filter((t) => t.approvalStatus === "prohibited").length,
        highRisk: active.filter((t) => t.riskLevel === "high" || t.riskLevel === "critical").length,
        missingDpa: active.filter((t) => !t.dpaVerified).length,
      },
      canManage: access.scope.all && access.permissions.includes("assets.write"),
      discoveryEnabled: hasFeature(modules, "discovery"),
      aiEnabled: ai.enabled,
      aiDisabledReason: ai.enabled ? null : ai.reason,
      latestRun: latestRun
        ? {
            id: latestRun._id,
            status: latestRun.status,
            readBy: latestRun.readBy ?? null,
            error: latestRun.error ?? null,
            result: aiResult,
            createdAt: latestRun.createdAt,
            updatedAt: latestRun.updatedAt,
          }
        : null,
    };
  },
});

/** Scans the latest Entra SaaS discovery snapshot for Shadow AI / GenAI tools and imports them into the register. */
export const syncFromSaas = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "ai_governance.sync"), "AI Governance Register");
    const tenantId = access.company._id;
    const settings = await ctx.db
      .query("saasSettings")
      .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
      .unique();
    if (!settings?.snapshot) {
      return { added: 0, updated: 0, scanned: 0 };
    }
    const apps = await ctx.db
      .query("saasApps")
      .withIndex("by_snapshot", (q) => q.eq("tenantId", tenantId).eq("snapshot", settings.snapshot!))
      .take(1000);

    const now = Date.now();
    let added = 0;
    let updated = 0;

    for (const app of apps) {
      const signal = detectKnownAiApp(app.name, app.publisher);
      const existing = await ctx.db
        .query("aiToolsRegistry")
        .withIndex("by_company_and_app_id", (q) => q.eq("tenantId", tenantId).eq("appId", app.appId))
        .first();
      if (!signal.matched && !existing) continue;

      const assessment = scoreOAuthScopeRisk({
        scopes: app.scopes,
        tenantConsent: app.tenantConsent,
        publisher: app.publisher,
        dpaVerified: existing?.dpaVerified ?? false,
        zeroRetentionVerified: existing?.zeroRetentionVerified ?? false,
        approvalStatus: existing?.approvalStatus ?? "under_review",
      });

      if (existing) {
        await ctx.db.patch(existing._id, {
          scopes: app.scopes,
          tenantConsent: app.tenantConsent,
          userCount: app.users,
          riskLevel: existing.approvalStatus === "approved" ? existing.riskLevel : assessment.riskLevel,
          updatedAt: now,
        });
        updated += 1;
      } else {
        const resolvedVendor = await resolveVendorRef(ctx, tenantId, {
          vendor: signal.suggestedVendor ?? app.publisher,
        });
        await ctx.db.insert("aiToolsRegistry", {
          tenantId,
          name: app.name.slice(0, AI_TOOL_NAME_MAX),
          nameKey: vendorNameKey(app.name),
          source: "entra",
          appId: app.appId,
          ...(resolvedVendor.vendor ? { vendor: resolvedVendor.vendor } : {}),
          ...(resolvedVendor.vendorId ? { vendorId: resolvedVendor.vendorId } : {}),
          category: signal.category,
          approvalStatus: "under_review",
          riskLevel: assessment.riskLevel,
          dataClassification: "public",
          dpaVerified: false,
          zeroRetentionVerified: false,
          tenantConsent: app.tenantConsent,
          scopes: app.scopes,
          userCount: app.users,
          ...(signal.reason ? { detectionReason: signal.reason } : {}),
          isArchived: false,
          createdByUserId: access.user._id,
          createdAt: now,
          updatedAt: now,
        });
        added += 1;
      }
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "ai_governance.synced_saas",
      entityTable: "tenants",
      entityId: tenantId,
      afterJson: JSON.stringify({ scanned: apps.length, added, updated }),
    });

    return { added, updated, scanned: apps.length };
  },
});

export const saveTool = mutation({
  args: {
    toolId: v.optional(v.id("aiToolsRegistry")),
    name: v.string(),
    vendor: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),
    licenseId: v.optional(v.union(v.id("softwareLicenses"), v.null())),
    category: aiToolCategory,
    approvalStatus: aiToolApprovalStatus,
    riskLevel: aiToolRiskLevel,
    dataClassification: aiDataClassification,
    dpaVerified: v.boolean(),
    zeroRetentionVerified: v.boolean(),
    userCount: v.optional(v.number()),
    ownerUserId: v.optional(v.union(v.id("users"), v.null())),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "ai_governance.save"), "AI Governance Register");
    const tenantId = access.company._id;
    const name = cleanText(args.name, AI_TOOL_NAME_MAX);
    if (!name) throw itamError("BAD_REQUEST", "Give this AI tool a name.");
    const nameKey = vendorNameKey(name);

    let ownerUserId: Id<"users"> | undefined;
    if (args.ownerUserId) {
      const owner = await requireCompanyDoc(await ctx.db.get(args.ownerUserId), tenantId, "Owner was not found.");
      ownerUserId = owner._id;
    }

    let licenseId: Id<"softwareLicenses"> | undefined;
    if (args.licenseId) {
      const license = await requireCompanyDoc(await ctx.db.get(args.licenseId), tenantId, "License was not found.");
      licenseId = license._id;
    }

    const resolvedVendor = await resolveVendorRef(ctx, tenantId, {
      ...(args.vendorId ? { vendorId: args.vendorId } : {}),
      ...(args.vendor !== undefined ? { vendor: args.vendor } : {}),
    });

    const userCount =
      args.userCount !== undefined && Number.isFinite(args.userCount)
        ? Math.max(0, Math.min(1_000_000, Math.floor(args.userCount)))
        : undefined;
    const notes = cleanText(args.notes, AI_TOOL_NOTES_MAX);
    const now = Date.now();

    if (args.toolId) {
      const existing = await requireCompanyDoc(await ctx.db.get(args.toolId), tenantId, "AI tool was not found.");
      await ctx.db.patch(existing._id, {
        name,
        nameKey,
        vendor: resolvedVendor.vendor,
        vendorId: resolvedVendor.vendorId,
        licenseId: args.licenseId === null ? undefined : (licenseId ?? existing.licenseId),
        category: args.category,
        approvalStatus: args.approvalStatus,
        riskLevel: args.riskLevel,
        dataClassification: args.dataClassification,
        dpaVerified: args.dpaVerified,
        zeroRetentionVerified: args.zeroRetentionVerified,
        ...(userCount !== undefined ? { userCount } : {}),
        ownerUserId: args.ownerUserId === null ? undefined : (ownerUserId ?? existing.ownerUserId),
        notes,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "ai_governance.tool_updated",
        entityTable: "aiToolsRegistry",
        entityId: existing._id,
        afterJson: JSON.stringify({ name, approvalStatus: args.approvalStatus, riskLevel: args.riskLevel }),
      });
      return { toolId: existing._id };
    }

    const toolId = await ctx.db.insert("aiToolsRegistry", {
      tenantId,
      name,
      nameKey,
      source: "manual",
      ...(resolvedVendor.vendor ? { vendor: resolvedVendor.vendor } : {}),
      ...(resolvedVendor.vendorId ? { vendorId: resolvedVendor.vendorId } : {}),
      ...(licenseId ? { licenseId } : {}),
      category: args.category,
      approvalStatus: args.approvalStatus,
      riskLevel: args.riskLevel,
      dataClassification: args.dataClassification,
      dpaVerified: args.dpaVerified,
      zeroRetentionVerified: args.zeroRetentionVerified,
      tenantConsent: false,
      scopes: [],
      userCount: userCount ?? 0,
      ...(ownerUserId ? { ownerUserId } : {}),
      ...(notes ? { notes } : {}),
      isArchived: false,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "ai_governance.tool_created",
      entityTable: "aiToolsRegistry",
      entityId: toolId,
      afterJson: JSON.stringify({ name, approvalStatus: args.approvalStatus, riskLevel: args.riskLevel }),
    });
    return { toolId };
  },
});

export const setArchived = mutation({
  args: { toolId: v.id("aiToolsRegistry"), isArchived: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "ai_governance.archive"), "AI Governance Register");
    const row = await requireCompanyDoc(await ctx.db.get(args.toolId), access.company._id, "AI tool was not found.");
    await ctx.db.patch(row._id, { isArchived: args.isArchived, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: args.isArchived ? "ai_governance.tool_archived" : "ai_governance.tool_restored",
      entityTable: "aiToolsRegistry",
      entityId: row._id,
      afterJson: JSON.stringify({ name: row.name, isArchived: args.isArchived }),
    });
    return { ok: true };
  },
});

/** Exports the active AI Governance Register as a compliance CSV (SOC 2 / ISO 27001 / EU AI Act). */
export const exportCsv = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireScoped(ctx, "assets.read");
    assertUnscoped(access.scope, denialFor(access, "ai_governance.export"), "AI Governance Register");
    const tenantId = access.company._id;
    const rows = await ctx.db
      .query("aiToolsRegistry")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(LIST_CAP);
    const items = [];
    for (const row of rows) {
      const owner = row.ownerUserId ? await ctx.db.get(row.ownerUserId) : null;
      items.push({
        name: row.name,
        vendor: row.vendor ?? null,
        category: row.category,
        approvalStatus: row.approvalStatus,
        riskLevel: row.riskLevel,
        dataClassification: row.dataClassification,
        source: row.source,
        userCount: row.userCount,
        dpaVerified: row.dpaVerified,
        zeroRetentionVerified: row.zeroRetentionVerified,
        ownerName: owner && owner.tenantId === tenantId ? owner.displayName : null,
        scopes: row.scopes,
        notes: row.notes ?? null,
      });
    }
    const day = new Date().toISOString().slice(0, 10);
    return {
      filename: `ai-governance-register-${day}.csv`,
      contentType: "text/csv; charset=utf-8",
      body: buildAiGovernanceCsv(items),
    };
  },
});

/* ------------------------------ Optional BYOK AI ------------------------------ */

export const startAiReview = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "ai_governance.ai_review"), "AI Governance Register");
    const tenantId = access.company._id;
    const ai = await resolveAiFor(ctx, tenantId, "aiGovernance");
    if (!ai.enabled) throw itamError("BAD_REQUEST", ai.reason);

    const recent = await ctx.db
      .query("aiGovernanceRuns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(5);
    if (recent.some((r) => r.requestedByUserId === access.user._id && r.status === "running")) {
      throw itamError("CONFLICT", "An AI governance review is already running.");
    }

    const tools = await ctx.db
      .query("aiToolsRegistry")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(LIST_CAP);
    if (tools.length === 0) {
      throw itamError("BAD_REQUEST", "Sync from Entra SaaS or register at least one AI tool before running AI risk analysis.");
    }

    // Zero PII: only tool metadata, OAuth scopes, user counts, and governance flags.
    const sanitized = tools.slice(0, 60).map((t) => ({
      toolId: t._id,
      name: t.name,
      vendor: t.vendor ?? null,
      category: t.category,
      approvalStatus: t.approvalStatus,
      riskLevel: t.riskLevel,
      dataClassification: t.dataClassification,
      dpaVerified: t.dpaVerified,
      zeroRetentionVerified: t.zeroRetentionVerified,
      tenantConsent: t.tenantConsent,
      scopes: t.scopes.slice(0, 20),
      userCount: t.userCount,
    }));

    const now = Date.now();
    const runId = await ctx.db.insert("aiGovernanceRuns", {
      tenantId,
      status: "running",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      snapshotJson: JSON.stringify(sanitized),
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.aiGovernanceAnalyze.run, { runId });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "ai_governance.ai_review_started",
      entityTable: "aiGovernanceRuns",
      entityId: runId,
    });
    return { runId };
  },
});

export const loadForRun = internalQuery({
  args: { runId: v.id("aiGovernanceRuns") },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.status !== "running") return null;
    const company = await ctx.db.get(run.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "Company is not active.", snapshotJson: null };
    }
    const ai = await resolveAiFor(ctx, run.tenantId, "aiGovernance");
    return {
      ai: ai.enabled ? ai.call : null,
      aiDisabledReason: ai.enabled ? null : ai.reason,
      snapshotJson: run.snapshotJson ?? null,
    };
  },
});

export const finishRun = internalMutation({
  args: {
    runId: v.id("aiGovernanceRuns"),
    resultJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return;
    await ctx.db.patch(run._id, {
      status: args.error ? "failed" : "ready",
      ...(args.resultJson ? { resultJson: args.resultJson } : {}),
      error: args.error,
      updatedAt: Date.now(),
    });
  },
});
