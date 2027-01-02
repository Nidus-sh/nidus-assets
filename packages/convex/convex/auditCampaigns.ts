/**
 * Employee Self-Audit & Asset Attestation Campaigns.
 *
 * IT launches an attestation campaign targeting all assigned assets, a
 * location/category slice, or an explicit list of asset IDs (e.g. suspected
 * ghost assets from Fleet Hygiene or a bulk selection on Assets).
 *
 * Holders confirm each asset either inside Nidus (**My equipment**) or via a
 * private emailed link (`/audit-confirm?token=...`) with no sign-in required.
 * Confirmed responses stamp `assets.lastAuditedAt`; issue responses
 * (`returned`, `missing`, `different_holder`, `damaged`) automatically open
 * a `discrepancies` record and notify IT.
 */
import {
  AUDIT_CAMPAIGN_MAX_ASSETS,
  AUDIT_CAMPAIGN_NAME_MAX,
  AUDIT_CAMPAIGN_NOTE_MAX,
  AUDIT_LINK_TTL_MS,
  AUDIT_RESPONSE_LABELS,
  AUDIT_RESPONSE_NOTE_MAX,
  bytesToBase64Url,
  companyUrl,
  isAuditCampaignOverdue,
  isAuditIssueResponse,
  isDay,
  sha256Hex,
  summarizeAuditProgress,
  type AuditSubmitChoice,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { grantsForUser, requireActor } from "./lib/access";
import { personForUser } from "./lib/assignees";
import { writeAudit } from "./lib/audit";
import { isDemoCompany, requireCompanyDoc } from "./lib/company";
import { recordDiscrepancy } from "./lib/discrepancy";
import { companyEmailBrand } from "./lib/email/brand";
import { sendEmail } from "./lib/email/send";
import { layout } from "./lib/email/templates";
import { itamError } from "./lib/errors";
import { assertUnscoped, denialFor, inScope, requireScoped } from "./lib/locationScope";
import { notifyUsers } from "./lib/notifyFanout";
import { usableEmail } from "./lib/receipts";
import { signupPolicy } from "./lib/tenets";

type Reader = QueryCtx | MutationCtx;

const CAMPAIGN_LIST_CAP = 100;
const ASSET_SCAN_CAP = 2000;

function todayDay() {
  return new Date().toISOString().slice(0, 10);
}

function randomToken(bytes = 24) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

function cleanText(value: string | undefined, max: number) {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

const submitChoice = v.union(
  v.literal("confirmed"),
  v.literal("returned"),
  v.literal("missing"),
  v.literal("different_holder"),
  v.literal("damaged"),
);

async function resolveHolderInfo(ctx: Reader, tenantId: Id<"tenants">, asset: Doc<"assets">) {
  if (asset.assigneeId) {
    const user = await ctx.db.get(asset.assigneeId);
    if (user && user.tenantId === tenantId) {
      const person = asset.assigneePersonId
        ? await ctx.db.get(asset.assigneePersonId)
        : await personForUser(ctx, tenantId, user._id);
      const linkedPerson = person && person.tenantId === tenantId ? person : null;
      return {
        holderUserId: user._id,
        holderPersonId: linkedPerson?._id,
        holderName: user.displayName,
        holderEmail: usableEmail(user.email, user.userPrincipalName, linkedPerson?.mail, linkedPerson?.userPrincipalName),
      };
    }
  }
  if (asset.assigneePersonId) {
    const person = await ctx.db.get(asset.assigneePersonId);
    if (person && person.tenantId === tenantId) {
      const user = person.userId ? await ctx.db.get(person.userId) : null;
      const linkedUser = user && user.tenantId === tenantId ? user : null;
      return {
        holderUserId: linkedUser?._id,
        holderPersonId: person._id,
        holderName: linkedUser?.displayName ?? person.displayName,
        holderEmail: usableEmail(linkedUser?.email, person.mail, person.userPrincipalName, linkedUser?.userPrincipalName),
      };
    }
  }
  return null;
}

async function descendantLocationIds(ctx: Reader, tenantId: Id<"tenants">, rootId: Id<"locations">): Promise<Set<Id<"locations">>> {
  const rows = await ctx.db
    .query("locations")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  const children = new Map<Id<"locations">, Id<"locations">[]>();
  for (const row of rows) {
    if (!row.parentId) continue;
    const list = children.get(row.parentId);
    if (list) list.push(row._id);
    else children.set(row.parentId, [row._id]);
  }
  const set = new Set<Id<"locations">>([rootId]);
  const stack: Id<"locations">[] = [rootId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const child of children.get(current) ?? []) {
      if (!set.has(child)) {
        set.add(child);
        stack.push(child);
      }
    }
  }
  return set;
}

async function notifyAuditIssues(
  ctx: MutationCtx,
  tenantId: Id<"tenants">,
  campaign: Doc<"auditCampaigns">,
  row: Doc<"auditAttestations">,
  choice: AuditSubmitChoice,
) {
  const grants = await ctx.db
    .query("userRoleGrants")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .collect();
  const seen = new Set<Id<"users">>();
  const recipients: Id<"users">[] = [];
  for (const grant of grants) {
    if (seen.has(grant.userId)) continue;
    seen.add(grant.userId);
    const user = await ctx.db.get(grant.userId);
    if (!user || user.tenantId !== tenantId || user.isArchived || !user.accountEnabled || user.lifecycle !== "active") {
      continue;
    }
    const { permissions } = await grantsForUser(ctx, user);
    if (permissions.includes("assets.write")) recipients.push(user._id);
  }
  if (recipients.length === 0) return;
  await notifyUsers(ctx, {
    tenantId,
    userIds: recipients,
    severity: choice === "missing" ? "urgent" : "info",
    title: `Self-audit flag: ${row.assetTag}`,
    body: `${row.holderName} reported "${AUDIT_RESPONSE_LABELS[choice]}" for ${row.assetTag} (${row.assetName}) in ${campaign.name}.`,
    href: `/audits/${campaign._id}`,
    digestKey: `self-audit-flag:${row._id}`,
    ruleKey: "audit_overdue",
    channels: ["email", "push"],
    now: Date.now(),
  });
}

async function applyAttestationResponse(
  ctx: MutationCtx,
  args: {
    campaign: Doc<"auditCampaigns">;
    row: Doc<"auditAttestations">;
    choice: AuditSubmitChoice;
    note?: string;
    via: "in_app" | "email_link";
    actorUserId?: Id<"users">;
  },
) {
  const { campaign, row, choice, via, actorUserId } = args;
  if (campaign.status !== "open") {
    throw itamError("BAD_REQUEST", "This audit campaign is closed.");
  }
  const now = Date.now();
  const cleanedNote = cleanText(args.note, AUDIT_RESPONSE_NOTE_MAX);
  const asset = await ctx.db.get(row.assetId);
  let discrepancyId = row.discrepancyId;

  if (choice === "confirmed") {
    if (asset && asset.tenantId === campaign.tenantId && !asset.isArchived) {
      await ctx.db.patch(asset._id, {
        lastAuditedAt: now,
        ...(actorUserId ? { lastAuditedByUserId: actorUserId } : {}),
        lastAuditedMethod: "self_audit",
        updatedAt: now,
      });
    }
  } else if (isAuditIssueResponse(choice)) {
    const discrepancyActor = actorUserId ?? campaign.createdByUserId;
    if (!discrepancyId) {
      discrepancyId = await recordDiscrepancy(ctx, {
        tenantId: campaign.tenantId,
        actorUserId: discrepancyActor,
        source: "self_audit",
        expected: { holder: row.holderName, assetTag: row.assetTag, status: asset?.status ?? "assigned" },
        actual: { response: choice, note: cleanedNote ?? null, campaign: campaign.name },
        note: cleanedNote ?? `${row.holderName} reported ${AUDIT_RESPONSE_LABELS[choice]} during self-audit`,
        idempotencyKey: `self_audit:${row._id}`,
        assetId: row.assetId,
        ...(row.locationId ? { locationId: row.locationId } : {}),
      });
    }
    await notifyAuditIssues(ctx, campaign.tenantId, campaign, row, choice);
  }

  await ctx.db.patch(row._id, {
    status: choice,
    responseNote: cleanedNote,
    respondedAt: now,
    respondedVia: via,
    ...(discrepancyId ? { discrepancyId } : {}),
    ...(choice === "confirmed" ? { resolvedAt: undefined, resolvedByUserId: undefined, resolutionNote: undefined } : {}),
  });

  await writeAudit(ctx, {
    tenantId: campaign.tenantId,
    ...(actorUserId ? { actorUserId } : {}),
    action: "self_audit.responded",
    entityTable: "assets",
    entityId: row.assetId,
    afterJson: JSON.stringify({
      campaignId: campaign._id,
      assetTag: row.assetTag,
      holderName: row.holderName,
      status: choice,
      via,
    }),
  });
}

/* ---------------------------------- Queries ---------------------------------- */

export const list = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const rows = await ctx.db
      .query("auditCampaigns")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(CAMPAIGN_LIST_CAP);
    const day = todayDay();
    const campaigns = [];
    for (const row of rows) {
      const items = await ctx.db
        .query("auditAttestations")
        .withIndex("by_campaign", (q) => q.eq("campaignId", row._id))
        .take(AUDIT_CAMPAIGN_MAX_ASSETS + 10);
      const visibleItems = access.scope.all ? items : items.filter((item) => inScope(access.scope, item.locationId));
      if (!access.scope.all && visibleItems.length === 0) continue;
      const progress = summarizeAuditProgress(visibleItems);
      campaigns.push({
        id: row._id,
        name: row.name,
        note: row.note ?? null,
        status: row.status,
        dueDay: row.dueDay,
        overdue: isAuditCampaignOverdue(row, day) && progress.pending > 0,
        scopeLabel: row.scopeLabel,
        progress,
        lastRemindedAt: row.lastRemindedAt ?? null,
        createdAt: row.createdAt,
        closedAt: row.closedAt ?? null,
      });
    }
    return {
      campaigns,
      canManage: access.scope.all && access.permissions.includes("assets.write"),
    };
  },
});

