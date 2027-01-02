/**
 * First-class Vendors directory.
 *
 * Ties together assets, purchase orders, invoices, contracts, software
 * licenses, repairs, disposals, and RMA claims under one vendor record—while
 * staying backwards-compatible with legacy string vendor names through
 * `nameKey` and optional `aliases`.
 *
 * Read needs `assets.read` or `inventory.read` (matching categories/locations).
 * Edits need `assets.write` or `inventory.write` and all-locations scope.
 * On vendor detail, asset-level records strictly honor caller location scope
 * and optional-module visibility.
 */
import {
  NOTES_MAX,
  VENDOR_CONTACT_MAX,
  VENDOR_NAME_MAX,
  VENDOR_RMA_NOTES_MAX,
  VENDOR_TERMS_MAX,
  annualCostMinor,
  cleanVendorAliases,
  cleanVendorUrl,
  contractDecisionDay,
  contractState,
  isRmaOpen,
  isRmaOverdue,
  recordMatchesVendor,
  renewalState,
  summarizeVendorSpend,
  vendorMatchKeys,
  vendorNameKey,
  type VendorKind,
} from "@itam/shared";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { hasFeature, loadModules } from "./lib/features";
import { assertUnscoped, denialFor, inScope, requireAnyScoped } from "./lib/locationScope";
import { vendorKind } from "./validators";

type Reader = QueryCtx | MutationCtx;

const VENDOR_LIST_CAP = 500;
const RECORD_SCAN_CAP = 500;

function today() {
  return new Date().toISOString().slice(0, 10);
}

function cleanText(value: string | undefined, max: number) {
  const text = value?.trim().replace(/\s+/g, " ");
  return text ? text.slice(0, max) : undefined;
}

function cleanMultiline(value: string | undefined, max: number) {
  const text = value?.trim();
  return text ? text.slice(0, max) : undefined;
}

async function requireVendorReader(ctx: Reader) {
  const access = await requireAnyScoped(ctx, ["assets.read", "inventory.read"]);
  const modules = await loadModules(ctx, access.company._id);
  const canManage =
    access.scope.all &&
    (access.permissions.includes("assets.write") || access.permissions.includes("inventory.write"));
  return { ...access, modules, canManage };
}

async function requireVendorWriter(ctx: MutationCtx, action: string) {
  const access = await requireAnyScoped(ctx, ["assets.write", "inventory.write"]);
  assertUnscoped(access.scope, denialFor(access, action), "Vendors");
  return access;
}

async function loadVendor(ctx: Reader, tenantId: Id<"tenants">, vendorId: Id<"vendors">) {
  const row = await ctx.db.get(vendorId);
  if (!row || row.tenantId !== tenantId) throw itamError("NOT_FOUND", "Vendor was not found.");
  return row;
}

function presentVendor(row: Doc<"vendors">) {
  return {
    id: row._id,
    name: row.name,
    aliases: row.aliases ?? [],
    kind: row.kind,
    website: row.website ?? null,
    supportUrl: row.supportUrl ?? null,
    accountNumber: row.accountNumber ?? null,
    contactName: row.contactName ?? null,
    contactEmail: row.contactEmail ?? null,
    contactPhone: row.contactPhone ?? null,
    supportEmail: row.supportEmail ?? null,
    supportPhone: row.supportPhone ?? null,
    paymentTerms: row.paymentTerms ?? null,
    rmaPortalUrl: row.rmaPortalUrl ?? null,
    rmaInstructions: row.rmaInstructions ?? null,
    notes: row.notes ?? null,
    isArchived: row.isArchived,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Lightweight active vendor list for pickers across forms. */
export const options = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireAnyScoped(ctx, ["assets.read", "inventory.read"]);
    const rows = await ctx.db
      .query("vendors")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", access.company._id).eq("isArchived", false))
      .take(VENDOR_LIST_CAP);
    return rows
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((row) => ({
        id: row._id,
        name: row.name,
        kind: row.kind,
        aliases: row.aliases ?? [],
        rmaPortalUrl: row.rmaPortalUrl ?? null,
        rmaInstructions: row.rmaInstructions ?? null,
        supportUrl: row.supportUrl ?? null,
        supportEmail: row.supportEmail ?? null,
        supportPhone: row.supportPhone ?? null,
      }));
  },
});

