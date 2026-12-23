import 'dotenv/config';
import express, { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  buildDeterministicDescriptionSearchResult,
  classifyPlatform,
  extractDomain,
  normalizeMatchUrl,
} from './src/utils/searchHelpers';
import { computeDeterministicDHash64 } from './src/utils/searchPrep';
import { buildEvidenceSynthesis, synthesisReportToText } from './src/utils/evidenceSynthesis';
import type {
  AggregatedLensMatch,
  DisambiguatedSource,
  GroundedSourceLink,
  HybridSearchMode,
  PersonSeedInput,
  PersonTraceResultBundle,
  PersonTraceSearchHit,
  TraceProgressEvent,
} from './src/types/persontrace';
import {
  disambiguateResults,
  type AvatarClusterInput,
} from './server/search/disambiguate';
import {
  resolveSubjectAvatar,
  sanitizeHttpAvatarUrl,
} from './server/search/avatarResolver';
import {
  extractTimelineEvents,
  isValidEmailAddress,
  normalizeDomain,
  pivotBundleToDisambiguationSources,
  pivotDomain,
  pivotEmail,
  pivotUsername,
  sanitizeHandle,
} from './server/search/pivoters';
import type { PivotBundle } from './src/types/persontrace';
import { registerCodebaseRoutes } from './server/routes/codebaseRoutes';
import { registerAdminAuthRoutes } from './server/routes/adminAuthRoutes';
import { createAdminPasscodeService } from './server/services/adminPasscode';
import {
  createRequireAdmin,
  createSearchRateLimiter,
} from './server/services/requestGuards';
import { runQuickSearch } from './server/search/quickSearch';
import { fetchReaderView } from './server/search/readerView';
import {
  getRuntimeSerpPreferences,
  querySerpApiVisualEnginesForSingleFrame,
  registerTempImageAndSerpConfigRoutes,
  resolveActiveImgbbApiKey,
  resolveActiveSerpApiKey,
  resolveEnableYandex,
  resolvePublicBaseUrl,
  resolveSafeSearchOff,
} from './server/search/serpApiEngine';
import {
  executeMultiEngineDescriptionSerpSearch,
} from './server/search/descriptionSearch';
import {
  resolveActiveSerperApiKey,
  resolveSearchProviderMode,
  type SearchProviderMode,
} from './server/search/serperProvider';
import {
  getRuntimeSearxngPreferences,
  normalizeSearxngBaseUrl,
  resolveActiveSearxngUrl,
  testSearxngConnection,
} from './server/search/searxngProvider';
import {
  PERSONTRACE_RATE_LIMIT_MESSAGE,
  PERSONTRACE_UNAVAILABLE_MESSAGE,
  sanitizeServerErrorMessage,
} from './server/search/qaEngine';
import { executeDeepImageOriginPipeline } from './server/search/imageOriginPipeline';
import {
  deriveHandlesFromName,
  isCorroboratedForName,
  lookupNameSources,
} from './server/search/coverage';
import {
  buildExtendedPlatformQueries,
  lookupEnsName,
  lookupExtendedNameSources,
} from './server/search/extendedSources';
import { USERNAME_SITES } from './server/search/usernameSites';
import {
  applyIdentityLinkSignals,
  buildIdentityGraph,
  identityGraphToPivotHits,
} from './server/search/identityGraph';
import { lookupCommonCrawl } from './server/search/commonCrawl';
import {
  analyzePhotoAppearance,
  applyAppearanceCrossChecks,
  crossCheckAppearance,
} from './server/search/photoAppearance';
import type { PhotoAppearanceAnalysis } from './src/types/persontrace';
import {
  lookupWikidataTimeline,
  lookupWaybackFirstCaptures,
  type WikidataTimelineResult,
} from './server/search/timelineData';
import type { OrganizationEntity, TimelineEvent } from './src/types/persontrace';
import { WatchlistStore, runDueWatchlist } from './server/services/watchlist';
import type { IdentityGraph, UsernamePivotHit } from './src/types/persontrace';
import { globalCacheManager } from './server/services/cacheManager';
import type { CacheImportMode } from './src/types/cache';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3001;
const APP_BUILD_VERSION = globalCacheManager.getCurrentBuildVersion();

app.use(express.json({ limit: '25mb' }));

// Admin auth + request guards. The loopback exception inside these guards
// only applies when the server is bound to a loopback interface (Electron
// spawns it with HOST=127.0.0.1); on 0.0.0.0 / hosted deploys, sensitive
// routes require an admin session and search routes are rate-limited per IP.
const BOUND_HOST = process.env.HOST || '0.0.0.0';
const adminAuthService = createAdminPasscodeService({
  hashFilePath: path.join(__dirname, 'data', 'admin-passcode.hash.json'),
});
const requireAdmin = createRequireAdmin(adminAuthService, { boundHost: BOUND_HOST });
const watchlistStore = new WatchlistStore(
  path.join(__dirname, 'data', 'watchlist.json')
);
const searchRateLimiter = createSearchRateLimiter({
  maxRequests: 60,
  windowMs: 10 * 60 * 1000,
  boundHost: BOUND_HOST,
});
app.use('/api/search', searchRateLimiter);
app.use('/api/pivot', searchRateLimiter);
app.use('/api/quick-search', searchRateLimiter);
app.use('/api/searxng/test', searchRateLimiter);
app.use('/api/health/providers', searchRateLimiter);
app.use('/api/upload-temp-image', searchRateLimiter);
app.use('/api/watchlist', searchRateLimiter);

function hasConfiguredGeminiKey(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key.trim() !== '' && key !== 'MY_GEMINI_API_KEY');
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(PERSONTRACE_UNAVAILABLE_MESSAGE);
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'PersonTrace-Engine/1.0',
      },
    },
  });
}

function buildSeedQueries(seed: PersonSeedInput): string[] {
  const queries: string[] = [];
  const fullName = (seed.fullName || '').trim();
  const alias = (seed.alias || '').trim().replace(/^@+/, '');
  const email = (seed.email || '').trim();
  const domain = (seed.domain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');

  if (fullName && alias) queries.push(`"${fullName}" "${alias}"`);
  else if (fullName) queries.push(`"${fullName}"`);

  if (alias) queries.push(`"${alias}"`);
  if (email) queries.push(`"${email}"`);
  if (domain && fullName) queries.push(`"${fullName}" site:${domain}`);
  else if (domain) queries.push(`site:${domain}`);

  if (fullName) {
    // Platform-targeted queries: these surface profile pages that generic
    // web search buries under news coverage of famous namesakes.
    queries.push(
      `"${fullName}" (site:linkedin.com/in OR site:github.com OR site:x.com OR site:youtube.com/@)`
    );
    queries.push(`"${fullName}" profile OR biography OR interview`);
    // Key-gated / bot-walled platforms (Scholar, Crunchbase, Spotify
    // artist, Strava, Discogs, DBLP, OpenCorporates, patents, Congress,
    // archive.today) via combined site: queries, never direct scraping.
    queries.push(...buildExtendedPlatformQueries(fullName));
    const parts = fullName.split(/\s+/).filter(Boolean);
    if (parts.length > 2) {
      // Middle-name/initial variants: "John Q Public" also appears as
      // "John Public" in most indexes.
      queries.push(`"${parts[0]} ${parts[parts.length - 1]}"`);
    }
    if (!alias && !domain) {
      queries.push(`${fullName} github OR linkedin OR portfolio`);
    }
  }

  return Array.from(new Set(queries.map((q) => q.trim()).filter(Boolean))).slice(0, 8);
}

/**
 * Race a provider task against a deadline. A slow source (Render SearXNG
 * cold start, a hung API) degrades to "no results from that source"
 * instead of stalling the whole trace — partial results beat no results.
 */
function withDeadline<T>(task: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    task.catch(() => fallback),
    new Promise<T>((resolve) => {
      const timer = setTimeout(() => resolve(fallback), ms);
      timer.unref?.();
    }),
  ]);
}

/**
 * GET /api/health
 */
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: 'person-trace',
    version: APP_BUILD_VERSION,
    environment: globalCacheManager.getEnvironment(),
  });
});

/**
 * Two-tier cache inspection & portability routes
 */
app.get('/api/cache/status', (_req: Request, res: Response) => {
  res.json(globalCacheManager.getStatus());
});

app.get('/api/cache/export', requireAdmin, (_req: Request, res: Response) => {
  const bundle = globalCacheManager.exportBundle();
  const datePart = bundle.exportedAt.slice(0, 10);
  const safeVersion = APP_BUILD_VERSION.replace(/[^a-zA-Z0-9._-]/g, '');
  const filename = `persontrace-cache-v${safeVersion}-${datePart}.json`;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(JSON.stringify(bundle, null, 2));
});

app.post('/api/cache/import', requireAdmin, (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawMode = String(body.mode || req.query.mode || 'merge')
      .trim()
      .toLowerCase();
    const mode: CacheImportMode = rawMode === 'replace' ? 'replace' : 'merge';
    const bundlePayload =
      body.bundle && typeof body.bundle === 'object' ? body.bundle : body;
    const outcome = globalCacheManager.importBundle(bundlePayload, mode);
    res.json(outcome);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Failed to import Person Trace cache bundle.';
    res.status(400).json({ ok: false, error: message });
  }
});

app.delete('/api/cache/legacy', requireAdmin, (_req: Request, res: Response) => {
  res.json(globalCacheManager.purgeLegacyEntries());
});

/**
 * Runtime provider status & SearXNG config routes
 */
