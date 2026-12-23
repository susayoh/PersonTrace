import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSeedKey, computeSnapshotDiff } from './snapshotStore';
import type { CaseSnapshot } from '../types/persontrace';

test('buildSeedKey normalizes case, leading @, and domain protocols', () => {
  assert.equal(
    buildSeedKey({
      fullName: '  Jane Doe ',
      alias: '@JaneDoe',
      email: 'JANE@Example.org',
      domain: 'https://www.Example.org/about',
    }),
    'jane doe|janedoe|jane@example.org|example.org'
  );
  assert.equal(buildSeedKey({ profilePhotoDHash: 'ABCDEF0123456789' }), 'dhash:abcdef0123456789');
  assert.equal(buildSeedKey({}), 'unspecified');
});

test('computeSnapshotDiff detects added/removed usernames, DNS/RDAP changes, and confidence shifts', () => {
  const previous: CaseSnapshot = {
    id: 'snap_1',
    seedKey: 'jane doe|janedoe',
    label: 'Jane Doe',
    savedAt: '2026-01-01T10:00:00.000Z',
    candidates: [
      {
        id: 'cand_1',
        label: 'Jane Doe — Staff Engineer',
        confidence: 80,
        summary: 'Initial profile',
        locations: ['Seattle, WA'],
        roles: ['Staff Engineer'],
        usernames: ['janedoe'],
        avatarUrls: [],
        signals: [],
        sources: [],
      },
      {
        id: 'cand_2',
        label: 'Dr. Jane Doe — Dentist',
        confidence: 35,
        summary: 'Homonym',
        locations: ['Austin, TX'],
        roles: ['Dentist'],
        usernames: [],
        avatarUrls: [],
        signals: [],
        sources: [],
      },
    ],
    pivots: {
      usernames: [
        {
          platform: 'GitHub',
          handle: 'janedoe',
          url: 'https://github.com/janedoe',
          status: 'found',
          checkedAt: '2026-01-01T10:00:00.000Z',
        },
        {
          platform: 'Reddit',
          handle: 'janedoe',
          url: 'https://www.reddit.com/user/janedoe',
          status: 'found',
          checkedAt: '2026-01-01T10:00:00.000Z',
        },
      ],
      domain: {
        domain: 'janedoe.dev',
        resolvedIps: ['192.0.2.10'],
        mxRecords: ['mx1.oldmail.example'],
        nsRecords: ['ns1.example.net'],
        txtRecords: [],
        rdapRegistrar: 'Old Registrar LLC',
        rdapCreatedAt: '2019-06-15T00:00:00.000Z',
        rdapExpiresAt: '2027-06-15T00:00:00.000Z',
        checkedAt: '2026-01-01T10:00:00.000Z',
      },
      timelineEvents: [],
    },
  };

  const current: CaseSnapshot = {
    id: 'snap_2',
    seedKey: 'jane doe|janedoe',
    label: 'Jane Doe',
    savedAt: '2026-02-01T12:00:00.000Z',
    candidates: [
      {
        id: 'cand_1',
        label: 'Jane Doe — Staff Engineer',
        confidence: 95,
        summary: 'Stronger corroboration',
        locations: ['Seattle, WA'],
        roles: ['Staff Engineer'],
        usernames: ['janedoe'],
        avatarUrls: [],
        signals: [],
        sources: [],
      },
      {
        id: 'cand_2',
        label: 'Dr. Jane Doe — Dentist',
        confidence: 20,
        summary: 'Homonym downgraded',
        locations: ['Austin, TX'],
        roles: ['Dentist'],
        usernames: [],
        avatarUrls: [],
        signals: [],
        sources: [],
      },
    ],
    pivots: {
      usernames: [
        {
          platform: 'GitHub',
          handle: 'janedoe',
          url: 'https://github.com/janedoe',
          status: 'found',
          checkedAt: '2026-02-01T12:00:00.000Z',
        },
        {
          platform: 'GitLab',
          handle: 'janedoe',
          url: 'https://gitlab.com/janedoe',
          status: 'found',
          checkedAt: '2026-02-01T12:00:00.000Z',
        },
        {
          platform: 'Reddit',
          handle: 'janedoe',
          url: 'https://www.reddit.com/user/janedoe',
          status: 'not_found',
          checkedAt: '2026-02-01T12:00:00.000Z',
        },
      ],
      domain: {
        domain: 'janedoe.dev',
        resolvedIps: ['192.0.2.25'],
        mxRecords: ['aspmx.l.google.com'],
        nsRecords: ['ns1.example.net'],
        txtRecords: [],
        rdapRegistrar: 'New Registrar Inc.',
        rdapCreatedAt: '2019-06-15T00:00:00.000Z',
        rdapExpiresAt: '2029-06-15T00:00:00.000Z',
        checkedAt: '2026-02-01T12:00:00.000Z',
      },
      timelineEvents: [],
    },
  };

  const diff = computeSnapshotDiff(previous, current);

  assert.deepEqual(diff.addedUsernames, ['GitLab: @janedoe']);
  assert.deepEqual(diff.removedUsernames, ['Reddit: @janedoe']);
  assert.ok(diff.dnsChanges.includes('A added: 192.0.2.25'));
  assert.ok(diff.dnsChanges.includes('A removed: 192.0.2.10'));
  assert.ok(diff.dnsChanges.includes('MX added: aspmx.l.google.com'));
  assert.ok(diff.dnsChanges.includes('MX removed: mx1.oldmail.example'));
  assert.ok(diff.dnsChanges.includes('Registrar changed: Old Registrar LLC → New Registrar Inc.'));
  assert.ok(diff.dnsChanges.includes('RDAP Expires changed: 2027-06-15 → 2029-06-15'));

  assert.deepEqual(diff.confidenceShifts, [
    { label: 'Jane Doe — Staff Engineer', before: 80, after: 95, delta: 15 },
    { label: 'Dr. Jane Doe — Dentist', before: 35, after: 20, delta: -15 },
  ]);
});
