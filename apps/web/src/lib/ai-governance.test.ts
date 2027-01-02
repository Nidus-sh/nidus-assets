import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAiGovernanceCsv,
  detectKnownAiApp,
  normalizeAiGovernanceAnalysis,
  scoreOAuthScopeRisk,
} from "@itam/shared";

test("detectKnownAiApp recognizes curated GenAI, coding, meeting, and automation tools", () => {
  const chatgpt = detectKnownAiApp("ChatGPT Enterprise", "OpenAI");
  assert.equal(chatgpt.matched, true);
  assert.equal(chatgpt.category, "llm_assistant");

  const fireflies = detectKnownAiApp("Fireflies.ai Notetaker", "Fireflies");
  assert.equal(fireflies.matched, true);
  assert.equal(fireflies.category, "meeting_ai");

  const cursor = detectKnownAiApp("Cursor IDE", null);
  assert.equal(cursor.matched, true);
  assert.equal(cursor.category, "coding_ai");

  const mundane = detectKnownAiApp("Adobe Acrobat Reader", "Adobe");
  assert.equal(mundane.matched, false);
});

test("scoreOAuthScopeRisk escalates tenant-wide Mail/Files scopes without DPA to critical", () => {
  const risky = scoreOAuthScopeRisk({
    scopes: ["Mail.ReadWrite", "Files.Read.All"],
    tenantConsent: true,
    publisher: null,
    dpaVerified: false,
    zeroRetentionVerified: false,
    approvalStatus: "under_review",
  });
  assert.equal(risky.riskLevel, "critical");
  assert.ok(risky.flaggedScopes.includes("Mail.ReadWrite"));
  assert.ok(risky.reasons.length >= 2);

  const safe = scoreOAuthScopeRisk({
    scopes: ["openid", "profile"],
    tenantConsent: false,
    publisher: "Microsoft",
    dpaVerified: true,
    zeroRetentionVerified: true,
    approvalStatus: "approved",
  });
  assert.equal(safe.riskLevel, "low");
});

test("buildAiGovernanceCsv neutralizes CSV formula injection and normalizeAiGovernanceAnalysis drops unknown toolIds", () => {
  const csv = buildAiGovernanceCsv([
    {
      name: "=HYPERLINK(1)",
      vendor: "+EvilVendor",
      category: "llm_assistant",
      approvalStatus: "prohibited",
      riskLevel: "critical",
      dataClassification: "public",
      dpaVerified: false,
      zeroRetentionVerified: false,
      userCount: 12,
      ownerName: "Alice",
      scopes: ["Mail.Read"],
      source: "entra",
      notes: "@CMD",
    },
  ]);
  assert.match(csv, /'=HYPERLINK\(1\)/);
  assert.match(csv, /'\+EvilVendor/);
  assert.match(csv, /'@CMD/);

  const analysis = normalizeAiGovernanceAnalysis(
    {
      overview: "1 critical Shadow AI tool detected.",
      items: [
        {
          toolId: "tool_1",
          plainEnglishRisk: "Reads company email without a DPA.",
          recommendedAction: "Revoke tenant consent in Entra.",
          overlapNote: "Overlaps with Microsoft 365 Copilot",
        },
        {
          toolId: "hallucinated_tool",
          plainEnglishRisk: "Should be dropped.",
          recommendedAction: "Ignore.",
        },
      ],
      caveats: [],
    },
    new Set(["tool_1"]),
  );
  assert.equal(analysis.items.length, 1);
  assert.equal(analysis.items[0]?.toolId, "tool_1");
});
