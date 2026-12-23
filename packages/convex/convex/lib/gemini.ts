import { isValidModelId } from "@itam/shared";
import { outboundFetchWithin } from "./outbound";

const MODELS = "https://generativelanguage.googleapis.com/v1beta/models/";

/** Only expose locally authored messages to the caller. Google errors may echo request details. */
export class GeminiError extends Error {}

export async function geminiRequest(apiKey: string, model: string, request?: object): Promise<unknown> {
  if (!isValidModelId(model, "gemini")) throw new GeminiError("Check the Gemini model name.");
  const url = MODELS + model + (request ? ":generateContent" : "");
  const response = await outboundFetchWithin(request ? 180_000 : 30_000)(url, {
    method: request ? "POST" : "GET",
    headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
    body: request ? JSON.stringify(request) : undefined,
  });
  if (response.ok) return response.json();

  const { status } = response;
  if (status === 400) {
    const data = (await response.json().catch(() => null)) as { error?: { details?: { reason?: string }[] } } | null;
    const details = data?.error?.details;
    if (Array.isArray(details) && details.some((detail) => detail?.reason === "API_KEY_INVALID")) {
      throw new GeminiError("Google Gemini rejected the API key.");
    }
    throw new GeminiError(
      request
        ? "Gemini could not read this file. Check the model and use a readable PDF or image."
        : "Check the Gemini API key and model name.",
    );
  }
  if (status === 401 || status === 403)
    throw new GeminiError("Google Gemini rejected the API key or denied access to this model.");
  if (status === 404) throw new GeminiError(`Google Gemini does not offer "${model}" to this key.`);
  if (status === 429) throw new GeminiError("Gemini reached a rate or quota limit. Try again later.");
  throw new GeminiError(`Google Gemini returned an error (${status}). Try again.`);
}
