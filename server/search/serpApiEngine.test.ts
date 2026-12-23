import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateAndRankRawVisualMatches,
  buildAntiWikipediaVideoFocusPromptRules,
  canonicalizeVisualMatchUrl,
  deprioritizeWikipediaLinks,
  executeImmediateTier1SerpApiSearch,
  getTempFrameImage,
  parseGoogleLensSerpApiResponse,
  parseYandexImagesSerpApiResponse,
  resolveEnableYandex,
  resolvePublicBaseUrl,
  resolveSafeSearchOff,
  storeTempFrameImage,
} from './serpApiEngine';

const SAMPLE_DATA_URL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

test('parseGoogleLensSerpApiResponse extracts both exact_matches and visual_matches', () => {
  const lensPayload = {
    exact_matches: [
      {
        position: 1,
        title: 'Official Episode 4 Clip — Scene Upload',
        link: 'https://www.youtube.com/watch?v=abc123xyz00',
        source: 'YouTube',
        thumbnail: 'https://i.ytimg.com/vi/abc123xyz00/hqdefault.jpg',
      },
    ],
    visual_matches: [
      {
        position: 1,
        title: 'Scene Breakdown Thread on Reddit',
        link: 'https://www.reddit.com/r/movies/comments/scene_breakdown/',
        source: 'Reddit',
        thumbnail: 'https://example.com/thumb2.jpg',
      },
    ],
  };

  const parsed = parseGoogleLensSerpApiResponse(lensPayload, SAMPLE_DATA_URL);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].isExactMatch, true);
  assert.equal(parsed[0].matchSubtype, 'exact_match');
  assert.equal(parsed[0].sourceEngine, 'google_lens');
  assert.equal(parsed[1].isExactMatch, false);
  assert.equal(parsed[1].matchSubtype, 'visual_match');
  assert.equal(parsed[1].sourceEngine, 'google_lens');
});

test('parseYandexImagesSerpApiResponse extracts image_results, sites, and similar_images', () => {
  const yandexPayload = {
    image_results: [
      {
        position: 1,
        title: 'Original Video Upload Archive',
        link: 'https://vimeo.com/987654321',
        source: 'Vimeo',
        thumbnail: 'https://example.com/vimeo_thumb.jpg',
      },
    ],
    sites: [
      {
        position: 1,
        title: 'Scene Breakdown Page on Yandex Sites',
        url: 'https://www.dailymotion.com/video/x8abcde',
        domain: 'dailymotion.com',
        original_image: {
          link: 'https://example.com/dm_thumb.jpg',
        },
      },
    ],
    similar_images: [
      {
        position: 2,
        title: 'Reposted Short Clip',
        link: 'https://www.tiktok.com/@creator/video/11223344',
        thumbnail: 'https://example.com/tiktok_thumb.jpg',
      },
    ],
  };

  const parsed = parseYandexImagesSerpApiResponse(yandexPayload, SAMPLE_DATA_URL);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].sourceEngine, 'yandex_images');
  assert.equal(parsed[0].matchSubtype, 'yandex_image');
  assert.equal(parsed[1].sourceEngine, 'yandex_images');
  assert.equal(parsed[1].matchSubtype, 'yandex_site');
  assert.equal(parsed[1].link, 'https://dailymotion.com/video/x8abcde');
  assert.equal(parsed[2].sourceEngine, 'yandex_images');
  assert.equal(parsed[2].matchSubtype, 'yandex_similar');
});

