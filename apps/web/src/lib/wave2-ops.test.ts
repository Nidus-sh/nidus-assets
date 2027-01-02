import assert from "node:assert/strict";
import test from "node:test";
import {
  carrierTrackingUrl,
  cleanCustomTrackingUrl,
  collectDownstreamImpact,
  computeNextDueDay,
  evaluateAutomationConditions,
  isPmDueWithinLead,
  isPmOverdue,
  isShipmentOpen,
  needsPoApproval,
  renderAutomationTemplate,
  summarizePmCompliance,
  wouldCreateRelationCycle,
  type AssetRelationEdge,
} from "@itam/shared";

test("asset relationship cycle detection and transitive downstream impact", () => {
  const edges: AssetRelationEdge[] = [
    { sourceAssetId: "rack-1", targetAssetId: "switch-1", kind: "parent_of" },
    { sourceAssetId: "switch-1", targetAssetId: "ap-1", kind: "parent_of" },
    { sourceAssetId: "ap-2", targetAssetId: "switch-1", kind: "depends_on" },
  ];

  // Self-loop and transitive cycle rejected for directional relations
  assert.equal(wouldCreateRelationCycle(edges, "rack-1", "rack-1", "parent_of"), true);
  assert.equal(wouldCreateRelationCycle(edges, "ap-1", "rack-1", "parent_of"), true);
  assert.equal(wouldCreateRelationCycle(edges, "switch-1", "rack-1", "parent_of"), true);
  // Valid new child and symmetric links allowed
  assert.equal(wouldCreateRelationCycle(edges, "switch-1", "ap-3", "parent_of"), false);
  assert.equal(wouldCreateRelationCycle(edges, "ap-1", "rack-1", "connected_to"), false);

  // Downstream impact from rack-1 traverses switch-1 -> ap-1 and ap-2 (depends_on switch-1)
  const impacted = collectDownstreamImpact(edges, "rack-1");
  assert.deepEqual(impacted.sort(), ["ap-1", "ap-2", "switch-1"]);
});

test("preventive maintenance date math clamps month ends and summarizes compliance", () => {
  assert.equal(computeNextDueDay("2027-01-31", 1, "months"), "2027-02-28");
  assert.equal(computeNextDueDay("2028-01-31", 1, "months"), "2028-02-29");
  assert.equal(computeNextDueDay("2027-03-01", 14, "days"), "2027-03-15");

  assert.equal(isPmOverdue("2027-01-01", "2027-01-02"), true);
  assert.equal(isPmOverdue("2027-01-02", "2027-01-02"), false);
  assert.equal(isPmDueWithinLead("2027-01-10", "2027-01-02", 14), true);
  assert.equal(isPmDueWithinLead("2027-02-01", "2027-01-02", 14), false);

  const summary = summarizePmCompliance(
    [
      { isActive: true, nextDueDay: "2027-01-01", leadDays: 7 }, // overdue
      { isActive: true, nextDueDay: "2027-01-05", leadDays: 7 }, // due soon
      { isActive: true, nextDueDay: "2027-06-01", leadDays: 7 }, // healthy
      { isActive: true, nextDueDay: "2027-07-01", leadDays: 7 }, // healthy
      { isActive: false, nextDueDay: "2026-01-01", leadDays: 7 }, // paused ignored
    ],
    "2027-01-02",
  );
  assert.deepEqual(summary, {
    total: 5,
    active: 4,
    overdue: 1,
    dueSoon: 1,
    compliantPct: 75,
  });
});

test("PO approval threshold gating respects disabled, zero, and boundary totals", () => {
  assert.equal(needsPoApproval(500_000, null), false);
  assert.equal(needsPoApproval(500_000, undefined), false);
  assert.equal(needsPoApproval(0, 0), true);
  assert.equal(needsPoApproval(249_999, 250_000), false);
  assert.equal(needsPoApproval(250_000, 250_000), true);
  assert.equal(needsPoApproval(300_000, 250_000), true);
});

test("carrier tracking URLs build standard links and reject unsafe custom schemes", () => {
  assert.equal(carrierTrackingUrl("ups", "1Z999AA10123456784"), "https://www.ups.com/track?tracknum=1Z999AA10123456784");
  assert.equal(carrierTrackingUrl("fedex", "1234 5678"), "https://www.fedex.com/fedextrack/?trknbr=12345678");
  assert.equal(carrierTrackingUrl("usps", "9400111899"), "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899");
  assert.equal(carrierTrackingUrl("dhl", "JD014600"), "https://www.dhl.com/en/express/tracking.html?AWB=JD014600");
  assert.equal(carrierTrackingUrl("other", "ABC"), null);
  assert.equal(carrierTrackingUrl("other", "ABC", "https://track.example.com/pkg/1"), "https://track.example.com/pkg/1");
  assert.equal(carrierTrackingUrl("other", "ABC", "javascript:alert(1)"), null);
  assert.equal(cleanCustomTrackingUrl("http://insecure.example.com"), undefined);
  assert.equal(cleanCustomTrackingUrl("https://safe.example.com/t/1"), "https://safe.example.com/t/1");

  assert.equal(isShipmentOpen("shipped"), true);
  assert.equal(isShipmentOpen("delivered"), false);
  assert.equal(isShipmentOpen("cancelled"), false);
});

test("automation condition evaluation and template rendering are deterministic and sanitized", () => {
  const payload = {
    status: "in_repair",
    category: "MacBook Laptops",
    onHand: 2,
    costCenter: "ENG",
  };
  assert.equal(
    evaluateAutomationConditions(
      [
        { field: "status", op: "eq", value: "IN_REPAIR" },
        { field: "category", op: "contains", value: "macbook" },
        { field: "onHand", op: "lte", value: "3" },
        { field: "costCenter", op: "in", value: "OPS, ENG, IT" },
      ],
      payload,
    ),
    true,
  );
  assert.equal(
    evaluateAutomationConditions([{ field: "onHand", op: "gte", value: "5" }], payload),
    false,
  );
  assert.equal(
    renderAutomationTemplate("Low stock:\n{{category}}\t({{onHand}} left) {{missing}}", payload),
    "Low stock: MacBook Laptops (2 left)",
  );
});
