import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSavedSubjects } from './caseComparison';
import { mergeDomainPivotIntoBundle, mergeUsernamePivotIntoBundle } from './pivotMerge';
import type { PersonTraceHistoryRecord, PersonTraceResultBundle } from '../types/persontrace';

function makeBundle(overrides: Partial<PersonTraceResultBundle>): PersonTraceResultBundle {
  return {
    id: 'pt_1',
    createdAt: '2026-12-23T00:00:00Z',
    mode: 'auto',
    seed: { fullName: 'Alice Example', alias: '', email: '', domain: '' },
    queriesExecuted: [],
    summary: '',
    likelyIdentity: 'Alice Example',
    confidenceLevel: 'Medium',
    suggestedQueries: [],
    hits: [],
    visualMatches: [],
    groundedLinks: [],
    dHashStatus: {
      hasPhoto: false,
      dHashHex: null,
      localCacheHit: false,
      localHammingDistance: null,
      serverCacheHit: false,
      serverHammingDistance: null,
      serverCacheEntriesTotal: null,
    },
    enginesUsed: [],
    elapsedMs: 100,
    ...overrides,
  };
}

test('compareSavedSubjects identifies shared domains, handles, orgs, and URLs', () => {
  const left: PersonTraceHistoryRecord = {
    id: 'a',
    label: 'Sam Altman',
    searchedAt: '2026-12-23T00:00:00Z',
    mode: 'auto',
    hitCount: 2,
    hasPhoto: false,
    dHashHex: null,
    result: makeBundle({
      seed: { fullName: 'Sam Altman', alias: 'sama', email: '', domain: 'openai.com' },
      hits: [
        { id: '1', title: 'OpenAI Leadership', url: 'https://openai.com/about/', domain: 'openai.com', platform: 'Web', engine: 'x', snippet: 'CEO of OpenAI' },
      ],
    }),
  };
  const right: PersonTraceHistoryRecord = {
    id: 'b',
    label: 'Greg Brockman',
    searchedAt: '2026-12-23T00:00:00Z',
    mode: 'auto',
    hitCount: 2,
    hasPhoto: false,
    dHashHex: null,
    result: makeBundle({
      seed: { fullName: 'Greg Brockman', alias: 'gdb', email: '', domain: 'openai.com' },
      hits: [
        { id: '2', title: 'OpenAI Leadership', url: 'https://openai.com/about', domain: 'openai.com', platform: 'Web', engine: 'x', snippet: 'President of OpenAI' },
      ],
    }),
  };

  const report = compareSavedSubjects(left, right);
  assert.ok(report.sharedDomains.includes('openai.com'));
  assert.equal(report.sharedUrls.length, 1);
  assert.ok(report.overlapScore > 0);
  assert.deepEqual(report.sharedHandles, []);
});

test('mergeUsernamePivotIntoBundle and mergeDomainPivotIntoBundle deduplicate hits and append RDAP + Wayback timeline events', () => {
  const base = makeBundle({
    pivots: {
      usernames: [],
      timelineEvents: [],
    },
  });

  const userMerged = mergeUsernamePivotIntoBundle(base, [
    {
      platform: 'GitHub',
      handle: 'sama',
      url: 'https://github.com/sama',
      status: 'found',
      createdAt: '2012-03-04T00:00:00Z',
      checkedAt: '2026-12-23T00:00:00Z',
    },
  ]);
  assert.equal(userMerged.addedFound, 1);
  assert.equal(userMerged.bundle.pivots?.usernames.length, 1);
  assert.equal(userMerged.bundle.pivots?.timelineEvents.length, 1);

  // Re-merging identical hit does not duplicate
  const userMergedAgain = mergeUsernamePivotIntoBundle(userMerged.bundle, [
    {
      platform: 'GitHub',
      handle: 'sama',
      url: 'https://github.com/sama',
      status: 'found',
      createdAt: '2012-03-04T00:00:00Z',
      checkedAt: '2026-12-23T00:00:00Z',
    },
  ]);
  assert.equal(userMergedAgain.addedFound, 0);
  assert.equal(userMergedAgain.bundle.pivots?.timelineEvents.length, 1);

  const domMerged = mergeDomainPivotIntoBundle(userMergedAgain.bundle, {
    domain: 'openai.com',
    resolvedIps: ['1.2.3.4'],
    mxRecords: [],
    nsRecords: [],
    txtRecords: [],
    rdapCreatedAt: '2015-12-11T00:00:00Z',
    rdapRegistrar: 'MarkMonitor',
    wayback: {
      earliestArchiveDate: '2001-07-06',
      snapshotUrl: 'https://web.archive.org/web/*/openai.com',
      checkedAt: '2026-12-23T00:00:00Z',
    },
    checkedAt: '2026-12-23T00:00:00Z',
  });
  assert.equal(domMerged.addedEvents, 2);
  assert.equal(domMerged.bundle.pivots?.timelineEvents.length, 3);
  assert.equal(domMerged.bundle.pivots?.timelineEvents[0].date, '2001-07-06');
});
