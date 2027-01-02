import type { AssetStatus, DashboardCard, Permission, ReportFamily } from "@itam/shared";
import {
  DASHBOARD_CARD_LABELS,
  DASHBOARD_CARDS,
  DASHBOARD_SCAN_CAP,
  ASSET_OWNERSHIP_LABELS,
  DEPRECIATION_USEFUL_LIFE_MONTHS,
  EXPORT_CAP,
  FORECAST_HORIZON_MONTHS,
  REPORT_FAMILY_LABELS,
  WARRANTY_ALERT_DAYS,
  addUtcMonths,
  annualCostMinor,
  computeBookValueMinor,
  contractState,
  EXTERNAL_SOURCE_LABELS,
  EXTERNAL_SOURCES,
  TICKETING_PROVIDER_LABELS,
  TICKETING_PROVIDERS,
  formatMinor,
  isOwnedAsset,
  isoDate,
  warrantyIsExpiring,
} from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { holderLabel } from "./assignees";
import { depreciationPolicyLookup, type EffectiveDepreciationPolicy } from "./fiscal";
import { hasFeature, loadModules } from "./features";
import { requireCompanyDoc } from "./company";
import { upcomingForCompany } from "../scheduledCheckouts";

type Reader = QueryCtx;

export type NormalizedFilters = {
  includeArchived: boolean;
  assetStatus?: AssetStatus;
  warrantyWithinDays?: number;
  locationId?: Id<"locations">;
};

export type BuiltReport = {
  family: ReportFamily;
  title: string;
  headers: string[];
  rows: string[][];
  summary: string[];
  capped: boolean;
};

async function loadAssets(ctx: Reader, tenantId: Id<"tenants">, includeArchived: boolean, cap: number) {
  const active = await ctx.db
    .query("assets")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(cap + 1);
  const archived = includeArchived
    ? await ctx.db
        .query("assets")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
        .take(cap + 1)
    : [];
  const capped = active.length > cap || archived.length > cap;
  const assets = [...active, ...archived]
    .filter((asset) => asset.tenantId === tenantId)
    .slice(0, cap)
    .sort((left, right) => left.assetTag.localeCompare(right.assetTag));
  return { assets, capped };
}

function matchesAsset(
  asset: Doc<"assets">,
  filters: NormalizedFilters,
  locationId: Id<"locations"> | null,
  now: number,
) {
  if (!filters.includeArchived && asset.isArchived) {
    return false;
  }
  if (filters.assetStatus && asset.status !== filters.assetStatus) {
    return false;
  }
  if (locationId && asset.locationId !== locationId) {
    return false;
  }
  if (filters.warrantyWithinDays !== undefined) {
    if (asset.warrantyExpiresAt === undefined) {
      return false;
    }
    if (!warrantyIsExpiring(asset.warrantyExpiresAt, now, filters.warrantyWithinDays)) {
      return false;
    }
  }
  return true;
}

async function locationName(ctx: Reader, tenantId: Id<"tenants">, locationId: Id<"locations"> | undefined) {
  if (!locationId) {
    return "—";
  }
  const location = await ctx.db.get(locationId);
  if (!location || location.tenantId !== tenantId) {
    return "—";
  }
  return location.name;
}

async function personName(
  ctx: Reader,
  tenantId: Id<"tenants">,
  userId: Id<"users"> | undefined,
  personId?: Id<"directoryPeople">,
  locationId?: Id<"locations">,
) {
  return (await holderLabel(ctx, tenantId, userId, personId, locationId))?.name ?? "—";
}

export async function buildReport(
  ctx: Reader,
  tenantId: Id<"tenants">,
  family: ReportFamily,
  filters: NormalizedFilters,
  now: number,
): Promise<BuiltReport> {
  let locationId: Id<"locations"> | null = null;
  if (filters.locationId) {
    const location = await requireCompanyDoc(
      await ctx.db.get(filters.locationId),
      tenantId,
      "Location was not found.",
    );
    locationId = location._id;
  }
  if (family === "assets") {
    return await assetReport(ctx, tenantId, filters, locationId, now);
  }
  if (family === "custody") {
    return await custodyReport(ctx, tenantId, filters, locationId);
  }
  if (family === "stock") {
    return await stockReport(ctx, tenantId, filters, locationId);
  }
  if (family === "discovery") {
    return await discoveryReport(ctx, tenantId);
  }
  if (family === "reliability") {
    return await reliabilityReport(ctx, tenantId, filters, locationId);
  }
  return await financialReport(ctx, tenantId, filters, locationId, now);
}

