import { VENDOR_NAME_MAX, vendorMatchKeys, vendorNameKey } from "@itam/shared";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { itamError } from "./errors";

type Reader = QueryCtx | MutationCtx;

const VENDOR_MATCH_CAP = 500;

/**
 * Resolves an optional `vendorId` and/or free-text `vendor` string for a
 * company record.
 * - When `vendorId` is given, verifies it belongs to `tenantId` and returns
 *   both `vendorId` and the vendor's canonical `name`.
 * - When only `vendor` text is given, auto-links to an active vendor whose
 *   primary name or alias matches `vendorNameKey(vendor)` so existing records
 *   and quick text entries stay unified.
 */
export async function resolveVendorRef(
  ctx: Reader,
  tenantId: Id<"tenants">,
  input: { vendorId?: Id<"vendors"> | null; vendor?: string | null },
): Promise<{ vendorId: Id<"vendors"> | undefined; vendor: string | undefined }> {
  if (input.vendorId) {
    const doc = await ctx.db.get(input.vendorId);
    if (!doc || doc.tenantId !== tenantId) {
      throw itamError("NOT_FOUND", "Vendor was not found.");
    }
    return { vendorId: doc._id, vendor: doc.name };
  }
  const text = input.vendor?.trim().replace(/\s+/g, " ").slice(0, VENDOR_NAME_MAX);
  if (!text) return { vendorId: undefined, vendor: undefined };
  const key = vendorNameKey(text);
  const direct = await ctx.db
    .query("vendors")
    .withIndex("by_company_and_name_key", (q) => q.eq("tenantId", tenantId).eq("nameKey", key))
    .first();
  if (direct && !direct.isArchived) {
    return { vendorId: direct._id, vendor: direct.name };
  }
  const active = await ctx.db
    .query("vendors")
    .withIndex("by_company_and_archived", (q) => q.eq("tenantId", tenantId).eq("isArchived", false))
    .take(VENDOR_MATCH_CAP);
  for (const row of active) {
    if (vendorMatchKeys(row).has(key)) {
      return { vendorId: row._id, vendor: text };
    }
  }
  return { vendorId: undefined, vendor: text };
}

/** Looks up the first vendor matching a free-text vendor name from a preloaded list. */
export function matchVendorInMemory(
  vendors: ReadonlyArray<Doc<"vendors">>,
  rawName: string | null | undefined,
): Doc<"vendors"> | null {
  const key = vendorNameKey(rawName);
  if (!key) return null;
  for (const row of vendors) {
    if (vendorMatchKeys(row).has(key)) return row;
  }
  return null;
}
