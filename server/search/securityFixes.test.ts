import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isBlockedSearxngHost,
  normalizeSearxngBaseUrl,
  resolveActiveSearxngUrl,
} from './searxngProvider';
import {
  resolveActiveSerpApiKey,
  storeTempFrameImage,
  updateRuntimeSerpPreferences,
} from './serpApiEngine';
import { resolveActiveSerperApiKey } from './serperProvider';

function withEnv(vars: Record<string, string | undefined>, fn: () => void): void {
  const saved = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    saved.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('normalizeSearxngBaseUrl accepts public http(s) instances', () => {
  withEnv({ SEARXNG_URL: undefined, SEARXNG_ALLOW_PRIVATE: undefined }, () => {
    assert.equal(
      normalizeSearxngBaseUrl('https://searx.example.com/'),
      'https://searx.example.com'
    );
    assert.equal(
      normalizeSearxngBaseUrl('https://searx.example.com/search'),
      'https://searx.example.com'
    );
    assert.equal(
      normalizeSearxngBaseUrl('http://203.0.113.10:8080'),
      'http://203.0.113.10:8080'
    );
  });
});

test('normalizeSearxngBaseUrl blocks SSRF targets from user-supplied URLs', () => {
  withEnv({ SEARXNG_URL: undefined, SEARXNG_ALLOW_PRIVATE: undefined }, () => {
    for (const bad of [
      'http://169.254.169.254/latest/meta-data',
      'http://127.0.0.1:8080',
      'http://localhost:8080',
      'http://10.0.0.5',
      'http://172.16.0.9',
      'http://192.168.1.1',
      'http://100.64.0.1',
      'http://0.0.0.0',
      'http://[::1]:8080',
      'http://printer.local',
      'file:///etc/passwd',
      'gopher://example.com',
      'https://user:pass@searx.example.com',
      'not a url',
      '',
    ]) {
      assert.equal(normalizeSearxngBaseUrl(bad), '', `should block ${bad}`);
    }
    assert.equal(isBlockedSearxngHost('metadata.google.internal'), true);
    assert.equal(isBlockedSearxngHost('searx.example.com'), false);
  });
});

test('operator-configured local SearXNG via env is still allowed', () => {
  withEnv(
    { SEARXNG_URL: 'http://127.0.0.1:8888', SEARXNG_ALLOW_PRIVATE: undefined },
    () => {
      assert.equal(resolveActiveSearxngUrl(), 'http://127.0.0.1:8888');
      // A request cannot override with a different private target.
      assert.equal(
        resolveActiveSearxngUrl({ body: { clientSearxngUrl: 'http://10.0.0.5' } }),
        'http://127.0.0.1:8888'
      );
    }
  );
  withEnv(
    { SEARXNG_URL: undefined, SEARXNG_ALLOW_PRIVATE: 'true' },
    () => {
      assert.equal(
        normalizeSearxngBaseUrl('http://192.168.1.50:8080'),
        'http://192.168.1.50:8080'
      );
    }
  );
});

test('no hardcoded SearXNG default: unconfigured resolves to empty', () => {
  withEnv({ SEARXNG_URL: undefined, SEARXNG_ALLOW_PRIVATE: undefined }, () => {
    assert.equal(resolveActiveSearxngUrl(), '');
    assert.equal(resolveActiveSearxngUrl({ headers: {}, body: {} }), '');
  });
});

test('SerpApi and Serper client keys never cross providers', () => {
  withEnv({ SERPAPI_KEY: undefined, SERPER_API_KEY: undefined }, () => {
    const req = {
      headers: {},
      body: { clientSerpApiKey: 'serpapi-key-123', clientSerperApiKey: 'serper-key-456' },
    };
    assert.equal(resolveActiveSerpApiKey(req), 'serpapi-key-123');
    assert.equal(resolveActiveSerperApiKey(req), 'serper-key-456');
    // Explicit-parameter path (the main person-trace pipeline).
    assert.equal(resolveActiveSerperApiKey(req, 'serper-key-456'), 'serper-key-456');
    assert.equal(resolveActiveSerpApiKey(req, 'serpapi-key-123'), 'serpapi-key-123');
  });
});

test('client keys planted via runtime preferences are not resolved for later requests', () => {
  withEnv({ SERPAPI_KEY: undefined, SERPER_API_KEY: undefined }, () => {
    updateRuntimeSerpPreferences({
      clientSerpApiKey: 'planted-serpapi',
      clientSerperApiKey: 'planted-serper',
    });
    try {
      assert.equal(resolveActiveSerpApiKey({ headers: {}, body: {} }), '');
      assert.equal(resolveActiveSerperApiKey({ headers: {}, body: {} }), '');
    } finally {
      updateRuntimeSerpPreferences({ clientSerpApiKey: '', clientSerperApiKey: '' });
    }
  });
});

test('temp seed-photo IDs are crypto-random and unguessable', () => {
  const dataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const a = storeTempFrameImage({ frameId: 'seed', dataUrl });
  const b = storeTempFrameImage({ frameId: 'seed', dataUrl });
  assert.ok(a && b);
  assert.notEqual(a.id, b.id);
  // seed_<24-char base64url from 18 random bytes>.png — no timestamp to enumerate.
  assert.match(a.id, /^seed_[A-Za-z0-9_-]{24}\.png$/);
});
