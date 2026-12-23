export type CacheEngineType = 'serpapi_lens' | 'searxng' | 'gemini_grounding';

export type CacheEnvironment = 'electron' | 'render' | 'local';

export interface CacheCropRegion {
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
}

/**
 * Default TTLs:
 * - 14 days (1,209,600,000 ms) for static media / still frames / keyframes
 * - 2 hours (7,200,000 ms) for live / recent frames or trending social searches
 */
export const DEFAULT_STATIC_MEDIA_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 1_209_600_000 ms (14d)
export const DEFAULT_LIVE_RECENT_TTL_MS = 2 * 60 * 60 * 1000; // 7_200_000 ms (2h)

export interface CacheEntry<T = unknown> {
  /**
   * Format: `${engine}:${dHash}_${cropX}_${cropY}_${cropW}_${cropH}` for image/frame searches
   * or `${engine}:query_${normalizedQueryHash}_0_0_100_100` for normalized text searches
   */
  key: string;
  /** 64-bit hex perceptual hash (16 lowercase hex chars) */
  dHash: string;
  /** Target search engine tier */
  engine: CacheEngineType;
  /** Cached result payload */
  data: T;
  /** Unix epoch milliseconds when the entry was fetched/stored */
  cachedAt: number;
  /** Time-to-live in milliseconds (default 48h for static media, 2h for live/recent frames) */
  ttlMs: number;
  /** Exact semver string from package.json at the time the entry was fetched */
  sourceBuildVersion: string;
  /** Optional human-readable label or filename for diagnostics */
  label?: string;
  /** Optional crop region integers (0..100 normalized percentages or pixel bounds) */
  cropRegion?: CacheCropRegion;
}

export interface PersonTraceCacheBundle {
  schemaVersion: 1;
  appVersion: string;
  exportedAt: string;
  environment: CacheEnvironment;
  entries: CacheEntry<unknown>[];
}

export interface CacheHitMetadata {
  cached: boolean;
  cachedAt?: number;
  sourceBuildVersion?: string;
  currentBuildVersion: string;
  isLegacyBuild?: boolean;
  matchedKey?: string;
  hammingDistance?: number;
  ttlRemainingMs?: number;
}

export interface CacheEntryAgeBuckets {
  /** Cached < 6 hours ago (Fresh · Emerald) */
  freshUnder6hCount: number;
  /** Cached 6–24 hours ago (Warm · Cyan) */
  warm6hTo24hCount: number;
  /** Cached > 24 hours ago or Legacy Build (Aging · Amber) */
  agingOver24hCount: number;
  /** Expired past ttlMs (Expired · Rose) */
  expiredCount: number;
  /** Average age across all stored entries in milliseconds */
  averageAgeMs: number;
}

export interface CacheStatusResponse {
  ok: true;
  currentBuildVersion: string;
  environment: CacheEnvironment;
  storageMode: 'electron_userdata' | 'local_disk' | 'render_in_memory_lru';
  totalEntries: number;
  activeEntriesCount: number;
  legacyEntriesCount: number;
  expiredEntriesCount: number;
  legacyVersionsFound: string[];
  maxEntries: number;
  memoryUsageBytesEstimate: number;
  seedCachePath: string;
  runtimeCachePath: string | null;
  lastPersistedAt: string | null;
  ageBuckets?: CacheEntryAgeBuckets;
}

export type CacheImportMode = 'merge' | 'replace';

export interface CacheImportRequest {
  mode?: CacheImportMode;
  bundle: PersonTraceCacheBundle;
}

export interface CacheImportResponse {
  ok: boolean;
  mode: CacheImportMode;
  importedCount: number;
  skippedOrOlderCount: number;
  totalEntries: number;
  legacyEntriesCount: number;
  currentBuildVersion: string;
  environment: CacheEnvironment;
}

export interface CachePurgeLegacyResponse {
  ok: boolean;
  purgedCount: number;
  remainingEntries: number;
  currentBuildVersion: string;
}

/**
 * Normalizes a 64-bit hex dHash into an exact 16-character lowercase hex string.
 */
export function normalizeHexDHash64(rawDHash: string): string {
  const cleaned = String(rawDHash || '')
    .trim()
    .toLowerCase()
    .replace(/^0x/, '')
    .replace(/[^0-9a-f]/g, '');
  if (!cleaned) {
    return '0000000000000000';
  }
  if (cleaned.length >= 16) {
    return cleaned.slice(0, 16);
  }
  return cleaned.padStart(16, '0');
}

/**
 * Normalizes crop bounds into integer coordinates (defaults to full frame 0, 0, 100, 100).
 * Accepts either 0..1 normalized floats or integer percentage/pixel bounds.
 */
