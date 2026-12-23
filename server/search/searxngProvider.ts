import { extractDomain } from '../../src/utils/searchHelpers';
import {
  buildHighResProxyImageUrl,
  extractBestSerperImageCandidates,
  sanitizeSerperQuery,
  upgradeResultImageToHighRes,
} from './serperProvider';
import { isPrivateIp } from './readerView';
import {
  deriveInstantVideoThumbnail,
  extractCleanUrlHostname,
  extractRegistrableDomain,
  isStrictYouTubeUrl,
  isValidAbsoluteThumbnailUrl,
  unwrapSearchRedirectUrl,
} from './resultEnricher';
import { classifyThumbnailQualityTier } from './descriptionSearchParsers';

export { extractCleanUrlHostname, extractRegistrableDomain, isStrictYouTubeUrl, unwrapSearchRedirectUrl };

export type DescriptionProviderMode = 'auto' | 'searxng' | 'serper' | 'serpapi';
export type DescriptionProviderUsed = 'searxng' | 'serper' | 'serpapi' | 'hybrid';

export type SearxngCategory = 'videos' | 'general';

export type SearxngTimeRange = 'day' | 'week' | 'month' | 'year' | '';

export interface NormalizedSearxngResult {
  title: string;
  url: string;
  snippet: string;
  thumbnail?: string;
  imageUrl?: string;
  previewImageUrl?: string;
  proxyImageUrl?: string;
  thumbnailQuality: '1080p+' | 'hd' | 'standard';
  duration?: string;
  source: string;
  engines: string[];
  publishedDate?: string;
  position: number;
  category: SearxngCategory;
  isVideo: boolean;
  relevanceScore?: number;
  keywordCoverage?: number;
  isFresh?: boolean;
  searchRound?: number;
  queryAngle?: string;
  normalizedUrl?: string;
  queryExecuted?: string;
}

