import {
  BUDGET_SCAN_CAP,
  DEFAULT_DEPRECIATION_MONTHS,
  MAX_DEPRECIATION_MONTHS,
  MAX_SALVAGE_PCT,
  computeAssetTco,
  computeBookValueMinor,
  costCenterKey,
  effectiveDepreciationMethod,
  effectiveDepreciationMonths,
  effectiveSalvagePct,
  effectiveTimeZone,
  isValidTimeZone,
  nextReportRun,
  effectiveFiscalStartMonth,
  fiscalYearOf,
  fiscalYearRange,
  isValidDepreciationMethod,
  isValidDepreciationMonths,
  isValidFiscalStartMonth,
  isValidFiscalYear,
  isValidSalvagePct,
  isOwnedAsset,
  isoDate,
  normalizeCostCenter,
  validateMoney,
} from "@itam/shared";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";
import { depreciationMethod, refreshPolicy } from "./validators";
import { requireFeature } from "./lib/features";
import type { Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { requireAnyPermission, requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { costCenterResolver, depreciationPolicyLookup, refreshPage, refreshRow } from "./lib/fiscal";
import { projectBudgetsByCostCenter } from "./projects";
import { loadDirectorySettings } from "./lib/directoryPeople";
import { assertUnscoped, denialFor, inScope, loadLocationScope, requireScoped } from "./lib/locationScope";

const NOTES_MAX = 200;

/** Depreciation and fiscal-year policy (#70). Admins edit it; report readers see it. */
export const policy = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireAnyPermission(ctx, ["reports.read", "admin.access"]);
    const company = access.company;
    const companyMonths = isValidDepreciationMonths(company.depreciationMonths) ? company.depreciationMonths : null;
    const companyMethod = isValidDepreciationMethod(company.depreciationMethod) ? company.depreciationMethod : null;
    const companySalvagePct = isValidSalvagePct(company.salvageValuePct) ? company.salvageValuePct : null;
    const categories = await ctx.db
      .query("categories")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", company._id).eq("isArchived", false))
      .take(500);
    const startMonth = effectiveFiscalStartMonth(company.fiscalYearStartMonth);
    return {
      defaultMonths: DEFAULT_DEPRECIATION_MONTHS,
      maxMonths: MAX_DEPRECIATION_MONTHS,
      companyMonths,
      effectiveMonths: effectiveDepreciationMonths(null, companyMonths),
      companyMethod,
      depreciationMethod: effectiveDepreciationMethod(null, companyMethod),
      companySalvagePct,
      salvageValuePct: effectiveSalvagePct(null, companySalvagePct),
      fiscalYearStartMonth: startMonth,
      currentFiscalYear: fiscalYearOf(Date.now(), startMonth),
      poApprovalThresholdMinor: company.poApprovalThresholdMinor ?? null,
      timeZone: effectiveTimeZone(company.timeZone),
      timeZoneSet: company.timeZone !== undefined,
      canEdit: access.permissions.includes("admin.access"),
      refreshCategories: categories
        .filter((row) => row.kind !== "stock")
        .map((row) => ({ id: row._id, name: row.name, policy: row.refreshPolicy ?? null }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      categories: categories
        .filter((row) => row.kind === "asset")
        .map((row) => ({
          id: row._id,
          name: row.name,
          months: isValidDepreciationMonths(row.depreciationMonths) ? row.depreciationMonths : null,
          effectiveMonths: effectiveDepreciationMonths(row.depreciationMonths, companyMonths),
          method: isValidDepreciationMethod(row.depreciationMethod) ? row.depreciationMethod : null,
          effectiveMethod: effectiveDepreciationMethod(row.depreciationMethod, companyMethod),
          salvagePct: isValidSalvagePct(row.salvageValuePct) ? row.salvageValuePct : null,
          effectiveSalvagePct: effectiveSalvagePct(row.salvageValuePct, companySalvagePct),
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    };
  },
});

/** Company depreciation life, method, salvage floor, and fiscal-year start. */
export const setPolicy = mutation({
  args: {
    depreciationMonths: v.union(v.number(), v.null()),
    fiscalYearStartMonth: v.union(v.number(), v.null()),
    depreciationMethod: v.optional(v.union(depreciationMethod, v.null())),
    salvageValuePct: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    if (args.depreciationMonths !== null && !isValidDepreciationMonths(args.depreciationMonths)) {
      throw itamError("BAD_REQUEST", `Depreciation must be a whole number of months from 1 to ${MAX_DEPRECIATION_MONTHS}.`);
    }
    if (args.fiscalYearStartMonth !== null && !isValidFiscalStartMonth(args.fiscalYearStartMonth)) {
      throw itamError("BAD_REQUEST", "Fiscal year start must be a month from 1 to 12.");
    }
    if (args.salvageValuePct !== undefined && args.salvageValuePct !== null && !isValidSalvagePct(args.salvageValuePct)) {
      throw itamError("BAD_REQUEST", `Salvage value must be a whole percentage from 0 to ${MAX_SALVAGE_PCT}.`);
    }
    const before = {
      depreciationMonths: access.company.depreciationMonths ?? null,
      fiscalYearStartMonth: access.company.fiscalYearStartMonth ?? null,
      depreciationMethod: access.company.depreciationMethod ?? null,
      salvageValuePct: access.company.salvageValuePct ?? null,
    };
    const nextMethod =
      args.depreciationMethod === undefined
        ? before.depreciationMethod
        : args.depreciationMethod === null || args.depreciationMethod === "straight_line"
          ? null
          : args.depreciationMethod;
    const nextSalvage =
      args.salvageValuePct === undefined
        ? before.salvageValuePct
        : args.salvageValuePct === null || args.salvageValuePct === 0
          ? null
          : args.salvageValuePct;
    const after = {
      depreciationMonths: args.depreciationMonths,
      // January is the default, so it is stored as unset.
      fiscalYearStartMonth: args.fiscalYearStartMonth === 1 ? null : args.fiscalYearStartMonth,
      depreciationMethod: nextMethod,
      salvageValuePct: nextSalvage,
    };
    if (
      before.depreciationMonths !== after.depreciationMonths ||
      before.fiscalYearStartMonth !== after.fiscalYearStartMonth ||
      before.depreciationMethod !== after.depreciationMethod ||
      before.salvageValuePct !== after.salvageValuePct
    ) {
      await ctx.db.patch(access.company._id, {
        depreciationMonths: after.depreciationMonths ?? undefined,
        fiscalYearStartMonth: after.fiscalYearStartMonth ?? undefined,
        depreciationMethod: after.depreciationMethod ?? undefined,
        salvageValuePct: after.salvageValuePct ?? undefined,
      });
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: "admin.fiscal_policy_updated",
        entityTable: "tenants",
        entityId: access.company._id,
        beforeJson: JSON.stringify(before),
        afterJson: JSON.stringify(after),
      });
    }
    return {
      effectiveMonths: effectiveDepreciationMonths(null, after.depreciationMonths),
      fiscalYearStartMonth: effectiveFiscalStartMonth(after.fiscalYearStartMonth),
      effectiveMethod: effectiveDepreciationMethod(null, after.depreciationMethod),
      effectiveSalvagePct: effectiveSalvagePct(null, after.salvageValuePct),
    };
  },
});

/** Optional purchase-order approval threshold in minor units. Null disables PO approvals. */
export const setPoApprovalThreshold = mutation({
  args: { thresholdMinor: v.union(v.number(), v.null()) },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    if (
      args.thresholdMinor !== null &&
      (!Number.isSafeInteger(args.thresholdMinor) || args.thresholdMinor < 0 || args.thresholdMinor > 100_000_000_00)
    ) {
      throw itamError("BAD_REQUEST", "Enter a whole non-negative threshold amount.");
    }
    const before = access.company.poApprovalThresholdMinor ?? null;
    if (before !== args.thresholdMinor) {
      await ctx.db.patch(access.company._id, {
        poApprovalThresholdMinor: args.thresholdMinor ?? undefined,
        updatedAt: Date.now(),
      });
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: "admin.po_approval_threshold_updated",
        entityTable: "tenants",
        entityId: access.company._id,
        beforeJson: JSON.stringify({ poApprovalThresholdMinor: before }),
        afterJson: JSON.stringify({ poApprovalThresholdMinor: args.thresholdMinor }),
      });
    }
    return { poApprovalThresholdMinor: args.thresholdMinor };
  },
});

