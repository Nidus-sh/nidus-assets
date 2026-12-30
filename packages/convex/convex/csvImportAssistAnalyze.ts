"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  CSV_IMPORT_ASSIST_CONFIDENCES,
  CSV_IMPORT_ASSIST_DATE_FORMATS,
  normalizeCsvImportSuggestion,
  type CsvAssistSuggestion,
  type RawCsvAssistSuggestion,
} from "@itam/shared";
import { v } from "convex/values";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import type { CsvAssistSamplePayload } from "./csvImportAssist";
import { GeminiError, geminiRequest } from "./lib/gemini";

/** Claude models that take `output_config.effort` and server-side refusal fallbacks. */
const CLAUDE_EFFORT = /^claude-(fable|mythos|opus|sonnet|haiku)-5|^claude-opus-4-[5-8]|^claude-sonnet-4-6/;
const CLAUDE_FALLBACKS = /^claude-(fable-5-[12]|opus-5|sonnet-5-5)/;

const ColumnSuggestionSchema = z.object({
  sourceIndex: z.number().int().min(0),
  targetColumn: z.string().nullable(),
  confidence: z.enum(CSV_IMPORT_ASSIST_CONFIDENCES),
  reason: z.string(),
  suggestedAlternatives: z.array(z.string()),
  trimWhitespace: z.boolean(),
  dateFormat: z.enum(CSV_IMPORT_ASSIST_DATE_FORMATS),
  stripCurrency: z.boolean(),
  normalizeEnum: z.boolean(),
  uppercase: z.boolean(),
  splitSerials: z.boolean(),
  stripCommasWhole: z.boolean(),
});

const CsvImportAssistSchema = z.object({
  summary: z.string(),
  columns: z.array(ColumnSuggestionSchema),
  warnings: z.array(z.string()),
  duplicateHints: z.array(z.string()),
});

type Parsed = z.infer<typeof CsvImportAssistSchema>;
type AnalyzeOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

const SYSTEM = `You map uploaded CSV columns to Nidus IT inventory import fields and suggest safe per-column cleanup rules before the user runs a dry-run validation.

Strict rules:
1. Return one entry in \`columns\` for every column index \`0 .. headers.length - 1\`.
2. \`targetColumn\` MUST either be an exact \`key\` from the provided \`targets\` list (including \`field:<key>\` or \`record_field:<key>\`) or \`null\` if the column should be ignored (such as read-only export columns like assignee, timestamps, or unrelated spreadsheet metadata).
3. Never assign the same \`targetColumn\` to two different source columns.
4. Ambiguous headers:
   - If a header is vague or could fit multiple fields (for example "Date", "ID", "Code", "Tag", "Number", "Type", "Description", "Amount", or two columns competing for the same target), set \`confidence\` to \`"ambiguous"\`, explain clearly in \`reason\`, and list the plausible target keys in \`suggestedAlternatives\`.
   - When truly unsure between multiple targets (e.g. "Date" with no clear evidence whether it is \`purchase_date\` or \`warranty_expires\`), set \`targetColumn\` to \`null\` and \`confidence\` to \`"ambiguous"\` so the human picks.
5. Differing date formats (only for \`purchase_date\`, \`warranty_expires\`, or \`date\` custom fields; otherwise set \`dateFormat: "none"\`):
   - Inspect the sample values:
     - Already canonical \`YYYY-MM-DD\`: use \`"none"\`.
     - \`YYYY/MM/DD\`, \`YYYY.MM.DD\`, or ISO timestamps (\`2026-03-15T00:00:00Z\`): use \`"iso_slash"\`.
     - Named months (\`Jan 15, 2026\`, \`15-Jan-26\`): use \`"month_name"\`.
     - Numeric \`A/B/YYYY\` or \`A-B-YYYY\` where sample rows prove US order (\`B > 12\`, e.g. \`03/25/2026\`): use \`"mdy"\`.
     - Numeric \`A/B/YYYY\` or \`A.B.YYYY\` where sample rows prove day-first order (\`A > 12\`, e.g. \`25/03/2026\`): use \`"dmy"\`.
     - Numeric dates where every sample row has both parts <= 12 (e.g. \`03/04/2026\`) or mixed formats: use \`"auto"\` and add a warning telling the user to confirm MM/DD vs DD/MM!
6. Leading zeros — CRITICAL:
   - Columns like \`asset_tag\`, \`sku\`, \`serial\`, \`additional_serials\`, and \`location\` often contain leading zeros (\`00123\`, \`00045-A\`).
   - NEVER enable \`stripCommasWhole\` or \`stripCurrency\` on any identifier/tag/SKU/serial/location column.
   - If you see leading zeros in sample rows, keep them intact and note it in \`warnings\`.
   - If you see scientific notation (like \`1.23E+11\`) in an identifier or serial column, flag it in \`warnings\` because a spreadsheet likely corrupted the original digits.
7. Cleanup rules:
   - \`trimWhitespace\`: \`true\` for mapped columns unless leading spaces are intentionally meaningful.
   - \`stripCurrency\`: \`true\` ONLY for \`purchase_cost\` when sample values have currency symbols or commas (\`$1,299.50\`).
   - \`normalizeEnum\`: \`true\` ONLY for \`status\`, \`condition\`, \`ownership\`, or \`boolean\` custom fields when sample values use labels or variants (note: never map \`assigned\` to \`in_stock\`; warn that assigned is custody-only).
   - \`uppercase\`: \`true\` ONLY for \`currency\` (when lowercase like \`usd\`), or optionally \`asset_tag\`/\`sku\` (preserves leading zeros).
   - \`splitSerials\`: \`true\` ONLY for \`additional_serials\` when sample values use commas or newlines instead of semicolons.
   - \`stripCommasWhole\`: \`true\` ONLY for \`quantity\`, \`reorder_point\`, or numeric custom fields when sample values contain thousands commas (\`1,200\`).
8. Duplicate hints:
   - Mention any duplicate or near-duplicate tags, SKUs, or serials visible in the sample rows (including leading-zero discrepancies like \`00123\` vs \`123\`) in \`duplicateHints\`.`;

