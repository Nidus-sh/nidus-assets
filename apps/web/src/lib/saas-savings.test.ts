import {
  aggregateSavingsBuckets,
  buildDeterministicSaasSummary,
  computeRecordedSpend,
  formatMinor,
  formatSavingsBucket,
  normalizeSaasSavingsResult,
  summarizePossibleSavings,
  type RawSaasSavingsAnalysis,
  type SaasSavingsLicenseSnapshot,
  type SaasSavingsSnapshot,
} from "@itam/shared";
import assert from "node:assert/strict";
import test from "node:test";

function makeLicense(overrides: Partial<SaasSavingsLicenseSnapshot> & { id: string; name: string }): SaasSavingsLicenseSnapshot {
  return {
    vendor: null,
    kind: "saas",
    seats: 20,
    seatsUsed: 15,
    seatsFree: 5,
    costMinor: 200_000,
    currency: "USD",
    billing: "yearly",
    renewalDay: "2027-01-15",
    daysToRenewal: 18,
    renewalState: "soon",
    autoRenews: true,
    linkedApps: [],
    activityStatus: "fresh",
    activityReason: "Verified against Entra sign-in logs from the last 30 days.",
    seatBreakdown: { active: 10, unused: 3, recent: 1, unknown: 1 },
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SaasSavingsSnapshot> = {}): SaasSavingsSnapshot {
  const licenses = overrides.licenses ?? [
    makeLicense({
      id: "lic-zoom",
      name: "Zoom Workplace",
      vendor: "Zoom",
      seats: 20,
      seatsUsed: 16,
      seatsFree: 4,
      costMinor: 40_000, // $400.00 / month
      currency: "USD",
      billing: "monthly",
      linkedApps: [{ appId: "app-zoom", name: "Zoom", users: 12, lastUsed: 1_798_000_000_000 }],
      seatBreakdown: { active: 12, unused: 4, recent: 0, unknown: 0 },
    }),
    makeLicense({
      id: "lic-webex",
      name: "Webex Suite",
      vendor: "Cisco",
      seats: 20,
      seatsUsed: 10,
      seatsFree: 10,
      costMinor: 240_000, // €2,400.00 / year
      currency: "EUR",
      billing: "yearly",
      linkedApps: [{ appId: "app-webex", name: "Webex", users: 6, lastUsed: 1_798_000_000_000 }],
      seatBreakdown: { active: 6, unused: 2, recent: 1, unknown: 1 },
    }),
    makeLicense({
      id: "lic-stale",
      name: "Legacy Design",
      vendor: "Acme",
      seats: 10,
      seatsUsed: 10,
      seatsFree: 0,
      costMinor: 100_000,
      currency: "USD",
      billing: "yearly",
      activityStatus: "missing",
      activityReason: "No Entra SaaS app is linked to this license.",
      seatBreakdown: null,
    }),
  ];
  return {
    capturedAt: 1_798_400_000_000,
    today: "2026-12-28",
    activityStatus: "fresh",
    activityReason: "Entra sign-in activity is up to date.",
    entraAsOf: 1_798_390_000_000,
    licensesTruncated: false,
    appsTruncated: false,
    licenses,
    apps: overrides.apps ?? [
      {
        appId: "app-zoom",
        name: "Zoom",
        publisher: "Zoom",
        users: 12,
        grants: 1,
        tenantConsent: true,
        lastUsed: 1_798_000_000_000,
        unapproved: false,
        licenseId: "lic-zoom",
        licenseName: "Zoom Workplace",
      },
      {
        appId: "app-webex",
        name: "Webex",
        publisher: "Cisco",
        users: 6,
        grants: 1,
        tenantConsent: false,
        lastUsed: 1_798_000_000_000,
        unapproved: false,
        licenseId: "lic-webex",
        licenseName: "Webex Suite",
      },
      {
        appId: "app-miro",
        name: "Miro",
        publisher: "Miro",
        users: 9,
        grants: 3,
        tenantConsent: false,
        lastUsed: 1_798_000_000_000,
        unapproved: false,
        licenseId: null,
        licenseName: null,
      },
    ],
    sharedSeatPairs: overrides.sharedSeatPairs ?? [
      { leftLicenseId: "lic-webex", rightLicenseId: "lic-zoom", sharedHolders: 8 },
    ],
    recordedSpend: computeRecordedSpend(licenses),
    ...overrides,
  };
}

test("separates currencies and billing periods when aggregating spend and savings", () => {
  const buckets = aggregateSavingsBuckets([
    { currency: "usd", billing: "monthly", amountMinor: 15_000 },
    { currency: "USD", billing: "monthly", amountMinor: 25_000 },
    { currency: "USD", billing: "yearly", amountMinor: 120_000 },
    { currency: "EUR", billing: "yearly", amountMinor: 240_000 },
    { currency: "USD", billing: "one_time", amountMinor: 50_000 },
  ]);

  assert.deepEqual(
    buckets.map((b) => [b.currency, b.billing, b.amountMinor]),
    [
      ["EUR", "yearly", 240_000],
      ["USD", "monthly", 40_000],
      ["USD", "yearly", 120_000],
      ["USD", "one_time", 50_000],
    ],
  );
  assert.equal(formatSavingsBucket(buckets[0]!, formatMinor), `${formatMinor(240_000, "EUR")} / year`);
  assert.equal(formatSavingsBucket(buckets[1]!, formatMinor), `${formatMinor(40_000, "USD")} / month`);
  assert.equal(formatSavingsBucket(buckets[3]!, formatMinor), `${formatMinor(50_000, "USD")} (one-time)`);
});

test("normalizes overlap, unused seats, unassigned seats, and unlinked apps while preventing double-counting", () => {
  const snapshot = makeSnapshot();
  const raw: RawSaasSavingsAnalysis = {
    overview: "Found overlapping video tools and unused seats.",
    caveats: [],
    suggestions: [
      {
        kind: "overlap",
        title: "Consolidate Zoom Workplace and Webex Suite",
        summary: "Both subscriptions cover video conferencing with 8 shared seat holders.",
        rationale: "Keeping one platform removes duplicate recurring spend.",
        licenseIds: ["lic-zoom", "lic-webex", "hallucinated-license"],
        retireLicenseIds: ["lic-webex"],
        appIds: ["app-zoom", "app-webex", "hallucinated-app"],
        evidence: ["Zoom has 12 active users vs Webex with 6."],
        recommendedAction: "Confirm with teams before the renewal date.",
      },
      {
        kind: "unused_seats",
        title: "Potentially unused seats on Webex Suite",
        summary: "2 seats have no sign-in in 30 days.",
        rationale: "Check with seat holders before freeing.",
        licenseIds: ["lic-webex", "lic-stale"],
        retireLicenseIds: [],
        appIds: [],
        evidence: ["2 of 10 assigned seats had no Entra sign-in in 30 days."],
        recommendedAction: "Check with the 2 holders before freeing seats.",
      },
      {
        kind: "unassigned_seats",
        title: "Unassigned seats on Zoom Workplace",
        summary: "4 purchased seats are unassigned.",
        rationale: "Reduce seats at renewal if not needed.",
        licenseIds: ["lic-zoom"],
        retireLicenseIds: [],
        appIds: [],
        evidence: ["16 of 20 purchased seats are assigned."],
        recommendedAction: "Lower seat count before next monthly billing.",
      },
      {
        kind: "unlinked_app",
        title: "Unlinked Miro usage",
        summary: "9 people signed in to Miro without a linked license.",
        rationale: "Verify whether Miro is paid outside Nidus.",
        licenseIds: ["lic-zoom"],
        retireLicenseIds: [],
        appIds: ["app-miro", "app-zoom"],
        evidence: ["9 users signed in during the last 30 days."],
        recommendedAction: "Link Miro to a license or mark unapproved.",
      },
    ],
  };

  const result = normalizeSaasSavingsResult(raw, snapshot);
  assert.equal(result.suggestions.length, 4);

  // 1. Overlap: strips hallucinated IDs, keeps EUR yearly savings for Webex, injects shared-holder + renewal notes.
  const overlap = result.suggestions[0]!;
  assert.deepEqual(overlap.licenseIds, ["lic-zoom", "lic-webex"]);
  assert.deepEqual(overlap.retireLicenseIds, ["lic-webex"]);
  assert.deepEqual(overlap.appIds, ["app-zoom", "app-webex"]);
  assert.deepEqual(
    overlap.savings.map((s) => [s.currency, s.billing, s.amountMinor]),
    [["EUR", "yearly", 240_000]],
  );
  assert.ok(overlap.sharedHolderNotes[0]?.includes("8 people hold seats"));
  assert.equal(overlap.renewalNotes.length, 2);

  // 2. Unused seats: strips `lic-stale` (missing activity!), attaches linked app `app-webex`, computes pro-rata 2/20 of €2,400 = €240.
  const unused = result.suggestions[1]!;
  assert.deepEqual(unused.licenseIds, ["lic-webex"]);
  assert.deepEqual(unused.appIds, ["app-webex"]);
  assert.deepEqual(
    unused.savings.map((s) => [s.currency, s.billing, s.amountMinor]),
    [["EUR", "yearly", 24_000]],
  );

  // 3. Unassigned seats: pro-rata 4/20 of $400/mo = $80/mo USD.
  const unassigned = result.suggestions[2]!;
  assert.deepEqual(
    unassigned.savings.map((s) => [s.currency, s.billing, s.amountMinor]),
    [["USD", "monthly", 8_000]],
  );

  // 4. Unlinked app: strips already-linked `app-zoom` and any licenseIds, never fabricates savings.
  const unlinked = result.suggestions[3]!;
  assert.deepEqual(unlinked.licenseIds, []);
  assert.deepEqual(unlinked.appIds, ["app-miro"]);
  assert.deepEqual(unlinked.savings, []);

  // Total savings: EUR yearly is capped at Webex's recorded €2,400 (not €2,400 + €240 = €2,640!),
  // and USD monthly stays completely separate ($80/month).
  assert.equal(result.cappedDoubleCount, true);
  assert.deepEqual(
    result.totalPossibleSavings.map((s) => [s.currency, s.billing, s.amountMinor]),
    [
      ["EUR", "yearly", 240_000],
      ["USD", "monthly", 8_000],
    ],
  );

  // Dismissing the overlap leaves only the unused-seat EUR savings + unassigned USD savings without capping.
  const afterDismiss = summarizePossibleSavings(
    result.suggestions,
    snapshot.licenses,
    { [overlap.id]: { status: "dismissed" } },
    { excludeDismissed: true },
  );
  assert.equal(afterDismiss.cappedDoubleCount, false);
  assert.deepEqual(
    afterDismiss.buckets.map((s) => [s.currency, s.billing, s.amountMinor]),
    [
      ["EUR", "yearly", 24_000],
      ["USD", "monthly", 8_000],
    ],
  );
});

test("rejects unused-seat suggestions when activity is stale or missing and refuses retiring every overlapping license", () => {
  const staleLicenses = [
    makeLicense({
      id: "lic-a",
      name: "Tool A",
      costMinor: 100_000,
      currency: "USD",
      billing: "yearly",
      activityStatus: "stale",
      activityReason: "Sync is older than 48 hours.",
      seatBreakdown: null,
    }),
    makeLicense({
      id: "lic-b",
      name: "Tool B",
      costMinor: 80_000,
      currency: "USD",
      billing: "one_time",
      activityStatus: "missing",
      activityReason: "No Entra app linked.",
      seatBreakdown: null,
    }),
  ];
  const snapshot = makeSnapshot({
    activityStatus: "stale",
    activityReason: "Entra sync is older than 48 hours.",
    licenses: staleLicenses,
    apps: [],
    sharedSeatPairs: [],
  });

  const result = normalizeSaasSavingsResult(
    {
      overview: "Checked tools.",
      caveats: [],
      suggestions: [
        {
          kind: "unused_seats",
          title: "Bogus inactivity claim",
          summary: "Should be dropped.",
          rationale: "Activity is stale.",
          licenseIds: ["lic-a", "lic-b"],
          retireLicenseIds: [],
          appIds: [],
          evidence: [],
          recommendedAction: "Review.",
        },
        {
          kind: "overlap",
          title: "Overlap attempting to retire all licenses",
          summary: "Compare Tool A and Tool B.",
          rationale: "Similar tools.",
          licenseIds: ["lic-a", "lic-b"],
          retireLicenseIds: ["lic-a", "lic-b"],
          appIds: [],
          evidence: [],
          recommendedAction: "Pick one to keep.",
        },
      ],
    },
    snapshot,
  );

  // `unused_seats` must be dropped completely; overlap keeps `retireLicenseIds` empty instead of retiring everything.
  assert.equal(result.suggestions.length, 1);
  assert.equal(result.suggestions[0]!.kind, "overlap");
  assert.deepEqual(result.suggestions[0]!.retireLicenseIds, []);
  assert.deepEqual(result.suggestions[0]!.savings, []);
  assert.equal(result.suggestions[0]!.activityStatus, "stale");
  assert.ok(result.caveats.some((c) => c.includes("48 hours")));

  const deterministic = buildDeterministicSaasSummary(snapshot);
  assert.equal(deterministic.freshUnusedSeatCount, 0);
  assert.deepEqual(deterministic.freshUnusedSavings, []);
  assert.deepEqual(
    deterministic.recordedSpend.map((b) => [b.currency, b.billing, b.amountMinor]),
    [
      ["USD", "yearly", 100_000],
      ["USD", "one_time", 80_000],
    ],
  );
});
