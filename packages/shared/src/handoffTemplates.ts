import { DEFAULT_PRIMARY_COLOR, normalizeHexColor } from "./company";
import { WIPE_METHOD_LABELS } from "./maintenance";
import { formatMinor } from "./reporting";
import { RECEIPT_LEGAL_NOTE, RECEIPT_TEXT, type ReceiptKind, type ReceiptLine } from "./receipt";

/**
 * Editable per-company templates for checkout, check-in, receipt emails, and
 * printable acceptance forms (#155). All substitution is plain text; callers
 * escape HTML or sanitize PDF strings at the rendering boundary.
 */

export const HANDOFF_TEMPLATE_KINDS = [
  "checkout_email",
  "checkin_email",
  "receipt_email",
  "signed_receipt_email",
  "printable_receipt",
] as const;

export type HandoffTemplateKind = (typeof HANDOFF_TEMPLATE_KINDS)[number];

export const HANDOFF_PLACEHOLDERS = [
  "person",
  "assets",
  "date",
  "company",
  "asset_tag",
  "asset_name",
  "reference",
  "issued_by",
  "expires",
  "condition",
  "note",
] as const;

export type HandoffPlaceholderKey = (typeof HANDOFF_PLACEHOLDERS)[number];

export const HANDOFF_PLACEHOLDER_INFO: Record<
  HandoffPlaceholderKey,
  { token: string; label: string; description: string }
> = {
  person: {
    token: "{{person}}",
    label: "Person",
    description: "Recipient or assignee name",
  },
  assets: {
    token: "{{assets}}",
    label: "Assets",
    description: "Summary of the assigned or returned item(s)",
  },
  date: {
    token: "{{date}}",
    label: "Date",
    description: "Handoff, return, or signing date in your company time zone",
  },
  company: {
    token: "{{company}}",
    label: "Company",
    description: "Your company brand name",
  },
  asset_tag: {
    token: "{{asset_tag}}",
    label: "Asset tag",
    description: "Asset tag (for single-asset checkout or check-in)",
  },
  asset_name: {
    token: "{{asset_name}}",
    label: "Asset name",
    description: "Asset name (for single-asset checkout or check-in)",
  },
  reference: {
    token: "{{reference}}",
    label: "Reference",
    description: "Receipt reference or return receipt number",
  },
  issued_by: {
    token: "{{issued_by}}",
    label: "Issued by",
    description: "IT staff member who recorded the handoff or return",
  },
  expires: {
    token: "{{expires}}",
    label: "Link expires",
    description: "Date the signing link stops working",
  },
  condition: {
    token: "{{condition}}",
    label: "Condition",
    description: "Recorded return condition",
  },
  note: {
    token: "{{note}}",
    label: "Note",
    description: "Optional note entered on the handoff or receipt",
  },
};

export type EmailHandoffTemplateKind = Exclude<HandoffTemplateKind, "printable_receipt">;

export type EmailHandoffTemplateFields = {
  subject: string;
  heading: string;
  body: string;
  footer: string;
};

export type PrintableReceiptTemplateFields = {
  title: string;
  intro: string;
  statement: string;
  footer: string;
};

export type HandoffTemplateFields = EmailHandoffTemplateFields | PrintableReceiptTemplateFields;

export type HandoffTemplateFieldsByKind = {
  checkout_email: EmailHandoffTemplateFields;
  checkin_email: EmailHandoffTemplateFields;
  receipt_email: EmailHandoffTemplateFields;
  signed_receipt_email: EmailHandoffTemplateFields;
  printable_receipt: PrintableReceiptTemplateFields;
};

export type HandoffTemplateMeta = {
  kind: HandoffTemplateKind;
  label: string;
  shortLabel: string;
  category: "email" | "printout";
  description: string;
  placeholders: readonly HandoffPlaceholderKey[];
};

