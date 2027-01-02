/**
 * Shadow AI Discovery & AI Governance Register.
 *
 * Extends Nidus's Entra SaaS discovery with curated GenAI/AI tool detection,
 * deterministic OAuth scope-risk scoring, compliance governance metadata
 * (owner, DPA, zero-data-retention, data classification, approval status),
 * optional BYOK AI risk summaries, and SOC 2 / ISO 27001 / EU AI Act CSV export.
 */

export const AI_TOOL_APPROVAL_STATUSES = ["under_review", "approved", "restricted", "prohibited"] as const;
export type AiToolApprovalStatus = (typeof AI_TOOL_APPROVAL_STATUSES)[number];

export const AI_TOOL_APPROVAL_LABELS: Record<AiToolApprovalStatus, string> = {
  under_review: "Under review",
  approved: "Approved",
  restricted: "Restricted",
  prohibited: "Prohibited",
};

export const AI_TOOL_CATEGORIES = [
  "llm_assistant",
  "coding_ai",
  "meeting_ai",
  "image_video_ai",
  "writing_productivity",
  "automation_agent",
  "other_ai",
] as const;
export type AiToolCategory = (typeof AI_TOOL_CATEGORIES)[number];

export const AI_TOOL_CATEGORY_LABELS: Record<AiToolCategory, string> = {
  llm_assistant: "General LLM / Assistant",
  coding_ai: "Coding / Dev AI",
  meeting_ai: "Meeting / Transcription AI",
  image_video_ai: "Image / Audio / Video AI",
  writing_productivity: "Writing & Productivity AI",
  automation_agent: "AI Agent / Workflow / MCP",
  other_ai: "Other AI Tool",
};

export const AI_TOOL_RISK_LEVELS = ["low", "medium", "high", "critical"] as const;
export type AiToolRiskLevel = (typeof AI_TOOL_RISK_LEVELS)[number];

export const AI_TOOL_RISK_LABELS: Record<AiToolRiskLevel, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

export const AI_DATA_CLASSIFICATIONS = ["public", "internal", "confidential", "regulated"] as const;
export type AiDataClassification = (typeof AI_DATA_CLASSIFICATIONS)[number];

export const AI_DATA_CLASSIFICATION_LABELS: Record<AiDataClassification, string> = {
  public: "Public only",
  internal: "Internal business",
  confidential: "Confidential",
  regulated: "Regulated (PII/PHI/PCI)",
};

export const AI_TOOL_NAME_MAX = 120;
export const AI_TOOL_NOTES_MAX = 1000;

type KnownAiPattern = {
  pattern: RegExp;
  category: AiToolCategory;
  vendor: string;
};

const KNOWN_AI_PATTERNS: readonly KnownAiPattern[] = [
  { pattern: /\b(chatgpt|openai)\b/i, category: "llm_assistant", vendor: "OpenAI" },
  { pattern: /\b(claude|anthropic)\b/i, category: "llm_assistant", vendor: "Anthropic" },
  { pattern: /\b(gemini|google ai studio|vertex ai)\b/i, category: "llm_assistant", vendor: "Google" },
  { pattern: /\b(microsoft 365 copilot|github copilot|copilot studio|copilot)\b/i, category: "llm_assistant", vendor: "Microsoft" },
  { pattern: /\b(perplexity)\b/i, category: "llm_assistant", vendor: "Perplexity" },
  { pattern: /\b(grok|xai)\b/i, category: "llm_assistant", vendor: "xAI" },
  { pattern: /\b(deepseek|mistral|cohere|hugging\s?face|poe\.com|character\.ai)\b/i, category: "llm_assistant", vendor: "AI Provider" },
  { pattern: /\b(cursor|windsurf|codeium|tabnine|replit|sourcegraph cody|devin|lovable|v0\.dev|bolt\.new)\b/i, category: "coding_ai", vendor: "Dev AI" },
  { pattern: /\b(otter\.ai|fireflies|read\.ai|fathom|gong|chorus|granola|tldv|avoma|grain|krisp)\b/i, category: "meeting_ai", vendor: "Meeting AI" },
  { pattern: /\b(midjourney|runway|elevenlabs|synthesia|heygen|descript|suno|udio|ideogram|dall-e|sora)\b/i, category: "image_video_ai", vendor: "Creative AI" },
  { pattern: /\b(grammarly|jasper|copy\.ai|writesonic|notion ai|gamma\.app|tome|quillbot|deepl)\b/i, category: "writing_productivity", vendor: "Productivity AI" },
  { pattern: /\b(zapier|make\.com|n8n|relevance ai|dust\.tt|glean|harvey|moveworks|langchain|mcp)\b/i, category: "automation_agent", vendor: "Automation AI" },
];

