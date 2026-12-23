import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { kitCart } from "@itam/shared";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api } from "./_generated/api";

async function setup() {
  const clients = await bootTwoCompanies(["lifecycle"]);
  const { admin, t, userId } = clients;
  const first = await makeAsset(admin, "LT-1");
  const { tenantId, categoryId } = await t.run(async (ctx) => (await ctx.db.get(first))!);
  const second = (
    await admin.mutation(api.assets.create, {
      categoryId,
      name: "Laptop",
      model: "Air",
      assetTag: "LT-2",
      condition: "good",
      status: "in_stock",
      serials: [],
      customFields: [],
    })
  ).assetId;
  const { locationId } = await admin.mutation(api.locations.create, { name: "Cage", kind: "room", code: "CAGE" });
  const { stockItemId } = await admin.mutation(api.stock.create, { sku: "cable", name: "Cable" });
  await admin.mutation(api.stock.move, { movementType: "receipt", quantity: 4, toLocationId: locationId, stockItemId });
  const definition = {
    name: "Starter",
    assets: [
      { categoryId, quantity: 1 },
      { categoryId, quantity: 1, model: " air " },
    ],
    stock: [{ stockItemId, quantity: 2 }],
  };
  const kitId = await admin.mutation(api.kits.save, definition);
  const target = await userId("ba-viewer");
  const cart = {
    kit: { kitId, revision: 1 },
    assetIds: [first, second],
    stock: [{ stockItemId, fromLocationId: locationId, quantity: 2 }],
  };
  return { ...clients, first, second, tenantId, categoryId, definition, kitId, cart, target, locationId, stockItemId };
}