/**
 * The company time zone (IANA name). Null goes back to UTC. Month-end reports
 * and scheduled report times follow it; enabled schedules move to the same
 * day and hour in the new zone.
 */
export const setTimeZone = mutation({
  args: { timeZone: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const next = args.timeZone === null || args.timeZone === "UTC" || args.timeZone === "Etc/UTC" ? null : args.timeZone.trim();
    if (next !== null && !isValidTimeZone(next)) {
      throw itamError("BAD_REQUEST", "Choose a time zone from the list.");
    }
    const before = access.company.timeZone ?? null;
    if (before === next) {
      return { timeZone: effectiveTimeZone(next), schedulesMoved: 0 };
    }
    await ctx.db.patch(access.company._id, { timeZone: next ?? undefined });
    const timeZone = effectiveTimeZone(next);
    const now = Date.now();
    const schedules = await ctx.db
      .query("reportSchedules")
      .withIndex("by_company", (q) => q.eq("tenantId", access.company._id))
      .take(100);
    let schedulesMoved = 0;
    for (const schedule of schedules) {
      if (!schedule.enabled) continue;
      await ctx.db.patch(schedule._id, { nextRunAt: nextReportRun(schedule, now, timeZone), updatedAt: now });
      schedulesMoved += 1;
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.time_zone_updated",
      entityTable: "tenants",
      entityId: access.company._id,
      beforeJson: JSON.stringify({ timeZone: before }),
      afterJson: JSON.stringify({ timeZone: next, schedulesMoved }),
    });
    return { timeZone, schedulesMoved };
  },
});

