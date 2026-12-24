/// <reference types="vite/client" />
import {
  EXPORT_COLUMNS,
  formatMinor,
  parseCsv,
  SALE_RECEIPT_TEXT_VERSION,
  wipeRequiresConfirmation,
} from "@itam/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { clearFakeFileWorker, useFakeFileWorker } from "../test/fileWorker";
import { bootTwoCompanies, IDS } from "../test/kit";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hashEmailToken, newEmailToken } from "./lib/email/tokens";

const SIGN = { signerName: "Vera Viewer", confirmed: true as const };

async function createAsset(
  client: Awaited<ReturnType<typeof bootTwoCompanies>>["admin"],
  args: {
    assetTag: string;
    costCenter?: string;
    purchaseCostMinor?: number;
    purchaseDate?: number;
    locationId?: Id<"locations">;
    serial?: string;
  },
) {
  const category = await client.mutation(api.categories.create, { name: `Cat ${args.assetTag}`, kind: "asset" });
  const created = await client.mutation(api.assets.create, {
    assetTag: args.assetTag,
    categoryId: category.categoryId,
    name: `Laptop ${args.assetTag}`,
    condition: "good",
    status: "in_stock",
    ...(args.locationId ? { locationId: args.locationId } : {}),
    ...(args.costCenter ? { costCenter: args.costCenter } : {}),
    ...(args.purchaseCostMinor !== undefined
      ? { purchaseCostMinor: args.purchaseCostMinor, purchaseCurrency: "USD" }
      : {}),
    ...(args.purchaseDate !== undefined ? { purchaseDate: args.purchaseDate } : {}),
    serials: args.serial ? [{ serialRaw: args.serial, isPrimary: true }] : [],
    customFields: [],
  });
  return created.assetId;
}

