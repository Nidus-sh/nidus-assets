"use node";


import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { INVOICE_READ_MAX_BYTES, normalizeInvoiceRead, type InvoiceExtraction } from "@itam/shared";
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

type Parsed = z.infer<typeof InvoiceSchema>;
type ReadOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };
type FileInput = { data: string; contentType: string; fileName: string };

const LineSchema = z.object({
  description: z.string(),
  kind: z.enum(["asset", "stock", "other"]),
  quantity: z.number(),
  unitPrice: z.number().nullable(),
  lineTotal: z.number().nullable(),
  manufacturer: z.string().nullable(),
  model: z.string().nullable(),
  partNumber: z.string().nullable(),
  serialNumbers: z.array(z.string()),
  categoryName: z.string().nullable(),
  warrantyMonths: z.number().nullable(),
  warrantyExpires: z.string().nullable(),
});

const InvoiceSchema = z.object({
  vendor: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
  purchaseOrderNumber: z.string().nullable(),
  invoiceDate: z.string().nullable(),
  currency: z.string().nullable(),
  total: z.number().nullable(),
  lines: z.array(LineSchema),
});

const SYSTEM = `You read purchase invoices for an IT asset inventory system. Return what the document says; never invent values. Use null when a field is absent or unreadable.

Classify each line item:
- "asset": hardware tracked one unit at a time, usually with a serial number (laptops, desktops, monitors, phones, tablets, docks, servers, network gear, printers).
- "stock": consumables and accessories counted by quantity, not individually tracked (cables, adapters, mice, keyboards, headsets, toner, batteries, chargers).
- "other": anything that is not a physical item to inventory: shipping, tax, fees, discounts, services, labor, licenses, subscriptions, warranties and support plans.

Field rules:
- Amounts are plain numbers in the invoice currency (1299.99, no symbols or separators). unitPrice is per unit; lineTotal is the line's extended amount. Include printed tax, shipping, fee, and discount lines as kind "other" so totals reconcile cleanly.
- currency is a 3-letter ISO code; infer it from symbols only when unambiguous.
- invoiceDate is yyyy-mm-dd.
- purchaseOrderNumber is the buyer's PO reference exactly as printed. Keep it separate from the seller's invoiceNumber.
- serialNumbers lists every serial number printed for that line; empty when none are shown.
- partNumber is the manufacturer or vendor part number / SKU for the line.
- categoryName must be copied exactly from the category list provided by the user message, choosing the best fit for the line's kind, or null when none fits.
- warrantyMonths is the warranty duration in whole months when stated for an asset line (e.g. 12 for 1-year, 36 for 3-year), or null when not stated.
- warrantyExpires is yyyy-mm-dd if an explicit warranty end date is printed for that line, or null otherwise.`;

/** Reads the invoice file with the company's AI provider and stores the extraction for review. */
export const read = internalAction({
  args: { extractionId: v.id("invoiceExtractions") },
  handler: async (ctx, args) => {
    const fail = (error: string) => ctx.runMutation(internal.invoiceImport.finishRead, { extractionId: args.extractionId, error });
    const job = await ctx.runQuery(internal.invoiceImport.loadForRead, { extractionId: args.extractionId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "Reading invoices is not set up.");
      return;
    }
    if (!job.url) {
      await fail("The invoice file could not be opened.");
      return;
    }

    let bytes: ArrayBuffer;
    try {
      const response = await outboundFetch(job.url);
      if (!response.ok) {
        await fail(`The invoice file could not be downloaded (${response.status}).`);
        return;
      }
      bytes = await response.arrayBuffer();
    } catch {
      await fail("The invoice file could not be downloaded.");
      return;
    }
    if (bytes.byteLength === 0 || bytes.byteLength > INVOICE_READ_MAX_BYTES) {
      await fail("Invoices larger than 20 MB cannot be read automatically.");
      return;
    }

    const file: FileInput = { data: toBase64(new Uint8Array(bytes)), contentType: job.contentType, fileName: job.fileName };
    const prompt = [
      `Asset categories: ${job.assetCategories.length ? job.assetCategories.map((name) => JSON.stringify(name)).join(", ") : "(none)"}`,
      `Stock categories: ${job.stockCategories.length ? job.stockCategories.map((name) => JSON.stringify(name)).join(", ") : "(none)"}`,
      "",
      "Extract this invoice.",
    ].join("\n");
    const { provider, apiKey, model } = job.ai;
    const reader = { anthropic: readWithClaude, openai: readWithOpenAI, gemini: readWithGemini }[provider];
    const outcome = await reader(apiKey, model, file, prompt, "your company's");
    if (!outcome.ok) {
      await fail(outcome.error);
      return;
    }
    const result: InvoiceExtraction = normalizeInvoiceRead(outcome.parsed);
    await ctx.runMutation(internal.invoiceImport.finishRead, {
      extractionId: args.extractionId,
      resultJson: JSON.stringify(result),
    });
  },
});

