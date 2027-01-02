"use node";

import Anthropic from "@anthropic-ai/sdk";
import {
  GUS_CLARIFY_TOOL_NAME,
  GUS_MAX_HISTORY_TURNS,
  GUS_MAX_MESSAGE_CHARS,
  GUS_MAX_PROPOSED_ACTIONS,
  GUS_MAX_TOOL_ROUNDS,
  extractGusRecords,
  gusToolByName,
  isGusWriteTool,
  summarizeGusToolCall,
  type GusProposedAction,
  type GusRecordCard,
  type GusToolDef,
  type GusTraceStep,
} from "@itam/shared";
import { v, type Infer } from "convex/values";
import OpenAI from "openai";
import { z } from "zod";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action } from "./_generated/server";
import type { AiCall } from "./lib/aiConfig";
import { itamError } from "./lib/errors";
import { GeminiError, geminiRequest } from "./lib/gemini";

const traceStepValidator = v.object({
  id: v.string(),
  tool: v.string(),
  label: v.string(),
  detail: v.string(),
  kind: v.union(v.literal("read"), v.literal("propose"), v.literal("clarify")),
  status: v.union(v.literal("ok"), v.literal("error")),
});

const answerValidator = v.object({
  kind: v.union(v.literal("results"), v.literal("chat"), v.literal("clarify"), v.literal("proposal")),
  reply: v.string(),
  clarificationReason: v.string(),
  plan: v.string(),
  suggestions: v.array(v.string()),
  steps: v.array(traceStepValidator),
  actionPlanId: v.optional(v.id("gusActionPlans")),
  actionPlanJson: v.optional(v.string()),
  heading: v.string(),
  filters: v.string(),
  notes: v.array(v.string()),
  count: v.number(),
  groups: v.array(v.object({ label: v.string(), count: v.number() })),
  rows: v.array(
    v.object({
      id: v.string(),
      kind: v.union(
        v.literal("asset"),
        v.literal("stock"),
        v.literal("license"),
        v.literal("project"),
        v.literal("contract"),
      ),
      title: v.string(),
      detail: v.string(),
      date: v.string(),
      cost: v.string(),
    }),
  ),
});

type HistoryMsg = { role: "user" | "assistant"; text: string };

type StagedRef = {
  tool: string;
  assetId?: string;
  assetTag?: string;
  projectId?: string;
  projectName?: string;
};

type ClarificationCapture = {
  question: string;
  reason: string;
  options: string[];
};

