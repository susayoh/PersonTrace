import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveVersionStatusSummary,
  detectRuntimeLabel,
  formatLastCheckedLabel,
  readCachedReleaseCheck,
  RELEASE_CHECK_CACHE_KEY,
  RELEASE_CHECK_TTL_MS,
  resolveAppBuildMetadata,
  shouldRunSilentStartupCheck,
  truncateInstallPath,
  writeCachedReleaseCheck,
} from './appVersionMeta.ts';

test('formatLastCheckedLabel formats null, recent, and elapsed timestamps cleanly', () => {
  const now = 1_700_000_000_000;
  assert.equal(formatLastCheckedLabel(null, now), 'Not checked yet');
  assert.equal(formatLastCheckedLabel(now - 15_000, now), 'Just now');
  assert.equal(formatLastCheckedLabel(now - 5 * 60_000, now), '5 min ago');
  const older = formatLastCheckedLabel(now - 3 * 60 * 60_000, now);
  assert.ok(older.length > 0 && older !== 'Not checked yet' && !older.includes('min ago'));
});

test('truncateInstallPath preserves drive/root and executable name for long Windows paths', () => {
  const shortPath = 'C:\\Person Trace\\app.exe';
  assert.equal(truncateInstallPath(shortPath, 34), shortPath);

  const longWinPath =
    'C:\\Users\\Alexander\\AppData\\Local\\Programs\\Person Trace\\Person Trace.exe';
  const truncated = truncateInstallPath(longWinPath, 34);
  assert.ok(truncated.length <= 34, `Expected <= 34 chars, got ${truncated.length}: ${truncated}`);
  assert.ok(truncated.startsWith('C:\\'));
  assert.ok(truncated.endsWith('Person Trace.exe'));
  assert.ok(truncated.includes('…'));
});

test('detectRuntimeLabel identifies Electron and Web browsers cleanly', () => {
  assert.equal(
    detectRuntimeLabel(
      'Mozilla/5.0 Chrome/134.0.0.0 Electron/35.1.2 Safari/537.36',
      true
    ),
    'Electron 35.1 · Chromium 134'
  );
  assert.equal(
    detectRuntimeLabel(
      'Mozilla/5.0 (Windows NT 10.0) Chrome/132.0.0.0 Safari/537.36',
      false
    ),
    'Chromium 132 (Web)'
  );
});

test('resolveAppBuildMetadata returns desktop vs web distribution and short commit hash', () => {
  const desktopMeta = resolveAppBuildMetadata({
    version: 'v1.0.2',
    isDesktop: true,
    userAgent: 'Electron/35.1.0 Chrome/134.0.0.0',
    rawCommit: 'abcdef1234567890',
    rawInstallPath:
      'C:\\Users\\Sam\\AppData\\Local\\Programs\\Person Trace\\Person Trace.exe',
  });
  assert.equal(desktopMeta.version, '1.0.2');
  assert.equal(desktopMeta.distribution, 'Desktop app (Electron)');
  assert.equal(desktopMeta.commit, 'abcdef1');
  assert.ok(desktopMeta.installPath.includes('…'));

  const webMeta = resolveAppBuildMetadata({
    version: '1.0.2',
    isDesktop: false,
    userAgent: 'Chrome/134.0.0.0',
    rawCommit: '',
    rawInstallPath: '',
  });
  assert.equal(webMeta.distribution, 'Web build (Render)');
  assert.equal(webMeta.commit, 'Local build');
  assert.equal(webMeta.installPath, 'Browser sandbox');
});

test('deriveVersionStatusSummary maps idle, checking, available, and error states to blue/red/amber tones', () => {
  const upToDate = deriveVersionStatusSummary({
    isDesktop: false,
    desktopStatus: 'idle',
    webStatus: 'not-available',
  });
  assert.equal(upToDate.tone, 'blue');
  assert.equal(upToDate.headline, "You're running the latest version.");
  assert.equal(upToDate.isUpdateAvailable, false);

  const webChecking = deriveVersionStatusSummary({
    isDesktop: false,
    desktopStatus: 'idle',
    webStatus: 'checking',
  });
  assert.equal(webChecking.tone, 'blue');
  assert.equal(webChecking.headline, 'Checking GitHub Releases...');
  assert.equal(webChecking.isChecking, true);

  const webAvailable = deriveVersionStatusSummary({
    isDesktop: false,
    desktopStatus: 'idle',
    webStatus: 'available',
    latestWebVersion: 'v1.0.3',
  });
  assert.equal(webAvailable.tone, 'red');
  assert.equal(webAvailable.headline, 'Update available: v1.0.3');
  assert.equal(webAvailable.isUpdateAvailable, true);

  const desktopDownloaded = deriveVersionStatusSummary({
    isDesktop: true,
    desktopStatus: 'downloaded',
    webStatus: 'idle',
    availableVersion: '1.0.4',
  });
  assert.equal(desktopDownloaded.tone, 'red');
  assert.equal(desktopDownloaded.headline, 'Update ready to install: v1.0.4');
  assert.equal(desktopDownloaded.isUpdateAvailable, true);

  const webError = deriveVersionStatusSummary({
    isDesktop: false,
    desktopStatus: 'idle',
    webStatus: 'error',
    customMessage: 'GitHub unreachable.',
  });
  assert.equal(webError.tone, 'amber');
  assert.equal(webError.headline, 'GitHub unreachable.');
});

test('shouldRunSilentStartupCheck enforces 24h TTL and guards against invalid/future timestamps', () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldRunSilentStartupCheck(null, now), true);
  assert.equal(
    shouldRunSilentStartupCheck(
      { checkedAt: now - 1000, latestVersion: '1.0.2', releaseUrl: null, releaseNotes: null, hasRelease: true },
      now
    ),
    false
  );
  assert.equal(
    shouldRunSilentStartupCheck(
      { checkedAt: now - RELEASE_CHECK_TTL_MS + 1, latestVersion: '1.0.2', releaseUrl: null, releaseNotes: null, hasRelease: true },
      now
    ),
    false
  );
  assert.equal(
    shouldRunSilentStartupCheck(
      { checkedAt: now - RELEASE_CHECK_TTL_MS, latestVersion: '1.0.2', releaseUrl: null, releaseNotes: null, hasRelease: true },
      now
    ),
    true
  );
  assert.equal(
    shouldRunSilentStartupCheck(
      { checkedAt: now + 120_000, latestVersion: '1.0.2', releaseUrl: null, releaseNotes: null, hasRelease: true },
      now
    ),
    true
  );
});

test('readCachedReleaseCheck and writeCachedReleaseCheck round-trip safely and reject malformed JSON', () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };

  assert.equal(readCachedReleaseCheck(storage), null);

  writeCachedReleaseCheck(storage, {
    checkedAt: 1_700_000_000_000,
    latestVersion: '1.0.5',
    releaseUrl: 'https://github.com/susayoh/person-trace/releases/tag/v1.0.5',
    releaseNotes: 'Bug fixes and speedups.',
    hasRelease: true,
  });
  const loaded = readCachedReleaseCheck(storage);
  assert.equal(loaded?.latestVersion, '1.0.5');
  assert.equal(loaded?.hasRelease, true);
  assert.equal(loaded?.releaseNotes, 'Bug fixes and speedups.');

  map.set(RELEASE_CHECK_CACHE_KEY, '{not-valid-json');
  assert.equal(readCachedReleaseCheck(storage), null);
});
