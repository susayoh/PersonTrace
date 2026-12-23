import assert from 'node:assert/strict';
import test from 'node:test';
import {
  enrichOrganizations,
  extractWikidataTimeline,
  finalizeTimelineEvents,
  lookupWikidataTimeline,
  parseWaybackCdx,
  parseWikidataTime,
  pickHumanEntity,
} from './timelineData';
import type { TimelineEvent } from '../../src/types/persontrace';

const time = (t: string, precision = 11) => ({
  mainsnak: { datavalue: { value: { time: t, precision } } },
});
const item = (id: string, qualifiers?: Record<string, unknown[]>) => ({
  mainsnak: { datavalue: { value: { id } } },
  ...(qualifiers ? { qualifiers } : {}),
});
const qualTime = (t: string, precision = 11) => [{ datavalue: { value: { time: t, precision } } }];
const qualItem = (id: string) => [{ datavalue: { value: { id } } }];

// Fictional person — the pipeline must be generic, never person-specific.
const claims = {
  P569: [time('+1985-03-04T00:00:00Z')],
  P108: [
    item('Q100', { P580: qualTime('+2010-06-00T00:00:00Z', 10), P582: qualTime('+2015-01-00T00:00:00Z', 10) }),
    item('Q200', { P580: qualTime('+2016-00-00T00:00:00Z', 9) }),
  ],
  P39: [
    item('Q300', { P108: qualItem('Q200'), P580: qualTime('+2018-05-01T00:00:00Z') }),
  ],
  P69: [item('Q400', { P580: qualTime('+2003-00-00T00:00:00Z', 9), P582: qualTime('+2007-00-00T00:00:00Z', 9) })],
  P166: [item('Q500', { P585: qualTime('+2020-00-00T00:00:00Z', 9) })],
  P1830: [item('Q200')],
  P551: [item('Q999', { P580: qualTime('+2012-00-00T00:00:00Z', 9) })], // residence: excluded
};
const labels = new Map([
  ['Q100', 'Acme Corp'],
  ['Q200', 'Beta Labs'],
  ['Q300', 'chief executive officer'],
  ['Q400', 'State University'],
  ['Q500', 'Inventor Prize'],
  ['Q999', 'Some City'],
]);

test('parseWikidataTime respects precision and rejects decade/BCE', () => {
  assert.deepEqual(parseWikidataTime({ time: '+1971-06-28T00:00:00Z', precision: 11 }),
    { date: '1971-06-28', precision: 'day' });
  assert.deepEqual(parseWikidataTime({ time: '+2002-06-00T00:00:00Z', precision: 10 }),
    { date: '2002-06-01', precision: 'month' });
  assert.deepEqual(parseWikidataTime({ time: '+2008-00-00T00:00:00Z', precision: 9 }),
    { date: '2008-01-01', precision: 'year' });
  assert.equal(parseWikidataTime({ time: '+1990-00-00T00:00:00Z', precision: 8 }), null);
  assert.equal(parseWikidataTime({ time: '-0100-00-00T00:00:00Z', precision: 9 }), null);
  assert.equal(parseWikidataTime(null), null);
});

test('pickHumanEntity requires human + name match', () => {
  const picked = pickHumanEntity('Jane Example', [
    { id: 'Q1', label: 'Jane Example (film)', isHuman: false, sitelinkCount: 50 },
    { id: 'Q2', label: 'Jane Example', isHuman: true, sitelinkCount: 12 },
    { id: 'Q3', label: 'John Example', isHuman: true, sitelinkCount: 99 },
  ]);
  assert.equal(picked?.id, 'Q2');
  assert.equal(pickHumanEntity('Nobody Here', [
    { id: 'Q4', label: 'Someone Else', isHuman: true },
  ]), null);
  assert.equal(pickHumanEntity('Jane Example', [
    { id: 'Q5', label: 'Jane Example', isHuman: false },
  ]), null);
});

test('extractWikidataTimeline produces life/career events and orgs, excludes residence', () => {
  const result = extractWikidataTimeline('Q42', 'Jane Example', claims, labels, 92);
  const labelsOut = result.events.map((e) => `${e.date} ${e.label}`);
  assert.ok(labelsOut.includes('1985-03-04 Born'));
  assert.ok(labelsOut.includes('2010-06-01 Joined Acme Corp'));
  assert.ok(labelsOut.includes('2015-01-01 Left Acme Corp'));
  assert.ok(labelsOut.includes('2018-05-01 Became Chief executive officer of Beta Labs'));
  assert.ok(labelsOut.includes('2003-01-01 Studied at State University'));
  assert.ok(labelsOut.includes('2020-01-01 Award: Inventor Prize'));
  assert.ok(!result.events.some((e) => e.label.includes('Some City')));
  assert.ok(result.events.every((e) => e.source === 'Wikidata' && e.sourceUrl.includes('Q42')));

  const orgNames = result.organizations.map((o) => o.name).sort();
  assert.deepEqual(orgNames, ['Acme Corp', 'Beta Labs', 'State University']);
  const beta = result.organizations.find((o) => o.name === 'Beta Labs')!;
  // owner (P1830) outranks employer/position for the same org node
  assert.equal(beta.relation, 'owner');
  assert.equal(beta.startDate, '2016-01-01');
});

