/**
 * Owner-reviewed monthly executive summaries (#220).
 *
 * Aggregates deterministic totals across spending (by currency), inventory
 * changes, fiscal-year cost-center budget variances, and 90-day upcoming risks,
 * evaluates strict period comparability, and optionally drafts a section-linked
 * executive narrative with the company's configured AI provider (Anthropic,
 * OpenAI, or Google Gemini) under a separate `aiSettings.monthlyExecutiveSummary`
 * opt-in toggle.
 *
 * Security & privacy invariants:
 * - Enforces active company, `reports` module, `reports.read` + `assets.read`
 *   (and `assets.write` to create/edit/approve), and all-locations scope
 *   (`assertUnscoped`), matching fiscal budgets and month-end reports.
 * - Only the report owner or an admin may edit, retry AI, or mark a summary
 *   reviewed before export/distribution.
 * - `loadForRun` re-verifies company status, enabled modules, requester role
 *   permissions, all-locations scope, and the `monthlyExecutiveSummary` AI
 *   opt-in immediately before sharing any data with a provider.
 * - Outbound snapshots contain only aggregate totals, counts, and cost-center
 *   variances — zero employee names, emails, serial numbers, or file names.
 * - Provider failures and retries NEVER overwrite or lose owner edits.
 */

import {
  BUDGET_SCAN_CAP,
  MONTHLY_SUMMARY_FIELD_MAX,
  MONTHLY_SUMMARY_NOTES_MAX,
  MONTHLY_SUMMARY_TITLE_MAX,
  addUtcMonths,
  buildInitialEditedDraft,
  collectMonthlyMissingData,
  contractState,
  costCenterKey,
  daysUntil,
  effectiveFiscalStartMonth,
  effectiveTimeZone,
  evaluatePeriodComparison,
  fiscalQuarterOf,
  fiscalYearOf,
  fiscalYearRange,
  isOwnedAsset,
  isoDate,
  monthPeriodError,
  monthPeriodLabel,
  monthPeriodRange,
  reportMonthPeriods,
  zonedDate,
  zonedParts,
  type CurrencyBucket,
  type MonthlyBudgetVarianceRow,
  type MonthlyBudgetsSnapshot,
  type MonthlyExecutiveAiDraft,
  type MonthlyExecutiveEditedDraft,
  type MonthlyExecutiveSnapshot,
  type MonthlyInventorySnapshot,
  type MonthlyRiskModuleStatus,
  type MonthlyRisksSnapshot,
  type MonthlySpendingSnapshot,
  type PriorMonthBaseline,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { grantsForUser } from "./lib/access";
import { resolveAiFor } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules, requireFeature, type CompanyModules } from "./lib/features";
import { costCenterResolver } from "./lib/fiscal";
import { assertUnscoped, denialFor, loadLocationScope } from "./lib/locationScope";
import { consumeRateLimits } from "./lib/rateLimit";

type Reader = QueryCtx | MutationCtx;

const STALE_RUN_MS = 5 * 60_000;
const RECENT_CAP = 12;
const INVOICE_SCAN_CAP = 5000;
const STOCK_ITEM_SCAN_CAP = 2000;
const STOCK_MOVEMENT_SCAN_CAP = 5000;
const RISK_HORIZON_DAYS = 90;
const BUDGET_ROW_CAP = 100;

async function requireMonthlySummaryAccess(ctx: Reader, mode: "read" | "write") {
  const access = await requireFeature(ctx, "reports", "reports.read");
  if (!access.permissions.includes("assets.read")) {
    throw itamError("FORBIDDEN", "Asset read access is required to view monthly executive summaries.");
  }
  if (mode === "write" && !access.permissions.includes("assets.write")) {
    throw itamError("FORBIDDEN", "Asset write access is required to draft or edit monthly executive summaries.");
  }
  assertUnscoped(access.scope, denialFor(access, "budget.read"), "Monthly executive summaries");
  return access;
}

function canEditSummary(
  row: Pick<Doc<"monthlyExecutiveSummaries">, "ownerUserId">,
  access: { user: { _id: Id<"users"> }; permissions: readonly string[] },
) {
  return row.ownerUserId === access.user._id || access.permissions.includes("admin.access");
}

function parseSnapshot(json: string): MonthlyExecutiveSnapshot | null {
  try {
    return JSON.parse(json) as MonthlyExecutiveSnapshot;
  } catch {
    return null;
  }
}

function parseAiDraft(json: string | undefined): MonthlyExecutiveAiDraft | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as MonthlyExecutiveAiDraft;
  } catch {
    return null;
  }
}

function parseEditedDraft(json: string): MonthlyExecutiveEditedDraft | null {
  try {
    return JSON.parse(json) as MonthlyExecutiveEditedDraft;
  } catch {
    return null;
  }
}

function addCurrencyBucket(map: Map<string, CurrencyBucket>, rawCurrency: string, amountMinor: number) {
  const currency = rawCurrency.trim().toUpperCase();
  const bucket = map.get(currency) ?? { currency, amountMinor: 0, count: 0 };
  bucket.amountMinor += amountMinor;
  bucket.count += 1;
  map.set(currency, bucket);
}

