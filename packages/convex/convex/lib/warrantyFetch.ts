/**
 * Manufacturer warranty API clients for Dell TechDirect v5, Lenovo eSupport
 * WebAPI v2.5, and HP Warranty API v2 (#143). Parsers are exported separately
 * so they can be unit-tested without network calls.
 */
import { normalizeSerial, type WarrantyProvider } from "@itam/shared";
import { outboundFetch } from "./outbound";

export type DellWarrantyRuntime = {
  provider: "dell";
  clientId: string;
  clientSecret: string;
};

export type LenovoWarrantyRuntime = {
  provider: "lenovo";
  clientId: string;
};

export type HpWarrantyRuntime = {
  provider: "hp";
  apiKey: string;
  apiSecret: string;
  countryCode: string;
};

export type WarrantyRuntime = DellWarrantyRuntime | LenovoWarrantyRuntime | HpWarrantyRuntime;

export type WarrantyLookupResult = {
  serial: string;
  found: boolean;
  expiresAt: number | null;
  coverage: string | null;
};

type EntitlementCandidate = {
  expiresAt: number;
  coverage: string | null;
  /** Higher rank breaks ties when two entitlements share the same end date. */
  rank: number;
};

const COVERAGE_MAX = 160;
const DELL_BATCH_SIZE = 100;
const HP_BATCH_SIZE = 50;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function cleanText(value: unknown, max = COVERAGE_MAX): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function isCanceledStatus(value: unknown): boolean {
  const text = cleanText(value, 40)?.toLowerCase() ?? "";
  return text === "canceled" || text === "cancelled" || text === "void" || text === "invalid";
}

/**
 * Parses a vendor date string (ISO 8601 date or timestamp, or MM/DD/YYYY) into
 * UTC midnight milliseconds so it aligns with Nidus's UTC date fields.
 */
export function parseWarrantyDate(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const d = new Date(raw);
    const year = d.getUTCFullYear();
    if (year < 1990 || year > 2100) return null;
    return Date.UTC(year, d.getUTCMonth(), d.getUTCDate());
  }
  const text = cleanText(raw, 64);
  if (!text) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const ms = Date.UTC(year, month - 1, day);
    const check = new Date(ms);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
      return null;
    }
    return ms;
  }
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (slash) {
    const month = Number(slash[1]);
    const day = Number(slash[2]);
    const year = Number(slash[3]);
    if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    return Date.UTC(year, month - 1, day);
  }
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return null;
  const d = new Date(parsed);
  const year = d.getUTCFullYear();
  if (year < 1990 || year > 2100) return null;
  return Date.UTC(year, d.getUTCMonth(), d.getUTCDate());
}

function pickBestEntitlement(candidates: EntitlementCandidate[]): { expiresAt: number; coverage: string | null } | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((left, right) => {
    if (right.expiresAt !== left.expiresAt) return right.expiresAt - left.expiresAt;
    if (right.rank !== left.rank) return right.rank - left.rank;
    return (right.coverage?.length ?? 0) - (left.coverage?.length ?? 0);
  });
  const best = sorted[0]!;
  return { expiresAt: best.expiresAt, coverage: best.coverage };
}

function coverageRank(coverage: string | null, kind: string | null): number {
  const combined = `${kind ?? ""} ${coverage ?? ""}`.toLowerCase();
  if (combined.includes("battery") || combined.includes("sealed")) return 0;
  if (combined.includes("prosupport plus") || combined.includes("premier") || combined.includes("care pack")) return 4;
  if (combined.includes("prosupport") || combined.includes("upgrade") || combined.includes("onsite")) return 3;
  if (combined.includes("extended") || combined.includes("enhanced")) return 2;
  return 1;
}

