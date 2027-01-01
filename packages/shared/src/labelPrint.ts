import { encode, renderSVG } from "uqr";

/**
 * Dymo LabelWriter stock the label printer supports. `widthIn`/`heightIn`
 * are one label as laid out (long edge horizontal, QR on the left);
 * `nominal` is how Dymo lists the size on the box.
 *
 * Most stock is one label across the roll, so the printed page is the label.
 * 30333 is "2-up": two 1/2" x 1" labels sit side by side across the roll and
 * the Dymo driver's 30333 paper size is the 1" x 1" pair. For that stock the
 * page holds `across` labels in portrait columns, each rotated to read
 * landscape once peeled off. 30333 is also `paired`: each page is one item,
 * a QR-only label next to a name label.
 */
export const LABEL_SIZE_IDS = ["30334", "30336", "30252", "30347", "30333"] as const;
export type LabelSizeId = (typeof LABEL_SIZE_IDS)[number];

export type LabelSize = {
  id: LabelSizeId;
  name: string;
  nominal: string;
  widthIn: number;
  heightIn: number;
  /** Labels side by side across the roll (one printed page). Default 1. */
  across?: number;
  /** Tiny stock: wider QR quiet zone and tighter padding. */
  compact?: boolean;
  /**
   * 2-up stock printed as a pair per item: the first label is the QR alone,
   * the second is the name alone. Copies print more pairs.
   */
  paired?: boolean;
};

export const LABEL_SIZES: Record<LabelSizeId, LabelSize> = {
  "30334": {
    id: "30334",
    name: "Dymo 30334 Multipurpose",
    nominal: '2-1/4" x 1-1/4"',
    widthIn: 2.25,
    heightIn: 1.25,
  },
  "30336": {
    id: "30336",
    name: "Dymo 30336 Small multipurpose",
    nominal: '1" x 2-1/8"',
    widthIn: 2.125,
    heightIn: 1,
  },
  "30252": {
    id: "30252",
    name: "Dymo 30252 Address",
    nominal: '1-1/8" x 3-1/2"',
    widthIn: 3.5,
    heightIn: 1.125,
  },
  "30347": {
    id: "30347",
    name: "Dymo 30347 Book spine",
    nominal: '1" x 1-1/2"',
    widthIn: 1.5,
    heightIn: 1,
  },
  "30333": {
    id: "30333",
    name: "Dymo 30333 Extra small (2-up)",
    nominal: '1/2" x 1"',
    widthIn: 1,
    heightIn: 0.5,
    across: 2,
    compact: true,
    paired: true,
  },
};

export const DEFAULT_LABEL_SIZE_ID: LabelSizeId = "30334";
export const LABEL_COPIES_MAX = 50;
export const LABEL_SHEET_MAX = 500;
const POINTS_PER_INCH = 72;

export function isLabelSizeId(value: unknown): value is LabelSizeId {
  return typeof value === "string" && (LABEL_SIZE_IDS as readonly string[]).includes(value);
}

export function labelSizeLabel(id: LabelSizeId) {
  const size = LABEL_SIZES[id];
  return `${size.id} (${size.nominal})`;
}

export function labelsPerPage(id: LabelSizeId) {
  return LABEL_SIZES[id].across ?? 1;
}

/** True when each page is one item's QR label plus its name label. */
export function isPairedLabelSize(id: LabelSizeId) {
  return LABEL_SIZES[id].paired === true;
}

/** Printed pages and physical labels for `items` labels at `copies` each. */
export function labelSheetCounts(id: LabelSizeId, items: number, copies: number) {
  const across = labelsPerPage(id);
  const total = Math.max(0, Math.floor(items)) * clampCopies(copies);
  if (isPairedLabelSize(id)) {
    return { pages: total, labels: total * across };
  }
  return { pages: Math.ceil(total / across), labels: total };
}

/**
 * The printed page in inches. One-across stock prints landscape at the label
 * size. 2-up stock prints the driver's portrait page: `across` label heights
 * wide (across the print head) by one label width tall (along the feed).
 */
export function labelPageInches(id: LabelSizeId) {
  const size = LABEL_SIZES[id];
  const across = labelsPerPage(id);
  if (across === 1) {
    return { widthIn: size.widthIn, heightIn: size.heightIn };
  }
  return { widthIn: round(size.heightIn * across), heightIn: size.widthIn };
}

/** Page size in PostScript points (1/72 in), as native print APIs expect. */
export function labelSizePoints(id: LabelSizeId) {
  const page = labelPageInches(id);
  return {
    width: Math.round(page.widthIn * POINTS_PER_INCH),
    height: Math.round(page.heightIn * POINTS_PER_INCH),
  };
}

