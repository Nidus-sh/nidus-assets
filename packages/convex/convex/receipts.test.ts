/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hashEmailToken, newEmailToken } from "./lib/email/tokens";
import schema from "./schema";

const modules = import.meta.glob([
  "./**/*.ts",
  "!./**/*.test.ts",
  "!./auth.ts",
  "!./auth.config.ts",
  "!./convex.config.ts",
  "!./http.ts",
  "!./entra.ts",
]);

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const CLIENT_B = "33333333-3333-4333-8333-333333333333";
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VIEWER_GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const INVENTORY_GROUP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  delete process.env.ITAM_EMAIL_API_KEY;
  delete process.env.ITAM_EMAIL_FROM;
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-admin",
    entraObjectId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    entraTenantId: TENANT_A,
    displayName: "Ada Admin",
    email: "ada@contoso.example",
    userPrincipalName: "ada@contoso.example",
    groupIds: [ADMIN_GROUP],
    source: "graph",
  });
  const admin = t.withIdentity({ subject: "ba-admin" });
  await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: VIEWER_GROUP, roleKey: "viewer" });
  await admin.mutation(api.authz.upsertGroupMapping, { entraGroupObjectId: INVENTORY_GROUP, roleKey: "inventory" });
  // Vera is a viewer; Walt is inventory staff, who can sign their own receipts but not read other people's.
  for (const [subject, oid, name, group] of [
    ["ba-vera", "12121212-1212-4212-8212-121212121212", "Vera", VIEWER_GROUP],
    ["ba-walt", "34343434-3434-4343-8343-343434343434", "Walt", INVENTORY_GROUP],
  ] as const) {
    await t.mutation(internal.authz.applyDirectorySync, {
      betterAuthUserId: subject,
      entraObjectId: oid,
      entraTenantId: TENANT_A,
      displayName: name,
      email: `${name.toLowerCase()}@contoso.example`,
      userPrincipalName: `${name.toLowerCase()}@contoso.example`,
      groupIds: [group],
      source: "graph",
    });
  }
  await t.mutation(internal.tenants.provision, {
    name: "Northwind",
    slug: "northwind",
    entraDirectoryId: TENANT_B,
    clientId: CLIENT_B,
    clientSecret: "northwind-secret",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-other",
    entraObjectId: "56565656-5656-4565-8565-565656565656",
    entraTenantId: TENANT_B,
    displayName: "Bea North",
    email: "bea@northwind.example",
    groupIds: [],
    source: "graph",
  });
  const people = await admin.query(api.people.list, {});
  const idOf = (name: string) => people.people.find((person) => person.displayName === name)!.id as Id<"users">;
  const category = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
  const laptop = async (tag: string) =>
    (
      await admin.mutation(api.assets.create, {
        assetTag: tag,
        categoryId: category.categoryId,
        name: `Laptop ${tag}`,
        condition: "good",
        status: "in_stock",
        serials: [{ serialRaw: `SN-${tag}`, isPrimary: true }],
        customFields: [],
      })
    ).assetId;
  return {
    t,
    admin,
    vera: t.withIdentity({ subject: "ba-vera" }),
    walt: t.withIdentity({ subject: "ba-walt" }),
    other: t.withIdentity({ subject: "ba-other" }),
    veraId: idOf("Vera"),
    laptop,
  };
}

const SIGN = { signerName: "Vera", confirmed: true as const };

