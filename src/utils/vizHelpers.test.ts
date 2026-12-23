import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clusterTimelineEvents,
  fitTransform,
  graphNodeRadius,
  neighborhoodIds,
  nodeInitials,
  relativeAgeLabel,
  smartTruncateLabel,
  timelineDomain,
  timelineTicks,
  visibleLabelIds,
} from './vizHelpers';
import type { TimelineEvent } from '../types/persontrace';

const ev = (id: string, date: string, category: TimelineEvent['category'] = 'web_mention'): TimelineEvent => ({
  id, date, category, precision: 'day', label: id, sourceUrl: 'https://example.com', confidence: 80,
});

test('smartTruncateLabel keeps candidate names and domain ends', () => {
  assert.equal(smartTruncateLabel('Elon Musk — CEO, Tesla & SpaceX', 24), 'Elon Musk');
  assert.equal(smartTruncateLabel('@averyverylonghandle', 12), '@averyveryl…');
  assert.match(smartTruncateLabel('en.wikipedia.org', 13), /^en\.wik…ia\.org$/);
  assert.equal(smartTruncateLabel('Short', 24), 'Short');
});

test('nodeInitials and radius encode importance hierarchy', () => {
  assert.equal(nodeInitials('Elon Musk — CEO'), 'EM');
  assert.equal(nodeInitials('@elonmusk'), 'EL');
  assert.ok(graphNodeRadius({ id: 's', label: 'Seed', type: 'seed' }) >
    graphNodeRadius({ id: 'c', label: 'Candidate', type: 'candidate', confidence: 90 }));
  assert.ok(graphNodeRadius({ id: 'u', label: '@x', type: 'username', verified: true }, 4) >
    graphNodeRadius({ id: 'd', label: 'example.com', type: 'source_domain' }));
});

test('neighborhoodIds and fitTransform are deterministic', () => {
  const edges = [
    { source: 'a', target: 'b', relation: 'x', weight: 1 },
    { source: 'b', target: 'c', relation: 'x', weight: 1 },
  ];
  assert.deepEqual([...neighborhoodIds('b', edges)!].sort(), ['a', 'b', 'c']);
  assert.equal(neighborhoodIds(null, edges), null);
  const fit = fitTransform({ minX: 0, minY: 0, maxX: 200, maxY: 100 }, 600, 400, 50, 2);
  assert.equal(fit.k, 2);
  assert.equal(fit.x, 100);
  assert.equal(fit.y, 100);
});

test('visibleLabelIds lets priority labels win collisions', () => {
  const visible = visibleLabelIds([
    { id: 'low', x: 100, y: 100, width: 80, height: 14, priority: 1 },
    { id: 'high', x: 105, y: 102, width: 80, height: 14, priority: 10 },
    { id: 'far', x: 300, y: 100, width: 80, height: 14, priority: 2 },
  ]);
  assert.deepEqual([...visible].sort(), ['far', 'high']);
});

test('timelineTicks never duplicates labels across scales', () => {
  const ranges: Array<[string, string]> = [
    ['2026-10-01', '2026-11-30'],
    ['2026-01-01', '2026-12-31'],
    ['2015-01-01', '2026-12-31'],
    ['2026-12-01', '2026-12-23'],
  ];
  for (const [a, b] of ranges) {
    const ticks = timelineTicks(Date.parse(a), Date.parse(b), 760);
    assert.ok(ticks.length >= 2 && ticks.length <= 12, `${a}..${b}: ${ticks.length}`);
    assert.equal(new Set(ticks.map((t) => t.label)).size, ticks.length);
    assert.ok(ticks.every((t, i) => i === 0 || t.time > ticks[i - 1].time));
  }
});

test('timelineDomain pads sparse clusters humanely', () => {
  const [start, end] = timelineDomain([ev('a', '2026-12-20')]);
  assert.equal(Math.round((end - start) / 86_400_000), 42);
});

test('clusterTimelineEvents clusters per lane only', () => {
  const events = [
    ev('a', '2026-01-01'), ev('b', '2026-01-03'), ev('c', '2026-06-01'),
    ev('d', '2026-01-02', 'account_created'),
  ];
  const start = Date.parse('2026-01-01');
  const clusters = clusterTimelineEvents(events, (t) => (t - start) / 86_400_000, 26);
  assert.equal(clusters.length, 3);
  assert.equal(clusters.find((c) => c.events.length === 2)?.category, 'web_mention');
});

test('relativeAgeLabel formats past dates', () => {
  const now = Date.parse('2026-12-23');
  assert.equal(relativeAgeLabel(now, now), 'today');
  assert.equal(relativeAgeLabel(Date.parse('2024-12-23'), now), '2y ago');
});
