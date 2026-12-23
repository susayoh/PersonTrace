import { useCallback, useEffect, useState } from 'react';

export const GLOBAL_SAFE_MODE_STORAGE_KEY = 'persontrace_global_safe_mode_v1';
export const SAFE_MODE_CHANGED_EVENT = 'persontrace-safe-mode-changed';

export const PERSONTRACE_RATE_LIMIT_MESSAGE =
  'Person Trace is temporarily busy. Please wait a moment and try again.';
export const PERSONTRACE_UNAVAILABLE_MESSAGE =
  'Person Trace deep grounding is temporarily unavailable. Web lookup links remain ready below.';
export const PERSONTRACE_GENERIC_ERROR_MESSAGE =
  "Person Trace couldn't complete this search right now. Please retry in a moment.";


/**
 * Reads the Global Safe Mode setting from localStorage.
 * Strictly defaults to `true` (Safe Mode ON) when unset or unreadable.
 */
export function getGlobalSafeMode(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return true;
    }
    const stored = window.localStorage.getItem(GLOBAL_SAFE_MODE_STORAGE_KEY);
    if (stored === 'false') {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

/**
 * Persists Global Safe Mode and dispatches a `persontrace-safe-mode-changed` event
 * so all 4 search tabs stay synced in real time when toggled in Studio Settings.
 */
export function setGlobalSafeMode(enabled: boolean): boolean {
  const normalized = Boolean(enabled);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        GLOBAL_SAFE_MODE_STORAGE_KEY,
        normalized ? 'true' : 'false'
      );
      window.localStorage.setItem(
        'persontrace_safesearch_off_v1',
        normalized ? 'false' : 'true'
      );
    }
  } catch {
    // ignore storage errors
  }

  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent(SAFE_MODE_CHANGED_EVENT, { detail: { enabled: normalized } })
      );
      window.dispatchEvent(new Event('persontrace-serp-config-updated'));
    } catch {
      // ignore event dispatch errors
    }
  }

  return normalized;
}

/**
 * React hook keeping any search tab or panel synchronized with Global Safe Mode.
 */
export function useGlobalSafeMode(): readonly [boolean, (enabled: boolean) => void] {
  const [safeMode, setSafeModeState] = useState<boolean>(() => getGlobalSafeMode());

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleCustomEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ enabled?: boolean }> | undefined)?.detail;
      if (detail && typeof detail.enabled === 'boolean') {
        setSafeModeState(detail.enabled);
      } else {
        setSafeModeState(getGlobalSafeMode());
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (!event.key || event.key === GLOBAL_SAFE_MODE_STORAGE_KEY) {
        setSafeModeState(getGlobalSafeMode());
      }
    };

    window.addEventListener(SAFE_MODE_CHANGED_EVENT, handleCustomEvent);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(SAFE_MODE_CHANGED_EVENT, handleCustomEvent);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const updateSafeMode = useCallback((enabled: boolean) => {
    const next = setGlobalSafeMode(enabled);
    setSafeModeState(next);
  }, []);

  return [safeMode, updateSafeMode] as const;
}

/**
 * Normalizes backend or provider errors into clean, product-grade Person Trace Engine copy,
 * removing internal provider names, raw billing links, "AI Studio", and "Secrets panel".
 */
export function sanitizePersonTraceErrorMessage(rawMessage?: string | null): string {
  const msg = String(rawMessage || '').trim();
  if (!msg) return PERSONTRACE_GENERIC_ERROR_MESSAGE;

  if (
    /^(?:Please (?:upload|select|enable|enter)|Unsupported file format|No image found on clipboard)/i.test(
      msg
    )
  ) {
    return msg;
  }

  if (
    /429|RESOURCE_EXHAUSTED|rate[\s_-]*limit|too many requests|quota|temporarily busy/i.test(
      msg
    )
  ) {
    return PERSONTRACE_RATE_LIMIT_MESSAGE;
  }

  if (
    /AI Studio|aistudio|Secrets\s*panel|Secrets\b|billing-enabled|GEMINI_API_KEY|SERPAPI_KEY|SERPER_API_KEY|PERMISSION_DENIED|API_KEY_INVALID|not configured|temporarily unavailable|\b401\b|\b403\b/i.test(
      msg
    )
  ) {
    return PERSONTRACE_UNAVAILABLE_MESSAGE;
  }

  return PERSONTRACE_GENERIC_ERROR_MESSAGE;
}