describe("staff receipts", () => {
  // Scheduled email delivery would race the tests' own link tokens; it runs only when a test asks.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("assign can request a receipt; only the recipient signs it, and signing completes the handoff", async () => {
    const { t, admin, vera, walt, other, veraId, laptop } = await boot();
    const assetId = await laptop("LT-1");
    const assigned = await admin.mutation(api.custody.assign, { assetId, assigneeId: veraId, requestReceipt: true });
    expect(assigned.receiptId).not.toBeNull();
    const receiptId = assigned.receiptId!;

    // One inbox item for Vera, pointing at the receipt rather than the asset.
    const inbox = await t.run(async (ctx) =>
      (await ctx.db.query("notifications").collect()).filter((row) => row.userId === veraId),
    );
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.href).toBe(`/receipts/${receiptId}`);

    const pending = await vera.query(api.receipts.get, { receiptId });
    expect(pending).toMatchObject({ status: "pending", canSign: true, viewerIsRecipient: true, lineCount: 1 });
    expect(pending!.lines[0]).toMatchObject({ kind: "asset", assetTag: "LT-1", serial: "SN-LT-1", quantity: 1 });
    expect(pending!.verification).toEqual({ content: true, signature: null, intact: true });

    // Nobody else can see or sign it: another staff member, the admin, another company.
    expect(await walt.query(api.receipts.get, { receiptId })).toBeNull();
    expect(await other.query(api.receipts.get, { receiptId })).toBeNull();
    await expect(walt.mutation(api.receipts.sign, { receiptId, ...SIGN })).rejects.toThrow(/not found/i);
    await expect(admin.mutation(api.receipts.sign, { receiptId, ...SIGN })).rejects.toThrow(/not found/i);
    await expect(other.mutation(api.receipts.sign, { receiptId, ...SIGN })).rejects.toThrow(/not found/i);
    // The confirm box is required.
    await expect(
      vera.mutation(api.receipts.sign, { receiptId, signerName: "Vera", confirmed: false as never }),
    ).rejects.toThrow();

    const strokes = JSON.stringify([{ points: [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }] }]);
    const signed = await vera.mutation(api.receipts.sign, { receiptId, ...SIGN, strokesJson: strokes });
    expect(signed.signatureHash).toMatch(/^[0-9a-f]{64}$/);

    const view = await admin.query(api.receipts.get, { receiptId });
    expect(view).toMatchObject({
      status: "signed",
      signerName: "Vera",
      signatureFormat: "drawn_stroke_v1",
      canManage: true,
      verification: { content: true, signature: true, intact: true },
    });
    const history = await admin.query(api.custody.assignmentsForAsset, { assetId });
    expect(history.assignments[0]).toMatchObject({ handoffComplete: true, acknowledgmentStatus: "signed" });
    await expect(vera.mutation(api.receipts.sign, { receiptId, ...SIGN })).rejects.toThrow(/no longer waiting/i);

    const audit = await t.run(async (ctx) =>
      (await ctx.db.query("auditEvents").collect()).filter((row) => row.entityId === receiptId).map((row) => row.action),
    );
    expect(audit).toEqual(["receipt.requested", "receipt.signed"]);
  });

  test("the company list finds receipts by person, reference, or asset tag", async () => {
    const { admin, veraId, laptop } = await boot();
    const first = await admin.mutation(api.custody.assign, { assetId: await laptop("LT-31"), assigneeId: veraId, requestReceipt: true });
    await admin.mutation(api.custody.assign, { assetId: await laptop("LT-32"), assigneeId: veraId, requestReceipt: true });
    const all = await admin.query(api.receipts.list, {});
    expect(all.receipts).toHaveLength(2);
    const one = all.receipts.find((row) => row.id === first.receiptId)!;

    const byTag = await admin.query(api.receipts.list, { search: "lt-31" });
    expect(byTag.receipts.map((row) => row.id)).toEqual([first.receiptId]);
    const byReference = await admin.query(api.receipts.list, { search: one.reference.replace("-", " ").toLowerCase() });
    expect(byReference.receipts.map((row) => row.id)).toEqual([first.receiptId]);
    expect((await admin.query(api.receipts.list, { search: "vera" })).receipts).toHaveLength(2);
    expect((await admin.query(api.receipts.list, { search: "vera", status: "signed" })).receipts).toHaveLength(0);
    expect((await admin.query(api.receipts.list, { search: "nobody-like-this" })).receipts).toHaveLength(0);
  });

  test("signed in person on IT's device: no signing email, IT is the witness, and the signed copy is queued", async () => {
    const { t, admin, vera, walt, veraId, laptop } = await boot();
    const assetId = await laptop("LT-IP");
    const assigned = await admin.mutation(api.custody.assign, { assetId, assigneeId: veraId });
    const created = await admin.mutation(api.receipts.request, {
      userId: veraId,
      assignmentIds: [assigned.assignmentId],
      stockMovementIds: [],
      signInPerson: true,
    });
    expect(created).toMatchObject({ inPerson: true, emailed: false });
    const receiptId = created.receiptId;

    // No signing link went out and no inbox item: Vera signs on the admin's device now.
    const pending = await admin.query(api.receipts.get, { receiptId });
    expect(pending).toMatchObject({ inPersonRequested: true, canSignInPerson: true, email: { to: "vera@contoso.example", delivery: null } });
    const inbox = await t.run(async (ctx) =>
      (await ctx.db.query("notifications").collect()).filter((row) => row.userId === veraId && row.href?.startsWith("/receipts")),
    );
    expect(inbox).toHaveLength(0);
    const scheduled = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((row) => row.name));
    expect(scheduled.some((name) => name.includes("dispatchEmail"))).toBe(false);
    // Vera cannot witness her own receipt, and a viewer cannot witness at all.
    expect((await vera.query(api.receipts.get, { receiptId }))!.canSignInPerson).toBe(false);
    await expect(vera.mutation(api.receipts.signInPerson, { receiptId, ...SIGN })).rejects.toThrow(/permission/i);

    const strokes = JSON.stringify([{ points: [{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.7 }] }]);
    const signed = await walt.mutation(api.receipts.signInPerson, { receiptId, ...SIGN, strokesJson: strokes });
    expect(signed.copyEmailedTo).toBe("vera@contoso.example");

    const view = await admin.query(api.receipts.get, { receiptId });
    expect(view).toMatchObject({
      status: "signed",
      signedVia: "in_person",
      witnessedByName: "Walt",
      signedCopy: { to: "vera@contoso.example", delivery: "queued" },
      canResendSignedCopy: true,
      verification: { content: true, signature: true, intact: true },
    });
    const history = await admin.query(api.custody.assignmentsForAsset, { assetId });
    expect(history.assignments[0]).toMatchObject({ handoffComplete: true, acknowledgmentStatus: "signed" });

    // The witness is bound into the signature hash.
    const waltId = await t.run(async (ctx) => (await ctx.db.get(receiptId))!.witnessedByUserId!);
    await t.run(async (ctx) => {
      await ctx.db.patch(receiptId, { witnessedByUserId: veraId });
    });
    expect((await admin.query(api.receipts.get, { receiptId }))!.verification.signature).toBe(false);
    await t.run(async (ctx) => {
      await ctx.db.patch(receiptId, { witnessedByUserId: waltId });
    });

    // The signed copy is built from the stored row.
    const context = await t.query(internal.receipts.signedCopyContext, { receiptId });
    expect(context).toMatchObject({ to: "vera@contoso.example", pdf: { signerName: "Vera", howSigned: expect.stringMatching(/witnessed by Walt/) } });
    await expect(admin.mutation(api.receipts.signInPerson, { receiptId, ...SIGN })).rejects.toThrow(/no longer waiting/i);
    // With no email provider set up, the copy is built and recorded as not sent.
    expect(await t.action(internal.receipts.dispatchSignedCopy, { receiptId })).toEqual({ status: "skipped" });
    expect((await admin.query(api.receipts.get, { receiptId }))!.signedCopy.delivery).toBe("not_configured");
    await admin.mutation(api.receipts.resendSignedCopy, { receiptId });
    expect((await admin.query(api.receipts.get, { receiptId }))!.signedCopy.delivery).toBe("queued");
  });

  test("a signed PDF can be downloaded and sent to a person found in the directory or a typed address", async () => {
    const { t, admin, vera, walt, other, veraId, laptop } = await boot();
    const assetId = await laptop("LT-DL");
    const assigned = await admin.mutation(api.custody.assign, { assetId, assigneeId: veraId });
    const { receiptId } = await admin.mutation(api.receipts.request, {
      userId: veraId,
      assignmentIds: [assigned.assignmentId],
      stockMovementIds: [],
      signInPerson: true,
    });
    // Nothing to download or send before it is signed.
    await expect(admin.action(api.receipts.downloadSignedPdf, { receiptId })).rejects.toThrow(/signed receipt/i);
    await expect(admin.mutation(api.receipts.sendSignedCopyTo, { receiptId, email: "hr@contoso.example" })).rejects.toThrow(
      /signed receipt/i,
    );
    await walt.mutation(api.receipts.signInPerson, { receiptId, ...SIGN });

    const file = await admin.action(api.receipts.downloadSignedPdf, { receiptId });
    expect(file.filename).toMatch(/^receipt-[0-9A-F]{4}-[0-9A-F]{4}\.pdf$/);
    expect(atob(file.base64).startsWith("%PDF-")).toBe(true);
    // The recipient can download their own; another company cannot.
    expect((await vera.action(api.receipts.downloadSignedPdf, { receiptId })).filename).toBe(file.filename);
    await expect(other.action(api.receipts.downloadSignedPdf, { receiptId })).rejects.toThrow(/not found/i);

    // A directory person: the server looks up their address.
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(veraId))!.tenantId);
    const personId = await t.run(async (ctx) =>
      ctx.db.insert("directoryPeople", {
        tenantId,
        entraObjectId: crypto.randomUUID(),
        displayName: "Hana HR",
        mail: "hana@contoso.example",
        accountEnabled: true,
        userType: "Member",
        status: "active",
        excluded: false,
        lastSyncedAt: Date.now(),
        directoryValues: {},
        overrides: {},
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    expect(await admin.mutation(api.receipts.sendSignedCopyTo, { receiptId, personId })).toEqual({
      to: "hana@contoso.example",
      name: "Hana HR",
    });
    await vera.mutation(api.receipts.sendSignedCopyTo, { receiptId, email: " vera.home@example.com " });
    await expect(admin.mutation(api.receipts.sendSignedCopyTo, { receiptId, email: "not an address" })).rejects.toThrow(/valid email/i);
    await expect(other.mutation(api.receipts.sendSignedCopyTo, { receiptId, email: "x@example.com" })).rejects.toThrow(/not found/i);

    const view = await admin.query(api.receipts.get, { receiptId });
    expect(view!.extraCopies).toMatchObject([
      { to: "hana@contoso.example", name: "Hana HR", delivery: "queued", byName: "Ada Admin" },
      { to: "vera.home@example.com", delivery: "queued", byName: "Vera" },
    ]);
    // The send goes to the chosen address, says who sent it, and records its own status.
    const first = view!.extraCopies[0]!;
    const context = await t.query(internal.receipts.signedCopyContext, { receiptId, to: first.to, requestedAt: first.requestedAt });
    expect(context).toMatchObject({ to: "hana@contoso.example", sentBy: "Ada Admin", viewLink: null });
    expect(
      await t.action(internal.receipts.dispatchSignedCopy, { receiptId, to: first.to, requestedAt: first.requestedAt }),
    ).toEqual({ status: "skipped" });
    const after = await admin.query(api.receipts.get, { receiptId });
    expect(after!.extraCopies.map((copy) => copy.delivery)).toEqual(["not_configured", "queued"]);
    expect(after!.signedCopy.to).toBe("vera@contoso.example");

    // One person can send only so many copies an hour, across receipts.
    for (let sent = 1; sent < 10; sent += 1) {
      await vera.mutation(api.receipts.sendSignedCopyTo, { receiptId, email: `copy${sent}@example.com` });
    }
    await expect(vera.mutation(api.receipts.sendSignedCopyTo, { receiptId, email: "one.more@example.com" })).rejects.toThrow(/this hour/);
    await admin.mutation(api.receipts.sendSignedCopyTo, { receiptId, email: "admin.still.can@example.com" });
  });

  test("an in-person receipt can still be declined on the device", async () => {
    const { admin, veraId, laptop } = await boot();
    const assetId = await laptop("LT-ID");
    const assigned = await admin.mutation(api.custody.assign, { assetId, assigneeId: veraId });
    const { receiptId } = await admin.mutation(api.receipts.request, {
      userId: veraId,
      assignmentIds: [assigned.assignmentId],
      stockMovementIds: [],
      signInPerson: true,
    });
    await admin.mutation(api.receipts.declineInPerson, { receiptId, reason: "Wrong laptop" });
    expect(await admin.query(api.receipts.get, { receiptId })).toMatchObject({ status: "declined", declineReason: "Wrong laptop" });
  });

  test("tampering with a stored receipt shows in verification and blocks signing", async () => {
    const { t, admin, vera, veraId, laptop } = await boot();
    const assetId = await laptop("LT-2");
    const { receiptId } = await admin.mutation(api.custody.assign, { assetId, assigneeId: veraId, requestReceipt: true });
    await t.run(async (ctx) => {
      const row = await ctx.db.get(receiptId!);
      await ctx.db.patch(receiptId!, { linesJson: row!.linesJson.replace("LT-2", "LT-9") });
    });
    const view = await admin.query(api.receipts.get, { receiptId: receiptId! });
    expect(view!.verification.content).toBe(false);
    expect(view!.canSign).toBe(false);
    await expect(vera.mutation(api.receipts.sign, { receiptId: receiptId!, ...SIGN })).rejects.toThrow(/integrity/i);
  });

  test("a signed receipt edited afterwards fails the signature check", async () => {
    const { t, admin, vera, veraId, laptop } = await boot();
    const assetId = await laptop("LT-3");
    const { receiptId } = await admin.mutation(api.custody.assign, { assetId, assigneeId: veraId, requestReceipt: true });
    await vera.mutation(api.receipts.sign, { receiptId: receiptId!, ...SIGN });
    await t.run(async (ctx) => {
      await ctx.db.patch(receiptId!, { signedAt: 1 });
    });
    const view = await admin.query(api.receipts.get, { receiptId: receiptId! });
    expect(view!.verification).toEqual({ content: true, signature: false, intact: false });
  });

  test("multi-item receipt with stock; a returned asset blocks signing until IT reissues", async () => {
    const { t, admin, vera, veraId, laptop } = await boot();
    const first = await laptop("LT-4");
    const second = await laptop("LT-5");
    const a1 = await admin.mutation(api.custody.assign, { assetId: first, assigneeId: veraId });
    const a2 = await admin.mutation(api.custody.assign, { assetId: second, assigneeId: veraId });
    const cage = await admin.mutation(api.locations.create, { name: "Cage", kind: "room", code: "CAGE" });
    const item = await admin.mutation(api.stock.create, { sku: "dock-usbc", name: "USB-C dock" });
    await admin.mutation(api.stock.move, {
      stockItemId: item.stockItemId,
      movementType: "receipt",
      quantity: 5,
      toLocationId: cage.locationId,
    });
    const issue = await admin.mutation(api.stock.move, {
      stockItemId: item.stockItemId,
      movementType: "issue",
      quantity: 2,
      fromLocationId: cage.locationId,
      recipientUserId: veraId,
    });

    const candidates = await admin.query(api.receipts.candidates, { userId: veraId });
    expect(candidates.assets).toHaveLength(2);
    expect(candidates.stock).toMatchObject([{ sku: "DOCK-USBC", quantity: 2, onReceipt: null }]);

    const created = await admin.mutation(api.receipts.request, {
      userId: veraId,
      assignmentIds: [a1.assignmentId, a2.assignmentId],
      stockMovementIds: [issue.movementId],
      note: "New starter kit",
    });
    // The same items cannot go on a second pending receipt.
    await expect(
      admin.mutation(api.receipts.request, {
        userId: veraId,
        assignmentIds: [a1.assignmentId],
        stockMovementIds: [],
      }),
    ).rejects.toThrow(/already waiting/i);
    // Vera cannot request receipts (no assets.assign / inventory.write).
    await expect(
      vera.mutation(api.receipts.request, { userId: veraId, assignmentIds: [a1.assignmentId], stockMovementIds: [] }),
    ).rejects.toThrow(/permission/i);

    await admin.mutation(api.custody.returnToStock, { assetId: second });
    const changed = await vera.query(api.receipts.get, { receiptId: created.receiptId });
    expect(changed!.changes).toEqual([{ index: 1, reason: "Returned." }]);
    expect(changed!.canSign).toBe(false);
    await expect(vera.mutation(api.receipts.sign, { receiptId: created.receiptId, ...SIGN })).rejects.toThrow(/reissue/i);

    const reissued = await admin.mutation(api.receipts.reissue, { receiptId: created.receiptId });
    expect(reissued.droppedLines).toBe(1);
    const old = await admin.query(api.receipts.get, { receiptId: created.receiptId });
    expect(old).toMatchObject({ status: "superseded", supersededByReceiptId: reissued.receiptId });
    const fresh = await vera.query(api.receipts.get, { receiptId: reissued.receiptId });
    expect(fresh!.lines.map((line) => (line.kind === "stock" ? line.sku : line.assetTag))).toEqual(["LT-4", "DOCK-USBC"]);
    expect(fresh).toMatchObject({ note: "New starter kit", supersedesReceiptId: created.receiptId, canSign: true });
    await vera.mutation(api.receipts.sign, { receiptId: reissued.receiptId, ...SIGN });

    // A signed receipt can be revoked; it keeps its signature as history.
    await expect(admin.mutation(api.receipts.revoke, { receiptId: reissued.receiptId, reason: "" })).rejects.toThrow(/why/i);
    await admin.mutation(api.receipts.revoke, { receiptId: reissued.receiptId, reason: "Wrong person" });
    const revoked = await admin.query(api.receipts.get, { receiptId: reissued.receiptId });
    expect(revoked).toMatchObject({ status: "revoked", revokeReason: "Wrong person", signerName: "Vera" });
    expect(revoked!.verification.intact).toBe(true);

    const mine = await vera.query(api.receipts.listMine, {});
    expect(mine.receipts.map((row) => row.status).sort()).toEqual(["revoked", "superseded"]);

    // Only admins delete. The audit row keeps the full receipt.
    await expect(vera.mutation(api.receipts.remove, { receiptId: reissued.receiptId, reason: "Cleanup" })).rejects.toThrow(
      /permission/i,
    );
    await expect(admin.mutation(api.receipts.remove, { receiptId: reissued.receiptId, reason: "" })).rejects.toThrow(/why/i);
    expect((await admin.query(api.receipts.get, { receiptId: reissued.receiptId }))!.canDelete).toBe(true);
    await admin.mutation(api.receipts.remove, { receiptId: reissued.receiptId, reason: "Test data" });
    expect(await admin.query(api.receipts.get, { receiptId: reissued.receiptId })).toBeNull();
    const deleted = await t.run(async (ctx) =>
      (await ctx.db.query("auditEvents").collect()).find((row) => row.action === "receipt.deleted"),
    );
    const snapshot = JSON.parse(deleted!.beforeJson!) as Record<string, unknown>;
    expect(snapshot).toMatchObject({ status: "revoked", signatureHash: expect.any(String), linesJson: expect.any(String) });
    expect(snapshot.linkTokenHash).toBeUndefined();
  });

  test("stock issue can request a receipt; other movements and a missing recipient cannot", async () => {
    const { admin, vera, veraId } = await boot();
    const cage = await admin.mutation(api.locations.create, { name: "Cage", kind: "room", code: "CAGE" });
    const item = await admin.mutation(api.stock.create, { sku: "mouse", name: "Mouse" });
    await expect(
      admin.mutation(api.stock.move, {
        stockItemId: item.stockItemId,
        movementType: "receipt",
        quantity: 3,
        toLocationId: cage.locationId,
        requestReceipt: true,
      }),
    ).rejects.toThrow(/only an issue/i);
    await admin.mutation(api.stock.move, {
      stockItemId: item.stockItemId,
      movementType: "receipt",
      quantity: 3,
      toLocationId: cage.locationId,
    });
    await expect(
      admin.mutation(api.stock.move, {
        stockItemId: item.stockItemId,
        movementType: "issue",
        quantity: 1,
        fromLocationId: cage.locationId,
        requestReceipt: true,
      }),
    ).rejects.toThrow(/who received/i);
    const issued = await admin.mutation(api.stock.move, {
      stockItemId: item.stockItemId,
      movementType: "issue",
      quantity: 1,
      fromLocationId: cage.locationId,
      recipientUserId: veraId,
      requestReceipt: true,
    });
    const view = await vera.query(api.receipts.get, { receiptId: issued.receiptId! });
    expect(view!.lines).toMatchObject([{ kind: "stock", sku: "MOUSE", quantity: 1 }]);
    expect(view!.email).toMatchObject({ to: "vera@contoso.example", delivery: "queued" });
    await vera.mutation(api.receipts.decline, { receiptId: issued.receiptId!, reason: "Never got it" });
    expect((await admin.query(api.receipts.get, { receiptId: issued.receiptId! }))!.status).toBe("declined");
  });

  test("a directory person with no sign-in signs from the emailed link", async () => {
    const { t, admin, veraId } = await boot();
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(veraId))!.tenantId);
    const addPerson = (name: string, mail?: string) =>
      t.run(async (ctx) =>
        ctx.db.insert("directoryPeople", {
          tenantId,
          entraObjectId: crypto.randomUUID(),
          displayName: name,
          ...(mail ? { mail } : {}),
          accountEnabled: true,
          userType: "Member",
          status: "active",
          excluded: false,
          lastSyncedAt: Date.now(),
          directoryValues: {},
          overrides: {},
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }),
      );
    const dora = await addPerson("Dora Directory", "dora@contoso.example");
    const nomail = await addPerson("No Mail");
    const category = await admin.mutation(api.categories.create, { name: "Phones", kind: "asset" });
    const phone = async (tag: string) =>
      (
        await admin.mutation(api.assets.create, {
          assetTag: tag,
          categoryId: category.categoryId,
          name: "Phone",
          condition: "good",
          status: "in_stock",
          serials: [],
          customFields: [],
        })
      ).assetId;

    // Nobody could sign for a person with neither an address nor a sign-in.
    await expect(
      admin.mutation(api.custody.assign, { assetId: await phone("PH-0"), assigneePersonId: nomail, requestReceipt: true }),
    ).rejects.toThrow(/no email address/i);

    const assetId = await phone("PH-1");
    const assigned = await admin.mutation(api.custody.assign, { assetId, assigneePersonId: dora, requestReceipt: true });
    const receiptId = assigned.receiptId!;
    expect(await admin.query(api.receipts.get, { receiptId })).toMatchObject({
      status: "pending",
      recipientPersonId: dora,
      recipientUserId: null,
      email: { to: "dora@contoso.example", delivery: "queued" },
    });
    expect(await admin.query(api.receipts.forPerson, { personId: dora })).toMatchObject({ receipts: [{ id: receiptId }] });

    // What the delivery action does: store only the hash of a fresh token.
    const token = newEmailToken();
    await t.mutation(internal.receipts.attachLink, { receiptId, tokenHash: await hashEmailToken(token) });

    expect(await t.query(api.receipts.byLink, { token: newEmailToken() })).toEqual({ state: "invalid" });
    expect(await t.query(api.receipts.byLink, { token: "short" })).toEqual({ state: "invalid" });
    const opened = await t.query(api.receipts.byLink, { token });
    expect(opened).toMatchObject({ state: "ok", status: "pending", canSign: true, recipientName: "Dora Directory" });
    expect(JSON.stringify(opened)).not.toContain(String(assetId));

    await expect(t.mutation(api.receipts.signByLink, { token: newEmailToken(), signerName: "Dora", confirmed: true })).rejects.toThrow(
      /not valid/i,
    );
    await t.mutation(api.receipts.signByLink, { token, signerName: "Dora Directory", confirmed: true });
    const signed = await admin.query(api.receipts.get, { receiptId });
    expect(signed).toMatchObject({
      status: "signed",
      signedVia: "email_link",
      signedEmail: "dora@contoso.example",
      verification: { content: true, signature: true, intact: true },
    });
    // The handoff is complete, so linking an account later does not ask again.
    expect((await admin.query(api.custody.assignmentsForAsset, { assetId })).assignments[0]).toMatchObject({
      handoffComplete: true,
    });
    await expect(t.mutation(api.receipts.signByLink, { token, signerName: "Dora", confirmed: true })).rejects.toThrow(
      /no longer waiting/i,
    );
    expect(await t.query(api.receipts.byLink, { token })).toMatchObject({ status: "signed", canSign: false });

    const audit = await t.run(async (ctx) =>
      (await ctx.db.query("auditEvents").collect()).find((row) => row.entityId === receiptId && row.action === "receipt.signed"),
    );
    expect(audit?.actorUserId).toBeUndefined();
    expect(JSON.parse(audit!.afterJson!)).toMatchObject({ signedVia: "email_link", signedEmail: "dora@contoso.example" });
  });

  test("admins revoke and delete their own receipts; a deleted receipt's link stops working", async () => {
    const { t, admin, vera } = await boot();
    const people = await admin.query(api.people.list, {});
    const adaId = people.people.find((person) => person.displayName === "Ada Admin")!.id as Id<"users">;
    const category = await admin.mutation(api.categories.create, { name: "Monitors", kind: "asset" });
    const created = await admin.mutation(api.assets.create, {
      assetTag: "MON-1",
      categoryId: category.categoryId,
      name: "Monitor",
      condition: "good",
      status: "in_stock",
      serials: [],
      customFields: [],
    });
    const own = await admin.mutation(api.custody.assign, { assetId: created.assetId, assigneeId: adaId, requestReceipt: true });
    expect(await admin.query(api.receipts.get, { receiptId: own.receiptId! })).toMatchObject({ canManage: true, canDelete: true });
    const token = newEmailToken();
    await t.mutation(internal.receipts.attachLink, { receiptId: own.receiptId!, tokenHash: await hashEmailToken(token) });
    expect(await t.query(api.receipts.byLink, { token })).toMatchObject({ state: "ok", canSign: true });
    await admin.mutation(api.receipts.revoke, { receiptId: own.receiptId!, reason: "Own test" });
    expect(await t.query(api.receipts.byLink, { token })).toMatchObject({ state: "ok", status: "revoked", canSign: false });
    // A viewer (Vera) can read receipts but not change them.
    await expect(vera.mutation(api.receipts.remove, { receiptId: own.receiptId!, reason: "Nope" })).rejects.toThrow(/permission/i);
    await admin.mutation(api.receipts.remove, { receiptId: own.receiptId!, reason: "Own test" });
    expect(await t.query(api.receipts.byLink, { token })).toEqual({ state: "invalid" });
  });

  test("links expire, and a resend replaces the old link", async () => {
    const { t, admin, veraId, laptop } = await boot();
    const { receiptId } = await admin.mutation(api.custody.assign, {
      assetId: await laptop("LT-6"),
      assigneeId: veraId,
      requestReceipt: true,
    });
    const first = newEmailToken();
    await t.mutation(internal.receipts.attachLink, { receiptId: receiptId!, tokenHash: await hashEmailToken(first) });
    await t.run(async (ctx) => {
      await ctx.db.patch(receiptId!, { linkExpiresAt: Date.now() - 1 });
    });
    // An expired link shows nothing from the receipt.
    expect(await t.query(api.receipts.byLink, { token: first })).toEqual({ state: "expired", companyName: expect.any(String) });
    await expect(t.mutation(api.receipts.signByLink, { token: first, signerName: "Vera", confirmed: true })).rejects.toThrow(
      /expired/i,
    );

    await admin.mutation(api.receipts.resendEmail, { receiptId: receiptId! });
    const second = newEmailToken();
    await t.mutation(internal.receipts.attachLink, { receiptId: receiptId!, tokenHash: await hashEmailToken(second) });
    expect(await t.query(api.receipts.byLink, { token: first })).toEqual({ state: "invalid" });
    expect(await t.query(api.receipts.byLink, { token: second })).toMatchObject({ canSign: true });

    // A revoked receipt cannot be signed from its link.
    await admin.mutation(api.receipts.revoke, { receiptId: receiptId!, reason: "Sent by mistake" });
    await expect(t.mutation(api.receipts.signByLink, { token: second, signerName: "Vera", confirmed: true })).rejects.toThrow(
      /no longer waiting/i,
    );
  });
});