export interface SearxngCallOptions {
  searxngUrl?: string;
  safeSearchOff?: boolean;
  excludeEncyclopedia?: boolean;
  pageno?: number;
  timeRange?: SearxngTimeRange;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface SearxngQueryOutcome {
  category: SearxngCategory;
  queryExecuted: string;
  baseUrl: string;
  pageno?: number;
  timeRange?: SearxngTimeRange;
  results: NormalizedSearxngResult[];
  matchedEngines: string[];
  callsMade: number;
  error?: string;
}

export interface SearxngConnectionTestResult {
  ok: boolean;
  url: string;
  status?: number;
  latencyMs: number;
  resultCount: number;
  engines: string[];
  message: string;
  error?: string;
}

const ENCYCLOPEDIA_BIO_DOMAINS = [
  'wikipedia.org',
  'wikimedia.org',
  'wikidata.org',
  'imdb.com',
  'britannica.com',
];

const NOISY_SEPIA_PEERTUBE_HOST_PATTERNS = [
  'sepiasearch',
  'peertube',
  'p.eertu.be',
  'eertu.be',
  'tilvids.com',
  'framatube.org',
  'diode.zone',
  'tube.tchncs.de',
  'piped.video',
  'piped.kavin.rocks',
  'yewtu.be',
  'invidious',
];

/**
 * No SearXNG instance is configured by default. Person-search queries are
 * sensitive, so installs must explicitly choose an instance (SEARXNG_URL env
 * or the Settings field) instead of silently sending queries to a hardcoded
 * third-party server.
 */
export const DEFAULT_SEARXNG_INSTANCE_URL = '';

const SEARXNG_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 PersonTrace/1.0';

let runtimeClientSearxngUrl = '';
let runtimeDescriptionProviderMode: DescriptionProviderMode = 'auto';

export function isNoisySepiaOrPeerTubeEngineName(engineName?: string | null): boolean {
  const lower = String(engineName || '').trim().toLowerCase();
  if (!lower) return false;
  return (
    lower === 'sepiasearch' ||
    lower === 'sepia' ||
    lower === 'peertube' ||
    lower.includes('sepiasearch') ||
    lower.includes('peertube')
  );
}

export function isNoisySepiaOrPeerTubeMirrorUrl(rawUrl?: string | null): boolean {
  const unwrapped = unwrapSearchRedirectUrl(rawUrl);
  const lower = String(unwrapped || '').trim().toLowerCase();
  if (!lower) return false;
  const fullHost = extractDomain(lower).toLowerCase();
  const rootDomain = extractRegistrableDomain(lower).toLowerCase();
  if (
    NOISY_SEPIA_PEERTUBE_HOST_PATTERNS.some(
      (pat) =>
        fullHost === pat ||
        fullHost.endsWith(`.${pat}`) ||
        fullHost.includes(pat) ||
        rootDomain === pat ||
        rootDomain.includes(pat)
    )
  ) {
    return true;
  }
  // PeerTube federated watch UUID paths (/videos/watch/<uuid>, /w/p/, /w/<short-uuid>) on non-major video hosts
  if (
    /\/videos\/watch\/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(lower) ||
    /\/w\/p\/[A-Za-z0-9_-]{6,}/i.test(lower)
  ) {
    return true;
  }
  return false;
}

export function getRuntimeSearxngPreferences(): {
  clientSearxngUrl: string;
  descriptionProvider: DescriptionProviderMode;
} {
  return {
    clientSearxngUrl: runtimeClientSearxngUrl,
    descriptionProvider: runtimeDescriptionProviderMode,
  };
}

export function updateRuntimeSearxngPreferences(partial: {
  clientSearxngUrl?: string;
  descriptionProvider?: string;
}): {
  clientSearxngUrl: string;
  descriptionProvider: DescriptionProviderMode;
} {
  if (typeof partial.clientSearxngUrl === 'string') {
    const normalized = normalizeSearxngBaseUrl(partial.clientSearxngUrl);
    runtimeClientSearxngUrl = normalized;
  }
  if (typeof partial.descriptionProvider === 'string') {
    const clean = partial.descriptionProvider.trim().toLowerCase();
    if (
      clean === 'auto' ||
      clean === 'searxng' ||
      clean === 'serper' ||
      clean === 'serpapi'
    ) {
      runtimeDescriptionProviderMode = clean;
    }
  }
  return getRuntimeSearxngPreferences();
}

/**
 * True for IP literals that must never be fetched server-side on behalf of a
 * user-supplied URL: loopback, private, link-local (incl. cloud metadata
 * 169.254.169.254), CGNAT, benchmarking, multicast, and reserved ranges.
 */
export function isBlockedSearxngHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }
  if (isPrivateIp(host)) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0) return true; // "this network" 0.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 192 && b === 0) return true; // 192.0.0.0/24 + TEST-NET-1-ish
    if (a === 192 && b === 168) return true; // private LAN
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 127 || a === 10) return true; // loopback / private
    if (a === 172 && b >= 16 && b <= 31) return true; // private
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true; // multicast + reserved + broadcast
  }
  return false;
}

export interface NormalizeSearxngOptions {
  /**
   * Allow private/loopback instances. Only for operator-configured values
   * (SEARXNG_URL env, or SEARXNG_ALLOW_PRIVATE=true) — never for URLs a
   * request supplied, which would be an SSRF hole.
   */
  allowPrivate?: boolean;
}

/**
 * Validates and normalizes a SearXNG base URL. Returns '' for anything that
 * is not a plain http(s) URL with a public host (no credentials, no private
 * or loopback targets unless explicitly allowed for local instances).
 * Strips trailing slashes and a trailing `/search` path.
 */
export function normalizeSearxngBaseUrl(
  rawUrl?: string | null,
  options: NormalizeSearxngOptions = {}
): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed === 'MY_SEARXNG_URL') return '';
  const allowPrivate =
    options.allowPrivate === true ||
    (process.env.SEARXNG_ALLOW_PRIVATE || '').trim().toLowerCase() === 'true' ||
    // The operator-configured env instance is trusted even if it is local.
    trimmed.replace(/\/+$/, '') ===
      String(process.env.SEARXNG_URL || '').trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  if (parsed.username || parsed.password) return '';
  if (!allowPrivate && isBlockedSearxngHost(parsed.hostname)) return '';
  parsed.hash = '';
  parsed.search = '';
  parsed.pathname = parsed.pathname.replace(/\/search\/?$/i, '').replace(/\/+$/, '');
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Resolves the active SEARXNG_URL from explicit parameter, request headers (`x-searxng-url`),
 * request body (`clientSearxngUrl` / `searxngUrl`), or `process.env.SEARXNG_URL`.
 * Request-supplied URLs are validated against SSRF targets; the env value is
 * operator-configured and may point at a local instance. Returns '' when no
 * instance is configured — there is intentionally no hardcoded default.
 */
