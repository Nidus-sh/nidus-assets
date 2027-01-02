import { majorToMinor, type InvoiceExtraction } from "./invoiceExtraction";
import { formatMinor } from "./reporting";

export const PURCHASE_STATUS = {
  pending_approval: "Pending approval",
  ordered: "Ordered",
  partial: "Partially received",
  received: "Received",
  cancelled: "Cancelled",
} as const;
export const DELIVERY_ASSET_LIMIT = 25;

export type OrderDraftLine<C extends string = string, S extends string = string> = {
  categoryId?: C;
  model?: string;
  stockItemId?: S;
  name?: string;
  quantity: string;
  cost: string;
};

/** Both editors enter decimal prices. Never turn a blank or malformed price into zero. */
export function orderLineInput<C extends string, S extends string>(line: OrderDraftLine<C, S>) {
  const price = line.cost.trim();
  const unitCostMinor = /^\d+(\.\d{1,2})?$/.test(price) ? majorToMinor(Number(price)) : null;
  if (unitCostMinor === null) throw new Error("Enter each unit cost with up to two decimal places.");
  const quantity = Number(line.quantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1) throw new Error("Enter a positive whole quantity.");
  if (line.stockItemId) return { stockItemId: line.stockItemId, quantity, unitCostMinor };
  if (!line.categoryId || !line.model?.trim()) throw new Error("Choose an asset category and enter the model.");
  return { categoryId: line.categoryId, model: line.model.trim(), quantity, unitCostMinor };
}

export function orderNumber(value: string) {
  return value.trim().replace(/\s+/g, " ").toUpperCase();
}

type Ordered = {
  number: string;
  vendor: string;
  currency: string;
  totalMinor: number;
  lines: { name: string; sku?: string; quantity: number; unitCostMinor: number }[];
};
const key = (text?: string | null) => text?.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "") ?? "";

type InvoiceDetails = { vendor?: string; currency?: string; amountMinor?: number };

export function suggestPurchase(order: Ordered, read: InvoiceExtraction | null, invoice: InvoiceDetails) {
  if (read?.purchaseOrderNumber) return orderNumber(read.purchaseOrderNumber) === order.number;
  const vendor = key(read?.vendor ?? invoice.vendor);
  return (
    !!vendor &&
    vendor === key(order.vendor) &&
    (read?.totalMinor ?? invoice.amountMinor) === order.totalMinor &&
    (read?.currency ?? invoice.currency) === order.currency
  );
}

/** Compare the whole order, not the most recent partial shipment. Split invoice lines can share a SKU. */
export function comparePurchase(order: Ordered, read: InvoiceExtraction | null, invoice: InvoiceDetails) {
  const issues: string[] = [];
  const vendor = read?.vendor ?? invoice.vendor;
  const total = read?.totalMinor ?? invoice.amountMinor;
  const currency = read?.currency ?? invoice.currency;
  const reference = read?.purchaseOrderNumber;
  const sameNumber = !!reference && orderNumber(reference) === order.number;
  if (reference && !sameNumber) issues.push(`Invoice references PO ${reference}.`);
  if (!vendor) issues.push("Vendor missing.");
  else if (key(vendor) !== key(order.vendor)) issues.push(`Invoice vendor is ${vendor}.`);
  if (!currency) issues.push("Currency missing.");
  else if (currency !== order.currency) issues.push(`Invoice currency is ${currency}.`);
  if (total == null) issues.push("Invoice total missing.");
  else if (total !== order.totalMinor)
    issues.push(
      `Invoice total is ${formatMinor(total, currency ?? order.currency)}. Ordered ${formatMinor(order.totalMinor, order.currency)}.`,
    );
  if (!read) issues.push("Read the invoice to compare individual lines.");
  else {
    const quantities = order.lines.map(() => 0);
    for (const item of read.lines) {
      if (item.kind === "other") continue;
      const matches = order.lines.flatMap((line, i) => {
        const code = key(line.sku ?? line.name);
        const identifiers = line.sku
          ? [item.partNumber]
          : [item.model, [item.manufacturer, item.model].filter(Boolean).join(" "), item.partNumber];
        const exact = identifiers.some((value) => key(value) === code);
        const identifier = line.sku ? item.partNumber : item.model;
        const fallback =
          !identifier && (key(item.description) === key(line.name) || (code.length >= 4 && key(item.description).includes(code)));
        return code && (exact || fallback) ? [{ i, exact }] : [];
      });
      const best = matches.some((m) => m.exact) ? matches.filter((m) => m.exact) : matches;
      if (best.length !== 1) {
        issues.push(`Check unmatched invoice line “${item.description}”.`);
        continue;
      }
      const index = best[0]!.i;
      const line = order.lines[index]!;
      quantities[index] = quantities[index]! + item.quantity;
      if (item.unitPriceMinor == null && item.lineTotalMinor == null) issues.push(`${line.name} has no invoice price.`);
      else if (
        (item.unitPriceMinor != null && item.unitPriceMinor !== line.unitCostMinor) ||
        (item.lineTotalMinor != null && item.lineTotalMinor !== line.unitCostMinor * item.quantity)
      ) {
        issues.push(`${line.name} price differs. Ordered ${formatMinor(line.unitCostMinor, order.currency)} each.`);
      }
    }
    order.lines.forEach((line, i) => {
      if (quantities[i] !== line.quantity)
        issues.push(`${line.name} has ${quantities[i]} invoiced and ${line.quantity} ordered.`);
    });
  }
  return { suggested: suggestPurchase(order, read, invoice), issues };
}

export type DeliveryDraft = {
  quantity: string;
  serials: string[];
  fields: Record<string, { type: string; value: string }>;
};
export function deliveryDraft(): DeliveryDraft {
  return { quantity: "", serials: [], fields: {} };
}
export function deliveryInput(line: DeliveryDraft) {
  const serials = line.serials.map((s) => s.trim()).filter(Boolean);
  const customFields = Object.entries(line.fields).flatMap(([key, { type, value }]) => {
    const text = value.trim();
    if (!text) return [];
    const parsed = type === "number" ? Number(text) : type === "boolean" ? text === "true" : text;
    return [{ key, valueJson: JSON.stringify(parsed) }];
  });
  return { quantity: serials.length || Number(line.quantity), serials, customFields };
}