/** One asset category's depreciation life, method, and salvage floor. Null follows the company. */
export const setCategoryDepreciation = mutation({
  args: {
    categoryId: v.id("categories"),
    depreciationMonths: v.union(v.number(), v.null()),
    depreciationMethod: v.optional(v.union(depreciationMethod, v.null())),
    salvageValuePct: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const category = await requireCompanyDoc(await ctx.db.get(args.categoryId), access.company._id, "Category was not found.");
    if (category.kind !== "asset") {
      throw itamError("BAD_REQUEST", "Only asset categories depreciate.");
    }
    if (args.depreciationMonths !== null && !isValidDepreciationMonths(args.depreciationMonths)) {
      throw itamError("BAD_REQUEST", `Depreciation must be a whole number of months from 1 to ${MAX_DEPRECIATION_MONTHS}.`);
    }
    if (args.salvageValuePct !== undefined && args.salvageValuePct !== null && !isValidSalvagePct(args.salvageValuePct)) {
      throw itamError("BAD_REQUEST", `Salvage value must be a whole percentage from 0 to ${MAX_SALVAGE_PCT}.`);
    }
    const before = {
      depreciationMonths: category.depreciationMonths ?? null,
      depreciationMethod: category.depreciationMethod ?? null,
      salvageValuePct: category.salvageValuePct ?? null,
    };
    const after = {
      depreciationMonths: args.depreciationMonths,
      depreciationMethod: args.depreciationMethod === undefined ? before.depreciationMethod : args.depreciationMethod,
      salvageValuePct: args.salvageValuePct === undefined ? before.salvageValuePct : args.salvageValuePct,
    };
    if (
      before.depreciationMonths !== after.depreciationMonths ||
      before.depreciationMethod !== after.depreciationMethod ||
      before.salvageValuePct !== after.salvageValuePct
    ) {
      await ctx.db.patch(category._id, {
        depreciationMonths: after.depreciationMonths ?? undefined,
        depreciationMethod: after.depreciationMethod ?? undefined,
        salvageValuePct: after.salvageValuePct ?? undefined,
        updatedAt: Date.now(),
      });
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: "catalog.category_depreciation_updated",
        entityTable: "categories",
        entityId: category._id,
        beforeJson: JSON.stringify(before),
        afterJson: JSON.stringify(after),
      });
    }
    return {
      effectiveMonths: effectiveDepreciationMonths(after.depreciationMonths, access.company.depreciationMonths),
      effectiveMethod: effectiveDepreciationMethod(after.depreciationMethod, access.company.depreciationMethod),
      effectiveSalvagePct: effectiveSalvagePct(after.salvageValuePct, access.company.salvageValuePct),
    };
  },
});

type BudgetRow = {
  key: string;
  costCenter: string;
  currency: string;
  budgetId: Id<"costCenterBudgets"> | null;
  budgetMinor: number | null;
  notes: string | null;
  actualMinor: number;
  assetCount: number;
  proceedsMinor: number;
  soldCount: number;
};