type ToolRunner = (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

type LoopResult = {
  reply: string;
  usage: { input: number; output: number } | null;
};

type GusImageInput = {
  base64: string;
  contentType: "image/jpeg" | "image/png" | "image/webp";
};

const MAX_GUS_IMAGE_B64 = 5_500_000; // ~4 MB binary photo

function buildSystemPrompt(opts: {
  companyName: string;
  userName: string;
  actionsEnabled: boolean;
  companyActionsEnabled: boolean;
  capabilities: readonly string[];
  writeCapabilities: readonly string[];
}) {
  const today = new Date().toISOString().slice(0, 10);
  const readCaps = opts.capabilities.length ? opts.capabilities.join(", ") : "permitted workspace records";
  const writeSection = opts.actionsEnabled
    ? `Approval-gated actions are ENABLED for this user (${opts.writeCapabilities.join(", ")}).
- Whenever the user asks to create, edit, assign, return, move stock, open/close a repair, manage project tasks, or update contracts/licenses, ALWAYS inspect the relevant records first with read tools, then call the matching write tool(s) to stage a preview.
- Write tools NEVER apply changes immediately — they stage a preview card with before/after diffs that the user must explicitly review and click "Approve & apply" on.
- Never claim a change has already been saved. Explain clearly what you staged for approval and ask them to review and approve it.
- You may stage multi-step changes in order (for example: return an asset first, then open a repair with markInRepair=true, or create an asset then assign it).
- Destructive actions (deleting or purging records, archiving records, changing admin roles, SSO, Entra, API keys, billing, or AI settings) are NOT available in GUS; politely tell the user to perform those on the appropriate Nidus page.`
    : opts.companyActionsEnabled
      ? `Actions are enabled for this company, but this user's role is read-only for the requested area. You can still look up records, answer questions, and explain what role permission is needed.`
      : `GUS actions are currently OFF for this company (read-only mode). You can answer complex multi-step questions across ${readCaps}. If the user asks you to edit or create something, look up the relevant record if helpful and let them know an admin can enable "Let GUS propose edits and actions (requires approval)" in Administration → AI, or they can open the record directly.`;

  return `You are GUS, the sharp, practical IT operations assistant built into Nidus for ${opts.companyName}.
Signed-in user: ${opts.userName}. Today (UTC): ${today}.

Core behavior:
1. Ground every factual claim in tool results. Never invent asset tags, serial numbers, people, locations, counts, dates, or costs.
2. Be smart and thorough with read tools:
   - Use multiple lookups when helpful (for example: check locations/categories, look up a person, inspect an asset's full details, or check both assets and stock if an item could be in either).
   - Search tools handle partial names, possessives ("Mary's"), and minor typos. If an exact product name isn't found (like "magic eraser"), try a sensible generic/brand term (like "mr clean" or "sponge") before saying nothing was found!
3. ASK FOR CLARIFICATION WHEN NEEDED:
   - Whenever a request is ambiguous, missing required details (such as asset tag, category, destination location, person, quantity, or whether to mark an asset in_repair), or matches multiple people/assets/locations/projects, DO NOT GUESS.
   - Look up the real candidates first, then call \`ask_clarification\` with a concise question and up to 6 short clickable \`options\` based on the actual records found.
   - Also call \`ask_clarification\` if a write tool reports \`needsClarification: true\`, passing the returned candidates as clickable options.
4. ${writeSection}
5. Style:
   - Keep replies concise, scannable, and friendly. Use clean Markdown (short intro sentence, concise bullet lists, **bold** labels for key facts).
   - Reserve inline code (\`like this\`) for exact asset tags, serial numbers, or SKU/model codes — don't wrap ordinary names or emails in backticks.
   - Matching records are also shown as clickable cards below your reply, so keep prose crisp without bloated repetition.
   - Do not repeat raw internal database IDs in prose unless needed to disambiguate.
   - Money inputs for write tools use minor units (cents): e.g. $1,299.50 -> 129950 with currency "USD". Always double-check dates are YYYY-MM-DD.`;
}

function toGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(schema)) {
    if (key === "additionalProperties" || key === "$schema") continue;
    if (key === "properties" && val && typeof val === "object" && !Array.isArray(val)) {
      const props: Record<string, unknown> = {};
      for (const [propKey, propVal] of Object.entries(val as Record<string, unknown>)) {
        props[propKey] =
          propVal && typeof propVal === "object" && !Array.isArray(propVal)
            ? toGeminiSchema(propVal as Record<string, unknown>)
            : propVal;
      }
      out.properties = props;
    } else if (key === "items" && val && typeof val === "object" && !Array.isArray(val)) {
      out.items = toGeminiSchema(val as Record<string, unknown>);
    } else {
      out[key] = val;
    }
  }
  return out;
}

