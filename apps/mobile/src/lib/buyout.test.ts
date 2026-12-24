import { describe, expect, it } from "vitest";
import {
  isValidCurrencyCode,
  normalizeCurrencyCode,
  parseNonNegativeMoneyToMinor,
  recentPeriodOptions,
  validateDisposalForm,
  type DisposalFormState,
} from "./buyout";

function baseSale(overrides: Partial<DisposalFormState> = {}): DisposalFormState {
  return {
    method: "resold",
    hasDate: true,
    buyerKind: "person",
    hasPersonBuyer: true,
    buyerHasAccount: false,
    outsideBuyerName: "",
    effectiveBuyerEmail: "alex@example.com",
    priceText: "250.00",
    currency: "USD",
    wipeMethod: "nist_purge",
    wipeConfirmed: true,
    notes: "",
    receiptsEnabled: true,
    requestReceipt: true,
    signInPerson: false,
    assetHeld: false,
    ...overrides,
  };
}

describe("buyout helpers", () => {
  it("parses non-negative money strings into minor units", () => {
    expect(parseNonNegativeMoneyToMinor("0")).toBe(0);
    expect(parseNonNegativeMoneyToMinor("0.00")).toBe(0);
    expect(parseNonNegativeMoneyToMinor("250")).toBe(25000);
    expect(parseNonNegativeMoneyToMinor("$1,299.95")).toBe(129995);
    expect(parseNonNegativeMoneyToMinor("")).toBeNull();
    expect(parseNonNegativeMoneyToMinor("-10")).toBeNull();
    expect(parseNonNegativeMoneyToMinor("12.345")).toBeNull();
    expect(parseNonNegativeMoneyToMinor("abc")).toBeNull();
  });

  it("validates 3-letter currency codes", () => {
    expect(normalizeCurrencyCode(" usd ")).toBe("USD");
    expect(isValidCurrencyCode("usd")).toBe(true);
    expect(isValidCurrencyCode("EUR")).toBe(true);
    expect(isValidCurrencyCode("US")).toBe(false);
    expect(isValidCurrencyCode("123")).toBe(false);
  });

  it("validates resold buyout form requirements", () => {
    expect(validateDisposalForm(baseSale())).toEqual({ ok: true, proceedsMinor: 25000, currency: "USD" });
    expect(validateDisposalForm(baseSale({ priceText: "0" }))).toEqual({ ok: true, proceedsMinor: 0, currency: "USD" });

    // Requires buyer
    expect(validateDisposalForm(baseSale({ hasPersonBuyer: false })).ok).toBe(false);
    expect(validateDisposalForm(baseSale({ buyerKind: "outside", outsideBuyerName: "  " })).ok).toBe(false);
    expect(validateDisposalForm(baseSale({ buyerKind: "outside", outsideBuyerName: "Acme Liquidators" })).ok).toBe(true);

    // Requires wipe confirmation for nist_clear / nist_purge / physical
    expect(validateDisposalForm(baseSale({ wipeMethod: "nist_purge", wipeConfirmed: false })).ok).toBe(false);
    expect(validateDisposalForm(baseSale({ wipeMethod: "nist_clear", wipeConfirmed: false })).ok).toBe(false);
    expect(validateDisposalForm(baseSale({ wipeMethod: "physical", wipeConfirmed: false })).ok).toBe(false);

    // Not applicable needs no confirmation; none requires a note
    expect(validateDisposalForm(baseSale({ wipeMethod: "not_applicable", wipeConfirmed: false })).ok).toBe(true);
    expect(validateDisposalForm(baseSale({ wipeMethod: "none", wipeConfirmed: false, notes: "" })).ok).toBe(false);
    expect(validateDisposalForm(baseSale({ wipeMethod: "none", wipeConfirmed: false, notes: "SSD removed" })).ok).toBe(true);

    // Email link receipt requires an email unless signing in person or buyer has a Nidus account
    expect(validateDisposalForm(baseSale({ buyerHasAccount: false, effectiveBuyerEmail: null, requestReceipt: true, signInPerson: false })).ok).toBe(false);
    expect(validateDisposalForm(baseSale({ buyerHasAccount: true, effectiveBuyerEmail: null, requestReceipt: true, signInPerson: false })).ok).toBe(true);
    expect(validateDisposalForm(baseSale({ buyerHasAccount: false, effectiveBuyerEmail: null, requestReceipt: true, signInPerson: true })).ok).toBe(true);
    expect(validateDisposalForm(baseSale({ buyerHasAccount: false, effectiveBuyerEmail: null, requestReceipt: false })).ok).toBe(true);

    // Held assets cannot be disposed
    expect(validateDisposalForm(baseSale({ assetHeld: true })).ok).toBe(false);
  });

  it("validates non-resold disposals without requiring sale fields", () => {
    const recycled = baseSale({
      method: "recycled",
      hasPersonBuyer: false,
      priceText: "",
      wipeConfirmed: false,
      requestReceipt: false,
    });
    expect(validateDisposalForm(recycled)).toEqual({ ok: true, proceedsMinor: undefined, currency: undefined });
    expect(validateDisposalForm({ ...recycled, priceText: "45.50", currency: "CAD" })).toEqual({
      ok: true,
      proceedsMinor: 4550,
      currency: "CAD",
    });
    expect(validateDisposalForm({ ...recycled, priceText: "-5" }).ok).toBe(false);
  });

  it("builds YYYY-MM period options newest first", () => {
    const options = recentPeriodOptions(3, new Date(2026, 11, 24));
    expect(options.map((o) => o.value)).toEqual(["2026-12", "2026-11", "2026-10"]);
    expect(options[0].label).toContain("2026");
  });
});
