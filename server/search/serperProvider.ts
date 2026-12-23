import { extractDomain } from '../../src/utils/searchHelpers';
import {
  canonicalizeVisualMatchUrl,
  ExtendedRawVisualMatch,
  getRuntimeSerpPreferences,
  uploadFrameToEphemeralPublicHostForYandex,
} from './serpApiEngine';

export type SearchProviderMode = 'auto' | 'serper' | 'serpapi';
export type SearchProviderUsed = 'serper' | 'serpapi' | 'hybrid';

export interface NormalizedSerperWebResult {
  title: string;
  link: string;
  snippet: string;
  date?: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  sourceImageUrl?: string;
  proxyImageUrl?: string;
  source?: string;
  position: number;
}

export interface NormalizedSerperVideoResult {
  title: string;
  link: string;
  snippet: string;
  imageUrl: string;
  thumbnailUrl?: string;
  sourceImageUrl?: string;
  proxyImageUrl?: string;
  duration?: string;
  source?: string;
  channel?: string;
  date?: string;
  position: number;
}

export interface NormalizedSerperLensResult {
  title: string;
  source: string;
  link: string;
  imageUrl: string;
  thumbnailUrl: string;
  sourceImageUrl?: string;
  proxyImageUrl?: string;
  position: number;
}

export interface SerperCallOptions {
  apiKey?: string;
  safeSearchOff?: boolean;
  fetchImpl?: typeof fetch;
  /**
   * For serperLensSearch: if true (default), performs a HEAD check confirming
   * the publicImageUrl returns an image/* content-type before calling Serper
   * so 0 credits are wasted on dead URLs. Set to false if the caller already
   * verified the URL via uploadFrameToEphemeralPublicHostForYandex.
   */
  verifyImageContentTypeFirst?: boolean;
}

export class SerperProviderError extends Error {
  status?: number;
  isQuotaOrAuthError: boolean;

  constructor(message: string, status?: number, isQuotaOrAuthError = false) {
    super(message);
    this.name = 'SerperProviderError';
    this.status = status;
    this.isQuotaOrAuthError = isQuotaOrAuthError;
  }
}

/**
 * Redacts raw API keys and `api_key=...` query parameters from error messages or upstream URLs
 * before returning or logging them.
 */