function sortedBuckets(map: Map<string, CurrencyBucket>): CurrencyBucket[] {
  return [...map.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

function validMoney(amountMinor: number | undefined, currency: string | undefined): currency is string {
  return (
    amountMinor !== undefined &&
    currency !== undefined &&
    currency.trim().length > 0 &&
    Number.isInteger(amountMinor) &&
    amountMinor >= 0
  );
}

function previousPeriodCode(period: string): { period: string; year: number; month: number } {
  const [yStr, mStr] = period.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const d = new Date(Date.UTC(year, month - 2, 1));
  return {
    period: d.toISOString().slice(0, 7),
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
  };
}

function clipText(value: string, max: number): string {
  const cleaned = value.replace(/\r\n?/g, "\n").trim();
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned;
}

type BuiltSnapshotBundle = {
  snapshot: MonthlyExecutiveSnapshot;
  includesInvoices: boolean;
  includesInventory: boolean;
  includesSupport: boolean;
  includesContracts: boolean;
  includesLicenses: boolean;
};

/**
 * Computes deterministic, aggregate-only totals for the selected calendar
 * month (and prior-month comparability baseline) respecting active modules and
 * caller permissions. Never includes employee names, emails, or serial numbers.
 */
async function buildMonthlySnapshot(
  ctx: Reader,
  args: {
    company: Doc<"tenants">;
    modules: CompanyModules;
    permissions: readonly string[];
    period: string;
    now: number;
  },
): Promise<BuiltSnapshotBundle> {
  const { company, modules, permissions, period, now } = args;
  const tenantId = company._id;
  const timeZone = effectiveTimeZone(company.timeZone);
  const periodError = monthPeriodError(period, now, timeZone);
  if (periodError) {
    throw itamError("BAD_REQUEST", periodError);
  }

  const [yStr, mStr] = period.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const range = monthPeriodRange(period, timeZone);
  const periodStartDay = zonedDate(range.start, timeZone);
  const periodEndDay = zonedDate(range.end - 1, timeZone);
  const generatedAtDay = zonedDate(now, timeZone);
  const isPartialMonth = now < range.end;
  const totalDaysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const daysElapsed = isPartialMonth
    ? Math.max(1, Math.min(totalDaysInMonth, zonedParts(now, timeZone).day))
    : totalDaysInMonth;

  const fiscalYearStartMonth = effectiveFiscalStartMonth(company.fiscalYearStartMonth);
  const periodCalendarStartUtc = Date.UTC(year, month - 1, 1);
  const fiscalYear = fiscalYearOf(periodCalendarStartUtc, fiscalYearStartMonth);
  const fiscalQuarter = fiscalQuarterOf(periodCalendarStartUtc, fiscalYearStartMonth);
  const fyRange = fiscalYearRange(fiscalYear, fiscalYearStartMonth);
  const fiscalStartDay = isoDate(fyRange.start);
  const fiscalEndDay = isoDate(fyRange.end - 86_400_000);

  const prev = previousPeriodCode(period);
  const priorRange = monthPeriodRange(prev.period, timeZone);
  const priorFiscalYear = fiscalYearOf(Date.UTC(prev.year, prev.month - 1, 1), fiscalYearStartMonth);

  const includesInvoices = hasFeature(modules, "invoices");
  const includesInventory = hasFeature(modules, "inventory") && permissions.includes("inventory.read");
  const includesSupport = hasFeature(modules, "support") && permissions.includes("support.read");
  const includesContracts = hasFeature(modules, "contracts");
  const includesLicenses = hasFeature(modules, "licenses");

  /* ------------------------------- 1. Invoices ------------------------------- */
  const invoicesMap = new Map<string, CurrencyBucket>();
  const priorInvoicesMap = new Map<string, CurrencyBucket>();
  let invoiceCount = 0;
  let invoicesMissingAmount = 0;
  let priorInvoiceCount = 0;
  let priorInvoicesMissingAmount = 0;

  if (includesInvoices) {
    const invoices = await ctx.db
      .query("invoices")
      .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(INVOICE_SCAN_CAP);
    for (const inv of invoices) {
      const invDay = inv.invoiceDate !== undefined ? zonedDate(inv.invoiceDate, "UTC") : zonedDate(inv.createdAt, timeZone);
      const invPeriod = invDay.slice(0, 7);
      if (invPeriod === period) {
        invoiceCount += 1;
        if (validMoney(inv.amountMinor, inv.currency)) {
          addCurrencyBucket(invoicesMap, inv.currency, inv.amountMinor!);
        } else {
          invoicesMissingAmount += 1;
        }
      } else if (invPeriod === prev.period) {
        priorInvoiceCount += 1;
        if (validMoney(inv.amountMinor, inv.currency)) {
          addCurrencyBucket(priorInvoicesMap, inv.currency, inv.amountMinor!);
        } else {
          priorInvoicesMissingAmount += 1;
        }
      }
    }
  }

  /* ------------------------ 2. Categories & Budgets ------------------------- */
  const categories = await ctx.db
    .query("categories")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(500);
  const categoryMap = new Map<Id<"categories">, Doc<"categories">>();
  let refreshPolicyCount = 0;
  for (const cat of categories) {
    categoryMap.set(cat._id, cat);
    if (cat.kind !== "stock" && cat.refreshPolicy) refreshPolicyCount += 1;
  }

  type BudgetAcc = {
    costCenter: string;
    currency: string;
    budgetMinor: number | null;
    actualMinor: number;
    proceedsMinor: number;
    assetCount: number;
  };
  const budgetMap = new Map<string, BudgetAcc>();
  const budgetRowFor = (costCenter: string, currency: string) => {
    const upperCurrency = currency.trim().toUpperCase();
    const key = `${costCenterKey(costCenter)}|${upperCurrency}`;
    let row = budgetMap.get(key);
    if (!row) {
      row = {
        costCenter,
        currency: upperCurrency,
        budgetMinor: null,
        actualMinor: 0,
        proceedsMinor: 0,
        assetCount: 0,
      };
      budgetMap.set(key, row);
    }
    return row;
  };

  const configuredBudgets = await ctx.db
    .query("costCenterBudgets")
    .withIndex("by_company_year", (q) => q.eq("tenantId", tenantId).eq("fiscalYear", fiscalYear))
    .take(500);
  for (const b of configuredBudgets) {
    const row = budgetRowFor(b.costCenter, b.currency);
    row.costCenter = b.costCenter;
    row.budgetMinor = b.amountMinor;
  }

  /* ----------------------- 3. Assets (spend, inv, FY) ----------------------- */
  const resolveCostCenter = await costCenterResolver(ctx, tenantId);
  const assetRows = await ctx.db
    .query("assets")
    .withIndex("by_company_and_tag", (q) => q.eq("tenantId", tenantId))
    .take(BUDGET_SCAN_CAP + 1);
  const budgetCapped = assetRows.length > BUDGET_SCAN_CAP;
  const scannedAssets = assetRows.slice(0, BUDGET_SCAN_CAP);

  const purchasesMap = new Map<string, CurrencyBucket>();
  const priorPurchasesMap = new Map<string, CurrencyBucket>();
  const unassignedBudgetMap = new Map<string, CurrencyBucket>();

  let assetPurchaseCount = 0;
  let assetPurchasesMissingCost = 0;
  let priorAssetPurchaseCount = 0;
  let priorAssetPurchasesMissingCost = 0;
  let assetsAddedCount = 0;
  let priorAssetsAddedCount = 0;
  let assetsArchivedCount = 0;
  let activeAssetsAtEnd = 0;
  let activeAssetsMissingCost = 0;
  let budgetMissingCostAssets = 0;

  let warrantiesExpiringCount = 0;
  let warrantiesExpiredActiveCount = 0;
  let assetsMissingWarrantyCount = 0;
  let refreshDueCount = 0;

  const asOfMs = Date.parse(`${generatedAtDay}T00:00:00Z`);
  const horizonMs = asOfMs + RISK_HORIZON_DAYS * 86_400_000;

  for (const asset of scannedAssets) {
    const owned = isOwnedAsset(asset.ownership);
    const hasValidCost = validMoney(asset.purchaseCostMinor, asset.purchaseCurrency);

    // Monthly purchases (calendar date stored at UTC midnight)
    if (owned && asset.purchaseDate !== undefined) {
      const purchasePeriod = zonedDate(asset.purchaseDate, "UTC").slice(0, 7);
      if (purchasePeriod === period) {
        assetPurchaseCount += 1;
        if (hasValidCost) {
          addCurrencyBucket(purchasesMap, asset.purchaseCurrency!, asset.purchaseCostMinor!);
        } else {
          assetPurchasesMissingCost += 1;
        }
      } else if (purchasePeriod === prev.period) {
        priorAssetPurchaseCount += 1;
        if (hasValidCost) {
          addCurrencyBucket(priorPurchasesMap, asset.purchaseCurrency!, asset.purchaseCostMinor!);
        } else {
          priorAssetPurchasesMissingCost += 1;
        }
      }

      // Fiscal-year budget actuals (matches fiscal.budgets)
      if (asset.purchaseDate >= fyRange.start && asset.purchaseDate < fyRange.end) {
        if (hasValidCost) {
          const cc = await resolveCostCenter(asset);
          if (cc) {
            const row = budgetRowFor(cc, asset.purchaseCurrency!);
            row.actualMinor += asset.purchaseCostMinor!;
            row.assetCount += 1;
          } else {
            addCurrencyBucket(unassignedBudgetMap, asset.purchaseCurrency!, asset.purchaseCostMinor!);
          }
        } else {
          budgetMissingCostAssets += 1;
        }
      }
    }

    // Asset inventory changes
    if (asset.createdAt >= range.start && asset.createdAt < range.end) {
      assetsAddedCount += 1;
    } else if (asset.createdAt >= priorRange.start && asset.createdAt < priorRange.end) {
      priorAssetsAddedCount += 1;
    }

    const archivedAt = asset.isArchived ? (asset.archivedAt ?? asset.updatedAt) : undefined;
    if (archivedAt !== undefined && archivedAt >= range.start && archivedAt < range.end) {
      assetsArchivedCount += 1;
    }

    if (asset.createdAt < range.end && (archivedAt === undefined || archivedAt >= range.end)) {
      activeAssetsAtEnd += 1;
      if (owned && !hasValidCost) {
        activeAssetsMissingCost += 1;
      }
    }

    // Current upcoming risks (warranties & refresh policies) for active operational assets
    if (!asset.isArchived && asset.status !== "retired" && asset.status !== "lost") {
      if (asset.warrantyExpiresAt === undefined) {
        assetsMissingWarrantyCount += 1;
      } else if (asset.warrantyExpiresAt < asOfMs) {
        warrantiesExpiredActiveCount += 1;
      } else if (asset.warrantyExpiresAt <= horizonMs) {
        warrantiesExpiringCount += 1;
      }

      if (owned) {
        const cat = categoryMap.get(asset.categoryId);
        if (cat && cat.kind !== "stock" && cat.refreshPolicy) {
          const { schedule } = cat.refreshPolicy;
          const due =
            schedule.basis === "warranty"
              ? (asset.warrantyExpiresAt ?? null)
              : asset.purchaseDate === undefined
                ? null
                : addUtcMonths(asset.purchaseDate, schedule.months);
          if (due !== null && due <= horizonMs) {
            refreshDueCount += 1;
          }
        }
      }
    }
  }

  /* ----------------------- 4. Disposals & Asset Sales ----------------------- */
  const fyEndExclusiveDay = isoDate(fyRange.end);
  const disposals = await ctx.db
    .query("assetDisposals")
    .withIndex("by_company_and_day", (q) =>
      q.eq("tenantId", tenantId).gte("disposedDay", fiscalStartDay).lt("disposedDay", fyEndExclusiveDay),
    )
    .take(BUDGET_SCAN_CAP);

  const salesMap = new Map<string, CurrencyBucket>();
  let assetsDisposedCount = 0;
  let assetSaleCount = 0;
  let assetSalesMissingProceeds = 0;

  for (const disposal of disposals) {
    const inPeriod = disposal.disposedDay.slice(0, 7) === period;
    if (inPeriod) {
      assetsDisposedCount += 1;
    }
    if (disposal.method !== "resold") continue;

    const hasValidProceeds = validMoney(disposal.proceedsMinor, disposal.currency);
    if (inPeriod) {
      assetSaleCount += 1;
      if (hasValidProceeds) {
        addCurrencyBucket(salesMap, disposal.currency!, disposal.proceedsMinor!);
      } else {
        assetSalesMissingProceeds += 1;
      }
    }
    if (hasValidProceeds) {
      const asset = await ctx.db.get(disposal.assetId);
      if (asset && asset.tenantId === tenantId) {
        const cc = await resolveCostCenter(asset);
        if (cc) {
          const row = budgetRowFor(cc, disposal.currency!);
          row.proceedsMinor += disposal.proceedsMinor!;
        }
      }
    }
  }

  /* --------------------- 5. Stock Movements & Low Stock --------------------- */
  let stockReceiptsCount = 0;
  let stockReceiptsUnits = 0;
  let stockIssuesCount = 0;
  let stockIssuesUnits = 0;
  let stockReturnsCount = 0;
  let stockAdjustmentsCount = 0;
  let stockNetUnitChange = 0;
  let stockItemsAtEnd = 0;
  let stockUnitsAtEnd = 0;
  let stockItemsMissingCost = 0;
  let priorStockReceiptsUnits = 0;
  let priorStockIssuesUnits = 0;
  let lowStockItemsCount = 0;

  const inventoryStatus: MonthlyRiskModuleStatus = !hasFeature(modules, "inventory")
    ? "module_off"
    : !permissions.includes("inventory.read")
      ? "no_permission"
      : "available";

  if (includesInventory) {
    const movementTypes = ["receipt", "issue", "return", "adjustment", "count"] as const;
    let postMonthNetChange = 0;

    for (const movementType of movementTypes) {
      const moves = await ctx.db
        .query("stockMovements")
        .withIndex("by_company_type_created", (q) =>
          q.eq("tenantId", tenantId).eq("movementType", movementType).gte("createdAt", priorRange.start),
        )
        .take(STOCK_MOVEMENT_SCAN_CAP);

      for (const move of moves) {
        if (move.createdAt >= range.end) {
          // Undo post-month net stock unit changes to reconstruct month-end total units.
          postMonthNetChange += movementType === "issue" ? -Math.abs(move.quantity) : move.quantity;
          continue;
        }
        if (move.createdAt >= range.start) {
          if (movementType === "receipt") {
            stockReceiptsCount += 1;
            stockReceiptsUnits += Math.abs(move.quantity);
            stockNetUnitChange += Math.abs(move.quantity);
          } else if (movementType === "issue") {
            const units = Math.abs(move.quantity);
            stockIssuesCount += 1;
            stockIssuesUnits += units;
            stockNetUnitChange -= units;
          } else if (movementType === "return") {
            stockReturnsCount += 1;
            stockNetUnitChange += Math.abs(move.quantity);
          } else {
            stockAdjustmentsCount += 1;
            stockNetUnitChange += move.quantity;
          }
        } else {
          // Prior month baseline
          if (movementType === "receipt") {
            priorStockReceiptsUnits += Math.abs(move.quantity);
          } else if (movementType === "issue") {
            priorStockIssuesUnits += Math.abs(move.quantity);
          }
        }
      }
    }

    const defaultReorder = company.defaultReorderPoint ?? 3;
    const stockItems = await ctx.db
      .query("stockItems")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(STOCK_ITEM_SCAN_CAP);

    let currentStockUnits = 0;
    for (const item of stockItems) {
      if (item.createdAt < range.end) {
        stockItemsAtEnd += 1;
      }
      if (!validMoney(item.unitCostMinor, item.unitCurrency)) {
        stockItemsMissingCost += 1;
      }
      const balances = await ctx.db
        .query("stockBalances")
        .withIndex("by_item", (q) => q.eq("stockItemId", item._id))
        .take(200);
      let itemQty = 0;
      for (const bal of balances) {
        if (bal.tenantId === tenantId) itemQty += bal.quantity;
      }
      currentStockUnits += itemQty;
      const threshold = item.reorderPoint ?? defaultReorder;
      if (itemQty <= threshold) {
        lowStockItemsCount += 1;
      }
    }
    stockUnitsAtEnd = Math.max(0, currentStockUnits - postMonthNetChange);
  }

  /* --------------------------- 6. Upcoming Risks ---------------------------- */
  const supportStatus: MonthlyRiskModuleStatus = !hasFeature(modules, "support")
    ? "module_off"
    : !permissions.includes("support.read")
      ? "no_permission"
      : "available";

  let openReliabilityReviewsCount = 0;
  if (includesSupport) {
    const reviews = await ctx.db
      .query("reliabilityReviews")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(500);
    openReliabilityReviewsCount = reviews.length;
  }

  const contractsStatus: MonthlyRiskModuleStatus = includesContracts ? "available" : "module_off";
  let contractsExpiringCount = 0;
  let contractsDecisionPassedCount = 0;
  if (includesContracts) {
    const contracts = await ctx.db
      .query("contracts")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(500);
    for (const c of contracts) {
      const st = contractState(c, generatedAtDay, RISK_HORIZON_DAYS);
      if (st === "decide_soon" || st === "decision_passed") {
        contractsExpiringCount += 1;
      }
      if (st === "decision_passed") {
        contractsDecisionPassedCount += 1;
      }
    }
  }

  const licensesStatus: MonthlyRiskModuleStatus = includesLicenses ? "available" : "module_off";
  let licensesRenewingCount = 0;
  if (includesLicenses) {
    const licenses = await ctx.db
      .query("softwareLicenses")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(500);
    for (const lic of licenses) {
      if (!lic.renewalDay) continue;
      const days = daysUntil(lic.renewalDay, generatedAtDay);
      if (days !== null && days >= 0 && days <= RISK_HORIZON_DAYS) {
        licensesRenewingCount += 1;
      }
    }
  }

  /* ------------------------- 7. Assemble Snapshot --------------------------- */
  const spending: MonthlySpendingSnapshot = {
    invoicesAvailable: includesInvoices,
    invoicesByCurrency: sortedBuckets(invoicesMap),
    invoiceCount,
    invoicesMissingAmount,
    assetPurchasesByCurrency: sortedBuckets(purchasesMap),
    assetPurchaseCount,
    assetPurchasesMissingCost,
    assetSalesByCurrency: sortedBuckets(salesMap),
    assetSaleCount,
    assetSalesMissingProceeds,
  };

  const inventory: MonthlyInventorySnapshot = {
    inventoryAvailable: includesInventory,
    assetsAddedCount,
    assetsArchivedCount,
    assetsDisposedCount,
    activeAssetsAtEnd,
    activeAssetsMissingCost,
    stockReceiptsCount,
    stockReceiptsUnits,
    stockIssuesCount,
    stockIssuesUnits,
    stockReturnsCount,
    stockAdjustmentsCount,
    stockNetUnitChange,
    stockItemsAtEnd,
    stockUnitsAtEnd,
    stockItemsMissingCost,
  };

  const budgetRows: MonthlyBudgetVarianceRow[] = [...budgetMap.values()]
    .map((r) => {
      const netSpendMinor = r.actualMinor - r.proceedsMinor;
      const remainingMinor = r.budgetMinor === null ? null : r.budgetMinor - r.actualMinor;
      const variancePct =
        r.budgetMinor !== null && r.budgetMinor > 0
          ? Math.round(((r.actualMinor - r.budgetMinor) / r.budgetMinor) * 1000) / 10
          : null;
      const overBudget = r.budgetMinor !== null && r.actualMinor > r.budgetMinor;
      return {
        costCenter: r.costCenter,
        currency: r.currency,
        budgetMinor: r.budgetMinor,
        actualMinor: r.actualMinor,
        proceedsMinor: r.proceedsMinor,
        netSpendMinor,
        remainingMinor,
        variancePct,
        overBudget,
        assetCount: r.assetCount,
      };
    })
    .sort(
      (a, b) =>
        Number(b.overBudget) - Number(a.overBudget) ||
        b.actualMinor - a.actualMinor ||
        a.costCenter.localeCompare(b.costCenter) ||
        a.currency.localeCompare(b.currency),
    )
    .slice(0, BUDGET_ROW_CAP);

  const budgets: MonthlyBudgetsSnapshot = {
    fiscalYear,
    fiscalQuarter,
    fiscalYearStartMonth,
    fiscalStartDay,
    fiscalEndDay,
    rows: budgetRows,
    unassignedSpendByCurrency: sortedBuckets(unassignedBudgetMap),
    missingCostAssets: budgetMissingCostAssets,
    configuredBudgetCount: configuredBudgets.length,
    overBudgetCount: budgetRows.filter((r) => r.overBudget).length,
    capped: budgetCapped,
  };

  const risks: MonthlyRisksSnapshot = {
    horizonDays: RISK_HORIZON_DAYS,
    asOfDay: generatedAtDay,
    warrantiesExpiringCount,
    warrantiesExpiredActiveCount,
    assetsMissingWarrantyCount,
    refreshDueCount,
    refreshPolicyCount,
    supportStatus,
    openReliabilityReviewsCount,
    contractsStatus,
    contractsExpiringCount,
    contractsDecisionPassedCount,
    licensesStatus,
    licensesRenewingCount,
    inventoryStatus,
    lowStockItemsCount,
  };

  const isEmptyMonth =
    invoiceCount === 0 &&
    assetPurchaseCount === 0 &&
    assetSaleCount === 0 &&
    assetsAddedCount === 0 &&
    assetsArchivedCount === 0 &&
    assetsDisposedCount === 0 &&
    stockReceiptsCount === 0 &&
    stockIssuesCount === 0 &&
    stockReturnsCount === 0 &&
    stockAdjustmentsCount === 0;

  const priorHasActivity =
    priorInvoiceCount > 0 ||
    priorAssetPurchaseCount > 0 ||
    priorAssetsAddedCount > 0 ||
    priorStockReceiptsUnits > 0 ||
    priorStockIssuesUnits > 0;

  const prior: PriorMonthBaseline = {
    period: prev.period,
    fiscalYear: priorFiscalYear,
    hasActivity: priorHasActivity,
    invoicesByCurrency: sortedBuckets(priorInvoicesMap),
    invoicesMissingAmount: priorInvoicesMissingAmount,
    assetPurchasesByCurrency: sortedBuckets(priorPurchasesMap),
    assetPurchasesMissingCost: priorAssetPurchasesMissingCost,
    assetsAddedCount: priorAssetsAddedCount,
    stockReceiptsUnits: priorStockReceiptsUnits,
    stockIssuesUnits: priorStockIssuesUnits,
  };

  const periodLabel = monthPeriodLabel(period);
  const comparison = evaluatePeriodComparison({
    period,
    fiscalYear,
    isPartialMonth,
    isEmptyMonth,
    spending,
    inventory,
    prior,
  });

  const missing = collectMonthlyMissingData({
    periodLabel,
    fiscalYear,
    spending,
    inventory,
    budgets,
    risks,
  });

  const currenciesSet = new Set<string>();
  for (const b of spending.invoicesByCurrency) currenciesSet.add(b.currency);
  for (const b of spending.assetPurchasesByCurrency) currenciesSet.add(b.currency);
  for (const b of spending.assetSalesByCurrency) currenciesSet.add(b.currency);
  for (const r of budgets.rows) currenciesSet.add(r.currency);
  for (const b of budgets.unassignedSpendByCurrency) currenciesSet.add(b.currency);

  const snapshot: MonthlyExecutiveSnapshot = {
    companyName: company.brandName || company.name,
    period,
    periodLabel,
    timeZone,
    periodStartDay,
    periodEndDay,
    generatedAtDay,
    isPartialMonth,
    daysElapsed,
    totalDaysInMonth,
    fiscalYear,
    fiscalQuarter,
    fiscalYearStartMonth,
    currenciesPresent: [...currenciesSet].sort(),
    isEmptyMonth,
    incompleteCostData: missing.incompleteCostData,
    missingDataItems: missing.items,
    spending,
    inventory,
    budgets,
    risks,
    comparison,
  };

  return {
    snapshot,
    includesInvoices,
    includesInventory,
    includesSupport,
    includesContracts,
    includesLicenses,
  };
}

function presentSummaryListItem(row: Doc<"monthlyExecutiveSummaries">) {
  const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
  const snapshot = parseSnapshot(row.snapshotJson);
  const edited = parseEditedDraft(row.editedDraftJson);
  return {
    id: row._id,
    period: row.period,
    periodLabel: snapshot?.periodLabel ?? monthPeriodLabel(row.period),
    fiscalYear: row.fiscalYear,
    fiscalQuarter: row.fiscalQuarter,
    isPartialMonth: row.isPartialMonth,
    status: stale ? ("failed" as const) : row.status,
    readBy: row.readBy ?? null,
    error: stale ? "The executive summary draft did not finish. Your manual edits are unchanged." : (row.error ?? null),
    title: edited?.title ?? `${monthPeriodLabel(row.period)} Executive Summary`,
    editedByOwner: edited?.editedByOwner ?? false,
    hasAiDraft: Boolean(row.aiDraftJson),
    isEmptyMonth: snapshot?.isEmptyMonth ?? false,
    incompleteCostData: snapshot?.incompleteCostData ?? false,
    comparable: snapshot?.comparison.comparable ?? false,
    currenciesPresent: snapshot?.currenciesPresent ?? [],
    ownerUserId: row.ownerUserId,
    reviewedAt: row.reviewedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/* ---------------------------------- queries --------------------------------- */

export const status = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireMonthlySummaryAccess(ctx, "read");
    const tenantId = access.company._id;
    const ai = await resolveAiFor(ctx, tenantId, "monthlyExecutiveSummary");
    const timeZone = effectiveTimeZone(access.company.timeZone);
    const availablePeriods = reportMonthPeriods(Date.now(), 24, timeZone).map((period) => ({
      period,
      label: monthPeriodLabel(period),
    }));

    const rows = await ctx.db
      .query("monthlyExecutiveSummaries")
      .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
      .order("desc")
      .take(RECENT_CAP);

    const recentSummaries = rows.map(presentSummaryListItem);
    return {
      enabled: ai.enabled,
      disabledReason: ai.enabled ? null : ai.reason,
      provider: ai.enabled ? ai.call.provider : null,
      model: ai.enabled ? ai.call.model : null,
      canCreate: access.permissions.includes("assets.write"),
      timeZone,
      fiscalYearStartMonth: effectiveFiscalStartMonth(access.company.fiscalYearStartMonth),
      availablePeriods,
      latestSummary: recentSummaries[0] ?? null,
      recentSummaries,
    };
  },
});

export const get = query({
  args: { summaryId: v.id("monthlyExecutiveSummaries") },
  handler: async (ctx, args) => {
    const access = await requireMonthlySummaryAccess(ctx, "read");
    const row = await requireCompanyDoc(
      await ctx.db.get(args.summaryId),
      access.company._id,
      "Monthly executive summary was not found.",
    );
    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    const owner = await ctx.db.get(row.ownerUserId);
    const reviewer = row.reviewedByUserId ? await ctx.db.get(row.reviewedByUserId) : null;

    return {
      id: row._id,
      period: row.period,
      timeZone: row.timeZone,
      fiscalYear: row.fiscalYear,
      fiscalQuarter: row.fiscalQuarter,
      isPartialMonth: row.isPartialMonth,
      status: stale ? ("failed" as const) : row.status,
      readBy: row.readBy ?? null,
      error: stale ? "The executive summary draft did not finish. Your manual edits are unchanged." : (row.error ?? null),
      snapshot: parseSnapshot(row.snapshotJson),
      aiDraft: parseAiDraft(row.aiDraftJson),
      editedDraft: parseEditedDraft(row.editedDraftJson),
      ownerUserId: row.ownerUserId,
      ownerName: owner && owner.tenantId === access.company._id ? owner.displayName : "Report owner",
      reviewedAt: row.reviewedAt ?? null,
      reviewedAtDay: row.reviewedAt ? zonedDate(row.reviewedAt, row.timeZone) : null,
      reviewedByName: reviewer && reviewer.tenantId === access.company._id ? reviewer.displayName : null,
      canEdit: access.permissions.includes("assets.write") && canEditSummary(row, access),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  },
});

/* --------------------------------- mutations -------------------------------- */

/**
 * Creates a monthly executive summary for the chosen month. When
 * `generateWithAi` is true, schedules the configured AI provider; when false,
 * creates an editable deterministic draft immediately so manual work works
 * even when AI is turned off or unavailable.
 */
export const create = mutation({
  args: {
    period: v.string(),
    generateWithAi: v.boolean(),
    ownerNotes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requireMonthlySummaryAccess(ctx, "write");
    const tenantId = access.company._id;
    const modules = await loadModules(ctx, tenantId);

    const now = Date.now();
    let readBy: string | undefined;
    if (args.generateWithAi) {
      const ai = await resolveAiFor(ctx, tenantId, "monthlyExecutiveSummary");
      if (!ai.enabled) {
        throw itamError("FORBIDDEN", ai.reason);
      }
      const recentRuns = await ctx.db
        .query("monthlyExecutiveSummaries")
        .withIndex("by_company_created", (q) => q.eq("tenantId", tenantId))
        .order("desc")
        .take(5);
      const runningMatch = recentRuns.find(
        (r) =>
          r.status === "running" &&
          now - r.updatedAt < STALE_RUN_MS &&
          r.ownerUserId === access.user._id &&
          r.period === args.period.trim(),
      );
      if (runningMatch) {
        return { summaryId: runningMatch._id };
      }
      const limitMessage = "Too many executive summary drafts in a short time. Wait a minute and try again.";
      const limit = await consumeRateLimits(
        ctx,
        [
          { key: `monthly-summary:user:${access.user._id}`, windowMs: 60_000, max: 6, message: limitMessage },
          { key: `monthly-summary:company:${tenantId}`, windowMs: 60_000, max: 20, message: limitMessage },
        ],
        1,
      );
      if (!limit.ok) {
        throw itamError("BAD_REQUEST", limit.message);
      }
      readBy = `${ai.call.provider}:${ai.call.model}`;
    }

    const built = await buildMonthlySnapshot(ctx, {
      company: access.company,
      modules,
      permissions: access.permissions,
      period: args.period,
      now,
    });

    const cleanedNotes = clipText(args.ownerNotes ?? "", MONTHLY_SUMMARY_NOTES_MAX);
    const initialEdited = buildInitialEditedDraft(built.snapshot, null, now, cleanedNotes);

    const summaryId = await ctx.db.insert("monthlyExecutiveSummaries", {
      tenantId,
      ownerUserId: access.user._id,
      period: built.snapshot.period,
      timeZone: built.snapshot.timeZone,
      fiscalYear: built.snapshot.fiscalYear,
      fiscalQuarter: built.snapshot.fiscalQuarter,
      isPartialMonth: built.snapshot.isPartialMonth,
      status: args.generateWithAi ? "running" : "draft",
      ...(readBy ? { readBy } : {}),
      snapshotJson: JSON.stringify(built.snapshot),
      editedDraftJson: JSON.stringify(initialEdited),
      includesSupport: built.includesSupport,
      includesContracts: built.includesContracts,
      includesLicenses: built.includesLicenses,
      includesInventory: built.includesInventory,
      includesInvoices: built.includesInvoices,
      createdAt: now,
      updatedAt: now,
    });

    if (args.generateWithAi) {
      await ctx.scheduler.runAfter(0, internal.monthlyExecutiveSummariesAnalyze.run, { summaryId });
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "monthly_executive_summary.created",
      entityTable: "monthlyExecutiveSummaries",
      entityId: summaryId,
      afterJson: JSON.stringify({
        period: built.snapshot.period,
        fiscalYear: built.snapshot.fiscalYear,
        fiscalQuarter: built.snapshot.fiscalQuarter,
        generateWithAi: args.generateWithAi,
        isPartialMonth: built.snapshot.isPartialMonth,
        isEmptyMonth: built.snapshot.isEmptyMonth,
        comparable: built.snapshot.comparison.comparable,
        ...(readBy ? { readBy } : {}),
      }),
    });

    return { summaryId };
  },
});

/**
 * Retries or runs the AI draft on an existing summary without touching the
 * report owner's manual edits (`editedDraftJson` is preserved if
 * `editedByOwner === true`).
 */
export const retryAi = mutation({
  args: { summaryId: v.id("monthlyExecutiveSummaries") },
  handler: async (ctx, args) => {
    const access = await requireMonthlySummaryAccess(ctx, "write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.summaryId),
      tenantId,
      "Monthly executive summary was not found.",
    );
    if (!canEditSummary(row, access)) {
      throw itamError("FORBIDDEN", "Only the report owner or an admin can run AI drafting for this summary.");
    }
    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    if (row.status === "running" && !stale) {
      throw itamError("CONFLICT", "An AI draft is already running for this summary.");
    }

    const ai = await resolveAiFor(ctx, tenantId, "monthlyExecutiveSummary");
    if (!ai.enabled) {
      throw itamError("FORBIDDEN", ai.reason);
    }

    const limitMessage = "Too many executive summary drafts in a short time. Wait a minute and try again.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `monthly-summary:user:${access.user._id}`, windowMs: 60_000, max: 6, message: limitMessage },
        { key: `monthly-summary:company:${tenantId}`, windowMs: 60_000, max: 20, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    const now = Date.now();
    const modules = await loadModules(ctx, tenantId);
    const built = await buildMonthlySnapshot(ctx, {
      company: access.company,
      modules,
      permissions: access.permissions,
      period: row.period,
      now,
    });
    const readBy = `${ai.call.provider}:${ai.call.model}`;

    // Preserve `editedDraftJson` and `reviewedAt` across retries!
    await ctx.db.patch(row._id, {
      status: "running",
      readBy,
      error: undefined,
      snapshotJson: JSON.stringify(built.snapshot),
      isPartialMonth: built.snapshot.isPartialMonth,
      includesSupport: built.includesSupport,
      includesContracts: built.includesContracts,
      includesLicenses: built.includesLicenses,
      includesInventory: built.includesInventory,
      includesInvoices: built.includesInvoices,
      updatedAt: now,
    });

    await ctx.scheduler.runAfter(0, internal.monthlyExecutiveSummariesAnalyze.run, { summaryId: row._id });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "monthly_executive_summary.ai_retried",
      entityTable: "monthlyExecutiveSummaries",
      entityId: row._id,
      afterJson: JSON.stringify({ period: row.period, readBy }),
    });

    return { summaryId: row._id };
  },
});

