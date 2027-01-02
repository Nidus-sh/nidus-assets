/**
 * Remote Model Context Protocol (MCP) backend for Nidus (module `api`).
 *
 * Authorized by a company API key (`Authorization: Bearer nds_…`), respecting:
 * - Key scopes (`API_SCOPES`)
 * - Enabled company modules (`loadModules`)
 * - Creator user status & live permissions on every write (`grantsForUser`)
 * - Full audit logging (`writeAudit`) and project cost roll-ups (`costMutations`)
 */
import {
  CONTRACT_NOTICE_MAX_DAYS,
  LICENSE_NAME_MAX,
  NOTES_MAX,
  PROJECT_DESCRIPTION_MAX,
  PROJECT_NAME_MAX,
  PROJECT_STATUSES,
  PROJECT_STATUS_LABELS,
  PROJECT_TASKS_MAX,
  TASK_TITLE_MAX,
  annualCostMinor,
  canonicalAssetTag,
  contractDecisionDay,
  contractState,
  effectiveReorderPoint,
  formatMinor,
  isDay,
  loanOverdue,
  normalizeCostCenter,
  normalizeProjectCode,
  projectCodeError,
  projectIsOpen,
  validateMoney,
  type AssetCondition,
  type AssetStatus,
  type Permission,
  type ProjectAssetRole,
  type ProjectStatus,
  type StockMovementType,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { createAssetAs, updateAssetAs, type CreateAssetArgs, type UpdateAssetArgs } from "./assets";
import { assignAsset } from "./custody";
import { grantsForUser, passwordChangeRequired } from "./lib/access";
import { findAssetByTag } from "./lib/assetTags";
import { holderLabel } from "./lib/assignees";
import { matchAskField } from "./lib/askMatch";
import { writeAudit } from "./lib/audit";
import { contractAssetCount, seatsUsed } from "./lib/childCounts";
import { internalMutation } from "./lib/costMutations";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules } from "./lib/features";
import { inScope, loadLocationScope, type LocationScope } from "./lib/locationScope";
import { allowedMcpTools, mcpToolByName } from "./lib/mcpSpec";
import { mcpWidgetToolMeta } from "./lib/mcpWidgets";
import { projectInScope, projectSearchText } from "./lib/projects";
import { applyStockMovement } from "./stock";
import { buildStockForecastSnapshot } from "./stockForecast";
import { summarizeAuditProgress } from "@itam/shared";

type Reader = QueryCtx | MutationCtx;

const MAX_SCAN = 1000;

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function optStr(value: unknown): string | undefined {
  const s = str(value);
  return s || undefined;
}

function optNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optBool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function clampLimit(value: unknown, fallback = 25): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(1, Math.min(50, n));
}

function isoDay(ms?: number | null): string | null {
  return ms == null ? null : new Date(ms).toISOString().slice(0, 10);
}

function isoToMs(value: unknown, label: string): number | undefined {
  const text = str(value);
  if (!text) return undefined;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) throw itamError("BAD_REQUEST", `${label} must be an ISO date like 2027-01-31.`);
  return ms;
}

/* --------------------------------- lookups --------------------------------- */