export const get = query({
  args: { campaignId: v.id("auditCampaigns") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const campaign = await requireCompanyDoc(
      await ctx.db.get(args.campaignId),
      tenantId,
      "Audit campaign was not found.",
    );
    const rows = await ctx.db
      .query("auditAttestations")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaign._id))
      .take(AUDIT_CAMPAIGN_MAX_ASSETS + 10);
    const visible = access.scope.all ? rows : rows.filter((item) => inScope(access.scope, item.locationId));
    if (!access.scope.all && visible.length === 0) {
      throw itamError("NOT_FOUND", "Audit campaign was not found.");
    }
    const creator = await ctx.db.get(campaign.createdByUserId);
    const progress = summarizeAuditProgress(visible);
    const day = todayDay();

    const items = visible
      .sort((a, b) => {
        const rank = (s: string) => (s === "pending" ? 1 : s === "confirmed" ? 2 : 0);
        return rank(a.status) - rank(b.status) || a.holderName.localeCompare(b.holderName) || a.assetTag.localeCompare(b.assetTag);
      })
      .map((item) => ({
        id: item._id,
        assetId: item.assetId,
        assetTag: item.assetTag,
        assetName: item.assetName,
        assetSerial: item.assetSerial ?? null,
        locationName: item.locationName ?? null,
        holderUserId: item.holderUserId ?? null,
        holderPersonId: item.holderPersonId ?? null,
        holderName: item.holderName,
        holderEmail: item.holderEmail ?? null,
        status: item.status,
        statusLabel: AUDIT_RESPONSE_LABELS[item.status],
        responseNote: item.responseNote ?? null,
        respondedAt: item.respondedAt ?? null,
        respondedVia: item.respondedVia ?? null,
        discrepancyId: item.discrepancyId ?? null,
        resolvedAt: item.resolvedAt ?? null,
        resolutionNote: item.resolutionNote ?? null,
        emailedAt: item.emailedAt ?? null,
      }));

    return {
      campaign: {
        id: campaign._id,
        name: campaign.name,
        note: campaign.note ?? null,
        status: campaign.status,
        dueDay: campaign.dueDay,
        overdue: isAuditCampaignOverdue(campaign, day) && progress.pending > 0,
        scopeLabel: campaign.scopeLabel,
        createdByName: creator && creator.tenantId === tenantId ? creator.displayName : null,
        lastRemindedAt: campaign.lastRemindedAt ?? null,
        createdAt: campaign.createdAt,
        closedAt: campaign.closedAt ?? null,
        progress,
      },
      items,
      canManage: access.scope.all && access.permissions.includes("assets.write"),
    };
  },
});