async function assetReport(
  ctx: Reader,
  tenantId: Id<"tenants">,
  filters: NormalizedFilters,
  locationId: Id<"locations"> | null,
  now: number,
): Promise<BuiltReport> {
  const loaded = await loadAssets(ctx, tenantId, filters.includeArchived, EXPORT_CAP);
  const rows: string[][] = [];
  for (const asset of loaded.assets) {
    if (!matchesAsset(asset, filters, locationId, now)) {
      continue;
    }
    rows.push([
      asset.assetTag,
      asset.name,
      asset.status,
      asset.condition,
      await locationName(ctx, tenantId, asset.locationId),
      await personName(ctx, tenantId, asset.assigneeId, asset.assigneePersonId, asset.assigneeLocationId),
      asset.warrantyExpiresAt ? isoDate(asset.warrantyExpiresAt) : "—",
      asset.isArchived ? "Yes" : "No",
    ]);
  }
  return {
    family: "assets",
    title: REPORT_FAMILY_LABELS.assets,
    headers: ["Tag", "Name", "Status", "Condition", "Location", "Assignee", "Warranty", "Archived"],
    rows,
    summary: [`${rows.length} assets`, "Archived assets are excluded unless the filter asks for them."],
    capped: loaded.capped,
  };
}

async function custodyReport(
  ctx: Reader,
  tenantId: Id<"tenants">,
  filters: NormalizedFilters,
  locationId: Id<"locations"> | null,
): Promise<BuiltReport> {
  const rows: string[][] = [];
  let capped = false;
  for (const status of ["active", "returned", "cancelled"] as const) {
    const assignments = await ctx.db
      .query("custodyAssignments")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", status))
      .take(EXPORT_CAP + 1);
    if (assignments.length > EXPORT_CAP) {
      capped = true;
    }
    for (const assignment of assignments.slice(0, EXPORT_CAP)) {
      if (assignment.tenantId !== tenantId) {
        continue;
      }
      const asset = await ctx.db.get(assignment.assetId);
      if (!asset || asset.tenantId !== tenantId) {
        continue;
      }
      if (!filters.includeArchived && asset.isArchived) {
        continue;
      }
      if (filters.assetStatus && asset.status !== filters.assetStatus) {
        continue;
      }
      if (locationId && asset.locationId !== locationId) {
        continue;
      }
      rows.push([
        asset.assetTag,
        asset.name,
        await personName(ctx, tenantId, assignment.assigneeId, assignment.assigneePersonId, assignment.assigneeLocationId),
        assignment.status,
        assignment.acknowledgedAt !== undefined ? "Signed" : assignment.status === "active" ? "Pending" : "—",
        isoDate(assignment.assignedAt),
        asset.isArchived ? "Yes" : "No",
      ]);
      if (rows.length >= EXPORT_CAP) {
        capped = true;
        break;
      }
    }
  }
  return {
    family: "custody",
    title: REPORT_FAMILY_LABELS.custody,
    headers: ["Tag", "Asset", "Assignee", "Assignment", "Handoff", "Assigned", "Asset archived"],
    rows: rows.slice(0, EXPORT_CAP),
    summary: [`${Math.min(rows.length, EXPORT_CAP)} custody rows`],
    capped,
  };
}

