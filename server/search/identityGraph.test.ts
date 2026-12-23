import assert from 'node:assert/strict';
import test from 'node:test';
import type { CandidateProfile, UsernamePivotHit } from '../../src/types/persontrace';
import {
  applyIdentityLinkSignals,
  buildIdentityGraph,
  extractLinksFromHtml,
  isBlockedIp,
  isExpansionEligible,
  isIdentityLinkCandidate,
  parseKeybaseProofs,
  safeFetchPublic,
} from './identityGraph';
import { commonCrawlQueries, parseCommonCrawlLines } from './commonCrawl';

const publicDns = async () => [{ address: '93.184.216.34' }];
const hit = (over: Partial<UsernamePivotHit>): UsernamePivotHit => ({
  platform: 'GitHub', handle: 'mira', url: 'https://github.com/mira',
  status: 'found', checkedAt: new Date().toISOString(), ...over,
});
const seed = { fullName: 'Mira Solace', alias: 'mira', email: '', domain: '' };

function fakeFetch(pages: Record<string, { body: string; type?: string; status?: number; location?: string }>) {
  return (async (url: string) => {
    const page = pages[url] || pages[url.replace(/\/$/, '')];
    if (!page) return new Response('not found', { status: 404 });
    return new Response(page.body, {
      status: page.status ?? 200,
      headers: {
        'content-type': page.type || 'text/html',
        ...(page.location ? { location: page.location } : {}),
      },
    });
  }) as typeof fetch;
}

test('SSRF: private/reserved IPs blocked, redirects re-validated', async () => {
  for (const ip of ['127.0.0.1','10.0.0.5','172.16.1.1','192.168.1.1','169.254.169.254','100.64.0.1','::1','fe80::1','0.0.0.0']) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  assert.equal(isBlockedIp('93.184.216.34'), false);
  const fetchImpl = fakeFetch({
    'https://example.com/redir': { body: '', status: 302, location: 'http://169.254.169.254/latest/meta-data/' },
    'https://example.com/ok': { body: '<html>hi</html>' },
  });
  assert.equal(await safeFetchPublic('https://example.com/redir', { fetchImpl, dnsLookup: publicDns }), null);
  assert.equal(await safeFetchPublic('https://user:pass@example.com/ok', { fetchImpl, dnsLookup: publicDns }), null);
  assert.equal(await safeFetchPublic('https://example.com:8443/ok', { fetchImpl, dnsLookup: publicDns }), null);
  assert.ok(await safeFetchPublic('https://example.com/ok', { fetchImpl, dnsLookup: publicDns }));
  // DNS resolving to private space is blocked even for a public-looking host.
  assert.equal(await safeFetchPublic('https://example.com/ok', {
    fetchImpl, dnsLookup: async () => [{ address: '192.168.0.10' }],
  }), null);
});

test('expansion eligibility: uncorroborated derived + fan accounts never expand', () => {
  assert.equal(isExpansionEligible(hit({ derivedFromName: true, corroborated: false }), seed), false);
  assert.equal(isExpansionEligible(hit({ derivedFromName: true, corroborated: true }), seed), true);
  assert.equal(isExpansionEligible(hit({ bio: 'fan account, not affiliated' }), seed), false);
  assert.equal(isExpansionEligible(hit({ status: 'unknown' }), seed), false);
});

test('bidirectional rel=me verifies; one-way stays unverified; cycles safe', async () => {
  const pages = {
    'https://github.com/mira': { body: `<a rel="me" href="https://mirasolace.dev/">site</a><a href="https://blog.example.net/mira">blog</a><a href="https://github.com/mira">self</a>` },
    'https://mirasolace.dev': { body: `<a rel="me" href="https://github.com/mira">gh</a>` },
    'https://blog.example.net/mira': { body: `<p>no links back</p><a href="https://github.com/mira">mention</a>` },
  };
  const graph = await buildIdentityGraph(seed, [hit({})], { fetchImpl: fakeFetch(pages), dnsLookup: publicDns });
  const relMe = graph.links.find((l) => l.toUrl.includes('mirasolace.dev'));
  assert.equal(relMe?.verified, true);
  assert.equal(relMe?.kind, 'rel_me');
  const blog = graph.links.find((l) => l.toUrl.includes('blog.example.net'));
  // Blog links back (plain anchor) => reciprocal verified, but not rel=me.
  assert.equal(blog?.verified, true);
  assert.notEqual(blog?.kind, 'rel_me');
  const depth2 = graph.nodes.filter((n) => n.depth === 2);
  assert.ok(depth2.every((n) => n.discoveredFrom));
  assert.equal(graph.nodes.filter((n) => n.url.includes('github.com/mira')).length, 1);
});

