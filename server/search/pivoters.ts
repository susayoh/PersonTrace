import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import type {
  DisambiguatedSource,
  DisambiguationResult,
  DomainPivotResult,
  EmailPivotResult,
  PivotBundle,
  PivotStatus,
  TimelineEvent,
  UsernamePivotHit,
} from '../../src/types/persontrace';
import {
  isCorroboratedForName,
  lookupCertificateTransparency,
  sweepUsernameSites,
} from './coverage';
import { finalizeTimelineEvents } from './timelineData';
import { enrichSportsProfiles } from './extendedSources';

const DEFAULT_FETCH_TIMEOUT_MS = 4500;
const DEFAULT_DNS_TIMEOUT_MS = 4000;
const DEFAULT_RDAP_TIMEOUT_MS = 7500;
const DEFAULT_WAYBACK_TIMEOUT_MS = 7500;
const POLITE_USER_AGENT = 'PersonTrace-OSINT-Research/1.0 (+https://github.com/susayoh/PersonTrace)';

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'guerrillamailblock.com',
  '10minutemail.com',
  'temp-mail.org',
  'tempmail.com',
  'throwawaymail.com',
  'yopmail.com',
  'trashmail.com',
  'sharklasers.com',
  'getnada.com',
  'maildrop.cc',
  'dispostable.com',
  'fakeinbox.com',
  'mohmal.com',
  'emailondeck.com',
  'mintemail.com',
  'tempmailo.com',
  'burnermail.io',
  'mailnesia.com',
  'spambog.com',
  'tempr.email',
  'nada.email',
]);

const MONTH_NAME_MAP: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

export interface DnsResolverLike {
  resolveMx(hostname: string): Promise<Array<{ exchange: string; priority: number }>>;
  resolve4(hostname: string): Promise<string[]>;
  resolveNs(hostname: string): Promise<string[]>;
  resolveTxt(hostname: string): Promise<string[][]>;
}

export interface PivotRequestOptions {
  fetchImpl?: typeof fetch;
  dnsImpl?: Partial<DnsResolverLike>;
  timeoutMs?: number;
  now?: Date;
  /** Set false to skip the bundled ~70-site username sweep (rich probes only). */
  includeSiteSweep?: boolean;
  /** Seed name, used to mark derived-handle hits corroborated or not. */
  seedName?: string;
  derivedFromName?: boolean;
  /** 'core' sweep for FAST mode; 'all' (default) adds the extended tier. */
  sweepTier?: 'core' | 'all';
  /** Overall username-sweep budget in ms (see coverage maxElapsedMs). */
  sweepBudgetMs?: number;
}

const DEFAULT_DNS_IMPL: DnsResolverLike = {
  resolveMx: (h) => dns.resolveMx(h),
  resolve4: (h) => dns.resolve4(h),
  resolveNs: (h) => dns.resolveNs(h),
  resolveTxt: (h) => dns.resolveTxt(h),
};

function isSafeHttpUrl(urlStr: unknown): urlStr is string {
  if (typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeHandle(rawHandle: string): string | null {
  if (typeof rawHandle !== 'string') return null;
  const stripped = rawHandle.trim().replace(/^@+/, '').trim();
  if (!stripped || stripped.length > 39) return null;
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,37}[a-zA-Z0-9])?$/.test(stripped)) {
    return null;
  }
  return stripped;
}

