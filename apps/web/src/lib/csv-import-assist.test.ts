import assert from "node:assert/strict";
import test from "node:test";
import {
  applyCsvMappingAndCleanup,
  buildCsvTargetFields,
  cellOverrideKey,
  csvNeedsMappingOrCleanup,
  defaultManualCsvPlan,
  detectColumnDateFormat,
  extractCsvPreviewSample,
  extractCsvRecords,
  hasLeadingZeros,
  looksLikeScientificNotation,
  normalizeCsvImportSuggestion,
  parseFlexibleDate,
  sanitizeCleanupForTarget,
} from "@itam/shared";

test("extracts arbitrary headers, drops BOM, bounds AI sample to 10 rows, and preserves leading zeros verbatim", () => {
  const rows = Array.from({ length: 15 }, (_, idx) => `00${String(idx + 1).padStart(3, "0")},Laptop ${idx + 1}`);
  const csv = `\ufeff"Tag #","Item Name"\r\n${rows.join("\r\n")}\r\n`;
  const extracted = extractCsvRecords(csv);
  assert.equal(extracted.ok, true);
  if (!extracted.ok) return;

  assert.deepEqual(extracted.headers, ["Tag #", "Item Name"]);
  assert.equal(extracted.rows.length, 15);
  assert.equal(extracted.rows[0]!.cells[0], "00001");

  const sample = extractCsvPreviewSample(extracted);
  assert.equal(sample.totalRows, 15);
  assert.equal(sample.sampleRows.length, 10);
  assert.equal(sample.sampleRows[0]![0], "00001");
  assert.equal(hasLeadingZeros("00001"), true);
  assert.equal(hasLeadingZeros("0042-A"), true);
  assert.equal(hasLeadingZeros("0"), false);
  assert.equal(hasLeadingZeros("0.50"), false);
  assert.equal(looksLikeScientificNotation("1.23E+11"), true);
  assert.equal(looksLikeScientificNotation("00123"), false);
});

test("flags ambiguous headers and resolves competing columns without emitting duplicate targets", () => {
  const csv = [
    "Asset Tag,Tag Number,Date,ID,Type,Name",
    "00100,00100-B,03/15/2026,SN-001,Laptops,MacBook",
  ].join("\n");
  const extracted = extractCsvRecords(csv);
  assert.equal(extracted.ok, true);
  if (!extracted.ok) return;

  const targets = buildCsvTargetFields("assets");
  const plans = defaultManualCsvPlan(extracted, "assets", targets);

  // Exact match "Asset Tag" keeps asset_tag, while competing "Tag Number" is flagged ambiguous and cleared.
  assert.equal(plans[0]!.targetColumn, "asset_tag");
  assert.equal(plans[0]!.confidence, "ambiguous");
  assert.equal(plans[1]!.targetColumn, null);
  assert.equal(plans[1]!.confidence, "ambiguous");
  assert.deepEqual(plans[1]!.suggestedAlternatives, ["asset_tag"]);

  // Generic "Date", "ID", "Type" are flagged ambiguous with plausible alternatives.
  assert.equal(plans[2]!.targetColumn, null);
  assert.equal(plans[2]!.confidence, "ambiguous");
  assert.deepEqual(plans[2]!.suggestedAlternatives, ["purchase_date", "warranty_expires"]);
  assert.equal(plans[3]!.targetColumn, null);
  assert.equal(plans[3]!.confidence, "ambiguous");
  assert.deepEqual(plans[3]!.suggestedAlternatives, ["asset_tag", "serial"]);
  assert.equal(plans[4]!.targetColumn, null);
  assert.equal(plans[4]!.confidence, "ambiguous");
  assert.deepEqual(plans[4]!.suggestedAlternatives, ["category", "ownership"]);
  assert.equal(plans[5]!.targetColumn, "name");
  assert.equal(plans[5]!.confidence, "clear");
});

