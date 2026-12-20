import { computeWarrantyEndFromPurchase, type InvoiceExtraction, type InvoiceExtractionLine } from "@itam/shared";

/** What to do with one invoice line once the person confirms. */
export type LineAction = "create_assets" | "link_assets" | "receive_existing" | "receive_new" | "skip";

export type AssetUnitDraft = { tag: string; serial: string };

/** An existing asset or stock item chosen on a line. `code` is the asset tag or SKU. */
export type PickedItem = { id: string; code: string; name: string };

export type LineMatch = {
  existingAssets: Array<{ serial: string; assetId: string; assetTag: string; name: string }>;
  stockItem: { id: string; sku: string; name: string; exactSku: boolean } | null;
  categoryId: string | null;
};

export type LineDraft = {
  action: LineAction;
  name: string;
  categoryId: string;
  /** create_assets: one row per unit. */
  units: AssetUnitDraft[];
  /** create_assets: optional YYYY-MM-DD warranty end date (from invoice or preset). */
  warrantyExpires: string;
  /** link_assets: existing assets this line covers (serial matches first, then any the person searched for). */
  linkAssets: PickedItem[];
  /** receive_existing: the stock item to receive into. */
  stockItem: PickedItem | null;
  /** receive_new: the new item's SKU. */
  sku: string;
  quantity: string;
  /** Set the stock item's unit cost from the invoice price. */
  setUnitCost: boolean;
};

/** Most units an asset line will lay out for tagging; bigger orders are split by hand. */
export const MAX_ASSET_UNITS = 50;

const SKU = /^[A-Z0-9][A-Z0-9._/-]{0,39}$/;

/** A serial makes a reasonable default tag: unique, and already on the device. */
export function tagFromSerial(serial: string) {
  const tag = serial.trim().toUpperCase().replace(/\s+/g, "-");
  return SKU.test(tag) ? tag : "";
}

export function skuFromPart(partNumber: string | null) {
  if (!partNumber) return "";
  const sku = partNumber.trim().toUpperCase().replace(/\s+/g, "-");
  return SKU.test(sku) ? sku : "";
}

export function lineName(line: InvoiceExtractionLine) {
  const made = [line.manufacturer, line.model].filter(Boolean).join(" ").trim();
  return (made || line.description).slice(0, 120);
}

/** Starting choices for each line, from what was read and what the company already has. */
export function initialDrafts(result: InvoiceExtraction, matches: LineMatch[]): LineDraft[] {
  return result.lines.map((line, index) => {
    const match = matches[index] ?? { existingAssets: [], stockItem: null, categoryId: null };
    const known = new Set(match.existingAssets.map((row) => row.serial));
    const newSerials = line.serialNumbers.filter((serial) => !known.has(serial));
    const count = Math.min(MAX_ASSET_UNITS, Math.max(line.kind === "asset" ? line.quantity - known.size : 0, newSerials.length, 0));
    const units: AssetUnitDraft[] = Array.from({ length: count }, (_, unit) => {
      const serial = newSerials[unit] ?? "";
      return { serial, tag: tagFromSerial(serial) };
    });
    let action: LineAction = "skip";
    if (line.kind === "asset") {
      action = units.length > 0 ? "create_assets" : match.existingAssets.length > 0 ? "link_assets" : "skip";
    } else if (line.kind === "stock") {
      // A name-only match is a suggestion; only an exact SKU is received into by default.
      action = match.stockItem?.exactSku ? "receive_existing" : "receive_new";
    }
    const warrantyMs = computeWarrantyEndFromPurchase({
      purchaseDate: result.invoiceDate,
      warrantyExpires: line.warrantyExpires,
      warrantyMonths: line.warrantyMonths,
    });
    return {
      action,
      name: lineName(line),
      categoryId: match.categoryId ?? "",
      units,
      warrantyExpires: warrantyMs !== null ? new Date(warrantyMs).toISOString().slice(0, 10) : "",
      linkAssets: match.existingAssets.map((row) => ({ id: row.assetId, code: row.assetTag, name: row.name })),
      stockItem: match.stockItem ? { id: match.stockItem.id, code: match.stockItem.sku, name: match.stockItem.name } : null,
      sku: skuFromPart(line.partNumber),
      quantity: String(line.quantity),
      setUnitCost: line.unitPriceMinor !== null,
    };
  });
}

/** Asset unit rows when the person switches a line to "create assets". */
export function unitsFor(line: InvoiceExtractionLine, match: LineMatch | undefined): AssetUnitDraft[] {
  const known = new Set((match?.existingAssets ?? []).map((row) => row.serial));
  const serials = line.serialNumbers.filter((serial) => !known.has(serial));
  const count = Math.min(MAX_ASSET_UNITS, Math.max(line.quantity, serials.length, 1));
  return Array.from({ length: count }, (_, unit) => ({ serial: serials[unit] ?? "", tag: tagFromSerial(serials[unit] ?? "") }));
}

/** What is wrong with a draft before anything is sent, or null when it can go. */
export function draftProblem(draft: LineDraft): string | null {
  if (draft.action === "skip") return null;
  if (draft.action === "link_assets") return draft.linkAssets.length > 0 ? null : "Choose at least one asset to link.";
  if (draft.action === "create_assets") {
    if (!draft.categoryId) return "Choose a category.";
    if (!draft.name.trim()) return "Enter a name.";
    if (draft.units.length === 0) return "Add at least one unit.";
    const tags = draft.units.map((unit) => unit.tag.trim().toUpperCase());
    if (tags.some((tag) => !tag)) return "Every unit needs an asset tag.";
    if (new Set(tags).size !== tags.length) return "Asset tags must be different.";
    return null;
  }
  const quantity = Number(draft.quantity);
  if (!Number.isInteger(quantity) || quantity < 1) return "Quantity must be a whole number of 1 or more.";
  if (draft.action === "receive_existing" && !draft.stockItem) return "Choose a stock item.";
  if (draft.action === "receive_new") {
    if (!SKU.test(draft.sku.trim().toUpperCase())) return "Enter a SKU (letters, digits, . _ / -).";
    if (!draft.name.trim()) return "Enter a name.";
  }
  return null;
}

/** A line the person adds by hand: something the read missed, or an invoice that was never read. */
export function manualLine(kind: "asset" | "stock"): { line: InvoiceExtractionLine; match: LineMatch; draft: LineDraft } {
  return {
    line: {
      description: kind === "asset" ? "Asset added by hand" : "Stock added by hand",
      kind,
      quantity: 1,
      unitPriceMinor: null,
      lineTotalMinor: null,
      manufacturer: null,
      model: null,
      partNumber: null,
      serialNumbers: [],
      categoryName: null,
    },
    match: { existingAssets: [], stockItem: null, categoryId: null },
    draft: {
      action: kind === "asset" ? "create_assets" : "receive_existing",
      name: "",
      categoryId: "",
      units: kind === "asset" ? [{ tag: "", serial: "" }] : [],
      warrantyExpires: "",
      linkAssets: [],
      stockItem: null,
      sku: "",
      quantity: "1",
      setUnitCost: false,
    },
  };
}