export function normalizeDomain(rawDomain: string): string | null {
  if (typeof rawDomain !== 'string') return null;
  let cleaned = rawDomain.trim().toLowerCase();
  if (!cleaned) return null;

  // Strip protocol, credentials, path, query, fragment, and trailing slashes/dots
  cleaned = cleaned.replace(/^https?:\/\//i, '');
  cleaned = cleaned.split(/[/?#]/)[0] || '';
  cleaned = cleaned.replace(/^.*@/, '');
  cleaned = cleaned.replace(/:\d+$/, '');
  cleaned = cleaned.replace(/^www\./, '');
  cleaned = cleaned.replace(/\.+$/, '');

  if (!cleaned || cleaned.length > 253) return null;
  // Block loopback, local-only hostnames, and IPv4 literals
  if (
    cleaned === 'localhost' ||
    cleaned.endsWith('.localhost') ||
    cleaned.endsWith('.local') ||
    cleaned.endsWith('.internal') ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(cleaned)
  ) {
    return null;
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function isValidEmailAddress(rawEmail: string): { email: string; domain: string } | null {
  if (typeof rawEmail !== 'string') return null;
  const email = rawEmail.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  const match = email.match(/^([a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64})@([a-z0-9.-]+)$/i);
  if (!match) return null;
  const domain = normalizeDomain(match[2]);
  if (!domain) return null;
  return { email: `${match[1]}@${domain}`, domain };
}

export function isDisposableEmailDomain(domain: string): boolean {
  const norm = domain.trim().toLowerCase();
  if (DISPOSABLE_EMAIL_DOMAINS.has(norm)) return true;
  for (const d of DISPOSABLE_EMAIL_DOMAINS) {
    if (norm.endsWith(`.${d}`)) return true;
  }
  return false;
}

export function inferEmailProviderHint(mxRecords: string[]): string | undefined {
  if (!Array.isArray(mxRecords) || mxRecords.length === 0) return undefined;
  const joined = mxRecords.join(' ').toLowerCase();
  if (joined.includes('google.com') || joined.includes('googlemail.com') || joined.includes('aspmx.l.google')) {
    return 'Google Workspace';
  }
  if (
    joined.includes('outlook.com') ||
    joined.includes('protection.outlook') ||
    joined.includes('microsoft') ||
    joined.includes('hotmail')
  ) {
    return 'Microsoft 365';
  }
  if (joined.includes('protonmail.ch') || joined.includes('proton.me') || joined.includes('pm.me')) {
    return 'Proton';
  }
  if (joined.includes('messagingengine.com') || joined.includes('fastmail')) {
    return 'Fastmail';
  }
  if (joined.includes('zoho.com') || joined.includes('zohomail')) {
    return 'Zoho';
  }
  if (joined.includes('icloud.com') || joined.includes('me.com')) {
    return 'iCloud';
  }
  if (joined.includes('yahoodns.net') || joined.includes('yahoo.com')) {
    return 'Yahoo';
  }
  if (joined.includes('pobox.com') || joined.includes('mimecast') || joined.includes('barracuda')) {
    return 'Managed Gateway';
  }
  return 'Custom';
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label = 'operation'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`TIMEOUT:${label}`));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  retries = 1
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const resp = await fetchWithTimeout(url, init, timeoutMs, fetchImpl);
      if (
        attempt < retries &&
        (resp.status === 429 || resp.status === 502 || resp.status === 503 || resp.status === 504)
      ) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      return resp;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Request failed after retry');
}

function classifyFetchError(err: unknown): PivotStatus {
  if (!err || typeof err !== 'object') return 'error';
  const name = 'name' in err ? String((err as { name?: unknown }).name || '') : '';
  const msg = 'message' in err ? String((err as { message?: unknown }).message || '') : '';
  if (name === 'AbortError' || /abort|timeout|timed out/i.test(msg)) {
    return 'timeout';
  }
  return 'error';
}

function toIsoDateOrUndefined(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Unix seconds vs ms
    const ms = value < 10_000_000_000 ? value * 1000 : value;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value.trim());
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return undefined;
}

function cleanText(value: unknown, maxLen = 280): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

/**
 * Concurrently probes public, unauthenticated developer and community endpoints
 * for a username handle without requiring any API keys.
 */
export async function pivotUsername(
  rawHandle: string,
  options: PivotRequestOptions = {}
): Promise<UsernamePivotHit[]> {
  const handle = sanitizeHandle(rawHandle);
  if (!handle) return [];

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_FETCH_TIMEOUT_MS;
  const checkedAt = (options.now || new Date()).toISOString();
  const encoded = encodeURIComponent(handle);

  const probeGitHub = async (): Promise<UsernamePivotHit> => {
    const profileUrl = `https://github.com/${encoded}`;
    try {
      const resp = await fetchWithTimeout(
        `https://api.github.com/users/${encoded}`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': POLITE_USER_AGENT,
          },
        },
        timeoutMs,
        fetchImpl
      );
      if (resp.status === 404) {
        return { platform: 'GitHub', handle, url: profileUrl, status: 'not_found', checkedAt };
      }
      if (!resp.ok) {
        return { platform: 'GitHub', handle, url: profileUrl, status: 'error', checkedAt };
      }
      const data = (await resp.json()) as Record<string, unknown>;
      const publicMetrics: Record<string, number | string> = {};
      if (typeof data.public_repos === 'number') publicMetrics.repos = data.public_repos;
      if (typeof data.followers === 'number') publicMetrics.followers = data.followers;
      if (typeof data.following === 'number') publicMetrics.following = data.following;
      return {
        platform: 'GitHub',
        handle,
        url: isSafeHttpUrl(data.html_url) ? data.html_url : profileUrl,
        status: 'found',
        displayName: cleanText(data.name, 80) || cleanText(data.login, 60),
        bio: cleanText(data.bio, 240),
        avatarUrl: isSafeHttpUrl(data.avatar_url) ? data.avatar_url : undefined,
        createdAt: toIsoDateOrUndefined(data.created_at),
        publicMetrics: Object.keys(publicMetrics).length > 0 ? publicMetrics : undefined,
        outboundLinks: isSafeHttpUrl(data.blog) ? [data.blog] : undefined,
        checkedAt,
      };
    } catch (err) {
      return {
        platform: 'GitHub',
        handle,
        url: profileUrl,
        status: classifyFetchError(err),
        checkedAt,
      };
    }
  };

  const probeReddit = async (): Promise<UsernamePivotHit> => {
    const profileUrl = `https://www.reddit.com/user/${encoded}`;
    try {
      const resp = await fetchWithTimeout(
        `https://www.reddit.com/user/${encoded}/about.json`,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': POLITE_USER_AGENT,
          },
        },
        timeoutMs,
        fetchImpl
      );
      if (resp.status === 404) {
        return { platform: 'Reddit', handle, url: profileUrl, status: 'not_found', checkedAt };
      }
      if (!resp.ok) {
        return { platform: 'Reddit', handle, url: profileUrl, status: 'error', checkedAt };
      }
      const json = (await resp.json()) as { data?: Record<string, unknown> };
      const data = json?.data;
      if (!data || data.is_suspended === true) {
        return { platform: 'Reddit', handle, url: profileUrl, status: 'not_found', checkedAt };
      }
      const sub = (data.subreddit && typeof data.subreddit === 'object'
        ? data.subreddit
        : {}) as Record<string, unknown>;
      const rawIcon = typeof data.icon_img === 'string' ? data.icon_img.split('?')[0] : undefined;
      const publicMetrics: Record<string, number | string> = {};
      if (typeof data.total_karma === 'number') publicMetrics.karma = data.total_karma;
      if (typeof data.link_karma === 'number') publicMetrics.linkKarma = data.link_karma;
      if (typeof data.comment_karma === 'number') publicMetrics.commentKarma = data.comment_karma;
      return {
        platform: 'Reddit',
        handle,
        url: profileUrl,
        status: 'found',
        displayName: cleanText(sub.title, 80) || cleanText(data.name, 60),
        bio: cleanText(sub.public_description, 240),
        avatarUrl: isSafeHttpUrl(rawIcon) ? rawIcon : undefined,
        createdAt: toIsoDateOrUndefined(data.created_utc),
        publicMetrics: Object.keys(publicMetrics).length > 0 ? publicMetrics : undefined,
        checkedAt,
      };
    } catch (err) {
      return {
        platform: 'Reddit',
        handle,
        url: profileUrl,
        status: classifyFetchError(err),
        checkedAt,
      };
    }
  };

  const probeHackerNews = async (): Promise<UsernamePivotHit> => {
    const profileUrl = `https://news.ycombinator.com/user?id=${encoded}`;
    try {
      const resp = await fetchWithTimeout(
        `https://hacker-news.firebaseio.com/v0/user/${encoded}.json`,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': POLITE_USER_AGENT,
          },
        },
        timeoutMs,
        fetchImpl
      );
      if (resp.status === 404) {
        return { platform: 'HackerNews', handle, url: profileUrl, status: 'not_found', checkedAt };
      }
      if (!resp.ok) {
        return { platform: 'HackerNews', handle, url: profileUrl, status: 'error', checkedAt };
      }
      const data = (await resp.json()) as Record<string, unknown> | null;
      if (!data || typeof data.id !== 'string') {
        return { platform: 'HackerNews', handle, url: profileUrl, status: 'not_found', checkedAt };
      }
      const publicMetrics: Record<string, number | string> = {};
      if (typeof data.karma === 'number') publicMetrics.karma = data.karma;
      if (Array.isArray(data.submitted)) publicMetrics.submissions = data.submitted.length;
      const strippedAbout =
        typeof data.about === 'string'
          ? cleanText(data.about.replace(/<[^>]+>/g, ' '), 240)
          : undefined;
      return {
        platform: 'HackerNews',
        handle,
        url: profileUrl,
        status: 'found',
        displayName: cleanText(data.id, 60),
        bio: strippedAbout,
        createdAt: toIsoDateOrUndefined(data.created),
        publicMetrics: Object.keys(publicMetrics).length > 0 ? publicMetrics : undefined,
        checkedAt,
      };
    } catch (err) {
      return {
        platform: 'HackerNews',
        handle,
        url: profileUrl,
        status: classifyFetchError(err),
        checkedAt,
      };
    }
  };

  const probeDevTo = async (): Promise<UsernamePivotHit> => {
    const profileUrl = `https://dev.to/${encoded}`;
    try {
      const resp = await fetchWithTimeout(
        `https://dev.to/api/users/by_username?url=${encoded}`,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': POLITE_USER_AGENT,
          },
        },
        timeoutMs,
        fetchImpl
      );
      if (resp.status === 404) {
        return { platform: 'DevTo', handle, url: profileUrl, status: 'not_found', checkedAt };
      }
      if (!resp.ok) {
        return { platform: 'DevTo', handle, url: profileUrl, status: 'error', checkedAt };
      }
      const data = (await resp.json()) as Record<string, unknown>;
      if (!data || typeof data.username !== 'string') {
        return { platform: 'DevTo', handle, url: profileUrl, status: 'not_found', checkedAt };
      }
      const publicMetrics: Record<string, number | string> = {};
      if (typeof data.location === 'string' && data.location.trim()) {
        publicMetrics.location = data.location.trim();
      }
      return {
        platform: 'DevTo',
        handle,
        url: `https://dev.to/${encodeURIComponent(data.username)}`,
        status: 'found',
        displayName: cleanText(data.name, 80) || cleanText(data.username, 60),
        bio: cleanText(data.summary, 240),
        avatarUrl: isSafeHttpUrl(data.profile_image) ? data.profile_image : undefined,
        createdAt: toIsoDateOrUndefined(data.joined_at),
        outboundLinks: [
          ...(isSafeHttpUrl(data.website_url) ? [data.website_url] : []),
          ...(typeof data.github_username === 'string' && /^[a-z0-9-]{1,39}$/i.test(data.github_username)
            ? [`https://github.com/${data.github_username}`]
            : []),
        ],
        publicMetrics: Object.keys(publicMetrics).length > 0 ? publicMetrics : undefined,
        checkedAt,
      };
    } catch (err) {
      return {
        platform: 'DevTo',
        handle,
        url: profileUrl,
        status: classifyFetchError(err),
        checkedAt,
      };
    }
  };

  const probeGitLab = async (): Promise<UsernamePivotHit> => {
    const profileUrl = `https://gitlab.com/${encoded}`;
    try {
      const resp = await fetchWithTimeout(
        `https://gitlab.com/api/v4/users?username=${encoded}`,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': POLITE_USER_AGENT,
          },
        },
        timeoutMs,
        fetchImpl
      );
      if (resp.status === 404) {
        return { platform: 'GitLab', handle, url: profileUrl, status: 'not_found', checkedAt };
      }
      if (!resp.ok) {
        return { platform: 'GitLab', handle, url: profileUrl, status: 'error', checkedAt };
      }
      const list = (await resp.json()) as Array<Record<string, unknown>>;
      const user = Array.isArray(list) ? list[0] : undefined;
      if (!user || typeof user.username !== 'string') {
        return { platform: 'GitLab', handle, url: profileUrl, status: 'not_found', checkedAt };
      }
      return {
        platform: 'GitLab',
        handle,
        url: isSafeHttpUrl(user.web_url) ? user.web_url : profileUrl,
        status: 'found',
        displayName: cleanText(user.name, 80) || cleanText(user.username, 60),
        bio: cleanText(user.bio, 240),
        avatarUrl: isSafeHttpUrl(user.avatar_url) ? user.avatar_url : undefined,
        createdAt: toIsoDateOrUndefined(user.created_at),
        outboundLinks: isSafeHttpUrl(user.website_url) ? [user.website_url] : undefined,
        checkedAt,
      };
    } catch (err) {
      return {
        platform: 'GitLab',
        handle,
        url: profileUrl,
        status: classifyFetchError(err),
        checkedAt,
      };
    }
  };

  const sweepTask =
    options.includeSiteSweep === false
      ? Promise.resolve([] as UsernamePivotHit[])
      : sweepUsernameSites(handle, {
          fetchImpl,
          timeoutMs: Math.min(timeoutMs, 3500),
          now: options.now,
          tier: options.sweepTier || 'all',
          maxElapsedMs: options.sweepBudgetMs,
        })
          .then((hits) =>
            // Sports/games stats enrichment (Chess.com ratings, Steam
            // member-since, LeetCode real name, HackerRank profile).
            // Runs before corroboration annotation so enriched display
            // names can corroborate derived handles. AUTO/DEEP only.
            options.sweepTier === 'core'
              ? hits
              : enrichSportsProfiles(hits, { fetchImpl, now: options.now }).catch(() => hits)
          )
          .catch(() => [] as UsernamePivotHit[]);

  const settled = await Promise.allSettled([
    probeGitHub(),
    probeReddit(),
    probeHackerNews(),
    probeDevTo(),
    probeGitLab(),
    sweepTask,
  ]);

  const fallbackPlatforms = [
    { platform: 'GitHub', url: `https://github.com/${encoded}` },
    { platform: 'Reddit', url: `https://www.reddit.com/user/${encoded}` },
    { platform: 'HackerNews', url: `https://news.ycombinator.com/user?id=${encoded}` },
    { platform: 'DevTo', url: `https://dev.to/${encoded}` },
    { platform: 'GitLab', url: `https://gitlab.com/${encoded}` },
  ];

  const richHits = settled.slice(0, 5).map((item, idx) =>
    item.status === 'fulfilled'
      ? (item.value as UsernamePivotHit)
      : {
          platform: fallbackPlatforms[idx].platform,
          handle,
          url: fallbackPlatforms[idx].url,
          status: 'error' as const,
          checkedAt,
        }
  );
  const sweepHits =
    settled[5].status === 'fulfilled' ? (settled[5].value as UsernamePivotHit[]) : [];

  const annotate = (hit: UsernamePivotHit): UsernamePivotHit => ({
    ...hit,
    derivedFromName: options.derivedFromName || undefined,
    corroborated:
      options.derivedFromName && options.seedName
        ? isCorroboratedForName(hit, options.seedName)
        : undefined,
  });

  const statusRank: Record<string, number> = {
    found: 0,
    unknown: 1,
    timeout: 2,
    error: 3,
    not_found: 4,
  };
  return [...richHits, ...sweepHits]
    .map(annotate)
    .sort(
      (a, b) =>
        (statusRank[a.status] ?? 5) - (statusRank[b.status] ?? 5) ||
        Number(b.corroborated === true) - Number(a.corroborated === true) ||
        Number(Boolean(b.displayName || b.bio)) - Number(Boolean(a.displayName || a.bio)) ||
        a.platform.localeCompare(b.platform)
    );
}

