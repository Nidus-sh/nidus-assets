/// <reference types="vite/client" />
import type { RawHardwareReplacementAnalysis } from "@itam/shared";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies, IDS } from "../test/kit";
import { api, internal } from "./_generated/api";

const ANTHROPIC_KEY = "sk-ant-hwrep-000000001234";
const OPENAI_KEY = "sk-openai-hwrep-000005678";
const GEMINI_KEY = "test-gemini-hwrep-0009876";

const DAY_MS = 86_400_000;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AI hardware replacement recommendations (#217)", () => {
  test("uses a separate opt-in setting independent of other AI features", async () => {
    const { admin } = await bootTwoCompanies(["reports", "maintenance", "support", "contracts", "invoices", "licenses", "discovery"]);

    await admin.mutation(api.ai.save, {
      invoiceReading: true,
      contractReading: true,
      saasSavings: true,
      assetPhotoReading: true,
      askNidus: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      invoiceReading: true,
      contractReading: true,
      saasSavings: true,
      assetPhotoReading: true,
      askNidus: true,
      hardwareReplacements: false,
      enabled: true,
    });
    expect(await admin.query(api.hardwareReplacements.status, {})).toMatchObject({
      enabled: false,
      aiConfigured: false,
      disabledReason: expect.stringContaining("Hardware replacement recommendations are off"),
    });
    await expect(admin.mutation(api.hardwareReplacements.start, {})).rejects.toThrow(
      /Hardware replacement recommendations are off/,
    );

    // Enabling hardwareReplacements alone requires a key and leaves other AI toggles off.
    await admin.mutation(api.ai.removeKey, {});
    await expect(
      admin.mutation(api.ai.save, {
        invoiceReading: false,
        hardwareReplacements: true,
        provider: "openai",
        model: null,
      }),
    ).rejects.toThrow(/OpenAI API key/);

    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      hardwareReplacements: true,
      provider: "openai",
      model: "gpt-5.4",
      apiKey: OPENAI_KEY,
    });
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      invoiceReading: false,
      contractReading: false,
      saasSavings: false,
      assetPhotoReading: false,
      askNidus: false,
      hardwareReplacements: true,
      enabled: true,
      readBy: "openai:gpt-5.4",
    });
    expect(await admin.query(api.hardwareReplacements.status, {})).toMatchObject({
      enabled: true,
      aiConfigured: true,
      readBy: "openai:gpt-5.4",
    });

    // Removing the key turns hardwareReplacements off too.
    await admin.mutation(api.ai.removeKey, {});
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      hardwareReplacements: false,
      enabled: false,
      keyLast4: null,
    });
  });

  test("enforces company, role, module, and location restrictions before sharing any data with the provider", async () => {
    const { t, admin, tech, viewer, other, userId } = await bootTwoCompanies(["reports", "maintenance", "support"]);
    const MANAGER_GROUP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const MANAGER_OID = "99999999-9999-4999-8999-999999999999";
    await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: MANAGER_GROUP, roleKey: "manager" });
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-manager",
      entraObjectId: MANAGER_OID,
      entraTenantId: IDS.TENANT_A,
      displayName: "Mina Manager",
      email: "mina@contoso.example",
      groupIds: [MANAGER_GROUP],
      source: "graph",
    });
    const manager = t.withIdentity({ subject: "ba-manager" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("provider should not be called"));

    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      hardwareReplacements: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    const { categoryId } = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    const { locationId } = await admin.mutation(api.locations.create, { name: "West Campus", kind: "office" });
    await admin.mutation(api.assets.create, {
      assetTag: "LAP-01",
      name: "Test Laptop",
      categoryId,
      condition: "good",
      status: "in_stock",
      locationId,
      serials: [{ serialRaw: "SN-SECRET-01", isPrimary: true }],
      customFields: [],
    });

    // Tech lacks reports.read.
    await expect(tech.query(api.hardwareReplacements.status, {})).rejects.toThrow(/reports.read/);
    await expect(tech.mutation(api.hardwareReplacements.start, {})).rejects.toThrow(/reports.read/);

    // Viewer can read status, cannot start.
    expect(await viewer.query(api.hardwareReplacements.status, {})).toMatchObject({
      enabled: false,
      canManage: false,
      disabledReason: expect.stringContaining("Editing assets"),
    });
    await expect(viewer.mutation(api.hardwareReplacements.start, {})).rejects.toThrow(/Editing assets/);

    // Location-scoped manager is blocked before starting.
    const managerId = await userId("ba-manager");
    await admin.mutation(api.companyUsers.setLocationScope, { userId: managerId, locationIds: [locationId] });
    await expect(manager.query(api.hardwareReplacements.status, {})).rejects.toThrow(/all locations/);
    await expect(manager.mutation(api.hardwareReplacements.start, {})).rejects.toThrow(/all locations/);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Unscope manager, start a run, then scope manager BEFORE background action executes -> loadForRun refuses!
    await admin.mutation(api.companyUsers.setLocationScope, { userId: managerId, locationIds: [] });
    const { runId } = await manager.mutation(api.hardwareReplacements.start, { manualNotes: "Check Q2 budget" });
    await admin.mutation(api.companyUsers.setLocationScope, { userId: managerId, locationIds: [locationId] });
    await t.action(internal.hardwareReplacementsAnalyze.run, { runId });
    expect(fetchSpy).not.toHaveBeenCalled();

    expect((await admin.query(api.hardwareReplacements.get, { runId }))?.run).toMatchObject({
      status: "failed",
      error: expect.stringContaining("all locations"),
      manualNotes: "Check Q2 budget",
    });

    // Cross-company isolation: other company cannot view, retry, or edit notes.
    expect(await other.query(api.hardwareReplacements.get, { runId })).toBeNull();
    await expect(other.mutation(api.hardwareReplacements.retry, { runId })).rejects.toThrow(/not found/);
    await expect(
      other.mutation(api.hardwareReplacements.updateManualNotes, { runId, manualNotes: "hack" }),
    ).rejects.toThrow(/not found/);
  });

  test("prioritizes assets with age, warranty, repair costs, and Freshdesk history via Anthropic, keeps policy dates and never auto-mutates assets", async () => {
    const { t, admin, viewer } = await bootTwoCompanies(["reports", "maintenance", "support"]);
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      hardwareReplacements: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });

    const { categoryId } = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    await admin.mutation(api.fiscal.setRefreshPolicy, {
      categoryId,
      policy: {
        schedule: { basis: "purchase", months: 48 },
        replacement: { amountMinor: 180000, currency: "USD" },
      },
    });
    const { locationId } = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });

    const now = Date.now();
    // Asset 1: High-risk device (39 months old -> policy due next year, expired warranty, 2 expensive repairs, 3 Freshdesk tickets + reliability review)
    const { assetId: troubleId } = await admin.mutation(api.assets.create, {
      assetTag: "LAP-900",
      name: "Troubled ThinkPad",
      categoryId,
      make: "Lenovo",
      model: "ThinkPad X1 Carbon",
      condition: "fair",
      status: "in_stock",
      locationId,
      costCenter: "Engineering",
      purchaseDate: now - 1180 * DAY_MS,
      purchaseCostMinor: 150000,
      purchaseCurrency: "USD",
      warrantyExpiresAt: now - 60 * DAY_MS,
      serials: [{ serialRaw: "SN-PRIVATE-900", isPrimary: true }],
      customFields: [],
    });

    // Asset 2: Clean tracked device (6 months old, active warranty, 0 repairs, 0 tickets)
    const { assetId: cleanId } = await admin.mutation(api.assets.create, {
      assetTag: "LAP-901",
      name: "Clean MacBook",
      categoryId,
      make: "Apple",
      model: "MacBook Pro 14",
      condition: "good",
      status: "in_stock",
      locationId,
      costCenter: "Engineering",
      purchaseDate: now - 180 * DAY_MS,
      purchaseCostMinor: 200000,
      purchaseCurrency: "USD",
      warrantyExpiresAt: now + 900 * DAY_MS,
      serials: [{ serialRaw: "SN-CLEAN-901", isPrimary: true }],
      customFields: [],
    });

    // Log 2 costly repairs on LAP-900 ($850 total = 57% of $1500 purchase cost)
    const { recordId: repair1Id } = await admin.mutation(api.maintenance.open, {
      assetId: troubleId,
      kind: "repair",
      title: "System board replacement",
      markInRepair: false,
    });
    await admin.mutation(api.maintenance.close, {
      recordId: repair1Id,
      outcome: "done",
      resolution: "Replaced board",
      costMinor: 55000,
      currency: "USD",
    });
    const { recordId: repair2Id } = await admin.mutation(api.maintenance.open, {
      assetId: troubleId,
      kind: "repair",
      title: "Battery & USB-C port repair",
      markInRepair: false,
    });
    await admin.mutation(api.maintenance.close, {
      recordId: repair2Id,
      outcome: "done",
      resolution: "Replaced port",
      costMinor: 30000,
      currency: "USD",
    });

    // Seed Freshdesk tickets + reliability review on LAP-900 (including a requester email that MUST NOT reach AI!)
    const { ticket1Id, ticket2Id } = await t.run(async (ctx) => {
      const asset = (await ctx.db.get(troubleId))!;
      const tenantId = asset.tenantId;
      const t1 = await ctx.db.insert("tickets", {
        tenantId,
        provider: "freshdesk",
        freshdeskTicketId: "4401",
        subject: "Random kernel panics and thermal shutdowns",
        status: "open",
        openedAt: now - 12 * DAY_MS,
        url: "https://acme.freshdesk.com/a/tickets/4401",
        requesterEmail: "alice.secret@acme.example",
        origin: "webhook_new",
        classification: "hardware",
        assetTagsSeen: ["LAP-900"],
      });
      const t2 = await ctx.db.insert("tickets", {
        tenantId,
        provider: "freshdesk",
        freshdeskTicketId: "4380",
        subject: "USB-C charging intermittently fails",
        status: "closed",
        openedAt: now - 35 * DAY_MS,
        url: "https://acme.freshdesk.com/a/tickets/4380",
        requesterEmail: "alice.secret@acme.example",
        origin: "webhook_new",
        classification: "hardware",
        assetTagsSeen: ["LAP-900"],
      });
      await ctx.db.insert("ticketAssetLinks", {
        tenantId,
        ticketId: t1,
        assetId: troubleId,
        linkSource: "asset_tag",
        openedAt: now - 12 * DAY_MS,
        qualifying: true,
        linkedAt: now - 12 * DAY_MS,
      });
      await ctx.db.insert("ticketAssetLinks", {
        tenantId,
        ticketId: t2,
        assetId: troubleId,
        linkSource: "asset_tag",
        openedAt: now - 35 * DAY_MS,
        qualifying: true,
        linkedAt: now - 35 * DAY_MS,
      });
      await ctx.db.insert("reliabilityReviews", {
        tenantId,
        assetId: troubleId,
        windowStart: now - 90 * DAY_MS,
        windowEnd: now,
        qualifyingTicketCount: 3,
        recurringIncidentCount: 2,
        status: "open",
        openedAt: now - 5 * DAY_MS,
      });
      return { ticket1Id: t1, ticket2Id: t2 };
    });

    const raw: RawHardwareReplacementAnalysis = {
      overview: "Prioritize LAP-900 ahead of its policy schedule due to high repair spend, expired warranty, and recurring Freshdesk incidents.",
      caveats: [],
      recommendations: [
        {
          assetId: troubleId,
          priority: "urgent",
          summary: "Repair spend reached 57% of purchase price with an open reliability review and expired warranty.",
          reasons: [
            "Warranty expired 60 days ago.",
            "2 repairs totaling USD 850.00 (57% of original USD 1,500.00 purchase price).",
            "Open reliability review with recurring Freshdesk hardware tickets.",
          ],
          recommendedTiming: "Accelerate replacement to next quarter ahead of policy date",
          recommendedAction: "Confirm replacement budget with Engineering before next hardware order.",
          repairIds: [repair1Id, repair2Id, "fake_repair_id"],
          ticketIds: [ticket1Id, ticket2Id, "fake_ticket_id"],
          dataGaps: [],
        },
        // Hallucinated asset must be dropped cleanly.
        {
          assetId: "nonexistent_asset_id",
          priority: "high",
          summary: "Should be dropped",
          reasons: ["Hallucinated"],
          recommendedTiming: "Now",
          recommendedAction: "None",
          repairIds: [],
          ticketIds: [],
          dataGaps: [],
        },
      ],
    };

    const requests: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.anthropic.com")) {
        requests.push(String(init?.body));
        return Response.json({
          id: "msg_hw_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: JSON.stringify(raw) }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 400, output_tokens: 200 },
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { runId } = await admin.mutation(api.hardwareReplacements.start, {
      manualNotes: "Hold Q2 replacements under $5,000 total",
    });
    await t.action(internal.hardwareReplacementsAnalyze.run, { runId });

    // Privacy check: no requester emails or serial numbers ever sent to AI!
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toContain("alice.secret@acme.example");
    expect(requests[0]).not.toContain("SN-PRIVATE-900");
    expect(requests[0]).toContain("LAP-900");
    expect(requests[0]).toContain("System board replacement");

    const loaded = await admin.query(api.hardwareReplacements.get, { runId });
    expect(loaded?.run.status).toBe("ready");
    expect(loaded?.result?.recommendations).toHaveLength(1);
    const rec = loaded!.result!.recommendations[0]!;
    expect(rec).toMatchObject({
      id: `asset:${troubleId}`,
      assetId: troubleId,
      priority: "urgent",
      repairIds: [repair1Id, repair2Id],
      ticketIds: [ticket1Id, ticket2Id],
    });

    // Policy dates and clean vs recorded distinction preserved in snapshot.
    const troubleSnap = loaded!.snapshot!.assets.find((a) => a.assetId === troubleId)!;
    const cleanSnap = loaded!.snapshot!.assets.find((a) => a.assetId === cleanId)!;
    expect(troubleSnap.policyDueDay).toBeTruthy();
    expect(troubleSnap.policyBasis).toBe("purchase");
    expect(troubleSnap.policyMonths).toBe(48);
    expect(troubleSnap.repairHistoryStatus).toBe("recorded");
    expect(troubleSnap.supportHistoryStatus).toBe("recorded");
    expect(troubleSnap.repairCostSharePct).toBe(57);
    expect(cleanSnap.repairHistoryStatus).toBe("clean");
    expect(cleanSnap.supportHistoryStatus).toBe("clean");

    // Staff records a human decision ("planned") -> asset record itself is UNCHANGED!
    const assetBefore = await admin.query(api.assets.get, { assetId: troubleId });
    await admin.mutation(api.hardwareReplacements.updateDecision, {
      runId,
      recommendationId: rec.id,
      status: "planned",
      plannedQuarter: "FY2027 Q2",
      note: "Replace during April onboarding batch",
    });
    const assetAfter = await admin.query(api.assets.get, { assetId: troubleId });
    expect(assetAfter.status).toBe(assetBefore.status);
    expect(assetAfter.notes).toBe(assetBefore.notes);
    expect(assetAfter.isArchived).toBe(false);

    const updated = await admin.query(api.hardwareReplacements.get, { runId });
    expect(updated?.decisions[rec.id]).toMatchObject({
      status: "planned",
      plannedQuarter: "FY2027 Q2",
      note: "Replace during April onboarding batch",
    });

    // Viewer can read the run read-only; if Support module is turned off, ticket details are redacted on read!
    expect((await viewer.query(api.hardwareReplacements.get, { runId }))?.canManage).toBe(false);
    await admin.mutation(api.companyModules.save, {
      enabled: ["reports", "maintenance"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    const redacted = await viewer.query(api.hardwareReplacements.get, { runId });
    expect(redacted?.snapshot?.coverage.support.status).toBe("missing");
    expect(redacted?.snapshot?.assets.every((a) => a.tickets.length === 0 && a.supportHistoryStatus === "missing")).toBe(true);
    expect(redacted?.result?.recommendations[0]?.ticketIds).toEqual([]);
  });

  test("distinguishes missing history from clean records via OpenAI and Gemini and preserves manual work on provider failure", async () => {
    // Maintenance and Support are OFF — both repair and support history are MISSING, not clean!
    const { t, admin } = await bootTwoCompanies(["reports"]);
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      hardwareReplacements: true,
      provider: "openai",
      model: "gpt-5.4",
      apiKey: OPENAI_KEY,
    });

    const { categoryId } = await admin.mutation(api.categories.create, { name: "Desktops", kind: "asset" });
    const { assetId } = await admin.mutation(api.assets.create, {
      assetTag: "DSK-10",
      name: "Reception PC",
      categoryId,
      condition: "poor",
      status: "in_stock",
      serials: [],
      customFields: [],
    });

    // First attempt: OpenAI returns 500 failure -> manual notes stay intact, retry works cleanly!
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ error: { message: "Upstream error" } }, { status: 500 }),
    );
    const { runId } = await admin.mutation(api.hardwareReplacements.start, {
      manualNotes: "Check front desk monitor too",
    });
    await t.action(internal.hardwareReplacementsAnalyze.run, { runId });
    const failed = await admin.query(api.hardwareReplacements.get, { runId });
    expect(failed?.run.status).toBe("failed");
    expect(failed?.run.manualNotes).toBe("Check front desk monitor too");
    expect(failed?.snapshot?.coverage.repairs.status).toBe("missing");
    expect(failed?.snapshot?.coverage.support.status).toBe("missing");

    // Staff can even save manual notes & decisions on the failed run before retrying!
    await admin.mutation(api.hardwareReplacements.updateManualNotes, {
      runId,
      manualNotes: "Check front desk monitor + dock",
    });
    await admin.mutation(api.hardwareReplacements.updateDecision, {
      runId,
      recommendationId: `asset:${assetId}`,
      status: "planned",
      plannedQuarter: "FY2027 Q3",
      note: "Manual inspection confirmed fan rattle",
    });

    // Switch provider to Gemini and retry: manual notes AND prior decision MUST survive!
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      hardwareReplacements: true,
      provider: "gemini",
      model: null,
      apiKey: GEMINI_KEY,
    });
    const geminiRaw: RawHardwareReplacementAnalysis = {
      overview: "DSK-10 is recorded in poor condition, though age, warranty, repair, and support history are missing.",
      caveats: [],
      recommendations: [
        {
          assetId,
          priority: "watch",
          summary: "Condition is marked poor; verify purchase date and inspect hardware.",
          reasons: ["Recorded condition is poor."],
          recommendedTiming: "Inspect before next budget review",
          recommendedAction: "Inspect device physically and add purchase/warranty dates.",
          repairIds: [],
          ticketIds: [],
          dataGaps: [],
        },
      ],
    };
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("generativelanguage.googleapis.com")) {
        return Response.json({
          candidates: [
            {
              finishReason: "STOP",
              content: { parts: [{ text: JSON.stringify(geminiRaw) }] },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    await admin.mutation(api.hardwareReplacements.retry, { runId });
    await t.action(internal.hardwareReplacementsAnalyze.run, { runId });

    const retried = await admin.query(api.hardwareReplacements.get, { runId });
    expect(retried?.run.status).toBe("ready");
    expect(retried?.run.manualNotes).toBe("Check front desk monitor + dock");
    expect(retried?.decisions[`asset:${assetId}`]).toMatchObject({
      status: "planned",
      plannedQuarter: "FY2027 Q3",
      note: "Manual inspection confirmed fan rattle",
    });
    // Missing history gaps are deterministically surfaced even when model returned dataGaps: [].
    const rec = retried!.result!.recommendations[0]!;
    expect(rec.dataGaps.some((gap) => gap.includes("Purchase date is missing"))).toBe(true);
    expect(rec.dataGaps.some((gap) => gap.includes("Warranty end date is missing"))).toBe(true);
    expect(rec.dataGaps.some((gap) => gap.includes("Repair history is unavailable"))).toBe(true);
    expect(rec.dataGaps.some((gap) => gap.includes("Support ticket history is unavailable"))).toBe(true);
    expect(retried!.result!.caveats.some((c) => c.includes("Maintenance module is off"))).toBe(true);
    expect(retried!.result!.caveats.some((c) => c.includes("No ticketing integration"))).toBe(true);
  });
});