async function stockReport(
  ctx: Reader,
  tenantId: Id<"tenants">,
  filters: NormalizedFilters,
  locationId: Id<"locations"> | null,
): Promise<BuiltReport> {
  const active = await ctx.db
    .query("stockItems")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(EXPORT_CAP + 1);
  const archived = filters.includeArchived
    ? await ctx.db
        .query("stockItems")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
        .take(EXPORT_CAP + 1)
    : [];
  const capped = active.length > EXPORT_CAP || archived.length > EXPORT_CAP;
  const rows: string[][] = [];
  const values = new Map<string, number>();
  for (const item of [...active, ...archived].slice(0, EXPORT_CAP)) {
    if (item.tenantId !== tenantId) {
      continue;
    }
    const unitCost = item.unitCostMinor !== undefined && item.unitCurrency ? item.unitCostMinor : null;
    const currency = item.unitCurrency ?? "";
    const costLabel = unitCost === null ? "—" : formatMinor(unitCost, currency);
    const valueLabel = (quantity: number) => {
      if (unitCost === null) {
        return "—";
      }
      const value = unitCost * Math.max(0, quantity);
      values.set(currency, (values.get(currency) ?? 0) + value);
      return formatMinor(value, currency);
    };
    const balances = await ctx.db
      .query("stockBalances")
      .withIndex("by_item", (q) => q.eq("stockItemId", item._id))
      .take(30);
    const own = balances.filter((balance) => balance.tenantId === tenantId);
    const scoped = locationId ? own.filter((balance) => balance.locationId === locationId) : own;
    if (scoped.length === 0) {
      if (locationId) {
        continue;
      }
      rows.push([item.sku, item.name, "—", "0", costLabel, valueLabel(0), item.isArchived ? "Yes" : "No"]);
      continue;
    }
    for (const balance of scoped) {
      rows.push([
        item.sku,
        item.name,
        await locationName(ctx, tenantId, balance.locationId),
        String(balance.quantity),
        costLabel,
        valueLabel(balance.quantity),
        item.isArchived ? "Yes" : "No",
      ]);
    }
  }
  return {
    family: "stock",
    title: REPORT_FAMILY_LABELS.stock,
    headers: ["SKU", "Name", "Location", "Quantity", "Unit cost", "Value", "Archived"],
    rows: rows.slice(0, EXPORT_CAP),
    summary: [
      `${Math.min(rows.length, EXPORT_CAP)} stock rows`,
      ...[...values.entries()].map(([currency, value]) => `${currency} on hand: ${formatMinor(value, currency)}.`),
    ],
    capped: capped || rows.length > EXPORT_CAP,
  };
}

async function discoveryReport(ctx: Reader, tenantId: Id<"tenants">): Promise<BuiltReport> {
  const rows: string[][] = [];
  let capped = false;
  for (const status of ["pending", "approved", "ignored", "conflict"] as const) {
    const found = await ctx.db
      .query("discoveryCandidates")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", status))
      .take(EXPORT_CAP + 1);
    if (found.length > EXPORT_CAP) {
      capped = true;
    }
    for (const candidate of found.slice(0, EXPORT_CAP)) {
      if (candidate.tenantId !== tenantId) {
        continue;
      }
      rows.push([
        candidate.source,
        candidate.externalId,
        candidate.status,
        candidate.displayName ?? "—",
        candidate.absentSince ? isoDate(candidate.absentSince) : "—",
      ]);
      if (rows.length >= EXPORT_CAP) {
        capped = true;
        break;
      }
    }
  }
  return {
    family: "discovery",
    title: REPORT_FAMILY_LABELS.discovery,
    headers: ["Source", "External id", "Status", "Name", "Absent since"],
    rows: rows.slice(0, EXPORT_CAP),
    summary: [`${Math.min(rows.length, EXPORT_CAP)} discovery rows`, "Payloads stay off this export."],
    capped,
  };
}

