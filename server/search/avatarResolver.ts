import type {
  DisambiguatedSource,
  EmailPivotResult,
  PersonSeedInput,
  UsernamePivotHit,
} from '../../src/types/persontrace';

export interface ResolvedSubjectAvatar {
  avatarUrl?: string;
  subjectDescription?: string;
  source?: 'wikipedia' | 'pivot' | 'gravatar';
  wikipediaTitle?: string;
}

export interface ResolveSubjectAvatarOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 3500;
const WIKIPEDIA_SUMMARY_BASE = 'https://en.wikipedia.org/api/rest_v1/page/summary/';
const WIKIPEDIA_USER_AGENT =
  'PersonTrace/1.2 (Open-Source OSINT Research Tool; https://github.com/susayoh/person-trace)';

const NON_ARTICLE_WIKI_PREFIXES = new Set([
  'special',
  'file',
  'image',
  'category',
  'talk',
  'user',
  'wikipedia',
  'help',
  'portal',
  'template',
  'module',
  'draft',
  'media',
  'mediawiki',
]);

const PREFERRED_PIVOT_PLATFORMS = ['github', 'reddit', 'devto', 'dev.to', 'gitlab', 'keybase'];

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  if (lower.startsWith('[') && lower.endsWith(']')) {
    return true;
  }
  return false;
}

/**
 * Validates that an avatar URL is a safe public http:/https: URL.
 */
export function sanitizeHttpAvatarUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

/**
 * Extracts a clean Wikipedia article title from a wikipedia.org/wiki/... URL.
 * Returns null for non-Wikipedia URLs or non-article namespaces (File:, Special:, etc.).
 */