/** Saves report owner edits to the summary narrative. Always preserves work even if AI failed. */
export const saveDraft = mutation({
  args: {
    summaryId: v.id("monthlyExecutiveSummaries"),
    title: v.string(),
    overview: v.string(),
    spendingSummary: v.string(),
    inventorySummary: v.string(),
    budgetSummary: v.string(),
    risksSummary: v.string(),
    nextSteps: v.string(),
    ownerNotes: v.string(),
  },
  handler: async (ctx, args) => {
    const access = await requireMonthlySummaryAccess(ctx, "write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.summaryId),
      tenantId,
      "Monthly executive summary was not found.",
    );
    if (!canEditSummary(row, access)) {
      throw itamError("FORBIDDEN", "Only the report owner or an admin can edit this executive summary.");
    }

    const title = clipText(args.title, MONTHLY_SUMMARY_TITLE_MAX);
    if (!title) {
      throw itamError("BAD_REQUEST", "Give the executive summary a title.");
    }
    const now = Date.now();
    const edited: MonthlyExecutiveEditedDraft = {
      title,
      overview: clipText(args.overview, MONTHLY_SUMMARY_FIELD_MAX),
      spendingSummary: clipText(args.spendingSummary, MONTHLY_SUMMARY_FIELD_MAX),
      inventorySummary: clipText(args.inventorySummary, MONTHLY_SUMMARY_FIELD_MAX),
      budgetSummary: clipText(args.budgetSummary, MONTHLY_SUMMARY_FIELD_MAX),
      risksSummary: clipText(args.risksSummary, MONTHLY_SUMMARY_FIELD_MAX),
      nextSteps: clipText(args.nextSteps, MONTHLY_SUMMARY_FIELD_MAX),
      ownerNotes: clipText(args.ownerNotes, MONTHLY_SUMMARY_NOTES_MAX),
      editedByOwner: true,
      updatedAt: now,
    };

    // Editing an approved summary reopens it for re-confirmation before distribution.
    const nextStatus =
      row.status === "approved" ? (row.aiDraftJson ? ("ready" as const) : ("draft" as const)) : row.status;

    await ctx.db.patch(row._id, {
      editedDraftJson: JSON.stringify(edited),
      status: nextStatus,
      ...(row.status === "approved" ? { reviewedAt: undefined, reviewedByUserId: undefined } : {}),
      updatedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "monthly_executive_summary.edited",
      entityTable: "monthlyExecutiveSummaries",
      entityId: row._id,
      afterJson: JSON.stringify({ period: row.period, title }),
    });

    return { ok: true };
  },
});

