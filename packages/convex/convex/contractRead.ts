"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  CONTRACT_KINDS,
  CONTRACT_READ_MAX_BYTES,
  CONTRACT_TERM_STATUSES,
  LICENSE_BILLING,
  hasPdfSignature,
  normalizeContractRead,
  type ContractExtraction,
  type RawContractRead,
} from "@itam/shared";
import { v } from "convex/values";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { GeminiError, geminiRequest } from "./lib/gemini";
import { outboundFetch } from "./lib/outbound";

/** Claude models that take `output_config.effort` and server-side refusal fallbacks. */
const CLAUDE_EFFORT = /^claude-(fable|mythos|opus|sonnet|haiku)-5|^claude-opus-4-[5-8]|^claude-sonnet-4-6/;
const CLAUDE_FALLBACKS = /^claude-(fable-5-[12]|opus-5|sonnet-5-5)/;

/** Fresh term sub-schema per field so generated JSON schemas stay flat across Anthropic, OpenAI, and Gemini. */
function termSchema<T extends z.ZodTypeAny>(valueSchema: T) {
  return z.object({
    value: valueSchema.nullable(),
    status: z.enum(CONTRACT_TERM_STATUSES),
    sourcePage: z.number().int().nullable(),
    sourceClause: z.string().nullable(),
    quote: z.string().nullable(),
    note: z.string().nullable(),
    conflicts: z.array(
      z.object({
        page: z.number().int().nullable(),
        clause: z.string().nullable(),
        quote: z.string().nullable(),
      }),
    ),
  });
}

const ContractReadSchema = z.object({
  isScanned: z.boolean(),
  documentNotes: z.array(z.string()),
  name: termSchema(z.string()),
  vendor: termSchema(z.string()),
  kind: termSchema(z.enum(CONTRACT_KINDS)),
  reference: termSchema(z.string()),
  coverage: termSchema(z.string()),
  startDay: termSchema(z.string()),
  endDay: termSchema(z.string()),
  currency: termSchema(z.string()),
  cost: termSchema(z.number()),
  billing: termSchema(z.enum(LICENSE_BILLING)),
  autoRenews: termSchema(z.boolean()),
  noticeDays: termSchema(z.number().int()),
});

type Parsed = z.infer<typeof ContractReadSchema>;
type ReadOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };
type FileInput = { data: string; fileName: string };

const SYSTEM = `You read IT support, maintenance, lease, extended warranty, and service contract PDFs for an IT asset management system. Extract only terms explicitly stated in the PDF. Never invent or guess values.

Document rules:
- Set isScanned to true when the PDF appears to be a scanned image / OCR document rather than crisp digital text, and note any illegible, blurred, cropped, or handwritten areas in documentNotes.
- For every term, always provide:
  - status: "extracted" (clearly stated and unambiguous), "missing" (not stated in the PDF), "ambiguous" (unclear, illegible scan, unsupported cadence, or uncertain interpretation), or "conflict" (two or more clauses/pages disagree).
  - sourcePage: 1-based PDF page number where the term appears, or null when missing.
  - sourceClause: short section number and/or heading (e.g. "Section 4.2 — Term and Renewal" or "Order Form Cover"), or null when missing.
  - quote: short verbatim excerpt (under 200 characters) proving the term, or null when missing.
  - note: concise explanation whenever status is missing, ambiguous, or conflict (or helpful context like "Billed quarterly"), otherwise null.
  - conflicts: when status is "conflict", list each conflicting citation (page, clause, quote); otherwise [].
- CRITICAL: Whenever status is "missing", "ambiguous", or "conflict", set value to null. Do NOT pick a winner when dates, costs, auto-renewal terms, or notice periods conflict across pages or clauses.

Field rules:
- name: concise descriptive title of the agreement (e.g. "Dell ProSupport Plus — Data Center").
- vendor: supplier/lessor/service provider legal or trading name.
- kind: one of "support", "maintenance", "lease", "warranty", "service", "other".
- reference: contract, agreement, order, or MSA/SOW reference number.
- coverage: concise summary of what equipment, sites, services, or SLA scope the contract covers.
- startDay and endDay: exact YYYY-MM-DD dates. If a cover page and body clause disagree, or if endDay is earlier than startDay, mark status "conflict" with value null and cite both pages/clauses.
- currency: 3-letter ISO 4217 code (e.g. USD, EUR, GBP, CAD). If only "$" appears with no country/currency context, mark status "ambiguous" with value null.
- cost: plain major-unit recurring or contract fee number (e.g. 12500.00, no symbols). If multiple pricing options or conflicting totals exist without a selected total, mark status "ambiguous" or "conflict" with value null.
- billing: "monthly", "yearly", or "one_time". If billed quarterly, semi-annually, or multi-year with no clear monthly/yearly rate, mark status "ambiguous" with value null and state the printed cadence in note.
- autoRenews: true if the agreement automatically renews unless cancelled; false if it explicitly expires without auto-renewal. If silent or contradictory, set value null and status "missing" or "conflict".
- noticeDays: whole non-negative integer days (0–365) before renewal/expiration required to cancel or opt out (e.g. "60 days prior written notice" -> 60). If expressed vaguely (e.g. "reasonable notice") or conflicting across clauses, set value null and status "ambiguous" or "conflict".`;

