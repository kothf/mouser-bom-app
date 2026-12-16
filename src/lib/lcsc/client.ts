import { createHash, randomBytes } from 'crypto';
import type { MouserPart } from '../mouser/types';
import { MouserRateLimiter } from '../mouser/rate-limiter';
import { querySpec, specFit } from '../spec/spec';
import { alternateValueQueries } from '../value/notation';
import { isLcscMode, type LcscCredentials, type LcscEnvelope, type LcscMode, type LcscProduct } from './types';
import { isLcscPartNumber, lcscMountingType, lcscProductList, lcscTotal, normalizeLcscProduct } from './normalize';

/**
 * LCSC client (server-side only), with two ways to reach the catalog. The
 * visitor picks one in Settings:
 *
 * - "official": LCSC's own API (ips.lcsc.com), with the key and secret LCSC
 *   issues on request. Credentials come only from request headers (saved in
 *   the visitor's browser); the server holds none.
 * - "public": no key. Candidates come from jlcsearch (tscircuit's open index
 *   of the JLCPCB/LCSC catalog), then LCSC's public product page data gives
 *   LCSC's own stock, price breaks, manufacturer and parameters. Unofficial,
 *   so it may stop working if either service changes or blocks the server.
 */

const OFFICIAL_BASE = 'https://ips.lcsc.com/rest/wmsc2agent';
const JLCSEARCH_BASE = 'https://jlcsearch.tscircuit.com';
const PUBLIC_DETAIL_URL = 'https://wmsc.lcsc.com/ftps/wm/product/detail';
const USER_AGENT = 'Mozilla/5.0 (compatible; BOM-Studio/1.0)';

// How many public-mode candidates get LCSC's own data per search.
const PUBLIC_ENRICH_LIMIT = 15;

export const globalLcscRateLimiter = new MouserRateLimiter({
  maxConcurrency: 3,
  delayMs: 250,
  maxRetries: 2,
  initialRetryDelayMs: 1500,
});

function cleanCredential(raw: string | null | undefined): string {
  if (!raw) return '';
  const clean = String(raw).trim().replace(/^['"`]+|['"`]+$/g, '').trim();
  if (/^undefined$|^null$/i.test(clean)) return '';
  return clean;
}

export function resolveLcscRequest(headers: Headers): { mode: LcscMode; creds: LcscCredentials } {
  const mode = headers.get('x-lcsc-mode');
  return {
    mode: isLcscMode(mode) ? mode : 'public',
    creds: {
      key: cleanCredential(headers.get('x-lcsc-key')),
      secret: cleanCredential(headers.get('x-lcsc-secret')),
    },
  };
}

/** LCSC's documented signature: sha1("key=..&nonce=..&secret=..&timestamp=.."). */
export function lcscSignature(key: string, nonce: string, secret: string, timestamp: string): string {
  return createHash('sha1').update(`key=${key}&nonce=${nonce}&secret=${secret}&timestamp=${timestamp}`).digest('hex');
}

function signedParams(creds: LcscCredentials): Record<string, string> {
  const nonce = randomBytes(8).toString('hex'); // 16 characters
  const timestamp = String(Math.floor(Date.now() / 1000));
  return { key: creds.key, nonce, timestamp, signature: lcscSignature(creds.key, nonce, creds.secret, timestamp) };
}

const MISSING_CREDENTIALS =
  'LCSC API key and secret are not configured. Please add them in Settings, or switch LCSC to the no-key mode.';

const OFFICIAL_ERRORS: Record<number, string> = {
  403: 'LCSC refused this server: its IP address is not whitelisted for your API key',
  5002: 'LCSC refused this server: its IP address is not whitelisted for your API key',
  5003: 'LCSC API access is not enabled for this key',
  4002: 'LCSC API key is disabled or not found',
  4003: 'LCSC rejected the request time (timestamp expired); check the server clock',
  4005: 'LCSC rejected the signature: check the LCSC API secret in Settings',
  429: 'Too many requests to the LCSC API this minute (rate limited)',
  430: 'LCSC API daily request quota exceeded (rate limit)',
};

async function officialRequest<T>(creds: LcscCredentials, path: string, query: Record<string, string>): Promise<T | null> {
  return globalLcscRateLimiter.schedule(async () => {
    // Signed fresh for every attempt: LCSC refuses timestamps over 60 s old.
    const auth = signedParams(creds);
    const url = `${OFFICIAL_BASE}${path}?${new URLSearchParams({ ...query, ...auth }).toString()}`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json', ...auth },
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 429) {
      const err = new Error(OFFICIAL_ERRORS[429]);
      (err as { status?: number }).status = 429;
      throw err;
    }
    const text = await res.text();
    let data: LcscEnvelope<T> | null = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new Error(`Invalid response from LCSC API (HTTP ${res.status})`);
    }
    const code = Number(data?.code ?? res.status);
    if (!res.ok || data?.success === false || (code && code !== 200)) {
      if (code === 404 || res.status === 404) return null;
      const msg = data?.message || data?.msg;
      // "Dealer does not exist." is LCSC's answer to an unknown key.
      const known =
        OFFICIAL_ERRORS[code] ||
        OFFICIAL_ERRORS[res.status] ||
        (/dealer|key/i.test(msg || '') ? 'LCSC API key was rejected' : undefined);
      throw new Error(known ? `${known}${msg ? ` (${msg})` : ''}` : msg || `LCSC API responded with HTTP ${res.status}`);
    }
    return (data?.result ?? null) as T | null;
  });
}