/** Explicitly copies the AI draft into the owner editor (preserving reviewer notes). */
export const applyAiDraft = mutation({
  args: { summaryId: v.id("monthlyExecutiveSummaries") },
  handler: async (ctx, args) => {
    const access = await requireMonthlySummaryAccess(ctx, "write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.summaryId),
      tenantId,
      "Monthly executive summary was not found.",
    );
    if (!canEditSummary(row, access)) {
      throw itamError("FORBIDDEN", "Only the report owner or an admin can edit this executive summary.");
    }
    const snapshot = parseSnapshot(row.snapshotJson);
    const aiDraft = parseAiDraft(row.aiDraftJson);
    if (!snapshot || !aiDraft) {
      throw itamError("BAD_REQUEST", "No AI draft is available to apply.");
    }
    const existing = parseEditedDraft(row.editedDraftJson);
    const now = Date.now();
    const replaced = buildInitialEditedDraft(snapshot, aiDraft, now, existing?.ownerNotes ?? "");

    await ctx.db.patch(row._id, {
      editedDraftJson: JSON.stringify(replaced),
      status: "ready",
      reviewedAt: undefined,
      reviewedByUserId: undefined,
      updatedAt: now,
    });

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "monthly_executive_summary.ai_draft_applied",
      entityTable: "monthlyExecutiveSummaries",
      entityId: row._id,
    });

    return { ok: true };
  },
});