/** Pending self-audit items for the signed-in employee (shown in My equipment). */
export const myPending = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireActor(ctx);
    const tenantId = access.company._id;
    const person = await personForUser(ctx, tenantId, access.user._id);
    const map = new Map<Id<"auditAttestations">, Doc<"auditAttestations">>();

    const byUser = await ctx.db
      .query("auditAttestations")
      .withIndex("by_company_and_holder_user", (q) =>
        q.eq("tenantId", tenantId).eq("holderUserId", access.user._id).eq("status", "pending"),
      )
      .take(100);
    for (const row of byUser) map.set(row._id, row);

    if (person) {
      const byPerson = await ctx.db
        .query("auditAttestations")
        .withIndex("by_company_and_holder_person", (q) =>
          q.eq("tenantId", tenantId).eq("holderPersonId", person._id).eq("status", "pending"),
        )
        .take(100);
      for (const row of byPerson) map.set(row._id, row);
    }

    const items = [];
    for (const row of map.values()) {
      const campaign = await ctx.db.get(row.campaignId);
      if (!campaign || campaign.tenantId !== tenantId || campaign.status !== "open") continue;
      items.push({
        id: row._id,
        campaignId: campaign._id,
        campaignName: campaign.name,
        dueDay: campaign.dueDay,
        assetId: row.assetId,
        assetTag: row.assetTag,
        assetName: row.assetName,
        assetSerial: row.assetSerial ?? null,
        locationName: row.locationName ?? null,
      });
    }
    items.sort((a, b) => a.dueDay.localeCompare(b.dueDay) || a.assetTag.localeCompare(b.assetTag));
    return { items };
  },
});

