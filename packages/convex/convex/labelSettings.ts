/**
 * Per-company default label template settings (printer stock, barcode type,
 * printed fields, and optional return footer).
 *
 * Anyone signed in to the company can read the template when printing labels;
 * only admins (`admin.access`) can change or reset it.
 */
import { DEFAULT_LABEL_TEMPLATE, normalizeLabelTemplate } from "@itam/shared";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireActor, requirePermission } from "./lib/access";
import { writeAudit } from "./lib/audit";
import { extendedLabelSizeId, labelBarcodeKind } from "./validators";

export const get = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireActor(ctx);
    const row = await ctx.db
      .query("labelSettings")
      .withIndex("by_tenant", (q) => q.eq("tenantId", access.company._id))
      .unique();
    const template = normalizeLabelTemplate(
      row
        ? {
            defaultSizeId: row.defaultSizeId,
            barcodeKind: row.barcodeKind,
            showTag: row.showTag,
            showName: row.showName,
            showSerial: row.showSerial,
            showModel: row.showModel,
            showCompany: row.showCompany,
            footerText: row.footerText ?? "",
          }
        : DEFAULT_LABEL_TEMPLATE,
    );
    return {
      ...template,
      companyName: access.company.brandName || access.company.name,
      isCustom: row !== null,
      updatedAt: row?.updatedAt ?? null,
    };
  },
});

export const save = mutation({
  args: {
    defaultSizeId: extendedLabelSizeId,
    barcodeKind: labelBarcodeKind,
    showTag: v.boolean(),
    showName: v.boolean(),
    showSerial: v.boolean(),
    showModel: v.boolean(),
    showCompany: v.boolean(),
    footerText: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, "admin.access");
    const tenantId = access.company._id;
    const normalized = normalizeLabelTemplate(args);
    const existing = await ctx.db
      .query("labelSettings")
      .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
      .unique();
    const next = {
      tenantId,
      defaultSizeId: normalized.defaultSizeId,
      barcodeKind: normalized.barcodeKind,
      showTag: normalized.showTag,
      showName: normalized.showName,
      showSerial: normalized.showSerial,
      showModel: normalized.showModel,
      showCompany: normalized.showCompany,
      ...(normalized.footerText ? { footerText: normalized.footerText } : {}),
      updatedByUserId: access.user._id,
      updatedAt: Date.now(),
    };
    if (existing) {
      await ctx.db.replace(existing._id, next);
    } else {
      await ctx.db.insert("labelSettings", next);
    }
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "admin.label_settings_updated",
      entityTable: "tenants",
      entityId: tenantId,
      afterJson: JSON.stringify(normalized),
    });
    return { ok: true };
  },
});

export const reset = mutation({
  args: {},
  handler: async (ctx) => {
    const access = await requirePermission(ctx, "admin.access");
    const existing = await ctx.db
      .query("labelSettings")
      .withIndex("by_tenant", (q) => q.eq("tenantId", access.company._id))
      .unique();
    if (existing) {
      await ctx.db.delete(existing._id);
      await writeAudit(ctx, {
        tenantId: access.company._id,
        actorUserId: access.user._id,
        action: "admin.label_settings_reset",
        entityTable: "tenants",
        entityId: access.company._id,
      });
    }
    return { ok: true };
  },
});
