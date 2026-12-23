import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSourceUrlKey, toggleUrlInList } from './caseNotesStore';

test('normalizeSourceUrlKey trims, lowercases, and strips trailing slashes', () => {
  assert.equal(normalizeSourceUrlKey(' https://Example.COM/profile/ '), 'https://example.com/profile');
  assert.equal(normalizeSourceUrlKey('https://example.com/profile///'), 'https://example.com/profile');
  assert.equal(normalizeSourceUrlKey(''), '');
});

test('toggleUrlInList adds and removes normalized URLs without duplicates', () => {
  const afterAdd = toggleUrlInList([], 'https://Example.com/noisy/');
  assert.deepEqual(afterAdd, ['https://example.com/noisy']);

  const afterDup = toggleUrlInList(afterAdd, 'https://example.com/other');
  assert.deepEqual(afterDup, ['https://example.com/noisy', 'https://example.com/other']);

  const afterRemove = toggleUrlInList(afterDup, 'https://example.com/noisy/');
  assert.deepEqual(afterRemove, ['https://example.com/other']);
});