/**
 * Budget against actual spend for one fiscal year (#70). Actual is the
 * purchase cost of assets bought in the year, archived ones included, per
 * cost center and currency. There is no currency conversion. Company-wide,
 * so location-scoped people cannot open it.
 */
export const budgets = query({
  args: { fiscalYear: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "reports.read");
    assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, "budget.read"), "Budgets");
    const tenantId = access.company._id;
    const startMonth = effectiveFiscalStartMonth(access.company.fiscalYearStartMonth);
    const currentFiscalYear = fiscalYearOf(Date.now(), startMonth);
    const fiscalYear = args.fiscalYear ?? currentFiscalYear;
    if (!isValidFiscalYear(fiscalYear)) {
      throw itamError("BAD_REQUEST", "Choose a fiscal year from 2000 to 2100.");
    }
    const range = fiscalYearRange(fiscalYear, startMonth);

    const rows = new Map<string, BudgetRow>();
    const rowFor = (costCenter: string, currency: string) => {
      const key = `${costCenterKey(costCenter)}|${currency}`;
      let row = rows.get(key);
      if (!row) {
        row = {
          key,
          costCenter,
          currency,
          budgetId: null,
          budgetMinor: null,
          notes: null,
          actualMinor: 0,
          assetCount: 0,
          proceedsMinor: 0,
          soldCount: 0,
        };
        rows.set(key, row);
      }
      return row;
    };

    const budgetRows = await ctx.db
      .query("costCenterBudgets")
      .withIndex("by_company_year", (q) => q.eq("tenantId", tenantId).eq("fiscalYear", fiscalYear))
      .take(500);
    for (const budget of budgetRows) {
      const row = rowFor(budget.costCenter, budget.currency);
      row.costCenter = budget.costCenter;
      row.budgetId = budget._id;
      row.budgetMinor = budget.amountMinor;
      row.notes = budget.notes ?? null;
    }

    const resolve = await costCenterResolver(ctx, tenantId);
    const assets = await ctx.db
      .query("assets")
      .withIndex("by_company_and_tag", (q) => q.eq("tenantId", tenantId))
      .take(BUDGET_SCAN_CAP + 1);
    const unassigned = new Map<string, { actualMinor: number; assetCount: number }>();
    let missingCost = 0;
    for (const asset of assets.slice(0, BUDGET_SCAN_CAP)) {
      if (asset.purchaseDate === undefined || asset.purchaseDate < range.start || asset.purchaseDate >= range.end) {
        continue;
      }
      // A leased asset's cost is a buyout value, not spend; its lease contract carries the spend.
      if (!isOwnedAsset(asset.ownership)) {
        continue;
      }
      const cost = asset.purchaseCostMinor;
      const currency = asset.purchaseCurrency;
      if (cost === undefined || !currency || !Number.isInteger(cost) || cost < 0) {
        missingCost += 1;
        continue;
      }
      const costCenter = await resolve(asset);
      if (!costCenter) {
        const bucket = unassigned.get(currency) ?? { actualMinor: 0, assetCount: 0 };
        bucket.actualMinor += cost;
        bucket.assetCount += 1;
        unassigned.set(currency, bucket);
        continue;
      }
      const row = rowFor(costCenter, currency);
      row.actualMinor += cost;
      row.assetCount += 1;
    }

    const startDay = isoDate(range.start);
    const endDay = isoDate(range.end);
    const disposals = await ctx.db
      .query("assetDisposals")
      .withIndex("by_company_and_day", (q) =>
        q.eq("tenantId", tenantId).gte("disposedDay", startDay).lt("disposedDay", endDay),
      )
      .take(BUDGET_SCAN_CAP + 1);
    const saleTotals = new Map<string, { proceedsMinor: number; count: number }>();
    const saleUnassigned = new Map<string, { proceedsMinor: number; count: number }>();
    const sales = [];
    for (const disposal of disposals.slice(0, BUDGET_SCAN_CAP)) {
      if (disposal.method !== "resold") continue;
      const proceeds = disposal.proceedsMinor;
      const currency = disposal.currency;
      if (proceeds === undefined || !currency || !Number.isInteger(proceeds) || proceeds < 0) continue;
      const asset = await ctx.db.get(disposal.assetId);
      if (!asset || asset.tenantId !== tenantId) continue;
      const costCenter = await resolve(asset);
      const totalBucket = saleTotals.get(currency) ?? { proceedsMinor: 0, count: 0 };
      totalBucket.proceedsMinor += proceeds;
      totalBucket.count += 1;
      saleTotals.set(currency, totalBucket);
      if (costCenter) {
        const row = rowFor(costCenter, currency);
        row.proceedsMinor += proceeds;
        row.soldCount += 1;
      } else {
        const bucket = saleUnassigned.get(currency) ?? { proceedsMinor: 0, count: 0 };
        bucket.proceedsMinor += proceeds;
        bucket.count += 1;
        saleUnassigned.set(currency, bucket);
      }
      const receipt = disposal.saleReceiptId ? await ctx.db.get(disposal.saleReceiptId) : null;
      const ownReceipt = receipt && receipt.tenantId === tenantId ? receipt : null;
      sales.push({
        disposalId: disposal._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        assetName: asset.name,
        soldDay: disposal.disposedDay,
        buyerName: disposal.buyerName ?? disposal.vendor ?? null,
        costCenter,
        proceedsMinor: proceeds,
        currency,
        receiptId: ownReceipt ? ownReceipt._id : null,
        receiptStatus: ownReceipt ? ownReceipt.status : null,
      });
    }
    sales.sort((left, right) => right.soldDay.localeCompare(left.soldDay) || left.assetTag.localeCompare(right.assetTag));

    const directory = await loadDirectorySettings(ctx, tenantId);
    return {
      fiscalYear,
      currentFiscalYear,
      fiscalYearStartMonth: startMonth,
      start: range.start,
      end: range.end,
      canEdit: access.permissions.includes("admin.access"),
      directoryCostCenters: directory.syncCostCenter,
      rows: [...rows.values()]
        .map((row) => ({
          ...row,
          netSpendMinor: row.actualMinor - row.proceedsMinor,
          remainingMinor: row.budgetMinor === null ? null : row.budgetMinor - row.actualMinor,
        }))
        .sort((left, right) => left.costCenter.localeCompare(right.costCenter) || left.currency.localeCompare(right.currency)),
      unassigned: [...unassigned.entries()]
        .map(([currency, bucket]) => ({ currency, ...bucket }))
        .sort((left, right) => left.currency.localeCompare(right.currency)),
      saleProceeds: {
        totals: [...saleTotals.entries()]
          .map(([currency, bucket]) => ({ currency, ...bucket }))
          .sort((left, right) => left.currency.localeCompare(right.currency)),
        unassigned: [...saleUnassigned.entries()]
          .map(([currency, bucket]) => ({ currency, ...bucket }))
          .sort((left, right) => left.currency.localeCompare(right.currency)),
        sales,
        capped: disposals.length > BUDGET_SCAN_CAP,
      },
      missingCost,
      capped: assets.length > BUDGET_SCAN_CAP,
      /** Open projects with a budget, grouped under their cost center on the page (#94). */
      projectBudgets: (await projectBudgetsByCostCenter(ctx, access.company._id)).map((row) => ({
        ...row,
        costCenterKey: costCenterKey(row.costCenter),
      })),
    };
  },
});

