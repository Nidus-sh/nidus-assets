import {
  buildPrintableReceiptHtml,
  DEFAULT_HANDOFF_TEMPLATES,
  renderHandoffText,
  sampleHandoffValues,
  samplePrintableReceiptLines,
  validateHandoffTemplate,
  type EmailHandoffTemplateFields,
  type PrintableReceiptTemplateFields,
} from "@itam/shared";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { companyEmailBrand } from "./lib/email/brand";
import {
  acknowledgmentEmail,
  checkinEmail,
  receiptEmail,
  signedReceiptEmail,
} from "./lib/email/templates";
import { itamError } from "./lib/errors";
import { loadAllHandoffTemplates } from "./lib/handoffTemplates";
import { formatPdfWhen } from "./lib/receiptPdf";
import { publicCompanyUrl, signupPolicy } from "./lib/tenets";
import { handoffTemplateKind } from "./validators";

/**
 * Editable company templates for checkout, check-in, receipt emails, and
 * printable acceptance forms (#155). Admin-only (`admin.access`).
 */

const templateFieldArgs = {
  subject: v.optional(v.string()),
  heading: v.optional(v.string()),
  body: v.optional(v.string()),
  title: v.optional(v.string()),
  intro: v.optional(v.string()),
  statement: v.optional(v.string()),
  footer: v.optional(v.string()),
};

export const list = query({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const rows = await loadAllHandoffTemplates(ctx, access.company._id);
    const updaterIds = [...new Set(rows.map((row) => row.updatedByUserId).filter((id): id is Id<"users"> => id !== null))];
    const updaterNames = new Map<Id<"users">, string>();
    for (const userId of updaterIds) {
      const user = await ctx.db.get(userId);
      if (user && user.tenantId === access.company._id) {
        updaterNames.set(userId, user.displayName);
      }
    }
    const brand = await companyEmailBrand(ctx, access.company);
    return {
      company: {
        name: brand.name,
        primaryColor: brand.primaryColor,
        accentColor: brand.accentColor,
        logoUrl: brand.logoUrl ?? null,
        timeZone: access.company.timeZone ?? null,
      },
      templates: rows.map((row) => ({
        kind: row.kind,
        isCustom: row.isCustom,
        fields: row.fields,
        defaults: row.defaults,
        updatedAt: row.updatedAt,
        updatedByName: row.updatedByUserId ? (updaterNames.get(row.updatedByUserId) ?? null) : null,
      })),
    };
  },
});

export const preview = query({
  args: {
    kind: handoffTemplateKind,
    ...templateFieldArgs,
    /** For printable_receipt preview: show a signed receipt or a blank paper form. */
    signedPreview: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const brand = await companyEmailBrand(ctx, access.company);
    const timeZone = access.company.timeZone ?? null;
    const now = Date.UTC(2026, 11, 26, 15, 0);
    const sample = sampleHandoffValues(args.kind, { companyName: brand.name, nowMs: now, timeZone });
    const policy = await signupPolicy(ctx);
    const baseUrl = publicCompanyUrl(access.company.slug, policy.apexDomain);

    const validated = validateHandoffTemplate(args.kind, args);
    const error = validated.ok ? null : validated.error;
    const unknownPlaceholders = validated.ok ? [] : (validated.unknownPlaceholders ?? []);

    if (args.kind === "printable_receipt") {
      const fields: PrintableReceiptTemplateFields = validated.ok
        ? (validated.fields as PrintableReceiptTemplateFields)
        : {
            title: args.title ?? DEFAULT_HANDOFF_TEMPLATES.printable_receipt.title,
            intro: args.intro ?? "",
            statement: args.statement ?? DEFAULT_HANDOFF_TEMPLATES.printable_receipt.statement,
            footer: args.footer ?? "",
          };
      const title = renderHandoffText(fields.title, sample).trim() || `Equipment receipt ${sample.reference}`;
      const intro = renderHandoffText(fields.intro, sample).trim() || null;
      const statement = renderHandoffText(fields.statement, sample).trim() || DEFAULT_HANDOFF_TEMPLATES.printable_receipt.statement;
      const footer = renderHandoffText(fields.footer, sample).trim() || null;
      const showSigned = args.signedPreview === true;
      const html = buildPrintableReceiptHtml({
        kind: "handoff",
        companyName: brand.name,
        primaryColor: brand.primaryColor,
        logoUrl: brand.logoUrl ?? null,
        title,
        intro,
        reference: sample.reference,
        status: showSigned ? "signed" : "pending",
        recipientName: sample.person,
        recipientEmail: "alex.rivera@example.com",
        requestedByName: sample.issued_by,
        requestedAtText: formatPdfWhen(now, timeZone),
        note: sample.note,
        lines: samplePrintableReceiptLines(),
        statement,
        footer,
        signed: showSigned
          ? {
              signerName: sample.person,
              signedAtText: formatPdfWhen(now + 15 * 60_000, timeZone),
              howSigned: `Signed in to their own account as ${sample.person}`,
              strokes: null,
              contentHash: "3f9a21c0e4b8d7a1c2f5e6b7a8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7",
              signatureHash: "7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b",
            }
          : null,
      });
      return {
        kind: args.kind,
        subject: title,
        html,
        text: [title, intro, statement, footer].filter(Boolean).join("\n\n"),
        error,
        unknownPlaceholders,
      };
    }

    const fallbackDefaults = DEFAULT_HANDOFF_TEMPLATES[args.kind];
    const emailFields: EmailHandoffTemplateFields = validated.ok
      ? (validated.fields as EmailHandoffTemplateFields)
      : {
          subject: args.subject ?? fallbackDefaults.subject,
          heading: args.heading ?? fallbackDefaults.heading,
          body: args.body ?? fallbackDefaults.body,
          footer: args.footer ?? "",
        };

    const rendered =
      args.kind === "checkout_email"
        ? acknowledgmentEmail(brand, {
            assetTag: sample.asset_tag,
            assetName: sample.asset_name,
            signInUrl: baseUrl,
            personName: sample.person,
            assignedAt: now,
            issuedByName: sample.issued_by,
            note: sample.note,
            timeZone,
            template: emailFields,
          })
        : args.kind === "checkin_email"
          ? checkinEmail(brand, {
              personName: sample.person,
              issuedByName: sample.issued_by,
              returnedAt: now,
              items: [
                { assetTag: "NB-0042", name: 'MacBook Pro 14"', returnedAt: now },
                { assetTag: "MON-0118", name: 'Dell 27" Monitor', returnedAt: now },
              ],
              reference: sample.reference,
              condition: sample.condition,
              note: sample.note,
              timeZone,
              template: emailFields,
            })
          : args.kind === "receipt_email"
            ? receiptEmail(brand, {
                kind: "handoff",
                link: `${baseUrl}/sign-receipt?token=example`,
                reference: sample.reference,
                recipientName: sample.person,
                itemNames: ['NB-0042 MacBook Pro 14"', 'MON-0118 Dell 27" Monitor'],
                requestedByName: sample.issued_by,
                expiresAt: now + 14 * 24 * 60 * 60 * 1000,
                requestedAt: now,
                note: sample.note,
                timeZone,
                template: emailFields,
              })
            : signedReceiptEmail(brand, {
                kind: "handoff",
                reference: sample.reference,
                recipientName: sample.person,
                itemNames: ['NB-0042 MacBook Pro 14"', 'MON-0118 Dell 27" Monitor'],
                signedAtText: formatPdfWhen(now, timeZone),
                howSigned: `Signed in to their own account as ${sample.person}`,
                viewLink: `${baseUrl}/receipts/example`,
                signedAt: now,
                requestedByName: sample.issued_by,
                note: sample.note,
                timeZone,
                template: emailFields,
              });

    return {
      kind: args.kind,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      error,
      unknownPlaceholders,
    };
  },
});

