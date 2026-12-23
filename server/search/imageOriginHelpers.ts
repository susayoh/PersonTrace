import { extractDomain } from '../../src/utils/searchHelpers';
import {
  extractCleanUrlHostname,
  extractRegistrableDomain,
  unwrapSearchRedirectUrl,
} from './searchUtils';

const GENERIC_CAMERA_PREFIX_RE =
  /^(?:img|dsc|dscn|dcim|pxl|mvimg|vid|screenshot|screen[\s_-]*shot|image|images|photo|picture|pic|pin|capture|clip|clipboard|frame|keyframe|untitled|unnamed|download|downloads|oip|th|rdt|whatsapp[\s_-]*image|signal|telegram|snapchat|instasave|fb[\s_-]*img)(?:[\s_-]*\d+.*)?$/i;

const GENERIC_HASH_OR_UUID_RE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8,64}|\d{4,24}|[a-z]{1,4}\d{2,16}[a-z0-9]*|[a-z0-9]{4,14})$/i;

const NON_SEMANTIC_FILENAME_WORDS = new Set([
  'img',
  'dsc',
  'dscn',
  'dcim',
  'pxl',
  'mvimg',
  'vid',
  'screenshot',
  'screen',
  'shot',
  'image',
  'images',
  'photo',
  'picture',
  'pic',
  'pin',
  'capture',
  'clip',
  'clipboard',
  'frame',
  'keyframe',
  'untitled',
  'unnamed',
  'download',
  'downloads',
  'whatsapp',
  'signal',
  'telegram',
  'snapchat',
  'instasave',
  'oip',
  'rdt',
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
  'copy',
  'final',
  'cropped',
  'original',
  'edit',
]);

const CONTRACTION_JOIN_PATTERNS: Array<[RegExp, string]> = [
  [/\b([a-z]+)\s+t\b/gi, "$1't"],
  [/\bi\s+m\b/gi, "I'm"],
  [/\b([a-z]+)\s+re\b/gi, "$1're"],
  [/\b([a-z]+)\s+ve\b/gi, "$1've"],
  [/\b([a-z]+)\s+ll\b/gi, "$1'll"],
  [/\b([a-z]+)\s+s\b/gi, "$1's"],
  [/\b([a-z]+)\s+d\b/gi, "$1'd"],
];

const EXPLICIT_YOUTUBE_LYRIC_VIDEO_RE =
  /(?:\(\s*lyrics?\s*\)|\[\s*lyrics?\s*\]|\bofficial\s+lyric\s+video\b|\blyric\s+video\b|\blyrics\s+video\b)/i;

const BARE_ECOMMERCE_CART_DOMAIN_RE =
  /(?:^|\.)(?:amazon\.[a-z.]+|walmart\.com|ebay\.[a-z.]+)$/i;

const BRAND_OR_CORPORATE_HANDLES = new Set([
  '@vspink',
  '@victoriassecret',
  '@hottopic',
  '@boxlunchgifts',
  '@spencers',
  '@fashionnova',
  '@sheinofficial',
  '@shein',
  '@shein_us',
  '@romwe',
  '@zaful',
  '@hm',
  '@zara',
  '@target',
  '@walmart',
  '@amazon',
  '@etsy',
  '@ebay',
  '@pinterest',
  '@reddit',
  '@tiktok',
  '@instagram',
  '@youtube',
  '@x',
  '@twitter',
  '@tumblr',
  '@deviantart',
  '@artstation',
  '@netflix',
  '@disney',
  '@disneyplus',
  '@marvel',
  '@marvelstudios',
  '@starwars',
  '@lucasfilm',
  '@hbo',
  '@hbomax',
  '@warnerbros',
  '@paramountpics',
  '@universalpics',
  '@sony',
  '@nike',
  '@adidas',
  '@gymshark',
  '@lululemon',
  '@brandy_melville',
  '@brandymelvilleusa',
  '@urbanoutfitters',
  '@pacsun',
  '@forever21',
  '@asos',
]);

