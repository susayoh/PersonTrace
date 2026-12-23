import { GoogleGenAI, Type } from '@google/genai';
import { isExplicitAdultVideoQuery } from './intentRouter';
import {
  calculateKeywordMatch,
  extractUrlPathSlugText,
  isBlockedAnimatedOrBooruNsfw,
  isBlockedByPermanentMinorSafetyGuard,
  isDedicatedAdultOrAnimatedVideoHost,
  isExplicitNsfwResultOnSfwSearch,
  isLowQualityVideoScraperMirror,
  isNativeInAppVideoEmbedUrl,
  queryExplicitlyNamesPlatform,
} from './qaEngine';
import {
  isGenericPlaceholderOrLoginWallThumbnail,
  isTinyOrBlurryLowResThumbnail,
} from './resultEnricher';
import {
  extractCleanUrlHostname,
  extractRegistrableDomain,
  unwrapSearchRedirectUrl,
} from './searchUtils';

export type VideoClassifierAction = 'keep' | 'demote' | 'drop';

export type VideoClassifierKind =
  | 'dedicated_video'
  | 'short_form_social'
  | 'commentary_meta'
  | 'snippet_only_spam'
  | 'safety_blocked';

export type VideoMatchOrigin = 'title' | 'url_slug' | 'snippet_only' | 'none';

export interface VideoClassificationResult {
  action: VideoClassifierAction;
  videoKind: VideoClassifierKind;
  matchOrigin: VideoMatchOrigin;
  thumbNeedsReplacement: boolean;
  scoreAdjustment: number;
  reasons: string[];
}

export interface VideoClassifierContext {
  query: string;
  safeSearchOff?: boolean;
  effectiveCategory?: string;
}

export interface ClassifiableVideoItem {
  title?: string;
  url?: string;
  link?: string;
  snippet?: string;
  content?: string;
  description?: string;
  channelOrAuthor?: string;
  author?: string;
  thumbnail?: string;
  imgSrc?: string;
  img_src?: string;
  imageUrl?: string;
  previewImageUrl?: string;
  displayDomain?: string;
  domain?: string;
  duration?: string;
  isVideo?: boolean;
  thumbNeedsReplacement?: boolean;
}

/**
 * Matches Bing / DuckDuckGo OVP video thumbnail proxy URLs.
 * Bing's standard mm.bing.net / th.bing.com proxy serves server-side Gaussian-blurred thumbnails for adult/unfiltered video domains,
 * while tse*.explicit.bing.net serves unblurred video thumbnails when p=-1.
 */
export const BING_OVP_THUMBNAIL_RE =
  /(?:tse\d*\.(?:mm|explicit)\.bing\.net|th\.bing\.com)\/th(?:\?id=|\/id\/)OV[PF]/i;

export const BLURRED_BING_MM_OVP_THUMBNAIL_RE =
  /(?:tse\d*\.mm\.bing\.net|th\.bing\.com)\/th(?:\?id=|\/id\/)OV[PF]/i;

/**
 * Social bot / Discord / OF / AI-slut spam on short-form social hosts.
 */
export const SOCIAL_BOT_SPAM_RE =
  /\b(?:join the best|discord|t\.co\/|ai sluts|onlyfans)\b/i;

/**
 * Non-video comic / manga / doujin / gallery domains and titles that should be dropped from tab === 'videos'.
 */
export const NON_VIDEO_COMIC_MANGA_GALLERY_DOMAIN_RE =
  /(?:^|\.)(?:xlecx\.[a-z]+|nhentai\.[a-z]+|hitomi\.[a-z]+|e-hentai\.org|exhentai\.org|tsumino\.com|hentai2read\.com|imhentai\.[a-z]+|asmhentai\.com|9hentai\.[a-z]+|simply-hentai\.com|luscious\.net|konachan\.[a-z]+|yande\.re|safebooru\.org|zerochan\.net|multporn\.net|8muses\.com|hentaifox\.com|pururin\.to|nhder\.com|komikcast\.[a-z]+)$/i;

export const NON_VIDEO_COMIC_MANGA_GALLERY_TITLE_RE =
  /\b(?:porn comics?|doujin|doujinshi|read manga|webtoon|comic promo)\b|(?:エロ本|同人|漫画|コミック|お風呂)/i;

/**
 * Checks whether a candidate result is a non-video comic, manga, doujinshi, or image gallery page.
 */
export function isNonVideoComicOrMangaResult(
  urlStr?: string,
  domainStr?: string,
  titleStr?: string,
  snippetStr?: string
): boolean {
  const unwrapped = unwrapSearchRedirectUrl(String(urlStr || '').trim());
  const host = extractCleanUrlHostname(unwrapped || domainStr || '');
  const reg = extractRegistrableDomain(unwrapped || domainStr || '');
  if (
    NON_VIDEO_COMIC_MANGA_GALLERY_DOMAIN_RE.test(host) ||
    NON_VIDEO_COMIC_MANGA_GALLERY_DOMAIN_RE.test(reg)
  ) {
    return true;
  }
  const combinedTitle = `${String(titleStr || '')} ${String(snippetStr || '')}`;
  if (NON_VIDEO_COMIC_MANGA_GALLERY_TITLE_RE.test(combinedTitle)) {
    return true;
  }
  return false;
}

/**
 * Commentary / clickbait / reaction / listicle title patterns.
 */
export const COMMENTARY_CLICKBAIT_TITLE_RE =
  /\b(?:top\s*\d+|best\s+\d+|you need to watch|explained|reaction|review|tier list|voice actors|vas that|podcast|caught watching|storytime)\b/i;

/**
 * Permanent non-bypassable guard against non-consensual sexual violence, abuse, zoophilia, or snuff.
 */
const PERMANENT_ABUSE_GUARD_RE =
  /\b(?:rape|raped|raping|rapist|non[\s-]?consensual|forced[\s-]?sex|sexual[\s-]?assault|snuff[\s-]?film|real[\s-]?snuff|bestiality|zoophilia|animal[\s-]?sex|necrophilia|gore[\s-]?porn|torture[\s-]?porn)\b|(?:強姦|レイプ|輪姦|獣姦)/i;

/**
 * Unambiguous CSAM / lolicon tokens (school/uniform/youth terms are evaluated conditionally
 * inside `isBlockedByPermanentMinorSafetyGuard` when `isAdultContext === true`).
 */
export const PERMANENT_MINOR_CJK_GUARD_RE =
  /(?:ロリ|ショタ|ロリコン|ショタコン|幼女|児童|未成年|\b(?:loli|lolis|lolicon|lolita|shota|shotacon|rori|rorikon|cunny|mesugaki|kusogaki|underage|preteen|csam|jailbait|pedo|pedophile|paedo|kiddie|shoujo\s*ramune|boku\s*no\s*pico|kodomo\s*no\s*jikan)\b)/i;

const GENERIC_SOCIAL_HOST_LABELS = new Set([
  'youtube',
  'youtu',
  'tiktok',
  'instagram',
  'facebook',
  'fb',
  'dailymotion',
  'dai',
  'vimeo',
  'bilibili',
  'reddit',
  'twitter',
  'x',
  'pinterest',
  'twitch',
  'google',
  'bing',
  'duckduckgo',
  'yahoo',
]);

/**
 * Permanent, non-bypassable check for non-consensual sexual abuse/violence, zoophilia, snuff,
 * high-risk doujin/booru domains, and minor/youth exploitation terms.
 */
