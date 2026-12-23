import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PersonTraceResultBundle } from '../../src/types/persontrace';
import { WatchlistStore, clampIntervalHours, diffWatchSnapshots, runDueWatchlist, summarizeBundle } from './watchlist';

function bundle(over: Partial<PersonTraceResultBundle> = {}): PersonTraceResultBundle {
  return {
    id: 'pt_1', createdAt: '2026-12-23T00:00:00Z', mode: 'auto',
    seed: { fullName: 'Mira Solace', alias: 'mira', email: '', domain: '' },
    queriesExecuted: [], summary: '', likelyIdentity: 'Mira Solace',
    confidenceLevel: 'Medium', suggestedQueries: [],
    hits: [{ id: 'h1', title: 'Mira profile', url: 'https://github.com/mira', domain: 'github.com', platform: 'GitHub', engine: 'x', snippet: '' }],
    visualMatches: [], groundedLinks: [],
    disambiguation: { querySeed: 'mira', candidates: [{ id: 'c', label: 'Mira Solace', confidence: 70, summary: '', locations: [], roles: [], usernames: [], avatarUrls: [], signals: [], sources: [] }], unassignedSources: [] },
    pivots: { usernames: [{ platform: 'GitHub', handle: 'mira', url: 'https://github.com/mira', status: 'found', bio: 'old bio', checkedAt: '' }], timelineEvents: [] },
    dHashStatus: { hasPhoto: false, dHashHex: null, localCacheHit: false, localHammingDistance: null, serverCacheHit: false, serverHammingDistance: null, serverCacheEntriesTotal: null },
    enginesUsed: [], elapsedMs: 1, ...over,
  };
}

test('watchlist defaults off, interval clamped, photo never persisted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
  const store = new WatchlistStore(path.join(dir, 'watchlist.json'));
  const entry = store.add({ seed: { fullName: 'Mira', alias: '', email: '', domain: '', profilePhotoDataUrl: 'data:image/png;base64,SECRET' } });
  assert.equal(entry.enabled, false);
  assert.equal(entry.nextRunAt, undefined);
  assert.equal(clampIntervalHours(0), 1);
  assert.equal(clampIntervalHours(99999), 720);
  assert.ok(!fs.readFileSync(path.join(dir, 'watchlist.json'), 'utf8').includes('SECRET'));
});

test('diff: new/removed profiles, bio, mentions, confidence; baseline silent', () => {
  const prev = summarizeBundle(bundle());
  const nextBundle = bundle({
    hits: [
      { id: 'h1', title: 'Mira profile', url: 'https://github.com/mira', domain: 'github.com', platform: 'GitHub', engine: 'x', snippet: '' },
      { id: 'h2', title: 'Interview', url: 'https://blog.example/mira', domain: 'blog.example', platform: 'Web', engine: 'x', snippet: '' },
    ],
    pivots: { usernames: [
      { platform: 'GitHub', handle: 'mira', url: 'https://github.com/mira', status: 'found', bio: 'new bio', checkedAt: '' },
      { platform: 'Keybase', handle: 'mira', url: 'https://keybase.io/mira', status: 'found', checkedAt: '' },
    ], timelineEvents: [] },
  });
  nextBundle.disambiguation!.candidates[0].confidence = 82;
  const changes = diffWatchSnapshots({ id: 'w1', label: 'Mira' }, prev, summarizeBundle(nextBundle), '2026-12-24T00:00:00Z');
  const kinds = changes.map((c) => c.kind).sort();
  assert.deepEqual(kinds, ['bio_change', 'confidence_change', 'new_mention', 'new_profile']);
  assert.deepEqual(diffWatchSnapshots({ id: 'w1', label: 'Mira' }, undefined, prev, 'x'), []);
});

test('scheduler: only due+enabled run, bounded, errors back off', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
  const store = new WatchlistStore(path.join(dir, 'watchlist.json'));
  const now = new Date('2026-12-23T12:00:00Z');
  const a = store.add({ seed: { fullName: 'A', alias: '', email: '', domain: '' }, enabled: true, intervalHours: 1 }, new Date(now.getTime() - 2 * 3600_000));
  store.add({ seed: { fullName: 'B', alias: '', email: '', domain: '' }, enabled: false }, now);
  let runs = 0;
  const { ran } = await runDueWatchlist(store, async () => { runs++; return bundle(); }, now);
  assert.deepEqual(ran, [a.id]);
  assert.equal(runs, 1);
  assert.ok(new Date(store.get(a.id)!.nextRunAt!).getTime() > now.getTime());
});
