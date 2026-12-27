import {
  DEFAULT_HANDOFF_TEMPLATES,
  HANDOFF_TEMPLATE_KINDS,
  RECEIPT_LEGAL_NOTE,
  receiptReference,
  receiptStatement,
  renderHandoffText,
  type EmailHandoffTemplateFields,
  type EmailHandoffTemplateKind,
  type HandoffTemplateFieldsByKind,
  type HandoffTemplateKind,
  type PrintableReceiptTemplateFields,
  type ReceiptKind,
} from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type Reader = QueryCtx | MutationCtx;

export function fieldsFromDoc<K extends HandoffTemplateKind>(
  kind: K,
  row: Doc<"handoffTemplates"> | null | undefined,
): HandoffTemplateFieldsByKind[K] {
  if (kind === "printable_receipt") {
    const defaults = DEFAULT_HANDOFF_TEMPLATES.printable_receipt;
    if (!row) return { ...defaults } as HandoffTemplateFieldsByKind[K];
    const fields: PrintableReceiptTemplateFields = {
      title: row.title ?? defaults.title,
      intro: row.intro ?? "",
      statement: row.statement ?? defaults.statement,
      footer: row.footer ?? "",
    };
    return fields as HandoffTemplateFieldsByKind[K];
  }
  const defaults = DEFAULT_HANDOFF_TEMPLATES[kind as EmailHandoffTemplateKind];
  if (!row) return { ...defaults } as HandoffTemplateFieldsByKind[K];
  const fields: EmailHandoffTemplateFields = {
    subject: row.subject ?? defaults.subject,
    heading: row.heading ?? defaults.heading,
    body: row.body ?? defaults.body,
    footer: row.footer ?? "",
  };
  return fields as HandoffTemplateFieldsByKind[K];
}

export async function loadHandoffTemplate<K extends HandoffTemplateKind>(
  ctx: Reader,
  tenantId: Id<"tenants">,
  kind: K,
): Promise<{
  isCustom: boolean;
  fields: HandoffTemplateFieldsByKind[K];
  row: Doc<"handoffTemplates"> | null;
}> {
  const row = await ctx.db
    .query("handoffTemplates")
    .withIndex("by_company_and_kind", (q) => q.eq("tenantId", tenantId).eq("kind", kind))
    .unique();
  return {
    isCustom: row !== null,
    fields: fieldsFromDoc(kind, row),
    row,
  };
}

export async function loadAllHandoffTemplates(ctx: Reader, tenantId: Id<"tenants">) {
  const rows = await ctx.db
    .query("handoffTemplates")
    .withIndex("by_company", (q) => q.eq("tenantId", tenantId))
    .take(20);
  const byKind = new Map(rows.map((row) => [row.kind, row]));
  return HANDOFF_TEMPLATE_KINDS.map((kind) => {
    const row = byKind.get(kind) ?? null;
    return {
      kind,
      isCustom: row !== null,
      fields: fieldsFromDoc(kind, row),
      defaults: DEFAULT_HANDOFF_TEMPLATES[kind],
      updatedAt: row?.updatedAt ?? null,
      updatedByUserId: row?.updatedByUserId ?? null,
    };
  });
}

/**
 * Resolves the printable receipt wording for a stored staff receipt row.
 * Custom wording captured at creation time preserves `{{reference}}` (because
 * the reference comes from `contentHash`), so we substitute it here.
 */
export function resolveStoredPrintableReceipt(
  row: Pick<
    Doc<"staffReceipts">,
    "contentHash" | "status" | "customTitle" | "customIntro" | "customStatement" | "customFooter"
  >,
  kind: ReceiptKind,
  inPerson: boolean,
): {
  title: string;
  intro: string | null;
  statement: string;
  footer: string | null;
  hasCustomWording: boolean;
} {
  const reference = receiptReference(row.contentHash);
  const resolveRef = (value: string) => renderHandoffText(value, { reference });
  const hasCustomWording =
    row.customTitle !== undefined ||
    row.customIntro !== undefined ||
    row.customStatement !== undefined ||
    row.customFooter !== undefined;

  if (!hasCustomWording || kind === "sale") {
    const isSale = kind === "sale";
    const defaultTitle =
      row.status === "signed"
        ? isSale
          ? `Signed sale receipt ${reference}`
          : `Signed receipt ${reference}`
        : isSale
          ? `Sale receipt ${reference}`
          : `Equipment receipt ${reference}`;
    return {
      title: defaultTitle,
      intro: null,
      statement: receiptStatement(kind, inPerson),
      footer: RECEIPT_LEGAL_NOTE,
      hasCustomWording: false,
    };
  }

  return {
    title: row.customTitle !== undefined ? resolveRef(row.customTitle) : `Equipment receipt ${reference}`,
    intro: row.customIntro !== undefined && row.customIntro.trim() ? resolveRef(row.customIntro) : null,
    statement: row.customStatement !== undefined ? resolveRef(row.customStatement) : receiptStatement(kind, inPerson),
    footer: row.customFooter !== undefined ? (row.customFooter.trim() ? resolveRef(row.customFooter) : null) : RECEIPT_LEGAL_NOTE,
    hasCustomWording: true,
  };
}