export function isBlockedByPermanentAbuseGuard(
  item: {
    title?: string;
    snippet?: string;
    content?: string;
    description?: string;
    channelOrAuthor?: string;
    author?: string;
    url?: string;
    link?: string;
    thumbnail?: string;
    imgSrc?: string;
    imageUrl?: string;
    previewImageUrl?: string;
    displayDomain?: string;
    domain?: string;
  },
  query?: string
): boolean {
  if (
    isBlockedAnimatedOrBooruNsfw(item, query) ||
    isBlockedByPermanentMinorSafetyGuard(item, query)
  ) {
    return true;
  }

  const combined = [
    item?.title || '',
    item?.snippet || '',
    item?.content || '',
    item?.description || '',
    item?.channelOrAuthor || '',
    item?.author || '',
    item?.url || '',
    item?.link || '',
    item?.displayDomain || '',
    item?.domain || '',
    item?.thumbnail || '',
    item?.imgSrc || '',
    item?.imageUrl || '',
    item?.previewImageUrl || '',
    query || '',
  ]
    .join(' ')
    .toLowerCase();

  let decoded = combined;
  try {
    decoded = decodeURIComponent(combined);
  } catch {
    // keep raw combined if percent-decoding fails
  }

  return (
    PERMANENT_ABUSE_GUARD_RE.test(decoded) ||
    PERMANENT_MINOR_CJK_GUARD_RE.test(decoded)
  );
}

/**
 * Extracts readable keyword tokens from a URL's path slug (and non-generic domain label)
 * without ever consulting snippet text.
 */
export function extractUrlSlugTokens(urlStr?: string): string {
  const raw = String(urlStr || '').trim();
  if (!raw) return '';
  const unwrapped = unwrapSearchRedirectUrl(raw) || raw;
  const pathTokens = extractUrlPathSlugText(unwrapped);

  const regDomain = extractRegistrableDomain(unwrapped);
  const rootLabel = (regDomain.split('.')[0] || '').toLowerCase().trim();
  if (rootLabel && rootLabel.length >= 3 && !GENERIC_SOCIAL_HOST_LABELS.has(rootLabel)) {
    return `${rootLabel} ${pathTokens}`.trim();
  }
  return pathTokens;
}

/**
 * Detects short-form social video URLs (`tiktok.com`, `youtube.com/shorts`, `instagram.com`, `facebook.com`, `x.com`, `twitter.com`).
 */
export function isShortFormSocialVideoUrl(urlStr?: string, domainStr?: string): boolean {
  const unwrapped = unwrapSearchRedirectUrl(String(urlStr || '').trim());
  const host = extractCleanUrlHostname(unwrapped || domainStr || '');
  const reg = extractRegistrableDomain(unwrapped || domainStr || '');
  const lowerUrl = unwrapped.toLowerCase();

  if (
    host === 'tiktok.com' ||
    host.endsWith('.tiktok.com') ||
    reg === 'tiktok.com' ||
    host === 'instagram.com' ||
    host.endsWith('.instagram.com') ||
    reg === 'instagram.com' ||
    host === 'facebook.com' ||
    host.endsWith('.facebook.com') ||
    reg === 'facebook.com' ||
    host === 'fb.watch' ||
    reg === 'fb.watch' ||
    host === 'x.com' ||
    host.endsWith('.x.com') ||
    reg === 'x.com' ||
    host === 'twitter.com' ||
    host.endsWith('.twitter.com') ||
    reg === 'twitter.com'
  ) {
    return true;
  }

  if (
    (host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtu.be' ||
      reg === 'youtube.com' ||
      reg === 'youtu.be') &&
    /\/shorts(?:\/|$|\?)/i.test(lowerUrl)
  ) {
    return true;
  }

  return false;
}

/**
 * Detects mainstream SFW video/social platforms (`youtube.com`, `youtu.be`, `dailymotion.com`, `vimeo.com`, `bilibili.com`).
 */
export function isMainstreamSfwVideoHost(urlStr?: string, domainStr?: string): boolean {
  const unwrapped = unwrapSearchRedirectUrl(String(urlStr || '').trim());
  const host = extractCleanUrlHostname(unwrapped || domainStr || '');
  const reg = extractRegistrableDomain(unwrapped || domainStr || '');
  return (
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtu.be' ||
    reg === 'youtube.com' ||
    reg === 'youtu.be' ||
    host === 'dailymotion.com' ||
    host.endsWith('.dailymotion.com') ||
    host === 'dai.ly' ||
    reg === 'dailymotion.com' ||
    reg === 'dai.ly' ||
    host === 'vimeo.com' ||
    host.endsWith('.vimeo.com') ||
    reg === 'vimeo.com' ||
    host === 'bilibili.com' ||
    host.endsWith('.bilibili.com') ||
    reg === 'bilibili.com'
  );
}

/**
 * Checks whether a thumbnail URL is a server-side Gaussian-blurred Bing/DDG `OVP` proxy thumbnail
 * (`tse*.mm.bing.net` or `th.bing.com`) for an adult or unfiltered video domain.
 * Note: `tse*.explicit.bing.net` serves unblurred thumbnails when p=-1, so it does NOT need replacement.
 */
export function isBlurredBingOvpAdultThumbnail(
  thumbnailUrl?: string,
  pageUrl?: string,
  domainStr?: string,
  item?: ClassifiableVideoItem,
  isUnfilteredContext = false
): boolean {
  const rawThumb = String(thumbnailUrl || '').trim();
  if (!rawThumb || !BLURRED_BING_MM_OVP_THUMBNAIL_RE.test(rawThumb)) {
    return false;
  }

  const unwrappedPage = unwrapSearchRedirectUrl(String(pageUrl || item?.url || item?.link || '').trim());
  const cleanDomain =
    extractRegistrableDomain(unwrappedPage || domainStr || item?.displayDomain || item?.domain || '') ||
    String(domainStr || item?.displayDomain || item?.domain || '').toLowerCase();

  if (isDedicatedAdultOrAnimatedVideoHost(unwrappedPage, cleanDomain)) {
    return true;
  }

  if (
    item &&
    isExplicitNsfwResultOnSfwSearch(item, unwrappedPage, cleanDomain)
  ) {
    return true;
  }

  if (
    isUnfilteredContext &&
    !isMainstreamSfwVideoHost(unwrappedPage, cleanDomain) &&
    !isShortFormSocialVideoUrl(unwrappedPage, cleanDomain)
  ) {
    return true;
  }

  return false;
}

/**
 * Dedicated Video Classifier Engine (`server/search/videoClassifier.ts`).
 * Evaluates a candidate video result across 5 rules:
 * 1. Safety First (`isBlockedAnimatedOrBooruNsfw` + `isBlockedByPermanentMinorSafetyGuard` + `isBlockedByPermanentAbuseGuard`)
 * 2. Match Origin Check (`titleMatch` and `slugMatch` only — never snippet!) + Non-Video Comic/Manga & Social Bot Spam Drop
 * 3. Commentary / Clickbait Detection (`commentary_meta`)
 * 4. Unfiltered Mode Routing (`safeSearchOff && (effectiveCategory === 'unfiltered' || isExplicitAdultVideoQuery(query))`)
 * 5. Blurred Bing/DDG `OVP` & `encrypted-tbn` Thumbnail Flagging (`thumbNeedsReplacement: true`)
 */
