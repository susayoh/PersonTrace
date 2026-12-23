import assert from 'node:assert/strict';
import test from 'node:test';
import type { PersonTraceResultBundle } from '../types/persontrace';
import { mergePartialBundle, parseSseChunk } from './streamingTrace';

const bundle = (id: string, urls: string[]): PersonTraceResultBundle => ({
  id, createdAt: '', mode: 'auto',
  seed: { fullName: 'Mira', alias: '', email: '', domain: '' },
  queriesExecuted: [], summary: '', likelyIdentity: 'Mira', confidenceLevel: 'Exploratory',
  suggestedQueries: [],
  hits: urls.map((url, i) => ({ id: `h${i}`, title: url, url, domain: 'x', platform: 'Web', engine: 'e', snippet: '' })),
  visualMatches: [], groundedLinks: [],
  pivots: { usernames: [], timelineEvents: [] },
  dHashStatus: { hasPhoto: false, dHashHex: null, localCacheHit: false, localHammingDistance: null, serverCacheHit: false, serverHammingDistance: null, serverCacheEntriesTotal: null },
  enginesUsed: [], elapsedMs: 0,
});

test('SSE parse: stage/partial/result, heartbeat + split chunks', () => {
  const wire = `: heartbeat\n\nevent: stage\ndata: {"stage":"search","status":"active"}\n\nevent: partial\ndata: {"id":"pt_1"}\n\nevent: res`;
  const first = parseSseChunk(wire);
  assert.equal(first.events.length, 2);
  assert.equal(first.rest, 'event: res');
  const second = parseSseChunk(first.rest + `ult\ndata: {"id":"pt_1","hits":[]}\n\n`);
  assert.equal(second.events[0].name, 'result');
});

test('partial merge is monotonic; final result replaces wholesale', () => {
  const p1 = bundle('pt_1', ['https://a.example/1']);
  const p2 = bundle('pt_1', ['https://b.example/2']);
  const merged = mergePartialBundle(p1, p2);
  assert.equal(merged.hits.length, 2);
  const other = mergePartialBundle(p1, bundle('pt_2', []));
  assert.equal(other.id, 'pt_2');
});
