import {
  DEFAULT_LABEL_SIZE_ID,
  LABEL_COPIES_MAX,
  LABEL_QR_BORDER,
  LABEL_SHEET_MAX,
  LABEL_SIZE_IDS,
  LABEL_SIZES,
  buildLabelSheet,
  escapeLabelText,
  isLabelSizeId,
  isSafeLabelPayload,
  labelQrSvg,
  labelText,
  type LabelContent,
  type LabelSizeId,
} from "./labelPrint";

/**
 * Multi-printer label printing (DYMO, Zebra ZPL-II, Brother QL, and Avery
 * Letter sheets), Code128-B 1D barcodes, and per-company custom templates.
 *
 * Keeps `LABEL_SIZE_IDS` / `DYMO_PAPERS` unchanged for direct DYMO Connect
 * compatibility while offering extended thermal and sheet stocks alongside them.
 */

export const LABEL_PRINTER_BRANDS = ["dymo", "zebra", "brother", "avery"] as const;
export type LabelPrinterBrand = (typeof LABEL_PRINTER_BRANDS)[number];

export const LABEL_PRINTER_BRAND_LABELS: Record<LabelPrinterBrand, string> = {
  dymo: "DYMO LabelWriter",
  zebra: "Zebra (ZPL / Thermal)",
  brother: "Brother QL",
  avery: "Avery Letter Sheet",
};

export const EXTRA_LABEL_SIZE_IDS = [
  "zebra_2x1",
  "zebra_225x125",
  "zebra_4x2",
  "brother_dk1201",
  "brother_dk1209",
  "avery_5160",
  "avery_5163",
] as const;
export type ExtraLabelSizeId = (typeof EXTRA_LABEL_SIZE_IDS)[number];

export const EXTENDED_LABEL_SIZE_IDS = [...LABEL_SIZE_IDS, ...EXTRA_LABEL_SIZE_IDS] as const;
export type ExtendedLabelSizeId = (typeof EXTENDED_LABEL_SIZE_IDS)[number];

export type AveryGridSpec = {
  pageWidthIn: number;
  pageHeightIn: number;
  cols: number;
  rows: number;
  marginTopIn: number;
  marginLeftIn: number;
  colGapIn: number;
  rowGapIn: number;
};

export type ExtendedLabelSize = {
  id: ExtendedLabelSizeId;
  brand: LabelPrinterBrand;
  name: string;
  nominal: string;
  widthIn: number;
  heightIn: number;
  supportsZpl?: boolean;
  sheet?: AveryGridSpec;
};

export const EXTENDED_LABEL_SIZES: Record<ExtendedLabelSizeId, ExtendedLabelSize> = {
  "30334": { ...LABEL_SIZES["30334"], brand: "dymo" },
  "30336": { ...LABEL_SIZES["30336"], brand: "dymo" },
  "30252": { ...LABEL_SIZES["30252"], brand: "dymo" },
  "30347": { ...LABEL_SIZES["30347"], brand: "dymo" },
  "30333": { ...LABEL_SIZES["30333"], brand: "dymo" },
  zebra_2x1: {
    id: "zebra_2x1",
    brand: "zebra",
    name: "Zebra 2×1 Asset",
    nominal: '2" x 1"',
    widthIn: 2,
    heightIn: 1,
    supportsZpl: true,
  },
  zebra_225x125: {
    id: "zebra_225x125",
    brand: "zebra",
    name: "Zebra 2.25×1.25 Standard",
    nominal: '2-1/4" x 1-1/4"',
    widthIn: 2.25,
    heightIn: 1.25,
    supportsZpl: true,
  },
  zebra_4x2: {
    id: "zebra_4x2",
    brand: "zebra",
    name: "Zebra 4×2 Shipping / Bin",
    nominal: '4" x 2"',
    widthIn: 4,
    heightIn: 2,
    supportsZpl: true,
  },
  brother_dk1201: {
    id: "brother_dk1201",
    brand: "brother",
    name: "Brother DK-1201 Standard",
    nominal: '1-1/7" x 3-1/2"',
    widthIn: 3.5,
    heightIn: 1.14,
  },
  brother_dk1209: {
    id: "brother_dk1209",
    brand: "brother",
    name: "Brother DK-1209 Small Address",
    nominal: '1-1/7" x 2-3/7"',
    widthIn: 2.44,
    heightIn: 1.14,
  },
  avery_5160: {
    id: "avery_5160",
    brand: "avery",
    name: "Avery 5160 / 8160 (30-up)",
    nominal: '2-5/8" x 1" (Letter)',
    widthIn: 2.625,
    heightIn: 1,
    sheet: {
      pageWidthIn: 8.5,
      pageHeightIn: 11,
      cols: 3,
      rows: 10,
      marginTopIn: 0.5,
      marginLeftIn: 0.1875,
      colGapIn: 0.125,
      rowGapIn: 0,
    },
  },
  avery_5163: {
    id: "avery_5163",
    brand: "avery",
    name: "Avery 5163 / 8163 (10-up)",
    nominal: '4" x 2" (Letter)',
    widthIn: 4,
    heightIn: 2,
    sheet: {
      pageWidthIn: 8.5,
      pageHeightIn: 11,
      cols: 2,
      rows: 5,
      marginTopIn: 0.5,
      marginLeftIn: 0.15625,
      colGapIn: 0.1875,
      rowGapIn: 0,
    },
  },
};