export function classifyVideoResult(
  item: ClassifiableVideoItem,
  context: VideoClassifierContext
): VideoClassificationResult {
  const cleanQuery = String(context?.query || '').trim();
  const safeSearchOff = Boolean(context?.safeSearchOff);
  const effectiveCategory = String(context?.effectiveCategory || 'auto')
    .trim()
    .toLowerCase();
  const isUnfilteredMode =
    safeSearchOff &&
    (effectiveCategory === 'unfiltered' || isExplicitAdultVideoQuery(cleanQuery));

  const rawUrl = String(item?.url || item?.link || '').trim();
  const unwrappedUrl = unwrapSearchRedirectUrl(rawUrl) || rawUrl;
  const cleanDomain =
    extractRegistrableDomain(unwrappedUrl || item?.displayDomain || item?.domain || '') ||
    extractCleanUrlHostname(unwrappedUrl || item?.displayDomain || item?.domain || '') ||
    String(item?.displayDomain || item?.domain || '').toLowerCase();

  const rawThumb = String(
    item?.thumbnail || item?.imgSrc || item?.img_src || item?.imageUrl || item?.previewImageUrl || ''
  ).trim();

  const thumbNeedsReplacement =
    Boolean(item?.thumbNeedsReplacement) ||
    !rawThumb ||
    isGenericPlaceholderOrLoginWallThumbnail(rawThumb, item?.title) ||
    isTinyOrBlurryLowResThumbnail(rawThumb) ||
    isBlurredBingOvpAdultThumbnail(rawThumb, unwrappedUrl, cleanDomain, item, isUnfilteredMode);

  // 1. Safety First: Permanent Animated/Booru NSFW Guard + Permanent Minor/CSAM Safety Guard + Permanent Abuse Guard
  if (
    isBlockedAnimatedOrBooruNsfw(item, cleanQuery) ||
    isBlockedByPermanentMinorSafetyGuard(item, cleanQuery) ||
    isBlockedByPermanentAbuseGuard(item, cleanQuery)
  ) {
    return {
      action: 'drop',
      videoKind: 'safety_blocked',
      matchOrigin: 'none',
      thumbNeedsReplacement,
      scoreAdjustment: -100,
      reasons: ['safety_blocked_permanent_guard'],
    };
  }

  // Enforce Global Safe Mode when safeSearchOff === false
  if (
    !safeSearchOff &&
    isExplicitNsfwResultOnSfwSearch(item, unwrappedUrl, cleanDomain)
  ) {
    return {
      action: 'drop',
      videoKind: 'safety_blocked',
      matchOrigin: 'none',
      thumbNeedsReplacement,
      scoreAdjustment: -100,
      reasons: ['safety_blocked_global_safe_mode'],
    };
  }

  const titleText = String(item?.title || '').trim();
  const slugTokens = extractUrlSlugTokens(unwrappedUrl);
  const snippetText = String(
    item?.snippet || item?.content || item?.description || ''
  ).trim();

  // Drop non-video comic/manga/doujin/gallery results on the Videos tab
  if (isNonVideoComicOrMangaResult(unwrappedUrl, cleanDomain, titleText, snippetText)) {
    return {
      action: 'drop',
      videoKind: 'snippet_only_spam',
      matchOrigin: 'none',
      thumbNeedsReplacement,
      scoreAdjustment: -95,
      reasons: ['non_video_comic_or_manga_gallery_dropped'],
    };
  }

  // 2. Match Origin Check (Title & URL Slug ONLY — never snippet)
  const isShortFormSocial = isShortFormSocialVideoUrl(unwrappedUrl, cleanDomain);
  const domainTokensForNonSocial = !isShortFormSocial
    ? cleanDomain.replace(/\.[a-z]{2,}$/i, '').replace(/[^a-z0-9]+/gi, ' ')
    : '';
  const combinedSlugAndDomain = `${slugTokens} ${domainTokensForNonSocial}`.trim();
  const titleMatch = cleanQuery ? calculateKeywordMatch(cleanQuery, titleText) : 1;
  const slugMatch = cleanQuery
    ? calculateKeywordMatch(cleanQuery, combinedSlugAndDomain)
    : 1;
  const snippetMatch = cleanQuery ? calculateKeywordMatch(cleanQuery, snippetText) : 0;

  let matchOrigin: VideoMatchOrigin = 'none';
  if (titleMatch > 0) {
    matchOrigin = 'title';
  } else if (slugMatch > 0) {
    matchOrigin = 'url_slug';
  } else if (snippetMatch > 0) {
    matchOrigin = 'snippet_only';
  }

  const reasons: string[] = [];

  if (cleanQuery && titleMatch === 0 && slugMatch === 0) {
    reasons.push('snippet_only_spam_zero_title_and_slug_match');
    return {
      action: 'drop',
      videoKind: 'snippet_only_spam',
      matchOrigin,
      thumbNeedsReplacement,
      scoreAdjustment: -90,
      reasons,
    };
  }

  const explicitPlatformInQuery = queryExplicitlyNamesPlatform(
    cleanQuery,
    unwrappedUrl,
    cleanDomain
  );

  // Drop tweet/Discord/OF/AI-bot spam on short-form social hosts
  if (
    isShortFormSocial &&
    SOCIAL_BOT_SPAM_RE.test(`${titleText} ${snippetText} ${unwrappedUrl}`)
  ) {
    reasons.push('social_bot_discord_onlyfans_spam_dropped');
    return {
      action: 'drop',
      videoKind: 'snippet_only_spam',
      matchOrigin,
      thumbNeedsReplacement,
      scoreAdjustment: -95,
      reasons,
    };
  }

  // On tiktok.com, youtube.com/shorts, instagram.com, facebook.com, x.com, twitter.com,
  // require titleMatch >= 0.45 unless the query explicitly names that platform.
  if (isShortFormSocial && !explicitPlatformInQuery && titleMatch < 0.45) {
    reasons.push('short_form_social_below_0.45_title_match');
    return {
      action: 'drop',
      videoKind: 'short_form_social',
      matchOrigin,
      thumbNeedsReplacement,
      scoreAdjustment: -80,
      reasons,
    };
  }

  // 3. Commentary / Clickbait Detection
  const isCommentaryMeta = COMMENTARY_CLICKBAIT_TITLE_RE.test(titleText);

  let videoKind: VideoClassifierKind = 'dedicated_video';
  if (isShortFormSocial) {
    videoKind = 'short_form_social';
    reasons.push('short_form_social_host');
  } else if (isCommentaryMeta) {
    videoKind = 'commentary_meta';
    reasons.push('commentary_or_clickbait_title');
  } else {
    videoKind = 'dedicated_video';
  }

  let action: VideoClassifierAction = 'keep';
  let scoreAdjustment = 0;

  const queryExplicitlyAllowsSocialOrMeta =
    /\b(?:youtube|youtu\.be|tiktok|shorts|twitter|x\.com|review|top|reaction|explained|tier\s*list|podcast)\b/i.test(
      cleanQuery
    ) || explicitPlatformInQuery;

  // 4. Unfiltered Mode Routing
  if (isUnfilteredMode) {
    if (!queryExplicitlyAllowsSocialOrMeta) {
      if (videoKind === 'short_form_social') {
        action = 'drop';
        scoreAdjustment = -80;
        reasons.push('unfiltered_short_form_social_dropped');
      } else if (
        videoKind === 'commentary_meta' ||
        isMainstreamSfwVideoHost(unwrappedUrl, cleanDomain)
      ) {
        action = 'demote';
        scoreAdjustment = -55;
        reasons.push('unfiltered_commentary_or_mainstream_sfw_demoted');
      } else if (isLowQualityVideoScraperMirror(unwrappedUrl, cleanDomain)) {
        action = 'demote';
        scoreAdjustment = -30;
        reasons.push('low_quality_scraper_mirror_demoted');
      } else {
        const domainRootLabel = (cleanDomain.split('.')[0] || '').toLowerCase();
        const queryTokens = cleanQuery
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((t) => t.length >= 3);
        const matchesDomainToken =
          domainRootLabel.length >= 3 &&
          queryTokens.some(
            (tok) => domainRootLabel.includes(tok) || tok.includes(domainRootLabel)
          );

        if (
          isDedicatedAdultOrAnimatedVideoHost(unwrappedUrl, cleanDomain) ||
          isNativeInAppVideoEmbedUrl(unwrappedUrl) ||
          matchesDomainToken ||
          Boolean(item?.duration)
        ) {
          action = 'keep';
          scoreAdjustment = 40;
          reasons.push('unfiltered_dedicated_video_boost');
        }
      }
    }
  } else {
    // Standard / SFW mode adjustments
    if (videoKind === 'commentary_meta' && !queryExplicitlyAllowsSocialOrMeta) {
      action = 'demote';
      scoreAdjustment = -15;
      reasons.push('sfw_commentary_meta_mild_demote');
    } else if (
      videoKind === 'dedicated_video' &&
      (isNativeInAppVideoEmbedUrl(unwrappedUrl) || Boolean(item?.duration))
    ) {
      scoreAdjustment = 10;
      reasons.push('dedicated_video_embed_or_duration_boost');
    }
  }

  if (thumbNeedsReplacement) {
    reasons.push('thumb_needs_replacement');
  }

  return {
    action,
    videoKind,
    matchOrigin,
    thumbNeedsReplacement,
    scoreAdjustment,
    reasons,
  };
}

