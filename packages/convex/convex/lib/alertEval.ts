import type { AlertRuleKey, NotificationSeverity, Permission } from "@itam/shared";
import {
  ALERT_LIST_CAP,
  ALERT_RULE_AUDIENCE,
  ALERT_RULE_DEFAULTS,
  EXTERNAL_SOURCES,
  PRODUCT_NAME,
  TICKETING_PROVIDERS,
  WARRANTY_ALERT_DAYS,
  channelsForRule,
  effectiveReorderPoint,
  stockLevel,
  summarizeLabels,
  utcDateKey,
  warrantyIsExpiring,
  RENEWAL_ALERT_DAYS,
  contractDecisionDay,
  contractState,
  isPmDueWithinLead,
  isPmOverdue,
  isoWeekKey,
  matchOsLifecycle,
  renewalState,
} from "@itam/shared";
import { combineOsDisplay, loadOsRules } from "../endpointPosture";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { grantsForUser } from "./access";
import { hasFeature, loadModules } from "./features";
import { loadLocationScope } from "./locationScope";
import { overdueLoans } from "../loaners";
import { notifyDryRun } from "./notifyMode";
import { notifyUsers } from "./notifyFanout";
import { loadPreferences } from "./notifyPrefs";
import { loadTenets } from "./tenets";

type RuleState = {
  key: AlertRuleKey;
  enabled: boolean;
  severity: NotificationSeverity;
  email: boolean;
  teams: boolean;
  slack: boolean;
  push: boolean;
};

const AUDIENCE = ALERT_RULE_AUDIENCE;

async function loadRules(ctx: MutationCtx, tenantId: Id<"tenants">): Promise<RuleState[]> {
  const stored = await ctx.db
    .query("alertRules")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .take(20);
  return ALERT_RULE_DEFAULTS.map((rule) => {
    const saved = stored.find((row) => row.tenantId === tenantId && row.key === rule.key);
    if (!saved) {
      return {
        key: rule.key,
        enabled: true,
        severity: rule.severity,
        email: rule.email,
        teams: rule.teams,
        slack: rule.slack,
        push: rule.push,
      };
    }
    return {
      key: saved.key,
      enabled: saved.enabled,
      severity: saved.severity,
      email: saved.email,
      teams: saved.teams,
      slack: saved.slack ?? rule.slack,
      push: saved.push,
    };
  });
}

async function usersWithPermission(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  permission: Permission,
  options?: { requireAllLocations?: boolean },
) {
  const grantRows = await ctx.db
    .query("userRoleGrants")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .collect();
  const seen = new Set<Id<"users">>();
  const matched: Doc<"users">[] = [];
  for (const grant of grantRows) {
    if (grant.tenantId !== tenantId || seen.has(grant.userId)) continue;
    seen.add(grant.userId);
    const user = await ctx.db.get(grant.userId);
    if (!user || user.tenantId !== tenantId || user.isArchived || !user.accountEnabled || user.lifecycle !== "active") {
      continue;
    }
    const { permissions } = await grantsForUser(ctx, user);
    if (!permissions.includes(permission)) continue;
    if (options?.requireAllLocations) {
      const scope = await loadLocationScope(ctx, { user, permissions });
      if (!scope.all) continue;
    }
    matched.push(user);
  }
  return matched;
}

const ALERT_ASSET_SCAN_CAP = 2000;
const ALERT_STOCK_SCAN_CAP = 1000;

async function activeAssets(ctx: MutationCtx, tenantId: Id<"tenants">) {
  const assets = await ctx.db
    .query("assets")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(ALERT_ASSET_SCAN_CAP + 1);
  return assets.filter((asset) => asset.tenantId === tenantId).slice(0, ALERT_ASSET_SCAN_CAP);
}

