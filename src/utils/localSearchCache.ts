import type {
  AggregatedLensMatch,
  GeminiDetectiveReport,
  HybridSearchMode,
  LocalFingerprintCacheEntry,
  LocalFingerprintMatchResult,
} from '../types/persontrace';
import {
  computeDeterministicDHash64,
  computeDHashSimilarityPercent,
  computeHammingDistance64,
} from './searchPrep';

interface MinimalHashedImage {
  id: string;
  dataUrl: string;
  dHash64?: string;
}

const IDB_DATABASE_NAME = 'persontrace_fingerprint_db_v1';
const IDB_STORE_NAME = 'image_dhashes';
const IDB_VERSION = 1;
const FALLBACK_STORAGE_KEY = 'persontrace_dhash_index_fallback_v1';
const FALLBACK_MAX_ENTRIES = 60;
export const DEFAULT_LOCAL_FINGERPRINT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// In-memory mirror so unit tests and environments without IndexedDB work deterministically
const memoryFingerprintStore = new Map<string, LocalFingerprintCacheEntry>();

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openFingerprintDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIndexedDbAvailable()) {
      reject(new Error('IndexedDB not available'));
      return;
    }
    const req = indexedDB.open(IDB_DATABASE_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
        const store = db.createObjectStore(IDB_STORE_NAME, { keyPath: 'id' });
        store.createIndex('videoFilename', 'videoFilename', { unique: false });
        store.createIndex('primaryDHash', 'primaryDHash', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

function readFallbackStorageEntries(): LocalFingerprintCacheEntry[] {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(FALLBACK_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item.id === 'string') {
              memoryFingerprintStore.set(item.id, item);
            }
          }
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  return Array.from(memoryFingerprintStore.values());
}

function writeFallbackStorageEntries(entries: LocalFingerprintCacheEntry[]): void {
  for (const entry of entries) {
    memoryFingerprintStore.set(entry.id, entry);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const compact = Array.from(memoryFingerprintStore.values())
        .sort((a, b) => new Date(b.cachedAt).getTime() - new Date(a.cachedAt).getTime())
        .slice(0, FALLBACK_MAX_ENTRIES);
      localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(compact));
    }
  } catch {
    // ignore quota errors
  }
}

/**
 * Loads all stored 64-bit dHash fingerprint entries from browser IndexedDB (with memory/localStorage fallback).
 */
export async function getAllLocalFingerprintEntries(): Promise<LocalFingerprintCacheEntry[]> {
  const fallbackEntries = readFallbackStorageEntries();
  if (!isIndexedDbAvailable()) {
    return fallbackEntries;
  }

  try {
    const db = await openFingerprintDb();
    const idbEntries = await new Promise<LocalFingerprintCacheEntry[]>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_NAME, 'readonly');
      const store = tx.objectStore(IDB_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });
    db.close();

    const mergedMap = new Map<string, LocalFingerprintCacheEntry>();
    for (const e of fallbackEntries) mergedMap.set(e.id, e);
    for (const e of idbEntries) {
      mergedMap.set(e.id, e);
      memoryFingerprintStore.set(e.id, e);
    }
    return Array.from(mergedMap.values()).sort(
      (a, b) => new Date(b.cachedAt).getTime() - new Date(a.cachedAt).getTime()
    );
  } catch {
    return fallbackEntries;
  }
}

/**
 * Stores keyframe 64-bit dHashes and verified search results in browser IndexedDB for Tier 0 instant matching.
 */
