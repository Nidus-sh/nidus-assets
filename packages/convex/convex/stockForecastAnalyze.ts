"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  normalizeStockForecastResult,
  sanitizeStockForecastForAi,
  type RawStockForecastAi,
  type StockForecastSnapshot,
} from "@itam/shared";
import { v } from "convex/values";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { GeminiError, geminiRequest } from "./lib/gemini";

const CLAUDE_EFFORT = /^claude-(fable|mythos|opus|sonnet|haiku)-5|^claude-opus-4-[5-8]|^claude-sonnet-4-6/;
const CLAUDE_FALLBACKS = /^claude-(fable-5-[12]|opus-5|sonnet-5-5)/;

const ForecastAiSchema = z.object({
  overview: z.string(),
  insights: z.array(
    z.object({
      severity: z.enum(["high", "medium", "low"]),
      title: z.string(),
      summary: z.string(),
      stockItemIds: z.array(z.string()),
      recommendedAction: z.string(),
    }),
  ),
  caveats: z.array(z.string()),
});

type Parsed = z.infer<typeof ForecastAiSchema>;
type Outcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

const SYSTEM = `You are an IT inventory planner analyzing deterministic stock burn-velocity, lead-time, and upcoming onboarding demand numbers.

Rules:
1. Reference ONLY exact \`stockItemIds\` from the provided JSON. Never invent SKUs, numbers, or vendors.
2. Trust the deterministic numbers (\`dailyBurnRate\`, \`daysOfCover\`, \`projectedStockoutDay\`, \`suggestedOrderQty\`). Do not recalculate or convert currencies.
3. Highlight: imminent stockouts vs. vendor lead times, spikes in 30d vs. 90d burn rate, onboarding kit demand pressure, vendor consolidation opportunities (multiple SKUs from the same \`lastVendorName\`), and slow/dead stock tying up shelf space.
4. Keep every \`recommendedAction\` a concrete human step (create a replenishment PO, update reorder point, or audit dead stock).`;

export const run = internalAction({
  args: { runId: v.id("stockForecastRuns") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.stockForecast.finishRun, { runId: args.runId, error });
    const job = await ctx.runQuery(internal.stockForecast.loadForRun, { runId: args.runId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "AI stock demand forecasting is turned off.");
      return;
    }
    if (!job.snapshotJson) {
      await fail("Stock forecast snapshot could not be loaded.");
      return;
    }

    let snapshot: StockForecastSnapshot;
    try {
      snapshot = JSON.parse(job.snapshotJson) as StockForecastSnapshot;
    } catch {
      await fail("Stock forecast snapshot could not be parsed.");
      return;
    }

    const sanitized = sanitizeStockForecastForAi(snapshot);
    const prompt = `Review this stock demand forecast snapshot and provide concise replenishment priorities, anomaly callouts, and dead-stock recommendations:\n\n${JSON.stringify(sanitized)}`;
    const { provider, apiKey, model } = job.ai;
    const outcome = await ({ anthropic: runClaude, openai: runOpenAI, gemini: runGemini }[provider])(
      apiKey,
      model,
      prompt,
    );
    if (!outcome.ok) {
      await fail(outcome.error);
      return;
    }

    const normalized = normalizeStockForecastResult(outcome.parsed as RawStockForecastAi, snapshot);
    await ctx.runMutation(internal.stockForecast.finishRun, {
      runId: args.runId,
      resultJson: JSON.stringify(normalized),
    });
  },
});

const GeminiResponse = z.object({
  candidates: z.array(
    z.object({
      finishReason: z.string(),
      content: z
        .object({ parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })) })
        .optional(),
    }),
  ),
});

async function runGemini(apiKey: string, model: string, prompt: string): Promise<Outcome> {
  const unreadable = { ok: false, error: "Gemini could not return a complete stock forecast summary." } as const;
  try {
    const schema = z.toJSONSchema(ForecastAiSchema);
    delete schema.$schema;
    const response = await geminiRequest(apiKey, model, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 12000, responseMimeType: "application/json", responseJsonSchema: schema },
    });
    const candidate = GeminiResponse.safeParse(response).data?.candidates[0];
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts
      .filter((p) => !p.thought)
      .map((p) => p.text)
      .join("");
    const parsed = ForecastAiSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    return unreadable;
  }
}

async function runClaude(apiKey: string, model: string, prompt: string): Promise<Outcome> {
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const fallbacks = CLAUDE_FALLBACKS.test(model);
  try {
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 12000,
      ...(fallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: {
        ...(CLAUDE_EFFORT.test(model) ? { effort: "medium" as const } : {}),
        format: betaZodOutputFormat(ForecastAiSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    });
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "Anthropic could not return a structured stock forecast." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    return { ok: false, error: "Anthropic stock forecast review failed. Deterministic numbers are preserved." };
  }
}

async function runOpenAI(apiKey: string, model: string, prompt: string): Promise<Outcome> {
  const client = new OpenAI({ apiKey, maxRetries: 0 });
  try {
    const response = await client.responses.parse({
      model,
      instructions: SYSTEM,
      max_output_tokens: 12000,
      input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
      text: { format: zodTextFormat(ForecastAiSchema, "stock_forecast_review") },
    });
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "OpenAI could not return a structured stock forecast." };
  } catch (error) {
    if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
      return { ok: false, error: "OpenAI rejected your company's API key." };
    }
    if (error instanceof OpenAI.RateLimitError) {
      return { ok: false, error: "OpenAI is rate limiting this key. Try again in a minute." };
    }
    return { ok: false, error: "OpenAI stock forecast review failed. Deterministic numbers are preserved." };
  }
}
