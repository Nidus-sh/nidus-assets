import {
  addUtcMonths,
  costCenterKey,
  effectiveDepreciationMethod,
  effectiveDepreciationMonths,
  effectiveFiscalStartMonth,
  effectiveSalvagePct,
  fiscalQuarterOf,
  fiscalYearOf,
  isOwnedAsset,
  normalizeCostCenter,
  validateMoney,
  type DepreciationMethod,
} from "@itam/shared";
import type { PaginationOptions } from "convex/server";
import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { personForUser } from "./assignees";
import { loadDirectorySettings } from "./directoryPeople";

type Reader = QueryCtx | MutationCtx;

/**
 * Depreciation life for each asset (#70): its category's months, else the
 * company's, else 36. Loads the company's categories once.
 */
export async function depreciationLookup(ctx: Reader, tenantId: Id<"tenants">) {
  const company = await ctx.db.get(tenantId);
  const byCategory = new Map<Id<"categories">, number>();
  for (const isArchived of [false, true]) {
    const rows = await ctx.db
      .query("categories")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", isArchived))
      .take(500);
    for (const row of rows) {
      byCategory.set(row._id, effectiveDepreciationMonths(row.depreciationMonths, company?.depreciationMonths));
    }
  }
  const companyMonths = effectiveDepreciationMonths(null, company?.depreciationMonths);
  return (asset: Pick<Doc<"assets">, "categoryId">) => byCategory.get(asset.categoryId) ?? companyMonths;
}

export type EffectiveDepreciationPolicy = {
  months: number;
  method: DepreciationMethod;
  salvagePct: number;
};

/**
 * Full depreciation policy per asset (Wave 3D): months, method (straight-line,
 * 150% declining balance, 200% double-declining), and salvage-value % floor.
 * Category overrides take precedence over company defaults.
 */
export async function depreciationPolicyLookup(ctx: Reader, tenantId: Id<"tenants">) {
  const company = await ctx.db.get(tenantId);
  const byCategory = new Map<Id<"categories">, EffectiveDepreciationPolicy>();
  for (const isArchived of [false, true]) {
    const rows = await ctx.db
      .query("categories")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", isArchived))
      .take(500);
    for (const row of rows) {
      byCategory.set(row._id, {
        months: effectiveDepreciationMonths(row.depreciationMonths, company?.depreciationMonths),
        method: effectiveDepreciationMethod(row.depreciationMethod, company?.depreciationMethod),
        salvagePct: effectiveSalvagePct(row.salvageValuePct, company?.salvageValuePct),
      });
    }
  }
  const fallback: EffectiveDepreciationPolicy = {
    months: effectiveDepreciationMonths(null, company?.depreciationMonths),
    method: effectiveDepreciationMethod(null, company?.depreciationMethod),
    salvagePct: effectiveSalvagePct(null, company?.salvageValuePct),
  };
  return (asset: Pick<Doc<"assets">, "categoryId">): EffectiveDepreciationPolicy =>
    byCategory.get(asset.categoryId) ?? fallback;
}

/**
 * Cost center charged for an asset: its own, else its holder's directory cost
 * center (only while the directory syncs cost centers). Null when neither.
 * The holder is today's holder, not the one at purchase.
 */
export async function costCenterResolver(ctx: Reader, tenantId: Id<"tenants">) {
  const settings = await loadDirectorySettings(ctx, tenantId);
  const byPerson = new Map<string, string | null>();
  const byUser = new Map<string, string | null>();
  const personCostCenter = (person: Doc<"directoryPeople"> | null) =>
    person && person.tenantId === tenantId ? normalizeCostCenter(person.costCenter) : null;
  return async (asset: Doc<"assets">): Promise<string | null> => {
    const own = normalizeCostCenter(asset.costCenter);
    if (own) return own;
    if (!settings.syncCostCenter) return null;
    if (asset.assigneePersonId) {
      const key = asset.assigneePersonId;
      if (!byPerson.has(key)) byPerson.set(key, personCostCenter(await ctx.db.get(asset.assigneePersonId)));
      return byPerson.get(key) ?? null;
    }
    if (asset.assigneeId) {
      const key = asset.assigneeId;
      if (!byUser.has(key)) byUser.set(key, personCostCenter(await personForUser(ctx, tenantId, asset.assigneeId)));
      return byUser.get(key) ?? null;
    }
    return null;
  };
}