test('enrichOrganizations upgrades founder relation and adds founding event', () => {
  const base = extractWikidataTimeline('Q42', 'Jane Example', claims, labels, 92);
  const enriched = enrichOrganizations(base, new Map([
    ['Q200', {
      label: 'Beta Labs',
      aliases: ['Beta Laboratories'],
      claims: {
        P112: [item('Q42')],
        P571: [time('+2016-03-15T00:00:00Z')],
      },
    }],
    ['Q100', {
      label: 'Acme Corp',
      claims: { P112: [item('Q777')], P571: [time('+1990-01-01T00:00:00Z')] },
    }],
  ]));
  const beta = enriched.organizations.find((o) => o.name === 'Beta Labs')!;
  assert.equal(beta.relation, 'founded');
  assert.equal(beta.relationLabel, 'Founded');
  assert.deepEqual(beta.aliases, ['Beta Laboratories']);
  assert.ok(enriched.events.some((e) => e.label === 'Beta Labs founded' && e.date === '2016-03-15'));
  // Not a founder of Acme -> no founding event, relation unchanged
  assert.ok(!enriched.events.some((e) => e.label === 'Acme Corp founded'));
});

test('parseWaybackCdx picks earliest capture', () => {
  const data = [
    ['urlkey', 'timestamp', 'original', 'statuscode'],
    ['com,example)/', '20150601000000', 'https://example.com/', '200'],
    ['com,example)/', '20010301000000', 'http://example.com/', '200'],
  ];
  const cap = parseWaybackCdx(data, 'https://example.com/');
  assert.equal(cap?.date, '2001-03-01');
  assert.ok(cap?.snapshotUrl.includes('20010301000000'));
  assert.equal(parseWaybackCdx([['timestamp']], 'https://x.example/'), null);
  assert.equal(parseWaybackCdx(null, 'https://x.example/'), null);
});

test('finalizeTimelineEvents dedupes and caps by importance', () => {
  const ev = (id: string, date: string, label: string, importance: number): TimelineEvent => ({
    id, date, precision: 'day', category: 'web_mention', label,
    sourceUrl: `https://example.com/${id}`, confidence: 70, importance,
  });
  const deduped = finalizeTimelineEvents([
    ev('a', '2020-01-01', 'Same Story!', 40),
    ev('b', '2020-01-01', 'same story', 80),
    ev('c', '2021-01-01', 'Other', 10),
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].id, 'b');

  const many = Array.from({ length: 250 }, (_, i) =>
    ev(`e${i}`, `20${10 + (i % 15)}-01-01`, `Event ${i}`, i));
  const capped = finalizeTimelineEvents(many, 200);
  assert.equal(capped.length, 200);
  assert.ok(capped.some((e) => e.id === 'e249'));
  assert.ok(!capped.some((e) => e.id === 'e0'));
});

test('lookupWikidataTimeline with fixture fetch; sparse name returns null', async () => {
  const entity = {
    labels: { en: { value: 'Jane Example' } },
    aliases: { en: [] },
    sitelinks: { enwiki: { title: 'Jane Example' } },
    claims: { P31: [item('Q5')], ...claims },
  };
  const labelEnt = (label: string) => ({ labels: { en: { value: label } } });
  const fetchImpl = (async (url: string) => {
    const u = String(url);
    let body: unknown = {};
    if (u.includes('wbsearchentities')) {
      body = u.includes('Nobody')
        ? { search: [] }
        : { search: [{ id: 'Q42', label: 'Jane Example' }] };
    } else if (u.includes('wbgetentities') && u.includes('ids=Q42')) {
      body = { entities: { Q42: entity } };
    } else if (u.includes('query.wikidata.org')) {
      body = { results: { bindings: [
        { org: { value: 'http://www.wikidata.org/entity/Q200' },
          inception: { value: '2016-03-15T00:00:00Z' },
          founder: { value: 'http://www.wikidata.org/entity/Q42' } },
        { org: { value: 'http://www.wikidata.org/entity/Q100' },
          inception: { value: '1990-01-01T00:00:00Z' },
          founder: { value: 'http://www.wikidata.org/entity/Q777' } },
      ] } };
    } else if (u.includes('wbgetentities') && u.includes('props=labels&')) {
      body = {
        entities: {
          Q100: labelEnt('Acme Corp'), Q200: labelEnt('Beta Labs'),
          Q300: labelEnt('chief executive officer'), Q400: labelEnt('State University'),
          Q500: labelEnt('Inventor Prize'),
        },
      };
    } else if (u.includes('wbgetentities')) {
      body = {
        entities: {
          Q100: { ...labelEnt('Acme Corp'), aliases: { en: [] } },
          Q200: { ...labelEnt('Beta Labs'), aliases: { en: [{ value: 'Beta Laboratories' }] } },
          Q400: { ...labelEnt('State University'), aliases: { en: [] } },
        },
      };
    } else if (u.includes('en.wikipedia.org')) {
      body = { query: { pages: { '1': { revisions: [{ timestamp: '2019-04-02T00:00:00Z' }] } } } };
    }
    return { ok: true, text: async () => JSON.stringify(body) } as Response;
  }) as typeof fetch;

  const result = await lookupWikidataTimeline('Jane Example', { fetchImpl });
  assert.ok(result);
  assert.equal(result!.entityId, 'Q42');
  assert.ok(result!.events.some((e) => e.label === 'Born'));
  assert.ok(result!.events.some((e) => e.label === 'Beta Labs founded'));
  assert.ok(result!.events.some((e) => e.label.startsWith('Wikipedia article created')));
  assert.equal(result!.organizations.length, 3);

  const sparse = await lookupWikidataTimeline('Nobody Here', { fetchImpl });
  assert.equal(sparse, null);
});
