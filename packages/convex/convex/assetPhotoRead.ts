"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  ASSET_PHOTO_FIELD_STATUSES,
  ASSET_PHOTO_READABILITY,
  ASSET_PHOTO_READ_MAX_BYTES,
  ASSET_PHOTO_SERIAL_STATUSES,
  hasSupportedPhotoSignature,
  isAssetPhotoReadType,
  normalizeAssetPhotoRead,
  type AssetPhotoExtraction,
  type RawAssetPhotoRead,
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

/** Fresh sub-schema per field so generated JSON schemas stay flat across Anthropic, OpenAI, and Gemini. */
function fieldSchema() {
  return z.object({
    value: z.string().nullable(),
    status: z.enum(ASSET_PHOTO_FIELD_STATUSES),
    sourceText: z.string().nullable(),
    note: z.string().nullable(),
  });
}

const SerialSchema = z.object({
  value: z.string(),
  label: z.string().nullable(),
  status: z.enum(ASSET_PHOTO_SERIAL_STATUSES),
  note: z.string().nullable(),
});

const AssetPhotoReadSchema = z.object({
  readability: z.enum(ASSET_PHOTO_READABILITY),
  photoNotes: z.array(z.string()),
  manufacturer: fieldSchema(),
  model: fieldSchema(),
  categoryName: fieldSchema(),
  serials: z.array(SerialSchema),
  multipleSerialsNote: z.string().nullable(),
});

type Parsed = z.infer<typeof AssetPhotoReadSchema>;
type ReadOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };
type FileInput = { data: string; contentType: "image/jpeg" | "image/png" | "image/webp"; fileName: string };

const SYSTEM = `You read photos of IT hardware and equipment labels for an IT asset management system. Extract only details visible in the photo. Never invent or guess values that are not supported by the image.

Readability and uncertainty rules:
- Set readability to:
  - "clear" when the label or hardware markings are sharp and unambiguous.
  - "partial" when some fields are visible but others are blurred, glared, faded, cropped, occluded, or only visually inferred.
  - "unreadable" when the photo is too blurry, dark, cropped, or does not show readable hardware/label details.
- Put concise photo quality observations in photoNotes (e.g. glare over barcode, angled label, sticker worn off, model name not printed).
- For manufacturer, model, and categoryName, return:
  - status: "clear" (clearly legible/unambiguous), "uncertain" (blurry, glared, ambiguous, or visually inferred without printed text), or "missing" (not visible or not determinable).
  - value: the suggested string, or null when missing or completely unreadable. Never invent a model name if none is printed or clearly identifiable.
  - sourceText: short verbatim text read from the label or chassis (under 160 chars), or null when inferred visually or missing.
  - note: short explanation whenever status is "uncertain" or "missing" (or helpful context like "Only regulatory model A2992 printed; confirm marketing model").

Field rules:
- manufacturer: hardware brand/OEM (e.g. "Apple", "Dell", "Lenovo", "HP", "Cisco", "Ubiquiti").
- model: device model name/number (e.g. "Latitude 5440", "ThinkPad X1 Carbon Gen 11", "MacBook Pro 14 (A2992)"). If only a regulatory code or partial label is visible, mark status "uncertain" and explain in note. If no model is visible, set value null and status "missing".
- categoryName: copy an exact category name from the Asset categories list in the user message, or null when none fits. If the device type is guessed from a close-up label without seeing the full device, mark status "uncertain".
- serials: list every distinct device serial number / service tag / IMEI / Express Service Code printed on the label(s). Do NOT include MAC addresses, FCC IDs, power ratings, voltage, or generic part/model/SKU numbers unless clearly labeled as a serial number.
  - Preserve exact characters. When glare or font ambiguity makes characters like 0/O, 1/I/L, 5/S, or 8/B hard to be sure of, set status "uncertain" and explain which characters need checking in note.
  - label: short printed caption such as "S/N", "Service Tag", "Express Service Code", "IMEI", or "Chassis S/N", or null if unlabeled.
  - If more than one serial appears (for example Service Tag + Express Service Code, laptop + dock/battery, or IMEI + serial), include each distinct serial and explain how they differ in multipleSerialsNote.`;

