import assert from 'node:assert/strict';
import test from 'node:test';
import { clearCoverageCache, sweepUsernameSites } from './coverage';
import {
  CORE_USERNAME_SITES,
  EXTENDED_USERNAME_SITES,
  USERNAME_SITES,
} from './usernameSites';
import {
  authorMatchesName,
  buildExtendedPlatformQueries,
  enrichSportsProfiles,
  lookupEnsName,
  lookupExtendedNameSources,
  parseArchiveMedia,
  parseArxivAtom,
  parseChessComStats,
  parseCourtListenerOpinions,
  parseCrossrefWorks,
  parseEnsRecord,
  parseEuropePmc,
  parseFederalRegister,
  parseGdeltArticles,
  parseLeetCodeProfile,
  parseMusicBrainzArtists,
  parseOpenAlexWorks,
  parseOpenLibraryAuthors,
  parseOrcidEmployments,
  parseOrcidExpanded,
  parsePatentsView,
  parsePubMedSummary,
  parseSecEdgar,
  parseSemanticScholarPapers,
  parseSteamProfileXml,
  parseUsaSpendingRecipients,
} from './extendedSources';
import { classifySourceCategory } from '../../src/utils/entityExtractors';
import type { UsernamePivotHit } from '../../src/types/persontrace';

test('dataset round 2: 150+ sites, tiered, categories broad', () => {
  assert.ok(USERNAME_SITES.length >= 150, `only ${USERNAME_SITES.length}`);
  assert.ok(CORE_USERNAME_SITES.length >= 70);
  assert.ok(EXTENDED_USERNAME_SITES.length >= 80);
  const categories = new Set(USERNAME_SITES.map((s) => s.category));
  for (const c of ['developer', 'gaming', 'music', 'art', 'writing', 'fitness', 'crypto', 'fediverse']) {
    assert.ok(categories.has(c as never), `missing category ${c}`);
  }
  // Every extended site was probed with a nonsense handle; string/api
  // entries must carry a marker so presence is never guessed.
  for (const site of EXTENDED_USERNAME_SITES) {
    if (site.detection !== 'status') {
      assert.ok(site.foundWhen || site.notFoundWhen, `${site.name} lacks marker`);
    }
  }
});

test('sweep tier: core excludes extended, all includes both', async () => {
  clearCoverageCache();
  const fetchImpl = (async () => new Response('nope', { status: 404 })) as typeof fetch;
  const core = await sweepUsernameSites('janedoe', { fetchImpl, tier: 'core' });
  const all = await sweepUsernameSites('janedoe', { fetchImpl, tier: 'all' });
  assert.equal(core.length, CORE_USERNAME_SITES.length);
  assert.equal(all.length, USERNAME_SITES.length);
  assert.ok(!core.some((h) => h.platform === 'Farcaster'));
  assert.ok(all.some((h) => h.platform === 'Farcaster'));
});

