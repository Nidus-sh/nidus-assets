/**
 * Personal and company-shared saved filter views for Assets.
 *
 * Anyone with `assets.read` can save and manage their own views. Sharing a
 * view with the whole company requires `admin.access` (or `assets.write` +
 * all-locations access) so scoped technicians don't publish out-of-scope views.
 */
import {
  SAVED_VIEW_NAME_MAX,
  SAVED_VIEWS_MAX,
  cleanSavedViewFilters,
  type AssetSavedViewFilters,
} from "@itam/shared";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { writeAudit } from "./lib/audit";
import { itamError } from "./lib/errors";
import { requireScoped } from "./lib/locationScope";

export const list = query({
  args: {},
  handler: async (ctx) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const rows = await ctx.db
      .query("savedViews")
      .withIndex("by_company_and_kind", (q) => q.eq("tenantId", tenantId).eq("kind", "assets"))
      .take(SAVED_VIEWS_MAX * 2);
    const visible = rows
      .filter((row) => row.shared || row.ownerUserId === access.user._id)
      .sort((a, b) => Number(b.shared) - Number(a.shared) || a.name.localeCompare(b.name));
    const canShare =
      access.scope.all &&
      (access.permissions.includes("admin.access") || access.permissions.includes("assets.write"));
    return {
      canShare,
      views: visible.map((row) => {
        let filters: AssetSavedViewFilters = {};
        try {
          filters = cleanSavedViewFilters(JSON.parse(row.filtersJson) as AssetSavedViewFilters);
        } catch {
          filters = {};
        }
        return {
          id: row._id,
          name: row.name,
          shared: row.shared,
          isOwner: row.ownerUserId === access.user._id,
          canDelete: row.ownerUserId === access.user._id || access.permissions.includes("admin.access"),
          filters,
          updatedAt: row.updatedAt,
        };
      }),
    };
  },
});

export const save = mutation({
  args: {
    viewId: v.optional(v.id("savedViews")),
    name: v.string(),
    shared: v.boolean(),
    filtersJson: v.string(),
  },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const tenantId = access.company._id;
    const name = args.name.trim().replace(/\s+/g, " ").slice(0, SAVED_VIEW_NAME_MAX);
    if (!name) throw itamError("BAD_REQUEST", "Give this view a name.");
    const canShare =
      access.scope.all &&
      (access.permissions.includes("admin.access") || access.permissions.includes("assets.write"));
    if (args.shared && !canShare) {
      throw itamError("FORBIDDEN", "Only company-wide asset editors or admins can share views.");
    }
    let parsed: AssetSavedViewFilters;
    try {
      parsed = cleanSavedViewFilters(JSON.parse(args.filtersJson) as AssetSavedViewFilters);
    } catch {
      throw itamError("BAD_REQUEST", "Filters could not be read.");
    }
    const cleanedJson = JSON.stringify(parsed);
    const now = Date.now();

    if (args.viewId) {
      const existing = await ctx.db.get(args.viewId);
      if (!existing || existing.tenantId !== tenantId) {
        throw itamError("NOT_FOUND", "Saved view was not found.");
      }
      if (existing.ownerUserId !== access.user._id && !access.permissions.includes("admin.access")) {
        throw itamError("FORBIDDEN", "You can only edit your own saved views.");
      }
      await ctx.db.patch(existing._id, {
        name,
        shared: args.shared,
        filtersJson: cleanedJson,
        updatedAt: now,
      });
      await writeAudit(ctx, {
        tenantId,
        actorUserId: access.user._id,
        action: "saved_view.updated",
        entityTable: "savedViews",
        entityId: existing._id,
        afterJson: JSON.stringify({ name, shared: args.shared }),
      });
      return { viewId: existing._id };
    }

    const existingRows = await ctx.db
      .query("savedViews")
      .withIndex("by_company_and_kind", (q) => q.eq("tenantId", tenantId).eq("kind", "assets"))
      .take(SAVED_VIEWS_MAX + 5);
    const mineOrShared = existingRows.filter((r) => r.shared || r.ownerUserId === access.user._id);
    if (mineOrShared.length >= SAVED_VIEWS_MAX) {
      throw itamError("BAD_REQUEST", `You can keep at most ${SAVED_VIEWS_MAX} saved views. Delete one first.`);
    }

    const viewId = await ctx.db.insert("savedViews", {
      tenantId,
      kind: "assets",
      name,
      filtersJson: cleanedJson,
      shared: args.shared,
      ownerUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "saved_view.created",
      entityTable: "savedViews",
      entityId: viewId,
      afterJson: JSON.stringify({ name, shared: args.shared }),
    });
    return { viewId };
  },
});

export const remove = mutation({
  args: { viewId: v.id("savedViews") },
  handler: async (ctx, args) => {
    const access = await requireScoped(ctx, "assets.read");
    const row = await ctx.db.get(args.viewId);
    if (!row || row.tenantId !== access.company._id) {
      throw itamError("NOT_FOUND", "Saved view was not found.");
    }
    if (row.ownerUserId !== access.user._id && !access.permissions.includes("admin.access")) {
      throw itamError("FORBIDDEN", "You can only delete your own saved views.");
    }
    await ctx.db.delete(row._id);
    await writeAudit(ctx, {
      tenantId: row.tenantId,
      actorUserId: access.user._id,
      action: "saved_view.deleted",
      entityTable: "savedViews",
      entityId: row._id,
      beforeJson: JSON.stringify({ name: row.name, shared: row.shared }),
    });
    return { ok: true };
  },
});