export function extractWikipediaTitle(urlStr?: string | null): string | null {
  if (!urlStr || typeof urlStr !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'wikipedia.org' && !host.endsWith('.wikipedia.org')) {
    return null;
  }
  const wikiIdx = parsed.pathname.indexOf('/wiki/');
  if (wikiIdx === -1) return null;

  const rawTitle = parsed.pathname.slice(wikiIdx + '/wiki/'.length).trim();
  if (!rawTitle) return null;

  // Reject nested sub-paths like /wiki/A/B unless normal title punctuation
  const decoded = (() => {
    try {
      return decodeURIComponent(rawTitle);
    } catch {
      return rawTitle;
    }
  })()
    .replace(/#.*$/, '')
    .trim();

  if (!decoded || decoded.includes('..') || decoded.includes('\\')) {
    return null;
  }

  const colonIdx = decoded.indexOf(':');
  if (colonIdx > 0) {
    const prefix = decoded.slice(0, colonIdx).trim().toLowerCase();
    if (NON_ARTICLE_WIKI_PREFIXES.has(prefix)) {
      return null;
    }
  }

  return decoded;
}

/**
 * Picks the best matching Wikipedia URL from search hits, preferring English Wikipedia
 * and titles that match the seed full name.
 */
export function pickBestWikipediaSource(
  sources: DisambiguatedSource[],
  seedName?: string
): { source: DisambiguatedSource; title: string } | null {
  const candidates: Array<{ source: DisambiguatedSource; title: string; score: number }> = [];
  const nameTokens = (seedName || '')
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  for (const src of sources || []) {
    const title = extractWikipediaTitle(src.url);
    if (!title) continue;
    let score = 0;
    try {
      const host = new URL(src.url).hostname.toLowerCase();
      if (host === 'en.wikipedia.org') score += 10;
    } catch {
      // ignore
    }
    const normalizedTitle = title.replace(/_/g, ' ').toLowerCase();
    const matchedTokens = nameTokens.filter((t) => normalizedTitle.includes(t)).length;
    score += matchedTokens * 5;
    if (nameTokens.length > 0 && matchedTokens === nameTokens.length) {
      score += 8;
    }
    candidates.push({ source: src, title, score });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return { source: candidates[0].source, title: candidates[0].title };
}

interface WikipediaSummaryPayload {
  type?: string;
  title?: string;
  description?: string;
  thumbnail?: { source?: string };
  originalimage?: { source?: string };
}

/**
 * Calls the fixed HTTPS Wikipedia REST Summary API for a specific article title
 * with a strict AbortController timeout.
 */
export async function fetchWikipediaSummaryAvatar(
  title: string,
  options: ResolveSubjectAvatarOptions = {}
): Promise<{ avatarUrl?: string; subjectDescription?: string; title?: string } | null> {
  const cleanTitle = title.trim().replace(/\s+/g, '_');
  if (!cleanTitle) return null;

  const endpoint = `${WIKIPEDIA_SUMMARY_BASE}${encodeURIComponent(cleanTitle)}`;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? Math.min(options.timeoutMs, 5000)
      : DEFAULT_TIMEOUT_MS;
  const fetchFn = options.fetchImpl || fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchFn(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': WIKIPEDIA_USER_AGENT,
      },
      signal: controller.signal,
    });
    if (!resp.ok) return null;

    const data = (await resp.json()) as WikipediaSummaryPayload;
    if (!data || data.type === 'disambiguation') {
      return null;
    }
    const avatarUrl =
      sanitizeHttpAvatarUrl(data.thumbnail?.source) ||
      sanitizeHttpAvatarUrl(data.originalimage?.source);
    const subjectDescription =
      typeof data.description === 'string' && data.description.trim()
        ? data.description.trim().slice(0, 160)
        : undefined;

    if (!avatarUrl && !subjectDescription) return null;
    return {
      avatarUrl,
      subjectDescription,
      title: typeof data.title === 'string' && data.title.trim() ? data.title.trim() : cleanTitle.replace(/_/g, ' '),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function pickBestPivotAvatar(
  usernamePivots: UsernamePivotHit[] = [],
  emailPivot?: EmailPivotResult
): { avatarUrl: string; source: 'pivot' | 'gravatar' } | null {
  const foundWithAvatar = usernamePivots.filter(
    (hit) => hit.status === 'found' && Boolean(sanitizeHttpAvatarUrl(hit.avatarUrl))
  );

  if (foundWithAvatar.length > 0) {
    foundWithAvatar.sort((a, b) => {
      const aRank = PREFERRED_PIVOT_PLATFORMS.indexOf(a.platform.toLowerCase());
      const bRank = PREFERRED_PIVOT_PLATFORMS.indexOf(b.platform.toLowerCase());
      const scoreA = aRank === -1 ? 99 : aRank;
      const scoreB = bRank === -1 ? 99 : bRank;
      return scoreA - scoreB;
    });
    const bestUrl = sanitizeHttpAvatarUrl(foundWithAvatar[0].avatarUrl);
    if (bestUrl) {
      return { avatarUrl: bestUrl, source: 'pivot' };
    }
  }

  if (emailPivot?.gravatarFound && emailPivot.gravatarUrl) {
    const safeGravatar = sanitizeHttpAvatarUrl(emailPivot.gravatarUrl);
    if (safeGravatar) {
      return { avatarUrl: safeGravatar, source: 'gravatar' };
    }
  }

  return null;
}

/**
 * Resolves a public subject avatar and short description without any API key.
 * Priority:
 *  1. Wikipedia Summary API (if any hit links to wikipedia.org/wiki/...)
 *  2. Confirmed OSINT pivot avatars (GitHub, Reddit, Dev.to, GitLab, Keybase, Gravatar)
 *  3. undefined (UI renders styled initials fallback)
 */
export async function resolveSubjectAvatar(params: {
  seed?: Partial<PersonSeedInput>;
  sources: DisambiguatedSource[];
  usernamePivots?: UsernamePivotHit[];
  emailPivot?: EmailPivotResult;
  options?: ResolveSubjectAvatarOptions;
}): Promise<ResolvedSubjectAvatar> {
  let subjectDescription: string | undefined;
  let wikipediaTitle: string | undefined;

  const wikiCandidate = pickBestWikipediaSource(params.sources || [], params.seed?.fullName);
  if (wikiCandidate) {
    const wikiResult = await fetchWikipediaSummaryAvatar(wikiCandidate.title, params.options);
    if (wikiResult) {
      subjectDescription = wikiResult.subjectDescription;
      wikipediaTitle = wikiResult.title || wikiCandidate.title;
      if (wikiResult.avatarUrl) {
        return {
          avatarUrl: wikiResult.avatarUrl,
          subjectDescription,
          source: 'wikipedia',
          wikipediaTitle,
        };
      }
    }
  }

  const pivotAvatar = pickBestPivotAvatar(params.usernamePivots, params.emailPivot);
  if (pivotAvatar) {
    return {
      avatarUrl: pivotAvatar.avatarUrl,
      subjectDescription,
      source: pivotAvatar.source,
      wikipediaTitle,
    };
  }

  return {
    avatarUrl: undefined,
    subjectDescription,
    wikipediaTitle,
  };
}