test('sweep: soft-404 redirect and string markers classify honestly', async () => {
  clearCoverageCache();
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('rarible.com')) {
      const resp = new Response('<html>Page Not Found</html>', { status: 200 });
      Object.defineProperty(resp, 'url', { value: 'https://rarible.com/404' });
      return resp;
    }
    if (url.includes('warpcast.com')) {
      return new Response(
        JSON.stringify({
          result: {
            user: {
              fid: 3,
              displayName: 'Dan Romero',
              profile: { bio: { text: 'hi' }, url: 'https://danromero.org' },
              followerCount: 10,
              followingCount: 2,
              pfp: { url: 'https://example.com/p.png' },
            },
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes('fosstodon.org')) {
      return new Response(
        JSON.stringify({
          acct: 'janedoe',
          display_name: 'Jane Doe',
          note: '<p>builder</p>',
          created_at: '2020-01-02T00:00:00.000Z',
          followers_count: 5,
          following_count: 6,
          statuses_count: 7,
        }),
        { status: 200 }
      );
    }
    if (url.includes('quora.com')) return new Response('blocked', { status: 403 });
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  const hits = await sweepUsernameSites('janedoe', {
    fetchImpl,
    onlySites: ['Rarible', 'Farcaster', 'Fosstodon', 'Quora'],
    now: new Date('2026-01-15T00:00:00Z'),
  });
  const by = new Map(hits.map((h) => [h.platform, h]));
  assert.equal(by.get('Rarible')?.status, 'not_found');
  assert.equal(by.get('Farcaster')?.status, 'found');
  assert.equal(by.get('Farcaster')?.displayName, 'Dan Romero');
  assert.deepEqual(by.get('Farcaster')?.outboundLinks, ['https://danromero.org']);
  assert.equal(by.get('Fosstodon')?.displayName, 'Jane Doe');
  assert.equal(by.get('Fosstodon')?.createdAt, '2020-01-02T00:00:00.000Z');
  assert.equal(by.get('Fosstodon')?.publicMetrics?.posts, 7);
  assert.equal(by.get('Quora')?.status, 'unknown'); // bot-wall, not a guess
});

test('authorMatchesName is strict about namesakes', () => {
  assert.equal(authorMatchesName('Linus Torvalds', 'Linus Torvalds'), true);
  assert.equal(authorMatchesName('Torvalds, Linus', 'Linus Torvalds'), true);
  assert.equal(authorMatchesName('L. Torvalds', 'Linus Torvalds'), true);
  assert.equal(authorMatchesName('Lan Torvalds', 'Linus Torvalds'), false);
  assert.equal(authorMatchesName('Elon Musk', 'Linus Torvalds'), false);
  assert.equal(authorMatchesName('Torvalds', 'Linus Torvalds'), false);
});

test('academic parsers: exact-author works become hits + dated events', () => {
  const crossref = parseCrossrefWorks(
    {
      message: {
        items: [
          {
            title: ['The Linux edge'],
            author: [{ given: 'Linus', family: 'Torvalds' }],
            published: { 'date-parts': [[1999, 4]] },
            DOI: '10.1145/299157.299165',
            type: 'journal-article',
          },
          {
            title: ['Someone else'],
            author: [{ given: 'Gabor', family: 'Csardi' }],
            published: { 'date-parts': [[2020]] },
            DOI: '10.1/x',
          },
        ],
      },
    },
    'Linus Torvalds'
  );
  assert.equal(crossref.hits.length, 1);
  assert.equal(crossref.timelineEvents[0].date, '1999-04-01');
  assert.equal(crossref.timelineEvents[0].precision, 'month');
  assert.equal(crossref.timelineEvents[0].source, 'Crossref');

  const arxiv = parseArxivAtom(
    `<feed><entry><id>http://arxiv.org/abs/2401.00001v1</id><title>Deep Nets</title>` +
      `<published>2024-01-02T00:00:00Z</published>` +
      `<author><name>Yann LeCun</name></author></entry></feed>`,
    'Yann LeCun'
  );
  assert.equal(arxiv.hits[0].url, 'http://arxiv.org/abs/2401.00001v1');
  assert.equal(arxiv.timelineEvents[0].precision, 'day');

  const europe = parseEuropePmc(
    {
      resultList: {
        result: [
          {
            id: '123',
            source: 'MED',
            title: 'A study',
            authorString: 'Doe J, Smith A',
            firstPublicationDate: '2021-05-06',
          },
        ],
      },
    },
    'Jane Doe'
  );
  assert.equal(europe.hits.length, 1);
  assert.equal(europe.timelineEvents[0].date, '2021-05-06');

  const pubmed = parsePubMedSummary(
    {
      result: {
        uids: ['42'],
        '42': { title: 'Clinical thing', pubdate: '2019 Mar', authors: [{ name: 'Doe J' }] },
      },
    },
    'Jane Doe'
  );
  assert.equal(pubmed.timelineEvents[0].precision, 'year');

  const openAlex = parseOpenAlexWorks(
    {
      results: [
        {
          id: 'https://openalex.org/W1',
          title: 'Work',
          publication_date: '2018-02-03',
          cited_by_count: 9,
          authorships: [{ author: { display_name: 'Jane Doe' } }],
        },
      ],
    },
    'Jane Doe'
  );
  assert.equal(openAlex.hits.length, 1);

  const s2 = parseSemanticScholarPapers(
    { data: [{ paperId: 'abc', title: 'Paper', year: 2017, authors: [{ name: 'Jane Doe' }], citationCount: 3 }] },
    'Jane Doe'
  );
  assert.equal(s2.timelineEvents[0].date, '2017-01-01');
});

test('ORCID: exact-name only, employments dated', () => {
  const hits = parseOrcidExpanded(
    {
      'expanded-result': [
        {
          'orcid-id': '0000-0002-1825-0097',
          'given-names': 'Jane',
          'family-names': 'Doe',
          'institution-name': ['Example University'],
        },
        {
          'orcid-id': '0000-0002-1232-7356',
          'given-names': 'Janet',
          'family-names': 'Doe',
          'institution-name': [],
        },
      ],
    },
    'Jane Doe'
  );
  assert.equal(hits.length, 1);
  assert.match(hits[0].snippet, /Example University/);

  const events = parseOrcidEmployments(
    {
      'affiliation-group': [
        {
          summaries: [
            {
              'employment-summary': {
                organization: { name: 'Example University' },
                'role-title': 'Professor',
                'start-date': { year: { value: '2015' }, month: { value: '09' }, day: null },
              },
            },
          ],
        },
      ],
    },
    '0000-0002-1825-0097'
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].date, '2015-09-01');
  assert.equal(events[0].precision, 'month');
  assert.match(events[0].label, /Professor at Example University/);
});

test('patents / SEC / USAspending parsers with provenance labels', () => {
  const patents = parsePatentsView(
    {
      patents: [
        {
          patent_id: '1234567',
          patent_title: 'Widget',
          patent_date: '2001-02-03',
          inventors: [{ inventor_name_first: 'Elon', inventor_name_last: 'Musk' }],
        },
        {
          patent_id: '7654321',
          patent_title: 'Other',
          patent_date: '2002-01-01',
          inventors: [{ inventor_name_first: 'Someone', inventor_name_last: 'Else' }],
        },
      ],
    },
    'Elon Musk'
  );
  assert.equal(patents.hits.length, 1);
  assert.equal(patents.timelineEvents[0].importance, 56);

  const sec = parseSecEdgar(
    {
      hits: {
        hits: [
          {
            _source: {
              display_names: ['Tesla, Inc. (TSLA)'],
              form: '10-K',
              file_date: '2025-01-30',
              adsh: '0001628280-25-003063',
              ciks: ['0001318605'],
            },
          },
        ],
      },
    },
    'Elon Musk'
  );
  assert.equal(sec.hits.length, 1);
  assert.match(sec.hits[0].url, /sec\.gov\/Archives\/edgar\/data\/1318605\//);
  assert.match(sec.hits[0].snippet, /not proof of role/);

  const spending = parseUsaSpendingRecipients(
    { results: [{ id: 'abc', name: 'DOE JANE LLC' }, { id: 'def', name: 'ACME CORP' }] },
    'Jane Doe'
  );
  assert.equal(spending.length, 1);
});

test('creative parsers: MusicBrainz / Open Library / Archive media', () => {
  const mb = parseMusicBrainzArtists(
    {
      artists: [
        {
          id: 'mbid-1',
          name: 'Jane Doe',
          type: 'Person',
          score: 100,
          'life-span': { begin: '2005' },
        },
        { id: 'mbid-2', name: 'Jane Doe Band', type: 'Group', score: 95, 'life-span': {} },
      ],
    },
    'Jane Doe'
  );
  assert.equal(mb.hits.length, 1);
  assert.equal(mb.timelineEvents[0].date, '2005-01-01');
  assert.equal(mb.timelineEvents[0].precision, 'year');

  const ol = parseOpenLibraryAuthors(
    { docs: [{ key: 'OL123A', name: 'Jane Doe', top_work: 'A Book', work_count: 4 }] },
    'Jane Doe'
  );
  assert.equal(ol[0].url, 'https://openlibrary.org/authors/OL123A');

  const archive = parseArchiveMedia(
    {
      response: {
        docs: [
          { identifier: 'item1', title: 'Talk', date: '2020-03-04T00:00:00Z', mediatype: 'audio' },
        ],
      },
    },
    'Jane Doe'
  );
  assert.equal(archive.hits.length, 1);
  assert.equal(archive.timelineEvents[0].source, 'Internet Archive');
});

test('news/gov parsers: GDELT, Federal Register, CourtListener labeling', () => {
  const gdelt = parseGdeltArticles(
    {
      articles: [
        {
          title: 'Doe does thing',
          url: 'https://news.example/story',
          domain: 'news.example',
          seendate: '20261201T120000Z',
        },
      ],
    },
    'Jane Doe'
  );
  assert.equal(gdelt.hits[0].publishedDate, '2026-12-01');
  assert.equal(gdelt.timelineEvents[0].importance, 30);

  const fr = parseFederalRegister(
    {
      results: [
        {
          title: 'A Notice',
          type: 'Notice',
          html_url: 'https://www.federalregister.gov/documents/2026/01/01/x',
          publication_date: '2026-01-01',
        },
        { title: 'Evil', html_url: 'https://evil.example/x', publication_date: '2026-01-01' },
      ],
    },
    'Jane Doe'
  );
  assert.equal(fr.hits.length, 1);

  const court = parseCourtListenerOpinions(
    {
      results: [
        {
          caseName: 'Doe v. Roe',
          absolute_url: '/opinion/1/doe-v-roe/',
          dateFiled: '2024-06-07',
          court: 'ca9',
        },
      ],
    },
    'Jane Doe'
  );
  assert.equal(court.hits.length, 1);
  assert.match(court.hits[0].snippet, /does not mean the person was a party/);
});

test('ENS parse + lookup with fixture fetch', async () => {
  const hit = parseEnsRecord(
    {
      address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045',
      ens: 'vitalik.eth',
      description: 'builder',
      url: 'https://vitalik.ca',
      github: 'vbuterin',
      twitter: 'VitalikButerin',
      avatar_url: 'https://example.com/a.png',
    },
    'vitalik',
    '2026-01-15T00:00:00Z'
  );
  assert.equal(hit?.status, 'found');
  assert.deepEqual(hit?.outboundLinks, [
    'https://vitalik.ca',
    'https://github.com/vbuterin',
    'https://x.com/VitalikButerin',
  ]);
  assert.equal(parseEnsRecord({ address: 'nope' }, 'x', '2026-01-15T00:00:00Z'), null);

  const fetchImpl = (async () =>
    new Response(JSON.stringify({ address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', ens: 'vitalik.eth' }), {
      status: 200,
    })) as typeof fetch;
  const looked = await lookupEnsName('vitalik', { fetchImpl });
  assert.equal(looked?.platform, 'ENS');
  assert.equal(await lookupEnsName('bad handle!', { fetchImpl }), null);
});

test('sports enrichment parsers + merge fills gaps only', async () => {
  const steam = parseSteamProfileXml(
    '<profile><steamID64>76561197960287930</steamID64><steamID><![CDATA[Rabscuttle]]></steamID>' +
      '<memberSince>September 12, 2003</memberSince>' +
      '<avatarFull><![CDATA[https://example.com/full.jpg]]></avatarFull></profile>'
  );
  assert.equal(steam.displayName, 'Rabscuttle');
  assert.match(steam.createdAt || '', /^2003-09-12/);

  const leetcode = parseLeetCodeProfile(
    {
      data: {
        matchedUser: {
          username: 'neal_wu',
          profile: { realName: 'Neal Wu', aboutMe: '' },
          submitStats: { acSubmissionNum: [{ count: 253 }, { count: 60 }] },
        },
      },
    },
    'neal_wu'
  );
  assert.equal(leetcode.displayName, 'Neal Wu');
  assert.equal(leetcode.publicMetrics?.problemsSolved, 253);
  assert.deepEqual(parseLeetCodeProfile({ data: { matchedUser: null } }, 'neal_wu'), {});

  const chess = parseChessComStats({
    chess_rapid: { last: { rating: 2838 } },
    chess_blitz: { last: { rating: 2900 } },
  });
  assert.equal(chess.publicMetrics?.rapidRating, 2838);

  const base: UsernamePivotHit = {
    platform: 'Chess.com',
    handle: 'hikaru',
    url: 'https://www.chess.com/member/hikaru',
    status: 'found',
    displayName: 'Hikaru Nakamura',
    checkedAt: '2026-01-15T00:00:00Z',
  };
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ chess_rapid: { last: { rating: 2838 } } }), {
      status: 200,
    })) as typeof fetch;
  const [enriched] = await enrichSportsProfiles([base], { fetchImpl });
  assert.equal(enriched.displayName, 'Hikaru Nakamura');
  assert.equal(enriched.publicMetrics?.rapidRating, 2838);
  // Not-found hits are never enriched into existence.
  const [untouched] = await enrichSportsProfiles(
    [{ ...base, status: 'not_found' }],
    { fetchImpl }
  );
  assert.equal(untouched.publicMetrics, undefined);
});

