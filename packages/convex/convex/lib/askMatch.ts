/**
 * Forgiving text matching for Ask Nidus queries.
 *
 * Handles possessives ("Mary's" / "Mary’s" / "Jon's"), punctuation differences
 * ("St. Mary's" vs "St Marys" vs "PRJ-2026"), plurals ("laptops" vs "laptop",
 * "switches" vs "switch", "batteries" vs "battery"), partial words, multi-word
 * out-of-order fragments across combined fields, and minor typos.
 */

const GENERIC_FILLER_BY_CONTEXT: Record<string, ReadonlySet<string>> = {
  projects: new Set(["project", "projects", "initiative", "rollout"]),
  assets: new Set(["asset", "assets", "device", "devices", "equipment", "item", "items", "hardware"]),
  purchases: new Set(["asset", "assets", "device", "devices", "equipment", "purchase", "purchases"]),
  warranties: new Set(["asset", "assets", "device", "devices", "warranty", "warranties"]),
  refresh: new Set(["asset", "assets", "device", "devices", "equipment", "refresh", "replacement"]),
  repairs: new Set(["repair", "repairs", "maintenance", "ticket", "tickets"]),
  stock: new Set(["stock", "inventory", "supply", "supplies", "item", "items"]),
  lowStock: new Set(["stock", "inventory", "supply", "supplies", "item", "items"]),
  licenses: new Set(["license", "licenses", "licence", "licences", "software", "subscription", "subscriptions", "app", "apps"]),
  unused: new Set(["license", "licenses", "software", "subscription", "subscriptions", "seat", "seats"]),
  contracts: new Set(["contract", "contracts", "agreement", "agreements"]),
  loaners: new Set(["loaner", "loaners", "loan", "loans", "device", "devices"]),
  location: new Set(["office", "offices", "location", "locations", "site", "sites", "building", "branch"]),
  holder: new Set(["user", "person", "employee", "owner", "assignee", "holder"]),
  project: new Set(["project", "projects"]),
};

const COMMON_STOP_WORDS = new Set(["the", "a", "an", "of", "for", "at", "in", "on", "to"]);

