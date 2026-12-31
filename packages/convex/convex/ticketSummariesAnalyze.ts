"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  TICKET_SUMMARY_FINDING_KINDS,
  TICKET_SUMMARY_SEVERITIES,
  normalizeTicketSummaryResult,
  type RawTicketSummaryAnalysis,
  type TicketSummaryResult,
  type TicketSummarySnapshot,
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

const FindingSchema = z.object({
  kind: z.enum(TICKET_SUMMARY_FINDING_KINDS),
  groupKey: z.string().nullable(),
  groupLabel: z.string(),
  severity: z.enum(TICKET_SUMMARY_SEVERITIES),
  headline: z.string(),
  ticketIds: z.array(z.string()),
  assetIds: z.array(z.string()),
  observations: z.array(z.string()),
  suggestedCauses: z.array(z.string()),
  recommendedChecks: z.array(z.string()),
});

const TicketSummarySchema = z.object({
  overview: z.string(),
  observedFacts: z.array(z.string()),
  suggestedCauses: z.array(z.string()),
  dataCaveats: z.array(z.string()),
  findings: z.array(FindingSchema),
});

type Parsed = z.infer<typeof TicketSummarySchema>;
type AnalyzeOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

const SYSTEM = `You summarize support ticket history and highlight recurring hardware problems for an IT asset management system.

Strict rules:
1. Ground EVERY finding in the provided anonymized JSON snapshot.
   - Cite ONLY exact \`ticketIds\` and \`assetIds\` present verbatim in \`snapshot.tickets\` and \`snapshot.assets\`.
   - For \`kind: "model"\` findings, use the exact \`key\` and \`label\` from \`snapshot.byModel\` and only cite \`ticketIds\` belonging to that model.
   - For \`kind: "location"\` findings, use the exact \`key\` and \`label\` from \`snapshot.byLocation\` and only cite \`ticketIds\` belonging to that location.
   - For \`kind: "asset_history"\` findings (single-asset mode), cite the asset's actual \`ticketIds\` and group related recurring symptoms or incidents cleanly.
   - NEVER invent ticket numbers, counts, dates, models, locations, or asset tags. Counts and time periods will also be verified deterministically from the cited tickets.
2. STRICTLY separate factual observations from suggested causes:
   - \`observedFacts\` and each finding's \`observations\` must contain ONLY what is directly recorded in the tickets (e.g., repeated battery/dock/thermal symptoms, classifications, open status, dates, affected models/locations).
   - \`suggestedCauses\` must contain clearly framed hypotheses/possible causes (e.g., "Possible battery degradation or charging-adapter batch issue — verify serial batch and battery health"). NEVER present a guessed root cause as a confirmed observation.
   - \`recommendedChecks\` must be manual IT investigation/diagnostic steps (never automatic retirement, status changes, or purchases).
3. Handle sparse histories honestly:
   - When \`snapshot.sparseHistory\` is true (0 to 2 tickets), NEVER fabricate recurring hardware trends. Clearly explain the sparse history in \`overview\` and \`dataCaveats\`.
   - If \`snapshot.totalTickets === 0\`, return an empty \`findings\` array, empty \`suggestedCauses\`, and state clearly that no linked tickets exist in the selected period.
4. Highlight repeated tickets and recurring hardware problems:
   - Call out assets with repeated tickets, models with recurring hardware issues across devices, and locations with concentrated hardware incidents (e.g., power, network drops, docking/display issues).
   - Severity:
     - "high": 3+ qualifying hardware/incident tickets or repeated failures affecting multiple assets of the same model or at the same location.
     - "moderate": 2+ qualifying tickets showing a repeated symptom/classification on an asset, model, or location.
     - "watch": early signal, single notable hardware ticket, or unclassified/sparse cluster worth monitoring.`;