function isRealSemanticWord(token: string): boolean {
  const clean = String(token || '').trim();
  if (!clean) return false;
  if (/^(?:i|a)$/i.test(clean)) return true;
  if (!/^[a-zA-Z']{2,24}$/.test(clean)) return false;
  const bare = clean.replace(/'/g, '').toLowerCase();
  if (NON_SEMANTIC_FILENAME_WORDS.has(bare)) return false;
  if (!/[aeiouy]/i.test(bare)) return false;
  return true;
}

/**
 * Layer 2 Helper: Parses an uploaded image filename into a clean search phrase ONLY when it contains
 * 3+ hyphen/underscore/space-separated real semantic words.
 * Returns `""` for generic/random codes (`pin3.jpg`, `p1679yun.jpg`, `IMG_4821.jpg`, `Screenshot...`, `download.jpg`, or < 3 real words).
 */
export function parseFilenameSlugToSearchPhrase(rawFilename?: string | null): string {
  const raw = String(rawFilename || '').trim();
  if (!raw) return '';

  const baseName = raw
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(?:jpe?g|png|webp|gif|avif|bmp|tiff?|heic|svg)(?:$|\?.*)/i, '')
    .trim();

  if (!baseName) return '';
  if (GENERIC_CAMERA_PREFIX_RE.test(baseName) || GENERIC_HASH_OR_UUID_RE.test(baseName)) {
    return '';
  }

  const withoutRedditSuffix = baseName
    .replace(/\s*\(\d+\)\s*$/g, '')
    .replace(/[-_]v0[-_][a-z0-9]{4,24}$/i, '')
    .replace(/[-_][a-z0-9]{8,32}$/i, (suffix) => {
      return /\d/.test(suffix) && /[a-z]/i.test(suffix) ? '' : suffix;
    })
    .replace(/[-_](?:736x|1080p|720p|4k|original|cropped)$/i, '');

  const rawTokens = withoutRedditSuffix
    .split(/[-_+\s.]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (rawTokens.length < 3) {
    return '';
  }

  let phrase = rawTokens.join(' ');
  for (const [pattern, replacement] of CONTRACTION_JOIN_PATTERNS) {
    phrase = phrase.replace(pattern, replacement);
  }

  const finalWords = phrase.split(/\s+/).filter(Boolean);
  const meaningfulWords = finalWords.filter((w) => isRealSemanticWord(w));

  if (meaningfulWords.length < 3) {
    return '';
  }

  if (/^video\s+keyframe\b/i.test(phrase) || /^clipboard\s+capture\b/i.test(phrase)) {
    return '';
  }

  return meaningfulWords.join(' ').replace(/\s+/g, ' ').trim();
}

export function isGenericOrRandomCodeFilename(rawFilename?: string | null): boolean {
  return parseFilenameSlugToSearchPhrase(rawFilename) === '';
}

/**
 * Cleans burned-in on-image OCR text / captions by stripping decorative symbols
 * while keeping alphanumeric words so 3+ word captions can be searched first.
 */
export function cleanOnImageOcrPhrase(rawInput?: string | string[] | null): string {
  const candidates: string[] = Array.isArray(rawInput)
    ? rawInput.map((x) => String(x || '').trim()).filter(Boolean)
    : rawInput
      ? [String(rawInput).trim()]
      : [];

  let bestPhrase = '';
  let bestWordCount = 0;

  for (const raw of candidates) {
    const cleaned = raw
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]/gu, ' ')
      .replace(/[♡♥❤❥✨~★☆•·✿❀♪♫❖✦✧⚡♛♚]/g, ' ')
      .replace(/[^\p{L}\p{N}\s'’-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!cleaned) continue;

    if (
      /^(?:tiktok|instagram|pinterest|reddit|imax\s+70mm|paramount\s+pictures|endurance\s+telemetry|1080p|720p)$/i.test(
        cleaned
      )
    ) {
      continue;
    }

    const words = cleaned.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
    if (words.length >= 3 && words.length > bestWordCount) {
      bestWordCount = words.length;
      bestPhrase = words.slice(0, 14).join(' ');
    }
  }

  return bestPhrase;
}

/**
 * Checks whether a candidate match's title, snippet, or URL matches the 3+ word burned-in OCR text.
 */
export function isCandidateExactOnImageOcrMatch(params: {
  onImageText?: string;
  title?: string;
  url?: string;
  snippet?: string;
}): boolean {
  const cleanOcr = cleanOnImageOcrPhrase(params.onImageText).toLowerCase();
  if (!cleanOcr) return false;

  const ocrWords = cleanOcr.split(/\s+/).filter((w) => w.length >= 1);
  if (ocrWords.length < 3) return false;

  const normText = (s?: string) =>
    String(s || '')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const exactPhrase = ocrWords.join(' ');
  const normTitle = normText(params.title);
  const normUrl = normText(params.url);
  const normSnippet = normText(params.snippet);

  if (
    normTitle.includes(exactPhrase) ||
    normUrl.includes(exactPhrase) ||
    normSnippet.includes(exactPhrase)
  ) {
    return true;
  }

  const significantWords = ocrWords.filter(
    (w) => !/^(?:for|the|and|with|from|in|on|at|to|of|a|an)$/i.test(w)
  );
  if (significantWords.length >= 2) {
    const combined = `${normTitle} ${normSnippet} ${normUrl}`;
    const hits = significantWords.filter(
      (w) => combined.split(/\s+/).includes(w) || (w.length >= 4 && combined.includes(w))
    ).length;
    if (hits / significantWords.length >= 0.75) {
      return true;
    }
  }

  return false;
}

/**
 * Strips any accidental occurrence of a generic/random filename from a search query
 * so we never search raw file codes.
 */
export function sanitizeVisualQueryAgainstGenericFilename(
  rawQuery: string,
  rawFilename?: string | null,
  hasValidFilenameSlug?: boolean
): string {
  let q = String(rawQuery || '').trim();
  if (!q) return '';

  const fname = String(rawFilename || '')
    .split(/[\\/]/)
    .pop()
    ?.trim();
  const stem = fname
    ? fname.replace(/\.(?:jpe?g|png|webp|gif|avif|bmp|tiff?|heic|svg)(?:$|\?.*)/i, '').trim()
    : '';

  if (!hasValidFilenameSlug && fname && stem) {
    const escapedFull = fname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedStem = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    q = q
      .replace(new RegExp(`["']?\\b${escapedFull}\\b["']?`, 'gi'), ' ')
      .replace(new RegExp(`["']?\\b${escapedStem}\\b["']?`, 'gi'), ' ');
  }

  q = q
    .replace(
      /\b(?:reverse\s+image\s+search|image\s+search|uploaded_image\.jpg|uploaded\s+image)\b/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  const realWords = q.split(/\s+/).filter((w) => /[a-zA-Z]{2,}/.test(w));
  if (realWords.length === 0 || q.length < 4) {
    return '';
  }
  return q;
}

/**
 * Extracts a social media creator or poster handle (`@handle`, `u/username`, `r/subreddit`)
 * from a URL, match title, snippet, or source string.
 */
export function extractSocialHandleFromUrlOrTitle(
  rawUrl?: string | null,
  rawTitle?: string | null,
  rawSource?: string | null,
  rawSnippet?: string | null
): string | undefined {
  const url = unwrapSearchRedirectUrl(rawUrl) || String(rawUrl || '').trim();
  const title = String(rawTitle || '').trim();
  const source = String(rawSource || '').trim();
  const snippet = String(rawSnippet || '').trim();
  const combined = `${title} ${source} ${snippet}`;

  if (url) {
    const redditUserMatch = url.match(/reddit\.com\/(?:user|u)\/([A-Za-z0-9_-]{2,32})/i);
    if (redditUserMatch?.[1]) {
      return `u/${redditUserMatch[1]}`;
    }

    const tiktokMatch = url.match(/tiktok\.com\/@([A-Za-z0-9_.]{2,36})/i);
    if (tiktokMatch?.[1]) {
      return `@${tiktokMatch[1]}`;
    }

    const ytHandleMatch = url.match(/youtube\.com\/@([A-Za-z0-9_.-]{2,36})/i);
    if (ytHandleMatch?.[1]) {
      return `@${ytHandleMatch[1]}`;
    }

    const xStatusMatch = url.match(
      /(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{2,24})(?:\/status\/\d+|\/|$|\?)/i
    );
    if (
      xStatusMatch?.[1] &&
      !/^(?:i|home|explore|search|hashtag|intent|share|status|messages|notifications|settings)$/i.test(
        xStatusMatch[1]
      )
    ) {
      return `@${xStatusMatch[1]}`;
    }

    const igMatch = url.match(/instagram\.com\/([A-Za-z0-9_.]{2,32})(?:\/|$|\?)/i);
    if (
      igMatch?.[1] &&
      !/^(?:p|reel|reels|tv|explore|stories|accounts|direct|about|tags|locations)$/i.test(
        igMatch[1]
      )
    ) {
      return `@${igMatch[1]}`;
    }

    const daMatch = url.match(/deviantart\.com\/([A-Za-z0-9_-]{2,36})(?:\/art\/|\/|$)/i);
    if (daMatch?.[1] && !/^(?:tag|search|topic|daily-deviations|morelikethis)$/i.test(daMatch[1])) {
      return `@${daMatch[1]}`;
    }

    const asMatch = url.match(/artstation\.com\/([A-Za-z0-9_-]{2,36})(?:\/|$)/i);
    if (asMatch?.[1] && !/^(?:artwork|search|blogs|marketplace|learning)$/i.test(asMatch[1])) {
      return `@${asMatch[1]}`;
    }

    const tumblrSubMatch = url.match(/https?:\/\/([A-Za-z0-9-]{2,36})\.tumblr\.com\//i);
    if (tumblrSubMatch?.[1] && !/^(?:www|assets|media|64\.media)$/i.test(tumblrSubMatch[1])) {
      return `@${tumblrSubMatch[1]}`;
    }
    const tumblrPathMatch = url.match(/tumblr\.com\/([A-Za-z0-9_-]{2,36})(?:\/|$)/i);
    if (
      tumblrPathMatch?.[1] &&
      !/^(?:search|tagged|explore|dashboard|blog|post)$/i.test(tumblrPathMatch[1])
    ) {
      return `@${tumblrPathMatch[1]}`;
    }

    const pinUserMatch = url.match(
      /pinterest\.[a-z.]+\/([A-Za-z0-9_]{3,32})\/(?!pin\b|ideas\b|search\b|explore\b)/i
    );
    if (
      pinUserMatch?.[1] &&
      !/^(?:pin|ideas|search|explore|today|business|_)$/i.test(pinUserMatch[1])
    ) {
      return `@${pinUserMatch[1]}`;
    }
  }

  const uMatch = combined.match(/(?:^|\s|\(|\[)u\/([A-Za-z0-9_-]{3,28})\b/);
  if (uMatch?.[1]) {
    return `u/${uMatch[1]}`;
  }

  const atMatch = combined.match(/(?:^|\s|\(|\[)@([A-Za-z0-9_.]{3,30})\b/);
  if (atMatch?.[1] && !/\.(?:com|org|net|io|jpg|png|webp|gif)$/i.test(atMatch[1])) {
    return `@${atMatch[1].replace(/\.+$/, '')}`;
  }

  const tiktokTitleAuthor = title.match(/^([A-Za-z0-9_.]{3,28})\s+on\s+TikTok\b/i);
  if (tiktokTitleAuthor?.[1]) {
    return `@${tiktokTitleAuthor[1]}`;
  }

  if (url) {
    const subMatch = url.match(/reddit\.com\/r\/([A-Za-z0-9_]{2,32})/i);
    if (subMatch?.[1]) {
      return `r/${subMatch[1]}`;
    }
  }
  const rTextMatch = combined.match(/(?:^|\s|\()r\/([A-Za-z0-9_]{2,32})\b/);
  if (rTextMatch?.[1]) {
    return `r/${rTextMatch[1]}`;
  }

  return undefined;
}

export function isGenericSearchPlaceholderUrl(rawUrl?: string | null): boolean {
  const clean = unwrapSearchRedirectUrl(rawUrl) || String(rawUrl || '').trim();
  if (!clean || !/^https?:\/\/[^/]+\.[^/]+/i.test(clean) || /^https?:\/\/\//i.test(clean)) {
    return true;
  }
  const lower = clean.toLowerCase();
  if (
    /google\.[a-z.]+\/search\?/i.test(lower) ||
    /^https?:\/\/(?:www\.)?google\.[a-z.]+\/?(?:\?.*)?$/i.test(lower) ||
    /youtube\.com\/results\?search_query=/i.test(lower) ||
    /reddit\.com\/search\/?\?q=/i.test(lower) ||
    /tiktok\.com\/search\?q=/i.test(lower) ||
    /(?:x\.com|twitter\.com)\/search\?q=/i.test(lower) ||
    /imdb\.com\/find\/?\?q=/i.test(lower) ||
    /duckduckgo\.com\/\?q=/i.test(lower) ||
    /bing\.com\/search\?q=/i.test(lower) ||
    /pinterest\.[a-z.]+\/search\//i.test(lower) ||
    /instagram\.com\/accounts\/login/i.test(lower) ||
    /^https?:\/\/(?:www\.)?instagram\.com\/?(?:\?hl=[a-z-]+)?$/i.test(lower)
  ) {
    return true;
  }
  return false;
}

export function sanitizeImageOriginTitleAndSummary(rawText: string, fallbackText: string): string {
  const cleaned = String(rawText || '').trim();
  if (!cleaned) return fallbackText;
  return cleaned
    .replace(
      /No Exact Video Source Found\s*(?:[—–-]\s*Unidentified Clip)?/gi,
      'Original Image & Post Provenance — Unindexed Still'
    )
    .replace(/\bUnidentified Clip\b/gi, 'Original Image & Post Provenance')
    .replace(/\bvideo keyframes?\b/gi, 'still image')
    .replace(/\bvideo clip\b/gi, 'still photograph');
}

export function parseDataUrlParts(dataUrl: string): { mimeType: string; base64Data: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    return {
      mimeType: 'image/jpeg',
      base64Data: dataUrl.replace(/^data:image\/\w+;base64,/, ''),
    };
  }
  return {
    mimeType: match[1],
    base64Data: match[2],
  };
}

export function isPrioritySocialOrCreatorPostUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    /reddit\.com\/r\/[^/]+\/comments\//i.test(lower) ||
    /redd\.it\//i.test(lower) ||
    /pinterest\.[a-z.]+\/pin\//i.test(lower) ||
    /pinimg\.com\//i.test(lower) ||
    /tiktok\.com\/@[^/]+/i.test(lower) ||
    /instagram\.com\/(?:p|reel|reels)\//i.test(lower) ||
    /(?:x\.com|twitter\.com)\/[^/]+\/status\//i.test(lower) ||
    /tumblr\.com\//i.test(lower) ||
    /deviantart\.com\/[^/]+\/art\//i.test(lower) ||
    /artstation\.com\/artwork\//i.test(lower)
  );
}

export function inferPlatformHintsFromFilenameAndGeometry(params: {
  filename?: string;
  width?: number;
  height?: number;
}): string {
  const fname = String(params.filename || '').trim();
  const w = Number(params.width || 0);
  const h = Number(params.height || 0);
  const hints: string[] = [];

  const slugPhrase = parseFilenameSlugToSearchPhrase(fname);
  if (/-v0-[a-z0-9]{8,}/i.test(fname) || /^r_[a-z0-9_]+/i.test(fname)) {
    hints.push('Reddit image upload (i.redd.it / preview.redd.it v0 slug)');
  } else if (slugPhrase) {
    hints.push(`Descriptive post slug filename ("${slugPhrase}")`);
  } else if (/^pin\d*/i.test(fname)) {
    hints.push('Pinterest pin image export');
  }

  if (w === 736 || (w >= 730 && w <= 740 && h > w)) {
    hints.push('Pinterest 736x vertical pin resize');
  } else if (w > 0 && h > 0) {
    const ratio = w / h;
    if (Math.abs(ratio - 9 / 16) < 0.04) {
      hints.push('9:16 vertical mobile frame (TikTok / Instagram Story / Shorts / vertical selfie)');
    } else if (Math.abs(ratio - 3 / 4) < 0.05 || Math.abs(ratio - 4 / 5) < 0.05) {
      hints.push('3:4 / 4:5 portrait smartphone camera or Reddit/Instagram/Pinterest portrait post');
    } else if (Math.abs(ratio - 1) < 0.03) {
      hints.push('1:1 square social crop');
    }
  }

  return hints.join(' · ') || 'Standalone digital still / social post';
}

export function normalizeSearchQueryContractions(q: string): string {
  return String(q || '')
    .replace(/['’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isUnrelatedBrandOrCorporateHandle(handle?: string | null): boolean {
  const clean = String(handle || '').trim().toLowerCase();
  if (!clean) return true;
  if (BRAND_OR_CORPORATE_HANDLES.has(clean)) return true;
  const bare = clean.replace(/^[@u/r]+/, '');
  if (
    /^(?:vspink|victoriassecret|hottopic|fashionnova|shein|sheinofficial|brandymelville|urbanoutfitters|forever21|pacsun|lululemon|gymshark|nike|adidas|target|walmart|amazon|etsy|ebay|netflix|disney|marvel|starwars|official|store|shop|merch|brand|none|unknown|unidentified)$/i.test(
      bare
    )
  ) {
    return true;
  }
  return false;
}

export function isEligibleSocialOrImagePlatformUrl(rawUrl?: string | null): boolean {
  const url = unwrapSearchRedirectUrl(rawUrl) || String(rawUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) return false;
  const lower = url.toLowerCase();
  const domain = (extractRegistrableDomain(url) || extractDomain(url) || '').toLowerCase();
  if (/(?:youtube\.com|youtu\.be)/i.test(lower) || BARE_ECOMMERCE_CART_DOMAIN_RE.test(domain)) {
    return false;
  }
  return (
    /reddit\.com\//i.test(lower) ||
    /(?:^|\/\/)(?:i\.|preview\.)?redd\.it\//i.test(lower) ||
    /pinterest\.[a-z.]+\//i.test(lower) ||
    /pin\.it\//i.test(lower) ||
    /pinimg\.com\//i.test(lower) ||
    /tiktok\.com\//i.test(lower) ||
    /instagram\.com\//i.test(lower) ||
    /(?:x\.com|twitter\.com)\//i.test(lower) ||
    /tumblr\.com\//i.test(lower) ||
    /deviantart\.com\//i.test(lower) ||
    /artstation\.com\//i.test(lower) ||
    /imgur\.com\//i.test(lower) ||
    /flickr\.com\//i.test(lower)
  );
}

/**
 * Strict Social Media Domain Check for Earliest / Primary Post and attributedCreator.
 */
export function isStrictSocialMediaAttributionDomain(rawUrl?: string | null): boolean {
  const url = unwrapSearchRedirectUrl(rawUrl) || String(rawUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url) || isGenericSearchPlaceholderUrl(url)) return false;
  const lower = url.toLowerCase();
  if (/(?:youtube\.com|youtu\.be)/i.test(lower)) return false;
  return (
    /(?:^|\/\/|(?:www|old|new|np|i|preview)\.)(?:reddit\.com|redd\.it)\//i.test(lower) ||
    /(?:^|\/\/|(?:[a-z0-9-]+\.))?(?:pinterest\.[a-z.]+|pin\.it|pinimg\.com)\//i.test(lower) ||
    /(?:^|\/\/|(?:www|vm|vt|m)\.)?tiktok\.com\//i.test(lower) ||
    /(?:^|\/\/|(?:www\.)?)instagram\.com\//i.test(lower) ||
    /(?:^|\/\/|(?:www|mobile)\.)?(?:x\.com|twitter\.com)\//i.test(lower)
  );
}

export function isPortraitMusicOrEcommerceNoise(params: {
  url: string;
  title?: string;
  snippet?: string;
  isPortraitOrPerson?: boolean;
  isVisuallyVerified?: boolean;
  isExactSlugMatch?: boolean;
}): boolean {
  const { url, title = '', snippet = '', isVisuallyVerified = false } = params;
  if (isVisuallyVerified) return false;

  const cleanUrl = unwrapSearchRedirectUrl(url) || String(url || '').trim();
  const lowerUrl = cleanUrl.toLowerCase();
  const domain = (
    extractRegistrableDomain(cleanUrl) ||
    extractDomain(cleanUrl) ||
    extractCleanUrlHostname(cleanUrl) ||
    ''
  ).toLowerCase();
  const textHay = `${title} ${snippet}`;

  const isYoutube =
    domain === 'youtube.com' ||
    domain === 'youtu.be' ||
    lowerUrl.includes('youtube.com/') ||
    lowerUrl.includes('youtu.be/');

  if (isYoutube && EXPLICIT_YOUTUBE_LYRIC_VIDEO_RE.test(textHay)) {
    return true;
  }

  if (BARE_ECOMMERCE_CART_DOMAIN_RE.test(domain)) {
    return true;
  }

  return false;
}

export function isCandidateExactQuotedSlugMatch(params: {
  filenameSlugQuery: string;
  title?: string;
  url?: string;
  snippet?: string;
}): boolean {
  const normSlug = normalizeSearchQueryContractions(params.filenameSlugQuery).toLowerCase();
  if (!normSlug || normSlug.length < 10) return false;

  const slugWords = normSlug.split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  if (slugWords.length < 3) return false;

  const normalizeForPhraseCheck = (s?: string) =>
    String(s || '')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const exactPhrase = slugWords.join(' ');
  const normTitle = normalizeForPhraseCheck(params.title);
  const normUrl = normalizeForPhraseCheck(params.url);
  const normSnippet = normalizeForPhraseCheck(params.snippet);

  if (
    normTitle.includes(exactPhrase) ||
    normUrl.includes(exactPhrase) ||
    normSnippet.includes(exactPhrase)
  ) {
    return true;
  }

  const contentSlugWords = slugWords.filter(
    (w) =>
      w.length >= 3 &&
      !/^(?:the|and|for|with|from|this|that|into|onto|over|under)$/i.test(w)
  );
  if (contentSlugWords.length >= 4) {
    const titleAndUrl = `${normTitle} ${normUrl}`;
    const hitCount = contentSlugWords.filter((w) => titleAndUrl.includes(w)).length;
    if (hitCount / contentSlugWords.length >= 0.85) {
      return true;
    }
  }

  return false;
}

export function computeBufferColorEntropySignature(buffer: Buffer): number[] {
  const bins = new Array<number>(24).fill(0);
  if (!buffer || buffer.length === 0) return bins;

  const startOffset = buffer.length > 512 ? 160 : 0;
  const effectiveLen = Math.max(1, buffer.length - startOffset);
  const sampleCount = Math.min(768, effectiveLen);

  for (let i = 0; i < sampleCount; i++) {
    const pos = startOffset + Math.floor(((i + 0.5) / sampleCount) * effectiveLen);
    const rByte = buffer[Math.min(buffer.length - 1, pos)] ?? 0;
    const gByte = buffer[Math.min(buffer.length - 1, pos + 1)] ?? rByte;
    const bByte = buffer[Math.min(buffer.length - 1, pos + 2)] ?? rByte;

    const rBin = (rByte >> 5) & 0x07;
    const gBin = 8 + ((gByte >> 5) & 0x07);
    const bBin = 16 + ((bByte >> 5) & 0x07);

    bins[rBin] += 1;
    bins[gBin] += 1;
    bins[bBin] += 1;
  }

  const normDenom = Math.max(1, sampleCount * 3);
  for (let b = 0; b < 24; b++) {
    bins[b] = bins[b] / normDenom;
  }
  return bins;
}

export function computeColorHistogramSimilarityPercent(sigA: number[], sigB: number[]): number {
  if (!sigA.length || !sigB.length || sigA.length !== sigB.length) return 0;
  let intersection = 0;
  for (let i = 0; i < sigA.length; i++) {
    intersection += Math.min(sigA[i] || 0, sigB[i] || 0);
  }
  return Math.max(0, Math.min(100, Math.round(intersection * 100)));
}
