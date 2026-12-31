"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  MONTHLY_SUMMARY_SECTION_KEYS,
  normalizeMonthlyExecutiveDraft,
  type MonthlyExecutiveAiDraft,
  type MonthlyExecutiveSnapshot,
  type RawMonthlyExecutiveDraft,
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

const ClaimSchema = z.object({
  section: z.enum(MONTHLY_SUMMARY_SECTION_KEYS),
  text: z.string(),
  currencies: z.array(z.string()),
  caveat: z.string().nullable(),
});

const MonthlyExecutiveDraftSchema = z.object({
  headline: z.string(),
  overview: z.string(),
  spendingSummary: z.string(),
  inventorySummary: z.string(),
  budgetSummary: z.string(),
  risksSummary: z.string(),
  comparisonNote: z.string().nullable(),
  claims: z.array(ClaimSchema),
  nextSteps: z.array(z.string()),
  dataCaveats: z.array(z.string()),
});

type Parsed = z.infer<typeof MonthlyExecutiveDraftSchema>;
type AnalyzeOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

const SYSTEM = `You draft concise executive summaries for monthly IT asset management reports.

Strict rules:
1. Ground EVERY number, currency, fiscal period, and claim exclusively in the provided JSON snapshot.
   - NEVER invent totals, percentages, cost centers, currencies, or trends that are not present in the snapshot.
   - NEVER convert or sum amounts across different currencies (e.g. USD and EUR must always be reported separately).
   - Always clearly state the calendar month (and note if \`isPartialMonth\` is true) and distinguish it from the fiscal-year budget period (\`FY<fiscalYear> Q<fiscalQuarter>\`, \`fiscalStartDay\` to \`fiscalEndDay\`).
2. Link every highlight claim to its exact report section:
   - \`section\` must be one of \`"spending"\`, \`"inventory"\`, \`"budgets"\`, or \`"risks"\`.
   - Include only the exact ISO currency codes (e.g. \`["USD"]\`) referenced in that claim and present in that section; use \`[]\` for non-monetary claims.
   - Attach a concise \`caveat\` whenever missing cost data, partial-month timing, or turned-off modules qualify that claim.
3. Period comparisons ONLY when comparable:
   - Check \`snapshot.comparison.comparable\`.
   - If \`snapshot.comparison.comparable === false\`, set \`comparisonNote\` to \`null\` and NEVER claim month-over-month percentage increases or decreases in any field. Explain why comparisons are withheld in \`dataCaveats\` using \`snapshot.comparison.reasons\`.
   - If \`snapshot.comparison.comparable === true\`, cite only the deltas provided in \`snapshot.comparison.invoiceSpendDeltas\`, \`assetPurchaseDeltas\`, and \`inventoryActivityDelta\` without converting across currencies.
4. Handle empty months and missing data honestly:
   - If \`snapshot.isEmptyMonth === true\`, clearly report that no monthly transactions were recorded rather than inventing activity, while summarizing month-end holdings, FY budget context, and upcoming risks.
   - If \`snapshot.incompleteCostData === true\` or \`snapshot.missingDataItems\` is non-empty, explicitly note those gaps in the relevant section summary and \`dataCaveats\`.
5. Keep the executive tone concise, clear, and scannable so the report owner can review, edit, and share it with leadership.`;

