/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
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
const ADMIN_GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VIEWER_GROUP = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ADMIN_OID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const STAFF_OID = "12121212-1212-4212-8212-121212121212";
const OTHER_STAFF_OID = "34343434-3434-4343-8343-343434343434";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ITAM_FRESHDESK_DRY_RUN;
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
});

async function boot() {
  process.env.MICROSOFT_TENANT_ID = TENANT_A;
  process.env.ITAM_BOOTSTRAP_ADMIN_GROUP_ID = ADMIN_GROUP;
  process.env.ITAM_SIGNUP_ENABLED = "true";
  delete process.env.ITAM_FRESHDESK_DRY_RUN;
  delete process.env.ITAM_LOCAL_DEV_BYPASS;
  const t = convexTest(schema, modules);
  await t.mutation(api.authz.ensureSystemRoles, {});
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-admin",
    entraObjectId: ADMIN_OID,
    entraTenantId: TENANT_A,
    displayName: "Ada Admin",
    email: "ada@example.com",
    groupIds: [ADMIN_GROUP],
    source: "graph",
  });
  const admin = t.withIdentity({ subject: "ba-admin" });
  await admin.mutation(api.authz.upsertGroupMapping, {
    entraGroupObjectId: VIEWER_GROUP,
    displayLabel: "Staff",
    roleKey: "viewer",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-staff",
    entraObjectId: STAFF_OID,
    entraTenantId: TENANT_A,
    displayName: "Sam Staff",
    email: "sam@example.com",
    groupIds: [VIEWER_GROUP],
    source: "graph",
  });
  await t.mutation(internal.authz.applyDirectorySync, {
    betterAuthUserId: "ba-other",
    entraObjectId: OTHER_STAFF_OID,
    entraTenantId: TENANT_A,
    displayName: "Pat Peer",
    email: "pat@example.com",
    groupIds: [VIEWER_GROUP],
    source: "graph",
  });
  const staffUserId = await t.run(async (ctx) => {
    const row = await ctx.db
      .query("users")
      .withIndex("by_better_auth_user_id", (q) => q.eq("betterAuthUserId", "ba-staff"))
      .unique();
    return row!._id;
  });
  return {
    t,
    admin,
    staff: t.withIdentity({ subject: "ba-staff" }),
    otherStaff: t.withIdentity({ subject: "ba-other" }),
    staffUserId,
  };
}