export function resolveActiveSearxngUrl(
  req?: {
    headers?: Record<string, string | string[] | undefined>;
    body?: Record<string, unknown>;
  } | null,
  explicitUrl?: string | null
): string {
  const fromExplicit = normalizeSearxngBaseUrl(explicitUrl);
  if (fromExplicit) return fromExplicit;

  const headers = req?.headers || {};
  const headerVal =
    headers['x-searxng-url'] ||
    headers['searxng-url'] ||
    headers['x-searxng-instance'];
  const fromHeader = normalizeSearxngBaseUrl(
    Array.isArray(headerVal) ? headerVal[0] : headerVal
  );
  if (fromHeader) return fromHeader;

  const body = (req?.body || {}) as Record<string, unknown>;
  const fromBody = normalizeSearxngBaseUrl(
    String(body.clientSearxngUrl || body.searxngUrl || '')
  );
  if (fromBody) return fromBody;

  const fromEnv = normalizeSearxngBaseUrl(process.env.SEARXNG_URL, {
    allowPrivate: true,
  });
  if (fromEnv) return fromEnv;

  return '';
}

/**
 * Resolves the active Description Search provider routing mode:
 * `'auto' | 'searxng' | 'serper' | 'serpapi'` (default `'auto'`).
 */
export function resolveDescriptionProviderMode(
  reqOrMode?:
    | {
        headers?: Record<string, string | string[] | undefined>;
        body?: Record<string, unknown>;
      }
    | string
    | null,
  explicitMode?: string | null
): DescriptionProviderMode {
  const normalize = (val?: string | null): DescriptionProviderMode | null => {
    const clean = String(val || '').trim().toLowerCase();
    if (clean === 'searxng' || clean === 'searxng (free)') return 'searxng';
    if (clean === 'serper' || clean === 'serper.dev') return 'serper';
    if (clean === 'serpapi') return 'serpapi';
    if (clean === 'auto') return 'auto';
    return null;
  };

  if (typeof reqOrMode === 'string') {
    return normalize(reqOrMode) || 'auto';
  }

  const fromExplicit = normalize(explicitMode);
  if (fromExplicit) return fromExplicit;

  const req = reqOrMode;
  const headers = req?.headers || {};
  const headerVal =
    headers['x-description-provider'] ||
    headers['x-search-provider'] ||
    headers['x-provider-mode'];
  const fromHeader = normalize(
    Array.isArray(headerVal) ? headerVal[0] : headerVal
  );
  if (fromHeader) return fromHeader;

  const body = (req?.body || {}) as Record<string, unknown>;
  const fromBody = normalize(
    String(
      body.descriptionProvider ||
        body.searchProvider ||
        body.providerMode ||
        body.provider ||
        ''
    )
  );
  if (fromBody) return fromBody;

  if (runtimeDescriptionProviderMode) {
    return runtimeDescriptionProviderMode;
  }

  return 'auto';
}

/**
 * Checks whether a URL or domain belongs to Wikipedia (`wikipedia.org`), Wikimedia (`wikimedia.org`),
 * IMDb (`imdb.com`), or generic encyclopedia bio sites.
 */
export function isSearxngEncyclopediaOrBioUrl(urlOrDomain: string): boolean {
  const unwrapped = unwrapSearchRedirectUrl(urlOrDomain);
  const lower = String(unwrapped || '').toLowerCase();
  if (!lower) return false;
  const domain = (extractRegistrableDomain(lower) || extractDomain(lower)).toLowerCase();
  return ENCYCLOPEDIA_BIO_DOMAINS.some(
    (d) => domain === d || domain.endsWith(`.${d}`) || lower.includes(d)
  );
}

