/**
 * Safe, deterministic No-Code IT Automation Rules Engine (Wave 2E).
 *
 * Trigger -> Conditions (declarative AND list) -> Actions
 * (notify_role, flag_discrepancy, create_project_task, fire_webhook).
 * Supports dry-run previews against live company records and bounded live runs.
 */
import {
  AUTOMATION_ACTIONS_MAX,
  AUTOMATION_ACTION_LABELS,
  AUTOMATION_CONDITIONS_MAX,
  AUTOMATION_RULES_MAX,
  AUTOMATION_RULE_NAME_MAX,
  AUTOMATION_TRIGGER_LABELS,
  WARRANTY_ALERT_DAYS,
  effectiveReorderPoint,
  evaluateAutomationConditions,
  isPmDueWithinLead,
  isPmOverdue,
  loanOverdue,
  renderAutomationTemplate,
  stockLevel,
  utcDateKey,
  warrantyIsExpiring,
  type AutomationTrigger,
  type WebhookEvent,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { grantsForUser, requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { recordDiscrepancy } from "./lib/discrepancy";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules } from "./lib/features";
import { notifyUsers } from "./lib/notifyFanout";
import { queueDeliveries } from "./lib/webhooks";
import { automationAction, automationCondition, automationTrigger } from "./validators";

type Reader = QueryCtx | MutationCtx;

type TriggerSample = {
  label: string;
  assetId?: Id<"assets">;
  stockItemId?: Id<"stockItems">;
  payload: Record<string, string | number | boolean | null | undefined>;
};

const MAX_RECORDS_PER_RUN = 10;
const DAY_MS = 86_400_000;

function cleanText(raw: string | undefined, max: number) {
  const s = raw?.trim();
  return s ? s.slice(0, max) : undefined;
}

async function usersForTargetRole(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  targetRole: "admin" | "manager" | "tech",
): Promise<Id<"users">[]> {
  const grantRows = await ctx.db
    .query("userRoleGrants")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .collect();
  const seen = new Set<Id<"users">>();
  const matched: Id<"users">[] = [];
  for (const grant of grantRows) {
    if (grant.tenantId !== tenantId || seen.has(grant.userId)) continue;
    seen.add(grant.userId);
    const user = await ctx.db.get(grant.userId);
    if (!user || user.tenantId !== tenantId || user.isArchived || !user.accountEnabled || user.lifecycle !== "active") {
      continue;
    }
    const { roles } = await grantsForUser(ctx, user);
    if (roles.some((r) => r.key === targetRole)) {
      matched.push(user._id);
    }
  }
  return matched;
}

async function samplePayloadsForTrigger(
  ctx: Reader,
  tenantId: Id<"tenants">,
  trigger: AutomationTrigger,
  now: number,
): Promise<TriggerSample[]> {
  const todayDay = utcDateKey(now);
  const company = await ctx.db.get(tenantId);
  const samples: TriggerSample[] = [];

  if (trigger === "asset.status_changed" || trigger === "asset.warranty_expiring") {
    const assets = await ctx.db
      .query("assets")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(150);
    const catCache = new Map<Id<"categories">, string>();
    const locCache = new Map<Id<"locations">, string>();
    const catName = async (id: Id<"categories">) => {
      if (!catCache.has(id)) {
        const c = await ctx.db.get(id);
        catCache.set(id, c && c.tenantId === tenantId ? c.name : "");
      }
      return catCache.get(id) ?? "";
    };
    const locName = async (id?: Id<"locations">) => {
      if (!id) return "";
      if (!locCache.has(id)) {
        const l = await ctx.db.get(id);
        locCache.set(id, l && l.tenantId === tenantId ? l.name : "");
      }
      return locCache.get(id) ?? "";
    };

    for (const a of assets) {
      if (trigger === "asset.warranty_expiring") {
        if (a.warrantyExpiresAt === undefined || !warrantyIsExpiring(a.warrantyExpiresAt, now, WARRANTY_ALERT_DAYS)) {
          continue;
        }
        const daysRemaining = Math.max(0, Math.ceil((a.warrantyExpiresAt - now) / DAY_MS));
        samples.push({
          label: `${a.assetTag} ${a.name} (${daysRemaining}d left)`,
          assetId: a._id,
          payload: {
            assetTag: a.assetTag,
            name: a.name,
            daysRemaining,
            category: await catName(a.categoryId),
            location: await locName(a.locationId),
            costCenter: a.costCenter ?? "",
          },
        });
      } else {
        samples.push({
          label: `${a.assetTag} ${a.name} (${a.status})`,
          assetId: a._id,
          payload: {
            assetTag: a.assetTag,
            name: a.name,
            status: a.status,
            previousStatus: a.status,
            category: await catName(a.categoryId),
            location: await locName(a.locationId),
            costCenter: a.costCenter ?? "",
            ownership: a.ownership ?? "owned",
          },
        });
      }
    }
    return samples;
  }

  if (trigger === "stock.below_reorder") {
    const items = await ctx.db
      .query("stockItems")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(150);
    for (const item of items) {
      const balances = await ctx.db
        .query("stockBalances")
        .withIndex("by_item", (q) => q.eq("stockItemId", item._id))
        .take(30);
      const own = balances.filter((b) => b.tenantId === tenantId);
      if (own.length === 0) continue;
      const onHand = own.reduce((s, b) => s + b.quantity, 0);
      const reorderPoint = effectiveReorderPoint(item.reorderPoint, company?.defaultReorderPoint);
      const level = stockLevel(onHand, reorderPoint);
      if (level !== "low" && level !== "out") continue;
      const cat = item.categoryId ? await ctx.db.get(item.categoryId) : null;
      samples.push({
        label: `${item.sku} ${item.name} (${onHand}/${reorderPoint})`,
        stockItemId: item._id,
        payload: {
          sku: item.sku,
          name: item.name,
          onHand,
          reorderPoint,
          category: cat && cat.tenantId === tenantId ? cat.name : "",
        },
      });
    }
    return samples;
  }

  if (trigger === "person.offboarding_started") {
    const checklists = await ctx.db
      .query("lifecycleChecklists")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(100);
    for (const c of checklists) {
      if (c.kind !== "offboarding") continue;
      const person = await ctx.db.get(c.personId);
      const assignsByPerson = await ctx.db
        .query("custodyAssignments")
        .withIndex("by_company_and_assignee_person", (q) =>
          q.eq("tenantId", tenantId).eq("assigneePersonId", c.personId),
        )
        .take(50);
      const seenAssigns = new Set<string>(assignsByPerson.filter((a) => a.status === "active").map((a) => a._id));
      if (person && person.tenantId === tenantId && person.userId) {
        const assignsByUser = await ctx.db
          .query("custodyAssignments")
          .withIndex("by_company_and_assignee", (q) =>
            q.eq("tenantId", tenantId).eq("assigneeId", person.userId),
          )
          .take(50);
        for (const a of assignsByUser) {
          if (a.status === "active") seenAssigns.add(a._id);
        }
      }
      const heldAssetCount = seenAssigns.size;
      samples.push({
        label: `${c.personName} (${heldAssetCount} held)`,
        payload: {
          personName: c.personName,
          department: person && person.tenantId === tenantId ? (person.department ?? "") : "",
          heldAssetCount,
        },
      });
    }
    return samples;
  }

  if (trigger === "loan.overdue") {
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "checked_out"))
      .take(100);
    for (const loan of loans) {
      if (!loanOverdue(loan, now)) continue;
      const asset = await ctx.db.get(loan.assetId);
      const cat = asset ? await ctx.db.get(asset.categoryId) : null;
      const daysOverdue = Math.max(1, Math.ceil((now - loan.endAt) / DAY_MS));
      samples.push({
        label: `${asset?.assetTag ?? "?"} (${loan.borrowerName}, ${daysOverdue}d overdue)`,
        assetId: loan.assetId,
        payload: {
          assetTag: asset?.assetTag ?? "",
          borrowerName: loan.borrowerName,
          daysOverdue,
          category: cat && cat.tenantId === tenantId ? cat.name : "",
        },
      });
    }
    return samples;
  }

  if (trigger === "audit.overdue") {
    const campaigns = await ctx.db
      .query("auditCampaigns")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(50);
    for (const c of campaigns) {
      if (c.dueDay >= todayDay) continue;
      const rows = await ctx.db
        .query("auditAttestations")
        .withIndex("by_campaign", (q) => q.eq("campaignId", c._id))
        .take(200);
      const pendingCount = rows.filter((r) => r.status === "pending").length;
      if (pendingCount === 0) continue;
      samples.push({
        label: `${c.name} (${pendingCount} pending)`,
        payload: {
          campaignName: c.name,
          pendingCount,
        },
      });
    }
    return samples;
  }

  if (trigger === "maintenance.due") {
    const schedules = await ctx.db
      .query("maintenanceSchedules")
      .withIndex("by_company_active", (q) => q.eq("tenantId", tenantId).eq("isActive", true))
      .take(150);
    for (const s of schedules) {
      if (!isPmOverdue(s.nextDueDay, todayDay) && !isPmDueWithinLead(s.nextDueDay, todayDay, s.leadDays)) continue;
      const dueMs = Date.parse(`${s.nextDueDay}T00:00:00Z`);
      const todayMs = Date.parse(`${todayDay}T00:00:00Z`);
      const daysUntilDue = Math.round((dueMs - todayMs) / DAY_MS);
      const cat = s.categoryId ? await ctx.db.get(s.categoryId) : null;
      samples.push({
        label: `${s.title} (${s.nextDueDay})`,
        ...(s.assetId ? { assetId: s.assetId } : {}),
        payload: {
          scheduleTitle: s.title,
          nextDueDay: s.nextDueDay,
          daysUntilDue,
          category: cat && cat.tenantId === tenantId ? cat.name : "",
        },
      });
    }
    return samples;
  }

  return samples;
}

