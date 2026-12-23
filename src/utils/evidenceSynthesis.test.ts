import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEvidenceSynthesis, computeCoverageHealth } from './evidenceSynthesis';

test('coverage health flags degraded sweep honestly', () => {
  const hits = Array.from({ length: 100 }, (_, i) => ({
    platform: `S${i}`, handle: 'x', url: 'https://example.com/x',
    status: i < 80 ? 'timeout' as const : 'found' as const, checkedAt: '2026-01-01T00:00:00Z',
  }));
  const h = computeCoverageHealth(hits);
  assert.equal(h.completionPercent, 20);
  assert.equal(h.degraded, true);
  assert.match(h.note, /not evidence of absence/);
});

test('synthesis separates corroborated profiles from leads and unknowns', () => {
  const report = buildEvidenceSynthesis({
    seedLabel: 'Jane Doe',
    candidates: [{ id: 'c1', label: 'Jane Doe', confidence: 52, summary: '', locations: [], roles: [], usernames: [], avatarUrls: [], signals: [{ type: 'username_match', value: 'janedoe', weight: .8 }], sources: [{ title: 'GitHub', url: 'https://github.com/janedoe', snippet: '', domain: 'github.com' }] }],
    usernames: [
      { platform: 'GitHub', handle: 'janedoe', url: 'https://github.com/janedoe', status: 'found', derivedFromName: true, corroborated: true, checkedAt: '' },
      { platform: 'Twitch', handle: 'janedoe', url: 'https://twitch.tv/janedoe', status: 'found', derivedFromName: true, corroborated: false, checkedAt: '' },
    ],
    organizations: [{ id: 'o1', name: 'Acme', relation: 'employer', relationLabel: 'Employed by', sourceUrl: 'https://example.com', source: 'Wikidata', confidence: 90 }],
    timelineEvents: [{ id: 't1', date: '2020-01-01', precision: 'day', category: 'career', label: 'Joined Acme', sourceUrl: 'https://example.com', confidence: 90, importance: 80 }],
    enginesUsed: ['SearXNG'],
  });
  assert.match(report.headline, /1 corroborated/);
  assert.ok(report.findings.some((f) => /leads only/.test(f.text)));
  assert.ok(report.unknowns.some((u) => /Gemini/.test(u)));
  assert.equal(report.organizations[0], 'Employed by Acme');
});

test('unverified depth-2 links are leads, org noise filtered, span ordered', () => {
  const report = buildEvidenceSynthesis({
    seedLabel: 'Elon Musk',
    candidates: [],
    usernames: [
      { platform: 'bandcamp.com', handle: 'partner', url: 'https://bandcamp.com/partner', status: 'found', corroborated: false, expansionDepth: 2, checkedAt: '' },
      { platform: 'GitHub', handle: 'elonmusk', url: 'https://github.com/elonmusk', status: 'found', derivedFromName: true, corroborated: true, checkedAt: '' },
    ],
    organizations: [
      { id: 'o1', name: "Owner of Elon Musk's Tesla Roadster", relation: 'owner', relationLabel: 'Owner of', sourceUrl: 'https://example.com', source: 'Wikidata', confidence: 90 },
      { id: 'o2', name: 'X Holdings I', relation: 'owner', relationLabel: 'Owner of', sourceUrl: 'https://example.com', source: 'Wikidata', confidence: 90 },
      { id: 'o3', name: 'SpaceX', relation: 'founded', relationLabel: 'Founded', sourceUrl: 'https://example.com', source: 'Wikidata', confidence: 90 },
    ],
    timelineEvents: [
      { id: 't2', date: '2026-01-01', precision: 'day', category: 'career', label: 'Later', sourceUrl: 'https://example.com/a', confidence: 90, importance: 90 },
      { id: 't1', date: '1971-06-28', precision: 'day', category: 'life_event', label: 'Born', sourceUrl: 'https://example.com/a', confidence: 90, importance: 80 },
    ],
    enginesUsed: ['Gemini'],
  });
  assert.match(report.headline, /1 profile lead/);
  assert.deepEqual(report.organizations, ['Founded SpaceX']);
  assert.ok(report.findings.some((f) => /Timeline spans 1971–2026/.test(f.text)));
  const timelineFinding = report.findings.find((f) => /Timeline spans/.test(f.text));
  assert.equal(timelineFinding?.citations.length, 1);
});