export async function runEvaluation(ctx: MutationCtx, tenantId: Id<"tenants">, now: number) {
  const company = await ctx.db.get(tenantId);
  if (!company || company.status !== "active") {
    return { created: 0 };
  }
  const rules = await loadRules(ctx, tenantId);
  let created = 0;
  for (const rule of rules) {
    if (!rule.enabled) {
      continue;
    }
    if (rule.key === "acknowledgment_reminder") {
      created += await remindAcknowledgments(ctx, tenantId, rule, now);
      continue;
    }
    if (rule.key === "integration_failed") {
      created += await integrationFailures(ctx, tenantId, rule, now);
      continue;
    }
    const permission = AUDIENCE[rule.key];
    if (!permission) {
      continue;
    }
    const users = await usersWithPermission(ctx, tenantId, permission, { requireAllLocations: true });
    if (users.length === 0) {
      continue;
    }
    const summary = await summaryFor(ctx, tenantId, rule.key, now);
    if (!summary) {
      continue;
    }
    const result = await notifyUsers(ctx, {
      tenantId,
      userIds: users.map((user) => user._id),
      severity: rule.severity,
      title: summary.title,
      body: summary.body,
      href: summary.href,
      digestKey: summary.digestKey,
      ruleKey: rule.key,
      channels: channelsForRule(rule),
      now,
    });
    created += result.created;
  }
  return { created };
}

/**
 * Contracts whose decision day (end minus notice) is within RENEWAL_ALERT_DAYS
 * and licenses that renew within it. Only for modules the company has on.
 */
const LEASE_TAGS_SHOWN = 3;

/** Tags of assets a lease still covers: not archived and not already returned or retired. */
async function leasedTags(ctx: MutationCtx, tenantId: Id<"tenants">, contractId: Id<"contracts">) {
  const links = await ctx.db
    .query("contractAssets")
    .withIndex("by_contract", (q) => q.eq("contractId", contractId))
    .take(200);
  const tags: string[] = [];
  for (const link of links) {
    if (link.tenantId !== tenantId) continue;
    const asset = await ctx.db.get(link.assetId);
    if (asset && asset.tenantId === tenantId && !asset.isArchived && asset.status !== "retired") {
      tags.push(asset.assetTag);
    }
  }
  return tags.sort();
}

/** "PRN-1, PRN-2, PRN-3 and 3 more" */
export function leaseTagText(tags: string[]) {
  const shown = tags.slice(0, LEASE_TAGS_SHOWN).join(", ");
  const extra = tags.length - LEASE_TAGS_SHOWN;
  return extra > 0 ? `${shown} and ${extra} more` : shown;
}

async function renewalsDue(ctx: MutationCtx, tenantId: Id<"tenants">, now: number) {
  const modules = await loadModules(ctx, tenantId);
  const day = utcDateKey(now);
  const labels: string[] = [];
  if (hasFeature(modules, "contracts")) {
    const contracts = await ctx.db
      .query("contracts")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(1000);
    for (const contract of contracts) {
      if (contractState(contract, day, RENEWAL_ALERT_DAYS) === "decide_soon") {
        const decideBy = contractDecisionDay(contract.endDay!, contract.noticeDays);
        const tags = contract.kind === "lease" ? await leasedTags(ctx, tenantId, contract._id) : [];
        labels.push(
          tags.length > 0
            ? `${contract.name} (return or buy out ${leaseTagText(tags)} by ${decideBy})`
            : `${contract.name} (decide by ${decideBy})`,
        );
      }
    }
  }
  if (hasFeature(modules, "licenses")) {
    const licenses = await ctx.db
      .query("softwareLicenses")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(1000);
    for (const license of licenses) {
      if (renewalState(license.renewalDay, day, RENEWAL_ALERT_DAYS) === "soon") {
        labels.push(`${license.name} (${license.autoRenews ? "renews" : "ends"} ${license.renewalDay})`);
      }
    }
  }
  return labels;
}