describe("staff self-service portal (#144)", () => {
  test("lists only the signed-in person's held assets, issued stock, loaners, and pending handoffs", async () => {
    const { t, admin, staff, otherStaff, staffUserId } = await boot();
    const cat = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    const stockCat = await admin.mutation(api.categories.create, { name: "Cables", kind: "stock" });
    const office = await admin.mutation(api.locations.create, { name: "HQ", kind: "office" });

    // Enable loaners module for this company.
    await admin.mutation(api.companyModules.save, {
      enabled: ["inventory", "invoices", "discovery", "support", "receipts", "reports", "exports", "imports", "loaners"],
      distanceUnit: "mi",
      entriesNeedProject: false,
      laborRateMinor: null,
      laborCurrency: null,
    });

    const laptop = await admin.mutation(api.assets.create, {
      assetTag: "LT-SAM-1",
      categoryId: cat.categoryId,
      name: "ThinkPad T14",
      make: "Lenovo",
      model: "T14",
      condition: "good",
      status: "in_stock",
      locationId: office.locationId,
      serials: [{ serialRaw: "SN-SAM-1", isPrimary: true }],
      customFields: [],
    });
    const loanerDevice = await admin.mutation(api.assets.create, {
      assetTag: "LN-POOL-1",
      categoryId: cat.categoryId,
      name: "Loaner Latitude",
      condition: "good",
      status: "in_stock",
      locationId: office.locationId,
      serials: [{ serialRaw: "SN-LOAN-1", isPrimary: true }],
      customFields: [],
    });

    // Assign laptop to Sam (creates a pending acknowledgment handoff).
    await admin.mutation(api.custody.assign, {
      assetId: laptop.assetId,
      assigneeId: staffUserId,
    });

    // Issue stock to Sam.
    const cable = await admin.mutation(api.stock.create, {
      sku: "USB-C-2M",
      name: "USB-C Cable 2m",
      categoryId: stockCat.categoryId,
    });
    await admin.mutation(api.stock.move, {
      stockItemId: cable.stockItemId,
      movementType: "receipt",
      quantity: 10,
      toLocationId: office.locationId,
    });
    await admin.mutation(api.stock.move, {
      stockItemId: cable.stockItemId,
      movementType: "issue",
      quantity: 2,
      fromLocationId: office.locationId,
      recipientUserId: staffUserId,
      reason: "Desk setup",
    });

    // Add loaner device to pool and check it out to Sam.
    await admin.mutation(api.loaners.addToPool, { assetId: loanerDevice.assetId });
    const now = Date.now();
    await admin.mutation(api.loaners.checkOut, {
      assetId: loanerDevice.assetId,
      userId: staffUserId,
      endAt: now + 3 * 86_400_000,
    });

    const mine = await staff.query(api.selfService.myEquipment, {});
    expect(mine.assets).toHaveLength(1);
    expect(mine.assets[0]).toMatchObject({
      assetTag: "LT-SAM-1",
      name: "ThinkPad T14",
      serialRaw: "SN-SAM-1",
      handoffComplete: false,
    });
    expect(mine.stock).toHaveLength(1);
    expect(mine.stock[0]).toMatchObject({ sku: "USB-C-2M", quantity: 2, reason: "Desk setup" });
    expect(mine.loaners).toHaveLength(1);
    expect(mine.loaners[0]).toMatchObject({ assetTag: "LN-POOL-1", status: "checked_out" });
    expect(mine.handoffs.acknowledgments).toHaveLength(1);

    // Another staff member sees none of Sam's holdings.
    const others = await otherStaff.query(api.selfService.myEquipment, {});
    expect(others.assets).toHaveLength(0);
    expect(others.stock).toHaveLength(0);
    expect(others.loaners).toHaveLength(0);
    expect(others.handoffs.acknowledgments).toHaveLength(0);

    // Sam accepts the handoff directly, and myEquipment reflects it.
    await staff.mutation(api.custody.signAcknowledgment, {
      acknowledgmentId: mine.handoffs.acknowledgments[0]!.acknowledgmentId,
      signerName: "Sam Staff",
    });
    const afterSign = await staff.query(api.selfService.myEquipment, {});
    expect(afterSign.handoffs.acknowledgments).toHaveLength(0);
    expect(afterSign.assets[0]?.handoffComplete).toBe(true);
    expect(t).toBeTruthy();
  });

  test("hardware requests land in Approvals for IT even when timesheet approvals module is off", async () => {
    const { t, admin, staff, otherStaff, staffUserId } = await boot();
    const cat = await admin.mutation(api.categories.create, { name: "Monitors", kind: "asset" });
    const laptop = await admin.mutation(api.assets.create, {
      assetTag: "LT-SAM-2",
      categoryId: cat.categoryId,
      name: "Latitude 5450",
      condition: "good",
      status: "in_stock",
      serials: [{ serialRaw: "SN-SAM-2", isPrimary: true }],
      customFields: [],
    });
    await admin.mutation(api.custody.assign, { assetId: laptop.assetId, assigneeId: staffUserId });

    // Other staff cannot request a replacement for Sam's asset.
    await expect(
      otherStaff.mutation(api.selfService.submitRequest, {
        kind: "replacement",
        title: "Replace laptop",
        assetId: laptop.assetId,
      }),
    ).rejects.toThrow(/currently hold/);

    // Sam requests a new monitor and a replacement for his own laptop.
    const monitorReq = await staff.mutation(api.selfService.submitRequest, {
      kind: "new_hardware",
      title: "27-inch USB-C monitor",
      categoryId: cat.categoryId,
      urgency: "soon",
      details: "Needed for home office",
    });
    const cancelReq = await staff.mutation(api.selfService.submitRequest, {
      kind: "accessory",
      title: "Bluetooth mouse",
    });

    // Viewer cannot read Approvals queue or decide requests.
    await expect(staff.query(api.approvals.queue, {})).rejects.toThrow();
    await expect(
      staff.mutation(api.selfService.decideRequest, { requestId: monitorReq.requestId, decision: "approve" }),
    ).rejects.toThrow();

    // IT (admin) sees both pending hardware requests in Approvals, even though mileage/time approvals are OFF.
    const waiting = await admin.query(api.approvals.waiting, {});
    expect(waiting.hardwareCount).toBe(2);
    expect(waiting.count).toBe(2);
    const queue = await admin.query(api.approvals.queue, { status: "submitted" });
    expect(queue.canApproveHardware).toBe(true);
    expect(queue.hardwareRequests).toHaveLength(2);

    // Sam cancels his accessory request.
    await staff.mutation(api.selfService.cancelRequest, { requestId: cancelReq.requestId });
    expect((await admin.query(api.approvals.waiting, {})).hardwareCount).toBe(1);

    // Reject requires a reason; approve moves to approved queue; fulfill completes it.
    await expect(
      admin.mutation(api.selfService.decideRequest, { requestId: monitorReq.requestId, decision: "reject" }),
    ).rejects.toThrow(/reason/i);

    await admin.mutation(api.selfService.decideRequest, {
      requestId: monitorReq.requestId,
      decision: "approve",
      note: "Ordered from SHI",
    });
    const approvedQueue = await admin.query(api.approvals.queue, { status: "approved" });
    expect(approvedQueue.hardwareRequests).toHaveLength(1);
    expect(approvedQueue.hardwareRequests![0]!.status).toBe("approved");

    await admin.mutation(api.selfService.decideRequest, {
      requestId: monitorReq.requestId,
      decision: "fulfill",
    });
    const myAfter = await staff.query(api.selfService.myEquipment, {});
    const fulfilled = myAfter.requests.find((r) => r.id === monitorReq.requestId)!;
    expect(fulfilled.status).toBe("fulfilled");
    expect(fulfilled.decisionNote).toBe("Ordered from SHI");

    // Notifications were sent to IT and back to Sam.
    const notifications = await t.run(async (ctx) => ctx.db.query("notifications").collect());
    expect(notifications.some((n) => n.ruleKey === "equipment_request" && n.href === "/approvals")).toBe(true);
    expect(notifications.some((n) => n.ruleKey === "equipment_request" && n.href === "/my-equipment")).toBe(true);
  });

  test("problem reporting opens a repair or Freshdesk ticket and enforces asset custody", async () => {
    const { t, admin, staff, otherStaff, staffUserId } = await boot();
    const cat = await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" });
    const laptop = await admin.mutation(api.assets.create, {
      assetTag: "LT-PROB-1",
      categoryId: cat.categoryId,
      name: "Dell Latitude 7450",
      condition: "good",
      status: "in_stock",
      serials: [{ serialRaw: "SN-PROB-1", isPrimary: true }],
      customFields: [],
    });
    await admin.mutation(api.custody.assign, { assetId: laptop.assetId, assigneeId: staffUserId });

    // Someone who does not hold the asset cannot report a problem on it.
    await expect(
      otherStaff.action(api.selfService.reportProblem, {
        assetId: laptop.assetId,
        channel: "repair",
        summary: "Screen flickers",
      }),
    ).rejects.toThrow(/currently hold/);

    // Repair channel opens a maintenance record without changing held custody status.
    const repairOutcome = await staff.action(api.selfService.reportProblem, {
      assetId: laptop.assetId,
      channel: "repair",
      summary: "Trackpad stuck",
      details: "Stopped clicking this morning",
    });
    expect(repairOutcome.ok).toBe(true);
    expect(repairOutcome.channel).toBe("repair");
    expect(repairOutcome.repairId).toBeTruthy();

    const myAfterRepair = await staff.query(api.selfService.myEquipment, {});
    expect(myAfterRepair.assets[0]?.openRepairCount).toBe(1);

    // Configure Freshdesk and test Freshdesk ticket creation + auto-link.
    await admin.mutation(api.support.updateSettings, {
      enabled: true,
      domain: "acme.freshdesk.com",
      assetTagField: "cf_asset_tag",
      apiKey: "fd-test-api-key-1234",
      webhookSecret: "fd-webhook-secret-1234",
    });

    const sentBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        sentBodies.push(JSON.parse(String(init?.body)));
        return new Response(
          JSON.stringify({
            id: 4242,
            subject: "[LT-PROB-1] Charger sparks",
            status: 2,
            created_at: new Date().toISOString(),
            custom_fields: { cf_asset_tag: "LT-PROB-1" },
          }),
          { status: 201 },
        );
      }),
    );

    const ticketOutcome = await staff.action(api.selfService.reportProblem, {
      assetId: laptop.assetId,
      channel: "freshdesk",
      summary: "Charger sparks",
      details: "Need a replacement power brick",
    });
    expect(ticketOutcome.ok).toBe(true);
    expect(ticketOutcome.channel).toBe("freshdesk");
    expect(ticketOutcome.ticketNumber).toBe("4242");
    expect(sentBodies[0]?.email).toBe("sam@example.com");
    expect((sentBodies[0]?.custom_fields as Record<string, unknown>)?.cf_asset_tag).toBe("LT-PROB-1");

    const links = await t.run(async (ctx) => ctx.db.query("ticketAssetLinks").collect());
    expect(links.some((l) => l.assetId === laptop.assetId)).toBe(true);
  });
});
