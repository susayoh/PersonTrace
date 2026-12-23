import test from 'node:test';
import assert from 'node:assert/strict';
import {
  serperWebSearch,
  serperVideoSearch,
  serperLensSearch,
  upgradeResultImageToHighRes,
  resolveSearchProviderMode,
  extractBestSerperImageCandidates,
  buildHighResProxyImageUrl,
  proxyAndUpgradeRemoteImage,
  redactSecretQueryParams,
} from './serperProvider';
import { executeMultiEngineDescriptionSerpSearch } from './descriptionSearch';
import { executeImmediateTier1SerpApiSearch } from './serpApiEngine';

test('upgradeResultImageToHighRes, extractBestSerperImageCandidates, and proxyAndUpgradeRemoteImage upgrade image URLs to >=1080p / 2048px (width=2048, quality=high)', async () => {
  const ytUpgraded = upgradeResultImageToHighRes(
    'https://i.ytimg.com/vi/a7L09L3s0_A/default.jpg?sqp=-oaymwEECHgQQw&rs=AOn4CL',
    'https://www.youtube.com/watch?v=a7L09L3s0_A'
  );
  assert.equal(ytUpgraded, 'https://i.ytimg.com/vi/a7L09L3s0_A/maxresdefault.jpg');

  const ytHq720Promoted = upgradeResultImageToHighRes(
    'https://i.ytimg.com/vi/a7L09L3s0_A/hq720.jpg?sqp=-oaymwEFCJQBEFM&rs=AOn4CL'
  );
  assert.equal(ytHq720Promoted, 'https://i.ytimg.com/vi/a7L09L3s0_A/maxresdefault.jpg');

  const googleThumbUpgraded = upgradeResultImageToHighRes(
    'https://lh3.googleusercontent.com/abc123def=w120-h90-c'
  );
  assert.equal(googleThumbUpgraded, 'https://lh3.googleusercontent.com/abc123def=w2048');

  const wikiUpgraded = upgradeResultImageToHighRes(
    'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/220px-Example.jpg'
  );
  assert.equal(
    wikiUpgraded,
    'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Example.jpg/2048px-Example.jpg'
  );

  const cdnUpgraded = upgradeResultImageToHighRes(
    'https://cdn.example.com/frames/scene1.jpg?width=320&height=180'
  );
  assert.equal(
    cdnUpgraded,
    'https://cdn.example.com/frames/scene1.jpg?width=2048&quality=high'
  );

  // Refined parsing prefers pagemap og:image or source preview over encrypted-tbn thumbnail
  const candidates = extractBestSerperImageCandidates({
    link: 'https://www.indiewire.com/features/interstellar-docking-scene',
    imageUrl: 'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTiny',
    thumbnailUrl: 'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTiny',
    pagemap: {
      metatags: [
        {
          'og:image': 'https://www.indiewire.com/wp-content/uploads/2014/11/docking.jpg?w=400',
        },
      ],
    },
  });
  assert.equal(
    candidates.primaryImage,
    'https://www.indiewire.com/wp-content/uploads/2014/11/docking.jpg?w=400'
  );

  const proxyUrl = buildHighResProxyImageUrl({
    imageUrl: candidates.primaryImage,
    sourceUrl: 'https://www.indiewire.com/features/interstellar-docking-scene',
    width: 2048,
    quality: 'high',
  });
  assert.ok(proxyUrl.startsWith('/api/image-proxy?'));
  assert.ok(proxyUrl.includes('width=2048'));
  assert.ok(proxyUrl.includes('quality=high'));

  // Test proxyAndUpgradeRemoteImage stepping down from 404 maxresdefault.jpg to hq720.jpg
  const fakeJpegBuffer = Buffer.alloc(2048, 0xff);
  const proxyOutcome = await proxyAndUpgradeRemoteImage({
    url: 'https://i.ytimg.com/vi/a7L09L3s0_A/default.jpg?sqp=-oaymwEE',
    sourceUrl: 'https://www.youtube.com/watch?v=a7L09L3s0_A',
    width: 2048,
    quality: 'high',
    fetchImpl: (async (input: any) => {
      const u = String(input);
      if (u.endsWith('/maxresdefault.jpg')) {
        return new Response('Not Found', { status: 404 });
      }
      if (u.endsWith('/hq720.jpg')) {
        return new Response(fakeJpegBuffer, {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch,
  });
  assert.equal(proxyOutcome.ok, true);
  assert.equal(proxyOutcome.resolvedUrl, 'https://i.ytimg.com/vi/a7L09L3s0_A/hq720.jpg');
});

test('serperWebSearch and serperVideoSearch send POST requests with X-API-KEY and normalize results', async () => {
  const calls: Array<{ url: string; method?: string; headers?: any; body?: any }> = [];

  const mockFetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({
      url,
      method: init?.method,
      headers: init?.headers,
      body: init?.body ? JSON.parse(init.body) : undefined,
    });

    if (url === 'https://google.serper.dev/search') {
      return new Response(
        JSON.stringify({
          organic: [
            {
              title: 'Interstellar Docking Scene Analysis',
              link: 'https://www.indiewire.com/features/interstellar-docking-scene',
              snippet: 'Hans Zimmer No Time for Caution organ cue breakdown.',
              date: 'Nov 2014',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (url === 'https://google.serper.dev/videos') {
      return new Response(
        JSON.stringify({
          videos: [
            {
              title: 'Interstellar - Docking Scene (No Time For Caution) [4K IMAX]',
              link: 'https://www.youtube.com/watch?v=a7L09L3s0_A',
              snippet: 'Cooper and TARS dock with the spinning Endurance.',
              imageUrl: 'https://i.ytimg.com/vi/a7L09L3s0_A/default.jpg',
              duration: '3:58',
              source: 'YouTube',
              channel: 'Apex Clips',
              date: '2 years ago',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const webItems = await serperWebSearch('interstellar docking scene', 20, {
    apiKey: 'test_serper_key_123456',
    fetchImpl: mockFetch,
  });

  assert.equal(webItems.length, 1);
  assert.equal(webItems[0].title, 'Interstellar Docking Scene Analysis');
  assert.equal(webItems[0].link, 'https://www.indiewire.com/features/interstellar-docking-scene');
  assert.equal(calls[0].url, 'https://google.serper.dev/search');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers['X-API-KEY'], 'test_serper_key_123456');

  const videoItems = await serperVideoSearch('interstellar docking scene', 20, {
    apiKey: 'test_serper_key_123456',
    fetchImpl: mockFetch,
  });

  assert.equal(videoItems.length, 1);
  assert.equal(videoItems[0].duration, '3:58');
  assert.equal(videoItems[0].channel, 'Apex Clips');
  assert.equal(videoItems[0].imageUrl, 'https://i.ytimg.com/vi/a7L09L3s0_A/maxresdefault.jpg');
  assert.equal(calls[1].url, 'https://google.serper.dev/videos');
});

test('serperLensSearch verifies image/* Content-Type before calling Serper and skips dead URLs with 0 credits burned', async () => {
  let serperPostCount = 0;

  const deadUrlFetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (init?.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (url === 'https://google.serper.dev/lens') {
      serperPostCount += 1;
    }
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  await assert.rejects(
    () =>
      serperLensSearch('https://litter.catbox.moe/dead_gate.jpg', {
        apiKey: 'test_serper_key_123456',
        fetchImpl: deadUrlFetch,
      }),
    /is not image\/\*/i
  );
  assert.equal(serperPostCount, 0);

  // Now test with a valid image/jpeg HEAD response
  const validFetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (init?.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }
    if (url === 'https://google.serper.dev/lens') {
      serperPostCount += 1;
      return new Response(
        JSON.stringify({
          organic: [
            {
              title: 'Interstellar Endurance Station Frame',
              source: 'YouTube',
              link: 'https://www.youtube.com/watch?v=a7L09L3s0_A',
              imageUrl: 'https://i.ytimg.com/vi/a7L09L3s0_A/maxresdefault.jpg',
              thumbnailUrl: 'https://i.ytimg.com/vi/a7L09L3s0_A/default.jpg',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const lensItems = await serperLensSearch('https://litter.catbox.moe/valid_frame.jpg', {
    apiKey: 'test_serper_key_123456',
    fetchImpl: validFetch,
  });

  assert.equal(serperPostCount, 1);
  assert.equal(lensItems.length, 1);
  assert.equal(lensItems[0].title, 'Interstellar Endurance Station Frame');
  assert.equal(lensItems[0].imageUrl, 'https://i.ytimg.com/vi/a7L09L3s0_A/maxresdefault.jpg');
});

test('Description Search auto provider routes google_videos to Serper.dev first and fails over to SerpApi on 429 quota error', async () => {
  const urlsCalled: string[] = [];

  const mockFetch = (async (input: any) => {
    const url = typeof input === 'string' ? input : input.toString();
    urlsCalled.push(url);

    if (url === 'https://google.serper.dev/videos') {
      return new Response('Rate limit exceeded', { status: 429 });
    }

    if (url.startsWith('https://serpapi.com/search.json')) {
      return new Response(
        JSON.stringify({
          video_results: [
            {
              title: 'Failover SerpApi Video Match',
              link: 'https://www.youtube.com/watch?v=a7L09L3s0_A',
              thumbnail: 'https://i.ytimg.com/vi/a7L09L3s0_A/default.jpg',
              duration: '4:05',
              platform: 'YouTube',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const res = await executeMultiEngineDescriptionSerpSearch({
    description: 'spinning docking station scene',
    engine: 'google_videos',
    providerMode: resolveSearchProviderMode('auto'),
    serperApiKey: 'test_serper_quota_exhausted',
    serpApiKey: 'test_serpapi_backup_key',
    smartQueryMode: false,
    fetchImpl: mockFetch,
  });

  assert.equal(res.serpapiStatus.called, true);
  assert.equal(res.serpapiStatus.providerUsed, 'serpapi');
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].title, 'Failover SerpApi Video Match');
  // Verify thumbnail was upgraded to 1280x720 HD maxresdefault.jpg
  assert.equal(res.results[0].thumbnail, 'https://i.ytimg.com/vi/a7L09L3s0_A/maxresdefault.jpg');
});

test('Reverse Video Search auto provider uses Serper Lens and reports hybrid when Yandex is also enabled', async () => {
  const sampleBase64 =
    'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

  const mockFetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input.toString();

    if (url.includes('litterbox.catbox.moe')) {
      return new Response('https://litter.catbox.moe/frame123.jpg', { status: 200 });
    }
    if (init?.method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }
    if (url === 'https://google.serper.dev/lens') {
      return new Response(
        JSON.stringify({
          organic: [
            {
              title: 'Serper Lens Match',
              source: 'YouTube',
              link: 'https://www.youtube.com/watch?v=a7L09L3s0_A',
              imageUrl: 'https://i.ytimg.com/vi/a7L09L3s0_A/maxresdefault.jpg',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('engine=yandex_images')) {
      return new Response(
        JSON.stringify({
          image_results: [
            {
              title: 'Yandex Visual Match',
              link: 'https://vimeo.com/99887766',
              thumbnail: 'https://i.vimeocdn.com/video/99887766_640.jpg',
              source: 'Vimeo',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const res = await executeImmediateTier1SerpApiSearch({
    frames: [
      {
        id: 'frame-1',
        timestamp: 1.5,
        formattedTime: '00:01.50',
        dataUrl: sampleBase64,
      },
    ],
    serperApiKey: 'test_serper_key_123456',
    apiKey: 'test_serpapi_key_123456',
    providerMode: 'auto',
    enableYandex: true,
    fetchImpl: mockFetch,
  });

  assert.equal(res.serpapiStatus.called, true);
  assert.equal(res.serpapiStatus.providerUsed, 'hybrid');
  assert.equal(res.serpapiStatus.callsMade, 2);
  assert.equal(res.serpapiStatus.lensMatchesCount, 1);
  assert.equal(res.serpapiStatus.yandexMatchesCount, 1);
  assert.equal(res.rankedRawMatches.length, 2);
});

test('redactSecretQueryParams masks api_key query parameters and exact secret occurrences', () => {
  const sampleSecret = 'dummy_secret_value_for_redaction_test_1234';
  const input = `GET https://serpapi.com/search.json?engine=google&api_key=${sampleSecret}&q=test failed: ${sampleSecret}`;
  const out = redactSecretQueryParams(input, sampleSecret);
  assert.equal(out.includes(sampleSecret), false);
  assert.ok(out.includes('api_key=[REDACTED]'));
  assert.ok(out.includes('failed: [REDACTED]'));

  const encoded = `Error fetching ?foo=1&api_key=other_key_value_999`;
  assert.equal(
    redactSecretQueryParams(encoded),
    'Error fetching ?foo=1&api_key=[REDACTED]'
  );
});

