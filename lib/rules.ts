// Pure rules shared by Convex functions, scripts, and tests. No framework imports.
import type { ConstraintResult, FitCategory } from "./contracts";

/** Collapse whitespace and unify quote characters so a copied quote matches its source. */
export function normalizeText(text: string): string {
  return text
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/ /g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** True when the quote occurs in the source after normalization. Proves existence, not support. */
export function quoteExists(quote: string | null, source: string | null): boolean {
  if (!quote || !source) return false;
  const q = normalizeText(quote).replace(/^["'.\s]+|["'.\s]+$/g, "");
  if (q.length < 4) return false;
  return normalizeText(source).includes(q);
}

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const PHONE = /(\+?\d[\d\s().-]{7,}\d)/;
const URL_RE = /https?:\/\//i;
const STREET = /\b\d{1,5}\s+\w+\s+(st|street|ave|avenue|rd|road|blvd|lane|ln|dr|drive)\b/i;

/**
 * Check an outbound public query. Returns null when allowed, or the reason it was rejected.
 * This is a field-level guard for known identifiers, not a guarantee against every disclosure.
 */
export function guardQuery(query: string, blockedTerms: string[]): string | null {
  const q = query.trim();
  if (q.length < 3) return "Query is empty";
  if (q.length > 300) return "Query is longer than 300 characters";
  if (EMAIL.test(q)) return "Contains an email address";
  if (PHONE.test(q)) return "Contains a phone number";
  if (URL_RE.test(q)) return "Contains a URL";
  if (STREET.test(q)) return "Contains a street address";
  const lower = normalizeText(q);
  for (const term of blockedTerms) {
    const t = normalizeText(term);
    if (t.length >= 2 && new RegExp(`(^|\\W)${escapeRegExp(t)}($|\\W)`).test(lower)) {
      return `Contains blocked term "${term}"`;
    }
  }
  return null;
}

/** True when the text contains the term as a whole word or phrase, ignoring case and typographic variants. */
export function mentions(text: string, term: string): boolean {
  const t = normalizeText(term);
  return t.length >= 2 && new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(t)}(?![\\p{L}\\p{N}])`, "u").test(normalizeText(text));
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Normalize a URL for deduplication. Keeps path and query, drops fragment, "www.", and trailing slash. */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    const path = u.pathname.replace(/\/+$/, "") || "";
    const params = [...u.searchParams.entries()]
      .filter(([k]) => !/^utm_|^ref$|^sort$/.test(k))
      .sort(([a], [b]) => a.localeCompare(b));
    const query = params.length ? "?" + new URLSearchParams(params).toString() : "";
    return `${host}${path}${query}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

export type SearchHit = { url: string; title: string | null; snippet: string | null; provider: string; query: string; rank: number; author?: string | null; publishedAt?: string | null; avatarUrl?: string | null; profileUrl?: string | null };
export type MergedSource = {
  url: string;
  normalizedUrl: string;
  title: string | null;
  snippet: string | null;
  hits: { provider: string; query: string; rank: number }[];
};

/** Merge hits by normalized URL. Keeps every provider/query attribution. */
export function mergeHits(hits: SearchHit[]): MergedSource[] {
  const byUrl = new Map<string, MergedSource>();
  for (const h of hits) {
    const key = normalizeUrl(h.url);
    const existing = byUrl.get(key);
    if (existing) {
      existing.hits.push({ provider: h.provider, query: h.query, rank: h.rank });
      if (!existing.title && h.title) existing.title = h.title;
      if ((!existing.snippet || existing.snippet.length < 40) && h.snippet) existing.snippet = h.snippet;
    } else {
      byUrl.set(key, {
        url: h.url,
        normalizedUrl: key,
        title: h.title,
        snippet: h.snippet,
        hits: [{ provider: h.provider, query: h.query, rank: h.rank }],
      });
    }
  }
  return [...byUrl.values()];
}

/** Order merged sources for model review: more distinct queries, then providers, then best rank. */
export function scoreSource(s: MergedSource): number {
  const queries = new Set(s.hits.map((h) => h.query)).size;
  const providers = new Set(s.hits.map((h) => h.provider)).size;
  const bestRank = Math.min(...s.hits.map((h) => h.rank));
  // Social and login-walled pages rarely return readable conditions, so they are read last.
  const host = s.normalizedUrl.split("/")[0];
  const walled = WALLED_HOSTS.some((w) => host === w || host.endsWith(`.${w}`));
  return queries * 3 + providers - bestRank * 0.25 - (walled ? 8 : 0);
}

const WALLED_HOSTS = ["facebook.com", "instagram.com", "x.com", "twitter.com", "tiktok.com", "linkedin.com", "pinterest.com", "youtube.com"];

/**
 * Fit category from constraint results.
 * A hard conflict means not a fit. A hard unknown caps the option at possible fit.
 */
export function fitFromConstraints(
  proposed: FitCategory,
  results: { constraint: string; result: ConstraintResult }[],
  hardLabels: string[],
): { fit: FitCategory; hardConflict: string | null } {
  const isHard = (c: string) => hardLabels.some((h) => normalizeText(c).includes(normalizeText(h)) || normalizeText(h).includes(normalizeText(c)));
  const conflict = results.find((r) => r.result === "conflicts" && isHard(r.constraint));
  if (conflict) return { fit: "not_a_fit", hardConflict: conflict.constraint };
  const hardUnknown = results.some((r) => r.result === "unknown" && isHard(r.constraint));
  if (hardUnknown && proposed === "strong_fit") return { fit: "possible_fit", hardConflict: null };
  return { fit: proposed, hardConflict: null };
}

export const FIT_ORDER: Record<FitCategory, number> = { strong_fit: 0, possible_fit: 1, not_a_fit: 2 };

/** True when most letters are Latin script. Used to keep people results readable for an English-speaking demo. */
export function mostlyLatin(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return false;
  const latin = letters.filter((ch) => /\p{Script=Latin}/u.test(ch)).length;
  return latin / letters.length >= 0.7;
}

const PRIVATE_NAME = /^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i;

/** True when an IPv4 or IPv6 address is loopback, private, link-local, carrier-grade NAT, multicast, or reserved. */
export function privateAddress(ip: string): boolean {
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b, c] = [Number(v4[1]), Number(v4[2]), Number(v4[3])];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) || // protocol assignments and a documentation range
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) || // documentation ranges, never routed
      (a === 203 && b === 0 && c === 113)
    );
  }
  const v6 = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (!v6.includes(":")) return true; // not an address Relay understands
  const mapped = v6.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mapped) return privateAddress(mapped[1]);
  // Unspecified, loopback, IPv4-mapped in hex, unique local, link-local, and multicast.
  return v6 === "::" || v6 === "::1" || v6.startsWith("::ffff:") || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith("ff");
}

