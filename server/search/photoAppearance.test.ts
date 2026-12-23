import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzePhotoAppearance,
  applyAppearanceCrossChecks,
  crossCheckAppearance,
  normalizeAppearanceResponse,
  parsePhotoDataUrl,
  TRAIT_CONFIDENCE_CAPS,
} from './photoAppearance';
import { extractPhysicalFacts } from './timelineData';
import { formatPhotoAppearanceLines } from '../../src/utils/searchHelpers';
import type { CandidateProfile, WikidataPhysicalFacts } from '../../src/types/persontrace';

const NOW = new Date('2026-12-23T12:00:00Z');
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

test('normalize caps confidences, drops banned/occluded/precise-age traits', () => {
  const analysis = normalizeAppearanceResponse(
    {
      personVisible: true,
      fullBodyVisible: false,
      referenceObjectsVisible: false,
      traits: [
        { key: 'eye_color', value: 'green', confidence: 99, visibility: 'clearly_visible' },
        { key: 'hair', value: 'dark brown, short, wavy', confidence: 0.95, visibility: 'clearly_visible' },
        { key: 'age_range', value: '54', confidence: 80, visibility: 'clearly_visible' },
        { key: 'skin_tone', value: 'light, likely European heritage', confidence: 90, visibility: 'clearly_visible' },
        { key: 'distinguishing_features', value: 'tattoo on neck', confidence: 90, visibility: 'not_visible' },
        { key: 'presentation', value: 'masculine presentation', confidence: 88, visibility: 'clearly_visible' },
        { key: 'ethnicity', value: 'x', confidence: 90, visibility: 'clearly_visible' },
      ],
      heightEstimate: { min: 185, max: 188, confidence: 95 },
      weightEstimate: { min: 80, max: 85, confidence: 90 },
    },
    'test-model',
    NOW
  );
  assert.equal(analysis.status, 'ok');
  const byKey = Object.fromEntries(analysis.traits.map((t) => [t.key, t]));
  assert.equal(byKey.eye_color.confidence, TRAIT_CONFIDENCE_CAPS.eye_color);
  assert.equal(byKey.hair.confidence, TRAIT_CONFIDENCE_CAPS.hair);
  assert.equal(byKey.presentation.confidence, TRAIT_CONFIDENCE_CAPS.presentation);
  assert.ok(!byKey.age_range, 'precise age dropped');
  assert.ok(!byKey.skin_tone, 'heritage inference dropped');
  assert.ok(!byKey.distinguishing_features, 'not-visible trait dropped');
  // Headshot: height/weight explicitly not estimable despite model claims.
  assert.equal(analysis.heightEstimate.status, 'not_estimable');
  assert.equal(analysis.weightEstimate.status, 'not_estimable');
});

test('age band kept; eye color requires clear visibility', () => {
  const analysis = normalizeAppearanceResponse(
    {
      personVisible: true,
      fullBodyVisible: false,
      referenceObjectsVisible: false,
      traits: [
        { key: 'age_range', value: '50-59', confidence: 99, visibility: 'clearly_visible' },
        { key: 'eye_color', value: 'blue', confidence: 80, visibility: 'partially_visible' },
      ],
    },
    'm',
    NOW
  );
  assert.equal(analysis.traits.length, 1);
  assert.equal(analysis.traits[0].value, '50-59 years (approx.)');
  assert.equal(analysis.traits[0].confidence, TRAIT_CONFIDENCE_CAPS.age_range);
});

test('full-body + reference gates broad low-confidence size ranges', () => {
  const analysis = normalizeAppearanceResponse(
    {
      personVisible: true,
      fullBodyVisible: true,
      referenceObjectsVisible: true,
      traits: [{ key: 'build', value: 'athletic build', confidence: 99, visibility: 'clearly_visible' }],
      heightEstimate: { min: 186, max: 188, confidence: 95 },
      weightEstimate: { min: 82, max: 84, confidence: 90 },
    },
    'm',
    NOW
  );
  assert.equal(analysis.heightEstimate.status, 'range');
  assert.ok((analysis.heightEstimate.max ?? 0) - (analysis.heightEstimate.min ?? 0) >= 10);
  assert.ok(analysis.heightEstimate.confidence <= 40);
  assert.equal(analysis.weightEstimate.status, 'range');
  assert.ok((analysis.weightEstimate.max ?? 0) - (analysis.weightEstimate.min ?? 0) >= 15);
  assert.ok(analysis.weightEstimate.confidence <= 30);
  assert.equal(analysis.traits[0].confidence, TRAIT_CONFIDENCE_CAPS.build);
});

test('no person visible yields empty traits', () => {
  const analysis = normalizeAppearanceResponse(
    { personVisible: false, fullBodyVisible: false, referenceObjectsVisible: false, traits: [{ key: 'hair', value: 'black', confidence: 90, visibility: 'clearly_visible' }] },
    'm',
    NOW
  );
  assert.equal(analysis.status, 'no_person_visible');
  assert.equal(analysis.traits.length, 0);
});