/* --------------------------------- Mutations --------------------------------- */

export const create = mutation({
  args: {
    name: v.string(),
    dueDay: v.string(),
    note: v.optional(v.string()),
    locationId: v.optional(v.id("locations")),
    categoryId: v.optional(v.id("categories")),
    assetIds: v.optional(v.array(v.id("assets"))),
    sendEmails: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "self_audit.create"), "Self-audit campaigns");
    const tenantId = access.company._id;

    const name = cleanText(args.name, AUDIT_CAMPAIGN_NAME_MAX);
    if (!name) throw itamError("BAD_REQUEST", "Give this audit campaign a name.");
    if (!isDay(args.dueDay)) throw itamError("BAD_REQUEST", "Choose a valid due date (YYYY-MM-DD).");
    const note = cleanText(args.note, AUDIT_CAMPAIGN_NOTE_MAX);

    let scopeLabel = "All assigned assets";
    let locationSet: Set<Id<"locations">> | null = null;
    if (args.locationId) {
      const loc = await requireCompanyDoc(await ctx.db.get(args.locationId), tenantId, "Location was not found.");
      locationSet = await descendantLocationIds(ctx, tenantId, loc._id);
      scopeLabel = loc.name;
    }
    if (args.categoryId) {
      const cat = await requireCompanyDoc(await ctx.db.get(args.categoryId), tenantId, "Category was not found.");
      scopeLabel = args.locationId ? `${scopeLabel} · ${cat.name}` : cat.name;
    }

    let candidates: Doc<"assets">[] = [];
    if (args.assetIds && args.assetIds.length > 0) {
      scopeLabel = `${args.assetIds.length} selected ${args.assetIds.length === 1 ? "asset" : "assets"}`;
      const uniqueIds = [...new Set(args.assetIds)].slice(0, AUDIT_CAMPAIGN_MAX_ASSETS);
      for (const id of uniqueIds) {
        const asset = await ctx.db.get(id);
        if (!asset || asset.tenantId !== tenantId || asset.isArchived) continue;
        if (!asset.assigneeId && !asset.assigneePersonId) continue;
        candidates.push(asset);
      }
    } else {
      const assigned = await ctx.db
        .query("assets")
        .withIndex("by_company_archived_and_status", (q) =>
          q.eq("tenantId", tenantId).eq("isArchived", false).eq("status", "assigned"),
        )
        .take(ASSET_SCAN_CAP);
      candidates = assigned.filter((asset) => {
        if (!asset.assigneeId && !asset.assigneePersonId) return false;
        if (locationSet && (!asset.locationId || !locationSet.has(asset.locationId))) return false;
        if (args.categoryId && asset.categoryId !== args.categoryId) return false;
        return true;
      });
    }

    if (candidates.length === 0) {
      throw itamError(
        "BAD_REQUEST",
        "No assigned assets match this audit scope. Assign assets to people before launching a self-audit.",
      );
    }
    if (candidates.length > AUDIT_CAMPAIGN_MAX_ASSETS) {
      candidates = candidates.slice(0, AUDIT_CAMPAIGN_MAX_ASSETS);
    }

    const now = Date.now();
    const campaignId = await ctx.db.insert("auditCampaigns", {
      tenantId,
      name,
      ...(note ? { note } : {}),
      status: "open",
      dueDay: args.dueDay,
      scopeLabel,
      ...(args.locationId ? { locationId: args.locationId } : {}),
      ...(args.categoryId ? { categoryId: args.categoryId } : {}),
      totalItems: 0,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });

    const locationNames = new Map<Id<"locations">, string>();
    const holderTokens = new Map<string, { rawToken: string; tokenHash: string; email: string; name: string; count: number }>();
    let inserted = 0;

    for (const asset of candidates) {
      const holder = await resolveHolderInfo(ctx, tenantId, asset);
      if (!holder) continue;
      let locationName: string | undefined;
      if (asset.locationId) {
        locationName = locationNames.get(asset.locationId);
        if (locationName === undefined) {
          const loc = await ctx.db.get(asset.locationId);
          locationName = loc && loc.tenantId === tenantId ? loc.name : "";
          locationNames.set(asset.locationId, locationName);
        }
      }
      const serialRow = await ctx.db
        .query("assetSerials")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .first();

      const holderKey = holder.holderUserId
        ? `u:${holder.holderUserId}`
        : holder.holderPersonId
          ? `p:${holder.holderPersonId}`
          : `n:${holder.holderName}`;
      let tokenInfo = holderTokens.get(holderKey);
      if (!tokenInfo && holder.holderEmail) {
        const rawToken = randomToken(24);
        const tokenHash = await sha256Hex(new TextEncoder().encode(rawToken));
        tokenInfo = { rawToken, tokenHash, email: holder.holderEmail, name: holder.holderName, count: 0 };
        holderTokens.set(holderKey, tokenInfo);
      }
      if (tokenInfo) tokenInfo.count += 1;

      await ctx.db.insert("auditAttestations", {
        tenantId,
        campaignId,
        assetId: asset._id,
        assetTag: asset.assetTag,
        assetName: asset.name,
        ...(serialRow ? { assetSerial: serialRow.serialRaw } : {}),
        ...(asset.locationId ? { locationId: asset.locationId } : {}),
        ...(locationName ? { locationName } : {}),
        ...(holder.holderUserId ? { holderUserId: holder.holderUserId } : {}),
        ...(holder.holderPersonId ? { holderPersonId: holder.holderPersonId } : {}),
        holderName: holder.holderName,
        ...(holder.holderEmail ? { holderEmail: holder.holderEmail } : {}),
        ...(tokenInfo ? { tokenHash: tokenInfo.tokenHash, tokenExpiresAt: now + AUDIT_LINK_TTL_MS } : {}),
        status: "pending",
        createdAt: now,
      });
      inserted += 1;
    }

    if (inserted === 0) {
      await ctx.db.delete(campaignId);
      throw itamError("BAD_REQUEST", "Could not resolve any active holders for those assets.");
    }

    await ctx.db.patch(campaignId, { totalItems: inserted, updatedAt: now });

    // Notify signed-in holders in-app immediately.
    const holderUserIds = [...new Set(candidates.map((a) => a.assigneeId).filter((id): id is Id<"users"> => Boolean(id)))];
    if (holderUserIds.length > 0) {
      await notifyUsers(ctx, {
        tenantId,
        userIds: holderUserIds,
        severity: "info",
        title: `Equipment check-in: ${name}`,
        body: `Please confirm your assigned equipment by ${args.dueDay} in My equipment.`,
        href: "/my-equipment",
        digestKey: `self-audit:${campaignId}`,
        ruleKey: "audit_overdue",
        channels: ["push"],
        now,
      });
    }

    if (args.sendEmails !== false && holderTokens.size > 0 && !isDemoCompany(access.company)) {
      const deliveries = [...holderTokens.values()].map((t) => ({
        email: t.email,
        name: t.name,
        token: t.rawToken,
        tokenHash: t.tokenHash,
        count: t.count,
      }));
      await ctx.scheduler.runAfter(0, internal.auditCampaigns.sendLinks, {
        tenantId,
        campaignId,
        reminder: false,
        deliveries,
      });
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "self_audit.campaign_created",
      entityTable: "auditCampaigns",
      entityId: campaignId,
      afterJson: JSON.stringify({ name, dueDay: args.dueDay, scopeLabel, totalItems: inserted }),
    });

    return { campaignId, totalItems: inserted };
  },
});

