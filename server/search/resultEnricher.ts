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
  detectSearchIntentHeuristics,
  extractNormalizedHostname,
  getSearchProfile,
  isDirectVideoPageUrl,
  isProfileOnlySocialLink,
  isValidSearchCategory,
  isYoutubeDomainUrl,
  normalizeDomainList,
  ResolvedSearchCategory,
  resolveCustomBoostDomainsForCategory,
  SearchCategory,
  SearchProfile,
  UNFILTERED_PENALIZED_SPORTS_AND_NEWS_DOMAINS,
  urlMatchesDomainList,
} from './intentRouter';

export {
  extractCleanUrlHostname,
  extractRegistrableDomain,
  isUntrustedMediaOrMalwareResult,
  isUntrustedUrl,
  isWikimediaAudioOrTextNoise,
  isWikimediaImageSpam,
  UNTRUSTED_MEDIA_DOMAINS,
  unwrapSearchRedirectUrl,
  upgradeMediaThumbnailResolution,
};

export type ResultEnricherSearchMode =
  | 'video'
  | 'videos'
  | 'web'
  | 'general'
  | 'google_videos'
  | 'google'
  | 'yandex'
  | 'all';

export interface EnrichableSearchResult {
  title?: string;
  url?: string;
  link?: string;
  domain?: string;
  platform?: string;
  snippet?: string;
  content?: string;
  thumbnail?: string;
  imgSrc?: string;
  img_src?: string;
  imageUrl?: string;
  previewImageUrl?: string;
  proxyImageUrl?: string;
  thumbNeedsReplacement?: boolean;
  duration?: string;
  source?: string;
  engine?: string;
  engines?: string[];
  matchedEngines?: string[];
  publishedDate?: string;
  channelOrAuthor?: string;
  isVideo?: boolean;
  normalizedUrl?: string;
  relevanceScore?: number;
  keywordCoverage?: number;
  intentMatched?: boolean;
  domainBoosted?: boolean;
  domainPenalized?: boolean;
  isFresh?: boolean;
  searchRound?: number;
  queryAngle?: string;
  [key: string]: any;
}

export interface RankAndFilterOptions {
  mode?: ResultEnricherSearchMode | string;
  strictMatch?: boolean;
  category?: SearchCategory | ResolvedSearchCategory | string;
  subjectCategory?: string;
  profile?: SearchProfile;
  customBoostDomains?: CustomBoostDomainsMap | string[] | string;
  customBlockedDomains?: string[] | string;
  searchDepth?: 'standard' | 'deep';
  maxResults?: number;
}

export interface ThumbnailEnricherOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export const QUERY_STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'in',
  'to',
  'for',
  'video',
  'videos',
  'clip',
  'clips',
  'watch',
  'watching',
  'on',
  'at',
  'by',
  'with',
  'from',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'and',
  'or',
  'that',
  'this',
  'it',
  'its',
  'into',
  'about',
  'find',
  'looking',
  'trying',
  'searching',
  'show',
  'me',
  'where',
  'when',
  'who',
  'what',
  'which',
]);

export const MAJOR_VIDEO_HOSTS = [
  'youtube.com',
  'youtu.be',
  'vimeo.com',
  'dailymotion.com',
  'dai.ly',
  'tiktok.com',
  'twitch.tv',
  'reddit.com',
  'redd.it',
  'rumble.com',
  'odysee.com',
];

const NOISY_SEPIA_OR_PEERTUBE_URL_PATTERNS = [
  'sepiasearch',
  'peertube',
  'p.eertu.be',
  'peertube.be',
  'eertu.be',
  'tilvids.com',
  'framatube.org',
  'diode.zone',
  'tube.tchncs.de',
  '/videos/watch/',
  '/w/p/',
];

const LOW_SIGNAL_PEERTUBE_OR_AGGREGATOR_PATTERNS = [
  ...NOISY_SEPIA_OR_PEERTUBE_URL_PATTERNS,
  'sepia',
  'piped.video',
  'piped.kavin.rocks',
  'invidious',
  'yewtu.be',
  'bitchute.com',
  'vidlii.com',
  'metacafe.com',
  'veoh.com',
];

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'si',
  'feature',
  'pp',
]);

/**
 * Tokenizes a raw search query: lowercases, strips punctuation, and removes common stop words
 * (`the`, `a`, `an`, `of`, `in`, `to`, `for`, `video`, `clip`, `watch`, etc.).
 */
export function tokenizeSearchQuery(rawQuery: string): string[] {
  const cleaned = String(rawQuery || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim();
  if (!cleaned) return [];

  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => (t.length >= 2 || /^\d+$/.test(t)) && !QUERY_STOP_WORDS.has(t));

  return Array.from(new Set(tokens));
}

/**
 * Extracts a YouTube video ID from `youtube.com/watch?v=`, `youtu.be/`, `/shorts/`, `/embed/`, or `/live/` URLs.
 */
export function extractYouTubeIdFromUrl(rawUrl?: string | null): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = parsed.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');

    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0];
      if (id && /^[A-Za-z0-9_-]{6,15}$/.test(id)) return id;
    }

    if (host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
      const v = parsed.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{6,15}$/.test(v)) return v;

      const segments = parsed.pathname.split('/').filter(Boolean);
      const prefixIdx = segments.findIndex((seg) =>
        ['shorts', 'embed', 'live', 'v'].includes(seg.toLowerCase())
      );
      if (
        prefixIdx !== -1 &&
        segments[prefixIdx + 1] &&
        /^[A-Za-z0-9_-]{6,15}$/.test(segments[prefixIdx + 1])
      ) {
        return segments[prefixIdx + 1];
      }
    }
  } catch {
    // Fall back to regex check
  }

  const regexMatch = trimmed.match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{6,15})/i
  );
  return regexMatch?.[1] || null;
}

/**
 * Extracts a Dailymotion video ID from `dailymotion.com/video/${id}` or `dai.ly/${id}` URLs.
 */
export function extractDailymotionIdFromUrl(rawUrl?: string | null): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;

  const match = trimmed.match(
    /(?:dailymotion\.com\/(?:embed\/)?video\/|dai\.ly\/)([a-zA-Z0-9]+)/i
  );
  if (!match?.[1]) return null;
  // Strip any trailing `_slug` title suffix often appended to Dailymotion video IDs
  return match[1].split('_')[0] || null;
}

/**
 * Strictly checks whether a URL or hostname belongs to YouTube
 * (`hostname === 'youtube.com' || hostname.endsWith('.youtube.com') || hostname === 'youtu.be'`).
 * Never matches "tube" substrings and never defaults unknown hosts to YouTube.
 */
export function isStrictYouTubeUrl(urlOrDomain?: string | null): boolean {
  const hostname = extractCleanUrlHostname(urlOrDomain);
  if (!hostname) return false;
  return (
    hostname === 'youtube.com' ||
    hostname.endsWith('.youtube.com') ||
    hostname === 'youtu.be'
  );
}

/**
 * Normalizes a result URL for deduplication, unwrapping search redirect URLs and merging
 * YouTube `watch?v=`, `youtu.be/`, and `/shorts/` IDs into a single canonical key (`youtube.com/watch?v=${videoId}`).
 */