test('parsePhotoDataUrl validates mime and size', () => {
  assert.ok(parsePhotoDataUrl(TINY_PNG));
  assert.equal(parsePhotoDataUrl('data:image/gif;base64,AAAA'), null);
  assert.equal(parsePhotoDataUrl('https://example.com/x.jpg'), null);
  assert.equal(parsePhotoDataUrl(null), null);
});

test('no Gemini key degrades to explicit no_key status', async () => {
  const analysis = await analyzePhotoAppearance(TINY_PNG, { aiClient: null, now: NOW });
  assert.equal(analysis.status, 'no_key');
  assert.equal(analysis.traits.length, 0);
  assert.match(formatPhotoAppearanceLines(analysis)[0], /no Gemini API key/);
});

const FACTS: WikidataPhysicalFacts = {
  entityId: 'Q317521',
  entityLabel: 'Elon Musk',
  sourceUrl: 'https://www.wikidata.org/wiki/Q317521',
  heightCm: 188,
  birthDate: '1971-06-28',
  eyeColor: 'green',
  hairColor: 'brown hair',
};

function fixtureAnalysis() {
  return normalizeAppearanceResponse(
    {
      personVisible: true,
      fullBodyVisible: true,
      referenceObjectsVisible: true,
      traits: [
        { key: 'eye_color', value: 'green', confidence: 80, visibility: 'clearly_visible' },
        { key: 'hair', value: 'dark brown, short', confidence: 85, visibility: 'clearly_visible' },
        { key: 'age_range', value: '50-59', confidence: 60, visibility: 'clearly_visible' },
      ],
      heightEstimate: { min: 180, max: 195, confidence: 35 },
    },
    'm',
    NOW
  );
}

test('cross-checks agree conservatively; color conflict is inconclusive', () => {
  const checks = crossCheckAppearance(fixtureAnalysis(), FACTS, NOW);
  assert.equal(checks.length, 4);
  assert.ok(checks.every((c) => c.verdict === 'agrees'));
  assert.ok(checks.every((c) => Math.abs(c.signalWeight) <= 0.3));

  const dyed = fixtureAnalysis();
  dyed.traits = dyed.traits.map((t) =>
    t.key === 'hair' ? { ...t, value: 'platinum blonde' } : t
  );
  const dyedChecks = crossCheckAppearance(dyed, FACTS, NOW);
  const hair = dyedChecks.find((c) => c.trait === 'Hair color');
  assert.equal(hair?.verdict, 'inconclusive');
  assert.equal(hair?.signalWeight, 0);
});

test('applyAppearanceCrossChecks is bounded and entity-matched only', () => {
  const checks = crossCheckAppearance(fixtureAnalysis(), FACTS, NOW);
  const candidates: CandidateProfile[] = [
    {
      id: 'c1', label: 'Elon Musk — CEO, Tesla', confidence: 89, summary: '',
      locations: [], roles: [], usernames: [], avatarUrls: [], signals: [], sources: [],
    },
    {
      id: 'c2', label: 'Someone Else', confidence: 40, summary: '',
      locations: [], roles: [], usernames: [], avatarUrls: [], signals: [], sources: [],
    },
  ];
  const out = applyAppearanceCrossChecks(candidates, checks, 'Elon Musk');
  assert.ok(out[0].confidence <= 90 && out[0].confidence >= 89);
  assert.equal(out[0].signals.at(-1)?.type, 'appearance_match');
  assert.equal(out[1].confidence, 40);
  assert.equal(out[1].signals.length, 0);

  // Conflict-only checks can shave at most 3 points — never tank a candidate.
  const conflict = [{ ...checks[0], verdict: 'conflicts' as const, signalWeight: -0.2 }];
  const out2 = applyAppearanceCrossChecks(candidates, conflict, 'Elon Musk');
  assert.ok(out2[0].confidence >= 86);
});

test('extractPhysicalFacts reads height/birth/eye/hair from claims', () => {
  const claims = {
    P569: [{ mainsnak: { datavalue: { value: { time: '+1971-06-28T00:00:00Z', precision: 11 } } } }],
    P2048: [{ mainsnak: { datavalue: { value: { amount: '+1.88', unit: 'http://www.wikidata.org/entity/Q11573' } } } }],
    P1340: [{ mainsnak: { datavalue: { value: { id: 'Q1088' } } } }],
    P1884: [{ mainsnak: { datavalue: { value: { id: 'Q11930' } } } }],
  };
  const labels = new Map([['Q1088', 'green'], ['Q11930', 'brown hair']]);
  const facts = extractPhysicalFacts('Q317521', 'Elon Musk', claims, labels);
  assert.equal(facts.heightCm, 188);
  assert.equal(facts.birthDate, '1971-06-28');
  assert.equal(facts.eyeColor, 'green');
  assert.equal(facts.hairColor, 'brown hair');
});

test('export lines carry estimated labeling and not-estimable sizes', () => {
  const lines = formatPhotoAppearanceLines({
    ...fixtureAnalysis(),
    crossChecks: crossCheckAppearance(fixtureAnalysis(), FACTS, NOW),
  });
  assert.ok(lines.some((l) => l.includes('Eye color: green') && l.includes('estimated from photo')));
  assert.ok(lines.some((l) => l.includes('Cross-check Height')));
  assert.ok(lines.at(-1)?.includes('AI-estimated'));
});
