import type {
  CandidateProfile,
  CaseSnapshot,
  PersonSeedInput,
  PivotBundle,
  SnapshotDiff,
} from '../types/persontrace';

const SNAPSHOT_STORAGE_KEY = 'persontrace_case_snapshots_v1';
const MAX_SNAPSHOTS = 20;

export function buildSeedKey(seed: Partial<PersonSeedInput>): string {
  const parts = [
    seed.fullName?.trim().toLowerCase(),
    seed.alias?.trim().replace(/^@+/, '').toLowerCase(),
    seed.email?.trim().toLowerCase(),
    seed.domain
      ?.trim()
      .toLowerCase()
      .replace(/^https?:\/\//i, '')
      .split(/[/?#]/)[0]
      ?.replace(/^www\./, ''),
  ].filter((p): p is string => Boolean(p));

  if (parts.length > 0) return parts.join('|');
  if (seed.profilePhotoDHash) return `dhash:${seed.profilePhotoDHash.toLowerCase()}`;
  return 'unspecified';
}

export function buildSeedDisplayLabel(seed: Partial<PersonSeedInput>): string {
  return (
    seed.fullName?.trim() ||
    seed.alias?.trim() ||
    seed.email?.trim() ||
    seed.domain?.trim() ||
    seed.profilePhotoFilename?.trim() ||
    'Unspecified Subject'
  );
}

export function createCaseSnapshot(params: {
  seed: Partial<PersonSeedInput>;
  candidates: CandidateProfile[];
  pivots?: PivotBundle;
  savedAt?: string;
}): CaseSnapshot {
  const savedAt = params.savedAt || new Date().toISOString();
  const seedKey = buildSeedKey(params.seed);
  return {
    id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    seedKey,
    label: buildSeedDisplayLabel(params.seed),
    savedAt,
    candidates: params.candidates,
    pivots: params.pivots,
  };
}

export function loadAllSnapshots(): CaseSnapshot[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(SNAPSHOT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is CaseSnapshot =>
          Boolean(
            item &&
              typeof item === 'object' &&
              typeof item.id === 'string' &&
              typeof item.seedKey === 'string' &&
              typeof item.savedAt === 'string' &&
              Array.isArray(item.candidates)
          )
      )
      .slice(0, MAX_SNAPSHOTS);
  } catch {
    return [];
  }
}

export function loadSnapshotsForSeed(seedKey: string): CaseSnapshot[] {
  const norm = seedKey.trim().toLowerCase();
  return loadAllSnapshots()
    .filter((s) => s.seedKey === norm)
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export function saveSnapshot(snapshot: CaseSnapshot): CaseSnapshot[] {
  const current = loadAllSnapshots();
  const next = [snapshot, ...current.filter((s) => s.id !== snapshot.id)]
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
    .slice(0, MAX_SNAPSHOTS);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Handle storage quota errors silently
  }
  return next;
}

export function deleteSnapshot(snapshotId: string): CaseSnapshot[] {
  const next = loadAllSnapshots().filter((s) => s.id !== snapshotId);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore
  }
  return next;
}

function normalizeStringSet(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  return Array.from(
    new Set(values.map((v) => v.trim().toLowerCase()).filter(Boolean))
  ).sort();
}

function diffStringArrayField(
  fieldName: string,
  prevVals: string[] | undefined,
  currVals: string[] | undefined
): string[] {
  const prevSet = new Set(normalizeStringSet(prevVals));
  const currSet = new Set(normalizeStringSet(currVals));
  const changes: string[] = [];

  for (const val of currSet) {
    if (!prevSet.has(val)) {
      changes.push(`${fieldName} added: ${val}`);
    }
  }
  for (const val of prevSet) {
    if (!currSet.has(val)) {
      changes.push(`${fieldName} removed: ${val}`);
    }
  }
  return changes;
}

function extractFoundUsernames(pivots?: PivotBundle): Map<string, string> {
  const map = new Map<string, string>();
  for (const hit of pivots?.usernames || []) {
    if (hit.status !== 'found') continue;
    const platform = hit.platform.trim();
    const handle = hit.handle.trim().replace(/^@+/, '');
    if (!platform || !handle) continue;
    const key = `${platform.toLowerCase()}|${handle.toLowerCase()}`;
    map.set(key, `${platform}: @${handle}`);
  }
  return map;
}

function normalizeCandidateKey(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Pure, deterministic diff comparing a previous CaseSnapshot against a current one.
 * Surfaces added/removed confirmed accounts, DNS/RDAP record changes, and candidate
 * confidence shifts.
 */
export function computeSnapshotDiff(
  previous: CaseSnapshot,
  current: CaseSnapshot
): SnapshotDiff {
  // 1. Confirmed username account diffs
  const prevUsers = extractFoundUsernames(previous.pivots);
  const currUsers = extractFoundUsernames(current.pivots);

  const addedUsernames: string[] = [];
  const removedUsernames: string[] = [];
  for (const [key, display] of currUsers.entries()) {
    if (!prevUsers.has(key)) addedUsernames.push(display);
  }
  for (const [key, display] of prevUsers.entries()) {
    if (!currUsers.has(key)) removedUsernames.push(display);
  }
  addedUsernames.sort();
  removedUsernames.sort();

  // 2. DNS & RDAP record diffs
  const dnsChanges: string[] = [];
  const prevDomain = previous.pivots?.domain;
  const currDomain = current.pivots?.domain;
  if (prevDomain || currDomain) {
    const domainName = currDomain?.domain || prevDomain?.domain || 'domain';
    if (!prevDomain && currDomain) {
      dnsChanges.push(`Domain record added for ${domainName}`);
    } else if (prevDomain && !currDomain) {
      dnsChanges.push(`Domain record removed for ${domainName}`);
    } else if (prevDomain && currDomain) {
      dnsChanges.push(
        ...diffStringArrayField('A', prevDomain.resolvedIps, currDomain.resolvedIps),
        ...diffStringArrayField('MX', prevDomain.mxRecords, currDomain.mxRecords),
        ...diffStringArrayField('NS', prevDomain.nsRecords, currDomain.nsRecords)
      );
      if ((prevDomain.rdapRegistrar || '') !== (currDomain.rdapRegistrar || '')) {
        dnsChanges.push(
          `Registrar changed: ${prevDomain.rdapRegistrar || 'unknown'} → ${currDomain.rdapRegistrar || 'unknown'}`
        );
      }
      if ((prevDomain.rdapCreatedAt || '').slice(0, 10) !== (currDomain.rdapCreatedAt || '').slice(0, 10)) {
        dnsChanges.push(
          `RDAP Created changed: ${(prevDomain.rdapCreatedAt || 'unknown').slice(0, 10)} → ${(currDomain.rdapCreatedAt || 'unknown').slice(0, 10)}`
        );
      }
      if ((prevDomain.rdapExpiresAt || '').slice(0, 10) !== (currDomain.rdapExpiresAt || '').slice(0, 10)) {
        dnsChanges.push(
          `RDAP Expires changed: ${(prevDomain.rdapExpiresAt || 'unknown').slice(0, 10)} → ${(currDomain.rdapExpiresAt || 'unknown').slice(0, 10)}`
        );
      }
    }
  }

  // 3. Candidate confidence shifts
  const prevCandMap = new Map<string, CandidateProfile>();
  for (const c of previous.candidates || []) {
    prevCandMap.set(normalizeCandidateKey(c.label), c);
  }
  const currCandMap = new Map<string, CandidateProfile>();
  for (const c of current.candidates || []) {
    currCandMap.set(normalizeCandidateKey(c.label), c);
  }

  const allKeys = Array.from(new Set([...prevCandMap.keys(), ...currCandMap.keys()]));
  const confidenceShifts: SnapshotDiff['confidenceShifts'] = [];
  for (const key of allKeys) {
    const prevC = prevCandMap.get(key);
    const currC = currCandMap.get(key);
    const before = prevC ? Math.round(prevC.confidence) : 0;
    const after = currC ? Math.round(currC.confidence) : 0;
    const delta = after - before;
    if (delta !== 0) {
      confidenceShifts.push({
        label: currC?.label || prevC?.label || key,
        before,
        after,
        delta,
      });
    }
  }
  confidenceShifts.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  return {
    previousSavedAt: previous.savedAt,
    currentSavedAt: current.savedAt,
    addedUsernames,
    removedUsernames,
    dnsChanges,
    confidenceShifts,
  };
}