/**
 * Formats a raw duration value from SearXNG (`length` or `duration`, which may be
 * a string like `"03:45"` / `"3:45"` or a number/numeric string of seconds like `225`)
 * into a human-readable duration string.
 */
export function formatSearxngDuration(rawLength: unknown): string | undefined {
  if (rawLength == null) return undefined;
  if (typeof rawLength === 'number' && Number.isFinite(rawLength) && rawLength > 0) {
    const totalSec = Math.round(rawLength);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }
  const str = String(rawLength).trim();
  if (!str) return undefined;
  if (/^\d+$/.test(str)) {
    const numSec = Number(str);
    if (numSec > 0) return formatSearxngDuration(numSec);
  }
  return str;
}

/**
 * Normalizes a raw SearXNG JSON `results[]` array into Person Trace's standard description
 * search result format:
 * - `title`
 * - `url` (with Bing `bing.com/ck/a?...&u=a1...` click-tracking redirect URLs unwrapped to destination URL)
 * - `snippet` from `content` (or `snippet` / `description`)
 * - `thumbnail` from `thumbnail || img_src` (upgraded to >=1080p / 2048px where applicable)
 * - `duration` from `length` (or `duration`)
 * - `source` from `engines?.join(', ') || engine`
 * - `publishedDate` from `publishedDate` (or `pubdate` / `date`)
 *
 * Applies the "Hide Wikipedia/Bios" (`excludeEncyclopedia`) filter strictly in JavaScript
 * post-processing after results return (never via `-site:` operators in the query).
 */