test('canonicalizeVisualMatchUrl strips UTM/tracking params (si, utm_*, fbclid, t, feature) and unifies YouTube URLs', () => {
  const shortUrl = 'https://youtu.be/dQw4w9WgXcQ?si=tracking123&t=45';
  const mobileUrl = 'https://m.youtube.com/watch?v=dQw4w9WgXcQ&utm_source=share&feature=youtu.be&fbclid=IwAR123';
  const shortsUrl = 'https://www.youtube.com/shorts/dQw4w9WgXcQ?si=abc999&t=12s';

  const expectedCanonical = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  assert.equal(canonicalizeVisualMatchUrl(shortUrl).canonicalUrl, expectedCanonical);
  assert.equal(canonicalizeVisualMatchUrl(mobileUrl).canonicalUrl, expectedCanonical);
  assert.equal(canonicalizeVisualMatchUrl(shortsUrl).canonicalUrl, expectedCanonical);
  assert.equal(
    canonicalizeVisualMatchUrl(shortUrl).normalizedKey,
    canonicalizeVisualMatchUrl(shortsUrl).normalizedKey
  );

  const webUrl = 'https://www.reddit.com/r/movies/comments/12345/clip_source/?utm_medium=android_app&utm_source=share&fbclid=xyz&si=111';
  assert.equal(
    canonicalizeVisualMatchUrl(webUrl).canonicalUrl,
    'https://reddit.com/r/movies/comments/12345/clip_source'
  );
});

test('aggregateAndRankRawVisualMatches stacks canonicalized YouTube URLs and weights exact_matches 3x higher than visual_matches', () => {
  const ranked = aggregateAndRankRawVisualMatches(
    [
      {
        frameId: 'f1',
        timestamp: 10,
        formattedTime: '00:10.0',
        matches: [
          {
            title: 'Two-Frame Visual Match (Weight 2)',
            link: 'https://www.reddit.com/r/videos/comments/abc123/clip/?utm_source=share',
            source: 'Reddit',
            sourceEngine: 'google_lens',
            matchSubtype: 'visual_match',
            isExactMatch: false,
            position: 1,
          },
          {
            title: 'Single-Frame Exact Match (Weight 3 -> outranks 2-frame visual_match)',
            link: 'https://vimeo.com/777888999?utm_campaign=test',
            source: 'Vimeo',
            sourceEngine: 'google_lens',
            matchSubtype: 'exact_match',
            isExactMatch: true,
            position: 2,
          },
          {
            title: 'YouTube Canonical Multi-Frame Video (youtu.be)',
            link: 'https://youtu.be/AbCdEf12345?si=share_token_1&t=19',
            source: 'YouTube',
            sourceEngine: 'google_lens',
            matchSubtype: 'visual_match',
            isExactMatch: false,
            position: 3,
          },
        ],
      },
      {
        frameId: 'f2',
        timestamp: 25,
        formattedTime: '00:25.0',
        matches: [
          {
            title: 'Two-Frame Visual Match (Weight 2)',
            link: 'https://www.reddit.com/r/videos/comments/abc123/clip/?fbclid=999',
            source: 'Reddit',
            sourceEngine: 'google_lens',
            matchSubtype: 'visual_match',
            isExactMatch: false,
            position: 1,
          },
          {
            title: 'YouTube Canonical Multi-Frame Video (m.youtube.com + exact_match)',
            link: 'https://m.youtube.com/watch?v=AbCdEf12345&feature=share&t=25',
            source: 'YouTube',
            sourceEngine: 'google_lens',
            matchSubtype: 'exact_match',
            isExactMatch: true,
            position: 2,
          },
        ],
      },
    ],
    2
  );

  assert.equal(ranked.length, 3);
  // 1st place: YouTube video matched on f1 (visual=1) + f2 (exact=3) => hits=2, weightedRankScore=4
  assert.equal(ranked[0].url, 'https://www.youtube.com/watch?v=AbCdEf12345');
  assert.equal(ranked[0].hits, 2);
  assert.equal(ranked[0].weightedRankScore, 4);
  assert.equal(ranked[0].isExactMatch, true);

  // 2nd place: Vimeo 1-frame exact_match (weightedRankScore=3) outranks Reddit 2-frame visual_match (weightedRankScore=2)
  assert.equal(ranked[1].url, 'https://vimeo.com/777888999');
  assert.equal(ranked[1].hits, 1);
  assert.equal(ranked[1].weightedRankScore, 3);
  assert.equal(ranked[1].isExactMatch, true);

  // 3rd place: Reddit 2-frame visual_match (hits=2, weightedRankScore=2)
  assert.equal(ranked[2].hits, 2);
  assert.equal(ranked[2].weightedRankScore, 2);
  assert.equal(ranked[2].isExactMatch, false);
});

