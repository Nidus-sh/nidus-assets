import { DEFAULT_AI_MODELS, type AiProvider } from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { openSecret } from "./secretBox";

type Reader = QueryCtx | MutationCtx;

export type AiCall = { provider: AiProvider; model: string; apiKey: string };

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
 * Which provider, model and key read this company's invoices. Nidus supplies
 * no AI, so without the company's own key reading is off. Holds the key, so
 * only internal functions (the read action) may hand it on.
 */
export function resolveAi(row: Doc<"aiSettings"> | null, feature: "invoice" | "ask" | "test" = "invoice"): AiResolution {
  if (feature === "ask" && !row?.askNidus) return { enabled: false, reason: "Ask Nidus is off." };
  if (!row?.invoiceReading && !(feature !== "invoice" && row?.askNidus)) {
    return { enabled: false, reason: "Invoice reading is off. An admin can turn it on with a provider API key in Administration → AI." };
  }
  if (!row.apiKey || row.apiKeyProvider !== row.provider) {
    return { enabled: false, reason: "Add an API key in Administration → AI." };
  }
  return {
    enabled: true,
    call: { provider: row.provider, model: row.model || DEFAULT_AI_MODELS[row.provider], apiKey: openSecret(row.apiKey, "ai_key", row.tenantId) },
  };
}

export async function resolveAiFor(ctx: Reader, tenantId: Id<"tenants">) {
  return resolveAi(await aiSettingsRow(ctx, tenantId));
}
