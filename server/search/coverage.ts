/**
 * Coverage expansion: bundled username-site sweep + name-based public APIs.
 *
 * Safety rules (same posture as the rest of PersonTrace):
 *  - Only fixed, known public hosts from usernameSites.ts / the API list
 *    below. The handle/name is the only variable, always URL-encoded.
 *  - No login, no auth walls, no credential anything. Sites that block us
 *    (403/429/login redirects) report `unknown`, never a guess.
 *  - Concurrency-capped, per-site timeout, identifying User-Agent,
 *    aggressive in-memory caching so repeat traces don't re-hammer sites.
 *  - Everything is fixture-testable: pass `fetchImpl` in tests, no live
 *    calls are made by the test suite.
 */
import type { PivotStatus, UsernamePivotHit } from '../../src/types/persontrace';
import { USERNAME_SITES, type UsernameSite } from './usernameSites';

export const COVERAGE_USER_AGENT =
  'PersonTrace-OSINT-Research/1.0 (+https://github.com/susayoh/PersonTrace)';

const DEFAULT_TIMEOUT_MS = 3500;
const DEFAULT_CONCURRENCY = 10;
const MAX_BODY_BYTES = 64 * 1024;
const CACHE_TTL_FOUND_MS = 6 * 60 * 60 * 1000;
const CACHE_TTL_UNKNOWN_MS = 10 * 60 * 1000;

export interface CoverageOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  concurrency?: number;
  now?: Date;
  /** Restrict the sweep to these site names (tests / fast mode). */
  onlySites?: string[];
  /** 'core' = FAST-mode subset; 'all' (default) = core + extended tier. */
  tier?: 'core' | 'all';
  /**
   * Overall sweep budget. Sites not started within the budget report
   * `timeout` (honestly unchecked) instead of stalling the whole trace;
   * core sites are ordered first so they always get checked.
   */
  maxElapsedMs?: number;
}

interface CacheEntry {
  hit: UsernamePivotHit;
  expiresAt: number;
}
const sweepCache = new Map<string, CacheEntry>();
export function clearCoverageCache(): void {
  sweepCache.clear();
}

function fillTemplate(template: string, handle: string): string {
  return template.split('{handle}').join(encodeURIComponent(handle));
}

/**
 * SSRF guard for the sweep: the fetched URL's host must be exactly the host
 * baked into the dataset template. A handle can never move the request to
 * another host (encodeURIComponent + this assertion, belt and suspenders).
 */
export function assertFixedHost(template: string, filledUrl: string): boolean {
  try {
    const t = new URL(template.split('{handle}').join('placeholder'));
    const f = new URL(filledUrl);
    // Subdomain templates ({handle}.example.com): filled host must end with
    // the template's registrable suffix and add exactly one label.
    if (template.includes('://{handle}.')) {
      const suffix = t.hostname.replace(/^placeholder\./, '');
      return f.hostname.endsWith(`.${suffix}`) && f.hostname.split('.').length === suffix.split('.').length + 1;
    }
    return f.hostname === t.hostname && f.protocol === 'https:';
  } catch {
    return false;
  }
}

async function readCapped(resp: Response, earlyExitMarkers: string[] = []): Promise<string> {
  try {
    const reader = resp.body?.getReader();
    if (!reader) return (await resp.text()).slice(0, MAX_BODY_BYTES);
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
        if (total >= MAX_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          break;
        }
        // Marker detection usually resolves in the first chunks; stop
        // downloading large profile pages once we know the answer.
        if (earlyExitMarkers.length) {
          const soFar = Buffer.concat(chunks).toString('utf8');
          if (earlyExitMarkers.some((m) => soFar.includes(m))) {
            await reader.cancel().catch(() => undefined);
            return soFar;
          }
        }
      }
    }
    return Buffer.concat(chunks).toString('utf8').slice(0, MAX_BODY_BYTES);
  } catch {
    return '';
  }
}

