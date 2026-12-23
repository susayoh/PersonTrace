import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEntityGraph, normalizeOrgName } from './entityGraphBuilder';
import type { CandidateProfile, PivotBundle } from '../types/persontrace';

const candidate = (confidence: number, employer: string): CandidateProfile => ({
  id: 'c1',
  label: 'Jane Example — CEO, Beta Labs',
  confidence,
  summary: '',
  locations: [],
  roles: ['CEO'],
  usernames: [],
  avatarUrls: [],
  signals: [{ type: 'employer', value: employer, weight: 0.85 }],
  sources: [],
});

const pivots: PivotBundle = {
  usernames: [],
  timelineEvents: [],
  organizations: [
    {
      id: 'org:Q200', name: 'Beta Labs', relation: 'founded', relationLabel: 'Founded',
      startDate: '2016-03-15', sourceUrl: 'https://www.wikidata.org/wiki/Q200',
      source: 'Wikidata', confidence: 92, wikidataId: 'Q200',
      aliases: ['Beta Laboratories'],
    },
    {
      id: 'org:Q100', name: 'Acme Corp', relation: 'employer', relationLabel: 'Employed by',
      startDate: '2010-06-01', endDate: '2015-01-01',
      sourceUrl: 'https://www.wikidata.org/wiki/Q100',
      source: 'Wikidata', confidence: 92, wikidataId: 'Q100',
    },
  ],
};

test('normalizeOrgName strips corporate suffixes generically', () => {
  assert.equal(normalizeOrgName('Acme Corporation, Inc.'), 'acme');
  assert.equal(normalizeOrgName('The Beta Labs LLC'), 'beta labs');
});

test('organization nodes appear with labeled, dated edges', () => {
  const graph = buildEntityGraph('Jane Example', [candidate(85, 'Beta Laboratories')], pivots, []);
  const orgs = graph.nodes.filter((n) => n.type === 'organization');
  // Employer signal "Beta Laboratories" merges into the Wikidata org via alias
  assert.equal(orgs.length, 2);
  const beta = orgs.find((n) => n.label === 'Beta Labs')!;
  assert.ok(beta.meta?.includes('Founded'));
  assert.ok(beta.meta?.includes('2016'));
  const edge = graph.edges.find((e) => e.target === beta.id && e.relation === 'founded');
  assert.ok(edge);
  assert.ok(edge!.detail?.includes('Founded'));
  const acme = orgs.find((n) => n.label === 'Acme Corp')!;
  assert.ok(acme.meta?.includes('2010–2015'));
});

test('employer signal alone creates org only for corroborated candidate', () => {
  const strong = buildEntityGraph('Jane Example', [candidate(85, 'Gamma Inc')], { usernames: [], timelineEvents: [] }, []);
  assert.equal(strong.nodes.filter((n) => n.type === 'organization').length, 1);
  const weak = buildEntityGraph('Jane Example', [candidate(30, 'Gamma Inc')], { usernames: [], timelineEvents: [] }, []);
  assert.equal(weak.nodes.filter((n) => n.type === 'organization').length, 0);
});

test('sparse seed produces no organization nodes', () => {
  const graph = buildEntityGraph('Nobody Here', [], { usernames: [], timelineEvents: [] }, []);
  assert.equal(graph.nodes.filter((n) => n.type === 'organization').length, 0);
});
