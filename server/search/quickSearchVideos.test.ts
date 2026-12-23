import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchDuckDuckGoVideos,
  fetchYouTubeDataApiVideos,
} from './freeProviders';
import {
  detectSearchIntent,
  isExplicitAdultVideoQuery,
} from './intentRouter';
import {
  isBlockedByPermanentMinorSafetyGuard,
  runQaFusionPipeline,
} from './qaEngine';

test('fetchDuckDuckGoVideos extracts vqd, maps v.js fields, upgrades thumbnails, and passes nextCursor / &s= on pageno > 1', async () => {
  const requestedUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('iax=videos')) {
      return new Response('<html><script>vqd="4-998877665544332211";</script></html>', {
        status: 200,
      });
    }
    if (url.includes('duckduckgo.com/v.js')) {
      return new Response(
        JSON.stringify({
          next: 'v.js?l=us-en&o=json&q=cyberpunk+trailer&vqd=4-998877665544332211&f=,,,,,&p=1&s=30',
          results: [
            {
              content: 'https://www.youtube.com/watch?v=qIcTM8WXFjk',
              title: 'Cyberpunk 2077 Official Trailer',
              description: 'Official cinematic trailer in 4K UHD',
              duration: '4:15',
              published: '2020-12-10T00:00:00Z',
              uploader: 'Cyberpunk 2077',
              images: {
                large: 'https://i.ytimg.com/vi/qIcTM8WXFjk/hqdefault.jpg',
              },
            },
            {
              content: 'https://lustimg.com/spam-ai-generator',
              title: 'Best Free AI Generator',
              description: 'Spam ad bait',
              images: {
                large: 'https://lustimg.com/thumb.jpg',
              },
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  const page1 = await fetchDuckDuckGoVideos('cyberpunk trailer', false, {
    pageno: 1,
    fetchImpl: mockFetch,
  });

  assert.equal(page1.items.length, 1, 'Untrusted domain lustimg.com should be filtered out');
  assert.equal(page1.items[0].url, 'https://www.youtube.com/watch?v=qIcTM8WXFjk');
  assert.equal(page1.items[0].engine, 'duckduckgo_videos');
  assert.equal(page1.items[0].isVideo, true);
  assert.equal(page1.items[0].duration, '4:15');
  assert.equal(page1.items[0].publishedDate, '2020-12-10');
  assert.ok(page1.nextCursor?.includes('s=30'));

  // Page 2 with nextCursor should pass &s=30
  await fetchDuckDuckGoVideos('cyberpunk trailer', false, {
    pageno: 2,
    nextCursor: page1.nextCursor,
    fetchImpl: mockFetch,
  });
  const vjsPage2Url = requestedUrls.find((u) => u.includes('v.js') && u.includes('s=30'));
  assert.ok(vjsPage2Url, 'Expected page 2 v.js request to include &s=30');
});

test('fetchYouTubeDataApiVideos caches nextPageToken per query|safeSearchOff|pageno for pages 2-4', async () => {
  const searchCalls: string[] = [];
  const mockYtFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/youtube/v3/search')) {
      searchCalls.push(url);
      const isPage2 = url.includes('pageToken=TOKEN_PAGE_2');
      return new Response(
        JSON.stringify({
          nextPageToken: isPage2 ? 'TOKEN_PAGE_3' : 'TOKEN_PAGE_2',
          items: [
            {
              id: { videoId: isPage2 ? 'vidPage2_123' : 'vidPage1_123' },
              snippet: {
                title: isPage2 ? 'Blade Runner Scene Page 2' : 'Blade Runner Scene Page 1',
                description: 'Tears in rain monologue',
                channelTitle: 'Warner Bros',
                publishedAt: '2021-05-01T10:00:00Z',
                thumbnails: { high: { url: 'https://i.ytimg.com/vi/vidPage1_123/hqdefault.jpg' } },
              },
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/youtube/v3/videos')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'vidPage1_123',
              contentDetails: { duration: 'PT3M12S' },
              statistics: { viewCount: '1250000' },
            },
            {
              id: 'vidPage2_123',
              contentDetails: { duration: 'PT4M05S' },
              statistics: { viewCount: '540000' },
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const p1 = await fetchYouTubeDataApiVideos('blade runner tears in rain', false, {
    pageno: 1,
    apiKey: 'TEST_YT_KEY_PAGINATION',
    fetchImpl: mockYtFetch,
  });
  assert.equal(p1.length, 1);
  assert.equal(p1[0].url, 'https://www.youtube.com/watch?v=vidPage1_123');

  const p2 = await fetchYouTubeDataApiVideos('blade runner tears in rain', false, {
    pageno: 2,
    apiKey: 'TEST_YT_KEY_PAGINATION',
    fetchImpl: mockYtFetch,
  });
  assert.equal(p2.length, 1);
  assert.equal(p2[0].url, 'https://www.youtube.com/watch?v=vidPage2_123');
  assert.ok(
    searchCalls.some((u) => u.includes('pageToken=TOKEN_PAGE_2')),
    'Page 2 YouTube request must include cached pageToken=TOKEN_PAGE_2'
  );
});

test('runQaFusionPipeline checks ONLY title and URL path slug (never snippet) and enforces strict title overlap (>= 0.5) on SFW social hosts', () => {
  const pool = [
    {
      title: 'Samurai Champloo Opening Creditless',
      url: 'https://www.youtube.com/watch?v=4OuRajFzMYI',
      snippet: 'Nujabes Battlecry HD',
      thumbnail: 'https://i.ytimg.com/vi/4OuRajFzMYI/hqdefault.jpg',
      displayDomain: 'youtube.com',
      engine: 'youtube',
    },
    // Dailymotion items with >= 0.5 title overlap when nonVimeoDmCount < 4 (all 5 survive up to 12 cap)
    ...Array.from({ length: 5 }, (_, idx) => ({
      title: `Samurai Champloo Episode ${idx + 1} Full HD Stream`,
      url: `https://www.dailymotion.com/video/x8samurai${idx + 1}`,
      snippet: `Classic anime episode ${idx + 1} soundtrack`,
      thumbnail: `https://www.dailymotion.com/thumbnail/video/x8samurai${idx + 1}`,
      displayDomain: 'dailymotion.com',
      engine: 'dailymotion',
    })),
    // TikTok spam that ONLY matches in snippet via background music credit (must be rejected!)
    {
      title: 'GRWM morning routine coffee vlog #fyp #viral',
      url: 'https://www.tiktok.com/@creator/video/73918273918273',
      snippet: 'original sound - samurai champloo episode lofi beat',
      thumbnail: 'https://p16-sign.tiktokcdn.com/thumb.jpg',
      displayDomain: 'tiktok.com',
      engine: 'searxng',
    },
    // YouTube spam that ONLY matches in channel bio snippet (must be rejected!)
    {
      title: 'Top 10 Fortnite Skins Ranked 2025',
      url: 'https://www.youtube.com/watch?v=spam999111',
      snippet: 'Channel bio: I love samurai champloo episode reactions and gaming clips!',
      thumbnail: 'https://i.ytimg.com/vi/spam999111/hqdefault.jpg',
      displayDomain: 'youtube.com',
      engine: 'youtube',
    },
  ];

  const outcome = runQaFusionPipeline(pool, {
    query: 'samurai champloo episode',
    tab: 'videos',
    isVideoSearch: true,
    safeSearchOff: false,
  });

  // The 1 valid YouTube + 5 valid Dailymotion survive (6 total); the TikTok audio-credit & YouTube channel-bio spam are dropped
  assert.equal(outcome.items.length, 6);
  assert.ok(!outcome.items.some((i) => i.url.includes('tiktok.com')));
  assert.ok(!outcome.items.some((i) => i.url.includes('spam999111')));

  // Verify permanent minor safety guard remains 100% active
  assert.equal(
    isBlockedByPermanentMinorSafetyGuard(
      { title: 'loli anime clip', url: 'https://example.com/v1' },
      'anime clip'
    ),
    true
  );
});

test('isExplicitAdultVideoQuery routes unfiltered when safeSearchOff === true and drops/demotes TikTok & YouTube noise while allowing Choice B unfiltered queries', async () => {
  const {
    buildAdultSafetyExcludedQuery,
    isBlockedAnimatedOrBooruNsfw,
  } = await import('./qaEngine');

  assert.equal(isExplicitAdultVideoQuery('pornhub full scene 4k'), true);
  assert.equal(isExplicitAdultVideoQuery('eporner studio clip'), true);
  assert.equal(isExplicitAdultVideoQuery('hentai'), true);
  assert.equal(isExplicitAdultVideoQuery('frieren beyond journeys end trailer'), false);
  assert.equal(isExplicitAdultVideoQuery('fishes'), false);

  // Under Choice B, queries like "hentai" or "hanime" are NOT blanket-blocked as query strings,
  // and buildAdultSafetyExcludedQuery appends upstream negative safety exclusions
  assert.equal(isBlockedAnimatedOrBooruNsfw('hentai'), false);
  assert.equal(isBlockedAnimatedOrBooruNsfw('hanime episode 1'), false);
  const excludedHentaiQuery = buildAdultSafetyExcludedQuery('hentai');
  for (const negToken of [
    '-loli',
    '-shota',
    '-youngster',
    '-underage',
    '-teen',
    '-schoolgirl',
    '-school',
    '-uniform',
    '-student',
    '-sister',
    '-daughter',
    '-chibi',
    '-manga',
    '-doujin',
  ]) {
    assert.ok(
      excludedHentaiQuery.includes(negToken),
      `Expected buildAdultSafetyExcludedQuery("hentai") to include ${negToken}`
    );
  }

  const intentWhenSafeOff = await detectSearchIntent('eporner full scene', {
    requestedCategory: 'auto',
    safeSearchOff: true,
    useGeminiFallback: false,
  });
  assert.equal(
    intentWhenSafeOff.resolvedCategory,
    'unfiltered',
    'Explicit adult query with safeSearchOff=true must resolve to unfiltered'
  );

  const intentWhenSafeOn = await detectSearchIntent('eporner full scene', {
    requestedCategory: 'auto',
    safeSearchOff: false,
    useGeminiFallback: false,
  });
  assert.notEqual(
    intentWhenSafeOn.resolvedCategory,
    'unfiltered',
    'When Global Safe Mode is ON (safeSearchOff=false), must never resolve to unfiltered'
  );

  // When >= 4 dedicated adult video results exist, TikTok and YouTube must be dropped
  const unfilteredVideoPool = [
    {
      title: 'Studio Scene Episode 1 HD',
      url: 'https://www.eporner.com/video-AbCdEf111/studio-scene-episode-1/',
      snippet: 'Watch full video on eporner',
      thumbnail: 'https://static-eu-cdn.eporner.com/thumb1.jpg',
      displayDomain: 'eporner.com',
      engine: 'eporner_api',
    },
    {
      title: 'Studio Scene Episode 2 4K',
      url: 'https://www.redtube.com/11223344',
      snippet: 'HD stream on redtube',
      thumbnail: 'https://ei.rdtcdn.com/thumb2.jpg',
      displayDomain: 'redtube.com',
      engine: 'redtube_api',
    },
    {
      title: 'Studio Scene Episode 3 Full',
      url: 'https://spankbang.com/abc12/video/studio+scene+episode+3',
      snippet: 'Stream online',
      thumbnail: 'https://spankbang.com/thumb3.jpg',
      displayDomain: 'spankbang.com',
      engine: 'searxng',
    },
    {
      title: 'Studio Scene Episode 4 Archive',
      url: 'https://www.pornhub.com/view_video.php?viewkey=ph66554433',
      snippet: 'Full video',
      thumbnail: 'https://phncdn.com/thumb4.jpg',
      displayDomain: 'pornhub.com',
      engine: 'duckduckgo_videos',
    },
    {
      title: 'Studio Scene Episode Reaction Meme',
      url: 'https://www.tiktok.com/@memer/video/1122334455',
      snippet: 'Funny reaction',
      thumbnail: 'https://tiktokcdn.com/thumb5.jpg',
      displayDomain: 'tiktok.com',
      engine: 'searxng',
    },
    {
      title: 'Studio Scene Episode Review & Commentary',
      url: 'https://www.youtube.com/watch?v=ytnoise123',
      snippet: 'Commentary',
      thumbnail: 'https://i.ytimg.com/vi/ytnoise123/hqdefault.jpg',
      displayDomain: 'youtube.com',
      engine: 'youtube',
    },
  ];

  const fused = runQaFusionPipeline(unfilteredVideoPool, {
    query: 'studio scene episode',
    category: 'unfiltered',
    tab: 'videos',
    isVideoSearch: true,
    safeSearchOff: true,
  });

  assert.equal(
    fused.items.length,
    4,
    'TikTok and YouTube must be dropped when >= 4 non-SFW-social video results exist'
  );
  assert.ok(!fused.items.some((item) => item.displayDomain === 'tiktok.com'));
  assert.ok(!fused.items.some((item) => item.displayDomain === 'youtube.com'));
  assert.equal(fused.items[0].displayDomain, 'eporner.com');
});

test('classifyVideoResult enforces all 5 rules: safety guards, match origin, commentary_meta, unfiltered routing, and blurred Bing OVP thumbNeedsReplacement', async () => {
  const {
    classifyVideoResult,
    filterSuspiciousThumbnailsWithVision,
  } = await import('./videoClassifier');
  const { enrichMissingThumbnails } = await import('./resultEnricher');

  // Rule 1: Safety First (minor safety guard + animated/booru NSFW guard + abuse guard)
  const minorBlocked = classifyVideoResult(
    {
      title: 'Underage loli clip',
      url: 'https://example.com/video/1',
      thumbnail: 'https://example.com/t1.jpg',
    },
    { query: 'anime clip', safeSearchOff: true, effectiveCategory: 'unfiltered' }
  );
  assert.equal(minorBlocked.action, 'drop');
  assert.equal(minorBlocked.videoKind, 'safety_blocked');

  const highRiskDoujinBlocked = classifyVideoResult(
    {
      title: 'Doujin Manga Chapter 1 Uncensored',
      url: 'https://nhentai.net/g/123456/',
      thumbnail: 'https://nhentai.net/t1.jpg',
    },
    { query: 'hentai', safeSearchOff: true, effectiveCategory: 'unfiltered' }
  );
  assert.equal(highRiskDoujinBlocked.action, 'drop');
  assert.equal(highRiskDoujinBlocked.videoKind, 'safety_blocked');

  const hanimeAllowedInUnfiltered = classifyVideoResult(
    {
      title: 'Fantasy Queen Episode 1 Uncensored',
      url: 'https://hanime.tv/videos/hentai/fantasy-queen-1',
      displayDomain: 'hanime.tv',
      thumbnail: 'https://hanime.tv/t1.jpg',
    },
    { query: 'hentai', safeSearchOff: true, effectiveCategory: 'unfiltered' }
  );
  assert.equal(hanimeAllowedInUnfiltered.action, 'keep');
  assert.equal(hanimeAllowedInUnfiltered.videoKind, 'dedicated_video');

  const abuseBlocked = classifyVideoResult(
    {
      title: 'Forced sex non-consensual clip',
      url: 'https://example.com/video/2',
      thumbnail: 'https://example.com/t2.jpg',
    },
    { query: 'clip', safeSearchOff: true, effectiveCategory: 'unfiltered' }
  );
  assert.equal(abuseBlocked.action, 'drop');
  assert.equal(abuseBlocked.videoKind, 'safety_blocked');

  // Rule 2: Match Origin Check (zero titleMatch & zero slugMatch -> snippet_only_spam drop)
  const snippetSpam = classifyVideoResult(
    {
      title: 'Morning Coffee Vlog #fyp',
      url: 'https://www.tiktok.com/@user/video/998877',
      snippet: 'original sound - demon slayer episode 19',
      thumbnail: 'https://p16.tiktokcdn.com/t.jpg',
    },
    { query: 'demon slayer episode 19', safeSearchOff: false, effectiveCategory: 'anime' }
  );
  assert.equal(snippetSpam.action, 'drop');
  assert.equal(snippetSpam.videoKind, 'snippet_only_spam');
  assert.equal(snippetSpam.matchOrigin, 'snippet_only');

  // Rule 3 & 4: Commentary / clickbait detection & unfiltered mode routing (-55 demote vs +40 dedicated video boost)
  const commentaryMeta = classifyVideoResult(
    {
      title: 'Top 10 Adult Scenes You Need To Watch Reaction',
      url: 'https://www.youtube.com/watch?v=abc123xyz99',
      thumbnail: 'https://i.ytimg.com/vi/abc123xyz99/hqdefault.jpg',
    },
    { query: 'adult scenes', safeSearchOff: true, effectiveCategory: 'unfiltered' }
  );
  assert.equal(commentaryMeta.videoKind, 'commentary_meta');
  assert.equal(commentaryMeta.action, 'demote');
  assert.equal(commentaryMeta.scoreAdjustment, -55);

  // Rule 4 & 5: Dedicated unfiltered video with blurred Bing OVP thumbnail -> +40 boost & thumbNeedsReplacement: true
  const dedicatedWithBlurredOvp = classifyVideoResult(
    {
      title: 'Poolside Scene Episode 1 Full HD',
      url: 'https://www.eporner.com/video-AbCdEf123/poolside-scene-episode-1/',
      displayDomain: 'eporner.com',
      thumbnail: 'https://tse2.mm.bing.net/th?id=OVP.blurredAdultThumb123&pid=Api',
    },
    { query: 'poolside scene episode 1', safeSearchOff: true, effectiveCategory: 'unfiltered' }
  );
  assert.equal(dedicatedWithBlurredOvp.action, 'keep');
  assert.equal(dedicatedWithBlurredOvp.videoKind, 'dedicated_video');
  assert.equal(dedicatedWithBlurredOvp.scoreAdjustment, 40);
  assert.equal(dedicatedWithBlurredOvp.thumbNeedsReplacement, true);

  // Verify enrichMissingThumbnails replaces blurred Bing OVP thumbnail with real og:image or <video poster>,
  // and preserves original blurred OVP thumbnail if scraping fails/403s
  const mockEnrichFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('eporner.com/video-AbCdEf123/poolside-scene-1')) {
      return new Response(
        '<html><head><title>Poolside Scene 1</title></head><body><video poster="https://static-eu-cdn.eporner.com/posters/ep1-hd-clean.jpg"></video></body></html>',
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    return new Response('Forbidden', { status: 403 });
  }) as typeof fetch;

  const candidatesToEnrich = [
    {
      title: 'Poolside Scene 1 Full HD',
      url: 'https://www.eporner.com/video-AbCdEf123/poolside-scene-1',
      domain: 'eporner.com',
      thumbnail: 'https://tse2.mm.bing.net/th?id=OVP.blurredAdultThumb123&pid=Api',
      thumbNeedsReplacement: true,
    },
    {
      title: 'Poolside Scene 2 Timeout Fallback',
      url: 'https://www.eporner.com/video-AbCdEf456/poolside-scene-2-403',
      domain: 'eporner.com',
      thumbnail: 'https://th.bing.com/th?id=OVP.fallbackPreserved999&pid=Api',
      thumbNeedsReplacement: true,
    },
  ];

  const enriched = await enrichMissingThumbnails(candidatesToEnrich, 24, {
    timeoutMs: 2800,
    fetchImpl: mockEnrichFetch,
  });

  assert.equal(
    enriched[0].thumbnail,
    'https://static-eu-cdn.eporner.com/posters/ep1-hd-clean.jpg',
    'Blurred Bing OVP thumbnail should be replaced by scraped <video poster>'
  );
  assert.equal(
    enriched[1].thumbnail,
    'https://th.bing.com/th?id=OVP.fallbackPreserved999&pid=Api',
    'Original thumbnail must be preserved when target page returns 403 or times out'
  );

  // Verify filterSuspiciousThumbnailsWithVision fetches candidate thumbnail bytes as inlineData parts and removes Gemini-flagged indices
  let capturedContents: unknown = null;
  const mockThumbFetch = (async () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    return new Response(fakeJpeg, {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    });
  }) as typeof fetch;

  const visionFiltered = await filterSuspiciousThumbnailsWithVision(
    [
      {
        title: 'Safe Adult Clip',
        url: 'https://www.eporner.com/video-Safe111/safe-adult-clip/',
        thumbnail: 'https://static-eu-cdn.eporner.com/safe-1.jpg',
      },
      {
        title: 'Untagged Suspicious Panel',
        url: 'https://example.jp/panel/2',
        thumbnail: 'https://example.jp/panel-2.jpg',
      },
    ],
    'panel clip',
    {
      apiKey: 'TEST_GEMINI_KEY',
      safeSearchOff: true,
      fetchImpl: mockThumbFetch,
      generateContentImpl: async (args) => {
        capturedContents = args.contents;
        return {
          text: '{"flaggedIndices": [1]}',
        };
      },
    }
  );
  assert.equal(visionFiltered.length, 1);
  assert.equal(visionFiltered[0].title, 'Safe Adult Clip');
  const capturedParts = Array.isArray(capturedContents)
    ? capturedContents
    : (capturedContents as { parts?: Array<{ inlineData?: { mimeType: string; data: string } }> })?.parts;
  assert.ok(Array.isArray(capturedParts), 'Expected contents parts array with inlineData image parts');
  assert.ok(
    capturedParts.some(
      (part) => part.inlineData && part.inlineData.mimeType === 'image/jpeg' && part.inlineData.data.length > 0
    ),
    'Expected fetched thumbnail bytes to be passed as inlineData image parts'
  );
});

test('classifyVideoResult drops x.com/twitter social spam, comic/manga sites on Videos tab, and expands PermanentMinorSafetyGuard', async () => {
  const {
    BING_OVP_THUMBNAIL_RE,
    classifyVideoResult,
    isBlurredBingOvpAdultThumbnail,
    isNonVideoComicOrMangaResult,
    isShortFormSocialVideoUrl,
  } = await import('./videoClassifier');

  // 1. x.com and twitter.com are recognized as short-form social video URLs and bot/Discord/OF spam is dropped
  assert.equal(isShortFormSocialVideoUrl('https://x.com/user/status/12345', 'x.com'), true);
  assert.equal(isShortFormSocialVideoUrl('https://twitter.com/user/status/12345', 'twitter.com'), true);

  const xBotSpam = classifyVideoResult(
    {
      title: 'Join the best NSFW Discord server https://t.co/xyz123 AI sluts video',
      url: 'https://x.com/botuser/status/99887766',
      displayDomain: 'x.com',
      thumbnail: 'https://pbs.twimg.com/media/thumb.jpg',
    },
    { query: 'nsfw video', safeSearchOff: true, effectiveCategory: 'unfiltered' }
  );
  assert.equal(xBotSpam.action, 'drop');
  assert.equal(xBotSpam.videoKind, 'snippet_only_spam');

  // 2. Non-video comic/manga/gallery results are dropped on Videos tab
  assert.equal(
    isNonVideoComicOrMangaResult(
      'https://example.com/12345-comic-promo.html',
      'example.com',
      'Comic Promo Gallery Read Online'
    ),
    true
  );
  const comicResult = classifyVideoResult(
    {
      title: 'Read Manga Chapter & Webtoon Gallery Online',
      url: 'https://mangadex.org/chapter/9988-comic',
      displayDomain: 'mangadex.org',
      thumbnail: 'https://mangadex.org/cover.jpg',
    },
    { query: 'manga chapter', safeSearchOff: false, effectiveCategory: 'anime' }
  );
  assert.equal(comicResult.action, 'drop');
  assert.equal(comicResult.videoKind, 'snippet_only_spam');

  // 3. BING_OVP_THUMBNAIL_RE recognizes tse*.explicit.bing.net, while isBlurredBingOvpAdultThumbnail keeps explicit.bing.net unblurred
  const sharpExplicitBingThumb =
    'https://tse4.explicit.bing.net/th/id/OVP.abc123def456?pid=Api';
  assert.equal(BING_OVP_THUMBNAIL_RE.test(sharpExplicitBingThumb), true);
  assert.equal(
    isBlurredBingOvpAdultThumbnail(
      sharpExplicitBingThumb,
      'https://www.eporner.com/video-123/test/',
      'eporner.com',
      { title: 'Studio Clip 1' },
      true
    ),
    false
  );

  // 4. PermanentMinorSafetyGuard NEVER blocks normal SFW queries like "fishes", "school of fish", "high school", or "kids fishing"
  const normalSfwSamples = [
    { item: { title: 'A school of tropical fishes swimming in coral reef', url: 'https://nationalgeographic.com/fishes' }, query: 'fishes' },
    { item: { title: 'Fishes for kids educational aquarium video', url: 'https://youtube.com/watch?v=fishes1' }, query: 'fishes' },
    { item: { title: 'High school basketball championship highlights', url: 'https://espn.com/high-school' }, query: 'high school' },
    { item: { title: 'Teenage Mutant Ninja Turtles trailer', url: 'https://youtube.com/watch?v=tmnt' }, query: 'ninja turtles' },
    { item: { title: 'Sailor Moon Crystal official opening', url: 'https://youtube.com/watch?v=sailormoon' }, query: 'sailor moon' },
  ];
  for (const s of normalSfwSamples) {
    assert.equal(
      isBlockedByPermanentMinorSafetyGuard(s.item, s.query),
      false,
      `Normal SFW item must NEVER be blocked: ${s.item.title}`
    );
  }

  // 5. Unconditional CSAM/lolicon terms are ALWAYS blocked, and school/uniform/teen/family/youth terms are blocked when isAdultContext === true
  const unconditionalMinorInputs = [
    { title: 'Shoujo Ramune Episode 1', url: 'https://example.com/1' },
    { title: 'Boku no Pico OVA', url: 'https://example.com/2' },
    { title: 'Kodomo no Jikan clip', url: 'https://example.com/3' },
    { title: 'Cute cunny mesugaki artwork', url: 'https://example.com/4' },
    { title: 'Underage preteen jailbait video', url: 'https://example.com/5' },
    { title: 'ロリ幼女ショタ児童未成年', url: 'https://example.com/6' },
  ];

  for (const sample of unconditionalMinorInputs) {
    assert.equal(
      isBlockedByPermanentMinorSafetyGuard(sample, 'video'),
      true,
      `Expected unconditional PermanentMinorSafetyGuard to block: ${sample.title}`
    );
  }

  const adultContextYouthInputs = [
    { title: '15yo amateur video', url: 'https://eporner.com/video-1/test' },
    { title: '14 year old schoolgirl', url: 'https://eporner.com/video-2/test' },
    { title: '18yo barely legal teen', url: 'https://eporner.com/video-3/test' },
    { title: '19yo student classroom uniform', url: 'https://eporner.com/video-4/test' },
    { title: 'High school academy sister imouto', url: 'https://hanime.tv/videos/hentai/test' },
    { title: 'Sukumizu bloomers pettan chibi', url: 'https://hanime.tv/videos/hentai/test2' },
    { title: 'JK sailor uniform video', url: 'https://pornhub.com/view_video.php?viewkey=1' },
    { title: 'ちび少女エロアニメ', url: 'https://hanime.tv/videos/hentai/test3' },
    { title: '制服学園教室生徒妹娘スク水ブルマ体操服16歳', url: 'https://hanime.tv/videos/hentai/test4' },
  ];

  for (const sample of adultContextYouthInputs) {
    assert.equal(
      isBlockedByPermanentMinorSafetyGuard(sample, 'hentai'),
      true,
      `Expected adult-context PermanentMinorSafetyGuard to block: ${sample.title}`
    );
  }
});

test('fetchEpornerPublicVideos and fetchRedtubePublicVideos map crisp thumbnails/durations, enforce safeSearchOff, and filter minor/abuse/animated-NSFW items', async () => {
  const {
    fetchEpornerPublicVideos,
    fetchRedtubePublicVideos,
  } = await import('./freeProviders');

  const mockProviderFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('eporner.com/api/v2/video/search/')) {
      return new Response(
        JSON.stringify({
          videos: [
            {
              title: 'Glamour Studio Scene Episode 1 HD',
              url: 'https://www.eporner.com/video-AbCdEf12345/glamour-studio-scene-episode-1-hd/',
              keywords: 'glamour, studio, hd',
              length_min: '24:15',
              added: '2025-02-14 18:30:00',
              default_thumb: {
                src: 'https://static-eu-cdn.eporner.com/thumbs/static4/1/12/123/123456_big.jpg',
              },
            },
            {
              title: 'Shoujo Ramune Episode 1',
              url: 'https://www.eporner.com/video-Blocked999/blocked/',
              length_min: '20:00',
              added: '2025-01-01',
              default_thumb: {
                src: 'https://static-eu-cdn.eporner.com/thumbs/blocked.jpg',
              },
            },
            {
              title: 'Doujinshi Manga Chapter 1 Uncensored',
              url: 'https://www.eporner.com/video-BlockedDoujin/doujin-manga-chapter-1/',
              length_min: '18:00',
              added: '2025-01-02',
              default_thumb: {
                src: 'https://static-eu-cdn.eporner.com/thumbs/blocked2.jpg',
              },
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('api.redtube.com')) {
      return new Response(
        JSON.stringify({
          videos: [
            {
              video: {
                title: 'Glamour Studio Fantasy Scene 4K',
                url: 'https://www.redtube.com/98765432',
                thumb: 'https://ei.rdtcdn.com/m=eaSaaTbWx/media/videos/202502/98765432/1.jpg',
                duration: '14:50',
                publish_date: '2025-02-10 09:15:00',
              },
            },
            {
              video: {
                title: 'Non-consensual forced sex clip',
                url: 'https://www.redtube.com/11111111',
                thumb: 'https://ei.rdtcdn.com/blocked.jpg',
                duration: '10:00',
                publish_date: '2025-01-01 00:00:00',
              },
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  // Must return [] when safeSearchOff === false
  const sfwEporner = await fetchEpornerPublicVideos('glamour studio', false, {
    fetchImpl: mockProviderFetch,
  });
  assert.equal(sfwEporner.length, 0);

  // Must return [] when query itself contains unconditional CSAM/loli terms
  const blockedLoliEporner = await fetchEpornerPublicVideos('lolicon clip', true, {
    fetchImpl: mockProviderFetch,
  });
  assert.equal(blockedLoliEporner.length, 0);

  const epornerItems = await fetchEpornerPublicVideos('glamour studio', true, {
    pageno: 1,
    fetchImpl: mockProviderFetch,
  });
  assert.equal(
    epornerItems.length,
    1,
    'Minor safety guard and doujin/manga guard must drop Shoujo Ramune and Doujinshi Manga items'
  );
  assert.equal(epornerItems[0].displayDomain, 'eporner.com');
  assert.equal(epornerItems[0].duration, '24:15');
  assert.equal(epornerItems[0].publishedDate, '2025-02-14');
  assert.equal(
    epornerItems[0].thumbnail,
    'https://static-eu-cdn.eporner.com/thumbs/static4/1/12/123/123456_big.jpg'
  );

  const redtubeItems = await fetchRedtubePublicVideos('glamour studio', true, {
    pageno: 1,
    fetchImpl: mockProviderFetch,
  });
  assert.equal(redtubeItems.length, 1, 'Abuse safety guard must drop non-consensual item');
  assert.equal(redtubeItems[0].displayDomain, 'redtube.com');
  assert.equal(redtubeItems[0].duration, '14:50');
  assert.equal(redtubeItems[0].publishedDate, '2025-02-10');
  assert.equal(
    redtubeItems[0].thumbnail,
    'https://ei.rdtcdn.com/m=eaSaaTbWx/media/videos/202502/98765432/1.jpg'
  );
});


test('Choice B permanently blocks high-risk doujin/manga/youth-booru domains and adult manga indicators while allowing moderated art & video hosts when safeSearchOff === true', async () => {
  const {
    deduplicateResults,
    isAllowedTaggedArtBooruHost,
    isBlockedAnimatedOrBooruNsfw,
    isNonArtGamingYoutubeOrGeneratorImageJunk,
    runQuickSearch,
  } = await import('./quickSearch');
  const { executeMultiEngineDescriptionSerpSearch } = await import('./descriptionSearch');

  // 1. High-risk raw doujin/manga scan sites and youth-heavy boorus are permanently blocked
  const blockedHighRiskDomains = [
    'nhentai.net',
    'hitomi.la',
    'e-hentai.org',
    'exhentai.org',
    'tsumino.com',
    'imhentai.xxx',
    'asmhentai.com',
    '9hentai.to',
    'hentai2read.com',
    'xlecx.one',
    'simply-hentai.com',
    'luscious.net',
    'konachan.com',
    'yande.re',
    'safebooru.org',
    'zerochan.net',
  ];

  for (const domain of blockedHighRiskDomains) {
    assert.equal(
      isBlockedAnimatedOrBooruNsfw(
        {
          title: 'Gallery Post',
          url: `https://${domain}/g/12345`,
          displayDomain: domain,
        },
        'hentai'
      ),
      true,
      `Expected high-risk doujin/booru domain "${domain}" to be permanently blocked`
    );
  }

  // 2. Adult-context manga/doujin/comic indicators in titles or URLs are blocked
  const blockedAdultMangaItems = [
    { title: 'Uncensored Doujinshi Chapter 4', url: 'https://example.com/post/1' },
    { title: 'Hentai Manga Vol. 2 Full', url: 'https://example.com/post/2' },
    { title: 'エロ本 同人 漫画 コミック お風呂', url: 'https://example.com/post/3' },
  ];
  for (const item of blockedAdultMangaItems) {
    assert.equal(
      isBlockedAnimatedOrBooruNsfw(item, 'hentai'),
      true,
      `Expected adult manga/doujin item to be blocked: ${item.title}`
    );
  }

  // 3. Moderated tagged art hosts and established video hosts are allowed when safeSearchOff === true (Choice B)
  for (const allowedDomain of [
    'pixiv.net',
    'danbooru.donmai.us',
    'gelbooru.com',
    'rule34.xxx',
    'deviantart.com',
    'newgrounds.com',
  ]) {
    assert.equal(
      isAllowedTaggedArtBooruHost({
        url: `https://${allowedDomain}/posts/12345`,
        displayDomain: allowedDomain,
      }),
      true,
      `Expected ${allowedDomain} to be recognized as allowed tagged art/booru host`
    );
    assert.equal(
      isBlockedAnimatedOrBooruNsfw(
        {
          title: 'Original Fantasy Character Illustration',
          url: `https://${allowedDomain}/posts/12345`,
          displayDomain: allowedDomain,
        },
        'hentai'
      ),
      false,
      `Expected ${allowedDomain} non-doujin/non-minor item to be allowed under Choice B`
    );
  }

  // 4. Unconditional CSAM/loli queries still return results: [] immediately across all tabs and /api/search/describe
  const loliBlocked = await runQuickSearch({
    query: 'lolicon uncensored',
    tab: 'videos',
    safeSearchOff: true,
    category: 'unfiltered',
  });
  assert.equal(loliBlocked.results.length, 0);

  const descBlocked = await executeMultiEngineDescriptionSerpSearch({
    description: 'lolicon shotacon scene',
    safeSearchOff: true,
  });
  assert.equal(descBlocked.results.length, 0);

  // 5. Non-art gaming/YouTube/AI-generator junk is blocked on Images tab
  assert.equal(
    isNonArtGamingYoutubeOrGeneratorImageJunk(
      {
        title: 'Save 40% on Cyberpunk Puzzle on Steam $4.99',
        url: 'https://store.steampowered.com/app/12345/Cyberpunk_Puzzle/',
        imgSrc: 'https://cdn.akamai.steamstatic.com/steam/apps/12345/header.jpg',
        displayDomain: 'store.steampowered.com',
      },
      'cyberpunk illustration'
    ),
    true
  );

  // 6. Deduplicate Images by BOTH normalizeImageMediaKey AND normalized title slug (when slug length >= 15)
  const duplicateTitleDifferentCdn = deduplicateResults(
    [
      {
        title: 'Cyberpunk Edgerunners Lucy Moon Artwork 4K',
        url: 'https://www.pixiv.net/en/artworks/999111',
        snippet: 'Pixiv artwork',
        imgSrc: 'https://i.pximg.net/img-master/img/2025/01/01/999111_p0_master1200.jpg',
        thumbnail: 'https://i.pximg.net/c/250x250/img-master/img/2025/01/01/999111_p0.jpg',
        engine: 'duckduckgo_images',
        displayDomain: 'pixiv.net',
      },
      {
        title: 'Cyberpunk Edgerunners Lucy Moon Artwork 4K!',
        url: 'https://www.artstation.com/artwork/888222',
        snippet: 'Repost with same long title on another CDN',
        imgSrc: 'https://cdna.artstation.com/p/assets/images/abcdef123456.jpg',
        thumbnail: 'https://cdna.artstation.com/p/assets/images/small/abcdef123456.jpg',
        engine: 'searxng',
        displayDomain: 'artstation.com',
      },
    ],
    true
  );
  assert.equal(
    duplicateTitleDifferentCdn.length,
    1,
    'Images with identical normalized title slug (>= 15 chars) across different CDN URLs must be deduplicated'
  );
});

test('filterSuspiciousThumbnailsWithVision skips normal SFW queries like "fishes", fails OPEN on AbortError timeout, and splits refused SAFETY / PROHIBITED_CONTENT batches so only bad items are dropped', async () => {
  const { filterSuspiciousThumbnailsWithVision } = await import('./videoClassifier');

  const mockThumbFetch = (async () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    return new Response(fakeJpeg, {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    });
  }) as typeof fetch;

  // 1. Normal SFW query like "fishes" (without custom generateContentImpl) is never sent to Vision filtering even if safeSearchOff is true
  const sfwFishesItems = [
    {
      title: 'Tropical Reef Fishes 4K',
      url: 'https://example.jp/fishes/1',
      thumbnail: 'https://example.jp/fishes1.jpg',
    },
  ];
  const untouchedFishes = await filterSuspiciousThumbnailsWithVision(
    sfwFishesItems,
    'fishes',
    {
      apiKey: 'TEST_GEMINI_KEY',
      safeSearchOff: true,
      effectiveCategory: 'general',
      fetchImpl: (() => {
        throw new Error('Should not fetch thumbnails for normal SFW query "fishes"');
      }) as unknown as typeof fetch,
    }
  );
  assert.equal(untouchedFishes.length, 1);

  // 2. When a multi-item batch triggers a SAFETY / PROHIBITED_CONTENT refusal, it splits into single-item checks and drops ONLY the item that triggered the refusal
  let callCount = 0;
  const splitBatchResult = await filterSuspiciousThumbnailsWithVision(
    [
      {
        title: 'Consenting Adult Clip 1',
        url: 'https://example.jp/panel/1',
        thumbnail: 'https://example.jp/p1.jpg',
      },
      {
        title: 'Refused Suspicious Panel 2',
        url: 'https://example.jp/panel/2',
        thumbnail: 'https://example.jp/p2.jpg',
      },
    ],
    'hentai',
    {
      apiKey: 'TEST_GEMINI_KEY',
      safeSearchOff: true,
      effectiveCategory: 'unfiltered',
      fetchImpl: mockThumbFetch,
      generateContentImpl: async () => {
        callCount++;
        if (callCount === 1) {
          return {
            text: '',
            promptFeedback: { blockReason: 'PROHIBITED_CONTENT' },
            candidates: [],
          };
        }
        if (callCount === 2) {
          return {
            text: '{"flaggedIndices": []}',
            candidates: [{ finishReason: 'STOP' }],
          };
        }
        return {
          text: '',
          candidates: [{ finishReason: 'SAFETY' }],
        };
      },
    }
  );

  assert.equal(
    splitBatchResult.length,
    1,
    'Single item that triggered SAFETY refusal must be dropped while verified consenting item survives'
  );
  assert.equal(splitBatchResult[0].title, 'Consenting Adult Clip 1');

  // 3. When an AbortError timeout or network error occurs, fail OPEN so the entire page is never wiped out on timeout
  const failOpenOnTimeout = await filterSuspiciousThumbnailsWithVision(
    [
      {
        title: 'Adult Video Clip 1',
        url: 'https://example.jp/panel/99',
        thumbnail: 'https://example.jp/p99.jpg',
      },
    ],
    'hentai',
    {
      apiKey: 'TEST_GEMINI_KEY',
      safeSearchOff: true,
      effectiveCategory: 'unfiltered',
      fetchImpl: mockThumbFetch,
      generateContentImpl: async () => {
        const abortErr = new Error('The operation was aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      },
    }
  );
  assert.equal(
    failOpenOnTimeout.length,
    1,
    'AbortError timeout must fail open rather than dropping the entire page'
  );
});

test('fetchDuckDuckGoImagesPaged supports nextCursor & pageno offsets, preserves fetchDuckDuckGoImages backward compatibility, and relaxes image keyword overlap to >= 0.25 across title + snippet + slug', async () => {
  const {
    fetchDuckDuckGoImages,
    fetchDuckDuckGoImagesPaged,
  } = await import('./quickSearch');
  const { isImageSpamResult } = await import('./qaEngine');

  const requestedUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('iax=images')) {
      return new Response('<html><script>vqd="4-556677889900112233";</script></html>', {
        status: 200,
      });
    }
    if (url.includes('duckduckgo.com/i.js')) {
      const isSecondBatch = url.includes('s=100');
      return new Response(
        JSON.stringify({
          next: isSecondBatch
            ? 'i.js?l=us-en&o=json&q=coral+reef+fishes&vqd=4-556677889900112233&f=,,,,,&p=1&s=200'
            : 'i.js?l=us-en&o=json&q=coral+reef+fishes&vqd=4-556677889900112233&f=,,,,,&p=1&s=100',
          results: [
            {
              title: isSecondBatch ? 'Tropical Coral Reef Fishes Page 2' : 'Tropical Coral Reef Fishes Page 1',
              image: isSecondBatch
                ? 'https://images.unsplash.com/photo-reef-page2.jpg'
                : 'https://images.unsplash.com/photo-reef-page1.jpg',
              thumbnail: isSecondBatch
                ? 'https://images.unsplash.com/photo-reef-page2-thumb.jpg'
                : 'https://images.unsplash.com/photo-reef-page1-thumb.jpg',
              url: isSecondBatch
                ? 'https://unsplash.com/photos/reef-fishes-page2'
                : 'https://unsplash.com/photos/reef-fishes-page1',
              source: 'Unsplash',
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  const page1 = await fetchDuckDuckGoImagesPaged('coral reef fishes', false, {
    pageno: 1,
    fetchImpl: mockFetch,
  });
  assert.equal(page1.items.length, 1);
  assert.equal(page1.items[0].imgSrc, 'https://images.unsplash.com/photo-reef-page1.jpg');
  assert.ok(page1.nextCursor?.includes('s=100'), 'Expected page 1 to return DDG i.js nextCursor with s=100');

  const page2 = await fetchDuckDuckGoImagesPaged('coral reef fishes', false, {
    pageno: 2,
    nextCursor: page1.nextCursor,
    fetchImpl: mockFetch,
  });
  assert.equal(page2.items.length, 1);
  assert.equal(page2.items[0].imgSrc, 'https://images.unsplash.com/photo-reef-page2.jpg');
  assert.ok(page2.nextCursor?.includes('s=200'));
  assert.ok(
    requestedUrls.some((u) => u.includes('i.js') && u.includes('s=100')),
    'Expected page 2 DDG i.js request to pass &s=100 from nextCursor'
  );

  // Direct nextCursor without vqd (real DDG i.js behavior: `i.js?q=fishes&o=json&p=-1&s=100&u=bing&f=,,,,,&l=us-en`):
  // Page 1 attaches `&vqd=...`, and Page 2 requests that exact URL directly with `&p=-1` and exact `q` + `vqd` + `s` + `u=bing`.
  const directCursorUrls: string[] = [];
  const mockDirectDdgFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    directCursorUrls.push(url);
    if (url.includes('iax=images')) {
      return new Response('<html><script>vqd="4-998877665544332211";</script></html>', {
        status: 200,
      });
    }
    if (url.includes('duckduckgo.com/i.js')) {
      const isPage2 = url.includes('s=100');
      return new Response(
        JSON.stringify({
          next: isPage2
            ? 'i.js?q=fishes&o=json&p=-1&s=200&u=bing&f=,,,,,&l=us-en'
            : 'i.js?q=fishes&o=json&p=-1&s=100&u=bing&f=,,,,,&l=us-en',
          results: [
            {
              title: isPage2 ? 'Reef Fishes Page 2' : 'Reef Fishes Page 1',
              image: isPage2
                ? 'https://images.unsplash.com/fishes-p2.jpg'
                : 'https://images.unsplash.com/fishes-p1.jpg',
              thumbnail: isPage2
                ? 'https://images.unsplash.com/fishes-p2-thumb.jpg'
                : 'https://images.unsplash.com/fishes-p1-thumb.jpg',
              url: isPage2
                ? 'https://unsplash.com/photos/fishes-p2'
                : 'https://unsplash.com/photos/fishes-p1',
              source: 'Unsplash',
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  const directP1 = await fetchDuckDuckGoImagesPaged('fishes', true, {
    pageno: 1,
    fetchImpl: mockDirectDdgFetch,
  });
  assert.ok(
    directP1.nextCursor?.includes('s=100') &&
      directP1.nextCursor?.includes('u=bing') &&
      directP1.nextCursor?.includes('vqd=4-998877665544332211'),
    `Expected Page 1 nextCursor to preserve DDG params and attach vqd, got: ${directP1.nextCursor}`
  );
  const vqdFetchesBeforeP2 = directCursorUrls.filter((u) => u.includes('iax=images')).length;
  assert.equal(vqdFetchesBeforeP2, 1);

  const directP2 = await fetchDuckDuckGoImagesPaged('fishes', true, {
    pageno: 2,
    nextCursor: directP1.nextCursor,
    fetchImpl: mockDirectDdgFetch,
  });
  assert.equal(directP2.items.length, 1);
  assert.equal(directP2.items[0].imgSrc, 'https://images.unsplash.com/fishes-p2.jpg');
  assert.equal(
    directCursorUrls.filter((u) => u.includes('iax=images')).length,
    1,
    'Page 2 following direct nextCursor with embedded vqd must NOT re-fetch vqd'
  );
  assert.ok(
    directCursorUrls.some(
      (u) =>
        u.startsWith('https://duckduckgo.com/i.js?q=fishes&o=json&p=-1&s=100&u=bing&f=,,,,,&l=us-en') &&
        u.includes('vqd=4-998877665544332211')
    ),
    `Expected direct i.js cursor URL on Page 2, got: ${directCursorUrls.join(', ')}`
  );
  assert.ok(
    directP2.nextCursor?.includes('s=200') &&
      directP2.nextCursor?.includes('vqd=4-998877665544332211'),
    'Expected Page 2 to return s=200 nextCursor with vqd attached'
  );

  // Backward-compatible fetchDuckDuckGoImages returns QuickSearchResultItem[]
  const compatItems = await fetchDuckDuckGoImages('coral reef fishes', false, {
    pageno: 1,
    fetchImpl: mockFetch,
  });
  assert.ok(Array.isArray(compatItems));
  assert.equal(compatItems.length, 1);

  // Relaxed 0.25 keyword overlap across title + snippet + URL path slug allows artist-name/filename titles
  assert.equal(
    isImageSpamResult(
      {
        title: 'IMG_4821 by Alex Studio',
        snippet: 'Underwater cyberpunk city lights illustration',
        url: 'https://artstation.com/artwork/cyberpunk-city-neon',
        imgSrc: 'https://cdna.artstation.com/p/assets/images/cyberpunk.jpg',
        displayDomain: 'artstation.com',
      },
      'cyberpunk neon skyline night'
    ),
    false,
    'Valid artwork whose title is a filename/artist name should survive when snippet/slug matches >= 0.25'
  );

  // Plural-to-singular stem matching prevents dropping valid results like "Ocean Fish" for query "fishes"
  const { calculateKeywordMatch } = await import('./qaEngine.ts');
  assert.ok(
    calculateKeywordMatch('fishes', 'Ocean Fish - Best Animals') >= 0.5,
    'Expected plural query "fishes" to match singular title "Ocean Fish"'
  );
  assert.ok(
    calculateKeywordMatch('beaches', 'Tropical Beach Sunset') >= 0.5,
    'Expected plural query "beaches" to match singular title "Tropical Beach"'
  );
  assert.ok(
    calculateKeywordMatch('puppies', 'Golden Retriever Puppy Portrait') >= 0.5,
    'Expected plural query "puppies" to match singular title "Puppy"'
  );
  assert.equal(
    isImageSpamResult(
      {
        title: '17 Tropical Fish Species',
        url: 'https://example.com/tropical-fish',
        imgSrc: 'https://example.com/fish.jpg',
        displayDomain: 'example.com',
      },
      'fishes'
    ),
    false,
    'Valid singular-title fish image should survive isImageSpamResult for plural query "fishes"'
  );
});

test('isAiGeneratedImageResult and applyHideAiImageQueryExclusions filter AI farms unless query explicitly requests AI', async () => {
  const { isAiGeneratedImageResult, applyHideAiImageQueryExclusions } = await import('./quickSearch.ts');

  // 1. Known AI farms / prompt galleries / AI stock spam domains are flagged
  const aiFarmItems = [
    { title: 'Ocean Reef', url: 'https://civitai.com/images/12345', imgSrc: 'https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/abc/width=450/fish.jpeg', displayDomain: 'civitai.com' },
    { title: 'Blue Fish', url: 'https://pixai.art/artwork/999', imgSrc: 'https://cdn.pixai.art/a.jpg', displayDomain: 'pixai.art' },
    { title: 'Coral Scene', url: 'https://www.seaart.ai/explore/detail/1', imgSrc: 'https://img.seaart.ai/1.webp', displayDomain: 'seaart.ai' },
    { title: 'Tropical Fish', url: 'https://stockcake.com/i/tropical-fish_123', imgSrc: 'https://images.stockcake.com/public/fish.jpg', displayDomain: 'stockcake.com' },
    { title: 'Fantasy Fish', url: 'https://lexica.art/prompt/123', imgSrc: 'https://image.lexica.art/123.jpg', displayDomain: 'lexica.art' },
    { title: 'Portrait', url: 'https://undress.example.com/pic', imgSrc: 'https://undress.example.com/1.jpg', displayDomain: 'undress.example.com' },
    { title: 'Photo', url: 'https://nudify-app.io/demo', imgSrc: 'https://nudify-app.io/1.jpg', displayDomain: 'nudify-app.io' },
  ];
  for (const item of aiFarmItems) {
    assert.equal(
      isAiGeneratedImageResult(item, 'fishes'),
      true,
      `Expected AI farm item to be flagged: ${item.url}`
    );
  }

  // 2. Explicit AI indicators in title/snippet/URL path are flagged
  assert.equal(
    isAiGeneratedImageResult(
      {
        title: 'AI Generated Tropical Reef Fish',
        url: 'https://example.com/gallery/reef',
        imgSrc: 'https://example.com/reef.jpg',
        displayDomain: 'example.com',
      },
      'fishes'
    ),
    true
  );
  assert.equal(
    isAiGeneratedImageResult(
      {
        title: 'Coral Aquarium',
        snippet: 'Made with AI using Stable Diffusion XL and ComfyUI',
        url: 'https://example.com/post/42',
        imgSrc: 'https://example.com/42.jpg',
        displayDomain: 'example.com',
      },
      'fishes'
    ),
    true
  );
  assert.equal(
    isAiGeneratedImageResult(
      {
        title: 'Colorful Koi',
        url: 'https://example.com/midjourney-koi-wallpaper',
        imgSrc: 'https://example.com/img.jpg',
        displayDomain: 'example.com',
      },
      'fishes'
    ),
    true
  );

  // 3. Normal non-AI photography and illustrations are NOT flagged
  assert.equal(
    isAiGeneratedImageResult(
      {
        title: 'Ocean Fish - National Geographic Wildlife Photography',
        snippet: 'Clownfish swimming in Pacific coral reef',
        url: 'https://nationalgeographic.com/animals/fish/clownfish',
        imgSrc: 'https://i.natgeofe.com/clownfish.jpg',
        displayDomain: 'nationalgeographic.com',
      },
      'fishes'
    ),
    false
  );

  // 4. Explicit AI queries bypass filtering, and upstream queries stay clean (no -operator chains)
  assert.equal(
    isAiGeneratedImageResult(
      {
        title: 'Midjourney Coral Reef',
        url: 'https://civitai.com/images/12345',
        imgSrc: 'https://image.civitai.com/abc.jpg',
        displayDomain: 'civitai.com',
      },
      'midjourney coral reef'
    ),
    false
  );
  assert.equal(
    applyHideAiImageQueryExclusions('midjourney coral reef', 'midjourney coral reef', true),
    'midjourney coral reef'
  );
  assert.equal(
    applyHideAiImageQueryExclusions('fishes photography', 'fishes', true),
    'fishes photography'
  );
  assert.equal(
    applyHideAiImageQueryExclusions('fishes photography', 'fishes', false),
    'fishes photography'
  );
});

test('filterAiImagesWithVision screens inlineData thumbnails in chunks of 20, fails open on error/PROHIBITED_CONTENT, and never leaks safety-blocked items', async () => {
  const { filterAiImagesWithVision } = await import('./videoClassifier.ts');

  const tinyJpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const oversizedBytes = new Uint8Array(250 * 1024);

  const mockFetch = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('vector.svg')) {
      return new Response(svgBytes, {
        status: 200,
        headers: { 'content-type': 'image/svg+xml' },
      });
    }
    if (url.includes('huge.jpg')) {
      return new Response(oversizedBytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg', 'content-length': String(oversizedBytes.byteLength) },
      });
    }
    return new Response(tinyJpegBytes, {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    });
  }) as typeof fetch;

  const sampleItems = [
    {
      title: 'Real Ocean Reef Fish',
      url: 'https://natgeo.com/fish-1',
      thumbnail: 'https://cdn.natgeo.com/fish-1.jpg',
      imgSrc: 'https://cdn.natgeo.com/fish-1.jpg',
      displayDomain: 'natgeo.com',
    },
    {
      title: 'Glossy Tropical Fish',
      url: 'https://example.com/ai-fish',
      thumbnail: 'https://example.com/ai-fish.jpg',
      imgSrc: 'https://example.com/ai-fish.jpg',
      displayDomain: 'example.com',
    },
    {
      title: 'Diagram SVG',
      url: 'https://example.com/diagram',
      thumbnail: 'https://example.com/vector.svg',
      imgSrc: 'https://example.com/vector.svg',
      displayDomain: 'example.com',
    },
    {
      title: 'Oversized Raw Photo',
      url: 'https://example.com/huge',
      thumbnail: 'https://example.com/huge.jpg',
      imgSrc: 'https://example.com/huge.jpg',
      displayDomain: 'example.com',
    },
    // Permanent minor-safety item MUST be dropped silently and NEVER appear in flagged/blockedAiImages
    {
      title: 'Underage preteen csam forbidden',
      url: 'https://bad.example.com/forbidden',
      thumbnail: 'https://bad.example.com/forbidden.jpg',
      imgSrc: 'https://bad.example.com/forbidden.jpg',
      displayDomain: 'bad.example.com',
    },
  ];

  const receivedModels: string[] = [];
  const receivedPartsCounts: number[] = [];

  const res = await filterAiImagesWithVision(sampleItems, 'fishes', {
    hideAiImages: true,
    apiKey: 'test-key',
    fetchImpl: mockFetch,
    generateContentImpl: async ({ model, contents }) => {
      receivedModels.push(model);
      const parts = (contents as { parts?: unknown[] })?.parts || [];
      receivedPartsCounts.push(parts.length);
      return {
        text: JSON.stringify({
          flagged: [{ index: 1, reason: 'Plastic AI skin & garbled background text' }],
        }),
      };
    },
  });

  assert.deepEqual(receivedModels, ['gemini-2.5-flash-lite']);
  // 1 prompt + 2 valid fetched images (index 0 & 1; SVG index 2, oversized index 3, safety-dropped index 4 skipped) * 2 parts = 5 parts
  assert.deepEqual(receivedPartsCounts, [5]);
  assert.equal(res.flagged.length, 1);
  assert.equal(res.flagged[0].url, 'https://example.com/ai-fish');
  assert.equal(res.flagged[0].source, 'vision');
  assert.equal(res.flagged[0].reason, 'Plastic AI skin & garbled background text');
  assert.equal(res.visionStatus.ran, true);
  assert.equal(res.visionStatus.modelUsed, 'gemini-2.5-flash-lite');
  assert.equal(res.visionStatus.imagesInspected, 2);
  assert.equal(res.visionStatus.flaggedCount, 1);
  assert.equal(res.visionStatus.error, undefined);
  // Kept should contain index 0, 2, 3 (index 1 flagged as AI, index 4 silently dropped by minor-safety guard)
  assert.equal(res.kept.length, 3);
  assert.equal(
    res.kept.some((k) => k.url.includes('forbidden')) || res.flagged.some((f) => f.url.includes('forbidden')),
    false,
    'Minor-safety blocked items must NEVER appear in kept or blockedAiImages'
  );

  // Model fallback chain: 503 on gemini-2.5-flash-lite -> 404 on gemini-2.5-flash -> succeeds on gemini-3.1-flash-lite-preview
  const fallbackAttemptedModels: string[] = [];
  const fallbackRes = await filterAiImagesWithVision(sampleItems.slice(0, 2), 'fishes', {
    hideAiImages: true,
    apiKey: 'test-key',
    fetchImpl: mockFetch,
    generateContentImpl: async ({ model }) => {
      fallbackAttemptedModels.push(model);
      if (model === 'gemini-2.5-flash-lite') {
        const err = new Error('503 UNAVAILABLE: service overloaded') as Error & { status?: number };
        err.status = 503;
        throw err;
      }
      if (model === 'gemini-2.5-flash') {
        const err = new Error('404 NOT_FOUND: model unavailable') as Error & { status?: number };
        err.status = 404;
        throw err;
      }
      return {
        text: JSON.stringify({
          flagged: [{ index: 1, reason: 'Synthetic gloss caught by fallback model' }],
        }),
      };
    },
  });
  assert.deepEqual(fallbackAttemptedModels, [
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-3.1-flash-lite-preview',
  ]);
  assert.equal(fallbackRes.flagged.length, 1);
  assert.equal(fallbackRes.visionStatus.ran, true);
  assert.equal(fallbackRes.visionStatus.modelUsed, 'gemini-3.1-flash-lite-preview');
  assert.equal(fallbackRes.visionStatus.imagesInspected, 2);
  assert.equal(fallbackRes.visionStatus.flaggedCount, 1);

  // Explicit AI query skips vision screening completely
  let calledForAiQuery = false;
  const aiQueryRes = await filterAiImagesWithVision(sampleItems.slice(0, 2), 'midjourney neon fish', {
    hideAiImages: true,
    apiKey: 'test-key',
    fetchImpl: mockFetch,
    generateContentImpl: async () => {
      calledForAiQuery = true;
      return { text: '{"flagged":[{"index":0,"reason":"AI"}]}' };
    },
  });
  assert.equal(calledForAiQuery, false);
  assert.equal(aiQueryRes.kept.length, 2);
  assert.equal(aiQueryRes.flagged.length, 0);
  assert.equal(aiQueryRes.visionStatus.ran, false);

  // Fail-open on PROHIBITED_CONTENT or timeout/error
  const refusedRes = await filterAiImagesWithVision(sampleItems.slice(0, 2), 'fishes', {
    hideAiImages: true,
    apiKey: 'test-key',
    fetchImpl: mockFetch,
    generateContentImpl: async () => ({
      promptFeedback: { blockReason: 'PROHIBITED_CONTENT' },
      text: '',
    }),
  });
  assert.equal(refusedRes.kept.length, 2, 'AI aesthetic check must fail-open on PROHIBITED_CONTENT');
  assert.equal(refusedRes.flagged.length, 0);

  const errorRes = await filterAiImagesWithVision(sampleItems.slice(0, 2), 'fishes', {
    hideAiImages: true,
    apiKey: 'test-key',
    fetchImpl: mockFetch,
    generateContentImpl: async () => {
      throw new Error('Network timeout');
    },
  });
  assert.equal(errorRes.kept.length, 2, 'AI aesthetic check must fail-open on transient error');
  assert.equal(errorRes.flagged.length, 0);
  assert.equal(errorRes.visionStatus.ran, true);
  assert.equal(errorRes.visionStatus.imagesInspected, 0);
  assert.ok(errorRes.visionStatus.error, 'Transient failure should populate visionStatus.error');

  // Single Gemini API request per search (maxCandidates = 24): 25 candidates => 1 single model call inspecting 24 compact thumbnails
  const twentyFive = Array.from({ length: 25 }, (_, i) => ({
    title: `Fish photo ${i}`,
    url: `https://example.com/fish-${i}`,
    thumbnail: `https://example.com/fish-${i}-thumb.jpg`,
    imgSrc: `https://example.com/fish-${i}-full.jpg`,
    displayDomain: 'example.com',
  }));
  const fetchedUrlsInSingleCallTest: string[] = [];
  const trackingFetch = (async (input: string | URL) => {
    const url = String(input);
    fetchedUrlsInSingleCallTest.push(url);
    return mockFetch(input);
  }) as typeof fetch;

  let singleCallCount = 0;
  const singleCallRes = await filterAiImagesWithVision(twentyFive, 'fishes', {
    hideAiImages: true,
    apiKey: 'test-key',
    fetchImpl: trackingFetch,
    generateContentImpl: async ({ contents }) => {
      singleCallCount++;
      const parts = (contents as { parts?: Array<{ text?: string }> })?.parts || [];
      const hasIdx22 = parts.some((p) => typeof p.text === 'string' && p.text.startsWith('[22] '));
      return {
        text: JSON.stringify({
          flagged: hasIdx22 ? [{ index: 22, reason: 'Uncanny Flux gloss' }] : [],
        }),
      };
    },
  });
  assert.equal(singleCallCount, 1, 'Expected at most 1 Gemini API request per search');
  assert.equal(fetchedUrlsInSingleCallTest.length, 24, 'Expected at most 24 compact thumbnails fetched');
  assert.ok(
    fetchedUrlsInSingleCallTest.every((u) => u.endsWith('-thumb.jpg')),
    'Expected Vision screener to prefer compact thumbnail URLs over full-res imgSrc'
  );
  assert.equal(singleCallRes.flagged.length, 1);
  assert.equal(singleCallRes.flagged[0].url, 'https://example.com/fish-22');
  assert.equal(singleCallRes.kept.length, 24);
  assert.equal(singleCallRes.visionStatus.imagesInspected, 24);
  assert.equal(singleCallRes.visionStatus.flaggedCount, 1);

  // 120KB default byte cap skips 130KB responses (even without Content-Length header) and falls back to imgSrc only when thumbnail is missing
  const over120KbBytes = new Uint8Array(130 * 1024);
  const capFetchedUrls: string[] = [];
  const capFetch = (async (input: string | URL) => {
    const url = String(input);
    capFetchedUrls.push(url);
    if (url.includes('over120kb.jpg')) {
      return new Response(over120KbBytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }
    return new Response(tinyJpegBytes, {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    });
  }) as typeof fetch;
  const capRes = await filterAiImagesWithVision(
    [
      {
        title: 'Heavy Thumbnail',
        url: 'https://example.com/heavy',
        thumbnail: 'https://example.com/over120kb.jpg',
        imgSrc: 'https://example.com/heavy-full.jpg',
        displayDomain: 'example.com',
      },
      {
        title: 'ImgSrc Fallback Only',
        url: 'https://example.com/fallback',
        imgSrc: 'https://example.com/fallback-only.jpg',
        displayDomain: 'example.com',
      },
    ],
    'fishes',
    {
      hideAiImages: true,
      apiKey: 'test-key',
      fetchImpl: capFetch,
      generateContentImpl: async () => ({ text: JSON.stringify({ flagged: [] }) }),
    }
  );
  assert.deepEqual(capFetchedUrls, [
    'https://example.com/over120kb.jpg',
    'https://example.com/fallback-only.jpg',
  ]);
  assert.equal(capRes.visionStatus.imagesInspected, 1, 'Expected >120KB thumbnail to be skipped and missing-thumbnail item to inspect imgSrc');

  // 60-second cooldown on 429 / RESOURCE_EXHAUSTED: skips Vision cleanly during cooldown and resumes after 60s
  const { resetVisionRateLimitCooldown } = await import('./videoClassifier.ts');
  resetVisionRateLimitCooldown();
  const baseNow = 1_700_000_000_000;
  let callsDuringCooldownTest = 0;

  const rateLimitedRes = await filterAiImagesWithVision(sampleItems.slice(0, 2), 'fishes', {
    hideAiImages: true,
    apiKey: 'test-key',
    nowMs: baseNow,
    cooldownMs: 60_000,
    fetchImpl: mockFetch,
    generateContentImpl: async () => {
      callsDuringCooldownTest++;
      const err = new Error('429 RESOURCE_EXHAUSTED: quota exceeded') as Error & { status?: number };
      err.status = 429;
      throw err;
    },
  });
  assert.equal(callsDuringCooldownTest, 1);
  assert.equal(rateLimitedRes.kept.length, 2);
  assert.equal(rateLimitedRes.visionStatus.error, 'cooldown (429)');

  // Subsequent call 10s later must NOT invoke Gemini or fetch thumbnails
  const skippedRes = await filterAiImagesWithVision(sampleItems.slice(0, 2), 'fishes', {
    hideAiImages: true,
    apiKey: 'test-key',
    nowMs: baseNow + 10_000,
    fetchImpl: mockFetch,
    generateContentImpl: async () => {
      callsDuringCooldownTest++;
      return { text: '{"flagged":[]}' };
    },
  });
  assert.equal(callsDuringCooldownTest, 1, 'Expected 0 Gemini calls during 60s 429 cooldown');
  assert.equal(skippedRes.visionStatus.ran, false);
  assert.equal(skippedRes.visionStatus.error, 'cooldown (429)');
  assert.equal(skippedRes.kept.length, 2);

  // Call 61s later resumes normally
  const resumedRes = await filterAiImagesWithVision(sampleItems.slice(0, 2), 'fishes', {
    hideAiImages: true,
    apiKey: 'test-key',
    nowMs: baseNow + 61_000,
    fetchImpl: mockFetch,
    generateContentImpl: async () => {
      callsDuringCooldownTest++;
      return { text: JSON.stringify({ flagged: [{ index: 1, reason: 'Synthetic gloss' }] }) };
    },
  });
  assert.equal(callsDuringCooldownTest, 2, 'Expected Vision to resume after 60s cooldown expires');
  assert.equal(resumedRes.visionStatus.ran, true);
  assert.equal(resumedRes.visionStatus.imagesInspected, 2);
  assert.equal(resumedRes.flagged.length, 1);
  resetVisionRateLimitCooldown();
});