/** Signed-in employee confirms or flags one of their own pending attestation items. */
export const submitOwn = mutation({
  args: {
    attestationId: v.id("auditAttestations"),
    status: submitChoice,
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireActor(ctx);
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.attestationId),
      tenantId,
      "Audit item was not found.",
    );
    const person = await personForUser(ctx, tenantId, access.user._id);
    const isMine =
      row.holderUserId === access.user._id || (person !== null && row.holderPersonId === person._id);
    if (!isMine) {
      throw itamError("FORBIDDEN", "This audit item belongs to someone else.");
    }
    const campaign = await requireCompanyDoc(await ctx.db.get(row.campaignId), tenantId, "Audit campaign was not found.");
    await applyAttestationResponse(ctx, {
      campaign,
      row,
      choice: args.status,
      note: args.note,
      via: "in_app",
      actorUserId: access.user._id,
    });
    return { ok: true };
  },
});

/** IT resolves an issue flagged by an employee during an audit campaign. */
export const resolveIssue = mutation({
  args: {
    attestationId: v.id("auditAttestations"),
    resolutionNote: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "self_audit.resolve"), "Self-audit campaigns");
    const row = await requireCompanyDoc(
      await ctx.db.get(args.attestationId),
      access.company._id,
      "Audit item was not found.",
    );
    if (!isAuditIssueResponse(row.status)) {
      throw itamError("BAD_REQUEST", "Only flagged items need resolution.");
    }
    const now = Date.now();
    await ctx.db.patch(row._id, {
      resolvedAt: now,
      resolvedByUserId: access.user._id,
      resolutionNote: cleanText(args.resolutionNote, AUDIT_RESPONSE_NOTE_MAX),
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "self_audit.issue_resolved",
      entityTable: "auditAttestations",
      entityId: row._id,
      afterJson: JSON.stringify({ assetTag: row.assetTag, resolutionNote: args.resolutionNote ?? null }),
    });
    return { ok: true };
  },
});