/** Drafts a grounded monthly executive summary with the company's configured AI provider. */
export const run = internalAction({
  args: { summaryId: v.id("monthlyExecutiveSummaries") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.monthlyExecutiveSummaries.finishRun, {
        summaryId: args.summaryId,
        error,
      });

    const job = await ctx.runQuery(internal.monthlyExecutiveSummaries.loadForRun, {
      summaryId: args.summaryId,
    });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "Monthly executive summaries are not set up.");
      return;
    }
    if (!job.snapshotJson) {
      await fail("The monthly report totals could not be loaded.");
      return;
    }

    let snapshot: MonthlyExecutiveSnapshot;
    try {
      snapshot = JSON.parse(job.snapshotJson) as MonthlyExecutiveSnapshot;
    } catch {
      await fail("The monthly report totals could not be read.");
      return;
    }

    const prompt = `Draft a short executive summary for ${snapshot.periodLabel} (FY${snapshot.fiscalYear} Q${snapshot.fiscalQuarter}, ${snapshot.timeZone}) covering spending, inventory changes, budget variances, and upcoming risks. Link each claim to its section, keep currencies separate, disclose missing data, and include month-over-month comparisons ONLY if comparison.comparable is true.\n\n${job.snapshotJson}`;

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

    const normalized: MonthlyExecutiveAiDraft = normalizeMonthlyExecutiveDraft(
      outcome.parsed as RawMonthlyExecutiveDraft,
      snapshot,
    );
    await ctx.runMutation(internal.monthlyExecutiveSummaries.finishRun, {
      summaryId: args.summaryId,
      aiDraftJson: JSON.stringify(normalized),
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
    error: "Gemini could not return a structured executive summary. Your manual edits and report totals are unchanged.",
  } as const;
  try {
    const schema = z.toJSONSchema(MonthlyExecutiveDraftSchema);
    delete schema.$schema;
    const response = await geminiRequest(apiKey, model, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 10000, responseMimeType: "application/json", responseJsonSchema: schema },
    });
    const candidate = GeminiResponse.safeParse(response).data?.candidates[0];
    if (candidate?.finishReason === "MAX_TOKENS") {
      return {
        ok: false,
        error: "Gemini hit its output limit while drafting the executive summary. Your manual edits are unchanged.",
      };
    }
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join("");
    const parsed = MonthlyExecutiveDraftSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    if (error instanceof SyntaxError) return unreadable;
    return {
      ok: false,
      error: "Could not reach Google Gemini. Your manual edits and report totals are unchanged.",
    };
  }
}

async function analyzeWithClaude(apiKey: string, model: string, prompt: string): Promise<AnalyzeOutcome> {
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const fallbacks = CLAUDE_FALLBACKS.test(model);
  try {
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 10000,
      ...(fallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: {
        ...(CLAUDE_EFFORT.test(model) ? { effort: "medium" as const } : {}),
        format: betaZodOutputFormat(MonthlyExecutiveDraftSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    });
    if (response.stop_reason === "refusal") {
      return { ok: false, error: "Anthropic could not complete the executive summary. Your manual edits are unchanged." };
    }
    if (response.stop_reason === "max_tokens") {
      return { ok: false, error: "The executive summary was cut off before finishing. Try again." };
    }
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "Anthropic could not return a structured executive summary." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.NotFoundError) return { ok: false, error: `Anthropic does not offer the model "${model}".` };
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    if (error instanceof Anthropic.BadRequestError) {
      return { ok: false, error: "Anthropic could not draft the executive summary with that model." };
    }
    if (error instanceof Anthropic.APIError) {
      return { ok: false, error: `Anthropic returned an error (${error.status ?? "network"}). Your manual edits are unchanged.` };
    }
    return {
      ok: false,
      error: "Monthly executive summary failed. Your manual edits and report totals are unchanged.",
    };
  }
}

async function analyzeWithOpenAI(apiKey: string, model: string, prompt: string): Promise<AnalyzeOutcome> {
  const client = new OpenAI({ apiKey, maxRetries: 0 });
  try {
    const response = await client.responses.parse({
      model,
      instructions: SYSTEM,
      max_output_tokens: 10000,
      input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
      text: { format: zodTextFormat(MonthlyExecutiveDraftSchema, "monthly_executive_summary") },
    });
    if (response.status === "incomplete") {
      return { ok: false, error: "The executive summary was cut off before finishing. Try again." };
    }
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "OpenAI could not return a structured executive summary." };
  } catch (error) {
    if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
      return { ok: false, error: "OpenAI rejected your company's API key." };
    }
    if (error instanceof OpenAI.NotFoundError) return { ok: false, error: `OpenAI does not offer the model "${model}" to this key.` };
    if (error instanceof OpenAI.RateLimitError) {
      return { ok: false, error: "OpenAI is rate limiting this key, or it is out of credit. Try again later." };
    }
    if (error instanceof OpenAI.BadRequestError) {
      return { ok: false, error: "OpenAI could not draft the executive summary with that model." };
    }
    if (error instanceof OpenAI.APIError) {
      return { ok: false, error: `OpenAI returned an error (${error.status ?? "network"}). Your manual edits are unchanged.` };
    }
    return {
      ok: false,
      error: "Monthly executive summary failed. Your manual edits and report totals are unchanged.",
    };
  }
}
