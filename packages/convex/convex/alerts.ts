import { ALERT_RULE_DEFAULTS, alertRuleDefault, isDigestRunDue, isValidReorderPoint } from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { requirePermission } from "./lib/access";
import { runDigest, runEvaluation } from "./lib/alertEval";
import { writeAudit } from "./lib/audit";
import { companyEmailBrand } from "./lib/email/brand";
import { assertSecretOmitted, auditSecret } from "./lib/discoverySettings";
import { itamError } from "./lib/errors";
import { notifyUsers } from "./lib/notifyFanout";
import { notifyDryRun } from "./lib/notifyMode";
import { loadTenets, publicCompanyUrl, signupPolicy } from "./lib/tenets";
import { canonicalTeamsWebhook, publicTeams, teamsWebhookForSend } from "./lib/teamsSettings";
import { canonicalSlackWebhook, publicSlack, slackWebhookForSend } from "./lib/slackSettings";
import { alertRuleKey, deliveryStatus, notificationSeverity } from "./validators";
import { openSecret, sealSecret } from "./lib/secretBox";

export const listRules = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const stored = await ctx.db
      .query("alertRules")
      .withIndex("by_company", (q) => q.eq("tenantId", access.company._id))
      .take(20);
    const teams = await publicTeams(ctx, access.company);
    const slack = await publicSlack(ctx, access.company);
    return {
      sampleAllowed: notifyDryRun() === "fixtures",
      teams,
      slack,
      /** Company reorder point for stock items without their own; null means the built-in 3. */
      defaultReorderPoint: isValidReorderPoint(access.company.defaultReorderPoint) ? access.company.defaultReorderPoint : null,
      rules: ALERT_RULE_DEFAULTS.map((rule) => {
        const saved = stored.find((row) => row.tenantId === access.company._id && row.key === rule.key);
        return {
          key: rule.key,
          label: rule.label,
          description: rule.description,
          enabled: saved?.enabled ?? true,
          severity: saved?.severity ?? rule.severity,
          email: saved?.email ?? rule.email,
          teams: saved?.teams ?? rule.teams,
          slack: saved?.slack ?? rule.slack,
          push: saved?.push ?? rule.push,
          updatedAt: saved?.updatedAt ?? null,
        };
      }),
    };
  },
});

export const updateRule = mutation({
  args: {
    key: alertRuleKey,
    enabled: v.boolean(),
    severity: notificationSeverity,
    email: v.boolean(),
    teams: v.boolean(),
    /** Optional so older clients keep the saved Slack setting. */
    slack: v.optional(v.boolean()),
    push: v.boolean(),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const fallback = alertRuleDefault(args.key);
    const existing = await ctx.db
      .query("alertRules")
      .withIndex("by_company_and_key", (q) => q.eq("tenantId", access.company._id).eq("key", args.key))
      .unique();
    const now = Date.now();
    const before = existing
      ? {
          enabled: existing.enabled,
          severity: existing.severity,
          email: existing.email,
          teams: existing.teams,
          slack: existing.slack ?? fallback.slack,
          push: existing.push,
        }
      : {
          enabled: true,
          severity: fallback.severity,
          email: fallback.email,
          teams: fallback.teams,
          slack: fallback.slack,
          push: fallback.push,
        };
    const after = {
      enabled: args.enabled,
      severity: args.severity,
      email: args.email,
      teams: args.teams,
      slack: args.slack ?? before.slack,
      push: args.push,
    };
    if (existing) {
      await ctx.db.patch(existing._id, { ...after, updatedByUserId: access.user._id, updatedAt: now });
    } else {
      await ctx.db.insert("alertRules", {
        tenantId: access.company._id,
        key: args.key,
        ...after,
        updatedByUserId: access.user._id,
        updatedAt: now,
      });
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.alert_rule_updated",
      entityTable: "alertRules",
      entityId: args.key,
      beforeJson: JSON.stringify(before),
      afterJson: JSON.stringify(after),
    });
    return after;
  },
});