/** Close or cancel an open campaign. */
export const setStatus = mutation({
  args: {
    campaignId: v.id("auditCampaigns"),
    status: v.union(v.literal("closed"), v.literal("cancelled")),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "self_audit.close"), "Self-audit campaigns");
    const campaign = await requireCompanyDoc(
      await ctx.db.get(args.campaignId),
      access.company._id,
      "Audit campaign was not found.",
    );
    if (campaign.status !== "open") {
      throw itamError("BAD_REQUEST", "This campaign is already finished.");
    }
    const now = Date.now();
    await ctx.db.patch(campaign._id, {
      status: args.status,
      closedByUserId: access.user._id,
      closedAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: `self_audit.campaign_${args.status}`,
      entityTable: "auditCampaigns",
      entityId: campaign._id,
    });
    return { ok: true };
  },
});

/** Re-issues fresh tokens and sends reminder emails/push notifications to all pending holders. */
export const remindPending = mutation({
  args: { campaignId: v.id("auditCampaigns") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.write");
    assertUnscoped(access.scope, denialFor(access, "self_audit.remind"), "Self-audit campaigns");
    const tenantId = access.company._id;
    const campaign = await requireCompanyDoc(
      await ctx.db.get(args.campaignId),
      tenantId,
      "Audit campaign was not found.",
    );
    if (campaign.status !== "open") {
      throw itamError("BAD_REQUEST", "Only open campaigns can send reminders.");
    }
    const rows = await ctx.db
      .query("auditAttestations")
      .withIndex("by_campaign", (q) => q.eq("campaignId", campaign._id))
      .take(AUDIT_CAMPAIGN_MAX_ASSETS + 10);
    const pending = rows.filter((r) => r.status === "pending");
    if (pending.length === 0) {
      return { remindedHolders: 0 };
    }
    const now = Date.now();
    const holderTokens = new Map<string, { rawToken: string; tokenHash: string; email: string; name: string; count: number }>();
    const holderUserIds = new Set<Id<"users">>();

    for (const row of pending) {
      if (row.holderUserId) holderUserIds.add(row.holderUserId);
      if (!row.holderEmail) continue;
      const key = row.holderEmail.toLowerCase();
      let tokenInfo = holderTokens.get(key);
      if (!tokenInfo) {
        const rawToken = randomToken(24);
        const tokenHash = await sha256Hex(new TextEncoder().encode(rawToken));
        tokenInfo = { rawToken, tokenHash, email: row.holderEmail, name: row.holderName, count: 0 };
        holderTokens.set(key, tokenInfo);
      }
      tokenInfo.count += 1;
      await ctx.db.patch(row._id, {
        tokenHash: tokenInfo.tokenHash,
        tokenExpiresAt: now + AUDIT_LINK_TTL_MS,
      });
    }

    await ctx.db.patch(campaign._id, { lastRemindedAt: now, updatedAt: now });

    if (holderUserIds.size > 0) {
      await notifyUsers(ctx, {
        tenantId,
        userIds: [...holderUserIds],
        severity: "info",
        title: `Reminder: ${campaign.name}`,
        body: `Please confirm your assigned equipment by ${campaign.dueDay} in My equipment.`,
        href: "/my-equipment",
        digestKey: `self-audit-remind:${campaign._id}:${todayDay()}`,
        ruleKey: "audit_overdue",
        channels: ["push"],
        now,
      });
    }

    if (holderTokens.size > 0 && !isDemoCompany(access.company)) {
      await ctx.scheduler.runAfter(0, internal.auditCampaigns.sendLinks, {
        tenantId,
        campaignId: campaign._id,
        reminder: true,
        deliveries: [...holderTokens.values()].map((t) => ({
          email: t.email,
          name: t.name,
          token: t.rawToken,
          tokenHash: t.tokenHash,
          count: t.count,
        })),
      });
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "self_audit.reminders_sent",
      entityTable: "auditCampaigns",
      entityId: campaign._id,
      afterJson: JSON.stringify({ pendingItems: pending.length, holders: holderTokens.size + holderUserIds.size }),
    });

    return { remindedHolders: Math.max(holderTokens.size, holderUserIds.size) };
  },
});