export function parseSearxngSearchResponse(
  payload: Record<string, unknown>,
  options: {
    category: SearxngCategory;
    excludeEncyclopedia?: boolean;
  }
): {
  results: NormalizedSearxngResult[];
  matchedEngines: string[];
} {
  const rawResults = Array.isArray(payload?.results)
    ? (payload.results as Array<Record<string, unknown>>)
    : [];
  const excludeEncyclopedia = options.excludeEncyclopedia !== false;
  const results: NormalizedSearxngResult[] = [];
  const enginesSet = new Set<string>();

  for (let i = 0; i < rawResults.length; i++) {
    const item = rawResults[i] || {};
    const rawUrl = String(item.url || item.link || '').trim();
    if (!rawUrl || !rawUrl.startsWith('http')) continue;
    const url = unwrapSearchRedirectUrl(rawUrl);
    if (!url || !url.startsWith('http')) continue;

    // Apply "Hide Wikipedia/Bios" filter strictly in JavaScript post-processing
    if (excludeEncyclopedia && isSearxngEncyclopediaOrBioUrl(url)) {
      continue;
    }

    // Drop noisy sepiasearch / PeerTube mirror results by default (e.g. p.eertu.be, peertube.be)
    if (isNoisySepiaOrPeerTubeMirrorUrl(url)) {
      continue;
    }

    const hostname = extractCleanUrlHostname(url);
    const domain =
      extractRegistrableDomain(url) ||
      hostname.replace(/^go\./i, '') ||
      extractDomain(url).replace(/^go\./i, '');
    const title = String(item.title || domain || 'SearXNG Result').trim();
    const snippet = String(
      item.content ?? item.snippet ?? item.description ?? ''
    ).trim();

    const isBareTrackingPrefixToken = (tok: string) =>
      /^(?:go|www\d*|m|mobile|amp|http|https|com)$/i.test(tok.trim());

    const rawEnginesList: string[] = Array.isArray(item.engines)
      ? item.engines
          .map((e) => String(e || '').trim())
          .filter(Boolean)
      : typeof item.engine === 'string' && item.engine.trim()
        ? [item.engine.trim()]
        : [];

    const nonSepiaEngines = rawEnginesList.filter(
      (eng) => !isNoisySepiaOrPeerTubeEngineName(eng)
    );

    // If the result came exclusively from sepiasearch / peertube engines, drop it
    if (rawEnginesList.length > 0 && nonSepiaEngines.length === 0) {
      continue;
    }

    const enginesList = nonSepiaEngines.filter(
      (eng) => !isBareTrackingPrefixToken(eng)
    );

    for (const eng of enginesList) {
      enginesSet.add(eng);
    }

    const rawEngineStr =
      typeof item.engine === 'string' &&
      !isNoisySepiaOrPeerTubeEngineName(item.engine) &&
      !isBareTrackingPrefixToken(item.engine)
        ? item.engine.trim()
        : '';

    const sourceFromEngines =
      enginesList.length > 0
        ? enginesList.join(', ')
        : rawEngineStr || domain;

    // Always prioritize SearXNG's native thumbnail / img_src field first
    const rawNativeThumb = String(
      item.thumbnail || item.img_src || item.thumbnail_src || item.image || ''
    ).trim();
    const resolvedNativeThumb = rawNativeThumb.startsWith('//')
      ? `https:${rawNativeThumb}`
      : rawNativeThumb;
    const validNativeThumb = isValidAbsoluteThumbnailUrl(resolvedNativeThumb)
      ? resolvedNativeThumb
      : '';

    let finalThumb: string | undefined = validNativeThumb || undefined;

    if (!finalThumb) {
      const derivedVideoThumb = deriveInstantVideoThumbnail(url);
      if (derivedVideoThumb && isValidAbsoluteThumbnailUrl(derivedVideoThumb)) {
        finalThumb = derivedVideoThumb;
      } else {
        const { primaryImage, secondaryThumbnail } = extractBestSerperImageCandidates(
          item,
          { link: url }
        );
        const fallbackCandidate = primaryImage || secondaryThumbnail || '';
        const upgraded = upgradeResultImageToHighRes({
          link: url,
          primaryImage: fallbackCandidate,
          secondaryThumbnail: fallbackCandidate,
          targetWidth: 2048,
          quality: 'high',
        });
        if (upgraded && isValidAbsoluteThumbnailUrl(upgraded)) {
          finalThumb = upgraded;
        } else if (fallbackCandidate && isValidAbsoluteThumbnailUrl(fallbackCandidate)) {
          finalThumb = fallbackCandidate;
        }
      }
    }

    const proxyImageUrl = finalThumb
      ? buildHighResProxyImageUrl({
          imageUrl: finalThumb,
          sourceUrl: url,
          width: 2048,
          quality: 'high',
        })
      : undefined;

    const duration = formatSearxngDuration(item.length ?? item.duration);
    const rawPublishedDate =
      item.publishedDate ?? item.pubdate ?? item.published_date ?? item.date;
    const publishedDate =
      typeof rawPublishedDate === 'string' && rawPublishedDate.trim()
        ? rawPublishedDate.trim()
        : undefined;

    const matchesExactDomain = (target: string) =>
      hostname === target ||
      hostname.endsWith(`.${target}`) ||
      domain === target ||
      domain.endsWith(`.${target}`);

    const isVideoDomain =
      options.category === 'videos' ||
      Boolean(duration) ||
      Boolean(item.iframe_src) ||
      isStrictYouTubeUrl(url) ||
      matchesExactDomain('tiktok.com') ||
      matchesExactDomain('vimeo.com') ||
      matchesExactDomain('dailymotion.com') ||
      matchesExactDomain('twitch.tv') ||
      matchesExactDomain('rumble.com') ||
      matchesExactDomain('odysee.com') ||
      matchesExactDomain('bilibili.com') ||
      url.includes('/watch') ||
      url.includes('/video');

    results.push({
      title,
      url,
      snippet:
        snippet ||
        `${options.category === 'videos' ? 'Video' : 'Web'} match on ${domain} (${sourceFromEngines})`,
      thumbnail: finalThumb,
      imageUrl: finalThumb,
      previewImageUrl: finalThumb,
      proxyImageUrl: proxyImageUrl || undefined,
      thumbnailQuality: classifyThumbnailQualityTier(finalThumb),
      duration,
      source: sourceFromEngines,
      engines: enginesList,
      publishedDate,
      position: results.length + 1,
      category: options.category,
      isVideo: isVideoDomain,
    });
  }

  return {
    results,
    matchedEngines: Array.from(enginesSet),
  };
}

