import {
  FRESHDESK_FIXTURE_LINK_TAG,
  FRESHDESK_FIXTURE_REVIEW_TAG,
  FRESHDESK_FIXTURE_UNKNOWN_TAG,
  LIST_CAP,
  RELIABILITY_RECURRING_THRESHOLD,
  TICKETING_PROVIDERS,
  TICKETING_PROVIDER_LABELS,
  canonicalAssetTag,
  freshdeskNewTicketUrl,
  normalizeTicketingProvider,
  parseTicketingRef,
  ticketQualifies,
  ticketingNewTicketUrl,
  ticketingTicketHref,
  ticketingTicketUrl,
  type TicketClassification,
  type TicketingProvider,
} from "@itam/shared";
import { v } from "convex/values";
import { findAssetByTag } from "./lib/assetTags";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requirePermission } from "./lib/access";
import { assetOutOfScope, inScope, loadLocationScope, type LocationScope } from "./lib/locationScope";
import { writeAudit } from "./lib/audit";
import { companyBySlug, requireCompanyDoc } from "./lib/company";
import { assertSecretOmitted } from "./lib/discoverySettings";
import { itamError } from "./lib/errors";
import { hasEntitlement, requireEntitlement } from "./lib/billing";
import { hasFeature, loadModules } from "./lib/features";
import {
  checkFreshdeskConnection,
  type FreshdeskConnectionCheck,
} from "./lib/freshdeskFetch";
import {
  evaluateAssetReliability,
  findTicket,
  ingestIncomingTickets,
  liveReliability,
  type TicketIngestStats,
} from "./lib/freshdeskIngest";
import {
  freshdeskFixtures,
  type IngestChannel,
  type ParsedFreshdeskTicket,
} from "./lib/freshdeskModel";
import {
  describeFreshdeskRow,
  existingFreshdeskSecrets,
  freshdeskAuditView,
  freshdeskEnvMatchesCompany,
  freshdeskRuntimeFromRow,
  normalizeFreshdeskWrite,
  parseFreshdeskSettings,
  readFreshdeskEnv,
  type FreshdeskRuntime,
} from "./lib/freshdeskSettings";
import { localDevBypassEnabled } from "./lib/localDevBypass";
import { ticketClassification, ticketingProvider } from "./validators";
import { sealSecret } from "./lib/secretBox";
import { sidebarTokenFor } from "./lib/freshdeskAuth";
import {
  describeTicketingRow,
  existingProviderSecrets,
  freshdeskEnvRuntime,
  normalizeTicketingWrite,
  publicSettingsExtra,
  publicSettingsOrigin,
  runtimeBaseOrigin,
  runtimeSecrets,
  ticketingProviderRows,
  ticketingRuntimeFromRow,
  webhookSecretForRow,
  type PublicTicketingSettings,
  type TicketingRuntime,
} from "./lib/ticketingSources";
import {
  checkTicketingConnection,
  createTicketingTicket,
  fetchTicketingTicket,
  fetchTicketingTickets,
  lookupErrorMessage,
  type TicketingConnectionCheck,
} from "./lib/ticketingFetch";

type Reader = QueryCtx | MutationCtx;

const ENV_OVERLAP_MS = 2 * 60 * 60 * 1000;

const ticketValidator = v.object({
  freshdeskTicketId: v.string(),
  subject: v.string(),
  status: v.string(),
  openedAt: v.union(v.number(), v.null()),
  url: v.union(v.string(), v.null()),
  requesterEmail: v.union(v.string(), v.null()),
  description: v.union(v.string(), v.null()),
  explicitTags: v.array(v.string()),
});

const channelValidator = v.union(
  v.literal("webhook_new"),
  v.literal("sync"),
  v.literal("sample"),
  v.literal("manual"),
  v.literal("sidebar"),
);

export type ConnectedTicketingProvider = {
  provider: TicketingProvider;
  label: string;
  newTicketUrl: string | null;
  supportsCreate: boolean;
  supportsSidebar: boolean;
  ingestSince: number | null;
};

function freshdeskDryRun(): "fixtures" | "fail" | null {
  const mode = process.env.ITAM_FRESHDESK_DRY_RUN?.trim();
  if (mode === "fail") {
    return "fail";
  }
  if (mode === "fixtures" || localDevBypassEnabled()) {
    return "fixtures";
  }
  return null;
}

function safeError(error: unknown, secrets: string[], provider: TicketingProvider = "freshdesk") {
  const label = TICKETING_PROVIDER_LABELS[provider];
  const message = error instanceof Error ? error.message : `${label} sync failed.`;
  let safe = message;
  for (const secret of secrets) {
    if (secret.length >= 8) {
      safe = safe.split(secret).join("[redacted]");
    }
  }
  return safe.slice(0, 300);
}

async function providerRows(ctx: Reader, tenantId: Id<"tenants">) {
  return await ticketingProviderRows(ctx, tenantId, "freshdesk");
}

async function saveProviderRow(
  ctx: MutationCtx,
  args: {
    provider: TicketingProvider;
    rows: Doc<"integrationConfigs">[];
    current: Doc<"integrationConfigs"> | null;
    tenantId: Id<"tenants">;
    enabled: boolean;
    settingsJson: string;
    secretEnvName: string;
    secretValue?: string;
    actorUserId: Id<"users">;
    now: number;
  },
) {
  const document = {
    tenantId: args.tenantId,
    provider: args.provider,
    enabled: args.enabled,
    settingsJson: args.settingsJson,
    secretEnvName: args.secretEnvName,
    ...(args.secretValue
      ? { secretValue: sealSecret(args.secretValue, "integration", args.tenantId) }
      : { secretValue: undefined }),
    updatedByUserId: args.actorUserId,
    updatedAt: args.now,
  };
  const configId = args.current ? args.current._id : await ctx.db.insert("integrationConfigs", document);
  if (args.current) {
    await ctx.db.patch(args.current._id, document);
  }
  for (const extra of args.rows.slice(1)) {
    await ctx.db.delete(extra._id);
  }
  return configId;
}

async function runtimeForCompany(ctx: Reader, company: Doc<"tenants">, now: number): Promise<FreshdeskRuntime | null> {
  // Ticketing is an add-on (#97): without it nothing syncs and webhooks are refused; settings stay.
  if (!(await hasEntitlement(ctx, company, "freshdesk"))) {
    return null;
  }
  const rows = await providerRows(ctx, company._id);
  const row = rows[0] ?? null;
  if (row) {
    return freshdeskRuntimeFromRow(row, now);
  }
  const env = readFreshdeskEnv();
  if (!env || !freshdeskEnvMatchesCompany(company.slug)) {
    return null;
  }
  return {
    ...env,
    ingestSince: now - ENV_OVERLAP_MS,
    persistWatermark: false,
  };
}

async function runtimeForProvider(
  ctx: Reader,
  company: Doc<"tenants">,
  provider: TicketingProvider,
  now: number,
): Promise<TicketingRuntime | null> {
  if (!(await hasEntitlement(ctx, company, "freshdesk"))) {
    return null;
  }
  const rows = await ticketingProviderRows(ctx, company._id, provider);
  const row = rows[0] ?? null;
  if (row) {
    return ticketingRuntimeFromRow(provider, row, now);
  }
  if (provider === "freshdesk") {
    return freshdeskEnvRuntime(company.slug, now);
  }
  return null;
}

async function loadAllPublicProviderSettings(
  ctx: Reader,
  company: Doc<"tenants">,
): Promise<Record<TicketingProvider, PublicTicketingSettings>> {
  const out = {} as Record<TicketingProvider, PublicTicketingSettings>;
  for (const provider of TICKETING_PROVIDERS) {
    const rows = await ticketingProviderRows(ctx, company._id, provider);
    out[provider] = describeTicketingRow(provider, rows[0] ?? null, company.slug);
  }
  return out;
}

