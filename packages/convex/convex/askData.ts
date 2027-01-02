import {
  AI_PROVIDER_LABELS,
  PROJECT_STATUS_LABELS,
  PROJECT_TASKS_MAX,
  allowedGusTools,
  annualCostMinor,
  contractState,
  effectiveReorderPoint,
  loanOverdue,
} from "@itam/shared";
import { v, type Infer } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { toListItem } from "./assets";
import { aiSettingsRow, resolveAi } from "./lib/aiConfig";
import { holderLabel } from "./lib/assignees";
import { contractAssetCount, seatsUsed } from "./lib/childCounts";
import { itamError } from "./lib/errors";
import { assertFeature, hasFeature, loadModules } from "./lib/features";
import { refreshPage } from "./lib/fiscal";
import { inScope, requireAnyScoped } from "./lib/locationScope";
import { projectInScope } from "./lib/projects";
import { consumeRateLimits } from "./lib/rateLimit";
import { aiProvider } from "./validators";

const accessFor = (ctx: Parameters<typeof requireAnyScoped>[0]) =>
  requireAnyScoped(ctx, ["assets.read", "inventory.read", "projects.read"]);
const binding = { tenantId: v.id("tenants"), userId: v.id("users"), version: v.number() };

const CONTRACT_STATE_LABELS: Record<string, string> = {
  active: "Active",
  decide_soon: "Decision due soon",
  decision_passed: "Notice passed",
  ended: "Ended",
};

function buildCapabilities(
  permissions: readonly string[],
  features: readonly string[],
  allLocations: boolean,
  actionsEnabled: boolean,
) {
  const hasFeat = (f: string) => features.includes(f);
  const examples: string[] = [];
  const capabilities: string[] = [];
  const writeCapabilities: string[] = [];

  if (permissions.includes("assets.read")) {
    capabilities.push("assets", "vendors", "purchases", "warranties");
    if (allLocations) {
      capabilities.push("self-audits", "AI governance");
    }
    examples.push("Which warranties expire in the next 90 days?", "How many laptops are at each location?");
    if (allLocations && permissions.includes("reports.read") && hasFeat("reports")) {
      capabilities.push("hardware refresh");
      examples.push("What equipment is due for replacement next year?");
    }
    if (allLocations && hasFeat("licenses")) {
      capabilities.push("software licenses");
      examples.push("Which software licenses renew this quarter?");
    }
    if (hasFeat("maintenance")) {
      capabilities.push("repairs");
      examples.push("Which open repairs do we have right now?");
    }
    if (allLocations && hasFeat("contracts")) {
      capabilities.push("contracts");
      examples.push("Which contracts end in the next 90 days?");
    }
    if (hasFeat("loaners")) {
      capabilities.push("loaners");
    }
  }
  if (permissions.includes("projects.read") && hasFeat("projects")) {
    capabilities.push("projects");
    examples.push("Which projects are currently active?");
  }
  if (permissions.includes("inventory.read") && hasFeat("inventory")) {
    capabilities.push("stock", "stock forecast");
    examples.push("Which stock items need reordering?");
  }
  if (permissions.includes("discovery.read") && hasFeat("discovery")) {
    capabilities.push("discovery queue");
  }
  if (permissions.includes("support.read") && hasFeat("support")) {
    capabilities.push("support tickets");
  }

  if (actionsEnabled) {
    if (permissions.includes("assets.write")) writeCapabilities.push("create and edit assets");
    if (permissions.includes("assets.assign")) writeCapabilities.push("assign, schedule, and return assets");
    if (permissions.includes("assets.assign") && hasFeat("loaners")) writeCapabilities.push("reserve loaners");
    if (permissions.includes("inventory.write") && hasFeat("inventory")) writeCapabilities.push("move stock");
    if (permissions.includes("assets.write") && hasFeat("maintenance")) writeCapabilities.push("open and close repairs");
    if (permissions.includes("projects.write") && hasFeat("projects")) writeCapabilities.push("manage projects and tasks");
    if (allLocations && permissions.includes("assets.write") && hasFeat("contracts")) {
      writeCapabilities.push("create and edit contracts");
    }
    if (allLocations && permissions.includes("assets.write") && hasFeat("licenses")) {
      writeCapabilities.push("create and edit licenses");
    }
  }

  return { capabilities, writeCapabilities, examples: examples.slice(0, 6) };
}

