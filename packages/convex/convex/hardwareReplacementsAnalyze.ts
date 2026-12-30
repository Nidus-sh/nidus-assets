"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  HARDWARE_REPLACEMENT_PRIORITIES,
  normalizeHardwareReplacementResult,
  type HardwareReplacementResult,
  type HardwareReplacementSnapshot,
  type RawHardwareReplacementAnalysis,
} from "@itam/shared";
import { v } from "convex/values";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { GeminiError, geminiRequest } from "./lib/gemini";

/** Claude models that take `output_config.effort` and server-side refusal fallbacks. */
const CLAUDE_EFFORT = /^claude-(fable|mythos|opus|sonnet|haiku)-5|^claude-opus-4-[5-8]|^claude-sonnet-4-6/;
const CLAUDE_FALLBACKS = /^claude-(fable-5-[12]|opus-5|sonnet-5-5)/;

const RecommendationSchema = z.object({
  assetId: z.string(),
  priority: z.enum(HARDWARE_REPLACEMENT_PRIORITIES),
  summary: z.string(),
  reasons: z.array(z.string()),
  recommendedTiming: z.string(),
  recommendedAction: z.string(),
  repairIds: z.array(z.string()),
  ticketIds: z.array(z.string()),
  dataGaps: z.array(z.string()),
});

const HardwareReplacementSchema = z.object({
  overview: z.string(),
  caveats: z.array(z.string()),
  recommendations: z.array(RecommendationSchema),
});

type Parsed = z.infer<typeof HardwareReplacementSchema>;
type AnalyzeOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

const SYSTEM = `You extend a company's hardware refresh forecast for an IT asset management system by prioritizing owned devices that merit earlier or closer replacement planning based on asset age, warranty status, repair history/costs, and support ticket history.

Strict rules:
1. Ground every recommendation in the provided JSON snapshot. Only output exact \`assetId\`, \`repairIds\`, and \`ticketIds\` that appear verbatim for that asset in the snapshot. Never invent asset IDs, repair IDs, ticket IDs, dates, or dollar amounts.
2. Keep policy-based dates visible and respected:
   - Always reference the asset's recorded policy due date (\`policyDueDay\`, \`policyFiscalYear\`, \`policyQuarter\`) when present, or clearly state when a refresh policy or purchase/warranty date is missing.
   - Recommend whether to accelerate ahead of the policy date, hold to the policy date, or watch closely.
3. Distinguish missing history from a clean record:
   - Check \`ageStatus\`, \`warrantyStatus\`, \`repairHistoryStatus\`, and \`supportHistoryStatus\`.
   - When a field is \`"missing"\`, NEVER describe the asset as new, in warranty, repair-free, or trouble-free. Call out the missing history in \`dataGaps\` and \`caveats\`.
   - Only describe repairs or support tickets as clean when \`repairHistoryStatus === "clean"\` or \`supportHistoryStatus === "clean"\`.
4. Never suggest automatic retirement, archiving, status changes, or purchases. Every \`recommendedAction\` must be a manual review/planning step for IT staff.
5. Never convert currencies or add amounts across different currencies. Cite repair spend in each recorded currency and cite \`repairCostSharePct\` only when present.
6. Priority levels:
   - "urgent": multiple strong signals (e.g., past policy due + expired warranty + high repair cost or open reliability review / recurring support tickets, or damaged/in-repair out-of-warranty aging hardware).
   - "high": clear early-replacement evidence (e.g., open reliability review, recurring hardware tickets, repair spend >= 40% of cost, or significantly past policy date).
   - "moderate": approaching policy refresh with expired/expiring warranty, repeated repairs, or rising support tickets.
   - "watch": early warning signals worth monitoring before next budget cycle, or overdue/aging equipment with incomplete history that needs data cleanup.
7. Only include assets that actually have meaningful signals to prioritize or review; do not list healthy devices with no risk signals. If no devices warrant prioritization beyond the standard policy schedule, return an empty \`recommendations\` array and explain why in \`overview\`.`;