async function summaryFor(ctx: MutationCtx, tenantId: Id<"tenants">, key: AlertRuleKey, now: number) {
  const date = utcDateKey(now);
  if (key === "loans_overdue") {
    if (!hasFeature(await loadModules(ctx, tenantId), "loaners")) {
      return null;
    }
    const overdue = await overdueLoans(ctx, tenantId, now);
    if (overdue.length === 0) {
      return null;
    }
    return {
      title: overdue.length === 1 ? "A loaner is overdue" : `${overdue.length} loaners are overdue`,
      body: `Still checked out past their return time: ${summarizeLabels(overdue.map((loan) => `${loan.assetTag} (${loan.borrowerName})`))}.`,
      href: "/loaners",
      digestKey: `loans_overdue:${date}`,
    };
  }
  if (key === "renewals_due") {
    const due = await renewalsDue(ctx, tenantId, now);
    if (due.length === 0) {
      return null;
    }
    return {
      title: due.length === 1 ? "A renewal needs a decision" : `${due.length} renewals need a decision`,
      body: `Within ${RENEWAL_ALERT_DAYS} days: ${summarizeLabels(due)}.`,
      href: "/contracts",
      // At most once a week while anything is due.
      digestKey: `renewals:${isoWeekKey(now)}`,
    };
  }
  if (key === "warranty_expiring") {
    const expiring = (await activeAssets(ctx, tenantId)).filter(
      (asset) =>
        asset.warrantyExpiresAt !== undefined &&
        warrantyIsExpiring(asset.warrantyExpiresAt, now, WARRANTY_ALERT_DAYS),
    );
    if (expiring.length === 0) {
      return null;
    }
    return {
      title: "Warranties expiring",
      body: `${expiring.length} active assets have a warranty ending within ${WARRANTY_ALERT_DAYS} days: ${summarizeLabels(expiring.map((asset) => asset.assetTag))}.`,
      href: "/reports",
      digestKey: `warranty:${date}`,
    };
  }
  if (key === "reliability_review") {
    const reviews = await ctx.db
      .query("reliabilityReviews")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(ALERT_LIST_CAP + 1);
    const tags: string[] = [];
    for (const review of reviews) {
      if (review.tenantId !== tenantId) {
        continue;
      }
      const asset = await ctx.db.get(review.assetId);
      if (!asset || asset.tenantId !== tenantId || asset.isArchived) {
        continue;
      }
      tags.push(asset.assetTag);
    }
    if (tags.length === 0) {
      return null;
    }
    return {
      title: "Open reliability reviews",
      body: `${tags.length} assets are in an open five-in-90 review: ${summarizeLabels(tags)}.`,
      href: "/support",
      digestKey: `reliability:${date}`,
    };
  }
  if (key === "discovery_backlog") {
    const pending = await ctx.db
      .query("discoveryCandidates")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "pending"))
      .take(201);
    const conflicts = await ctx.db
      .query("discoveryCandidates")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "conflict"))
      .take(201);
    const pendingCount = pending.filter((row) => row.tenantId === tenantId).length;
    const conflictCount = conflicts.filter((row) => row.tenantId === tenantId).length;
    if (pendingCount + conflictCount === 0) {
      return null;
    }
    return {
      title: "Discovery needs a person",
      body: `${pendingCount} devices are pending and ${conflictCount} are conflicts. Sync does not create assets.`,
      href: "/discovery",
      digestKey: `discovery:${date}`,
    };
  }
  if (key === "source_absent") {
    const absent = (await activeAssets(ctx, tenantId)).filter((asset) => asset.sourceAbsentSince !== undefined);
    if (absent.length === 0) {
      return null;
    }
    return {
      title: "Sources missing",
      body: `${absent.length} active assets are missing from a linked source: ${summarizeLabels(absent.map((asset) => asset.assetTag))}. The assets were not retired.`,
      href: "/discovery",
      digestKey: `absent:${date}`,
    };
  }
  if (key === "low_stock") {
    const { low, out } = await lowStockItems(ctx, tenantId);
    if (low.length + out.length === 0) {
      return null;
    }
    const parts = [];
    if (out.length > 0) parts.push(`${out.length} out of stock: ${summarizeLabels(out)}`);
    if (low.length > 0) parts.push(`${low.length} at or below the reorder point: ${summarizeLabels(low)}`);
    return {
      title: "Low stock",
      body: `${parts.join(". ")}.`,
      href: "/inventory",
      digestKey: `low-stock:${date}`,
    };
  }
  if (key === "audit_overdue") {
    const open = await ctx.db
      .query("auditCampaigns")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(100);
    const overdue: string[] = [];
    for (const campaign of open) {
      if (campaign.dueDay >= date) continue;
      const pendingRow = await ctx.db
        .query("auditAttestations")
        .withIndex("by_campaign", (q) => q.eq("campaignId", campaign._id))
        .filter((q) => q.eq(q.field("status"), "pending"))
        .first();
      if (pendingRow) overdue.push(campaign.name);
    }
    if (overdue.length === 0) return null;
    return {
      title: overdue.length === 1 ? "A self-audit is overdue" : `${overdue.length} self-audits are overdue`,
      body: `Past due with pending employee responses: ${summarizeLabels(overdue)}.`,
      href: "/audits",
      digestKey: `audit-overdue:${date}`,
    };
  }
  if (key === "maintenance_due") {
    if (!hasFeature(await loadModules(ctx, tenantId), "maintenance")) {
      return null;
    }
    const schedules = await ctx.db
      .query("maintenanceSchedules")
      .withIndex("by_company_active", (q) => q.eq("tenantId", tenantId).eq("isActive", true))
      .take(200);
    const overdue: string[] = [];
    const dueSoon: string[] = [];
    for (const s of schedules) {
      if (isPmOverdue(s.nextDueDay, date)) overdue.push(`${s.title} (${s.nextDueDay})`);
      else if (isPmDueWithinLead(s.nextDueDay, date, s.leadDays)) dueSoon.push(`${s.title} (${s.nextDueDay})`);
    }
    if (overdue.length + dueSoon.length === 0) return null;
    const parts = [];
    if (overdue.length > 0) parts.push(`${overdue.length} overdue: ${summarizeLabels(overdue)}`);
    if (dueSoon.length > 0) parts.push(`${dueSoon.length} due soon: ${summarizeLabels(dueSoon)}`);
    return {
      title: overdue.length > 0 ? "Preventive maintenance overdue" : "Preventive maintenance due soon",
      body: `${parts.join(". ")}.`,
      href: "/repairs",
      digestKey: `pm-due:${date}`,
    };
  }
  if (key === "os_eol_approaching") {
    const [assets, telemetry, rules] = await Promise.all([
      activeAssets(ctx, tenantId),
      ctx.db
        .query("assetTelemetry")
        .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
        .take(2000),
      loadOsRules(ctx),
    ]);
    const telByAsset = new Map(telemetry.filter((r) => r.tenantId === tenantId).map((r) => [r.assetId, r]));
    const eolTags: string[] = [];
    const approachingTags: string[] = [];
    for (const asset of assets) {
      if (asset.status === "retired") continue;
      const tel = telByAsset.get(asset._id);
      if (!tel) continue;
      const osDisplay = combineOsDisplay(tel.osName, tel.osVersion);
      if (!osDisplay) continue;
      const match = matchOsLifecycle(osDisplay, rules, date);
      if (match.status === "eol") eolTags.push(`${asset.assetTag} (${osDisplay})`);
      else if (match.status === "approaching_eol") approachingTags.push(`${asset.assetTag} (${osDisplay})`);
    }
    if (eolTags.length + approachingTags.length === 0) return null;
    const parts = [];
    if (eolTags.length > 0) parts.push(`${eolTags.length} past end of life: ${summarizeLabels(eolTags)}`);
    if (approachingTags.length > 0) parts.push(`${approachingTags.length} approaching EOL: ${summarizeLabels(approachingTags)}`);
    return {
      title: eolTags.length > 0 ? "Devices running end-of-life OS" : "OS end of life approaching",
      body: `${parts.join(". ")}.`,
      href: "/reports/posture",
      digestKey: `os-eol:${isoWeekKey(now)}`,
    };
  }
  return null;
}

