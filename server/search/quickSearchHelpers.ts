/**
 * server/search/quickSearchHelpers.ts
 * Pure AI-image filtering, thumbnail/result normalization, relevance scoring,
 * deduplication, and companion/variant query builders extracted from quickSearch.ts.
 */

import {
  extractCleanUrlHostname,
  extractRegistrableDomain,
  isUntrustedMediaOrMalwareResult,
  unwrapSearchRedirectUrl,
  upgradeMediaThumbnailResolution,
} from './searchUtils';
import { extractUrlPathSlugText } from './qaEngine';
import { normalizeSearxngBaseUrl } from './searxngProvider';

// ─── Shared Quick Search Types ───────────────────────────────────────────────

export type QuickSearchTab = 'all' | 'images' | 'videos' | 'news';

export interface QuickSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  /** favicon / thumbnail for card view */
  thumbnail?: string;
  /** full image src (images tab) */
  imgSrc?: string;
  duration?: string;
  publishedDate?: string;
  engine: string;
  engines?: string[];
  enginesMatched?: string[];
  qaScore?: number;
  qaVerified?: boolean;
  consensusCount?: number;
  /** clean display domain, e.g. "bbc.com" */
  displayDomain: string;
}

/** No hardcoded SearXNG instance: configure SEARXNG_URL or pass an override. */
export const DEFAULT_SEARXNG_URL = '';

export const REALISTIC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 PersonTrace/1.0';

// ─── AI Image Farm & Indicator Filtering ─────────────────────────────────────

const EXPLICIT_AI_IMAGE_QUERY_RE =
  /\b(?:ai[\s-]?art|ai[\s-]?generated|midjourney|stable\s*diffusion|dall[\s-]?e|civitai|comfyui|flux|sdxl|lora|prompt)\b/i;

const AI_IMAGE_FARM_DOMAINS: readonly string[] = [
  'civitai.com',
  'pixai.art',
  'seaart.ai',
  'yodayo.com',
  'moescape.ai',
  'tensor.art',
  'lexica.art',
  'prompthero.com',
  'openart.ai',
  'nightcafe.studio',
  'playground.com',
  'playgroundai.com',
  'arthub.ai',
  'krea.ai',
  'leonardo.ai',
  'stockcake.com',
  'craiyon.com',
  'starryai.com',
  'dreamlike.art',
  'mage.space',
  'getimg.ai',
  'perchance.org',
  'caveduck.io',
  'janitorai.com',
  'crushon.ai',
  'pornpen.ai',
  'pornx.ai',
  'promptchan.ai',
  'soulgen.ai',
  'seduced.ai',
  'candy.ai',
  'dreamgf.ai',
  'mylovely.ai',
];

const AI_IMAGE_FARM_DOMAIN_SET = new Set(AI_IMAGE_FARM_DOMAINS);

const AI_IMAGE_UNDRESS_NUDIFY_RE = /\b(?:undress|nudify)\b|undress|nudify/i;

const AI_GENERATED_INDICATOR_RE =
  /\b(?:ai[\s_-]?generated|generated[\s_-]?(?:by|with)[\s_-]?ai|made[\s_-]?with[\s_-]?ai|midjourney|stable[\s_-]?diffusion|sdxl|dall[\s_-]?e|comfyui|ai[\s_-]?(?:image|art|photo|waifu|anime|girl)?[\s_-]?generator|ai[\s_-]?illustration)\b/i;

