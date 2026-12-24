import { findAssetByTag as findAssetByTagOrAlias } from "./assetTags";
import {
  TICKETING_PROVIDER_LABELS,
  extractAssetTags,
  reliabilitySnapshot,
  ticketQualifies,
  ticketingTicketUrl,
  type TicketClassification,
  type TicketLinkSource,
  type TicketingProvider,
} from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { writeAudit } from "./audit";
import { itamError } from "./errors";
import { loadTenets } from "./tenets";
import {
  FRESHDESK_INGEST_CAP,
  type IngestChannel,
  type ParsedFreshdeskTicket,
} from "./freshdeskModel";

type Reader = QueryCtx | MutationCtx;

export type TicketIngestStats = {
  seen: number;
  inserted: number;
  skippedExisting: number;
  skippedBeforeWatermark: number;
  linked: number;
  unmatchedTags: number;
  reviewsOpened: number;
  assetsCreated: 0;
};

function linkSourceFor(channel: IngestChannel): TicketLinkSource {
  if (channel === "manual") {
    return "manual";
  }
  if (channel === "sidebar") {
    return "sidebar";
  }
  return "asset_tag";
}

function enforcesWatermark(channel: IngestChannel) {
  return channel === "sync" || channel === "webhook_new";
}

function originFor(channel: IngestChannel) {
  return channel === "manual" || channel === "sidebar" ? ("manual" as const) : ("webhook_new" as const);
}

export async function findTicket(
  ctx: Reader,
  tenantId: Id<"tenants">,
  provider: TicketingProvider,
  externalTicketId: string,
) {
  const exact = await ctx.db
    .query("tickets")
    .withIndex("by_company_provider_ticket", (q) =>
      q.eq("tenantId", tenantId).eq("provider", provider).eq("freshdeskTicketId", externalTicketId),
    )
    .first();
  if (exact) {
    return exact;
  }
  // Legacy Freshdesk rows inserted before #152 have `provider: undefined`.
  if (provider === "freshdesk") {
    return await ctx.db
      .query("tickets")
      .withIndex("by_company_provider_ticket", (q) =>
        q.eq("tenantId", tenantId).eq("provider", undefined).eq("freshdeskTicketId", externalTicketId),
      )
      .first();
  }
  return null;
}

async function findAssetByTag(ctx: Reader, tenantId: Id<"tenants">, assetTag: string) {
  // Tickets quoting an old tag (from a label printed before a rename) still link.
  return (await findAssetByTagOrAlias(ctx, tenantId, assetTag))?.asset ?? null;
}

async function existingLink(
  ctx: Reader,
  tenantId: Id<"tenants">,
  ticketId: Id<"tickets">,
  assetId: Id<"assets">,
) {
  return await ctx.db
    .query("ticketAssetLinks")
    .withIndex("by_company_ticket_asset", (q) =>
      q.eq("tenantId", tenantId).eq("ticketId", ticketId).eq("assetId", assetId),
    )
    .unique();
}

export async function liveReliability(
  ctx: Reader,
  tenantId: Id<"tenants">,
  assetId: Id<"assets">,
  now: number,
) {
  const tenets = await loadTenets(ctx, tenantId);
  const windowMs = tenets.freshdesk.windowDays * 86_400_000;
  const windowStart = now - windowMs;
  const links = await ctx.db
    .query("ticketAssetLinks")
    .withIndex("by_company_asset_opened", (q) =>
      q.eq("tenantId", tenantId).eq("assetId", assetId).gte("openedAt", windowStart),
    )
    .take(80);
  const tickets: Array<{ classification: TicketClassification; openedAt: number }> = [];
  for (const link of links) {
    const ticket = await ctx.db.get(link.ticketId);
    if (!ticket || ticket.tenantId !== tenantId) {
      continue;
    }
    tickets.push({ classification: ticket.classification, openedAt: ticket.openedAt });
  }
  const reviews = await ctx.db
    .query("reliabilityReviews")
    .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", assetId))
    .take(10);
  return {
    snapshot: reliabilitySnapshot(tickets, now, {
      windowMs,
      qualifyingThreshold: tenets.freshdesk.qualifyingCount,
      recurringThreshold: tenets.freshdesk.recurringThreshold,
    }),
    reviews,
  };
}

/**
 * Opens a replacement review at the configured qualifying count. An existing
 * decision stays as recorded. The default tenet leaves asset status and
 * archive untouched. Turning that tenet off retires the asset and does not archive it.
 */
async function retireForReview(
  ctx: MutationCtx,
  args: {
    tenantId: Id<"tenants">;
    assetId: Id<"assets">;
    now: number;
    actorUserId?: Id<"users">;
    reviewRequired: boolean;
    hasOpenReview: boolean;
  },
) {
  if (!args.reviewRequired && !args.hasOpenReview) {
    return;
  }
  const tenets = await loadTenets(ctx, args.tenantId);
  if (tenets.freshdesk.reviewsNeverAutoRetire) {
    return;
  }
  const asset = await ctx.db.get(args.assetId);
  if (!asset || asset.tenantId !== args.tenantId || asset.isArchived || asset.status === "retired") {
    return;
  }
  await ctx.db.patch(asset._id, { status: "retired", updatedAt: args.now });
  await writeAudit(ctx, {
    tenantId: args.tenantId,
    ...(args.actorUserId ? { actorUserId: args.actorUserId } : {}),
    action: "support.review_retired_asset",
    entityTable: "assets",
    entityId: asset._id,
    beforeJson: JSON.stringify({ status: asset.status, isArchived: asset.isArchived }),
    afterJson: JSON.stringify({ status: "retired", isArchived: false }),
  });
}

