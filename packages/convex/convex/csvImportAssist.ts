/**
 * AI-assisted CSV column mapping, cleanup suggestions, and existing-inventory
 * duplicate checks before dry-run imports (#218).
 *
 * Enforces the same company, `imports` module, role (`assets.write` for assets,
 * `inventory.write` for stock), and all-locations scope (`assertUnscoped`)
 * restrictions as `imports.ts`, and re-verifies every restriction immediately
 * before calling the company's configured AI provider. Only column headers,
 * up to 10 bounded preview rows, and allowed target column names are sent to
 * the provider — never full files or existing company records.
 */

import {
  CSV_IMPORT_ASSIST_MAX_CELL_CHARS,
  CSV_IMPORT_ASSIST_MAX_COLUMNS,
  CSV_IMPORT_ASSIST_SAMPLE_ROWS,
  buildCsvTargetFields,
  canonicalAssetTag,
  canonicalSku,
  normalizeSerial,
  type CsvAssistSuggestion,
  type CsvDuplicateFlag,
  type CsvTargetField,
  type ImportKind,
} from "@itam/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { loadFields } from "./assets";
import { grantsForUser, requirePermission } from "./lib/access";
import { resolveAiFor } from "./lib/aiConfig";
import { findAssetByTag } from "./lib/assetTags";
import { writeAudit } from "./lib/audit";
import { requireCompanyDoc } from "./lib/company";
import { itamError } from "./lib/errors";
import { assertModuleOn, hasFeature, loadModules } from "./lib/features";
import { assertUnscoped, denialFor, loadLocationScope } from "./lib/locationScope";
import { consumeRateLimits } from "./lib/rateLimit";
import { activeDefinitions } from "./recordFields";

type Reader = QueryCtx | MutationCtx;

const STALE_RUN_MS = 3 * 60_000;
const MAX_DUPLICATE_CHECK_KEYS = 500;
const MAX_DUPLICATE_CHECK_SERIALS = 1000;
const FILE_NAME_MAX = 120;

const importKindValidator = v.union(v.literal("assets"), v.literal("stock"));

export type CsvAssistSamplePayload = {
  kind: ImportKind;
  headers: string[];
  totalRows: number;
  sampleRows: string[][];
  targets: CsvTargetField[];
};

function requiredPermissionFor(kind: ImportKind) {
  return kind === "stock" ? ("inventory.write" as const) : ("assets.write" as const);
}

/**
 * Enforces active company, `imports` module, `assets.write`/`inventory.write`,
 * and all-locations scope (`assertUnscoped`), matching `imports.ts`.
 */
async function requireCsvAssistAccess(ctx: Reader, kind: ImportKind, action: string) {
  const access = await requirePermission(ctx, requiredPermissionFor(kind));
  await assertModuleOn(ctx, access.company._id, "imports");
  assertUnscoped(await loadLocationScope(ctx, access), denialFor(access, action), "A CSV import");
  return access;
}

async function loadAllowedTargets(ctx: Reader, tenantId: Id<"tenants">, kind: ImportKind): Promise<CsvTargetField[]> {
  const categories = (
    await ctx.db
      .query("categories")
      .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
      .take(500)
  ).filter((category) => (kind === "stock" ? category.kind === "stock" : category.kind !== "stock"));

  const byKey = new Map<string, { key: string; label: string; fieldType: string }>();
  for (const category of categories) {
    for (const field of await loadFields(ctx, category)) {
      if (field.isArchived || byKey.has(field.key)) continue;
      byKey.set(field.key, { key: field.key, label: field.label, fieldType: field.fieldType });
    }
  }
  const categoryFields = [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  const recordFields =
    kind === "stock"
      ? (await activeDefinitions(ctx, tenantId, "stockItems"))
          .map((field) => ({ key: field.key, label: field.label, fieldType: field.fieldType }))
          .sort((a, b) => a.key.localeCompare(b.key))
      : [];

  return buildCsvTargetFields(kind, categoryFields, recordFields);
}

function parseSuggestion(json: string | undefined): CsvAssistSuggestion | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as CsvAssistSuggestion;
  } catch {
    return null;
  }
}