export const save = mutation({
  args: {
    kind: handoffTemplateKind,
    ...templateFieldArgs,
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const validated = validateHandoffTemplate(args.kind, args);
    if (!validated.ok) {
      throw itamError("BAD_REQUEST", validated.error);
    }
    const existing = await ctx.db
      .query("handoffTemplates")
      .withIndex("by_company_and_kind", (q) => q.eq("tenantId", access.company._id).eq("kind", args.kind))
      .unique();
    const now = Date.now();
    if (validated.isDefault) {
      if (existing) {
        await ctx.db.delete(existing._id);
        await writeAudit(ctx, {
          tenantId: access.company._id,
          actorUserId: access.user._id,
          action: "admin.handoff_template_reset",
          entityTable: "handoffTemplates",
          entityId: existing._id,
          afterJson: JSON.stringify({ kind: args.kind, isCustom: false }),
        });
      }
      return { kind: args.kind, isCustom: false, updatedAt: now };
    }

    const patch =
      args.kind === "printable_receipt"
        ? (() => {
            const fields = validated.fields as PrintableReceiptTemplateFields;
            return {
              subject: undefined,
              heading: undefined,
              body: undefined,
              title: fields.title,
              intro: fields.intro,
              statement: fields.statement,
              footer: fields.footer,
              updatedAt: now,
              updatedByUserId: access.user._id,
            };
          })()
        : (() => {
            const fields = validated.fields as EmailHandoffTemplateFields;
            return {
              subject: fields.subject,
              heading: fields.heading,
              body: fields.body,
              title: undefined,
              intro: undefined,
              statement: undefined,
              footer: fields.footer,
              updatedAt: now,
              updatedByUserId: access.user._id,
            };
          })();

    let id: Id<"handoffTemplates">;
    if (existing) {
      await ctx.db.patch(existing._id, patch);
      id = existing._id;
    } else {
      id = await ctx.db.insert("handoffTemplates", {
        tenantId: access.company._id,
        kind: args.kind,
        ...patch,
      });
    }
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.handoff_template_saved",
      entityTable: "handoffTemplates",
      entityId: id,
      afterJson: JSON.stringify({ kind: args.kind, isCustom: true }),
    });
    return { kind: args.kind, isCustom: true, updatedAt: now };
  },
});

export const reset = mutation({
  args: { kind: handoffTemplateKind },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const existing = await ctx.db
      .query("handoffTemplates")
      .withIndex("by_company_and_kind", (q) => q.eq("tenantId", access.company._id).eq("kind", args.kind))
      .unique();
    if (!existing) {
      return { kind: args.kind, reset: false };
    }
    await ctx.db.delete(existing._id);
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "admin.handoff_template_reset",
      entityTable: "handoffTemplates",
      entityId: existing._id,
      afterJson: JSON.stringify({ kind: args.kind, isCustom: false }),
    });
    return { kind: args.kind, reset: true };
  },
});

export const resetAll = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const rows = await ctx.db
      .query("handoffTemplates")
      .withIndex("by_company", (q) => q.eq("tenantId", access.company._id))
      .take(20);
    for (const row of rows) {
      await ctx.db.delete(row._id);
    }
    if (rows.length > 0) {
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: "admin.handoff_template_reset",
        entityTable: "tenants",
        entityId: access.company._id,
        afterJson: JSON.stringify({ kinds: rows.map((row) => row.kind), count: rows.length }),
      });
    }
    return { resetCount: rows.length };
  },
});
