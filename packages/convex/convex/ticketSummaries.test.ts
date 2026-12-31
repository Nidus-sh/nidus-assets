/// <reference types="vite/client" />
import { DAY_MS } from "@itam/shared";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

const GEMINI_AI = {
  provider: "gemini",
  model: null,
  invoiceReading: false,
  ticketSummaries: true,
  apiKey: "test-company-key-12345",
} as const;

type Client = Awaited<ReturnType<typeof bootTwoCompanies>>["admin"];

async function enableTicketAi(
  admin: Client,
  overrides: { provider?: "gemini" | "anthropic" | "openai"; ticketSummaries?: boolean } = {},
) {
  await admin.mutation(api.ai.save, {
    ...GEMINI_AI,
    provider: overrides.provider ?? "gemini",
    ticketSummaries: overrides.ticketSummaries ?? true,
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

async function seedTicket(
  t: Awaited<ReturnType<typeof bootTwoCompanies>>["t"],
  args: {
    tenantId: Id<"tenants">;
    assetId: Id<"assets">;
    externalId: string;
    subject: string;
    classification?: "hardware" | "software" | "access" | "request" | "duplicate" | "not_asset" | "unclassified";
    status?: string;
    openedAt?: number;
    requesterEmail?: string;
    descriptionExcerpt?: string;
    rawJson?: string;
  },
) {
  return await t.run(async (ctx) => {
    const openedAt = args.openedAt ?? Date.now() - 5 * DAY_MS;
    const classification = args.classification ?? "hardware";
    const ticketId = await ctx.db.insert("tickets", {
      tenantId: args.tenantId,
      provider: "freshdesk",
      freshdeskTicketId: args.externalId,
      subject: args.subject,
      status: args.status ?? "Open",
      openedAt,
      url: `https://contoso.freshdesk.com/a/tickets/${args.externalId}`,
      requesterEmail: args.requesterEmail ?? "secret-customer@contoso.example",
      origin: "webhook_new",
      classification,
      assetTagsSeen: [],
      descriptionExcerpt: args.descriptionExcerpt ?? "Battery drains rapidly on USB-C dock",
      rawJson: args.rawJson ?? JSON.stringify({ attachments: [{ name: "confidential-screenshot.png" }], cc: ["vip@contoso.example"] }),
    });
    await ctx.db.insert("ticketAssetLinks", {
      tenantId: args.tenantId,
      ticketId,
      assetId: args.assetId,
      linkSource: "asset_tag",
      openedAt,
      qualifying: classification !== "duplicate" && classification !== "not_asset",
      linkedAt: openedAt,
    });
    return ticketId;
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("AI support ticket summaries & recurring hardware problems (#219)", () => {
  test("enforces separate opt-in toggle, support module, roles, tenant isolation, and live location scope including loadForRun re-check", async () => {
    vi.useFakeTimers();
    const { admin, other, tech, viewer, t, userId } = await bootTwoCompanies();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network call"));

    const { locationId: northId } = await admin.mutation(api.locations.create, { name: "North Office", kind: "office" });
    const { locationId: southId } = await admin.mutation(api.locations.create, { name: "South Office", kind: "office" });
    const northAsset = await makeAsset(admin, "LAP-NORTH");
    const southAsset = await makeAsset(admin, "LAP-SOUTH");
    const northDoc = await t.run(async (ctx) => (await ctx.db.get(northAsset))!);
    await t.run(async (ctx) => {
      await ctx.db.patch(northAsset, { locationId: northId, make: "Lenovo", model: "ThinkPad T14" });
      await ctx.db.patch(southAsset, { locationId: southId, make: "Dell", model: "Latitude 5450" });
    });

    await seedTicket(t, { tenantId: northDoc.tenantId, assetId: northAsset, externalId: "101", subject: "North dock failure" });
    await seedTicket(t, { tenantId: northDoc.tenantId, assetId: southAsset, externalId: "102", subject: "South hinge crack" });

    // 1) Opt-in toggle is OFF by default even when another AI feature is enabled.
    await admin.mutation(api.ai.save, { ...GEMINI_AI, invoiceReading: true, ticketSummaries: false });
    expect((await admin.query(api.ticketSummaries.status, { scope: "fleet" })).enabled).toBe(false);
    await expect(admin.mutation(api.ticketSummaries.start, { scope: "fleet", windowDays: 90 })).rejects.toThrow(/Support ticket summaries are off/);

    // 2) Turn ticketSummaries ON: viewer can view status but cannot start runs; admin/tech can start.
    await enableTicketAi(admin, { ticketSummaries: true });
    expect(await viewer.query(api.ticketSummaries.status, { scope: "fleet" })).toMatchObject({ enabled: true, canRun: false });
    await expect(viewer.mutation(api.ticketSummaries.start, { scope: "fleet", windowDays: 90 })).rejects.toThrow(/Missing permission/);

    // 3) Restrict tech to North Office only -> cannot access South asset, and fleet summary contains ONLY North!
    const techUserId = await userId("ba-tech");
    await admin.mutation(api.companyUsers.setLocationScope, { userId: techUserId, locationIds: [northId] });
    await expect(tech.query(api.ticketSummaries.status, { scope: "asset", assetId: southAsset })).rejects.toThrow(/not found/i);
    await expect(tech.mutation(api.ticketSummaries.start, { scope: "asset", assetId: southAsset, windowDays: 90 })).rejects.toThrow(/not found/i);

    const { runId: northRunId } = await tech.mutation(api.ticketSummaries.start, { scope: "fleet", windowDays: 90 });
    const northRun = await tech.query(api.ticketSummaries.get, { runId: northRunId });
    expect(northRun.snapshot?.totalTickets).toBe(1);
    expect(northRun.snapshot?.assets.map((a) => a.assetTag)).toEqual(["LAP-NORTH"]);

    // 4) Other company cannot read tech's run; and unscoped admin run is invisible to location-scoped tech!
    await expect(other.query(api.ticketSummaries.get, { runId: northRunId })).rejects.toThrow(/not found/i);
    const { runId: adminRunId } = await admin.mutation(api.ticketSummaries.start, { scope: "fleet", windowDays: 90 });
    await expect(tech.query(api.ticketSummaries.get, { runId: adminRunId })).rejects.toThrow(/not found/i);

    // 5) Revoking tech's North scope blocks loadForRun BEFORE contacting the AI provider!
    await admin.mutation(api.companyUsers.setLocationScope, { userId: techUserId, locationIds: [southId] });
    const deniedByScope = await t.query(internal.ticketSummaries.loadForRun, { runId: northRunId });
    expect(deniedByScope?.ai).toBeNull();
    expect(deniedByScope?.aiDisabledReason).toMatch(/location access changed/i);

    // 6) Turning off ticketSummaries blocks loadForRun BEFORE contacting the AI provider!
    await enableTicketAi(admin, { ticketSummaries: false });
    const deniedByToggle = await t.query(internal.ticketSummaries.loadForRun, { runId: adminRunId });
    expect(deniedByToggle?.ai).toBeNull();
    expect(deniedByToggle?.aiDisabledReason).toMatch(/Support ticket summaries are off/i);

    // 7) Turning off the support module denies all queries and loadForRun!
    await enableTicketAi(admin, { ticketSummaries: true });
    await admin.mutation(api.companyModules.save, {
      enabled: ["inventory", "reports"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    await expect(admin.query(api.ticketSummaries.status, { scope: "fleet" })).rejects.toThrow(/Support tickets is turned off/i);
    const deniedByModule = await t.query(internal.ticketSummaries.loadForRun, { runId: adminRunId });
    expect(deniedByModule?.ai).toBeNull();
    expect(deniedByModule?.aiDisabledReason).toMatch(/Support tickets is turned off/i);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("summarizes repeated hardware tickets by model & location across providers, strips PII/attachments, and recomputes counts from records", async () => {
    vi.useFakeTimers();
    const { admin, t } = await bootTwoCompanies();
    await enableTicketAi(admin, { provider: "gemini" });

    const { locationId: hqId } = await admin.mutation(api.locations.create, { name: "HQ Building A", kind: "office" });
    const a1 = await makeAsset(admin, "LAP-X1-01");
    const a2 = await makeAsset(admin, "LAP-X1-02");
    const assetDoc = await t.run(async (ctx) => (await ctx.db.get(a1))!);
    await t.run(async (ctx) => {
      await ctx.db.patch(a1, { locationId: hqId, make: "Lenovo", model: "ThinkPad X1 Carbon" });
      await ctx.db.patch(a2, { locationId: hqId, make: "Lenovo", model: "ThinkPad X1 Carbon" });
      await ctx.db.insert("assetSerials", {
        tenantId: assetDoc.tenantId,
        assetId: a1,
        serialRaw: "SECRET-SERIAL-9999",
        serialNormalized: "SECRET-SERIAL-9999",
        isPrimary: true,
        source: "itam",
        createdAt: Date.now(),
      });
    });

    const t1 = await seedTicket(t, {
      tenantId: assetDoc.tenantId,
      assetId: a1,
      externalId: "2001",
      subject: "USB-C port dead on LAP-X1-01 (call 555-222-3333)",
      openedAt: Date.now() - 25 * DAY_MS,
      requesterEmail: "private.user@contoso.example",
      descriptionExcerpt: "See https://contoso.freshdesk.com/attachments/secret.pdf from private.user@contoso.example",
      rawJson: JSON.stringify({ attachments: [{ url: "https://files.example/private.png" }] }),
    });
    const t2 = await seedTicket(t, {
      tenantId: assetDoc.tenantId,
      assetId: a1,
      externalId: "2002",
      subject: "Repeated USB-C dock disconnect on LAP-X1-01",
      openedAt: Date.now() - 10 * DAY_MS,
    });
    const t3 = await seedTicket(t, {
      tenantId: assetDoc.tenantId,
      assetId: a2,
      externalId: "2003",
      subject: "USB-C power failure on LAP-X1-02",
      openedAt: Date.now() - 2 * DAY_MS,
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      geminiJson({
        overview: "Three USB-C power and docking tickets occurred on two Lenovo ThinkPad X1 Carbon laptops in HQ Building A.",
        observedFacts: [
          "3 hardware tickets (#2001, #2002, #2003) occurred across 2 Lenovo ThinkPad X1 Carbon units at HQ Building A.",
          "LAP-X1-01 had 2 repeated USB-C incidents within 15 days.",
        ],
        suggestedCauses: ["Possible USB-C controller firmware bug or faulty desk docks in HQ Building A."],
        dataCaveats: [],
        findings: [
          {
            kind: "model",
            groupKey: "model:lenovo thinkpad x1 carbon",
            groupLabel: "Lenovo ThinkPad X1 Carbon",
            severity: "high",
            headline: "Repeated USB-C charging and dock failures",
            ticketIds: [t1, t2, t3, "hallucinated-ticket"],
            assetIds: [a1, a2],
            observations: ["3 qualifying hardware tickets recorded across 2 units."],
            suggestedCauses: ["Possible BIOS/Thunderbolt firmware defect on this model."],
            recommendedChecks: ["Verify Thunderbolt firmware level on affected ThinkPad X1 Carbon laptops."],
          },
          {
            kind: "location",
            groupKey: `loc:${hqId}`,
            groupLabel: "HQ Building A",
            severity: "high",
            headline: "Concentrated docking power incidents at HQ Building A",
            ticketIds: [t1, t2, t3],
            assetIds: [a1, a2],
            observations: ["All 3 USB-C failures occurred on devices assigned to HQ Building A."],
            suggestedCauses: ["Possible power surge or incompatible shared docking stations at HQ Building A."],
            recommendedChecks: ["Audit USB-C docks and power strips in HQ Building A."],
          },
        ],
      }),
    );

    const { runId } = await admin.mutation(api.ticketSummaries.start, { scope: "fleet", windowDays: 90 });
    await t.action(internal.ticketSummariesAnalyze.run, { runId });

    // Verify zero PII, zero attachments, zero serial numbers left Nidus!
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const outboundBody = String(fetchSpy.mock.calls[0]![1]?.body);
    expect(outboundBody).not.toContain("private.user@contoso.example");
    expect(outboundBody).not.toContain("secret-customer@contoso.example");
    expect(outboundBody).not.toContain("555-222-3333");
    expect(outboundBody).not.toContain("secret.pdf");
    expect(outboundBody).not.toContain("confidential-screenshot.png");
    expect(outboundBody).not.toContain("SECRET-SERIAL-9999");

    const done = await admin.query(api.ticketSummaries.get, { runId });
    expect(done.status).toBe("ready");
    expect(done.snapshot?.totalTickets).toBe(3);
    expect(done.snapshot?.byModel[0]).toMatchObject({
      label: "Lenovo ThinkPad X1 Carbon",
      ticketCount: 3,
      affectedAssetCount: 2,
      repeatedAssetCount: 1,
      isRecurring: true,
    });
    expect(done.snapshot?.byLocation[0]).toMatchObject({
      label: "HQ Building A",
      ticketCount: 3,
      affectedAssetCount: 2,
      isRecurring: true,
    });
    expect(done.result?.findings).toHaveLength(2);
    // Hallucinated ticket stripped and counts grounded deterministically!
    expect(done.result?.findings[0]!.ticketIds).toEqual([t1, t2, t3]);
    expect(done.result?.findings[0]!.ticketCount).toBe(3);
    expect(done.result?.findings[0]!.observations.length).toBeGreaterThan(0);
    expect(done.result?.findings[0]!.suggestedCauses.length).toBeGreaterThan(0);
    // Clickable portal link hydrated locally on read even though omitted from AI payload!
    expect(done.ticketHrefs[t1]).toBe("https://contoso.freshdesk.com/a/tickets/2001");

    // Verify Anthropic provider round-trip too (retrying on Claude preserves counts and grounds results).
    await enableTicketAi(admin, { provider: "anthropic" });
    vi.restoreAllMocks();
    const anthropicSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        id: "msg_ts_1",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [
          {
            type: "text",
            text: JSON.stringify({
              overview: "Three USB-C hardware tickets occurred across two ThinkPad X1 Carbon units.",
              observedFacts: ["3 hardware tickets logged in HQ Building A."],
              suggestedCauses: ["Possible Thunderbolt dock power delivery fault."],
              dataCaveats: [],
              findings: [
                {
                  kind: "model",
                  groupKey: "model:lenovo thinkpad x1 carbon",
                  groupLabel: "Lenovo ThinkPad X1 Carbon",
                  severity: "high",
                  headline: "USB-C dock power failures",
                  ticketIds: [t1, t2, t3],
                  assetIds: [a1, a2],
                  observations: ["3 qualifying hardware tickets recorded."],
                  suggestedCauses: ["Possible dock firmware mismatch."],
                  recommendedChecks: ["Check dock firmware versions."],
                },
              ],
            }),
          },
        ],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 150, output_tokens: 90 },
      }),
    );
    await admin.mutation(api.ticketSummaries.retry, { runId });
    await t.action(internal.ticketSummariesAnalyze.run, { runId });
    expect(anthropicSpy).toHaveBeenCalledTimes(1);
    const afterAnthropic = await admin.query(api.ticketSummaries.get, { runId });
    expect(afterAnthropic.status).toBe("ready");
    expect(afterAnthropic.readBy).toMatch(/^anthropic:/);
    expect(afterAnthropic.result?.findings).toHaveLength(1);
  });

  test("handles sparse single-asset histories and preserves manual notes and finding decisions across provider failures and retries", async () => {
    vi.useFakeTimers();
    const { admin, t } = await bootTwoCompanies();
    await enableTicketAi(admin, { provider: "openai" });

    const assetId = await makeAsset(admin, "LAP-SPARSE");
    const assetDoc = await t.run(async (ctx) => (await ctx.db.get(assetId))!);
    const t1 = await seedTicket(t, {
      tenantId: assetDoc.tenantId,
      assetId,
      externalId: "3001",
      subject: "Intermittent Wi-Fi drop",
      openedAt: Date.now() - 3 * DAY_MS,
    });

    // 1) Initial run fails at provider (503) — manual notes supplied at start MUST survive!
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("Service Unavailable", { status: 503 }));
    const { runId } = await admin.mutation(api.ticketSummaries.start, {
      scope: "asset",
      assetId,
      windowDays: 90,
      manualNotes: "Checked antenna cable manually on Tuesday.",
    });
    await t.action(internal.ticketSummariesAnalyze.run, { runId });

    const failed = await admin.query(api.ticketSummaries.get, { runId });
    expect(failed.status).toBe("failed");
    expect(failed.error).toBeTruthy();
    expect(failed.manualNotes).toBe("Checked antenna cable manually on Tuesday.");
    expect(failed.snapshot?.sparseHistory).toBe(true);
    expect(failed.snapshot?.totalTickets).toBe(1);

    // Technician updates manual notes even while run is failed.
    await admin.mutation(api.ticketSummaries.updateManualNotes, {
      runId,
      manualNotes: "Checked antenna cable manually on Tuesday. Ordered spare Wi-Fi card.",
    });

    // 2) Retry succeeds via mocked OpenAI Responses API — manual notes stay intact!
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        id: "resp_1",
        object: "response",
        created_at: 0,
        status: "completed",
        model: "gpt-5.4",
        output: [
          {
            type: "message",
            id: "msg_1",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_text",
                annotations: [],
                text: JSON.stringify({
                  overview: "Only one Wi-Fi ticket is recorded for LAP-SPARSE in the last 90 days.",
                  observedFacts: ["Ticket #3001 reported intermittent Wi-Fi drops."],
                  suggestedCauses: ["Possible driver glitch or loose wireless module — verify with only 1 ticket recorded."],
                  dataCaveats: [],
                  findings: [
                    {
                      kind: "asset_history",
                      groupKey: `asset:${assetId}`,
                      groupLabel: "LAP-SPARSE",
                      severity: "watch",
                      headline: "Single Wi-Fi connectivity ticket",
                      ticketIds: [t1],
                      assetIds: [assetId],
                      observations: ["1 hardware ticket (#3001) recorded for Wi-Fi drops."],
                      suggestedCauses: ["Possible wireless driver or AP roaming issue."],
                      recommendedChecks: ["Update wireless driver and review AP logs."],
                    },
                  ],
                }),
              },
            ],
          },
        ],
      }),
    );

    await admin.mutation(api.ticketSummaries.retry, { runId });
    await t.action(internal.ticketSummariesAnalyze.run, { runId });

    const recovered = await admin.query(api.ticketSummaries.get, { runId });
    expect(recovered.status).toBe("ready");
    expect(recovered.manualNotes).toBe("Checked antenna cable manually on Tuesday. Ordered spare Wi-Fi card.");
    expect(recovered.result?.dataCaveats.some((c) => /Only 1 linked ticket/.test(c))).toBe(true);
    expect(recovered.result?.findings).toHaveLength(1);

    // Technician records a review decision on the finding; asset status remains untouched!
    const findingId = recovered.result!.findings[0]!.id;
    await admin.mutation(api.ticketSummaries.updateFindingDecision, {
      runId,
      findingId,
      status: "investigating",
      note: "Swapped Wi-Fi driver, monitoring for 2 weeks.",
    });

    const withDecision = await admin.query(api.ticketSummaries.get, { runId });
    expect(withDecision.decisions[findingId]).toMatchObject({
      status: "investigating",
      note: "Swapped Wi-Fi driver, monitoring for 2 weeks.",
    });
    const assetAfter = await admin.query(api.assets.get, { assetId });
    expect(assetAfter.status).toBe("in_stock");
  });
});