function summarizeConnectedProviders(
  all: Record<TicketingProvider, PublicTicketingSettings>,
): ConnectedTicketingProvider[] {
  const connected: ConnectedTicketingProvider[] = [];
  for (const provider of TICKETING_PROVIDERS) {
    const settings = all[provider];
    const origin = publicSettingsOrigin(settings);
    if (!settings.enabled || settings.problem || !origin) continue;
    connected.push({
      provider,
      label: settings.label,
      newTicketUrl: ticketingNewTicketUrl(provider, origin, publicSettingsExtra(settings)),
      supportsCreate: settings.supportsCreate,
      supportsSidebar: settings.supportsSidebar,
      ingestSince: settings.ingestSince,
    });
  }
  return connected;
}

/**
 * A ticket as `scope` (#66) may see it: links to assets outside the scope are
 * left out, and a ticket linked only to such assets is hidden (null). Unlinked
 * tickets name no location, so everyone with support.read sees them.
 */
async function presentTicket(ctx: Reader, ticket: Doc<"tickets">, scope: LocationScope) {
  const links = await ctx.db
    .query("ticketAssetLinks")
    .withIndex("by_ticket", (q) => q.eq("ticketId", ticket._id))
    .take(10);
  const presented = [];
  let hiddenLinks = 0;
  for (const link of links) {
    if (link.tenantId !== ticket.tenantId) {
      continue;
    }
    const asset = await ctx.db.get(link.assetId);
    if (!asset || asset.tenantId !== ticket.tenantId) {
      continue;
    }
    if (!inScope(scope, asset.locationId)) {
      hiddenLinks += 1;
      continue;
    }
    presented.push({
      id: link._id,
      assetId: asset._id,
      assetTag: asset.assetTag,
      assetName: asset.name,
      linkSource: link.linkSource,
      linkedAt: link.linkedAt,
      qualifying: link.qualifying,
    });
  }
  if (hiddenLinks > 0 && presented.length === 0) {
    return null;
  }
  const provider = normalizeTicketingProvider(ticket.provider);
  return {
    id: ticket._id,
    provider,
    providerLabel: TICKETING_PROVIDER_LABELS[provider],
    external: {
      ticketId: ticket.freshdeskTicketId,
      freshdeskTicketId: ticket.freshdeskTicketId,
      subject: ticket.subject,
      status: ticket.status,
      openedAt: ticket.openedAt,
      url: ticket.url ?? null,
      requesterEmail: ticket.requesterEmail ?? null,
      descriptionExcerpt: ticket.descriptionExcerpt ?? null,
    },
    itam: {
      origin: ticket.origin,
      classification: ticket.classification,
      classifiedAt: ticket.classifiedAt ?? null,
      assetTagsSeen: ticket.assetTagsSeen,
      links: presented,
    },
  };
}

/** A reliability review, or null when its asset is gone or outside `scope` (#66). */
type LiveOf = (assetId: Id<"assets">) => Promise<Awaited<ReturnType<typeof liveReliability>>>;

/** One live reliability lookup per asset for the length of a query (#172). */
function memoLive(ctx: Reader, tenantId: Id<"tenants">, now: number): LiveOf {
  const cache = new Map<Id<"assets">, ReturnType<typeof liveReliability>>();
  return (assetId) => {
    let found = cache.get(assetId);
    if (!found) {
      found = liveReliability(ctx, tenantId, assetId, now);
      cache.set(assetId, found);
    }
    return found;
  };
}

async function presentReview(
  ctx: Reader,
  review: Doc<"reliabilityReviews">,
  now: number,
  scope: LocationScope,
  liveOf: LiveOf = memoLive(ctx, review.tenantId, now),
) {
  const asset = await ctx.db.get(review.assetId);
  if (!asset || asset.tenantId !== review.tenantId || !inScope(scope, asset.locationId)) {
    return null;
  }
  const live =
    review.status === "open"
      ? (await liveOf(asset._id)).snapshot
      : { qualifyingTicketCount: review.qualifyingTicketCount, recurringIncidentCount: review.recurringIncidentCount ?? 0 };
  return {
    id: review._id,
    assetId: asset._id,
    assetTag: asset.assetTag,
    assetName: asset.name,
    assetStatus: asset.status,
    assetArchived: asset.isArchived,
    status: review.status,
    qualifyingTicketCount: review.qualifyingTicketCount,
    recurringIncidentCount: review.recurringIncidentCount ?? 0,
    windowStart: review.windowStart,
    windowEnd: review.windowEnd,
    openedAt: review.openedAt,
    resolvedAt: review.resolvedAt ?? null,
    liveQualifyingTicketCount: live.qualifyingTicketCount,
    liveRecurringIncidentCount: live.recurringIncidentCount,
    recordKind: "itam" as const,
  };
}

/* ------------------------------ Admin settings ------------------------------- */

export const getSettings = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const rows = await providerRows(ctx, access.company._id);
    const settings = describeFreshdeskRow(rows[0] ?? null, access.company.slug);
    const recent = await ctx.db
      .query("integrationSyncRuns")
      .withIndex("by_company_provider_started", (q) =>
        q.eq("tenantId", access.company._id).eq("provider", "freshdesk"),
      )
      .order("desc")
      .take(1);
    const run = recent[0] ?? null;
    const secrets = existingFreshdeskSecrets(rows[0] ?? null);
    const envSecrets = !rows[0] && freshdeskEnvMatchesCompany(access.company.slug) ? readFreshdeskEnv() : null;
    const webhookSecret = secrets.webhookSecret ?? envSecrets?.webhookSecret ?? null;
    const payload = {
      ...settings,
      /** Paste into the Freshdesk sidebar app. Not the webhook secret, and it cannot create tickets. */
      sidebarToken: webhookSecret ? await sidebarTokenFor(webhookSecret, "freshdesk") : null,
      sampleAllowed: freshdeskDryRun() === "fixtures",
      fixtureTags: {
        link: FRESHDESK_FIXTURE_LINK_TAG,
        review: FRESHDESK_FIXTURE_REVIEW_TAG,
        unknown: FRESHDESK_FIXTURE_UNKNOWN_TAG,
      },
      lastSync: run
        ? {
            status: run.status,
            startedAt: run.startedAt,
            finishedAt: run.finishedAt ?? null,
            error: run.error ?? null,
          }
        : null,
    };
    assertSecretOmitted(payload, [secrets.apiKey, secrets.webhookSecret, envSecrets?.apiKey, envSecrets?.webhookSecret]);
    return payload;
  },
});

export const listProviderSettings = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const entitled = await hasEntitlement(ctx, access.company, "freshdesk");
    const providers = [];
    const allRawSecrets: Array<string | null | undefined> = [];
    for (const provider of TICKETING_PROVIDERS) {
      const rows = await ticketingProviderRows(ctx, access.company._id, provider);
      const row = rows[0] ?? null;
      const described = describeTicketingRow(provider, row, access.company.slug);
      const recent = await ctx.db
        .query("integrationSyncRuns")
        .withIndex("by_company_provider_started", (q) =>
          q.eq("tenantId", access.company._id).eq("provider", provider),
        )
        .order("desc")
        .take(1);
      const run = recent[0] ?? null;
      const rawSecrets = existingProviderSecrets(provider, row);
      allRawSecrets.push(...Object.values(rawSecrets));
      if (provider === "freshdesk" && !row && freshdeskEnvMatchesCompany(access.company.slug)) {
        const env = readFreshdeskEnv();
        allRawSecrets.push(env?.apiKey, env?.webhookSecret);
      }
      const webhookSecret = webhookSecretForRow(provider, row, access.company.slug);
      providers.push({
        ...described,
        sidebarToken: webhookSecret ? await sidebarTokenFor(webhookSecret, provider) : null,
        lastSync: run
          ? {
              status: run.status,
              startedAt: run.startedAt,
              finishedAt: run.finishedAt ?? null,
              error: run.error ?? null,
            }
          : null,
      });
    }
    const payload = {
      entitled,
      sampleAllowed: freshdeskDryRun() === "fixtures",
      providers,
    };
    assertSecretOmitted(payload, allRawSecrets);
    return payload;
  },
});