test('executeImmediateTier1SerpApiSearch defaults enableYandex to false to avoid 2x credit burn, and when enabled uploads to Litterbox/ImgBB + verifies HEAD image/*', async () => {
  assert.equal(resolveEnableYandex({}), false);

  const requestedUrls: string[] = [];

  const mockFetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const method = (init?.method || 'GET').toUpperCase();
    requestedUrls.push(`${method} ${urlStr}`);

    if (urlStr === 'https://serpapi.com/image') {
      return new Response(JSON.stringify({ image_id: 'serp_img_999' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr === 'https://litterbox.catbox.moe/resources/internals/api.php') {
      return new Response('https://litter.catbox.moe/ephemeral123.jpg', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    if (urlStr === 'https://litter.catbox.moe/ephemeral123.jpg' && method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      });
    }

    const parsedUrl = new URL(urlStr);
    const engine = parsedUrl.searchParams.get('engine');

    if (engine === 'google_lens') {
      assert.equal(parsedUrl.searchParams.get('type'), 'all');
      assert.equal(parsedUrl.searchParams.get('image_id'), 'serp_img_999');
      assert.equal(parsedUrl.searchParams.get('safe'), 'off');
      return new Response(
        JSON.stringify({
          exact_matches: [
            {
              position: 1,
              title: 'Exact Clip Match on YouTube',
              link: 'https://youtu.be/exactclip01?si=track1',
              source: 'YouTube',
            },
          ],
          visual_matches: [
            {
              position: 2,
              title: 'Visual Clip Match on TikTok',
              link: 'https://www.tiktok.com/@channel/video/998877',
              source: 'TikTok',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (engine === 'yandex_images') {
      const publicImgParam = parsedUrl.searchParams.get('url') || '';
      assert.equal(
        publicImgParam,
        'https://litter.catbox.moe/ephemeral123.jpg',
        `Expected auto-expiring Litterbox image URL, got ${publicImgParam}`
      );
      return new Response(
        JSON.stringify({
          image_results: [
            {
              position: 1,
              title: 'Exact Clip Match on YouTube',
              link: 'https://www.youtube.com/watch?v=exactclip01&feature=share',
              source: 'YouTube',
            },
          ],
          sites: [
            {
              position: 2,
              title: 'Yandex Site Match',
              url: 'https://vimeo.com/55443322',
              domain: 'vimeo.com',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({}), { status: 200 });
  };

  // Run with enableYandex: true
  const result = await executeImmediateTier1SerpApiSearch({
    frames: [
      {
        id: 'f1',
        timestamp: 12.5,
        formattedTime: '00:12.5',
        dataUrl: SAMPLE_DATA_URL,
      },
    ],
    apiKey: 'test_serp_key_123',
    safeSearchOff: true,
    enableYandex: true,
    fetchImpl: mockFetch,
  });

  assert.equal(result.serpapiStatus.configured, true);
  assert.equal(result.serpapiStatus.called, true);
  assert.equal(result.serpapiStatus.enableYandex, true);
  assert.equal(result.serpapiStatus.yandexHostProvider, 'litterbox');
  assert.equal(result.serpapiStatus.callsMade, 3); // 1 serp upload + 1 google_lens + 1 yandex_images
  assert.equal(result.serpapiStatus.lensMatchesCount, 2);
  assert.equal(result.serpapiStatus.yandexMatchesCount, 2);
  assert.equal(result.serpapiStatus.yandexError, undefined);
  assert.equal(result.rankedRawMatches.length, 3);
  // Canonicalized YouTube match from both engines should be stacked at #1
  assert.equal(result.rankedRawMatches[0].url, 'https://www.youtube.com/watch?v=exactclip01');
});

test('executeImmediateTier1SerpApiSearch skips Yandex (0 Yandex credits burned) and populates serpapiStatus.yandexError when HEAD check fails', async () => {
  let yandexSerpCalls = 0;

  const mockFetchHeadBlocked: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const method = (init?.method || 'GET').toUpperCase();

    if (urlStr === 'https://serpapi.com/image') {
      return new Response(JSON.stringify({ image_id: 'serp_img_101' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr === 'https://litterbox.catbox.moe/resources/internals/api.php') {
      return new Response('https://litter.catbox.moe/blocked.jpg', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      });
    }

    if (urlStr === 'https://litter.catbox.moe/blocked.jpg' && method === 'HEAD') {
      // Simulate auth block returning text/html instead of image/*
      return new Response(null, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    const parsedUrl = new URL(urlStr);
    const engine = parsedUrl.searchParams.get('engine');
    if (engine === 'yandex_images') {
      yandexSerpCalls += 1;
    }

    if (engine === 'google_lens') {
      return new Response(
        JSON.stringify({
          exact_matches: [
            {
              position: 1,
              title: 'Lens Exact Match',
              link: 'https://www.youtube.com/watch?v=onlylens123',
              source: 'YouTube',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({}), { status: 200 });
  };

  const result = await executeImmediateTier1SerpApiSearch({
    frames: [
      {
        id: 'f1',
        timestamp: 5,
        formattedTime: '00:05.0',
        dataUrl: SAMPLE_DATA_URL,
      },
    ],
    apiKey: 'test_serp_key_123',
    enableYandex: true,
    fetchImpl: mockFetchHeadBlocked,
  });

  assert.equal(yandexSerpCalls, 0, 'Should skip Yandex SerpApi call when HEAD check is not image/*');
  assert.ok(result.serpapiStatus.yandexError);
  assert.ok(result.serpapiStatus.yandexError!.includes('text/html'));
  assert.equal(result.serpapiStatus.lensMatchesCount, 1);
});

test('storeTempFrameImage and resolvePublicBaseUrl work for /api/upload-temp-image/:id', () => {
  const stored = storeTempFrameImage({
    frameId: 'test_frame_1',
    dataUrl: SAMPLE_DATA_URL,
  });
  assert.ok(stored);
  const retrieved = getTempFrameImage(stored.id);
  assert.ok(retrieved);
  assert.equal(retrieved.buffer.length, stored.buffer.length);

  const prevAppUrl = process.env.APP_URL;
  const prevPubUrl = process.env.PUBLIC_BASE_URL;
  try {
    delete process.env.APP_URL;
    delete process.env.PUBLIC_BASE_URL;

    const pubUrl = resolvePublicBaseUrl({
      headers: { 'x-forwarded-host': 'ais-dev-demo.us-east1.run.app', 'x-forwarded-proto': 'https' },
    });
    assert.equal(pubUrl, 'https://ais-dev-demo.us-east1.run.app');

    const localUrl = resolvePublicBaseUrl({
      headers: { host: 'localhost:3000' },
    });
    assert.equal(localUrl, null);
  } finally {
    if (prevAppUrl !== undefined) process.env.APP_URL = prevAppUrl;
    if (prevPubUrl !== undefined) process.env.PUBLIC_BASE_URL = prevPubUrl;
  }
});

test('deprioritizeWikipediaLinks demotes generic Wikipedia links behind specific video links and prompt rules forbid bio fallback', () => {
  const links = deprioritizeWikipediaLinks([
    {
      title: 'Actor Name — Wikipedia Biography',
      uri: 'https://en.wikipedia.org/wiki/Actor_Name',
      domain: 'en.wikipedia.org',
    },
    {
      title: 'Specific Video Scene Upload — YouTube',
      uri: 'https://www.youtube.com/watch?v=scene998877',
      domain: 'youtube.com',
    },
  ]);

  assert.equal(links[0].domain, 'youtube.com');
  assert.equal(links[1].domain, 'en.wikipedia.org');

  const rules = buildAntiWikipediaVideoFocusPromptRules();
  assert.ok(rules.includes('Wikipedia'));
  assert.ok(rules.includes('No Exact Video Source Found'));
  assert.equal(resolveSafeSearchOff({ body: { safeSearchOff: true } }), true);
});
