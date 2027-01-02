/// <reference types="vite/client" />
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";

const ANTHROPIC_KEY = "sk-ant-hygiene-00001234";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fleet hygiene & ghost-asset detective", () => {
  test("detects unlinked vendors, duplicate serials, missing financials, links vendors, and supports AI review with zero PII", async () => {
    const { t, admin, viewer, other } = await bootTwoCompanies(["reports", "maintenance"]);

    const { vendorId: dellId } = await admin.mutation(api.vendors.create, {
      name: "Dell Technologies",
      kind: "hardware",
      aliases: ["Dell Inc"],
    });

    const a1 = await makeAsset(admin, "HYG-1");
    const a2 = await makeAsset(admin, "HYG-2");
    const d1 = await admin.query(api.assets.get, { assetId: a1 });
    const d2 = await admin.query(api.assets.get, { assetId: a2 });

    // Both share duplicate serial and unlinked vendor string "Dell Inc" (no vendorId) + missing cost/warranty.
    await admin.mutation(api.assets.update, {
      assetId: a1,
      assetTag: d1.assetTag,
      categoryId: d1.categoryId,
      name: "Latitude 1",
      condition: "good",
      status: "in_stock",
      vendor: "Dell Inc",
      serials: [{ serialRaw: "DUP-SER-999", isPrimary: true }],
      customFields: [],
    });
    await admin.mutation(api.assets.update, {
      assetId: a2,
      assetTag: d2.assetTag,
      categoryId: d2.categoryId,
      name: "Latitude 2",
      condition: "good",
      status: "in_stock",
      vendor: "Dell Inc",
      serials: [{ serialRaw: "DUP-SER-999", isPrimary: true }],
      customFields: [],
    });

    // Clear vendorId on a1/a2 to simulate legacy unlinked text.
    await t.run(async (ctx) => {
      await ctx.db.patch(a1, { vendorId: undefined });
      await ctx.db.patch(a2, { vendorId: undefined });
    });

    // Viewer cannot start a hygiene scan.
    await expect(viewer.mutation(api.fleetHygiene.start, { useAi: false })).rejects.toThrow();

    // Deterministic scan runs without AI enabled.
    const det = await admin.mutation(api.fleetHygiene.start, { useAi: false });
    const status = await admin.query(api.fleetHygiene.status, {});
    expect(status.latestRun?.id).toBe(det.runId);
    expect(status.latestRun?.status).toBe("ready");
    const findings = status.latestRun!.snapshot!.findings;
    expect(findings.some((f) => f.kind === "duplicate_serial")).toBe(true);
    expect(findings.some((f) => f.kind === "unlinked_vendor")).toBe(true);
    expect(findings.some((f) => f.kind === "missing_financials")).toBe(true);

    // Decision + manual notes save and isolate tenants.
    const dupFinding = findings.find((f) => f.kind === "duplicate_serial")!;
    await admin.mutation(api.fleetHygiene.setFindingDecision, {
      runId: det.runId,
      findingId: dupFinding.id,
      decision: "resolved",
    });
    await admin.mutation(api.fleetHygiene.saveManualNotes, {
      runId: det.runId,
      notes: "Verified serial stickers in closet.",
    });
    await expect(
      other.mutation(api.fleetHygiene.saveManualNotes, { runId: det.runId, notes: "Hijack" }),
    ).rejects.toThrow(/not found/i);

    // 1-click vendor variant link resolves unlinked vendor strings across both assets.
    const linked = await admin.mutation(api.fleetHygiene.linkVendorVariant, {
      rawVendorName: "Dell Inc",
      vendorId: dellId,
    });
    expect(linked.updated).toBe(2);

    // Enable fleetHygiene AI opt-in and mock Anthropic response; verify ZERO serial numbers or employee names leave tenant.
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      fleetHygiene: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          content: [
            {
              type: "text",
              text: JSON.stringify({
                overview: "Resolve duplicate serial numbers before audit.",
                priorities: [
                  {
                    severity: "high",
                    title: "Fix duplicate serials",
                    rationale: "Two assets share one serial.",
                    findingIds: [dupFinding.id, "bogus:id"],
                    recommendedAction: "Inspect physical stickers.",
                  },
                ],
                vendorNormalizations: [],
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
      const { runId } = await admin.mutation(api.fleetHygiene.start, { useAi: true });
      await t.action(internal.fleetHygieneAnalyze.run, { runId });
    } finally {
      vi.useRealTimers();
    }

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const bodySent = String(fetchSpy.mock.calls[0]?.[1]?.body ?? "");
    expect(bodySent).not.toContain("DUP-SER-999");
    expect(bodySent).not.toContain("HYG-1");

    const afterAi = await admin.query(api.fleetHygiene.status, {});
    expect(afterAi.latestRun?.status).toBe("ready");
    expect(afterAi.latestRun?.aiResult?.overview).toContain("duplicate serial");
    expect(afterAi.latestRun?.aiResult?.priorities[0]?.findingIds).toEqual([dupFinding.id]);
  });
});