export function isExtendedLabelSizeId(value: unknown): value is ExtendedLabelSizeId {
  return typeof value === "string" && (EXTENDED_LABEL_SIZE_IDS as readonly string[]).includes(value);
}

export const LABEL_BARCODE_KINDS = ["qr", "code128", "both"] as const;
export type LabelBarcodeKind = (typeof LABEL_BARCODE_KINDS)[number];

export const LABEL_BARCODE_KIND_LABELS: Record<LabelBarcodeKind, string> = {
  qr: "QR code",
  code128: "Code 128 barcode",
  both: "QR + Code 128",
};

export type LabelTemplateConfig = {
  defaultSizeId: ExtendedLabelSizeId;
  barcodeKind: LabelBarcodeKind;
  showTag: boolean;
  showName: boolean;
  showSerial: boolean;
  showModel: boolean;
  showCompany: boolean;
  footerText: string;
};

export const LABEL_FOOTER_MAX = 80;

export const DEFAULT_LABEL_TEMPLATE: LabelTemplateConfig = {
  defaultSizeId: DEFAULT_LABEL_SIZE_ID,
  barcodeKind: "qr",
  showTag: false,
  showName: true,
  showSerial: false,
  showModel: false,
  showCompany: false,
  footerText: "",
};

export function isDefaultMinimalTemplate(template: LabelTemplateConfig | null | undefined): boolean {
  if (!template) return true;
  return (
    template.barcodeKind === "qr" &&
    !template.showTag &&
    template.showName &&
    !template.showSerial &&
    !template.showModel &&
    !template.showCompany &&
    !template.footerText.trim()
  );
}

export function normalizeLabelTemplate(
  raw: Partial<LabelTemplateConfig> | null | undefined,
): LabelTemplateConfig {
  const defaultSizeId = isExtendedLabelSizeId(raw?.defaultSizeId)
    ? raw.defaultSizeId
    : DEFAULT_LABEL_TEMPLATE.defaultSizeId;
  const barcodeKind: LabelBarcodeKind =
    raw?.barcodeKind && (LABEL_BARCODE_KINDS as readonly string[]).includes(raw.barcodeKind)
      ? raw.barcodeKind
      : DEFAULT_LABEL_TEMPLATE.barcodeKind;
  const footerText = (raw?.footerText ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LABEL_FOOTER_MAX);
  return {
    defaultSizeId,
    barcodeKind,
    showTag: Boolean(raw?.showTag),
    showName: raw?.showName !== false,
    showSerial: Boolean(raw?.showSerial),
    showModel: Boolean(raw?.showModel),
    showCompany: Boolean(raw?.showCompany),
    footerText,
  };
}

export type RichLabelContent = LabelContent & {
  serial?: string | null;
  model?: string | null;
};

/* ------------------------------- Code 128-B -------------------------------- */

/** Standard Code 128 bar/space width patterns (indices 0..106). */
const CODE128_PATTERNS: readonly string[] = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

const START_B = 104;
const STOP_CODE = 106;