export const HANDOFF_TEMPLATE_META: Record<HandoffTemplateKind, HandoffTemplateMeta> = {
  checkout_email: {
    kind: "checkout_email",
    label: "Checkout email",
    shortLabel: "Checkout",
    category: "email",
    description: "Sent when an asset is assigned to someone who needs to sign in and acknowledge it.",
    placeholders: ["person", "assets", "asset_tag", "asset_name", "date", "company", "issued_by", "note"],
  },
  checkin_email: {
    kind: "checkin_email",
    label: "Check-in & return email",
    shortLabel: "Check-in",
    category: "email",
    description:
      "Sent when IT emails a check-in confirmation on return, or issues an offboarding return receipt (also used on printed return receipts).",
    placeholders: ["person", "assets", "asset_tag", "asset_name", "date", "company", "reference", "issued_by", "condition", "note"],
  },
  receipt_email: {
    kind: "receipt_email",
    label: "Receipt signing email",
    shortLabel: "Receipt request",
    category: "email",
    description: "Sent with a private signing link when IT requests a staff receipt or checks out a cart or kit.",
    placeholders: ["person", "assets", "date", "company", "reference", "issued_by", "expires", "note"],
  },
  signed_receipt_email: {
    kind: "signed_receipt_email",
    label: "Signed receipt email",
    shortLabel: "Signed copy",
    category: "email",
    description: "Sent to the recipient with the signed PDF attached after they sign a handoff receipt.",
    placeholders: ["person", "assets", "date", "company", "reference", "issued_by", "note"],
  },
  printable_receipt: {
    kind: "printable_receipt",
    label: "Printable receipt & acceptance form",
    shortLabel: "Printable receipt",
    category: "printout",
    description:
      "Used on printed equipment receipts (blank paper forms and signed copies), downloaded or emailed PDFs, and the acceptance wording staff sign.",
    placeholders: ["person", "assets", "date", "company", "reference", "issued_by", "note"],
  },
};

export const DEFAULT_HANDOFF_TEMPLATES: HandoffTemplateFieldsByKind = {
  checkout_email: {
    subject: "Acknowledge {{asset_tag}}",
    heading: "Please acknowledge {{asset_tag}}",
    body: "{{company}} assigned {{assets}} to you. Sign in to Nidus and acknowledge it.",
    footer: "This email does not complete the handoff.",
  },
  checkin_email: {
    subject: "Equipment returned to {{company}}",
    heading: "Your return receipt",
    body: "{{person}}, {{company}} IT confirms it received {{assets}} back from you on {{date}}.",
    footer: "Keep this email as your record. Reply to your IT team if anything is missing or wrong.",
  },
  receipt_email: {
    subject: "Please sign for your items from {{company}}",
    heading: "Please confirm what you received",
    body: "Hi {{person}}, {{issued_by}} recorded handing you the items below. Check them and sign the receipt. You do not need to sign in.",
    footer:
      'This link is for you only and works until {{expires}}. Do not forward this email. If something is wrong, open the link and choose "Something is wrong".',
  },
  signed_receipt_email: {
    subject: "Your signed receipt {{reference}} from {{company}}",
    heading: "Your signed receipt",
    body: "Hi {{person}}, here is a copy of the receipt you signed. The signed PDF is attached; keep it for your records.",
    footer: "If you did not sign this, or something on it is wrong, reply to IT at {{company}} right away.",
  },
  printable_receipt: {
    title: "Equipment receipt {{reference}}",
    intro: "Issued by {{company}} to {{person}} on {{date}}.",
    statement: RECEIPT_TEXT,
    footer: RECEIPT_LEGAL_NOTE,
  },
};

export const HANDOFF_TEMPLATE_LIMITS = {
  subject: 200,
  heading: 200,
  title: 200,
  intro: 2000,
  body: 4000,
  statement: 4000,
  footer: 1000,
} as const;

export function isHandoffTemplateKind(value: string): value is HandoffTemplateKind {
  return (HANDOFF_TEMPLATE_KINDS as readonly string[]).includes(value);
}

export function isPrintableHandoffTemplate(kind: HandoffTemplateKind): kind is "printable_receipt" {
  return kind === "printable_receipt";
}

function normalizeLineEndings(value: string) {
  return value.replace(/\r\n?/g, "\n").trim();
}