/** Analyzes an anonymized hardware evidence snapshot with the company's AI provider and stores normalized advice. */
export const run = internalAction({
  args: { runId: v.id("hardwareReplacementRuns") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.hardwareReplacements.finishRun, { runId: args.runId, error });
    const job = await ctx.runQuery(internal.hardwareReplacements.loadForRun, { runId: args.runId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "Hardware replacement recommendations are not set up.");
      return;
    }
    if (!job.snapshotJson) {
      await fail("The hardware evidence snapshot could not be loaded.");
      return;
    }

    let snapshot: HardwareReplacementSnapshot;
    try {
      snapshot = JSON.parse(job.snapshotJson) as HardwareReplacementSnapshot;
    } catch {
      await fail("The hardware evidence snapshot could not be read.");
      return;
    }

    const prompt = `Review this company's hardware refresh evidence snapshot (policy dates, asset age, warranty status, repair records/costs, and linked support tickets/reliability reviews) and return prioritized replacement recommendations for IT review.\n\n${job.snapshotJson}`;
    const { provider, apiKey, model } = job.ai;
    const analyzer = {
      anthropic: analyzeWithClaude,
      openai: analyzeWithOpenAI,
      gemini: analyzeWithGemini,
    }[provider];
    const outcome = await analyzer(apiKey, model, prompt);
    if (!outcome.ok) {
      await fail(outcome.error);
      return;
    }

    const result: HardwareReplacementResult = normalizeHardwareReplacementResult(
      outcome.parsed as RawHardwareReplacementAnalysis,
      snapshot,
    );
    await ctx.runMutation(internal.hardwareReplacements.finishRun, {
      runId: args.runId,
      resultJson: JSON.stringify(result),
    });
  },
});

const GeminiResponse = z.object({
  candidates: z.array(
    z.object({
      finishReason: z.string(),
      content: z
        .object({
          parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })),
        })
        .optional(),
    }),
  ),
});

async function analyzeWithGemini(apiKey: string, model: string, prompt: string): Promise<AnalyzeOutcome> {
  const unreadable = {
    ok: false,
    error: "Gemini could not return structured hardware replacement recommendations. Try again later.",
  } as const;
  try {
    const schema = z.toJSONSchema(HardwareReplacementSchema);
    delete schema.$schema;
    const response = await geminiRequest(apiKey, model, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 16000, responseMimeType: "application/json", responseJsonSchema: schema },
    });
    const candidate = GeminiResponse.safeParse(response).data?.candidates[0];
    if (candidate?.finishReason === "MAX_TOKENS") {
      return { ok: false, error: "Gemini hit its output limit while prioritizing replacements. Try a larger-output model." };
    }
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join("");
    const parsed = HardwareReplacementSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    if (error instanceof SyntaxError) return unreadable;
    return { ok: false, error: "Could not reach Google Gemini. Your manual notes and decisions are unchanged." };
  }
}

async function analyzeWithClaude(apiKey: string, model: string, prompt: string): Promise<AnalyzeOutcome> {
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const fallbacks = CLAUDE_FALLBACKS.test(model);
  try {
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 16000,
      ...(fallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: {
        ...(CLAUDE_EFFORT.test(model) ? { effort: "medium" as const } : {}),
        format: betaZodOutputFormat(HardwareReplacementSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    });
    if (response.stop_reason === "refusal") {
      return { ok: false, error: "Anthropic could not complete the hardware replacement review." };
    }
    if (response.stop_reason === "max_tokens") {
      return { ok: false, error: "The hardware replacement summary was cut off before finishing. Try again." };
    }
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "Anthropic could not return structured hardware replacement recommendations." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.NotFoundError) return { ok: false, error: `Anthropic does not offer the model "${model}".` };
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    if (error instanceof Anthropic.BadRequestError) {
      return { ok: false, error: "Anthropic could not run this replacement review with that model." };
    }
    if (error instanceof Anthropic.APIError) {
      return { ok: false, error: `Anthropic returned an error (${error.status ?? "network"}). Try again.` };
    }
    return {
      ok: false,
      error: "Hardware replacement analysis failed. Your manual notes, decisions, and forecast are unchanged.",
    };
  }
}

async function analyzeWithOpenAI(apiKey: string, model: string, prompt: string): Promise<AnalyzeOutcome> {
  const client = new OpenAI({ apiKey, maxRetries: 0 });
  try {
    const response = await client.responses.parse({
      model,
      instructions: SYSTEM,
      max_output_tokens: 16000,
      input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
      text: { format: zodTextFormat(HardwareReplacementSchema, "hardware_replacement_review") },
    });
    if (response.status === "incomplete") {
      return { ok: false, error: "The hardware replacement summary was cut off before finishing. Try again." };
    }
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "OpenAI could not return structured hardware replacement recommendations." };
  } catch (error) {
    if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
      return { ok: false, error: "OpenAI rejected your company's API key." };
    }
    if (error instanceof OpenAI.NotFoundError) {
      return { ok: false, error: `OpenAI does not offer the model "${model}" to this key.` };
    }
    if (error instanceof OpenAI.RateLimitError) {
      return { ok: false, error: "OpenAI is rate limiting this key, or it is out of credit. Try again later." };
    }
    if (error instanceof OpenAI.BadRequestError) {
      return { ok: false, error: "OpenAI could not run this replacement review with that model." };
    }
    if (error instanceof OpenAI.APIError) {
      return { ok: false, error: `OpenAI returned an error (${error.status ?? "network"}). Try again.` };
    }
    return {
      ok: false,
      error: "Hardware replacement analysis failed. Your manual notes, decisions, and forecast are unchanged.",
    };
  }
}