async function runAnthropicLoop(
  ai: AiCall,
  system: string,
  tools: readonly GusToolDef[],
  history: readonly HistoryMsg[],
  question: string,
  image: GusImageInput | null,
  runTool: ToolRunner,
  shouldStop: () => boolean,
): Promise<LoopResult> {
  const client = new Anthropic({ apiKey: ai.apiKey, timeout: 60_000, maxRetries: 0 });
  const apiTools: Anthropic.Tool[] = tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
  }));
  const userContent: Anthropic.MessageParam["content"] = image
    ? [
        {
          type: "image",
          source: { type: "base64", media_type: image.contentType, data: image.base64 },
        },
        { type: "text", text: question },
      ]
    : question;
  const messages: Anthropic.MessageParam[] = [
    ...history.map((h) => ({ role: h.role, content: h.text })),
    { role: "user", content: userContent },
  ];

  let inputTokens = 0;
  let outputTokens = 0;

  for (let round = 0; round < GUS_MAX_TOOL_ROUNDS; round++) {
    const res = await client.messages.create({
      model: ai.model,
      max_tokens: 4096,
      system,
      tools: apiTools,
      messages,
    });
    inputTokens += res.usage.input_tokens;
    outputTokens += res.usage.output_tokens;

    const toolUses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const textBlocks = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text.trim())
      .filter(Boolean);

    if (toolUses.length === 0) {
      return { reply: textBlocks.join("\n\n"), usage: { input: inputTokens, output: outputTokens } };
    }

    messages.push({ role: "assistant", content: res.content });
    const toolResults: Anthropic.ToolResultBlockParam[] = [];
    for (const call of toolUses) {
      const inputObj =
        call.input && typeof call.input === "object" && !Array.isArray(call.input)
          ? (call.input as Record<string, unknown>)
          : {};
      const output = await runTool(call.name, inputObj);
      toolResults.push({
        type: "tool_result",
        tool_use_id: call.id,
        content: JSON.stringify(output),
      });
      if (shouldStop()) {
        return { reply: "", usage: { input: inputTokens, output: outputTokens } };
      }
    }
    messages.push({ role: "user", content: toolResults });
  }

  // Final wrap-up call without tools so the user always gets a coherent answer.
  const final = await client.messages.create({
    model: ai.model,
    max_tokens: 2048,
    system,
    messages: [
      ...messages,
      { role: "user", content: "Summarize what you found or staged clearly and concisely for the user." },
    ],
  });
  inputTokens += final.usage.input_tokens;
  outputTokens += final.usage.output_tokens;
  const reply = final.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text.trim())
    .filter(Boolean)
    .join("\n\n");
  return { reply, usage: { input: inputTokens, output: outputTokens } };
}

async function runOpenAILoop(
  ai: AiCall,
  system: string,
  tools: readonly GusToolDef[],
  history: readonly HistoryMsg[],
  question: string,
  image: GusImageInput | null,
  runTool: ToolRunner,
  shouldStop: () => boolean,
): Promise<LoopResult> {
  const client = new OpenAI({ apiKey: ai.apiKey, timeout: 60_000, maxRetries: 0 });
  const apiTools = tools.map((t) => ({
    type: "function" as const,
    name: t.name,
    description: t.description,
    parameters: t.inputSchema,
    strict: false,
  }));
  const userContent = image
    ? [
        { type: "input_image", image_url: `data:${image.contentType};base64,${image.base64}`, detail: "auto" },
        { type: "input_text", text: question },
      ]
    : question;
  const input: Array<Record<string, unknown>> = [
    ...history.map((h) => ({ role: h.role, content: h.text })),
    { role: "user", content: userContent },
  ];

  let inputTokens = 0;
  let outputTokens = 0;
  let sawUsage = false;

  for (let round = 0; round < GUS_MAX_TOOL_ROUNDS; round++) {
    const res = await client.responses.create({
      model: ai.model,
      instructions: system,
      tools: apiTools,
      input: input as unknown as OpenAI.Responses.ResponseInput,
      store: false,
      max_output_tokens: 4096,
    });
    if (res.usage) {
      sawUsage = true;
      inputTokens += res.usage.input_tokens;
      outputTokens += res.usage.output_tokens;
    }

    const calls = (res.output ?? []).filter(
      (item): item is OpenAI.Responses.ResponseFunctionToolCall => item.type === "function_call",
    );
    if (calls.length === 0) {
      return {
        reply: (res.output_text ?? "").trim(),
        usage: sawUsage ? { input: inputTokens, output: outputTokens } : null,
      };
    }

    for (const item of res.output ?? []) {
      input.push(item as unknown as Record<string, unknown>);
    }
    for (const call of calls) {
      let parsedArgs: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(call.arguments || "{}") as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          parsedArgs = parsed as Record<string, unknown>;
        }
      } catch {
        parsedArgs = {};
      }
      const output = await runTool(call.name, parsedArgs);
      input.push({
        type: "function_call_output",
        call_id: call.call_id,
        output: JSON.stringify(output),
      });
      if (shouldStop()) {
        return { reply: "", usage: sawUsage ? { input: inputTokens, output: outputTokens } : null };
      }
    }
  }

  const final = await client.responses.create({
    model: ai.model,
    instructions: system,
    input: [
      ...input,
      { role: "user", content: "Summarize what you found or staged clearly and concisely for the user." },
    ] as unknown as OpenAI.Responses.ResponseInput,
    store: false,
    max_output_tokens: 2048,
  });
  if (final.usage) {
    sawUsage = true;
    inputTokens += final.usage.input_tokens;
    outputTokens += final.usage.output_tokens;
  }
  return {
    reply: (final.output_text ?? "").trim(),
    usage: sawUsage ? { input: inputTokens, output: outputTokens } : null,
  };
}