export function redactSecretQueryParams(text: string, secret?: string): string {
  let out = String(text || '');
  const cleanSecret = String(secret || '').trim();
  if (cleanSecret.length >= 8) {
    out = out.split(cleanSecret).join('[REDACTED]');
    const encoded = encodeURIComponent(cleanSecret);
    if (encoded !== cleanSecret) {
      out = out.split(encoded).join('[REDACTED]');
    }
  }
  return out.replace(/([?&]api_key=)[^&\s"'<>)]+/gi, '$1[REDACTED]');
}

/**
 * Checks whether an HTTP status code or error message indicates a quota, rate-limit (429),
 * or authentication/key failure that should trigger automatic provider failover in `auto` mode.
 */
export function isProviderQuotaOrFailoverError(
  status?: number,
  errorText?: string
): boolean {
  if (
    status === 429 ||
    status === 400 ||
    status === 401 ||
    status === 402 ||
    status === 403 ||
    (typeof status === 'number' && status >= 500)
  ) {
    return true;
  }
  const lower = (errorText || '').toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('429') ||
    lower.includes('quota') ||
    lower.includes('credit') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('out of searches') ||
    lower.includes('exceeded') ||
    lower.includes('unauthorized') ||
    lower.includes('invalid api key') ||
    lower.includes('not enough credits') ||
    lower.includes('query pattern not allowed') ||
    lower.includes('forbidden')
  );
}

/**
 * Strips any `site:` or `-site:` operators from a search query so free Serper.dev
 * accounts never reject the query with "Query pattern not allowed for free accounts".
 */
export function sanitizeSerperQuery(rawQuery: string): string {
  return String(rawQuery || '')
    .replace(/(?:^|\s)[+-]?site:\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts a YouTube Video ID from any YouTube watch, short, embed, live, youtu.be,
 * google.com/url redirect, or i.ytimg.com thumbnail URL.
 */
export function extractYouTubeVideoId(rawUrl: string): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;

  // Check if it's an i.ytimg.com thumbnail URL first
  const ytImgMatch = trimmed.match(
    /(?:i\d*\.|img\.)?ytimg\.com\/vi(?:_webp)?\/([a-zA-Z0-9_-]{6,})\//i
  );
  if (ytImgMatch?.[1]) {
    return ytImgMatch[1];
  }

  try {
    const parsed = new URL(
      trimmed.startsWith('http') ? trimmed : `https://${trimmed}`
    );
    const host = parsed.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');

    // Unwrap google.com/url?q=... or google.com/goto?url=... redirects if they point to YouTube
    if (host === 'google.com' || host.endsWith('.google.com')) {
      const targetParam =
        parsed.searchParams.get('q') ||
        parsed.searchParams.get('url') ||
        parsed.searchParams.get('imgrefurl');
      if (targetParam && targetParam.startsWith('http')) {
        const innerId = extractYouTubeVideoId(targetParam);
        if (innerId) return innerId;
      }
    }

    if (host === 'youtu.be') {
      const id = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      return id && id.length >= 6 ? id : null;
    }
    if (
      host === 'youtube.com' ||
      host === 'youtube-nocookie.com' ||
      host.endsWith('.youtube.com')
    ) {
      const v = parsed.searchParams.get('v');
      if (v && v.trim().length >= 6) return v.trim();
      const parts = parsed.pathname.split('/').filter(Boolean);
      const prefixIdx = parts.findIndex((p) =>
        ['shorts', 'embed', 'live', 'v'].includes(p.toLowerCase())
      );
      if (prefixIdx !== -1 && parts[prefixIdx + 1]) {
        return parts[prefixIdx + 1].trim();
      }
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

/**
 * Returns true if an image URL is missing, a base64 micro-thumbnail, or a low-resolution
 * Google/Yandex SERP encrypted thumbnail (~116x65 px).
 */
export function isLowResSerpThumbnail(imgUrl?: string | null): boolean {
  const clean = String(imgUrl || '').trim().toLowerCase();
  if (!clean) return true;
  if (clean.startsWith('data:image/')) return true;
  if (
    clean.includes('encrypted-tbn0.gstatic.com') ||
    clean.includes('encrypted-tbn1.gstatic.com') ||
    clean.includes('encrypted-tbn2.gstatic.com') ||
    clean.includes('encrypted-tbn3.gstatic.com') ||
    clean.includes('th.bing.com/th?')
  ) {
    return true;
  }
  return false;
}

/**
 * Computes a numeric resolution & quality score (0-100) for a candidate image URL
 * so refined parsing always prefers full-resolution source/preview URLs over tiny SERP thumbnails.
 */
export function scoreImageUrlQuality(rawUrl?: string | null): number {
  const clean = String(rawUrl || '').trim();
  if (!clean) return 0;
  const lower = clean.toLowerCase();
  if (lower.startsWith('data:image/')) return 5;
  if (isLowResSerpThumbnail(clean)) return 15;

  // Check for downscaled YouTube ?sqp= URLs
  if (lower.includes('ytimg.com') && lower.includes('sqp=')) {
    return 35;
  }
  if (
    lower.includes('maxresdefault') ||
    lower.includes('1920x1080') ||
    lower.includes('=w2048') ||
    lower.includes('=s2048') ||
    lower.includes('2048px-') ||
    lower.includes('width=2048') ||
    lower.includes('w=2048') ||
    lower.includes('/x1080/') ||
    lower.includes('name=large') ||
    lower.includes('name=orig')
  ) {
    return 100;
  }
  if (
    lower.includes('hq720') ||
    lower.includes('1280x720') ||
    lower.includes('=w1280') ||
    lower.includes('=s1280') ||
    lower.includes('1280px-') ||
    lower.includes('width=1280') ||
    lower.includes('sddefault')
  ) {
    return 88;
  }
  if (
    lower.includes('/default.jpg') ||
    lower.includes('/mqdefault.jpg') ||
    lower.includes('_100x') ||
    lower.includes('_160x') ||
    lower.includes('/120px-')
  ) {
    return 40;
  }
  if (clean.startsWith('http://') || clean.startsWith('https://')) {
    return 75;
  }
  return 25;
}

/**
 * Refined parsing helper that inspects a raw Serper or SerpApi result item (plus optional
 * top-level `images[]` / `videos[]` arrays from the same response) to extract the highest-resolution
 * primary preview/source image URL and secondary thumbnail URL.
 */
export function extractBestSerperImageCandidates(
  item: Record<string, any> | null | undefined,
  context?: {
    link?: string;
    topLevelImages?: Array<Record<string, any>>;
    topLevelVideos?: Array<Record<string, any>>;
  }
): {
  primaryImage: string;
  secondaryThumbnail: string;
  allCandidates: string[];
} {
  if (!item || typeof item !== 'object') {
    return { primaryImage: '', secondaryThumbnail: '', allCandidates: [] };
  }

  const link = String(
    context?.link || item.link || item.url || item.sourceUrl || ''
  ).trim();
  const pagemap =
    item.pagemap && typeof item.pagemap === 'object' ? item.pagemap : {};
  const metatags =
    Array.isArray(pagemap.metatags) && pagemap.metatags[0]
      ? pagemap.metatags[0]
      : item.metatags && typeof item.metatags === 'object'
        ? item.metatags
        : {};
  const cseImage =
    Array.isArray(pagemap.cse_image) && pagemap.cse_image[0]
      ? pagemap.cse_image[0]
      : {};
  const videoObject =
    Array.isArray(pagemap.videoobject) && pagemap.videoobject[0]
      ? pagemap.videoobject[0]
      : {};
  const imageObject =
    Array.isArray(pagemap.imageobject) && pagemap.imageobject[0]
      ? pagemap.imageobject[0]
      : {};
  const cseThumb =
    Array.isArray(pagemap.cse_thumbnail) && pagemap.cse_thumbnail[0]
      ? pagemap.cse_thumbnail[0]
      : {};

  // Priority-ordered high-resolution / source image fields
  const rawHighResFields: Array<unknown> = [
    item.originalImageUrl,
    item.original_image?.link,
    item.original_image?.url,
    typeof item.original_image === 'string' ? item.original_image : undefined,
    item.original?.link,
    typeof item.original === 'string' ? item.original : undefined,
    item.highResImageUrl,
    item.largeImageUrl,
    item.fullImageUrl,
    item.sourceImageUrl,
    item.previewImageUrl,
    item.previewUrl,
    item.mediaUrl,
    metatags['og:image:secure_url'],
    metatags['og:image'],
    metatags['twitter:image:src'],
    metatags['twitter:image'],
    imageObject.contenturl,
    imageObject.url,
    videoObject.thumbnailurl,
    videoObject.contenturl,
    cseImage.src,
    item.rich_snippet?.top?.detected_extensions?.image,
    item.rich_snippet?.bottom?.detected_extensions?.image,
    item.imageUrl,
    item.image?.link,
    item.image?.url,
    item.image?.src,
    typeof item.image === 'string' ? item.image : undefined,
  ];

  // Cross-match against top-level json.images or json.videos if present in a Serper /search payload
  const targetYtId = extractYouTubeVideoId(link);
  if (Array.isArray(context?.topLevelImages)) {
    for (const imgEntry of context!.topLevelImages) {
      if (!imgEntry || typeof imgEntry !== 'object') continue;
      const entryLink = String(imgEntry.link || imgEntry.sourceUrl || '').trim();
      const entryImg = String(
        imgEntry.imageUrl || imgEntry.image || imgEntry.originalImageUrl || ''
      ).trim();
      if (!entryImg) continue;
      if (
        (link && entryLink && entryLink === link) ||
        (targetYtId && extractYouTubeVideoId(entryLink) === targetYtId)
      ) {
        rawHighResFields.unshift(entryImg);
      }
    }
  }
  if (Array.isArray(context?.topLevelVideos)) {
    for (const vidEntry of context!.topLevelVideos) {
      if (!vidEntry || typeof vidEntry !== 'object') continue;
      const entryLink = String(vidEntry.link || vidEntry.url || '').trim();
      const entryImg = String(
        vidEntry.imageUrl || vidEntry.image || vidEntry.thumbnailUrl || ''
      ).trim();
      if (!entryImg) continue;
      if (
        (link && entryLink && entryLink === link) ||
        (targetYtId && extractYouTubeVideoId(entryLink) === targetYtId)
      ) {
        rawHighResFields.push(entryImg);
      }
    }
  }

  // Secondary thumbnail fields
  const rawThumbFields: Array<unknown> = [
    item.thumbnailUrl,
    item.thumbnail?.link,
    item.thumbnail?.url,
    item.thumbnail?.src,
    typeof item.thumbnail === 'string' ? item.thumbnail : undefined,
    cseThumb.src,
  ];

  const isPlausibleImageUrl = (val: unknown): val is string => {
    if (typeof val !== 'string') return false;
    const s = val.trim();
    if (!s) return false;
    return s.startsWith('http://') || s.startsWith('https://') || s.startsWith('data:image/');
  };

  const highResCandidates: string[] = [];
  for (const candidate of rawHighResFields) {
    if (isPlausibleImageUrl(candidate)) {
      const clean = candidate.trim();
      if (!highResCandidates.includes(clean)) {
        highResCandidates.push(clean);
      }
    }
  }

  const thumbCandidates: string[] = [];
  for (const candidate of rawThumbFields) {
    if (isPlausibleImageUrl(candidate)) {
      const clean = candidate.trim();
      if (!thumbCandidates.includes(clean)) {
        thumbCandidates.push(clean);
      }
    }
  }

  const allCandidates = [...highResCandidates];
  for (const t of thumbCandidates) {
    if (!allCandidates.includes(t)) {
      allCandidates.push(t);
    }
  }

  // Sort high-res candidates by quality score (stable on ties) so non-encrypted-tbn URLs always win
  const rankedAll = [...allCandidates].sort(
    (a, b) => scoreImageUrlQuality(b) - scoreImageUrlQuality(a)
  );

  const primaryImage = rankedAll[0] || '';
  const secondaryThumbnail =
    thumbCandidates.find((t) => t !== primaryImage) ||
    rankedAll[1] ||
    thumbCandidates[0] ||
    primaryImage;

  return {
    primaryImage,
    secondaryThumbnail,
    allCandidates: rankedAll,
  };
}

/**
 * Builds a backend `/api/image-proxy` URL that fetches, upgrades, and serves remote thumbnails
 * at >=1080p / `width=2048` & `quality=high` (and resolves source page `og:image` on the fly
 * if the raw image is a low-res SERP thumbnail).
 */
export function buildHighResProxyImageUrl(params: {
  imageUrl?: string | null;
  sourceUrl?: string | null;
  width?: number;
  quality?: 'high' | 'max';
}): string {
  const rawImg = String(params.imageUrl || '').trim();
  const rawSource = String(params.sourceUrl || '').trim();
  if (!rawImg && !rawSource) return '';
  if (rawImg.startsWith('data:image/') && !rawSource) return rawImg;

  const width = params.width && params.width >= 1080 ? params.width : 2048;
  const quality = params.quality || 'high';
  const qs = new URLSearchParams();
  if (rawImg && !rawImg.startsWith('data:image/')) {
    qs.set('url', rawImg);
  }
  if (rawSource && rawSource.startsWith('http')) {
    qs.set('sourceUrl', rawSource);
  }
  qs.set('width', String(width));
  qs.set('quality', quality);
  return `/api/image-proxy?${qs.toString()}`;
}

/**
 * Upgrades search engine result thumbnails and image URLs to >=1080p / 2048px high resolution:
 * 1. Prefers full-resolution `primaryImage` (e.g. Serper `imageUrl`, `pagemap.metatags['og:image']`,
 *    SerpApi `original_image.link` / `image`) over low-resolution `secondaryThumbnail` (`thumbnailUrl` / `thumbnail`).
 * 2. Strips YouTube `?sqp=...&rs=...` downscaling parameters (which shrink `hq720.jpg` to 148x83 px)
 *    and upgrades YouTube thumbnails to 1920x1080 Full HD (`maxresdefault.jpg`).
 * 3. Upgrades Vimeo (`i.vimeocdn.com` -> `_1920x1080`), Dailymotion (`/x1080/`),
 *    Google (`googleusercontent.com` / `ggpht.com` -> `=w2048` / `=s2048`),
 *    Wikimedia Commons (`/2048px-`), Twitter/X (`name=large`), Twitch (`-1920x1080`),
 *    Yandex (`&n=33`), and generic CDN resize parameters (`width=2048&quality=high`).
 */
export function upgradeResultImageToHighRes(
  paramsOrImage:
    | {
        link?: string;
        primaryImage?: string | null;
        secondaryThumbnail?: string | null;
        fallback?: string | null;
        targetWidth?: number;
        quality?: 'high' | 'max';
      }
    | string
    | null
    | undefined,
  optionalLink?: string
): string {
  const params =
    typeof paramsOrImage === 'string' || paramsOrImage == null
      ? {
          primaryImage: paramsOrImage || '',
          link: optionalLink || '',
        }
      : paramsOrImage;

  const link = (params.link || '').trim();
  const primary = (params.primaryImage || '').trim();
  const secondary = (params.secondaryThumbnail || '').trim();
  const fallback = (params.fallback || '').trim();
  const targetWidth =
    typeof params.targetWidth === 'number' && params.targetWidth >= 1080
      ? params.targetWidth
      : 2048;
  const qualityParam = params.quality || 'high';

  const upgradeSingleImageUrl = (rawImgUrl: string): string => {
    const clean = rawImgUrl.trim();
    if (!clean) return '';

    // 1. Upgrade YouTube ytimg thumbnails to 1920x1080 Full HD (maxresdefault.jpg) and ALWAYS strip ?sqp=...&rs=... downscaling params!
    const ytImgMatch = clean.match(
      /^https?:\/\/(?:i\d*\.|img\.)?ytimg\.com\/vi(?:_webp)?\/([a-zA-Z0-9_-]{6,})\/(default|mqdefault|sddefault|hqdefault|maxresdefault|hq720|[0-3])\.(jpg|webp)/i
    );
    if (ytImgMatch) {
      const videoId = ytImgMatch[1];
      return `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
    }

    // 2. Upgrade Vimeo thumbnails (e.g. https://i.vimeocdn.com/video/12345_295x166.jpg -> _1920x1080.jpg)
    if (clean.includes('i.vimeocdn.com/video/')) {
      return clean
        .replace(/_\d+x\d+(\.(?:jpg|webp|png))/i, '_1920x1080$1')
        .replace(/_\d+(\.(?:jpg|webp|png))/i, '_1920$1');
    }

    // 3. Upgrade Dailymotion CDN thumbnails (/x120/, /x240/, /x360/, /x480/, /x720/ -> /x1080/)
    if (/dmcdn\.net\/v\/[^/]+\/x\d+\b/i.test(clean)) {
      return clean.replace(/\/x\d+(\.(?:jpg|webp|png))?$/i, '/x1080$1');
    }

    // 4. Upgrade googleusercontent.com / ggpht.com / lh3.google.com / blogspot size constraints (=w120-h90-c, =s120) to =w2048 / =s2048
    if (
      clean.includes('googleusercontent.com/') ||
      clean.includes('ggpht.com/') ||
      clean.includes('lh3.google.com/') ||
      clean.includes('bp.blogspot.com/')
    ) {
      return clean
        .replace(/=w\d+(-h\d+)?(-[a-zA-Z0-9-]+)?$/i, `=w${targetWidth}`)
        .replace(/=s\d+(-[a-zA-Z0-9-]+)?$/i, `=s${targetWidth}`);
    }

    // 5. Upgrade Wikimedia Commons small thumb sizes (e.g. /220px-Example.jpg -> /2048px-Example.jpg)
    if (/upload\.wikimedia\.org\/wikipedia\/commons\/thumb\//i.test(clean)) {
      return clean.replace(/\/\d+px-([^/]+)$/i, `/${targetWidth}px-$1`);
    }

    // 6. Upgrade Twitter / X pbs.twimg.com media size parameter to name=large (2048px)
    if (clean.includes('pbs.twimg.com/media/')) {
      try {
        const parsed = new URL(clean);
        const nameParam = (parsed.searchParams.get('name') || '').toLowerCase();
        if (!nameParam || ['thumb', 'small', 'medium', '360x360', '900x900'].includes(nameParam)) {
          parsed.searchParams.set('name', 'large');
          return parsed.toString();
        }
      } catch {
        // ignore URL parse error
      }
    }

    // 7. Upgrade Twitch preview thumbnails (-320x180.jpg -> -1920x1080.jpg)
    if (
      clean.includes('static-cdn.jtvnw.net/previews-ttv/') ||
      clean.includes('clips-media-assets2.twitch.tv/')
    ) {
      return clean.replace(/-\d+x\d+(\.(?:jpg|png|webp))/i, '-1920x1080$1');
    }

    // 8. Upgrade Yandex avatars/thumbs size parameter if tiny (&n=13 -> &n=33)
    if (clean.includes('avatars.mds.yandex.net/get-images-cbir/')) {
      return clean.replace(/&n=13\b/, '&n=33');
    }

    // 9. Upgrade generic CDN small width/height/quality query parameters (e.g., ?w=160&h=90 or ?width=240 -> width=2048&quality=high)
    if (
      !clean.includes('redd.it') &&
      !clean.includes('fbcdn.net') &&
      !clean.includes('cdninstagram.com') &&
      !clean.includes('tiktokcdn.com') &&
      /[?&](?:w|width|maxwidth)=\d{2,4}\b/i.test(clean)
    ) {
      try {
        const parsed = new URL(clean);
        const w = Number(
          parsed.searchParams.get('w') ||
            parsed.searchParams.get('width') ||
            parsed.searchParams.get('maxwidth') ||
            0
        );
        if (w > 0 && w < 1920) {
          if (parsed.searchParams.has('w')) parsed.searchParams.set('w', String(targetWidth));
          if (parsed.searchParams.has('width')) {
            parsed.searchParams.set('width', String(targetWidth));
          }
          if (parsed.searchParams.has('maxwidth')) {
            parsed.searchParams.set('maxwidth', String(targetWidth));
          }
          parsed.searchParams.delete('h');
          parsed.searchParams.delete('height');
          if (parsed.searchParams.has('quality')) {
            const curQ = parsed.searchParams.get('quality') || '';
            if (/^\d+$/.test(curQ)) {
              parsed.searchParams.set('quality', '95');
            } else {
              parsed.searchParams.set('quality', qualityParam);
            }
          } else if (parsed.searchParams.has('q')) {
            const curQ = parsed.searchParams.get('q') || '';
            if (/^\d+$/.test(curQ) && Number(curQ) < 90) {
              parsed.searchParams.set('q', '95');
            }
          } else {
            parsed.searchParams.set('quality', qualityParam);
          }
          return parsed.toString();
        }
      } catch {
        // ignore URL parse failure
      }
    }

    return clean;
  };

  // Pick best candidate preferring higher quality score & primary full-res image over secondary thumbnail
  const candidates = [primary, secondary].filter(Boolean);
  let chosen = '';
  if (candidates.length > 0) {
    const sorted = [...candidates].sort(
      (a, b) => scoreImageUrlQuality(b) - scoreImageUrlQuality(a)
    );
    chosen = upgradeSingleImageUrl(sorted[0]);
  }

  // If the target link or thumbnail is a YouTube video and the chosen thumbnail is empty, a data: fallback,
  // or a tiny encrypted-tbn Google thumbnail, use YouTube's 1920x1080 maxresdefault.jpg!
  const ytIdFromLink =
    extractYouTubeVideoId(link) ||
    extractYouTubeVideoId(primary) ||
    extractYouTubeVideoId(secondary);
  if (ytIdFromLink) {
    if (!chosen || isLowResSerpThumbnail(chosen)) {
      return `https://i.ytimg.com/vi/${ytIdFromLink}/maxresdefault.jpg`;
    }
  }

  return chosen || fallback;
}

const resolvedHighResOgImageCache = new Map<string, string>();

/**
 * Fetches a high-resolution preview image (`og:image`, `twitter:image`, JSON-LD `thumbnailUrl`, `<video poster>`, or oEmbed HD thumbnail)
 * for non-YouTube result URLs when the search engine only returned a tiny 116x65 `encrypted-tbn`
 * or `data:image/` SERP thumbnail.
 */
export async function resolveHighResPreviewImageFromSourcePage(
  rawTargetUrl: string,
  existingThumb?: string | null,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  const targetUrl = String(rawTargetUrl || '').trim();
  if (!targetUrl || !targetUrl.startsWith('http')) return null;

  // Skip Dailymotion URLs because dailymotion.com returns 403 Forbidden
  if (/dailymotion\.com|dai\.ly/i.test(targetUrl)) {
    return null;
  }

  // Fast path 1: YouTube video
  const ytId = extractYouTubeVideoId(targetUrl) || extractYouTubeVideoId(existingThumb || '');
  if (ytId) {
    return `https://i.ytimg.com/vi/${ytId}/maxresdefault.jpg`;
  }

  // If existingThumb is already a real high-res image (not empty, not data:, not encrypted-tbn), upgrade and return it
  if (existingThumb && !isLowResSerpThumbnail(existingThumb)) {
    return upgradeResultImageToHighRes({ link: targetUrl, primaryImage: existingThumb });
  }

  // Check in-memory cache
  if (resolvedHighResOgImageCache.has(targetUrl)) {
    const cached = resolvedHighResOgImageCache.get(targetUrl) || '';
    return cached || null;
  }

  try {
    const parsedUrl = new URL(targetUrl);
    const host = parsedUrl.hostname.toLowerCase().replace(/^www\./, '');

    // Fast path 2: Vimeo oEmbed HD thumbnail
    if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) {
      const oembedUrl = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(targetUrl)}`;
      const resp = await fetchImpl(oembedUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(2500),
      });
      if (resp.ok) {
        const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (typeof data.thumbnail_url === 'string' && data.thumbnail_url) {
          const hdVimeo = upgradeResultImageToHighRes({
            link: targetUrl,
            primaryImage: data.thumbnail_url,
          });
          resolvedHighResOgImageCache.set(targetUrl, hdVimeo);
          return hdVimeo;
        }
      }
    }

    // Fast path 3: TikTok oEmbed HD thumbnail
    if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
      const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(targetUrl)}`;
      const resp = await fetchImpl(oembedUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(2500),
      });
      if (resp.ok) {
        const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
        if (typeof data.thumbnail_url === 'string' && data.thumbnail_url) {
          resolvedHighResOgImageCache.set(targetUrl, data.thumbnail_url);
          return data.thumbnail_url;
        }
      }
    }

    // Fast path 4: Fetch HTML <head> / initial body for og:image, twitter:image, itemprop="thumbnailUrl", JSON-LD thumbnailUrl, or video poster
    const htmlResp = await fetchImpl(targetUrl, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: `${parsedUrl.origin}/`,
        Range: 'bytes=0-98304',
      },
      signal: AbortSignal.timeout(2800),
    });

    if (!htmlResp.ok && htmlResp.status !== 206) {
      resolvedHighResOgImageCache.set(targetUrl, '');
      return null;
    }

    const contentType = (htmlResp.headers?.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      resolvedHighResOgImageCache.set(targetUrl, '');
      return null;
    }

    const htmlSlice = (await htmlResp.text()).slice(0, 98304);
    const metaPatterns = [
      /<meta[^>]+property=["']og:image:secure_url["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image:secure_url["']/i,
      /<meta[^>]+property=["']og:image:url["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image:url["']/i,
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i,
      /<meta[^>]+name=["']twitter:image:src["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image:src["']/i,
      /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image["']/i,
      /<meta[^>]+itemprop=["']thumbnailUrl["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+itemprop=["']thumbnailUrl["']/i,
      /<meta[^>]+itemprop=["']image["'][^>]+content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]+itemprop=["']image["']/i,
      /<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i,
      /<video[^>]+poster=["']([^"']+)["']/i,
      /data-poster=["']([^"']+)["']/i,
      /"thumbnailUrl"\s*:\s*"(https?:\\?\/\\?\/[^"]+)"/i,
    ];

    for (const regex of metaPatterns) {
      const m = htmlSlice.match(regex);
      if (m?.[1]) {
        const rawCandidate = m[1]
          .replace(/\\\//g, '/')
          .replace(/&amp;/g, '&')
          .trim();
        if (!rawCandidate || rawCandidate.startsWith('data:')) continue;
        const resolvedUrl = new URL(rawCandidate, targetUrl).toString();
        if (resolvedUrl.startsWith('http') && !/dailymotion\.com|dai\.ly/i.test(resolvedUrl)) {
          const upgraded = upgradeResultImageToHighRes({
            link: targetUrl,
            primaryImage: resolvedUrl,
          });
          resolvedHighResOgImageCache.set(targetUrl, upgraded);
          return upgraded;
        }
      }
    }
  } catch {
    // Ignore timeout or network blocks on individual target sites
  }

  resolvedHighResOgImageCache.set(targetUrl, '');
  return null;
}

/**
 * Resolves the active SERPER_API_KEY from explicit parameter, request headers (`x-serper-key` / `serper-api-key`),
 * request body (`clientSerperApiKey` / `serperApiKey`), runtime settings, or `process.env.SERPER_API_KEY`.
 */
export function resolveActiveSerperApiKey(
  req?: {
    headers?: Record<string, string | string[] | undefined>;
    body?: Record<string, unknown>;
  } | null,
  explicitClientKey?: string | null
): string {
  const fromExplicit = (explicitClientKey || '').trim();
  if (fromExplicit && fromExplicit !== 'MY_SERPER_API_KEY') return fromExplicit;

  const headers = req?.headers || {};
  const headerVal =
    headers['x-serper-key'] ||
    headers['serper-api-key'] ||
    headers['x-serper-api-key'];
  const fromHeader = (
    Array.isArray(headerVal) ? headerVal[0] : headerVal || ''
  ).trim();
  if (fromHeader && fromHeader !== 'MY_SERPER_API_KEY') return fromHeader;

  const body = (req?.body || {}) as Record<string, unknown>;
  const fromBody = String(
    body.clientSerperApiKey || body.serperApiKey || ''
  ).trim();
  if (fromBody && fromBody !== 'MY_SERPER_API_KEY') return fromBody;

  const runtimePrefs = getRuntimeSerpPreferences();
  if (
    runtimePrefs.clientSerperApiKey &&
    runtimePrefs.clientSerperApiKey !== 'MY_SERPER_API_KEY'
  ) {
    return runtimePrefs.clientSerperApiKey;
  }

  const envKey = (process.env.SERPER_API_KEY || '').trim();
  if (envKey && envKey !== 'MY_SERPER_API_KEY') return envKey;

  return '';
}

/**
 * Resolves the active search provider routing mode (`auto` | `serper` | `serpapi`), defaulting to `auto`.
 */
export function resolveSearchProviderMode(
  reqOrMode?:
    | {
        headers?: Record<string, string | string[] | undefined>;
        body?: Record<string, unknown>;
      }
    | string
    | null,
  explicitMode?: string | null
): SearchProviderMode {
  if (typeof reqOrMode === 'string') {
    const clean = reqOrMode.trim().toLowerCase();
    if (clean === 'serper' || clean === 'serpapi' || clean === 'auto') {
      return clean;
    }
    return 'auto';
  }
  const req = reqOrMode;
  const normalize = (val?: string | null): SearchProviderMode | null => {
    const clean = (val || '').trim().toLowerCase();
    if (clean === 'serper' || clean === 'serper.dev') return 'serper';
    if (clean === 'serpapi') return 'serpapi';
    if (clean === 'auto') return 'auto';
    return null;
  };

  const fromExplicit = normalize(explicitMode);
  if (fromExplicit) return fromExplicit;

  const headers = req?.headers || {};
  const headerVal = headers['x-search-provider'] || headers['x-provider-mode'];
  const fromHeader = normalize(
    Array.isArray(headerVal) ? headerVal[0] : headerVal
  );
  if (fromHeader) return fromHeader;

  const body = (req?.body || {}) as Record<string, unknown>;
  const fromBody = normalize(
    String(body.searchProvider || body.providerMode || body.provider || '')
  );
  if (fromBody) return fromBody;

  const runtimePrefs = getRuntimeSerpPreferences();
  const fromRuntime = normalize(runtimePrefs.searchProvider);
  if (fromRuntime) return fromRuntime;

  return 'auto';
}

/**
 * Executes a Google Web Search via Serper.dev:
 * POST https://google.serper.dev/search
 * Headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" }
 * Normalizes `organic[]` (title, link, snippet, date, imageUrl, thumbnailUrl).
 */
export async function serperWebSearch(
  q: string,
  num = 20,
  options: SerperCallOptions = {}
): Promise<NormalizedSerperWebResult[]> {
  const apiKey = (options.apiKey || resolveActiveSerperApiKey()).trim();
  if (!apiKey) {
    throw new SerperProviderError('SERPER_API_KEY is not configured.', 401, true);
  }
  const cleanQuery = sanitizeSerperQuery(q);
  if (!cleanQuery) return [];

  const fetchImpl = options.fetchImpl || fetch;
  const payload: Record<string, unknown> = {
    q: cleanQuery,
    num: Math.max(1, Math.min(100, num)),
    safe: options.safeSearchOff ? 'off' : 'active',
  };
  if (options.safeSearchOff) {
    payload.gl = 'us';
  }

  const resp = await fetchImpl('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'X-API-KEY': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25000),
  });

  const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
  if (!resp.ok || json.message || json.error) {
    const errMsg = String(
      json.message || json.error || `Serper Web Search returned HTTP ${resp.status}`
    );
    throw new SerperProviderError(
      errMsg,
      resp.status,
      isProviderQuotaOrFailoverError(resp.status, errMsg)
    );
  }

  const organic = Array.isArray(json.organic) ? json.organic : [];
  const topLevelImages = Array.isArray(json.images) ? json.images : [];
  const topLevelVideos = Array.isArray(json.videos)
    ? json.videos
    : Array.isArray(json.inlineVideos)
      ? json.inlineVideos
      : [];
  const results: NormalizedSerperWebResult[] = [];

  for (let i = 0; i < organic.length; i++) {
    const item = organic[i] || {};
    const link = String(item.link || item.url || '').trim();
    if (!link || !link.startsWith('http')) continue;

    const { primaryImage, secondaryThumbnail } = extractBestSerperImageCandidates(
      item,
      {
        link,
        topLevelImages,
        topLevelVideos,
      }
    );
    const highResImage = upgradeResultImageToHighRes({
      link,
      primaryImage,
      secondaryThumbnail,
      targetWidth: 2048,
      quality: 'high',
    });
    const upgradedThumb = upgradeResultImageToHighRes({
      link,
      primaryImage: secondaryThumbnail || primaryImage,
      targetWidth: 2048,
      quality: 'high',
    });
    const proxyImageUrl = buildHighResProxyImageUrl({
      imageUrl: highResImage || primaryImage || secondaryThumbnail,
      sourceUrl: link,
      width: 2048,
      quality: 'high',
    });

    results.push({
      title: String(item.title || extractDomain(link) || 'Web Result').trim(),
      link,
      snippet: String(item.snippet || item.description || '').trim(),
      date: item.date ? String(item.date).trim() : undefined,
      imageUrl: highResImage || undefined,
      thumbnailUrl: highResImage || upgradedThumb || secondaryThumbnail || undefined,
      sourceImageUrl: primaryImage || highResImage || undefined,
      proxyImageUrl: proxyImageUrl || undefined,
      source: String(item.source || extractDomain(link)).trim(),
      position: typeof item.position === 'number' ? item.position : i + 1,
    });
  }

  return results;
}

/**
 * Executes a Google Video Search via Serper.dev:
 * POST https://google.serper.dev/videos
 * Headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" }
 * Normalizes `videos[]` (title, link, snippet, imageUrl, thumbnailUrl, sourceImageUrl, proxyImageUrl, duration, source, channel, date).
 */
export async function serperVideoSearch(
  q: string,
  num = 20,
  options: SerperCallOptions = {}
): Promise<NormalizedSerperVideoResult[]> {
  const apiKey = (options.apiKey || resolveActiveSerperApiKey()).trim();
  if (!apiKey) {
    throw new SerperProviderError('SERPER_API_KEY is not configured.', 401, true);
  }
  const cleanQuery = sanitizeSerperQuery(q);
  if (!cleanQuery) return [];

  const fetchImpl = options.fetchImpl || fetch;
  const payload: Record<string, unknown> = {
    q: cleanQuery,
    num: Math.max(1, Math.min(100, num)),
    safe: options.safeSearchOff ? 'off' : 'active',
  };
  if (options.safeSearchOff) {
    payload.gl = 'us';
  }

  const resp = await fetchImpl('https://google.serper.dev/videos', {
    method: 'POST',
    headers: {
      'X-API-KEY': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25000),
  });

  const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
  if (!resp.ok || json.message || json.error) {
    const errMsg = String(
      json.message || json.error || `Serper Video Search returned HTTP ${resp.status}`
    );
    throw new SerperProviderError(
      errMsg,
      resp.status,
      isProviderQuotaOrFailoverError(resp.status, errMsg)
    );
  }

  const videos = Array.isArray(json.videos)
    ? json.videos
    : Array.isArray(json.organic)
      ? json.organic
      : [];
  const topLevelImages = Array.isArray(json.images) ? json.images : [];
  const results: NormalizedSerperVideoResult[] = [];

  for (let i = 0; i < videos.length; i++) {
    const item = videos[i] || {};
    const link = String(item.link || item.url || '').trim();
    if (!link || !link.startsWith('http')) continue;

    const { primaryImage, secondaryThumbnail } = extractBestSerperImageCandidates(
      item,
      {
        link,
        topLevelImages,
      }
    );
    const highResImageUrl = upgradeResultImageToHighRes({
      link,
      primaryImage,
      secondaryThumbnail,
      targetWidth: 2048,
      quality: 'high',
    });
    const proxyImageUrl = buildHighResProxyImageUrl({
      imageUrl: highResImageUrl || primaryImage || secondaryThumbnail,
      sourceUrl: link,
      width: 2048,
      quality: 'high',
    });

    results.push({
      title: String(item.title || extractDomain(link) || 'Video Result').trim(),
      link,
      snippet: String(item.snippet || item.description || '').trim(),
      imageUrl: highResImageUrl,
      thumbnailUrl: highResImageUrl || secondaryThumbnail || undefined,
      sourceImageUrl: primaryImage || highResImageUrl || undefined,
      proxyImageUrl: proxyImageUrl || undefined,
      duration: item.duration ? String(item.duration).trim() : undefined,
      source: item.source
        ? String(item.source).trim()
        : extractDomain(link),
      channel: item.channel
        ? String(item.channel).trim()
        : item.author
          ? String(item.author).trim()
          : undefined,
      date: item.date ? String(item.date).trim() : undefined,
      position: typeof item.position === 'number' ? item.position : i + 1,
    });
  }

  return results;
}

/**
 * Executes a Google Lens Reverse Image Search via Serper.dev:
 * POST https://google.serper.dev/lens with { url: publicImageUrl }
 * Headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" }
 * Normalizes `organic[]` (title, source, link, imageUrl, thumbnailUrl).
 *
 * When `options.verifyImageContentTypeFirst !== false`, performs a quick HEAD check
 * confirming `publicImageUrl` returns `image/*` before calling Serper so zero credits
 * are wasted on dead or unreachable URLs.
 */
export async function serperLensSearch(
  publicImageUrl: string,
  options: SerperCallOptions = {}
): Promise<NormalizedSerperLensResult[]> {
  const apiKey = (options.apiKey || resolveActiveSerperApiKey()).trim();
  if (!apiKey) {
    throw new SerperProviderError('SERPER_API_KEY is not configured.', 401, true);
  }

  const cleanUrl = (publicImageUrl || '').trim();
  if (!cleanUrl || !cleanUrl.startsWith('http')) {
    throw new SerperProviderError(
      'A valid publicly reachable image URL is required for serperLensSearch.',
      400,
      false
    );
  }

  const fetchImpl = options.fetchImpl || fetch;

  // Verify the URL returns an image/* content-type before calling Serper so 0 credits are wasted on dead URLs
  if (options.verifyImageContentTypeFirst !== false) {
    let headOk = false;
    let contentType = '';
    try {
      const headResp = await fetchImpl(cleanUrl, {
        method: 'HEAD',
        signal: AbortSignal.timeout(25000),
      });
      contentType = (headResp.headers?.get('content-type') || '').toLowerCase();
      headOk = headResp.ok && contentType.startsWith('image/');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'HEAD check failed';
      throw new SerperProviderError(
        `Public image URL HEAD check failed (${msg}) — Serper Lens skipped (0 credits used).`,
        400,
        false
      );
    }

    if (!headOk) {
      throw new SerperProviderError(
        `Public image URL verification failed (Content-Type "${contentType || 'missing'}" is not image/*) — Serper Lens skipped (0 credits used).`,
        400,
        false
      );
    }
  }

  const resp = await fetchImpl('https://google.serper.dev/lens', {
    method: 'POST',
    headers: {
      'X-API-KEY': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      url: cleanUrl,
      safe: options.safeSearchOff ? 'off' : 'active',
    }),
    signal: AbortSignal.timeout(25000),
  });

  const json = (await resp.json().catch(() => ({}))) as Record<string, any>;
  if (!resp.ok || json.message || json.error) {
    const errMsg = String(
      json.message || json.error || `Serper Lens Search returned HTTP ${resp.status}`
    );
    throw new SerperProviderError(
      errMsg,
      resp.status,
      isProviderQuotaOrFailoverError(resp.status, errMsg)
    );
  }

  const organic = Array.isArray(json.organic)
    ? json.organic
    : Array.isArray(json.visual_matches)
      ? json.visual_matches
      : Array.isArray(json.images)
        ? json.images
        : [];

  const results: NormalizedSerperLensResult[] = [];
  for (let i = 0; i < organic.length; i++) {
    const item = organic[i] || {};
    const link = String(item.link || item.url || '').trim();
    if (!link || !link.startsWith('http')) continue;

    const { primaryImage, secondaryThumbnail } = extractBestSerperImageCandidates(
      item,
      { link }
    );
    const highResImageUrl = upgradeResultImageToHighRes({
      link,
      primaryImage,
      secondaryThumbnail,
      targetWidth: 2048,
      quality: 'high',
    });
    const proxyImageUrl = buildHighResProxyImageUrl({
      imageUrl: highResImageUrl || primaryImage || secondaryThumbnail,
      sourceUrl: link,
      width: 2048,
      quality: 'high',
    });

    results.push({
      title: String(
        item.title || item.source || extractDomain(link) || 'Google Lens Match'
      ).trim(),
      source: String(
        item.source || item.domain || extractDomain(link) || 'Google Lens'
      ).trim(),
      link,
      imageUrl: highResImageUrl,
      thumbnailUrl: highResImageUrl || secondaryThumbnail,
      sourceImageUrl: primaryImage || highResImageUrl || undefined,
      proxyImageUrl: proxyImageUrl || undefined,
      position: typeof item.position === 'number' ? item.position : i + 1,
    });
  }

  return results;
}

/**
 * Checks whether a hostname is a private, loopback, or cloud metadata host (SSRF safeguard).
 */
export function isSafePublicImageHost(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host.endsWith('.internal') ||
      host.endsWith('.local') ||
      /^10\.\d+\.\d+\.\d+$/.test(host) ||
      /^192\.168\.\d+\.\d+$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Server-side High-Resolution Image Proxy & Upgrader (`GET /api/image-proxy`):
 * - Upgrades image scaling parameters to `width=2048` / `quality=high` (>=1080p).
 * - If the requested image URL is a tiny SERP thumbnail (`encrypted-tbn*.gstatic.com`) or missing
 *   and `sourceUrl` is provided, resolves the source page's full-res `og:image` / `twitter:image` / oEmbed HD thumbnail.
 * - For YouTube `maxresdefault.jpg` (1920x1080), automatically falls back to `hq720.jpg` (1280x720) -> `sddefault.jpg` -> `hqdefault.jpg`
 *   if YouTube returns 404 for older videos.
 */
export async function proxyAndUpgradeRemoteImage(params: {
  url?: string | null;
  sourceUrl?: string | null;
  width?: number;
  quality?: 'high' | 'max';
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  status: number;
  contentType: string;
  resolvedUrl: string;
  buffer?: Buffer;
  error?: string;
}> {
  const fetchFn = params.fetchImpl || fetch;
  const targetWidth =
    typeof params.width === 'number' && params.width >= 1080 ? params.width : 2048;
  const quality = params.quality || 'high';
  const rawUrl = String(params.url || '').trim();
  const sourceUrl = String(params.sourceUrl || '').trim();

  // Build candidate fetch queue in descending resolution order
  const candidatesToTry: string[] = [];
  const pushCandidate = (u?: string | null) => {
    const clean = String(u || '').trim();
    if (clean && isSafePublicImageHost(clean) && !candidatesToTry.includes(clean)) {
      candidatesToTry.push(clean);
    }
  };

  // 1. If rawUrl is low-res or missing and sourceUrl is valid, resolve og:image / oEmbed first
  if ((!rawUrl || isLowResSerpThumbnail(rawUrl)) && isSafePublicImageHost(sourceUrl)) {
    const resolvedOg = await resolveHighResPreviewImageFromSourcePage(
      sourceUrl,
      rawUrl || undefined,
      fetchFn
    );
    if (resolvedOg) {
      pushCandidate(
        upgradeResultImageToHighRes({
          link: sourceUrl,
          primaryImage: resolvedOg,
          targetWidth,
          quality,
        })
      );
      pushCandidate(resolvedOg);
    }
  }

  // 2. Add upgraded primary URL
  const upgradedPrimary = upgradeResultImageToHighRes({
    link: sourceUrl,
    primaryImage: rawUrl,
    targetWidth,
    quality,
  });
  pushCandidate(upgradedPrimary);

  // 3. If YouTube video, add full 1080p -> 720p -> 480p -> 360p fallback ladder
  const ytId =
    extractYouTubeVideoId(sourceUrl) ||
    extractYouTubeVideoId(upgradedPrimary) ||
    extractYouTubeVideoId(rawUrl);
  if (ytId) {
    pushCandidate(`https://i.ytimg.com/vi/${ytId}/maxresdefault.jpg`);
    pushCandidate(`https://i.ytimg.com/vi/${ytId}/hq720.jpg`);
    pushCandidate(`https://i.ytimg.com/vi/${ytId}/sddefault.jpg`);
    pushCandidate(`https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`);
  }

  // 4. Add original rawUrl as final fallback
  pushCandidate(rawUrl);

  if (candidatesToTry.length === 0) {
    return {
      ok: false,
      status: 400,
      contentType: 'application/json',
      resolvedUrl: '',
      error: 'No valid public image URL provided to image proxy.',
    };
  }

  let lastError = 'Failed to fetch image from upstream provider.';
  for (const candidateUrl of candidatesToTry) {
    if (/dailymotion\.com|dai\.ly/i.test(candidateUrl)) {
      continue;
    }
    try {
      let resp = await fetchFn(candidateUrl, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(10000),
      });

      if ((resp.status === 403 || resp.status === 401) && (sourceUrl || candidateUrl)) {
        try {
          const refOrigin = new URL(sourceUrl || candidateUrl).origin;
          resp = await fetchFn(candidateUrl, {
            method: 'GET',
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
              Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
              'Accept-Language': 'en-US,en;q=0.9',
              Referer: `${refOrigin}/`,
            },
            signal: AbortSignal.timeout(8000),
          });
        } catch {
          // ignore referer retry error
        }
      }

      if (!resp.ok) {
        lastError = `Upstream returned HTTP ${resp.status}`;
        continue;
      }

      const ct = (resp.headers?.get('content-type') || 'image/jpeg').toLowerCase();
      if (!ct.startsWith('image/') && !ct.includes('octet-stream')) {
        lastError = `Upstream Content-Type "${ct}" is not an image`;
        continue;
      }

      const arrayBuf = await resp.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      // Skip YouTube's tiny ~1KB 120x90 missing-HD placeholder when other candidates remain
      if (
        buffer.byteLength < 1400 &&
        candidateUrl.includes('ytimg.com') &&
        !candidateUrl.includes('hqdefault.jpg')
      ) {
        continue;
      }

      return {
        ok: true,
        status: 200,
        contentType: ct.startsWith('image/') ? ct : 'image/jpeg',
        resolvedUrl: candidateUrl,
        buffer,
      };
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : 'Image fetch failed';
    }
  }

  return {
    ok: false,
    status: 502,
    contentType: 'application/json',
    resolvedUrl: candidatesToTry[0] || '',
    error: lastError,
  };
}

/**
 * Uploads a frame to the temporary public image host (reusing `uploadFrameToEphemeralPublicHostForYandex`:
 * `IMGBB_API_KEY` if set, otherwise `litterbox.catbox.moe` 1-hour auto-expiring upload), verifies the URL
 * returns an `image/*` content-type, and queries `serperLensSearch(publicImageUrl)`.
 */
export async function executeSerperLensForSingleFrame(params: {
  frame: { id: string; dataUrl: string };
  apiKey: string;
  imgbbApiKey?: string;
  preVerifiedPublicImageUrl?: string | null;
  safeSearchOff?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{
  publicImageUrl: string | null;
  hostProvider: 'imgbb' | 'litterbox';
  matches: ExtendedRawVisualMatch[];
  callsMade: number;
  error?: string;
  isQuotaOrFailoverError?: boolean;
}> {
  const {
    frame,
    apiKey,
    imgbbApiKey = '',
    preVerifiedPublicImageUrl = null,
    safeSearchOff = false,
    fetchImpl = fetch,
  } = params;

  let publicImageUrl = preVerifiedPublicImageUrl;
  let hostProvider: 'imgbb' | 'litterbox' = imgbbApiKey.trim()
    ? 'imgbb'
    : 'litterbox';

  if (!publicImageUrl) {
    const uploadOutcome = await uploadFrameToEphemeralPublicHostForYandex({
      frameId: frame.id,
      dataUrl: frame.dataUrl,
      imgbbApiKey,
      fetchImpl,
    });
    hostProvider = uploadOutcome.provider;

    if (!uploadOutcome.publicImageUrl || !uploadOutcome.verifiedImageContentType) {
      return {
        publicImageUrl: null,
        hostProvider,
        matches: [],
        callsMade: 0,
        error:
          uploadOutcome.yandexError?.replace(/Yandex/g, 'Serper Lens') ||
          'Public image URL verification failed — Serper Lens skipped (0 credits used).',
        isQuotaOrFailoverError: true, // Can fail over to SerpApi multipart upload if available
      };
    }

    publicImageUrl = uploadOutcome.publicImageUrl;
  }

  try {
    // URL is already verified by uploadFrameToEphemeralPublicHostForYandex (or pre-verified),
    // so pass verifyImageContentTypeFirst: false to avoid a duplicate HEAD round-trip.
    const lensResults = await serperLensSearch(publicImageUrl, {
      apiKey,
      safeSearchOff,
      fetchImpl,
      verifyImageContentTypeFirst: false,
    });

    const seenKeys = new Set<string>();
    const matches: ExtendedRawVisualMatch[] = [];

    for (let i = 0; i < lensResults.length; i++) {
      const item = lensResults[i];
      const { canonicalUrl, normalizedKey } = canonicalizeVisualMatchUrl(
        item.link
      );
      if (!normalizedKey || seenKeys.has(normalizedKey)) continue;
      seenKeys.add(normalizedKey);

      const bestThumb = upgradeResultImageToHighRes({
        link: canonicalUrl,
        primaryImage: item.imageUrl,
        secondaryThumbnail: item.thumbnailUrl,
        fallback: frame.dataUrl,
      });

      matches.push({
        title: item.title,
        link: canonicalUrl,
        source: item.source,
        thumbnail: bestThumb || frame.dataUrl,
        position: item.position || i + 1,
        sourceEngine: 'google_lens',
        matchSubtype: i < 2 ? 'exact_match' : 'visual_match',
        isExactMatch: i < 2,
        isRawVisualMatch: true,
      });
    }

    return {
      publicImageUrl,
      hostProvider,
      matches,
      callsMade: 1,
    };
  } catch (err: unknown) {
    const isFailover =
      err instanceof SerperProviderError
        ? err.isQuotaOrAuthError
        : isProviderQuotaOrFailoverError(
            undefined,
            err instanceof Error ? err.message : String(err)
          );
    const msg =
      err instanceof Error ? err.message : 'Serper Lens request failed';
    return {
      publicImageUrl,
      hostProvider,
      matches: [],
      callsMade: 1,
      error: `Serper Lens: ${msg}`,
      isQuotaOrFailoverError: isFailover,
    };
  }
}
