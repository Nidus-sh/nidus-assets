/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api } from "./_generated/api";

describe("hardware catalog, request-to-PO conversion, and PO approval thresholds", () => {
  test("staff browses catalog, requests item, IT converts approved request to PO, and PO threshold enforces approval", async () => {
    const { admin, tech, viewer, other } = await bootTwoCompanies(["invoices"]);
    const locId = (await admin.mutation(api.locations.create, { name: "HQ", kind: "office" })).locationId;
    const catId = (await admin.mutation(api.categories.create, { name: "Laptops", kind: "asset" })).categoryId;

    // Viewer cannot add catalog items
    await expect(
      viewer.mutation(api.catalogItems.save, {
        name: "Unauthorized Laptop",
        kind: "new_hardware",
      }),
    ).rejects.toThrow();

    // Admin adds a curated catalog item
    const { itemId } = await admin.mutation(api.catalogItems.save, {
      name: "Engineering MacBook Pro 16",
      kind: "new_hardware",
      categoryId: catId,
      specs: "M4 Pro · 36GB · 1TB",
      vendor: "Apple",
      estimatedCostMinor: 320_000,
      currency: "USD",
      departmentTag: "Engineering",
    });

    // Other tenant does not see it
    const otherCatalog = await other.query(api.catalogItems.list, {});
    expect(otherCatalog.items).toHaveLength(0);

    // Staff viewer sees it in myEquipment and submits a request tied to catalogItemId
    const myEquip = await viewer.query(api.selfService.myEquipment, {});
    expect(myEquip.catalogItems.some((c) => c.id === itemId)).toBe(true);

    const { requestId } = await viewer.mutation(api.selfService.submitRequest, {
      kind: "new_hardware",
      title: "Engineering MacBook Pro 16",
      catalogItemId: itemId,
    });

    // Admin approves the hardware request
    await admin.mutation(api.selfService.decideRequest, { requestId, decision: "approve" });

    // Configure PO approval threshold at $2,000 (200,000 minor)
    await admin.mutation(api.fiscal.setPoApprovalThreshold, { thresholdMinor: 200_000 });
    const policy = await admin.query(api.fiscal.policy, {});
    expect(policy.poApprovalThresholdMinor).toBe(200_000);

    // Converting approved $3,200 request creates a PO in pending_approval
    const converted = await admin.mutation(api.purchaseOrders.createFromRequest, {
      requestId,
      number: "PO-REQ-01",
      vendor: "Apple",
      expectedDay: "2027-03-01",
      costCenter: "ENG",
      currency: "USD",
      quantity: 1,
      unitCostMinor: 320_000,
    });
    expect(converted.status).toBe("pending_approval");

    // Duplicate conversion is rejected
    await expect(
      admin.mutation(api.purchaseOrders.createFromRequest, {
        requestId,
        number: "PO-REQ-02",
        vendor: "Apple",
        expectedDay: "2027-03-01",
        costCenter: "ENG",
        currency: "USD",
        quantity: 1,
        unitCostMinor: 320_000,
      }),
    ).rejects.toThrow(/already has a linked/i);

    // Receiving is blocked while PO is pending_approval
    await expect(
      admin.mutation(api.purchaseOrders.receive, {
        orderId: converted.orderId,
        revision: 1,
        locationId: locId,
        lines: [{ quantity: 1, serials: ["SN-MBP-001"] }],
      }),
    ).rejects.toThrow(/approve this purchase order/i);

    // Waiting queue surfaces the pending PO
    const waiting = await admin.query(api.approvals.waiting, {});
    expect(waiting.purchaseOrderCount).toBe(1);
    const queue = await admin.query(api.approvals.queue, { status: "submitted" });
    expect(queue.purchaseOrders?.some((p) => p.id === converted.orderId)).toBe(true);

    // Tech (without admin.access or reports.read) cannot approve the PO
    await expect(
      tech.mutation(api.purchaseOrders.approve, { orderId: converted.orderId, revision: 1 }),
    ).rejects.toThrow();

    // Admin approves PO -> moves to ordered and can now be received
    await admin.mutation(api.purchaseOrders.approve, {
      orderId: converted.orderId,
      revision: 1,
      note: "Budget confirmed.",
    });
    const orderAfter = await admin.query(api.purchaseOrders.get, { orderId: converted.orderId });
    expect(orderAfter.status).toBe("ordered");

    // Below-threshold PO skips approval and starts directly as ordered
    const smallPoId = await admin.mutation(api.purchaseOrders.create, {
      number: "PO-SMALL-01",
      vendor: "Anker",
      expectedDay: "2027-03-01",
      costCenter: "IT",
      currency: "USD",
      lines: [{ categoryId: catId, model: "USB-C Dock", quantity: 1, unitCostMinor: 15_000 }],
    });
    const smallPo = await admin.query(api.purchaseOrders.get, { orderId: smallPoId });
    expect(smallPo.status).toBe("ordered");

    // Rejecting a pending PO cancels it with note
    const rejectPoId = await admin.mutation(api.purchaseOrders.create, {
      number: "PO-BIG-02",
      vendor: "Dell",
      expectedDay: "2027-03-01",
      costCenter: "IT",
      currency: "USD",
      lines: [{ categoryId: catId, model: "Workstation", quantity: 1, unitCostMinor: 400_000 }],
    });
    await admin.mutation(api.purchaseOrders.reject, {
      orderId: rejectPoId,
      revision: 1,
      note: "Defer until Q2.",
    });
    const rejectedPo = await admin.query(api.purchaseOrders.get, { orderId: rejectPoId });
    expect(rejectedPo.status).toBe("cancelled");
  });
});