const CLIENT_EXPLICIT_ADULT_DOMAINS: readonly string[] = [
  'pornhub.com',
  'xvideos.com',
  'xhamster.com',
  'xnxx.com',
  'spankbang.com',
  'eporner.com',
  'redtube.com',
  'youporn.com',
  'tube8.com',
  'tnaflix.com',
  'motherless.com',
  'maturetube.com',
  'beeg.com',
  'fuq.com',
  'txxx.com',
  'upornia.com',
  'hclips.com',
  'alphaporno.com',
  'drtuber.com',
  'sunporno.com',
  'nuvid.com',
  'thumbzilla.com',
  'yespornplease.com',
  'daftsex.com',
  'sxyprn.com',
  'hqporner.com',
  'porntrex.com',
  'pornone.com',
  'vjav.com',
  'javhd.com',
  'javmost.com',
  'nhentai.net',
  'hanime.tv',
  'rule34.xxx',
  'rule34.paheal.net',
  'rule34.us',
  'rule34.world',
  'gelbooru.com',
  'danbooru.donmai.us',
  'sankakucomplex.com',
  'yande.re',
  'konachan.com',
  'e-hentai.org',
  'exhentai.org',
  'hitomi.la',
  'tsumino.com',
  '8muses.com',
  'luscious.net',
  'multporn.net',
  'fakku.net',
  'e621.net',
  'furaffinity.net',
  'chaturbate.com',
  'stripchat.com',
  'livejasmin.com',
  'bongacams.com',
  'cam4.com',
  'myfreecams.com',
  'camsoda.com',
  'onlyfans.com',
  'fansly.com',
  'loyalfans.com',
  'manyvids.com',
  'fapello.com',
  'coomer.su',
  'kemono.su',
  'erome.com',
  'bunkr.si',
  'simpcity.su',
  'thothub.to',
  'iafd.com',
  'freeones.com',
  'babepedia.com',
  'boobpedia.com',
  'indexxx.com',
  'thenude.com',
  'sex.com',
  'redgifs.com',
  'brazzers.com',
  'naughtyamerica.com',
  'realitykings.com',
  'bangbros.com',
  'vixen.com',
  'blacked.com',
  'tushy.com',
  'deeper.com',
  'slayed.com',
  'adulttime.com',
  'data18.com',
  'teamskeet.com',
  'mofos.com',
  'evilangel.com',
  'kink.com',
  'javlibrary.com',
  'javdb.com',
  'r18.com',
  'dmm.co.jp',
  'playboy.com',
  'penthouse.com',
  'hustler.com',
  'metart.com',
  'twistys.com',
  'babes.com',
  'digitalplayground.com',
  'wicked.com',
  'girlsway.com',
  'missav.com',
  'missav.ws',
  'jable.tv',
  'imagefap.com',
  'pornpics.com',
  'hdzog.com',
  'tubegalore.com',
  'heavy-r.com',
  'efukt.com',
  'kaotic.com',
  'theync.com',
  'crazyshit.com',
  'bestgore.com',
];

const CLIENT_EXPLICIT_HOST_SUBSTRING_RE =
  /(?:porn|xxx|xvideos|xhamster|xnxx|hentai|maturetube|spankbang|eporner|redtube|youporn|sexvid|camgirl|chaturbate|stripchat|fapello|erome|rule34|nhentai|boobpedia|babepedia|iafd|freeones|brazzers|missav|jable|redgifs|hitomi|sankakucomplex|e-hentai|exhentai|gelbooru|danbooru|bestgore|kaotic|heavy-r|efukt)/i;

const CLIENT_EXPLICIT_URL_PATH_RE =
  /\/r\/(?:nsfw|gonewild|realgirls|rule34|hentai|ecchi|tiktoknsfw|tiktokthots|celebsnsfw|nsfw_gif|nsfw_gifs|boobs|tits|ass|pawg|milf|cumsluts|sluts|nudes|leaks|onlyfans|babe|babes|busty)\b/i;

const CLIENT_HARD_EXPLICIT_TEXT_RE =
  /\b(?:porn|porno|pornhub|pornstar|xxx|nsfw|nsfl|hentai|xhamster|xvideos|xnxx|maturetube|spankbang|eporner|redtube|youporn|tube8|tnaflix|motherless|chaturbate|stripchat|camgirl|onlyfans|fansly|rule34|nhentai|fapello|erome|brazzers|bangbros|naughtyamerica|realitykings|nudes?|nudity|naked|topless|sex\s+tape|sex\s+videos?|sex\s+scenes?|hardcore\s+sex|anal\s+sex|oral\s+sex|blowjob|handjob|titjob|footjob|cumshot|creampie|gangbang|milf\s+porn|teen\s+porn|lesbian\s+porn|anal\s+porn|hardcore\s+porn|erotic\s+video|uncensored\s+hentai|ahegao|futanari|masturbat(?:e|ion|ing)|boobs|tits|nipples?|pussy|vagina|penis|cock|fuck|fucking|bdsm|bondage|slut|whore|camwhore|deepthroat|squirting|bukkake|bestgore|gore\s+video|beheading|dismemberment|snuff\s+film)\b/i;