async function reliabilityReport(
  ctx: Reader,
  tenantId: Id<"tenants">,
  filters: NormalizedFilters,
  locationId: Id<"locations"> | null,
): Promise<BuiltReport> {
  const rows: string[][] = [];
  let capped = false;
  for (const status of ["open", "dismissed", "replacement_recommended"] as const) {
    const found = await ctx.db
      .query("reliabilityReviews")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", status))
      .take(EXPORT_CAP + 1);
    if (found.length > EXPORT_CAP) {
      capped = true;
    }
    for (const review of found.slice(0, EXPORT_CAP)) {
      if (review.tenantId !== tenantId) {
        continue;
      }
      const asset = await ctx.db.get(review.assetId);
      if (!asset || asset.tenantId !== tenantId) {
        continue;
      }
      if (!filters.includeArchived && asset.isArchived) {
        continue;
      }
      if (locationId && asset.locationId !== locationId) {
        continue;
      }
      rows.push([
        asset.assetTag,
        asset.name,
        review.status,
        String(review.qualifyingTicketCount),
        String(review.recurringIncidentCount ?? 0),
        isoDate(review.windowStart),
        isoDate(review.windowEnd),
        asset.isArchived ? "Yes" : "No",
      ]);
      if (rows.length >= EXPORT_CAP) {
        capped = true;
        break;
      }
    }
  }
  return {
    family: "reliability",
    title: REPORT_FAMILY_LABELS.reliability,
    headers: ["Tag", "Asset", "Review", "Qualifying", "Recurring", "Window start", "Window end", "Asset archived"],
    rows: rows.slice(0, EXPORT_CAP),
    summary: [`${Math.min(rows.length, EXPORT_CAP)} reviews`, "Five qualifying tickets in 90 days open a review."],
    capped,
  };
}