/** Creates or replaces a cost center's budget for a fiscal year and currency. */
export const setBudget = mutation({
  args: {
    fiscalYear: v.number(),
    costCenter: v.string(),
    currency: v.string(),
    amountMinor: v.number(),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    if (!isValidFiscalYear(args.fiscalYear)) {
      throw itamError("BAD_REQUEST", "Choose a fiscal year from 2000 to 2100.");
    }
    const costCenter = normalizeCostCenter(args.costCenter);
    if (!costCenter) {
      throw itamError("BAD_REQUEST", "Cost center is required and must be 64 characters or fewer.");
    }
    const moneyError = validateMoney(args.amountMinor, args.currency);
    if (moneyError) {
      throw itamError("BAD_REQUEST", moneyError.replace("Purchase cost", "Budget"));
    }
    const currency = args.currency.trim().toUpperCase();
    const notes = args.notes?.trim().slice(0, NOTES_MAX) || undefined;
    const key = costCenterKey(costCenter);
    const existing = await ctx.db
      .query("costCenterBudgets")
      .withIndex("by_company_year_center", (q) =>
        q.eq("tenantId", tenantId).eq("fiscalYear", args.fiscalYear).eq("costCenterKey", key).eq("currency", currency),
      )
      .unique();
    const now = Date.now();
    let budgetId: Id<"costCenterBudgets">;
    if (existing) {
      budgetId = existing._id;
      await ctx.db.patch(existing._id, {
        costCenter,
        amountMinor: args.amountMinor,
        notes,
        updatedByUserId: access.user._id,
        updatedAt: now,
      });
    } else {
      budgetId = await ctx.db.insert("costCenterBudgets", {
        tenantId,
        costCenter,
        costCenterKey: key,
        fiscalYear: args.fiscalYear,
        currency,
        amountMinor: args.amountMinor,
        ...(notes ? { notes } : {}),
        updatedByUserId: access.user._id,
        createdAt: now,
        updatedAt: now,
      });
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: existing ? "admin.budget_updated" : "admin.budget_created",
      entityTable: "costCenterBudgets",
      entityId: budgetId,
      ...(existing ? { beforeJson: JSON.stringify({ amountMinor: existing.amountMinor }) } : {}),
      afterJson: JSON.stringify({ costCenter, fiscalYear: args.fiscalYear, currency, amountMinor: args.amountMinor }),
    });
    return { budgetId };
  },
});