app.get('/api/config/status', (req: Request, res: Response) => {
  const hasServerSerpApiKey = Boolean(
    process.env.SERPAPI_KEY &&
      process.env.SERPAPI_KEY.trim() !== '' &&
      process.env.SERPAPI_KEY !== 'MY_SERPAPI_KEY'
  );
  const hasServerSerperKey = Boolean(
    process.env.SERPER_API_KEY && process.env.SERPER_API_KEY.trim() !== ''
  );
  const hasServerSearxngUrl = Boolean(
    normalizeSearxngBaseUrl(process.env.SEARXNG_URL, { allowPrivate: true })
  );
  const hasGeminiKey = hasConfiguredGeminiKey();
  const prefs = getRuntimeSerpPreferences();
  const searxngPrefs = getRuntimeSearxngPreferences();
  res.json({
    hasServerSerpApiKey,
    hasServerSerperKey,
    hasServerSearxngUrl,
    searxngConfigured: Boolean(resolveActiveSearxngUrl(req)),
    searxngUrl: resolveActiveSearxngUrl(req),
    descriptionProvider: searxngPrefs.descriptionProvider,
    hasGeminiKey,
    safeSearchOff: prefs.safeSearchOff,
    enableYandex: prefs.enableYandex,
    publicBaseUrl: resolvePublicBaseUrl(req),
  });
});

app.get('/api/config/searxng', (req: Request, res: Response) => {
  const activeSearxngUrl = resolveActiveSearxngUrl(req);
  const hasServerSearxngUrl = Boolean(
    normalizeSearxngBaseUrl(process.env.SEARXNG_URL, { allowPrivate: true })
  );
  const searxngPrefs = getRuntimeSearxngPreferences();
  res.json({
    searxngConfigured: Boolean(activeSearxngUrl),
    hasServerSearxngUrl,
    searxngUrl: activeSearxngUrl,
    descriptionProvider: searxngPrefs.descriptionProvider,
  });
});

app.post('/api/config/searxng', requireAdmin, (req: Request, res: Response) => {
  const {
    clientSearxngUrl,
    searxngUrl,
    descriptionProvider,
    searchProvider,
  }: {
    clientSearxngUrl?: string;
    searxngUrl?: string;
    descriptionProvider?: string;
    searchProvider?: string;
  } = req.body || {};

  // Validate-and-echo only: a client-supplied instance is per-request state
  // (the UI sends it with each search), never shared server runtime state
  // that one visitor could use to repoint everyone else's queries.
  const requestedUrl =
    typeof clientSearxngUrl === 'string'
      ? clientSearxngUrl
      : typeof searxngUrl === 'string'
        ? searxngUrl
        : '';
  const validatedUrl = requestedUrl.trim()
    ? normalizeSearxngBaseUrl(requestedUrl)
    : '';
  if (requestedUrl.trim() && !validatedUrl) {
    res.status(400).json({
      ok: false,
      error:
        'Invalid SearXNG URL: must be a public http(s) instance (private/loopback targets are blocked unless SEARXNG_ALLOW_PRIVATE=true).',
    });
    return;
  }
  const requestedProvider = (descriptionProvider || searchProvider || '')
    .trim()
    .toLowerCase();
  const validatedProvider = ['auto', 'searxng', 'serper', 'serpapi'].includes(
    requestedProvider
  )
    ? requestedProvider
    : getRuntimeSearxngPreferences().descriptionProvider;
  const activeSearxngUrl = resolveActiveSearxngUrl(req, validatedUrl || undefined);
  res.json({
    ok: true,
    searxngConfigured: Boolean(activeSearxngUrl),
    hasServerSearxngUrl: Boolean(
      normalizeSearxngBaseUrl(process.env.SEARXNG_URL, { allowPrivate: true })
    ),
    searxngUrl: activeSearxngUrl,
    descriptionProvider: validatedProvider,
    persisted: false,
  });
});

app.post('/api/searxng/test', async (req: Request, res: Response) => {
  const rawUrl =
    req.body?.searxngUrl || req.body?.clientSearxngUrl || resolveActiveSearxngUrl(req);
  const result = await testSearxngConnection({
    searxngUrl: typeof rawUrl === 'string' ? rawUrl : '',
  });
  res.json(result);
});

app.post('/api/health/providers', async (req: Request, res: Response) => {
  const started = Date.now();
  const activeSearxngUrl = resolveActiveSearxngUrl(
    req,
    typeof req.body?.clientSearxngUrl === 'string' ? req.body.clientSearxngUrl : undefined
  );
  const activeSerpKey = resolveActiveSerpApiKey(req);
  const activeSerperKey = resolveActiveSerperApiKey(req);
  const hasGemini = hasConfiguredGeminiKey();
  const probeLlm = Boolean(req.body?.probeLlm);

  type ProviderCheck = {
    id: string;
    label: string;
    status: 'ok' | 'unconfigured' | 'error';
    latencyMs: number;
    detail: string;
  };

  const timedFetchCheck = async (
    id: string,
    label: string,
    url: string,
    timeoutMs = 5000
  ): Promise<ProviderCheck> => {
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'PersonTrace-HealthCheck/1.0' },
        signal: controller.signal,
      });
      const latencyMs = Date.now() - t0;
      if (resp.ok) {
        return { id, label, status: 'ok', latencyMs, detail: `HTTP ${resp.status} reachable` };
      }
      return { id, label, status: 'error', latencyMs, detail: `HTTP ${resp.status}` };
    } catch (err) {
      const msg = err instanceof Error && err.name === 'AbortError' ? 'Timed out' : 'Unreachable';
      return { id, label, status: 'error', latencyMs: Date.now() - t0, detail: msg };
    } finally {
      clearTimeout(timer);
    }
  };

  const searxTask: Promise<ProviderCheck> = activeSearxngUrl
    ? (async () => {
        const t0 = Date.now();
        const r = await testSearxngConnection({ searxngUrl: activeSearxngUrl }).catch(() => ({
          ok: false,
          latencyMs: Date.now() - t0,
          resultCount: 0,
          error: 'SearXNG check failed',
        }));
        return {
          id: 'searxng',
          label: 'SearXNG',
          status: r.ok ? 'ok' : 'error',
          latencyMs: r.latencyMs ?? Date.now() - t0,
          detail: r.ok ? `${r.resultCount ?? 0} sample hits` : r.error || 'Unreachable',
        };
      })()
    : Promise.resolve({
        id: 'searxng',
        label: 'SearXNG',
        status: 'unconfigured',
        latencyMs: 0,
        detail: 'Not configured',
      });

  const rdapTask = timedFetchCheck('rdap', 'RDAP Registry', 'https://rdap.iana.org/domain/example.com', 6000);
  const waybackTask = timedFetchCheck(
    'wayback',
    'Wayback Archive',
    'https://archive.org/wayback/available?url=example.com',
    6500
  );

  const serpTask: Promise<ProviderCheck> = activeSerpKey
    ? timedFetchCheck(
        'serpapi',
        'SerpApi',
        `https://serpapi.com/account.json?api_key=${encodeURIComponent(activeSerpKey)}`,
        5000
      ).then((r) => ({
        ...r,
        detail: r.status === 'ok' ? 'Key valid & reachable' : r.detail,
      }))
    : Promise.resolve({
        id: 'serpapi',
        label: 'SerpApi',
        status: 'unconfigured',
        latencyMs: 0,
        detail: 'No server key configured',
      });

  const serperTask: Promise<ProviderCheck> = Promise.resolve(
    activeSerperKey
      ? { id: 'serper', label: 'Serper.dev', status: 'ok', latencyMs: 0, detail: 'Server key configured' }
      : { id: 'serper', label: 'Serper.dev', status: 'unconfigured', latencyMs: 0, detail: 'No server key configured' }
  );

  const geminiTask: Promise<ProviderCheck> = !hasGemini
    ? Promise.resolve({
        id: 'gemini',
        label: 'Gemini API',
        status: 'unconfigured',
        latencyMs: 0,
        detail: 'GEMINI_API_KEY missing',
      })
    : !probeLlm
      ? Promise.resolve({
          id: 'gemini',
          label: 'Gemini API',
          status: 'ok',
          latencyMs: 0,
          detail: 'Key configured (click Probe to ping)',
        })
      : (async () => {
          const t0 = Date.now();
          try {
            const client = getGeminiClient();
            await Promise.race([
              client.models.generateContent({
                model: 'gemini-3.5-flash-lite',
                contents: [{ role: 'user', parts: [{ text: 'Reply OK' }] }],
                config: { maxOutputTokens: 4, temperature: 0 },
              }),
              new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6500)),
            ]);
            return {
              id: 'gemini',
              label: 'Gemini API',
              status: 'ok',
              latencyMs: Date.now() - t0,
              detail: 'gemini-3.5-flash-lite responding',
            };
          } catch (err) {
            return {
              id: 'gemini',
              label: 'Gemini API',
              status: 'error',
              latencyMs: Date.now() - t0,
              detail: sanitizeServerErrorMessage(err instanceof Error ? err.message : 'Ping failed'),
            };
          }
        })();

  const checks = await Promise.all([searxTask, serpTask, serperTask, rdapTask, waybackTask, geminiTask]);
  res.json({
    checkedAt: new Date().toISOString(),
    totalElapsedMs: Date.now() - started,
    checks,
  });
});

// Registers /api/config/serpapi (POST is admin-gated, validate-and-echo),
// /api/upload-temp-image, /api/image-proxy
registerTempImageAndSerpConfigRoutes(app, requireAdmin);

// Server-side passcode authentication & session routes
registerAdminAuthRoutes(app, adminAuthService);

// Live codebase telemetry & dossier routes
registerCodebaseRoutes(app, { rootDir: __dirname, authService: adminAuthService });

/**
 * POST /api/quick-search — Fast SearXNG / free-provider search
 */
app.post('/api/quick-search', async (req: Request, res: Response) => {
  const {
    query,
    tab,
    pageno,
    safeSearchOff,
    searxngUrl,
    nextCursor,
    category,
    customBlockedDomains,
  } = req.body || {};
  if (typeof query !== 'string' || !query.trim()) {
    res.status(400).json({ error: 'Missing query' });
    return;
  }
  try {
    const outcome = await runQuickSearch({
      query: query.trim(),
      tab: tab || 'all',
      pageno: typeof pageno === 'number' ? pageno : 1,
      safeSearchOff: Boolean(safeSearchOff),
      searxngUrl: typeof searxngUrl === 'string' ? searxngUrl : undefined,
      nextCursor: typeof nextCursor === 'string' ? nextCursor : undefined,
      category: typeof category === 'string' ? category : undefined,
      customBlockedDomains,
    });
    res.json(outcome);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Quick search failed';
    res.status(500).json({ error: message });
  }
});