export const updateSettings = mutation({
  args: {
    enabled: v.boolean(),
    domain: v.string(),
    assetTagField: v.optional(v.string()),
    apiKey: v.optional(v.string()),
    webhookSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    if (args.enabled) {
      await requireEntitlement(ctx, access.company, "freshdesk");
    }
    const rows = await providerRows(ctx, access.company._id);
    const current = rows[0] ?? null;
    const now = Date.now();
    const existing = existingFreshdeskSecrets(current);
    const stored = parseFreshdeskSettings(current?.settingsJson);
    const next = normalizeFreshdeskWrite(args, existing, stored.ingestSince, now);
    const after = freshdeskAuditView({
      enabled: next.enabled,
      domain: next.domain,
      assetTagField: next.assetTagField,
      ingestSince: next.ingestSince,
      apiKey: next.apiKey,
      webhookSecret: next.webhookSecret,
    });
    assertSecretOmitted(after, [args.apiKey, args.webhookSecret, next.apiKey, next.webhookSecret]);
    const configId = await saveProviderRow(ctx, {
      provider: "freshdesk",
      rows,
      current,
      tenantId: access.company._id,
      enabled: next.enabled,
      settingsJson: next.settingsJson,
      secretEnvName: "FRESHDESK_API_KEY",
      secretValue: next.secretValue,
      actorUserId: access.user._id,
      now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.freshdesk_settings_updated",
      entityTable: "integrationConfigs",
      entityId: configId,
      afterJson: JSON.stringify(after),
    });
    return {
      updatedAt: now,
      apiKeyLast4: after.apiKey.last4,
      webhookSecretLast4: after.webhookSecret.last4,
      ingestSince: next.ingestSince,
    };
  },
});

export const saveProviderSettings = mutation({
  args: {
    provider: ticketingProvider,
    enabled: v.boolean(),
    fields: v.record(v.string(), v.string()),
    secrets: v.optional(v.record(v.string(), v.string())),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    if (args.enabled) {
      await requireEntitlement(ctx, access.company, "freshdesk");
    }
    const rows = await ticketingProviderRows(ctx, access.company._id, args.provider);
    const current = rows[0] ?? null;
    const now = Date.now();
    const next = normalizeTicketingWrite(
      args.provider,
      { enabled: args.enabled, fields: args.fields, secrets: args.secrets },
      current,
      now,
    );
    assertSecretOmitted(next.auditView, next.rawSecrets);
    const configId = await saveProviderRow(ctx, {
      provider: args.provider,
      rows,
      current,
      tenantId: access.company._id,
      enabled: next.enabled,
      settingsJson: next.settingsJson,
      secretEnvName: next.secretEnvName,
      secretValue: next.secretValue,
      actorUserId: access.user._id,
      now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action:
        args.provider === "freshdesk"
          ? "admin.freshdesk_settings_updated"
          : "admin.ticketing_settings_updated",
      entityTable: "integrationConfigs",
      entityId: configId,
      afterJson: JSON.stringify(next.auditView),
    });
    return {
      provider: args.provider,
      updatedAt: now,
      ingestSince: next.ingestSince,
      secretsLast4: next.secretsLast4,
    };
  },
});

/* ------------------------------ Ticket queries ------------------------------- */

export const overview = query({
  args: { provider: v.optional(ticketingProvider) },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "support.read");
    const scope = await loadLocationScope(ctx, access);
    const now = Date.now();
    const liveOf = memoLive(ctx, access.company._id, now);
    const ticketScanLimit = args.provider || !scope.all ? LIST_CAP * 4 : LIST_CAP + 1;
    const rows = await ctx.db
      .query("tickets")
      .withIndex("by_company_and_opened", (q) => q.eq("tenantId", access.company._id))
      .order("desc")
      .take(ticketScanLimit);
    const tickets = [];
    for (const row of rows) {
      if (tickets.length >= LIST_CAP) break;
      if (args.provider && normalizeTicketingProvider(row.provider) !== args.provider) {
        continue;
      }
      const presented = await presentTicket(ctx, row, scope);
      if (presented) tickets.push(presented);
    }
    const reviews = [];
    const reviewScanLimit = scope.all ? LIST_CAP : LIST_CAP * 3;
    for (const status of ["open", "replacement_recommended", "dismissed"] as const) {
      const found = await ctx.db
        .query("reliabilityReviews")
        .withIndex("by_company_and_status", (q) => q.eq("tenantId", access.company._id).eq("status", status))
        .take(reviewScanLimit);
      let countForStatus = 0;
      for (const review of found) {
        if (countForStatus >= LIST_CAP) break;
        const presented = await presentReview(ctx, review, now, scope, liveOf);
        if (presented) {
          reviews.push(presented);
          countForStatus += 1;
        }
      }
    }
    const seenAssets = new Set<string>();
    const recurringSignals = [];
    for (const ticket of tickets) {
      for (const link of ticket.itam.links) {
        if (seenAssets.has(link.assetId) || seenAssets.size >= 40) {
          continue;
        }
        seenAssets.add(link.assetId);
        const live = await liveOf(link.assetId);
        if (
          live.snapshot.recurringIncidentCount >= RELIABILITY_RECURRING_THRESHOLD &&
          !live.snapshot.reviewRequired
        ) {
          recurringSignals.push({
            assetId: link.assetId,
            assetTag: link.assetTag,
            assetName: link.assetName,
            recurringClassification: live.snapshot.recurringClassification,
            recurringIncidentCount: live.snapshot.recurringIncidentCount,
            qualifyingTicketCount: live.snapshot.qualifyingTicketCount,
            provisional: true as const,
          });
        }
      }
    }
    const entitled = await hasEntitlement(ctx, access.company, "freshdesk");
    const allSettings = await loadAllPublicProviderSettings(ctx, access.company);
    const connectedProviders = entitled ? summarizeConnectedProviders(allSettings) : [];
    const primary = connectedProviders[0] ?? null;
    return {
      tickets,
      capped: rows.length > LIST_CAP,
      reviews,
      recurringSignals,
      sampleAllowed: freshdeskDryRun() === "fixtures",
      fixtureTags: {
        link: FRESHDESK_FIXTURE_LINK_TAG,
        review: FRESHDESK_FIXTURE_REVIEW_TAG,
        unknown: FRESHDESK_FIXTURE_UNKNOWN_TAG,
      },
      connectedProviders,
      connector: {
        enabled: connectedProviders.length > 0,
        ingestSince: entitled ? (allSettings.freshdesk.ingestSince ?? primary?.ingestSince ?? null) : null,
      },
    };
  },
});

export const getTicket = query({
  args: { ticketId: v.id("tickets") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "support.read");
    const ticket = await requireCompanyDoc(
      await ctx.db.get(args.ticketId),
      access.company._id,
      "Ticket was not found.",
    );
    const presented = await presentTicket(ctx, ticket, await loadLocationScope(ctx, access));
    if (!presented) {
      throw itamError("NOT_FOUND", "Ticket was not found.");
    }
    return presented;
  },
});

export const getReview = query({
  args: { reviewId: v.id("reliabilityReviews") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "support.read");
    const review = await requireCompanyDoc(
      await ctx.db.get(args.reviewId),
      access.company._id,
      "Review was not found.",
    );
    const presented = await presentReview(ctx, review, Date.now(), await loadLocationScope(ctx, access));
    if (!presented) {
      throw itamError("NOT_FOUND", "Review was not found.");
    }
    return presented;
  },
});