async function financialReport(
  ctx: Reader,
  tenantId: Id<"tenants">,
  filters: NormalizedFilters,
  locationId: Id<"locations"> | null,
  now: number,
): Promise<BuiltReport> {
  const loaded = await loadAssets(ctx, tenantId, filters.includeArchived, EXPORT_CAP);
  const policyOf = await depreciationPolicyLookup(ctx, tenantId);
  const disposals = await ctx.db
    .query("assetDisposals")
    .withIndex("by_company_and_day", (q) => q.eq("tenantId", tenantId))
    .take(EXPORT_CAP);
  const salesByAsset = new Map<Id<"assets">, Doc<"assetDisposals">>();
  for (const disposal of disposals) {
    if (disposal.method === "resold" && disposal.proceedsMinor !== undefined && disposal.currency) {
      salesByAsset.set(disposal.assetId, disposal);
    }
  }
  const lives = new Set<number>();
  const totals = new Map<string, { cost: number; book: number; count: number }>();
  const saleTotals = new Map<string, { proceeds: number; count: number }>();
  let missing = 0;
  let expiring = 0;
  let notOwned = 0;
  const rows: string[][] = [];
  const forecastAt = addUtcMonths(now, FORECAST_HORIZON_MONTHS);
  for (const asset of loaded.assets) {
    if (!matchesAsset(asset, filters, locationId, now)) {
      continue;
    }
    if (
      asset.warrantyExpiresAt !== undefined &&
      warrantyIsExpiring(asset.warrantyExpiresAt, now, WARRANTY_ALERT_DAYS)
    ) {
      expiring += 1;
    }
    const sale = salesByAsset.get(asset._id);
    let proceedsLabel = "—";
    if (sale && sale.proceedsMinor !== undefined && sale.currency) {
      proceedsLabel = formatMinor(sale.proceedsMinor, sale.currency);
      const saleBucket = saleTotals.get(sale.currency) ?? { proceeds: 0, count: 0 };
      saleBucket.proceeds += sale.proceedsMinor;
      saleBucket.count += 1;
      saleTotals.set(sale.currency, saleBucket);
    }
    const currency = asset.purchaseCurrency;
    const cost = asset.purchaseCostMinor;
    const purchased = asset.purchaseDate;
    let costLabel = "Missing purchase data";
    let bookLabel = "Missing purchase data";
    let forecastLabel = "Missing purchase data";
    if (!isOwnedAsset(asset.ownership)) {
      // Leased, rented and vendor-managed gear has no book value; its cost lives on the lease contract.
      notOwned += 1;
      costLabel = cost !== undefined && currency ? formatMinor(cost, currency) : "—";
      bookLabel = "Not owned";
      forecastLabel = "Not owned";
    } else if (cost !== undefined && purchased !== undefined && currency) {
      const policy = policyOf(asset);
      lives.add(policy.months);
      const book = computeBookValueMinor(cost, purchased, now, policy.months, {
        method: policy.method,
        salvagePct: policy.salvagePct,
      });
      const forecast = computeBookValueMinor(cost, purchased, forecastAt, policy.months, {
        method: policy.method,
        salvagePct: policy.salvagePct,
      });
      if (book !== null && forecast !== null) {
        costLabel = formatMinor(cost, currency);
        bookLabel = formatMinor(book, currency);
        forecastLabel = formatMinor(forecast, currency);
        const bucket = totals.get(currency) ?? { cost: 0, book: 0, count: 0 };
        bucket.cost += cost;
        bucket.book += book;
        bucket.count += 1;
        totals.set(currency, bucket);
      } else {
        missing += 1;
      }
    } else {
      missing += 1;
    }
    rows.push([
      asset.assetTag,
      asset.name,
      costLabel,
      purchased ? isoDate(purchased) : "—",
      asset.warrantyExpiresAt ? isoDate(asset.warrantyExpiresAt) : "—",
      ASSET_OWNERSHIP_LABELS[asset.ownership ?? "owned"],
      bookLabel,
      forecastLabel,
      proceedsLabel,
      asset.isArchived ? "Yes" : "No",
    ]);
  }
  const summary = [
    `${depreciationSummary(lives)} Residual value zero. No currency conversion.`,
    `Missing purchase data: ${missing}.`,
    `Leased, rented or vendor-managed (not depreciated): ${notOwned}.`,
    `Warranties ending within ${WARRANTY_ALERT_DAYS} days: ${expiring}.`,
  ];
  for (const [currency, bucket] of totals) {
    summary.push(
      `${currency}: cost ${formatMinor(bucket.cost, currency)}, book ${formatMinor(bucket.book, currency)}, ${bucket.count} assets.`,
    );
  }
  for (const [currency, bucket] of [...saleTotals.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    summary.push(`Sale proceeds (${currency}): ${formatMinor(bucket.proceeds, currency)} (${bucket.count} sold).`);
  }
  return {
    family: "financial",
    title: REPORT_FAMILY_LABELS.financial,
    headers: ["Tag", "Name", "Cost", "Purchased", "Warranty", "Ownership", "Book value", "Book value in 12 months", "Sale proceeds", "Archived"],
    rows,
    summary,
    capped: loaded.capped,
  };
}

function cardAllowed(card: DashboardCard, permissions: Permission[]) {
  if (card === "tasks") {
    return true;
  }
  if (card === "upcoming_handoffs") {
    return permissions.includes("assets.read");
  }
  if (card === "asset_kpis") {
    return permissions.includes("assets.read");
  }
  if (card === "alerts") {
    return permissions.includes("notifications.read");
  }
  if (card === "reliability") {
    return permissions.includes("support.read");
  }
  if (card === "integrations") {
    return permissions.includes("reports.read") || permissions.includes("admin.access");
  }
  return permissions.includes("reports.read");
}

export async function buildDashboard(
  ctx: Reader,
  args: {
    tenantId: Id<"tenants">;
    userId: Id<"users">;
    permissions: Permission[];
    hidden: string[];
    now: number;
    /** Location scope (#66): only these assets count. Omitted means every asset. */
    assetFilter?: (asset: Doc<"assets">) => boolean;
    /** Location scope (#66): only these locations count. Omitted means every location. */
    locationFilter?: (locationId: Id<"locations"> | undefined | null) => boolean;
  },
) {
  const hidden = new Set(args.hidden);
  const cards = DASHBOARD_CARDS.map((key) => ({
    key,
    label: DASHBOARD_CARD_LABELS[key],
    available: cardAllowed(key, args.permissions),
    hidden: hidden.has(key),
  }));
  const show = (key: DashboardCard) => {
    const card = cards.find((item) => item.key === key);
    return Boolean(card?.available && !card.hidden);
  };

  const tasks = show("tasks")
    ? await dashboardTasks(ctx, args.tenantId, args.userId, args.permissions, args.assetFilter, args.locationFilter)
    : null;
  const upcomingHandoffs = show("upcoming_handoffs")
    ? await upcomingForCompany(ctx, args.tenantId, args.assetFilter, 10)
    : null;
  const needAssets = show("asset_kpis") || show("financial");
  const loadedAssets = needAssets
    ? await loadAssets(ctx, args.tenantId, false, DASHBOARD_SCAN_CAP)
    : null;
  const assetScan =
    loadedAssets && args.assetFilter
      ? { ...loadedAssets, assets: loadedAssets.assets.filter(args.assetFilter) }
      : loadedAssets;
  const archivedScan = show("asset_kpis")
    ? await ctx.db
        .query("assets")
        .withIndex("by_company_and_archived", (q) =>
          q.eq("tenantId", args.tenantId).eq("isArchived", true),
        )
        .take(DASHBOARD_SCAN_CAP + 1)
    : [];

  const assetKpis = show("asset_kpis")
    ? {
        active: assetScan?.assets.length ?? 0,
        assigned: assetScan?.assets.filter((asset) => asset.status === "assigned").length ?? 0,
        inStock: assetScan?.assets.filter((asset) => asset.status === "in_stock").length ?? 0,
        sourceAbsent: assetScan?.assets.filter((asset) => asset.sourceAbsentSince !== undefined).length ?? 0,
        archivedExcluded: archivedScan.filter(
          (asset) => asset.tenantId === args.tenantId && (!args.assetFilter || args.assetFilter(asset)),
        ).length,
        capped: Boolean(assetScan?.capped) || archivedScan.length > DASHBOARD_SCAN_CAP,
      }
    : null;

  const alertSummary = show("alerts") ? await alertSummaryFor(ctx, args.tenantId, args.userId) : null;
  const reliability = show("reliability") ? await reliabilitySummary(ctx, args.tenantId, args.assetFilter) : null;
  const integrations = show("integrations") ? await integrationHealth(ctx, args.tenantId) : null;
  const financial =
    show("financial") && assetScan
      ? {
          ...financialSnapshot(assetScan.assets, args.now, assetScan.capped, await depreciationPolicyLookup(ctx, args.tenantId)),
          leaseMonthly: args.locationFilter ? [] : await leaseMonthlySpend(ctx, args.tenantId, args.now),
          saleProceeds: await saleProceedsTotals(ctx, args.tenantId, args.assetFilter),
        }
      : null;

  return { cards, tasks, upcomingHandoffs, assetKpis, alertSummary, reliability, integrations, financial };
}

async function dashboardTasks(
  ctx: Reader,
  tenantId: Id<"tenants">,
  userId: Id<"users">,
  permissions: Permission[],
  assetFilter?: (asset: Doc<"assets">) => boolean,
  locationFilter?: (locationId: Id<"locations"> | undefined | null) => boolean,
) {
  const tasks: Array<{ key: string; title: string; count: number; href: string | null }> = [];
  if (permissions.includes("acknowledgments.respond")) {
    const pending = await ctx.db
      .query("acknowledgments")
      .withIndex("by_company_user_status", (q) =>
        q.eq("tenantId", tenantId).eq("userId", userId).eq("status", "pending"),
      )
      .take(51);
    tasks.push({
      key: "acknowledgments",
      title: "Acknowledgments waiting for you",
      count: Math.min(pending.length, 50),
      href: null,
    });
  }
  if (permissions.includes("inventory.read") || permissions.includes("assets.read")) {
    const open = await ctx.db
      .query("discrepancies")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(51);
    const scopedOpen = locationFilter ? open.filter((row) => locationFilter(row.locationId)) : open;
    tasks.push({
      key: "discrepancies",
      title: "Open discrepancies",
      count: Math.min(scopedOpen.length, 50),
      href: "/inventory",
    });
  }
  if (permissions.includes("discovery.read") && !locationFilter) {
    const pending = await ctx.db
      .query("discoveryCandidates")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "pending"))
      .take(51);
    tasks.push({
      key: "discovery",
      title: "Devices waiting for approval",
      count: Math.min(pending.length, 50),
      href: "/discovery",
    });
  }
  if (permissions.includes("support.read")) {
    const reviews = await ctx.db
      .query("reliabilityReviews")
      .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
      .take(51);
    let count = 0;
    for (const review of reviews) {
      if (review.tenantId !== tenantId) continue;
      if (assetFilter) {
        const asset = await ctx.db.get(review.assetId);
        if (!asset || !assetFilter(asset)) continue;
      }
      count += 1;
      if (count >= 50) break;
    }
    tasks.push({
      key: "reviews",
      title: "Open five-in-90 reviews",
      count,
      href: "/support",
    });
  }
  return tasks;
}