function hostMatchesAiFarmDomain(rawValue?: string | null): boolean {
  const clean = String(rawValue || '').trim().toLowerCase();
  if (!clean) return false;
  if (AI_IMAGE_UNDRESS_NUDIFY_RE.test(clean)) return true;

  let host = clean;
  if (/^https?:\/\//i.test(clean)) {
    host = extractCleanUrlHostname(clean).toLowerCase();
  } else {
    host = clean.replace(/^www\./, '').split('/')[0].split(':')[0];
  }
  if (!host) return false;
  if (AI_IMAGE_FARM_DOMAIN_SET.has(host)) return true;

  const reg = extractRegistrableDomain(host).toLowerCase();
  if (reg && AI_IMAGE_FARM_DOMAIN_SET.has(reg)) return true;

  for (const domain of AI_IMAGE_FARM_DOMAINS) {
    if (host === domain || host.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}

export function isAiGeneratedImageResult(
  item: {
    url?: string;
    imgSrc?: string;
    thumbnail?: string;
    displayDomain?: string;
    title?: string;
    snippet?: string;
  },
  query: string
): boolean {
  if (EXPLICIT_AI_IMAGE_QUERY_RE.test(String(query || ''))) {
    return false;
  }

  // 1. Known AI-image farms / prompt galleries / AI stock spam domains & undress/nudify hosts
  if (
    hostMatchesAiFarmDomain(item.displayDomain) ||
    hostMatchesAiFarmDomain(item.url) ||
    hostMatchesAiFarmDomain(item.imgSrc) ||
    hostMatchesAiFarmDomain(item.thumbnail)
  ) {
    return true;
  }

  // 2. Explicit AI-generated image indicators in title, snippet, or URL path
  const urlSlug = [item.url, item.imgSrc, item.thumbnail]
    .filter((u): u is string => typeof u === 'string' && u.length > 0)
    .map((u) => extractUrlPathSlugText(u))
    .join(' ');
  const combinedText = `${item.title || ''} ${item.snippet || ''} ${urlSlug} ${item.url || ''} ${item.imgSrc || ''}`;

  if (AI_IMAGE_UNDRESS_NUDIFY_RE.test(combinedText)) {
    return true;
  }

  return AI_GENERATED_INDICATOR_RE.test(combinedText);
}

export function applyHideAiImageQueryExclusions(
  upstreamQuery: string,
  _baseQuery: string,
  _hideAiImages: boolean
): string {
  // Keep upstream image queries clean (no heavy `-operator` exclusion chains that drop
  // DDG/SearXNG pools from ~90 down to ~10); AI filtering happens in-process via domain/tag + Vision.
  return String(upstreamQuery || '').trim();
}

// ─── URL, Thumbnail & Result Normalization ───────────────────────────────────

export function resolveBaseUrl(override?: string): string {
  // Request-supplied overrides get SSRF validation; the operator's env
  // instance is trusted and may be local. '' means "not configured".
  const fromOverride = normalizeSearxngBaseUrl(override);
  if (fromOverride) return fromOverride;
  const envUrl =
    typeof process !== 'undefined' ? process.env.SEARXNG_URL : undefined;
  return normalizeSearxngBaseUrl(envUrl, { allowPrivate: true });
}

export function tabToCategory(tab: QuickSearchTab): string {
  const map: Record<QuickSearchTab, string> = {
    all: 'general',
    images: 'images',
    videos: 'videos',
    news: 'news',
  };
  return map[tab];
}

export function isMissingOrProxyThumbnail(thumb?: string): boolean {
  if (!thumb) return true;
  const trimmed = thumb.trim();
  if (!trimmed) return true;
  if (!/^https?:\/\//i.test(trimmed)) return true;
  if (/\/image_proxy\b/i.test(trimmed)) return true;
  return false;
}

export function deriveVideoThumbnail(url: string, currentThumbnail?: string): string | undefined {
  if (!isMissingOrProxyThumbnail(currentThumbnail)) {
    return currentThumbnail;
  }

  const ytMatch = url.match(/(?:v=|\/embed\/|\/shorts\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  if (ytMatch?.[1]) {
    return `https://i.ytimg.com/vi/${ytMatch[1]}/hqdefault.jpg`;
  }

  const dmMatch =
    url.match(/(?:dailymotion\.com\/video\/|dai\.ly\/)([a-zA-Z0-9]+)/i) ||
    (/(?:dailymotion\.com|dai\.ly)/i.test(url)
      ? url.match(/(?:video\/|dai\.ly\/)([a-zA-Z0-9]+)/)
      : null);
  if (dmMatch?.[1]) {
    return `https://www.dailymotion.com/thumbnail/video/${dmMatch[1]}`;
  }

  return currentThumbnail;
}

export function normalizeResult(raw: Record<string, unknown>): QuickSearchResultItem | null {
  const rawUrl = String(raw.url || raw.link || '');
  const url = unwrapSearchRedirectUrl(rawUrl) || rawUrl;
  const displayDomain =
    extractRegistrableDomain(url) ||
    (() => {
      try {
        return new URL(url).hostname.replace(/^www\./, '');
      } catch {
        return '';
      }
    })();

  // Thumbnail: prefer img_src (images), then thumbnail_src, then thumbnail
  const rawImgSrc =
    typeof raw.img_src === 'string' && raw.img_src ? raw.img_src : undefined;
  const rawThumbnail =
    typeof raw.thumbnail_src === 'string' && raw.thumbnail_src
      ? raw.thumbnail_src
      : typeof raw.thumbnail === 'string' && raw.thumbnail
        ? raw.thumbnail
        : rawImgSrc;
  const imgSrc = upgradeMediaThumbnailResolution(rawImgSrc || rawThumbnail);
  const thumbnail = upgradeMediaThumbnailResolution(deriveVideoThumbnail(url, rawThumbnail), {
    preferPinterest736: true,
  });

  // Preserve full engines list from SearXNG for multi-engine consensus tracking
  const enginesList = Array.isArray(raw.engines)
    ? raw.engines.map((e) => String(e || '').trim()).filter(Boolean)
    : typeof raw.engine === 'string' && raw.engine.trim()
      ? [raw.engine.trim()]
      : ['searxng'];

  const engine = enginesList[0] || 'searxng';

  const snippet =
    typeof raw.content === 'string'
      ? raw.content
      : typeof raw.snippet === 'string'
        ? raw.snippet
        : '';

  if (isUntrustedMediaOrMalwareResult(url, imgSrc, thumbnail)) {
    return null;
  }

  return {
    title: String(raw.title || '').trim() || displayDomain,
    url,
    snippet: snippet.trim(),
    thumbnail,
    imgSrc,
    duration: typeof raw.length === 'string' && raw.length ? raw.length : undefined,
    publishedDate:
      typeof raw.publishedDate === 'string' && raw.publishedDate
        ? raw.publishedDate
        : undefined,
    engine,
    engines: enginesList,
    enginesMatched: enginesList,
    displayDomain,
  };
}

// ─── Image Relevance, Resolution Scoring & Deduplication ─────────────────────

const GENERIC_IMAGE_SLUGS = new Set([
  'image',
  'images',
  'photo',
  'photos',
  'picture',
  'default',
  'thumbnail',
  'thumb',
  'avatar',
  'cover',
  'poster',
  'preview',
  'media',
  'original',
  'index',
]);

const IMAGE_CONCEPT_SYNONYMS: Record<string, string[]> = {
  girl: ['girl', 'girls', 'woman', 'women', 'female', 'lady', 'ladies', 'model', 'brunette', 'blonde', 'she', 'her'],
  girls: ['girl', 'girls', 'woman', 'women', 'female', 'lady', 'ladies', 'model'],
  woman: ['woman', 'women', 'girl', 'girls', 'female', 'lady', 'ladies', 'model'],
  women: ['woman', 'women', 'girl', 'girls', 'female', 'lady', 'ladies', 'model'],
  hair: ['hair', 'hairstyle', 'hairstyles', 'haircut', 'haircuts', 'bob', 'pixie', 'wolfcut', 'bangs', 'shorthair', 'locks', 'tresses', 'pelo', 'cheveux', 'coiffure'],
  short: ['short', 'shorthair', 'bob', 'pixie', 'cropped', 'crop'],
  hot: ['hot', 'sexy', 'attractive', 'beautiful', 'pretty', 'cute', 'gorgeous', 'stunning', 'glamour', 'model', 'aesthetic', 'chic', 'confident'],
  sexy: ['sexy', 'hot', 'attractive', 'beautiful', 'pretty', 'glamour', 'model', 'stunning', 'sensual'],
  cute: ['cute', 'pretty', 'beautiful', 'sweet', 'aesthetic', 'lovely', 'girl', 'woman'],
};

const SHORT_CLOTHING_OR_GRAMMAR_FALSE_POSITIVE_RE =
  /\b(?:denim\s+shorts?|bermuda\s+shorts?|jean\s+shorts?|short\s+bleu\s+en\s+jean|guide\s+to\s+shorts|summer\s+shorts|cargo\s+shorts?|running\s+shorts?|bike\s+shorts?|biker\s+shorts?|athletic\s+shorts?|mens?\s+shorts?|womens?\s+denim\s+shorts?|short\s+poems?|sentences?\s+with\s+short|short\s+in\s+a\s+sentence|short\s+stories\s+for\s+kids)\b/i;

function expandWordSynonyms(word: string): string[] {
  const lower = word.toLowerCase();
  return IMAGE_CONCEPT_SYNONYMS[lower] || [lower];
}

function haystackMatchesConcept(haystack: string, word: string): boolean {
  const syns = expandWordSynonyms(word);
  return syns.some((s) => haystack.includes(s));
}

export function isRelevantImageResult(item: QuickSearchResultItem, baseQuery: string): boolean {
  const qLower = baseQuery.trim().toLowerCase();
  const haystack = `${item.title} ${item.snippet} ${item.url}`.toLowerCase();

  // 1. If the user is searching for "short hair" or "short ... girl/woman/boy/man",
  // block clothing/grammar "shorts" false positives (e.g. "Women Denim Shorts", "Denim Bermuda Short")
  const isHairOrPersonQuery =
    /\b(?:hair|hairstyle|haircut|bob|pixie|girl|girls|woman|women|lady|model|boy|man|guy|person|face|portrait)\b/i.test(
      qLower
    );
  const asksForClothingShorts =
    /\b(?:jeans?|denim|pants?|trousers?|bermuda|cargo|outfits?|clothing|apparel)\b/i.test(
      qLower
    );
  if (
    isHairOrPersonQuery &&
    !asksForClothingShorts &&
    SHORT_CLOTHING_OR_GRAMMAR_FALSE_POSITIVE_RE.test(haystack)
  ) {
    return false;
  }

  const words = qLower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !/^(?:the|and|for|with|in|on|of|to|at|by)$/.test(w));

  if (words.length < 2) return true;

  // 2. SearXNG's `bing images` engine has an upstream bug where multi-word queries
  // only search `words[0]` (e.g. "short" -> Denim Shorts).
  // Require any `bing images` result on a multi-word query to match at least one concept from words[1..N].
  const isBingEngine = item.engine.toLowerCase().includes('bing');
  if (isBingEngine) {
    const nonFirstWords = words.slice(1);
    const matchesSecondaryConcept = nonFirstWords.some((w) =>
      haystackMatchesConcept(haystack, w)
    );
    if (!matchesSecondaryConcept) {
      return false;
    }
  }

  return true;
}

export function scoreImageRelevance(item: QuickSearchResultItem, baseQuery: string): number {
  const qLower = baseQuery.trim().toLowerCase();
  const haystack = `${item.title} ${item.snippet} ${item.url}`.toLowerCase();
  const words = qLower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !/^(?:the|and|for|with|in|on|of|to|at|by)$/.test(w));

  let score = scoreImageResolution(item);

  // Prefer engines that properly execute full multi-word image queries
  const engLower = item.engine.toLowerCase();
  if (engLower.includes('brave')) score += 25;
  else if (engLower.includes('pinterest')) score += 22;

  for (const w of words) {
    if (haystack.includes(w)) {
      score += 12;
    } else if (haystackMatchesConcept(haystack, w)) {
      score += 8;
    }
  }

  return score;
}

function extractCoreImageFilenameSlug(rawUrl?: string): string {
  if (!rawUrl) return '';
  let pathname = rawUrl;
  try {
    pathname = new URL(rawUrl).pathname;
  } catch {
    pathname = rawUrl.split('?')[0].split('#')[0];
  }
  const lastSeg = pathname.split('/').filter(Boolean).pop() || '';
  const withoutExt = lastSeg.replace(/\.(?:jpe?g|png|webp|gif|avif|bmp)$/i, '');
  const strippedRes = withoutExt
    .replace(
      /(?:^|[-_])(?:\d{2,4}x\d{2,4}|\d{2,4}px|736x|236x|150x150|170x|60x60|75x75_rs|thumb|thumbnail|small|medium|large|hqdefault|mqdefault|sddefault|maxresdefault)(?=$|[-_])/gi,
      ''
    )
    .replace(/[-_]\d{3,}$/, '');
  const slug = strippedRes
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length < 10 || GENERIC_IMAGE_SLUGS.has(slug.replace(/-/g, ''))) return '';
  return slug;
}

export function extractImageSlug(url: string, _title: string): string {
  return extractCoreImageFilenameSlug(url);
}

export function scoreImageResolution(item: QuickSearchResultItem): number {
  let score = 0;
  if (item.imgSrc) score += 20;
  const media = `${item.imgSrc || ''} ${item.thumbnail || ''}`.toLowerCase();
  if (/originals|\/736x\/|name=large|name=orig|w=720|=s720|=w720|1200|1080/.test(media)) {
    score += 15;
  }
  if (/\/236x\/|\/150x150\/|name=small|name=thumb|thumb|w=160/.test(media)) {
    score -= 10;
  }
  return score;
}

export function normalizeImageMediaKey(rawUrl?: string): string {
  const clean = (rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    const idParam = parsed.searchParams.get('id') || parsed.searchParams.get('url');
    if (idParam && /\/th$/i.test(parsed.pathname)) {
      return `${parsed.origin}${parsed.pathname}?id=${idParam}`;
    }
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return clean.split('?')[0].split('#')[0];
  }
}

function normalizeImageTitleSlugForDedup(rawTitle?: string): string {
  const cleaned = String(rawTitle || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length >= 15 ? cleaned : '';
}

export function deduplicateResults(
  items: QuickSearchResultItem[],
  isImageTab = false
): QuickSearchResultItem[] {
  const seenUrls = new Set<string>();
  const seenMedia = new Set<string>();

  if (!isImageTab) {
    const deduped: QuickSearchResultItem[] = [];
    for (const item of items) {
      const urlKey = item.url.trim();
      const mediaKey = (item.imgSrc || item.thumbnail || '').trim();
      if (urlKey && seenUrls.has(urlKey)) continue;
      if (mediaKey && seenMedia.has(mediaKey)) continue;
      if (urlKey) seenUrls.add(urlKey);
      if (mediaKey) seenMedia.add(mediaKey);
      deduped.push(item);
    }
    return deduped;
  }

  // For images: deduplicate by BOTH normalizeImageMediaKey (and thumbnail key)
  // AND normalized title slug (when slug length >= 15) so the exact same image
  // doesn't appear twice via two different CDN thumbnails.
  const seenTitleSlugs = new Set<string>();
  const resultList: QuickSearchResultItem[] = [];

  for (const item of items) {
    const rawMedia = (item.imgSrc || item.thumbnail || '').trim();
    const mediaKey = normalizeImageMediaKey(rawMedia);
    const thumbKey = normalizeImageMediaKey(item.thumbnail);
    const titleSlug = normalizeImageTitleSlugForDedup(item.title);
    if (!mediaKey) continue;
    if (
      seenMedia.has(mediaKey) ||
      (thumbKey && seenMedia.has(thumbKey)) ||
      (titleSlug && seenTitleSlugs.has(titleSlug))
    ) {
      continue;
    }

    resultList.push(item);
    seenMedia.add(mediaKey);
    if (thumbKey) seenMedia.add(thumbKey);
    if (titleSlug) seenTitleSlugs.add(titleSlug);
  }

  return resultList;
}

// ─── Companion & Variant Image Query Builders ────────────────────────────────

const SUGGESTIVE_OR_BLOCKED_IMAGE_MODIFIERS_RE =
  /\b(?:hot|sexy|hottie|babe|nsfw|18\+|uncensored|nude|naked|erotic|sensual|busty|curvy|spicy|thicc)\b/i;

const ILLUSTRATED_OR_ANIME_QUERY_RE =
  /\b(?:anime|manga|art|artwork|drawing|illustration|hentai|cartoon|fanart|sketch|pixel|2d|vtuber|waifu|chibi|comic|webtoon|doujin|ecchi|hanime|animated|animation)\b/i;

const REAL_PERSON_QUERY_RE =
  /\b(?:actor|actress|celebrity|singer|musician|politician|athlete|player|president|ceo|director|author|journalist|person|people|man|woman|girl|boy|lady|guy|face|selfie|headshot|model|influencer|idol)\b/i;

/**
 * Upstream image engines (Brave Images & Pinterest in SearXNG) return 0 results when
 * "girl" / "girls" is combined with suggestive adjectives like "hot" or "sexy".
 * This helper produces engine-safe companion queries (e.g. "short hair girl hot" ->
 * ["short hair woman attractive", "short hair girl"]) that return 200+ relevant photos.
 */
export function buildBraveCompatibleCompanionQueries(rawQuery: string): string[] {
  const clean = rawQuery.trim().replace(/\s+/g, ' ');
  if (!clean) return [];

  if (ILLUSTRATED_OR_ANIME_QUERY_RE.test(clean)) {
    const stripped = clean
      .replace(
        /\b(?:hot|sexy|hottie|babe|nsfw|18\+|uncensored|nude|naked|erotic|sensual|busty|curvy|spicy|thicc)\b/gi,
        ''
      )
      .replace(/\s+/g, ' ')
      .trim();
    return stripped && stripped.toLowerCase() !== clean.toLowerCase()
      ? [clean, `${stripped} illustration`]
      : [clean];
  }

  const companions: string[] = [];
  const hasGirl = /\bgirls?\b/i.test(clean);
  const hasSuggestive = SUGGESTIVE_OR_BLOCKED_IMAGE_MODIFIERS_RE.test(clean);

  if (hasGirl && hasSuggestive) {
    // 1. Replace "girl(s)" with "woman" and suggestive token with "attractive"
    const womanAttractive = clean
      .replace(/\bgirls\b/gi, 'women')
      .replace(/\bgirl\b/gi, 'woman')
      .replace(
        /\b(?:hot|sexy|hottie|babe|nsfw|18\+|uncensored|nude|naked|erotic|sensual|busty|curvy|spicy|thicc)\b/gi,
        'attractive'
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (womanAttractive && womanAttractive.toLowerCase() !== clean.toLowerCase()) {
      companions.push(womanAttractive);
    }

    // 2. Keep "girl" but strip the blocked suggestive modifier
    const strippedGirl = clean
      .replace(
        /\b(?:hot|sexy|hottie|babe|nsfw|18\+|uncensored|nude|naked|erotic|sensual|busty|curvy|spicy|thicc)\b/gi,
        ''
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (
      strippedGirl &&
      strippedGirl.toLowerCase() !== clean.toLowerCase() &&
      !companions.some((c) => c.toLowerCase() === strippedGirl.toLowerCase())
    ) {
      companions.push(strippedGirl);
    }
  } else if (hasSuggestive) {
    const stripped = clean
      .replace(
        /\b(?:hot|sexy|hottie|babe|nsfw|18\+|uncensored|nude|naked|erotic|sensual|busty|curvy|spicy|thicc)\b/gi,
        ''
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (
      stripped &&
      stripped.toLowerCase() !== clean.toLowerCase() &&
      !companions.some((c) => c.toLowerCase() === stripped.toLowerCase())
    ) {
      companions.push(stripped);
    }
  }

  return companions;
}

/**
 * Generates a distinct image search query variant for EVERY page (pageno 1, 2, 3, 4...).
 * Because SearXNG's `brave.images` engine (which returns ~200 images per call) only runs
 * when SearXNG receives `pageno=1`, every "Load More Images" page uses a unique query angle
 * executed at SearXNG `pageno=1` to guarantee fresh batches of 150-200 images on every click.
 */
export function buildImageQueryVariant(
  baseQuery: string,
  resolvedCategory: string,
  pageno: number
): string {
  const clean = baseQuery.trim();
  const companions = buildBraveCompatibleCompanionQueries(clean);
  const safeCore = companions[0] || clean;
  const altCore = companions[1] || safeCore;

  if (pageno <= 1) return safeCore;

  const isIllustratedOrAnime =
    resolvedCategory === 'anime' || ILLUSTRATED_OR_ANIME_QUERY_RE.test(clean);
  const isRealPerson = !isIllustratedOrAnime && REAL_PERSON_QUERY_RE.test(clean);

  // NEVER append "portrait" or "photoshoot" when category === 'anime' OR when the query contains
  // animation/illustration/art keywords (anime, manga, art, drawing, illustration, hentai, cartoon, fanart).
  const illustratedAngles = [
    `${safeCore} illustration`,
    `${altCore} artwork`,
    `${safeCore} wallpaper`,
    `${altCore} fanart`,
    `${safeCore} character art`,
    `${altCore} concept art`,
    `${safeCore} digital art`,
    `${altCore} key visual`,
    `${safeCore} hd artwork`,
    `${altCore} official art`,
    `${safeCore} sketch`,
    `${altCore} aesthetic`,
    `${safeCore} scene`,
    `${altCore} poster`,
    `${safeCore} background`,
    `${altCore} 4k wallpaper`,
    `${safeCore} painting`,
    `${altCore} render`,
    `${safeCore} cover art`,
    `${altCore} visual`,
  ];

  const gamingAngles = [
    `${altCore} wallpaper`,
    `${safeCore} screenshot`,
    `${altCore} concept art`,
    `${safeCore} character render`,
    `${altCore} 4k wallpaper`,
    `${safeCore} fanart`,
    `${altCore} promotional art`,
    `${safeCore} key art`,
    `${altCore} hd gallery`,
    `${safeCore} poster`,
    `${altCore} gameplay`,
    `${safeCore} scene`,
    `${altCore} environment`,
    `${safeCore} cover`,
    `${altCore} cinematic`,
    `${safeCore} hd`,
    `${altCore} visual`,
    `${safeCore} background`,
    `${altCore} artwork`,
    `${safeCore} desktop`,
  ];

  // Skip "portrait"/"photoshoot" in general unless the user is clearly searching a real person
  const generalNonPersonAngles = [
    `${safeCore} photography`,
    `${altCore} hd`,
    `${safeCore} wallpaper`,
    `${altCore} close up`,
    `${safeCore} colorful`,
    `${altCore} gallery`,
    `${safeCore} 4k`,
    `${altCore} high resolution`,
    `${safeCore} photos`,
    `${altCore} pictures`,
    `${safeCore} macro`,
    `${altCore} aesthetic`,
    `${safeCore} scenery`,
    `${altCore} background`,
    `${safeCore} scene`,
    `${altCore} collection`,
    `${safeCore} beautiful`,
    `${altCore} view`,
    `${safeCore} shot`,
    `${altCore} illustration`,
    `${safeCore} artwork`,
    `${altCore} poster`,
    `${altCore} concept art`,
    `${safeCore} digital art`,
  ];

  const realPersonAngles = [
    altCore !== safeCore ? altCore : `${safeCore} portrait`,
    `${safeCore} portrait`,
    `${altCore} aesthetic`,
    `${safeCore} photoshoot`,
    `${altCore} style`,
    `${safeCore} photography`,
    `${altCore} look`,
    `${safeCore} closeup`,
    `${altCore} editorial`,
    `${safeCore} gallery`,
    `${altCore} candid`,
    `${safeCore} hd photos`,
    `${altCore} fashion`,
    `${safeCore} magazine`,
    `${altCore} studio`,
    `${safeCore} street style`,
    `${altCore} wallpaper`,
    `${safeCore} event`,
    `${altCore} profile`,
    `${safeCore} high resolution`,
  ];

  const pool = isIllustratedOrAnime
    ? illustratedAngles
    : resolvedCategory === 'gaming'
      ? gamingAngles
      : isRealPerson
        ? realPersonAngles
        : generalNonPersonAngles;

  const angleIndex = (Math.max(2, pageno) - 2) % pool.length;
  return pool[angleIndex];
}
