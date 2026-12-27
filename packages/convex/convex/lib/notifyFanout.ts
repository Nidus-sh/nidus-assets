import { canMuteAlertRule, isAlertRuleKey, isQuietHours, type OutboundChannel } from "@itam/shared";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { notifyDryRun } from "./notifyMode";
import { loadPreferences } from "./notifyPrefs";
import { loadTenets } from "./tenets";

export async function notifyUsers(
  ctx: MutationCtx,
  args: {
    tenantId: Id<"tenants">;
    userIds: Array<Id<"users">>;
    severity: "info" | "urgent";
    title: string;
    body: string;
    href?: string;
    digestKey: string;
    ruleKey: string;
    channels: OutboundChannel[];
    now: number;
    forceOutbound?: boolean;
  },
) {
  const title = args.title.trim().slice(0, 140);
  const body = args.body.trim().slice(0, 800);
  const seen = new Set<string>();
  let created = 0;
  // Teams and Slack post to one company channel, not to each person, so each
  // is queued once per alert. If anyone already has this alert, channel posts ran then.
  let teamsDone = false;
  let slackDone = false;
  if (args.channels.includes("teams") || args.channels.includes("slack")) {
    for (const userId of new Set(args.userIds)) {
      const prior = await ctx.db
        .query("notifications")
        .withIndex("by_company_user_digest", (q) =>
          q.eq("tenantId", args.tenantId).eq("userId", userId).eq("digestKey", args.digestKey),
        )
        .unique();
      if (prior) {
        teamsDone = true;
        slackDone = true;
        break;
      }
    }
  }
  for (const userId of args.userIds) {
    if (seen.has(userId)) {
      continue;
    }
    seen.add(userId);
    const user = await ctx.db.get(userId);
    if (!user || user.tenantId !== args.tenantId || user.isArchived) {
      continue;
    }
    const existing = await ctx.db
      .query("notifications")
      .withIndex("by_company_user_digest", (q) =>
        q.eq("tenantId", args.tenantId).eq("userId", userId).eq("digestKey", args.digestKey),
      )
      .unique();
    if (existing) {
      continue;
    }
    // A person's own settings apply to company alert rules only. Approvals,
    // scheduled reports and service notices still go out.
    const alertRule = isAlertRuleKey(args.ruleKey);
    const prefs = alertRule ? await loadPreferences(ctx, args.tenantId, userId) : null;
    if (prefs && canMuteAlertRule(args.ruleKey) && prefs.mutedRules.includes(args.ruleKey)) {
      continue;
    }
    const notificationId = await ctx.db.insert("notifications", {
      tenantId: args.tenantId,
      userId,
      channel: "in_app",
      severity: args.severity,
      title,
      body,
      ...(args.href ? { href: args.href } : {}),
      isRead: false,
      digestKey: args.digestKey,
      ruleKey: args.ruleKey,
      createdAt: args.now,
    });
    const tenets = await loadTenets(ctx, args.tenantId);
    const hold =
      !args.forceOutbound &&
      args.severity !== "urgent" &&
      isQuietHours(args.now, tenets.notifications.quietHourStartUtc, tenets.notifications.quietHourEndUtc);
    const mode = notifyDryRun();
    let queued = false;
    for (const channel of args.channels) {
      if (channel === "teams") {
        if (teamsDone) {
          continue;
        }
        teamsDone = true;
      }
      if (channel === "slack") {
        if (slackDone) {
          continue;
        }
        slackDone = true;
      }
      const userOff = prefs !== null && ((channel === "email" && !prefs.email) || (channel === "push" && !prefs.push));
      if (userOff) {
        await ctx.db.insert("notificationDeliveries", {
          tenantId: args.tenantId,
          notificationId,
          userId,
          channel,
          status: "skipped",
          detail: "user_off",
          createdAt: args.now,
          updatedAt: args.now,
        });
        continue;
      }
      const status = hold ? "held" : mode === "fixtures" ? "dry_run" : mode === "fail" ? "failed" : "queued";
      const detail = hold ? "quiet_hours" : mode === "fixtures" ? "fixture" : mode === "fail" ? "forced_failure" : undefined;
      await ctx.db.insert("notificationDeliveries", {
        tenantId: args.tenantId,
        notificationId,
        userId,
        channel,
        status,
        ...(detail ? { detail } : {}),
        createdAt: args.now,
        updatedAt: args.now,
      });
      if (status === "queued") {
        queued = true;
      }
    }
    if (queued) {
      await ctx.scheduler.runAfter(0, internal.alertsDispatch.dispatchDeliveries, { notificationId });
    }
    created += 1;
  }
  return { created };
}
