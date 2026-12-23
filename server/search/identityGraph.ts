/**
 * Recursive identity expansion + cross-platform linking.
 *
 * Depth 1 = corroborated profiles from the username sweep. Depth 2 = public
 * profiles/sites those profiles link to (bio URLs, website fields, rel="me",
 * Keybase proofs). Expansion is deliberately bounded and provenance-tracked:
 * only corroborated nodes expand, budgets cap nodes/links/time, cycles are
 * detected by normalized URL, and every depth-2 node records discoveredFrom.
 *
 * All fetching of profile-supplied URLs goes through safeFetchPublic, which
 * validates scheme/port/credentials, resolves DNS and rejects private /
 * reserved addresses, and re-validates every redirect hop. (Residual risk:
 * DNS rebinding between lookup and connect — same posture as readerView;
 * budgets + size caps bound the blast radius.)
 */
import dns from 'node:dns/promises';
import type {
  CandidateProfile,
  IdentityGraph,
  IdentityLink,
  IdentityNode,
  PersonSeedInput,
  UsernamePivotHit,
} from '../../src/types/persontrace';
import { hasNegativeIdentityCue } from '../../src/utils/confidenceCalibration';
import { computeHammingDistance64 } from '../../src/utils/searchPrep';
import { computeServerBufferDHash64 } from './thumbnailVerifier';

export interface IdentityGraphOptions {
  fetchImpl?: typeof fetch;
  dnsLookup?: (host: string) => Promise<Array<{ address: string }>>;
  maxDepth?: 1 | 2;
  maxNodes?: number;
  maxLinks?: number;
  maxProfileFetches?: number;
  maxElapsedMs?: number;
  timeoutMs?: number;
  now?: Date;
  /** Skip network entirely (pure graph from supplied links) — used in tests. */
  offline?: boolean;
}

export const IDENTITY_BUDGET = {
  maxDepth: 2,
  maxNodes: 40,
  maxLinks: 80,
  maxProfileFetches: 16,
  maxElapsedMs: 9000,
} as const;

const UA = 'PersonTrace-OSINT-Research/1.0 (+https://github.com/susayoh/PersonTrace)';
const MAX_BODY_BYTES = 1536 * 1024;
const MAX_AVATAR_BYTES = 1024 * 1024;