export function normalizeCacheCropRegion(crop?: Partial<CacheCropRegion> | null): CacheCropRegion {
  if (!crop) {
    return { cropX: 0, cropY: 0, cropW: 100, cropH: 100 };
  }
  const toInt = (val: number | undefined, fallback: number): number => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    if (val > 0 && val <= 1) {
      return Math.round(val * 100);
    }
    return Math.max(0, Math.round(val));
  };
  return {
    cropX: toInt(crop.cropX, 0),
    cropY: toInt(crop.cropY, 0),
    cropW: toInt(crop.cropW, 100),
    cropH: toInt(crop.cropH, 100),
  };
}

/**
 * Builds the canonical image/frame cache key:
 * `${engine}:${dHash}_${cropX}_${cropY}_${cropW}_${cropH}`
 */
export function buildImageCacheKey(params: {
  engine: CacheEngineType;
  dHash: string;
  cropX?: number;
  cropY?: number;
  cropW?: number;
  cropH?: number;
}): string {
  const normHash = normalizeHexDHash64(params.dHash);
  const { cropX, cropY, cropW, cropH } = normalizeCacheCropRegion({
    cropX: params.cropX,
    cropY: params.cropY,
    cropW: params.cropW,
    cropH: params.cropH,
  });
  return `${params.engine}:${normHash}_${cropX}_${cropY}_${cropW}_${cropH}`;
}

/**
 * Computes a deterministic 64-bit hex FNV-1a twin hash for normalized text search queries
 * so text queries also conform to the 64-bit hex dHash & key schema.
 */
export function computeNormalizedQueryHash64(rawQuery: string): string {
  const normalized = String(rawQuery || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code ^ ((i + 1) * 0x9e3779b9);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Builds a canonical cache key for normalized text queries (e.g., SearXNG or description grounding).
 */
export function buildTextQueryCacheKey(params: {
  engine: CacheEngineType;
  query: string;
}): { key: string; dHash: string } {
  const dHash = computeNormalizedQueryHash64(params.query);
  return {
    key: `${params.engine}:${dHash}_0_0_100_100`,
    dHash,
  };
}

/**
 * Parses a cache key of the form `${engine}:${dHash}_${cropX}_${cropY}_${cropW}_${cropH}`.
 */
export function parseCacheKey(key: string): {
  engine: CacheEngineType | null;
  dHash: string;
  cropSuffix: string;
  cropRegion: CacheCropRegion;
} {
  const raw = String(key || '').trim();
  const colonIdx = raw.indexOf(':');
  const enginePart = colonIdx !== -1 ? raw.slice(0, colonIdx) : '';
  const rest = colonIdx !== -1 ? raw.slice(colonIdx + 1) : raw;
  const parts = rest.split('_');
  const dHash = normalizeHexDHash64(parts[0] || '');
  const cropX = Number.isFinite(Number(parts[1])) ? Math.round(Number(parts[1])) : 0;
  const cropY = Number.isFinite(Number(parts[2])) ? Math.round(Number(parts[2])) : 0;
  const cropW = Number.isFinite(Number(parts[3])) ? Math.round(Number(parts[3])) : 100;
  const cropH = Number.isFinite(Number(parts[4])) ? Math.round(Number(parts[4])) : 100;
  const validEngine: CacheEngineType | null =
    enginePart === 'serpapi_lens' ||
    enginePart === 'searxng' ||
    enginePart === 'gemini_grounding'
      ? enginePart
      : null;

  return {
    engine: validEngine,
    dHash,
    cropSuffix: `${cropX}_${cropY}_${cropW}_${cropH}`,
    cropRegion: { cropX, cropY, cropW, cropH },
  };
}

const NIBBLE_POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/**
 * Computes the exact 64-bit Hamming distance (0..64 differing bits) between two 16-char hex dHashes.
 */
export function computeHexDHashHammingDistance(hashA: string, hashB: string): number {
  const a = normalizeHexDHash64(hashA);
  const b = normalizeHexDHash64(hashB);
  if (a === b) return 0;
  let distance = 0;
  for (let i = 0; i < 16; i++) {
    const nibA = parseInt(a[i], 16);
    const nibB = parseInt(b[i], 16);
    if (Number.isNaN(nibA) || Number.isNaN(nibB)) {
      distance += 4;
    } else {
      distance += NIBBLE_POPCOUNT[(nibA ^ nibB) & 0x0f];
    }
  }
  return distance;
}

/**
 * Formats a Unix epoch timestamp (ms) as a human-friendly relative time string (e.g., "4m ago", "2h ago", "3d ago").
 */
export function formatRelativeCacheAge(cachedAtMs?: number, nowMs = Date.now()): string {
  if (typeof cachedAtMs !== 'number' || !Number.isFinite(cachedAtMs) || cachedAtMs <= 0) {
    return 'just now';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - cachedAtMs) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 48) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}
