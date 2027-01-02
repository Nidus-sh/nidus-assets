/**
 * GUS read tools, dry-run write previewer, and approval-gated action executor.
 *
 * Read tools (`runRead`) execute strictly under the signed-in user's live
 * permissions, enabled company modules, and location scope. Write tools NEVER
 * execute during a chat turn: `previewWrite` validates everything and builds a
 * before/after preview, `createPlan` persists it as `pending`, and ONLY an
 * explicit user click calling `approvePlan` re-verifies every check and applies
 * the selected actions atomically with full audit logging.
 */

import {
  ASSET_CONDITIONS,
  ASSET_STATUSES,
  CONTRACT_KINDS,
  CONTRACT_NOTICE_MAX_DAYS,
  GUS_MAX_PROPOSED_ACTIONS,
  GUS_PLAN_TTL_MS,
  LICENSE_BILLING,
  LICENSE_KINDS,
  LICENSE_NAME_MAX,
  LICENSE_SEATS_MAX,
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
  formatGusDiffValue,
  formatMinor,
  gusToolByName,
  isDay,
  isGusWriteTool,
  loanOverdue,
  normalizeCostCenter,
  normalizeProjectCode,
  projectCodeError,
  projectIsOpen,
  validateMoney,
  type AssetCondition,
  type AssetStatus,
  type GusActionOutcome,
  type GusFieldDiff,
  type GusPlanStatus,
  type GusPlanSummary,
  type GusProposedAction,
  type GusWriteToolName,
  type ProjectAssetRole,
  type ProjectStatus,
  type StockMovementType,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { createAssetAs, updateAssetAs, type CreateAssetArgs, type UpdateAssetArgs } from "./assets";
import { assignAsset } from "./custody";
import { aiSettingsRow } from "./lib/aiConfig";
import { findAssetByTag } from "./lib/assetTags";
import { holderLabel } from "./lib/assignees";
import { matchAskField } from "./lib/askMatch";
import { writeAudit } from "./lib/audit";
import { contractAssetCount, seatsUsed } from "./lib/childCounts";
import { mutation } from "./lib/costMutations";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules } from "./lib/features";
import { refreshPage } from "./lib/fiscal";
import { inScope, requireAnyScoped, type LocationScope } from "./lib/locationScope";
import { projectInScope, projectSearchText } from "./lib/projects";
import { applyStockMovement } from "./stock";
import { buildStockForecastSnapshot } from "./stockForecast";
import { summarizeAuditProgress } from "@itam/shared";

type Reader = QueryCtx | MutationCtx;

const MAX_SCAN = 1000;
const binding = { tenantId: v.id("tenants"), userId: v.id("users"), version: v.number() };

const stagedRefValidator = v.object({
  tool: v.string(),
  assetId: v.optional(v.string()),
  assetTag: v.optional(v.string()),
  projectId: v.optional(v.string()),
  projectName: v.optional(v.string()),
});
type StagedRef = {
  tool: string;
  assetId?: string;
  assetTag?: string;
  projectId?: string;
  projectName?: string;
};