/** Reads an uploaded equipment/label photo with the company's AI provider and stores normalized suggestions. */
export const read = internalAction({
  args: { extractionId: v.id("assetPhotoExtractions") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.assetPhotoImport.finishRead, { extractionId: args.extractionId, error });
    const job = await ctx.runQuery(internal.assetPhotoImport.loadForRead, { extractionId: args.extractionId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "Equipment photo reading is not set up.");
      return;
    }
    if (!job.url) {
      await fail("The equipment photo could not be opened.");
      return;
    }
    if (!isAssetPhotoReadType(job.contentType)) {
      await fail("Equipment photos for AI reading must be JPEG, PNG, or WebP.");
      return;
    }

    let bytes: ArrayBuffer;
    try {
      const response = await outboundFetch(job.url);
      if (!response.ok) {
        await fail(`The equipment photo could not be downloaded (${response.status}).`);
        return;
      }
      bytes = await response.arrayBuffer();
    } catch {
      await fail("The equipment photo could not be downloaded.");
      return;
    }
    if (bytes.byteLength === 0 || bytes.byteLength > ASSET_PHOTO_READ_MAX_BYTES) {
      await fail("Photos larger than 20 MB cannot be read automatically.");
      return;
    }
    const view = new Uint8Array(bytes);
    if (!hasSupportedPhotoSignature(view, job.contentType)) {
      await fail("That file does not look like a readable JPEG, PNG, or WebP image. Upload another photo or enter the details manually.");
      return;
    }

    const file: FileInput = {
      data: Buffer.from(view).toString("base64"),
      contentType: job.contentType,
      fileName: job.fileName,
    };
    const prompt = [
      `Asset categories: ${job.assetCategories.length ? job.assetCategories.map((name) => JSON.stringify(name)).join(", ") : "(none)"}`,
      "",
      "Inspect this equipment or label photo and extract manufacturer, model, matching asset category, and any serial numbers with uncertainty notes.",
    ].join("\n");

    const { provider, apiKey, model } = job.ai;
    const reader = { anthropic: readWithClaude, openai: readWithOpenAI, gemini: readWithGemini }[provider];
    const outcome = await reader(apiKey, model, file, prompt);
    if (!outcome.ok) {
      await fail(outcome.error);
      return;
    }
    const result: AssetPhotoExtraction = normalizeAssetPhotoRead(
      outcome.parsed as RawAssetPhotoRead,
      job.assetCategories,
    );
    await ctx.runMutation(internal.assetPhotoImport.finishRead, {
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
  const unreadable = {
    ok: false,
    error: "Gemini could not return structured equipment details. Try another photo or enter the details manually.",
  } as const;
  try {
    const schema = z.toJSONSchema(AssetPhotoReadSchema);
    delete schema.$schema;
    const response = await geminiRequest(apiKey, model, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [
        {
          role: "user",
          parts: [{ inlineData: { mimeType: file.contentType, data: file.data } }, { text: prompt }],
        },
      ],
      generationConfig: { maxOutputTokens: 4000, responseMimeType: "application/json", responseJsonSchema: schema },
    });
    const candidate = GeminiResponse.safeParse(response).data?.candidates[0];
    if (candidate?.finishReason === "MAX_TOKENS") {
      return { ok: false, error: "Gemini hit its output limit while reading this photo. Try a closer photo of the label." };
    }
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join("");
    const parsed = AssetPhotoReadSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    if (error instanceof SyntaxError) return unreadable;
    return { ok: false, error: "Could not reach Google Gemini. Try again, or enter the details manually." };
  }
}

async function readWithClaude(apiKey: string, model: string, file: FileInput, prompt: string): Promise<ReadOutcome> {
  const block: Anthropic.Beta.BetaContentBlockParam = {
    type: "image",
    source: { type: "base64", media_type: file.contentType, data: file.data },
  };
  const client = new Anthropic({ apiKey });
  const fallbacks = CLAUDE_FALLBACKS.test(model);
  try {
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 4000,
      ...(fallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: {
        ...(CLAUDE_EFFORT.test(model) ? { effort: "medium" as const } : {}),
        format: betaZodOutputFormat(AssetPhotoReadSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [block, { type: "text", text: prompt }] }],
    });
    if (response.stop_reason === "refusal") return { ok: false, error: "The equipment photo could not be read automatically." };
    if (response.stop_reason === "max_tokens") {
      return { ok: false, error: "Anthropic hit its output limit while reading this photo. Try a closer photo of the label." };
    }
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "The equipment photo could not be read automatically." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.NotFoundError) return { ok: false, error: `Anthropic does not offer the model "${model}".` };
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    if (error instanceof Anthropic.BadRequestError) {
      return { ok: false, error: "Anthropic could not read this photo with that model. Choose a vision-capable model or upload a JPEG, PNG, or WebP image." };
    }
    if (error instanceof Anthropic.APIError) {
      return { ok: false, error: `Anthropic returned an error (${error.status ?? "network"}). Try again.` };
    }
    return { ok: false, error: "Equipment photo reading failed. Try again, or enter the details manually." };
  }
}

async function readWithOpenAI(apiKey: string, model: string, file: FileInput, prompt: string): Promise<ReadOutcome> {
  const dataUrl = `data:${file.contentType};base64,${file.data}`;
  const client = new OpenAI({ apiKey });
  try {
    const response = await client.responses.parse({
      model,
      instructions: SYSTEM,
      max_output_tokens: 4000,
      input: [
        {
          role: "user",
          content: [
            { type: "input_image", image_url: dataUrl, detail: "high" },
            { type: "input_text", text: prompt },
          ],
        },
      ],
      text: { format: zodTextFormat(AssetPhotoReadSchema, "asset_photo") },
    });
    if (response.status === "incomplete") {
      return { ok: false, error: "OpenAI hit its output limit while reading this photo. Try a closer photo of the label." };
    }
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "The equipment photo could not be read automatically." };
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
      return { ok: false, error: "OpenAI could not read this photo with that model. Choose a vision-capable model or upload a JPEG, PNG, or WebP image." };
    }
    if (error instanceof OpenAI.APIError) {
      return { ok: false, error: `OpenAI returned an error (${error.status ?? "network"}). Try again.` };
    }
    return { ok: false, error: "Equipment photo reading failed. Try again, or enter the details manually." };
  }
}
