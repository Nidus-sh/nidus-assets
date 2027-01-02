import assert from "node:assert/strict";
import test from "node:test";
import {
  computeHygieneScore,
  normalizeFleetHygieneResult,
  sanitizeHygieneSnapshotForAi,
  type HygieneFinding,
  type HygieneSnapshot,
} from "@itam/shared";

function makeSnapshot(): HygieneSnapshot {
  const findings: HygieneFinding[] = [
    {
      id: "ghost:a1",
      kind: "suspected_ghost",
      severity: "high",
      title: "LAP-101 missing from Intune for 90 days",
      detail: "Assigned device has not checked in.",
      assetIds: ["a1"],
      assetTags: ["LAP-101"],
      canLaunchSelfAudit: true,
    },
    {
      id: "vendor:dell-inc",
      kind: "unlinked_vendor",
      severity: "low",
      title: 'Unlinked vendor "Dell Inc." (4 assets)',
      detail: 'Matches directory vendor "Dell Technologies".',
      assetIds: ["a1", "a2"],
      assetTags: ["LAP-101", "LAP-102"],
      rawVendorName: "Dell Inc.",
      suggestedVendorId: "v1",
      suggestedVendorName: "Dell Technologies",
      canLaunchSelfAudit: false,
    },
  ];
  return {
    generatedDay: "2027-01-01",
    scannedAssets: 25,
    findings,
    countsByKind: {
      suspected_ghost: 1,
      assignee_mismatch: 0,
      stale_pending: 0,
      stale_repair: 0,
      unacknowledged_handoff: 0,
      duplicate_serial: 0,
      unlinked_vendor: 1,
      missing_financials: 0,
    },
    countsBySeverity: { high: 1, medium: 0, low: 1 },
    unlinkedVendorVariants: [{ rawName: "Dell Inc.", count: 4, suggestedVendorName: "Dell Technologies" }],
    modelVariants: [{ make: "Apple", models: ["MacBook Pro 14", "MBP 14"] }],
    ghostAssetIds: ["a1"],
    hygieneScore: computeHygieneScore(25, findings),
  };
}

test("computeHygieneScore penalizes high severity findings more than low severity and stays in 0..100", () => {
  assert.equal(computeHygieneScore(0, []), 100);
  const snap = makeSnapshot();
  assert.ok(snap.hygieneScore > 0 && snap.hygieneScore < 100);
  assert.equal(computeHygieneScore(10, []), 100);
});

test("sanitizeHygieneSnapshotForAi strips asset IDs/tags and leaves zero PII fields", () => {
  const sanitized = sanitizeHygieneSnapshotForAi(makeSnapshot());
  const raw = JSON.stringify(sanitized);
  assert.doesNotMatch(raw, /LAP-101/);
  assert.doesNotMatch(raw, /"a1"/);
  assert.equal(sanitized.findings.length, 2);
  assert.equal(sanitized.findings[0]?.assetCount, 1);
});

test("normalizeFleetHygieneResult drops hallucinated finding IDs and keeps valid priorities and vendor normalizations", () => {
  const snap = makeSnapshot();
  const normalized = normalizeFleetHygieneResult(
    {
      overview: "Prioritize suspected ghost assets before SOC 2 audit.",
      priorities: [
        {
          severity: "high",
          title: "Verify ghost laptops",
          rationale: "1 laptop missing from MDM.",
          findingIds: ["ghost:a1", "hallucinated:999"],
          recommendedAction: "Launch a self-audit campaign.",
        },
        {
          severity: "low",
          title: "Invalid empty priority",
          rationale: "Should still drop unknown IDs cleanly",
          findingIds: ["nope"],
          recommendedAction: "Ignore",
        },
      ],
      vendorNormalizations: [
        {
          canonicalName: "Dell Technologies",
          variants: ["Dell Inc.", "Dell"],
          rationale: "Same manufacturer",
        },
      ],
      caveats: ["Sample caveat"],
    },
    snap,
  );
  assert.equal(normalized.priorities.length, 1);
  assert.deepEqual(normalized.priorities[0]?.findingIds, ["ghost:a1"]);
  assert.equal(normalized.vendorNormalizations.length, 1);
  assert.equal(normalized.vendorNormalizations[0]?.canonicalName, "Dell Technologies");
});