export const forAsset = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "support.read");
    const asset = await requireCompanyDoc(
      await ctx.db.get(args.assetId),
      access.company._id,
      "Asset was not found.",
    );
    const scope = await loadLocationScope(ctx, access);
    if (!inScope(scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const now = Date.now();
    // Only public URLs/domains leave the server: never credentials or webhook secrets.
    const entitled = await hasEntitlement(ctx, access.company, "freshdesk");
    const allSettings = await loadAllPublicProviderSettings(ctx, access.company);
    const connectedProviders = entitled ? summarizeConnectedProviders(allSettings) : [];
    const fdSettings = allSettings.freshdesk;
    const fdConnected = entitled && fdSettings.enabled && !fdSettings.problem && fdSettings.fields.domain !== null;
    const domain = fdConnected ? fdSettings.fields.domain : null;
    const links = await ctx.db
      .query("ticketAssetLinks")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .take(LIST_CAP + 1);
    const tickets = [];
    for (const link of links.slice(0, LIST_CAP)) {
      if (link.tenantId !== access.company._id) {
        continue;
      }
      const ticket = await ctx.db.get(link.ticketId);
      if (!ticket || ticket.tenantId !== access.company._id) {
        continue;
      }
      const presented = await presentTicket(ctx, ticket, scope);
      if (!presented) continue;
      const pSettings = allSettings[presented.provider];
      const pConnected = entitled && pSettings.enabled && !pSettings.problem;
      const pOrigin = pConnected ? publicSettingsOrigin(pSettings) : null;
      const href = pOrigin
        ? ticketingTicketHref(
            presented.provider,
            ticket.url,
            pOrigin,
            ticket.freshdeskTicketId,
            publicSettingsExtra(pSettings),
          )
        : null;
      tickets.push({
        ...presented,
        linkSource: link.linkSource,
        href,
      });
    }
    const live = await liveReliability(ctx, access.company._id, asset._id, now);
    const reviews = [];
    for (const review of live.reviews) {
      const presented = await presentReview(ctx, review, now, scope, async () => live);
      if (presented) {
        reviews.push(presented);
      }
    }
    const primaryNewTicketUrl = freshdeskNewTicketUrl(domain) ?? connectedProviders[0]?.newTicketUrl ?? null;
    return {
      assetId: asset._id,
      assetTag: asset.assetTag,
      assetStatus: asset.status,
      assetArchived: asset.isArchived,
      tickets,
      capped: links.length > LIST_CAP,
      reviews,
      live: live.snapshot,
      connectedProviders,
      connector: {
        connected: connectedProviders.length > 0,
        domain,
        newTicketUrl: primaryNewTicketUrl,
      },
    };
  },
});

/* -------------------------- Classify, Link, Unlink --------------------------- */

export const classify = mutation({
  args: {
    ticketId: v.id("tickets"),
    classification: ticketClassification,
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "support.write");
    const ticket = await requireCompanyDoc(
      await ctx.db.get(args.ticketId),
      access.company._id,
      "Ticket was not found.",
    );
    const now = Date.now();
    await ctx.db.patch(ticket._id, {
      classification: args.classification,
      classifiedAt: now,
      classifiedByUserId: access.user._id,
    });
    const qualifying = ticketQualifies(args.classification);
    const links = await ctx.db
      .query("ticketAssetLinks")
      .withIndex("by_ticket", (q) => q.eq("ticketId", ticket._id))
      .take(20);
    const assets = new Set<Id<"assets">>();
    for (const link of links) {
      if (link.tenantId !== access.company._id) {
        continue;
      }
      await ctx.db.patch(link._id, { qualifying });
      assets.add(link.assetId);
    }
    for (const assetId of assets) {
      await evaluateAssetReliability(ctx, {
        tenantId: access.company._id,
        assetId,
        now,
        actorUserId: access.user._id,
      });
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "support.ticket_classified",
      entityTable: "tickets",
      entityId: ticket._id,
      beforeJson: JSON.stringify({ classification: ticket.classification }),
      afterJson: JSON.stringify({ classification: args.classification }),
    });
    return { ticketId: ticket._id, classification: args.classification as TicketClassification };
  },
});

export const unlinkAsset = mutation({
  args: { linkId: v.id("ticketAssetLinks") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "support.write");
    const link = await requireCompanyDoc(
      await ctx.db.get(args.linkId),
      access.company._id,
      "Ticket link was not found.",
    );
    if (await assetOutOfScope(ctx, access, link.assetId)) {
      throw itamError("NOT_FOUND", "Ticket link was not found.");
    }
    const ticket = await ctx.db.get(link.ticketId);
    const asset = await ctx.db.get(link.assetId);
    await ctx.db.delete(link._id);
    const now = Date.now();
    if (asset && asset.tenantId === access.company._id) {
      await evaluateAssetReliability(ctx, {
        tenantId: access.company._id,
        assetId: asset._id,
        now,
        actorUserId: access.user._id,
      });
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "support.ticket_unlinked",
      entityTable: "ticketAssetLinks",
      entityId: link._id,
      beforeJson: JSON.stringify({
        ticketId: link.ticketId,
        provider: ticket ? normalizeTicketingProvider(ticket.provider) : "freshdesk",
        externalTicketId: ticket?.freshdeskTicketId ?? null,
        assetId: link.assetId,
        assetTag: asset?.assetTag ?? null,
      }),
    });
    return { removed: true as const, ticketId: link.ticketId, assetId: link.assetId };
  },
});

type ManualLinkResult = {
  ticketId: Id<"tickets"> | null;
  provider: TicketingProvider;
  externalTicketId: string;
  freshdeskTicketId: string;
  linked: boolean;
  reviewsOpened: number;
  assetsCreated: 0;
  /** True when subject and status came from the provider API, not what was typed. */
  verified: boolean;
  subject: string;
  status: string;
};

/**
 * Manual link from the Support page and the asset Support tab. Accepts a ticket
 * number/key or a pasted ticket link for any supported provider. With working
 * credentials the ticket is read from the provider first, so a dead or foreign
 * link is refused and the stored subject and status come from the provider.
 */
export const linkManual = action({
  args: {
    freshdeskTicketId: v.optional(v.string()),
    externalTicketId: v.optional(v.string()),
    provider: v.optional(ticketingProvider),
    subject: v.optional(v.string()),
    assetTag: v.string(),
    openedAt: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ManualLinkResult> => {
    const provider: TicketingProvider = args.provider ?? "freshdesk";
    const rawRef = args.externalTicketId ?? args.freshdeskTicketId ?? "";
    const plan = await ctx.runQuery(internal.support.manualLinkPlan, {
      assetTag: args.assetTag,
      provider,
    });
    const ref = parseTicketingRef(provider, rawRef, plan.origin);
    if (!ref.ok) {
      throw itamError("BAD_REQUEST", ref.error);
    }
    const ticketId = ref.ticketId;
    let incoming: ParsedFreshdeskTicket;
    let verified = false;
    if (plan.runtime) {
      const found = await fetchTicketingTicket(plan.runtime, ticketId);
      if (!found.ok) {
        const msg = lookupErrorMessage(provider, found, ticketId, runtimeBaseOrigin(plan.runtime));
        throw itamError(
          found.kind === "not_found" ? "NOT_FOUND" : found.kind === "auth" ? "MISCONFIGURED" : "BAD_REQUEST",
          msg,
        );
      }
      incoming = found.ticket;
      verified = true;
    } else {
      const subject = args.subject?.trim() ?? "";
      const label = TICKETING_PROVIDER_LABELS[provider];
      if (subject.length < 1 || subject.length > 240) {
        throw itamError(
          "BAD_REQUEST",
          `Enter the ticket subject (1–240 characters). ${label} is not connected, so Nidus cannot read it.`,
        );
      }
      incoming = {
        freshdeskTicketId: ticketId,
        subject,
        status: "Open",
        openedAt: args.openedAt ?? null,
        url: null,
        requesterEmail: null,
        description: null,
        explicitTags: [],
      };
    }
    return await ctx.runMutation(internal.support.applyManualLink, {
      assetId: plan.assetId,
      provider,
      ticket: incoming,
      verified,
      domain: plan.origin,
    });
  },
});

export const manualLinkPlan = internalQuery({
  args: {
    assetTag: v.string(),
    provider: v.optional(ticketingProvider),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "support.write");
    const provider: TicketingProvider = args.provider ?? "freshdesk";
    const assetTag = canonicalAssetTag(args.assetTag);
    if (!assetTag) {
      throw itamError("BAD_REQUEST", "Enter a valid asset tag.");
    }
    const asset = (await findAssetByTag(ctx, access.company._id, assetTag))?.asset;
    if (!asset) {
      throw itamError("NOT_FOUND", "No asset uses that tag in this company.");
    }
    const scope = await loadLocationScope(ctx, access);
    if (!inScope(scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "No asset uses that tag in this company.");
    }
    const runtime = freshdeskDryRun() ? null : await runtimeForProvider(ctx, access.company, provider, Date.now());
    const rows = await ticketingProviderRows(ctx, access.company._id, provider);
    const described = describeTicketingRow(provider, rows[0] ?? null, access.company.slug);
    return {
      assetId: asset._id,
      provider,
      origin: runtime ? runtimeBaseOrigin(runtime) : publicSettingsOrigin(described),
      runtime,
    };
  },
});