function encodeBasicAuth(user: string, pass: string): string {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/* ------------------------------------ Dell ------------------------------------ */

export function parseDellWarranties(body: unknown, requestedSerials: string[]): WarrantyLookupResult[] {
  const rows = Array.isArray(body) ? body : asRecord(body) ? [body] : [];
  const bySerial = new Map<string, { expiresAt: number; coverage: string | null }>();
  for (const row of rows) {
    const item = asRecord(row);
    if (!item || item.invalid === true) continue;
    const tag = cleanText(item.serviceTag, 120);
    if (!tag) continue;
    const entitlements = Array.isArray(item.entitlements) ? item.entitlements : [];
    const candidates: EntitlementCandidate[] = [];
    for (const raw of entitlements) {
      const entry = asRecord(raw);
      if (!entry || isCanceledStatus(entry.entitlementType)) continue;
      const expiresAt = parseWarrantyDate(entry.endDate);
      if (expiresAt === null) continue;
      const description =
        cleanText(entry.serviceLevelDescription) ??
        cleanText(entry.entitlementType) ??
        cleanText(entry.serviceLevelCode);
      const kind = cleanText(entry.entitlementType, 60);
      candidates.push({
        expiresAt,
        coverage: description,
        rank: coverageRank(description, kind),
      });
    }
    const best = pickBestEntitlement(candidates);
    if (best) {
      bySerial.set(normalizeSerial(tag), best);
    }
  }
  return requestedSerials.map((serial) => {
    const hit = bySerial.get(normalizeSerial(serial));
    return hit
      ? { serial, found: true, expiresAt: hit.expiresAt, coverage: hit.coverage }
      : { serial, found: false, expiresAt: null, coverage: null };
  });
}

export async function fetchDellWarranties(
  config: DellWarrantyRuntime,
  serials: string[],
  fetchImpl: typeof fetch = outboundFetch,
): Promise<WarrantyLookupResult[]> {
  if (serials.length === 0) return [];
  const tokenRes = await fetchImpl("https://apigtwb2c.us.dell.com/auth/oauth/v2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`Dell token request failed (${tokenRes.status}).`);
  }
  const tokenBody = asRecord(await tokenRes.json());
  const accessToken = cleanText(tokenBody?.access_token, 4096);
  if (!accessToken) {
    throw new Error("Dell token request failed (no access token).");
  }
  const results: WarrantyLookupResult[] = [];
  for (let i = 0; i < serials.length; i += DELL_BATCH_SIZE) {
    const batch = serials.slice(i, i + DELL_BATCH_SIZE);
    const url = `https://apigtwb2c.us.dell.com/PROD/sbil/eapi/v5/asset-entitlements?servicetags=${encodeURIComponent(batch.join(","))}`;
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`Dell warranty lookup failed (${res.status}).`);
    }
    results.push(...parseDellWarranties(await res.json(), batch));
  }
  return results;
}

/* ----------------------------------- Lenovo ----------------------------------- */

export function parseLenovoWarranty(body: unknown, serial: string): WarrantyLookupResult {
  const root = Array.isArray(body) ? asRecord(body[0]) : asRecord(body);
  const rawList = root?.Warranty ?? root?.warranty ?? root?.Entitlements ?? root?.entitlements;
  const rows = Array.isArray(rawList) ? rawList : [];
  const candidates: EntitlementCandidate[] = [];
  for (const raw of rows) {
    const entry = asRecord(raw);
    if (!entry || isCanceledStatus(entry.Status ?? entry.status)) continue;
    const expiresAt = parseWarrantyDate(entry.End ?? entry.end ?? entry.EndDate ?? entry.endDate);
    if (expiresAt === null) continue;
    const coverage =
      cleanText(entry.Name ?? entry.name) ??
      cleanText(entry.Description ?? entry.description) ??
      cleanText(entry.Type ?? entry.type);
    const kind = cleanText(entry.Type ?? entry.type, 60);
    candidates.push({
      expiresAt,
      coverage,
      rank: coverageRank(coverage, kind),
    });
  }
  const best = pickBestEntitlement(candidates);
  return best
    ? { serial, found: true, expiresAt: best.expiresAt, coverage: best.coverage }
    : { serial, found: false, expiresAt: null, coverage: null };
}

export async function fetchLenovoWarranties(
  config: LenovoWarrantyRuntime,
  serials: string[],
  fetchImpl: typeof fetch = outboundFetch,
): Promise<WarrantyLookupResult[]> {
  const results: WarrantyLookupResult[] = [];
  for (const serial of serials) {
    const url = `https://supportapi.lenovo.com/V2.5/Warranty?Serial=${encodeURIComponent(serial)}`;
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { ClientId: config.clientId, Accept: "application/json" },
    });
    if (res.status === 404) {
      results.push({ serial, found: false, expiresAt: null, coverage: null });
      continue;
    }
    if (!res.ok) {
      throw new Error(`Lenovo warranty lookup failed (${res.status}).`);
    }
    results.push(parseLenovoWarranty(await res.json(), serial));
  }
  return results;
}

/* ------------------------------------- HP ------------------------------------- */