async function executeRuleActions(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  rule: Doc<"automationRules">,
  matched: TriggerSample[],
  actorUserId: Id<"users">,
  now: number,
): Promise<number> {
  const todayDay = utcDateKey(now);
  let actionsExecuted = 0;
  const bounded = matched.slice(0, MAX_RECORDS_PER_RUN);

  for (const [idx, item] of bounded.entries()) {
    for (const action of rule.actions) {
      if (action.kind === "notify_role") {
        const targetRole = action.targetRole ?? "admin";
        const recipients = await usersForTargetRole(ctx, tenantId, targetRole);
        if (recipients.length === 0) continue;
        const title = renderAutomationTemplate(
          action.titleTemplate || `Automation: ${rule.name}`,
          item.payload,
          140,
        );
        const body = renderAutomationTemplate(
          action.messageTemplate || `Matched ${item.label} for rule "${rule.name}".`,
          item.payload,
          300,
        );
        await notifyUsers(ctx, {
          tenantId,
          userIds: recipients,
          severity: action.severity === "urgent" ? "urgent" : "info",
          title,
          body,
          href: "/admin/automation",
          digestKey: `auto:${rule._id}:${todayDay}:${idx}`,
          ruleKey: "automation_rule",
          channels: ["email"],
          now,
        });
        actionsExecuted += 1;
      } else if (action.kind === "flag_discrepancy") {
        const note = renderAutomationTemplate(
          action.messageTemplate || `Flagged by automation rule "${rule.name}": ${item.label}`,
          item.payload,
          200,
        );
        await recordDiscrepancy(ctx, {
          tenantId,
          actorUserId,
          source: "automation",
          expected: { rule: rule.name, trigger: rule.trigger },
          actual: item.payload,
          note,
          ...(item.assetId ? { assetId: item.assetId } : {}),
          ...(item.stockItemId ? { stockItemId: item.stockItemId } : {}),
        });
        actionsExecuted += 1;
      } else if (action.kind === "create_project_task") {
        if (!action.projectId) continue;
        const project = await ctx.db.get(action.projectId as Id<"projects">);
        if (!project || project.tenantId !== tenantId || project.isArchived) continue;
        const title = renderAutomationTemplate(
          action.titleTemplate || `${rule.name}: ${item.label}`,
          item.payload,
          160,
        );
        const notes = renderAutomationTemplate(
          action.messageTemplate || `Created automatically by rule "${rule.name}".`,
          item.payload,
          500,
        );
        await ctx.db.insert("projectTasks", {
          tenantId,
          projectId: project._id,
          title: title || rule.name,
          ...(notes ? { notes } : {}),
          done: false,
          sortKey: now + idx,
          createdByUserId: actorUserId,
          createdAt: now,
          updatedAt: now,
        });
        actionsExecuted += 1;
      } else if (action.kind === "fire_webhook") {
        const modules = await loadModules(ctx, tenantId);
        if (!hasFeature(modules, "api")) continue;
        const event = (action.webhookEvent || "automation.triggered") as WebhookEvent;
        const endpoints = (
          await ctx.db
            .query("webhookEndpoints")
            .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
            .take(20)
        ).filter((e) => e.enabled && e.events.includes(event));
        if (endpoints.length === 0) continue;
        await queueDeliveries(
          ctx,
          tenantId,
          endpoints.map((e) => e._id),
          event,
          {
            ruleId: rule._id,
            ruleName: rule.name,
            trigger: rule.trigger,
            payload: item.payload,
            occurredAt: new Date(now).toISOString(),
          },
        );
        actionsExecuted += 1;
      }
    }
  }
  return actionsExecuted;
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;

    const [ruleRows, runRows, projectRows] = await Promise.all([
      ctx.db
        .query("automationRules")
        .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
        .take(AUTOMATION_RULES_MAX),
      ctx.db
        .query("automationRuns")
        .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
        .order("desc")
        .take(50),
      ctx.db
        .query("projects")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .take(100),
    ]);

    const rules = ruleRows
      .map((r) => ({
        id: r._id,
        name: r.name,
        trigger: r.trigger,
        triggerLabel: AUTOMATION_TRIGGER_LABELS[r.trigger],
        conditions: r.conditions,
        actions: r.actions,
        enabled: r.enabled,
        runCount: r.runCount,
        lastRunAt: r.lastRunAt ?? null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.updatedAt - a.updatedAt);

    const runs = runRows.map((r) => ({
      id: r._id,
      ruleId: r.ruleId,
      ruleName: r.ruleName,
      trigger: r.trigger,
      triggerLabel: AUTOMATION_TRIGGER_LABELS[r.trigger],
      mode: r.mode,
      matchedCount: r.matchedCount,
      actionsExecuted: r.actionsExecuted,
      status: r.status,
      summary: r.summary,
      error: r.error ?? null,
      createdAt: r.createdAt,
    }));

    const projects = projectRows
      .filter((p) => p.status !== "done" && p.status !== "cancelled")
      .map((p) => ({ id: p._id, name: p.name }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return { rules, runs, projects };
  },
});

export const save = mutation({
  args: {
    ruleId: v.optional(v.id("automationRules")),
    name: v.string(),
    trigger: automationTrigger,
    conditions: v.array(automationCondition),
    actions: v.array(automationAction),
    enabled: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const name = cleanText(args.name, AUTOMATION_RULE_NAME_MAX);
    if (!name || name.length < 2) {
      throw itamError("BAD_REQUEST", "Enter a name for this automation rule.");
    }
    if (args.conditions.length > AUTOMATION_CONDITIONS_MAX) {
      throw itamError("BAD_REQUEST", `A rule can have at most ${AUTOMATION_CONDITIONS_MAX} conditions.`);
    }
    if (args.actions.length === 0 || args.actions.length > AUTOMATION_ACTIONS_MAX) {
      throw itamError("BAD_REQUEST", `Add between 1 and ${AUTOMATION_ACTIONS_MAX} actions.`);
    }

    const cleanedConditions = args.conditions.map((c) => {
      const field = c.field.trim().slice(0, 60);
      const value = c.value.trim().slice(0, 160);
      if (!field) throw itamError("BAD_REQUEST", "Each condition needs a field.");
      return { field, op: c.op, value };
    });

    const cleanedActions = [];
    for (const a of args.actions) {
      if (a.kind === "create_project_task") {
        if (!a.projectId) {
          throw itamError("BAD_REQUEST", "Choose a project for the create-project-task action.");
        }
        const proj = await ctx.db.get(a.projectId as Id<"projects">);
        if (!proj || proj.tenantId !== tenantId || proj.isArchived) {
          throw itamError("BAD_REQUEST", "Choose an active project in your company.");
        }
      }
      cleanedActions.push({
        kind: a.kind,
        ...(a.targetRole ? { targetRole: a.targetRole } : {}),
        ...(a.severity ? { severity: a.severity } : {}),
        ...(a.titleTemplate?.trim() ? { titleTemplate: a.titleTemplate.trim().slice(0, 160) } : {}),
        ...(a.messageTemplate?.trim() ? { messageTemplate: a.messageTemplate.trim().slice(0, 400) } : {}),
        ...(a.projectId ? { projectId: a.projectId } : {}),
        ...(a.webhookEvent?.trim() ? { webhookEvent: a.webhookEvent.trim().slice(0, 80) } : {}),
      });
    }

    const now = Date.now();
    if (args.ruleId) {
      const existing = await requireCompanyDoc(
        await ctx.db.get(args.ruleId),
        tenantId,
        "Automation rule was not found.",
      );
      await ctx.db.patch(existing._id, {
        name,
        trigger: args.trigger,
        conditions: cleanedConditions,
        actions: cleanedActions,
        ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "automation.rule_updated",
        entityTable: "automationRules",
        entityId: existing._id,
        afterJson: JSON.stringify({ name, trigger: args.trigger }),
      });
      return { ruleId: existing._id };
    }

    const existingRules = await ctx.db
      .query("automationRules")
      .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
      .take(AUTOMATION_RULES_MAX + 1);
    if (existingRules.length >= AUTOMATION_RULES_MAX) {
      throw itamError("BAD_REQUEST", `A company can keep at most ${AUTOMATION_RULES_MAX} automation rules.`);
    }

    const ruleId = await ctx.db.insert("automationRules", {
      tenantId,
      name,
      trigger: args.trigger,
      conditions: cleanedConditions,
      actions: cleanedActions,
      enabled: args.enabled ?? true,
      runCount: 0,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "automation.rule_created",
      entityTable: "automationRules",
      entityId: ruleId,
      afterJson: JSON.stringify({ name, trigger: args.trigger }),
    });
    return { ruleId };
  },
});

export const setEnabled = mutation({
  args: { ruleId: v.id("automationRules"), enabled: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const rule = await requireCompanyDoc(await ctx.db.get(args.ruleId), tenantId, "Automation rule was not found.");
    await ctx.db.patch(rule._id, { enabled: args.enabled, updatedAt: Date.now() });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: args.enabled ? "automation.rule_enabled" : "automation.rule_disabled",
      entityTable: "automationRules",
      entityId: rule._id,
      afterJson: JSON.stringify({ name: rule.name, enabled: args.enabled }),
    });
    return { ok: true };
  },
});