/** Encodes printable ASCII (32..126) into Code 128-B module widths (bar, space, ...). */
export function encodeCode128B(payload: string): number[] | null {
  if (!payload || payload.length > 80) return null;
  const codes: number[] = [START_B];
  let checksum = START_B;
  for (let i = 0; i < payload.length; i += 1) {
    const ch = payload.charCodeAt(i);
    if (ch < 32 || ch > 126) return null;
    const value = ch - 32;
    codes.push(value);
    checksum += value * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(STOP_CODE);
  const widths: number[] = [];
  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code];
    if (!pattern) return null;
    for (const digit of pattern) {
      widths.push(Number(digit));
    }
  }
  return widths;
}

/** Renders a crisp vector SVG for a Code 128-B barcode. */
export function code128Svg(payload: string, height = 36): string | null {
  if (!isSafeLabelPayload(payload)) return null;
  const widths = encodeCode128B(payload);
  if (!widths) return null;
  const quiet = 10;
  let x = quiet;
  const rects: string[] = [];
  for (let i = 0; i < widths.length; i += 1) {
    const w = widths[i]!;
    if (i % 2 === 0) {
      rects.push(`<rect x="${x}" y="0" width="${w}" height="${height}" fill="#000"/>`);
    }
    x += w;
  }
  const totalWidth = x + quiet;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${height}" preserveAspectRatio="none" shape-rendering="crispEdges">${rects.join("")}</svg>`;
}

/* ----------------------------- HTML label sheets ----------------------------- */

function clampCopies(copies: number | undefined): number {
  if (copies === undefined || !Number.isFinite(copies)) return 1;
  return Math.min(LABEL_COPIES_MAX, Math.max(1, Math.floor(copies)));
}

