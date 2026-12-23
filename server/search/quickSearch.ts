/**
 * server/search/quickSearch.ts
 * Fast 0-Credit Multi-Category SearXNG Quick-Search Route.
 * No Gemini AI synthesis — purely SearXNG JSON, ~1-2s, 0 credits.
 */

import {
  extractCleanUrlHostname,
  extractRegistrableDomain,
  isUntrustedMediaOrMalwareResult,
  isUntrustedUrl,
  isWikimediaAudioOrTextNoise,
  isWikimediaImageSpam,
  UNTRUSTED_MEDIA_DOMAINS,
  unwrapSearchRedirectUrl,
  upgradeMediaThumbnailResolution,
} from './searchUtils';
import {
  CustomBoostDomainsMap,
  detectSearchIntent,
  getSearchProfile,
  isExplicitAdultVideoQuery,
  isValidSearchCategory,
  normalizeDomainList,
  SearchCategory,
  SearchProfile,
  urlMatchesDomainList,
} from './intentRouter';
import {
  buildAdultSafetyExcludedQuery,
  calculateKeywordMatch,
  extractUrlPathSlugText,
  fetchZeroKeyDuckDuckGoFallback,
  filterVisualMatchesForSafeMode,
  isAiGeneratorAdBaitOrInfographicSpam,
  isAllowedTaggedArtBooruHost,
  isAnimatedSearchQuery,
  isBlockedAnimatedOrBooruNsfw,
  isBlockedByPermanentMinorSafetyGuard,
  isBlockedByQaThreatShield,
  isEstablishedVideoHost,
  isExplicitNsfwResultOnSfwSearch,
  isGifImageUrl,
  isImageSpamResult,
  isLowQualityVideoScraperMirror,
  isMainstreamSfwSocialVideoPlatform,
  isNonArtGamingYoutubeOrGeneratorImageJunk,
  isStrictTitleOverlapSfwSocialHost,
  isUnfilteredVideoFalsePositive,
  isUnmoderatedDoujinScanDumpImageResult,
  isVimeoOrDailymotionResult,
  isVimeoResult,
  isWikimediaDomainOrVideoNoise,
  QaTelemetrySummary,
  queryExplicitlyNamesPlatform,
  runQaFusionPipeline,
} from './qaEngine';
import {
  enrichMissingThumbnails,
  isTinyOrBlurryLowResThumbnail,
} from './resultEnricher';
import {
  fetchDirectDuckDuckGoWeb,
  fetchDirectRedditSearch,
  fetchDuckDuckGoVideos,
  fetchEpornerPublicVideos,
  fetchRedtubePublicVideos,
  fetchYouTubeDataApiVideos,
  FreeProviderSearchItem,
} from './freeProviders';
import {
  AiVisionScreenerStatus,
  BlockedAiImageRecord,
  classifyVideoResult,
  filterAiImagesWithVision,
  filterSuspiciousThumbnailsWithVision,
  isBlockedByPermanentAbuseGuard,
  isBlurredBingOvpAdultThumbnail,
  isNonVideoComicOrMangaResult,
} from './videoClassifier';

import {
  applyHideAiImageQueryExclusions,
  buildImageQueryVariant,
  deduplicateResults,
  extractImageSlug,
  isAiGeneratedImageResult,
  isRelevantImageResult,
  normalizeImageMediaKey,
  normalizeResult,
  QuickSearchResultItem,
  QuickSearchTab,
  REALISTIC_UA,
  resolveBaseUrl,
  scoreImageRelevance,
  scoreImageResolution,
  tabToCategory,
} from './quickSearchHelpers';

export {
  applyHideAiImageQueryExclusions,
  buildAdultSafetyExcludedQuery,
  classifyVideoResult,
  deduplicateResults,
  extractCleanUrlHostname,
  extractImageSlug,
  extractRegistrableDomain,
  filterAiImagesWithVision,
  filterSuspiciousThumbnailsWithVision,
  isAiGeneratedImageResult,
  isAllowedTaggedArtBooruHost,
  isBlockedAnimatedOrBooruNsfw,
  isBlockedByPermanentAbuseGuard,
  isBlurredBingOvpAdultThumbnail,
  isEstablishedVideoHost,
  isLowQualityVideoScraperMirror,
  isNonArtGamingYoutubeOrGeneratorImageJunk,
  isUnmoderatedDoujinScanDumpImageResult,
  isUntrustedMediaOrMalwareResult,
  isUntrustedUrl,
  isWikimediaAudioOrTextNoise,
  isWikimediaImageSpam,
  normalizeImageMediaKey,
  UNTRUSTED_MEDIA_DOMAINS,
  unwrapSearchRedirectUrl,
  upgradeMediaThumbnailResolution,
};
export type { AiVisionScreenerStatus, BlockedAiImageRecord, QuickSearchResultItem, QuickSearchTab };

// ─── Public types ────────────────────────────────────────────────────────────

export interface QuickSearchOptions {
  query: string;
  tab?: QuickSearchTab;
  pageno?: number;
  safeSearchOff?: boolean;
  /** Override SearXNG base URL (env fallback: process.env.SEARXNG_URL) */
  searxngUrl?: string;
  /** Optional DuckDuckGo pagination cursor (data.next) */
  nextCursor?: string;
  /** Category intent profile ('auto' | 'anime' | 'movies_tv' | 'gaming' | 'music' | 'social' | 'unfiltered') */
  category?: string;
  /** Comma/newline-separated or array of blocked domains from user settings */
  customBlockedDomains?: string[] | string;
  /** Custom boosted domains per category or flat list */
  customBoostDomains?: CustomBoostDomainsMap | string[] | string;
  /** Filter out AI-generated image farms and AI spam on the Images tab (defaults to true on images tab) */
  hideAiImages?: boolean;
}

export interface QuickSearchOutcome {
  results: QuickSearchResultItem[];
  query: string;
  tab: QuickSearchTab;
  pageno: number;
  unresponsiveEngines: string[];
  nextCursor?: string;
  /** Dev-only audit list of safe images filtered as AI-generated; ONLY populated when safeSearchOff === true */
  blockedAiImages?: BlockedAiImageRecord[];
  /** Dev-only telemetry for Gemini Vision AI-slop screener; ONLY populated when safeSearchOff === true */
  aiVisionStatus?: AiVisionScreenerStatus;
  qaTelemetry?: QaTelemetrySummary;
  error?: boolean;
  message?: string;
  paragraphs?: string[];
  kind?: 'unsupported';
}

// (AI filters, normalizers, scoring, dedup, and query builders live in ./quickSearchHelpers.ts)

// ─── DuckDuckGo Direct Image Search + SearXNG Image Fallback ────────────────