/** Marks the executive summary as reviewed by the report owner (or reopens it as a draft). */
export const setApproval = mutation({
  args: {
    summaryId: v.id("monthlyExecutiveSummaries"),
    approved: v.boolean(),
  },
  handler: async (ctx, args) => {
    const access = await requireMonthlySummaryAccess(ctx, "write");
    const tenantId = access.company._id;
    const row = await requireCompanyDoc(
      await ctx.db.get(args.summaryId),
      tenantId,
      "Monthly executive summary was not found.",
    );
    if (!canEditSummary(row, access)) {
      throw itamError("FORBIDDEN", "Only the report owner or an admin can approve this executive summary.");
    }
    const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
    if (row.status === "running" && !stale) {
      throw itamError("CONFLICT", "Wait for the AI draft to finish before changing approval status.");
    }
    const now = Date.now();
    if (args.approved) {
      await ctx.db.patch(row._id, {
        status: "approved",
        reviewedAt: now,
        reviewedByUserId: access.user._id,
        updatedAt: now,
      });
    } else {
      await ctx.db.patch(row._id, {
        status: row.aiDraftJson ? "ready" : "draft",
        reviewedAt: undefined,
        reviewedByUserId: undefined,
        updatedAt: now,
      });
    }

    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: args.approved ? "monthly_executive_summary.approved" : "monthly_executive_summary.reopened",
      entityTable: "monthlyExecutiveSummaries",
      entityId: row._id,
      afterJson: JSON.stringify({ period: row.period, approved: args.approved }),
    });

    return { ok: true };
  },
});

