import { wipeRequiresConfirmation, type BuyerKind, type DisposalMethod, type ReceiptKind, type WipeMethod } from "@itam/shared";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

/** Parse a non-negative amount ("0", "250", "250.50") to minor units. */
export function parseSalePriceMinor(text: string): { ok: true; minor: number } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter the sale price (use 0 for a $0 transfer)." };
  }
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    return { ok: false, error: "Enter the sale price as a number, like 250.00." };
  }
  const [whole, fraction = ""] = trimmed.split(".");
  return { ok: true, minor: Number(whole) * 100 + Number(fraction.padEnd(2, "0")) };
}

export function isValidEmailAddress(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

/**
 * Picks exactly one person identifier for `maintenance.dispose` (XOR contract):
 * prefers `buyerUserId` when an Entra-synced account holder has both IDs.
 */
export function buyerPersonArgs<U extends string, P extends string>(
  person: { userId: U | null; personId: P | null } | null,
): { buyerUserId: U } | { buyerPersonId: P } | Record<string, never> {
  if (!person) return {};
  if (person.userId) return { buyerUserId: person.userId };
  if (person.personId) return { buyerPersonId: person.personId };
  return {};
}

export type DisposalDraftInput = {
  method: DisposalMethod;
  disposedDay: string;
  wipeMethod: WipeMethod;
  wipeConfirmed: boolean;
  notes: string;
  buyerKind: BuyerKind;
  hasBuyerPerson: boolean;
  buyerName: string;
  buyerEmail: string;
  priceText: string;
  currency: string;
  receiptsEnabled: boolean;
  requestReceipt: boolean;
  signInPerson: boolean;
};

/**
 * Validates the disposal/sale form before submitting to `api.maintenance.dispose`.
 * Returns `null` when valid, or a short plain-language message explaining what is missing.
 */
export function validateDisposalDraft(draft: DisposalDraftInput): string | null {
  if (!draft.disposedDay.trim()) {
    return "Enter the disposal date.";
  }
  if (draft.wipeMethod === "none" && !draft.notes.trim()) {
    return "Add a note explaining why the device left without a data wipe.";
  }
  if (draft.method !== "resold") {
    return null;
  }

  if (draft.buyerKind === "person" && !draft.hasBuyerPerson) {
    return "Pick the person buying this asset.";
  }
  if (draft.buyerKind === "outside" && !draft.buyerName.trim()) {
    return "Enter the buyer's name.";
  }
  const email = draft.buyerEmail.trim();
  if (email && !isValidEmailAddress(email)) {
    return "Enter a valid buyer email address.";
  }

  const price = parseSalePriceMinor(draft.priceText);
  if (!price.ok) {
    return price.error;
  }
  if (!CURRENCY_PATTERN.test(draft.currency.trim().toUpperCase())) {
    return "Enter a 3-letter currency code, like USD.";
  }

  if (wipeRequiresConfirmation(draft.wipeMethod) && !draft.wipeConfirmed) {
    return "Confirm that company data was wiped from this device.";
  }

  if (draft.receiptsEnabled && draft.requestReceipt && !draft.signInPerson && draft.buyerKind === "outside" && !email) {
    return "Enter a buyer email to send a signing link, or choose sign on this device.";
  }

  return null;
}

export function receiptConfirmText(kind: ReceiptKind): string {
  return kind === "sale"
    ? "I confirm the purchase of the device listed above on these terms, and I am signing for myself."
    : "I received every item listed above, and I am signing for myself.";
}

export function receiptHeading(kind: ReceiptKind, recipientName: string): string {
  return kind === "sale" ? `Sale receipt for ${recipientName}` : `Receipt for ${recipientName}`;
}

export type BudgetCurrencyTotal = {
  currency: string;
  budget: number;
  spent: number;
  chargedToBudget: number;
  unassigned: number;
  proceeds: number;
  soldCount: number;
};

/** Combines cost-center budgets, unassigned spend, and sale proceeds per currency. */
export function combineBudgetTotals(
  rows: Array<{ currency: string; budgetMinor: number | null; actualMinor: number }>,
  unassigned: Array<{ currency: string; actualMinor: number }>,
  saleProceedsTotals: Array<{ currency: string; proceedsMinor: number; count: number }> = [],
): BudgetCurrencyTotal[] {
  const totals = new Map<string, BudgetCurrencyTotal>();
  const get = (currency: string) => {
    let total = totals.get(currency);
    if (!total) {
      total = { currency, budget: 0, spent: 0, chargedToBudget: 0, unassigned: 0, proceeds: 0, soldCount: 0 };
      totals.set(currency, total);
    }
    return total;
  };
  for (const row of rows) {
    const total = get(row.currency);
    total.spent += row.actualMinor;
    if (row.budgetMinor !== null) {
      total.budget += row.budgetMinor;
      total.chargedToBudget += row.actualMinor;
    }
  }
  for (const row of unassigned) {
    const total = get(row.currency);
    total.spent += row.actualMinor;
    total.unassigned += row.actualMinor;
  }
  for (const row of saleProceedsTotals) {
    const total = get(row.currency);
    total.proceeds += row.proceedsMinor;
    total.soldCount += row.count;
  }
  return [...totals.values()].sort(
    (left, right) => right.budget - left.budget || right.proceeds - left.proceeds || left.currency.localeCompare(right.currency),
  );
}
