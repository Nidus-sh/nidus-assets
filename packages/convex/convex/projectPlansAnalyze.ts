"use node";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  normalizeProjectPlanAiDraft,
  type ProjectPlanDraft,
  type ProjectPlanSnapshot,
  type RawProjectPlanDraft,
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

const PhaseSchema = z.object({
  title: z.string(),
  startDay: z.string().nullable(),
  endDay: z.string().nullable(),
  dateAssumption: z.string(),
});

const TaskSchema = z.object({
  title: z.string(),
  notes: z.string(),
  phase: z.string().nullable(),
  dueDay: z.string().nullable(),
  dateAssumption: z.string(),
});

const EquipmentSchema = z.object({
  name: z.string(),
  kind: z.enum(["asset", "stock", "other"]),
  stockItemId: z.string().nullable(),
  categoryId: z.string().nullable(),
  quantity: z.number(),
  unitCostMinor: z.number().nullable(),
  currency: z.string().nullable(),
  costBasis: z.enum([
    "recorded_stock",
    "recorded_category",
    "recorded_asset_avg",
    "estimate",
    "unknown",
  ]),
  quantityAssumption: z.string(),
  costAssumption: z.string(),
});

const ProjectPlanSchema = z.object({
  summary: z.string(),
  startDay: z.string().nullable(),
  dueDay: z.string().nullable(),
  timelineAssumption: z.string(),
  phases: z.array(PhaseSchema),
  tasks: z.array(TaskSchema),
  equipment: z.array(EquipmentSchema),
  assumptions: z.array(z.string()),
  risks: z.array(z.string()),
});

type Parsed = z.infer<typeof ProjectPlanSchema>;
type AnalyzeOutcome = { ok: true; parsed: Parsed } | { ok: false; error: string };

const SYSTEM = `You assist IT project owners in drafting structured IT project plans for rollouts, office moves, hardware refreshes, and related infrastructure work.

Strict grounding and safety rules:
1. Use accessible stock and recorded prices from \`snapshot.stockItems\` and \`snapshot.categories\` wherever they match the equipment needed:
   - Reference ONLY \`stockItemId\` values present verbatim in \`snapshot.stockItems\` and \`categoryId\` values present verbatim in \`snapshot.categories\`. Never invent catalog IDs.
   - When matching a stock item in \`snapshot.stockItems\`, set \`kind: "stock"\` and \`stockItemId\`. If that item has a non-null \`unitCostMinor\` and \`currency\`, use those exact values with \`costBasis: "recorded_stock"\`.
   - When matching an asset category in \`snapshot.categories\`, set \`kind: "asset"\` and \`categoryId\`. If \`replacementCostMinor\` is present, use it with \`costBasis: "recorded_category"\`; otherwise if \`recordedAssetAvgCostMinor\` is present, use it with \`costBasis: "recorded_asset_avg"\`.
   - Whenever no recorded price exists for an item (or the item is a vendor service, cabling, shipping, or unmatched hardware):
     - Either provide a clearly labeled ballpark unit price in minor units (e.g. cents) with an ISO 3-letter currency and \`costBasis: "estimate"\`, OR set \`unitCostMinor: null\`, \`currency: null\`, and \`costBasis: "unknown"\` when pricing depends on a site survey or vendor quote.
     - NEVER present an estimate as a recorded price, and NEVER convert between currencies.
2. Show the assumptions behind EVERY quantity and EVERY date:
   - \`timelineAssumption\` must explain how the overall start/due dates and duration were derived.
   - Every phase must include \`dateAssumption\` (YYYY-MM-DD dates only or null).
   - Every task must include \`dateAssumption\`.
   - Every equipment item must include both \`quantityAssumption\` (e.g., headcount, spare buffer, ratio per desk/user) and \`costAssumption\` (whether recorded in Nidus, estimated, or awaiting quote).
3. Checklist quality & zero auto-side-effects:
   - Produce practical, actionable IT tasks covering planning, procurement/staging, deployment/cutover, and verification/decommissioning.
   - Avoid duplicating titles already listed in \`snapshot.project.existingTaskTitles\`.
   - NEVER include staff names, user assignments, automatic equipment reservations, or notification actions — the project owner reviews, edits, or discards the draft before confirming task creation.`;

