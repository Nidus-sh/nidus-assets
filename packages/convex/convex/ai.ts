import { AI_PROVIDER_LABELS, DEFAULT_AI_MODELS, isValidModelId, keyLast4 } from "@itam/shared";
import { v } from "convex/values";
import { internalQuery, mutation, query } from "./_generated/server";
import { requirePermission } from "./lib/access";
import { aiSettingsRow, resolveAi } from "./lib/aiConfig";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { sealSecret } from "./lib/secretBox";
import { aiProvider } from "./validators";

const KEY_MAX = 400;

/**
 * The company's own AI setup for Administration → AI. Nidus supplies no AI,
 * so reading stays off until an admin adds a key. The key is never returned.
 */
export const settings = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const row = await aiSettingsRow(ctx, access.company._id);
    const resolved = resolveAi(row, "test");
    return {
      invoiceReading: row?.invoiceReading ?? false,
      contractReading: row?.contractReading ?? false,
      saasSavings: row?.saasSavings ?? false,
      assetPhotoReading: row?.assetPhotoReading ?? false,
      hardwareReplacements: row?.hardwareReplacements ?? false,
      csvImportAssist: row?.csvImportAssist ?? false,
      ticketSummaries: row?.ticketSummaries ?? false,
      monthlyExecutiveSummary: row?.monthlyExecutiveSummary ?? false,
      invoicePoMatching: row?.invoicePoMatching ?? false,
      projectPlanning: row?.projectPlanning ?? false,
      fleetHygiene: row?.fleetHygiene ?? false,
      stockForecasting: row?.stockForecasting ?? false,
      aiGovernance: row?.aiGovernance ?? false,
      askNidus: row?.askNidus ?? false,
      askNidusActions: Boolean(row?.askNidus && row?.askNidusActions),
      askRates: row?.askRates ?? null,
      askUsage: row?.askUsage ?? null,
      provider: row?.provider ?? ("anthropic" as const),
      model: row?.model ?? null,
      keyProvider: row?.apiKeyProvider ?? null,
      keyLast4: row?.apiKeyLast4 ?? null,
      enabled: resolved.enabled,
      readBy: resolved.enabled ? `${resolved.call.provider}:${resolved.call.model}` : null,
      disabledReason: resolved.enabled ? null : resolved.reason,
      updatedAt: row?.updatedAt ?? null,
    };
  },
});

/**
 * Saves the provider, model, key and on/off switch. A blank `apiKey` keeps
 * the stored key when it belongs to the chosen provider; a key saved for the
 * other provider is dropped, so it is never sent to the wrong service.
 * Turning reading on needs a key.
 */
