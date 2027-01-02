/// <reference types="vite/client" />
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api, internal } from "./_generated/api";

const OPENAI_KEY = "sk-openai-forecast-00005678";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("stock demand forecasting & replenishment POs", () => {
  test("computes velocity, applies reorder point, drafts replenishment PO, and runs mocked AI brief", async () => {
    const { t, admin, viewer, other } = await bootTwoCompanies(["inventory", "invoices"]);

    const { locationId } = await admin.mutation(api.locations.create, { name: "Main Stockroom", kind: "office" });
    const { stockItemId } = await admin.mutation(api.stock.create, {
      sku: "DOCK-USBC-01",
      name: "USB-C Dock",
      unit: "each",
      reorderPoint: 2,
      unitCostMinor: 12000,
      unitCurrency: "USD",
    });

    // Receive 20 units, then issue 17 units -> 3 on hand with brisk 30d burn velocity.
    await admin.mutation(api.stock.move, {
      stockItemId,
      toLocationId: locationId,
      movementType: "receipt",
      quantity: 20,
    });
    await admin.mutation(api.stock.move, {
      stockItemId,
      fromLocationId: locationId,
      movementType: "issue",
      quantity: 17,
    });

    const live = await admin.query(api.stockForecast.live, { targetCoverDays: 45, defaultLeadTimeDays: 10 });
    expect(live.snapshot.totalSkus).toBe(1);
    const sku = live.snapshot.items[0]!;
    expect(sku.onHand).toBe(3);
    expect(sku.issued30d).toBe(17);
    expect(sku.risk).toBe("critical");
    expect(sku.suggestedOrderQty).toBeGreaterThan(0);

    // Viewer cannot apply reorder points or draft POs.
    await expect(
      viewer.mutation(api.stockForecast.applyReorderPoint, {
        stockItemId,
        reorderPoint: sku.suggestedReorderPoint,
      }),
    ).rejects.toThrow();

    // Admin applies suggested reorder point.
    await admin.mutation(api.stockForecast.applyReorderPoint, {
      stockItemId,
      reorderPoint: sku.suggestedReorderPoint,
    });
    const updatedStock = await admin.query(api.stock.get, { stockItemId });
    expect(updatedStock.reorderPoint).toBe(sku.suggestedReorderPoint);

    // Admin drafts a replenishment PO directly from the forecast.
    const poRes = await admin.mutation(api.stockForecast.createReplenishmentPo, {
      number: "PO-RESTOCK-20270101",
      vendor: "CDW",
      expectedDay: "2027-01-15",
      costCenter: "IT",
      currency: "USD",
      lines: [{ stockItemId, quantity: sku.suggestedOrderQty, unitCostMinor: 12000 }],
    });
    expect(poRes.orderId).toBeTruthy();

    // Incoming PO quantity immediately improves forecast availability.
    const afterPo = await admin.query(api.stockForecast.live, {});
    expect(afterPo.snapshot.items[0]!.incomingPoQty).toBe(sku.suggestedOrderQty);

    // Cross-tenant isolation.
    expect((await other.query(api.stockForecast.live, {})).snapshot.totalSkus).toBe(0);

    // Optional AI analysis with mocked OpenAI response.
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      stockForecasting: true,
      provider: "openai",
      model: null,
      apiKey: OPENAI_KEY,
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          id: "resp_1",
          object: "response",
          status: "completed",
          output: [
            {
              id: "msg_1",
              type: "message",
              role: "assistant",
              status: "completed",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    overview: "USB-C Dock has high burn and an incoming PO covering 45 days.",
                    insights: [
                      {
                        severity: "medium",
                        title: "Monitor CDW delivery",
                        summary: "3 docks remain on hand.",
                        stockItemIds: [stockItemId, "fake_id"],
                        recommendedAction: "Confirm PO delivery date.",
                      },
                    ],
                    caveats: [],
                  }),
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.useFakeTimers();
    try {
      const { runId } = await admin.mutation(api.stockForecast.startAiAnalysis, {});
      await t.action(internal.stockForecastAnalyze.run, { runId });
    } finally {
      vi.useRealTimers();
    }

    const withAi = await admin.query(api.stockForecast.live, {});
    expect(withAi.latestRun?.status).toBe("ready");
    expect(withAi.latestRun?.aiResult?.insights[0]?.stockItemIds).toEqual([stockItemId]);
  });
});