/** Normalize diacritics, smart quotes, possessives and punctuation into clean lowercase text. */
export function normalizeAskText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`´]/g, "'")
    // Strip possessive "'s" (e.g. "mary's" -> "mary", "jon's" -> "jon") and trailing plural possessive "s'" -> "s".
    .replace(/\b([a-z0-9]+)'s\b/g, "$1")
    .replace(/\b([a-z0-9]+s)'(?=\s|$|[^a-z0-9])/g, "$1")
    // Collapse remaining apostrophes inside words ("o'brien" -> "obrien").
    .replace(/([a-z0-9])'([a-z0-9])/g, "$1$2")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Light English singularizer so "laptops"/"switches"/"batteries"/"marys" align with singulars. */
export function stemToken(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith("ies") && token.length > 4) return token.slice(0, -3) + "y";
  if (/(ches|shes|xes|zes|ses)$/.test(token) && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us") && !token.endsWith("is")) {
    return token.slice(0, -1);
  }
  return token;
}

export function tokenizeAskText(value: string): string[] {
  const norm = normalizeAskText(value);
  if (!norm) return [];
  return norm.split(" ").filter(Boolean);
}

/** Damerau-Levenshtein distance with an early cutoff for fast typo tolerance. */
function editDistanceWithin(a: string, b: string, max: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > max) return max + 1;
  if (a === b) return 0;
  const prev2 = Array.from({ length: n + 1 }, () => 0);
  const prev = Array.from({ length: n + 1 }, (_, j) => j);
  const curr = Array.from({ length: n + 1 }, () => 0);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, prev2[j - 2]! + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > max) return max + 1;
    for (let j = 0; j <= n; j++) {
      prev2[j] = prev[j]!;
      prev[j] = curr[j]!;
    }
  }
  return prev[n]!;
}

/**
 * Score how well one query token matches a single candidate token.
 * Returns 0 for no match, or a positive score (higher = stronger match).
 */
function scoreTokenMatch(queryRaw: string, candRaw: string): number {
  if (candRaw === queryRaw) return 100;
  const q = stemToken(queryRaw);
  const c = stemToken(candRaw);
  if (c === q) return 95;
  if (q.length >= 2 && c.startsWith(q)) return 85;
  if (queryRaw.length >= 2 && candRaw.startsWith(queryRaw)) return 85;
  if (q.length >= 3 && (candRaw.includes(q) || c.includes(q))) return 70;
  // Reverse prefix only when candidate is a full meaningful word prefix of a longer query token? No, avoid false matches.
  // Allow 1-character typo (insert/delete/substitute/transpose) for tokens >= 5 chars, or 2 for >= 8 chars.
  const maxDist = q.length >= 8 ? 2 : q.length >= 5 ? 1 : 0;
  if (maxDist > 0) {
    const dist = Math.min(editDistanceWithin(q, c, maxDist), editDistanceWithin(queryRaw, candRaw, maxDist));
    if (dist <= maxDist) return dist === 1 ? 60 : 45;
  }
  return 0;
}

/**
 * Strip context-specific filler words (like "project" when searching projects, or
 * "office" when searching locations) and common stop words when meaningful words remain.
 */
function meaningfulQueryTokens(tokens: string[], context?: string): string[] {
  const filler = context ? GENERIC_FILLER_BY_CONTEXT[context] : undefined;
  const withoutFiller = filler ? tokens.filter((t) => !filler.has(t)) : tokens;
  const base = withoutFiller.length > 0 ? withoutFiller : tokens;
  const withoutStop = base.filter((t) => !COMMON_STOP_WORDS.has(t));
  return withoutStop.length > 0 ? withoutStop : base;
}

/**
 * Match a query string against one or more candidate text fields.
 * Returns a relevance score (> 0 when matched, 0 when not matched).
 * Empty queries always return 1 (no filter applied).
 */
export function matchAskField(fields: string | readonly string[], query: string, context?: string): number {
  const rawQuery = query.trim();
  if (!rawQuery) return 1;
  const queryTokens = meaningfulQueryTokens(tokenizeAskText(rawQuery), context);
  if (queryTokens.length === 0) return 1;

  const list = typeof fields === "string" ? [fields] : fields;
  const combinedNorm = list.map(normalizeAskText).filter(Boolean).join(" ");
  if (!combinedNorm) return 0;

  const candTokens = combinedNorm.split(" ").filter(Boolean);
  if (candTokens.length === 0) return 0;

  // Fast boost for direct normalized phrase containment (after possessive/punctuation cleanup).
  const queryPhrase = queryTokens.join(" ");
  const phraseBoost = combinedNorm.includes(queryPhrase) ? 25 : 0;

  // Compound-word check ("macbook" vs "mac book", "thinkpad" vs "think pad").
  const compactQuery = queryTokens.join("");
  const compactCand = candTokens.join("");
  if (compactQuery.length >= 4 && compactCand.includes(compactQuery)) {
    return 90 + phraseBoost;
  }

  let total = 0;
  for (const qt of queryTokens) {
    let best = 0;
    for (const ct of candTokens) {
      const s = scoreTokenMatch(qt, ct);
      if (s > best) best = s;
      if (best === 100) break;
    }
    if (best === 0) return 0;
    total += best;
  }
  return Math.round(total / queryTokens.length) + phraseBoost;
}

/**
 * Partial token overlap fallback when a multi-word search has no full match
 * (e.g. searching "St. Mary's Building" when the record is "St. Mary's Move").
 * Requires at least one meaningful token of length >= 3 to match.
 */
export function matchAskPartial(fields: string | readonly string[], query: string, context?: string): number {
  const rawQuery = query.trim();
  if (!rawQuery) return 0;
  const queryTokens = meaningfulQueryTokens(tokenizeAskText(rawQuery), context).filter((t) => t.length >= 3);
  if (queryTokens.length < 2) return 0;

  const list = typeof fields === "string" ? [fields] : fields;
  const combinedNorm = list.map(normalizeAskText).filter(Boolean).join(" ");
  if (!combinedNorm) return 0;
  const candTokens = combinedNorm.split(" ").filter(Boolean);
  if (candTokens.length === 0) return 0;

  let hits = 0;
  let scoreSum = 0;
  for (const qt of queryTokens) {
    let best = 0;
    for (const ct of candTokens) {
      const s = scoreTokenMatch(qt, ct);
      if (s > best) best = s;
      if (best === 100) break;
    }
    if (best > 0) {
      hits++;
      scoreSum += best;
    }
  }
  if (hits === 0) return 0;
  return Math.round((scoreSum / queryTokens.length) * (hits / queryTokens.length));
}
