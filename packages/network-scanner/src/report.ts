/**
 * Batched HTTPS reporter that pushes discovered unmanaged devices to
 * `POST https://<company>.nidus.sh/api/v1/discovery/network`.
 */
import { NETWORK_SCAN_BATCH_MAX } from "@itam/shared";
import type { ScannedDevice } from "./scan.js";

export const SCANNER_VERSION = "1.0.0";

export type ReportTotals = {
  batches: number;
  seen: number;
  upserted: number;
  flaggedAbsent: number;
  assetsLinked: number;
  assetsCreated: number;
  skipped: number;
};

export async function reportScanToNidus(args: {
  baseUrl: string;
  token: string;
  devices: ScannedDevice[];
  scannerName?: string;
  scannerVersion?: string;
  complete?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<ReportTotals> {
  const fetchFn = args.fetchImpl ?? fetch;
  const endpoint = `${args.baseUrl.replace(/\/+$/, "")}/api/v1/discovery/network`;
  const chunkSize = NETWORK_SCAN_BATCH_MAX;
  const chunks: ScannedDevice[][] = [];
  if (args.devices.length === 0) {
    chunks.push([]);
  } else {
    for (let i = 0; i < args.devices.length; i += chunkSize) {
      chunks.push(args.devices.slice(i, i + chunkSize));
    }
  }

  const totals: ReportTotals = {
    batches: 0,
    seen: 0,
    upserted: 0,
    flaggedAbsent: 0,
    assetsLinked: 0,
    assetsCreated: 0,
    skipped: 0,
  };

  for (let i = 0; i < chunks.length; i += 1) {
    const isLast = i === chunks.length - 1;
    // Only mark unseen devices absent when sending a single complete batch; multi-batch sweeps skip auto-absence so earlier chunks aren't flagged missing.
    const complete = args.complete === false ? false : chunks.length === 1 && isLast;
    const payload = {
      scannerVersion: args.scannerVersion ?? SCANNER_VERSION,
      ...(args.scannerName ? { scannerName: args.scannerName } : {}),
      complete,
      devices: chunks[i],
    };

    const res = await postWithRetry(fetchFn, endpoint, args.token, payload);
    const data = (await res.json()) as {
      ok?: boolean;
      error?: string;
      stats?: Partial<ReportTotals>;
    };
    if (!res.ok || !data.ok) {
      throw new Error(data.error ?? `Nidus API returned HTTP ${res.status}`);
    }
    totals.batches += 1;
    totals.seen += data.stats?.seen ?? 0;
    totals.upserted += data.stats?.upserted ?? 0;
    totals.flaggedAbsent += data.stats?.flaggedAbsent ?? 0;
    totals.assetsLinked += data.stats?.assetsLinked ?? 0;
    totals.assetsCreated += data.stats?.assetsCreated ?? 0;
    totals.skipped += data.stats?.skipped ?? 0;
  }

  return totals;
}

async function postWithRetry(
  fetchFn: typeof fetch,
  url: string,
  token: string,
  body: unknown,
): Promise<Response> {
  const delays = [0, 1500, 4000];
  let lastError: unknown;
  for (let attempt = 0; attempt < delays.length; attempt += 1) {
    if (delays[attempt]! > 0) {
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
    try {
      const response = await fetchFn(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: `Bearer ${token}`,
          "user-agent": `nidus-network-scanner/${SCANNER_VERSION}`,
        },
        body: JSON.stringify(body),
      });
      if (response.status === 429 || response.status >= 500) {
        if (attempt < delays.length - 1) continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt === delays.length - 1) throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Failed to reach Nidus API.");
}
