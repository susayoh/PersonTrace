import test from 'node:test';
import assert from 'node:assert/strict';
import type { GoogleGenAI } from '@google/genai';
import {
  buildFallbackDisambiguation,
  disambiguateResults,
  formatQuerySeed,
  normalizeDisambiguationResult,
} from './disambiguate';
import type { DisambiguatedSource, PersonSeedInput } from '../../src/types/persontrace';

const SAMPLE_SEED: Partial<PersonSeedInput> = {
  fullName: 'Jane Doe',
  alias: 'janedoe',
  email: 'jane@example.com',
  domain: 'janedoe.dev',
};

const SAMPLE_SOURCES: DisambiguatedSource[] = [
  {
    title: 'Jane Doe - GitHub',
    url: 'https://github.com/janedoe',
    snippet: 'Staff Engineer in Seattle, WA working on distributed systems.',
    domain: 'github.com',
  },
  {
    title: 'Jane Doe - Personal Site',
    url: 'https://janedoe.dev',
    snippet: 'Contact: jane@example.com. Engineering notes and talks.',
    domain: 'janedoe.dev',
  },
  {
    title: 'Jane Doe - Dental Clinic',
    url: 'https://example-dental.org/team/jane-doe',
    snippet: 'Dr. Jane Doe practices dentistry in Austin, TX.',
    domain: 'example-dental.org',
  },
];

function createMockAiClient(
  handler: (args: unknown) => Promise<{ text?: string }>
): GoogleGenAI {
  return {
    models: {
      generateContent: handler,
    },
  } as unknown as GoogleGenAI;
}

test('formatQuerySeed combines present fields and falls back gracefully', () => {
  assert.equal(formatQuerySeed(SAMPLE_SEED), 'Jane Doe · janedoe · jane@example.com · janedoe.dev');
  assert.equal(formatQuerySeed({ profilePhotoDHash: 'abcd1234' }), 'avatar:abcd1234');
  assert.equal(formatQuerySeed({}), 'unspecified-seed');
});

test('disambiguateResults returns empty fallback without calling Gemini when rawSources is empty', async () => {
  let called = false;
  const aiClient = createMockAiClient(async () => {
    called = true;
    return { text: '{}' };
  });

  const result = await disambiguateResults(SAMPLE_SEED, [], [], { aiClient });

  assert.equal(called, false);
  assert.equal(result.querySeed, formatQuerySeed(SAMPLE_SEED));
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.unassignedSources, []);
});

test('disambiguateResults falls back cleanly when aiClient is null', async () => {
  const result = await disambiguateResults(SAMPLE_SEED, SAMPLE_SOURCES, [], { aiClient: null });

  assert.equal(result.querySeed, formatQuerySeed(SAMPLE_SEED));
  assert.deepEqual(result.candidates, []);
  assert.equal(result.unassignedSources.length, SAMPLE_SOURCES.length);
  assert.deepEqual(
    result.unassignedSources.map((s) => s.url),
    SAMPLE_SOURCES.map((s) => s.url)
  );
});

test('disambiguateResults falls back cleanly when Gemini throws an error', async () => {
  const aiClient = createMockAiClient(async () => {
    throw new Error('upstream 503');
  });

  const result = await disambiguateResults(SAMPLE_SEED, SAMPLE_SOURCES, [], { aiClient });

  assert.deepEqual(result.candidates, []);
  assert.equal(result.unassignedSources.length, SAMPLE_SOURCES.length);
});

test('disambiguateResults falls back cleanly when Gemini times out', async () => {
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  const aiClient = createMockAiClient(
    () =>
      new Promise<{ text?: string }>((resolve) => {
        pendingTimer = setTimeout(() => resolve({ text: '{}' }), 250);
        pendingTimer.unref?.();
      })
  );

  const result = await disambiguateResults(SAMPLE_SEED, SAMPLE_SOURCES, [], {
    aiClient,
    timeoutMs: 25,
  });

  if (pendingTimer) clearTimeout(pendingTimer);

  assert.deepEqual(result.candidates, []);
  assert.equal(result.unassignedSources.length, SAMPLE_SOURCES.length);
});

test('disambiguateResults falls back cleanly on malformed JSON or empty response text', async () => {
  const badJsonClient = createMockAiClient(async () => ({ text: 'not valid json {' }));
  const badResult = await disambiguateResults(SAMPLE_SEED, SAMPLE_SOURCES, [], {
    aiClient: badJsonClient,
  });

  assert.deepEqual(badResult.candidates, []);
  assert.equal(badResult.unassignedSources.length, SAMPLE_SOURCES.length);

  const emptyTextClient = createMockAiClient(async () => ({ text: '   ' }));
  const emptyResult = await disambiguateResults(SAMPLE_SEED, SAMPLE_SOURCES, [], {
    aiClient: emptyTextClient,
  });

  assert.deepEqual(emptyResult.candidates, []);
  assert.equal(emptyResult.unassignedSources.length, SAMPLE_SOURCES.length);
});

