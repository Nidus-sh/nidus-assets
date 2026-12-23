"use node";

import Anthropic from "@anthropic-ai/sdk";
import { AI_PROVIDER_LABELS } from "@itam/shared";
import OpenAI from "openai";
import { internal } from "./_generated/api";
import { action } from "./_generated/server";
import { GeminiError, geminiRequest } from "./lib/gemini";

/**
 * Checks the company's saved provider, key and model without reading a file:
 * it looks the model up, which needs a valid key and costs no tokens.
 */
export const testConnection = action({
  args: {},
  handler: async (ctx): Promise<{ ok: boolean; message: string }> => {
    const target = await ctx.runQuery(internal.ai.testTarget, {});
    if (!target.ok) return { ok: false, message: target.reason };
    const { provider, model, apiKey } = target.call;
    const name = AI_PROVIDER_LABELS[provider];
    try {
      if (provider === "gemini") {
        const info = (await geminiRequest(apiKey, model)) as { supportedGenerationMethods?: string[] };
        if (!info.supportedGenerationMethods?.includes("generateContent")) {
          return { ok: false, message: "Choose a Gemini model that supports content generation." };
        }
      } else if (provider === "openai") {
        await new OpenAI({ apiKey, maxRetries: 0 }).models.retrieve(model);
      } else {
        await new Anthropic({ apiKey, maxRetries: 0 }).models.retrieve(model);
      }
      return { ok: true, message: `${name} accepted the key, and ${model} is available.` };
    } catch (error) {
      if (error instanceof GeminiError) return { ok: false, message: error.message };
      const status = error instanceof OpenAI.APIError || error instanceof Anthropic.APIError ? error.status : undefined;
      if (status === 401 || status === 403) return { ok: false, message: `${name} rejected the API key.` };
      if (status === 404) return { ok: false, message: `${name} accepted the key but does not offer "${model}" to it.` };
      if (status === 429) return { ok: false, message: `${name} is rate limiting this key, or it is out of credit.` };
      return { ok: false, message: `Could not reach ${name}${status ? ` (${status})` : ""}. Try again.` };
    }
  },
});