/** Drafts a structured IT project plan using the company's configured AI provider. */
export const run = internalAction({
  args: { draftId: v.id("projectPlanDrafts") },
  handler: async (ctx, args) => {
    const fail = (error: string) =>
      ctx.runMutation(internal.projectPlans.finishRun, { draftId: args.draftId, error });

    const job = await ctx.runQuery(internal.projectPlans.loadForRun, { draftId: args.draftId });
    if (!job) return;
    if (!job.ai) {
      await fail(job.aiDisabledReason ?? "AI project planning is not set up.");
      return;
    }
    if (!job.snapshotJson) {
      await fail("The project planning snapshot could not be loaded.");
      return;
    }

    let snapshot: ProjectPlanSnapshot;
    try {
      snapshot = JSON.parse(job.snapshotJson) as ProjectPlanSnapshot;
    } catch {
      await fail("The project planning snapshot could not be read.");
      return;
    }

    const prompt = `Draft a practical IT project plan (summary, timeline phases, unassigned checklist tasks, equipment list grounded in accessible stock/categories, explicit assumptions, and risks) for this project brief.\n\n${job.snapshotJson}`;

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

    const normalized: ProjectPlanDraft = normalizeProjectPlanAiDraft(
      outcome.parsed as RawProjectPlanDraft,
      snapshot,
    );
    await ctx.runMutation(internal.projectPlans.finishRun, {
      draftId: args.draftId,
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
    error: "Gemini could not return a structured project plan. Your manual draft and notes are unchanged.",
  } as const;
  try {
    const schema = z.toJSONSchema(ProjectPlanSchema);
    delete schema.$schema;
    const response = await geminiRequest(apiKey, model, {
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 12000, responseMimeType: "application/json", responseJsonSchema: schema },
    });
    const candidate = GeminiResponse.safeParse(response).data?.candidates[0];
    if (candidate?.finishReason === "MAX_TOKENS") {
      return {
        ok: false,
        error: "Gemini hit its output limit while drafting the project plan. Your manual draft is unchanged.",
      };
    }
    if (candidate?.finishReason !== "STOP" || !candidate.content) return unreadable;
    const text = candidate.content.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join("");
    const parsed = ProjectPlanSchema.safeParse(JSON.parse(text));
    return parsed.success ? { ok: true, parsed: parsed.data } : unreadable;
  } catch (error) {
    if (error instanceof GeminiError) return { ok: false, error: error.message };
    if (error instanceof SyntaxError) return unreadable;
    return {
      ok: false,
      error: "Could not reach Google Gemini. Your manual draft and notes are unchanged.",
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
        format: betaZodOutputFormat(ProjectPlanSchema),
      },
      system: SYSTEM,
      messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
    });
    if (response.stop_reason === "refusal") {
      return { ok: false, error: "Anthropic could not draft this project plan. Your manual draft is unchanged." };
    }
    if (response.stop_reason === "max_tokens") {
      return { ok: false, error: "Project plan drafting was cut off before finishing. Try again." };
    }
    return response.parsed_output
      ? { ok: true, parsed: response.parsed_output }
      : { ok: false, error: "Anthropic could not return a structured project plan." };
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic rejected your company's API key." };
    }
    if (error instanceof Anthropic.NotFoundError) return { ok: false, error: `Anthropic does not offer the model "${model}".` };
    if (error instanceof Anthropic.RateLimitError) {
      return { ok: false, error: "Anthropic is rate limiting this key. Try again in a minute." };
    }
    if (error instanceof Anthropic.BadRequestError) {
      return { ok: false, error: "Anthropic could not draft a project plan with that model." };
    }
    if (error instanceof Anthropic.APIError) {
      return {
        ok: false,
        error: `Anthropic returned an error (${error.status ?? "network"}). Your manual draft is unchanged.`,
      };
    }
    return {
      ok: false,
      error: "AI project planning failed. Your manual draft and notes are unchanged.",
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
      text: { format: zodTextFormat(ProjectPlanSchema, "project_plan_draft") },
    });
    if (response.status === "incomplete") {
      return { ok: false, error: "Project plan drafting was cut off before finishing. Try again." };
    }
    return response.output_parsed
      ? { ok: true, parsed: response.output_parsed }
      : { ok: false, error: "OpenAI could not return a structured project plan." };
  } catch (error) {
    if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) {
      return { ok: false, error: "OpenAI rejected your company's API key." };
    }
    if (error instanceof OpenAI.NotFoundError) return { ok: false, error: `OpenAI does not offer the model "${model}" to this key.` };
    if (error instanceof OpenAI.RateLimitError) {
      return { ok: false, error: "OpenAI is rate limiting this key, or it is out of credit. Try again later." };
    }
    if (error instanceof OpenAI.BadRequestError) {
      return { ok: false, error: "OpenAI could not draft a project plan with that model." };
    }
    if (error instanceof OpenAI.APIError) {
      return {
        ok: false,
        error: `OpenAI returned an error (${error.status ?? "network"}). Your manual draft is unchanged.`,
      };
    }
    return {
      ok: false,
      error: "AI project planning failed. Your manual draft and notes are unchanged.",
    };
  }
}
