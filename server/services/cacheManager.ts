import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  buildImageCacheKey,
  buildTextQueryCacheKey,
  CacheCropRegion,
  CacheEngineType,
  CacheEntry,
  CacheEnvironment,
  CacheHitMetadata,
  CacheImportMode,
  CacheImportResponse,
  CachePurgeLegacyResponse,
  CacheStatusResponse,
  computeHexDHashHammingDistance,
  DEFAULT_LIVE_RECENT_TTL_MS,
  DEFAULT_STATIC_MEDIA_TTL_MS,
  PersonTraceCacheBundle,
  normalizeCacheCropRegion,
  normalizeHexDHash64,
  parseCacheKey,
} from '../../src/types/cache';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const MAX_RENDER_LRU_ENTRIES = 500;
export const MAX_IMPORT_ENTRIES = 5000;
export const DEFAULT_HAMMING_THRESHOLD_BITS = 3;

export interface CacheManagerOptions {
  appVersion?: string;
  environment?: CacheEnvironment;
  seedCachePath?: string;
  runtimeCachePath?: string | null;
  maxEntries?: number;
  nowFn?: () => number;
}

export interface CacheLookupParams {
  engine: CacheEngineType;
  /** Either provide dHash (+ optional cropRegion) for image/frame queries or query for text queries */
  dHash?: string;
  cropRegion?: Partial<CacheCropRegion> | null;
  query?: string;
  forceRefresh?: boolean;
  maxHammingDistance?: number;
}

export interface CacheLookupResult<T = unknown> {
  hit: boolean;
  entry: CacheEntry<T> | null;
  metadata: CacheHitMetadata;
}

export interface CacheWriteParams<T = unknown> {
  engine: CacheEngineType;
  dHash?: string;
  cropRegion?: Partial<CacheCropRegion> | null;
  query?: string;
  data: T;
  ttlMs?: number;
  isLiveOrRecentFrame?: boolean;
  label?: string;
  sourceBuildVersion?: string;
  forceOverwrite?: boolean;
}

/**
 * Reads the single-source-of-truth build version from `package.json` on startup,
 * falling back to `process.env.APP_VERSION` if running inside a packaged Electron bundle.
 */
export function resolveBuildVersionFromPackageJson(customRootDir?: string): string {
  const candidates = [
    customRootDir ? path.join(customRootDir, 'package.json') : null,
    path.resolve(process.cwd(), 'package.json'),
    path.resolve(__dirname, '../../package.json'),
    path.resolve(__dirname, '../package.json'),
  ].filter((p): p is string => Boolean(p));

  for (const pkgPath of candidates) {
    try {
      if (fs.existsSync(pkgPath)) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
          version?: string;
        };
        if (typeof parsed.version === 'string' && parsed.version.trim()) {
          return parsed.version.trim();
        }
      }
    } catch {
      // try next candidate
    }
  }

  const envVer = (process.env.APP_VERSION || '').trim();
  return envVer || '1.0.2';
}

/**
 * Detects which of the three Person Trace deployment environments is active:
 * 1. `'electron'` — Windows desktop `.exe` (`process.env.USER_DATA_PATH` or `process.env.PERSONTRACE_ENV === 'electron'`)
 * 2. `'render'` — Render cloud web deployment (`process.env.RENDER === 'true'` or `process.env.RENDER_EXTERNAL_URL`)
 * 3. `'local'` — Local Git development (`npm run dev`)
 */
export function detectCacheEnvironment(env: NodeJS.ProcessEnv = process.env): CacheEnvironment {
  if (
    env.PERSONTRACE_ENV === 'electron' ||
    Boolean(env.USER_DATA_PATH && env.USER_DATA_PATH.trim())
  ) {
    return 'electron';
  }
  if (
    env.PERSONTRACE_ENV === 'render' ||
    String(env.RENDER || '').toLowerCase() === 'true' ||
    Boolean(env.RENDER_EXTERNAL_URL && env.RENDER_EXTERNAL_URL.trim())
  ) {
    return 'render';
  }
  return 'local';
}

/**
 * Resolves the default `data/seed-cache.json` path across local dev, Render, and Electron `asar.unpacked`.
 */