export function normalizeUrlForEnricher(rawUrl: string): string {
  const trimmed = unwrapSearchRedirectUrl(rawUrl);
  if (!trimmed) return '';

  const ytId = extractYouTubeIdFromUrl(trimmed);
  if (ytId) {
    return `youtube.com/watch?v=${ytId}`;
  }

  const dmId = extractDailymotionIdFromUrl(trimmed);
  if (dmId) {
    return `dailymotion.com/video/${dmId}`;
  }

  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    parsed.hash = '';
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    const host =
      extractRegistrableDomain(parsed.hostname) ||
      parsed.hostname.toLowerCase().replace(/^(www\d*|m|mobile|go)\./, '');
    const path = parsed.pathname.replace(/\/+$/, '') || '/';
    const search = parsed.searchParams.toString();
    return `${host}${path}${search ? `?${search}` : ''}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

/**
 * Normalizes a result title for mirror-domain deduplication so identical videos hosted across
 * mirror domains (e.g. `p.eertu.be` vs `peertube.be` or tube mirror sites) never appear twice.
 */
export function normalizeTitleForDedup(rawTitle?: string | null): string {
  const raw = String(rawTitle || '').toLowerCase().trim();
  if (!raw) return '';

  // Strip common trailing platform/site suffixes like " - YouTube", " | Pornhub", " — PeerTube"
  const withoutPlatformSuffix = raw.replace(
    /\s+(?:[-|—–•·]\s*)(?:youtube|peertube|sepiasearch|vimeo|dailymotion|tiktok|twitch|reddit|pornhub|xvideos|xhamster|spankbang|eporner|xnxx|redtube|youporn|iafd|freeones|boobpedia|babepedia|brazzers|vixen|x\s*\/\s*twitter|twitter|instagram)\s*$/i,
    ''
  );

  return withoutPlatformSuffix
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detects generic placeholder, silhouette, login-wall, blank/default avatar, or tiny favicon/icon images
 * (e.g., `abs.twimg.com` / "see what's happening" login banners, default profile silhouettes,
 * paths containing `default`, `blank`, `placeholder`, `silhouette`, `no-avatar`, `nopicture`, `missing`, or `anonymous`,
 * or 16x16/32x32/64x64 favicons) so cards fall back cleanly to the dark studio fallback card.
 */
export function isGenericPlaceholderOrLoginWallThumbnail(
  rawImgUrl?: string | null,
  metaAltOrContext?: string | null
): boolean {
  const trimmed = String(rawImgUrl || '').trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  const contextLower = String(metaAltOrContext || '').toLowerCase();

  // Preserve valid YouTube video frame thumbnails (`hqdefault.jpg`, `maxresdefault.jpg`, `sddefault.jpg`, `mqdefault.jpg`)
  const isYoutubeVideoThumb =
    /(?:ytimg\.com|img\.youtube\.com)\/vi(?:_webp)?\/[^/]+\/(?:maxres|hq|sd|mq)default\.(?:jpg|webp|png)/i.test(
      lower
    );

  // 1. Known Twitter/X, Instagram, Reddit, Facebook login-wall or site-wide placeholder assets
  if (
    lower.includes('abs.twimg.com/') ||
    lower.includes('default_profile_images') ||
    lower.includes('static.cdninstagram.com/rsrc.php') ||
    lower.includes('instagram.com/static/images/ico/') ||
    lower.includes('fbcdn.net/rsrc.php') ||
    lower.includes('redditstatic.com/new-icon') ||
    lower.includes('redditstatic.com/shreddit/') ||
    lower.includes('redditstatic.com/icon')
  ) {
    return true;
  }

  // 2. Login-wall banners ("See what's happening", authwall, sign-in banners)
  if (
    /see[_-]?what'?s?[_-]?happening|login[_-]?(?:wall|banner|card|promo)|authwall|sign[_-]?in[_-]?(?:banner|card)/i.test(
      `${lower} ${contextLower}`
    )
  ) {
    return true;
  }

  // Extract pathname + query string separately from hostname so CDN hosts like `avatars.mds.yandex.net` are not falsely flagged
  let pathAndQueryLower = lower;
  try {
    const parsedImg = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    pathAndQueryLower = `${parsedImg.pathname}${parsedImg.search}`.toLowerCase();
  } catch {
    pathAndQueryLower = lower.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i, '');
  }

  // 3. Default / blank avatar silhouettes and missing image placeholders:
  // Reject URLs containing avatar / noimg / nopic / no_photo / default_avatar / blank / placeholder / silhouette / missing / anonymous
  if (
    !isYoutubeVideoThumb &&
    (/(?:default|blank|placeholder|silhouette|no[-_]?avatar|default[-_]?avatar|avatar[-_]?default|blank[-_]?avatar|generic[-_]?avatar|user[-_]?avatar|profile[-_]?avatar|empty[-_]?avatar|missing[-_]?avatar|no[-_]?img|no[-_]?pic|no[-_]?picture|no[-_]?photo|no[-_]?image|no[-_]?thumb|no[-_]?poster|missing|anonymous|generic[-_]?profile|image[-_]?not[-_]?found|spacer|pixel|1x1|transparent)/i.test(
      pathAndQueryLower
    ) ||
      /(?:^|[/_.-])avatars?(?:[/_.-](?:default|blank|empty|none|null|missing|placeholder|male|female|user|member|person|model|performer|silhouette|icon|thumb|sm|md|lg|\d{1,3}))?(?:\.(?:png|jpe?g|gif|svg|webp|avif)|\/|$)/i.test(
        pathAndQueryLower
      ) ||
      /[?&]d=(?:mp|mm|blank|mystery|mysteryman|identicon|retro|robohash|wavatar)\b/i.test(
        pathAndQueryLower
      ))
  ) {
    return true;
  }

  // 4. Site-wide logos, banners, sprites, favicons, and touch icons masquerading as og:image
  // Reject obvious site-wide logo/banner filenames in og:image (paths containing logo, banner, sprite, favicon, apple-touch-icon)
  if (
    !isYoutubeVideoThumb &&
    (/(?:^|[/_.-])(favicon|apple-touch-icon|android-chrome-\d+x\d+|mstile-\d+x\d+|safari-pinned-tab|site-icon)(?:[/_.-]|$)/i.test(
      lower
    ) ||
      /(?:\/|^|[/_.-])(?:logo|site[-_]?logo|header[-_]?logo|brand[-_]?logo|nav[-_]?logo|banner|site[-_]?banner|header[-_]?banner|top[-_]?banner|promo[-_]?banner|sprite|sprites|spritesheet)(?:[/_0-9.-]|\.(?:png|jpg|jpeg|gif|svg|webp|avif)|$)/i.test(
        lower
      ) ||
      /\.(?:ico|cur|svg)(?:[?#]|$)/i.test(lower) ||
      /[?&](?:w|width|h|height|s|sz|size)=(?:16|20|24|32|40|48|50|60|64)\b/i.test(lower) ||
      /(?:^|[/_.-])(?:16x16|24x24|32x32|48x48|64x64)(?:[/_.-]|$)/i.test(lower))
  ) {
    return true;
  }

  return false;
}

/**
 * Checks whether a thumbnail URL is a valid absolute HTTP(S) image URL (not empty, relative, broken,
 * or a known placeholder/login-wall/favicon image).
 */
export function isValidAbsoluteThumbnailUrl(rawThumb?: string | null): boolean {
  const trimmed = String(rawThumb || '').trim();
  if (!trimmed) return false;
  if (!/^https?:\/\//i.test(trimmed)) return false;
  if (isGenericPlaceholderOrLoginWallThumbnail(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return Boolean(parsed.hostname && parsed.hostname.includes('.'));
  } catch {
    return false;
  }
}

/**
 * Checks whether a string is a valid non-empty `data:image/` base64 thumbnail
 * (excluding tiny 1x1 transparent spacer pixels).
 */
export function isValidDataImageThumbnailUrl(rawThumb?: string | null): boolean {
  const trimmed = String(rawThumb || '').trim();
  if (!trimmed.toLowerCase().startsWith('data:image/')) return false;
  const match = trimmed.match(
    /^data:image\/(?:jpeg|jpg|png|webp|gif|avif);base64,([A-Za-z0-9+/=\s]+)$/i
  );
  if (!match?.[1]) return false;
  const cleanBase64 = match[1].replace(/\s+/g, '');
  // Reject 1x1 spacer pixels (< ~100 bytes)
  return cleanBase64.length >= 140;
}

/**
 * Detects tiny or blurry low-res thumbnails that should be upgraded via the target page's
 * `<meta property="og:image">` or `<meta name="twitter:image">`:
 * - Base64 `data:image/` strings under 12 KB
 * - Tiny `encrypted-tbn` / `gstatic.com/images?q=tbn:` SERP thumbnails
 * - Small thumbnail URLs (explicit dimensions < 240px, YouTube `default.jpg`, Yandex `&n=13`, etc.)
 */
export function isTinyOrBlurryLowResThumbnail(rawThumb?: string | null): boolean {
  const trimmed = String(rawThumb || '').trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  // 1. Base64 data:image/ strings under 12 KB (12 * 1024 = 12288 bytes)
  if (lower.startsWith('data:image/')) {
    const commaIdx = trimmed.indexOf(',');
    if (commaIdx === -1) return true;
    const base64Payload = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
    const padding = base64Payload.endsWith('==') ? 2 : base64Payload.endsWith('=') ? 1 : 0;
    const estimatedBytes = Math.max(0, Math.floor((base64Payload.length * 3) / 4) - padding);
    return estimatedBytes < 12 * 1024;
  }

  // 2. Tiny encrypted-tbn / Google gstatic SERP thumbnails
  if (
    lower.includes('encrypted-tbn') ||
    lower.includes('gstatic.com/images?q=tbn:') ||
    lower.includes('googleusercontent.com/proxy/')
  ) {
    return true;
  }

  // 3. YouTube tiny 120x90 default frame thumbnails (`/default.jpg`, `/1.jpg`, `/2.jpg`, `/3.jpg`)
  if (
    /(?:ytimg\.com|img\.youtube\.com)\/vi(?:_webp)?\/[^/]+\/(?:default|[123])\.(?:jpg|webp|png)(?:[?#]|$)/i.test(
      lower
    )
  ) {
    return true;
  }

  // 4. Explicit small width/height query parameters (< 240px) or Yandex micro-thumb `&n=13`
  if (
    /[?&](?:w|width|h|height|s|sz|size)=(?:\d{1,2}|1\d\d|2[0-3]\d)\b/i.test(lower) ||
    /[?&](?:size|thumb)=(?:small|tiny|micro|xs|s)\b/i.test(lower) ||
    (lower.includes('avatars.mds.yandex.net/i?') && /[?&]n=13\b/i.test(lower))
  ) {
    return true;
  }

  // 5. Small dimensions embedded in URL path (e.g. /120x90/, /160x90/, /100x100/, /150px-)
  if (
    /(?:^|[/_.-])(?:72x72|80x80|90x90|96x96|100x100|120x68|120x90|120x120|128x72|128x128|144x144|150x150|160x90|160x120|180x101|180x120|200x112|200x150|200x200)(?:[/_.-]|$)/i.test(
      lower
    ) ||
    /\/(?:\d{2}|1\d\d|2[0-3]\d)px-[^/]+$/i.test(lower)
  ) {
    return true;
  }

  return false;
}

/**
 * Resolves a clean platform display label using exact normalized hostname matching
 * (`new URL(result.url).hostname.replace(/^www\./, '')`):
 * - YouTube is ONLY assigned when `hostname === 'youtube.com' || hostname.endsWith('.youtube.com') || hostname === 'youtu.be'`.
 * - Never defaults unknown sites to YouTube, never matches `"tube"` substrings, and never returns `"go"` or raw tracking/engine prefixes.
 * - Any other site falls back to its real `displayDomain` (e.g., `themoviedb.org`, `eporner.com`, `spankbang.com`).
 */
export function resolveExactPlatformNameFromHost(
  urlOrDomain?: string | null,
  rawPlatform?: string | null
): string {
  const unwrapped = unwrapSearchRedirectUrl(urlOrDomain);
  const hostname = extractCleanUrlHostname(unwrapped);
  const displayDomain = extractRegistrableDomain(unwrapped);
  const host = displayDomain || hostname;
  const matches = (target: string) =>
    hostname === target ||
    hostname.endsWith(`.${target}`) ||
    displayDomain === target ||
    displayDomain.endsWith(`.${target}`);

  if (
    hostname === 'youtube.com' ||
    hostname.endsWith('.youtube.com') ||
    hostname === 'youtu.be'
  ) {
    return 'YouTube';
  }
  if (matches('x.com') || matches('twitter.com')) return 'X / Twitter';
  if (matches('tiktok.com')) return 'TikTok';
  if (matches('instagram.com')) return 'Instagram';
  if (matches('reddit.com') || matches('redd.it')) return 'Reddit';
  if (matches('vimeo.com')) return 'Vimeo';
  if (matches('twitch.tv')) return 'Twitch';
  if (matches('kick.com')) return 'Kick';
  if (matches('dailymotion.com') || matches('dai.ly')) return 'Dailymotion';
  if (matches('bilibili.com')) return 'Bilibili';
  if (matches('nicovideo.jp')) return 'Niconico';
  if (matches('rumble.com')) return 'Rumble';
  if (matches('odysee.com')) return 'Odysee';
  if (matches('soundcloud.com')) return 'SoundCloud';
  if (matches('spotify.com')) return 'Spotify';
  if (matches('bandcamp.com')) return 'Bandcamp';
  if (matches('genius.com')) return 'Genius';
  if (matches('myanimelist.net')) return 'MyAnimeList';
  if (matches('anilist.co')) return 'AniList';
  if (matches('crunchyroll.com')) return 'Crunchyroll';
  if (matches('sakugabooru.com')) return 'Sakugabooru';
  if (matches('letterboxd.com')) return 'Letterboxd';
  if (matches('rottentomatoes.com')) return 'Rotten Tomatoes';
  if (matches('themoviedb.org')) return 'themoviedb.org';
  if (matches('archive.org')) return 'Internet Archive';
  if (matches('pornhub.com')) return 'Pornhub';
  if (matches('xvideos.com')) return 'XVideos';
  if (matches('xhamster.com')) return 'xHamster';
  if (matches('spankbang.com')) return 'SpankBang';
  if (matches('eporner.com')) return 'Eporner';
  if (matches('xnxx.com')) return 'XNXX';
  if (matches('redtube.com')) return 'RedTube';
  if (matches('youporn.com')) return 'YouPorn';
  if (matches('tube8.com')) return 'Tube8';
  if (matches('beeg.com')) return 'Beeg';
  if (matches('tnaflix.com')) return 'TNAFlix';
  if (matches('daftsex.com')) return 'DaftSex';
  if (matches('motherless.com')) return 'Motherless';
  if (matches('hqporner.com')) return 'HQPorner';
  if (matches('sxyprn.com')) return 'SxyPrn';
  if (matches('iafd.com')) return 'IAFD';
  if (matches('freeones.com')) return 'FreeOnes';
  if (matches('boobpedia.com')) return 'Boobpedia';
  if (matches('babepedia.com')) return 'Babepedia';
  if (matches('indexxx.com')) return 'Indexxx';
  if (matches('thenude.com')) return 'TheNude';
  if (matches('data18.com')) return 'Data18';
  if (matches('brazzers.com')) return 'Brazzers';
  if (matches('vixen.com')) return 'Vixen';
  if (matches('blacked.com')) return 'Blacked';
  if (matches('tushy.com')) return 'Tushy';
  if (matches('deeper.com')) return 'Deeper';
  if (matches('adulttime.com')) return 'Adult Time';
  if (matches('naughtyamerica.com')) return 'Naughty America';
  if (matches('realitykings.com')) return 'Reality Kings';
  if (matches('bangbros.com')) return 'BangBros';
  if (matches('teamskeet.com')) return 'TeamSkeet';
  if (matches('mofos.com')) return 'Mofos';
  if (matches('evilangel.com')) return 'Evil Angel';
  if (matches('kink.com')) return 'Kink';
  if (matches('manyvids.com')) return 'ManyVids';
  if (matches('onlyfans.com')) return 'OnlyFans';
  if (matches('fansly.com')) return 'Fansly';
  if (matches('chaturbate.com')) return 'Chaturbate';
  if (matches('stripchat.com')) return 'Stripchat';
  if (matches('javhd.com')) return 'JAVHD';
  if (matches('javlibrary.com')) return 'JAVLibrary';
  if (matches('javdb.com')) return 'JavDB';
  if (matches('r18.com')) return 'R18';
  if (matches('dmm.co.jp')) return 'DMM';
  if (matches('netflix.com')) return 'Netflix';
  if (matches('roblox.com')) return 'Roblox';

  // For any other site, always prefer its real registrable displayDomain over rawPlatform
  // so non-YouTube sites can never inherit 'YouTube', 'go', or search-engine source labels.
  if (host) {
    return host;
  }

  const cleanRaw = String(rawPlatform || '').trim();
  const isInvalidOrMislabeledRaw =
    /^(?:youtube|x\s*\/\s*twitter|twitter|go|www\d*|m|mobile|amp|http|https|com|org|net|cdn|static|web|google(?:\s*(?:cse|videos?|web))?|bing(?:\.com|\s*videos?)?|brave(?:\.videos|\s*videos?)?|searxng|duckduckgo|ddg|yandex(?:\s*web)?|serper(?:\.dev)?|serpapi|sepiasearch|peertube)$/i.test(
      cleanRaw
    );
  if (cleanRaw && !isInvalidOrMislabeledRaw) {
    if (cleanRaw.includes('.') && !cleanRaw.includes(' ')) {
      return extractRegistrableDomain(cleanRaw) || 'Web';
    }
    return cleanRaw;
  }
  return 'Web';
}

/**
 * Instant Pattern Derivation (0ms):
 * Derives `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` for YouTube URLs
 * and `https://www.dailymotion.com/thumbnail/video/${id}` for Dailymotion URLs.
 */
export function deriveInstantVideoThumbnail(pageUrl?: string | null): string | undefined {
  const trimmed = String(pageUrl || '').trim();
  if (!trimmed) return undefined;

  const ytId = extractYouTubeIdFromUrl(trimmed);
  if (ytId) {
    return `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
  }

  const dmId = extractDailymotionIdFromUrl(trimmed);
  if (dmId) {
    return `https://www.dailymotion.com/thumbnail/video/${dmId}`;
  }

  return undefined;
}

function isSepiaOrPeerTubeEngineName(rawEngine?: string | null): boolean {
  const lower = String(rawEngine || '').toLowerCase().trim();
  return lower.includes('sepiasearch') || lower.includes('sepia') || lower.includes('peertube');
}

function collectRawResultEngines(item: EnrichableSearchResult): string[] {
  const set = new Set<string>();
  const addEngine = (val?: unknown) => {
    const clean = String(val || '').trim();
    if (!clean) return;
    for (const part of clean.split(',')) {
      const trimmed = part.trim();
      if (trimmed) set.add(trimmed);
    }
  };

  if (Array.isArray(item.engines)) {
    for (const e of item.engines) addEngine(e);
  }
  if (Array.isArray(item.matchedEngines)) {
    for (const e of item.matchedEngines) addEngine(e);
  }
  if (set.size === 0) {
    if (typeof item.source === 'string' && item.source.includes(',')) {
      addEngine(item.source);
    } else if (typeof item.engine === 'string' && item.engine.trim()) {
      addEngine(item.engine);
    } else if (typeof item.source === 'string' && item.source.trim()) {
      addEngine(item.source);
    }
  }
  return Array.from(set);
}

function collectResultEngines(item: EnrichableSearchResult): string[] {
  return collectRawResultEngines(item).filter((eng) => !isSepiaOrPeerTubeEngineName(eng));
}

function isMajorVideoHost(urlOrDomain: string): boolean {
  const host = extractNormalizedHostname(urlOrDomain);
  if (!host) return false;
  return MAJOR_VIDEO_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/**
 * Checks whether a result is a noisy `sepiasearch` or PeerTube mirror result
 * (e.g. `p.eertu.be`, `peertube.be`, `/videos/watch/<uuid>`, `/w/p/`, or sourced exclusively from `sepiasearch`).
 */
export function isNoisySepiaOrPeerTubeResult(
  item: EnrichableSearchResult,
  url: string
): boolean {
  if (isMajorVideoHost(url)) return false;
  const lowerUrl = String(url || '').toLowerCase();
  const host = extractNormalizedHostname(url);

  if (
    host === 'p.eertu.be' ||
    host === 'peertube.be' ||
    host === 'eertu.be' ||
    host.endsWith('.eertu.be') ||
    host.endsWith('.peertube.be') ||
    host.includes('peertube') ||
    host.includes('sepiasearch') ||
    NOISY_SEPIA_OR_PEERTUBE_URL_PATTERNS.some((pattern) => lowerUrl.includes(pattern)) ||
    /\/videos\/watch\/[0-9a-f-]{8,}/i.test(lowerUrl)
  ) {
    return true;
  }

  const rawEngines = collectRawResultEngines(item);
  if (
    rawEngines.length > 0 &&
    rawEngines.every((eng) => isSepiaOrPeerTubeEngineName(eng))
  ) {
    return true;
  }

  return false;
}

function isLowSignalPeerTubeOrAggregatorSpam(item: EnrichableSearchResult, url: string): boolean {
  if (isMajorVideoHost(url)) return false;
  if (isNoisySepiaOrPeerTubeResult(item, url)) return true;
  const enginesStr = collectRawResultEngines(item).join(' ').toLowerCase();
  const sourceStr = String(item.source || '').toLowerCase();
  const combined = `${url.toLowerCase()} ${enginesStr} ${sourceStr}`;
  return LOW_SIGNAL_PEERTUBE_OR_AGGREGATOR_PATTERNS.some((pattern) =>
    combined.includes(pattern)
  );
}

function tokenMatchesText(token: string, rawText: string, wordSet: Set<string>): boolean {
  if (wordSet.has(token)) return true;
  // For longer tokens (>= 5 chars), also allow compound/substring match
  if (token.length >= 5 && rawText.includes(token)) return true;
  // Handle simple plural/singular inflection for tokens >= 4 chars
  if (token.length >= 4) {
    const singular = token.endsWith('s') ? token.slice(0, -1) : '';
    const plural = !token.endsWith('s') ? `${token}s` : '';
    if (singular && (wordSet.has(singular) || (singular.length >= 5 && rawText.includes(singular)))) {
      return true;
    }
    if (plural && (wordSet.has(plural) || (plural.length >= 5 && rawText.includes(plural)))) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a URL has an explicit individual video page URL pattern
 * (`/video`, `/watch`, `/view_video`, `/v/`, `/shorts/`, `/embed/`, or a video ID parameter).
 */
export function hasExplicitVideoPageUrlPattern(rawUrl?: string | null): boolean {
  const unwrapped = unwrapSearchRedirectUrl(rawUrl);
  if (!unwrapped) return false;
  if (extractYouTubeIdFromUrl(unwrapped) || extractDailymotionIdFromUrl(unwrapped)) {
    return true;
  }

  try {
    const parsed = new URL(unwrapped.startsWith('http') ? unwrapped : `https://${unwrapped}`);
    const pathLower = parsed.pathname.toLowerCase();
    const searchLower = parsed.search.toLowerCase();

    // Exclude bare directory paths like `/pornstar/name`, `/models/name`, `/tags/name`, `/categories/name`, `/s/query`
    if (
      /^\/(?:pornstars?|models?|actors?|actresses|performers?|categories|category|tags?|channels?|studios?|profiles?|directory|search|s)(?:\/[^/]+\/?)?$/i.test(
        pathLower
      ) &&
      !searchLower.includes('viewkey=') &&
      !searchLower.includes('v=')
    ) {
      return false;
    }

    if (
      pathLower.includes('/view_video') ||
      pathLower.includes('/watch') ||
      pathLower.includes('/shorts/') ||
      pathLower.includes('/v/') ||
      pathLower.includes('/embed/') ||
      /\/video(?:s|[._-][a-z0-9]+)?\/[^/]+/i.test(pathLower) ||
      /\/[a-z0-9]{4,14}\/video\//i.test(pathLower) ||
      /[?&](?:viewkey|v|video_id|clip_id)=[a-z0-9_-]{3,}/i.test(searchLower)
    ) {
      return true;
    }
  } catch {
    // ignore URL parse failure
  }

  return /\/(?:watch|view_video|video|v|shorts)\b/i.test(unwrapped);
}

/**
 * Detects generic category, hub, tag, or performer directory pages:
 * - Titles matching `"porn videos - free"`, `"sex movies"`, `"pornstar page"`, etc.
 * - Bare `/pornstar/`, `/models/`, `/tags/`, `/categories/`, `/channels/` directory URLs without a specific video slug/ID.
 */
export function isGenericDirectoryOrCategoryPage(
  rawUrl?: string | null,
  rawTitle?: string | null
): boolean {
  const unwrapped = unwrapSearchRedirectUrl(rawUrl);
  const titleLower = String(rawTitle || '').toLowerCase().trim();

  // Generic directory / hub title patterns
  const hasDirectoryTitlePattern =
    /porn\s+videos?\s*[-|—–:]\s*free\b/i.test(titleLower) ||
    /\bfree\s+porn\s+videos?\b/i.test(titleLower) ||
    /\bsex\s+movies\b/i.test(titleLower) ||
    /\bpornstar\s+page\b/i.test(titleLower) ||
    /\bpornstar\s+videos?\b/i.test(titleLower) ||
    /\bpornstar\s+profile\b/i.test(titleLower) ||
    /\bmodel\s+page\b/i.test(titleLower) ||
    /\bperformer\s+profile\b/i.test(titleLower);

  try {
    const parsed = new URL(unwrapped.startsWith('http') ? unwrapped : `https://${unwrapped}`);
    const pathLower = parsed.pathname.toLowerCase().replace(/\/+$/, '');
    const searchLower = parsed.search.toLowerCase();

    // Bare directory URL paths without a specific video slug/ID
    const isBareDirectoryUrl =
      /^\/(?:pornstars?|models?|actors?|actresses|performers?|girls?|stars?|categories|category|tags?|channels?|studios?|profiles?|directory|search|s)(?:\/[a-z0-9_+%.~-]+)?$/i.test(
        pathLower
      ) ||
      /^\/[a-z0-9_-]{1,10}\/(?:pornstars?|models?|categories|category|tags?|search)(?:\/[a-z0-9_+%.~-]+)?$/i.test(
        pathLower
      ) ||
      ((pathLower === '/videos' || pathLower === '/porn' || pathLower === '/movies') &&
        !searchLower.includes('viewkey=') &&
        !searchLower.includes('v='));

    if (isBareDirectoryUrl && !hasExplicitVideoPageUrlPattern(unwrapped)) {
      return true;
    }
  } catch {
    // ignore URL parse errors
  }

  if (hasDirectoryTitlePattern && !hasExplicitVideoPageUrlPattern(unwrapped)) {
    return true;
  }

  return hasDirectoryTitlePattern;
}

/**
 * Checks whether a search result is an actual individual video page
 * (has a real video thumbnail, duration, or explicit video URL pattern like `/video`, `/watch`, `/view_video`, `/v/`, `/shorts/`,
 * and is not a bare generic directory/category/hub page).
 */
export function isIndividualVideoPageResult(
  rawUrl: string,
  item: EnrichableSearchResult
): boolean {
  const unwrapped = unwrapSearchRedirectUrl(rawUrl);
  const hasDuration = Boolean(item.duration && String(item.duration).trim());
  const hasExplicitVideoUrl =
    hasExplicitVideoPageUrlPattern(unwrapped) || isDirectVideoPageUrl(unwrapped, item);
  const hasRealThumb = Boolean(
    isValidAbsoluteThumbnailUrl(
      item.thumbnail || item.img_src || item.imageUrl || item.previewImageUrl
    ) || deriveInstantVideoThumbnail(unwrapped)
  );
  const isDirectory = isGenericDirectoryOrCategoryPage(unwrapped, item.title);

  if (isDirectory && !hasDuration && !hasExplicitVideoPageUrlPattern(unwrapped)) {
    return false;
  }

  return hasExplicitVideoUrl || hasDuration || (hasRealThumb && Boolean(item.isVideo));
}

/**
 * Relevance Scorer & Junk Filter:
 * - Tokenizes `rawQuery` (lowercased, common stop words removed).
 * - Drops noisy `sepiasearch` / PeerTube mirror results by default.
 * - Deduplicates results by normalized URL AND normalized title so identical videos on mirror domains never appear twice.
 * - Strict Relevance keyword coverage gate:
 *   - For 2-word queries (e.g. a person or character name), requires BOTH words (`coverage === 1.0`) in `title + snippet + url`
 *     so single-word partial matches like "Tweedle Dee" or "DEE VEE DEE" are strictly filtered out.
 *   - For 3+ word queries, requires `>= 0.65` coverage (or `>= 0.40` if `strictMatch === false`).
 * - In `'unfiltered'` mode, demotes unrelated sports/mainstream-news domains (`espn.com`, `nfl.com`, `nba.com`, `utsports.com`,
 *   `ncaa.com`, `cbssports.com`, `britannica.com`) by `-40` points, and only awards `intentMatched: true` when a result
 *   actually matches the active category's boosted intent (never marking `youtube.com`, `instagram.com`, or `x.com` as Matched Intent in `'unfiltered'`).
 */
export function rankAndFilterResults<T extends EnrichableSearchResult>(
  results: T[],
  rawQuery: string,
  mode: ResultEnricherSearchMode | string | RankAndFilterOptions = 'video',
  options?: RankAndFilterOptions | boolean
): T[] {
  if (!Array.isArray(results) || results.length === 0) {
    return [];
  }

  let modeStr = 'video';
  let strictMatch = true;
  let requestedCategory: SearchCategory | string | undefined;
  let subjectCategoryHint: string | undefined;
  let customProfile: SearchProfile | undefined;
  let customBoostInput: CustomBoostDomainsMap | string[] | string | undefined;
  let customBlockedInput: string[] | string | undefined;
  let searchDepthOption: 'standard' | 'deep' | undefined;
  let maxResultsOption: number | undefined;

  if (typeof mode === 'object' && mode !== null) {
    modeStr = String(mode.mode || 'video').toLowerCase();
    strictMatch =
      mode.strictMatch !== undefined
        ? Boolean(mode.strictMatch)
        : typeof options === 'boolean'
          ? options
          : options?.strictMatch !== undefined
            ? Boolean(options.strictMatch)
            : true;
    requestedCategory = mode.category;
    subjectCategoryHint = mode.subjectCategory;
    customProfile = mode.profile;
    customBoostInput = mode.customBoostDomains;
    customBlockedInput = mode.customBlockedDomains;
    searchDepthOption = mode.searchDepth;
    maxResultsOption = mode.maxResults;
  } else {
    modeStr = String(mode || 'video').toLowerCase();
    if (typeof options === 'boolean') {
      strictMatch = options;
    } else if (options && typeof options === 'object') {
      strictMatch = options.strictMatch !== undefined ? Boolean(options.strictMatch) : true;
      requestedCategory = options.category;
      subjectCategoryHint = options.subjectCategory;
      customProfile = options.profile;
      customBoostInput = options.customBoostDomains;
      customBlockedInput = options.customBlockedDomains;
      searchDepthOption = options.searchDepth;
      maxResultsOption = options.maxResults;
    }
  }

  // Resolve active category profile (explicit or heuristic auto-detect with subjectCategory)
  const resolvedCategory: ResolvedSearchCategory = customProfile?.category
    ? customProfile.category
    : isValidSearchCategory(requestedCategory) && requestedCategory !== 'auto'
      ? requestedCategory
      : detectSearchIntentHeuristics(rawQuery, 'auto', subjectCategoryHint).resolvedCategory;

  const activeProfile: SearchProfile =
    customProfile || getSearchProfile(resolvedCategory);

  const userCustomBoostDomains = resolveCustomBoostDomainsForCategory(
    resolvedCategory,
    customBoostInput
  );
  const profileBoostDomains = normalizeDomainList(activeProfile.boostedDomains);
  const effectiveBoostDomains = Array.from(
    new Set([...profileBoostDomains, ...userCustomBoostDomains])
  );
  const userCustomBlockedDomains = normalizeDomainList(customBlockedInput);
  const effectivePenalizedDomains = normalizeDomainList(
    activeProfile.penalizedDomains
  ).filter((d) => !userCustomBoostDomains.includes(d));

  const isVideoMode =
    modeStr === 'video' ||
    modeStr === 'videos' ||
    modeStr === 'google_videos' ||
    modeStr === 'all';

  // 1. Drop noisy sepiasearch / PeerTube mirror results, hard-filter customBlockedDomains,
  //    and deduplicate results by BOTH normalized URL and normalized title
  const dedupMap = new Map<string, { item: T; engines: Set<string>; firstIdx: number }>();
  const titleToNormKeyMap = new Map<string, string>();

  const scoreHostSignalForDedup = (candidateUrl: string, candidateItem: T): number => {
    let s = 0;
    if (urlMatchesDomainList(candidateUrl, effectiveBoostDomains)) s += 20;
    if (isMajorVideoHost(candidateUrl)) s += 15;
    if (isValidAbsoluteThumbnailUrl(candidateItem.thumbnail || candidateItem.imageUrl || candidateItem.previewImageUrl)) {
      s += 10;
    }
    if (candidateItem.duration) s += 5;
    return s;
  };

  for (let i = 0; i < results.length; i++) {
    const rawItem = results[i];
    if (!rawItem) continue;
    const rawOriginalUrl = String(rawItem.url || rawItem.link || '').trim();
    if (!rawOriginalUrl) continue;
    const rawUrl = unwrapSearchRedirectUrl(rawOriginalUrl);
    if (!rawUrl) continue;
    const cleanRootDomain = extractRegistrableDomain(rawUrl, rawItem.domain);

    // Hard-filter any customBlockedDomains
    if (
      userCustomBlockedDomains.length > 0 &&
      (urlMatchesDomainList(rawUrl, userCustomBlockedDomains) ||
        urlMatchesDomainList(cleanRootDomain, userCustomBlockedDomains))
    ) {
      continue;
    }

    // Drop noisy sepiasearch / PeerTube mirror results by default unless explicitly boosted by the user
    if (
      !urlMatchesDomainList(rawUrl, userCustomBoostDomains) &&
      isNoisySepiaOrPeerTubeResult(rawItem, rawUrl)
    ) {
      continue;
    }

    const normUrlKey = normalizeUrlForEnricher(rawUrl);
    const normTitleKey = normalizeTitleForDedup(rawItem.title);
    const existingKeyByTitle =
      normTitleKey.length >= 4 ? titleToNormKeyMap.get(normTitleKey) : undefined;
    const targetDedupKey = dedupMap.has(normUrlKey)
      ? normUrlKey
      : existingKeyByTitle && dedupMap.has(existingKeyByTitle)
        ? existingKeyByTitle
        : normUrlKey;

    const itemEngines = collectResultEngines(rawItem);
    const existing = dedupMap.get(targetDedupKey);

    if (!existing) {
      const cloned = {
        ...rawItem,
        url: rawUrl,
        ...(rawItem.link ? { link: rawUrl } : {}),
        ...(cleanRootDomain ? { domain: cleanRootDomain } : {}),
        normalizedUrl: normUrlKey,
      } as T;
      // Prioritize SearXNG native thumbnail / img_src if valid, and strip any placeholder/login-wall/blank-avatar thumbnail
      const nativeSearxThumb = String(rawItem.thumbnail || rawItem.img_src || '').trim();
      const normNativeThumb = nativeSearxThumb.startsWith('//')
        ? `https:${nativeSearxThumb}`
        : nativeSearxThumb;
      if (isValidAbsoluteThumbnailUrl(normNativeThumb) || isValidDataImageThumbnailUrl(normNativeThumb)) {
        cloned.thumbnail = normNativeThumb;
      } else if (
        cloned.thumbnail &&
        !isValidAbsoluteThumbnailUrl(cloned.thumbnail) &&
        !isValidDataImageThumbnailUrl(cloned.thumbnail)
      ) {
        cloned.thumbnail = undefined;
      }
      if (
        cloned.imageUrl &&
        !isValidAbsoluteThumbnailUrl(cloned.imageUrl) &&
        !isValidDataImageThumbnailUrl(cloned.imageUrl)
      ) {
        cloned.imageUrl = cloned.thumbnail;
      }
      if (
        cloned.previewImageUrl &&
        !isValidAbsoluteThumbnailUrl(cloned.previewImageUrl) &&
        !isValidDataImageThumbnailUrl(cloned.previewImageUrl)
      ) {
        cloned.previewImageUrl = cloned.thumbnail;
      }
      const engineSet = new Set<string>(itemEngines);
      dedupMap.set(targetDedupKey, {
        item: cloned,
        engines: engineSet,
        firstIdx: i,
      });
      if (normTitleKey.length >= 4) {
        titleToNormKeyMap.set(normTitleKey, targetDedupKey);
      }
    } else {
      for (const eng of itemEngines) {
        existing.engines.add(eng);
      }
      const cur = existing.item;
      const curUrl = String(cur.url || cur.link || '');

      // If this duplicate came from a higher-signal host (e.g. canonical site vs mirror), promote its primary URL/domain
      if (scoreHostSignalForDedup(rawUrl, rawItem) > scoreHostSignalForDedup(curUrl, cur)) {
        cur.url = rawUrl;
        if (rawItem.link) cur.link = rawUrl;
        if (cleanRootDomain) cur.domain = cleanRootDomain;
        if (rawItem.platform) cur.platform = rawItem.platform;
        cur.normalizedUrl = normUrlKey;
      }

      const candidateNativeThumb = String(rawItem.thumbnail || rawItem.img_src || '').trim();
      const normCandidateNative = candidateNativeThumb.startsWith('//')
        ? `https:${candidateNativeThumb}`
        : candidateNativeThumb;
      if (
        (!isValidAbsoluteThumbnailUrl(cur.thumbnail) || isTinyOrBlurryLowResThumbnail(cur.thumbnail)) &&
        isValidAbsoluteThumbnailUrl(normCandidateNative) &&
        !isTinyOrBlurryLowResThumbnail(normCandidateNative)
      ) {
        cur.thumbnail = normCandidateNative;
      } else if (
        !isValidAbsoluteThumbnailUrl(cur.thumbnail) &&
        !isValidDataImageThumbnailUrl(cur.thumbnail) &&
        (isValidAbsoluteThumbnailUrl(normCandidateNative) || isValidDataImageThumbnailUrl(normCandidateNative))
      ) {
        cur.thumbnail = normCandidateNative;
      }
      if (
        (!isValidAbsoluteThumbnailUrl(cur.imageUrl) || isTinyOrBlurryLowResThumbnail(cur.imageUrl)) &&
        isValidAbsoluteThumbnailUrl(rawItem.imageUrl) &&
        !isTinyOrBlurryLowResThumbnail(rawItem.imageUrl)
      ) {
        cur.imageUrl = rawItem.imageUrl;
      }
      if (
        (!isValidAbsoluteThumbnailUrl(cur.previewImageUrl) || isTinyOrBlurryLowResThumbnail(cur.previewImageUrl)) &&
        isValidAbsoluteThumbnailUrl(rawItem.previewImageUrl) &&
        !isTinyOrBlurryLowResThumbnail(rawItem.previewImageUrl)
      ) {
        cur.previewImageUrl = rawItem.previewImageUrl;
      }
      if (!cur.proxyImageUrl && rawItem.proxyImageUrl) {
        cur.proxyImageUrl = rawItem.proxyImageUrl;
      }
      if (!cur.duration && rawItem.duration) {
        cur.duration = rawItem.duration;
      }
      if (!cur.publishedDate && rawItem.publishedDate) {
        cur.publishedDate = rawItem.publishedDate;
      }
      if (!cur.channelOrAuthor && rawItem.channelOrAuthor) {
        cur.channelOrAuthor = rawItem.channelOrAuthor;
      }
      if (
        String(rawItem.snippet || rawItem.content || '').length >
        String(cur.snippet || cur.content || '').length
      ) {
        cur.snippet = rawItem.snippet ?? rawItem.content;
      }
      if (rawItem.isVideo) {
        cur.isVideo = true;
      }
    }
  }

  const queryTokens = tokenizeSearchQuery(rawQuery);
  const rawPhraseLower = String(rawQuery || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokenPhraseLower = queryTokens.join(' ');

  // Strict Relevance keyword coverage gate:
  // - For 2-word queries (e.g. a person or character name), require BOTH words (coverage === 1.0) in title + snippet + url
  //   so single-word matches like "Tweedle Dee" or "DEE VEE DEE" are strictly filtered out.
  // - For 3+ word queries, require >= 0.65 coverage (or >= 0.40 when strictMatch === false).
  const minCoverageThreshold =
    queryTokens.length === 2
      ? strictMatch
        ? 1.0
        : 0.5
      : queryTokens.length >= 3
        ? strictMatch
          ? 0.65
          : 0.4
        : 1.0;

  const isUnfiltered = resolvedCategory === 'unfiltered';
  const queryExplicitlyMentionsYoutube = /\b(youtube|youtu\.be|yt)\b/i.test(rawQuery);
  const queryExplicitlyMentionsSocialProfile =
    /\b(twitter|x\.com|tweet|instagram|insta|ig|threads)\b/i.test(rawQuery);

  const scoredEntries: Array<{
    item: T;
    rawScore: number;
    relevanceScore: number;
    keywordCoverage: number;
    hasDuration: boolean;
    firstIdx: number;
  }> = [];

  for (const entry of dedupMap.values()) {
    const item = entry.item;
    const mergedEngines = Array.from(entry.engines);
    const urlStr = String(item.url || item.link || '');
    const titleLower = String(item.title || '').toLowerCase();
    const snippetLower = String(item.snippet ?? item.content ?? '').toLowerCase();
    const urlLower = urlStr.toLowerCase();

    const normTitle = titleLower.replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
    const normSnippet = snippetLower.replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
    const normCombined = `${normTitle} ${normSnippet} ${urlLower.replace(/[^a-z0-9\s]+/g, ' ')}`;
    const wordSet = new Set(normCombined.split(/\s+/).filter(Boolean));
    const titleWords = normTitle.split(/\s+/).filter(Boolean);
    const titleWordSet = new Set(titleWords);

    // Compute Keyword Coverage (0–1)
    let matchedCount = 0;
    let titleMatchedCount = 0;

    if (queryTokens.length > 0) {
      for (const token of queryTokens) {
        if (tokenMatchesText(token, normCombined, wordSet)) {
          matchedCount += 1;
        }
        if (tokenMatchesText(token, normTitle, titleWordSet)) {
          titleMatchedCount += 1;
        }
      }
    }

    let keywordCoverage =
      queryTokens.length > 0 ? matchedCount / queryTokens.length : 1;

    // If the item also carries an executed query from a long-description rewrite (> 6 words),
    // compute coverage against the executed query as well and take the higher coverage
    if (
      queryTokens.length > 6 &&
      typeof item.queryExecuted === 'string' &&
      item.queryExecuted.trim()
    ) {
      const execTokens = tokenizeSearchQuery(item.queryExecuted);
      if (execTokens.length >= 2) {
        let execMatched = 0;
        for (const token of execTokens) {
          if (tokenMatchesText(token, normCombined, wordSet)) {
            execMatched += 1;
          }
        }
        const execCoverage = execMatched / execTokens.length;
        if (execCoverage > keywordCoverage) {
          keywordCoverage = execCoverage;
        }
      }
    }

    // Filter out off-topic / partial 1-word junk when query has 2+ keywords
    if (queryTokens.length >= 2 && keywordCoverage + 1e-6 < minCoverageThreshold) {
      continue;
    }
    if (queryTokens.length === 1 && keywordCoverage === 0) {
      continue;
    }

    const titleCoverage =
      queryTokens.length > 0 ? titleMatchedCount / queryTokens.length : 1;

    // Check phrase matching
    const hasPhraseCandidate =
      (rawPhraseLower.length >= 3 && rawPhraseLower.includes(' ')) ||
      (tokenPhraseLower.length >= 3 && queryTokens.length >= 2);

    const exactPhraseInTitle = hasPhraseCandidate
      ? (rawPhraseLower.length >= 3 &&
          (titleLower.includes(rawPhraseLower) || normTitle.includes(rawPhraseLower))) ||
        (queryTokens.length >= 2 &&
          tokenPhraseLower.length >= 3 &&
          normTitle.includes(tokenPhraseLower))
      : queryTokens.length === 1 && titleMatchedCount === 1;

    const exactPhraseInSnippet = hasPhraseCandidate
      ? (rawPhraseLower.length >= 3 &&
          (snippetLower.includes(rawPhraseLower) || normSnippet.includes(rawPhraseLower))) ||
        (queryTokens.length >= 2 &&
          tokenPhraseLower.length >= 3 &&
          normSnippet.includes(tokenPhraseLower))
      : queryTokens.length === 1 && normSnippet.includes(queryTokens[0]);

    // 1. High-resolution rawScore for deterministic sorting tie-breaks
    let rawScore = keywordCoverage * 60 + titleCoverage * 10;
    if (hasPhraseCandidate) {
      if (exactPhraseInTitle) rawScore += 40;
      if (exactPhraseInSnippet) rawScore += 20;
    }

    const additionalEngines = Math.max(0, mergedEngines.length - 1);
    if (additionalEngines > 0) {
      rawScore += additionalEngines * 15;
    }

    const isYtUrl = isYoutubeDomainUrl(urlStr);
    const isSocialProfileOnly = isProfileOnlySocialLink(urlStr);
    const isDirectVideoPage = isDirectVideoPageUrl(urlStr, item);
    const isGenericDirectoryPage = isGenericDirectoryOrCategoryPage(urlStr, item.title);
    const isIndividualVideoPage = isIndividualVideoPageResult(urlStr, item);
    const isUserCustomBoosted = urlMatchesDomainList(urlStr, userCustomBoostDomains);
    const isProfileBoosted =
      !isSocialProfileOnly && urlMatchesDomainList(urlStr, profileBoostDomains);
    const isBoostedDomain = isUserCustomBoosted || isProfileBoosted;
    const isUnfilteredSportsOrNewsCollision =
      isUnfiltered &&
      !isUserCustomBoosted &&
      urlMatchesDomainList(urlStr, UNFILTERED_PENALIZED_SPORTS_AND_NEWS_DOMAINS);
    let isPenalizedDomain =
      isUnfilteredSportsOrNewsCollision ||
      (!isBoostedDomain && urlMatchesDomainList(urlStr, effectivePenalizedDomains));

    // 2. Smoothly Calibrated Score (0–99, or 100 on exact multi-engine consensus):
    //    - Base keyword & phrase match: max 70
    //    - Multi-engine consensus: up to 15
    //    - Direct video/media page with valid thumbnail: up to 10
    //    - Real Video Page (+18) vs Generic Directory/Category/Hub Page (-15)
    //    - Intent / domain match: +5 (plus user customBoostDomains bonus), minus demotions
    const titleFocusRatio =
      titleWords.length > 0
        ? Math.min(1, Math.max(queryTokens.length, 1) / Math.max(titleWords.length, 2))
        : 0.5;
    const baseKeywordAndPhraseScore = Math.min(
      70,
      keywordCoverage * 46 +
        titleCoverage * 11 +
        (exactPhraseInTitle ? 8 : 0) +
        (exactPhraseInSnippet ? 3 : 0) +
        titleFocusRatio * 2
    );

    const consensusScore = Math.min(15, additionalEngines * 8);

    const hasValidThumb = Boolean(
      isValidAbsoluteThumbnailUrl(
        item.thumbnail || item.img_src || item.imageUrl || item.previewImageUrl
      ) || deriveInstantVideoThumbnail(urlStr)
    );

    let videoAndThumbScore = 0;
    let intentAndDomainScore = 0;
    let videoVsDirectoryAdjustment = 0;

    // Demote generic category/hub/tag/directory pages (-15 points) and boost actual individual video pages (+18 points)
    if (isGenericDirectoryPage) {
      rawScore -= 15;
      videoVsDirectoryAdjustment -= 15;
    }
    if (isIndividualVideoPage && !isGenericDirectoryPage) {
      rawScore += 18;
      videoVsDirectoryAdjustment += 18;
    }

    if (isUnfiltered) {
      // UNFILTERED (18+) RANKING:
      // - Do NOT apply the default youtube.com video-platform bonus
      // - Demote unrelated sports/mainstream-news collision domains (espn.com, nfl.com, nba.com, utsports.com, ncaa.com, cbssports.com, britannica.com) by -40 points
      // - Demote mainstream SFW interview/biography YouTube links (-25 points) unless explicitly searched
      // - Demote profile-only social links (x.com, instagram.com) (-25 points) unless explicitly searched
      // - Boost direct video-page URLs and user-defined customBoostDomains
      if (isUnfilteredSportsOrNewsCollision) {
        rawScore -= 40;
        intentAndDomainScore -= 40;
        isPenalizedDomain = true;
      } else if (isYtUrl && !queryExplicitlyMentionsYoutube) {
        rawScore -= 25;
        intentAndDomainScore -= 25;
        isPenalizedDomain = true;
      } else if (isSocialProfileOnly && !queryExplicitlyMentionsSocialProfile && !isUserCustomBoosted) {
        rawScore -= 25;
        intentAndDomainScore -= 25;
        isPenalizedDomain = true;
      } else {
        if (isDirectVideoPage) {
          videoAndThumbScore += 5;
          rawScore += 12;
        } else if (item.isVideo && !isSocialProfileOnly) {
          videoAndThumbScore += 2;
          rawScore += 6;
        }
        if (hasValidThumb) {
          videoAndThumbScore += 3;
          rawScore += 6;
        }
        if (Boolean(item.duration)) {
          videoAndThumbScore += 2;
          rawScore += 8;
        }
      }

      if (isUserCustomBoosted) {
        rawScore += 35;
        intentAndDomainScore += 12;
      } else if (isProfileBoosted) {
        rawScore += 25;
        intentAndDomainScore += 5;
      } else if (
        !isUnfilteredSportsOrNewsCollision &&
        !isYtUrl &&
        !isSocialProfileOnly &&
        isPenalizedDomain &&
        urlMatchesDomainList(urlStr, effectivePenalizedDomains)
      ) {
        rawScore -= 30;
        intentAndDomainScore -= 30;
      }
    } else {
      // Standard categories (general, anime, movies_tv, gaming, music, social)
      if (isVideoMode) {
        const isMajorHost = isMajorVideoHost(urlStr);
        if (isMajorHost) {
          rawScore += 15;
        } else if (
          isLowSignalPeerTubeOrAggregatorSpam(item, urlStr) &&
          keywordCoverage < 0.8
        ) {
          rawScore -= 25;
          intentAndDomainScore -= 25;
        }
      }

      if (isDirectVideoPage) {
        videoAndThumbScore += 5;
        rawScore += 12;
      } else if (item.isVideo) {
        videoAndThumbScore += 2;
        rawScore += 5;
      }
      if (hasValidThumb) {
        videoAndThumbScore += 3;
        rawScore += 6;
      }
      if (Boolean(item.duration)) {
        videoAndThumbScore += 2;
        rawScore += 10;
      }

      if (isUserCustomBoosted) {
        rawScore += 30;
        intentAndDomainScore += 10;
      } else if (isBoostedDomain) {
        rawScore += 25;
        intentAndDomainScore += 5;
      } else if (isPenalizedDomain) {
        rawScore -= 30;
        intentAndDomainScore -= 30;
      }
    }

    videoAndThumbScore = Math.min(10, Math.max(0, videoAndThumbScore));

    const calibratedTotal =
      baseKeywordAndPhraseScore +
      consensusScore +
      videoAndThumbScore +
      videoVsDirectoryAdjustment +
      intentAndDomainScore;

    const hasExactMultiEngineConsensus =
      additionalEngines >= 1 && exactPhraseInTitle && !isPenalizedDomain;
    const maxAllowedScore = hasExactMultiEngineConsensus ? 100 : 99;
    const relevanceScore = Math.max(
      1,
      Math.min(maxAllowedScore, Math.round(calibratedTotal))
    );

    const registrableRootDomain = extractRegistrableDomain(urlStr, item.domain);
    const exactPlatform = resolveExactPlatformNameFromHost(
      urlStr || registrableRootDomain,
      item.platform
    );

    // Only award the green Matched Intent badge when a result actually matches the active category's boosted intent
    // (never mark youtube.com, instagram.com, or x.com as Matched Intent when category === 'unfiltered')
    const matchedActiveIntent = Boolean(isBoostedDomain && !isPenalizedDomain);

    const enrichedItem: T = {
      ...item,
      url: urlStr,
      ...(item.link ? { link: urlStr } : {}),
      ...(registrableRootDomain ? { domain: registrableRootDomain } : {}),
      platform: exactPlatform,
      normalizedUrl: normalizeUrlForEnricher(urlStr),
      engines: mergedEngines,
      matchedEngines: mergedEngines,
      ...(mergedEngines.length > 1 && (!item.source || item.source.includes(','))
        ? { source: mergedEngines.join(', ') }
        : {}),
      keywordCoverage: Number(keywordCoverage.toFixed(3)),
      relevanceScore,
      intentMatched: matchedActiveIntent,
      domainBoosted: matchedActiveIntent,
      domainPenalized: Boolean(isPenalizedDomain),
    };

    scoredEntries.push({
      item: enrichedItem,
      rawScore,
      relevanceScore,
      keywordCoverage,
      hasDuration: Boolean(item.duration),
      firstIdx: entry.firstIdx,
    });
  }

  const sortScoredEntries = (
    a: (typeof scoredEntries)[number],
    b: (typeof scoredEntries)[number]
  ) => {
    if (b.relevanceScore !== a.relevanceScore) {
      return b.relevanceScore - a.relevanceScore;
    }
    if (b.rawScore !== a.rawScore) {
      return b.rawScore - a.rawScore;
    }
    if (b.keywordCoverage !== a.keywordCoverage) {
      return b.keywordCoverage - a.keywordCoverage;
    }
    if (b.hasDuration !== a.hasDuration) {
      return b.hasDuration ? 1 : -1;
    }
    return a.firstIdx - b.firstIdx;
  };

  scoredEntries.sort(sortScoredEntries);

  // Domain Diversity Soft Cap:
  // After the first 4 results from the same hostname, apply a -12 diversity penalty
  // to extra results from that same domain so one website doesn't monopolize the entire top 20.
  const hostnameCounts = new Map<string, number>();
  let anyDiversityPenaltyApplied = false;

  for (const entry of scoredEntries) {
    const rawHostUrl = String(
      entry.item.url || entry.item.link || entry.item.domain || ''
    );
    const hostKey =
      extractNormalizedHostname(rawHostUrl) ||
      String(entry.item.domain || '').toLowerCase().replace(/^www\./, '');
    if (!hostKey) continue;

    const nextCount = (hostnameCounts.get(hostKey) || 0) + 1;
    hostnameCounts.set(hostKey, nextCount);

    if (nextCount > 4) {
      entry.rawScore -= 12;
      entry.relevanceScore = Math.max(1, entry.relevanceScore - 12);
      entry.item.relevanceScore = entry.relevanceScore;
      anyDiversityPenaltyApplied = true;
    }
  }

  if (anyDiversityPenaltyApplied) {
    scoredEntries.sort(sortScoredEntries);
  }

  const effectiveLimit =
    typeof maxResultsOption === 'number' && maxResultsOption > 0
      ? maxResultsOption
      : searchDepthOption === 'deep'
        ? 55
        : searchDepthOption === 'standard'
          ? 25
          : scoredEntries.length;

  return scoredEntries.slice(0, effectiveLimit).map((entry, idx) => ({
    ...entry.item,
    position: idx + 1,
  }));
}

/**
 * Matches Bing / DuckDuckGo OVP video thumbnail proxy URLs.
 * Bing's video proxy serves server-side Gaussian-blurred thumbnails for adult/unfiltered video domains.
 */
const BING_OVP_PROXY_THUMB_RE =
  /(?:tse\d*\.mm\.bing\.net|th\.bing\.com)\/th(?:\?id=|\/id\/)OVP/i;

const DEDICATED_ADULT_OR_ANIMATED_VIDEO_DOMAIN_RE =
  /(?:^|\.)(?:hanime\.tv|hanime1\.me|hentaihaven\.[a-z]+|muchohentai\.com|hentaimama\.io|hentaiworld\.tv|Rule34video\.com|rule34video\.com|iwara\.tv|spankbang\.com|pornhub\.com|xvideos\.com|xnxx\.com|xhamster\.com|redtube\.com|youporn\.com|eporner\.com|tnaflix\.com|tube8\.com|beeg\.com|motherless\.com|heavy-r\.com|txxx\.com|hclips\.com|upornia\.com|vjav\.com|javhd\.com|javmost\.com|missav\.[a-z]+|supjav\.com|njav\.tv|hentaigasm\.com|uncensoredhentai\.[a-z]+|watchhentai\.[a-z]+|zorohentai\.[a-z]+|hentaicity\.com|animeidhentai\.com|underhentai\.net|hentai2w\.com|hentaistream\.[a-z]+|hdhentai\.[a-z]+|saradahentai\.[a-z]+|hentaifox\.tv)$/i;

function isBlurredBingOvpThumbnailForResult(
  thumbUrl: string,
  pageUrl: string,
  domainStr?: string,
  item?: EnrichableSearchResult
): boolean {
  if (!thumbUrl || !BING_OVP_PROXY_THUMB_RE.test(thumbUrl)) {
    return false;
  }
  if (item?.thumbNeedsReplacement) {
    return true;
  }
  const host = extractCleanUrlHostname(pageUrl || domainStr || '');
  const reg = extractRegistrableDomain(pageUrl || domainStr || '');
  if (
    DEDICATED_ADULT_OR_ANIMATED_VIDEO_DOMAIN_RE.test(host) ||
    DEDICATED_ADULT_OR_ANIMATED_VIDEO_DOMAIN_RE.test(reg)
  ) {
    return true;
  }
  const combinedText = `${item?.title || ''} ${item?.snippet || ''} ${pageUrl}`.toLowerCase();
  if (
    /\b(?:hentai|sex|porn|xxx|nsfw|uncensored|jav|rule34|boobs|nude|naked|erotic|lewd|ecchi|hanime|xvideos|pornhub|xnxx|xhamster|spankbang|redtube|eporner)\b/i.test(
      combinedText
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Extracts `<meta property="og:image">`, `<meta name="twitter:image">`, or `<video poster="...">`
 * from an HTML string, resolves relative URLs against `pageUrl`, and rejects known
 * placeholder/login-wall/favicon images and untrusted domains.
 */
export function extractMetaImageFromHtml(
  html: string,
  pageUrl: string
): string | undefined {
  if (!html || typeof html !== 'string') return undefined;

  const headSlice = html.slice(0, 160000);
  const titleMatch = headSlice.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitleText = titleMatch?.[1] ? titleMatch[1].trim() : '';

  const metaTagRegex = /<meta\b[^>]*>/gi;
  const tags = headSlice.match(metaTagRegex) || [];

  const ogCandidates: string[] = [];
  const twitterCandidates: string[] = [];
  const videoPosterCandidates: string[] = [];
  const metaContextParts: string[] = [pageTitleText];
  let declaredWidth = 0;
  let declaredHeight = 0;

  for (const tag of tags) {
    const propMatch = tag.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i);
    const contentMatch = tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i);
    if (!propMatch?.[1] || !contentMatch?.[1]) continue;

    const key = propMatch[1].trim().toLowerCase();
    const rawVal = contentMatch[1]
      .trim()
      .replace(/&amp;/g, '&')
      .replace(/&#38;/g, '&');
    if (!rawVal || rawVal.startsWith('data:')) continue;

    if (
      key === 'og:image:alt' ||
      key === 'twitter:image:alt' ||
      key === 'og:title' ||
      key === 'twitter:title' ||
      key === 'og:description'
    ) {
      metaContextParts.push(rawVal);
      continue;
    }

    if (key === 'og:image:width' || key === 'twitter:image:width') {
      const n = Number(rawVal);
      if (Number.isFinite(n) && n > 0) declaredWidth = n;
      continue;
    }

    if (key === 'og:image:height' || key === 'twitter:image:height') {
      const n = Number(rawVal);
      if (Number.isFinite(n) && n > 0) declaredHeight = n;
      continue;
    }

    if (
      key === 'og:image' ||
      key === 'og:image:secure_url' ||
      key === 'og:image:url'
    ) {
      const resolved = resolveRelativeImageAgainstOrigin(rawVal, pageUrl);
      if (resolved) ogCandidates.push(resolved);
    } else if (
      key === 'twitter:image' ||
      key === 'twitter:image:src' ||
      key === 'thumbnailurl'
    ) {
      const resolved = resolveRelativeImageAgainstOrigin(rawVal, pageUrl);
      if (resolved) twitterCandidates.push(resolved);
    }
  }

  // Also extract `<video ... poster="...">` attributes from the HTML document
  const videoTagRegex = /<video\b[^>]*\bposter\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let videoMatch: RegExpExecArray | null;
  while ((videoMatch = videoTagRegex.exec(headSlice)) !== null) {
    const rawPoster = (videoMatch[1] || '')
      .trim()
      .replace(/&amp;/g, '&')
      .replace(/&#38;/g, '&');
    if (!rawPoster || rawPoster.startsWith('data:')) continue;
    const resolvedPoster = resolveRelativeImageAgainstOrigin(rawPoster, pageUrl);
    if (resolvedPoster) {
      videoPosterCandidates.push(resolvedPoster);
    }
  }

  // Reject tiny icon dimensions declared via og:image:width / og:image:height
  if (
    declaredWidth > 0 &&
    declaredHeight > 0 &&
    declaredWidth <= 96 &&
    declaredHeight <= 96
  ) {
    return undefined;
  }

  const metaContext = metaContextParts.filter(Boolean).join(' ');

  for (const candidate of [...ogCandidates, ...twitterCandidates, ...videoPosterCandidates]) {
    if (
      !isGenericPlaceholderOrLoginWallThumbnail(candidate, metaContext) &&
      !isUntrustedUrl(candidate) &&
      !BING_OVP_PROXY_THUMB_RE.test(candidate)
    ) {
      return candidate;
    }
  }

  return undefined;
}

function resolveRelativeImageAgainstOrigin(
  rawImgUrl: string,
  pageUrl: string
): string | undefined {
  const trimmed = String(rawImgUrl || '').trim();
  if (!trimmed) return undefined;

  try {
    if (trimmed.startsWith('//')) {
      return `https:${trimmed}`;
    }
    const resolved = new URL(trimmed, pageUrl).toString();
    if (/^https?:\/\//i.test(resolved)) {
      return resolved;
    }
  } catch {
    // ignore invalid URL
  }
  return undefined;
}

function assignEnrichedThumbnail<T extends EnrichableSearchResult>(
  item: T,
  thumbUrl: string,
  forceOverwrite = false
): void {
  item.thumbnail = thumbUrl;
  if (
    forceOverwrite ||
    !isValidAbsoluteThumbnailUrl(item.imageUrl) ||
    isTinyOrBlurryLowResThumbnail(item.imageUrl)
  ) {
    item.imageUrl = thumbUrl;
  }
  if (
    forceOverwrite ||
    !isValidAbsoluteThumbnailUrl(item.previewImageUrl) ||
    isTinyOrBlurryLowResThumbnail(item.previewImageUrl)
  ) {
    item.previewImageUrl = thumbUrl;
  }
  if (forceOverwrite && item.imgSrc && BING_OVP_PROXY_THUMB_RE.test(String(item.imgSrc))) {
    item.imgSrc = thumbUrl;
  }
}

/**
 * Fast Thumbnail Enricher:
 * 1. SearXNG Native Priority (0ms): Always prioritizes SearXNG's native `thumbnail` / `img_src` field first
 *    (rejecting any known placeholder/login-wall images).
 *    If a native thumbnail is a tiny/blurry micro-thumbnail (e.g. base64 `data:image/` under 12 KB,
 *    or tiny `encrypted-tbn` / small thumbnail URL) OR is flagged with `thumbNeedsReplacement === true`
 *    (such as a server-side Gaussian-blurred Bing `OVP` thumbnail on an adult/unfiltered video domain),
 *    keeps it as a fallback while scheduling an upgrade via instant pattern derivation or
 *    `<meta property="og:image">` / `<meta name="twitter:image">` / `<video poster>`.
 * 2. Instant Pattern Derivation (0ms): If a result has no high-res native thumbnail,
 *    derives `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` for YouTube URLs and
 *    `https://www.dailymotion.com/thumbnail/video/${id}` for Dailymotion URLs.
 * 3. Parallel OpenGraph Fetch: For up to the top `limit` (default 36) results missing a thumbnail,
 *    holding a tiny/blurry low-res thumbnail, or flagged with `thumbNeedsReplacement`,
 *    runs `Promise.allSettled` with a timeout per URL to fetch the HTML and extract
 *    `<meta property="og:image">`, `<meta name="twitter:image">`, or `<video poster>`
 *    (falling back to the original thumbnail if scraping fails or times out so no card loses its preview).
 */
export async function enrichMissingThumbnails<T extends EnrichableSearchResult>(
  results: T[],
  limit = 40,
  options: ThumbnailEnricherOptions = {}
): Promise<T[]> {
  if (!Array.isArray(results) || results.length === 0) {
    return [];
  }

  const effectiveLimit =
    limit === 16 || limit === 24 || limit === 36
      ? 40
      : Math.max(0, typeof limit === 'number' && Number.isFinite(limit) ? limit : 40);

  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : 2500;
  const fetchFn = options.fetchImpl || fetch;

  // Step 1: Prioritize SearXNG native thumbnail / img_src first, then 0ms pattern derivation
  const missingOpenGraphIndices: number[] = [];
  const lowResFallbackByIndex = new Map<number, string>();

  for (let i = 0; i < results.length; i++) {
    const item = results[i];
    if (!item) continue;
    const rawPageUrl = String(item.url || item.link || '').trim();
    const pageUrl = unwrapSearchRedirectUrl(rawPageUrl);
    if (pageUrl && pageUrl !== rawPageUrl) {
      item.url = pageUrl;
      if (item.link) item.link = pageUrl;
    }
    const cleanRootDomain = extractRegistrableDomain(pageUrl, item.domain);
    if (cleanRootDomain) {
      item.domain = cleanRootDomain;
    }

    const explicitNeedsReplacement = Boolean(item.thumbNeedsReplacement);

    // Check SearXNG native thumbnail / imgSrc / img_src first
    const nativeCandidates = [
      item.thumbnail,
      item.imgSrc,
      item.img_src,
      item.imageUrl,
      item.previewImageUrl,
    ];
    let highResNativeThumb: string | undefined;
    let lowResFallbackThumb: string | undefined;

    for (const rawCandidate of nativeCandidates) {
      const trimmed = String(rawCandidate || '').trim();
      if (!trimmed) continue;

      if (trimmed.toLowerCase().startsWith('data:image/')) {
        if (isValidDataImageThumbnailUrl(trimmed)) {
          if (!explicitNeedsReplacement && !isTinyOrBlurryLowResThumbnail(trimmed)) {
            highResNativeThumb = trimmed;
            break;
          } else if (!lowResFallbackThumb) {
            lowResFallbackThumb = trimmed;
          }
        } else if (!lowResFallbackThumb) {
          lowResFallbackThumb = trimmed;
        }
        continue;
      }

      const resolved =
        trimmed.startsWith('//')
          ? `https:${trimmed}`
          : /^https?:\/\//i.test(trimmed)
            ? trimmed
            : pageUrl.startsWith('http')
              ? resolveRelativeImageAgainstOrigin(trimmed, pageUrl)
              : undefined;

      const isBlurredOvp =
        resolved !== undefined &&
        isBlurredBingOvpThumbnailForResult(resolved, pageUrl, cleanRootDomain, item);

      if (resolved && isValidAbsoluteThumbnailUrl(resolved)) {
        if (
          !explicitNeedsReplacement &&
          !isBlurredOvp &&
          !isTinyOrBlurryLowResThumbnail(resolved)
        ) {
          highResNativeThumb = resolved;
          break;
        } else if (!lowResFallbackThumb) {
          lowResFallbackThumb = resolved;
        }
      } else if (resolved && !lowResFallbackThumb) {
        lowResFallbackThumb = resolved;
      } else if (!lowResFallbackThumb) {
        lowResFallbackThumb = trimmed;
      }
    }

    if (highResNativeThumb) {
      assignEnrichedThumbnail(item, highResNativeThumb);
      continue;
    }

    // Step 2: Instant pattern derivation for YouTube & Dailymotion URLs (0ms)
    // Upgrades missing or tiny/blurry thumbnails for YouTube & Dailymotion without any network call
    const derived = deriveInstantVideoThumbnail(pageUrl);
    if (derived && isValidAbsoluteThumbnailUrl(derived)) {
      assignEnrichedThumbnail(item, derived, true);
      if (item.thumbNeedsReplacement !== undefined) {
        item.thumbNeedsReplacement = false;
      }
      continue;
    }

    if (lowResFallbackThumb) {
      // Always preserve the existing / low-res / blurred Bing OVP / base64 micro-thumbnail as fallback
      // in case og:image fetch fails, times out, or returns a placeholder/403.
      // Never overwrite an existing thumbnail with undefined!
      lowResFallbackByIndex.set(i, lowResFallbackThumb);
      assignEnrichedThumbnail(item, lowResFallbackThumb, true);
    }

    // Step 3: Schedule parallel OpenGraph fetch (up to `effectiveLimit`, default 40) to fill missing or upgrade low-res / blurred OVP thumbnails
    if (pageUrl.startsWith('http') && missingOpenGraphIndices.length < effectiveLimit) {
      missingOpenGraphIndices.push(i);
    }
  }

  if (missingOpenGraphIndices.length === 0) {
    return results;
  }

  // Parallel OpenGraph Fetch with Promise.allSettled, realistic browser User-Agent + Accept: text/html, and redirect: 'follow'
  await Promise.allSettled(
    missingOpenGraphIndices.map(async (resultIdx) => {
      const item = results[resultIdx];
      const fallbackThumb = lowResFallbackByIndex.get(resultIdx);
      const pageUrl = unwrapSearchRedirectUrl(String(item?.url || item?.link || '').trim());
      if (!pageUrl) return;

      try {
        const resp = await fetchFn(pageUrl, {
          method: 'GET',
          redirect: 'follow',
          headers: {
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          },
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!resp.ok) {
          if (fallbackThumb && !item.thumbnail) {
            assignEnrichedThumbnail(item, fallbackThumb, true);
          }
          return;
        }
        const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
        if (contentType && !contentType.includes('html') && !contentType.includes('xml')) {
          if (fallbackThumb && !item.thumbnail) {
            assignEnrichedThumbnail(item, fallbackThumb, true);
          }
          return;
        }

        const html = await resp.text();
        const finalResolvedPageUrl = resp.url && resp.url.startsWith('http') ? resp.url : pageUrl;
        const metaImage = extractMetaImageFromHtml(html, finalResolvedPageUrl);
        if (
          metaImage &&
          isValidAbsoluteThumbnailUrl(metaImage) &&
          !isUntrustedUrl(metaImage)
        ) {
          // Only overwrite a fallback if the extracted metaImage isn't itself a tiny/blurry or blurred OVP thumbnail
          const hasFallback = lowResFallbackByIndex.has(resultIdx);
          if (
            !hasFallback ||
            (!isTinyOrBlurryLowResThumbnail(metaImage) &&
              !BING_OVP_PROXY_THUMB_RE.test(metaImage))
          ) {
            assignEnrichedThumbnail(item, metaImage, true);
            if (item.thumbNeedsReplacement !== undefined) {
              item.thumbNeedsReplacement = false;
            }
            return;
          }
        }
      } catch {
        // Keep existing fallback thumbnail on timeout or network error
      }

      if (fallbackThumb && !item.thumbnail) {
        assignEnrichedThumbnail(item, fallbackThumb, true);
      }
    })
  );

  return results;
}