export type DetectedAiSignal = {
  matched: boolean;
  category: AiToolCategory;
  suggestedVendor: string | null;
  reason: string | null;
};

/** Deterministically detects known GenAI / Shadow AI apps by name or publisher. */
export function detectKnownAiApp(name: string, publisher?: string | null): DetectedAiSignal {
  const haystack = `${name} ${publisher ?? ""}`.trim();
  for (const entry of KNOWN_AI_PATTERNS) {
    if (entry.pattern.test(haystack)) {
      return {
        matched: true,
        category: entry.category,
        suggestedVendor: publisher?.trim() || entry.vendor,
        reason: `Matched known ${AI_TOOL_CATEGORY_LABELS[entry.category].toLowerCase()} pattern.`,
      };
    }
  }
  if (/\b(ai|llm|gpt|copilot|assistant|bot)\b/i.test(name)) {
    return {
      matched: true,
      category: "other_ai",
      suggestedVendor: publisher?.trim() || null,
      reason: "App name suggests an AI or automated assistant.",
    };
  }
  return { matched: false, category: "other_ai", suggestedVendor: null, reason: null };
}

const HIGH_RISK_SCOPES = new Set([
  "mail.readwrite",
  "mail.read",
  "mail.send",
  "files.readwrite.all",
  "files.read.all",
  "sites.readwrite.all",
  "sites.fullcontrol.all",
  "directory.readwrite.all",
  "directory.accessasuser.all",
  "user.readwrite.all",
  "chat.readwrite",
  "channelmessage.read.all",
  "onlinemeetings.readwrite",
  "calendars.readwrite",
]);

const CRITICAL_SCOPES = new Set([
  "directory.readwrite.all",
  "rolemanagement.readwrite.directory",
  "application.readwrite.all",
  "sites.fullcontrol.all",
  "files.readwrite.all",
  "mail.readwrite",
]);

export type ScopeRiskAssessment = {
  riskLevel: AiToolRiskLevel;
  flaggedScopes: string[];
  reasons: string[];
};

/** Deterministically scores OAuth permission & governance risk for a discovered app. */
export function scoreOAuthScopeRisk(input: {
  scopes: readonly string[];
  tenantConsent: boolean;
  publisher?: string | null;
  dpaVerified?: boolean;
  zeroRetentionVerified?: boolean;
  approvalStatus?: AiToolApprovalStatus;
}): ScopeRiskAssessment {
  const flaggedScopes: string[] = [];
  const reasons: string[] = [];
  let hasCritical = false;
  let hasHigh = false;

  for (const scope of input.scopes) {
    const normalized = scope.trim().toLowerCase();
    if (CRITICAL_SCOPES.has(normalized)) {
      hasCritical = true;
      flaggedScopes.push(scope);
    } else if (HIGH_RISK_SCOPES.has(normalized)) {
      hasHigh = true;
      flaggedScopes.push(scope);
    }
  }

  if (hasCritical) reasons.push("Requests broad write or directory-level Microsoft Graph scopes.");
  else if (hasHigh) reasons.push("Accesses user email, files, meetings, or chat data.");
  if (input.tenantConsent) reasons.push("Granted tenant-wide admin consent.");
  if (!input.publisher?.trim()) reasons.push("Unverified or missing publisher name.");
  if (input.dpaVerified === false) reasons.push("Data Processing Agreement (DPA) not yet verified.");
  if (input.zeroRetentionVerified === false) reasons.push("Model training / zero-retention policy not yet verified.");

  let riskLevel: AiToolRiskLevel = "low";
  if (input.approvalStatus === "prohibited" || (hasCritical && (input.tenantConsent || !input.dpaVerified))) {
    riskLevel = "critical";
  } else if (hasCritical || (hasHigh && !input.dpaVerified) || (input.tenantConsent && !input.publisher?.trim())) {
    riskLevel = "high";
  } else if (hasHigh || input.scopes.length >= 5 || !input.publisher?.trim() || input.dpaVerified === false) {
    riskLevel = "medium";
  }

  return { riskLevel, flaggedScopes: [...new Set(flaggedScopes)], reasons };
}