export async function saveTraceToLocalFingerprintIndex(params: {
  id?: string;
  videoFilename: string;
  frames?: MinimalHashedImage[];
  frameDHashes?: string[];
  frameHashes?: Array<{ frameId?: string; formattedTime?: string; dHash64: string }>;
  geminiReport: GeminiDetectiveReport;
  lensMatches: AggregatedLensMatch[];
  hybridMode?: HybridSearchMode;
}): Promise<LocalFingerprintCacheEntry> {
  const computedHashes =
    params.frameDHashes && params.frameDHashes.length > 0
      ? params.frameDHashes
      : params.frameHashes && params.frameHashes.length > 0
        ? params.frameHashes.map((fh) => fh.dHash64)
        : (params.frames || []).map(
            (f) => f.dHash64 || computeDeterministicDHash64(f.dataUrl || f.id)
          );

  const uniqueHashes = Array.from(new Set(computedHashes.filter(Boolean)));
  const primaryDHash = uniqueHashes[0] || '0000000000000000';
  const entryId =
    params.id ||
    `fp_${params.videoFilename.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase()}`;

  // Merge with any previously saved frameDHashes for the same entryId so sample & extracted canvas frames both hit
  const existing = memoryFingerprintStore.get(entryId);
  const mergedHashes = existing
    ? Array.from(new Set([...uniqueHashes, ...existing.frameDHashes]))
    : uniqueHashes;

  const entry: LocalFingerprintCacheEntry = {
    id: entryId,
    videoFilename: params.videoFilename,
    likelyTitle: params.geminiReport?.likelyTitle || params.videoFilename,
    cachedAt: new Date().toISOString(),
    frameDHashes: mergedHashes,
    primaryDHash,
    geminiReport: params.geminiReport,
    lensMatches: params.lensMatches,
    hybridMode: params.hybridMode || 'auto',
  };

  writeFallbackStorageEntries([entry]);

  if (isIndexedDbAvailable()) {
    try {
      const db = await openFingerprintDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(IDB_STORE_NAME);
        store.put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Fallback storage already updated
    }
  }

  return entry;
}

/**
 * Pure Hamming-distance matcher that compares candidate frame dHashes against a list of cached entries.
 */
export function evaluateFingerprintCacheMatch(params: {
  queryDHashes: string[];
  entries: LocalFingerprintCacheEntry[];
  maxHammingThreshold?: number;
  maxAgeMs?: number;
  nowMs?: number;
}): LocalFingerprintMatchResult {
  const {
    queryDHashes,
    entries,
    maxHammingThreshold = 10,
    maxAgeMs = DEFAULT_LOCAL_FINGERPRINT_TTL_MS,
    nowMs = Date.now(),
  } = params;
  const validQueryHashes = queryDHashes.filter((h) => h && h.length === 16);

  if (validQueryHashes.length === 0 || entries.length === 0) {
    return {
      hit: false,
      entry: null,
      minHammingDistance: 64,
      bestHammingDistance: 64,
      averageHammingDistance: 64,
      similarityPercent: 0,
      matchedFramesCount: 0,
    };
  }

  let bestEntry: LocalFingerprintCacheEntry | null = null;
  let bestMinDistance = 64;
  let bestAvgDistance = 64;
  let bestMatchedFramesCount = 0;

  for (const entry of entries) {
    if (!Array.isArray(entry.frameDHashes) || entry.frameDHashes.length === 0) continue;
    if (maxAgeMs > 0 && entry.cachedAt) {
      const cachedMs = Date.parse(entry.cachedAt);
      if (Number.isFinite(cachedMs) && nowMs - cachedMs > maxAgeMs) {
        continue;
      }
    }

    let entryMinDist = 64;
    let totalBestDistForFrames = 0;
    let matchedCount = 0;

    for (const qHash of validQueryHashes) {
      let frameBestDist = 64;
      for (const cachedHash of entry.frameDHashes) {
        const dist = computeHammingDistance64(qHash, cachedHash);
        if (dist < frameBestDist) {
          frameBestDist = dist;
        }
      }
      if (frameBestDist < entryMinDist) {
        entryMinDist = frameBestDist;
      }
      totalBestDistForFrames += frameBestDist;
      if (frameBestDist <= maxHammingThreshold) {
        matchedCount++;
      }
    }

    const avgDist = totalBestDistForFrames / validQueryHashes.length;

    if (
      matchedCount > bestMatchedFramesCount ||
      (matchedCount === bestMatchedFramesCount && avgDist < bestAvgDistance)
    ) {
      bestMinDistance = entryMinDist;
      bestAvgDistance = avgDist;
      bestMatchedFramesCount = matchedCount;
      bestEntry = {
        ...entry,
        likelyTitle: entry.likelyTitle || entry.geminiReport?.likelyTitle || entry.videoFilename,
      };
    }
  }

  const isStrongHit =
    bestEntry !== null &&
    bestMatchedFramesCount >= 1 &&
    bestMinDistance <= maxHammingThreshold;

  const similarityPercent =
    bestEntry !== null
      ? Math.max(
          0,
          Math.min(100, Math.round(((64 - bestMinDistance) / 64) * 100))
        )
      : 0;

  return {
    hit: isStrongHit,
    entry: isStrongHit ? bestEntry : null,
    minHammingDistance: bestMinDistance,
    bestHammingDistance: bestMinDistance,
    averageHammingDistance: Number(bestAvgDistance.toFixed(2)),
    similarityPercent,
    matchedFramesCount: bestMatchedFramesCount,
  };
}

