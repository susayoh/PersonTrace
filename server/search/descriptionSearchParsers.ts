import { extractDomain } from '../../src/utils/searchHelpers';
import {
  buildHighResProxyImageUrl,
  extractBestSerperImageCandidates,
  scoreImageUrlQuality,
  upgradeResultImageToHighRes,
} from './serperProvider';
import {
  extractCleanUrlHostname,
  extractRegistrableDomain,
  unwrapSearchRedirectUrl,
} from './searchUtils';
import {
  isStrictYouTubeUrl,
  normalizeUrlForEnricher,
  resolveExactPlatformNameFromHost,
} from './resultEnricher';

export interface DescriptionSerpSearchResultItem {
  id: string;
  position: number;
  title: string;
  url: string;
  normalizedUrl: string;
  domain: string;
  platform: string;
  engine: 'google_videos' | 'google' | 'yandex';
  provider?: 'searxng' | 'serper' | 'serpapi';
  source?: string;
  engines?: string[];
  matchedEngines?: string[];
  enginesMatched?: string[];
  qaScore?: number;
  qaVerified?: boolean;
  consensusCount?: number;
  isVideo: boolean;
  thumbnail?: string;
  imageUrl?: string;
  previewImageUrl?: string;
  proxyImageUrl?: string;
  thumbnailQuality?: '1080p+' | 'hd' | 'standard';
  duration?: string;
  publishedDate?: string;
  channelOrAuthor?: string;
  snippet: string;
  queryExecuted: string;
  queryAngle?: string;
  isFresh?: boolean;
  searchRound?: number;
  relevanceScore?: number;
  keywordCoverage?: number;
  intentMatched?: boolean;
  domainBoosted?: boolean;
  domainPenalized?: boolean;
}

const INTERNAL_SEARCH_ENGINE_TOKEN_REGEX =
  /^(?:google\s*cse|google[_\s]+videos?|google[_\s]+web|google|bing[_\s]+videos?|bing|brave[._\s]+videos?|brave|sepiasearch|sepia|peertube|searxng|duckduckgo|ddg|yandex[_\s]+web|yandex|serper(?:\.dev)?|serpapi|qwant|startpage|yahoo|mojeek|youtube[_\s]+api|reddit[_\s]+json)(?:\s+distribution)?$/i;

const RAW_TRACKING_PREFIX_TOKEN_REGEX =
  /^(?:go|www\d*|m|mobile|amp|http|https|com|org|net|tv|io|co|web|cdn|static)(?:\s+distribution|\s*\([^)]*\))?$/i;

const EMBEDDED_SEARCH_ENGINE_LABEL_REGEX =
  /\b(?:google\s*cse|google[_\s]+videos|bing[_\s]+videos|brave[._\s]+videos|sepiasearch|searxng|duckduckgo|yandex|serper(?:\.dev)?|serpapi|youtube_api|reddit_json)\b/i;

const ENCYCLOPEDIA_BIO_DOMAINS = [
  'wikipedia.org',
  'wikimedia.org',
  'wikidata.org',
  'imdb.com',
  'britannica.com',
];

function normalizeUrlForDedup(rawUrl: string): string {
  return normalizeUrlForEnricher(rawUrl);
}

export function classifyThumbnailQualityTier(
  imgUrl?: string | null
): '1080p+' | 'hd' | 'standard' {
  const score = scoreImageUrlQuality(imgUrl);
  if (score >= 95) return '1080p+';
  if (score >= 70) return 'hd';
  return 'standard';
}

export function computeResultDisplayDomain(
  rawUrl?: string | null,
  fallbackDomain?: string | null
): string {
  const unwrapped = unwrapSearchRedirectUrl(rawUrl);
  const reg = extractRegistrableDomain(unwrapped, fallbackDomain);
  if (reg && reg.toLowerCase() !== 'go') return reg;
  const host = extractCleanUrlHostname(unwrapped || fallbackDomain).replace(
    /^(?:(?:www\d*|m|mobile|amp|go)\.)+/i,
    ''
  );
  if (host && host.includes('.') && !/^(?:go|www\d*|http|https|com)$/i.test(host)) {
    return host;
  }
  return 'web';
}