export const deleteBudget = mutation({
  args: { budgetId: v.id("costCenterBudgets") },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const budget = await requireCompanyDoc(await ctx.db.get(args.budgetId), access.company._id, "Budget was not found.");
    await ctx.db.delete(budget._id);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.budget_deleted",
      entityTable: "costCenterBudgets",
      entityId: budget._id,
      beforeJson: JSON.stringify({
        costCenter: budget.costCenter,
        fiscalYear: budget.fiscalYear,
        currency: budget.currency,
        amountMinor: budget.amountMinor,
      }),
    });
    return { removed: true };
  },
});

/** Refresh timing is independent of accounting depreciation. Null opts a category out. */
export const setRefreshPolicy = mutation({
  args: { categoryId: v.id("categories"), policy: v.union(refreshPolicy, v.null()) },
  returns: v.null(),
  handler: async (ctx, { categoryId, policy }) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const category = await requireCompanyDoc(await ctx.db.get(categoryId), tenantId, "Category was not found.");
    if (category.isArchived || category.kind === "stock") {
      throw itamError("BAD_REQUEST", "Choose an active category that holds assets.");
    }
    if (policy?.schedule.basis === "purchase" && !isValidDepreciationMonths(policy.schedule.months)) {
      throw itamError("BAD_REQUEST", `Choose a whole number of months from 1 to ${MAX_DEPRECIATION_MONTHS}.`);
    }
    const price = policy?.replacement;
    if (price) {
      const error = validateMoney(price.amountMinor, price.currency);
      if (error) throw itamError("BAD_REQUEST", error.replace("Purchase cost", "Replacement cost"));
      price.currency = price.currency.trim().toUpperCase();
    }
    const beforeJson = JSON.stringify(category.refreshPolicy ?? null);
    const afterJson = JSON.stringify(policy);
    if (beforeJson !== afterJson) {
      await ctx.db.patch(categoryId, { refreshPolicy: policy ?? undefined, updatedAt: Date.now() });
      await writeAudit(ctx, {
        tenantId, actorUserId: access.user._id, action: "catalog.category_refresh_updated",
        entityTable: "categories", entityId: categoryId, beforeJson, afterJson,
      });
    }
    return null;
  },
});

export const refreshForecast = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(refreshRow),
  handler: async (ctx, { paginationOpts }) => {
    const access = await requireFeature(ctx, "reports", "reports.read");
    assertUnscoped(access.scope, denialFor(access, "budget.read"), "Hardware refresh forecasts");
    return refreshPage(ctx, access.company, paginationOpts);
  },
});

/**
 * Per-asset Total Cost of Ownership rollup (Wave 3D), strictly separated by currency:
 * purchase cost + non-cancelled repairs + prorated covered contracts + prorated
 * assigned software licenses - resale/buyout proceeds, alongside current book value.
 */
