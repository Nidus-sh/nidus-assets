import { sha256Hex } from "@itam/shared";
import { describe, expect, test } from "vitest";
import { bootTwoCompanies } from "../test/kit";
import { api, internal } from "./_generated/api";

const hash = (value: string) => sha256Hex(new TextEncoder().encode(value));

async function bootCompany() {
  const ctx = await bootTwoCompanies();
  const tenantId = await ctx.t.run(async (dbCtx) => {
    const user = await dbCtx.db
      .query("users")
      .withIndex("by_better_auth_user_id", (q) => q.eq("betterAuthUserId", "ba-admin"))
      .unique();
    return user!.tenantId;
  });
  const location = await ctx.admin.mutation(api.locations.create, {
    name: "HQ Office",
    kind: "office",
  });
  const category = await ctx.admin.mutation(api.categories.create, {
    name: "Printers",
    kind: "asset",
  });
  return {
    ...ctx,
    tenantId,
    locationId: location.locationId,
    categoryId: category.categoryId,
  };
}

describe("network scanners (#157)", () => {
  test("admin registers a scanner (hash-only token), revokes it, and non-admins are blocked", async () => {
    const { t, admin, viewer, locationId } = await bootCompany();
    await expect(viewer.mutation(api.networkScanners.createScanner, { name: "HQ" })).rejects.toThrow();

    await expect(
      admin.mutation(api.networkScanners.createScanner, {
        name: "Bad subnet",
        subnets: ["not-a-cidr"],
      }),
    ).rejects.toThrow(/CIDR/i);

    const created = await admin.mutation(api.networkScanners.createScanner, {
      name: "HQ Office",
      locationId,
      subnets: ["10.0.10.0/24", "10.0.10.0/24", "192.168.1.0/24"],
    });
    expect(created.token.startsWith("nscan_")).toBe(true);

    const row = await t.run(async (ctx) => ctx.db.get(created.scannerId));
    expect(row).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain(created.token);
    expect(row?.subnets).toEqual(["10.0.10.0/24", "192.168.1.0/24"]);

    const settings = await admin.query(api.networkScanners.getSettings, {});
    expect(settings.enabled).toBe(true);
    expect(settings.scanners).toHaveLength(1);
    expect(settings.scanners[0]).toMatchObject({
      name: "HQ Office",
      locationId,
      subnets: ["10.0.10.0/24", "192.168.1.0/24"],
    });
    expect(JSON.stringify(settings)).not.toContain(created.token);

    const auth = await t.mutation(internal.networkScanners.authorizeScanner, {
      tokenHash: await hash(created.token),
    });
    expect(auth).toMatchObject({ ok: true, scannerName: "HQ Office" });

    await admin.mutation(api.networkScanners.revokeScanner, { scannerId: created.scannerId });
    const afterRevoke = await t.mutation(internal.networkScanners.authorizeScanner, {
      tokenHash: await hash(created.token),
    });
    expect(afterRevoke).toMatchObject({ ok: false, status: 401 });
  });

  test("ingests unmanaged devices into discovery queue, supports search, and creates asset with location + network fields", async () => {
    const { t, admin, tenantId, categoryId, locationId } = await bootCompany();
    const { scannerId, token } = await admin.mutation(api.networkScanners.createScanner, {
      name: "HQ Office",
      locationId,
      subnets: ["10.0.10.0/24"],
    });
    const auth = await t.mutation(internal.networkScanners.authorizeScanner, {
      tokenHash: await hash(token),
    });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;

    const report = await t.mutation(internal.networkScanners.ingestReport, {
      tenantId,
      scannerId,
      scannerName: auth.scannerName,
      locationName: auth.locationName ?? undefined,
      body: {
        scannerVersion: "1.0.0",
        complete: true,
        devices: [
          {
            name: "NPI-COPYROOM",
            ipAddress: "10.0.10.42",
            macAddress: "10:60:4b:aa:bb:cc",
            serial: "VNB3R99887",
            model: "LaserJet Pro M404dn",
            discoveryMethods: ["arp", "snmp", "mdns"],
            locationHint: "2nd Floor Copy Room",
            mdnsServices: ["_ipp._tcp", "_http._tcp"],
          },
          {
            // No manufacturer sent -> inferred from Ubiquiti OUI
            ipAddress: "10.0.10.2",
            macAddress: "74:83:c2:11:22:33",
            model: "USW-Pro-24-PoE",
            discoveryMethods: ["arp", "snmp"],
          },
          {
            // Malformed entry (no IP, MAC, serial, or externalId) -> skipped safely
            name: "Ghost",
          },
        ],
      },
    });
    expect(report.status).toBe(200);
    if (report.status !== 200 || !("stats" in report.body)) return;
    expect(report.body.stats).toMatchObject({
      seen: 2,
      upserted: 2,
      skipped: 1,
      flaggedAbsent: 0,
    });

    const queue = await admin.query(api.discovery.queue, { bucket: "new", source: "network" });
    expect(queue.candidates).toHaveLength(2);
    expect(queue.health.network).toMatchObject({
      enabled: true,
      configured: true,
      lastStatus: "succeeded",
    });

    const printer = queue.candidates.find((c) => c.ipAddress === "10.0.10.42");
    expect(printer).toMatchObject({
      source: "network",
      displayName: "NPI-COPYROOM",
      manufacturer: "HP", // OUI lookup fallback for 10:60:4B
      model: "LaserJet Pro M404dn",
      serialRaw: "VNB3R99887",
      ipAddress: "10.0.10.42",
      macAddress: "10:60:4B:AA:BB:CC",
      deviceType: "printer",
      discoveryMethods: ["arp", "snmp", "mdns"],
      scannerName: "HQ Office",
      locationHint: "2nd Floor Copy Room",
    });

    const sw = queue.candidates.find((c) => c.ipAddress === "10.0.10.2");
    expect(sw).toMatchObject({
      manufacturer: "Ubiquiti",
      deviceType: "switch",
    });

    // Search matches IP and MAC
    const byIp = await admin.query(api.discovery.queue, { bucket: "new", search: "10.0.10.42" });
    expect(byIp.candidates.map((c) => c.id)).toEqual([printer!.id]);
    const byMac = await admin.query(api.discovery.queue, { bucket: "new", search: "74:83:C2:11:22:33" });
    expect(byMac.candidates.map((c) => c.id)).toEqual([sw!.id]);

    // Approving creates an official asset with scanner's site location + network extraFields
    const approved = await admin.mutation(api.discovery.decide, {
      candidateId: printer!.id,
      decision: "approve_create",
      categoryId,
    });
    expect(approved.assetTag?.startsWith("NET-")).toBe(true);
    const asset = await t.run(async (ctx) => ctx.db.get(approved.assetId!));
    expect(asset?.locationId).toBe(locationId);
    expect(asset?.extraFields).toEqual([
      { label: "IP address", value: "10.0.10.42" },
      { label: "MAC address", value: "10:60:4B:AA:BB:CC" },
      { label: "Device type", value: "Printer" },
      { label: "Network location", value: "2nd Floor Copy Room" },
    ]);
  });

  test("multi-scanner absence isolation: one office scan never flags another office's devices absent", async () => {
    const { t, admin, tenantId } = await bootCompany();
    const hq = await admin.mutation(api.networkScanners.createScanner, { name: "HQ" });
    const branch = await admin.mutation(api.networkScanners.createScanner, { name: "Branch" });

    await t.mutation(internal.networkScanners.ingestReport, {
      tenantId,
      scannerId: hq.scannerId,
      scannerName: "HQ",
      body: {
        complete: true,
        devices: [
          { name: "HQ-PRINTER-1", ipAddress: "10.0.1.10", macAddress: "10:60:4B:00:00:01" },
          { name: "HQ-PRINTER-2", ipAddress: "10.0.1.11", macAddress: "10:60:4B:00:00:02" },
        ],
      },
    });

    await t.mutation(internal.networkScanners.ingestReport, {
      tenantId,
      scannerId: branch.scannerId,
      scannerName: "Branch",
      body: {
        complete: true,
        devices: [
          { name: "BRANCH-SW-1", ipAddress: "10.0.2.1", macAddress: "74:83:C2:00:00:01" },
        ],
      },
    });

    // HQ rescan no longer sees HQ-PRINTER-2 -> only HQ-PRINTER-2 becomes absent; Branch stays present
    const rescan = await t.mutation(internal.networkScanners.ingestReport, {
      tenantId,
      scannerId: hq.scannerId,
      scannerName: "HQ",
      body: {
        complete: true,
        devices: [
          { name: "HQ-PRINTER-1", ipAddress: "10.0.1.10", macAddress: "10:60:4B:00:00:01" },
        ],
      },
    });
    expect(rescan.status).toBe(200);
    if (rescan.status === 200 && "stats" in rescan.body) {
      expect(rescan.body.stats.flaggedAbsent).toBe(2); // 1 candidate + 1 sourceRecord
    }

    const absent = await admin.query(api.discovery.queue, { bucket: "absent", source: "network" });
    expect(absent.candidates.map((c) => c.displayName)).toEqual(["HQ-PRINTER-2"]);
  });

  test("auto-links network device when SNMP serial matches an existing asset uniquely", async () => {
    const { t, admin, tenantId, categoryId } = await bootCompany();
    const createdAsset = await admin.mutation(api.assets.create, {
      assetTag: "PRT-100",
      categoryId,
      name: "Lobby Printer",
      condition: "good",
      status: "in_stock",
      serials: [{ serialRaw: "SN-PRINTER-777", isPrimary: true }],
      customFields: [],
    });
    const hq = await admin.mutation(api.networkScanners.createScanner, { name: "HQ" });

    const res = await t.mutation(internal.networkScanners.ingestReport, {
      tenantId,
      scannerId: hq.scannerId,
      scannerName: "HQ",
      body: {
        complete: true,
        devices: [
          {
            name: "Brother-Lobby",
            ipAddress: "10.0.10.55",
            macAddress: "00:1B:A9:12:34:56",
            serial: "SN-PRINTER-777",
            model: "MFC-L8900CDW",
            discoveryMethods: ["arp", "snmp"],
          },
        ],
      },
    });
    expect(res.status).toBe(200);
    if (res.status === 200 && "stats" in res.body) {
      expect(res.body.stats.assetsLinked).toBe(1);
    }
    const updated = await t.run(async (ctx) => ctx.db.get(createdAsset.assetId));
    expect(updated?.make).toBe("Brother");
    expect(updated?.model).toBe("MFC-L8900CDW");
  });

  test("push-only network source rejects syncNow and is skipped by hourly syncAll; turning off rejects reports", async () => {
    const { t, admin, tenantId } = await bootCompany();
    const { scannerId, token } = await admin.mutation(api.networkScanners.createScanner, { name: "HQ" });

    await expect(admin.mutation(api.discovery.syncNow, { provider: "network" })).rejects.toThrow(/push/i);
    const syncAllResult = await t.mutation(internal.discovery.syncAll, {});
    expect(syncAllResult.scheduled).toBe(0);

    await admin.mutation(api.networkScanners.setEnabled, { enabled: false });
    const deniedAuth = await t.mutation(internal.networkScanners.authorizeScanner, {
      tokenHash: await hash(token),
    });
    expect(deniedAuth).toMatchObject({ ok: false, status: 403 });

    const deniedReport = await t.mutation(internal.networkScanners.ingestReport, {
      tenantId,
      scannerId,
      body: { devices: [] },
    });
    expect(deniedReport).toMatchObject({ status: 403 });
  });

  test("enforces Device management (datto) entitlement and per-scanner rate limit", async () => {
    const { t, admin, tenantId } = await bootCompany();
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("companyBilling", {
        tenantId,
        plan: "free",
        interval: "month",
        addons: [],
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    });

    await expect(admin.mutation(api.networkScanners.createScanner, { name: "Blocked" })).rejects.toThrow(
      /Device management|Business/i,
    );

    await t.run(async (ctx) => {
      const billing = await ctx.db
        .query("companyBilling")
        .withIndex("by_tenant", (q) => q.eq("tenantId", tenantId))
        .first();
      if (billing) await ctx.db.patch(billing._id, { plan: "business" });
    });

    const { token } = await admin.mutation(api.networkScanners.createScanner, { name: "RateTest" });
    const tokenHash = await hash(token);
    for (let i = 0; i < 30; i += 1) {
      expect(await t.mutation(internal.networkScanners.authorizeScanner, { tokenHash })).toMatchObject({ ok: true });
    }
    expect(await t.mutation(internal.networkScanners.authorizeScanner, { tokenHash })).toMatchObject({
      ok: false,
      status: 429,
    });
  });

  test("submitManualScan ingests devices without flagging others absent, propagates location, and enforces checks", async () => {
    const { t, admin, viewer, tenantId, locationId, categoryId } = await bootCompany();

    // Viewer lacks discovery.approve
    await expect(viewer.query(api.networkScanners.getManualScanAccess, {})).rejects.toThrow();
    await expect(
      viewer.mutation(api.networkScanners.submitManualScan, {
        devices: [{ ipAddress: "10.0.10.20", macAddress: "10:60:4B:AA:00:01" }],
      }),
    ).rejects.toThrow();

    // Before any scanner is configured, manual scan is still allowed when entitled
    const initialAccess = await admin.query(api.networkScanners.getManualScanAccess, {});
    expect(initialAccess).toMatchObject({
      allowed: true,
      entitled: true,
      explicitlyDisabled: false,
      scoped: false,
    });

    // Seed an existing device from a registered HQ scanner first
    const hq = await admin.mutation(api.networkScanners.createScanner, { name: "HQ" });
    await t.mutation(internal.networkScanners.ingestReport, {
      tenantId,
      scannerId: hq.scannerId,
      scannerName: "HQ",
      body: {
        complete: true,
        devices: [{ name: "HQ-CORE-SW", ipAddress: "10.0.1.1", macAddress: "74:83:C2:99:00:01" }],
      },
    });

    // Create an existing asset to verify auto-linking on serial match
    const existingAsset = await admin.mutation(api.assets.create, {
      assetTag: "AP-01",
      categoryId,
      name: "Lobby AP",
      condition: "good",
      status: "in_stock",
      serials: [{ serialRaw: "SN-MANUAL-AP", isPrimary: true }],
      customFields: [],
    });

    // Submit a manual scan from a desktop laptop — must NOT flag HQ-CORE-SW absent
    const res = await admin.mutation(api.networkScanners.submitManualScan, {
      locationId,
      scannerLabel: "MacBook Pro (Manual)",
      scannerVersion: "2.0.4",
      platform: "desktop",
      devices: [
        {
          name: "Branch-Printer",
          ipAddress: "192.168.50.10",
          macAddress: "10:60:4B:BB:00:02",
          model: "LaserJet Pro M404dn",
          discoveryMethods: ["arp", "mdns"],
        },
        {
          name: "U6-Pro-Lobby",
          ipAddress: "192.168.50.11",
          macAddress: "74:83:C2:BB:00:03",
          serial: "SN-MANUAL-AP",
          model: "U6-Pro",
          discoveryMethods: ["arp", "snmp"],
        },
      ],
    });
    expect(res).toMatchObject({
      ok: true,
      scanner: "MacBook Pro (Manual)",
      stats: {
        seen: 2,
        upserted: 2,
        flaggedAbsent: 0,
        assetsLinked: 1,
        skipped: 0,
      },
    });

    // Existing HQ scanner device is still present (not absent)
    const absent = await admin.query(api.discovery.queue, { bucket: "absent", source: "network" });
    expect(absent.candidates).toHaveLength(0);

    // Linked asset received blank make/model fill
    const linked = await t.run(async (ctx) => ctx.db.get(existingAsset.assetId));
    expect(linked?.make).toBe("Ubiquiti");
    expect(linked?.model).toBe("U6-Pro");

    // Approving the manually scanned printer applies the scan's chosen locationId
    const queue = await admin.query(api.discovery.queue, { bucket: "new", source: "network" });
    const printer = queue.candidates.find((c) => c.ipAddress === "192.168.50.10");
    expect(printer).toMatchObject({
      scannerName: "MacBook Pro (Manual)",
      locationHint: "/hq-office",
    });
    const approved = await admin.mutation(api.discovery.decide, {
      candidateId: printer!.id,
      decision: "approve_create",
      categoryId,
    });
    const created = await t.run(async (ctx) => ctx.db.get(approved.assetId!));
    expect(created?.locationId).toBe(locationId);

    // Rejects >200 devices per batch
    const oversized = Array.from({ length: 201 }, (_, i) => ({
      ipAddress: `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`,
    }));
    await expect(admin.mutation(api.networkScanners.submitManualScan, { devices: oversized })).rejects.toThrow(/200/);

    // Explicit admin off-switch blocks manual scans
    await admin.mutation(api.networkScanners.setEnabled, { enabled: false });
    expect(await admin.query(api.networkScanners.getManualScanAccess, {})).toMatchObject({
      allowed: false,
      explicitlyDisabled: true,
    });
    await expect(
      admin.mutation(api.networkScanners.submitManualScan, {
        devices: [{ ipAddress: "192.168.50.99" }],
      }),
    ).rejects.toThrow(/turned off/i);
  });
});
