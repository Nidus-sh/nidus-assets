import {
  type BuyerKind,
  type DisposalMethod,
  type WipeMethod,
  wipeNeedsNote,
  wipeRequiresConfirmation,
} from "@itam/shared";

/**
 * Parses a decimal money input into integer minor units (cents), requiring 0 or more.
 * Returns null for empty, negative, malformed, or overflowing inputs.
 */
export function parseNonNegativeMoneyToMinor(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return null;
  const minor = Math.round(value * 100);
  return Number.isSafeInteger(minor) ? minor : null;
}

export function normalizeCurrencyCode(code: string): string {
  return code.trim().toUpperCase();
}

export function isValidCurrencyCode(code: string): boolean {
  return /^[A-Z]{3}$/.test(normalizeCurrencyCode(code));
}

export type DisposalFormState = {
  method: DisposalMethod;
  hasDate: boolean;
  buyerKind: BuyerKind;
  hasPersonBuyer: boolean;
  buyerHasAccount: boolean;
  outsideBuyerName: string;
  effectiveBuyerEmail: string | null;
  priceText: string;
  currency: string;
  wipeMethod: WipeMethod;
  wipeConfirmed: boolean;
  notes: string;
  receiptsEnabled: boolean;
  requestReceipt: boolean;
  signInPerson: boolean;
  assetHeld: boolean;
};

export type DisposalFormCheck =
  | { ok: true; proceedsMinor: number | undefined; currency: string | undefined }
  | { ok: false; reason: string };

/** Client-side check matching `maintenance.dispose` rules so the Save button and hints stay accurate. */
export function validateDisposalForm(state: DisposalFormState): DisposalFormCheck {
  if (state.assetHeld) return { ok: false, reason: "Return the asset before selling or disposing of it." };
  if (!state.hasDate) return { ok: false, reason: "Choose a date." };
  if (wipeNeedsNote(state.wipeMethod) && !state.notes.trim()) {
    return { ok: false, reason: "Say why the device left without a data wipe." };
  }

  const normalizedCurrency = normalizeCurrencyCode(state.currency);
  const priceTrimmed = state.priceText.trim();

  if (state.method === "resold") {
    if (state.buyerKind === "person" && !state.hasPersonBuyer) {
      return { ok: false, reason: "Choose the person buying this device." };
    }
    if (state.buyerKind === "outside" && !state.outsideBuyerName.trim()) {
      return { ok: false, reason: "Enter the buyer's name." };
    }
    const minor = parseNonNegativeMoneyToMinor(priceTrimmed);
    if (minor === null) {
      return { ok: false, reason: "Enter a sale price of 0 or more." };
    }
    if (!isValidCurrencyCode(normalizedCurrency)) {
      return { ok: false, reason: "Enter a three-letter currency code (e.g. USD)." };
    }
    if (wipeRequiresConfirmation(state.wipeMethod) && !state.wipeConfirmed) {
      return { ok: false, reason: "Confirm the device was wiped before recording the sale." };
    }
    if (
      state.receiptsEnabled &&
      state.requestReceipt &&
      !state.signInPerson &&
      !state.buyerHasAccount &&
      !state.effectiveBuyerEmail?.trim()
    ) {
      return { ok: false, reason: "Add a buyer email to send a sale receipt link, or choose Sign on this device now." };
    }
    return { ok: true, proceedsMinor: minor, currency: normalizedCurrency };
  }

  if (priceTrimmed) {
    const minor = parseNonNegativeMoneyToMinor(priceTrimmed);
    if (minor === null) return { ok: false, reason: "Enter a valid non-negative amount." };
    if (!isValidCurrencyCode(normalizedCurrency)) {
      return { ok: false, reason: "Enter a three-letter currency code (e.g. USD)." };
    }
    return { ok: true, proceedsMinor: minor, currency: normalizedCurrency };
  }

  return { ok: true, proceedsMinor: undefined, currency: undefined };
}

/** Recent `YYYY-MM` periods for export pickers (newest first). */
export function recentPeriodOptions(count = 12, now = new Date()): { value: string; label: string }[] {
  const options: { value: string; label: string }[] = [];
  for (let i = 0; i < count; i += 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const label = date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    options.push({ value, label });
  }
  return options;
}