async function resolveCategory(ctx: Reader, tenantId: Id<"tenants">, args: Record<string, unknown>) {
  const categoryId = str(args.categoryId);
  if (categoryId) {
    const id = ctx.db.normalizeId("categories", categoryId);
    const row = id ? await ctx.db.get(id) : null;
    if (row && row.tenantId === tenantId) return row._id;
    throw itamError("BAD_REQUEST", "That categoryId was not found in this company.");
  }
  const wanted = str(args.category);
  if (wanted) {
    const rows = await ctx.db
      .query("categories")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(500);
    const eligible = rows.filter((c) => c.kind !== "stock");
    const exact = eligible.find((c) => c.name.toLowerCase() === wanted.toLowerCase());
    if (exact) return exact._id;
    const fuzzy = eligible
      .map((c) => ({ c, score: matchAskField(c.name, wanted) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    if (fuzzy.length === 1 || (fuzzy.length > 1 && fuzzy[0]!.score > fuzzy[1]!.score)) return fuzzy[0]!.c._id;
  }
  throw itamError("BAD_REQUEST", "Provide a valid asset category name (`category`) or `categoryId`.");
}

async function resolveLocation(ctx: Reader, tenantId: Id<"tenants">, ref: string | undefined, required = false) {
  const wanted = ref?.trim() ?? "";
  if (!wanted) {
    if (required) throw itamError("BAD_REQUEST", "A location is required.");
    return undefined;
  }
  const directId = ctx.db.normalizeId("locations", wanted);
  if (directId) {
    const loc = await ctx.db.get(directId);
    if (loc && loc.tenantId === tenantId && !loc.isArchived) return loc._id;
    throw itamError("BAD_REQUEST", "That locationId was not found.");
  }
  const rows = await ctx.db
    .query("locations")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(1000);
  const exact = rows.find(
    (l) => l.name.toLowerCase() === wanted.toLowerCase() || l.path.toLowerCase() === wanted.toLowerCase() || l.code?.toLowerCase() === wanted.toLowerCase(),
  );
  if (exact) return exact._id;
  const fuzzy = rows
    .map((l) => ({ l, score: matchAskField([l.name, l.path, l.code ?? ""], wanted, "location") }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (fuzzy.length === 1 || (fuzzy.length > 1 && fuzzy[0]!.score > fuzzy[1]!.score)) return fuzzy[0]!.l._id;
  throw itamError("BAD_REQUEST", `Could not uniquely match location “${wanted}”. Use list_locations to pick one.`);
}

async function resolveAsset(ctx: Reader, tenantId: Id<"tenants">, args: Record<string, unknown>) {
  const assetId = str(args.assetId);
  if (assetId) {
    const id = ctx.db.normalizeId("assets", assetId);
    const asset = id ? await ctx.db.get(id) : null;
    if (asset && asset.tenantId === tenantId) return asset;
    throw itamError("NOT_FOUND", "Asset was not found.");
  }
  const tag = str(args.assetTag);
  if (tag) {
    const canonical = canonicalAssetTag(tag) ?? tag.toUpperCase();
    const found = await findAssetByTag(ctx, tenantId, canonical);
    if (found) return found.asset;
    throw itamError("NOT_FOUND", `No asset found with tag “${tag}”.`);
  }
  throw itamError("BAD_REQUEST", "Provide `assetTag` or `assetId`.");
}

async function resolveProject(ctx: Reader, tenantId: Id<"tenants">, ref: { projectId?: string; code?: string; name?: string }) {
  if (ref.projectId) {
    const id = ctx.db.normalizeId("projects", ref.projectId);
    const row = id ? await ctx.db.get(id) : null;
    if (row && row.tenantId === tenantId) return row;
    throw itamError("NOT_FOUND", "Project was not found.");
  }
  const rows = await ctx.db
    .query("projects")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  if (ref.code) {
    const code = normalizeProjectCode(ref.code);
    const hit = rows.find((p) => p.code?.toUpperCase() === code);
    if (hit) return hit;
  }
  const wanted = ref.name || ref.code || "";
  if (!wanted) throw itamError("BAD_REQUEST", "Provide `projectId`, `code`, or project `name`.");
  const directId = ctx.db.normalizeId("projects", wanted);
  if (directId) {
    const row = await ctx.db.get(directId);
    if (row && row.tenantId === tenantId) return row;
  }
  const ranked = rows
    .map((p) => ({ p, score: matchAskField([p.name, p.code ?? "", p.description ?? ""], wanted, "projects") }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (ranked.length === 0) throw itamError("NOT_FOUND", `No project matched “${wanted}”.`);
  return ranked[0]!.p;
}

async function resolvePerson(
  ctx: Reader,
  tenantId: Id<"tenants">,
  ref: { userId?: string; personId?: string; query?: string },
): Promise<{ userId?: Id<"users">; personId?: Id<"directoryPeople">; label: string }> {
  if (ref.userId) {
    const id = ctx.db.normalizeId("users", ref.userId);
    const u = id ? await ctx.db.get(id) : null;
    if (!u || u.tenantId !== tenantId || u.isArchived) throw itamError("NOT_FOUND", "User was not found.");
    return { userId: u._id, label: u.displayName };
  }
  if (ref.personId) {
    const id = ctx.db.normalizeId("directoryPeople", ref.personId);
    const p = id ? await ctx.db.get(id) : null;
    if (!p || p.tenantId !== tenantId) throw itamError("NOT_FOUND", "Directory person was not found.");
    return { personId: p._id, label: p.displayName };
  }
  const wanted = ref.query?.trim() ?? "";
  if (!wanted) throw itamError("BAD_REQUEST", "Provide a person's name, email, userId, or personId.");

  const users = await ctx.db
    .query("users")
    .withIndex("by_tenant_archived_and_lifecycle", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  const lower = wanted.toLowerCase();
  const exactUser = users.find((u) => u.email?.toLowerCase() === lower || u.displayName.toLowerCase() === lower);
  if (exactUser) return { userId: exactUser._id, label: exactUser.displayName };

  const dir = await ctx.db
    .query("directoryPeople")
    .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
    .take(500);
  const exactDir = dir.find(
    (p) =>
      p.mail?.toLowerCase() === lower ||
      p.userPrincipalName?.toLowerCase() === lower ||
      p.displayName.toLowerCase() === lower,
  );
  if (exactDir) return { personId: exactDir._id, label: exactDir.displayName };

  const candidates: Array<{ userId?: Id<"users">; personId?: Id<"directoryPeople">; label: string; score: number }> = [];
  for (const u of users) {
    const score = matchAskField([u.displayName, u.email ?? ""], wanted, "holder");
    if (score > 0) candidates.push({ userId: u._id, label: u.displayName, score });
  }
  for (const p of dir) {
    const score = matchAskField([p.displayName, p.mail ?? "", p.userPrincipalName ?? ""], wanted, "holder");
    if (score > 0) candidates.push({ personId: p._id, label: p.displayName, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length === 1 || (candidates.length > 1 && candidates[0]!.score > candidates[1]!.score)) {
    const win = candidates[0]!;
    return { ...(win.userId ? { userId: win.userId } : {}), ...(win.personId ? { personId: win.personId } : {}), label: win.label };
  }
  throw itamError(
    "BAD_REQUEST",
    candidates.length === 0
      ? `No person matched “${wanted}”.`
      : `Multiple people matched “${wanted}” (${candidates
          .slice(0, 3)
          .map((c) => c.label)
          .join(", ")}). Use an email or ID.`,
  );
}

async function resolveStockItem(ctx: Reader, tenantId: Id<"tenants">, args: Record<string, unknown>) {
  const stockItemId = str(args.stockItemId);
  if (stockItemId) {
    const id = ctx.db.normalizeId("stockItems", stockItemId);
    const item = id ? await ctx.db.get(id) : null;
    if (item && item.tenantId === tenantId && !item.isArchived) return item;
    throw itamError("NOT_FOUND", "Stock item was not found.");
  }
  const items = await ctx.db
    .query("stockItems")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  const sku = str(args.sku);
  if (sku) {
    const hit = items.find((i) => i.sku.toLowerCase() === sku.toLowerCase());
    if (hit) return hit;
  }
  const wanted = str(args.name) || sku;
  if (!wanted) throw itamError("BAD_REQUEST", "Provide `sku`, `stockItemId`, or `name`.");
  const ranked = items
    .map((i) => ({ i, score: matchAskField([i.sku, i.name, i.description ?? ""], wanted, "stock") }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (ranked.length === 0) throw itamError("NOT_FOUND", `No stock item matched “${wanted}”.`);
  return ranked[0]!.i;
}

/* -------------------------------- context --------------------------------- */

export const context = internalQuery({
  args: { tenantId: v.id("tenants"), scopes: v.array(v.string()) },
  handler: async (ctx, { tenantId, scopes }) => {
    const company = await ctx.db.get(tenantId);
    const modules = await loadModules(ctx, tenantId);
    const tools = allowedMcpTools(scopes, modules.features).map((t) => {
      const widgetMeta = mcpWidgetToolMeta(t.name);
      return {
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: t.annotations,
        ...(widgetMeta ? { _meta: widgetMeta } : {}),
      };
    });
    return {
      companyName: company?.name ?? "Nidus",
      features: modules.features,
      tools,
    };
  },
});

/* ---------------------------------- reads --------------------------------- */

export const callRead = internalQuery({
  args: {
    tenantId: v.id("tenants"),
    userId: v.optional(v.id("users")),
    scopes: v.array(v.string()),
    tool: v.string(),
    args: v.any(),
  },
  handler: async (ctx, { tenantId, userId, scopes, tool: toolName, args: rawArgs }): Promise<unknown> => {
    const def = mcpToolByName(toolName);
    if (!def || def.kind !== "read") throw itamError("NOT_FOUND", `Unknown read tool: ${toolName}`);
    if (def.scope && !scopes.includes(def.scope)) {
      throw itamError("FORBIDDEN", `This token lacks the "${def.scope}" scope required for ${toolName}.`);
    }
    const modules = await loadModules(ctx, tenantId);
    if (def.feature && !hasFeature(modules, def.feature)) {
      throw itamError("FORBIDDEN", `The "${def.feature}" module is turned off for this company.`);
    }
    const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
    const company = (await ctx.db.get(tenantId))!;
    let scope: LocationScope = { all: true };
    if (userId) {
      const user = await ctx.db.get(userId);
      if (!user || user.tenantId !== tenantId || user.isArchived || !user.accountEnabled) {
        throw itamError("UNAUTHENTICATED", "User account is no longer active.");
      }
      if (await passwordChangeRequired(ctx, user)) {
        throw itamError("PASSWORD_CHANGE_REQUIRED", "Choose a new password before continuing.");
      }
      const { permissions } = await grantsForUser(ctx, user);
      scope = await loadLocationScope(ctx, { user, permissions });
    }

    if (toolName === "nidus_overview") {
      const rawLocations = scopes.includes("assets.read")
        ? await ctx.db.query("locations").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false)).take(200)
        : [];
      const locations = rawLocations.filter((l) => inScope(scope, l._id));
      const categories = scopes.includes("assets.read")
        ? await ctx.db.query("categories").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false)).take(200)
        : [];
      const assetsCount = scopes.includes("assets.read")
        ? (await ctx.db.query("assets").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false)).take(MAX_SCAN)).filter((a) => inScope(scope, a.locationId)).length
        : null;
      const projectsCount =
        scopes.includes("projects.read") && hasFeature(modules, "projects")
          ? (await ctx.db.query("projects").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false)).take(500)).filter((p) => projectInScope(scope, p)).length
          : null;
      const stockCount =
        scopes.includes("inventory.read") && hasFeature(modules, "inventory") && scope.all
          ? (await ctx.db.query("stockItems").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false)).take(500)).length
          : null;
      return {
        company: { name: company.name, slug: company.slug },
        enabledModules: modules.features,
        keyScopes: scopes,
        counts: { assets: assetsCount, projects: projectsCount, stockItems: stockCount },
        locations: locations.map((l) => ({ id: l._id, name: l.name, path: l.path, kind: l.kind })),
        categories: categories.map((c) => ({ id: c._id, name: c.name, kind: c.kind })),
      };
    }

    if (toolName === "list_locations") {
      const q = str(args.query);
      const rows = await ctx.db
        .query("locations")
        .withIndex("by_company_and_archived", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500);
      const filtered = rows
        .filter((l) => inScope(scope, l._id))
        .map((l) => ({ l, score: matchAskField([l.name, l.path, l.code ?? "", l.address ?? ""], q, "location") }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.l.path.localeCompare(b.l.path));
      return {
        count: filtered.length,
        locations: filtered.map(({ l }) => ({
          id: l._id,
          name: l.name,
          code: l.code ?? null,
          path: l.path,
          kind: l.kind,
          address: l.address ?? null,
        })),
      };
    }

    if (toolName === "list_categories") {
      const kind = str(args.kind);
      const rows = await ctx.db
        .query("categories")
        .withIndex("by_company_and_archived", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500);
      const filtered = rows.filter((c) => !kind || c.kind === kind);
      return {
        count: filtered.length,
        categories: filtered.map((c) => ({ id: c._id, name: c.name, kind: c.kind, description: c.description ?? null })),
      };
    }

    if (toolName === "search_people") {
      const q = str(args.query);
      const limit = clampLimit(args.limit);
      const users = await ctx.db
        .query("users")
        .withIndex("by_tenant_archived_and_lifecycle", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500);
      const dir = await ctx.db
        .query("directoryPeople")
        .withIndex("by_tenant", (qr) => qr.eq("tenantId", tenantId))
        .take(500);
      const people: Array<{ kind: "user" | "directory"; id: string; name: string; email: string | null; department: string | null; title: string | null; score: number }> = [];
      for (const u of users) {
        const score = matchAskField([u.displayName, u.email ?? ""], q, "holder");
        if (score > 0) people.push({ kind: "user", id: u._id, name: u.displayName, email: u.email ?? null, department: null, title: null, score });
      }
      for (const p of dir) {
        const score = matchAskField([p.displayName, p.mail ?? "", p.userPrincipalName ?? "", p.department ?? "", p.jobTitle ?? ""], q, "holder");
        if (score > 0) {
          people.push({
            kind: "directory",
            id: p._id,
            name: p.displayName,
            email: p.mail ?? p.userPrincipalName ?? null,
            department: p.department ?? null,
            title: p.jobTitle ?? null,
            score,
          });
        }
      }
      people.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
      return {
        totalMatches: people.length,
        people: people.slice(0, limit).map(({ score: _s, ...rest }) => rest),
      };
    }

    if (toolName === "get_asset") {
      const asset = await resolveAsset(ctx, tenantId, args);
      if (!inScope(scope, asset.locationId)) throw itamError("NOT_FOUND", "Asset was not found.");
      const category = await ctx.db.get(asset.categoryId);
      const location = asset.locationId ? await ctx.db.get(asset.locationId) : null;
      const holder = await holderLabel(ctx, tenantId, asset.assigneeId, asset.assigneePersonId, asset.assigneeLocationId);
      const serials = await ctx.db.query("assetSerials").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(10);
      const projectLinks = hasFeature(modules, "projects")
        ? await ctx.db
            .query("projectLinks")
            .withIndex("by_company_kind_target", (q) => q.eq("tenantId", tenantId).eq("kind", "asset").eq("targetId", asset._id))
            .take(20)
        : [];
      const projects = [];
      for (const link of projectLinks) {
        const proj = await ctx.db.get(link.projectId);
        if (proj && proj.tenantId === tenantId && !proj.isArchived) {
          projects.push({ id: proj._id, name: proj.name, code: proj.code ?? null, role: link.assetRole ?? "other" });
        }
      }
      const repairs = hasFeature(modules, "maintenance")
        ? (
            await ctx.db
              .query("maintenanceRecords")
              .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
              .order("desc")
              .take(10)
          ).map((r) => ({ id: r._id, kind: r.kind, status: r.status, title: r.title, openedAt: isoDay(r.openedAt) }))
        : [];
      return {
        id: asset._id,
        assetTag: asset.assetTag,
        name: asset.name,
        status: asset.status,
        condition: asset.condition,
        category: category?.name ?? null,
        make: asset.make ?? null,
        model: asset.model ?? null,
        serials: serials.map((s) => s.serialRaw),
        location: location ? { id: location._id, name: location.name, path: location.path } : null,
        holder: holder ? { name: holder.name, kind: holder.kind } : null,
        purchaseDate: isoDay(asset.purchaseDate),
        purchaseCost: asset.purchaseCostMinor != null && asset.purchaseCurrency ? formatMinor(asset.purchaseCostMinor, asset.purchaseCurrency) : null,
        warrantyExpires: isoDay(asset.warrantyExpiresAt),
        vendor: asset.vendor ?? null,
        costCenter: asset.costCenter ?? null,
        notes: asset.notes ?? null,
        projects,
        repairs,
      };
    }

    if (toolName === "search_assets") {
      const q = str(args.query);
      const status = str(args.status);
      const locationFilter = str(args.location);
      const holderFilter = str(args.holder);
      const categoryFilter = str(args.category);
      const projectFilter = str(args.project);
      const warrantyAfter = str(args.warrantyAfter);
      const warrantyBefore = str(args.warrantyBefore);
      const limit = clampLimit(args.limit);

      const assets = await ctx.db
        .query("assets")
        .withIndex("by_company_and_archived", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(MAX_SCAN);

      const catCache = new Map<Id<"categories">, string>();
      const locCache = new Map<Id<"locations">, { name: string; full: string }>();
      const projCache = new Map<Id<"projects">, string>();
      const projectsOn = hasFeature(modules, "projects");

      const matched: Array<{ item: Record<string, unknown>; score: number }> = [];
      for (const asset of assets) {
        if (!inScope(scope, asset.locationId)) continue;
        if (status && asset.status !== status) continue;
        const wDay = isoDay(asset.warrantyExpiresAt);
        if (warrantyAfter && (!wDay || wDay < warrantyAfter)) continue;
        if (warrantyBefore && (!wDay || wDay > warrantyBefore)) continue;

        let catName = catCache.get(asset.categoryId);
        if (catName === undefined) {
          const c = await ctx.db.get(asset.categoryId);
          catName = c?.name ?? "";
          catCache.set(asset.categoryId, catName);
        }
        if (categoryFilter && !matchAskField(catName, categoryFilter)) continue;

        let locInfo: { name: string; full: string } | null = null;
        if (asset.locationId) {
          locInfo = locCache.get(asset.locationId) ?? null;
          if (!locInfo) {
            const l = await ctx.db.get(asset.locationId);
            locInfo = l ? { name: l.name, full: `${l.name} ${l.path}` } : { name: "", full: "" };
            locCache.set(asset.locationId, locInfo);
          }
        }
        if (locationFilter && !matchAskField(locInfo?.full ?? "", locationFilter, "location")) continue;

        let holderName = "";
        if (holderFilter) {
          const holder = await holderLabel(ctx, tenantId, asset.assigneeId, asset.assigneePersonId, asset.assigneeLocationId);
          holderName = holder?.name ?? "";
          if (!matchAskField(holderName, holderFilter, "holder")) continue;
        }

        let linkedProjects = "";
        if (projectsOn && (projectFilter || q)) {
          const links = await ctx.db
            .query("projectLinks")
            .withIndex("by_company_kind_target", (qr) => qr.eq("tenantId", tenantId).eq("kind", "asset").eq("targetId", asset._id))
            .take(10);
          const labels: string[] = [];
          for (const link of links) {
            let label = projCache.get(link.projectId);
            if (label === undefined) {
              const p = await ctx.db.get(link.projectId);
              label = p && p.tenantId === tenantId && !p.isArchived ? [p.name, p.code].filter(Boolean).join(" ") : "";
              projCache.set(link.projectId, label);
            }
            if (label) labels.push(label);
          }
          linkedProjects = labels.join(", ");
        }
        if (projectFilter && !matchAskField(linkedProjects, projectFilter, "project")) continue;

        const serials = q
          ? (await ctx.db.query("assetSerials").withIndex("by_asset", (qr) => qr.eq("assetId", asset._id)).take(5)).map((s) => s.serialRaw).join(" ")
          : "";
        const score = matchAskField(
          [asset.assetTag, asset.name, asset.make ?? "", asset.model ?? "", asset.vendor ?? "", catName, serials, linkedProjects],
          q,
          "assets",
        );
        if (!score) continue;

        if (!holderFilter) {
          const holder = await holderLabel(ctx, tenantId, asset.assigneeId, asset.assigneePersonId, asset.assigneeLocationId);
          holderName = holder?.name ?? "";
        }

        matched.push({
          score,
          item: {
            id: asset._id,
            assetTag: asset.assetTag,
            name: asset.name,
            status: asset.status,
            category: catName || null,
            make: asset.make ?? null,
            model: asset.model ?? null,
            location: locInfo?.name || null,
            holder: holderName || null,
            warrantyExpires: wDay,
            purchaseCost: asset.purchaseCostMinor != null && asset.purchaseCurrency ? formatMinor(asset.purchaseCostMinor, asset.purchaseCurrency) : null,
          },
        });
      }
      matched.sort((a, b) => b.score - a.score);
      return {
        totalMatches: matched.length,
        assets: matched.slice(0, limit).map((m) => m.item),
      };
    }

    if (toolName === "search_projects") {
      const q = str(args.query);
      const status = str(args.status);
      const locationFilter = str(args.location);
      const ownerFilter = str(args.owner);
      const limit = clampLimit(args.limit);
      const tasksOn = hasFeature(modules, "projectTasks");

      const rows = await ctx.db
        .query("projects")
        .withIndex("by_company_and_archived", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500);

      const matched: Array<{ item: Record<string, unknown>; score: number }> = [];
      for (const p of rows) {
        if (!projectInScope(scope, p)) continue;
        if (status === "open") {
          if (!projectIsOpen(p.status)) continue;
        } else if (status && p.status !== status) {
          continue;
        }
        const owner = p.ownerUserId ? await ctx.db.get(p.ownerUserId) : null;
        const ownerName = owner && owner.tenantId === tenantId ? owner.displayName : "";
        if (ownerFilter && !matchAskField(ownerName, ownerFilter, "holder")) continue;

        const locs: string[] = [];
        for (const locId of p.locationIds) {
          const loc = await ctx.db.get(locId);
          if (loc && loc.tenantId === tenantId) locs.push(loc.name);
        }
        if (locationFilter && !matchAskField(locs.join(" "), locationFilter, "location")) continue;

        const score = matchAskField([p.name, p.code ?? "", p.description ?? "", p.costCenter ?? ""], q, "projects");
        if (!score) continue;

        let openTasks: number | null = null;
        if (tasksOn) {
          const tasks = await ctx.db.query("projectTasks").withIndex("by_project_and_sort", (qr) => qr.eq("projectId", p._id)).take(PROJECT_TASKS_MAX);
          openTasks = tasks.filter((t) => !t.done).length;
        }
        matched.push({
          score,
          item: {
            id: p._id,
            name: p.name,
            code: p.code ?? null,
            status: p.status,
            statusLabel: PROJECT_STATUS_LABELS[p.status],
            owner: ownerName || null,
            locations: locs,
            startDay: p.startDay ?? null,
            dueDay: p.dueDay ?? null,
            costCenter: p.costCenter ?? null,
            budget: p.budgetMinor != null && p.budgetCurrency ? formatMinor(p.budgetMinor, p.budgetCurrency) : null,
            openTasks,
          },
        });
      }
      matched.sort((a, b) => b.score - a.score);
      return { totalMatches: matched.length, projects: matched.slice(0, limit).map((m) => m.item) };
    }

    if (toolName === "get_project") {
      const p = await resolveProject(ctx, tenantId, {
        projectId: optStr(args.projectId),
        code: optStr(args.code),
        name: optStr(args.name),
      });
      if (!projectInScope(scope, p)) throw itamError("NOT_FOUND", "Project was not found.");
      const owner = p.ownerUserId ? await ctx.db.get(p.ownerUserId) : null;
      const locations = [];
      for (const locId of p.locationIds) {
        const loc = await ctx.db.get(locId);
        if (loc && loc.tenantId === tenantId) locations.push({ id: loc._id, name: loc.name, path: loc.path });
      }
      const tasks = hasFeature(modules, "projectTasks")
        ? (await ctx.db.query("projectTasks").withIndex("by_project_and_sort", (qr) => qr.eq("projectId", p._id)).take(PROJECT_TASKS_MAX)).map((t) => ({
            id: t._id,
            title: t.title,
            done: t.done,
            dueDay: t.dueDay ?? null,
            notes: t.notes ?? null,
          }))
        : [];
      const assetLinks = scopes.includes("assets.read")
        ? await ctx.db
            .query("projectLinks")
            .withIndex("by_project_and_kind", (qr) => qr.eq("projectId", p._id).eq("kind", "asset"))
            .take(100)
        : [];
      const assets = [];
      for (const link of assetLinks) {
        const a = await ctx.db.get(link.targetId as Id<"assets">);
        if (a && a.tenantId === tenantId && inScope(scope, a.locationId)) {
          assets.push({ id: a._id, assetTag: a.assetTag, name: a.name, status: a.status, role: link.assetRole ?? "other" });
        }
      }
      return {
        id: p._id,
        name: p.name,
        code: p.code ?? null,
        description: p.description ?? null,
        status: p.status,
        owner: owner && owner.tenantId === tenantId ? owner.displayName : null,
        startDay: p.startDay ?? null,
        dueDay: p.dueDay ?? null,
        costCenter: p.costCenter ?? null,
        budget: p.budgetMinor != null && p.budgetCurrency ? formatMinor(p.budgetMinor, p.budgetCurrency) : null,
        locations,
        tasks,
        assets,
      };
    }

    if (toolName === "search_stock") {
      const q = str(args.query);
      const locationFilter = str(args.location);
      const lowOnly = optBool(args.lowStockOnly) === true;
      const limit = clampLimit(args.limit);
      const rows = await ctx.db
        .query("stockItems")
        .withIndex("by_company_and_archived", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500);
      const matched: Array<{ item: Record<string, unknown>; score: number }> = [];
      for (const item of rows) {
        const balances = await ctx.db.query("stockBalances").withIndex("by_item", (qr) => qr.eq("stockItemId", item._id)).take(200);
        const byLocation: Array<{ locationId: Id<"locations">; location: string; quantity: number }> = [];
        for (const b of balances) {
          if (b.tenantId !== tenantId || !inScope(scope, b.locationId)) continue;
          const loc = await ctx.db.get(b.locationId);
          byLocation.push({ locationId: b.locationId, location: loc?.name ?? "Unknown", quantity: b.quantity });
        }
        if (!scope.all && byLocation.length === 0 && balances.length > 0) continue;
        if (locationFilter && !matchAskField(byLocation.map((b) => b.location).join(" "), locationFilter, "location")) continue;
        const onHand = byLocation.reduce((sum, b) => sum + b.quantity, 0);
        const reorderPoint = effectiveReorderPoint(item.reorderPoint, company.defaultReorderPoint);
        if (lowOnly && onHand > reorderPoint) continue;
        const cat = item.categoryId ? await ctx.db.get(item.categoryId) : null;
        const score = matchAskField([item.sku, item.name, item.description ?? "", cat?.name ?? ""], q, "stock");
        if (!score) continue;
        matched.push({
          score,
          item: {
            id: item._id,
            sku: item.sku,
            name: item.name,
            category: cat?.name ?? null,
            unit: item.unit,
            onHand,
            reorderPoint,
            lowStock: onHand <= reorderPoint,
            balances: byLocation,
          },
        });
      }
      matched.sort((a, b) => b.score - a.score);
      return { totalMatches: matched.length, stock: matched.slice(0, limit).map((m) => m.item) };
    }

    if (toolName === "list_repairs") {
      const status = str(args.status);
      const assetTag = str(args.assetTag);
      const q = str(args.query);
      const limit = clampLimit(args.limit);
      const rows = await ctx.db
        .query("maintenanceRecords")
        .withIndex("by_company_and_status", (qr) => qr.eq("tenantId", tenantId))
        .take(500);
      const matched: Array<{ item: Record<string, unknown>; score: number }> = [];
      for (const r of rows) {
        if (r.status === "cancelled") continue;
        if (status && r.status !== status) continue;
        const asset = await ctx.db.get(r.assetId);
        if (!asset || asset.tenantId !== tenantId || !inScope(scope, asset.locationId)) continue;
        if (assetTag && asset.assetTag.toLowerCase() !== assetTag.toLowerCase()) continue;
        const score = matchAskField([r.title, r.vendor ?? "", asset.assetTag, asset.name], q, "repairs");
        if (!score) continue;
        matched.push({
          score,
          item: {
            id: r._id,
            kind: r.kind,
            status: r.status,
            title: r.title,
            assetId: asset._id,
            assetTag: asset.assetTag,
            assetName: asset.name,
            vendor: r.vendor ?? null,
            openedAt: isoDay(r.openedAt),
            closedAt: isoDay(r.closedAt),
            cost: r.costMinor != null && r.currency ? formatMinor(r.costMinor, r.currency) : null,
          },
        });
      }
      matched.sort((a, b) => b.score - a.score);
      return { totalMatches: matched.length, repairs: matched.slice(0, limit).map((m) => m.item) };
    }

    if (toolName === "search_licenses") {
      if (!scope.all) throw itamError("FORBIDDEN", "License lookup requires company-wide access.");
      const q = str(args.query);
      const renewAfter = str(args.renewAfter);
      const renewBefore = str(args.renewBefore);
      const limit = clampLimit(args.limit);
      const rows = await ctx.db
        .query("softwareLicenses")
        .withIndex("by_company_and_archived", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500);
      const matched: Array<{ item: Record<string, unknown>; score: number }> = [];
      for (const r of rows) {
        if (renewAfter && (!r.renewalDay || r.renewalDay < renewAfter)) continue;
        if (renewBefore && (!r.renewalDay || r.renewalDay > renewBefore)) continue;
        const score = matchAskField([r.name, r.vendor ?? "", r.kind, r.notes ?? ""], q, "licenses");
        if (!score) continue;
        const used = await seatsUsed(ctx, r);
        const annual = r.costMinor != null && r.billing ? annualCostMinor(r.costMinor, r.billing) : null;
        matched.push({
          score,
          item: {
            id: r._id,
            name: r.name,
            vendor: r.vendor ?? null,
            kind: r.kind,
            seats: r.seats ?? null,
            seatsUsed: used,
            renewalDay: r.renewalDay ?? null,
            autoRenews: r.autoRenews,
            annualCost: annual != null && r.currency ? formatMinor(annual, r.currency) : null,
          },
        });
      }
      matched.sort((a, b) => b.score - a.score);
      return { totalMatches: matched.length, licenses: matched.slice(0, limit).map((m) => m.item) };
    }

    if (toolName === "search_contracts") {
      if (!scope.all) throw itamError("FORBIDDEN", "Contract lookup requires company-wide access.");
      const q = str(args.query);
      const stateFilter = str(args.state);
      const limit = clampLimit(args.limit);
      const today = new Date().toISOString().slice(0, 10);
      const rows = await ctx.db
        .query("contracts")
        .withIndex("by_company_and_archived", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500);
      const matched: Array<{ item: Record<string, unknown>; score: number }> = [];
      for (const r of rows) {
        const state = contractState(r, today);
        if (stateFilter && state !== stateFilter) continue;
        const score = matchAskField([r.name, r.vendor ?? "", r.kind, r.reference ?? "", r.notes ?? ""], q, "contracts");
        if (!score) continue;
        const covered = await contractAssetCount(ctx, r);
        const annual = r.costMinor != null && r.billing ? annualCostMinor(r.costMinor, r.billing) : null;
        matched.push({
          score,
          item: {
            id: r._id,
            name: r.name,
            vendor: r.vendor ?? null,
            kind: r.kind,
            reference: r.reference ?? null,
            state,
            endDay: r.endDay ?? null,
            decisionDay: r.endDay ? contractDecisionDay(r.endDay, r.noticeDays) : null,
            autoRenews: r.autoRenews,
            coveredAssets: covered,
            annualCost: annual != null && r.currency ? formatMinor(annual, r.currency) : null,
          },
        });
      }
      matched.sort((a, b) => b.score - a.score);
      return { totalMatches: matched.length, contracts: matched.slice(0, limit).map((m) => m.item) };
    }

    if (toolName === "list_loaners") {
      const statusFilter = str(args.status);
      const borrowerFilter = str(args.borrower);
      const limit = clampLimit(args.limit);
      const now = Date.now();
      const rows = await ctx.db
        .query("loans")
        .withIndex("by_company_and_status", (qr) => qr.eq("tenantId", tenantId))
        .take(500);
      const matched: Array<{ item: Record<string, unknown>; score: number }> = [];
      for (const loan of rows) {
        if (loan.status !== "checked_out" && loan.status !== "reserved") continue;
        const overdue = loanOverdue(loan, now);
        const effectiveStatus = overdue ? "overdue" : loan.status;
        if (statusFilter && effectiveStatus !== statusFilter) continue;
        const score = matchAskField(loan.borrowerName, borrowerFilter, "holder");
        if (!score) continue;
        const asset = await ctx.db.get(loan.assetId);
        if (!asset || asset.tenantId !== tenantId || !inScope(scope, asset.locationId)) continue;
        matched.push({
          score,
          item: {
            loanId: loan._id,
            assetId: asset._id,
            assetTag: asset.assetTag,
            assetName: asset.name,
            borrower: loan.borrowerName,
            status: effectiveStatus,
            startAt: isoDay(loan.startAt),
            dueAt: isoDay(loan.endAt),
            purpose: loan.purpose ?? null,
          },
        });
      }
      matched.sort((a, b) => b.score - a.score);
      return { totalMatches: matched.length, loaners: matched.slice(0, limit).map((m) => m.item) };
    }

    if (toolName === "list_vendors") {
      const q = str(args.query);
      const limit = clampLimit(args.limit);
      const rows = await ctx.db
        .query("vendors")
        .withIndex("by_company_and_archived", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500);
      const matched = rows
        .map((vRow) => ({
          vRow,
          score: matchAskField([vRow.name, ...(vRow.aliases ?? []), vRow.kind, vRow.contactName ?? ""], q, "vendors"),
        }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.vRow.name.localeCompare(b.vRow.name));
      return {
        totalMatches: matched.length,
        vendors: matched.slice(0, limit).map(({ vRow }) => ({
          id: vRow._id,
          name: vRow.name,
          kind: vRow.kind,
          aliases: vRow.aliases ?? [],
          supportEmail: vRow.supportEmail ?? null,
          supportPhone: vRow.supportPhone ?? null,
          rmaPortalUrl: vRow.rmaPortalUrl ?? null,
        })),
      };
    }

    if (toolName === "list_audit_campaigns") {
      if (!scope.all) throw itamError("FORBIDDEN", "Self-audit campaign lookup requires company-wide access.");
      const statusFilter = str(args.status);
      const limit = clampLimit(args.limit);
      const rows = await ctx.db
        .query("auditCampaigns")
        .withIndex("by_company_created", (qr) => qr.eq("tenantId", tenantId))
        .order("desc")
        .take(100);
      const filtered = rows.filter((c) => !statusFilter || c.status === statusFilter);
      const campaigns = [];
      for (const c of filtered.slice(0, limit)) {
        const items = await ctx.db
          .query("auditAttestations")
          .withIndex("by_campaign", (qr) => qr.eq("campaignId", c._id))
          .take(500);
        campaigns.push({
          id: c._id,
          name: c.name,
          status: c.status,
          dueDay: c.dueDay,
          scopeLabel: c.scopeLabel,
          ...summarizeAuditProgress(items),
        });
      }
      return { totalMatches: filtered.length, campaigns };
    }

    if (toolName === "list_ai_tools") {
      if (!scope.all) throw itamError("FORBIDDEN", "AI Governance Register requires company-wide access.");
      const q = str(args.query);
      const approval = str(args.approvalStatus);
      const risk = str(args.riskLevel);
      const limit = clampLimit(args.limit);
      const rows = await ctx.db
        .query("aiToolsRegistry")
        .withIndex("by_company_and_archived", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(300);
      const matched = rows
        .filter((t) => (!approval || t.approvalStatus === approval) && (!risk || t.riskLevel === risk))
        .map((t) => ({
          t,
          score: matchAskField([t.name, t.vendor ?? "", t.category, t.notes ?? ""], q, "ai_tools"),
        }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.t.userCount - a.t.userCount);
      return {
        totalMatches: matched.length,
        aiTools: matched.slice(0, limit).map(({ t }) => ({
          id: t._id,
          name: t.name,
          vendor: t.vendor ?? null,
          category: t.category,
          approvalStatus: t.approvalStatus,
          riskLevel: t.riskLevel,
          dataClassification: t.dataClassification,
          dpaVerified: t.dpaVerified,
          zeroRetentionVerified: t.zeroRetentionVerified,
          userCount: t.userCount,
        })),
      };
    }

    if (toolName === "stock_forecast_summary") {
      if (!scope.all) throw itamError("FORBIDDEN", "Stock demand forecasting requires company-wide access.");
      const q = str(args.query);
      const riskFilter = str(args.risk);
      const limit = clampLimit(args.limit);
      const snapshot = await buildStockForecastSnapshot(ctx, tenantId, Date.now());
      const filtered = snapshot.items.filter(
        (item) =>
          (!riskFilter || item.risk === riskFilter) &&
          (!q || matchAskField([item.sku, item.name, item.categoryName ?? "", item.lastVendorName ?? ""], q, "stock") > 0),
      );
      return {
        totalMatches: filtered.length,
        counts: snapshot.counts,
        items: filtered.slice(0, limit).map((item) => ({
          id: item.stockItemId,
          sku: item.sku,
          name: item.name,
          onHand: item.onHand,
          dailyBurnRate: item.dailyBurnRate,
          daysOfCover: item.daysOfCover,
          projectedStockoutDay: item.projectedStockoutDay,
          suggestedReorderPoint: item.suggestedReorderPoint,
          suggestedOrderQty: item.suggestedOrderQty,
          risk: item.risk,
        })),
      };
    }

    throw itamError("NOT_FOUND", `Unhandled read tool: ${toolName}`);
  },
});

/* --------------------------------- writes --------------------------------- */

const TOOL_PERMISSION: Record<string, Permission> = {
  create_asset: "assets.write",
  update_asset: "assets.write",
  assign_asset: "assets.assign",
  return_asset: "assets.assign",
  create_project: "projects.write",
  update_project: "projects.write",
  add_project_task: "projects.write",
  complete_project_task: "projects.write",
  link_asset_to_project: "projects.write",
  move_stock: "inventory.write",
  open_repair: "assets.write",
  close_repair: "assets.write",
  create_contract: "assets.write",
};

export const callWrite = internalMutation({
  args: {
    keyId: v.optional(v.id("apiKeys")),
    tokenId: v.optional(v.id("mcpOAuthTokens")),
    tool: v.string(),
    args: v.any(),
  },
  handler: async (ctx, { keyId, tokenId, tool: toolName, args: rawArgs }): Promise<unknown> => {
    const def = mcpToolByName(toolName);
    if (!def || def.kind !== "write") throw itamError("NOT_FOUND", `Unknown write tool: ${toolName}`);
    let tenantId: Id<"tenants">;
    let user: Doc<"users"> | null;
    let allowedScopes: string[];
    let requireAdmin: boolean;
    if (keyId) {
      const key = await ctx.db.get(keyId);
      if (!key || key.revokedAt) throw itamError("UNAUTHENTICATED", "Invalid API key.");
      tenantId = key.tenantId;
      user = await ctx.db.get(key.createdByUserId);
      allowedScopes = key.scopes;
      requireAdmin = true;
    } else if (tokenId) {
      const token = await ctx.db.get(tokenId);
      if (!token || token.revokedAt || token.accessExpiresAt <= Date.now()) {
        throw itamError("UNAUTHENTICATED", "Access token is invalid or expired.");
      }
      tenantId = token.tenantId;
      user = await ctx.db.get(token.userId);
      allowedScopes = token.scopes;
      requireAdmin = false;
    } else {
      throw itamError("UNAUTHENTICATED", "Authentication is required.");
    }
    if (def.scope && !allowedScopes.includes(def.scope)) {
      throw itamError("FORBIDDEN", `This token lacks the "${def.scope}" scope required for ${toolName}.`);
    }
    const company = await ctx.db.get(tenantId);
    if (!company || company.status !== "active") throw itamError("FORBIDDEN", "This company is suspended.");
    const modules = await loadModules(ctx, tenantId);
    if (!hasFeature(modules, "api")) throw itamError("FORBIDDEN", "The API module is turned off.");
    if (def.feature && !hasFeature(modules, def.feature)) {
      throw itamError("FORBIDDEN", `The "${def.feature}" module is turned off for this company.`);
    }
    if (!user || user.tenantId !== tenantId || user.isArchived || !user.accountEnabled) {
      throw itamError("FORBIDDEN", "User account no longer has access.");
    }
    if (await passwordChangeRequired(ctx, user)) {
      throw itamError("PASSWORD_CHANGE_REQUIRED", "Choose a new password before continuing.");
    }
    const { permissions } = await grantsForUser(ctx, user);
    const needed = TOOL_PERMISSION[toolName] ?? "admin.access";
    if ((requireAdmin && !permissions.includes("admin.access")) || !permissions.includes(needed)) {
      throw itamError("FORBIDDEN", "You do not have permission for this action.");
    }
    const scope: LocationScope = requireAdmin
      ? { all: true }
      : await loadLocationScope(ctx, { user, permissions });

    const actor = { company, user, scope, via: "api" as const };
    const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};

    if (toolName === "create_asset") {
      const serials = Array.isArray(args.serials)
        ? args.serials.filter((s): s is string => typeof s === "string").map((serialRaw, i) => ({ serialRaw, isPrimary: i === 0 }))
        : [];
      const costMinor = optNum(args.purchaseCostMinor);
      const created = await createAssetAs(ctx, actor, {
        assetTag: str(args.assetTag),
        categoryId: await resolveCategory(ctx, tenantId, args),
        name: str(args.name),
        make: optStr(args.make),
        model: optStr(args.model),
        condition: (optStr(args.condition) ?? "good") as CreateAssetArgs["condition"],
        status: (optStr(args.status) ?? "in_stock") as CreateAssetArgs["status"],
        locationId: await resolveLocation(ctx, tenantId, optStr(args.locationId) ?? optStr(args.location)),
        purchaseDate: isoToMs(args.purchaseDate, "purchaseDate"),
        ...(costMinor !== undefined ? { purchaseCostMinor: costMinor, purchaseCurrency: optStr(args.purchaseCurrency) } : {}),
        vendor: optStr(args.vendor),
        costCenter: optStr(args.costCenter),
        warrantyExpiresAt: isoToMs(args.warrantyExpires, "warrantyExpires"),
        notes: optStr(args.notes),
        serials,
        customFields: [],
      });
      const saved = (await ctx.db.get(created.assetId))!;
      return { assetId: saved._id, assetTag: saved.assetTag, name: saved.name, status: saved.status };
    }

    if (toolName === "update_asset") {
      const asset = await resolveAsset(ctx, tenantId, args);
      const currentSerials = await ctx.db.query("assetSerials").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(20);
      const has = (field: string) => Object.prototype.hasOwnProperty.call(args, field);
      const costMinor = optNum(args.purchaseCostMinor);
      await updateAssetAs(ctx, actor, {
        assetId: asset._id,
        assetTag: optStr(args.newAssetTag) ?? asset.assetTag,
        categoryId: has("category") || has("categoryId") ? await resolveCategory(ctx, tenantId, args) : asset.categoryId,
        name: optStr(args.name) ?? asset.name,
        make: has("make") ? optStr(args.make) : asset.make,
        model: has("model") ? optStr(args.model) : asset.model,
        condition: (optStr(args.condition) ?? asset.condition) as UpdateAssetArgs["condition"],
        status: (optStr(args.status) ?? asset.status) as UpdateAssetArgs["status"],
        locationId:
          has("location") || has("locationId")
            ? await resolveLocation(ctx, tenantId, optStr(args.locationId) ?? optStr(args.location))
            : asset.locationId,
        purchaseDate: has("purchaseDate") ? isoToMs(args.purchaseDate, "purchaseDate") : asset.purchaseDate,
        ...(has("purchaseCostMinor")
          ? { purchaseCostMinor: costMinor, purchaseCurrency: optStr(args.purchaseCurrency) }
          : { purchaseCostMinor: asset.purchaseCostMinor, purchaseCurrency: asset.purchaseCurrency }),
        vendor: has("vendor") ? optStr(args.vendor) : asset.vendor,
        ...(has("costCenter") ? { costCenter: optStr(args.costCenter) ?? null } : {}),
        warrantyExpiresAt: has("warrantyExpires") ? isoToMs(args.warrantyExpires, "warrantyExpires") : asset.warrantyExpiresAt,
        notes: has("notes") ? optStr(args.notes) : asset.notes,
        serials: currentSerials.map((s) => ({ serialRaw: s.serialRaw, isPrimary: s.isPrimary })),
        customFields: asset.customFields,
      });
      const updated = (await ctx.db.get(asset._id))!;
      return { assetId: updated._id, assetTag: updated.assetTag, name: updated.name, status: updated.status };
    }

    if (toolName === "assign_asset") {
      const asset = await resolveAsset(ctx, tenantId, args);
      if (!inScope(scope, asset.locationId)) throw itamError("NOT_FOUND", "Asset was not found.");
      const locationRef = optStr(args.assigneeLocation);
      if (locationRef) {
        if (asset.isArchived) throw itamError("BAD_REQUEST", "Archived assets cannot be assigned.");
        if (asset.status === "retired" || asset.status === "lost" || asset.status === "in_repair") {
          throw itamError("BAD_REQUEST", `Assets marked ${asset.status.replace("_", " ")} cannot be assigned.`);
        }
        if (asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
          throw itamError("BAD_REQUEST", "Return the asset before assigning it again.");
        }
        if (asset.scheduledCheckoutId) {
          throw itamError("BAD_REQUEST", "This asset is held for a scheduled checkout. Cancel or hand over that checkout first.");
        }
        const locId = (await resolveLocation(ctx, tenantId, locationRef, true))!;
        if (!inScope(scope, locId)) throw itamError("FORBIDDEN", "Choose a location you can work in.");
        const loc = (await ctx.db.get(locId))!;
        if (loc.isArchived) throw itamError("BAD_REQUEST", "That location is archived.");
        const now = Date.now();
        const assignmentId = await ctx.db.insert("custodyAssignments", {
          tenantId,
          assetId: asset._id,
          assigneeLocationId: locId,
          assignedByUserId: user._id,
          status: "active",
          assignedAt: now,
          suggestedFromIntune: false,
          acknowledgedAt: now,
          locationId: locId,
          ...(optStr(args.notes) ? { notes: optStr(args.notes)!.slice(0, 400) } : {}),
        });
        await ctx.db.patch(asset._id, { assigneeLocationId: locId, locationId: locId, status: "assigned", updatedAt: now });
        if (asset.locationId !== locId) {
          await ctx.db.insert("assetTransfers", {
            tenantId,
            assetId: asset._id,
            toLocationId: locId,
            actorUserId: user._id,
            createdAt: now,
            ...(asset.locationId ? { fromLocationId: asset.locationId } : {}),
            note: "Assigned to this location",
          });
        }
        await writeAudit(ctx, {
          tenantId,
          actorUserId: user._id,
          action: "custody.assigned",
          entityTable: "assets",
          entityId: asset._id,
          afterJson: JSON.stringify({ status: "assigned", assigneeLocationId: locId, assignmentId, via: "mcp" }),
        });
        return { assignmentId, assetTag: asset.assetTag, assignedTo: loc.name, kind: "location" };
      }

      const person = await resolvePerson(ctx, tenantId, {
        userId: optStr(args.assigneeUserId),
        personId: optStr(args.assigneePersonId),
        query: optStr(args.assignee),
      });
      const assignAccess = { company, user, permissions, roles: [], scope } as unknown as Parameters<typeof assignAsset>[1];
      const result = await assignAsset(
        ctx,
        assignAccess,
        {
          assetId: asset._id,
          ...(person.userId ? { assigneeId: person.userId } : {}),
          ...(person.personId ? { assigneePersonId: person.personId } : {}),
          ...(optStr(args.notes) ? { notes: optStr(args.notes) } : {}),
        },
        { inCart: false, requestReceipt: false },
      );
      return { assignmentId: result.assignmentId, assetTag: asset.assetTag, assignedTo: person.label };
    }

    if (toolName === "return_asset") {
      const asset = await resolveAsset(ctx, tenantId, args);
      if (!inScope(scope, asset.locationId)) throw itamError("NOT_FOUND", "Asset was not found.");
      const active = await ctx.db
        .query("custodyAssignments")
        .withIndex("by_company_asset_status", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id).eq("status", "active"))
        .first();
      if (!active) throw itamError("BAD_REQUEST", "This asset has no active assignment.");
      const locId = await resolveLocation(ctx, tenantId, optStr(args.location));
      if (locId && !inScope(scope, locId)) {
        throw itamError("FORBIDDEN", "Destination location is outside the locations you can work in.");
      }
      const cond = optStr(args.returnCondition) as AssetCondition | undefined;
      const now = Date.now();
      await ctx.db.patch(active._id, {
        status: "returned",
        returnedAt: now,
        ...(cond ? { returnCondition: cond } : {}),
        ...(optStr(args.notes) ? { notes: optStr(args.notes)!.slice(0, 400) } : {}),
        ...(locId ? { locationId: locId } : {}),
      });
      const pendingAcks = await ctx.db
        .query("acknowledgments")
        .withIndex("by_assignment", (q) => q.eq("custodyAssignmentId", active._id))
        .take(20);
      for (const ack of pendingAcks) {
        if (ack.status === "pending") await ctx.db.patch(ack._id, { status: "expired" });
      }
      await ctx.db.patch(asset._id, {
        assigneeId: undefined,
        assigneePersonId: undefined,
        assigneeLocationId: undefined,
        status: "in_stock",
        updatedAt: now,
        ...(cond ? { condition: cond } : {}),
        ...(locId ? { locationId: locId } : {}),
      });
      if (locId && asset.locationId !== locId) {
        await ctx.db.insert("assetTransfers", {
          tenantId,
          assetId: asset._id,
          toLocationId: locId,
          actorUserId: user._id,
          createdAt: now,
          ...(asset.locationId ? { fromLocationId: asset.locationId } : {}),
          note: "Returned with the asset",
        });
      }
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "custody.returned",
        entityTable: "assets",
        entityId: asset._id,
        afterJson: JSON.stringify({ status: "in_stock", assignmentId: active._id, via: "mcp" }),
      });
      return { assignmentId: active._id, assetTag: asset.assetTag, status: "in_stock" };
    }

    if (toolName === "create_project") {
      const name = str(args.name).slice(0, PROJECT_NAME_MAX);
      if (!name) throw itamError("BAD_REQUEST", "Project name is required.");
      const rawCode = optStr(args.code);
      const code = rawCode ? normalizeProjectCode(rawCode) : undefined;
      if (code) {
        const codeErr = projectCodeError(code);
        if (codeErr) throw itamError("BAD_REQUEST", codeErr);
        const dup = await ctx.db.query("projects").withIndex("by_company_and_code", (q) => q.eq("tenantId", tenantId).eq("code", code)).first();
        if (dup && !dup.isArchived) throw itamError("BAD_REQUEST", `Project code ${code} is already in use.`);
      }
      const status = (optStr(args.status) ?? "planned") as ProjectStatus;
      if (!(PROJECT_STATUSES as readonly string[]).includes(status)) throw itamError("BAD_REQUEST", "Invalid project status.");
      const startDay = optStr(args.startDay);
      const dueDay = optStr(args.dueDay);
      if (startDay && !isDay(startDay)) throw itamError("BAD_REQUEST", "startDay must be YYYY-MM-DD.");
      if (dueDay && !isDay(dueDay)) throw itamError("BAD_REQUEST", "dueDay must be YYYY-MM-DD.");
      const budgetMinor = optNum(args.budgetMinor);
      const budgetCurrency = optStr(args.budgetCurrency)?.toUpperCase();
      const moneyErr = validateMoney(budgetMinor, budgetCurrency);
      if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);

      const locationIds: Id<"locations">[] = [];
      if (Array.isArray(args.locations)) {
        for (const locRef of args.locations) {
          if (typeof locRef === "string" && locRef.trim()) {
            const locId = await resolveLocation(ctx, tenantId, locRef, true);
            if (locId && !locationIds.includes(locId)) {
              if (!inScope(scope, locId)) throw itamError("FORBIDDEN", "Choose locations you can work in.");
              locationIds.push(locId);
            }
          }
        }
      }
      if (!scope.all && !locationIds.some((id) => scope.ids.has(id))) {
        throw itamError("FORBIDDEN", "Add at least one of your locations to the project.");
      }
      let ownerUserId: Id<"users"> | undefined;
      if (optStr(args.owner)) {
        const owner = await resolvePerson(ctx, tenantId, { query: optStr(args.owner) });
        if (!owner.userId) throw itamError("BAD_REQUEST", "Project owner must be a Nidus user account.");
        ownerUserId = owner.userId;
      }
      const description = optStr(args.description)?.slice(0, PROJECT_DESCRIPTION_MAX);
      const costCenter = optStr(args.costCenter) ? (normalizeCostCenter(optStr(args.costCenter)!) ?? undefined) : undefined;
      const now = Date.now();
      const projectId = await ctx.db.insert("projects", {
        tenantId,
        name,
        ...(code ? { code } : {}),
        ...(description ? { description } : {}),
        status,
        ...(ownerUserId ? { ownerUserId } : {}),
        members: [],
        ...(startDay ? { startDay } : {}),
        ...(dueDay ? { dueDay } : {}),
        ...(status === "done" ? { completedAt: now } : {}),
        ...(costCenter ? { costCenter } : {}),
        locationIds,
        ...(budgetMinor !== undefined ? { budgetMinor, budgetCurrency } : {}),
        searchText: projectSearchText({ name, code, description, costCenter }),
        isArchived: false,
        createdByUserId: user._id,
        createdAt: now,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "projects.created",
        entityTable: "projects",
        entityId: projectId,
        afterJson: JSON.stringify({ name, code: code ?? null, status, via: "mcp" }),
      });
      return { projectId, name, code: code ?? null, status };
    }

    if (toolName === "update_project") {
      const p = await resolveProject(ctx, tenantId, {
        projectId: optStr(args.projectId),
        code: optStr(args.code),
        name: optStr(args.projectName),
      });
      if (!projectInScope(scope, p)) throw itamError("NOT_FOUND", "Project was not found.");
      const name = optStr(args.name)?.slice(0, PROJECT_NAME_MAX) ?? p.name;
      const description = args.description !== undefined ? optStr(args.description)?.slice(0, PROJECT_DESCRIPTION_MAX) : p.description;
      const status = (optStr(args.status) ?? p.status) as ProjectStatus;
      if (!(PROJECT_STATUSES as readonly string[]).includes(status)) throw itamError("BAD_REQUEST", "Invalid project status.");
      const startDay = args.startDay !== undefined ? optStr(args.startDay) : p.startDay;
      const dueDay = args.dueDay !== undefined ? optStr(args.dueDay) : p.dueDay;
      if (startDay && !isDay(startDay)) throw itamError("BAD_REQUEST", "startDay must be YYYY-MM-DD.");
      if (dueDay && !isDay(dueDay)) throw itamError("BAD_REQUEST", "dueDay must be YYYY-MM-DD.");
      const costCenter =
        args.costCenter !== undefined
          ? optStr(args.costCenter)
            ? (normalizeCostCenter(optStr(args.costCenter)!) ?? undefined)
            : undefined
          : p.costCenter;
      const budgetMinor = args.budgetMinor !== undefined ? optNum(args.budgetMinor) : p.budgetMinor;
      const budgetCurrency = args.budgetCurrency !== undefined ? optStr(args.budgetCurrency)?.toUpperCase() : p.budgetCurrency;
      const moneyErr = validateMoney(budgetMinor, budgetCurrency);
      if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);
      const now = Date.now();
      await ctx.db.patch(p._id, {
        name,
        description,
        status,
        startDay,
        dueDay,
        costCenter,
        budgetMinor,
        budgetCurrency,
        ...(status === "done" && !p.completedAt ? { completedAt: now } : {}),
        searchText: projectSearchText({ name, code: p.code, description, costCenter }),
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "projects.updated",
        entityTable: "projects",
        entityId: p._id,
        afterJson: JSON.stringify({ name, status, via: "mcp" }),
      });
      return { projectId: p._id, name, status };
    }

    if (toolName === "add_project_task") {
      const p = await resolveProject(ctx, tenantId, { projectId: optStr(args.projectId), name: optStr(args.project) });
      if (!projectInScope(scope, p)) throw itamError("NOT_FOUND", "Project was not found.");
      const title = str(args.title).slice(0, TASK_TITLE_MAX);
      if (!title) throw itamError("BAD_REQUEST", "Task title is required.");
      const dueDay = optStr(args.dueDay);
      if (dueDay && !isDay(dueDay)) throw itamError("BAD_REQUEST", "dueDay must be YYYY-MM-DD.");
      const existing = await ctx.db.query("projectTasks").withIndex("by_project_and_sort", (q) => q.eq("projectId", p._id)).take(PROJECT_TASKS_MAX);
      if (existing.length >= PROJECT_TASKS_MAX) throw itamError("BAD_REQUEST", "This project already has the maximum number of tasks.");
      let assignee: { userId?: Id<"users">; personId?: Id<"directoryPeople"> } = {};
      if (optStr(args.assignee)) assignee = await resolvePerson(ctx, tenantId, { query: optStr(args.assignee) });
      const now = Date.now();
      const sortKey = (existing[existing.length - 1]?.sortKey ?? 0) + 100;
      const taskId = await ctx.db.insert("projectTasks", {
        tenantId,
        projectId: p._id,
        title,
        ...(optStr(args.notes) ? { notes: optStr(args.notes)!.slice(0, NOTES_MAX) } : {}),
        ...(assignee.userId ? { assigneeUserId: assignee.userId } : {}),
        ...(assignee.personId ? { assigneePersonId: assignee.personId } : {}),
        ...(dueDay ? { dueDay } : {}),
        done: false,
        sortKey,
        createdByUserId: user._id,
        createdAt: now,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "projects.task_added",
        entityTable: "projects",
        entityId: p._id,
        afterJson: JSON.stringify({ taskId, title, via: "mcp" }),
      });
      return { taskId, projectId: p._id, projectName: p.name, title, done: false };
    }

    if (toolName === "complete_project_task") {
      const taskId = ctx.db.normalizeId("projectTasks", str(args.taskId));
      const task = taskId ? await ctx.db.get(taskId) : null;
      if (!task || task.tenantId !== tenantId) throw itamError("NOT_FOUND", "Task was not found.");
      const project = await ctx.db.get(task.projectId);
      if (!project || project.tenantId !== tenantId || !projectInScope(scope, project)) {
        throw itamError("NOT_FOUND", "Task was not found.");
      }
      const done = optBool(args.done) ?? true;
      const now = Date.now();
      await ctx.db.patch(task._id, {
        done,
        doneAt: done ? now : undefined,
        doneByUserId: done ? user._id : undefined,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "projects.task_updated",
        entityTable: "projects",
        entityId: task.projectId,
        afterJson: JSON.stringify({ taskId: task._id, done, via: "mcp" }),
      });
      return { taskId: task._id, title: task.title, done };
    }

    if (toolName === "link_asset_to_project") {
      const p = await resolveProject(ctx, tenantId, { projectId: optStr(args.projectId), name: optStr(args.project) });
      if (!projectInScope(scope, p)) throw itamError("NOT_FOUND", "Project was not found.");
      const asset = await resolveAsset(ctx, tenantId, args);
      if (!inScope(scope, asset.locationId)) throw itamError("NOT_FOUND", "Asset was not found.");
      const role = (optStr(args.role) ?? "deployed") as ProjectAssetRole;
      const existing = await ctx.db
        .query("projectLinks")
        .withIndex("by_project_kind_target", (q) => q.eq("projectId", p._id).eq("kind", "asset").eq("targetId", asset._id))
        .first();
      if (existing) return { linkId: existing._id, projectId: p._id, assetTag: asset.assetTag, alreadyLinked: true };
      const linkId = await ctx.db.insert("projectLinks", {
        tenantId,
        projectId: p._id,
        kind: "asset",
        targetId: asset._id,
        assetRole: role,
        ...(optStr(args.note) ? { note: optStr(args.note)!.slice(0, 200) } : {}),
        createdByUserId: user._id,
        createdAt: Date.now(),
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "projects.link_added",
        entityTable: "projects",
        entityId: p._id,
        afterJson: JSON.stringify({ linkId, assetId: asset._id, assetTag: asset.assetTag, role, via: "mcp" }),
      });
      return { linkId, projectId: p._id, projectName: p.name, assetTag: asset.assetTag, role };
    }

    if (toolName === "move_stock") {
      const item = await resolveStockItem(ctx, tenantId, args);
      const movementType = str(args.movementType) as StockMovementType;
      const quantity = optNum(args.quantity);
      if (quantity === undefined) throw itamError("BAD_REQUEST", "quantity is required.");
      const fromLocationId = await resolveLocation(ctx, tenantId, optStr(args.fromLocation));
      const toLocationId = await resolveLocation(ctx, tenantId, optStr(args.toLocation));
      let recipient: { userId?: Id<"users">; personId?: Id<"directoryPeople"> } = {};
      if (optStr(args.recipient)) recipient = await resolvePerson(ctx, tenantId, { query: optStr(args.recipient) });
      let projectId: Id<"projects"> | undefined;
      if (optStr(args.project) && hasFeature(modules, "projects")) {
        projectId = (await resolveProject(ctx, tenantId, { name: optStr(args.project) }))._id;
      }
      const res = await applyStockMovement(ctx, {
        tenantId,
        actorUserId: user._id,
        stockItemId: item._id,
        movementType,
        quantity,
        fromLocationId,
        toLocationId,
        recipientUserId: recipient.userId,
        recipientPersonId: recipient.personId,
        projectId,
        reason: optStr(args.reason),
        idempotencyKey: optStr(args.idempotencyKey),
        ...(scope.all ? {} : { scope }),
      });
      return { movementId: res.movementId, sku: item.sku, name: item.name, movementType, quantity };
    }

    if (toolName === "open_repair") {
      const asset = await resolveAsset(ctx, tenantId, args);
      if (asset.isArchived || !inScope(scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Asset was not found.");
      }
      const title = str(args.title).slice(0, 160);
      if (!title) throw itamError("BAD_REQUEST", "Repair title is required.");
      if (asset.status === "retired") throw itamError("BAD_REQUEST", "This asset is retired.");
      const kind = (optStr(args.kind) ?? "repair") as Doc<"maintenanceRecords">["kind"];
      const markInRepair = optBool(args.markInRepair) === true;
      let previousStatus: AssetStatus | undefined;
      if (markInRepair) {
        if (asset.status === "assigned" || asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
          throw itamError("BAD_REQUEST", "Return the asset before marking it in repair, or pass markInRepair=false.");
        }
        if (asset.status !== "in_repair") previousStatus = asset.status;
      }
      const now = Date.now();
      const recordId = await ctx.db.insert("maintenanceRecords", {
        tenantId,
        assetId: asset._id,
        kind,
        status: "open",
        title,
        ...(optStr(args.vendor) ? { vendor: optStr(args.vendor)!.slice(0, 120) } : {}),
        ...(optStr(args.reference) ? { reference: optStr(args.reference)!.slice(0, 120) } : {}),
        ...(previousStatus ? { previousStatus } : {}),
        openedAt: now,
        openedByUserId: user._id,
      });
      if (previousStatus) await ctx.db.patch(asset._id, { status: "in_repair", updatedAt: now });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "maintenance.opened",
        entityTable: "assets",
        entityId: asset._id,
        afterJson: JSON.stringify({ recordId, kind, title, via: "mcp" }),
      });
      return { recordId, assetTag: asset.assetTag, status: "open", title };
    }

    if (toolName === "close_repair") {
      const recordId = ctx.db.normalizeId("maintenanceRecords", str(args.recordId));
      const record = recordId ? await ctx.db.get(recordId) : null;
      if (!record || record.tenantId !== tenantId) throw itamError("NOT_FOUND", "Maintenance record was not found.");
      if (record.status !== "open") throw itamError("BAD_REQUEST", "This record is already closed.");
      const outcome = str(args.outcome);
      if (outcome !== "done" && outcome !== "cancelled") throw itamError("BAD_REQUEST", "outcome must be done or cancelled.");
      const costMinor = optNum(args.costMinor);
      const currency = optStr(args.currency)?.toUpperCase();
      const moneyErr = validateMoney(costMinor, currency);
      if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);
      const asset = await ctx.db.get(record.assetId);
      if (!asset || asset.tenantId !== tenantId || !inScope(scope, asset.locationId)) {
        throw itamError("NOT_FOUND", "Maintenance record was not found.");
      }
      const now = Date.now();
      await ctx.db.patch(record._id, {
        status: outcome,
        ...(optStr(args.resolution) ? { resolution: optStr(args.resolution)!.slice(0, NOTES_MAX) } : {}),
        ...(costMinor !== undefined ? { costMinor, currency } : {}),
        closedAt: now,
        closedByUserId: user._id,
      });
      if (record.previousStatus && asset && asset.status === "in_repair") {
        await ctx.db.patch(asset._id, { status: record.previousStatus as AssetStatus, updatedAt: now });
      }
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: `maintenance.${outcome}`,
        entityTable: "assets",
        entityId: record.assetId,
        afterJson: JSON.stringify({ recordId: record._id, outcome, via: "mcp" }),
      });
      return { recordId: record._id, status: outcome };
    }

    if (toolName === "create_contract") {
      if (!scope.all) throw itamError("FORBIDDEN", "Creating contracts requires access to all locations.");
      const name = str(args.name).slice(0, LICENSE_NAME_MAX);
      if (!name) throw itamError("BAD_REQUEST", "Contract name is required.");
      const kind = str(args.kind) as Doc<"contracts">["kind"];
      if (!["support", "maintenance", "lease", "warranty", "service", "other"].includes(kind)) {
        throw itamError("BAD_REQUEST", "Invalid contract kind.");
      }
      const startDay = optStr(args.startDay);
      const endDay = optStr(args.endDay);
      if (startDay && !isDay(startDay)) throw itamError("BAD_REQUEST", "startDay must be YYYY-MM-DD.");
      if (endDay && !isDay(endDay)) throw itamError("BAD_REQUEST", "endDay must be YYYY-MM-DD.");
      const noticeDays = optNum(args.noticeDays);
      if (noticeDays !== undefined && (noticeDays < 0 || noticeDays > CONTRACT_NOTICE_MAX_DAYS)) {
        throw itamError("BAD_REQUEST", `noticeDays must be between 0 and ${CONTRACT_NOTICE_MAX_DAYS}.`);
      }
      const costMinor = optNum(args.costMinor);
      const currency = optStr(args.currency)?.toUpperCase();
      const moneyErr = validateMoney(costMinor, currency);
      if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);
      const billing = optStr(args.billing) as Doc<"contracts">["billing"] | undefined;
      const now = Date.now();
      const contractId = await ctx.db.insert("contracts", {
        tenantId,
        name,
        ...(optStr(args.vendor) ? { vendor: optStr(args.vendor)!.slice(0, 120) } : {}),
        kind,
        ...(optStr(args.reference) ? { reference: optStr(args.reference)!.slice(0, 120) } : {}),
        ...(startDay ? { startDay } : {}),
        ...(endDay ? { endDay } : {}),
        ...(noticeDays !== undefined ? { noticeDays: Math.floor(noticeDays) } : {}),
        autoRenews: optBool(args.autoRenews) ?? false,
        ...(costMinor !== undefined ? { costMinor, currency } : {}),
        ...(billing ? { billing } : {}),
        ...(optStr(args.notes) ? { notes: optStr(args.notes)!.slice(0, NOTES_MAX) } : {}),
        assetCount: 0,
        isArchived: false,
        createdAt: now,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: user._id,
        action: "contract.created",
        entityTable: "contracts",
        entityId: contractId,
        afterJson: JSON.stringify({ name, kind, via: "mcp" }),
      });
      return { contractId, name, kind };
    }

    throw itamError("NOT_FOUND", `Unhandled write tool: ${toolName}`);
  },
});
