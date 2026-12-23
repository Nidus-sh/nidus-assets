import { AI_PROVIDER_LABELS, annualCostMinor, effectiveReorderPoint } from "@itam/shared";
import { v, type Infer } from "convex/values";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { toListItem } from "./assets";
import { aiSettingsRow, resolveAi } from "./lib/aiConfig";
import { seatsUsed } from "./lib/childCounts";
import { itamError } from "./lib/errors";
import { assertFeature, hasFeature, loadModules } from "./lib/features";
import { refreshPage } from "./lib/fiscal";
import { inScope, requireAnyScoped } from "./lib/locationScope";
import { consumeRateLimits } from "./lib/rateLimit";
import { aiProvider } from "./validators";

const accessFor = (ctx: Parameters<typeof requireAnyScoped>[0]) => requireAnyScoped(ctx, ["assets.read", "inventory.read"]);
const binding = { tenantId: v.id("tenants"), userId: v.id("users"), version: v.number() };

export const status = query({
  args: {},
  returns: v.object({ enabled: v.boolean(), provider: v.string(), version: v.number(), examples: v.array(v.string()) }),
  handler: async (ctx) => {
    const access = await accessFor(ctx);
    const row = await aiSettingsRow(ctx, access.company._id);
    const examples: string[] = [];
    const modules = await loadModules(ctx, access.company._id);
    if (access.permissions.includes("assets.read")) {
      examples.push("Which warranties expire in the next 90 days?", "How many laptops are at each location?");
      if (access.scope.all && access.permissions.includes("reports.read") && hasFeature(modules, "reports")) {
        examples.push("What equipment is due for replacement next year?");
      }
      if (access.scope.all && hasFeature(modules, "licenses")) examples.push("Which software licenses renew this quarter?");
      if (hasFeature(modules, "maintenance")) examples.push("Which locations have the most repairs?");
    }
    if (access.permissions.includes("inventory.read")) examples.push("Which stock items need reordering?");
    return {
      examples,
      enabled: !!(row?.askNidus && row.apiKey && row.apiKeyProvider === row.provider),
      provider: row ? AI_PROVIDER_LABELS[row.provider] : "",
      version: row?.updatedAt ?? 0,
    };
  },
});

export const begin = internalMutation({
  args: { version: v.number() },
  returns: v.object({ ...binding, provider: aiProvider, model: v.string(), apiKey: v.string() }),
  handler: async (ctx, { version }) => {
    const access = await accessFor(ctx);
    const tenantId = access.company._id;
    const userId = access.user._id;
    const row = await aiSettingsRow(ctx, tenantId);
    const ai = resolveAi(row, "ask");
    if (!ai.enabled || !row) throw itamError("FORBIDDEN", "An admin must enable Ask Nidus first.");
    if (row.updatedAt !== version) throw itamError("CONFLICT", "The AI setup changed. Review the provider and try again.");
    const message = "Too many questions. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: "ask:user:" + userId, windowMs: 60_000, max: 10, message },
        { key: "ask:company:" + tenantId, windowMs: 60_000, max: 60, message },
      ],
      1,
    );
    if (!limit.ok) throw itamError("BAD_REQUEST", limit.message);
    const usage = row.askUsage ?? { requests: 0, metered: 0, input: 0, output: 0 };
    await ctx.db.patch(row._id, { askUsage: { ...usage, requests: usage.requests + 1 } });
    return { tenantId, userId, version, ...ai.call };
  },
});

export const meter = internalMutation({
  args: { ...binding, input: v.number(), output: v.number() },
  returns: v.null(),
  handler: async (ctx, { tenantId, version, input, output }) => {
    const row = await aiSettingsRow(ctx, tenantId);
    if (row?.updatedAt === version && row.askUsage) {
      const u = row.askUsage;
      await ctx.db.patch(row._id, {
        askUsage: { ...u, metered: u.metered + 1, input: u.input + input, output: u.output + output },
      });
    }
    return null;
  },
});

const record = v.object({
  id: v.union(v.id("assets"), v.id("stockItems"), v.id("softwareLicenses")),
  name: v.string(),
  tag: v.string(),
  category: v.string(),
  status: v.string(),
  location: v.string(),
  holder: v.string(),
  keywords: v.string(),
  day: v.string(),
  detail: v.string(),
  amount: v.union(v.number(), v.null()),
  currency: v.string(),
});
export type AskRecord = Infer<typeof record>;
const empty = {
  tag: "",
  category: "",
  status: "",
  location: "",
  holder: "",
  keywords: "",
  day: "",
  detail: "",
  amount: null,
  currency: "",
};
function day(time?: number | null) {
  return time == null ? "" : new Date(time).toISOString().slice(0, 10);
}