/** Hosts whose links are navigation/share/news noise, not identity. */
const NON_IDENTITY_HOSTS = new Set([
  'facebook.com','www.facebook.com','instagram.com','www.instagram.com',
  'linkedin.com','www.linkedin.com','x.com','twitter.com','www.twitter.com',
  'youtube.com','www.youtube.com','tiktok.com','www.tiktok.com',
  'google.com','www.google.com','bing.com','duckduckgo.com',
  'wikipedia.org','en.wikipedia.org','amazon.com','www.amazon.com',
  'usatoday.com','www.usatoday.com','nytimes.com','www.nytimes.com',
  'yahoo.com','www.yahoo.com','apple.com','www.apple.com','microsoft.com','www.microsoft.com',
  'forbes.com','www.forbes.com','bloomberg.com','www.bloomberg.com',
]);
const ASSET_RE = /\.(?:png|jpe?g|gif|webp|svg|ico|css|js|json|xml|pdf|zip|mp4|mp3)(?:[?#]|$)/i;
const NAV_PATH_RE = /\/(?:login|signin|sign-in|signup|sign-up|register|share|intent|oauth|auth|logout|settings|privacy|terms|about\/legal|partner|partners|cart|checkout|issues|pulls|safari|edge|store|download|downloads|products|services|features|pricing|help|support|docs)(?:[/?#]|$)/i;

export function normalizeIdentityUrl(raw: string, base?: string): string | null {
  try {
    const u = new URL(raw.trim(), base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) {
      if (/^(?:utm_|ref$|ref_|fbclid|gclid|mc_|igshid)/i.test(k)) u.searchParams.delete(k);
    }
    u.hostname = u.hostname.toLowerCase();
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
    return u.toString().replace(/\/$/, u.pathname === '/' ? '/' : '');
  } catch { return null; }
}

function urlKey(url: string): string {
  const n = normalizeIdentityUrl(url);
  if (!n) return url.toLowerCase();
  try {
    const u = new URL(n);
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}${u.search}`.toLowerCase();
  } catch { return n.toLowerCase(); }
}

export function isBlockedIp(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, '').replace(/^\[|\]$/g, '');
  if (v === '::1' || v === '::' || v.startsWith('fe80:') || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('ff')) return true;
  const m = v.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return v.includes(':'); // unknown IPv6 form: fail closed
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && (b === 168 || b === 0)) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true;
  if (a === 203 && b === 0) return true;
  return false;
}

async function assertPublicUrl(raw: string, opts: IdentityGraphOptions): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('scheme');
  if (u.username || u.password) throw new Error('credentials');
  if (u.port && u.port !== '80' && u.port !== '443') throw new Error('port');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('local host');
  if (/^[\d.]+$/.test(host) || host.includes(':')) {
    if (isBlockedIp(host)) throw new Error('blocked ip');
    return u;
  }
  const lookup = opts.dnsLookup || ((h: string) => dns.lookup(h, { all: true }));
  let addrs: Array<{ address: string }> = [];
  try {
    addrs = await lookup(host);
    // Fake-IP proxy DNS (198.18.0.0/15) returns synthetic addresses for every
    // host; validate the real resolution via DoH instead of trusting/blocking it.
    if (addrs.length > 0 && addrs.every((a) => /^198\.(18|19)\./.test(a.address))) {
      addrs = await dohResolve(host, opts);
    }
  } catch {
    // System DNS unavailable (e.g. proxied sandbox): validate via
    // DNS-over-HTTPS on a fixed host instead of failing open.
    addrs = await dohResolve(host, opts);
  }
  if (!addrs.length || addrs.some((a) => isBlockedIp(a.address))) throw new Error('blocked resolution');
  return u;
}

async function dohResolve(host: string, opts: IdentityGraphOptions): Promise<Array<{ address: string }>> {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const out: Array<{ address: string }> = [];
  for (const type of ['A', 'AAAA']) {
    try {
      const resp = await fetchImpl(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`,
        { headers: { Accept: 'application/dns-json', 'User-Agent': UA } }
      );
      if (!resp.ok) continue;
      const json = (await resp.json()) as { Answer?: Array<{ type: number; data: string }> };
      for (const ans of json.Answer || []) {
        if (ans.type === 1 || ans.type === 28) out.push({ address: ans.data });
      }
    } catch { /* try next record type */ }
  }
  return out;
}

export interface SafeFetchResult { finalUrl: string; status: number; contentType: string; body: Buffer; }

export async function safeFetchPublic(
  rawUrl: string,
  opts: IdentityGraphOptions & { maxBytes?: number; accept?: string } = {}
): Promise<SafeFetchResult | null> {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const maxBytes = opts.maxBytes ?? MAX_BODY_BYTES;
  let current = rawUrl;
  for (let hop = 0; hop <= 3; hop++) {
    let parsed: URL;
    try { parsed = await assertPublicUrl(current, opts); } catch { return null; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 3500);
    timer.unref?.();
    try {
      const resp = await fetchImpl(parsed.toString(), {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': UA, Accept: opts.accept || 'text/html,application/json;q=0.9,*/*;q=0.5' },
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc || hop === 3) return null;
        current = new URL(loc, parsed).toString();
        continue;
      }
      if (!resp.ok) return null;
      const raw = Buffer.from(await resp.arrayBuffer());
      const buf = raw.byteLength > maxBytes ? raw.subarray(0, maxBytes) : raw;
      return {
        finalUrl: parsed.toString(),
        status: resp.status,
        contentType: (resp.headers.get('content-type') || '').toLowerCase(),
        body: buf,
      };
    } catch { return null; } finally { clearTimeout(timer); }
  }
  return null;
}

export interface ExtractedLinks { relMe: string[]; links: string[]; avatarUrl?: string; title?: string; }

export function extractLinksFromHtml(html: string, baseUrl: string): ExtractedLinks {
  const relMe: string[] = [];
  const links: string[] = [];
  const seen = new Set<string>();
  const tagRe = /<(a|link)\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[0];
    const href = tag.match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const norm = normalizeIdentityUrl(href.replace(/&amp;/g, '&'), baseUrl);
    if (!norm) continue;
    const rel = tag.match(/rel\s*=\s*["']([^"']+)["']/i)?.[1] || '';
    const key = urlKey(norm);
    if (/\bme\b/i.test(rel) && !relMe.some((r) => urlKey(r) === key)) relMe.push(norm);
    if (m[1].toLowerCase() === 'a' && !seen.has(key)) { seen.add(key); links.push(norm); }
  }
  const avatarUrl = html.match(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]+content=["']([^"']+)["']/i)?.[1]
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|twitter:image)["']/i)?.[1];
  const title = html.match(/<title[^>]*>([^<]{1,120})<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim();
  return { relMe, links, avatarUrl: avatarUrl ? normalizeIdentityUrl(avatarUrl.replace(/&amp;/g, '&'), baseUrl) || undefined : undefined, title };
}

export function extractUrlsFromText(text?: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const raw of text.match(/https?:\/\/[^\s<>"')\]]+/gi) || []) {
    const n = normalizeIdentityUrl(raw.replace(/[.,;]+$/, ''));
    if (n && !out.some((o) => urlKey(o) === urlKey(n))) out.push(n);
  }
  // Bare domains in bios ("example.dev") — only with a known-ish TLD shape.
  for (const raw of text.match(/\b[a-z0-9-]+\.(?:dev|io|me|com|org|net|blog|site|xyz|co|app)\b(?:\/[^\s<>"')\]]*)?/gi) || []) {
    if (/^(?:e\.g|i\.e)\./i.test(raw)) continue;
    const n = normalizeIdentityUrl(`https://${raw.replace(/[.,;]+$/, '')}`);
    if (n && !out.some((o) => urlKey(o) === urlKey(n))) out.push(n);
  }
  return out;
}

const PROFILE_HOSTS = new Set([
  'github.com','gitlab.com','keybase.io','bsky.app','mastodon.social','dev.to',
  'reddit.com','www.reddit.com','news.ycombinator.com','huggingface.co',
  'codeberg.org','bitbucket.org','sourcehut.org','orcid.org','archive.org',
  'chess.com','www.chess.com','lichess.org','steamcommunity.com','twitch.tv',
  'www.twitch.tv','medium.com','substack.com','linktr.ee','about.me',
]);
const INFRA_HOSTS = new Set([
  'bsky.social','atproto.com','docs.github.com','learn.github.com',
  'help.github.com','github.blog','www.githubstatus.com','githubstatus.com',
  'book.keybase.io','support.google.com','policies.google.com',
  // Steam profile pages link the store/Valve chrome everywhere; those
  // are platform footer links, not identity links.
  'store.steampowered.com','www.valvesoftware.com','valvesoftware.com',
  'help.steampowered.com',
]);

export function isIdentityLinkCandidate(url: string, fromUrl: string, fromHtml = false): boolean {
  const n = normalizeIdentityUrl(url);
  if (!n || ASSET_RE.test(n) || NAV_PATH_RE.test(n)) return false;
  try {
    const u = new URL(n); const from = new URL(fromUrl);
    if (NON_IDENTITY_HOSTS.has(u.hostname)) return false;
    if (/(?:githubassets\.com|amazonaws\.com|googleapis\.com|gstatic\.com|cloudfront\.net|akamai|fastly|jsdelivr|unpkg|cdn\.)/i.test(u.hostname)) return false;
    if (u.hostname === from.hostname) return false; // same-site nav, not identity
    // Same registrable domain (elonmusk.bandcamp.com -> bandcamp.com/partner)
    // is platform chrome, not a second identity.
    const reg = (h: string) => h.replace(/^www\./, '').split('.').slice(-2).join('.');
    if (reg(u.hostname) === reg(from.hostname)) return false;
    if (INFRA_HOSTS.has(u.hostname)) return false;
    // Platform-family footer links (github.com -> docs.github.com/github.blog)
    const fromBase = from.hostname.replace(/^www\./, '').split('.')[0];
    if (fromBase.length >= 4 && u.hostname.includes(fromBase)) return false;
    if (fromHtml) {
      // Raw page anchors are mostly chrome/footer. Keep only rel=me (handled
      // separately), known profile hosts with a profile path, or URLs that
      // contain a handle-like path segment.
      const parts = u.pathname.split('/').filter(Boolean);
      if (PROFILE_HOSTS.has(u.hostname)) return parts.length >= 1;
      return parts.length >= 1 && parts.some((seg) => /^[a-z0-9._-]{2,39}$/i.test(seg)) && u.pathname.length > 2 && !/^(?:en|docs|help|support|blog|about|pricing|features)$/i.test(parts[0]);
    }
    return true;
  } catch { return false; }
}

export function isExpansionEligible(hit: UsernamePivotHit, seed: PersonSeedInput): boolean {
  if (hit.status !== 'found') return false;
  if (hasNegativeIdentityCue(`${hit.displayName || ''} ${hit.bio || ''}`)) return false;
  if (hit.derivedFromName) return hit.corroborated === true;
  if (hit.corroborated === true) return true;
  // Explicit alias seed: user asserted the handle, but the same handle on
  // 29 sites is often 29 different people. Expand only high-signal nodes:
  // rich-probe platforms, profiles naming the seed person/handle, or
  // profiles carrying outbound identity links.
  const rich = /^(github|gitlab|reddit|hackernews|devto|keybase|mastodon|bluesky)/i.test(hit.platform);
  if (rich) return true;
  if ((hit.outboundLinks || []).length > 0) return true;
  const hay = `${hit.displayName || ''} ${hit.bio || ''}`.toLowerCase();
  if (seed.fullName && hay.includes(seed.fullName.toLowerCase())) return true;
  return false;
}

export interface KeybaseProof { service: string; username: string; url: string; }

export function parseKeybaseProofs(json: unknown): KeybaseProof[] {
  const them = (json as { them?: unknown })?.them;
  const user = Array.isArray(them) ? them[0] : them;
  const proofs = (user as { proofs_summary?: { all?: unknown[] } })?.proofs_summary?.all;
  if (!Array.isArray(proofs)) return [];
  const out: KeybaseProof[] = [];
  for (const p of proofs) {
    const rec = p as Record<string, unknown>;
    if (rec.state !== undefined && rec.state !== 1 && rec.state !== '1') {
      // Keybase states: 1 = proof ok. Skip broken/revoked proofs.
      if (typeof rec.state === 'number' && rec.state !== 1) continue;
    }
    const url = typeof rec.service_url === 'string' ? normalizeIdentityUrl(rec.service_url) : null;
    if (!url) continue;
    out.push({
      service: String(rec.proof_type || rec.service || 'web'),
      username: String(rec.nametag || ''),
      url,
    });
  }
  return out;
}

async function fetchKeybaseProofs(username: string, opts: IdentityGraphOptions): Promise<KeybaseProof[]> {
  if (!/^[a-z0-9_]{2,32}$/i.test(username)) return [];
  const res = await safeFetchPublic(
    `https://keybase.io/_/api/1.0/user/lookup.json?username=${encodeURIComponent(username.toLowerCase())}`,
    { ...opts, accept: 'application/json' }
  );
  if (!res) return [];
  try { return parseKeybaseProofs(JSON.parse(res.body.toString('utf8'))); } catch { return []; }
}

function platformOf(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    const known: Record<string, string> = {
      'github.com': 'GitHub', 'gitlab.com': 'GitLab', 'keybase.io': 'Keybase',
      'bsky.app': 'Bluesky', 'mastodon.social': 'Mastodon', 'dev.to': 'DevTo',
      'reddit.com': 'Reddit', 'news.ycombinator.com': 'HackerNews',
      'huggingface.co': 'Hugging Face', 'chess.com': 'Chess.com',
    };
    return known[host] || host;
  } catch { return 'Web'; }
}

function handleOf(url: string): string | undefined {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1];
    return last && /^[a-z0-9._-]{1,39}$/i.test(last) ? last.replace(/^@/, '') : undefined;
  } catch { return undefined; }
}

async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx]); }
  }));
  return out;
}

export async function buildIdentityGraph(
  seed: PersonSeedInput,
  hits: UsernamePivotHit[],
  options: IdentityGraphOptions = {}
): Promise<IdentityGraph> {
  const started = Date.now();
  const maxNodes = options.maxNodes ?? IDENTITY_BUDGET.maxNodes;
  const maxLinks = options.maxLinks ?? IDENTITY_BUDGET.maxLinks;
  const maxFetches = options.maxProfileFetches ?? IDENTITY_BUDGET.maxProfileFetches;
  const maxElapsedMs = options.maxElapsedMs ?? IDENTITY_BUDGET.maxElapsedMs;
  const maxDepth = options.maxDepth ?? 2;
  const nodes = new Map<string, IdentityNode>();
  const links: IdentityLink[] = [];
  const linkKeys = new Set<string>();
  let truncated = false;
  let fetchCount = 0;
  const overTime = () => Date.now() - started > maxElapsedMs;

  const addNode = (node: IdentityNode): IdentityNode | null => {
    const key = urlKey(node.url);
    const existing = nodes.get(key);
    if (existing) return existing;
    if (nodes.size >= maxNodes) { truncated = true; return null; }
    nodes.set(key, node);
    return node;
  };
  const addLink = (link: Omit<IdentityLink, 'id'>) => {
    const key = `${urlKey(link.fromUrl)}->${urlKey(link.toUrl)}:${link.kind}`;
    if (linkKeys.has(key)) return;
    if (links.length >= maxLinks) { truncated = true; return; }
    linkKeys.add(key);
    links.push({ ...link, id: `il_${links.length + 1}` });
  };

  const eligible = hits.filter((h) => isExpansionEligible(h, seed));
  for (const hit of eligible) {
    addNode({
      id: `in_${nodes.size + 1}`, url: hit.url, platform: hit.platform,
      handle: hit.handle, label: hit.displayName || `${hit.platform} @${hit.handle}`,
      depth: 1, corroborated: true, avatarUrl: hit.avatarUrl,
    });
  }

  // Collect outbound links per eligible profile: bio/outbound fields first
  // (free), then profile-page fetch for rel=me + links (budgeted).
  interface Outbound { from: UsernamePivotHit; relMe: string[]; links: string[]; }
  const outbound: Outbound[] = eligible.map((hit) => ({
    from: hit,
    relMe: [],
    links: [
      ...(hit.outboundLinks || []),
      ...extractUrlsFromText(hit.bio),
    ].filter((u) => isIdentityLinkCandidate(u, hit.url)),
  }));

  if (!options.offline && maxDepth >= 2) {
    const toFetch = outbound.slice(0, maxFetches);
    await mapPool(toFetch, 6, async (entry) => {
      if (overTime() || fetchCount >= maxFetches) { truncated = truncated || overTime(); return; }
      fetchCount++;
      const res = await safeFetchPublic(entry.from.url, options);
      if (!res || !res.contentType.includes('html')) return;
      const ex = extractLinksFromHtml(res.body.toString('utf8'), res.finalUrl);
      entry.relMe = ex.relMe.filter((u) => isIdentityLinkCandidate(u, entry.from.url));
      for (const u of ex.links) {
        if (isIdentityLinkCandidate(u, entry.from.url, true) && entry.links.length < 10) entry.links.push(u);
      }
    });

    // Keybase proofs: from a Keybase hit or a discovered keybase.io link.
    const keybaseUsers = new Map<string, string>(); // username -> source url
    for (const hit of eligible) {
      if (/keybase/i.test(hit.platform)) keybaseUsers.set(hit.handle.toLowerCase(), hit.url);
    }
    for (const entry of outbound) {
      for (const u of [...entry.relMe, ...entry.links]) {
        const m = u.match(/keybase\.io\/([a-z0-9_]+)/i);
        if (m) keybaseUsers.set(m[1].toLowerCase(), entry.from.url);
      }
    }
    for (const [username, sourceUrl] of [...keybaseUsers].slice(0, 3)) {
      if (overTime()) { truncated = true; break; }
      const proofs = await fetchKeybaseProofs(username, options);
      const kbUrl = `https://keybase.io/${username}`;
      addNode({ id: `in_${nodes.size + 1}`, url: kbUrl, platform: 'Keybase', handle: username, label: `Keybase @${username}`, depth: 2, corroborated: true, discoveredFrom: sourceUrl });
      for (const proof of proofs) {
        if (!isIdentityLinkCandidate(proof.url, kbUrl) && urlKey(proof.url) !== urlKey(kbUrl)) {
          // Proofs may point at hosts we don't expand (x.com etc.) — still
          // record the verified link, just don't create an expandable node.
          addLink({ fromUrl: kbUrl, toUrl: proof.url, kind: 'keybase_proof', verified: true, detail: `Keybase proof for ${proof.service} @${proof.username}` });
          continue;
        }
        addNode({ id: `in_${nodes.size + 1}`, url: proof.url, platform: platformOf(proof.url), handle: proof.username || handleOf(proof.url), label: `${platformOf(proof.url)} @${proof.username || handleOf(proof.url) || ''}`.trim(), depth: 2, corroborated: true, discoveredFrom: kbUrl });
        addLink({ fromUrl: kbUrl, toUrl: proof.url, kind: 'keybase_proof', verified: true, detail: `Keybase proof for ${proof.service} @${proof.username}` });
      }
    }
  }

  // Depth-2 nodes + one-way links from outbound collection.
  const relMePairs = new Set<string>();
  for (const entry of outbound) {
    for (const u of entry.relMe) relMePairs.add(`${urlKey(entry.from.url)}->${urlKey(u)}`);
    const targets = [...new Set([...entry.relMe, ...entry.links])].slice(0, 8);
    for (const target of targets) {
      if (urlKey(target) === urlKey(entry.from.url)) continue; // self-loop
      const existing = nodes.get(urlKey(target));
      if (!existing && maxDepth >= 2) {
        addNode({
          id: `in_${nodes.size + 1}`, url: target, platform: platformOf(target),
          handle: handleOf(target), label: `${platformOf(target)}${handleOf(target) ? ` @${handleOf(target)}` : ''}`,
          depth: 2, corroborated: false, discoveredFrom: entry.from.url,
        });
      }
      addLink({
        fromUrl: entry.from.url, toUrl: target,
        kind: entry.relMe.some((r) => urlKey(r) === urlKey(target)) ? 'rel_me' : 'bio_link',
        verified: false,
        detail: entry.relMe.some((r) => urlKey(r) === urlKey(target))
          ? `rel="me" link from ${entry.from.platform} profile`
          : `Linked from ${entry.from.platform} profile/bio`,
      });
    }
  }

  // Verify: fetch depth-2 pages (budgeted) and look for links back.
  if (!options.offline && maxDepth >= 2) {
    const depth2 = [...nodes.values()].filter((n) => n.depth === 2 && !n.corroborated);
    await mapPool(depth2, 6, async (node) => {
      if (overTime() || fetchCount >= maxFetches + 12) { truncated = true; return; }
      fetchCount++;
      const res = await safeFetchPublic(node.url, options);
      if (!res || !res.contentType.includes('html')) return;
      const ex = extractLinksFromHtml(res.body.toString('utf8'), res.finalUrl);
      if (ex.avatarUrl) node.avatarUrl = ex.avatarUrl;
      if (ex.title && node.label === node.platform) node.label = ex.title.slice(0, 80);
      const backLinks = new Set([...ex.relMe, ...ex.links].map(urlKey));
      for (const link of links) {
        if (urlKey(link.toUrl) !== urlKey(node.url)) continue;
        if (backLinks.has(urlKey(link.fromUrl))) {
          const reciprocalRelMe = ex.relMe.some((r) => urlKey(r) === urlKey(link.fromUrl))
            && relMePairs.has(`${urlKey(link.fromUrl)}->${urlKey(node.url)}`);
          link.verified = true;
          link.kind = reciprocalRelMe ? 'rel_me' : link.kind;
          link.detail += reciprocalRelMe ? ' — bidirectional rel="me" verified' : ' — reciprocal link verified';
          node.corroborated = true;
        }
      }
    });

    // Avatar similarity across nodes (weak signal alone: photos get stolen).
    const withAvatars = [...nodes.values()].filter((n) => n.avatarUrl && (n.depth === 1 || n.corroborated)).slice(0, 16);
    await mapPool(withAvatars, 6, async (node) => {
      if (overTime()) return;
      const res = await safeFetchPublic(node.avatarUrl!, { ...options, maxBytes: MAX_AVATAR_BYTES, accept: 'image/*' });
      if (res && res.contentType.startsWith('image/')) {
        node.avatarDHash = computeServerBufferDHash64(res.body);
      }
    });
    for (let i = 0; i < withAvatars.length; i++) {
      for (let j = i + 1; j < withAvatars.length; j++) {
        const a = withAvatars[i], b = withAvatars[j];
        if (!a.avatarDHash || !b.avatarDHash) continue;
        const dist = computeHammingDistance64(a.avatarDHash, b.avatarDHash);
        if (dist <= 8) {
          addLink({
            fromUrl: a.url, toUrl: b.url, kind: 'avatar_match', verified: false,
            detail: `Similar avatar image (dHash distance ${dist}/64) — weak alone, photos can be reused`,
            avatarHammingDistance: dist,
          });
        }
      }
    }
  }

  return {
    nodes: [...nodes.values()],
    links,
    expandedFromCount: eligible.length,
    truncated,
    budget: { maxDepth, maxNodes, maxLinks, maxElapsedMs },
    checkedAt: (options.now || new Date()).toISOString(),
  };
}

/**
 * Fold identity links into candidate confidence, inside existing caps:
 * verified links (bidirectional rel=me / Keybase / reciprocal) are strong;
 * one-way links and avatar matches can never push a candidate into the
 * high band by themselves (fan/impostor/stolen-photo protection).
 */
export function applyIdentityLinkSignals(
  candidates: CandidateProfile[],
  graph?: IdentityGraph | null
): CandidateProfile[] {
  if (!graph || graph.links.length === 0) return candidates;
  return candidates.map((cand) => {
    const candUrls = new Set(cand.sources.map((s) => urlKey(s.url)));
    const touching = graph.links.filter(
      (l) => candUrls.has(urlKey(l.fromUrl)) || candUrls.has(urlKey(l.toUrl))
    );
    if (touching.length === 0) return cand;
    const verified = touching.filter((l) => l.verified);
    const oneWay = touching.filter((l) => !l.verified);
    const signals = [...cand.signals];
    let confidence = cand.confidence;
    if (verified.length > 0) {
      if (!signals.some((s) => s.type === 'verified_link')) {
        signals.push({ type: 'verified_link', value: verified[0].detail, weight: 0.92 });
      }
      confidence = Math.min(88, confidence + Math.min(12, 6 + verified.length * 3));
    } else if (oneWay.length > 0) {
      if (!signals.some((s) => s.type === 'identity_link')) {
        signals.push({ type: 'identity_link', value: oneWay[0].detail, weight: 0.55 });
      }
      // One-way/avatar evidence corroborates, never convicts: cap below high
      // band unless the candidate already earned it from seed identifiers.
      confidence = cand.confidence >= 60
        ? Math.min(88, confidence + 3)
        : Math.min(58, confidence + 4);
    }
    return { ...cand, signals: signals.slice(0, 10), confidence: Math.round(confidence) };
  }).sort((a, b) => b.confidence - a.confidence);
}

/** Depth-2 nodes as pivot hits so they surface in panels/timeline/graph. */
export function identityGraphToPivotHits(graph: IdentityGraph): UsernamePivotHit[] {
  const verifiedTargets = new Set(
    graph.links.filter((l) => l.verified).map((l) => urlKey(l.toUrl))
  );
  return graph.nodes
    .filter((n) => n.depth === 2)
    .map((n) => ({
      platform: n.platform,
      handle: n.handle || n.platform.toLowerCase(),
      url: n.url,
      status: 'found' as const,
      displayName: n.label,
      avatarUrl: n.avatarUrl,
      avatarDHash: n.avatarDHash,
      checkedAt: graph.checkedAt,
      category: 'identity-expansion',
      corroborated: n.corroborated || verifiedTargets.has(urlKey(n.url)),
      expansionDepth: 2 as const,
      discoveredFrom: n.discoveredFrom,
    }));
}