export const updateTeams = mutation({
  args: { enabled: v.boolean(), webhookUrl: v.string() },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const rows = await ctx.db
      .query("integrationConfigs")
      .withIndex("by_company_and_provider", (q) =>
        q.eq("tenantId", access.company._id).eq("provider", "teams"),
      )
      .take(1);
    const existing = rows[0] ?? null;
    const typed = args.webhookUrl.trim();
    // A typed URL is sealed (lib/secretBox.ts); a blank one keeps the stored, already sealed value.
    let secret = existing?.secretValue;
    let plain = openSecret(secret, "integration", access.company._id);
    if (typed) {
      const canonical = canonicalTeamsWebhook(typed);
      if (!canonical) {
        throw itamError("BAD_REQUEST", "Teams webhook must be a Microsoft Teams or Power Automate https URL.");
      }
      plain = canonical;
      secret = sealSecret(canonical, "integration", access.company._id);
    } else if (args.enabled && !secret) {
      throw itamError("BAD_REQUEST", "Paste the Teams webhook once. Leave it blank later to keep the saved URL.");
    }
    const now = Date.now();
    const next = {
      tenantId: access.company._id,
      provider: "teams" as const,
      enabled: args.enabled,
      settingsJson: "{}",
      ...(secret ? { secretValue: secret } : {}),
      updatedByUserId: access.user._id,
      updatedAt: now,
    };
    const configId = existing ? existing._id : await ctx.db.insert("integrationConfigs", next);
    if (existing) {
      await ctx.db.patch(existing._id, next);
    }
    const after = { enabled: args.enabled, webhook: auditSecret(plain) };
    assertSecretOmitted(after, [plain, typed]);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.teams_webhook_updated",
      entityTable: "integrationConfigs",
      entityId: configId,
      afterJson: JSON.stringify(after),
    });
    return { enabled: args.enabled, last4: after.webhook.last4 };
  },
});

export const updateSlack = mutation({
  args: { enabled: v.boolean(), webhookUrl: v.string() },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const rows = await ctx.db
      .query("integrationConfigs")
      .withIndex("by_company_and_provider", (q) =>
        q.eq("tenantId", access.company._id).eq("provider", "slack"),
      )
      .take(1);
    const existing = rows[0] ?? null;
    const typed = args.webhookUrl.trim();
    let secret = existing?.secretValue;
    let plain = openSecret(secret, "integration", access.company._id);
    if (typed) {
      const canonical = canonicalSlackWebhook(typed);
      if (!canonical) {
        throw itamError("BAD_REQUEST", "Slack webhook must be a Slack incoming webhook https URL (hooks.slack.com).");
      }
      plain = canonical;
      secret = sealSecret(canonical, "integration", access.company._id);
    } else if (args.enabled && !secret) {
      throw itamError("BAD_REQUEST", "Paste the Slack webhook once. Leave it blank later to keep the saved URL.");
    }
    const now = Date.now();
    const next = {
      tenantId: access.company._id,
      provider: "slack" as const,
      enabled: args.enabled,
      settingsJson: "{}",
      ...(secret ? { secretValue: secret } : {}),
      updatedByUserId: access.user._id,
      updatedAt: now,
    };
    const configId = existing ? existing._id : await ctx.db.insert("integrationConfigs", next);
    if (existing) {
      await ctx.db.patch(existing._id, next);
    }
    const after = { enabled: args.enabled, webhook: auditSecret(plain) };
    assertSecretOmitted(after, [plain, typed]);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.slack_webhook_updated",
      entityTable: "integrationConfigs",
      entityId: configId,
      afterJson: JSON.stringify(after),
    });
    return { enabled: args.enabled, last4: after.webhook.last4 };
  },
});

export const evaluateNow = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    return await runEvaluation(ctx, access.company._id, Date.now());
  },
});

export const loadSample = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "notifications.read");
    if (notifyDryRun() !== "fixtures") {
      throw itamError("BAD_REQUEST", "Sample alerts are only available in the local notification dry run.");
    }
    const now = Date.now();
    const urgent = await notifyUsers(ctx, {
      tenantId: access.company._id,
      userIds: [access.user._id],
      severity: "urgent",
      title: "Sample urgent alert",
      body: "Local preview only. This did not create or retire an asset.",
      href: "/dashboard",
      digestKey: "sample:urgent",
      ruleKey: "sample",
      channels: ["push"],
      now,
    });
    const info = await notifyUsers(ctx, {
      tenantId: access.company._id,
      userIds: [access.user._id],
      severity: "info",
      title: "Sample digest item",
      body: "Local preview only. Email, Teams and Slack were not called.",
      href: "/dashboard",
      digestKey: "sample:info",
      ruleKey: "sample",
      channels: ["email"],
      now,
    });
    return { created: urgent.created + info.created };
  },
});