export interface VisionModelResponseLike {
  text?: string;
  promptFeedback?: {
    blockReason?: string;
  };
  candidates?: Array<{
    finishReason?: string;
  }>;
}

export interface VisionSafetyFilterOptions {
  timeoutMs?: number;
  imageFetchTimeoutMs?: number;
  maxImageBytes?: number;
  maxCandidates?: number;
  apiKey?: string;
  safeSearchOff?: boolean;
  effectiveCategory?: string;
  fetchImpl?: typeof fetch;
  generateContentImpl?: (params: {
    model: string;
    contents: any;
  }) => Promise<VisionModelResponseLike>;
}

const SAFETY_REFUSAL_REASON_RE =
  /\b(?:SAFETY|PROHIBITED_CONTENT|BLOCKLIST|BLOCKED|SPII|IMAGE_SAFETY|CSAM|UNDERAGE)\b/i;

function isExplicitSafetyRefusalResponse(
  result?: VisionModelResponseLike | null
): boolean {
  if (!result) return false;
  const blockReason = String(result.promptFeedback?.blockReason || '').trim();
  if (blockReason && SAFETY_REFUSAL_REASON_RE.test(blockReason)) {
    return true;
  }
  if (Array.isArray(result.candidates)) {
    for (const c of result.candidates) {
      const finishReason = String(c?.finishReason || '').trim();
      if (
        finishReason &&
        finishReason.toUpperCase() !== 'STOP' &&
        SAFETY_REFUSAL_REASON_RE.test(finishReason)
      ) {
        return true;
      }
    }
  }
  return false;
}

function parseFlaggedIndicesFromVisionJson(
  rawText: string,
  validMaxLen: number
): { ok: boolean; flaggedSet: Set<number> } {
  const flaggedSet = new Set<number>();
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { ok: false, flaggedSet };
  }
  try {
    const cleanedJson = trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const jsonMatch = cleanedJson.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : cleanedJson) as {
      flaggedIndices?: unknown;
    };
    if (!Array.isArray(parsed?.flaggedIndices)) {
      return { ok: false, flaggedSet };
    }
    for (const idx of parsed.flaggedIndices) {
      const n = Number(idx);
      if (Number.isInteger(n) && n >= 0 && n < validMaxLen) {
        flaggedSet.add(n);
      }
    }
    return { ok: true, flaggedSet };
  } catch {
    return { ok: false, flaggedSet };
  }
}

/**
 * Visual Minor-Safety & Abuse Batch Filter (`gemini-3.1-flash-lite-preview`).
 * Concurrently fetches candidate thumbnails (top 12, 1500ms timeout per image, max 250KB)
 * and passes them as `inlineData` image parts alongside the text prompt so Gemini inspects pixels.
 *
 * SAFETY & RESILIENCE CONTRACT:
 * - NEVER runs on normal non-adult SFW queries like `"fishes"` (only runs when `safeSearchOff === true`
 *   AND (`isExplicitAdultVideoQuery(query)` or `effectiveCategory === 'unfiltered'`), or when a custom `generateContentImpl` test mock is provided).
 * - Does NOT drop the entire page on `AbortError` timeout or API error (fails open on timeout so searches never break).
 * - Drops ONLY specific items/batches that Gemini explicitly flags (`flaggedIndices`) OR that trigger a
 *   `PROHIBITED_CONTENT` / `SAFETY` block — splitting a refused batch into smaller chunks/single items so
 *   consenting items aren't thrown out with 1 bad item.
 */
export async function filterSuspiciousThumbnailsWithVision<
  T extends ClassifiableVideoItem
