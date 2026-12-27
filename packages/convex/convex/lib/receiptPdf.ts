import { formatMinor, RECEIPT_LEGAL_NOTE, WIPE_METHOD_LABELS, type ReceiptKind, type ReceiptLine } from "@itam/shared";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

/**
 * The signed copy of a staff receipt as a PDF, emailed to the recipient after
 * they sign (see DECISIONS.md "Signing in person"). Built from the stored row,
 * so it shows exactly what was signed: items, statement, signature drawing,
 * who signed and how, and both fingerprints.
 */
export type SignedReceiptPdfInput = {
  kind?: ReceiptKind;
  companyName: string;
  reference: string;
  recipientName: string;
  recipientEmail: string | null;
  lines: ReceiptLine[];
  note: string | null;
  requestedByName: string | null;
  requestedAt: number;
  signedAt: number;
  signerName: string;
  strokes: Array<{ points: Array<{ x: number; y: number }> }> | null;
  howSigned: string;
  statement: string;
  /** Optional custom title, intro, and footer note from the company's printable receipt template (#155). */
  title?: string | null;
  intro?: string | null;
  footer?: string | null;
  contentHash: string;
  signatureHash: string;
  timeZone: string | null;
};

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 54;
const INK = rgb(0.09, 0.09, 0.11);
const MUTED = rgb(0.42, 0.42, 0.46);
const RULE = rgb(0.85, 0.85, 0.87);
/** The web pad and its viewer draw strokes in a 400 x 128 box. */
const SIGNATURE_RATIO = 400 / 128;

const REPLACEMENTS: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "“": '"',
  "”": '"',
  "–": "-",
  "—": "-",
  "…": "...",
  " ": " ",
  "•": "-",
};

/** The standard PDF fonts only cover Latin-1 (WinAnsi). Anything else becomes "?". */
export function pdfSafe(text: string) {
  return Array.from(text.normalize("NFC"), (char) => {
    if (REPLACEMENTS[char]) return REPLACEMENTS[char];
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x09 || code === 0x0a) return " ";
    return (code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xff) ? char : "?";
  }).join("");
}

export function formatPdfWhen(ms: number, timeZone: string | null) {
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  };
  try {
    return new Date(ms).toLocaleString("en-US", { ...options, timeZone: timeZone ?? "UTC" });
  } catch {
    return new Date(ms).toLocaleString("en-US", { ...options, timeZone: "UTC" });
  }
}

function wrap(text: string, font: PDFFont, size: number, width: number) {
  const lines: string[] = [];
  for (const paragraph of pdfSafe(text).split(/\n/)) {
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) {
        current = next;
        continue;
      }
      if (current) lines.push(current);
      // A single word wider than the column (a hash) is cut into pieces.
      let rest = word;
      while (font.widthOfTextAtSize(rest, size) > width && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut -= 1;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      current = rest;
    }
    lines.push(current);
  }
  return lines;
}

class Writer {
  page: PDFPage;
  y: number;
  constructor(
    private readonly doc: PDFDocument,
    readonly regular: PDFFont,
    readonly bold: PDFFont,
    readonly mono: PDFFont,
  ) {
    this.page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    this.y = PAGE_HEIGHT - MARGIN;
  }

  get width() {
    return PAGE_WIDTH - MARGIN * 2;
  }

  /** Starts a new page when fewer than `height` points are left. */
  need(height: number) {
    if (this.y - height < MARGIN) {
      this.page = this.doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      this.y = PAGE_HEIGHT - MARGIN;
    }
  }

  text(value: string, options: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb>; x?: number; width?: number; gap?: number } = {}) {
    const size = options.size ?? 10;
    const font = options.font ?? this.regular;
    const x = options.x ?? MARGIN;
    const lineHeight = size * 1.35;
    for (const line of wrap(value, font, size, options.width ?? this.width - (x - MARGIN))) {
      this.need(lineHeight);
      this.page.drawText(line, { x, y: this.y - size, size, font, color: options.color ?? INK });
      this.y -= lineHeight;
    }
    this.y -= options.gap ?? 0;
  }

  rule(gap = 10) {
    this.need(gap * 2);
    this.y -= gap;
    this.page.drawLine({
      start: { x: MARGIN, y: this.y },
      end: { x: PAGE_WIDTH - MARGIN, y: this.y },
      thickness: 0.75,
      color: RULE,
    });
    this.y -= gap;
  }

  heading(value: string) {
    this.need(40);
    this.y -= 6;
    this.text(value, { size: 12, font: this.bold, gap: 4 });
  }

  fact(label: string, value: string) {
    const labelWidth = 110;
    const size = 10;
    const lines = wrap(value, this.regular, size, this.width - labelWidth);
    this.need(lines.length * size * 1.35);
    this.page.drawText(pdfSafe(label), { x: MARGIN, y: this.y - size, size, font: this.bold, color: MUTED });
    for (const line of lines) {
      this.page.drawText(line, { x: MARGIN + labelWidth, y: this.y - size, size, font: this.regular, color: INK });
      this.y -= size * 1.35;
    }
    this.y -= 2;
  }
}

