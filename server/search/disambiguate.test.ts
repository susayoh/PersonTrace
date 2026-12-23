import test from 'node:test';
import assert from 'node:assert/strict';
import type { GoogleGenAI } from '@google/genai';
import {
  buildDeterministicFallbackDisambiguation,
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

test('disambiguateResults runs deterministic fallback with explicit error reason when aiClient is null', async () => {
  const result = await disambiguateResults(SAMPLE_SEED, SAMPLE_SOURCES, [], { aiClient: null });

  assert.equal(result.querySeed, formatQuerySeed(SAMPLE_SEED));
  assert.equal(result.disambiguationMode, 'deterministic_fallback');
  assert.ok(result.disambiguationError?.includes('GEMINI_API_KEY'));
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].sources.length, 2);
  // Dental clinic homonym should remain unassigned
  assert.deepEqual(
    result.unassignedSources.map((s) => s.url),
    [SAMPLE_SOURCES[2].url]
  );
});

test('disambiguateResults runs deterministic fallback and records error when Gemini throws', async () => {
  const aiClient = createMockAiClient(async () => {
    throw new Error('upstream 503');
  });

  const result = await disambiguateResults(SAMPLE_SEED, SAMPLE_SOURCES, [], { aiClient });

  assert.equal(result.disambiguationMode, 'deterministic_fallback');
  assert.ok(result.disambiguationError?.includes('upstream 503'));
  assert.equal(result.candidates.length, 1);
  assert.equal(result.unassignedSources.length, 1);
});

test('disambiguateResults runs deterministic fallback and records timeout error when Gemini times out', async () => {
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

  assert.equal(result.disambiguationMode, 'deterministic_fallback');
  assert.ok(result.disambiguationError?.includes('timed out'));
  assert.equal(result.candidates.length, 1);
});

test('disambiguateResults runs deterministic fallback on malformed JSON, empty text, or empty Gemini candidates', async () => {
  const badJsonClient = createMockAiClient(async () => ({ text: 'not valid json {' }));
  const badResult = await disambiguateResults(SAMPLE_SEED, SAMPLE_SOURCES, [], {
    aiClient: badJsonClient,
  });
  assert.equal(badResult.disambiguationMode, 'deterministic_fallback');
  assert.ok(badResult.disambiguationError);
  assert.equal(badResult.candidates.length, 1);

  const emptyTextClient = createMockAiClient(async () => ({ text: '   ' }));
  const emptyResult = await disambiguateResults(SAMPLE_SEED, SAMPLE_SOURCES, [], {
    aiClient: emptyTextClient,
  });
  assert.equal(emptyResult.disambiguationMode, 'deterministic_fallback');
  assert.ok(emptyResult.disambiguationError?.includes('empty response'));
  assert.equal(emptyResult.candidates.length, 1);

  const emptyCandidatesClient = createMockAiClient(async () => ({
    text: JSON.stringify({
      querySeed: 'Sam Altman',
      candidates: [],
      unassignedSources: SAMPLE_SOURCES,
    }),
  }));
  const samSources: DisambiguatedSource[] = [
    {
      title: 'Sam Altman - Wikipedia',
      url: 'https://en.wikipedia.org/wiki/Sam_Altman',
      snippet: 'CEO of OpenAI and former president of Y Combinator. Studied at Stanford.',
      domain: 'en.wikipedia.org',
    },
    {
      title: 'Sam Altman (@sama) / X',
      url: 'https://x.com/sama',
      snippet: 'CEO of OpenAI.',
      domain: 'x.com',
    },
    {
      title: 'Sam Altman - Forbes',
      url: 'https://www.forbes.com/profile/sam-altman/',
      snippet: 'Sam Altman leads OpenAI and previously led Y Combinator.',
      domain: 'forbes.com',
    },
  ];
  const emptyCandResult = await disambiguateResults(
    { fullName: 'Sam Altman' },
    samSources,
    [],
    { aiClient: emptyCandidatesClient }
  );
  assert.equal(emptyCandResult.disambiguationMode, 'deterministic_fallback');
  assert.ok(emptyCandResult.disambiguationError?.includes('0 candidates'));
  assert.equal(emptyCandResult.candidates.length, 1);
  assert.ok(emptyCandResult.candidates[0].label.includes('OpenAI'));
  assert.ok(emptyCandResult.candidates[0].usernames.includes('sama'));
  assert.equal(emptyCandResult.candidates[0].sources.length, 3);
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
  assert.equal(result.candidates[0].confidence, 90); // self-reported, shrunk + capped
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

  assert.equal(result.disambiguationMode, 'gemini');
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].confidence, 85); // 92 self-reported, two strong signals -> shrunk x0.92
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

test('duplicate same-title sources do not manufacture a candidate', () => {
  const dup = (n: number) => ({
    title: 'Zorina Quillfeather — ORCID',
    url: `https://orcid.org/search?q=${n}`,
    snippet: 'Zorina Quillfeather ORCID record',
    domain: 'orcid.org',
  });
  const result = buildDeterministicFallbackDisambiguation(
    { fullName: 'Zorina Quillfeather' },
    [dup(1), dup(2), dup(3)]
  );
  assert.equal(result.candidates.length, 0);
  assert.equal(result.unassignedSources.length, 1);
});

test('same-domain name-only records (distinct ORCID iDs) stay unassigned', () => {
  const rec = (id: string) => ({
    title: `Zorina Quillfeather — ORCID ${id}`,
    url: `https://orcid.org/${id}`,
    snippet: 'ORCID public record match for this name.',
    domain: 'orcid.org',
  });
  const result = buildDeterministicFallbackDisambiguation(
    { fullName: 'Zorina Quillfeather' },
    [rec('0000-0001-6315-1672'), rec('0000-0001-7976-1280'), rec('0000-0001-7473-2501')]
  );
  assert.equal(result.candidates.length, 0);
});