/** QR settings shared by every label size. */
export const LABEL_QR_ECC = "M" as const;
export const LABEL_QR_BORDER = 1;
/** Tiny labels get a wider built-in quiet zone; the label edge is right there. */
export const COMPACT_LABEL_QR_BORDER = 2;

/** Label layout geometry in inches; exported so tests can check QR module size. */
export function labelLayout(id: LabelSizeId) {
  const size = LABEL_SIZES[id];
  const compact = size.compact === true;
  // Compact stock keeps a slightly wider pad so a 2-up registration drift
  // between the two columns does not clip the QR.
  const pad = compact ? 0.035 : 0.06;
  const gap = compact ? 0.04 : 0.07;
  // The name keeps further from the label's end than `pad`: the QR's own
  // white border already moves its ink in, and text right at the die cut
  // looks cramped and clips when the roll drifts.
  const textEndPad = compact ? 0.07 : 0.1;
  const qrIn = round(Math.min(size.heightIn - pad * 2, size.widthIn * 0.45));
  const textWidthIn = round(size.widthIn - qrIn - gap - pad - textEndPad);
  return {
    pad,
    gap,
    qrIn,
    textWidthIn,
    textEndPad,
    qrBorder: compact ? COMPACT_LABEL_QR_BORDER : LABEL_QR_BORDER,
    compact,
  };
}

/** QR modules (including the quiet-zone border) across the code. */
export function labelQrModules(payload: string, border = LABEL_QR_BORDER) {
  return encode(payload, { ecc: LABEL_QR_ECC, border }).size;
}

/** Only these characters are encoded into a QR label. */
export const SAFE_LABEL_PAYLOAD = /^[A-Za-z0-9:._/-]{1,80}$/;

export function isSafeLabelPayload(payload: unknown): payload is string {
  return typeof payload === "string" && SAFE_LABEL_PAYLOAD.test(payload);
}

/** QR code SVG for a safe payload, or null when the payload is rejected. */
export function labelQrSvg(payload: string, border = LABEL_QR_BORDER): string | null {
  if (!isSafeLabelPayload(payload)) {
    return null;
  }
  return renderSVG(payload, { ecc: LABEL_QR_ECC, border });
}

/** QR code SVG for an authenticator `otpauth://` URI, or null when invalid. */
export function otpauthQrSvg(otpauthUrl: string): string | null {
  if (typeof otpauthUrl !== "string" || !otpauthUrl.startsWith("otpauth://") || otpauthUrl.length > 1024) {
    return null;
  }
  return renderSVG(otpauthUrl, { ecc: "M", border: 1 });
}

