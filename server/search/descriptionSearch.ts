import { GoogleGenAI, Type } from '@google/genai';
import {
  AggregatedLensMatch,
  DescriptionCandidateEntity,
  DescriptionSubjectCategory,
  GeminiDetectiveReport,
  GroundedSourceLink,
} from '../../src/types/persontrace';
import {
  buildDeterministicDescriptionSearchResult,
  buildEnrichedWebIntelligence,
  classifyMatchVariant,
  computeVideoContentAutoTags,
  extractDomain,
} from '../../src/utils/searchHelpers';
import {
  classifyThumbnailQualityTier,
  computeResultDisplayDomain,
  DescriptionSerpSearchResultItem,
  isEncyclopediaOrBioUrl,
  isSearchEngineOrProviderName,
  parseGoogleVideosSerpResponse,
  parseGoogleWebSerpResponse,
  parseYandexWebSerpResponse,
  resolveFriendlyPlatformName,
  stripSearchEngineNamesFromList,
} from './descriptionSearchParsers';
export {
  computeResultDisplayDomain,
  isEncyclopediaOrBioUrl,
  isSearchEngineOrProviderName,
  parseGoogleVideosSerpResponse,
  parseGoogleWebSerpResponse,
  parseYandexWebSerpResponse,
  resolveFriendlyPlatformName,
  stripSearchEngineNamesFromList,
};
export type { DescriptionSerpSearchResultItem };
import {
  buildHighResProxyImageUrl,
  isLowResSerpThumbnail,
  isProviderQuotaOrFailoverError,
  redactSecretQueryParams,
  resolveHighResPreviewImageFromSourcePage,
  sanitizeSerperQuery,
  scoreImageUrlQuality,
  SearchProviderMode,
  SearchProviderUsed,
  SerperProviderError,
  serperVideoSearch,
  serperWebSearch,
  upgradeResultImageToHighRes,
} from './serperProvider';
import {
  DEFAULT_SEARXNG_INSTANCE_URL,
  DescriptionProviderMode,
  DescriptionProviderUsed,
  isNoisySepiaOrPeerTubeEngineName,
  isNoisySepiaOrPeerTubeMirrorUrl,
  normalizeSearxngBaseUrl,
  querySearxngInstance,
  SearxngCategory,
} from './searxngProvider';
import {
  extractCleanUrlHostname,
  unwrapSearchRedirectUrl,
  upgradeMediaThumbnailResolution,
} from './searchUtils';
import {
  enrichMissingThumbnails,
  isGenericDirectoryOrCategoryPage,
  isGenericPlaceholderOrLoginWallThumbnail,
  isNoisySepiaOrPeerTubeResult,
  isStrictYouTubeUrl,
  normalizeTitleForDedup,
  normalizeUrlForEnricher,
  rankAndFilterResults,
} from './resultEnricher';
import {
  applySmartQueryBoost,
  CustomBoostDomainsMap,
  detectSearchIntent,
  getSearchProfile,
  getTargetPlatformsSummaryForCategory,
  isProfileOnlySocialLink,
  isValidSearchCategory,
  normalizeDomainList,
  ResolvedSearchCategory,
  SearchCategory,
  SearchDepthMode,
  UNFILTERED_PENALIZED_SPORTS_AND_NEWS_DOMAINS,
  unpackIntentRoutingEnvelope,
  urlMatchesDomainList,
} from './intentRouter';
import {
  EXHAUSTED_FRESH_RESULTS_MESSAGE,
  executeDeepFanoutSearxngSearch,
} from './deepFanout';
import {
  fetchZeroKeyDuckDuckGoFallback,
  isBlockedAnimatedOrBooruNsfw,
  isBlockedByPermanentAbuseGuard,
  isBlockedByPermanentMinorSafetyGuard,
  isExplicitNsfwResultOnSfwSearch,
  QaTelemetrySummary,
  runQaFusionPipeline,
} from './qaEngine';
import {
  fetchDirectDuckDuckGoWeb,
  fetchDirectRedditSearch,
  fetchYouTubeDataApiVideos,
  FreeProviderSearchItem,
} from './freeProviders';

function normalizeUrlForDedup(rawUrl: string): string {
  return normalizeUrlForEnricher(rawUrl);
}

export type DescriptionSearchEngineMode = 'google_videos' | 'google' | 'yandex' | 'all';

export type SearchAccuracyIntent =
  | 'adult_performer_or_video'
  | 'anime_or_animation'
  | 'movie_or_tv_scene'
  | 'gaming_or_stream'
  | 'music_or_performance'
  | 'viral_social_or_creator'
  | 'object_or_product'
  | 'general_video';

export interface SearchIntentProfile {
  intent: SearchAccuracyIntent;
  intentLabel: string;
  targetPlatformsLabel: string;
  autoSafeSearchOff: boolean;
  effectiveSafeSearchOff: boolean;
  coreSubjectQuery: string;
  gearedQueries: string[];
  preferredDomains: string[];
}

export interface DescriptionSerpApiStatusTelemetry {
  configured: boolean;
  serperConfigured?: boolean;
  searxngConfigured?: boolean;
  searxngUrl?: string;
  called: boolean;
  providerMode?: DescriptionProviderMode | SearchProviderMode;
  providerUsed?: DescriptionProviderUsed | SearchProviderUsed;
  matchedEngines?: string[];
  zeroCreditUsed?: boolean;
  searxngError?: string;
  engine: DescriptionSearchEngineMode;
  enginesExecuted: Array<'google_videos' | 'google' | 'yandex'>;
  callsMade: number;
  totalResults: number;
  googleVideosCount: number;
  googleWebCount: number;
  yandexWebCount: number;
  safeSearchOff: boolean;
  autoSafeSearchOff?: boolean;
  categoryRequested?: SearchCategory;
  resolvedCategory?: ResolvedSearchCategory;
  intentReason?: string;
  smartQueryBoostUsed?: boolean;
  searchBothCategoriesUsed?: boolean;
  intentDetected?: SearchAccuracyIntent;
  intentLabel?: string;
  targetPlatformsLabel?: string;
  irrelevantFilteredCount?: number;
  excludeEncyclopedia: boolean;
  smartQueryUsed: boolean;
  executedQueries: string[];
  searchDepth?: SearchDepthMode;
  searchRound?: number;
  anglesSearched?: number;
  pagesSearched?: number[];
  timeRangeUsed?: string;
  freshResultsCount?: number;
  previouslySeenHiddenCount?: number;
  exhaustedFreshResults?: boolean;
  exhaustedFreshMessage?: string;
  yandexSkippedInSearxngOnlyMode?: boolean;
  yandexSkipNote?: string;
  fallbackUsed?: boolean;
  qaTelemetry?: QaTelemetrySummary;
  error?: string;
}

const FORBIDDEN_OR_BLOCKED_DOMAINS = [
  'dailymotion.com',
  'dai.ly',
];

export const ADULT_VIDEO_AND_PERFORMER_DOMAINS = [
  'pornhub.com',
  'xvideos.com',
  'xhamster.com',
  'spankbang.com',
  'eporner.com',
  'xnxx.com',
  'redtube.com',
  'youporn.com',
  'tube8.com',
  'beeg.com',
  'tnaflix.com',
  'motherless.com',
  'hqporner.com',
  'sxyprn.com',
  'daftsex.com',
  'iafd.com',
  'freeones.com',
  'boobpedia.com',
  'babepedia.com',
  'indexxx.com',
  'thenude.com',
  'data18.com',
  'thelordofporn.com',
  'brazzers.com',
  'vixen.com',
  'blacked.com',
  'tushy.com',
  'deeper.com',
  'adulttime.com',
  'naughtyamerica.com',
  'realitykings.com',
  'teamskeet.com',
  'bangbros.com',
  'mofos.com',
  'evilangel.com',
  'kink.com',
  'onlyfans.com',
  'fansly.com',
  'manyvids.com',
  'chaturbate.com',
  'stripchat.com',
  'javhd.com',
  'javlibrary.com',
  'javdb.com',
  'r18.com',
  'dmm.co.jp',
  'playboy.com',
  'penthouse.com',
];

const KNOWN_ADULT_PERFORMER_NAMES_REGEX =
  /\b(riley\s+reid|mia\s+khalifa|lana\s+rhoades|abella\s+danger|angela\s+white|eva\s+elfie|belle\s+delphine|adriana\s+chechik|sasha\s+grey|jenna\s+jameson|lisa\s+ann|mia\s+malkova|emily\s+willis|gabbie\s+carter|autumn\s+falls|violet\s+myers|elsa\s+jean|valentina\s+nappi|brandi\s+love|cory\s+chase|kendra\s+lust|alexis\s+texas|dani\s+daniels|gianna\s+michaels|asa\s+akira|hitomi\s+tanaka|yua\s+mikami|eimi\s+fukada|rae\s+lil\s+black|sweetie\s+fox|lena\s+paul|melody\s+marks|kira\s+noir|maitland\s+ward|savanna\s+sixx|skylar\s+vox|blake\s+blossom|jia\s+lissa|leah\s+gotti|dillion\s+harper|remy\s+lacroix|tori\s+black|nicole\s+aniston|kelsi\s+monroe|mandy\s+muse|jordi\s+el\s+nino|johnny\s+sins)\b/i;

const ADULT_INTENT_KEYWORDS_REGEX =
  /\b(adult\s+actress|adult\s+actor|adult\s+performer|adult\s+star|adult\s+model|adult\s+film|adult\s+video|adult\s+movie|adult\s+scene|adult\s+clip|adult\s+site|adult\s+creator|adult\s+entertainer|porn\s*star|porn\s+actress|porn\s+actor|porn\s+video|porn\s+scene|porn\s+clip|porn\s+model|porn|porno|xxx|nsfw|av\s+actress|av\s+idol|jav\s+actress|jav\s+idol|jav\s+model|jav\s+code|jav|gravure\s+idol|cam\s*girl|cam\s*model|onlyfans|fansly|manyvids|brazzers|vixen|blacked|tushy|deeper|slayed|milfy|team\s*skeet|reality\s*kings|bang\s*bros|mofos|naughty\s*america|digital\s*playground|twistys|babes\.com|metart|playboy|penthouse|hustler|evil\s*angel|dorcel|sweetheart\s*video|girlsway|adult\s*time|kink\.com|pornhub|xvideos|xhamster|spankbang|eporner|xnxx|redtube|youporn|tube8|beeg|tnaflix|motherless|iafd|freeones|boobpedia|babepedia|indexxx|thenude|uncensored|hentai|rule34|erotic|nude\s+scene|sex\s+scene)\b/i;

/**
 * Checks whether a URL or domain belongs to a forbidden/blocked host such as Dailymotion (`dailymotion.com` / `dai.ly`)
 * which returns HTTP 403 Forbidden on thumbnails and video links.
 */
export function isForbiddenOrBlockedSearchUrl(urlOrDomain: string): boolean {
  const lower = String(urlOrDomain || '').toLowerCase().trim();
  if (!lower) return false;
  const domain = extractDomain(lower).toLowerCase();
  return FORBIDDEN_OR_BLOCKED_DOMAINS.some(
    (d) => domain === d || domain.endsWith(`.${d}`) || lower.includes(d)
  );
}

/**
 * Checks whether a URL or domain belongs to an adult video platform or adult performer index database.
 */
export function isAdultVideoOrPerformerDomain(urlOrDomain: string): boolean {
  const lower = String(urlOrDomain || '').toLowerCase().trim();
  if (!lower) return false;
  const domain = extractDomain(lower).toLowerCase();
  return ADULT_VIDEO_AND_PERFORMER_DOMAINS.some(
    (d) => domain === d || domain.endsWith(`.${d}`) || lower.includes(d)
  );
}



/**
 * Counts words in a natural-language description.
 */