export async function evaluateAssetReliability(
  ctx: MutationCtx,
  args: {
    tenantId: Id<"tenants">;
    assetId: Id<"assets">;
    now: number;
    actorUserId?: Id<"users">;
  },
) {
  const { snapshot, reviews } = await liveReliability(ctx, args.tenantId, args.assetId, args.now);
  const open = reviews.find((review) => review.status === "open");
  if (snapshot.reviewRequired && !open && reviews.length === 0) {
    const reviewId = await ctx.db.insert("reliabilityReviews", {
      tenantId: args.tenantId,
      assetId: args.assetId,
      windowStart: snapshot.windowStart,
      windowEnd: snapshot.windowEnd,
      qualifyingTicketCount: snapshot.qualifyingTicketCount,
      recurringIncidentCount: snapshot.recurringIncidentCount,
      status: "open",
      openedAt: args.now,
    });
    await writeAudit(ctx, {
      tenantId: args.tenantId,
      ...(args.actorUserId ? { actorUserId: args.actorUserId } : {}),
      action: "support.review_opened",
      entityTable: "reliabilityReviews",
      entityId: reviewId,
      afterJson: JSON.stringify({
        assetId: args.assetId,
        qualifyingTicketCount: snapshot.qualifyingTicketCount,
        recurringIncidentCount: snapshot.recurringIncidentCount,
        status: "open",
      }),
    });
    await retireForReview(ctx, {
      tenantId: args.tenantId,
      assetId: args.assetId,
      now: args.now,
      ...(args.actorUserId ? { actorUserId: args.actorUserId } : {}),
      reviewRequired: true,
      hasOpenReview: true,
    });
    return { opened: true as const, snapshot };
  }
  if (open) {
    await ctx.db.patch(open._id, {
      windowStart: snapshot.windowStart,
      windowEnd: snapshot.windowEnd,
      qualifyingTicketCount: snapshot.qualifyingTicketCount,
      recurringIncidentCount: snapshot.recurringIncidentCount,
    });
  }
  await retireForReview(ctx, {
    tenantId: args.tenantId,
    assetId: args.assetId,
    now: args.now,
    ...(args.actorUserId ? { actorUserId: args.actorUserId } : {}),
    reviewRequired: snapshot.reviewRequired,
    hasOpenReview: Boolean(open),
  });
  return { opened: false as const, snapshot };
}

async function linkTicket(
  ctx: MutationCtx,
  args: {
    tenantId: Id<"tenants">;
    ticket: Doc<"tickets">;
    asset: Doc<"assets">;
    linkSource: TicketLinkSource;
    now: number;
    actorUserId?: Id<"users">;
  },
) {
  if (args.asset.tenantId !== args.tenantId || args.ticket.tenantId !== args.tenantId) {
    return false;
  }
  const already = await existingLink(ctx, args.tenantId, args.ticket._id, args.asset._id);
  if (already) {
    return false;
  }
  const linkId = await ctx.db.insert("ticketAssetLinks", {
    tenantId: args.tenantId,
    ticketId: args.ticket._id,
    assetId: args.asset._id,
    linkSource: args.linkSource,
    openedAt: args.ticket.openedAt,
    qualifying: ticketQualifies(args.ticket.classification),
    linkedAt: args.now,
    ...(args.actorUserId ? { linkedByUserId: args.actorUserId } : {}),
  });
  await writeAudit(ctx, {
    tenantId: args.tenantId,
    ...(args.actorUserId ? { actorUserId: args.actorUserId } : {}),
    action: "support.ticket_linked",
    entityTable: "ticketAssetLinks",
    entityId: linkId,
    afterJson: JSON.stringify({
      ticketId: args.ticket._id,
      freshdeskTicketId: args.ticket.freshdeskTicketId,
      assetId: args.asset._id,
      assetTag: args.asset.assetTag,
      linkSource: args.linkSource,
    }),
  });
  return true;
}

function reducedRaw(ticket: ParsedFreshdeskTicket) {
  const payload = JSON.stringify({
    id: ticket.freshdeskTicketId,
    subject: ticket.subject,
    status: ticket.status,
    created_at: ticket.openedAt,
    explicitTags: ticket.explicitTags,
  });
  return payload.length <= 4000 ? payload : payload.slice(0, 4000);
}