/**
 * SKUs of active stock items that ran out, or are at or below their reorder
 * point. Items that were never stocked are left out.
 */
async function lowStockItems(ctx: MutationCtx, tenantId: Id<"tenants">) {
  const company = await ctx.db.get(tenantId);
  const items = await ctx.db
    .query("stockItems")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(ALERT_STOCK_SCAN_CAP + 1);
  const low: string[] = [];
  const out: string[] = [];
  for (const item of items.slice(0, ALERT_STOCK_SCAN_CAP)) {
    if (item.tenantId !== tenantId) {
      continue;
    }
    const balances = await ctx.db
      .query("stockBalances")
      .withIndex("by_item", (q) => q.eq("stockItemId", item._id))
      .take(40);
    const own = balances.filter((balance) => balance.tenantId === tenantId);
    // Never stocked anywhere: a new catalog entry, not a shortage.
    if (own.length === 0) {
      continue;
    }
    const onHand = own.reduce((sum, balance) => sum + balance.quantity, 0);
    const level = stockLevel(onHand, effectiveReorderPoint(item.reorderPoint, company?.defaultReorderPoint));
    if (level === "out") out.push(item.sku);
    if (level === "low") low.push(item.sku);
  }
  return { low: low.sort(), out: out.sort() };
}

async function integrationFailures(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  rule: RuleState,
  now: number,
) {
  const users = await usersWithPermission(ctx, tenantId, "admin.access");
  if (users.length === 0) {
    return 0;
  }
  let created = 0;
  for (const provider of [...EXTERNAL_SOURCES, ...TICKETING_PROVIDERS] as const) {
    const runs = await ctx.db
      .query("integrationSyncRuns")
      .withIndex("by_company_provider_started", (q) => q.eq("tenantId", tenantId).eq("provider", provider))
      .order("desc")
      .take(1);
    const run = runs[0];
    if (!run || run.tenantId !== tenantId || run.status !== "failed") {
      continue;
    }
    const result = await notifyUsers(ctx, {
      tenantId,
      userIds: users.map((user) => user._id),
      severity: rule.severity,
      title: `${provider} sync failed`,
      body: (run.error ?? "The last sync failed.").slice(0, 240),
      href: "/admin/integrations",
      digestKey: `integration:${provider}:${run._id}`,
      ruleKey: rule.key,
      channels: channelsForRule(rule),
      now,
    });
    created += result.created;
  }
  return created;
}