/** Vendor directory with cross-record counts and unlinked legacy vendor suggestions. */
export const list = query({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const access = await requireVendorReader(ctx);
    const tenantId = access.company._id;
    const activeRows = await ctx.db
      .query("vendors")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(VENDOR_LIST_CAP);
    const rows = [...activeRows];
    if (args.includeArchived) {
      rows.push(
        ...(await ctx.db
          .query("vendors")
          .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", true))
          .take(VENDOR_LIST_CAP)),
      );
    }

    const canAssets = access.permissions.includes("assets.read");
    const canInvoices = access.scope.all && hasFeature(access.modules, "invoices");
    const canContracts = canAssets && hasFeature(access.modules, "contracts");
    const canLicenses = canAssets && hasFeature(access.modules, "licenses");
    const canMaintenance = canAssets && hasFeature(access.modules, "maintenance");

    const [assets, pos, invoices, contracts, licenses, repairs, rmas] = await Promise.all([
      canAssets
        ? ctx.db
            .query("assets")
            .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
            .take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"assets">[]),
      canInvoices
        ? ctx.db.query("purchaseOrders").withIndex("by_company", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"purchaseOrders">[]),
      canInvoices
        ? ctx.db.query("invoices").withIndex("by_company", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"invoices">[]),
      canContracts
        ? ctx.db
            .query("contracts")
            .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
            .take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"contracts">[]),
      canLicenses
        ? ctx.db
            .query("softwareLicenses")
            .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
            .take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"softwareLicenses">[]),
      canMaintenance
        ? ctx.db
            .query("maintenanceRecords")
            .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId).eq("status", "open"))
            .take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"maintenanceRecords">[]),
      canMaintenance
        ? ctx.db.query("rmaClaims").withIndex("by_company_and_opened", (q) => q.eq("tenantId", tenantId)).order("desc").take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"rmaClaims">[]),
    ]);

    const scopedAssets = assets.filter((a) => inScope(access.scope, a.locationId));
    const scopedAssetLocation = new Map<string, Id<"locations"> | undefined>();
    for (const a of assets) scopedAssetLocation.set(a._id, a.locationId);

    const resolveAssetInScope = async (assetId: Id<"assets">) => {
      if (scopedAssetLocation.has(assetId)) return inScope(access.scope, scopedAssetLocation.get(assetId));
      const doc = await ctx.db.get(assetId);
      if (!doc || doc.tenantId !== tenantId) return false;
      scopedAssetLocation.set(assetId, doc.locationId);
      return inScope(access.scope, doc.locationId);
    };

    const scopedOpenRmas: Doc<"rmaClaims">[] = [];
    for (const rma of rmas) {
      if (!isRmaOpen(rma.status)) continue;
      if (await resolveAssetInScope(rma.assetId)) scopedOpenRmas.push(rma);
    }
    const scopedOpenRepairs: Doc<"maintenanceRecords">[] = [];
    for (const rec of repairs) {
      if (await resolveAssetInScope(rec.assetId)) scopedOpenRepairs.push(rec);
    }

    // Known keys across active + archived vendors so we can surface unlinked legacy strings.
    const allKnownKeys = new Set<string>();
    for (const vendor of activeRows) {
      for (const k of vendorMatchKeys(vendor)) allKnownKeys.add(k);
    }

    const unlinkedNames = new Set<string>();
    const noteIfUnlinked = (vendorId: Id<"vendors"> | undefined, name: string | undefined) => {
      if (vendorId) return;
      const key = vendorNameKey(name);
      if (key && !allKnownKeys.has(key)) unlinkedNames.add(key);
    };
    if (access.canManage) {
      for (const row of scopedAssets) noteIfUnlinked(row.vendorId, row.vendor);
      for (const row of pos) noteIfUnlinked(row.vendorId, row.vendor);
      for (const row of invoices) noteIfUnlinked(row.vendorId, row.vendor);
      for (const row of contracts) noteIfUnlinked(row.vendorId, row.vendor);
      for (const row of licenses) noteIfUnlinked(row.vendorId, row.vendor);
      for (const row of scopedOpenRepairs) noteIfUnlinked(row.vendorId, row.vendor);
      for (const row of scopedOpenRmas) noteIfUnlinked(row.vendorId, row.vendorName);
    }

    const vendors = rows.map((vendor) => {
      const keys = vendorMatchKeys(vendor);
      const assetCount = scopedAssets.filter((row) => recordMatchesVendor(row, vendor._id, keys)).length;
      const poCount = pos.filter((row) => recordMatchesVendor(row, vendor._id, keys)).length;
      const invoiceCount = invoices.filter((row) => recordMatchesVendor(row, vendor._id, keys)).length;
      const contractCount = contracts.filter((row) => recordMatchesVendor(row, vendor._id, keys)).length;
      const licenseCount = licenses.filter((row) => recordMatchesVendor(row, vendor._id, keys)).length;
      const openRepairCount = scopedOpenRepairs.filter((row) => recordMatchesVendor(row, vendor._id, keys)).length;
      const openRmaCount = scopedOpenRmas.filter((row) =>
        recordMatchesVendor({ vendorId: row.vendorId, vendor: row.vendorName }, vendor._id, keys),
      ).length;
      return {
        ...presentVendor(vendor),
        counts: {
          assets: assetCount,
          purchaseOrders: poCount,
          invoices: invoiceCount,
          contracts: contractCount,
          licenses: licenseCount,
          openRepairs: openRepairCount,
          openRmas: openRmaCount,
          totalRecords: assetCount + poCount + invoiceCount + contractCount + licenseCount + openRepairCount + openRmaCount,
        },
      };
    });

    vendors.sort((a, b) => Number(a.isArchived) - Number(b.isArchived) || a.name.localeCompare(b.name));
    const active = vendors.filter((row) => !row.isArchived);
    return {
      vendors,
      totals: {
        count: active.length,
        withOpenRmas: active.filter((row) => row.counts.openRmas > 0).length,
        withContracts: active.filter((row) => row.counts.contracts > 0).length,
        unlinkedVendorNames: unlinkedNames.size,
      },
      canManage: access.canManage,
      maintenanceEnabled: hasFeature(access.modules, "maintenance"),
    };
  },
});

