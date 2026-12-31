/**
 * Month-end report (#72): the rows behind one finished month. It runs as an
 * ordinary export job (dataExports.ts), so it is permission-checked, audited,
 * listed in the person's exports and kept for the same 7 days, and it can be
 * scheduled monthly (#71); a scheduled run covers the month before the run.
 *
 * The month and every date follow the company time zone stored on the job
 * when it was queued (UTC when none is set).
 *
 * Each section is read in pages, one query per page, so a large company never
 * hits a single query's read limit. Formatting lives in shared monthEnd.ts.
 *
 * Tracing (also in DECISIONS.md):
 * - A stock receipt records the invoice it was bought on (`stockMovements.invoiceId`).
 *   Each stock item's history is replayed first in, first out, company-wide:
 *   receipts, returns and upward adjustments or counts add lots; issues,
 *   write-offs and count losses use the oldest lot first. So every unit issued
 *   in the month is traced to the receipt (date and invoice) it came from.
 *   Transfers between locations do not change lots.
 * - A unit from a receipt in the month goes under "Received and issued";
 *   anything older under "Issued from older stock". An asset added in the
 *   month counts as received then.
 * - A receipt with no invoice recorded falls back to the one invoice linked to
 *   the item and dated that same day; otherwise its invoice is left blank.
 *
 * As-of rules:
 * - Stock on hand at month end = today's balances with every later movement undone.
 * - An asset's holder at month end comes from custody history; its location
 *   from transfer history. When an asset has no history and has not changed
 *   since the month ended, today's value is used. Otherwise it is left blank.
 * - Costs and invoice links are today's: Nidus keeps no cost history.
 */

import {
  EXPORT_MAX_ROWS,
  effectiveTimeZone,
  emptyMonthEndRows,
  minorToAmount,
  MONTH_END_SECTION_KEYS,
  MONTH_END_SECTIONS,
  monthEndCsv,
  monthEndInvoicePath,
  monthEndPdf,
  monthEndRow,
  monthEndRowCount,
  monthEndXlsx,
  monthPeriodRange,
  isOwnedAsset,
  normalizeCostCenter,
  periodDays,
  receiptReference,
  WIPE_METHOD_LABELS,
  XLSX_CONTENT_TYPE,
  zonedDate,
  type MonthEndRows,
  type MonthEndSectionKey,
  type StockMovementType,
} from "@itam/shared";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server";
import { personForUser } from "./lib/assignees";
import { loadDirectorySettings } from "./lib/directoryPeople";
import { stockMovementType } from "./validators";

type Section = Partial<Record<MonthEndSectionKey, string[][]>>;
type Page = { rows: Section; isDone: boolean; continueCursor: string };

const INVOICE_PAGE = 100;
/** Invoice files one download may hold. */
export const MONTH_END_MAX_INVOICE_FILES = 1000;
const MOVEMENT_PAGE = 200;
const ASSET_PAGE = 40;
const STOCK_PAGE = 5;
const SALES_PAGE = 100;
/** Movements one stock item may replay (5 items/page × 2,500 = 12,500 < 16,384 query read limit). Past this the item is marked approximate. */
const STOCK_HISTORY_LIMIT = 2500;

/**
 * Rows of Received, Issued from older stock, and Received and issued carry
 * the invoices they point at in one extra, last cell until buildMonthEnd
 * names each file's place in the download and fills `invoice` and `invoice_file`.
 */
const INVOICE_CELL = "\u0000invoices:";
type InvoiceMeta = { id: Id<"invoices">; number: string; date: string; fileName: string };

function withInvoices(row: string[], invoices: InvoiceMeta[]) {
  return [...row, `${INVOICE_CELL}${JSON.stringify(invoices)}`];
}

/* ---------------------------------- lookups ---------------------------------- */

/** A date column in the company's zone. Invoice and purchase dates are calendar dates stored at UTC midnight. */
const calendarDay = (ms: number | undefined) => (ms === undefined ? "" : zonedDate(ms, "UTC"));
const money = (minor: number | undefined) => (minor === undefined ? "" : minorToAmount(minor));
const times = (minor: number | undefined, quantity: number) => (minor === undefined ? "" : minorToAmount(minor * quantity));

/** Per-page cache of the names rows point at. Every hit is checked against the company. */
class Names {
  private readonly cache = new Map<string, unknown>();
  private costCenters: Promise<boolean> | null = null;
  constructor(
    private readonly ctx: QueryCtx,
    private readonly tenantId: Id<"tenants">,
  ) {}

  private async get<T extends "categories" | "locations" | "users" | "directoryPeople" | "stockItems" | "invoices" | "assets" | "purchaseOrders">(
    id: Id<T>,
  ) {
    if (!this.cache.has(id)) {
      const doc = await this.ctx.db.get(id);
      this.cache.set(id, doc && doc.tenantId === this.tenantId ? doc : null);
    }
    return this.cache.get(id) as Doc<T> | null;
  }

