/**
 * Who reads invoices for a company (#70 follow-up). Nidus supplies no AI of
 * its own: each company brings its own provider key.
 */
export const AI_PROVIDERS = ["anthropic", "openai", "gemini"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Google Gemini",
};

/** Model used when the company does not name one. */
export const DEFAULT_AI_MODELS: Record<AiProvider, string> = {
  anthropic: "claude-opus-5-5",
  openai: "gpt-5.5",
  gemini: "gemini-3.5-flash-lite",
};

/** Suggestions shown in the model field. Any model id the provider accepts can be typed. */
export const AI_MODEL_SUGGESTIONS: Record<AiProvider, readonly string[]> = {
  anthropic: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"],
  openai: ["gpt-5.5", "gpt-5.4", "gpt-5.4-mini"],
  gemini: [DEFAULT_AI_MODELS.gemini, "gemini-3.8-flash", "gemini-4-neon"],
};

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

export function isAiProvider(value: string): value is AiProvider {
  return (AI_PROVIDERS as readonly string[]).includes(value);
}

export function isValidModelId(value: string, provider?: AiProvider) {
  // Gemini model IDs occupy one path segment in the REST API.
  if (provider === "gemini") return /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value);
  return MODEL_ID.test(value);
}

/** Last four characters to show for a stored key. */
export function keyLast4(key: string) {
  return key.trim().slice(-4);
}