async function remindAcknowledgments(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  rule: RuleState,
  now: number,
) {
  const pending = await ctx.db
    .query("acknowledgments")
    .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "pending"))
    .take(100);
  let created = 0;
  for (const ack of pending) {
    if (ack.tenantId !== tenantId || ack.status !== "pending") {
      continue;
    }
    const assignment = await ctx.db.get(ack.custodyAssignmentId);
    const asset = assignment ? await ctx.db.get(assignment.assetId) : null;
    if (!assignment || assignment.tenantId !== tenantId || !asset || asset.tenantId !== tenantId || asset.isArchived) {
      continue;
    }
    const assignee = await ctx.db.get(ack.userId);
    if (!assignee || assignee.tenantId !== tenantId || assignee.isArchived) {
      continue;
    }
    const reminderHours = (await loadTenets(ctx, tenantId)).notifications.ackReminderHours;
    for (const hours of reminderHours) {
      if (now - ack.requestedAt < hours * 60 * 60 * 1000) {
        continue;
      }
      const result = await notifyUsers(ctx, {
        tenantId,
        userIds: [assignee._id],
        severity: rule.severity,
        title: "Acknowledgment reminder",
        body: `${asset.assetTag} ${asset.name} still needs your acknowledgment (${hours}h).`,
        href: `/asset/${asset._id}`,
        digestKey: `ack-reminder:${ack._id}:${hours}`,
        ruleKey: rule.key,
        channels: channelsForRule(rule),
        now,
      });
      created += result.created;
    }
  }
  return created;
}