/** Full vendor detail: profile, per-currency spend summary, and linked records across modules. */
export const get = query({
  args: { vendorId: v.id("vendors") },
  handler: async (ctx, args) => {
    const access = await requireVendorReader(ctx);
    const tenantId = access.company._id;
    const vendor = await loadVendor(ctx, tenantId, args.vendorId);
    const keys = vendorMatchKeys(vendor);
    const day = today();

    const canAssets = access.permissions.includes("assets.read");
    const canInvoices = access.scope.all && hasFeature(access.modules, "invoices");
    const canContracts = canAssets && hasFeature(access.modules, "contracts");
    const canLicenses = canAssets && hasFeature(access.modules, "licenses");
    const canMaintenance = canAssets && hasFeature(access.modules, "maintenance");

    const [
      allAssets,
      allPos,
      allInvoices,
      allContracts,
      allLicenses,
      allRepairs,
      allDisposals,
      allRmas,
    ] = await Promise.all([
      canAssets
        ? ctx.db.query("assets").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"assets">[]),
      canInvoices
        ? ctx.db.query("purchaseOrders").withIndex("by_company", (q) => q.eq("tenantId", tenantId)).order("desc").take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"purchaseOrders">[]),
      canInvoices
        ? ctx.db.query("invoices").withIndex("by_company", (q) => q.eq("tenantId", tenantId)).order("desc").take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"invoices">[]),
      canContracts
        ? ctx.db.query("contracts").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"contracts">[]),
      canLicenses
        ? ctx.db.query("softwareLicenses").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"softwareLicenses">[]),
      canMaintenance
        ? ctx.db.query("maintenanceRecords").withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"maintenanceRecords">[]),
      canMaintenance
        ? ctx.db.query("assetDisposals").withIndex("by_company_and_day", (q) => q.eq("tenantId", tenantId)).order("desc").take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"assetDisposals">[]),
      canMaintenance
        ? ctx.db.query("rmaClaims").withIndex("by_company_and_opened", (q) => q.eq("tenantId", tenantId)).order("desc").take(RECORD_SCAN_CAP)
        : Promise.resolve([] as Doc<"rmaClaims">[]),
    ]);

    const assetCache = new Map<string, Doc<"assets"> | null>();
    for (const a of allAssets) assetCache.set(a._id, a);
    const loadAsset = async (assetId: Id<"assets">) => {
      if (assetCache.has(assetId)) return assetCache.get(assetId) ?? null;
      const doc = await ctx.db.get(assetId);
      const valid = doc && doc.tenantId === tenantId ? doc : null;
      assetCache.set(assetId, valid);
      return valid;
    };

    const assets = allAssets
      .filter((a) => !a.isArchived && inScope(access.scope, a.locationId) && recordMatchesVendor(a, vendor._id, keys))
      .sort((a, b) => a.assetTag.localeCompare(b.assetTag))
      .map((a) => ({
        id: a._id,
        assetTag: a.assetTag,
        name: a.name,
        status: a.status,
        make: a.make ?? null,
        model: a.model ?? null,
        purchaseCostMinor: a.purchaseCostMinor ?? null,
        purchaseCurrency: a.purchaseCurrency ?? null,
        warrantyExpiresAt: a.warrantyExpiresAt ?? null,
        warrantyCoverage: a.warrantyCoverage ?? null,
      }));

    const purchaseOrders = allPos
      .filter((po) => recordMatchesVendor(po, vendor._id, keys))
      .map((po) => ({
        id: po._id,
        number: po.number,
        vendor: po.vendor,
        expectedDay: po.expectedDay,
        costCenter: po.costCenter,
        status: po.status,
        totalMinor: po.totalMinor,
        currency: po.currency,
      }));

    const invoices = allInvoices
      .filter((inv) => recordMatchesVendor(inv, vendor._id, keys))
      .map((inv) => ({
        id: inv._id,
        invoiceNumber: inv.invoiceNumber ?? null,
        fileName: inv.fileName,
        invoiceDate: inv.invoiceDate ?? null,
        amountMinor: inv.amountMinor ?? null,
        currency: inv.currency ?? null,
        purchaseOrderId: inv.purchaseOrderId ?? null,
        createdAt: inv.createdAt,
      }));

    const contracts = allContracts
      .filter((c) => recordMatchesVendor(c, vendor._id, keys))
      .map((c) => ({
        id: c._id,
        name: c.name,
        kind: c.kind,
        reference: c.reference ?? null,
        endDay: c.endDay ?? null,
        decisionDay: c.endDay ? contractDecisionDay(c.endDay, c.noticeDays) : null,
        state: contractState(c, day),
        costMinor: c.costMinor ?? null,
        currency: c.currency ?? null,
        billing: c.billing ?? null,
        annualCostMinor: annualCostMinor(c.costMinor, c.billing),
        isArchived: c.isArchived,
      }))
      .sort((a, b) => Number(a.isArchived) - Number(b.isArchived) || a.name.localeCompare(b.name));

    const licenses = allLicenses
      .filter((l) => recordMatchesVendor(l, vendor._id, keys))
      .map((l) => ({
        id: l._id,
        name: l.name,
        kind: l.kind,
        seats: l.seats ?? null,
        seatsUsed: l.seatsUsed ?? 0,
        renewalDay: l.renewalDay ?? null,
        state: renewalState(l.renewalDay, day),
        costMinor: l.costMinor ?? null,
        currency: l.currency ?? null,
        billing: l.billing ?? null,
        annualCostMinor: annualCostMinor(l.costMinor, l.billing),
        isArchived: l.isArchived,
      }))
      .sort((a, b) => Number(a.isArchived) - Number(b.isArchived) || a.name.localeCompare(b.name));

    const repairs = [];
    for (const rec of allRepairs) {
      if (!recordMatchesVendor(rec, vendor._id, keys)) continue;
      const asset = await loadAsset(rec.assetId);
      if (!asset || !inScope(access.scope, asset.locationId)) continue;
      repairs.push({
        id: rec._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        assetName: asset.name,
        kind: rec.kind,
        status: rec.status,
        title: rec.title,
        reference: rec.reference ?? null,
        costMinor: rec.costMinor ?? null,
        currency: rec.currency ?? null,
        openedAt: rec.openedAt,
        closedAt: rec.closedAt ?? null,
      });
    }
    repairs.sort((a, b) => b.openedAt - a.openedAt);

    const disposals = [];
    for (const row of allDisposals) {
      if (!recordMatchesVendor(row, vendor._id, keys)) continue;
      const asset = await loadAsset(row.assetId);
      if (!asset || !inScope(access.scope, asset.locationId)) continue;
      disposals.push({
        id: row._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        assetName: asset.name,
        method: row.method,
        disposedDay: row.disposedDay,
        proceedsMinor: row.proceedsMinor ?? null,
        currency: row.currency ?? null,
      });
    }

    const rmas = [];
    for (const row of allRmas) {
      if (!recordMatchesVendor({ vendorId: row.vendorId, vendor: row.vendorName }, vendor._id, keys)) continue;
      const asset = await loadAsset(row.assetId);
      if (!asset || !inScope(access.scope, asset.locationId)) continue;
      rmas.push({
        id: row._id,
        assetId: asset._id,
        assetTag: asset.assetTag,
        assetName: asset.name,
        rmaNumber: row.rmaNumber ?? null,
        status: row.status,
        kind: row.kind,
        reason: row.reason,
        warrantyCovered: row.warrantyCovered,
        expectedReturnDay: row.expectedReturnDay ?? null,
        overdue: isRmaOverdue(row, day),
        costMinor: row.costMinor ?? null,
        creditMinor: row.creditMinor ?? null,
        currency: row.currency ?? null,
        openedAt: row.openedAt,
        closedAt: row.closedAt ?? null,
      });
    }

    const spendByCurrency = summarizeVendorSpend({
      invoices,
      purchaseOrders,
      contracts,
      licenses,
      repairs,
      rmas,
    });

    return {
      vendor: presentVendor(vendor),
      spendByCurrency,
      assets,
      purchaseOrders,
      invoices,
      contracts,
      licenses,
      repairs,
      disposals,
      rmas,
      canManage: access.canManage,
      canOpenRma: canMaintenance && access.permissions.includes("assets.write"),
      modules: {
        invoices: canInvoices,
        contracts: canContracts,
        licenses: canLicenses,
        maintenance: canMaintenance,
      },
    };
  },
});