function classifySiteResponse(
  site: UsernameSite,
  status: number,
  finalUrl: string,
  body: string
): PivotStatus {
  // Bot-wall / rate-limit / auth: we don't know, and we say so.
  if (status === 401 || status === 403 || status === 429 || status === 503) return 'unknown';
  if (/\/(login|signin|sign-in|signup|register|auth)(\/|\?|$)/i.test(finalUrl)) return 'unknown';
  if (status === 404 || status === 410) return 'not_found';
  // Soft-404: site redirects missing profiles to a known error path.
  if (site.notFoundUrlIncludes && finalUrl.includes(site.notFoundUrlIncludes)) return 'not_found';

  if (site.detection === 'status') {
    if (site.notFoundWhen && body.includes(site.notFoundWhen)) return 'not_found';
    if (status >= 200 && status < 300) return 'found';
    return 'unknown';
  }
  // api / string detection
  if (site.notFoundWhen && body.includes(site.notFoundWhen)) return 'not_found';
  if (site.foundWhen) {
    if (body.includes(site.foundWhen)) return 'found';
    // API answered but without the existence marker: genuinely absent
    // (e.g. Keybase them:[null], Codeforces FAILED handled above).
    if (status >= 200 && status < 300) return 'not_found';
    return 'unknown';
  }
  if (status >= 200 && status < 300) return 'found';
  return 'unknown';
}

async function checkOneSite(
  site: UsernameSite,
  handle: string,
  opts: Required<Pick<CoverageOptions, 'timeoutMs'>> & CoverageOptions,
  checkedAt: string
): Promise<UsernamePivotHit> {
  const profileUrl = fillTemplate(site.profileUrl, handle);
  const base: UsernamePivotHit = {
    platform: site.name,
    handle,
    url: profileUrl,
    status: 'unknown',
    category: site.category,
    checkedAt,
  };
  if (site.handlePattern && !site.handlePattern.test(handle)) {
    return { ...base, status: 'unknown' };
  }
  const checkTemplate = site.checkUrl || site.profileUrl;
  const checkUrl = fillTemplate(checkTemplate, handle);
  if (!assertFixedHost(checkTemplate, checkUrl)) {
    return { ...base, status: 'error' };
  }

  const cacheKey = `${site.name}:${handle.toLowerCase()}`;
  const cached = sweepCache.get(cacheKey);
  const nowMs = (opts.now || new Date()).getTime();
  if (cached && cached.expiresAt > nowMs) return cached.hit;

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const controller = new AbortController();
  const siteTimeoutMs =
    site.tier === 'extended' ? Math.min(opts.timeoutMs, 3500) : opts.timeoutMs;
  const timer = setTimeout(() => controller.abort(), siteTimeoutMs);
  timer.unref?.();
  let hit: UsernamePivotHit;
  try {
    const resp = await fetchImpl(checkUrl, {
      headers: { 'User-Agent': COVERAGE_USER_AGENT, Accept: 'text/html,application/json;q=0.9,*/*;q=0.5' },
      signal: controller.signal,
      redirect: 'follow',
    });
    // Always read a capped body: status-only sites often expose the
    // profile display name in <title>/OpenGraph tags, and that name is
    // what lets a derived handle corroborate (or not). Without it most
    // found profiles were unusable identity evidence.
    const body = await readCapped(
      resp,
      [site.foundWhen, site.notFoundWhen].filter((m): m is string => Boolean(m))
    );
    const status = classifySiteResponse(site, resp.status, resp.url || checkUrl, body);
    hit = {
      ...base,
      status,
      ...(status === 'found' ? extractHtmlProfileFields(site.name, handle, body) : {}),
      ...extractRichFields(site.name, body),
    };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    hit = { ...base, status: name === 'AbortError' ? 'timeout' : 'error' };
  } finally {
    clearTimeout(timer);
  }

  // Timeout/error are transient (often local egress saturation), not
  // evidence about the site — never cache them, so a warm re-trace
  // retries exactly the sites that didn't answer.
  if (hit.status === 'found' || hit.status === 'not_found' || hit.status === 'unknown') {
    sweepCache.set(cacheKey, {
      hit,
      expiresAt:
        nowMs + (hit.status === 'unknown' ? CACHE_TTL_UNKNOWN_MS : CACHE_TTL_FOUND_MS),
    });
  }
  return hit;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, ' ').trim();
}