export const assetTco = query({
  args: { assetId: v.id("assets") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const asset = await ctx.db.get(args.assetId);
    if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) {
      return null;
    }

    const buckets = new Map<
      string,
      {
        purchaseCostMinor: number;
        repairMinor: number;
        contractAllocatedMinor: number;
        licenseMinor: number;
        buyoutProceedsMinor: number;
      }
    >();
    const bucketFor = (rawCurrency: string) => {
      const code = rawCurrency.trim().toUpperCase();
      let b = buckets.get(code);
      if (!b) {
        b = {
          purchaseCostMinor: 0,
          repairMinor: 0,
          contractAllocatedMinor: 0,
          licenseMinor: 0,
          buyoutProceedsMinor: 0,
        };
        buckets.set(code, b);
      }
      return b;
    };

    if (
      isOwnedAsset(asset.ownership) &&
      asset.purchaseCostMinor !== undefined &&
      asset.purchaseCurrency &&
      Number.isInteger(asset.purchaseCostMinor) &&
      asset.purchaseCostMinor >= 0
    ) {
      bucketFor(asset.purchaseCurrency).purchaseCostMinor += asset.purchaseCostMinor;
    }

    const [repairs, contractLinks, licenseSeats, disposals, policyOf] = await Promise.all([
      ctx.db
        .query("maintenanceRecords")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(200),
      ctx.db
        .query("contractAssets")
        .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id))
        .take(100),
      ctx.db
        .query("licenseSeats")
        .withIndex("by_company_and_asset", (q) => q.eq("tenantId", tenantId).eq("assetId", asset._id))
        .take(100),
      ctx.db
        .query("assetDisposals")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(10),
      depreciationPolicyLookup(ctx, tenantId),
    ]);

    let repairCount = 0;
    for (const r of repairs) {
      if (r.tenantId !== tenantId || r.status === "cancelled") continue;
      repairCount += 1;
      if (r.costMinor !== undefined && r.currency && r.costMinor > 0) {
        bucketFor(r.currency).repairMinor += r.costMinor;
      }
    }

    let contractCount = 0;
    for (const link of contractLinks) {
      if (link.tenantId !== tenantId) continue;
      const contract = await ctx.db.get(link.contractId);
      if (!contract || contract.tenantId !== tenantId || contract.isArchived) continue;
      contractCount += 1;
      if (contract.costMinor !== undefined && contract.currency && contract.costMinor > 0) {
        const divisor = Math.max(1, contract.assetCount ?? 1);
        bucketFor(contract.currency).contractAllocatedMinor += Math.round(contract.costMinor / divisor);
      }
    }

    let licenseCount = 0;
    for (const seat of licenseSeats) {
      if (seat.tenantId !== tenantId) continue;
      const lic = await ctx.db.get(seat.licenseId);
      if (!lic || lic.tenantId !== tenantId || lic.isArchived) continue;
      licenseCount += 1;
      if (lic.costMinor !== undefined && lic.currency && lic.costMinor > 0) {
        const divisor = Math.max(1, lic.seats ?? lic.seatsUsed ?? 1);
        bucketFor(lic.currency).licenseMinor += Math.round(lic.costMinor / divisor);
      }
    }

    for (const d of disposals) {
      if (d.tenantId !== tenantId || d.method !== "resold") continue;
      if (d.proceedsMinor !== undefined && d.currency && d.proceedsMinor > 0) {
        bucketFor(d.currency).buyoutProceedsMinor += d.proceedsMinor;
      }
    }

    const currencies = [...buckets.entries()]
      .map(([currency, raw]) => ({ currency, ...computeAssetTco(raw) }))
      .sort((a, b) => a.currency.localeCompare(b.currency));

    const policy = policyOf(asset);
    const bookMinor =
      isOwnedAsset(asset.ownership) &&
      asset.purchaseCostMinor !== undefined &&
      asset.purchaseDate !== undefined &&
      asset.purchaseCurrency
        ? computeBookValueMinor(asset.purchaseCostMinor, asset.purchaseDate, Date.now(), policy.months, {
            method: policy.method,
            salvagePct: policy.salvagePct,
          })
        : null;

    return {
      assetId: asset._id,
      assetTag: asset.assetTag,
      currencies,
      bookValue:
        bookMinor !== null && asset.purchaseCurrency
          ? {
              minor: bookMinor,
              currency: asset.purchaseCurrency.trim().toUpperCase(),
              method: policy.method,
              months: policy.months,
              salvagePct: policy.salvagePct,
            }
          : null,
      counts: {
        repairs: repairCount,
        contracts: contractCount,
        licenses: licenseCount,
      },
    };
  },
});