/* ------------------------------ Public link API ------------------------------ */

/** Public query for `/audit-confirm?token=...` — no sign-in required. */
export const byLink = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const token = args.token.trim();
    if (!token || token.length > 200) return { state: "invalid" as const };
    const tokenHash = await sha256Hex(new TextEncoder().encode(token));
    const rows = await ctx.db
      .query("auditAttestations")
      .withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash))
      .take(100);
    if (rows.length === 0) return { state: "invalid" as const };
    const first = rows[0]!;
    const company = await ctx.db.get(first.tenantId);
    const campaign = await ctx.db.get(first.campaignId);
    if (!company || company.status !== "active" || !campaign || campaign.tenantId !== company._id) {
      return { state: "invalid" as const };
    }
    if (first.tokenExpiresAt && first.tokenExpiresAt < Date.now()) {
      return { state: "expired" as const, companyName: company.brandName || company.name };
    }
    return {
      state: "ok" as const,
      companyName: company.brandName || company.name,
      campaignName: campaign.name,
      campaignStatus: campaign.status,
      dueDay: campaign.dueDay,
      note: campaign.note ?? null,
      holderName: first.holderName,
      items: rows
        .sort((a, b) => a.assetTag.localeCompare(b.assetTag))
        .map((row) => ({
          id: row._id,
          assetTag: row.assetTag,
          assetName: row.assetName,
          assetSerial: row.assetSerial ?? null,
          locationName: row.locationName ?? null,
          status: row.status,
          statusLabel: AUDIT_RESPONSE_LABELS[row.status],
          responseNote: row.responseNote ?? null,
          respondedAt: row.respondedAt ?? null,
        })),
    };
  },
});

