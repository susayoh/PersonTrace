/**
 * server/search/freeProviders.ts
 * Zero-guest-key search providers:
 * 1. Direct DuckDuckGo Web HTML Scraper (0 keys, 0 credits)
 * 2. Direct Reddit Public JSON Search (0 keys, 0 credits)
 * 3. YouTube Data API v3 Search + Video Details Batch Enricher (10k free units/day + 10-min cache)
 */

import { decodeHtmlEntities } from './readerView';
import {
  extractCleanUrlHostname,
  extractRegistrableDomain,
  isUntrustedMediaOrMalwareResult,
  unwrapSearchRedirectUrl,
  upgradeMediaThumbnailResolution,
} from './searchUtils';
import {
  buildAdultSafetyExcludedQuery,
  isBlockedAnimatedOrBooruNsfw,
  isBlockedByPermanentMinorSafetyGuard,
  isExplicitAdultVideoQuery,
} from './qaEngine';
import { isBlockedByPermanentAbuseGuard } from './videoClassifier';

const PROVIDER_TIMEOUT_MS = 5000;
const PUBLIC_VIDEO_JSON_TIMEOUT_MS = 4000;

export interface FreeProviderSearchItem {
  title: string;
  url: string;
  snippet: string;
  thumbnail?: string;
  imgSrc?: string;
  duration?: string;
  publishedDate?: string;
  channelOrAuthor?: string;
  subreddit?: string;
  isVideo: boolean;
  engine: string;
  engines: string[];
  enginesMatched: string[];
  displayDomain: string;
}

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const REDDIT_USER_AGENT = 'PersonTrace/1.0 (Forensic Media Search Engine)';