test('extended runner merges sources, caps, and degrades on failures', async () => {
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('api.crossref.org')) {
      return new Response(
        JSON.stringify({
          message: {
            items: [
              {
                title: ['Paper'],
                author: [{ given: 'Jane', family: 'Doe' }],
                published: { 'date-parts': [[2020, 1, 2]] },
                DOI: '10.1/abc',
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes('musicbrainz.org')) {
      return new Response(
        JSON.stringify({
          artists: [{ id: 'm1', name: 'Jane Doe', type: 'Person', score: 100, 'life-span': { begin: '2010' } }],
        }),
        { status: 200 }
      );
    }
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  const result = await lookupExtendedNameSources('Jane Doe', { fetchImpl, timeoutMs: 1000 });
  const engines = result.hits.map((h) => h.engine);
  assert.ok(engines.includes('Crossref API'));
  assert.ok(engines.includes('MusicBrainz API'));
  assert.ok(result.timelineEvents.length >= 2);
  // Importance ordering: Crossref (55) before lower-importance sources.
  assert.ok((result.hits[0].importance ?? 0) >= (result.hits[result.hits.length - 1].importance ?? 0));
});

test('extended platform queries cover key-gated platforms via search only', () => {
  const queries = buildExtendedPlatformQueries('Jane Doe');
  assert.equal(queries.length, 2);
  const joined = queries.join(' ');
  for (const site of ['scholar.google.com', 'crunchbase.com', 'open.spotify.com', 'strava.com', 'discogs.com', 'archive.ph']) {
    assert.ok(joined.includes(site), site);
  }
  assert.deepEqual(buildExtendedPlatformQueries('x'), []);
});

test('source distribution buckets for new families', () => {
  assert.equal(classifySourceCategory('https://doi.org/10.1/x', 'doi.org'), 'Academic / Research');
  assert.equal(classifySourceCategory('https://www.sec.gov/Archives/x', 'sec.gov'), 'Business / Legal / Gov');
  assert.equal(classifySourceCategory('https://musicbrainz.org/artist/x', 'musicbrainz.org'), 'Creative / Media');
  assert.equal(classifySourceCategory('https://fosstodon.org/@jane', 'fosstodon.org'), 'Social / Profiles');
  assert.equal(classifySourceCategory('https://en.wikipedia.org/wiki/Jane', 'en.wikipedia.org'), 'Reference / Wiki');
});