export function parseHpWarranties(body: unknown, requestedSerials: string[]): WarrantyLookupResult[] {
  const root = asRecord(body);
  const rows = Array.isArray(body)
    ? body
    : Array.isArray(root?.queries)
      ? root.queries
      : Array.isArray(root?.results)
        ? root.results
        : Array.isArray(root?.warrantyResultList)
          ? root.warrantyResultList
          : root
            ? [root]
            : [];
  const bySerial = new Map<string, { expiresAt: number; coverage: string | null }>();
  for (const row of rows) {
    const item = asRecord(row);
    if (!item) continue;
    const sn = cleanText(item.sn ?? item.serialNumber ?? item.serial, 120);
    const rawOffers =
      item.offers ??
      item.warrantyResultList ??
      item.entitlements ??
      asRecord(item.productWarrantyDetailsVO)?.warrantyResultList;
    const offers = Array.isArray(rawOffers) ? rawOffers : item.endDate || item.obligationEndDate ? [item] : [];
    const candidates: EntitlementCandidate[] = [];
    for (const raw of offers) {
      const offer = asRecord(raw);
      if (!offer || isCanceledStatus(offer.status ?? offer.warrantyStatus)) continue;
      const expiresAt = parseWarrantyDate(
        offer.serviceObligationLineItemEndDate ??
          offer.obligationEndDate ??
          offer.endDate ??
          offer.warrantyEndDate,
      );
      if (expiresAt === null) continue;
      const coverage =
        cleanText(offer.offerDescription) ??
        cleanText(offer.serviceLevelDescription) ??
        cleanText(offer.warrantyType) ??
        cleanText(offer.type);
      const kind = cleanText(offer.warrantyType ?? offer.type, 60);
      candidates.push({
        expiresAt,
        coverage,
        rank: coverageRank(coverage, kind),
      });
    }
    const best = pickBestEntitlement(candidates);
    const key = sn
      ? normalizeSerial(sn)
      : requestedSerials.length === 1
        ? normalizeSerial(requestedSerials[0]!)
        : null;
    if (best && key) {
      bySerial.set(key, best);
    }
  }
  return requestedSerials.map((serial) => {
    const hit = bySerial.get(normalizeSerial(serial));
    return hit
      ? { serial, found: true, expiresAt: hit.expiresAt, coverage: hit.coverage }
      : { serial, found: false, expiresAt: null, coverage: null };
  });
}

export async function fetchHpWarranties(
  config: HpWarrantyRuntime,
  serials: string[],
  fetchImpl: typeof fetch = outboundFetch,
): Promise<WarrantyLookupResult[]> {
  if (serials.length === 0) return [];
  const tokenRes = await fetchImpl("https://warranty.api.hp.com/oauth/v1/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${encodeBasicAuth(config.apiKey, config.apiSecret)}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({ grant_type: "client_credentials" }),
  });
  if (!tokenRes.ok) {
    throw new Error(`HP token request failed (${tokenRes.status}).`);
  }
  const tokenBody = asRecord(await tokenRes.json());
  const accessToken = cleanText(tokenBody?.access_token, 4096);
  if (!accessToken) {
    throw new Error("HP token request failed (no access token).");
  }
  const results: WarrantyLookupResult[] = [];
  for (let i = 0; i < serials.length; i += HP_BATCH_SIZE) {
    const batch = serials.slice(i, i + HP_BATCH_SIZE);
    const res = await fetchImpl("https://warranty.api.hp.com/productwarranty/v2/queries", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(batch.map((sn) => ({ sn, cc: config.countryCode }))),
    });
    if (!res.ok) {
      throw new Error(`HP warranty lookup failed (${res.status}).`);
    }
    results.push(...parseHpWarranties(await res.json(), batch));
  }
  return results;
}

/* ---------------------------------- Dispatch ---------------------------------- */

export async function fetchWarranties(
  runtime: WarrantyRuntime,
  serials: string[],
  fetchImpl: typeof fetch = outboundFetch,
): Promise<WarrantyLookupResult[]> {
  if (runtime.provider === "dell") return await fetchDellWarranties(runtime, serials, fetchImpl);
  if (runtime.provider === "lenovo") return await fetchLenovoWarranties(runtime, serials, fetchImpl);
  return await fetchHpWarranties(runtime, serials, fetchImpl);
}

/** Deterministic fixture results for local dev preview and dry-run tests. */
export function sampleWarrantyResults(
  provider: WarrantyProvider,
  serials: string[],
  now = Date.now(),
): WarrantyLookupResult[] {
  const dayMs = 24 * 60 * 60 * 1000;
  const todayUtc = new Date(now);
  const baseUtc = Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), todayUtc.getUTCDate());
  const defaultCoverage: Record<WarrantyProvider, string> = {
    dell: "ProSupport Plus",
    lenovo: "3Y Premier Support",
    hp: "HP Care Pack Next Business Day Onsite",
  };
  return serials.map((serial) => {
    const upper = serial.toUpperCase();
    if (upper.includes("MISSING") || upper.includes("UNKNOWN")) {
      return { serial, found: false, expiresAt: null, coverage: null };
    }
    if (upper.includes("EXPIRED")) {
      return { serial, found: true, expiresAt: baseUtc - 30 * dayMs, coverage: defaultCoverage[provider] };
    }
    if (upper.includes("EXPIRING")) {
      return { serial, found: true, expiresAt: baseUtc + 14 * dayMs, coverage: defaultCoverage[provider] };
    }
    return { serial, found: true, expiresAt: baseUtc + 540 * dayMs, coverage: defaultCoverage[provider] };
  });
}