test('one-way impostor link cannot push candidate into high band', async () => {
  const pages = {
    'https://github.com/mira': { body: `<a href="https://impostor.example/mira">me</a>` },
    'https://impostor.example/mira': { body: `<p>Mira Solace fan page</p>` },
  };
  const graph = await buildIdentityGraph(seed, [hit({})], { fetchImpl: fakeFetch(pages), dnsLookup: publicDns });
  assert.equal(graph.links[0]?.verified, false);
  const cand: CandidateProfile = {
    id: 'c1', label: 'Mira', confidence: 57, summary: '', locations: [], roles: [],
    usernames: [], avatarUrls: [], signals: [],
    sources: [{ title: 'gh', url: 'https://github.com/mira', snippet: '', domain: 'github.com' }],
  };
  const [out] = applyIdentityLinkSignals([cand], graph);
  assert.ok(out.confidence < 60, `one-way link gave ${out.confidence}`);
  assert.equal(out.signals[0].type, 'identity_link');
});

test('verified link boosts within cap; same-avatar alone does not verify', async () => {
  const graph = {
    nodes: [], expandedFromCount: 1, truncated: false,
    budget: { maxDepth: 2, maxNodes: 40, maxLinks: 80, maxElapsedMs: 9000 },
    checkedAt: new Date().toISOString(),
    links: [
      { id: '1', fromUrl: 'https://github.com/mira', toUrl: 'https://mirasolace.dev', kind: 'rel_me' as const, verified: true, detail: 'bidirectional' },
    ],
  };
  const cand: CandidateProfile = {
    id: 'c1', label: 'Mira', confidence: 84, summary: '', locations: [], roles: [],
    usernames: [], avatarUrls: [], signals: [],
    sources: [{ title: 'gh', url: 'https://github.com/mira', snippet: '', domain: 'github.com' }],
  };
  const [out] = applyIdentityLinkSignals([cand], graph);
  assert.equal(out.confidence, 88); // capped
  assert.equal(out.signals[0].type, 'verified_link');

  const avatarGraph = { ...graph, links: [{ id: '2', fromUrl: 'https://github.com/mira', toUrl: 'https://stolen.example/mira', kind: 'avatar_match' as const, verified: false, detail: 'similar avatar', avatarHammingDistance: 2 }] };
  const [out2] = applyIdentityLinkSignals([{ ...cand, confidence: 55, signals: [] }], avatarGraph);
  assert.ok(out2.confidence < 60);
});

test('budgets: node cap truncates and is reported', async () => {
  const links = Array.from({ length: 30 }, (_, i) => `https://site${i}.example/mira`);
  const graph = await buildIdentityGraph(seed, [hit({ outboundLinks: links })], { offline: true, maxNodes: 5 });
  assert.ok(graph.nodes.length <= 5);
  assert.equal(graph.truncated, true);
});

test('keybase proofs parse, broken proofs skipped', () => {
  const proofs = parseKeybaseProofs({
    them: [{ proofs_summary: { all: [
      { proof_type: 'github', nametag: 'mira', service_url: 'https://github.com/mira', state: 1 },
      { proof_type: 'twitter', nametag: 'mira', service_url: 'https://twitter.com/mira', state: 2 },
    ] } }],
  });
  assert.equal(proofs.length, 1);
  assert.equal(proofs[0].service, 'github');
});

test('extractLinksFromHtml finds rel=me and og:image', () => {
  const ex = extractLinksFromHtml(
    `<link rel="me" href="https://mastodon.example/@mira"><meta property="og:image" content="/a.png"><a href="/local">x</a>`,
    'https://mirasolace.dev/'
  );
  assert.deepEqual(ex.relMe, ['https://mastodon.example/@mira']);
  assert.equal(ex.avatarUrl, 'https://mirasolace.dev/a.png');
});

test('common crawl: queries + line parsing, no broker/private sources', () => {
  assert.deepEqual(
    commonCrawlQueries({ fullName: '', alias: 'mira', email: '', domain: 'mirasolace.dev' }),
    ['mirasolace.dev/*', 'github.com/mira', 'keybase.io/mira']
  );
  const hits = parseCommonCrawlLines(
    '{"url":"https://mirasolace.dev/about","timestamp":"20250102030405","status":"200","mime":"text/html"}\nnot json\n'
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].publishedDate, '2025-01-02T03:04:05Z');
});

test('footer/chrome links are not identity candidates', () => {
  assert.equal(isIdentityLinkCandidate('https://bandcamp.com/partner', 'https://elonmusk.bandcamp.com'), false);
  assert.equal(isIdentityLinkCandidate('https://bandcamp.com/cart', 'https://elonmusk.bandcamp.com'), false);
  assert.equal(isIdentityLinkCandidate('https://github.com/issues', 'https://example.dev'), false);
  assert.equal(isIdentityLinkCandidate('https://www.yahoo.com/', 'https://example.dev'), false);
  assert.equal(isIdentityLinkCandidate('https://www.apple.com/safari/', 'https://example.dev'), false);
  assert.equal(isIdentityLinkCandidate('https://github.com/janedoe', 'https://janedoe.dev'), true);
});