  async location(id: Id<"locations"> | undefined) {
    return id ? ((await this.get(id))?.path ?? "") : "";
  }

  async category(id: Id<"categories"> | undefined) {
    return id ? ((await this.get(id))?.name ?? "") : "";
  }

  async userName(id: Id<"users"> | undefined) {
    return id ? ((await this.get(id))?.displayName ?? "") : "";
  }

  async stockItem(id: Id<"stockItems">) {
    return await this.get(id);
  }

  async asset(id: Id<"assets">) {
    return await this.get(id);
  }

  /**
   * The person's directory cost center, when the directory syncs cost
   * centers (#70). An account holder is matched to their directory person.
   */
  async costCenter(userId: Id<"users"> | undefined, personId: Id<"directoryPeople"> | undefined) {
    if (!this.costCenters) this.costCenters = loadDirectorySettings(this.ctx, this.tenantId).then((row) => row.syncCostCenter);
    if (!(await this.costCenters)) return "";
    const person = personId
      ? await this.get(personId)
      : userId
        ? await personForUser(this.ctx, this.tenantId, userId)
        : null;
    return person && person.tenantId === this.tenantId ? (normalizeCostCenter(person.costCenter) ?? "") : "";
  }

  /** Account holder first, else the directory-only person (#65), else a location holder. */
  async holder(
    userId: Id<"users"> | undefined,
    personId: Id<"directoryPeople"> | undefined,
    locationId?: Id<"locations">,
  ) {
    const user = userId ? await this.get(userId) : null;
    if (user) return { name: user.displayName, email: user.email ?? "" };
    const person = personId ? await this.get(personId) : null;
    if (person) return { name: person.displayName, email: person.mail ?? person.userPrincipalName ?? "" };
    const location = locationId ? await this.get(locationId) : null;
    return location ? { name: location.name, email: "" } : { name: "", email: "" };
  }

  async invoice(id: Id<"invoices">): Promise<InvoiceMeta | null> {
    const invoice = await this.get(id);
    if (!invoice) return null;
    return {
      id: invoice._id,
      number: invoice.invoiceNumber ?? invoice.fileName,
      date: calendarDay(invoice.invoiceDate ?? invoice.createdAt),
      fileName: invoice.fileName,
    };
  }

  private async invoices(ids: Id<"invoices">[]) {
    const out: InvoiceMeta[] = [];
    for (const id of ids) {
      const meta = await this.invoice(id);
      if (meta && !out.some((row) => row.id === meta.id)) out.push(meta);
    }
    return out;
  }

  /** Every invoice an asset is linked to (exact: assets link to their own invoices). */
  async assetInvoices(assetId: Id<"assets">) {
    const links = await this.ctx.db
      .query("invoiceAssetLinks")
      .withIndex("by_company_and_asset", (q) => q.eq("tenantId", this.tenantId).eq("assetId", assetId))
      .take(20);
    return await this.invoices(links.map((link) => link.invoiceId));
  }

  /** Every invoice a stock item is linked to (for the on-hand list). */
  async stockInvoices(stockItemId: Id<"stockItems">) {
    const key = `stock-invoices:${stockItemId}`;
    if (!this.cache.has(key)) {
      const links = await this.ctx.db
        .query("invoiceStockLinks")
        .withIndex("by_company_and_stock", (q) => q.eq("tenantId", this.tenantId).eq("stockItemId", stockItemId))
        .take(50);
      this.cache.set(key, await this.invoices(links.map((link) => link.invoiceId)));
    }
    return this.cache.get(key) as InvoiceMeta[];
  }

  /**
   * The invoice a receipt was bought on: the one it recorded, else the single
   * invoice linked to the item and dated the receipt's day. Never a guess
   * among several.
   */
  async receiptInvoice(move: Doc<"stockMovements">): Promise<InvoiceMeta[]> {
    if (move.movementType !== "receipt") return [];
    // An order can be invoiced much later. Never substitute a same-day invoice for an unlinked order.
    if (move.purchaseOrderId) {
      const order = await this.get(move.purchaseOrderId);
      const meta = order?.invoiceId && (await this.invoice(order.invoiceId));
      return meta ? [meta] : [];
    }
    if (move.invoiceId) {
      const meta = await this.invoice(move.invoiceId);
      return meta ? [meta] : [];
    }
    const sameDay = (await this.stockInvoices(move.stockItemId)).filter((row) => row.date === calendarDay(move.createdAt));
    return sameDay.length === 1 ? sameDay : [];
  }
}

const numbers = (invoices: InvoiceMeta[]) => invoices.map((row) => row.number).join("; ");

async function loadJob(ctx: QueryCtx, jobId: Id<"exportJobs">) {
  const job = await ctx.db.get(jobId);
  if (!job || job.kind !== "month_end" || !job.period) return null;
  const timeZone = effectiveTimeZone(job.timeZone);
  const day = (ms: number) => zonedDate(ms, timeZone);
  return { job, day, ...monthPeriodRange(job.period, timeZone) };
}

