import { workerProxyToken } from "@itam/shared";
import { fileSecrets } from "./file-secrets.ts";

/**
 * Headers that prove a request to Convex came through this Worker, plus the
 * visitor's address. Convex only trusts a client IP (rate limits) or runs the
 * contact form when the proof matches. See packages/convex/convex/lib/clientIp.ts.
 */
export const WORKER_CLIENT_IP_HEADER = "x-itam-client-ip";
export const WORKER_PROOF_HEADER = "x-itam-worker";

async function filesSecret(): Promise<string | null> {
  try {
    const { env } = await import("cloudflare:workers");
    return fileSecrets(env).secret;
  } catch {
    return null;
  }
}

let cachedProof: { secret: string; token: Promise<string> } | null = null;

export async function workerProof(): Promise<string | null> {
  const secret = await filesSecret();
  if (!secret) return null;
  if (!cachedProof || cachedProof.secret !== secret) {
    cachedProof = { secret, token: workerProxyToken(secret) };
  }
  return await cachedProof.token;
}

/**
 * Pure request transform: drops any spoofed proof or client IP headers from the
 * browser, then stamps the Worker's real proof and Cloudflare connecting IP.
 */
export function applyWorkerProof(request: Request, proof: string | null): Request {
  const headers = new Headers(request.headers);
  headers.delete(WORKER_PROOF_HEADER);
  headers.delete(WORKER_CLIENT_IP_HEADER);
  if (proof) {
    headers.set(WORKER_PROOF_HEADER, proof);
    const ip = request.headers.get("cf-connecting-ip")?.trim();
    if (ip) headers.set(WORKER_CLIENT_IP_HEADER, ip);
  }
  return new Request(request, { headers });
}

/** Pure header builder for cookie-less API/SCIM upstream proxy requests. */
export function buildWorkerProofHeaders(request: Request, proof: string | null): Record<string, string> {
  if (!proof) return {};
  const ip = request.headers.get("cf-connecting-ip")?.trim();
  return { [WORKER_PROOF_HEADER]: proof, ...(ip ? { [WORKER_CLIENT_IP_HEADER]: ip } : {}) };
}

/**
 * Copies a browser request for Convex: drops any proof or IP header the
 * browser sent, then adds the real ones. Cloudflare sets cf-connecting-ip on
 * requests that reach the Worker, and a browser cannot override it there.
 */
export async function withWorkerProof(request: Request): Promise<Request> {
  return applyWorkerProof(request, await workerProof());
}

/** The proof and visitor IP headers alone, for a proxy that builds its own request (no cookies). */
export async function workerProofHeaders(request: Request): Promise<Record<string, string>> {
  return buildWorkerProofHeaders(request, await workerProof());
}
