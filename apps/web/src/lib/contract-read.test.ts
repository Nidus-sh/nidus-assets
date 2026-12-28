import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyContractReviewDraft,
  formatSourceCitation,
  hasPdfSignature,
  mergeExtractionIntoContractDraft,
  normalizeContractRead,
  type RawContractRead,
} from "@itam/shared";
import { buildContractSavePayload, contractPdfError, contractReaderLabel } from "./contract-read.ts";

function term<T>(
  value: T | null,
  overrides: Partial<{
    status: "extracted" | "missing" | "ambiguous" | "conflict";
    sourcePage: number | null;
    sourceClause: string | null;
    quote: string | null;
    note: string | null;
    conflicts: Array<{ page: number | null; clause: string | null; quote: string | null }>;
  }> = {},
) {
  return {
    value,
    status: overrides.status ?? (value === null ? ("missing" as const) : ("extracted" as const)),
    sourcePage: overrides.sourcePage ?? (value === null ? null : 1),
    sourceClause: overrides.sourceClause ?? (value === null ? null : "Section 1"),
    quote: overrides.quote ?? null,
    note: overrides.note ?? null,
    conflicts: overrides.conflicts ?? [],
  };
}

function baseRaw(overrides: Partial<RawContractRead> = {}): RawContractRead {
  return {
    isScanned: false,
    documentNotes: [],
    name: term("Dell ProSupport"),
    vendor: term("Dell"),
    kind: term("support"),
    reference: term("MSA-10"),
    coverage: term("Next-business-day onsite hardware support"),
    startDay: term("2026-06-01"),
    endDay: term("2027-05-31"),
    currency: term("usd"),
    cost: term(12500.5),
    billing: term("yearly"),
    autoRenews: term(true),
    noticeDays: term(60),
    ...overrides,
  };
}

test("normalizeContractRead leaves ambiguous, missing, and conflicting terms blank and flags them", () => {
  const result = normalizeContractRead(
    baseRaw({
      isScanned: true,
      vendor: term("Guessed Vendor", { status: "ambiguous", sourcePage: 1, sourceClause: "Header" }),
      endDay: term("2027-12-31", {
        status: "conflict",
        sourcePage: 1,
        sourceClause: "Cover Sheet",
        conflicts: [{ page: 4, clause: "Section 4.1", quote: "Expires June 30, 2027" }],
      }),
      currency: term("$"),
      billing: term("quarterly"),
      noticeDays: term(400),
      autoRenews: term(null, { status: "missing" }),
    }),
  );

  assert.equal(result.isScanned, true);
  assert.equal(result.terms.vendor.value, null);
  assert.equal(result.terms.vendor.status, "ambiguous");
  assert.equal(result.terms.endDay.value, null);
  assert.equal(result.terms.endDay.status, "conflict");
  assert.equal(result.terms.endDay.conflicts.length, 1);
  assert.equal(result.terms.currency.value, null);
  assert.equal(result.terms.currency.status, "ambiguous");
  assert.equal(result.terms.billing.value, null);
  assert.equal(result.terms.billing.status, "ambiguous");
  assert.equal(result.terms.noticeDays.value, null);
  assert.equal(result.terms.noticeDays.status, "ambiguous");
  assert.equal(result.terms.autoRenews.value, null);
  assert.equal(result.terms.autoRenews.status, "missing");
  assert.ok(result.flags.some((f) => f.field === "document"));
  assert.ok(result.flags.some((f) => f.field === "endDay" && f.severity === "conflict"));
  assert.ok(result.flags.some((f) => f.field === "noticeDays" && f.severity === "warning"));
});

test("normalizeContractRead detects inverted dates deterministically", () => {
  const result = normalizeContractRead(
    baseRaw({
      startDay: term("2027-08-01", { sourcePage: 1, sourceClause: "Cover" }),
      endDay: term("2027-01-01", { sourcePage: 3, sourceClause: "Section 3" }),
    }),
  );
  assert.equal(result.terms.startDay.value, null);
  assert.equal(result.terms.startDay.status, "conflict");
  assert.equal(result.terms.endDay.value, null);
  assert.equal(result.terms.endDay.status, "conflict");
  assert.deepEqual(
    result.flags.filter((f) => f.severity === "conflict").map((f) => f.field),
    ["startDay", "endDay"],
  );
});

test("mergeExtractionIntoContractDraft keeps user-edited fields intact and leaves uncertain fields blank", () => {
  const extraction = normalizeContractRead(
    baseRaw({
      noticeDays: term(null, { status: "missing" }),
      autoRenews: term(null, { status: "ambiguous" }),
    }),
  );
  const current = {
    ...emptyContractReviewDraft(),
    name: "My Custom Name",
    vendor: "Hand-Typed Vendor",
  };
  const touched = new Set<"name" | "vendor">(["name", "vendor"]);
  const merged = mergeExtractionIntoContractDraft(current, touched, extraction);

  assert.equal(merged.name, "My Custom Name");
  assert.equal(merged.vendor, "Hand-Typed Vendor");
  assert.equal(merged.kind, "support");
  assert.equal(merged.coverage, "Next-business-day onsite hardware support");
  assert.equal(merged.cost, "12500.50");
  assert.equal(merged.currency, "USD");
  assert.equal(merged.noticeDays, "");
  assert.equal(merged.autoRenews, "");
});

test("buildContractSavePayload requires explicit auto-renewal confirmation and validates dates and money", () => {
  const draft = {
    ...emptyContractReviewDraft(),
    name: "Dell ProSupport",
    kind: "support" as const,
    startDay: "2026-06-01",
    endDay: "2027-05-31",
    noticeDays: "60",
    cost: "12500.50",
    currency: "USD",
    billing: "yearly" as const,
  };
  const unset = buildContractSavePayload(draft);
  assert.equal(unset.ok, false);

  const ok = buildContractSavePayload({ ...draft, autoRenews: "yes" });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.payload.autoRenews, true);
    assert.equal(ok.payload.costMinor, 1250050);
    assert.equal(ok.payload.noticeDays, 60);
  }
});

test("PDF validation, signature check, citations, and reader labels", () => {
  assert.equal(contractPdfError({ name: "msa.pdf", type: "application/pdf", size: 1024 }), null);
  assert.ok(contractPdfError({ name: "photo.png", type: "image/png", size: 1024 }));
  assert.ok(contractPdfError({ name: "empty.pdf", type: "application/pdf", size: 0 }));
  assert.ok(contractPdfError({ name: "huge.pdf", type: "application/pdf", size: 25 * 1024 * 1024 }));

  assert.equal(hasPdfSignature(new TextEncoder().encode("%PDF-1.7\nbody")), true);
  assert.equal(hasPdfSignature(new TextEncoder().encode("<html>not pdf")), false);

  assert.equal(formatSourceCitation({ sourcePage: 3, sourceClause: "Section 4.2" }), "Page 3 · Section 4.2");
  assert.equal(formatSourceCitation({ sourcePage: null, sourceClause: null }), null);
  assert.equal(contractReaderLabel("anthropic:claude-opus-5-5"), "Anthropic (claude-opus-5-5)");
  assert.equal(contractReaderLabel("gemini:gemini-3.5-flash-lite"), "Google Gemini (gemini-3.5-flash-lite)");
});