const CLIENT_SUGGESTIVE_OR_SENSITIVE_TEXT_RE =
  /\b(?:bikini\s+haul|micro\s*bikini|see[\s-]*through|sheer\s+lingerie|lingerie|underwear|panties|thong|cleavage|underboob|sideboob|gravure|ecchi|lewd|fan\s*service|pin[\s-]*up|boudoir|thirst\s*trap|twerk(?:ing)?|booty|busty|curvy\s+model|swimsuit\s+model|cosplay\s+bikini|bunny\s+girl|succubus|seductive|provocative|sensual|erotic|steamy|18\+|r18|adult\s+only|mature\s+content|viewer\s+discretion|graphic\s+violence|gore|bloody|crime\s+scene|disturbing)\b/i;

export interface SafeModeEvaluatedContentInput {
  title?: string | null;
  snippet?: string | null;
  content?: string | null;
  url?: string | null;
  link?: string | null;
  uri?: string | null;
  domain?: string | null;
  source?: string | null;
  thumbnail?: string | null;
  imageUrl?: string | null;
  previewImageUrl?: string | null;
  channelOrAuthor?: string | null;
}

export interface SafeModeContentVerdict {
  action: 'allow' | 'blur' | 'hide';
  isExplicit: boolean;
  isSensitive: boolean;
  reason?: string;
}

function extractHostnameSafe(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim().toLowerCase();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return trimmed.replace(/^https?:\/\/(?:www\.)?/, '').split('/')[0] || '';
  }
}

function matchesClientExplicitDomain(hostOrUrl: string): boolean {
  const host = extractHostnameSafe(hostOrUrl);
  if (!host) return false;
  if (CLIENT_EXPLICIT_HOST_SUBSTRING_RE.test(host)) return true;
  return CLIENT_EXPLICIT_ADULT_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * Evaluates a search result, visual match, or media item under Global Safe Mode:
 * - When `globalSafeMode` is `false` (Safe Mode OFF): returns `action: 'allow'`.
 * - When `globalSafeMode` is `true` (Safe Mode ON):
 *   - Hard explicit/adult/NSFW/gore domains, subreddits, or keywords return `action: 'hide'`.
 *   - Borderline suggestive, risqué, or graphic/disturbing items return `action: 'blur'`.
 */
export function evaluateSafeModeContent(
  item: SafeModeEvaluatedContentInput | null | undefined,
  globalSafeMode: boolean
): SafeModeContentVerdict {
  if (!globalSafeMode || !item) {
    return { action: 'allow', isExplicit: false, isSensitive: false };
  }

  const rawUrl = String(item.url || item.link || item.uri || '').trim();
  const domain = String(item.domain || '').trim();
  const thumbUrl = String(item.thumbnail || item.imageUrl || item.previewImageUrl || '').trim();

  if (
    matchesClientExplicitDomain(rawUrl) ||
    matchesClientExplicitDomain(domain) ||
    matchesClientExplicitDomain(thumbUrl) ||
    CLIENT_EXPLICIT_URL_PATH_RE.test(rawUrl)
  ) {
    return {
      action: 'hide',
      isExplicit: true,
      isSensitive: true,
      reason: 'Explicit domain or NSFW path hidden by Global Safe Mode',
    };
  }

  const combinedText = [
    item.title,
    item.snippet,
    item.content,
    item.source,
    item.channelOrAuthor,
    rawUrl,
  ]
    .filter(Boolean)
    .join(' ');

  if (CLIENT_HARD_EXPLICIT_TEXT_RE.test(combinedText)) {
    return {
      action: 'hide',
      isExplicit: true,
      isSensitive: true,
      reason: 'Explicit content hidden by Global Safe Mode',
    };
  }

  if (CLIENT_SUGGESTIVE_OR_SENSITIVE_TEXT_RE.test(combinedText)) {
    return {
      action: 'blur',
      isExplicit: false,
      isSensitive: true,
      reason: 'Sensitive / suggestive media blurred by Global Safe Mode',
    };
  }

  return { action: 'allow', isExplicit: false, isSensitive: false };
}