function stripHtmlTags(raw: string): string {
  return decodeHtmlEntities(String(raw || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function deriveYouTubeThumbFromUrl(url: string): string | undefined {
  const ytMatch = url.match(/(?:v=|\/embed\/|\/shorts\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  if (ytMatch?.[1]) {
    return `https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg`;
  }
  return undefined;
}

function isLikelyVideoUrl(url: string, domain: string): boolean {
  const lower = url.toLowerCase();
  if (
    domain === 'youtube.com' ||
    domain === 'youtu.be' ||
    domain === 'vimeo.com' ||
    domain === 'tiktok.com' ||
    domain === 'twitch.tv' ||
    domain === 'streamable.com' ||
    domain === 'v.redd.it'
  ) {
    return true;
  }
  return /\.(?:mp4|webm|mov|m4v)(?:$|[?#])/i.test(lower) || /\/(?:watch|video|videos|shorts|clip|clips)\b/i.test(lower);
}

/**
 * 1. Direct DuckDuckGo Web Search (0 keys, 0 credits)
 * Fetches https://html.duckduckgo.com/html/?q=...&kl=us-en&kp=${safeSearchOff ? '-2' : '1'}
 * with a 5000ms timeout and realistic browser User-Agent.
 * Never throws on timeout or CAPTCHA — returns [].
 */
export async function fetchDirectDuckDuckGoWeb(
  query: string,
  safeSearchOff: boolean,
  fetchImpl: typeof fetch = fetch
): Promise<FreeProviderSearchItem[]> {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return [];

  const kp = safeSearchOff ? '-2' : '1';
  const endpoint = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleanQuery)}&kl=us-en&kp=${kp}`;

  try {
    const resp = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(5000),
    });

    if (!resp.ok) return [];
    const html = await resp.text();
    if (!html || html.includes('anomaly-modal') || html.includes('cc=bot')) {
      return [];
    }

    const items: FreeProviderSearchItem[] = [];
    const seenUrls = new Set<string>();

    const blockRegex =
      /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)?/gi;

    let match: RegExpExecArray | null;
    while ((match = blockRegex.exec(html)) !== null && items.length < 22) {
      const rawHref = decodeHtmlEntities(match[1] || '').trim();
      if (!rawHref) continue;

      // Skip DuckDuckGo ad redirect entries (duckduckgo.com/y.js)
      if (rawHref.includes('duckduckgo.com/y.js') || rawHref.includes('/y.js?')) {
        continue;
      }

      const normalizedHref = rawHref.startsWith('//') ? `https:${rawHref}` : rawHref;
      const cleanUrl = unwrapSearchRedirectUrl(normalizedHref) || normalizedHref;
      if (
        !cleanUrl ||
        !/^https?:\/\//i.test(cleanUrl) ||
        cleanUrl.includes('duckduckgo.com/y.js') ||
        cleanUrl.includes('duckduckgo.com')
      ) {
        continue;
      }

      const dedupKey = cleanUrl.toLowerCase();
      if (seenUrls.has(dedupKey)) continue;
      seenUrls.add(dedupKey);

      const displayDomain =
        extractRegistrableDomain(cleanUrl) || extractCleanUrlHostname(cleanUrl) || 'web';
      const title = stripHtmlTags(match[2] || '') || displayDomain;
      const snippet = stripHtmlTags(match[3] || match[4] || '') || `Web result on ${displayDomain}`;
      const thumbnail = deriveYouTubeThumbFromUrl(cleanUrl);
      const isVideo = isLikelyVideoUrl(cleanUrl, displayDomain);

      items.push({
        title,
        url: cleanUrl,
        snippet,
        thumbnail,
        isVideo,
        engine: 'duckduckgo',
        engines: ['duckduckgo'],
        enginesMatched: ['duckduckgo'],
        displayDomain,
      });
    }

    return items;
  } catch {
    return [];
  }
}

const IGNORED_REDDIT_THUMBNAILS = new Set([
  'self',
  'default',
  'nsfw',
  'spoiler',
  'image',
  'account',
  '',
]);

/**
 * 2. Direct Reddit JSON Search (0 keys, 0 credits)
 * Fetches https://www.reddit.com/search.json?q=...&limit=18&sort=relevance&include_over_18=${safeSearchOff ? 'on' : 'off'}
 * with User-Agent PersonTrace/1.0 and 5000ms timeout.
 * Never throws — returns [].
 */
export async function fetchDirectRedditSearch(
  query: string,
  safeSearchOff: boolean,
  fetchImpl: typeof fetch = fetch
): Promise<FreeProviderSearchItem[]> {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return [];

  const includeOver18 = safeSearchOff ? 'on' : 'off';
  const endpoint =
    `https://www.reddit.com/search.json` +
    `?q=${encodeURIComponent(cleanQuery)}` +
    `&limit=18` +
    `&sort=relevance` +
    `&include_over_18=${includeOver18}`;

  try {
    const resp = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        'User-Agent': REDDIT_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(5000),
    });

    if (!resp.ok) return [];
    const payload = (await resp.json()) as {
      data?: {
        children?: Array<{
          data?: Record<string, any>;
        }>;
      };
    };

    const children = Array.isArray(payload?.data?.children) ? payload.data.children : [];
    const items: FreeProviderSearchItem[] = [];
    const seenUrls = new Set<string>();

    for (const child of children) {
      const post = child?.data;
      if (!post || typeof post !== 'object') continue;
      if (!safeSearchOff && post.over_18 === true) continue;

      const rawTitle = decodeHtmlEntities(String(post.title || '').trim());
      if (!rawTitle) continue;

      const permalink = typeof post.permalink === 'string' && post.permalink.trim()
        ? `https://www.reddit.com${post.permalink.startsWith('/') ? '' : '/'}${post.permalink.trim()}`
        : '';

      const externalOrDestUrl = String(
        post.url_overridden_by_dest || post.url || ''
      ).trim();

      // Prefer external media/video URL when present (or Reddit thread permalink for image/gallery/self posts)
      const isDirectImageFile = /\.(?:jpe?g|png|gif|webp)(?:$|[?#])/i.test(externalOrDestUrl);
      const preferredRawUrl =
        externalOrDestUrl &&
        /^https?:\/\//i.test(externalOrDestUrl) &&
        !isDirectImageFile &&
        !externalOrDestUrl.includes('i.redd.it')
          ? externalOrDestUrl
          : permalink || externalOrDestUrl;

      const cleanUrl = unwrapSearchRedirectUrl(preferredRawUrl) || preferredRawUrl;
      if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) continue;

      const dedupKey = cleanUrl.toLowerCase();
      if (seenUrls.has(dedupKey)) continue;
      seenUrls.add(dedupKey);

      // Extract high-res preview image or valid thumbnail (ignoring "self", "default", "nsfw", "spoiler")
      let thumbnail: string | undefined;
      const previewSourceUrl = post.preview?.images?.[0]?.source?.url;
      if (typeof previewSourceUrl === 'string' && /^https?:\/\//i.test(previewSourceUrl)) {
        thumbnail = decodeHtmlEntities(previewSourceUrl);
      } else if (typeof post.thumbnail === 'string') {
        const rawThumb = post.thumbnail.trim();
        if (
          !IGNORED_REDDIT_THUMBNAILS.has(rawThumb.toLowerCase()) &&
          /^https?:\/\//i.test(rawThumb)
        ) {
          thumbnail = decodeHtmlEntities(rawThumb);
        }
      }
      if (!thumbnail && isDirectImageFile) {
        thumbnail = externalOrDestUrl;
      }
      if (!thumbnail) {
        thumbnail = deriveYouTubeThumbFromUrl(cleanUrl);
      }
      if (thumbnail) {
        thumbnail = upgradeMediaThumbnailResolution(thumbnail) || thumbnail;
      }

      const createdUtc = Number(post.created_utc);
      const publishedDate =
        Number.isFinite(createdUtc) && createdUtc > 0
          ? new Date(createdUtc * 1000).toISOString().split('T')[0]
          : undefined;

      const subreddit =
        typeof post.subreddit_name_prefixed === 'string' && post.subreddit_name_prefixed.trim()
          ? post.subreddit_name_prefixed.trim()
          : typeof post.subreddit === 'string' && post.subreddit.trim()
            ? `r/${post.subreddit.trim()}`
            : 'r/reddit';

      const displayDomain =
        extractRegistrableDomain(cleanUrl) ||
        extractCleanUrlHostname(cleanUrl) ||
        'reddit.com';

      const isVideo = Boolean(
        post.is_video ||
          post.media?.reddit_video ||
          isLikelyVideoUrl(cleanUrl, displayDomain)
      );

      const selftext = stripHtmlTags(String(post.selftext || '')).slice(0, 180);
      const scoreCount = typeof post.score === 'number' ? `${post.score} pts` : '';
      const commentCount =
        typeof post.num_comments === 'number' ? `${post.num_comments} comments` : '';
      const metaPrefix = [subreddit, scoreCount, commentCount].filter(Boolean).join(' · ');
      const snippet = selftext ? `${metaPrefix} — ${selftext}` : `${metaPrefix} — ${rawTitle}`;

      items.push({
        title: rawTitle,
        url: cleanUrl,
        snippet,
        thumbnail,
        publishedDate,
        channelOrAuthor: subreddit,
        subreddit,
        isVideo,
        engine: 'reddit',
        engines: ['reddit'],
        enginesMatched: ['reddit'],
        displayDomain,
      });
    }

    return items;
  } catch {
    return [];
  }
}

/**
 * 2b. Direct DuckDuckGo Videos Search (`v.js` JSON endpoint, 0 keys, 0 credits)
 * Extracts `vqd` token using the same flow as fetchDuckDuckGoImages, then queries
 * https://duckduckgo.com/v.js?l=us-en&o=json&q=...&vqd=...&f=,,,,,&p=${safeSearchOff ? '-1' : '1'}
 * plus &s=... / nextCursor when pageno > 1 so Pages 2-4 return new results instead of repeating Page 1.
 */
export async function fetchDuckDuckGoVideos(
  query: string,
  safeSearchOff: boolean,
  options?: {
    baseQueryForMatch?: string;
    pageno?: number;
    nextCursor?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }
): Promise<{ items: FreeProviderSearchItem[]; nextCursor?: string }> {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return { items: [] };
  const baseQuery = String(options?.baseQueryForMatch || cleanQuery).trim();
  if (
    isBlockedByPermanentMinorSafetyGuard({ title: baseQuery }, baseQuery) ||
    isBlockedByPermanentAbuseGuard({ title: baseQuery }, baseQuery)
  ) {
    return { items: [] };
  }

  const upstreamQuery =
    safeSearchOff && isExplicitAdultVideoQuery(baseQuery)
      ? buildAdultSafetyExcludedQuery(cleanQuery)
      : cleanQuery;

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : PROVIDER_TIMEOUT_MS;
  const pageno =
    typeof options?.pageno === 'number' && options.pageno >= 1
      ? Math.floor(options.pageno)
      : 1;
  const rawNextCursor =
    typeof options?.nextCursor === 'string' && options.nextCursor.trim()
      ? options.nextCursor.trim()
      : undefined;

  const hasSiteExclusions = /\s-site:/i.test(cleanQuery);

  try {
    let vqd = '';
    // If nextCursor already embeds a vqd parameter, extract it first as a fast path
    if (rawNextCursor) {
      const cursorVqdMatch = rawNextCursor.match(/(?:^|[?&])vqd=([0-9-]+)/i);
      if (cursorVqdMatch?.[1]) {
        vqd = cursorVqdMatch[1];
      }
    }

    if (!vqd) {
      const tokenEndpoint = `https://duckduckgo.com/?q=${encodeURIComponent(upstreamQuery)}&iax=videos&ia=videos`;
      const tokenResp = await fetchImpl(tokenEndpoint, {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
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
    }

    if (!vqd) {
      const fallbackResp = await fetchImpl(
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(upstreamQuery)}`,
        {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_USER_AGENT,
            Accept: 'text/html',
          },
          signal: AbortSignal.timeout(timeoutMs),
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
    }

    if (!vqd) return { items: [] };

    const pParam = safeSearchOff ? '-1' : '1';
    let offsetParam = '';
    if (rawNextCursor) {
      const sMatch = rawNextCursor.match(/(?:^|[?&])s=([^&]+)/i);
      if (sMatch?.[1]) {
        offsetParam = `&s=${encodeURIComponent(decodeURIComponent(sMatch[1]))}`;
      } else if (/^\d+$/.test(rawNextCursor)) {
        offsetParam = `&s=${rawNextCursor}`;
      }
    } else if (pageno > 1 && !hasSiteExclusions) {
      offsetParam = `&s=${(pageno - 1) * 30}`;
    }

    const vjsEndpoint =
      `https://duckduckgo.com/v.js` +
      `?l=us-en&o=json&q=${encodeURIComponent(upstreamQuery)}` +
      `&vqd=${encodeURIComponent(vqd)}&f=,,,,,&p=${pParam}${offsetParam}`;

    const videoResp = await fetchImpl(vjsEndpoint, {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json, text/javascript, */*; q=0.01',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: 'https://duckduckgo.com/',
        'X-Requested-With': 'XMLHttpRequest',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!videoResp.ok) return { items: [] };
    const rawText = await videoResp.text();
    let payload: {
      next?: string;
      results?: Array<{
        content?: string;
        url?: string;
        embed_url?: string;
        title?: string;
        description?: string;
        duration?: string;
        published?: string;
        uploader?: string;
        publisher?: string;
        image?: string;
        thumbnail?: string;
        images?: {
          large?: string;
          medium?: string;
          small?: string;
          motion?: string;
        };
      }>;
    };
    try {
      payload = JSON.parse(rawText);
    } catch {
      return { items: [] };
    }

    let rawResults = Array.isArray(payload?.results) ? payload.results : [];
    let nextCursor =
      typeof payload?.next === 'string' && payload.next.trim()
        ? payload.next.trim()
        : undefined;

    // When a -site: excluded query is requested on pageno > 1 without an explicit nextCursor,
    // DDG v.js requires fetching page 1 first to obtain the exact &s= cursor for page 2
    if (hasSiteExclusions && pageno > 1 && !rawNextCursor && nextCursor) {
      const sMatch2 = nextCursor.match(/(?:^|[?&])s=([^&]+)/i);
      const cursorVqd2 = nextCursor.match(/(?:^|[?&])vqd=([0-9-]+)/i)?.[1] || vqd;
      if (sMatch2?.[1]) {
        const page2Endpoint =
          `https://duckduckgo.com/v.js` +
          `?l=us-en&o=json&q=${encodeURIComponent(cleanQuery)}` +
          `&vqd=${encodeURIComponent(cursorVqd2)}&f=,,,,,&p=${pParam}&s=${encodeURIComponent(
            decodeURIComponent(sMatch2[1])
          )}`;
        try {
          const resp2 = await fetchImpl(page2Endpoint, {
            method: 'GET',
            headers: {
              'User-Agent': BROWSER_USER_AGENT,
              Accept: 'application/json, text/javascript, */*; q=0.01',
              'Accept-Language': 'en-US,en;q=0.9',
              Referer: 'https://duckduckgo.com/',
              'X-Requested-With': 'XMLHttpRequest',
            },
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (resp2.ok) {
            const payload2 = JSON.parse(await resp2.text()) as typeof payload;
            const results2 = Array.isArray(payload2?.results) ? payload2.results : [];
            if (results2.length > 0) {
              // Prepend page 2 results followed by page 1 results so pageno > 1 has fresh results AND full pool depth
              rawResults = [...results2, ...rawResults];
              if (typeof payload2?.next === 'string' && payload2.next.trim()) {
                nextCursor = payload2.next.trim();
              }
            }
          }
        } catch {
          // keep initial rawResults if page 2 cursor fetch fails
        }
      }
    }

    const items: FreeProviderSearchItem[] = [];
    const seenUrls = new Set<string>();

    for (const r of rawResults) {
      const rawUrl = String(r.content || r.url || r.embed_url || '').trim();
      const pageUrl = unwrapSearchRedirectUrl(rawUrl) || rawUrl;
      if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) continue;

      const dedupKey = pageUrl.toLowerCase();
      if (seenUrls.has(dedupKey)) continue;

      const rawThumb =
        r.images?.large ||
        r.images?.medium ||
        r.images?.small ||
        r.images?.motion ||
        r.image ||
        r.thumbnail;
      const cleanRawThumb =
        typeof rawThumb === 'string' && rawThumb.trim() ? rawThumb.trim() : undefined;
      const upgradedThumb =
        upgradeMediaThumbnailResolution(cleanRawThumb, {
          preferPinterest736: true,
        }) ||
        cleanRawThumb ||
        deriveYouTubeThumbFromUrl(pageUrl);

      if (isUntrustedMediaOrMalwareResult(pageUrl, cleanRawThumb, upgradedThumb)) {
        continue;
      }

      const displayDomain =
        extractRegistrableDomain(pageUrl) ||
        extractCleanUrlHostname(pageUrl).replace(/^(?:www\d*|m|mobile)\./i, '');
      if (!displayDomain || displayDomain.toLowerCase() === 'web') {
        continue;
      }

      const title = stripHtmlTags(String(r.title || '')).trim() || displayDomain;
      const description = stripHtmlTags(String(r.description || '')).trim();
      const uploader = stripHtmlTags(String(r.uploader || r.publisher || '')).trim() || undefined;
      const duration =
        typeof r.duration === 'string' && r.duration.trim() ? r.duration.trim() : undefined;
      const publishedDate =
        typeof r.published === 'string' && r.published.trim()
          ? r.published.trim().split('T')[0]
          : undefined;
      const snippet =
        [uploader, description].filter(Boolean).join(' — ') ||
        description ||
        `Video on ${displayDomain}`;

      const candidateItem: FreeProviderSearchItem = {
        title,
        url: pageUrl,
        snippet,
        thumbnail: upgradedThumb,
        duration,
        publishedDate,
        channelOrAuthor: uploader,
        isVideo: true,
        engine: 'duckduckgo_videos',
        engines: ['duckduckgo_videos'],
        enginesMatched: ['duckduckgo_videos'],
        displayDomain,
      };

      if (
        isBlockedAnimatedOrBooruNsfw(candidateItem, baseQuery) ||
        isBlockedByPermanentMinorSafetyGuard(candidateItem, baseQuery) ||
        isBlockedByPermanentAbuseGuard(candidateItem, baseQuery)
      ) {
        continue;
      }

      seenUrls.add(dedupKey);
      items.push(candidateItem);
    }

    return { items, nextCursor };
  } catch {
    return { items: [] };
  }
}

// 10-minute in-memory cache Map (query::safeSearchOff::pageno) so repeat searches or tab switches spend 0 YouTube quota
const YOUTUBE_CACHE_TTL_MS = 10 * 60 * 1000;
const youtubeSearchCache = new Map<
  string,
  { expiresAt: number; items: FreeProviderSearchItem[] }
>();

// 5-minute, max-200-entry in-memory nextPageToken cache keyed by `${cleanQuery.toLowerCase()}|${safeSearchOff}|${pageno}`
const YOUTUBE_PAGE_TOKEN_TTL_MS = 5 * 60 * 1000;
const YOUTUBE_PAGE_TOKEN_MAX_ENTRIES = 200;
const youtubePageTokenCache = new Map<
  string,
  { expiresAt: number; pageToken: string }
>();

function setYouTubePageTokenCacheEntry(key: string, pageToken: string, now: number): void {
  if (!pageToken) return;
  if (youtubePageTokenCache.has(key)) {
    youtubePageTokenCache.delete(key);
  }
  // Evict expired entries first, then oldest if at max capacity
  for (const [k, v] of youtubePageTokenCache.entries()) {
    if (v.expiresAt <= now) {
      youtubePageTokenCache.delete(k);
    }
  }
  while (youtubePageTokenCache.size >= YOUTUBE_PAGE_TOKEN_MAX_ENTRIES) {
    const oldestKey = youtubePageTokenCache.keys().next().value;
    if (!oldestKey) break;
    youtubePageTokenCache.delete(oldestKey);
  }
  youtubePageTokenCache.set(key, {
    expiresAt: now + YOUTUBE_PAGE_TOKEN_TTL_MS,
    pageToken,
  });
}

function getYouTubePageTokenCacheEntry(key: string, now: number): string | undefined {
  const entry = youtubePageTokenCache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    youtubePageTokenCache.delete(key);
    return undefined;
  }
  return entry.pageToken;
}

/**
 * Formats an ISO 8601 YouTube duration (e.g. "PT1H4M9S", "PT3M42S", "PT45S") into MM:SS or HH:MM:SS.
 */
export function formatIso8601Duration(isoDuration?: string): string | undefined {
  if (!isoDuration || typeof isoDuration !== 'string') return undefined;
  const match = isoDuration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return undefined;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  if (hours === 0 && minutes === 0 && seconds === 0) return undefined;

  const pad2 = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${minutes}:${pad2(seconds)}`;
}

function formatCompactViewCount(rawCount?: string | number): string | undefined {
  const num = Number(rawCount);
  if (!Number.isFinite(num) || num < 0) return undefined;
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B views`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M views`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K views`;
  return `${num} views`;
}

export interface YouTubeSearchOptions {
  pageno?: number;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * 3. YouTube Data API v3 Video Search (10k free units/day)
 * Reads apiKey || process.env.YOUTUBE_API_KEY. If missing, immediately returns [].
 * Includes a 10-minute in-memory result cache Map and a 5-minute (max 200 entries)
 * nextPageToken cache keyed by `${cleanQuery.toLowerCase()}|${safeSearchOff}|${pageno}`
 * so pageno = 2, 3, 4 pass `&pageToken=...` instead of repeating Page 1 results.
 */
export async function fetchYouTubeDataApiVideos(
  query: string,
  safeSearchOff: boolean,
  apiKeyOrOptions?: string | YouTubeSearchOptions,
  legacyFetchImpl: typeof fetch = fetch
): Promise<FreeProviderSearchItem[]> {
  const optsObj: YouTubeSearchOptions =
    typeof apiKeyOrOptions === 'string'
      ? { apiKey: apiKeyOrOptions, fetchImpl: legacyFetchImpl }
      : apiKeyOrOptions && typeof apiKeyOrOptions === 'object'
        ? {
            ...apiKeyOrOptions,
            fetchImpl: apiKeyOrOptions.fetchImpl ?? legacyFetchImpl,
          }
        : { fetchImpl: legacyFetchImpl };

  const fetchImpl = optsObj.fetchImpl ?? fetch;
  const timeoutMs =
    typeof optsObj.timeoutMs === 'number' && optsObj.timeoutMs > 0
      ? optsObj.timeoutMs
      : PROVIDER_TIMEOUT_MS;
  const pageno =
    typeof optsObj.pageno === 'number' && optsObj.pageno >= 1
      ? Math.floor(optsObj.pageno)
      : 1;

  const resolvedKey = String(
    optsObj.apiKey ||
      (typeof process !== 'undefined' ? process.env.YOUTUBE_API_KEY : '') ||
      ''
  ).trim();
  if (!resolvedKey || resolvedKey === 'MY_YOUTUBE_API_KEY') {
    return [];
  }

  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return [];

  const cacheKey = `${cleanQuery.toLowerCase()}::${Boolean(safeSearchOff)}::${pageno}`;
  const now = Date.now();
  const cached = youtubeSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.items.map((item) => ({ ...item }));
  }

  const tokenLookupKey = `${cleanQuery.toLowerCase()}|${Boolean(safeSearchOff)}|${pageno}`;
  const pageTokenForThisPage =
    pageno > 1 ? getYouTubePageTokenCacheEntry(tokenLookupKey, now) : undefined;
  // If pageno > 1 and no nextPageToken was cached for this page, return [] instead of repeating Page 1 results
  if (pageno > 1 && !pageTokenForThisPage) {
    return [];
  }

  const safeSearchParam = safeSearchOff ? 'none' : 'moderate';
  const searchUrl =
    `https://www.googleapis.com/youtube/v3/search` +
    `?part=snippet` +
    `&type=video` +
    `&maxResults=15` +
    `&safeSearch=${safeSearchParam}` +
    `&q=${encodeURIComponent(cleanQuery)}` +
    (pageTokenForThisPage ? `&pageToken=${encodeURIComponent(pageTokenForThisPage)}` : '') +
    `&key=${encodeURIComponent(resolvedKey)}`;

  try {
    const searchResp = await fetchImpl(searchUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!searchResp.ok) return [];
    const searchJson = (await searchResp.json()) as {
      nextPageToken?: string;
      items?: Array<{
        id?: { videoId?: string };
        snippet?: {
          title?: string;
          description?: string;
          channelTitle?: string;
          publishedAt?: string;
          thumbnails?: {
            maxres?: { url?: string };
            high?: { url?: string };
            medium?: { url?: string };
            default?: { url?: string };
          };
        };
      }>;
    };

    if (typeof searchJson?.nextPageToken === 'string' && searchJson.nextPageToken.trim()) {
      const nextTokenKey = `${cleanQuery.toLowerCase()}|${Boolean(safeSearchOff)}|${pageno + 1}`;
      setYouTubePageTokenCacheEntry(nextTokenKey, searchJson.nextPageToken.trim(), now);
    }

    const rawItems = Array.isArray(searchJson?.items) ? searchJson.items : [];
    const videoIds: string[] = [];
    for (const item of rawItems) {
      const vid = String(item?.id?.videoId || '').trim();
      if (vid && !videoIds.includes(vid)) {
        videoIds.push(vid);
      }
    }

    if (videoIds.length === 0) {
      return [];
    }

    // Batch-fetch contentDetails (ISO duration) and statistics (viewCount)
    const detailsById = new Map<
      string,
      { duration?: string; viewCountLabel?: string }
    >();

    try {
      const detailsUrl =
        `https://www.googleapis.com/youtube/v3/videos` +
        `?part=contentDetails,statistics` +
        `&id=${encodeURIComponent(videoIds.join(','))}` +
        `&key=${encodeURIComponent(resolvedKey)}`;

      const detailsResp = await fetchImpl(detailsUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (detailsResp.ok) {
        const detailsJson = (await detailsResp.json()) as {
          items?: Array<{
            id?: string;
            contentDetails?: { duration?: string };
            statistics?: { viewCount?: string };
          }>;
        };
        const detailItems = Array.isArray(detailsJson?.items) ? detailsJson.items : [];
        for (const d of detailItems) {
          const id = String(d?.id || '').trim();
          if (!id) continue;
          detailsById.set(id, {
            duration: formatIso8601Duration(d?.contentDetails?.duration),
            viewCountLabel: formatCompactViewCount(d?.statistics?.viewCount),
          });
        }
      }
    } catch {
      // Non-fatal if batch details call fails; still return search snippet results
    }

    const results: FreeProviderSearchItem[] = [];
    for (const item of rawItems) {
      const videoId = String(item?.id?.videoId || '').trim();
      if (!videoId) continue;

      const snippetObj = item.snippet || {};
      const title = decodeHtmlEntities(String(snippetObj.title || '').trim()) || 'YouTube Video';
      const rawDesc = decodeHtmlEntities(String(snippetObj.description || '').trim());
      const channelTitle = decodeHtmlEntities(String(snippetObj.channelTitle || '').trim());
      const publishedDate =
        typeof snippetObj.publishedAt === 'string' && snippetObj.publishedAt.trim()
          ? snippetObj.publishedAt.trim().split('T')[0]
          : undefined;

      const thumbUrl =
        snippetObj.thumbnails?.high?.url ||
        snippetObj.thumbnails?.medium?.url ||
        snippetObj.thumbnails?.default?.url ||
        `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

      const details = detailsById.get(videoId);
      const snippetPrefix = [channelTitle, details?.viewCountLabel].filter(Boolean).join(' · ');
      const fullSnippet = [snippetPrefix, rawDesc].filter(Boolean).join(' — ') || 'YouTube Video';

      results.push({
        title,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        snippet: fullSnippet,
        thumbnail: thumbUrl,
        duration: details?.duration,
        publishedDate,
        channelOrAuthor: channelTitle || undefined,
        isVideo: true,
        engine: 'youtube_api',
        engines: ['youtube_api'],
        enginesMatched: ['youtube_api'],
        displayDomain: 'youtube.com',
      });
    }

    if (results.length > 0) {
      youtubeSearchCache.set(cacheKey, {
        expiresAt: now + YOUTUBE_CACHE_TTL_MS,
        items: results,
      });
    }

    return results;
  } catch {
    return [];
  }
}

export interface PublicVideoJsonOptions {
  pageno?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * 4. Eporner Public JSON API v2 (0 keys, 0 credits, Unfiltered Mode only)
 * Endpoint: https://www.eporner.com/api/v2/video/search/?query=${encodeURIComponent(query)}&per_page=15&page=${pageno}&thumbsize=big&order=top-weekly&gay=0&lq=1&format=json
 * Maps title, url, default_thumb.src (crisp unblurred HD CDN thumbnail), length_min (duration), added (publishedDate), isVideo: true, displayDomain: 'eporner.com'.
 * Immediately filters every item through isBlockedByPermanentMinorSafetyGuard & isBlockedByPermanentAbuseGuard.
 */
export async function fetchEpornerPublicVideos(
  query: string,
  safeSearchOff: boolean,
  options?: PublicVideoJsonOptions
): Promise<FreeProviderSearchItem[]> {
  if (!safeSearchOff) return [];
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return [];
  if (
    isBlockedByPermanentMinorSafetyGuard({ title: cleanQuery }, cleanQuery) ||
    isBlockedByPermanentAbuseGuard({ title: cleanQuery }, cleanQuery)
  ) {
    return [];
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : PUBLIC_VIDEO_JSON_TIMEOUT_MS;
  const pageno =
    typeof options?.pageno === 'number' && options.pageno >= 1
      ? Math.floor(options.pageno)
      : 1;

  const upstreamQuery = isExplicitAdultVideoQuery(cleanQuery)
    ? buildAdultSafetyExcludedQuery(cleanQuery)
    : cleanQuery;

  const buildEpornerEndpoint = (qStr: string) =>
    `https://www.eporner.com/api/v2/video/search/` +
    `?query=${encodeURIComponent(qStr)}` +
    `&per_page=15` +
    `&page=${pageno}` +
    `&thumbsize=big` +
    `&order=top-weekly` +
    `&gay=0` +
    `&lq=1` +
    `&format=json`;

  try {
    const resp = await fetchImpl(buildEpornerEndpoint(upstreamQuery), {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!resp.ok) return [];
    let payload = (await resp.json()) as {
      videos?: Array<{
        title?: string;
        url?: string;
        keywords?: string;
        length_min?: string;
        added?: string;
        default_thumb?: {
          src?: string;
        };
      }>;
    };

    let rawVideos = Array.isArray(payload?.videos) ? payload.videos : [];
    if (rawVideos.length === 0 && upstreamQuery !== cleanQuery) {
      try {
        const fallbackResp = await fetchImpl(buildEpornerEndpoint(cleanQuery), {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_USER_AGENT,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (fallbackResp.ok) {
          payload = (await fallbackResp.json()) as typeof payload;
          rawVideos = Array.isArray(payload?.videos) ? payload.videos : [];
        }
      } catch {
        // ignore fallback error
      }
    }

    const items: FreeProviderSearchItem[] = [];
    const seenUrls = new Set<string>();

    for (const v of rawVideos) {
      if (!v || typeof v !== 'object') continue;
      const rawUrl = String(v.url || '').trim();
      const cleanUrl = unwrapSearchRedirectUrl(rawUrl) || rawUrl;
      if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) continue;

      const dedupKey = cleanUrl.toLowerCase();
      if (seenUrls.has(dedupKey)) continue;

      const title = stripHtmlTags(String(v.title || '')).trim() || 'eporner.com';
      const thumbSrc =
        typeof v.default_thumb?.src === 'string' && v.default_thumb.src.trim()
          ? v.default_thumb.src.trim()
          : undefined;
      const upgradedThumb =
        upgradeMediaThumbnailResolution(thumbSrc) || thumbSrc;
      const keywordsSnippet = stripHtmlTags(String(v.keywords || '')).trim();
      const snippet = keywordsSnippet || `HD Video on eporner.com — ${title}`;
      const duration =
        typeof v.length_min === 'string' && v.length_min.trim()
          ? v.length_min.trim()
          : undefined;
      const publishedDate =
        typeof v.added === 'string' && v.added.trim()
          ? v.added.trim().split(/[T ]/)[0]
          : undefined;

      const candidateItem: FreeProviderSearchItem = {
        title,
        url: cleanUrl,
        snippet,
        thumbnail: upgradedThumb,
        duration,
        publishedDate,
        isVideo: true,
        engine: 'eporner_api',
        engines: ['eporner_api'],
        enginesMatched: ['eporner_api'],
        displayDomain: 'eporner.com',
      };

      if (
        isBlockedAnimatedOrBooruNsfw(candidateItem, cleanQuery) ||
        isBlockedByPermanentMinorSafetyGuard(candidateItem, cleanQuery) ||
        isBlockedByPermanentAbuseGuard(candidateItem, cleanQuery) ||
        isUntrustedMediaOrMalwareResult(cleanUrl, upgradedThumb, upgradedThumb)
      ) {
        continue;
      }

      seenUrls.add(dedupKey);
      items.push(candidateItem);
    }

    return items;
  } catch {
    return [];
  }
}

/**
 * 5. Redtube Public JSON API (0 keys, 0 credits, Unfiltered Mode only)
 * Endpoint: https://api.redtube.com/?data=redtube.Videos.searchVideos&output=json&search=${encodeURIComponent(query)}&thumbsize=big&page=${pageno}
 * Maps video.title, video.url, video.thumb, video.duration, video.publish_date, isVideo: true, displayDomain: 'redtube.com'.
 * Immediately filters every item through isBlockedByPermanentMinorSafetyGuard & isBlockedByPermanentAbuseGuard.
 */
export async function fetchRedtubePublicVideos(
  query: string,
  safeSearchOff: boolean,
  options?: PublicVideoJsonOptions
): Promise<FreeProviderSearchItem[]> {
  if (!safeSearchOff) return [];
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return [];
  if (
    isBlockedByPermanentMinorSafetyGuard({ title: cleanQuery }, cleanQuery) ||
    isBlockedByPermanentAbuseGuard({ title: cleanQuery }, cleanQuery)
  ) {
    return [];
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : PUBLIC_VIDEO_JSON_TIMEOUT_MS;
  const pageno =
    typeof options?.pageno === 'number' && options.pageno >= 1
      ? Math.floor(options.pageno)
      : 1;

  const upstreamQuery = isExplicitAdultVideoQuery(cleanQuery)
    ? buildAdultSafetyExcludedQuery(cleanQuery)
    : cleanQuery;

  const buildRedtubeEndpoint = (qStr: string) =>
    `https://api.redtube.com/` +
    `?data=redtube.Videos.searchVideos` +
    `&output=json` +
    `&search=${encodeURIComponent(qStr)}` +
    `&thumbsize=big` +
    `&page=${pageno}`;

  try {
    const resp = await fetchImpl(buildRedtubeEndpoint(upstreamQuery), {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!resp.ok) return [];
    let payload = (await resp.json()) as {
      videos?: Array<{
        video?: {
          title?: string;
          url?: string;
          thumb?: string;
          default_thumb?: string;
          duration?: string;
          publish_date?: string;
          tags?: Array<{ tag_name?: string } | string>;
        };
        title?: string;
        url?: string;
        thumb?: string;
        default_thumb?: string;
        duration?: string;
        publish_date?: string;
      }>;
    };

    let rawVideos = Array.isArray(payload?.videos) ? payload.videos : [];
    if (rawVideos.length === 0 && upstreamQuery !== cleanQuery) {
      try {
        const fallbackResp = await fetchImpl(buildRedtubeEndpoint(cleanQuery), {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_USER_AGENT,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (fallbackResp.ok) {
          payload = (await fallbackResp.json()) as typeof payload;
          rawVideos = Array.isArray(payload?.videos) ? payload.videos : [];
        }
      } catch {
        // ignore fallback error
      }
    }
    const items: FreeProviderSearchItem[] = [];
    const seenUrls = new Set<string>();

    for (const entry of rawVideos) {
      const video = entry?.video && typeof entry.video === 'object' ? entry.video : entry;
      if (!video || typeof video !== 'object') continue;

      const rawUrl = String(video.url || '').trim();
      const cleanUrl = unwrapSearchRedirectUrl(rawUrl) || rawUrl;
      if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) continue;

      const dedupKey = cleanUrl.toLowerCase();
      if (seenUrls.has(dedupKey)) continue;

      const title = stripHtmlTags(String(video.title || '')).trim() || 'redtube.com';
      const rawThumb =
        typeof video.thumb === 'string' && video.thumb.trim()
          ? video.thumb.trim()
          : typeof video.default_thumb === 'string' && video.default_thumb.trim()
            ? video.default_thumb.trim()
            : undefined;
      const upgradedThumb =
        upgradeMediaThumbnailResolution(rawThumb) || rawThumb;
      const duration =
        typeof video.duration === 'string' && video.duration.trim()
          ? video.duration.trim()
          : undefined;
      const publishedDate =
        typeof video.publish_date === 'string' && video.publish_date.trim()
          ? video.publish_date.trim().split(/[T ]/)[0]
          : undefined;
      const tagsList = Array.isArray((video as { tags?: Array<{ tag_name?: string } | string> }).tags)
        ? (video as { tags?: Array<{ tag_name?: string } | string> }).tags!
            .map((t) => (typeof t === 'string' ? t : t?.tag_name || ''))
            .filter(Boolean)
            .slice(0, 8)
            .join(', ')
        : '';
      const snippet = tagsList ? `${tagsList} — ${title}` : `HD Video on redtube.com — ${title}`;

      const candidateItem: FreeProviderSearchItem = {
        title,
        url: cleanUrl,
        snippet,
        thumbnail: upgradedThumb,
        duration,
        publishedDate,
        isVideo: true,
        engine: 'redtube_api',
        engines: ['redtube_api'],
        enginesMatched: ['redtube_api'],
        displayDomain: 'redtube.com',
      };

      if (
        isBlockedByPermanentMinorSafetyGuard(candidateItem, cleanQuery) ||
        isBlockedByPermanentAbuseGuard(candidateItem, cleanQuery) ||
        isUntrustedMediaOrMalwareResult(cleanUrl, upgradedThumb, upgradedThumb)
      ) {
        continue;
      }

      seenUrls.add(dedupKey);
      items.push(candidateItem);
    }

    return items;
  } catch {
    return [];
  }
}