test('normalizeDisambiguationResult sorts candidates, clamps values, and preserves omitted sources', () => {
  const parsed = {
    querySeed: 'Jane Doe',
    candidates: [
      {
        id: 'cand_low',
        label: 'Dr. Jane Doe — Dentist (Austin, TX)',
        confidence: -12,
        summary: 'Dentist sharing only the same full name.',
        locations: ['Austin, TX', 'Austin, TX'],
        roles: ['Dentist'],
        usernames: [],
        avatarUrls: [],
        signals: [{ type: 'unknown_signal_type', value: 'Jane Doe', weight: 0.01 }],
        sources: [SAMPLE_SOURCES[2]],
      },
      {
        id: 'cand_empty',
        label: 'Should be dropped',
        confidence: 99,
        summary: 'No sources attached.',
        locations: [],
        roles: [],
        usernames: [],
        avatarUrls: [],
        signals: [],
        sources: [],
      },
      {
        id: 'cand_high',
        label: 'Jane Doe — Staff Engineer (Seattle, WA)',
        confidence: 145,
        summary: 'Matches email, domain, and username.',
        locations: ['Seattle, WA'],
        roles: ['Staff Engineer'],
        usernames: ['janedoe'],
        avatarUrls: ['https://avatars.githubusercontent.com/u/1'],
        signals: [
          { type: 'exact_email', value: 'jane@example.com', weight: 2.5 },
          { type: 'domain_match', value: 'janedoe.dev', weight: 0.85 },
        ],
        sources: [SAMPLE_SOURCES[1]],
      },
    ],
    unassignedSources: [
      SAMPLE_SOURCES[1], // duplicate of assigned URL should be skipped
    ],
  };

  const result = normalizeDisambiguationResult(parsed, SAMPLE_SEED, SAMPLE_SOURCES);

  assert.equal(result.candidates.length, 2);
  assert.equal(result.candidates[0].id, 'cand_high');
  assert.equal(result.candidates[0].confidence, 100);
  assert.equal(result.candidates[0].signals[0].weight, 1);
  assert.equal(result.candidates[0].signals[1].weight, 0.85);

  assert.equal(result.candidates[1].id, 'cand_low');
  assert.equal(result.candidates[1].confidence, 0);
  assert.deepEqual(result.candidates[1].locations, ['Austin, TX']);
  assert.equal(result.candidates[1].signals[0].type, 'name_only');
  assert.equal(result.candidates[1].signals[0].weight, 0.1);

  // SAMPLE_SOURCES[0] was omitted by the model, so it must be preserved in unassignedSources.
  assert.deepEqual(
    result.unassignedSources.map((s) => s.url),
    [SAMPLE_SOURCES[0].url]
  );
});

test('disambiguateResults returns normalized candidates from valid Gemini JSON', async () => {
  const aiClient = createMockAiClient(async () => ({
    text: JSON.stringify({
      querySeed: formatQuerySeed(SAMPLE_SEED),
      candidates: [
        {
          id: 'cand_1',
          label: 'Jane Doe — Staff Engineer (Seattle, WA)',
          confidence: 92,
          summary: 'GitHub and personal domain share email and username.',
          locations: ['Seattle, WA'],
          roles: ['Staff Engineer'],
          usernames: ['janedoe'],
          avatarUrls: [],
          signals: [
            { type: 'exact_email', value: 'jane@example.com', weight: 1.0 },
            { type: 'username_match', value: 'janedoe', weight: 0.85 },
          ],
          sources: [SAMPLE_SOURCES[0], SAMPLE_SOURCES[1]],
        },
      ],
      unassignedSources: [SAMPLE_SOURCES[2]],
    }),
  }));

  const result = await disambiguateResults(SAMPLE_SEED, SAMPLE_SOURCES, [], { aiClient });

  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].confidence, 92);
  assert.equal(result.candidates[0].sources.length, 2);
  assert.deepEqual(result.unassignedSources, [SAMPLE_SOURCES[2]]);
});

test('buildFallbackDisambiguation drops entries without a URL', () => {
  const fallback = buildFallbackDisambiguation(SAMPLE_SEED, [
    SAMPLE_SOURCES[0],
    { title: 'Broken', url: '   ', snippet: 'empty url', domain: 'example.com' },
  ]);
  assert.equal(fallback.candidates.length, 0);
  assert.equal(fallback.unassignedSources.length, 1);
  assert.equal(fallback.unassignedSources[0].url, SAMPLE_SOURCES[0].url);
});