/** Finds distinct string vendor names in existing records that don't yet map to a Vendor record. */
export const discoverUnlinked = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireVendorReader(ctx);
    if (!access.canManage) return { suggestions: [] };
    const tenantId = access.company._id;

    const existing = await ctx.db
      .query("vendors")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId))
      .take(VENDOR_LIST_CAP);
    const knownKeys = new Set<string>();
    for (const vendor of existing) {
      for (const k of vendorMatchKeys(vendor)) knownKeys.add(k);
    }

    const buckets = new Map<
      string,
      {
        name: string;
        suggestedKind: VendorKind;
        assets: number;
        purchaseOrders: number;
        invoices: number;
        contracts: number;
        licenses: number;
        repairs: number;
        rmas: number;
        disposals: number;
      }
    >();

    const record = (
      rawName: string | undefined,
      vendorId: Id<"vendors"> | undefined,
      source: "assets" | "purchaseOrders" | "invoices" | "contracts" | "licenses" | "repairs" | "rmas" | "disposals",
      hintKind: VendorKind,
    ) => {
      if (vendorId) return;
      const cleaned = cleanText(rawName, VENDOR_NAME_MAX);
      const key = vendorNameKey(cleaned);
      if (!cleaned || !key || knownKeys.has(key)) return;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          name: cleaned,
          suggestedKind: hintKind,
          assets: 0,
          purchaseOrders: 0,
          invoices: 0,
          contracts: 0,
          licenses: 0,
          repairs: 0,
          rmas: 0,
          disposals: 0,
        };
        buckets.set(key, bucket);
      }
      bucket[source] += 1;
    };

    const [assets, pos, invoices, contracts, licenses, repairs, rmas, disposals] = await Promise.all([
      ctx.db.query("assets").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false)).take(RECORD_SCAN_CAP),
      ctx.db.query("purchaseOrders").withIndex("by_company", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP),
      ctx.db.query("invoices").withIndex("by_company", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP),
      ctx.db.query("contracts").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false)).take(RECORD_SCAN_CAP),
      ctx.db.query("softwareLicenses").withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false)).take(RECORD_SCAN_CAP),
      ctx.db.query("maintenanceRecords").withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP),
      ctx.db.query("rmaClaims").withIndex("by_company_and_opened", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP),
      ctx.db.query("assetDisposals").withIndex("by_company_and_day", (q) => q.eq("tenantId", tenantId)).take(RECORD_SCAN_CAP),
    ]);

    for (const row of assets) record(row.vendor, row.vendorId, "assets", "hardware");
    for (const row of pos) record(row.vendor, row.vendorId, "purchaseOrders", "reseller");
    for (const row of invoices) record(row.vendor, row.vendorId, "invoices", "reseller");
    for (const row of contracts) record(row.vendor, row.vendorId, "contracts", "service");
    for (const row of licenses) record(row.vendor, row.vendorId, "licenses", "software");
    for (const row of repairs) record(row.vendor, row.vendorId, "repairs", "repair");
    for (const row of rmas) record(row.vendorName, row.vendorId, "rmas", "hardware");
    for (const row of disposals) record(row.vendor, row.vendorId, "disposals", "recycling");

    const suggestions = [...buckets.values()]
      .map((item) => ({
        ...item,
        total:
          item.assets +
          item.purchaseOrders +
          item.invoices +
          item.contracts +
          item.licenses +
          item.repairs +
          item.rmas +
          item.disposals,
      }))
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

    return { suggestions };
  },
});

