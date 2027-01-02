import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanSavedViewFilters,
  isAuditCampaignOverdue,
  isAuditIssueResponse,
  matchesWarrantyFilter,
  summarizeAuditProgress,
} from "@itam/shared";

test("summarizeAuditProgress and isAuditCampaignOverdue calculate attestation progress accurately", () => {
  const progress = summarizeAuditProgress([
    { status: "confirmed" },
    { status: "confirmed" },
    { status: "pending" },
    { status: "missing" },
    { status: "damaged", resolvedAt: 12345 },
  ]);
  assert.deepEqual(progress, {
    total: 5,
    pending: 1,
    confirmed: 2,
    issues: 2,
    resolvedIssues: 1,
    responded: 4,
    completionPct: 80,
  });
  assert.equal(isAuditIssueResponse("confirmed"), false);
  assert.equal(isAuditIssueResponse("missing"), true);
  assert.equal(isAuditIssueResponse("different_holder"), true);

  assert.equal(isAuditCampaignOverdue({ status: "open", dueDay: "2026-12-31" }, "2027-01-01"), true);
  assert.equal(isAuditCampaignOverdue({ status: "open", dueDay: "2027-01-01" }, "2027-01-01"), false);
  assert.equal(isAuditCampaignOverdue({ status: "closed", dueDay: "2026-12-01" }, "2027-01-01"), false);
});

test("cleanSavedViewFilters strips invalid enum values and matchesWarrantyFilter buckets dates cleanly", () => {
  const cleaned = cleanSavedViewFilters({
    query: "  macbook  ",
    status: "assigned",
    condition: "good",
    warranty: "expiring_30",
    assignment: "assigned",
    includeArchived: false,
  });
  assert.deepEqual(cleaned, {
    query: "macbook",
    status: "assigned",
    condition: "good",
    warranty: "expiring_30",
    assignment: "assigned",
  });

  const now = Date.UTC(2027, 0, 1);
  const DAY = 86_400_000;
  assert.equal(matchesWarrantyFilter(undefined, "missing", now), true);
  assert.equal(matchesWarrantyFilter(now - 5 * DAY, "expired", now), true);
  assert.equal(matchesWarrantyFilter(now + 10 * DAY, "expiring_30", now), true);
  assert.equal(matchesWarrantyFilter(now + 60 * DAY, "expiring_30", now), false);
  assert.equal(matchesWarrantyFilter(now + 60 * DAY, "active", now), true);
});
