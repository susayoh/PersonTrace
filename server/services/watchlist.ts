/**
 * Watchlist monitoring: saved seeds re-run on a schedule (off by default),
 * snapshot-diffed into an in-app change feed. Persisted as JSON under data/
 * (gitignored, auth-gated routes) with the same privacy posture as caches:
 * we store a compact snapshot summary, not full dossiers, and never photos.
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  HybridSearchMode,
  PersonSeedInput,
  PersonTraceResultBundle,
  WatchlistChange,
  WatchlistEntry,
} from '../../src/types/persontrace';

export interface WatchSnapshot {
  capturedAt: string;
  profiles: Record<string, { label: string; bio?: string }>;
  mentions: Record<string, string>;
  candidates: Record<string, number>;
  identityLinks: string[];
}

interface WatchStoreFile {
  entries: WatchlistEntry[];
  snapshots: Record<string, WatchSnapshot>;
  changes: WatchlistChange[];
}

export const WATCHLIST_DEFAULT_INTERVAL_HOURS = 24;
export const WATCHLIST_MIN_INTERVAL_HOURS = 1;
export const WATCHLIST_MAX_INTERVAL_HOURS = 24 * 30;
const MAX_CHANGES = 200;

export function clampIntervalHours(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : WATCHLIST_DEFAULT_INTERVAL_HOURS;
  return Math.min(WATCHLIST_MAX_INTERVAL_HOURS, Math.max(WATCHLIST_MIN_INTERVAL_HOURS, Math.round(n)));
}

export function summarizeBundle(bundle: PersonTraceResultBundle): WatchSnapshot {
  const profiles: WatchSnapshot['profiles'] = {};
  for (const hit of bundle.pivots?.usernames || []) {
    if (hit.status !== 'found') continue;
    profiles[hit.url.toLowerCase()] = {
      label: `${hit.platform} @${hit.handle}`,
      bio: hit.bio?.slice(0, 240),
    };
  }
  const mentions: Record<string, string> = {};
  for (const hit of bundle.hits || []) mentions[hit.url.toLowerCase()] = hit.title;
  const candidates: Record<string, number> = {};
  for (const c of bundle.disambiguation?.candidates || []) {
    candidates[c.label.toLowerCase()] = Math.round(c.confidence);
  }
  const identityLinks = (bundle.pivots?.identityGraph?.links || [])
    .map((l) => `${l.fromUrl}->${l.toUrl}:${l.kind}:${l.verified ? 'v' : 'u'}`)
    .sort();
  return { capturedAt: bundle.createdAt, profiles, mentions, candidates, identityLinks };
}

export function diffWatchSnapshots(
  watch: Pick<WatchlistEntry, 'id' | 'label'>,
  prev: WatchSnapshot | undefined,
  next: WatchSnapshot,
  detectedAt: string
): WatchlistChange[] {
  if (!prev) return []; // first run establishes baseline, no change spam
  const changes: WatchlistChange[] = [];
  const push = (kind: WatchlistChange['kind'], detail: string, url?: string) =>
    changes.push({ id: `wc_${detectedAt}_${changes.length}`, watchId: watch.id, label: watch.label, detectedAt, kind, detail, url });

  for (const [url, p] of Object.entries(next.profiles)) {
    if (!prev.profiles[url]) push('new_profile', `New profile found: ${p.label}`, url);
    else if ((prev.profiles[url].bio || '') !== (p.bio || '') && p.bio) {
      push('bio_change', `Bio changed on ${p.label}: "${p.bio.slice(0, 120)}"`, url);
    }
  }
  for (const [url, p] of Object.entries(prev.profiles)) {
    if (!next.profiles[url]) push('removed_profile', `Profile no longer found: ${p.label}`, url);
  }
  for (const [url, title] of Object.entries(next.mentions)) {
    if (!prev.mentions[url] && !next.profiles[url]) push('new_mention', `New mention: ${title}`, url);
  }
  const prevLinks = new Set(prev.identityLinks);
  for (const link of next.identityLinks) {
    if (!prevLinks.has(link)) push('identity_link', `New identity link: ${link.split(':')[0]}`);
  }
  for (const [label, conf] of Object.entries(next.candidates)) {
    const before = prev.candidates[label];
    if (before !== undefined && Math.abs(conf - before) >= 5) {
      push('confidence_change', `Confidence for ${label}: ${before}% → ${conf}%`);
    }
  }
  return changes.slice(0, 50);
}

export function sanitizeWatchSeed(seed: Partial<PersonSeedInput> | undefined): PersonSeedInput {
  // Never persist photo data in the watchlist.
  return {
    fullName: String(seed?.fullName || '').trim().slice(0, 120),
    alias: String(seed?.alias || '').trim().slice(0, 64),
    email: String(seed?.email || '').trim().slice(0, 254),
    domain: String(seed?.domain || '').trim().slice(0, 253),
  };
}

export class WatchlistStore {
  private data: WatchStoreFile = { entries: [], snapshots: {}, changes: [] };
  constructor(private filePath: string) { this.load(); }

  private load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as WatchStoreFile;
      if (Array.isArray(parsed.entries)) this.data = {
        entries: parsed.entries,
        snapshots: parsed.snapshots || {},
        changes: Array.isArray(parsed.changes) ? parsed.changes : [],
      };
    } catch { /* fresh store */ }
  }
  private save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  list(): WatchlistEntry[] { return [...this.data.entries]; }
  changes(limit = 100): WatchlistChange[] { return this.data.changes.slice(0, limit); }
  get(id: string): WatchlistEntry | undefined { return this.data.entries.find((e) => e.id === id); }

  add(input: { seed: Partial<PersonSeedInput>; mode?: HybridSearchMode; enabled?: boolean; intervalHours?: unknown }, now = new Date()): WatchlistEntry {
    const seed = sanitizeWatchSeed(input.seed);
    const label = seed.fullName || seed.alias || seed.email || seed.domain || 'Watched subject';
    const entry: WatchlistEntry = {
      id: `watch_${now.getTime()}_${Math.random().toString(36).slice(2, 7)}`,
      label, seed,
      mode: input.mode === 'fast' || input.mode === 'deep' ? input.mode : 'auto',
      enabled: input.enabled === true, // off by default
      intervalHours: clampIntervalHours(input.intervalHours),
      createdAt: now.toISOString(),
      nextRunAt: input.enabled === true
        ? new Date(now.getTime() + clampIntervalHours(input.intervalHours) * 3600_000).toISOString()
        : undefined,
    };
    this.data.entries.push(entry);
    this.save();
    return entry;
  }

  update(id: string, patch: { enabled?: boolean; intervalHours?: unknown }, now = new Date()): WatchlistEntry | undefined {
    const entry = this.get(id);
    if (!entry) return undefined;
    if (patch.intervalHours !== undefined) entry.intervalHours = clampIntervalHours(patch.intervalHours);
    if (patch.enabled !== undefined) {
      entry.enabled = patch.enabled === true;
      entry.nextRunAt = entry.enabled
        ? new Date(now.getTime() + entry.intervalHours * 3600_000).toISOString()
        : undefined;
    }
    this.save();
    return entry;
  }

  remove(id: string): boolean {
    const before = this.data.entries.length;
    this.data.entries = this.data.entries.filter((e) => e.id !== id);
    delete this.data.snapshots[id];
    this.data.changes = this.data.changes.filter((c) => c.watchId !== id);
    if (this.data.entries.length !== before) { this.save(); return true; }
    return false;
  }

  dueEntries(now = new Date()): WatchlistEntry[] {
    return this.data.entries.filter(
      (e) => e.enabled && e.nextRunAt && new Date(e.nextRunAt).getTime() <= now.getTime()
    );
  }

  recordRun(id: string, bundle: PersonTraceResultBundle, now = new Date()): WatchlistChange[] {
    const entry = this.get(id);
    if (!entry) return [];
    const next = summarizeBundle(bundle);
    const changes = diffWatchSnapshots(entry, this.data.snapshots[id], next, now.toISOString());
    this.data.snapshots[id] = next;
    this.data.changes = [...changes, ...this.data.changes].slice(0, MAX_CHANGES);
    entry.lastRunAt = now.toISOString();
    entry.lastError = undefined;
    entry.nextRunAt = entry.enabled
      ? new Date(now.getTime() + entry.intervalHours * 3600_000).toISOString()
      : undefined;
    this.save();
    return changes;
  }

  recordError(id: string, message: string, now = new Date()) {
    const entry = this.get(id);
    if (!entry) return;
    entry.lastError = message.slice(0, 300);
    entry.lastRunAt = now.toISOString();
    // Back off a full interval on failure so a broken provider isn't hammered.
    entry.nextRunAt = entry.enabled
      ? new Date(now.getTime() + entry.intervalHours * 3600_000).toISOString()
      : undefined;
    this.save();
  }
}

/** One scheduler tick: run due entries sequentially, bounded per tick. */
export async function runDueWatchlist(
  store: WatchlistStore,
  runner: (entry: WatchlistEntry) => Promise<PersonTraceResultBundle>,
  now = new Date(),
  maxPerTick = 2
): Promise<{ ran: string[]; changes: WatchlistChange[] }> {
  const ran: string[] = [];
  const changes: WatchlistChange[] = [];
  for (const entry of store.dueEntries(now).slice(0, maxPerTick)) {
    try {
      const bundle = await runner(entry);
      changes.push(...store.recordRun(entry.id, bundle, now));
      ran.push(entry.id);
    } catch (err) {
      store.recordError(entry.id, err instanceof Error ? err.message : 'Watch run failed', now);
    }
  }
  return { ran, changes };
}