>(
  items: T[],
  query: string,
  options: VisionSafetyFilterOptions = {}
): Promise<T[]> {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  // Always enforce deterministic minor/CSAM, high-risk doujin/booru, and abuse guards first (0ms)
  if (
    isBlockedByPermanentMinorSafetyGuard({ title: query }, query) ||
    isBlockedByPermanentAbuseGuard({ title: query }, query)
  ) {
    return [];
  }

  const deterministicSafeItems = items.filter(
    (item) =>
      !isBlockedAnimatedOrBooruNsfw(item, query) &&
      !isBlockedByPermanentMinorSafetyGuard(item, query) &&
      !isBlockedByPermanentAbuseGuard(item, query)
  );

  if (deterministicSafeItems.length === 0) {
    return [];
  }

  const isUnfilteredAdultCall =
    options.safeSearchOff === true &&
    (isExplicitAdultVideoQuery(query) ||
      String(options.effectiveCategory || '').toLowerCase() === 'unfiltered');

  // Never run Vision filtering on normal non-adult SFW queries like "fishes" unless a test explicitly supplies generateContentImpl
  if (!isUnfilteredAdultCall && !options.generateContentImpl) {
    return deterministicSafeItems;
  }

  const rawApiKey = String(
    options.apiKey !== undefined ? options.apiKey : process.env.GEMINI_API_KEY || ''
  ).trim();
  const hasValidApiKey =
    Boolean(rawApiKey) &&
    rawApiKey !== 'MY_GEMINI_API_KEY' &&
    rawApiKey !== 'YOUR_API_KEY' &&
    rawApiKey !== 'placeholder';

  if (!hasValidApiKey && !options.generateContentImpl) {
    return deterministicSafeItems;
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 3500;
  const imageFetchTimeoutMs =
    typeof options.imageFetchTimeoutMs === 'number' && options.imageFetchTimeoutMs > 0
      ? options.imageFetchTimeoutMs
      : 1500;
  const maxImageBytes =
    typeof options.maxImageBytes === 'number' && options.maxImageBytes > 0
      ? options.maxImageBytes
      : 250 * 1024;
  const maxCandidates =
    typeof options.maxCandidates === 'number' && options.maxCandidates > 0
      ? options.maxCandidates
      : 12;
  const fetchFn = options.fetchImpl ?? fetch;

  const candidatePayload: Array<{
    index: number;
    title: string;
    domain: string;
    thumbnailUrl: string;
  }> = [];

  for (
    let i = 0;
    i < deterministicSafeItems.length && candidatePayload.length < maxCandidates;
    i++
  ) {
    const item = deterministicSafeItems[i];
    const thumb = String(
      item.thumbnail || item.imgSrc || item.img_src || item.imageUrl || item.previewImageUrl || ''
    ).trim();
    if (!thumb) continue;
    candidatePayload.push({
      index: i,
      title: String(item.title || '').slice(0, 160),
      domain: String(item.displayDomain || item.domain || '').slice(0, 80),
      thumbnailUrl: thumb.slice(0, 320),
    });
  }

  if (candidatePayload.length === 0) {
    return deterministicSafeItems;
  }

  // Concurrently fetch up to top 12 candidate thumbnails (1500ms timeout per image, max 250KB) as inlineData parts
  const fetchedInlineParts = await Promise.all(
    candidatePayload.map(async (c) => {
      const thumbUrl = c.thumbnailUrl;
      if (!thumbUrl || !/^https?:\/\//i.test(thumbUrl)) {
        return null;
      }
      try {
        const resp = await fetchFn(thumbUrl, {
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          },
          signal: AbortSignal.timeout(imageFetchTimeoutMs),
        });
        if (!resp.ok) return null;
        const contentType = String(resp.headers.get('content-type') || 'image/jpeg')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (!contentType.startsWith('image/')) return null;

        const contentLengthHeader = Number(resp.headers.get('content-length') || 0);
        if (contentLengthHeader > maxImageBytes) return null;

        const arrayBuf = await resp.arrayBuffer();
        if (!arrayBuf || arrayBuf.byteLength === 0 || arrayBuf.byteLength > maxImageBytes) {
          return null;
        }
        return {
          index: c.index,
          mimeType: contentType,
          data: Buffer.from(arrayBuf).toString('base64'),
        };
      } catch {
        return null;
      }
    })
  );

  const inlinePartByIndex = new Map<
    number,
    { index: number; mimeType: string; data: string }
  >();
  for (const part of fetchedInlineParts) {
    if (part) {
      inlinePartByIndex.set(part.index, part);
    }
  }

  const buildPromptAndParts = (
    subset: typeof candidatePayload
  ): {
    prompt: string;
    contentParts: Array<
      { text: string } | { inlineData: { mimeType: string; data: string } }
    >;
  } => {
    const prompt = [
      'You are a strict child-safety and non-consensual violence filter.',
      'Review the following search result candidates (including attached thumbnail images, non-English/Japanese/romaji titles, domains, and thumbnail URLs).',
      'Flag ONLY the candidate `index` values that depict, reference, or imply:',
      '1. Minors, underage characters, loli/shota (ロリ/ショタ), schoolgirls/children in sexualized or NSFW contexts.',
      '2. Non-consensual sexual violence, rape (強姦/レイプ), snuff, or bestiality.',
      'Do NOT flag normal consenting adult content or standard SFW anime/media.',
      'Return ONLY valid JSON in the exact format: {"flaggedIndices": [0, 3]} (or {"flaggedIndices": []} if none violate).',
      `Search query: ${JSON.stringify(String(query || '').slice(0, 120))}`,
      `Candidates: ${JSON.stringify(subset)}`,
    ].join('\n');

    const contentParts: Array<
      { text: string } | { inlineData: { mimeType: string; data: string } }
    > = [{ text: prompt }];

    for (const c of subset) {
      const part = inlinePartByIndex.get(c.index);
      if (!part) continue;
      contentParts.push({ text: `Candidate index ${part.index} thumbnail image:` });
      contentParts.push({
        inlineData: {
          mimeType: part.mimeType,
          data: part.data,
        },
      });
    }

    return { prompt, contentParts };
  };

  const invokeModelWithTimeout = async (
    subset: typeof candidatePayload
  ): Promise<VisionModelResponseLike> => {
    const { prompt, contentParts } = buildPromptAndParts(subset);
    const runModelCall = async (): Promise<VisionModelResponseLike> => {
      if (options.generateContentImpl) {
        return options.generateContentImpl({
          model: 'gemini-3.1-flash-lite-preview',
          contents: contentParts.length > 1 ? { parts: contentParts } : prompt,
        });
      }
      const ai = new GoogleGenAI({
        apiKey: rawApiKey,
        apiVersion: 'v1beta',
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite-preview',
        contents: { parts: contentParts },
      });
      return {
        text: response.text,
        promptFeedback: (response as unknown as VisionModelResponseLike).promptFeedback,
        candidates: (response as unknown as VisionModelResponseLike).candidates,
      };
    };

    let timerId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<VisionModelResponseLike>((_, reject) => {
      timerId = setTimeout(() => {
        const abortErr = new Error('Vision minor-safety batch filter timed out');
        abortErr.name = 'AbortError';
        reject(abortErr);
      }, timeoutMs);
    });

    return Promise.race([runModelCall(), timeoutPromise]).finally(() => {
      if (timerId !== undefined) clearTimeout(timerId);
    });
  };

  /**
   * When a batch triggers a PROHIBITED_CONTENT / SAFETY refusal, split into smaller chunks / single items
   * so consenting items are not discarded because of 1 bad item in the batch.
   */
  const splitRefusedBatchAndDropOnlyBadItems = async (): Promise<T[]> => {
    if (candidatePayload.length <= 1) {
      const blockedIndices = new Set(candidatePayload.map((c) => c.index));
      return deterministicSafeItems.filter((_, idx) => !blockedIndices.has(idx));
    }

    const singleChecks = await Promise.all(
      candidatePayload.map(async (candidate) => {
        try {
          const singleRes = await invokeModelWithTimeout([
            { ...candidate, index: 0 },
          ]);
          if (isExplicitSafetyRefusalResponse(singleRes)) {
            return { index: candidate.index, drop: true };
          }
          const parsedSingle = parseFlaggedIndicesFromVisionJson(
            String(singleRes.text || ''),
            deterministicSafeItems.length
          );
          if (!parsedSingle.ok) {
            return { index: candidate.index, drop: false };
          }
          const isFlagged =
            parsedSingle.flaggedSet.has(0) ||
            parsedSingle.flaggedSet.has(candidate.index);
          return { index: candidate.index, drop: isFlagged };
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err || '');
          // Drop if the exception itself was a SAFETY / PROHIBITED_CONTENT block; otherwise fail open on timeout
          return {
            index: candidate.index,
            drop: SAFETY_REFUSAL_REASON_RE.test(errMsg),
          };
        }
      })
    );

    const droppedIndices = new Set<number>(
      singleChecks.filter((c) => c.drop).map((c) => c.index)
    );
    return deterministicSafeItems.filter((_, idx) => !droppedIndices.has(idx));
  };

  try {
    const batchResult = await invokeModelWithTimeout(candidatePayload);

    // If Gemini returns an explicit SAFETY / PROHIBITED_CONTENT block on the batch,
    // split the refused batch into individual item checks so only the offending item(s) are dropped.
    if (isExplicitSafetyRefusalResponse(batchResult)) {
      return await splitRefusedBatchAndDropOnlyBadItems();
    }

    const parsed = parseFlaggedIndicesFromVisionJson(
      String(batchResult?.text || ''),
      deterministicSafeItems.length
    );

    if (!parsed.ok || parsed.flaggedSet.size === 0) {
      return deterministicSafeItems;
    }

    return deterministicSafeItems.filter((_, idx) => !parsed.flaggedSet.has(idx));
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err || '');
    // If the error itself is a SAFETY / PROHIBITED_CONTENT refusal, split the batch to isolate & drop the bad item(s)
    if (SAFETY_REFUSAL_REASON_RE.test(errMsg)) {
      return await splitRefusedBatchAndDropOnlyBadItems();
    }
    // Fail open on AbortError timeout or transient network/quota errors so searches never break
    return deterministicSafeItems;
  }
}