const GeminiTurnResponse = z.object({
  candidates: z.array(
    z.object({
      finishReason: z.string().optional(),
      content: z
        .object({
          role: z.string().optional(),
          parts: z.array(z.record(z.string(), z.unknown())),
        })
        .optional(),
    }),
  ),
  usageMetadata: z.object({ promptTokenCount: z.number(), totalTokenCount: z.number() }).optional(),
});

async function runGeminiLoop(
  ai: AiCall,
  system: string,
  tools: readonly GusToolDef[],
  history: readonly HistoryMsg[],
  question: string,
  image: GusImageInput | null,
  runTool: ToolRunner,
  shouldStop: () => boolean,
): Promise<LoopResult> {
  const functionDeclarations = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: toGeminiSchema(t.inputSchema),
  }));

  const userParts: Array<Record<string, unknown>> = image
    ? [{ inlineData: { mimeType: image.contentType, data: image.base64 } }, { text: question }]
    : [{ text: question }];
  const contents: Array<Record<string, unknown>> = [
    ...history.map((h) => ({
      role: h.role === "assistant" ? "model" : "user",
      parts: [{ text: h.text }],
    })),
    { role: "user", parts: userParts },
  ];

  let inputTokens = 0;
  let outputTokens = 0;
  let sawUsage = false;

  for (let round = 0; round < GUS_MAX_TOOL_ROUNDS; round++) {
    const raw = await geminiRequest(ai.apiKey, ai.model, {
      systemInstruction: { parts: [{ text: system }] },
      contents,
      tools: [{ functionDeclarations }],
      generationConfig: { maxOutputTokens: 4096 },
    });
    const parsed = GeminiTurnResponse.parse(raw);
    if (parsed.usageMetadata) {
      sawUsage = true;
      inputTokens += parsed.usageMetadata.promptTokenCount;
      outputTokens += Math.max(0, parsed.usageMetadata.totalTokenCount - parsed.usageMetadata.promptTokenCount);
    }
    const candidate = parsed.candidates[0];
    const parts = candidate?.content?.parts ?? [];
    const functionCalls = parts.filter((part) => part.functionCall && typeof part.functionCall === "object");

    if (functionCalls.length === 0) {
      const reply = parts
        .filter((part) => !part.thought && typeof part.text === "string")
        .map((part) => String(part.text).trim())
        .filter(Boolean)
        .join("\n\n");
      return { reply, usage: sawUsage ? { input: inputTokens, output: outputTokens } : null };
    }

    // Preserve exact model content parts (including thoughtSignature for Gemini thinking models).
    contents.push({ role: "model", parts });
    const responseParts: Array<Record<string, unknown>> = [];
    for (const part of functionCalls) {
      const fc = part.functionCall as { name?: string; args?: Record<string, unknown> };
      const name = typeof fc.name === "string" ? fc.name : "";
      const fcArgs = fc.args && typeof fc.args === "object" && !Array.isArray(fc.args) ? fc.args : {};
      const output = await runTool(name, fcArgs);
      responseParts.push({
        functionResponse: {
          name,
          response: { result: output },
        },
      });
      if (shouldStop()) {
        return { reply: "", usage: sawUsage ? { input: inputTokens, output: outputTokens } : null };
      }
    }
    contents.push({ role: "user", parts: responseParts });
  }

  const rawFinal = await geminiRequest(ai.apiKey, ai.model, {
    systemInstruction: { parts: [{ text: system }] },
    contents: [
      ...contents,
      { role: "user", parts: [{ text: "Summarize what you found or staged clearly and concisely for the user." }] },
    ],
    generationConfig: { maxOutputTokens: 2048 },
  });
  const final = GeminiTurnResponse.parse(rawFinal);
  if (final.usageMetadata) {
    sawUsage = true;
    inputTokens += final.usageMetadata.promptTokenCount;
    outputTokens += Math.max(0, final.usageMetadata.totalTokenCount - final.usageMetadata.promptTokenCount);
  }
  const reply = (final.candidates[0]?.content?.parts ?? [])
    .filter((part) => !part.thought && typeof part.text === "string")
    .map((part) => String(part.text).trim())
    .filter(Boolean)
    .join("\n\n");
  return { reply, usage: sawUsage ? { input: inputTokens, output: outputTokens } : null };
}