const vendorInputFields = {
  name: v.string(),
  kind: vendorKind,
  aliases: v.optional(v.array(v.string())),
  website: v.optional(v.string()),
  supportUrl: v.optional(v.string()),
  accountNumber: v.optional(v.string()),
  contactName: v.optional(v.string()),
  contactEmail: v.optional(v.string()),
  contactPhone: v.optional(v.string()),
  supportEmail: v.optional(v.string()),
  supportPhone: v.optional(v.string()),
  paymentTerms: v.optional(v.string()),
  rmaPortalUrl: v.optional(v.string()),
  rmaInstructions: v.optional(v.string()),
  notes: v.optional(v.string()),
};

type VendorInput = {
  name: string;
  kind: VendorKind;
  aliases?: string[];
  website?: string;
  supportUrl?: string;
  accountNumber?: string;
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  supportEmail?: string;
  supportPhone?: string;
  paymentTerms?: string;
  rmaPortalUrl?: string;
  rmaInstructions?: string;
  notes?: string;
};

function cleanVendorInput(input: VendorInput) {
  const name = cleanText(input.name, VENDOR_NAME_MAX);
  if (!name) throw itamError("BAD_REQUEST", "Give the vendor a name.");
  const nameKey = vendorNameKey(name);
  const website = cleanVendorUrl(input.website);
  if (!website.ok) throw itamError("BAD_REQUEST", `Website: ${website.error}`);
  const supportUrl = cleanVendorUrl(input.supportUrl);
  if (!supportUrl.ok) throw itamError("BAD_REQUEST", `Support portal: ${supportUrl.error}`);
  const rmaPortalUrl = cleanVendorUrl(input.rmaPortalUrl);
  if (!rmaPortalUrl.ok) throw itamError("BAD_REQUEST", `RMA portal: ${rmaPortalUrl.error}`);
  const aliases = cleanVendorAliases(input.aliases, name);
  return {
    name,
    nameKey,
    kind: input.kind,
    aliases: aliases.length > 0 ? aliases : undefined,
    website: website.url,
    supportUrl: supportUrl.url,
    accountNumber: cleanText(input.accountNumber, VENDOR_CONTACT_MAX),
    contactName: cleanText(input.contactName, VENDOR_CONTACT_MAX),
    contactEmail: cleanText(input.contactEmail, VENDOR_CONTACT_MAX),
    contactPhone: cleanText(input.contactPhone, VENDOR_CONTACT_MAX),
    supportEmail: cleanText(input.supportEmail, VENDOR_CONTACT_MAX),
    supportPhone: cleanText(input.supportPhone, VENDOR_CONTACT_MAX),
    paymentTerms: cleanText(input.paymentTerms, VENDOR_TERMS_MAX),
    rmaPortalUrl: rmaPortalUrl.url,
    rmaInstructions: cleanMultiline(input.rmaInstructions, VENDOR_RMA_NOTES_MAX),
    notes: cleanMultiline(input.notes, NOTES_MAX),
  };
}

