/// <reference types="vite/client" />
import type { GusPlanSummary } from "@itam/shared";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api } from "./_generated/api";
import { matchAskField, normalizeAskText } from "./lib/askMatch";

const GEMINI_CONFIG = {
  provider: "gemini",
  model: null,
  invoiceReading: false,
  askNidus: true,
  askNidusActions: false,
  apiKey: "test-company-key-12345",
} as const;

const question = "Which laptops do we have?";
type Client = Awaited<ReturnType<typeof bootTwoCompanies>>["admin"];

async function setup(admin: Client, overrides: { askNidusActions?: boolean; provider?: "gemini" | "anthropic" | "openai" } = {}) {
  await admin.mutation(api.ai.save, {
    ...GEMINI_CONFIG,
    provider: overrides.provider ?? "gemini",
    askNidusActions: overrides.askNidusActions ?? false,
  });
  return { question, version: (await admin.query(api.askData.status, {})).version };
}

function geminiText(text: string, prompt = 15, total = 34) {
  return Response.json({
    candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: prompt, totalTokenCount: total },
  });
}

function geminiToolCalls(calls: Array<{ name: string; args: Record<string, unknown> }>, prompt = 20, total = 35) {
  return Response.json({
    candidates: [
      {
        finishReason: "STOP",
        content: {
          role: "model",
          parts: calls.map((c) => ({ functionCall: { name: c.name, args: c.args } })),
        },
      },
    ],
    usageMetadata: { promptTokenCount: prompt, totalTokenCount: total },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Smart GUS + approval-gated actions", () => {
  test("GUS and GUS actions use separate opt-in toggles and fail closed on stale setup, removal, and other companies", async () => {
    const { admin, other, tech, viewer } = await bootTwoCompanies(["inventory", "projects"]);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected"));

    await admin.mutation(api.ai.save, { ...GEMINI_CONFIG, invoiceReading: true, askNidus: false, askNidusActions: true });
    // Turning askNidus off forces askNidusActions off too.
    expect(await admin.query(api.ai.settings, {})).toMatchObject({ askNidus: false, askNidusActions: false });
    await expect(admin.action(api.ask.ask, { question, version: 0 })).rejects.toThrow(/enable GUS/);
    await expect(tech.mutation(api.ai.save, GEMINI_CONFIG)).rejects.toThrow();

    // Turning askNidus on without askNidusActions keeps actionsEnabled false.
    const args = await setup(admin, { askNidusActions: false });
    expect(await admin.query(api.askData.status, {})).toMatchObject({
      enabled: true,
      actionsEnabled: false,
      companyActionsEnabled: false,
    });
    expect(await admin.query(api.invoiceImport.enabled, {})).toBe(false);
    await expect(other.action(api.ask.ask, args)).rejects.toThrow();
    await expect(admin.action(api.ask.ask, { ...args, version: 0 })).rejects.toThrow(/changed/);
    await expect(admin.action(api.ask.ask, { ...args, question: "x".repeat(1201) })).rejects.toThrow(/1200/);

    // Enabling askNidusActions enables actions for admin/tech, while viewer stays read-only!
    await setup(admin, { askNidusActions: true });
    expect(await admin.query(api.askData.status, {})).toMatchObject({
      enabled: true,
      actionsEnabled: true,
      companyActionsEnabled: true,
    });
    expect(await viewer.query(api.askData.status, {})).toMatchObject({
      enabled: true,
      actionsEnabled: false,
      companyActionsEnabled: true,
      writeCapabilities: [],
    });

    await admin.mutation(api.ai.removeKey, {});
    expect(await admin.query(api.ai.settings, {})).toMatchObject({ askNidus: false, askNidusActions: false });
    expect((await admin.query(api.askData.status, {})).enabled).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("multi-step tool-calling Q&A enforces location scope, tenant isolation, trace visibility, and meters tokens across Anthropic, OpenAI, and Gemini", async () => {
    const { admin, other, t, tech, userId } = await bootTwoCompanies(["licenses", "projects", "maintenance"]);
    const args = await setup(admin, { provider: "gemini" });
    const { locationId } = await admin.mutation(api.locations.create, { name: "North", kind: "office" });
    const a = await makeAsset(admin, "LAP-101");
    const b = await makeAsset(admin, "LAP-102");
    await makeAsset(other, "FOREIGN-1");
    const tim = await userId("ba-tech");
    await t.run(async (ctx) => {
      await ctx.db.patch(a, { locationId, purchaseCostMinor: 150000, purchaseCurrency: "USD" });
      await ctx.db.patch(b, { purchaseCostMinor: 99000, purchaseCurrency: "EUR" });
    });
    await admin.mutation(api.companyUsers.setLocationScope, { userId: tim, locationIds: [locationId] });

    // Gemini 2-round tool loop for location-scoped tech: only sees LAP-101, never LAP-102 or FOREIGN-1!
    const geminiFetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(geminiToolCalls([{ name: "search_assets", args: { query: "LAP" } }], 20, 35))
      .mockResolvedValueOnce(geminiText("You have 1 laptop in your North location: LAP-101.", 45, 70));

    const techRes = await tech.action(api.ask.ask, { question: "What laptops are in my location?", version: args.version });
    expect(techRes.kind).toBe("results");
    expect(techRes.reply).toContain("LAP-101");
    expect(techRes.rows.map((r) => r.id)).toEqual([a]);
    expect(techRes.steps).toHaveLength(1);
    expect(techRes.steps[0]).toMatchObject({ tool: "search_assets", kind: "read", status: "ok" });
    const secondCallBody = String(geminiFetch.mock.calls[1]![1]?.body);
    expect(secondCallBody).toContain("LAP-101");
    expect(secondCallBody).not.toContain("LAP-102");
    expect(secondCallBody).not.toContain("FOREIGN-1");
    expect((await admin.query(api.ai.settings, {})).askUsage).toMatchObject({ requests: 1, metered: 1, input: 65, output: 40 });

    // Anthropic tool_use round-trip
    vi.restoreAllMocks();
    const antArgs = await setup(admin, { provider: "anthropic" });
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "tool_use", id: "tu_1", name: "nidus_overview", input: {} }],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: { input_tokens: 30, output_tokens: 15 },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "msg_2",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "You currently have 2 active assets in Nidus." }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 50, output_tokens: 18 },
        }),
      );
    const antRes = await admin.action(api.ask.ask, { question: "Give me a workspace overview", version: antArgs.version });
    expect(antRes.reply).toContain("2 active assets");
    expect(antRes.steps[0]).toMatchObject({ tool: "nidus_overview", status: "ok" });

    // OpenAI Responses function_call round-trip
    vi.restoreAllMocks();
    const oaArgs = await setup(admin, { provider: "openai" });
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          id: "resp_1",
          object: "response",
          created_at: 0,
          status: "completed",
          model: "gpt-5.4",
          output: [
            {
              type: "function_call",
              id: "fc_1",
              call_id: "call_1",
              name: "list_locations",
              arguments: JSON.stringify({ query: "North" }),
            },
          ],
          usage: { input_tokens: 25, output_tokens: 10, total_tokens: 35 },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "resp_2",
          object: "response",
          created_at: 0,
          status: "completed",
          model: "gpt-5.4",
          output: [
            {
              type: "message",
              id: "m_2",
              status: "completed",
              role: "assistant",
              content: [{ type: "output_text", text: "North is your active office location.", annotations: [] }],
            },
          ],
          usage: { input_tokens: 40, output_tokens: 12, total_tokens: 52 },
        }),
      );
    const oaRes = await admin.action(api.ask.ask, { question: "List North locations", version: oaArgs.version });
    expect(oaRes.reply).toContain("North");
    expect(oaRes.steps[0]).toMatchObject({ tool: "list_locations", status: "ok" });
  });

  test("asks for clarification with clickable choices when people/targets are ambiguous instead of guessing", async () => {
    const { admin, t } = await bootTwoCompanies(["inventory"]);
    const args = await setup(admin, { askNidusActions: true });
    const assetId = await makeAsset(admin, "LAP-404");
    const asset = await t.run(async (ctx) => (await ctx.db.get(assetId))!);

    // Seed two people named Sarah in the directory
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("directoryPeople", {
        tenantId: asset.tenantId,
        entraObjectId: "11111111-1111-4111-8111-000000000001",
        displayName: "Sarah Chen",
        mail: "sarah.chen@contoso.example",
        accountEnabled: true,
        userType: "Member",
        status: "active",
        excluded: false,
        lastSyncedAt: now,
        directoryValues: { displayName: "Sarah Chen" },
        overrides: {},
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("directoryPeople", {
        tenantId: asset.tenantId,
        entraObjectId: "11111111-1111-4111-8111-000000000002",
        displayName: "Sarah Lopez",
        mail: "sarah.lopez@contoso.example",
        accountEnabled: true,
        userType: "Member",
        status: "active",
        excluded: false,
        lastSyncedAt: now,
        directoryValues: { displayName: "Sarah Lopez" },
        overrides: {},
        createdAt: now,
        updatedAt: now,
      });
    });

    // Model attempts assign_asset("Sarah") -> previewWrite returns needsClarification + candidates -> model calls ask_clarification!
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(geminiToolCalls([{ name: "assign_asset", args: { assetTag: "LAP-404", assignee: "Sarah" } }]))
      .mockResolvedValueOnce(
        geminiToolCalls([
          {
            name: "ask_clarification",
            args: {
              question: "I found two people named Sarah — which one should get LAP-404?",
              reason: "Both match “Sarah” in your directory.",
              options: ["Sarah Chen (sarah.chen@contoso.example)", "Sarah Lopez (sarah.lopez@contoso.example)"],
            },
          },
        ]),
      );

    const res = await admin.action(api.ask.ask, { question: "Assign LAP-404 to Sarah", version: args.version });
    expect(res.kind).toBe("clarify");
    expect(res.reply).toContain("two people named Sarah");
    expect(res.suggestions).toEqual([
      "Sarah Chen (sarah.chen@contoso.example)",
      "Sarah Lopez (sarah.lopez@contoso.example)",
    ]);
    expect(res.actionPlanId).toBeUndefined();
    // Verify the model received needsClarification + both Sarah candidates from previewWrite!
    const secondPayload = String(fetchSpy.mock.calls[1]![1]?.body);
    expect(secondPayload).toContain("needsClarification");
    expect(secondPayload).toContain("Sarah Chen");
    expect(secondPayload).toContain("Sarah Lopez");

    // Asset MUST remain completely untouched!
    const unchanged = await admin.query(api.assets.get, { assetId });
    expect(unchanged.status).toBe("in_stock");
  });

  test("stages multi-step edits with before/after diffs, never mutates until approved, enforces owner/toggle checks, and supports selective approval & cancel", async () => {
    const { admin, other, viewer, t, userId } = await bootTwoCompanies([
      "maintenance",
      "inventory",
      "projects",
      "projectTasks",
      "contracts",
      "licenses",
    ]);
    const args = await setup(admin, { askNidusActions: true });

    const assetId = await makeAsset(admin, "LAP-200");
    const techUserId = await userId("ba-tech");
    await admin.mutation(api.custody.assign, { assetId, assigneeId: techUserId });

    // 1) Multi-step plan: return LAP-200 + open a cracked-screen repair marking it in_repair!
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(geminiToolCalls([{ name: "get_asset", args: { assetTag: "LAP-200" } }]))
      .mockResolvedValueOnce(
        geminiToolCalls([
          { name: "return_asset", args: { assetTag: "LAP-200", returnCondition: "fair" } },
          { name: "open_repair", args: { assetTag: "LAP-200", title: "Cracked screen", markInRepair: true } },
        ]),
      )
      .mockResolvedValueOnce(
        geminiText("I drafted 2 steps for LAP-200: check it back in, then open a cracked screen repair and mark it in repair. Review and approve below."),
      );

    const proposed = await admin.action(api.ask.ask, {
      question: "Return LAP-200 in fair condition and open a cracked screen repair marking it in repair",
      version: args.version,
    });

    expect(proposed.kind).toBe("proposal");
    expect(proposed.actionPlanId).toBeTruthy();
    expect(proposed.steps.map((s) => s.tool)).toEqual(["get_asset", "return_asset", "open_repair"]);

    const plan = JSON.parse(proposed.actionPlanJson!) as GusPlanSummary;
    expect(plan.status).toBe("pending");
    expect(plan.actions).toHaveLength(2);
    expect(plan.actions[0]!.changes).toContainEqual({ field: "Status", before: "assigned", after: "in_stock" });
    expect(plan.actions[1]!.changes).toContainEqual({ field: "Asset status", before: "in_stock", after: "in_repair" });

    // NOTHING has mutated yet before approval!
    const beforeApprove = await admin.query(api.assets.get, { assetId });
    expect(beforeApprove.status).toBe("assigned");
    expect(beforeApprove.assigneeId).toBe(techUserId);

    // Other company and viewer cannot see, approve, or cancel admin's pending plan!
    expect(await other.query(api.gusTools.getPlan, { planId: proposed.actionPlanId! })).toBeNull();
    expect(await viewer.query(api.gusTools.getPlan, { planId: proposed.actionPlanId! })).toBeNull();
    await expect(other.mutation(api.gusTools.approvePlan, { planId: proposed.actionPlanId! })).rejects.toThrow(/not found/i);
    await expect(viewer.mutation(api.gusTools.cancelPlan, { planId: proposed.actionPlanId! })).rejects.toThrow(/not found/i);

    // Admin approves -> both steps execute atomically in order!
    const approved = await admin.mutation(api.gusTools.approvePlan, { planId: proposed.actionPlanId! });
    expect(approved.plan.status).toBe("applied");
    expect(approved.plan.results).toHaveLength(2);
    expect(approved.plan.results.every((r) => r.status === "applied")).toBe(true);

    const afterApprove = await admin.query(api.assets.get, { assetId });
    expect(afterApprove.status).toBe("in_repair");
    expect(afterApprove.condition).toBe("fair");
    expect(afterApprove.assigneeId).toBeNull();

    // Re-approving an already-applied plan is rejected!
    await expect(admin.mutation(api.gusTools.approvePlan, { planId: proposed.actionPlanId! })).rejects.toThrow(/already applied/i);

    // 2) Selective step approval: propose create_project + add_project_task, approve ONLY step 1!
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        geminiToolCalls([
          { name: "create_project", args: { name: "HQ Wi-Fi Upgrade", code: "WIFI-2026", status: "active" } },
          { name: "add_project_task", args: { project: "HQ Wi-Fi Upgrade", title: "Order access points" } },
        ]),
      )
      .mockResolvedValueOnce(geminiText("Staged project creation and initial task for your approval."));

    const projProposed = await admin.action(api.ask.ask, {
      question: "Create active project HQ Wi-Fi Upgrade (WIFI-2026) and add a task to order access points",
      version: args.version,
    });
    const projPlan = JSON.parse(projProposed.actionPlanJson!) as GusPlanSummary;
    expect(projPlan.actions).toHaveLength(2);

    const partial = await admin.mutation(api.gusTools.approvePlan, {
      planId: projProposed.actionPlanId!,
      selectedActionIds: [projPlan.actions[0]!.id],
    });
    expect(partial.plan.results[0]!.status).toBe("applied");
    expect(partial.plan.results[1]!.status).toBe("skipped");

    const projectsList = await admin.query(api.projects.list, {});
    const createdProj = projectsList.projects.find((p) => p.code === "WIFI-2026")!;
    expect(createdProj).toBeTruthy();
    const projTasks = await t.run(async (ctx) =>
      ctx.db
        .query("projectTasks")
        .withIndex("by_project_and_sort", (q) => q.eq("projectId", createdProj.id))
        .collect(),
    );
    expect(projTasks).toHaveLength(0);

    // 3) Cancel & toggle-off safety: stage stock receipt, then cancel -> balance stays 0!
    await admin.mutation(api.locations.create, { name: "Supply Room", kind: "room" });
    const { stockItemId } = await admin.mutation(api.stock.create, { name: "Cat6 Cable", sku: "CAT6-10" });

    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        geminiToolCalls([
          {
            name: "move_stock",
            args: { sku: "CAT6-10", movementType: "receipt", quantity: 25, toLocation: "Supply Room", reason: "Restock" },
          },
        ]),
      )
      .mockResolvedValueOnce(geminiText("Staged receiving 25 Cat6 Cables at Supply Room."));

    const stockProposed = await admin.action(api.ask.ask, {
      question: "Receive 25 Cat6 Cables into Supply Room",
      version: args.version,
    });
    const cancelled = await admin.mutation(api.gusTools.cancelPlan, { planId: stockProposed.actionPlanId! });
    expect(cancelled.plan.status).toBe("cancelled");
    const stockList = await admin.query(api.stock.list, {});
    expect(stockList.items.find((i) => i.id === stockItemId)!.onHand).toBe(0);

    // 4) Turning off askNidusActions before approving blocks approvePlan cleanly!
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        geminiToolCalls([
          {
            name: "create_contract",
            args: { name: "Dell Support", vendor: "Dell", kind: "support", costMinor: 50000, currency: "USD", billing: "yearly" },
          },
        ]),
      )
      .mockResolvedValueOnce(geminiText("Staged new Dell Support contract."));

    const contractProposed = await admin.action(api.ask.ask, {
      question: "Add Dell Support yearly contract for $500",
      version: args.version,
    });
    await admin.mutation(api.ai.save, { ...GEMINI_CONFIG, askNidusActions: false });
    await expect(admin.mutation(api.gusTools.approvePlan, { planId: contractProposed.actionPlanId! })).rejects.toThrow(
      /turned off/i,
    );
  });

  test("the per-person rate limit blocks requests before reaching the provider", async () => {
    const { admin } = await bootTwoCompanies();
    const args = await setup(admin);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => geminiText("Hello!"));
    vi.spyOn(Date, "now").mockReturnValue(args.version + 1);
    for (let i = 0; i < 10; i++) {
      await admin.action(api.ask.ask, args);
    }
    await expect(admin.action(api.ask.ask, args)).rejects.toThrow(/Too many questions/);
    expect(fetchSpy).toHaveBeenCalledTimes(10);
  });

  test("forgiving text matcher handles possessives, apostrophes, partial names, plurals, filler words and typos", () => {
    expect(normalizeAskText("St. Mary’s Office Move")).toBe("st mary office move");
    expect(normalizeAskText("Jon's Laptop")).toBe("jon laptop");
    expect(matchAskField("St. Mary's Office Move", "Mary's", "projects")).toBeGreaterThan(0);
    expect(matchAskField("St. Mary's Office Move", "Mary’s", "projects")).toBeGreaterThan(0);
    expect(matchAskField("St. Mary's Office Move", "St Marys", "projects")).toBeGreaterThan(0);
    expect(matchAskField("St Marys Office Move", "St. Mary's", "projects")).toBeGreaterThan(0);
    expect(matchAskField("2026 HQ Building A Network Refresh", "HQ refresh", "projects")).toBeGreaterThan(0);
    expect(matchAskField("St. Mary's Office Move", "Mary's Move project", "projects")).toBeGreaterThan(0);
    expect(matchAskField("2026 HQ Network Refresh", "refesh", "projects")).toBeGreaterThan(0);
    expect(matchAskField(["ThinkPad X1", "Lenovo", "Laptop"], "Lenovo laptops", "assets")).toBeGreaterThan(0);
    expect(matchAskField("Jon Colon", "Jon's", "holder")).toBeGreaterThan(0);
    expect(matchAskField("North", "North office", "location")).toBeGreaterThan(0);
    expect(matchAskField("East", "West", "location")).toBe(0);
  });

  test("expanded GUS read/write tools (vendors, AI tools, schedule_checkout) and multimodal photo attachments work end-to-end", async () => {
    const { admin } = await bootTwoCompanies(["inventory", "loaners"]);
    const args = await setup(admin, { provider: "gemini", askNidusActions: true });

    await admin.mutation(api.vendors.create, { name: "Dell Technologies", kind: "hardware", aliases: ["Dell"] });
    await admin.mutation(api.aiGovernance.saveTool, {
      name: "ChatGPT Enterprise",
      vendor: "OpenAI",
      category: "llm_assistant",
      approvalStatus: "approved",
      riskLevel: "low",
      dataClassification: "internal",
      dpaVerified: true,
      zeroRetentionVerified: true,
    });
    const assetId = await makeAsset(admin, "GUS-SCH-1");
    expect(assetId).toBeTruthy();

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        geminiToolCalls([
          { name: "list_vendors", args: { query: "Dell" } },
          { name: "list_ai_tools", args: {} },
        ]),
      )
      .mockResolvedValueOnce(geminiText("Dell Technologies is a registered hardware vendor and ChatGPT Enterprise is approved."));

    // Minimal valid 1x1 JPEG base64 payload to exercise multimodal inlineData forwarding.
    const tinyJpegBase64 = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";
    const answer = await admin.action(api.ask.ask, {
      question: "Check Dell vendor and approved AI tools from this photo",
      version: args.version,
      imageBase64: tinyJpegBase64,
      imageContentType: "image/jpeg",
    });

    expect(answer.reply).toContain("Dell Technologies");
    expect(answer.steps.some((s) => s.tool === "list_vendors" && s.status === "ok")).toBe(true);
    expect(answer.steps.some((s) => s.tool === "list_ai_tools" && s.status === "ok")).toBe(true);
    const firstBody = String(fetchSpy.mock.calls[0]?.[1]?.body ?? "");
    expect(firstBody).toContain("inlineData");
    expect(firstBody).toContain("image/jpeg");
  });
});