export const refreshRow = v.object({
  assetId: v.id("assets"),
  assetTag: v.string(),
  name: v.string(),
  category: v.string(),
  basis: v.union(v.literal("purchase"), v.literal("warranty")),
  months: v.union(v.number(), v.null()),
  due: v.union(v.number(), v.null()),
  fiscalYear: v.union(v.number(), v.null()),
  quarter: v.union(v.number(), v.null()),
  costCenter: v.union(v.string(), v.null()),
  currency: v.union(v.string(), v.null()),
  estimateMinor: v.union(v.number(), v.null()),
  priceSource: v.union(v.literal("category"), v.literal("purchase"), v.literal("unknown")),
  budgetMinor: v.union(v.number(), v.null()),
});

/** Same projection for the live forecast and scheduled files. Keep undated devices visible for cleanup. */
export async function refreshPage(ctx: QueryCtx, company: Doc<"tenants">, opts: PaginationOptions) {
  const tenantId = company._id;
  const startMonth = effectiveFiscalStartMonth(company.fiscalYearStartMonth);
  const assets = await ctx.db.query("assets")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .paginate(opts);
  const resolve = await costCenterResolver(ctx, tenantId);
  const categories = new Map<Id<"categories">, Doc<"categories"> | null>();
  const budgets = new Map<string, Doc<"costCenterBudgets"> | null>();
  const page: Infer<typeof refreshRow>[] = [];
  for (const asset of assets.page) {
    if (!isOwnedAsset(asset.ownership) || asset.status === "retired" || asset.status === "lost") continue;
    if (!categories.has(asset.categoryId)) categories.set(asset.categoryId, await ctx.db.get(asset.categoryId));
    const category = categories.get(asset.categoryId);
    if (category?.tenantId !== tenantId || category.isArchived || category.kind === "stock" || !category.refreshPolicy) continue;
    const { schedule, replacement } = category.refreshPolicy;
    const due = schedule.basis === "warranty"
      ? asset.warrantyExpiresAt ?? null
      : asset.purchaseDate === undefined ? null : addUtcMonths(asset.purchaseDate, schedule.months);
    const fiscalYear = due === null ? null : fiscalYearOf(due, startMonth);
    const purchase = asset.purchaseCostMinor !== undefined && asset.purchaseCurrency &&
      !validateMoney(asset.purchaseCostMinor, asset.purchaseCurrency)
      ? { amountMinor: asset.purchaseCostMinor, currency: asset.purchaseCurrency.trim().toUpperCase() }
      : null;
    const price = replacement ?? purchase;
    const center = await resolve(asset);
    let budget = null;
    if (fiscalYear !== null && price && center) {
      const key = costCenterKey(center);
      const cacheKey = `${fiscalYear}|${key}|${price.currency}`;
      if (!budgets.has(cacheKey)) {
        budgets.set(cacheKey, await ctx.db.query("costCenterBudgets")
          .withIndex("by_company_year_center", (q) => q.eq("tenantId", tenantId).eq("fiscalYear", fiscalYear)
            .eq("costCenterKey", key).eq("currency", price.currency))
          .unique());
      }
      budget = budgets.get(cacheKey);
    }
    page.push({
      assetId: asset._id, assetTag: asset.assetTag, name: asset.name, category: category.name,
      basis: schedule.basis, months: schedule.basis === "purchase" ? schedule.months : null,
      due, fiscalYear, quarter: due === null ? null : fiscalQuarterOf(due, startMonth),
      costCenter: budget?.costCenter ?? center,
      currency: price?.currency ?? null, estimateMinor: price?.amountMinor ?? null,
      priceSource: replacement ? "category" : purchase ? "purchase" : "unknown",
      budgetMinor: budget?.amountMinor ?? null,
    });
  }
  return { ...assets, page };
}