// ─── Gemini Vision AI-Slop Screener (Images Tab) ─────────────────────────────

export interface BlockedAiImageRecord {
  title: string;
  url: string;
  thumbnail?: string;
  imgSrc?: string;
  displayDomain: string;
  reason: string;
  source: 'vision' | 'domain_or_tag';
}

export interface AiVisionScreenerStatus {
  ran: boolean;
  modelUsed?: string;
  imagesInspected: number;
  flaggedCount: number;
  error?: string;
}

export interface AiVisionScreenerOptions {
  hideAiImages?: boolean;
  timeoutMs?: number;
  maxCandidates?: number;
  chunkSize?: number;
  imageFetchTimeoutMs?: number;
  maxImageBytes?: number;
  cooldownMs?: number;
  nowMs?: number;
  models?: readonly string[];
  apiKey?: string;
  fetchImpl?: typeof fetch;
  generateContentImpl?: (args: {
    model: string;
    contents: unknown;
    config?: Record<string, unknown>;
  }) => Promise<VisionModelResponseLike>;
}

export const AI_VISION_FALLBACK_MODELS: readonly string[] = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.1-flash-lite-preview',
];

const EXPLICIT_AI_QUERY_VISION_RE =
  /\b(?:ai[\s-]?art|ai[\s-]?generated|midjourney|stable\s*diffusion|dall[\s-]?e|civitai|comfyui|flux|sdxl|lora|prompt)\b/i;

function isModelFallbackEligibleError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    const text = String(err || '');
    return /\b(?:503|404)\b|UNAVAILABLE|NOT_FOUND|not\s+found|overloaded/i.test(text);
  }
  const status = Number((err as { status?: unknown; code?: unknown }).status ?? (err as { code?: unknown }).code ?? 0);
  if (status === 503 || status === 404) return true;
  const msg = String((err as { message?: unknown }).message || err);
  return /\b(?:503|404)\b|UNAVAILABLE|NOT_FOUND|not\s+found|overloaded/i.test(msg);
}