describe("asset buyouts and sale receipts (#151)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-15T12:00:00Z"));
  });

  afterEach(() => {
    clearFakeFileWorker();
    vi.useRealTimers();
  });

  test("validates sale fields, wipe confirmation, buyer rules, and RBAC on disposal", async () => {
    const { t, admin, tech, viewer, other, userId } = await bootTwoCompanies(["maintenance", "receipts"]);
    const veraId = await userId("ba-viewer");
    const otherUserId = await userId("ba-other");
    const assetId = await createAsset(admin, { assetTag: "BUY-1", serial: "SN-BUY-1" });

    expect(wipeRequiresConfirmation("nist_clear")).toBe(true);
    expect(wipeRequiresConfirmation("nist_purge")).toBe(true);
    expect(wipeRequiresConfirmation("physical")).toBe(true);
    expect(wipeRequiresConfirmation("none")).toBe(false);
    expect(wipeRequiresConfirmation("not_applicable")).toBe(false);

    // Held asset cannot be sold before returning.
    await admin.mutation(api.custody.assign, { assetId, assigneeId: veraId, requestReceipt: false });
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerUserId: veraId,
        proceedsMinor: 35000,
        currency: "USD",
        wipeMethod: "nist_purge",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow(/Return the asset/);

    await admin.mutation(api.custody.returnToStock, { assetId, returnCondition: "good" });

    // `forAsset` suggests the last returned holder for buyout prefill.
    const beforeDispose = await admin.query(api.maintenance.forAsset, { assetId });
    expect(beforeDispose.receiptsEnabled).toBe(true);
    expect(beforeDispose.lastHolder).toMatchObject({
      userId: veraId,
      name: "Vera Viewer",
      email: "vera@contoso.example",
    });

    // Missing price fails.
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerUserId: veraId,
        wipeMethod: "nist_purge",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow(/sale price/i);

    // Negative price fails.
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerUserId: veraId,
        proceedsMinor: -100,
        currency: "USD",
        wipeMethod: "nist_purge",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow(/zero or more/i);

    // Missing wipe confirmation fails when wipe method is clear/purge/physical.
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerUserId: veraId,
        proceedsMinor: 35000,
        currency: "USD",
        wipeMethod: "nist_purge",
      }),
    ).rejects.toThrow(/Confirm that the device was wiped/);

    // Cannot confirm a wipe when wipeMethod is "none".
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerUserId: veraId,
        proceedsMinor: 35000,
        currency: "USD",
        wipeMethod: "none",
        wipeConfirmed: true,
        notes: "No wipe",
      }),
    ).rejects.toThrow(/Choose a wipe method/);

    // Missing buyer fails.
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        proceedsMinor: 35000,
        currency: "USD",
        wipeMethod: "nist_purge",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow(/who bought/i);

    // Invalid buyer email fails.
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerUserId: veraId,
        buyerEmail: "not-an-email",
        proceedsMinor: 35000,
        currency: "USD",
        wipeMethod: "nist_purge",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow(/valid buyer email/i);

    // Cross-tenant buyer rejected.
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerUserId: otherUserId,
        proceedsMinor: 35000,
        currency: "USD",
        wipeMethod: "nist_purge",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow(/not in this company/i);

    // Sale receipt cannot be requested for non-resold disposal.
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "recycled",
        disposedDay: "2026-10-15",
        wipeMethod: "nist_purge",
        requestReceipt: true,
      }),
    ).rejects.toThrow(/only be created for resold/i);

    // Tech and viewer cannot record a disposal.
    await expect(
      tech.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerUserId: veraId,
        proceedsMinor: 35000,
        currency: "USD",
        wipeMethod: "nist_purge",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow();
    await expect(
      viewer.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerUserId: veraId,
        proceedsMinor: 35000,
        currency: "USD",
        wipeMethod: "nist_purge",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow();
    await expect(
      other.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerName: "Outside",
        proceedsMinor: 35000,
        currency: "USD",
        wipeMethod: "nist_purge",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow();

    // $0.00 buyout with not_applicable storage (no wipe confirmation required) succeeds.
    const monitorId = await createAsset(admin, { assetTag: "MON-0" });
    const zeroSale = await admin.mutation(api.maintenance.dispose, {
      assetId: monitorId,
      method: "resold",
      disposedDay: "2026-10-15",
      buyerName: "Sam External",
      proceedsMinor: 0,
      currency: "usd",
      wipeMethod: "not_applicable",
    });
    expect(zeroSale.receiptId).toBeNull();
    const monView = await admin.query(api.maintenance.forAsset, { assetId: monitorId });
    expect(monView.disposal).toMatchObject({
      method: "resold",
      buyerKind: "outside",
      buyerName: "Sam External",
      proceedsMinor: 0,
      currency: "USD",
      wipeConfirmedAt: null,
      saleReceipt: null,
    });

    // Location scope enforced on dispose and requestSale.
    const hq = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });
    const branch = await admin.mutation(api.locations.create, { name: "Branch", kind: "office" });
    const scopedAssetId = await createAsset(admin, { assetTag: "SCP-1", locationId: branch.locationId });
    const managerGroup = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: managerGroup, roleKey: "manager" });
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: "ba-mgr",
      entraObjectId: "34343434-3434-4434-8434-343434343434",
      entraTenantId: IDS.TENANT_A,
      displayName: "Mia Manager",
      email: "mia@contoso.example",
      groupIds: [managerGroup],
      source: "graph",
    });
    const mgrId = await userId("ba-mgr");
    await admin.mutation(api.companyUsers.setLocationScope, { userId: mgrId, locationIds: [hq.locationId] });
    const mgr = t.withIdentity({ subject: "ba-mgr" });
    await expect(
      mgr.mutation(api.maintenance.dispose, {
        assetId: scopedAssetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerName: "Buyer",
        proceedsMinor: 10000,
        currency: "USD",
        wipeMethod: "nist_clear",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow(/not found/i);
  });

  test("inline sale receipt for company employee: sign signed-in, verify hash, download PDF, block undo until revoked", async () => {
    const { t, admin, viewer, tech, userId } = await bootTwoCompanies(["maintenance", "receipts"]);
    const veraId = await userId("ba-viewer");
    const assetId = await createAsset(admin, { assetTag: "BUY-2", serial: "SN-BUY-2" });

    const disposed = await admin.mutation(api.maintenance.dispose, {
      assetId,
      method: "resold",
      disposedDay: "2026-10-15",
      buyerUserId: veraId,
      buyerEmail: "vera.personal@example.com",
      proceedsMinor: 42500,
      currency: "usd",
      wipeMethod: "nist_purge",
      wipeConfirmed: true,
      wipeCertificateRef: "WIPE-900",
      requestReceipt: true,
      receiptNote: "Paid via payroll deduction",
    });
    expect(disposed.receiptId).not.toBeNull();
    const receiptId = disposed.receiptId!;

    // Duplicate sale receipt is blocked while pending.
    await expect(
      admin.mutation(api.receipts.requestSale, { disposalId: disposed.disposalId }),
    ).rejects.toThrow(/already has a pending receipt/i);

    // Appears in Vera's own receipts and in the filtered company list.
    const mine = await viewer.query(api.receipts.listMine, {});
    expect(mine.receipts).toHaveLength(1);
    expect(mine.receipts[0]).toMatchObject({ id: receiptId, kind: "sale", disposalId: disposed.disposalId, status: "pending" });

    const onlySales = await admin.query(api.receipts.list, { kind: "sale" });
    expect(onlySales.receipts.map((row) => row.id)).toEqual([receiptId]);
    const onlyHandoffs = await admin.query(api.receipts.list, { kind: "handoff" });
    expect(onlyHandoffs.receipts).toHaveLength(0);

    const detail = await viewer.query(api.receipts.get, { receiptId });
    expect(detail).toMatchObject({
      kind: "sale",
      disposalId: disposed.disposalId,
      status: "pending",
      recipientName: "Vera Viewer",
      recipientEmail: "vera.personal@example.com",
      textVersion: SALE_RECEIPT_TEXT_VERSION,
      canSign: true,
      verification: { content: true, signature: null, intact: true },
    });
    expect(detail!.lines[0]).toMatchObject({
      kind: "sale",
      assetTag: "BUY-2",
      serial: "SN-BUY-2",
      unitCostMinor: 42500,
      currency: "USD",
      soldDay: "2026-10-15",
      wipeMethod: "nist_purge",
      wipeCertificateRef: "WIPE-900",
    });

    // Tech (without assets.archive) cannot revoke a sale receipt.
    await expect(tech.mutation(api.receipts.revoke, { receiptId, reason: "Wrong" })).rejects.toThrow();

    // Vera signs in Nidus.
    const signed = await viewer.mutation(api.receipts.sign, { receiptId, ...SIGN });
    expect(signed.signatureHash).toMatch(/^[0-9a-f]{64}$/);

    const afterSign = await admin.query(api.maintenance.forAsset, { assetId });
    expect(afterSign.disposal).toMatchObject({
      buyerKind: "person",
      buyerUserId: veraId,
      buyerName: "Vera Viewer",
      buyerEmail: "vera.personal@example.com",
      wipeConfirmedByName: "Ada Admin",
      proceedsMinor: 42500,
      currency: "USD",
      saleReceipt: {
        id: receiptId,
        status: "signed",
      },
    });
    expect(afterSign.disposal!.wipeConfirmedAt).toBeTypeOf("number");
    expect(afterSign.disposal!.saleReceipt!.signedAt).toBeTypeOf("number");

    // Download signed PDF produces a valid PDF with sale filename.
    const pdf = await admin.action(api.receipts.downloadSignedPdf, { receiptId });
    expect(pdf.filename).toMatch(/^sale-receipt-[0-9A-F]{4}-[0-9A-F]{4}\.pdf$/);
    expect(Buffer.from(pdf.base64, "base64").toString("ascii", 0, 5)).toBe("%PDF-");

    // Tampering with sale price in stored linesJson breaks content hash verification.
    const originalLines = await t.run(async (ctx) => (await ctx.db.get(receiptId))!.linesJson);
    await t.run(async (ctx) => {
      await ctx.db.patch(receiptId, { linesJson: originalLines.replace("42500", "10000") });
    });
    expect((await admin.query(api.receipts.get, { receiptId }))!.verification).toEqual({
      content: false,
      signature: true,
      intact: false,
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(receiptId, { linesJson: originalLines });
    });

    // Cannot undo disposal while a signed sale receipt exists.
    await expect(
      admin.mutation(api.maintenance.undoDisposal, { disposalId: disposed.disposalId }),
    ).rejects.toThrow(/Revoke the signed sale receipt/);

    // After revoking, undo succeeds and restores status.
    await admin.mutation(api.receipts.revoke, { receiptId, reason: "Entered in error" });
    await admin.mutation(api.maintenance.undoDisposal, { disposalId: disposed.disposalId });
    expect((await admin.query(api.assets.get, { assetId })).status).toBe("in_stock");
  });

  test("departing directory employee and outside buyer sign via emailed link or in-person, and reissue works", async () => {
    const { t, admin, userId } = await bootTwoCompanies(["maintenance", "receipts"]);
    const adminId = await userId("ba-admin");
    const tenantId = (await t.run(async (ctx) => (await ctx.db.get(adminId))!.tenantId));

    // Insert a departed directory person (no active account).
    const departedPersonId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert("directoryPeople", {
        tenantId,
        entraObjectId: "dep-oid-1",
        displayName: "Dana Departing",
        mail: "dana@contoso.example",
        accountEnabled: false,
        userType: "Member",
        status: "departed",
        excluded: false,
        lastSyncedAt: now,
        directoryValues: { displayName: "Dana Departing" },
        overrides: {},
        searchText: "dana departing",
        createdAt: now,
        updatedAt: now,
      });
    });

    // 1. Departing employee buyout with personal email -> sign via public emailed link (no sign-in).
    const laptopA = await createAsset(admin, { assetTag: "DEP-1", serial: "SN-DEP-1" });
    const saleA = await admin.mutation(api.maintenance.dispose, {
      assetId: laptopA,
      method: "resold",
      disposedDay: "2026-10-15",
      buyerPersonId: departedPersonId,
      buyerEmail: "dana.home@example.com",
      proceedsMinor: 30000,
      currency: "USD",
      wipeMethod: "nist_clear",
      wipeConfirmed: true,
      requestReceipt: true,
    });
    const receiptA = saleA.receiptId!;

    // Attach a known token to simulate the emailed link.
    const token = newEmailToken();
    const attached = await t.mutation(internal.receipts.attachLink, {
      receiptId: receiptA,
      tokenHash: await hashEmailToken(token),
    });
    expect(attached).toMatchObject({ kind: "sale", email: "dana.home@example.com", recipientName: "Dana Departing" });

    const opened = await t.query(api.receipts.byLink, { token });
    expect(opened).toMatchObject({
      state: "ok",
      kind: "sale",
      status: "pending",
      recipientName: "Dana Departing",
      canSign: true,
    });
    if (opened.state === "ok") {
      expect(opened.lines[0]).toMatchObject({
        kind: "sale",
        code: "DEP-1",
        unitCostMinor: 30000,
        currency: "USD",
        soldDay: "2026-10-15",
        wipeMethod: "nist_clear",
      });
    }

    await t.mutation(api.receipts.signByLink, { token, signerName: "Dana Departing", confirmed: true });
    const pdfByLink = await t.action(api.receipts.downloadSignedPdfByLink, { token });
    expect(pdfByLink.filename).toMatch(/^sale-receipt-/);
    expect(Buffer.from(pdfByLink.base64, "base64").toString("ascii", 0, 5)).toBe("%PDF-");

    // 2. Outside buyer with NO email: fails unless signInPerson is true; succeeds in person.
    const laptopB = await createAsset(admin, { assetTag: "EXT-1", serial: "SN-EXT-1" });
    const saleB = await admin.mutation(api.maintenance.dispose, {
      assetId: laptopB,
      method: "resold",
      disposedDay: "2026-10-15",
      buyerName: "Pat Buyer",
      proceedsMinor: 20000,
      currency: "USD",
      wipeMethod: "nist_purge",
      wipeConfirmed: true,
    });
    await expect(
      admin.mutation(api.receipts.requestSale, { disposalId: saleB.disposalId }),
    ).rejects.toThrow(/buyer email.*Sign in person/i);

    const createdInPerson = await admin.mutation(api.receipts.requestSale, {
      disposalId: saleB.disposalId,
      signInPerson: true,
    });
    expect(createdInPerson.inPerson).toBe(true);

    // Reissue replaces pending sale receipt and updates disposal.saleReceiptId.
    const reissued = await admin.mutation(api.receipts.reissue, {
      receiptId: createdInPerson.receiptId,
      note: "Updated serial check",
    });
    expect(reissued.receiptId).not.toBe(createdInPerson.receiptId);
    expect((await admin.query(api.receipts.get, { receiptId: createdInPerson.receiptId }))!.status).toBe("superseded");

    await admin.mutation(api.receipts.signInPerson, {
      receiptId: reissued.receiptId,
      signerName: "Pat Buyer",
      confirmed: true,
    });
    const finalB = await admin.query(api.receipts.get, { receiptId: reissued.receiptId });
    expect(finalB).toMatchObject({
      kind: "sale",
      status: "signed",
      signedVia: "in_person",
      witnessedByName: "Ada Admin",
      verification: { content: true, signature: true, intact: true },
    });

    // 3. Undoing a disposal with a PENDING sale receipt auto-revokes the pending receipt.
    const laptopC = await createAsset(admin, { assetTag: "EXT-2" });
    const saleC = await admin.mutation(api.maintenance.dispose, {
      assetId: laptopC,
      method: "resold",
      disposedDay: "2026-10-15",
      buyerName: "Chris Outside",
      buyerEmail: "chris@example.com",
      proceedsMinor: 15000,
      currency: "USD",
      wipeMethod: "nist_clear",
      wipeConfirmed: true,
      requestReceipt: true,
    });
    await admin.mutation(api.maintenance.undoDisposal, { disposalId: saleC.disposalId });
    expect((await admin.query(api.receipts.get, { receiptId: saleC.receiptId! }))!.status).toBe("revoked");
  });

  test("linked Entra user + directory person works across dispose, requestSale, and reissue; mismatched ids still fail", async () => {
    const { t, admin, viewer, userId } = await bootTwoCompanies(["maintenance", "receipts"]);
    const veraId = await userId("ba-viewer");
    const veraDoc = (await t.run(async (ctx) => await ctx.db.get(veraId)))!;

    const [veraPersonId, otherPersonId] = await t.run(async (ctx) => {
      const now = Date.now();
      const linked = await ctx.db.insert("directoryPeople", {
        tenantId: veraDoc.tenantId,
        entraObjectId: IDS.VIEWER_OID,
        displayName: "Vera Viewer",
        mail: "vera@contoso.example",
        accountEnabled: true,
        userType: "Member",
        status: "active",
        excluded: false,
        userId: veraId,
        lastSyncedAt: now,
        directoryValues: { displayName: "Vera Viewer" },
        overrides: {},
        searchText: "vera viewer",
        createdAt: now,
        updatedAt: now,
      });
      const separate = await ctx.db.insert("directoryPeople", {
        tenantId: veraDoc.tenantId,
        entraObjectId: "other-person-oid",
        displayName: "Owen Other",
        mail: "owen@contoso.example",
        accountEnabled: true,
        userType: "Member",
        status: "active",
        excluded: false,
        lastSyncedAt: now,
        directoryValues: { displayName: "Owen Other" },
        overrides: {},
        searchText: "owen other",
        createdAt: now,
        updatedAt: now,
      });
      return [linked, separate] as const;
    });

    const assetId = await createAsset(admin, { assetTag: "LNK-1", serial: "SN-LNK-1" });

    // Mismatched user + directory person must still be rejected.
    await expect(
      admin.mutation(api.maintenance.dispose, {
        assetId,
        method: "resold",
        disposedDay: "2026-10-15",
        buyerUserId: veraId,
        buyerPersonId: otherPersonId,
        proceedsMinor: 25000,
        currency: "USD",
        wipeMethod: "nist_purge",
        wipeConfirmed: true,
      }),
    ).rejects.toThrow(/Choose one buyer/);

    // Passing both ids for the SAME linked person succeeds (and saves both on assetDisposals).
    const disposed = await admin.mutation(api.maintenance.dispose, {
      assetId,
      method: "resold",
      disposedDay: "2026-10-15",
      buyerUserId: veraId,
      buyerPersonId: veraPersonId,
      proceedsMinor: 25000,
      currency: "USD",
      wipeMethod: "nist_purge",
      wipeConfirmed: true,
    });
    expect(disposed.receiptId).toBeNull();

    // Standalone requestSale -> reissue -> sign all succeed even though both buyerUserId and buyerPersonId are stored.
    const requested = await admin.mutation(api.receipts.requestSale, {
      disposalId: disposed.disposalId,
      buyerEmail: "vera.home@example.com",
    });
    const reissued = await admin.mutation(api.receipts.reissue, {
      receiptId: requested.receiptId,
      note: "Reissued for linked Entra buyer",
    });
    expect(reissued.receiptId).not.toBe(requested.receiptId);
    await viewer.mutation(api.receipts.sign, { receiptId: reissued.receiptId, ...SIGN });
    const after = await admin.query(api.maintenance.forAsset, { assetId });
    expect(after.disposal).toMatchObject({
      buyerUserId: veraId,
      buyerPersonId: veraPersonId,
      buyerEmail: "vera.home@example.com",
      saleReceipt: { id: reissued.receiptId, status: "signed" },
    });
  });

  test("sale proceeds appear in fiscal budgets, financial report, dashboard, month-end, and asset_sales export", async () => {
    const files = useFakeFileWorker();
    const { t, admin, viewer, other } = await bootTwoCompanies(["maintenance", "receipts", "reports", "exports"]);
    await admin.mutation(api.fiscal.setPolicy, { depreciationMonths: 36, fiscalYearStartMonth: 7 });
    await admin.mutation(api.fiscal.setBudget, {
      fiscalYear: 2027,
      costCenter: "Engineering",
      currency: "USD",
      amountMinor: 500000,
    });

    // Purchased in FY2027 (2026-07-01 .. 2027-07-01).
    const engAsset = await createAsset(admin, {
      assetTag: "ENG-1",
      costCenter: "Engineering",
      purchaseCostMinor: 200000,
      purchaseDate: Date.UTC(2026, 7, 10),
      serial: "SN-ENG-1",
    });
    const opsAsset = await createAsset(admin, {
      assetTag: "OPS-1",
      costCenter: "Operations",
      purchaseCostMinor: 120000,
      purchaseDate: Date.UTC(2025, 0, 10),
    });
    const noCcAsset = await createAsset(admin, {
      assetTag: "GEN-1",
      purchaseCostMinor: 100000,
      purchaseDate: Date.UTC(2026, 8, 1),
    });
    const priorFyAsset = await createAsset(admin, {
      assetTag: "OLD-1",
      costCenter: "Engineering",
      purchaseCostMinor: 150000,
      purchaseDate: Date.UTC(2024, 0, 1),
    });

    // Sell ENG-1 and GEN-1 in Oct 2026 (FY2027), OPS-1 in Oct 2026 (FY2027), OLD-1 in May 2026 (FY2026).
    const engSale = await admin.mutation(api.maintenance.dispose, {
      assetId: engAsset,
      method: "resold",
      disposedDay: "2026-10-10",
      buyerName: "Alice Dev",
      buyerEmail: "alice@example.com",
      proceedsMinor: 40000,
      currency: "USD",
      wipeMethod: "nist_purge",
      wipeConfirmed: true,
      wipeCertificateRef: "W-ENG-1",
      requestReceipt: true,
    });
    await admin.mutation(api.maintenance.dispose, {
      assetId: opsAsset,
      method: "resold",
      disposedDay: "2026-10-12",
      buyerName: "Bob Ops",
      proceedsMinor: 25000,
      currency: "USD",
      wipeMethod: "nist_clear",
      wipeConfirmed: true,
    });
    await admin.mutation(api.maintenance.dispose, {
      assetId: noCcAsset,
      method: "resold",
      disposedDay: "2026-10-14",
      buyerName: "Cara Buyer",
      proceedsMinor: 15000,
      currency: "USD",
      wipeMethod: "nist_clear",
      wipeConfirmed: true,
    });
    await admin.mutation(api.maintenance.dispose, {
      assetId: priorFyAsset,
      method: "resold",
      disposedDay: "2026-05-20",
      buyerName: "Prior FY Buyer",
      proceedsMinor: 30000,
      currency: "USD",
      wipeMethod: "nist_clear",
      wipeConfirmed: true,
    });

    // Other tenant's sale must not leak.
    const otherAsset = await createAsset(other, { assetTag: "NW-1" });
    await t.run(async (ctx) => {
      const asset = (await ctx.db.get(otherAsset))!;
      const user = (await ctx.db.query("users").withIndex("by_tenant", (q) => q.eq("tenantId", asset.tenantId)).first())!;
      await ctx.db.insert("assetDisposals", {
        tenantId: asset.tenantId,
        assetId: asset._id,
        method: "resold",
        disposedDay: "2026-10-10",
        buyerName: "Leak Test",
        wipeMethod: "nist_clear",
        proceedsMinor: 99999,
        currency: "USD",
        previousStatus: "in_stock",
        createdByUserId: user._id,
        createdAt: Date.now(),
      });
    });

    // 1. Fiscal budgets for FY2027 (2026-07-01 .. 2027-07-01).
    const fy2027 = await admin.query(api.fiscal.budgets, { fiscalYear: 2027 });
    const engRow = fy2027.rows.find((row) => row.costCenter === "Engineering")!;
    expect(engRow).toMatchObject({
      budgetMinor: 500000,
      actualMinor: 200000,
      proceedsMinor: 40000,
      soldCount: 1,
      netSpendMinor: 160000,
      remainingMinor: 300000,
    });
    // Operations had no FY2027 purchases or budget, only sale proceeds.
    const opsRow = fy2027.rows.find((row) => row.costCenter === "Operations")!;
    expect(opsRow).toMatchObject({
      actualMinor: 0,
      proceedsMinor: 25000,
      soldCount: 1,
      netSpendMinor: -25000,
    });
    expect(fy2027.saleProceeds.totals).toEqual([{ currency: "USD", proceedsMinor: 80000, count: 3 }]);
    expect(fy2027.saleProceeds.unassigned).toEqual([{ currency: "USD", proceedsMinor: 15000, count: 1 }]);
    expect(fy2027.saleProceeds.sales).toHaveLength(3);
    expect(fy2027.saleProceeds.sales.find((s) => s.assetTag === "ENG-1")).toMatchObject({
      buyerName: "Alice Dev",
      proceedsMinor: 40000,
      currency: "USD",
      receiptId: engSale.receiptId,
      receiptStatus: "pending",
    });

    // Prior FY2026 captures only OLD-1.
    const fy2026 = await admin.query(api.fiscal.budgets, { fiscalYear: 2026 });
    expect(fy2026.saleProceeds.totals).toEqual([{ currency: "USD", proceedsMinor: 30000, count: 1 }]);

    // 2. Financial report & dashboard.
    const fin = await admin.query(api.reporting.run, { family: "financial", filters: {} });
    expect(fin.headers).toContain("Sale proceeds");
    const proceedsCol = fin.headers.indexOf("Sale proceeds");
    const engFinRow = fin.rows.find((row) => row[0] === "ENG-1")!;
    expect(engFinRow[proceedsCol]).toBe(formatMinor(40000, "USD"));
    expect(fin.summary.some((line) => line.includes(`Sale proceeds (USD): ${formatMinor(110000, "USD")} (4 sold).`))).toBe(true);

    const dash = await admin.query(api.reporting.dashboard, {});
    expect(dash.financial?.saleProceeds).toEqual([{ currency: "USD", proceedsMinor: 110000, count: 4 }]);

    // 3. Month-end report for 2026-10 includes the 3 October sales (excludes May sale).
    const meCsv = await admin.mutation(api.dataExports.start, { kind: "month_end", format: "csv", period: "2026-10" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const meJob = await t.run(async (ctx) => await ctx.db.get(meCsv.jobId));
    expect(meJob?.status).toBe("ready");
    const meBytes = (await files.read(meJob!.fileKey!)).bytes;
    const meParsed = parseCsv(new TextDecoder("utf-8", { ignoreBOM: true }).decode(meBytes));
    expect(meParsed.ok).toBe(true);
    if (meParsed.ok) {
      const [header, ...rows] = meParsed.records;
      const salesRows = rows
        .map((row) => Object.fromEntries(header!.map((name, idx) => [name, row[idx] ?? ""])))
        .filter((row) => row.section === "sales");
      expect(salesRows).toHaveLength(3);
      expect(salesRows.find((r) => r.asset_tag === "ENG-1")).toMatchObject({
        date: "2026-10-10",
        serial: "SN-ENG-1",
        buyer: "Alice Dev",
        buyer_email: "alice@example.com",
        cost_center: "Engineering",
        sale_price: "400.00",
        currency: "USD",
        wipe_confirmed: "yes",
        wipe_certificate: "W-ENG-1",
        receipt_status: "pending",
      });
    }

    // 4. Dedicated `asset_sales` export (CSV with period filter, and XLSX without period).
    const salesExport = await viewer.mutation(api.dataExports.start, {
      kind: "asset_sales",
      format: "csv",
      period: "2026-10",
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const salesJob = await t.run(async (ctx) => await ctx.db.get(salesExport.jobId));
    expect(salesJob?.status).toBe("ready");
    const salesBytes = (await files.read(salesJob!.fileKey!)).bytes;
    const salesParsed = parseCsv(new TextDecoder("utf-8", { ignoreBOM: true }).decode(salesBytes));
    expect(salesParsed.ok).toBe(true);
    if (salesParsed.ok) {
      const [header, ...rows] = salesParsed.records;
      expect(header).toEqual(EXPORT_COLUMNS.asset_sales);
      expect(rows).toHaveLength(3);
    }

    const salesXlsx = await admin.mutation(api.dataExports.start, { kind: "asset_sales", format: "xlsx" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const xlsxJob = await t.run(async (ctx) => await ctx.db.get(salesXlsx.jobId));
    expect(xlsxJob?.status).toBe("ready");
    expect(xlsxJob?.rowCount).toBe(4);
  });
});