function cleanLine(value: string | null | undefined, max: number): string {
  const text = (value ?? "").replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export type ExtendedLabelSheet =
  | {
      ok: true;
      html: string;
      sizeId: ExtendedLabelSizeId;
      count: number;
      pageCount: number;
      rejected: string[];
    }
  | { ok: false; error: string; rejected: string[] };

export function extendedLabelCounts(sizeId: ExtendedLabelSizeId, items: number, copies: number) {
  const size = EXTENDED_LABEL_SIZES[sizeId];
  const total = Math.max(0, Math.floor(items)) * clampCopies(copies);
  if (size.sheet) {
    const perPage = size.sheet.cols * size.sheet.rows;
    return { labels: total, pages: Math.ceil(total / perPage) };
  }
  if (sizeId === "30333") {
    return { labels: total * 2, pages: total };
  }
  return { labels: total, pages: total };
}

function renderCustomLabelInner(
  label: RichLabelContent,
  template: LabelTemplateConfig,
  companyName: string | undefined,
  compact: boolean,
): string {
  const qr = template.barcodeKind !== "code128" ? (labelQrSvg(label.payload, LABEL_QR_BORDER) ?? "") : "";
  const c128 = template.barcodeKind !== "qr" ? (code128Svg(label.payload, 32) ?? "") : "";
  const tagText = cleanLine(label.code ?? label.payload, 48);
  const nameText = cleanLine(label.name, 90);
  const modelText = cleanLine(label.model, 60);
  const serialText = cleanLine(label.serial, 48);
  const companyText = cleanLine(companyName, 48);
  const footerText = cleanLine(template.footerText, LABEL_FOOTER_MAX);

  const lines: string[] = [];
  if (template.showCompany && companyText) {
    lines.push(`<div class="meta company">${escapeLabelText(companyText)}</div>`);
  }
  if (template.showTag && tagText) {
    lines.push(`<div class="tag">${escapeLabelText(tagText)}</div>`);
  }
  if (template.showName && nameText) {
    lines.push(`<div class="name">${escapeLabelText(nameText)}</div>`);
  }
  if (lines.length === 0) {
    lines.push(`<div class="name">${escapeLabelText(labelText(label))}</div>`);
  }
  if (template.showModel && modelText) {
    lines.push(`<div class="meta">${escapeLabelText(modelText)}</div>`);
  }
  if (template.showSerial && serialText) {
    lines.push(`<div class="meta mono">S/N: ${escapeLabelText(serialText)}</div>`);
  }
  if (footerText) {
    lines.push(`<div class="footer">${escapeLabelText(footerText)}</div>`);
  }

  if (template.barcodeKind === "code128") {
    return [
      `<div class="stack${compact ? " compact" : ""}">`,
      `<div class="text-block">${lines.join("")}</div>`,
      `<div class="c128">${c128}</div>`,
      `<div class="c128-caption">${escapeLabelText(label.payload)}</div>`,
      `</div>`,
    ].join("");
  }

  if (template.barcodeKind === "both") {
    return [
      `<div class="both${compact ? " compact" : ""}">`,
      `<div class="top-row"><div class="qr">${qr}</div><div class="text-block">${lines.join("")}</div></div>`,
      `<div class="c128">${c128}</div>`,
      `</div>`,
    ].join("");
  }

  return `<div class="row${compact ? " compact" : ""}"><div class="qr">${qr}</div><div class="text-block">${lines.join("")}</div></div>`;
}

/**
 * Builds a print-ready HTML sheet for DYMO, Zebra, Brother, or Avery Letter
 * stock, applying optional company template fields & barcodes.
 */
export function buildCustomLabelSheet(input: {
  labels: RichLabelContent[];
  sizeId?: ExtendedLabelSizeId;
  copies?: number;
  template?: Partial<LabelTemplateConfig> | null;
  companyName?: string;
  title?: string;
}): ExtendedLabelSheet {
  const template = normalizeLabelTemplate(input.template);
  const sizeId = input.sizeId && isExtendedLabelSizeId(input.sizeId) ? input.sizeId : template.defaultSizeId;

  // Preserve 100% identical output for standard DYMO minimal labels.
  if (isLabelSizeId(sizeId) && isDefaultMinimalTemplate(template)) {
    const base = buildLabelSheet({
      labels: input.labels,
      sizeId: sizeId as LabelSizeId,
      copies: input.copies,
      title: input.title,
    });
    if (!base.ok) return base;
    return {
      ok: true,
      html: base.html,
      sizeId,
      count: base.count,
      pageCount: base.pageCount,
      rejected: base.rejected,
    };
  }

  const copies = clampCopies(input.copies);
  const rejected: string[] = [];
  const valid: RichLabelContent[] = [];
  for (const item of input.labels) {
    if (isSafeLabelPayload(item.payload)) valid.push(item);
    else rejected.push(String(item.payload ?? ""));
  }
  if (valid.length === 0) {
    return {
      ok: false,
      error: "Nothing to print. Labels need a tag, SKU, or location code using letters, numbers, and : . _ / -.",
      rejected,
    };
  }
  if (valid.length * copies > LABEL_SHEET_MAX) {
    return {
      ok: false,
      error: `That is more than ${LABEL_SHEET_MAX} labels. Print fewer copies or fewer labels at a time.`,
      rejected,
    };
  }

  const size = EXTENDED_LABEL_SIZES[sizeId];
  const compact = size.heightIn <= 1.05;
  const cells: string[] = [];
  for (const item of valid) {
    const inner = renderCustomLabelInner(item, template, input.companyName, compact);
    for (let i = 0; i < copies; i += 1) {
      cells.push(inner);
    }
  }

  const title = escapeLabelText(cleanLine(input.title, 80) || "Labels");
  const qrSizeIn = Math.min(size.heightIn * (template.barcodeKind === "both" ? 0.54 : 0.78), size.widthIn * 0.36);

  const sharedCss = `
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html, body { margin: 0; padding: 0; background: #fff; color: #000; font-family: -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif; }
.row { display: flex; align-items: center; gap: 0.08in; width: 100%; height: 100%; overflow: hidden; }
.stack { display: flex; flex-direction: column; justify-content: space-between; width: 100%; height: 100%; overflow: hidden; gap: 0.03in; }
.both { display: flex; flex-direction: column; justify-content: space-between; width: 100%; height: 100%; overflow: hidden; gap: 0.04in; }
.top-row { display: flex; align-items: center; gap: 0.08in; flex: 1 1 auto; min-height: 0; }
.qr { flex: 0 0 ${qrSizeIn.toFixed(3)}in; width: ${qrSizeIn.toFixed(3)}in; height: ${qrSizeIn.toFixed(3)}in; }
.qr svg { display: block; width: 100%; height: 100%; }
.c128 { width: 100%; height: ${compact ? "0.26in" : "0.34in"}; }
.c128 svg { display: block; width: 100%; height: 100%; }
.c128-caption { text-align: center; font: 600 ${compact ? "6.5pt" : "7.5pt"} ui-monospace, Menlo, monospace; letter-spacing: 0.04em; line-height: 1; }
.text-block { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; justify-content: center; gap: 1.5pt; overflow: hidden; }
.company { font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; font-size: ${compact ? "5.5pt" : "6.5pt"}; }
.tag { font: 700 ${compact ? "8.5pt" : "10.5pt"} ui-monospace, Menlo, monospace; line-height: 1.05; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.name { font-weight: 600; font-size: ${compact ? "7.5pt" : "9.5pt"}; line-height: 1.1; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.meta { font-size: ${compact ? "6pt" : "7pt"}; color: #222; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mono { font-family: ui-monospace, Menlo, monospace; }
.footer { font-size: ${compact ? "5.5pt" : "6.5pt"}; color: #444; line-height: 1.05; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`.trim();

  if (size.sheet) {
    const s = size.sheet;
    const perPage = s.cols * s.rows;
    const pages: string[] = [];
    for (let start = 0; start < cells.length; start += perPage) {
      const slice = cells.slice(start, start + perPage);
      const slots = Array.from({ length: perPage }, (_, idx) => `<div class="cell">${slice[idx] ?? ""}</div>`);
      pages.push(`<section class="sheet">${slots.join("")}</section>`);
    }
    const css = `
@page { size: ${s.pageWidthIn}in ${s.pageHeightIn}in; margin: 0; }
${sharedCss}
.sheet { width: ${s.pageWidthIn}in; height: ${s.pageHeightIn}in; padding: ${s.marginTopIn}in ${s.marginLeftIn}in 0 ${s.marginLeftIn}in; display: grid; grid-template-columns: repeat(${s.cols}, ${size.widthIn}in); grid-template-rows: repeat(${s.rows}, ${size.heightIn}in); column-gap: ${s.colGapIn}in; row-gap: ${s.rowGapIn}in; break-after: page; page-break-after: always; overflow: hidden; }
.sheet:last-child { break-after: auto; page-break-after: auto; }
.cell { width: ${size.widthIn}in; height: ${size.heightIn}in; padding: 0.06in 0.09in; overflow: hidden; }
`.trim();
    return {
      ok: true,
      html: `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${css}</style></head><body>${pages.join("")}</body></html>`,
      sizeId,
      count: cells.length,
      pageCount: pages.length,
      rejected,
    };
  }

  const css = `
@page { size: ${size.widthIn}in ${size.heightIn}in; margin: 0; }
${sharedCss}
.label { width: ${size.widthIn}in; height: ${size.heightIn}in; padding: 0.06in 0.08in; overflow: hidden; break-after: page; page-break-after: always; }
.label:last-child { break-after: auto; page-break-after: auto; }
`.trim();
  const body = cells.map((inner) => `<section class="label">${inner}</section>`).join("");
  return {
    ok: true,
    html: `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${css}</style></head><body>${body}</body></html>`,
    sizeId,
    count: cells.length,
    pageCount: cells.length,
    rejected,
  };
}

/* ------------------------------- Zebra ZPL-II ------------------------------- */

function zplSafe(value: string): string {
  // Strip ZPL control prefixes (^ and ~) and non-printable chars so labels cannot inject commands.
  return value.replace(/[\^~\u0000-\u001F\u007F-\u009F]/g, " ").replace(/\s+/g, " ").trim();
}

export type ZplResult =
  | { ok: true; zpl: string; count: number; rejected: string[] }
  | { ok: false; error: string; rejected: string[] };

/**
 * Generates ready-to-print Zebra ZPL-II commands (`^XA ... ^XZ`) for 203 or
 * 300 DPI Zebra thermal printers.
 */
export function buildZplLabels(input: {
  labels: RichLabelContent[];
  sizeId?: ExtendedLabelSizeId;
  copies?: number;
  template?: Partial<LabelTemplateConfig> | null;
  companyName?: string;
  dpi?: 203 | 300;
}): ZplResult {
  const template = normalizeLabelTemplate(input.template);
  const sizeId = input.sizeId && isExtendedLabelSizeId(input.sizeId) ? input.sizeId : "zebra_225x125";
  const size = EXTENDED_LABEL_SIZES[sizeId];
  const dpi = input.dpi === 300 ? 300 : 203;
  const copies = clampCopies(input.copies);

  const rejected: string[] = [];
  const valid: RichLabelContent[] = [];
  for (const item of input.labels) {
    if (isSafeLabelPayload(item.payload)) valid.push(item);
    else rejected.push(String(item.payload ?? ""));
  }
  if (valid.length === 0) {
    return { ok: false, error: "No valid label payloads for ZPL export.", rejected };
  }
  if (valid.length * copies > LABEL_SHEET_MAX) {
    return { ok: false, error: `That is more than ${LABEL_SHEET_MAX} labels.`, rejected };
  }

  const pw = Math.round(size.widthIn * dpi);
  const ll = Math.round(size.heightIn * dpi);
  const pad = Math.round(0.08 * dpi);
  const scale = dpi / 203;
  const qrMag = size.heightIn >= 1.8 ? Math.round(5 * scale) : size.heightIn >= 1.2 ? Math.round(4 * scale) : Math.round(3 * scale);
  const qrBox = Math.round(Math.min(ll - pad * 2, pw * 0.36));

  const blocks: string[] = [];
  for (const item of valid) {
    const lines: string[] = ["^XA", "^CI28", `^PW${pw}`, `^LL${ll}`, "^LH0,0"];
    const payload = zplSafe(item.payload);
    const textLines: Array<{ text: string; fontH: number }> = [];
    if (template.showCompany && input.companyName) {
      textLines.push({ text: zplSafe(cleanLine(input.companyName, 36)).toUpperCase(), fontH: Math.round(16 * scale) });
    }
    if (template.showTag) {
      textLines.push({ text: zplSafe(cleanLine(item.code ?? item.payload, 32)), fontH: Math.round(24 * scale) });
    }
    if (template.showName && item.name) {
      textLines.push({ text: zplSafe(cleanLine(item.name, 42)), fontH: Math.round(22 * scale) });
    }
    if (textLines.length === 0) {
      textLines.push({ text: zplSafe(labelText(item)), fontH: Math.round(22 * scale) });
    }
    if (template.showModel && item.model) {
      textLines.push({ text: zplSafe(cleanLine(item.model, 36)), fontH: Math.round(16 * scale) });
    }
    if (template.showSerial && item.serial) {
      textLines.push({ text: `S/N: ${zplSafe(cleanLine(item.serial, 30))}`, fontH: Math.round(16 * scale) });
    }
    if (template.footerText) {
      textLines.push({ text: zplSafe(template.footerText), fontH: Math.round(15 * scale) });
    }

    if (template.barcodeKind === "code128") {
      let y = pad;
      for (const line of textLines.slice(0, 3)) {
        lines.push(`^FO${pad},${y}^A0N,${line.fontH},${line.fontH}^FB${pw - pad * 2},1,0,L,0^FD${line.text}^FS`);
        y += line.fontH + Math.round(6 * scale);
      }
      const barH = Math.max(Math.round(36 * scale), ll - y - pad - Math.round(24 * scale));
      lines.push(`^BY${Math.max(1, Math.round(1.5 * scale))},2,${barH}`);
      lines.push(`^FO${pad},${Math.max(y, ll - barH - pad - Math.round(22 * scale))}^BCN,${barH},Y,N,N^FD${payload}^FS`);
    } else {
      lines.push(`^FO${pad},${pad}^BQN,2,${qrMag}^FDMA,${payload}^FS`);
      const textX = pad + qrBox + Math.round(8 * scale);
      const textW = Math.max(Math.round(80 * scale), pw - textX - pad);
      let y = pad;
      const maxTextLines = template.barcodeKind === "both" ? 3 : 5;
      for (const line of textLines.slice(0, maxTextLines)) {
        lines.push(`^FO${textX},${y}^A0N,${line.fontH},${line.fontH}^FB${textW},1,0,L,0^FD${line.text}^FS`);
        y += line.fontH + Math.round(6 * scale);
      }
      if (template.barcodeKind === "both") {
        const barH = Math.round(28 * scale);
        const barY = Math.max(y + Math.round(4 * scale), ll - barH - pad);
        lines.push(`^BY1,2,${barH}`);
        lines.push(`^FO${pad},${barY}^BCN,${barH},N,N,N^FD${payload}^FS`);
      }
    }

    if (copies > 1) lines.push(`^PQ${copies}`);
    lines.push("^XZ");
    blocks.push(lines.join("\n"));
  }

  return {
    ok: true,
    zpl: blocks.join("\n\n"),
    count: valid.length * copies,
    rejected,
  };
}
