"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  HYGIENE_SEVERITIES,
  normalizeFleetHygieneResult,
  sanitizeHygieneSnapshotForAi,
  type HygieneSnapshot,
  type RawFleetHygieneAi,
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

const HygieneAiSchema = z.object({
  overview: z.string(),
  priorities: z.array(
    z.object({
      severity: z.enum(HYGIENE_SEVERITIES),
      title: z.string(),
      rationale: z.string(),
      findingIds: z.array(z.string()),
      recommendedAction: z.string(),
    }),
  ),
  vendorNormalizations: z.array(
    z.object({
      canonicalName: z.string(),
      variants: z.array(z.string()),
      rationale: z.string(),
    }),
  ),
  caveats: z.array(z.string()),
});

type Parsed = z.infer<typeof HygieneAiSchema>;
type Outcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

const SYSTEM = `You are an IT Asset Management operations auditor analyzing an anonymized fleet hygiene snapshot.

Rules:
1. Reference ONLY exact \`findingIds\` and \`unlinkedVendorVariants\` rawName strings from the snapshot JSON. Never invent IDs, asset tags, or counts.
2. Prioritize remediation steps that carry the highest security, audit/SOC 2, or financial accuracy risk first (ghost assets, MDM-vs-custody mismatches, duplicate serials).
3. Group similar raw vendor name variants (e.g. "Dell Inc.", "DELL", "Dell Tech") into clean \`vendorNormalizations\` proposals.
4. Keep every \`recommendedAction\` as a human-verified IT step (such as launching a self-audit campaign, verifying custody, or normalizing vendors). Never claim automatic changes occurred.`;

export const run = internalAction({
  args: { runId: v.id("fleetHygieneRuns") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.fleetHygiene.finishRun, { runId: args.runId, error });
    const job = await ctx.runQuery(internal.fleetHygiene.loadForRun, { runId: args.runId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "AI fleet hygiene review is turned off.");
      return;
    }
    if (!job.snapshotJson) {
      await fail("Fleet hygiene snapshot could not be loaded.");
      return;
    }

    let snapshot: HygieneSnapshot;
    try {
      snapshot = JSON.parse(job.snapshotJson) as HygieneSnapshot;
    } catch {
      await fail("Fleet hygiene snapshot could not be parsed.");
      return;
    }

    const sanitized = sanitizeHygieneSnapshotForAi(snapshot);
    const prompt = `Review this anonymized IT fleet hygiene snapshot, rank top remediation priorities, and group fragmented vendor names:\n\n${JSON.stringify(sanitized)}`;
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

    const normalized = normalizeFleetHygieneResult(outcome.parsed as RawFleetHygieneAi, snapshot);
    await ctx.runMutation(internal.fleetHygiene.finishRun, {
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
  const unreadable = { ok: false, error: "Gemini could not return a complete fleet hygiene summary." } as const;
  try {
    const schema = z.toJSONSchema(HygieneAiSchema);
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
    const parsed = HygieneAiSchema.safeParse(JSON.parse(text));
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
        format: betaZodOutputFormat(HygieneAiSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    });
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "Anthropic could not return a structured fleet hygiene summary." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    return { ok: false, error: "Anthropic fleet hygiene review failed. Deterministic findings are preserved." };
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
      text: { format: zodTextFormat(HygieneAiSchema, "fleet_hygiene_review") },
    });
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "OpenAI could not return a structured fleet hygiene summary." };
  } catch (error) {
    if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
      return { ok: false, error: "OpenAI rejected your company's API key." };
    }
    if (error instanceof OpenAI.RateLimitError) {
      return { ok: false, error: "OpenAI is rate limiting this key. Try again in a minute." };
    }
    return { ok: false, error: "OpenAI fleet hygiene review failed. Deterministic findings are preserved." };
  }
}