async function alertSummaryFor(ctx: Reader, tenantId: Id<"tenants">, userId: Id<"users">) {
  const unread = await ctx.db
    .query("notifications")
    .withIndex("by_company_user_read", (q) =>
      q.eq("tenantId", tenantId).eq("userId", userId).eq("isRead", false),
    )
    .take(51);
  const own = unread.filter((row) => row.tenantId === tenantId && row.userId === userId);
  return {
    unread: Math.min(own.length, 50),
    urgentUnread: own.filter((row) => row.severity === "urgent").length,
    capped: own.length > 50,
    latest: own.slice(0, 5).map((row) => ({
      id: row._id,
      title: row.title,
      severity: row.severity,
      createdAt: row.createdAt,
    })),
  };
}

async function reliabilitySummary(
  ctx: Reader,
  tenantId: Id<"tenants">,
  assetFilter?: (asset: Doc<"assets">) => boolean,
) {
  const open = await ctx.db
    .query("reliabilityReviews")
    .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
    .take(51);
  const recommended = await ctx.db
    .query("reliabilityReviews")
    .withIndex("by_company_and_status", (q) =>
      q.eq("tenantId", tenantId).eq("status", "replacement_recommended"),
    )
    .take(51);
  const filterRows = async (rows: Doc<"reliabilityReviews">[]) => {
    const kept = [];
    for (const row of rows) {
      if (row.tenantId !== tenantId) continue;
      if (assetFilter) {
        const asset = await ctx.db.get(row.assetId);
        if (!asset || !assetFilter(asset)) continue;
      }
      kept.push(row);
    }
    return kept;
  };
  const scopedOpen = await filterRows(open);
  const scopedRecommended = await filterRows(recommended);
  return {
    openReviews: Math.min(scopedOpen.length, 50),
    replacementRecommended: Math.min(scopedRecommended.length, 50),
    capped: open.length > 50 || recommended.length > 50,
  };
}