export function escapeLabelText(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export type LabelContent = {
  /** QR payload, e.g. an asset tag, `SKU:ABC`, or `LOC:SHELF-1`. */
  payload: string;
  /**
   * Fallback text printed only when there is no name; defaults to the
   * payload, so a label is never blank. Never printed next to a name.
   */
  code?: string;
  /** Asset, item, or location name: the only text a label prints. */
  name?: string;
};

export type LabelSheetInput = {
  labels: LabelContent[];
  sizeId?: LabelSizeId;
  copies?: number;
  /**
   * @deprecated Ignored. Labels print only the QR code and the name, with no
   * company line. Kept so older callers still type-check.
   */
  brand?: string;
  title?: string;
};

export type LabelSheet =
  | {
      ok: true;
      html: string;
      sizeId: LabelSizeId;
      widthPt: number;
      heightPt: number;
      /** Physical labels printed, copies included (two per item on paired stock). */
      count: number;
      /** Printed pages; fewer than `count` on 2-up stock, one per item copy on paired stock. */
      pageCount: number;
      rejected: string[];
    }
  | { ok: false; error: string; rejected: string[] };

function clampCopies(copies: number | undefined) {
  if (copies === undefined || !Number.isFinite(copies)) {
    return 1;
  }
  return Math.min(LABEL_COPIES_MAX, Math.max(1, Math.floor(copies)));
}

function cleanText(value: string | undefined, max: number) {
  const text = (value ?? "").replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

/**
 * Build a self-contained HTML document with one page per label (or per
 * pair on 2-up stock). The `@page` rule sets the exact page size with no
 * margin, so browsers and native print produce a page that matches the Dymo
 * driver's paper size.
 */
export function buildLabelSheet(input: LabelSheetInput): LabelSheet {
  const sizeId = input.sizeId && isLabelSizeId(input.sizeId) ? input.sizeId : DEFAULT_LABEL_SIZE_ID;
  const copies = clampCopies(input.copies);
  const rejected: string[] = [];
  const valid: LabelContent[] = [];
  for (const label of input.labels) {
    if (isSafeLabelPayload(label.payload)) {
      valid.push(label);
    } else {
      rejected.push(String(label.payload ?? ""));
    }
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

  const layout = labelLayout(sizeId);
  const across = labelsPerPage(sizeId);
  const paired = isPairedLabelSize(sizeId);
  const labels: string[] = [];
  for (const label of valid) {
    // Paired stock: one item is a QR label then a name label, always together.
    const html = paired
      ? [pairQrLabelHtml(label, layout), pairNameLabelHtml(label, sizeId)]
      : [qrNameLabelHtml(label, sizeId, layout)];
    for (let i = 0; i < copies; i += 1) {
      labels.push(...html);
    }
  }

  const pages: string[] = [];
  if (across === 1) {
    pages.push(...labels);
  } else {
    // 2-up stock: fill the columns left to right; a trailing empty column
    // stays blank.
    for (let i = 0; i < labels.length; i += across) {
      const slots = Array.from({ length: across }, (_, slot) => `<div class="slot">${labels[i + slot] ?? ""}</div>`);
      pages.push(`<div class="page">${slots.join("")}</div>`);
    }
  }

  const css = across === 1 ? standardCss(sizeId) : multiAcrossCss(sizeId);

  const title = escapeLabelText(cleanText(input.title, 80) || "Labels");
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${css}</style></head><body>${pages.join("")}</body></html>`;
  const points = labelSizePoints(sizeId);
  return {
    ok: true,
    html,
    sizeId,
    widthPt: points.width,
    heightPt: points.height,
    count: labels.length,
    pageCount: pages.length,
    rejected,
  };
}

type Layout = ReturnType<typeof labelLayout>;

/**
 * The one line of text a label prints: the name, or when there is none the
 * code (default: the payload), so a label is never blank. Tags, SKUs and
 * codes are never printed beside a name; the QR carries them.
 */
export function labelText(label: LabelContent) {
  return cleanText(label.name, 120) || cleanText(label.code ?? label.payload, 80) || label.payload;
}

export const LABEL_NAME_LINE_HEIGHT = 1.08;
export const LABEL_NAME_LINES = 3;
export const LABEL_NAME_MIN_PT = 5.5;
export const PAIR_NAME_MAX_PT = 14;
export const PAIR_NAME_MIN_PT = LABEL_NAME_MIN_PT;
export const PAIR_NAME_LINES = LABEL_NAME_LINES;
/** Largest name size on one-across stock. */
export const STANDARD_NAME_MAX_PT = 16;
/** Head-room on estimated widths, since printer fonts vary. */
const WIDTH_SAFETY = 1.06;

/**
 * Estimated advance of one glyph in em for a semibold Helvetica / Arial.
 * Generous on purpose: device names are mostly capitals (LT-KROFNRKAN),
 * which run much wider than lowercase.
 */
function glyphEm(char: string) {
  if (char === " ") return 0.28;
  if ("iljI.,:;'!|".includes(char)) return 0.3;
  if ("-()[]/\\ft".includes(char)) return 0.36;
  if ("MW".includes(char)) return 0.9;
  if ("mw".includes(char)) return 0.86;
  if (/[A-Z]/.test(char)) return 0.74;
  if (/[0-9]/.test(char)) return 0.57;
  if (/[a-z]/.test(char)) return 0.58;
  return 0.75;
}

/** Estimated width of `text` in em. */
export function labelTextEm(text: string) {
  let em = 0;
  for (const char of text) em += glyphEm(char);
  return em * WIDTH_SAFETY;
}

/**
 * How a name may break: `words` only at spaces, `hyphens` also after a
 * hyphen (as browsers do), `anywhere` also inside a word.
 */
export type LabelWrapMode = "words" | "hyphens" | "anywhere";

/** Split text into pieces; `glue` is what joins a piece to the one before. */
function wrapPieces(text: string, mode: LabelWrapMode) {
  const pieces: Array<{ text: string; glue: string }> = [];
  for (const word of text.split(" ").filter(Boolean)) {
    const parts = mode === "words" ? [word] : word.split(/(?<=-)(?=.)/);
    parts.forEach((part, index) => pieces.push({ text: part, glue: index === 0 ? " " : "" }));
  }
  return pieces;
}

/**
 * Greedy wrap by estimated width (in em at the font size). In `anywhere`
 * mode a piece wider than a line breaks mid-word; otherwise it overflows
 * on its own line (the fit then tries a smaller size).
 */
export function wrapLabelText(text: string, lineEm: number, mode: LabelWrapMode = "anywhere") {
  const lines: string[] = [];
  let line = "";
  const fits = (value: string) => labelTextEm(value) <= lineEm;
  for (const piece of wrapPieces(text, mode)) {
    let rest = piece.text;
    let glue = piece.glue;
    while (rest.length > 0) {
      const joined = line ? `${line}${glue}${rest}` : rest;
      if (fits(joined)) {
        line = joined;
        rest = "";
      } else if (line) {
        lines.push(line);
        line = "";
      } else if (mode !== "anywhere") {
        lines.push(rest);
        rest = "";
      } else {
        let cut = 1;
        while (cut < rest.length && fits(rest.slice(0, cut + 1))) cut += 1;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      glue = " ";
    }
  }
  if (line) lines.push(line);
  return lines;
}

export type LabelTextFit = {
  pt: number;
  lines: string[];
  /** The text as printed (ends with "…" when truncated). */
  text: string;
  truncated: boolean;
};

/**
 * Largest font size (maxPt down to minPt, 0.25 pt steps) at which `text`
 * wraps into at most `maxLines` lines inside the box. A size that keeps
 * every word whole wins over a larger one that has to split a word (so a
 * device name like LT-KROFNRKAN stays on one line where it can). Text too long even at
 * minPt is cut to `maxLines` lines with an ellipsis.
 */
export function fitLabelText(
  text: string,
  box: { widthPt: number; heightPt: number },
  options: { maxPt: number; minPt?: number; maxLines?: number },
): LabelTextFit {
  const minPt = options.minPt ?? LABEL_NAME_MIN_PT;
  const maxLines = options.maxLines ?? LABEL_NAME_LINES;
  const maxPt = Math.max(minPt, options.maxPt);
  const emAt = (pt: number) => box.widthPt / pt;
  // Prefer whole words, then breaks after hyphens (LT- / KROFNRKAN, as a
  // browser breaks), and only then breaks inside a word.
  for (const mode of ["words", "hyphens", "anywhere"] as const) {
    for (let pt = maxPt; pt >= minPt; pt = round(pt - 0.25)) {
      const lines = wrapLabelText(text, emAt(pt), mode);
      const fits =
        lines.length >= 1 &&
        lines.length <= maxLines &&
        lines.length * pt * LABEL_NAME_LINE_HEIGHT <= box.heightPt &&
        lines.every((line) => labelTextEm(line) <= emAt(pt));
      if (fits) {
        return { pt: round(pt), lines, text, truncated: false };
      }
    }
  }
  const pt = minPt;
  const lines = wrapLabelText(text, emAt(pt)).slice(0, maxLines);
  let last = lines[lines.length - 1] ?? "";
  while (last.length > 1 && labelTextEm(`${last}…`) > emAt(pt)) last = last.slice(0, -1);
  lines[lines.length - 1] = `${last.trimEnd()}…`;
  // Cut the original text after the same glyphs, so the browser's own
  // wrapping sees real spaces and no spaces added mid-word.
  let keep = lines.join("").replace(/\s|…/g, "").length;
  let end = 0;
  while (end < text.length && keep > 0) {
    if (!/\s/.test(text[end] ?? "")) keep -= 1;
    end += 1;
  }
  return { pt, lines, text: `${text.slice(0, end).trimEnd()}…`, truncated: true };
}

/** Text box beside the QR on one-across stock, in points. */
export function standardTextBoxPt(id: LabelSizeId) {
  const size = LABEL_SIZES[id];
  const { pad, textWidthIn } = labelLayout(id);
  return {
    widthPt: round(textWidthIn * POINTS_PER_INCH),
    heightPt: round((size.heightIn - pad * 2) * POINTS_PER_INCH),
  };
}

/** Name fit on one-across stock (QR left, name right). */
export function fitStandardName(text: string, id: LabelSizeId) {
  const box = standardTextBoxPt(id);
  return fitLabelText(text, box, { maxPt: Math.min(STANDARD_NAME_MAX_PT, box.heightPt * 0.5) });
}

/** One-across stock: QR on the left, the name (only) on the right. */
function qrNameLabelHtml(label: LabelContent, id: LabelSizeId, layout: Layout) {
  const svg = labelQrSvg(label.payload, layout.qrBorder) ?? "";
  const fit = fitStandardName(labelText(label), id);
  return [
    '<section class="label">',
    `<div class="qr">${svg}</div>`,
    '<div class="text">',
    `<div class="name" style="font-size:${fit.pt}pt">${escapeLabelText(fit.text)}</div>`,
    "</div>",
    "</section>",
  ].join("");
}

/** Text box of one name label on paired stock, in points. */
export function pairTextBoxPt(id: LabelSizeId) {
  const size = LABEL_SIZES[id];
  const { pad, textEndPad } = labelLayout(id);
  return {
    widthPt: round((size.widthIn - textEndPad * 2) * POINTS_PER_INCH),
    heightPt: round((size.heightIn - pad * 2) * POINTS_PER_INCH),
  };
}

/**
 * Fit the name label on paired stock: the name alone, at the largest size
 * (5.5 to 14 pt) that wraps into at most 3 lines. No tag or code line.
 */
export function fitPairName(text: string, id: LabelSizeId) {
  return fitLabelText(text, pairTextBoxPt(id), { maxPt: PAIR_NAME_MAX_PT, minPt: PAIR_NAME_MIN_PT, maxLines: PAIR_NAME_LINES });
}

/** Paired stock, label 1: the QR alone, centred, as tall as the label allows. */
function pairQrLabelHtml(label: LabelContent, layout: Layout) {
  const svg = labelQrSvg(label.payload, layout.qrBorder) ?? "";
  return `<section class="label pair-qr" data-kind="qr"><div class="qr">${svg}</div></section>`;
}

/** Paired stock, label 2: the name alone in large type (the code only when there is no name). */
function pairNameLabelHtml(label: LabelContent, id: LabelSizeId) {
  const fit = fitPairName(labelText(label), id);
  return [
    '<section class="label pair-name" data-kind="name">',
    '<div class="text">',
    `<div class="name" style="font-size:${fit.pt}pt">${escapeLabelText(fit.text)}</div>`,
    "</div>",
    "</section>",
  ].join("");
}

const BASE_CSS = `
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html, body { margin: 0; padding: 0; background: #fff; }
body { font-family: -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif; color: #000; }
.qr svg { display: block; width: 100%; height: 100%; }
.text { flex: 1 1 auto; min-width: 0; max-height: 100%; display: flex; flex-direction: column; justify-content: center; gap: 1pt; overflow: hidden; }
.name { font-weight: 600; line-height: ${LABEL_NAME_LINE_HEIGHT}; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: ${LABEL_NAME_LINES}; -webkit-box-orient: vertical; overflow: hidden; }
`.trim();

function standardCss(sizeId: LabelSizeId) {
  const size = LABEL_SIZES[sizeId];
  const { pad, gap, qrIn, textEndPad } = labelLayout(sizeId);
  const w = `${size.widthIn}in`;
  const h = `${size.heightIn}in`;
  return `
@page { size: ${w} ${h}; margin: 0; }
${BASE_CSS}
.label { width: ${w}; height: ${h}; padding: ${pad}in ${textEndPad}in ${pad}in ${pad}in; display: flex; align-items: center; gap: ${gap}in; overflow: hidden; break-after: page; page-break-after: always; }
.label:last-child { break-after: auto; page-break-after: auto; }
.qr { flex: 0 0 ${qrIn}in; width: ${qrIn}in; height: ${qrIn}in; }
`.trim();
}

/**
 * 2-up page: portrait columns, one label per column. Each label is laid out
 * landscape (QR left, name right) and rotated a quarter turn into its column,
 * so it reads normally once peeled off and turned.
 */
function multiAcrossCss(sizeId: LabelSizeId) {
  const size = LABEL_SIZES[sizeId];
  const page = labelPageInches(sizeId);
  const { pad, gap, qrIn, textEndPad } = labelLayout(sizeId);
  const w = `${size.widthIn}in`;
  const h = `${size.heightIn}in`;
  return `
@page { size: ${page.widthIn}in ${page.heightIn}in; margin: 0; }
${BASE_CSS}
.page { width: ${page.widthIn}in; height: ${page.heightIn}in; display: flex; overflow: hidden; break-after: page; page-break-after: always; }
.page:last-child { break-after: auto; page-break-after: auto; }
.slot { position: relative; flex: 0 0 ${size.heightIn}in; width: ${size.heightIn}in; height: ${size.widthIn}in; overflow: hidden; }
.label { position: absolute; left: 0; top: 0; width: ${w}; height: ${h}; padding: ${pad}in; display: flex; align-items: center; gap: ${gap}in; overflow: hidden; transform-origin: 0 0; transform: translateY(${size.widthIn}in) rotate(-90deg); }
.qr { flex: 0 0 ${qrIn}in; width: ${qrIn}in; height: ${qrIn}in; }
.pair-qr { justify-content: center; }
.pair-name { padding: ${pad}in ${textEndPad}in; }
.pair-name .text { width: 100%; text-align: center; }
`.trim();
}
