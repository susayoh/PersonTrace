import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractWikipediaTitle,
  resolveSubjectAvatar,
  sanitizeHttpAvatarUrl,
} from './avatarResolver';

test('extractWikipediaTitle extracts article titles and rejects non-article or non-Wikipedia URLs', () => {
  assert.equal(
    extractWikipediaTitle('https://en.wikipedia.org/wiki/Sam_Altman'),
    'Sam_Altman'
  );
  assert.equal(
    extractWikipediaTitle('https://en.wikipedia.org/wiki/Jos%C3%A9_Silva#Career'),
    'José_Silva'
  );
  assert.equal(
    extractWikipediaTitle('https://fr.wikipedia.org/wiki/Sam_Altman'),
    'Sam_Altman'
  );
  assert.equal(
    extractWikipediaTitle('https://en.wikipedia.org/wiki/File:Sam_Altman.jpg'),
    null
  );
  assert.equal(
    extractWikipediaTitle('https://en.wikipedia.org/wiki/Special:Search'),
    null
  );
  assert.equal(
    extractWikipediaTitle('https://evil.example/wiki/Sam_Altman'),
    null
  );
  assert.equal(extractWikipediaTitle('javascript:alert(1)'), null);
});

test('sanitizeHttpAvatarUrl allows public http/https URLs and blocks unsafe or local hosts', () => {
  assert.equal(
    sanitizeHttpAvatarUrl('https://upload.wikimedia.org/wikipedia/commons/a/a1/Sam.jpg'),
    'https://upload.wikimedia.org/wikipedia/commons/a/a1/Sam.jpg'
  );
  assert.equal(sanitizeHttpAvatarUrl('javascript:alert(1)'), undefined);
  assert.equal(sanitizeHttpAvatarUrl('http://127.0.0.1/avatar.png'), undefined);
  assert.equal(sanitizeHttpAvatarUrl('http://localhost:3000/a.png'), undefined);
  assert.equal(sanitizeHttpAvatarUrl('https://169.254.169.254/latest/meta-data'), undefined);
});

test('resolveSubjectAvatar prefers Wikipedia Summary API thumbnail and description', async () => {
  let calledUrl = '';
  const mockFetch = (async (input: string | URL | Request) => {
    calledUrl = String(input);
    return new Response(
      JSON.stringify({
        type: 'standard',
        title: 'Sam Altman',
        description: 'American entrepreneur and investor (born 1985)',
        thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/sam.jpg' },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const resolved = await resolveSubjectAvatar({
    seed: { fullName: 'Sam Altman' },
    sources: [
      {
        title: 'Sam Altman - Wikipedia',
        url: 'https://en.wikipedia.org/wiki/Sam_Altman',
        snippet: 'CEO of OpenAI.',
        domain: 'en.wikipedia.org',
      },
    ],
    usernamePivots: [
      {
        platform: 'GitHub',
        handle: 'sama',
        url: 'https://github.com/sama',
        status: 'found',
        avatarUrl: 'https://avatars.githubusercontent.com/u/12345',
        checkedAt: '2026-12-23T00:00:00.000Z',
      },
    ],
    options: { fetchImpl: mockFetch, timeoutMs: 2500 },
  });

  assert.equal(calledUrl, 'https://en.wikipedia.org/api/rest_v1/page/summary/Sam_Altman');
  assert.equal(resolved.source, 'wikipedia');
  assert.equal(
    resolved.avatarUrl,
    'https://upload.wikimedia.org/wikipedia/commons/thumb/sam.jpg'
  );
  assert.equal(resolved.subjectDescription, 'American entrepreneur and investor (born 1985)');
});

test('resolveSubjectAvatar falls back to confirmed pivot avatar and Gravatar, or undefined', async () => {
  const fromPivot = await resolveSubjectAvatar({
    seed: { alias: 'octocat' },
    sources: [],
    usernamePivots: [
      {
        platform: 'GitHub',
        handle: 'octocat',
        url: 'https://github.com/octocat',
        status: 'found',
        avatarUrl: 'https://avatars.githubusercontent.com/u/583231',
        checkedAt: '2026-12-23T00:00:00.000Z',
      },
    ],
  });
  assert.equal(fromPivot.source, 'pivot');
  assert.equal(fromPivot.avatarUrl, 'https://avatars.githubusercontent.com/u/583231');

  const fromGravatar = await resolveSubjectAvatar({
    seed: { email: 'user@example.com' },
    sources: [],
    emailPivot: {
      email: 'user@example.com',
      domain: 'example.com',
      gravatarFound: true,
      gravatarUrl: 'https://www.gravatar.com/avatar/abc123?d=404',
      mxRecords: [],
      disposableLikely: false,
    },
  });
  assert.equal(fromGravatar.source, 'gravatar');
  assert.equal(fromGravatar.avatarUrl, 'https://www.gravatar.com/avatar/abc123?d=404');

  const empty = await resolveSubjectAvatar({
    seed: { fullName: 'Unknown Person' },
    sources: [],
  });
  assert.equal(empty.avatarUrl, undefined);
});
