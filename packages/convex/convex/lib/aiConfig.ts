import { DEFAULT_AI_MODELS, type AiProvider } from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { openSecret } from "./secretBox";

type Reader = QueryCtx | MutationCtx;

export type AiCall = { provider: AiProvider; model: string; apiKey: string };

export type AiFeature =
  | "invoice"
  | "ask"
  | "askActions"
  | "contract"
  | "saasSavings"
  | "assetPhoto"
  | "hardwareReplacements"
  | "csvImport"
  | "ticketSummaries"
  | "monthlyExecutiveSummary"
  | "invoicePoMatching"
  | "projectPlanning"
  | "fleetHygiene"
  | "stockForecasting"
  | "aiGovernance"
  | "test";

export type AiResolution =
  | { enabled: true; call: AiCall }
  | { enabled: false; reason: string };

export async function aiSettingsRow(ctx: Reader, tenantId: Id<"tenants">) {
  return await ctx.db
    .query("aiSettings")
    .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
    .unique();
}

/**
 * Which provider, model and key serve a company's AI features. Nidus supplies
 * no AI, so each feature stays off until an admin opts it in and adds a key.
 * Holds the key, so only internal functions may hand it on.
 */
export function resolveAi(row: Doc<"aiSettings"> | null, feature: AiFeature = "invoice"): AiResolution {
  if (feature === "ask" && !row?.askNidus) {
    return { enabled: false, reason: "GUS is off." };
  }
  if (feature === "askActions" && (!row?.askNidus || !row?.askNidusActions)) {
    return { enabled: false, reason: "GUS actions are off. An admin can turn them on in Administration → AI." };
  }
  if (feature === "contract" && !row?.contractReading) {
    return { enabled: false, reason: "Contract reading is off. An admin can turn it on with a provider API key in Administration → AI." };
  }
  if (feature === "saasSavings" && !row?.saasSavings) {
    return { enabled: false, reason: "SaaS overlap and savings review is off. An admin can turn it on with a provider API key in Administration → AI." };
  }
  if (feature === "assetPhoto" && !row?.assetPhotoReading) {
    return { enabled: false, reason: "Equipment photo reading is off. An admin can turn it on with a provider API key in Administration → AI." };
  }
  if (feature === "hardwareReplacements" && !row?.hardwareReplacements) {
    return {
      enabled: false,
      reason: "Hardware replacement recommendations are off. An admin can turn them on with a provider API key in Administration → AI.",
    };
  }
  if (feature === "csvImport" && !row?.csvImportAssist) {
    return {
      enabled: false,
      reason: "CSV import mapping and cleanup is off. An admin can turn it on with a provider API key in Administration → AI.",
    };
  }
  if (feature === "ticketSummaries" && !row?.ticketSummaries) {
    return {
      enabled: false,
      reason: "Support ticket summaries are off. An admin can turn them on with a provider API key in Administration → AI.",
    };
  }
  if (feature === "monthlyExecutiveSummary" && !row?.monthlyExecutiveSummary) {
    return {
      enabled: false,
      reason: "Monthly executive summaries are off. An admin can turn them on with a provider API key in Administration → AI.",
    };
  }
  if (feature === "invoicePoMatching" && !row?.invoicePoMatching) {
    return {
      enabled: false,
      reason: "Invoice-to-PO matching is off. An admin can turn it on with a provider API key in Administration → AI.",
    };
  }
  if (feature === "projectPlanning" && !row?.projectPlanning) {
    return {
      enabled: false,
      reason: "AI project planning is off. An admin can turn it on with a provider API key in Administration → AI.",
    };
  }
  if (feature === "fleetHygiene" && !row?.fleetHygiene) {
    return {
      enabled: false,
      reason: "AI fleet hygiene review is off. An admin can turn it on with a provider API key in Administration → AI.",
    };
  }
  if (feature === "stockForecasting" && !row?.stockForecasting) {
    return {
      enabled: false,
      reason: "AI stock demand forecasting is off. An admin can turn it on with a provider API key in Administration → AI.",
    };
  }
  if (feature === "aiGovernance" && !row?.aiGovernance) {
    return {
      enabled: false,
      reason: "AI governance risk analysis is off. An admin can turn it on with a provider API key in Administration → AI.",
    };
  }
  if (feature === "invoice" && !row?.invoiceReading) {
    return { enabled: false, reason: "Invoice reading is off. An admin can turn it on with a provider API key in Administration → AI." };
  }
  if (
    feature === "test" &&
    !row?.invoiceReading &&
    !row?.askNidus &&
    !row?.contractReading &&
    !row?.saasSavings &&
    !row?.assetPhotoReading &&
    !row?.hardwareReplacements &&
    !row?.csvImportAssist &&
    !row?.ticketSummaries &&
    !row?.monthlyExecutiveSummary &&
    !row?.invoicePoMatching &&
    !row?.projectPlanning &&
    !row?.fleetHygiene &&
    !row?.stockForecasting &&
    !row?.aiGovernance
  ) {
    return { enabled: false, reason: "Turn on an AI feature with a provider API key in Administration → AI." };
  }
  if (!row || !row.apiKey || row.apiKeyProvider !== row.provider) {
    return { enabled: false, reason: "Add an API key in Administration → AI." };
  }
  return {
    enabled: true,
    call: { provider: row.provider, model: row.model || DEFAULT_AI_MODELS[row.provider], apiKey: openSecret(row.apiKey, "ai_key", row.tenantId) },
  };
}

export async function resolveAiFor(ctx: Reader, tenantId: Id<"tenants">, feature: AiFeature = "invoice") {
  return resolveAi(await aiSettingsRow(ctx, tenantId), feature);
}