const PLACEHOLDER_TOKEN_RE = /\{\{([^}]*)\}\}/g;

/**
 * Returns unique unknown placeholder tokens (e.g. `{{foo}}`) referenced in
 * `text` that are not allowed for `kind`.
 */
export function findUnknownHandoffPlaceholders(kind: HandoffTemplateKind, text: string): string[] {
  const allowed = new Set<string>(HANDOFF_TEMPLATE_META[kind].placeholders);
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(PLACEHOLDER_TOKEN_RE)) {
    const raw = (match[1] ?? "").trim();
    const key = raw.toLowerCase();
    if (!key || !/^[a-z0-9_]+$/.test(key) || !allowed.has(key)) {
      const display = `{{${raw}}}`;
      if (!seen.has(display)) {
        seen.add(display);
        unknown.push(display);
      }
    }
  }
  return unknown;
}

export type HandoffTemplateValues = Partial<Record<HandoffPlaceholderKey, string | null | undefined>>;

/**
 * Replaces `{{placeholder}}` tokens with plain-text values. Unknown or unset
 * keys collapse to empty string unless listed in `preserveKeys`.
 */
export function renderHandoffText(
  template: string,
  values: HandoffTemplateValues,
  options?: { preserveKeys?: readonly HandoffPlaceholderKey[] },
): string {
  const preserve = options?.preserveKeys ? new Set<string>(options.preserveKeys) : null;
  return template.replace(PLACEHOLDER_TOKEN_RE, (_full, rawName: string) => {
    const key = rawName.trim().toLowerCase();
    if (preserve?.has(key)) return `{{${key}}}`;
    if (!Object.hasOwn(values, key)) return "";
    const val = values[key as HandoffPlaceholderKey];
    return typeof val === "string" ? val : "";
  });
}