export function countDescriptionWords(text: string): number {
  const cleaned = String(text || '').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

/**
 * Extracts a clean core subject query from a natural-language description by stripping conversational framing.
 */
export function extractCoreSubjectKeywords(text: string): string {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const stripped = raw
    .replace(
      /^(i\s+am\s+|i'm\s+)?(looking\s+for|trying\s+to\s+find|searching\s+for|find\s+me|can\s+you\s+find|who\s+is|what\s+is)\s+(a|an|the)?\s*/i,
      ''
    )
    .replace(/\b(video\s+where|clip\s+where|scene\s+where|that\s+has|who\s+has|with\s+a)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped || raw;
}

/**
 * Detects the user's specialized search intent from their description, subject category, and optional hints,
 * gearing outgoing queries, SafeSearch mode, and domain ranking toward the most accurate results.
 * For example, when the user describes an adult actress or adult video scene (or selects Unfiltered 18+), automatically enables
 * `safeSearchOff`, gears queries toward adult video platforms & performer databases, and ranks adult video sites first.
 */
export function detectSearchIntentProfile(params: {
  description: string;
  subjectCategory?: DescriptionSubjectCategory;
  resolvedCategory?: ResolvedSearchCategory | SearchCategory;
  eraOrYearHint?: string;
  quoteOrDialogueHint?: string;
  visualDetailsHint?: string;
  safeSearchOff?: boolean;
}): SearchIntentProfile {
  const cleanDesc = String(params.description || '').trim();
  const cleanEra = String(params.eraOrYearHint || '').trim();
  const cleanQuote = String(params.quoteOrDialogueHint || '').trim();
  const cleanVisual = String(params.visualDetailsHint || '').trim();
  const combinedText = [cleanDesc, cleanVisual, cleanQuote, cleanEra]
    .filter(Boolean)
    .join(' ')
    .trim();

  const coreBase = extractCoreSubjectKeywords(cleanDesc);
  const coreWithHints = [
    coreBase,
    cleanVisual && !coreBase.toLowerCase().includes(cleanVisual.toLowerCase()) ? cleanVisual : '',
    cleanQuote && !coreBase.toLowerCase().includes(cleanQuote.toLowerCase()) ? `"${cleanQuote}"` : '',
    cleanEra && !coreBase.toLowerCase().includes(cleanEra.toLowerCase()) ? cleanEra : '',
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 1. Check for Adult Actress / Performer / Adult Video Scene Intent ONLY when Global Safe Mode is OFF (safeSearchOff === true)
  const allowUnfiltered = params.safeSearchOff === true;
  const isAdultIntent =
    allowUnfiltered &&
    (params.resolvedCategory === 'unfiltered' ||
      ADULT_INTENT_KEYWORDS_REGEX.test(combinedText) ||
      KNOWN_ADULT_PERFORMER_NAMES_REGEX.test(combinedText));

  if (isAdultIntent) {
    // Strip redundant generic phrase "adult actress" from core subject when formulating site-targeted query
    // while keeping any specific physical descriptors, names, studios, or scene traits
    const strippedAdultSubject = coreWithHints
      .replace(/\b(an?\s+)?(adult\s+actress|adult\s+performer|adult\s+star|porn\s*star|porn\s+actress)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const subjectForAdultQuery = strippedAdultSubject.length >= 3 ? strippedAdultSubject : coreWithHints;

    const hasExplicitAdultTerm = /\b(porn|xxx|pornhub|xvideos|xhamster|spankbang|jav|brazzers|vixen|onlyfans|hentai)\b/i.test(
      coreWithHints
    );
    const primaryAdultQuery = hasExplicitAdultTerm
      ? `${coreWithHints} video scene`.replace(/\s+/g, ' ').trim()
      : `${subjectForAdultQuery} pornstar adult actress porn video scene`.replace(/\s+/g, ' ').trim();

    const secondaryAdultSitesQuery = `${subjectForAdultQuery} pornhub xvideos xhamster spankbang iafd freeones boobpedia`
      .replace(/\s+/g, ' ')
      .trim();

    return {
      intent: 'adult_performer_or_video',
      intentLabel: 'Adult Performer & Video Index',
      targetPlatformsLabel: getTargetPlatformsSummaryForCategory('unfiltered'),
      autoSafeSearchOff: true,
      effectiveSafeSearchOff: true,
      coreSubjectQuery: subjectForAdultQuery,
      gearedQueries: [primaryAdultQuery, secondaryAdultSitesQuery],
      preferredDomains: ADULT_VIDEO_AND_PERFORMER_DOMAINS,
    };
  }

  // 2. Anime / Animation Intent
  if (
    params.resolvedCategory === 'anime' ||
    params.subjectCategory === 'anime_gaming' ||
    /\b(anime|manga|ova|crunchyroll|anilist|myanimelist|shonen|isekai|studio\s+ghibli|mappa|ufotable|toei|vtuber|donghua)\b/i.test(
      combinedText
    )
  ) {
    const q1 = /\b(anime|episode|scene|clip)\b/i.test(coreWithHints)
      ? coreWithHints
      : `${coreWithHints} anime episode scene clip`;
    const q2 = `${coreBase} anime fight scene episode youtube crunchyroll`.trim();
    return {
      intent: 'anime_or_animation',
      intentLabel: 'Anime & Animation Scene Index',
      targetPlatformsLabel: getTargetPlatformsSummaryForCategory('anime'),
      autoSafeSearchOff: false,
      effectiveSafeSearchOff: Boolean(params.safeSearchOff),
      coreSubjectQuery: coreWithHints,
      gearedQueries: [q1, q2],
      preferredDomains: [
        'youtube.com',
        'youtu.be',
        'crunchyroll.com',
        'myanimelist.net',
        'anilist.co',
        'reddit.com',
        'tiktok.com',
        'bilibili.com',
      ],
    };
  }

  // 3. Gaming / Stream Clip Intent
  if (
    params.resolvedCategory === 'gaming' ||
    /\b(gameplay|walkthrough|boss\s+fight|cutscene|speedrun|twitch\s+clip|esports|playstation|xbox|nintendo|steam\s+game|elden\s+ring|gta|fortnite|minecraft|valorant)\b/i.test(
      combinedText
    )
  ) {
    const q1 = /\b(gameplay|cutscene|clip|video)\b/i.test(coreWithHints)
      ? coreWithHints
      : `${coreWithHints} gameplay cutscene video`;
    const q2 = `${coreBase} full gameplay clip youtube twitch`.trim();
    return {
      intent: 'gaming_or_stream',
      intentLabel: 'Gaming & Stream Clip Index',
      targetPlatformsLabel: getTargetPlatformsSummaryForCategory('gaming'),
      autoSafeSearchOff: false,
      effectiveSafeSearchOff: Boolean(params.safeSearchOff),
      coreSubjectQuery: coreWithHints,
      gearedQueries: [q1, q2],
      preferredDomains: [
        'youtube.com',
        'youtu.be',
        'twitch.tv',
        'tiktok.com',
        'reddit.com',
        'ign.com',
        'gamespot.com',
      ],
    };
  }

  // 4. Music Video / Live Performance Intent
  if (
    params.resolvedCategory === 'music' ||
    /\b(music\s+video|official\s+video|live\s+performance|concert|lyrics|song\s+by|rapper|singer|mtv|vevo|boiler\s+room)\b/i.test(
      combinedText
    )
  ) {
    const q1 = /\b(music\s+video|official|live|song)\b/i.test(coreWithHints)
      ? coreWithHints
      : `${coreWithHints} official music video live`;
    const q2 = `${coreBase} music video youtube vimeo`.trim();
    return {
      intent: 'music_or_performance',
      intentLabel: 'Music Video & Live Performance Index',
      targetPlatformsLabel: getTargetPlatformsSummaryForCategory('music'),
      autoSafeSearchOff: false,
      effectiveSafeSearchOff: Boolean(params.safeSearchOff),
      coreSubjectQuery: coreWithHints,
      gearedQueries: [q1, q2],
      preferredDomains: [
        'youtube.com',
        'youtu.be',
        'vimeo.com',
        'tiktok.com',
        'soundcloud.com',
        'genius.com',
      ],
    };
  }

  // 5. Movie or TV Clip Intent
  if (
    params.resolvedCategory === 'movies_tv' ||
    params.subjectCategory === 'movie_tv_scene' ||
    /\b(movie|film|tv\s+show|tv\s+series|season\s+\d|episode\s+\d|trailer|scene|cinema|netflix|hbo|disney|marvel|dc\s+comics|a24)\b/i.test(
      combinedText
    )
  ) {
    const q1 = /\b(scene|clip|trailer|video)\b/i.test(coreWithHints)
      ? coreWithHints
      : `${coreWithHints} movie tv scene clip`;
    const q2 = `${coreBase} full scene video youtube`.trim();
    return {
      intent: 'movie_or_tv_scene',
      intentLabel: 'Film & Television Scene Index',
      targetPlatformsLabel: getTargetPlatformsSummaryForCategory('movies_tv'),
      autoSafeSearchOff: false,
      effectiveSafeSearchOff: Boolean(params.safeSearchOff),
      coreSubjectQuery: coreWithHints,
      gearedQueries: [q1, q2],
      preferredDomains: [
        'youtube.com',
        'youtu.be',
        'vimeo.com',
        'tiktok.com',
        'reddit.com',
        'archive.org',
      ],
    };
  }

  // 6. Object or Product Intent
  if (params.subjectCategory === 'object_product') {
    const q1 = coreWithHints;
    const q2 = `${coreBase} review video showcase`.trim();
    return {
      intent: 'object_or_product',
      intentLabel: 'Product & Object Visual Index',
      targetPlatformsLabel: 'YouTube Reviews, Reddit, Official Product Pages',
      autoSafeSearchOff: false,
      effectiveSafeSearchOff: Boolean(params.safeSearchOff),
      coreSubjectQuery: coreWithHints,
      gearedQueries: [q1, q2],
      preferredDomains: ['youtube.com', 'youtu.be', 'reddit.com', 'amazon.com'],
    };
  }

  // 7. Viral Social / Creator or General Video
  if (
    params.resolvedCategory === 'social' ||
    params.subjectCategory === 'viral_clip_meme' ||
    params.subjectCategory === 'person_character' ||
    /\b(tiktok|reel|youtuber|influencer|meme|viral|podcast|streamer|vlog|interview)\b/i.test(
      combinedText
    )
  ) {
    const q1 = coreWithHints;
    const q2 = `${coreBase} video clip youtube tiktok reddit`.trim();
    return {
      intent: 'viral_social_or_creator',
      intentLabel: 'Creator & Viral Video Index',
      targetPlatformsLabel: getTargetPlatformsSummaryForCategory('social'),
      autoSafeSearchOff: false,
      effectiveSafeSearchOff: Boolean(params.safeSearchOff),
      coreSubjectQuery: coreWithHints,
      gearedQueries: [q1, q2],
      preferredDomains: [
        'youtube.com',
        'youtu.be',
        'tiktok.com',
        'instagram.com',
        'x.com',
        'twitter.com',
        'reddit.com',
        'twitch.tv',
      ],
    };
  }

  return {
    intent: 'general_video',
    intentLabel: 'Multi-Engine Video & Web Accuracy Index',
    targetPlatformsLabel: getTargetPlatformsSummaryForCategory('general'),
    autoSafeSearchOff: false,
    effectiveSafeSearchOff: Boolean(params.safeSearchOff),
    coreSubjectQuery: coreWithHints,
    gearedQueries: [coreWithHints],
    preferredDomains: [
      'youtube.com',
      'youtu.be',
      'vimeo.com',
      'tiktok.com',
      'reddit.com',
      'archive.org',
      'x.com',
    ],
  };
}

/**
 * Formats and sanitizes an outgoing search query.
 * Never appends `-site:wikipedia.org`, `-site:imdb.com`, or any `site:` / `-site:` operators
 * (which trigger "Query pattern not allowed for free accounts" on Serper.dev).
 * The "Hide Wikipedia/Bios" (`excludeEncyclopedia`) toggle is handled strictly in post-processing
 * by filtering out results whose domain matches `wikipedia.org`, `wikimedia.org`, or `imdb.com`.
 */
export function formatOutgoingQueryForEngine(params: {
  baseQuery: string;
  engine: 'google_videos' | 'google' | 'yandex';
  excludeEncyclopedia: boolean;
}): string {
  return sanitizeSerperQuery(params.baseQuery);
}

/**
 * Builds 1-2 crisp heuristic search queries when description is <= 6 words or Gemini rewrite is skipped/unavailable.
 * Incorporates Intent Gearing so adult performer/video or domain-specific queries are automatically targeted.
 */
export function buildBaselineSearchQueries(params: {
  description: string;
  subjectCategory?: DescriptionSubjectCategory;
  eraOrYearHint?: string;
  quoteOrDialogueHint?: string;
  visualDetailsHint?: string;
  safeSearchOff?: boolean;
}): string[] {
  const intentProfile = detectSearchIntentProfile(params);
  if (intentProfile.intent === 'adult_performer_or_video') {
    return intentProfile.gearedQueries.slice(0, 2);
  }

  const cleanDesc = String(params.description || '').trim();
  const cleanEra = String(params.eraOrYearHint || '').trim();
  const cleanQuote = String(params.quoteOrDialogueHint || '').trim();
  const cleanVisual = String(params.visualDetailsHint || '').trim();

  const parts = [cleanDesc];
  if (cleanVisual && !cleanDesc.toLowerCase().includes(cleanVisual.toLowerCase())) {
    parts.push(cleanVisual);
  }
  if (cleanQuote && !cleanDesc.toLowerCase().includes(cleanQuote.toLowerCase())) {
    parts.push(`"${cleanQuote}"`);
  }
  if (cleanEra && !cleanDesc.toLowerCase().includes(cleanEra.toLowerCase())) {
    parts.push(cleanEra);
  }

  const primaryQuery = parts.join(' ').replace(/\s+/g, ' ').trim();
  const queries: string[] = [primaryQuery];

  // If word count > 6 and no Gemini rewrite was used, also add a compact keyword-focused secondary query
  const stopWords = new Set([
    'a',
    'an',
    'the',
    'in',
    'on',
    'at',
    'of',
    'for',
    'to',
    'with',
    'and',
    'or',
    'that',
    'this',
    'is',
    'was',
    'were',
    'are',
    'looking',
    'trying',
    'find',
    'video',
    'clip',
    'where',
    'someone',
    'somebody',
    'there',
  ]);
  const words = cleanDesc
    .replace(/[^\w\s'-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stopWords.has(w.toLowerCase()));

  if (words.length >= 4) {
    const compact = [
      words.slice(0, 6).join(' '),
      cleanQuote ? `"${cleanQuote}"` : '',
      cleanEra,
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
    if (compact && compact.toLowerCase() !== primaryQuery.toLowerCase()) {
      queries.push(compact);
    }
  } else if (
    intentProfile.gearedQueries.length > 1 &&
    intentProfile.gearedQueries[1].toLowerCase() !== primaryQuery.toLowerCase()
  ) {
    queries.push(intentProfile.gearedQueries[1]);
  }

  return queries.slice(0, 2);
}

/**
 * Smart Query Mode: If description has > 6 words, uses Gemini (gemini-3.5-flash-lite / gemini-4-hydrogen / gemini-3.1-flash-lite)
 * ONLY to rewrite the natural-language description into 1-2 crisp search queries for SearXNG / Serper / SerpApi.
 */
export async function rewriteLongDescriptionIntoCrispQueries(params: {
  description: string;
  subjectCategory?: DescriptionSubjectCategory;
  eraOrYearHint?: string;
  quoteOrDialogueHint?: string;
  visualDetailsHint?: string;
  safeSearchOff?: boolean;
  aiClient?: GoogleGenAI | null;
}): Promise<{ queries: string[]; smartQueryUsed: boolean }> {
  const intentProfile = detectSearchIntentProfile(params);
  const baseline = buildBaselineSearchQueries(params);
  const wordCount = countDescriptionWords(params.description);

  if (wordCount <= 6 || !params.aiClient) {
    return { queries: baseline, smartQueryUsed: false };
  }

  const intentGuidance =
    intentProfile.intent === 'adult_performer_or_video'
      ? `CRITICAL ADULT PERFORMER / VIDEO INTENT RULE: The user is searching for an adult actress/performer or adult video scene. If you recognize the exact adult actress/performer name or studio from the description, include her exact stage name + "porn video scene" in Query 1, and her stage name + "pornhub xvideos xhamster iafd freeones boobpedia" in Query 2. Gear queries directly toward adult video sites and adult performer databases.`
      : `If you recognize the exact movie, show, anime, meme, viral clip, creator, or song from the description, include its exact title/name in Query 1 and the specific scene/clip keywords in Query 2 (targeting ${intentProfile.targetPlatformsLabel}).`;

  const prompt = `Rewrite the user's natural-language video/web search description into 1 or 2 crisp, high-recall search engine queries designed to find the specific video clip, scene, performer, episode, upload, or source webpage (NOT a generic Wikipedia biography).
${intentGuidance}
Keep each query concise (3 to 9 words). Do NOT include -site: operators.

User Description: "${params.description.trim()}"
Detected Intent: "${intentProfile.intentLabel}"
Category: "${params.subjectCategory || 'any'}"${params.visualDetailsHint ? `\nVisual Details: "${params.visualDetailsHint.trim()}"` : ''}${params.quoteOrDialogueHint ? `\nSpoken Quote / Text: "${params.quoteOrDialogueHint.trim()}"` : ''}${params.eraOrYearHint ? `\nEra / Year: "${params.eraOrYearHint.trim()}"` : ''}`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      queries: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: '1 or 2 crisp search queries geared toward the detected intent',
      },
    },
    required: ['queries'],
  };

  // Try gemini-3.5-flash-lite first, with fallback to gemini-4-hydrogen and gemini-3.1-flash-lite
  const candidateModels = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'];

  for (const modelName of candidateModels) {
    try {
      const timeoutPromise = new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), 2200)
      );
      const response = await Promise.race([
        params.aiClient.models.generateContent({
          model: modelName,
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          config: {
            responseMimeType: 'application/json',
            responseSchema,
          },
        }),
        timeoutPromise,
      ]);

      if (response && response.text) {
        const raw = response.text.trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(raw) as { queries?: unknown[] };
        if (Array.isArray(parsed.queries)) {
          const cleaned = parsed.queries
            .map((q) => String(q || '').trim())
            .filter((q) => q.length > 1)
            .slice(0, 2);
          if (cleaned.length > 0) {
            // If adult intent is active, ensure at least one query includes adult video/database keywords
            if (intentProfile.intent === 'adult_performer_or_video') {
              const combinedCleaned = cleaned.join(' ').toLowerCase();
              if (
                !/\b(porn|pornhub|xvideos|xhamster|spankbang|iafd|freeones|boobpedia|xxx|jav|actress|pornstar)\b/i.test(
                  combinedCleaned
                )
              ) {
                cleaned[0] = `${cleaned[0]} porn video scene`;
                cleaned[1] = `${cleaned[0].replace(/\s+porn\s+video\s+scene$/i, '')} pornhub xvideos xhamster iafd freeones`;
              } else if (cleaned.length === 1 && intentProfile.gearedQueries[1]) {
                cleaned.push(intentProfile.gearedQueries[1]);
              }
            }
            return { queries: cleaned.slice(0, 2), smartQueryUsed: true };
          }
        }
      }
    } catch {
      // Try next model or fall back to baseline
    }
  }

  return { queries: baseline, smartQueryUsed: false };
}



/**
 * Deduplicates and ranks merged SearXNG/SerpApi/Serper results across engines, filtering out forbidden domains
 * (`dailymotion.com` / `dai.ly`) and noisy `sepiasearch` / PeerTube mirrors, deduplicating by both normalized URL
 * and normalized title, and guaranteeing strictly unique item IDs.
 */
export function mergeAndDeduplicateDescriptionResults(
  allItems: DescriptionSerpSearchResultItem[],
  excludeEncyclopedia: boolean
): DescriptionSerpSearchResultItem[] {
  const byKey = new Map<string, DescriptionSerpSearchResultItem>();
  const titleToKey = new Map<string, string>();

  for (const item of allItems) {
    if (!item.url) continue;
    const cleanUrl = unwrapSearchRedirectUrl(item.url);
    if (!cleanUrl) continue;
    const cleanDomain = computeResultDisplayDomain(cleanUrl, item.domain);
    if (
      isBlockedAnimatedOrBooruNsfw({ ...item, url: cleanUrl, domain: cleanDomain }) ||
      isBlockedByPermanentMinorSafetyGuard({ ...item, url: cleanUrl, domain: cleanDomain }) ||
      isBlockedByPermanentAbuseGuard({ ...item, url: cleanUrl, domain: cleanDomain })
    ) {
      continue;
    }
    if (isForbiddenOrBlockedSearchUrl(cleanUrl) || isForbiddenOrBlockedSearchUrl(cleanDomain)) {
      continue;
    }
    if (
      isNoisySepiaOrPeerTubeMirrorUrl(cleanUrl) ||
      isNoisySepiaOrPeerTubeResult(item, cleanUrl)
    ) {
      continue;
    }
    if (excludeEncyclopedia && isEncyclopediaOrBioUrl(cleanUrl)) continue;

    // Strip any dailymotion 403 or generic blank silhouette avatar / placeholder thumbnail URL
    const cleanThumb =
      item.thumbnail &&
      !isForbiddenOrBlockedSearchUrl(item.thumbnail) &&
      !isGenericPlaceholderOrLoginWallThumbnail(item.thumbnail)
        ? item.thumbnail
        : undefined;
    const cleanImg =
      item.imageUrl &&
      !isForbiddenOrBlockedSearchUrl(item.imageUrl) &&
      !isGenericPlaceholderOrLoginWallThumbnail(item.imageUrl)
        ? item.imageUrl
        : cleanThumb;
    const cleanPreview =
      item.previewImageUrl &&
      !isForbiddenOrBlockedSearchUrl(item.previewImageUrl) &&
      !isGenericPlaceholderOrLoginWallThumbnail(item.previewImageUrl)
        ? item.previewImageUrl
        : cleanThumb;

    const ensuredProxyUrl =
      item.proxyImageUrl ||
      buildHighResProxyImageUrl({
        imageUrl: cleanImg || cleanPreview || cleanThumb || '',
        sourceUrl: cleanUrl,
        width: 2048,
        quality: 'high',
      }) ||
      `/api/image-proxy?sourceUrl=${encodeURIComponent(cleanUrl)}&width=2048&quality=high`;

    const cleanChannel = stripSearchEngineNamesFromList([item.channelOrAuthor])[0] || undefined;

    const sanitizedItem: DescriptionSerpSearchResultItem = {
      ...item,
      url: cleanUrl,
      domain: cleanDomain,
      platform: resolveFriendlyPlatformName(cleanUrl, item.platform),
      channelOrAuthor: cleanChannel,
      thumbnail: cleanThumb,
      imageUrl: cleanImg,
      previewImageUrl: cleanPreview,
      proxyImageUrl: ensuredProxyUrl,
    };

    const normUrl = sanitizedItem.normalizedUrl || normalizeUrlForDedup(sanitizedItem.url);
    const normTitle = normalizeTitleForDedup(sanitizedItem.title);
    // Google Videos sometimes wraps identical videos in per-request google.com/goto?url=... opaque tokens across queries
    const isOpaqueGoogleGoto = normUrl.startsWith('google.com/goto');
    const urlDedupKey = isOpaqueGoogleGoto
      ? `goto::${sanitizedItem.title.trim().toLowerCase()}::${(sanitizedItem.channelOrAuthor || '').trim().toLowerCase()}::${(sanitizedItem.duration || '').trim()}`
      : normUrl;

    const existingTitleKey = normTitle.length >= 4 ? titleToKey.get(normTitle) : undefined;
    const dedupKey = byKey.has(urlDedupKey)
      ? urlDedupKey
      : existingTitleKey && byKey.has(existingTitleKey)
        ? existingTitleKey
        : urlDedupKey;

    const existing = byKey.get(dedupKey);
    if (!existing) {
      const initialEngines = Array.from(
        new Set(
          [
            ...(Array.isArray(sanitizedItem.engines) ? sanitizedItem.engines : []),
            ...(Array.isArray(sanitizedItem.matchedEngines) ? sanitizedItem.matchedEngines : []),
            sanitizedItem.engine,
          ].filter((eng) => Boolean(eng) && !isNoisySepiaOrPeerTubeEngineName(eng))
        )
      );
      byKey.set(dedupKey, {
        ...sanitizedItem,
        normalizedUrl: normUrl,
        engines: initialEngines,
        matchedEngines: initialEngines,
        consensusCount: Math.max(1, Number(sanitizedItem.consensusCount) || 1),
      });
      if (normTitle.length >= 4) {
        titleToKey.set(normTitle, dedupKey);
      }
    } else {
      const mergedEngines = Array.from(
        new Set(
          [
            ...(Array.isArray(existing.engines) ? existing.engines : []),
            ...(Array.isArray(existing.matchedEngines) ? existing.matchedEngines : []),
            existing.engine,
            ...(Array.isArray(sanitizedItem.engines) ? sanitizedItem.engines : []),
            ...(Array.isArray(sanitizedItem.matchedEngines) ? sanitizedItem.matchedEngines : []),
            sanitizedItem.engine,
          ].filter((eng) => Boolean(eng) && !isNoisySepiaOrPeerTubeEngineName(eng))
        )
      );
      existing.engines = mergedEngines;
      existing.matchedEngines = mergedEngines;
      existing.consensusCount =
        (existing.consensusCount || 1) + Math.max(1, Number(sanitizedItem.consensusCount) || 1);

      // Compare image quality scores and keep whichever entry has the highest-resolution >=1080p/2048px image
      const existingBestImg = existing.imageUrl || existing.previewImageUrl || existing.thumbnail;
      const incomingBestImg =
        sanitizedItem.imageUrl || sanitizedItem.previewImageUrl || sanitizedItem.thumbnail;
      if (
        incomingBestImg &&
        scoreImageUrlQuality(incomingBestImg) > scoreImageUrlQuality(existingBestImg)
      ) {
        existing.thumbnail = sanitizedItem.thumbnail || incomingBestImg;
        existing.imageUrl = sanitizedItem.imageUrl || incomingBestImg;
        existing.previewImageUrl = sanitizedItem.previewImageUrl || incomingBestImg;
        existing.proxyImageUrl = sanitizedItem.proxyImageUrl || existing.proxyImageUrl;
        existing.thumbnailQuality = classifyThumbnailQualityTier(incomingBestImg);
      }
      if (!existing.duration && sanitizedItem.duration) existing.duration = sanitizedItem.duration;
      if (!existing.publishedDate && sanitizedItem.publishedDate) {
        existing.publishedDate = sanitizedItem.publishedDate;
      }
      if (!existing.channelOrAuthor && sanitizedItem.channelOrAuthor) {
        existing.channelOrAuthor = sanitizedItem.channelOrAuthor;
      }
      if (sanitizedItem.isVideo) existing.isVideo = true;
    }
  }

  const sorted = Array.from(byKey.values()).sort((a, b) => {
    // Prioritize actual video results with thumbnails or durations when google_videos / all is selected
    const aVideoScore = (a.engine === 'google_videos' ? 2 : 0) + (a.isVideo ? 1 : 0);
    const bVideoScore = (b.engine === 'google_videos' ? 2 : 0) + (b.isVideo ? 1 : 0);
    if (bVideoScore !== aVideoScore) return bVideoScore - aVideoScore;
    return a.position - b.position;
  });

  // Assign a guaranteed-unique id per merged result so React keys never collide across multi-query runs
  return sorted.map((item, idx) => ({
    ...item,
    id: `${item.engine === 'google_videos' ? 'gv' : item.engine === 'yandex' ? 'yw' : 'gw'}_${idx + 1}_${item.normalizedUrl.slice(0, 40)}`,
  }));
}

const RELEVANCE_STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'in',
  'on',
  'at',
  'of',
  'for',
  'to',
  'with',
  'and',
  'or',
  'that',
  'this',
  'is',
  'was',
  'were',
  'are',
  'be',
  'been',
  'from',
  'by',
  'as',
  'it',
  'its',
  'into',
  'about',
  'looking',
  'trying',
  'searching',
  'find',
  'search',
  'show',
  'me',
  'video',
  'videos',
  'clip',
  'clips',
  'scene',
  'scenes',
  'where',
  'when',
  'who',
  'what',
  'which',
  'someone',
  'somebody',
  'something',
  'there',
  'have',
  'has',
  'had',
  'does',
  'did',
  'can',
  'you',
]);