export const save = mutation({
  args: {
    invoiceReading: v.boolean(),
    contractReading: v.optional(v.boolean()),
    saasSavings: v.optional(v.boolean()),
    assetPhotoReading: v.optional(v.boolean()),
    hardwareReplacements: v.optional(v.boolean()),
    csvImportAssist: v.optional(v.boolean()),
    ticketSummaries: v.optional(v.boolean()),
    monthlyExecutiveSummary: v.optional(v.boolean()),
    invoicePoMatching: v.optional(v.boolean()),
    projectPlanning: v.optional(v.boolean()),
    fleetHygiene: v.optional(v.boolean()),
    stockForecasting: v.optional(v.boolean()),
    aiGovernance: v.optional(v.boolean()),
    askNidus: v.optional(v.boolean()),
    askNidusActions: v.optional(v.boolean()),
    askRates: v.optional(v.union(v.null(), v.object({ input: v.number(), output: v.number() }))),
    provider: aiProvider,
    model: v.union(v.string(), v.null()),
    apiKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const existing = await aiSettingsRow(ctx, tenantId);
    const input = args.model?.trim() || undefined;
    const model = args.provider === "gemini" ? input?.replace(/^models\//, "") : input;
    if (input && (!model || !isValidModelId(model, args.provider))) {
      throw itamError("BAD_REQUEST", `That is not a model id. Use a model name such as ${DEFAULT_AI_MODELS[args.provider]}.`);
    }
    const newKey = args.apiKey?.trim() || undefined;
    if (newKey && (newKey.length < 16 || newKey.length > KEY_MAX || /\s/.test(newKey))) {
      throw itamError("BAD_REQUEST", "That does not look like an API key.");
    }
    const kept = existing?.apiKey && existing.apiKeyProvider === args.provider ? existing : null;
    const key = newKey
      ? { apiKey: sealSecret(newKey, "ai_key", access.company._id), apiKeyProvider: args.provider, apiKeyLast4: keyLast4(newKey) }
      : kept
        ? { apiKey: kept.apiKey, apiKeyProvider: kept.apiKeyProvider, apiKeyLast4: kept.apiKeyLast4 }
        : { apiKey: undefined, apiKeyProvider: undefined, apiKeyLast4: undefined };
    const sameModel = existing?.provider === args.provider && existing.model === model;
    const contractReading = args.contractReading ?? existing?.contractReading ?? false;
    const saasSavings = args.saasSavings ?? existing?.saasSavings ?? false;
    const assetPhotoReading = args.assetPhotoReading ?? existing?.assetPhotoReading ?? false;
    const hardwareReplacements = args.hardwareReplacements ?? existing?.hardwareReplacements ?? false;
    const csvImportAssist = args.csvImportAssist ?? existing?.csvImportAssist ?? false;
    const ticketSummaries = args.ticketSummaries ?? existing?.ticketSummaries ?? false;
    const monthlyExecutiveSummary = args.monthlyExecutiveSummary ?? existing?.monthlyExecutiveSummary ?? false;
    const invoicePoMatching = args.invoicePoMatching ?? existing?.invoicePoMatching ?? false;
    const projectPlanning = args.projectPlanning ?? existing?.projectPlanning ?? false;
    const fleetHygiene = args.fleetHygiene ?? existing?.fleetHygiene ?? false;
    const stockForecasting = args.stockForecasting ?? existing?.stockForecasting ?? false;
    const aiGovernance = args.aiGovernance ?? existing?.aiGovernance ?? false;
    const askNidus = args.askNidus ?? existing?.askNidus ?? false;
    const askNidusActions = askNidus ? (args.askNidusActions ?? existing?.askNidusActions ?? false) : false;
    const rates = args.askRates === undefined ? (sameModel ? existing?.askRates : undefined) : args.askRates ?? undefined;
    if (rates && Object.values(rates).some((n) => !Number.isFinite(n) || n < 0 || n > 1_000_000)) {
      throw itamError("BAD_REQUEST", "Enter valid non-negative token prices.");
    }
    if ((args.invoiceReading || contractReading || saasSavings || assetPhotoReading || hardwareReplacements || csvImportAssist || ticketSummaries || monthlyExecutiveSummary || invoicePoMatching || projectPlanning || fleetHygiene || stockForecasting || aiGovernance || askNidus || askNidusActions) && !key.apiKey) {
      throw itamError("BAD_REQUEST", `Enter ${args.provider === "gemini" ? "a" : "an"} ${AI_PROVIDER_LABELS[args.provider]} API key to enable AI.`);
    }
    const next = {
      tenantId,
      invoiceReading: args.invoiceReading,
      contractReading,
      saasSavings,
      assetPhotoReading,
      hardwareReplacements,
      csvImportAssist,
      ticketSummaries,
      monthlyExecutiveSummary,
      invoicePoMatching,
      projectPlanning,
      fleetHygiene,
      stockForecasting,
      aiGovernance,
      askNidus,
      askNidusActions,
      askRates: rates,
      askUsage: sameModel ? existing?.askUsage : undefined,
      provider: args.provider,
      model,
      ...key,
      updatedByUserId: access.user._id,
      updatedAt: Date.now(),
    };
    if (existing) {
      await ctx.db.replace(existing._id, next);
    } else {
      await ctx.db.insert("aiSettings", next);
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "admin.ai_settings_updated",
      entityTable: "tenants",
      entityId: tenantId,
      beforeJson: JSON.stringify({
        invoiceReading: existing?.invoiceReading ?? false,
        contractReading: existing?.contractReading ?? false,
        saasSavings: existing?.saasSavings ?? false,
        assetPhotoReading: existing?.assetPhotoReading ?? false,
        hardwareReplacements: existing?.hardwareReplacements ?? false,
        csvImportAssist: existing?.csvImportAssist ?? false,
        ticketSummaries: existing?.ticketSummaries ?? false,
        monthlyExecutiveSummary: existing?.monthlyExecutiveSummary ?? false,
        invoicePoMatching: existing?.invoicePoMatching ?? false,
        projectPlanning: existing?.projectPlanning ?? false,
        fleetHygiene: existing?.fleetHygiene ?? false,
        stockForecasting: existing?.stockForecasting ?? false,
        aiGovernance: existing?.aiGovernance ?? false,
        askNidus: existing?.askNidus ?? false,
        askNidusActions: Boolean(existing?.askNidus && existing?.askNidusActions),
        provider: existing?.provider ?? null,
        model: existing?.model ?? null,
        keyLast4: existing?.apiKeyLast4 ?? null,
      }),
      afterJson: JSON.stringify({
        invoiceReading: next.invoiceReading,
        contractReading,
        saasSavings,
        assetPhotoReading,
        hardwareReplacements,
        csvImportAssist,
        ticketSummaries,
        monthlyExecutiveSummary,
        invoicePoMatching,
        projectPlanning,
        fleetHygiene,
        stockForecasting,
        aiGovernance,
        askNidus,
        askNidusActions,
        provider: next.provider,
        model: next.model ?? DEFAULT_AI_MODELS[next.provider],
        keyLast4: next.apiKeyLast4 ?? null,
        keyChanged: Boolean(newKey),
      }),
    });
    return { ok: true };
  },
});

/** Deletes the company's stored key and turns invoice reading off. */
export const removeKey = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const existing = await aiSettingsRow(ctx, access.company._id);
    if (!existing?.apiKey) return { ok: true };
    await ctx.db.patch(existing._id, {
      apiKey: undefined,
      apiKeyProvider: undefined,
      apiKeyLast4: undefined,
      invoiceReading: false,
      contractReading: false,
      saasSavings: false,
      assetPhotoReading: false,
      hardwareReplacements: false,
      csvImportAssist: false,
      ticketSummaries: false,
      monthlyExecutiveSummary: false,
      invoicePoMatching: false,
      projectPlanning: false,
      fleetHygiene: false,
      stockForecasting: false,
      aiGovernance: false,
      askNidus: false,
      askNidusActions: false,
      updatedByUserId: access.user._id,
      updatedAt: Date.now(),
    });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.ai_key_removed",
      entityTable: "tenants",
      entityId: access.company._id,
      beforeJson: JSON.stringify({ provider: existing.provider, keyLast4: existing.apiKeyLast4 ?? null }),
    });
    return { ok: true };
  },
});

/** For the "Test" button: the admin's saved provider, model and key. Internal only. */
export const testTarget = internalQuery({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const resolved = resolveAi(await aiSettingsRow(ctx, access.company._id), "test");
    return resolved.enabled ? { ok: true as const, call: resolved.call } : { ok: false as const, reason: resolved.reason };
  },
});