// ---- Public (no-key) mode -------------------------------------------------

export interface JlcComponent {
  lcsc?: number | string;
  mfr?: string;
  package?: string;
  description?: string;
  stock?: number | null;
}

const detailCache = new Map<string, { at: number; product: LcscProduct | null }>();
const DETAIL_TTL_MS = 15 * 60 * 1000;
const DETAIL_CACHE_MAX = 3000;

async function publicDetail(code: string): Promise<LcscProduct | null> {
  const key = code.toUpperCase();
  const cached = detailCache.get(key);
  if (cached && Date.now() - cached.at < DETAIL_TTL_MS) return cached.product;

  const product = await globalLcscRateLimiter.schedule(async () => {
    const res = await fetch(`${PUBLIC_DETAIL_URL}?productCode=${encodeURIComponent(key)}`, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 429) {
      const err = new Error('Too many requests to LCSC (rate limited)');
      (err as { status?: number }).status = 429;
      throw err;
    }
    if (!res.ok) throw new Error(`LCSC product lookup failed (HTTP ${res.status})`);
    let data: LcscEnvelope<LcscProduct> | null = null;
    try {
      data = (await res.json()) as LcscEnvelope<LcscProduct>;
    } catch {
      throw new Error('LCSC product lookup returned no data (the server may be blocked by LCSC)');
    }
    return data?.result && typeof data.result === 'object' && data.result.productCode ? data.result : null;
  });

  if (detailCache.size >= DETAIL_CACHE_MAX) {
    const oldest = detailCache.keys().next().value;
    if (oldest) detailCache.delete(oldest);
  }
  detailCache.set(key, { at: Date.now(), product });
  return product;
}

// The jlcsearch index answers 503 now and then under load; a retry a moment later works.
const jlcRateLimiter = new MouserRateLimiter({ maxConcurrency: 2, delayMs: 200, maxRetries: 3, initialRetryDelayMs: 800 });

async function jlcSearch(query: string, limit: number): Promise<JlcComponent[]> {
  const url = `${JLCSEARCH_BASE}/api/search?${new URLSearchParams({ q: query, limit: String(limit) }).toString()}`;
  return jlcRateLimiter.schedule(async () => {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 429 || res.status >= 500) {
      const err = new Error(`LCSC catalog search (jlcsearch) is busy (HTTP ${res.status}), please try again`);
      // The limiter retries 429/503 with backoff.
      (err as { status?: number }).status = res.status === 429 ? 429 : 503;
      throw err;
    }
    if (!res.ok) throw new Error(`LCSC catalog search (jlcsearch) failed with HTTP ${res.status}`);
    const data = (await res.json()) as { components?: JlcComponent[] };
    return Array.isArray(data?.components) ? data.components : [];
  });
}

