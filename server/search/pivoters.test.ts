import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractDatesFromSnippet,
  extractTimelineEvents,
  inferEmailProviderHint,
  isDisposableEmailDomain,
  isValidEmailAddress,
  normalizeDomain,
  pivotBundleToDisambiguationSources,
  pivotDomain,
  pivotEmail,
  pivotUsername,
  sanitizeHandle,
} from './pivoters';
import type { DisambiguationResult } from '../../src/types/persontrace';

test('sanitizeHandle trims leading @ and rejects invalid characters', () => {
  assert.equal(sanitizeHandle('  @@Jane_Doe-1  '), 'Jane_Doe-1');
  assert.equal(sanitizeHandle(''), null);
  assert.equal(sanitizeHandle('@@@'), null);
  assert.equal(sanitizeHandle('bad/handle?x=1'), null);
  assert.equal(sanitizeHandle('../etc/passwd'), null);
  assert.equal(sanitizeHandle('a'.repeat(40)), null);
});

test('pivotUsername rejects invalid handles without calling fetch', async () => {
  let called = false;
  const mockFetch = (async () => {
    called = true;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  const hits = await pivotUsername('invalid/handle!', { fetchImpl: mockFetch });
  assert.equal(called, false);
  assert.deepEqual(hits, []);
});

test('pivotUsername handles found, not_found, error, and timeout gracefully', async () => {
  const mockFetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    if (url.includes('api.github.com/users/janedoe')) {
      return new Response(
        JSON.stringify({
          login: 'janedoe',
          name: 'Jane Doe',
          bio: 'Distributed systems engineer',
          avatar_url: 'https://avatars.githubusercontent.com/u/42',
          html_url: 'https://github.com/janedoe',
          created_at: '2018-04-12T10:20:30Z',
          public_repos: 27,
          followers: 150,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('reddit.com/user/janedoe')) {
      return new Response('Not Found', { status: 404 });
    }

    if (url.includes('hacker-news.firebaseio.com/v0/user/janedoe')) {
      const abortErr = new Error('The operation was aborted.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    if (url.includes('dev.to/api/users/by_username')) {
      return new Response('Server error', { status: 500 });
    }

    if (url.includes('gitlab.com/api/v4/users')) {
      return new Response(
        JSON.stringify([
          {
            username: 'janedoe',
            name: 'Jane Doe',
            web_url: 'https://gitlab.com/janedoe',
            avatar_url: 'https://gitlab.com/uploads/avatar.png',
            created_at: '2020-09-01T00:00:00.000Z',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const hits = await pivotUsername('@janedoe', {
    fetchImpl: mockFetch,
    timeoutMs: 500,
    now: new Date('2026-01-15T00:00:00.000Z'),
  });

  assert.ok(hits.length >= 70, `expected rich probes + site sweep, got ${hits.length}`);
  const byPlatform = new Map(hits.map((h) => [h.platform, h]));

  const gh = byPlatform.get('GitHub')!;
  assert.equal(gh.status, 'found');
  assert.equal(gh.displayName, 'Jane Doe');
  assert.equal(gh.createdAt, '2018-04-12T10:20:30.000Z');
  assert.equal(gh.publicMetrics?.repos, 27);

  assert.equal(byPlatform.get('Reddit')?.status, 'not_found');
  assert.equal(byPlatform.get('HackerNews')?.status, 'timeout');
  assert.equal(byPlatform.get('DevTo')?.status, 'error');
  assert.equal(byPlatform.get('GitLab')?.status, 'found');
});

test('pivotEmail detects disposable domains, checks Gravatar, and falls back safely on DNS error', async () => {
  assert.equal(isDisposableEmailDomain('mailinator.com'), true);
  assert.equal(isDisposableEmailDomain('sub.yopmail.com'), true);
  assert.equal(isDisposableEmailDomain('example.org'), false);
  assert.equal(inferEmailProviderHint(['aspmx.l.google.com']), 'Google Workspace');
  assert.equal(inferEmailProviderHint(['mail.protonmail.ch']), 'Proton');
  assert.equal(inferEmailProviderHint(['example-org.mail.protection.outlook.com']), 'Microsoft 365');
  assert.equal(isValidEmailAddress('not-an-email'), null);

  const seenUrls: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    seenUrls.push(u);
    return new Response(null, { status: 200 });
  }) as typeof fetch;

  const result = await pivotEmail('Jane@Mailinator.com', {
    fetchImpl: mockFetch,
    dnsImpl: {
      resolveMx: async () => {
        throw new Error('ENOTFOUND');
      },
    },
  });

  assert.equal(result.email, 'jane@mailinator.com');
  assert.equal(result.domain, 'mailinator.com');
  assert.equal(result.disposableLikely, true);
  assert.equal(result.gravatarFound, true);
  assert.ok(
    seenUrls.some((u) => /^https:\/\/gravatar\.com\/avatar\/[0-9a-f]{64}\?d=404$/.test(u)),
    `Expected Gravatar SHA-256 lookup among: ${seenUrls.join(', ')}`
  );
  assert.deepEqual(result.mxRecords, []);
  assert.equal(result.providerHint, undefined);
});

test('normalizeDomain blocks localhost and private IP literals', () => {
  assert.equal(normalizeDomain('https://www.Example.DEV/about/me?ref=1'), 'example.dev');
  assert.equal(normalizeDomain('localhost'), null);
  assert.equal(normalizeDomain('127.0.0.1'), null);
  assert.equal(normalizeDomain('169.254.169.254'), null);
  assert.equal(normalizeDomain('service.internal'), null);
});

test('pivotDomain collects DNS records and RDAP registration metadata safely', async () => {
  const mockFetch = (async () =>
    new Response(
      JSON.stringify({
        events: [
          { eventAction: 'registration', eventDate: '2019-06-15T12:00:00Z' },
          { eventAction: 'expiration', eventDate: '2029-06-15T12:00:00Z' },
        ],
        entities: [
          {
            roles: ['registrar'],
            vcardArray: ['vcard', [['fn', {}, 'text', 'Example Registrar LLC']]],
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  const res = await pivotDomain('https://janedoe.dev/blog', {
    fetchImpl: mockFetch,
    dnsImpl: {
      resolve4: async () => ['93.184.216.34'],
      resolveMx: async () => [{ exchange: 'aspmx.l.google.com', priority: 10 }],
      resolveNs: async () => ['ns1.example.net'],
      resolveTxt: async () => [['v=spf1 include:_spf.google.com ~all']],
    },
  });

  assert.equal(res.domain, 'janedoe.dev');
  assert.deepEqual(res.resolvedIps, ['93.184.216.34']);
  assert.deepEqual(res.mxRecords, ['aspmx.l.google.com']);
  assert.equal(res.rdapCreatedAt, '2019-06-15T12:00:00.000Z');
  assert.equal(res.rdapRegistrar, 'Example Registrar LLC');
  assert.equal(res.rdapExpiresAt, '2029-06-15T12:00:00.000Z');
});

test('extractDatesFromSnippet parses valid dates and rejects future years, zip codes, and ports', () => {
  const parsed = extractDatesFromSnippet(
    'Joined 2019-03-04. Talk on March 18, 2021 in Seattle 98101 (port 8080). Future 2099-01-01 and May 2023. Invalid 2021-02-30.',
    2026
  );

  assert.deepEqual(
    parsed.map((p) => `${p.isoDate}:${p.precision}`),
    ['2019-03-04:day', '2021-03-18:day', '2023-05-01:month']
  );
});

test('extractTimelineEvents deduplicates (date, sourceUrl), rejects invalid future dates, and sorts ascending', () => {
  const disambiguation: DisambiguationResult = {
    querySeed: 'Jane Doe',
    candidates: [
      {
        id: 'cand_1',
        label: 'Jane Doe — Engineer',
        confidence: 92,
        summary: 'Engineer profile',
        locations: ['Seattle, WA'],
        roles: ['Engineer'],
        usernames: ['janedoe'],
        avatarUrls: [],
        signals: [],
        sources: [
          {
            title: 'Conference Talk',
            url: 'https://janedoe.dev/talks',
            snippet: 'Presented on 2022-05-10 and referenced future 2095-01-01.',
            domain: 'janedoe.dev',
          },
          {
            title: 'Duplicate Talk Mention',
            url: 'https://janedoe.dev/talks/',
            snippet: 'Reposted summary from 2022-05-10.',
            domain: 'janedoe.dev',
          },
          {
            title: 'GitHub Repo Launch',
            url: 'https://github.com/janedoe/db',
            snippet: 'Initial commit published in 2020.',
            domain: 'github.com',
          },
        ],
      },
    ],
    unassignedSources: [
      {
        title: 'Old Forum Note',
        url: 'https://forum.example.org/post/1',
        snippet: 'Mentioned on Jan 2017.',
        domain: 'forum.example.org',
      },
    ],
  };

  const events = extractTimelineEvents(
    {
      usernames: [
        {
          platform: 'GitHub',
          handle: 'janedoe',
          url: 'https://github.com/janedoe',
          status: 'found',
          createdAt: '2018-04-12T10:20:30Z',
          checkedAt: '2026-01-01T00:00:00Z',
        },
        {
          platform: 'Reddit',
          handle: 'janedoe',
          url: 'https://www.reddit.com/user/janedoe',
          status: 'not_found',
          createdAt: '2015-01-01T00:00:00Z',
          checkedAt: '2026-01-01T00:00:00Z',
        },
      ],
      domain: {
        domain: 'janedoe.dev',
        resolvedIps: ['93.184.216.34'],
        mxRecords: [],
        nsRecords: [],
        txtRecords: [],
        rdapCreatedAt: '2019-06-15T12:00:00Z',
        rdapRegistrar: 'Example Registrar',
        checkedAt: '2026-01-01T00:00:00Z',
      },
    },
    disambiguation,
    { currentYear: 2026 }
  );

  assert.deepEqual(
    events.map((e) => e.date),
    ['2017-01-01', '2018-04-12', '2019-06-15', '2020-01-01', '2022-05-10']
  );
  assert.equal(events.find((e) => e.date === '2018-04-12')?.category, 'account_created');
  assert.equal(events.find((e) => e.date === '2019-06-15')?.category, 'domain_registered');
  assert.equal(events.find((e) => e.date === '2020-01-01')?.category, 'code_activity');
  assert.equal(events.find((e) => e.date === '2022-05-10')?.candidateId, 'cand_1');
});

test('pivotBundleToDisambiguationSources includes only confirmed pivot hits', () => {
  const sources = pivotBundleToDisambiguationSources({
    usernames: [
      {
        platform: 'GitHub',
        handle: 'janedoe',
        url: 'https://github.com/janedoe',
        status: 'found',
        displayName: 'Jane Doe',
        createdAt: '2018-04-12T00:00:00Z',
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
      gravatarUrl: 'https://gravatar.com/abc123',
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
  });

  assert.equal(sources.length, 3);
  assert.equal(sources[0].domain, 'github.com');
  assert.match(sources[0].snippet, /username_match/);
  assert.equal(sources[1].domain, 'gravatar.com');
  assert.match(sources[1].snippet, /exact_email/);
  assert.equal(sources[2].domain, 'janedoe.dev');
  assert.match(sources[2].snippet, /domain_match/);
});