/**
 * Queries a SearXNG instance for Description Search:
 * GET `${baseUrl}/search?q=...&format=json&categories=${category}&safesearch=${safeSearchOff ? 0 : 1}`
 * - Uses a 45,000ms timeout (`AbortSignal.timeout(45000)`) so free-tier hosts like Render have time to wake up from sleep.
 * - Includes `Accept: application/json` and a standard `User-Agent` header.
 * - Supports `categories=videos` (for Video Search) and `categories=general` (for Web Search).
 * - Never appends `-site:` operators to the query; applies the "Hide Wikipedia/Bios" filter in JavaScript post-processing.
 */
export async function querySearxngInstance(
  rawQuery: string,
  category: SearxngCategory = 'videos',
  options: SearxngCallOptions = {}
): Promise<SearxngQueryOutcome> {
  const baseUrl = normalizeSearxngBaseUrl(
    options.searxngUrl || resolveActiveSearxngUrl()
  );
  // Strip any accidental site:/-site: operators so SearXNG upstream engines never reject the query
  const cleanQuery = sanitizeSerperQuery(rawQuery);
  const safeSearchParam = options.safeSearchOff ? 0 : 1;
  const excludeEncyclopedia = options.excludeEncyclopedia !== false;
  const pageno =
    typeof options.pageno === 'number' && Number.isFinite(options.pageno) && options.pageno >= 1
      ? Math.floor(options.pageno)
      : 1;
  const rawTimeRange = String(options.timeRange || '').trim().toLowerCase();
  const timeRange: SearxngTimeRange =
    rawTimeRange === 'day' ||
    rawTimeRange === 'week' ||
    rawTimeRange === 'month' ||
    rawTimeRange === 'year'
      ? rawTimeRange
      : '';
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 45000;
  const fetchFn = options.fetchImpl || fetch;

  if (!baseUrl) {
    return {
      category,
      queryExecuted: cleanQuery,
      baseUrl: '',
      pageno,
      timeRange,
      results: [],
      matchedEngines: [],
      callsMade: 0,
      error: 'SEARXNG_URL is not configured.',
    };
  }

  if (!cleanQuery) {
    return {
      category,
      queryExecuted: '',
      baseUrl,
      pageno,
      timeRange,
      results: [],
      matchedEngines: [],
      callsMade: 0,
      error: 'Search query is empty.',
    };
  }

  let searchUrl: string;
  try {
    const parsedUrl = new URL(`${baseUrl}/search`);
    parsedUrl.searchParams.set('q', cleanQuery);
    parsedUrl.searchParams.set('format', 'json');
    parsedUrl.searchParams.set('categories', category);
    parsedUrl.searchParams.set('safesearch', String(safeSearchParam));
    if (pageno >= 1) {
      parsedUrl.searchParams.set('pageno', String(pageno));
    }
    if (timeRange) {
      parsedUrl.searchParams.set('time_range', timeRange);
    }
    searchUrl = parsedUrl.toString();
  } catch {
    return {
      category,
      queryExecuted: cleanQuery,
      baseUrl,
      pageno,
      timeRange,
      results: [],
      matchedEngines: [],
      callsMade: 0,
      error: `Invalid SearXNG URL: "${baseUrl}"`,
    };
  }

  try {
    const resp = await fetchFn(searchUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': SEARXNG_USER_AGENT,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!resp.ok) {
      const bodySnippet = (await resp.text().catch(() => '')).slice(0, 160);
      return {
        category,
        queryExecuted: cleanQuery,
        baseUrl,
        pageno,
        timeRange,
        results: [],
        matchedEngines: [],
        callsMade: 1,
        error: `SearXNG (${category}) HTTP ${resp.status}${
          bodySnippet ? `: ${bodySnippet}` : ''
        }`,
      };
    }

    const payload = (await resp.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!payload || typeof payload !== 'object') {
      return {
        category,
        queryExecuted: cleanQuery,
        baseUrl,
        pageno,
        timeRange,
        results: [],
        matchedEngines: [],
        callsMade: 1,
        error: `SearXNG (${category}) did not return valid JSON. Ensure format=json is enabled in SearXNG settings.yml.`,
      };
    }

    const parsed = parseSearxngSearchResponse(payload, {
      category,
      excludeEncyclopedia,
    });

    return {
      category,
      queryExecuted: cleanQuery,
      baseUrl,
      pageno,
      timeRange,
      results: parsed.results,
      matchedEngines: parsed.matchedEngines,
      callsMade: 1,
    };
  } catch (err: unknown) {
    const rawMsg =
      err instanceof Error ? err.message : 'SearXNG connection failed';
    const isTimeout =
      rawMsg.toLowerCase().includes('timeout') ||
      rawMsg.toLowerCase().includes('aborted');
    return {
      category,
      queryExecuted: cleanQuery,
      baseUrl,
      results: [],
      matchedEngines: [],
      callsMade: 1,
      error: isTimeout
        ? `SearXNG (${baseUrl}) timed out after ${Math.round(timeoutMs / 1000)}s.`
        : `SearXNG (${baseUrl}) unreachable: ${rawMsg}`,
    };
  }
}

