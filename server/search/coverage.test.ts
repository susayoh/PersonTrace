import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertFixedHost,
  clearCoverageCache,
  deriveHandlesFromName,
  extractHtmlProfileFields,
  isCorroboratedForName,
  lookupCertificateTransparency,
  lookupNameSources,
  sweepUsernameSites,
} from './coverage';
import { USERNAME_SITES } from './usernameSites';
import { extractTimelineEvents, pivotBundleToDisambiguationSources } from './pivoters';
import { extractDiscoveredIdentifiers } from '../../src/utils/entityExtractors';
import type { UsernamePivotHit } from '../../src/types/persontrace';

function mockFetch(routes: Array<[string, () => Response]>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    for (const [needle, make] of routes) {
      if (url.includes(needle)) return make();
    }
    return new Response('not here', { status: 404 });
  }) as typeof fetch;
}

test('dataset: fixed https hosts, unique names, broad coverage', () => {
  assert.ok(USERNAME_SITES.length >= 65, `only ${USERNAME_SITES.length} sites`);
  const names = new Set(USERNAME_SITES.map((s) => s.name));
  assert.equal(names.size, USERNAME_SITES.length);
  for (const site of USERNAME_SITES) {
    assert.ok(site.profileUrl.startsWith('https://'), site.name);
    assert.ok(site.profileUrl.includes('{handle}'), site.name);
    const check = site.checkUrl || site.profileUrl;
    assert.ok(assertFixedHost(check, check.split('{handle}').join('somehandle')), site.name);
  }
});

test('assertFixedHost rejects host escape via handle', () => {
  assert.equal(
    assertFixedHost('https://codeberg.org/{handle}', 'https://evil.example.com/x'),
    false
  );
  assert.equal(
    assertFixedHost('https://{handle}.substack.com/', 'https://a.b.substack.com/'),
    false
  );
  assert.equal(
    assertFixedHost('https://{handle}.substack.com/', 'https://janedoe.substack.com/'),
    true
  );
});

test('sweep classifies found / not_found / unknown distinctly', async () => {
  clearCoverageCache();
  const fetchImpl = mockFetch([
    ['codeberg.org/janedoe', () => new Response('<html>profile</html>', { status: 200 })],
    ['keybase.io', () => new Response(JSON.stringify({ them: [null] }), { status: 200 })],
    ['t.me/janedoe', () => new Response('<div class="tgme_page_title">Jane</div>', { status: 200 })],
    ['steamcommunity.com', () => new Response('The specified profile could not be found', { status: 200 })],
    ['pinterest.com/janedoe', () => new Response('blocked', { status: 403 })],
    ['api.chess.com', () => new Response(JSON.stringify({ username: 'janedoe', name: 'Jane Doe', joined: 1500000000 }), { status: 200 })],
  ]);
  const hits = await sweepUsernameSites('janedoe', {
    fetchImpl,
    onlySites: ['Codeberg', 'Keybase', 'Telegram', 'Steam', 'Pinterest', 'Chess.com', 'Vimeo'],
    now: new Date('2026-01-15T00:00:00Z'),
  });
  const by = new Map(hits.map((h) => [h.platform, h]));
  assert.equal(by.get('Codeberg')?.status, 'found');
  assert.equal(by.get('Keybase')?.status, 'not_found');
  assert.equal(by.get('Telegram')?.status, 'found');
  assert.equal(by.get('Steam')?.status, 'not_found');
  assert.equal(by.get('Pinterest')?.status, 'unknown'); // 403 bot-wall, not a guess
  assert.equal(by.get('Vimeo')?.status, 'not_found');
  const chess = by.get('Chess.com');
  assert.equal(chess?.status, 'found');
  assert.equal(chess?.displayName, 'Jane Doe');
  assert.equal(chess?.createdAt, new Date(1500000000 * 1000).toISOString());
});

test('sweep caches repeat checks', async () => {
  clearCoverageCache();
  let calls = 0;
  const fetchImpl = (async () => {
    calls++;
    return new Response('ok', { status: 200 });
  }) as typeof fetch;
  const opts = { fetchImpl, onlySites: ['Codeberg'], now: new Date('2026-01-15T00:00:00Z') };
  await sweepUsernameSites('janedoe', opts);
  await sweepUsernameSites('janedoe', opts);
  assert.equal(calls, 1);
});

test('deriveHandlesFromName + corroboration gate', () => {
  assert.deepEqual(deriveHandlesFromName('Elon Musk').slice(0, 3), [
    'elonmusk',
    'elon.musk',
    'elon_musk',
  ]);
  const base: UsernamePivotHit = {
    platform: 'Chess.com',
    handle: 'elonmusk',
    url: 'https://www.chess.com/member/elonmusk',
    status: 'found',
    checkedAt: '2026-01-15T00:00:00Z',
    derivedFromName: true,
  };
  // Existence alone is not identity evidence.
  assert.equal(isCorroboratedForName(base, 'Elon Musk'), false);
  assert.equal(
    isCorroboratedForName({ ...base, displayName: 'Elon Musk' }, 'Elon Musk'),
    true
  );
  assert.equal(
    isCorroboratedForName({ ...base, displayName: 'Somebody Else' }, 'Elon Musk'),
    false
  );
  // Uncorroborated derived hits never become disambiguation sources.
  assert.equal(pivotBundleToDisambiguationSources({ usernames: [base] }).length, 0);
  assert.equal(
    pivotBundleToDisambiguationSources({
      usernames: [{ ...base, corroborated: true, displayName: 'Elon Musk' }],
    }).length,
    1
  );
});