/**
 * Checks Gravatar presence (via SHA-256 hash HEAD lookup), resolves domain MX records,
 * infers mail provider hint, and flags likely disposable domains.
 */
export async function pivotEmail(
  rawEmail: string,
  options: PivotRequestOptions = {}
): Promise<EmailPivotResult> {
  const parsed = isValidEmailAddress(rawEmail);
  if (!parsed) {
    throw new Error('Invalid email address format.');
  }
  const { email, domain } = parsed;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const dnsImpl = { ...DEFAULT_DNS_IMPL, ...(options.dnsImpl || {}) };
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_DNS_TIMEOUT_MS;

  const sha256Hash = crypto.createHash('sha256').update(email).digest('hex');
  const gravatarLookupUrl = `https://gravatar.com/avatar/${sha256Hash}?d=404`;

  const gravatarTask = fetchWithTimeout(
    gravatarLookupUrl,
    {
      method: 'HEAD',
      headers: { 'User-Agent': POLITE_USER_AGENT },
    },
    timeoutMs,
    fetchImpl
  )
    .then((resp) => resp.status === 200)
    .catch(() => false);

  const mxTask = withTimeout(dnsImpl.resolveMx(domain), timeoutMs, 'mx')
    .then((records) =>
      records
        .sort((a, b) => a.priority - b.priority)
        .map((r) => r.exchange.toLowerCase())
        .filter(Boolean)
        .slice(0, 12)
    )
    .catch(() => [] as string[]);

  const pgpTask = lookupOpenPgpKeyByEmail(email, timeoutMs, fetchImpl).catch(
    (): { pgpKeyFound: boolean; pgpFingerprint?: string; pgpKeyserverUrl?: string } => ({
      pgpKeyFound: false,
    })
  );

  const [gravatarFound, mxRecords, pgp] = await Promise.all([gravatarTask, mxTask, pgpTask]);
  const disposableLikely = isDisposableEmailDomain(domain);
  const providerHint = inferEmailProviderHint(mxRecords);

  return {
    email,
    domain,
    gravatarFound,
    gravatarUrl: gravatarFound ? `https://gravatar.com/${sha256Hash}` : undefined,
    mxRecords,
    disposableLikely,
    providerHint,
    pgpKeyFound: pgp.pgpKeyFound,
    pgpFingerprint: pgp.pgpFingerprint,
    pgpKeyserverUrl: pgp.pgpKeyserverUrl,
  };
}