/**
 * GET /api/reader-view?url=... — SSRF-guarded readable article extractor
 */
app.get('/api/reader-view', async (req: Request, res: Response) => {
  const rawUrl = req.query.url;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    res.status(400).json({ error: 'Missing ?url query parameter' });
    return;
  }
  try {
    const article = await fetchReaderView(rawUrl.trim());
    res.json(article);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to load reader view';
    const status = /invalid url|only http|blocked/i.test(message) ? 400 : 502;
    res.status(status).json({ error: message });
  }
});

/**
 * POST /api/search/lens-frame — Single-image reverse visual lookup (Google Lens / Serper / SerpApi)
 */
app.post('/api/search/lens-frame', async (req: Request, res: Response) => {
  try {
    const {
      dataUrl,
      dHash64,
      clientSerpApiKey,
      clientSerperApiKey,
      searchProvider,
      safeSearchOff: bodySafeSearchOff,
      enableYandex: bodyEnableYandex,
      imgbbApiKey: bodyImgbbApiKey,
      forceRefresh = false,
    } = req.body || {};

    if (!dataUrl || typeof dataUrl !== 'string') {
      res.status(400).json({ error: 'Missing image dataUrl.' });
      return;
    }

    const result = await querySerpApiVisualEnginesForSingleFrame({
      frame: {
        id: 'profile_photo',
        timestamp: 0,
        formattedTime: 'Profile Photo',
        dataUrl,
        dHash64: typeof dHash64 === 'string' && dHash64.length === 16 ? dHash64 : undefined,
      },
      apiKey: resolveActiveSerpApiKey(req, clientSerpApiKey),
      serperApiKey: resolveActiveSerperApiKey(req, clientSerperApiKey),
      providerMode: resolveSearchProviderMode(req, searchProvider as SearchProviderMode | undefined),
      safeSearchOff: resolveSafeSearchOff(req, bodySafeSearchOff),
      publicBaseUrl: resolvePublicBaseUrl(req),
      enableYandex: resolveEnableYandex(req, bodyEnableYandex),
      imgbbApiKey: resolveActiveImgbbApiKey(req, bodyImgbbApiKey),
      forceRefresh: Boolean(forceRefresh),
    });

    res.json(result);
  } catch (err: unknown) {
    res.status(200).json({
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
      allMatches: [],
    });
  }
});

/**
 * POST /api/search/image-origin — Deep image origin & reverse-image pipeline
 */
app.post('/api/search/image-origin', async (req: Request, res: Response) => {
  try {
    const {
      dataUrl,
      filename,
      width,
      height,
      clientSerpApiKey,
      clientSerperApiKey,
      clientSearxngUrl,
      searxngUrl,
      searchProvider,
      safeSearchOff: bodySafeSearchOff,
      enableYandex: bodyEnableYandex,
      imgbbApiKey: bodyImgbbApiKey,
      enableGemini = true,
      enableLens = true,
      forceRefresh = false,
    } = req.body || {};

    if (!dataUrl || typeof dataUrl !== 'string') {
      res.status(400).json({ error: 'Missing image dataUrl for image origin scan.' });
      return;
    }

    const aiClient = hasConfiguredGeminiKey() ? getGeminiClient() : null;
    const outcome = await executeDeepImageOriginPipeline({
      dataUrl,
      filename:
        typeof filename === 'string' && filename.trim()
          ? filename.trim()
          : 'profile_photo.jpg',
      width: typeof width === 'number' ? width : undefined,
      height: typeof height === 'number' ? height : undefined,
      safeSearchOff: resolveSafeSearchOff(req, bodySafeSearchOff),
      serpApiKey: resolveActiveSerpApiKey(req, clientSerpApiKey),
      serperApiKey: resolveActiveSerperApiKey(req, clientSerperApiKey),
      providerMode: resolveSearchProviderMode(req, searchProvider as SearchProviderMode | undefined),
      searxngUrl: resolveActiveSearxngUrl(req, clientSearxngUrl || searxngUrl),
      enableYandex: resolveEnableYandex(req, bodyEnableYandex),
      imgbbApiKey: resolveActiveImgbbApiKey(req, bodyImgbbApiKey),
      publicBaseUrl: resolvePublicBaseUrl(req),
      enableGemini: enableGemini !== false,
      enableLens: enableLens !== false,
      forceRefresh: Boolean(forceRefresh),
      aiClient,
    });

    if (outcome.rateLimited && outcome.matches.length === 0) {
      res.status(200).json({
        code: 'GEMINI_QUOTA_EXCEEDED',
        error: PERSONTRACE_RATE_LIMIT_MESSAGE,
        ...outcome,
      });
      return;
    }

    res.json(outcome);
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : '';
    const isQuota = /429|RESOURCE_EXHAUSTED|quota/i.test(rawMsg);
    if (isQuota) {
      res.status(200).json({
        code: 'GEMINI_QUOTA_EXCEEDED',
        error: PERSONTRACE_RATE_LIMIT_MESSAGE,
      });
      return;
    }
    res.status(200).json({
      error: sanitizeServerErrorMessage(rawMsg),
    });
  }
});

/**
 * POST /api/search/describe — Multi-engine public search + optional Gemini grounding
 */
app.post('/api/search/describe', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (!description) {
      res.status(400).json({ error: 'Missing description query.' });
      return;
    }

    const aiClient = hasConfiguredGeminiKey() ? getGeminiClient() : null;
    const outcome = await executeMultiEngineDescriptionSerpSearch({
      description,
      subjectCategory:
        typeof body.subjectCategory === 'string' ? body.subjectCategory : 'any',
      eraOrYearHint:
        typeof body.eraOrYearHint === 'string' ? body.eraOrYearHint : undefined,
      quoteOrDialogueHint:
        typeof body.quoteOrDialogueHint === 'string' ? body.quoteOrDialogueHint : undefined,
      visualDetailsHint:
        typeof body.visualDetailsHint === 'string' ? body.visualDetailsHint : undefined,
      safeSearchOff: resolveSafeSearchOff(req, body.safeSearchOff as boolean | undefined),
      serpApiKey: resolveActiveSerpApiKey(req, body.clientSerpApiKey as string | undefined),
      serperApiKey: resolveActiveSerperApiKey(
        req,
        body.clientSerperApiKey as string | undefined
      ),
      searxngUrl: resolveActiveSearxngUrl(
        req,
        (body.clientSearxngUrl as string | undefined) || (body.searxngUrl as string | undefined)
      ),
      providerMode: resolveSearchProviderMode(
        req,
        body.searchProvider as SearchProviderMode | undefined
      ),
      aiClient,
    });

    res.json(outcome);
  } catch (err: unknown) {
    const description =
      typeof req.body?.description === 'string' ? req.body.description : 'Public Footprint';
    const fallback = buildDeterministicDescriptionSearchResult({ description });
    res.status(200).json({
      ...fallback,
      results: [],
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
    });
  }
});

/**
 * POST /api/search/person-trace — Unified OSINT & public-footprint trace endpoint.
 * Combines:
 * - Multi-engine web search (SearXNG / SerpApi / Serper / DuckDuckGo / Reddit)
 * - Optional profile photo 64-bit dHash check + persistent two-tier cache lookup + image origin pipeline
 * - Optional gemini-3.5-flash-lite with Google Search grounding synthesis
 */
const ALLOWED_AVATAR_PROXY_HOSTS = new Set([
  'upload.wikimedia.org',
  'thumb.wikimedia.org',
  'avatars.githubusercontent.com',
  'www.gravatar.com',
  'gravatar.com',
  'secure.gravatar.com',
  'styles.redditmedia.com',
  'b.thumbs.redditmedia.com',
  'a.thumbs.redditmedia.com',
  'media2.dev.to',
  'media.dev.to',
  'gitlab.com',
  'pbs.twimg.com',
]);

app.get('/api/avatar-proxy', async (req: Request, res: Response) => {
  const rawUrl = typeof req.query?.url === 'string' ? req.query.url : '';
  const safeUrl = sanitizeHttpAvatarUrl(rawUrl);
  if (!safeUrl) {
    res.status(400).json({ error: 'Invalid avatar URL.' });
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(safeUrl);
  } catch {
    res.status(400).json({ error: 'Invalid avatar URL.' });
    return;
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || !ALLOWED_AVATAR_PROXY_HOSTS.has(host)) {
    res.status(403).json({ error: 'Avatar host not permitted for proxy.' });
    return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const upstream = await fetch(safeUrl, {
      headers: {
        'User-Agent': 'PersonTrace/1.2 (OSINT Research Tool; https://github.com/susayoh/person-trace)',
        Accept: 'image/jpeg,image/png,image/webp,image/*;q=0.8',
      },
      signal: controller.signal,
    });
    if (!upstream.ok) {
      res.status(502).json({ error: 'Unable to fetch remote portrait.' });
      return;
    }
    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) {
      res.status(415).json({ error: 'Upstream resource is not an image.' });
      return;
    }
    const contentLength = Number(upstream.headers.get('content-length') || 0);
    if (contentLength > 2 * 1024 * 1024) {
      res.status(413).json({ error: 'Avatar image exceeds size limit.' });
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.byteLength > 2 * 1024 * 1024) {
      res.status(413).json({ error: 'Avatar image exceeds size limit.' });
      return;
    }
    res.setHeader('Content-Type', contentType.split(';')[0]);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(buf);
  } catch {
    res.status(502).json({ error: 'Timed out fetching portrait.' });
  } finally {
    clearTimeout(timer);
  }
});

type PersonTraceRequestBody = {
  seed?: Partial<PersonSeedInput>;
  mode?: HybridSearchMode;
  localCacheHit?: boolean;
  localHammingDistance?: number | null;
  forceRefresh?: boolean;
  safeSearchOff?: boolean;
  clientSerpApiKey?: string;
  clientSerperApiKey?: string;
  clientSearxngUrl?: string;
  searchProvider?: SearchProviderMode;
};

