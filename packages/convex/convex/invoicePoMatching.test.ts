/// <reference types="vite/client" />
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

const GEMINI_AI = {
  provider: "gemini",
  model: null,
  invoiceReading: false,
  invoicePoMatching: true,
  apiKey: "test-company-key-12345",
} as const;

type Client = Awaited<ReturnType<typeof bootTwoCompanies>>["admin"];

async function enablePoMatchAi(
  admin: Client,
  overrides: { provider?: "gemini" | "anthropic" | "openai"; invoicePoMatching?: boolean; model?: string | null } = {},
) {
  await admin.mutation(api.ai.save, {
    ...GEMINI_AI,
    provider: overrides.provider ?? "gemini",
    model: overrides.model ?? null,
    invoicePoMatching: overrides.invoicePoMatching ?? true,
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
    id: "msg_test_pomatch",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-4-6",
    content: [{ type: "text", text: JSON.stringify(payload) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 120, output_tokens: 160 },
  });
}

function openAiJson(payload: unknown) {
  return Response.json({
    id: "resp_test_pomatch",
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

async function seedCatalog(admin: Client) {
  const { categoryId } = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
  const { stockItemId } = await admin.mutation(api.stock.create, { sku: "HDMI-2M", name: "HDMI cable" });
  const { locationId } = await admin.mutation(api.locations.create, { name: "HQ Warehouse", code: "HQ", kind: "room" });
  return { categoryId, stockItemId, locationId };
}

async function insertInvoice(
  t: Awaited<ReturnType<typeof bootTwoCompanies>>["t"],
  args: {
    tenantId: Id<"tenants">;
    invoiceNumber: string;
    vendor?: string;
    currency?: string;
    amountMinor?: number;
    invoiceDate?: number;
    hash: string;
  },
) {
  return await t.run((ctx) =>
    ctx.db.insert("invoices", {
      tenantId: args.tenantId,
      invoiceNumber: args.invoiceNumber,
      fileName: `${args.invoiceNumber}.pdf`,
      contentType: "application/pdf",
      fileKey: `t/test/${args.hash}.pdf`,
      contentSha256: args.hash,
      vendor: args.vendor,
      currency: args.currency,
      amountMinor: args.amountMinor,
      invoiceDate: args.invoiceDate ?? Date.UTC(2026, 10, 1),
      searchText: `${args.invoiceNumber} ${args.vendor ?? ""}`.toLowerCase(),
      createdAt: Date.UTC(2026, 10, 1),
    }),
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Invoice-to-PO line matching and discrepancy flags (#221)", () => {
  test("enforces separate opt-in toggle, invoices module, role/PO permissions, tenant isolation, all-locations scope, and loadForRun re-check", async () => {
    vi.useFakeTimers();
    const { admin, other, tech, viewer, t, userId } = await bootTwoCompanies();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network call"));
    const { categoryId, stockItemId, locationId } = await seedCatalog(admin);
    const adminUserId = await userId("ba-admin");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminUserId))!.tenantId);

    // Asset-only PO (tech has assets.write -> allowed) vs mixed asset+stock PO (tech lacks inventory.write -> hidden!)
    const assetOnlyPo = await admin.mutation(api.purchaseOrders.create, {
      number: "PO-ASSET-1",
      vendor: "Acme Hardware",
      expectedDay: "2026-11-20",
      costCenter: "IT",
      currency: "USD",
      lines: [{ categoryId, model: "Latitude 5450", quantity: 2, unitCostMinor: 100000 }],
    });
    const mixedPo = await admin.mutation(api.purchaseOrders.create, {
      number: "PO-MIXED-1",
      vendor: "Acme Hardware",
      expectedDay: "2026-11-20",
      costCenter: "IT",
      currency: "USD",
      lines: [
        { categoryId, model: "Latitude 5450", quantity: 2, unitCostMinor: 100000 },
        { stockItemId, quantity: 5, unitCostMinor: 500 },
      ],
    });
    const invoiceId = await insertInvoice(t, {
      tenantId,
      invoiceNumber: "INV-PERM-1",
      vendor: "Acme Hardware",
      currency: "USD",
      amountMinor: 200000,
      hash: "perm-1",
    });

    // 1) Opt-in toggle is OFF by default even when invoiceReading is ON!
    await admin.mutation(api.ai.save, { ...GEMINI_AI, invoiceReading: true, invoicePoMatching: false });
    expect((await admin.query(api.invoicePoMatching.status, { invoiceId })).enabled).toBe(false);
    await expect(
      admin.mutation(api.invoicePoMatching.start, { invoiceId, generateWithAi: true }),
    ).rejects.toThrow(/Invoice-to-PO matching is off/i);

    // Manual matching still works when AI is off!
    const { runId: techManualId } = await tech.mutation(api.invoicePoMatching.start, {
      invoiceId,
      generateWithAi: false,
    });
    const techRun = await tech.query(api.invoicePoMatching.get, { runId: techManualId });
    // Role restriction: tech only sees asset-only PO, NOT mixedPo containing stock!
    expect(techRun.snapshot?.candidateOrders.map((c) => c.orderId)).toEqual([assetOnlyPo]);
    expect(techRun.snapshot?.candidateOrders.some((c) => c.orderId === mixedPo)).toBe(false);

    // 2) Viewer denied; other company denied.
    await expect(viewer.query(api.invoicePoMatching.status, { invoiceId })).rejects.toThrow(/Missing permission/i);
    await expect(other.query(api.invoicePoMatching.get, { runId: techManualId })).rejects.toThrow(/not found/i);

    // 3) Enable invoicePoMatching and start AI runs for admin & tech, then enforce location scope & loadForRun!
    await enablePoMatchAi(admin, { invoicePoMatching: true });
    const { runId: techAiId } = await tech.mutation(api.invoicePoMatching.start, { invoiceId, generateWithAi: true });
    const { runId: adminAiId } = await admin.mutation(api.invoicePoMatching.start, { invoiceId, generateWithAi: true });

    const techUserId = await userId("ba-tech");
    await admin.mutation(api.companyUsers.setLocationScope, { userId: techUserId, locationIds: [locationId] });
    await expect(tech.query(api.invoicePoMatching.status, { invoiceId })).rejects.toThrow(/all locations|every location/i);
    const deniedByScope = await t.query(internal.invoicePoMatching.loadForRun, { runId: techAiId });
    expect(deniedByScope?.ai).toBeNull();
    expect(deniedByScope?.aiDisabledReason).toMatch(/all-locations/i);

    // 4) Turning off toggle blocks loadForRun BEFORE contacting AI!
    await enablePoMatchAi(admin, { invoicePoMatching: false });
    const deniedByToggle = await t.query(internal.invoicePoMatching.loadForRun, { runId: adminAiId });
    expect(deniedByToggle?.ai).toBeNull();
    expect(deniedByToggle?.aiDisabledReason).toMatch(/Invoice-to-PO matching is off/i);

    // 5) Turning off invoices module blocks queries and loadForRun!
    await enablePoMatchAi(admin, { invoicePoMatching: true });
    await admin.mutation(api.companyModules.save, {
      enabled: ["inventory"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    await expect(admin.query(api.invoicePoMatching.status, { invoiceId })).rejects.toThrow(/Invoices.*turned off/i);
    const deniedByModule = await t.query(internal.invoicePoMatching.loadForRun, { runId: adminAiId });
    expect(deniedByModule?.ai).toBeNull();
    expect(deniedByModule?.aiDisabledReason).toMatch(/Invoices is turned off/i);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("matches verbose extracted lines with Gemini, omits PII/serials, requires approval before linking, and keeps receiving separate", async () => {
    vi.useFakeTimers();
    const { admin, t, userId } = await bootTwoCompanies();
    await enablePoMatchAi(admin, { provider: "gemini", invoicePoMatching: true });
    const { categoryId, stockItemId } = await seedCatalog(admin);
    const adminUserId = await userId("ba-admin");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminUserId))!.tenantId);

    const orderId = await admin.mutation(api.purchaseOrders.create, {
      number: "PO-500",
      vendor: "Acme Corp",
      expectedDay: "2026-11-20",
      costCenter: "Engineering",
      currency: "USD",
      lines: [
        { categoryId, model: "Air M4", quantity: 2, unitCostMinor: 100000 },
        { stockItemId, quantity: 4, unitCostMinor: 500 },
      ],
    });
    const invoiceId = await insertInvoice(t, {
      tenantId,
      invoiceNumber: "INV-500",
      vendor: "Acme Corp",
      currency: "USD",
      amountMinor: 218160, // 202000 merchandise + 16160 tax
      hash: "po-500",
    });

    await admin.mutation(api.invoiceImport.saveDeviceRead, {
      invoiceId,
      readBy: "apple:test",
      read: {
        vendor: "Acme Corp",
        invoiceNumber: "INV-500",
        purchaseOrderNumber: "PO-500",
        invoiceDate: "2026-11-01",
        currency: "USD",
        subtotal: 2020,
        tax: 161.6,
        total: 2181.6,
        lines: [
          {
            description: "Apple MacBook Air M4 16GB Ultrabook",
            kind: "asset",
            quantity: 2,
            unitPrice: 1000,
            lineTotal: 2000,
            manufacturer: "Apple",
            model: "MacBook Air 13",
            partNumber: null,
            serialNumbers: ["SECRET-SN-8888", "SECRET-SN-9999"],
            categoryName: "Laptops",
          },
          {
            description: "High-Speed 2m HDMI Monitor Cable",
            kind: "stock",
            quantity: 4,
            unitPrice: 5,
            lineTotal: 20,
            manufacturer: null,
            model: null,
            partNumber: null,
            serialNumbers: [],
            categoryName: null,
          },
          {
            description: "State Sales Tax 8%",
            kind: "other",
            quantity: 1,
            unitPrice: 161.6,
            lineTotal: 161.6,
            manufacturer: null,
            model: null,
            partNumber: null,
            serialNumbers: [],
            categoryName: null,
          },
        ],
      },
    });

    let outboundBody = "";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      outboundBody = String(init?.body ?? "");
      return geminiJson({
        suggestedOrderId: orderId,
        summary: "Matched verbose MacBook Air and HDMI lines to PO-500.",
        candidateRankings: [{ orderId, confidence: "high", reason: "Exact PO-500 reference and vendor match" }],
        lineMappings: [
          { invoiceLineIndex: 0, poLineIndex: 0, confidence: "high", reason: "MacBook Air M4 matches PO line Air M4" },
          { invoiceLineIndex: 1, poLineIndex: 1, confidence: "high", reason: "HDMI Monitor Cable matches PO HDMI cable" },
        ],
        reviewNotes: ["8% sales tax recorded above PO pre-tax subtotal."],
      });
    });

    const { runId } = await admin.mutation(api.invoicePoMatching.start, { invoiceId, generateWithAi: true });
    await t.action(internal.invoicePoMatchingAnalyze.run, { runId });

    // Privacy check: zero employee emails or raw serial numbers leave the company!
    expect(outboundBody).not.toContain("ada@contoso.example");
    expect(outboundBody).not.toContain("SECRET-SN-8888");
    expect(outboundBody).not.toContain("SECRET-SN-9999");

    const ready = await admin.query(api.invoicePoMatching.get, { runId });
    expect(ready.status).toBe("ready");
    expect(ready.selectedOrderId).toBe(orderId);
    expect(ready.comparison?.amounts.merchandiseMinor).toBe(202000);
    expect(ready.comparison?.amounts.taxMinor).toBe(16160);
    expect(ready.comparison?.merchandiseVarianceMinor).toBe(0);
    // Invoice is NOT linked before explicit approval!
    expect(ready.linkedOrderId).toBeNull();
    expect((await t.run((ctx) => ctx.db.get(invoiceId)))?.purchaseOrderId).toBeUndefined();

    // Approve link (cleanMatch is true because tax_present & ahead-of-receipt with 0 received are info!)
    await admin.mutation(api.invoicePoMatching.approveLink, { runId });

    const approved = await admin.query(api.invoicePoMatching.get, { runId });
    expect(approved.status).toBe("approved");
    expect(approved.linkedOrderId).toBe(orderId);
    expect((await t.run((ctx) => ctx.db.get(invoiceId)))?.purchaseOrderId).toBe(orderId);

    // Receiving stays strictly separate: approving link NEVER creates assets or receives stock!
    expect((await admin.query(api.assets.list, {})).assets).toHaveLength(0);
    expect((await admin.query(api.stock.get, { stockItemId })).balances).toHaveLength(0);
    expect((await admin.query(api.purchaseOrders.get, { orderId })).status).toBe("ordered");
  });

  test("handles split invoices, partial deliveries, overlapping vendor references, and duplicate billing (Anthropic)", async () => {
    vi.useFakeTimers();
    const { admin, t, userId } = await bootTwoCompanies();
    await enablePoMatchAi(admin, { provider: "anthropic", model: "claude-sonnet-4-6", invoicePoMatching: true });
    const { categoryId, stockItemId, locationId } = await seedCatalog(admin);
    const adminUserId = await userId("ba-admin");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminUserId))!.tenantId);

    // Two overlapping POs from the same vendor with overlapping reference prefixes!
    const poMain = await admin.mutation(api.purchaseOrders.create, {
      number: "PO-2026-10",
      vendor: "Acme Corp",
      expectedDay: "2026-11-20",
      costCenter: "Ops",
      currency: "USD",
      lines: [
        { categoryId, model: "ThinkPad X1", quantity: 5, unitCostMinor: 100000 },
        { stockItemId, quantity: 10, unitCostMinor: 500 },
      ],
    });
    const poOverlap = await admin.mutation(api.purchaseOrders.create, {
      number: "PO-2026-10A",
      vendor: "Acme Corp",
      expectedDay: "2026-11-25",
      costCenter: "Ops",
      currency: "USD",
      lines: [{ categoryId, model: "ThinkPad X1", quantity: 2, unitCostMinor: 100000 }],
    });

    // Partially receive 2 of 5 laptops on PO-2026-10!
    await admin.mutation(api.purchaseOrders.receive, {
      orderId: poMain,
      revision: 1,
      locationId,
      lines: [
        { quantity: 2, serials: ["SN-TP-1", "SN-TP-2"] },
        { quantity: 0, serials: [] },
      ],
    });

    // Split Invoice 1: bills first 2 laptops ($2,000)
    const inv1 = await insertInvoice(t, {
      tenantId,
      invoiceNumber: "INV-SPLIT-1",
      vendor: "Acme Corp",
      currency: "USD",
      amountMinor: 200000,
      hash: "split-1",
    });
    await admin.mutation(api.invoiceImport.saveDeviceRead, {
      invoiceId: inv1,
      readBy: "apple:test",
      read: {
        vendor: "Acme Corp",
        invoiceNumber: "INV-SPLIT-1",
        purchaseOrderNumber: "PO-2026-10",
        invoiceDate: "2026-11-01",
        currency: "USD",
        total: 2000,
        lines: [
          {
            description: "Lenovo ThinkPad X1 Carbon",
            kind: "asset",
            quantity: 2,
            unitPrice: 1000,
            lineTotal: 2000,
            manufacturer: "Lenovo",
            model: "ThinkPad X1",
            partNumber: null,
            serialNumbers: ["SN-TP-1", "SN-TP-2"],
            categoryName: "Laptops",
          },
        ],
      },
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      anthropicJson({
        suggestedOrderId: poMain,
        summary: "Matched Split Invoice 1 to PO-2026-10 (overlapping PO-2026-10A also open).",
        candidateRankings: [
          { orderId: poMain, confidence: "high", reason: "Exact PO-2026-10 match" },
          { orderId: poOverlap, confidence: "medium", reason: "Overlapping PO-2026-10A from same vendor" },
        ],
        lineMappings: [{ invoiceLineIndex: 0, poLineIndex: 0, confidence: "high", reason: "ThinkPad X1 match" }],
        reviewNotes: ["Overlapping PO-2026-10A exists for Acme Corp."],
      }),
    );

    const { runId: run1 } = await admin.mutation(api.invoicePoMatching.start, { invoiceId: inv1, generateWithAi: true });
    await t.action(internal.invoicePoMatchingAnalyze.run, { runId: run1 });

    const r1 = await admin.query(api.invoicePoMatching.get, { runId: run1 });
    expect(r1.comparison?.overlappingCandidateIds).toContain(poOverlap);
    expect(r1.comparison?.discrepancies.some((d) => d.kind === "overlapping_vendor_reference")).toBe(true);
    // Discrepancies require explicit acknowledgment before linking!
    await expect(admin.mutation(api.invoicePoMatching.approveLink, { runId: run1 })).rejects.toThrow(/acknowledge/i);
    await admin.mutation(api.invoicePoMatching.approveLink, { runId: run1, acknowledgeDiscrepancies: true });

    // Split Invoice 2: bills remaining 3 laptops + 10 cables ($3,050)
    const inv2 = await insertInvoice(t, {
      tenantId,
      invoiceNumber: "INV-SPLIT-2",
      vendor: "Acme Corp",
      currency: "USD",
      amountMinor: 305000,
      hash: "split-2",
    });
    await admin.mutation(api.invoiceImport.saveDeviceRead, {
      invoiceId: inv2,
      readBy: "apple:test",
      read: {
        vendor: "Acme Corp",
        invoiceNumber: "INV-SPLIT-2",
        purchaseOrderNumber: "PO-2026-10",
        invoiceDate: "2026-11-05",
        currency: "USD",
        total: 3050,
        lines: [
          {
            description: "ThinkPad X1",
            kind: "asset",
            quantity: 3,
            unitPrice: 1000,
            lineTotal: 3000,
            manufacturer: "Lenovo",
            model: "ThinkPad X1",
            partNumber: null,
            serialNumbers: ["SN-TP-3", "SN-TP-4", "SN-TP-5"],
            categoryName: "Laptops",
          },
          {
            description: "HDMI cable",
            kind: "stock",
            quantity: 10,
            unitPrice: 5,
            lineTotal: 50,
            manufacturer: null,
            model: null,
            partNumber: "HDMI-2M",
            serialNumbers: [],
            categoryName: null,
          },
        ],
      },
    });

    const { runId: run2 } = await admin.mutation(api.invoicePoMatching.start, {
      invoiceId: inv2,
      generateWithAi: false,
      selectedOrderId: poMain,
    });
    const r2 = await admin.query(api.invoicePoMatching.get, { runId: run2 });
    expect(r2.comparison?.isSplitInvoice).toBe(true);
    expect(r2.comparison?.priorLinkedInvoiceCount).toBe(1);
    expect(r2.comparison?.cumulativeBilledMerchandiseMinor).toBe(505000);
    expect(r2.comparison?.cumulativeVarianceMinor).toBe(0);
    // Partial delivery flagged because only 2/5 laptops have been received so far!
    expect(r2.comparison?.discrepancies.some((d) => d.kind === "partial_delivery")).toBe(true);

    await admin.mutation(api.invoicePoMatching.approveLink, { runId: run2, acknowledgeDiscrepancies: true });
    // PO now cleanly tracks BOTH split invoices!
    const poDetail = await admin.query(api.purchaseOrders.get, { orderId: poMain });
    expect(poDetail.linkedInvoices).toHaveLength(2);

    // Duplicate Invoice 3: same vendor, amount ($2,000), and overlapping serial SN-TP-1 as Split Invoice 1!
    const invDup = await insertInvoice(t, {
      tenantId,
      invoiceNumber: "INV-SPLIT-1-DUP",
      vendor: "Acme Corp",
      currency: "USD",
      amountMinor: 200000,
      hash: "dup-3",
    });
    await admin.mutation(api.invoiceImport.saveDeviceRead, {
      invoiceId: invDup,
      readBy: "apple:test",
      read: {
        vendor: "Acme Corp",
        invoiceNumber: "INV-SPLIT-1-DUP",
        purchaseOrderNumber: "PO-2026-10",
        invoiceDate: "2026-11-06",
        currency: "USD",
        total: 2000,
        lines: [
          {
            description: "ThinkPad X1",
            kind: "asset",
            quantity: 2,
            unitPrice: 1000,
            lineTotal: 2000,
            manufacturer: "Lenovo",
            model: "ThinkPad X1",
            partNumber: null,
            serialNumbers: ["SN-TP-1"],
            categoryName: "Laptops",
          },
        ],
      },
    });
    const { runId: runDup } = await admin.mutation(api.invoicePoMatching.start, {
      invoiceId: invDup,
      generateWithAi: false,
      selectedOrderId: poMain,
    });
    const rDup = await admin.query(api.invoicePoMatching.get, { runId: runDup });
    expect(rDup.snapshot?.duplicateSignals.length).toBeGreaterThanOrEqual(1);
    expect(rDup.comparison?.discrepancies.some((d) => d.kind === "over_invoiced" && d.severity === "high")).toBe(true);
    expect(
      rDup.comparison?.discrepancies.some((d) => d.kind === "possible_duplicate_billing" && d.severity === "high"),
    ).toBe(true);
  });

  test("preserves manual overrides and notes across provider failure and OpenAI retry until applyAiSuggestions", async () => {
    vi.useFakeTimers();
    const { admin, t, userId } = await bootTwoCompanies();
    await enablePoMatchAi(admin, { provider: "openai", model: "gpt-5.4", invoicePoMatching: true });
    const { categoryId, stockItemId } = await seedCatalog(admin);
    const adminUserId = await userId("ba-admin");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminUserId))!.tenantId);

    const po1 = await admin.mutation(api.purchaseOrders.create, {
      number: "PO-FAIL-1",
      vendor: "Beta Supply",
      expectedDay: "2026-11-20",
      costCenter: "IT",
      currency: "USD",
      lines: [
        { categoryId, model: "ProBook 450", quantity: 1, unitCostMinor: 90000 },
        { stockItemId, quantity: 2, unitCostMinor: 500 },
      ],
    });
    const invoiceId = await insertInvoice(t, {
      tenantId,
      invoiceNumber: "INV-FAIL-1",
      vendor: "Beta Supply",
      currency: "USD",
      amountMinor: 91000,
      hash: "fail-1",
    });
    await admin.mutation(api.invoiceImport.saveDeviceRead, {
      invoiceId,
      readBy: "apple:test",
      read: {
        vendor: "Beta Supply",
        invoiceNumber: "INV-FAIL-1",
        purchaseOrderNumber: "PO-FAIL-1",
        invoiceDate: "2026-11-01",
        currency: "USD",
        total: 910,
        lines: [
          {
            description: "Notebook Computer 15 inch",
            kind: "asset",
            quantity: 1,
            unitPrice: 900,
            lineTotal: 900,
            manufacturer: null,
            model: null,
            partNumber: null,
            serialNumbers: [],
            categoryName: "Laptops",
          },
          {
            description: "Display Cord",
            kind: "stock",
            quantity: 2,
            unitPrice: 5,
            lineTotal: 10,
            manufacturer: null,
            model: null,
            partNumber: null,
            serialNumbers: [],
            categoryName: null,
          },
        ],
      },
    });

    // 1) Provider returns 503 -> failed state, manual notes intact!
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "Service unavailable" } }), { status: 503 }),
    );
    const { runId } = await admin.mutation(api.invoicePoMatching.start, {
      invoiceId,
      generateWithAi: true,
      manualNotes: "Confirmed with AP",
    });
    await t.action(internal.invoicePoMatchingAnalyze.run, { runId });

    const failed = await admin.query(api.invoicePoMatching.get, { runId });
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatch(/503|error/i);
    expect(failed.manualNotes).toBe("Confirmed with AP");

    // 2) User manually maps line 0 -> PO line 0 and leaves line 1 unmatched intentionally.
    await admin.mutation(api.invoicePoMatching.updateReview, {
      runId,
      selectedOrderId: po1,
      mappings: [
        { invoiceLineIndex: 0, poLineIndex: 0, reason: "Verified notebook" },
        { invoiceLineIndex: 1, poLineIndex: null, reason: "Wait on cord verification" },
      ],
      manualNotes: "Keep my manual override note!",
    });

    // 3) Retry with mocked OpenAI succeeding -> MUST NOT overwrite user's manual mappings!
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      openAiJson({
        suggestedOrderId: po1,
        summary: "Matched both lines on retry.",
        candidateRankings: [{ orderId: po1, confidence: "high", reason: "Exact match" }],
        lineMappings: [
          { invoiceLineIndex: 0, poLineIndex: 0, confidence: "high", reason: "AI matched ProBook" },
          { invoiceLineIndex: 1, poLineIndex: 1, confidence: "high", reason: "AI matched HDMI cable" },
        ],
        reviewNotes: [],
      }),
    );
    await admin.mutation(api.invoicePoMatching.retryAi, { runId });
    await t.action(internal.invoicePoMatchingAnalyze.run, { runId });

    const afterRetry = await admin.query(api.invoicePoMatching.get, { runId });
    expect(afterRetry.status).toBe("ready");
    expect(afterRetry.aiResult?.lineMappings[1]?.poLineIndex).toBe(1);
    // Manual override survived retry untouched!
    expect(afterRetry.editedByUser).toBe(true);
    expect(afterRetry.mappings.find((m) => m.invoiceLineIndex === 1)?.poLineIndex).toBeNull();
    expect(afterRetry.manualNotes).toBe("Keep my manual override note!");

    // 4) Explicitly applying AI suggestions copies AI mappings while preserving manualNotes!
    await admin.mutation(api.invoicePoMatching.applyAiSuggestions, { runId });
    const afterApply = await admin.query(api.invoicePoMatching.get, { runId });
    expect(afterApply.mappings.find((m) => m.invoiceLineIndex === 1)?.poLineIndex).toBe(1);
    expect(afterApply.manualNotes).toBe("Keep my manual override note!");
    expect(afterApply.comparison?.cleanMatch).toBe(true);
  });
});