export const applyManualLink = internalMutation({
  args: {
    assetId: v.id("assets"),
    provider: v.optional(ticketingProvider),
    ticket: ticketValidator,
    verified: v.boolean(),
    domain: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args): Promise<ManualLinkResult> => {
    const access = await requirePermission(ctx, "support.write");
    const provider: TicketingProvider = args.provider ?? "freshdesk";
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), access.company._id, "Asset was not found.");
    const scope = await loadLocationScope(ctx, access);
    if (!inScope(scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const now = Date.now();
    const incoming = args.ticket as ParsedFreshdeskTicket;
    const externalTicketId = incoming.freshdeskTicketId;
    const existing = await findTicket(ctx, access.company._id, provider, externalTicketId);
    if (existing && args.verified) {
      const url = ticketingTicketUrl(provider, incoming.url, args.domain);
      const excerpt = incoming.description?.trim().slice(0, 400);
      await ctx.db.patch(existing._id, {
        subject: incoming.subject.trim().slice(0, 240) || existing.subject,
        status: incoming.status.trim().slice(0, 40) || existing.status,
        ...(url ? { url } : {}),
        ...(excerpt ? { descriptionExcerpt: excerpt } : {}),
      });
    }
    const stats = await ingestIncomingTickets(ctx, {
      tenantId: access.company._id,
      provider,
      channel: "manual",
      tickets: [incoming],
      now,
      ingestSince: null,
      actorUserId: access.user._id,
      assetId: asset._id,
      domain: args.domain,
    });
    const ticket = await findTicket(ctx, access.company._id, provider, externalTicketId);
    return {
      ticketId: ticket?._id ?? null,
      provider,
      externalTicketId,
      freshdeskTicketId: externalTicketId,
      linked: stats.linked > 0,
      reviewsOpened: stats.reviewsOpened,
      assetsCreated: stats.assetsCreated,
      verified: args.verified,
      subject: ticket?.subject ?? incoming.subject,
      status: ticket?.status ?? incoming.status,
    };
  },
});

/* --------------------------- Create ticket from asset ------------------------ */

export const createTicketPlan = internalQuery({
  args: {
    assetId: v.id("assets"),
    provider: v.optional(ticketingProvider),
    subject: v.string(),
    description: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "support.write");
    const modules = await loadModules(ctx, access.company._id);
    if (!hasFeature(modules, "support")) {
      throw itamError("BAD_REQUEST", "Support tickets are turned off for this company.");
    }
    await requireEntitlement(ctx, access.company, "freshdesk");
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), access.company._id, "Asset was not found.");
    const scope = await loadLocationScope(ctx, access);
    if (!inScope(scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const subject = args.subject.replace(/\s+/g, " ").trim();
    if (subject.length < 2 || subject.length > 200) {
      throw itamError("BAD_REQUEST", "Enter a ticket subject (2–200 characters).");
    }
    const description = args.description?.trim() ?? "";
    if (description.length > 4000) {
      throw itamError("BAD_REQUEST", "Description must be 4000 characters or fewer.");
    }

    const now = Date.now();
    let chosenProvider: TicketingProvider | null = args.provider ?? null;
    let runtime: TicketingRuntime | null = null;
    if (chosenProvider) {
      runtime = await runtimeForProvider(ctx, access.company, chosenProvider, now);
    } else {
      for (const candidate of TICKETING_PROVIDERS) {
        const found = await runtimeForProvider(ctx, access.company, candidate, now);
        if (found) {
          chosenProvider = candidate;
          runtime = found;
          break;
        }
      }
    }
    if (!runtime && freshdeskDryRun() !== "fixtures") {
      const label = chosenProvider ? TICKETING_PROVIDER_LABELS[chosenProvider] : "Ticketing";
      throw itamError("BAD_REQUEST", `${label} is not connected for this company.`);
    }
    const provider: TicketingProvider = chosenProvider ?? "freshdesk";
    return {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      requesterName: access.user.displayName,
      requesterEmail: access.user.email ?? access.user.userPrincipalName ?? `${access.user._id}@nidus.invalid`,
      assetId: asset._id,
      assetTag: asset.assetTag,
      assetName: asset.name,
      provider,
      subject,
      description,
      runtime,
    };
  },
});

export const recordCreatedTicket = internalMutation({
  args: {
    assetId: v.id("assets"),
    provider: ticketingProvider,
    ticket: ticketValidator,
    domain: v.union(v.string(), v.null()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "support.write");
    const asset = await requireCompanyDoc(await ctx.db.get(args.assetId), access.company._id, "Asset was not found.");
    const scope = await loadLocationScope(ctx, access);
    if (!inScope(scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Asset was not found.");
    }
    const incoming = args.ticket as ParsedFreshdeskTicket;
    await ingestIncomingTickets(ctx, {
      tenantId: access.company._id,
      provider: args.provider,
      channel: "manual",
      tickets: [incoming],
      now: args.now,
      ingestSince: null,
      actorUserId: access.user._id,
      assetId: asset._id,
      domain: args.domain,
    });
    const ticket = await findTicket(ctx, access.company._id, args.provider, incoming.freshdeskTicketId);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "support.ticket_created",
      entityTable: "tickets",
      entityId: ticket?._id ?? incoming.freshdeskTicketId,
      afterJson: JSON.stringify({
        provider: args.provider,
        externalTicketId: incoming.freshdeskTicketId,
        assetId: asset._id,
        assetTag: asset.assetTag,
      }),
    });
    return {
      ticketId: ticket?._id ?? null,
      url: ticket?.url ?? incoming.url,
      subject: ticket?.subject ?? incoming.subject,
      status: ticket?.status ?? incoming.status,
    };
  },
});

