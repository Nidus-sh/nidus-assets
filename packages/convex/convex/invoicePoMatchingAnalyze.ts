"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  normalizeInvoicePoAiResult,
  type InvoicePoAiResult,
  type InvoicePoMatchSnapshot,
  type RawInvoicePoAiResult,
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

const CandidateRankSchema = z.object({
  orderId: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
  reason: z.string(),
});

const LineSuggestionSchema = z.object({
  invoiceLineIndex: z.number(),
  poLineIndex: z.number().nullable(),
  confidence: z.enum(["high", "medium", "low"]),
  reason: z.string(),
});

const PoMatchSchema = z.object({
  suggestedOrderId: z.string().nullable(),
  summary: z.string(),
  candidateRankings: z.array(CandidateRankSchema),
  lineMappings: z.array(LineSuggestionSchema),
  reviewNotes: z.array(z.string()),
});

type Parsed = z.infer<typeof PoMatchSchema>;
type AnalyzeOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

const SYSTEM = `You assist IT and finance staff in matching extracted invoice lines to open purchase orders.

Strict rules:
1. Suggest ONLY \`orderId\` values present verbatim in \`snapshot.candidateOrders\` and \`poLineIndex\` values present in that order's \`lines\`.
   - NEVER invent purchase order IDs, PO numbers, line indices, quantities, prices, or currencies.
   - All quantity, unit price, tax, currency, split-invoice, partial-delivery, and duplicate-billing calculations are performed deterministically by Nidus after you respond. Your job is semantic matching and clear review guidance.
2. Match invoice item lines (\`kind: "asset"\` or \`kind: "stock"\`) to the best-fitting PO line on \`suggestedOrderId\`:
   - Use manufacturer, model, partNumber/SKU, and description semantics (e.g., matching a verbose distributor line description to a concise PO model name or SKU).
   - Skip \`kind: "other"\` lines (tax, shipping, freight, discounts, services) in \`lineMappings\`.
   - Set \`poLineIndex: null\` whenever an invoice item genuinely does not correspond to any line on the suggested PO, or when two PO lines are indistinguishable without human review.
3. Handle tricky real-world cases honestly:
   - Split invoices: a PO with \`linkedInvoices\` already attached may legitimately receive a second invoice covering remaining items or remaining quantities. Consider \`received\` and prior \`billedByPoLine\` counts when ranking POs, and call out remaining vs already-billed items in \`reviewNotes\`.
   - Overlapping vendor references: if multiple open POs belong to the same vendor or have overlapping PO references (e.g. \`PO-100\` vs \`PO-100A\`), rank all plausible candidates in \`candidateRankings\` and highlight the ambiguity in \`reviewNotes\`.
   - Duplicate billing: if \`snapshot.duplicateSignals\` is non-empty or another linked invoice already billed the same items, highlight it clearly in \`reviewNotes\`.
   - Currency differences: NEVER convert between currencies; flag mismatches clearly in \`reviewNotes\`.
4. Never suggest automatically linking, receiving inventory, or paying—every link requires human approval.`;

/** Suggests matching purchase orders and line-item mappings with the company's configured AI provider. */
export const run = internalAction({
  args: { runId: v.id("invoicePoMatchRuns") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.invoicePoMatching.finishRun, { runId: args.runId, error });

    const job = await ctx.runQuery(internal.invoicePoMatching.loadForRun, { runId: args.runId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "Invoice-to-PO matching is not set up.");
      return;
    }
    if (!job.snapshotJson) {
      await fail("The invoice and purchase order snapshot could not be loaded.");
      return;
    }

    let snapshot: InvoicePoMatchSnapshot;
    try {
      snapshot = JSON.parse(job.snapshotJson) as InvoicePoMatchSnapshot;
    } catch {
      await fail("The invoice and purchase order snapshot could not be read.");
      return;
    }

    const prompt = `Match this invoice's extracted lines to the best candidate purchase order and map each asset/stock invoice line to its corresponding PO line index (or null if unmatched). Flag split invoices, overlapping vendor references, and duplicate-billing signals in reviewNotes.\n\n${job.snapshotJson}`;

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

    const normalized: InvoicePoAiResult = normalizeInvoicePoAiResult(
      outcome.parsed as RawInvoicePoAiResult,
      snapshot,
    );
    await ctx.runMutation(internal.invoicePoMatching.finishRun, {
      runId: args.runId,
      aiResultJson: JSON.stringify(normalized),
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
    error: "Gemini could not return structured PO match suggestions. Your manual mappings and notes are unchanged.",
  } as const;
  try {
    const schema = z.toJSONSchema(PoMatchSchema);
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
        error: "Gemini hit its output limit while matching lines. Your manual mappings are unchanged.",
      };
    }
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join("");
    const parsed = PoMatchSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    if (error instanceof SyntaxError) return unreadable;
    return {
      ok: false,
      error: "Could not reach Google Gemini. Your manual mappings and notes are unchanged.",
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
        format: betaZodOutputFormat(PoMatchSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    });
    if (response.stop_reason === "refusal") {
      return { ok: false, error: "Anthropic could not complete PO matching. Your manual mappings are unchanged." };
    }
    if (response.stop_reason === "max_tokens") {
      return { ok: false, error: "PO matching was cut off before finishing. Try again." };
    }
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "Anthropic could not return structured PO match suggestions." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.NotFoundError) return { ok: false, error: `Anthropic does not offer the model "${model}".` };
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    if (error instanceof Anthropic.BadRequestError) {
      return { ok: false, error: "Anthropic could not match PO lines with that model." };
    }
    if (error instanceof Anthropic.APIError) {
      return { ok: false, error: `Anthropic returned an error (${error.status ?? "network"}). Your manual mappings are unchanged.` };
    }
    return {
      ok: false,
      error: "Invoice-to-PO matching failed. Your manual mappings and notes are unchanged.",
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
      text: { format: zodTextFormat(PoMatchSchema, "invoice_po_match") },
    });
    if (response.status === "incomplete") {
      return { ok: false, error: "PO matching was cut off before finishing. Try again." };
    }
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "OpenAI could not return structured PO match suggestions." };
  } catch (error) {
    if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
      return { ok: false, error: "OpenAI rejected your company's API key." };
    }
    if (error instanceof OpenAI.NotFoundError) return { ok: false, error: `OpenAI does not offer the model "${model}" to this key.` };
    if (error instanceof OpenAI.RateLimitError) {
      return { ok: false, error: "OpenAI is rate limiting this key, or it is out of credit. Try again later." };
    }
    if (error instanceof OpenAI.BadRequestError) {
      return { ok: false, error: "OpenAI could not match PO lines with that model." };
    }
    if (error instanceof OpenAI.APIError) {
      return { ok: false, error: `OpenAI returned an error (${error.status ?? "network"}). Your manual mappings are unchanged.` };
    }
    return {
      ok: false,
      error: "Invoice-to-PO matching failed. Your manual mappings and notes are unchanged.",
    };
  }
}
