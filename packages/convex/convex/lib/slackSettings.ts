import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { last4 } from "./discoverySettings";
import { publicHttpsOrigin } from "./mdmSources";
import { openSecret } from "./secretBox";

type Reader = QueryCtx | MutationCtx;

const MIN_URL = 12;
const MAX_URL = 512;

/**
 * Hosts that serve Slack Incoming Webhooks and Workflow Builder webhooks.
 * Anything else is refused so a saved URL cannot point Convex at a private,
 * loopback, or third-party address.
 */
const SLACK_HOSTS = new Set(["hooks.slack.com", "hooks.slack-gov.com"]);
const SLACK_PATH_PREFIXES = ["/services/", "/triggers/", "/workflows/"];

export function isSlackWebhookHost(host: string) {
  return SLACK_HOSTS.has(host.toLowerCase());
}

export function canonicalSlackWebhook(value: string) {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (
    !publicHttpsOrigin(url.origin) ||
    url.username ||
    url.password ||
    !isSlackWebhookHost(url.hostname) ||
    !SLACK_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix) && url.pathname.length > prefix.length)
  ) {
    return null;
  }
  const normalized = url.toString();
  if (normalized.length < MIN_URL || normalized.length > MAX_URL) {
    return null;
  }
  return normalized;
}

export function slackEnvMatchesCompany(slug: string) {
  const expected = process.env.ITAM_SLACK_COMPANY_SLUG?.trim();
  return Boolean(expected && expected === slug);
}

export function slackEnvWebhook() {
  return canonicalSlackWebhook(process.env.ITAM_SLACK_WEBHOOK_URL ?? "");
}

async function slackRow(ctx: Reader, tenantId: Id<"tenants">) {
  const rows = await ctx.db
    .query("integrationConfigs")
    .withIndex("by_company_and_provider", (q) => q.eq("tenantId", tenantId).eq("provider", "slack"))
    .take(1);
  return rows[0] ?? null;
}

export async function publicSlack(ctx: Reader, company: Doc<"tenants">) {
  const row = await slackRow(ctx, company._id);
  if (row) {
    const webhook = openSecret(row.secretValue, "integration", row.tenantId);
    return {
      enabled: row.enabled,
      source: "database" as const,
      configured: Boolean(webhook && webhook.length >= MIN_URL),
      last4: last4(webhook),
      updatedAt: row.updatedAt,
    };
  }
  const envWebhook = slackEnvMatchesCompany(company.slug) ? slackEnvWebhook() : null;
  if (envWebhook) {
    return {
      enabled: true,
      source: "environment" as const,
      configured: true,
      last4: last4(envWebhook),
      updatedAt: null,
    };
  }
  return {
    enabled: false,
    source: "unconfigured" as const,
    configured: false,
    last4: null,
    updatedAt: null,
  };
}

/** Saved row wins. A disabled row does not fall back to env. Null when the URL is not a Slack webhook. */
export async function slackWebhookForSend(ctx: Reader, tenantId: Id<"tenants">) {
  const company = await ctx.db.get(tenantId);
  if (!company || company.status !== "active") {
    return null;
  }
  const row = await slackRow(ctx, tenantId);
  if (row) {
    if (!row.enabled || !row.secretValue) {
      return null;
    }
    return canonicalSlackWebhook(openSecret(row.secretValue, "integration", row.tenantId) ?? "");
  }
  if (!slackEnvMatchesCompany(company.slug)) {
    return null;
  }
  return slackEnvWebhook();
}
