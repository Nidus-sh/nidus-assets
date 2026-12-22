import { describe, expect, test, vi } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { markDeparted } from "./lib/directoryPeople";

async function addPerson(t: Awaited<ReturnType<typeof bootTwoCompanies>>["t"], tenantId: Id<"tenants">, name: string) {
  return await t.run(async (ctx) =>
    ctx.db.insert("directoryPeople", {
      tenantId,
      entraObjectId: `oid-${name}`,
      displayName: name,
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

describe("onboarding and offboarding", () => {
  test("a leaver gets an offboarding checklist that tracks assets and seats", async () => {
    const { t, admin, viewer, other, userId } = await bootTwoCompanies(["lifecycle", "licenses"]);
    const adminId = await userId("ba-admin");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminId))!.tenantId);
    const personId = await addPerson(t, tenantId, "Lee Leaver");

    // No auto-start template yet: leaving starts nothing.
    await expect(viewer.mutation(api.lifecycle.saveTemplate, { kind: "offboarding", name: "X", steps: [], autoStart: true })).rejects.toThrow();
    await admin.mutation(api.lifecycle.saveTemplate, {
      kind: "offboarding",
      name: "Standard leaver",
      steps: [{ title: "Disable the badge" }, { title: "Wipe the phone", description: "Intune retire" }],
      autoStart: true,
    });

    const assetId = await makeAsset(admin, "OFF-1");
    await admin.mutation(api.custody.assign, { assetId, assigneePersonId: personId });
    const { licenseId } = await admin.mutation(api.licenses.create, { name: "Figma", kind: "saas", autoRenews: true });
    await admin.mutation(api.licenses.assignSeat, { licenseId, personId });

    await t.run(async (ctx) => {
      const person = (await ctx.db.get(personId))!;
      await markDeparted(ctx, person, Date.now());
    });
    const open = await viewer.query(api.lifecycle.list, {});
    expect(open.checklists).toHaveLength(1);
    expect(open.checklists[0]).toMatchObject({ kind: "offboarding", personName: "Lee Leaver", trigger: "directory", progress: { done: 0, total: 5 } });

    const checklistId = open.checklists[0]!.id;
    const detail = await admin.query(api.lifecycle.get, { checklistId });
    expect(detail.tasks.map((task) => task.kind)).toEqual(["return_assets", "return_receipt", "free_licenses", "manual", "manual"]);
    expect(detail.tasks[0]!.heldAssets.map((asset) => asset.assetTag)).toEqual(["OFF-1"]);
    expect(detail.tasks[2]!.heldSeats).toBe(1);
    await expect(admin.mutation(api.lifecycle.close, { checklistId, outcome: "done" })).rejects.toThrow(/Finish every task/);

    // Returning the asset and freeing seats tick the built-in tasks.
    await expect(admin.mutation(api.lifecycle.issueReturnReceipt, { checklistId, sendEmail: false })).rejects.toThrow(/Nothing has been returned/);
    await admin.mutation(api.custody.returnToStock, { assetId });
    const receipt = await admin.mutation(api.lifecycle.issueReturnReceipt, { checklistId, sendEmail: true });
    expect(receipt.number).toMatch(/^RR-[0-9A-F]{8}$/);
    // The leaver has no email address on file, so nothing is sent.
    expect(receipt.emailed).toBe(false);
    const withReceipt = await admin.query(api.lifecycle.get, { checklistId });
    expect(withReceipt.receipts[0]!.items.map((item) => item.assetTag)).toEqual(["OFF-1"]);
    expect(withReceipt.tasks.find((task) => task.kind === "return_receipt")!.done).toBe(true);
    expect(await admin.mutation(api.lifecycle.freeSeats, { checklistId })).toEqual({ freed: 1 });
    for (const task of (await admin.query(api.lifecycle.get, { checklistId })).tasks.filter((row) => row.kind === "manual")) {
      await admin.mutation(api.lifecycle.setTaskDone, { taskId: task.id, done: true });
    }
    const finished = await admin.query(api.lifecycle.get, { checklistId });
    expect(finished.progress).toMatchObject({ done: 5, total: 5, complete: true });
    await admin.mutation(api.lifecycle.close, { checklistId, outcome: "done" });
    expect((await admin.query(api.lifecycle.list, {})).checklists).toHaveLength(0);
    expect((await admin.query(api.lifecycle.list, { status: "done" })).checklists).toHaveLength(1);

    // Another company cannot see or change it.
    await expect(other.query(api.lifecycle.get, { checklistId })).rejects.toThrow();
  });

  test("manual start, one open checklist per kind, templates must match the kind", async () => {
    const { t, admin, userId } = await bootTwoCompanies(["lifecycle"]);
    const adminId = await userId("ba-admin");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminId))!.tenantId);
    const personId = await addPerson(t, tenantId, "Nia New");
    const { templateId } = await admin.mutation(api.lifecycle.saveTemplate, {
      kind: "onboarding",
      name: "New starter",
      steps: [{ title: "Order a laptop" }],
      autoStart: false,
    });
    await expect(admin.mutation(api.lifecycle.start, { personId, kind: "offboarding", templateId })).rejects.toThrow(/other kind/);
    const { checklistId } = await admin.mutation(api.lifecycle.start, { personId, kind: "onboarding", templateId, dueDay: "2027-01-04" });
    await expect(admin.mutation(api.lifecycle.start, { personId, kind: "onboarding" })).rejects.toThrow(/already has an open/);
    await admin.mutation(api.lifecycle.addTask, { checklistId, title: "Add to the Teams channel" });
    const detail = await admin.query(api.lifecycle.get, { checklistId });
    expect(detail.tasks.map((task) => task.title)).toEqual(["Order a laptop", "Add to the Teams channel"]);
    await admin.mutation(api.lifecycle.close, { checklistId, outcome: "cancelled" });
    await expect(admin.mutation(api.lifecycle.addTask, { checklistId, title: "late" })).rejects.toThrow(/closed/);
  });

  test("module off: nothing starts and nothing is readable", async () => {
    const { t, admin, userId } = await bootTwoCompanies();
    const adminId = await userId("ba-admin");
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminId))!.tenantId);
    const personId = await addPerson(t, tenantId, "Ola Off");
    await t.run(async (ctx) => {
      await markDeparted(ctx, (await ctx.db.get(personId))!, Date.now());
    });
    await expect(admin.query(api.lifecycle.list, {})).rejects.toThrow(/turned off/i);
    expect(await t.run(async (ctx) => (await ctx.db.query("lifecycleChecklists").collect()).length)).toBe(0);
  });
});