export const status = query({
  args: {},
  returns: v.object({
    enabled: v.boolean(),
    actionsEnabled: v.boolean(),
    companyActionsEnabled: v.boolean(),
    provider: v.string(),
    version: v.number(),
    examples: v.array(v.string()),
    capabilities: v.array(v.string()),
    writeCapabilities: v.array(v.string()),
  }),
  handler: async (ctx) => {
    const access = await accessFor(ctx);
    const row = await aiSettingsRow(ctx, access.company._id);
    const modules = await loadModules(ctx, access.company._id);
    const enabled = !!(row?.askNidus && row.apiKey && row.apiKeyProvider === row.provider);
    const companyActionsEnabled = enabled && Boolean(row?.askNidusActions);
    const { capabilities, writeCapabilities, examples } = buildCapabilities(
      access.permissions,
      modules.features,
      access.scope.all,
      companyActionsEnabled,
    );
    const actionsEnabled = companyActionsEnabled && writeCapabilities.length > 0;
    return {
      examples,
      capabilities,
      writeCapabilities,
      enabled,
      actionsEnabled,
      companyActionsEnabled,
      provider: row ? AI_PROVIDER_LABELS[row.provider] : "",
      version: row?.updatedAt ?? 0,
    };
  },
});

export const begin = internalMutation({
  args: { version: v.number() },
  returns: v.object({
    ...binding,
    provider: aiProvider,
    model: v.string(),
    apiKey: v.string(),
    companyName: v.string(),
    userName: v.string(),
    allLocations: v.boolean(),
    actionsEnabled: v.boolean(),
    companyActionsEnabled: v.boolean(),
    capabilities: v.array(v.string()),
    writeCapabilities: v.array(v.string()),
    examples: v.array(v.string()),
    availableTools: v.array(v.string()),
  }),
  handler: async (ctx, { version }) => {
    const access = await accessFor(ctx);
    const tenantId = access.company._id;
    const userId = access.user._id;
    const row = await aiSettingsRow(ctx, tenantId);
    const ai = resolveAi(row, "ask");
    if (!ai.enabled || !row) throw itamError("FORBIDDEN", "An admin must enable GUS first.");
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

    const modules = await loadModules(ctx, tenantId);
    const companyActionsEnabled = Boolean(row.askNidusActions);
    const { capabilities, writeCapabilities, examples } = buildCapabilities(
      access.permissions,
      modules.features,
      access.scope.all,
      companyActionsEnabled,
    );
    const actionsEnabled = companyActionsEnabled && writeCapabilities.length > 0;
    const availableTools = allowedGusTools(access.permissions, modules.features, access.scope.all, actionsEnabled).map(
      (tool) => tool.name,
    );

    return {
      tenantId,
      userId,
      version,
      ...ai.call,
      companyName: access.company.name,
      userName: access.user.displayName,
      allLocations: access.scope.all,
      actionsEnabled,
      companyActionsEnabled,
      capabilities,
      writeCapabilities,
      examples: examples.slice(0, 3),
      availableTools,
    };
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
  id: v.union(v.id("assets"), v.id("stockItems"), v.id("softwareLicenses"), v.id("projects"), v.id("contracts")),
  name: v.string(),
  tag: v.string(),
  category: v.string(),
  status: v.string(),
  location: v.string(),
  holder: v.string(),
  project: v.string(),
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
  project: "",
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
      v.literal("projects"),
      v.literal("contracts"),
      v.literal("loaners"),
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
    const projects = source === "projects";
    const denied = () => itamError("FORBIDDEN", "This question needs access to records outside your permissions.");
    const neededPermission = stock ? "inventory.read" : projects ? "projects.read" : "assets.read";
    if (!access.permissions.includes(neededPermission)) throw denied();
    const opts = { cursor, numItems: stock || projects ? 50 : 150, maximumBytesRead: 3_000_000 };
    const rows: AskRecord[] = [];
    function done(result: { isDone: boolean; continueCursor: string }) {
      return { rows, next: result.isDone ? null : result.continueCursor };
    }

    const locationNameCache = new Map<Id<"locations">, string>();
    async function locationName(id: Id<"locations">) {
      const cached = locationNameCache.get(id);
      if (cached !== undefined) return cached;
      const loc = await ctx.db.get(id);
      const name = loc && loc.tenantId === tenantId ? loc.name : "";
      locationNameCache.set(id, name);
      return name;
    }

    if (source === "projects") {
      assertFeature(modules, "projects");
      const tasksOn = hasFeature(modules, "projectTasks");
      const result = await ctx.db
        .query("projects")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .paginate(opts);
      for (const r of result.page) {
        if (!projectInScope(access.scope, r)) continue;
        const owner = r.ownerUserId ? await ctx.db.get(r.ownerUserId) : null;
        const people: string[] = [];
        if (owner && owner.tenantId === tenantId) people.push(owner.displayName);
        for (const member of r.members.slice(0, 15)) {
          const label = await holderLabel(ctx, tenantId, member.userId, member.personId);
          if (label?.name && !people.includes(label.name)) people.push(label.name);
        }
        const places: string[] = [];
        for (const locId of r.locationIds) {
          const name = await locationName(locId);
          if (name && !places.includes(name)) places.push(name);
        }
        let openTasks: number | null = null;
        if (tasksOn) {
          const tasks = await ctx.db
            .query("projectTasks")
            .withIndex("by_project_and_sort", (q) => q.eq("projectId", r._id))
            .take(PROJECT_TASKS_MAX);
          openTasks = tasks.filter((task) => !task.done).length;
        }
        const statusLabel = PROJECT_STATUS_LABELS[r.status] ?? r.status;
        rows.push({
          ...empty,
          id: r._id,
          name: r.name,
          tag: r.code ?? "",
          category: r.costCenter ?? "",
          status: r.status,
          holder: people.join(", "),
          location: places.join(", "),
          project: [r.name, r.code].filter(Boolean).join(" "),
          keywords: [r.description, r.costCenter, r.code].filter(Boolean).join(" "),
          day: r.dueDay ?? r.startDay ?? "",
          amount: r.budgetMinor ?? null,
          currency: r.budgetCurrency ?? "",
          detail: [
            statusLabel,
            openTasks != null ? `${openTasks} open ${openTasks === 1 ? "task" : "tasks"}` : "",
          ]
            .filter(Boolean)
            .join(" · "),
        });
      }
      return done(result);
    }

    if (source === "contracts") {
      assertFeature(modules, "contracts");
      if (!access.scope.all) return { rows: [], next: null };
      const today = new Date().toISOString().slice(0, 10);
      const result = await ctx.db
        .query("contracts")
        .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
        .paginate(opts);
      for (const r of result.page) {
        const owner = r.ownerUserId ? await ctx.db.get(r.ownerUserId) : null;
        const state = contractState(r, today);
        const covered = await contractAssetCount(ctx, r);
        rows.push({
          ...empty,
          id: r._id,
          name: r.name,
          tag: r.reference ?? "",
          category: r.kind,
          status: state,
          holder: owner && owner.tenantId === tenantId ? owner.displayName : "",
          keywords: [r.vendor, r.notes].filter(Boolean).join(" "),
          day: r.endDay ?? "",
          amount: r.costMinor == null || !r.billing ? null : annualCostMinor(r.costMinor, r.billing),
          currency: r.currency ?? "",
          detail: [
            CONTRACT_STATE_LABELS[state] ?? state,
            `${covered} covered ${covered === 1 ? "asset" : "assets"}`,
          ].join(" · "),
        });
      }
      return done(result);
    }

    if (source === "loaners") {
      assertFeature(modules, "loaners");
      const now = Date.now();
      const result = await ctx.db
        .query("loans")
        .withIndex("by_company_and_status", (q) => q.eq("tenantId", tenantId))
        .paginate(opts);
      for (const loan of result.page) {
        if (loan.status !== "checked_out" && loan.status !== "reserved") continue;
        const asset = await ctx.db.get(loan.assetId);
        if (!asset || asset.tenantId !== tenantId || !inScope(access.scope, asset.locationId)) continue;
        const a = await toListItem(ctx, asset);
        const overdue = loanOverdue(loan, now);
        const stateLabel = overdue ? "Overdue loaner" : loan.status === "checked_out" ? "Checked out" : "Reserved";
        rows.push({
          ...empty,
          id: asset._id,
          name: asset.name,
          tag: asset.assetTag,
          category: a.categoryName,
          status: overdue ? "overdue" : loan.status,
          holder: loan.borrowerName,
          location: a.locationName ?? "",
          keywords: [a.make, a.model, loan.purpose].filter(Boolean).join(" "),
          day: day(loan.endAt),
          detail: [stateLabel, loan.purpose].filter(Boolean).join(" · "),
        });
      }
      return done(result);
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
        const owner = r.ownerUserId ? await ctx.db.get(r.ownerUserId) : null;
        rows.push({
          ...empty,
          id: r._id,
          name: r.name,
          category: r.kind,
          holder: owner && owner.tenantId === tenantId ? owner.displayName : "",
          keywords: [r.vendor, r.notes].filter(Boolean).join(" "),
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
        const positive = own.filter((b) => b.quantity > 0);
        const placeSource = positive.length ? positive : own;
        const places: string[] = [];
        for (const b of placeSource) {
          const name = await locationName(b.locationId);
          if (name && !places.includes(name)) places.push(name);
        }
        rows.push({
          ...empty,
          id: r._id,
          name: r.name,
          tag: r.sku,
          category: cat?.tenantId === tenantId ? cat.name : "",
          status: count === 0 ? "out_of_stock" : count <= threshold ? "low" : "in_stock",
          location: places.join(", "),
          keywords: r.description ?? "",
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
          keywords: [r.title, r.vendor, a.make, a.model].filter(Boolean).join(" "),
          day: day(r.openedAt),
          amount: r.costMinor ?? null,
          currency: r.currency ?? "",
          detail: r.title,
        });
      }
      return done(result);
    }

    const canSeeProjects = hasFeature(modules, "projects") && access.permissions.includes("projects.read");
    const projectCache = new Map<Id<"projects">, string>();
    async function projectLabel(id: Id<"projects">) {
      const cached = projectCache.get(id);
      if (cached !== undefined) return cached;
      const proj = await ctx.db.get(id);
      const label =
        proj && proj.tenantId === tenantId && !proj.isArchived && projectInScope(access.scope, proj)
          ? [proj.name, proj.code].filter(Boolean).join(" ")
          : "";
      projectCache.set(id, label);
      return label;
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
      let linkedProjects = "";
      if (canSeeProjects) {
        const links = await ctx.db
          .query("projectLinks")
          .withIndex("by_company_kind_target", (q) =>
            q.eq("tenantId", tenantId).eq("kind", "asset").eq("targetId", asset._id),
          )
          .take(10);
        if (links.length) {
          const names: string[] = [];
          for (const link of links) {
            const label = await projectLabel(link.projectId);
            if (label && !names.includes(label)) names.push(label);
          }
          linkedProjects = names.join(", ");
        }
      }
      rows.push({
        ...empty,
        id: a.id,
        name: a.name,
        tag: a.assetTag,
        category: a.categoryName,
        status: a.status,
        holder: a.assigneeName ?? "",
        location: a.locationName ?? "",
        project: linkedProjects,
        keywords: [a.make, a.model, asset.vendor, asset.costCenter].filter(Boolean).join(" "),
        day: day(warranty ? asset.warrantyExpiresAt : source === "purchases" ? asset.purchaseDate : null),
        amount: asset.purchaseCostMinor ?? null,
        currency: asset.purchaseCurrency ?? "",
        detail: a.statusLabel,
      });
    }
    return done(result);
  },
});
