import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProvenanceDedupeKey,
  rankAndDeduplicateProvenanceMatches,
  verifyCandidateThumbnailsConcurrently,
} from './thumbnailVerifier';
import { dedupeNearIdenticalConditionedFrames } from './pipeline';
import {
  getVisionRateLimitRemainingMs,
  isGeminiRateLimitError,
  resetVisionRateLimitCooldown,
  triggerVisionRateLimitCooldown,
} from './videoClassifier';
import {
  DEFAULT_LIVE_RECENT_TTL_MS,
  DEFAULT_STATIC_MEDIA_TTL_MS,
} from '../../src/types/cache';
import {
  DEFAULT_LOCAL_FINGERPRINT_TTL_MS,
  evaluateFingerprintCacheMatch,
} from '../../src/utils/localSearchCache';

test('rankAndDeduplicateProvenanceMatches deduplicates YouTube ID mirrors and title+domain mirrors', () => {
  const ranked = rankAndDeduplicateProvenanceMatches({
    totalFrames: 4,
    matches: [
      {
        url: 'https://youtu.be/Wb8Tq_HD4E8',
        normalizedUrl: 'youtu.be/Wb8Tq_HD4E8',
        title: 'Official Trailer',
        domain: 'youtube.com',
        platform: 'YouTube',
        thumbnail: '',
        hits: 1,
        totalFrames: 4,
        matchedTimestamps: ['00:10.0'],
        matchedFrameIds: ['f1'],
        bestPosition: 3,
        similarityScore: 84,
      },
      {
        url: 'https://m.youtube.com/watch?v=Wb8Tq_HD4E8&t=12s',
        normalizedUrl: 'm.youtube.com/watch?v=Wb8Tq_HD4E8',
        title: 'Official Trailer',
        domain: 'youtube.com',
        platform: 'YouTube',
        thumbnail: '',
        hits: 2,
        totalFrames: 4,
        matchedTimestamps: ['00:12.0', '00:25.0'],
        matchedFrameIds: ['f2', 'f3'],
        bestPosition: 1,
        similarityScore: 91,
      },
      {
        url: 'https://example.com/news/post-a',
        normalizedUrl: 'example.com/news/post-a',
        title: 'Identical Mirror Headline About Rare Clip',
        domain: 'example.com',
        platform: 'News & Web',
        thumbnail: '',
        hits: 1,
        totalFrames: 4,
        matchedTimestamps: ['00:10.0'],
        matchedFrameIds: ['f1'],
        bestPosition: 4,
        similarityScore: 76,
      },
      {
        url: 'https://www.example.com/archive/post-a-copy',
        normalizedUrl: 'example.com/archive/post-a-copy',
        title: 'Identical Mirror Headline About Rare Clip',
        domain: 'www.example.com',
        platform: 'News & Web',
        thumbnail: '',
        hits: 1,
        totalFrames: 4,
        matchedTimestamps: ['00:25.0'],
        matchedFrameIds: ['f3'],
        bestPosition: 5,
        similarityScore: 78,
      },
    ],
  });

  assert.equal(ranked.length, 2, 'Expected YouTube variants and title+domain mirror to merge');
  assert.equal(ranked[0].hits, 3);
  assert.equal(ranked[0].matchedTimestamps.length, 3);
  assert.equal(ranked[0].bestPosition, 1);
  assert.equal(buildProvenanceDedupeKey({ url: 'https://www.youtube.com/shorts/Wb8Tq_HD4E8' }).primaryKey, 'yt:Wb8Tq_HD4E8');
});

test('rankAndDeduplicateProvenanceMatches never fabricates publish dates or flags zero-hit items', () => {
  const ranked = rankAndDeduplicateProvenanceMatches({
    totalFrames: 4,
    matches: [
      {
        url: 'https://www.marvel.com/movies/example',
        normalizedUrl: 'marvel.com/movies/example',
        title: 'Marvel Page',
        domain: 'marvel.com',
        platform: 'News & Web',
        thumbnail: '',
        hits: 0,
        totalFrames: 4,
        matchedTimestamps: [],
        matchedFrameIds: [],
        bestPosition: 1,
      },
      {
        url: 'https://www.reddit.com/r/movies/comments/abc123',
        normalizedUrl: 'reddit.com/r/movies/comments/abc123',
        title: 'Reddit Discussion',
        domain: 'reddit.com',
        platform: 'Reddit',
        thumbnail: '',
        hits: 0,
        totalFrames: 4,
        matchedTimestamps: [],
        matchedFrameIds: [],
        bestPosition: 2,
      },
    ],
  });

  assert.equal(ranked.length, 2);
  for (const m of ranked) {
    assert.equal(m.publishedDate, undefined, 'Should not invent fake fallback publish dates');
    assert.equal(m.isEarliestKnownSource, false);
    assert.equal(m.isMostFramesMatched, false);
  }
});

test('rankAndDeduplicateProvenanceMatches ranks exact & live-verified matches ahead of unverified matches', () => {
  const ranked = rankAndDeduplicateProvenanceMatches({
    totalFrames: 4,
    matches: [
      {
        url: 'https://blog.example/unverified',
        normalizedUrl: 'blog.example/unverified',
        title: 'Unverified Mirror',
        domain: 'blog.example',
        platform: 'News & Web',
        thumbnail: '',
        hits: 1,
        totalFrames: 4,
        matchedTimestamps: ['00:05.0'],
        matchedFrameIds: ['f1'],
        bestPosition: 1,
        verifiedVisualMatchPercent: 72,
      },
      {
        url: 'https://studio.example/official',
        normalizedUrl: 'studio.example/official',
        title: 'Official Live Verified',
        domain: 'studio.example',
        platform: 'News & Web',
        thumbnail: '',
        hits: 1,
        totalFrames: 4,
        matchedTimestamps: ['00:05.0'],
        matchedFrameIds: ['f1'],
        bestPosition: 3,
        verifiedVisualMatchPercent: 72,
        isExactMatch: true,
        isLiveThumbnailVerified: true,
      } as any,
    ],
  });

  assert.equal(ranked[0].url, 'https://studio.example/official');
});