export async function runDigest(ctx: MutationCtx, tenantId: Id<"tenants">, now: number) {
  const company = await ctx.db.get(tenantId);
  if (!company || company.status !== "active") {
    return { created: 0 };
  }
  const users = await ctx.db
    .query("users")
    .withIndex("by_tenant_archived_and_lifecycle", (q) =>
      q.eq("tenantId", tenantId).eq("isArchived", false),
    )
    .collect();
  await releaseHeldChannel(ctx, tenantId, "teams", now);
  await releaseHeldChannel(ctx, tenantId, "slack", now);
  const digestKey = `digest:${utcDateKey(now)}`;
  let created = 0;
  for (const user of users) {
    if (user.tenantId !== tenantId || user.isArchived) {
      continue;
    }
    const prefs = await loadPreferences(ctx, tenantId, user._id);
    const unread = await ctx.db
      .query("notifications")
      .withIndex("by_company_user_read", (q) =>
        q.eq("tenantId", tenantId).eq("userId", user._id).eq("isRead", false),
      )
      .take(50);
    const info = unread.filter(
      (row) =>
        row.tenantId === tenantId &&
        row.userId === user._id &&
        row.severity === "info" &&
        row.includedInDigestAt === undefined &&
        row.ruleKey !== "daily_digest",
    );
    if (info.length === 0) {
      continue;
    }
    if (!prefs.digest) {
      // Turned off: the alerts stay in the inbox, and nothing held is emailed later.
      await closeHeld(ctx, tenantId, info, now, "digest_off");
      continue;
    }
    const result = await notifyUsers(ctx, {
      tenantId,
      userIds: [user._id],
      severity: "info",
      title: `Daily ${PRODUCT_NAME} digest`,
      body: summarizeLabels(info.map((row) => row.title), 8),
      href: "/dashboard",
      digestKey,
      ruleKey: "daily_digest",
      channels: ["email"],
      now,
      forceOutbound: true,
    });
    created += result.created;
    await closeHeld(ctx, tenantId, info, now, "digest");
  }
  return { created };
}

async function closeHeld(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  rows: Array<Doc<"notifications">>,
  now: number,
  detail: "digest" | "digest_off",
) {
  for (const row of rows) {
    await ctx.db.patch(row._id, { includedInDigestAt: now });
    const deliveries = await ctx.db
      .query("notificationDeliveries")
      .withIndex("by_notification", (q) => q.eq("notificationId", row._id))
      .take(10);
    for (const delivery of deliveries) {
      if (delivery.tenantId === tenantId && delivery.status === "held") {
        await ctx.db.patch(delivery._id, { status: "skipped", detail, updatedAt: now });
      }
    }
  }
}

const CHANNEL_RELEASE_CAP = 50;

/**
 * Teams and Slack posts held during quiet hours go out when the digest runs.
 * The digest itself is an email, so it never carried them.
 */
async function releaseHeldChannel(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  channel: "teams" | "slack",
  now: number,
) {
  const held = await ctx.db
    .query("notificationDeliveries")
    .withIndex("by_company_channel_status", (q) =>
      q.eq("tenantId", tenantId).eq("channel", channel).eq("status", "held"),
    )
    .take(CHANNEL_RELEASE_CAP);
  const mode = notifyDryRun();
  const scheduled = new Set<string>();
  for (const delivery of held) {
    if (mode === "fixtures" || mode === "fail") {
      await ctx.db.patch(delivery._id, {
        status: mode === "fixtures" ? "dry_run" : "failed",
        detail: mode === "fixtures" ? "fixture" : "forced_failure",
        updatedAt: now,
      });
      continue;
    }
    await ctx.db.patch(delivery._id, { status: "queued", detail: "after_quiet_hours", updatedAt: now });
    if (!scheduled.has(delivery.notificationId)) {
      scheduled.add(delivery.notificationId);
      await ctx.scheduler.runAfter(0, internal.alertsDispatch.dispatchDeliveries, {
        notificationId: delivery.notificationId,
      });
    }
  }
}