/** Summarizes a sanitized ticket snapshot with the company's configured AI provider and persists grounded findings. */
export const run = internalAction({
  args: { runId: v.id("ticketSummaryRuns") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.ticketSummaries.finishRun, { runId: args.runId, error });

    const job = await ctx.runQuery(internal.ticketSummaries.loadForRun, { runId: args.runId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "Support ticket summaries are not set up.");
      return;
    }
    if (!job.snapshotJson) {
      await fail("The ticket evidence snapshot could not be loaded.");
      return;
    }

    let snapshot: TicketSummarySnapshot;
    try {
      snapshot = JSON.parse(job.snapshotJson) as TicketSummarySnapshot;
    } catch {
      await fail("The ticket evidence snapshot could not be read.");
      return;
    }

    const prompt =
      snapshot.scope === "asset"
        ? `Summarize this asset's linked support ticket history over ${snapshot.windowLabel}, separating recorded observations from suggested causes and citing exact ticketIds.\n\n${job.snapshotJson}`
        : `Summarize linked support tickets across ${snapshot.scopeDescription} over ${snapshot.windowLabel}, highlighting recurring hardware problems by model and by location, separating observations from suggested causes, and citing exact ticketIds and assetIds.\n\n${job.snapshotJson}`;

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

    const result: TicketSummaryResult = normalizeTicketSummaryResult(
      outcome.parsed as RawTicketSummaryAnalysis,
      snapshot,
    );
    await ctx.runMutation(internal.ticketSummaries.finishRun, {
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
    error: "Gemini could not return a structured ticket summary. Your manual notes and ticket counts are unchanged.",
  } as const;
  try {
    const schema = z.toJSONSchema(TicketSummarySchema);
    delete schema.$schema;
    const response = await geminiRequest(apiKey, model, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 12000, responseMimeType: "application/json", responseJsonSchema: schema },
    });
    const candidate = GeminiResponse.safeParse(response).data?.candidates[0];
    if (candidate?.finishReason === "MAX_TOKENS") {
      return { ok: false, error: "Gemini hit its output limit while summarizing tickets. Try a shorter time period or retry." };
    }
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join("");
    const parsed = TicketSummarySchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    if (error instanceof SyntaxError) return unreadable;
    return {
      ok: false,
      error: "Could not reach Google Gemini. Your manual notes and ticket counts are unchanged.",
    };
  }
}

async function analyzeWithClaude(apiKey: string, model: string, prompt: string): Promise<AnalyzeOutcome> {
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const fallbacks = CLAUDE_FALLBACKS.test(model);
  try {
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 12000,
      ...(fallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: {
        ...(CLAUDE_EFFORT.test(model) ? { effort: "medium" as const } : {}),
        format: betaZodOutputFormat(TicketSummarySchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    });
    if (response.stop_reason === "refusal") {
      return { ok: false, error: "Anthropic could not complete the ticket summary." };
    }
    if (response.stop_reason === "max_tokens") {
      return { ok: false, error: "The ticket summary was cut off before finishing. Try a shorter period or retry." };
    }
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "Anthropic could not return a structured ticket summary." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.NotFoundError) return { ok: false, error: `Anthropic does not offer the model "${model}".` };
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    if (error instanceof Anthropic.BadRequestError) {
      return { ok: false, error: "Anthropic could not summarize tickets with that model." };
    }
    if (error instanceof Anthropic.APIError) {
      return { ok: false, error: `Anthropic returned an error (${error.status ?? "network"}). Try again.` };
    }
    return {
      ok: false,
      error: "Support ticket summary failed. Your manual notes and ticket counts are unchanged.",
    };
  }
}

async function analyzeWithOpenAI(apiKey: string, model: string, prompt: string): Promise<AnalyzeOutcome> {
  const client = new OpenAI({ apiKey, maxRetries: 0 });
  try {
    const response = await client.responses.parse({
      model,
      instructions: SYSTEM,
      max_output_tokens: 12000,
      input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
      text: { format: zodTextFormat(TicketSummarySchema, "support_ticket_summary") },
    });
    if (response.status === "incomplete") {
      return { ok: false, error: "The ticket summary was cut off before finishing. Try a shorter period or retry." };
    }
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "OpenAI could not return a structured ticket summary." };
  } catch (error) {
    if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
      return { ok: false, error: "OpenAI rejected your company's API key." };
    }
    if (error instanceof OpenAI.NotFoundError) return { ok: false, error: `OpenAI does not offer the model "${model}" to this key.` };
    if (error instanceof OpenAI.RateLimitError) {
      return { ok: false, error: "OpenAI is rate limiting this key, or it is out of credit. Try again later." };
    }
    if (error instanceof OpenAI.BadRequestError) {
      return { ok: false, error: "OpenAI could not summarize tickets with that model." };
    }
    if (error instanceof OpenAI.APIError) {
      return { ok: false, error: `OpenAI returned an error (${error.status ?? "network"}). Try again.` };
    }
    return {
      ok: false,
      error: "Support ticket summary failed. Your manual notes and ticket counts are unchanged.",
    };
  }
}