export const remove = mutation({
  args: { ruleId: v.id("automationRules") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const rule = await requireCompanyDoc(await ctx.db.get(args.ruleId), tenantId, "Automation rule was not found.");
    const runs = await ctx.db
      .query("automationRuns")
      .withIndex("by_rule_created", (q) => q.eq("ruleId", rule._id))
      .take(200);
    for (const run of runs) {
      if (run.tenantId === tenantId) await ctx.db.delete(run._id);
    }
    await ctx.db.delete(rule._id);
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "automation.rule_deleted",
      entityTable: "automationRules",
      entityId: rule._id,
      beforeJson: JSON.stringify({ name: rule.name }),
    });
    return { ok: true };
  },
});

/** Simulates a rule against live company data without executing any side effects. */
export const dryRun = mutation({
  args: { ruleId: v.id("automationRules") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const rule = await requireCompanyDoc(await ctx.db.get(args.ruleId), tenantId, "Automation rule was not found.");
    const now = Date.now();
    const samples = await samplePayloadsForTrigger(ctx, tenantId, rule.trigger, now);
    const matched = samples.filter((s) => evaluateAutomationConditions(rule.conditions, s.payload));
    const sampleLabels = matched.slice(0, 10).map((m) => m.label);
    const actionsPreview = rule.actions.map((a) => AUTOMATION_ACTION_LABELS[a.kind]);
    const summary =
      matched.length === 0
        ? `Dry run matched 0 records out of ${samples.length} checked.`
        : `Dry run matched ${matched.length} record${matched.length === 1 ? "" : "s"} (${sampleLabels.slice(0, 3).join(", ")}${matched.length > 3 ? ", ..." : ""}).`;

    await ctx.db.insert("automationRuns", {
      tenantId,
      ruleId: rule._id,
      ruleName: rule.name,
      trigger: rule.trigger,
      mode: "dry_run",
      matchedCount: matched.length,
      actionsExecuted: 0,
      status: "ok",
      summary,
      triggeredByUserId: access.user._id,
      createdAt: now,
    });

    return { matchedCount: matched.length, checkedCount: samples.length, sampleLabels, actionsPreview, summary };
  },
});

