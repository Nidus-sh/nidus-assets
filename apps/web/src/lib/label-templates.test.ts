import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_LABEL_TEMPLATE,
  EXTENDED_LABEL_SIZE_IDS,
  EXTENDED_LABEL_SIZES,
  buildCustomLabelSheet,
  buildZplLabels,
  code128Svg,
  encodeCode128B,
  extendedLabelCounts,
  normalizeLabelTemplate,
} from "@itam/shared";

test("encodeCode128B and code128Svg produce valid bars for printable ASCII and reject control chars", () => {
  const encoded = encodeCode128B("LAP-0042");
  assert.ok(encoded && encoded.length > 50);
  const svg = code128Svg("LAP-0042");
  assert.ok(svg && svg.startsWith("<svg") && (svg.includes("<rect") || svg.includes("<path")));

  assert.equal(encodeCode128B(""), null);
  assert.equal(encodeCode128B("BAD\nCODE"), null);
  assert.equal(code128Svg("EMOJI😀"), null);
});

test("buildCustomLabelSheet renders Avery 5160 30-up grid, Brother QL, and custom template fields", () => {
  const avery = buildCustomLabelSheet({
    labels: [
      { payload: "LAP-1", code: "LAP-1", name: "MacBook Pro 14", serial: "SN-991", model: "Apple M4" },
      { payload: "LAP-2", code: "LAP-2", name: "ThinkPad X1", serial: "SN-992", model: "Lenovo Gen 12" },
    ],
    sizeId: "avery_5160",
    copies: 2,
    companyName: "Acme Corp",
    template: {
      ...DEFAULT_LABEL_TEMPLATE,
      defaultSizeId: "avery_5160",
      barcodeKind: "both",
      showTag: true,
      showName: true,
      showSerial: true,
      showModel: true,
      showCompany: true,
      footerText: "If found call IT",
    },
  });
  assert.equal(avery.ok, true);
  if (avery.ok) {
    assert.equal(avery.count, 4);
    assert.equal(avery.pageCount, 1);
    assert.match(avery.html, /8\.5in 11in/);
    assert.match(avery.html, /Acme Corp/);
    assert.match(avery.html, /If found call IT/);
    assert.match(avery.html, /SN-991/);
  }

  const counts = extendedLabelCounts("avery_5160", 16, 2);
  assert.equal(counts.labels, 32);
  assert.equal(counts.pages, 2);
  assert.equal(EXTENDED_LABEL_SIZE_IDS.length, 12);
  assert.equal(EXTENDED_LABEL_SIZES.brother_dk1201.brand, "brother");
});

test("buildZplLabels generates valid ZPL-II with sanitized control markers and supports QR + Code128", () => {
  const res = buildZplLabels({
    labels: [{ payload: "LAP-42", code: "LAP-42", name: "Dell Latitude ^XA~HS", serial: "ABC123" }],
    sizeId: "zebra_2x1",
    copies: 2,
    companyName: "Acme",
    template: normalizeLabelTemplate({
      defaultSizeId: "zebra_2x1",
      barcodeKind: "both",
      showTag: true,
      showName: true,
      showSerial: true,
      showCompany: true,
      footerText: "Return to IT",
    }),
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.count, 2);
    assert.match(res.zpl, /\^XA/);
    assert.match(res.zpl, /\^XZ/);
    assert.match(res.zpl, /\^BQN/);
    assert.match(res.zpl, /\^BCN/);
    assert.match(res.zpl, /\^PQ2/);
    assert.doesNotMatch(res.zpl, /Dell Latitude \^XA/);
  }
});