/** Opens a new ticket directly in the connected ticketing provider and links it to the asset. */
export const createTicket = action({
  args: {
    provider: v.optional(ticketingProvider),
    assetId: v.id("assets"),
    subject: v.string(),
    description: v.optional(v.string()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    ok: true;
    ticketId: Id<"tickets"> | null;
    provider: TicketingProvider;
    externalTicketId: string;
    subject: string;
    status: string;
    url: string | null;
  }> => {
    const plan = await ctx.runQuery(internal.support.createTicketPlan, args);
    const now = Date.now();
    const subjectWithTag = plan.subject.toUpperCase().includes(plan.assetTag.toUpperCase())
      ? plan.subject
      : `[${plan.assetTag}] ${plan.subject}`;
    const fullDescription = [
      `Asset: ${plan.assetTag} (${plan.assetName})`,
      `Opened by: ${plan.requesterName} (${plan.requesterEmail})`,
      "",
      plan.description || plan.subject,
    ].join("\n");

    let createdTicket: ParsedFreshdeskTicket;
    let domain: string | null = plan.runtime ? runtimeBaseOrigin(plan.runtime) : null;
    if (!plan.runtime && freshdeskDryRun() === "fixtures") {
      const id = plan.provider === "jira_sm" ? `IT-${1000 + (now % 8999)}` : String(900000 + (now % 99999));
      domain = plan.provider === "freshdesk" ? "demo.freshdesk.com" : "https://demo.example.com";
      createdTicket = {
        freshdeskTicketId: id,
        subject: subjectWithTag,
        status: "Open",
        openedAt: now,
        url: ticketingTicketHref(plan.provider, null, domain, id),
        requesterEmail: plan.requesterEmail,
        description: fullDescription,
        explicitTags: [plan.assetTag],
      };
    } else if (plan.runtime) {
      const result = await createTicketingTicket(plan.runtime, {
        subject: subjectWithTag,
        description: fullDescription,
        requesterEmail: plan.requesterEmail,
        requesterName: plan.requesterName,
        assetTag: plan.assetTag,
      });
      if (!result.ok) {
        throw itamError("BAD_REQUEST", safeError(new Error(result.message), runtimeSecrets(plan.runtime), plan.provider));
      }
      createdTicket = {
        ...result.ticket,
        url:
          result.ticket.url ??
          ticketingTicketHref(
            plan.provider,
            null,
            domain,
            result.ticket.freshdeskTicketId,
            plan.runtime.provider === "connectwise" ? { companyId: plan.runtime.companyId } : undefined,
          ),
        explicitTags: [...new Set([...result.ticket.explicitTags, plan.assetTag])],
      };
    } else {
      throw itamError("BAD_REQUEST", `${TICKETING_PROVIDER_LABELS[plan.provider]} is not connected for this company.`);
    }

    const saved = await ctx.runMutation(internal.support.recordCreatedTicket, {
      assetId: plan.assetId,
      provider: plan.provider,
      ticket: createdTicket,
      domain,
      now,
    });
    return {
      ok: true,
      ticketId: saved.ticketId,
      provider: plan.provider,
      externalTicketId: createdTicket.freshdeskTicketId,
      subject: saved.subject,
      status: saved.status,
      url: saved.url,
    };
  },
});

/* ------------------------------ Connection tests ----------------------------- */

export const connectionPlan = internalQuery({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const runtime = await runtimeForCompany(ctx, access.company, Date.now());
    return runtime ? { domain: runtime.domain, apiKey: runtime.apiKey } : null;
  },
});

export const providerConnectionPlan = internalQuery({
  args: { provider: ticketingProvider },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    return await runtimeForProvider(ctx, access.company, args.provider, Date.now());
  },
});

/** Admin check that the saved Freshdesk domain and API key work. Reads one record; writes nothing. */
export const testConnection = action({
  args: {},
  handler: async (ctx): Promise<FreshdeskConnectionCheck> => {
    const plan = await ctx.runQuery(internal.support.connectionPlan, {});
    if (!plan) {
      return { ok: false, message: "Save an enabled Freshdesk domain, API key, and webhook secret first." };
    }
    if (freshdeskDryRun() === "fixtures") {
      return { ok: true, agentName: "Local preview (Freshdesk not called)" };
    }
    const result = await checkFreshdeskConnection(plan);
    return result.ok ? result : { ok: false, message: safeError(new Error(result.message), [plan.apiKey], "freshdesk") };
  },
});

/** Admin check for any ticketing provider. Reads one record; writes nothing. */
export const testProviderConnection = action({
  args: { provider: ticketingProvider },
  handler: async (ctx, args): Promise<TicketingConnectionCheck> => {
    const runtime = await ctx.runQuery(internal.support.providerConnectionPlan, { provider: args.provider });
    const label = TICKETING_PROVIDER_LABELS[args.provider];
    if (!runtime) {
      return { ok: false, message: `Save enabled ${label} settings and credentials first.` };
    }
    if (freshdeskDryRun() === "fixtures") {
      return { ok: true, detail: `Local preview (${label} not called)` };
    }
    const result = await checkTicketingConnection(runtime);
    return result.ok
      ? result
      : { ok: false, message: safeError(new Error(result.message), runtimeSecrets(runtime), args.provider) };
  },
});

/* ------------------------------ Reviews & sample ----------------------------- */

async function decideReview(
  ctx: MutationCtx,
  reviewId: Id<"reliabilityReviews">,
  status: "dismissed" | "replacement_recommended",
  actionName: string,
) {
  const access = await requirePermission(ctx, "support.write");
  const review = await requireCompanyDoc(
    await ctx.db.get(reviewId),
    access.company._id,
    "Review was not found.",
  );
  if (await assetOutOfScope(ctx, access, review.assetId)) {
    throw itamError("NOT_FOUND", "Review was not found.");
  }
  if (review.status !== "open") {
    throw itamError("BAD_REQUEST", "This review already has a decision.");
  }
  const now = Date.now();
  await ctx.db.patch(review._id, { status, resolvedAt: now });
  await writeAudit(ctx, {
    tenantId: access.company._id,
    actorUserId: access.user._id,
    action: actionName,
    entityTable: "reliabilityReviews",
    entityId: review._id,
    beforeJson: JSON.stringify({ status: "open" }),
    afterJson: JSON.stringify({ status, assetId: review.assetId }),
  });
  return { reviewId: review._id, status };
}

export const dismissReview = mutation({
  args: { reviewId: v.id("reliabilityReviews") },
  handler: async (ctx, args) => {
    return await decideReview(ctx, args.reviewId, "dismissed", "support.review_dismissed");
  },
});

export const recommendReplacement = mutation({
  args: { reviewId: v.id("reliabilityReviews") },
  handler: async (ctx, args) => {
    return await decideReview(
      ctx,
      args.reviewId,
      "replacement_recommended",
      "support.review_replacement_recommended",
    );
  },
});

export const loadSample = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "support.write");
    if (freshdeskDryRun() !== "fixtures") {
      throw itamError(
        "FORBIDDEN",
        "Sample Freshdesk tickets load only for the localhost preview or the fixtures dry run.",
      );
    }
    const now = Date.now();
    const stats = await ingestIncomingTickets(ctx, {
      tenantId: access.company._id,
      provider: "freshdesk",
      channel: "sample",
      tickets: freshdeskFixtures(now),
      now,
      ingestSince: null,
      actorUserId: access.user._id,
      domain: null,
    });
    return stats;
  },
});

/* ------------------------------ Sync & webhooks ------------------------------ */

export const syncNow = mutation({
  args: { provider: v.optional(ticketingProvider) },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    await requireEntitlement(ctx, access.company, "freshdesk");
    const provider: TicketingProvider = args.provider ?? "freshdesk";
    const rows = await ticketingProviderRows(ctx, access.company._id, provider);
    const settings = describeTicketingRow(provider, rows[0] ?? null, access.company.slug);
    if (!settings.enabled || settings.problem) {
      throw itamError("BAD_REQUEST", `${TICKETING_PROVIDER_LABELS[provider]} is not enabled for this company.`);
    }
    if (provider === "freshdesk") {
      await ctx.scheduler.runAfter(0, internal.support.syncCompany, { tenantId: access.company._id });
    } else {
      await ctx.scheduler.runAfter(0, internal.support.syncCompanyProvider, {
        tenantId: access.company._id,
        provider,
      });
    }
    return { scheduled: true as const };
  },
});

export const syncProviderNow = mutation({
  args: { provider: ticketingProvider },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    await requireEntitlement(ctx, access.company, "freshdesk");
    const rows = await ticketingProviderRows(ctx, access.company._id, args.provider);
    const settings = describeTicketingRow(args.provider, rows[0] ?? null, access.company.slug);
    if (!settings.enabled || settings.problem) {
      throw itamError("BAD_REQUEST", `${TICKETING_PROVIDER_LABELS[args.provider]} is not enabled for this company.`);
    }
    await ctx.scheduler.runAfter(0, internal.support.syncCompanyProvider, {
      tenantId: access.company._id,
      provider: args.provider,
    });
    return { scheduled: true as const };
  },
});

