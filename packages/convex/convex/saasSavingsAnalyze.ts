"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  SAAS_SAVINGS_SUGGESTION_KINDS,
  normalizeSaasSavingsResult,
  type RawSaasSavingsAnalysis,
  type SaasSavingsResult,
  type SaasSavingsSnapshot,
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

const SuggestionSchema = z.object({
  kind: z.enum(SAAS_SAVINGS_SUGGESTION_KINDS),
  title: z.string(),
  summary: z.string(),
  rationale: z.string(),
  licenseIds: z.array(z.string()),
  retireLicenseIds: z.array(z.string()),
  appIds: z.array(z.string()),
  evidence: z.array(z.string()),
  recommendedAction: z.string(),
});

const SaasSavingsSchema = z.object({
  overview: z.string(),
  caveats: z.array(z.string()),
  suggestions: z.array(SuggestionSchema),
});

type Parsed = z.infer<typeof SaasSavingsSchema>;
type AnalyzeOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

const SYSTEM = `You analyze a company's recorded software licenses and Microsoft Entra SaaS discovery snapshot for an IT asset management system. Your job is to identify genuinely overlapping SaaS subscriptions, potentially unused seats, unassigned paid seats, and unlinked active SaaS apps for human IT review.

Strict rules:
1. Ground every suggestion in the provided JSON snapshot. Only output exact \`licenseIds\`, \`retireLicenseIds\`, and \`appIds\` that appear verbatim in the snapshot. Never invent IDs, apps, vendors, prices, or seat counts.
2. Distinguish missing or stale activity from inactivity:
   - ONLY emit kind "unused_seats" for licenses where \`activityStatus === "fresh"\` AND \`seatBreakdown.unused > 0\`.
   - When \`activityStatus\` is "missing" or "stale", NEVER describe the license or seats as inactive or unused; note that sign-in evidence is missing or stale.
   - Never count \`recent\` (assigned under 30 days) or \`unknown\` (device or non-Entra seats) as unused.
3. Never suggest automatic cancellations or seat releases. Every \`recommendedAction\` must be a manual review step (e.g., confirm with seat holders or license owners before the renewal date).
4. Separate currencies and billing periods: never convert currencies (e.g., USD to EUR) and never merge monthly, yearly, and one-time prices into a single figure. Nidus computes exact savings figures deterministically from recorded prices.
5. Suggestion kinds:
   - "overlap": 2 or more licenses (or a license plus an unlinked active Entra app) that provide overlapping functionality (e.g., two video conferencing tools, two team chat tools, duplicate design/PDF/cloud storage suites, or overlapping vendor bundles). Reference all compared \`licenseIds\` and relevant \`appIds\`. In \`retireLicenseIds\`, include only the subset of \`licenseIds\` that could potentially be retired/consolidated (never list all licenses in a multi-license overlap; leave \`retireLicenseIds\` empty if it is unclear which one to keep). Cite shared seat holders, active user counts, linked apps, renewal dates, and recorded costs in \`evidence\`.
   - "unused_seats": a linked license with \`activityStatus === "fresh"\` and \`seatBreakdown.unused > 0\`. Cite the exact active, potentially unused, recent, and unknown seat counts and upcoming renewal date. Set \`retireLicenseIds\` to [].
   - "unassigned_seats": a license with purchased \`seats\` > \`seatsUsed\` (\`seatsFree > 0\`), especially if priced and approaching renewal. Set \`retireLicenseIds\` to [].
   - "unlinked_app": an Entra SaaS app with \`licenseId === null\` that has active users or broad OAuth consent and should be linked to a license or reviewed. Set \`licenseIds\` and \`retireLicenseIds\` to [].
6. Keep copy plain, concise, and factual. Prioritize high-impact overlaps and upcoming renewals first. If no genuine overlaps or savings opportunities exist, return an empty \`suggestions\` array and explain why in \`overview\`.`;

/** Analyzes an anonymized SaaS snapshot with the company's configured AI provider and saves normalized suggestions. */
export const run = internalAction({
  args: { runId: v.id("saasSavingsRuns") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.saasSavings.finishRun, { runId: args.runId, error });
    const job = await ctx.runQuery(internal.saasSavings.loadForRun, { runId: args.runId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "SaaS overlap and savings review is not set up.");
      return;
    }
    if (!job.snapshotJson) {
      await fail("The SaaS snapshot could not be loaded.");
      return;
    }

    let snapshot: SaasSavingsSnapshot;
    try {
      snapshot = JSON.parse(job.snapshotJson) as SaasSavingsSnapshot;
    } catch {
      await fail("The SaaS snapshot could not be read.");
      return;
    }

    const prompt = `Review this company's software licenses, Entra SaaS discovery apps, shared seat-holder counts, renewal dates, and activity freshness, and return structured overlap and savings suggestions.\n\n${job.snapshotJson}`;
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

    const result: SaasSavingsResult = normalizeSaasSavingsResult(
      outcome.parsed as RawSaasSavingsAnalysis,
      snapshot,
    );
    await ctx.runMutation(internal.saasSavings.finishRun, {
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
    error: "Gemini could not return a complete SaaS savings summary. Try again later.",
  } as const;
  try {
    const schema = z.toJSONSchema(SaasSavingsSchema);
    delete schema.$schema;
    const response = await geminiRequest(apiKey, model, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 16000, responseMimeType: "application/json", responseJsonSchema: schema },
    });
    const candidate = GeminiResponse.safeParse(response).data?.candidates[0];
    if (candidate?.finishReason === "MAX_TOKENS") {
      return { ok: false, error: "This company's SaaS catalog is too large to analyze in one pass. Try again with a larger-output model." };
    }
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join("");
    const parsed = SaasSavingsSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    if (error instanceof SyntaxError) return unreadable;
    return { ok: false, error: "Could not reach Google Gemini. Try again later." };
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
        format: betaZodOutputFormat(SaasSavingsSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    });
    if (response.stop_reason === "refusal") {
      return { ok: false, error: "Anthropic could not complete the SaaS savings review." };
    }
    if (response.stop_reason === "max_tokens") {
      return { ok: false, error: "The SaaS savings summary was cut off before finishing. Try again." };
    }
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "Anthropic could not return a structured SaaS savings review." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.NotFoundError) {
      return { ok: false, error: `Anthropic does not offer the model "${model}".` };
    }
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    if (error instanceof Anthropic.BadRequestError) {
      return { ok: false, error: "Anthropic could not run this SaaS review with that model." };
    }
    if (error instanceof Anthropic.APIError) {
      return { ok: false, error: `Anthropic returned an error (${error.status ?? "network"}). Try again.` };
    }
    return { ok: false, error: "SaaS savings review failed. Your manual notes and license records are unchanged." };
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
      text: { format: zodTextFormat(SaasSavingsSchema, "saas_savings_review") },
    });
    if (response.status === "incomplete") {
      return { ok: false, error: "The SaaS savings summary was cut off before finishing. Try again." };
    }
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "OpenAI could not return a structured SaaS savings review." };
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
      return { ok: false, error: "OpenAI could not run this SaaS review with that model." };
    }
    if (error instanceof OpenAI.APIError) {
      return { ok: false, error: `OpenAI returned an error (${error.status ?? "network"}). Try again.` };
    }
    return { ok: false, error: "SaaS savings review failed. Your manual notes and license records are unchanged." };
  }
}
