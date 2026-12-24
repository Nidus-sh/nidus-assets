import assert from "node:assert/strict";
import test from "node:test";
import {
  buyerPersonArgs,
  combineBudgetTotals,
  isValidEmailAddress,
  parseSalePriceMinor,
  receiptConfirmText,
  receiptHeading,
  validateDisposalDraft,
  type DisposalDraftInput,
} from "./asset-sale.ts";

function baseSaleDraft(overrides: Partial<DisposalDraftInput> = {}): DisposalDraftInput {
  return {
    method: "resold",
    disposedDay: "2026-12-24",
    wipeMethod: "nist_purge",
    wipeConfirmed: true,
    notes: "",
    buyerKind: "person",
    hasBuyerPerson: true,
    buyerName: "",
    buyerEmail: "",
    priceText: "250.00",
    currency: "USD",
    receiptsEnabled: true,
    requestReceipt: true,
    signInPerson: false,
    ...overrides,
  };
}

test("parseSalePriceMinor accepts zero and two-decimal amounts and rejects invalid input", () => {
  assert.deepEqual(parseSalePriceMinor("0"), { ok: true, minor: 0 });
  assert.deepEqual(parseSalePriceMinor("0.00"), { ok: true, minor: 0 });
  assert.deepEqual(parseSalePriceMinor("350"), { ok: true, minor: 35000 });
  assert.deepEqual(parseSalePriceMinor("199.5"), { ok: true, minor: 19950 });
  assert.deepEqual(parseSalePriceMinor("199.99"), { ok: true, minor: 19999 });
  assert.equal(parseSalePriceMinor("").ok, false);
  assert.equal(parseSalePriceMinor("-10").ok, false);
  assert.equal(parseSalePriceMinor("12.345").ok, false);
  assert.equal(parseSalePriceMinor("abc").ok, false);
});

test("validateDisposalDraft enforces buyout rules for resold disposals", () => {
  assert.equal(validateDisposalDraft(baseSaleDraft()), null);

  // Person buyer required when buyerKind is person
  assert.ok(validateDisposalDraft(baseSaleDraft({ hasBuyerPerson: false })));

  // Outside buyer requires a name and an email when emailing a receipt
  assert.ok(validateDisposalDraft(baseSaleDraft({ buyerKind: "outside", buyerName: "   " })));
  assert.ok(
    validateDisposalDraft(
      baseSaleDraft({ buyerKind: "outside", buyerName: "Jane Buyer", buyerEmail: "", requestReceipt: true, signInPerson: false }),
    ),
  );
  // Outside buyer with email passes
  assert.equal(
    validateDisposalDraft(
      baseSaleDraft({ buyerKind: "outside", buyerName: "Jane Buyer", buyerEmail: "jane@example.com", requestReceipt: true, signInPerson: false }),
    ),
    null,
  );
  // Outside buyer without email can still sign in person or skip receipt
  assert.equal(
    validateDisposalDraft(
      baseSaleDraft({ buyerKind: "outside", buyerName: "Jane Buyer", buyerEmail: "", requestReceipt: true, signInPerson: true }),
    ),
    null,
  );
  assert.equal(
    validateDisposalDraft(
      baseSaleDraft({ buyerKind: "outside", buyerName: "Jane Buyer", buyerEmail: "", requestReceipt: false }),
    ),
    null,
  );

  // Wipe confirmation required for wipe methods other than none
  assert.ok(validateDisposalDraft(baseSaleDraft({ wipeMethod: "nist_clear", wipeConfirmed: false })));
  assert.ok(validateDisposalDraft(baseSaleDraft({ wipeMethod: "physical", wipeConfirmed: false })));

  // Wipe "none" requires a note instead of wipe confirmation
  assert.ok(validateDisposalDraft(baseSaleDraft({ wipeMethod: "none", wipeConfirmed: false, notes: "" })));
  assert.equal(validateDisposalDraft(baseSaleDraft({ wipeMethod: "none", wipeConfirmed: false, notes: "No storage drive" })), null);

  // $0 sale is allowed; bad currency or email is rejected
  assert.equal(validateDisposalDraft(baseSaleDraft({ priceText: "0" })), null);
  assert.ok(validateDisposalDraft(baseSaleDraft({ currency: "US" })));
  assert.ok(validateDisposalDraft(baseSaleDraft({ buyerEmail: "not-an-email" })));
});

test("validateDisposalDraft leaves non-resold disposals lightweight", () => {
  assert.equal(
    validateDisposalDraft(
      baseSaleDraft({
        method: "recycled",
        hasBuyerPerson: false,
        buyerName: "",
        priceText: "",
        wipeConfirmed: false,
      }),
    ),
    null,
  );
  assert.ok(validateDisposalDraft(baseSaleDraft({ method: "recycled", wipeMethod: "none", notes: "" })));
});

test("buyerPersonArgs sends only buyerUserId when an Entra-synced user has both IDs", () => {
  assert.deepEqual(buyerPersonArgs({ userId: "u1", personId: "p1" }), { buyerUserId: "u1" });
  assert.deepEqual(buyerPersonArgs({ userId: null, personId: "p1" }), { buyerPersonId: "p1" });
  assert.deepEqual(buyerPersonArgs(null), {});
});

test("receipt copy helpers distinguish sale and handoff receipts", () => {
  assert.equal(receiptHeading("handoff", "Alex"), "Receipt for Alex");
  assert.equal(receiptHeading("sale", "Alex"), "Sale receipt for Alex");
  assert.match(receiptConfirmText("sale"), /purchase/i);
  assert.match(receiptConfirmText("handoff"), /received/i);
  assert.equal(isValidEmailAddress("buyer@example.com"), true);
  assert.equal(isValidEmailAddress("buyer@localhost"), false);
});

test("combineBudgetTotals merges budgets, unassigned spend, and sale proceeds across currencies", () => {
  const totals = combineBudgetTotals(
    [
      { currency: "USD", budgetMinor: 100000, actualMinor: 40000 },
      { currency: "USD", budgetMinor: null, actualMinor: 10000 },
    ],
    [{ currency: "USD", actualMinor: 5000 }],
    [
      { currency: "USD", proceedsMinor: 12500, count: 2 },
      { currency: "EUR", proceedsMinor: 8000, count: 1 },
    ],
  );
  assert.deepEqual(totals, [
    {
      currency: "USD",
      budget: 100000,
      spent: 55000,
      chargedToBudget: 40000,
      unassigned: 5000,
      proceeds: 12500,
      soldCount: 2,
    },
    {
      currency: "EUR",
      budget: 0,
      spent: 0,
      chargedToBudget: 0,
      unassigned: 0,
      proceeds: 8000,
      soldCount: 1,
    },
  ]);
});