export const create = mutation({
  args: vendorInputFields,
  handler: async (ctx, args) => {
    const access = await requireVendorWriter(ctx, "vendor.create");
    const tenantId = access.company._id;
    const cleaned = cleanVendorInput(args);
    const conflict = await ctx.db
      .query("vendors")
      .withIndex("by_company_and_name_key", (q) => q.eq("tenantId", tenantId).eq("nameKey", cleaned.nameKey))
      .first();
    if (conflict) {
      throw itamError("CONFLICT", `A vendor named "${conflict.name}" already exists.`);
    }
    const now = Date.now();
    const vendorId = await ctx.db.insert("vendors", {
      tenantId,
      ...cleaned,
      isArchived: false,
      createdByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "vendor.created",
      entityTable: "vendors",
      entityId: vendorId,
      afterJson: JSON.stringify({ name: cleaned.name, kind: cleaned.kind }),
    });
    return { vendorId };
  },
});

export const update = mutation({
  args: { vendorId: v.id("vendors"), ...vendorInputFields },
  handler: async (ctx, args) => {
    const access = await requireVendorWriter(ctx, "vendor.update");
    const tenantId = access.company._id;
    const existing = await loadVendor(ctx, tenantId, args.vendorId);
    const cleaned = cleanVendorInput(args);
    if (cleaned.nameKey !== existing.nameKey) {
      const conflict = await ctx.db
        .query("vendors")
        .withIndex("by_company_and_name_key", (q) => q.eq("tenantId", tenantId).eq("nameKey", cleaned.nameKey))
        .first();
      if (conflict && conflict._id !== existing._id) {
        throw itamError("CONFLICT", `A vendor named "${conflict.name}" already exists.`);
      }
    }
    const now = Date.now();
    await ctx.db.patch(existing._id, {
      ...cleaned,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "vendor.updated",
      entityTable: "vendors",
      entityId: existing._id,
      beforeJson: JSON.stringify({ name: existing.name, kind: existing.kind }),
      afterJson: JSON.stringify({ name: cleaned.name, kind: cleaned.kind }),
    });
    return { ok: true };
  },
});