export const evaluateCompany = internalMutation({
  args: { tenantId: v.id("tenants"), now: v.number() },
  handler: async (ctx, args) => {
    return await runEvaluation(ctx, args.tenantId, args.now);
  },
});

/** Companies read per cron step. Each company then runs in its own mutation, so one failure stays with it. */
const CRON_BATCH = 50;

/** Hourly: schedules one evaluation per active company, a page at a time. */
export const evaluateAll = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const page = await ctx.db.query("tenants").paginate({ numItems: CRON_BATCH, cursor: args.cursor ?? null });
    let scheduled = 0;
    for (const company of page.page) {
      if (company.status !== "active") continue;
      await ctx.scheduler.runAfter(0, internal.alerts.evaluateCompany, { tenantId: company._id, now });
      scheduled += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.alerts.evaluateAll, { cursor: page.continueCursor, now });
    }
    return { scheduled };
  },
});

export const digestCompany = internalMutation({
  args: { tenantId: v.id("tenants"), now: v.number() },
  handler: async (ctx, args) => {
    return await runDigest(ctx, args.tenantId, args.now);
  },
});

/** Every 15 minutes: schedules a digest for each active company whose digest is due, a page at a time. */
export const digestAll = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const page = await ctx.db.query("tenants").paginate({ numItems: CRON_BATCH, cursor: args.cursor ?? null });
    let scheduled = 0;
    for (const company of page.page) {
      if (company.status !== "active") continue;
      const tenets = await loadTenets(ctx, company._id);
      if (!isDigestRunDue(now, tenets.notifications)) continue;
      await ctx.scheduler.runAfter(0, internal.alerts.digestCompany, { tenantId: company._id, now });
      scheduled += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.alerts.digestAll, { cursor: page.continueCursor, now });
    }
    return { scheduled };
  },
});

export const deliveryBundle = internalQuery({
  args: { notificationId: v.id("notifications") },
  handler: async (ctx, args) => {
    const notification = await ctx.db.get(args.notificationId);
    if (!notification) {
      return null;
    }
    const user = await ctx.db.get(notification.userId);
    if (!user || user.tenantId !== notification.tenantId) {
      return null;
    }
    const deliveries = await ctx.db
      .query("notificationDeliveries")
      .withIndex("by_notification", (q) => q.eq("notificationId", notification._id))
      .take(10);
    const company = await ctx.db.get(notification.tenantId);
    const devices = await ctx.db
      .query("pushDevices")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .take(10);
    return {
      notificationId: notification._id as string,
      userId: user._id as string,
      ruleKey: notification.ruleKey ?? null,
      companyName: company ? company.brandName?.trim() || company.name : null,
      pushDevices: devices
        .filter((row) => row.tenantId === notification.tenantId && !row.disabledAt)
        .map((row) => ({
          token: row.token,
          platform: row.platform ?? ("ios" as const),
          environment: row.environment,
          bundleId: row.bundleId ?? null,
        })),
      href: notification.href ?? null,
      title: notification.title,
      body: notification.body,
      email: user.email ?? null,
      brand: company ? await companyEmailBrand(ctx, company) : null,
      baseUrl: company ? publicCompanyUrl(company.slug, (await signupPolicy(ctx)).apexDomain) : null,
      teamsWebhook: await teamsWebhookForSend(ctx, notification.tenantId),
      slackWebhook: await slackWebhookForSend(ctx, notification.tenantId),
      deliveries: deliveries
        .filter((row) => row.tenantId === notification.tenantId)
        .map((row) => ({ id: row._id, channel: row.channel, status: row.status })),
    };
  },
});

export const recordDelivery = internalMutation({
  args: {
    deliveryId: v.id("notificationDeliveries"),
    status: deliveryStatus,
    detail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.deliveryId);
    if (!row || row.status !== "queued") {
      return { updated: false as const };
    }
    await ctx.db.patch(row._id, {
      status: args.status,
      ...(args.detail ? { detail: args.detail.slice(0, 80) } : {}),
      updatedAt: Date.now(),
    });
    return { updated: true as const };
  },
});