/**
 * Tier 0 lookup: checks newly loaded/selected keyframes against browser IndexedDB using 64-bit dHash
 * Hamming distance before calling the backend.
 */
export async function lookupLocalFingerprintIndex(
  paramsOrHashes:
    | {
        frames?: MinimalHashedImage[];
        queryDHashes?: string[];
        maxHammingThreshold?: number;
      }
    | string[],
  maybeThreshold?: number
): Promise<LocalFingerprintMatchResult> {
  const entries = await getAllLocalFingerprintEntries();
  const queryDHashes = Array.isArray(paramsOrHashes)
    ? paramsOrHashes
    : paramsOrHashes.queryDHashes && paramsOrHashes.queryDHashes.length > 0
      ? paramsOrHashes.queryDHashes
      : (paramsOrHashes.frames || []).map(
          (f) => f.dHash64 || computeDeterministicDHash64(f.dataUrl || f.id)
        );
  const maxHammingThreshold = Array.isArray(paramsOrHashes)
    ? (maybeThreshold ?? 10)
    : (paramsOrHashes.maxHammingThreshold ?? 10);

  return evaluateFingerprintCacheMatch({
    queryDHashes,
    entries,
    maxHammingThreshold,
  });
}

/**
 * Clears the local IndexedDB & fallback dHash fingerprint cache.
 */
export async function clearLocalFingerprintIndex(): Promise<void> {
  memoryFingerprintStore.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(FALLBACK_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  if (isIndexedDbAvailable()) {
    try {
      const db = await openFingerprintDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        tx.objectStore(IDB_STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // ignore
    }
  }
}

export interface LocalBrowserCacheStats {
  fingerprintEntriesCount: number;
  fingerprintBytesEstimate: number;
  localStorageKeysCount: number;
  localStorageBytesEstimate: number;
  cacheKeysCount: number;
  cacheBytesEstimate: number;
}

const PERSONTRACE_CLEARABLE_CACHE_KEY_RE =
  /^(persontrace_dhash_index_fallback_v1|persontrace_.*cache.*|persontrace_describe_cache.*|persontrace_image_cache.*|persontrace_last_search.*)$/i;

export function estimateLocalStorageCacheStats(
  storage?: Pick<Storage, 'length' | 'key' | 'getItem'> | null
): { totalKeys: number; totalBytes: number; cacheKeys: string[]; cacheBytes: number } {
  if (!storage) {
    return { totalKeys: 0, totalBytes: 0, cacheKeys: [], cacheBytes: 0 };
  }
  let totalBytes = 0;
  let cacheBytes = 0;
  const cacheKeys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key) continue;
    const value = storage.getItem(key) || '';
    const entryBytes = (key.length + value.length) * 2;
    totalBytes += entryBytes;
    if (PERSONTRACE_CLEARABLE_CACHE_KEY_RE.test(key)) {
      cacheKeys.push(key);
      cacheBytes += entryBytes;
    }
  }
  return {
    totalKeys: storage.length,
    totalBytes,
    cacheKeys,
    cacheBytes,
  };
}

export async function inspectLocalBrowserCacheStats(): Promise<LocalBrowserCacheStats> {
  const entries = await getAllLocalFingerprintEntries();
  let fingerprintBytesEstimate = 0;
  try {
    fingerprintBytesEstimate = JSON.stringify(entries).length * 2;
  } catch {
    fingerprintBytesEstimate = entries.length * 1024;
  }

  let storage: Storage | null = null;
  try {
    if (typeof localStorage !== 'undefined') storage = localStorage;
  } catch {
    storage = null;
  }
  const lsStats = estimateLocalStorageCacheStats(storage);
  return {
    fingerprintEntriesCount: entries.length,
    fingerprintBytesEstimate,
    localStorageKeysCount: lsStats.totalKeys,
    localStorageBytesEstimate: lsStats.totalBytes,
    cacheKeysCount: lsStats.cacheKeys.length,
    cacheBytesEstimate: lsStats.cacheBytes,
  };
}

export function clearLocalSearchStorageCaches(): number {
  let removed = 0;
  try {
    if (typeof localStorage === 'undefined') return 0;
    const { cacheKeys } = estimateLocalStorageCacheStats(localStorage);
    for (const key of cacheKeys) {
      localStorage.removeItem(key);
      removed++;
    }
  } catch {
    return removed;
  }
  return removed;
}

export { computeDHashSimilarityPercent };