function parseWaybackTimestampToIso(ts?: string | null): string | undefined {
  if (!ts || !/^\d{8}/.test(ts)) return undefined;
  const y = ts.slice(0, 4);
  const m = ts.slice(4, 6);
  const d = ts.slice(6, 8);
  const yearNum = Number(y);
  const monthNum = Number(m);
  const dayNum = Number(d);
  if (yearNum < 1995 || monthNum < 1 || monthNum > 12 || dayNum < 1 || dayNum > 31) {
    return undefined;
  }
  return `${y}-${m}-${d}`;
}

async function lookupOpenPgpKeyByEmail(
  email: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<{ pgpKeyFound: boolean; pgpFingerprint?: string; pgpKeyserverUrl?: string }> {
  const encodedEmail = encodeURIComponent(email);
  const keysOpenPgpUrl = `https://keys.openpgp.org/vks/v1/by-email/${encodedEmail}`;
  const hkpUrl = `https://keyserver.ubuntu.com/pks/lookup?op=index&options=mr&search=${encodedEmail}`;

  try {
    const resp = await fetchWithTimeout(
      hkpUrl,
      {
        headers: {
          Accept: 'text/plain',
          'User-Agent': POLITE_USER_AGENT,
        },
      },
      timeoutMs,
      fetchImpl
    );
    if (resp.ok) {
      const body = await resp.text();
      const pubLine = body
        .split(/\r?\n/)
        .find((line) => line.startsWith('pub:'));
      if (pubLine) {
        const parts = pubLine.split(':');
        const fingerprint = (parts[1] || '').trim().toUpperCase() || undefined;
        return {
          pgpKeyFound: true,
          pgpFingerprint: fingerprint,
          pgpKeyserverUrl: `https://keyserver.ubuntu.com/pks/lookup?search=${encodedEmail}&fingerprint=on&op=index`,
        };
      }
    }
  } catch {
    // Fall through to keys.openpgp.org HEAD check
  }

  try {
    const resp = await fetchWithTimeout(
      keysOpenPgpUrl,
      {
        method: 'HEAD',
        headers: { 'User-Agent': POLITE_USER_AGENT },
      },
      timeoutMs,
      fetchImpl
    );
    if (resp.status === 200) {
      return {
        pgpKeyFound: true,
        pgpKeyserverUrl: `https://keys.openpgp.org/search?q=${encodedEmail}`,
      };
    }
  } catch {
    // ignore
  }

  return { pgpKeyFound: false };
}

async function lookupWaybackArchiveForDomain(
  domain: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  checkedAt: string
) {
  const encoded = encodeURIComponent(domain);
  const cdxUrl = `https://web.archive.org/cdx/search/cdx?url=${encoded}&output=json&limit=1&fl=timestamp&sort=asc`;
  const availUrl = `https://archive.org/wayback/available?url=${encoded}`;

  const earliestTask = fetchWithRetry(
    cdxUrl,
    { headers: { Accept: 'application/json', 'User-Agent': POLITE_USER_AGENT } },
    Math.max(timeoutMs, DEFAULT_WAYBACK_TIMEOUT_MS),
    fetchImpl,
    1
  )
    .then(async (resp) => {
      if (!resp.ok) return undefined;
      const rows = (await resp.json()) as unknown;
      if (Array.isArray(rows) && Array.isArray(rows[1]) && typeof rows[1][0] === 'string') {
        return parseWaybackTimestampToIso(rows[1][0]);
      }
      return undefined;
    })
    .catch(() => undefined);

  const latestTask = fetchWithRetry(
    availUrl,
    { headers: { Accept: 'application/json', 'User-Agent': POLITE_USER_AGENT } },
    Math.max(timeoutMs, DEFAULT_WAYBACK_TIMEOUT_MS),
    fetchImpl,
    1
  )
    .then(async (resp) => {
      if (!resp.ok) return {};
      const data = (await resp.json()) as {
        archived_snapshots?: {
          closest?: { timestamp?: string; url?: string; available?: boolean };
        };
      };
      const closest = data?.archived_snapshots?.closest;
      if (!closest?.available) return {};
      return {
        latestArchiveDate: parseWaybackTimestampToIso(closest.timestamp),
        snapshotUrl: isSafeHttpUrl(closest.url) ? closest.url : undefined,
      };
    })
    .catch(() => ({} as { latestArchiveDate?: string; snapshotUrl?: string }));

  const [earliestArchiveDate, latest] = await Promise.all([earliestTask, latestTask]);
  if (!earliestArchiveDate && !latest.latestArchiveDate && !latest.snapshotUrl) {
    return undefined;
  }
  return {
    earliestArchiveDate,
    latestArchiveDate: latest.latestArchiveDate,
    snapshotUrl: latest.snapshotUrl || `https://web.archive.org/web/*/${domain}`,
    checkedAt,
  };
}

/**
 * Resolves DNS records (A, MX, NS, TXT) and queries public RDAP registration metadata
 * for a normalized domain name.
 */
export async function pivotDomain(
  rawDomain: string,
  options: PivotRequestOptions = {}
): Promise<DomainPivotResult> {
  const domain = normalizeDomain(rawDomain);
  if (!domain) {
    throw new Error('Invalid or unsupported domain name.');
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const dnsImpl = { ...DEFAULT_DNS_IMPL, ...(options.dnsImpl || {}) };
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_RDAP_TIMEOUT_MS;
  const checkedAt = (options.now || new Date()).toISOString();

  const ipsTask = withTimeout(dnsImpl.resolve4(domain), timeoutMs, 'resolve4')
    .then((ips) => Array.from(new Set(ips)).slice(0, 12))
    .catch(() => [] as string[]);

  const mxTask = withTimeout(dnsImpl.resolveMx(domain), timeoutMs, 'resolveMx')
    .then((records) =>
      records
        .sort((a, b) => a.priority - b.priority)
        .map((r) => r.exchange.toLowerCase())
        .filter(Boolean)
        .slice(0, 12)
    )
    .catch(() => [] as string[]);

  const nsTask = withTimeout(dnsImpl.resolveNs(domain), timeoutMs, 'resolveNs')
    .then((ns) => Array.from(new Set(ns.map((n) => n.toLowerCase()))).slice(0, 12))
    .catch(() => [] as string[]);

  const txtTask = withTimeout(dnsImpl.resolveTxt(domain), timeoutMs, 'resolveTxt')
    .then((chunks) =>
      chunks
        .map((parts) => parts.join('').trim())
        .filter(Boolean)
        .slice(0, 12)
    )
    .catch(() => [] as string[]);

  const rdapTask = (async () => {
    const tld = domain.split('.').pop()?.toLowerCase() || '';
    const candidates = [
      `https://rdap.org/domain/${encodeURIComponent(domain)}`,
      ...(tld === 'com'
        ? [`https://rdap.verisign.com/com/v1/domain/${encodeURIComponent(domain.toUpperCase())}`]
        : tld === 'net'
          ? [`https://rdap.verisign.com/net/v1/domain/${encodeURIComponent(domain.toUpperCase())}`]
          : tld === 'org'
            ? [`https://rdap.publicinterestregistry.org/rdap/domain/${encodeURIComponent(domain)}`]
            : []),
    ];
    for (const endpoint of candidates) {
      try {
        const resp = await fetchWithRetry(
          endpoint,
          {
            headers: {
              Accept: 'application/rdap+json, application/json',
              'User-Agent': POLITE_USER_AGENT,
            },
          },
          Math.max(timeoutMs, DEFAULT_RDAP_TIMEOUT_MS),
          fetchImpl,
          endpoint.includes('rdap.org') ? 0 : 1
        );
        if (!resp.ok) continue;
        const data = (await resp.json()) as {
          events?: Array<{ eventAction?: string; eventDate?: string }>;
          entities?: Array<{ roles?: string[]; vcardArray?: unknown[] }>;
        };

        let rdapCreatedAt: string | undefined;
        let rdapExpiresAt: string | undefined;
        for (const ev of data.events || []) {
          const action = (ev.eventAction || '').toLowerCase();
          if ((action === 'registration' || action === 'created') && !rdapCreatedAt) {
            rdapCreatedAt = toIsoDateOrUndefined(ev.eventDate);
          } else if (action === 'expiration' && !rdapExpiresAt) {
            rdapExpiresAt = toIsoDateOrUndefined(ev.eventDate);
          }
        }

        let rdapRegistrar: string | undefined;
        for (const ent of data.entities || []) {
          if (Array.isArray(ent.roles) && ent.roles.includes('registrar')) {
            const vcard = Array.isArray(ent.vcardArray) ? ent.vcardArray[1] : undefined;
            if (Array.isArray(vcard)) {
              for (const row of vcard) {
                if (Array.isArray(row) && row[0] === 'fn' && typeof row[3] === 'string') {
                  rdapRegistrar = cleanText(row[3], 120);
                  break;
                }
              }
            }
            if (rdapRegistrar) break;
          }
        }

        return { rdapCreatedAt, rdapRegistrar, rdapExpiresAt };
      } catch {
        // try next RDAP endpoint
      }
    }
    return {};
  })();

  const waybackTask = lookupWaybackArchiveForDomain(domain, timeoutMs, fetchImpl, checkedAt).catch(
    () => undefined
  );

  const crtTask = lookupCertificateTransparency(domain, {
    fetchImpl,
    timeoutMs,
    now: options.now,
  }).catch(() => undefined);

  const [resolvedIps, mxRecords, nsRecords, txtRecords, rdap, wayback, crt] =
    await Promise.all([ipsTask, mxTask, nsTask, txtTask, rdapTask, waybackTask, crtTask]);

  return {
    domain,
    resolvedIps,
    mxRecords,
    nsRecords,
    txtRecords,
    rdapCreatedAt: rdap.rdapCreatedAt,
    rdapRegistrar: rdap.rdapRegistrar,
    rdapExpiresAt: rdap.rdapExpiresAt,
    wayback,
    checkedAt,
    subdomains: crt?.subdomains,
    certificateCount: crt?.certificateCount,
    earliestCertificateDate: crt?.earliestCertificateDate,
  };
}

/**
 * Converts confirmed pivot results into normalized DisambiguatedSource entries so
 * Gemini Entity Disambiguation can treat them as high-weight corroborating evidence.
 */
export function pivotBundleToDisambiguationSources(pivots: {
  usernames?: UsernamePivotHit[];
  email?: EmailPivotResult;
  domain?: DomainPivotResult;
}): DisambiguatedSource[] {
  const sources: DisambiguatedSource[] = [];

  for (const hit of pivots.usernames || []) {
    if (hit.status !== 'found' || !isSafeHttpUrl(hit.url)) continue;
    // A handle guessed from the name that merely exists somewhere is not
    // identity evidence. Only corroborated derived hits become sources.
    if (hit.derivedFromName && !hit.corroborated) continue;
    const metricsSummary = hit.publicMetrics
      ? Object.entries(hit.publicMetrics)
          .map(([k, v]) => `${k}: ${v}`)
          .join(', ')
      : '';
    const snippetParts = [
      `Confirmed username_match pivot (@${hit.handle}) on ${hit.platform}.`,
      hit.displayName ? `Name: ${hit.displayName}.` : '',
      hit.createdAt ? `Account created: ${hit.createdAt.slice(0, 10)}.` : '',
      metricsSummary ? `Public metrics: ${metricsSummary}.` : '',
      hit.bio ? `Bio: ${hit.bio}` : '',
    ].filter(Boolean);

    let domain = hit.platform.toLowerCase();
    try {
      domain = new URL(hit.url).hostname.replace(/^www\./i, '').toLowerCase();
    } catch {
      // keep platform fallback
    }

    sources.push({
      title: `${hit.displayName || hit.handle} — ${hit.platform} Profile (@${hit.handle})`,
      url: hit.url,
      snippet: snippetParts.join(' '),
      domain,
    });
  }

  if (pivots.email?.gravatarFound && pivots.email.gravatarUrl && isSafeHttpUrl(pivots.email.gravatarUrl)) {
    sources.push({
      title: `Gravatar Profile Verified — ${pivots.email.email}`,
      url: pivots.email.gravatarUrl,
      snippet: [
        `Confirmed exact_email Gravatar match for ${pivots.email.email}.`,
        pivots.email.providerHint ? `MX provider: ${pivots.email.providerHint}.` : '',
        pivots.email.disposableLikely ? 'Warning: disposable email domain detected.' : '',
      ]
        .filter(Boolean)
        .join(' '),
      domain: 'gravatar.com',
    });
  }

  if (pivots.domain && (pivots.domain.rdapCreatedAt || pivots.domain.resolvedIps.length > 0)) {
    const d = pivots.domain;
    sources.push({
      title: `Domain Registration & DNS — ${d.domain}`,
      url: `https://${d.domain}`,
      snippet: [
        `Confirmed domain_match pivot for ${d.domain}.`,
        d.rdapCreatedAt ? `Registered: ${d.rdapCreatedAt.slice(0, 10)}.` : '',
        d.rdapRegistrar ? `Registrar: ${d.rdapRegistrar}.` : '',
        d.wayback?.earliestArchiveDate
          ? `Wayback earliest snapshot: ${d.wayback.earliestArchiveDate}.`
          : '',
        d.resolvedIps.length > 0 ? `IPs: ${d.resolvedIps.slice(0, 3).join(', ')}.` : '',
      ]
        .filter(Boolean)
        .join(' '),
      domain: d.domain,
    });
  }

  return sources;
}

interface ParsedSnippetDate {
  isoDate: string;
  precision: 'day' | 'month' | 'year';
}

function isValidCalendarDate(year: number, month: number, day: number, maxYear: number): boolean {
  if (year < 1990 || year > maxYear) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/**
 * Safely extracts explicit YYYY-MM-DD, Month DD, YYYY, Month YYYY, or contextual 4-digit years
 * from search snippets while ignoring future years and unrelated numbers (zip codes, ports).
 */
export function extractDatesFromSnippet(
  text: string,
  maxYear: number = new Date().getFullYear()
): ParsedSnippetDate[] {
  if (!text || typeof text !== 'string') return [];
  const found: ParsedSnippetDate[] = [];
  const consumedSpans: Array<[number, number]> = [];
  const overlaps = (start: number, end: number) =>
    consumedSpans.some(([s, e]) => start < e && end > s);

  // 1. Full ISO dates: YYYY-MM-DD
  const isoDayRe = /\b((?:199\d|20\d{2}))-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g;
  for (const m of text.matchAll(isoDayRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (isValidCalendarDate(year, month, day, maxYear)) {
      found.push({ isoDate: `${m[1]}-${m[2]}-${m[3]}`, precision: 'day' });
      consumedSpans.push([start, end]);
    }
  }

  // 2. Named month + day + year: e.g. "March 14, 2021" or "Mar 14 2021"
  const monthDayYearRe =
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+((?:199\d|20\d{2}))\b/gi;
  for (const m of text.matchAll(monthDayYearRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(start, end)) continue;
    const mm = MONTH_NAME_MAP[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = Number(m[3]);
    if (mm && isValidCalendarDate(year, Number(mm), day, maxYear)) {
      found.push({
        isoDate: `${year}-${mm}-${String(day).padStart(2, '0')}`,
        precision: 'day',
      });
      consumedSpans.push([start, end]);
    }
  }

  // 3. Named month + year: e.g. "May 2019"
  const monthYearRe =
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+((?:199\d|20\d{2}))\b/gi;
  for (const m of text.matchAll(monthYearRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(start, end)) continue;
    const mm = MONTH_NAME_MAP[m[1].toLowerCase()];
    const year = Number(m[2]);
    if (mm && year >= 1990 && year <= maxYear) {
      found.push({ isoDate: `${year}-${mm}-01`, precision: 'month' });
      consumedSpans.push([start, end]);
    }
  }

  // 4. Contextual 4-digit year (avoids zip codes, port numbers, and bare IDs)
  const contextYearRe =
    /\b(?:since|in|from|founded|joined|published|updated|copyright|©)\s+((?:199\d|20\d{2}))\b/gi;
  for (const m of text.matchAll(contextYearRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(start, end)) continue;
    const year = Number(m[1]);
    if (year >= 1990 && year <= maxYear) {
      found.push({ isoDate: `${year}-01-01`, precision: 'year' });
      consumedSpans.push([start, end]);
    }
  }

  return found;
}

/**
 * Extracts deterministic chronological timeline events from identifier pivots and
 * disambiguated search results, deduplicating by (date, sourceUrl) and sorting ascending.
 */
export function extractTimelineEvents(
  pivots: Partial<Pick<PivotBundle, 'usernames' | 'email' | 'domain'>> = {},
  disambiguation?: DisambiguationResult | null,
  options: {
    currentYear?: number;
    /** Search hits carrying a real publishedDate from the provider. */
    datedSources?: Array<{
      title: string;
      url: string;
      domain?: string;
      publishedDate?: string;
      engine?: string;
    }>;
    /** Structured events from Wikidata/Wayback enrichment. */
    extraEvents?: Array<Omit<TimelineEvent, 'id'>>;
  } = {}
): TimelineEvent[] {
  const maxYear = options.currentYear ?? new Date().getFullYear();
  const events: TimelineEvent[] = [];
  const seenKeys = new Set<string>();

  // Map normalized sourceUrl -> highest-confidence candidateId for highlighting/filtering
  const urlToCandidate = new Map<string, { candidateId: string; confidence: number }>();
  if (disambiguation?.candidates) {
    for (const cand of disambiguation.candidates) {
      for (const src of cand.sources || []) {
        const key = src.url.trim().toLowerCase().replace(/\/+$/, '');
        const existing = urlToCandidate.get(key);
        if (!existing || cand.confidence > existing.confidence) {
          urlToCandidate.set(key, {
            candidateId: cand.id,
            confidence: Math.max(0, Math.min(100, Math.round(cand.confidence))),
          });
        }
      }
    }
  }

  const pushEvent = (event: Omit<TimelineEvent, 'id'>) => {
    if (!isSafeHttpUrl(event.sourceUrl)) return;
    const year = Number(event.date.slice(0, 4));
    if (!Number.isFinite(year) || year < 1900 || year > maxYear) return;
    const normUrl = event.sourceUrl.trim().toLowerCase().replace(/\/+$/, '');
    const dedupKey = `${event.date}|${normUrl}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    events.push({
      id: `tl_${events.length + 1}_${event.date.replace(/-/g, '')}`,
      ...event,
    });
  };

  // 1. Account creation dates from confirmed username pivots
  for (const hit of pivots.usernames || []) {
    if (hit.status !== 'found' || !hit.createdAt) continue;
    const iso = hit.createdAt.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
    const normUrl = hit.url.trim().toLowerCase().replace(/\/+$/, '');
    const linked = urlToCandidate.get(normUrl);
    pushEvent({
      date: iso,
      precision: 'day',
      category: 'account_created',
      label: `${hit.platform} account created (@${hit.handle})`,
      sourceUrl: hit.url,
      candidateId: linked?.candidateId,
      confidence: linked?.confidence ?? 90,
      importance: 68,
      source: hit.platform,
    });
  }

  // 2. Domain registration date from RDAP pivot & earliest Wayback Machine snapshot
  if (pivots.domain?.rdapCreatedAt) {
    const iso = pivots.domain.rdapCreatedAt.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      const url = `https://${pivots.domain.domain}`;
      const normUrl = url.toLowerCase().replace(/\/+$/, '');
      const linked = urlToCandidate.get(normUrl);
      pushEvent({
        date: iso,
        precision: 'day',
        category: 'domain_registered',
        label: `Domain registered: ${pivots.domain.domain}${pivots.domain.rdapRegistrar ? ` (${pivots.domain.rdapRegistrar})` : ''}`,
        sourceUrl: url,
        candidateId: linked?.candidateId,
        confidence: linked?.confidence ?? 92,
        importance: 74,
        source: 'RDAP',
      });
    }
  }
  if (pivots.domain?.wayback?.earliestArchiveDate) {
    const iso = pivots.domain.wayback.earliestArchiveDate.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      const wbUrl =
        pivots.domain.wayback.snapshotUrl && isSafeHttpUrl(pivots.domain.wayback.snapshotUrl)
          ? pivots.domain.wayback.snapshotUrl
          : `https://web.archive.org/web/*/${pivots.domain.domain}`;
      pushEvent({
        date: iso,
        precision: 'day',
        category: 'web_mention',
        label: `First Wayback archive: ${pivots.domain.domain}`,
        sourceUrl: wbUrl,
        confidence: 88,
        importance: 58,
        source: 'Wayback CDX',
      });
    }
  }

  if (pivots.domain?.earliestCertificateDate) {
    const iso = pivots.domain.earliestCertificateDate.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      pushEvent({
        date: iso,
        precision: 'day',
        category: 'domain_registered',
        label: `First TLS certificate in CT logs: ${pivots.domain.domain}`,
        sourceUrl: `https://crt.sh/?q=${encodeURIComponent(`%.${pivots.domain.domain}`)}`,
        confidence: 85,
        importance: 52,
        source: 'crt.sh',
      });
    }
  }

  // 3. Real publication dates supplied by search providers (never invented)
  for (const src of options.datedSources || []) {
    if (!src.publishedDate) continue;
    const parsed = extractDatesFromSnippet(src.publishedDate, maxYear);
    const iso = /^\d{4}-\d{2}-\d{2}/.test(src.publishedDate)
      ? src.publishedDate.slice(0, 10)
      : parsed[0]?.isoDate;
    if (!iso) continue;
    pushEvent({
      date: iso,
      precision: parsed[0]?.precision || 'day',
      category: 'web_mention',
      label: cleanText(src.title, 96) || src.domain || src.url,
      sourceUrl: src.url,
      confidence: 70,
      importance: 45,
      source: src.engine || src.domain || 'Search provider',
    });
  }

  // 4. Explicit dates in candidate & unassigned source snippets
  const collectFromSources = (
    sources: DisambiguatedSource[],
    candidateId?: string,
    baseConfidence = 60
  ) => {
    for (const src of sources) {
      const combined = `${src.title || ''} ${src.snippet || ''}`;
      const dates = extractDatesFromSnippet(combined, maxYear);
      const isCode = /github\.com|gitlab\.com|stackoverflow\.com|npmjs\.com/i.test(src.domain || src.url);
      for (const d of dates.slice(0, 2)) {
        pushEvent({
          date: d.isoDate,
          precision: d.precision,
          category: isCode ? 'code_activity' : 'web_mention',
          label: cleanText(src.title, 96) || src.domain,
          sourceUrl: src.url,
          candidateId,
          confidence: baseConfidence,
          importance: 32,
          source: src.domain || 'Search snippet',
        });
      }
    }
  };

  if (disambiguation) {
    for (const cand of disambiguation.candidates || []) {
      collectFromSources(cand.sources || [], cand.id, Math.max(40, Math.min(95, cand.confidence)));
    }
    collectFromSources(disambiguation.unassignedSources || [], undefined, 45);
  }

  // 5. Structured enrichment events (Wikidata life/career, Wayback first
  // captures, Wikipedia article creation) — real source dates only.
  for (const ev of options.extraEvents || []) {
    pushEvent(ev);
  }

  return finalizeTimelineEvents(events, 200);
}
