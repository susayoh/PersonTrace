import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEntityGraph } from './entityGraphBuilder';
import type { CandidateProfile, PivotBundle } from '../types/persontrace';

test('buildEntityGraph returns empty graph when no seed, candidates, or pivots exist', () => {
  const graph = buildEntityGraph('', [], null);
  assert.deepEqual(graph.nodes, []);
  assert.deepEqual(graph.edges, []);
});

test('buildEntityGraph deduplicates nodes, scales edge weights, and rejects non-http/https URLs', () => {
  const candidates: CandidateProfile[] = [
    {
      id: 'cand_1',
      label: 'Jane Doe — Staff Engineer',
      confidence: 94,
      summary: 'Corroborated developer profile.',
      locations: ['Seattle, WA'],
      roles: ['Staff Engineer'],
      usernames: ['@janedoe', 'janedoe'],
      avatarUrls: [],
      signals: [
        { type: 'exact_email', value: 'Jane@Example.org', weight: 1.4 }, // clamped to 1.0
        { type: 'username_match', value: 'janedoe', weight: 0.9 },
        { type: 'domain_match', value: 'https://www.janedoe.dev/blog', weight: 0.85 },
        { type: 'dhash_avatar', value: 'abcd1234', weight: 0.02 }, // clamped to 0.1
      ],
      sources: [
        {
          title: 'Unsafe JS Link',
          url: 'javascript:alert(1)',
          snippet: 'Should strip URL.',
          domain: 'evil.example',
        },
        {
          title: 'Data URI Link',
          url: 'data:text/html,<h1>hi</h1>',
          snippet: 'Should strip URL.',
          domain: 'data.example',
        },
        {
          title: 'Valid GitHub Link',
          url: 'https://github.com/janedoe/repo',
          snippet: 'Safe link.',
          domain: 'github.com',
        },
      ],
    },
  ];

  const pivots: PivotBundle = {
    usernames: [
      {
        platform: 'GitHub',
        handle: 'janedoe',
        url: 'https://github.com/janedoe',
        status: 'found',
        checkedAt: '2026-01-01T00:00:00Z',
      },
      {
        platform: 'Reddit',
        handle: 'janedoe',
        url: 'https://www.reddit.com/user/janedoe',
        status: 'not_found',
        checkedAt: '2026-01-01T00:00:00Z',
      },
    ],
    email: {
      email: 'jane@example.org',
      domain: 'example.org',
      gravatarFound: true,
      gravatarUrl: 'https://gravatar.com/hash123',
      mxRecords: ['aspmx.l.google.com'],
      disposableLikely: false,
      providerHint: 'Google Workspace',
    },
    domain: {
      domain: 'janedoe.dev',
      resolvedIps: ['93.184.216.34'],
      mxRecords: [],
      nsRecords: [],
      txtRecords: [],
      rdapCreatedAt: '2019-06-15T00:00:00Z',
      checkedAt: '2026-01-01T00:00:00Z',
    },
    timelineEvents: [],
  };

  const graph = buildEntityGraph('Jane Doe', candidates, pivots);

  // Ensure every node ID is strictly unique
  const ids = graph.nodes.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length);

  // Confirmed GitHub pivot included; not_found Reddit pivot excluded
  assert.ok(ids.includes('user:github:janedoe'));
  assert.ok(!ids.includes('user:reddit:janedoe'));

  // Email and domain normalized and deduplicated
  assert.equal(ids.filter((id) => id === 'email:jane@example.org').length, 1);
  assert.equal(ids.filter((id) => id === 'domain:janedoe.dev').length, 1);

  // Unsafe URLs must never survive on any node
  for (const node of graph.nodes) {
    if (node.url !== undefined) {
      assert.match(node.url, /^https?:\/\//i);
    }
  }
  const evilNode = graph.nodes.find((n) => n.id === 'source_domain:evil.example');
  const dataNode = graph.nodes.find((n) => n.id === 'source_domain:data.example');
  assert.equal(evilNode?.url, undefined);
  assert.equal(dataNode?.url, undefined);

  // Verify clamped edge weights
  const emailEdge = graph.edges.find(
    (e) => e.source === 'candidate:cand_1' && e.target === 'email:jane@example.org'
  );
  assert.equal(emailEdge?.weight, 1);

  const dhashEdge = graph.edges.find(
    (e) => e.relation === 'dhash_avatar' && e.target === 'candidate:cand_1'
  );
  assert.equal(dhashEdge?.weight, 0.1);
});