async function remoteSetup() {
  const kit = await bootTwoCompanies(["lifecycle"]);
  const { admin, t, userId } = kit;
  const adminId = await userId("ba-admin");
  const tenantId = await t.run(async (ctx) => (await ctx.db.get(adminId))!.tenantId);
  const personId = await addPerson(t, tenantId, "Lee");
  const assetId = await makeAsset(admin, "RET-1");
  const { assignmentId } = await admin.mutation(api.custody.assign, { assetId, assigneePersonId: personId });
  const { checklistId } = await admin.mutation(api.lifecycle.start, { personId, kind: "offboarding" });
  const keys = { assignmentId, checklistId };
  const request = { ...keys, address: "Returns\n12 Main St", dueDay: "2025-01-01", labelUrl: "https://carrier.example/label" };
  return { ...kit, tenantId, personId, assetId, checklistId, keys, request };
}

describe("remote offboarding", () => {
  test("a shipment checks in just its assignment and remains on the checklist through inspection", async () => {
    const { admin, viewer, personId, assetId, checklistId, request, keys, t } = await remoteSetup();
    expect(await admin.query(api.remoteReturns.openForPerson, { personId })).toBe(checklistId);
    const second = await makeAsset(admin, "RET-2");
    await admin.mutation(api.custody.assign, { assetId: second, assigneePersonId: personId });
    const get = () => admin.query(api.lifecycle.get, { checklistId });
    const taskId = (await get()).tasks[0]!.id;
    await admin.mutation(api.lifecycle.setTaskDone, { taskId, done: true });
    await admin.mutation(api.remoteReturns.request, request);
    await expect(admin.mutation(api.lifecycle.setTaskDone, { taskId, done: true })).rejects.toThrow(/outstanding/);
    expect((await get()).returns.find((item) => item.shipment)?.shipment).toMatchObject({ status: "requested", details: { labelUrl: request.labelUrl } });
    expect((await viewer.query(api.lifecycle.get, { checklistId })).returns.find((item) => item.shipment)!.shipment!.details).toBeNull();
    await expect(admin.mutation(api.remoteReturns.advance, { ...keys, status: "inspected" })).rejects.toThrow(/first/);
    await expect(admin.mutation(api.remoteReturns.advance, { ...keys, status: "shipped" })).rejects.toThrow(/tracking/);
    await admin.mutation(api.remoteReturns.advance, { ...keys, status: "shipped", tracking: " UPS-123 " });
    expect((await get()).returns.find((item) => item.shipment)?.shipment).toMatchObject({ status: "shipped", details: { tracking: "UPS-123" } });
    await admin.mutation(api.remoteReturns.advance, { ...keys, status: "received" });
    expect(await t.run((ctx) => ctx.db.get(assetId))).toMatchObject({ status: "in_stock" });
    expect((await get()).tasks[0]).toMatchObject({ done: false, heldAssets: [{ assetId: second }] });
    expect((await get()).returns.find((item) => item.shipment)!.shipment!.status).toBe("received");
    await admin.mutation(api.remoteReturns.advance, { ...keys, status: "inspected" });
    expect((await get()).returns.find((item) => item.shipment)!.shipment!.status).toBe("inspected");
    await admin.mutation(api.custody.returnToStock, { assetId: second });
    expect((await get()).tasks[0]!.done).toBe(true);
    expect((await get()).returnable).toBe(2);
    await admin.mutation(api.lifecycle.issueReturnReceipt, { checklistId, sendEmail: false });
    await admin.mutation(api.lifecycle.close, { checklistId, outcome: "done" });
    expect(await admin.query(api.remoteReturns.openForPerson, { personId })).toBeNull();
  });

  test("rejects unauthorized, unrelated, invalid and duplicate requests and protects a new holder", async () => {
    const { admin, other, viewer, t, tenantId, keys, request, assetId, checklistId } = await remoteSetup();
    const nextPerson = await addPerson(t, tenantId, "Sam");
    const next = await admin.mutation(api.lifecycle.start, { personId: nextPerson, kind: "offboarding" });
    await expect(viewer.mutation(api.remoteReturns.request, request)).rejects.toThrow();
    await expect(other.mutation(api.remoteReturns.request, request)).rejects.toThrow();
    await expect(admin.mutation(api.remoteReturns.request, { ...request, ...next })).rejects.toThrow(/someone else/);
    for (const invalid of [{ address: " " }, { dueDay: "2026-02-30" }, { labelUrl: "javascript:alert(1)" }, { email: "a@b.com,c@d.com" }]) {
      await expect(admin.mutation(api.remoteReturns.request, { ...request, ...invalid })).rejects.toThrow();
    }
    await admin.mutation(api.remoteReturns.request, request);
    await expect(admin.mutation(api.remoteReturns.request, request)).rejects.toThrow(/changed/);
    await admin.mutation(api.custody.returnToStock, { assetId });
    await admin.mutation(api.custody.assign, { assetId, assigneePersonId: nextPerson });
    await expect(admin.mutation(api.remoteReturns.advance, { ...keys, status: "received" })).rejects.toThrow(/ended/);
    expect((await admin.query(api.lifecycle.get, { checklistId })).returns.find((item) => item.shipment)!.shipment!.status).toBe("received");
    expect((await t.run((ctx) => ctx.db.get(assetId)))?.assigneePersonId).toBe(nextPerson);
  });

  test("reminders deduplicate, stale jobs stop, and check-in stops all further reminders", async () => {
    const { admin, keys, request, t, checklistId } = await remoteSetup();
    const id = await admin.mutation(api.remoteReturns.request, request);
    const email = "lee@example.org";
    await admin.mutation(api.remoteReturns.request, { ...request, email, revision: 1 });
    const job = { id, revision: 2 };
    const notices = () => t.run(async (ctx) => (await ctx.db.query("notifications").take(20)).filter((n) => n.ruleKey === "remote_return"));
    await t.mutation(internal.remoteReturns.remind, { id, revision: 1 });
    expect(await notices()).toHaveLength(0);
    const message = await t.query(internal.remoteReturns.message, { ...job, reminder: false });
    expect(message?.to).toBe(email);
    expect(message?.text).toContain("12 Main St");
    expect(message?.html).toContain(request.labelUrl);
    await t.mutation(internal.remoteReturns.remind, job);
    await t.mutation(internal.remoteReturns.remind, job);
    expect(await notices()).toMatchObject([{ href: `/lifecycle/${checklistId}` }]);
    await admin.mutation(api.remoteReturns.advance, { ...keys, status: "shipped", tracking: "ABC" });
    expect(await t.query(internal.remoteReturns.message, { ...job, reminder: true })).toBeNull();
    await admin.mutation(api.remoteReturns.advance, { ...keys, status: "received" });
    await t.run((ctx) => ctx.db.patch(id, { remindedAt: undefined }));
    await t.mutation(internal.remoteReturns.remind, job);
    expect(await notices()).toHaveLength(1);
    expect((await admin.query(api.lifecycle.get, { checklistId })).tasks[0]!.done).toBe(true);
  });

  test("scheduled mail and IT reminders follow the due date and stop independently", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
      const { t, admin, request, keys } = await remoteSetup();
      vi.stubEnv("ITAM_EMAIL_API_KEY", "test-only");
      vi.stubEnv("ITAM_EMAIL_FROM", "it@example.org");
      vi.stubEnv("ITAM_EMAIL_FORCE_SEND", "true");
      const subjects: string[] = [];
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        subjects.push(JSON.parse(String(init.body)).subject);
        return Response.json({ id: "test" });
      });
      const advance = async (ms: number) => {
        vi.advanceTimersByTime(ms);
        await t.finishInProgressScheduledFunctions();
        vi.advanceTimersByTime(1);
        await t.finishInProgressScheduledFunctions();
      };
      const notices = () => t.run(async (ctx) => (await ctx.db.query("notifications").take(20)).filter((row) => row.ruleKey === "remote_return"));
      const day = 86_400_000;
      const id = await admin.mutation(api.remoteReturns.request, { ...request, dueDay: "2026-12-02", email: "lee@example.org" });
      await advance(day);
      expect(subjects).toEqual(["Please return your equipment"]);
      expect((await t.run((ctx) => ctx.db.get(id)))?.emailStatus).toBe("sent");
      expect(await notices()).toHaveLength(0);
      await advance(2 * day);
      expect(subjects[1]).toMatch(/overdue/);
      expect(await notices()).toHaveLength(1);
      await admin.mutation(api.remoteReturns.advance, { ...keys, status: "shipped", tracking: "ABC" });
      await advance(7 * day);
      expect(subjects).toHaveLength(2);
      expect(await notices()).toHaveLength(2);
      await admin.mutation(api.remoteReturns.advance, { ...keys, status: "received" });
      await advance(7 * day);
      expect(await notices()).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });

  test("cancellation stops a scheduled reminder and blocks status changes", async () => {
    const { admin, t, request, keys, checklistId } = await remoteSetup();
    const id = await admin.mutation(api.remoteReturns.request, request);
    await admin.mutation(api.lifecycle.close, { checklistId, outcome: "cancelled" });
    await t.mutation(internal.remoteReturns.remind, { id, revision: 1 });
    expect((await t.run((ctx) => ctx.db.get(id)))?.remindedAt).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.get(keys.assignmentId)))?.returnRequestedAt).toBeUndefined();
    await expect(admin.mutation(api.remoteReturns.advance, { ...keys, status: "received" })).rejects.toThrow(/open offboarding/);
  });
});