/* ------------------------------ internal worker ----------------------------- */

/**
 * Re-verifies active company, enabled modules, report owner's live permissions,
 * all-locations scope, and the `monthlyExecutiveSummary` AI opt-in immediately
 * before sending aggregate report totals to any AI provider.
 */
export const loadForRun = internalQuery({
  args: { summaryId: v.id("monthlyExecutiveSummaries") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.summaryId);
    if (!row || row.status !== "running") return null;

    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "This company is suspended.", snapshotJson: null };
    }
    const modules = await loadModules(ctx, row.tenantId);
    if (!hasFeature(modules, "reports")) {
      return { ai: null, aiDisabledReason: "Reports is turned off for this company.", snapshotJson: null };
    }
    if (
      (row.includesInvoices && !hasFeature(modules, "invoices")) ||
      (row.includesInventory && !hasFeature(modules, "inventory")) ||
      (row.includesSupport && !hasFeature(modules, "support")) ||
      (row.includesContracts && !hasFeature(modules, "contracts")) ||
      (row.includesLicenses && !hasFeature(modules, "licenses"))
    ) {
      return {
        ai: null,
        aiDisabledReason: "Company module settings changed while this summary was queued. Start the draft again.",
        snapshotJson: null,
      };
    }

    const owner = await ctx.db.get(row.ownerUserId);
    if (!owner || owner.tenantId !== row.tenantId || owner.isArchived || !owner.accountEnabled || owner.lifecycle !== "active") {
      return { ai: null, aiDisabledReason: "The report owner account is no longer active.", snapshotJson: null };
    }

    const { permissions } = await grantsForUser(ctx, owner);
    if (
      !permissions.includes("reports.read") ||
      !permissions.includes("assets.read") ||
      !permissions.includes("assets.write") ||
      (row.includesSupport && !permissions.includes("support.read")) ||
      (row.includesInventory && !permissions.includes("inventory.read"))
    ) {
      return {
        ai: null,
        aiDisabledReason: "The report owner no longer has permission to draft monthly executive summaries.",
        snapshotJson: null,
      };
    }

    const scope = await loadLocationScope(ctx, { user: owner, permissions });
    if (!scope.all) {
      return {
        ai: null,
        aiDisabledReason: "Monthly executive summaries require all-locations access.",
        snapshotJson: null,
      };
    }

    const ai = await resolveAiFor(ctx, row.tenantId, "monthlyExecutiveSummary");
    if (!ai.enabled) {
      return { ai: null, aiDisabledReason: ai.reason, snapshotJson: null };
    }
    if (row.readBy !== `${ai.call.provider}:${ai.call.model}`) {
      return {
        ai: null,
        aiDisabledReason: "The AI provider or model changed. Start the draft again.",
        snapshotJson: null,
      };
    }

    return {
      ai: ai.call,
      aiDisabledReason: null,
      snapshotJson: row.snapshotJson,
    };
  },
});