/** Reads an uploaded contract PDF with the company's configured AI provider and stores the normalized review payload. */
export const read = internalAction({
  args: { extractionId: v.id("contractExtractions") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.contractImport.finishRead, { extractionId: args.extractionId, error });
    const job = await ctx.runQuery(internal.contractImport.loadForRead, { extractionId: args.extractionId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "Contract reading is not set up.");
      return;
    }
    if (!job.url) {
      await fail("The contract PDF could not be opened.");
      return;
    }

    let bytes: ArrayBuffer;
    try {
      const response = await outboundFetch(job.url);
      if (!response.ok) {
        await fail(`The contract PDF could not be downloaded (${response.status}).`);
        return;
      }
      bytes = await response.arrayBuffer();
    } catch {
      await fail("The contract PDF could not be downloaded.");
      return;
    }
    if (bytes.byteLength === 0 || bytes.byteLength > CONTRACT_READ_MAX_BYTES) {
      await fail("Contract PDFs larger than 20 MB cannot be read automatically.");
      return;
    }
    const view = new Uint8Array(bytes);
    if (!hasPdfSignature(view)) {
      await fail("That file does not look like a readable PDF. Upload a valid PDF or enter the contract terms manually.");
      return;
    }

    const file: FileInput = { data: Buffer.from(view).toString("base64"), fileName: job.fileName };
    const prompt = "Extract this contract's vendor, coverage, dates, currency, recurring cost, billing frequency, auto-renewal, and cancellation notice period with page and clause citations.";
    const { provider, apiKey, model } = job.ai;
    const reader = { anthropic: readWithClaude, openai: readWithOpenAI, gemini: readWithGemini }[provider];
    const outcome = await reader(apiKey, model, file, prompt);
    if (!outcome.ok) {
      await fail(outcome.error);
      return;
    }
    const result: ContractExtraction = normalizeContractRead(outcome.parsed as RawContractRead);
    await ctx.runMutation(internal.contractImport.finishRead, {
      extractionId: args.extractionId,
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

async function readWithGemini(apiKey: string, model: string, file: FileInput, prompt: string): Promise<ReadOutcome> {
  const unreadable = { ok: false, error: "Gemini could not return a complete contract summary. Check the PDF or enter the terms manually." } as const;
  try {
    const schema = z.toJSONSchema(ContractReadSchema);
    delete schema.$schema;
    const response = await geminiRequest(apiKey, model, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [
        {
          role: "user",
          parts: [{ inlineData: { mimeType: "application/pdf", data: file.data } }, { text: prompt }],
        },
      ],
      generationConfig: { maxOutputTokens: 16000, responseMimeType: "application/json", responseJsonSchema: schema },
    });
    const candidate = GeminiResponse.safeParse(response).data?.candidates[0];
    if (candidate?.finishReason === "MAX_TOKENS") {
      return { ok: false, error: "This contract is too long to summarize at once. Enter the terms manually." };
    }
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join("");
    const parsed = ContractReadSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    if (error instanceof SyntaxError) return unreadable;
    return { ok: false, error: "Could not reach Google Gemini. Try again, or enter the terms manually." };
  }
}

async function readWithClaude(apiKey: string, model: string, file: FileInput, prompt: string): Promise<ReadOutcome> {
  const block: Anthropic.Beta.BetaContentBlockParam = {
    type: "document",
    source: { type: "base64", media_type: "application/pdf", data: file.data },
  };
  const client = new Anthropic({ apiKey });
  const fallbacks = CLAUDE_FALLBACKS.test(model);
  try {
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 16000,
      ...(fallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: {
        ...(CLAUDE_EFFORT.test(model) ? { effort: "medium" as const } : {}),
        format: betaZodOutputFormat(ContractReadSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [block, { type: "text", text: prompt }] }],
    });
    if (response.stop_reason === "refusal") return { ok: false, error: "The contract could not be read automatically." };
    if (response.stop_reason === "max_tokens") {
      return { ok: false, error: "This contract is too long to summarize at once. Enter the terms manually." };
    }
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "The contract could not be read automatically." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.NotFoundError) return { ok: false, error: `Anthropic does not offer the model "${model}".` };
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    if (error instanceof Anthropic.BadRequestError) {
      return { ok: false, error: "Anthropic could not read this PDF with that model. Check that it is a valid PDF." };
    }
    if (error instanceof Anthropic.APIError) {
      return { ok: false, error: `Anthropic returned an error (${error.status ?? "network"}). Try again.` };
    }
    return { ok: false, error: "Contract reading failed. Try again, or enter the terms manually." };
  }
}

async function readWithOpenAI(apiKey: string, model: string, file: FileInput, prompt: string): Promise<ReadOutcome> {
  const dataUrl = `data:application/pdf;base64,${file.data}`;
  const client = new OpenAI({ apiKey });
  try {
    const response = await client.responses.parse({
      model,
      instructions: SYSTEM,
      max_output_tokens: 16000,
      input: [
        {
          role: "user",
          content: [
            { type: "input_file", filename: file.fileName || "contract.pdf", file_data: dataUrl },
            { type: "input_text", text: prompt },
          ],
        },
      ],
      text: { format: zodTextFormat(ContractReadSchema, "contract_terms") },
    });
    if (response.status === "incomplete") {
      return { ok: false, error: "This contract is too long to summarize at once. Enter the terms manually." };
    }
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "The contract could not be read automatically." };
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
      return { ok: false, error: "OpenAI could not read this PDF with that model. Check that it is a valid PDF." };
    }
    if (error instanceof OpenAI.APIError) {
      return { ok: false, error: `OpenAI returned an error (${error.status ?? "network"}). Try again.` };
    }
    return { ok: false, error: "Contract reading failed. Try again, or enter the terms manually." };
  }
}
