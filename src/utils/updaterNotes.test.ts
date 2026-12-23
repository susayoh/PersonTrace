import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatUpdaterReleaseNotes,
  compareReleaseVersions,
  isSafeGitHubReleaseUrl,
} from './updaterNotes.ts';

test('formatUpdaterReleaseNotes returns null for empty or missing values', () => {
  assert.equal(formatUpdaterReleaseNotes(null), null);
  assert.equal(formatUpdaterReleaseNotes(undefined), null);
  assert.equal(formatUpdaterReleaseNotes('   '), null);
  assert.equal(formatUpdaterReleaseNotes([]), null);
  assert.equal(formatUpdaterReleaseNotes('<p>  </p>'), null);
});

test('formatUpdaterReleaseNotes strips HTML tags, preserves list breaks, and decodes entities', () => {
  const html = '<h3>What&apos;s New</h3><ul><li>Faster &amp; safer search</li><li>Fixed &lt;preview&gt; bug</li></ul><p>Thanks for using Person Trace!</p>';
  const result = formatUpdaterReleaseNotes(html);
  assert.equal(
    result,
    "What's New\n• Faster & safer search\n• Fixed <preview> bug\nThanks for using Person Trace!"
  );
});

test('formatUpdaterReleaseNotes formats multi-version note arrays with version prefixes', () => {
  const result = formatUpdaterReleaseNotes([
    { version: '1.0.3', note: '<p>Added release notes banner.</p>' },
    { version: 'v1.0.4', note: 'Improved updater feedback.' },
  ]);
  assert.equal(
    result,
    'v1.0.3: Added release notes banner.\n\nv1.0.4: Improved updater feedback.'
  );
});

test('formatUpdaterReleaseNotes truncates overly long notes cleanly', () => {
  const longText = 'A'.repeat(120);
  const result = formatUpdaterReleaseNotes(longText, 50);
  assert.equal(result, `${'A'.repeat(50)}…`);
});

test('compareReleaseVersions compares semver release tags accurately', () => {
  assert.equal(compareReleaseVersions('v1.0.3', '1.0.2'), 1);
  assert.equal(compareReleaseVersions('1.0.2', 'v1.0.2'), 0);
  assert.equal(compareReleaseVersions('1.0.2', 'v1.1.0'), -1);
  assert.equal(compareReleaseVersions('v2.0.0-beta.1', '1.9.9'), 1);
});

test('isSafeGitHubReleaseUrl restricts links to HTTPS releases on susayoh/person-trace', () => {
  assert.equal(
    isSafeGitHubReleaseUrl('https://github.com/susayoh/person-trace/releases/tag/v1.0.3'),
    true
  );
  assert.equal(
    isSafeGitHubReleaseUrl('http://github.com/susayoh/person-trace/releases/tag/v1.0.3'),
    false
  );
  assert.equal(
    isSafeGitHubReleaseUrl('https://evil.example.com/susayoh/person-trace/releases'),
    false
  );
  assert.equal(
    isSafeGitHubReleaseUrl('https://github.com/other/repo/releases/tag/v1.0.0'),
    false
  );
  assert.equal(isSafeGitHubReleaseUrl('javascript:alert(1)'), false);
});