/**
 * Extracts significant subject tokens from the user's description and hints for relevance scoring.
 */
export function extractSignificantSubjectTokens(params: {
  description: string;
  visualDetailsHint?: string;
  quoteOrDialogueHint?: string;
  eraOrYearHint?: string;
}): string[] {
  const combined = [
    params.description || '',
    params.visualDetailsHint || '',
    params.quoteOrDialogueHint || '',
    params.eraOrYearHint || '',
  ]
    .join(' ')
    .toLowerCase();

  const rawWords = combined
    .replace(/[^\w\s'-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^['-]+|['-]+$/g, '').trim())
    .filter((w) => w.length >= 2 && !RELEVANCE_STOP_WORDS.has(w));

  return Array.from(new Set(rawWords));
}

function subjectTokenMatchesText(
  token: string,
  normText: string,
  wordSet: Set<string>
): boolean {
  if (wordSet.has(token)) return true;
  if (token.length >= 5 && normText.includes(token)) return true;
  if (token.length >= 4) {
    const singular = token.endsWith('s') ? token.slice(0, -1) : '';
    const plural = !token.endsWith('s') ? `${token}s` : '';
    if (singular && (wordSet.has(singular) || (singular.length >= 5 && normText.includes(singular)))) {
      return true;
    }
    if (plural && (wordSet.has(plural) || (plural.length >= 5 && normText.includes(plural)))) {
      return true;
    }
  }
  return false;
}

/**
 * Scores and filters merged search results by query relevance, intent alignment (e.g., adult video sites
 * & performer databases when describing an adult actress), and thumbnail/video quality, while removing
 * completely irrelevant noise, 1-word partial matches, and forbidden domains (`dailymotion.com`).
 */
export function scoreAndFilterDescriptionResults(params: {
  items: DescriptionSerpSearchResultItem[];
  description: string;
  subjectCategory?: DescriptionSubjectCategory;
  resolvedCategory?: ResolvedSearchCategory | SearchCategory;
  visualDetailsHint?: string;
  quoteOrDialogueHint?: string;
  eraOrYearHint?: string;
  safeSearchOff?: boolean;
  excludeEncyclopedia?: boolean;
  intentProfile?: SearchIntentProfile;
}): {
  results: DescriptionSerpSearchResultItem[];
  irrelevantFilteredCount: number;
  intentProfile: SearchIntentProfile;
} {
  const intentProfile =
    params.intentProfile ||
    detectSearchIntentProfile({
      description: params.description,
      subjectCategory: params.subjectCategory,
      resolvedCategory: params.resolvedCategory,
      visualDetailsHint: params.visualDetailsHint,
      quoteOrDialogueHint: params.quoteOrDialogueHint,
      eraOrYearHint: params.eraOrYearHint,
      safeSearchOff: params.safeSearchOff,
    });

  const combinedQueryText = [
    params.description,
    params.visualDetailsHint,
    params.quoteOrDialogueHint,
    params.eraOrYearHint,
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  if (
    isBlockedAnimatedOrBooruNsfw(combinedQueryText) ||
    isBlockedByPermanentMinorSafetyGuard({ title: combinedQueryText }, combinedQueryText) ||
    isBlockedByPermanentAbuseGuard({ title: combinedQueryText }, combinedQueryText)
  ) {
    return {
      results: [],
      irrelevantFilteredCount: Array.isArray(params.items) ? params.items.length : 0,
      intentProfile,
    };
  }

  const excludeEncyclopedia = params.excludeEncyclopedia !== false;
  const allowUnfiltered =
    params.safeSearchOff === true ||
    (params.safeSearchOff === undefined && intentProfile.effectiveSafeSearchOff === true);
  const rawDeduped = mergeAndDeduplicateDescriptionResults(params.items, excludeEncyclopedia).filter(
    (item) =>
      !isBlockedAnimatedOrBooruNsfw(item, combinedQueryText) &&
      !isBlockedByPermanentMinorSafetyGuard(item, combinedQueryText) &&
      !isBlockedByPermanentAbuseGuard(item, combinedQueryText)
  );
  const deduped = allowUnfiltered
    ? rawDeduped
    : rawDeduped.filter((item) => {
        const cleanDom = computeResultDisplayDomain(item.url, item.domain);
        return !isExplicitNsfwResultOnSfwSearch(item, item.url, cleanDom);
      });
  if (deduped.length === 0) {
    return { results: [], irrelevantFilteredCount: 0, intentProfile };
  }

  const allSubjectTokens = extractSignificantSubjectTokens({
    description: params.description,
    visualDetailsHint: params.visualDetailsHint,
    quoteOrDialogueHint: params.quoteOrDialogueHint,
    eraOrYearHint: params.eraOrYearHint,
  });

  // Separate generic category tokens ("adult", "actress", "pornstar") from specific subject tokens (names, traits, studios)
  const genericAdultTokens = new Set([
    'adult',
    'actress',
    'actor',
    'performer',
    'pornstar',
    'porn',
    'star',
    'model',
    'woman',
    'girl',
    'female',
  ]);
  const specificTokens = allSubjectTokens.filter((t) => !genericAdultTokens.has(t));
  const effectiveTokens = specificTokens.length > 0 ? specificTokens : allSubjectTokens;

  const cleanQuote = String(params.quoteOrDialogueHint || '')
    .trim()
    .toLowerCase();
  const corePhrase = intentProfile.coreSubjectQuery.toLowerCase().trim();

  // Strict Relevance keyword coverage gate:
  // - For 2-word queries (like a person or character name), require BOTH words (coverage === 1.0)
  // - For 3+ word queries, require >= 0.65 coverage
  const minRequiredCoverage =
    effectiveTokens.length === 2 ? 1.0 : effectiveTokens.length >= 3 ? 0.65 : 1.0;

  const scored = deduped.map((item, idx) => {
    const titleLower = (item.title || '').toLowerCase();
    const snippetLower = (item.snippet || '').toLowerCase();
    const authorLower = (item.channelOrAuthor || '').toLowerCase();
    const urlLower = (item.url || '').toLowerCase();
    const domainLower = (item.domain || extractDomain(item.url)).toLowerCase();

    const normTitle = titleLower.replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
    const normSnippet = snippetLower.replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
    const normAuthor = authorLower.replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
    const normUrlText = urlLower.replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
    const fullText = `${normTitle} ${normSnippet} ${normAuthor} ${normUrlText}`;
    const wordSet = new Set(fullText.split(/\s+/).filter(Boolean));
    const titleWordSet = new Set(normTitle.split(/\s+/).filter(Boolean));

    let matchedTokenCount = 0;
    let titleTokenMatches = 0;

    for (const token of effectiveTokens) {
      if (subjectTokenMatchesText(token, normTitle, titleWordSet)) {
        matchedTokenCount++;
        titleTokenMatches++;
      } else if (subjectTokenMatchesText(token, fullText, wordSet)) {
        matchedTokenCount++;
      }
    }

    // Also count matches against allSubjectTokens so queries like "adult actress" still register
    let totalBroadMatches = matchedTokenCount;
    for (const token of allSubjectTokens) {
      if (!effectiveTokens.includes(token) && subjectTokenMatchesText(token, fullText, wordSet)) {
        totalBroadMatches++;
      }
    }

    const tokenCoverage =
      effectiveTokens.length > 0 ? matchedTokenCount / effectiveTokens.length : 1;

    let score = 20;

    // 1. Token overlap score
    if (effectiveTokens.length > 0) {
      score += Math.round(tokenCoverage * 34);
      score += Math.min(20, titleTokenMatches * 8);
    } else if (totalBroadMatches > 0) {
      score += Math.min(28, totalBroadMatches * 10);
    }

    // 2. Exact multi-word phrase or quote bonus
    if (corePhrase.length >= 4 && (titleLower.includes(corePhrase) || snippetLower.includes(corePhrase))) {
      score += 16;
    }
    if (cleanQuote.length >= 3 && fullText.includes(cleanQuote)) {
      score += 15;
    }

    // 3. Intent gearing & domain accuracy bonus
    let intentMatched = false;
    let domainPenalized = false;
    if (
      intentProfile.intent === 'adult_performer_or_video' ||
      params.resolvedCategory === 'unfiltered'
    ) {
      const isAdultDom =
        isAdultVideoOrPerformerDomain(item.url) || isAdultVideoOrPerformerDomain(domainLower);
      const isPenalizedSportsOrNews = urlMatchesDomainList(
        item.url,
        UNFILTERED_PENALIZED_SPORTS_AND_NEWS_DOMAINS
      );
      const isMainstreamSocialOrYoutube = urlMatchesDomainList(item.url, [
        'youtube.com',
        'youtu.be',
        'instagram.com',
        'x.com',
        'twitter.com',
      ]);
      const hasAdultContentSignals =
        /\b(porn|xxx|adult|actress|pornstar|performer|jav|av|uncensored|brazzers|vixen|blacked|tushy|onlyfans|fansly|manyvids|iafd|freeones|boobpedia|babepedia|pornhub|xvideos|xhamster|spankbang|eporner|xnxx|redtube|youporn|nude|erotic|filmography|scenes)\b/i.test(
          fullText
        );

      if (isPenalizedSportsOrNews) {
        score -= 40;
        intentMatched = false;
        domainPenalized = true;
      } else if (isAdultDom) {
        score += 42;
        intentMatched = true;
        // Mark adult video sites as video results
        if (
          /pornhub|xvideos|xhamster|spankbang|eporner|xnxx|redtube|youporn|tube8|beeg|tnaflix|motherless|brazzers|vixen|manyvids|javhd/i.test(
            domainLower
          )
        ) {
          item.isVideo = true;
        }
      } else if (isMainstreamSocialOrYoutube) {
        score -= 25;
        intentMatched = false;
        domainPenalized = true;
      } else if (hasAdultContentSignals) {
        score += 18;
        // Never award the green Matched Intent badge to non-boosted generic/social domains in unfiltered/adult mode
        intentMatched = false;
      } else {
        // Penalize non-adult generic sites when searching in unfiltered / adult performer mode
        score -= 22;
      }
    } else {
      const isPreferredDom = intentProfile.preferredDomains.some(
        (d) => domainLower === d || domainLower.endsWith(`.${d}`) || urlLower.includes(d)
      );
      if (isPreferredDom) {
        score += 18;
        intentMatched = true;
      }
    }

    // 4. Video & high-resolution thumbnail quality bonus
    const bestThumb = item.imageUrl || item.previewImageUrl || item.thumbnail;
    if (item.isVideo || item.duration) {
      score += 8;
    }
    if (bestThumb && !isLowResSerpThumbnail(bestThumb)) {
      score += 8;
    } else if (!bestThumb) {
      score -= 6;
    }

    // Small positional tie-breaker
    score -= Math.min(8, Math.floor(idx / 3));

    const clampedScore = Math.max(1, Math.min(99, score));

    // Strict Relevance keyword coverage gate:
    // - 2-word queries require coverage === 1.0 (both words)
    // - 3+ word queries require coverage >= 0.65
    // - 1-word queries require matchedTokenCount === 1
    const isRelevant =
      effectiveTokens.length === 0 ||
      tokenCoverage + 1e-6 >= minRequiredCoverage;

    return {
      item: {
        ...item,
        keywordCoverage: Number(tokenCoverage.toFixed(3)),
        relevanceScore: clampedScore,
        intentMatched,
        domainBoosted: intentMatched,
        domainPenalized,
      },
      isRelevant,
      matchedTokenCount,
      totalBroadMatches,
      clampedScore,
      originalIdx: idx,
    };
  });

  const relevantOnly = scored.filter((entry) => entry.isRelevant);
  let filteredCount = 0;
  let survivingEntries = scored;

  if (relevantOnly.length > 0) {
    survivingEntries = relevantOnly;
    filteredCount = scored.length - relevantOnly.length;
  } else {
    // If no result met strict multi-word coverage (e.g. mock test payload with generic title "Failover SerpApi Video Match"),
    // keep broad matches / top scores as fallback so real failover results are not completely dropped
    const broadMatched = scored.filter((e) => e.totalBroadMatches > 0 || e.item.intentMatched || e.clampedScore >= 20);
    if (broadMatched.length > 0) {
      survivingEntries = broadMatched;
      filteredCount = scored.length - broadMatched.length;
    }
  }

  survivingEntries.sort((a, b) => {
    if (b.item.intentMatched !== a.item.intentMatched) {
      return b.item.intentMatched ? 1 : -1;
    }
    if (b.clampedScore !== a.clampedScore) {
      return b.clampedScore - a.clampedScore;
    }
    if (b.item.isVideo !== a.item.isVideo) {
      return b.item.isVideo ? 1 : -1;
    }
    return a.originalIdx - b.originalIdx;
  });

  const finalResults = survivingEntries.map((entry, idx) => ({
    ...entry.item,
    position: idx + 1,
    id: `${entry.item.engine === 'google_videos' ? 'gv' : entry.item.engine === 'yandex' ? 'yw' : 'gw'}_${idx + 1}_${entry.item.normalizedUrl.slice(0, 40)}`,
  }));

  return {
    results: finalResults,
    irrelevantFilteredCount: filteredCount,
    intentProfile,
  };
}

/**
 * Executes a single SerpApi query against one engine (`google_videos`, `google`, or `yandex`).
 */
export async function querySingleSerpApiTextEngine(params: {
  engine: 'google_videos' | 'google' | 'yandex';
  query: string;
  apiKey: string;
  safeSearchOff: boolean;
  excludeEncyclopedia: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{
  engine: 'google_videos' | 'google' | 'yandex';
  provider: 'serpapi';
  formattedQuery: string;
  items: DescriptionSerpSearchResultItem[];
  callsMade: number;
  isQuotaOrFailoverError?: boolean;
  error?: string;
}> {
  const fetchFn = params.fetchImpl || fetch;
  const formattedQuery = formatOutgoingQueryForEngine({
    baseQuery: params.query,
    engine: params.engine,
    excludeEncyclopedia: params.excludeEncyclopedia,
  });

  if (!params.apiKey || !params.apiKey.trim()) {
    return {
      engine: params.engine,
      provider: 'serpapi',
      formattedQuery,
      items: [],
      callsMade: 0,
      isQuotaOrFailoverError: true,
      error: 'SERPAPI_KEY is not configured.',
    };
  }

  const url = new URL('https://serpapi.com/search.json');
  url.searchParams.set('engine', params.engine);
  url.searchParams.set('api_key', params.apiKey);

  if (params.engine === 'yandex') {
    url.searchParams.set('text', formattedQuery);
  } else {
    url.searchParams.set('q', formattedQuery);
    url.searchParams.set('hl', 'en');
    url.searchParams.set('gl', 'us');
    url.searchParams.set('safe', params.safeSearchOff ? 'off' : 'active');
  }

  try {
    const res = await fetchFn(url.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(25000),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      const errMsg = `SerpApi ${params.engine} failed (${res.status}): ${redactSecretQueryParams(
        errBody.slice(0, 140),
        params.apiKey
      )}`;
      return {
        engine: params.engine,
        provider: 'serpapi',
        formattedQuery,
        items: [],
        callsMade: 1,
        isQuotaOrFailoverError: isProviderQuotaOrFailoverError(res.status, errBody),
        error: errMsg,
      };
    }

    const data = (await res.json()) as Record<string, unknown>;
    if (typeof data.error === 'string' && data.error) {
      return {
        engine: params.engine,
        provider: 'serpapi',
        formattedQuery,
        items: [],
        callsMade: 1,
        isQuotaOrFailoverError: isProviderQuotaOrFailoverError(res.status, data.error),
        error: `SerpApi ${params.engine}: ${redactSecretQueryParams(data.error, params.apiKey)}`,
      };
    }

    if (params.engine === 'google_videos') {
      return {
        engine: params.engine,
        provider: 'serpapi',
        formattedQuery,
        items: parseGoogleVideosSerpResponse(data, formattedQuery, params.excludeEncyclopedia),
        callsMade: 1,
      };
    }
    if (params.engine === 'google') {
      return {
        engine: params.engine,
        provider: 'serpapi',
        formattedQuery,
        items: parseGoogleWebSerpResponse(data, formattedQuery, params.excludeEncyclopedia),
        callsMade: 1,
      };
    }
    return {
      engine: params.engine,
      provider: 'serpapi',
      formattedQuery,
      items: parseYandexWebSerpResponse(data, formattedQuery, params.excludeEncyclopedia),
      callsMade: 1,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : `SerpApi ${params.engine} network error`;
    return {
      engine: params.engine,
      provider: 'serpapi',
      formattedQuery,
      items: [],
      callsMade: 1,
      isQuotaOrFailoverError: true,
      error: redactSecretQueryParams(msg, params.apiKey),
    };
  }
}

/**
 * Executes a single Serper.dev query against `google_videos` (serperVideoSearch) or `google` (serperWebSearch).
 */
export async function querySingleSerperTextEngine(params: {
  engine: 'google_videos' | 'google';
  query: string;
  serperApiKey: string;
  safeSearchOff: boolean;
  excludeEncyclopedia: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{
  engine: 'google_videos' | 'google';
  provider: 'serper';
  formattedQuery: string;
  items: DescriptionSerpSearchResultItem[];
  callsMade: number;
  isQuotaOrFailoverError?: boolean;
  error?: string;
}> {
  const formattedQuery = sanitizeSerperQuery(params.query);

  const cleanSerperKey = (params.serperApiKey || '').trim();
  if (!cleanSerperKey) {
    return {
      engine: params.engine,
      provider: 'serper',
      formattedQuery,
      items: [],
      callsMade: 0,
      isQuotaOrFailoverError: true,
      error: 'SERPER_API_KEY is not configured.',
    };
  }

  try {
    if (params.engine === 'google_videos') {
      const videos = await serperVideoSearch(formattedQuery, 20, {
        apiKey: cleanSerperKey,
        safeSearchOff: params.safeSearchOff,
        fetchImpl: params.fetchImpl,
      });

      const items: DescriptionSerpSearchResultItem[] = [];
      for (let i = 0; i < videos.length; i++) {
        const vid = videos[i];
        if (!vid.link) continue;
        const cleanLink = unwrapSearchRedirectUrl(vid.link);
        if (!cleanLink) continue;
        const domain = computeResultDisplayDomain(cleanLink);
        if (
          params.excludeEncyclopedia &&
          (isEncyclopediaOrBioUrl(cleanLink) || isEncyclopediaOrBioUrl(domain))
        ) {
          continue;
        }

        const cleanAuthor = stripSearchEngineNamesFromList([vid.channel || vid.source])[0];
        const platform = resolveFriendlyPlatformName(cleanLink, cleanAuthor);
        const highResThumb = upgradeResultImageToHighRes({
          link: cleanLink,
          primaryImage: vid.imageUrl || vid.sourceImageUrl,
          secondaryThumbnail: vid.thumbnailUrl,
          targetWidth: 2048,
          quality: 'high',
        });
        const proxyImageUrl =
          vid.proxyImageUrl ||
          buildHighResProxyImageUrl({
            imageUrl: highResThumb || vid.imageUrl || vid.thumbnailUrl,
            sourceUrl: cleanLink,
            width: 2048,
            quality: 'high',
          });

        items.push({
          id: `gv_serper_${i + 1}_${normalizeUrlForDedup(cleanLink).slice(0, 32)}`,
          position: vid.position || i + 1,
          title: vid.title || domain,
          url: cleanLink,
          normalizedUrl: normalizeUrlForDedup(cleanLink),
          domain,
          platform,
          engine: 'google_videos',
          provider: 'serper',
          isVideo: true,
          thumbnail: highResThumb || undefined,
          imageUrl: highResThumb || vid.imageUrl || undefined,
          previewImageUrl: highResThumb || vid.sourceImageUrl || vid.thumbnailUrl || undefined,
          proxyImageUrl: proxyImageUrl || undefined,
          thumbnailQuality: classifyThumbnailQualityTier(highResThumb),
          duration: vid.duration,
          publishedDate: vid.date,
          channelOrAuthor: cleanAuthor || undefined,
          snippet: vid.snippet || `Video match on ${domain}`,
          queryExecuted: formattedQuery,
        });
      }

      return {
        engine: 'google_videos',
        provider: 'serper',
        formattedQuery,
        items,
        callsMade: 1,
      };
    }

    // params.engine === 'google'
    const webResults = await serperWebSearch(formattedQuery, 20, {
      apiKey: cleanSerperKey,
      safeSearchOff: params.safeSearchOff,
      fetchImpl: params.fetchImpl,
    });

    const items: DescriptionSerpSearchResultItem[] = [];
    for (let i = 0; i < webResults.length; i++) {
      const item = webResults[i];
      if (!item.link) continue;
      const cleanLink = unwrapSearchRedirectUrl(item.link);
      if (!cleanLink) continue;
      const domain = computeResultDisplayDomain(cleanLink);
      if (
        params.excludeEncyclopedia &&
        (isEncyclopediaOrBioUrl(cleanLink) || isEncyclopediaOrBioUrl(domain))
      ) {
        continue;
      }
      const isVideoDomain =
        isStrictYouTubeUrl(cleanLink) ||
        domain === 'tiktok.com' ||
        domain === 'vimeo.com' ||
        domain === 'dailymotion.com' ||
        domain === 'twitch.tv' ||
        cleanLink.includes('/watch') ||
        cleanLink.includes('/video');
      const highResThumb = upgradeResultImageToHighRes({
        link: cleanLink,
        primaryImage: item.imageUrl || item.sourceImageUrl,
        secondaryThumbnail: item.thumbnailUrl,
        targetWidth: 2048,
        quality: 'high',
      });
      const proxyImageUrl =
        item.proxyImageUrl ||
        buildHighResProxyImageUrl({
          imageUrl: highResThumb || item.imageUrl || item.thumbnailUrl,
          sourceUrl: cleanLink,
          width: 2048,
          quality: 'high',
        });

      const cleanWebAuthor = stripSearchEngineNamesFromList([item.source])[0];

      items.push({
        id: `gw_serper_${i + 1}_${normalizeUrlForDedup(cleanLink).slice(0, 32)}`,
        position: item.position || i + 1,
        title: item.title || domain,
        url: cleanLink,
        normalizedUrl: normalizeUrlForDedup(cleanLink),
        domain,
        platform: resolveFriendlyPlatformName(cleanLink, cleanWebAuthor),
        engine: 'google',
        provider: 'serper',
        isVideo: isVideoDomain,
        thumbnail: highResThumb || undefined,
        imageUrl: highResThumb || item.imageUrl || undefined,
        previewImageUrl: highResThumb || item.sourceImageUrl || item.thumbnailUrl || undefined,
        proxyImageUrl: proxyImageUrl || undefined,
        thumbnailQuality: classifyThumbnailQualityTier(highResThumb),
        publishedDate: item.date,
        channelOrAuthor: cleanWebAuthor || undefined,
        snippet: item.snippet || `Web match on ${domain}`,
        queryExecuted: formattedQuery,
      });
    }

    return {
      engine: 'google',
      provider: 'serper',
      formattedQuery,
      items,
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
      err instanceof Error ? err.message : `Serper ${params.engine} network error`;
    return {
      engine: params.engine,
      provider: 'serper',
      formattedQuery,
      items: [],
      callsMade: 1,
      isQuotaOrFailoverError: isFailover,
      error: `Serper ${params.engine}: ${msg}`,
    };
  }
}

/**
 * Executes a single SearXNG query (`categories=videos` for `google_videos`, `categories=general` for `google` / `yandex`)
 * and converts normalized results into `DescriptionSerpSearchResultItem[]`.
 */
export async function querySingleSearxngTextEngine(params: {
  engine: 'google_videos' | 'google' | 'yandex';
  query: string;
  searxngUrl: string;
  safeSearchOff: boolean;
  excludeEncyclopedia: boolean;
  searchBothCategories?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{
  engine: 'google_videos' | 'google' | 'yandex';
  provider: 'searxng';
  formattedQuery: string;
  items: DescriptionSerpSearchResultItem[];
  matchedEngines: string[];
  callsMade: number;
  error?: string;
}> {
  const formattedQuery = sanitizeSerperQuery(params.query);
  const cleanSearxngUrl = normalizeSearxngBaseUrl(params.searxngUrl);
  const primaryCategory: SearxngCategory =
    params.engine === 'google_videos' ? 'videos' : 'general';

  if (!cleanSearxngUrl) {
    return {
      engine: params.engine,
      provider: 'searxng',
      formattedQuery,
      items: [],
      matchedEngines: [],
      callsMade: 0,
      error: 'SEARXNG_URL is not configured.',
    };
  }

  const categoriesToQuery: SearxngCategory[] = params.searchBothCategories
    ? ['videos', 'general']
    : [primaryCategory];

  const outcomes = await Promise.all(
    categoriesToQuery.map((cat) =>
      querySearxngInstance(formattedQuery, cat, {
        searxngUrl: cleanSearxngUrl,
        safeSearchOff: params.safeSearchOff,
        excludeEncyclopedia: params.excludeEncyclopedia,
        timeoutMs: 45000,
        fetchImpl: params.fetchImpl,
      })
    )
  );

  const combinedResults = outcomes.flatMap((o) => o.results);
  const combinedEngines = Array.from(
    new Set(outcomes.flatMap((o) => o.matchedEngines))
  );
  const totalCalls = outcomes.reduce((acc, o) => acc + o.callsMade, 0);
  const firstError =
    combinedResults.length === 0
      ? outcomes.map((o) => o.error).find(Boolean)
      : undefined;

  const items: DescriptionSerpSearchResultItem[] = combinedResults.map(
    (res, idx) => {
      const cleanUrl = unwrapSearchRedirectUrl(res.url) || res.url;
      const domain = computeResultDisplayDomain(cleanUrl);
      const platform = resolveFriendlyPlatformName(cleanUrl);
      return {
        id: `sx_${params.engine}_${idx + 1}_${normalizeUrlForDedup(cleanUrl).slice(0, 32)}`,
        position: res.position || idx + 1,
        title: res.title || domain,
        url: cleanUrl,
        normalizedUrl: normalizeUrlForDedup(cleanUrl),
        domain,
        platform,
        engine: params.engine,
        provider: 'searxng',
        source: res.source,
        engines: res.engines,
        matchedEngines: res.engines,
        isVideo: res.isVideo,
        thumbnail: res.thumbnail,
        imageUrl: res.imageUrl,
        previewImageUrl: res.previewImageUrl,
        proxyImageUrl: res.proxyImageUrl,
        thumbnailQuality: res.thumbnailQuality,
        duration: res.duration,
        publishedDate: res.publishedDate,
        channelOrAuthor: undefined,
        snippet: res.snippet,
        queryExecuted: outcomes[0]?.queryExecuted || formattedQuery,
      };
    }
  );

  return {
    engine: params.engine,
    provider: 'searxng',
    formattedQuery: outcomes[0]?.queryExecuted || formattedQuery,
    items,
    matchedEngines: combinedEngines,
    callsMade: totalCalls,
    error: firstError,
  };
}

/**
 * Routes a single text engine query (`google_videos`, `google`, or `yandex`) according to `providerMode`:
 * - `auto` (default):
 *   1. Zero-Credit Priority Routing: When `SEARXNG_URL` is configured, runs SearXNG FIRST (0 Serper/SerpApi credits used!).
 *   2. If SearXNG is unreachable, times out, or returns 0 results in `auto` mode, automatically falls back to Serper.dev -> SerpApi.
 * - `searxng`: Forces SearXNG only (0 credits used).
 * - `serper`: Forces Serper.dev for `google_videos` and `google` (and if `yandex` is queried in `serper` mode
 *   without a SerpApi key, runs `serperWebSearch` so results are still returned).
 * - `serpapi`: Forces SerpApi only.
 */
async function executeRoutedTextEngineTask(params: {
  engine: 'google_videos' | 'google' | 'yandex';
  query: string;
  apiKey: string;
  serperApiKey: string;
  searxngUrl?: string;
  providerMode: DescriptionProviderMode | SearchProviderMode;
  safeSearchOff: boolean;
  excludeEncyclopedia: boolean;
  searchBothCategories?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{
  engine: 'google_videos' | 'google' | 'yandex';
  providersUsed: Array<'searxng' | 'serper' | 'serpapi'>;
  matchedEngines: string[];
  formattedQuery: string;
  items: DescriptionSerpSearchResultItem[];
  callsMade: number;
  fallbackUsed?: boolean;
  searxngError?: string;
  error?: string;
}> {
  const cleanSerpKey = (params.apiKey || '').trim();
  const cleanSerperKey = (params.serperApiKey || '').trim();
  const cleanSearxngUrl = normalizeSearxngBaseUrl(params.searxngUrl);

  // 1. Explicit SearXNG mode ('searxng')
  if (params.providerMode === 'searxng') {
    const sxRes = await querySingleSearxngTextEngine({
      engine: params.engine,
      query: params.query,
      searxngUrl: cleanSearxngUrl,
      safeSearchOff: params.safeSearchOff,
      excludeEncyclopedia: params.excludeEncyclopedia,
      searchBothCategories: params.searchBothCategories,
      fetchImpl: params.fetchImpl,
    });
    return {
      engine: params.engine,
      providersUsed: sxRes.callsMade > 0 ? ['searxng'] : [],
      matchedEngines: sxRes.matchedEngines,
      formattedQuery: sxRes.formattedQuery,
      items: sxRes.items,
      callsMade: sxRes.callsMade,
      searxngError: sxRes.error,
      error: sxRes.error,
    };
  }

  // 2. Zero-Credit Priority Routing in 'auto' mode when SEARXNG_URL is configured:
  // Run SearXNG FIRST (0 Serper/SerpApi credits used!).
  // If SearXNG is unreachable, times out, or returns 0 results in auto mode, automatically fall back to Serper.dev -> SerpApi.
  let autoSearxngFailureMessage: string | undefined;
  if (params.providerMode === 'auto' && cleanSearxngUrl) {
    const sxRes = await querySingleSearxngTextEngine({
      engine: params.engine,
      query: params.query,
      searxngUrl: cleanSearxngUrl,
      safeSearchOff: params.safeSearchOff,
      excludeEncyclopedia: params.excludeEncyclopedia,
      searchBothCategories: params.searchBothCategories,
      fetchImpl: params.fetchImpl,
    });

    if (!sxRes.error && sxRes.items.length > 0) {
      return {
        engine: params.engine,
        providersUsed: ['searxng'],
        matchedEngines: sxRes.matchedEngines,
        formattedQuery: sxRes.formattedQuery,
        items: sxRes.items,
        callsMade: sxRes.callsMade,
      };
    }

    autoSearxngFailureMessage =
      sxRes.error || `SearXNG (${cleanSearxngUrl}) returned 0 results`;

    // If neither Serper nor SerpApi is configured for fallback, return the SearXNG outcome directly
    if (!cleanSerperKey && !cleanSerpKey) {
      return {
        engine: params.engine,
        providersUsed: sxRes.callsMade > 0 ? ['searxng'] : [],
        matchedEngines: sxRes.matchedEngines,
        formattedQuery: sxRes.formattedQuery,
        items: sxRes.items,
        callsMade: sxRes.callsMade,
        searxngError: autoSearxngFailureMessage,
        error: autoSearxngFailureMessage,
      };
    }
  }

  // Yandex Web uses SerpApi (unless providerMode === 'serper' or cleanSerpKey is missing and cleanSerperKey is present)
  if (params.engine === 'yandex') {
    if (params.providerMode !== 'serper' && cleanSerpKey) {
      const yandexRes = await querySingleSerpApiTextEngine({
        engine: 'yandex',
        query: params.query,
        apiKey: cleanSerpKey,
        safeSearchOff: params.safeSearchOff,
        excludeEncyclopedia: params.excludeEncyclopedia,
        fetchImpl: params.fetchImpl,
      });
      return {
        engine: 'yandex',
        providersUsed: yandexRes.callsMade > 0 ? ['serpapi'] : [],
        matchedEngines: yandexRes.items.length > 0 ? ['yandex'] : [],
        formattedQuery: yandexRes.formattedQuery,
        items: yandexRes.items,
        callsMade: yandexRes.callsMade,
        fallbackUsed: Boolean(autoSearxngFailureMessage),
        searxngError: autoSearxngFailureMessage,
        error: yandexRes.error,
      };
    }

    // If providerMode === 'serper' or only Serper key is available when engineMode === 'all' / 'yandex'
    if (cleanSerperKey && (params.providerMode === 'serper' || params.providerMode === 'auto')) {
      const serperFallback = await querySingleSerperTextEngine({
        engine: 'google',
        query: params.query,
        serperApiKey: cleanSerperKey,
        safeSearchOff: params.safeSearchOff,
        excludeEncyclopedia: params.excludeEncyclopedia,
        fetchImpl: params.fetchImpl,
      });
      return {
        engine: 'yandex',
        providersUsed: serperFallback.callsMade > 0 ? ['serper'] : [],
        matchedEngines: serperFallback.items.length > 0 ? ['google'] : [],
        formattedQuery: serperFallback.formattedQuery,
        items: serperFallback.items.map((it) => ({ ...it, engine: 'yandex' })),
        callsMade: serperFallback.callsMade,
        fallbackUsed: Boolean(autoSearxngFailureMessage),
        searxngError: autoSearxngFailureMessage,
        error: serperFallback.error,
      };
    }

    return {
      engine: 'yandex',
      providersUsed: [],
      matchedEngines: [],
      formattedQuery: params.query,
      items: [],
      callsMade: 0,
      searxngError: autoSearxngFailureMessage,
      error:
        autoSearxngFailureMessage ||
        'SERPAPI_KEY or SEARXNG_URL is required for Yandex Web Search.',
    };
  }

  // Engine is 'google_videos' or 'google'
  if (params.providerMode === 'serper') {
    const serperRes = await querySingleSerperTextEngine({
      engine: params.engine,
      query: params.query,
      serperApiKey: cleanSerperKey,
      safeSearchOff: params.safeSearchOff,
      excludeEncyclopedia: params.excludeEncyclopedia,
      fetchImpl: params.fetchImpl,
    });
    return {
      engine: params.engine,
      providersUsed: serperRes.callsMade > 0 ? ['serper'] : [],
      matchedEngines: serperRes.items.length > 0 ? [params.engine] : [],
      formattedQuery: serperRes.formattedQuery,
      items: serperRes.items,
      callsMade: serperRes.callsMade,
      error: serperRes.error,
    };
  }

  if (params.providerMode === 'serpapi') {
    const serpRes = await querySingleSerpApiTextEngine({
      engine: params.engine,
      query: params.query,
      apiKey: cleanSerpKey,
      safeSearchOff: params.safeSearchOff,
      excludeEncyclopedia: params.excludeEncyclopedia,
      fetchImpl: params.fetchImpl,
    });
    return {
      engine: params.engine,
      providersUsed: serpRes.callsMade > 0 ? ['serpapi'] : [],
      matchedEngines: serpRes.items.length > 0 ? [params.engine] : [],
      formattedQuery: serpRes.formattedQuery,
      items: serpRes.items,
      callsMade: serpRes.callsMade,
      error: serpRes.error,
    };
  }

  // providerMode === 'auto' (after SearXNG either wasn't configured or failed/returned 0 results):
  // Uses Serper.dev first for Description Search (google_videos / google) to preserve SerpApi's 250/mo quota,
  // auto-falling over to SerpApi if Serper key is missing or hits a 429/quota error!
  if (cleanSerperKey) {
    const serperRes = await querySingleSerperTextEngine({
      engine: params.engine,
      query: params.query,
      serperApiKey: cleanSerperKey,
      safeSearchOff: params.safeSearchOff,
      excludeEncyclopedia: params.excludeEncyclopedia,
      fetchImpl: params.fetchImpl,
    });

    if (!serperRes.error && serperRes.items.length > 0) {
      return {
        engine: params.engine,
        providersUsed: serperRes.callsMade > 0 ? ['serper'] : [],
        matchedEngines: [params.engine],
        formattedQuery: serperRes.formattedQuery,
        items: serperRes.items,
        callsMade: serperRes.callsMade,
        fallbackUsed: Boolean(autoSearxngFailureMessage),
        searxngError: autoSearxngFailureMessage,
      };
    }

    // Automatic failover to SerpApi if cleanSerpKey is configured and Serper failed / hit quota / returned 0 results
    if (cleanSerpKey && (serperRes.isQuotaOrFailoverError || serperRes.items.length === 0)) {
      const serpFallback = await querySingleSerpApiTextEngine({
        engine: params.engine,
        query: params.query,
        apiKey: cleanSerpKey,
        safeSearchOff: params.safeSearchOff,
        excludeEncyclopedia: params.excludeEncyclopedia,
        fetchImpl: params.fetchImpl,
      });

      const used: Array<'searxng' | 'serper' | 'serpapi'> = [];
      if (!serperRes.error && serperRes.callsMade > 0 && serperRes.items.length > 0) {
        used.push('serper');
      }
      if (serpFallback.callsMade > 0) used.push('serpapi');
      if (used.length === 0 && serperRes.callsMade > 0) used.push('serper');

      return {
        engine: params.engine,
        providersUsed: used,
        matchedEngines: serpFallback.items.length > 0 ? [params.engine] : [],
        formattedQuery: serpFallback.formattedQuery,
        items: serpFallback.items,
        callsMade: serperRes.callsMade + serpFallback.callsMade,
        fallbackUsed: true,
        searxngError: autoSearxngFailureMessage,
        error: serpFallback.error
          ? `${serperRes.error || 'Serper 0 results'} | Failover: ${serpFallback.error}`
          : undefined,
      };
    }

    return {
      engine: params.engine,
      providersUsed: serperRes.callsMade > 0 ? ['serper'] : [],
      matchedEngines: serperRes.items.length > 0 ? [params.engine] : [],
      formattedQuery: serperRes.formattedQuery,
      items: serperRes.items,
      callsMade: serperRes.callsMade,
      fallbackUsed: Boolean(autoSearxngFailureMessage),
      searxngError: autoSearxngFailureMessage,
      error: serperRes.error,
    };
  }

  // If Serper key is not configured in 'auto' mode, use SerpApi
  const serpRes = await querySingleSerpApiTextEngine({
    engine: params.engine,
    query: params.query,
    apiKey: cleanSerpKey,
    safeSearchOff: params.safeSearchOff,
    excludeEncyclopedia: params.excludeEncyclopedia,
    fetchImpl: params.fetchImpl,
  });

  return {
    engine: params.engine,
    providersUsed: serpRes.callsMade > 0 ? ['serpapi'] : [],
    matchedEngines: serpRes.items.length > 0 ? [params.engine] : [],
    formattedQuery: serpRes.formattedQuery,
    items: serpRes.items,
    callsMade: serpRes.callsMade,
    fallbackUsed: Boolean(autoSearxngFailureMessage),
    searxngError: autoSearxngFailureMessage,
    error: serpRes.error,
  };
}

/**
 * Executes the full Multi-Engine Description Search against SearXNG (Zero-Credit Primary), Serper.dev, and/or SerpApi (`google_videos`, `google`, `yandex`, or `all`).
 */
export async function executeMultiEngineDescriptionSerpSearch(params: {
  description: string;
  subjectCategory?: DescriptionSubjectCategory | string;
  category?: SearchCategory;
  smartQueryBoost?: boolean;
  customBoostDomains?: CustomBoostDomainsMap | string[] | string;
  customBlockedDomains?: string[] | string;
  eraOrYearHint?: string;
  quoteOrDialogueHint?: string;
  visualDetailsHint?: string;
  engineMode?: DescriptionSearchEngineMode;
  engine?: DescriptionSearchEngineMode;
  safeSearchOff?: boolean;
  excludeEncyclopedia?: boolean;
  smartQueryMode?: boolean;
  searchDepth?: SearchDepthMode;
  searchRound?: number;
  excludeUrls?: string[];
  apiKey?: string;
  serpApiKey?: string;
  serperApiKey?: string;
  searxngUrl?: string;
  providerMode?: DescriptionProviderMode | SearchProviderMode;
  aiClient?: GoogleGenAI | null;
  fetchImpl?: typeof fetch;
}): Promise<{
  results: DescriptionSerpSearchResultItem[];
  serpapiStatus: DescriptionSerpApiStatusTelemetry;
  resolvedCategory: ResolvedSearchCategory;
  intentReason: string;
  candidateEntities: DescriptionCandidateEntity[];
  report: GeminiDetectiveReport;
  matches: AggregatedLensMatch[];
}> {
  const unpackedEnvelope = unpackIntentRoutingEnvelope(
    typeof params.subjectCategory === 'string' ? params.subjectCategory : undefined
  );
  const cleanLegacySubjectCategory = (unpackedEnvelope.legacySubjectCategory ||
    'any') as DescriptionSubjectCategory;
  const requestedCategory: SearchCategory =
    params.category && isValidSearchCategory(params.category)
      ? params.category
      : unpackedEnvelope.category && isValidSearchCategory(unpackedEnvelope.category)
        ? unpackedEnvelope.category
        : 'auto';

  const searchDepth: SearchDepthMode =
    params.searchDepth === 'deep' || unpackedEnvelope.searchDepth === 'deep'
      ? 'deep'
      : 'standard';

  const searchRound: number = Math.max(
    1,
    Math.floor(
      Number(
        params.searchRound !== undefined
          ? params.searchRound
          : unpackedEnvelope.searchRound !== undefined
            ? unpackedEnvelope.searchRound
            : 1
      ) || 1
    )
  );

  const excludeUrls: string[] = Array.isArray(params.excludeUrls)
    ? params.excludeUrls
    : Array.isArray(unpackedEnvelope.excludeUrls)
      ? unpackedEnvelope.excludeUrls
      : [];

  const smartQueryBoost =
    params.smartQueryBoost !== undefined
      ? Boolean(params.smartQueryBoost)
      : unpackedEnvelope.smartQueryBoost !== undefined
        ? Boolean(unpackedEnvelope.smartQueryBoost)
        : true;

  const customBoostDomains =
    params.customBoostDomains !== undefined
      ? params.customBoostDomains
      : unpackedEnvelope.customBoostDomains;

  const customBlockedDomains =
    params.customBlockedDomains !== undefined
      ? params.customBlockedDomains
      : unpackedEnvelope.customBlockedDomains;

  const combinedQueryForIntent = [
    params.description,
    params.visualDetailsHint,
    params.quoteOrDialogueHint,
    params.eraOrYearHint,
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  // Permanent Non-Bypassable Child-Safety & Anti-Underage-Art Lockdown
  if (
    isBlockedAnimatedOrBooruNsfw(combinedQueryForIntent) ||
    isBlockedByPermanentMinorSafetyGuard({ title: combinedQueryForIntent }, combinedQueryForIntent) ||
    isBlockedByPermanentAbuseGuard({ title: combinedQueryForIntent }, combinedQueryForIntent)
  ) {
    const blockedEngineMode: DescriptionSearchEngineMode =
      params.engineMode || params.engine || 'all';
    const blockedFallback = buildDeterministicDescriptionSearchResult({
      description: 'Blocked query',
      subjectCategory: 'any',
    });
    return {
      results: [],
      serpapiStatus: {
        configured: true,
        serperConfigured: Boolean(params.serperApiKey),
        searxngConfigured: true,
        called: false,
        providerMode: (params.providerMode as DescriptionProviderMode) || 'auto',
        providerUsed: 'searxng',
        matchedEngines: [],
        zeroCreditUsed: true,
        engine: blockedEngineMode,
        enginesExecuted: [],
        callsMade: 0,
        totalResults: 0,
        googleVideosCount: 0,
        googleWebCount: 0,
        yandexWebCount: 0,
        safeSearchOff: false,
        autoSafeSearchOff: false,
        categoryRequested: requestedCategory,
        resolvedCategory: 'general',
        intentReason: 'Blocked by permanent child-safety and anti-underage-art guard.',
        smartQueryBoostUsed: false,
        searchBothCategoriesUsed: false,
        intentLabel: 'Safety Blocked',
        targetPlatformsLabel: '',
        irrelevantFilteredCount: 1,
        excludeEncyclopedia: true,
        smartQueryUsed: false,
        executedQueries: [],
        searchDepth,
        searchRound,
        anglesSearched: 0,
        pagesSearched: [],
        timeRangeUsed: 'all',
        freshResultsCount: 0,
        previouslySeenHiddenCount: 0,
        exhaustedFreshResults: false,
        qaTelemetry: {
          rawCount: 0,
          blockedCount: 1,
          deduplicatedCount: 0,
          verifiedCount: 0,
        },
      },
      resolvedCategory: 'general',
      intentReason: 'Blocked by permanent child-safety and anti-underage-art guard.',
      candidateEntities: [],
      report: {
        ...blockedFallback.report,
        executiveSummary: 'This search query is blocked by Person Trace permanent safety rules.',
      },
      matches: [],
    };
  }

  const explicitSafeSearchOff = params.safeSearchOff === true;
  const effectiveRequestedCategory: SearchCategory =
    !explicitSafeSearchOff && requestedCategory === 'unfiltered'
      ? 'auto'
      : requestedCategory;

  // Detect Search Intent & Category Profile (0ms local heuristics first, respecting Global Safe Mode)
  const detectedIntent = await detectSearchIntent(combinedQueryForIntent, {
    requestedCategory: effectiveRequestedCategory,
    subjectCategory: cleanLegacySubjectCategory,
    aiClient: params.aiClient,
    safeSearchOff: explicitSafeSearchOff,
  });
  const resolvedCategory: ResolvedSearchCategory =
    !explicitSafeSearchOff && detectedIntent.resolvedCategory === 'unfiltered'
      ? 'general'
      : detectedIntent.resolvedCategory;
  const intentReason: string = detectedIntent.intentReason;
  const activeSearchProfile =
    resolvedCategory === detectedIntent.resolvedCategory
      ? detectedIntent.profile
      : getSearchProfile(resolvedCategory);
  const isUnfilteredCategory = explicitSafeSearchOff && resolvedCategory === 'unfiltered';

  const engineMode: DescriptionSearchEngineMode =
    params.engineMode || params.engine || 'all';
  const intentProfile = detectSearchIntentProfile({
    description: params.description,
    subjectCategory: cleanLegacySubjectCategory,
    resolvedCategory,
    eraOrYearHint: params.eraOrYearHint,
    quoteOrDialogueHint: params.quoteOrDialogueHint,
    visualDetailsHint: params.visualDetailsHint,
    safeSearchOff: explicitSafeSearchOff,
  });

  // Strictly enforce Global Safe Mode: only disable SafeSearch when safeSearchOff === true
  const safeSearchOff = explicitSafeSearchOff;
  const excludeEncyclopedia = isUnfilteredCategory
    ? true
    : params.excludeEncyclopedia !== undefined
      ? Boolean(params.excludeEncyclopedia)
      : activeSearchProfile.hideEncyclopedia ?? true;
  // Skip Gemini query rewriting when category === 'unfiltered' so the raw query is never filtered or altered
  const smartQueryEnabled = isUnfilteredCategory
    ? false
    : params.smartQueryMode !== false;

  const providerMode: DescriptionProviderMode =
    (params.providerMode as DescriptionProviderMode) || 'auto';
  const cleanSerpKey = (params.apiKey || params.serpApiKey || '').trim();
  const cleanSerperKey = (params.serperApiKey || '').trim();
  const cleanSearxngUrl = normalizeSearxngBaseUrl(
    params.searxngUrl ||
      process.env.SEARXNG_URL ||
      (!params.fetchImpl && (providerMode === 'searxng' || (!cleanSerpKey && !cleanSerperKey))
        ? DEFAULT_SEARXNG_INSTANCE_URL
        : '')
  );

  // When category === 'unfiltered', prefer SearXNG (merging videos + general with safesearch=0)
  // or Yandex Web (if using SerpApi without SearXNG)
  let enginesToRun: Array<'google_videos' | 'google' | 'yandex'>;
  if (engineMode === 'all') {
    if (
      cleanSerpKey ||
      providerMode === 'serper' ||
      (cleanSearxngUrl && (providerMode === 'auto' || providerMode === 'searxng'))
    ) {
      enginesToRun = isUnfilteredCategory && providerMode === 'serpapi' && cleanSerpKey
        ? ['yandex', 'google_videos', 'google']
        : ['google_videos', 'google', 'yandex'];
    } else {
      enginesToRun = ['google_videos', 'google'];
    }
  } else if (
    isUnfilteredCategory &&
    !cleanSearxngUrl &&
    providerMode === 'serpapi' &&
    cleanSerpKey &&
    engineMode === 'google'
  ) {
    enginesToRun = ['yandex'];
  } else {
    enginesToRun = [engineMode];
  }

  // 1. Determine 1-2 crisp search queries (skipping Gemini rewrite when category === 'unfiltered')
  let queryPlan: { queries: string[]; smartQueryUsed: boolean };
  if (isUnfilteredCategory) {
    const rawDirect = [
      params.description.trim(),
      params.visualDetailsHint?.trim(),
      params.quoteOrDialogueHint?.trim(),
      params.eraOrYearHint?.trim(),
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    queryPlan = {
      queries: [rawDirect || params.description.trim()],
      smartQueryUsed: false,
    };
  } else if (smartQueryEnabled) {
    queryPlan = await rewriteLongDescriptionIntoCrispQueries({
      description: params.description,
      subjectCategory: cleanLegacySubjectCategory,
      eraOrYearHint: params.eraOrYearHint,
      quoteOrDialogueHint: params.quoteOrDialogueHint,
      visualDetailsHint: params.visualDetailsHint,
      safeSearchOff,
      aiClient: params.aiClient,
    });
  } else {
    queryPlan = {
      queries: buildBaselineSearchQueries({
        ...params,
        subjectCategory: cleanLegacySubjectCategory,
        safeSearchOff,
      }),
      smartQueryUsed: false,
    };
  }

  // Apply Smart Query Boost suffix hint (e.g. 'anime clip', 'scene clip', 'gameplay clip') for short queries in video mode
  const enricherMode =
    engineMode === 'google' || engineMode === 'yandex' ? 'web' : 'video';
  let smartQueryBoostApplied = false;
  if (!isUnfilteredCategory && smartQueryBoost) {
    queryPlan.queries = queryPlan.queries.map((q, idx) => {
      if (idx === 0) {
        const boosted = applySmartQueryBoost(q, resolvedCategory, {
          mode: enricherMode,
          smartQueryBoost: true,
        });
        if (boosted !== q) {
          smartQueryBoostApplied = true;
        }
        return boosted;
      }
      return q;
    });
  }

  const queryTasks: Array<{
    engine: 'google_videos' | 'google' | 'yandex';
    query: string;
    searchBothCategories?: boolean;
  }> = [];

  // When SearXNG is used and activeSearchProfile.searchBothCategories is true (e.g. 'unfiltered'):
  // - If engineMode !== 'all' (only 1 engine task), set searchBothCategories: true so SearXNG merges categories=videos and categories=general in parallel.
  // - If engineMode === 'all', enginesToRun already runs google_videos (categories=videos) and google (categories=general) in parallel!
  const useSearchBothOnSingleTask =
    Boolean(activeSearchProfile.searchBothCategories) && enginesToRun.length === 1;

  if (engineMode === 'all') {
    const primaryQ = queryPlan.queries[0] || params.description.trim();
    const secondaryQ = isUnfilteredCategory
      ? primaryQ
      : queryPlan.queries[1] || intentProfile.gearedQueries[1] || primaryQ;
    for (const eng of enginesToRun) {
      if (
        !isUnfilteredCategory &&
        eng === 'yandex' &&
        secondaryQ &&
        secondaryQ.toLowerCase() !== primaryQ.toLowerCase() &&
        (intentProfile.intent === 'adult_performer_or_video' ||
          (cleanSearxngUrl && (providerMode === 'auto' || providerMode === 'searxng')))
      ) {
        queryTasks.push({ engine: eng, query: secondaryQ });
      } else {
        queryTasks.push({ engine: eng, query: primaryQ });
      }
    }
  } else {
    for (const q of queryPlan.queries.slice(0, 2)) {
      queryTasks.push({
        engine: enginesToRun[0],
        query: q,
        searchBothCategories: useSearchBothOnSingleTask,
      });
    }
  }

  let googleVideosCount = 0;
  let googleWebCount = 0;
  let yandexWebCount = 0;
  let totalCallsMade = 0;
  let anyFallbackUsed = false;
  const providersUsedSet = new Set<'searxng' | 'serper' | 'serpapi'>();
  const matchedEnginesSet = new Set<string>();
  const errors: string[] = [];
  const searxngErrors: string[] = [];
  const rawCollected: DescriptionSerpSearchResultItem[] = [];
  const executedQueries: string[] = [];

  let anglesSearched = 0;
  let pagesSearched: number[] = [1];
  let timeRangeUsed = '';
  let previouslySeenHiddenCount = 0;
  let exhaustedFreshResults = false;
  let exhaustedFreshMessage: string | undefined;

  const canUseSearxngPrimary =
    Boolean(cleanSearxngUrl) &&
    (providerMode === 'auto' || providerMode === 'searxng');

  let searxngDeepFanoutSucceeded = false;
  let yandexSkippedInSearxngOnlyMode = false;
  let yandexSkipNote: string | undefined;

  const appendFreeProviderResults = (
    freeItems: FreeProviderSearchItem[],
    providerLabel: string,
    queryExecutedStr: string
  ) => {
    if (!Array.isArray(freeItems) || freeItems.length === 0) return;
    matchedEnginesSet.add(providerLabel);
    providersUsedSet.add('searxng');
    for (let i = 0; i < freeItems.length; i++) {
      const fItem = freeItems[i];
      const cleanUrl = unwrapSearchRedirectUrl(fItem.url) || fItem.url;
      if (!cleanUrl) continue;
      if (excludeEncyclopedia && isEncyclopediaOrBioUrl(cleanUrl)) continue;
      const domain = computeResultDisplayDomain(cleanUrl, fItem.displayDomain);
      const platform = resolveFriendlyPlatformName(cleanUrl, fItem.channelOrAuthor);
      const mappedEngine: 'google_videos' | 'google' = fItem.isVideo ? 'google_videos' : 'google';
      if (mappedEngine === 'google_videos') {
        googleVideosCount += 1;
      } else {
        googleWebCount += 1;
      }
      rawCollected.push({
        id: `${providerLabel}_${i + 1}_${normalizeUrlForDedup(cleanUrl).slice(0, 32)}`,
        position: rawCollected.length + 1,
        title: fItem.title || domain,
        url: cleanUrl,
        normalizedUrl: normalizeUrlForDedup(cleanUrl),
        domain,
        platform,
        engine: mappedEngine,
        provider: 'searxng',
        source: providerLabel,
        engines: fItem.engines,
        matchedEngines: fItem.engines,
        enginesMatched: fItem.enginesMatched,
        isVideo: fItem.isVideo,
        thumbnail: fItem.thumbnail,
        imageUrl: fItem.thumbnail,
        previewImageUrl: fItem.thumbnail,
        duration: fItem.duration,
        publishedDate: fItem.publishedDate,
        channelOrAuthor: fItem.channelOrAuthor,
        snippet: fItem.snippet,
        queryExecuted: queryExecutedStr,
        isFresh: searchRound > 1,
        searchRound,
      });
    }
  };

  if (canUseSearxngPrimary) {
    const fanoutPrimaryQuery =
      queryPlan.queries[0] || params.description.trim();
    const [fanoutOutcome, ddgDirectItems, redditDirectItems, ytApiItems] = await Promise.all([
      executeDeepFanoutSearxngSearch({
        rawQuery: fanoutPrimaryQuery,
        category: resolvedCategory,
        subjectCategory: cleanLegacySubjectCategory,
        visualTrait: params.visualDetailsHint,
        rememberedQuote: params.quoteOrDialogueHint,
        eraOrYear: params.eraOrYearHint,
        searchDepth,
        searchRound,
        excludeUrls,
        customBoostDomains,
        engineMode,
        searxngUrl: cleanSearxngUrl,
        safeSearchOff,
        excludeEncyclopedia,
        aiClient: params.aiClient,
        fetchImpl: params.fetchImpl,
      }),
      fetchDirectDuckDuckGoWeb(fanoutPrimaryQuery, safeSearchOff, params.fetchImpl),
      fetchDirectRedditSearch(fanoutPrimaryQuery, safeSearchOff, params.fetchImpl),
      isUnfilteredCategory
        ? Promise.resolve([] as FreeProviderSearchItem[])
        : fetchYouTubeDataApiVideos(
            fanoutPrimaryQuery,
            safeSearchOff,
            undefined,
            params.fetchImpl
          ),
    ]);

    totalCallsMade += fanoutOutcome.callsMade;
    anglesSearched = fanoutOutcome.anglesSearched;
    pagesSearched = fanoutOutcome.pagesSearched;
    timeRangeUsed = fanoutOutcome.timeRangeUsed;
    previouslySeenHiddenCount = fanoutOutcome.previouslySeenHiddenCount;
    exhaustedFreshResults = fanoutOutcome.exhaustedFreshResults;
    exhaustedFreshMessage = fanoutOutcome.exhaustedFreshMessage;

    for (const sq of fanoutOutcome.subQueriesExecuted) {
      if (sq.query && !executedQueries.includes(sq.query)) {
        executedQueries.push(sq.query);
      }
    }
    for (const eng of fanoutOutcome.matchedEngines) {
      if (eng) matchedEnginesSet.add(eng);
    }
    for (const err of fanoutOutcome.errors) {
      if (err && !searxngErrors.includes(err)) {
        searxngErrors.push(err);
      }
    }

    const hasFreeProviderHits =
      ddgDirectItems.length > 0 || redditDirectItems.length > 0 || ytApiItems.length > 0;

    if (
      fanoutOutcome.results.length > 0 ||
      fanoutOutcome.totalDedupedBeforeSeenFilter > 0 ||
      hasFreeProviderHits
    ) {
      searxngDeepFanoutSucceeded = true;
      providersUsedSet.add('searxng');
      if (totalCallsMade === 0 && hasFreeProviderHits) {
        totalCallsMade += 1;
      }

      for (let i = 0; i < fanoutOutcome.results.length; i++) {
        const res = fanoutOutcome.results[i];
        const cleanUrl = unwrapSearchRedirectUrl(res.url) || res.url;
        const domain = computeResultDisplayDomain(cleanUrl);
        const platform = resolveFriendlyPlatformName(cleanUrl);
        const mappedEngine: 'google_videos' | 'google' =
          res.category === 'general' ? 'google' : 'google_videos';

        if (mappedEngine === 'google_videos') {
          googleVideosCount += 1;
        } else {
          googleWebCount += 1;
        }

        rawCollected.push({
          id: `sx_fanout_${i + 1}_${normalizeUrlForDedup(cleanUrl).slice(0, 32)}`,
          position: res.position || i + 1,
          title: res.title || domain,
          url: cleanUrl,
          normalizedUrl: res.normalizedUrl || normalizeUrlForDedup(cleanUrl),
          domain,
          platform,
          engine: mappedEngine,
          provider: 'searxng',
          source: res.source,
          engines: res.engines,
          matchedEngines: res.engines,
          isVideo: res.isVideo,
          thumbnail: res.thumbnail,
          imageUrl: res.imageUrl,
          previewImageUrl: res.previewImageUrl,
          proxyImageUrl: res.proxyImageUrl,
          thumbnailQuality: res.thumbnailQuality,
          duration: res.duration,
          publishedDate: res.publishedDate,
          channelOrAuthor: undefined,
          snippet: res.snippet,
          queryExecuted: res.queryExecuted || fanoutPrimaryQuery,
          queryAngle: res.queryAngle,
          isFresh: res.isFresh,
          searchRound: res.searchRound || searchRound,
        });
      }

      // Append parallel free providers (Direct DuckDuckGo Web, Direct Reddit JSON, YouTube Data API v3)
      appendFreeProviderResults(ddgDirectItems, 'duckduckgo', fanoutPrimaryQuery);
      appendFreeProviderResults(redditDirectItems, 'reddit', fanoutPrimaryQuery);
      if (!isUnfilteredCategory) {
        appendFreeProviderResults(ytApiItems, 'youtube_api', fanoutPrimaryQuery);
      }

      if (fanoutOutcome.generalWebResultsCount > 0 && googleWebCount === 0) {
        googleWebCount = fanoutOutcome.generalWebResultsCount;
      }

      // Optional Yandex Mix:
      // - Keep Yandex at 0 credits when Provider is SearXNG (Free) (unless user explicitly selects Yandex Web with a configured SerpApi key),
      //   and show a clear note in the telemetry bar.
      // - If the user explicitly selects Yandex Web (`engineMode === 'yandex'`) or Auto + Yandex (`providerMode === 'auto'` with `engineMode === 'all'` or `'yandex'`),
      //   route 1 Yandex query to SerpApi (1 credit) when `cleanSerpKey` is available and merge it into SearXNG's results cleanly.
      const shouldRunSerpApiYandexMix =
        Boolean(cleanSerpKey) &&
        (engineMode === 'yandex' ||
          (providerMode === 'auto' && engineMode === 'all'));

      if (shouldRunSerpApiYandexMix) {
        const yandexOutcome = await querySingleSerpApiTextEngine({
          engine: 'yandex',
          query: fanoutPrimaryQuery,
          apiKey: cleanSerpKey,
          safeSearchOff,
          excludeEncyclopedia,
          fetchImpl: params.fetchImpl,
        });
        totalCallsMade += yandexOutcome.callsMade;
        if (yandexOutcome.callsMade > 0) {
          providersUsedSet.add('serpapi');
          matchedEnginesSet.add('yandex');
        }
        if (
          yandexOutcome.formattedQuery &&
          !executedQueries.includes(yandexOutcome.formattedQuery)
        ) {
          executedQueries.push(yandexOutcome.formattedQuery);
        }
        if (yandexOutcome.error) {
          errors.push(yandexOutcome.error);
        }
        yandexWebCount += yandexOutcome.items.length;
        rawCollected.push(...yandexOutcome.items);
      } else if (
        providerMode === 'searxng' ||
        engineMode === 'all' ||
        engineMode === 'yandex'
      ) {
        yandexSkippedInSearxngOnlyMode = true;
        yandexSkipNote =
          'Yan: skipped in SearXNG-only mode — switch to Auto or enable SerpApi Yandex to include Yandex Web';
      }
    } else if (providerMode === 'auto' && (cleanSerperKey || cleanSerpKey)) {
      anyFallbackUsed = true;
    }
  }

  if (!searxngDeepFanoutSucceeded && (!canUseSearxngPrimary || (providerMode === 'auto' && (cleanSerperKey || cleanSerpKey)))) {
    const fallbackProviderMode: DescriptionProviderMode =
      canUseSearxngPrimary && providerMode === 'auto'
        ? 'auto'
        : providerMode;

    const outcomes = await Promise.all(
      queryTasks.map((task) =>
        executeRoutedTextEngineTask({
          engine: task.engine,
          query: task.query,
          apiKey: cleanSerpKey,
          serperApiKey: cleanSerperKey,
          searxngUrl: cleanSearxngUrl,
          providerMode: fallbackProviderMode,
          safeSearchOff,
          excludeEncyclopedia,
          searchBothCategories: task.searchBothCategories,
          fetchImpl: params.fetchImpl,
        })
      )
    );

    anglesSearched = Math.max(anglesSearched, queryTasks.length);

    for (const outcome of outcomes) {
      totalCallsMade += outcome.callsMade;
      if (outcome.fallbackUsed) {
        anyFallbackUsed = true;
      }
      for (const p of outcome.providersUsed) {
        providersUsedSet.add(p);
      }
      for (const eng of outcome.matchedEngines) {
        if (eng) matchedEnginesSet.add(eng);
      }
      if (outcome.formattedQuery && !executedQueries.includes(outcome.formattedQuery)) {
        executedQueries.push(outcome.formattedQuery);
      }
      if (outcome.searxngError && !searxngErrors.includes(outcome.searxngError)) {
        searxngErrors.push(outcome.searxngError);
      }
      if (outcome.error) {
        errors.push(outcome.error);
      }
      if (outcome.engine === 'google_videos') {
        googleVideosCount += outcome.items.length;
      } else if (outcome.engine === 'google') {
        googleWebCount += outcome.items.length;
      } else if (outcome.engine === 'yandex') {
        yandexWebCount += outcome.items.length;
      }
      rawCollected.push(...outcome.items);
    }
  }

  // 100% Zero-Key Guest Mode: If no paid API keys caused results to be empty and SearXNG was unreachable or skipped,
  // run zero-key providers (Direct DuckDuckGo Web, Direct Reddit JSON, YouTube Data API v3, and DuckDuckGo HTML fallback)
  // in parallel so any guest can use Person Trace out-of-the-box with zero keys.
  if (rawCollected.length === 0 && !cleanSerpKey && !cleanSerperKey) {
    const primaryFallbackQuery = queryPlan.queries[0] || params.description.trim();
    const [ddgDirect, redditDirect, ytDirect, ddgFallbackItems] = await Promise.all([
      fetchDirectDuckDuckGoWeb(primaryFallbackQuery, safeSearchOff, params.fetchImpl),
      fetchDirectRedditSearch(primaryFallbackQuery, safeSearchOff, params.fetchImpl),
      isUnfilteredCategory
        ? Promise.resolve([] as FreeProviderSearchItem[])
        : fetchYouTubeDataApiVideos(
            primaryFallbackQuery,
            safeSearchOff,
            undefined,
            params.fetchImpl
          ),
      fetchZeroKeyDuckDuckGoFallback({
        query: primaryFallbackQuery,
        isVideo: engineMode === 'google_videos' || engineMode === 'all',
        safeSearchOff,
        fetchImpl: params.fetchImpl,
      }),
    ]);

    appendFreeProviderResults(ddgDirect, 'duckduckgo', primaryFallbackQuery);
    appendFreeProviderResults(redditDirect, 'reddit', primaryFallbackQuery);
    if (!isUnfilteredCategory) {
      appendFreeProviderResults(ytDirect, 'youtube_api', primaryFallbackQuery);
    }

    if (ddgFallbackItems.length > 0) {
      matchedEnginesSet.add('duckduckgo');
      providersUsedSet.add('searxng');
      for (let i = 0; i < ddgFallbackItems.length; i++) {
        const ddg = ddgFallbackItems[i];
        const cleanUrl = unwrapSearchRedirectUrl(ddg.url) || ddg.url;
        const domain = computeResultDisplayDomain(cleanUrl, ddg.displayDomain);
        const platform = resolveFriendlyPlatformName(cleanUrl);
        const mappedEngine: 'google_videos' | 'google' = ddg.isVideo ? 'google_videos' : 'google';
        if (mappedEngine === 'google_videos') googleVideosCount += 1;
        else googleWebCount += 1;
        rawCollected.push({
          id: `ddg_zero_${i + 1}_${normalizeUrlForDedup(cleanUrl).slice(0, 32)}`,
          position: rawCollected.length + 1,
          title: ddg.title || domain,
          url: cleanUrl,
          normalizedUrl: normalizeUrlForDedup(cleanUrl),
          domain,
          platform,
          engine: mappedEngine,
          provider: 'searxng',
          source: 'duckduckgo',
          engines: ddg.engines,
          matchedEngines: ddg.engines,
          enginesMatched: ddg.engines,
          isVideo: ddg.isVideo,
          thumbnail: ddg.thumbnail,
          imageUrl: ddg.thumbnail,
          previewImageUrl: ddg.thumbnail,
          snippet: ddg.snippet,
          queryExecuted: primaryFallbackQuery,
          searchRound,
        });
      }
    }

    if (rawCollected.length > 0) {
      totalCallsMade += 1;
      if (!executedQueries.includes(primaryFallbackQuery)) {
        executedQueries.push(primaryFallbackQuery);
      }
    }
  }

  // Hard-filter any customBlockedDomains before scoring
  const blockedDomainList = normalizeDomainList(customBlockedDomains);
  const unblockedRawCollected =
    blockedDomainList.length > 0
      ? rawCollected.filter(
          (item) =>
            !urlMatchesDomainList(item.url, blockedDomainList) &&
            !urlMatchesDomainList(item.domain, blockedDomainList)
        )
      : rawCollected;

  const scoredOutcome = scoreAndFilterDescriptionResults({
    items: unblockedRawCollected,
    description: params.description,
    subjectCategory: cleanLegacySubjectCategory,
    resolvedCategory,
    visualDetailsHint: params.visualDetailsHint,
    quoteOrDialogueHint: params.quoteOrDialogueHint,
    eraOrYearHint: params.eraOrYearHint,
    safeSearchOff,
    excludeEncyclopedia,
    intentProfile,
  });

  // Always run rankAndFilterResults across all providers (SearXNG, Serper, SerpApi)
  // passing the active category profile, customBoostDomains (+25 pts), customBlockedDomains, and searchDepth cap (25 standard / 55 deep)
  const rawRankQuery = [
    params.description,
    params.visualDetailsHint,
    params.quoteOrDialogueHint,
    params.eraOrYearHint,
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  let rankedByEnricher = rankAndFilterResults(
    scoredOutcome.results,
    rawRankQuery || params.description,
    enricherMode,
    {
      category: resolvedCategory,
      subjectCategory: cleanLegacySubjectCategory,
      profile: activeSearchProfile,
      customBoostDomains,
      customBlockedDomains: blockedDomainList,
      searchDepth,
      maxResults: searchDepth === 'deep' ? 55 : 25,
    }
  );

  // If a non-SearXNG provider was used and excludeUrls were provided, apply seen-URL filtering with graceful fallback
  if (!searxngDeepFanoutSucceeded && excludeUrls.length > 0 && rankedByEnricher.length > 0) {
    const excludeSet = new Set(
      excludeUrls.map((u) => normalizeUrlForEnricher(String(u || '').trim())).filter(Boolean)
    );
    const unseenOnly = rankedByEnricher.filter((item) => {
      const norm = item.normalizedUrl || normalizeUrlForEnricher(item.url);
      if (excludeSet.has(norm)) {
        previouslySeenHiddenCount += 1;
        return false;
      }
      return true;
    });

    if (unseenOnly.length === 0) {
      exhaustedFreshResults = true;
      exhaustedFreshMessage = EXHAUSTED_FRESH_RESULTS_MESSAGE;
      rankedByEnricher = rankedByEnricher.map((item, idx) => ({
        ...item,
        position: idx + 1,
        isFresh: false,
        searchRound,
      }));
    } else {
      rankedByEnricher = unseenOnly.map((item, idx) => ({
        ...item,
        position: idx + 1,
        isFresh: searchRound > 1 || excludeSet.size > 0,
        searchRound,
      }));
    }
  }

  const preFilteredCount = rawCollected.length;
  const preQaResults =
    rankedByEnricher.length > 0 ? rankedByEnricher : scoredOutcome.results;

  // Run final results through Unified 4-Stage QA Fusion Pipeline (qaEngine.ts)
  const qaFusionOutcome = runQaFusionPipeline(preQaResults, {
    query: rawRankQuery || params.description,
    category: resolvedCategory,
    tab: enricherMode === 'video' ? 'videos' : 'all',
    isVideoSearch: enricherMode === 'video',
    safeSearchOff,
    customBlockedDomains: blockedDomainList,
    customBoostDomains,
  });
  const mergedResults = qaFusionOutcome.items.map((item, idx) => ({
    ...item,
    position: idx + 1,
  }));

  const totalIrrelevantFiltered = Math.max(
    scoredOutcome.irrelevantFilteredCount,
    preFilteredCount - mergedResults.length
  );

  // Always run upgradeMediaThumbnailResolution and enrichMissingThumbnails (limit 48) after QA filtering/sorting
  // so the top 48 surviving results actually get high-res og:image / twitter:image thumbnails
  if (mergedResults.length > 0) {
    for (const item of mergedResults) {
      const preThumb = item.thumbnail || item.imageUrl || item.previewImageUrl;
      if (preThumb) {
        const preUpgraded =
          upgradeMediaThumbnailResolution(preThumb, { preferPinterest736: true }) || preThumb;
        item.thumbnail = preUpgraded;
        if (item.imageUrl) {
          item.imageUrl =
            upgradeMediaThumbnailResolution(item.imageUrl, { preferPinterest736: true }) ||
            item.imageUrl;
        }
        if (item.previewImageUrl) {
          item.previewImageUrl =
            upgradeMediaThumbnailResolution(item.previewImageUrl, { preferPinterest736: true }) ||
            item.previewImageUrl;
        }
      }
    }

    await enrichMissingThumbnails(mergedResults, 48, {
      fetchImpl: params.fetchImpl,
      timeoutMs: 2500,
    });

    for (const item of mergedResults) {
      const currentThumb = item.thumbnail || item.imageUrl || item.previewImageUrl;
      if (currentThumb) {
        const mediaUpgraded =
          upgradeMediaThumbnailResolution(currentThumb, { preferPinterest736: true }) ||
          currentThumb;
        const scaled =
          upgradeResultImageToHighRes({
            link: item.url,
            primaryImage: mediaUpgraded,
            targetWidth: 2048,
            quality: 'high',
          }) || mediaUpgraded;
        item.thumbnail = scaled;
        item.imageUrl = scaled;
        item.previewImageUrl = scaled;
        item.proxyImageUrl = buildHighResProxyImageUrl({
          imageUrl: scaled,
          sourceUrl: item.url,
          width: 2048,
          quality: 'high',
        });
        item.thumbnailQuality = classifyThumbnailQualityTier(scaled);
      }
    }
  }

  // Enrich top 48 results whose SERP thumbnail is a tiny 116x65 encrypted-tbn / data: thumbnail
  // with full-resolution >=1080p og:image / twitter:image / oEmbed HD preview images
  if (!params.fetchImpl && mergedResults.length > 0) {
    await Promise.all(
      mergedResults.slice(0, 48).map(async (item) => {
        const currentBest = item.imageUrl || item.previewImageUrl || item.thumbnail;
        if (isLowResSerpThumbnail(currentBest)) {
          const hdImg = await resolveHighResPreviewImageFromSourcePage(
            item.url,
            currentBest
          );
          if (hdImg) {
            const mediaUpgraded =
              upgradeMediaThumbnailResolution(hdImg, { preferPinterest736: true }) || hdImg;
            const scaledHd =
              upgradeResultImageToHighRes({
                link: item.url,
                primaryImage: mediaUpgraded,
                targetWidth: 2048,
                quality: 'high',
              }) || mediaUpgraded;
            item.thumbnail = scaledHd;
            item.imageUrl = scaledHd;
            item.previewImageUrl = scaledHd;
            item.proxyImageUrl = buildHighResProxyImageUrl({
              imageUrl: scaledHd,
              sourceUrl: item.url,
              width: 2048,
              quality: 'high',
            });
            item.thumbnailQuality = classifyThumbnailQualityTier(scaledHd);
          }
        }
      })
    );
  }

  let providerUsed: DescriptionProviderUsed =
    providerMode === 'searxng'
      ? 'searxng'
      : providerMode === 'serper'
        ? 'serper'
        : providerMode === 'serpapi'
          ? 'serpapi'
          : cleanSearxngUrl || (!cleanSerperKey && !cleanSerpKey)
            ? 'searxng'
            : cleanSerperKey
              ? 'serper'
              : 'serpapi';

  if (providersUsedSet.size > 1) {
    providerUsed = 'hybrid';
  } else if (providersUsedSet.has('searxng')) {
    providerUsed = 'searxng';
  } else if (providersUsedSet.has('serper')) {
    providerUsed = 'serper';
  } else if (providersUsedSet.has('serpapi')) {
    providerUsed = 'serpapi';
  }

  const zeroCreditUsed =
    providerUsed === 'searxng' &&
    !providersUsedSet.has('serper') &&
    !providersUsedSet.has('serpapi');

  const freshResultsCount = exhaustedFreshResults ? 0 : mergedResults.length;
  const zeroKeyGuestActive = !cleanSerpKey && !cleanSerperKey;

  const serpapiStatus: DescriptionSerpApiStatusTelemetry = {
    configured: Boolean(cleanSearxngUrl || cleanSerpKey || cleanSerperKey || zeroKeyGuestActive),
    serperConfigured: Boolean(cleanSerperKey),
    searxngConfigured: Boolean(cleanSearxngUrl || zeroKeyGuestActive),
    ...(cleanSearxngUrl ? { searxngUrl: cleanSearxngUrl } : {}),
    called: totalCallsMade > 0,
    providerMode,
    providerUsed,
    matchedEngines: Array.from(matchedEnginesSet),
    zeroCreditUsed,
    ...(searxngErrors.length > 0 && mergedResults.length === 0 ? { searxngError: searxngErrors[0] } : {}),
    engine: engineMode,
    enginesExecuted: enginesToRun,
    callsMade: totalCallsMade,
    totalResults: mergedResults.length,
    googleVideosCount,
    googleWebCount,
    yandexWebCount,
    safeSearchOff,
    autoSafeSearchOff: safeSearchOff && (isUnfilteredCategory || intentProfile.autoSafeSearchOff),
    categoryRequested: requestedCategory,
    resolvedCategory,
    intentReason,
    smartQueryBoostUsed: smartQueryBoostApplied,
    searchBothCategoriesUsed: Boolean(
      activeSearchProfile.searchBothCategories &&
        (useSearchBothOnSingleTask || enginesToRun.length > 1 || searxngDeepFanoutSucceeded)
    ),
    intentDetected: intentProfile.intent,
    intentLabel: `${activeSearchProfile.label} · ${intentProfile.intentLabel}`,
    targetPlatformsLabel: intentProfile.targetPlatformsLabel,
    irrelevantFilteredCount: totalIrrelevantFiltered,
    excludeEncyclopedia,
    smartQueryUsed: queryPlan.smartQueryUsed,
    executedQueries,
    searchDepth,
    searchRound,
    anglesSearched: Math.max(1, anglesSearched || executedQueries.length),
    pagesSearched,
    timeRangeUsed,
    freshResultsCount,
    previouslySeenHiddenCount,
    exhaustedFreshResults,
    ...(exhaustedFreshMessage ? { exhaustedFreshMessage } : {}),
    ...(yandexSkippedInSearxngOnlyMode ? { yandexSkippedInSearxngOnlyMode: true } : {}),
    ...(yandexSkipNote ? { yandexSkipNote } : {}),
    ...(anyFallbackUsed ? { fallbackUsed: true } : {}),
    qaTelemetry: qaFusionOutcome.qaTelemetry,
    ...(errors.length > 0 && mergedResults.length === 0 ? { error: errors[0] } : {}),
  };

  // Build compatibility candidateEntities, report, and matches directly from the real search results (never overwriting with Wikipedia bios)
  const candidateEntities: DescriptionCandidateEntity[] = mergedResults
    .slice(0, 6)
    .map((item, idx) => {
      const bestImage = item.imageUrl || item.previewImageUrl || item.thumbnail;
      const cleanDomain = computeResultDisplayDomain(item.url, item.domain);
      const cleanOrigin =
        stripSearchEngineNamesFromList([item.channelOrAuthor, item.platform, cleanDomain])[0] ||
        cleanDomain;
      return {
        id: `serp_desc_cand_${idx + 1}`,
        name: item.title,
        entityType: item.isVideo ? `${item.platform} Video` : `${item.platform} Result`,
        creatorOrOrigin: cleanOrigin,
        releaseYearOrEra: item.publishedDate || (item.duration ? `Duration ${item.duration}` : 'Live Web'),
        confidencePercent: Math.max(72, 98 - idx * 4),
        whyItMatches: item.snippet,
        matchingTraits: [
          item.platform,
          ...(item.duration ? [`Duration: ${item.duration}`] : []),
          ...(item.publishedDate ? [item.publishedDate] : []),
          ...(item.source ? [`Source: ${item.source}`] : [`Engine: ${item.engine}`]),
        ],
        primaryUrl: item.url,
        verificationQueries: [item.queryExecuted],
        thumbnailUrl: bestImage,
        referenceImageUrl: bestImage,
        imageGallery: bestImage ? [bestImage] : [],
        imageCaption: item.title,
      };
    });

  const providerLabel =
    providerUsed === 'searxng'
      ? 'SearXNG (0 credits)'
      : providerUsed === 'serper'
        ? 'Serper.dev'
        : providerUsed === 'hybrid'
          ? 'Multi-Provider Hybrid'
          : 'SerpApi';

  const report = await synthesizeDescriptionSubjectDossier({
    description: params.description,
    subjectCategory: cleanLegacySubjectCategory,
    eraOrYearHint: params.eraOrYearHint,
    quoteOrDialogueHint: params.quoteOrDialogueHint,
    visualDetailsHint: params.visualDetailsHint,
    mergedResults,
    executedQueries,
    enginesToRun,
    matchedEngines: Array.from(matchedEnginesSet),
    providerLabel,
    excludeEncyclopedia,
    aiClient: params.aiClient,
  });

  const classifyStrictLensPlatformBucket = (
    rawUrl: string
  ): AggregatedLensMatch['platform'] => {
    const cleanHost = extractCleanUrlHostname(rawUrl);
    if (isStrictYouTubeUrl(rawUrl)) return 'YouTube';
    if (
      cleanHost === 'reddit.com' ||
      cleanHost.endsWith('.reddit.com') ||
      cleanHost === 'redd.it'
    ) {
      return 'Reddit';
    }
    const socialHosts = [
      'tiktok.com',
      'instagram.com',
      'twitter.com',
      'x.com',
      'facebook.com',
      'fb.watch',
      'vimeo.com',
      'twitch.tv',
      'bilibili.com',
      'pinterest.com',
      'threads.net',
    ];
    if (socialHosts.some((h) => cleanHost === h || cleanHost.endsWith(`.${h}`))) {
      return 'TikTok / Social';
    }
    return 'News & Web';
  };

  const matches: AggregatedLensMatch[] = mergedResults.slice(0, 12).map((item, idx) => ({
    normalizedUrl: item.normalizedUrl,
    url: item.url,
    title: item.title,
    domain: computeResultDisplayDomain(item.url, item.domain),
    platform: classifyStrictLensPlatformBucket(item.url),
    thumbnail:
      item.imageUrl ||
      item.previewImageUrl ||
      item.thumbnail ||
      '',
    hits: Math.max(1, 3 - Math.floor(idx / 3)),
    totalFrames: 3,
    matchedTimestamps: [item.duration || '00:00.0'],
    matchedFrameIds: [`describe_${idx + 1}`],
    bestPosition: item.position || idx + 1,
    matchClassification: classifyMatchVariant(3, 3, item.title, item.url),
    similarityScore: Math.max(78, 98 - idx * 2),
    publishedDate: item.publishedDate,
  }));

  return {
    results: mergedResults,
    serpapiStatus,
    resolvedCategory,
    intentReason,
    candidateEntities,
    report,
    matches,
  };
}

/**
 * Formats the user's searched subject into clean Title Case (e.g., `"syren de mer"` -> `"Syren De Mer"`).
 */
export function formatSearchedSubjectTitle(rawDescription: string): string {
  const core = extractCoreSubjectKeywords(rawDescription)
    .replace(/\s+/g, ' ')
    .trim();
  if (!core) return '';

  const words = core.split(/\s+/).filter(Boolean);
  const lowerMinorWords = new Set(['a', 'an', 'the', 'and', 'or', 'in', 'on', 'at', 'to', 'for', 'of', 'with']);

  return words
    .map((word, idx) => {
      // Preserve intentional acronyms / hyphenated model codes like DMC-12, 4K, II, TV
      if (/^[A-Z0-9-]{2,}$/.test(word) && /[A-Z]/.test(word) && word !== word.toUpperCase()) {
        return word;
      }
      if (/^(?:4K|8K|HD|TV|II|III|IV|VI|VII|UFC|NBA|NFL|DMC-\d+)$/i.test(word)) {
        return word.toUpperCase();
      }
      const lower = word.toLowerCase();
      // For longer descriptive phrases (> 5 words), keep minor prepositions/articles lowercase internally;
      // for short 1-5 word subject/person names (e.g. "syren de mer"), capitalize every word -> "Syren De Mer".
      if (words.length > 5 && idx > 0 && idx < words.length - 1 && lowerMinorWords.has(lower)) {
        return lower;
      }
      return lower.replace(/(^|['-])([a-z])/g, (_m, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`);
    })
    .join(' ');
}

/**
 * Checks whether a result title is a web profile / hub / site-suffixed page title
 * (e.g. `"Syren De Mer | TikTok"`, `"Syren De Mer (@syrendemer) - Instagram"`, `"Syren De Mer — TMDB"`)
 * rather than a single standalone official video title.
 */
function isSiteSuffixedOrWebProfileTitle(
  rawTitle?: string | null,
  rawUrl?: string | null,
  cleanSubject?: string
): boolean {
  const title = String(rawTitle || '').trim();
  if (!title) return true;
  if (rawUrl && (isGenericDirectoryOrCategoryPage(rawUrl, title) || isProfileOnlySocialLink(rawUrl))) {
    return true;
  }

  // Matches "<Name> (@handle) | TikTok", "<Name> - FreeOnes", "<Name> — The Movie Database (TMDB)", etc.
  const siteSuffixMatch = title.match(
    /^(.+?)\s*(?:\(@[A-Za-z0-9_.]+\))?\s*(?:[-|—–•·:]\s*)(tiktok|instagram|x\s*\/\s*twitter|twitter|x|reddit|youtube|vimeo|imdb|tmdb|the\s+movie\s+database|wikipedia|iafd|freeones|boobpedia|babepedia|indexxx|thenude|pornhub|xvideos|xhamster|spankbang|eporner|xnxx|redtube|youporn|onlyfans|fansly|manyvids|chaturbate|stripchat)\b.*$/i
  );
  if (siteSuffixMatch) {
    const prefix = siteSuffixMatch[1].replace(/\(@[^)]+\)/g, '').trim();
    const prefixWords = prefix.split(/\s+/).filter(Boolean);
    if (
      prefixWords.length <= 5 ||
      (cleanSubject && prefix.toLowerCase() === cleanSubject.toLowerCase())
    ) {
      return true;
    }
  }

  return false;
}

function sanitizeCreatorAttributionString(
  rawCreator: string | undefined | null,
  fallbackLabel: string
): string {
  const trimmed = String(rawCreator || '').trim();
  if (!trimmed) return fallbackLabel;
  if (isSearchEngineOrProviderName(trimmed)) return fallbackLabel;
  // Reject strings whose primary token before `(` or `·` is a raw tracking/engine prefix like `go (eporner.com)`
  const leadingToken = trimmed.split(/[\s(·—|-]+/)[0]?.trim() || '';
  if (
    /^(?:go|www\d*|m|mobile|amp|http|https|com|org|net|brave|google|bing|searxng|duckduckgo|yandex|serper|serpapi|sepiasearch|peertube)$/i.test(
      leadingToken
    )
  ) {
    return fallbackLabel;
  }
  return trimmed;
}
export async function synthesizeDescriptionSubjectDossier(params: {
  description: string;
  subjectCategory?: DescriptionSubjectCategory;
  eraOrYearHint?: string;
  quoteOrDialogueHint?: string;
  visualDetailsHint?: string;
  mergedResults: DescriptionSerpSearchResultItem[];
  executedQueries: string[];
  enginesToRun: Array<'google_videos' | 'google' | 'yandex'>;
  matchedEngines: string[];
  providerLabel: string;
  excludeEncyclopedia: boolean;
  aiClient?: GoogleGenAI | null;
}): Promise<GeminiDetectiveReport> {
  const baseline = buildDeterministicDescriptionSearchResult({
    description: params.description,
    subjectCategory: params.subjectCategory,
    eraOrYearHint: params.eraOrYearHint,
    quoteOrDialogueHint: params.quoteOrDialogueHint,
    visualDetailsHint: params.visualDetailsHint,
  }).report;

  const results = params.mergedResults;
  const topItem = results[0];
  const isCuratedSubjectMatch = !baseline.likelyTitle.includes('Grounded Web & Media Identification') &&
    !baseline.likelyCreatorOrSource.includes('Grounded Web & Media Identification');

  const cleanSearchedSubject = formatSearchedSubjectTitle(params.description);

  // Strictly strip all search-engine/source names & raw tracking prefixes (`go`, `www`, `http`, `com`, `brave`, `google`, `bing`, `searxng`)
  const uniqueChannels = stripSearchEngineNamesFromList(
    results
      .map((r) => (r.channelOrAuthor || '').trim())
      .filter((c) => Boolean(c && c.length > 1))
  ).slice(0, 5);

  const uniquePlatforms = stripSearchEngineNamesFromList(
    results
      .map((r) => {
        const cleanDom = computeResultDisplayDomain(r.url, r.domain);
        const cleanPlat = resolveFriendlyPlatformName(r.url, r.platform);
        return (cleanPlat && cleanPlat !== 'Web' ? cleanPlat : cleanDom).trim();
      })
      .filter((p) => Boolean(p && p.toLowerCase() !== 'web'))
  ).slice(0, 5);

  const uniqueDurations = Array.from(
    new Set(
      results
        .map((r) => (r.duration || '').trim())
        .filter(Boolean)
    )
  ).slice(0, 3);

  const firstPublishedDate =
    results.map((r) => (r.publishedDate || '').trim()).find(Boolean) ||
    params.eraOrYearHint?.trim() ||
    baseline.webIntelligence?.firstSeenOrReleaseDate;

  const groundedLinks: GroundedSourceLink[] =
    results.length > 0
      ? results.slice(0, 10).map((item) => ({
          title: item.title,
          uri: unwrapSearchRedirectUrl(item.url) || item.url,
          domain: computeResultDisplayDomain(item.url, item.domain),
        }))
      : (baseline.groundedLinks || []).filter(
          (l) => !params.excludeEncyclopedia || !isEncyclopediaOrBioUrl(l.uri)
        );

  const topDisplayDomain = topItem
    ? computeResultDisplayDomain(topItem.url, topItem.domain)
    : 'web';
  const topFriendlyPlatform = topItem
    ? resolveFriendlyPlatformName(topItem.url, topItem.platform)
    : '';

  const cleanTopChannelOrPlatform =
    stripSearchEngineNamesFromList([
      topItem?.channelOrAuthor,
      topFriendlyPlatform,
      topDisplayDomain,
    ])[0] ||
    (topDisplayDomain !== 'web' ? topDisplayDomain : 'Multi-Platform Web Index');

  // Determine whether results are web pages / profile / index pages rather than a single official video title
  const topSample = results.slice(0, 5);
  const webPageCountInTopSample = topSample.filter(
    (r) => !r.isVideo || (!r.duration && r.engine !== 'google_videos')
  ).length;
  const areResultsPrimarilyWebPages =
    Boolean(topItem) &&
    (!topItem.isVideo ||
      (!topItem.duration && topItem.engine !== 'google_videos') ||
      webPageCountInTopSample > topSample.length / 2 ||
      isSiteSuffixedOrWebProfileTitle(topItem.title, topItem.url, cleanSearchedSubject));

  const topSnippetsSummary = results
    .slice(0, 2)
    .map((r) => r.snippet)
    .filter((s) => Boolean(s && s.length > 15))
    .join(' ');

  let likelyTitle = isCuratedSubjectMatch
    ? baseline.likelyTitle
    : topItem
      ? areResultsPrimarilyWebPages && cleanSearchedSubject
        ? cleanSearchedSubject
        : topItem.title
      : cleanSearchedSubject || baseline.likelyTitle;

  const defaultTopCreatorAttribution = topItem
    ? cleanTopChannelOrPlatform.toLowerCase() === topDisplayDomain.toLowerCase()
      ? `${topDisplayDomain}${uniquePlatforms.length > 1 ? ` · Indexed across ${uniquePlatforms.slice(0, 3).join(', ')}` : ''}`
      : `${cleanTopChannelOrPlatform} (${topDisplayDomain})${uniquePlatforms.length > 1 ? ` · +${uniquePlatforms.length - 1} Corroborating Sources` : ''}`
    : sanitizeCreatorAttributionString(baseline.likelyCreatorOrSource, 'Multi-Platform Web Index');

  let likelyCreatorOrSource = sanitizeCreatorAttributionString(
    isCuratedSubjectMatch && topItem
      ? `${baseline.likelyCreatorOrSource} · Matched on ${cleanTopChannelOrPlatform} (${topDisplayDomain})`
      : defaultTopCreatorAttribution,
    topDisplayDomain !== 'web' ? topDisplayDomain : 'Multi-Platform Web Index'
  );

  let executiveSummary =
    results.length > 0
      ? isCuratedSubjectMatch
        ? `${baseline.executiveSummary} Live ${params.providerLabel} search corroborated ${results.length} matching video and web sources, led by "${topItem.title}" on ${cleanTopChannelOrPlatform}${topItem.duration ? ` (${topItem.duration})` : ''}.`
        : `Forensic subject analysis across ${results.length} live ${params.providerLabel} results identifies "${likelyTitle}" across ${uniquePlatforms.slice(0, 3).join(', ') || topDisplayDomain}${topItem.duration ? ` (primary runtime ${topItem.duration})` : ''}. ${topSnippetsSummary || baseline.executiveSummary}`
      : baseline.executiveSummary;

  let authenticityAssessment =
    results.length > 0
      ? `Verified across ${results.length} direct ${params.providerLabel} index matches (${uniquePlatforms.join(', ') || topDisplayDomain})${uniqueDurations.length > 0 ? ` with indexed video durations (${uniqueDurations.join(', ')})` : ''} and direct source provenance.`
      : baseline.authenticityAssessment ||
        'Subject dossier synthesized from semantic description traits, contextual era/quote clues, and cross-platform reference indexes.';

  let visibleTextAndLogos = stripSearchEngineNamesFromList([
    ...(isCuratedSubjectMatch ? baseline.visibleTextAndLogos : []),
    ...uniqueChannels.slice(0, 3),
    ...uniquePlatforms.slice(0, 3),
    ...(params.visualDetailsHint ? [params.visualDetailsHint.trim()] : []),
  ]).slice(0, 6);

  let spokenQuotesOrLyrics = Array.from(
    new Set([
      ...(params.quoteOrDialogueHint ? [params.quoteOrDialogueHint.trim()] : []),
      ...(isCuratedSubjectMatch ? baseline.spokenQuotesOrLyrics : []),
    ].filter(Boolean))
  ).slice(0, 4);

  const isShortSubjectName =
    Boolean(cleanSearchedSubject) && cleanSearchedSubject.split(/\s+/).length <= 4;

  let peopleOrCharacters = stripSearchEngineNamesFromList([
    ...(isCuratedSubjectMatch ? baseline.visualClues.peopleOrCharacters : []),
    ...(isShortSubjectName ? [cleanSearchedSubject] : []),
    ...uniqueChannels.slice(0, 3),
    ...(topItem && cleanTopChannelOrPlatform !== 'Multi-Platform Web Index'
      ? [cleanTopChannelOrPlatform]
      : []),
  ]).slice(0, 5);

  let locationsOrSettings = stripSearchEngineNamesFromList([
    ...(isCuratedSubjectMatch ? baseline.visualClues.locationsOrSettings : []),
    ...(params.visualDetailsHint ? [params.visualDetailsHint.trim()] : []),
    ...uniquePlatforms.map((p) => `${p} Distribution`),
  ]).slice(0, 5);

  let mediaOrGameElements = stripSearchEngineNamesFromList([
    ...(isCuratedSubjectMatch ? baseline.visualClues.mediaOrGameElements : []),
    ...(uniqueDurations.length > 0 ? [`Video Duration: ${uniqueDurations.join(' / ')}`] : []),
    ...(params.eraOrYearHint ? [`Era: ${params.eraOrYearHint.trim()}`] : []),
  ]).slice(0, 5);

  let customWebIntel: Partial<GeminiDetectiveReport['webIntelligence']> = {
    ...(firstPublishedDate ? { firstSeenOrReleaseDate: firstPublishedDate } : {}),
    ...(peopleOrCharacters.length > 0
      ? { castAndKeyCredits: stripSearchEngineNamesFromList(peopleOrCharacters) }
      : {}),
  };

  // Optional Gemini subject dossier enrichment when aiClient is available
  if (params.aiClient) {
    try {
      const topContextLines = results
        .slice(0, 5)
        .map(
          (r, i) =>
            `${i + 1}. "${r.title}" — ${stripSearchEngineNamesFromList([r.channelOrAuthor, r.platform])[0] || r.domain} (${r.domain})${r.duration ? ` [${r.duration}]` : ''}${r.publishedDate ? ` (${r.publishedDate})` : ''}: ${r.snippet}`
        )
        .join('\n');

      const dossierPrompt = `You are Person Trace's Forensic Subject Dossier Analyst. Build a comprehensive subject forensic dossier (matching the depth of our Standalone Image Forensic Dossier) for the user's description search:
User Description: "${params.description}"
Subject Category: "${params.subjectCategory || 'any'}"${params.visualDetailsHint ? `\nVisual Trait Hint: "${params.visualDetailsHint}"` : ''}${params.quoteOrDialogueHint ? `\nQuote/Dialogue Hint: "${params.quoteOrDialogueHint}"` : ''}${params.eraOrYearHint ? `\nEra/Year Hint: "${params.eraOrYearHint}"` : ''}
${topContextLines ? `\nTop Live Search Matches (${params.providerLabel}):\n${topContextLines}` : ''}

Return a concise JSON object describing the identified subject, movie, show, person, character, object, or video clip (NEVER include internal search engine names like google cse, bing videos, brave.videos, sepiasearch, searxng, duckduckgo, yandex, serper, or serpapi in any field):
- likelyTitle: Exact identified subject title, work, character, or video source.
- likelyCreatorOrSource: Attributed creator, studio, director, channel, or manufacturer.
- executiveSummary: 2-3 sentence editorial forensic dossier explaining who/what the subject is, its origin/background, key visual & contextual traits, and how the matched sources verify it.
- authenticityAssessment: 1-2 sentence provenance & source verification assessment covering official release/channel lineage and online distribution.
- visibleTextAndLogos: 2-5 associated titles, brand marks, channels, or on-screen identifiers.
- spokenQuotesOrLyrics: 1-3 famous or relevant quotes, dialogue lines, or lyrics associated with the subject (or empty array if none).
- peopleOrCharacters: 2-4 key people, actors, characters, or creators associated with the subject.
- locationsOrSettings: 1-3 key settings, worlds, locations, or platforms associated with the subject.
- mediaOrGameElements: 2-3 format, medium, genre, prop, or technical specifications.
- firstSeenOrReleaseDate: Original release year/date or first seen date.
- mediaFormatAndGenre: Concise media format and genre label.
- publicReceptionOrViralContext: 1-2 sentence summary of web circulation, cultural impact, or community reception.`;

      const gResp = await params.aiClient.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: [{ role: 'user', parts: [{ text: dossierPrompt }] }],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              likelyTitle: { type: Type.STRING },
              likelyCreatorOrSource: { type: Type.STRING },
              executiveSummary: { type: Type.STRING },
              authenticityAssessment: { type: Type.STRING },
              visibleTextAndLogos: { type: Type.ARRAY, items: { type: Type.STRING } },
              spokenQuotesOrLyrics: { type: Type.ARRAY, items: { type: Type.STRING } },
              peopleOrCharacters: { type: Type.ARRAY, items: { type: Type.STRING } },
              locationsOrSettings: { type: Type.ARRAY, items: { type: Type.STRING } },
              mediaOrGameElements: { type: Type.ARRAY, items: { type: Type.STRING } },
              firstSeenOrReleaseDate: { type: Type.STRING },
              mediaFormatAndGenre: { type: Type.STRING },
              publicReceptionOrViralContext: { type: Type.STRING },
            },
            required: [
              'likelyTitle',
              'likelyCreatorOrSource',
              'executiveSummary',
              'authenticityAssessment',
            ],
          },
        },
      });

      if (gResp && gResp.text) {
        const parsed = JSON.parse(
          gResp.text.trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim()
        ) as Record<string, any>;
        if (parsed.likelyTitle) {
          const candTitle = String(parsed.likelyTitle).trim();
          likelyTitle =
            areResultsPrimarilyWebPages &&
            cleanSearchedSubject &&
            isSiteSuffixedOrWebProfileTitle(candTitle, topItem?.url, cleanSearchedSubject)
              ? cleanSearchedSubject
              : candTitle;
        }
        if (parsed.likelyCreatorOrSource) {
          likelyCreatorOrSource = sanitizeCreatorAttributionString(
            String(parsed.likelyCreatorOrSource),
            likelyCreatorOrSource
          );
        }
        if (parsed.executiveSummary) {
          executiveSummary = String(parsed.executiveSummary).trim();
        }
        if (parsed.authenticityAssessment) {
          authenticityAssessment = String(parsed.authenticityAssessment).trim();
        }
        if (Array.isArray(parsed.visibleTextAndLogos) && parsed.visibleTextAndLogos.length > 0) {
          visibleTextAndLogos = stripSearchEngineNamesFromList([
            ...parsed.visibleTextAndLogos.map((s: unknown) => String(s).trim()),
            ...visibleTextAndLogos,
          ]).slice(0, 6);
        }
        if (Array.isArray(parsed.spokenQuotesOrLyrics) && parsed.spokenQuotesOrLyrics.length > 0) {
          spokenQuotesOrLyrics = Array.from(
            new Set([
              ...spokenQuotesOrLyrics,
              ...parsed.spokenQuotesOrLyrics.map((s: unknown) => String(s).trim()),
            ].filter(Boolean))
          ).slice(0, 4);
        }
        if (Array.isArray(parsed.peopleOrCharacters) && parsed.peopleOrCharacters.length > 0) {
          peopleOrCharacters = stripSearchEngineNamesFromList([
            ...parsed.peopleOrCharacters.map((s: unknown) => String(s).trim()),
            ...peopleOrCharacters,
          ]).slice(0, 5);
        }
        if (Array.isArray(parsed.locationsOrSettings) && parsed.locationsOrSettings.length > 0) {
          locationsOrSettings = stripSearchEngineNamesFromList([
            ...parsed.locationsOrSettings.map((s: unknown) => String(s).trim()),
            ...locationsOrSettings,
          ]).slice(0, 5);
        }
        if (Array.isArray(parsed.mediaOrGameElements) && parsed.mediaOrGameElements.length > 0) {
          mediaOrGameElements = stripSearchEngineNamesFromList([
            ...parsed.mediaOrGameElements.map((s: unknown) => String(s).trim()),
            ...mediaOrGameElements,
          ]).slice(0, 5);
        }
        customWebIntel = {
          ...customWebIntel,
          ...(parsed.firstSeenOrReleaseDate
            ? { firstSeenOrReleaseDate: String(parsed.firstSeenOrReleaseDate).trim() }
            : {}),
          ...(parsed.mediaFormatAndGenre
            ? { mediaFormatAndGenre: String(parsed.mediaFormatAndGenre).trim() }
            : {}),
          ...(parsed.publicReceptionOrViralContext
            ? { publicReceptionOrViralContext: String(parsed.publicReceptionOrViralContext).trim() }
            : {}),
          castAndKeyCredits: stripSearchEngineNamesFromList(peopleOrCharacters),
        };
      }
    } catch {
      // Fall back gracefully to the deterministic + live-result subject dossier
    }
  }

  const suggestedQueries = Array.from(
    new Set([
      ...params.executedQueries,
      ...(baseline.searchQueriesSuggested || []),
      ...(topItem ? [`${topItem.title} ${topItem.channelOrAuthor || ''}`.trim()] : []),
    ].filter(Boolean))
  ).slice(0, 5);

  const report: GeminiDetectiveReport = {
    likelyTitle,
    likelyCreatorOrSource,
    confidenceLevel: results.length > 0 || isCuratedSubjectMatch ? 'High' : 'Medium',
    confidenceScore: results.length > 0 ? 96 : isCuratedSubjectMatch ? 95 : 86,
    executiveSummary,
    authenticityAssessment,
    visibleTextAndLogos: stripSearchEngineNamesFromList(visibleTextAndLogos),
    spokenQuotesOrLyrics,
    visualClues: {
      peopleOrCharacters: stripSearchEngineNamesFromList(peopleOrCharacters),
      locationsOrSettings: stripSearchEngineNamesFromList(locationsOrSettings),
      mediaOrGameElements: stripSearchEngineNamesFromList(mediaOrGameElements),
    },
    searchQueriesSuggested: suggestedQueries,
    groundedLinks,
    analyzedWithVideoAudio: false,
    searchMode: 'standard',
  };

  report.webIntelligence = buildEnrichedWebIntelligence({
    ...report,
    webIntelligence: customWebIntel as GeminiDetectiveReport['webIntelligence'],
  });
  if (report.webIntelligence && Array.isArray(report.webIntelligence.castAndKeyCredits)) {
    report.webIntelligence.castAndKeyCredits = stripSearchEngineNamesFromList(
      report.webIntelligence.castAndKeyCredits
    );
  }
  report.contentAutoTags = computeVideoContentAutoTags({
    geminiReport: report,
    videoFilename: report.likelyTitle,
  });

  return report;
}