const GeminiResponse = z.object({
  candidates: z.array(z.object({
    finishReason: z.string(),
    content: z.object({
      parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })),
    }).optional(),
  })),
});

async function readWithGemini(apiKey: string, model: string, file: FileInput, prompt: string): Promise<ReadOutcome> {
  const unreadable = { ok: false, error: "Gemini could not return a complete invoice. Check the file and try again." } as const;
  try {
    const schema = z.toJSONSchema(InvoiceSchema);
    delete schema.$schema;
    const response = await geminiRequest(apiKey, model, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{
        role: "user",
        parts: [{ inlineData: { mimeType: file.contentType, data: file.data } }, { text: prompt }],
      }],
      generationConfig: { maxOutputTokens: 16000, responseMimeType: "application/json", responseJsonSchema: schema },
    });
    const candidate = GeminiResponse.safeParse(response).data?.candidates[0];
    if (candidate?.finishReason === "MAX_TOKENS") {
      return { ok: false, error: "The invoice has too many lines to read at once." };
    }
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts.filter((part) => !part.thought).map((part) => part.text).join("");
    const parsed = InvoiceSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    if (error instanceof SyntaxError) return unreadable;
    return { ok: false, error: "Could not reach Google Gemini. Try again." };
  }
}

async function readWithClaude(apiKey: string, model: string, file: FileInput, prompt: string, whose: string): Promise<ReadOutcome> {
  const block: Anthropic.Beta.BetaContentBlockParam =
    file.contentType === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: file.data } }
      : {
          type: "image",
          source: { type: "base64", media_type: file.contentType as "image/jpeg" | "image/png" | "image/webp", data: file.data },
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
        format: betaZodOutputFormat(InvoiceSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [block, { type: "text", text: prompt }] }],
    });
    if (response.stop_reason === "refusal") return { ok: false, error: "The invoice could not be read." };
    if (response.stop_reason === "max_tokens") return { ok: false, error: "The invoice has too many lines to read at once." };
    return response.parsed_output ? { ok: true, parsed: response.parsed_output } : { ok: false, error: "The invoice could not be read." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: `Anthropic rejected ${whose} API key.` };
    }
    if (error instanceof Anthropic.NotFoundError) return { ok: false, error: `Anthropic does not offer the model "${model}".` };
    if (error instanceof Anthropic.RateLimitError) return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    if (error instanceof Anthropic.BadRequestError) {
      return { ok: false, error: "Anthropic could not read this file with that model. Check that it is a readable PDF or image." };
    }
    if (error instanceof Anthropic.APIError) return { ok: false, error: `Anthropic returned an error (${error.status ?? "network"}). Try again.` };
    return { ok: false, error: "Invoice reading failed. Try again." };
  }
}

async function readWithOpenAI(apiKey: string, model: string, file: FileInput, prompt: string, whose: string): Promise<ReadOutcome> {
  const dataUrl = `data:${file.contentType};base64,${file.data}`;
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
            file.contentType === "application/pdf"
              ? { type: "input_file", filename: file.fileName || "invoice.pdf", file_data: dataUrl }
              : { type: "input_image", image_url: dataUrl, detail: "high" },
            { type: "input_text", text: prompt },
          ],
        },
      ],
      text: { format: zodTextFormat(InvoiceSchema, "invoice") },
    });
    if (response.status === "incomplete") {
      return { ok: false, error: "The invoice has too many lines to read at once." };
    }
    return response.output_parsed ? { ok: true, parsed: response.output_parsed } : { ok: false, error: "The invoice could not be read." };
  } catch (error) {
    if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
      return { ok: false, error: `OpenAI rejected ${whose} API key.` };
    }
    if (error instanceof OpenAI.NotFoundError) return { ok: false, error: `OpenAI does not offer the model "${model}" to this key.` };
    if (error instanceof OpenAI.RateLimitError) return { ok: false, error: "OpenAI is rate limiting this key, or it is out of credit. Try again later." };
    if (error instanceof OpenAI.BadRequestError) {
      return { ok: false, error: "OpenAI could not read this file with that model. Check that it is a readable PDF or image." };
    }
    if (error instanceof OpenAI.APIError) return { ok: false, error: `OpenAI returned an error (${error.status ?? "network"}). Try again.` };
    return { ok: false, error: "Invoice reading failed. Try again." };
  }
}

function toBase64(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("base64");
}