function metaContent(body: string, names: string[]): string | undefined {
  for (const name of names) {
    const re = new RegExp(
      `<meta[^>]+(?:property|name)=["']${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]+content=["']([^"']+)["']`,
      'i'
    );
    const alt = new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`,
      'i'
    );
    const m = body.match(re) || body.match(alt);
    if (m?.[1]) return decodeHtmlEntities(m[1]).slice(0, 300);
  }
  return undefined;
}

/** Extract display name / bio / avatar from profile-page HTML metadata. */
export function extractHtmlProfileFields(
  siteName: string,
  handle: string,
  body: string
): Partial<UsernamePivotHit> {
  if (!body || body.trim().startsWith('{')) return {};
  const title = decodeHtmlEntities(body.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || '');
  let displayName: string | undefined =
    metaContent(body, ['og:title', 'twitter:title', 'profile:username']) || title || undefined;
  if (displayName) {
    displayName = displayName
      .replace(new RegExp(`\\s*[|\\-–—·:]\\s*${siteName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*$`, 'i'), '')
      .replace(new RegExp(`\\(@?${handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`, 'i'), '')
      .replace(/^@/, '')
      .trim()
      .slice(0, 80);
    // A title that is only the handle/platform adds no corroboration.
    if (
      !displayName ||
      displayName.toLowerCase() === handle.toLowerCase() ||
      displayName.toLowerCase() === siteName.toLowerCase()
    ) displayName = undefined;
  }
  const bio = metaContent(body, ['og:description', 'twitter:description', 'description']);
  const avatarUrl = metaContent(body, ['og:image', 'twitter:image']);
  return {
    ...(displayName ? { displayName } : {}),
    ...(bio ? { bio: bio.slice(0, 240) } : {}),
    ...(avatarUrl && /^https:\/\//i.test(avatarUrl) ? { avatarUrl } : {}),
  };
}

/** Pull display name / bio / account-creation date out of API responses. */
function extractRichFields(
  siteName: string,
  body: string
): Partial<UsernamePivotHit> {
  if (!body || !body.trim().startsWith('{')) return {};
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return {};
  }
  const str = (v: unknown, max = 240) =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
  const iso = (v: unknown) => {
    if (typeof v === 'number' && v > 0) {
      const d = new Date(v < 10_000_000_000 ? v * 1000 : v);
      return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
    }
    if (typeof v === 'string' && v.trim()) {
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
    }
    return undefined;
  };
  switch (siteName) {
    case 'Bluesky':
      return {
        displayName: str(data.displayName, 80),
        bio: str(data.description),
        avatarUrl: str(data.avatar, 500),
        createdAt: iso(data.createdAt),
        publicMetrics: {
          ...(typeof data.followersCount === 'number' ? { followers: data.followersCount } : {}),
          ...(typeof data.followsCount === 'number' ? { following: data.followsCount } : {}),
          ...(typeof data.postsCount === 'number' ? { posts: data.postsCount } : {}),
        },
      };
    case 'Mastodon.social':
    case 'Mastodon.online':
    case 'Fosstodon':
    case 'Hachyderm':
    case 'Infosec Exchange':
    case 'mstdn.social':
    case 'Pixelfed':
      return {
        displayName: str(data.display_name, 80),
        bio: str(typeof data.note === 'string' ? data.note.replace(/<[^>]+>/g, ' ') : undefined),
        avatarUrl: str(data.avatar, 500),
        createdAt: iso(data.created_at),
        publicMetrics: {
          ...(typeof data.followers_count === 'number' ? { followers: data.followers_count } : {}),
          ...(typeof data.following_count === 'number' ? { following: data.following_count } : {}),
          ...(typeof data.statuses_count === 'number' ? { posts: data.statuses_count } : {}),
        },
      };
    case 'Chess.com':
      return {
        displayName: str(data.name, 80),
        avatarUrl: str(data.avatar, 500),
        createdAt: iso(data.joined),
        publicMetrics:
          typeof data.followers === 'number' ? { followers: data.followers } : undefined,
      };
    case 'Lichess': {
      const perfs = (data.perfs || {}) as Record<string, Record<string, unknown>>;
      const ratings = ['rapid', 'blitz', 'bullet', 'classical']
        .map((k) => perfs[k]?.rating)
        .filter((v): v is number => typeof v === 'number');
      return {
        displayName: str((data.profile as Record<string, unknown> | undefined)?.realName, 80),
        bio: str((data.profile as Record<string, unknown> | undefined)?.bio),
        createdAt: iso(data.createdAt),
        publicMetrics: ratings.length ? { rating: Math.max(...ratings) } : undefined,
      };
    }
    case 'Lemmy.world': {
      const person = ((data.person_view as Record<string, unknown> | undefined)?.person || {}) as Record<string, unknown>;
      const counts = ((data.person_view as Record<string, unknown> | undefined)?.counts || {}) as Record<string, unknown>;
      return {
        displayName: str(person.display_name, 80) || str(person.name, 60),
        bio: str(person.bio),
        avatarUrl: str(person.avatar, 500),
        createdAt: iso(person.published),
        publicMetrics:
          typeof counts.post_count === 'number' ? { posts: counts.post_count } : undefined,
      };
    }
    case 'Farcaster': {
      const user = ((data.result as Record<string, unknown> | undefined)?.user || {}) as Record<string, unknown>;
      const profile = (user.profile || {}) as Record<string, unknown>;
      const bioObj = (profile.bio || {}) as Record<string, unknown>;
      const pfp = (user.pfp || {}) as Record<string, unknown>;
      return {
        displayName: str(user.displayName, 80),
        bio: str(bioObj.text),
        avatarUrl: str(pfp.url, 500),
        outboundLinks: typeof profile.url === 'string' && /^https?:\/\//i.test(profile.url) ? [profile.url] : undefined,
        publicMetrics: {
          ...(typeof user.followerCount === 'number' ? { followers: user.followerCount } : {}),
          ...(typeof user.followingCount === 'number' ? { following: user.followingCount } : {}),
        },
      };
    }
    case 'Duolingo': {
      const user = Array.isArray(data.users) ? (data.users[0] as Record<string, unknown>) : undefined;
      if (!user) return {};
      return {
        displayName: str(user.name, 80),
        avatarUrl: typeof user.picture === 'string' ? `https:${user.picture}/xxlarge` : undefined,
        publicMetrics:
          typeof user.totalXp === 'number' ? { totalXp: user.totalXp } : undefined,
      };
    }
    case 'Audius': {
      const user = (data.data || {}) as Record<string, unknown>;
      const pic = (user.profile_picture || {}) as Record<string, unknown>;
      return {
        displayName: str(user.name, 80),
        bio: str(user.bio),
        avatarUrl: str(pic['150x150'] || pic['480x480'], 500),
        publicMetrics:
          typeof user.follower_count === 'number' ? { followers: user.follower_count } : undefined,
      };
    }
    case 'Kick': {
      const user = (data.user || {}) as Record<string, unknown>;
      return {
        displayName: str(user.username, 60),
        bio: str(user.bio),
        avatarUrl: str(user.profile_pic, 500),
        publicMetrics:
          typeof data.followers_count === 'number' ? { followers: data.followers_count } : undefined,
      };
    }
    case 'crates.io': {
      const user = (data.user || {}) as Record<string, unknown>;
      return { displayName: str(user.name, 80) || str(user.login, 60), avatarUrl: str(user.avatar, 500) };
    }
    case 'RubyGems':
      return { displayName: str(data.handle, 60) };
    case 'Hex.pm':
      return { displayName: str(data.full_name, 80) || str(data.username, 60) };
    case 'Codeforces': {
      const user = Array.isArray(data.result) ? (data.result[0] as Record<string, unknown>) : undefined;
      if (!user) return {};
      return {
        displayName: str([user.firstName, user.lastName].filter(Boolean).join(' '), 80),
        avatarUrl: str(user.avatar, 500),
        createdAt: iso(user.registrationTimeSeconds),
        publicMetrics:
          typeof user.rating === 'number' ? { rating: user.rating } : undefined,
      };
    }
    case 'Hugging Face':
      return {
        displayName: str(data.fullname, 80),
        bio: str(data.details),
        avatarUrl: str(data.avatarUrl, 500),
        createdAt: iso(data.createdAt),
      };
    case 'Docker Hub':
      return { displayName: str(data.full_name, 80), createdAt: iso(data.date_joined) };
    case 'Mixcloud':
      return { displayName: str(data.name, 80), bio: str(data.biog), createdAt: iso(data.created_time) };
    case 'Codewars':
      return {
        displayName: str(data.name, 80),
        createdAt: iso(data.memberSince),
        publicMetrics:
          typeof data.honor === 'number' ? { honor: data.honor } : undefined,
      };
    case 'Keybase': {
      const them = Array.isArray(data.them) ? (data.them[0] as Record<string, unknown> | undefined) : undefined;
      const basics = them?.basics as Record<string, unknown> | undefined;
      const profile = them?.profile as Record<string, unknown> | undefined;
      if (!basics) return {};
      return {
        displayName: str(profile?.full_name, 80) || str(basics.username, 60),
        bio: str(profile?.bio),
        createdAt: iso(basics.ctime),
      };
    }
    case 'Speedrun.com': {
      const user = data.data as Record<string, unknown> | undefined;
      const names = user?.names as Record<string, unknown> | undefined;
      if (!user) return {};
      return {
        displayName: str(names?.international, 80),
        createdAt: iso(user.signup),
      };
    }
    case 'Wikipedia': {
      const users = (data.query as Record<string, unknown> | undefined)?.users;
      const user = Array.isArray(users) ? (users[0] as Record<string, unknown> | undefined) : undefined;
      if (!user || user.missing !== undefined) return {};
      return {
        displayName: str(user.name, 80),
        createdAt: iso(user.registration),
      };
    }
    default:
      return {};
  }
}

/**
 * Sweep the bundled site dataset for one handle.
 *
 * Quality-pass orchestration: core sites run first at moderate
 * concurrency, extended sites second at lower concurrency, then timed-out
 * core sites get one slower retry if budget remains. The previous
 * 24-wide all-at-once sweep saturated constrained egress and produced
 * 85%+ timeouts, starving Wikidata/search/extended APIs in the process.
 */
export async function sweepUsernameSites(
  handle: string,
  options: CoverageOptions = {}
): Promise<UsernamePivotHit[]> {
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const baseConcurrency = Math.max(1, Math.min(16, options.concurrency || DEFAULT_CONCURRENCY));
  const checkedAt = (options.now || new Date()).toISOString();
  const selected = options.onlySites
    ? USERNAME_SITES.filter((s) => options.onlySites!.includes(s.name))
    : options.tier === 'core'
      ? USERNAME_SITES.filter((s) => s.tier !== 'extended')
      : USERNAME_SITES;
  // Core first regardless of dataset order.
  const sites = [...selected].sort(
    (a, b) => Number(a.tier === 'extended') - Number(b.tier === 'extended')
  );
  const results = new Map<string, UsernamePivotHit>();
  const startedAt = Date.now();
  const budgetMs = options.maxElapsedMs && options.maxElapsedMs > 0 ? options.maxElapsedMs : 16000;
  const remaining = () => budgetMs - (Date.now() - startedAt);

  const runPhase = async (phaseSites: UsernameSite[], concurrency: number) => {
    let next = 0;
    const workers = Array.from(
      { length: Math.max(1, Math.min(concurrency, phaseSites.length || 1)) },
      async () => {
        for (;;) {
          const idx = next++;
          if (idx >= phaseSites.length) return;
          const site = phaseSites[idx];
          if (remaining() <= 0) {
            results.set(site.name, {
              platform: site.name, handle,
              url: fillTemplate(site.profileUrl, handle),
              status: 'timeout', category: site.category, checkedAt,
            });
            continue;
          }
          results.set(site.name, await checkOneSite(site, handle, { ...options, timeoutMs }, checkedAt));
        }
      }
    );
    await Promise.all(workers);
  };

  const core = sites.filter((s) => s.tier !== 'extended');
  const extended = sites.filter((s) => s.tier === 'extended');
  await runPhase(core, baseConcurrency);
  // One retry for core timeouts at low concurrency: these are the
  // high-value identity sites, and transient egress saturation is the
  // usual cause. Only if meaningful budget remains.
  const coreTimeouts = core.filter((s) => results.get(s.name)?.status === 'timeout');
  if (coreTimeouts.length > 0 && remaining() > 2500) {
    await runPhase(coreTimeouts.slice(0, 40), 4);
  }
  if (extended.length > 0) {
    await runPhase(extended, Math.max(4, Math.floor(baseConcurrency * 0.7)));
  }
  return sites.map((s) => results.get(s.name)!).filter(Boolean);
}

/** Probable handles for a name-only seed, most-likely first. */
export function deriveHandlesFromName(fullName: string): string[] {
  const parts = (fullName || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((p) => p.length >= 2);
  if (parts.length < 2) return parts.length === 1 && parts[0].length >= 3 ? [parts[0]] : [];
  const first = parts[0];
  const last = parts[parts.length - 1];
  const candidates = [
    `${first}${last}`,
    `${first}.${last}`,
    `${first}_${last}`,
    `${first[0]}${last}`,
    `${first}${last[0]}`,
  ];
  return Array.from(new Set(candidates)).filter((h) => h.length >= 3 && h.length <= 39);
}

/**
 * A derived-handle hit only counts as identity evidence when the profile
 * itself names the person. Presence of *someone* with that handle is not
 * evidence it's *this* person.
 */
export function isCorroboratedForName(hit: UsernamePivotHit, fullName: string): boolean {
  if (hit.status !== 'found') return false;
  const tokens = (fullName || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);
  if (tokens.length === 0) return false;
  const haystack = `${hit.displayName || ''} ${hit.bio || ''}`.toLowerCase();
  if (!haystack.trim()) return false;
  return tokens.every((t) => haystack.includes(t));
}

export interface NameSourceHit {
  title: string;
  url: string;
  snippet: string;
  domain: string;
  engine: string;
  publishedDate?: string;
  /** 0-100; ordering/cap survival so niche sources don't drown core ones. */
  importance?: number;
  /** academic | business | creative | news | government | identity | archive */
  category?: string;
}

/**
 * Shared guarded fetch for fixed-host public APIs (extendedSources.ts).
 * Callers build URLs only from fixed hosts + encoded user input; this
 * helper adds timeout, identifying UA, and a capped body read.
 */
export async function fetchPublicText(
  url: string,
  opts: CoverageOptions,
  timeoutMs: number,
  init: { method?: string; body?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; text: string } | null> {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const resp = await fetchImpl(url, {
      method: init.method || 'GET',
      body: init.body,
      headers: {
        'User-Agent': COVERAGE_USER_AGENT,
        Accept: 'application/json, text/xml;q=0.8, */*;q=0.5',
        ...(init.headers || {}),
      },
      signal: controller.signal,
    });
    return { status: resp.status, text: await readCapped(resp) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchPublicJson(
  url: string,
  opts: CoverageOptions,
  timeoutMs: number,
  init: { method?: string; body?: string; headers?: Record<string, string> } = {}
): Promise<unknown | null> {
  const result = await fetchPublicText(url, opts, timeoutMs, init);
  if (!result || result.status < 200 || result.status >= 300) return null;
  try {
    return JSON.parse(result.text) as unknown;
  } catch {
    return null;
  }
}

async function fetchJson(
  url: string,
  opts: CoverageOptions,
  timeoutMs: number
): Promise<unknown | null> {
  return fetchPublicJson(url, opts, timeoutMs);
}

/**
 * Name-based public APIs that need no key: Wikidata, Wikipedia, OpenAlex,
 * Semantic Scholar, ORCID public search, Internet Archive. These are the
 * sources that make a name-only seed produce more than generic web hits —
 * and several carry real dates for the timeline.
 */
const nameSourceCache = new Map<string, { hits: NameSourceHit[]; expiresAt: number }>();

export async function lookupNameSources(
  fullName: string,
  options: CoverageOptions = {}
): Promise<NameSourceHit[]> {
  const name = (fullName || '').trim();
  if (name.length < 3) return [];
  const cacheKey = name.toLowerCase();
  const nowMs = (options.now || new Date()).getTime();
  const cached = nameSourceCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs && !options.fetchImpl) return cached.hits;
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 4000;
  const q = encodeURIComponent(name);

  const wikidata = async (): Promise<NameSourceHit[]> => {
    const data = (await fetchJson(
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${q}&language=en&format=json&limit=3`,
      options, timeoutMs
    )) as { search?: Array<Record<string, unknown>> } | null;
    return (data?.search || [])
      .filter((e) => typeof e.id === 'string' && typeof e.label === 'string')
      .map((e) => ({
        title: `${e.label as string} — Wikidata`,
        url: `https://www.wikidata.org/wiki/${e.id as string}`,
        snippet: typeof e.description === 'string' ? e.description : 'Wikidata entity match.',
        domain: 'wikidata.org',
        engine: 'Wikidata API',
      }));
  };

  const wikipedia = async (): Promise<NameSourceHit[]> => {
    const data = (await fetchJson(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${q}&format=json&srlimit=3`,
      options, timeoutMs
    )) as { query?: { search?: Array<Record<string, unknown>> } } | null;
    return (data?.query?.search || [])
      .filter((e) => typeof e.title === 'string')
      .map((e) => ({
        title: `${e.title as string} — Wikipedia`,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent((e.title as string).replace(/ /g, '_'))}`,
        snippet:
          typeof e.snippet === 'string'
            ? e.snippet.replace(/<[^>]+>/g, '').slice(0, 280)
            : 'Wikipedia article match.',
        domain: 'en.wikipedia.org',
        engine: 'Wikipedia API',
        publishedDate: typeof e.timestamp === 'string' ? e.timestamp.slice(0, 10) : undefined,
      }));
  };

  const openAlex = async (): Promise<NameSourceHit[]> => {
    const data = (await fetchJson(
      `https://api.openalex.org/authors?search=${q}&per-page=3`,
      options, timeoutMs
    )) as { results?: Array<Record<string, unknown>> } | null;
    return (data?.results || [])
      .filter((a) => typeof a.display_name === 'string' && typeof a.id === 'string')
      .map((a) => {
        const inst = Array.isArray(a.last_known_institutions)
          ? (a.last_known_institutions[0] as Record<string, unknown> | undefined)
          : undefined;
        const works = typeof a.works_count === 'number' ? a.works_count : undefined;
        const cited = typeof a.cited_by_count === 'number' ? a.cited_by_count : undefined;
        return {
          title: `${a.display_name as string} — OpenAlex author`,
          url: a.id as string,
          snippet: [
            inst?.display_name ? `Institution: ${inst.display_name as string}.` : '',
            works !== undefined ? `${works} works.` : '',
            cited !== undefined ? `${cited} citations.` : '',
          ].filter(Boolean).join(' ') || 'OpenAlex author record.',
          domain: 'openalex.org',
          engine: 'OpenAlex API',
        };
      });
  };

  const semanticScholar = async (): Promise<NameSourceHit[]> => {
    const data = (await fetchJson(
      `https://api.semanticscholar.org/graph/v1/author/search?query=${q}&fields=name,affiliations,paperCount,citationCount,homepage&limit=3`,
      options, timeoutMs
    )) as { data?: Array<Record<string, unknown>> } | null;
    return (data?.data || [])
      .filter((a) => typeof a.name === 'string' && typeof a.authorId === 'string')
      .map((a) => ({
        title: `${a.name as string} — Semantic Scholar`,
        url: `https://www.semanticscholar.org/author/${a.authorId as string}`,
        snippet: [
          Array.isArray(a.affiliations) && a.affiliations[0]
            ? `Affiliation: ${String(a.affiliations[0])}.`
            : '',
          typeof a.paperCount === 'number' ? `${a.paperCount} papers.` : '',
          typeof a.citationCount === 'number' ? `${a.citationCount} citations.` : '',
        ].filter(Boolean).join(' ') || 'Semantic Scholar author record.',
        domain: 'semanticscholar.org',
        engine: 'Semantic Scholar API',
      }));
  };

  const orcid = async (): Promise<NameSourceHit[]> => {
    const data = (await fetchJson(
      `https://pub.orcid.org/v3.0/search/?q=${q}&rows=3`,
      options, timeoutMs
    )) as { result?: Array<Record<string, unknown>> } | null;
    return (data?.result || [])
      .map((r) => {
        const idObj = r['orcid-identifier'] as Record<string, unknown> | undefined;
        const path = typeof idObj?.path === 'string' ? idObj.path : undefined;
        return path
          ? {
              title: `${name} — ORCID ${path}`,
              url: `https://orcid.org/${path}`,
              snippet: 'ORCID public record match for this name.',
              domain: 'orcid.org',
              engine: 'ORCID API',
            }
          : null;
      })
      .filter((x): x is NameSourceHit => Boolean(x));
  };

  const archive = async (): Promise<NameSourceHit[]> => {
    const data = (await fetchJson(
      `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`creator:"${name}"`)}&fl[]=identifier,title,date&rows=3&output=json`,
      options, timeoutMs
    )) as { response?: { docs?: Array<Record<string, unknown>> } } | null;
    return (data?.response?.docs || [])
      .filter((d) => typeof d.identifier === 'string')
      .map((d) => ({
        title: `${typeof d.title === 'string' ? d.title : name} — Internet Archive`,
        url: `https://archive.org/details/${d.identifier as string}`,
        snippet: 'Internet Archive item with this creator name.',
        domain: 'archive.org',
        engine: 'Internet Archive API',
        publishedDate:
          typeof d.date === 'string' && /^\d{4}/.test(d.date) ? d.date.slice(0, 10) : undefined,
      }));
  };

  const settled = await Promise.allSettled([
    wikidata(), wikipedia(), openAlex(), semanticScholar(), orcid(), archive(),
  ]);
  const out: NameSourceHit[] = [];
  const seen = new Set<string>();
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue;
    for (const hit of item.value) {
      if (seen.has(hit.url)) continue;
      seen.add(hit.url);
      out.push(hit);
    }
  }
  if (out.length && !options.fetchImpl) {
    nameSourceCache.set(cacheKey, { hits: out, expiresAt: nowMs + 60 * 60 * 1000 });
  }
  return out;
}