/** Executes a rule live against currently matching records. */
export const runRuleNow = mutation({
  args: { ruleId: v.id("automationRules") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const rule = await requireCompanyDoc(await ctx.db.get(args.ruleId), tenantId, "Automation rule was not found.");
    const now = Date.now();
    const samples = await samplePayloadsForTrigger(ctx, tenantId, rule.trigger, now);
    const matched = samples.filter((s) => evaluateAutomationConditions(rule.conditions, s.payload));
    const actionsExecuted =
      matched.length > 0
        ? await executeRuleActions(ctx, tenantId, rule, matched, access.user._id, now)
        : 0;
    const summary =
      matched.length === 0
        ? `Matched 0 records; no actions executed.`
        : `Matched ${matched.length} record${matched.length === 1 ? "" : "s"} and ran ${actionsExecuted} action${actionsExecuted === 1 ? "" : "s"}.`;

    await ctx.db.patch(rule._id, {
      runCount: rule.runCount + 1,
      lastRunAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("automationRuns", {
      tenantId,
      ruleId: rule._id,
      ruleName: rule.name,
      trigger: rule.trigger,
      mode: "live",
      matchedCount: matched.length,
      actionsExecuted,
      status: "ok",
      summary,
      triggeredByUserId: access.user._id,
      createdAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "automation.rule_executed",
      entityTable: "automationRules",
      entityId: rule._id,
      afterJson: JSON.stringify({ matchedCount: matched.length, actionsExecuted }),
    });

    return { matchedCount: matched.length, actionsExecuted, summary };
  },
});

/** Live event hook called by domain mutations/crons to evaluate matching enabled rules. */
export const evaluateTrigger = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    trigger: automationTrigger,
    label: v.string(),
    payloadJson: v.string(),
    assetId: v.optional(v.id("assets")),
    stockItemId: v.optional(v.id("stockItems")),
    actorUserId: v.id("users"),
  },
  handler: async (ctx, args) => {
    const rules = await ctx.db
      .query("automationRules")
      .withIndex("by_company_trigger_enabled", (q) =>
        q.eq("tenantId", args.tenantId).eq("trigger", args.trigger).eq("enabled", true),
      )
      .take(AUTOMATION_RULES_MAX);
    if (rules.length === 0) return { evaluated: 0, executed: 0 };

    let payload: Record<string, string | number | boolean | null | undefined> = {};
    try {
      payload = JSON.parse(args.payloadJson) as Record<string, string | number | boolean | null | undefined>;
    } catch {
      payload = {};
    }

    const now = Date.now();
    let executed = 0;
    const sample: TriggerSample = {
      label: args.label,
      ...(args.assetId ? { assetId: args.assetId } : {}),
      ...(args.stockItemId ? { stockItemId: args.stockItemId } : {}),
      payload,
    };

    for (const rule of rules) {
      if (!evaluateAutomationConditions(rule.conditions, payload)) continue;
      const actionsExecuted = await executeRuleActions(
        ctx,
        args.tenantId,
        rule,
        [sample],
        args.actorUserId,
        now,
      );
      await ctx.db.patch(rule._id, {
        runCount: rule.runCount + 1,
        lastRunAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("automationRuns", {
        tenantId: args.tenantId,
        ruleId: rule._id,
        ruleName: rule.name,
        trigger: rule.trigger,
        mode: "live",
        matchedCount: 1,
        actionsExecuted,
        status: "ok",
        summary: `Triggered by ${args.label}; ran ${actionsExecuted} action${actionsExecuted === 1 ? "" : "s"}.`,
        triggeredByUserId: args.actorUserId,
        createdAt: now,
      });
      executed += actionsExecuted;
    }
    return { evaluated: rules.length, executed };
  },
});
