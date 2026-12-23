import test from 'node:test';
import assert from 'node:assert/strict';
import type { GoogleGenAI } from '@google/genai';
import { disambiguateResults } from './disambiguate';
import { pivotDomain, pivotEmail } from './pivoters';

test('disambiguateResults retries transient 503 and falls back to backup Gemini model', async () => {
  const calls: string[] = [];
  const fakeAi = {
    models: {
      generateContent: async (args: { model: string }) => {
        calls.push(args.model);
        if (args.model === 'gemini-3.5-flash-lite') {
          throw new Error('503 UNAVAILABLE high demand');
        }
        return {
          text: JSON.stringify({
            querySeed: 'Jane Doe',
            candidates: [
              {
                id: 'cand_1',
                label: 'Jane Doe — Staff Engineer',
                confidence: 88,
                summary: 'Engineer at Acme.',
                locations: ['Seattle, WA'],
                roles: ['Staff Engineer'],
                usernames: ['janedoe'],
                avatarUrls: [],
                signals: [{ type: 'employer', value: 'Acme', weight: 0.8 }],
                sources: [
                  {
                    title: 'Jane Doe GitHub',
                    url: 'https://github.com/janedoe',
                    snippet: 'Staff Engineer at Acme',
                    domain: 'github.com',
                  },
                ],
              },
            ],
            unassignedSources: [],
          }),
        };
      },
    },
  } as unknown as GoogleGenAI;

  const res = await disambiguateResults(
    { fullName: 'Jane Doe' },
    [
      {
        title: 'Jane Doe GitHub',
        url: 'https://github.com/janedoe',
        snippet: 'Staff Engineer at Acme',
        domain: 'github.com',
      },
    ],
    [],
    { aiClient: fakeAi, retryDelayMs: 1, backupModels: ['gemini-helium'] }
  );

  assert.deepEqual(calls, ['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-helium']);
  assert.equal(res.disambiguationMode, 'gemini');
  assert.equal(res.disambiguationModel, 'gemini-helium');
  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0].confidence, 58); // employer-only signal caps self-reported 88 at 58
});

test('pivotEmail detects OpenPGP key fingerprint from Ubuntu HKP response', async () => {
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('keyserver.ubuntu.com')) {
      return new Response(
        'info:1:1\npub:0123456789ABCDEF0123456789ABCDEF01234567:1:4096:1700000000::\n',
        { status: 200 }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  const emailRes = await pivotEmail('alice@example.org', {
    fetchImpl: mockFetch,
    dnsImpl: {
      resolveMx: async () => [{ exchange: 'aspmx.l.google.com', priority: 10 }],
    },
    timeoutMs: 2000,
  });

  assert.equal(emailRes.pgpKeyFound, true);
  assert.equal(emailRes.pgpFingerprint, '0123456789ABCDEF0123456789ABCDEF01234567');
  assert.ok(emailRes.pgpKeyserverUrl?.includes('keyserver.ubuntu.com'));
});

test('pivotDomain attaches earliest and latest Wayback Machine snapshots', async () => {
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('web.archive.org/cdx/search/cdx')) {
      return new Response(JSON.stringify([['timestamp'], ['20150412093000']]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('archive.org/wayback/available')) {
      return new Response(
        JSON.stringify({
          archived_snapshots: {
            closest: {
              available: true,
              timestamp: '20261101120000',
              url: 'https://web.archive.org/web/20261101120000/https://example.org/',
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const domRes = await pivotDomain('example.org', {
    fetchImpl: mockFetch,
    dnsImpl: {
      resolve4: async () => ['93.184.216.34'],
      resolveMx: async () => [],
      resolveNs: async () => ['ns1.example.org'],
      resolveTxt: async () => [],
    },
    timeoutMs: 2000,
  });

  assert.equal(domRes.wayback?.earliestArchiveDate, '2015-04-12');
  assert.equal(domRes.wayback?.latestArchiveDate, '2026-11-01');
  assert.equal(
    domRes.wayback?.snapshotUrl,
    'https://web.archive.org/web/20261101120000/https://example.org/'
  );
});