export const applyIncoming = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    provider: v.optional(ticketingProvider),
    channel: channelValidator,
    tickets: v.array(ticketValidator),
    now: v.number(),
    ingestSince: v.union(v.number(), v.null()),
    domain: v.union(v.string(), v.null()),
    actorUserId: v.optional(v.id("users")),
    assetId: v.optional(v.id("assets")),
    runId: v.optional(v.id("integrationSyncRuns")),
  },
  handler: async (ctx, args): Promise<TicketIngestStats> => {
    const stats = await ingestIncomingTickets(ctx, {
      tenantId: args.tenantId,
      provider: args.provider ?? "freshdesk",
      channel: args.channel as IngestChannel,
      tickets: args.tickets as ParsedFreshdeskTicket[],
      now: args.now,
      ingestSince: args.ingestSince,
      ...(args.actorUserId ? { actorUserId: args.actorUserId } : {}),
      ...(args.assetId ? { assetId: args.assetId } : {}),
      domain: args.domain,
    });
    if (args.runId) {
      const run = await ctx.db.get(args.runId);
      if (run && run.tenantId === args.tenantId) {
        await ctx.db.patch(run._id, {
          status: "succeeded",
          finishedAt: Date.now(),
          statsJson: JSON.stringify(stats),
          error: undefined,
        });
      }
    }
    return stats;
  },
});

export const webhookContext = internalQuery({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const company = await companyBySlug(ctx, args.slug);
    if (!company || company.status !== "active") {
      return { ok: false as const, reason: "missing" as const };
    }
    const runtime = await runtimeForCompany(ctx, company, Date.now());
    if (!runtime) {
      return { ok: false as const, reason: "disabled" as const };
    }
    return {
      ok: true as const,
      tenantId: company._id,
      domain: runtime.domain,
      assetTagField: runtime.assetTagField,
      ingestSince: runtime.ingestSince,
      webhookSecret: runtime.webhookSecret,
    };
  },
});

export const providerWebhookContext = internalQuery({
  args: { provider: ticketingProvider, slug: v.string() },
  handler: async (ctx, args) => {
    const company = await companyBySlug(ctx, args.slug);
    if (!company || company.status !== "active") {
      return { ok: false as const, reason: "missing" as const };
    }
    const runtime = await runtimeForProvider(ctx, company, args.provider, Date.now());
    if (!runtime || !runtime.webhookSecret) {
      return { ok: false as const, reason: "disabled" as const };
    }
    return {
      ok: true as const,
      tenantId: company._id,
      provider: args.provider,
      baseOrigin: runtimeBaseOrigin(runtime),
      companyId: runtime.provider === "connectwise" ? runtime.companyId : null,
      assetTagField: runtime.assetTagField,
      ingestSince: runtime.ingestSince,
      webhookSecret: runtime.webhookSecret,
    };
  },
});

export const sidebarRead = internalQuery({
  args: { tenantId: v.id("tenants"), assetTag: v.string() },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active") {
      return { found: false as const };
    }
    const assetTag = canonicalAssetTag(args.assetTag);
    if (!assetTag) {
      return { found: false as const };
    }
    const asset = (await findAssetByTag(ctx, args.tenantId, assetTag))?.asset;
    if (!asset) {
      return { found: false as const };
    }
    const now = Date.now();
    const links = await ctx.db
      .query("ticketAssetLinks")
      .withIndex("by_company_asset_opened", (q) =>
        q.eq("tenantId", args.tenantId).eq("assetId", asset._id).gte("openedAt", now - 1000 * 60 * 60 * 24 * 365),
      )
      .order("desc")
      .take(10);
    const history = [];
    for (const link of links) {
      const ticket = await ctx.db.get(link.ticketId);
      if (!ticket || ticket.tenantId !== args.tenantId) {
        continue;
      }
      const provider = normalizeTicketingProvider(ticket.provider);
      history.push({
        provider,
        providerLabel: TICKETING_PROVIDER_LABELS[provider],
        externalTicketId: ticket.freshdeskTicketId,
        freshdeskTicketId: ticket.freshdeskTicketId,
        subject: ticket.subject,
        status: ticket.status,
        openedAt: ticket.openedAt,
        classification: ticket.classification,
      });
    }
    const live = await liveReliability(ctx, args.tenantId, asset._id, now);
    return {
      found: true as const,
      assetId: asset._id,
      asset: {
        assetTag: asset.assetTag,
        name: asset.name,
        status: asset.status,
        archived: asset.isArchived,
        qualifyingTicketCount: live.snapshot.qualifyingTicketCount,
        openReview: live.reviews.some((review) => review.status === "open"),
      },
      supportHistory: history,
    };
  },
});

/** Sidebar lookup by ticket ID: returns the ticket summary and all assets linked to it. */
export const sidebarReadByTicket = internalQuery({
  args: {
    tenantId: v.id("tenants"),
    provider: ticketingProvider,
    externalTicketId: v.string(),
  },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active") {
      return { found: false as const };
    }
    let id = args.externalTicketId.trim().replace(/^#/, "").trim();
    if (!id) {
      return { found: false as const };
    }
    if (args.provider === "jira_sm" || args.provider === "autotask") {
      id = id.toUpperCase();
    }
    const ticket = await findTicket(ctx, args.tenantId, args.provider, id);
    if (!ticket) {
      return { found: false as const };
    }
    const links = await ctx.db
      .query("ticketAssetLinks")
      .withIndex("by_ticket", (q) => q.eq("ticketId", ticket._id))
      .take(20);
    const now = Date.now();
    const linkedAssets = [];
    for (const link of links) {
      if (link.tenantId !== args.tenantId) continue;
      const asset = await ctx.db.get(link.assetId);
      if (!asset || asset.tenantId !== args.tenantId) continue;
      const live = await liveReliability(ctx, args.tenantId, asset._id, now);
      linkedAssets.push({
        assetTag: asset.assetTag,
        name: asset.name,
        status: asset.status,
        archived: asset.isArchived,
        qualifyingTicketCount: live.snapshot.qualifyingTicketCount,
        openReview: live.reviews.some((review) => review.status === "open"),
      });
    }
    const provider = normalizeTicketingProvider(ticket.provider);
    return {
      found: true as const,
      ticket: {
        provider,
        providerLabel: TICKETING_PROVIDER_LABELS[provider],
        externalTicketId: ticket.freshdeskTicketId,
        subject: ticket.subject,
        status: ticket.status,
        openedAt: ticket.openedAt,
        classification: ticket.classification,
      },
      linkedAssets,
    };
  },
});

export const beginSyncRun = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    provider: v.optional(ticketingProvider),
  },
  handler: async (ctx, args) => {
    const provider: TicketingProvider = args.provider ?? "freshdesk";
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active") {
      return { started: false as const, runId: null };
    }
    const rows = await ticketingProviderRows(ctx, company._id, provider);
    const settings = describeTicketingRow(provider, rows[0] ?? null, company.slug);
    if (!settings.enabled || settings.problem) {
      return { started: false as const, runId: null };
    }
    const recent = await ctx.db
      .query("integrationSyncRuns")
      .withIndex("by_company_provider_started", (q) =>
        q.eq("tenantId", args.tenantId).eq("provider", provider),
      )
      .order("desc")
      .take(1);
    const current = recent[0];
    if (current?.status === "running" && Date.now() - current.startedAt < 10 * 60 * 1000) {
      return { started: false as const, runId: null };
    }
    const runId = await ctx.db.insert("integrationSyncRuns", {
      tenantId: args.tenantId,
      provider,
      startedAt: Date.now(),
      status: "running",
    });
    return { started: true as const, runId };
  },
});

export const finishSyncRun = internalMutation({
  args: {
    runId: v.id("integrationSyncRuns"),
    status: v.union(v.literal("succeeded"), v.literal("failed")),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) {
      return { updated: false as const };
    }
    await ctx.db.patch(run._id, {
      status: args.status,
      finishedAt: Date.now(),
      ...(args.error ? { error: args.error.slice(0, 300) } : { error: undefined }),
    });
    return { updated: true as const };
  },
});