test('buildEntityGraph populates extracted @handles and top source_domain nodes even when candidates is empty', () => {
  const graph = buildEntityGraph('Sam Altman', [], null, [
    {
      title: 'Sam Altman - Wikipedia',
      url: 'https://en.wikipedia.org/wiki/Sam_Altman',
      snippet: 'CEO of OpenAI',
      domain: 'en.wikipedia.org',
    },
    {
      title: 'Sam Altman (@sama) / X',
      url: 'https://x.com/sama',
      snippet: 'CEO of OpenAI',
      domain: 'x.com',
    },
    {
      title: 'Sam Altman - Forbes',
      url: 'https://www.forbes.com/profile/sam-altman/',
      snippet: 'Entrepreneur and investor',
      domain: 'forbes.com',
    },
    {
      title: 'Sam Altman | Britannica',
      url: 'https://www.britannica.com/money/Sam-Altman',
      snippet: 'American entrepreneur',
      domain: 'britannica.com',
    },
  ]);

  assert.ok(graph.nodes.length >= 6);
  assert.ok(graph.edges.length >= 5);
  assert.ok(graph.nodes.some((n) => n.id === 'user:handle:sama' && n.label === '@sama'));
  assert.ok(graph.nodes.some((n) => n.id === 'source_domain:en.wikipedia.org'));
  assert.ok(graph.nodes.some((n) => n.id === 'source_domain:x.com'));
  assert.ok(graph.nodes.some((n) => n.id === 'source_domain:forbes.com'));
  assert.ok(graph.nodes.some((n) => n.id === 'source_domain:britannica.com'));
});


test('buildEntityGraph incorporates identity links with verified flags and provenance', () => {
  const pivots: PivotBundle = {
    usernames: [{
      platform: 'GitHub', handle: 'janedoe', url: 'https://github.com/janedoe',
      status: 'found', corroborated: true, checkedAt: '2026-01-01T00:00:00Z',
    }],
    timelineEvents: [],
    identityGraph: {
      nodes: [
        { id: 'a', url: 'https://github.com/janedoe', platform: 'GitHub', handle: 'janedoe', label: 'GitHub', depth: 1, corroborated: true },
        { id: 'b', url: 'https://janedoe.dev', platform: 'Website', label: 'janedoe.dev', depth: 2, corroborated: true, discoveredFrom: 'https://github.com/janedoe' },
        { id: 'c', url: 'https://mastodon.social/@janedoe', platform: 'Mastodon', handle: 'janedoe', label: 'Mastodon', depth: 2, corroborated: false, discoveredFrom: 'https://janedoe.dev' },
      ],
      links: [
        { id: 'l1', fromUrl: 'https://github.com/janedoe', toUrl: 'https://janedoe.dev', kind: 'rel_me', verified: true, detail: 'Bidirectional rel=me' },
        { id: 'l2', fromUrl: 'https://janedoe.dev', toUrl: 'https://mastodon.social/@janedoe', kind: 'bio_link', verified: false, detail: 'One-way bio link' },
      ],
      expandedFromCount: 1, truncated: false,
      budget: { maxDepth: 2, maxNodes: 40, maxLinks: 80, maxElapsedMs: 9000 },
      checkedAt: '2026-01-01T00:00:00Z',
    },
  };
  const graph = buildEntityGraph('Jane Doe', [], pivots);
  const site = graph.nodes.find((n) => n.id === 'domain:janedoe.dev');
  assert.equal(site?.verified, true);
  assert.equal(site?.depth, 2);
  assert.match(site?.provenance || '', /github\.com/);
  const verified = graph.edges.find((e) => e.relation === 'rel_me');
  assert.equal(verified?.verified, true);
  const unverified = graph.edges.find((e) => e.relation === 'bio_link');
  assert.equal(unverified?.verified, false);
});