export async function ingestIncomingTickets(
  ctx: MutationCtx,
  args: {
    tenantId: Id<"tenants">;
    provider?: TicketingProvider;
    channel: IngestChannel;
    tickets: ParsedFreshdeskTicket[];
    now: number;
    ingestSince: number | null;
    actorUserId?: Id<"users">;
    assetId?: Id<"assets">;
    domain: string | null;
  },
): Promise<TicketIngestStats> {
  const provider: TicketingProvider = args.provider ?? "freshdesk";
  const label = TICKETING_PROVIDER_LABELS[provider];
  const company = await ctx.db.get(args.tenantId);
  if (!company || company.status !== "active") {
    throw itamError("NOT_FOUND", "Company was not found.");
  }
  const explicitAsset = args.assetId ? await ctx.db.get(args.assetId) : null;
  if (args.assetId && (!explicitAsset || explicitAsset.tenantId !== args.tenantId)) {
    throw itamError("NOT_FOUND", "Asset was not found.");
  }
  const human = args.channel === "manual" || args.channel === "sidebar";
  if (human && !explicitAsset) {
    throw itamError("BAD_REQUEST", "Choose an asset in this company to link.");
  }
  const stats: TicketIngestStats = {
    seen: 0,
    inserted: 0,
    skippedExisting: 0,
    skippedBeforeWatermark: 0,
    linked: 0,
    unmatchedTags: 0,
    reviewsOpened: 0,
    assetsCreated: 0,
  };
  const touched = new Set<Id<"assets">>();
  for (const incoming of args.tickets.slice(0, FRESHDESK_INGEST_CAP)) {
    stats.seen += 1;
    const freshdeskTicketId = incoming.freshdeskTicketId.trim();
    if (!freshdeskTicketId || /\s/.test(freshdeskTicketId)) {
      continue;
    }
    let openedAt = incoming.openedAt;
    if (openedAt === null && args.channel === "webhook_new") {
      openedAt = args.now;
    }
    if (enforcesWatermark(args.channel)) {
      const watermark = args.ingestSince ?? args.now;
      if (openedAt === null || openedAt < watermark) {
        stats.skippedBeforeWatermark += 1;
        continue;
      }
    }
    if (openedAt === null) {
      openedAt = args.now;
    }
    const tags = extractAssetTags([incoming.subject, incoming.description], incoming.explicitTags);
    let ticket = await findTicket(ctx, args.tenantId, provider, freshdeskTicketId);
    if (ticket) {
      stats.skippedExisting += 1;
      // Live webhook and sync deliveries are not rewritten. A sample replay may
      // add a tag link once the asset exists, and still leaves the ticket body alone.
      if (!human && args.channel !== "sample") {
        continue;
      }
    } else {
      const url = ticketingTicketUrl(provider, incoming.url, args.domain);
      const excerpt = incoming.description?.trim().slice(0, 400);
      const ticketId = await ctx.db.insert("tickets", {
        tenantId: args.tenantId,
        provider,
        freshdeskTicketId,
        subject: incoming.subject.trim().slice(0, 240) || `${label} ticket ${freshdeskTicketId}`,
        status: incoming.status.trim().slice(0, 40) || "Open",
        openedAt,
        ...(url ? { url } : {}),
        ...(incoming.requesterEmail ? { requesterEmail: incoming.requesterEmail } : {}),
        origin: originFor(args.channel),
        classification: "unclassified",
        assetTagsSeen: tags,
        ...(excerpt ? { descriptionExcerpt: excerpt } : {}),
        rawJson: reducedRaw({ ...incoming, freshdeskTicketId, openedAt }),
      });
      const created = await ctx.db.get(ticketId);
      if (!created) {
        continue;
      }
      ticket = created;
      stats.inserted += 1;
      await writeAudit(ctx, {
        tenantId: args.tenantId,
        ...(args.actorUserId ? { actorUserId: args.actorUserId } : {}),
        action: "support.ticket_ingested",
        entityTable: "tickets",
        entityId: ticketId,
        afterJson: JSON.stringify({
          provider,
          freshdeskTicketId,
          origin: ticket.origin,
          assetTagsSeen: tags,
          channel: args.channel,
        }),
      });
    }
    if (human && explicitAsset) {
      const linked = await linkTicket(ctx, {
        tenantId: args.tenantId,
        ticket,
        asset: explicitAsset,
        linkSource: linkSourceFor(args.channel),
        now: args.now,
        actorUserId: args.actorUserId,
      });
      if (linked) {
        stats.linked += 1;
        touched.add(explicitAsset._id);
      }
      continue;
    }
    for (const tag of tags) {
      const asset = await findAssetByTag(ctx, args.tenantId, tag);
      if (!asset) {
        stats.unmatchedTags += 1;
        continue;
      }
      const linked = await linkTicket(ctx, {
        tenantId: args.tenantId,
        ticket,
        asset,
        linkSource: "asset_tag",
        now: args.now,
        actorUserId: args.actorUserId,
      });
      if (linked) {
        stats.linked += 1;
        touched.add(asset._id);
      }
    }
  }
  for (const assetId of touched) {
    const result = await evaluateAssetReliability(ctx, {
      tenantId: args.tenantId,
      assetId,
      now: args.now,
      actorUserId: args.actorUserId,
    });
    if (result.opened) {
      stats.reviewsOpened += 1;
    }
  }
  return stats;
}