export const persistWatermark = internalMutation({
  args: {
    tenantId: v.id("tenants"),
    provider: v.optional(ticketingProvider),
    ingestSince: v.number(),
  },
  handler: async (ctx, args) => {
    const provider: TicketingProvider = args.provider ?? "freshdesk";
    const row = (await ticketingProviderRows(ctx, args.tenantId, provider))[0];
    if (!row) {
      return { updated: false as const };
    }
    let stored: Record<string, unknown>;
    try {
      const parsed = JSON.parse(row.settingsJson) as unknown;
      stored = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      stored = {};
    }
    if (typeof stored.ingestSince === "number" && Number.isFinite(stored.ingestSince)) {
      return { updated: false as const };
    }
    await ctx.db.patch(row._id, {
      settingsJson: JSON.stringify({
        ...stored,
        ingestSince: args.ingestSince,
      }),
    });
    return { updated: true as const };
  },
});

export const loadRuntime = internalQuery({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active") {
      return { ok: false as const, error: "Company was not found." };
    }
    const runtime = await runtimeForCompany(ctx, company, Date.now());
    if (!runtime) {
      return { ok: false as const, error: "Freshdesk is not enabled for this company." };
    }
    return { ok: true as const, ...runtime };
  },
});

export const loadProviderRuntime = internalQuery({
  args: { tenantId: v.id("tenants"), provider: ticketingProvider },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    if (!company || company.status !== "active") {
      return { ok: false as const, error: "Company was not found." };
    }
    const runtime = await runtimeForProvider(ctx, company, args.provider, Date.now());
    if (!runtime) {
      return {
        ok: false as const,
        error: `${TICKETING_PROVIDER_LABELS[args.provider]} is not enabled for this company.`,
      };
    }
    return { ok: true as const, runtime };
  },
});

async function runProviderSync(
  ctx: ActionCtx,
  tenantId: Id<"tenants">,
  provider: TicketingProvider,
): Promise<{ ok: true; stats: TicketIngestStats } | { ok: false; skipped: boolean }> {
  const started = await ctx.runMutation(internal.support.beginSyncRun, { tenantId, provider });
  if (!started.started || !started.runId) {
    return { ok: false as const, skipped: true as const };
  }
  const secrets: string[] = [];
  try {
    const mode = freshdeskDryRun();
    if (mode === "fail") {
      throw new Error(`${TICKETING_PROVIDER_LABELS[provider]} ticket list failed (401).`);
    }
    const now = Date.now();
    let tickets: ParsedFreshdeskTicket[];
    let ingestSince: number | null;
    let domain: string | null;
    let channel: IngestChannel;
    if (mode === "fixtures") {
      tickets = freshdeskFixtures(now);
      ingestSince = null;
      domain = null;
      channel = "sample";
    } else {
      const loaded = await ctx.runQuery(internal.support.loadProviderRuntime, { tenantId, provider });
      if (!loaded.ok) {
        throw new Error(loaded.error);
      }
      const runtime: TicketingRuntime = loaded.runtime;
      secrets.push(...runtimeSecrets(runtime));
      if (runtime.persistWatermark) {
        await ctx.runMutation(internal.support.persistWatermark, {
          tenantId,
          provider,
          ingestSince: runtime.ingestSince,
        });
      }
      tickets = await fetchTicketingTickets(runtime);
      ingestSince = runtime.ingestSince;
      domain = runtimeBaseOrigin(runtime);
      channel = "sync";
    }
    const stats = await ctx.runMutation(internal.support.applyIncoming, {
      tenantId,
      provider,
      channel,
      tickets,
      now,
      ingestSince,
      domain,
      runId: started.runId,
    });
    return { ok: true as const, stats };
  } catch (error) {
    await ctx.runMutation(internal.support.finishSyncRun, {
      runId: started.runId,
      status: "failed",
      error: safeError(error, secrets, provider),
    });
    return { ok: false as const, skipped: false as const };
  }
}

export const syncCompany = internalAction({
  args: { tenantId: v.id("tenants") },
  handler: async (ctx, args): Promise<{ ok: true; stats: TicketIngestStats } | { ok: false; skipped: boolean }> => {
    return await runProviderSync(ctx, args.tenantId, "freshdesk");
  },
});

export const syncCompanyProvider = internalAction({
  args: { tenantId: v.id("tenants"), provider: ticketingProvider },
  handler: async (ctx, args): Promise<{ ok: true; stats: TicketIngestStats } | { ok: false; skipped: boolean }> => {
    return await runProviderSync(ctx, args.tenantId, args.provider);
  },
});

/** Ticketing config rows read per cron step. Each company/provider syncs in its own action. */
const SYNC_BATCH = 50;

/**
 * Hourly: walks each ticketing provider's config rows and schedules one sync
 * per enabled, active, entitled company. Uses `.take(SYNC_BATCH + 1)` on the
 * fast path and falls back to at most ONE `.paginate()` call per mutation
 * invocation whenever a provider has more than `SYNC_BATCH` config rows.
 */
export const syncAll = internalMutation({
  args: {
    provider: v.optional(ticketingProvider),
    providerIndex: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    paginating: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<{ scheduled: number }> => {
    const scheduleRow = async (
      provider: (typeof TICKETING_PROVIDERS)[number],
      row: Doc<"integrationConfigs">,
    ) => {
      if (!row.enabled) return 0;
      const company = await ctx.db.get(row.tenantId);
      if (company?.status !== "active" || !(await hasEntitlement(ctx, company, "freshdesk"))) return 0;
      if (provider === "freshdesk") {
        await ctx.scheduler.runAfter(0, internal.support.syncCompany, { tenantId: row.tenantId });
      } else {
        await ctx.scheduler.runAfter(0, internal.support.syncCompanyProvider, {
          tenantId: row.tenantId,
          provider,
        });
      }
      return 1;
    };

    const singleProvider = args.provider;
    const startIndex = args.providerIndex ?? 0;

    if (args.paginating || args.cursor != null) {
      const provider = singleProvider ?? TICKETING_PROVIDERS[startIndex];
      if (!provider) return { scheduled: 0 };
      const page = await ctx.db
        .query("integrationConfigs")
        .withIndex("by_provider", (q) => q.eq("provider", provider))
        .paginate({ numItems: SYNC_BATCH, cursor: args.cursor ?? null });
      let scheduled = 0;
      for (const row of page.page) {
        scheduled += await scheduleRow(provider, row);
      }
      if (!page.isDone) {
        await ctx.scheduler.runAfter(
          0,
          internal.support.syncAll,
          singleProvider
            ? { provider: singleProvider, cursor: page.continueCursor, paginating: true }
            : { providerIndex: startIndex, cursor: page.continueCursor, paginating: true },
        );
      } else if (!singleProvider && startIndex + 1 < TICKETING_PROVIDERS.length) {
        await ctx.scheduler.runAfter(0, internal.support.syncAll, {
          providerIndex: startIndex + 1,
        });
      }
      return { scheduled };
    }

    const providers = singleProvider ? [singleProvider] : TICKETING_PROVIDERS.slice(startIndex);
    let scheduled = 0;
    for (let offset = 0; offset < providers.length; offset += 1) {
      const provider = providers[offset]!;
      const index = startIndex + offset;
      const rows = await ctx.db
        .query("integrationConfigs")
        .withIndex("by_provider", (q) => q.eq("provider", provider))
        .take(SYNC_BATCH + 1);
      if (rows.length > SYNC_BATCH) {
        await ctx.scheduler.runAfter(
          0,
          internal.support.syncAll,
          singleProvider
            ? { provider: singleProvider, cursor: null, paginating: true }
            : { providerIndex: index, cursor: null, paginating: true },
        );
        break;
      }
      for (const row of rows) {
        scheduled += await scheduleRow(provider, row);
      }
    }
    return { scheduled };
  },
});