export interface DuckDuckGoImagesOptions {
  baseQueryForMatch?: string;
  pageno?: number;
  nextCursor?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function fetchDuckDuckGoImagesPaged(
  query: string,
  safeSearchOff = false,
  options?: DuckDuckGoImagesOptions
): Promise<{ items: QuickSearchResultItem[]; nextCursor?: string }> {
  const cleanQuery = String(query || '').trim();
  const matchQuery = String(options?.baseQueryForMatch || cleanQuery).trim();
  if (!cleanQuery) return { items: [] };
  if (
    isBlockedByPermanentMinorSafetyGuard({ title: matchQuery }, matchQuery) ||
    isBlockedByPermanentAbuseGuard({ title: matchQuery }, matchQuery)
  ) {
    return { items: [] };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 4500;
  const pageno =
    typeof options?.pageno === 'number' && options.pageno >= 1
      ? Math.floor(options.pageno)
      : 1;
  const rawNextCursor =
    typeof options?.nextCursor === 'string' && options.nextCursor.trim()
      ? options.nextCursor.trim()
      : undefined;

  // Keep upstream DDG i.js query clean (no long `-term` chains that throttle result pools);
  // all permanent minor/abuse/animated-NSFW/Safe-Mode guards run in-process on every item.
  const pParam = safeSearchOff ? '-1' : '1';

  const fetchFreshVqd = async (qStr: string): Promise<string> => {
    let vqd = '';
    try {
      const tokenEndpoint = `https://duckduckgo.com/?q=${encodeURIComponent(qStr)}&iax=images&ia=images`;
      const tokenResp = await fetchImpl(tokenEndpoint, {
        method: 'GET',
        headers: {
          'User-Agent': REALISTIC_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (tokenResp.ok) {
        const html = await tokenResp.text();
        const vqdMatch =
          html.match(/vqd=['"]([0-9-]+)['"]/i) ||
          html.match(/vqd=([0-9-]+)\b/i) ||
          html.match(/"vqd"\s*:\s*"([0-9-]+)"/i);
        if (vqdMatch?.[1]) {
          vqd = vqdMatch[1];
        }
      }
    } catch {
      // Fall through to html.duckduckgo.com fallback
    }

    if (!vqd) {
      try {
        const fallbackResp = await fetchImpl(
          `https://html.duckduckgo.com/html/?q=${encodeURIComponent(qStr)}`,
          {
            method: 'GET',
            headers: {
              'User-Agent': REALISTIC_UA,
              Accept: 'text/html',
            },
            signal: AbortSignal.timeout(Math.min(3500, timeoutMs)),
          }
        );
        if (fallbackResp.ok) {
          const html2 = await fallbackResp.text();
          const m2 =
            html2.match(/name="vqd"\s+value="([0-9-]+)"/i) ||
            html2.match(/vqd=['"]?([0-9-]+)['"]?/i);
          if (m2?.[1]) {
            vqd = m2[1];
          }
        }
      } catch {
        // Ignore fallback failure
      }
    }

    return vqd;
  };

  type RawDdgImageRow = {
    title?: string;
    image?: string;
    thumbnail?: string;
    url?: string;
    source?: string;
  };

  const attachVqdToNextCursor = (
    rawNext: string | undefined,
    vqdUsed: string
  ): string | undefined => {
    const trimmed = typeof rawNext === 'string' ? rawNext.trim() : '';
    if (!trimmed) return undefined;
    if (!vqdUsed || /[?&]vqd=[^&]+/i.test(trimmed)) return trimmed;
    return `${trimmed}${trimmed.includes('?') ? '&' : '?'}vqd=${encodeURIComponent(vqdUsed)}`;
  };

  const requestIjsEndpoint = async (
    endpoint: string,
    vqdUsed: string
  ): Promise<{ results: RawDdgImageRow[]; nextCursor?: string }> => {
    try {
      const imgResp = await fetchImpl(endpoint, {
        method: 'GET',
        headers: {
          'User-Agent': REALISTIC_UA,
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: 'https://duckduckgo.com/',
          'X-Requested-With': 'XMLHttpRequest',
        },
        signal: AbortSignal.timeout(Math.max(3000, timeoutMs)),
      });

      if (!imgResp.ok) return { results: [] };
      const rawText = await imgResp.text();
      const payload = JSON.parse(rawText) as {
        next?: string;
        results?: RawDdgImageRow[];
      };
      const results = Array.isArray(payload?.results) ? payload.results : [];
      const nextCursor =
        results.length > 0 ? attachVqdToNextCursor(payload?.next, vqdUsed) : undefined;
      return {
        results,
        nextCursor,
      };
    } catch {
      return { results: [] };
    }
  };

  const isDirectIjsCursor = (cursor?: string): boolean =>
    typeof cursor === 'string' &&
    /^(?:https?:\/\/(?:www\.)?duckduckgo\.com\/)?\/?i\.js\?/i.test(cursor.trim());

  let fetched: { results: RawDdgImageRow[]; nextCursor?: string };

  if (rawNextCursor && isDirectIjsCursor(rawNextCursor)) {
    // Follow DuckDuckGo's exact issued nextCursor URL directly, preserving its exact `q`, `vqd`,
    // `s`, and `u` params (never reusing a `vqd` from nextCursor with a different `q` string).
    let directEndpoint = /^https?:\/\//i.test(rawNextCursor)
      ? rawNextCursor
      : `https://duckduckgo.com/${rawNextCursor.replace(/^\/+/, '')}`;
    let validDdgHost = true;
    try {
      const parsed = new URL(directEndpoint);
      validDdgHost =
        parsed.hostname === 'duckduckgo.com' || parsed.hostname === 'www.duckduckgo.com';
    } catch {
      validDdgHost = false;
    }

    if (!validDdgHost) {
      fetched = { results: [] };
    } else {
      if (/[?&]p=[^&]*/i.test(directEndpoint)) {
        directEndpoint = directEndpoint.replace(/([?&])p=[^&]*/i, `$1p=${pParam}`);
      } else {
        directEndpoint += `${directEndpoint.includes('?') ? '&' : '?'}p=${pParam}`;
      }

      const existingVqdMatch = directEndpoint.match(/[?&]vqd=([^&]+)/i);
      let cursorVqd = existingVqdMatch?.[1]
        ? (() => {
            try {
              return decodeURIComponent(existingVqdMatch[1]).trim();
            } catch {
              return existingVqdMatch[1].trim();
            }
          })()
        : '';

      if (!cursorVqd) {
        const cursorQMatch = directEndpoint.match(/[?&]q=([^&]+)/i);
        const cursorQ = cursorQMatch?.[1]
          ? (() => {
              try {
                return decodeURIComponent(cursorQMatch[1].replace(/\+/g, ' ')).trim();
              } catch {
                return cleanQuery;
              }
            })()
          : cleanQuery;
        cursorVqd = await fetchFreshVqd(cursorQ || cleanQuery);
        if (cursorVqd) {
          directEndpoint += `&vqd=${encodeURIComponent(cursorVqd)}`;
        }
      }

      fetched = cursorVqd
        ? await requestIjsEndpoint(directEndpoint, cursorVqd)
        : { results: [] };
    }
  } else {
    // No direct nextCursor: always fetch a brand-new `vqd` for `cleanQuery` (never reuse stale vqd).
    const vqd = await fetchFreshVqd(cleanQuery);
    if (!vqd) {
      fetched = { results: [] };
    } else {
      let offsetParam = '';
      if (rawNextCursor && /^\d+$/.test(rawNextCursor)) {
        offsetParam = `&s=${rawNextCursor}`;
      } else if (pageno > 1) {
        offsetParam = `&s=${(pageno - 1) * 100}`;
      }
      const ijsEndpoint =
        `https://duckduckgo.com/i.js` +
        `?l=us-en&o=json&q=${encodeURIComponent(cleanQuery)}` +
        `&vqd=${encodeURIComponent(vqd)}&f=,,,,,&p=${pParam}${offsetParam}`;
      fetched = await requestIjsEndpoint(ijsEndpoint, vqd);
    }
  }

  const items: QuickSearchResultItem[] = [];
  for (const r of fetched.results) {
    const pageUrl = unwrapSearchRedirectUrl(r.url) || String(r.url || r.image || '').trim();
    if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) continue;
    const rawImgSrc = typeof r.image === 'string' && r.image.trim() ? r.image.trim() : undefined;
    const rawThumb =
      typeof r.thumbnail === 'string' && r.thumbnail.trim()
        ? r.thumbnail.trim()
        : rawImgSrc;
    const imgSrc = upgradeMediaThumbnailResolution(rawImgSrc || rawThumb);
    const thumbnail = upgradeMediaThumbnailResolution(rawThumb || rawImgSrc, {
      preferPinterest736: true,
    });
    if (!imgSrc && !thumbnail) continue;
    if (isUntrustedMediaOrMalwareResult(pageUrl, imgSrc, thumbnail)) continue;

    const displayDomain =
      extractRegistrableDomain(pageUrl) || extractCleanUrlHostname(pageUrl) || 'web';
    const title = String(r.title || r.source || displayDomain).trim();

    const candidateItem: QuickSearchResultItem = {
      title,
      url: pageUrl,
      snippet: String(r.source || title || displayDomain).trim(),
      thumbnail,
      imgSrc,
      engine: 'duckduckgo_images',
      engines: ['duckduckgo_images'],
      enginesMatched: ['duckduckgo_images'],
      displayDomain,
    };

    if (
      isBlockedAnimatedOrBooruNsfw(candidateItem, matchQuery) ||
      isBlockedByPermanentMinorSafetyGuard(candidateItem, matchQuery) ||
      isBlockedByPermanentAbuseGuard(candidateItem, matchQuery) ||
      (!safeSearchOff &&
        isExplicitNsfwResultOnSfwSearch(candidateItem, pageUrl, displayDomain))
    ) {
      continue;
    }

    items.push(candidateItem);
  }

  return {
    items,
    ...(fetched.nextCursor ? { nextCursor: fetched.nextCursor } : {}),
  };
}

export async function fetchDuckDuckGoImages(
  query: string,
  safeSearchOff = false,
  options?: DuckDuckGoImagesOptions
): Promise<QuickSearchResultItem[]> {
  const { items } = await fetchDuckDuckGoImagesPaged(query, safeSearchOff, options);
  return items;
}

/**
 * Fast (~200ms), zero-key Bing Images async endpoint fallback that supplements
 * DuckDuckGo i.js + SearXNG with crisp full-res murl/turl/purl image cards.
 */
async function fetchBingDirectImages(
  query: string,
  safeSearchOff = false,
  options?: { baseQueryForMatch?: string; pageno?: number; timeoutMs?: number }
): Promise<QuickSearchResultItem[]> {
  const cleanQuery = String(query || '').trim();
  const matchQuery = String(options?.baseQueryForMatch || cleanQuery).trim();
  if (!cleanQuery) return [];
  if (
    isBlockedAnimatedOrBooruNsfw(matchQuery) ||
    isBlockedByPermanentMinorSafetyGuard({ title: matchQuery }, matchQuery) ||
    isBlockedByPermanentAbuseGuard({ title: matchQuery }, matchQuery)
  ) {
    return [];
  }

  const adlt = safeSearchOff ? 'off' : 'moderate';
  const pageNum =
    typeof options?.pageno === 'number' && options.pageno >= 1
      ? Math.floor(options.pageno)
      : 1;
  const firstOffset = (pageNum - 1) * 35 + 1;
  const endpoint =
    `https://www.bing.com/images/async?q=${encodeURIComponent(cleanQuery)}` +
    `&first=${firstOffset}&count=35&mmasync=1&adlt=${adlt}`;

  try {
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: {
        'User-Agent': REALISTIC_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(options?.timeoutMs ?? 3500),
    });
    if (!resp.ok) return [];
    const html = await resp.text();
    const matches = html.matchAll(/m="(\{[^"<>]+murl[^"<>]+\})"/g);
    const items: QuickSearchResultItem[] = [];

    for (const m of matches) {
      let row: {
        murl?: string;
        turl?: string;
        purl?: string;
        t?: string;
        desc?: string;
      };
      try {
        const decoded = m[1]
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, '&')
          .replace(/&#39;/g, "'")
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>');
        row = JSON.parse(decoded) as typeof row;
      } catch {
        continue;
      }

      const rawImg = String(row.murl || '').trim();
      const rawThumb = String(row.turl || rawImg).trim();
      const rawUrl = String(row.purl || rawImg).trim();
      if (!/^https?:\/\//i.test(rawImg) && !/^https?:\/\//i.test(rawThumb)) continue;

      const pageUrl = unwrapSearchRedirectUrl(rawUrl) || rawUrl;
      const imgSrc = upgradeMediaThumbnailResolution(rawImg || rawThumb);
      const thumbnail = upgradeMediaThumbnailResolution(rawThumb || rawImg);
      if (
        isUntrustedUrl(pageUrl) ||
        isUntrustedMediaOrMalwareResult(pageUrl, imgSrc, thumbnail)
      ) {
        continue;
      }

      const displayDomain =
        extractRegistrableDomain(pageUrl) || extractCleanUrlHostname(pageUrl) || 'web';
      const title = String(row.t || row.desc || displayDomain).trim();
      const candidate: QuickSearchResultItem = {
        title,
        url: pageUrl,
        snippet: String(row.desc || title || displayDomain).trim(),
        thumbnail,
        imgSrc,
        engine: 'bing_images',
        engines: ['bing_images'],
        enginesMatched: ['bing_images'],
        displayDomain,
      };

      if (
        isBlockedAnimatedOrBooruNsfw(candidate, matchQuery) ||
        isBlockedByPermanentMinorSafetyGuard(candidate, matchQuery) ||
        isBlockedByPermanentAbuseGuard(candidate, matchQuery) ||
        (!safeSearchOff &&
          isExplicitNsfwResultOnSfwSearch(candidate, pageUrl, displayDomain))
      ) {
        continue;
      }
      items.push(candidate);
    }

    return items;
  } catch {
    return [];
  }
}

// ─── Main exported function ───────────────────────────────────────────────────

async function querySearxngCategory(opts: {
  query: string;
  baseQueryForMatch?: string;
  tab: QuickSearchTab;
  pageno: number;
  safeSearchOff: boolean;
  searxngUrl?: string;
  searchCategory?: string;
  timeoutMs?: number;
}): Promise<{ results: QuickSearchResultItem[]; unresponsiveEngines: string[] }> {
  const {
    query,
    baseQueryForMatch,
    tab,
    pageno,
    safeSearchOff,
    searxngUrl,
    searchCategory,
    timeoutMs = 25_000,
  } = opts;
  const matchQuery = baseQueryForMatch || query;
  const baseUrl = resolveBaseUrl(searxngUrl);
  const category = tabToCategory(tab);
  const safeSearch = safeSearchOff ? 0 : 1;
  const upstreamQuery =
    tab !== 'images' &&
    safeSearchOff &&
    (isExplicitAdultVideoQuery(matchQuery) ||
      String(searchCategory || '').toLowerCase() === 'unfiltered')
      ? buildAdultSafetyExcludedQuery(query)
      : query;

  const searchUrl =
    `${baseUrl}/search` +
    `?q=${encodeURIComponent(upstreamQuery)}` +
    `&format=json` +
    `&categories=${encodeURIComponent(category)}` +
    `&pageno=${pageno}` +
    `&safesearch=${safeSearch}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  let rawJson: Record<string, unknown>;
  try {
    const resp = await fetch(searchUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': REALISTIC_UA,
        Accept: 'application/json',
      },
    });
    if (!resp.ok) {
      throw new Error(`SearXNG returned HTTP ${resp.status}`);
    }
    const rawText = await resp.text();
    try {
      rawJson = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      throw new Error('SearXNG returned non-JSON payload');
    }
  } finally {
    clearTimeout(timeoutId);
  }

  const rawResults = Array.isArray(rawJson.results) ? rawJson.results : [];
  const normalized: QuickSearchResultItem[] = (
    rawResults as Record<string, unknown>[]
  )
    .map(normalizeResult)
    .filter((item): item is QuickSearchResultItem => item !== null);

  let filtered = normalized.filter(
    (item) =>
      !isBlockedAnimatedOrBooruNsfw(item, matchQuery) &&
      !isBlockedByPermanentMinorSafetyGuard(item, matchQuery) &&
      !isBlockedByPermanentAbuseGuard(item, matchQuery)
  );
  if (tab === 'videos') {
    const preFilterCandidates = filtered.filter((item) => {
      if (!item.displayDomain || item.displayDomain.toLowerCase() === 'web') return false;
      if (isAiGeneratorAdBaitOrInfographicSpam(item)) return false;
      if (isWikimediaAudioOrTextNoise(item)) return false;
      if (isWikimediaDomainOrVideoNoise(item, item.url, item.displayDomain)) return false;
      return true;
    });
    const nonVimeoDmCount = preFilterCandidates.filter(
      (item) => !isVimeoOrDailymotionResult(item.url, item.displayDomain)
    ).length;
    const shouldDropVimeo =
      nonVimeoDmCount >= 4 &&
      (safeSearch === 0 ||
        safeSearchOff ||
        String(searchCategory || '').toLowerCase() === 'anime');

    filtered = preFilterCandidates.filter((item) => {
      if (shouldDropVimeo && isVimeoResult(item.url, item.displayDomain)) return false;
      const isVimeoOrDm = isVimeoOrDailymotionResult(item.url, item.displayDomain);
      const isSfwSocialHost = isStrictTitleOverlapSfwSocialHost(item.url, item.displayDomain);
      const explicitPlatform = queryExplicitlyNamesPlatform(
        matchQuery,
        item.url,
        item.displayDomain
      );

      // For SFW social/short-form hosts (youtube.com, youtu.be, tiktok.com, dailymotion.com, instagram.com, facebook.com),
      // require strict title overlap (>= 0.5) unless the user explicitly included that platform name in the query.
      if (isSfwSocialHost && !explicitPlatform) {
        const titleOnlyMatch = calculateKeywordMatch(matchQuery, item.title);
        if (titleOnlyMatch < 0.5) {
          return false;
        }
      }

      // Check ONLY item.title and URL path slug (NEVER item.snippet — snippets contain TikTok background music names
      // and YouTube boilerplate channel bios that cause massive false positives).
      const textMatch = calculateKeywordMatch(
        matchQuery,
        `${item.title} ${extractUrlPathSlugText(item.url)}`
      );
      const minThreshold = isVimeoOrDm && nonVimeoDmCount >= 4 ? 0.65 : 0.25;
      if (
        textMatch < minThreshold &&
        (preFilterCandidates.length > 12 || (isVimeoOrDm && nonVimeoDmCount >= 4))
      ) {
        return false;
      }
      if (
        safeSearch === 0 &&
        isUnfilteredVideoFalsePositive(
          item,
          matchQuery,
          item.url,
          item.displayDomain,
          nonVimeoDmCount
        )
      ) {
        return false;
      }
      return true;
    });
  } else if (tab === 'images') {
    filtered = filtered
      .filter(
        (item) =>
          Boolean(item.imgSrc || item.thumbnail) &&
          !isAiGeneratorAdBaitOrInfographicSpam(item) &&
          (safeSearchOff ||
            !isExplicitNsfwResultOnSfwSearch(item, item.url, item.displayDomain)) &&
          !isImageSpamResult(item, matchQuery) &&
          !isWikimediaImageSpam(item, matchQuery) &&
          isRelevantImageResult(item, matchQuery)
      )
      .map((item, idx) => ({
        item,
        score: scoreImageRelevance(item, matchQuery),
        idx,
      }))
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((entry) => entry.item);
  }

  const unresponsiveEngines: string[] = Array.isArray(rawJson.unresponsive_engines)
    ? (rawJson.unresponsive_engines as unknown[]).map((e) =>
        Array.isArray(e) ? String(e[0]) : String(e)
      )
    : [];

  return {
    results: deduplicateResults(filtered, tab === 'images'),
    unresponsiveEngines,
  };
}

function applyIntentProfileAndBlocklist(
  items: QuickSearchResultItem[],
  profile: SearchProfile,
  blockedDomains: string[]
): QuickSearchResultItem[] {
  const unblocked =
    blockedDomains.length > 0
      ? items.filter(
          (item) =>
            !urlMatchesDomainList(item.url, blockedDomains) &&
            (!item.imgSrc || !urlMatchesDomainList(item.imgSrc, blockedDomains))
        )
      : items;

  if (profile.boostedDomains.length === 0 && profile.penalizedDomains.length === 0) {
    return unblocked;
  }

  return unblocked
    .map((item, idx) => {
      let score = unblocked.length - idx;
      if (urlMatchesDomainList(item.url, profile.boostedDomains)) {
        score += 20;
      } else if (
        profile.penalizedDomains.length > 0 &&
        urlMatchesDomainList(item.url, profile.penalizedDomains)
      ) {
        score -= 15;
      }
      return { item, score, idx };
    })
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map((entry) => entry.item);
}

export async function runQuickSearch(
  opts: QuickSearchOptions
): Promise<QuickSearchOutcome> {
  const { query, tab = 'all', pageno = 1 } = opts;

  try {
    // Permanent Non-Bypassable Minor/CSAM, Animated/Booru NSFW & Abuse Safety Guard (always active regardless of Global Safe Mode)
    if (
      isBlockedAnimatedOrBooruNsfw(query) ||
      isBlockedByPermanentMinorSafetyGuard({ title: query }, query) ||
      isBlockedByPermanentAbuseGuard({ title: query }, query)
    ) {
      return {
        results: [],
        query,
        tab,
        pageno,
        unresponsiveEngines: [],
        qaTelemetry: {
          rawCount: 0,
          blockedCount: 1,
          deduplicatedCount: 0,
          verifiedCount: 0,
        },
      };
    }

    // Respect Global Safe Mode across all tabs: only allow unfiltered results when safeSearchOff === true
    const effectiveSafeSearchOff = opts.safeSearchOff === true;
    const isExplicitAdultQuery = isExplicitAdultVideoQuery(query);
    const requestedCategory: SearchCategory = isValidSearchCategory(opts.category)
      ? !effectiveSafeSearchOff && opts.category === 'unfiltered'
        ? 'auto'
        : opts.category
      : 'auto';
    const intent = await detectSearchIntent(query, {
      requestedCategory,
      useGeminiFallback: false,
      safeSearchOff: effectiveSafeSearchOff,
    });
    const effectiveCategory =
      !effectiveSafeSearchOff && intent.resolvedCategory === 'unfiltered'
        ? 'general'
        : effectiveSafeSearchOff &&
          (requestedCategory === 'unfiltered' ||
            intent.resolvedCategory === 'unfiltered' ||
            isExplicitAdultQuery)
        ? 'unfiltered'
        : intent.resolvedCategory;
    const profile = getSearchProfile(effectiveCategory);
    const blockedDomains = normalizeDomainList(opts.customBlockedDomains);

    if (tab === 'images') {
      const effectiveHideAiImages = opts.hideAiImages !== false;
      // Aim for >= 66 pre-vision candidates when Hide AI is active so 50+ real images remain after Vision screening
      const IMAGE_FILL_TARGET = effectiveHideAiImages ? 66 : 54;
      const MAX_IMAGE_FILL_ROUNDS = 4;
      const IMAGE_FILL_BUDGET_MS = 16000;
      const fillStartMs = Date.now();

      // Keep base query clean (no negative `-operator` chains) so DDG i.js returns its full ~80-100 pool.
      // Disjoint per-page variant stride (4 distinct angles per page) is used for SearXNG/Bing diversity
      // and as a DDG fallback ONLY if `nextCursor` is absent or runs dry.
      const baseCleanQuery = buildImageQueryVariant(query, intent.resolvedCategory, 1);
      const variantBase = Math.max(1, (pageno - 1) * 4 + 1);
      const activeVariant = buildImageQueryVariant(query, intent.resolvedCategory, variantBase);
      const animatedQuery = isAnimatedSearchQuery(query);
      const domainTagBlockedAiMap = new Map<string, BlockedAiImageRecord>();

      const filterSafeImageBatch = (items: QuickSearchResultItem[]): QuickSearchResultItem[] => {
        const shieldFiltered = items.filter((item) => {
          if (!item.imgSrc && !item.thumbnail) return false;
          // Run ALL permanent minor/abuse/animated-NSFW/threat/safe-mode guards FIRST —
          // never include any safety-blocked item in blockedAiImages.
          if (
            isBlockedAnimatedOrBooruNsfw(item, query) ||
            isBlockedByPermanentMinorSafetyGuard(item, query) ||
            isBlockedByPermanentAbuseGuard(item, query)
          ) {
            return false;
          }
          if (isBlockedByQaThreatShield(item, blockedDomains, query)) {
            return false;
          }
          if (
            !effectiveSafeSearchOff &&
            isExplicitNsfwResultOnSfwSearch(item, item.url, item.displayDomain)
          ) {
            return false;
          }
          if (isAiGeneratorAdBaitOrInfographicSpam(item)) return false;
          if (isUnmoderatedDoujinScanDumpImageResult(item)) return false;
          if (isNonArtGamingYoutubeOrGeneratorImageJunk(item, query)) return false;
          if (isImageSpamResult(item, query)) return false;
          if (isWikimediaImageSpam(item, query)) return false;
          if (!isRelevantImageResult(item, query)) return false;
          if (
            !animatedQuery &&
            (isGifImageUrl(item.url) || isGifImageUrl(item.imgSrc) || isGifImageUrl(item.thumbnail))
          ) {
            return false;
          }
          const isTaggedArtBooru = isAllowedTaggedArtBooruHost(item);
          const matchTarget = isTaggedArtBooru
            ? `${item.title || ''} ${item.snippet || ''} ${extractUrlPathSlugText(item.url)} ${item.displayDomain || ''}`
            : `${item.title || ''} ${item.snippet || ''} ${extractUrlPathSlugText(item.url)}`;
          if (calculateKeywordMatch(query, matchTarget) < 0.25) {
            return false;
          }
          if (effectiveHideAiImages && isAiGeneratedImageResult(item, query)) {
            if (effectiveSafeSearchOff) {
              const dedupeKey = (item.imgSrc || item.thumbnail || item.url || '').trim().toLowerCase();
              if (dedupeKey && !domainTagBlockedAiMap.has(dedupeKey)) {
                domainTagBlockedAiMap.set(dedupeKey, {
                  title: item.title,
                  url: item.url,
                  thumbnail: item.thumbnail,
                  imgSrc: item.imgSrc,
                  displayDomain: item.displayDomain,
                  reason: 'AI-farm domain or AI-generated tag',
                  source: 'domain_or_tag',
                });
              }
            }
            return false;
          }
          return true;
        });

        return filterVisualMatchesForSafeMode(shieldFiltered, effectiveSafeSearchOff);
      };

      let imageNextCursor: string | undefined =
        typeof opts.nextCursor === 'string' && opts.nextCursor.trim()
          ? opts.nextCursor.trim()
          : undefined;
      let rawImageCount = 0;
      let safeBeforeDedupeCount = 0;
      let accumulatedUnique: QuickSearchResultItem[] = [];
      let unresponsiveEngines: string[] = [];
      let consecutiveZeroNewRounds = 0;
      let ddgRateLimitedOrEmpty = false;
      let ddgVariantFallbackIndex = 0;

      for (let round = 0; round < MAX_IMAGE_FILL_ROUNDS; round++) {
        if (round > 0) {
          if (accumulatedUnique.length >= IMAGE_FILL_TARGET) break;
          if (consecutiveZeroNewRounds >= 2) break;
          if (Date.now() - fillStartMs >= IMAGE_FILL_BUDGET_MS) break;
        }

        const remainingBudgetMs = Math.max(
          2500,
          IMAGE_FILL_BUDGET_MS - (Date.now() - fillStartMs)
        );
        const ddgTimeoutMs = Math.min(4000, remainingBudgetMs);
        const searxTimeoutMs = Math.min(4500, remainingBudgetMs);
        const roundVariant =
          round === 0
            ? activeVariant
            : buildImageQueryVariant(query, intent.resolvedCategory, variantBase + round * 2);

        const ddgTasks: Array<Promise<{ items: QuickSearchResultItem[]; nextCursor?: string }>> = [];
        const fastDirectTasks: Array<Promise<QuickSearchResultItem[]>> = [];
        const searxTasks: Array<
          Promise<{ results: QuickSearchResultItem[]; unresponsiveEngines: string[] }>
        > = [];
        let ddgUsedCursorThisRound: string | undefined;

        if (round === 0) {
          // Round 1:
          // - If `opts.nextCursor` is provided (Load More pageno >= 2), follow it directly FIRST
          //   so DDG yields its real Page 2/3/4 offsets (80-100 images each) with matching q + vqd + s.
          // - If pageno === 1 (no cursor), query the clean base query.
          // - Only rotate DDG to `buildImageQueryVariant` (fresh vqd, no cursor) when pageno >= 2 has no cursor.
          if (imageNextCursor) {
            ddgUsedCursorThisRound = imageNextCursor;
            ddgTasks.push(
              fetchDuckDuckGoImagesPaged(baseCleanQuery, effectiveSafeSearchOff, {
                baseQueryForMatch: query,
                pageno,
                nextCursor: imageNextCursor,
                timeoutMs: ddgTimeoutMs,
              })
            );
          } else if (pageno === 1) {
            ddgTasks.push(
              fetchDuckDuckGoImagesPaged(baseCleanQuery, effectiveSafeSearchOff, {
                baseQueryForMatch: query,
                pageno: 1,
                timeoutMs: ddgTimeoutMs,
              })
            );
          } else {
            ddgVariantFallbackIndex++;
            ddgTasks.push(
              fetchDuckDuckGoImagesPaged(activeVariant, effectiveSafeSearchOff, {
                baseQueryForMatch: query,
                pageno: 1,
                timeoutMs: ddgTimeoutMs,
              })
            );
          }

          fastDirectTasks.push(
            fetchBingDirectImages(
              pageno === 1 ? baseCleanQuery : activeVariant,
              effectiveSafeSearchOff,
              {
                baseQueryForMatch: query,
                pageno: 1,
                timeoutMs: ddgTimeoutMs,
              }
            )
          );

          const companionVariant = buildImageQueryVariant(
            query,
            intent.resolvedCategory,
            variantBase + 1
          );
          if (pageno === 1) {
            searxTasks.push(
              querySearxngCategory({
                query: baseCleanQuery,
                baseQueryForMatch: query,
                tab: 'images',
                pageno: 1,
                safeSearchOff: effectiveSafeSearchOff,
                searxngUrl: opts.searxngUrl,
                searchCategory: effectiveCategory,
                timeoutMs: searxTimeoutMs,
              }),
              querySearxngCategory({
                query: baseCleanQuery,
                baseQueryForMatch: query,
                tab: 'images',
                pageno: 2,
                safeSearchOff: effectiveSafeSearchOff,
                searxngUrl: opts.searxngUrl,
                searchCategory: effectiveCategory,
                timeoutMs: searxTimeoutMs,
              })
            );
          } else {
            // For Load More pages (pageno > 1), activeVariant and companionVariant are brand-new clean angles;
            // querying them at pageno=1 unlocks SearXNG's brave.images + bing + pinterest pools cleanly.
            searxTasks.push(
              querySearxngCategory({
                query: activeVariant,
                baseQueryForMatch: query,
                tab: 'images',
                pageno: 1,
                safeSearchOff: effectiveSafeSearchOff,
                searxngUrl: opts.searxngUrl,
                searchCategory: effectiveCategory,
                timeoutMs: searxTimeoutMs,
              }),
              querySearxngCategory({
                query: companionVariant,
                baseQueryForMatch: query,
                tab: 'images',
                pageno: 1,
                safeSearchOff: effectiveSafeSearchOff,
                searxngUrl: opts.searxngUrl,
                searchCategory: effectiveCategory,
                timeoutMs: searxTimeoutMs,
              })
            );
          }
        } else {
          // Subsequent fill rounds:
          // - If DDG still has an active `imageNextCursor`, follow it directly.
          // - If DDG's cursor ran dry (imageNextCursor === undefined), rotate to a fresh
          //   `buildImageQueryVariant` (fetching a brand-new `vqd`, ignoring any prior cursor).
          if (!ddgRateLimitedOrEmpty) {
            if (imageNextCursor) {
              ddgUsedCursorThisRound = imageNextCursor;
              ddgTasks.push(
                fetchDuckDuckGoImagesPaged(baseCleanQuery, effectiveSafeSearchOff, {
                  baseQueryForMatch: query,
                  pageno: pageno + round,
                  nextCursor: imageNextCursor,
                  timeoutMs: ddgTimeoutMs,
                })
              );
            } else {
              const fallbackVariant = buildImageQueryVariant(
                query,
                intent.resolvedCategory,
                Math.max(2, variantBase + ddgVariantFallbackIndex)
              );
              ddgVariantFallbackIndex++;
              ddgTasks.push(
                fetchDuckDuckGoImagesPaged(fallbackVariant, effectiveSafeSearchOff, {
                  baseQueryForMatch: query,
                  pageno: 1,
                  timeoutMs: ddgTimeoutMs,
                })
              );
            }
          }

          const secondaryVariant = buildImageQueryVariant(
            query,
            intent.resolvedCategory,
            variantBase + round * 2 + 1
          );

          searxTasks.push(
            querySearxngCategory({
              query: roundVariant,
              baseQueryForMatch: query,
              tab: 'images',
              pageno: 1,
              safeSearchOff: effectiveSafeSearchOff,
              searxngUrl: opts.searxngUrl,
              searchCategory: effectiveCategory,
              timeoutMs: searxTimeoutMs,
            }),
            querySearxngCategory({
              query: secondaryVariant,
              baseQueryForMatch: query,
              tab: 'images',
              pageno: 1,
              safeSearchOff: effectiveSafeSearchOff,
              searxngUrl: opts.searxngUrl,
              searchCategory: effectiveCategory,
              timeoutMs: searxTimeoutMs,
            })
          );
        }

        const roundStartMs = Date.now();
        const searxCompleted: Array<{
          results: QuickSearchResultItem[];
          unresponsiveEngines: string[];
        }> = [];
        const trackedSearxPromises = searxTasks.map((p) =>
          p.then((val) => {
            searxCompleted.push(val);
            return val;
          })
        );
        const searxAllPromise = Promise.allSettled(trackedSearxPromises);

        const [ddgSettled, fastDirectSettled] = await Promise.all([
          Promise.allSettled(ddgTasks),
          Promise.allSettled(fastDirectTasks),
        ]);

        const roundRawItems: QuickSearchResultItem[] = [];
        let roundCursorCandidate: string | undefined;
        let ddgRoundItemCount = 0;

        for (let i = 0; i < ddgSettled.length; i++) {
          const res = ddgSettled[i];
          if (res.status === 'fulfilled') {
            ddgRoundItemCount += res.value.items.length;
            roundRawItems.push(...res.value.items);
            if (i === 0 && res.value.nextCursor) {
              roundCursorCandidate = res.value.nextCursor;
            } else if (!roundCursorCandidate && res.value.nextCursor) {
              roundCursorCandidate = res.value.nextCursor;
            }
          }
        }

        // Same-request cursor-dry fallback: when opts.nextCursor returns 0 or < 15 items,
        // immediately rotate to buildImageQueryVariant(query, category, pageno) with a fresh vqd
        // + SearXNG (timeoutMs: 4500) so Load More keeps pulling deep batches (300-400+ images).
        if (ddgUsedCursorThisRound && ddgRoundItemCount < 15) {
          imageNextCursor = undefined;
          const fallbackAngleIndex = Math.max(2, pageno + ddgVariantFallbackIndex);
          ddgVariantFallbackIndex++;
          const fallbackVariant = buildImageQueryVariant(
            query,
            intent.resolvedCategory,
            fallbackAngleIndex
          );
          const fallbackStartMs = Date.now();
          const fallbackSearxTimeoutMs = Math.min(4500, remainingBudgetMs);
          const fallbackSearxCompleted: Array<{
            results: QuickSearchResultItem[];
            unresponsiveEngines: string[];
          }> = [];
          const fallbackSearxPromise = querySearxngCategory({
            query: fallbackVariant,
            baseQueryForMatch: query,
            tab: 'images',
            pageno: 1,
            safeSearchOff: effectiveSafeSearchOff,
            searxngUrl: opts.searxngUrl,
            searchCategory: effectiveCategory,
            timeoutMs: fallbackSearxTimeoutMs,
          })
            .then((val) => {
              fallbackSearxCompleted.push(val);
              return val;
            })
            .catch(() => null);

          const fallbackDdg = await fetchDuckDuckGoImagesPaged(
            fallbackVariant,
            effectiveSafeSearchOff,
            {
              baseQueryForMatch: query,
              pageno: 1,
              timeoutMs: ddgTimeoutMs,
            }
          ).catch(() => ({ items: [] as QuickSearchResultItem[], nextCursor: undefined }));

          ddgRoundItemCount += fallbackDdg.items.length;
          roundRawItems.push(...fallbackDdg.items);
          if (fallbackDdg.nextCursor) {
            roundCursorCandidate = fallbackDdg.nextCursor;
          }

          if (fallbackDdg.items.length >= 55) {
            const fallbackCapMs = Math.max(0, 1600 - (Date.now() - fallbackStartMs));
            if (fallbackCapMs > 0) {
              let fbTimer: ReturnType<typeof setTimeout> | undefined;
              await Promise.race([
                fallbackSearxPromise,
                new Promise<void>((resolve) => {
                  fbTimer = setTimeout(resolve, fallbackCapMs);
                }),
              ]).finally(() => {
                if (fbTimer !== undefined) clearTimeout(fbTimer);
              });
            }
          } else {
            await fallbackSearxPromise;
          }

          for (const fbSearx of fallbackSearxCompleted) {
            roundRawItems.push(...fbSearx.results);
            if (unresponsiveEngines.length === 0 && fbSearx.unresponsiveEngines.length > 0) {
              unresponsiveEngines = fbSearx.unresponsiveEngines;
            }
          }
        }

        // Fast-path: when DDG succeeds with >= 55 raw items, cap SearXNG wait to 1600ms so we jump
        // straight into Vision; only wait the full 4500ms if DDG failed or returned < 55 raw items.
        if (searxTasks.length > 0) {
          if (ddgRoundItemCount >= 55) {
            const fastCapRemainingMs = Math.max(0, 1600 - (Date.now() - roundStartMs));
            if (fastCapRemainingMs > 0) {
              let capTimer: ReturnType<typeof setTimeout> | undefined;
              await Promise.race([
                searxAllPromise,
                new Promise<void>((resolve) => {
                  capTimer = setTimeout(resolve, fastCapRemainingMs);
                }),
              ]).finally(() => {
                if (capTimer !== undefined) clearTimeout(capTimer);
              });
            }
          } else {
            await searxAllPromise;
          }
        }

        if (ddgUsedCursorThisRound) {
          if (ddgRoundItemCount === 0) {
            imageNextCursor = undefined;
          } else if (roundCursorCandidate && roundCursorCandidate !== ddgUsedCursorThisRound) {
            imageNextCursor = roundCursorCandidate;
          } else {
            imageNextCursor = undefined;
          }
        } else {
          if (ddgTasks.length > 0 && ddgRoundItemCount === 0) {
            ddgRateLimitedOrEmpty = true;
          } else if (roundCursorCandidate) {
            imageNextCursor = roundCursorCandidate;
          }
        }

        for (const res of fastDirectSettled) {
          if (res.status === 'fulfilled') {
            roundRawItems.push(...res.value);
          }
        }

        for (const searxRes of searxCompleted) {
          roundRawItems.push(...searxRes.results);
          if (unresponsiveEngines.length === 0 && searxRes.unresponsiveEngines.length > 0) {
            unresponsiveEngines = searxRes.unresponsiveEngines;
          }
        }

        rawImageCount += roundRawItems.length;
        const roundSafeItems = filterSafeImageBatch(roundRawItems);
        safeBeforeDedupeCount += roundSafeItems.length;

        const prevUniqueCount = accumulatedUnique.length;
        accumulatedUnique = deduplicateResults([...accumulatedUnique, ...roundSafeItems], true);
        const addedCount = accumulatedUnique.length - prevUniqueCount;

        if (addedCount === 0) {
          consecutiveZeroNewRounds++;
        } else {
          consecutiveZeroNewRounds = 0;
        }

        if (accumulatedUnique.length >= IMAGE_FILL_TARGET) {
          break;
        }
      }

      const blockedCount = Math.max(0, rawImageCount - safeBeforeDedupeCount);
      const deduplicatedCount = Math.max(0, safeBeforeDedupeCount - accumulatedUnique.length);
      let ranked = applyIntentProfileAndBlocklist(
        accumulatedUnique,
        profile,
        blockedDomains
      ).map((item) => {
        const enginesMatched =
          Array.isArray(item.enginesMatched) && item.enginesMatched.length > 0
            ? item.enginesMatched
            : Array.isArray(item.engines) && item.engines.length > 0
            ? item.engines
            : [item.engine || 'searxng'];
        const consensusCount = Math.max(1, enginesMatched.length);
        const qaVerified = consensusCount >= 2;
        return {
          ...item,
          enginesMatched,
          consensusCount,
          qaVerified,
          qaScore: Math.max(
            1,
            Math.min(99, 60 + scoreImageResolution(item) + (qaVerified ? 15 : 0))
          ),
        };
      });

      if (
        effectiveSafeSearchOff &&
        (isExplicitAdultQuery || effectiveCategory === 'unfiltered') &&
        Boolean(process.env.GEMINI_API_KEY) &&
        ranked.length > 0
      ) {
        ranked = await filterSuspiciousThumbnailsWithVision(ranked, query, {
          timeoutMs: 3500,
          safeSearchOff: effectiveSafeSearchOff,
          effectiveCategory,
        });
      }

      let visionFlaggedAi: BlockedAiImageRecord[] = [];
      let aiVisionStatus: AiVisionScreenerStatus | undefined;
      if (effectiveHideAiImages && ranked.length > 0) {
        // Send at most 1 Gemini Vision API request per /api/quick-search call (up to 24 compact thumbnails, 6000ms)
        // so we preserve RPM quota while still returning up to 72 clean images per page.
        const MAX_IMAGES_PER_REQUEST = 72;
        if (ranked.length > MAX_IMAGES_PER_REQUEST) {
          ranked = ranked.slice(0, MAX_IMAGES_PER_REQUEST);
        }
        const visionAiOutcome = await filterAiImagesWithVision(ranked, query, {
          hideAiImages: effectiveHideAiImages,
          timeoutMs: 6000,
          maxCandidates: 24,
          imageFetchTimeoutMs: 2000,
          maxImageBytes: 120 * 1024,
        });
        ranked = visionAiOutcome.kept;
        visionFlaggedAi = visionAiOutcome.flagged;
        aiVisionStatus = visionAiOutcome.visionStatus;
      }

      // Attach blockedAiImages and aiVisionStatus ONLY when Global Safe Mode is OFF (effectiveSafeSearchOff === true),
      // and double-check zero minor-safety or abuse-blocked items ever appear in the dev audit list.
      let blockedAiImages: BlockedAiImageRecord[] | undefined;
      if (effectiveSafeSearchOff && effectiveHideAiImages) {
        const mergedBlockedMap = new Map<string, BlockedAiImageRecord>();
        for (const rec of [...visionFlaggedAi, ...Array.from(domainTagBlockedAiMap.values())]) {
          if (
            isBlockedByPermanentMinorSafetyGuard(rec, query) ||
            isBlockedByPermanentAbuseGuard(rec, query) ||
            isBlockedAnimatedOrBooruNsfw(rec, query)
          ) {
            continue;
          }
          const key = (rec.imgSrc || rec.thumbnail || rec.url || '').trim().toLowerCase();
          if (!key || mergedBlockedMap.has(key)) continue;
          mergedBlockedMap.set(key, rec);
        }
        blockedAiImages = Array.from(mergedBlockedMap.values());
      }

      return {
        results: ranked,
        query,
        tab,
        pageno,
        unresponsiveEngines,
        ...(imageNextCursor ? { nextCursor: imageNextCursor } : {}),
        ...(effectiveSafeSearchOff && blockedAiImages ? { blockedAiImages } : {}),
        ...(effectiveSafeSearchOff && aiVisionStatus ? { aiVisionStatus } : {}),
        qaTelemetry: {
          rawCount: rawImageCount,
          blockedCount: blockedCount + visionFlaggedAi.length,
          deduplicatedCount,
          verifiedCount: ranked.filter((r) => r.qaVerified).length,
        },
      };
    }

    const mapFreeItemToQuickResult = (item: FreeProviderSearchItem): QuickSearchResultItem => ({
      title: item.title,
      url: item.url,
      snippet: item.snippet,
      thumbnail: item.thumbnail,
      imgSrc: item.imgSrc,
      duration: item.duration,
      publishedDate: item.publishedDate,
      engine: item.engine,
      engines: item.engines,
      enginesMatched: item.enginesMatched,
      displayDomain: item.displayDomain,
    });

    let combinedResults: QuickSearchResultItem[] = [];
    let unresponsiveEngines: string[] = [];
    let videoNextCursor: string | undefined;
    const isUnfiltered =
      effectiveSafeSearchOff &&
      (effectiveCategory === 'unfiltered' || isExplicitAdultQuery);
    const queryExplicitlyNamesYouTube = /\b(?:youtube|youtu\.be)\b/i.test(query);
    const queryExplicitlyNamesSocialOrDm =
      /\b(?:youtube|youtu\.be|tiktok|twitter|x\.com|dailymotion|dai\.ly)\b/i.test(query);
    const shouldExcludeSocialFromDdgVideos =
      isUnfiltered && !queryExplicitlyNamesSocialOrDm;
    const initialDdgVideoQuery = shouldExcludeSocialFromDdgVideos
      ? `${buildAdultSafetyExcludedQuery(query)} -site:youtube.com -site:tiktok.com -site:x.com -site:twitter.com -site:dailymotion.com`
      : query;
    let activeDdgVideoQuery = initialDdgVideoQuery;

    if (tab === 'all') {
      const [searxSettled, ddgSettled, redditSettled] = await Promise.allSettled([
        querySearxngCategory({
          query,
          tab: 'all',
          pageno,
          safeSearchOff: effectiveSafeSearchOff,
          searxngUrl: opts.searxngUrl,
        }),
        fetchDirectDuckDuckGoWeb(query, effectiveSafeSearchOff),
        fetchDirectRedditSearch(query, effectiveSafeSearchOff),
      ]);

      if (searxSettled.status === 'fulfilled') {
        combinedResults.push(...searxSettled.value.results);
        unresponsiveEngines = searxSettled.value.unresponsiveEngines;
      }
      if (ddgSettled.status === 'fulfilled' && ddgSettled.value.length > 0) {
        combinedResults.push(...ddgSettled.value.map(mapFreeItemToQuickResult));
      }
      if (redditSettled.status === 'fulfilled' && redditSettled.value.length > 0) {
        combinedResults.push(...redditSettled.value.map(mapFreeItemToQuickResult));
      }
    } else if (tab === 'videos') {
      const fetchDdgVideosWithFallback = async () => {
        const primary = await fetchDuckDuckGoVideos(
          initialDdgVideoQuery,
          effectiveSafeSearchOff,
          {
            baseQueryForMatch: query,
            pageno,
            nextCursor: opts.nextCursor,
          }
        );
        if (shouldExcludeSocialFromDdgVideos && primary.items.length < 5) {
          activeDdgVideoQuery = query;
          return fetchDuckDuckGoVideos(query, effectiveSafeSearchOff, {
            baseQueryForMatch: query,
            pageno,
            nextCursor: opts.nextCursor,
          });
        }
        return primary;
      };

      const [
        searxSettled,
        ddgVideosSettled,
        ytSettled,
        redditSettled,
        epornerSettled,
        redtubeSettled,
      ] = await Promise.allSettled([
        querySearxngCategory({
          query,
          tab: 'videos',
          pageno,
          safeSearchOff: effectiveSafeSearchOff,
          searxngUrl: opts.searxngUrl,
          searchCategory: effectiveCategory,
        }),
        fetchDdgVideosWithFallback(),
        isUnfiltered && !queryExplicitlyNamesYouTube
          ? Promise.resolve([] as FreeProviderSearchItem[])
          : fetchYouTubeDataApiVideos(query, effectiveSafeSearchOff, { pageno }),
        pageno === 1
          ? fetchDirectRedditSearch(query, effectiveSafeSearchOff)
          : Promise.resolve([] as FreeProviderSearchItem[]),
        isUnfiltered
          ? fetchEpornerPublicVideos(query, effectiveSafeSearchOff, { pageno })
          : Promise.resolve([] as FreeProviderSearchItem[]),
        isUnfiltered
          ? fetchRedtubePublicVideos(query, effectiveSafeSearchOff, { pageno })
          : Promise.resolve([] as FreeProviderSearchItem[]),
      ]);

      if (searxSettled.status === 'fulfilled') {
        combinedResults.push(...searxSettled.value.results);
        unresponsiveEngines = searxSettled.value.unresponsiveEngines;
      }
      if (epornerSettled.status === 'fulfilled' && epornerSettled.value.length > 0) {
        combinedResults.push(...epornerSettled.value.map(mapFreeItemToQuickResult));
      }
      if (redtubeSettled.status === 'fulfilled' && redtubeSettled.value.length > 0) {
        combinedResults.push(...redtubeSettled.value.map(mapFreeItemToQuickResult));
      }
      if (ddgVideosSettled.status === 'fulfilled') {
        if (ddgVideosSettled.value.items.length > 0) {
          combinedResults.push(...ddgVideosSettled.value.items.map(mapFreeItemToQuickResult));
        }
        if (ddgVideosSettled.value.nextCursor) {
          videoNextCursor = ddgVideosSettled.value.nextCursor;
        }
      }
      if (ytSettled.status === 'fulfilled' && ytSettled.value.length > 0) {
        combinedResults.push(...ytSettled.value.map(mapFreeItemToQuickResult));
      }
      if (redditSettled.status === 'fulfilled' && redditSettled.value.length > 0) {
        const videoRedditItems = redditSettled.value.filter((item) => item.isVideo);
        if (videoRedditItems.length > 0) {
          combinedResults.push(...videoRedditItems.map(mapFreeItemToQuickResult));
        }
      }
    } else {
      try {
        const searxng = await querySearxngCategory({
          query,
          tab,
          pageno,
          safeSearchOff: effectiveSafeSearchOff,
          searxngUrl: opts.searxngUrl,
          searchCategory: effectiveCategory,
        });
        combinedResults = searxng.results;
        unresponsiveEngines = searxng.unresponsiveEngines;
      } catch {
        // SearXNG failed or timed out — fall back to Zero-Key DuckDuckGo below
      }
    }

    // Zero-key DuckDuckGo fallback if all primary engines returned 0 results
    // (In tab === 'videos', NEVER fall back to general text-only web links)
    if (combinedResults.length === 0 && tab !== 'videos') {
      const ddgFallback = await fetchZeroKeyDuckDuckGoFallback({
        query,
        isVideo: false,
        safeSearchOff: effectiveSafeSearchOff,
      });
      combinedResults = ddgFallback.map((d) => ({
        title: d.title,
        url: d.url,
        snippet: d.snippet,
        thumbnail: d.thumbnail,
        engine: d.engine,
        engines: d.engines,
        enginesMatched: d.engines,
        displayDomain: d.displayDomain,
      }));
    }

    const qaOutcome = runQaFusionPipeline(combinedResults, {
      query,
      category: effectiveCategory,
      tab,
      isVideoSearch: tab === 'videos',
      safeSearchOff: effectiveSafeSearchOff,
      customBlockedDomains: opts.customBlockedDomains,
      customBoostDomains: opts.customBoostDomains,
    });

    let finalResults = qaOutcome.items;

    if (tab === 'videos' && finalResults.length > 0) {
      // Only apply the 2-card Vimeo/Dailymotion cap and shouldDropVimeo when nonVimeoDmCount >= 4;
      // when nonVimeoDmCount < 4, allow up to 12 Vimeo/Dailymotion results so pages are not starved to 2 cards.
      // Exception: in isUnfiltered mode, always cap dailymotion.com at max 2 per page unless explicitly searched.
      const nonVimeoDmCount = finalResults.filter(
        (r) => !isVimeoOrDailymotionResult(r.url, r.displayDomain)
      ).length;
      const nonSfwSocialCount = finalResults.filter(
        (r) => !isMainstreamSfwSocialVideoPlatform(r.url, r.displayDomain)
      ).length;
      const shouldDropVimeo =
        nonVimeoDmCount >= 4 &&
        (effectiveSafeSearchOff ||
          requestedCategory === 'anime' ||
          effectiveCategory === 'anime' ||
          intent.resolvedCategory === 'anime' ||
          String(opts.category || '').toLowerCase() === 'anime');
      const queryAsksForVimeoOrDm = /\b(?:vimeo|dailymotion|dai\.ly)\b/i.test(query);
      const queryExplicitlyNamesDailymotion = /\b(?:dailymotion|dai\.ly)\b/i.test(query);
      const maxVimeoDmPerPage = nonVimeoDmCount >= 4 ? 2 : 12;
      let vimeoDmPageCount = 0;
      let dailymotionUnfilteredCount = 0;

      const filterVideoCandidate = (item: QuickSearchResultItem): boolean => {
        if (
          isBlockedAnimatedOrBooruNsfw(item, query) ||
          isBlockedByPermanentMinorSafetyGuard(item, query) ||
          isBlockedByPermanentAbuseGuard(item, query)
        ) {
          return false;
        }
        if (isAiGeneratorAdBaitOrInfographicSpam(item)) {
          return false;
        }
        if (
          isNonVideoComicOrMangaResult(
            item.url,
            item.displayDomain,
            item.title,
            item.snippet
          )
        ) {
          return false;
        }
        if (!item.displayDomain || item.displayDomain.toLowerCase() === 'web') {
          return false;
        }
        if (isWikimediaDomainOrVideoNoise(item, item.url, item.displayDomain)) {
          return false;
        }
        if (shouldDropVimeo && isVimeoResult(item.url, item.displayDomain)) {
          return false;
        }
        const host = extractCleanUrlHostname(item.url || item.displayDomain || '');
        const reg = extractRegistrableDomain(item.url || item.displayDomain || '');
        const isDailymotionHost =
          host === 'dailymotion.com' ||
          host.endsWith('.dailymotion.com') ||
          host === 'dai.ly' ||
          reg === 'dailymotion.com' ||
          reg === 'dai.ly';
        if (isUnfiltered && !queryExplicitlyNamesDailymotion && isDailymotionHost) {
          if (dailymotionUnfilteredCount >= 2) {
            return false;
          }
          dailymotionUnfilteredCount++;
        }

        const explicitPlatform = queryExplicitlyNamesPlatform(
          query,
          item.url,
          item.displayDomain
        );
        if (
          isStrictTitleOverlapSfwSocialHost(item.url, item.displayDomain) &&
          !explicitPlatform
        ) {
          if (calculateKeywordMatch(query, item.title) < 0.5) {
            return false;
          }
        }
        if (
          isUnfiltered &&
          nonSfwSocialCount >= 4 &&
          (isMainstreamSfwSocialVideoPlatform(item.url, item.displayDomain) ||
            host === 'x.com' ||
            host.endsWith('.x.com') ||
            reg === 'x.com' ||
            host === 'twitter.com' ||
            host.endsWith('.twitter.com') ||
            reg === 'twitter.com') &&
          !explicitPlatform
        ) {
          if (
            host === 'tiktok.com' ||
            host.endsWith('.tiktok.com') ||
            reg === 'tiktok.com' ||
            host === 'youtube.com' ||
            host.endsWith('.youtube.com') ||
            host === 'youtu.be' ||
            reg === 'youtube.com' ||
            reg === 'youtu.be' ||
            host === 'bilibili.com' ||
            host.endsWith('.bilibili.com') ||
            reg === 'bilibili.com' ||
            host === 'vimeo.com' ||
            host.endsWith('.vimeo.com') ||
            reg === 'vimeo.com' ||
            host === 'x.com' ||
            host.endsWith('.x.com') ||
            reg === 'x.com' ||
            host === 'twitter.com' ||
            host.endsWith('.twitter.com') ||
            reg === 'twitter.com'
          ) {
            return false;
          }
        }
        const isVimeoOrDm = isVimeoOrDailymotionResult(item.url, item.displayDomain);
        if (!isVimeoOrDm || queryAsksForVimeoOrDm) {
          return true;
        }
        // Check ONLY item.title and URL path slug (NEVER item.snippet)
        const textOverlap = calculateKeywordMatch(
          query,
          `${item.title} ${extractUrlPathSlugText(item.url)}`
        );
        const minOverlap = nonVimeoDmCount >= 4 ? 0.65 : 0.25;
        if (
          textOverlap < minOverlap &&
          (combinedResults.length > 12 || nonVimeoDmCount >= 4)
        ) {
          return false;
        }
        if (vimeoDmPageCount >= maxVimeoDmPerPage) {
          return false;
        }
        vimeoDmPageCount++;
        return true;
      };

      const preFilteredVideoCandidates = finalResults.filter(filterVideoCandidate);

      // Run Video Classifier Engine (`classifyVideoResult`) on all merged candidates,
      // drop `'drop'` items (preserving `-80` short_form_social fallback only if < 4 items survive),
      // sort using `scoreAdjustment`, and flag `thumbNeedsReplacement` (including blurred Bing OVP thumbs).
      type QaVideoItem = (typeof finalResults)[number];
      type ClassifiedVideoEntry = {
        item: QaVideoItem & {
          thumbNeedsReplacement?: boolean;
        };
        sortScore: number;
        originalIdx: number;
      };
      const keptOrDemotedEntries: ClassifiedVideoEntry[] = [];
      const fallbackEntries: ClassifiedVideoEntry[] = [];

      const classifyAndCollect = (
        candidates: QaVideoItem[],
        idxOffset = 0
      ) => {
        candidates.forEach((candidate, idx) => {
          const classification = classifyVideoResult(candidate, {
            query,
            safeSearchOff: effectiveSafeSearchOff,
            effectiveCategory,
          });

          if (
            classification.videoKind === 'safety_blocked' ||
            classification.videoKind === 'snippet_only_spam'
          ) {
            return;
          }

          const baseScore =
            typeof candidate.qaScore === 'number' ? candidate.qaScore : 50;
          const enrichedCandidate = {
            ...candidate,
            ...(classification.thumbNeedsReplacement
              ? { thumbNeedsReplacement: true }
              : {}),
          };

          if (classification.action === 'drop') {
            if (classification.videoKind === 'short_form_social') {
              fallbackEntries.push({
                item: enrichedCandidate,
                sortScore: baseScore - 80,
                originalIdx: idxOffset + idx,
              });
            }
            return;
          }

          keptOrDemotedEntries.push({
            item: enrichedCandidate,
            sortScore: baseScore + classification.scoreAdjustment,
            originalIdx: idxOffset + idx,
          });
        });
      };

      classifyAndCollect(preFilteredVideoCandidates, 0);

      // If surviving video results after classification are < 10,
      // fetch 1 more fetchDuckDuckGoVideos cursor batch (and an unfiltered companion -site: batch if still < 10)
      // and merge/dedupe so every page has 12-24 videos with sharp tse*.explicit.bing.net thumbnails.
      const seenVideoUrls = new Set(
        keptOrDemotedEntries.map((e) => e.item.url.trim())
      );

      const mergeSupplementaryDdgBatch = (
        batchItems: FreeProviderSearchItem[],
        idxBase: number
      ) => {
        if (batchItems.length === 0) return;
        const rawExtraMapped = batchItems
          .map(mapFreeItemToQuickResult)
          .filter((item) => !seenVideoUrls.has(item.url.trim()));
        if (rawExtraMapped.length === 0) return;
        const extraQa = runQaFusionPipeline(rawExtraMapped, {
          query,
          category: effectiveCategory,
          tab,
          isVideoSearch: true,
          safeSearchOff: effectiveSafeSearchOff,
          customBlockedDomains: opts.customBlockedDomains,
          customBoostDomains: opts.customBoostDomains,
        });
        const extraFiltered = extraQa.items.filter((item) => {
          if (seenVideoUrls.has(item.url.trim())) return false;
          const ok = filterVideoCandidate(item);
          if (ok) seenVideoUrls.add(item.url.trim());
          return ok;
        });
        classifyAndCollect(extraFiltered, idxBase);
      };

      const countSharpKeptEntries = () =>
        keptOrDemotedEntries.filter((e) => !e.item.thumbNeedsReplacement).length;

      if (
        (keptOrDemotedEntries.length < 10 || countSharpKeptEntries() < 10) &&
        videoNextCursor
      ) {
        try {
          const extraBatch = await fetchDuckDuckGoVideos(
            activeDdgVideoQuery,
            effectiveSafeSearchOff,
            {
              baseQueryForMatch: query,
              pageno: pageno + 1,
              nextCursor: videoNextCursor,
            }
          );
          if (extraBatch.nextCursor) {
            videoNextCursor = extraBatch.nextCursor;
          }
          mergeSupplementaryDdgBatch(
            extraBatch.items,
            preFilteredVideoCandidates.length + keptOrDemotedEntries.length
          );
        } catch {
          // Keep existing classified entries if supplementary batch fails
        }
      }

      if (
        (keptOrDemotedEntries.length < 10 || countSharpKeptEntries() < 10) &&
        shouldExcludeSocialFromDdgVideos
      ) {
        const companionModifiers =
          pageno % 2 === 1 ? ['uncensored', 'episode'] : ['episode', 'uncensored'];
        for (const mod of companionModifiers) {
          if (countSharpKeptEntries() >= 12) break;
          if (new RegExp(`\\b${mod}\\b`, 'i').test(query)) continue;
          const companionDdgQuery = `${query} ${mod} -site:youtube.com -site:tiktok.com -site:x.com -site:twitter.com -site:dailymotion.com`;
          try {
            const compBatch = await fetchDuckDuckGoVideos(
              companionDdgQuery,
              effectiveSafeSearchOff,
              {
                baseQueryForMatch: query,
                pageno: 1,
              }
            );
            if (!videoNextCursor && compBatch.nextCursor) {
              videoNextCursor = compBatch.nextCursor;
            }
            mergeSupplementaryDdgBatch(
              compBatch.items,
              preFilteredVideoCandidates.length + keptOrDemotedEntries.length
            );
          } catch {
            // ignore companion batch failure
          }
        }
      }

      const activeVideoEntries =
        keptOrDemotedEntries.length >= 4
          ? keptOrDemotedEntries
          : [...keptOrDemotedEntries, ...fallbackEntries];

      activeVideoEntries.sort((a, b) =>
        b.sortScore !== a.sortScore
          ? b.sortScore - a.sortScore
          : a.originalIdx - b.originalIdx
      );

      // Enforce a strict max 2 results per domain per page on tab === 'videos' in unfiltered/adult mode
      // (while allowing normal SFW searches dominated by mainstream video hosts like YouTube to return >= 12 results).
      const maxPerDomainVideoCap = isUnfiltered ? 2 : 12;

      const preEnrichDomainCounts = new Map<string, number>();
      const diverseVideoEntries = activeVideoEntries.filter((entry) => {
        const domKey = (
          entry.item.displayDomain ||
          extractRegistrableDomain(entry.item.url) ||
          ''
        )
          .trim()
          .toLowerCase();
        if (!domKey) return true;
        const count = preEnrichDomainCounts.get(domKey) || 0;
        if (count >= maxPerDomainVideoCap) return false;
        preEnrichDomainCounts.set(domKey, count + 1);
        return true;
      });

      const classifiedVideoResults = diverseVideoEntries.map((entry) => entry.item);

      // Upgrade up to top 24 video results missing a crisp thumbnail (or flagged with thumbNeedsReplacement,
      // including blurred Bing OVP thumbnails) to og:image / twitter:image / <video poster> covers,
      // while ALWAYS preserving the original thumbnail if scraping fails, times out, or returns a placeholder/403.
      const topSlice = classifiedVideoResults.slice(0, 24);
      const originalThumbs = topSlice.map((item) => item.thumbnail || item.imgSrc);
      const restSlice = classifiedVideoResults.slice(24);
      const enrichedTop = await enrichMissingThumbnails(topSlice, 24, { timeoutMs: 2800 });
      const preservedTop = enrichedTop.map((item, idx) => {
        const origThumb = originalThumbs[idx];
        if (!item.thumbnail && origThumb) {
          return { ...item, thumbnail: origThumb };
        }
        return item;
      });
      const mergedAfterEnrich = [...preservedTop, ...restSlice];

      // Post-enrichment thumbnail quality & host tier pass:
      // - Never delete hanime.tv or major video sites just because Google returned encrypted-tbn;
      //   instead sort sharp-thumbnail videos ahead of encrypted-tbn items with a mild -15 penalty.
      // - Demote low-quality scraper/aggregator mirrors (lewdvault.com, mejav.tv, hdongman.me, brasilhentai.club)
      //   by -30 below established video hosts (hanime.tv, eporner.com, pornhub.com, xvideos.com, spankbang.com,
      //   redtube.com, rule34video.com, hentaiporn.tube, saradahentai.com).
      const ENCRYPTED_TBN_THUMB_RE =
        /^https?:\/\/(?:encrypted-tbn\d*\.gstatic\.com|www\.gstatic\.com\/images\?q=tbn:)/i;

      const postEnrichScored = mergedAfterEnrich.map((item, idx) => {
        const origThumb = idx < originalThumbs.length ? originalThumbs[idx] : item.thumbnail;
        const currentThumb = (item.thumbnail || item.imgSrc || '').trim();
        const wasReplacedWithNewThumb = Boolean(
          currentThumb && origThumb && currentThumb !== origThumb
        );
        const isEncryptedTbn = ENCRYPTED_TBN_THUMB_RE.test(currentThumb);
        const isStillLowResOrBlurry =
          !currentThumb ||
          isEncryptedTbn ||
          isTinyOrBlurryLowResThumbnail(currentThumb) ||
          isBlurredBingOvpAdultThumbnail(
            currentThumb,
            item.url,
            item.displayDomain,
            item,
            isUnfiltered
          );
        const stillNeedsReplacement =
          isStillLowResOrBlurry ||
          (Boolean(item.thumbNeedsReplacement) && !wasReplacedWithNewThumb);

        const isLowQualityScraper = isLowQualityVideoScraperMirror(
          item.url,
          item.displayDomain
        );
        const isEstablishedHost = isEstablishedVideoHost(
          item.url,
          item.displayDomain
        );

        const baseQaScore = typeof item.qaScore === 'number' ? item.qaScore : 50;
        const thumbPenalty = stillNeedsReplacement ? 15 : 0;
        const scraperPenalty = isLowQualityScraper ? 30 : 0;
        const adjustedQaScore = Math.max(
          1,
          Math.min(99, baseQaScore - thumbPenalty - scraperPenalty)
        );
        const baseSortScore =
          idx < diverseVideoEntries.length
            ? diverseVideoEntries[idx].sortScore
            : baseQaScore;
        const adjustedSortScore =
          baseSortScore -
          thumbPenalty -
          scraperPenalty +
          (isEstablishedHost ? 15 : 0);

        return {
          item: {
            ...item,
            qaScore: adjustedQaScore,
            thumbNeedsReplacement: stillNeedsReplacement,
          },
          adjustedSortScore,
          isEncryptedTbn,
          stillNeedsReplacement,
          idx,
        };
      });

      postEnrichScored.sort((a, b) =>
        b.adjustedSortScore !== a.adjustedSortScore
          ? b.adjustedSortScore - a.adjustedSortScore
          : a.idx - b.idx
      );

      // Final per-domain diversity enforcement on tab === 'videos'
      const postEnrichDomainCounts = new Map<string, number>();
      const finalPostEnrichEntries = postEnrichScored.filter((entry) => {
        const domKey = (
          entry.item.displayDomain ||
          extractRegistrableDomain(entry.item.url) ||
          ''
        )
          .trim()
          .toLowerCase();
        if (!domKey) return true;
        const count = postEnrichDomainCounts.get(domKey) || 0;
        if (count >= maxPerDomainVideoCap) return false;
        postEnrichDomainCounts.set(domKey, count + 1);
        return true;
      });

      finalResults = finalPostEnrichEntries.map((entry) => entry.item);
    }

    // Optional Visual Minor-Safety Batch Filter ONLY when effectiveSafeSearchOff === true and query is explicit adult or unfiltered
    if (
      tab === 'videos' &&
      effectiveSafeSearchOff &&
      (isExplicitAdultQuery || effectiveCategory === 'unfiltered') &&
      Boolean(process.env.GEMINI_API_KEY) &&
      finalResults.length > 0
    ) {
      finalResults = await filterSuspiciousThumbnailsWithVision(finalResults, query, {
        timeoutMs: 3500,
        safeSearchOff: effectiveSafeSearchOff,
        effectiveCategory,
      });
    }

    return {
      results: finalResults,
      query,
      tab,
      pageno,
      unresponsiveEngines,
      ...(videoNextCursor ? { nextCursor: videoNextCursor } : {}),
      qaTelemetry: qaOutcome.qaTelemetry,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Quick search failed';
    return {
      error: true,
      message,
      paragraphs: [],
      kind: 'unsupported',
      results: [],
      query,
      tab,
      pageno,
      unresponsiveEngines: [],
    };
  }
}