export const page = internalQuery({
  args: {
    ...binding,
    cursor: v.union(v.string(), v.null()),
    source: v.union(
      v.literal("assets"),
      v.literal("purchases"),
      v.literal("warranties"),
      v.literal("refresh"),
      v.literal("repairs"),
      v.literal("licenses"),
      v.literal("unused"),
      v.literal("stock"),
      v.literal("lowStock"),
    ),
  },
  returns: v.object({ rows: v.array(record), next: v.union(v.string(), v.null()) }),
  handler: async (ctx, { tenantId, userId, version, cursor, source }) => {
    const access = await accessFor(ctx);
    const state = await aiSettingsRow(ctx, access.company._id);
    if (access.company._id !== tenantId || access.user._id !== userId || !state?.askNidus || state.updatedAt !== version) {
      throw itamError("FORBIDDEN", "Your access or AI settings changed. Ask again.");
    }
    const modules = await loadModules(ctx, tenantId);
    const stock = source === "stock" || source === "lowStock";
    const licenses = source === "licenses" || source === "unused";
    const denied = () => itamError("FORBIDDEN", "This question needs access to records outside your permissions.");
    if (!access.permissions.includes(stock ? "inventory.read" : "assets.read")) throw denied();
    const opts = { cursor, numItems: stock ? 50 : 150, maximumBytesRead: 3_000_000 };
    const rows: AskRecord[] = [];
    function done(result: { isDone: boolean; continueCursor: string }) {
      return { rows, next: result.isDone ? null : result.continueCursor };
    }
    if (source === "refresh") {
      assertFeature(modules, "reports");
      if (!access.scope.all || !access.permissions.includes("reports.read")) throw denied();
      const result = await refreshPage(ctx, access.company, opts);
      for (const r of result.page)
        rows.push({
          ...empty,
          id: r.assetId,
          name: r.name,
          tag: r.assetTag,
          category: r.category,
          day: day(r.due),
          amount: r.estimateMinor,
          currency: r.currency ?? "",
          detail:
            r.priceSource === "purchase"
              ? "Purchase price"
              : r.priceSource === "category"
                ? "Category estimate"
                : "No estimate",
        });
      return done(result);
    }
    if (licenses) {
      assertFeature(modules, "licenses");
      if (!access.scope.all) throw denied();
      if (source === "unused") {
        assertFeature(modules, "discovery");
        if (!access.permissions.includes("discovery.approve")) throw denied();
      }
      const result = await ctx.db
        .query("softwareLicenses")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .paginate(opts);
      for (const r of result.page) {
        if (source === "unused") {
          const link = await ctx.db
            .query("saasReviews")
            .withIndex("by_license", (q) =>
              q
                .eq("tenantId", tenantId)
                .eq("directoryId", access.company.entraDirectoryId?.toLowerCase() ?? "")
                .eq("licenseId", r._id),
            )
            .first();
          if (!link) continue;
        }
        const used = await seatsUsed(ctx, r);
        rows.push({
          ...empty,
          id: r._id,
          name: r.name,
          category: r.kind,
          keywords: r.vendor ?? "",
          day: r.renewalDay ?? "",
          amount: r.costMinor == null || !r.billing ? null : annualCostMinor(r.costMinor, r.billing),
          currency: r.currency ?? "",
          detail: used + (r.seats == null ? " assigned seats" : " of " + r.seats + " seats assigned"),
        });
      }
      return done(result);
    }
    if (stock) {
      assertFeature(modules, "inventory");
      const result = await ctx.db
        .query("stockItems")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .paginate(opts);
      for (const r of result.page) {
        const balances = await ctx.db
          .query("stockBalances")
          .withIndex("by_item", (q) => q.eq("stockItemId", r._id))
          .take(201);
        if (balances.length > 200) throw itamError("BAD_REQUEST", "Too many stock locations for a complete answer.");
        const own = balances.filter((b) => b.tenantId === tenantId && inScope(access.scope, b.locationId));
        if (!own.length && balances.length) continue;
        const count = own.reduce((sum, b) => sum + b.quantity, 0);
        const threshold = effectiveReorderPoint(r.reorderPoint, access.company.defaultReorderPoint);
        if (source === "lowStock" && count > threshold) continue;
        const cat = r.categoryId ? await ctx.db.get(r.categoryId) : null;
        rows.push({
          ...empty,
          id: r._id,
          name: r.name,
          tag: r.sku,
          category: cat?.tenantId === tenantId ? cat.name : "",
          status: count === 0 ? "Out of stock" : count <= threshold ? "Low" : "In stock",
          detail: count + " " + r.unit + " on hand · reorder at " + threshold,
        });
      }
      return done(result);
    }
    if (source === "repairs") {
      assertFeature(modules, "maintenance");
      const result = await ctx.db
        .query("maintenanceRecords")
        .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId))
        .paginate(opts);
      for (const r of result.page) {
        if (r.kind !== "repair" || r.status === "cancelled") continue;
        const asset = await ctx.db.get(r.assetId);
        if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) continue;
        const a = await toListItem(ctx, asset);
        rows.push({
          ...empty,
          id: asset._id,
          name: asset.name,
          tag: asset.assetTag,
          category: a.categoryName,
          status: r.status,
          location: a.locationName ?? "",
          day: day(r.openedAt),
          amount: r.costMinor ?? null,
          currency: r.currency ?? "",
          detail: r.title,
        });
      }
      return done(result);
    }
    const result = await ctx.db
      .query("assets")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .paginate(opts);
    for (const asset of result.page) {
      if (!inScope(access.scope, asset.locationId)) continue;
      const a = await toListItem(ctx, asset);
      const warranty = source === "warranties";
      if (warranty && asset.warrantyExpiresAt == null) continue;
      rows.push({
        ...empty,
        id: a.id,
        name: a.name,
        tag: a.assetTag,
        category: a.categoryName,
        status: a.status,
        holder: a.assigneeName ?? "",
        location: a.locationName ?? "",
        keywords: [a.make, a.model, asset.vendor].join(" "),
        day: day(warranty ? asset.warrantyExpiresAt : source === "purchases" ? asset.purchaseDate : null),
        amount: asset.purchaseCostMinor ?? null,
        currency: asset.purchaseCurrency ?? "",
        detail: a.statusLabel,
      });
    }
    return done(result);
  },
});
