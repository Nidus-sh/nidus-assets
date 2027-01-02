import assert from "node:assert/strict";
import test from "node:test";
import {
  bookValueMinor,
  buildOpenApiSpec,
  computeAssetTco,
  computeBookValueMinor,
  computeMonthlyDepreciationMinor,
  matchOsLifecycle,
  matchSoftwareLicense,
  normalizeSoftwareName,
  summarizeEndpointPosture,
} from "@itam/shared";

test("matchOsLifecycle matches Windows builds, macOS versions/codenames, Linux distros, and custom overrides", () => {
  const win10 = matchOsLifecycle("Windows 10.0.19045", [], "2026-06-01");
  assert.equal(win10.product, "windows");
  assert.equal(win10.cycle, "10-22h2");
  assert.equal(win10.status, "eol");
  assert.ok((win10.daysRemaining ?? 0) < 0);

  const win11Soon = matchOsLifecycle("Windows 10.0.22631", [], "2026-08-01");
  assert.equal(win11Soon.cycle, "11-23h2");
  assert.equal(win11Soon.status, "approaching_eol");

  const win11Supported = matchOsLifecycle("Windows 11 24H2", [], "2026-06-01");
  assert.equal(win11Supported.cycle, "11-24h2");
  assert.equal(win11Supported.status, "supported");

  const macSequoia = matchOsLifecycle("macOS Sequoia 15.3", [], "2026-06-01");
  assert.equal(macSequoia.product, "macos");
  assert.equal(macSequoia.cycle, "15");
  assert.equal(macSequoia.status, "supported");

  const ubuntu20 = matchOsLifecycle("Ubuntu 20.04.6 LTS", [], "2026-06-01");
  assert.equal(ubuntu20.status, "eol");

  const overridden = matchOsLifecycle(
    "Ubuntu 20.04",
    [{ product: "ubuntu", cycle: "20.04", eolDay: "2030-05-31" }],
    "2026-06-01",
  );
  assert.equal(overridden.status, "supported");
  assert.equal(overridden.eolDay, "2030-05-31");

  assert.equal(matchOsLifecycle("", [], "2026-06-01").status, "unknown");
});

test("normalizeSoftwareName, matchSoftwareLicense, and summarizeEndpointPosture work deterministically", () => {
  assert.equal(normalizeSoftwareName("Adobe Acrobat Pro.app"), "adobe acrobat");
  const licenses = [
    { id: "l1", name: "Adobe Acrobat Enterprise" },
    { id: "l2", name: "JetBrains IntelliJ IDEA" },
  ];
  assert.equal(matchSoftwareLicense("Adobe Acrobat Pro 2024", licenses)?.id, "l1");
  assert.equal(matchSoftwareLicense("IntelliJ IDEA Ultimate", licenses)?.id, "l2");
  assert.equal(matchSoftwareLicense("Unknown Freeware Tool", licenses), null);

  const now = Date.UTC(2026, 6, 1);
  const summary = summarizeEndpointPosture(
    [
      { encryptionState: "encrypted", complianceState: "compliant", eolStatus: "supported", lastCheckInAt: now - 86_400_000 },
      { encryptionState: "not_encrypted", complianceState: "noncompliant", eolStatus: "eol", lastCheckInAt: now - 45 * 86_400_000 },
      { encryptionState: "unknown", complianceState: "in_grace_period", eolStatus: "approaching_eol", lastCheckInAt: null },
    ],
    now,
  );
  assert.deepEqual(summary, {
    total: 3,
    encrypted: 1,
    unencrypted: 1,
    compliant: 1,
    noncompliant: 1,
    eolCount: 1,
    approachingEolCount: 1,
    staleCheckinCount: 1,
  });
});

test("computeBookValueMinor matches straight-line parity and supports 150%/200% declining balance with salvage floor", () => {
  const purchase = Date.UTC(2025, 0, 1);
  const asOf = Date.UTC(2026, 6, 1);
  assert.equal(computeBookValueMinor(360_000, purchase, asOf, 36), bookValueMinor(360_000, purchase, asOf, 36));
  assert.equal(computeBookValueMinor(360_000, purchase, Date.UTC(2028, 6, 1), 36), 0);

  const after12m = Date.UTC(2026, 0, 1);
  const after36m = Date.UTC(2028, 0, 1);
  const sl = computeBookValueMinor(360_000, purchase, after12m, 36, { method: "straight_line", salvagePct: 10 })!;
  const db150 = computeBookValueMinor(360_000, purchase, after12m, 36, { method: "declining_balance", salvagePct: 10 })!;
  const ddb200 = computeBookValueMinor(360_000, purchase, after12m, 36, { method: "double_declining", salvagePct: 10 })!;

  assert.ok(ddb200 < db150);
  assert.ok(db150 < sl);
  assert.equal(computeBookValueMinor(360_000, purchase, after36m, 36, { method: "straight_line", salvagePct: 10 }), 36_000);
  assert.equal(computeBookValueMinor(360_000, purchase, after36m, 36, { method: "declining_balance", salvagePct: 10 }), 36_000);
  assert.equal(computeBookValueMinor(360_000, purchase, after36m, 36, { method: "double_declining", salvagePct: 10 }), 36_000);
});

test("computeMonthlyDepreciationMinor and computeAssetTco produce exact integer minor figures", () => {
  const purchase = Date.UTC(2026, 2, 1);
  assert.equal(computeMonthlyDepreciationMinor(360_000, purchase, "2026-02", 36), null);
  assert.deepEqual(computeMonthlyDepreciationMinor(360_000, purchase, "2026-03", 36), {
    openingBookValueMinor: 360_000,
    expenseMinor: 10_000,
    accumulatedMinor: 10_000,
    endingBookValueMinor: 350_000,
  });

  const tco = computeAssetTco({
    purchaseCostMinor: 200_000,
    repairMinor: 25_000,
    contractAllocatedMinor: 12_000,
    licenseMinor: 18_000,
    buyoutProceedsMinor: 50_000,
  });
  assert.equal(tco.grossTcoMinor, 255_000);
  assert.equal(tco.netTcoMinor, 205_000);
});

test("buildOpenApiSpec emits OpenAPI 3.1.0 with all write-parity routes and webhook events", () => {
  const spec = buildOpenApiSpec("https://acme.nidus.sh/");
  assert.equal(spec.openapi, "3.1.0");
  assert.equal(spec.servers[0]?.url, "https://acme.nidus.sh/api/v1");
  assert.ok(spec.paths["/assets/{assetTag}/assign"]?.post);
  assert.ok(spec.paths["/assets/{assetTag}/return"]?.post);
  assert.ok(spec.paths["/assets/{assetTag}/telemetry"]?.post);
  assert.ok(spec.paths["/stock/movements"]?.post);
  assert.ok(spec.paths["/vendors"]?.post);
  assert.ok(spec.paths["/shipments"]?.post);
  assert.ok(spec.paths["/repairs"]?.post);
  assert.ok(spec.paths["/contracts"]?.post);
  assert.ok(spec.paths["/licenses/{licenseId}/seats"]?.post);
  assert.ok(spec.paths["/purchase-orders"]?.post);
  assert.ok(spec["x-webhook-events"].includes("purchase_order.approved"));
  assert.ok(spec["x-webhook-events"].includes("shipment.created"));
});
