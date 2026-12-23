import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countDescriptionWords,
  detectSearchIntentProfile,
  executeMultiEngineDescriptionSerpSearch,
  formatOutgoingQueryForEngine,
  isAdultVideoOrPerformerDomain,
  isEncyclopediaOrBioUrl,
  isForbiddenOrBlockedSearchUrl,
  isSearchEngineOrProviderName,
  parseGoogleVideosSerpResponse,
  parseGoogleWebSerpResponse,
  parseYandexWebSerpResponse,
  scoreAndFilterDescriptionResults,
  stripSearchEngineNamesFromList,
  synthesizeDescriptionSubjectDossier,
} from './descriptionSearch';
import {
  DEFAULT_SEARXNG_INSTANCE_URL,
  isNoisySepiaOrPeerTubeMirrorUrl,
  parseSearxngSearchResponse,
} from './searxngProvider';
import {
  enrichMissingThumbnails,
  EnrichableSearchResult,
  isGenericPlaceholderOrLoginWallThumbnail,
  isTinyOrBlurryLowResThumbnail,
  normalizeTitleForDedup,
  rankAndFilterResults,
} from './resultEnricher';
import {
  getTargetPlatformsSummaryForCategory,
  UNFILTERED_PENALIZED_SPORTS_AND_NEWS_DOMAINS,
} from './intentRouter';
import {
  filterVisualMatchesForSafeMode,
  PERSONTRACE_GENERIC_ERROR_MESSAGE,
  PERSONTRACE_RATE_LIMIT_MESSAGE,
  PERSONTRACE_UNAVAILABLE_MESSAGE,
  runQaFusionPipeline,
  sanitizeServerErrorMessage,
} from './qaEngine';
import {
  fetchDirectDuckDuckGoWeb,
  fetchDirectRedditSearch,
  fetchYouTubeDataApiVideos,
} from './freeProviders';
import { querySerpApiVisualEnginesForSingleFrame } from './serpApiEngine';
import { serperWebSearch, serperVideoSearch } from './serperProvider';

test('formatOutgoingQueryForEngine sanitizes queries and handles encyclopedia exclusion strictly in post-processing', () => {
  const gvQuery = formatOutgoingQueryForEngine({
    baseQuery: 'Doctor Doom mask reveal trailer',
    engine: 'google_videos',
    excludeEncyclopedia: true,
  });
  assert.equal(
    gvQuery,
    'Doctor Doom mask reveal trailer'
  );

  const unfilteredQuery = formatOutgoingQueryForEngine({
    baseQuery: 'Doctor Doom mask reveal trailer',
    engine: 'google_videos',
    excludeEncyclopedia: false,
  });
  assert.equal(unfilteredQuery, 'Doctor Doom mask reveal trailer');

  assert.equal(isEncyclopediaOrBioUrl('https://en.wikipedia.org/wiki/Doctor_Doom'), true);
  assert.equal(isEncyclopediaOrBioUrl('https://commons.wikimedia.org/wiki/File:Doom.jpg'), true);
  assert.equal(isEncyclopediaOrBioUrl('https://www.imdb.com/title/tt123456/'), true);
  assert.equal(isEncyclopediaOrBioUrl('https://www.youtube.com/watch?v=abc123'), false);
});

test('parseGoogleVideosSerpResponse extracts video thumbnails, durations, platforms, and filters out Wikipedia/IMDb when excludeEncyclopedia is true', () => {
  const payload = {
    video_results: [
      {
        position: 1,
        title: 'Marvel Studios Avengers: Doomsday — Official Teaser Clip',
        link: 'https://www.youtube.com/watch?v=doomsday99',
        thumbnail: 'https://i.ytimg.com/vi/doomsday99/hqdefault.jpg',
        duration: '2:31',
        date: '2 days ago',
        source: 'YouTube',
        channel: 'Marvel Entertainment',
        snippet: 'Official 4K teaser trailer reveal of Doctor Doom.',
      },
      {
        position: 2,
        title: 'Robert Downey Jr. — Wikipedia',
        link: 'https://en.wikipedia.org/wiki/Robert_Downey_Jr.',
        snippet: 'Wikipedia biography article.',
      },
    ],
  };

  const results = parseGoogleVideosSerpResponse(payload, 'avengers doomsday clip', true);
  assert.equal(results.length, 1);
  assert.equal(results[0].title, 'Marvel Studios Avengers: Doomsday — Official Teaser Clip');
  assert.equal(results[0].duration, '2:31');
  assert.equal(results[0].platform, 'YouTube');
  assert.equal(results[0].channelOrAuthor, 'Marvel Entertainment');
  assert.equal(results[0].isVideo, true);
});

test('parseGoogleWebSerpResponse and parseYandexWebSerpResponse parse web and video results accurately', () => {
  const googleWebPayload = {
    inline_videos: [
      {
        title: 'Interstellar Gargantua Slingshot Scene 4K',
        link: 'https://www.youtube.com/watch?v=gargantua4k',
        thumbnail: 'https://i.ytimg.com/vi/gargantua4k/hqdefault.jpg',
        duration: '4:12',
        channel: 'Apex Clips',
      },
    ],
    organic_results: [
      {
        position: 1,
        title: 'Relativistic Gravitational Lensing Breakdown — Reddit',
        link: 'https://www.reddit.com/r/movies/comments/interstellar_gargantua_scene/',
        snippet: 'Full scene breakdown and IMAX 70mm frame comparison.',
      },
      {
        position: 2,
        title: 'Interstellar (2014) - IMDb',
        link: 'https://www.imdb.com/title/tt0816692/',
        snippet: 'IMDb cast and crew page.',
      },
    ],
  };

  const gwResults = parseGoogleWebSerpResponse(googleWebPayload, 'interstellar gargantua scene', true);
  assert.equal(gwResults.length, 2);
  assert.equal(gwResults[0].duration, '4:12');
  assert.equal(gwResults[1].platform, 'Reddit');

  const yandexPayload = {
    organic_results: [
      {
        position: 1,
        title: 'Endurance Slingshot Clip — Vimeo Staff Pick',
        link: 'https://vimeo.com/99887766',
        snippet: 'Original HD clip upload on Vimeo.',
      },
    ],
  };

  const ywResults = parseYandexWebSerpResponse(yandexPayload, 'interstellar slingshot clip', true);
  assert.equal(ywResults.length, 1);
  assert.equal(ywResults[0].platform, 'Vimeo');
  assert.equal(ywResults[0].engine, 'yandex');
  assert.equal(ywResults[0].isVideo, true);
});