/** Splits a multi-paragraph plain-text block into non-empty paragraphs. */
export function splitHandoffParagraphs(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Formats a timestamp as a readable date in the company's time zone. */
export function formatHandoffDate(ms: number, timeZone?: string | null): string {
  const options: Intl.DateTimeFormatOptions = {
    month: "long",
    day: "numeric",
    year: "numeric",
  };
  try {
    return new Date(ms).toLocaleDateString("en-US", { ...options, timeZone: timeZone || "UTC" });
  } catch {
    return new Date(ms).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
  }
}

export type HandoffTemplateRawInput = {
  subject?: string;
  heading?: string;
  body?: string;
  title?: string;
  intro?: string;
  statement?: string;
  footer?: string;
};

export type HandoffTemplateValidation<K extends HandoffTemplateKind = HandoffTemplateKind> =
  | { ok: true; fields: HandoffTemplateFieldsByKind[K]; isDefault: boolean }
  | { ok: false; error: string; unknownPlaceholders?: string[] };

function checkLength(label: string, value: string, max: number, required: boolean): string | null {
  if (required && value.length === 0) return `${label} is required.`;
  if (value.length > max) return `${label} must be ${max} characters or fewer.`;
  return null;
}

export function validateHandoffTemplate<K extends HandoffTemplateKind>(
  kind: K,
  input: HandoffTemplateRawInput,
): HandoffTemplateValidation<K> {
  if (kind === "printable_receipt") {
    const defaults = DEFAULT_HANDOFF_TEMPLATES.printable_receipt;
    const fields: PrintableReceiptTemplateFields = {
      title: normalizeLineEndings(input.title ?? defaults.title),
      intro: normalizeLineEndings(input.intro ?? ""),
      statement: normalizeLineEndings(input.statement ?? defaults.statement),
      footer: normalizeLineEndings(input.footer ?? ""),
    };
    const err =
      checkLength("Document title", fields.title, HANDOFF_TEMPLATE_LIMITS.title, true) ??
      checkLength("Intro text", fields.intro, HANDOFF_TEMPLATE_LIMITS.intro, false) ??
      checkLength("Acceptance statement", fields.statement, HANDOFF_TEMPLATE_LIMITS.statement, true) ??
      checkLength("Footer note", fields.footer, HANDOFF_TEMPLATE_LIMITS.footer, false);
    if (err) return { ok: false, error: err };
    const unknown = [
      ...findUnknownHandoffPlaceholders(kind, fields.title),
      ...findUnknownHandoffPlaceholders(kind, fields.intro),
      ...findUnknownHandoffPlaceholders(kind, fields.statement),
      ...findUnknownHandoffPlaceholders(kind, fields.footer),
    ];
    const uniqueUnknown = [...new Set(unknown)];
    if (uniqueUnknown.length > 0) {
      const allowed = HANDOFF_TEMPLATE_META[kind].placeholders.map((key) => HANDOFF_PLACEHOLDER_INFO[key].token).join(", ");
      return {
        ok: false,
        error: `Unknown placeholder ${uniqueUnknown.join(", ")}. Supported placeholders: ${allowed}.`,
        unknownPlaceholders: uniqueUnknown,
      };
    }
    const isDefault =
      fields.title === defaults.title &&
      fields.intro === defaults.intro &&
      fields.statement === defaults.statement &&
      fields.footer === defaults.footer;
    return { ok: true, fields: fields as HandoffTemplateFieldsByKind[K], isDefault };
  }

  const defaults = DEFAULT_HANDOFF_TEMPLATES[kind as EmailHandoffTemplateKind];
  const fields: EmailHandoffTemplateFields = {
    subject: normalizeLineEndings(input.subject ?? defaults.subject),
    heading: normalizeLineEndings(input.heading ?? defaults.heading),
    body: normalizeLineEndings(input.body ?? defaults.body),
    footer: normalizeLineEndings(input.footer ?? ""),
  };
  const err =
    checkLength("Subject", fields.subject, HANDOFF_TEMPLATE_LIMITS.subject, true) ??
    checkLength("Heading", fields.heading, HANDOFF_TEMPLATE_LIMITS.heading, true) ??
    checkLength("Body", fields.body, HANDOFF_TEMPLATE_LIMITS.body, true) ??
    checkLength("Note", fields.footer, HANDOFF_TEMPLATE_LIMITS.footer, false);
  if (err) return { ok: false, error: err };
  const unknown = [
    ...findUnknownHandoffPlaceholders(kind, fields.subject),
    ...findUnknownHandoffPlaceholders(kind, fields.heading),
    ...findUnknownHandoffPlaceholders(kind, fields.body),
    ...findUnknownHandoffPlaceholders(kind, fields.footer),
  ];
  const uniqueUnknown = [...new Set(unknown)];
  if (uniqueUnknown.length > 0) {
    const allowed = HANDOFF_TEMPLATE_META[kind].placeholders.map((key) => HANDOFF_PLACEHOLDER_INFO[key].token).join(", ");
    return {
      ok: false,
      error: `Unknown placeholder ${uniqueUnknown.join(", ")}. Supported placeholders: ${allowed}.`,
      unknownPlaceholders: uniqueUnknown,
    };
  }
  const isDefault =
    fields.subject === defaults.subject &&
    fields.heading === defaults.heading &&
    fields.body === defaults.body &&
    fields.footer === defaults.footer;
  return { ok: true, fields: fields as HandoffTemplateFieldsByKind[K], isDefault };
}

/** Realistic sample placeholder values for admin template previews. */
export function sampleHandoffValues(
  kind: HandoffTemplateKind,
  input: { companyName: string; nowMs?: number; timeZone?: string | null },
): Record<HandoffPlaceholderKey, string> {
  const now = input.nowMs ?? Date.now();
  const expires = now + 14 * 24 * 60 * 60 * 1000;
  const singleAsset = kind === "checkout_email";
  return {
    person: "Alex Rivera",
    assets: singleAsset
      ? 'NB-0042 MacBook Pro 14"'
      : 'NB-0042 MacBook Pro 14", MON-0118 Dell 27" Monitor',
    date: formatHandoffDate(now, input.timeZone),
    company: input.companyName.trim() || "Acme Corp",
    asset_tag: "NB-0042",
    asset_name: 'MacBook Pro 14"',
    reference: kind === "checkin_email" ? "RR-4B2E19A0" : "3F9A-21C0",
    issued_by: "Jordan Lee",
    expires: formatHandoffDate(expires, input.timeZone),
    condition: "Good",
    note: "Standard onboarding setup",
  };
}

export function samplePrintableReceiptLines(): ReceiptLine[] {
  return [
    {
      kind: "asset",
      assetId: "sample-asset-1",
      custodyAssignmentId: "sample-assign-1",
      assetTag: "NB-0042",
      name: 'MacBook Pro 14"',
      serial: "C02X1234ABCD",
      quantity: 1,
      unitCostMinor: 199900,
      currency: "USD",
      invoices: [],
    },
    {
      kind: "asset",
      assetId: "sample-asset-2",
      custodyAssignmentId: "sample-assign-2",
      assetTag: "MON-0118",
      name: 'Dell 27" USB-C Monitor',
      serial: "DL-998120",
      quantity: 1,
      unitCostMinor: 42900,
      currency: "USD",
      invoices: [],
    },
  ];
}

// --- Printable HTML builders ------------------------------------------------

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeImageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export type PrintableReceiptDocumentInput = {
  kind?: ReceiptKind;
  companyName: string;
  primaryColor?: string | null;
  logoUrl?: string | null;
  title: string;
  intro?: string | null;
  reference: string;
  status: "pending" | "signed" | "declined" | "revoked" | "superseded";
  recipientName: string;
  recipientEmail?: string | null;
  requestedByName?: string | null;
  requestedAtText: string;
  note?: string | null;
  lines: ReceiptLine[];
  statement: string;
  footer?: string | null;
  signed?: {
    signerName: string;
    signedAtText: string;
    howSigned: string;
    strokes?: Array<{ points: Array<{ x: number; y: number }> }> | null;
    contentHash: string;
    signatureHash: string;
  } | null;
  contentHash?: string | null;
};

function renderSignatureSvg(strokes: Array<{ points: Array<{ x: number; y: number }> }>): string {
  const width = 320;
  const height = 102;
  const paths = strokes
    .filter((stroke) => stroke.points.length >= 2)
    .map((stroke) => {
      const commands = stroke.points
        .map((pt, index) => {
          const x = Math.max(0, Math.min(1, pt.x)) * width;
          const y = Math.max(0, Math.min(1, pt.y)) * height;
          return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
        })
        .join(" ");
      return `<path d="${commands}" fill="none" stroke="#18181b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="display:block;max-width:100%;height:auto;border:1px solid #d4d4d8;border-radius:6px;background:#fff">${paths}</svg>`;
}

function lineDetailText(line: ReceiptLine): string {
  if (line.kind === "sale") {
    return [
      line.assetTag,
      line.serial ? `SN ${line.serial}` : null,
      `Sold ${line.soldDay}`,
      WIPE_METHOD_LABELS[line.wipeMethod],
      line.wipeConfirmedAt ? "wipe confirmed" : null,
      line.wipeCertificateRef ? `Cert ${line.wipeCertificateRef}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const parts =
    line.kind === "asset"
      ? [line.assetTag, line.serial ? `SN ${line.serial}` : null]
      : [line.sku, `Issued ${new Date(line.issuedAt).toISOString().slice(0, 10)}`];
  return parts.filter(Boolean).join(" · ");
}

function lineValueText(line: ReceiptLine): string {
  if (line.unitCostMinor === null || !line.currency) return "—";
  return formatMinor(line.unitCostMinor * line.quantity, line.currency);
}

/**
 * Builds a clean, standalone, zero-script HTML document for printing a staff
 * receipt (either a pending paper acceptance form or a signed copy) and for
 * rendering the live template preview in Administration → Templates.
 */
export function buildPrintableReceiptHtml(input: PrintableReceiptDocumentInput): string {
  const accent = normalizeHexColor(input.primaryColor ?? "") ?? DEFAULT_PRIMARY_COLOR;
  const isSale = input.kind === "sale";
  const logoUrl = safeImageUrl(input.logoUrl);

  const totals = new Map<string, number>();
  for (const line of input.lines) {
    if (line.unitCostMinor !== null && line.currency) {
      totals.set(line.currency, (totals.get(line.currency) ?? 0) + line.unitCostMinor * line.quantity);
    }
  }
  const totalText = [...totals].map(([currency, amount]) => formatMinor(amount, currency)).join(" + ");

  const itemRows = input.lines
    .map((line) => {
      const qty = line.kind === "stock" ? `${line.quantity} ${line.unit}` : String(line.quantity);
      const detail = lineDetailText(line);
      return (
        `<tr>` +
        `<td class="item-cell"><div class="item-name">${escapeHtml(line.name)}</div>` +
        (detail ? `<div class="item-meta">${escapeHtml(detail)}</div>` : "") +
        `</td>` +
        `<td class="num">${escapeHtml(qty)}</td>` +
        `<td class="num">${escapeHtml(lineValueText(line))}</td>` +
        `</tr>`
      );
    })
    .join("");

  const introHtml = input.intro?.trim()
    ? splitHandoffParagraphs(input.intro)
        .map((paragraph) => `<p class="intro">${escapeHtml(paragraph)}</p>`)
        .join("")
    : "";

  const statementHtml = splitHandoffParagraphs(input.statement)
    .map((paragraph) => `<p class="statement-p">${escapeHtml(paragraph)}</p>`)
    .join("");

  const footerHtml = input.footer?.trim()
    ? splitHandoffParagraphs(input.footer)
        .map((paragraph) => `<p class="footer-note">${escapeHtml(paragraph)}</p>`)
        .join("")
    : "";

  const signatureSection = input.signed
    ? `<section class="section">
        <h2>Signature</h2>
        <div class="sig-box">
          ${input.signed.strokes && input.signed.strokes.length > 0 ? `<div class="sig-draw">${renderSignatureSvg(input.signed.strokes)}</div>` : ""}
          <div class="sig-name">Signed as ${escapeHtml(input.signed.signerName)}</div>
          <div class="sig-meta">${escapeHtml(input.signed.signedAtText)} · ${escapeHtml(input.signed.howSigned)}</div>
        </div>
      </section>
      <section class="hashes">
        <div>Fingerprints (SHA-256)</div>
        <div class="mono">Content: ${escapeHtml(input.signed.contentHash)}</div>
        <div class="mono">Signature: ${escapeHtml(input.signed.signatureHash)}</div>
      </section>`
    : `<section class="section">
        <h2>Signature</h2>
        <div class="blank-sig-grid">
          <div class="blank-sig-field">
            <div class="blank-line"></div>
            <div class="blank-label">Recipient signature</div>
          </div>
          <div class="blank-sig-field">
            <div class="blank-line"></div>
            <div class="blank-label">Date</div>
          </div>
          <div class="blank-sig-field">
            <div class="blank-line"></div>
            <div class="blank-label">Printed name (${escapeHtml(input.recipientName)})</div>
          </div>
          <div class="blank-sig-field">
            <div class="blank-line"></div>
            <div class="blank-label">IT witness</div>
          </div>
        </div>
      </section>${
        input.contentHash
          ? `<section class="hashes"><div class="mono">Reference: ${escapeHtml(input.reference)} · Content: ${escapeHtml(input.contentHash)}</div></section>`
          : ""
      }`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.title)}</title>
<style>
  @page { size: letter; margin: 0.6in; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px 32px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #18181b; background: #ffffff; font-size: 13px; line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  @media print { body { padding: 0; } }
  .sheet { max-width: 720px; margin: 0 auto; }
  .bar { height: 4px; background: ${accent}; border-radius: 2px; margin-bottom: 18px; }
  .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
  .brand img { width: 28px; height: 28px; object-fit: contain; border-radius: 6px; }
  .brand-name { font-size: 13px; font-weight: 700; color: #52525b; letter-spacing: 0.02em; text-transform: uppercase; }
  h1 { margin: 0 0 8px; font-size: 22px; line-height: 1.25; font-weight: 700; color: #09090b; }
  .intro { margin: 0 0 14px; font-size: 13.5px; color: #3f3f46; }
  .facts { width: 100%; border-collapse: collapse; margin: 14px 0 18px; border: 1px solid #e4e4e7; border-radius: 8px; }
  .facts td { padding: 7px 12px; border-top: 1px solid #e4e4e7; vertical-align: top; font-size: 12.5px; }
  .facts tr:first-child td { border-top: 0; }
  .facts .k { width: 140px; color: #71717a; font-weight: 600; }
  .section { margin-top: 18px; page-break-inside: avoid; }
  h2 { margin: 0 0 8px; font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #52525b; }
  table.items { width: 100%; border-collapse: collapse; border: 1px solid #e4e4e7; }
  table.items th { text-align: left; padding: 7px 10px; font-size: 11.5px; font-weight: 600; color: #71717a; background: #fafafa; border-bottom: 1px solid #e4e4e7; }
  table.items th.num, table.items td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  table.items td { padding: 8px 10px; border-bottom: 1px solid #f4f4f5; vertical-align: top; }
  table.items tr:last-child td { border-bottom: 0; }
  .item-name { font-weight: 600; color: #18181b; }
  .item-meta { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; color: #71717a; margin-top: 2px; }
  .total-row td { background: #fafafa; font-weight: 600; border-top: 1px solid #e4e4e7; }
  .statement { background: #fafafa; border: 1px solid #e4e4e7; border-radius: 8px; padding: 12px 14px; }
  .statement-p { margin: 0 0 8px; font-size: 12.5px; color: #27272a; }
  .statement-p:last-child { margin-bottom: 0; }
  .sig-box { border: 1px solid #e4e4e7; border-radius: 8px; padding: 12px 14px; }
  .sig-draw { margin-bottom: 10px; }
  .sig-name { font-size: 14px; font-weight: 700; color: #09090b; }
  .sig-meta { font-size: 12px; color: #52525b; margin-top: 2px; }
  .blank-sig-grid { display: grid; grid-template-columns: 1fr 180px; gap: 22px 24px; padding-top: 26px; }
  .blank-line { border-bottom: 1px solid #52525b; height: 22px; }
  .blank-label { font-size: 11px; color: #71717a; margin-top: 4px; }
  .hashes { margin-top: 16px; padding-top: 10px; border-top: 1px solid #e4e4e7; font-size: 10.5px; color: #71717a; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; word-break: break-all; }
  .footer-note { margin: 10px 0 0; font-size: 11px; color: #71717a; }
</style></head><body><div class="sheet">
  <div class="bar"></div>
  <div class="brand">${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="">` : ""}<span class="brand-name">${escapeHtml(input.companyName)}</span></div>
  <h1>${escapeHtml(input.title)}</h1>
  ${introHtml}
  <table class="facts">
    <tr><td class="k">${isSale ? "Buyer" : "Recipient"}</td><td>${escapeHtml(input.recipientEmail ? `${input.recipientName} (${input.recipientEmail})` : input.recipientName)}</td></tr>
    <tr><td class="k">Reference</td><td class="mono">${escapeHtml(input.reference)}</td></tr>
    <tr><td class="k">Requested</td><td>${escapeHtml(input.requestedAtText)}${input.requestedByName ? ` by ${escapeHtml(input.requestedByName)}` : ""}</td></tr>
    ${input.note ? `<tr><td class="k">Note</td><td>${escapeHtml(input.note)}</td></tr>` : ""}
  </table>
  <section class="section">
    <h2>${isSale ? "Device" : `Items (${input.lines.length})`}</h2>
    <table class="items">
      <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">${isSale ? "Sale price" : "Value"}</th></tr></thead>
      <tbody>
        ${itemRows}
        ${totalText ? `<tr class="total-row"><td>${isSale ? "Sale total" : "Recorded value"}</td><td></td><td class="num">${escapeHtml(totalText)}</td></tr>` : ""}
      </tbody>
    </table>
  </section>
  <section class="section">
    <h2>Acceptance statement</h2>
    <div class="statement">${statementHtml}</div>
  </section>
  ${signatureSection}
  ${footerHtml}
</div></body></html>`;
}

export type PrintableReturnReceiptInput = {
  companyName: string;
  primaryColor?: string | null;
  logoUrl?: string | null;
  heading: string;
  body: string;
  footer?: string | null;
  number: string;
  personName: string;
  issuedByName: string;
  issuedAtText: string;
  items: Array<{ assetTag: string; name: string; returnedDay: string }>;
};

/** Clean standalone printable HTML for an offboarding / check-in return receipt. */
export function buildPrintableReturnReceiptHtml(input: PrintableReturnReceiptInput): string {
  const accent = normalizeHexColor(input.primaryColor ?? "") ?? DEFAULT_PRIMARY_COLOR;
  const logoUrl = safeImageUrl(input.logoUrl);
  const bodyHtml = splitHandoffParagraphs(input.body)
    .map((paragraph) => `<p class="body-p">${escapeHtml(paragraph)}</p>`)
    .join("");
  const footerHtml = input.footer?.trim()
    ? splitHandoffParagraphs(input.footer)
        .map((paragraph) => `<p class="footer-note">${escapeHtml(paragraph)}</p>`)
        .join("")
    : "";
  const rows = input.items
    .map(
      (item) =>
        `<tr><td class="mono">${escapeHtml(item.assetTag)}</td><td>${escapeHtml(item.name)}</td><td class="num">${escapeHtml(item.returnedDay)}</td></tr>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.heading)} ${escapeHtml(input.number)}</title>
<style>
  @page { size: letter; margin: 0.6in; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px 32px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #18181b; background: #ffffff; font-size: 13px; line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  @media print { body { padding: 0; } }
  .sheet { max-width: 720px; margin: 0 auto; }
  .bar { height: 4px; background: ${accent}; border-radius: 2px; margin-bottom: 18px; }
  .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
  .brand img { width: 28px; height: 28px; object-fit: contain; border-radius: 6px; }
  .brand-name { font-size: 13px; font-weight: 700; color: #52525b; letter-spacing: 0.02em; text-transform: uppercase; }
  h1 { margin: 0 0 10px; font-size: 22px; font-weight: 700; color: #09090b; }
  .body-p { margin: 0 0 12px; font-size: 13.5px; color: #27272a; }
  .facts { width: 100%; border-collapse: collapse; margin: 14px 0 18px; border: 1px solid #e4e4e7; }
  .facts td { padding: 7px 12px; border-top: 1px solid #e4e4e7; font-size: 12.5px; }
  .facts tr:first-child td { border-top: 0; }
  .facts .k { width: 140px; color: #71717a; font-weight: 600; }
  table.items { width: 100%; border-collapse: collapse; border: 1px solid #e4e4e7; margin-top: 12px; }
  table.items th { text-align: left; padding: 7px 10px; font-size: 11.5px; font-weight: 600; color: #71717a; background: #fafafa; border-bottom: 1px solid #e4e4e7; }
  table.items td { padding: 8px 10px; border-bottom: 1px solid #f4f4f5; }
  table.items tr:last-child td { border-bottom: 0; }
  .num { text-align: right; white-space: nowrap; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .footer-note { margin: 18px 0 0; padding-top: 12px; border-top: 1px solid #e4e4e7; font-size: 11.5px; color: #71717a; }
</style></head><body><div class="sheet">
  <div class="bar"></div>
  <div class="brand">${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="">` : ""}<span class="brand-name">${escapeHtml(input.companyName)}</span></div>
  <h1>${escapeHtml(input.heading)}</h1>
  ${bodyHtml}
  <table class="facts">
    <tr><td class="k">Person</td><td>${escapeHtml(input.personName)}</td></tr>
    <tr><td class="k">Receipt</td><td class="mono">${escapeHtml(input.number)}</td></tr>
    <tr><td class="k">Issued by</td><td>${escapeHtml(input.issuedByName)}</td></tr>
    <tr><td class="k">Issued</td><td>${escapeHtml(input.issuedAtText)}</td></tr>
  </table>
  <table class="items">
    <thead><tr><th>Asset tag</th><th>Item</th><th class="num">Returned</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  ${footerHtml}
</div></body></html>`;
}