test("handles differing date formats and refuses to guess ambiguous MM/DD vs DD/MM dates silently", () => {
  // Proven MDY column: 03/25/2026 proves month-first, so 03/04/2026 becomes 2026-03-04.
  assert.equal(detectColumnDateFormat(["03/25/2026", "03/04/2026"]), "mdy");
  const mdy = parseFlexibleDate("03/04/2026", "auto", "mdy");
  assert.equal(mdy.value, "2026-03-04");
  assert.equal(mdy.ambiguous, false);

  // Proven DMY column: 25/03/2026 proves day-first, so 03/04/2026 becomes 2026-04-03.
  assert.equal(detectColumnDateFormat(["25/03/2026", "03/04/2026"]), "dmy");
  const dmy = parseFlexibleDate("03/04/2026", "auto", "dmy");
  assert.equal(dmy.value, "2026-04-03");
  assert.equal(dmy.ambiguous, false);

  // Named months, ISO slashes, and ISO timestamps convert cleanly.
  assert.equal(parseFlexibleDate("Jan 15, 2026", "auto", "month_name").value, "2026-01-15");
  assert.equal(parseFlexibleDate("15-Feb-26", "auto", "month_name").value, "2026-02-15");
  assert.equal(parseFlexibleDate("2026/3/5", "auto", "iso").value, "2026-03-05");
  assert.equal(parseFlexibleDate("2026-03-15T14:30:00Z", "auto", "iso").value, "2026-03-15");

  // Purely ambiguous column (no day > 12): auto mode does NOT guess!
  const inferred = detectColumnDateFormat(["03/04/2026", "05/06/2026"]);
  assert.equal(inferred, "ambiguous");
  const amb = parseFlexibleDate("03/04/2026", "auto", inferred);
  assert.equal(amb.ambiguous, true);
  assert.equal(amb.value, "03/04/2026");
  assert.match(amb.warning ?? "", /Ambiguous date/);

  // normalizeCsvImportSuggestion overrides an AI guess of "mdy" back to "auto" when sample rows cannot prove MDY vs DMY.
  const targets = buildCsvTargetFields("assets");
  const suggestion = normalizeCsvImportSuggestion(
    {
      columns: [
        {
          sourceIndex: 0,
          targetColumn: "purchase_date",
          confidence: "clear",
          dateFormat: "mdy",
          trimWhitespace: true,
        },
      ],
    },
    { headers: ["Bought"], totalRows: 2, sampleRows: [["03/04/2026"], ["05/06/2026"]], rowNumbers: [2, 3] },
    targets,
  );
  assert.equal(suggestion.columns[0]!.cleanup.dateFormat, "auto");
  assert.equal(suggestion.columns[0]!.ambiguousDateCount, 2);
  assert.equal(suggestion.warnings.some((w) => w.includes("MM/DD/YYYY or DD/MM/YYYY")), true);

  // Explicit user override to "dmy" or "mdy" converts cleanly.
  assert.equal(parseFlexibleDate("03/04/2026", "dmy", "ambiguous").value, "2026-04-03");
  assert.equal(parseFlexibleDate("03/04/2026", "mdy", "ambiguous").value, "2026-03-04");
});