async function integrationHealth(ctx: Reader, tenantId: Id<"tenants">) {
  const providers = [...EXTERNAL_SOURCES, ...TICKETING_PROVIDERS] as const;
  const health = [];
  for (const provider of providers) {
    // Newest row first, the same one the settings pages show.
    const configs = (
      await ctx.db
        .query("integrationConfigs")
        .withIndex("by_company_and_provider", (q) => q.eq("tenantId", tenantId).eq("provider", provider))
        .take(5)
    ).sort((left, right) => right.updatedAt - left.updatedAt);
    const runs = await ctx.db
      .query("integrationSyncRuns")
      .withIndex("by_company_provider_started", (q) => q.eq("tenantId", tenantId).eq("provider", provider))
      .order("desc")
      .take(1);
    const run = runs[0] ?? null;
    const label =
      provider in TICKETING_PROVIDER_LABELS
        ? TICKETING_PROVIDER_LABELS[provider as keyof typeof TICKETING_PROVIDER_LABELS]
        : EXTERNAL_SOURCE_LABELS[provider as keyof typeof EXTERNAL_SOURCE_LABELS];
    health.push({
      provider,
      label,
      enabled: configs[0]?.enabled ?? false,
      configured: Boolean(configs[0]),
      lastStatus: run?.status ?? null,
      lastFinishedAt: run?.finishedAt ?? null,
      lastError: run?.error ? run.error.slice(0, 200) : null,
    });
  }
  return health;
}

function depreciationSummary(lives: Set<number>) {
  const sorted = [...lives].sort((left, right) => left - right);
  if (sorted.length === 0) {
    return "Straight-line depreciation.";
  }
  if (sorted.length === 1) {
    return `Straight-line over ${sorted[0]} months.`;
  }
  return `Straight-line over ${sorted.join(", ")} months, by category (default ${DEPRECIATION_USEFUL_LIFE_MONTHS}).`;
}

const LEASE_SCAN_CAP = 500;

/**
 * Monthly cost of lease contracts that haven't ended, per currency (yearly
 * ones count a twelfth). Empty when the contracts module is off.
 */