test('executeMultiEngineDescriptionSerpSearch defaults to all engines in parallel and filters out dailymotion.com', async () => {
  const calledUrls: string[] = [];

  const mockFetch = (async (input: RequestInfo | URL) => {
    const urlStr = String(input);
    calledUrls.push(urlStr);

    if (urlStr.includes('engine=google_videos')) {
      return new Response(
        JSON.stringify({
          video_results: [
            {
              position: 1,
              title: 'Cybertruck Stainless Steel Gull Wing Concept Video',
              link: 'https://www.youtube.com/watch?v=video111',
              thumbnail: 'https://i.ytimg.com/vi/video111/hqdefault.jpg',
              duration: '3:45',
              date: 'Oct 2025',
              source: 'YouTube',
              channel: 'AutoVision',
              snippet: 'Direct video walkaround of the stainless steel gull-wing car.',
            },
            {
              position: 2,
              title: 'Broken Dailymotion Car Clip',
              link: 'https://www.dailymotion.com/video/x8abcde',
              thumbnail: 'https://www.dailymotion.com/thumbnail/video/x8abcde',
              duration: '1:15',
              source: 'Dailymotion',
              snippet: 'Dailymotion video that returns Forbidden.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.includes('engine=google&')) {
      return new Response(
        JSON.stringify({
          organic_results: [
            {
              position: 1,
              title: 'DeLorean DMC-12 Gull-Wing Doors Restoration Thread',
              link: 'https://www.reddit.com/r/cars/comments/dmc12_restoration/',
              snippet: 'Community video and build thread for stainless steel gull wing doors.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.includes('engine=yandex')) {
      return new Response(
        JSON.stringify({
          organic_results: [
            {
              position: 1,
              title: 'DMC-12 Time Machine Scene Clip — TikTok',
              link: 'https://www.tiktok.com/@cinema/video/778899',
              snippet: 'Viral TikTok clip of the stainless-steel gull-wing car.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  assert.ok(countDescriptionWords('stainless steel car gull wing doors') <= 6);

  // Omit engineMode to verify default is 'all'
  const outcome = await executeMultiEngineDescriptionSerpSearch({
    description: 'stainless steel car gull wing doors',
    safeSearchOff: true,
    excludeEncyclopedia: true,
    apiKey: 'test_serpapi_key_999',
    fetchImpl: mockFetch,
  });

  assert.equal(outcome.serpapiStatus.engine, 'all');
  assert.equal(outcome.serpapiStatus.configured, true);
  assert.equal(outcome.serpapiStatus.called, true);
  assert.equal(outcome.serpapiStatus.callsMade, 3);
  assert.equal(outcome.serpapiStatus.totalResults, 3);
  assert.equal(outcome.results[0].duration, '3:45');
  assert.equal(outcome.results[0].platform, 'YouTube');
  // Verify dailymotion.com result was filtered out completely
  assert.equal(
    outcome.results.some((r) => r.url.includes('dailymotion.com')),
    false
  );

  // Verify safe=off was sent to Google engines
  const gvCall = calledUrls.find((u) => u.includes('engine=google_videos')) || '';
  assert.ok(gvCall.includes('safe=off'));

  // Verify Yandex received text=...
  const yandexCall = calledUrls.find((u) => u.includes('engine=yandex')) || '';
  assert.ok(yandexCall.includes('text='));

  // Verify the synthesized subject forensic dossier includes full provenance, webIntelligence, and contentAutoTags
  assert.ok(outcome.report.likelyTitle.length > 0);
  assert.ok(outcome.report.likelyCreatorOrSource.length > 0);
  assert.ok((outcome.report.authenticityAssessment || '').length > 15);
  assert.ok(outcome.report.webIntelligence);
  assert.equal(outcome.report.webIntelligence.crossPlatformFootprint.length, 4);
  assert.ok(outcome.report.contentAutoTags);
});

test('detectSearchIntentProfile and scoreAndFilterDescriptionResults gear adult actress queries toward adult video sites and filter irrelevant noise', () => {
  assert.equal(isForbiddenOrBlockedSearchUrl('https://www.dailymotion.com/video/x123'), true);
  assert.equal(isForbiddenOrBlockedSearchUrl('https://dai.ly/x123'), true);
  assert.equal(isForbiddenOrBlockedSearchUrl('https://www.youtube.com/watch?v=123'), false);

  assert.equal(isAdultVideoOrPerformerDomain('https://www.pornhub.com/view_video.php?viewkey=123'), true);
  assert.equal(isAdultVideoOrPerformerDomain('https://www.xvideos.com/video123/scene'), true);
  assert.equal(isAdultVideoOrPerformerDomain('https://www.iafd.com/person.rme/id=test'), true);
  assert.equal(isAdultVideoOrPerformerDomain('https://www.boobpedia.com/boobs/Example'), true);

  // With Global Safe Mode ON (safeSearchOff: false), adult performer terms MUST NOT auto-disable SafeSearch or emit adult site queries
  const safeModeOnProfile = detectSearchIntentProfile({
    description: 'adult actress with blonde hair in a Vixen poolside scene',
    safeSearchOff: false,
  });
  assert.equal(safeModeOnProfile.autoSafeSearchOff, false);
  assert.equal(safeModeOnProfile.effectiveSafeSearchOff, false);
  assert.equal(
    safeModeOnProfile.gearedQueries.some((q) =>
      /pornhub|xvideos|xhamster|spankbang|iafd|freeones/i.test(q)
    ),
    false
  );

  // With Global Safe Mode OFF in Studio Settings (safeSearchOff: true), natural unfiltered routing activates
  const intentProfile = detectSearchIntentProfile({
    description: 'adult actress with blonde hair in a Vixen poolside scene',
    safeSearchOff: true,
  });

  assert.equal(intentProfile.intent, 'adult_performer_or_video');
  assert.equal(intentProfile.autoSafeSearchOff, true);
  assert.equal(intentProfile.effectiveSafeSearchOff, true);
  assert.ok(
    intentProfile.gearedQueries.some((q) =>
      /pornhub|xvideos|xhamster|spankbang|iafd|freeones|porn/i.test(q)
    )
  );

  const scoredOutcome = scoreAndFilterDescriptionResults({
    description: 'adult actress Eva Elfie poolside scene',
    intentProfile,
    items: [
      {
        id: 'irrelevant_1',
        position: 1,
        title: 'Quarterly Municipal Water Tariff Report 2024',
        url: 'https://www.citywaterboard.gov/reports/2024',
        normalizedUrl: 'citywaterboard.gov/reports/2024',
        domain: 'citywaterboard.gov',
        platform: 'citywaterboard.gov',
        engine: 'google',
        isVideo: false,
        snippet: 'Annual summary of municipal plumbing regulations and water rates.',
        queryExecuted: 'eva elfie',
      },
      {
        id: 'forbidden_dm',
        position: 2,
        title: 'Eva Elfie Poolside Clip — Dailymotion',
        url: 'https://www.dailymotion.com/video/x9999',
        normalizedUrl: 'dailymotion.com/video/x9999',
        domain: 'dailymotion.com',
        platform: 'Dailymotion',
        engine: 'google_videos',
        isVideo: true,
        snippet: 'Dailymotion clip that returns 403 Forbidden.',
        queryExecuted: 'eva elfie',
      },
      {
        id: 'adult_1',
        position: 3,
        title: 'Eva Elfie — Poolside Vacation Full Scene Video | Pornhub',
        url: 'https://www.pornhub.com/view_video.php?viewkey=ph654321',
        normalizedUrl: 'pornhub.com/view_video.php?viewkey=ph654321',
        domain: 'pornhub.com',
        platform: 'Pornhub',
        engine: 'google_videos',
        isVideo: true,
        duration: '24:15',
        thumbnail: 'https://ci.phncdn.com/videos/202405/eva_elfie_1080p.jpg',
        snippet: 'Watch adult actress Eva Elfie in her full HD poolside scene.',
        queryExecuted: 'eva elfie porn video scene',
      },
      {
        id: 'adult_2',
        position: 4,
        title: 'Eva Elfie Performer Filmography & Scene Index — IAFD',
        url: 'https://www.iafd.com/person.rme/perfid=evaelfie/gender=f/eva-elfie.htm',
        normalizedUrl: 'iafd.com/person.rme/perfid=evaelfie',
        domain: 'iafd.com',
        platform: 'IAFD',
        engine: 'google',
        isVideo: false,
        snippet: 'Complete adult actress filmography, studio scenes, and credits for Eva Elfie.',
        queryExecuted: 'eva elfie pornhub xvideos xhamster iafd',
      },
    ],
  });

  // Verify dailymotion.com and completely irrelevant municipal water report were filtered out
  assert.equal(scoredOutcome.results.length, 2);
  assert.equal(scoredOutcome.irrelevantFilteredCount, 1);
  assert.equal(scoredOutcome.results[0].platform, 'Pornhub');
  assert.equal(scoredOutcome.results[0].intentMatched, true);
  assert.equal(scoredOutcome.results[1].platform, 'IAFD');
  assert.equal(scoredOutcome.results[1].intentMatched, true);
});

test('Bug 1: kills sepiasearch / PeerTube mirror spam, enforces 100% coverage for 2-word queries, and deduplicates by normalized title', () => {
  assert.equal(DEFAULT_SEARXNG_INSTANCE_URL, 'https://my-searxng-w0oz.onrender.com');
  assert.equal(isNoisySepiaOrPeerTubeMirrorUrl('https://p.eertu.be/w/p/abc123'), true);
  assert.equal(isNoisySepiaOrPeerTubeMirrorUrl('https://peertube.be/videos/watch/d8a64234-1234-5678-9abc-def012345678'), true);
  assert.equal(isNoisySepiaOrPeerTubeMirrorUrl('https://sepiasearch.org/search?search=test'), true);
  assert.equal(isNoisySepiaOrPeerTubeMirrorUrl('https://www.youtube.com/watch?v=abc123'), false);

  // Verify parseSearxngSearchResponse drops sepiasearch and PeerTube mirrors automatically
  const searxParsed = parseSearxngSearchResponse(
    {
      results: [
        {
          title: 'DEE VEE DEE — Off-Topic PeerTube Mirror 1',
          url: 'https://p.eertu.be/videos/watch/11111111-2222-3333-4444-555555555555',
          engine: 'sepiasearch',
          engines: ['sepiasearch'],
          content: 'Random PeerTube upload matching only the word Dee.',
        },
        {
          title: 'Sophie Dee Official Interview Clip',
          url: 'https://www.youtube.com/watch?v=sophiedee1',
          engine: 'google videos',
          engines: ['google videos', 'sepiasearch'],
          content: 'Full interview with Sophie Dee in Los Angeles.',
        },
      ],
    },
    {
      category: 'videos',
      excludeEncyclopedia: true,
    }
  );

  assert.equal(searxParsed.results.length, 1);
  assert.equal(searxParsed.results[0].url, 'https://www.youtube.com/watch?v=sophiedee1');
  assert.equal(searxParsed.results[0].engines?.includes('sepiasearch'), false);
  assert.equal(searxParsed.matchedEngines.includes('sepiasearch'), false);

  // Verify rankAndFilterResults enforces coverage === 1.0 for 2-word queries and deduplicates identical titles across mirror domains
  assert.equal(
    normalizeTitleForDedup('Sophie Dee Exclusive Scene - Pornhub'),
    normalizeTitleForDedup('Sophie Dee Exclusive Scene | XVideos')
  );

  const ranked = rankAndFilterResults(
    [
      {
        title: 'Tweedle Dee and Tweedle Dum Cartoon Clip',
        url: 'https://www.youtube.com/watch?v=tweedle1',
        domain: 'youtube.com',
        snippet: 'Classic cartoon clip with Tweedle Dee.',
      },
      {
        title: 'DEE VEE DEE — Retro DVD Collection',
        url: 'https://vimeo.com/9182736',
        domain: 'vimeo.com',
        snippet: 'A video about DEE VEE DEE discs.',
      },
      {
        title: 'Sophie Dee Exclusive Poolside Scene - Pornhub',
        url: 'https://www.pornhub.com/view_video.php?viewkey=ph111',
        domain: 'pornhub.com',
        snippet: 'Watch Sophie Dee in full HD.',
      },
      {
        title: 'Sophie Dee Exclusive Poolside Scene | XVideos',
        url: 'https://www.xvideos.com/video999/sophie_dee_mirror',
        domain: 'xvideos.com',
        snippet: 'Watch Sophie Dee in full HD mirror.',
      },
    ],
    'Sophie Dee',
    {
      mode: 'video',
      category: 'unfiltered',
      strictMatch: true,
    }
  );

  // Single-word matches ("Tweedle Dee", "DEE VEE DEE") must be dropped for 2-word query "Sophie Dee",
  // and the duplicate mirror title must be deduplicated down to 1 result
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].domain, 'pornhub.com');
});

test('Bug 2: unfiltered mode demotes sports/mainstream-news collision domains by -40 and only awards Matched Intent to actual boosted adult domains', () => {
  assert.ok(UNFILTERED_PENALIZED_SPORTS_AND_NEWS_DOMAINS.includes('espn.com'));
  assert.ok(UNFILTERED_PENALIZED_SPORTS_AND_NEWS_DOMAINS.includes('utsports.com'));
  assert.ok(UNFILTERED_PENALIZED_SPORTS_AND_NEWS_DOMAINS.includes('britannica.com'));

  const ranked = rankAndFilterResults<EnrichableSearchResult>(
    [
      {
        title: 'Dee Beckwith — Tennessee Volunteers Football Roster | UTSports',
        url: 'https://utsports.com/sports/football/roster/dee-beckwith/12345',
        domain: 'utsports.com',
        snippet: 'Dee Beckwith bio and stats on UTSports.',
      },
      {
        title: 'Dee Beckwith Highlight Clip — YouTube',
        url: 'https://www.youtube.com/watch?v=deebeckwith1',
        domain: 'youtube.com',
        snippet: 'Dee Beckwith video clip on YouTube.',
      },
      {
        title: 'Dee Beckwith Scene Profile — IAFD',
        url: 'https://www.iafd.com/person.rme/perfid=deebeckwith',
        domain: 'iafd.com',
        snippet: 'Dee Beckwith performer profile on IAFD.',
      },
    ],
    'Dee Beckwith',
    {
      mode: 'video',
      category: 'unfiltered',
      strictMatch: true,
    }
  );

  const iafdItem = ranked.find((r) => r.domain === 'iafd.com');
  const ytItem = ranked.find((r) => r.domain === 'youtube.com');
  const utsportsItem = ranked.find((r) => r.domain === 'utsports.com');

  assert.ok(iafdItem);
  assert.ok(ytItem);
  assert.ok(utsportsItem);

  // Only IAFD (actual unfiltered boosted domain) gets intentMatched: true; YouTube and UTSports do NOT
  assert.equal(iafdItem.intentMatched, true);
  assert.equal(ytItem.intentMatched, false);
  assert.equal(utsportsItem.intentMatched, false);
  assert.ok((iafdItem.relevanceScore || 0) > (ytItem.relevanceScore || 0));
  assert.ok((ytItem.relevanceScore || 0) > (utsportsItem.relevanceScore || 0));

  // Verify dynamic subtitle per category
  assert.ok(getTargetPlatformsSummaryForCategory('unfiltered').includes('Pornhub'));
  assert.ok(getTargetPlatformsSummaryForCategory('anime').includes('Crunchyroll'));
  assert.ok(getTargetPlatformsSummaryForCategory('general').includes('YouTube'));
});

test('Bug 3: strips search engine and provider names from Subject Forensic Dossier entities, subjects, and cast', async () => {
  assert.equal(isSearchEngineOrProviderName('google cse'), true);
  assert.equal(isSearchEngineOrProviderName('google videos'), true);
  assert.equal(isSearchEngineOrProviderName('bing videos'), true);
  assert.equal(isSearchEngineOrProviderName('brave.videos'), true);
  assert.equal(isSearchEngineOrProviderName('sepiasearch'), true);
  assert.equal(isSearchEngineOrProviderName('searxng'), true);
  assert.equal(isSearchEngineOrProviderName('duckduckgo'), true);
  assert.equal(isSearchEngineOrProviderName('yandex'), true);
  assert.equal(isSearchEngineOrProviderName('serper'), true);
  assert.equal(isSearchEngineOrProviderName('serpapi'), true);
  assert.equal(isSearchEngineOrProviderName('Sophie Dee'), false);

  const cleanedList = stripSearchEngineNamesFromList([
    'google cse',
    'bing videos',
    'brave.videos',
    'sepiasearch',
    'Sophie Dee',
    'Vixen Studio',
  ]);
  assert.deepEqual(cleanedList, ['Sophie Dee', 'Vixen Studio']);

  const dossier = await synthesizeDescriptionSubjectDossier({
    description: 'Sophie Dee interview clip',
    mergedResults: [
      {
        id: 'res_1',
        position: 1,
        title: 'Sophie Dee Exclusive Studio Interview',
        url: 'https://www.youtube.com/watch?v=sophiedee99',
        normalizedUrl: 'youtube.com/watch?v=sophiedee99',
        domain: 'youtube.com',
        platform: 'YouTube',
        channelOrAuthor: 'google cse',
        engine: 'google_videos',
        isVideo: true,
        snippet: 'Featuring Sophie Dee, google videos, bing videos, brave.videos, and sepiasearch.',
        queryExecuted: 'Sophie Dee interview clip',
      },
    ],
    executedQueries: ['Sophie Dee interview clip'],
    enginesToRun: ['google_videos', 'google'],
    matchedEngines: ['google videos', 'bing videos', 'brave.videos', 'sepiasearch'],
    providerLabel: 'SearXNG (0 credits)',
    excludeEncyclopedia: true,
    aiClient: null,
  });

  const allDossierEntities = [
    ...dossier.visibleTextAndLogos,
    ...dossier.visualClues.peopleOrCharacters,
    ...dossier.visualClues.locationsOrSettings,
    ...(dossier.webIntelligence?.castAndKeyCredits || []),
  ];

  for (const entity of allDossierEntities) {
    assert.equal(
      isSearchEngineOrProviderName(entity),
      false,
      `Expected search engine tag "${entity}" to be stripped from Subject Forensic Dossier`
    );
  }
});

test('Bug 4: rejects default/blank avatar silhouette thumbnail URLs while preserving valid YouTube hqdefault/maxresdefault thumbnails', () => {
  // Blank/default silhouette avatars must be rejected
  assert.equal(
    isGenericPlaceholderOrLoginWallThumbnail('https://cdn.example.com/images/default-avatar.png'),
    true
  );
  assert.equal(
    isGenericPlaceholderOrLoginWallThumbnail('https://cdn.example.com/users/blank_profile.jpg'),
    true
  );
  assert.equal(
    isGenericPlaceholderOrLoginWallThumbnail('https://cdn.example.com/assets/silhouette-male.svg'),
    true
  );
  assert.equal(
    isGenericPlaceholderOrLoginWallThumbnail('https://cdn.example.com/avatars/no-avatar.webp'),
    true
  );
  assert.equal(
    isGenericPlaceholderOrLoginWallThumbnail('https://cdn.example.com/img/nopicture_thumb.gif'),
    true
  );
  assert.equal(
    isGenericPlaceholderOrLoginWallThumbnail('https://cdn.example.com/user/missing_photo.png'),
    true
  );
  assert.equal(
    isGenericPlaceholderOrLoginWallThumbnail('https://cdn.example.com/user/anonymous-user.jpg'),
    true
  );

  // Standard YouTube video frame thumbnails must remain accepted
  assert.equal(
    isGenericPlaceholderOrLoginWallThumbnail('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'),
    false
  );
  assert.equal(
    isGenericPlaceholderOrLoginWallThumbnail('https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg'),
    false
  );
});

test('Deep Fan-Out, SearXNG pageno/time_range, SubjectCategory intent steering, and Domain Diversity Soft Cap work accurately', async () => {
  const { querySearxngInstance } = await import('./searxngProvider');
  const {
    buildDeepFanoutQueryPlan,
    executeDeepFanoutSearxngSearch,
    EXHAUSTED_FRESH_RESULTS_MESSAGE,
    resolveTimeRangeForRound,
  } = await import('./deepFanout');
  const { detectSearchIntent, packIntentRoutingEnvelope, unpackIntentRoutingEnvelope } =
    await import('./intentRouter');

  // 1. Verify SearXNG pagination (&pageno=...) and time_range (&time_range=...) parameters
  const capturedSearxUrls: string[] = [];
  const mockSearxFetch = (async (input: RequestInfo | URL) => {
    const u = String(input);
    capturedSearxUrls.push(u);
    return new Response(
      JSON.stringify({
        results: [
          {
            title: `Frieren Beyond Journey End Episode 10 Scene Clip Part ${capturedSearxUrls.length}`,
            url: `https://www.youtube.com/watch?v=frieren_${capturedSearxUrls.length}`,
            engine: 'google videos',
            content: 'Frieren anime scene episode clip.',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  await querySearxngInstance('Frieren episode 10', 'videos', {
    searxngUrl: 'https://my-searxng-w0oz.onrender.com',
    pageno: 3,
    timeRange: 'month',
    fetchImpl: mockSearxFetch,
  });

  assert.equal(capturedSearxUrls.length, 1);
  assert.ok(capturedSearxUrls[0].includes('pageno=3'));
  assert.ok(capturedSearxUrls[0].includes('time_range=month'));

  // 2. Verify timeRange rotation across rounds
  assert.equal(resolveTimeRangeForRound(1), '');
  assert.equal(resolveTimeRangeForRound(2), 'year');
  assert.equal(resolveTimeRangeForRound(3), 'month');
  assert.equal(resolveTimeRangeForRound(4), 'week');

  // 3. Verify Round 1 standard (2-3 sub-queries) vs deep (4-5 sub-queries)
  const round1StandardPlan = await buildDeepFanoutQueryPlan({
    rawQuery: 'Frieren Zoltraak',
    category: 'anime',
    searchDepth: 'standard',
    searchRound: 1,
  });
  assert.ok(round1StandardPlan.length >= 2 && round1StandardPlan.length <= 3);
  assert.ok(round1StandardPlan.some((t) => t.query.includes('anime scene')));

  const round1DeepUnfilteredPlan = await buildDeepFanoutQueryPlan({
    rawQuery: 'Sophie Dee',
    category: 'unfiltered',
    searchDepth: 'deep',
    searchRound: 1,
    customBoostDomains: { unfiltered: 'spankbang.com' },
  });
  assert.ok(round1DeepUnfilteredPlan.length >= 4 && round1DeepUnfilteredPlan.length <= 5);
  assert.ok(round1DeepUnfilteredPlan.some((t) => t.pageno === 2));
  assert.ok(round1DeepUnfilteredPlan.some((t) => t.query.includes('full video')));
  assert.ok(round1DeepUnfilteredPlan.some((t) => t.searxngCategory === 'general'));
  assert.ok(round1DeepUnfilteredPlan.some((t) => t.query.includes('spankbang')));

  // 4. Verify Round 2+ advances pageno, rotates timeRange, filters excludeUrls, marks isFresh: true, and falls back gracefully when all seen
  const round2Outcome = await executeDeepFanoutSearxngSearch({
    rawQuery: 'Frieren episode 10',
    category: 'anime',
    searchDepth: 'deep',
    searchRound: 2,
    excludeUrls: ['https://www.youtube.com/watch?v=frieren_2'],
    searxngUrl: 'https://my-searxng-w0oz.onrender.com',
    fetchImpl: mockSearxFetch,
  });

  assert.equal(round2Outcome.timeRangeUsed, 'year');
  assert.ok(round2Outcome.pagesSearched.includes(2));
  assert.equal(round2Outcome.previouslySeenHiddenCount, 1);
  assert.ok(round2Outcome.results.length > 0);
  assert.equal(round2Outcome.results[0].isFresh, true);
  assert.equal(round2Outcome.exhaustedFreshResults, false);

  // Test graceful fallback when ALL returned URLs are in excludeUrls
  const allSeenFetch = (async () =>
    new Response(
      JSON.stringify({
        results: [
          {
            title: 'Already Seen Clip 1',
            url: 'https://www.youtube.com/watch?v=seen_clip_1',
            engine: 'google videos',
            content: 'Already seen video clip.',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  const exhaustedOutcome = await executeDeepFanoutSearxngSearch({
    rawQuery: 'Seen Clip',
    category: 'general',
    searchDepth: 'standard',
    searchRound: 3,
    excludeUrls: ['https://www.youtube.com/watch?v=seen_clip_1'],
    searxngUrl: 'https://my-searxng-w0oz.onrender.com',
    fetchImpl: allSeenFetch,
  });

  assert.equal(exhaustedOutcome.exhaustedFreshResults, true);
  assert.equal(exhaustedOutcome.exhaustedFreshMessage, EXHAUSTED_FRESH_RESULTS_MESSAGE);
  assert.equal(exhaustedOutcome.results.length, 1);

  // 5. Verify subjectCategory directly steers detectSearchIntent when category === 'auto'
  const animeSteered = await detectSearchIntent('mystery glowing sword fight', {
    requestedCategory: 'auto',
    subjectCategory: 'anime_gaming',
  });
  assert.equal(animeSteered.resolvedCategory, 'anime');

  const movieSteered = await detectSearchIntent('dramatic rain rooftop dialogue', {
    requestedCategory: 'auto',
    subjectCategory: 'movie_tv_scene',
  });
  assert.equal(movieSteered.resolvedCategory, 'movies_tv');

  const socialSteered = await detectSearchIntent('guy falling off skateboard', {
    requestedCategory: 'auto',
    subjectCategory: 'viral_clip_meme',
  });
  assert.equal(socialSteered.resolvedCategory, 'social');

  // Verify pack/unpack envelope preserves searchDepth, searchRound, and excludeUrls
  const packed = packIntentRoutingEnvelope('movie_tv_scene', {
    category: 'auto',
    searchDepth: 'deep',
    searchRound: 3,
    excludeUrls: ['https://youtube.com/watch?v=abc'],
  });
  const unpacked = unpackIntentRoutingEnvelope(packed);
  assert.equal(unpacked.legacySubjectCategory, 'movie_tv_scene');
  assert.equal(unpacked.searchDepth, 'deep');
  assert.equal(unpacked.searchRound, 3);
  assert.deepEqual(unpacked.excludeUrls, ['https://youtube.com/watch?v=abc']);

  // 6. Verify Domain Diversity Soft Cap (-12 penalty after first 4 results from the same hostname)
  const sameHostItems: EnrichableSearchResult[] = [1, 2, 3, 4, 5, 6].map((n) => ({
    title: `Interstellar Docking Scene Analysis Clip Part ${n}`,
    url: `https://www.youtube.com/watch?v=docking_part_${n}`,
    domain: 'youtube.com',
    snippet: 'Interstellar docking scene clip.',
    isVideo: true,
    duration: '3:10',
  }));
  const vimeoCompetitor: EnrichableSearchResult = {
    title: 'Interstellar Docking Scene Analysis Clip Vimeo',
    url: 'https://vimeo.com/88776655',
    domain: 'vimeo.com',
    snippet: 'Interstellar docking scene clip.',
    isVideo: true,
    duration: '3:10',
  };

  const diversityRanked = rankAndFilterResults(
    [...sameHostItems, vimeoCompetitor],
    'Interstellar Docking Scene',
    {
      mode: 'video',
      category: 'movies_tv',
      strictMatch: true,
    }
  );

  // First 4 YouTube results keep full score, 5th and 6th receive -12 diversity penalty so Vimeo ranks ahead of the 5th YouTube link
  const ytScores = diversityRanked
    .filter((r) => r.domain === 'youtube.com')
    .map((r) => r.relevanceScore || 0);
  assert.equal(ytScores.length, 6);
  assert.ok(
    ytScores[0] - ytScores[4] >= 10,
    `Expected 5th result from same host (${ytScores[4]}) to be penalized by -12 vs 1st (${ytScores[0]})`
  );
  const vimeoIndex = diversityRanked.findIndex((r) => r.domain === 'vimeo.com');
  assert.ok(vimeoIndex >= 0 && vimeoIndex <= 4, `Expected Vimeo result to rank in top 5 (got index ${vimeoIndex})`);
});

test('All Engines SearXNG populates Web > 0, SearXNG-only skips Yandex with note, Auto+Yandex mixes 1 SerpApi credit, and enrichMissingThumbnails upgrades top 36 blurry micro-thumbnails', async () => {
  const { buildDeepFanoutQueryPlan } = await import('./deepFanout');

  // 1. When All Engines (engineMode === 'all') is selected, always include 1-2 categories=general calls alongside categories=videos
  for (const cat of ['anime', 'movies_tv', 'gaming', 'music', 'social', 'general', 'unfiltered'] as const) {
    const stdPlan = await buildDeepFanoutQueryPlan({
      rawQuery: 'Interstellar Gargantua',
      category: cat,
      searchDepth: 'standard',
      searchRound: 1,
      engineMode: 'all',
    });
    const stdGeneralCount = stdPlan.filter((t) => t.searxngCategory === 'general').length;
    const stdVideosCount = stdPlan.filter((t) => t.searxngCategory === 'videos').length;
    assert.ok(
      stdGeneralCount >= 1,
      `Expected standard All Engines plan for ${cat} to include >= 1 general call (got ${stdGeneralCount})`
    );
    assert.ok(
      stdVideosCount >= 1,
      `Expected standard All Engines plan for ${cat} to include >= 1 videos call (got ${stdVideosCount})`
    );

    const deepPlan = await buildDeepFanoutQueryPlan({
      rawQuery: 'Interstellar Gargantua',
      category: cat,
      searchDepth: 'deep',
      searchRound: 1,
      engineMode: 'all',
    });
    const deepGeneralCount = deepPlan.filter((t) => t.searxngCategory === 'general').length;
    assert.ok(
      deepGeneralCount >= 2,
      `Expected deep All Engines plan for ${cat} to include >= 2 general calls (got ${deepGeneralCount})`
    );
  }

  // 2. Verify SearXNG (Free) mode populates Web > 0, keeps Yandex at 0 credits, and returns yandexSkipNote
  const mockSearxAndYandexFetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();

    if (urlStr.includes('serpapi.com/search.json') && urlStr.includes('engine=yandex')) {
      return new Response(
        JSON.stringify({
          organic_results: [
            {
              position: 1,
              title: 'Interstellar Gargantua Yandex Web Analysis',
              link: 'https://vimeo.com/99112233',
              snippet: 'Interstellar Gargantua black hole scene analysis.',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.includes('categories=general')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              title: 'Interstellar Gargantua Relativistic Lensing Paper & Clip',
              url: 'https://www.reddit.com/r/movies/comments/gargantua_clip',
              engine: 'google',
              engines: ['google'],
              content: 'Interstellar Gargantua accretion disk scene breakdown.',
              thumbnail: 'https://i.ytimg.com/vi/gargantua_web/hqdefault.jpg',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.includes('categories=videos')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              title: 'Interstellar Gargantua Slingshot Scene 4K',
              url: 'https://www.youtube.com/watch?v=gargantua_vid1',
              engine: 'google videos',
              engines: ['google videos'],
              content: 'Interstellar Gargantua orbital slingshot scene.',
              thumbnail: 'https://i.ytimg.com/vi/gargantua_vid1/hqdefault.jpg',
              length: '3:42',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response('<html><head></head></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
  }) as typeof fetch;

  const searxOnlyOutcome = await executeMultiEngineDescriptionSerpSearch({
    description: 'Interstellar Gargantua',
    subjectCategory: 'movie_tv_scene',
    engine: 'all',
    providerMode: 'searxng',
    searxngUrl: 'https://my-searxng-w0oz.onrender.com',
    serpApiKey: 'test_serpapi_key_should_not_be_used_in_searxng_only',
    fetchImpl: mockSearxAndYandexFetch,
  });

  assert.ok(
    searxOnlyOutcome.serpapiStatus.googleVideosCount > 0,
    'Expected Vid > 0 in SearXNG All Engines mode'
  );
  assert.ok(
    searxOnlyOutcome.serpapiStatus.googleWebCount > 0,
    'Expected Web > 0 in SearXNG All Engines mode'
  );
  assert.equal(
    searxOnlyOutcome.serpapiStatus.yandexWebCount,
    0,
    'Expected Yandex to stay at 0 credits when Provider is SearXNG (Free)'
  );
  assert.equal(searxOnlyOutcome.serpapiStatus.zeroCreditUsed, true);
  assert.equal(
    searxOnlyOutcome.serpapiStatus.yandexSkipNote,
    'Yan: skipped in SearXNG-only mode — switch to Auto or enable SerpApi Yandex to include Yandex Web'
  );

  // 3. Verify Auto + All Engines (or explicit Yandex Web) with SERPAPI_KEY routes 1 Yandex query to SerpApi and merges cleanly
  const autoYandexMixOutcome = await executeMultiEngineDescriptionSerpSearch({
    description: 'Interstellar Gargantua',
    subjectCategory: 'movie_tv_scene',
    engine: 'all',
    providerMode: 'auto',
    searxngUrl: 'https://my-searxng-w0oz.onrender.com',
    serpApiKey: 'test_serpapi_key_for_yandex_mix',
    fetchImpl: mockSearxAndYandexFetch,
  });

  assert.ok(autoYandexMixOutcome.serpapiStatus.googleVideosCount > 0);
  assert.ok(autoYandexMixOutcome.serpapiStatus.googleWebCount > 0);
  assert.equal(autoYandexMixOutcome.serpapiStatus.yandexWebCount, 1);
  assert.ok(
    autoYandexMixOutcome.results.some((r) => r.url === 'https://vimeo.com/99112233'),
    'Expected SerpApi Yandex result to be merged into SearXNG results'
  );

  // 4. Verify isTinyOrBlurryLowResThumbnail & enrichMissingThumbnails (top 36 coverage + og:image upgrade with fallback)
  const smallBase64Thumb = `data:image/jpeg;base64,${'A'.repeat(400)}`; // ~300 bytes (< 12 KB)
  const encryptedTbnThumb =
    'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTinyBlurryMicroThumb';
  const highResThumb = 'https://cdn.example.com/videos/full_1080p_scene.jpg';

  assert.equal(isTinyOrBlurryLowResThumbnail(smallBase64Thumb), true);
  assert.equal(isTinyOrBlurryLowResThumbnail(encryptedTbnThumb), true);
  assert.equal(isTinyOrBlurryLowResThumbnail(highResThumb), false);

  // Build 36 items: #0 has small base64 (page has og:image), #1 has encrypted-tbn (page fails so it falls back to original), #35 is index 35 (36th item, page has twitter:image)
  const thirtySixItems: EnrichableSearchResult[] = Array.from({ length: 36 }, (_, i) => ({
    title: `Scene Clip #${i + 1}`,
    url: `https://example.com/watch/clip-${i + 1}`,
    thumbnail:
      i === 0
        ? smallBase64Thumb
        : i === 1
          ? encryptedTbnThumb
          : undefined,
  }));

  const mockOgUpgradeFetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr === 'https://example.com/watch/clip-1') {
      return new Response(
        '<html><head><meta property="og:image" content="https://cdn.example.com/hd/clip-1-og-1080p.jpg"></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr === 'https://example.com/watch/clip-2') {
      // Simulate page without og:image so item #1 must fall back to its original encrypted-tbn thumbnail
      return new Response('<html><head><title>No OG Image</title></head></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    if (urlStr === 'https://example.com/watch/clip-36') {
      return new Response(
        '<html><head><meta name="twitter:image" content="https://cdn.example.com/hd/clip-36-twitter-hd.jpg"></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    return new Response('<html><head></head></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
  }) as typeof fetch;

  await enrichMissingThumbnails(thirtySixItems, undefined, {
    fetchImpl: mockOgUpgradeFetch,
    timeoutMs: 1500,
  });

  assert.equal(
    thirtySixItems[0].thumbnail,
    'https://cdn.example.com/hd/clip-1-og-1080p.jpg',
    'Expected tiny base64 thumbnail (<12KB) to be upgraded via og:image'
  );
  assert.equal(
    thirtySixItems[1].thumbnail,
    encryptedTbnThumb,
    'Expected encrypted-tbn thumbnail to be preserved as fallback when og:image is unavailable'
  );
  assert.equal(
    thirtySixItems[35].thumbnail,
    'https://cdn.example.com/hd/clip-36-twitter-hd.jpg',
    'Expected default limit=36 to enrich the 36th result via twitter:image'
  );
});


test('Global Safe Mode strictly enforces SafeSearch params, qaEngine NSFW blocking, visual match filtering, and clean error copy', async () => {
  // 1. qaEngine strict Safe Mode ON vs OFF
  const mixedResults = [
    {
      title: 'Documentary Scene Breakdown',
      url: 'https://www.youtube.com/watch?v=safe_doc_123',
      domain: 'youtube.com',
      snippet: 'Behind the scenes documentary analysis.',
      engine: 'youtube_api',
    },
    {
      title: 'Explicit Adult Scene Video',
      url: 'https://www.pornhub.com/view_video.php?viewkey=ph999',
      domain: 'pornhub.com',
      snippet: 'Adult scene upload.',
      engine: 'google',
    },
    {
      title: 'XVideos Clip',
      url: 'https://www.xvideos.com/video888/clip',
      domain: 'xvideos.com',
      snippet: 'Explicit NSFW clip.',
      engine: 'google_videos',
    },
  ];

  // Even if query has adult keywords, Global Safe Mode ON (safeSearchOff: false) MUST block explicit domains
  const safeQa = runQaFusionPipeline(mixedResults, {
    query: 'nsfw adult actress clip',
    category: 'auto',
    safeSearchOff: false,
  });
  assert.equal(safeQa.items.length, 1);
  assert.equal(safeQa.items[0].domain, 'youtube.com');

  // When Global Safe Mode is turned OFF (safeSearchOff: true), unfiltered results are allowed
  const unfilteredQa = runQaFusionPipeline(mixedResults, {
    query: 'nsfw adult actress clip',
    category: 'auto',
    safeSearchOff: true,
  });
  assert.equal(unfilteredQa.items.length, 3);

  // 2. Visual match safe mode filtering
  const rawVisuals = [
    {
      title: 'Film Reference Still',
      link: 'https://www.imdb.com/title/tt0816692/',
      source: 'IMDb',
    },
    {
      title: 'Explicit Match',
      link: 'https://www.spankbang.com/abc/video/sample',
      source: 'SpankBang',
    },
  ];
  assert.equal(filterVisualMatchesForSafeMode(rawVisuals, false).length, 1);
  assert.equal(filterVisualMatchesForSafeMode(rawVisuals, true).length, 2);

  // 3. Provider SafeSearch parameters (DDG kp=1/-2, Reddit include_over_18=off/on, YouTube moderate/none, SerpApi/Serper safe=active/off)
  const capturedUrls: string[] = [];
  const capturedBodies: Array<{ url: string; body: any }> = [];
  const mockProviderFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    capturedUrls.push(urlStr);
    if (init?.body && typeof init.body === 'string') {
      try {
        capturedBodies.push({ url: urlStr, body: JSON.parse(init.body) });
      } catch {
        // ignore non-json
      }
    }
    if (urlStr.includes('reddit.com')) {
      return new Response(JSON.stringify({ data: { children: [] } }), { status: 200 });
    }
    if (urlStr.includes('googleapis.com/youtube')) {
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }
    if (urlStr.includes('serpapi.com/search.json')) {
      return new Response(
        JSON.stringify({
          visual_matches: [
            { title: 'Safe Match', link: 'https://vimeo.com/123', source: 'Vimeo' },
            { title: 'Explicit Match', link: 'https://www.xhamster.com/videos/1', source: 'xHamster' },
          ],
        }),
        { status: 200 }
      );
    }
    if (urlStr.includes('serpapi.com/image')) {
      return new Response(JSON.stringify({ image_id: 'img_safe_1' }), { status: 200 });
    }
    if (urlStr.includes('google.serper.dev')) {
      return new Response(JSON.stringify({ organic: [], videos: [] }), { status: 200 });
    }
    return new Response('<html></html>', { status: 200 });
  }) as typeof fetch;

  await fetchDirectDuckDuckGoWeb('test clip', false, mockProviderFetch);
  await fetchDirectDuckDuckGoWeb('test clip', true, mockProviderFetch);
  await fetchDirectRedditSearch('test clip', false, mockProviderFetch);
  await fetchDirectRedditSearch('test clip', true, mockProviderFetch);
  await fetchYouTubeDataApiVideos('test clip safe', false, 'yt_key_test', mockProviderFetch);
  await fetchYouTubeDataApiVideos('test clip unsafe', true, 'yt_key_test', mockProviderFetch);
  await serperWebSearch('test clip', 10, { apiKey: 'serper_k', safeSearchOff: false, fetchImpl: mockProviderFetch });
  await serperVideoSearch('test clip', 10, { apiKey: 'serper_k', safeSearchOff: true, fetchImpl: mockProviderFetch });

  const visualSafeOutcome = await querySerpApiVisualEnginesForSingleFrame({
    frame: {
      id: 'f1',
      timestamp: 0,
      formattedTime: '00:00.0',
      dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    },
    apiKey: 'serp_k',
    providerMode: 'serpapi',
    safeSearchOff: false,
    fetchImpl: mockProviderFetch,
  });

  assert.ok(capturedUrls.some((u) => u.includes('html.duckduckgo.com') && u.includes('kp=1')));
  assert.ok(capturedUrls.some((u) => u.includes('html.duckduckgo.com') && u.includes('kp=-2')));
  assert.ok(capturedUrls.some((u) => u.includes('reddit.com') && u.includes('include_over_18=off')));
  assert.ok(capturedUrls.some((u) => u.includes('reddit.com') && u.includes('include_over_18=on')));
  assert.ok(capturedUrls.some((u) => u.includes('googleapis.com/youtube') && u.includes('safeSearch=moderate')));
  assert.ok(capturedUrls.some((u) => u.includes('googleapis.com/youtube') && u.includes('safeSearch=none')));
  assert.ok(capturedUrls.some((u) => u.includes('serpapi.com/search.json') && u.includes('safe=active')));
  assert.equal(capturedBodies.find((b) => b.url.endsWith('/search'))?.body?.safe, 'active');
  assert.equal(capturedBodies.find((b) => b.url.endsWith('/videos'))?.body?.safe, 'off');
  assert.equal(visualSafeOutcome.lensMatches.length, 1);
  assert.equal(visualSafeOutcome.lensMatches[0].link, 'https://vimeo.com/123');

  // 4. Error message sanitization scrubs AI Studio / Secrets / billing / raw 429 RESOURCE_EXHAUSTED
  assert.equal(
    sanitizeServerErrorMessage(
      'Gemini API rate limit reached (429 RESOURCE_EXHAUSTED). Select a billing-enabled API key in AI Studio Settings > Secrets panel.'
    ),
    PERSONTRACE_RATE_LIMIT_MESSAGE
  );
  assert.equal(
    sanitizeServerErrorMessage('GEMINI_API_KEY is not configured in AI Studio Secrets panel.'),
    PERSONTRACE_UNAVAILABLE_MESSAGE
  );
  assert.equal(
    sanitizeServerErrorMessage('Unexpected upstream socket reset'),
    PERSONTRACE_GENERIC_ERROR_MESSAGE
  );
});