/**
 * Check a webhook URL a member or their agent supplied. Returns null when Relay may call it, or the reason it may not.
 * Relay sends it an authorization key, so it must be HTTPS, and it must not point at a private network.
 * This check reads the URL only. convex/delivery.ts also checks the addresses the name resolves to before each call.
 */
export function safeWebhookUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return "The webhook is not a valid URL";
  }
  if (u.protocol !== "https:") return "The webhook must use https";
  if (u.username || u.password) return "The webhook URL must not contain a username or password";
  const host = u.hostname.replace(/\.$/, ""); // a trailing dot names the same host
  const literal = /^[\d.]+$/.test(host) || host.startsWith("[");
  if (PRIVATE_NAME.test(host) || !host.includes(".") || (literal && privateAddress(host))) return "The webhook must be a public address";
  if (url.length > 2000) return "The webhook URL is too long";
  return null;
}

const ID_EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const ID_LINK = /\b(?:https?:\/\/|www\.)\S+/gi;
const ID_HANDLE = /(?<![\w@.])@\w{2,}/g; // emails are removed first, so what is left with an @ is a handle
const ID_PHONE = /\+?\d[\d\s().-]{7,}\d/g; // removed when it holds eight or more digits and is not a range of years
const YEAR_RANGE = /^(19|20)\d{2}\s*[-.]?\s*(19|20)\d{2}$/;

// Chinese, Japanese, Korean, and Thai are written without spaces between words, so a name in one of these scripts
// has no boundary to look for, and a Latin term can sit directly against their letters.
const UNSPACED = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}";
const WORD_CHAR = `(?![${UNSPACED}])[\\p{L}\\p{N}]`;

/** Matches a term as a whole word. A term in an unspaced script is matched wherever it occurs. */
function wholeTerm(term: string, flags: string): RegExp {
  const body = escapeRegExp(term);
  return new RegExp(new RegExp(`[${UNSPACED}]`, "u").test(term) ? body : `(?<!${WORD_CHAR})${body}(?!${WORD_CHAR})`, flags);
}

/**
 * Removes what could identify a member from text another member reads before both accept: emails, links,
 * handles, phone numbers, and the terms given, such as the member's name and the names their agent marked as private.
 */
export function scrubIdentifiers(text: string, terms: string[] = [], exactCase: string[] = []): string {
  let out = text.replace(ID_EMAIL, "[removed]").replace(ID_LINK, "[removed]").replace(ID_HANDLE, "[removed]").replace(ID_PHONE, (m) => (m.replace(/\D/g, "").length >= 8 && !YEAR_RANGE.test(m.trim()) ? "[removed]" : m));
  for (const term of terms) {
    const t = term.trim();
    if (t.length < 3) continue;
    out = out.replace(wholeTerm(t, "giu"), "[removed]");
  }
  // A single name can also be an everyday word, such as Will or Grace, so it is removed only as written.
  for (const term of exactCase) {
    const t = term.trim();
    if (t.length >= 2) out = out.replace(wholeTerm(t, "gu"), "[removed]");
  }
  return out;
}

const SENSITIVE_PATTERNS: [category: string, pattern: RegExp][] = [
  ["health", /\b(diagnos\w*|therap(y|ist)|depress\w*|anxiety|cancer|chemo\w*|surgery|rehab|addiction|disorder|medication|pregnan\w*|miscarriage|fertility|ivf|disabilit\w*|chronic (pain|illness)|mental health|suicid\w*)\b/i],
  ["money_trouble", /\b(debt|bankrupt\w*|evict\w*|foreclos\w*|overdue (rent|bills?)|can'?t (pay|afford) (rent|bills)|behind on (rent|payments)|payday loan|collections agency)\b/i],
  ["relationships", /\b(divorce\w*|break-?up|custody|my (ex|affair)|cheat(ed|ing) on|marriage (trouble|counsel\w*)|dating (again|app)|estranged)\b/i],
  ["housing", /\b(homeless\w*|evict\w*|couch.?surf\w*|lost my (apartment|home|housing)|shelter bed)\b/i],
];

/**
 * A second check behind the model's own sensitivity flag: words that mark a card as about a private matter.
 * Returns the category, or null. It catches plain wording only, so the model's flag stays the main signal.
 */
export function sensitiveTopic(text: string): string | null {
  for (const [category, pattern] of SENSITIVE_PATTERNS) if (pattern.test(text)) return category;
  return null;
}
