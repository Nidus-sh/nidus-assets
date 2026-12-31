import assert from "node:assert/strict";
import test from "node:test";
import {
  DAY_MS,
  buildTicketSummarySnapshot,
  normalizeTicketSummaryResult,
  sanitizeTicketTextForAi,
} from "@itam/shared";

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);

test("sanitizeTicketTextForAi strips requester emails, URLs, phones, attachment headers, and signatures", () => {
  const raw = [
    "From: alice@contoso.example",
    "Attachments: crash-dump.png, logs.zip",
    "Laptop won't charge after dock update. Contact bob.smith@contoso.example or 555-867-5309.",
    "Screenshot at https://contoso.freshdesk.com/attachments/12345?token=secret",
    "Thanks,\nBob Smith\nVP Operations",
  ].join("\n");

  const cleaned = sanitizeTicketTextForAi(raw, 280);
  assert.equal(cleaned.includes("alice@contoso.example"), false);
  assert.equal(cleaned.includes("bob.smith@contoso.example"), false);
  assert.equal(cleaned.includes("555-867-5309"), false);
  assert.equal(cleaned.includes("crash-dump.png"), false);
  assert.equal(cleaned.includes("token=secret"), false);
  assert.equal(cleaned.includes("VP Operations"), false);
  assert.match(cleaned, /Laptop won't charge after dock update/);
  assert.match(cleaned, /\[email redacted\]/);
  assert.match(cleaned, /\[phone redacted\]/);
  assert.match(cleaned, /\[link redacted\]/);
});

test("buildTicketSummarySnapshot computes deterministic model & location rollups for repeated tickets", () => {
  const assets = [
    {
      assetId: "a1",
      assetTag: "LAP-101",
      name: "ThinkPad X1 #1",
      category: "Laptop",
      make: "Lenovo",
      model: "ThinkPad X1",
      locationId: "loc-hq",
      locationName: "HQ / Floor 2",
      status: "assigned" as const,
      condition: "good" as const,
    },
    {
      assetId: "a2",
      assetTag: "LAP-102",
      name: "ThinkPad X1 #2",
      category: "Laptop",
      make: "Lenovo",
      model: "ThinkPad X1",
      locationId: "loc-hq",
      locationName: "HQ / Floor 2",
      status: "in_repair" as const,
      condition: "fair" as const,
    },
    {
      assetId: "a3",
      assetTag: "LAP-201",
      name: "MacBook Pro",
      category: "Laptop",
      make: "Apple",
      model: "MacBook Pro 14",
      locationId: "loc-west",
      locationName: "West Office",
      status: "assigned" as const,
      condition: "good" as const,
    },
  ];

  const tickets = [
    {
      ticketId: "t1",
      externalTicketId: "1001",
      provider: "freshdesk" as const,
      openedAt: NOW - 40 * DAY_MS,
      status: "Closed",
      classification: "hardware" as const,
      subject: "Battery swelling on LAP-101",
      descriptionExcerpt: "Reported by jdoe@acme.example",
      assetIds: ["a1"],
    },
    {
      ticketId: "t2",
      externalTicketId: "1002",
      provider: "freshdesk" as const,
      openedAt: NOW - 20 * DAY_MS,
      status: "Open",
      classification: "hardware" as const,
      subject: "USB-C port dead on LAP-101",
      descriptionExcerpt: "Repeat charging failure",
      assetIds: ["a1"],
    },
    {
      ticketId: "t3",
      externalTicketId: "1003",
      provider: "freshdesk" as const,
      openedAt: NOW - 5 * DAY_MS,
      status: "Open",
      classification: "hardware" as const,
      subject: "USB-C charging failure on LAP-102",
      descriptionExcerpt: "Won't power on with dock",
      assetIds: ["a2"],
    },
    {
      ticketId: "t4",
      externalTicketId: "1004",
      provider: "freshdesk" as const,
      openedAt: NOW - 10 * DAY_MS,
      status: "Closed",
      classification: "not_asset" as const,
      subject: "Install VS Code on LAP-201",
      descriptionExcerpt: null,
      assetIds: ["a3"],
    },
    // Outside 90-day window — must be excluded!
    {
      ticketId: "t-old",
      externalTicketId: "900",
      provider: "freshdesk" as const,
      openedAt: NOW - 140 * DAY_MS,
      status: "Closed",
      classification: "hardware" as const,
      subject: "Old issue",
      descriptionExcerpt: null,
      assetIds: ["a1"],
    },
  ];

  const snapshot = buildTicketSummarySnapshot({
    scope: "fleet",
    windowDays: 90,
    now: NOW,
    providerFilter: null,
    scopeDescription: "All locations",
    assets,
    tickets,
  });

  assert.equal(snapshot.totalTickets, 4);
  assert.equal(snapshot.qualifyingTickets, 3);
  assert.equal(snapshot.nonQualifyingTickets, 1);
  assert.equal(snapshot.openTickets, 2);
  assert.equal(snapshot.distinctAssets, 3);
  assert.equal(snapshot.repeatedAssetCount, 1);
  assert.equal(snapshot.sparseHistory, false);
  assert.equal(snapshot.tickets.some((t) => t.ticketId === "t-old"), false);
  assert.equal(snapshot.tickets.some((t) => (t.excerpt ?? "").includes("jdoe@acme.example")), false);

  const lenovo = snapshot.byModel.find((g) => g.label === "Lenovo ThinkPad X1");
  assert.ok(lenovo);
  assert.equal(lenovo.ticketCount, 3);
  assert.equal(lenovo.qualifyingTicketCount, 3);
  assert.equal(lenovo.affectedAssetCount, 2);
  assert.equal(lenovo.repeatedAssetCount, 1);
  assert.equal(lenovo.isRecurring, true);

  const hq = snapshot.byLocation.find((g) => g.label === "HQ / Floor 2");
  assert.ok(hq);
  assert.equal(hq.ticketCount, 3);
  assert.equal(hq.affectedAssetCount, 2);
  assert.equal(hq.isRecurring, true);
});

test("buildTicketSummarySnapshot flags sparse histories and normalizeTicketSummaryResult enforces grounded counts and separation", () => {
  const asset = {
    assetId: "a1",
    assetTag: "LAP-500",
    name: "Dell Latitude",
    category: "Laptop",
    make: "Dell",
    model: "Latitude 5450",
    locationId: "loc-1",
    locationName: "North",
    status: "assigned" as const,
    condition: "good" as const,
  };

  const sparse = buildTicketSummarySnapshot({
    scope: "asset",
    windowDays: 90,
    now: NOW,
    providerFilter: null,
    scopeDescription: "Asset LAP-500",
    targetAsset: asset,
    assets: [asset],
    tickets: [
      {
        ticketId: "t1",
        externalTicketId: "501",
        provider: "freshdesk",
        openedAt: NOW - 12 * DAY_MS,
        status: "Closed",
        classification: "hardware",
        subject: "Fan noise",
        descriptionExcerpt: "Loud fan under load",
        assetIds: ["a1"],
      },
    ],
  });

  assert.equal(sparse.sparseHistory, true);
  assert.match(sparse.sparseHistoryReason ?? "", /Only 1 linked ticket/);

  // Model cites one real ticket + one hallucinated ticket + one completely fake finding.
  const normalized = normalizeTicketSummaryResult(
    {
      overview: "Single fan noise incident recorded.",
      observedFacts: ["One hardware ticket (#501) recorded for fan noise."],
      suggestedCauses: ["Possible dust buildup or BIOS fan curve issue."],
      dataCaveats: [],
      findings: [
        {
          kind: "asset_history",
          groupKey: "asset:a1",
          groupLabel: "LAP-500",
          severity: "watch",
          headline: "Fan noise incident",
          ticketIds: ["t1", "hallucinated-999"],
          assetIds: ["a1", "foreign-asset"],
          observations: ["Ticket #501 reported loud fan noise."],
          suggestedCauses: ["Possible thermal paste or dust buildup."],
          recommendedChecks: ["Inspect vents and run Dell diagnostics."],
        },
        {
          kind: "model",
          groupKey: "model:fake",
          groupLabel: "Fake Model",
          severity: "high",
          headline: "Invented cluster",
          ticketIds: ["does-not-exist"],
          assetIds: ["foreign-asset"],
          observations: ["Made up"],
          suggestedCauses: [],
          recommendedChecks: [],
        },
      ],
    },
    sparse,
  );

  // Fake finding dropped; hallucinated ticket & foreign asset stripped; counts & period recomputed!
  assert.equal(normalized.findings.length, 1);
  assert.deepEqual(normalized.findings[0]!.ticketIds, ["t1"]);
  assert.deepEqual(normalized.findings[0]!.assetIds, ["a1"]);
  assert.equal(normalized.findings[0]!.ticketCount, 1);
  assert.equal(normalized.findings[0]!.qualifyingTicketCount, 1);
  assert.equal(normalized.findings[0]!.affectedAssetCount, 1);
  assert.equal(normalized.findings[0]!.periodStartDay, sparse.tickets[0]!.openedDay);
  assert.equal(normalized.findings[0]!.periodEndDay, sparse.tickets[0]!.openedDay);
  // Sparse history caveat automatically appended even when LLM left dataCaveats empty.
  assert.equal(normalized.dataCaveats.some((c) => /Only 1 linked ticket/.test(c)), true);
});