test('lookupNameSources merges keyless APIs and degrades gracefully', async () => {
  const fetchImpl = mockFetch([
    ['wikidata.org/w/api.php', () => new Response(JSON.stringify({
      search: [{ id: 'Q317521', label: 'Elon Musk', description: 'business magnate' }],
    }), { status: 200 })],
    ['api.openalex.org', () => new Response(JSON.stringify({
      results: [{ id: 'https://openalex.org/A1', display_name: 'Elon Musk', works_count: 12, cited_by_count: 99, last_known_institutions: [{ display_name: 'SpaceX' }] }],
    }), { status: 200 })],
    ['archive.org/advancedsearch', () => new Response(JSON.stringify({
      response: { docs: [{ identifier: 'elon-doc', title: 'Early doc', date: '2002-05-01' }] },
    }), { status: 200 })],
    // wikipedia / semantic scholar / orcid fall through to 404
  ]);
  const hits = await lookupNameSources('Elon Musk', { fetchImpl });
  const engines = hits.map((h) => h.engine);
  assert.ok(engines.includes('Wikidata API'));
  assert.ok(engines.includes('OpenAlex API'));
  assert.ok(engines.includes('Internet Archive API'));
  assert.equal(hits.find((h) => h.engine === 'Internet Archive API')?.publishedDate, '2002-05-01');
});

test('certificate transparency extracts subdomains + earliest date', async () => {
  const fetchImpl = mockFetch([
    ['crt.sh', () => new Response(JSON.stringify([
      { name_value: 'tesla.com\nwww.tesla.com', not_before: '2015-03-01T00:00:00' },
      { name_value: '*.api.tesla.com', not_before: '2012-06-15T00:00:00' },
      { name_value: 'other.example.com', not_before: '2010-01-01T00:00:00' },
    ]), { status: 200 })],
  ]);
  const crt = await lookupCertificateTransparency('tesla.com', { fetchImpl });
  assert.deepEqual(crt?.subdomains, ['api.tesla.com', 'www.tesla.com']);
  assert.equal(crt?.earliestCertificateDate, '2012-06-15');
  assert.equal(crt?.certificateCount, 3);
});

test('timeline uses real published dates and account creation, invents nothing', () => {
  const events = extractTimelineEvents(
    {
      usernames: [{
        platform: 'GitHub', handle: 'janedoe', url: 'https://github.com/janedoe',
        status: 'found', createdAt: '2018-04-12T10:20:30Z', checkedAt: '2026-01-15T00:00:00Z',
      }],
      domain: {
        domain: 'example.com', resolvedIps: [], mxRecords: [], nsRecords: [], txtRecords: [],
        checkedAt: '2026-01-15T00:00:00Z', earliestCertificateDate: '2012-06-15',
      },
    },
    null,
    {
      currentYear: 2026,
      datedSources: [
        { title: 'Interview', url: 'https://news.example/interview', publishedDate: '2021-09-03' },
        { title: 'Undated page', url: 'https://example.com/about' },
      ],
    }
  );
  const dates = events.map((e) => e.date);
  assert.deepEqual(dates, ['2012-06-15', '2018-04-12', '2021-09-03']);
  assert.equal(events[1].category, 'account_created');
});

test('pivot noise gate: news domains and one-off mentions are dropped', () => {
  const sources = [
    { title: 'Elon Musk profile', url: 'https://x.com/elonmusk', snippet: '@elonmusk posts', domain: 'x.com' },
    { title: 'Musk news', url: 'https://www.usatoday.com/story/1', snippet: 'mentions @cb_doge once', domain: 'usatoday.com' },
    { title: 'Tesla', url: 'https://www.tesla.com/', snippet: 'Elon Musk CEO of Tesla', domain: 'tesla.com' },
    { title: 'Tesla again', url: 'https://www.tesla.com/about', snippet: 'SpaceX and Tesla', domain: 'tesla.com' },
  ];
  const ids = extractDiscoveredIdentifiers(sources, 'Elon Musk');
  assert.ok(ids.handles.some((h) => h.handle === 'elonmusk'));
  assert.ok(!ids.handles.some((h) => h.handle === 'cb_doge'));
  assert.ok(ids.domains.some((d) => d.domain === 'tesla.com'));
  assert.ok(!ids.domains.some((d) => d.domain === 'usatoday.com'));
});


test('extractHtmlProfileFields pulls display name/bio/avatar from metadata', () => {
  const fields = extractHtmlProfileFields('Codeberg', 'janedoe', `<html><head>
    <meta property="og:title" content="Jane Doe (@janedoe) | Codeberg">
    <meta property="og:description" content="Builds compilers &amp; tools">
    <meta property="og:image" content="https://codeberg.org/avatar/jane.png">
  </head></html>`);
  assert.equal(fields.displayName, 'Jane Doe');
  assert.equal(fields.bio, 'Builds compilers & tools');
  assert.equal(fields.avatarUrl, 'https://codeberg.org/avatar/jane.png');
  assert.equal(extractHtmlProfileFields('Codeberg','janedoe','<title>janedoe</title>').displayName, undefined);
});

test('sweep retries timed-out core sites once at low concurrency', async () => {
  clearCoverageCache();
  let calls = 0;
  const fetchImpl = (async (_input: string, init?: RequestInit) => {
    calls++;
    if (calls === 1) {
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    }
    return new Response('<title>Jane Doe</title>', { status: 200 });
  }) as typeof fetch;
  const hits = await sweepUsernameSites('janedoe', {
    fetchImpl, onlySites: ['Codeberg'], timeoutMs: 20, maxElapsedMs: 5000,
    now: new Date('2026-01-15T00:00:00Z'),
  });
  assert.equal(calls, 2);
  assert.equal(hits[0].status, 'found');
  assert.equal(hits[0].displayName, 'Jane Doe');
});
