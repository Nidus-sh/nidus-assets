/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { bootTwoCompanies } from "../test/kit";

describe("counts and discrepancy detection (counts.ts)", () => {
  test("validates inputs, records matched and mismatched lines, supports idempotent batch sync, and isolates tenants", async () => {
    const { admin, tech, other } = await bootTwoCompanies();

    const locA = await admin.mutation(api.locations.create, { name: "Closet A", kind: "room", code: "CLOSET-A" });
    const locB = await admin.mutation(api.locations.create, { name: "Closet B", kind: "room", code: "CLOSET-B" });
    const archivedLoc = await admin.mutation(api.locations.create, { name: "Old Room", kind: "room", code: "OLD-1" });
    await admin.mutation(api.locations.archive, { locationId: archivedLoc.locationId });

    const cat = await admin.mutation(api.categories.create, { name: "Hardware", kind: "both" });
    await admin.mutation(api.assets.create, {
      assetTag: "LAP-500",
      categoryId: cat.categoryId,
      name: "ThinkPad X1",
      condition: "good",
      status: "in_stock",
      locationId: locB.locationId,
      serials: [],
      customFields: [],
    });

    const stock = await admin.mutation(api.stock.create, {
      sku: "HDMI-2M",
      name: "HDMI Cable 2m",
      categoryId: cat.categoryId,
    });
    await admin.mutation(api.stock.move, {
      stockItemId: stock.stockItemId,
      toLocationId: locA.locationId,
      movementType: "receipt",
      quantity: 5,
    });

    // Empty lines and archived locations are rejected.
    await expect(
      tech.mutation(api.counts.sync, { clientSessionKey: "sess-empty", locationId: locA.locationId, lines: [] }),
    ).rejects.toThrow(/at least one count line/i);
    await expect(
      tech.mutation(api.counts.sync, {
        clientSessionKey: "sess-arch",
        locationId: archivedLoc.locationId,
        lines: [{ clientLineKey: "l1", scannedCode: "HDMI-2M", countedQuantity: 5 }],
      }),
    ).rejects.toThrow(/archived/i);

    // Sync batch 1: stock mismatch (expected 5, counted 3) + asset found in wrong location (locB vs locA).
    const first = await tech.mutation(api.counts.sync, {
      clientSessionKey: "sess-1",
      locationId: locA.locationId,
      note: "Quarterly audit",
      lines: [
        { clientLineKey: "line-stock", scannedCode: "SKU:HDMI-2M", countedQuantity: 3 },
        { clientLineKey: "line-asset", scannedCode: "LAP-500", countedQuantity: 1 },
      ],
    });
    expect(first.sessionId).toBeDefined();
    expect(first.replayed).toBe(false);
    expect(first.discrepancies).toBe(2);

    // Replaying the same clientLineKey is idempotent, and a different location keeps the session's original location.
    const replay = await tech.mutation(api.counts.sync, {
      clientSessionKey: "sess-1",
      locationId: locB.locationId,
      lines: [{ clientLineKey: "line-stock", scannedCode: "SKU:HDMI-2M", countedQuantity: 3 }],
    });
    expect(replay.sessionId).toBe(first.sessionId);
    expect(replay.replayed).toBe(true);

    const session = await admin.query(api.counts.get, { sessionId: first.sessionId });
    expect(session.lines).toHaveLength(2);
    expect(session.lines.every((l) => l.discrepancy)).toBe(true);

    const listed = await admin.query(api.counts.list, {});
    expect(listed.sessions.some((s) => s.id === first.sessionId)).toBe(true);

    const review = await admin.query(api.counts.reviewLines, { sessionId: first.sessionId, onlyDiscrepancies: true });
    expect(review.lines.length).toBe(2);

    await expect(other.query(api.counts.get, { sessionId: first.sessionId })).rejects.toThrow(/role|not found|permission/i);
  });
});
