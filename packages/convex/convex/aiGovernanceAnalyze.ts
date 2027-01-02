"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { normalizeAiGovernanceAnalysis, type RawAiGovernanceAi } from "@itam/shared";
import { v } from "convex/values";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { GeminiError, geminiRequest } from "./lib/gemini";

const CLAUDE_EFFORT = /^claude-(fable|mythos|opus|sonnet|haiku)-5|^claude-opus-4-[5-8]|^claude-sonnet-4-6/;
const CLAUDE_FALLBACKS = /^claude-(fable-5-[12]|opus-5|sonnet-5-5)/;

const GovernanceSchema = z.object({
  overview: z.string(),
  items: z.array(
    z.object({
      toolId: z.string(),
      plainEnglishRisk: z.string(),
      recommendedAction: z.string(),
      overlapNote: z.string().nullable(),
    }),
  ),
  caveats: z.array(z.string()),
});

type Parsed = z.infer<typeof GovernanceSchema>;
type Outcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

const SYSTEM = `You are an IT security and AI governance analyst reviewing a company's registered AI tools and Microsoft Entra OAuth permission grants.

Rules:
1. Reference ONLY exact \`toolId\` values from the provided JSON array. Never invent tools, scopes, or user counts.
2. Explain OAuth scopes and missing compliance controls (unverified DPA, unverified zero-retention, tenant-wide consent, broad Mail/Files/Directory scopes) in plain, practical English for an IT admin.
3. Highlight clear functional overlaps (e.g., multiple unapproved meeting bots or duplicate LLM subscriptions alongside an already-approved AI assistant) in \`overlapNote\`, or null if none.
4. Every \`recommendedAction\` must be a concrete human governance step (e.g. request vendor DPA, restrict OAuth consent, consolidate onto an approved tool). Never claim automatic revocation happened.
5. Keep responses concise and factual.`;

export const run = internalAction({
  args: { runId: v.id("aiGovernanceRuns") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.aiGovernance.finishRun, { runId: args.runId, error });
    const job = await ctx.runQuery(internal.aiGovernance.loadForRun, { runId: args.runId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "AI governance analysis is turned off.");
      return;
    }
    if (!job.snapshotJson) {
      await fail("Could not load AI governance snapshot.");
      return;
    }

    let tools: Array<{ toolId: string }>;
    try {
      tools = JSON.parse(job.snapshotJson) as Array<{ toolId: string }>;
    } catch {
      await fail("Could not parse AI governance snapshot.");
      return;
    }

    const prompt = `Review these registered AI tools for OAuth permission risk, missing DPA/retention verification, and overlap with approved tools:\n\n${job.snapshotJson}`;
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

    const validIds = new Set(tools.map((t) => t.toolId));
    const normalized = normalizeAiGovernanceAnalysis(outcome.parsed as RawAiGovernanceAi, validIds);
    await ctx.runMutation(internal.aiGovernance.finishRun, {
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
  const unreadable = { ok: false, error: "Gemini could not return a complete AI governance summary." } as const;
  try {
    const schema = z.toJSONSchema(GovernanceSchema);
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
    const parsed = GovernanceSchema.safeParse(JSON.parse(text));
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
        format: betaZodOutputFormat(GovernanceSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    });
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "Anthropic could not return a structured AI governance review." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    return { ok: false, error: "Anthropic AI governance review failed. Try again." };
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
      text: { format: zodTextFormat(GovernanceSchema, "ai_governance_review") },
    });
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "OpenAI could not return a structured AI governance review." };
  } catch (error) {
    if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
      return { ok: false, error: "OpenAI rejected your company's API key." };
    }
    if (error instanceof OpenAI.RateLimitError) {
      return { ok: false, error: "OpenAI is rate limiting this key. Try again in a minute." };
    }
    return { ok: false, error: "OpenAI AI governance review failed. Try again." };
  }
}