async function newHire(t: Awaited<ReturnType<typeof setup>>["t"], tenantId: Awaited<ReturnType<typeof setup>>["tenantId"]) {
  return await t.run((ctx) =>
    ctx.db.insert("directoryPeople", {
      tenantId,
      entraObjectId: "new",
      displayName: "New hire",
      mail: "new@example.org",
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
}

describe("equipment kits", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("matches categories and models, resolves an old label and signs one mixed receipt", async () => {
    const { t, admin, viewer, first, second, tenantId, kitId, cart, target, stockItemId } = await setup();
    await t.run((ctx) => ctx.db.insert("assetTagAliases", { tenantId, assetId: second, tag: "OLD", retiredAt: Date.now() }));
    const kit = (await admin.query(api.kits.prepare, { kitId }))!;
    expect(kit.assets[1]!.options.map((a) => a.id)).toEqual([second]);
    const scan = await admin.query(api.kits.scan, { kitId, line: 1, tag: "old" });
    expect(scan?.id).toBe(second);
    const partial = kitCart(kit, { 1: scan! }, {});
    expect(partial.checkout).toBeNull();
    expect(partial.assets[0]!.options.map((a) => a.id)).toEqual([first]);
    const ready = kitCart(kit, { 0: partial.assets[0]!.options[0], 1: scan! }, {});
    expect(ready.checkout).toEqual({ assetIds: cart.assetIds, stock: cart.stock });
    const result = await admin.mutation(api.receipts.checkout, { userId: target, kit: cart.kit, ...ready.checkout! });
    const receipts = await admin.query(api.receipts.forPerson, { userId: target });
    expect(receipts.receipts).toHaveLength(1);
    expect(receipts.receipts[0]).toMatchObject({ lineCount: 3, status: "pending" });
    expect((await admin.query(api.stock.get, { stockItemId })).balances[0]?.quantity).toBe(2);
    await viewer.mutation(api.receipts.sign, { receiptId: result.receiptId, signerName: "Vera", confirmed: true });
    expect(await admin.query(api.kits.scan, { kitId, line: 1, tag: "LT-2" })).toBeNull();
  });

  test("rejects changed lines, stale definitions, duplicates, foreign records and partial access", async () => {
    const { admin, viewer, tech, other, definition, cart, target, first, second, kitId } = await setup();
    await expect(viewer.mutation(api.kits.save, definition)).rejects.toThrow();
    await expect(tech.mutation(api.receipts.checkout, { userId: target, ...cart })).rejects.toThrow();
    expect(await other.query(api.kits.prepare, { kitId })).toBeNull();
    await expect(other.mutation(api.kits.save, definition)).rejects.toThrow();
    await expect(admin.mutation(api.kits.save, { ...definition, name: "Empty", assets: [], stock: [] })).rejects.toThrow();
    await expect(
      admin.mutation(api.kits.save, { ...definition, name: "Too big", assets: [{ ...definition.assets[0]!, quantity: 50 }] }),
    ).rejects.toThrow();
    for (const patch of [
      { assetIds: [second, first] },
      { assetIds: [second, second] },
      { stock: [] },
      { stock: [{ ...cart.stock[0]!, quantity: 1 }] },
    ]) {
      await expect(admin.mutation(api.receipts.checkout, { userId: target, ...cart, ...patch })).rejects.toThrow();
    }
    await admin.mutation(api.kits.save, { kitId, ...definition });
    await expect(admin.mutation(api.receipts.checkout, { userId: target, ...cart })).rejects.toThrow(/changed/);
    await admin.mutation(api.kits.archive, { kitId });
    expect(await admin.query(api.kits.prepare, { kitId })).toBeNull();
  });

  test("location restrictions and outstanding loan reservations apply to picking, scanning and submission", async () => {
    const { t, admin, tech, tenantId, userId, locationId, first, categoryId, target } = await setup();
    const techId = await userId("ba-tech");
    const adminId = await userId("ba-admin");
    const kitId = await admin.mutation(api.kits.save, { name: "Laptop", assets: [{ categoryId, quantity: 1 }], stock: [] });
    await t.run((ctx) =>
      ctx.db.insert("userLocationScopes", {
        tenantId,
        userId: techId,
        locationId,
        grantedByUserId: adminId,
        createdAt: Date.now(),
      }),
    );
    const cart = { userId: target, assetIds: [first], stock: [], kit: { kitId, revision: 1 } };
    expect((await tech.query(api.kits.prepare, { kitId }))?.assets[0]?.options).toEqual([]);
    expect(await tech.query(api.kits.scan, { kitId, line: 0, tag: "LT-1" })).toBeNull();
    await expect(tech.mutation(api.receipts.checkout, cart)).rejects.toThrow();
    await t.run(async (ctx) => {
      await ctx.db.patch(first, { locationId });
      await ctx.db.insert("loans", {
        tenantId,
        assetId: first,
        userId: target,
        borrowerName: "Vera",
        startAt: Date.now(),
        endAt: Date.now() + 60000,
        status: "reserved",
        createdByUserId: adminId,
        createdAt: Date.now(),
      });
    });
    expect(await admin.query(api.kits.scan, { kitId, line: 0, tag: "LT-1" })).toBeNull();
    await expect(admin.mutation(api.receipts.checkout, cart)).rejects.toThrow(/free asset/);
  });

  test("a stale multi-unit pick cannot issue anything once a device is assigned", async () => {
    const { admin, tech, categoryId, first, second, target, t, userId } = await setup();
    const kitId = await admin.mutation(api.kits.save, { name: "Pair", assets: [{ categoryId, quantity: 2 }], stock: [] });
    const kit = (await tech.query(api.kits.prepare, { kitId }))!;
    const picks = kit.assets[0]!.options;
    const ready = kitCart(kit, picks, {});
    expect(ready.checkout?.assetIds).toEqual([first, second]);
    await admin.mutation(api.custody.assign, { assetId: second, assigneeId: await userId("ba-admin") });
    await expect(
      tech.mutation(api.receipts.checkout, { ...ready.checkout!, userId: target, kit: { kitId, revision: kit.revision } }),
    ).rejects.toThrow(/free asset/);
    expect((await t.run((ctx) => ctx.db.get(first)))?.status).toBe("in_stock");
    expect((await admin.query(api.receipts.forPerson, { userId: target })).receipts).toHaveLength(0);
  });

  test("an ad hoc stock-only task issues once even when there is enough stock for a second checkout", async () => {
    const { admin, t, tenantId, definition, cart, stockItemId } = await setup();
    const personId = await newHire(t, tenantId);
    const { checklistId } = await admin.mutation(api.lifecycle.start, { personId, kind: "onboarding" });
    const kitId = await admin.mutation(api.kits.save, { name: "Cables", assets: [], stock: definition.stock });
    const { taskId } = await admin.mutation(api.lifecycle.addTask, { checklistId, kitId, title: "" });
    const args = { kit: { kitId, taskId, revision: 1 }, personId, assetIds: [], stock: cart.stock, signInPerson: true };
    expect((await admin.mutation(api.receipts.checkout, args)).inPerson).toBe(true);
    await expect(admin.mutation(api.receipts.checkout, args)).rejects.toThrow(/onboarding/);
    expect((await admin.query(api.stock.get, { stockItemId })).balances[0]?.quantity).toBe(2);
    expect((await admin.query(api.receipts.forPerson, { personId })).receipts).toHaveLength(1);
  });

  test("onboarding is bound to the recipient and succeeds only once, with no partial issue on shortage", async () => {
    const { t, admin, tenantId, kitId, cart, first, locationId, stockItemId, target } = await setup();
    const personId = await newHire(t, tenantId);
    const template = { name: "Onboard", steps: [], autoStart: true, kitId };
    await expect(admin.mutation(api.lifecycle.saveTemplate, { ...template, kind: "offboarding" })).rejects.toThrow();
    const { templateId } = await admin.mutation(api.lifecycle.saveTemplate, { ...template, kind: "onboarding" });
    const { checklistId } = await admin.mutation(api.lifecycle.start, { personId, templateId, kind: "onboarding" });
    const [task] = (await admin.query(api.kits.list, { personId })).onboarding;
    expect(task?.kitId).toBe(kitId);
    const kit = { ...cart.kit, taskId: task!.taskId };
    await expect(admin.mutation(api.lifecycle.setTaskDone, { taskId: kit.taskId, done: true })).rejects.toThrow();
    await expect(admin.mutation(api.receipts.checkout, { ...cart, kit, userId: target })).rejects.toThrow(/onboarding/);
    await admin.mutation(api.stock.move, {
      movementType: "issue",
      stockItemId,
      fromLocationId: locationId,
      quantity: 3,
      recipientUserId: target,
    });
    await expect(admin.mutation(api.receipts.checkout, { ...cart, kit, personId })).rejects.toThrow();
    expect((await t.run((ctx) => ctx.db.get(first)))?.status).toBe("in_stock");
    expect((await admin.query(api.lifecycle.get, { checklistId })).progress.done).toBe(0);
    await admin.mutation(api.stock.move, { movementType: "receipt", stockItemId, toLocationId: locationId, quantity: 2 });
    const { receiptId } = await admin.mutation(api.receipts.checkout, { ...cart, kit, personId });
    expect((await admin.query(api.lifecycle.get, { checklistId })).tasks[0]).toMatchObject({
      kitReceiptId: receiptId,
      done: true,
    });
    await expect(admin.mutation(api.lifecycle.setTaskDone, { taskId: kit.taskId, done: false })).rejects.toThrow();
    expect((await admin.query(api.kits.list, { personId })).onboarding).toEqual([]);
  });
});
