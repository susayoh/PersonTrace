import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  buildImageCacheKey,
  computeHexDHashHammingDistance,
  DEFAULT_LIVE_RECENT_TTL_MS,
  DEFAULT_STATIC_MEDIA_TTL_MS,
  PersonTraceCacheBundle,
} from '../../src/types/cache';
import {
  detectCacheEnvironment,
  PersonTraceCacheManager,
  isCacheableSearchPayload,
} from './cacheManager';

test('computeHexDHashHammingDistance calculates exact bit differences across 64-bit hex strings', () => {
  assert.equal(
    computeHexDHashHammingDistance('a4c8e2f19b30d765', 'a4c8e2f19b30d765'),
    0
  );
  // Flipping 1 bit in last nibble: 5 (0101) -> 4 (0100) = 1 bit
  assert.equal(
    computeHexDHashHammingDistance('a4c8e2f19b30d765', 'a4c8e2f19b30d764'),
    1
  );
  // Flipping 3 bits: 5 (0101) -> 2 (0010) = 3 bits
  assert.equal(
    computeHexDHashHammingDistance('a4c8e2f19b30d765', 'a4c8e2f19b30d762'),
    3
  );
  // Flipping 4 bits: 5 (0101) -> a (1010) = 4 bits
  assert.equal(
    computeHexDHashHammingDistance('a4c8e2f19b30d765', 'a4c8e2f19b30d76a'),
    4
  );
});

test('isCacheableSearchPayload rejects blurry/weak SerpApi responses with < 2 visual_matches and no knowledge_graph', () => {
  assert.equal(
    isCacheableSearchPayload('serpapi_lens', {
      visual_matches: [{ title: 'Only 1 weak match', link: 'https://example.com/1' }],
    }),
    false
  );
  assert.equal(
    isCacheableSearchPayload('serpapi_lens', {
      visual_matches: [],
      knowledge_graph: [{ title: 'Interstellar', link: 'https://wired.com/interstellar' }],
    }),
    true
  );
  assert.equal(
    isCacheableSearchPayload('serpapi_lens', {
      visual_matches: [
        { title: 'Match 1', link: 'https://example.com/1' },
        { title: 'Match 2', link: 'https://example.com/2' },
      ],
    }),
    true
  );
});

