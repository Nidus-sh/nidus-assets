/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api, internal } from "./_generated/api";
import { deleteAssetCascade } from "./lib/assetDelete";

describe("Wave 3A: Endpoint security posture, SAM, and OS EOL", () => {
  test("records telemetry, detects OS EOL, reconciles installed software against licenses, alerts, and cascades delete", async () => {
    const { t, admin, viewer, other } = await bootTwoCompanies(["licenses"]);
    const laptopA = await makeAsset(admin, "POSTURE-1");
    const laptopB = await makeAsset(admin, "POSTURE-2");

    // Viewer cannot record telemetry or add software
    await expect(
      viewer.mutation(api.endpointPosture.recordTelemetry, {
        assetId: laptopA,
        encryptionState: "encrypted",
      }),
    ).rejects.toThrow();

    // Record risky EOL + unencrypted posture on laptopA, healthy on laptopB
    await admin.mutation(api.endpointPosture.recordTelemetry, {
      assetId: laptopA,
      encryptionState: "not_encrypted",
      complianceState: "noncompliant",
      osName: "Windows 10 22H2",
      cpuModel: "Intel i7",
      ramGb: 16,
      storageTotalGb: 512,
      storageFreeGb: 120,
      batteryHealthPct: 78,
      ipAddress: "10.0.1.50",
    });
    await admin.mutation(api.endpointPosture.recordTelemetry, {
      assetId: laptopB,
      encryptionState: "encrypted",
      complianceState: "compliant",
      osName: "macOS 15",
      ramGb: 32,
      batteryHealthPct: 98,
    });

    // Create a 1-seat Adobe Acrobat license, install Adobe Acrobat on BOTH laptops (over-subscribed!) + 1 unlicensed app
    await admin.mutation(api.licenses.create, {
      name: "Adobe Acrobat Pro",
      kind: "subscription",
      seats: 1,
      autoRenews: true,
    });

    const sw1 = await admin.mutation(api.endpointPosture.addInstalledSoftware, {
      assetId: laptopA,
      name: "Adobe Acrobat Pro 2024",
      version: "24.1",
      publisher: "Adobe",
    });
    expect(sw1.matchedLicenseId).toBeTruthy();

    await admin.mutation(api.endpointPosture.addInstalledSoftware, {
      assetId: laptopB,
      name: "Adobe Acrobat Pro",
      version: "24.2",
      publisher: "Adobe",
    });
    await admin.mutation(api.endpointPosture.addInstalledSoftware, {
      assetId: laptopA,
      name: "Shadow Zip Utility",
      version: "1.0",
    });

    // Overview ranks risky endpoint first & surfaces over-subscribed + unlicensed software
    const overview = await admin.query(api.endpointPosture.overview, {});
    expect(overview.summary.total).toBe(2);
    expect(overview.summary.encrypted).toBe(1);
    expect(overview.summary.unencrypted).toBe(1);
    expect(overview.summary.noncompliant).toBe(1);
    expect(overview.summary.eolCount).toBe(1);
    expect(overview.endpoints[0]!.assetTag).toBe("POSTURE-1");
    expect(overview.endpoints[0]!.eolStatus).toBe("eol");

    const adobeRow = overview.softwareSam.find((r) => r.name.includes("Adobe Acrobat"));
    expect(adobeRow).toMatchObject({ installCount: 2, licenseSeats: 1, overSubscribed: true, unlicensed: false });
    const shadowRow = overview.softwareSam.find((r) => r.name.includes("Shadow Zip"));
    expect(shadowRow).toMatchObject({ installCount: 1, unlicensed: true, overSubscribed: false });

    // Other tenant cannot read asset posture
    expect(await other.query(api.endpointPosture.forAsset, { assetId: laptopA })).toBeNull();

    // os_eol_approaching alert fires during alert evaluation
    const tenantId = await t.run(async (ctx) => (await ctx.db.get(laptopA))!.tenantId);
    await t.mutation(internal.alerts.evaluateCompany, { tenantId, now: Date.now() });
    const inbox = await admin.query(api.notifications.listMine, {});
    expect(inbox.notifications.some((n) => n.title.includes("end-of-life OS") && n.href === "/reports/posture")).toBe(true);

    // Removing installed software works
    await admin.mutation(api.endpointPosture.removeInstalledSoftware, { id: sw1.id });
    const detailAfterRemove = await admin.query(api.endpointPosture.forAsset, { assetId: laptopA });
    expect(detailAfterRemove?.installedSoftware).toHaveLength(1);

    // Hard-delete cascade cleans up laptopA's telemetry & installed software rows
    await t.run(async (ctx) => {
      const doc = await ctx.db.get(laptopA);
      if (doc) await deleteAssetCascade(ctx, doc, Date.now());
    });
    const leftover = await t.run(async (ctx) => ({
      tel: (await ctx.db.query("assetTelemetry").withIndex("by_asset", (q) => q.eq("assetId", laptopA)).collect()).length,
      sw: (await ctx.db.query("assetInstalledSoftware").withIndex("by_asset", (q) => q.eq("assetId", laptopA)).collect()).length,
    }));
    expect(leftover).toEqual({ tel: 0, sw: 0 });
  });
});