function presentRun(row: Doc<"csvImportAssistRuns">) {
  const stale = row.status === "running" && Date.now() - row.updatedAt >= STALE_RUN_MS;
  return {
    id: row._id,
    kind: row.kind,
    fileName: row.fileName ?? null,
    status: stale ? ("failed" as const) : row.status,
    readBy: row.readBy ?? null,
    error: stale
      ? "The CSV mapping request did not finish. Your manual mappings are unchanged; try again."
      : (row.error ?? null),
    suggestion: parseSuggestion(row.resultJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Returns whether AI CSV mapping & cleanup is enabled for this company and user,
 * plus the full list of allowed import target columns (including `field:` and
 * stock `record_field:` custom fields).
 */
export const status = query({
  args: { kind: importKindValidator },
  handler: async (ctx, args) => {
    const access = await requirePermission(ctx, requiredPermissionFor(args.kind));
    await assertModuleOn(ctx, access.company._id, "imports");
    const scope = await loadLocationScope(ctx, access);
    const targets = await loadAllowedTargets(ctx, access.company._id, args.kind);
    if (!scope.all) {
      return {
        enabled: false,
        scopeBlocked: true,
        readBy: null as string | null,
        disabledReason: "A CSV import covers every location, so it needs access to all locations.",
        targets,
      };
    }
    const ai = await resolveAiFor(ctx, access.company._id, "csvImport");
    return {
      enabled: ai.enabled,
      scopeBlocked: false,
      readBy: ai.enabled ? `${ai.call.provider}:${ai.call.model}` : null,
      disabledReason: ai.enabled ? null : ai.reason,
      targets,
    };
  },
});

/**
 * Checks mapped keys (asset tags / SKUs) and asset serials against existing
 * company records before running the full dry run, flagging likely duplicates,
 * updates, former-tag aliases, archived collisions, and leading-zero variants.
 */
export const checkDuplicates = query({
  args: {
    kind: importKindValidator,
    keys: v.array(v.object({ row: v.number(), key: v.string() })),
    serials: v.optional(
      v.array(
        v.object({
          row: v.number(),
          key: v.optional(v.union(v.string(), v.null())),
          serial: v.string(),
        }),
      ),
    ),
  },
  handler: async (ctx, args): Promise<{ flags: CsvDuplicateFlag[] }> => {
    const access = await requireCsvAssistAccess(ctx, args.kind, "csv_import_assist.duplicates");
    const tenantId = access.company._id;
    const flags: CsvDuplicateFlag[] = [];
    const boundedKeys = args.keys.slice(0, MAX_DUPLICATE_CHECK_KEYS);

    if (args.kind === "assets") {
      const tagCache = new Map<string, Awaited<ReturnType<typeof findAssetByTag>>>();
      const lookupTag = async (tag: string) => {
        if (!tagCache.has(tag)) {
          tagCache.set(tag, await findAssetByTag(ctx, tenantId, tag));
        }
        return tagCache.get(tag) ?? null;
      };

      const seenExisting = new Set<string>();
      for (const entry of boundedKeys) {
        const canonical = canonicalAssetTag(entry.key);
        if (!canonical) continue;
        const found = await lookupTag(canonical);
        if (found?.viaAlias) {
          flags.push({
            id: `existing:alias:${entry.row}:${canonical}`,
            severity: "error",
            scope: "existing_record",
            kind: "existing_alias",
            rows: [entry.row],
            value: canonical,
            relatedValue: found.asset.assetTag,
            message: `Row ${entry.row}: ${canonical} is a former tag of existing asset ${found.asset.assetTag} (${found.asset.name}).`,
          });
          continue;
        }
        if (found) {
          const dedupeKey = `${entry.row}:${canonical}`;
          if (seenExisting.has(dedupeKey)) continue;
          seenExisting.add(dedupeKey);
          if (found.asset.isArchived) {
            flags.push({
              id: `existing:archived_tag:${entry.row}:${canonical}`,
              severity: "error",
              scope: "existing_record",
              kind: "existing_tag",
              rows: [entry.row],
              value: canonical,
              message: `Row ${entry.row}: asset tag ${canonical} belongs to archived asset ${found.asset.name}. Restore it first.`,
            });
          } else if (found.asset.status === "assigned" || found.asset.assigneeId) {
            flags.push({
              id: `existing:assigned_tag:${entry.row}:${canonical}`,
              severity: "warning",
              scope: "existing_record",
              kind: "existing_tag",
              rows: [entry.row],
              value: canonical,
              message: `Row ${entry.row}: asset tag ${canonical} already exists (${found.asset.name}) and is assigned. Return it before importing changes.`,
            });
          } else {
            flags.push({
              id: `existing:tag:${entry.row}:${canonical}`,
              severity: "warning",
              scope: "existing_record",
              kind: "existing_tag",
              rows: [entry.row],
              value: canonical,
              message: `Row ${entry.row}: asset tag ${canonical} already exists (${found.asset.name}). Importing will update it.`,
            });
          }
          continue;
        }
        if (/^0+\d/.test(canonical)) {
          const stripped = canonical.replace(/^0+(?=\d)/, "");
          if (stripped && stripped !== canonical) {
            const variant = await lookupTag(stripped);
            if (variant) {
              flags.push({
                id: `existing:near_tag:${entry.row}:${canonical}:${variant.asset.assetTag}`,
                severity: "warning",
                scope: "existing_record",
                kind: "near_key",
                rows: [entry.row],
                value: canonical,
                relatedValue: variant.asset.assetTag,
                message: `Row ${entry.row}: tag ${canonical} looks like existing asset ${variant.asset.assetTag} (${variant.asset.name}), differing only by leading zeros.`,
              });
            }
          }
        }
      }

      const serialCache = new Map<string, Doc<"assets"> | null>();
      const boundedSerials = (args.serials ?? []).slice(0, MAX_DUPLICATE_CHECK_SERIALS);
      for (const entry of boundedSerials) {
        const norm = normalizeSerial(entry.serial);
        if (!norm) continue;
        let owner = serialCache.get(norm);
        if (owner === undefined) {
          const match = await ctx.db
            .query("assetSerials")
            .withIndex("by_company_and_serial", (q) => q.eq("tenantId", tenantId).eq("serialNormalized", norm))
            .first();
          if (match) {
            const asset = await ctx.db.get(match.assetId);
            owner = asset && asset.tenantId === tenantId ? asset : null;
          } else {
            owner = null;
          }
          serialCache.set(norm, owner);
        }
        if (!owner) continue;
        const rowCanonicalTag = entry.key ? canonicalAssetTag(entry.key) : null;
        if (rowCanonicalTag && owner.assetTag === rowCanonicalTag) {
          continue;
        }
        flags.push({
          id: `existing:serial:${entry.row}:${norm}`,
          severity: "error",
          scope: "existing_record",
          kind: "existing_serial",
          rows: [entry.row],
          value: entry.serial,
          relatedValue: owner.assetTag,
          message: `Row ${entry.row}: serial ${entry.serial} is already on existing asset ${owner.assetTag} (${owner.name}).`,
        });
      }
    } else {
      const skuCache = new Map<string, Doc<"stockItems"> | null>();
      const lookupSku = async (sku: string) => {
        if (!skuCache.has(sku)) {
          skuCache.set(
            sku,
            await ctx.db
              .query("stockItems")
              .withIndex("by_company_and_sku", (q) => q.eq("tenantId", tenantId).eq("sku", sku))
              .unique(),
          );
        }
        return skuCache.get(sku) ?? null;
      };

      const rowsBySku = new Map<string, number[]>();
      for (const entry of boundedKeys) {
        const canonical = canonicalSku(entry.key);
        if (!canonical) continue;
        const list = rowsBySku.get(canonical) ?? [];
        list.push(entry.row);
        rowsBySku.set(canonical, list);
      }

      for (const [canonical, rows] of rowsBySku) {
        const existing = await lookupSku(canonical);
        if (existing) {
          if (existing.isArchived) {
            flags.push({
              id: `existing:archived_sku:${canonical}`,
              severity: "error",
              scope: "existing_record",
              kind: "existing_sku",
              rows,
              value: canonical,
              message: `Row${rows.length === 1 ? "" : "s"} ${rows.join(", ")}: SKU ${canonical} is archived (${existing.name}). Restore it before importing.`,
            });
          } else {
            flags.push({
              id: `existing:sku:${canonical}`,
              severity: "warning",
              scope: "existing_record",
              kind: "existing_sku",
              rows,
              value: canonical,
              message: `Row${rows.length === 1 ? "" : "s"} ${rows.join(", ")}: SKU ${canonical} already exists (${existing.name}). Importing will update it and adjust stock.`,
            });
          }
          continue;
        }
        if (/^0+\d/.test(canonical)) {
          const stripped = canonical.replace(/^0+(?=\d)/, "");
          if (stripped && stripped !== canonical) {
            const variant = await lookupSku(stripped);
            if (variant) {
              flags.push({
                id: `existing:near_sku:${canonical}:${variant.sku}`,
                severity: "warning",
                scope: "existing_record",
                kind: "near_key",
                rows,
                value: canonical,
                relatedValue: variant.sku,
                message: `Row${rows.length === 1 ? "" : "s"} ${rows.join(", ")}: SKU ${canonical} looks like existing stock item ${variant.sku} (${variant.name}), differing only by leading zeros.`,
              });
            }
          }
        }
      }
    }

    return { flags: flags.slice(0, 100) };
  },
});

/** Reads one AI CSV mapping run belonging to the current user (or company admin). */
export const get = query({
  args: { runId: v.id("csvImportAssistRuns") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.runId);
    if (!row) return null;
    const access = await requireCsvAssistAccess(ctx, row.kind, "csv_import_assist.get");
    if (row.tenantId !== access.company._id) return null;
    if (row.requestedByUserId !== access.user._id && !access.permissions.includes("admin.access")) {
      return null;
    }
    return presentRun(row);
  },
});

/**
 * Starts an AI column-mapping & cleanup suggestion run using ONLY the uploaded
 * CSV headers, a small preview of up to 10 rows, and the company's allowed
 * target import fields.
 */
export const start = mutation({
  args: {
    kind: importKindValidator,
    fileName: v.optional(v.string()),
    headers: v.array(v.string()),
    sampleRows: v.array(v.array(v.string())),
    totalRows: v.number(),
  },
  handler: async (ctx, args) => {
    const access = await requireCsvAssistAccess(ctx, args.kind, "csv_import_assist.start");
    const tenantId = access.company._id;

    const ai = await resolveAiFor(ctx, tenantId, "csvImport");
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }

    const headers = args.headers
      .slice(0, CSV_IMPORT_ASSIST_MAX_COLUMNS)
      .map((header, index) => header.trim().slice(0, CSV_IMPORT_ASSIST_MAX_CELL_CHARS) || `Column ${index + 1}`);
    if (headers.length === 0) {
      throw itamError("BAD_REQUEST", "The CSV file has no headers to map.");
    }
    const sampleRows = args.sampleRows
      .slice(0, CSV_IMPORT_ASSIST_SAMPLE_ROWS)
      .map((row) => headers.map((_, colIdx) => (row[colIdx] ?? "").slice(0, CSV_IMPORT_ASSIST_MAX_CELL_CHARS)));
    if (sampleRows.length === 0) {
      throw itamError("BAD_REQUEST", "Add at least one data row before requesting AI mapping suggestions.");
    }

    const limitMessage = "Too many CSV mapping suggestions right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `csv-assist:user:${access.user._id}`, windowMs: 60_000, max: 10, message: limitMessage },
        { key: `csv-assist:company:${tenantId}`, windowMs: 60_000, max: 30, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    const targets = await loadAllowedTargets(ctx, tenantId, args.kind);
    const payload: CsvAssistSamplePayload = {
      kind: args.kind,
      headers,
      totalRows: Math.max(sampleRows.length, Math.min(Math.floor(args.totalRows), 100_000)),
      sampleRows,
      targets,
    };

    const fileName = args.fileName?.trim().slice(0, FILE_NAME_MAX) || undefined;
    const now = Date.now();
    const runId = await ctx.db.insert("csvImportAssistRuns", {
      tenantId,
      kind: args.kind,
      ...(fileName ? { fileName } : {}),
      status: "running",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      sampleJson: JSON.stringify(payload),
      requestedByUserId: access.user._id,
      createdAt: now,
      updatedAt: now,
    });

    await ctx.scheduler.runAfter(0, internal.csvImportAssistAnalyze.run, { runId });
    await writeAudit(ctx, {
      tenantId,
      actorUserId: access.user._id,
      action: "csv_import_assist.started",
      entityTable: "csvImportAssistRuns",
      entityId: runId,
      afterJson: JSON.stringify({
        kind: args.kind,
        fileName: fileName ?? null,
        columnCount: headers.length,
        sampleRowCount: sampleRows.length,
      }),
    });
    return { runId };
  },
});

/** Retries a failed CSV mapping suggestion run using the same bounded sample. */
export const retry = mutation({
  args: { runId: v.id("csvImportAssistRuns") },
  handler: async (ctx, args) => {
    const existing = await ctx.db.get(args.runId);
    if (!existing) {
      throw itamError("NOT_FOUND", "CSV mapping request was not found.");
    }
    const access = await requireCsvAssistAccess(ctx, existing.kind, "csv_import_assist.retry");
    const row = await requireCompanyDoc(existing, access.company._id, "CSV mapping request was not found.");
    if (row.requestedByUserId !== access.user._id && !access.permissions.includes("admin.access")) {
      throw itamError("FORBIDDEN", "You can only retry your own CSV mapping request.");
    }

    const now = Date.now();
    if (row.status === "running" && now - row.updatedAt < STALE_RUN_MS) {
      return { runId: row._id };
    }

    const ai = await resolveAiFor(ctx, access.company._id, "csvImport");
    if (!ai.enabled) {
      throw itamError("BAD_REQUEST", ai.reason);
    }

    const limitMessage = "Too many CSV mapping suggestions right now. Try again in a minute.";
    const limit = await consumeRateLimits(
      ctx,
      [
        { key: `csv-assist:user:${access.user._id}`, windowMs: 60_000, max: 10, message: limitMessage },
        { key: `csv-assist:company:${access.company._id}`, windowMs: 60_000, max: 30, message: limitMessage },
      ],
      1,
    );
    if (!limit.ok) {
      throw itamError("BAD_REQUEST", limit.message);
    }

    await ctx.db.patch(row._id, {
      status: "running",
      readBy: `${ai.call.provider}:${ai.call.model}`,
      error: undefined,
      requestedByUserId: access.user._id,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.csvImportAssistAnalyze.run, { runId: row._id });
    await writeAudit(ctx, {
      tenantId: access.company._id,
      actorUserId: access.user._id,
      action: "csv_import_assist.retried",
      entityTable: "csvImportAssistRuns",
      entityId: row._id,
    });
    return { runId: row._id };
  },
});

/**
 * Re-verifies active company, `imports` module, requester role (`assets.write`
 * or `inventory.write`), all-locations scope, and the separate `csvImportAssist`
 * AI opt-in immediately before any data is sent to the AI provider.
 */
export const loadForRun = internalQuery({
  args: { runId: v.id("csvImportAssistRuns") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.runId);
    if (!row || row.status !== "running") return null;

    const company = await ctx.db.get(row.tenantId);
    if (!company || company.status !== "active") {
      return { ai: null, aiDisabledReason: "This company is suspended.", sampleJson: null };
    }
    const modules = await loadModules(ctx, row.tenantId);
    if (!hasFeature(modules, "imports")) {
      return { ai: null, aiDisabledReason: "Exports and import is turned off for this company.", sampleJson: null };
    }

    const requester = await ctx.db.get(row.requestedByUserId);
    if (
      !requester ||
      requester.tenantId !== row.tenantId ||
      requester.isArchived ||
      !requester.accountEnabled ||
      requester.lifecycle !== "active"
    ) {
      return { ai: null, aiDisabledReason: "The requesting account is no longer active.", sampleJson: null };
    }
    const { permissions } = await grantsForUser(ctx, requester);
    if (!permissions.includes(requiredPermissionFor(row.kind))) {
      return {
        ai: null,
        aiDisabledReason:
          row.kind === "stock"
            ? "The requesting user no longer has permission to import stock."
            : "The requesting user no longer has permission to import assets.",
        sampleJson: null,
      };
    }
    const scope = await loadLocationScope(ctx, { user: requester, permissions });
    if (!scope.all) {
      return {
        ai: null,
        aiDisabledReason: "A CSV import covers every location, so it needs access to all locations.",
        sampleJson: null,
      };
    }

    const ai = await resolveAiFor(ctx, row.tenantId, "csvImport");
    if (!ai.enabled) {
      return { ai: null, aiDisabledReason: ai.reason, sampleJson: null };
    }
    if (row.readBy !== `${ai.call.provider}:${ai.call.model}`) {
      return {
        ai: null,
        aiDisabledReason: "The AI provider or model changed. Request mapping suggestions again.",
        sampleJson: null,
      };
    }

    return {
      ai: ai.call,
      aiDisabledReason: null,
      sampleJson: row.sampleJson,
    };
  },
});

export const finishRun = internalMutation({
  args: {
    runId: v.id("csvImportAssistRuns"),
    resultJson: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.runId);
    if (!row || row.status !== "running") return;
    await ctx.db.patch(row._id, {
      status: args.resultJson ? "ready" : "failed",
      ...(args.resultJson ? { resultJson: args.resultJson, error: undefined } : {}),
      ...(args.error ? { error: args.error.slice(0, 300) } : {}),
      updatedAt: Date.now(),
    });
  },
});