test('PersonTraceCacheManager matches dHash within <= 3 Hamming bits on same crop region, enforces TTL, and flags legacy builds', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persontrace-cache-test-'));
  const seedPath = path.join(tmpDir, 'seed-cache.json');
  const runtimePath = path.join(tmpDir, 'runtime-cache.json');

  let fakeNow = 1_750_000_000_000;

  const seedBundle: PersonTraceCacheBundle = {
    schemaVersion: 1,
    appVersion: '1.0.0',
    exportedAt: new Date(fakeNow).toISOString(),
    environment: 'local',
    entries: [
      {
        key: buildImageCacheKey({
          engine: 'serpapi_lens',
          dHash: 'a4c8e2f19b30d765',
          cropX: 0,
          cropY: 0,
          cropW: 100,
          cropH: 100,
        }),
        dHash: 'a4c8e2f19b30d765',
        engine: 'serpapi_lens',
        cachedAt: fakeNow - 10_000,
        ttlMs: DEFAULT_STATIC_MEDIA_TTL_MS,
        sourceBuildVersion: '1.0.0',
        data: {
          visual_matches: [
            { title: 'Seed Match 1', link: 'https://example.com/1' },
            { title: 'Seed Match 2', link: 'https://example.com/2' },
          ],
        },
      },
    ],
  };
  fs.writeFileSync(seedPath, JSON.stringify(seedBundle, null, 2), 'utf-8');

  const manager = new PersonTraceCacheManager({
    appVersion: '1.0.1',
    environment: 'local',
    seedCachePath: seedPath,
    runtimeCachePath: runtimePath,
    nowFn: () => fakeNow,
  });

  // 1. Lookup with 2-bit Hamming difference (<= 3 bits) should hit and flag isLegacyBuild: true
  const nearLookup = manager.lookup({
    engine: 'serpapi_lens',
    dHash: 'a4c8e2f19b30d766', // 5 (0101) vs 6 (0110) = 2 bits
    cropRegion: { cropX: 0, cropY: 0, cropW: 100, cropH: 100 },
  });
  assert.equal(nearLookup.hit, true);
  assert.equal(nearLookup.metadata.cached, true);
  assert.equal(nearLookup.metadata.sourceBuildVersion, '1.0.0');
  assert.equal(nearLookup.metadata.currentBuildVersion, '1.0.1');
  assert.equal(nearLookup.metadata.isLegacyBuild, true);
  assert.equal(nearLookup.metadata.hammingDistance, 2);

  // 2. Lookup with 4-bit Hamming difference (> 3 bits) should miss
  const farLookup = manager.lookup({
    engine: 'serpapi_lens',
    dHash: 'a4c8e2f19b30d76a', // 5 (0101) vs a (1010) = 4 bits
    cropRegion: { cropX: 0, cropY: 0, cropW: 100, cropH: 100 },
  });
  assert.equal(farLookup.hit, false);

  // 3. Lookup with different crop region should miss
  const cropMismatchLookup = manager.lookup({
    engine: 'serpapi_lens',
    dHash: 'a4c8e2f19b30d765',
    cropRegion: { cropX: 10, cropY: 10, cropW: 80, cropH: 80 },
  });
  assert.equal(cropMismatchLookup.hit, false);

  // 4. forceRefresh: true should bypass cache
  const forcedLookup = manager.lookup({
    engine: 'serpapi_lens',
    dHash: 'a4c8e2f19b30d765',
    forceRefresh: true,
  });
  assert.equal(forcedLookup.hit, false);

  // 5. Overwrite via set() with forceOverwrite upgrades sourceBuildVersion to 1.0.1
  const writeResult = manager.set({
    engine: 'serpapi_lens',
    dHash: 'a4c8e2f19b30d766',
    data: {
      visual_matches: [
        { title: 'Fresh Match 1', link: 'https://example.com/fresh1' },
        { title: 'Fresh Match 2', link: 'https://example.com/fresh2' },
      ],
    },
    isLiveOrRecentFrame: true,
    forceOverwrite: true,
  });
  assert.equal(writeResult.stored, true);
  assert.equal(writeResult.entry?.ttlMs, DEFAULT_LIVE_RECENT_TTL_MS);
  assert.equal(writeResult.entry?.sourceBuildVersion, '1.0.1');

  const refreshedLookup = manager.lookup({
    engine: 'serpapi_lens',
    dHash: 'a4c8e2f19b30d765',
  });
  assert.equal(refreshedLookup.hit, true);
  assert.equal(refreshedLookup.metadata.isLegacyBuild, false);
  assert.equal(refreshedLookup.metadata.sourceBuildVersion, '1.0.1');

  // 6. Advance clock past 2h TTL -> entry expires automatically
  fakeNow += DEFAULT_LIVE_RECENT_TTL_MS + 1000;
  const expiredLookup = manager.lookup({
    engine: 'serpapi_lens',
    dHash: 'a4c8e2f19b30d766',
  });
  assert.equal(expiredLookup.hit, false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('PersonTraceCacheManager importBundle (merge vs replace) and purgeLegacyEntries work accurately', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persontrace-cache-import-'));
  const seedPath = path.join(tmpDir, 'seed.json');
  const runtimePath = path.join(tmpDir, 'runtime.json');
  const nowMs = 1_760_000_000_000;

  const manager = new PersonTraceCacheManager({
    appVersion: '1.0.1',
    environment: 'electron',
    seedCachePath: seedPath,
    runtimeCachePath: runtimePath,
    nowFn: () => nowMs,
  });

  const importRes = manager.importBundle(
    {
      schemaVersion: 1,
      appVersion: '1.0.0',
      exportedAt: new Date(nowMs).toISOString(),
      environment: 'local',
      entries: [
        {
          key: 'serpapi_lens:1111222233334444_0_0_100_100',
          dHash: '1111222233334444',
          engine: 'serpapi_lens',
          cachedAt: nowMs - 5000,
          ttlMs: DEFAULT_STATIC_MEDIA_TTL_MS,
          sourceBuildVersion: '1.0.0',
          data: {
            visual_matches: [
              { title: 'Legacy 1', link: 'https://example.com/l1' },
              { title: 'Legacy 2', link: 'https://example.com/l2' },
            ],
          },
        },
        {
          key: 'serpapi_lens:5555666677778888_0_0_100_100',
          dHash: '5555666677778888',
          engine: 'serpapi_lens',
          cachedAt: nowMs - 1000,
          ttlMs: DEFAULT_STATIC_MEDIA_TTL_MS,
          sourceBuildVersion: '1.0.1',
          data: {
            visual_matches: [
              { title: 'Current 1', link: 'https://example.com/c1' },
              { title: 'Current 2', link: 'https://example.com/c2' },
            ],
          },
        },
      ],
    },
    'replace'
  );

  assert.equal(importRes.importedCount, 2);
  assert.equal(importRes.totalEntries, 2);
  assert.equal(importRes.legacyEntriesCount, 1);

  const purgeRes = manager.purgeLegacyEntries();
  assert.equal(purgeRes.purgedCount, 1);
  assert.equal(purgeRes.remainingEntries, 1);
  assert.equal(manager.getStatus().legacyEntriesCount, 0);

  assert.equal(
    detectCacheEnvironment({ USER_DATA_PATH: '/appdata/Person Trace' }),
    'electron'
  );
  assert.equal(detectCacheEnvironment({ RENDER: 'true' }), 'render');
  assert.equal(detectCacheEnvironment({}), 'local');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