export type AiGovernanceAiSummaryItem = {
  toolId: string;
  plainEnglishRisk: string;
  recommendedAction: string;
  overlapNote: string | null;
};

export type AiGovernanceAiResult = {
  overview: string;
  items: AiGovernanceAiSummaryItem[];
  caveats: string[];
};

export type RawAiGovernanceAi = {
  overview?: string;
  items?: Array<{
    toolId?: string;
    plainEnglishRisk?: string;
    recommendedAction?: string;
    overlapNote?: string | null;
  }>;
  caveats?: string[];
};

export function normalizeAiGovernanceAnalysis(
  raw: RawAiGovernanceAi,
  validToolIds: ReadonlySet<string>,
): AiGovernanceAiResult {
  const items: AiGovernanceAiSummaryItem[] = [];
  for (const entry of (raw.items ?? []).slice(0, 40)) {
    if (!entry.toolId || !validToolIds.has(entry.toolId)) continue;
    const plainEnglishRisk = entry.plainEnglishRisk?.trim().slice(0, 400);
    const recommendedAction = entry.recommendedAction?.trim().slice(0, 300);
    if (!plainEnglishRisk || !recommendedAction) continue;
    items.push({
      toolId: entry.toolId,
      plainEnglishRisk,
      recommendedAction,
      overlapNote: entry.overlapNote?.trim().slice(0, 240) || null,
    });
  }
  const caveats = [...new Set((raw.caveats ?? []).map((c) => c.trim().slice(0, 240)).filter(Boolean))].slice(0, 6);
  return {
    overview: raw.overview?.trim().slice(0, 800) || `Reviewed ${items.length} registered AI tools for permission and governance risk.`,
    items,
    caveats,
  };
}

function csvCell(value: string | number | boolean | null | undefined): string {
  const s = value == null ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Builds a compliance-ready CSV export of the AI Governance Register (SOC 2 / ISO 27001 / EU AI Act). */
export function buildAiGovernanceCsv(
  rows: ReadonlyArray<{
    name: string;
    vendor: string | null;
    category: AiToolCategory;
    approvalStatus: AiToolApprovalStatus;
    riskLevel: AiToolRiskLevel;
    dataClassification: AiDataClassification;
    source: "entra" | "manual";
    userCount: number;
    dpaVerified: boolean;
    zeroRetentionVerified: boolean;
    ownerName: string | null;
    scopes: readonly string[];
    notes: string | null;
  }>,
): string {
  const header = [
    "Tool Name",
    "Vendor / Publisher",
    "Category",
    "Approval Status",
    "Risk Level",
    "Allowed Data",
    "Discovery Source",
    "Active Users",
    "DPA Verified",
    "Zero Retention Verified",
    "Business Owner",
    "OAuth Scopes",
    "Notes",
  ];
  const lines = [header.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.name,
        row.vendor ?? "",
        AI_TOOL_CATEGORY_LABELS[row.category],
        AI_TOOL_APPROVAL_LABELS[row.approvalStatus],
        AI_TOOL_RISK_LABELS[row.riskLevel],
        AI_DATA_CLASSIFICATION_LABELS[row.dataClassification],
        row.source === "entra" ? "Entra SaaS Discovery" : "Manual",
        row.userCount,
        row.dpaVerified ? "Yes" : "No",
        row.zeroRetentionVerified ? "Yes" : "No",
        row.ownerName ?? "",
        row.scopes.join("; "),
        row.notes ?? "",
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\r\n");
}