const empty: Page = { rows: {}, isDone: true, continueCursor: "" };

/* ---------------------------------- invoices --------------------------------- */

export const invoicesPage = internalQuery({
  args: { jobId: v.id("exportJobs"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args): Promise<Page> => {
    const loaded = await loadJob(ctx, args.jobId);
    if (!loaded) return empty;
    const { job, day } = loaded;
    const result = await ctx.db
      .query("invoices")
      .withIndex("by_company", (q) => q.eq("tenantId", job.tenantId))
      .paginate(args.paginationOpts);
    const names = new Names(ctx, job.tenantId);
    const rows: string[][] = [];
    for (const invoice of result.page) {
      // The printed date is a calendar date (stored at UTC midnight); the upload time is read in the company zone.
      const month = invoice.invoiceDate !== undefined ? calendarDay(invoice.invoiceDate) : day(invoice.createdAt);
      if (month.slice(0, 7) !== job.period) continue;
      const assetLinks = await ctx.db
        .query("invoiceAssetLinks")
        .withIndex("by_company_and_invoice", (q) => q.eq("tenantId", job.tenantId).eq("invoiceId", invoice._id))
        .take(200);
      const stockLinks = await ctx.db
        .query("invoiceStockLinks")
        .withIndex("by_company_and_invoice", (q) => q.eq("tenantId", job.tenantId).eq("invoiceId", invoice._id))
        .take(200);
      const tags: string[] = [];
      for (const link of assetLinks) {
        const asset = await names.asset(link.assetId);
        if (asset) tags.push(asset.assetTag);
      }
      const skus: string[] = [];
      for (const link of stockLinks) {
        const item = await names.stockItem(link.stockItemId);
        if (item) skus.push(item.sku);
      }
      const row = monthEndRow("invoices", {
        invoice_number: invoice.invoiceNumber ?? "",
        invoice_date: calendarDay(invoice.invoiceDate),
        vendor: invoice.vendor ?? "",
        amount: money(invoice.amountMinor),
        currency: invoice.amountMinor === undefined ? "" : (invoice.currency ?? ""),
        linked_assets: tags.sort().join("; "),
        linked_stock: skus.sort().join("; "),
        file_name: invoice.fileName,
      });
      rows.push(withInvoices(row, [(await names.invoice(invoice._id))!]));
    }
    return { rows: { invoices: rows }, isDone: result.isDone, continueCursor: result.continueCursor };
  },
});

/* ------------------------------ stock received ------------------------------- */

const RECEIVED_LABELS: Partial<Record<StockMovementType, string>> = {
  receipt: "Stock received",
  return: "Stock returned",
  adjustment: "Stock adjusted up",
  count: "Stock count gain",
};

/** Stock that came in during the month. What went out is traced per item in stockPage. */
export const movementsPage = internalQuery({
  args: { jobId: v.id("exportJobs"), movementType: stockMovementType, paginationOpts: paginationOptsValidator },
  handler: async (ctx, args): Promise<Page> => {
    const loaded = await loadJob(ctx, args.jobId);
    if (!loaded) return empty;
    const { job, day, start, end } = loaded;
    const result = await ctx.db
      .query("stockMovements")
      .withIndex("by_company_type_created", (q) =>
        q.eq("tenantId", job.tenantId).eq("movementType", args.movementType).gte("createdAt", start).lt("createdAt", end),
      )
      .paginate(args.paginationOpts);
    const names = new Names(ctx, job.tenantId);
    const received: string[][] = [];
    for (const move of result.page) {
      const label = RECEIVED_LABELS[move.movementType];
      if (!label || move.quantity <= 0) continue;
      const item = await names.stockItem(move.stockItemId);
      if (!item) continue;
      const invoices = await names.receiptInvoice(move);
      const row = monthEndRow("received", {
        date: day(move.createdAt),
        type: label,
        reference: item.sku,
        name: item.name,
        quantity: String(move.quantity),
        unit_cost: money(item.unitCostMinor),
        value: times(item.unitCostMinor, move.quantity),
        currency: item.unitCostMinor === undefined ? "" : (item.unitCurrency ?? ""),
        location: await names.location(move.toLocationId),
        by: await names.userName(move.actorUserId),
        note: move.reason ?? "",
      });
      received.push(withInvoices(row, invoices));
    }
    return { rows: { received }, isDone: result.isDone, continueCursor: result.continueCursor };
  },
});

/* ----------------------------------- assets ---------------------------------- */

type Located = { id: Id<"locations"> | undefined; current: boolean };

/** Where the asset was at `at`: from transfer history, else today's location. */
function locationAt(asset: Doc<"assets">, transfers: Doc<"assetTransfers">[], at: number): Located {
  let before: Doc<"assetTransfers"> | null = null;
  let after: Doc<"assetTransfers"> | null = null;
  for (const transfer of transfers) {
    if (transfer.createdAt < at) {
      if (!before || transfer.createdAt > before.createdAt) before = transfer;
    } else if (!after || transfer.createdAt < after.createdAt) {
      after = transfer;
    }
  }
  if (before) return { id: before.toLocationId, current: false };
  if (after?.fromLocationId) return { id: after.fromLocationId, current: false };
  return { id: asset.locationId, current: true };
}

/** The custody row open at `at` (assigned before it, not returned by then). */
function custodyAt(custody: Doc<"custodyAssignments">[], at: number) {
  let open: Doc<"custodyAssignments"> | null = null;
  for (const row of custody) {
    if (row.status === "cancelled" || row.assignedAt >= at) continue;
    if (row.returnedAt !== undefined && row.returnedAt < at) continue;
    if (!open || row.assignedAt > open.assignedAt) open = row;
  }
  return open;
}

export const assetsPage = internalQuery({
  args: { jobId: v.id("exportJobs"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args): Promise<Page> => {
    const loaded = await loadJob(ctx, args.jobId);
    if (!loaded) return empty;
    const { job, day, start, end } = loaded;
    const result = await ctx.db
      .query("assets")
      .withIndex("by_company_and_tag", (q) => q.eq("tenantId", job.tenantId))
      .paginate(args.paginationOpts);
    const names = new Names(ctx, job.tenantId);
    const received: string[][] = [];
    const out: string[][] = [];
    const receivedOut: string[][] = [];
    const held: string[][] = [];
    const inMonth = (ms: number | undefined) => ms !== undefined && ms >= start && ms < end;

    for (const asset of result.page) {
      if (asset.createdAt >= end) continue;
      const archivedAt = asset.isArchived ? (asset.archivedAt ?? asset.updatedAt) : undefined;
      if (archivedAt !== undefined && archivedAt < start) continue;

      const custody = (
        await ctx.db
          .query("custodyAssignments")
          .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
          .take(200)
      )
        .filter((row) => row.tenantId === job.tenantId)
        .sort((a, b) => a.assignedAt - b.assignedAt);
      const transfers = (
        await ctx.db
          .query("assetTransfers")
          .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
          .take(200)
      ).filter((row) => row.tenantId === job.tenantId);
      const invoices = await names.assetInvoices(asset._id);
      // Leased, rented and vendor-managed gear isn't the company's value: no cost, so no totals.
      const valued = isOwnedAsset(asset.ownership) && asset.purchaseCostMinor !== undefined;
      const currency = valued ? (asset.purchaseCurrency ?? "") : "";
      const unitCost = valued ? money(asset.purchaseCostMinor) : "";
      const placeAt = async (at: number) => await names.location(locationAt(asset, transfers, at).id);
      const addedThisMonth = inMonth(asset.createdAt);
      const receivedHead = {
        reference: asset.assetTag,
        name: asset.name,
        type: "Asset",
        received_date: day(asset.createdAt),
        received_quantity: "1",
        unit_cost: unitCost,
        currency,
      };

      if (addedThisMonth) {
        received.push(
          withInvoices(
            monthEndRow("received", {
              date: day(asset.createdAt),
              type: "Asset added",
              reference: asset.assetTag,
              name: asset.name,
              quantity: "1",
              unit_cost: unitCost,
              value: unitCost,
              currency,
              location: await placeAt(asset.createdAt + 1),
              from: asset.vendor ?? "",
              by: await names.userName(asset.createdByUserId),
            }),
            invoices,
          ),
        );
      }
      let assignedThisMonth = 0;
      for (const row of custody) {
        if (row.status === "cancelled") continue;
        const holder = await names.holder(row.assigneeId, row.assigneePersonId, row.assigneeLocationId);
        if (inMonth(row.assignedAt)) {
          assignedThisMonth += 1;
          const handout = {
            given_to: holder.name,
            given_to_email: holder.email,
            // The asset's own cost center, else the person's (#70).
            cost_center: normalizeCostCenter(asset.costCenter) ?? (await names.costCenter(row.assigneeId, row.assigneePersonId)),
            by: await names.userName(row.assignedByUserId),
            note: row.notes ?? "",
          };
          if (addedThisMonth) {
            receivedOut.push(
              withInvoices(
                monthEndRow("received_out", {
                  ...receivedHead,
                  out_date: day(row.assignedAt),
                  out_quantity: "1",
                  out_value: unitCost,
                  ...handout,
                }),
                invoices,
              ),
            );
          } else {
            out.push(
              withInvoices(
                monthEndRow("out", {
                  date: day(row.assignedAt),
                  type: "Asset assigned",
                  reference: asset.assetTag,
                  name: asset.name,
                  quantity: "1",
                  unit_cost: unitCost,
                  value: unitCost,
                  currency,
                  received_date: day(asset.createdAt),
                  from_location: (await names.location(row.locationId)) || (await placeAt(row.assignedAt)),
                  ...handout,
                }),
                invoices,
              ),
            );
          }
        }
        if (inMonth(row.returnedAt)) {
          received.push(
            withInvoices(
              monthEndRow("received", {
                date: day(row.returnedAt!),
                type: "Asset returned",
                reference: asset.assetTag,
                name: asset.name,
                quantity: "1",
                unit_cost: unitCost,
                value: unitCost,
                currency,
                location: await placeAt(row.returnedAt! + 1),
                from: holder.name,
                note: row.returnCondition ? `condition: ${row.returnCondition}` : "",
              }),
              invoices,
            ),
          );
        }
      }
      if (addedThisMonth && assignedThisMonth === 0) {
        receivedOut.push(withInvoices(monthEndRow("received_out", receivedHead), invoices));
      }

      // Held at month end: created before it and not archived by then.
      if (archivedAt !== undefined && archivedAt < end) continue;
      const unchangedSince = asset.updatedAt < end;
      const open = custodyAt(custody, end);
      const holder = open
        ? await names.holder(open.assigneeId, open.assigneePersonId, open.assigneeLocationId)
        : custody.length === 0 && unchangedSince
          ? await names.holder(asset.assigneeId, asset.assigneePersonId, asset.assigneeLocationId)
          : { name: "", email: "" };
      const place = locationAt(asset, transfers, end);
      const location = await names.location(place.id);
      const notes: string[] = [];
      // No move history and edited since: today's location may not be where it was then.
      if (place.current && !unchangedSince && location) notes.push("location as recorded now");
      if (unchangedSince && (asset.status === "retired" || asset.status === "lost" || asset.status === "in_repair")) {
        notes.push(`status: ${asset.status}`);
      }
      held.push(
        monthEndRow("assets", {
          asset_tag: asset.assetTag,
          name: asset.name,
          category: await names.category(asset.categoryId),
          purchase_date: calendarDay(asset.purchaseDate),
          cost: unitCost,
          currency,
          held_by: holder.name,
          held_by_email: holder.email,
          location,
          invoices: numbers(invoices),
          note: notes.join("; "),
        }),
      );
    }
    return {
      rows: { received, out, received_out: receivedOut, assets: held },
      isDone: result.isDone,
      continueCursor: result.continueCursor,
    };
  },
});

/* ------------------------------------ stock ---------------------------------- */

/** How one stored movement changed the balances at its two ends (see stock.ts planMovement). */
function movementDeltas(move: Doc<"stockMovements">) {
  if (move.movementType === "issue") return { from: move.quantity, to: 0 };
  if (move.movementType === "transfer") return { from: -move.quantity, to: move.quantity };
  return { from: 0, to: move.quantity };
}

type Lot = { move: Doc<"stockMovements">; quantity: number; left: number };
type Draw = { lot: Lot | null; quantity: number };

/** Stock a movement adds to the company's lots (receipts, returns, upward adjustments and counts). */
function addsLot(move: Doc<"stockMovements">) {
  return (
    move.movementType === "receipt" ||
    move.movementType === "return" ||
    ((move.movementType === "adjustment" || move.movementType === "count") && move.quantity > 0)
  );
}

/** Units a movement takes out (issues, write-offs, count losses). Transfers take none. */
function takes(move: Doc<"stockMovements">) {
  if (move.movementType === "issue") return -move.quantity;
  if ((move.movementType === "adjustment" || move.movementType === "count") && move.quantity < 0) return -move.quantity;
  return 0;
}

/** Why a unit came from where it did, when it was not a receipt. */
function lotNote(lot: Lot | null) {
  if (!lot) return "received before Nidus recorded it";
  if (lot.move.movementType === "return") return "returned stock";
  if (lot.move.movementType === "adjustment") return lot.move.reason === "CSV import" ? "imported stock" : "added by adjustment";
  if (lot.move.movementType === "count") return "found in a count";
  return "";
}

/**
 * Per stock item: what went out to staff in the month, traced first in, first
 * out to the receipt each unit came from, and what was on hand at month end.
 */
export const stockPage = internalQuery({
  args: { jobId: v.id("exportJobs"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args): Promise<Page> => {
    const loaded = await loadJob(ctx, args.jobId);
    if (!loaded) return empty;
    const { job, day, start, end } = loaded;
    const result = await ctx.db
      .query("stockItems")
      .withIndex("by_company_and_sku", (q) => q.eq("tenantId", job.tenantId))
      .paginate(args.paginationOpts);
    const names = new Names(ctx, job.tenantId);
    const onHand: string[][] = [];
    const out: string[][] = [];
    const receivedOut: string[][] = [];
    for (const item of result.page) {
      if (item.createdAt >= end) continue;
      const history: Doc<"stockMovements">[] = [];
      let approximate = false;
      for await (const move of ctx.db
        .query("stockMovements")
        .withIndex("by_company_and_item", (q) => q.eq("tenantId", job.tenantId).eq("stockItemId", item._id))
        .order("desc")) {
        if (history.length >= STOCK_HISTORY_LIMIT) {
          approximate = true;
          break;
        }
        history.push(move);
      }
      history.sort((a, b) => a.createdAt - b.createdAt || a._creationTime - b._creationTime);
      const name = approximate ? `${item.name} (approximate)` : item.name;
      const currency = item.unitCostMinor === undefined ? "" : (item.unitCurrency ?? "");
      const unitCost = money(item.unitCostMinor);

      // Replay the item's history first in, first out, up to the end of the month.
      const lots: Lot[] = [];
      const issues: Array<{ move: Doc<"stockMovements">; draws: Draw[] }> = [];
      for (const move of history) {
        if (move.createdAt >= end) break;
        if (addsLot(move)) {
          lots.push({ move, quantity: move.quantity, left: move.quantity });
          continue;
        }
        let need = takes(move);
        const draws: Draw[] = [];
        for (const lot of lots) {
          if (need <= 0) break;
          if (lot.left <= 0) continue;
          const take = Math.min(lot.left, need);
          lot.left -= take;
          need -= take;
          draws.push({ lot, quantity: take });
        }
        // More went out than Nidus saw come in: those units predate the records.
        if (need > 0) draws.push({ lot: null, quantity: need });
        if (move.movementType === "issue" && move.createdAt >= start) issues.push({ move, draws });
      }

      // Every unit issued in the month, on the sheet its receipt belongs to.
      const drawnFrom = new Map<Lot, string[][]>();
      for (const { move, draws } of issues) {
        const recipient = await names.holder(move.recipientUserId, move.recipientPersonId);
        const place = move.issuedToLocationId ? await names.location(move.issuedToLocationId) : "";
        const handout = {
          given_to: [recipient.name, place].filter(Boolean).join(" · "),
          given_to_email: recipient.email,
          cost_center: await names.costCenter(move.recipientUserId, move.recipientPersonId),
          by: await names.userName(move.actorUserId),
        };
        for (const draw of draws) {
          const invoices = draw.lot ? await names.receiptInvoice(draw.lot.move) : [];
          const note = [move.reason ?? "", lotNote(draw.lot)].filter(Boolean).join("; ");
          const fresh = draw.lot && draw.lot.move.movementType === "receipt" && draw.lot.move.createdAt >= start;
          if (fresh) {
            const rows = drawnFrom.get(draw.lot!) ?? [];
            rows.push(
              withInvoices(
                monthEndRow("received_out", {
                  reference: item.sku,
                  name,
                  type: "Stock",
                  received_date: day(draw.lot!.move.createdAt),
                  received_quantity: String(draw.lot!.quantity),
                  unit_cost: unitCost,
                  currency,
                  out_date: day(move.createdAt),
                  out_quantity: String(draw.quantity),
                  out_value: times(item.unitCostMinor, draw.quantity),
                  ...handout,
                  note: move.reason ?? "",
                }),
                invoices,
              ),
            );
            drawnFrom.set(draw.lot!, rows);
          } else {
            out.push(
              withInvoices(
                monthEndRow("out", {
                  date: day(move.createdAt),
                  type: "Stock issued",
                  reference: item.sku,
                  name,
                  quantity: String(draw.quantity),
                  unit_cost: unitCost,
                  value: times(item.unitCostMinor, draw.quantity),
                  currency,
                  received_date: draw.lot ? day(draw.lot.move.createdAt) : "",
                  from_location: await names.location(move.fromLocationId),
                  ...handout,
                  note,
                }),
                invoices,
              ),
            );
          }
        }
      }
      // Every receipt in the month, with what of it went out (or one row when nothing did).
      for (const lot of lots) {
        if (lot.move.movementType !== "receipt" || lot.move.createdAt < start) continue;
        const rows = drawnFrom.get(lot);
        if (rows) {
          receivedOut.push(...rows);
          continue;
        }
        receivedOut.push(
          withInvoices(
            monthEndRow("received_out", {
              reference: item.sku,
              name,
              type: "Stock",
              received_date: day(lot.move.createdAt),
              received_quantity: String(lot.quantity),
              unit_cost: unitCost,
              currency,
              note: lot.move.reason ?? "",
            }),
            await names.receiptInvoice(lot.move),
          ),
        );
      }

      // On hand at month end: today's balances with every later movement undone.
      const quantities = new Map<Id<"locations">, number>();
      const balances = await ctx.db
        .query("stockBalances")
        .withIndex("by_item", (q) => q.eq("stockItemId", item._id))
        .take(500);
      for (const balance of balances) {
        if (balance.tenantId === job.tenantId) quantities.set(balance.locationId, balance.quantity);
      }
      for (const move of history) {
        if (move.createdAt < end) continue;
        const delta = movementDeltas(move);
        if (move.fromLocationId && delta.from !== 0) {
          quantities.set(move.fromLocationId, (quantities.get(move.fromLocationId) ?? 0) - delta.from);
        }
        if (move.toLocationId && delta.to !== 0) {
          quantities.set(move.toLocationId, (quantities.get(move.toLocationId) ?? 0) - delta.to);
        }
      }
      const lines: Array<{ location: string; quantity: number }> = [];
      for (const [locationId, quantity] of quantities) {
        if (quantity !== 0) lines.push({ location: await names.location(locationId), quantity });
      }
      lines.sort((a, b) => a.location.localeCompare(b.location));
      const invoices = lines.length > 0 ? numbers(await names.stockInvoices(item._id)) : "";
      for (const line of lines) {
        onHand.push(
          monthEndRow("stock", {
            sku: item.sku,
            name,
            location: line.location,
            quantity: String(line.quantity),
            unit_cost: unitCost,
            value: times(item.unitCostMinor, line.quantity),
            currency,
            invoices,
          }),
        );
      }
    }
    return {
      rows: { stock: onHand, out, received_out: receivedOut },
      isDone: result.isDone,
      continueCursor: result.continueCursor,
    };
  },
});

/* --------------------------------- asset sales ------------------------------- */

/** Assets sold (buyouts and resales) during the month (#151). */
export const salesPage = internalQuery({
  args: { jobId: v.id("exportJobs"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, args): Promise<Page> => {
    const loaded = await loadJob(ctx, args.jobId);
    if (!loaded || !loaded.job.period) return empty;
    const { job } = loaded;
    const range = periodDays(loaded.job.period);
    if (!range) return empty;
    const result = await ctx.db
      .query("assetDisposals")
      .withIndex("by_company_and_day", (q) =>
        q.eq("tenantId", job.tenantId).gte("disposedDay", range.from).lte("disposedDay", range.to),
      )
      .paginate(args.paginationOpts);
    const names = new Names(ctx, job.tenantId);
    const sales: string[][] = [];
    for (const disposal of result.page) {
      if (disposal.method !== "resold") continue;
      const asset = await names.asset(disposal.assetId);
      if (!asset) continue;
      const serials = await ctx.db
        .query("assetSerials")
        .withIndex("by_asset", (q) => q.eq("assetId", asset._id))
        .take(10);
      const primary = serials.find((row) => row.tenantId === job.tenantId && row.isPrimary) ?? serials.find((row) => row.tenantId === job.tenantId);
      const receipt = disposal.saleReceiptId ? await ctx.db.get(disposal.saleReceiptId) : null;
      const ownReceipt = receipt && receipt.tenantId === job.tenantId ? receipt : null;
      const costCenter =
        normalizeCostCenter(asset.costCenter) ??
        (await names.costCenter(asset.assigneeId, asset.assigneePersonId));
      sales.push(
        monthEndRow("sales", {
          date: disposal.disposedDay,
          asset_tag: asset.assetTag,
          name: asset.name,
          serial: primary?.serialRaw ?? "",
          buyer: disposal.buyerName ?? disposal.vendor ?? "",
          buyer_email: disposal.buyerEmail ?? "",
          cost_center: costCenter,
          sale_price: money(disposal.proceedsMinor),
          currency: disposal.proceedsMinor === undefined ? "" : (disposal.currency ?? ""),
          wipe_method: WIPE_METHOD_LABELS[disposal.wipeMethod],
          wipe_confirmed: disposal.wipeConfirmedAt ? "yes" : "no",
          wipe_certificate: disposal.wipeCertificateRef ?? "",
          receipt_reference: ownReceipt ? receiptReference(ownReceipt.contentHash) : "",
          receipt_status: ownReceipt ? ownReceipt.status : "",
          by: await names.userName(disposal.createdByUserId),
          note: disposal.notes ?? "",
        }),
      );
    }
    return { rows: { sales }, isDone: result.isDone, continueCursor: result.continueCursor };
  },
});

/* ------------------------------------ build ---------------------------------- */

type Reader = (cursor: string | null) => Promise<Page>;

/**
 * Pulls the invoice cell off each row and fills `invoice` / `invoice_file` (or
 * `file`) with names in the download. The download holds the invoices dated in
 * the month, plus the invoice behind anything given out to staff this month
 * (Issued from older stock, and Received and issued rows with something out).
 * A receipt with nothing given out names its invoice but gets a file only when
 * that invoice is already in the download by its date.
 */
function nameInvoiceFiles(rows: MonthEndRows) {
  const used = new Set<string>();
  const paths = new Map<string, string>();
  const files: Array<{ invoiceId: Id<"invoices">; path: string }> = [];
  const pathFor = (meta: InvoiceMeta) => {
    let path = paths.get(meta.id);
    if (!path) {
      path = monthEndInvoicePath({ invoiceNumber: meta.number, date: meta.date, fileName: meta.fileName }, used);
      paths.set(meta.id, path);
      files.push({ invoiceId: meta.id, path });
    }
    return path;
  };
  const outAt = MONTH_END_SECTIONS.received_out.columns.indexOf("out_quantity");
  const given = (key: MonthEndSectionKey, row: string[]) => key === "out" || (key === "received_out" && row[outAt] !== "");
  const pending: Array<{ row: string[]; fileAt: number; metas: InvoiceMeta[] }> = [];
  // The month's own invoices first, so their names do not depend on the other sheets.
  const order: MonthEndSectionKey[] = ["invoices", "received", "received_out", "out"];
  for (const key of order) {
    const columns = MONTH_END_SECTIONS[key].columns;
    const numberAt = columns.indexOf("invoice");
    const fileAt = key === "invoices" ? columns.indexOf("file") : columns.indexOf("invoice_file");
    for (const row of rows[key]) {
      const last = row[row.length - 1] ?? "";
      if (!last.startsWith(INVOICE_CELL)) continue;
      row.pop();
      const metas = JSON.parse(last.slice(INVOICE_CELL.length)) as InvoiceMeta[];
      if (numberAt >= 0) row[numberAt] = numbers(metas);
      if (key === "invoices" || given(key, row)) row[fileAt] = metas.map(pathFor).join("; ");
      else pending.push({ row, fileAt, metas });
    }
  }
  // Receipts with nothing given out: link only invoices the download already holds.
  for (const { row, fileAt, metas } of pending) {
    row[fileAt] = metas.flatMap((meta) => paths.get(meta.id) ?? []).join("; ");
  }
  return files;
}

/** Reads every section, then writes the file in the job's format. */
export async function buildMonthEnd(ctx: ActionCtx, job: Doc<"exportJobs">, companyName: string) {
  const jobId = job._id;
  const readers: Reader[] = [
    (cursor) => ctx.runQuery(internal.monthEndReport.invoicesPage, { jobId, paginationOpts: { numItems: INVOICE_PAGE, cursor } }),
    ...(["receipt", "return", "adjustment", "count"] as const).map(
      (movementType): Reader =>
        (cursor) =>
          ctx.runQuery(internal.monthEndReport.movementsPage, {
            jobId,
            movementType,
            paginationOpts: { numItems: MOVEMENT_PAGE, cursor },
          }),
    ),
    (cursor) => ctx.runQuery(internal.monthEndReport.assetsPage, { jobId, paginationOpts: { numItems: ASSET_PAGE, cursor } }),
    (cursor) => ctx.runQuery(internal.monthEndReport.stockPage, { jobId, paginationOpts: { numItems: STOCK_PAGE, cursor } }),
    (cursor) => ctx.runQuery(internal.monthEndReport.salesPage, { jobId, paginationOpts: { numItems: SALES_PAGE, cursor } }),
  ];
  const rows: MonthEndRows = emptyMonthEndRows();
  let truncated = false;
  read: for (const reader of readers) {
    let cursor: string | null = null;
    for (;;) {
      const page: Page = await reader(cursor);
      for (const key of MONTH_END_SECTION_KEYS) {
        rows[key].push(...(page.rows[key] ?? []));
      }
      if (monthEndRowCount(rows) > EXPORT_MAX_ROWS) {
        truncated = true;
        break read;
      }
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
  }
  // Sources are read one after another; order each sheet by date.
  const by = (key: MonthEndSectionKey, ...columns: string[]) => {
    const at = columns.map((column) => MONTH_END_SECTIONS[key].columns.indexOf(column));
    rows[key].sort((left, right) => {
      for (const index of at) {
        const order = (left[index] ?? "").localeCompare(right[index] ?? "");
        if (order !== 0) return order;
      }
      return 0;
    });
  };
  by("invoices", "invoice_date", "invoice_number");
  by("received", "date", "reference");
  by("out", "date", "reference", "received_date");
  by("received_out", "received_date", "reference", "out_date");
  by("sales", "date", "asset_tag");
  // Name each invoice's place in the download, and keep the list for it (dataExports.invoiceFiles).
  const invoiceFiles = nameInvoiceFiles(rows);

  const report = {
    companyName,
    period: job.period!,
    timeZone: effectiveTimeZone(job.timeZone),
    generatedAt: Date.now(),
    sections: rows,
    truncated,
  };
  const blob =
    job.format === "pdf"
      ? new Blob([monthEndPdf(report)], { type: "application/pdf" })
      : job.format === "xlsx"
        ? new Blob([monthEndXlsx(report) as Uint8Array<ArrayBuffer>], { type: XLSX_CONTENT_TYPE })
        : new Blob([monthEndCsv(report)], { type: "text/csv;charset=utf-8" });
  return { blob, rowCount: monthEndRowCount(rows), truncated, invoiceFiles: invoiceFiles.slice(0, MONTH_END_MAX_INVOICE_FILES) };
}