const accessFor = (ctx: Reader) => requireAnyScoped(ctx, ["assets.read", "inventory.read", "projects.read"]);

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
  if (!isDay(text)) throw itamError("BAD_REQUEST", `${label} must be YYYY-MM-DD.`);
  const ms = Date.parse(`${text}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) throw itamError("BAD_REQUEST", `${label} must be a valid YYYY-MM-DD date.`);
  return ms;
}
function moneyText(minor?: number | null, currency?: string | null): string | null {
  if (minor == null || !currency) return null;
  return formatMinor(minor, currency);
}
function pushDiff(diffs: GusFieldDiff[], field: string, before: unknown, after: unknown) {
  const b = formatGusDiffValue(before);
  const a = formatGusDiffValue(after);
  if (b !== a) diffs.push({ field, before: b, after: a });
}

type AmbiguityError = { ambiguous: true; message: string; candidates: string[] };
function isAmbiguityError(value: unknown): value is AmbiguityError {
  return Boolean(value && typeof value === "object" && (value as AmbiguityError).ambiguous === true);
}

/* --------------------------------- resolvers --------------------------------- */

async function resolveCategoryDoc(ctx: Reader, tenantId: Id<"tenants">, ref: string, wantKind: "asset" | "stock" = "asset") {
  const direct = ctx.db.normalizeId("categories", ref);
  if (direct) {
    const row = await ctx.db.get(direct);
    if (row && row.tenantId === tenantId && !row.isArchived) return row;
    throw itamError("BAD_REQUEST", "That category was not found.");
  }
  const rows = await ctx.db
    .query("categories")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  const eligible = rows.filter((c) => (wantKind === "stock" ? c.kind !== "asset" : c.kind !== "stock"));
  const exact = eligible.find((c) => c.name.toLowerCase() === ref.toLowerCase() || c.slug === ref.toLowerCase());
  if (exact) return exact;
  const fuzzy = eligible
    .map((c) => ({ c, score: matchAskField(c.name, ref) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (fuzzy.length === 1 || (fuzzy.length > 1 && fuzzy[0]!.score > fuzzy[1]!.score)) return fuzzy[0]!.c;
  if (fuzzy.length > 1) {
    throw {
      ambiguous: true,
      message: `Multiple categories matched “${ref}”. Ask the user which one to use.`,
      candidates: fuzzy.slice(0, 6).map((x) => x.c.name),
    } satisfies AmbiguityError;
  }
  throw {
    ambiguous: true,
    message: `No active category matched “${ref}”. Ask the user to pick one of the existing categories.`,
    candidates: eligible.slice(0, 6).map((c) => c.name),
  } satisfies AmbiguityError;
}

async function resolveLocationDoc(
  ctx: Reader,
  tenantId: Id<"tenants">,
  scope: LocationScope,
  ref: string | undefined,
  required = false,
): Promise<Doc<"locations"> | null> {
  const wanted = ref?.trim() ?? "";
  if (!wanted) {
    if (required) throw itamError("BAD_REQUEST", "A location is required.");
    return null;
  }
  const direct = ctx.db.normalizeId("locations", wanted);
  if (direct) {
    const loc = await ctx.db.get(direct);
    if (loc && loc.tenantId === tenantId && !loc.isArchived && inScope(scope, loc._id)) return loc;
    throw itamError("BAD_REQUEST", "That location was not found in your accessible locations.");
  }
  const rows = (
    await ctx.db
      .query("locations")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(1000)
  ).filter((l) => inScope(scope, l._id));
  const lower = wanted.toLowerCase();
  const exact = rows.filter(
    (l) => l.name.toLowerCase() === lower || l.path.toLowerCase() === lower || l.code?.toLowerCase() === lower,
  );
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) {
    throw {
      ambiguous: true,
      message: `Multiple locations matched “${wanted}”. Ask the user which location to use.`,
      candidates: exact.slice(0, 6).map((l) => `${l.name} (${l.path})`),
    } satisfies AmbiguityError;
  }
  const fuzzy = rows
    .map((l) => ({ l, score: matchAskField([l.name, l.path, l.code ?? ""], wanted, "location") }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (fuzzy.length === 1 || (fuzzy.length > 1 && fuzzy[0]!.score > fuzzy[1]!.score)) return fuzzy[0]!.l;
  if (fuzzy.length > 1) {
    throw {
      ambiguous: true,
      message: `Multiple locations matched “${wanted}”. Ask the user which location to use.`,
      candidates: fuzzy.slice(0, 6).map((x) => `${x.l.name} (${x.l.path})`),
    } satisfies AmbiguityError;
  }
  throw {
    ambiguous: true,
    message: `No accessible location matched “${wanted}”.`,
    candidates: rows.slice(0, 6).map((l) => l.name),
  } satisfies AmbiguityError;
}

async function resolveAssetDoc(
  ctx: Reader,
  tenantId: Id<"tenants">,
  scope: LocationScope,
  args: Record<string, unknown>,
): Promise<Doc<"assets">> {
  const assetId = str(args.assetId);
  if (assetId) {
    const id = ctx.db.normalizeId("assets", assetId);
    const asset = id ? await ctx.db.get(id) : null;
    if (asset && asset.tenantId === tenantId && !asset.isArchived && inScope(scope, asset.locationId)) return asset;
    throw itamError("NOT_FOUND", "Asset was not found in your accessible scope.");
  }
  const tag = str(args.assetTag);
  if (tag) {
    const canonical = canonicalAssetTag(tag) ?? tag.toUpperCase();
    const found = await findAssetByTag(ctx, tenantId, canonical);
    if (found && !found.asset.isArchived && inScope(scope, found.asset.locationId)) return found.asset;
    throw itamError("NOT_FOUND", `No accessible active asset found with tag “${tag}”.`);
  }
  throw itamError("BAD_REQUEST", "Provide `assetTag` or `assetId`.");
}

async function resolvePersonRef(
  ctx: Reader,
  tenantId: Id<"tenants">,
  ref: { userId?: string; personId?: string; query?: string },
): Promise<{ userId?: Id<"users">; personId?: Id<"directoryPeople">; label: string; email: string | null }> {
  if (ref.userId) {
    const id = ctx.db.normalizeId("users", ref.userId);
    const u = id ? await ctx.db.get(id) : null;
    if (!u || u.tenantId !== tenantId || u.isArchived) throw itamError("NOT_FOUND", "User was not found.");
    return { userId: u._id, label: u.displayName, email: u.email ?? null };
  }
  if (ref.personId) {
    const id = ctx.db.normalizeId("directoryPeople", ref.personId);
    const p = id ? await ctx.db.get(id) : null;
    if (!p || p.tenantId !== tenantId) throw itamError("NOT_FOUND", "Directory person was not found.");
    return { personId: p._id, label: p.displayName, email: p.mail ?? p.userPrincipalName ?? null };
  }
  const wanted = ref.query?.trim() ?? "";
  if (!wanted) throw itamError("BAD_REQUEST", "Provide a person's name or email.");

  const users = await ctx.db
    .query("users")
    .withIndex("by_tenant_archived_and_lifecycle", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  const dir = await ctx.db
    .query("directoryPeople")
    .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
    .take(500);

  const lower = wanted.toLowerCase();
  const exactUsers = users.filter((u) => u.email?.toLowerCase() === lower || u.displayName.toLowerCase() === lower);
  if (exactUsers.length === 1) {
    const u = exactUsers[0]!;
    return { userId: u._id, label: u.displayName, email: u.email ?? null };
  }
  const exactDir = dir.filter(
    (p) =>
      p.mail?.toLowerCase() === lower ||
      p.userPrincipalName?.toLowerCase() === lower ||
      p.displayName.toLowerCase() === lower,
  );
  if (exactUsers.length === 0 && exactDir.length === 1) {
    const p = exactDir[0]!;
    return { personId: p._id, label: p.displayName, email: p.mail ?? p.userPrincipalName ?? null };
  }

  const candidates: Array<{ userId?: Id<"users">; personId?: Id<"directoryPeople">; label: string; email: string | null; score: number }> = [];
  const seenEmails = new Set<string>();
  for (const u of users) {
    const score = matchAskField([u.displayName, u.email ?? ""], wanted, "holder");
    if (score > 0) {
      if (u.email) seenEmails.add(u.email.toLowerCase());
      candidates.push({ userId: u._id, label: u.displayName, email: u.email ?? null, score });
    }
  }
  for (const p of dir) {
    const mail = p.mail ?? p.userPrincipalName ?? null;
    if (mail && seenEmails.has(mail.toLowerCase())) continue;
    const score = matchAskField([p.displayName, p.mail ?? "", p.userPrincipalName ?? ""], wanted, "holder");
    if (score > 0) candidates.push({ personId: p._id, label: p.displayName, email: mail, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length === 1 || (candidates.length > 1 && candidates[0]!.score > candidates[1]!.score + 1)) {
    const win = candidates[0]!;
    return {
      ...(win.userId ? { userId: win.userId } : {}),
      ...(win.personId ? { personId: win.personId } : {}),
      label: win.label,
      email: win.email,
    };
  }
  if (candidates.length === 0) {
    throw itamError("NOT_FOUND", `No person matched “${wanted}”.`);
  }
  throw {
    ambiguous: true,
    message: `Multiple people matched “${wanted}”. Ask the user which person they mean.`,
    candidates: candidates.slice(0, 6).map((c) => (c.email ? `${c.label} (${c.email})` : c.label)),
  } satisfies AmbiguityError;
}

async function resolveProjectDoc(
  ctx: Reader,
  tenantId: Id<"tenants">,
  scope: LocationScope,
  ref: { projectId?: string; code?: string; name?: string },
): Promise<Doc<"projects">> {
  if (ref.projectId) {
    const id = ctx.db.normalizeId("projects", ref.projectId);
    const row = id ? await ctx.db.get(id) : null;
    if (row && row.tenantId === tenantId && !row.isArchived && projectInScope(scope, row)) return row;
    throw itamError("NOT_FOUND", "Project was not found.");
  }
  const rows = (
    await ctx.db
      .query("projects")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(500)
  ).filter((p) => projectInScope(scope, p));
  if (ref.code) {
    const code = normalizeProjectCode(ref.code);
    const hit = rows.find((p) => p.code?.toUpperCase() === code);
    if (hit) return hit;
  }
  const wanted = ref.name || ref.code || "";
  if (!wanted) throw itamError("BAD_REQUEST", "Provide a project ID, code, or name.");
  const direct = ctx.db.normalizeId("projects", wanted);
  if (direct) {
    const row = await ctx.db.get(direct);
    if (row && row.tenantId === tenantId && !row.isArchived && projectInScope(scope, row)) return row;
  }
  const ranked = rows
    .map((p) => ({ p, score: matchAskField([p.name, p.code ?? "", p.description ?? ""], wanted, "projects") }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (ranked.length === 1 || (ranked.length > 1 && ranked[0]!.score > ranked[1]!.score)) return ranked[0]!.p;
  if (ranked.length > 1) {
    throw {
      ambiguous: true,
      message: `Multiple projects matched “${wanted}”. Ask the user which project they mean.`,
      candidates: ranked.slice(0, 6).map((x) => (x.p.code ? `${x.p.code} · ${x.p.name}` : x.p.name)),
    } satisfies AmbiguityError;
  }
  throw itamError("NOT_FOUND", `No project matched “${wanted}”.`);
}

async function resolveStockItemDoc(ctx: Reader, tenantId: Id<"tenants">, args: Record<string, unknown>): Promise<Doc<"stockItems">> {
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
  if (ranked.length === 1 || (ranked.length > 1 && ranked[0]!.score > ranked[1]!.score)) return ranked[0]!.i;
  if (ranked.length > 1) {
    throw {
      ambiguous: true,
      message: `Multiple stock items matched “${wanted}”. Ask the user which item they mean.`,
      candidates: ranked.slice(0, 6).map((x) => `${x.i.sku} · ${x.i.name}`),
    } satisfies AmbiguityError;
  }
  throw itamError("NOT_FOUND", `No stock item matched “${wanted}”.`);
}

async function resolveContractDoc(ctx: Reader, tenantId: Id<"tenants">, args: Record<string, unknown>): Promise<Doc<"contracts">> {
  const contractId = str(args.contractId);
  if (contractId) {
    const id = ctx.db.normalizeId("contracts", contractId);
    const row = id ? await ctx.db.get(id) : null;
    if (row && row.tenantId === tenantId && !row.isArchived) return row;
    throw itamError("NOT_FOUND", "Contract was not found.");
  }
  const wanted = str(args.contractName);
  if (!wanted) throw itamError("BAD_REQUEST", "Provide `contractId` or `contractName`.");
  const rows = await ctx.db
    .query("contracts")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  const ranked = rows
    .map((c) => ({ c, score: matchAskField([c.name, c.vendor ?? "", c.reference ?? ""], wanted, "contracts") }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (ranked.length === 1 || (ranked.length > 1 && ranked[0]!.score > ranked[1]!.score)) return ranked[0]!.c;
  if (ranked.length > 1) {
    throw {
      ambiguous: true,
      message: `Multiple contracts matched “${wanted}”. Ask the user which one to update.`,
      candidates: ranked.slice(0, 6).map((x) => x.c.name),
    } satisfies AmbiguityError;
  }
  throw itamError("NOT_FOUND", `No contract matched “${wanted}”.`);
}

async function resolveLicenseDoc(ctx: Reader, tenantId: Id<"tenants">, args: Record<string, unknown>): Promise<Doc<"softwareLicenses">> {
  const licenseId = str(args.licenseId);
  if (licenseId) {
    const id = ctx.db.normalizeId("softwareLicenses", licenseId);
    const row = id ? await ctx.db.get(id) : null;
    if (row && row.tenantId === tenantId && !row.isArchived) return row;
    throw itamError("NOT_FOUND", "Software license was not found.");
  }
  const wanted = str(args.licenseName);
  if (!wanted) throw itamError("BAD_REQUEST", "Provide `licenseId` or `licenseName`.");
  const rows = await ctx.db
    .query("softwareLicenses")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  const ranked = rows
    .map((l) => ({ l, score: matchAskField([l.name, l.vendor ?? ""], wanted, "licenses") }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (ranked.length === 1 || (ranked.length > 1 && ranked[0]!.score > ranked[1]!.score)) return ranked[0]!.l;
  if (ranked.length > 1) {
    throw {
      ambiguous: true,
      message: `Multiple licenses matched “${wanted}”. Ask the user which one to update.`,
      candidates: ranked.slice(0, 6).map((x) => x.l.name),
    } satisfies AmbiguityError;
  }
  throw itamError("NOT_FOUND", `No software license matched “${wanted}”.`);
}

async function verifyToolAccess(
  ctx: Reader,
  access: Awaited<ReturnType<typeof accessFor>>,
  toolName: string,
  requireActions: boolean,
) {
  const def = gusToolByName(toolName);
  if (!def) throw itamError("NOT_FOUND", `Unknown tool: ${toolName}`);
  if (requireActions && def.kind !== "write") throw itamError("BAD_REQUEST", `${toolName} is not a write tool.`);
  if (!requireActions && def.kind !== "read") throw itamError("BAD_REQUEST", `${toolName} is not a read tool.`);

  const modules = await loadModules(ctx, access.company._id);
  if (def.feature && !hasFeature(modules, def.feature)) {
    throw itamError("FORBIDDEN", `The "${def.feature}" module is turned off for this company.`);
  }
  if (def.requiresAllLocations && !access.scope.all) {
    throw itamError("FORBIDDEN", "This action requires access to all locations.");
  }
  if (def.permissions && !def.permissions.every((p) => access.permissions.includes(p))) {
    throw itamError("FORBIDDEN", "Your role does not have permission for this action.");
  }
  return { def, modules };
}

/* ---------------------------------- reads ---------------------------------- */

export const runRead = internalQuery({
  args: { ...binding, tool: v.string(), args: v.any() },
  handler: async (ctx, { tenantId, userId, version, tool: toolName, args: rawArgs }): Promise<unknown> => {
    const access = await accessFor(ctx);
    const state = await aiSettingsRow(ctx, access.company._id);
    if (access.company._id !== tenantId || access.user._id !== userId || !state?.askNidus || state.updatedAt !== version) {
      throw itamError("FORBIDDEN", "Your access or AI settings changed. Ask again.");
    }
    const { modules } = await verifyToolAccess(ctx, access, toolName, false);
    const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
    const company = access.company;
    const scope = access.scope;

    if (toolName === "nidus_overview") {
      const locations = access.permissions.includes("assets.read")
        ? (
            await ctx.db
              .query("locations")
              .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
              .take(200)
          ).filter((l) => inScope(scope, l._id))
        : [];
      const categories = access.permissions.includes("assets.read")
        ? await ctx.db
            .query("categories")
            .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
            .take(200)
        : [];
      const assetsCount = access.permissions.includes("assets.read")
        ? (
            await ctx.db
              .query("assets")
              .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
              .take(MAX_SCAN)
          ).filter((a) => inScope(scope, a.locationId)).length
        : null;
      const projectsCount =
        access.permissions.includes("projects.read") && hasFeature(modules, "projects")
          ? (
              await ctx.db
                .query("projects")
                .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
                .take(500)
            ).filter((p) => projectInScope(scope, p)).length
          : null;
      const stockCount =
        access.permissions.includes("inventory.read") && hasFeature(modules, "inventory")
          ? (
              await ctx.db
                .query("stockItems")
                .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
                .take(500)
            ).length
          : null;
      return {
        company: { name: company.name, slug: company.slug },
        enabledModules: modules.features,
        counts: { assets: assetsCount, projects: projectsCount, stockItems: stockCount },
        locations: locations.slice(0, 60).map((l) => ({ id: l._id, name: l.name, code: l.code ?? null, path: l.path, kind: l.kind })),
        categories: categories.slice(0, 60).map((c) => ({ id: c._id, name: c.name, kind: c.kind })),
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
        locations: filtered.slice(0, 60).map(({ l }) => ({
          id: l._id,
          name: l.name,
          code: l.code ?? null,
          path: l.path,
          kind: l.kind,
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
        categories: filtered.slice(0, 60).map((c) => ({ id: c._id, name: c.name, kind: c.kind })),
      };
    }

    if (toolName === "search_people") {
      const q = str(args.query);
      const limit = clampLimit(args.limit, 20);
      const users = await ctx.db
        .query("users")
        .withIndex("by_tenant_archived_and_lifecycle", (qr) => qr.eq("tenantId", tenantId).eq("isArchived", false))
        .take(500);
      const dir = await ctx.db
        .query("directoryPeople")
        .withIndex("by_tenant", (qr) => qr.eq("tenantId", tenantId))
        .take(500);
      const people: Array<{
        kind: "user" | "directory";
        id: string;
        name: string;
        email: string | null;
        department: string | null;
        title: string | null;
        score: number;
      }> = [];
      for (const u of users) {
        const score = matchAskField([u.displayName, u.email ?? ""], q, "holder");
        if (score > 0) {
          people.push({ kind: "user", id: u._id, name: u.displayName, email: u.email ?? null, department: null, title: null, score });
        }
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
      const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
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
        if (proj && proj.tenantId === tenantId && !proj.isArchived && projectInScope(scope, proj)) {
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
        scheduledHold: Boolean(asset.scheduledCheckoutId),
        purchaseDate: isoDay(asset.purchaseDate),
        purchaseCost: moneyText(asset.purchaseCostMinor, asset.purchaseCurrency),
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
      const purchasedAfter = str(args.purchasedAfter);
      const purchasedBefore = str(args.purchasedBefore);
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
        const pDay = isoDay(asset.purchaseDate);
        if (purchasedAfter && (!pDay || pDay < purchasedAfter)) continue;
        if (purchasedBefore && (!pDay || pDay > purchasedBefore)) continue;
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
            locInfo = l ? { name: l.name, full: `${l.name} ${l.path} ${l.code ?? ""}` } : { name: "", full: "" };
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
              label =
                p && p.tenantId === tenantId && !p.isArchived && projectInScope(scope, p)
                  ? [p.name, p.code].filter(Boolean).join(" ")
                  : "";
              projCache.set(link.projectId, label);
            }
            if (label) labels.push(label);
          }
          linkedProjects = labels.join(", ");
        }
        if (projectFilter && !matchAskField(linkedProjects, projectFilter, "project")) continue;

        const serials = q
          ? (await ctx.db.query("assetSerials").withIndex("by_asset", (qr) => qr.eq("assetId", asset._id)).take(5))
              .map((s) => s.serialRaw)
              .join(" ")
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
            condition: asset.condition,
            category: catName || null,
            make: asset.make ?? null,
            model: asset.model ?? null,
            location: locInfo?.name || null,
            holder: holderName || null,
            purchaseDate: pDay,
            warrantyExpires: wDay,
            purchaseCost: moneyText(asset.purchaseCostMinor, asset.purchaseCurrency),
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
          const tasks = await ctx.db
            .query("projectTasks")
            .withIndex("by_project_and_sort", (qr) => qr.eq("projectId", p._id))
            .take(PROJECT_TASKS_MAX);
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
            budget: moneyText(p.budgetMinor, p.budgetCurrency),
            openTasks,
          },
        });
      }
      matched.sort((a, b) => b.score - a.score);
      return { totalMatches: matched.length, projects: matched.slice(0, limit).map((m) => m.item) };
    }

    if (toolName === "get_project") {
      const p = await resolveProjectDoc(ctx, tenantId, scope, {
        projectId: optStr(args.projectId),
        code: optStr(args.code),
        name: optStr(args.name),
      });
      const owner = p.ownerUserId ? await ctx.db.get(p.ownerUserId) : null;
      const locations = [];
      for (const locId of p.locationIds) {
        const loc = await ctx.db.get(locId);
        if (loc && loc.tenantId === tenantId) locations.push({ id: loc._id, name: loc.name, path: loc.path });
      }
      const tasks = hasFeature(modules, "projectTasks")
        ? (
            await ctx.db
              .query("projectTasks")
              .withIndex("by_project_and_sort", (qr) => qr.eq("projectId", p._id))
              .take(PROJECT_TASKS_MAX)
          ).map((t) => ({ id: t._id, title: t.title, done: t.done, dueDay: t.dueDay ?? null, notes: t.notes ?? null }))
        : [];
      const assetLinks = await ctx.db
        .query("projectLinks")
        .withIndex("by_project_and_kind", (qr) => qr.eq("projectId", p._id).eq("kind", "asset"))
        .take(100);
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
        budget: moneyText(p.budgetMinor, p.budgetCurrency),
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
            cost: moneyText(r.costMinor, r.currency),
          },
        });
      }
      matched.sort((a, b) => b.score - a.score);
      return { totalMatches: matched.length, repairs: matched.slice(0, limit).map((m) => m.item) };
    }

    if (toolName === "search_licenses") {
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
            annualCost: moneyText(annual, r.currency),
          },
        });
      }
      matched.sort((a, b) => b.score - a.score);
      return { totalMatches: matched.length, licenses: matched.slice(0, limit).map((m) => m.item) };
    }

    if (toolName === "search_contracts") {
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
            annualCost: moneyText(annual, r.currency),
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

    if (toolName === "list_refresh_forecast") {
      const dueAfter = str(args.dueAfter);
      const dueBefore = str(args.dueBefore);
      const q = str(args.query);
      const limit = clampLimit(args.limit);
      const result = await refreshPage(ctx, company, { cursor: null, numItems: 250 });
      const items = result.page
        .map((r) => ({
          id: r.assetId,
          assetTag: r.assetTag,
          name: r.name,
          category: r.category,
          dueDay: isoDay(r.due),
          estimate: moneyText(r.estimateMinor, r.currency),
          priceSource: r.priceSource,
        }))
        .filter((item) => {
          if (dueAfter && (!item.dueDay || item.dueDay < dueAfter)) return false;
          if (dueBefore && (!item.dueDay || item.dueDay > dueBefore)) return false;
          if (q && !matchAskField([item.assetTag, item.name, item.category], q, "assets")) return false;
          return true;
        });
      return { totalMatches: items.length, assets: items.slice(0, limit) };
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

    if (toolName === "search_purchase_orders") {
      const q = str(args.query);
      const statusFilter = str(args.status);
      const limit = clampLimit(args.limit);
      const rows = await ctx.db
        .query("purchaseOrders")
        .withIndex("by_company", (qr) => qr.eq("tenantId", tenantId))
        .order("desc")
        .take(200);
      const matched = rows
        .filter((po) => !statusFilter || po.status === statusFilter)
        .map((po) => ({
          po,
          score: matchAskField([po.number, po.vendor, po.costCenter, ...po.lines.map((l) => l.name)], q, "orders"),
        }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.po.createdAt - a.po.createdAt);
      return {
        totalMatches: matched.length,
        purchaseOrders: matched.slice(0, limit).map(({ po }) => ({
          id: po._id,
          number: po.number,
          vendor: po.vendor,
          costCenter: po.costCenter,
          status: po.status,
          expectedDay: po.expectedDay,
          total: moneyText(po.totalMinor, po.currency),
          lineCount: po.lines.length,
        })),
      };
    }

    if (toolName === "list_discovery_queue") {
      const q = str(args.query);
      const statusFilter = str(args.status);
      const limit = clampLimit(args.limit);
      const rows = statusFilter
        ? await ctx.db
            .query("discoveryCandidates")
            .withIndex("by_company_and_status", (qr) =>
              qr.eq("tenantId", tenantId).eq("status", statusFilter as Doc<"discoveryCandidates">["status"]),
            )
            .take(300)
        : await ctx.db
            .query("discoveryCandidates")
            .withIndex("by_company_and_status", (qr) => qr.eq("tenantId", tenantId).eq("status", "pending"))
            .take(300);
      const matched = rows
        .map((c) => ({
          c,
          score: matchAskField(
            [c.displayName ?? c.externalId, c.serialRaw ?? "", c.manufacturer ?? "", c.model ?? "", c.source],
            q,
            "discovery",
          ),
        }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.c.lastSeenAt - a.c.lastSeenAt);
      return {
        totalMatches: matched.length,
        candidates: matched.slice(0, limit).map(({ c }) => ({
          id: c._id,
          name: c.displayName ?? c.externalId,
          source: c.source,
          status: c.status,
          serial: c.serialRaw ?? null,
          make: c.manufacturer ?? null,
          model: c.model ?? null,
          lastSeen: isoDay(c.lastSeenAt),
        })),
      };
    }

    if (toolName === "search_tickets") {
      const q = str(args.query);
      const clsFilter = str(args.classification);
      const limit = clampLimit(args.limit);
      const rows = await ctx.db
        .query("tickets")
        .withIndex("by_company_and_freshdesk", (qr) => qr.eq("tenantId", tenantId))
        .order("desc")
        .take(300);
      const matched = rows
        .filter((t) => !clsFilter || t.classification === clsFilter)
        .map((t) => ({
          t,
          score: matchAskField([t.subject, t.freshdeskTicketId, t.provider ?? "freshdesk", t.status ?? ""], q, "tickets"),
        }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.t.openedAt - a.t.openedAt);
      return {
        totalMatches: matched.length,
        tickets: matched.slice(0, limit).map(({ t }) => ({
          id: t._id,
          externalId: t.freshdeskTicketId,
          provider: t.provider ?? "freshdesk",
          subject: t.subject,
          status: t.status ?? null,
          classification: t.classification,
          openedAt: isoDay(t.openedAt),
        })),
      };
    }

    if (toolName === "list_audit_campaigns") {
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
        const progress = summarizeAuditProgress(items);
        campaigns.push({
          id: c._id,
          name: c.name,
          status: c.status,
          dueDay: c.dueDay,
          scopeLabel: c.scopeLabel,
          ...progress,
        });
      }
      return { totalMatches: filtered.length, campaigns };
    }

    if (toolName === "list_ai_tools") {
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

/* ------------------------------ dry-run write preview ------------------------------ */

export const previewWrite = internalQuery({
  args: {
    ...binding,
    actionId: v.string(),
    tool: v.string(),
    args: v.any(),
    staged: v.optional(v.array(stagedRefValidator)),
  },
  handler: async (
    ctx,
    { tenantId, userId, version, actionId, tool: toolName, args: rawArgs, staged = [] },
  ): Promise<
    | { ok: true; proposal: GusProposedAction; stagedRef: StagedRef }
    | { ok: false; needsClarification: boolean; error: string; candidates?: string[] }
  > => {
    const access = await accessFor(ctx);
    const state = await aiSettingsRow(ctx, access.company._id);
    if (
      access.company._id !== tenantId ||
      access.user._id !== userId ||
      !state?.askNidus ||
      !state?.askNidusActions ||
      state.updatedAt !== version
    ) {
      return {
        ok: false,
        needsClarification: false,
        error: "GUS actions are not enabled for this session.",
      };
    }

    try {
      await verifyToolAccess(ctx, access, toolName, true);
      if (!isGusWriteTool(toolName)) {
        return { ok: false, needsClarification: false, error: `Unsupported action: ${toolName}` };
      }
      const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
      const built = await buildActionPreview(ctx, access, actionId, toolName, args, staged);
      return { ok: true, ...built };
    } catch (caught) {
      if (isAmbiguityError(caught)) {
        return {
          ok: false,
          needsClarification: true,
          error: caught.message,
          candidates: caught.candidates,
        };
      }
      const message =
        caught && typeof caught === "object" && "data" in caught && typeof (caught as { data?: { message?: string } }).data?.message === "string"
          ? (caught as { data: { message: string } }).data.message
          : caught instanceof Error
            ? caught.message
            : "Could not prepare that change.";
      return { ok: false, needsClarification: false, error: message };
    }
  },
});

async function buildActionPreview(
  ctx: Reader,
  access: Awaited<ReturnType<typeof accessFor>>,
  actionId: string,
  toolName: GusWriteToolName,
  args: Record<string, unknown>,
  staged: readonly StagedRef[],
): Promise<{ proposal: GusProposedAction; stagedRef: StagedRef }> {
  const tenantId = access.company._id;
  const scope = access.scope;
  const warnings: string[] = [];
  const changes: GusFieldDiff[] = [];

  if (toolName === "create_asset") {
    const rawTag = str(args.assetTag);
    const assetTag = canonicalAssetTag(rawTag);
    if (!assetTag) throw itamError("BAD_REQUEST", "Provide a valid assetTag (letters, numbers, and . _ / -).");
    const existingTag = await findAssetByTag(ctx, tenantId, assetTag);
    if (existingTag) throw itamError("BAD_REQUEST", `Asset tag ${assetTag} is already in use by ${existingTag.asset.name}.`);
    const name = str(args.name).slice(0, 120);
    if (!name) throw itamError("BAD_REQUEST", "Provide a name for the new asset.");
    const catRef = str(args.categoryId) || str(args.category);
    if (!catRef) {
      const cats = (
        await ctx.db
          .query("categories")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
          .take(50)
      ).filter((c) => c.kind !== "stock");
      throw {
        ambiguous: true,
        message: "A category is required to create an asset. Ask the user which category to use.",
        candidates: cats.slice(0, 6).map((c) => c.name),
      } satisfies AmbiguityError;
    }
    const category = await resolveCategoryDoc(ctx, tenantId, catRef, "asset");
    const location = await resolveLocationDoc(ctx, tenantId, scope, optStr(args.locationId) ?? optStr(args.location), !scope.all);
    const condition = (optStr(args.condition) ?? "good") as AssetCondition;
    if (!(ASSET_CONDITIONS as readonly string[]).includes(condition)) throw itamError("BAD_REQUEST", "Invalid condition.");
    const status = (optStr(args.status) ?? "in_stock") as AssetStatus;
    if (status === "assigned" || !(ASSET_STATUSES as readonly string[]).includes(status)) {
      throw itamError("BAD_REQUEST", "New assets cannot start as assigned; create it as in_stock and assign it.");
    }
    const purchaseDate = optStr(args.purchaseDate);
    if (purchaseDate) isoToMs(purchaseDate, "purchaseDate");
    const warrantyExpires = optStr(args.warrantyExpires);
    if (warrantyExpires) isoToMs(warrantyExpires, "warrantyExpires");
    const costMinor = optNum(args.purchaseCostMinor);
    const currency = optStr(args.purchaseCurrency)?.toUpperCase();
    const moneyErr = validateMoney(costMinor, currency);
    if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);
    const serials = Array.isArray(args.serials)
      ? args.serials.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim())
      : [];

    pushDiff(changes, "Asset tag", null, assetTag);
    pushDiff(changes, "Name", null, name);
    pushDiff(changes, "Category", null, category.name);
    pushDiff(changes, "Status", null, status);
    pushDiff(changes, "Condition", null, condition);
    if (location) pushDiff(changes, "Location", null, location.name);
    if (optStr(args.make)) pushDiff(changes, "Make", null, optStr(args.make));
    if (optStr(args.model)) pushDiff(changes, "Model", null, optStr(args.model));
    if (serials.length) pushDiff(changes, "Serials", null, serials.join(", "));
    if (purchaseDate) pushDiff(changes, "Purchase date", null, purchaseDate);
    if (costMinor !== undefined && currency) pushDiff(changes, "Purchase cost", null, formatMinor(costMinor, currency));
    if (warrantyExpires) pushDiff(changes, "Warranty expires", null, warrantyExpires);
    if (optStr(args.vendor)) pushDiff(changes, "Vendor", null, optStr(args.vendor));
    if (optStr(args.costCenter)) pushDiff(changes, "Cost center", null, optStr(args.costCenter));
    if (optStr(args.notes)) pushDiff(changes, "Notes", null, optStr(args.notes));

    const canonicalArgs: Record<string, unknown> = {
      assetTag,
      name,
      categoryId: category._id,
      condition,
      status,
      ...(location ? { locationId: location._id } : {}),
      ...(optStr(args.make) ? { make: optStr(args.make) } : {}),
      ...(optStr(args.model) ? { model: optStr(args.model) } : {}),
      ...(serials.length ? { serials } : {}),
      ...(purchaseDate ? { purchaseDate } : {}),
      ...(costMinor !== undefined ? { purchaseCostMinor: costMinor, purchaseCurrency: currency } : {}),
      ...(warrantyExpires ? { warrantyExpires } : {}),
      ...(optStr(args.vendor) ? { vendor: optStr(args.vendor) } : {}),
      ...(optStr(args.costCenter) ? { costCenter: optStr(args.costCenter) } : {}),
      ...(optStr(args.notes) ? { notes: optStr(args.notes) } : {}),
    };
    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Create asset ${assetTag}`,
        summary: `Create ${category.name} asset ${assetTag} (${name})${location ? ` at ${location.name}` : ""}.`,
        target: null,
        changes,
        warnings,
        args: canonicalArgs,
      },
      stagedRef: { tool: toolName, assetTag },
    };
  }

  if (toolName === "update_asset") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    const has = (k: string) => Object.prototype.hasOwnProperty.call(args, k);
    const newTag = optStr(args.newAssetTag) ? canonicalAssetTag(optStr(args.newAssetTag)!) : null;
    if (optStr(args.newAssetTag) && !newTag) throw itamError("BAD_REQUEST", "Invalid newAssetTag.");
    const currentCat = await ctx.db.get(asset.categoryId);
    const nextCat = has("category") || has("categoryId") ? await resolveCategoryDoc(ctx, tenantId, str(args.categoryId) || str(args.category), "asset") : currentCat;
    const currentLoc = asset.locationId ? await ctx.db.get(asset.locationId) : null;
    const nextLoc =
      has("location") || has("locationId")
        ? await resolveLocationDoc(ctx, tenantId, scope, optStr(args.locationId) ?? optStr(args.location), !scope.all)
        : currentLoc;
    const nextStatus = optStr(args.status) as AssetStatus | undefined;
    if (nextStatus === "assigned") {
      throw itamError("BAD_REQUEST", "Cannot set status to assigned via update_asset; use assign_asset instead.");
    }
    if (nextStatus && !(ASSET_STATUSES as readonly string[]).includes(nextStatus)) throw itamError("BAD_REQUEST", "Invalid status.");
    if (nextStatus && asset.status === "assigned") {
      throw itamError("BAD_REQUEST", `Asset ${asset.assetTag} is currently assigned. Use return_asset first.`);
    }
    const nextCondition = optStr(args.condition) as AssetCondition | undefined;
    if (nextCondition && !(ASSET_CONDITIONS as readonly string[]).includes(nextCondition)) throw itamError("BAD_REQUEST", "Invalid condition.");
    if (has("purchaseDate") && optStr(args.purchaseDate)) isoToMs(args.purchaseDate, "purchaseDate");
    if (has("warrantyExpires") && optStr(args.warrantyExpires)) isoToMs(args.warrantyExpires, "warrantyExpires");
    const nextCost = has("purchaseCostMinor") ? optNum(args.purchaseCostMinor) : asset.purchaseCostMinor;
    const nextCur = has("purchaseCurrency") ? optStr(args.purchaseCurrency)?.toUpperCase() : asset.purchaseCurrency;
    const moneyErr = validateMoney(nextCost, nextCur);
    if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);

    if (newTag) pushDiff(changes, "Asset tag", asset.assetTag, newTag);
    if (has("name")) pushDiff(changes, "Name", asset.name, optStr(args.name) ?? asset.name);
    if (nextCat && nextCat._id !== asset.categoryId) pushDiff(changes, "Category", currentCat?.name ?? null, nextCat.name);
    if (nextStatus) pushDiff(changes, "Status", asset.status, nextStatus);
    if (nextCondition) pushDiff(changes, "Condition", asset.condition, nextCondition);
    if (has("location") || has("locationId")) pushDiff(changes, "Location", currentLoc?.name ?? null, nextLoc?.name ?? null);
    if (has("make")) pushDiff(changes, "Make", asset.make, optStr(args.make));
    if (has("model")) pushDiff(changes, "Model", asset.model, optStr(args.model));
    if (has("purchaseDate")) pushDiff(changes, "Purchase date", isoDay(asset.purchaseDate), optStr(args.purchaseDate) ?? null);
    if (has("purchaseCostMinor") || has("purchaseCurrency")) {
      pushDiff(changes, "Purchase cost", moneyText(asset.purchaseCostMinor, asset.purchaseCurrency), moneyText(nextCost, nextCur));
    }
    if (has("warrantyExpires")) pushDiff(changes, "Warranty expires", isoDay(asset.warrantyExpiresAt), optStr(args.warrantyExpires) ?? null);
    if (has("vendor")) pushDiff(changes, "Vendor", asset.vendor, optStr(args.vendor));
    if (has("costCenter")) pushDiff(changes, "Cost center", asset.costCenter, optStr(args.costCenter));
    if (has("notes")) pushDiff(changes, "Notes", asset.notes, optStr(args.notes));

    if (changes.length === 0) {
      throw itamError("BAD_REQUEST", `No field values on ${asset.assetTag} would actually change.`);
    }

    const canonicalArgs: Record<string, unknown> = {
      assetId: asset._id,
      ...(newTag ? { newAssetTag: newTag } : {}),
      ...(has("name") && optStr(args.name) ? { name: optStr(args.name) } : {}),
      ...(nextCat && nextCat._id !== asset.categoryId ? { categoryId: nextCat._id } : {}),
      ...(nextStatus ? { status: nextStatus } : {}),
      ...(nextCondition ? { condition: nextCondition } : {}),
      ...(has("location") || has("locationId") ? { locationId: nextLoc?._id ?? null } : {}),
      ...(has("make") ? { make: optStr(args.make) ?? null } : {}),
      ...(has("model") ? { model: optStr(args.model) ?? null } : {}),
      ...(has("purchaseDate") ? { purchaseDate: optStr(args.purchaseDate) ?? null } : {}),
      ...(has("purchaseCostMinor") ? { purchaseCostMinor: nextCost ?? null, purchaseCurrency: nextCur ?? null } : {}),
      ...(has("warrantyExpires") ? { warrantyExpires: optStr(args.warrantyExpires) ?? null } : {}),
      ...(has("vendor") ? { vendor: optStr(args.vendor) ?? null } : {}),
      ...(has("costCenter") ? { costCenter: optStr(args.costCenter) ?? null } : {}),
      ...(has("notes") ? { notes: optStr(args.notes) ?? null } : {}),
    };
    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Update asset ${asset.assetTag}`,
        summary: `Update ${changes.map((c) => c.field.toLowerCase()).join(", ")} on ${asset.assetTag} (${asset.name}).`,
        target: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
        changes,
        warnings,
        args: canonicalArgs,
      },
      stagedRef: { tool: toolName, assetId: asset._id, assetTag: newTag ?? asset.assetTag },
    };
  }

  if (toolName === "assign_asset") {
    const rawTag = optStr(args.assetTag);
    const stagedCreate = rawTag
      ? staged.find((s) => s.tool === "create_asset" && s.assetTag?.toUpperCase() === (canonicalAssetTag(rawTag) ?? rawTag.toUpperCase()))
      : undefined;

    let asset: Doc<"assets"> | null = null;
    if (!stagedCreate) {
      asset = await resolveAssetDoc(ctx, tenantId, scope, args);
      const willBeReturned = staged.some((s) => s.tool === "return_asset" && s.assetId === asset!._id);
      if ((asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) && !willBeReturned) {
        const currentHolder = await holderLabel(ctx, tenantId, asset.assigneeId, asset.assigneePersonId, asset.assigneeLocationId);
        throw itamError(
          "BAD_REQUEST",
          `${asset.assetTag} is already assigned to ${currentHolder?.name ?? "someone"}. Return it first (or include a return step before assigning).`,
        );
      }
      if (asset.scheduledCheckoutId) {
        throw itamError("BAD_REQUEST", `${asset.assetTag} is held for a scheduled checkout.`);
      }
      if (willBeReturned) warnings.push(`Runs after returning ${asset.assetTag} in an earlier step.`);
    } else {
      warnings.push(`Runs after creating ${stagedCreate.assetTag} in an earlier step.`);
    }

    const assetLabel = asset ? `${asset.assetTag} · ${asset.name}` : stagedCreate!.assetTag!;
    const locRef = optStr(args.assigneeLocation);
    if (locRef) {
      const destLoc = (await resolveLocationDoc(ctx, tenantId, scope, locRef, true))!;
      pushDiff(changes, "Status", asset?.status ?? "in_stock", "assigned");
      pushDiff(changes, "Assigned to", null, `${destLoc.name} (shared location)`);
      if (optStr(args.notes)) pushDiff(changes, "Handoff notes", null, optStr(args.notes));
      return {
        proposal: {
          id: actionId,
          tool: toolName,
          title: `Assign ${asset?.assetTag ?? stagedCreate!.assetTag} to ${destLoc.name}`,
          summary: `Assign ${assetLabel} to shared location ${destLoc.name}.`,
          target: asset ? { kind: "asset", id: asset._id, label: assetLabel } : null,
          changes,
          warnings,
          args: {
            ...(asset ? { assetId: asset._id } : { assetTag: stagedCreate!.assetTag }),
            assigneeLocationId: destLoc._id,
            ...(optStr(args.notes) ? { notes: optStr(args.notes) } : {}),
          },
        },
        stagedRef: { tool: toolName, ...(asset ? { assetId: asset._id, assetTag: asset.assetTag } : { assetTag: stagedCreate!.assetTag }) },
      };
    }

    const person = await resolvePersonRef(ctx, tenantId, {
      userId: optStr(args.assigneeUserId),
      personId: optStr(args.assigneePersonId),
      query: optStr(args.assignee),
    });
    pushDiff(changes, "Status", asset?.status ?? "in_stock", "assigned");
    pushDiff(changes, "Assignee", null, person.email ? `${person.label} (${person.email})` : person.label);
    if (optStr(args.notes)) pushDiff(changes, "Handoff notes", null, optStr(args.notes));

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Assign ${asset?.assetTag ?? stagedCreate!.assetTag} to ${person.label}`,
        summary: `Assign ${assetLabel} to ${person.label}.`,
        target: asset ? { kind: "asset", id: asset._id, label: assetLabel } : null,
        changes,
        warnings,
        args: {
          ...(asset ? { assetId: asset._id } : { assetTag: stagedCreate!.assetTag }),
          ...(person.userId ? { assigneeUserId: person.userId } : {}),
          ...(person.personId ? { assigneePersonId: person.personId } : {}),
          ...(optStr(args.notes) ? { notes: optStr(args.notes) } : {}),
        },
      },
      stagedRef: { tool: toolName, ...(asset ? { assetId: asset._id, assetTag: asset.assetTag } : { assetTag: stagedCreate!.assetTag }) },
    };
  }

  if (toolName === "return_asset") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    const active = await ctx.db
      .query("custodyAssignments")
      .withIndex("by_company_asset_status", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id).eq("status", "active"))
      .first();
    if (!active) throw itamError("BAD_REQUEST", `${asset.assetTag} has no active assignment to return.`);
    const currentHolder = await holderLabel(ctx, tenantId, asset.assigneeId, asset.assigneePersonId, asset.assigneeLocationId);
    const currentLoc = asset.locationId ? await ctx.db.get(asset.locationId) : null;
    const destLoc = await resolveLocationDoc(ctx, tenantId, scope, optStr(args.location));
    const returnCondition = optStr(args.returnCondition) as AssetCondition | undefined;
    if (returnCondition && !(ASSET_CONDITIONS as readonly string[]).includes(returnCondition)) {
      throw itamError("BAD_REQUEST", "Invalid returnCondition.");
    }
    pushDiff(changes, "Status", asset.status, "in_stock");
    pushDiff(changes, "Assignee", currentHolder?.name ?? "Assigned", "Unassigned");
    if (destLoc) pushDiff(changes, "Location", currentLoc?.name ?? null, destLoc.name);
    if (returnCondition) pushDiff(changes, "Condition", asset.condition, returnCondition);
    if (optStr(args.notes)) pushDiff(changes, "Return notes", null, optStr(args.notes));

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Return ${asset.assetTag} to stock`,
        summary: `Check in ${asset.assetTag} (${asset.name}) from ${currentHolder?.name ?? "current holder"}${destLoc ? ` to ${destLoc.name}` : ""}.`,
        target: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
        changes,
        warnings,
        args: {
          assetId: asset._id,
          ...(destLoc ? { locationId: destLoc._id } : {}),
          ...(returnCondition ? { returnCondition } : {}),
          ...(optStr(args.notes) ? { notes: optStr(args.notes) } : {}),
        },
      },
      stagedRef: { tool: toolName, assetId: asset._id, assetTag: asset.assetTag },
    };
  }

  if (toolName === "move_stock") {
    const item = await resolveStockItemDoc(ctx, tenantId, args);
    const movementType = str(args.movementType) as StockMovementType;
    if (!["receipt", "issue", "return", "transfer", "adjustment"].includes(movementType)) {
      throw itamError("BAD_REQUEST", "movementType must be receipt, issue, return, transfer, or adjustment.");
    }
    const quantity = optNum(args.quantity);
    if (quantity === undefined || !Number.isInteger(quantity) || quantity === 0) {
      throw itamError("BAD_REQUEST", "quantity must be a non-zero whole number.");
    }
    if (movementType !== "adjustment" && quantity < 0) {
      throw itamError("BAD_REQUEST", "Only adjustment movements can use a negative quantity.");
    }
    const needsFrom = movementType === "issue" || movementType === "transfer";
    const needsTo = movementType === "receipt" || movementType === "return" || movementType === "transfer" || movementType === "adjustment";
    const fromLoc = await resolveLocationDoc(ctx, tenantId, scope, optStr(args.fromLocation), needsFrom);
    const toLoc = await resolveLocationDoc(ctx, tenantId, scope, optStr(args.toLocation), needsTo);
    if (fromLoc && toLoc && fromLoc._id === toLoc._id) {
      throw itamError("BAD_REQUEST", "Source and destination locations must be different.");
    }
    const recipient = optStr(args.recipient) ? await resolvePersonRef(ctx, tenantId, { query: optStr(args.recipient) }) : null;
    const project = optStr(args.project) ? await resolveProjectDoc(ctx, tenantId, scope, { name: optStr(args.project) }) : null;

    const balanceAt = async (locId: Id<"locations">) => {
      const row = await ctx.db
        .query("stockBalances")
        .withIndex("by_company_item_location", (q) => q.eq("tenantId", tenantId).eq("stockItemId", item._id).eq("locationId", locId))
        .unique();
      return row?.quantity ?? 0;
    };

    if (fromLoc) {
      const before = await balanceAt(fromLoc._id);
      const after = before - quantity;
      if (after < 0) {
        throw itamError("BAD_REQUEST", `Only ${before} ${item.unit} of ${item.name} are on hand at ${fromLoc.name}.`);
      }
      pushDiff(changes, `${fromLoc.name} on hand`, `${before} ${item.unit}`, `${after} ${item.unit}`);
    }
    if (toLoc) {
      const before = await balanceAt(toLoc._id);
      const after = before + quantity;
      if (after < 0) {
        throw itamError("BAD_REQUEST", `Adjustment would take ${toLoc.name} below zero (currently ${before} ${item.unit}).`);
      }
      pushDiff(changes, `${toLoc.name} on hand`, `${before} ${item.unit}`, `${after} ${item.unit}`);
    }
    if (recipient) pushDiff(changes, "Recipient", null, recipient.label);
    if (project) pushDiff(changes, "Project", null, project.name);
    if (optStr(args.reason)) pushDiff(changes, "Reason", null, optStr(args.reason));

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `${movementType[0]!.toUpperCase()}${movementType.slice(1)} ${Math.abs(quantity)} ${item.name}`,
        summary: `Record stock ${movementType} of ${quantity} ${item.unit} for ${item.sku} · ${item.name}.`,
        target: { kind: "stock", id: item._id, label: `${item.sku} · ${item.name}` },
        changes,
        warnings,
        args: {
          stockItemId: item._id,
          movementType,
          quantity,
          ...(fromLoc ? { fromLocationId: fromLoc._id } : {}),
          ...(toLoc ? { toLocationId: toLoc._id } : {}),
          ...(recipient?.userId ? { recipientUserId: recipient.userId } : {}),
          ...(recipient?.personId ? { recipientPersonId: recipient.personId } : {}),
          ...(project ? { projectId: project._id } : {}),
          ...(optStr(args.reason) ? { reason: optStr(args.reason) } : {}),
        },
      },
      stagedRef: { tool: toolName },
    };
  }

  if (toolName === "open_repair") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    const title = str(args.title).slice(0, 160);
    if (!title) throw itamError("BAD_REQUEST", "Repair title is required.");
    if (asset.status === "retired") throw itamError("BAD_REQUEST", `${asset.assetTag} is retired.`);
    const kind = (optStr(args.kind) ?? "repair") as Doc<"maintenanceRecords">["kind"];
    const markInRepair = optBool(args.markInRepair) === true;
    const willBeReturned = staged.some((s) => s.tool === "return_asset" && s.assetId === asset._id);
    if (markInRepair && (asset.status === "assigned" || asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) && !willBeReturned) {
      throw itamError(
        "BAD_REQUEST",
        `${asset.assetTag} is currently assigned. Return it first or set markInRepair=false.`,
      );
    }
    if (markInRepair && willBeReturned) warnings.push(`Runs after returning ${asset.assetTag} in an earlier step.`);

    pushDiff(changes, "Repair", null, `${kind}: ${title}`);
    if (optStr(args.vendor)) pushDiff(changes, "Vendor", null, optStr(args.vendor));
    if (optStr(args.reference)) pushDiff(changes, "Reference", null, optStr(args.reference));
    if (markInRepair) pushDiff(changes, "Asset status", willBeReturned ? "in_stock" : asset.status, "in_repair");

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Open ${kind} on ${asset.assetTag}`,
        summary: `Open ${kind} record “${title}” on ${asset.assetTag} (${asset.name}).`,
        target: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
        changes,
        warnings,
        args: {
          assetId: asset._id,
          kind,
          title,
          markInRepair,
          ...(optStr(args.vendor) ? { vendor: optStr(args.vendor) } : {}),
          ...(optStr(args.reference) ? { reference: optStr(args.reference) } : {}),
        },
      },
      stagedRef: { tool: toolName, assetId: asset._id, assetTag: asset.assetTag },
    };
  }

  if (toolName === "close_repair") {
    const id = ctx.db.normalizeId("maintenanceRecords", str(args.recordId));
    const record = id ? await ctx.db.get(id) : null;
    if (!record || record.tenantId !== tenantId) throw itamError("NOT_FOUND", "Maintenance record was not found.");
    const asset = await ctx.db.get(record.assetId);
    if (!asset || asset.tenantId !== tenantId || !inScope(scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Maintenance record was not found in your accessible scope.");
    }
    if (record.status !== "open") throw itamError("BAD_REQUEST", "This maintenance record is already closed.");
    const outcome = str(args.outcome);
    if (outcome !== "done" && outcome !== "cancelled") throw itamError("BAD_REQUEST", "outcome must be done or cancelled.");
    const costMinor = optNum(args.costMinor);
    const currency = optStr(args.currency)?.toUpperCase();
    const moneyErr = validateMoney(costMinor, currency);
    if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);

    pushDiff(changes, "Repair status", "open", outcome);
    if (optStr(args.resolution)) pushDiff(changes, "Resolution", null, optStr(args.resolution));
    if (costMinor !== undefined && currency) pushDiff(changes, "Repair cost", null, formatMinor(costMinor, currency));
    if (record.previousStatus && asset.status === "in_repair") {
      pushDiff(changes, "Asset status", "in_repair", record.previousStatus);
    }

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Close repair on ${asset.assetTag}`,
        summary: `Mark repair “${record.title}” on ${asset.assetTag} as ${outcome}.`,
        target: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
        changes,
        warnings,
        args: {
          recordId: record._id,
          outcome,
          ...(optStr(args.resolution) ? { resolution: optStr(args.resolution) } : {}),
          ...(costMinor !== undefined ? { costMinor, currency } : {}),
        },
      },
      stagedRef: { tool: toolName, assetId: asset._id },
    };
  }

  if (toolName === "create_project") {
    const name = str(args.name).slice(0, PROJECT_NAME_MAX);
    if (!name) throw itamError("BAD_REQUEST", "Project name is required.");
    const rawCode = optStr(args.code);
    const code = rawCode ? normalizeProjectCode(rawCode) : undefined;
    if (code) {
      const codeErr = projectCodeError(code);
      if (codeErr) throw itamError("BAD_REQUEST", codeErr);
      const dup = await ctx.db
        .query("projects")
        .withIndex("by_company_and_code", (q) => q.eq("tenantId", tenantId).eq("code", code))
        .first();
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

    const locs: Doc<"locations">[] = [];
    if (Array.isArray(args.locations)) {
      for (const locRef of args.locations) {
        if (typeof locRef === "string" && locRef.trim()) {
          const loc = await resolveLocationDoc(ctx, tenantId, scope, locRef, true);
          if (loc && !locs.some((l) => l._id === loc._id)) locs.push(loc);
        }
      }
    }
    if (!scope.all && !locs.some((l) => scope.ids.has(l._id))) {
      throw itamError("FORBIDDEN", "Add at least one of your locations to the project.");
    }
    let owner: { userId?: Id<"users">; label: string } | null = null;
    if (optStr(args.owner)) {
      const resolved = await resolvePersonRef(ctx, tenantId, { query: optStr(args.owner) });
      if (!resolved.userId) throw itamError("BAD_REQUEST", "Project owner must be a Nidus user account.");
      owner = { userId: resolved.userId, label: resolved.label };
    }

    pushDiff(changes, "Name", null, name);
    if (code) pushDiff(changes, "Code", null, code);
    pushDiff(changes, "Status", null, status);
    if (owner) pushDiff(changes, "Owner", null, owner.label);
    if (locs.length) pushDiff(changes, "Locations", null, locs.map((l) => l.name).join(", "));
    if (startDay) pushDiff(changes, "Start date", null, startDay);
    if (dueDay) pushDiff(changes, "Due date", null, dueDay);
    if (optStr(args.costCenter)) pushDiff(changes, "Cost center", null, optStr(args.costCenter));
    if (budgetMinor !== undefined && budgetCurrency) pushDiff(changes, "Budget", null, formatMinor(budgetMinor, budgetCurrency));
    if (optStr(args.description)) pushDiff(changes, "Description", null, optStr(args.description));

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Create project “${name}”`,
        summary: `Create ${status} project ${code ? `${code} · ` : ""}${name}.`,
        target: null,
        changes,
        warnings,
        args: {
          name,
          status,
          ...(code ? { code } : {}),
          ...(optStr(args.description) ? { description: optStr(args.description) } : {}),
          ...(owner?.userId ? { ownerUserId: owner.userId } : {}),
          locationIds: locs.map((l) => l._id),
          ...(startDay ? { startDay } : {}),
          ...(dueDay ? { dueDay } : {}),
          ...(optStr(args.costCenter) ? { costCenter: optStr(args.costCenter) } : {}),
          ...(budgetMinor !== undefined ? { budgetMinor, budgetCurrency } : {}),
        },
      },
      stagedRef: { tool: toolName, projectName: name },
    };
  }

  if (toolName === "update_project") {
    const p = await resolveProjectDoc(ctx, tenantId, scope, {
      projectId: optStr(args.projectId),
      code: optStr(args.code),
      name: optStr(args.projectName),
    });
    const has = (k: string) => Object.prototype.hasOwnProperty.call(args, k);
    const nextStatus = optStr(args.status) as ProjectStatus | undefined;
    if (nextStatus && !(PROJECT_STATUSES as readonly string[]).includes(nextStatus)) throw itamError("BAD_REQUEST", "Invalid project status.");
    if (has("startDay") && optStr(args.startDay) && !isDay(optStr(args.startDay)!)) throw itamError("BAD_REQUEST", "startDay must be YYYY-MM-DD.");
    if (has("dueDay") && optStr(args.dueDay) && !isDay(optStr(args.dueDay)!)) throw itamError("BAD_REQUEST", "dueDay must be YYYY-MM-DD.");
    const nextBudget = has("budgetMinor") ? optNum(args.budgetMinor) : p.budgetMinor;
    const nextCur = has("budgetCurrency") ? optStr(args.budgetCurrency)?.toUpperCase() : p.budgetCurrency;
    const moneyErr = validateMoney(nextBudget, nextCur);
    if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);

    if (has("name") && optStr(args.name)) pushDiff(changes, "Name", p.name, optStr(args.name));
    if (nextStatus) pushDiff(changes, "Status", p.status, nextStatus);
    if (has("description")) pushDiff(changes, "Description", p.description, optStr(args.description));
    if (has("startDay")) pushDiff(changes, "Start date", p.startDay, optStr(args.startDay));
    if (has("dueDay")) pushDiff(changes, "Due date", p.dueDay, optStr(args.dueDay));
    if (has("costCenter")) pushDiff(changes, "Cost center", p.costCenter, optStr(args.costCenter));
    if (has("budgetMinor") || has("budgetCurrency")) {
      pushDiff(changes, "Budget", moneyText(p.budgetMinor, p.budgetCurrency), moneyText(nextBudget, nextCur));
    }
    if (changes.length === 0) throw itamError("BAD_REQUEST", `No fields on project “${p.name}” would change.`);

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Update project “${p.name}”`,
        summary: `Update ${changes.map((c) => c.field.toLowerCase()).join(", ")} on ${p.name}.`,
        target: { kind: "project", id: p._id, label: p.code ? `${p.code} · ${p.name}` : p.name },
        changes,
        warnings,
        args: {
          projectId: p._id,
          ...(has("name") && optStr(args.name) ? { name: optStr(args.name) } : {}),
          ...(nextStatus ? { status: nextStatus } : {}),
          ...(has("description") ? { description: optStr(args.description) ?? null } : {}),
          ...(has("startDay") ? { startDay: optStr(args.startDay) ?? null } : {}),
          ...(has("dueDay") ? { dueDay: optStr(args.dueDay) ?? null } : {}),
          ...(has("costCenter") ? { costCenter: optStr(args.costCenter) ?? null } : {}),
          ...(has("budgetMinor") ? { budgetMinor: nextBudget ?? null, budgetCurrency: nextCur ?? null } : {}),
        },
      },
      stagedRef: { tool: toolName, projectId: p._id, projectName: p.name },
    };
  }

  if (toolName === "add_project_task") {
    const projName = optStr(args.project);
    const stagedProject = projName
      ? staged.find((s) => s.tool === "create_project" && s.projectName?.toLowerCase() === projName.toLowerCase())
      : undefined;
    const p = stagedProject ? null : await resolveProjectDoc(ctx, tenantId, scope, { projectId: optStr(args.projectId), name: projName });
    const title = str(args.title).slice(0, TASK_TITLE_MAX);
    if (!title) throw itamError("BAD_REQUEST", "Task title is required.");
    const dueDay = optStr(args.dueDay);
    if (dueDay && !isDay(dueDay)) throw itamError("BAD_REQUEST", "dueDay must be YYYY-MM-DD.");
    const assignee = optStr(args.assignee) ? await resolvePersonRef(ctx, tenantId, { query: optStr(args.assignee) }) : null;
    if (stagedProject) warnings.push(`Runs after creating project “${stagedProject.projectName}” in an earlier step.`);

    pushDiff(changes, "Task", null, title);
    if (assignee) pushDiff(changes, "Assignee", null, assignee.label);
    if (dueDay) pushDiff(changes, "Due date", null, dueDay);
    if (optStr(args.notes)) pushDiff(changes, "Notes", null, optStr(args.notes));

    const label = p ? (p.code ? `${p.code} · ${p.name}` : p.name) : stagedProject!.projectName!;
    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Add task to “${p?.name ?? stagedProject!.projectName}”`,
        summary: `Add checklist task “${title}” to ${label}.`,
        target: p ? { kind: "project", id: p._id, label } : null,
        changes,
        warnings,
        args: {
          ...(p ? { projectId: p._id } : { projectName: stagedProject!.projectName }),
          title,
          ...(optStr(args.notes) ? { notes: optStr(args.notes) } : {}),
          ...(assignee?.userId ? { assigneeUserId: assignee.userId } : {}),
          ...(assignee?.personId ? { assigneePersonId: assignee.personId } : {}),
          ...(dueDay ? { dueDay } : {}),
        },
      },
      stagedRef: { tool: toolName },
    };
  }

  if (toolName === "complete_project_task") {
    const taskId = ctx.db.normalizeId("projectTasks", str(args.taskId));
    const task = taskId ? await ctx.db.get(taskId) : null;
    if (!task || task.tenantId !== tenantId) throw itamError("NOT_FOUND", "Task was not found.");
    const project = await ctx.db.get(task.projectId);
    if (!project || project.tenantId !== tenantId || !projectInScope(scope, project)) {
      throw itamError("NOT_FOUND", "Project task was not found.");
    }
    const done = optBool(args.done) ?? true;
    pushDiff(changes, "Task", task.done ? "Done" : "Open", done ? "Done" : "Open");
    if (changes.length === 0) throw itamError("BAD_REQUEST", `Task “${task.title}” is already ${done ? "done" : "open"}.`);

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `${done ? "Complete" : "Reopen"} task “${task.title}”`,
        summary: `Mark task “${task.title}” on ${project.name} as ${done ? "done" : "open"}.`,
        target: { kind: "project", id: project._id, label: project.code ? `${project.code} · ${project.name}` : project.name },
        changes,
        warnings,
        args: { taskId: task._id, done },
      },
      stagedRef: { tool: toolName },
    };
  }

  if (toolName === "link_asset_to_project") {
    const p = await resolveProjectDoc(ctx, tenantId, scope, { projectId: optStr(args.projectId), name: optStr(args.project) });
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    const role = (optStr(args.role) ?? "deployed") as ProjectAssetRole;
    const existing = await ctx.db
      .query("projectLinks")
      .withIndex("by_project_kind_target", (q) => q.eq("projectId", p._id).eq("kind", "asset").eq("targetId", asset._id))
      .first();
    if (existing) throw itamError("BAD_REQUEST", `${asset.assetTag} is already linked to ${p.name}.`);

    pushDiff(changes, "Project", null, p.code ? `${p.code} · ${p.name}` : p.name);
    pushDiff(changes, "Asset", null, `${asset.assetTag} · ${asset.name}`);
    pushDiff(changes, "Role", null, role);
    if (optStr(args.note)) pushDiff(changes, "Note", null, optStr(args.note));

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Link ${asset.assetTag} to “${p.name}”`,
        summary: `Link asset ${asset.assetTag} (${asset.name}) to project ${p.name} as ${role}.`,
        target: { kind: "project", id: p._id, label: p.code ? `${p.code} · ${p.name}` : p.name },
        changes,
        warnings,
        args: {
          projectId: p._id,
          assetId: asset._id,
          role,
          ...(optStr(args.note) ? { note: optStr(args.note) } : {}),
        },
      },
      stagedRef: { tool: toolName },
    };
  }

  if (toolName === "create_contract") {
    const name = str(args.name).slice(0, LICENSE_NAME_MAX);
    if (!name) throw itamError("BAD_REQUEST", "Contract name is required.");
    const kind = str(args.kind) as Doc<"contracts">["kind"];
    if (!(CONTRACT_KINDS as readonly string[]).includes(kind)) throw itamError("BAD_REQUEST", "Invalid contract kind.");
    const startDay = optStr(args.startDay);
    const endDay = optStr(args.endDay);
    if (startDay && !isDay(startDay)) throw itamError("BAD_REQUEST", "startDay must be YYYY-MM-DD.");
    if (endDay && !isDay(endDay)) throw itamError("BAD_REQUEST", "endDay must be YYYY-MM-DD.");
    if (startDay && endDay && endDay < startDay) throw itamError("BAD_REQUEST", "End date is before start date.");
    const noticeDays = optNum(args.noticeDays);
    if (noticeDays !== undefined && (!Number.isInteger(noticeDays) || noticeDays < 0 || noticeDays > CONTRACT_NOTICE_MAX_DAYS)) {
      throw itamError("BAD_REQUEST", `noticeDays must be 0 to ${CONTRACT_NOTICE_MAX_DAYS}.`);
    }
    const costMinor = optNum(args.costMinor);
    const currency = optStr(args.currency)?.toUpperCase();
    const moneyErr = validateMoney(costMinor, currency);
    if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);
    const billing = optStr(args.billing) as Doc<"contracts">["billing"] | undefined;
    if (billing && !(LICENSE_BILLING as readonly string[]).includes(billing)) throw itamError("BAD_REQUEST", "Invalid billing cadence.");
    const autoRenews = optBool(args.autoRenews) ?? false;

    pushDiff(changes, "Name", null, name);
    pushDiff(changes, "Kind", null, kind);
    if (optStr(args.vendor)) pushDiff(changes, "Vendor", null, optStr(args.vendor));
    if (optStr(args.reference)) pushDiff(changes, "Reference", null, optStr(args.reference));
    if (startDay) pushDiff(changes, "Start date", null, startDay);
    if (endDay) pushDiff(changes, "End date", null, endDay);
    if (noticeDays !== undefined) pushDiff(changes, "Notice days", null, noticeDays);
    pushDiff(changes, "Auto-renews", null, autoRenews);
    if (costMinor !== undefined && currency) pushDiff(changes, "Cost", null, `${formatMinor(costMinor, currency)}${billing ? ` (${billing})` : ""}`);
    if (optStr(args.notes)) pushDiff(changes, "Notes", null, optStr(args.notes));

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Create contract “${name}”`,
        summary: `Create ${kind} contract “${name}”${optStr(args.vendor) ? ` (${optStr(args.vendor)})` : ""}.`,
        target: null,
        changes,
        warnings,
        args: {
          name,
          kind,
          autoRenews,
          ...(optStr(args.vendor) ? { vendor: optStr(args.vendor) } : {}),
          ...(optStr(args.reference) ? { reference: optStr(args.reference) } : {}),
          ...(startDay ? { startDay } : {}),
          ...(endDay ? { endDay } : {}),
          ...(noticeDays !== undefined ? { noticeDays } : {}),
          ...(costMinor !== undefined ? { costMinor, currency } : {}),
          ...(billing ? { billing } : {}),
          ...(optStr(args.notes) ? { notes: optStr(args.notes) } : {}),
        },
      },
      stagedRef: { tool: toolName },
    };
  }

  if (toolName === "update_contract") {
    const c = await resolveContractDoc(ctx, tenantId, args);
    const has = (k: string) => Object.prototype.hasOwnProperty.call(args, k);
    const nextStart = has("startDay") ? optStr(args.startDay) : c.startDay;
    const nextEnd = has("endDay") ? optStr(args.endDay) : c.endDay;
    if (nextStart && !isDay(nextStart)) throw itamError("BAD_REQUEST", "startDay must be YYYY-MM-DD.");
    if (nextEnd && !isDay(nextEnd)) throw itamError("BAD_REQUEST", "endDay must be YYYY-MM-DD.");
    if (nextStart && nextEnd && nextEnd < nextStart) throw itamError("BAD_REQUEST", "End date is before start date.");
    const nextCost = has("costMinor") ? optNum(args.costMinor) : c.costMinor;
    const nextCur = has("currency") ? optStr(args.currency)?.toUpperCase() : c.currency;
    const moneyErr = validateMoney(nextCost, nextCur);
    if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);

    if (has("name") && optStr(args.name)) pushDiff(changes, "Name", c.name, optStr(args.name));
    if (has("vendor")) pushDiff(changes, "Vendor", c.vendor, optStr(args.vendor));
    if (has("kind") && optStr(args.kind)) pushDiff(changes, "Kind", c.kind, optStr(args.kind));
    if (has("reference")) pushDiff(changes, "Reference", c.reference, optStr(args.reference));
    if (has("startDay")) pushDiff(changes, "Start date", c.startDay, nextStart);
    if (has("endDay")) pushDiff(changes, "End date", c.endDay, nextEnd);
    if (has("noticeDays")) pushDiff(changes, "Notice days", c.noticeDays, optNum(args.noticeDays));
    if (has("autoRenews")) pushDiff(changes, "Auto-renews", c.autoRenews, optBool(args.autoRenews));
    if (has("costMinor") || has("currency")) pushDiff(changes, "Cost", moneyText(c.costMinor, c.currency), moneyText(nextCost, nextCur));
    if (has("billing")) pushDiff(changes, "Billing", c.billing, optStr(args.billing));
    if (has("notes")) pushDiff(changes, "Notes", c.notes, optStr(args.notes));
    if (changes.length === 0) throw itamError("BAD_REQUEST", `No fields on contract “${c.name}” would change.`);

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Update contract “${c.name}”`,
        summary: `Update ${changes.map((x) => x.field.toLowerCase()).join(", ")} on contract ${c.name}.`,
        target: { kind: "contract", id: c._id, label: c.name },
        changes,
        warnings,
        args: {
          contractId: c._id,
          ...(has("name") && optStr(args.name) ? { name: optStr(args.name) } : {}),
          ...(has("vendor") ? { vendor: optStr(args.vendor) ?? null } : {}),
          ...(has("kind") && optStr(args.kind) ? { kind: optStr(args.kind) } : {}),
          ...(has("reference") ? { reference: optStr(args.reference) ?? null } : {}),
          ...(has("startDay") ? { startDay: nextStart ?? null } : {}),
          ...(has("endDay") ? { endDay: nextEnd ?? null } : {}),
          ...(has("noticeDays") ? { noticeDays: optNum(args.noticeDays) ?? null } : {}),
          ...(has("autoRenews") ? { autoRenews: optBool(args.autoRenews) } : {}),
          ...(has("costMinor") ? { costMinor: nextCost ?? null, currency: nextCur ?? null } : {}),
          ...(has("billing") ? { billing: optStr(args.billing) ?? null } : {}),
          ...(has("notes") ? { notes: optStr(args.notes) ?? null } : {}),
        },
      },
      stagedRef: { tool: toolName },
    };
  }

  if (toolName === "create_license") {
    const name = str(args.name).slice(0, LICENSE_NAME_MAX);
    if (!name) throw itamError("BAD_REQUEST", "License name is required.");
    const kind = str(args.kind) as Doc<"softwareLicenses">["kind"];
    if (!(LICENSE_KINDS as readonly string[]).includes(kind)) throw itamError("BAD_REQUEST", "Invalid license kind.");
    const seats = optNum(args.seats);
    if (seats !== undefined && (!Number.isInteger(seats) || seats < 0 || seats > LICENSE_SEATS_MAX)) {
      throw itamError("BAD_REQUEST", "Invalid seats count.");
    }
    const costMinor = optNum(args.costMinor);
    const currency = optStr(args.currency)?.toUpperCase();
    const moneyErr = validateMoney(costMinor, currency);
    if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);
    const billing = optStr(args.billing) as Doc<"softwareLicenses">["billing"] | undefined;
    if (billing && !(LICENSE_BILLING as readonly string[]).includes(billing)) throw itamError("BAD_REQUEST", "Invalid billing cadence.");
    const renewalDay = optStr(args.renewalDay);
    if (renewalDay && !isDay(renewalDay)) throw itamError("BAD_REQUEST", "renewalDay must be YYYY-MM-DD.");
    const autoRenews = optBool(args.autoRenews) ?? false;

    pushDiff(changes, "Name", null, name);
    pushDiff(changes, "Kind", null, kind);
    if (optStr(args.vendor)) pushDiff(changes, "Vendor", null, optStr(args.vendor));
    if (seats !== undefined) pushDiff(changes, "Seats", null, seats);
    if (costMinor !== undefined && currency) pushDiff(changes, "Cost", null, `${formatMinor(costMinor, currency)}${billing ? ` (${billing})` : ""}`);
    if (renewalDay) pushDiff(changes, "Renewal date", null, renewalDay);
    pushDiff(changes, "Auto-renews", null, autoRenews);
    if (optStr(args.notes)) pushDiff(changes, "Notes", null, optStr(args.notes));

    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Create license “${name}”`,
        summary: `Create ${kind} software license “${name}”${optStr(args.vendor) ? ` (${optStr(args.vendor)})` : ""}.`,
        target: null,
        changes,
        warnings,
        args: {
          name,
          kind,
          autoRenews,
          ...(optStr(args.vendor) ? { vendor: optStr(args.vendor) } : {}),
          ...(seats !== undefined ? { seats } : {}),
          ...(costMinor !== undefined ? { costMinor, currency } : {}),
          ...(billing ? { billing } : {}),
          ...(renewalDay ? { renewalDay } : {}),
          ...(optStr(args.notes) ? { notes: optStr(args.notes) } : {}),
        },
      },
      stagedRef: { tool: toolName },
    };
  }

  if (toolName === "schedule_checkout") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    if (asset.status === "assigned" || asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
      throw itamError("BAD_REQUEST", `Asset ${asset.assetTag} is already assigned.`);
    }
    if (asset.scheduledCheckoutId) {
      throw itamError("BAD_REQUEST", `Asset ${asset.assetTag} already has a scheduled checkout hold.`);
    }
    const scheduledDay = str(args.scheduledDay);
    if (!isDay(scheduledDay)) throw itamError("BAD_REQUEST", "scheduledDay must be YYYY-MM-DD.");
    const today = new Date().toISOString().slice(0, 10);
    if (scheduledDay <= today) throw itamError("BAD_REQUEST", "Scheduled checkout date must be in the future.");
    let targetLabel = "";
    const resolvedArgs: Record<string, unknown> = { assetId: asset._id, scheduledDay };
    const locRef = optStr(args.assigneeLocation);
    if (locRef) {
      const loc = await resolveLocationDoc(ctx, tenantId, scope, locRef, true);
      targetLabel = loc!.name;
      resolvedArgs.assigneeLocationId = loc!._id;
    } else {
      const person = await resolvePersonRef(ctx, tenantId, { query: optStr(args.assignee) });
      targetLabel = person.label;
      if (person.userId) resolvedArgs.assigneeUserId = person.userId;
      if (person.personId) resolvedArgs.assigneePersonId = person.personId;
    }
    const note = optStr(args.notes);
    if (note) resolvedArgs.notes = note;
    pushDiff(changes, "Scheduled handover", null, `${scheduledDay} → ${targetLabel}`);
    if (note) pushDiff(changes, "Notes", null, note);
    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Schedule checkout for ${asset.assetTag}`,
        summary: `Hold ${asset.assetTag} (${asset.name}) for ${targetLabel} on ${scheduledDay}.`,
        target: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
        changes,
        warnings,
        args: resolvedArgs,
      },
      stagedRef: { tool: toolName, assetId: asset._id, assetTag: asset.assetTag },
    };
  }

  if (toolName === "reserve_loaner") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    const pool = await ctx.db
      .query("loanerAssets")
      .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
      .first();
    if (!pool || pool.tenantId !== tenantId) {
      throw itamError("BAD_REQUEST", `Asset ${asset.assetTag} is not in the loaner pool.`);
    }
    const startDay = str(args.startDay);
    const endDay = str(args.endDay);
    if (!isDay(startDay) || !isDay(endDay) || endDay < startDay) {
      throw itamError("BAD_REQUEST", "Provide valid YYYY-MM-DD startDay and endDay (endDay >= startDay).");
    }
    const borrowerRef = optStr(args.borrower);
    const borrower = borrowerRef
      ? await resolvePersonRef(ctx, tenantId, { query: borrowerRef })
      : { userId: access.user._id, personId: undefined, label: access.user.displayName, email: access.user.email ?? null };
    const purpose = optStr(args.purpose);
    pushDiff(changes, "Borrower", null, borrower.label);
    pushDiff(changes, "Loan window", null, `${startDay} to ${endDay}`);
    if (purpose) pushDiff(changes, "Purpose", null, purpose);
    return {
      proposal: {
        id: actionId,
        tool: toolName,
        title: `Reserve loaner ${asset.assetTag}`,
        summary: `Reserve loaner ${asset.assetTag} for ${borrower.label} from ${startDay} to ${endDay}.`,
        target: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
        changes,
        warnings,
        args: {
          assetId: asset._id,
          startDay,
          endDay,
          ...(borrower.userId ? { userId: borrower.userId } : {}),
          ...(borrower.personId ? { personId: borrower.personId } : {}),
          borrowerName: borrower.label,
          ...(purpose ? { purpose } : {}),
        },
      },
      stagedRef: { tool: toolName, assetId: asset._id, assetTag: asset.assetTag },
    };
  }

  // update_license
  const lic = await resolveLicenseDoc(ctx, tenantId, args);
  const has = (k: string) => Object.prototype.hasOwnProperty.call(args, k);
  const nextSeats = has("seats") ? optNum(args.seats) : lic.seats;
  if (nextSeats !== undefined && (!Number.isInteger(nextSeats) || nextSeats < 0 || nextSeats > LICENSE_SEATS_MAX)) {
    throw itamError("BAD_REQUEST", "Invalid seats count.");
  }
  const nextCost = has("costMinor") ? optNum(args.costMinor) : lic.costMinor;
  const nextCur = has("currency") ? optStr(args.currency)?.toUpperCase() : lic.currency;
  const moneyErr = validateMoney(nextCost, nextCur);
  if (moneyErr) throw itamError("BAD_REQUEST", moneyErr);
  const nextRenewal = has("renewalDay") ? optStr(args.renewalDay) : lic.renewalDay;
  if (nextRenewal && !isDay(nextRenewal)) throw itamError("BAD_REQUEST", "renewalDay must be YYYY-MM-DD.");

  if (has("name") && optStr(args.name)) pushDiff(changes, "Name", lic.name, optStr(args.name));
  if (has("vendor")) pushDiff(changes, "Vendor", lic.vendor, optStr(args.vendor));
  if (has("kind") && optStr(args.kind)) pushDiff(changes, "Kind", lic.kind, optStr(args.kind));
  if (has("seats")) pushDiff(changes, "Seats", lic.seats, nextSeats);
  if (has("costMinor") || has("currency")) pushDiff(changes, "Cost", moneyText(lic.costMinor, lic.currency), moneyText(nextCost, nextCur));
  if (has("billing")) pushDiff(changes, "Billing", lic.billing, optStr(args.billing));
  if (has("renewalDay")) pushDiff(changes, "Renewal date", lic.renewalDay, nextRenewal);
  if (has("autoRenews")) pushDiff(changes, "Auto-renews", lic.autoRenews, optBool(args.autoRenews));
  if (has("notes")) pushDiff(changes, "Notes", lic.notes, optStr(args.notes));
  if (changes.length === 0) throw itamError("BAD_REQUEST", `No fields on license “${lic.name}” would change.`);

  return {
    proposal: {
      id: actionId,
      tool: toolName,
      title: `Update license “${lic.name}”`,
      summary: `Update ${changes.map((x) => x.field.toLowerCase()).join(", ")} on license ${lic.name}.`,
      target: { kind: "license", id: lic._id, label: lic.name },
      changes,
      warnings,
      args: {
        licenseId: lic._id,
        ...(has("name") && optStr(args.name) ? { name: optStr(args.name) } : {}),
        ...(has("vendor") ? { vendor: optStr(args.vendor) ?? null } : {}),
        ...(has("kind") && optStr(args.kind) ? { kind: optStr(args.kind) } : {}),
        ...(has("seats") ? { seats: nextSeats ?? null } : {}),
        ...(has("costMinor") ? { costMinor: nextCost ?? null, currency: nextCur ?? null } : {}),
        ...(has("billing") ? { billing: optStr(args.billing) ?? null } : {}),
        ...(has("renewalDay") ? { renewalDay: nextRenewal ?? null } : {}),
        ...(has("autoRenews") ? { autoRenews: optBool(args.autoRenews) } : {}),
        ...(has("notes") ? { notes: optStr(args.notes) ?? null } : {}),
      },
    },
    stagedRef: { tool: toolName },
  };
}

/* ----------------------------- plan lifecycle ----------------------------- */

function presentPlan(row: Doc<"gusActionPlans">): GusPlanSummary {
  let actions: GusProposedAction[] = [];
  let results: GusActionOutcome[] = [];
  try {
    actions = JSON.parse(row.actionsJson) as GusProposedAction[];
  } catch {
    actions = [];
  }
  if (row.resultsJson) {
    try {
      results = JSON.parse(row.resultsJson) as GusActionOutcome[];
    } catch {
      results = [];
    }
  }
  const status: GusPlanStatus = row.status === "pending" && Date.now() > row.expiresAt ? "expired" : row.status;
  return {
    planId: row._id,
    status,
    summary: row.summary,
    actions,
    results,
    error: row.error ?? null,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    decidedAt: row.decidedAt ?? null,
  };
}

export const createPlan = internalMutation({
  args: {
    ...binding,
    summary: v.string(),
    actionsJson: v.string(),
  },
  handler: async (ctx, { tenantId, userId, version, summary, actionsJson }) => {
    const access = await accessFor(ctx);
    const state = await aiSettingsRow(ctx, access.company._id);
    if (
      access.company._id !== tenantId ||
      access.user._id !== userId ||
      !state?.askNidus ||
      !state?.askNidusActions ||
      state.updatedAt !== version
    ) {
      throw itamError("FORBIDDEN", "GUS actions are not enabled for this session.");
    }
    const parsed = JSON.parse(actionsJson) as GusProposedAction[];
    const bounded = parsed.slice(0, GUS_MAX_PROPOSED_ACTIONS);
    const now = Date.now();
    const planId = await ctx.db.insert("gusActionPlans", {
      tenantId,
      requestedByUserId: userId,
      status: "pending",
      summary: summary.slice(0, 300),
      actionsJson: JSON.stringify(bounded),
      expiresAt: now + GUS_PLAN_TTL_MS,
      createdAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: userId,
      action: "gus.plan_proposed",
      entityTable: "gusActionPlans",
      entityId: planId,
      afterJson: JSON.stringify({
        actionCount: bounded.length,
        tools: bounded.map((a) => a.tool),
      }),
    });
    const row = (await ctx.db.get(planId))!;
    return { planId, plan: presentPlan(row) };
  },
});

export const getPlan = query({
  args: { planId: v.id("gusActionPlans") },
  handler: async (ctx, { planId }): Promise<GusPlanSummary | null> => {
    const access = await accessFor(ctx);
    const row = await ctx.db.get(planId);
    if (!row || row.tenantId !== access.company._id || row.requestedByUserId !== access.user._id) {
      return null;
    }
    return presentPlan(row);
  },
});

export const cancelPlan = mutation({
  args: { planId: v.id("gusActionPlans") },
  handler: async (ctx, { planId }) => {
    const access = await accessFor(ctx);
    const row = await ctx.db.get(planId);
    if (!row || row.tenantId !== access.company._id || row.requestedByUserId !== access.user._id) {
      throw itamError("NOT_FOUND", "Action plan was not found.");
    }
    if (row.status !== "pending") {
      return { ok: true, plan: presentPlan(row) };
    }
    const now = Date.now();
    await ctx.db.patch(row._id, { status: "cancelled", decidedAt: now });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "gus.plan_cancelled",
      entityTable: "gusActionPlans",
      entityId: row._id,
    });
    return { ok: true, plan: presentPlan((await ctx.db.get(row._id))!) };
  },
});

/**
 * Atomically executes user-approved actions from a pending GUS plan after
 * re-verifying company status, plan ownership, expiration, `askNidusActions`,
 * live permissions, enabled modules, and location scope. Any failure rolls back
 * the entire mutation so no partial multi-step state is ever committed.
 */
export const approvePlan = mutation({
  args: {
    planId: v.id("gusActionPlans"),
    selectedActionIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { planId, selectedActionIds }) => {
    const access = await accessFor(ctx);
    const tenantId = access.company._id;
    const row = await ctx.db.get(planId);
    if (!row || row.tenantId !== tenantId || row.requestedByUserId !== access.user._id) {
      throw itamError("NOT_FOUND", "Action plan was not found.");
    }
    if (row.status !== "pending") {
      throw itamError("CONFLICT", `This action plan is already ${row.status}.`);
    }
    const now = Date.now();
    if (now > row.expiresAt) {
      throw itamError("BAD_REQUEST", "This action proposal expired. Ask GUS to draft it again.");
    }
    const state = await aiSettingsRow(ctx, tenantId);
    if (!state?.askNidus || !state?.askNidusActions) {
      throw itamError("FORBIDDEN", "GUS actions were turned off. Nothing was applied.");
    }

    const actions = JSON.parse(row.actionsJson) as GusProposedAction[];
    const selectedSet = selectedActionIds ? new Set(selectedActionIds) : null;
    const toRun = selectedSet ? actions.filter((a) => selectedSet.has(a.id)) : actions;
    if (toRun.length === 0) {
      throw itamError("BAD_REQUEST", "Select at least one action to approve, or cancel the proposal.");
    }

    const outcomes: GusActionOutcome[] = [];
    for (const action of actions) {
      if (selectedSet && !selectedSet.has(action.id)) {
        outcomes.push({
          actionId: action.id,
          tool: action.tool,
          title: action.title,
          status: "skipped",
          message: "Skipped by user",
          record: action.target,
        });
        continue;
      }
      await verifyToolAccess(ctx, access, action.tool, true);
      const outcome = await executeApprovedAction(ctx, access, action);
      outcomes.push(outcome);
    }

    await ctx.db.patch(row._id, {
      status: "applied",
      resultsJson: JSON.stringify(outcomes),
      error: undefined,
      decidedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "gus.plan_applied",
      entityTable: "gusActionPlans",
      entityId: row._id,
      afterJson: JSON.stringify({
        applied: outcomes.filter((o) => o.status === "applied").length,
        skipped: outcomes.filter((o) => o.status === "skipped").length,
      }),
    });

    const updated = (await ctx.db.get(row._id))!;
    return { ok: true, plan: presentPlan(updated) };
  },
});

async function executeApprovedAction(
  ctx: MutationCtx,
  access: Awaited<ReturnType<typeof accessFor>>,
  action: GusProposedAction,
): Promise<GusActionOutcome> {
  const tenantId = access.company._id;
  const user = access.user;
  const scope = access.scope;
  const args = action.args;
  const actor = { company: access.company, user, scope };

  if (action.tool === "create_asset") {
    const serials = Array.isArray(args.serials)
      ? args.serials.filter((s): s is string => typeof s === "string").map((serialRaw, i) => ({ serialRaw, isPrimary: i === 0 }))
      : [];
    const costMinor = optNum(args.purchaseCostMinor);
    const created = await createAssetAs(ctx, actor, {
      assetTag: str(args.assetTag),
      categoryId: args.categoryId as Id<"categories">,
      name: str(args.name),
      make: optStr(args.make),
      model: optStr(args.model),
      condition: (optStr(args.condition) ?? "good") as CreateAssetArgs["condition"],
      status: (optStr(args.status) ?? "in_stock") as CreateAssetArgs["status"],
      locationId: optStr(args.locationId) as Id<"locations"> | undefined,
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
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Created asset ${saved.assetTag} (${saved.name}).`,
      record: { kind: "asset", id: saved._id, label: `${saved.assetTag} · ${saved.name}` },
    };
  }

  if (action.tool === "update_asset") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    const currentSerials = await ctx.db.query("assetSerials").withIndex("by_asset", (q) => q.eq("assetId", asset._id)).take(20);
    const has = (k: string) => Object.prototype.hasOwnProperty.call(args, k);
    await updateAssetAs(ctx, actor, {
      assetId: asset._id,
      assetTag: optStr(args.newAssetTag) ?? asset.assetTag,
      categoryId: (optStr(args.categoryId) as Id<"categories"> | undefined) ?? asset.categoryId,
      name: optStr(args.name) ?? asset.name,
      make: has("make") ? optStr(args.make) : asset.make,
      model: has("model") ? optStr(args.model) : asset.model,
      condition: (optStr(args.condition) ?? asset.condition) as UpdateAssetArgs["condition"],
      status: (optStr(args.status) ?? asset.status) as UpdateAssetArgs["status"],
      locationId: has("locationId") ? (optStr(args.locationId) as Id<"locations"> | undefined) : asset.locationId,
      purchaseDate: has("purchaseDate") ? isoToMs(args.purchaseDate, "purchaseDate") : asset.purchaseDate,
      ...(has("purchaseCostMinor")
        ? { purchaseCostMinor: optNum(args.purchaseCostMinor), purchaseCurrency: optStr(args.purchaseCurrency) }
        : { purchaseCostMinor: asset.purchaseCostMinor, purchaseCurrency: asset.purchaseCurrency }),
      vendor: has("vendor") ? optStr(args.vendor) : asset.vendor,
      ...(has("costCenter") ? { costCenter: optStr(args.costCenter) ?? null } : {}),
      warrantyExpiresAt: has("warrantyExpires") ? isoToMs(args.warrantyExpires, "warrantyExpires") : asset.warrantyExpiresAt,
      notes: has("notes") ? optStr(args.notes) : asset.notes,
      serials: currentSerials.map((s) => ({ serialRaw: s.serialRaw, isPrimary: s.isPrimary })),
      customFields: asset.customFields,
    });
    const updated = (await ctx.db.get(asset._id))!;
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Updated asset ${updated.assetTag}.`,
      record: { kind: "asset", id: updated._id, label: `${updated.assetTag} · ${updated.name}` },
    };
  }

  if (action.tool === "assign_asset") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    const locIdStr = optStr(args.assigneeLocationId);
    if (locIdStr) {
      const locId = ctx.db.normalizeId("locations", locIdStr);
      const loc = locId ? await ctx.db.get(locId) : null;
      if (!loc || loc.tenantId !== tenantId || loc.isArchived || !inScope(scope, loc._id)) {
        throw itamError("NOT_FOUND", "Target location is no longer accessible.");
      }
      if (asset.isArchived) throw itamError("BAD_REQUEST", "Archived assets cannot be assigned.");
      if (asset.status === "retired" || asset.status === "lost" || asset.status === "in_repair") {
        throw itamError("BAD_REQUEST", `Assets marked ${asset.status.replace("_", " ")} cannot be assigned.`);
      }
      if (asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
        throw itamError("BAD_REQUEST", "Return the asset before assigning it again.");
      }
      if (asset.scheduledCheckoutId) throw itamError("BAD_REQUEST", "Asset is held for a scheduled checkout.");
      const now = Date.now();
      const assignmentId = await ctx.db.insert("custodyAssignments", {
        tenantId,
        assetId: asset._id,
        assigneeLocationId: loc._id,
        assignedByUserId: user._id,
        status: "active",
        assignedAt: now,
        suggestedFromIntune: false,
        acknowledgedAt: now,
        locationId: loc._id,
        ...(optStr(args.notes) ? { notes: optStr(args.notes)!.slice(0, 400) } : {}),
      });
      await ctx.db.patch(asset._id, { assigneeLocationId: loc._id, locationId: loc._id, status: "assigned", updatedAt: now });
      if (asset.locationId !== loc._id) {
        await ctx.db.insert("assetTransfers", {
          tenantId,
          assetId: asset._id,
          toLocationId: loc._id,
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
        afterJson: JSON.stringify({ status: "assigned", assigneeLocationId: loc._id, assignmentId, via: "gus" }),
      });
      return {
        actionId: action.id,
        tool: action.tool,
        title: action.title,
        status: "applied",
        message: `Assigned ${asset.assetTag} to ${loc.name}.`,
        record: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
      };
    }

    await assignAsset(
      ctx,
      access as unknown as Parameters<typeof assignAsset>[1],
      {
        assetId: asset._id,
        ...(optStr(args.assigneeUserId) ? { assigneeId: optStr(args.assigneeUserId) as Id<"users"> } : {}),
        ...(optStr(args.assigneePersonId) ? { assigneePersonId: optStr(args.assigneePersonId) as Id<"directoryPeople"> } : {}),
        ...(optStr(args.notes) ? { notes: optStr(args.notes) } : {}),
      },
      { inCart: false, requestReceipt: false },
    );
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Assigned ${asset.assetTag}.`,
      record: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
    };
  }

  if (action.tool === "return_asset") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    const active = await ctx.db
      .query("custodyAssignments")
      .withIndex("by_company_asset_status", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id).eq("status", "active"))
      .first();
    if (!active) throw itamError("BAD_REQUEST", `${asset.assetTag} no longer has an active assignment.`);
    const locId = optStr(args.locationId) ? ctx.db.normalizeId("locations", optStr(args.locationId)!) ?? undefined : undefined;
    if (locId && !inScope(scope, locId)) throw itamError("FORBIDDEN", "Destination location is outside your scope.");
    const cond = optStr(args.returnCondition) as AssetCondition | undefined;
    const now = Date.now();
    await ctx.db.patch(active._id, {
      status: "returned",
      returnedAt: now,
      ...(cond ? { returnCondition: cond } : {}),
      ...(optStr(args.notes) ? { notes: optStr(args.notes)!.slice(0, 400) } : {}),
      ...(locId ? { locationId: locId } : {}),
    });
    const pendingAcks = await ctx.db.query("acknowledgments").withIndex("by_assignment", (q) => q.eq("custodyAssignmentId", active._id)).take(20);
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
      afterJson: JSON.stringify({ status: "in_stock", assignmentId: active._id, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Returned ${asset.assetTag} to stock.`,
      record: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
    };
  }

  if (action.tool === "move_stock") {
    const item = await resolveStockItemDoc(ctx, tenantId, args);
    await applyStockMovement(ctx, {
      tenantId,
      actorUserId: user._id,
      stockItemId: item._id,
      movementType: str(args.movementType) as StockMovementType,
      quantity: optNum(args.quantity)!,
      fromLocationId: optStr(args.fromLocationId) as Id<"locations"> | undefined,
      toLocationId: optStr(args.toLocationId) as Id<"locations"> | undefined,
      recipientUserId: optStr(args.recipientUserId) as Id<"users"> | undefined,
      recipientPersonId: optStr(args.recipientPersonId) as Id<"directoryPeople"> | undefined,
      projectId: optStr(args.projectId) as Id<"projects"> | undefined,
      reason: optStr(args.reason),
      ...(scope.all ? {} : { scope }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Recorded ${str(args.movementType)} of ${String(args.quantity)} ${item.unit} for ${item.name}.`,
      record: { kind: "stock", id: item._id, label: `${item.sku} · ${item.name}` },
    };
  }

  if (action.tool === "open_repair") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    if (asset.status === "retired") throw itamError("BAD_REQUEST", `${asset.assetTag} is retired.`);
    const kind = (optStr(args.kind) ?? "repair") as Doc<"maintenanceRecords">["kind"];
    const title = str(args.title).slice(0, 160);
    const markInRepair = optBool(args.markInRepair) === true;
    let previousStatus: AssetStatus | undefined;
    if (markInRepair) {
      if (asset.status === "assigned" || asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
        throw itamError("BAD_REQUEST", `Return ${asset.assetTag} before marking it in repair.`);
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
      afterJson: JSON.stringify({ recordId, kind, title, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Opened ${kind} “${title}” on ${asset.assetTag}.`,
      record: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
    };
  }

  if (action.tool === "close_repair") {
    const id = ctx.db.normalizeId("maintenanceRecords", str(args.recordId));
    const record = id ? await ctx.db.get(id) : null;
    if (!record || record.tenantId !== tenantId) throw itamError("NOT_FOUND", "Repair record was not found.");
    const asset = await ctx.db.get(record.assetId);
    if (!asset || asset.tenantId !== tenantId || !inScope(scope, asset.locationId)) {
      throw itamError("NOT_FOUND", "Repair record is outside your location scope.");
    }
    if (record.status !== "open") throw itamError("BAD_REQUEST", "Repair record is already closed.");
    const outcome = str(args.outcome) as "done" | "cancelled";
    const costMinor = optNum(args.costMinor);
    const currency = optStr(args.currency)?.toUpperCase();
    const now = Date.now();
    await ctx.db.patch(record._id, {
      status: outcome,
      ...(optStr(args.resolution) ? { resolution: optStr(args.resolution)!.slice(0, NOTES_MAX) } : {}),
      ...(costMinor !== undefined ? { costMinor, currency } : {}),
      closedAt: now,
      closedByUserId: user._id,
    });
    if (record.previousStatus && asset.status === "in_repair") {
      await ctx.db.patch(asset._id, { status: record.previousStatus as AssetStatus, updatedAt: now });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: user._id,
      action: `maintenance.${outcome}`,
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({ recordId: record._id, outcome, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Marked repair “${record.title}” as ${outcome}.`,
      record: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
    };
  }

  if (action.tool === "create_project") {
    const name = str(args.name).slice(0, PROJECT_NAME_MAX);
    const code = optStr(args.code);
    if (code) {
      const dup = await ctx.db
        .query("projects")
        .withIndex("by_company_and_code", (q) => q.eq("tenantId", tenantId).eq("code", code))
        .first();
      if (dup && !dup.isArchived) throw itamError("BAD_REQUEST", `Project code ${code} is already in use.`);
    }
    const status = (optStr(args.status) ?? "planned") as ProjectStatus;
    const description = optStr(args.description)?.slice(0, PROJECT_DESCRIPTION_MAX);
    const costCenter = optStr(args.costCenter) ? (normalizeCostCenter(optStr(args.costCenter)!) ?? undefined) : undefined;
    const locationIds: Id<"locations">[] = [];
    if (Array.isArray(args.locationIds)) {
      for (const rawId of args.locationIds) {
        const id = typeof rawId === "string" ? ctx.db.normalizeId("locations", rawId) : null;
        if (!id) continue;
        if (!inScope(scope, id)) throw itamError("FORBIDDEN", "A project location is outside your location scope.");
        if (!locationIds.includes(id)) locationIds.push(id);
      }
    }
    if (!scope.all && !locationIds.some((id) => scope.ids.has(id))) {
      throw itamError("FORBIDDEN", "Add at least one of your locations to the project.");
    }
    const budgetMinor = optNum(args.budgetMinor);
    const budgetCurrency = optStr(args.budgetCurrency)?.toUpperCase();
    const now = Date.now();
    const projectId = await ctx.db.insert("projects", {
      tenantId,
      name,
      ...(code ? { code } : {}),
      ...(description ? { description } : {}),
      status,
      ...(optStr(args.ownerUserId) ? { ownerUserId: optStr(args.ownerUserId) as Id<"users"> } : {}),
      members: [],
      ...(optStr(args.startDay) ? { startDay: optStr(args.startDay) } : {}),
      ...(optStr(args.dueDay) ? { dueDay: optStr(args.dueDay) } : {}),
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
      afterJson: JSON.stringify({ name, code: code ?? null, status, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Created project “${name}”.`,
      record: { kind: "project", id: projectId, label: code ? `${code} · ${name}` : name },
    };
  }

  if (action.tool === "update_project") {
    const p = await resolveProjectDoc(ctx, tenantId, scope, { projectId: optStr(args.projectId) });
    const has = (k: string) => Object.prototype.hasOwnProperty.call(args, k);
    const name = has("name") && optStr(args.name) ? optStr(args.name)!.slice(0, PROJECT_NAME_MAX) : p.name;
    const description = has("description") ? optStr(args.description)?.slice(0, PROJECT_DESCRIPTION_MAX) : p.description;
    const status = (optStr(args.status) ?? p.status) as ProjectStatus;
    const startDay = has("startDay") ? optStr(args.startDay) : p.startDay;
    const dueDay = has("dueDay") ? optStr(args.dueDay) : p.dueDay;
    const costCenter = has("costCenter")
      ? optStr(args.costCenter)
        ? (normalizeCostCenter(optStr(args.costCenter)!) ?? undefined)
        : undefined
      : p.costCenter;
    const budgetMinor = has("budgetMinor") ? optNum(args.budgetMinor) : p.budgetMinor;
    const budgetCurrency = has("budgetCurrency") ? optStr(args.budgetCurrency)?.toUpperCase() : p.budgetCurrency;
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
      afterJson: JSON.stringify({ name, status, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Updated project “${name}”.`,
      record: { kind: "project", id: p._id, label: p.code ? `${p.code} · ${name}` : name },
    };
  }

  if (action.tool === "add_project_task") {
    const p = await resolveProjectDoc(ctx, tenantId, scope, {
      projectId: optStr(args.projectId),
      name: optStr(args.projectName),
    });
    const title = str(args.title).slice(0, TASK_TITLE_MAX);
    const existing = await ctx.db
      .query("projectTasks")
      .withIndex("by_project_and_sort", (q) => q.eq("projectId", p._id))
      .take(PROJECT_TASKS_MAX);
    if (existing.length >= PROJECT_TASKS_MAX) throw itamError("BAD_REQUEST", "Project reached its task limit.");
    const now = Date.now();
    const sortKey = (existing[existing.length - 1]?.sortKey ?? 0) + 100;
    const taskId = await ctx.db.insert("projectTasks", {
      tenantId,
      projectId: p._id,
      title,
      ...(optStr(args.notes) ? { notes: optStr(args.notes)!.slice(0, NOTES_MAX) } : {}),
      ...(optStr(args.assigneeUserId) ? { assigneeUserId: optStr(args.assigneeUserId) as Id<"users"> } : {}),
      ...(optStr(args.assigneePersonId) ? { assigneePersonId: optStr(args.assigneePersonId) as Id<"directoryPeople"> } : {}),
      ...(optStr(args.dueDay) ? { dueDay: optStr(args.dueDay) } : {}),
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
      afterJson: JSON.stringify({ taskId, title, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Added task “${title}” to ${p.name}.`,
      record: { kind: "project", id: p._id, label: p.code ? `${p.code} · ${p.name}` : p.name },
    };
  }

  if (action.tool === "complete_project_task") {
    const id = ctx.db.normalizeId("projectTasks", str(args.taskId));
    const task = id ? await ctx.db.get(id) : null;
    if (!task || task.tenantId !== tenantId) throw itamError("NOT_FOUND", "Task was not found.");
    const p = await ctx.db.get(task.projectId);
    if (!p || p.tenantId !== tenantId || !projectInScope(scope, p)) throw itamError("NOT_FOUND", "Project was not found.");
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
      entityId: p._id,
      afterJson: JSON.stringify({ taskId: task._id, done, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Marked “${task.title}” as ${done ? "done" : "open"}.`,
      record: { kind: "project", id: p._id, label: p.code ? `${p.code} · ${p.name}` : p.name },
    };
  }

  if (action.tool === "link_asset_to_project") {
    const p = await resolveProjectDoc(ctx, tenantId, scope, { projectId: optStr(args.projectId) });
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    const role = (optStr(args.role) ?? "deployed") as ProjectAssetRole;
    const existing = await ctx.db
      .query("projectLinks")
      .withIndex("by_project_kind_target", (q) => q.eq("projectId", p._id).eq("kind", "asset").eq("targetId", asset._id))
      .first();
    if (!existing) {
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
        afterJson: JSON.stringify({ linkId, assetId: asset._id, assetTag: asset.assetTag, role, via: "gus" }),
      });
    }
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Linked ${asset.assetTag} to ${p.name}.`,
      record: { kind: "project", id: p._id, label: p.code ? `${p.code} · ${p.name}` : p.name },
    };
  }

  if (action.tool === "create_contract") {
    const name = str(args.name).slice(0, LICENSE_NAME_MAX);
    const kind = str(args.kind) as Doc<"contracts">["kind"];
    const costMinor = optNum(args.costMinor);
    const currency = optStr(args.currency)?.toUpperCase();
    const billing = optStr(args.billing) as Doc<"contracts">["billing"] | undefined;
    const now = Date.now();
    const contractId = await ctx.db.insert("contracts", {
      tenantId,
      name,
      ...(optStr(args.vendor) ? { vendor: optStr(args.vendor)!.slice(0, 120) } : {}),
      kind,
      ...(optStr(args.reference) ? { reference: optStr(args.reference)!.slice(0, 120) } : {}),
      ...(optStr(args.startDay) ? { startDay: optStr(args.startDay) } : {}),
      ...(optStr(args.endDay) ? { endDay: optStr(args.endDay) } : {}),
      ...(optNum(args.noticeDays) !== undefined ? { noticeDays: Math.floor(optNum(args.noticeDays)!) } : {}),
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
      afterJson: JSON.stringify({ name, kind, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Created contract “${name}”.`,
      record: { kind: "contract", id: contractId, label: name },
    };
  }

  if (action.tool === "update_contract") {
    const c = await resolveContractDoc(ctx, tenantId, args);
    const has = (k: string) => Object.prototype.hasOwnProperty.call(args, k);
    const name = has("name") && optStr(args.name) ? optStr(args.name)!.slice(0, LICENSE_NAME_MAX) : c.name;
    await ctx.db.patch(c._id, {
      name,
      ...(has("vendor") ? { vendor: optStr(args.vendor)?.slice(0, 120) } : {}),
      ...(has("kind") && optStr(args.kind) ? { kind: optStr(args.kind) as Doc<"contracts">["kind"] } : {}),
      ...(has("reference") ? { reference: optStr(args.reference)?.slice(0, 120) } : {}),
      ...(has("startDay") ? { startDay: optStr(args.startDay) } : {}),
      ...(has("endDay") ? { endDay: optStr(args.endDay) } : {}),
      ...(has("noticeDays") ? { noticeDays: optNum(args.noticeDays) } : {}),
      ...(has("autoRenews") ? { autoRenews: optBool(args.autoRenews) ?? c.autoRenews } : {}),
      ...(has("costMinor") ? { costMinor: optNum(args.costMinor), currency: optStr(args.currency)?.toUpperCase() } : {}),
      ...(has("billing") ? { billing: optStr(args.billing) as Doc<"contracts">["billing"] | undefined } : {}),
      ...(has("notes") ? { notes: optStr(args.notes)?.slice(0, NOTES_MAX) } : {}),
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: user._id,
      action: "contract.updated",
      entityTable: "contracts",
      entityId: c._id,
      afterJson: JSON.stringify({ name, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Updated contract “${name}”.`,
      record: { kind: "contract", id: c._id, label: name },
    };
  }

  if (action.tool === "create_license") {
    const name = str(args.name).slice(0, LICENSE_NAME_MAX);
    const kind = str(args.kind) as Doc<"softwareLicenses">["kind"];
    const costMinor = optNum(args.costMinor);
    const currency = optStr(args.currency)?.toUpperCase();
    const billing = optStr(args.billing) as Doc<"softwareLicenses">["billing"] | undefined;
    const now = Date.now();
    const licenseId = await ctx.db.insert("softwareLicenses", {
      tenantId,
      name,
      ...(optStr(args.vendor) ? { vendor: optStr(args.vendor)!.slice(0, LICENSE_NAME_MAX) } : {}),
      kind,
      ...(optNum(args.seats) !== undefined ? { seats: Math.floor(optNum(args.seats)!) } : {}),
      ...(costMinor !== undefined ? { costMinor, currency } : {}),
      ...(billing ? { billing } : {}),
      ...(optStr(args.renewalDay) ? { renewalDay: optStr(args.renewalDay) } : {}),
      autoRenews: optBool(args.autoRenews) ?? false,
      ...(optStr(args.notes) ? { notes: optStr(args.notes)!.slice(0, NOTES_MAX) } : {}),
      seatsUsed: 0,
      seatCountVerified: true,
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: user._id,
      action: "license.created",
      entityTable: "softwareLicenses",
      entityId: licenseId,
      afterJson: JSON.stringify({ name, kind, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Created software license “${name}”.`,
      record: { kind: "license", id: licenseId, label: name },
    };
  }

  if (action.tool === "schedule_checkout") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    if (asset.status === "assigned" || asset.assigneeId || asset.assigneePersonId || asset.assigneeLocationId) {
      throw itamError("CONFLICT", `Asset ${asset.assetTag} is already assigned.`);
    }
    if (asset.scheduledCheckoutId) {
      throw itamError("CONFLICT", `Asset ${asset.assetTag} already has a scheduled checkout.`);
    }
    const startDay = str(args.scheduledDay);
    const dueAt = Date.parse(`${startDay}T00:00:00.000Z`);
    const assigneeUserId = optStr(args.assigneeUserId)
      ? ctx.db.normalizeId("users", optStr(args.assigneeUserId)!) ?? undefined
      : undefined;
    const assigneePersonId = optStr(args.assigneePersonId)
      ? ctx.db.normalizeId("directoryPeople", optStr(args.assigneePersonId)!) ?? undefined
      : undefined;
    const assigneeLocationId = optStr(args.assigneeLocationId)
      ? ctx.db.normalizeId("locations", optStr(args.assigneeLocationId)!) ?? undefined
      : undefined;
    const now = Date.now();
    const holdId = await ctx.db.insert("scheduledCheckouts", {
      tenantId,
      assetId: asset._id,
      ...(assigneeUserId ? { assigneeId: assigneeUserId } : {}),
      ...(assigneePersonId ? { assigneePersonId } : {}),
      ...(assigneeLocationId ? { assigneeLocationId } : {}),
      startDay,
      dueAt: Number.isFinite(dueAt) ? dueAt : now,
      status: "scheduled",
      ...(optStr(args.notes) ? { notes: optStr(args.notes)!.slice(0, NOTES_MAX) } : {}),
      scheduledByUserId: user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(asset._id, { scheduledCheckoutId: holdId, updatedAt: now });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: user._id,
      action: "custody.checkout_scheduled",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({ scheduledCheckoutId: holdId, startDay, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Scheduled checkout of ${asset.assetTag} for ${startDay}.`,
      record: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
    };
  }

  if (action.tool === "reserve_loaner") {
    const asset = await resolveAssetDoc(ctx, tenantId, scope, args);
    const startAt = Date.parse(`${str(args.startDay)}T09:00:00.000Z`);
    const endAt = Date.parse(`${str(args.endDay)}T17:00:00.000Z`);
    const borrowerUserId = optStr(args.userId) ? ctx.db.normalizeId("users", optStr(args.userId)!) ?? undefined : undefined;
    const borrowerPersonId = optStr(args.personId)
      ? ctx.db.normalizeId("directoryPeople", optStr(args.personId)!) ?? undefined
      : undefined;
    const borrowerName = str(args.borrowerName) || user.displayName;
    const now = Date.now();
    const loanId = await ctx.db.insert("loans", {
      tenantId,
      assetId: asset._id,
      ...(borrowerUserId ? { userId: borrowerUserId } : {}),
      ...(borrowerPersonId ? { personId: borrowerPersonId } : {}),
      borrowerName,
      startAt,
      endAt,
      status: "reserved",
      ...(optStr(args.purpose) ? { purpose: optStr(args.purpose)!.slice(0, 200) } : {}),
      createdByUserId: user._id,
      createdAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: user._id,
      action: "loan.reserved",
      entityTable: "assets",
      entityId: asset._id,
      afterJson: JSON.stringify({ loanId, borrowerName, startDay: args.startDay, endDay: args.endDay, via: "gus" }),
    });
    return {
      actionId: action.id,
      tool: action.tool,
      title: action.title,
      status: "applied",
      message: `Reserved loaner ${asset.assetTag} for ${borrowerName}.`,
      record: { kind: "asset", id: asset._id, label: `${asset.assetTag} · ${asset.name}` },
    };
  }

  // update_license
  const lic = await resolveLicenseDoc(ctx, tenantId, args);
  const has = (k: string) => Object.prototype.hasOwnProperty.call(args, k);
  const name = has("name") && optStr(args.name) ? optStr(args.name)!.slice(0, LICENSE_NAME_MAX) : lic.name;
  await ctx.db.patch(lic._id, {
    name,
    ...(has("vendor") ? { vendor: optStr(args.vendor)?.slice(0, LICENSE_NAME_MAX) } : {}),
    ...(has("kind") && optStr(args.kind) ? { kind: optStr(args.kind) as Doc<"softwareLicenses">["kind"] } : {}),
    ...(has("seats") ? { seats: optNum(args.seats) } : {}),
    ...(has("costMinor") ? { costMinor: optNum(args.costMinor), currency: optStr(args.currency)?.toUpperCase() } : {}),
    ...(has("billing") ? { billing: optStr(args.billing) as Doc<"softwareLicenses">["billing"] | undefined } : {}),
    ...(has("renewalDay") ? { renewalDay: optStr(args.renewalDay) } : {}),
    ...(has("autoRenews") ? { autoRenews: optBool(args.autoRenews) ?? lic.autoRenews } : {}),
    ...(has("notes") ? { notes: optStr(args.notes)?.slice(0, NOTES_MAX) } : {}),
    updatedAt: Date.now(),
  });
  await writeAudit(ctx, {
    tenantId,
    actorUserId: user._id,
    action: "license.updated",
    entityTable: "softwareLicenses",
    entityId: lic._id,
    afterJson: JSON.stringify({ name, via: "gus" }),
  });
  return {
    actionId: action.id,
    tool: action.tool,
    title: action.title,
    status: "applied",
    message: `Updated software license “${name}”.`,
    record: { kind: "license", id: lic._id, label: name },
  };
}
