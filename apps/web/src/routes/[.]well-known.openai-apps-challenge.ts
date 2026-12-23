import { createFileRoute } from "@tanstack/react-router";
import { openaiAppsChallengeResponse } from "~/lib/api-proxy";

/**
 * Domain ownership challenge for the ChatGPT App Directory
 * (https://platform.openai.com/apps-manage). Set OPENAI_APPS_CHALLENGE as a
 * Cloudflare Worker secret (`wrangler secret put OPENAI_APPS_CHALLENGE`).
 */
async function challengeToken(): Promise<string | undefined> {
  try {
    const mod = (await import("cloudflare:workers")) as { env?: Record<string, unknown> };
    const value = mod.env?.OPENAI_APPS_CHALLENGE;
    if (typeof value === "string" && value.trim()) return value.trim();
  } catch {
    // Non-Worker runtime (local dev / tests)
  }
  return process.env.OPENAI_APPS_CHALLENGE;
}

export const Route = createFileRoute("/.well-known/openai-apps-challenge")({
  server: {
    handlers: {
      GET: async () => openaiAppsChallengeResponse(await challengeToken()),
    },
  },
});