test('verifyCandidateThumbnailsConcurrently does not inflate score to 94% on unverified fallback', async () => {
  const result = await verifyCandidateThumbnailsConcurrently({
    matches: [
      {
        url: 'http://127.0.0.1:1/unreachable.jpg',
        normalizedUrl: '127.0.0.1/unreachable.jpg',
        title: 'Unreachable Candidate',
        domain: '127.0.0.1',
        platform: 'News & Web',
        thumbnail: 'http://127.0.0.1:1/unreachable.jpg',
        hits: 1,
        totalFrames: 4,
        matchedTimestamps: ['00:01.0'],
        matchedFrameIds: ['f1'],
        bestPosition: 1,
        similarityScore: 60,
      },
    ],
    referenceFrameDHashes: ['0123456789abcdef'],
    timeoutMs: 250,
  });

  assert.equal(result.verifiedCount, 0);
  const first = result.verifiedMatches[0] as any;
  assert.equal(first.isLiveThumbnailVerified, false);
  assert.ok((first.verifiedVisualMatchPercent || 0) <= 82);
});

test('dedupeNearIdenticalConditionedFrames collapses near-identical frames and keeps sharpest representative', () => {
  const { frames, dedupedCount } = dedupeNearIdenticalConditionedFrames(
    [
      {
        id: 'f1',
        timestamp: 1,
        formattedTime: '00:01.0',
        dataUrl: 'data:image/jpeg;base64,a',
        dHash64: 'ffffffffffffffff',
        sharpnessScore: 40,
        clusterIndex: 0,
        clusterSize: 1,
        blackBarsStripped: false,
      },
      {
        id: 'f2',
        timestamp: 2,
        formattedTime: '00:02.0',
        dataUrl: 'data:image/jpeg;base64,b',
        dHash64: 'fffffffffffffff0', // 4 bits diff -> same cluster
        sharpnessScore: 95,
        clusterIndex: 1,
        clusterSize: 1,
        blackBarsStripped: false,
      },
      {
        id: 'f3',
        timestamp: 10,
        formattedTime: '00:10.0',
        dataUrl: 'data:image/jpeg;base64,c',
        dHash64: '0000000000000000', // distinct scene
        sharpnessScore: 70,
        clusterIndex: 2,
        clusterSize: 1,
        blackBarsStripped: false,
      },
    ],
    4,
    8
  );

  assert.equal(dedupedCount, 1);
  assert.equal(frames.length, 2);
  assert.equal(frames[0].id, 'f2', 'Expected sharpest frame in duplicate cluster to be kept');
  assert.equal(frames[0].clusterSize, 2);
  assert.equal(frames[1].id, 'f3');
});

test('cache TTL constants and local fingerprint TTL expiration work accurately', () => {
  assert.equal(DEFAULT_STATIC_MEDIA_TTL_MS, 14 * 24 * 60 * 60 * 1000);
  assert.equal(DEFAULT_LIVE_RECENT_TTL_MS, 2 * 60 * 60 * 1000);
  assert.equal(DEFAULT_LOCAL_FINGERPRINT_TTL_MS, 30 * 24 * 60 * 60 * 1000);

  const nowMs = Date.parse('2026-12-19T00:00:00Z');
  const expiredEntry = {
    id: 'fp_old',
    videoFilename: 'old.mp4',
    cachedAt: new Date(nowMs - 31 * 24 * 60 * 60 * 1000).toISOString(),
    frameDHashes: ['ffffffffffffffff'],
    primaryDHash: 'ffffffffffffffff',
    geminiReport: {} as any,
    lensMatches: [],
    hybridMode: 'auto' as const,
  };
  const freshEntry = {
    ...expiredEntry,
    id: 'fp_fresh',
    videoFilename: 'fresh.mp4',
    cachedAt: new Date(nowMs - 10 * 24 * 60 * 60 * 1000).toISOString(),
  };

  assert.equal(
    evaluateFingerprintCacheMatch({
      queryDHashes: ['ffffffffffffffff'],
      entries: [expiredEntry],
      nowMs,
    }).hit,
    false
  );
  assert.equal(
    evaluateFingerprintCacheMatch({
      queryDHashes: ['ffffffffffffffff'],
      entries: [expiredEntry, freshEntry],
      nowMs,
    }).entry?.id,
    'fp_fresh'
  );
});

test('shared Gemini rate-limit cooldown helpers detect 429 and pause cleanly', () => {
  resetVisionRateLimitCooldown();
  assert.equal(isGeminiRateLimitError(new Error('429 RESOURCE_EXHAUSTED')), true);
  assert.equal(isGeminiRateLimitError(new Error('rate limit exceeded')), true);
  assert.equal(isGeminiRateLimitError(new Error('500 internal error')), false);

  const baseNow = 1_000_000;
  triggerVisionRateLimitCooldown(baseNow, 60_000);
  assert.equal(getVisionRateLimitRemainingMs(baseNow + 15_000), 45_000);
  assert.equal(getVisionRateLimitRemainingMs(baseNow + 65_000), 0);
  resetVisionRateLimitCooldown();
});