/** Public submission for `/audit-confirm?token=...` — authenticates strictly via tokenHash. */
export const submitByLink = mutation({
  args: {
    token: v.string(),
    attestationId: v.id("auditAttestations"),
    status: submitChoice,
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const token = args.token.trim();
    if (!token || token.length > 200) throw itamError("FORBIDDEN", "This link does not work.");
    const tokenHash = await sha256Hex(new TextEncoder().encode(token));
    const row = await ctx.db.get(args.attestationId);
    if (!row || row.tokenHash !== tokenHash) {
      throw itamError("FORBIDDEN", "This link does not match that item.");
    }
    if (row.tokenExpiresAt && row.tokenExpiresAt < Date.now()) {
      throw itamError("BAD_REQUEST", "This link has expired. Ask IT for a new reminder.");
    }
    const company = await ctx.db.get(row.tenantId);
    const campaign = await ctx.db.get(row.campaignId);
    if (!company || company.status !== "active" || !campaign || campaign.tenantId !== company._id) {
      throw itamError("NOT_FOUND", "Audit campaign was not found.");
    }
    await applyAttestationResponse(ctx, {
      campaign,
      row,
      choice: args.status,
      note: args.note,
      via: "email_link",
      actorUserId: row.holderUserId,
    });
    return { ok: true };
  },
});

/* ------------------------------ Email delivery ------------------------------ */

export const emailContext = internalQuery({
  args: { tenantId: v.id("tenants"), campaignId: v.id("auditCampaigns") },
  handler: async (ctx, args) => {
    const company = await ctx.db.get(args.tenantId);
    const campaign = await ctx.db.get(args.campaignId);
    if (!company || company.status !== "active" || !campaign || campaign.tenantId !== company._id) return null;
    const policy = await signupPolicy(ctx);
    return {
      companySlug: company.slug,
      companyBrand: await companyEmailBrand(ctx, company),
      apexDomain: policy.apexDomain,
      campaignName: campaign.name,
      dueDay: campaign.dueDay,
      note: campaign.note ?? null,
    };
  },
});

export const markEmailed = internalMutation({
  args: { campaignId: v.id("auditCampaigns"), tokenHashes: v.array(v.string()) },
  handler: async (ctx, args) => {
    const now = Date.now();
    for (const hash of args.tokenHashes) {
      const rows = await ctx.db
        .query("auditAttestations")
        .withIndex("by_token_hash", (q) => q.eq("tokenHash", hash))
        .take(50);
      for (const row of rows) {
        if (row.campaignId === args.campaignId) {
          await ctx.db.patch(row._id, { emailedAt: now });
        }
      }
    }
  },
});

export const sendLinks = internalAction({
  args: {
    tenantId: v.id("tenants"),
    campaignId: v.id("auditCampaigns"),
    reminder: v.boolean(),
    deliveries: v.array(
      v.object({
        email: v.string(),
        name: v.string(),
        token: v.string(),
        tokenHash: v.string(),
        count: v.number(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const info = await ctx.runQuery(internal.auditCampaigns.emailContext, {
      tenantId: args.tenantId,
      campaignId: args.campaignId,
    });
    if (!info) return;
    const base = companyUrl(info.companySlug, info.apexDomain);
    const sentHashes: string[] = [];

    for (const delivery of args.deliveries) {
      const href = `${base}/audit-confirm?token=${encodeURIComponent(delivery.token)}`;
      const subject = args.reminder
        ? `Reminder: Confirm your equipment (${info.campaignName})`
        : `Confirm your equipment: ${info.campaignName}`;
      const body = layout(info.companyBrand, {
        subject,
        preheader: `Confirm ${delivery.count} assigned ${delivery.count === 1 ? "item" : "items"} by ${info.dueDay}.`,
        heading: args.reminder ? "Reminder: confirm your equipment" : "Confirm your equipment",
        blocks: [
          {
            kind: "p",
            text: `Hi ${delivery.name}, IT is running an equipment check-in (${info.campaignName}) and needs you to confirm ${delivery.count} assigned ${delivery.count === 1 ? "item" : "items"} by ${info.dueDay}.`,
          },
          ...(info.note ? [{ kind: "note" as const, text: info.note }] : []),
          { kind: "button", label: "Review and confirm", href },
          {
            kind: "p",
            text: "No sign-in is required with this private link. If an item was already returned, is damaged, or is missing, you can flag it on the same page.",
          },
        ],
        footer: { reason: "Sent because you have company equipment assigned to you." },
      });
      const result = await sendEmail({
        to: delivery.email,
        subject: body.subject,
        html: body.html,
        text: body.text,
        category: "self_audit",
        devLink: href,
      });
      if (result.status === "sent") {
        sentHashes.push(delivery.tokenHash);
      }
    }

    if (sentHashes.length > 0) {
      await ctx.runMutation(internal.auditCampaigns.markEmailed, {
        campaignId: args.campaignId,
        tokenHashes: sentHashes,
      });
    }
  },
});