export function isSearchEngineOrProviderName(rawVal?: string | null): boolean {
  const trimmed = String(rawVal || '').trim();
  if (!trimmed) return true;

  const withoutDistribution = trimmed
    .replace(/\s+distribution$/i, '')
    .replace(/^indexed\s+via\s+/i, '')
    .trim();

  if (
    INTERNAL_SEARCH_ENGINE_TOKEN_REGEX.test(withoutDistribution) ||
    RAW_TRACKING_PREFIX_TOKEN_REGEX.test(withoutDistribution) ||
    RAW_TRACKING_PREFIX_TOKEN_REGEX.test(trimmed)
  ) {
    return true;
  }

  const parts = withoutDistribution
    .split(/[,/|]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (
    parts.length > 0 &&
    parts.every(
      (part) =>
        INTERNAL_SEARCH_ENGINE_TOKEN_REGEX.test(part) ||
        RAW_TRACKING_PREFIX_TOKEN_REGEX.test(part) ||
        EMBEDDED_SEARCH_ENGINE_LABEL_REGEX.test(part)
    )
  ) {
    return true;
  }

  return EMBEDDED_SEARCH_ENGINE_LABEL_REGEX.test(withoutDistribution);
}

export function stripSearchEngineNamesFromList(
  values: Array<string | undefined | null>
): string[] {
  const cleaned: string[] = [];
  const seen = new Set<string>();

  for (const val of values) {
    const trimmed = String(val || '').trim();
    if (!trimmed) continue;
    if (isSearchEngineOrProviderName(trimmed)) continue;
    const lowerKey = trimmed.toLowerCase();
    if (seen.has(lowerKey)) continue;
    seen.add(lowerKey);
    cleaned.push(trimmed);
  }

  return cleaned;
}

export function isEncyclopediaOrBioUrl(urlOrDomain: string): boolean {
  const lower = String(urlOrDomain || '').toLowerCase();
  if (!lower) return false;
  const domain = extractDomain(lower).toLowerCase();
  return ENCYCLOPEDIA_BIO_DOMAINS.some(
    (d) => domain === d || domain.endsWith(`.${d}`) || lower.includes(d)
  );
}

export function resolveFriendlyPlatformName(url: string, rawSource?: string): string {
  const unwrapped = unwrapSearchRedirectUrl(url);
  const hostname = extractCleanUrlHostname(unwrapped);
  const displayDomain = computeResultDisplayDomain(unwrapped);

  if (isStrictYouTubeUrl(unwrapped)) {
    return 'YouTube';
  }
  const matches = (target: string) =>
    hostname === target ||
    hostname.endsWith(`.${target}`) ||
    displayDomain === target ||
    displayDomain.endsWith(`.${target}`);

  if (matches('facebook.com') || matches('fb.watch')) return 'Facebook Video';
  if (matches('themoviedb.org')) return 'themoviedb.org';

  const exact = resolveExactPlatformNameFromHost(unwrapped, rawSource);
  if (exact && exact !== 'Web') {
    return exact;
  }
  return displayDomain || 'Web';
}

export function parseGoogleVideosSerpResponse(
  payload: Record<string, unknown>,
  queryExecuted: string,
  excludeEncyclopedia: boolean
): DescriptionSerpSearchResultItem[] {
  const videoResults = Array.isArray(payload.video_results)
    ? (payload.video_results as Array<Record<string, unknown>>)
    : [];

  const items: DescriptionSerpSearchResultItem[] = [];

  for (let i = 0; i < videoResults.length; i++) {
    const item = videoResults[i];
    const link = unwrapSearchRedirectUrl(String(item.link || item.url || '').trim());
    if (!link) continue;
    if (excludeEncyclopedia && isEncyclopediaOrBioUrl(link)) continue;

    const domain = computeResultDisplayDomain(link);
    const title = String(item.title || domain).trim();
    const rawSource = String(item.source || item.displayed_link || '').trim();
    const channelObj = item.channel as Record<string, unknown> | string | undefined;
    const rawChannelName =
      typeof channelObj === 'string'
        ? channelObj
        : typeof channelObj?.name === 'string'
          ? channelObj.name
          : rawSource;
    const channelName = stripSearchEngineNamesFromList([String(rawChannelName || '')])[0];

    const { primaryImage, secondaryThumbnail } = extractBestSerperImageCandidates(item, { link });
    const highResThumb = upgradeResultImageToHighRes({
      link,
      primaryImage,
      secondaryThumbnail,
      targetWidth: 2048,
      quality: 'high',
    });
    const proxyImageUrl = buildHighResProxyImageUrl({
      imageUrl: highResThumb || primaryImage || secondaryThumbnail,
      sourceUrl: link,
      width: 2048,
      quality: 'high',
    });

    items.push({
      id: `gv_${i + 1}_${normalizeUrlForDedup(link).slice(0, 32)}`,
      position: Number(item.position) || i + 1,
      title,
      url: link,
      normalizedUrl: normalizeUrlForDedup(link),
      domain,
      platform: resolveFriendlyPlatformName(link, rawSource),
      engine: 'google_videos',
      provider: 'serpapi',
      isVideo: true,
      thumbnail: highResThumb || undefined,
      imageUrl: highResThumb || primaryImage || undefined,
      previewImageUrl: highResThumb || secondaryThumbnail || undefined,
      proxyImageUrl: proxyImageUrl || undefined,
      thumbnailQuality: classifyThumbnailQualityTier(highResThumb),
      duration: typeof item.duration === 'string' ? item.duration.trim() : undefined,
      publishedDate: typeof item.date === 'string' ? item.date.trim() : undefined,
      channelOrAuthor: channelName || undefined,
      snippet: String(item.snippet || item.description || `Video match on ${domain}`).trim(),
      queryExecuted,
    });
  }

  return items;
}

export function parseGoogleWebSerpResponse(
  payload: Record<string, unknown>,
  queryExecuted: string,
  excludeEncyclopedia: boolean
): DescriptionSerpSearchResultItem[] {
  const items: DescriptionSerpSearchResultItem[] = [];
  const topLevelImages = Array.isArray(payload.inline_images)
    ? (payload.inline_images as Array<Record<string, any>>)
    : Array.isArray(payload.images_results)
      ? (payload.images_results as Array<Record<string, any>>)
      : [];

  const inlineVideos = Array.isArray(payload.inline_videos)
    ? (payload.inline_videos as Array<Record<string, unknown>>)
    : [];

  for (let i = 0; i < inlineVideos.length; i++) {
    const vid = inlineVideos[i];
    const link = unwrapSearchRedirectUrl(String(vid.link || vid.url || '').trim());
    if (!link) continue;
    if (excludeEncyclopedia && isEncyclopediaOrBioUrl(link)) continue;

    const domain = computeResultDisplayDomain(link);
    const cleanVidChannel =
      typeof vid.channel === 'string' ? stripSearchEngineNamesFromList([vid.channel])[0] : undefined;
    const platform = resolveFriendlyPlatformName(link, String(vid.platform || cleanVidChannel || ''));
    const { primaryImage, secondaryThumbnail } = extractBestSerperImageCandidates(vid, {
      link,
      topLevelImages,
    });
    const highResThumb = upgradeResultImageToHighRes({
      link,
      primaryImage,
      secondaryThumbnail,
      targetWidth: 2048,
      quality: 'high',
    });
    const proxyImageUrl = buildHighResProxyImageUrl({
      imageUrl: highResThumb || primaryImage || secondaryThumbnail,
      sourceUrl: link,
      width: 2048,
      quality: 'high',
    });
    items.push({
      id: `gw_vid_${i + 1}_${normalizeUrlForDedup(link).slice(0, 32)}`,
      position: i + 1,
      title: String(vid.title || domain).trim(),
      url: link,
      normalizedUrl: normalizeUrlForDedup(link),
      domain,
      platform,
      engine: 'google',
      provider: 'serpapi',
      isVideo: true,
      thumbnail: highResThumb || undefined,
      imageUrl: highResThumb || primaryImage || undefined,
      previewImageUrl: highResThumb || secondaryThumbnail || undefined,
      proxyImageUrl: proxyImageUrl || undefined,
      thumbnailQuality: classifyThumbnailQualityTier(highResThumb),
      duration: typeof vid.duration === 'string' ? vid.duration.trim() : undefined,
      publishedDate: typeof vid.date === 'string' ? vid.date.trim() : undefined,
      channelOrAuthor: cleanVidChannel || undefined,
      snippet: String(vid.snippet || `Inline video result from ${platform}`).trim(),
      queryExecuted,
    });
  }

  const organicResults = Array.isArray(payload.organic_results)
    ? (payload.organic_results as Array<Record<string, unknown>>)
    : [];

  for (let i = 0; i < organicResults.length; i++) {
    const item = organicResults[i];
    const link = unwrapSearchRedirectUrl(String(item.link || item.url || '').trim());
    if (!link) continue;
    if (excludeEncyclopedia && isEncyclopediaOrBioUrl(link)) continue;

    const domain = computeResultDisplayDomain(link);
    const rawSource = String(item.source || '').trim();
    const cleanSourceAuthor = stripSearchEngineNamesFromList([rawSource])[0];
    const isVideoDomain =
      isStrictYouTubeUrl(link) ||
      domain === 'tiktok.com' ||
      domain === 'vimeo.com' ||
      domain === 'dailymotion.com' ||
      domain === 'twitch.tv' ||
      link.includes('/watch') ||
      link.includes('/video');
    const { primaryImage, secondaryThumbnail } = extractBestSerperImageCandidates(item, {
      link,
      topLevelImages,
      topLevelVideos: inlineVideos as Array<Record<string, any>>,
    });
    const highResThumb = upgradeResultImageToHighRes({
      link,
      primaryImage,
      secondaryThumbnail,
      targetWidth: 2048,
      quality: 'high',
    });
    const proxyImageUrl = buildHighResProxyImageUrl({
      imageUrl: highResThumb || primaryImage || secondaryThumbnail,
      sourceUrl: link,
      width: 2048,
      quality: 'high',
    });

    items.push({
      id: `gw_org_${i + 1}_${normalizeUrlForDedup(link).slice(0, 32)}`,
      position: Number(item.position) || items.length + 1,
      title: String(item.title || domain).trim(),
      url: link,
      normalizedUrl: normalizeUrlForDedup(link),
      domain,
      platform: resolveFriendlyPlatformName(link, cleanSourceAuthor),
      engine: 'google',
      provider: 'serpapi',
      isVideo: isVideoDomain,
      thumbnail: highResThumb || undefined,
      imageUrl: highResThumb || primaryImage || undefined,
      previewImageUrl: highResThumb || secondaryThumbnail || undefined,
      proxyImageUrl: proxyImageUrl || undefined,
      thumbnailQuality: classifyThumbnailQualityTier(highResThumb),
      duration: typeof item.duration === 'string' ? item.duration.trim() : undefined,
      publishedDate: typeof item.date === 'string' ? item.date.trim() : undefined,
      channelOrAuthor: cleanSourceAuthor || undefined,
      snippet: String(item.snippet || `Web match on ${domain}`).trim(),
      queryExecuted,
    });
  }

  return items;
}

export function parseYandexWebSerpResponse(
  payload: Record<string, unknown>,
  queryExecuted: string,
  excludeEncyclopedia: boolean
): DescriptionSerpSearchResultItem[] {
  const organicResults = Array.isArray(payload.organic_results)
    ? (payload.organic_results as Array<Record<string, unknown>>)
    : [];

  const items: DescriptionSerpSearchResultItem[] = [];

  for (let i = 0; i < organicResults.length; i++) {
    const item = organicResults[i];
    const link = unwrapSearchRedirectUrl(String(item.link || item.url || '').trim());
    if (!link) continue;
    if (excludeEncyclopedia && isEncyclopediaOrBioUrl(link)) continue;

    const domain = computeResultDisplayDomain(link);
    const isVideoDomain =
      isStrictYouTubeUrl(link) ||
      domain === 'tiktok.com' ||
      domain === 'vimeo.com' ||
      domain === 'dailymotion.com' ||
      domain === 'rutube.ru' ||
      link.toLowerCase().includes('vk.com/video') ||
      link.includes('/watch') ||
      link.includes('/video');

    const { primaryImage, secondaryThumbnail } = extractBestSerperImageCandidates(item, { link });
    const highResThumb = upgradeResultImageToHighRes({
      link,
      primaryImage,
      secondaryThumbnail,
      targetWidth: 2048,
      quality: 'high',
    });
    const proxyImageUrl = buildHighResProxyImageUrl({
      imageUrl: highResThumb || primaryImage || secondaryThumbnail,
      sourceUrl: link,
      width: 2048,
      quality: 'high',
    });

    items.push({
      id: `yw_${i + 1}_${normalizeUrlForDedup(link).slice(0, 32)}`,
      position: Number(item.position) || i + 1,
      title: String(item.title || domain).trim(),
      url: link,
      normalizedUrl: normalizeUrlForDedup(link),
      domain,
      platform: resolveFriendlyPlatformName(link, String(item.displayed_link || '')),
      engine: 'yandex',
      provider: 'serpapi',
      isVideo: isVideoDomain,
      thumbnail: highResThumb || undefined,
      imageUrl: highResThumb || primaryImage || undefined,
      previewImageUrl: highResThumb || secondaryThumbnail || undefined,
      proxyImageUrl: proxyImageUrl || undefined,
      thumbnailQuality: classifyThumbnailQualityTier(highResThumb),
      publishedDate: typeof item.date === 'string' ? item.date.trim() : undefined,
      snippet: String(item.snippet || `Yandex Web result on ${domain}`).trim(),
      queryExecuted,
    });
  }

  return items;
}