function normalizeHistory(
  rawHistory:
    | ReadonlyArray<{
        role?: "user" | "assistant";
        text?: string;
        question?: string;
        plan?: string;
      }>
    | undefined,
): HistoryMsg[] {
  const out: HistoryMsg[] = [];
  for (const item of (rawHistory ?? []).slice(-GUS_MAX_HISTORY_TURNS)) {
    if (item.role && typeof item.text === "string") {
      const cleaned = item.text.trim().slice(0, GUS_MAX_MESSAGE_CHARS);
      if (cleaned) out.push({ role: item.role, text: cleaned });
      continue;
    }
    // Backward compatibility with legacy { question, plan } turns from older clients.
    if (typeof item.question === "string" && item.question.trim()) {
      out.push({ role: "user", text: item.question.trim().slice(0, GUS_MAX_MESSAGE_CHARS) });
      if (typeof item.plan === "string" && item.plan.trim()) {
        out.push({ role: "assistant", text: item.plan.trim().slice(0, 600) });
      }
    }
  }
  return out.slice(-GUS_MAX_HISTORY_TURNS);
}

export const ask = action({
  args: {
    question: v.string(),
    version: v.number(),
    imageBase64: v.optional(v.string()),
    imageContentType: v.optional(v.union(v.literal("image/jpeg"), v.literal("image/png"), v.literal("image/webp"))),
    history: v.optional(
      v.array(
        v.object({
          role: v.optional(v.union(v.literal("user"), v.literal("assistant"))),
          text: v.optional(v.string()),
          question: v.optional(v.string()),
          plan: v.optional(v.string()),
        }),
      ),
    ),
  },
  returns: answerValidator,
  handler: async (ctx, { question, version, history, imageBase64, imageContentType }): Promise<Infer<typeof answerValidator>> => {
    question = question.trim();
    if (!question || question.length > GUS_MAX_MESSAGE_CHARS) {
      throw itamError("BAD_REQUEST", `Ask a question of up to ${GUS_MAX_MESSAGE_CHARS} characters.`);
    }
    let image: GusImageInput | null = null;
    if (imageBase64) {
      if (!imageContentType) {
        throw itamError("BAD_REQUEST", "Provide imageContentType (JPEG, PNG, or WebP) with an attached photo.");
      }
      const cleaned = imageBase64.replace(/\s+/g, "");
      if (cleaned.length > MAX_GUS_IMAGE_B64 || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
        throw itamError("BAD_REQUEST", "Attached photo must be a valid JPEG, PNG, or WebP under 4 MB.");
      }
      image = { base64: cleaned, contentType: imageContentType };
    }

    const session = await ctx.runMutation(internal.askData.begin, { version });
    const binding = { tenantId: session.tenantId, userId: session.userId, version };
    const ai: AiCall = { provider: session.provider, model: session.model, apiKey: session.apiKey };

    const tools: GusToolDef[] = session.availableTools
      .map((name) => gusToolByName(name))
      .filter((t): t is GusToolDef => Boolean(t));

    const system = buildSystemPrompt({
      companyName: session.companyName,
      userName: session.userName,
      actionsEnabled: session.actionsEnabled,
      companyActionsEnabled: session.companyActionsEnabled,
      capabilities: session.capabilities,
      writeCapabilities: session.writeCapabilities,
    });

    const safeHistory = normalizeHistory(history);
    const steps: GusTraceStep[] = [];
    const seenRecords = new Map<string, GusRecordCard>();
    const pendingProposals: GusProposedAction[] = [];
    const stagedRefs: StagedRef[] = [];
    let clarification: ClarificationCapture | null = null;
    let stepSeq = 0;

    const runTool: ToolRunner = async (name, args) => {
      const id = `step-${++stepSeq}`;
      if (name === GUS_CLARIFY_TOOL_NAME) {
        const qText = typeof args.question === "string" && args.question.trim() ? args.question.trim().slice(0, 500) : "Could you clarify what you'd like me to do?";
        const reason = typeof args.reason === "string" ? args.reason.trim().slice(0, 300) : "";
        const options = Array.isArray(args.options)
          ? [...new Set(args.options.filter((o): o is string => typeof o === "string" && o.trim().length > 0).map((o) => o.trim().slice(0, 120)))].slice(0, 6)
          : [];
        clarification = { question: qText, reason, options };
        steps.push(summarizeGusToolCall(id, name, { question: qText }, { ok: true }));
        return { awaitingUserClarification: true };
      }

      if (!(session.availableTools as readonly string[]).includes(name)) {
        const error = isGusWriteTool(name)
          ? session.companyActionsEnabled
            ? "Your role does not have permission for that action."
            : "GUS actions are turned off for this company. An admin can enable them in Administration → AI."
          : `Tool "${name}" is not available for your role or enabled modules.`;
        steps.push(summarizeGusToolCall(id, name, args, { ok: false, error }));
        return { ok: false, error };
      }

      if (isGusWriteTool(name)) {
        if (pendingProposals.length >= GUS_MAX_PROPOSED_ACTIONS) {
          const error = `Reached the limit of ${GUS_MAX_PROPOSED_ACTIONS} staged actions in one proposal.`;
          steps.push(summarizeGusToolCall(id, name, args, { ok: false, error }));
          return { ok: false, error };
        }
        const actionId = `act-${pendingProposals.length + 1}`;
        const preview = await ctx.runQuery(internal.gusTools.previewWrite, {
          ...binding,
          actionId,
          tool: name,
          args,
          staged: stagedRefs,
        });
        if (!preview.ok) {
          steps.push(summarizeGusToolCall(id, name, args, { ok: false, error: preview.error }));
          return {
            ok: false,
            needsClarification: preview.needsClarification,
            error: preview.error,
            ...(preview.candidates?.length ? { candidates: preview.candidates } : {}),
          };
        }
        pendingProposals.push(preview.proposal);
        stagedRefs.push(preview.stagedRef);
        steps.push(summarizeGusToolCall(id, name, args, { ok: true, proposal: preview.proposal }));
        return {
          ok: true,
          stagedForApproval: true,
          actionId: preview.proposal.id,
          title: preview.proposal.title,
          summary: preview.proposal.summary,
          changes: preview.proposal.changes,
          warnings: preview.proposal.warnings,
          note: "Staged for user approval — NOT applied yet. Ask the user to review and approve.",
        };
      }

      // Read tool
      try {
        const data = (await ctx.runQuery(internal.gusTools.runRead, {
          ...binding,
          tool: name,
          args,
        })) as Record<string, unknown>;
        steps.push(summarizeGusToolCall(id, name, args, { ok: true, data }));
        for (const rec of extractGusRecords(name, data)) {
          const key = `${rec.kind}:${rec.id}`;
          if (!seenRecords.has(key) && seenRecords.size < 50) {
            seenRecords.set(key, rec);
          }
        }
        return { ok: true, data };
      } catch (caught) {
        const error =
          caught && typeof caught === "object" && "data" in caught && typeof (caught as { data?: { message?: string } }).data?.message === "string"
            ? (caught as { data: { message: string } }).data.message
            : caught instanceof Error
              ? caught.message
              : "Lookup failed.";
        steps.push(summarizeGusToolCall(id, name, args, { ok: false, error }));
        return { ok: false, error };
      }
    };

    const runner = {
      anthropic: runAnthropicLoop,
      openai: runOpenAILoop,
      gemini: runGeminiLoop,
    }[ai.provider];

    const loopResult = await runner(ai, system, tools, safeHistory, question, image, runTool, () => clarification !== null).catch((err) => {
      if (err instanceof GeminiError) throw itamError("BAD_REQUEST", err.message);
      throw itamError(
        "BAD_REQUEST",
        "The AI provider could not respond to your message. Try again or ask an admin to test the saved setup.",
      );
    });

    if (loopResult.usage) {
      await ctx.runMutation(internal.askData.meter, { ...binding, ...loopResult.usage });
    }

    const rows = [...seenRecords.values()];

    // 1) Clarification requested by GUS
    if (clarification !== null) {
      const c: ClarificationCapture = clarification;
      return {
        kind: "clarify",
        reply: c.question,
        clarificationReason: c.reason,
        plan: "",
        suggestions: c.options,
        steps,
        heading: rows.length > 0 ? (rows.length === 1 ? "Related record" : "Related records") : "",
        filters: "",
        notes: [],
        count: rows.length,
        groups: [],
        rows,
      };
    }

    // 2) One or more approval-gated actions staged!
    if (pendingProposals.length > 0) {
      const planSummary =
        pendingProposals.length === 1
          ? pendingProposals[0]!.summary
          : `${pendingProposals.length} proposed changes: ${pendingProposals.map((p) => p.title).join("; ")}`;
      const created = await ctx.runMutation(internal.gusTools.createPlan, {
        ...binding,
        summary: planSummary,
        actionsJson: JSON.stringify(pendingProposals),
      });
      const reply =
        loopResult.reply ||
        `I drafted ${pendingProposals.length === 1 ? "this change" : `${pendingProposals.length} changes`} for your review below. Nothing has been saved yet — review the details and click Approve & apply when ready.`;
      return {
        kind: "proposal",
        reply,
        clarificationReason: "",
        plan: "",
        suggestions: [],
        steps,
        actionPlanId: created.planId as Id<"gusActionPlans">,
        actionPlanJson: JSON.stringify(created.plan),
        heading: rows.length > 0 ? (rows.length === 1 ? "Checked record" : "Checked records") : "",
        filters: "",
        notes: [],
        count: rows.length,
        groups: [],
        rows,
      };
    }

    // 3) Conversational or tool-backed Q&A answer
    const reply = loopResult.reply || "I checked your records but didn't have a clear answer — could you rephrase or narrow it down?";
    const kind = rows.length > 0 ? "results" : "chat";
    return {
      kind,
      reply,
      clarificationReason: "",
      plan: "",
      suggestions: [],
      steps,
      heading: rows.length > 0 ? (rows.length === 1 ? "Matching record" : "Matching records") : "",
      filters: "",
      notes: [],
      count: rows.length,
      groups: [],
      rows,
    };
  },
});