function lineValue(line: ReceiptLine) {
  if (line.unitCostMinor === null || !line.currency) return "-";
  return formatMinor(line.unitCostMinor * line.quantity, line.currency);
}

function lineDetail(line: ReceiptLine) {
  if (line.kind === "sale") {
    const parts = [
      line.assetTag,
      line.serial ? `SN ${line.serial}` : null,
      `sold ${line.soldDay}`,
      WIPE_METHOD_LABELS[line.wipeMethod],
      line.wipeConfirmedAt ? "wipe confirmed" : null,
      line.wipeCertificateRef ? `wipe cert ${line.wipeCertificateRef}` : null,
    ];
    return parts.filter(Boolean).join(" - ");
  }
  const invoices = line.invoices
    .map((invoice) => [invoice.invoiceNumber, invoice.vendor].filter(Boolean).join(" / "))
    .filter(Boolean);
  const parts =
    line.kind === "asset"
      ? [line.assetTag, line.serial ? `SN ${line.serial}` : null]
      : [line.sku, `issued ${new Date(line.issuedAt).toISOString().slice(0, 10)}`];
  if (invoices.length > 0) parts.push(`invoice ${invoices.join(", ")}`);
  return parts.filter(Boolean).join(" - ");
}

function drawItems(writer: Writer, lines: ReceiptLine[], isSale: boolean) {
  const qtyX = MARGIN + writer.width - 150;
  const valueRight = PAGE_WIDTH - MARGIN;
  const nameWidth = qtyX - MARGIN - 12;
  const header = () => {
    writer.need(20);
    writer.page.drawText("Item", { x: MARGIN, y: writer.y - 9, size: 9, font: writer.bold, color: MUTED });
    writer.page.drawText("Qty", { x: qtyX, y: writer.y - 9, size: 9, font: writer.bold, color: MUTED });
    const valueLabel = isSale ? "Sale price" : "Value";
    writer.page.drawText(valueLabel, {
      x: valueRight - writer.bold.widthOfTextAtSize(valueLabel, 9),
      y: writer.y - 9,
      size: 9,
      font: writer.bold,
      color: MUTED,
    });
    writer.y -= 16;
  };
  header();
  const totals = new Map<string, number>();
  for (const line of lines) {
    const names = wrap(line.name, writer.bold, 10, nameWidth);
    const details = wrap(lineDetail(line), writer.regular, 8.5, nameWidth);
    const height = names.length * 13.5 + details.length * 11.5 + 8;
    const page = writer.page;
    writer.need(height);
    if (writer.page !== page) header();
    const top = writer.y;
    let y = top;
    for (const name of names) {
      writer.page.drawText(name, { x: MARGIN, y: y - 10, size: 10, font: writer.bold, color: INK });
      y -= 13.5;
    }
    for (const detail of details) {
      writer.page.drawText(detail, { x: MARGIN, y: y - 8.5, size: 8.5, font: writer.regular, color: MUTED });
      y -= 11.5;
    }
    const qty = pdfSafe(line.kind === "stock" ? `${line.quantity} ${line.unit}` : String(line.quantity));
    writer.page.drawText(qty, { x: qtyX, y: top - 10, size: 10, font: writer.regular, color: INK });
    const value = pdfSafe(lineValue(line));
    writer.page.drawText(value, {
      x: valueRight - writer.regular.widthOfTextAtSize(value, 10),
      y: top - 10,
      size: 10,
      font: writer.regular,
      color: INK,
    });
    if (line.unitCostMinor !== null && line.currency) {
      totals.set(line.currency, (totals.get(line.currency) ?? 0) + line.unitCostMinor * line.quantity);
    }
    writer.y = y - 8;
    writer.page.drawLine({ start: { x: MARGIN, y: writer.y + 4 }, end: { x: valueRight, y: writer.y + 4 }, thickness: 0.5, color: RULE });
  }
  if (totals.size > 0) {
    const total = pdfSafe([...totals].map(([currency, amount]) => formatMinor(amount, currency)).join(" + "));
    writer.need(16);
    writer.page.drawText(isSale ? "Sale total" : "Recorded value", { x: MARGIN, y: writer.y - 10, size: 10, font: writer.regular, color: MUTED });
    writer.page.drawText(total, {
      x: valueRight - writer.bold.widthOfTextAtSize(total, 10),
      y: writer.y - 10,
      size: 10,
      font: writer.bold,
      color: INK,
    });
    writer.y -= 18;
  }
}

