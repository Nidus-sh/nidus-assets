import type { TicketingProvider } from "@itam/shared";

export async function tokenMatches(provided: string, secret: string) {
  if (!provided || !secret) {
    return false;
  }
  const encode = new TextEncoder();
  const digest = async (value: string) => {
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encode.encode(value)));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  const [left, right] = await Promise.all([digest(provided), digest(secret)]);
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

export function bearerToken(request: Request) {
  const header = request.headers.get("authorization")?.trim() ?? "";
  if (header.toLowerCase().startsWith("bearer ")) {
    return header.slice(7).trim();
  }
  return (
    request.headers.get("x-itam-ticketing-token")?.trim() ||
    request.headers.get("x-itam-freshdesk-token")?.trim() ||
    ""
  );
}

/**
 * Token for the ticketing sidebar app. The sidebar runs in agents' browsers,
 * so it must not hold the webhook secret (which ingests tickets). This token
 * is derived from the webhook secret, works only on the sidebar routes, and
 * changes when the webhook secret is rotated.
 *
 * Freshdesk keeps its original `fds_` / `freshdesk-sidebar:v1` derivation
 * so existing Freshdesk sidebar installations stay valid.
 */
export async function sidebarTokenFor(webhookSecret: string, provider: TicketingProvider = "freshdesk") {
  const encode = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encode.encode(webhookSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const context = provider === "freshdesk" ? "freshdesk-sidebar:v1" : `ticketing-sidebar:v1:${provider}`;
  const prefix = provider === "freshdesk" ? "fds_" : "tks_";
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encode.encode(context)));
  let binary = "";
  for (const byte of mac) binary += String.fromCharCode(byte);
  return `${prefix}${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}
