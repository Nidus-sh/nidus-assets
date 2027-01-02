/// <reference types="vite/client" />
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies, IDS } from "../test/kit";
import { api, internal } from "./_generated/api";

const ANTHROPIC_KEY = "sk-ant-aigov-00009999";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Shadow AI Discovery & AI Governance Register", () => {
  test("syncs Entra SaaS AI apps, scores OAuth risks, supports manual tools, exports safe CSV, and runs AI review", async () => {
    const { t, admin, viewer, other } = await bootTwoCompanies(["discovery", "licenses"]);

    // Seed two Entra SaaS apps: one Shadow AI app with high-risk OAuth scopes, one normal non-AI app.
    const now = Date.now();
    await t.run(async (ctx) => {
      const companies = await ctx.db.query("tenants").collect();
      const companyA = companies.find((c) => c.slug !== "northwind")!;
      await ctx.db.insert("saasSettings", {
        tenantId: companyA._id,
        directoryId: IDS.TENANT_A,
        enabled: true,
        startedAt: now,
        snapshot: "snap-1",
        asOf: now,
        count: 2,
      });
      await ctx.db.insert("saasApps", {
        tenantId: companyA._id,
        snapshot: "snap-1",
        appId: "app-fireflies-1",
        name: "Fireflies.ai Notetaker",
        publisher: "Fireflies",
        grants: 1,
        tenantConsent: true,
        scopes: ["Mail.ReadWrite", "Files.Read.All"],
        scopeCount: 2,
        users: 14,
        lastUsed: now,
      });
      await ctx.db.insert("saasApps", {
        tenantId: companyA._id,
        snapshot: "snap-1",
        appId: "app-adobe-1",
        name: "Adobe Acrobat Reader",
        publisher: "Adobe",
        grants: 1,
        tenantConsent: false,
        scopes: ["openid"],
        scopeCount: 1,
        users: 40,
        lastUsed: now,
      });
    });

    // Viewer cannot sync or create tools.
    await expect(viewer.mutation(api.aiGovernance.syncFromSaas, {})).rejects.toThrow();

    // Admin scans Entra SaaS -> picks up Fireflies.ai, ignores Adobe Reader.
    const scan = await admin.mutation(api.aiGovernance.syncFromSaas, {});
    expect(scan).toEqual({ scanned: 2, added: 1, updated: 0 });

    const over = await admin.query(api.aiGovernance.overview, {});
    expect(over.tools).toHaveLength(1);
    expect(over.tools[0]).toMatchObject({
      name: "Fireflies.ai Notetaker",
      category: "meeting_ai",
      riskLevel: "critical",
      source: "entra",
      userCount: 14,
    });

    // Register a manual approved tool with DPA verified.
    const { toolId: claudeId } = await admin.mutation(api.aiGovernance.saveTool, {
      name: "Claude Enterprise",
      vendor: "Anthropic",
      category: "llm_assistant",
      approvalStatus: "approved",
      riskLevel: "low",
      dataClassification: "confidential",
      dpaVerified: true,
      zeroRetentionVerified: true,
      userCount: 35,
      notes: "=SUM(1,2) policy note",
    });

    // CSV export includes both tools and neutralizes formula injection in notes.
    const csvDoc = await admin.query(api.aiGovernance.exportCsv, {});
    expect(csvDoc.body).toContain("Fireflies.ai Notetaker");
    expect(csvDoc.body).toContain("Claude Enterprise");
    expect(csvDoc.body).toContain("'=SUM(1,2) policy note");

    // Cross-tenant isolation.
    expect((await other.query(api.aiGovernance.overview, {})).tools).toHaveLength(0);
    await expect(
      other.mutation(api.aiGovernance.setArchived, { toolId: claudeId, isArchived: true }),
    ).rejects.toThrow(/not found/i);

    // Optional BYOK AI governance risk review.
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      aiGovernance: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    const firefliesId = over.tools[0]!.id;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          content: [
            {
              type: "text",
              text: JSON.stringify({
                overview: "1 critical unapproved meeting AI holds Mail.ReadWrite tenant consent.",
                items: [
                  {
                    toolId: firefliesId,
                    plainEnglishRisk: "Can read and send email across the tenant without a DPA.",
                    recommendedAction: "Revoke tenant consent and notify users.",
                    overlapNote: null,
                  },
                  {
                    toolId: "fake_tool_id",
                    plainEnglishRisk: "Dropped",
                    recommendedAction: "Dropped",
                    overlapNote: null,
                  },
                ],
                caveats: [],
              }),
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    vi.useFakeTimers();
    try {
      const { runId } = await admin.mutation(api.aiGovernance.startAiReview, {});
      await t.action(internal.aiGovernanceAnalyze.run, { runId });
    } finally {
      vi.useRealTimers();
    }

    const reviewed = await admin.query(api.aiGovernance.overview, {});
    expect(reviewed.latestRun?.error).toBeNull();
    expect(reviewed.latestRun?.status).toBe("ready");
    expect(reviewed.latestRun?.result?.items).toHaveLength(1);
    expect(reviewed.latestRun?.result?.items[0]?.toolId).toBe(firefliesId);
  });
});