/** Analyzes bounded CSV headers + small row preview with the company's AI provider. */
export const run = internalAction({
  args: { runId: v.id("csvImportAssistRuns") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.csvImportAssist.finishRun, { runId: args.runId, error });
    const job = await ctx.runQuery(internal.csvImportAssist.loadForRun, { runId: args.runId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "CSV import mapping and cleanup is not set up.");
      return;
    }
    if (!job.sampleJson) {
      await fail("The CSV preview sample could not be loaded. Your manual mappings are unchanged.");
      return;
    }

    let payload: CsvAssistSamplePayload;
    try {
      payload = JSON.parse(job.sampleJson) as CsvAssistSamplePayload;
    } catch {
      await fail("The CSV preview sample could not be read. Your manual mappings are unchanged.");
      return;
    }

    const prompt = `Map these uploaded CSV columns to Nidus ${payload.kind} import target columns and suggest safe per-column cleanup rules based on the headers and sample rows below.\n\n${job.sampleJson}`;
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

    const suggestion: CsvAssistSuggestion = normalizeCsvImportSuggestion(
      outcome.parsed as RawCsvAssistSuggestion,
      {
        headers: payload.headers,
        totalRows: payload.totalRows,
        sampleRows: payload.sampleRows,
        rowNumbers: payload.sampleRows.map((_, index) => index + 2),
      },
      payload.targets,
    );

    await ctx.runMutation(internal.csvImportAssist.finishRun, {
      runId: args.runId,
      resultJson: JSON.stringify(suggestion),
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
    error: "Gemini could not return structured CSV mapping suggestions. Your manual mappings are unchanged.",
  } as const;
  try {
    const schema = z.toJSONSchema(CsvImportAssistSchema);
    delete schema.$schema;
    const response = await geminiRequest(apiKey, model, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 12000, responseMimeType: "application/json", responseJsonSchema: schema },
    });
    const candidate = GeminiResponse.safeParse(response).data?.candidates[0];
    if (candidate?.finishReason === "MAX_TOKENS") {
      return { ok: false, error: "Gemini hit its output limit while mapping columns. Try a larger-output model." };
    }
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join("");
    const parsed = CsvImportAssistSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    if (error instanceof SyntaxError) return unreadable;
    return { ok: false, error: "Could not reach Google Gemini. Your manual mappings and overrides are unchanged." };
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
        format: betaZodOutputFormat(CsvImportAssistSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    });
    if (response.stop_reason === "refusal") {
      return { ok: false, error: "Anthropic could not complete the CSV mapping suggestion. Your manual mappings are unchanged." };
    }
    if (response.stop_reason === "max_tokens") {
      return { ok: false, error: "The CSV mapping response was cut off before finishing. Try again." };
    }
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "Anthropic could not return structured CSV mapping suggestions. Your manual mappings are unchanged." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.NotFoundError) return { ok: false, error: `Anthropic does not offer the model "${model}".` };
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    if (error instanceof Anthropic.BadRequestError) {
      return { ok: false, error: "Anthropic could not map CSV columns with that model." };
    }
    if (error instanceof Anthropic.APIError) {
      return { ok: false, error: `Anthropic returned an error (${error.status ?? "network"}). Your manual mappings are unchanged.` };
    }
    return {
      ok: false,
      error: "CSV mapping suggestion failed. Your manual column mappings and overrides are unchanged.",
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
      text: { format: zodTextFormat(CsvImportAssistSchema, "csv_import_mapping") },
    });
    if (response.status === "incomplete") {
      return { ok: false, error: "The CSV mapping response was cut off before finishing. Try again." };
    }
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "OpenAI could not return structured CSV mapping suggestions. Your manual mappings are unchanged." };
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
      return { ok: false, error: "OpenAI could not map CSV columns with that model." };
    }
    if (error instanceof OpenAI.APIError) {
      return { ok: false, error: `OpenAI returned an error (${error.status ?? "network"}). Your manual mappings are unchanged.` };
    }
    return {
      ok: false,
      error: "CSV mapping suggestion failed. Your manual column mappings and overrides are unchanged.",
    };
  }
}
