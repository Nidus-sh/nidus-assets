/// <reference types="vite/client" />
import {
  applyCsvMappingAndCleanup,
  cellOverrideKey,
  defaultManualCsvPlan,
  extractCsvPreviewSample,
  extractCsvRecords,
  type RawCsvAssistSuggestion,
} from "@itam/shared";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api, internal } from "./_generated/api";

const ANTHROPIC_KEY = "sk-ant-csvmap-00000001234";
const OPENAI_KEY = "sk-openai-csvmap-000005678";
const GEMINI_KEY = "test-gemini-csvmap-0009876";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AI CSV import mapping and cleanup (#218)", () => {
  test("uses a separate opt-in setting independent of all other AI features", async () => {
    const { admin } = await bootTwoCompanies(["imports", "inventory"]);

    await admin.mutation(api.ai.save, {
      invoiceReading: true,
      contractReading: true,
      saasSavings: true,
      assetPhotoReading: true,
      hardwareReplacements: true,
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
      hardwareReplacements: true,
      askNidus: true,
      csvImportAssist: false,
      enabled: true,
    });
    expect(await admin.query(api.csvImportAssist.status, { kind: "assets" })).toMatchObject({
      enabled: false,
      scopeBlocked: false,
      disabledReason: expect.stringContaining("CSV import mapping and cleanup is off"),
    });
    await expect(
      admin.mutation(api.csvImportAssist.start, {
        kind: "assets",
        headers: ["Tag", "Name"],
        sampleRows: [["00123", "Laptop"]],
        totalRows: 1,
      }),
    ).rejects.toThrow(/CSV import mapping and cleanup is off/);

    // Enabling csvImportAssist alone requires an API key and keeps other features off.
    await admin.mutation(api.ai.removeKey, {});
    await expect(
      admin.mutation(api.ai.save, {
        invoiceReading: false,
        csvImportAssist: true,
        provider: "openai",
        model: null,
      }),
    ).rejects.toThrow(/OpenAI API key/);

    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      csvImportAssist: true,
      provider: "openai",
      model: "gpt-5.4",
      apiKey: OPENAI_KEY,
    });
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      invoiceReading: false,
      contractReading: false,
      saasSavings: false,
      assetPhotoReading: false,
      hardwareReplacements: false,
      askNidus: false,
      csvImportAssist: true,
      enabled: true,
      readBy: "openai:gpt-5.4",
    });
    expect(await admin.query(api.csvImportAssist.status, { kind: "stock" })).toMatchObject({
      enabled: true,
      scopeBlocked: false,
      readBy: "openai:gpt-5.4",
    });

    // Removing the key turns csvImportAssist off as well.
    await admin.mutation(api.ai.removeKey, {});
    expect(await admin.query(api.ai.settings, {})).toMatchObject({
      csvImportAssist: false,
      enabled: false,
      keyLast4: null,
    });
  });

  test("enforces company, module, role, and all-locations restrictions including loadForRun re-check", async () => {
    const { t, admin, tech, viewer, other, userId } = await bootTwoCompanies(["imports", "inventory"]);
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      csvImportAssist: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });

    const { locationId } = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });

    // Viewer lacks assets.write and inventory.write -> rejected across status, start, checkDuplicates.
    await expect(viewer.query(api.csvImportAssist.status, { kind: "assets" })).rejects.toThrow();
    await expect(
      viewer.mutation(api.csvImportAssist.start, {
        kind: "assets",
        headers: ["Tag"],
        sampleRows: [["001"]],
        totalRows: 1,
      }),
    ).rejects.toThrow();
    await expect(
      viewer.query(api.csvImportAssist.checkDuplicates, {
        kind: "assets",
        keys: [{ row: 2, key: "001" }],
      }),
    ).rejects.toThrow();

    // Location-scoped tech is blocked before any data can reach AI!
    const techId = await userId("ba-tech");
    await admin.mutation(api.companyUsers.setLocationScope, {
      userId: techId,
      locationIds: [locationId],
    });
    expect(await tech.query(api.csvImportAssist.status, { kind: "assets" })).toMatchObject({
      enabled: false,
      scopeBlocked: true,
      disabledReason: expect.stringContaining("all locations"),
    });
    await expect(
      tech.mutation(api.csvImportAssist.start, {
        kind: "assets",
        headers: ["Tag"],
        sampleRows: [["001"]],
        totalRows: 1,
      }),
    ).rejects.toThrow(/all locations/i);
    await expect(
      tech.query(api.csvImportAssist.checkDuplicates, {
        kind: "assets",
        keys: [{ row: 2, key: "001" }],
      }),
    ).rejects.toThrow(/all locations/i);

    // Restore all-locations scope for tech -> can start a run, and other company cannot read or retry it.
    await admin.mutation(api.companyUsers.setLocationScope, {
      userId: techId,
      locationIds: [],
    });
    const { runId } = await tech.mutation(api.csvImportAssist.start, {
      kind: "assets",
      fileName: "vendor-sheet.csv",
      headers: ["Tag", "Name"],
      sampleRows: [["00123", "Monitor"]],
      totalRows: 1,
    });
    expect(await other.query(api.csvImportAssist.get, { runId })).toBeNull();
    await expect(other.mutation(api.csvImportAssist.retry, { runId })).rejects.toThrow();

    // Revoking location scope after queuing blocks the provider call inside loadForRun (fetch never called!).
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await admin.mutation(api.companyUsers.setLocationScope, {
      userId: techId,
      locationIds: [locationId],
    });
    await t.action(internal.csvImportAssistAnalyze.run, { runId });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Restore scope and verify turning off the imports module also blocks loadForRun before fetch.
    await admin.mutation(api.companyUsers.setLocationScope, {
      userId: techId,
      locationIds: [],
    });
    const failedRun = await tech.query(api.csvImportAssist.get, { runId });
    expect(failedRun?.status).toBe("failed");
    expect(failedRun?.error).toContain("all locations");

    await tech.mutation(api.csvImportAssist.retry, { runId });
    await admin.mutation(api.companyModules.save, {
      enabled: ["inventory"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    await t.action(internal.csvImportAssistAnalyze.run, { runId });
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(admin.query(api.csvImportAssist.status, { kind: "assets" })).rejects.toThrow();

    // Re-enable imports, then suspend company before run -> loadForRun blocks before fetch.
    await admin.mutation(api.companyModules.save, {
      enabled: ["imports", "inventory"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });
    await tech.mutation(api.csvImportAssist.retry, { runId });
    await t.run(async (ctx) => {
      const runDoc = (await ctx.db.get(runId))!;
      await ctx.db.patch(runDoc.tenantId, { status: "suspended" });
    });
    await t.action(internal.csvImportAssistAnalyze.run, { runId });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("maps messy asset CSV via Anthropic, preserves leading zeros, handles ambiguous headers/dates, flags duplicates, and commits via existing all-or-nothing import", async () => {
    const { t, admin } = await bootTwoCompanies(["imports", "inventory"]);
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      csvImportAssist: true,
      provider: "anthropic",
      model: null,
      apiKey: ANTHROPIC_KEY,
    });

    const { categoryId } = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    await admin.mutation(api.categories.createField, {
      categoryId,
      key: "ram_gb",
      label: "RAM GB",
      fieldType: "number",
      required: false,
    });
    const { locationId } = await admin.mutation(api.locations.create, { name: "HQ", code: "HQ-1", kind: "office" });

    // Existing asset to test privacy (must NOT be sent to AI!) and pre-dry-run duplicate detection.
    await admin.mutation(api.assets.create, {
      assetTag: "123",
      name: "Existing Secret Asset",
      categoryId,
      locationId,
      condition: "good",
      status: "in_stock",
      serials: [{ serialRaw: "SN-TAKEN-99", isPrimary: true }],
      customFields: [],
    });

    // Build a 12-row CSV where row 11 & 12 must NOT be sent to the AI provider (10-row sample cap).
    const messyCsv = [
      "Tag #,Device Name,Category,Date,Bought On,Price,Currency,S/N,Condition,RAM,Site",
      " 00123 ,MacBook Pro 14,Laptops,03/04/2026,03/25/2026,\"$1,299.5\",usd,0009876,Fine,16,HQ-1",
      "00124,ThinkPad X1,Laptops,05/06/2026,Jan 15 2026,$950,USD,SN-TAKEN-99,Brand New,32,HQ-1",
      ...Array.from({ length: 10 }, (_, idx) => {
        const n = String(idx + 3).padStart(5, "0");
        const label = idx >= 8 ? `SECRET_ROW_${idx + 3}` : `Device ${idx + 3}`;
        return `${n},${label},Laptops,07/08/2026,04/18/2026,$800,USD,00SN${n},Good,16,HQ-1`;
      }),
    ].join("\n");

    const extracted = extractCsvRecords(messyCsv);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) throw new Error("parse failed");
    const sample = extractCsvPreviewSample(extracted);
    expect(sample.sampleRows).toHaveLength(10);

    // Mock Anthropic response, including an unsafe attempt to turn on stripCommasWhole on asset_tag
    // (which normalizeCsvImportSuggestion MUST block!) and an ambiguous "Date" column.
    const rawAi: RawCsvAssistSuggestion = {
      summary: "Mapped 10 columns to Nidus asset fields; confirm ambiguous Date column.",
      columns: [
        { sourceIndex: 0, targetColumn: "asset_tag", confidence: "clear", reason: "Tag header", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: true },
        { sourceIndex: 1, targetColumn: "name", confidence: "clear", reason: "Device name", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 2, targetColumn: "category", confidence: "clear", reason: "Category", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 3, targetColumn: null, confidence: "ambiguous", reason: 'Header "Date" could be purchase_date or warranty_expires.', suggestedAlternatives: ["warranty_expires", "purchase_date"], trimWhitespace: true, dateFormat: "auto", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 4, targetColumn: "purchase_date", confidence: "clear", reason: "Bought On", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "mdy", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 5, targetColumn: "purchase_cost", confidence: "clear", reason: "Price", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: true, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 6, targetColumn: "currency", confidence: "clear", reason: "Currency", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: true, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 7, targetColumn: "serial", confidence: "clear", reason: "S/N", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: true },
        { sourceIndex: 8, targetColumn: "condition", confidence: "clear", reason: "Condition", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: true, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 9, targetColumn: "field:ram_gb", confidence: "clear", reason: "RAM custom field", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 10, targetColumn: "location", confidence: "clear", reason: "Site", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
      ],
      warnings: [],
      duplicateHints: [],
    };

    const sentBodies: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.anthropic.com")) {
        sentBodies.push(String(init?.body));
        return Response.json({
          id: "msg_csv_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: JSON.stringify(rawAi) }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 300, output_tokens: 220 },
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const status = await admin.query(api.csvImportAssist.status, { kind: "assets" });
    expect(status.targets.some((field) => field.key === "field:ram_gb")).toBe(true);

    const { runId } = await admin.mutation(api.csvImportAssist.start, {
      kind: "assets",
      fileName: "vendor.csv",
      headers: sample.headers,
      sampleRows: sample.sampleRows,
      totalRows: sample.totalRows,
    });
    await t.action(internal.csvImportAssistAnalyze.run, { runId });

    // Privacy & bounded sample check: rows 11-12 and existing DB assets were NEVER sent to AI!
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).not.toContain("SECRET_ROW_11");
    expect(sentBodies[0]).not.toContain("SECRET_ROW_12");
    expect(sentBodies[0]).not.toContain("Existing Secret Asset");
    expect(sentBodies[0]).toContain("field:ram_gb");
    expect(sentBodies[0]).toContain("00123");

    const run = await admin.query(api.csvImportAssist.get, { runId });
    expect(run?.status).toBe("ready");
    const suggestion = run!.suggestion!;
    expect(suggestion.columns[0]!.cleanup.stripCommasWhole).toBe(false);
    expect(suggestion.columns[7]!.cleanup.stripCommasWhole).toBe(false);
    expect(suggestion.columns[3]!.confidence).toBe("ambiguous");
    expect(suggestion.warnings.some((w) => w.includes("leading zeros"))).toBe(true);

    // User maps ambiguous "Date" column to warranty_expires with explicit DMY override!
    const userPlans = suggestion.columns.map((col) =>
      col.sourceIndex === 3
        ? { ...col, targetColumn: "warranty_expires", confidence: "clear" as const, cleanup: { ...col.cleanup, dateFormat: "dmy" as const } }
        : col,
    );

    const appliedBeforeOverride = applyCsvMappingAndCleanup(extracted, "assets", userPlans, status.targets);
    // Check existing-inventory duplicates BEFORE dry run:
    // - 00123 triggers leading-zero near-duplicate warning against existing tag "123"
    // - SN-TAKEN-99 on row 3 triggers existing_serial conflict error!
    const dupes = await admin.query(api.csvImportAssist.checkDuplicates, {
      kind: "assets",
      keys: appliedBeforeOverride.extractedKeys,
      serials: appliedBeforeOverride.extractedSerials,
    });
    expect(dupes.flags.some((f) => f.kind === "near_key" && f.value === "00123" && f.relatedValue === "123")).toBe(true);
    expect(dupes.flags.some((f) => f.kind === "existing_serial" && f.value === "SN-TAKEN-99")).toBe(true);

    // Feeding unfixed duplicate serial into existing previewAssets & commitAssets preserves all-or-nothing rejection!
    const badPreview = await admin.query(api.imports.previewAssets, {
      csv: appliedBeforeOverride.canonicalCsv,
      fileName: "vendor.csv",
    });
    expect(badPreview.ok).toBe(false);
    expect(badPreview.issues.some((issue) => issue.column === "serial")).toBe(true);
    const badCommit = await admin.mutation(api.imports.commitAssets, {
      csv: appliedBeforeOverride.canonicalCsv,
      fileName: "vendor.csv",
    });
    expect(badCommit.ok).toBe(false);
    // Zero new assets were written!
    const assetsAfterBadCommit = await admin.query(api.assets.list, {});
    expect(assetsAfterBadCommit.assets).toHaveLength(1);

    // User overrides the duplicate serial cell on row 3 before dry run -> passes preview & commits all 12 rows!
    const overrides = { [cellOverrideKey(3, "serial")]: "000NEW-SN-2" };
    const applied = applyCsvMappingAndCleanup(extracted, "assets", userPlans, status.targets, overrides);
    const goodPreview = await admin.query(api.imports.previewAssets, {
      csv: applied.canonicalCsv,
      fileName: "vendor.csv",
    });
    expect(goodPreview.ok).toBe(true);
    expect(goodPreview.created).toBe(12);

    const committed = await admin.mutation(api.imports.commitAssets, {
      csv: applied.canonicalCsv,
      fileName: "vendor.csv",
    });
    expect(committed.ok).toBe(true);
    expect(committed.created).toBe(12);

    // Verify leading zeros, differing dates, currency, and custom fields landed cleanly in Convex!
    const allAssets = await admin.query(api.assets.list, {});
    const first = allAssets.assets.find((a) => a.assetTag === "00123")!;
    expect(first).toBeTruthy();
    const firstDetail = await admin.query(api.assets.get, { assetId: first.id });
    expect(firstDetail.name).toBe("MacBook Pro 14");
    expect(firstDetail.condition).toBe("good");
    expect(firstDetail.purchaseCostMinor).toBe(129950);
    expect(firstDetail.purchaseCurrency).toBe("USD");
    expect(new Date(firstDetail.purchaseDate!).toISOString().slice(0, 10)).toBe("2026-03-25");
    // Ambiguous 03/04/2026 became 2026-04-03 because user picked DMY!
    expect(new Date(firstDetail.warrantyExpiresAt!).toISOString().slice(0, 10)).toBe("2026-04-03");
    expect(firstDetail.serials.map((s) => s.serialRaw)).toContain("0009876");
  });

  test("maps stock CSV with record_field via OpenAI, handles Gemini conflicts, and preserves manual flow on provider failure", async () => {
    const { t, admin } = await bootTwoCompanies(["imports", "inventory"]);
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      csvImportAssist: true,
      provider: "openai",
      model: "gpt-5.4",
      apiKey: OPENAI_KEY,
    });

    await admin.mutation(api.locations.create, { name: "Main Warehouse", code: "WH-1", kind: "room" });
    await admin.mutation(api.recordFields.define, {
      kind: "stockItems",
      key: "bin_code",
      label: "Bin Code",
      fieldType: "text",
      required: false,
      allowedValues: [],
    });

    const stockCsv = [
      "Part #,Item Name,Warehouse,Qty,Bin Code",
      "00450,USB-C Cable 2m,WH-1,\"1,200\",00A-4",
      "00451,HDMI Adapter,WH-1,45,00B-2",
    ].join("\n");
    const extracted = extractCsvRecords(stockCsv);
    if (!extracted.ok) throw new Error("parse failed");
    const sample = extractCsvPreviewSample(extracted);

    // 1) Provider 500 error -> run fails cleanly while manual mapping + previewStock + commitStock still work!
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ error: { message: "Service unavailable" } }, { status: 500 }),
    );
    const { runId } = await admin.mutation(api.csvImportAssist.start, {
      kind: "stock",
      fileName: "stock.csv",
      headers: sample.headers,
      sampleRows: sample.sampleRows,
      totalRows: sample.totalRows,
    });
    await t.action(internal.csvImportAssistAnalyze.run, { runId });
    const failed = await admin.query(api.csvImportAssist.get, { runId });
    expect(failed?.status).toBe("failed");
    expect(failed?.error).toContain("manual mappings are unchanged");

    // Manual baseline mapping works without AI!
    const status = await admin.query(api.csvImportAssist.status, { kind: "stock" });
    expect(status.targets.some((field) => field.key === "record_field:bin_code")).toBe(true);
    const manualPlans = defaultManualCsvPlan(extracted, "stock", status.targets);
    const manualApplied = applyCsvMappingAndCleanup(extracted, "stock", manualPlans, status.targets);
    const manualPreview = await admin.query(api.imports.previewStock, {
      csv: manualApplied.canonicalCsv,
      fileName: "stock.csv",
    });
    expect(manualPreview.ok).toBe(true);
    expect(manualPreview.created).toBe(2);

    // 2) Retry with OpenAI succeeding -> returns clean stock mapping including record_field:bin_code!
    const openAiRaw: RawCsvAssistSuggestion = {
      summary: "Mapped 5 stock columns including custom Bin Code.",
      columns: [
        { sourceIndex: 0, targetColumn: "sku", confidence: "clear", reason: "Part #", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 1, targetColumn: "name", confidence: "clear", reason: "Item Name", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 2, targetColumn: "location", confidence: "clear", reason: "Warehouse", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 3, targetColumn: "quantity", confidence: "clear", reason: "Qty", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: true },
        { sourceIndex: 4, targetColumn: "record_field:bin_code", confidence: "clear", reason: "Bin Code", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
      ],
      warnings: [],
      duplicateHints: [],
    };
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.openai.com")) {
        return Response.json({
          id: "resp_csv_1",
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
              content: [{ type: "output_text", text: JSON.stringify(openAiRaw), annotations: [] }],
            },
          ],
          usage: { input_tokens: 150, output_tokens: 110, total_tokens: 260 },
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    await admin.mutation(api.csvImportAssist.retry, { runId });
    await t.action(internal.csvImportAssistAnalyze.run, { runId });
    const retried = await admin.query(api.csvImportAssist.get, { runId });
    expect(retried?.status).toBe("ready");
    const openAiApplied = applyCsvMappingAndCleanup(extracted, "stock", retried!.suggestion!.columns, status.targets);
    const commitStock = await admin.mutation(api.imports.commitStock, {
      csv: openAiApplied.canonicalCsv,
      fileName: "stock.csv",
    });
    expect(commitStock.ok).toBe(true);
    expect(commitStock.created).toBe(2);

    // Verify SKU "00450" kept its leading zeros and quantity "1,200" imported as 1200!
    const stockList = await admin.query(api.stock.list, {});
    const cable = stockList.items.find((item) => item.sku === "00450")!;
    expect(cable).toBeTruthy();
    expect(cable.onHand).toBe(1200);

    // Existing-stock checkDuplicates flags "00450" as existing_sku!
    const stockDupes = await admin.query(api.csvImportAssist.checkDuplicates, {
      kind: "stock",
      keys: [{ row: 2, key: "00450" }],
    });
    expect(stockDupes.flags.some((f) => f.kind === "existing_sku" && f.value === "00450")).toBe(true);

    // 3) Gemini provider path with conflicting duplicate target claims -> resolved cleanly to ambiguous!
    await admin.mutation(api.ai.save, {
      invoiceReading: false,
      csvImportAssist: true,
      provider: "gemini",
      model: null,
      apiKey: GEMINI_KEY,
    });
    const geminiRaw: RawCsvAssistSuggestion = {
      summary: "Both col 0 and col 1 look like SKU.",
      columns: [
        { sourceIndex: 0, targetColumn: "sku", confidence: "clear", reason: "Primary code", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
        { sourceIndex: 1, targetColumn: "sku", confidence: "clear", reason: "Alt code", suggestedAlternatives: [], trimWhitespace: true, dateFormat: "none", stripCurrency: false, normalizeEnum: false, uppercase: false, splitSerials: false, stripCommasWhole: false },
      ],
      warnings: [],
      duplicateHints: [],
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

    const { runId: geminiRunId } = await admin.mutation(api.csvImportAssist.start, {
      kind: "stock",
      fileName: "two-codes.csv",
      headers: ["Code A", "Code B"],
      sampleRows: [["0010", "0011"]],
      totalRows: 1,
    });
    await t.action(internal.csvImportAssistAnalyze.run, { runId: geminiRunId });
    const geminiResult = await admin.query(api.csvImportAssist.get, { runId: geminiRunId });
    expect(geminiResult?.status).toBe("ready");
    expect(geminiResult?.suggestion?.columns[0]).toMatchObject({ targetColumn: "sku", confidence: "ambiguous" });
    expect(geminiResult?.suggestion?.columns[1]).toMatchObject({
      targetColumn: null,
      confidence: "ambiguous",
      suggestedAlternatives: ["sku"],
    });
  });
});