describe("checkout cart", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("one checkout assigns the assets, issues the stock, and sends one receipt for all of it", async () => {
    const { t, admin, vera, veraId, laptop } = await boot();
    const first = await laptop("CK-1");
    const second = await laptop("CK-2");
    const cage = await admin.mutation(api.locations.create, { name: "Cage", kind: "room", code: "CAGE" });
    const item = await admin.mutation(api.stock.create, { sku: "ck-dock", name: "USB-C dock" });
    await admin.mutation(api.stock.move, {
      stockItemId: item.stockItemId,
      movementType: "receipt",
      quantity: 5,
      toLocationId: cage.locationId,
    });

    const cart = await admin.mutation(api.receipts.checkout, {
      userId: veraId,
      assetIds: [first, second],
      stock: [{ stockItemId: item.stockItemId, fromLocationId: cage.locationId, quantity: 2 }],
      note: "New starter kit",
    });
    expect(cart.assignmentIds).toHaveLength(2);
    expect(cart.stockMovementIds).toHaveLength(1);

    const pending = await vera.query(api.receipts.get, { receiptId: cart.receiptId });
    expect(pending).toMatchObject({ status: "pending", canSign: true, lineCount: 3, note: "New starter kit" });
    expect(pending!.lines.map((line) => line.kind)).toEqual(["asset", "asset", "stock"]);

    // One inbox item, pointing at the receipt. No per-item acknowledgment emails: the receipt email covers them.
    const inbox = await t.run(async (ctx) =>
      (await ctx.db.query("notifications").collect()).filter((row) => row.userId === veraId),
    );
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.href).toBe(`/receipts/${cart.receiptId}`);
    const acks = await t.run(async (ctx) =>
      (await ctx.db.query("acknowledgments").collect()).filter((row) => row.userId === veraId),
    );
    expect(acks.map((row) => row.emailDelivery)).toEqual(["skipped", "skipped"]);

    // Signing the one receipt completes the handoff for every asset on it.
    await vera.mutation(api.receipts.sign, { receiptId: cart.receiptId, ...SIGN });
    for (const assetId of [first, second]) {
      const history = await admin.query(api.custody.assignmentsForAsset, { assetId });
      expect(history.assignments[0]).toMatchObject({ handoffComplete: true, acknowledgmentStatus: "signed" });
    }
  });

  test("a directory person gets the cart by emailed link, with no sign-in", async () => {
    const { t, admin, laptop } = await boot();
    const tenantId = (await t.run(async (ctx) => (await ctx.db.query("tenants").collect())[0]!._id));
    const dora = await t.run(async (ctx) =>
      ctx.db.insert("directoryPeople", {
        tenantId,
        entraObjectId: crypto.randomUUID(),
        displayName: "Dora Directory",
        mail: "dora@contoso.example",
        accountEnabled: true,
        userType: "Member",
        status: "active",
        excluded: false,
        lastSyncedAt: Date.now(),
        directoryValues: {},
        overrides: {},
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    const asset = await laptop("CK-5");
    const cart = await admin.mutation(api.receipts.checkout, { personId: dora, assetIds: [asset], stock: [] });
    expect(cart.assignmentIds).toHaveLength(1);
    const listed = await admin.query(api.receipts.forPerson, { personId: dora });
    expect(listed.receipts).toMatchObject([{ status: "pending", recipientName: "Dora Directory", lineCount: 1 }]);
    // No account, so no inbox item and no acknowledgment row; the emailed link is the only way to sign.
    const acks = await t.run(async (ctx) => (await ctx.db.query("acknowledgments").collect()).length);
    expect(acks).toBe(0);
  });

  test("a bad line rolls the whole cart back: no assignment, no issue, no receipt", async () => {
    const { t, admin, veraId, laptop } = await boot();
    const asset = await laptop("CK-3");
    const cage = await admin.mutation(api.locations.create, { name: "Cage", kind: "room", code: "CAGE2" });
    const item = await admin.mutation(api.stock.create, { sku: "ck-cable", name: "Cable" });
    await admin.mutation(api.stock.move, {
      stockItemId: item.stockItemId,
      movementType: "receipt",
      quantity: 1,
      toLocationId: cage.locationId,
    });

    await expect(
      admin.mutation(api.receipts.checkout, {
        userId: veraId,
        assetIds: [asset],
        stock: [{ stockItemId: item.stockItemId, fromLocationId: cage.locationId, quantity: 9 }],
      }),
    ).rejects.toThrow();

    const counts = await t.run(async (ctx) => ({
      assignments: (await ctx.db.query("custodyAssignments").collect()).length,
      issues: (await ctx.db.query("stockMovements").collect()).filter((row) => row.movementType === "issue").length,
      receipts: (await ctx.db.query("staffReceipts").collect()).length,
      assigned: (await ctx.db.get(asset))?.assigneeId ?? null,
    }));
    expect(counts).toEqual({ assignments: 0, issues: 0, receipts: 0, assigned: null });
  });

  test("only people who can assign or issue can check out; empty, repeated, and already-held carts are refused", async () => {
    const { admin, vera, veraId, laptop } = await boot();
    const asset = await laptop("CK-4");

    await expect(
      vera.mutation(api.receipts.checkout, { userId: veraId, assetIds: [asset], stock: [] }),
    ).rejects.toThrow(/permission/i);
    await expect(admin.mutation(api.receipts.checkout, { userId: veraId, assetIds: [], stock: [] })).rejects.toThrow(
      /at least one/i,
    );
    await expect(
      admin.mutation(api.receipts.checkout, { userId: veraId, assetIds: [asset, asset], stock: [] }),
    ).rejects.toThrow(/twice/i);

    await admin.mutation(api.custody.assign, { assetId: asset, assigneeId: veraId });
    await expect(
      admin.mutation(api.receipts.checkout, { userId: veraId, assetIds: [asset], stock: [] }),
    ).rejects.toThrow(/return the asset/i);
  });
});