async function leaseMonthlySpend(ctx: Reader, tenantId: Id<"tenants">, now: number) {
  if (!hasFeature(await loadModules(ctx, tenantId), "contracts")) return [];
  const day = new Date(now).toISOString().slice(0, 10);
  const totals = new Map<string, { minor: number; count: number }>();
  const rows = await ctx.db
    .query("contracts")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(LEASE_SCAN_CAP);
  for (const contract of rows) {
    if (contract.kind !== "lease" || !contract.currency || contractState(contract, day) === "ended") continue;
    const annual = annualCostMinor(contract.costMinor, contract.billing);
    if (annual <= 0) continue;
    const bucket = totals.get(contract.currency) ?? { minor: 0, count: 0 };
    bucket.minor += Math.round(annual / 12);
    bucket.count += 1;
    totals.set(contract.currency, bucket);
  }
  return [...totals].map(([currency, bucket]) => ({ currency, monthlyMinor: bucket.minor, contracts: bucket.count }));
}

async function saleProceedsTotals(
  ctx: Reader,
  tenantId: Id<"tenants">,
  assetFilter?: (asset: Doc<"assets">) => boolean,
) {
  const rows = await ctx.db
    .query("assetDisposals")
    .withIndex("by_company_and_day", (q) => q.eq("tenantId", tenantId))
    .take(DASHBOARD_SCAN_CAP);
  const totals = new Map<string, { proceedsMinor: number; count: number }>();
  for (const row of rows) {
    if (row.method !== "resold" || row.proceedsMinor === undefined || !row.currency) continue;
    if (assetFilter) {
      const asset = await ctx.db.get(row.assetId);
      if (!asset || asset.tenantId !== tenantId || !assetFilter(asset)) continue;
    }
    const bucket = totals.get(row.currency) ?? { proceedsMinor: 0, count: 0 };
    bucket.proceedsMinor += row.proceedsMinor;
    bucket.count += 1;
    totals.set(row.currency, bucket);
  }
  return [...totals.entries()]
    .map(([currency, bucket]) => ({ currency, ...bucket }))
    .sort((left, right) => left.currency.localeCompare(right.currency));
}

function financialSnapshot(
  assets: Doc<"assets">[],
  now: number,
  capped: boolean,
  policyOf: (asset: Doc<"assets">) => EffectiveDepreciationPolicy,
) {
  const totals = new Map<string, { book: number; cost: number; count: number }>();
  let missingPurchaseData = 0;
  let warrantyExpiring30 = 0;
  let notOwnedCount = 0;
  for (const asset of assets) {
    if (asset.isArchived) {
      continue;
    }
    if (
      asset.warrantyExpiresAt !== undefined &&
      warrantyIsExpiring(asset.warrantyExpiresAt, now, WARRANTY_ALERT_DAYS)
    ) {
      warrantyExpiring30 += 1;
    }
    if (!isOwnedAsset(asset.ownership)) {
      notOwnedCount += 1;
      continue;
    }
    if (
      asset.purchaseCostMinor === undefined ||
      asset.purchaseDate === undefined ||
      !asset.purchaseCurrency
    ) {
      missingPurchaseData += 1;
      continue;
    }
    const policy = policyOf(asset);
    const book = computeBookValueMinor(asset.purchaseCostMinor, asset.purchaseDate, now, policy.months, {
      method: policy.method,
      salvagePct: policy.salvagePct,
    });
    if (book === null) {
      missingPurchaseData += 1;
      continue;
    }
    const bucket = totals.get(asset.purchaseCurrency) ?? { book: 0, cost: 0, count: 0 };
    bucket.book += book;
    bucket.cost += asset.purchaseCostMinor;
    bucket.count += 1;
    totals.set(asset.purchaseCurrency, bucket);
  }
  return {
    currencies: [...totals.entries()].map(([currency, bucket]) => ({
      currency,
      bookValueMinor: bucket.book,
      costMinor: bucket.cost,
      assetCount: bucket.count,
    })),
    missingPurchaseData,
    warrantyExpiring30,
    /** Leased, rented and vendor-managed assets, left out of the totals. */
    notOwnedCount,
    capped,
  };
}
