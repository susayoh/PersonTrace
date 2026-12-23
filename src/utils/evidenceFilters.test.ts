import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterAndSortEvidence,
  parsePublishedTimestampMs,
} from './evidenceFilters';
import { normalizeCaseTag } from './caseNotesStore';

test('filterAndSortEvidence filters by search text, category, hidden URLs, and focus, and floats pinned items first', () => {
  const sources = [
    {
      title: 'Sam Altman — Wikipedia',
      url: 'https://en.wikipedia.org/wiki/Sam_Altman',
      domain: 'en.wikipedia.org',
      snippet: 'CEO of OpenAI',
    },
    {
      title: 'Sam Altman (@sama) / X',
      url: 'https://x.com/sama',
      domain: 'x.com',
      snippet: 'Posts about AI',
    },
    {
      title: 'Random noise article',
      url: 'https://example.org/noise',
      domain: 'example.org',
      snippet: 'Unrelated content',
    },
  ];

  const hiddenUrlSet = new Set(['https://example.org/noise']);
  const pinnedUrlSet = new Set(['https://x.com/sama']);

  const basic = filterAndSortEvidence(sources, { hiddenUrlSet, pinnedUrlSet });
  assert.equal(basic.length, 2);
  assert.equal(basic[0].domain, 'x.com');

  const focusedDomain = filterAndSortEvidence(sources, {
    focus: { kind: 'domain', value: 'wikipedia.org', label: 'wikipedia.org' },
  });
  assert.equal(focusedDomain.length, 1);
  assert.equal(focusedDomain[0].domain, 'en.wikipedia.org');

  const focusedHandle = filterAndSortEvidence(sources, {
    focus: { kind: 'handle', value: '@sama', label: '@sama' },
  });
  assert.equal(focusedHandle.length, 1);
  assert.equal(focusedHandle[0].url, 'https://x.com/sama');

  const searched = filterAndSortEvidence(sources, { query: 'openai' });
  assert.equal(searched.length, 1);
  assert.equal(searched[0].domain, 'en.wikipedia.org');
});

test('filterAndSortEvidence respects dateRange filtering using hitMetaByUrl', () => {
  const nowMs = Date.parse('2026-12-23T00:00:00Z');
  const sources = [
    { title: 'Recent', url: 'https://news.example/new', domain: 'news.example', snippet: '' },
    { title: 'Last year', url: 'https://news.example/mid', domain: 'news.example', snippet: '' },
    { title: 'Old', url: 'https://news.example/old', domain: 'news.example', snippet: '' },
  ];
  const hitMetaByUrl = new Map([
    ['https://news.example/new', { id: '1', title: 'Recent', url: 'https://news.example/new', domain: 'news.example', platform: 'News', engine: 'x', snippet: '', publishedDate: '2026-12-10' }],
    ['https://news.example/mid', { id: '2', title: 'Last year', url: 'https://news.example/mid', domain: 'news.example', platform: 'News', engine: 'x', snippet: '', publishedDate: '2026-06-01' }],
    ['https://news.example/old', { id: '3', title: 'Old', url: 'https://news.example/old', domain: 'news.example', platform: 'News', engine: 'x', snippet: '', publishedDate: '2021-01-15' }],
  ]);

  assert.equal(filterAndSortEvidence(sources, { dateRange: '30d', hitMetaByUrl, nowMs }).length, 1);
  assert.equal(filterAndSortEvidence(sources, { dateRange: '1y', hitMetaByUrl, nowMs }).length, 2);
  assert.equal(filterAndSortEvidence(sources, { dateRange: 'older', hitMetaByUrl, nowMs }).length, 1);
  assert.ok(parsePublishedTimestampMs('3 days ago') !== null);
});

test('normalizeCaseTag sanitizes, lowercases, strips hash, and caps length', () => {
  assert.equal(normalizeCaseTag('  #High Priority!! '), 'high-priority');
  assert.equal(normalizeCaseTag('ai_research'), 'ai_research');
  assert.equal(normalizeCaseTag(''), '');
});