function isMisleadingConfigNotice(txt?: string | null): boolean {
  if (!txt) return true;
  return /Configure SEARXNG_URL|Seed query prepared for/i.test(txt);
}

async function executePersonTracePipeline(
  req: Request,
  body: PersonTraceRequestBody,
  onStage?: (event: TraceProgressEvent) => void,
  onPartial?: (partial: PersonTraceResultBundle) => void,
  abortSignal?: AbortSignal
): Promise<{ status: number; error?: string; aborted?: boolean; bundle?: PersonTraceResultBundle }> {
  const startedAtMs = Date.now();
  const emit = (stage: TraceProgressEvent['stage'], status: TraceProgressEvent['status'], detail?: string) => {
    if (abortSignal?.aborted) return;
    onStage?.({ stage, status, detail, elapsedMs: Date.now() - startedAtMs });
  };

  const seed: PersonSeedInput = {
    fullName: String(body.seed?.fullName || '').trim(),
    alias: String(body.seed?.alias || '').trim(),
    email: String(body.seed?.email || '').trim(),
    domain: String(body.seed?.domain || '').trim(),
    profilePhotoDataUrl:
      typeof body.seed?.profilePhotoDataUrl === 'string' &&
      body.seed.profilePhotoDataUrl.startsWith('data:image/')
        ? body.seed.profilePhotoDataUrl
        : null,
    profilePhotoFilename:
      typeof body.seed?.profilePhotoFilename === 'string'
        ? body.seed.profilePhotoFilename
        : undefined,
    profilePhotoWidth:
      typeof body.seed?.profilePhotoWidth === 'number'
        ? body.seed.profilePhotoWidth
        : undefined,
    profilePhotoHeight:
      typeof body.seed?.profilePhotoHeight === 'number'
        ? body.seed.profilePhotoHeight
        : undefined,
    profilePhotoSizeBytes:
      typeof body.seed?.profilePhotoSizeBytes === 'number'
        ? body.seed.profilePhotoSizeBytes
        : undefined,
    profilePhotoDHash:
      typeof body.seed?.profilePhotoDHash === 'string' &&
      /^[0-9a-f]{16}$/i.test(body.seed.profilePhotoDHash.trim())
        ? body.seed.profilePhotoDHash.trim().toLowerCase()
        : undefined,
  };

  const hasPhoto = Boolean(seed.profilePhotoDataUrl);
  if (!seed.fullName && !seed.alias && !seed.email && !seed.domain && !hasPhoto) {
    return {
      status: 400,
      error: 'Provide at least one seed identifier (Full Name, Alias, Email, Domain, or Profile Photo).',
    };
  }

  const mode: HybridSearchMode =
    body.mode === 'fast' || body.mode === 'deep' ? body.mode : 'auto';
  const queriesExecuted = buildSeedQueries(seed);
  const primaryQuery =
    queriesExecuted[0] ||
    [seed.fullName, seed.alias, seed.email, seed.domain].filter(Boolean).join(' ') ||
    'public profile lookup';

  const activeSerpKey = resolveActiveSerpApiKey(req, body.clientSerpApiKey);
  const activeSerperKey = resolveActiveSerperApiKey(req, body.clientSerperApiKey);
  const activeSearxngUrl = resolveActiveSearxngUrl(req, body.clientSearxngUrl);
  const providerMode = resolveSearchProviderMode(req, body.searchProvider);
  const safeSearchOff = resolveSafeSearchOff(req, body.safeSearchOff);
  const forceRefresh = Boolean(body.forceRefresh);
  const aiClient = hasConfiguredGeminiKey() ? getGeminiClient() : null;

  emit('search', 'active', 'Querying SearXNG, SerpApi / Serper & web indexes…');
  // 1. Server-side dHash & two-tier cache check when a profile photo is supplied
  const dHashHex = hasPhoto
    ? seed.profilePhotoDHash || computeDeterministicDHash64(seed.profilePhotoDataUrl!)
      : null;

    const cacheStatusBefore = globalCacheManager.getStatus();
    let serverCacheHit = false;
    let serverHammingDistance: number | null = null;
    if (dHashHex && !forceRefresh) {
      const lookup = globalCacheManager.lookup({
        engine: 'serpapi_lens',
        dHash: dHashHex,
      });
      if (lookup.hit) {
        serverCacheHit = true;
        serverHammingDistance = lookup.metadata.hammingDistance ?? 0;
      }
    }

    const hits: PersonTraceSearchHit[] = [];
    const seenUrls = new Set<string>();
    const enginesUsed = new Set<string>();
    const groundedLinks: GroundedSourceLink[] = [];
    let visualMatches: AggregatedLensMatch[] = [];

    const pushHit = (hit: Omit<PersonTraceSearchHit, 'id' | 'domain' | 'platform'> & { domain?: string; platform?: string }) => {
      if (!hit.url || !/^https?:\/\//i.test(hit.url)) return;
      const norm = normalizeMatchUrl(hit.url);
      if (seenUrls.has(norm)) return;
      seenUrls.add(norm);
      const domain = hit.domain || extractDomain(hit.url);
      hits.push({
        id: `hit_${hits.length + 1}`,
        title: hit.title || domain,
        url: hit.url,
        domain,
        platform: hit.platform || classifyPlatform(hit.url, hit.title),
        engine: hit.engine,
        snippet: hit.snippet || '',
        publishedDate: hit.publishedDate,
        thumbnail: hit.thumbnail,
        similarityScore: hit.similarityScore,
        isGrounded: hit.isGrounded,
      });
    };

    // Streaming partials: each provider ingests + emits as it lands, so the
    // UI fills progressively instead of waiting for the slowest source.
    const traceId = `pt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const createdAtIso = new Date().toISOString();
    let partialUsernameHits: UsernamePivotHit[] = [];
    let partialEmail: Awaited<ReturnType<typeof pivotEmail>> | undefined;
    let partialDomain: Awaited<ReturnType<typeof pivotDomain>> | undefined;
    let identityGraph: IdentityGraph | undefined;
    let photoAppearance: PhotoAppearanceAnalysis | undefined;
    let wikidataTimeline: WikidataTimelineResult | null = null;
    let waybackEvents: Array<Omit<TimelineEvent, 'id'>> = [];
    let extendedEvents: Array<Omit<TimelineEvent, 'id'>> = [];
    const extraTimelineEvents = () => [
      ...(wikidataTimeline?.events || []),
      ...waybackEvents,
      ...extendedEvents,
    ];
    const organizationsNow = (): OrganizationEntity[] => wikidataTimeline?.organizations || [];
    let partialCount = 0;
    const emitPartial = () => {
      if (!onPartial || abortSignal?.aborted) return;
      if (hits.length === 0 && partialUsernameHits.length === 0) return;
      partialCount++;
      const timeline = extractTimelineEvents(
        { usernames: partialUsernameHits, email: partialEmail, domain: partialDomain },
        { querySeed: primaryQuery, candidates: [], unassignedSources: [] },
        { datedSources: hits, extraEvents: extraTimelineEvents() }
      );
      onPartial({
        id: traceId,
        createdAt: createdAtIso,
        mode,
        seed: { ...seed, profilePhotoDHash: dHashHex || undefined },
        queriesExecuted,
        summary: `Streaming results… ${hits.length} source(s) so far.`,
        likelyIdentity: seed.fullName || seed.alias || seed.email || seed.domain || 'Uploaded Profile Subject',
        confidenceLevel: 'Exploratory',
        suggestedQueries: queriesExecuted.slice(0, 5),
        hits: [...hits],
        visualMatches: [...visualMatches],
        photoAppearance,
        groundedLinks: groundedLinks.slice(0, 20),
        pivots: {
          usernames: [...partialUsernameHits],
          email: partialEmail,
          domain: partialDomain,
          timelineEvents: timeline,
          identityGraph,
          organizations: organizationsNow(),
        },
        dHashStatus: {
          hasPhoto, dHashHex,
          localCacheHit: Boolean(body.localCacheHit),
          localHammingDistance: typeof body.localHammingDistance === 'number' ? body.localHammingDistance : null,
          serverCacheHit, serverHammingDistance,
          serverCacheEntriesTotal: cacheStatusBefore.totalEntries,
        },
        enginesUsed: Array.from(enginesUsed),
        elapsedMs: Date.now() - startedAtMs,
      });
    };
    const tracked = <T,>(task: Promise<T>, ingest: (value: T) => void): Promise<T> =>
      task.then((value) => { try { ingest(value); } catch { /* partial ingest is best-effort */ } emitPartial(); return value; });

    // 2. Run multi-engine web search + optional quick-search in parallel
    const textSearchTask =
      queriesExecuted.length > 0
        ? executeMultiEngineDescriptionSerpSearch({
            description: primaryQuery,
            subjectCategory: 'person_character',
            eraOrYearHint: seed.domain || undefined,
            visualDetailsHint: seed.alias ? `alias ${seed.alias}` : undefined,
            safeSearchOff,
            serpApiKey: activeSerpKey,
            serperApiKey: activeSerperKey,
            searxngUrl: activeSearxngUrl,
            providerMode,
            aiClient: mode === 'fast' ? null : aiClient,
          }).catch(() => null)
        : Promise.resolve(null);

    // Expanded queries run in parallel against SearXNG (cheap, no quota);
    // paid providers (SerpApi/Serper) stay on the primary query only.
    const quickQueryBudget = mode === 'deep' ? 4 : mode === 'fast' ? 1 : 2;
    const quickSearchTask =
      queriesExecuted.length > 0
        ? Promise.all(
            queriesExecuted.slice(0, quickQueryBudget).map((q) =>
              withDeadline(
                runQuickSearch({
                  query: q,
                  tab: 'all',
                  pageno: 1,
                  safeSearchOff,
                  searxngUrl: activeSearxngUrl,
                }),
                mode === 'deep' ? 12000 : 8000,
                null
              )
            )
          )
        : Promise.resolve([]);

    const imageTask =
      hasPhoto && seed.profilePhotoDataUrl
        ? executeDeepImageOriginPipeline({
            dataUrl: seed.profilePhotoDataUrl,
            filename: seed.profilePhotoFilename || 'profile_photo.jpg',
            width: seed.profilePhotoWidth,
            height: seed.profilePhotoHeight,
            safeSearchOff,
            serpApiKey: activeSerpKey,
            serperApiKey: activeSerperKey,
            providerMode,
            searxngUrl: activeSearxngUrl,
            enableYandex: resolveEnableYandex(req),
            imgbbApiKey: resolveActiveImgbbApiKey(req),
            publicBaseUrl: resolvePublicBaseUrl(req),
            enableGemini: mode !== 'fast' && Boolean(aiClient),
            enableLens: true,
            forceRefresh,
            aiClient,
          }).catch(() => null)
        : Promise.resolve(null);

    // Name-only seeds used to get NO username pivots at all. Derive the
    // most probable handle and sweep it; hits are marked derived and only
    // corroborated ones (profile names the person) become evidence.
    const derivedHandles = !seed.alias && seed.fullName ? deriveHandlesFromName(seed.fullName) : [];
    const sweepTier = mode === 'fast' ? ('core' as const) : ('all' as const);
    const sweepBudgetMs = mode === 'deep' ? 18000 : mode === 'fast' ? 8000 : 11000;
    const pivotDeadlineMs = sweepBudgetMs + 5000;
    // Quality pass: structured sources (Wikidata, name APIs, extended
    // APIs, web search) get first claim on egress. The 175-site sweep
    // starts after a short stagger so it cannot starve them — that
    // starvation was collapsing candidate/timeline/graph quality.
    const sweepStaggerMs = mode === 'fast' ? 0 : 1500;
    const delayedPivot = (fn: () => Promise<UsernamePivotHit[]>) =>
      new Promise<UsernamePivotHit[]>((resolve) =>
        setTimeout(() => fn().then(resolve, () => resolve([])), sweepStaggerMs)
      );
    const usernamePivotTask = seed.alias
      ? withDeadline(
          delayedPivot(() =>
            pivotUsername(seed.alias!, { seedName: seed.fullName || undefined, sweepTier, sweepBudgetMs })
          ),
          pivotDeadlineMs + sweepStaggerMs,
          []
        )
      : derivedHandles.length > 0
        ? withDeadline(
            delayedPivot(() =>
              pivotUsername(derivedHandles[0], {
                seedName: seed.fullName,
                derivedFromName: true,
                sweepTier,
                sweepBudgetMs,
              })
            ),
            pivotDeadlineMs + sweepStaggerMs,
            []
          )
        : Promise.resolve([]);
    const nameSourcesTask = seed.fullName
      ? withDeadline(lookupNameSources(seed.fullName), 8000, [])
      : Promise.resolve([]);
    // Extended keyless sources (academic, patents/SEC, creative, GDELT,
    // government). AUTO/DEEP only; per-source timeouts inside, overall
    // deadline here. Hits are importance-capped in the module.
    const extendedSourcesTask =
      seed.fullName && mode !== 'fast'
        ? withDeadline(
            lookupExtendedNameSources(seed.fullName!, { deep: mode === 'deep' }),
            mode === 'deep' ? 20000 : 16000,
            { hits: [], timelineEvents: [] }
          )
        : Promise.resolve({ hits: [], timelineEvents: [] });
    // ENS name resolution for the alias / derived handle ({handle}.eth).
    const ensHandle = seed.alias || derivedHandles[0];
    const ensTask =
      ensHandle && mode !== 'fast'
        ? withDeadline(lookupEnsName(ensHandle).catch(() => null), 5000, null)
        : Promise.resolve(null);
    // Structured life/career facts + organizations from Wikidata, matched
    // generically by name -> human entity. No match = no extra data.
    const wikidataTask = seed.fullName
      ? withDeadline(lookupWikidataTimeline(seed.fullName).catch(() => null), 15000, null)
      : Promise.resolve(null);
    // First Wayback captures for corroborated profiles + seed domain.
    const waybackTask = usernamePivotTask.then(async (sweepHits) => {
      const profileUrls = sweepHits
        .filter((h) => h.status === 'found' && (h.corroborated === true || (!h.derivedFromName && h.expansionDepth !== 2)))
        .map((h) => h.url);
      const domainUrl = domainPivotTarget && normalizeDomain(domainPivotTarget)
        ? `https://${normalizeDomain(domainPivotTarget)}`
        : undefined;
      const urls = Array.from(new Set([...(domainUrl ? [domainUrl] : []), ...profileUrls]));
      if (!urls.length) return [];
      const captures = await withDeadline(
        lookupWaybackFirstCaptures(urls, { maxUrls: 10 }).catch(() => []),
        6000,
        []
      );
      return captures.map((c) => {
        let host = c.url;
        try { host = new URL(c.url).hostname.replace(/^www\./, ''); } catch { /* keep */ }
        return {
          date: c.date,
          precision: 'day' as const,
          category: 'other' as const,
          label: `First Wayback capture: ${host}`,
          sourceUrl: c.snapshotUrl,
          confidence: 86,
          importance: 50,
          source: 'Wayback CDX',
        };
      });
    });
    const emailPivotTask = seed.email
      ? pivotEmail(seed.email).catch(() => undefined)
      : Promise.resolve(undefined);
    const domainPivotTarget =
      seed.domain || (seed.email ? isValidEmailAddress(seed.email)?.domain : undefined);
    const domainPivotTask =
      domainPivotTarget && normalizeDomain(domainPivotTarget)
        ? pivotDomain(domainPivotTarget).catch(() => undefined)
        : Promise.resolve(undefined);

    const hasAnyPivotSeed = Boolean(
      seed.alias || derivedHandles.length > 0 || seed.email ||
        (domainPivotTarget && normalizeDomain(domainPivotTarget))
    );
    if (hasAnyPivotSeed) {
      emit(
        'pivots',
        'active',
        derivedHandles.length > 0
          ? `Sweeping ${USERNAME_SITES.length}+ sites for derived handle @${derivedHandles[0]} + name APIs…`
          : `Sweeping ${USERNAME_SITES.length}+ sites for handle + RDAP, Wayback, CT logs & OpenPGP…`
      );
    }

    const commonCrawlTask = withDeadline(
      lookupCommonCrawl(seed).catch(() => []),
      8000,
      [] as Awaited<ReturnType<typeof lookupCommonCrawl>>
    );
    // Identity expansion starts as soon as the username sweep lands; it does
    // not wait for web search. Fast mode skips network expansion.
    const identityTask = usernamePivotTask.then(async (sweepHits) => {
      if (mode === 'fast') return undefined;
      emit('identity', 'active', 'Following profile links (depth 2) & verifying identity links…');
      const graph = await withDeadline(
        buildIdentityGraph(seed, sweepHits, {
          maxElapsedMs: mode === 'deep' ? 14000 : 5000,
        }).catch(() => undefined),
        mode === 'deep' ? 16000 : 7000,
        undefined
      );
      if (graph) {
        identityGraph = graph;
        enginesUsed.add('Identity Link Expansion');
        const depth2 = identityGraphToPivotHits(graph);
        partialUsernameHits = [...partialUsernameHits, ...depth2];
        for (const h of depth2) {
          pushHit({
            title: h.displayName || `${h.platform} @${h.handle}`,
            url: h.url,
            engine: 'Identity Expansion',
            snippet: h.corroborated
              ? `Verified identity link discovered from ${h.discoveredFrom || 'corroborated profile'}.`
              : `Linked from ${h.discoveredFrom || 'corroborated profile'} (unverified).`,
            thumbnail: h.avatarUrl,
          });
        }
        emit('identity', 'done', `${graph.nodes.length} identity nodes · ${graph.links.filter((l) => l.verified).length} verified link(s)`);
      } else {
        emit('identity', 'skipped', 'Identity expansion unavailable');
      }
      emitPartial();
      return graph;
    });

    const ingestPivotSources = () => {
      const sources = pivotBundleToDisambiguationSources({
        usernames: partialUsernameHits,
        email: partialEmail,
        domain: partialDomain,
      });
      for (const ps of sources) {
        pushHit({ title: ps.title, url: ps.url, domain: ps.domain, engine: 'Identifier Pivoter', snippet: ps.snippet });
      }
    };

    const [
      textOutcome,
      quickOutcomes,
      imageOutcome,
      usernamePivotHits,
      emailPivotResult,
      domainPivotResult,
      nameSourceHits,
    ] = await Promise.all([
      tracked(
        withDeadline(textSearchTask, mode === 'deep' ? 20000 : mode === 'fast' ? 7000 : 10000, null),
        (outcome) => {
          if (!outcome) return;
          if (activeSerpKey) enginesUsed.add('SerpApi');
          if (activeSerperKey) enginesUsed.add('Serper');
          if (activeSearxngUrl) enginesUsed.add('SearXNG');
          if (outcome.serpapiStatus?.providerUsed) enginesUsed.add(String(outcome.serpapiStatus.providerUsed));
          for (const r of (outcome.results || []).slice(0, 30)) {
            pushHit({ title: r.title, url: r.url, engine: r.provider || r.source || 'Multi-Engine SERP', snippet: r.snippet || '', publishedDate: r.publishedDate, thumbnail: r.thumbnail });
          }
          for (const gl of outcome.report?.groundedLinks || []) {
            if (gl?.uri) {
              groundedLinks.push(gl);
              pushHit({ title: gl.title || gl.domain, url: gl.uri, domain: gl.domain, engine: 'Gemini Grounding', snippet: 'Grounded web source returned during synthesis.', isGrounded: true });
            }
          }
        }
      ),
      tracked(quickSearchTask, (outcomes) => {
        for (const quickOutcome of outcomes) {
          if (!quickOutcome || !Array.isArray(quickOutcome.results)) continue;
          enginesUsed.add(activeSearxngUrl ? 'SearXNG' : 'Public Web');
          for (const r of quickOutcome.results.slice(0, 12)) {
            pushHit({ title: r.title, url: r.url, engine: r.engines?.[0] || 'SearXNG', snippet: r.snippet || '', publishedDate: r.publishedDate, thumbnail: r.thumbnail || undefined });
          }
        }
      }),
      tracked(withDeadline(imageTask, 18000, null), (outcome) => {
        if (!outcome) return;
        enginesUsed.add('Image dHash / Visual Lookup');
        visualMatches = Array.isArray(outcome.matches) ? outcome.matches : [];
        for (const m of visualMatches.slice(0, 12)) {
          pushHit({ title: m.title, url: m.url, domain: m.domain, platform: m.platform, engine: m.sourceEngine || 'Visual Match', snippet: m.snippet || `Visual match (${m.similarityScore ?? 85}% similarity).`, publishedDate: m.publishedDate, thumbnail: m.thumbnail, similarityScore: m.similarityScore });
        }
      }),
      tracked(usernamePivotTask, (sweepHits) => {
        partialUsernameHits = [...sweepHits, ...partialUsernameHits.filter((h) => h.expansionDepth === 2)];
        if (sweepHits.length > 0) enginesUsed.add('Identifier Pivoters (OSINT)');
        ingestPivotSources();
      }),
      tracked(withDeadline(emailPivotTask, 8000, undefined), (result) => {
        partialEmail = result;
        ingestPivotSources();
      }),
      tracked(withDeadline(domainPivotTask, 10000, undefined), (result) => {
        partialDomain = result;
        ingestPivotSources();
      }),
      tracked(nameSourcesTask, (nameHits) => {
        for (const ns of nameHits) {
          enginesUsed.add(ns.engine);
          pushHit({ title: ns.title, url: ns.url, domain: ns.domain, engine: ns.engine, snippet: ns.snippet, publishedDate: ns.publishedDate });
        }
      }),
      tracked(extendedSourcesTask, (extended) => {
        extendedEvents = extended.timelineEvents;
        for (const ns of extended.hits) {
          enginesUsed.add(ns.engine);
          pushHit({ title: ns.title, url: ns.url, domain: ns.domain, engine: ns.engine, snippet: ns.snippet, publishedDate: ns.publishedDate });
        }
      }),
      tracked(ensTask, (ensHit) => {
        if (!ensHit) return;
        const annotated = {
          ...ensHit,
          derivedFromName: !seed.alias || undefined,
          corroborated:
            !seed.alias && seed.fullName
              ? isCorroboratedForName(ensHit, seed.fullName)
              : undefined,
        };
        partialUsernameHits = [...partialUsernameHits, annotated];
        enginesUsed.add('ENS Resolution');
        pushHit({
          title: `${annotated.displayName || annotated.handle} — ENS`,
          url: annotated.url,
          domain: 'app.ens.domains',
          engine: 'ENS Resolution',
          snippet: annotated.bio || 'ENS name resolving to a public Ethereum address with profile records.',
          thumbnail: annotated.avatarUrl,
        });
      }),
      tracked(commonCrawlTask, (ccHits) => {
        for (const h of ccHits) {
          enginesUsed.add('Common Crawl');
          pushHit({ title: h.title, url: h.url, domain: h.domain, engine: h.engine, snippet: h.snippet, publishedDate: h.publishedDate });
        }
      }),
      identityTask,
      tracked(wikidataTask, (result) => {
        wikidataTimeline = result;
        if (result) enginesUsed.add('Wikidata Timeline');
      }),
      tracked(waybackTask, (events) => {
        waybackEvents = events;
        if (events.length) enginesUsed.add('Wayback CDX');
      }),
      // Photo appearance: visible-trait estimates from the seed photo,
      // parallel with everything else. No key -> explicit no_key status so
      // the panel can explain instead of silently vanishing. Fast mode
      // skips the extra Gemini call.
      tracked(
        hasPhoto && seed.profilePhotoDataUrl && mode !== 'fast'
          ? withDeadline(
              analyzePhotoAppearance(seed.profilePhotoDataUrl, { aiClient }).catch(
                () => undefined
              ),
              18000,
              undefined
            )
          : Promise.resolve(undefined),
        (analysis) => {
          if (!analysis) return;
          photoAppearance = analysis;
          if (analysis.status === 'ok') enginesUsed.add('Photo Appearance (Gemini)');
        }
      ),
    ]);

    emit('search', 'done', 'Multi-engine web search complete');
    emit(
      'pivots',
      hasAnyPivotSeed ? 'done' : 'skipped',
      hasAnyPivotSeed ? 'Identifier pivots completed' : 'No alias, email, or domain provided'
    );
    if (mode === 'fast') emit('identity', 'skipped', 'Skipped in fast mode');
    void partialCount;

    if (abortSignal?.aborted) {
      return { status: 499, aborted: true, error: 'Trace cancelled.' };
    }

    // 3. Merge confirmed identifier pivots immediately & resolve avatar before running Gemini
    const pivotSources = pivotBundleToDisambiguationSources({
      usernames: usernamePivotHits,
      email: emailPivotResult,
      domain: domainPivotResult,
    });
    if (usernamePivotHits.length > 0 || emailPivotResult || domainPivotResult) {
      enginesUsed.add('Identifier Pivoters (OSINT)');
    }
    const existingRawUrls = new Set(hits.map((h) => normalizeMatchUrl(h.url)));
    for (const ps of pivotSources) {
      if (!existingRawUrls.has(normalizeMatchUrl(ps.url))) {
        pushHit({
          title: ps.title,
          url: ps.url,
          domain: ps.domain,
          engine: 'Identifier Pivoter',
          snippet: ps.snippet,
        });
      }
    }
    const identitySources: DisambiguatedSource[] = (identityGraph?.nodes || [])
      .filter((n) => n.depth === 2 && n.corroborated)
      .map((n) => ({
        title: n.label,
        url: n.url,
        snippet: `Identity-linked profile discovered from ${n.discoveredFrom || 'corroborated profile'}.`,
        domain: extractDomain(n.url),
      }));
    const rawSourcesForDisambiguation: DisambiguatedSource[] = [
      ...pivotSources,
      ...identitySources.filter(
        (src) => !pivotSources.some((ps) => normalizeMatchUrl(ps.url) === normalizeMatchUrl(src.url))
      ),
      ...hits
        .filter((h) => !pivotSources.some((ps) => normalizeMatchUrl(ps.url) === normalizeMatchUrl(h.url)))
        .map((h) => ({
          title: h.title,
          url: h.url,
          snippet: h.snippet || '',
          domain: h.domain,
        })),
    ];

    emit('avatar', 'active', 'Resolving public portrait & description…');
    const resolvedAvatar = await resolveSubjectAvatar({
      seed,
      sources: rawSourcesForDisambiguation,
      usernamePivots: usernamePivotHits,
      emailPivot: emailPivotResult,
    });
    if (resolvedAvatar.source === 'wikipedia') {
      enginesUsed.add('Wikipedia Summary API');
      emit('avatar', 'done', 'Portrait loaded via Wikipedia');
    } else if (resolvedAvatar.avatarUrl) {
      emit('avatar', 'done', `Portrait loaded via ${resolvedAvatar.source || 'pivot'}`);
    } else {
      emit('avatar', 'done', 'No public portrait found (initials fallback)');
    }

    if (abortSignal?.aborted) {
      return { status: 499, aborted: true, error: 'Trace cancelled.' };
    }

    let likelyIdentity =
      seed.fullName || seed.alias || seed.email || seed.domain || 'Uploaded Profile Subject';
    let confidenceLevel: 'High' | 'Medium' | 'Exploratory' =
      hits.length >= 6 ? 'Medium' : 'Exploratory';
    const cleanFallbackSummary =
      hits.length > 0
        ? `Collected ${hits.length} public web records across ${Array.from(enginesUsed).join(', ') || 'configured providers'}. Top sources include ${hits
            .slice(0, 4)
            .map((h) => h.domain)
            .filter(Boolean)
            .join(', ')}.`
        : `No live matches returned for "${primaryQuery}". Try broadening your seed identifiers or checking provider settings.`;
    let summary = cleanFallbackSummary;
    const suggestedQueries = new Set<string>();
    if (seed.alias) suggestedQueries.add(`"${seed.alias}" github OR x OR reddit`);
    if (seed.domain) suggestedQueries.add(`site:${seed.domain.replace(/^https?:\/\//i, '')}`);
    if (seed.fullName && !seed.domain) suggestedQueries.add(`"${seed.fullName}" interview OR profile`);

    // Emit progressive partial dossier right away so hits, pivots, and portrait appear before Gemini finishes!
    const preliminaryTimeline = extractTimelineEvents(
      {
        usernames: usernamePivotHits,
        email: emailPivotResult,
        domain: domainPivotResult,
      },
      { querySeed: primaryQuery, candidates: [], unassignedSources: rawSourcesForDisambiguation },
      { datedSources: hits, extraEvents: extraTimelineEvents() }
    );
    if (onPartial) {
      onPartial({
        id: traceId,
        createdAt: createdAtIso,
        mode,
        seed: {
          ...seed,
          profilePhotoDHash: dHashHex || undefined,
        },
        queriesExecuted,
        summary: hits.length > 0
          ? `Preliminary hits ready (${hits.length} sources). Synthesizing overview & clustering candidate profiles…`
          : summary,
        likelyIdentity,
        subjectDescription: resolvedAvatar.subjectDescription,
        avatarUrl: resolvedAvatar.avatarUrl,
        confidenceLevel: 'Exploratory',
        suggestedQueries: Array.from(suggestedQueries).slice(0, 5),
        hits: [...hits],
        visualMatches: [...visualMatches],
        photoAppearance,
        groundedLinks: groundedLinks.slice(0, 20),
        pivots: {
          usernames: partialUsernameHits,
          email: emailPivotResult,
          domain: domainPivotResult,
          timelineEvents: preliminaryTimeline,
          identityGraph,
          organizations: organizationsNow(),
        },
        dHashStatus: {
          hasPhoto,
          dHashHex,
          localCacheHit: Boolean(body.localCacheHit),
          localHammingDistance:
            typeof body.localHammingDistance === 'number' ? body.localHammingDistance : null,
          serverCacheHit,
          serverHammingDistance,
          serverCacheEntriesTotal: cacheStatusBefore.totalEntries,
        },
        enginesUsed: Array.from(enginesUsed),
        elapsedMs: Date.now() - startedAtMs,
      });
    }

    const pivotAvatarUrls = usernamePivotHits
      .filter((u) => u.status === 'found' && u.avatarUrl && /^https?:\/\//i.test(u.avatarUrl))
      .map((u) => u.avatarUrl!);
    const avatarClusters: AvatarClusterInput[] =
      hasPhoto || visualMatches.length > 0 || pivotAvatarUrls.length > 0
        ? [
            {
              dHashHex,
              matchedUrls: visualMatches.map((m) => m.url).filter(Boolean),
              avatarUrls: Array.from(
                new Set([
                  ...visualMatches
                    .map((m) => m.thumbnail)
                    .filter((u): u is string => Boolean(u && /^https?:\/\//i.test(u))),
                  ...pivotAvatarUrls,
                ])
              ),
              similarityScore:
                visualMatches.length > 0
                  ? Math.max(...visualMatches.map((m) => m.similarityScore ?? 0))
                  : undefined,
            },
          ]
        : [];

    // 4. Run Gemini Grounded Synthesis AND Entity Disambiguation IN PARALLEL for lower latency
    emit('synthesis', 'active', 'Synthesizing grounded overview…');
    emit('disambiguate', 'active', 'Clustering candidate profiles & signals…');

    const synthesisTask = (async () => {
      if (aiClient && mode !== 'fast' && queriesExecuted.length > 0) {
        const prompt = [
          'You are Person Trace, an open-source public-footprint research assistant.',
          'Summarize only publicly available professional, creative, or web-indexed information matching these seed identifiers.',
          'Do not speculate on private data (home addresses, SSNs, private phones). Be factual and concise (3-4 sentences).',
          seed.fullName ? `Full Name: ${seed.fullName}` : '',
          seed.alias ? `Alias / Username: ${seed.alias}` : '',
          seed.email ? `Email: ${seed.email}` : '',
          seed.domain ? `Domain: ${seed.domain}` : '',
          `Observed hits (${hits.length}): ${hits
            .slice(0, 12)
            .map((h) => `${h.title} (${h.domain}) — ${(h.snippet || '').slice(0, 160)} [${h.url}]`)
            .join('\n')}`,
          `Corroborated profiles: ${partialUsernameHits.filter((u) => u.status === 'found' && (u.corroborated === true || (!u.derivedFromName && u.expansionDepth !== 2))).slice(0, 12).map((u) => `${u.platform} @${u.handle}${u.displayName ? ` (${u.displayName})` : ''}`).join(', ') || 'none'}`,
          `Organizations: ${organizationsNow().slice(0, 10).map((o) => `${o.relationLabel} ${o.name}`).join('; ') || 'none corroborated'}`,
          'Cite sources inline as [domain] for factual claims. Explicitly state what remains unknown or ambiguous. Do not treat uncorroborated handle matches as identity evidence.',
        ]
          .filter(Boolean)
          .join('\n');

        const synthesisModels = ['gemini-3.5-flash-lite', 'gemini-helium'];
        let synthesisSucceeded = false;
        for (const synthModel of synthesisModels) {
          if (abortSignal?.aborted) break;
          try {
            const resp = await aiClient.models.generateContent({
              model: synthModel,
              contents: [{ role: 'user', parts: [{ text: prompt }] }],
              config: {
                tools: [{ googleSearch: {} }],
              },
            });
            enginesUsed.add(`${synthModel} (Google Search Grounding)`);
            const txt = (resp.text || '').trim();
            if (txt && !isMisleadingConfigNotice(txt)) {
              summary = txt;
              confidenceLevel = hits.length >= 4 ? 'High' : 'Medium';
            }
            const candidates = (resp as { candidates?: Array<{ groundingMetadata?: { groundingChunks?: Array<{ web?: { uri?: string; title?: string } }> } }> }).candidates || [];
            for (const chunk of candidates[0]?.groundingMetadata?.groundingChunks || []) {
              const uri = chunk?.web?.uri;
              if (!uri || !/^https?:\/\//i.test(uri)) continue;
              const domain = extractDomain(uri);
              const title = chunk?.web?.title || domain;
              groundedLinks.push({ title, uri, domain });
              pushHit({
                title,
                url: uri,
                domain,
                engine: synthModel,
                snippet: 'Google Search grounding citation.',
                isGrounded: true,
              });
            }
            synthesisSucceeded = true;
            break;
          } catch {
            // Try next backup model
          }
        }
        if (
          !synthesisSucceeded &&
          textOutcome?.report?.executiveSummary &&
          !isMisleadingConfigNotice(textOutcome.report.executiveSummary)
        ) {
          summary = textOutcome.report.executiveSummary;
        }
      } else if (
        textOutcome?.report?.executiveSummary &&
        !isMisleadingConfigNotice(textOutcome.report.executiveSummary)
      ) {
        summary = textOutcome.report.executiveSummary;
        if (textOutcome.report.likelyTitle) {
          likelyIdentity = textOutcome.report.likelyTitle;
        }
      }
      emit('synthesis', 'done', `${hits.length} unique records synthesized`);
    })();

    const disambiguationTask = disambiguateResults(
      seed,
      rawSourcesForDisambiguation,
      avatarClusters,
      { aiClient }
    ).then((resDisamb) => {
      if (resDisamb.disambiguationMode === 'deterministic_fallback') {
        enginesUsed.add('Entity Disambiguation (Deterministic Fallback)');
        emit('disambiguate', 'done', `${resDisamb.candidates.length} candidate(s) via fallback`);
      } else if (aiClient && resDisamb.candidates.length > 0) {
        enginesUsed.add(
          `Entity Disambiguation (${resDisamb.disambiguationModel || 'gemini-3.5-flash-lite'})`
        );
        emit(
          'disambiguate',
          'done',
          `${resDisamb.candidates.length} candidate(s) via ${resDisamb.disambiguationModel || 'gemini-3.5-flash-lite'}`
        );
      } else {
        emit('disambiguate', 'done', `${resDisamb.candidates.length} candidate(s)`);
      }
      return resDisamb;
    });

    const [, disambiguation] = await Promise.all([
      withDeadline(synthesisTask, mode === 'deep' ? 20000 : 9000, undefined),
      disambiguationTask,
    ]);

    if (abortSignal?.aborted) {
      return { status: 499, aborted: true, error: 'Trace cancelled.' };
    }

    disambiguation.candidates = applyIdentityLinkSignals(disambiguation.candidates, identityGraph);

    // Attach corroborated profile sources to a lone candidate so the card
    // shows the evidence the synthesis counts (confidence unchanged: the
    // calibration caps still govern the number).
    if (disambiguation.candidates.length === 1) {
      const cand = disambiguation.candidates[0];
      const have = new Set(cand.sources.map((s) => normalizeMatchUrl(s.url)));
      for (const u of partialUsernameHits) {
        if (cand.sources.length >= 14) break;
        if (!(u.status === 'found' && (u.corroborated === true || (!u.derivedFromName && u.expansionDepth !== 2)))) continue;
        if (have.has(normalizeMatchUrl(u.url))) continue;
        have.add(normalizeMatchUrl(u.url));
        cand.sources.push({
          title: `${u.platform} @${u.handle}${u.displayName ? ` (${u.displayName})` : ''}`,
          url: u.url,
          snippet: u.bio || `${u.platform} profile naming ${u.displayName || 'the seed identity'} (handle @${u.handle}).`,
          domain: extractDomain(u.url),
        });
        if (!cand.usernames.includes(u.handle)) cand.usernames.push(u.handle);
      }
      cand.usernames = cand.usernames.slice(0, 8);
    }

    // Photo appearance cross-checks vs structured Wikidata facts: weak
    // signals only (+2/-3 max), applied only to the candidate matching the
    // Wikidata entity. Appearance never decides identity alone.
    const physicalFacts = (wikidataTimeline as WikidataTimelineResult | null)?.physicalFacts;
    if (photoAppearance && physicalFacts) {
      photoAppearance = {
        ...photoAppearance,
        crossChecks: crossCheckAppearance(photoAppearance, physicalFacts),
      };
      disambiguation.candidates = applyAppearanceCrossChecks(
        disambiguation.candidates,
        photoAppearance.crossChecks,
        physicalFacts.entityLabel
      );
    }

    // Attach resolved avatarUrl & subjectDescription onto matching candidate profiles
    const wikiSourceUrls = new Set(
      rawSourcesForDisambiguation
        .filter((s) => /wikipedia\.org\/wiki\//i.test(s.url))
        .map((s) => normalizeMatchUrl(s.url))
    );
    const totalCandidates = disambiguation.candidates.length;
    for (const candidate of disambiguation.candidates) {
      const candidateHasWiki = candidate.sources.some((s) =>
        wikiSourceUrls.has(normalizeMatchUrl(s.url))
      );
      const candidateExistingAvatar =
        sanitizeHttpAvatarUrl(candidate.avatarUrl) ||
        candidate.avatarUrls.map((u) => sanitizeHttpAvatarUrl(u)).find(Boolean);
      const shouldUseResolvedAvatar =
        Boolean(resolvedAvatar.avatarUrl) &&
        (totalCandidates === 1 ||
          (resolvedAvatar.source === 'wikipedia' && candidateHasWiki) ||
          (resolvedAvatar.avatarUrl ? candidate.avatarUrls.includes(resolvedAvatar.avatarUrl) : false));

      if (shouldUseResolvedAvatar && resolvedAvatar.avatarUrl) {
        candidate.avatarUrl = resolvedAvatar.avatarUrl;
        if (!candidate.avatarUrls.includes(resolvedAvatar.avatarUrl)) {
          candidate.avatarUrls = [resolvedAvatar.avatarUrl, ...candidate.avatarUrls].slice(0, 6);
        }
      } else if (candidateExistingAvatar) {
        candidate.avatarUrl = candidateExistingAvatar;
      }

      if (
        resolvedAvatar.subjectDescription &&
        (totalCandidates === 1 || candidateHasWiki)
      ) {
        candidate.subjectDescription = resolvedAvatar.subjectDescription;
      }
    }

    const timelineEvents = extractTimelineEvents(
      {
        usernames: partialUsernameHits,
        email: emailPivotResult,
        domain: domainPivotResult,
      },
      disambiguation,
      { datedSources: hits, extraEvents: extraTimelineEvents() }
    );
    const synthesisReport = buildEvidenceSynthesis({
      seedLabel: likelyIdentity,
      subjectDescription: resolvedAvatar.subjectDescription,
      candidates: disambiguation.candidates,
      usernames: partialUsernameHits,
      organizations: organizationsNow(),
      timelineEvents,
      hits,
      identityLinks: identityGraph
        ? {
            verified: identityGraph.links.filter((l) => l.verified).length,
            unverified: identityGraph.links.filter((l) => !l.verified).length,
          }
        : undefined,
      enginesUsed: Array.from(enginesUsed),
    });
    if (summary === cleanFallbackSummary) {
      summary = synthesisReportToText(synthesisReport);
    } else {
      synthesisReport.generatedBy = 'gemini+deterministic';
    }
    const pivots: PivotBundle = {
      usernames: partialUsernameHits.length > 0 ? partialUsernameHits : usernamePivotHits,
      email: emailPivotResult,
      domain: domainPivotResult,
      timelineEvents,
      identityGraph,
      organizations: organizationsNow(),
    };

    // 5. Persist lightweight text query summary in two-tier server cache
    if (primaryQuery) {
      globalCacheManager.set({
        engine: 'gemini_grounding',
        query: primaryQuery,
        data: {
          likelyIdentity,
          summary,
          hitCount: hits.length,
          candidateCount: disambiguation.candidates.length,
          pivotFoundCount: usernamePivotHits.filter((u) => u.status === 'found').length,
        },
        label: likelyIdentity.slice(0, 64),
      });
    }

    const bundle: PersonTraceResultBundle = {
      id: traceId,
      createdAt: createdAtIso,
      mode,
      seed: {
        ...seed,
        profilePhotoDHash: dHashHex || undefined,
      },
      queriesExecuted,
      summary,
      synthesisReport,
      likelyIdentity,
      subjectDescription: resolvedAvatar.subjectDescription,
      avatarUrl: resolvedAvatar.avatarUrl,
      confidenceLevel,
      suggestedQueries: Array.from(suggestedQueries).slice(0, 5),
      hits,
      visualMatches,
      groundedLinks: groundedLinks.slice(0, 20),
      disambiguation,
      pivots,
      photoAppearance,
      dHashStatus: {
        hasPhoto,
        dHashHex,
        localCacheHit: Boolean(body.localCacheHit),
        localHammingDistance:
          typeof body.localHammingDistance === 'number' ? body.localHammingDistance : null,
        serverCacheHit,
        serverHammingDistance,
        serverCacheEntriesTotal: cacheStatusBefore.totalEntries,
      },
      enginesUsed: Array.from(enginesUsed),
      elapsedMs: Date.now() - startedAtMs,
    };

  return { status: 200, bundle };
}

app.post('/api/search/person-trace', async (req: Request, res: Response) => {
  try {
    const outcome = await executePersonTracePipeline(req, (req.body || {}) as PersonTraceRequestBody);
    if (outcome.error || !outcome.bundle) {
      res.status(outcome.status).json({ error: outcome.error || 'Trace failed.' });
      return;
    }
    res.json(outcome.bundle);
  } catch (err: unknown) {
    res.status(500).json({
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
    });
  }
});

app.post('/api/search/person-trace/stream', async (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clientClosed = false;
  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      abortController.abort();
    }
  });

  const sendEvent = (eventName: string, payload: unknown) => {
    if (clientClosed || abortController.signal.aborted) return;
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  const heartbeat = setInterval(() => {
    if (!clientClosed) res.write(': heartbeat\n\n');
  }, 15000);
  heartbeat.unref?.();

  try {
    const outcome = await executePersonTracePipeline(
      req,
      (req.body || {}) as PersonTraceRequestBody,
      (stageEvent) => sendEvent('stage', stageEvent),
      (partialBundle) => sendEvent('partial', partialBundle),
      abortController.signal
    );
    if (outcome.aborted || clientClosed) {
      return;
    }
    if (outcome.error || !outcome.bundle) {
      sendEvent('error', { error: outcome.error || 'Trace failed.', status: outcome.status });
    } else {
      sendEvent('result', outcome.bundle);
    }
  } catch (err: unknown) {
    if (!clientClosed) {
      sendEvent('error', {
        error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
        status: 500,
      });
    }
  } finally {
    clearInterval(heartbeat);
    if (!clientClosed) {
      res.end();
    }
  }
});

// Standalone Identifier Pivot endpoints for targeted follow-up investigations
app.post('/api/pivot/username', async (req: Request, res: Response) => {
  try {
    const rawHandle = typeof req.body?.handle === 'string' ? req.body.handle : '';
    const sanitized = sanitizeHandle(rawHandle);
    if (!sanitized) {
      res.status(400).json({
        error: 'Provide a valid username handle (1-39 letters, numbers, dots, underscores, or hyphens).',
      });
      return;
    }
    const hits = await pivotUsername(sanitized);
    res.json({ handle: sanitized, hits });
  } catch (err: unknown) {
    res.status(500).json({
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
    });
  }
});

app.post('/api/pivot/email', async (req: Request, res: Response) => {
  try {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email : '';
    if (!isValidEmailAddress(rawEmail)) {
      res.status(400).json({ error: 'Provide a valid email address.' });
      return;
    }
    const result = await pivotEmail(rawEmail);
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
    });
  }
});