/**
 * Persists the AI draft or provider error. NEVER modifies `editedDraftJson`
 * when the report owner has already saved manual edits (`editedByOwner === true`),
 * and NEVER loses manual work or deterministic totals on failure.
 */
export const finishRun = internalMutation({
  args: {
    summaryId: v.id("monthlyExecutiveSummaries"),
    aiDraftJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.summaryId);
    if (!row || row.status !== "running") return;

    const now = Date.now();
    if (!args.aiDraftJson) {
      // Provider failed: preserve editedDraftJson, snapshotJson, aiDraftJson, and reviewedAt untouched!
      await ctx.db.patch(row._id, {
        status: "failed",
        error: (args.error ?? "AI executive summary failed. Your manual edits are unchanged.").slice(0, 300),
        updatedAt: now,
      });
      return;
    }

    const snapshot = parseSnapshot(row.snapshotJson);
    const aiDraft = parseAiDraft(args.aiDraftJson);
    const existingEdited = parseEditedDraft(row.editedDraftJson);

    let nextEditedJson = row.editedDraftJson;
    if (snapshot && aiDraft && (!existingEdited || !existingEdited.editedByOwner)) {
      nextEditedJson = JSON.stringify(buildInitialEditedDraft(snapshot, aiDraft, now, existingEdited?.ownerNotes ?? ""));
    }

    await ctx.db.patch(row._id, {
      status: row.reviewedAt ? "approved" : "ready",
      aiDraftJson: args.aiDraftJson,
      editedDraftJson: nextEditedJson,
      error: undefined,
      updatedAt: now,
    });
  },
});