/**
 * Certificate-transparency lookup for a domain (crt.sh): subdomains that
 * have ever had certs, plus the earliest cert date for the timeline.
 * Domain is validated by the caller (normalizeDomain) before this runs.
 */
export async function lookupCertificateTransparency(
  domain: string,
  options: CoverageOptions = {}
): Promise<{ subdomains: string[]; certificateCount: number; earliestCertificateDate?: string } | undefined> {
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? Math.max(options.timeoutMs, 6000) : 8000;
  const data = await fetchJson(
    `https://crt.sh/?q=${encodeURIComponent(`%.${domain}`)}&output=json`,
    options, timeoutMs
  );
  if (!Array.isArray(data)) return undefined;
  const subs = new Set<string>();
  let earliest: string | undefined;
  for (const row of data.slice(0, 2000)) {
    const r = row as Record<string, unknown>;
    const names = typeof r.name_value === 'string' ? r.name_value.split('\n') : [];
    for (const n of names) {
      const clean = n.trim().toLowerCase().replace(/^\*\./, '');
      if (clean.endsWith(`.${domain}`) && clean !== domain) subs.add(clean);
    }
    const belongsToDomain = names.some((n) => {
      const clean = n.trim().toLowerCase().replace(/^\*\./, '');
      return clean === domain || clean.endsWith(`.${domain}`);
    });
    const notBefore = typeof r.not_before === 'string' ? r.not_before.slice(0, 10) : undefined;
    if (belongsToDomain && notBefore && /^\d{4}-\d{2}-\d{2}$/.test(notBefore) && (!earliest || notBefore < earliest)) {
      earliest = notBefore;
    }
  }
  return {
    subdomains: Array.from(subs).sort().slice(0, 40),
    certificateCount: data.length,
    earliestCertificateDate: earliest,
  };
}