app.post('/api/pivot/domain', async (req: Request, res: Response) => {
  try {
    const rawDomain = typeof req.body?.domain === 'string' ? req.body.domain : '';
    const normalized = normalizeDomain(rawDomain);
    if (!normalized) {
      res.status(400).json({ error: 'Provide a valid public domain name.' });
      return;
    }
    const result = await pivotDomain(normalized);
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
    });
  }
});

// Watchlist monitoring — admin-gated (same posture as cache routes; loopback
// Electron exception applies via requireAdmin). In-app change feed only.
app.get('/api/watchlist', requireAdmin, (_req: Request, res: Response) => {
  res.json({ entries: watchlistStore.list(), changes: watchlistStore.changes() });
});

app.post('/api/watchlist', requireAdmin, (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const seed = (body.seed || {}) as Record<string, unknown>;
  if (!seed.fullName && !seed.alias && !seed.email && !seed.domain) {
    res.status(400).json({ error: 'Provide at least one seed identifier to watch.' });
    return;
  }
  const entry = watchlistStore.add({
    seed: seed as never,
    mode: body.mode as never,
    enabled: body.enabled === true,
    intervalHours: body.intervalHours,
  });
  res.status(201).json({ entry });
});

app.patch('/api/watchlist/:id', requireAdmin, (req: Request, res: Response) => {
  const entry = watchlistStore.update(req.params.id, {
    enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
    intervalHours: req.body?.intervalHours,
  });
  if (!entry) { res.status(404).json({ error: 'Watch entry not found.' }); return; }
  res.json({ entry });
});