export const setArchived = mutation({
  args: { vendorId: v.id("vendors"), isArchived: v.boolean() },
  handler: async (ctx, args) => {
    const access = await requireVendorWriter(ctx, "vendor.archive");
    const tenantId = access.company._id;
    const existing = await loadVendor(ctx, tenantId, args.vendorId);
    if (existing.isArchived === args.isArchived) return { ok: true };
    const now = Date.now();
    await ctx.db.patch(existing._id, { isArchived: args.isArchived, updatedAt: now });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: args.isArchived ? "vendor.archived" : "vendor.restored",
      entityTable: "vendors",
      entityId: existing._id,
      beforeJson: JSON.stringify({ isArchived: existing.isArchived }),
      afterJson: JSON.stringify({ isArchived: args.isArchived }),
    });
    return { ok: true };
  },
});

/** Batch-creates vendor records from discovered legacy vendor strings. */
export const importDiscovered = mutation({
  args: {
    items: v.array(v.object({ name: v.string(), kind: vendorKind })),
  },
  handler: async (ctx, args) => {
    const access = await requireVendorWriter(ctx, "vendor.import");
    const tenantId = access.company._id;
    if (args.items.length === 0 || args.items.length > 50) {
      throw itamError("BAD_REQUEST", "Choose between 1 and 50 vendor names to import.");
    }
    const existing = await ctx.db
      .query("vendors")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId))
      .take(VENDOR_LIST_CAP);
    const knownKeys = new Set<string>();
    for (const vendor of existing) {
      for (const k of vendorMatchKeys(vendor)) knownKeys.add(k);
    }

    const now = Date.now();
    let created = 0;
    let skipped = 0;
    for (const item of args.items) {
      const name = cleanText(item.name, VENDOR_NAME_MAX);
      const nameKey = vendorNameKey(name);
      if (!name || !nameKey || knownKeys.has(nameKey)) {
        skipped += 1;
        continue;
      }
      knownKeys.add(nameKey);
      const vendorId = await ctx.db.insert("vendors", {
        tenantId,
        name,
        nameKey,
        kind: item.kind,
        isArchived: false,
        createdByUserId: access.user._id,
        createdAt: now,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "vendor.created",
        entityTable: "vendors",
        entityId: vendorId,
        afterJson: JSON.stringify({ name, kind: item.kind, imported: true }),
      });
      created += 1;
    }
    return { created, skipped };
  },
});

/** Adds an alternate name/alias to an existing vendor so legacy records roll up cleanly. */
export const addAlias = mutation({
  args: { vendorId: v.id("vendors"), alias: v.string() },
  handler: async (ctx, args) => {
    const access = await requireVendorWriter(ctx, "vendor.update");
    const tenantId = access.company._id;
    const vendor = await loadVendor(ctx, tenantId, args.vendorId);
    const cleaned = cleanText(args.alias, VENDOR_NAME_MAX);
    const key = vendorNameKey(cleaned);
    if (!cleaned || !key) throw itamError("BAD_REQUEST", "Enter an alternate name.");
    const next = cleanVendorAliases([...(vendor.aliases ?? []), cleaned], vendor.name);
    await ctx.db.patch(vendor._id, {
      aliases: next.length > 0 ? next : undefined,
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "vendor.updated",
      entityTable: "vendors",
      entityId: vendor._id,
      afterJson: JSON.stringify({ aliases: next }),
    });
    return { aliases: next };
  },
});