function drawSignature(writer: Writer, strokes: NonNullable<SignedReceiptPdfInput["strokes"]>) {
  const width = 260;
  const height = width / SIGNATURE_RATIO;
  writer.need(height + 10);
  const left = MARGIN;
  const bottom = writer.y - height;
  writer.page.drawRectangle({ x: left, y: bottom, width, height, borderColor: RULE, borderWidth: 0.75 });
  for (const stroke of strokes) {
    for (let index = 1; index < stroke.points.length; index += 1) {
      const from = stroke.points[index - 1]!;
      const to = stroke.points[index]!;
      writer.page.drawLine({
        start: { x: left + from.x * width, y: bottom + (1 - from.y) * height },
        end: { x: left + to.x * width, y: bottom + (1 - to.y) * height },
        thickness: 1.4,
        color: INK,
      });
    }
  }
  writer.y = bottom - 8;
}

export async function buildSignedReceiptPdf(input: SignedReceiptPdfInput): Promise<Uint8Array> {
  const isSale = input.kind === "sale";
  const title = input.title?.trim() || (isSale ? `Signed sale receipt ${input.reference}` : `Signed receipt ${input.reference}`);
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(title));
  doc.setAuthor(pdfSafe(input.companyName));
  doc.setSubject(pdfSafe(`${isSale ? "Sale" : "Staff"} receipt signed by ${input.signerName}`));
  doc.setProducer("Nidus");
  doc.setCreator("Nidus");
  doc.setCreationDate(new Date(input.signedAt));
  doc.setModificationDate(new Date(input.signedAt));
  const writer = new Writer(
    doc,
    await doc.embedFont(StandardFonts.Helvetica),
    await doc.embedFont(StandardFonts.HelveticaBold),
    await doc.embedFont(StandardFonts.Courier),
  );

  writer.text(input.companyName, { size: 11, font: writer.bold, color: MUTED, gap: 2 });
  writer.text(title, { size: 20, font: writer.bold, gap: 6 });
  if (input.intro?.trim()) {
    writer.text(input.intro.trim(), { size: 10, color: INK, gap: 6 });
  }
  writer.fact(isSale ? "Buyer" : "Recipient", input.recipientEmail ? `${input.recipientName} (${input.recipientEmail})` : input.recipientName);
  writer.fact(
    "Requested",
    `${formatPdfWhen(input.requestedAt, input.timeZone)}${input.requestedByName ? ` by ${input.requestedByName}` : ""}`,
  );
  writer.fact("Signed", formatPdfWhen(input.signedAt, input.timeZone));
  writer.fact("How", input.howSigned);
  if (input.note) writer.fact("Note", input.note);

  writer.heading(isSale ? "Device" : `Items (${input.lines.length})`);
  drawItems(writer, input.lines, isSale);

  writer.heading("Statement");
  writer.text(input.statement, { size: 10, gap: 8 });

  writer.heading("Signature");
  if (input.strokes && input.strokes.length > 0) drawSignature(writer, input.strokes);
  writer.text(`Signed as ${input.signerName}`, { size: 11, font: writer.bold, gap: 2 });
  writer.text(formatPdfWhen(input.signedAt, input.timeZone), { size: 10, color: MUTED, gap: 4 });

  writer.rule();
  writer.text("Fingerprints (SHA-256). IT can check these against the receipt in Nidus.", { size: 8.5, color: MUTED, gap: 2 });
  writer.text(`Content: ${input.contentHash}`, { size: 7.5, font: writer.mono, color: MUTED });
  writer.text(`Signature: ${input.signatureHash}`, { size: 7.5, font: writer.mono, color: MUTED, gap: 6 });
  const footerNote = input.footer === undefined ? RECEIPT_LEGAL_NOTE : input.footer?.trim() || null;
  if (footerNote) {
    writer.text(footerNote, { size: 8.5, color: MUTED });
  }

  return await doc.save();
}

/** Base64 for an email attachment, without Node's Buffer. */
export function toBase64(bytes: Uint8Array) {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}
