/**
 * Stored child counts for list pages (#172): `softwareLicenses.seatsUsed` and
 * `contracts.assetCount`. A list then reads one row per license or contract,
 * not every seat or link under it.
 *
 * Legacy rows use live counts until migrated. Every seat change advances
 * seatRevision so a concurrent paged recount restarts before publishing.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type Reader = QueryCtx | MutationCtx;

/** Most children counted for a row that has no stored count yet. */
export const COUNT_FALLBACK_CAP = 5000;

export async function countSeats(ctx: Reader, licenseId: Id<"softwareLicenses">) {
  let count = 0;
  const seats = ctx.db.query("licenseSeats").withIndex("by_license", (q) => q.eq("licenseId", licenseId));
  for await (const _seat of seats) count++;
  return count;
}

export async function countContractAssets(ctx: Reader, contractId: Id<"contracts">) {
  const rows = await ctx.db
    .query("contractAssets")
    .withIndex("by_contract", (q) => q.eq("contractId", contractId))
    .take(COUNT_FALLBACK_CAP);
  return rows.length;
}

export async function seatsUsed(ctx: Reader, license: Doc<"softwareLicenses">) {
  return license.seatsUsed ?? (await countSeats(ctx, license._id));
}

export async function contractAssetCount(ctx: Reader, contract: Doc<"contracts">) {
  return contract.assetCount ?? (await countContractAssets(ctx, contract._id));
}

/** Call after inserting (+1) or deleting (-1) a `licenseSeats` row. */
export async function bumpSeatsUsed(ctx: MutationCtx, licenseId: Id<"softwareLicenses">, delta: number) {
  const license = await ctx.db.get(licenseId);
  if (!license) return;
  await ctx.db.patch(license._id, {
    seatRevision: (license.seatRevision ?? 0) + 1,
    seatsUsed: license.seatsUsed === undefined ? undefined : Math.max(0, license.seatsUsed + delta),
  });
}

/** Call after inserting (+n) or deleting (-n) `contractAssets` rows. */
export async function bumpContractAssetCount(ctx: MutationCtx, contractId: Id<"contracts">, delta: number) {
  const contract = await ctx.db.get(contractId);
  if (!contract || contract.assetCount === undefined) return;
  await ctx.db.patch(contract._id, { assetCount: Math.max(0, contract.assetCount + delta) });
}
