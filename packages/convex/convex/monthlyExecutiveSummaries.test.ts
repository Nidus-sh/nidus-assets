/// <reference types="vite/client" />
import { afterEach, describe, expect, test, vi } from "vitest";
import { IDS, bootTwoCompanies, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";

const GEMINI_AI = {
  provider: "gemini",
  model: null,
  invoiceReading: false,
  monthlyExecutiveSummary: true,
  apiKey: "test-company-key-12345",
} as const;

type Client = Awaited<ReturnType<typeof bootTwoCompanies>>["admin"];

async function enableMonthlyAi(
  admin: Client,
  overrides: {
    provider?: "gemini" | "anthropic" | "openai";
    monthlyExecutiveSummary?: boolean;
    model?: string | null;
  } = {},
) {
  await admin.mutation(api.ai.save, {
    ...GEMINI_AI,
    provider: overrides.provider ?? "gemini",
    model: overrides.model ?? null,
    monthlyExecutiveSummary: overrides.monthlyExecutiveSummary ?? true,
  });
}

function geminiJson(payload: unknown) {
  return Response.json({
    candidates: [
      {
        finishReason: "STOP",
        content: { role: "model", parts: [{ text: JSON.stringify(payload) }] },
      },
    ],
  });
}

function anthropicJson(payload: unknown) {
  return Response.json({
    id: "msg_test_monthly",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-4-6",
    content: [{ type: "text", text: JSON.stringify(payload) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 150, output_tokens: 200 },
  });
}

function openAiJson(payload: unknown) {
  return Response.json({
    id: "resp_test_monthly",
    object: "response",
    status: "completed",
    model: "gpt-5.4",
    output: [
      {
        id: "msg_1",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: JSON.stringify(payload), annotations: [] }],
      },
    ],
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Monthly executive summaries (#220)", () => {
  test("enforces separate opt-in toggle, reports module, role/owner permissions, tenant isolation, all-locations scope, and loadForRun re-check", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 10, 5, 14, 0, 0)); // 2026-11-05
    const { admin, other, tech, viewer, t, userId } = await bootTwoCompanies();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network call"));

    // Add a non-admin Manager who holds reports.read + assets.read + assets.write (without admin.access).
    const MANAGER_GROUP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: MANAGER_GROUP, roleKey: "manager" });
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-manager",
      entraObjectId: "77777777-7777-4777-8777-777777777777",
      entraTenantId: IDS.TENANT_A,
      displayName: "Mina Manager",
      email: "mina@contoso.example",
      groupIds: [MANAGER_GROUP],
      source: "graph",
    });
    const manager = t.withIdentity({ subject: "ba-manager" });

    // 0) Tech lacks reports.read and is denied access completely.
    await expect(tech.query(api.monthlyExecutiveSummaries.status, {})).rejects.toThrow(/Missing permission reports\.read/i);

    // 1) Opt-in toggle is OFF by default even when another AI feature is enabled.
    await admin.mutation(api.ai.save, { ...GEMINI_AI, invoiceReading: true, monthlyExecutiveSummary: false });
    const statusOff = await admin.query(api.monthlyExecutiveSummaries.status, {});
    expect(statusOff.enabled).toBe(false);
    expect(statusOff.canCreate).toBe(true);
    await expect(
      admin.mutation(api.monthlyExecutiveSummaries.create, { period: "2026-10", generateWithAi: true }),
    ).rejects.toThrow(/Monthly executive summaries are off/);

    // Manual creation still works for manager when AI is off!
    const { summaryId: manualId } = await manager.mutation(api.monthlyExecutiveSummaries.create, {
      period: "2026-10",
      generateWithAi: false,
    });
    const manualRow = await manager.query(api.monthlyExecutiveSummaries.get, { summaryId: manualId });
    expect(manualRow.status).toBe("draft");
    expect(manualRow.canEdit).toBe(true);

    // 2) Viewer can read existing summaries, cannot create or edit.
    expect(await viewer.query(api.monthlyExecutiveSummaries.status, {})).toMatchObject({ canCreate: false });
    const viewerRead = await viewer.query(api.monthlyExecutiveSummaries.get, { summaryId: manualId });
    expect(viewerRead.canEdit).toBe(false);
    await expect(
      viewer.mutation(api.monthlyExecutiveSummaries.create, { period: "2026-10", generateWithAi: false }),
    ).rejects.toThrow(/Asset write access is required/i);

    // 3) Tenant isolation: other company cannot read or edit.
    await expect(other.query(api.monthlyExecutiveSummaries.get, { summaryId: manualId })).rejects.toThrow(/not found/i);

    // 4) Non-owner manager cannot edit an admin-owned summary, while admin can edit manager's summary.
    await enableMonthlyAi(admin, { monthlyExecutiveSummary: true });
    const { summaryId: adminSummaryId } = await admin.mutation(api.monthlyExecutiveSummaries.create, {
      period: "2026-10",
      generateWithAi: true,
    });
    expect((await manager.query(api.monthlyExecutiveSummaries.get, { summaryId: adminSummaryId })).canEdit).toBe(false);
    await expect(
      manager.mutation(api.monthlyExecutiveSummaries.saveDraft, {
        summaryId: adminSummaryId,
        title: "Unauthorized edit",
        overview: "x",
        spendingSummary: "x",
        inventorySummary: "x",
        budgetSummary: "x",
        risksSummary: "x",
        nextSteps: "",
        ownerNotes: "",
      }),
    ).rejects.toThrow(/Only the report owner or an admin/i);
    await expect(
      manager.mutation(api.monthlyExecutiveSummaries.setApproval, { summaryId: adminSummaryId, approved: true }),
    ).rejects.toThrow(/Only the report owner or an admin/i);

    // 5) Location-scoped manager cannot view or create company-wide monthly executive summaries!
    const { locationId } = await admin.mutation(api.locations.create, { name: "North Branch", kind: "office" });
    const managerUserId = await userId("ba-manager");
    const { summaryId: managerAiId } = await manager.mutation(api.monthlyExecutiveSummaries.create, {
      period: "2026-10",
      generateWithAi: true,
    });
    await admin.mutation(api.companyUsers.setLocationScope, { userId: managerUserId, locationIds: [locationId] });
    await expect(manager.query(api.monthlyExecutiveSummaries.status, {})).rejects.toThrow(/all locations|every location/i);
    await expect(manager.query(api.monthlyExecutiveSummaries.get, { summaryId: manualId })).rejects.toThrow(
      /all locations|every location/i,
    );

    // loadForRun re-verifies location scope BEFORE sending data to AI!
    const deniedByScope = await t.query(internal.monthlyExecutiveSummaries.loadForRun, { summaryId: managerAiId });
    expect(deniedByScope?.ai).toBeNull();
    expect(deniedByScope?.aiDisabledReason).toMatch(/all-locations/i);

    // 6) Turning off the AI toggle blocks loadForRun BEFORE contacting the AI provider!
    await enableMonthlyAi(admin, { monthlyExecutiveSummary: false });
    const deniedByToggle = await t.query(internal.monthlyExecutiveSummaries.loadForRun, { summaryId: adminSummaryId });
    expect(deniedByToggle?.ai).toBeNull();
    expect(deniedByToggle?.aiDisabledReason).toMatch(/Monthly executive summaries are off/i);

    // 7) Turning off the reports module denies queries and loadForRun!
    await enableMonthlyAi(admin, { monthlyExecutiveSummary: true });
    await admin.mutation(api.companyModules.save, {
      enabled: ["inventory"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    await expect(admin.query(api.monthlyExecutiveSummaries.status, {})).rejects.toThrow(/Reports.*turned off/i);
    const deniedByModule = await t.query(internal.monthlyExecutiveSummaries.loadForRun, { summaryId: adminSummaryId });
    expect(deniedByModule?.ai).toBeNull();
    expect(deniedByModule?.aiDisabledReason).toMatch(/Reports is turned off/i);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("drafts multi-currency monthly summary with Gemini, strips PII and hallucinated currencies, supports owner edits & approval", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 10, 5, 14, 0, 0)); // 2026-11-05 (October 2026 is complete, FY2027 Q2 with July start)
    const { admin, t } = await bootTwoCompanies();
    await enableMonthlyAi(admin, { provider: "gemini", monthlyExecutiveSummary: true });

    // Configure fiscal year starting July 1 (so Sep 2026 & Oct 2026 are both FY2027!) and America/New_York TZ.
    await admin.mutation(api.fiscal.setPolicy, { depreciationMonths: 36, fiscalYearStartMonth: 7 });
    await admin.mutation(api.fiscal.setTimeZone, { timeZone: "America/New_York" });
    await admin.mutation(api.fiscal.setBudget, {
      fiscalYear: 2027,
      costCenter: "Engineering",
      currency: "USD",
      amountMinor: 200000,
    });

    // Seed assets, invoices (USD & EUR), disposal sale with PII buyer email, and upcoming warranty risk.
    const octAssetId = await makeAsset(admin, "LAP-OCT-1");
    const sepAssetId = await makeAsset(admin, "LAP-SEP-1");
    const octDoc = await t.run(async (ctx) => (await ctx.db.get(octAssetId))!);
    const tenantId = octDoc.tenantId;

    await t.run(async (ctx) => {
      await ctx.db.patch(octAssetId, {
        purchaseDate: Date.UTC(2026, 9, 10), // 2026-10-10
        purchaseCostMinor: 180000,
        purchaseCurrency: "USD",
        costCenter: "Engineering",
        warrantyExpiresAt: Date.UTC(2026, 11, 20), // within 90 days of 2026-11-05
        createdAt: Date.UTC(2026, 9, 10, 15, 0, 0),
      });
      await ctx.db.patch(sepAssetId, {
        purchaseDate: Date.UTC(2026, 8, 12), // 2026-09-12
        purchaseCostMinor: 100000,
        purchaseCurrency: "USD",
        costCenter: "Engineering",
        warrantyExpiresAt: Date.UTC(2028, 8, 12),
        createdAt: Date.UTC(2026, 8, 12, 15, 0, 0),
      });
      await ctx.db.insert("assetSerials", {
        tenantId,
        assetId: octAssetId,
        serialRaw: "SECRET-SERIAL-99999",
        serialNormalized: "SECRETSERIAL99999",
        isPrimary: true,
        source: "itam",
        createdAt: Date.UTC(2026, 9, 10),
      });
      // October USD + EUR invoices + September USD baseline invoice
      await ctx.db.insert("invoices", {
        tenantId,
        invoiceNumber: "INV-OCT-USD",
        fileName: "secret-vendor-contract-file.pdf",
        contentType: "application/pdf",
        fileKey: "t/test/inv1.pdf",
        contentSha256: "hash1",
        amountMinor: 250000,
        currency: "USD",
        invoiceDate: Date.UTC(2026, 9, 15),
        vendor: "Hardware Co",
        searchText: "inv-oct-usd",
        createdAt: Date.UTC(2026, 9, 15),
      });
      await ctx.db.insert("invoices", {
        tenantId,
        invoiceNumber: "INV-OCT-EUR",
        fileName: "eu-invoice-private.pdf",
        contentType: "application/pdf",
        fileKey: "t/test/inv2.pdf",
        contentSha256: "hash2",
        amountMinor: 95000,
        currency: "EUR",
        invoiceDate: Date.UTC(2026, 9, 18),
        vendor: "EU Supply",
        searchText: "inv-oct-eur",
        createdAt: Date.UTC(2026, 9, 18),
      });
      await ctx.db.insert("invoices", {
        tenantId,
        invoiceNumber: "INV-SEP-USD",
        fileName: "sep-invoice.pdf",
        contentType: "application/pdf",
        fileKey: "t/test/inv3.pdf",
        contentSha256: "hash3",
        amountMinor: 200000,
        currency: "USD",
        invoiceDate: Date.UTC(2026, 8, 15),
        vendor: "Hardware Co",
        searchText: "inv-sep-usd",
        createdAt: Date.UTC(2026, 8, 15),
      });
    });

    let outboundBody = "";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      outboundBody = String(init?.body ?? "");
      return geminiJson({
        headline: "October 2026 Executive Summary (FY2027 Q2)",
        overview: "Engineering exceeded its FY2027 USD budget while EUR spend stayed separate.",
        spendingSummary: "October recorded USD 2,500.00 and EUR 950.00 in invoices plus USD 1,800.00 in purchases.",
        inventorySummary: "1 asset added in October; 2 active assets at month end.",
        budgetSummary: "Engineering reached USD 2,800.00 against its USD 2,000.00 FY2027 budget (+40%).",
        risksSummary: "1 warranty expires within 90 days.",
        comparisonNote: "USD invoices increased 25% vs September 2026 (USD 2,500.00 vs USD 2,000.00).",
        claims: [
          {
            section: "spending",
            text: "Invoices totaled USD 2,500.00 and EUR 950.00 without currency conversion.",
            currencies: ["USD", "EUR", "GBP"], // GBP is hallucinated -> must be removed!
            caveat: null,
          },
          {
            section: "budgets",
            text: "Engineering is 40% over its FY2027 USD budget.",
            currencies: ["USD"],
            caveat: "FY2027 runs 2026-07-01 to 2027-06-30.",
          },
        ],
        nextSteps: ["Review Engineering hardware spend before Q3"],
        dataCaveats: [],
      });
    });

    const { summaryId } = await admin.mutation(api.monthlyExecutiveSummaries.create, {
      period: "2026-10",
      generateWithAi: true,
    });
    await t.action(internal.monthlyExecutiveSummariesAnalyze.run, { summaryId });

    // Privacy check: zero serials, file names, or personal emails ever leave the company.
    expect(outboundBody).not.toContain("SECRET-SERIAL-99999");
    expect(outboundBody).not.toContain("secret-vendor-contract-file.pdf");
    expect(outboundBody).not.toContain("eu-invoice-private.pdf");
    expect(outboundBody).not.toContain("admin@");

    const ready = await admin.query(api.monthlyExecutiveSummaries.get, { summaryId });
    expect(ready.status).toBe("ready");
    expect(ready.snapshot?.fiscalYear).toBe(2027);
    expect(ready.snapshot?.fiscalQuarter).toBe(2);
    expect(ready.snapshot?.currenciesPresent).toEqual(["EUR", "USD"]);
    expect(ready.snapshot?.comparison.comparable).toBe(true);
    expect(ready.snapshot?.comparison.invoiceSpendDeltas).toEqual([
      { currency: "USD", currentMinor: 250000, priorMinor: 200000, deltaMinor: 50000, deltaPct: 25 },
    ]);
    expect(ready.snapshot?.budgets.overBudgetCount).toBe(1);
    expect(ready.snapshot?.risks.warrantiesExpiringCount).toBe(1);

    // Grounded claims stripped hallucinated GBP while retaining USD + EUR!
    expect(ready.aiDraft?.claims[0]?.currencies).toEqual(["EUR", "USD"]);
    expect(ready.aiDraft?.comparisonNote).toMatch(/25%/);

    // Report owner edits and marks reviewed before distribution!
    await admin.mutation(api.monthlyExecutiveSummaries.saveDraft, {
      summaryId,
      title: "October 2026 Leadership Brief",
      overview: "Board-approved overview after finance reconciliation.",
      spendingSummary: ready.editedDraft!.spendingSummary,
      inventorySummary: ready.editedDraft!.inventorySummary,
      budgetSummary: ready.editedDraft!.budgetSummary,
      risksSummary: ready.editedDraft!.risksSummary,
      nextSteps: "- Present Engineering variance to CFO",
      ownerNotes: "Verified against month-end export.",
    });
    await admin.mutation(api.monthlyExecutiveSummaries.setApproval, { summaryId, approved: true });

    const approved = await admin.query(api.monthlyExecutiveSummaries.get, { summaryId });
    expect(approved.status).toBe("approved");
    expect(approved.reviewedAt).toBeTypeOf("number");
    expect(approved.editedDraft?.editedByOwner).toBe(true);
    expect(approved.editedDraft?.title).toBe("October 2026 Leadership Brief");

    // Subsequent edit reopens approval so changes must be re-confirmed before sharing.
    await admin.mutation(api.monthlyExecutiveSummaries.saveDraft, {
      summaryId,
      title: "October 2026 Leadership Brief (Rev 2)",
      overview: approved.editedDraft!.overview,
      spendingSummary: approved.editedDraft!.spendingSummary,
      inventorySummary: approved.editedDraft!.inventorySummary,
      budgetSummary: approved.editedDraft!.budgetSummary,
      risksSummary: approved.editedDraft!.risksSummary,
      nextSteps: approved.editedDraft!.nextSteps,
      ownerNotes: approved.editedDraft!.ownerNotes,
    });
    const reopened = await admin.query(api.monthlyExecutiveSummaries.get, { summaryId });
    expect(reopened.status).toBe("ready");
    expect(reopened.reviewedAt).toBeNull();
  });

  test("handles empty months and incomplete cost data honestly and withholds non-comparable deltas (Anthropic)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 10, 12, 12, 0, 0)); // 2026-11-12
    const { admin, t } = await bootTwoCompanies();
    await enableMonthlyAi(admin, { provider: "anthropic", model: "claude-sonnet-4-6", monthlyExecutiveSummary: true });

    // 1) Empty month: August 2026 has zero invoices, purchases, sales, or stock movements.
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      anthropicJson({
        headline: "August 2026 Executive Summary",
        overview: "No monthly activity was recorded in August 2026.",
        spendingSummary: "No spending recorded.",
        inventorySummary: "No additions or stock movements.",
        budgetSummary: "No budgets configured.",
        risksSummary: "No immediate risks.",
        comparisonNote: "Spend dropped 100%.", // Must be stripped because not comparable!
        claims: [
          { section: "spending", text: "No invoices or asset purchases occurred.", currencies: ["USD"], caveat: "Empty month." },
        ],
        nextSteps: [],
        dataCaveats: [],
      }),
    );

    const { summaryId: emptyId } = await admin.mutation(api.monthlyExecutiveSummaries.create, {
      period: "2026-08",
      generateWithAi: true,
    });
    await t.action(internal.monthlyExecutiveSummariesAnalyze.run, { summaryId: emptyId });

    const emptySummary = await admin.query(api.monthlyExecutiveSummaries.get, { summaryId: emptyId });
    expect(emptySummary.status).toBe("ready");
    expect(emptySummary.snapshot?.isEmptyMonth).toBe(true);
    expect(emptySummary.snapshot?.comparison.comparable).toBe(false);
    expect(emptySummary.aiDraft?.comparisonNote).toBeNull();
    expect(emptySummary.aiDraft?.claims[0]?.currencies).toEqual([]);
    expect(emptySummary.aiDraft?.dataCaveats.some((c) => /No invoices/i.test(c))).toBe(true);

    // 2) Incomplete cost data in October 2026 (invoice missing amount + asset missing cost) + current partial month check.
    const assetId = await makeAsset(admin, "LAP-NOCOST");
    const assetDoc = await t.run(async (ctx) => (await ctx.db.get(assetId))!);
    await t.run(async (ctx) => {
      await ctx.db.patch(assetId, {
        purchaseDate: Date.UTC(2026, 9, 5), // Oct 2026, no purchaseCostMinor!
        createdAt: Date.UTC(2026, 9, 5),
      });
      await ctx.db.insert("invoices", {
        tenantId: assetDoc.tenantId,
        invoiceNumber: "INV-MISSING",
        fileName: "missing-total.pdf",
        contentType: "application/pdf",
        fileKey: "t/test/missing.pdf",
        contentSha256: "hash-missing",
        invoiceDate: Date.UTC(2026, 9, 6),
        searchText: "inv-missing",
        createdAt: Date.UTC(2026, 9, 6),
      });
    });

    const { summaryId: gapId } = await admin.mutation(api.monthlyExecutiveSummaries.create, {
      period: "2026-10",
      generateWithAi: false,
    });
    const gapSummary = await admin.query(api.monthlyExecutiveSummaries.get, { summaryId: gapId });
    expect(gapSummary.snapshot?.isEmptyMonth).toBe(false);
    expect(gapSummary.snapshot?.incompleteCostData).toBe(true);
    expect(gapSummary.snapshot?.spending.invoicesMissingAmount).toBe(1);
    expect(gapSummary.snapshot?.spending.assetPurchasesMissingCost).toBe(1);
    expect(gapSummary.snapshot?.comparison.comparable).toBe(false);
    expect(gapSummary.snapshot?.missingDataItems.some((m) => /no amount or currency/i.test(m))).toBe(true);
    expect(gapSummary.snapshot?.missingDataItems.some((m) => /no purchase cost/i.test(m))).toBe(true);

    // 3) Partial current month (2026-11 on Nov 12) is flagged partial and non-comparable.
    const { summaryId: partialId } = await admin.mutation(api.monthlyExecutiveSummaries.create, {
      period: "2026-11",
      generateWithAi: false,
    });
    const partialSummary = await admin.query(api.monthlyExecutiveSummaries.get, { summaryId: partialId });
    expect(partialSummary.snapshot?.isPartialMonth).toBe(true);
    expect(partialSummary.snapshot?.daysElapsed).toBe(12);
    expect(partialSummary.snapshot?.comparison.comparable).toBe(false);
    expect(partialSummary.snapshot?.comparison.reasons.some((r) => /partial month/i.test(r))).toBe(true);
  });

  test("preserves manual owner work across provider failure and OpenAI retry until explicit applyAiDraft", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 10, 5, 14, 0, 0));
    const { admin, t } = await bootTwoCompanies();
    await enableMonthlyAi(admin, { provider: "openai", model: "gpt-5.4", monthlyExecutiveSummary: true });

    // Provider fails with 503 on first run!
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "Upstream unavailable" } }), { status: 503 }),
    );

    const { summaryId } = await admin.mutation(api.monthlyExecutiveSummaries.create, {
      period: "2026-10",
      generateWithAi: true,
      ownerNotes: "Initial CFO note",
    });

    // Owner saves manual edits while/after provider runs -> must NEVER be lost!
    await t.action(internal.monthlyExecutiveSummariesAnalyze.run, { summaryId });

    const failed = await admin.query(api.monthlyExecutiveSummaries.get, { summaryId });
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatch(/503|error/i);
    expect(failed.snapshot?.period).toBe("2026-10");
    expect(failed.editedDraft?.ownerNotes).toBe("Initial CFO note");

    // Owner writes a full manual narrative despite provider outage.
    await admin.mutation(api.monthlyExecutiveSummaries.saveDraft, {
      summaryId,
      title: "Owner Hand-Crafted October Summary",
      overview: "Written manually during AI outage.",
      spendingSummary: "Manual spending recap.",
      inventorySummary: "Manual inventory recap.",
      budgetSummary: "Manual budget recap.",
      risksSummary: "Manual risk recap.",
      nextSteps: "- Follow up with vendor",
      ownerNotes: "Keep this reviewer note!",
    });

    // Owner can even approve their manual draft without AI!
    await admin.mutation(api.monthlyExecutiveSummaries.setApproval, { summaryId, approved: true });
    expect((await admin.query(api.monthlyExecutiveSummaries.get, { summaryId })).status).toBe("approved");

    // Now retry AI with mocked OpenAI succeeding -> MUST NOT overwrite owner's manual edits!
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      openAiJson({
        headline: "AI Retry Headline",
        overview: "AI Retry Overview",
        spendingSummary: "AI Retry Spending",
        inventorySummary: "AI Retry Inventory",
        budgetSummary: "AI Retry Budgets",
        risksSummary: "AI Retry Risks",
        comparisonNote: null,
        claims: [{ section: "inventory", text: "AI highlight after retry.", currencies: [], caveat: null }],
        nextSteps: ["AI next step"],
        dataCaveats: [],
      }),
    );

    await admin.mutation(api.monthlyExecutiveSummaries.retryAi, { summaryId });
    await t.action(internal.monthlyExecutiveSummariesAnalyze.run, { summaryId });

    const afterRetry = await admin.query(api.monthlyExecutiveSummaries.get, { summaryId });
    expect(afterRetry.aiDraft?.headline).toBe("AI Retry Headline");
    // Owner's manual work survived retry 100% intact!
    expect(afterRetry.editedDraft?.title).toBe("Owner Hand-Crafted October Summary");
    expect(afterRetry.editedDraft?.overview).toBe("Written manually during AI outage.");
    expect(afterRetry.editedDraft?.editedByOwner).toBe(true);

    // Explicitly applying AI draft copies AI fields while preserving ownerNotes!
    await admin.mutation(api.monthlyExecutiveSummaries.applyAiDraft, { summaryId });
    const afterApply = await admin.query(api.monthlyExecutiveSummaries.get, { summaryId });
    expect(afterApply.editedDraft?.title).toBe("AI Retry Headline");
    expect(afterApply.editedDraft?.overview).toBe("AI Retry Overview");
    expect(afterApply.editedDraft?.ownerNotes).toBe("Keep this reviewer note!");
    expect(afterApply.status).toBe("ready");
  });
});