export function resolveDefaultSeedCachePath(): string {
  const candidates = [
    path.resolve(process.cwd(), 'data', 'seed-cache.json'),
    path.resolve(__dirname, '../../data/seed-cache.json'),
    path.resolve(__dirname, '../data/seed-cache.json'),
    path.resolve(process.cwd(), 'resources', 'app.asar.unpacked', 'data', 'seed-cache.json'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

/**
 * Resolves the runtime cache file path based on the active environment:
 * - Electron `.exe`: `path.join(process.env.USER_DATA_PATH, 'cache', 'persontrace-cache.json')`
 * - Local Dev: `path.resolve(process.cwd(), 'data', 'runtime-cache.json')`
 * - Render: `null` (uses in-memory LRU Map hydrated from `data/seed-cache.json`)
 */
export function resolveDefaultRuntimeCachePath(
  environment: CacheEnvironment,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (environment === 'render') {
    return null;
  }
  if (environment === 'electron' && env.USER_DATA_PATH && env.USER_DATA_PATH.trim()) {
    return path.join(env.USER_DATA_PATH.trim(), 'cache', 'persontrace-cache.json');
  }
  return path.resolve(process.cwd(), 'data', 'runtime-cache.json');
}

/**
 * Confidence & Quality Guard:
 * Rejects weak, blurry, or empty responses so they are never written to the cache.
 * - For `serpapi_lens`: requires either >= 2 `visual_matches` / `exact_matches` / `matches`, OR a non-empty `knowledge_graph`.
 * - For `searxng`: requires at least 1 valid result item.
 * - For `gemini_grounding`: requires a non-empty `likelyTitle` or at least 1 match/groundedLink.
 */
export function isCacheableSearchPayload(
  engine: CacheEngineType,
  data: unknown
): boolean {
  if (!data || typeof data !== 'object') {
    return false;
  }

  const record = data as Record<string, unknown>;
  if (record.error || record.rateLimited === true) {
    return false;
  }

  if (engine === 'serpapi_lens') {
    const visualMatches = Array.isArray(record.visual_matches)
      ? record.visual_matches
      : [];
    const exactMatches = Array.isArray(record.exact_matches)
      ? record.exact_matches
      : [];
    const directMatches = Array.isArray(record.matches)
      ? record.matches
      : [];
    const rankedRawMatches = Array.isArray(record.rawVisualMatches)
      ? record.rawVisualMatches
      : [];
    const knowledgeGraph = Array.isArray(record.knowledge_graph)
      ? record.knowledge_graph
      : record.knowledge_graph && typeof record.knowledge_graph === 'object'
        ? [record.knowledge_graph]
        : [];

    const totalVisualCount = Math.max(
      visualMatches.length + exactMatches.length,
      directMatches.length,
      rankedRawMatches.length
    );

    if (totalVisualCount < 2 && knowledgeGraph.length === 0) {
      return false;
    }
    return true;
  }

  if (engine === 'searxng') {
    const results = Array.isArray(record.results)
      ? record.results
      : Array.isArray(record.matches)
        ? record.matches
        : [];
    return results.length >= 1;
  }

  if (engine === 'gemini_grounding') {
    const report =
      record.report && typeof record.report === 'object'
        ? (record.report as Record<string, unknown>)
        : record;
    const likelyTitle = String(report.likelyTitle || '').trim();
    const groundedLinks = Array.isArray(report.groundedLinks)
      ? report.groundedLinks
      : [];
    const matches = Array.isArray(record.matches) ? record.matches : [];

    if (
      !likelyTitle ||
      /unidentified clip|no exact video source found/i.test(likelyTitle)
    ) {
      return groundedLinks.length >= 2 || matches.length >= 2;
    }
    return true;
  }

  return false;
}

/**
 * Validates and sanitizes an untrusted `CacheEntry` object from disk or JSON import.
 */
export function sanitizeCacheEntry(
  raw: unknown,
  fallbackBuildVersion: string
): CacheEntry<unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const rawEngine = String(obj.engine || '').trim();
  const engine: CacheEngineType | null =
    rawEngine === 'serpapi_lens' ||
    rawEngine === 'searxng' ||
    rawEngine === 'gemini_grounding'
      ? rawEngine
      : null;
  if (!engine) return null;

  const rawKey = String(obj.key || '').trim();
  const parsedKey = parseCacheKey(rawKey);
  const dHash = normalizeHexDHash64(
    typeof obj.dHash === 'string' && obj.dHash.trim()
      ? obj.dHash
      : parsedKey.dHash
  );

  const cropRegion = normalizeCacheCropRegion(
    obj.cropRegion && typeof obj.cropRegion === 'object'
      ? (obj.cropRegion as Partial<CacheCropRegion>)
      : parsedKey.cropRegion
  );

  const canonicalKey =
    rawKey && rawKey.startsWith(`${engine}:`)
      ? rawKey
      : buildImageCacheKey({
          engine,
          dHash,
          ...cropRegion,
        });

  const cachedAt = Number(obj.cachedAt);
  if (!Number.isFinite(cachedAt) || cachedAt <= 0) return null;

  const ttlMs = Number(obj.ttlMs);
  const validTtlMs =
    Number.isFinite(ttlMs) && ttlMs > 0 ? Math.round(ttlMs) : DEFAULT_STATIC_MEDIA_TTL_MS;

  const sourceBuildVersion =
    typeof obj.sourceBuildVersion === 'string' && obj.sourceBuildVersion.trim()
      ? obj.sourceBuildVersion.trim().slice(0, 32)
      : fallbackBuildVersion;

  if (obj.data === undefined || obj.data === null) return null;

  const label =
    typeof obj.label === 'string' && obj.label.trim()
      ? obj.label.trim().slice(0, 240)
      : undefined;

  return {
    key: canonicalKey,
    dHash,
    engine,
    data: obj.data,
    cachedAt: Math.round(cachedAt),
    ttlMs: validTtlMs,
    sourceBuildVersion,
    ...(label ? { label } : {}),
    cropRegion,
  };
}

export class PersonTraceCacheManager {
  private readonly currentBuildVersion: string;
  private readonly environment: CacheEnvironment;
  private readonly seedCachePath: string;
  private readonly runtimeCachePath: string | null;
  private readonly maxEntries: number;
  private readonly nowFn: () => number;
  /**
   * Ordered Map acting as an LRU store (insertion order = oldest first; re-inserting moves to most-recent tail).
   */
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private lastPersistedAt: string | null = null;

  constructor(options: CacheManagerOptions = {}) {
    this.currentBuildVersion =
      options.appVersion?.trim() || resolveBuildVersionFromPackageJson();
    this.environment = options.environment || detectCacheEnvironment();
    this.seedCachePath = options.seedCachePath || resolveDefaultSeedCachePath();
    this.runtimeCachePath =
      options.runtimeCachePath !== undefined
        ? options.runtimeCachePath
        : resolveDefaultRuntimeCachePath(this.environment);
    this.maxEntries =
      typeof options.maxEntries === 'number' && options.maxEntries > 0
        ? options.maxEntries
        : MAX_RENDER_LRU_ENTRIES;
    this.nowFn = options.nowFn || (() => Date.now());

    this.hydrateOnBoot();
  }

  public getCurrentBuildVersion(): string {
    return this.currentBuildVersion;
  }

  public getEnvironment(): CacheEnvironment {
    return this.environment;
  }

  /**
   * Boot Merge Priority:
   * 1. Load `data/seed-cache.json` first.
   * 2. Layer runtime cache entries on top (newer `cachedAt` wins).
   */
  public hydrateOnBoot(): void {
    this.store.clear();

    // Tier 1: Seed Cache (tracked in Git & bundled in Electron .exe)
    this.loadBundleFromDisk(this.seedCachePath, 'merge');

    // Tier 2: Runtime Cache (Electron userData or local data/runtime-cache.json)
    if (this.runtimeCachePath) {
      this.loadBundleFromDisk(this.runtimeCachePath, 'merge');
    }

    this.enforceMaxLruCapacity();
  }

  private loadBundleFromDisk(filePath: string, mode: CacheImportMode): void {
    try {
      if (!filePath || !fs.existsSync(filePath)) return;
      const rawText = fs.readFileSync(filePath, 'utf-8');
      if (!rawText.trim()) return;
      const parsed = JSON.parse(rawText) as Partial<PersonTraceCacheBundle>;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
        return;
      }
      this.applyEntriesToStore(parsed.entries, mode);
    } catch {
      // Non-fatal if cache file is unreadable or missing on first boot
    }
  }

  private applyEntriesToStore(
    rawEntries: unknown[],
    mode: CacheImportMode
  ): { importedCount: number; skippedOrOlderCount: number } {
    if (mode === 'replace') {
      this.store.clear();
    }

    let importedCount = 0;
    let skippedOrOlderCount = 0;

    const bounded = rawEntries.slice(0, MAX_IMPORT_ENTRIES);
    for (const raw of bounded) {
      const sanitized = sanitizeCacheEntry(raw, this.currentBuildVersion);
      if (!sanitized) {
        skippedOrOlderCount += 1;
        continue;
      }

      const existing = this.store.get(sanitized.key);
      if (mode === 'merge' && existing && existing.cachedAt > sanitized.cachedAt) {
        skippedOrOlderCount += 1;
        continue;
      }

      if (existing) {
        this.store.delete(sanitized.key);
      }
      this.store.set(sanitized.key, sanitized);
      importedCount += 1;
    }

    this.enforceMaxLruCapacity();
    return { importedCount, skippedOrOlderCount };
  }

  private touchLruKey(key: string, entry: CacheEntry<unknown>): void {
    this.store.delete(key);
    this.store.set(key, entry);
  }

  private enforceMaxLruCapacity(): void {
    if (this.store.size <= this.maxEntries) return;

    // Sort by cachedAt ascending so the oldest entries are evicted first when over capacity
    const entriesSortedByAge = Array.from(this.store.entries()).sort(
      (a, b) => a[1].cachedAt - b[1].cachedAt
    );
    const excessCount = this.store.size - this.maxEntries;
    for (let i = 0; i < excessCount; i++) {
      this.store.delete(entriesSortedByAge[i][0]);
    }
  }

  public isEntryExpired(entry: CacheEntry<unknown>, nowMs = this.nowFn()): boolean {
    return nowMs - entry.cachedAt > entry.ttlMs;
  }

  public isLegacyBuildEntry(entry: CacheEntry<unknown>): boolean {
    return entry.sourceBuildVersion !== this.currentBuildVersion;
  }

  public buildHitMetadata(
    entry: CacheEntry<unknown> | null,
    hammingDistance?: number
  ): CacheHitMetadata {
    if (!entry) {
      return {
        cached: false,
        currentBuildVersion: this.currentBuildVersion,
      };
    }
    const nowMs = this.nowFn();
    const isLegacyBuild = this.isLegacyBuildEntry(entry);
    return {
      cached: true,
      cachedAt: entry.cachedAt,
      sourceBuildVersion: entry.sourceBuildVersion,
      currentBuildVersion: this.currentBuildVersion,
      isLegacyBuild,
      matchedKey: entry.key,
      ...(typeof hammingDistance === 'number' ? { hammingDistance } : {}),
      ttlRemainingMs: Math.max(0, entry.ttlMs - (nowMs - entry.cachedAt)),
    };
  }

  /**
   * Smart Cache Lookup:
   * - Respects `forceRefresh: true` (immediately returns `hit: false` so caller re-fetches with `no_cache=true`).
   * - Evicts/ignores expired entries where `Date.now() - cachedAt > ttlMs`.
   * - For text queries (`query` provided without `dHash`), performs an exact normalized query-hash key lookup.
   * - For image/frame searches (`dHash` provided), first checks exact key match, then scans entries with the
   *   same `engine` and crop region (`${cropX}_${cropY}_${cropW}_${cropH}`) whose 64-bit `dHash` Hamming distance
   *   is `<= maxHammingDistance` (default 3 bits), selecting the closest Hamming match (tie-breaking by newest `cachedAt`).
   */
  public lookup<T = unknown>(params: CacheLookupParams): CacheLookupResult<T> {
    if (params.forceRefresh) {
      return {
        hit: false,
        entry: null,
        metadata: this.buildHitMetadata(null),
      };
    }

    const nowMs = this.nowFn();
    const isTextQuery = Boolean(params.query && !params.dHash);
    const cropRegion = normalizeCacheCropRegion(params.cropRegion);
    const targetCropSuffix = `${cropRegion.cropX}_${cropRegion.cropY}_${cropRegion.cropW}_${cropRegion.cropH}`;

    let targetKey: string;
    let targetDHash: string;

    if (isTextQuery) {
      const built = buildTextQueryCacheKey({
        engine: params.engine,
        query: params.query || '',
      });
      targetKey = built.key;
      targetDHash = built.dHash;
    } else {
      targetDHash = normalizeHexDHash64(params.dHash || '');
      targetKey = buildImageCacheKey({
        engine: params.engine,
        dHash: targetDHash,
        ...cropRegion,
      });
    }

    // 1. Exact key check
    const exactEntry = this.store.get(targetKey);
    if (exactEntry) {
      if (!this.isEntryExpired(exactEntry, nowMs)) {
        this.touchLruKey(targetKey, exactEntry);
        return {
          hit: true,
          entry: exactEntry as CacheEntry<T>,
          metadata: this.buildHitMetadata(exactEntry, 0),
        };
      } else {
        this.store.delete(targetKey);
      }
    }

    // If text query, do not perform perceptual Hamming distance matching
    if (isTextQuery) {
      return {
        hit: false,
        entry: null,
        metadata: this.buildHitMetadata(null),
      };
    }

    // 2. Perceptual 64-bit dHash Hamming Distance Match (<= 3 bits) on same engine + crop region
    const maxHamming =
      typeof params.maxHammingDistance === 'number'
        ? Math.max(0, params.maxHammingDistance)
        : DEFAULT_HAMMING_THRESHOLD_BITS;

    let bestCandidate: CacheEntry<unknown> | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (const [key, candidate] of this.store.entries()) {
      if (candidate.engine !== params.engine) continue;
      if (this.isEntryExpired(candidate, nowMs)) {
        continue;
      }

      const candCrop = normalizeCacheCropRegion(
        candidate.cropRegion || parseCacheKey(key).cropRegion
      );
      const candCropSuffix = `${candCrop.cropX}_${candCrop.cropY}_${candCrop.cropW}_${candCrop.cropH}`;
      if (candCropSuffix !== targetCropSuffix) {
        continue;
      }

      const distance = computeHexDHashHammingDistance(targetDHash, candidate.dHash);
      if (distance <= maxHamming) {
        if (
          distance < bestDistance ||
          (distance === bestDistance &&
            bestCandidate &&
            candidate.cachedAt > bestCandidate.cachedAt)
        ) {
          bestDistance = distance;
          bestCandidate = candidate;
        }
      }
    }

    if (bestCandidate) {
      this.touchLruKey(bestCandidate.key, bestCandidate);
      return {
        hit: true,
        entry: bestCandidate as CacheEntry<T>,
        metadata: this.buildHitMetadata(bestCandidate, bestDistance),
      };
    }

    return {
      hit: false,
      entry: null,
      metadata: this.buildHitMetadata(null),
    };
  }

  /**
   * Writes an entry to the cache after enforcing confidence/quality guards.
   * When `forceOverwrite: true` (e.g., after a `forceRefresh` re-fetch), overwrites any existing
   * entry matching the exact key or within `<= 3` bits Hamming distance for the same crop region,
   * updating `sourceBuildVersion` to `this.currentBuildVersion`.
   */
  public set<T = unknown>(params: CacheWriteParams<T>): {
    stored: boolean;
    entry: CacheEntry<T> | null;
    reason?: string;
  } {
    if (!isCacheableSearchPayload(params.engine, params.data)) {
      return {
        stored: false,
        entry: null,
        reason: 'Payload rejected by cache confidence guard (insufficient visual_matches / empty result).',
      };
    }

    const nowMs = this.nowFn();
    const isTextQuery = Boolean(params.query && !params.dHash);
    const cropRegion = normalizeCacheCropRegion(params.cropRegion);
    const targetCropSuffix = `${cropRegion.cropX}_${cropRegion.cropY}_${cropRegion.cropW}_${cropRegion.cropH}`;

    let key: string;
    let dHash: string;

    if (isTextQuery) {
      const built = buildTextQueryCacheKey({
        engine: params.engine,
        query: params.query || '',
      });
      key = built.key;
      dHash = built.dHash;
    } else {
      dHash = normalizeHexDHash64(params.dHash || '');
      key = buildImageCacheKey({
        engine: params.engine,
        dHash,
        ...cropRegion,
      });
    }

    // If forceOverwrite is set for an image dHash, also remove any stale perceptual neighbor (<= 3 bits)
    // so subsequent lookups hit the freshly refreshed entry with the current build version.
    if (params.forceOverwrite && !isTextQuery) {
      for (const [existingKey, existingEntry] of Array.from(this.store.entries())) {
        if (existingEntry.engine !== params.engine) continue;
        const existingCrop = normalizeCacheCropRegion(
          existingEntry.cropRegion || parseCacheKey(existingKey).cropRegion
        );
        const existingSuffix = `${existingCrop.cropX}_${existingCrop.cropY}_${existingCrop.cropW}_${existingCrop.cropH}`;
        if (
          existingSuffix === targetCropSuffix &&
          computeHexDHashHammingDistance(dHash, existingEntry.dHash) <=
            DEFAULT_HAMMING_THRESHOLD_BITS
        ) {
          this.store.delete(existingKey);
        }
      }
    }

    const ttlMs =
      typeof params.ttlMs === 'number' && params.ttlMs > 0
        ? Math.round(params.ttlMs)
        : params.isLiveOrRecentFrame
          ? DEFAULT_LIVE_RECENT_TTL_MS
          : DEFAULT_STATIC_MEDIA_TTL_MS;

    const entry: CacheEntry<T> = {
      key,
      dHash,
      engine: params.engine,
      data: params.data,
      cachedAt: nowMs,
      ttlMs,
      sourceBuildVersion: params.sourceBuildVersion?.trim() || this.currentBuildVersion,
      ...(params.label ? { label: params.label.trim().slice(0, 240) } : {}),
      cropRegion,
    };

    if (this.store.has(key)) {
      this.store.delete(key);
    }
    this.store.set(key, entry);
    this.enforceMaxLruCapacity();
    this.persistToDisk();

    return {
      stored: true,
      entry,
    };
  }

  /**
   * Persists the current cache store to `this.runtimeCachePath` when running in Electron or Local Dev.
   * On Render (`this.runtimeCachePath === null`), persistence stays in the 500-entry in-memory LRU Map.
   */
  public persistToDisk(): boolean {
    if (!this.runtimeCachePath) {
      this.lastPersistedAt = new Date(this.nowFn()).toISOString();
      return false;
    }

    try {
      const dir = path.dirname(this.runtimeCachePath);
      fs.mkdirSync(dir, { recursive: true });
      const bundle = this.exportBundle();
      const tmpPath = `${this.runtimeCachePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(bundle, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.runtimeCachePath);
      this.lastPersistedAt = bundle.exportedAt;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Returns a complete `PersonTraceCacheBundle` envelope for `GET /api/cache/export` or disk persistence.
   */
  public exportBundle(): PersonTraceCacheBundle {
    const entries = Array.from(this.store.values()).sort(
      (a, b) => b.cachedAt - a.cachedAt
    );
    return {
      schemaVersion: 1,
      appVersion: this.currentBuildVersion,
      exportedAt: new Date(this.nowFn()).toISOString(),
      environment: this.environment,
      entries,
    };
  }

  /**
   * Validates and imports a `PersonTraceCacheBundle` (`POST /api/cache/import`) in `'merge'` or `'replace'` mode.
   */
  public importBundle(
    bundleInput: unknown,
    mode: CacheImportMode = 'merge'
  ): CacheImportResponse {
    if (!bundleInput || typeof bundleInput !== 'object') {
      throw new Error('Invalid cache bundle: expected a JSON object.');
    }
    const candidate = bundleInput as Partial<PersonTraceCacheBundle>;
    if (candidate.schemaVersion !== 1) {
      throw new Error(
        `Unsupported cache bundle schemaVersion "${String(candidate.schemaVersion)}". Expected schemaVersion: 1.`
      );
    }
    if (!Array.isArray(candidate.entries)) {
      throw new Error('Invalid cache bundle: "entries" must be an array.');
    }

    const validMode: CacheImportMode = mode === 'replace' ? 'replace' : 'merge';
    const { importedCount, skippedOrOlderCount } = this.applyEntriesToStore(
      candidate.entries,
      validMode
    );
    this.persistToDisk();

    const status = this.getStatus();
    return {
      ok: true,
      mode: validMode,
      importedCount,
      skippedOrOlderCount,
      totalEntries: status.totalEntries,
      legacyEntriesCount: status.legacyEntriesCount,
      currentBuildVersion: this.currentBuildVersion,
      environment: this.environment,
    };
  }

  /**
   * Purges only entries where `sourceBuildVersion !== currentBuildVersion` (`DELETE /api/cache/legacy`).
   */
  public purgeLegacyEntries(): CachePurgeLegacyResponse {
    let purgedCount = 0;
    for (const [key, entry] of Array.from(this.store.entries())) {
      if (entry.sourceBuildVersion !== this.currentBuildVersion) {
        this.store.delete(key);
        purgedCount += 1;
      }
    }
    this.persistToDisk();
    return {
      ok: true,
      purgedCount,
      remainingEntries: this.store.size,
      currentBuildVersion: this.currentBuildVersion,
    };
  }

  /**
   * Returns diagnostic status (`GET /api/cache/status`) including current build version,
   * environment, total entries, legacy-version entry count, and memory/disk status.
   */
  public getStatus(): CacheStatusResponse {
    const nowMs = this.nowFn();
    let activeEntriesCount = 0;
    let legacyEntriesCount = 0;
    let expiredEntriesCount = 0;
    let freshUnder6hCount = 0;
    let warm6hTo24hCount = 0;
    let agingOver24hCount = 0;
    let totalAgeMs = 0;
    const legacyVersionsSet = new Set<string>();
    const sixHoursMs = 6 * 60 * 60 * 1000;
    const twentyFourHoursMs = 24 * 60 * 60 * 1000;

    for (const entry of this.store.values()) {
      const expired = this.isEntryExpired(entry, nowMs);
      const ageMs = Math.max(0, nowMs - entry.cachedAt);
      totalAgeMs += ageMs;

      if (expired) {
        expiredEntriesCount += 1;
      } else {
        activeEntriesCount += 1;
        if (ageMs < sixHoursMs && entry.sourceBuildVersion === this.currentBuildVersion) {
          freshUnder6hCount += 1;
        } else if (ageMs < twentyFourHoursMs && entry.sourceBuildVersion === this.currentBuildVersion) {
          warm6hTo24hCount += 1;
        } else {
          agingOver24hCount += 1;
        }
      }
      if (entry.sourceBuildVersion !== this.currentBuildVersion) {
        legacyEntriesCount += 1;
        legacyVersionsSet.add(entry.sourceBuildVersion);
      }
    }

    const storageMode: CacheStatusResponse['storageMode'] =
      this.environment === 'electron'
        ? 'electron_userdata'
        : this.environment === 'render'
          ? 'render_in_memory_lru'
          : 'local_disk';

    let memoryUsageBytesEstimate = 0;
    try {
      memoryUsageBytesEstimate = Buffer.byteLength(
        JSON.stringify(Array.from(this.store.values())),
        'utf-8'
      );
    } catch {
      memoryUsageBytesEstimate = this.store.size * 1024;
    }

    return {
      ok: true,
      currentBuildVersion: this.currentBuildVersion,
      environment: this.environment,
      storageMode,
      totalEntries: this.store.size,
      activeEntriesCount,
      legacyEntriesCount,
      expiredEntriesCount,
      legacyVersionsFound: Array.from(legacyVersionsSet).sort(),
      maxEntries: this.maxEntries,
      memoryUsageBytesEstimate,
      seedCachePath: this.seedCachePath,
      runtimeCachePath: this.runtimeCachePath,
      lastPersistedAt: this.lastPersistedAt,
      ageBuckets: {
        freshUnder6hCount,
        warm6hTo24hCount,
        agingOver24hCount,
        expiredCount: expiredEntriesCount,
        averageAgeMs: this.store.size > 0 ? Math.round(totalAgeMs / this.store.size) : 0,
      },
    };
  }
}

export const globalCacheManager = new PersonTraceCacheManager();