function jlcCode(c: JlcComponent): string {
  const raw = String(c.lcsc ?? '').trim();
  if (!raw) return '';
  return /^c/i.test(raw) ? raw.toUpperCase() : `C${raw}`;
}

/** A rough part from the search index, used only to choose which candidates to look up. */
function roughPart(c: JlcComponent): MouserPart {
  return {
    MouserPartNumber: jlcCode(c),
    ManufacturerPartNumber: c.mfr || '',
    Manufacturer: '',
    Description: c.description || '',
    Availability: '',
    FactoryStock: '0',
    MountingType: lcscMountingType(c.description || '', c.package || ''),
    Min: '1',
    Mult: '1',
    ProductDetailUrl: '',
    PriceBreaks: [],
  };
}

// "1/2W" -> "500mW": LCSC writes wattage in mW or W, never as a fraction.
export function lcscFriendlyQuery(query: string): string {
  return query
    .replace(/(?<![\w.])(\d+)\/(\d+)\s?W\b/gi, (_m, a: string, b: string) => {
      const mw = Math.round((Number(a) / Number(b)) * 1000);
      return mw >= 1000 && mw % 1000 === 0 ? `${mw / 1000}W` : `${mw}mW`;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

const NON_KIND_WORDS = new Set(['through', 'hole', 'mount', 'surface', 'leaded']);

/**
 * Candidates worth looking up on LCSC, best first: index entries that
 * contradict a query value are left out; the rest are ordered by how many
 * asked values they show, then by the query words naming the kind of part
 * ("resistor", "electrolytic"), so a "470k resistor" does not spend its
 * lookups on 47uH inductors (marked "470K").
 */
export function choosePublicCandidates(found: JlcComponent[], keyword: string): MouserPart[] {
  const wanted = querySpec(keyword);
  const kindWords = keyword
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !/\d/.test(w) && !NON_KIND_WORDS.has(w))
    .map((w) => w.replace(/s$/, ''));
  const scored = found
    .map(roughPart)
    .filter((p) => p.MouserPartNumber)
    .map((part, index) => {
      const fit = specFit(part, wanted);
      const text = part.Description.toLowerCase();
      const kind = kindWords.filter((w) => text.includes(w)).length;
      return { part, index, missed: fit.missed.length, score: fit.matched.length * 10 + kind };
    });
  const fitting = scored.filter((s) => s.missed === 0);
  return (fitting.length > 0 ? fitting : scored)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((s) => s.part);
}

/**
 * Index queries to try in order. The jlcsearch index needs every word to
 * match, so words like "electrolytic" or a wattage written another way can
 * find nothing; then the value words alone, and finally the main value, are
 * tried. Spec matching still drops parts with a wrong value, voltage or wattage.
 */
export function publicQueryVariants(keyword: string): string[] {
  const friendly = lcscFriendlyQuery(keyword);
  const hint = /\bthrough hole\b/i.test(friendly) ? 'Through Hole' : /\bsmd\b/i.test(friendly) ? 'SMD' : '';
  const values = friendly.split(' ').filter((w) => /\d/.test(w));
  const withHint = (words: string[]) => [...words, hint].filter(Boolean).join(' ');
  const variants = [
    friendly,
    withHint(values),
    values.join(' '),
    withHint(values.slice(0, 1)),
    values.slice(0, 1).join(' '),
  ];
  return [...new Set(variants.map((v) => v.trim()).filter(Boolean))];
}

/** Look candidates up on LCSC for live stock and prices; parts LCSC no longer lists are dropped. */
async function enrich(codes: string[]): Promise<{ parts: MouserPart[]; error?: string }> {
  let lastError: string | undefined;
  const results = await Promise.all(
    codes.map(async (code) => {
      try {
        const p = await publicDetail(code);
        return p ? normalizeLcscProduct(p, 'USD') : null;
      } catch (err) {
        lastError = (err as Error).message;
        return null;
      }
    })
  );
  const parts = results.filter((p): p is MouserPart => p !== null);
  return { parts, error: parts.length === 0 && lastError ? lastError : undefined };
}

// ---- Client ----------------------------------------------------------------

type KeywordResult = { parts: MouserPart[]; totalResults: number; exactMatches: MouserPart[]; error?: string };

export class LcscClient {
  public async searchByKeyword(
    keyword: string,
    mode: LcscMode,
    creds: LcscCredentials,
    records: number = 20,
    inStockOnly: boolean = false
  ): Promise<KeywordResult> {
    const clean = (keyword || '').trim();
    if (!clean) return { parts: [], totalResults: 0, exactMatches: [] };
    try {
      return mode === 'official'
        ? await this.officialKeyword(clean, creds, records, inStockOnly)
        : await this.publicKeyword(clean, records, inStockOnly);
    } catch (err: unknown) {
      const errMsg = (err as Error).message || 'LCSC keyword search failed';
      console.warn(`[LcscClient] Keyword search failed for "${clean}":`, errMsg);
      return { parts: [], totalResults: 0, exactMatches: [], error: errMsg };
    }
  }

  private async officialKeyword(
    keyword: string,
    creds: LcscCredentials,
    records: number,
    inStockOnly: boolean
  ): Promise<KeywordResult> {
    if (!creds.key || !creds.secret) return { parts: [], totalResults: 0, exactMatches: [], error: MISSING_CREDENTIALS };
    const search = async (q: string) => {
      const result = await officialRequest<unknown>(creds, '/search/product', {
        keyword: q,
        match_type: 'fuzzy',
        current_page: '1',
        page_size: String(Math.min(30, Math.max(1, records))),
        is_available: String(inStockOnly),
        currency: 'USD',
      });
      const parts = lcscProductList(result).map((p) => normalizeLcscProduct(p, 'USD'));
      return { parts, total: lcscTotal(result, parts.length) };
    };
    let { parts, total } = await search(keyword);
    const friendly = lcscFriendlyQuery(keyword);
    if (parts.length === 0 && friendly !== keyword) ({ parts, total } = await search(friendly));
    if (inStockOnly) parts = parts.filter((p) => Number(p.AvailabilityInStock) > 0);
    const exactMatches = parts.filter(
      (p) =>
        p.MouserPartNumber.toUpperCase() === keyword.toUpperCase() ||
        p.ManufacturerPartNumber.toUpperCase() === keyword.toUpperCase()
    );
    return { parts, totalResults: total, exactMatches };
  }

  private async publicKeyword(keyword: string, records: number, inStockOnly: boolean): Promise<KeywordResult> {
    // Take the first index query whose results show the asked value
    // (470kΩ, 22uF); else the first one that found anything.
    const wanted = querySpec(keyword);
    const mainField = wanted.resistance !== undefined ? 'resistance' : wanted.capacitance !== undefined ? 'capacitance' : null;
    let found: JlcComponent[] = [];
    let candidates: MouserPart[] = [];
    // The index writes values one way ("100nF", not "0.1uF"), so other
    // notations of the value are tried before settling for no match.
    const queries = [
      ...new Set([
        ...publicQueryVariants(keyword),
        ...alternateValueQueries(keyword).flatMap((alt) => publicQueryVariants(alt.query).slice(0, 3)),
      ]),
    ].slice(0, 14);
    for (const q of queries) {
      const hits = await jlcSearch(q, 50);
      if (hits.length === 0) continue;
      const chosen = choosePublicCandidates(hits, keyword);
      if (found.length === 0) {
        found = hits;
        candidates = chosen;
      }
      const showingValue = mainField ? chosen.filter((p) => specFit(p, wanted).matched.includes(mainField)) : chosen;
      if (showingValue.length > 0) {
        found = hits;
        candidates = showingValue;
        break;
      }
    }

    const pool = candidates.slice(0, Math.min(PUBLIC_ENRICH_LIMIT, Math.max(1, records)));

    const { parts: enriched, error } = await enrich(pool.map((p) => p.MouserPartNumber));
    if (error) return { parts: [], totalResults: 0, exactMatches: [], error };
    const parts = inStockOnly ? enriched.filter((p) => Number(p.AvailabilityInStock) > 0) : enriched;
    const upper = keyword.toUpperCase();
    const exactMatches = parts.filter(
      (p) => p.MouserPartNumber.toUpperCase() === upper || p.ManufacturerPartNumber.toUpperCase() === upper
    );
    return { parts, totalResults: found.length, exactMatches };
  }

  /** Look up an LCSC part number ("C25804") or a manufacturer part number. */
  public async searchByPartNumber(
    partNumber: string,
    mode: LcscMode,
    creds: LcscCredentials
  ): Promise<{ parts: MouserPart[]; error?: string }> {
    const clean = (partNumber || '').trim();
    if (!clean) return { parts: [], error: 'Empty part number provided' };
    if (mode === 'official' && (!creds.key || !creds.secret)) return { parts: [], error: MISSING_CREDENTIALS };

    try {
      if (isLcscPartNumber(clean)) {
        const code = clean.toUpperCase();
        const product =
          mode === 'official'
            ? lcscProductList(await officialRequest<unknown>(creds, `/product/info/${encodeURIComponent(code)}`, { currency: 'USD' }))[0]
            : await publicDetail(code);
        if (product) return { parts: [normalizeLcscProduct(product, 'USD')] };
      }

      if (mode === 'official') {
        for (const matchType of ['exact', 'fuzzy']) {
          const result = await officialRequest<unknown>(creds, '/search/product', {
            keyword: clean,
            match_type: matchType,
            current_page: '1',
            page_size: '10',
            currency: 'USD',
          });
          const parts = lcscProductList(result).map((p) => normalizeLcscProduct(p, 'USD'));
          if (parts.length > 0) return { parts };
        }
        return { parts: [], error: `Part "${clean}" not found in LCSC catalog.` };
      }

      const found = await jlcSearch(clean, 10);
      const upper = clean.toUpperCase();
      const exact = found.filter((c) => (c.mfr || '').toUpperCase() === upper || jlcCode(c) === upper);
      const pool = (exact.length > 0 ? exact : found).slice(0, 5).map(jlcCode).filter(Boolean);
      if (pool.length === 0) return { parts: [], error: `Part "${clean}" not found in LCSC catalog.` };
      const { parts, error } = await enrich(pool);
      if (error) return { parts: [], error };
      if (parts.length === 0) return { parts: [], error: `Part "${clean}" not found in LCSC catalog.` };
      return { parts };
    } catch (err: unknown) {
      const errMsg = (err as Error).message || 'LCSC part search failed';
      console.warn(`[LcscClient] Part search failed for "${clean}":`, errMsg);
      return { parts: [], error: errMsg };
    }
  }

  public async verify(mode: LcscMode, creds: LcscCredentials): Promise<{ valid: boolean; message: string }> {
    if (mode === 'official' && (!creds.key || !creds.secret)) return { valid: false, message: MISSING_CREDENTIALS };
    const { parts, error } = await this.searchByPartNumber('C25804', mode, creds);
    if (error) return { valid: false, message: error };
    if (parts.length === 0) return { valid: false, message: 'LCSC answered but returned no product data' };
    return {
      valid: true,
      message: mode === 'official' ? 'LCSC API key and secret verified successfully' : 'LCSC no-key search is reachable',
    };
  }
}

export const lcscClient = new LcscClient();