app.delete('/api/watchlist/:id', requireAdmin, (req: Request, res: Response) => {
  if (!watchlistStore.remove(req.params.id)) {
    res.status(404).json({ error: 'Watch entry not found.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/watchlist/:id/run', requireAdmin, async (req: Request, res: Response) => {
  const entry = watchlistStore.get(req.params.id);
  if (!entry) { res.status(404).json({ error: 'Watch entry not found.' }); return; }
  try {
    const outcome = await executePersonTracePipeline(req, { seed: entry.seed, mode: entry.mode });
    if (!outcome.bundle) throw new Error(outcome.error || 'Trace failed.');
    const changes = watchlistStore.recordRun(entry.id, outcome.bundle);
    res.json({ entry: watchlistStore.get(entry.id), changes, bundleId: outcome.bundle.id });
  } catch (err: unknown) {
    const message = sanitizeServerErrorMessage(err instanceof Error ? err.message : '');
    watchlistStore.recordError(entry.id, message);
    res.status(500).json({ error: message });
  }
});

// Scheduled watchlist re-runs: check every 15 min, run at most 2 due entries
// sequentially. Entries are off by default; intervals are clamped >= 1h, so
// provider quotas see at most a trickle. No client API keys are used.
const watchlistTimer = setInterval(() => {
  void runDueWatchlist(watchlistStore, async (entry) => {
    const fakeReq = { headers: {}, body: {} } as unknown as Request;
    const outcome = await executePersonTracePipeline(fakeReq, { seed: entry.seed, mode: entry.mode });
    if (!outcome.bundle) throw new Error(outcome.error || 'Trace failed.');
    return outcome.bundle;
  }).catch(() => undefined);
}, 15 * 60 * 1000);
watchlistTimer.unref?.();

function resolveProductionDistDir(): string {
  const candidates = [
    process.env.PERSONTRACE_DIST_DIR,
    path.resolve(__dirname, '../dist'),
    path.resolve(__dirname, 'dist'),
  ].filter((p): p is string => Boolean(p && p.trim()));

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.resolve(__dirname, 'dist');
}

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    const distPath = resolveProductionDistDir();
    app.use(express.static(distPath));
    app.get('*', (req: Request, res: Response, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const host = BOUND_HOST;
  app.listen(PORT, host, () => {
    console.log(
      `Person Trace server running on http://${host === '0.0.0.0' ? 'localhost' : host}:${PORT}`
    );
  });
}

startServer();