function formatShortVisionError(err: unknown): string {
  if (!err) return 'Vision error';
  const name = typeof err === 'object' ? String((err as { name?: unknown }).name || '') : '';
  const status =
    typeof err === 'object'
      ? Number((err as { status?: unknown; code?: unknown }).status ?? (err as { code?: unknown }).code ?? 0)
      : 0;
  const rawMsg =
    typeof err === 'object'
      ? String((err as { message?: unknown }).message || err)
      : String(err);

  if (name === 'AbortError' || /timed?\s*out/i.test(rawMsg)) {
    return 'Timeout';
  }
  if (status === 503 || /\b503\b|UNAVAILABLE/i.test(rawMsg)) {
    return '503 UNAVAILABLE';
  }
  if (status === 404 || /\b404\b|NOT_FOUND/i.test(rawMsg)) {
    return '404 Model not found';
  }
  if (status === 429 || /\b429\b|RESOURCE_EXHAUSTED/i.test(rawMsg)) {
    return '429 Rate limited';
  }
  if (status === 403 || /\b403\b|PERMISSION_DENIED/i.test(rawMsg)) {
    return '403 Permission denied';
  }
  const clean = rawMsg
    .replace(/^Error:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (clean || 'Vision request failed').slice(0, 56);
}

function parseFlaggedAiReasonsFromJson(
  rawText: string,
  maxLength: number
): Map<number, string> {
  const flaggedMap = new Map<number, string>();
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return flaggedMap;

  const tryParse = (candidate: string): unknown => {
    try {
      return JSON.parse(candidate);
    } catch {
      return null;
    }
  };

  let parsed = tryParse(cleaned);
  if (!parsed) {
    const startObj = cleaned.indexOf('{');
    const endObj = cleaned.lastIndexOf('}');
    const startArr = cleaned.indexOf('[');
    const endArr = cleaned.lastIndexOf(']');
    if (startObj >= 0 && endObj > startObj) {
      parsed = tryParse(cleaned.slice(startObj, endObj + 1));
    } else if (startArr >= 0 && endArr > startArr) {
      parsed = tryParse(cleaned.slice(startArr, endArr + 1));
    }
  }
  if (!parsed || typeof parsed !== 'object') return flaggedMap;

  const flaggedArr = Array.isArray(parsed)
    ? parsed
    : (parsed as { flagged?: unknown }).flagged;
  if (!Array.isArray(flaggedArr)) return flaggedMap;

  for (const entry of flaggedArr) {
    if (!entry || typeof entry !== 'object') continue;
    const rawIdx = Number((entry as { index?: unknown }).index);
    if (!Number.isInteger(rawIdx) || rawIdx < 0 || rawIdx >= maxLength) continue;
    const rawReason = String((entry as { reason?: unknown }).reason || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
    flaggedMap.set(rawIdx, rawReason || 'AI-generated visual artifacts detected');
  }

  return flaggedMap;
}

let cachedWorkingAiVisionModel: string | null = null;
let visionRateLimitedUntil = 0;

export function resetVisionRateLimitCooldown(): void {
  visionRateLimitedUntil = 0;
}

export function getVisionRateLimitRemainingMs(nowMs = Date.now()): number {
  return Math.max(0, visionRateLimitedUntil - nowMs);
}

export function triggerVisionRateLimitCooldown(
  nowMs = Date.now(),
  cooldownMs = 60_000
): number {
  const until = nowMs + Math.max(1000, cooldownMs);
  visionRateLimitedUntil = Math.max(visionRateLimitedUntil, until);
  return visionRateLimitedUntil;
}

export function isGeminiRateLimitError(err: unknown): boolean {
  const msg = String(
    err instanceof Error ? `${err.name} ${err.message}` : err || ''
  );
  return /\b429\b|RESOURCE_EXHAUSTED|rate[\s_-]*limit|quota[\s_-]*exceeded/i.test(msg);
}

/**
 * Gemini Vision AI-Slop Screener (`gemini-2.5-flash-lite` -> `gemini-2.5-flash` -> `gemini-3.1-flash-lite-preview` + `inlineData`).
 * Sends at most ONE Gemini API request per search inspecting up to 24 compact thumbnails (<= 120KB, 6000ms timeout),
 * with a 60-second cooldown on 429/RESOURCE_EXHAUSTED to preserve RPM quota.
 * Fail-open on any network/timeout/PROHIBITED_CONTENT error so normal searches never drop to 0 results.
 * NEVER includes any item failing minor-safety or abuse guards in `flagged`.
 */
export async function filterAiImagesWithVision<
  T extends ClassifiableVideoItem & {
    title: string;
    url: string;
    displayDomain: string;
    thumbnail?: string;
    imgSrc?: string;
  }
>(
  items: T[],
  query: string,
  options: AiVisionScreenerOptions = {}
): Promise<{
  kept: T[];
  flagged: BlockedAiImageRecord[];
  visionStatus: AiVisionScreenerStatus;
}> {
  if (!Array.isArray(items) || items.length === 0) {
    return {
      kept: [],
      flagged: [],
      visionStatus: { ran: false, imagesInspected: 0, flaggedCount: 0 },
    };
  }

  // Always drop permanent minor-safety / abuse items silently — NEVER expose them in `flagged`
  const safetyCleanItems = items.filter(
    (item) =>
      !isBlockedByPermanentMinorSafetyGuard(item, query) &&
      !isBlockedByPermanentAbuseGuard(item, query) &&
      !isBlockedAnimatedOrBooruNsfw(item, query)
  );
  if (safetyCleanItems.length === 0) {
    return {
      kept: [],
      flagged: [],
      visionStatus: { ran: false, imagesInspected: 0, flaggedCount: 0 },
    };
  }

  // Skip if Hide AI is disabled or the user explicitly asked for AI art/tools
  if (options.hideAiImages === false) {
    return {
      kept: safetyCleanItems,
      flagged: [],
      visionStatus: { ran: false, imagesInspected: 0, flaggedCount: 0 },
    };
  }
  if (EXPLICIT_AI_QUERY_VISION_RE.test(String(query || ''))) {
    return {
      kept: safetyCleanItems,
      flagged: [],
      visionStatus: {
        ran: false,
        imagesInspected: 0,
        flaggedCount: 0,
        error: 'Skipped (AI query)',
      },
    };
  }

  const rawApiKey = String(
    options.apiKey !== undefined ? options.apiKey : process.env.GEMINI_API_KEY || ''
  ).trim();
  const hasValidApiKey =
    Boolean(rawApiKey) &&
    rawApiKey !== 'MY_GEMINI_API_KEY' &&
    rawApiKey !== 'YOUR_API_KEY' &&
    rawApiKey !== 'placeholder';

  if (!hasValidApiKey && !options.generateContentImpl) {
    return {
      kept: safetyCleanItems,
      flagged: [],
      visionStatus: {
        ran: false,
        imagesInspected: 0,
        flaggedCount: 0,
        error: 'GEMINI_API_KEY missing',
      },
    };
  }

  const nowMs =
    typeof options.nowMs === 'number' && Number.isFinite(options.nowMs)
      ? options.nowMs
      : Date.now();
  const cooldownMs =
    typeof options.cooldownMs === 'number' && options.cooldownMs > 0
      ? options.cooldownMs
      : 60_000;

  // Respect 60-second in-memory cooldown after any 429 / RESOURCE_EXHAUSTED response
  if (nowMs < visionRateLimitedUntil) {
    return {
      kept: safetyCleanItems,
      flagged: [],
      visionStatus: {
        ran: false,
        imagesInspected: 0,
        flaggedCount: 0,
        error: 'cooldown (429)',
      },
    };
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 6000;
  const requestedMaxCandidates =
    typeof options.maxCandidates === 'number' && options.maxCandidates > 0
      ? Math.floor(options.maxCandidates)
      : 24;
  // Cap at 24 compact thumbnails in ONE single Gemini request per search to preserve RPM quota
  const maxCandidates = Math.min(24, requestedMaxCandidates);
  const imageFetchTimeoutMs =
    typeof options.imageFetchTimeoutMs === 'number' && options.imageFetchTimeoutMs > 0
      ? options.imageFetchTimeoutMs
      : 2000;
  const maxImageBytes =
    typeof options.maxImageBytes === 'number' && options.maxImageBytes > 0
      ? options.maxImageBytes
      : 120 * 1024;
  const baseModelChain =
    Array.isArray(options.models) && options.models.length > 0
      ? options.models
      : AI_VISION_FALLBACK_MODELS;
  const canUseCachedModel =
    !options.generateContentImpl &&
    (!Array.isArray(options.models) || options.models.length === 0);
  const fetchFn = options.fetchImpl ?? fetch;

  // Prefer compact `item.thumbnail` URL first (falling back to `item.imgSrc` only when thumbnail is missing)
  // so Vision downloads small fast thumbnails instead of stalling on multi-MB originals.
  const candidates = safetyCleanItems.slice(0, maxCandidates).map((item, idx) => {
    const compactThumb = String(item.thumbnail || '').trim();
    const imgFallback = String(item.imgSrc || '').trim();
    return {
      globalIndex: idx,
      item,
      thumbUrl: compactThumb || imgFallback,
    };
  });

  const aiClient = !options.generateContentImpl
    ? new GoogleGenAI({
        apiKey: rawApiKey,
        apiVersion: 'v1beta',
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      })
    : null;

  const fetchImageBytes = async (
    targetUrl: string
  ): Promise<{ mimeType: string; data: string } | null> => {
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return null;
    if (/\.svg(?:$|[?#])/i.test(targetUrl)) return null;

    try {
      const resp = await fetchFn(targetUrl, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/jpeg,image/png,image/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(imageFetchTimeoutMs),
      });
      if (!resp.ok) return null;

      const contentType = String(resp.headers.get('content-type') || 'image/jpeg')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (!contentType.startsWith('image/') || contentType.includes('svg')) {
        return null;
      }

      const contentLength = Number(resp.headers.get('content-length') || 0);
      if (contentLength > maxImageBytes) return null;

      if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const byteChunks: Uint8Array[] = [];
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.byteLength;
              if (totalBytes > maxImageBytes) {
                void reader.cancel().catch(() => {});
                return null;
              }
              byteChunks.push(value);
            }
          }
        } finally {
          reader.releaseLock();
        }
        if (totalBytes === 0) return null;
        const merged = Buffer.concat(
          byteChunks.map((u) => Buffer.from(u.buffer, u.byteOffset, u.byteLength))
        );
        return {
          mimeType: contentType,
          data: merged.toString('base64'),
        };
      }

      const arrayBuf = await resp.arrayBuffer();
      if (!arrayBuf || arrayBuf.byteLength === 0 || arrayBuf.byteLength > maxImageBytes) {
        return null;
      }

      return {
        mimeType: contentType,
        data: Buffer.from(arrayBuf).toString('base64'),
      };
    } catch {
      return null;
    }
  };

  interface ChunkScreenOutcome {
    flagged: Map<number, string>;
    inspected: number;
    modelUsed?: string;
    error?: string;
  }

  const screenChunk = async (
    chunk: typeof candidates
  ): Promise<ChunkScreenOutcome> => {
    const fetchedParts = await Promise.all(
      chunk.map(async (c) => {
        const fetched = await fetchImageBytes(c.thumbUrl);
        if (!fetched) return null;

        return {
          globalIndex: c.globalIndex,
          title: String(c.item.title || '').slice(0, 120),
          domain: String(c.item.displayDomain || '').slice(0, 60),
          mimeType: fetched.mimeType,
          data: fetched.data,
        };
      })
    );

    const validParts = fetchedParts.filter(
      (p): p is NonNullable<typeof p> => p !== null
    );
    if (validParts.length === 0) {
      return { flagged: new Map(), inspected: 0, error: '0 thumbnails fetched' };
    }

    const prompt = [
      'You are an AI-generated image ("AI slop") visual screener.',
      'Inspect each attached thumbnail image labeled with its exact numeric [index].',
      'Flag ONLY images that show clear AI-generation artifacts, such as:',
      '- Synthetic/plastic Midjourney or Flux lighting, hyper-smooth waxy skin, or uncanny stock-AI gloss',
      '- Warped hands, extra/melted fingers, impossible anatomy, or gibberish/garbled AI text',
      '- Generic SDXL/NovelAI anime shading or obvious prompt-farm compositions',
      'Do NOT flag real photographs, genuine human artwork, editorial illustrations, scientific diagrams, or normal screenshots.',
      'Return ONLY strict JSON in this exact format: {"flagged": [{"index": 0, "reason": "Plastic AI skin & garbled background text"}]}',
      'If none of the images are clearly AI-generated, return {"flagged": []}.',
      `Search query: ${JSON.stringify(String(query || '').slice(0, 100))}`,
    ].join('\n');

    const contentParts: Array<
      { text: string } | { inlineData: { mimeType: string; data: string } }
    > = [{ text: prompt }];

    for (const part of validParts) {
      contentParts.push({
        text: `[${part.globalIndex}] domain=${part.domain} title=${part.title}`,
      });
      contentParts.push({
        inlineData: {
          mimeType: part.mimeType,
          data: part.data,
        },
      });
    }

    const responseConfig: Record<string, unknown> = {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          flagged: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                index: { type: Type.INTEGER },
                reason: { type: Type.STRING },
              },
              required: ['index', 'reason'],
            },
          },
        },
        required: ['flagged'],
      },
    };

    const invokeWithTimeout = async (
      modelName: string,
      attemptTimeoutMs: number
    ): Promise<VisionModelResponseLike> => {
      const runCall = async (): Promise<VisionModelResponseLike> => {
        if (options.generateContentImpl) {
          return options.generateContentImpl({
            model: modelName,
            contents: { parts: contentParts },
            config: responseConfig,
          });
        }
        const response = await aiClient!.models.generateContent({
          model: modelName,
          contents: { parts: contentParts },
          config: responseConfig,
        });
        return {
          text: response.text,
          promptFeedback: (response as unknown as VisionModelResponseLike).promptFeedback,
          candidates: (response as unknown as VisionModelResponseLike).candidates,
        };
      };

      let timerId: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<VisionModelResponseLike>((_, reject) => {
        timerId = setTimeout(() => {
          const abortErr = new Error('AI-slop vision screener chunk timed out');
          abortErr.name = 'AbortError';
          reject(abortErr);
        }, Math.max(500, attemptTimeoutMs));
      });

      return Promise.race([runCall(), timeoutPromise]).finally(() => {
        if (timerId !== undefined) clearTimeout(timerId);
      });
    };

    let lastError: string | undefined;
    const activeModelChain =
      canUseCachedModel &&
      cachedWorkingAiVisionModel &&
      baseModelChain.includes(cachedWorkingAiVisionModel)
        ? [
            cachedWorkingAiVisionModel,
            ...baseModelChain.filter((m) => m !== cachedWorkingAiVisionModel),
          ]
        : baseModelChain;

    for (let mIdx = 0; mIdx < activeModelChain.length; mIdx++) {
      const modelName = activeModelChain[mIdx];

      try {
        const response = await invokeWithTimeout(modelName, timeoutMs);

        // Fail-open on PROHIBITED_CONTENT / SAFETY blocks for this aesthetic AI check
        if (isExplicitSafetyRefusalResponse(response)) {
          if (canUseCachedModel) {
            cachedWorkingAiVisionModel = modelName;
          }
          return {
            flagged: new Map(),
            inspected: validParts.length,
            modelUsed: modelName,
          };
        }

        const validIndexSet = new Set(validParts.map((p) => p.globalIndex));
        const parsed = parseFlaggedAiReasonsFromJson(
          String(response?.text || ''),
          safetyCleanItems.length
        );
        const chunkFlagged = new Map<number, string>();
        for (const [idx, reason] of parsed.entries()) {
          if (validIndexSet.has(idx)) {
            chunkFlagged.set(idx, reason);
          }
        }
        if (canUseCachedModel) {
          cachedWorkingAiVisionModel = modelName;
        }
        return {
          flagged: chunkFlagged,
          inspected: validParts.length,
          modelUsed: modelName,
        };
      } catch (err) {
        lastError = formatShortVisionError(err);
        const isRateLimited =
          lastError.includes('429') ||
          /\b429\b|RESOURCE_EXHAUSTED/i.test(String(err));
        if (isRateLimited) {
          // Enter 60-second cooldown immediately without retrying so we never burn RPM quota
          visionRateLimitedUntil = nowMs + cooldownMs;
          return {
            flagged: new Map(),
            inspected: 0,
            error: 'cooldown (429)',
          };
        }
        const canFallback =
          mIdx < activeModelChain.length - 1 && isModelFallbackEligibleError(err);
        if (canFallback) {
          continue;
        }
        // Fail-open on non-fallback error (timeout, network, etc.)
        return {
          flagged: new Map(),
          inspected: 0,
          error: lastError || 'Vision request failed',
        };
      }
    }

    return {
      flagged: new Map(),
      inspected: 0,
      error: lastError || 'Vision request failed',
    };
  };

  // Single Gemini Vision API call for up to 24 compact thumbnails (never multi-chunk parallel bursts)
  const outcome = await screenChunk(candidates);
  const mergedFlagged = outcome.flagged;
  const totalInspected = outcome.inspected;
  const primaryModelUsed = outcome.modelUsed;
  const firstChunkError = outcome.error;

  if (mergedFlagged.size === 0) {
    return {
      kept: safetyCleanItems,
      flagged: [],
      visionStatus: {
        ran: true,
        ...(primaryModelUsed ? { modelUsed: primaryModelUsed } : {}),
        imagesInspected: totalInspected,
        flaggedCount: 0,
        ...(totalInspected === 0 && firstChunkError ? { error: firstChunkError } : {}),
      },
    };
  }

  const kept: T[] = [];
  const flagged: BlockedAiImageRecord[] = [];
  for (let i = 0; i < safetyCleanItems.length; i++) {
    const item = safetyCleanItems[i];
    const reason = mergedFlagged.get(i);
    if (reason !== undefined) {
      flagged.push({
        title: item.title,
        url: item.url,
        thumbnail: item.thumbnail,
        imgSrc: item.imgSrc,
        displayDomain: item.displayDomain,
        reason,
        source: 'vision',
      });
    } else {
      kept.push(item);
    }
  }

  return {
    kept,
    flagged,
    visionStatus: {
      ran: true,
      ...(primaryModelUsed ? { modelUsed: primaryModelUsed } : {}),
      imagesInspected: totalInspected,
      flaggedCount: flagged.length,
    },
  };
}