test("preserves leading zeros, blocks unsafe numeric cleanups on IDs, cleans currency/enums/serials, flags duplicates, and applies cell overrides", () => {
  const targets = buildCsvTargetFields("assets");

  // Safety invariant: leading-zero-sensitive columns never allow stripCommasWhole or stripCurrency.
  const safeTagCleanup = sanitizeCleanupForTarget(
    "asset_tag",
    { trimWhitespace: true, stripCommasWhole: true, stripCurrency: true, uppercase: true, dateFormat: "mdy" },
    targets,
  );
  assert.deepEqual(safeTagCleanup, {
    trimWhitespace: true,
    dateFormat: "none",
    stripCurrency: false,
    normalizeEnum: false,
    uppercase: true,
    splitSerials: false,
    stripCommasWhole: false,
  });

  const csv = [
    "asset_tag,name,status,purchase_cost,currency,serial,additional_serials",
    ' 00123-a ,Laptop 1,Needs Repair,"$1,299.5",usd,000999,"001, 002"',
    "123-A,Laptop 2,Assigned,($50.00),EUR,1.23E+11,",
    "00123-A,Laptop 3,Available,$800,usd,000999,",
  ].join("\n");
  const extracted = extractCsvRecords(csv);
  assert.equal(extracted.ok, true);
  if (!extracted.ok) return;

  const plans = defaultManualCsvPlan(extracted, "assets", targets).map((plan) =>
    plan.targetColumn === "asset_tag" ? { ...plan, cleanup: { ...plan.cleanup, uppercase: true } } : plan,
  );

  const applied = applyCsvMappingAndCleanup(extracted, "assets", plans, targets, {
    [cellOverrideKey(3, "purchase_cost")]: "50.00",
  });

  // Leading zeros preserved even with trim + uppercase!
  assert.equal(applied.previewRows[0]!.cells[0]!.before, " 00123-a ");
  assert.equal(applied.previewRows[0]!.cells[0]!.after, "00123-A");
  assert.equal(applied.previewRows[0]!.cells[0]!.changed, true);
  // Status normalized ("Needs Repair" -> "in_repair"), while "Assigned" warns instead of silently converting!
  assert.equal(applied.previewRows[0]!.cells[2]!.after, "in_repair");
  assert.match(applied.previewRows[1]!.cells[2]!.warning ?? "", /custody handoff/);
  // Currency stripped ("$1,299.5" -> "1299.50") and manual override on row 3 applied ("50.00")!
  assert.equal(applied.previewRows[0]!.cells[3]!.after, "1299.50");
  assert.equal(applied.previewRows[1]!.cells[3]!.after, "50.00");
  assert.equal(applied.previewRows[1]!.cells[3]!.overridden, true);
  // Currency uppercased, serials split with semicolons preserving leading zeros, scientific notation flagged!
  assert.equal(applied.previewRows[0]!.cells[4]!.after, "USD");
  assert.equal(applied.previewRows[0]!.cells[5]!.after, "000999");
  assert.equal(applied.previewRows[0]!.cells[6]!.after, "001; 002");
  assert.match(applied.previewRows[1]!.cells[5]!.warning ?? "", /scientific notation/);

  // In-file duplicate checks catch exact tag duplicate (rows 2 & 4), near-duplicate leading-zero mismatch (00123-A vs 123-A), and duplicate serial (000999)!
  assert.equal(applied.inFileDuplicates.some((d) => d.kind === "exact_key" && d.rows.includes(2) && d.rows.includes(4)), true);
  assert.equal(applied.inFileDuplicates.some((d) => d.kind === "near_key" && d.rows.includes(2) && d.rows.includes(3)), true);
  assert.equal(applied.inFileDuplicates.some((d) => d.kind === "exact_serial" && d.value === "000999"), true);
});

test("distinguishes stock multi-location rows from duplicate SKU + location rows and checks template readiness", () => {
  const cleanTemplate = "sku,name,location,quantity\r\n00450,Cable,HQ-1,10\r\n00450,Cable,HQ-2,5\r\n";
  assert.equal(csvNeedsMappingOrCleanup("stock", cleanTemplate), false);

  const messyStock = 'Part #,Item Name,Warehouse,Qty\n00450,Cable,HQ-1,"1,000"\n00450,Cable,HQ-1,20\n450,Cable,HQ-2,5\n';
  assert.equal(csvNeedsMappingOrCleanup("stock", messyStock), true);

  const extracted = extractCsvRecords(messyStock);
  assert.equal(extracted.ok, true);
  if (!extracted.ok) return;
  const targets = buildCsvTargetFields("stock");
  const plans = defaultManualCsvPlan(extracted, "stock", targets);
  const applied = applyCsvMappingAndCleanup(extracted, "stock", plans, targets);

  assert.equal(applied.previewRows[0]!.cells[0]!.after, "00450");
  assert.equal(applied.previewRows[0]!.cells[3]!.after, "1000");
  assert.equal(applied.inFileDuplicates.some((d) => d.kind === "stock_sku_location" && d.rows.join(",") === "2,3"), true);
  assert.equal(applied.inFileDuplicates.some((d) => d.kind === "near_key" && d.value === "00450"), true);
});