/**
 * Tests connectivity to a SearXNG instance by pinging:
 * `${baseUrl}/search?q=test&format=json` with a 45,000ms timeout (`AbortSignal.timeout(45000)`),
 * `Accept: application/json`, and a standard `User-Agent` header.
 */
export async function testSearxngConnection(params: {
  searxngUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<SearxngConnectionTestResult> {
  const startedAt = Date.now();
  const baseUrl = normalizeSearxngBaseUrl(
    params.searxngUrl || resolveActiveSearxngUrl()
  );
  const fetchFn = params.fetchImpl || fetch;

  if (!baseUrl) {
    return {
      ok: false,
      url: '',
      latencyMs: 0,
      resultCount: 0,
      engines: [],
      message: 'Please enter a SearXNG Instance URL (e.g. https://searx.example.com), or set SEARXNG_URL on the server.',
      error: 'Missing SearXNG Instance URL',
    };
  }

  let testEndpoint: string;
  try {
    const u = new URL(`${baseUrl}/search`);
    u.searchParams.set('q', 'test');
    u.searchParams.set('format', 'json');
    testEndpoint = u.toString();
  } catch {
    return {
      ok: false,
      url: baseUrl,
      latencyMs: Date.now() - startedAt,
      resultCount: 0,
      engines: [],
      message: `Invalid URL format: "${baseUrl}"`,
      error: `Invalid URL format: "${baseUrl}"`,
    };
  }

  try {
    const resp = await fetchFn(testEndpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': SEARXNG_USER_AGENT,
      },
      signal: AbortSignal.timeout(45000),
    });

    const latencyMs = Date.now() - startedAt;
    if (!resp.ok) {
      const errSnippet = (await resp.text().catch(() => '')).slice(0, 140);
      return {
        ok: false,
        url: baseUrl,
        status: resp.status,
        latencyMs,
        resultCount: 0,
        engines: [],
        message: `SearXNG returned HTTP ${resp.status}${errSnippet ? ` (${errSnippet})` : ''}`,
        error: `HTTP ${resp.status}`,
      };
    }

    const data = (await resp.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!data || !Array.isArray(data.results)) {
      return {
        ok: false,
        url: baseUrl,
        status: resp.status,
        latencyMs,
        resultCount: 0,
        engines: [],
        message:
          'Instance responded, but JSON format is not enabled (check search.formats in SearXNG settings.yml).',
        error: 'Invalid SearXNG JSON payload',
      };
    }

    const parsed = parseSearxngSearchResponse(data, {
      category: 'general',
      excludeEncyclopedia: false,
    });

    return {
      ok: true,
      url: baseUrl,
      status: resp.status,
      latencyMs,
      resultCount: data.results.length,
      engines: parsed.matchedEngines,
      message: `Connected to ${baseUrl} (${data.results.length} results${
        parsed.matchedEngines.length > 0
          ? ` via ${parsed.matchedEngines.slice(0, 5).join(', ')}`
          : ''
      } in ${latencyMs}ms · 0 credits)`,
    };
  } catch (err: unknown) {
    const latencyMs = Date.now() - startedAt;
    const rawMsg =
      err instanceof Error ? err.message : 'Network error connecting to SearXNG';
    return {
      ok: false,
      url: baseUrl,
      latencyMs,
      resultCount: 0,
      engines: [],
      message: `Failed to reach ${baseUrl}: ${rawMsg}`,
      error: rawMsg,
    };
  }
}
